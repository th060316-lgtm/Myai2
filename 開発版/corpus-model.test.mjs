import test from 'node:test';
import assert from 'node:assert/strict';
import {readCorpusWithModel,buildModelCorpusIndex,queryCorpus,traceCorpus,scanCorpus,editCorpus} from './corpus-core.mjs';
import {sha256} from './document-core.mjs';

// Independent hand-labelled expectations for unseen natural-language phrasing.
// The reader below is a fixture to test the real pipeline; no LLM is claimed.
const documents = [
 {id:'minutes',text:'😀 東京組の費用は十万円と記録された。東京組は運行中である。東京組の担当は輸送部である。'},
 {id:'rules',text:'輸送部は東区に属する。運行中の組だけを合計する。ただし停止指定の組は除外する。東京組は停止指定ではない。'},
 {id:'correction',text:'議事録の東京組費用十万円は誤記で、正しくは十二万円である。'}
];
function claim(doc,id,quote,subject,predicate,value,extra={}) {
 const d=documents.find(d=>d.id===doc),offset=d.text.indexOf(quote);
 return {id,claim:quote,quote,start:[...d.text.slice(0,offset)].length,end:[...d.text.slice(0,offset)].length+[...quote].length,fact:{subject,predicate,value,...extra}};
}
const proposals=[
 claim('minutes','amount-old','東京組の費用は十万円と記録された。','東京組','費用',100000),
 claim('minutes','active','東京組は運行中である。','東京組','運行中',true),
 claim('minutes','owner','東京組の担当は輸送部である。','東京組','担当','輸送部',{kind:'relation'}),
 claim('rules','region','輸送部は東区に属する。','輸送部','地域','東区'),
 claim('rules','exception','東京組は停止指定ではない。','東京組','停止指定',false),
 claim('correction','amount-new','議事録の東京組費用十万円は誤記で、正しくは十二万円である。','東京組','費用',120000,{kind:'correction',supersedes:['amount-old']})
];
const verifier=({claim:c,sources})=>({status:proposals.some(p=>p.id===c.id&&p.fact.value===c.value)&&sources.some(d=>d.text.includes(c.source.quote))?'SUPPORTED':'UNSUPPORTED',reason:'Independent hand-labelled expected fact and original evidence'});
function read(docs=documents,extra={}) {
 return readCorpusWithModel(docs,{readerId:'fixture-reader-v1',reader:({documentId})=>proposals.filter(p=>documents.find(d=>d.id===documentId)?.text.includes(p.quote)),...extra});
}

test('natural-language facts enter shared conditions, exception, correction, relation and edit path',async()=>{
 const reading=await read();
 const result=await buildModelCorpusIndex(documents,reading,{verifier,verifierId:'independent-hand-labels'});
 assert.equal(result.status,'VERIFIED_WITHIN_CLAIM_SCHEMA');
 const q=queryCorpus(result.index,{predicate:'費用',where:{op:'eq',predicate:'運行中',value:true},except:{op:'eq',predicate:'停止指定',value:true},aggregate:'sum'});
 assert.equal(q.value,120000);assert.equal(q.completeWithinSchema,true);assert.equal(result.index.superseded.length,1);
 const trace=traceCorpus(result.index,{subject:'東京組',via:['担当'],predicate:'地域'});
 assert.equal(trace.value,'東区');assert.equal(trace.evidence.length,2);
 for(const ev of trace.evidence)assert.equal([...documents.find(d=>d.id===ev.documentId).text].slice(ev.start,ev.end).join(''),ev.quote);
 const edits=result.index.current.filter(f=>f.subject==='東京組'&&f.predicate==='費用').map(f=>({documentId:f.source.documentId,sourceSha256:f.source.sha256,start:f.source.start,end:f.source.end,quote:f.source.quote,replacement:'東京組の費用は十三万円に改定された。'}));
 const output=editCorpus(documents,edits);
 assert.ok(output.find(d=>d.id==='correction').text.includes('十三万円'));assert.ok(documents[2].text.includes('十二万円'));
});

test('quoted false meaning is rejected before it reaches aggregation',async()=>{
 const reading=await read();reading.results[0].claims[0].fact.value=999;
 const result=await buildModelCorpusIndex(documents,reading,{verifier,verifierId:'independent-hand-labels'});
 assert.equal(result.status,'PARTIAL');assert.equal(result.unsupported.length,1);
 assert.ok(result.unknown.some(p=>p.reason==='UNVERIFIED_CORRECTION_TARGET'));
 assert.equal(queryCorpus(result.index,{subject:'東京組',predicate:'費用',aggregate:'sum'}).completeWithinSchema,false);
});

test('empty quoted read is unknown rather than empty verification success',async()=>{
 const reading=await readCorpusWithModel(documents,{readerId:'fixture',reader:()=>[]});
 assert.equal(reading.status,'NO_CLAIMS');assert.equal(reading.emptyChunks,3);
 const result=await buildModelCorpusIndex(documents,reading,{verifier,verifierId:'independent-hand-labels'});
 assert.equal(result.status,'UNKNOWN');assert.equal(result.index,null);
});

test('resume binds every checkpoint to entire original document even unchanged saved chunks',async()=>{
 const docs=[{id:'a',text:'first line\nsecond line'}],saved=[];
 await readCorpusWithModel(docs,{readerId:'fixture',maxChars:11,reader:({chunk})=>[{claim:chunk.text,quote:chunk.text}],onCheckpoint:r=>saved.push(r)});
 assert.ok(saved.length>1);
 const changed=[{id:'a',text:'first line\nrevised end'}];
 await assert.rejects(readCorpusWithModel(changed,{readerId:'fixture',maxChars:11,previous:[saved[0]],reader:()=>[]}),/Stale/);
 await assert.rejects(readCorpusWithModel(docs,{readerId:'fixture',maxChars:11,previous:[saved[0],saved[0]],reader:()=>[]}),/Stale/);
});

test('quote whitespace and Unicode spans remain exact; wrong spans reject',async()=>{
 const docs=[{id:'a',text:'😀  冬季だけ運行する。'}];
 const reading=await readCorpusWithModel(docs,{reader:()=>[{claim:'rule',quote:'  冬季だけ運行する。',start:1,end:[...docs[0].text].length}],onCheckpoint:r=>{r.claims[0].quote='tampered';}});
 assert.equal(reading.results[0].claims[0].quote,'  冬季だけ運行する。');
 await assert.rejects(readCorpusWithModel(docs,{reader:()=>[{claim:'rule',quote:'冬季だけ運行する。',start:1,end:[...docs[0].text].length}]}),/span/);
});

test('unknown verifier and self verification do not create accepted semantics',async()=>{
 const reading=await read();
 await assert.rejects(buildModelCorpusIndex(documents,reading,{verifier,verifierId:'fixture-reader-v1'}),/Separate/);
 const result=await buildModelCorpusIndex(documents,reading,{verifier:()=>({status:'UNKNOWN',reason:'cannot establish entailment'}),verifierId:'independent'});
 assert.equal(result.status,'PARTIAL');assert.equal(result.index.current.length,0);
});

test('correction cannot erase unrelated conflicting same-field claim or reference missing identity',async()=>{
 const reading=await read();
 const extra={...proposals[0],id:'another-report',fact:{...proposals[0].fact,value:110000}};
 reading.results[0].claims.push(extra);
 const result=await buildModelCorpusIndex(documents,reading,{verifier:()=>({status:'SUPPORTED',reason:'fixture only'}),verifierId:'independent'});
 assert.equal(result.status,'PARTIAL');assert.equal(result.index.conflicts.length,1);
 reading.results[2].claims[0].fact.supersedes=['missing'];
 await assert.rejects(buildModelCorpusIndex(documents,reading,{verifier,verifierId:'independent'}),/correction target/);
});

test('partial query policy keeps valid rows but marks contradictions and type failures unknown',()=>{
 const index=scanCorpus([{id:'a',text:'a.amount = 3\nb.amount = 5\nb.amount = 7\nc.amount = "wrong"\na.active = true\nb.active = true\nc.active = true'}]);
 assert.throws(()=>queryCorpus(index,{predicate:'amount',aggregate:'sum'}),/contradiction/);
 const result=queryCorpus(index,{predicate:'amount',aggregate:'sum',errors:'partial'});
 assert.equal(result.status,'PARTIAL');assert.equal(result.value,3);assert.equal(result.unknown.length,2);assert.equal(result.completeWithinSchema,false);
 assert.throws(()=>queryCorpus(index,{predicate:'amount',aggregate:'bad',errors:'partial'}),/Unsupported/);
});

test('semantic builder rejects omitted chunks, changed source and duplicate claim identity',async()=>{
 const reading=await read();
 await assert.rejects(buildModelCorpusIndex(documents,{...reading,results:reading.results.slice(1)},{verifier,verifierId:'independent'}),/coverage/);
 await assert.rejects(buildModelCorpusIndex([{...documents[0],text:documents[0].text+'x'},...documents.slice(1)],reading,{verifier,verifierId:'independent'}),/manifest/);
 reading.results[0].claims.push({...reading.results[0].claims[0]});
 await assert.rejects(buildModelCorpusIndex(documents,reading,{verifier,verifierId:'independent'}),/Unique/);
});

test('semantic correction cycles and semantic budget are explicit failures',async()=>{
 const reading=await read();
 await assert.rejects(buildModelCorpusIndex(documents,reading,{verifier,verifierId:'independent',maxClaims:2}),/budget/);
 reading.results[0].claims[0].fact.kind='correction';reading.results[0].claims[0].fact.supersedes=['amount-new'];
 await assert.rejects(buildModelCorpusIndex(documents,reading,{verifier,verifierId:'independent'}),/cycle/);
});

test('embedded file model reader returns independently verified results and never writes originals',async()=>{
 const fs=await import('node:fs'),os=await import('node:os'),path=await import('node:path');
 const {analyzeCorpusFilesWithModel}=await import('./document-run.mjs');
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-model-corpus-'));
 try {
  const inputs=documents.map(d=>{const file=path.join(dir,d.id+'.txt');fs.writeFileSync(file,d.text);return {id:d.id,path:file};});
  const output=await analyzeCorpusFilesWithModel(inputs,{readerId:'fixture-reader-v1',reader:({documentId})=>proposals.filter(p=>documents.find(d=>d.id===documentId).text.includes(p.quote)),verifier,verifierId:'independent-hand-labels',query:{subject:'東京組',predicate:'費用',aggregate:'sum'}});
  assert.equal(output.query.value,120000);assert.equal(output.semantic.status,'VERIFIED_WITHIN_CLAIM_SCHEMA');
  assert.equal(sha256(fs.readFileSync(inputs[0].path,'utf8')),sha256(documents[0].text));
 }finally{fs.rmSync(dir,{recursive:true,force:true});}
});

test('semantic completeness derives empty chunks from original validated results, not metadata',async()=>{
 const docs=[{id:'two',text:'A is red.\nB is blue.'}];
 const reading=await readCorpusWithModel(docs,{readerId:'fixture',maxChars:10,reader:({chunk})=>chunk.start===0?[{id:'red',claim:'A is red.',quote:'A is red.',start:0,end:9,fact:{subject:'A',predicate:'color',value:'red'}}]:[]});
 assert.equal(reading.emptyChunks,1);
 reading.emptyChunks=0;
 const result=await buildModelCorpusIndex(docs,reading,{verifierId:'independent',verifier:()=>({status:'SUPPORTED',reason:'hand-labelled fixture'})});
 assert.equal(result.status,'PARTIAL');
 delete reading.emptyChunks;
 assert.equal((await buildModelCorpusIndex(docs,reading,{verifierId:'independent',verifier:()=>({status:'SUPPORTED',reason:'hand-labelled fixture'})})).status,'PARTIAL');
});


test('budgeted reader partitions serialized Unicode input without holes or over-limit calls',async()=>{
 const documents=[{id:'doc',text:('😀条件。\n\n日本語の原文。').repeat(37)}],seen=[];
 const result=await readCorpusWithModel(documents,{maxChars:25,maxInputBytes:225,readerId:'fixed',
   readerInputFits:request=>[...request.chunk.text].length<=8,
   reader:request=>{seen.push(request);assert.ok(Buffer.byteLength(JSON.stringify(request))<=225);return[];}});
 assert.equal(seen.map(r=>r.chunk.text).join(''),documents[0].text);
 assert.deepEqual(seen.map(r=>r.chunk.index),Array.from(seen.keys()));
 for(let i=0;i<seen.length;i++){
  const {start,end,text}=seen[i].chunk;
  assert.equal(start,i?seen[i-1].chunk.end:0);
  assert.equal(end-start,[...text].length);
  assert.ok(end-start<=8);
 }
 assert.equal(result.chunksRead,seen.length);
 await assert.rejects(readCorpusWithModel(documents,{maxInputBytes:1,reader:()=>{assert.fail('over-budget call');}}),/one source character/);
});

test('oversized verification is unknown without a callback and cannot become a complete aggregate',async()=>{
 const documents=[{id:'source',text:'a.amount = 12'}],quote=documents[0].text;
 const reading=await readCorpusWithModel(documents,{readerId:'reader',reader:()=>[{id:'a',claim:'a.amount is 12',quote,start:0,end:[...quote].length,fact:{subject:'a',predicate:'amount',value:12}}]});
 const result=await buildModelCorpusIndex(documents,reading,{maxInputBytes:60,verifierId:'verifier',
   verifier:()=>{assert.fail('over-budget verification reached the callback');}});
 assert.equal(result.status,'PARTIAL');
 assert.equal(result.unknown[0].reason,'INPUT_BUDGET_INSUFFICIENT');
 assert.equal(result.index.modelVerification.budgetSkippedClaims,1);
 assert.equal(queryCorpus(result.index,{predicate:'amount',aggregate:'sum'}).completeWithinSchema,false);
});

test('closed-corpus results cannot lose uncertainty from an unrelated rejected claim',async()=>{
 const documents=[{id:'source',text:'a=12\nb=7'}];
 const reading=await readCorpusWithModel(documents,{readerId:'reader',reader:()=>[
   {id:'a',claim:'a is 12',quote:'a=12',start:0,end:4,fact:{subject:'a',predicate:'amount',value:12}},
   {id:'b',claim:'b is 7',quote:'b=7',start:5,end:8,fact:{subject:'b',predicate:'amount',value:7}},
 ]});
 const result=await buildModelCorpusIndex(documents,reading,{verifierId:'host-verifier',
   verifier:({claim})=>({status:claim.id==='b'?'UNKNOWN':'SUPPORTED',reason:'test evidence',verifierId:'untrusted'})});
 const query=queryCorpus(result.index,{predicate:'amount',aggregate:'sum'});
 assert.equal(query.value,12);
 assert.equal(query.status,'PARTIAL');
 assert.equal(query.completeWithinSchema,false);
 assert.equal(result.accepted[0].verification.verifierId,'host-verifier');
});
