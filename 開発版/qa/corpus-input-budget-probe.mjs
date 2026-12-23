// Run against two checkouts using identical source records and prompts.
// Callback outputs are hand-labelled. No model inference is claimed.
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createRequire } from 'node:module';
const require=createRequire(import.meta.url);
const {corpusPrompts}=require('../anythingllm-native/native-host.cjs');
const baseline=process.argv[2];
if(!baseline)throw Error('Usage: node qa/corpus-input-budget-probe.mjs BASELINE_CODE_DIRECTORY');
const old=await import(pathToFileURL(path.resolve(baseline,'corpus-core.mjs')).href);
const current=await import('../corpus-core.mjs');
const filler='研修資料。社内記録。承認条件の付記。😀\n\n'.repeat(2100);
const documents=[
 {id:'original',text:'alpha=10\n'+filler},
 {id:'revisions',text:filler+'alpha=12\n'},
 {id:'remaining',text:'beta=8\n'+filler},
];
const maxInputBytes=4500;
const evidence={maxInputBytes,documents:documents.map(d=>({id:d.id,characters:[...d.text].length,bytes:Buffer.byteLength(d.text)})),runs:[]};
async function run(label,library){
 const prompts=[];
 const capture=(phase,payload)=>prompts.push({phase,bytes:Buffer.byteLength(JSON.stringify(payload)),
   messages:[{role:'system',content:corpusPrompts[phase]},{role:'user',content:JSON.stringify(payload)}]});
 const reader=payload=>{
  capture('reader',payload);
  return [...payload.chunk.text.matchAll(/(alpha|beta)=(10|12|8)/g)].map(match=>{
   const quote=match[0],start=payload.chunk.start+[...payload.chunk.text.slice(0,match.index)].length;
   const fact={subject:match[1],predicate:'amount',value:Number(match[2])};
   if(match[2]==='12')Object.assign(fact,{kind:'correction',supersedes:['alpha=10']});
   return {id:quote,claim:quote,quote,start,end:start+[...quote].length,fact};
  });
 };
 const verifier=payload=>{
  capture('verifier',payload);
  return {status:'SUPPORTED',reason:'hand-labelled synthetic numeric claim'};
 };
 const reading=await library.readCorpusWithModel(documents,{reader,readerId:'fixture-reader',maxInputBytes});
 const semantic=await library.buildModelCorpusIndex(documents,reading,{verifier,verifierId:'fixture-verifier',maxInputBytes});
 const query=library.queryCorpus(semantic.index,{predicate:'amount',aggregate:'sum'});
 evidence.runs.push({label,status:semantic.status,aggregate:query.value,completeWithinSchema:query.completeWithinSchema,
   scopes:semantic.index.modelVerification??null,prompts});
}
await run('baseline',old);
await run('bounded',current);
console.log(JSON.stringify(evidence));
