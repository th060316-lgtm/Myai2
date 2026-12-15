// Capability comparison for installed local parent/candidate runtimes. Never downloads
// models, trains, activates a candidate, or replaces the #37 byte-integrity handoff.
import {createHash} from 'node:crypto';
import fs from 'node:fs';
import {pathToFileURL} from 'node:url';
import {createLocalModelRouter} from './model-backend.mjs';
import {runEvaluation} from './model-eval.mjs';

export const FUSION_AXES = Object.freeze(['japanese','reasoning','creativity','domain_knowledge','retention']);
const hash = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const nonempty = value => typeof value==='string' && value.trim().length>0;
const digest = value => typeof value==='string' && /^(?:sha256:)?[a-f0-9]{64}$/.test(value);
const mean = values => values.length && values.every(Number.isFinite) ? values.reduce((a,b)=>a+b,0)/values.length : null;
function validateOracle(task) {
 const scorer=task.scorer;
 if(!nonempty(scorer))throw Error('Explicit independent scorer required: '+task.id);
 if(task.axis==='creativity'&&scorer!=='external_verifier')throw Error('Creative quality requires an independent judge: '+task.id);
 const strings=value=>Array.isArray(value)&&value.length>0&&value.every(nonempty)&&new Set(value).size===value.length;
 const jsonValue=value=>value===null||typeof value==='string'||typeof value==='boolean'||(typeof value==='number'&&Number.isFinite(value))||(Array.isArray(value)&&value.every(jsonValue))||(value&&typeof value==='object'&&Object.getPrototypeOf(value)===Object.prototype&&Object.entries(value).every(([k,v])=>jsonValue(v)));
 const scalar=value=>typeof value==='string'?value.trim().length>0:typeof value==='boolean'||(typeof value==='number'&&Number.isFinite(value));
 let valid=false;
 if(scorer==='exact_match')valid=Object.hasOwn(task,'expected')&&scalar(task.expected);
 else if(scorer==='numeric_within')valid=Number.isFinite(task.expected)&&(task.tolerance===undefined||(Number.isFinite(task.tolerance)&&task.tolerance>=0));
 else if(scorer==='contains_all')valid=strings(task.mustContain);
 else if(scorer==='contains_any')valid=strings(task.mustContainAny);
 else if(scorer==='keyword_recall')valid=strings(task.keywords);
 else if(scorer==='json_fields'){
  const fields=task.jsonFields;
  valid=fields&&typeof fields==='object'&&!Array.isArray(fields)&&Object.keys(fields).length>0&&Object.entries(fields).every(([key,value])=>nonempty(key)&&!['__proto__','constructor','prototype'].includes(key)&&jsonValue(value));
 }
 else if(scorer==='external_verifier')valid=nonempty(task.rubric)&&['objective','subjective'].includes(task.assessmentKind)&&(task.axis!=='creativity'||task.assessmentKind==='subjective');
 if(!valid)throw Error('Nonempty independent oracle/rubric required for '+scorer+': '+task.id);
}


/**
 * Host trust boundary: routerHost supplies runtime configuration/transport, and
 * verifyOutput supplies a separate judge. Neither metadata nor an HTTP response
 * proves genuine weights, training provenance, license rights or model quality.
 * candidate/parents require {id, model, backend, expectedDigest}, matching the
 * discovered local inventory. Read-only manifest verification remains separate.
 */
export async function evaluateFusionRuntime(spec = {}, host = {}) {
 const {candidate,parents,tasks,conditions,trainingSet=[]} = structuredClone(spec);
 if(!candidate || !Array.isArray(parents) || !parents.length) throw Error('Candidate and at least one parent required');
 const models=[...parents,candidate];
 if(new Set(models.map(m=>m.id)).size!==models.length || models.some(m=>!nonempty(m.id)||!nonempty(m.model)||!nonempty(m.backend)||!digest(m.expectedDigest))) throw Error('Unique identities, explicit backend/model and expected local digests required');
 if(!conditions || !nonempty(conditions.datasetVersion)||!nonempty(conditions.promptTemplate) || !conditions.promptTemplate.includes('{{prompt}}')) throw Error('Dataset version and explicit prompt template required');
 const settings=conditions.settings;
 if(!settings || !Number.isInteger(settings.seed)||!Number.isFinite(settings.temperature)||settings.temperature<0||!Number.isInteger(settings.num_predict)||settings.num_predict<1||!Number.isInteger(settings.num_ctx)||settings.num_ctx<1) throw Error('Explicit seed, temperature, output limit and context required');
 if(!Array.isArray(tasks)||!tasks.length||tasks.some(t=>!nonempty(t.id)||!nonempty(t.prompt)||!FUSION_AXES.includes(t.axis))) throw Error('Nonempty held-out tasks with ids, prompts and capability axes required');
 tasks.forEach(validateOracle);
 const missingAxes=FUSION_AXES.filter(axis=>!tasks.some(t=>t.axis===axis));
 const router=createLocalModelRouter(host.routerHost ?? {});
 const inventory=await router.listModels(host.signal);
 const bindings=models.map(m=>({id:m.id,model:m.model,backend:m.backend,expectedDigest:m.expectedDigest,observed:inventory.models.find(x=>x.id===m.model&&x.backend===m.backend&&!x.remote)??null}));
 const conditionIssues=[];
 for(const binding of bindings){
  const observed=binding.observed;
  if(!observed)continue;
  for(const field of ['templateHash','quantization','contextLength'])if(!observed[field])conditionIssues.push({id:binding.id,field,reason:'UNKNOWN_RUNTIME_CONDITION'});
  if(observed.contextLength && settings.num_ctx>observed.contextLength)conditionIssues.push({id:binding.id,field:'contextLength',reason:'REQUEST_EXCEEDS_DECLARED_CONTEXT'});
 }
 for(const field of ['templateHash','quantization']){
  const known=bindings.map(b=>b.observed?.[field]);
  if(known.every(Boolean)&&new Set(known).size>1)conditionIssues.push({field,reason:'RUNTIME_CONDITION_MISMATCH'});
 }
 for(let i=0;i<models.length;i++)for(let j=0;j<i;j++){
  if(models[i].expectedDigest.replace(/^sha256:/,'')===models[j].expectedDigest.replace(/^sha256:/,''))conditionIssues.push({ids:[models[j].id,models[i].id],reason:'SAME_RUNTIME_DIGEST_NOT_INDEPENDENT_MODELS'});
 }
 const invalid=bindings.filter(b=>!b.observed||b.observed.digest!==b.expectedDigest);
 const base={schemaVersion:'myai2.fusion.evaluation.v1',conditions:{...conditions,datasetSha256:hash(tasks),promptTemplateSha256:hash(conditions.promptTemplate)},inventory,bindings,missingAxes,conditionIssues,comparable:conditionIssues.length===0,
   proof:{transport:host.routerHost?.fetch?'HOST_SUPPLIED_TRANSPORT':'LOCAL_ROUTER',weights:'NOT_AUTHENTICATED_BY_HTTP',artifactBinding:'REQUIRES_BYTE_HANDOFF_AND_LOADER_PROVENANCE',license:'NOT_REVIEWED_BY_EVALUATOR',majorGate:'NOT_DECIDED'},resources:{hostRssBeforeBytes:process.memoryUsage().rss,runtimeRamBytes:null,runtimeVramBytes:null}};
 if(invalid.length) return {...base,status:'BLOCKED_IDENTITY',unresolved:invalid.map(b=>({id:b.id,reason:b.observed?'DIGEST_MISMATCH':'NOT_INSTALLED_LOCAL'})),evaluation:null};
 const started=performance.now(), cpu=process.cpuUsage();
 const execution=[];
 const evaluation=await runEvaluation({candidates:models,tasks,trainingSet,baselineId:parents[0].id,runOptions:settings,
   verifyOutput:host.verifyOutput,
   runCandidate:async ({candidate:m,task,options})=>{
    const prompt=conditions.promptTemplate.replaceAll('{{prompt}}',task.prompt);
    const result=await router.runModel({backend:m.backend,model:m.model,messages:[{role:'user',content:prompt}],options},host.signal);
    // Digest is re-read by router immediately before each inference, not just once.
    const valid=result.status==='SUCCEEDED' && result.modelIdentity?.digest===m.expectedDigest && result.modelIdentity?.resolvedModel===m.model;
    execution.push({candidateId:m.id,taskId:task.id,status:result.status,modelIdentity:result.modelIdentity,settings:result.settings,measurements:result.measurements,evidence:result.evidence,unresolved:result.unresolved});
    return {output:result.message,measurements:result.measurements,modelIdentity:result.modelIdentity,error:valid?null:(result.error??'Incomplete inference or runtime identity changed')};
   }});
 const candidateResult=evaluation.results.find(r=>r.id===candidate.id);
 const byAxis=Object.fromEntries(FUSION_AXES.map(axis=>{
  const ids=new Set(tasks.filter(t=>t.axis===axis).map(t=>t.id));
  return [axis,Object.fromEntries(evaluation.results.map(r=>[r.id,mean(r.tasks.filter(t=>ids.has(t.taskId)).map(t=>t.objective))]))];
 }));
 const subjectiveByAxis=Object.fromEntries(FUSION_AXES.map(axis=>{
  const ids=new Set(tasks.filter(t=>t.axis===axis).map(t=>t.id));
  return [axis,Object.fromEntries(evaluation.results.map(r=>[r.id,mean(r.tasks.filter(t=>ids.has(t.taskId)).map(t=>t.subjective?.score))]))];
 }));
 const comparisons=parents.map(parent=>{
  const prior=evaluation.results.find(r=>r.id===parent.id);
  const axisDeltas=Object.fromEntries(FUSION_AXES.map(axis=>[axis,Number.isFinite(byAxis[axis][candidate.id])&&Number.isFinite(byAxis[axis][parent.id])?byAxis[axis][candidate.id]-byAxis[axis][parent.id]:null]));
  const regressions=tasks.flatMap(t=>{
   const a=prior.tasks.find(x=>x.taskId===t.id),b=candidateResult.tasks.find(x=>x.taskId===t.id);
   return Number.isFinite(a.objective)&&Number.isFinite(b.objective)&&b.objective<a.objective?[{taskId:t.id,axis:t.axis,delta:b.objective-a.objective}]:[];
  });
  const subjectiveAxisDeltas=Object.fromEntries(FUSION_AXES.map(axis=>[axis,Number.isFinite(subjectiveByAxis[axis][candidate.id])&&Number.isFinite(subjectiveByAxis[axis][parent.id])?subjectiveByAxis[axis][candidate.id]-subjectiveByAxis[axis][parent.id]:null]));
  return {parentId:parent.id,axisDeltas,subjectiveAxisDeltas,regressions,retentionRegressions:regressions.filter(r=>r.axis==='retention'),compositeDelta:Number.isFinite(prior.objectiveScore)&&Number.isFinite(candidateResult.objectiveScore)?candidateResult.objectiveScore-prior.objectiveScore:null};
 });
 const allScored=evaluation.results.every(r=>r.tasks.every(t=>(Number.isFinite(t.objective)||Number.isFinite(t.subjective?.score))&&!t.error));
 return {...base,status:conditionIssues.length?'CONFOUNDED_COMPARISON':allScored&&!missingAxes.length?'COMPARISON_RECORDED':'PARTIAL_COMPARISON',evaluation,byAxis,subjectiveByAxis,comparisons,execution,
  resources:{...base.resources,hostRssAfterBytes:process.memoryUsage().rss,hostCpuMicroseconds:process.cpuUsage(cpu),elapsedMs:performance.now()-started},
  unresolved:[...conditionIssues.map(issue=>'Runtime comparison condition: '+JSON.stringify(issue)),...missingAxes.map(axis=>'Missing capability axis: '+axis),...(!allScored?['Unscored tasks or failed inference remain']:[]),'HTTP measurements do not authenticate model weights, candidate-parent lineage or license rights. No automatic activation or Major acceptance.']};
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 if(process.argv.length!==3) throw Error('Usage: node fusion-evaluation.mjs LOCAL_SPEC.json');
 const spec=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
 console.log(JSON.stringify(await evaluateFusionRuntime(spec,{routerHost:{config:spec.routerConfig??{}}}),null,2));
}
