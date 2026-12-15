// demand-model.mjs — M5-2 candidate. Pure functions; every formula documented.
// GQA/MQA/MHA KV, weight quantization, CPU/GPU split, workspace, IO/time demand.
// Values are ESTIMATES from parameters; observation/measurement must come from probe or runtime accounting.

// KV cache bytes per token:
//  MHA: 2 * layers * heads * head_dim * bytes_per_element          (K and V)
//  MQA: 2 * layers * 1 * head_dim * bytes_per_element
//  GQA: 2 * layers * kv_heads * head_dim * bytes_per_element
// where head_dim = embedding_length / heads (when not directly given), and bytes_per_element
// depends on KV quantization: f16=2, q8_0≈1.0625, q4_0≈0.5625 (block overhead included, approximate).
export const KV_QUANT_BYTES = {
  f16: 2.0, f32: 4.0, bf16: 2.0,
  q8_0: 1.0625, q5_0: 0.6875, q4_0: 0.5625, q4_1: 0.625
};

export function kvBytesPerToken({layers, heads, kvHeads, keyLength, valueLength, kvQuant='f16'}) {
  if (!Number.isFinite(layers) || layers <= 0) return {error:'layers required'};
  if (!Number.isFinite(heads) || heads <= 0) return {error:'heads required'};
  const kL = Number.isFinite(keyLength) && keyLength>0 ? keyLength : null;
  const vL = Number.isFinite(valueLength) && valueLength>0 ? valueLength : (kL ?? null);
  if (kL==null || vL==null) return {error:'key/value length required'};
  const kv = Number.isFinite(kvHeads) && kvHeads>0 ? kvHeads : heads; // MHA default
  const bpe = KV_QUANT_BYTES[kvQuant] ?? null;
  if (bpe==null) return {error:'unknown kvQuant '+kvQuant};
  // K cache and V cache separately; some runtimes store K/V as f16 by default.
  const kBytes = layers * kv * kL * bpe;
  const vBytes = layers * kv * vL * bpe;
  return {bytesPerToken: kBytes+vBytes, kBytesPerToken:kBytes, vBytesPerToken:vBytes, kvHeadsUsed:kv, modelType: kv===heads?'MHA':(kv===1?'MQA':'GQA'), basis:'formula'};
}

// Weight memory estimate from parameter count + quantization (approx bytes/param incl. block overhead)
export const WEIGHT_QUANT_BPE = {
  f16: 2.0, bf16: 2.0, q8_0: 1.0625, q6_k: 0.82, q5_k_m: 0.70, q5_0: 0.6875,
  q4_k_m: 0.58, q4_1: 0.625, q4_0: 0.5625, q3_k_m: 0.48, q2_k: 0.30
};
export function weightBytes({parameterCount, quantization}) {
  const bpe = WEIGHT_QUANT_BPE[quantization] ?? null;
  if (bpe==null) return {error:'unknown quantization '+quantization};
  if (!Number.isFinite(parameterCount) || parameterCount <= 0) return {error:'parameterCount required'};
  return {bytes: parameterCount * bpe, bpe, quantization, basis:'approx-bytes-per-param'};
}

// Workspace/activation heuristic (explicitly an assumption; sensitivity REQUIRED)
export function workspaceBytes({parameterCount, quantization, contextTokens=4096}) {
  // Heuristic: ~0.5-1.5 * activation; we expose the coefficient so sensitivity can vary it.
  const coef = 0.75; // ASSUMPTION
  const base = (parameterCount ?? 0) * 0.000_002; // ~2 MB per 1B params * coef-scaled
  return {bytes: Math.max(0, base*coef + contextTokens*256), coefAssumed:coef, basis:'heuristic-ASSUMPTION', sensitivity:'scale coef 0.25..2.5'};
}

// CPU/GPU split: how much weight fits on GPU given budget (bytes). Remaining on CPU/RAM.
export function splitWeights({weightBytes, gpuBudgetBytes, alignBytes=1<<20}) {
  const gpu = Math.max(0, Math.min(weightBytes, Math.floor(gpuBudgetBytes/alignBytes)*alignBytes));
  return {gpuWeightBytes:gpu, cpuWeightBytes: Math.max(0, weightBytes - gpu), splitFraction: gpu/weightBytes, alignment:alignBytes};
}

// Time model: rough decomposition with EXPLICIT ASSUMPTIONS. Real numbers must be replaced by runtime accounting.
export function timeEstimate({promptTokens, completionTokens, bytesPerTokenKV, weightsOnGpuFraction, ramBandwidthGBs, vramBandwidthGBs, prefillRateTokPerSec, decodeRateTokPerSec, loadBytes=0, ssdBandwidthMBs=null}) {
  const assumptions = {
    prefillRateTokPerSec: prefillRateTokPerSec ?? 200,      // ASSUMPTION
    decodeRateTokPerSec: decodeRateTokPerSec ?? 25,         // ASSUMPTION
    ramBandwidthGBs: ramBandwidthGBs ?? 50,                 // ASSUMPTION
    vramBandwidthGBs: vramBandwidthGBs ?? 300,              // ASSUMPTION
    ssdBandwidthMBs: ssdBandwidthMBs ?? 500                 // ASSUMPTION
  };
  const kvTotal = bytesPerTokenKV * (promptTokens + completionTokens);
  const prefillMs = (promptTokens / assumptions.prefillRateTokPerSec) * 1000;
  const decodeMs  = (completionTokens / assumptions.decodeRateTokPerSec) * 1000;
  const loadMs = loadBytes>0 ? (loadBytes/ (1024*1024)) / assumptions.ssdBandwidthMBs * 1000 : 0;
  // fraction of decode that is limited by RAM (CPU weights) vs VRAM — simplified indicator
  const ramBound = 1 - weightsOnGpuFraction;
  const decodedMixedMs = decodeMs * (ramBound* (assumptions.vramBandwidthGBs / assumptions.ramBandwidthGBs) + weightsOnGpuFraction);
  return {
    kvTotalBytes: kvTotal, prefillMs, decodeMs, loadMs,
    totalMsEstimate: prefillMs + decodedMixedMs + loadMs,
    assumptions, basis:'ESTIMATE(assumptions) — must be replaced by runtime measurements',
    sensitivity: {
      'prefillRateTokPerSec': [100, 400],
      'decodeRateTokPerSec': [10, 60],
      'ramBandwidthGBs': [20, 100]
    }
  };
}

// IO demand for media/build/learning jobs (explicitly declared as ASSUMPTION profiles)
export const JOB_DEMAND_PROFILES = {
  chat_short:     {ramMB: 512,  vramMB: 0,   ssdMB: 8,   cpuCores: 1, durationSec: [1, 15],  qualityGate: 'answer-quality'},
  long_reasoning: {ramMB: 2048, vramMB: 0,   ssdMB: 64,  cpuCores: 2, durationSec: [10, 300],qualityGate: 'context+accuracy'},
  media_render:   {ramMB: 4096, vramMB: 4096,ssdMB: 2048,cpuCores: 4, durationSec: [30, 1800],qualityGate: 'output-integrity'},
  build_code:     {ramMB: 2048, vramMB: 0,   ssdMB: 1024,cpuCores: 4, durationSec: [20, 600], qualityGate: 'artifact-verified'},
  learning_probe: {ramMB: 4096, vramMB: 2048,ssdMB: 4096,cpuCores: 4, durationSec: [120, 7200],qualityGate:'host-approved-only'},
  audio_gen:      {ramMB: 2048, vramMB: 2048,ssdMB: 512, cpuCores: 2, durationSec: [5, 120],  qualityGate:'output-integrity'}
};
export function jobDemand(kind, overrides={}) {
  const p = JOB_DEMAND_PROFILES[kind];
  if (!p) return {error:'unknown job kind '+kind};
  return {kind, ...p, ...overrides, basis:'ASSUMPTION profile — replace with measured demand from #30/#34', requiresHostApproval: kind==='learning_probe'};
}
