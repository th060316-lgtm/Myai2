'use strict';
// Actual core HTTP/DB/execution with fixture Ollama transport. This is NOT a model evaluation.
const fs=require('node:fs'),path=require('node:path'),os=require('node:os'),http=require('node:http');
const assert=require('node:assert/strict'),{spawn}=require('node:child_process'),{createRequire}=require('node:module');
if(process.env.MYAI2_QA_DISPOSABLE!=='1'||!process.env.MYAI2_QA_CORE)throw Error('Disposable core and explicit MYAI2_QA_DISPOSABLE=1 required');
const core=path.resolve(process.env.MYAI2_QA_CORE),server=path.join(core,'server'),outputRoot=process.env.MYAI2_QA_OUTPUT??process.cwd();
fs.mkdirSync(outputRoot,{recursive:true});const temporary=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-planner-http-'));
const source=path.join(temporary,'ledger.csv'),output=path.join(temporary,'summary.json'),configPath=path.join(temporary,'trusted-host.json');
const req=createRequire(path.join(server,'index.js'));const {PrismaClient}=req('@prisma/client');const db=new PrismaClient();
let app,fixture,workspace,boot='',fixtureCalls=[],plannerFault=null,wrongIntent=true;const port=Number(process.env.MYAI2_QA_PORT??39075),base='http://127.0.0.1:'+port;
const report={basis:'Actual full-core HTTP -> native-host planLocal -> loopback fixture Ollama inventory/chat -> real #26 filesystem artifact -> actual SQLite -> core restart -> native saved job resume',modelEvaluation:'NOT_RUN: planner JSON and model inventory are test fixtures; no language understanding or intelligence gain is claimed',checks:[]};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function start(){app=spawn(process.execPath,['index.js'],{cwd:server,env:{...process.env,NODE_ENV:'development',DISABLE_TELEMETRY:'true',SERVER_PORT:String(port),STORAGE_DIR:path.join(temporary,'internal-storage'),MYAI2_NATIVE_CONFIG:configPath,LLM_PROVIDER:'ollama',OLLAMA_BASE_PATH:'http://127.0.0.1:11434',NODE_OPTIONS:'--require='+path.join(__dirname,'offline-guard.cjs')},stdio:['ignore','pipe','pipe']});app.stdout.on('data',d=>boot+=d);app.stderr.on('data',d=>boot+=d);for(let i=0;i<100;i++){if(app.exitCode!==null)throw Error('Core exited before HTTP ready');try{if((await fetch(base+'/api/ping')).ok)return;}catch{}await pause(100);}throw Error('Core HTTP readiness timeout');}
async function stop(){if(!app||app.exitCode!==null)return;const exited=new Promise(r=>app.once('exit',r));app.kill('SIGTERM');await exited;}
async function chat(message){const r=await fetch(base+'/api/workspace/'+workspace.slug+'/stream-chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message}),signal:AbortSignal.timeout(20000)});assert.equal(r.status,200);const body=await r.text(),chunks=body.split('\n\n').filter(x=>x.startsWith('data: ')).map(x=>JSON.parse(x.slice(6)));const data=chunks.find(x=>x.type==='textResponseChunk');assert.ok(data,'native text response absent: '+body);assert.ok(chunks.find(x=>x.type==='finalizeResponseStream')?.chatId);return JSON.parse(data.textResponse);}
async function check(name,fn){await fn();report.checks.push({name,status:'PASS'});}
(async()=>{try{
 fs.writeFileSync(source,'team,cost\na,3\na,5\nb,7\n');const sourceBefore=fs.readFileSync(source);
 fixture=http.createServer(async(r,s)=>{try{const chunks=[];for await(const part of r)chunks.push(part);const body=Buffer.concat(chunks).toString();fixtureCalls.push({path:r.url,method:r.method});s.setHeader('content-type','application/json');if(r.url==='/api/tags'){s.end(JSON.stringify({models:['qwen-test','reader-fixture','verifier-fixture'].map(name=>({name,digest:'fixture-inventory-only',details:{family:'qwen'}}))}));return;}if(r.url==='/api/chat'&&plannerFault){s.writeHead(503).end(JSON.stringify({error:plannerFault}));return;}if(r.url==='/api/chat'){const request=JSON.parse(body);
if(request.model==='reader-fixture'){const supplied=JSON.parse(request.messages.find(x=>x.role==='user').content);s.end(JSON.stringify({done:true,message:{role:'assistant',content:JSON.stringify([{id:'tokyo-cost',claim:'東京の費用は40',quote:supplied.chunk.text,start:supplied.chunk.start,end:supplied.chunk.end,fact:{subject:'tokyo',predicate:'cost',value:40}}])}}));return;}
if(request.model==='verifier-fixture'){const supplied=JSON.parse(request.messages.find(x=>x.role==='user').content);assert.equal(supplied.sources[0].text,'東京の費用は40です。');assert.equal(supplied.claim.value,40);s.end(JSON.stringify({done:true,message:{role:'assistant',content:JSON.stringify({status:'SUPPORTED',reason:'Independent test oracle cost=40 and exact original Japanese source'})}}));return;}
assert.equal(request.model,'qwen-test');assert.equal(request.stream,false);const supplied=JSON.parse(request.messages.find(x=>x.role==='user').content);assert.equal(supplied.goals.snapshot,'fixture-host-goal-snapshot');assert.ok(supplied.skills.includes('artifact.publish'));const plan=supplied.goal.includes('資料金額')?{kind:'corpus',query:{predicate:'cost',aggregate:'sum'}}:supplied.goal.includes('独立確認')?{kind:'work',job:{kind:'aggregate',source:path.join(temporary,'intent-ledger.csv'),output:path.join(temporary,'intent-summary.json'),group:'team',value:wrongIntent?'units':'cost'}}:supplied.goal.includes('再開')?{kind:'resume'}:{kind:'work',job:{kind:'aggregate',source,output,group:'team',value:'cost',goal:'fixture goal must not replace original'}};s.end(JSON.stringify({model:'qwen-test',done:true,message:{role:'assistant',content:JSON.stringify(plan)},prompt_eval_count:1,eval_count:1}));return;}s.writeHead(404).end('{}');}catch(e){fixtureCalls.push({fixtureError:e.message});s.writeHead(500).end(JSON.stringify({error:e.message}));}});
 await new Promise(r=>fixture.listen(0,'127.0.0.1',r));const fixturePort=fixture.address().port;
 workspace=await db.workspaces.create({data:{name:'Fixture planner transport QA',slug:'planner-qa-'+require('node:crypto').randomUUID(),chatMode:'chat'}});
 fs.writeFileSync(configPath,JSON.stringify({workspaces:{[workspace.id]:{enabled:true,userIds:[null],allowedRoots:[temporary],goals:{ids:{project:14,longTerm:16,major:26,medium:7450849551},snapshot:'fixture-host-goal-snapshot',records:{project:{number:14},longTerm:{number:16,body:'Parent-Project: #14'},major:{number:26,body:'直属親：#16（Project #14）。横断依存は親子関係ではない。'},medium:{id:7450849551,body:'Parent-Major: #26'}}},model:{id:'qwen-test',endpoint:'http://127.0.0.1:'+fixturePort,timeoutMs:10000},resources:{inputFiles:[source],outputFiles:[output]}}}}));
 await start();let first;
 await check('natural HTTP message crosses real native planner transport and executor',async()=>{first=await chat('チーム別費用を集計して保存して');assert.equal(first.operation,'work',JSON.stringify(first));assert.equal(first.status,'ACCEPTED');assert.equal(first.evidence.hierarchyBasis,'HOST_RECORD_PARENT_CHECKED');assert.deepEqual(JSON.parse(fs.readFileSync(output,'utf8')),{a:8,b:7});assert.deepEqual(fs.readFileSync(source),sourceBefore);});
 await check('actual planner inventory and chat endpoints both used',async()=>{assert.equal(fixtureCalls.filter(x=>x.path==='/api/tags').length,1);assert.equal(fixtureCalls.filter(x=>x.path==='/api/chat').length,1);});
 await check('real DB persists accepted work and original user goal',async()=>{const saved=await db.workspace_chats.findMany({where:{workspaceId:workspace.id,include:true}});assert.equal(saved.length,1);assert.equal(saved[0].prompt,'チーム別費用を集計して保存して');const body=JSON.parse(JSON.parse(saved[0].response).text);assert.equal(body.status,'ACCEPTED');assert.equal(body.evidence.goals.snapshot,'fixture-host-goal-snapshot');});
 const bytesBefore=fs.readFileSync(output),mtimeBefore=fs.statSync(output).mtimeMs;await stop();await start();let resumed;
 await check('full core restart resumes saved native job through same transport',async()=>{resumed=await chat('前の作業を再開して');assert.equal(resumed.operation,'resume');assert.equal(resumed.status,'ACCEPTED');assert.equal(resumed.resume.id,first.resume.id);assert.deepEqual(fs.readFileSync(output),bytesBefore);assert.equal(fs.statSync(output).mtimeMs,mtimeBefore);assert.equal(fixtureCalls.filter(x=>x.path==='/api/tags').length,2);assert.equal(fixtureCalls.filter(x=>x.path==='/api/chat').length,2);});
 await check('restart resume stores second chat without duplicate artifact creation',async()=>{const saved=await db.workspace_chats.findMany({where:{workspaceId:workspace.id,include:true}});assert.equal(saved.length,2);assert.equal(JSON.parse(JSON.parse(saved[1].response).text).operation,'resume');assert.equal(fs.readdirSync(temporary).filter(x=>x==='summary.json').length,1);});
 await check('planner HTTP failure falls through to ordinary core provider without native failure result',async()=>{
   plannerFault='Injected planner outage';
   const r=await fetch(base+'/api/workspace/'+workspace.slug+'/stream-chat',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({message:'通常の質問を続けて'}),signal:AbortSignal.timeout(20000)});
   assert.equal(r.status,200);const body=await r.text();
   const chunks=body.split('\n\n').filter(x=>x.startsWith('data: ')).map(x=>JSON.parse(x.slice(6)));
   assert.ok(chunks.some(x=>x.type==='abort'),'Original unavailable provider error path expected: '+body);
   assert.ok(!body.includes('"status": "FAILED"'),'Planner failure must not become native execution failure');
   assert.deepEqual(fs.readFileSync(output),bytesBefore);
 });
 await check('planner recovery releases scope lease and resumes existing artifact',async()=>{
   plannerFault=null;const recovered=await chat('前の作業を再開して');
   assert.equal(recovered.status,'ACCEPTED');assert.equal(recovered.resume.id,first.resume.id);
   assert.deepEqual(fs.readFileSync(output),bytesBefore);assert.equal(fs.statSync(output).mtimeMs,mtimeBefore);
   assert.deepEqual(fs.readFileSync(source),sourceBefore);
 });
 const intentSource=path.join(temporary,'intent-ledger.csv'),intentOutput=path.join(temporary,'intent-summary.json');
 const intentGoal='チーム別費用を集計して保存して（独立確認）';
 fs.writeFileSync(intentSource,'team,cost,units\na,3,100\na,5,200\nb,7,300\n');
 const configuration=JSON.parse(fs.readFileSync(configPath,'utf8')),wc=configuration.workspaces[workspace.id];
 wc.requireIndependentIntent=true;
 const goalHash=require('node:crypto').createHash('sha256').update(JSON.stringify(intentGoal)).digest('hex');
 wc.resources.workIntents={[goalHash]:{goal:intentGoal,kind:'aggregate',source:intentSource,output:intentOutput,group:'team',value:'cost'}};
 fs.writeFileSync(configPath,JSON.stringify(configuration));
 await check('independent original task rejects wrong numeric column through real core before publication',async()=>{
   const rejected=await chat(intentGoal);assert.equal(rejected.status,'BLOCKED');assert.match(rejected.result.unresolved,/Independent intent value mismatch/);assert.equal(fs.existsSync(intentOutput),false);
 });
 await check('corrected planner task passes independent intent and publishes actual artifact',async()=>{
   wrongIntent=false;const accepted=await chat(intentGoal);assert.equal(accepted.status,'ACCEPTED');assert.deepEqual(JSON.parse(fs.readFileSync(intentOutput,'utf8')),{a:8,b:7});
 });
 const corpusSource=path.join(temporary,'natural-source.txt');fs.writeFileSync(corpusSource,'東京の費用は40です。');
 const fixtureEndpoint='http://127.0.0.1:'+fixturePort;
 wc.resources.documents=[{id:'natural-japanese',path:corpusSource}];wc.resources.corpusMode='model';
 wc.semanticModels={reader:{id:'reader-fixture',endpoint:fixtureEndpoint},verifier:{id:'verifier-fixture',endpoint:fixtureEndpoint}};
 fs.writeFileSync(configPath,JSON.stringify(configuration));
 await check('natural source crosses real HTTP model-reader and separate verifier adapters into corpus query',async()=>{
   const read=await chat('資料金額を合計して');assert.equal(read.status,'VERIFIED_WITHIN_CLAIM_SCHEMA');assert.equal(read.result.query.value,40);assert.equal(read.result.reading.claimsRead,1);assert.equal(read.result.reading.reusedChunks,0);
 });
 await check('actual persisted corpus reading resumes without calling reader again',async()=>{
   const read=await chat('資料金額を再照合して');assert.equal(read.result.query.value,40);assert.equal(read.result.reading.reusedChunks,1);
 });
 await check('changed original corpus cannot reuse stale complete reading through real core',async()=>{
   fs.writeFileSync(corpusSource,'東京の費用は41です。');const stale=await chat('資料金額を合計して');assert.equal(stale.status,'FAILED');assert.match(stale.error,/Stale model read checkpoint/);
 });
 report.status='PASS';report.fixtureCalls=fixtureCalls;report.artifact={expected:{a:8,b:7},sourcePreserved:true,duplicatePublish:false};
}catch(e){report.status='FAILED';report.error=e.stack;report.fixtureCalls=fixtureCalls;process.exitCode=1;}finally{await stop();if(fixture)await new Promise(r=>fixture.close(r));if(workspace){await db.workspace_chats.deleteMany({where:{workspaceId:workspace.id}});await db.workspace_agent_invocations.deleteMany({where:{workspace_id:workspace.id}});await db.workspaces.delete({where:{id:workspace.id}});}await db.$disconnect();fs.rmSync(temporary,{recursive:true,force:true});fs.writeFileSync(path.join(outputRoot,'fixture-planner-result.json'),JSON.stringify(report,null,2)+'\n');fs.writeFileSync(path.join(outputRoot,'fixture-planner-boot.log'),boot);console.log(JSON.stringify(report,null,2));}})();
