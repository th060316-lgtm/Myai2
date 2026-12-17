// Host-owned cross-process reservation. Planning is not permission to execute.
import fs from 'node:fs';
import path from 'node:path';
import {randomUUID} from 'node:crypto';
import {createRequire} from 'node:module';
import {takeSnapshot} from './resource-probe.mjs';
import {plan,replan} from './resource-planner.mjs';
const require=createRequire(import.meta.url);
const {acquireProcessLease,ownerDead,processBirth}=require('../process-lease.cjs');
const pause=ms=>new Promise(resolve=>setTimeout(resolve,ms));
async function locked(dir,fn) {
  for(let i=0;i<100;i++) {
    let lease;
    try {lease=acquireProcessLease(path.join(dir,'admission.lock'));}
    catch(e) {if(e.code==='LEASE_BUSY'){await pause(25);continue;}throw e;}
    try{return await fn();}finally{lease.release();}
  }
  throw Error('ADMISSION_BUSY');
}
function read(file) {
  if(!fs.existsSync(file))return [];
  const data=JSON.parse(fs.readFileSync(file,'utf8'));
  if(!Array.isArray(data))throw Error('corrupt reservation ledger; host recovery required');
  return data.filter(x=>!ownerDead(x));
}
function write(file,records) {
  const tmp=file+'.'+randomUUID()+'.tmp';
  fs.writeFileSync(tmp,JSON.stringify(records),{flag:'wx',mode:0o600});
  try{fs.renameSync(tmp,file);}finally{fs.rmSync(tmp,{force:true});}
}
function subtract(snapshot,records) {
  const s=structuredClone(snapshot);
  const sum=k=>records.reduce((a,x)=>a+(x.reservation[k]??0),0);
  if(Number.isFinite(s.cpuRam?.freeRamBytes))s.cpuRam.freeRamBytes=Math.max(0,s.cpuRam.freeRamBytes-sum('ramBytes'));
  if(Number.isFinite(s.cpuRam?.counters?.freeVirtualBytes))s.cpuRam.counters.freeVirtualBytes=Math.max(0,s.cpuRam.counters.freeVirtualBytes-sum('ramBytes'));
  if(Number.isFinite(s.cpuRam?.cpuCount))s.cpuRam.cpuCount=Math.max(0,s.cpuRam.cpuCount-sum('cpuCores'));
  for(const g of s.gpu?.gpus??[])g.freeVramMiB=Math.max(0,g.freeVramMiB-records.filter(x=>x.reservation.gpuId===String(g.index)).reduce((a,x)=>a+x.reservation.vramBytes/1048576,0));
  for(const v of s.storage?.volumes??[])v.freeBytes=Math.max(0,v.freeBytes-records.filter(x=>x.reservation.volumePath===v.path || (!x.reservation.volumePath && s.storage.volumes.length===1)).reduce((a,x)=>a+x.reservation.ssdBytes,0));
  return s;
}
export async function admitAndRun({snapshot,task,runner,host},opts={}) {
  if(typeof task?.id!=='string'||!(/^[\w.-]{1,100}$/).test(task.id)||task.id==='.'||task.id==='..'||typeof runner!=='function'||typeof host?.authorize!=='function'||!host?.leaseDir)
    throw Error('trusted host, leaseDir, runner and safe job id required');
  const auth=await host.authorize({jobId:task.id,task});
  if(auth?.allowed!==true)return {status:'HOST_DENIED',reason:auth?.reason??'denied'};
  if(task.kind==='learning_probe'&&auth.approvalRef!==task.approvalRef)return {status:'HOST_DENIED',reason:'trusted learning approval mismatch'};
  fs.mkdirSync(host.leaseDir,{recursive:true,mode:0o700});
  if(fs.lstatSync(host.leaseDir).isSymbolicLink())throw Error('symlink leaseDir rejected');
  const file=path.join(host.leaseDir,'reservations.json'),nonce=randomUUID();
  const admission=await locked(host.leaseDir,()=>{
    const records=read(file);
    if(records.some(x=>x.id===task.id))return {status:'ALREADY_RESERVED'};
    const p=plan(subtract(snapshot,records),[task],{...opts,maxParallel:1});
    const decision=p.decisions.admitted[0];
    if(!decision)return {status:'DEFERRED_OR_REJECTED',plan:p};
    records.push({id:task.id,nonce,pid:process.pid,birth:processBirth(process.pid),reservation:decision.reservation,at:Date.now()});
    write(file,records);
    return {status:'ADMITTED',decision,plan:p};
  });
  if(admission.status!=='ADMITTED')return admission;
  const started=Date.now();
  try {
    if(host.signal?.aborted)return {status:'CANCELLED',plan:admission.plan};
    const result=await runner({task,reservation:admission.decision.reservation,profileId:admission.decision.profileId,signal:host.signal});
    return {status:'RUN_COMPLETED',result,elapsedMs:Date.now()-started,reservation:admission.decision.reservation,
      evidence:{kind:'host_measurement',admissionBasedOn:'ESTIMATE',actualElapsedMs:Date.now()-started},plan:admission.plan};
  } catch(e) {return {status:host.signal?.aborted?'CANCELLED':'RUNNER_FAILED',error:String(e?.message??e),elapsedMs:Date.now()-started,plan:admission.plan};}
  finally {await locked(host.leaseDir,()=>{write(file,read(file).filter(x=>x.nonce!==nonce));});}
}
export async function runSchedulingCycle({tasks,runner,host,opts={}}) {
  const first=await takeSnapshot({scope:host.scope});
  const firstPlan=plan(first,tasks,opts);
  const outcomes=await Promise.all(firstPlan.decisions.admitted.map(async a=>{
    const task=tasks.find(t=>t.id===a.id);
    return admitAndRun({snapshot:await takeSnapshot({scope:host.scope}),task,runner,host},opts);
  }));
  const secondSnapshot=await takeSnapshot({scope:host.scope});
  const finished=new Set(outcomes.filter(o=>o.status==='RUN_COMPLETED').map(o=>o.plan?.decisions.admitted[0]?.id));
  return {firstPlan,outcomes,secondSnapshot,replanned:replan(secondSnapshot,tasks.filter(t=>!finished.has(t.id)),{cancelledIds:opts.cancelledIds,oomPrecursor:opts.oomPrecursor},opts)};
}
