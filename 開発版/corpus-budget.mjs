// Byte limits bound serialized payloads. They do not assert a tokenizer count.
export const DEFAULT_MODEL_INPUT_BYTES=16*1024;
export const payloadBytes=value=>Buffer.byteLength(JSON.stringify(value),'utf8');

export function validateModelBudget(maxInputBytes, inputFits) {
  if(!Number.isSafeInteger(maxInputBytes)||maxInputBytes<1)throw Error('Invalid model input byte budget');
  if(inputFits!=null&&typeof inputFits!=='function')throw Error('Invalid model input measurement callback');
}

export async function requestFits(input,maxInputBytes,inputFits) {
  return payloadBytes(input)<=maxInputBytes&&(!inputFits||await inputFits(input)===true);
}

export async function* boundedReadRequests(document,chunks,sourceSha256,maxInputBytes,inputFits) {
  let index=0;
  for(const chunk of chunks){
    const chars=[...chunk.text];
    let first=0;
    const request=(end)=>({documentId:document.id,chunk:{index,start:chunk.start+first,end:chunk.start+end,text:chars.slice(first,end).join('')},sourceSha256});
    while(first<chars.length){
      let input=request(chars.length);
      if(!await requestFits(input,maxInputBytes,inputFits)){
        let low=first+1,high=chars.length-1;
        input=null;
        while(low<=high){
          const middle=Math.floor((low+high)/2),candidate=request(middle);
          if(await requestFits(candidate,maxInputBytes,inputFits)){input=candidate;low=middle+1;}
          else high=middle-1;
        }
        if(!input)throw Error('Model reader input budget cannot carry one source character');
        // Preserve a nearby paragraph or sentence boundary when it also fits.
        const text=input.chunk.text;
        const paragraph=text.lastIndexOf('\n\n'),sentence=text.lastIndexOf('。');
        const cut=Math.max(paragraph<0?0:paragraph+2,sentence+1);
        if(cut>text.length*0.8&&cut<text.length){
          const atBoundary=request(first+[...text.slice(0,cut)].length);
          if(await requestFits(atBoundary,maxInputBytes,inputFits))input=atBoundary;
        }
      }
      first=input.chunk.end-chunk.start;
      index++;
      yield input;
    }
  }
}

export function createVerifierRequests({sources, chars, proposals, maxInputBytes, inputFits}) {
  // Avoid serializing the entire corpus if the raw text alone exceeds the cap.
  const minimumSize=sources.reduce((total,s)=>total+s.text.length,0)+proposals.size;
  const catalog=minimumSize<=maxInputBytes?[...proposals.values()]:null;
  const commonBytes=catalog?payloadBytes({claim:null,sources,claims:catalog})-4:Infinity;
  const related=new Map();
  for(const claim of proposals.values()){
    if(!related.has(claim.subject))related.set(claim.subject,[]);
    related.get(claim.subject).push(claim);
  }

  function windows(context,padding) {
    const seen=new Set();
    return context.flatMap(item=>{
      const {documentId,sha256,start,end}=item.source,original=chars.get(documentId);
      const from=Math.max(0,start-padding),to=Math.min(original.length,end+padding);
      const key=JSON.stringify([documentId,from,to]);
      if(seen.has(key))return [];
      seen.add(key);
      return [{id:documentId,sha256,start:from,end:to,text:original.slice(from,to).join('')}];
    });
  }

  const makeScoped=(claim,context,padding)=>({
    claim,sources:windows(context,padding),claims:context.filter(item=>item!==claim),
    scope:{kind:'SOURCE_WINDOWS',corpusDocuments:sources.length},
  });

  return async claim=>{
    if(commonBytes+payloadBytes(claim)<=maxInputBytes) {
      const full={claim,sources,claims:catalog};
      if(await requestFits(full,maxInputBytes,inputFits))return {input:full,scope:'FULL_CORPUS'};
    }
    const required=[claim,...new Set((claim.supersedes??[]).map(id=>proposals.get(id)))];
    let windowInput;
    let padding=256;
    while(true){
      windowInput=makeScoped(claim,required,padding);
      if(await requestFits(windowInput,maxInputBytes,inputFits))break;
      if(!padding)return {input:null,scope:'INPUT_BUDGET_INSUFFICIENT'};
      padding=Math.floor(padding/2);
    }
    // Add original excerpts for other observations on the same subject while
    // there is room. These proposals are hints, not independently verified facts.
    const context=required.slice(),used=new Set(required);
    for(const peer of related.get(claim.subject)) {
      if(used.has(peer))continue;
      const next=makeScoped(claim,[...context,peer],padding);
      if(!await requestFits(next,maxInputBytes,inputFits))break;
      context.push(peer);
      windowInput=next;
    }
    return {input:windowInput,scope:'SOURCE_WINDOWS'};
  };
}
