// Synthetic whole-source benchmark, not real model reasoning evidence.
// Retains the existing 2,578,890-character fixture as background, with relations
// and corrections distributed across independent documents.
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
import { fileURLToPath } from 'node:url';
import { buildSyntheticCorpus } from './fixtures.mjs';
import { scanCorpus, queryCorpus, traceCorpus, editCorpus } from './corpus-core.mjs';
import { sha256 } from './document-core.mjs';

export function buildRelationalFixture({accounts=10000,backgroundCharacters=4000000}={}) {
 const source=buildSyntheticCorpus({totalCharacters:backgroundCharacters});
 const head=[],tail=[],corrections=[];
 let expectedSum=0,expectedCount=0;
 for(let i=1;i<=accounts;i++) {
  const id=`account${i}`,amount=(i*37)%1000,active=i%3!==0,exempt=i%7===0;
  head.push(`${id}.amount = ${amount}\n${id}.owner = "team${i%11}"\n`);
  tail.push(`${id}.active = ${active}\n${id}.exempt = ${exempt}\n`);
  const effective=i%13===0?amount+17:amount;
  if(i%13===0)corrections.push(`${id}.amount = ${effective} @1\n`);
  if(active&&!exempt){expectedSum+=effective;expectedCount++;}
 }
 for(let i=0;i<11;i++)corrections.push(`team${i}.region = "region${i%3}"\n`);
 return {documents:[{id:'ledger',text:head.join('')+source.text+'\n'},{id:'conditions',text:tail.join('')},{id:'corrections',text:corrections.join('')}],expectedSum,expectedCount,accounts};
}

export function runCorpusBenchmark(outputDir, options={}) {
 const fixture=buildRelationalFixture(options),docs=fixture.documents;
 fs.mkdirSync(outputDir,{recursive:true});
 const started=performance.now(),index=scanCorpus(docs),scanMs=performance.now()-started;
 const q=performance.now(),result=queryCorpus(index,{predicate:'amount',where:{op:'eq',predicate:'active',value:true},except:{op:'eq',predicate:'exempt',value:true},aggregate:'sum'}),queryMs=performance.now()-q;
 assert.equal(result.value,fixture.expectedSum);assert.equal(result.rows.length,fixture.expectedCount);assert.equal(result.unknown.length,0);
 const relation=traceCorpus(index,{subject:'account1',via:['owner'],predicate:'region'});
 assert.equal(relation.value,'region1');assert.equal(relation.evidence.length,2);
 const selected=index.current.find(f=>f.subject==='account13'&&f.predicate==='amount');
 const selectedHead=index.current.find(f=>f.subject==='account1'&&f.predicate==='amount');
 const proposals=[selected,selectedHead].map(f=>({documentId:f.source.documentId,sourceSha256:f.source.sha256,start:f.source.valueStart,end:f.source.valueEnd,quote:f.source.valueQuote,replacement:String(f.value+1)}));
 const editStarted=performance.now(),edited=editCorpus(docs,proposals),editMs=performance.now()-editStarted;
 assert.equal(edited.find(d=>d.id==='corrections').text.includes(`account13.amount = ${selected.value+1} @1`),true);
 assert.equal(edited.find(d=>d.id==='ledger').text.startsWith(`account1.amount = ${selectedHead.value+1}\n`),true);
 assert.equal(sha256(docs[0].text),index.documents[0].sha256);
 for(const d of docs)fs.writeFileSync(path.join(outputDir,`${d.id}.txt`),d.text);
 fs.writeFileSync(path.join(outputDir,'all-input.txt'),docs.map(d=>d.text).join('\n'));
 const report={scope:'SYNTHETIC_DECLARATIVE_FULL_SOURCE_NOT_GENERAL_MODEL_COMPREHENSION',runtime:process.version,platform:process.platform,accounts:fixture.accounts,documents:index.documents,coverage:index.coverage,aggregate:{expected:fixture.expectedSum,actual:result.value,expectedCount:fixture.expectedCount,actualCount:result.rows.length,unknown:result.unknown.length},relations:{expected:'region1',actual:relation.value,evidenceEdges:relation.evidence.length},corrections:{superseded:index.superseded.length,unresolved:index.conflicts.length},crossDocumentEdit:{passed:true,sourcePreserved:true},timingMs:{scan:scanMs,query:queryMs,edit:editMs},memory:process.memoryUsage(),peakRSSKiB:process.resourceUsage().maxRSS,tokenCount:'MEASURE_SEPARATELY_WITH_MODEL_TOKENIZER',modelInference:'NOT_RUN'};
 fs.writeFileSync(path.join(outputDir,'corpus-report.json'),JSON.stringify(report,null,2));
 return report;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
 if(!process.argv[2])throw Error('Usage: node corpus-bench.mjs OUTPUT_DIR');
 console.log(JSON.stringify(runCorpusBenchmark(process.argv[2]),null,2));
}
