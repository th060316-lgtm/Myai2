'use strict';
const fs=require('node:fs'),path=require('node:path'),assert=require('node:assert/strict');
const {spawn}=require('node:child_process');
const {createRequire}=require('node:module');
if(process.env.MYAI2_QA_DISPOSABLE!=='1' || !process.env.MYAI2_QA_CORE) throw Error('Use only an isolated disposable core: MYAI2_QA_DISPOSABLE=1 MYAI2_QA_CORE=/absolute/candidate');
const root=process.env.MYAI2_QA_OUTPUT??process.cwd(),core=path.resolve(process.env.MYAI2_QA_CORE),server=path.join(core,'server');
fs.mkdirSync(root,{recursive:true});
const runId=require('node:crypto').randomUUID();const workspaceSlug='native-qa-'+runId,otherSlug='other-qa-'+runId,threadSlug='thread-qa-'+runId;let workspace,other,thread;
const req=createRequire(path.join(server,'index.js'));const {PrismaClient}=req('@prisma/client');const db=new PrismaClient();
const report={scope:'Actual AnythingLLM public core HTTP+Prisma SQLite, Linux isolation; no model inference',checks:[],upstream:'758d816c9805a206d82df1b050a06020caad651b'};
const pause=ms=>new Promise(r=>setTimeout(r,ms));let child,boot='';
const port=Number(process.env.MYAI2_QA_PORT??39073),url='http://127.0.0.1:'+port;
async function request(route,body){const r=await fetch(url+'/api'+route,{method:body===undefined?'GET':'POST',headers:{'content-type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(12000)});const text=await r.text();return {status:r.status,text,chunks:text.split('\n\n').filter(x=>x.startsWith('data: ')).map(x=>JSON.parse(x.slice(6)))};}
async function startServer(){
 child=spawn(process.execPath,['index.js'],{cwd:server,env:{...process.env,NODE_ENV:'development',DISABLE_TELEMETRY:'true',SERVER_PORT:String(port),MYAI2_NATIVE_CONFIG:'',STORAGE_DIR:path.join(server,'storage'),LLM_PROVIDER:'ollama',OLLAMA_BASE_PATH:'http://127.0.0.1:11434',NODE_OPTIONS:'--require='+path.join(__dirname,'offline-guard.cjs')},stdio:['ignore','pipe','pipe']});
 child.stdout.on('data',x=>boot+=x);child.stderr.on('data',x=>boot+=x);
 for(let i=0;i<100;i++){try{if((await request('/ping')).status===200)break;}catch{}await pause(100);}
}
async function check(name,fn){await fn();report.checks.push({name,status:'PASS'});}
(async()=>{try {
 workspace=await db.workspaces.create({data:{name:'Internal QA',slug:workspaceSlug,chatMode:'chat'}});
 other=await db.workspaces.create({data:{name:'Scope QA',slug:otherSlug,chatMode:'chat'}});
 thread=await db.workspace_threads.create({data:{name:'Thread QA',slug:threadSlug,workspace_id:workspace.id}});
 await startServer();
 await check('full core HTTP ping',async()=>assert.deepEqual(JSON.parse((await request('/ping')).text),{online:true}));
 const payload={rows:[{id:'a',amount:18},{id:'c',amount:7}],referenceRows:[{id:'a',amount:20},{id:'b',amount:5}],keyField:'id',compareFields:['amount']};
 let reconcile;
 await check('real internal record reconciliation via streaming HTTP',async()=>{const r=await request('/workspace/'+workspaceSlug+'/stream-chat',{message:'/myai2 reconcile '+JSON.stringify(payload)});assert.equal(r.status,200);reconcile=JSON.parse(r.chunks.find(x=>x.type==='textResponseChunk').textResponse);assert.equal(reconcile.status,'VERIFIED_OPERATION');assert.deepEqual(reconcile.result,{missing:['b'],unexpected:['c'],changed:[{id:'a',field:'amount',reference:20,actual:18}]});assert.ok(r.chunks.find(x=>x.type==='finalizeResponseStream').chatId);});
 await check('actual SQLite persisted included chat and API history',async()=>{const saved=await db.workspace_chats.findFirst({where:{workspaceId:workspace.id}});assert.equal(saved.include,true);assert.equal(JSON.parse(saved.response).text.includes('VERIFIED_OPERATION'),true);const history=JSON.parse((await request('/workspace/'+workspaceSlug+'/chats')).text).history;assert.ok(history.length>0);});
 await check('actual server restart retains persisted chat history',async()=>{const exited=new Promise(r=>child.once('exit',r));child.kill('SIGTERM');await exited;await startServer();const history=JSON.parse((await request('/workspace/'+workspaceSlug+'/chats')).text).history;assert.ok(history.some(x=>JSON.stringify(x).includes('VERIFIED_OPERATION')));});
 await check('Japanese document spans via actual internal source module',async()=>{const r=await request('/workspace/'+workspaceSlug+'/thread/'+threadSlug+'/stream-chat',{message:'/myai2 document '+JSON.stringify({text:'先頭の規則は冬季限定です。例外は試験環境です。',question:'試験環境'})});const out=JSON.parse(r.chunks.find(x=>x.type==='textResponseChunk').textResponse);assert.equal(out.status,'VERIFIED_OPERATION');assert.ok(out.result.quotes.some(q=>q.quote.includes('試験環境')));const saved=await db.workspace_chats.findFirst({where:{workspaceId:workspace.id,thread_id:thread.id}});assert.ok(saved);assert.deepEqual(out.evidence.scope,{workspaceId:workspace.id,threadId:thread.id,userId:null});});
 await check('cross-workspace thread URL is denied by actual middleware',async()=>assert.equal((await request('/workspace/'+otherSlug+'/thread/'+threadSlug+'/stream-chat',{message:'/myai2 help'})).status,404));
 await check('ordinary chat reaches original local provider failure path',async()=>{const r=await request('/workspace/'+workspaceSlug+'/stream-chat',{message:'hello normal chat'});assert.ok(r.chunks.some(x=>x.type==='abort'));assert.ok(!r.chunks.some(x=>x.textResponse?.includes('VERIFIED_OPERATION')));});
 await check('agent route creates actual DB invocation and websocket handshake',async()=>{const r=await request('/workspace/'+workspaceSlug+'/stream-chat',{message:'@agent inspect this workspace'});assert.ok(r.chunks.some(x=>x.type==='agentInitWebsocketConnection'));assert.equal(await db.workspace_agent_invocations.count({where:{workspace_id:workspace.id}}),1);});
 await check('reserved reset still uses actual history mutation',async()=>{const r=await request('/workspace/'+workspaceSlug+'/stream-chat',{message:'/reset'});assert.ok(r.chunks.some(x=>x.action==='reset_chat'));assert.equal(await db.workspace_chats.count({where:{workspaceId:workspace.id,thread_id:null,include:true}}),0);assert.equal(await db.workspace_chats.count({where:{workspaceId:workspace.id,thread_id:thread.id,include:true}}),1);});
 report.status='PASS';
} catch(e){report.status='FAILED';report.error=e.stack;process.exitCode=1;} finally {if(child)child.kill('SIGTERM');
 for(const w of [workspace,other].filter(Boolean)){await db.workspace_chats.deleteMany({where:{workspaceId:w.id}});await db.workspace_agent_invocations.deleteMany({where:{workspace_id:w.id}});await db.workspace_threads.deleteMany({where:{workspace_id:w.id}});await db.workspaces.delete({where:{id:w.id}});}
 await db.$disconnect();fs.writeFileSync(path.join(root,'anything-http-qa-result.json'),JSON.stringify(report,null,2)+'\n');fs.writeFileSync(path.join(root,'anything-http-qa-boot.log'),boot);console.log(JSON.stringify(report,null,2));}})();
