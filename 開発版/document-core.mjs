// document-core.mjs — MiniMax-owned (03 §MiniMax所有 / M2)
// splitText / coverage / verifyQuotes are preserved byte-for-byte from PR #11
// (c7fde14) so the existing 7-check regression keeps passing unchanged.
// New: encoding validation, DOCX parsing (no external dependency), structure
// extraction, semantic chunking, full-scan index, distant reference,
// condition/exception/causal extraction, contradiction & duplicate detection,
// extractive original-text QA, document comparison, editing with diff,
// and resume-token validation.
//
// Physical coverage (every code point partitioned exactly once) and semantic
// comprehension are deliberately kept apart: coverage() proves partitioning,
// never understanding.

import zlib from "node:zlib";
import { createHash } from "node:crypto";

export function splitText(text,max=8000){
 if(typeof text!=="string"||!Number.isSafeInteger(max)||max<1)throw Error("Invalid input");
 const chars=Array.from(text),chunks=[];
 for(let start=0;start<chars.length;start+=max){const end=Math.min(start+max,chars.length);chunks.push({index:chunks.length,start,end,text:chars.slice(start,end).join("")});}
 return chunks;
}
export function coverage(text,chunks){
 const chars=Array.from(text);let next=0;
 for(let i=0;i<chunks.length;i++){const c=chunks[i];if(c.index!==i||c.start!==next||!Number.isSafeInteger(c.end)||c.end<=c.start||c.end>chars.length||chars.slice(c.start,c.end).join("")!==c.text)return false;next=c.end;}
 return next===chars.length;
}
export function verifyQuotes(chunk,claims){
 if(!Array.isArray(claims))return false;
 return claims.every(c=>typeof c.claim==="string"&&c.claim.trim()&&typeof c.quote==="string"&&c.quote.trim()&&chunk.text.includes(c.quote));
}

// ------------------------------------------------------------ code point span

export function cp(text){ return Array.from(text); }
export function spanText(chars,start,end){ return chars.slice(start,end).join(""); }
export function sha256(text){ return createHash("sha256").update(text).digest("hex"); }

// ------------------------------------------------------------ encoding gate

export function detectEncoding(bytes){
 if(!Buffer.isBuffer(bytes))throw new Error("Input must be a Buffer");
 const out={bytes:bytes.length, bom:null, declared:null, valid:false, encoding:null, error:null};
 if(bytes.length>=3 && bytes[0]===0xEF&&bytes[1]===0xBB&&bytes[2]===0xBF)out.bom="UTF-8";
 else if(bytes.length>=2 && bytes[0]===0xFF&&bytes[1]===0xFE)out.bom="UTF-16LE";
 else if(bytes.length>=2 && bytes[0]===0xFE&&bytes[1]===0xFF)out.bom="UTF-16BE";
 if(out.bom==="UTF-8"){
   try{ new TextDecoder("utf-8",{fatal:true}).decode(bytes.subarray(3)); out.valid=true; out.encoding="UTF-8"; }
   catch(e){ out.error="invalid UTF-8 after BOM"; }
   return out;
 }
 if(out.bom==="UTF-16LE"||out.bom==="UTF-16BE"){
   try{
     new TextDecoder(out.bom==="UTF-16LE"?"utf-16le":"utf-16be",{fatal:true}).decode(bytes.subarray(2));
     out.valid=true; out.encoding=out.bom;
   }catch(e){ out.error="invalid UTF-16 after BOM"; }
   return out;
 }
 try{ new TextDecoder("utf-8",{fatal:true}).decode(bytes); out.valid=true; out.encoding="UTF-8"; }
 catch {
   try { new TextDecoder("shift_jis",{fatal:true}).decode(bytes); out.valid=true; out.encoding="Shift_JIS"; }
   catch { out.error="not valid UTF-8 or Shift_JIS"; }
 }
 return out;
}

export function decodeText(bytes){
 const enc=detectEncoding(bytes);
 if(!enc.valid)throw new Error("Source encoding invalid: "+enc.error);
 const offset=enc.bom==="UTF-8"?3:enc.bom?2:0;
 return { text: new TextDecoder(enc.encoding.toLowerCase(),{fatal:true}).decode(bytes.subarray(offset)), encoding:enc };
}

// ------------------------------------------------------------------- DOCX

function readZipEntries(buffer){
 const eocdSig=0x06054b50;
 let eocd=-1;
 const min=Math.max(0,buffer.length-65557);
 for(let i=buffer.length-22;i>=min;i--){ if(buffer.readUInt32LE(i)===eocdSig){eocd=i;break;} }
 if(eocd<0)throw new Error("Not a ZIP container (no end-of-central-directory record)");
 let count=buffer.readUInt16LE(eocd+10);
 let cdOffset=buffer.readUInt32LE(eocd+16);
 let cdSize=buffer.readUInt32LE(eocd+12);
 if(cdOffset===0xffffffff||cdSize===0xffffffff)throw new Error("ZIP64 archives are not supported by this reader");
 if(count===0xffff)throw new Error("ZIP64 archive not supported");
 const entries=new Map();
 let p=cdOffset;
 for(let i=0;i<count;i++){
  if(buffer.readUInt32LE(p)!==0x02014b50)throw new Error("Corrupt central directory");
  const method=buffer.readUInt16LE(p+10);
  const compSize=buffer.readUInt32LE(p+20);
  const uncompSize=buffer.readUInt32LE(p+24);
  const nameLen=buffer.readUInt16LE(p+28);
  const extraLen=buffer.readUInt16LE(p+30);
  const commentLen=buffer.readUInt16LE(p+32);
  const localOffset=buffer.readUInt32LE(p+42);
  const name=buffer.toString("utf8",p+46,p+46+nameLen);
  entries.set(name,{method,compSize,uncompSize,localOffset});
  p+=46+nameLen+extraLen+commentLen;
 }
 return entries;
}

// Apply this budget to XML parts that are actually expanded, independently of archive size.
const DEFAULT_DOCX_XML_BUDGET=64*1024*1024;
function readZipFile(buffer,entry,maxBytes){
 const p=entry.localOffset;
 if(buffer.readUInt32LE(p)!==0x04034b50)throw new Error("Corrupt local file header: "+entry.name);
 const nameLen=buffer.readUInt16LE(p+26);
 const extraLen=buffer.readUInt16LE(p+28);
 const start=p+30+nameLen+extraLen;
 const data=buffer.subarray(start,start+entry.compSize);
 if(start+entry.compSize>buffer.length)throw new Error("Truncated DOCX ZIP member");
 if(entry.uncompSize>maxBytes)throw new Error("DOCX XML expansion budget exceeded");
 let decoded;
 if(entry.method===0)decoded=data;
 else if(entry.method===8)decoded=zlib.inflateRawSync(data,{maxOutputLength:Math.max(1,entry.uncompSize)});
 else throw new Error("Unsupported ZIP compression method "+entry.method);
 if(decoded.length!==entry.uncompSize)throw new Error("DOCX ZIP member size mismatch");
 return decoded;
}

function xmlUnescape(s){
 return s.replace(/&lt;/g,"<").replace(/&gt;/g,">").replace(/&quot;/g,'"')
  .replace(/&apos;/g,"'").replace(/&#(\d+);/g,(_,d)=>String.fromCodePoint(Number(d)))
  .replace(/&amp;/g,"&");
}

function paragraphText(xml){
 const parts=[];
 const re=/<w:t(?:\s[^>]*)?>([\s\S]*?)<\/w:t>|<w:(tab|br|cr)\b[^>]*\/>/g;
 let m;
 while((m=re.exec(xml))!==null)parts.push(m[2]==="tab"?"\t":m[2]?"\n":xmlUnescape(m[1]));
 return parts.join("");
}

export function parseDocx(buffer,{maxXmlBytes=DEFAULT_DOCX_XML_BUDGET}={}){
 if(!Buffer.isBuffer(buffer))throw new Error("DOCX input must be a Buffer");
 if(!Number.isSafeInteger(maxXmlBytes)||maxXmlBytes<1)throw new Error("Invalid DOCX XML budget");
 const entries=readZipEntries(buffer);
 if(!entries.has("word/document.xml"))throw new Error("Not a WordprocessingML package: word/document.xml is missing");
 let remaining=maxXmlBytes;
 function readXml(name){
   const data=readZipFile(buffer,entries.get(name),remaining);
   remaining-=data.length;
   return new TextDecoder("utf-8",{fatal:true}).decode(data);
 }
 const xml=readXml("word/document.xml");
 const core=entries.has("docProps/core.xml")?parseCoreProps(readXml("docProps/core.xml")):null;
 const styles=new Set();
 if(entries.has("word/styles.xml")){
   const sx=readXml("word/styles.xml");
   const re=/<w:style[^>]*w:styleId="([^"]+)"/g;let m;
   while((m=re.exec(sx))!==null)styles.add(m[1]);
 }
 const blocks=[];
 const tables=[];
 let order=0;
 const tagRe=/<(\/)?w:(p|tbl|tr|tc)(\s[^>]*?)?(\/?)>/g;
 let m;
 const state={ inTable:0 };
 const tableStack=[];
 const pending=[];
 function flushParagraph(pInfo){
   const text=paragraphText(pInfo.xml);
   const sm=/<w:pStyle[^>]*w:val="([^"]+)"/.exec(pInfo.xml);
   const style=sm?sm[1]:null;
   const level=headingLevel(style);
   const tbl=state.inTable>0?tableStack[tableStack.length-1]:null;
   const cell=tbl&&tbl.currentRow?tbl.currentRow.currentCell:null;
   const block={
     index: order++,
     kind: level ? "heading" : "paragraph",
     level,
     style,
     inTable: tbl!=null,
     row: tbl&&tbl.currentRow?tbl.currentRow.index:null,
     cell: cell?cell.index:null,
     text
   };
   blocks.push(block);
   if(cell){
     cell.paragraphs.push(block);
     cell.text += (cell.text?"\n":"")+text;
   }
 }
 while((m=tagRe.exec(xml))!==null){
   const closing=m[1]==="/", tag=m[2], selfClose=m[4]==="/";
   if(tag==="tbl"){
     if(closing){
       state.inTable=Math.max(0,state.inTable-1);
       const t=tableStack.pop();
       if(t)tables.push(t);
     }
     else if(!selfClose){ state.inTable++; tableStack.push({index:tables.length+tableStack.length,rows:[],currentRow:null}); }
     continue;
   }
   if(tag==="tr"){
     const t=tableStack[tableStack.length-1];
     if(closing){ if(t)t.currentRow=null; }
     else if(!selfClose){ if(t){ t.currentRow={index:t.rows.length,cells:[],currentCell:null}; t.rows.push(t.currentRow); } }
     continue;
   }
   if(tag==="tc"){
     const t=tableStack[tableStack.length-1];
     if(closing){ if(t&&t.currentRow)t.currentRow.currentCell=null; }
     else if(!selfClose){
       if(t&&t.currentRow){
         t.currentRow.currentCell={index:t.currentRow.cells.length,paragraphs:[],text:""};
         t.currentRow.cells.push(t.currentRow.currentCell);
       }
     }
     continue;
   }
   // tag === "p"
   if(closing){
     for(let i=pending.length-1;i>=0;i--){
       if(pending[i].open){ pending[i].xml=xml.slice(pending[i].start,m.index); pending[i].open=false; flushParagraph(pending[i]); pending.splice(i,1); }
     }
     continue;
   }
   pending.push({open:true,start:m.index});
 }
 const text=blocks.map(b=>b.text).join("\n");
 const chars=cp(text);
 let cursor=0;
 for(const [i,b] of blocks.entries()){ if(i>0)cursor++; b.start=cursor; cursor+=cp(b.text).length; b.end=cursor; }
 for(const t of tables){
   const cells=t.rows.flatMap(r=>r.cells);
   const all=cells.flatMap(c=>c.paragraphs);
   t.start=all.length?all[0].start:null;
   t.end=all.length?all[all.length-1].end:null;
   t.rowCount=t.rows.length;
   t.cellCount=cells.length;
 }
 const omittedParts=[...entries.keys()].filter(name=>/^word\/(?:header\d*|footer\d*|footnotes|endnotes|comments|charts\/[^/]+|drawings\/[^/]+)\.xml$/.test(name)).sort();
 const omittedBodyElements=[...new Set([...xml.matchAll(/<w:(drawing|pict|object|altChunk|sym)\b/g)].map(m=>m[1]))].sort();
 return { blocks, tables, text, characters:chars.length, metadata:core, styles:[...styles],
   extraction:{scope:"MAIN_DOCUMENT_TEXT",omittedParts,omittedBodyElements} };
}

function sliceParagraphStyle(xml,pIndex){
 const close=xml.indexOf("</w:p>",pIndex);
 const seg=xml.slice(pIndex,close<0?pIndex+2000:close);
 return seg;
}

function headingLevel(style){
 if(typeof style!=="string")return null;
 const m=/^Heading([1-9])$/i.exec(style);
 if(m)return Number(m[1]);
 if(/^heading_([1-9])$/i.test(style))return Number(/^heading_([1-9])$/i.exec(style)[1]);
 if(/^Title$/i.test(style))return 1;
 return null;
}

function parseCoreProps(xml){
 const pick=(tag)=>{const m=new RegExp("<"+tag+"[^>]*>([\\s\\S]*?)</"+tag+">").exec(xml);return m?xmlUnescape(m[1]):null;};
 return { title:pick("dc:title"), creator:pick("dc:creator"), created:pick("dcterms:created"), modified:pick("dcterms:modified") };
}

// -------------------------------------------------------------- structure

const HEADING_RE=/^(#{1,6})\s+(.+)$/;
const JP_HEADING_RE=/^(第[0-9０-９一二三四五六七八九十百]+[章節項]|[0-9０-９]+[\.、]\s*\S)/;

export function extractStructure(text){
 const chars=cp(text);
 const lines=[];
 let start=0;
 for(let i=0;i<chars.length;i++){
   if(chars[i]==="\n"){ lines.push({start,end:i,text:chars.slice(start,i).join("")}); start=i+1; }
 }
 if(start<chars.length)lines.push({start,end:chars.length,text:chars.slice(start).join("")});
 const blocks=[];
 let cursor=0;
 for(const ln of lines){
   const t=ln.text.trim();
   let kind="paragraph", level=null;
   if(t){
     const hm=HEADING_RE.exec(t);
     if(hm){ kind="heading"; level=hm[1].length; }
     else if(JP_HEADING_RE.test(t)&&t.length<80){ kind="heading"; level=2; }
     else if(/^\|.*\|$/.test(t)){ kind="table-row"; }
   }
   const cpLen=cp(ln.text).length;
   blocks.push({ index:blocks.length, kind, level, start:cursor, end:cursor+cpLen, text:ln.text });
   cursor+=cpLen+1; // newline
   if(cursor>chars.length)cursor=chars.length;
 }
 return blocks;
}

// Semantic chunking: boundaries prefer structural ends, then sentence ends.
// The result is still an exact contiguous partition, so coverage() holds.
export function splitSemantic(text,options={}){
 const maxChars=options.maxChars??8000;
 if(!Number.isSafeInteger(maxChars)||maxChars<1)throw new Error("Invalid maxChars");
 const chars=cp(text);
 const structure=options.structure??extractStructure(text);
 const chunks=[];
 let i=0;
 while(i<chars.length){
   let end=Math.min(i+maxChars,chars.length);
   if(end<chars.length){
     const window=chars.slice(Math.max(i,end-400),end).join("");
     const cut=window.lastIndexOf("\n\n");
     const cutSentence=window.lastIndexOf("。");
     if(cutSentence>window.length*0.4)end=Math.max(i,end-400)+cp(window.slice(0,cutSentence+1)).length;
     else if(cut>window.length*0.4)end=Math.max(i,end-400)+cp(window.slice(0,cut+2)).length;
   }
   if(end<=i)end=Math.min(i+maxChars,chars.length);
   chunks.push({index:chunks.length,start:i,end,text:chars.slice(i,end).join("")});
   i=end;
 }
 return chunks;
}

// ------------------------------------------------------------------ index

const TOKEN_RE=/[\p{L}\p{N}][\p{L}\p{N}_\-]{0,63}/gu;

export function tokenize(text){
 const out=[];
 for(const m of text.matchAll(TOKEN_RE)){
   const raw=m[0];
   out.push({term:raw.toLowerCase(),start:m.index,end:m.index+raw.length});
   const parts=raw.split(/[-_.\/]/);
   if(parts.length>1){
     let off=m.index;
     for(const part of parts){
       if(part){ out.push({term:part.toLowerCase(),start:off,end:off+part.length}); }
       off+=part.length+1;
     }
   }
 }
 return out;
}

export function buildIndex(text,chunks){
 const terms=new Map();
 const chunkTerms=[];
 for(const c of chunks){
   const local=new Map();
   for(const t of tokenize(c.text)){
     const start=t.start+(c.start??0), end=t.end+(c.start??0);
     if(!terms.has(t.term))terms.set(t.term,[]);
     terms.get(t.term).push({start,end,chunk:c.index});
     local.set(t.term,(local.get(t.term)??0)+1);
   }
   chunkTerms.push(Object.fromEntries(local));
 }
 return {
   terms:Object.fromEntries([...terms.entries()].map(([k,v])=>[k,v])),
   chunkTerms,
   totalTerms:terms.size,
   note: "Full-scan term index over every chunk. This is retrieval aid, not a substitute for full reading."
 };
}

export function findTermOccurrences(index,term){
 if(!index||typeof term!=="string")return [];
 const key=term.toLowerCase();
 return index.terms?.[key]??[];
}

// Distant reference: a term that occurs far away from an anchor occurrence.
export function findDistantReference(text,index,anchorTerm,targetTerm,options={}){
 const minDistance=options.minDistance??2000;
 const anchors=findTermOccurrences(index,anchorTerm);
 const targets=findTermOccurrences(index,targetTerm);
 const chars=cp(text);
 const out=[];
 for(const a of anchors){
   for(const t of targets){
     const distance=Math.abs(t.start-a.start);
     if(distance>=minDistance){
       out.push({anchorStart:a.start,targetStart:t.start,distance,
         targetText:spanText(chars,t.start,t.end),chunkAnchor:a.chunk,chunkTarget:t.chunk,
         crossChunk:a.chunk!==t.chunk});
     }
   }
 }
 return out.sort((x,y)=>y.distance-x.distance);
}

// ------------------------------------------------- conditions / causal / dup

const CONDITION_PATTERNS=[
 /ただし/g, /ただし、/g, /ただし [^。\n]{1,60}/g,
 /例外/g, /除外/g, /適用外/g, /対象外/g,
 /(?:[^。\n]{1,40})?(?:の場合|のとき|若是|若是|_IF_|if )/g,
 /(?<![^\n])([^。\n]{1,40}?)は([^。\n]{1,30})場合/g,
 /unless [^.\n]{1,60}/gi, /except [^.\n]{1,60}/gi, /provided that [^.\n]{1,60}/gi
];
const CAUSAL_PATTERNS=[
 /([^。\n]{1,40})による/g, /([^。\n]{1,40})のために/g, /([^。\n]{1,40})ため(?:に)?/g,
 /結果として/g, /because of [^.\n]{1,60}/gi, /due to [^.\n]{1,60}/gi, /leads? to [^.\n]{1,60}/gi, /so that [^.\n]{1,60}/gi
];

export function extractConditions(text){
 const chars=cp(text), positions=cpPrefixMap(text);
 const found=[];
 const seen=new Set();
 for(const re of CONDITION_PATTERNS){
   const rx=new RegExp(re.source,re.flags);
   let m;
   while((m=rx.exec(text))!==null){
     const start=positions[m.index],end=positions[m.index+m[0].length];
     if(!m[0].trim())continue;
     const key=start+":"+end;
     if(seen.has(key))continue;
     seen.add(key);
     found.push({kind:"condition",start,end,text:spanText(chars,start,end),excerpt:excerptAround(chars,start,end)});
   }
 }
 return found.sort((a,b)=>a.start-b.start);
}

export function extractCausal(text){
 const chars=cp(text), positions=cpPrefixMap(text);
 const found=[];
 const seen=new Set();
 for(const re of CAUSAL_PATTERNS){
   const rx=new RegExp(re.source,re.flags);
   let m;
   while((m=rx.exec(text))!==null){
     const start=positions[m.index],end=positions[m.index+m[0].length];
     if(!m[0].trim())continue;
     const key=start+":"+end;
     if(seen.has(key))continue;
     seen.add(key);
     found.push({kind:"causal",start,end,text:spanText(chars,start,end),excerpt:excerptAround(chars,start,end)});
   }
 }
 return found.sort((a,b)=>a.start-b.start);
}

function excerptAround(chars,start,end,padding=40){
 const s=Math.max(0,start-padding), e=Math.min(chars.length,end+padding);
 return spanText(chars,s,e);
}

const NEGATIVE_RE=/(ません|ない|しない|されない|無効|禁止|却下|できない|不可|除外|対象外|never|\bnot\b|cannot|can't|must not)/;
const AFFIRMATIVE_RE=/(します|されます|である|される|されて|ある|ありま|適合|適用される|有効|肯定)/;
export function polarity(text){
 if(typeof text!=="string")return 0;
 if(NEGATIVE_RE.test(text))return -1;
 if(AFFIRMATIVE_RE.test(text))return 1;
 return 0;
}
const NORMALIZERS=["は","が","を","に","の","と","は、"];

export function detectContradictions(text,statements){
 const chars=cp(text);
 const list=(statements??[]).map(s=>typeof s==="string"?{text:s}:s).filter(s=>s&&typeof s.text==="string");
 const out=[];
 for(let i=0;i<list.length;i++){
   for(let j=i+1;j<list.length;j++){
     const a=list[i],b=list[j];
     const sa=subjectKey(a.text),sb=subjectKey(b.text);
     if(!sa||!sb||sa!==sb)continue;
     const na=polarity(a.text), nb=polarity(b.text);
     if(!na||!nb||na===nb)continue;
     const sa2=a.start??chars.length, sb2=b.start??chars.length;
     out.push({reason:"negation",subject:sa,a:{text:a.text,start:a.start??null},b:{text:b.text,start:b.start??null},
       distance:Number.isFinite(sa2)&&Number.isFinite(sb2)?Math.abs(sa2-sb2):null});
   }
 }
 return out;
}

function subjectKey(s){
 const m=/^([^、。\n]{1,24}?)(?:は|が|を)/
  .exec(s);
 if(!m)return null;
 let k=m[1];
 for(const n of NORMALIZERS)k=k.split(n)[0];
 k=k.trim();
 return k.length>=2?k:null;
}

export function detectDuplicates(text,chunks){
 const seen=new Map();
 const out=[];
 for(const c of chunks){
   const norm=c.text.replace(/\s+/g,"").trim();
   if(norm.length<40)continue;
   const key=norm; // Exact normalized text, not an ambiguous prefix.
   if(seen.has(key))out.push({duplicateOf:seen.get(key),duplicate:c.index,start:c.start,end:c.end});
   else seen.set(key,c.index);
 }
 return out;
}

// ------------------------------------------------------ original-text QA

function sentenceBoundaries(chars){
 const bounds=[];
 let start=0;
 for(let i=0;i<chars.length;i++){
   if(chars[i]==="。"||chars[i]==="\n"){
     if(i+1>start)bounds.push([start,i+1]);
     start=i+1;
   }
 }
 if(start<chars.length)bounds.push([start,chars.length]);
 return bounds;
}
export function qaOverDocument(text,question,options={}){
 const chars=cp(text);
 const index=options.index??buildIndex(text,options.chunks??splitText(text,options.maxChars??8000));
 const query=String(question??"");
 const cjk=/[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
 const extra=typeof Intl.Segmenter==="function" && cjk.test(query)
   ? [...new Intl.Segmenter("ja",{granularity:"word"}).segment(query)]
       .filter(s=>s.isWordLike&&cjk.test(s.segment)&&cp(s.segment).length>=2).map(s=>s.segment.toLowerCase())
   : [];
 const qterms=[...new Set([...tokenize(query).map(t=>t.term),...extra])];
 const identifiers=tokenize(query).map(t=>t.term).filter(t=>/[a-z0-9][_-][a-z0-9]/i.test(t)&&/\d/.test(t));
 if(identifiers.some(t=>!text.toLowerCase().includes(t)))return {answer:null,quotes:[],answerBasis:"NO_SOURCE_MATCH",questionTerms:qterms,note:"An explicit query identifier is absent; generic words cannot substitute for it."};
 const wanted=new Set(qterms);
 const hits=[];
 const total=Math.max(1,Object.values(index.terms??{}).reduce((a,v)=>a+v.length,0));
 for(const [term,occ] of Object.entries(index.terms??{})){
   if(!wanted.has(term))continue;
   for(const o of occ)hits.push({term,start:o.start,end:o.end,chunk:o.chunk,idf:Math.log(1+total/Math.max(1,occ.length))});
 }
 // Supplement the whitespace-oriented index with exact CJK source matches.
 // Keep the original lexical index intact; return source spans, not inferred answers.
 const cjkTerms=qterms.filter(t=>cjk.test(t));
 if(cjkTerms.length){
   const astral=[]; let offset=0;
   for(const ch of text){if(ch.length===2)astral.push(offset);offset+=ch.length;}
   const toCP=n=>{let l=0,r=astral.length;while(l<r){const m=(l+r)>>1;if(astral[m]<n)l=m+1;else r=m;}return n-l;};
   const chunks=options.chunks??splitText(text,options.maxChars??8000);
   const seen=new Set(hits.map(h=>JSON.stringify([h.term,h.start,h.end])));
   for(const term of cjkTerms){
     const locations=[]; let cursor=0, ci=0;
     while(cursor<text.length){
       const at=text.indexOf(term,cursor);if(at<0)break;
       const start=toCP(at),end=toCP(at+term.length);
       cursor=at+Math.max(1,term.length);
       while(ci+1<chunks.length&&chunks[ci].end<=start)ci++;
       locations.push({term,start,end,chunk:chunks[ci]?.index??null});
     }
     const idf=Math.log(1+total/Math.max(1,locations.length));
     for(const location of locations){
       const key=JSON.stringify([location.term,location.start,location.end]);
       if(!seen.has(key)){hits.push({...location,idf});seen.add(key);}
     }
   }
 }
 if(!hits.length){
   return {answer:null,quotes:[],answerBasis:"NO_SOURCE_MATCH",questionTerms:qterms,
     note:"No question term occurs in the source. Absence of a match is not an answer."};
 }
 const bounds=sentenceBoundaries(chars);
 const topN=options.topN??3;
 const bySentence=new Map();
 for(const h of hits){
   let s=0,e=chars.length;
   for(const [bs,be] of bounds){ if(h.start>=bs&&h.start<be){ s=bs; e=be; break; } }
   const key=s+":"+e;
   if(!bySentence.has(key))bySentence.set(key,{start:s,end:e,terms:new Map(),hits:[]});
   const g=bySentence.get(key);
   g.terms.set(h.term,Math.max(g.terms.get(h.term)??0,h.idf));
   g.hits.push(h);
 }
 const scored=[...bySentence.values()].map(g=>({
   start:g.start,end:g.end,terms:[...g.terms.keys()],chunk:g.hits[0].chunk,
   score:[...g.terms.values()].reduce((a,b)=>a+b,0),
   distinct:g.terms.size
 }));
 scored.sort((a,b)=>b.score-a.score||a.start-b.start);
 const quotes=scored.slice(0,topN).map(g=>({quote:spanText(chars,g.start,g.end),start:g.start,end:g.end,terms:g.terms,chunk:g.chunk,score:Number(g.score.toFixed(4))}));
 return {
   answer: quotes.length?quotes.map(q=>q.quote).join(" … "):null,
   quotes,
   answerBasis:"EXTRACTIVE_FROM_SOURCE",
   questionTerms:qterms,
   matchedTerms:[...new Set(hits.map(h=>h.term))],
   note:"Extractive answer assembled from source spans only, ranked by inverse-frequency specificity of the matched question terms. It is not a model judgement and proves nothing about reasoning beyond the quoted spans."
 };
}

// --------------------------------------------------------------- compare

export function compareDocuments(a,b){
 const sa=typeof a==="string"?extractStructure(a):a;
 const sb=typeof b==="string"?extractStructure(b):b;
 const ea=sa.map(x=>({key:normalizeForCompare(x.text),block:x})).filter(x=>x.key);
 const eb=sb.map(x=>({key:normalizeForCompare(x.text),block:x})).filter(x=>x.key);
 const ka=ea.map(x=>x.key), kb=eb.map(x=>x.key);
 const m=ka.length,n=kb.length;
 const dp=Array.from({length:m+1},()=>new Int32Array(n+1));
 for(let i=m-1;i>=0;i--)for(let j=n-1;j>=0;j--){
   dp[i][j]=ka[i]===kb[j]?dp[i+1][j+1]+1:Math.max(dp[i+1][j],dp[i][j+1]);
 }
 const diff=[];
 let i=0,j=0;
 while(i<m&&j<n){
   if(ka[i]===kb[j]){diff.push({op:"equal",a:i,b:j,text:ea[i].block.text});i++;j++;}
   else if(dp[i+1][j]>=dp[i][j+1]){diff.push({op:"removed",a:i,b:null,text:ea[i].block.text});i++;}
   else{diff.push({op:"added",a:null,b:j,text:eb[j].block.text});j++;}
 }
 while(i<m){diff.push({op:"removed",a:i,b:null,text:ea[i].block.text});i++;}
 while(j<n){diff.push({op:"added",a:null,b:j,text:eb[j].block.text});j++;}
 const sharedBlocks=dp[0][0];
 return {
   diff,
   similarity: m+n?2*sharedBlocks/(m+n):1,
   onlyInA:diff.filter(d=>d.op==="removed").length,
   onlyInB:diff.filter(d=>d.op==="added").length,
   note:"Block-level comparison on normalized text. It reports textual divergence, not semantic equivalence."
 };
}

function normalizeForCompare(t){
 return String(t??"").replace(/\s+/g,"").trim();
}

// ------------------------------------------------------------------ edit

function cpPrefixMap(text){
 const map=new Int32Array(text.length+1);
 let cpIndex=0;
 for(let i=0;i<text.length;){
   const code=text.codePointAt(i);
   const size=code>0xFFFF?2:1;
   for(let k=0;k<size;k++)map[i+k]=cpIndex;
   i+=size;cpIndex++;
 }
 map[text.length]=cpIndex;
 return map;
}
export function applyEdits(text,edits,options={}){
 if(!Array.isArray(edits)||!edits.length)throw new Error("Edits must be a non-empty array");
 const chars=cp(text);
 const pmap=cpPrefixMap(text);
 const resolved=[];
 for(const e of edits){
   if(!e||typeof e!=="object")throw new Error("Invalid edit entry");
   if(typeof e.replacement!=="string")throw new Error("Edit needs a replacement string");
   if(Number.isSafeInteger(e.start)&&Number.isSafeInteger(e.end)){
     if(e.start<0||e.end<e.start||e.end>chars.length)throw new Error("Edit span out of range");
     resolved.push({start:e.start,end:e.end,replacement:e.replacement,reason:e.reason??null});
     continue;
   }
   if(typeof e.find==="string"&&e.find.length){
     const hits=[];let from=0;
     while(true){
       const k=text.indexOf(e.find,from); if(k<0)break;
       hits.push([pmap[k],pmap[k+e.find.length]]);
       from=k+e.find.length;
       if(e.all!==true&&hits.length===2)break;
     }
     if(!hits.length)throw new Error("Edit anchor not found: "+e.find.slice(0,40));
     if(hits.length>1&&e.all!==true)
       throw new Error("Edit anchor is not unique; set all:true to replace every occurrence");
     for(const [s,en] of hits)resolved.push({start:s,end:en,replacement:e.replacement,reason:e.reason??null});
     continue;
   }
   throw new Error("Edit needs span or find anchor");
 }
 resolved.sort((a,b)=>a.start-b.start);
 for(let i=1;i<resolved.length;i++){
   if(resolved[i].start<resolved[i-1].end)throw new Error("Overlapping edits rejected");
 }
 let out="",cursor=0;
 const diff=[];
 for(const r of resolved){
   out+=spanText(chars,cursor,r.start);
   const before=spanText(chars,r.start,r.end);
   diff.push({op:"replace",start:r.start,end:r.end,before,after:r.replacement,reason:r.reason});
   out+=r.replacement;
   cursor=r.end;
 }
 out+=spanText(chars,cursor,chars.length);
 if(options.expectedSha256&&sha256(out)!==options.expectedSha256){
   throw new Error("Edit result does not match expected sha256");
 }
 return { text:out, diff, applied:resolved.length,
   beforeSha256:sha256(text), afterSha256:sha256(out),
   changed:out!==text };
}

// ---------------------------------------------------------------- resume

export function buildResumeToken(state){
 const payload={sourceSha256:state.sourceSha256,chunkCharacters:state.chunkCharacters,model:state.model??null,
   requestedContext:state.requestedContext??null,nextChunk:state.nextChunk??0,totalChunks:state.totalChunks??null};
 payload.tokenSha256=sha256(JSON.stringify(payload));
 return payload;
}

export function validateResumeToken(token,current){
 if(!token||typeof token!=="object")throw new Error("Resume token must be an object");
 const {tokenSha256,...rest}=token;
 if(sha256(JSON.stringify(rest))!==tokenSha256)throw new Error("Resume token integrity check failed");
 const mismatches=[];
 if(current.sourceSha256&&token.sourceSha256&&current.sourceSha256!==token.sourceSha256)mismatches.push("source");
 if(current.chunkCharacters!=null&&token.chunkCharacters!=null&&current.chunkCharacters!==token.chunkCharacters)mismatches.push("chunkCharacters");
 if(current.model!=null&&token.model!=null&&current.model!==token.model)mismatches.push("model");
 if(current.requestedContext!=null&&token.requestedContext!=null&&current.requestedContext!==token.requestedContext)mismatches.push("requestedContext");
 return {valid:mismatches.length===0,mismatches,resumeFrom:token.nextChunk??0};
}

// ------------------------------------------------------- ingest validation

export function validateIngest(bytes,options={}){
 const enc=detectEncoding(bytes);
 if(!enc.valid)return {ok:false,reason:enc.error,encoding:enc};
 const {text}=decodeText(bytes);
 const chars=cp(text);
 const chunks=options.chunks??splitText(text,options.chunkCharacters??8000);
 const covered=coverage(text,chunks);
 const replacement=chars.filter(c=>c==="�").length;
 return {
   ok:covered,
   reason:covered?null:"coverage mismatch",
   encoding:enc,
   characters:chars.length,
   bytes:bytes.length,
   sha256:createHash("sha256").update(bytes).digest("hex"),
   textSha256:sha256(text),
   chunks:chunks.length,
   covered,
   replacementCharacters:replacement,
   mojibakeSuspected:replacement>0
 };
}
