// model-eval.mjs — MiniMax-owned (03 §MiniMax所有 / M1-4)
// Same-conditions comparison of model candidates.
//
// Rules enforced here:
//   * Every candidate sees the same tasks, in the same order, with the same
//     options. A candidate that fails is recorded as failed, not skipped.
//   * Objective scores and subjective impressions are kept apart. A subjective
//     impression never enters the objective delta.
//   * An evaluation item that also appears in the training set is refused as
//     a held-out example.
//   * A candidate below the baseline on the held-out set is reported as a
//     regression, not as "needs more tuning".

import { contentKey } from "./learning-core.mjs";

export const EVAL_VERSION = "1.0.0";

export const SCORERS = {
  exact_match(output, task) {
    const ok = String(output ?? "").trim() === String(task.expected ?? "").trim();
    return {score:ok ? 1 : 0, max:1, details:{expected:task.expected, actual:output ?? null}};
  },
  contains_all(output, task) {
    const need = Array.isArray(task.mustContain) ? task.mustContain : [];
    const text = String(output ?? "");
    const hit = need.filter(s => text.includes(s));
    return {score:need.length ? hit.length / need.length : (text.trim()?1:0), max:1, details:{missing:need.filter(s => !hit.includes(s))}};
  },
  contains_any(output, task) {
    const need = Array.isArray(task.mustContainAny) ? task.mustContainAny : [];
    const text = String(output ?? "");
    const hit = need.filter(s => text.includes(s));
    return {score:need.length ? (hit.length ? 1 : 0) : 0, max:1, details:{hit}};
  },
  keyword_recall(output, task) {
    const need = Array.isArray(task.keywords) ? task.keywords : [];
    const text = String(output ?? "");
    const hit = need.filter(s => text.includes(s));
    return {score:need.length ? hit.length / need.length : 0, max:1, details:{missing:need.filter(s => !hit.includes(s))}};
  },
  json_fields(output, task) {
    let parsed = null;
    try { parsed = typeof output === "string" ? JSON.parse(output) : output; } catch { }
    const fields = task.jsonFields ?? {};
    const names = Object.keys(fields);
    if(!parsed || typeof parsed !== "object") return {score:0, max:1, details:{parseError:true}};
    const results = names.map(k => ({field:k, expected:fields[k], actual:parsed[k], ok:JSON.stringify(parsed[k]) === JSON.stringify(fields[k])}));
    const okCount = results.filter(r => r.ok).length;
    return {score:names.length ? okCount / names.length : 0, max:1, details:{fields:results}};
  },
  numeric_within(output, task) {
    const raw=String(output??"").trim();const v=/^[+-]?(?:\d+(?:\.\d*)?|\.\d+)(?:[eE][+-]?\d+)?$/.test(raw)?Number(raw):NaN;
    if(!Number.isFinite(v)) return {score:0, max:1, details:{parsed:null}};
    const tol = task.tolerance ?? 0;
    return {score:Math.abs(v - task.expected) <= tol ? 1 : 0, max:1, details:{parsed:v, expected:task.expected, tolerance:tol}};
  },
  external_verifier(output, task) {
    return {score:null, max:1, details:{reason:"requires an independent verifier supplied by the host"}};
  }
};

export function scoreTask(task, output) {
 const kind = task?.scorer ?? "exact_match";
 const fn = SCORERS[kind];
 if(!fn) throw new Error("Unknown scorer: " + kind);
 const result = fn(output, task);
 return {
   objective: result.score,
   max: result.max,
   details: result.details,
   subjective: {
     status:"NOT_SCORED_HERE",
     note:"Conversation quality, creativity and practical usefulness are not decided by this scorer. They require a separate judge or human evaluation and are reported separately."
   }
 };
}

// Detects items that must not be used as held-out evaluation.
export function detectLeakage({evaluation = [], training = []} = {}) {
 const trainKeys = new Map();
 const keys = entry => [...new Set([entry?.content, entry?.prompt, entry?.input, entry?.statement]
   .filter(text => typeof text === "string" && text.trim())
   .map(text => contentKey(text.normalize("NFKC"))))];
 for(const t of training) {
   for(const key of keys(t)) {
     if(!trainKeys.has(key)) trainKeys.set(key, []);
     trainKeys.get(key).push(t.id ?? null);
   }
 }
 const leaked = [];
 for(const e of evaluation) {
   const key = keys(e).find(value => trainKeys.has(value));
   if(key) leaked.push({id:e.id ?? null, key, alsoInTraining:trainKeys.get(key)});
 }
 return {leaked, leakedCount:leaked.length, separation:leaked.length === 0 ? "CLEAN" : "LEAKAGE_DETECTED"};
}

/**
 * Run the same task set against every candidate under identical conditions.
 * runCandidate({candidate, task, index, options}) must resolve to
 * {output, measurements?, modelIdentity?, error?}.
 */
export async function runEvaluation(options = {}) {
 const {candidates = [], tasks = [], runCandidate, evaluationSet = null, trainingSet = [], baselineId = "baseline", runOptions = {}, verifyOutput} = options;
 if(!Array.isArray(candidates) || !candidates.length) throw new Error("No candidates supplied");
 if(!Array.isArray(tasks) || !tasks.length) throw new Error("No tasks supplied");
 if(typeof runCandidate !== "function") throw new Error("runCandidate is required");
 const set = evaluationSet ?? tasks;
 const leakage = detectLeakage({evaluation:[...set,...(evaluationSet?tasks:[])], training:trainingSet});
 if(new Set(candidates.map(c=>c.id)).size!==candidates.length||new Set(tasks.map((t,i)=>t.id??i)).size!==tasks.length)throw Error("Duplicate evaluation identity");
 if(leakage.leakedCount) {
   throw new Error("Evaluation set overlaps the training set (" + leakage.leakedCount + " items). Held-out comparison would be contaminated.");
 }
 const results = [];
 for(const candidate of candidates) {
   if(!candidate || typeof candidate.id !== "string" || !candidate.id.trim()) throw new Error("Candidate needs an id");
   const taskResults = [];
   for(let i = 0; i < tasks.length; i++) {
     const task = tasks[i];
     const started = Date.now();
     let output = null, error = null, measurements = null, modelIdentity = null;
     try {
       // Reference answers and rubrics are held by the evaluator.
       const {expected,mustContain,mustContainAny,keywords,jsonFields,rubric,tolerance,...visibleTask} = task;
       const r = await runCandidate({candidate, task:visibleTask, index:i, options:runOptions});
       output = r?.output ?? null;
       measurements = r?.measurements ?? null;
       modelIdentity = r?.modelIdentity ?? candidate.modelIdentity ?? null;
       if(r?.error) error = String(r.error);
     } catch (e) {
       error = String(e?.message ?? e);
     }
     let scored = null;
     if(!error) {
       try {
         scored = scoreTask(task, output);
         if(task.scorer === "external_verifier" && typeof verifyOutput === "function") {
           // Deliberately omit model/candidate identity: judge the response against
           // the independent task, not model branding or planner self-assessment.
           const verdict = await verifyOutput({task:structuredClone(task),output:structuredClone(output)});
           if(!verdict || !Number.isFinite(verdict.score) || verdict.score<0 || verdict.score>1 || !["objective","subjective"].includes(verdict.kind) || typeof verdict.evidence!=="string" || !verdict.evidence.trim()) throw Error("Invalid independent verifier result");
           if(task.assessmentKind && verdict.kind!==task.assessmentKind) throw Error("Independent verifier changed the frozen assessment kind");
           scored = {...scored,objective:verdict.kind==="objective"?verdict.score:null,
             details:{independentVerifier:true,evidence:verdict.evidence,kind:verdict.kind},
             subjective:verdict.kind==="subjective"?{status:"INDEPENDENTLY_JUDGED",score:verdict.score,evidence:verdict.evidence}:scored.subjective};
         }
       }
       catch (e) { error = "scoring failed: " + String(e?.message ?? e); }
     }
     taskResults.push({
       taskId:task.id ?? ("task-" + i),
       scorer:task.scorer ?? "exact_match",
       output,
       error,
       objective:task.assessmentKind === "subjective" ? null : scored?.objective ?? null,
       max:scored ? scored.max : null,
       details:scored ? scored.details : null,
       subjective:scored?.subjective ?? {status:"NOT_SCORED_HERE"},
       measurements:{...(measurements ?? {}), elapsedMs:Date.now() - started},
       modelIdentity
     });
   }
   const objectiveTasks = taskResults.filter((_,i) => tasks[i].assessmentKind !== "subjective");
   const subjectiveExpected = tasks.filter(t => t.assessmentKind === "subjective").length;
   const scoredTasks = objectiveTasks.filter(t => Number.isFinite(t.objective));
   const objectiveScore = objectiveTasks.length ? scoredTasks.reduce((a,t) => a + t.objective,0) / objectiveTasks.length : null;
   const failedTasks = taskResults.filter(t => t.error).length;
   const subjectiveTasks = taskResults.filter(t => Number.isFinite(t.subjective?.score));
   const judgedExpected = subjectiveExpected || subjectiveTasks.length;
   results.push({
     id:candidate.id,
     kind:candidate.kind ?? "candidate",
     modelIdentity:candidate.modelIdentity ?? null,
     mergeMethod:candidate.mergeMethod ?? null,
     mergeRatio:candidate.mergeRatio ?? null,
     resultHash:candidate.resultHash ?? null,
     licenseRef:candidate.licenseRef ?? null,
     tasks:taskResults,
     tasksRun:taskResults.length,
     tasksScored:scoredTasks.length,
     objectiveTaskCount:objectiveTasks.length,
     failedTasks,
     objectiveScore,
     subjectiveTaskCount:judgedExpected,
     subjectiveScore:subjectiveTasks.length?subjectiveTasks.reduce((a,t)=>a+t.subjective.score,0)/judgedExpected:null,
     subjective:{status:subjectiveTasks.length?"INDEPENDENTLY_JUDGED_TASKS_RECORDED":"NOT_SCORED_HERE", tasksJudged:subjectiveTasks.length, note:"A separate judge or human evaluation is required; it is not merged into the objective score."},
     measurements:{
       totalElapsedMs:taskResults.reduce((a, t) => a + (t.measurements?.elapsedMs ?? 0), 0),
       errors:failedTasks,
       promptTokens:taskResults.reduce((a, t) => a + (t.measurements?.promptTokens ?? 0), 0),
       completionTokens:taskResults.reduce((a, t) => a + (t.measurements?.completionTokens ?? 0), 0)
     },
     status:failedTasks === taskResults.length ? "FAILED" : (failedTasks || scoredTasks.length+subjectiveTasks.length<taskResults.length) ? "PARTIAL" : "SUCCEEDED"
   });
 }
 return {
   evalVersion:EVAL_VERSION,
   conditions:{tasks:tasks.length, taskIds:tasks.map((t, i) => t.id ?? ("task-" + i)), runOptions, order:"identical for every candidate"},
   leakage,
   results,
   comparison: summarizeComparison(results, baselineId),
   note:"Every candidate ran the same tasks under the same options. Scores are objective only; subjective impressions stay separate."
 };
}

export function summarizeComparison(results, baselineId = "baseline") {
 const base = results.find(r => r.id === baselineId) ?? results[0];
 const comparisons = results.map(r => {
   if(r === base) return {id:r.id, kind:r.kind, deltaObjective:null, relative:null, verdict:"BASELINE"};
   if(!Number.isFinite(r.objectiveScore) || !Number.isFinite(base.objectiveScore))
     return {id:r.id, kind:r.kind, deltaObjective:null, relative:null, verdict:"NOT_COMPARABLE"};
   const delta = r.objectiveScore - base.objectiveScore;
   return {
     id:r.id, kind:r.kind, deltaObjective:delta,
     relative:base.objectiveScore !== 0 ? delta / Math.abs(base.objectiveScore) : null,
     errorDelta:r.failedTasks - base.failedTasks,
     verdict:delta > 0 ? "ABOVE_BASELINE" : delta < 0 ? "BELOW_BASELINE" : "EQUAL_TO_BASELINE",
     regression:delta < 0
   };
 });
 return {
   baseline:base.id,
   comparisons,
   belowBaseline:comparisons.filter(c => c.verdict === "BELOW_BASELINE").map(c => c.id),
   note:"A candidate below the baseline on the same task set is a regression and is not adopted without new evidence."
 };
}
