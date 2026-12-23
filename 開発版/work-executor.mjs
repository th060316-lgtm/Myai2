/** Local multi-step work engine. Plans are proposals; host skills and acceptance own authority. */
import fs from 'node:fs';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { execute, independentVerify, pathBoundaryCheck } from './core.mjs';
import { applyEdits, decodeText } from './document-core.mjs';
import { listCatalog } from './software-adapters.mjs';
import { acquireProcessLease } from './process-lease.cjs';

const hash = value => createHash('sha256').update(typeof value === 'string' || Buffer.isBuffer(value) ? value : JSON.stringify(value)).digest('hex');
const clone = value => JSON.parse(JSON.stringify(value));
const ID = /^[a-zA-Z0-9_-]{1,100}$/;
const lexical=(a,b)=>a<b?-1:a>b?1:0;
const compareChange=(a,b)=>lexical(a.id,b.id)||lexical(a.field,b.field);
const ref = id => ({ $step: id });
function resolveInput(value, results) {
 if (value && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length === 1 && typeof value.$step === 'string') {
  if (!Object.hasOwn(results, value.$step)) throw Error('Unresolved step reference');
  return clone(results[value.$step]);
 }
 if (Array.isArray(value)) return value.map(v => resolveInput(v, results));
 if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k,v]) => [k, resolveInput(v, results)]));
 return value;
}
// Shared strict CSV/TSV grammar. Quoted CR/LF belongs to the value; CRLF
// outside quotes is a record boundary. A closing quote must end the field.
function parseDelimited(text, delimiter=',') {
 const rows=[];let row=[],field='',quoted=false,closed=false,started=false;
 const pushField=()=>{row.push(field);field='';closed=false;started=false;};
 const pushRow=()=>{pushField();rows.push(row);row=[];};
 for(let i=0;i<text.length;i++) { const c=text[i];
  if(quoted) {
   if(c==='"') {if(text[i+1]==='"'){field+='"';i++;}else{quoted=false;closed=true;}}
   else field+=c;
   continue;
  }
  if(c===delimiter){pushField();continue;}
  if(c==='\n'||c==='\r'){if(c==='\r'&&text[i+1]==='\n')i++;pushRow();continue;}
  if(closed)throw Error('Invalid delimited text after closing quote');
  if(c==='"'){if(started)throw Error('Invalid delimited quote');quoted=true;started=true;}
  else{field+=c;started=true;}
 }
 if(quoted)throw Error('Unclosed delimited quote');
 if(started||closed||row.length)pushRow();
 const headers=rows.shift();if(!headers?.length||headers.some(h=>!h.trim())||new Set(headers).size!==headers.length)throw Error('Invalid delimited headers');
 return rows.filter(r=>r.some(x=>x!=='')).map(r=>{if(r.length!==headers.length)throw Error('Delimited column mismatch');return Object.fromEntries(headers.map((h,i)=>[h,r[i]]));});
}
const builtInKinds=new Set(['aggregate','reconcile','edit','profile']);
function kindOf(job) {
 if(job.kind)return job.kind;
 if(/集計|aggregate|group|sum|合計/i.test(job.goal))return 'aggregate';
 if(/照合|reconcile|比較/i.test(job.goal))return 'reconcile';
 if(/編集|置換|replace|edit/i.test(job.goal))return 'edit';
 throw Error('No applicable built-in skill; configure a host planner and acceptance verifier');
}
function columns(rows,job) {
 if(!Array.isArray(rows)||!rows.length||rows.some(r=>!r||typeof r!=='object'||Array.isArray(r)))throw Error('Expected nonempty record array');
 const names=Object.keys(rows[0]).filter(k=>rows.every(r=>Object.hasOwn(r,k)));
 const number=v=>typeof v==='number'&&Number.isFinite(v)||typeof v==='string'&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(v.trim())&&Number.isFinite(Number(v));
 const groups=names.filter(k=>rows.every(r=>typeof r[k]==='string'&&!number(r[k])));
 const values=names.filter(k=>rows.every(r=>number(r[k])));
 const group=job.group??(groups.length===1?groups[0]:null),value=job.value??(values.length===1?values[0]:null);
 if(!group||!names.includes(group)||(!job.count&&!value)||value&&!names.includes(value))throw Error('Ambiguous/missing columns; supply group/value in the task intent');
 if(!rows.every(r=>typeof r[group]==='string')||!job.count&&!rows.every(r=>number(r[value])))throw Error('Selected columns have invalid text/numeric values');
 return {group,value};
}
// This verifier does not call the executor's aggregation implementation.
function expectedAggregate(rows,job) {
 const {group,value}=columns(rows,job),ordered=rows.map(row=>({key:row[group],value:job.count?1:Number(row[value])}));
 ordered.sort((a,b)=>lexical(a.key,b.key));const out={};
 for(let i=0;i<ordered.length;) {
  const key=ordered[i].key;let total=0;
  do{total+=ordered[i++].value;}while(i<ordered.length&&ordered[i].key===key);
  if(!Number.isFinite(total))throw Error('Non-finite aggregate');
  Object.defineProperty(out,key,{value:total,enumerable:true,writable:true,configurable:true});
 }
 return out;
}
function expectedReconcile(a,b,job) {
 const fields=job.compareFields,key=job.keyField;
 if(!key||!Array.isArray(fields)||!fields.length)throw Error('keyField/compareFields required');
 for(const rows of [a,b])if(!Array.isArray(rows)||rows.some(r=>typeof r?.[key]!=='string'||!r[key]||fields.some(f=>!Object.hasOwn(r,f)))||new Set(rows.map(r=>r[key])).size!==rows.length)throw Error('Invalid or duplicate reconciliation IDs');
 const left=[...a].sort((x,y)=>lexical(x[key],y[key])),right=[...b].sort((x,y)=>lexical(x[key],y[key]));
 const result={missing:[],unexpected:[],changed:[]};let i=0,j=0;
 while(i<left.length||j<right.length){
  if(i===left.length){result.missing.push(right[j++][key]);continue;}
  if(j===right.length){result.unexpected.push(left[i++][key]);continue;}
  const cmp=lexical(left[i][key],right[j][key]);
  if(cmp<0){result.unexpected.push(left[i++][key]);continue;}
  if(cmp>0){result.missing.push(right[j++][key]);continue;}
  for(const field of [...fields].sort())if(!isDeepStrictEqual(left[i][field],right[j][field]))result.changed.push({id:right[j][key],field,reference:right[j][field],actual:left[i][field]});
  i++;j++;
 }
 return result;
}
// Resolve edits separately from document-core and apply in reverse offset order.
function expectedEdit(text,edits) {
 if(!Array.isArray(edits)||!edits.length)throw Error('No edits');
 const chars=[...text],spans=[];
 for(const e of edits) {
  if(typeof e.replacement!=='string')throw Error('Invalid replacement');
  if(Number.isSafeInteger(e.start)&&Number.isSafeInteger(e.end))spans.push({...e});
  else if(typeof e.find==='string'&&e.find) {
   const hits=[];for(let i=0;(i=text.indexOf(e.find,i))!==-1;i+=e.find.length)hits.push({start:[...text.slice(0,i)].length,end:[...text.slice(0,i+e.find.length)].length,replacement:e.replacement});
   if(!hits.length||hits.length>1&&e.all!==true)throw Error('Missing or ambiguous anchor');spans.push(...hits);
  } else throw Error('Invalid edit');
 }
 spans.sort((a,b)=>a.start-b.start);
 for(let i=0;i<spans.length;i++)if(spans[i].start<0||spans[i].end<spans[i].start||spans[i].end>chars.length||i&&spans[i].start<spans[i-1].end)throw Error('Invalid/overlapping span');
 for(const e of spans.reverse())chars.splice(e.start,e.end-e.start,...e.replacement);
 return chars.join('');
}
const profileType=value=>{
 if(typeof value==='string'&&value.trim()&&/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:e[+-]?\d+)?$/i.test(value.trim())&&Number.isFinite(Number(value)))return 'numericText';
 return Array.isArray(value)?'array':typeof value;
};
function profileRows(rows){
 if(!Array.isArray(rows)||rows.some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw Error('Profile requires a table of records');
 return rows;
}
const isPresent=value=>value!=null&&value!=='';
function buildProfile(input){
 const rows=profileRows(input),stats=new Map();
 for(const row of rows) for(const [name,value] of Object.entries(row)){
  if(!stats.has(name))stats.set(name,{present:0,types:new Set()});
  if(isPresent(value)){
   const column=stats.get(name);
   column.present++;
   column.types.add(profileType(value));
  }
 }
 return {rowCount:rows.length,columns:[...stats.keys()].sort().map(name=>{
  const {present,types}=stats.get(name);
  return {name,present,missing:rows.length-present,types:[...types].sort()};
 })};
}
function expectedProfile(input){
 const rows=profileRows(input),names=[...new Set(rows.flatMap(Object.keys))].sort();
 return {rowCount:rows.length,columns:names.map(name=>{
  const values=rows.filter(row=>Object.hasOwn(row,name)).map(row=>row[name]).filter(isPresent);
  return {name,present:values.length,missing:rows.length-values.length,types:[...new Set(values.map(profileType))].sort()};
 })};
}
function defaultPlan(job) {
 const kind=kindOf(job),steps=[{id:'source',routes:[{skill:'source.read',input:{path:job.source,format:job.format}}]}];
 if(kind==='reconcile')steps.push({id:'reference',routes:[{skill:'source.read',input:{path:job.reference,format:job.referenceFormat}}]});
 steps.push({id:'transform',routes:[{skill:`${kind}.transform`,input:{source:ref('source'),...(kind==='reconcile'?{reference:ref('reference')}:{}),job}}]});
 steps.push({id:'artifact',routes:[{skill:'artifact.publish',input:{value:ref('transform'),path:job.output,kind}}]});
 return {steps};
}

export function createWorkExecutor(host={}) {
 if(typeof host.storageRoot!=='string'||!Array.isArray(host.allowedRoots)||!host.allowedRoots.length||typeof host.authorize!=='function')throw Error('Trusted storageRoot, allowedRoots and authorize required');
 const storageRoot=path.resolve(host.storageRoot);
 // Parent is host-controlled. Do not follow an existing symlink at the storage boundary.
 if(fs.existsSync(storageRoot)&&fs.lstatSync(storageRoot).isSymbolicLink())throw Error('Symlink storageRoot rejected');
 fs.mkdirSync(storageRoot,{recursive:true});
 const runs=path.join(storageRoot,'work-runs');fs.mkdirSync(runs,{recursive:true});
 if(fs.lstatSync(runs).isSymbolicLink())throw Error('Symlink work-runs rejected');
 const context=clone(host.context??{}),scopeHash=hash({context,allowedRoots:host.allowedRoots.map(r=>path.resolve(r))});
 async function authorize(operationId,input) {
  const verdict=await host.authorize({operationId,input,context});
  if(verdict?.allowed!==true)throw Error('HOST_DENIED: '+(verdict?.reason??operationId));
 }
 function checked(p) {
  const bc=pathBoundaryCheck(p,host.allowedRoots,{cwd:host.cwd});if(!bc.ok)throw Error('Path boundary: '+bc.reason);return bc.real;
 }
 async function expectedForJob(job) {
  const kind=kindOf(job);await authorize('work.source.read',{path:job.source});const source=readSource({path:job.source,format:job.format});
  if(kind==='aggregate')return expectedAggregate(source.data,job);
  if(kind==='profile')return expectedProfile(source.data);
  if(kind==='edit')return expectedEdit(source.data,job.edits);
  if(kind==='reconcile'){await authorize('work.source.read',{path:job.reference});return expectedReconcile(source.data,readSource({path:job.reference,format:job.referenceFormat}).data,job);}
  throw Error('Custom job requires trusted host.accept');
 }
 function readSource(input) {
  const p=checked(input.path);if(fs.statSync(p).size>(host.maxSourceBytes??128*1024*1024))throw Error('Source exceeds configured byte budget');const bytes=fs.readFileSync(p);
  const {text}=decodeText(bytes),ext=path.extname(p).toLowerCase(),format=input.format??({'.json':'json','.csv':'csv','.tsv':'tsv'}[ext]??'text');
  return {path:p,sha256:hash(bytes),format,data:format==='json'?JSON.parse(text):format==='csv'?parseDelimited(text):format==='tsv'?parseDelimited(text,'\t'):text};
 }
 async function sourceSnapshots(task){
  const sources=[];for(const [key,formatKey] of [['source','format'],['reference','referenceFormat']])if(task[key]){await authorize('work.source.read',{path:task[key]});const source=readSource({path:task[key],format:task[formatKey]});sources.push({role:key,...source});}
  return sources;
 }
 const skills=new Map();
 function add(skill) {
  if(!skill||typeof skill.id!=='string'||typeof skill.execute!=='function'||typeof skill.verify!=='function'||skills.has(skill.id))throw Error('Invalid/duplicate trusted skill');skills.set(skill.id,skill);
 }
 add({idempotent:true,id:'source.read',execute:readSource,verify:({input,result})=>independentVerify(result,readSource(input)).pass});
 add({idempotent:true,id:'aggregate.transform',execute:({source,job})=>{
  const {group,value}=columns(source.data,job),expected=expectedAggregate(source.data,job),rows=source.data.map(r=>({...r,...(!job.count?{[value]:Number(r[value])}:{})}));
  return execute({goal:job.goal,rows,expected},{action:job.count?'group_count':'group_sum',group,value,reason:job.goal},{allowedRoots:host.allowedRoots}).result;
 },verify:({input,result})=>independentVerify(result,expectedAggregate(input.source.data,input.job)).pass});
 add({idempotent:true,id:'reconcile.transform',execute:({source,reference,job})=>execute({goal:job.goal,rows:source.data,referenceRows:reference.data,expected:expectedReconcile(source.data,reference.data,job)},{action:'record_reconcile',keyField:job.keyField,compareFields:job.compareFields,reason:job.goal,goalContribution:job.goal}).result,
 verify:({input,result})=>{const expected=expectedReconcile(input.source.data,input.reference.data,input.job);return isDeepStrictEqual({...result,changed:[...result.changed].sort(compareChange)},expected);}});
 add({idempotent:true,id:'profile.transform',execute:({source})=>buildProfile(source.data),verify:({input,result})=>independentVerify(result,expectedProfile(input.source.data)).pass});
 add({idempotent:true,id:'edit.transform',execute:({source,job})=>applyEdits(source.data,job.edits).text,verify:({input,result})=>result===expectedEdit(input.source.data,input.job.edits)});
 add({idempotent:true,id:'artifact.publish',execute:async ({value,path:p,kind},{job,intent,originalGoal,results})=>{
  const task=intent??job,builtIn=builtInKinds.has(kindOf(job));
  if(intent&&!isDeepStrictEqual(value,await expectedForJob(intent)))throw Error('Independent intent rejected artifact before publication');
  if(typeof host.verifyArtifact==='function'){
   await authorize('work.intent.verify',{phase:'artifact'});
   if(await host.verifyArtifact({originalGoal,job:clone(job),intent:intent&&clone(intent),value:clone(value),path:p,kind,sources:await sourceSnapshots(task),context})!==true)throw Error('Host intent verifier rejected artifact before publication');
  } else if(typeof host.accept==='function'){
   // Custom acceptance must inspect the proposed value before effects, not only a persisted file.
   await authorize('work.accept',{phase:'before-publication'});
   if(await host.accept({phase:'before-publication',job:clone(job),results:clone(results),artifacts:[],proposedArtifact:{path:p,kind,value:clone(value)},context})!==true)throw Error('Host acceptance rejected artifact before publication');
  }
  if(builtIn&&!isDeepStrictEqual(value,await expectedForJob(job)))throw Error('Task acceptance rejected artifact before publication');
  const dest=checked(p);if(intent&&dest!==checked(intent.output))throw Error('Independent intent output differs from proposed artifact');if(builtIn&&dest!==checked(job.output))throw Error('Proposed artifact path differs from task output');if([job.source,job.reference].filter(Boolean).some(source=>checked(source)===dest))throw Error('Source and output must differ');
  const text=kind==='edit'?value:JSON.stringify(value,null,2)+'\n';
  if(typeof text!=='string')throw Error('Artifact must serialize to text');
  if(fs.existsSync(dest)) {if(!fs.readFileSync(dest).equals(Buffer.from(text)))throw Error('Existing output collision; preserved');}
  else {const out=execute({goal:'Publish verified work result',content:text},{action:'safe_write',path:dest,reason:'Persist verified result'},{allowedRoots:host.allowedRoots});if(!out.pass)throw Error(out.verification.reason);}
  return {path:dest,sha256:hash(fs.readFileSync(dest)),bytes:fs.statSync(dest).size};
 },verify:({input,result})=>{const p=checked(input.path),bytes=fs.readFileSync(p);return result.path===p&&result.sha256===hash(bytes)&&result.bytes===bytes.length&&(input.kind==='edit'?bytes.toString('utf8')===input.value:isDeepStrictEqual(JSON.parse(bytes.toString('utf8')),input.value));}});
 for(const skill of host.skills??[])add(skill);
 function statePath(id){if(!ID.test(id))throw Error('Invalid run ID');return path.join(runs,id+'.json');}
 function save(state){const dest=statePath(state.id),tmp=dest+'.'+randomUUID()+'.tmp';fs.writeFileSync(tmp,JSON.stringify(state,null,2)+'\n',{flag:'wx'});fs.renameSync(tmp,dest);}
 function inspect(id){const p=statePath(id);if(fs.lstatSync(p).isSymbolicLink())throw Error('Symlink checkpoint rejected');return JSON.parse(fs.readFileSync(p,'utf8'));}
 async function run(job,opts={}) {
  if(typeof job?.goal!=='string'||!job.goal.trim())throw Error('Goal required');
  job=clone(job);
  const intent=opts.intent==null?null:clone(opts.intent),originalGoal=opts.originalGoal??intent?.goal??job.goal;
  if(typeof originalGoal!=='string'||!originalGoal.trim())throw Error('Original goal required');
  if(intent&&(typeof intent.goal!=='string'||intent.goal!==originalGoal||!intent.source||!intent.output))throw Error('Invalid independent task intent');
  const intentHash=hash({originalGoal,intent});
  if(job.output&&[job.source,job.reference].filter(Boolean).some(p=>path.resolve(host.cwd??process.cwd(),p)===path.resolve(host.cwd??process.cwd(),job.output)))throw Error('Source and output must differ');
  const id=opts.id??randomUUID(),file=statePath(id),lock=file+'.lock';
  const lease=acquireProcessLease(lock);let state;
  try {
   await authorize('work.run',{id,job});
   if(fs.existsSync(file)) {
    if(fs.lstatSync(file).isSymbolicLink())throw Error('Symlink checkpoint rejected');
    state=inspect(id);if(state.version!==1||state.jobHash!==hash(job)||state.scopeHash!==scopeHash)throw Error('Resume job or authority context drift');
    if(state.intentHash&&state.intentHash!==intentHash)throw Error('Resume independent intent drift');
    if(!state.intentHash&&(intent||opts.originalGoal))throw Error('Resume legacy checkpoint has no bound independent intent');
   } else {
    const plan=await (host.planner??defaultPlan)(clone(job),{skills:[...skills.keys()],softwareCatalog:listCatalog().map(x=>({id:x.id,key:x.key,name:x.name}))});
    if(!Array.isArray(plan?.steps)||!plan.steps.length||plan.steps.length>(host.maxPlanSteps??100))throw Error('Invalid or oversized plan');
    const ids=new Set();for(const step of plan.steps){if(!ID.test(step.id)||ids.has(step.id)||!Array.isArray(step.routes)||!step.routes.length||step.routes.length>12||step.routes.some(r=>!skills.has(r.skill)))throw Error('Invalid step or unregistered skill');ids.add(step.id);}
    state={version:1,id,jobHash:hash(job),scopeHash,intentHash,goal:job.goal,plan:clone(plan),status:'RUNNING',completed:[],attempts:[],artifacts:[],createdAt:new Date().toISOString(),metrics:{interventions:0,rejectedResults:0,fallbacks:0}};save(state);
   }
   if (opts.userResumeRequestId !== undefined) {
    if (typeof opts.userResumeRequestId !== 'string' || !opts.userResumeRequestId.trim()) throw Error('Invalid user resume request identity');
    state.userResumeRequestIds ??= [];
    if (!state.userResumeRequestIds.includes(opts.userResumeRequestId)) {
      state.userResumeRequestIds.push(opts.userResumeRequestId);
      state.metrics.interventions=state.userResumeRequestIds.length;
      state.metrics.interventionsBasis='distinct native user resume requests observed by the host';
      save(state);
    }
   }
   const results=Object.create(null);
   if(host.requireIndependentIntent===true&&!intent&&typeof host.verifyIntent!=='function')throw Error('Independent intent contract or verifier required');
   if(intent){
    // This task comes from a trusted caller independently of the planner, never from plan fields.
    for(const key of ['source','reference','output'])if(intent[key]&&checked(intent[key])!==checked(job[key]))throw Error('Independent intent '+key+' mismatch');
    if(kindOf(intent)!==kindOf(job))throw Error('Independent intent operation mismatch');
    for(const key of ['group','value','count','keyField','compareFields','edits','format','referenceFormat'])if(Object.hasOwn(intent,key)&&!isDeepStrictEqual(intent[key],job[key]))throw Error('Independent intent '+key+' mismatch');
   }
   if(typeof host.verifyIntent==='function'){
    await authorize('work.intent.verify',{phase:'plan'});
    if(await host.verifyIntent({originalGoal,job:clone(job),intent:intent&&clone(intent),sources:await sourceSnapshots(intent??job),context})!==true)throw Error('Independent intent verifier rejected task');
   }
   state.intentEvidence={mode:intent?'independent-task':typeof host.verifyIntent==='function'?'host-verifier':'job-only',originalGoalSha256:hash(originalGoal)};save(state);
   if(state.current&&!state.completed.some(s=>s.id===state.current.step)){
    const interrupted=state.plan.steps.find(s=>s.id===state.current.step)?.routes[state.current.route];
    if(!interrupted||skills.get(interrupted.skill)?.idempotent!==true)throw Error('Interrupted non-idempotent skill requires host recovery: '+state.current.step);
   }
   // Re-read inputs and re-verify persisted results before trusting a resume.
   for(const done of state.completed){const step=state.plan.steps.find(s=>s.id===done.id),route=step.routes[done.route],skill=skills.get(route.skill),input=resolveInput(route.input,results);await authorize('work.'+skill.id,input);if(!await skill.verify({input,result:done.result,job:clone(job),context}))throw Error('Resume evidence drift: '+done.id);results[done.id]=clone(done.result);}
   let count=0;const budget=opts.maxSteps??Infinity;
   if(!(budget===Infinity||Number.isSafeInteger(budget)&&budget>=0))throw Error('Invalid step budget');
   for(const step of state.plan.steps.slice(state.completed.length)) {
    if(opts.signal?.aborted||count>=budget){state.status='PAUSED';save(state);return clone(state);}
    let accepted=false;
    for(let ri=0;ri<step.routes.length;ri++) {
     const route=step.routes[ri],skill=skills.get(route.skill),input=resolveInput(route.input,results),attempt={step:step.id,skill:route.skill,route:ri,startedAt:new Date().toISOString()};
     // A journal is durable before invoking a potentially long trusted skill.
     state.current={step:step.id,route:ri};save(state);
     try {
      await authorize('work.'+skill.id,input);
      const result=clone(await skill.execute(clone(input),{job:clone(job),intent:intent&&clone(intent),originalGoal,results:clone(results),context,signal:opts.signal}));
      const verified=await skill.verify({input:clone(input),result:clone(result),job:clone(job),context});
      if(verified!==true)throw Error('Independent verification rejected result');
      results[step.id]=result;state.completed.push({id:step.id,route:ri,result});attempt.status='VERIFIED';accepted=true;
      if(ri>0)state.metrics.fallbacks++;if(skill.id==='artifact.publish')state.artifacts.push(result);
     } catch(e) {attempt.status='REJECTED';attempt.reason=String(e.message);state.metrics.rejectedResults++;}
     state.attempts.push(attempt);save(state);if(accepted)break;
    }
    if(!accepted){state.status='BLOCKED';state.unresolved='No verified route for '+step.id;save(state);return clone(state);}count++;
   }
   // Built-in acceptance is anchored to the task intent, not the proposed plan.
   if(typeof host.accept==='function') {
    await authorize('work.accept',{id});
    if(await host.accept({job:clone(job),results:clone(results),artifacts:clone(state.artifacts),context})!==true)throw Error('Host acceptance rejected job');
   }
   const kind=kindOf(job);
   if(builtInKinds.has(kind)){
    const expected=await expectedForJob(job);
    await authorize('work.artifact.verify',{path:job.output});const output=checked(job.output),bytes=fs.readFileSync(output),actual=kind==='edit'?bytes.toString('utf8'):JSON.parse(bytes.toString('utf8'));
    if(!isDeepStrictEqual(actual,expected))throw Error('Final task acceptance rejected artifact');
    if(!state.artifacts.some(a=>a.path===output&&a.sha256===hash(bytes)))throw Error('Final output not recorded as verified artifact');
   }
   if(!builtInKinds.has(kind)&&typeof host.accept!=='function')throw Error('Custom job requires trusted host acceptance');
   state.status='ACCEPTED';state.acceptedAt=new Date().toISOString();delete state.current;delete state.unresolved;save(state);return clone(state);
  } catch(e) {
   if(state){state.status='BLOCKED';state.unresolved=String(e.message);save(state);return clone(state);}throw e;
  } finally {lease.release();}
 }
 return {run,inspect,listSkills:()=>[...skills.keys()]};
}
