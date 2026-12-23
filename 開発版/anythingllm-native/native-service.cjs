'use strict';
// Host-owned composition. Plans select skills and inputs; they never supply authority.
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL}=require('node:url');
const ASSET_ROOT=fs.existsSync(path.join(__dirname,'core.mjs'))?__dirname:path.join(__dirname,'..');
const asset=name=>import(pathToFileURL(path.join(ASSET_ROOT,name)).href);
const {createHash, randomUUID} = require('node:crypto');
const {acquireProcessLease}=require(fs.existsSync(path.join(__dirname,'process-lease.cjs'))?'./process-lease.cjs':'../process-lease.cjs');
const {collectSources,sourcePreviews,bindSources,verifyBindings}=require('./native-uploads.cjs');
const {createWorkflowCatalog,workflowSteps,compileWorkflow,describeWorkflow}=require('./native-workflow.cjs');
const {resolvePlan}=require('./native-planner.cjs');
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
function scopeKey(scope) {
  for (const k of ['workspaceId','threadId','userId']) {
    if (k === 'workspaceId' && scope?.[k] == null) throw Error('Validated workspace required');
    if (scope?.[k] != null && (!Number.isSafeInteger(scope[k]) || scope[k] < 1)) throw Error('Invalid host scope');
  }
  return hash([scope.workspaceId,scope.threadId??null,scope.userId??null]);
}
function atomicWrite(file, value) {
  const tmp = file + '.' + randomUUID() + '.tmp';
  try { fs.writeFileSync(tmp, JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600}); fs.renameSync(tmp,file); }
  finally { if(fs.existsSync(tmp)) fs.unlinkSync(tmp); }
}
function createNativeService({getConfig,storageRoot,planner,recoverPlanner,getCapabilities,verifyIntent,verifyArtifact,corpusReader,corpusVerifier,corpusReaderId,corpusVerifierId,loadExecutor=()=>asset('work-executor.mjs'),loadCorpus=()=>asset('corpus-core.mjs'),loadLearning=()=>asset('learning-core.mjs')}={}) {
  if(typeof getConfig!=='function'||!storageRoot) throw Error('Trusted host configuration and storageRoot required');
  const locks = new Set();
  async function handle(message,scope,{requestId=randomUUID(),signal,loadWorkspaceSources}={}) {
    if(typeof message!=='string'||message.startsWith('/')||/^@agent\b/i.test(message)) return null;
    let config;
    try { config=await getConfig(scope); } catch { return null; }
    if(!config?.enabled||!Array.isArray(config.userIds)||!config.userIds.includes(scope?.userId??null)) return null;
    const ids=config.goals?.ids;
    if(!config.goals?.snapshot||!ids||['project','longTerm','major','medium'].some(k=>!Number.isSafeInteger(ids[k])||ids[k]<1)) return null;
    if(!Array.isArray(config.allowedRoots)||!config.allowedRoots.length) return null;
    let key, acquired=false, lease;
    try {
      key=scopeKey(scope);
      if(locks.has(key)) return {handled:true,status:'BUSY',error:'This conversation has an active internal job.'};
      locks.add(key); acquired=true;
      const dir=path.join(storageRoot,key);
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      if(fs.lstatSync(dir).isSymbolicLink())throw Error('Symlink state scope rejected');
      try {lease=acquireProcessLease(path.join(dir,'scope.lock'));}
      catch(error) {if(error.code==='LEASE_BUSY')return {handled:true,status:'BUSY',error:error.message};throw error;}
      const stateFile=path.join(dir,'state.json');
      let state=fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):{version:1,scope:{...scope},goals:config.goals,turns:[],lastJob:null};
      const context={ids:{...ids},snapshot:config.goals.snapshot,route:'local_execute'};
      const {createWorkExecutor}=await loadExecutor();
      const {pathBoundaryCheck}=await asset('core.mjs');
      const isPrivate=p=>typeof p==='string'&&(pathBoundaryCheck(p,[storageRoot]).ok||(config.privatePaths??[]).some(privateRoot=>pathBoundaryCheck(p,[privateRoot]).ok));
      const uploadRoot=path.join(dir,'uploads');
      let boundUploads=[];
      const isBoundUpload=p=>typeof p==='string'&&boundUploads.some(upload=>upload.file===p);
      const authorize=({operationId,input,context:ctx})=>{
        const checkingSource=operationId==='work.source.read';
        const privatePath=(isPrivate(input?.path)&&!(checkingSource&&isBoundUpload(input.path)))
          ||[input?.job?.source,input?.job?.reference].some(p=>isPrivate(p)&&!isBoundUpload(p))
          ||isPrivate(input?.job?.output);
        return {allowed:!privatePath&&ctx?.snapshot===context.snapshot&&hash(ctx?.ids)===hash(context.ids),authorityChecked:true,reason:privatePath?'Private host state is outside work authority':'host goal snapshot'};
      };
      const capabilities={verifyIntent,verifyArtifact,corpusReader,corpusVerifier,corpusReaderId,corpusVerifierId,...(getCapabilities?await getCapabilities({scope:{...scope},config,signal}):{})};
      const catalog=createWorkflowCatalog({ffprobe:config.software?.ffprobe,extensions:capabilities.workflowSkills});
      const makeExecutor=(job)=>{
        const workflow=job?.kind==='workflow'?compileWorkflow(job,catalog):null;
        return createWorkExecutor({storageRoot:path.join(dir,'jobs'),allowedRoots:boundUploads.length?[...config.allowedRoots,uploadRoot]:config.allowedRoots,authorize,context,
          skills:[...(capabilities.skills??[]),...(workflow?.skills??[])],planner:workflow?.planner,
          accept:workflow?async input=>await workflow.accept(input)&&(!capabilities.accept||await capabilities.accept(input)===true):capabilities.accept,
          verifyIntent:capabilities.verifyIntent,verifyArtifact:capabilities.verifyArtifact,requireIndependentIntent:config.requireIndependentIntent===true});
      };
      const previousRequest=state.requests?.find(r=>r.requestId===requestId);
      if(previousRequest){
        if(hash(state.goals)!==hash(config.goals)) throw Error('Goal snapshot changed; reconcile saved work before resume');
        if(previousRequest.inputDigest!==hash(message))throw Error('Request ID already belongs to a different message');
        return {...previousRequest.response,replayed:true};
      }
      let uploads=new Map(), workspaceSourceError;
      if(loadWorkspaceSources) {
        try {uploads=collectSources(await loadWorkspaceSources());}
        catch(error) {workspaceSourceError=String(error.message);}
      }
      const recipes=state.workflowRecipes??[];
      let plan,planningAttempts;
      // Only planner invocation may fall back. Host validation and execution errors
      // must not be hidden; no operation has been dispatched at this point.
      try {
        const args={message,scope:{...scope},goals:config.goals,skills:makeExecutor().listSkills(),
          workflowOperations:describeWorkflow(catalog),recipes,resources:config.resources??{},
          previous:state.lastJob&&{id:state.lastJob.id,kind:state.lastJob.job.kind},workspaceSources:sourcePreviews(uploads),signal};
        ({plan,attempts:planningAttempts}=await resolvePlan(planner,recoverPlanner,args,catalog));
      }
      catch(error) {
        // Diagnostics are local and best-effort; a failed diagnostic write must
        // never turn a planner outage into a failure of ordinary upstream chat.
        state.diagnostics=[...(state.diagnostics??[]),{kind:'PLANNER_UNAVAILABLE',at:new Date().toISOString(),requestId,inputDigest:hash(message),error:String(error.message).slice(0,400)}].slice(-100);
        try{atomicWrite(stateFile,state);}catch{}
        return null;
      }
      if(signal?.aborted) return null;
      if(!plan||plan.kind==='chat') return null;
      if(!['work','resume','corpus','candidate'].includes(plan.kind)) throw Error('Unsupported internal intent');
      const records=config.goals.records;
      if(records) {
        const {getParent,checkProjectDeclaration}=await asset('goal-hierarchy.mjs');
        if(records.project?.number!==ids.project||records.longTerm?.number!==ids.longTerm||records.major?.number!==ids.major||records.medium?.id!==ids.medium||getParent(records.longTerm.body,'Parent-Project')!==ids.project||getParent(records.major.body,'Parent-Long-term')!==ids.longTerm||getParent(records.medium.body,'Parent-Major')!==ids.major)throw Error('Configured hierarchy records contradict host IDs');
        checkProjectDeclaration(records.major.body,ids.project);
      }
      // A changed upper goal cannot silently authorize existing work. Plain chat can still fall through.
      if(hash(state.goals)!==hash(config.goals)) throw Error('Goal snapshot changed; reconcile saved work before resume');
      let result,operation;
      if(plan.kind==='work') {
        if(!plan.job||typeof plan.job!=='object'||Array.isArray(plan.job)) throw Error('Work job required');
        // No model-supplied executor configuration or goal hierarchy is used.
        const job={...plan.job,goal:message};
        const id=hash([key,requestId]);
        const intent=config.resources?.workIntents?.[hash(message)];
        if(workspaceSourceError&&[job.source,job.reference].some(value=>typeof value==='string'&&value.startsWith('upload:')))throw Error(workspaceSourceError);
        boundUploads=bindSources(job,uploads,uploadRoot);
        if(job.output==null&&job.kind==='workflow') {
          const kind=workflowSteps(job,catalog).at(-1).output;
          job.output=path.resolve(config.allowedRoots[0],'myai2-work-'+id.slice(0,12)+(kind==='text'?'.txt':'.json'));
        }
        if(job.output==null&&job.kind==='profile'&&boundUploads.length) {
          job.output=path.resolve(config.allowedRoots[0],'myai2-profile-'+id.slice(0,12)+'.json');
        }
        if(typeof job.output!=='string'||!job.output.trim()) throw Error('Work output path required');
        state.lastJob={id,job,originalGoal:message,...(intent?{intent}:{}),...(boundUploads.length?{uploads:boundUploads}:{})};
        // Save the conversation pointer before any executor effects.
        atomicWrite(stateFile,state);
        result=await makeExecutor(job).run(job,{id,signal,originalGoal:message,intent});
        operation='work';
      } else if(plan.kind==='resume') {
        if(!state.lastJob) throw Error('No saved job in this conversation');
        boundUploads=state.lastJob.uploads??[];
        verifyBindings(boundUploads,uploadRoot);
        result=await makeExecutor(state.lastJob.job).run(state.lastJob.job,{id:state.lastJob.id,signal,originalGoal:state.lastJob.originalGoal??state.lastJob.job.goal,intent:state.lastJob.intent,userResumeRequestId:requestId}); operation='resume';
      } else if(plan.kind==='candidate') {
        const candidate=config.resources?.modelCandidates?.[plan.candidateId];
        if(!candidate||isPrivate(candidate)) throw Error('Unknown or private host model candidate');
        const {inspectFusionCandidate}=await asset('model-candidate.mjs');
        result=await inspectFusionCandidate(candidate,config.allowedRoots);operation='candidate';
      } else {
        const {scanCorpus,queryCorpus,readCorpusWithModel,buildModelCorpusIndex}=await loadCorpus();
        const {pathBoundaryCheck}=await asset('core.mjs');
        const docs=[];
        const configured=config.resources?.documents??[];
        const documentIds=plan.documentIds??(configured.length?configured.map(resource=>resource.id):[...uploads.keys()]);
        if(!Array.isArray(documentIds)||documentIds.some(id=>typeof id!=='string'||!id)||new Set(documentIds).size!==documentIds.length)throw Error('Corpus requires unique source IDs');
        // Plans select IDs. Only the host maps configured resources to local paths.
        for(const id of documentIds) {
          const upload=uploads.get(id),resource=configured.find(item=>item.id===id);
          if(upload&&resource)throw Error('Ambiguous corpus source ID');
          if(upload) {docs.push({id,text:upload.text});continue;}
          if(!resource)throw Error('Unknown corpus source ID: '+id.slice(0,80));
          const check=pathBoundaryCheck(resource.path,config.allowedRoots);
          if(!check.ok||isPrivate(resource.path)) throw Error('Document outside host roots or private host state');
          docs.push({id,text:fs.readFileSync(check.real,'utf8')});
        }
        if(!docs.length) throw Error('No corpus sources in this workspace or conversation');
        if(config.resources?.corpusMode==='model') {
          if(typeof capabilities.corpusReader!=='function'||typeof capabilities.corpusVerifier!=='function'||!capabilities.corpusReaderId||!capabilities.corpusVerifierId||capabilities.corpusReaderId===capabilities.corpusVerifierId)throw Error('Distinct trusted corpus reader and verifier required');
          const budget={maxInputBytes:config.semanticModels?.maxInputBytes,maxChars:config.semanticModels?.maxChars};
          const sources=docs.map(doc=>[doc.id,createHash('sha256').update(doc.text).digest('hex')]);
          const checkpointKey=hash([sources,capabilities.corpusReaderId,budget]);
          const checkpoint=path.join(dir,'corpus-reading-'+checkpointKey);
          const historical=path.join(dir,'corpus-reading.json');
          fs.mkdirSync(checkpoint,{recursive:true,mode:0o700});
          if(fs.lstatSync(checkpoint).isSymbolicLink())throw Error('Symlink corpus checkpoint rejected');
          const sourceDigests=new Map(sources),previous=[];
          const saved=new Map();
          const recordKey=value=>hash([value.documentId,value.start,value.end]);
          for(const entry of fs.readdirSync(checkpoint,{withFileTypes:true})) {
            if(!/^[a-f0-9]{64}\.json$/.test(entry.name))continue;
            if(!entry.isFile())throw Error('Invalid corpus checkpoint file');
            const value=JSON.parse(fs.readFileSync(path.join(checkpoint,entry.name),'utf8'));
            const key=recordKey(value);
            if(entry.name!==key+'.json')throw Error('Corpus checkpoint ID mismatch');
            saved.set(key,value);
            previous.push(value);
          }
          if(fs.existsSync(historical)) for(const value of JSON.parse(fs.readFileSync(historical,'utf8'))) {
            if(sourceDigests.get(value.documentId)===value.sourceSha256&&value.readerId===capabilities.corpusReaderId&&!saved.has(recordKey(value)))previous.push(value);
          }
          const reading=await readCorpusWithModel(docs,{...budget,reader:capabilities.corpusReader,readerId:capabilities.corpusReaderId,
            readerInputFits:capabilities.corpusReaderInputFits,previous,onCheckpoint:value=>{
              const key=recordKey(value);
              if(!saved.has(key))atomicWrite(path.join(checkpoint,key+'.json'),value);
            }});
          const semantic=await buildModelCorpusIndex(docs,reading,{...budget,verifier:capabilities.corpusVerifier,verifierId:capabilities.corpusVerifierId,verifierInputFits:capabilities.corpusVerifierInputFits});
          result={status:semantic.status,reading:{chunksRead:reading.chunksRead,claimsRead:reading.claimsRead,reusedChunks:reading.reusedChunks,status:reading.status},unsupported:semantic.unsupported,unknown:semantic.unknown,modelVerification:semantic.index?.modelVerification,query:semantic.index?queryCorpus(semantic.index,plan.query??{}):null};
        } else {
          const index=scanCorpus(docs,config.resources?.extractors?{extractors:config.resources.extractors}:{});
          result=queryCorpus(index,plan.query??{});
        }
        operation='corpus';
      }
      if(operation==='work'&&result.status==='ACCEPTED'&&state.lastJob.job.kind==='workflow') {
        const steps=state.lastJob.job.steps;
        const recipe={id:'recipe:'+hash(steps).slice(0,16),steps};
        state.workflowRecipes=[...recipes.filter(item=>item.id!==recipe.id),recipe].slice(-32);
      }
      if(boundUploads.length) {
        // The executor journal retains source results for replay and verification.
        // The chat transcript only needs public names and content digests.
        result={...result,plan:undefined,completed:result.completed?.map(({id,route,result:value})=>{
          const source=boundUploads.find(upload=>upload.file===value?.path);
          return {id,route,result:source?{name:source.name,sha256:source.sha256,format:source.format}:value};
        })};
      }
      const event={at:new Date().toISOString(),operation,planningAttempts,inputDigest:hash(message),resultDigest:hash(result),status:result.status??'COMPUTED',requestId,scope:{...scope}};
      state.turns.push(event); state.turns=state.turns.slice(-100);
      const {createExperienceStore}=await loadLearning();
      createExperienceStore({root:path.join(dir,'experience')}).record({kind:'execution',statement:operation+' returned '+event.status,scope:{...scope},provenance:{ref:'state:'+key+':'+requestId},evidence:[{kind:'execution_record',ref:event.resultDigest}]});
      const response={handled:true,status:event.status,operation,result,evidence:{...event,goals:config.goals,hierarchyBasis:records?'HOST_RECORD_PARENT_CHECKED':'HOST_CONFIGURED_IDS_NOT_LIVE_GITHUB',verificationBasis:'See operation evidence; planning output is not proof of correctness.'},resume:state.lastJob?{id:state.lastJob.id}:null};
      state.requests=[...(state.requests??[]),{requestId,inputDigest:hash(message),response}].slice(-100);
      atomicWrite(stateFile,state);
      return response;
    } catch(error) {return {handled:true,status:'FAILED',error:String(error.message).slice(0,400)};}
    finally {try{lease?.release();}finally{if(acquired) locks.delete(key);}}
  }
  return {handle};
}
module.exports={createNativeService,scopeKey};
