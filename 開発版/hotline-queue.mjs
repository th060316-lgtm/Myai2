export async function runQueue({pending,load,claim,invoke,save,post,matches,maxCases=1,admissionMs=1200000,now=Date.now}){
 if(!Number.isSafeInteger(maxCases)||maxCases<1||maxCases>16||!Number.isFinite(admissionMs)||admissionMs<=0)throw Error('Invalid queue bounds');
 const started=now(),seen=new Set(),results=[];
 while(results.length<maxCases&&now()-started<admissionMs){
  const q=(await pending()).find(x=>!seen.has(x.id));if(!q)break;
  seen.add(q.id);const t=now();
  let status='needs_reconcile',error=null;
  try{
   const state=await load(q);
   if(state.started&&!state.result)throw Error('Prior invocation outcome unknown; do not repeat automatically');
   let m=state.result;
   if(!m){await claim(q);m=await invoke(q);if(!matches(q,m))throw Error('Uncorrelated model result');await save(q,m);}
   if(!matches(q,m))throw Error('Saved result mismatch');
   const x=await post(m);
   if(!matches(q,x)||x.text!==m.text||x.status!==m.status)throw Error('Uncorrelated readback');
   status='recorded';
  }catch(e){error=String(e.message??e);}
  results.push({requestId:q.id,key:q.key,status,error,elapsedMs:now()-t});
 }
 return {results,elapsedMs:now()-started,limit:maxCases,scope:'candidate records only; not acceptance'};
}
