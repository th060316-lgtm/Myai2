import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {probeModels} from './resource-probe.mjs';
import {admitAndRun} from './resource-host.mjs';
const GiB=1024**3;
const snapshot={cpuRam:{totalRamBytes:32*GiB,freeRamBytes:16*GiB},gpu:{gpus:[]},storage:{volumes:[{freeBytes:100*GiB}]}};
test('external endpoint rejected before fetch',async()=>{
 const original=globalThis.fetch;let calls=0;
 globalThis.fetch=async()=>{calls++;throw Error('fixture')};
 try {const r=await probeModels('https://example.invalid');assert.equal(r.unavailableReason,'non-loopback-endpoint-rejected');assert.equal(calls,0);}finally{globalThis.fetch=original;}
});
test('host denial prevents runner and releases lease; subsequent job runs',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-resource-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 let runs=0;const task={id:'fixture',kind:'chat_short',priority:100};const runner=async()=>{runs++;return {fixture:true}};
 let r=await admitAndRun({snapshot,task,runner,host:{leaseDir:root,authorize:async()=>({allowed:false})}});
 assert.equal(r.status,'HOST_DENIED');assert.equal(runs,0);assert.deepEqual(fs.readdirSync(root),[]);
 r=await admitAndRun({snapshot,task,runner,host:{leaseDir:root,authorize:async()=>({allowed:true})}});
 assert.equal(r.status,'RUN_COMPLETED');assert.equal(r.evidence.admissionBasedOn,'ESTIMATE');assert.equal(runs,1);
 assert.deepEqual(JSON.parse(fs.readFileSync(path.join(root,'reservations.json'),'utf8')),[]);
});
test('concurrent jobs share reservation and reject untrusted task ids',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-shared-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const tight={...snapshot,cpuRam:{...snapshot.cpuRam,freeRamBytes:700*1024*1024,cpuCount:2},storage:{volumes:[{path:root,freeBytes:100*GiB}]}};
 let release;const held=new Promise(resolve=>release=resolve);
 const host={leaseDir:root,authorize:async()=>({allowed:true})};
 const first=admitAndRun({snapshot:tight,task:{id:'a',kind:'chat_short'},runner:async()=>{await held;return 1},host});
 for(let i=0;i<30&&!fs.existsSync(path.join(root,'reservations.json'));i++)await new Promise(r=>setTimeout(r,10));
 const second=await admitAndRun({snapshot:tight,task:{id:'b',kind:'chat_short'},runner:async()=>2,host});
 assert.equal(second.status,'DEFERRED_OR_REJECTED');
 release();assert.equal((await first).status,'RUN_COMPLETED');
 assert.equal((await admitAndRun({snapshot:tight,task:{id:'b',kind:'chat_short'},runner:async()=>2,host})).status,'RUN_COMPLETED');
 await assert.rejects(admitAndRun({snapshot:tight,task:{id:'../outside',kind:'chat_short'},runner:async()=>2,host}),/safe job id/);
});
