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


test('ordinary upload chat repairs a nonplan into a typed workflow and reopens its artifact',async()=>{
  const temporary=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'myai2-workflow-'));
  try {
    const {createNativeService}=require('./native-service.cjs');
    const storageRoot=path.join(temporary,'state');
    const getConfig=()=>({enabled:true,userIds:[9],allowedRoots:[temporary],goals:{ids:{project:41,longTerm:16,major:26,medium:1},snapshot:'workflow-regression'}});
    let repairs=0,requests=0;
    const planner=async({message,previous,recipes,workspaceSources})=>{
      if(message.startsWith('Use the earlier')) {
        assert.equal(recipes.length,1);
        return {kind:'work',job:{kind:'workflow',source:workspaceSources[0].id,recipeId:recipes[0].id}};
      }
      return previous?{kind:'resume'}:{report:{columns:['Original Text','Quantity'],coverage:100,missingValues:0}};
    };
    const recoverPlanner=async({message,repairReason,workspaceSources,workflowOperations})=>{
      repairs++;
      assert.match(message,/nonblank/);
      assert.match(repairReason,/top-level plan kind/);
      assert.ok(workflowOperations.find(s=>s.id==='lines.measure'&&s.input==='lines'));
      return {kind:'work',job:{kind:'workflow',source:workspaceSources[0].id,steps:['text.normalize','text.lines','lines.measure']}};
    };
    const build=files=>{
      const service=createNativeService({getConfig,storageRoot,planner,recoverPlanner});
      return setup(false,(message,scope,options)=>service.handle(message,scope,{...options,requestId:'workflow-'+(++requests)}),files);
    };
    const initial=build(async()=>[{title:'notes.txt',pageContent:'\uFEFFa\r\n\r\n花🌸字\r\n'}]);
    await initial.call('Count the nonblank lines and measure the longest line in the uploaded notes.');
    const result=JSON.parse(initial.records[0].response.text);
    assert.equal(result.status,'ACCEPTED',JSON.stringify(result));
    assert.equal(result.evidence.planningAttempts,2);
    assert.equal(repairs,1);
    const artifact=result.result.artifacts[0];
    assert.deepEqual(JSON.parse(fs.readFileSync(artifact.path,'utf8')),{lineCount:2,longestLine:3});

    const resumed=build(async()=>[]);
    await resumed.call('Resume the saved work.');
    const resume=JSON.parse(resumed.records[0].response.text);
    assert.equal(resume.status,'ACCEPTED');
    assert.equal(resume.resume.id,result.resume.id);
    assert.equal(resume.result.artifacts[0].sha256,artifact.sha256);
    assert.equal(repairs,1);

    const another=build(async()=>[{title:'new.txt',pageContent:'pine\ncedar\nfir\n'}]);
    await another.call('Use the earlier line checks on the newly uploaded notes.');
    const reused=JSON.parse(another.records[0].response.text);
    assert.equal(reused.status,'ACCEPTED');
    assert.deepEqual(JSON.parse(fs.readFileSync(reused.result.artifacts[0].path,'utf8')),{lineCount:3,longestLine:5});
    assert.notEqual(reused.resume.id,result.resume.id);
    assert.equal(repairs,1);

    const badOutput=path.join(temporary,'should-not-exist.json');
    const invalid=createNativeService({
      getConfig,storageRoot,planner:async()=>({kind:'work',job:{kind:'workflow',source:'upload:1',output:badOutput,steps:['lines.measure']}}),
      recoverPlanner:async()=>({kind:'work',job:{kind:'workflow',source:'upload:1',output:badOutput,steps:['unknown.operation']}}),
    });
    const blocked=setup(false,invalid.handle,async()=>[{title:'notes.txt',pageContent:'unchanged'}]);
    await blocked.call('Inspect notes.');
    assert.deepEqual(blocked.calls,['agent','provider']);
    assert.equal(fs.existsSync(badOutput),false);
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});

test('ordinary chat sends two SubRip cues through real installed FFprobe and verifies timing', {
  skip: !process.env.MYAI2_TEST_FFPROBE,
},async()=>{
  const temporary=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'myai2-subtitle-'));
  try {
    const {createNativeService}=require('./native-service.cjs');
    const subtitle='1\r\n00:00:00,125 --> 00:00:01,250\r\n一行目\r\n\r\n2\r\n00:00:02,500 --> 00:00:04,000\r\nSecond cue\r\n';
    const service=createNativeService({
      storageRoot:path.join(temporary,'state'),
      getConfig:()=>({enabled:true,userIds:[9],allowedRoots:[temporary],
        goals:{ids:{project:41,longTerm:17,major:32,medium:1},snapshot:'real-subtitle'}}),
      planner:async()=>({kind:'chat'}),
      recoverPlanner:async()=>{throw Error('Valid chat should not invoke repair');},
    });
    const chat=setup(false,service.handle,async()=>[{title:'demo.srt',pageContent:subtitle}]);
    await chat.call('Hello.');
    assert.deepEqual(chat.calls,['agent','provider']);
    const worker=createNativeService({
      storageRoot:path.join(temporary,'state'),
      getConfig:()=>({enabled:true,userIds:[9],allowedRoots:[temporary],
        goals:{ids:{project:41,longTerm:17,major:32,medium:1},snapshot:'real-subtitle'}}),
      planner:async({workspaceSources,workflowOperations})=>{
        assert.ok(workflowOperations.some(s=>s.id==='subtitles.inspect'));
        return {kind:'work',job:{kind:'workflow',source:workspaceSources[0].id,steps:['text.normalize','subtitles.inspect']}};
      },
      recoverPlanner:async()=>{throw Error('Valid plan should not invoke repair');},
    });
    const run=setup(false,(message,scope,options)=>worker.handle(message,scope,{...options,requestId:'subtitle-valid'}),
      async()=>[{title:'demo.srt',pageContent:subtitle}]);
    await run.call('Read the attached subtitle file and save a report of the two cue timings.');
    const result=JSON.parse(run.records[0].response.text);
    assert.equal(result.status,'ACCEPTED',JSON.stringify(result));
    const artifact=result.result.artifacts[0];
    const report=JSON.parse(fs.readFileSync(artifact.path,'utf8'));
    assert.deepEqual(report,{codec:'subrip',cues:[{startMs:125,endMs:1250},{startMs:2500,endMs:4000}]});
    const rejected=setup(false,(message,scope,options)=>worker.handle(message,scope,{...options,requestId:'subtitle-invalid'}),
      async()=>[{title:'invalid.srt',pageContent:subtitle.replace(/^1\r\n/,'bad-index\r\n')}]);
    await rejected.call('Inspect the new subtitle.');
    const invalid=JSON.parse(rejected.records[0].response.text);
    assert.equal(invalid.status,'BLOCKED');
    assert.deepEqual(invalid.result.artifacts,[]);
    console.log('Real FFprobe artifact',JSON.stringify({report,sha256:artifact.sha256,planningAttempts:result.evidence.planningAttempts,
      intentEvidence:result.result.intentEvidence.mode,invalidCueArtifactCount:invalid.result.artifacts.length}));
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});


test('ordinary corpus chat uses scoped attachments, verifies distant revisions and resumes per chunk',async()=>{
  const temporary=fs.mkdtempSync(path.join(require('node:os').tmpdir(),'myai2-budgeted-corpus-'));
  try {
    const {createNativeService}=require('./native-service.cjs');
    const filler='議事録の付記。😀\n\n'.repeat(180);
    const data=[{title:'prior.txt',pageContent:'alpha=10\n'+filler},{title:'latest.txt',pageContent:filler+'alpha=12\nbeta=8\n'}];
    let readCalls=0,requests=0,correctionChecks=0;
    const getConfig=()=>({enabled:true,userIds:[9],allowedRoots:[temporary],goals:{ids:{project:41,longTerm:18,major:33,medium:1},snapshot:'bounded-corpus'},
      resources:{corpusMode:'model'},semanticModels:{maxInputBytes:1550,maxChars:500}});
    const corpusReader=request=>{
      readCalls++;
      assert.ok(Buffer.byteLength(JSON.stringify(request))<=1550);
      const facts=[...request.chunk.text.matchAll(/(alpha|beta)=(10|12|8)/g)];
      return facts.map(match=>{
        const quote=match[0],start=request.chunk.start+[...request.chunk.text.slice(0,match.index)].length;
        const fact={subject:match[1],predicate:'amount',value:Number(match[2])};
        if(match[2]==='12')Object.assign(fact,{kind:'correction',supersedes:['alpha=10']});
        return {id:quote,claim:quote,quote,start,end:start+[...quote].length,fact};
      });
    };
    const corpusVerifier=request=>{
      assert.ok(Buffer.byteLength(JSON.stringify(request))<=1550);
      assert.equal(request.scope.kind,'SOURCE_WINDOWS');
      const {claim,sources}=request;
      const covers=source=>sources.some(window=>window.id===source.documentId&&window.sha256===source.sha256
        &&[...window.text].slice(source.start-window.start,source.end-window.start).join('')===source.quote);
      assert.equal(covers(claim.source),true);
      if(claim.kind==='correction'){
        correctionChecks++;
        const target=request.claims.find(x=>x.id==='alpha=10');
        assert.ok(target);
        assert.equal(covers(target.source),true);
      }
      return {status:'SUPPORTED',reason:'fixture verifies grounded numeric text'};
    };
    const makeChat=()=>{
      const service=createNativeService({storageRoot:path.join(temporary,'state'),getConfig,corpusReader,corpusVerifier,
        corpusReaderId:'fixture-reader',corpusVerifierId:'fixture-verifier',
        planner:async({workspaceSources})=>({kind:'corpus',documentIds:workspaceSources.map(source=>source.id),query:{predicate:'amount',aggregate:'sum'}})});
      return setup(false,(message,scope,options)=>service.handle(message,scope,{...options,requestId:'corpus-'+(++requests)}),async()=>data);
    };
    const initial=makeChat();
    await initial.call('Read both attachments and total the current amounts after applying revisions.');
    const result=JSON.parse(initial.records[0].response.text);
    assert.equal(result.status,'PARTIAL',JSON.stringify(result));
    assert.equal(result.result.query.value,20);
    assert.equal(result.result.query.completeWithinSchema,false);
    assert.equal(result.result.modelVerification.sourceWindowCalls,3);
    assert.equal(correctionChecks,1);
    const completedReads=readCalls;
    assert.ok(completedReads>2);
    const resume=makeChat();
    await resume.call('Check the same attached material again.');
    const reused=JSON.parse(resume.records[0].response.text);
    assert.equal(reused.result.reading.reusedChunks,completedReads);
    assert.equal(readCalls,completedReads);
    assert.equal(reused.result.query.value,20);
    assert.equal(reused.status,'PARTIAL');
  } finally {fs.rmSync(temporary,{recursive:true,force:true});}
});
