'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {pathToFileURL}=require('node:url');
const {createNativeService}=require('./native-service.cjs');
const scope={workspaceId:17,threadId:2,userId:9};
const execution=process.env.MYAI2_EXECUTION_ASSETS??path.join(__dirname,'..');
const documents=process.env.MYAI2_DOCUMENT_ASSETS??path.join(__dirname,'..');
const ready=fs.existsSync(path.join(execution,'work-executor.mjs'))&&fs.existsSync(path.join(documents,'corpus-core.mjs'));
function setup(t,planner) {
  const root=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-native-'));
  t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  const source=path.join(root,'ledger.csv'),output=path.join(root,'summary.json');
  fs.writeFileSync(source,'team,cost\na,3\na,5\nb,7\n');
  const config={enabled:true,userIds:[9],allowedRoots:[root],goals:{ids:{project:14,longTerm:16,major:26,medium:7450849551},snapshot:'trusted-goal-v1'},resources:{documents:[{id:'source',path:path.join(root,'facts.txt')}]}};
  fs.writeFileSync(config.resources.documents[0].path,'store.amount = 10 @1\nstore.amount = 15 @2\nstore.enabled = true @1\n');
  const options={storageRoot:path.join(root,'state'),getConfig:()=>config,loadExecutor:()=>import(pathToFileURL(path.join(execution,'work-executor.mjs')).href),loadCorpus:()=>import(pathToFileURL(path.join(documents,'corpus-core.mjs')).href),planner:planner??(async()=>({kind:'work',job:{kind:'aggregate',source,output,group:'team',value:'cost'}}))};
  return {root,source,output,config,options,service:createNativeService(options)};
}
test('disabled host falls through without importing unavailable capabilities',async()=>{const s=createNativeService({storageRoot:'/unused',getConfig:()=>null,planner:()=>{throw Error('must not plan');}});assert.equal(await s.handle('normal chat',scope),null);assert.equal(await s.handle('@agent task',scope),null);});
test('natural intent produces a real verified artifact and durable scoped experience',{skip:!ready},async t=>{
 const f=setup(t);const out=await f.service.handle('チーム別の費用を集計して保存して',scope,{requestId:'turn-1'});
 assert.equal(out.operation,'work');assert.equal(out.status,'ACCEPTED');assert.deepEqual(JSON.parse(fs.readFileSync(f.output,'utf8')),{a:8,b:7});
 assert.equal(out.evidence.goals.snapshot,'trusted-goal-v1');assert.equal(fs.readdirSync(path.join(f.root,'state')).length,1);
 const saved=fs.readFileSync(path.join(f.root,'state',fs.readdirSync(path.join(f.root,'state'))[0],'experience','experiences.jsonl'),'utf8');assert.match(saved,/execution_record/);
 const resumed=createNativeService({...f.options,planner:async()=>({kind:'resume'})});const recovered=await resumed.handle('前の作業を再開',scope,{requestId:'resume-1'});
 assert.equal(recovered.status,'ACCEPTED');assert.equal(recovered.result.metrics.interventions,1);
 const repeated=await resumed.handle('前の作業を再開',scope,{requestId:'resume-1'});
 assert.equal(repeated.replayed,true);assert.equal(repeated.result.metrics.interventions,1);
 assert.equal((await resumed.handle('再開', {...scope,threadId:3})).status,'FAILED');
 f.config.goals.snapshot='changed';assert.match((await resumed.handle('再開',scope)).error,/snapshot changed/);
});
test('host scope and paths cannot be widened by model plan',{skip:!ready},async t=>{
 const f=setup(t);f.options.planner=async()=>({kind:'work',job:{kind:'aggregate',source:f.source,output:path.join(os.tmpdir(),'outside-'+Date.now()),group:'team',value:'cost',allowedRoots:[os.tmpdir()],context:{snapshot:'forged'}}});
 const s=createNativeService(f.options);const r=await s.handle('集計',scope);assert.notEqual(r.status,'ACCEPTED');assert.equal(fs.existsSync(f.output),false);
 assert.equal(await s.handle('集計',{...scope,userId:10}),null);
});
test('corpus query directly scans configured real sources and retains revision evidence',{skip:!ready},async t=>{
 const f=setup(t,async()=>({kind:'corpus',query:{predicate:'amount',where:{op:'eq',predicate:'enabled',value:true},aggregate:'sum'}}));
 const r=await f.service.handle('有効な店舗の最新金額を集計',scope);assert.equal(r.operation,'corpus');assert.equal(r.result.value,15);assert.equal(r.result.completeWithinSchema,true);assert.ok(r.result.rows[0].evidence.length);
});
test('second busy request cannot release first request lock',{skip:!ready},async t=>{
 let release;const wait=new Promise(r=>release=r);const f=setup(t,async()=>{await wait;return {kind:'chat'};});
 const first=f.service.handle('one',scope);await new Promise(r=>setImmediate(r));
 assert.equal((await f.service.handle('two',scope)).status,'BUSY');assert.equal((await f.service.handle('three',scope)).status,'BUSY');release();assert.equal(await first,null);
});
test('offline goal records validate parents and cannot contradict configured IDs',{skip:!ready},async t=>{
 const f=setup(t);f.config.goals.records={project:{number:14},longTerm:{number:16,body:'Parent-Project: #14'},major:{number:26,body:'直属親：#16（Project #14）。横断依存は親子関係ではない。'},medium:{id:7450849551,body:'Parent-Major: #26'}};
 let r=await f.service.handle('チームごとに集計',scope);assert.equal(r.status,'ACCEPTED');assert.equal(r.evidence.hierarchyBasis,'HOST_RECORD_PARENT_CHECKED');
 f.config.goals.records.major.body='直属親：#18（Project #14）。横断依存は親子関係ではない。';r=await f.service.handle('続行',scope);assert.match(r.error,/contradict/);
});
test('two service instances share a scope lease and cannot read private state as job input',{skip:!ready},async t=>{
 let release;const wait=new Promise(r=>release=r);const f=setup(t,async()=>{await wait;return {kind:'chat'};});
 const first=f.service.handle('one',scope);await new Promise(r=>setImmediate(r));const second=createNativeService(f.options);
 assert.equal((await second.handle('two',scope)).status,'BUSY');release();assert.equal(await first,null);
 const key=fs.readdirSync(f.options.storageRoot)[0],privateFile=path.join(f.options.storageRoot,key,'secret.txt');fs.writeFileSync(privateFile,'private text');
 const attacker=createNativeService({...f.options,planner:async()=>({kind:'work',job:{kind:'edit',source:privateFile,output:f.output,edits:[{find:'private',replacement:'copied'}]}})});
 const out=await attacker.handle('copy internal memory',scope);assert.notEqual(out.status,'ACCEPTED');assert.equal(fs.existsSync(f.output),false);
});

test('F-1 planner failure falls through before any job, valid retry and denial still work',{skip:!ready},async t=>{
 const f=setup(t,async()=>{throw Error('fixture planner unavailable');});
 assert.equal(await f.service.handle('ordinary chat',scope),null);assert.equal(fs.existsSync(f.output),false);
 const stateDir=path.join(f.options.storageRoot,fs.readdirSync(f.options.storageRoot)[0]);assert.equal(fs.existsSync(path.join(stateDir,'scope.lock')),false);
 assert.equal(await f.service.handle('ordinary chat',{...scope,userId:10}),null);
 const resumed=createNativeService({...f.options,planner:async()=>({kind:'work',job:{kind:'aggregate',source:f.source,output:f.output,group:'team',value:'cost'}})});
 assert.equal((await resumed.handle('チーム別費用を集計',scope)).status,'ACCEPTED');assert.deepEqual(JSON.parse(fs.readFileSync(f.output)),{a:8,b:7});
});

test('transport retry replays request once, fresh request remains deliberate execution',{skip:!ready},async t=>{
 let calls=0;const f=setup(t,async()=>{calls++;return {kind:'work',job:{kind:'aggregate',source:f.source,output:f.output,group:'team',value:'cost'}};});
 const a=await f.service.handle('チーム別費用を集計',scope,{requestId:'same'});assert.equal(a.status,'ACCEPTED');
 const b=await createNativeService(f.options).handle('チーム別費用を集計',scope,{requestId:'same'});assert.equal(b.replayed,true);assert.equal(b.result.id,a.result.id);assert.equal(calls,1);
 const c=await f.service.handle('別の目的',scope,{requestId:'same'});assert.equal(c.status,'FAILED');assert.match(c.error,/different message/);assert.equal(calls,1);
 await f.service.handle('チーム別費用を集計',scope,{requestId:'intentional-new'});assert.equal(calls,2,'fresh request is not silently collapsed by goal hash');
});
test('host intent hook receives unchanged original goal and resume keeps original authorization',{skip:!ready},async t=>{
 const seen=[];const f=setup(t);f.options.verifyIntent=async x=>{seen.push(x.originalGoal);return x.originalGoal==='チーム別費用を集計';};f.config.requireIndependentIntent=true;
 const s=createNativeService(f.options);const out=await s.handle('チーム別費用を集計',scope);assert.equal(out.status,'ACCEPTED');assert.deepEqual(seen,['チーム別費用を集計']);
 const resumed=createNativeService({...f.options,planner:async()=>({kind:'resume'})});assert.equal((await resumed.handle('再開',scope)).status,'ACCEPTED');assert.ok(seen.every(x=>x==='チーム別費用を集計'));
});
test('model corpus path requires independent host callbacks and preserves natural source',{skip:!ready},async t=>{
 const f=setup(t,async()=>({kind:'corpus',query:{predicate:'amount',aggregate:'sum'}}));f.config.resources.corpusMode='model';fs.writeFileSync(f.config.resources.documents[0].path,'北店の金額は15です。');
 const missing=await f.service.handle('全店金額を調べる',scope);assert.equal(missing.status,'FAILED');assert.match(missing.error,/Distinct trusted/);
 let read=false,verified=false;const s=createNativeService({...f.options,corpusReaderId:'reader-fixture',corpusVerifierId:'independent-fixture',corpusReader:async x=>{read=true;return [{id:'north-amount',claim:'北店の金額は15',quote:x.chunk.text,start:x.chunk.start,end:x.chunk.end,fact:{subject:'north',predicate:'amount',value:15}}];},corpusVerifier:async()=>{verified=true;return {status:'SUPPORTED',reason:'Independent fixed fixture expected amount15'};}});
 const out=await s.handle('全店金額を調べる',scope);assert.equal(out.operation,'corpus');assert.equal(read,true);assert.equal(verified,true);assert.equal(out.result.query.value,15);
 const again=await s.handle('全店金額を再照合',scope);assert.equal(again.result.reading.reusedChunks,1);
});

test('enabled workspace with incomplete work configuration leaves plain chat available',async()=>{
 const service=createNativeService({storageRoot:'/unused',getConfig:()=>({enabled:true,userIds:[9]}),planner:()=>{throw Error('incomplete work config must not dispatch');}});
 assert.equal(await service.handle('普通の会話です',scope),null);
});
test('native host gates explicit commands by workspace and user',t=>{
 const old=process.env.MYAI2_NATIVE_CONFIG;
 t.after(()=>{if(old===undefined)delete process.env.MYAI2_NATIVE_CONFIG;else process.env.MYAI2_NATIVE_CONFIG=old;});
 delete process.env.MYAI2_NATIVE_CONFIG;
 const {handleMyai2Chat}=require('./native-host.cjs');
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-policy-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 return (async()=>{
   assert.equal((await handleMyai2Chat('/myai2 help',scope)).status,'FAILED');
   process.env.MYAI2_NATIVE_CONFIG=path.join(root,'native.json');
   fs.writeFileSync(process.env.MYAI2_NATIVE_CONFIG,JSON.stringify({workspaces:{17:{enabled:true,userIds:[9]}}}));
   assert.equal((await handleMyai2Chat('/myai2 help',scope)).status,'INFO');
   assert.equal((await handleMyai2Chat('/myai2 help',{...scope,userId:10})).status,'FAILED');
 })();
});
