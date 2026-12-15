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
function setup(dbFailure=false,handle=runtime.handle){
  const response=new (require('node:events').EventEmitter)();
  const records=[], chunks=[], calls=[];
  const mocks={
    '../myai2/native-host.cjs':{handleMyai2Chat:handle,wrapCandidateConnector:async connector=>connector},
    'uuid':{v4:()=> 'fixture-uuid'},
    '../DocumentManager':{},
    '../../models/workspaceChats':{WorkspaceChats:{new:async data=>{records.push(data);return dbFailure?{chat:null,message:"fixture DB error"}:{chat:{id:123}};}}},
    '../../models/workspaceParsedFiles':{},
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
