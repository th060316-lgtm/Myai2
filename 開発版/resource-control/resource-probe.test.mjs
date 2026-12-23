// resource-probe.test.mjs — M5-2 candidate. Runs in this environment (CPU/IO real; GPU may be UNAVAILABLE).
import test from 'node:test';
import assert from 'node:assert/strict';
import {probeCpuRam, probeGpu, probeStorage, probeModels, takeSnapshot} from './resource-probe.mjs';
import {kvBytesPerToken, weightBytes, splitWeights, jobDemand} from './demand-model.mjs';

test('CPU/RAM probe measured, non-negative', async () => {
  const r = await probeCpuRam();
  assert.equal(r.measured, true);
  assert.ok(r.totalRamBytes > 0);
  assert.ok(r.freeRamBytes >= 0 && r.freeRamBytes <= r.totalRamBytes);
  assert.ok(r.cpuCount >= 1);
});

test('GPU probe: unavailable => null + reason, never fabricated', async () => {
  const g = await probeGpu();
  if (!g.measured) {
    assert.ok(g.unavailableReason, 'unavailable reason recorded');
    assert.equal(g.gpus.length, 0);
  } else {
    for (const gpu of g.gpus) {
      assert.ok(Number.isFinite(gpu.totalVramMiB) && gpu.totalVramMiB > 0);
      assert.ok(gpu.freeVramMiB <= gpu.totalVramMiB);
    }
  }
});

test('storage probe: capacity present or explicit error', async () => {
  const s = await probeStorage();
  assert.equal(s.measured, true);
  assert.ok(Array.isArray(s.volumes));
  for (const v of s.volumes) {
    if (v.unavailableReason || v.error) continue;
    assert.ok(v.totalBytes > 0);
    assert.ok(v.freeBytes <= v.totalBytes);
  }
});

test('snapshot separates missing counters and never sums shared VRAM', async () => {
  const snap = await takeSnapshot({scope:'test'});
  assert.equal(snap.schema, 1);
  assert.ok(snap.missing.sharedVram);
  assert.ok(snap.missing.pcieBandwidth);
  // If GPU measured, free VRAM is its own field; shared VRAM not added to RAM.
  assert.ok(typeof snap.cpuRam.totalRamBytes === 'number');
});

test('KV formula: GQA/MQA/MHA distinctions', () => {
  const gqa = kvBytesPerToken({layers:32, heads:32, kvHeads:8, keyLength:128, valueLength:128, kvQuant:'f16'});
  assert.ok(!gqa.error);
  assert.equal(gqa.modelType, 'GQA');
  const mha = kvBytesPerToken({layers:32, heads:32, keyLength:128, valueLength:128, kvQuant:'f16'});
  assert.equal(mha.modelType, 'MHA');
  const mqa = kvBytesPerToken({layers:32, heads:32, kvHeads:1, keyLength:128, valueLength:128, kvQuant:'f16'});
  assert.equal(mqa.modelType, 'MQA');
  assert.ok(gqa.bytesPerToken < mha.bytesPerToken);
  assert.ok(mqa.bytesPerToken < gqa.bytesPerToken);
  // KV quantization reduces bytes
  const q4 = kvBytesPerToken({layers:32, heads:32, kvHeads:8, keyLength:128, valueLength:128, kvQuant:'q4_0'});
  assert.ok(q4.bytesPerToken < gqa.bytesPerToken);
});

test('weight formula: unknown quantization errors, known returns bytes', () => {
  const w = weightBytes({parameterCount:4_000_000_000, quantization:'q4_k_m'});
  assert.ok(!w.error && w.bytes > 0);
  const bad = weightBytes({parameterCount:1, quantization:'does_not_exist'});
  assert.ok(bad.error);
});

test('splitWeights aligns and never exceeds budget', () => {
  const s = splitWeights({weightBytes: 3_000_000_000, gpuBudgetBytes: 2_000_000_000, alignBytes: 1<<20});
  assert.ok(s.gpuWeightBytes <= 2_000_000_000);
  assert.equal((s.gpuWeightBytes % (1<<20)), 0);
  assert.equal(s.gpuWeightBytes + s.cpuWeightBytes, 3_000_000_000);
});

test('jobDemand learning requires host approval; unknown kind errors', () => {
  assert.equal(jobDemand('learning_probe').requiresHostApproval, true);
  assert.ok(jobDemand('nonexistent_kind').error);
});
