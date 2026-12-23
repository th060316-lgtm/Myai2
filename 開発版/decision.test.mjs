import assert from "node:assert/strict";
import {reviewPremises,compareRoutes} from "./decision-core.mjs";
const pre=[{"id":"fact","statement":"実行成功","status":"verified","evidenceRef":"log","dependsOn":[]},{"id":"cause","statement":"強化が原因","status":"unverified","dependsOn":[]},{"id":"policy","statement":"強化を採用","status":"unverified","dependsOn":["cause"]},{"id":"estimate","statement":"速度改善","status":"unverified","dependsOn":["policy"]}],opts=[{"id":"fix","kind":"modify","reason":"可逆な修正","reversible":true,"status":"candidate","metrics":{}},{"id":"alt","kind":"alternative","reason":"別経路","reversible":true,"status":"unknown","metrics":{}},{"id":"pay","kind":"delegate","reason":"有料","reversible":false,"status":"blocked","constraintRef":"追加課金なし","metrics":{}}];
assert.deepEqual(reviewPremises(pre,["cause"]).recompute,["policy","estimate"]);
assert.ok(reviewPremises(pre,["cause"]).unchanged.includes("fact"));
assert.ok(reviewPremises(pre,[]).unknown.includes("cause"));
assert.throws(()=>reviewPremises([{...pre[0],evidenceRef:""}],[]));
assert.throws(()=>reviewPremises([{...pre[0],dependsOn:["missing"]}],[]));
assert.throws(()=>reviewPremises([{...pre[0],dependsOn:["fact"]}],[]));
assert.equal(compareRoutes(opts).nondominated.length,2);
assert.equal(compareRoutes(opts).blocked[0].id,"pay");
assert.throws(()=>compareRoutes([{...opts[2],constraintRef:""}]));
const metric=(v)=>({low:v,high:v,basis:"fixture",ref:"fixture"});
const metrics=(high,low)=>Object.fromEntries(["contribution","quality","evidence","success","time","cost","rework","intervention"].map((k,i)=>[k,metric(i<4?high:low)]));
assert.deepEqual(compareRoutes([{...opts[0],metrics:metrics(2,1)},{...opts[1],metrics:metrics(1,2)}]).nondominated,["fix"]);
console.log("10 decision checks PASS");

const {assessDecision} = await import("./decision-core.mjs");
const first = {...opts[0], id:"cache", dependsOn:["policy"], metrics:metrics(5,0)};
const second = {...opts[0], id:"read", metrics:metrics(3,1)};
second.metrics.time.dependsOn = ["estimate"];
const speculative = {...opts[1], metrics:metrics(6,0)};
const original = structuredClone([first, second, speculative]);
let analysis = assessDecision(original, pre, ["cause"]);
assert.deepEqual(analysis.routes.reassessRoutes,[{id:"cache",premises:["policy"]}]);
assert.deepEqual(analysis.routes.reassessMetrics,[{id:"read",axis:"time",premises:["estimate"]}]);
assert.deepEqual(analysis.routes.availableReversible,["read"]);
assert.deepEqual(analysis.routes.unknownMetrics.find(row=>row.id==="read").axes,["time"]);
assert.deepEqual(original,[first,second,speculative]);
assert.deepEqual(assessDecision([first],pre,["cause"]).routes.nondominated,[]);
assert.deepEqual(assessDecision([first,second],pre,[]).routes.availableReversible,["cache"]);
assert.throws(()=>assessDecision([{...first,dependsOn:["nobody"]}],pre),/unknown route premise/);
assert.throws(()=>assessDecision([{...first,metrics:{cost:{...metric(1),dependsOn:"cause"}}}],pre),/route premise/);
assert.deepEqual(assessDecision(opts,pre).routes.availableReversible,["fix"]);
console.log("10 linked route reassessment checks PASS");

// ---------------------------------------------------------------------------
// MiniMax M3 additions: the 20 checks above are untouched.
// ---------------------------------------------------------------------------
const {
  propagateContamination, recomputeConclusions, applyEvidence,
  compareOutcomes, proposeNextDecision, retractDecision,
  EVIDENCE_KINDS, ESTABLISHING_EVIDENCE
} = await import("./decision-core.mjs");

// -------------------------------------------------- contamination scope
{
  const c = propagateContamination(pre, ["cause"]);
  assert.deepEqual(c.rejected.map(r => r.id), ["cause"]);
  assert.deepEqual(c.affected.map(a => a.id), ["policy", "estimate"]);
  assert.ok(c.preserved.some(p => p.id === "fact"), "the independent observation is preserved");
  assert.ok(c.unknown.includes("cause") === false, "a rejected premise is not reported as merely unknown");
}

// -------------------------------------------------- partial recomputation
{
  const conclusions = [
    {id:"c1", statement:"速度改善", dependsOn:["estimate"], value:12, unit:"ms"},
    {id:"c2", statement:"実行成功", dependsOn:["fact"], value:1, unit:"count"},
    {id:"c3", statement:"未確認事項", dependsOn:["cause"], value:5, unit:"count"}
  ];
  const r = recomputeConclusions(pre, conclusions, ["cause"]);
  const byId = Object.fromEntries(r.conclusions.map(c => [c.id, c]));
  assert.equal(byId.c1.state, "STALE_REQUIRES_RECOMPUTATION");
  assert.equal(byId.c1.value, null, "a stale conclusion keeps no invented value");
  assert.equal(byId.c2.state, "PRESERVED");
  assert.equal(byId.c2.value, 1, "an unaffected conclusion keeps its value");
  assert.equal(byId.c2.unit, "count");
  assert.ok(byId.c3.unverifiedDependencies.includes("cause"), "unverified dependencies stay visible");
  assert.equal(r.staleCount, 2);
  assert.equal(r.preservedCount, 1);
  assert.throws(() => recomputeConclusions(pre, [{id:"x", dependsOn:["nope"]}], []), /Unknown premise dependency/);
  assert.throws(() => recomputeConclusions(pre, [{dependsOn:[]}], []), /needs an id/);
}

// -------------------------------------------------- evidence discipline
{
  assert.ok(ESTABLISHING_EVIDENCE.includes("independent_measurement"));
  assert.ok(!ESTABLISHING_EVIDENCE.includes("self_report"));
  assert.ok(!ESTABLISHING_EVIDENCE.includes("model_claim"));
  const measurement = {premiseId:"cause", kind:"independent_measurement", ref:"run-42/log", supports:true};
  assert.equal(applyEvidence(pre, [measurement]).events[0].accepted, false);
  const promoted = applyEvidence(pre, [measurement], {verifyEvidence: evidence => evidence.ref === "run-42/log"});
  assert.equal(promoted.premises.find(p => p.id === "cause").status, "verified");
  assert.equal(promoted.events[0].accepted, true);
  const selfReport = applyEvidence(pre, [{premiseId:"cause", kind:"self_report", ref:"model says so", supports:true}]);
  assert.equal(selfReport.premises.find(p => p.id === "cause").status, "unverified",
    "a self-report must not establish a premise");
  assert.equal(selfReport.events[0].accepted, false);
  assert.ok(/does not establish/.test(selfReport.events[0].reason));
  const modelClaim = applyEvidence(pre, [{premiseId:"cause", kind:"model_claim", ref:"chat log", supports:true}]);
  assert.equal(modelClaim.premises.find(p => p.id === "cause").status, "unverified");
  const demoted = applyEvidence(pre, [{premiseId:"fact", kind:"observation", ref:"run-43/log", supports:false}],
    {verifyEvidence: evidence => evidence.ref === "run-43/log" && evidence.supports === false});
  assert.equal(demoted.premises.find(p => p.id === "fact").status, "unverified");
  assert.throws(() => applyEvidence(pre, [{premiseId:"nobody", kind:"observation", ref:"x", supports:true}]), /unknown premise/);
  assert.throws(() => applyEvidence(pre, [{premiseId:"cause", kind:"hearsay", ref:"x", supports:true}]), /Unknown evidence kind/);
  assert.throws(() => applyEvidence(pre, [{premiseId:"cause", kind:"observation", ref:"", supports:true}]), /reference/);
  assert.throws(() => applyEvidence(pre, [{premiseId:"cause", kind:"observation", ref:"x"}]), /supports/);
  assert.ok(EVIDENCE_KINDS.includes("model_claim"));
}

// -------------------------------------------------- outcome verification
{
  assert.notEqual(compareOutcomes({}, {}).verdict, "VERIFIED");
  assert.notEqual(compareOutcomes({unit:"ms"}, {unit:"ms"}).verdict, "VERIFIED");
  assert.equal(compareOutcomes({}, JSON.parse('{"toString":"extra"}')).verdict, "CONTRADICTED");
  const r = compareOutcomes({latency:10, status:"ok"}, {latency:12, status:"ok"}, {tolerance:2});
  assert.equal(r.items[0].verdict, "MATCH");
  assert.equal(r.verdict, "VERIFIED");
  const bad = compareOutcomes({latency:10}, {latency:50}, {tolerance:2});
  assert.equal(bad.items[0].verdict, "MISMATCH");
  assert.equal(bad.verdict, "CONTRADICTED");
  const missing = compareOutcomes({latency:10}, {}, {});
  assert.equal(missing.items[0].verdict, "NOT_OBSERVED");
  assert.equal(missing.verdict, "PARTIALLY_VERIFIED", "an unobserved field is never counted as agreement");
  assert.equal(missing.verified, 0);
  assert.throws(() => compareOutcomes({latency:10, unit:"ms"}, {latency:10, unit:"s"}, {}), /Unit mismatch/);
  const extra = compareOutcomes({a:1}, {a:1, b:2}, {});
  assert.ok(extra.items.some(i => i.verdict === "UNEXPECTED"));
}

// -------------------------------------------------- outcome to next decision
{
  const next = proposeNextDecision({
    premises: pre,
    routes: [first, second],
    conclusions: [
      {id:"c1", statement:"速度改善", dependsOn:["estimate"], value:12, unit:"ms"},
      {id:"c2", statement:"実行成功", dependsOn:["fact"], value:1, unit:"count"}
    ],
    rejectedIds: [],
    outcomes: {
      expected:{latency:10},
      observed:{latency:99},
      premiseByField:{latency:"fact"},
      ref:"run-44"
    }
  }, {verifyOutcomeEvidence: ({item,outcomes}) => item.ref === "run-44#latency" && outcomes.observed.latency === 99});
  assert.equal(next.outcomeVerification.verdict, "CONTRADICTED");
  assert.equal(next.premises.find(p => p.id === "fact").status, "unverified",
    "a contradicted measurement demotes the premise it was tied to");
  assert.ok(next.nextActions.some(a => a.kind === "RECOMPUTE_CONCLUSION" && a.id === "c2"),
    "the conclusion built on the contradicted premise is queued for recomputation");
  assert.ok(!next.nextActions.some(a => a.kind === "RECOMPUTE_CONCLUSION" && a.id === "c1"),
    "the conclusion that does not depend on the contradicted premise is preserved");
  assert.deepEqual(next.demotedIds, ["fact"], "the demoted premise is reported");
  assert.equal(next.conclusions.conclusions.find(c => c.id === "c2").value, null,
    "a conclusion on a demoted premise keeps no value until recomputed");
  assert.equal(next.conclusions.conclusions.find(c => c.id === "c1").value, 12,
    "the unaffected conclusion keeps its recorded value");
  assert.ok(next.nextActions.some(a => a.kind === "PROCEED_REVERSIBLE"),
    "a reversible step that does not depend on the affected premise stays available");
  assert.ok(next.evidenceEvents.every(e => e.accepted === true), "outcome evidence is independent measurement");
}

// -------------------------------------------------- retraction
{
  const rec = {id:"d1", decision:"採用する", authority:"limited"};
  const r = retractDecision(rec, "前提が反証された");
  assert.equal(r.status, "RETRACTED");
  assert.equal(r.authority, "limited", "retraction does not change the recorded authority");
  assert.ok(/no new authority is granted/.test(r.note));
  assert.equal(r.authorityChange, "none");
  assert.throws(() => retractDecision(rec, ""), /reason/);
  assert.throws(() => retractDecision(null, "x"), /record/);
}

// -------------------------------------------------- original inputs untouched
{
  const snapshot = structuredClone(pre);
  propagateContamination(pre, ["cause"]);
  recomputeConclusions(pre, [{id:"c", dependsOn:["fact"], value:1}], ["cause"]);
  applyEvidence(pre, [{premiseId:"cause", kind:"observation", ref:"r", supports:true}]);
  compareOutcomes({a:1}, {a:1}, {});
  proposeNextDecision({premises:pre, routes:opts, conclusions:[], outcomes:null});
  assert.deepEqual(pre, snapshot, "the M3 additions never mutate the caller's premises");
}

console.log("33 decision, contamination, recomputation, evidence and outcome checks PASS");
