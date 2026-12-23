// fusion-core.mjs — MiniMax-owned (03 §MiniMax所有 / M1)
// compareModels() is preserved byte-for-byte from PR #11 (c7fde14) so the
// existing 3-check regression keeps passing.
// New: real numeric tensor merge, LoRA/adapter composition, quantization,
// canonical hashing, and same-conditions candidate comparison.
//
// Nothing here downloads weights. Actual checkpoint fusion requires a
// checkpoint on disk; when absent the caller must report NOT_RUN, never a
// fixture result presented as a real fusion.

import { createHash } from "node:crypto";

export function compareModels(a, b) {
 const errors=[];
 if(!a.architecture||a.architecture!==b.architecture)errors.push("architecture");
 if(!a.configHash||a.configHash!==b.configHash)errors.push("configuration");
 if(!a.tokenizerHash||a.tokenizerHash!==b.tokenizerHash)errors.push("tokenizer");
 if(!a.templateHash||a.templateHash!==b.templateHash)errors.push("template");
 if(!a.tensors||!b.tensors||JSON.stringify(a.tensors)!==JSON.stringify(b.tensors)||!Object.keys(a.tensors).length)errors.push("tensor contract");
 if(!a.licenseRef||!b.licenseRef||a.licenseReviewed!==true||b.licenseReviewed!==true)errors.push("license review");
 return {compatibleCandidate:errors.length===0,errors};
}

// ---------------------------------------------------------------- safetensors

export const DTYPE_BYTES = {
 F64: 8, F32: 4, F16: 2, BF16: 2, F8_E4M3: 1, F8_E5M2: 1,
 I64: 8, I32: 4, I16: 2, I8: 1, U8: 1, BOOL: 1
};

function f16ToF32(h) {
 const s = (h & 0x8000) ? -1 : 1;
 const e = (h >> 10) & 0x1f;
 const m = h & 0x03ff;
 if (e === 0) return s * Math.pow(2, -14) * (m / 1024);
 if (e === 31) return m ? NaN : s * Infinity;
 return s * Math.pow(2, e - 15) * (1 + m / 1024);
}
function roundToEven(value) {
 const lower = Math.floor(value);
 const fraction = value - lower;
 return lower + Number(fraction > 0.5 || (fraction === 0.5 && (lower & 1) !== 0));
}
function f32ToF16Bits(v) {
 const sign = v < 0 || Object.is(v, -0) ? 0x8000 : 0;
 if (Number.isNaN(v)) return 0x7e00;
 const magnitude = Math.abs(v);
 if (magnitude >= 65520) return sign | 0x7c00;
 if (magnitude < 2 ** -14) return sign | roundToEven(magnitude * 2 ** 24);
 const exponent = Math.floor(Math.log2(magnitude));
 const significand = roundToEven(magnitude * 2 ** (10 - exponent));
 // Adding the rounded significand carries into the next biased exponent.
 return sign | (((exponent + 14) << 10) + significand);
}
function bf16ToF32(h) {
 const buf = Buffer.alloc(4);
 buf.writeUInt32LE((h & 0xffff) * 0x10000, 0);
 return buf.readFloatLE(0);
}
function f32ToBf16Bits(v) {
 const buf = Buffer.alloc(4);
 buf.writeFloatLE(v, 0);
 const bits = buf.readUInt32LE(0);
 if ((bits & 0x7f800000) === 0x7f800000 && (bits & 0x007fffff) !== 0) return (bits >>> 16) | 0x0040;
 return (bits + 0x7fff + ((bits >>> 16) & 1)) >>> 16;
}
// E4M3: 1 sign, 4 exp (bias 7), 3 mantissa. Max finite 448.
function f8e4m3ToF32(b) {
 const sign = (b & 0x80) ? -1 : 1;
 const exp = (b >> 3) & 0x0f;
 const mant = b & 0x07;
 if (exp === 0) return sign * mant * Math.pow(2, -9);
 if (exp === 0x0f && mant === 0x07) return NaN;
 return sign * (1 + mant / 8) * Math.pow(2, exp - 7);
}
function f32ToF8e4m3Bits(v) {
 if (!Number.isFinite(v)) return 0x7f;
 const sign = v < 0 ? 0x80 : 0;
 const a = Math.abs(v);
 if (a >= 448) return sign | 0x7e;
 if (a < Math.pow(2, -9)) return sign | 0x00;
 let e = Math.floor(Math.log2(a));
 if (e < -6) e = -6;
 const mant = Math.round((a / Math.pow(2, e) - 1) * 8);
 if (mant === 8) { e += 1; return sign | ((e + 7) << 3); }
 return sign | ((e + 7) << 3) | mant;
}

export function decodeSafetensors(buffer) {
 if (!Buffer.isBuffer(buffer) || buffer.length < 10) throw new Error("Not a safetensors buffer");
 const headerLen = Number(buffer.readBigUInt64LE(0));
 if (!Number.isSafeInteger(headerLen) || headerLen < 2 || headerLen > buffer.length - 8)
   throw new Error("Invalid safetensors header length");
 const headerText = buffer.toString("utf8", 8, 8 + headerLen);
 let header;
 try { header = JSON.parse(headerText); } catch { throw new Error("Invalid safetensors JSON header"); }
 const dataStart = 8 + headerLen;
 const tensors = {};
 const metadata = header.__metadata__ ?? {};
 for (const [name, spec] of Object.entries(header)) {
   if (name === "__metadata__") continue;
   if (!spec || !Array.isArray(spec.shape) || !Array.isArray(spec.data_offsets))
     throw new Error("Invalid tensor spec for " + name);
   const bytes = DTYPE_BYTES[spec.dtype];
   if (!bytes) throw new Error("Unsupported dtype " + spec.dtype + " for tensor " + name);
   const [b0, b1] = spec.data_offsets;
   if (!Number.isSafeInteger(b0) || !Number.isSafeInteger(b1) || b0 < 0 || b1 < b0)
     throw new Error("Invalid data offsets for " + name);
   const count = (b1 - b0) / bytes;
   if (!Number.isSafeInteger(count)) throw new Error("Invalid byte span for " + name);
   const expected = spec.shape.reduce((a, b) => a * b, 1);
   if (expected !== count) throw new Error("Shape/byte mismatch for " + name);
   const raw = buffer.subarray(dataStart + b0, dataStart + b1);
   const data = new Float64Array(count);
   for (let i = 0; i < count; i++) {
     switch (spec.dtype) {
       case "F32": data[i] = raw.readFloatLE(i * 4); break;
       case "F64": data[i] = raw.readDoubleLE(i * 8); break;
       case "F16": data[i] = f16ToF32(raw.readUInt16LE(i * 2)); break;
       case "BF16": data[i] = bf16ToF32(raw.readUInt16LE(i * 2)); break;
       case "F8_E4M3": data[i] = f8e4m3ToF32(raw[i]); break;
       case "F8_E5M2": {const b=raw[i],sign=b&128?-1:1,e=(b>>2)&31,m=b&3;data[i]=sign*(e===31?(m?NaN:Infinity):e===0?m/4*2**-14:(1+m/4)*2**(e-15));} break;
       case "I64": data[i] = Number(raw.readBigInt64LE(i * 8)); break;
       case "I32": data[i] = raw.readInt32LE(i * 4); break;
       case "I16": data[i] = raw.readInt16LE(i * 2); break;
       case "I8": data[i] = raw.readInt8(i); break;
       case "U8": case "BOOL": data[i] = raw[i]; break;
       default: throw new Error("Unsupported dtype " + spec.dtype);
     }
   }
   tensors[name] = { shape: spec.shape.slice(), dtype: spec.dtype, data };
 }
 return { tensors, metadata };
}

export function encodeSafetensors(tensors, metadata = {}) {
 const entries = [];
 const chunks = [];
 let offset = 0;
 for (const name of Object.keys(tensors).sort()) {
   const t = tensors[name];
   const count = t.shape.reduce((a, b) => a * b, 1);
   if (t.data.length !== count) throw new Error("Tensor data/shape mismatch: " + name);
   const bytes = DTYPE_BYTES[t.dtype];
   if (!bytes) throw new Error("Unsupported dtype " + t.dtype);
   const buf = Buffer.alloc(count * bytes);
   for (let i = 0; i < count; i++) {
     const v = t.data[i];
     switch (t.dtype) {
       case "F32": buf.writeFloatLE(v, i * 4); break;
       case "F64": buf.writeDoubleLE(v, i * 8); break;
       case "F16": buf.writeUInt16LE(f32ToF16Bits(v), i * 2); break;
       case "BF16": buf.writeUInt16LE(f32ToBf16Bits(v), i * 2); break;
       case "F8_E4M3": buf[i] = f32ToF8e4m3Bits(v); break;
       case "I32": buf.writeInt32LE(v | 0, i * 4); break;
       case "I16": buf.writeInt16LE(v | 0, i * 2); break;
       case "I8": buf.writeInt8(v | 0, i); break;
       case "U8": case "BOOL": buf[i] = v & 0xff; break;
       default: throw new Error("Unsupported dtype " + t.dtype);
     }
   }
   entries.push({ name, dtype: t.dtype, shape: t.shape, start: offset, end: offset + buf.length });
   chunks.push(buf);
   offset += buf.length;
 }
 const header = {};
 if (Object.keys(metadata).length) header.__metadata__ = metadata;
 for (const e of entries) header[e.name] = { dtype: e.dtype, shape: e.shape, data_offsets: [e.start, e.end] };
 const headerBuf = Buffer.from(JSON.stringify(header), "utf8");
 const pad = (8 - (headerBuf.length % 8)) % 8;
 const headerPadded = Buffer.concat([headerBuf, Buffer.alloc(pad, 0x20)]);
 const len = Buffer.alloc(8);
 len.writeBigUInt64LE(BigInt(headerPadded.length));
 return Buffer.concat([len, headerPadded, ...chunks]);
}

export function tensorSetHash(tensors) {
 const h = createHash("sha256");
 for (const name of Object.keys(tensors).sort()) {
   const t = tensors[name];
   h.update(name + "|" + t.dtype + "|" + JSON.stringify(t.shape) + "|");
   const buf = Buffer.alloc(t.data.length * 8);
   for (let i = 0; i < t.data.length; i++) buf.writeDoubleLE(t.data[i], i * 8);
   h.update(buf);
 }
 return h.digest("hex");
}

export function tensorContract(tensors) {
 const out = {};
 for (const name of Object.keys(tensors).sort()) {
   out[name] = { shape: tensors[name].shape.slice(), dtype: tensors[name].dtype };
 }
 return out;
}

// --------------------------------------------------------------- merge engine

const FLOAT_DTYPES = new Set(["F64", "F32", "F16", "BF16", "F8_E4M3", "F8_E5M2"]);

export function mergeTensorSets(a, b, options = {}) {
 const ratio = options.ratio ?? 0.5;
 const method = options.method ?? "linear";
 if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0 || ratio > 1)
   throw new Error("Invalid merge ratio");
 if (!["linear", "slerp", "task_vector", "delta"].includes(method))
   throw new Error("Unknown merge method: " + method);
 const namesA = Object.keys(a.tensors).sort();
 const namesB = Object.keys(b.tensors).sort();
 if (JSON.stringify(namesA) !== JSON.stringify(namesB))
   throw new Error("Tensor name sets differ; refusing to merge incompatible checkpoints");
 const merged = {};
 const incompatibility = [];
 for (const name of namesA) {
   const ta = a.tensors[name], tb = b.tensors[name];
   if (JSON.stringify(ta.shape) !== JSON.stringify(tb.shape)) {
     incompatibility.push({ tensor: name, reason: "shape", a: ta.shape, b: tb.shape });
     continue;
   }
   if (ta.dtype !== tb.dtype) {
     incompatibility.push({ tensor: name, reason: "dtype", a: ta.dtype, b: tb.dtype });
     continue;
   }
   if (!FLOAT_DTYPES.has(ta.dtype)) {
     incompatibility.push({ tensor: name, reason: "non_float_dtype", dtype: ta.dtype });
     continue;
   }
   const n = ta.data.length;
   const out = new Float64Array(n);
   if (method === "linear") {
     for (let i = 0; i < n; i++) out[i] = (1 - ratio) * ta.data[i] + ratio * tb.data[i];
   } else if (method === "delta") {
     for (let i = 0; i < n; i++) out[i] = ta.data[i] + ratio * (tb.data[i] - ta.data[i]);
   } else if (method === "task_vector") {
     for (let i = 0; i < n; i++) out[i] = ta.data[i] + ratio * (tb.data[i] - ta.data[i]);
   } else if (method === "slerp") {
     const dot = normDot(ta.data, tb.data);
     const na = Math.sqrt(dot.aa), nb = Math.sqrt(dot.bb);
     const cos = na > 0 && nb > 0 ? Math.max(-1, Math.min(1, dot.ab / (na * nb))) : 0;
     if (cos > 0.9995 || na === 0 || nb === 0) {
       for (let i = 0; i < n; i++) out[i] = (1 - ratio) * ta.data[i] + ratio * tb.data[i];
     } else {
       const theta = Math.acos(cos);
       const sinTheta = Math.sin(theta);
       const w1 = Math.sin((1 - ratio) * theta) / sinTheta;
       const w2 = Math.sin(ratio * theta) / sinTheta;
       for (let i = 0; i < n; i++) out[i] = w1 * ta.data[i] + w2 * tb.data[i];
     }
   }
   merged[name] = { shape: ta.shape.slice(), dtype: ta.dtype, data: out };
 }
 if (incompatibility.length) {
   throw new Error("Incompatible tensors: " + JSON.stringify(incompatibility));
 }
 return { tensors: merged, method, ratio, contract: tensorContract(merged) };
}

function normDot(a, b) {
 let ab = 0, aa = 0, bb = 0;
 for (let i = 0; i < a.length; i++) { ab += a[i] * b[i]; aa += a[i] * a[i]; bb += b[i] * b[i]; }
 return { ab, aa, bb };
}

// ------------------------------------------------------------ adapter / LoRA

function matmul2d(A, B, rows, inner, cols) {
  const C = new Float64Array(rows * cols);
  for (let r = 0; r < rows; r++)
    for (let c = 0; c < cols; c++) {
      let s = 0;
      for (let k = 0; k < inner; k++) s += A[r * inner + k] * B[k * cols + c];
      C[r * cols + c] = s;
    }
  return C;
}

/**
 * Compose LoRA/adapter deltas onto a base weight tensor.
 * adapter: { A: {shape:[in,rank], data}, B: {shape:[rank,out], data}, alpha, rank }
 * The resulting delta is B@A scaled by (alpha/rank) * ratio, matching the
 * standard LoRA merge definition. Independent recomputation is possible from
 * the returned delta matrix.
 */
export function applyAdapter(base, adapter, options = {}) {
 const ratio = options.ratio ?? 1;
 const A = adapter?.A, B = adapter?.B;
 if (!A || !B || !A.data || !B.data) throw new Error("Adapter must provide A and B tensors");
 if (A.shape.length !== 2 || B.shape.length !== 2) throw new Error("Adapter tensors must be 2-D");
 const [rows, inner] = A.shape;
 const [inner2, cols] = B.shape;
 if (inner !== inner2) throw new Error("Adapter inner dimensions do not match");
 const baseCount = base.data.length;
 if (baseCount !== rows * cols) throw new Error("Base tensor shape does not match adapter target");
 const alpha = Number(adapter.alpha ?? adapter.rank ?? A.shape[1]);
 const rank = Number(adapter.rank ?? A.shape[1]);
 if (!Number.isFinite(alpha) || !Number.isFinite(rank) || rank === 0) throw new Error("Invalid adapter scaling");
 const delta = matmul2d(A.data, B.data, rows, inner, cols);
 const scale = (alpha / rank) * ratio;
 const out = new Float64Array(baseCount);
 for (let i = 0; i < baseCount; i++) out[i] = base.data[i] + scale * delta[i];
 return {
   tensors: { [base.name ?? "weight"]: { shape: base.shape.slice(), dtype: base.dtype, data: out } },
   delta: { shape: [rows, cols], data: delta, scale },
   appliedScale: scale
 };
}

// ------------------------------------------------------------- quantization

export function quantizeTensor(tensor, options = {}) {
 const scheme = options.scheme ?? "int8_sym";
 const data = tensor.data;
 const n = data.length;
 if (scheme === "int8_sym") {
   let maxAbs = 0;
   for (let i = 0; i < n; i++) maxAbs = Math.max(maxAbs, Math.abs(data[i]));
   const scale = maxAbs === 0 ? 1 : maxAbs / 127;
   const q = new Int8Array(n);
   for (let i = 0; i < n; i++) q[i] = Math.max(-127, Math.min(127, Math.round(data[i] / scale)));
   const deq = new Float64Array(n);
   for (let i = 0; i < n; i++) deq[i] = q[i] * scale;
   return { scheme, scale, quantized: q, dequantized: deq, bits: 8 };
 }
 if (scheme === "fp8_e4m3") {
   let maxAbs = 0;
   for (let i = 0; i < n; i++) maxAbs = Math.max(maxAbs, Math.abs(data[i]));
   const scale = maxAbs === 0 ? 1 : maxAbs / 448;
   const q = new Uint8Array(n);
   for (let i = 0; i < n; i++) q[i] = f32ToF8e4m3Bits(data[i] / scale);
   const deq = new Float64Array(n);
   for (let i = 0; i < n; i++) deq[i] = f8e4m3ToF32(q[i]) * scale;
   return { scheme, scale, quantized: q, dequantized: deq, bits: 8 };
 }
 if (scheme === "int4_group") {
   const group = options.groupSize ?? 32;
   if (!Number.isSafeInteger(group) || group < 2) throw new Error("Invalid group size");
   const groups = Math.ceil(n / group);
   const scales = new Float64Array(groups);
   const q = new Uint8Array(n);
   for (let g = 0; g < groups; g++) {
     const s = g * group, e = Math.min(n, s + group);
     let maxAbs = 0;
     for (let i = s; i < e; i++) maxAbs = Math.max(maxAbs, Math.abs(data[i]));
     const scale = maxAbs === 0 ? 1 : maxAbs / 7;
     scales[g] = scale;
     for (let i = s; i < e; i++) q[i] = Math.max(0, Math.min(15, Math.round(data[i] / scale) + 8));
   }
   const deq = new Float64Array(n);
   for (let i = 0; i < n; i++) {
     const g = Math.floor(i / group);
     deq[i] = (q[i] - 8) * scales[g];
   }
   return { scheme, groupSize: group, scales, quantized: q, dequantized: deq, bits: 4 };
 }
 throw new Error("Unknown quantization scheme: " + scheme);
}

export function quantizationError(original, dequantized) {
 const n = original.length;
 if (n !== dequantized.length) throw new Error("Length mismatch");
 let maxErr = 0, sumSq = 0, baseSq = 0;
 for (let i = 0; i < n; i++) {
   const d = dequantized[i] - original[i];
   maxErr = Math.max(maxErr, Math.abs(d));
   sumSq += d * d;
   baseSq += original[i] * original[i];
 }
 return { maxAbsError: maxErr, rmse: Math.sqrt(sumSq / n), relativeRmse: baseSq > 0 ? Math.sqrt(sumSq / baseSq) : 0 };
}

// --------------------------------------------------------- candidate compare

export function compareCandidates(candidates) {
 if (!Array.isArray(candidates) || !candidates.length) throw new Error("No candidates supplied");
 const rows = candidates.map((c) => {
   if (!c || typeof c.id !== "string" || !c.id.trim()) throw new Error("Candidate needs an id");
   return {
     id: c.id,
     kind: c.kind ?? "unknown",
     quality: c.quality ?? null,
     objectiveScore: c.objectiveScore ?? null,
     subjectiveScore: c.subjectiveScore ?? null,
     measurements: c.measurements ?? null,
     modelIdentity: c.modelIdentity ?? null,
     mergeMethod: c.mergeMethod ?? null,
     mergeRatio: c.mergeRatio ?? null,
     resultHash: c.resultHash ?? null,
     licenseRef: c.licenseRef ?? null,
     status: c.status ?? "UNVERIFIED",
     notes: c.notes ?? null
   };
 });
 const base = rows.find((r) => r.kind === "baseline") ?? rows[0];
 const comparisons = rows.map((r) => {
   if (r === base) return { id: r.id, kind: r.kind, deltaObjective: null, relative: null, verdict: "BASELINE" };
   if (!Number.isFinite(r.objectiveScore) || !Number.isFinite(base.objectiveScore))
     return { id: r.id, kind: r.kind, deltaObjective: null, relative: null, verdict: "NOT_COMPARABLE" };
   const delta = r.objectiveScore - base.objectiveScore;
   const rel = base.objectiveScore !== 0 ? delta / Math.abs(base.objectiveScore) : null;
   return {
     id: r.id, kind: r.kind, deltaObjective: delta, relative: rel,
     verdict: delta > 0 ? "ABOVE_BASELINE" : delta < 0 ? "BELOW_BASELINE" : "EQUAL_TO_BASELINE"
   };
   });
 return {
   baseline: base.id,
   rows,
   comparisons,
   note: "Scores must come from the same task set, same conditions and the same scoring procedure. Subjective scores are reported separately and are never merged into the objective delta."
 };
}
