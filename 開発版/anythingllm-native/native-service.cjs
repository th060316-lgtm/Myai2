'use strict';
// Host-owned composition. Plans select skills and inputs; they never supply authority.
const fs = require('node:fs');
const path = require('node:path');
const {pathToFileURL}=require('node:url');
const ASSET_ROOT=fs.existsSync(path.join(__dirname,'core.mjs'))?__dirname:path.join(__dirname,'..');
const asset=name=>import(pathToFileURL(path.join(ASSET_ROOT,name)).href);
const {createHash, randomUUID} = require('node:crypto');
const {acquireProcessLease}=require(fs.existsSync(path.join(__dirname,'process-lease.cjs'))?'./process-lease.cjs':'../process-lease.cjs');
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
function createNativeService({getConfig,storageRoot,planner,getCapabilities,verifyIntent,verifyArtifact,corpusReader,corpusVerifier,corpusReaderId,corpusVerifierId,loadExecutor=()=>asset('work-executor.mjs'),loadCorpus=()=>asset('corpus-core.mjs'),loadLearning=()=>asset('learning-core.mjs')}={}) {
  if(typeof getConfig!=='function'||!storageRoot) throw Error('Trusted host configuration and storageRoot required');
  const locks = new Set();
  async function handle(message,scope,{requestId=randomUUID(),signal}={}) {
    if(typeof message!=='string'||message.startsWith('/')||/^@agent\b/i.test(message)) return null;
    let config;
    try { config=await getConfig(scope); } catch { return {handled:true,status:'CONFIGURATION_FAILED',error:'Internal workspace configuration could not be read.'}; }
    if(!config?.enabled) return null;
    let key, acquired=false, lease;
    try {
      key=scopeKey(scope);
      if(!Array.isArray(config.userIds)||!config.userIds.includes(scope.userId??null)) throw Error('User not enabled for internal execution');
      const ids=config.goals?.ids;
      if(!config.goals?.snapshot || !ids || ['project','longTerm','major','medium'].some(k=>!Number.isSafeInteger(ids[k])||ids[k]<1)) throw Error('Trusted goal hierarchy and snapshot required');
      const records=config.goals.records;
      if(records) {
        const {getParent,checkProjectDeclaration}=await asset('goal-hierarchy.mjs');
        if(records.project?.number!==ids.project||records.longTerm?.number!==ids.longTerm||records.major?.number!==ids.major||records.medium?.id!==ids.medium||getParent(records.longTerm.body,'Parent-Project')!==ids.project||getParent(records.major.body,'Parent-Long-term')!==ids.longTerm||getParent(records.medium.body,'Parent-Major')!==ids.major)throw Error('Configured hierarchy records contradict host IDs');
        checkProjectDeclaration(records.major.body,ids.project);
      }
      if(!Array.isArray(config.allowedRoots)||!config.allowedRoots.length) throw Error('Host allowedRoots required');
      if(locks.has(key)) return {handled:true,status:'BUSY',error:'This conversation has an active internal job.'};
      locks.add(key); acquired=true;
      const dir=path.join(storageRoot,key);
      fs.mkdirSync(dir,{recursive:true,mode:0o700});
      if(fs.lstatSync(dir).isSymbolicLink())throw Error('Symlink state scope rejected');
      try {lease=acquireProcessLease(path.join(dir,'scope.lock'));}
      catch(error) {if(error.code==='LEASE_BUSY')return {handled:true,status:'BUSY',error:error.message};throw error;}
      const stateFile=path.join(dir,'state.json');
      let state=fs.existsSync(stateFile)?JSON.parse(fs.readFileSync(stateFile,'utf8')):{version:1,scope:{...scope},goals:config.goals,turns:[],lastJob:null};
      // A changed upper goal cannot silently resume an old authorized execution.
      if(hash(state.goals)!==hash(config.goals)) throw Error('Goal snapshot changed; reconcile saved work before resume');
      const context={ids:{...ids},snapshot:config.goals.snapshot,route:'local_execute'};
      const {createWorkExecutor}=await loadExecutor();
      const {pathBoundaryCheck}=await asset('core.mjs');
      const isPrivate=p=>typeof p==='string'&&(pathBoundaryCheck(p,[storageRoot]).ok||(config.privatePaths??[]).some(privateRoot=>pathBoundaryCheck(p,[privateRoot]).ok));
      const authorize=({input,context:ctx})=>{
        const privatePath=[input?.path,input?.job?.source,input?.job?.reference,input?.job?.output].some(isPrivate);
        return {allowed:!privatePath&&ctx?.snapshot===context.snapshot&&hash(ctx?.ids)===hash(context.ids),authorityChecked:true,reason:privatePath?'Private host state is outside work authority':'host goal snapshot'};
      };
      const capabilities={verifyIntent,verifyArtifact,corpusReader,corpusVerifier,corpusReaderId,corpusVerifierId,...(getCapabilities?await getCapabilities({scope:{...scope},config,signal}):{})};
      const executor=createWorkExecutor({storageRoot:path.join(dir,'jobs'),allowedRoots:config.allowedRoots,authorize,context,skills:capabilities.skills??[],accept:capabilities.accept,verifyIntent:capabilities.verifyIntent,verifyArtifact:capabilities.verifyArtifact,requireIndependentIntent:config.requireIndependentIntent===true});
      const previousRequest=state.requests?.find(r=>r.requestId===requestId);
      if(previousRequest){
        if(previousRequest.inputDigest!==hash(message))throw Error('Request ID already belongs to a different message');
        return {...previousRequest.response,replayed:true};
      }
      let plan;
      // Only planner invocation may fall back. Host validation and execution errors
      // must not be hidden; no operation has been dispatched at this point.
      try { plan=await planner({message,scope:{...scope},goals:config.goals,skills:executor.listSkills(),resources:config.resources??{},previous:state.lastJob,signal}); }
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
      let result,operation;
      // Resource admission is opt-in host configuration, independent of the
      // model's plan. It wraps the existing executor and preserves its checks.
      async function runAdmitted(job,runOptions) {
        const {resolveResourceAdmission}=await asset('resource-control/resource-contract.mjs');
        const goalKey=hash(runOptions.originalGoal??job.goal);
        const policy=resolveResourceAdmission({resources:config.resources,goalKey,required:runOptions.resourceAdmissionRequired===true});
        if(policy.mode==='PAUSE')return {status:'PAUSED',unresolved:policy.reason};
        if(policy.mode==='LEGACY')return executor.run(job,runOptions);
        const demand=policy.demand;
        const {takeSnapshot}=await asset('resource-control/resource-probe.mjs');
        const {admitAndRun}=await asset('resource-control/resource-host.mjs');
        const task={...demand,id:hash([key,runOptions.id]).slice(0,48)};
        const snapshot=await takeSnapshot({scope:key,storagePaths:[storageRoot]});
        const outcome=await admitAndRun({snapshot,task,runner:({reservation,profileId})=>{
          // Generic executor has no verified backend profile application contract yet.
          // Do not run GPU/profile-specific work as though the reservation were applied.
          if(reservation.vramBytes>0||profileId!=null)return {status:'PAUSED',unresolved:'RESOURCE_BACKEND_PROFILE_NOT_VERIFIED',resourceEvidence:{reservation,profileId}};
          return executor.run(job,runOptions);
        },host:{
          leaseDir:path.join(storageRoot,'resource-admissions'),signal,
          authorize:()=>({allowed:config.enabled===true&&config.resources.resourceAdmissionEnabled===true,
            approvalRef:policy.approvalRef})
        }});
        return outcome.status==='RUN_COMPLETED'?outcome.result:{status:'PAUSED',unresolved:'RESOURCE_'+outcome.status,resourceEvidence:outcome.plan??null};
      }
      if(plan.kind==='work') {
        if(!plan.job||typeof plan.job!=='object'||Array.isArray(plan.job)) throw Error('Work job required');
        // No model-supplied executor configuration or goal hierarchy is used.
        const job={...plan.job,goal:message};
        const id=hash([key,requestId]);
        const intent=config.resources?.workIntents?.[hash(message)];
        const resourceAdmissionRequired=config.resources?.resourceAdmissionEnabled===true&&!!config.resources?.resourceJobs?.[hash(message)];
        result=await runAdmitted(job,{id,signal,originalGoal:message,intent,resourceAdmissionRequired});
        state.lastJob={id,job,originalGoal:message,resourceAdmissionRequired,...(intent?{intent}:{})}; operation='work';
      } else if(plan.kind==='resume') {
        if(!state.lastJob) throw Error('No saved job in this conversation');
        result=await runAdmitted(state.lastJob.job,{id:state.lastJob.id,signal,originalGoal:state.lastJob.originalGoal??state.lastJob.job.goal,intent:state.lastJob.intent,resourceAdmissionRequired:state.lastJob.resourceAdmissionRequired===true}); operation='resume';
      } else if(plan.kind==='candidate') {
        const candidate=config.resources?.modelCandidates?.[plan.candidateId];
        if(!candidate||isPrivate(candidate)) throw Error('Unknown or private host model candidate');
        const {inspectFusionCandidate}=await asset('model-candidate.mjs');
        result=await inspectFusionCandidate(candidate,config.allowedRoots);operation='candidate';
      } else {
        const {scanCorpus,queryCorpus,readCorpusWithModel,buildModelCorpusIndex}=await loadCorpus();
        const {pathBoundaryCheck}=await asset('core.mjs');
        const docs=[];
        // Document paths and extraction grammar come only from trusted workspace config.
        for(const resource of config.resources?.documents??[]) {
          const check=pathBoundaryCheck(resource.path,config.allowedRoots);
          if(!check.ok||isPrivate(resource.path)) throw Error('Document outside host roots or private host state');
          docs.push({id:resource.id,text:fs.readFileSync(check.real,'utf8')});
        }
        if(!docs.length) throw Error('No configured corpus sources');
        if(config.resources?.corpusMode==='model') {
          if(typeof capabilities.corpusReader!=='function'||typeof capabilities.corpusVerifier!=='function'||!capabilities.corpusReaderId||!capabilities.corpusVerifierId||capabilities.corpusReaderId===capabilities.corpusVerifierId)throw Error('Distinct trusted corpus reader and verifier required');
          const checkpoint=path.join(dir,'corpus-reading.json');
          const previous=fs.existsSync(checkpoint)?JSON.parse(fs.readFileSync(checkpoint,'utf8')):[];
          const saved=new Map(previous.map(r=>[JSON.stringify([r.documentId,r.start,r.end]),r]));
          const reading=await readCorpusWithModel(docs,{reader:capabilities.corpusReader,readerId:capabilities.corpusReaderId,previous,onCheckpoint:value=>{saved.set(JSON.stringify([value.documentId,value.start,value.end]),value);atomicWrite(checkpoint,[...saved.values()]);}});
          const semantic=await buildModelCorpusIndex(docs,reading,{verifier:capabilities.corpusVerifier,verifierId:capabilities.corpusVerifierId});
          result={status:semantic.status,reading:{chunksRead:reading.chunksRead,claimsRead:reading.claimsRead,reusedChunks:reading.reusedChunks,status:reading.status},unsupported:semantic.unsupported,unknown:semantic.unknown,query:semantic.index?queryCorpus(semantic.index,plan.query??{}):null};
        } else {
          const index=scanCorpus(docs,config.resources?.extractors?{extractors:config.resources.extractors}:{});
          result=queryCorpus(index,plan.query??{});
        }
        operation='corpus';
      }
      const event={at:new Date().toISOString(),operation,inputDigest:hash(message),resultDigest:hash(result),status:result.status??'COMPUTED',requestId,scope:{...scope}};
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
