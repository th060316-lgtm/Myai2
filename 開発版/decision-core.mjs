import { isDeepStrictEqual } from "node:util";
export function reviewPremises(premises,rejectedIds){
 if(!Array.isArray(premises)||!Array.isArray(rejectedIds))throw Error("Premises and rejected IDs must be arrays");
 const map=new Map();
 for(const p of premises){if(!p||typeof p.id!=="string"||!p.id.trim()||map.has(p.id)||typeof p.statement!=="string"||!p.statement.trim()||!["verified","unverified","rejected"].includes(p.status)||!Array.isArray(p.dependsOn)||!p.dependsOn.every(x=>typeof x==="string")||((p.status==="verified"||p.status==="rejected")&&(typeof p.evidenceRef!=="string"||!p.evidenceRef.trim())))throw Error("Invalid premise or missing evidence reference");map.set(p.id,p);}
 for(const p of map.values())for(const d of p.dependsOn)if(!map.has(d))throw Error("Unknown dependency: "+d);
 const visiting=new Set(),done=new Set(),order=[];
 function visit(id){if(visiting.has(id))throw Error("Circular premise dependency");if(done.has(id))return;visiting.add(id);for(const d of map.get(id).dependsOn)visit(d);visiting.delete(id);done.add(id);order.push(id);}
 for(const id of map.keys())visit(id);
 const rejected=new Set([...rejectedIds,...premises.filter(p=>p.status==="rejected").map(p=>p.id)]);
 for(const id of rejected)if(!map.has(id))throw Error("Unknown rejected premise");
 const affected=new Set(rejected);
 for(const id of order)if(map.get(id).dependsOn.some(d=>affected.has(d)))affected.add(id);
 return {rejected:[...rejected],recompute:order.filter(x=>affected.has(x)&&!rejected.has(x)),unchanged:order.filter(x=>!affected.has(x)),unknown:order.filter(x=>map.get(x).status==="unverified"&&!affected.has(x)),note:"Dependency analysis of supplied claims; references are not independently authenticated. Recompute only affected conclusions; retain independent observations."};
}

export function compareRoutes(options){
 if(!Array.isArray(options)||!options.length)throw Error("Provide available route alternatives");
 const kinds=["continue","modify","alternative","delegate","hold"];
 const axes={contribution:1,quality:1,evidence:1,success:1,time:-1,cost:-1,rework:-1,intervention:-1};
 const ids=new Set();
 for(const o of options){
  if(!o||typeof o.id!=="string"||!o.id.trim()||ids.has(o.id)||!kinds.includes(o.kind)||typeof o.reason!=="string"||!o.reason.trim()||typeof o.reversible!=="boolean"||!["candidate","blocked","unknown"].includes(o.status)||!o.metrics||typeof o.metrics!=="object"||Array.isArray(o.metrics))throw Error("Invalid route candidate");
  ids.add(o.id);
  if(o.status==="blocked"&&!(typeof o.constraintRef==="string"&&o.constraintRef.trim()))throw Error("Blocked route needs actual constraint reference");
  for(const [k,v] of Object.entries(o.metrics)){
   if(!Object.hasOwn(axes,k))throw Error("Unknown comparison axis "+k);
   if(v===null)continue;
   if(!v||!Number.isFinite(v.low)||!Number.isFinite(v.high)||v.low>v.high||v.low<0||!["measured","fixture","estimate","assumption"].includes(v.basis)||typeof v.ref!=="string"||!v.ref.trim())throw Error("Invalid metric bounds or basis");
  }
 }
 const eligible=options.filter(o=>o.status!=="blocked");
 function dominates(a,b){let strict=false;for(const [k,dir] of Object.entries(axes)){const x=a.metrics[k],y=b.metrics[k];if(!x||!y)return false;if(dir===1){if(x.low<y.high)return false;if(x.low>y.high)strict=true;}else{if(x.high>y.low)return false;if(x.high<y.low)strict=true;}}return strict;}
 const remaining=eligible.filter(a=>!eligible.some(b=>a!==b&&dominates(b,a)));
 return {nondominated:remaining.map(o=>o.id),blocked:options.filter(o=>o.status==="blocked").map(o=>({id:o.id,ref:o.constraintRef})),notCompared:kinds.filter(k=>!options.some(o=>o.kind===k)),unknownMetrics:eligible.map(o=>({id:o.id,axes:Object.keys(axes).filter(k=>o.metrics[k]==null)})),reversibleCandidates:remaining.filter(o=>o.reversible).map(o=>o.id),note:"Supplied ranges and constraints are claims, not independent proof. No weights invented. Unknowns do not require blanket waiting: choose a reversible route or test the decision-changing uncertainty. This result grants no new authority."};
}

// A route can cite premises for its feasibility and independently for individual
// measurements. Keep its original claims in the decision record for later review.
export function assessDecision(options, premises = [], rejectedIds = []) {
 const impact = reviewPremises(premises, rejectedIds);
 compareRoutes(options); // Validate the original claims, including invalidated metrics.
 const known = new Set(premises.map(p => p.id));
 const stale = new Set([...impact.rejected, ...impact.recompute]);
 function affected(dependencies = []) {
  if (!Array.isArray(dependencies) || dependencies.some(id => !known.has(id)))
   throw Error("Invalid or unknown route premise dependency");
  return [...new Set(dependencies.filter(id => stale.has(id)))];
 }

 const reassessRoutes = [];
 const reassessMetrics = [];
 const candidates = [];
 for (const option of options) {
  const reasons = affected(option.dependsOn);
  const metrics = {...option.metrics};
  for (const [axis, metric] of Object.entries(metrics)) {
   if (metric === null) continue;
   const ids = affected(metric.dependsOn);
   if (ids.length) {
    metrics[axis] = null;
    reassessMetrics.push({id: option.id, axis, premises: ids});
   }
  }
  if (reasons.length) {
   reassessRoutes.push({id: option.id, premises: reasons});
  } else {
   candidates.push({...option, metrics});
  }
 }

 const routes = candidates.length ? compareRoutes(candidates) : {
  nondominated: [], blocked: [], unknownMetrics: [], reversibleCandidates: [],
  notCompared: ["continue", "modify", "alternative", "delegate", "hold"],
  note: "All supplied routes require reassessment."
 };
 // A hypothetical route must not suppress a currently available reversible step.
 const ready = candidates.filter(option => option.reversible && option.status === "candidate");
 routes.availableReversible = ready.length ? compareRoutes(ready).nondominated : [];
 routes.reassessRoutes = reassessRoutes;
 routes.reassessMetrics = reassessMetrics;
 return {routes, premises: impact};
}

// ---------------------------------------------------------------------------
// MiniMax M3 additions. reviewPremises / compareRoutes / assessDecision above
// are preserved unchanged from PR #7 (045e6f6) so the existing 10+10
// regression keeps passing.
// ---------------------------------------------------------------------------

export const EVIDENCE_KINDS = ["independent_measurement", "observation", "self_report", "model_claim"];

// A premise may only be promoted by evidence that is independent of the
// claimant. Self-report and model claim are recorded but never establish a
// premise on their own (ChatGPT行動憲章 0.大原則 / 8.実務と完成判定).
export const ESTABLISHING_EVIDENCE = ["independent_measurement", "observation"];

export function propagateContamination(premises, rejectedIds) {
 const impact = reviewPremises(premises, rejectedIds);
 const map = new Map(premises.map(p => [p.id, p]));
 const affected = impact.recompute.map(id => {
   const p = map.get(id);
   return {id, statement:p.statement, status:p.status, dependsOn:p.dependsOn,
     reason:"depends on a rejected premise"};
 });
 const preserved = impact.unchanged.map(id => {
   const p = map.get(id);
   return {id, statement:p.statement, status:p.status, basis:"independent of the rejected premises"};
 });
 return {
   rejected: impact.rejected.map(id => {
     const p = map.get(id);
     return {id, statement:p.statement, status:p.status, evidenceRef:p.evidenceRef ?? null};
   }),
   affected,
   preserved,
   unchanged: impact.unchanged,
   recompute: impact.recompute,
   unknown: impact.unknown,
   note:"Contamination scope only. It identifies what must be recomputed and what is preserved; it does not recompute anything and grants no authority."
 };
}

// Only conclusions that depend on a rejected or affected premise are
// invalidated. No replacement value is ever invented here.
export function contaminationClosure(premises, seedIds) {
 const stale = new Set(seedIds);
 let changed = true;
 while(changed) {
   changed = false;
   for(const p of premises) {
     if(stale.has(p.id)) continue;
     if(Array.isArray(p.dependsOn) && p.dependsOn.some(d => stale.has(d))) {
       stale.add(p.id);
       changed = true;
     }
   }
 }
 return stale;
}
export function routesDependingOn(routes, staleIds) {
 const stale = staleIds instanceof Set ? staleIds : new Set(staleIds);
 const hit = [];
 for(const o of routes) {
   const deps = [];
   if(Array.isArray(o.dependsOn)) for(const d of o.dependsOn) if(stale.has(d)) deps.push(d);
   for(const [axis, m] of Object.entries(o.metrics ?? {})) {
     if(m && Array.isArray(m.dependsOn)) for(const d of m.dependsOn) if(stale.has(d)) deps.push(d);
   }
   if(deps.length) hit.push({id:o.id, premises:[...new Set(deps)]});
 }
 return hit;
}
export function recomputeConclusions(premises, conclusions, rejectedIds, options = {}) {
 if(!Array.isArray(conclusions)) throw new Error("Conclusions must be an array");
 const impact = reviewPremises(premises, rejectedIds);
 const demotedIds = Array.isArray(options.demotedIds) ? options.demotedIds : [];
 const stale = contaminationClosure(premises, [...impact.rejected, ...impact.recompute, ...demotedIds]);
 const known = new Set(premises.map(p => p.id));
 const out = [];
 for(const c of conclusions) {
   if(!c || typeof c.id !== "string" || !c.id.trim()) throw new Error("Conclusion needs an id");
   if(!Array.isArray(c.dependsOn)) throw new Error("Conclusion needs dependsOn");
   for(const d of c.dependsOn) if(!known.has(d)) throw new Error("Unknown premise dependency: " + d);
   const hit = c.dependsOn.filter(d => stale.has(d));
   const unverified = c.dependsOn.filter(d => {
     const p = premises.find(x => x.id === d);
     return p && p.status === "unverified";
   });
   out.push({
     id:c.id,
     statement:c.statement ?? null,
     dependsOn:c.dependsOn,
     value: hit.length ? null : (c.value ?? null),
     unit:c.unit ?? null,
     state: hit.length ? "STALE_REQUIRES_RECOMPUTATION" : "PRESERVED",
     affectedBy:hit,
     unverifiedDependencies:unverified
   });
 }
 return {
   conclusions:out,
   staleCount:out.filter(x => x.state !== "PRESERVED").length,
   preservedCount:out.filter(x => x.state === "PRESERVED").length,
   demotedIds,
   note:"Conclusions that depend on a rejected, demoted or affected premise lose their recorded value and are marked for recomputation. Independent conclusions keep their value and their unverified dependencies stay visible."
 };
}

// Apply new evidence to premises. Only independent evidence can move a
// premise between verified and unverified.
export function applyEvidence(premises, evidence, { verifyEvidence } = {}) {
 if(!Array.isArray(evidence)) throw new Error("Evidence must be an array");
 const known = new Set(premises.map(p => p.id));
 const updated = premises.map(p => ({...p}));
 const byId = new Map(updated.map(p => [p.id, p]));
 const events = [];
 for(const e of evidence) {
   if(!e || typeof e.premiseId !== "string" || !known.has(e.premiseId))
     throw new Error("Evidence references an unknown premise");
   if(!EVIDENCE_KINDS.includes(e.kind)) throw new Error("Unknown evidence kind: " + e.kind);
   if(typeof e.ref !== "string" || !e.ref.trim()) throw new Error("Evidence needs a reference");
   if(typeof e.supports !== "boolean") throw new Error("Evidence needs supports:true/false");
   const p = byId.get(e.premiseId);
   const establishing = ESTABLISHING_EVIDENCE.includes(e.kind) &&
     verifyEvidence?.(structuredClone(e), structuredClone(p)) === true;
   const before = p.status;
   if(establishing) {
     if(e.supports && p.status !== "verified") p.status = "verified";
     if(!e.supports && p.status === "verified") p.status = "unverified";
   }
   events.push({
     premiseId:e.premiseId, kind:e.kind, ref:e.ref, accepted:establishing,
     before, after:p.status,
     reason:establishing ? null :
       "This record does not establish the premise without independent verification of its source and claim."
   });
 }
 return {premises:updated, events};
}

// Field-by-field comparison of an expected outcome against an observation.
// A missing observation is never counted as agreement.
export function compareOutcomes(expected, observed, options = {}) {
 if(!expected || typeof expected !== "object" || Array.isArray(expected))
   throw new Error("Expected outcome must be an object");
 if(!observed || typeof observed !== "object" || Array.isArray(observed))
   throw new Error("Observed outcome must be an object");
 const unit = options.unit ?? expected.unit ?? null;
 const observedUnit = observed.unit ?? null;
 if(unit && observedUnit && unit !== observedUnit)
   throw new Error("Unit mismatch: expected " + unit + ", observed " + observedUnit);
 const tolerance = options.tolerance ?? 0;
 if (!Number.isFinite(tolerance)||tolerance<0) throw Error("Invalid tolerance");
 const items = [];
 let verified = 0, failed = 0, unverifiable = 0;
 if (unit && !observedUnit) {items.push({key:"unit",expected:unit,observed:null,verdict:"NOT_OBSERVED"});unverifiable++;}
 if (!unit && observedUnit) {items.push({key:"unit",expected:null,observed:observedUnit,verdict:"UNEXPECTED"});failed++;}
 for(const key of Object.keys(expected)) {
   if(key === "unit") continue;
   const e = expected[key], o = observed[key];
   if(!Object.hasOwn(observed,key) || o === undefined) {
     items.push({key, expected:e, observed:null, verdict:"NOT_OBSERVED"});
     unverifiable++;
     continue;
   }
   if(typeof e === "number" && typeof o === "number") {
     const difference = Math.abs(e - o);
     const pass = difference <= tolerance;
     items.push({key, expected:e, observed:o, difference, tolerance, verdict:pass ? "MATCH" : "MISMATCH"});
     pass ? verified++ : failed++;
   } else {
     const pass = isDeepStrictEqual(e,o);
     items.push({key, expected:e, observed:o, verdict:pass ? "MATCH" : "MISMATCH"});
     pass ? verified++ : failed++;
   }
 }
 for(const key of Object.keys(observed)) {
   if(key === "unit") continue;
   if(!Object.hasOwn(expected,key)) {
     items.push({key, expected:null, observed:observed[key], verdict:"UNEXPECTED"});
     failed++;
   }
 }
 return {
   items, verified, failed, unverifiable,
   verdict: failed > 0 ? "CONTRADICTED" : verified > 0 && unverifiable === 0 ? "VERIFIED" : "PARTIALLY_VERIFIED",
   note:"Expected and observed values are compared field by field. A missing observation is never counted as agreement, and a unit mismatch is an error rather than a comparison."
 };
}

// Full loop: execution outcome -> premise re-evaluation -> recomputation ->
// route re-assessment -> concrete next actions.
export function proposeNextDecision(input, { verifyOutcomeEvidence } = {}) {
 const {premises = [], routes = [], conclusions = [], outcomes = null, rejectedIds = []} = input ?? {};
 if(!Array.isArray(routes) || !routes.length) throw new Error("Provide route alternatives");
 let evidence = [];
 let outcomeVerification = null;
 if(outcomes) {
   const expected = outcomes.expected ?? {};
   const observed = outcomes.observed ?? {};
   outcomeVerification = compareOutcomes(expected, observed, {unit:outcomes.unit, tolerance:outcomes.tolerance});
   const byField = outcomes.premiseByField ?? {};
   for(const item of outcomeVerification.items) {
     if(item.verdict === "MATCH" || item.verdict === "NOT_OBSERVED") continue;
     const premiseId = byField[item.key];
     if(!premiseId) continue;
     evidence.push({
       premiseId,
       kind:outcomes.evidenceKind ?? "independent_measurement",
       ref:(outcomes.ref ? outcomes.ref + "#" : "outcome:") + item.key,
       supports:false
     });
   }
 }
 const applied = evidence.length ? applyEvidence(premises, evidence, {
   verifyEvidence: (item,premise) => verifyOutcomeEvidence?.({item,premise,outcomes:structuredClone(outcomes)}) === true
 }) : {premises, events:[]};
 const demotedIds = applied.events.filter(e => e.accepted && e.before === "verified" && e.after === "unverified").map(e => e.premiseId);
 const assessment = assessDecision(routes, applied.premises, rejectedIds);
 const recomputed = recomputeConclusions(applied.premises, conclusions, rejectedIds, {demotedIds});
 const demotedRoutes = routesDependingOn(routes, demotedIds);
 const nextActions = [];
 for(const r of assessment.routes.reassessRoutes ?? [])
   nextActions.push({kind:"REASSESS_ROUTE", id:r.id, premises:r.premises, basis:"route depends on a rejected or affected premise"});
 for(const r of demotedRoutes)
   nextActions.push({kind:"REASSESS_ROUTE_DEMOTED", id:r.id, premises:r.premises, basis:"route depends on a premise that independent evidence has contradicted"});
 for(const m of assessment.routes.reassessMetrics ?? [])
   nextActions.push({kind:"REASSESS_METRIC", id:m.id, axis:m.axis, premises:m.premises, basis:"metric depends on an affected premise"});
 for(const c of recomputed.conclusions ?? [])
   if(c.state !== "PRESERVED")
     nextActions.push({kind:"RECOMPUTE_CONCLUSION", id:c.id, basis:"conclusion depends on an affected premise"});
 for(const id of assessment.routes.availableReversible ?? [])
   nextActions.push({kind:"PROCEED_REVERSIBLE", id, basis:"reversible route that does not depend on the affected premises"});
 return {
   premises:applied.premises,
   evidenceEvents:applied.events,
   outcomeVerification,
   routes:assessment.routes,
   demotedIds,
   demotedRoutes,
   conclusions:recomputed,
   nextActions,
   note:"The outcome is verified first, then only the affected premises move, then only the dependent conclusions are marked stale. No score, weight or authority is invented, and the upper-level conditions are not modified."
 };
}

// Withdrawing a decision record withdraws the record only.
export function retractDecision(record, reason) {
 if(!record || typeof record !== "object") throw new Error("Decision record must be an object");
 if(typeof reason !== "string" || !reason.trim()) throw new Error("Retraction needs a reason");
 return {
   ...record,
   status:"RETRACTED",
   retractedReason:reason,
   authorityChange:"none",
   note:"Retraction withdraws this decision record only. The recorded authority is preserved as it was, no new authority is granted, and no upper-level condition, permission or acceptance is changed."
 };
}

