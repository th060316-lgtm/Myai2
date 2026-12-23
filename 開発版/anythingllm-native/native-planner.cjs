'use strict';

const {workflowSteps}=require('./native-workflow.cjs');
const object=value=>!!value&&typeof value==='object'&&!Array.isArray(value);
const text=value=>typeof value==='string'&&!!value.trim();

function checkPlan(plan,{previous,catalog,recipes=[]}) {
  if(!object(plan)||!['chat','work','resume','corpus','candidate'].includes(plan.kind))throw Error('Expected a supported top-level plan kind');
  if(plan.kind==='resume'&&!previous)throw Error('This conversation has no saved job to resume');
  if(plan.kind==='candidate'&&!text(plan.candidateId))throw Error('Candidate ID is required');
  if(plan.kind==='corpus'&&plan.query!=null&&!object(plan.query))throw Error('Corpus query must be an object');
  if(plan.kind!=='work')return plan;
  const job=plan.job;
  if(!object(job)||!['aggregate','reconcile','edit','profile','workflow'].includes(job.kind)||!text(job.source))throw Error('Work requires a supported job kind and input reference');
  if(job.output!=null&&!text(job.output))throw Error('Output must be a nonempty path');
  if(job.kind==='reconcile'&&(!text(job.reference)||!text(job.keyField)||!Array.isArray(job.compareFields)||!job.compareFields.length||!job.compareFields.every(text)))throw Error('Reconciliation needs a reference, key and comparison fields');
  if(job.kind==='edit'&&(!Array.isArray(job.edits)||!job.edits.length))throw Error('Edit needs at least one change');
  if(job.kind==='workflow') {
    if(job.recipeId!=null) {
      if(job.steps!=null)throw Error('Choose a recipe or supply workflow steps');
      const recipe=recipes.find(entry=>entry.id===job.recipeId);
      if(!recipe)throw Error('Unknown recipe for this conversation');
      const expanded={...job,steps:recipe.steps.slice()};
      delete expanded.recipeId;
      workflowSteps(expanded,catalog);
      return {...plan,job:expanded};
    }
    workflowSteps(job,catalog);
  }
  return plan;
}

function planSchema(choices,operations) {
  const string={type:'string'},strings={type:'array',items:string};
  const job={type:'object',required:['kind','source'],additionalProperties:false,properties:{
    kind:{enum:['aggregate','reconcile','edit','profile','workflow']},source:string,output:string,
    group:string,value:string,count:{type:'boolean'},reference:string,keyField:string,compareFields:strings,
    format:string,referenceFormat:string,recipeId:string,
    steps:{type:'array',items:operations.length?{enum:operations.map(operation=>operation.id)}:string},
    edits:{type:'array',items:{type:'object',properties:{find:string,replacement:string,all:{type:'boolean'},start:{type:'integer'},end:{type:'integer'}}}},
  }};
  return {type:'object',additionalProperties:false,required:['kind'],properties:{kind:{enum:choices},job,candidateId:string,query:{type:'object'},documentIds:strings}};
}

async function resolvePlan(planner,recover,args,catalog) {
  if(!recover)return {plan:await planner(args),attempts:1};
  let reason;
  try {return {plan:checkPlan(await planner(args),{previous:args.previous,catalog,recipes:args.recipes}),attempts:1};}
  catch(error) {reason=String(error.message).slice(0,160);}
  if(args.signal?.aborted)return {plan:null,attempts:1};
  const plan=checkPlan(await recover({...args,repairReason:reason}),{previous:args.previous,catalog,recipes:args.recipes});
  return {plan,attempts:2};
}

module.exports={checkPlan,resolvePlan,planSchema};
