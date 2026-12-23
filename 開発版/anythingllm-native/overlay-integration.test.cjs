'use strict';
// Run with MYAI2_UPSTREAM pointing at a checkout of the pinned public core.
// Executes the actual patched chat file with substituted host services; not a full server boot.
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const assert=require('node:assert/strict');
const test=require('node:test');
const {patchStream,blobSha}=require('./prepare-overlay.cjs');
const {createNativeRuntime}=require('./native-runtime.cjs');
const root=process.env.MYAI2_UPSTREAM;
if(!root)throw Error('MYAI2_UPSTREAM must point at the pinned core checkout.');
const original=fs.readFileSync(path.join(root,'server/utils/chats/stream.js'),'utf8');
const patched=patchStream(original);
const runtime=createNativeRuntime({loadReconcile:()=>import('../reconcile-core.mjs')});
function setup(dbFailure=false,handle=runtime.handle,getContextFiles){
  const response=new (require('node:events').EventEmitter)();
  const records=[], chunks=[], calls=[];
  const mocks={
    '../myai2/native-host.cjs':{handleMyai2Chat:handle},
    'uuid':{v4:()=> 'fixture-uuid'},
    '../DocumentManager':{},
    '../../models/workspaceChats':{WorkspaceChats:{new:async data=>{records.push(data);return dbFailure?{chat:null,message:"fixture DB error"}:{chat:{id:123}};}}},
    '../../models/workspaceParsedFiles':{WorkspaceParsedFiles:{getContextFiles}},
    '../helpers':{resolveProviderConnector:async()=>{calls.push('provider');throw Error('fixture provider');}},
    '../helpers/modelPricing':{},
    '../helpers/chat/responses':{writeResponseChunk:(_response,data)=>chunks.push(data)},
    '../helpers/abortSignals':{},
    './agents':{grepAgents:async({message})=>{calls.push('agent');return message==='@agent fixture';}},
    './index':{grepCommand:async message=>message,VALID_COMMANDS:{'/fixture':async()=>({type:'reserved'})}},
    '../helpers/reasoningEffort':{usesModelRouter:()=>false},
  };
  const module={exports:{}};
  vm.runInNewContext(patched,{module,require:id=>{if(!Object.hasOwn(mocks,id))throw Error('Unexpected dependency: '+id);return mocks[id];},console,AbortController},{filename:'patched-stream.js'});
  return {call:message=>module.exports.streamChatWithWorkspace(response, {id:17,slug:'fixture'},message,'chat',{id:9},{id:2}),records,chunks,calls,response};
}
test('pinned upstream blob and unmodified original',()=>{assert.equal(blobSha(Buffer.from(original)),'fdd90e4cd13e93832163d8f8e08c8efa0f146d7f');assert.equal(fs.readFileSync(path.join(root,'server/utils/chats/stream.js'),'utf8'),original);});
test('actual patched chat handler calls internal legacy operation and saves result',async()=>{const f=setup();await f.call('/myai2 reconcile '+JSON.stringify({rows:[{id:'a',n:3}],referenceRows:[{id:'a',n:4}],keyField:'id',compareFields:['n']}));assert.deepEqual(f.calls,['agent']);assert.equal(f.records.length,1);assert.equal(f.records[0].workspaceId,17);assert.equal(f.records[0].include,true);assert.equal(f.records[0].threadId,2);assert.equal(f.records[0].user.id,9);const out=JSON.parse(f.records[0].response.text);assert.equal(out.status,'VERIFIED_OPERATION');assert.equal(out.result.changed[0].actual,3);assert.equal(f.chunks[0].type,'textResponseChunk');assert.equal(f.chunks[1].chatId,123);});
test('reserved and agent routes remain reachable',async()=>{const f=setup();await f.call('/fixture');assert.equal(f.chunks[0].type,'reserved');await f.call('@agent fixture');assert.deepEqual(f.calls,['agent']);assert.equal(f.records.length,0);});
test('ordinary chat reaches unchanged provider routing',async()=>{const f=setup();await f.call('normal chat');assert.deepEqual(f.calls,['agent','provider']);assert.equal(f.chunks[0].type,'abort');assert.match(f.chunks[0].error,/fixture provider/);});

test('DB failure is never finalized as success',async()=>{const f=setup(true);await f.call('/myai2 help');assert.equal(f.chunks.length,1);assert.equal(f.chunks[0].type,'abort');assert.match(f.chunks[0].error,/persistence failed/);});

test('client disconnect cancels internal work and cleans host listener',async()=>{let signal;const f=setup(false,async(_message,_scope,options)=>{signal=options.signal;await new Promise(resolve=>signal.addEventListener('abort',resolve,{once:true}));return null;});const running=f.call('supported natural job');await new Promise(r=>setImmediate(r));f.response.emit('close');await running;assert.equal(signal.aborted,true);assert.deepEqual(f.calls,['agent']);assert.equal(f.records.length,0);assert.equal(f.response.listenerCount('close'),0);});

test('complete overlay deploys shared lease exactly once with verified import closure',()=>{
  const temporary=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'myai2-overlay-complete-'));
  const output=path.join(temporary,'overlay');
  try {
    const {prepare}=require('./prepare-overlay.cjs');
    const manifest=prepare(root,output);
    assert.equal(new Set(manifest.files.map(f=>f.path)).size,manifest.files.length);
    assert.equal(manifest.files.filter(f=>f.path.endsWith('/process-lease.cjs')).length,1);
    for(const file of manifest.files)assert.equal(require('node:crypto').createHash('sha256').update(fs.readFileSync(path.join(output,file.path))).digest('hex'),file.sha256);
    assert.equal(typeof require(path.join(output,'server/utils/myai2/native-host.cjs')).planLocal,'function');
    assert.throws(()=>prepare(root,output),/must not exist/);
    assert.ok(fs.existsSync(path.join(output,'myai2-overlay-manifest.json')));
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});


test('pinned chat sends scoped uploads into verified work and resumes after host restart', async()=>{
  const temporary=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'myai2-chat-work-'));
  try {
    const {createNativeService}=require('./native-service.cjs');
    const storageRoot=path.join(temporary,'state');
    const getConfig=()=>({enabled:true,userIds:[9],allowedRoots:[temporary],goals:{ids:{project:41,longTerm:16,major:26,medium:1},snapshot:'integration'}});
    const goal='Profile the uploaded table and save the verified report.';
    const resumeGoal='Resume the previous work.';
    const reportedContext=[];
    const planner=async({message,workspaceSources,skills})=>{
      assert.ok(skills.includes('profile.transform'));
      if(message===resumeGoal) return {kind:'resume'};
      assert.equal(message,goal);
      assert.equal(workspaceSources[0].name,'stock.csv');
      assert.match(workspaceSources[0].preview,/juniper/);
      assert.equal(workspaceSources[0].format,'csv');
      return {kind:'work',job:{kind:'profile',source:workspaceSources[0].id}};
    };
    let loads=0, requests=0;
    const files=async(workspace,thread,user)=>{
      reportedContext.push([workspace.id,thread.id,user.id]);
      return ++loads===1?[{title:'stock.csv',pageContent:'name,stock\njuniper,4\nivy,\n'}]:[];
    };
    const makeHandler=()=>{
      const service=createNativeService({getConfig,storageRoot,planner});
      return (message,scope,options)=>service.handle(message,scope,{...options,requestId:String(++requests)});
    };
    const first=setup(false,makeHandler(),files);
    await first.call(goal);
    const result=JSON.parse(first.records[0].response.text);
    assert.equal(result.status,'ACCEPTED');
    assert.equal(result.result.intentEvidence.mode,'job-only');
    assert.doesNotMatch(first.records[0].response.text,/juniper/);
    const output=result.result.artifacts[0].path;
    assert.equal(path.dirname(output),temporary);
    assert.match(path.basename(output),/^myai2-profile-[a-f0-9]{12}\.json$/);
    assert.deepEqual(JSON.parse(fs.readFileSync(output,'utf8')),{
      rowCount:2,columns:[{name:'name',present:2,missing:0,types:['string']},{name:'stock',present:1,missing:1,types:['numericText']}],
    });
    const again=setup(false,makeHandler(),files);
    await again.call(resumeGoal);
    const resumed=JSON.parse(again.records[0].response.text);
    assert.equal(resumed.status,'ACCEPTED');
    assert.equal(resumed.resume.id,result.resume.id);
    assert.equal(resumed.result.artifacts[0].sha256,result.result.artifacts[0].sha256);
    assert.deepEqual(reportedContext,[[17,2,9],[17,2,9]]);

    const snapshot=path.join(storageRoot,fs.readdirSync(storageRoot)[0],'uploads');
    fs.writeFileSync(path.join(snapshot,fs.readdirSync(snapshot)[0]),'changed');
    const altered=setup(false,makeHandler(),files);
    await altered.call(resumeGoal);
    assert.match(JSON.parse(altered.records[0].response.text).error,/Upload snapshot changed/);

    const fromAnotherThread=setup(false,createNativeService({
      getConfig,storageRoot,planner:async()=>({kind:'work',job:{kind:'profile',source:'upload:'+'1'.repeat(64),output}})
    }).handle,async()=>[]);
    await fromAnotherThread.call(goal);
    assert.match(JSON.parse(fromAnotherThread.records[0].response.text).error,/outside the current conversation/);
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});

test('CPU local model plans a table profile and resumes through the pinned chat entry', {
  skip: !process.env.MYAI2_TEST_LOCAL_MODEL_ENDPOINT,
}, async()=>{
  const temporary=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'myai2-real-chat-'));
  const savedConfig=process.env.MYAI2_NATIVE_CONFIG,savedStorage=process.env.STORAGE_DIR;
  try {
    process.env.MYAI2_NATIVE_CONFIG=path.join(temporary,'config.json');
    process.env.STORAGE_DIR=temporary;
    fs.writeFileSync(process.env.MYAI2_NATIVE_CONFIG, JSON.stringify({workspaces:{17:{
      enabled:true,userIds:[9],allowedRoots:[temporary],
      goals:{ids:{project:41,longTerm:16,major:26,medium:1},snapshot:'qwen-real-probe'},
      model:{id:'qwen2.5-0.5b-instruct',endpoint:process.env.MYAI2_TEST_LOCAL_MODEL_ENDPOINT,timeoutMs:210000},
    }}}));
    const hostPath=require.resolve('./native-host.cjs');
    delete require.cache[hostPath];
    let loads=0,requests=0;
    const files=async()=>++loads===1?[{title:'parts.csv',pageContent:'part,quantity\nbolt,4\nnut,\nbolt,7\n'}]:[];
    const makeChat=()=>{
      const {handleMyai2Chat}=require(hostPath);
      return setup(false,(message,scope,options)=>handleMyai2Chat(message,scope,{...options,requestId:'cpu-'+(++requests)}),files);
    };
    const first=makeChat();
    await first.call('Profile the uploaded parts.csv table. Save a report with column types, coverage and missing values.');
    assert.equal(first.records.length,1,JSON.stringify(first.chunks));
    const result=JSON.parse(first.records[0].response.text);
    assert.equal(result.status,'ACCEPTED',first.records[0].response.text);
    const output=result.result.artifacts[0].path;
    assert.match(path.basename(output),/^myai2-profile-[a-f0-9]{12}\.json$/);
    const report=JSON.parse(fs.readFileSync(output,'utf8'));
    assert.deepEqual(report,{
      rowCount:3,columns:[{name:'part',present:3,missing:0,types:['string']},{name:'quantity',present:2,missing:1,types:['numericText']}],
    });
    delete require.cache[hostPath];
    const second=makeChat();
    await second.call('Resume the previous saved job in this conversation.');
    assert.equal(second.records.length,1,JSON.stringify(second.chunks));
    const resumed=JSON.parse(second.records[0].response.text);
    assert.equal(resumed.status,'ACCEPTED',second.records[0].response.text);
    assert.equal(resumed.resume.id,result.resume.id);
    assert.equal(resumed.result.artifacts[0].sha256,result.result.artifacts[0].sha256);
    console.log('Real work evidence',JSON.stringify({report,outputSha256:result.result.artifacts[0].sha256,
      result:result.status,resume:resumed.status,intentEvidence:result.result.intentEvidence.mode}));
  } finally {
    if(savedConfig===undefined)delete process.env.MYAI2_NATIVE_CONFIG;else process.env.MYAI2_NATIVE_CONFIG=savedConfig;
    if(savedStorage===undefined)delete process.env.STORAGE_DIR;else process.env.STORAGE_DIR=savedStorage;
    fs.rmSync(temporary,{recursive:true,force:true});
  }
});
