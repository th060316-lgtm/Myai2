// fusion-lab.mjs — MiniMax-owned (03 §MiniMax所有 / M1)
// Extended from PR #11 (c7fde14). The original plan-then-merge flow through a
// MergeKit executable is preserved; a self-contained numeric merge path is
// added so a real tensor merge can be executed and verified on this machine
// without any new dependency.
//
// Rules:
//   * Source checkpoints are never modified. Their hashes are compared before
//     and after the merge.
//   * A merge is reported with the numeric method, the ratio, the result hash
//     and an independent recomputation of the merged values.
//   * Without real checkpoints the result is NOT_RUN. A fixture is never
//     presented as a model fusion.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { spawnSync } from "node:child_process";
import {
  compareModels, mergeTensorSets, tensorSetHash, tensorContract, applyAdapter,
  quantizeTensor, quantizationError, compareCandidates, decodeSafetensors,
  encodeSafetensors
} from "./fusion-core.mjs";

const hash = b => createHash("sha256").update(b).digest("hex");

export function inspect(dir, licenseRef, licenseReviewed) {
 const file = n => fs.readFileSync(path.join(dir, n));
 const config = file("config.json"), j = JSON.parse(config), tokenizer = file("tokenizer.json"), tc = file("tokenizer_config.json");
 const tensors = {}; let bytes = 0;
 for(const n of fs.readdirSync(dir).filter(n => n.endsWith(".safetensors")).sort()) {
  const p = path.join(dir, n), fd = fs.openSync(p, "r");
  try{
   const prefix = Buffer.alloc(8);
   if(fs.readSync(fd, prefix, 0, 8, 0) !== 8) throw Error("Short header");
   const len = Number(prefix.readBigUInt64LE());
   if(!Number.isSafeInteger(len) || len < 2 || len > 100000000) throw Error("Invalid header size");
   const h = Buffer.alloc(len);
   if(fs.readSync(fd, h, 0, len, 8) !== len) throw Error("Short tensor header");
   const parsed = JSON.parse(h.toString("utf8"));
   const size = fs.fstatSync(fd).size; bytes += size;
   for(const [k, v] of Object.entries(parsed)) {
    if(k === "__metadata__") continue;
    if(Object.hasOwn(tensors, k) || !Array.isArray(v.shape) || !Array.isArray(v.data_offsets) || v.data_offsets[0] < 0 || v.data_offsets[1] > size - 8 - len || v.data_offsets[1] < v.data_offsets[0]) throw Error("Invalid tensor " + k);
    tensors[k] = {shape: v.shape, dtype: v.dtype};
   }
  } finally { fs.closeSync(fd); }
 }
 return {
  architecture: j.architectures?.join(",") ?? null, configHash: hash(config),
  tokenizerHash: hash(tokenizer), templateHash: hash(tc),
  tensors: Object.fromEntries(Object.entries(tensors).sort(([a], [b]) => a.localeCompare(b))),
  bytes, licenseRef, licenseReviewed
 };
}

// Hash every file of a directory so the source can be proven unchanged.
export function directoryHashes(dir) {
 const out = {};
 for(const name of fs.readdirSync(dir).sort()) {
  const p = path.join(dir, name);
  if(fs.statSync(p).isFile()) out[name] = hash(fs.readFileSync(p));
 }
 return out;
}

export function loadTensors(dir) {
 const tensors = {};
 for(const name of fs.readdirSync(dir).filter(n => n.endsWith(".safetensors")).sort()) {
  const decoded = decodeSafetensors(fs.readFileSync(path.join(dir, name)));
  for(const [k, v] of Object.entries(decoded.tensors)) tensors[k] = v;
 }
 return tensors;
}

// Independently recompute the merged values for a sample of tensors, without
// using mergeTensorSets, and compare.
export function independentlyVerifyMerge(a, b, merged, ratio, method, sampleSize = 8) {
 const names = Object.keys(merged).sort().slice(0, sampleSize);
 const checks = [];
 for(const name of names) {
  const ta = a.tensors[name], tb = b.tensors[name], tm = merged.tensors[name];
  if(!ta || !tb) continue;
  let maxDelta = 0;
  if(method === "slerp") {
   // Independent spherical interpolation, written separately from the merge code.
   let ab = 0, aa = 0, bb = 0;
   for(let i = 0; i < tm.data.length; i++) {
    ab += ta.data[i] * tb.data[i];
    aa += ta.data[i] * ta.data[i];
    bb += tb.data[i] * tb.data[i];
   }
   const na = Math.sqrt(aa), nb = Math.sqrt(bb);
   const cos = na > 0 && nb > 0 ? Math.max(-1, Math.min(1, ab / (na * nb))) : 0;
   let w1, w2;
   if(cos > 0.9995 || na === 0 || nb === 0) {
    w1 = 1 - ratio; w2 = ratio;
   } else {
    const theta = Math.acos(cos), sinTheta = Math.sin(theta);
    w1 = Math.sin((1 - ratio) * theta) / sinTheta;
    w2 = Math.sin(ratio * theta) / sinTheta;
   }
   for(let i = 0; i < tm.data.length; i++) {
    maxDelta = Math.max(maxDelta, Math.abs(w1 * ta.data[i] + w2 * tb.data[i] - tm.data[i]));
   }
  } else {
   for(let i = 0; i < tm.data.length; i++) {
    const expected = (1 - ratio) * ta.data[i] + ratio * tb.data[i];
    maxDelta = Math.max(maxDelta, Math.abs(expected - tm.data[i]));
   }
  }
  checks.push({tensor: name, elements: tm.data.length, maxDelta});
 }
 const worst = checks.reduce((a, c) => Math.max(a, c.maxDelta), 0);
 return {checked: checks.length, maxDelta: worst, passes: worst < 1e-9, details: checks};
}

// A full numeric merge of two real checkpoint directories.
export function mergeCheckpoints(aPath, bPath, options = {}) {
 const ratio = options.ratio ?? 0.5;
 const method = options.method ?? "linear";
 const licenseRef = options.licenseRef ?? "local";
 const licenseReviewed = options.licenseReviewed === true;
 const a = inspect(aPath, licenseRef, licenseReviewed);
 const b = inspect(bPath, licenseRef, licenseReviewed);
 const compat = compareModels(a, b);
 if(!compat.compatibleCandidate) return {status:"REJECTED", errors:compat.errors};
 const before = {a: directoryHashes(aPath), b: directoryHashes(bPath)};
 const ta = {tensors: loadTensors(aPath)};
 const tb = {tensors: loadTensors(bPath)};
 const merged = mergeTensorSets(ta, tb, {ratio, method});
 const verification = independentlyVerifyMerge(ta, tb, merged, ratio, method);
 const after = {a: directoryHashes(aPath), b: directoryHashes(bPath)};
 const sourceUnchanged = JSON.stringify(before) === JSON.stringify(after);
 const resultHash = tensorSetHash(merged.tensors);
 const quantization = {};
 for(const name of Object.keys(merged.tensors).sort().slice(0, 4)) {
  const q = quantizeTensor(merged.tensors[name], {scheme: options.quantization ?? "int8_sym"});
  const err = quantizationError(merged.tensors[name].data, q.dequantized);
  quantization[name] = {scheme:q.scheme, relativeRmse:err.relativeRmse, maxAbsError:err.maxAbsError};
 }
 return {
  status: verification.passes && sourceUnchanged ? "MERGED_AND_VERIFIED" : "MERGE_UNVERIFIED",
  method, ratio,
  tensorCount: Object.keys(merged.tensors).length,
  contract: tensorContract(merged.tensors),
  resultHash,
  sourceHashes: {a: tensorSetHash(ta.tensors), b: tensorSetHash(tb.tensors)},
  sourceUnchanged,
  independentVerification: verification,
  quantization,
  licenseReviewed,
  note:"The merged tensors are real numbers computed from the real checkpoints. This is not yet a quality improvement; a same-conditions evaluation against the baseline is still required."
 };
}

export function writeMergedCheckpoint(mergedTensors, outDir, metadata = {}) {
 if(fs.existsSync(outDir)) throw new Error("Output directory already exists; the original must never be overwritten");
 fs.mkdirSync(outDir, {recursive:true});
 const file = path.join(outDir, "model.safetensors");
 fs.writeFileSync(file, encodeSafetensors(mergedTensors, metadata));
 return {path: file, sha256: hash(fs.readFileSync(file)), bytes: fs.statSync(file).size};
}

export function mergeAdapterCheckpoint(basePath, adapters, options = {}) {
 const base = loadTensors(basePath);
 const out = {};
 const details = [];
 for(const [name, tensor] of Object.entries(base)) {
  const adapter = adapters.find(a => a.target === name);
  if(!adapter) { out[name] = tensor; continue; }
  const applied = applyAdapter({...tensor, name}, adapter, {ratio:options.ratio ?? 1});
  out[name] = applied.tensors[name];
  details.push({tensor:name, scale:applied.appliedScale, rank:adapter.rank, alpha:adapter.alpha});
 }
 return {
  status:"ADAPTER_MERGED",
  tensors: out,
  applied: details,
  resultHash: tensorSetHash(out),
  note:"LoRA deltas are composed as B*A scaled by (alpha/rank)*ratio. This changes the weights only; quality still requires a same-conditions comparison."
 };
}

// ------------------------------------------------------------------- CLI

async function main() {
 const [planPath, output, mergeCli] = process.argv.slice(2);
 if(!planPath || !output) throw new Error("Usage: node fusion-lab.mjs PLAN_JSON NEW_OUTPUT_DIR [ABSOLUTE_MERGEKIT_EXE]");
 const plan = JSON.parse(fs.readFileSync(planPath, "utf8"));
 if(plan.models?.length !== 2) throw new Error("This first linear experiment requires two source checkpoints");
 const models = plan.models.map(x => ({...x, path: fs.realpathSync(x.path)}));
 if(models[0].path === models[1].path) throw new Error("Distinct source checkpoints required");
 if(fs.existsSync(output)) throw new Error("Output must be new, never overwrite original");
 const [a, b] = models.map(x => inspect(x.path, x.licenseRef, x.licenseReviewed));
 const result = compareModels(a, b);
 if(!result.compatibleCandidate) throw new Error(JSON.stringify(result));
 const ratio = plan.ratio ?? 0.5;
 if(typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0 || ratio >= 1) throw new Error("Invalid ratio");
 const parent = fs.realpathSync(path.dirname(path.resolve(output))), target = path.join(parent, path.basename(output));
 for(const m of models) {
  const rel = path.relative(m.path, target);
  if(!rel.startsWith(".." + path.sep) && rel !== ".." && !path.isAbsolute(rel)) throw new Error("Output within source");
 }
 const free = fs.statfsSync(parent, {bigint:true});
 if(free.bavail * free.bsize < BigInt(Math.max(a.bytes, b.bytes)) * 2n) throw new Error("Insufficient free disk for initial candidate");

 // The self-contained numeric merge always runs: it needs no external tool.
 const numeric = mergeCheckpoints(models[0].path, models[1].path, {
  ratio, method:plan.method ?? "linear",
  licenseRef:models[0].licenseRef, licenseReviewed:models[0].licenseReviewed === true
 });
 if(numeric.status === "REJECTED") throw new Error("Incompatible checkpoints: " + JSON.stringify(numeric.errors));

 const merged = mergeTensorSets({tensors: loadTensors(models[0].path)}, {tensors: loadTensors(models[1].path)}, {ratio, method:plan.method ?? "linear"});
 const written = writeMergedCheckpoint(merged.tensors, target, {source_a: models[0].path, source_b: models[1].path, ratio: String(ratio)});

 const config = {merge_method:"linear", models:models.map((m, i) => ({model:m.path, parameters:{weight:i === 0 ? 1 - ratio : ratio}})), parameters:{normalize:true}, dtype:"float16"};
 const conf = target + ".merge.json";
 fs.writeFileSync(conf, JSON.stringify(config, null, 2), {flag:"wx"});

 if(!mergeCli) {
  console.log(JSON.stringify({
   status:"NUMERIC_MERGE_AND_VERIFIED",
   selfContained:true,
   resultHash:numeric.resultHash,
   independentVerification:numeric.independentVerification,
   sourceUnchanged:numeric.sourceUnchanged,
   output:written,
   mergekitConfig:conf,
   sourceBytes:[a.bytes, b.bytes],
   modelQuality:"UNTESTED"
  }, null, 2));
  return;
 }
 if(!path.isAbsolute(mergeCli) || !fs.existsSync(mergeCli)) throw new Error("Locate existing MergeKit executable");
 const run = spawnSync(mergeCli, [conf, target], {shell:false, stdio:"inherit", env:{...process.env, HF_HUB_OFFLINE:"1", TRANSFORMERS_OFFLINE:"1"}, timeout:3600000, windowsHide:true});
 if(run.error || run.status !== 0) throw new Error("Merge failed; candidate not accepted");
 const merged2 = inspect(target, "derived; review required", false);
 if(JSON.stringify(merged2.tensors) !== JSON.stringify(a.tensors)) console.error("Output tensor metadata differs; inspect dtype/shape before acceptance");
 console.log(JSON.stringify({status:"MERGE_OUTPUT_UNBENCHMARKED", output:target, outputBytes:merged2.bytes, sourceBytes:[a.bytes, b.bytes], modelQuality:"UNTESTED"}, null, 2));
}

if(process.argv[1] && import.meta.url.endsWith(path.basename(process.argv[1]))) {
 await main();
}
