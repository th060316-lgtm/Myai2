import test from 'node:test';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {execFileSync} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import {analyzeCorpusFiles} from './document-run.mjs';
import assert from 'node:assert/strict';
import {scanCorpus,queryCorpus,traceCorpus,editCorpus,readCorpusWithModel} from './corpus-core.mjs';
import {sha256,extractConditions,extractCausal,qaOverDocument} from './document-core.mjs';

const docs=[
 {id:'orders',text:'😀\nA.amount = 10\nB.amount = 20\nC.amount = 30\nA.active = true\nB.active = true\nC.active = true\nA.exempt = false\nB.exempt = false\nC.exempt = true\nA.owner = "team1"\n'},
 {id:'corrections',text:'B.amount = 25 @2\nA.amount = 15 @1\nteam1.region = "east"\n'},
];

test('full-source corrections, conditions and exceptions aggregate with exact Unicode evidence',()=>{
 const index=scanCorpus(docs);
 const out=queryCorpus(index,{predicate:'amount',where:{op:'eq',predicate:'active',value:true},except:{op:'eq',predicate:'exempt',value:true},aggregate:'sum'});
 assert.equal(out.value,40); assert.equal(out.rows.length,2);assert.equal(out.excluded.length,1);assert.equal(index.superseded.length,2);
 for(const f of index.facts){const d=docs.find(d=>d.id===f.source.documentId);assert.equal([...d.text].slice(f.source.start,f.source.end).join(''),f.source.quote);assert.equal([...d.text].slice(f.source.valueStart,f.source.valueEnd).join(''),f.source.valueQuote);}
 assert.equal(traceCorpus(index,{subject:'A',via:['owner'],predicate:'region'}).value,'east');
});

test('same revision disagreement refuses answer rather than silently last-wins',()=>{
 const index=scanCorpus([{id:'a',text:'A.amount = 1\n'},{id:'b',text:'A.amount = 2\n'}]);
 assert.equal(index.conflicts.length,1);
 assert.throws(()=>queryCorpus(index,{predicate:'amount',aggregate:'sum'}),/contradiction/);
});

test('missing conditions remain unknown, strict numbers, chained relations and cycles',()=>{
 const index=scanCorpus([{id:'a',text:'a.amount = 2\nb.amount = 4\na.active = true\na.parent = "b"\nb.parent = "a"\n'}]);
 const result=queryCorpus(index,{predicate:'amount',where:{op:'eq',predicate:'active',value:true},aggregate:'sum'});
 assert.equal(result.value,2);assert.equal(result.unknown.length,1);assert.equal(result.completeWithinSchema,false);
 assert.equal(traceCorpus(index,{subject:'a',via:['parent','parent'],predicate:'amount'}).status,'CYCLE');
 assert.throws(()=>queryCorpus(index,{predicate:'parent',aggregate:'sum'}),/Numeric/);
});

test('declarative natural-language patterns carry original citation',()=>{
 const docs=[{id:'jp',text:'東京支社の売上は120です。\n大阪支社の売上は80です。\n未認識の自然文は解釈済みと主張しません。'}];
 const index=scanCorpus(docs,{extractors:[{pattern:'(?<subject>.+?)の(?<predicate>売上)は(?<value>\\d+)です。',flags:'u'}]});
 assert.equal(queryCorpus(index,{predicate:'売上',aggregate:'sum'}).value,200);
 assert.equal(index.coverage.unrecognizedNonemptyLines,1);
});

test('cross-document edits are hash/span guarded and do not mutate sources',()=>{
 const index=scanCorpus(docs), selected=index.current.filter(f=>f.predicate==='amount'&&f.value<=30);
 const edits=selected.map(f=>({documentId:f.source.documentId,sourceSha256:f.source.sha256,start:f.source.valueStart,end:f.source.valueEnd,quote:f.source.valueQuote,replacement:String(f.value+1)}));
 const changed=editCorpus(docs,edits);
 assert.equal(queryCorpus(scanCorpus(changed),{predicate:'amount',aggregate:'sum'}).value,73);
 assert.equal(queryCorpus(scanCorpus(docs),{predicate:'amount',aggregate:'sum'}).value,70);
 assert.throws(()=>editCorpus(docs,[{...edits[0],sourceSha256:'bad'}]),/Stale/);
 assert.throws(()=>editCorpus(docs,[...edits,edits[0]]),/Overlapping/);
 assert.throws(()=>scanCorpus([{id:'x',text:'__proto__.x = 1'}]),/identity/);
});

test('model reader checks every chunk and rejects invented quote and stale checkpoint',async()=>{
 let calls=0;
 const docs=[{id:'a',text:'first sentence.\nlast sentence.'}];
 const result=await readCorpusWithModel(docs,{maxChars:12,reader:async({chunk})=>{calls++;return [{claim:'source fragment',quote:chunk.text}];}});
 assert.equal(calls,result.chunksRead);assert.ok(calls>1);
 await readCorpusWithModel(docs,{maxChars:12,previous:result.results,reader:()=>assert.fail('should reuse')});
 await assert.rejects(readCorpusWithModel(docs,{maxChars:12,reader:()=>[{claim:'made up',quote:'invented'}]}),/Ungrounded/);
 await assert.rejects(readCorpusWithModel([{id:'a',text:'changed sentence.'}],{maxChars:12,previous:result.results,reader:()=>[]}),/Stale/);
});

test('Unicode condition/causal spans and absent-identifier extraction remain faithful',()=>{
 const text='😀先頭。冬季のみ適用される。😀遅延は通信障害によるため、再試行する。';
 for(const f of [...extractConditions(text),...extractCausal(text)])assert.equal([...text].slice(f.start,f.end).join(''),f.text);
 assert.equal(qaOverDocument('試験環境ではこの条件を適用しない。','存在しない識別子 ZZZZ-9999').answer,null);
 assert.ok(qaOverDocument('The winter rule applies.','winter-only').answer?.includes('winter')); // Natural hyphenated words are not numeric identifiers.
});

test('model-reader interruption emits resumable checkpoints and changed reader identity is rejected',async()=>{
 const documents=[{id:'a',text:'first line\nsecond line\nthird line'}],saved=[];
 let count=0;
 await assert.rejects(readCorpusWithModel(documents,{readerId:'local-v1',maxChars:10,onCheckpoint:r=>saved.push(r),reader:({chunk})=>{if(++count===2)throw Error('interrupted');return [{claim:'fragment',quote:chunk.text}];}}),/interrupted/);
 assert.equal(saved.length,1);
 let calls=0;
 const result=await readCorpusWithModel(documents,{readerId:'local-v1',maxChars:10,previous:saved,reader:({chunk})=>{calls++;return [{claim:'fragment',quote:chunk.text}];}});
 assert.equal(calls,result.chunksRead-1);
 await assert.rejects(readCorpusWithModel(documents,{readerId:'local-v2',maxChars:10,previous:saved,reader:()=>[]}),/Stale/);
});

test('existing document runner exposes multi-source analysis through direct API and real CLI',()=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-corpus-'));
 try {
  fs.writeFileSync(path.join(dir,'a.txt'),'a.amount = 12\n');fs.writeFileSync(path.join(dir,'b.txt'),'b.amount = 7\n');
  const inputs=[{id:'a',path:path.join(dir,'a.txt')},{id:'b',path:path.join(dir,'b.txt')}],options={query:{predicate:'amount',aggregate:'sum'}};
  assert.equal(analyzeCorpusFiles(inputs,options).value,19);
  const manifest=path.join(dir,'manifest.json');fs.writeFileSync(manifest,JSON.stringify({inputs,options}));
  const result=JSON.parse(execFileSync(process.execPath,[fileURLToPath(new URL('./document-run.mjs',import.meta.url)),'corpus',manifest],{encoding:'utf8'}));
  assert.equal(result.value,19);assert.equal(result.rows.length,2);
 }finally {fs.rmSync(dir,{recursive:true,force:true});}
});

test('missing aggregate values and unknown predicates cannot masquerade as complete',()=>{
 const index=scanCorpus([{id:'a',text:'a.amount = 5\na.active = true\nb.active = true\n'}]);
 const result=queryCorpus(index,{predicate:'amount',where:{op:'eq',predicate:'active',value:true},aggregate:'sum'});
 assert.equal(result.value,5);assert.equal(result.completeWithinSchema,false);assert.deepEqual(result.unknown,[{subject:'b',reason:'MISSING_VALUE'}]);
 assert.equal(queryCorpus(index,{predicate:'typoAmount',aggregate:'sum'}).completeWithinSchema,false);
 const explicit=queryCorpus(index,{predicate:'amount',subjects:['a','b'],aggregate:'sum'});
 assert.equal(explicit.completeWithinSchema,false);
 const any=queryCorpus(index,{predicate:'amount',where:{op:'any',args:[{op:'eq',predicate:'active',value:true},{op:'eq',predicate:'missing',value:true}]}});
 assert.equal(any.rows.length,1); // true OR unknown is true
 const all=queryCorpus(index,{predicate:'amount',where:{op:'all',args:[{op:'eq',predicate:'active',value:false},{op:'eq',predicate:'missing',value:true}]}});
 assert.equal(all.excluded.length,1); // false AND unknown is false
});
