import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateFusionRuntime,FUSION_AXES} from './fusion-evaluation.mjs';
import {runEvaluation,detectLeakage} from './model-eval.mjs';
const a='sha256:'+'a'.repeat(64),b='sha256:'+'b'.repeat(64),c='sha256:'+'c'.repeat(64);
const models=[{id:'parent-a',model:'qwen-parent-a',backend:'test',expectedDigest:a},{id:'parent-b',model:'qwen-parent-b',backend:'test',expectedDigest:b},{id:'candidate',model:'qwen-candidate',backend:'test',expectedDigest:c}];
const spec=()=>({parents:models.slice(0,2),candidate:models[2],conditions:{datasetVersion:'held-out-v1',promptTemplate:'Answer only: {{prompt}}',settings:{temperature:0,seed:8,num_ctx:2048,num_predict:128}},tasks:FUSION_AXES.map((axis,i)=>({id:'task-'+i,axis,prompt:'Question '+i,scorer:axis==='creativity'?'external_verifier':'exact_match',expected:'correct',...(axis==='creativity'?{rubric:'Independently assess coherence and originality',assessmentKind:'subjective'}:{})}))});
function host({dropCandidate=false,changeDigest=false,outputs=null,done=true}={}){
 const calls=[];let tags=0;
 return {calls,verifyOutput:async({output})=>({kind:'subjective',score:output==='correct'?1:0,evidence:'Synthetic independent judge fixture; not a real creativity assessment'}),routerHost:{config:{backends:[{id:'test',endpoint:'http://127.0.0.1:12345',protocol:'ollama'}]},fetch:async (url,options)=>{
  const request=options.body?JSON.parse(options.body):null;calls.push({url,request});
  let data;
  if(url.endsWith('/tags')){tags++;data={models:models.filter(m=>!dropCandidate||m.id!=='candidate').map(m=>({name:m.model,size:1,digest:changeDigest&&tags>1?'sha256:'+'d'.repeat(64):m.expectedDigest}))};}
  else if(url.endsWith('/show'))data={details:{family:'qwen',quantization_level:'F16'},model_info:{'qwen.context_length':2048},template:'fixed'};
  else if(url.endsWith('/chat'))data={model:request.model,done,message:{content:outputs?outputs(request):'correct'},prompt_eval_count:10,eval_count:1,total_duration:4000000,load_duration:1000000};
  else throw Error('Unexpected request');
  return {ok:true,json:async()=>data};
 }}};
}
test('all parent comparisons retain task regressions, equal prompts/settings and measured identity',async()=>{
 const h=host({outputs:r=>r.model==='qwen-candidate'&&r.messages[0].content.endsWith('4')?'forgotten':'correct'});
 const result=await evaluateFusionRuntime(spec(),h);
 assert.equal(result.status,'COMPARISON_RECORDED');assert.equal(result.comparisons.length,2);
 for(const comparison of result.comparisons){assert.equal(comparison.retentionRegressions.length,1);assert.equal(comparison.axisDeltas.retention,-1);}
 const chats=h.calls.filter(c=>c.url.endsWith('/chat'));
 assert.equal(chats.length,15);
 for(let i=0;i<5;i++)assert.deepEqual(chats[i].request.messages,chats[i+10].request.messages);
 assert.ok(chats.every(c=>JSON.stringify(c.request.options)===JSON.stringify(spec().conditions.settings)));
 assert.equal(result.execution[0].measurements.loadDurationMs,1);assert.equal(result.execution[0].measurements.totalDurationMs,4);assert.equal(result.proof.transport,'HOST_SUPPLIED_TRANSPORT');assert.equal(result.proof.majorGate,'NOT_DECIDED');assert.equal(result.resources.runtimeVramBytes,null);
});
test('self-declared real_model and empty conditions cannot produce proof',async()=>{
 const s=spec();s.executionMode='real_model';s.conditions={};await assert.rejects(evaluateFusionRuntime(s,host()),/Dataset version/);
});
test('missing installed candidate blocks before any inference',async()=>{
 const h=host({dropCandidate:true});const result=await evaluateFusionRuntime(spec(),h);
 assert.equal(result.status,'BLOCKED_IDENTITY');assert.equal(result.evaluation,null);assert.equal(h.calls.filter(c=>c.url.endsWith('/chat')).length,0);
});
test('runtime digest change after discovery is a failure, never scored as successful output',async()=>{
 const result=await evaluateFusionRuntime(spec(),host({changeDigest:true}));
 assert.equal(result.status,'PARTIAL_COMPARISON');assert.ok(result.evaluation.results.every(r=>r.failedTasks===5));
});
test('incomplete runtime output is failed even when expected text matches',async()=>{
 const result=await evaluateFusionRuntime(spec(),host({done:false}));assert.equal(result.status,'PARTIAL_COMPARISON');assert.ok(result.evaluation.results.every(r=>r.objectiveScore===0));
});
test('independent creative judge is blinded and missing judge stays unscored',async()=>{
 const s=spec();s.tasks[2].scorer='external_verifier';s.tasks[2].rubric='Needs a coherent novel ending';
 const missingJudge=host();delete missingJudge.verifyOutput;let result=await evaluateFusionRuntime(s,missingJudge);assert.equal(result.status,'PARTIAL_COMPARISON');assert.equal(result.byAxis.creativity.candidate,null);
 let seen=0;
 result=await evaluateFusionRuntime(s,{...host(),verifyOutput:async input=>{seen++;assert.deepEqual(Object.keys(input).sort(),['output','task']);return {score:.75,kind:'subjective',evidence:'Coherence and novelty rubric evaluated separately'};}});
 assert.equal(seen,3);assert.equal(result.status,'COMPARISON_RECORDED');assert.equal(result.byAxis.creativity.candidate,null);assert.equal(result.subjectiveByAxis.creativity.candidate,.75);assert.equal(result.evaluation.results[0].tasksScored,4);
});
test('training leakage and empty verifier evidence are rejected',async()=>{
 const s=spec();s.trainingSet=[{prompt:s.tasks[0].prompt}];await assert.rejects(evaluateFusionRuntime(s,host()),/overlaps/);
 const result=await runEvaluation({candidates:[{id:'a'}],tasks:[{id:'q',prompt:'p',scorer:'external_verifier'}],runCandidate:async()=>({output:'x'}),verifyOutput:async()=>({score:1,evidence:''})});
 assert.match(result.results[0].tasks[0].error,/Invalid independent/);assert.equal(result.results[0].status,'FAILED');
});
test('remote backend configuration is blocked by existing router',async()=>{
 const h=host();h.routerHost.config.backends[0].endpoint='https://example.com';const result=await evaluateFusionRuntime(spec(),h);
 assert.equal(result.status,'BLOCKED_IDENTITY');assert.equal(h.calls.length,0);
});

test('unknown runtime quantization and changed template are recorded as confounds',async()=>{
 const h=host();const original=h.routerHost.fetch;
 h.routerHost.fetch=async(url,options)=>{
  const response=await original(url,options);const data=await response.json();
  if(url.endsWith('/show')){delete data.details.quantization_level;if(JSON.parse(options.body).model==='qwen-candidate')data.template='different runtime template';}
  return {ok:true,json:async()=>data};
 };
 const result=await evaluateFusionRuntime(spec(),h);
 assert.equal(result.status,'CONFOUNDED_COMPARISON');assert.equal(result.comparable,false);
 assert.ok(result.conditionIssues.some(i=>i.reason==='UNKNOWN_RUNTIME_CONDITION'));
 assert.ok(result.conditionIssues.some(i=>i.reason==='RUNTIME_CONDITION_MISMATCH'));
});

test('vacuous scorer fields and unjudged creativity are rejected before requests',async()=>{
 for(const change of [t=>delete t.scorer,t=>delete t.expected,t=>{t.expected='';},t=>{t.scorer='contains_all';t.mustContain=[];},t=>{t.scorer='json_fields';t.jsonFields={};},t=>{t.scorer='numeric_within';t.expected=NaN;},t=>{t.scorer='contains_any';t.mustContainAny=[''];}]){
  const s=spec(),h=host();change(s.tasks[0]);await assert.rejects(evaluateFusionRuntime(s,h),/scorer|required|oracle/i);assert.equal(h.calls.length,0);
 }
 const s=spec();s.tasks[2].scorer='exact_match';await assert.rejects(evaluateFusionRuntime(s,host()),/Creative quality/);
});
test('same model bytes under different candidate identities are a confounded comparison',async()=>{
 const s=spec();s.candidate={...s.candidate,model:s.parents[0].model,expectedDigest:s.parents[0].expectedDigest};
 const result=await evaluateFusionRuntime(s,host());assert.equal(result.status,'CONFOUNDED_COMPARISON');assert.equal(result.comparable,false);
 assert.ok(result.conditionIssues.some(i=>i.reason==='SAME_RUNTIME_DIGEST_NOT_INDEPENDENT_MODELS'));
});

test('independent judge cannot change a frozen subjective rubric into objective composite points',async()=>{
 const result=await evaluateFusionRuntime(spec(),{...host(),verifyOutput:async()=>({kind:'objective',score:1,evidence:'Wrong score channel'})});
 assert.equal(result.status,'PARTIAL_COMPARISON');assert.ok(result.evaluation.results.every(r=>r.tasks[2].error.includes('frozen assessment kind')));
 assert.ok(result.evaluation.results.every(r=>r.subjectiveScore===null));
});

{
 const leaked=detectLeakage({training:[{id:"train",content:"a different field",prompt:"Ｑ１"}],evaluation:[{id:"test",content:"also different",prompt:"q1"}]});
 assert.equal(leaked.leakedCount,1);
 const scores=await runEvaluation({candidates:[{id:"fixture"}],tasks:[
   {id:"exact",scorer:"exact_match",prompt:"Question",expected:"answer"},
   {id:"unknown",scorer:"external_verifier",assessmentKind:"objective",prompt:"Another question",rubric:"Independent"},
   {id:"creative",scorer:"external_verifier",assessmentKind:"subjective",prompt:"Write",rubric:"Creative"}
 ],runCandidate:async({task})=>{
   assert.equal(Object.hasOwn(task,"expected"),false);
   assert.equal(Object.hasOwn(task,"rubric"),false);
   return task.id==="creative"?{error:"no response"}:{output:"answer"};
 }});
 assert.equal(scores.results[0].objectiveScore,0.5);
 assert.equal(scores.results[0].objectiveTaskCount,2);
 assert.equal(scores.results[0].subjectiveScore,null);
 assert.equal(scores.results[0].subjectiveTaskCount,1);
 assert.equal(scores.results[0].status,"PARTIAL");
}
