import assert from "node:assert/strict";import {compareModels} from "./fusion-core.mjs";const f={"architecture":"example","configHash":"a","tokenizerHash":"b","templateHash":"c","tensors":{"x":{"shape":[2],"dtype":"F32"}},"licenseRef":"local","licenseReviewed":true};assert.ok(compareModels(f,f).compatibleCandidate);assert.ok(!compareModels(f,{...f,tokenizerHash:"z"}).compatibleCandidate);assert.ok(!compareModels(f,{...f,licenseReviewed:false}).compatibleCandidate);console.log("3 fusion compatibility checks PASS");

// ---------------------------------------------------------------------------
// MiniMax M1 additions. The three original checks above are untouched.
// ---------------------------------------------------------------------------
import {
  mergeTensorSets, decodeSafetensors, encodeSafetensors, tensorSetHash,
  tensorContract, applyAdapter, quantizeTensor, quantizationError,
  compareCandidates
} from "./fusion-core.mjs";
import {
  mergeCheckpoints, writeMergedCheckpoint, mergeAdapterCheckpoint,
  independentlyVerifyMerge, loadTensors, directoryHashes
} from "./fusion-lab.mjs";
import { makeCheckpoint } from "./fixtures.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "myai2-fusion-"));
const here = path.dirname(fileURLToPath(import.meta.url));

const t = (shape, dtype, data) => ({shape, dtype, data: Float64Array.from(data)});

// --------------------------------------------------- numeric merge arithmetic
{
 const A = {tensors:{w:t([2],"F32",[1,2]), v:t([2,2],"F32",[1,0,0,1])}};
 const B = {tensors:{w:t([2],"F32",[3,4]), v:t([2,2],"F32",[0,1,1,0])}};
 const m = mergeTensorSets(A, B, {ratio:0.25, method:"linear"});
 ok(Array.from(m.tensors.w.data).join(",") === "1.5,2.5", "the linear merge is computed numerically");
 ok(Array.from(m.tensors.v.data).join(",") === "0.75,0.25,0.25,0.75", "the second tensor is merged numerically");
 const m2 = mergeTensorSets(A, B, {ratio:0.5, method:"task_vector"});
 ok(Array.from(m2.tensors.w.data).join(",") === "2,3", "the task vector merge is computed numerically");
 const m3 = mergeTensorSets(A, B, {ratio:0.5, method:"slerp"});
 {
  // independent recomputation of the spherical interpolation
  const dot = 1 * 3 + 2 * 4, na = Math.sqrt(5), nb = Math.sqrt(25);
  const theta = Math.acos(Math.max(-1, Math.min(1, dot / (na * nb))));
  const w1 = Math.sin(0.5 * theta) / Math.sin(theta), w2 = Math.sin(0.5 * theta) / Math.sin(theta);
  const expected = w1 * 1 + w2 * 3;
  ok(Math.abs(m3.tensors.w.data[0] - expected) < 1e-12, "the slerp merge matches an independent recomputation");
  ok(Math.abs(m3.tensors.w.data[0] - 2) > 1e-6, "slerp is not the same as the linear midpoint for non-parallel vectors");
 }
 const m4 = mergeTensorSets(A, B, {ratio:0, method:"linear"});
 ok(Array.from(m4.tensors.w.data).join(",") === "1,2", "a zero ratio reproduces the first checkpoint exactly");
 ok(m4.tensors.w.data !== A.tensors.w.data, "the merged tensors are a new object, not the source array");
 assert.throws(() => mergeTensorSets({tensors:{w:t([2],"F32",[1,2])}}, {tensors:{x:t([2],"F32",[1,2])}}, {}), /name sets differ/);
 assert.throws(() => mergeTensorSets(A, {tensors:{w:t([3],"F32",[1,2,3]), v:t([2,2],"F32",[1,0,0,1])}}, {}), /Incompatible tensors/);
 assert.throws(() => mergeTensorSets(A, {tensors:{w:t([2],"I32",[1,2]), v:t([2,2],"F32",[1,0,0,1])}}, {}), /Incompatible tensors/);
 assert.throws(() => mergeTensorSets(A, B, {ratio:1.5}), /Invalid merge ratio/);
 assert.throws(() => mergeTensorSets(A, B, {method:"magic"}), /Unknown merge method/);
 checks += 8;
}

// -------------------------------------------------------- safetensors codec
{
 const tensors = {w:t([3],"F32",[1.5,-2.25,3]), h:t([2],"F16",[1.5,-2.25]), b:t([2],"BF16",[1.5,-2.25])};
 const buf = encodeSafetensors(tensors, {note:"fixture"});
 const dec = decodeSafetensors(buf);
 ok(Math.abs(dec.tensors.w.data[1] + 2.25) < 1e-9, "F32 round-trips");
 ok(Math.abs(dec.tensors.h.data[0] - 1.5) < 1e-9 && Math.abs(dec.tensors.h.data[1] + 2.25) < 1e-9, "F16 round-trips");
 ok(Math.abs(dec.tensors.b.data[0] - 1.5) < 1e-9 && Math.abs(dec.tensors.b.data[1] + 2.25) < 1e-9, "BF16 round-trips");
 ok(dec.metadata.note === "fixture", "metadata survives the round trip");
 ok(tensorSetHash(dec.tensors) === tensorSetHash(tensors), "the canonical hash survives the round trip");
 assert.throws(() => decodeSafetensors(Buffer.from("nonsense")), /safetensors/);
 checks += 4;
}

// IEEE rounding and exponent carry at representable boundaries.
{
 const half = [1.999755859375, 3.99951171875, 1 + 2 ** -11, 2 ** -25, 65504, -0];
 const bfloat = [1 + 2 ** -8, 1 + 3 * 2 ** -8, -1 - 3 * 2 ** -8];
 const roundTrip = decodeSafetensors(encodeSafetensors({
  h: t([half.length], "F16", half),
  b: t([bfloat.length], "BF16", bfloat)
 })).tensors;
 assert.deepEqual([...roundTrip.h.data], [2, 4, 1, 0, 65504, -0]);
 assert.deepEqual([...roundTrip.b.data], [1, 1 + 2 ** -6, -1 - 2 ** -6]);
 checks += 2;
}

// ------------------------------------------------------------- quantization
{
 const src = Float64Array.from([0.1,-0.2,0.3,-0.4,0.5,-0.6]);
 for(const scheme of ["int8_sym","fp8_e4m3","int4_group"]) {
  const q = quantizeTensor({data:src}, {scheme});
  const err = quantizationError(src, q.dequantized);
  ok(err.maxAbsError < 0.05, scheme + " keeps the error bounded");
  ok(err.relativeRmse < 0.1, scheme + " keeps the relative error bounded");
 }
 const q8 = quantizeTensor({data:src}, {scheme:"int8_sym"});
 ok(q8.scale > 0, "the quantization scale is reported");
 const q4 = quantizeTensor({data:src}, {scheme:"int4_group", groupSize:2});
 ok(q4.scales.length === 3, "the group scales are reported");
 assert.throws(() => quantizeTensor({data:src}, {scheme:"unknown"}), /Unknown quantization/);
 checks += 6;
}

// ---------------------------------------------------------- adapter / LoRA
{
 const base = {name:"w", shape:[2,2], dtype:"F32", data:Float64Array.from([1,0,0,1])};
 const adapter = {A:{shape:[2,1], data:Float64Array.from([1,1])}, B:{shape:[1,2], data:Float64Array.from([2,3])}, alpha:2, rank:1};
 const applied = applyAdapter(base, adapter, {ratio:1});
 // delta = B@A = [[2,3],[2,3]], scale = alpha/rank = 2
 ok(Array.from(applied.tensors.w.data).join(",") === "5,6,4,7", "the LoRA delta is composed numerically");
 ok(applied.appliedScale === 2, "the applied scale is reported");
 ok(Array.from(applied.delta.data).join(",") === "2,3,2,3", "the delta matrix is exposed for independent recomputation");
 const half = applyAdapter(base, adapter, {ratio:0.5});
 ok(Array.from(half.tensors.w.data).join(",") === "3,3,2,4", "the adapter ratio scales the delta");
 assert.throws(() => applyAdapter(base, {A:{shape:[2,1], data:Float64Array.from([1,1])}}, {}), /A and B/);
 assert.throws(() => applyAdapter(base, {A:{shape:[2,2], data:Float64Array.from([1,1,1,1])}, B:{shape:[1,2], data:Float64Array.from([2,3])}}, {}), /inner dimensions/);
 assert.throws(() => applyAdapter(base, {A:{shape:[2,1], data:Float64Array.from([1,1])}, B:{shape:[1,3], data:Float64Array.from([2,3,4])}}, {}), /shape does not match/);
 checks += 5;
}

// ------------------------------------------------------- real checkpoints
{
 const dirA = path.join(tmp, "ckpt-a"), dirB = path.join(tmp, "ckpt-b");
 makeCheckpoint(dirA, {tensors:{
  "model.layers.0.weight":{shape:[4], data:[1,2,3,4]},
  "model.layers.1.weight":{shape:[2,2], data:[1,0,0,1]}
 }});
 makeCheckpoint(dirB, {tensors:{
  "model.layers.0.weight":{shape:[4], data:[3,4,5,6]},
  "model.layers.1.weight":{shape:[2,2], data:[0,1,1,0]}
 }});
 const before = {a:directoryHashes(dirA), b:directoryHashes(dirB)};
 const res = mergeCheckpoints(dirA, dirB, {ratio:0.5, method:"linear", licenseRef:"local", licenseReviewed:true});
 ok(res.status === "MERGED_AND_VERIFIED", "the real checkpoint merge is verified: " + JSON.stringify(res.errors ?? []));
 ok(res.independentVerification.passes === true, "an independent recomputation agrees");
 ok(res.independentVerification.maxDelta < 1e-12, "the independent recomputation is numerically exact");
 ok(res.sourceUnchanged === true, "the source checkpoints are unchanged");
 ok(JSON.stringify(directoryHashes(dirA)) === JSON.stringify(before.a), "the first checkpoint directory is byte-identical afterwards");
 ok(res.resultHash !== res.sourceHashes.a && res.resultHash !== res.sourceHashes.b, "the merged hash differs from both sources");
 ok(res.tensorCount === 2, "both tensors were merged");
 ok(Object.keys(res.quantization).length > 0, "a quantization report is produced");
 ok(res.licenseReviewed === true, "the licence review flag is carried through");

 // incompatible checkpoints are rejected
 const dirC = path.join(tmp, "ckpt-c");
 makeCheckpoint(dirC, {vocab:{a:1}});
 const bad = mergeCheckpoints(dirA, dirC, {ratio:0.5, licenseRef:"local", licenseReviewed:true});
 ok(bad.status === "REJECTED", "a mismatched tokenizer rejects the merge");
 ok(bad.errors.includes("tokenizer"), "the rejection names the tokenizer");
 const unreviewed = mergeCheckpoints(dirA, dirB, {ratio:0.5, licenseRef:"local", licenseReviewed:false});
 ok(unreviewed.status === "REJECTED", "an unreviewed licence rejects the merge");
 checks += 12;
}

// -------------------------------------------------------- writing a merged set
{
 const dirA = path.join(tmp, "ckpt-a"), dirB = path.join(tmp, "ckpt-b");
 const merged = mergeTensorSets({tensors:loadTensors(dirA)}, {tensors:loadTensors(dirB)}, {ratio:0.5});
 const outDir = path.join(tmp, "merged-out");
 const written = writeMergedCheckpoint(merged.tensors, outDir, {ratio:"0.5"});
 ok(fs.existsSync(written.path), "the merged weight file is written");
 ok(written.sha256 && written.bytes > 0, "the written file is hashed and sized");
 const reread = decodeSafetensors(fs.readFileSync(written.path));
 ok(Object.keys(reread.tensors).length === 2, "the written file reloads");
 ok(Math.abs(reread.tensors["model.layers.0.weight"].data[0] - 2) < 1e-6, "the written values are the merged values");
 assert.throws(() => writeMergedCheckpoint(merged.tensors, outDir, {}), /never be overwritten/);
 checks += 4;
}

// ------------------------------------------------------ adapter on a real set
{
 const dirA = path.join(tmp, "ckpt-a");
 const adapter = {
  target:"model.layers.1.weight",
  A:{shape:[2,1], data:Float64Array.from([1,1])},
  B:{shape:[1,2], data:Float64Array.from([2,3])},
  alpha:2, rank:1
 };
 const res = mergeAdapterCheckpoint(dirA, [adapter], {ratio:1});
 ok(res.status === "ADAPTER_MERGED", "the adapter merge runs on a real checkpoint");
 ok(res.applied.length === 1, "the adapter was applied to the targeted tensor");
 ok(res.applied[0].scale === 2, "the adapter scale is reported");
 checks += 3;
}

// -------------------------------------------------------------- CLI end to end
{
 const dirA = path.join(tmp, "ckpt-a"), dirB = path.join(tmp, "ckpt-b");
 const planPath = path.join(tmp, "plan.json");
 fs.writeFileSync(planPath, JSON.stringify({
  models:[
   {path:dirA, licenseRef:"local", licenseReviewed:true},
   {path:dirB, licenseRef:"local", licenseReviewed:true}
  ],
  ratio:0.5
 }));
 const outDir = path.join(tmp, "cli-merged");
 const run = spawnSync(process.execPath, [path.join(here, "fusion-lab.mjs"), planPath, outDir], {encoding:"utf8"});
 ok(run.status === 0, "the fusion lab CLI runs: " + run.stderr);
 const json = JSON.parse(run.stdout);
 ok(json.status === "NUMERIC_MERGE_AND_VERIFIED", "the CLI reports a verified numeric merge");
 ok(json.selfContained === true, "the merge needed no external tool");
 ok(json.independentVerification.passes === true, "the CLI reports the independent verification");
 ok(json.sourceUnchanged === true, "the CLI reports that the sources are unchanged");
 ok(fs.existsSync(path.join(outDir, "model.safetensors")), "the CLI wrote the merged weights");
 ok(json.modelQuality === "UNTESTED", "the CLI does not claim a quality improvement");
 checks += 7;
}

// --------------------------------------------------------- candidate compare
{
 const cmp = compareCandidates([
  {id:"base", kind:"baseline", objectiveScore:0.5},
  {id:"fused", kind:"fused", objectiveScore:0.7},
  {id:"worse", kind:"fused", objectiveScore:0.3}
 ]);
 ok(cmp.comparisons.find(c => c.id === "fused").verdict === "ABOVE_BASELINE", "a better candidate is flagged");
 ok(cmp.comparisons.find(c => c.id === "worse").verdict === "BELOW_BASELINE", "a worse candidate is flagged");
 ok(cmp.rows.every(r => r.subjectiveScore === null), "subjective scores are not invented");
 assert.throws(() => compareCandidates([]), /No candidates/);
 checks += 3;
}

fs.rmSync(tmp, {recursive:true, force:true});
console.log(checks + " fusion numeric merge, codec, quantization, adapter and checkpoint checks PASS");
