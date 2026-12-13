'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const fs=require('node:fs');const path=require('node:path');const os=require('node:os');const {spawn}=require('node:child_process');const {once}=require('node:events');
const {acquireProcessLease,processBirth,ownerDead}=require('./process-lease.cjs');
const delay=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn){for(let i=0;i<200;i++){if(fn())return;await delay(10);}throw Error('child checkpoint timeout');}
function root(t){const r=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-lease-'));t.after(()=>fs.rmSync(r,{recursive:true,force:true}));return r;}
test('complete atomic claim, live owner exclusion and idempotent owner release',t=>{const r=root(t),f=path.join(r,'scope.lock');const a=acquireProcessLease(f);const body=JSON.parse(fs.readFileSync(f));assert.equal(body.pid,process.pid);assert.equal(body.birth,processBirth(process.pid));assert.throws(()=>acquireProcessLease(f),e=>e.code==='LEASE_BUSY');a.release();a.release();assert.equal(fs.existsSync(f),false);});
test('legacy empty/corrupt lease is explicit recovery, never guessed dead by age',t=>{const r=root(t),f=path.join(r,'scope.lock');fs.writeFileSync(f,'');fs.utimesSync(f,new Date(0),new Date(0));assert.throws(()=>acquireProcessLease(f),e=>e.code==='LEASE_RECOVERY_REQUIRED');assert.equal(fs.readFileSync(f,'utf8'),'');});
test('process birth detects reused PID without age-stealing a live owner',()=>{const birth=processBirth(process.pid);assert.equal(ownerDead({pid:process.pid,birth}),false);if(birth)assert.equal(ownerDead({pid:process.pid,birth:'previous-incarnation'}),true);});
test('real killed owner and twelve competing processes have exactly one successor',async t=>{
 const r=root(t),f=path.join(r,'scope.lock'),mod=path.join(__dirname,'process-lease.cjs');const children=[];t.after(()=>{for(const p of children)if(p.exitCode===null)p.kill('SIGKILL');});
 const dead=spawn(process.execPath,['-e',`const fs=require('node:fs');require(${JSON.stringify(mod)}).acquireProcessLease(${JSON.stringify(f)});fs.writeFileSync(${JSON.stringify(path.join(r,'ready'))},'yes');setInterval(()=>{},1000);`]);children.push(dead);await until(()=>fs.existsSync(path.join(r,'ready')));const ended=once(dead,'exit');dead.kill('SIGKILL');await ended;const stale=fs.readFileSync(f,'utf8');
 for(let i=0;i<12;i++){
  const report=path.join(r,'result-'+i),stop=path.join(r,'stop');const p=spawn(process.execPath,['-e',`const fs=require('node:fs');let lease;try{lease=require(${JSON.stringify(mod)}).acquireProcessLease(${JSON.stringify(f)});fs.writeFileSync(${JSON.stringify(report)},'ACQUIRED');const timer=setInterval(()=>{if(fs.existsSync(${JSON.stringify(stop)})){clearInterval(timer);lease.release();}},10);}catch(e){fs.writeFileSync(${JSON.stringify(report)},e.code);}`]);children.push(p);
 }
 await until(()=>Array.from({length:12},(_,i)=>fs.existsSync(path.join(r,'result-'+i))).every(Boolean));const reports=Array.from({length:12},(_,i)=>fs.readFileSync(path.join(r,'result-'+i),'utf8'));
 assert.equal(reports.filter(x=>x==='ACQUIRED').length,1);assert.equal(reports.filter(x=>x==='LEASE_BUSY').length,11);assert.equal(fs.readFileSync(f,'utf8'),stale,'recovery never unlinks stale generation');
 fs.writeFileSync(path.join(r,'stop'),'yes');await Promise.all(children.slice(1).map(p=>p.exitCode!==null?Promise.resolve():once(p,'exit')));const next=acquireProcessLease(f);next.release();
});
