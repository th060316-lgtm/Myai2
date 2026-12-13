import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createWorkExecutor } from './work-executor.mjs';
function setup(t,extra={}) {
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-work-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const make=(opts={})=>createWorkExecutor({storageRoot:path.join(root,'state'),allowedRoots:[root],authorize:()=>({allowed:true}),context:{ids:{project:14,longTerm:16,major:26,medium:'M2-2.1'},snapshot:'v1'},...extra,...opts});
 const put=(p,data)=>{const dest=path.join(root,p);fs.writeFileSync(dest,typeof data==='string'?data:JSON.stringify(data));return dest;};
 return {root,make,put};
}
test('natural goal discovers CSV aggregation stages and publishes independently checked real JSON',async t=>{
 const {root,make,put}=setup(t),source=put('income.csv','部門,金額\n北,12\n南,7\n北,8\n'),output=path.join(root,'report.json');
 const state=await make().run({goal:'部門ごとに金額を合計し集計表を作成',source,output},{id:'income'});
 assert.equal(state.status,'ACCEPTED');assert.deepEqual(JSON.parse(fs.readFileSync(output)),{北:20,南:7});assert.equal(state.completed.length,3);assert.equal(state.metrics.interventions,0);assert.equal(state.metrics.rejectedResults,0);assert.match(fs.readFileSync(source,'utf8'),/北,12/);
});
test('document editing preserves Unicode and untouched text with independent replacement verification',async t=>{
 const {root,make,put}=setup(t),text='🦊規則：冬季のみ。\n例外：試験環境。\n証拠を保持。',source=put('policy.txt',text),output=path.join(root,'edited.txt');
 const s=await make().run({goal:'文書を編集して冬季を通年へ置換',source,output,edits:[{find:'冬季',replacement:'通年'}]});
 assert.equal(s.status,'ACCEPTED');assert.equal(fs.readFileSync(output,'utf8'),'🦊規則：通年のみ。\n例外：試験環境。\n証拠を保持。');assert.equal(fs.readFileSync(source,'utf8'),text);
});
test('record reconciliation uses existing executor and writes real missing/changed report',async t=>{
 const {root,make,put}=setup(t),source=put('observed.json',[{id:'b',v:2},{id:'x',v:9}]),reference=put('expected.json',[{id:'a',v:1},{id:'b',v:3}]),output=path.join(root,'diff.json');
 const s=await make().run({goal:'記録を照合し差分報告',source,reference,output,keyField:'id',compareFields:['v']});
 assert.equal(s.status,'ACCEPTED');assert.deepEqual(JSON.parse(fs.readFileSync(output)),{missing:['a'],unexpected:['x'],changed:[{id:'b',field:'v',reference:3,actual:2}]});
});
test('incorrect executor output is rejected, alternate route repairs before publishing',async t=>{
 const {root,make,put}=setup(t),source=put('data.json',[{group:'a',value:8}]),output=path.join(root,'result.json');
 const engine=make({skills:[{id:'faulty.aggregate',execute:()=>({a:800}),verify:({input,result})=>result.a===input.source.data.reduce((n,r)=>n+r.value,0)}],planner:job=>({steps:[{id:'s',routes:[{skill:'source.read',input:{path:job.source}}]},{id:'t',routes:[{skill:'faulty.aggregate',input:{source:{$step:'s'},job}},{skill:'aggregate.transform',input:{source:{$step:'s'},job}}]},{id:'a',routes:[{skill:'artifact.publish',input:{value:{$step:'t'},path:job.output,kind:'aggregate'}}]}]})});
 const s=await engine.run({goal:'集計',source,output});assert.equal(s.status,'ACCEPTED');assert.equal(s.metrics.rejectedResults,1);assert.equal(s.metrics.fallbacks,1);assert.deepEqual(JSON.parse(fs.readFileSync(output)),{a:8});
});
test('pause and new executor resume reverify inputs, preserve completed steps, then publish',async t=>{
 const {root,make,put}=setup(t),source=put('data.json',[{g:'x',v:5}]),output=path.join(root,'result.json'),job={goal:'sum',source,output};
 const paused=await make().run(job,{id:'resume',maxSteps:2});assert.equal(paused.status,'PAUSED');assert.equal(paused.completed.length,2);assert.equal(fs.existsSync(output),false);
 const done=await make().run(job,{id:'resume'});assert.equal(done.status,'ACCEPTED');assert.equal(done.attempts.length,3);assert.deepEqual(JSON.parse(fs.readFileSync(output)),{x:5});
 const again=await make().run(job,{id:'resume'});assert.equal(again.status,'ACCEPTED');assert.equal(again.attempts.length,3);
});
test('source drift on resume blocks before any new artifact is written',async t=>{
 const {root,make,put}=setup(t),source=put('data.json',[{g:'x',v:5}]),output=path.join(root,'result.json'),job={goal:'sum',source,output};
 await make().run(job,{id:'drift',maxSteps:1});fs.writeFileSync(source,JSON.stringify([{g:'x',v:9}]));const s=await make().run(job,{id:'drift'});assert.equal(s.status,'BLOCKED');assert.match(s.unresolved,/evidence drift/);assert.equal(fs.existsSync(output),false);
});
test('host denies operation without widening permissions or publishing output',async t=>{
 const {root,make,put}=setup(t),source=put('data.json',[{g:'x',v:1}]),output=path.join(root,'result.json');
 const s=await make({authorize:({operationId})=>({allowed:operationId!=='work.aggregate.transform'})}).run({goal:'sum',source,output});assert.equal(s.status,'BLOCKED');assert.equal(fs.existsSync(output),false);assert.equal(s.completed.length,1);assert.match(s.attempts.at(-1).reason,/HOST_DENIED/);
});
test('existing output is preserved and never falsely accepted',async t=>{
 const {make,put}=setup(t),source=put('data.json',[{g:'x',v:1}]),output=put('result.json','original');const s=await make().run({goal:'sum',source,output});assert.equal(s.status,'BLOCKED');assert.equal(fs.readFileSync(output,'utf8'),'original');
});
test('path traversal and symlink escapes fail within trusted boundary',async t=>{
 const {root,make,put}=setup(t),outside=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-out-'));t.after(()=>fs.rmSync(outside,{recursive:true,force:true}));fs.writeFileSync(path.join(outside,'outside.txt'),'secret');fs.symlinkSync(outside,path.join(root,'escape'),'dir');
 const s=await make().run({goal:'edit',source:path.join(root,'escape','outside.txt'),output:path.join(root,'result.txt'),edits:[{find:'secret',replacement:'x'}]});assert.equal(s.status,'BLOCKED');assert.equal(fs.existsSync(path.join(root,'result.txt')),false);
});
test('changing job or authority context cannot reuse prior checkpoint',async t=>{
 const {root,make,put}=setup(t),source=put('data.json',[{g:'x',v:1}]),output=path.join(root,'out.json'),job={goal:'sum',source,output};await make().run(job,{id:'scope',maxSteps:1});
 assert.match((await make().run({...job,goal:'another sum'},{id:'scope'})).unresolved,/authority context drift/);
 assert.match((await make({context:{snapshot:'new'}}).run(job,{id:'scope'})).unresolved,/authority context drift/);
});
test('model plan cannot evade task acceptance with a wrong but self-consistent artifact',async t=>{
 const {root,make,put}=setup(t),source=put('data.json',[{g:'x',v:1}]),output=path.join(root,'bad.json');
 const s=await make({planner:job=>({steps:[{id:'a',routes:[{skill:'artifact.publish',input:{value:{x:99},path:job.output,kind:'aggregate'}}]}]})}).run({goal:'sum',source,output});assert.equal(s.status,'BLOCKED');assert.match(s.attempts[0].reason,/before publication/);assert.equal(fs.existsSync(output),false);
});
test('cancel signal pauses, concurrent same ID cannot enter, malformed plan cannot execute',async t=>{
 const {root,make,put}=setup(t),source=put('data.json',[{g:'x',v:1}]),output=path.join(root,'out.json'),job={goal:'sum',source,output},signal=new AbortController();signal.abort();const paused=await make().run(job,{id:'cancel',signal:signal.signal});assert.equal(paused.status,'PAUSED');assert.equal(paused.completed.length,0);
 fs.writeFileSync(path.join(root,'state','work-runs','locked.json.lock'),'lock');await assert.rejects(()=>make().run(job,{id:'locked'}),/EEXIST/);
 await assert.rejects(()=>make({planner:()=>({steps:[{id:'x',routes:[{skill:'shell.execute'}]}]})}).run(job),/unregistered/);
 await assert.rejects(()=>make().run({...job,output:source}),/must differ/);
});

test('actual process interruption releases stale lock and resumes an idempotent trusted skill',async t=>{
 const {spawnSync}=await import('node:child_process');
 const {root,make,put}=setup(t),source=put('data.json',[{g:'x',v:2}]),output=path.join(root,'out.json'),marker=path.join(root,'marker'),job={goal:'sum',source,output};
 const planner=job=>({steps:[{id:'probe',routes:[{skill:'test.interrupt',input:{}}]},{id:'s',routes:[{skill:'source.read',input:{path:job.source}}]},{id:'t',routes:[{skill:'aggregate.transform',input:{source:{$step:'s'},job}}]},{id:'a',routes:[{skill:'artifact.publish',input:{value:{$step:'t'},path:job.output,kind:'aggregate'}}]}]});
 const script=`import fs from 'node:fs';import {createWorkExecutor} from ${JSON.stringify(new URL('./work-executor.mjs',import.meta.url).href)};const marker=${JSON.stringify(marker)};const e=createWorkExecutor({storageRoot:${JSON.stringify(path.join(root,'state'))},allowedRoots:[${JSON.stringify(root)}],authorize:()=>({allowed:true}),context:{ids:{project:14,longTerm:16,major:26,medium:'M2-2.1'},snapshot:'v1'},planner:${planner.toString()},skills:[{id:'test.interrupt',idempotent:true,execute:()=>{fs.writeFileSync(marker,'once',{flag:'wx'});process.exit(7)},verify:()=>true}]});await e.run(${JSON.stringify(job)},{id:'crash'});`;
 const child=spawnSync(process.execPath,['--input-type=module','-e',script],{encoding:'utf8'});assert.equal(child.status,7,child.stderr);
 const resumed=await make({planner,skills:[{id:'test.interrupt',idempotent:true,execute:()=>({marker:'once'}),verify:()=>fs.readFileSync(marker,'utf8')==='once'}]}).run(job,{id:'crash'});
 assert.equal(resumed.status,'ACCEPTED');assert.equal(fs.readFileSync(marker,'utf8'),'once');assert.deepEqual(JSON.parse(fs.readFileSync(output)),{x:2});
});
test('interrupted skill without explicit idempotency blocks replay and preserves its side effect',async t=>{
 const {root,make,put}=setup(t),source=put('data.json',[{g:'x',v:2}]),output=path.join(root,'out.json'),job={goal:'sum',source,output};
 const plan={steps:[{id:'effect',routes:[{skill:'custom.effect',input:{}}]}]};let executed=0;
 const engine=make({planner:()=>plan,skills:[{id:'custom.effect',execute:()=>{executed++;return true},verify:()=>true}],accept:()=>true});
 const s=await engine.run(job,{id:'interrupted',maxSteps:0});s.current={step:'effect',route:0};fs.writeFileSync(path.join(root,'state','work-runs','interrupted.json'),JSON.stringify(s));
 const resumed=await engine.run(job,{id:'interrupted'});assert.equal(resumed.status,'BLOCKED');assert.match(resumed.unresolved,/host recovery/);assert.equal(executed,0);
});
test('reconciliation ordering matches executor across case and Japanese identifiers',async t=>{
 const {root,make,put}=setup(t),reference=put('ref.json',[{id:'Z',v:1},{id:'a',v:2},{id:'日本',v:3}]),source=put('rows.json',[{id:'a',v:4},{id:'日本',v:5},{id:'Z',v:6}]),output=path.join(root,'out.json');
 const s=await make().run({goal:'照合',source,reference,output,keyField:'id',compareFields:['v']});assert.equal(s.status,'ACCEPTED');assert.deepEqual(JSON.parse(fs.readFileSync(output)).changed.map(x=>x.id),['Z','a','日本']);
});
test('explicit numeric columns reject null, booleans, arrays, blank and non-decimal coercions',async t=>{
 const {root,make,put}=setup(t);
 for(const [i,value] of [null,true,[],{},'', '  ','0x10','NaN','Infinity'].entries()){
  const source=put('bad-'+i+'.json',[{g:'a',v:value}]),output=path.join(root,'bad-'+i+'-out.json');
  const s=await make().run({goal:'sum',kind:'aggregate',group:'g',value:'v',source,output});assert.equal(s.status,'BLOCKED',JSON.stringify(value));assert.equal(fs.existsSync(output),false);
 }
 const source=put('valid.csv','g,v\na,1.5\na,-2e1\n'),output=path.join(root,'valid-out.json');
 const s=await make().run({goal:'sum',group:'g',value:'v',source,output});assert.equal(s.status,'ACCEPTED');assert.deepEqual(JSON.parse(fs.readFileSync(output)),{a:-18.5});
});

test('F-8 strict CSV rejects text following a closed quote and accepts quoted CRLF/escaped quotes',async t=>{
 const {root,make,put}=setup(t);
 const bad=put('bad.csv','g,v\n"a"b,1\n'),badOut=path.join(root,'bad.json');
 const rejected=await make().run({goal:'sum',source:bad,output:badOut,group:'g',value:'v'});assert.equal(rejected.status,'BLOCKED');assert.equal(fs.existsSync(badOut),false);
 const valid=put('valid.csv','g,v\r\n"a""b",3\r\n"multi\r\nline",2\r\n"a""b",4\r\n'),out=path.join(root,'valid.json');
 assert.equal((await make().run({goal:'sum',source:valid,output:out,group:'g',value:'v'})).status,'ACCEPTED');assert.deepEqual(JSON.parse(fs.readFileSync(out)),{'a"b':7,'multi\r\nline':2});
});
test('Grok TSV concept integrated into actual executor with strict quote handling',async t=>{
 const {root,make,put}=setup(t),source=put('valid.tsv','g\tv\r\na\t3\r\na\t4\r\n'),out=path.join(root,'out.json');
 assert.equal((await make().run({goal:'sum',source,output:out,group:'g',value:'v'})).status,'ACCEPTED');assert.deepEqual(JSON.parse(fs.readFileSync(out)),{a:7});
 const bad=put('bad.tsv','g\tv\n"a"b\t1\n'),badOut=path.join(root,'bad.json');assert.equal((await make().run({goal:'sum',source:bad,output:badOut,group:'g',value:'v'})).status,'BLOCKED');assert.equal(fs.existsSync(badOut),false);
});
