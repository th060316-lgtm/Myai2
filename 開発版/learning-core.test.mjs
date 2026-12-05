// learning-core.test.mjs — MiniMax-owned
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  createExperienceStore, splitEvaluationSets, measureImprovement,
  assertNoAuthorityChange, contentKey, EXPERIENCE_KINDS, PROTECTED_KEYS
} from "./learning-core.mjs";

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "myai2-learn-"));

// ------------------------------------------------------------ store basics
{
  const store = createExperienceStore({root:path.join(tmp, "store"), now:() => "2026-12-04T00:00:00Z"});
  const r1 = store.record({
    kind:"execution", statement:"文書を取り込んだ", scope:"document.ingest",
    provenance:{ref:"run-1", kind:"log"}, confidence:0.9,
    premises:[{id:"p1", status:"verified"}], independent:true
  });
  ok(!r1.duplicate, "a new experience is stored");
  ok(r1.entry.id && r1.entry.toolVersion, "the experience carries an id and the tool version");
  const r2 = store.record({
    kind:"execution", statement:"文書を取り込んだ", scope:"document.ingest",
    provenance:{ref:"run-1", kind:"log"}, confidence:0.9,
    premises:[{id:"p1", status:"verified"}], independent:true
  });
  ok(r2.duplicate, "the same experience is not duplicated");
  ok(r2.entry.updateHistory.length === 1, "the repetition is recorded in the update history");
  ok(store.stats().total === 1, "the store holds one active entry");

  store.record({
    kind:"failure", statement:"推論がタイムアウトした", scope:"model.chat",
    provenance:{ref:"run-2", kind:"log"}, premises:[{id:"p2", status:"verified"}]
  });
  store.record({
    kind:"decision", statement:"圧縮方式を採用する", scope:"model.fuse",
    provenance:{ref:"run-3", kind:"log"}, premises:[{id:"p3", status:"verified"}]
  });
  ok(store.byKind("failure").length === 1, "experiences are filterable by kind");
  ok(store.findByPremise("p1").length === 1, "experiences are findable by premise");

  // invalidation keeps the record and records why
  const inv = store.invalidate(r1.entry.id, "前提が反証された");
  ok(inv.updated && inv.entry.invalidated, "an experience can be invalidated");
  ok(inv.entry.updateHistory.some(h => h.change === "INVALIDATED"), "the invalidation is in the update history");
  ok(store.stats().active === 2, "the invalidated entry is no longer active");

  const sup = store.supersede(store.byKind("failure")[0].id, "run-9");
  ok(sup.updated && sup.entry.invalidated, "an experience can be superseded");
  ok(sup.entry.updateHistory.some(h => h.change === "SUPERSEDED"), "the supersession is recorded");

  // validation
  assert.throws(() => store.record({kind:"nonsense", statement:"x", provenance:{ref:"r"}}), /Unknown experience kind/);
  assert.throws(() => store.record({kind:"execution", statement:"  ", provenance:{ref:"r"}}), /statement/);
  assert.throws(() => store.record({kind:"execution", statement:"x", provenance:{ref:""}}), /provenance/);
  assert.throws(() => store.record({kind:"execution", statement:"x", provenance:{ref:"r"}, confidence:2}), /Confidence/);
  assert.throws(() => store.record({kind:"execution", statement:"x", provenance:{ref:"r"}, premises:[{id:"p", status:"maybe"}]}), /status/);
  checks += 6;
}

// ------------------------------------------------------- persistence
{
  const root = path.join(tmp, "persist");
  const store = createExperienceStore({root, now:() => "2026-12-04T00:00:00Z"});
  store.record({kind:"knowledge", statement:"知識項目", provenance:{ref:"k1", kind:"doc"}});
  ok(fs.existsSync(path.join(root, "experiences.jsonl")), "the store is persisted to disk");
  const reloaded = createExperienceStore({root});
  const n = reloaded.load();
  ok(n === 1, "the store reloads from disk");
  ok(reloaded.all()[0].statement === "知識項目", "the reloaded entry keeps its content");
}

// --------------------------------------------------------- contamination
{
  const store = createExperienceStore({now:() => "2026-12-04T00:00:00Z"});
  const base = store.record({
    kind:"execution", statement:"前提に基づく実行", provenance:{ref:"a", kind:"log"},
    premises:[{id:"cause", status:"rejected"}]
  });
  const derived = store.record({
    kind:"decision", statement:"前提に基づく判断", provenance:{ref:"b", kind:"log"},
    dependsOn:[base.entry.id]
  });
  const independent = store.record({
    kind:"observation", statement:"独立した観測", provenance:{ref:"c", kind:"log"},
    premises:[{id:"other", status:"verified"}]
  });
  const c = store.contamination(["cause"]);
  ok(c.directlyAffected.includes(base.entry.id), "the directly affected experience is found");
  ok(c.transitivelyAffected.includes(derived.entry.id), "the dependent experience is found");
  ok(c.preserved.includes(independent.entry.id), "the independent experience is preserved");
  ok(c.preservedCount >= 1, "the preserved count is reported");
  assert.throws(() => store.record({kind:"execution", statement:"x", provenance:{ref:"r"}, evidence:[{kind:"x"}]}), /reference/);
  checks++;
}

// ------------------------------------------------------ authority protection
{
  const clean = assertNoAuthorityChange({policy:"adjust thresholds"});
  ok(clean.accepted, "an ordinary learning proposal is accepted");
  for(const key of PROTECTED_KEYS) {
    const res = assertNoAuthorityChange({policy:"x", [key]:"changed"});
    ok(!res.accepted, "a proposal touching " + key + " is refused");
    ok(res.touched.includes(key), "the refusal names the protected key");
  }
  assert.throws(() => assertNoAuthorityChange(null), /object/);
  checks += 2;
}

// --------------------------------------------------- evaluation separation
{
  const clean = splitEvaluationSets({
    training:[{id:"t1", content:"研修用の例"}],
    evaluation:[{id:"e1", content:"未使用の例"}]
  });
  ok(clean.separation === "CLEAN", "a disjoint set is reported clean");
  ok(clean.leakedCount === 0, "no leak is reported");

  const leaked = splitEvaluationSets({
    training:[{id:"t1", content:"同じ例"}],
    evaluation:[{id:"e1", content:"  同じ例  "}]
  });
  ok(leaked.separation === "LEAKAGE_DETECTED", "a normalised overlap is detected");
  ok(leaked.leakedCount === 1, "the leaked item is counted");
  ok(leaked.cleanEvaluation.length === 0, "the leaked item is removed from the clean set");
  assert.throws(() => splitEvaluationSets({training:"x"}), /arrays/);
  checks++;
}

// ------------------------------------------------------- improvement measure
{
  const unused = [{id:"u1", content:"未使用例1"}, {id:"u2", content:"未使用例2"}];
  const better = measureImprovement({
    before:[{id:"u1", content:"未使用例1", score:1}, {id:"u2", content:"未使用例2", score:0}],
    after:[{id:"u1", content:"未使用例1", score:1}, {id:"u2", content:"未使用例2", score:1}],
    unusedExamples:unused
  });
  ok(better.verdict === "IMPROVED_ON_HELD_OUT", "an improvement is detected");
  ok(better.improved === 1 && better.regressed === 0, "the improvement is counted");
  ok(better.heldOutOnly === true, "the comparison is marked as held-out only");

  const regressed = measureImprovement({
    before:[{id:"u1", content:"未使用例1", score:1}],
    after:[{id:"u1", content:"未使用例1", score:0}],
    unusedExamples:[{id:"u1", content:"未使用例1"}]
  });
  ok(regressed.verdict === "REGRESSION_ON_HELD_OUT", "a regression is detected");
  ok(regressed.regressionDetected === true, "the regression is flagged");

  const incomparable = measureImprovement({before:[], after:[], unusedExamples:[]});
  ok(incomparable.verdict === "NOT_COMPARABLE", "an empty comparison is not comparable");

  const incomplete = measureImprovement({
    before:[{id:"u1", content:"未使用例1", score:1}], after:[], unusedExamples:[{id:"u1", content:"未使用例1"}]
  });
  ok(incomplete.examples === 1 && incomplete.scored === 0, "a missing result is not scored");
  assert.throws(() => measureImprovement({before:"x"}), /arrays/);
  checks++;
}

ok(EXPERIENCE_KINDS.includes("success_condition"), "success conditions are a recorded kind");
ok(EXPERIENCE_KINDS.includes("failure_condition"), "failure conditions are a recorded kind");
ok(contentKey("A  b") === contentKey("a b"), "content keys normalise whitespace and case");

fs.rmSync(tmp, {recursive:true, force:true});
console.log(checks + " learning-core store, contamination, authority and separation checks PASS");
