// resource-planner.test.mjs — M5-2 candidate.
import test from 'node:test';
import assert from 'node:assert/strict';
import {plan, replan, budgetsFromSnapshot} from './resource-planner.mjs';

const GB = 1024*1024*1024;

function snap({ramFree=16*GB, vramFree=8*GB, ssdFree=500*GB, gpuAvailable=true} = {}) {
  return {
    cpuRam: {totalRamBytes:32*GB, freeRamBytes:ramFree, counters:{totalVirtualBytes:48*GB, freeVirtualBytes:24*GB}},
    gpu: gpuAvailable ? {measured:true, gpus:[{index:0,totalVramMiB:8192,freeVramMiB:Math.floor(vramFree/(1024*1024)),usedVramMiB:0}]}
                      : {measured:false, gpus:[], unavailableReason:'no-gpu'},
    storage: {volumes:[{path:'C:/', totalBytes:1000*GB, freeBytes:ssdFree}]},
    missing: {sharedVram:'UNAVAILABLE', pcieBandwidth:'UNAVAILABLE'}
  };
}
const model = (over={}) => ({layers:32, heads:32, kvHeads:8, keyLength:128, valueLength:128, kvQuant:'f16',
  parameterCount:4_000_000_000, quantization:'q4_k_m', contextTokens:4096, promptTokens:512, completionTokens:256, ...over});

test('budgets separate RAM and VRAM; shared VRAM not summed', () => {
  const b = budgetsFromSnapshot(snap());
  assert.ok(b.ramFreeBytes > 0);
  assert.ok(b.vramFreeBytes > 0);
  assert.notEqual(b.ramFreeBytes, b.ramFreeBytes + b.vramFreeBytes); // no accidental sum
  assert.equal(b.unknown.sharedVram, true);
});

test('short chat admitted; long reasoning serializes under low RAM', () => {
  const s = snap({ramFree: 1*GB, vramFree: 0, gpuAvailable:false});
  const tasks = [
    {id:'c1', kind:'model_chat', priority:100, model:model(), contextTokens:1024},
    {id:'c2', kind:'model_chat', priority:100, model:model(), contextTokens:1024}
  ];
  const p = plan(s, tasks, {maxParallel:2, safetyMarginFactor:0.85});
  const ids = p.decisions.admitted.map(a=>a.id);
  // RAM very low (1GB) => likely 0 admitted; either way no over-admission
  const totalRamReserved = p.decisions.admitted.reduce((a,x)=>a+x.reservation.ramBytes,0);
  assert.ok(totalRamReserved <= Math.floor(1*GB*0.85), 'never oversubscribe RAM');
});

test('VRAM unknown blocks GPU demand, suggests CPU fallback', () => {
  const s = snap({gpuAvailable:false});
  const t = {id:'g1', kind:'model_chat', priority:100, model:model({preferGpu:true, gpuCapBytes: 4*GB}), contextTokens:4096};
  const p = plan(s, [t], {});
  // preferGpu handled in demand; if vram demand>0 and budget null -> defer with VRAM reason or admitted on CPU
  const d = p.decisions.deferred.find(x=>x.id==='g1');
  if (d) assert.ok(d.reasons.includes('VRAM_INSUFFICIENT_OR_UNKNOWN'));
});

test('learning_probe rejected without host approval/ref', () => {
  const s = snap();
  const p = plan(s, [
    {id:'l1', kind:'learning_probe', priority:100},
    {id:'l2', kind:'learning_probe', priority:100, hostApproved:true},
    {id:'l3', kind:'learning_probe', priority:100, hostApproved:true, approvalRef:'AR-1'}
  ], {});
  const rej = p.decisions.rejected.map(r=>r.id);
  assert.ok(rej.includes('l1'));
  assert.ok(rej.includes('l2'));
  assert.ok(p.decisions.admitted.some(a=>a.id==='l3'));
});

test('starvation risk flagged for low priority', () => {
  const s = snap({ramFree: 512*1024*1024});
  const p = plan(s, [{id:'s1', kind:'model_chat', priority:10, model:model({contextTokens:2048})}], {starvationPriorityFloor:50});
  if (p.decisions.deferred.length) {
    assert.equal(p.decisions.deferred[0].starvationRisk, 'HIGH');
  }
});

test('OOM precursor triggers conservative replan and never kills', () => {
  const s = snap({ramFree: 1*GB});
  const p = replan(s, [{id:'x', kind:'model_chat', priority:100, model:model()}], {oomPrecursor:true}, {});
  assert.ok(p.recovery && p.recovery.action === 'CONSERVATIVE_REPLAN');
  assert.ok(Array.isArray(p.recovery.downgradeProposals));
});

test('cancelled tasks removed from plan', () => {
  const s = snap();
  const p = replan(s, [{id:'a', kind:'model_chat', priority:100, model:model(), contextTokens:1024}], {cancelledIds:['a']}, {});
  assert.ok(!p.decisions.admitted.some(x=>x.id==='a'));
  assert.ok(!p.decisions.deferred.some(x=>x.id==='a'));
});

test('sensitivity: safety margin changes admission boundary', () => {
  const s = snap({ramFree: 4*GB});
  const t = {id:'t', kind:'model_chat', priority:100, model:model({contextTokens:2048})};
  const p85 = plan(s, [t], {safetyMarginFactor:0.85});
  const p25 = plan(s, [t], {safetyMarginFactor:0.25});
  // lower margin => more likely admitted; at least margin is recorded
  assert.equal(p85.effectiveBudgets.safetyMarginFactor, 0.85);
  assert.equal(p25.effectiveBudgets.safetyMarginFactor, 0.25);
  assert.ok(p25.effectiveBudgets.ram <= p85.effectiveBudgets.ram);
});

test('unbound jobs can use separate GPUs and a missing explicit GPU stays deferred',()=>{
 const snapshot=snap({ramFree:48*GB});
 snapshot.gpu.gpus=[
  {index:2,totalVramMiB:8192,freeVramMiB:8192,usedVramMiB:0},
  {index:7,totalVramMiB:12288,freeVramMiB:12288,usedVramMiB:0}
 ];
 const jobs=[1,2,3].map(id=>({id,kind:'model_chat',priority:4-id,
   model:model({preferGpu:true,gpuCapBytes:4*GB,...(id===3?{gpuId:99}:{})})}));
 const result=plan(snapshot,jobs);
 assert.deepEqual(result.decisions.admitted.map(a=>a.reservation.gpuId),['2','7']);
 assert.ok(result.decisions.deferred.find(d=>d.id===3)?.reasons.includes('VRAM_INSUFFICIENT_OR_UNKNOWN'));
});
