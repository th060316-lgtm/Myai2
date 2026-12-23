// Separate evaluator for teacher, frozen base, and candidate adapter.
// The fusion evaluator retains its stronger digest contract for full-weight fusion.
import fs from 'node:fs';
import {spawn} from 'node:child_process';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {createLocalModelRouter} from './model-backend.mjs';
import {runEvaluation} from './model-eval.mjs';
import {verifyCandidateEntry} from './native-candidate-path.mjs';

export function readTasks(file) {
  return fs.readFileSync(file,'utf8').split(/\r?\n/).filter(Boolean).map(line=>JSON.parse(line));
}

export async function runLocalAdapter(entry, prompt, {python, allowedRoots, signal, maxNewTokens=128}={}) {
  const check=verifyCandidateEntry(entry,{allowedRoots});
  if(!check.ok)throw Error('Adapter integrity: '+check.reason);
  if(entry.runtime!=='peft-local'||!path.isAbsolute(python??''))throw Error('Unsupported or unconfigured adapter runner');
  const script=path.join(path.dirname(fileURLToPath(import.meta.url)),'model-distill.py');
  if(signal?.aborted)throw Error('Adapter inference cancelled');
  const bytes=JSON.stringify([{role:'user',content:prompt}]);
  if(Buffer.byteLength(bytes)>1024*1024)throw Error('Candidate context exceeds configured request limit');
  const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|PATHEXT|SystemRoot|WINDIR|COMSPEC|HOME|USERPROFILE|TEMP|TMP|LANG|LC_[A-Z_]+)$/i.test(key)));
  return new Promise((resolve,reject)=>{
    const child=spawn(python,[script,'--base',check.basePath,'--output',check.adapterPath,'--messages-stdin','--max-new-tokens',String(maxNewTokens)],{shell:false,windowsHide:true,env:{...env,HF_HUB_OFFLINE:'1',TRANSFORMERS_OFFLINE:'1'}});
    child.stdin.on('error',reject);
    child.stdin.end(bytes);
    let stdout='',stderr=''; const timer=setTimeout(()=>child.kill(),600000);
    const abort=()=>child.kill(); signal?.addEventListener('abort',abort,{once:true});
    child.stdout.on('data',b=>{stdout+=b;if(stdout.length>2_000_000)child.kill();});
    child.stderr.on('data',b=>{stderr+=b;if(stderr.length>4096)child.kill();});
    child.on('error',reject);
    child.on('close',code=>{clearTimeout(timer);signal?.removeEventListener('abort',abort);if(code!==0)return reject(Error('Adapter inference failed: '+stderr.slice(-500)));try{resolve(JSON.parse(stdout));}catch(e){reject(e);}});
  });
}

export async function evaluateDistillation({candidates,tasks,trainingSet=[],runOptions={},routerHost={},python,allowedRoots=[],verifyOutput,signal}) {
  if(!Array.isArray(allowedRoots)||!allowedRoots.length)throw Error('Trusted model roots required');
  const router=createLocalModelRouter(routerHost);
  const inventory=await router.listModels(signal);
  const executions=[];
  const evaluation=await runEvaluation({candidates,tasks,trainingSet,runOptions,verifyOutput,baselineId:candidates[0]?.id,
    runCandidate:async ({candidate,task,options})=>{
      const start=Date.now();
      if(candidate.entry){
        const result=await runLocalAdapter(candidate.entry,task.prompt,{python,allowedRoots,signal,maxNewTokens:options.maxNewTokens??128});
        executions.push({candidate:candidate.id,task:task.id,transport:'local-peft',status:'SUCCEEDED'});
        return {output:result.output,measurements:{elapsedMs:Date.now()-start},modelIdentity:{candidateId:candidate.id,base: candidate.entry.basePath,adapter:candidate.entry.adapterPath,verification:'byte-hashes'}};
      }
      const observed=inventory.models.find(m=>m.backend===candidate.backend&&m.id===candidate.model&&!m.remote);
      if(!observed)throw Error('Local runtime model not in inventory');
      if(candidate.expectedDigest && observed.digest!==candidate.expectedDigest)throw Error('Model digest mismatch');
      const result=await router.runModel({backend:candidate.backend,model:candidate.model,messages:[{role:'user',content:task.prompt}],options},signal);
      executions.push({candidate:candidate.id,task:task.id,transport:candidate.backend,status:result.status,identity:result.modelIdentity});
      return {output:result.message,measurements:result.measurements,modelIdentity:result.modelIdentity,
        error:result.status==='SUCCEEDED'&&!result.truncated?null:(result.error??'Incomplete inference')};
    }});
  const axes=[...new Set(tasks.map(x=>x.axis))];
  const byAxis=Object.fromEntries(axes.map(axis=>[axis,Object.fromEntries(evaluation.results.map(result=>{
    const rows=result.tasks.filter(x=>tasks.find(t=>t.id===x.taskId)?.axis===axis);
    const scores=rows.map(x=>x.objective??x.subjective?.score).filter(Number.isFinite);
    return [result.id,{scored:scores.length,total:rows.length,mean:scores.length?scores.reduce((a,b)=>a+b,0)/scores.length:null,errors:rows.filter(x=>x.error).length}];
  }))]));
  return {evaluation,byAxis,executions,conditions:{runOptions,mode:'identical-request',runtimeConditions:'MUST_REVIEW',runtimeMemoryBytes:null,runtimeVramBytes:null},
    capability:'NOT_ACCEPTED',unresolved:['Model quality requires unused independent evaluation and human review','Runtime HTTP identity alone does not authenticate weights']};
}
