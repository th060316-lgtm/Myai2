// teacher-collect.mjs — M1-1.2 B1
// Collect teacher answers via existing createLocalModelRouter, record provenance,
// separate train / holdout / final-eval sets, detect near-duplicates.
// Never treats teacher output as unconditional ground truth.
// Never sends final-evaluation items into teacher generation or training.

import { createHash } from "node:crypto";
import { contentKey } from "./learning-core.mjs";

export const TEACHER_COLLECT_VERSION = "1.0.0";

function sha256(text) {
  return createHash("sha256").update(String(text ?? ""), "utf8").digest("hex");
}

export function normalizeForDedup(text) {
  return String(text ?? "")
    .normalize("NFKC")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

/** Approximate near-duplicate: exact normalized match or high Jaccard of character 3-grams. */
export function nearDuplicate(a, b, threshold = 0.92) {
  const na = normalizeForDedup(a);
  const nb = normalizeForDedup(b);
  if (!na || !nb) return false;
  if (na === nb) return true;
  const grams = (s) => {
    const g = new Set();
    for (let i = 0; i < s.length - 2; i++) g.add(s.slice(i, i + 3));
    return g;
  };
  const A = grams(na), B = grams(nb);
  if (!A.size || !B.size) return false;
  let inter = 0;
  for (const x of A) if (B.has(x)) inter++;
  const j = inter / (A.size + B.size - inter);
  return j >= threshold;
}

/**
 * Collect teacher responses for a list of prompts.
 * @param {object} opts
 * @param {object} opts.router - from createLocalModelRouter(host)
 * @param {string} opts.teacherModel
 * @param {string} [opts.backend]
 * @param {Array<{id:string,prompt:string,role?:string}>} opts.items
 * @param {object} [opts.options] - generation options
 * @param {string} opts.rightsRef - operator-reviewed rights acknowledgement string
 * @param {AbortSignal} [opts.signal]
 */
export async function collectTeacherAnswers(opts) {
  const {
    router, teacherModel, backend, items, options = {}, rightsRef, signal, finalEval = [], previousRecords = []
  } = opts;
  if (!router || typeof router.runModel !== "function") {
    throw new Error("router with runModel is required");
  }
  if (typeof teacherModel !== "string" || !teacherModel.trim()) {
    throw new Error("teacherModel required");
  }
  if (!Array.isArray(items) || !items.length) {
    throw new Error("items required");
  }
  if (typeof rightsRef !== "string" || !rightsRef.trim()) {
    throw new Error("rightsRef (operator-reviewed) required");
  }
  if (!Array.isArray(finalEval) || !Array.isArray(previousRecords)) throw Error("Invalid collection partition");
  const finalPrompts = finalEval.map(x=>x.prompt);
  if (finalPrompts.some(x=>typeof x!=="string"||!x.trim()) || finalEval.some(x=>x.response||x.teacherModel)) throw Error("Final evaluation must be independent and unused");

  const results = [...previousRecords];
  const seen = previousRecords.filter(x=>x.prompt).map(x=>({id:x.id,prompt:x.prompt}));
  for (const item of items) {
    const prompt = item?.prompt;
    if (typeof prompt === 'string' && finalPrompts.some(x=>nearDuplicate(x,prompt))) throw Error("Final evaluation prompt leaked into teacher collection");
    if (typeof prompt !== "string" || !prompt.trim()) {
      results.push({
        id: item?.id ?? null,
        status: "FAILED",
        error: "empty prompt",
        promptHash: null
      });
      continue;
    }
    const promptHash = sha256(prompt);
    // near-dup against already collected
    const dupOf = seen.find((s) => nearDuplicate(s.prompt, prompt));
    if (dupOf) {
      results.push({
        id: item.id ?? null,
        status: "SKIPPED_NEAR_DUPLICATE",
        promptHash,
        nearDuplicateOf: dupOf.id,
        review: "pending"
      });
      continue;
    }

    let run;
    try { run = await router.runModel({
      model: teacherModel,
      backend: backend ?? undefined,
      messages: [
        { role: "user", content: prompt }
      ],
      options
    }, signal); } catch(e) { run = {status:"FAILED",error:String(e?.message??e)}; }

    const response = typeof run?.message === "string" ? run.message : null;
    const record = {
      id: item.id ?? promptHash.slice(0, 12),
      status: run?.status ?? "FAILED",
      prompt,
      promptHash,
      response,
      responseHash: response ? sha256(response) : null,
      teacherModel,
      backend: run?.modelIdentity?.backend ?? backend ?? null,
      modelIdentity: run?.modelIdentity ?? null,
      finishReason: run?.finishReason ?? null,
      truncated: Boolean(run?.truncated),
      measurements: run?.measurements ?? null,
      evidence: run?.evidence ?? [],
      rightsRef,
      review: "pending", // pending | accepted | rejected
      source: "teacher-collect",
      collectedAt: new Date().toISOString(),
      error: run?.error ?? null
    };
    results.push(record);
    seen.push({ id: record.id, prompt });
  }

  return {
    version: TEACHER_COLLECT_VERSION,
    teacherModel,
    rightsRef,
    count: results.length,
    acceptedReady: results.filter((r) => r.status === "SUCCEEDED" && r.review === "accepted").length,
    records: results
  };
}

/**
 * Partition reviewed teacher records into train / holdout. Final evaluation
 * must be supplied separately, before collection, and is never sent to teacher.
 */
export function partitionSets(records, { trainRatio = 0.7, seed = 42, finalEval = [] } = {}) {
  if (!Array.isArray(finalEval) || !Number.isFinite(trainRatio) || trainRatio <= 0 || trainRatio >= 1) throw new Error("Invalid partition configuration");
  const usable = records.filter((r) => r.status === "SUCCEEDED" && r.review === "accepted" && r.response && !r.truncated);
  if (usable.length < 2) throw new Error("At least two accepted complete teacher answers required");
  const rng = mulberry32(seed);
  const shuffled = [...usable];
  for (let i = shuffled.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
  }
  const n = shuffled.length;
  const nTrain = Math.min(n - 1, Math.max(1, Math.floor(n * trainRatio)));
  const train = shuffled.slice(0, nTrain);
  const holdout = shuffled.slice(nTrain);
  // leakage guard
  const seen = [];
  for (const [set, rows] of [["train", train], ["holdout", holdout], ["finalEval", finalEval]]) for (const r of rows) {
    if (typeof r.prompt !== "string" || !r.prompt.trim()) throw new Error("Missing partition prompt");
    if (set === "finalEval" && (r.response || r.teacherModel || r.review)) throw new Error("Final evaluation must be independently authored and unused");
    if (seen.some((s) => contentKey(s.prompt) === contentKey(r.prompt) || nearDuplicate(s.prompt, r.prompt))) {
      throw new Error("Prompt leakage across partition sets");
    }
    seen.push(r);
  }
  return { train, holdout, finalEval };
}

function mulberry32(a) {
  return function () {
    let t = (a += 0x6d2b79f5);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Write accepted records as jsonl for model-distill.py */
export function toDistillJsonl(records, reviewFilter = "accepted") {
  const selected = records.filter((r) => r.review === reviewFilter && r.status === "SUCCEEDED" && !r.truncated && r.response);
  return selected
    .map((r) => JSON.stringify({
      prompt: r.prompt,
      response: r.response,
      source: r.teacherModel + "@" + (r.modelIdentity?.digest ?? r.promptHash.slice(0, 8))
    }))
    .join("\n") + (selected.length ? "\n" : "");
}
