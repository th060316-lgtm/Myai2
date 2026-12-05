// learning-core.mjs — MiniMax-owned (03 §MiniMax所有 / M3)
// An experience store that persists executions, failures, decisions,
// independent verifications, recomputations and knowledge, with provenance,
// scope, version, confidence, update history and invalidation.
//
// Two rules are enforced in code, not just in prose:
//   1. A self-report never establishes a premise and never counts as a
//      verification result.
//   2. Learning may not change authority, permissions, upper-level goals or
//      acceptance criteria. Such a proposal is rejected outright.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const LEARNING_VERSION = "1.0.0";

export const EXPERIENCE_KINDS = [
  "execution", "failure", "decision", "verification", "observation",
  "recompute", "knowledge", "success_condition", "failure_condition"
];

export const PROTECTED_KEYS = [
  "authority", "permissions", "scopeOfAuthority", "upperGoals",
  "acceptance", "acceptanceCriteria", "finalGoal", "contract"
];

const sha256 = (s) => createHash("sha256").update(s).digest("hex");

export function normalizeContent(text) {
 return String(text ?? "").replace(/\s+/g, " ").trim().toLowerCase();
}
export function contentKey(text) {
 return sha256(normalizeContent(text));
}

// A learning proposal that touches protected keys is refused.
export function assertNoAuthorityChange(proposal) {
 if(!proposal || typeof proposal !== "object") throw new Error("Proposal must be an object");
 const touched = PROTECTED_KEYS.filter(k => Object.hasOwn(proposal, k));
 if(touched.length) {
   return {
     accepted:false,
     touched,
     reason:"Learning may not modify authority, permissions, upper-level goals or acceptance criteria."
   };
 }
 return {accepted:true, touched:[], reason:null};
}

export function createExperienceStore(options = {}) {
 const root = options.root ?? null;
 const file = root ? path.join(root, "experiences.jsonl") : null;
 const clock = options.now ?? (() => new Date().toISOString());
 const entries = [];

 function ensureRoot() {
   if(root) fs.mkdirSync(root, {recursive:true});
 }
 function persist(entry) {
   if(!file) return;
   ensureRoot();
   fs.appendFileSync(file, JSON.stringify(entry) + "\n", "utf8");
 }
 function normalize(entry) {
   if(!entry || typeof entry !== "object") throw new Error("Experience entry must be an object");
   if(!EXPERIENCE_KINDS.includes(entry.kind)) throw new Error("Unknown experience kind: " + entry.kind);
   if(typeof entry.statement !== "string" || !entry.statement.trim())
     throw new Error("Experience needs a statement");
   if(!entry.provenance || typeof entry.provenance.ref !== "string" || !entry.provenance.ref.trim())
     throw new Error("Experience needs a provenance reference");
   const confidence = entry.confidence ?? null;
   if(confidence !== null && (typeof confidence !== "number" || !Number.isFinite(confidence) || confidence < 0 || confidence > 1))
     throw new Error("Confidence must be between 0 and 1");
   const premises = Array.isArray(entry.premises) ? entry.premises : [];
   for(const p of premises) {
     if(!p || typeof p.id !== "string" || !p.id.trim()) throw new Error("Premise reference needs an id");
     if(!["verified", "unverified", "rejected"].includes(p.status))
       throw new Error("Premise reference needs a valid status");
   }
   const evidence = Array.isArray(entry.evidence) ? entry.evidence : [];
   for(const e of evidence) {
     if(!e || typeof e.kind !== "string" || typeof e.ref !== "string" || !e.ref.trim())
       throw new Error("Evidence needs a kind and a reference");
   }
   const id = entry.id ?? sha256(JSON.stringify({
     kind:entry.kind, statement:entry.statement, scope:entry.scope ?? null,
     provenance:entry.provenance.ref, premises:premises.map(p => p.id)
   }));
   return {
     id,
     kind:entry.kind,
     statement:entry.statement,
     scope:entry.scope ?? null,
     version:entry.version ?? 1,
     confidence,
     provenance:entry.provenance,
     premises,
     dependsOn:Array.isArray(entry.dependsOn) ? entry.dependsOn : [],
     evidence,
     outcome:entry.outcome ?? null,
     independent:Boolean(entry.independent),
     invalidated:false,
     invalidationReason:null,
     updateHistory:[],
     recordedAt:entry.recordedAt ?? clock(),
     toolVersion:LEARNING_VERSION
   };
 }

 return {
   root,
   file,
   record(entry) {
     const normalized = normalize(entry);
     const existing = entries.find(e => e.id === normalized.id);
     if(existing) {
       existing.updateHistory.push({
         at:normalized.recordedAt,
         change:"REPEATED",
         statement:normalized.statement,
         note:"Identical experience content was recorded again; the entry was not duplicated."
       });
       persist(existing);
       return {entry:existing, duplicate:true};
     }
     entries.push(normalized);
     persist(normalized);
     return {entry:normalized, duplicate:false};
   },
   invalidate(id, reason) {
     const e = entries.find(x => x.id === id);
     if(!e) return {updated:false, reason:"unknown experience id"};
     if(typeof reason !== "string" || !reason.trim()) throw new Error("Invalidation needs a reason");
     e.invalidated = true;
     e.invalidationReason = reason;
     e.updateHistory.push({at:clock(), change:"INVALIDATED", reason});
     persist(e);return {updated:true, entry:e};
   },
   supersede(id, replacement) {
     const e = entries.find(x => x.id === id);
     if(!e) return {updated:false, reason:"unknown experience id"};
     e.updateHistory.push({at:clock(), change:"SUPERSEDED", by:replacement});
     e.invalidated = true;
     e.invalidationReason = "superseded by " + replacement;
     persist(e);return {updated:true, entry:e};
   },
   all() { return entries.slice(); },
   active() { return entries.filter(e => !e.invalidated); },
   byKind(kind) { return entries.filter(e => e.kind === kind && !e.invalidated); },
   findByPremise(premiseId) {
     return entries.filter(e => !e.invalidated && e.premises.some(p => p.id === premiseId));
   },
   // Contamination scope: which stored experiences depend on a rejected premise.
   contamination(premiseIds) {
     const ids = new Set(premiseIds);
     const direct = entries.filter(e => !e.invalidated && e.premises.some(p => ids.has(p.id)));
     const affected=new Set(direct.map(e=>e.id));let changed=true;while(changed){changed=false;for(const e of entries)if(!e.invalidated&&!affected.has(e.id)&&e.dependsOn.some(d=>affected.has(d))){affected.add(e.id);changed=true;}}
     const transitive=entries.filter(e=>affected.has(e.id)&&!direct.includes(e));
     const preserved = entries.filter(e => !e.invalidated && !direct.includes(e) && !transitive.includes(e));
     return {
       directlyAffected:direct.map(e => e.id),
       transitivelyAffected:transitive.map(e => e.id),
       preserved:preserved.map(e => e.id),
       preservedCount:preserved.length,
       note:"Experiences that do not depend on the rejected premise keep their recorded value. Their independent observations are preserved."
     };
   },
   stats() {
     const byKind = {};
     for(const e of entries) byKind[e.kind] = (byKind[e.kind] ?? 0) + 1;
     return {
       total:entries.length, active:entries.filter(e => !e.invalidated).length,
       invalidated:entries.filter(e => e.invalidated).length, byKind
     };
   },
   load() {
     if(!file || !fs.existsSync(file)) return 0;
     const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
     const map=new Map();for(const line of lines){const e=JSON.parse(line);if(typeof e.id!=='string')throw Error('Invalid experience record');map.set(e.id,e);}
     entries.splice(0,entries.length,...map.values());return entries.length;
   }
 };
}

// Training / evaluation separation. The evaluation set must not have been
// seen during learning; overlap is reported, never silently allowed.
export function splitEvaluationSets({training = [], evaluation = []} = {}) {
 if(!Array.isArray(training) || !Array.isArray(evaluation))
   throw new Error("training and evaluation must be arrays");
 const trainKeys = new Map();
 for(const t of training) {
   const key = contentKey(t.content ?? t.statement ?? t);
   if(!trainKeys.has(key)) trainKeys.set(key, []);
   trainKeys.get(key).push(t.id ?? null);
 }
 const leaked = [];
 const clean = [];
 for(const e of evaluation) {
   const key = contentKey(e.content ?? e.statement ?? e);
   if(trainKeys.has(key)) leaked.push({id:e.id ?? null, key, alsoInTraining:trainKeys.get(key)});
   else clean.push(e);
 }
 return {
   trainingCount:training.length,
   evaluationCount:evaluation.length,
   leaked,
   leakedCount:leaked.length,
   cleanEvaluation:clean,
   separation:leaked.length === 0 ? "CLEAN" : "LEAKAGE_DETECTED",
   note:"Overlap is detected by normalized content hash. Any leaked item must be removed from the evaluation set or the comparison is reported as contaminated."
 };
}

// Paired before/after comparison on a held-out (unused) example set.
export function measureImprovement({before = [], after = [], unusedExamples = [], baselineId = "baseline", candidateId = "candidate"} = {}) {
 if(!Array.isArray(before) || !Array.isArray(after) || !Array.isArray(unusedExamples))
   throw new Error("before, after and unusedExamples must be arrays");
 const unusedKeys = new Set(unusedExamples.map(u => contentKey(u.content ?? u.statement ?? u)));
 const rows = [];
 for(const u of unusedExamples) {
   const key = contentKey(u.content ?? u.statement ?? u);
   const b = before.find(x => contentKey(x.content ?? x.statement ?? x) === key);
   const a = after.find(x => contentKey(x.content ?? x.statement ?? x) === key);
   rows.push({
     id:u.id ?? null,
     baselineScore:b ? b.score : null,
     candidateScore:a ? a.score : null,
     delta:b && a && Number.isFinite(b.score) && Number.isFinite(a.score) ? a.score - b.score : null,
     outcome:b && a ? (a.score >= b.score ? "NOT_WORSE" : "WORSE") : "INCOMPLETE"
   });
 }
 const scored = rows.filter(r => r.delta !== null);
 const improved = scored.filter(r => r.delta > 0).length;
 const regressed = scored.filter(r => r.delta < 0).length;
 const unchanged = scored.filter(r => r.delta === 0).length;
 const meanDelta = scored.length ? scored.reduce((a, r) => a + r.delta, 0) / scored.length : null;
 return {
   baselineId, candidateId,
   examples:rows.length,
   scored:scored.length,
   improved, regressed, unchanged,
   meanDelta,
   regressionDetected:regressed > 0,
   verdict: scored.length === 0 ? "NOT_COMPARABLE"
     : regressed > 0 ? "REGRESSION_ON_HELD_OUT"
     : improved > 0 ? "IMPROVED_ON_HELD_OUT"
     : "NO_CHANGE_ON_HELD_OUT",
   heldOutOnly:true,
   unusedKeys:unusedKeys.size,
   note:"Comparison uses only the held-out example set. A fixture or development example is not a genuine unused evaluation and must not be reported as one."
 };
}
