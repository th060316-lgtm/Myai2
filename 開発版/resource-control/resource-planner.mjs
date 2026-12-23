// resource-planner.mjs — M5-2 candidate. PURE planning; no side effects.
// Host-owned authority: priority comes from host; learning requires approval; no forced kill.
import {kvBytesPerToken, weightBytes, workspaceBytes, splitWeights, timeEstimate, jobDemand} from './demand-model.mjs';
import {gpuMemoryEstimate} from './resource-contract.mjs';

export const SCHEMA = 'myai2.m5-2.plan.v1';

function safeInt(v){return Number.isFinite(v)&&v>=0?v:null;}

// Normalize snapshot into separate budgets. Unknown values are null and NEVER treated as 0 or summed.
export function budgetsFromSnapshot(snap) {
  const ramTotal = safeInt(snap?.cpuRam?.totalRamBytes);
  const ramFree  = safeInt(snap?.cpuRam?.freeRamBytes);
  const commitTotal = safeInt(snap?.cpuRam?.counters?.totalVirtualBytes);
  const gpu = Array.isArray(snap?.gpu?.gpus) ? snap.gpu.gpus.filter(g=>safeInt(g.freeVramMiB)!=null) : [];
  const vramFree = gpu.length ? gpu.reduce((a,g)=>a+ (g.freeVramMiB??0)*1024*1024, 0) : null;
  const vramTotal = gpu.length ? gpu.reduce((a,g)=>a+ (g.totalVramMiB??0)*1024*1024, 0) : null;
  const volumes = (snap?.storage?.volumes??[]).filter(v=>safeInt(v.freeBytes)!=null);
  const ssdFree = volumes.length === 1 ? volumes[0].freeBytes : null;
  return {
    ramFreeBytes: ramFree, ramTotalBytes: ramTotal,
    commitFreeBytes: (commitTotal!=null && safeInt(snap?.cpuRam?.counters?.freeVirtualBytes)!=null)
      ? safeInt(snap.cpuRam.counters.freeVirtualBytes) : null,
    vramFreeBytes: vramFree, vramTotalBytes: vramTotal,
    ssdFreeBytes: ssdFree,
    gpuAvailable: gpu.length>0, gpuFreeById:Object.fromEntries(gpu.map(g=>[String(g.index),g.freeVramMiB*1048576])),
    storageFreeByPath:Object.fromEntries(volumes.map(v=>[String(v.path),v.freeBytes])),
    unknown: {sharedVram:true, pcie:true} // never added
  };
}

// A task request: {id, kind, priority(host-owned), qualityGate, profileId?, model?{...}, hostApproved?:bool}
export function demandForTask(task, observed) {
  if (task.kind === 'model_chat') {
    const m = task.model;
    if (!m || !Number.isFinite(m.layers) || !Number.isFinite(m.heads)) return {error:'model geometry required'};
    const kv = kvBytesPerToken({layers:m.layers, heads:m.heads, kvHeads:m.kvHeads, keyLength:m.keyLength, valueLength:m.valueLength, kvQuant:m.kvQuant??'f16'});
    if (kv.error) return {error:kv.error};
    const w = weightBytes({parameterCount:m.parameterCount, quantization:m.quantization});
    if (w.error) return {error:w.error};
    const contextTokens = Number(task.contextTokens ?? m.contextTokens ?? 4096);
    if(!Number.isSafeInteger(contextTokens)||contextTokens<1||!Number.isSafeInteger(task.completionTokens??256)||!Number.isSafeInteger(task.promptTokens??512))return {error:'invalid token demand'};
    if(m.architecture==='hybrid'||m.architecture==='ssm')return {error:'hybrid/SSM KV geometry not modeled'};
    const kvTotal = kv.bytesPerToken * contextTokens;
    const ws = workspaceBytes({parameterCount:m.parameterCount, quantization:m.quantization, contextTokens});
    let gpuReserve=0;
    if(m.preferGpu) {
      try {gpuReserve=gpuMemoryEstimate({weightBytes:w.bytes,kvBytes:kvTotal,workspaceBytes:ws.bytes,weightCapBytes:m.gpuCapBytes});}
      catch(e){return {error:e.message};}
    }
    const loadBytes = m.loadFromSsd ? w.bytes : 0;
    const time = timeEstimate({promptTokens:task.promptTokens??512, completionTokens:task.completionTokens??256, bytesPerTokenKV:kv.bytesPerToken, weightsOnGpuFraction:0, loadBytes});
    return {
      ramBytes: w.bytes + ws.bytes + kvTotal, // KV is needed during execution even if released afterwards
      vramBytes: gpuReserve,
      ssdBytes: m.writeNewModel === true ? w.bytes : 0,
      gpuId:m.preferGpu&&m.gpuId!=null ? String(m.gpuId) : null,
      volumePath:m.outputVolume??null,
      cpuCores:Math.max(1,task.cpuCores??1),
      timeEstimateMs: time.totalMsEstimate, timeBasis: time.basis,
      kvBytesPerToken: kv.bytesPerToken, modelType: kv.modelType, weightBytes: w.bytes, workspaceBytes: ws.bytes,
      requiresHostApproval: false, qualityGate: task.qualityGate ?? 'answer-quality'
    };
  }
  const prof = jobDemand(task.kind, task.profileOverrides ?? {});
  if (prof.error) return prof;
  for(const key of ['ramMB','vramMB','ssdMB','cpuCores'])if(!Number.isFinite(prof[key])||prof[key]<0)return {error:'invalid '+key};
  return {
    ramBytes: prof.ramMB*1024*1024, vramBytes: prof.vramMB*1024*1024, ssdBytes: prof.ssdMB*1024*1024,
    timeEstimateMs: (prof.durationSec[0]+prof.durationSec[1])*500, timeBasis:'ASSUMPTION profile midpoint',
    requiresHostApproval: prof.requiresHostApproval===true, qualityGate: prof.qualityGate, basis: prof.basis,
    cpuCores:prof.cpuCores, gpuId:task.gpuId == null ? null : String(task.gpuId), volumePath:task.outputVolume??null
  };
}

// PURE planner. Never executes. Decisions only.
export function plan(snapshot, tasks, opts = {}) {
  const budgets = budgetsFromSnapshot(snapshot);
  const obs = snapshot?.observedProfiles ?? {};
  const priorityOf = t => (Number.isFinite(t.priority) ? t.priority : 100); // higher priority = earlier
  const sorted = [...tasks].sort((a,b)=> priorityOf(b) - priorityOf(a));

  const admitted = [];
  const deferred = [];
  const rejected = [];

  // Separate budgets per resource; do NOT sum RAM+VRAM; shared VRAM stays unknown.
  let remRam = budgets.ramFreeBytes;
  let remVram = budgets.gpuAvailable ? budgets.vramFreeBytes : null;
  let remSsd = budgets.ssdFreeBytes;

  const safetyMargin = opts.safetyMarginFactor ?? 0.85; // ASSUMPTION: keep headroom
  const effRam = remRam!=null ? Math.floor(remRam * safetyMargin) : null;
  const effVram = remVram!=null ? Math.floor(remVram * safetyMargin) : null;
  const effSsd = remSsd!=null ? Math.floor(remSsd * safetyMargin) : null;
  let usedRam=0, usedVram=0, usedSsd=0, usedCpu=0;
  const usedGpu={}, usedVolume={};
  if(!Number.isFinite(safetyMargin)||safetyMargin<=0||safetyMargin>1)throw Error('invalid safety margin');
  const inFlight = [];

  for (const t of sorted) {
    if (t.kind === 'learning_probe' && t.hostApproved !== true) {
      rejected.push({id:t.id, reason:'LEARNING_REQUIRES_HOST_APPROVAL'});
      continue;
    }
    if (t.kind === 'learning_probe' && t.hostApproved === true && !t.approvalRef) {
      rejected.push({id:t.id, reason:'APPROVAL_REF_REQUIRED'});
      continue;
    }
    const d = demandForTask(t, obs);
    if (d.error) { rejected.push({id:t.id, reason:'DEMAND_MODEL_ERROR: '+d.error}); continue; }
    if(![d.ramBytes,d.vramBytes,d.ssdBytes,d.cpuCores].every(x=>Number.isFinite(x)&&x>=0)) {rejected.push({id:t.id,reason:'NONFINITE_DEMAND'});continue;}

    const stale = t.observedAt && (Date.now() - t.observedAt > (opts.staleAfterMs ?? 5*60*1000));
    // Over/under-estimation caution: apply conservative uncertainty to demand
    const conservative = t.conservative !== false;
    const demandRam = conservative ? Math.ceil(d.ramBytes * 1.15) : d.ramBytes;
    const demandVram = conservative ? Math.ceil(d.vramBytes * 1.15) : d.vramBytes;
    const demandSsd  = conservative ? Math.ceil(d.ssdBytes * 1.15) : d.ssdBytes;

    // Check budgets. Unknown budget (null) blocks only if demand > 0 in that resource.
    const availableGpu=Object.entries(budgets.gpuFreeById)
      .map(([id,free])=>({id,remaining:Math.floor(free*safetyMargin)-(usedGpu[id]??0)}))
      .filter(gpu=>gpu.remaining>=demandVram&& !inFlight.some(j=>j.heavy&&j.gpuId===gpu.id))
      .sort((a,b)=>a.remaining-b.remaining||a.id.localeCompare(b.id));
    const selectedGpu=d.gpuId??(demandVram>0?availableGpu[0]?.id??null:null);
    const gpuBudget=selectedGpu!=null?budgets.gpuFreeById[selectedGpu]:null;
    const volumeBudget=d.volumePath!=null?budgets.storageFreeByPath[d.volumePath]:budgets.ssdFreeBytes;
    const vramOk = demandVram===0 || (gpuBudget!=null && ((usedGpu[selectedGpu]??0)+demandVram)<=Math.floor(gpuBudget*safetyMargin));
    const ramOk  = (effRam!=null && (usedRam+demandRam)<=effRam);
    const ssdOk  = demandSsd===0 || (volumeBudget!=null && ((usedVolume[d.volumePath??'single']??0)+demandSsd)<=Math.floor(volumeBudget*safetyMargin));
    const cpuOk = usedCpu+d.cpuCores <= (snapshot?.cpuRam?.cpuCount??Infinity);
    const commitOk = budgets.commitFreeBytes==null || usedRam+demandRam<=Math.floor(budgets.commitFreeBytes*safetyMargin);

    // Concurrency: max parallel jobs (host-set) and per-kind conflict
    const maxParallel = opts.maxParallel ?? 3;
    const heavy = t.kind==='model_chat'||t.kind==='media_render';
    const sameResourceHeavy = heavy&&inFlight.some(j=>j.heavy&&j.gpuId===selectedGpu);
    const parallelOk = inFlight.length < maxParallel && !sameResourceHeavy;

    if (ramOk && vramOk && ssdOk && parallelOk && cpuOk && commitOk) {
      admitted.push({
        id: t.id, kind: t.kind, decision:'RUN',
        reservation: {ramBytes: demandRam, vramBytes: demandVram, ssdBytes: demandSsd,cpuCores:d.cpuCores,gpuId:selectedGpu,volumePath:d.volumePath},
        estimatedMs: d.timeEstimateMs, estimateBasis: d.timeBasis,
        qualityGate: d.qualityGate, profileId: t.profileId ?? null,
        reason: stale ? 'RUN(stale-observation: conservative, retest after launch)' : 'RUN',
        requiresHostApproval: d.requiresHostApproval, approvalRef: t.approvalRef ?? null,
        modelType: d.modelType ?? null, kvBytesPerToken: d.kvBytesPerToken ?? null
      });
      usedRam += demandRam; usedVram += demandVram; usedSsd += demandSsd; inFlight.push({heavy,gpuId:selectedGpu});
      usedCpu+=d.cpuCores; if(selectedGpu!=null)usedGpu[selectedGpu]=(usedGpu[selectedGpu]??0)+demandVram;
      usedVolume[d.volumePath??'single']=(usedVolume[d.volumePath??'single']??0)+demandSsd;
    } else {
      const reasons = [];
      if (!ramOk) reasons.push('RAM_INSUFFICIENT');
      if (!vramOk) reasons.push('VRAM_INSUFFICIENT_OR_UNKNOWN');
      if (!ssdOk) reasons.push('SSD_INSUFFICIENT');
      if (!parallelOk) reasons.push('PARALLEL_CAP_OR_CONFLICT');
      if (!cpuOk) reasons.push('CPU_INSUFFICIENT');
      if (!commitOk) reasons.push('COMMIT_INSUFFICIENT');
      deferred.push({
        id: t.id, kind: t.kind, decision:'DEFER', reasons,
        demand: {ramBytes:demandRam, vramBytes:demandVram, ssdBytes:demandSsd},
        suggestion: suggestReplan(t, budgets, reasons, opts),
        starvationRisk: t.priority != null && t.priority < (opts.starvationPriorityFloor ?? 50) ? 'HIGH' : 'NORMAL'
      });
    }
  }

  return {
    schema: SCHEMA, at: new Date().toISOString(),
    budgets, effectiveBudgets: {ram: effRam, vram: effVram, ssd: effSsd, safetyMarginFactor: safetyMargin},
    assumed: {safetyMarginFactor: safetyMargin, maxParallel: opts.maxParallel ?? 3, conservativeUncertainty: 1.15},
    decisions: {admitted, deferred, rejected},
    notes: [
      'VRAM and RAM are SEPARATE budgets. Shared/committed VRAM is UNAVAILABLE and never summed with RAM.',
      'All time/memory figures are ESTIMATES (assumption-based) unless replaced by runtime accounting.',
      'Learning jobs are rejected unless hostApproved===true with approvalRef.'
    ]
  };
}

function suggestReplan(t, budgets, reasons, opts) {
  const s = [];
  if (reasons.includes('RAM_INSUFFICIENT')) s.push('Use lower quantization or smaller context; or defer lower-priority jobs; or await free RAM (replan).');
  if (reasons.includes('VRAM_INSUFFICIENT_OR_UNKNOWN')) s.push('Set preferGpu=false to run on CPU/RAM, or reduce context/KV; if GPU unavailable, do not invent VRAM.');
  if (reasons.includes('SSD_INSUFFICIENT')) s.push('Free SSD or skip SSD-offload path; do not treat SSD as VRAM.');
  if (reasons.includes('PARALLEL_CAP_OR_CONFLICT')) s.push('Sequence jobs or increase host maxParallel only within measured headroom.');
  return s;
}

// Replan trigger: after an OOM-precursor, resource change, or job completion.
export function replan(snapshot, tasks, context = {}, opts = {}) {
  const p = plan(snapshot, tasks, opts);
  if (context.oomPrecursor) {
    // Conservative: downgrade proposals, do not silently shrink quality without host.
    p.recovery = {
      action:'CONSERVATIVE_REPLAN',
      downgradeProposals: [
        'reduce context tokens or KV quantization (requires host/profile approval)',
        'set preferGpu=false when VRAM unknown/low',
        'serialize remaining jobs',
        'if RAM free < minimum observed safe, pause and await host'
      ],
      basis:'OOM precursor received; no job killed by scheduler.'
    };
  }
  if (context.cancelledIds?.length) {
    const c = new Set(context.cancelledIds);
    p.decisions.admitted = p.decisions.admitted.filter(a=>!c.has(a.id));
    p.decisions.deferred = p.decisions.deferred.filter(d=>!c.has(d.id));
    p.recovery = {...(p.recovery??{}), cancelled: [...c], note:'Cancelled tasks removed from plan; lease release handled by host.'};
  }
  return p;
}
