// intelligence-provider.test.mjs — MiniMax-owned
// Contract test for 03 §3 共有API against an independent mock host.
// The mock host is a fixture, not a product. Grok's own host is expected to
// satisfy the same contract.

import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createIntelligenceProvider } from "./intelligence-provider.mjs";
import { makeDocx, buildSyntheticCorpus } from "./fixtures.mjs";

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "myai2-provider-"));
const storageRoot = path.join(tmp, "storage");
fs.mkdirSync(storageRoot, {recursive:true});

const ledger = [];
const calls = { authorize:0, recordEvidence:0, runModel:0, runCapability:0 };

function makeHost(overrides = {}) {
 return {
   workspaceRoot:tmp,
   storageRoot,
   authorize: async ({operationId, input, context}) => {
     calls.authorize++;
     if(context && context.authority === "denied") return {allowed:false, reason:"test denial", scope:"none"};
     return {allowed:true, reason:"fixture grant", scope:"fixture"};
   },
   recordEvidence: async (entry) => {
     calls.recordEvidence++;
     ledger.push(entry);
     return "evidence-" + ledger.length;
   },
   runModel: async (request) => {
     calls.runModel++;
     return {
       status:"SUCCEEDED",
       message:"fixture answer for " + request.model,
       modelIdentity:{backend:request.backend ?? "ollama", requestedModel:request.model, resolvedModel:request.model, digest:"fixture-digest", provenance:"fixture"},
       settings:request.options ?? {},
       measurements:{elapsedMs:1, promptTokens:10, completionTokens:5, totalTokens:15},
       evidence:[{kind:"model_output", statement:"fixture model text"}],
       unresolved:[]
     };
   },
   ...overrides
 };
}

const context = {
 ids:{project:1, longTerm:3, major:7, medium:99, small:"m40-intel-001"},
 snapshot:"fixture-snapshot",
 head:"045e6f6",
 authority:"fixture",
 requestId:"req-0001"
};

// ------------------------------------------------- initialization is inert
{
  const before = fs.readdirSync(storageRoot);
  const p = createIntelligenceProvider(makeHost());
  ok(fs.readdirSync(storageRoot).length === before.length, "construction writes nothing");
  ok(typeof p.listOperations === "function" && typeof p.execute === "function",
    "the provider exposes listOperations and execute");
  ok(p.router && typeof p.router.listModels === "function" && typeof p.router.runModel === "function",
    "the provider also exposes the local model router for the host to wire");
}

// ------------------------------------------------------------ listOperations
{
  const p = createIntelligenceProvider(makeHost());
  const ops = p.listOperations();
  ok(Array.isArray(ops) && ops.length >= 12, "at least twelve operations are exposed");
  const ids = ops.map(o => o.id);
  ok(new Set(ids).size === ids.length, "operation ids are unique");
  for(const expected of ["document.ingest","document.analyze","document.compare","document.edit","document.qa",
                          "model.inventory","model.chat","model.nativeContext","model.fuse","model.evaluate",
                          "learning.reassess","learning.evaluate"]) {
    ok(ids.includes(expected), "operation " + expected + " is exposed");
  }
  for(const o of ops) {
    ok(typeof o.description === "string" && o.description.length > 10, o.id + " has a description");
    ok(o.inputSchema && o.inputSchema.type === "object", o.id + " declares a JSON Schema object");
    ok(["read","local_compute","local_write","external_action"].includes(o.mode), o.id + " declares a capability mode");
    ok(Array.isArray(o.requirements) && o.requirements.length > 0, o.id + " declares its requirements");
  }
}

// --------------------------------------------------------------- execute shape
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({operationId:"nope.unknown", input:{}, context});
  ok(res.status === "FAILED", "an unknown operation fails");
  ok(res.error === "unknown operation");
  ok(Array.isArray(res.evidence) && res.evidence.length > 0, "a failure still produces evidence");
  ok(res.artifacts.length === 0 && res.unresolved.length > 0 && res.resume === null,
    "a failure carries no artifact and no resume key");

  const bad = await p.execute({operationId:"document.qa", input:{context}, context});
  ok(bad.status === "FAILED", "a schema violation fails");
  ok(bad.unresolved.some(u => /question/.test(u)), "the schema error names the missing field");
}

// ------------------------------------------------------------ authority is the host's
{
  const p = createIntelligenceProvider(makeHost());
  const denied = await p.execute({
    operationId:"document.ingest", input:{text:"x"}, context:{...context, authority:"denied"}
  });
  ok(denied.status === "BLOCKED", "the host can block an operation");
  ok(denied.unresolved.length > 0, "a block explains itself");
  ok(denied.result === null, "a blocked operation returns no result");

  const noAuth = createIntelligenceProvider({...makeHost(), authorize: undefined});
  const res = await noAuth.execute({operationId:"model.inventory", input:{}, context});
  ok(res.status === "BLOCKED" && res.unresolved.some(e => /authority was not checked/.test(e)),
    "a missing authorize function is reported, not silently assumed");
}

// ----------------------------------------------------------- document.ingest
let documentId = null;
{
  const p = createIntelligenceProvider(makeHost());
  const corpus = buildSyntheticCorpus({totalCharacters:50000});
  const res = await p.execute({
    operationId:"document.ingest", input:{text:corpus.text, chunkCharacters:8000}, context
  });
  ok(res.status === "SUCCEEDED", "ingest succeeds: " + JSON.stringify(res.unresolved));
  ok(res.result.characters === corpus.characters, "the ingested character count is measured");
  ok(res.result.coverage === "EXACT_TEXT_PARTITION", "coverage is asserted");
  ok(res.result.semanticCompleteness === "NOT_VERIFIED", "ingest does not claim semantic understanding");
  ok(res.artifacts.length >= 2, "ingest produces artifacts");
  for(const a of res.artifacts) {
    ok(a.path.startsWith(storageRoot), "artifact stays inside storageRoot");
    ok(a.sha256 && a.type, "artifact records a hash and a type");
    ok(fs.existsSync(a.path), "artifact exists on disk");
  }
  ok(res.resume && res.resume.tokenSha256, "ingest returns a resume token");
  documentId = res.result.documentId;

  const ledgerEntry = ledger.find(e => e.operationId === "document.ingest");
  ok(ledgerEntry && ledgerEntry.ledgerId, "the evidence entry was recorded in the host ledger");
  ok(ledgerEntry.ids && ledgerEntry.ids.major === 7, "the ledger keeps the host context ids");
}

// ------------------------------------------------------------ document.analyze
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({operationId:"document.analyze", input:{documentId, task:"all"}, context});
  ok(res.status === "SUCCEEDED", "analyze succeeds");
  ok(res.result.conditions.length > 0, "conditions are located in the ingested document");
  ok(res.result.causal.length > 0, "causal links are located");
  ok(res.result.basis === "DETERMINISTIC_FULL_SCAN", "the analysis declares its basis");
}

// --------------------------------------------------------- document.compare
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({
    operationId:"document.compare",
    input:{a:{text:"第一行\n\n第二行\n"}, b:{text:"第一行\n\n変更行\n"}},
    context
  });
  ok(res.status === "SUCCEEDED", "compare succeeds");
  ok(res.result.diff.some(d => d.op === "added"), "compare reports the added block");
}

// ------------------------------------------------------------ document.edit
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({
    operationId:"document.edit",
    input:{text:"第一段落です。\n第二段落です。\n", edits:[{find:"第一段落", replacement:"改訂"}], outputPath:"edited/out.txt"},
    context
  });
  ok(res.status === "SUCCEEDED", "edit succeeds");
  ok(res.result.applied === 1 && res.result.changed === true, "edit reports the change");
  ok(res.artifacts.some(a => a.path.startsWith(storageRoot)), "the edited artifact stays inside storageRoot");
  ok(fs.readFileSync(path.join(storageRoot, "edited/out.txt"), "utf8").includes("改訂"), "the edited file is written");

  const escaping = await p.execute({
    operationId:"document.edit",
    input:{text:"x", edits:[{find:"x", replacement:"y"}], outputPath:"../../escape.txt"},
    context
  });
  ok(escaping.status === "FAILED", "an output path outside storageRoot is refused");
  ok(!fs.existsSync(path.join(tmp, "escape.txt")), "nothing is written outside the storage root");
}

// -------------------------------------------------------------- document.qa
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({
    operationId:"document.qa", input:{documentId, question:"S003-F005 の値", topN:1}, context
  });
  ok(res.status === "SUCCEEDED", "qa succeeds");
  ok(res.result.quotes.length > 0 && res.result.quotes[0].quote.includes("S003-F005"),
    "the answer quotes the source");
  ok(res.result.answerBasis === "EXTRACTIVE_FROM_SOURCE", "the answer declares its basis");
}

// ----------------------------------------------------------- model.inventory
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({operationId:"model.inventory", input:{}, context});
  ok(["SUCCEEDED","UNVERIFIED","FAILED"].includes(res.status), "inventory returns a defined status");
  ok(res.result.backends.every(b => b.endpoint.startsWith("http://127.0.0.1") || b.endpoint.startsWith("http://localhost")),
    "only loopback endpoints are probed");
  ok(res.evidence.some(e => e.verdict === "NOT_TESTED"), "inventory does not claim model quality");
}

// --------------------------------------------------------------- model.chat
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({
    operationId:"model.chat", input:{model:"qwen3:4b", messages:[{role:"user", content:"hi"}], options:{num_ctx:8192}}, context
  });
  ok(res.status === "SUCCEEDED", "chat succeeds through the host model path");
  ok(res.result.transport === "host.runModel", "the host model path is used");
  ok(res.result.modelIdentity.digest === "fixture-digest", "the model identity is reported");
  ok(res.evidence.some(e => e.kind === "model_output"), "the model text is labelled separately");
  ok(res.evidence.some(e => e.kind === "host_verification"), "the host verification is labelled separately");
  ok(res.evidence.some(e => e.verdict === "NOT_TESTED"), "the response does not claim quality");
  ok(calls.runModel === 1, "the host model path was called once");
}

// ------------------------------------------------------- cloud is not a default
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({
    operationId:"model.chat", input:{model:"gpt-4o-mini", messages:[]}, context
  });
  ok(res.status === "BLOCKED", "a cloud-only model identifier is blocked");
  ok(res.unresolved.length > 0, "the block explains itself");
  ok(calls.runModel === 1, "no request was sent for the cloud-only identifier");
}

// ------------------------------------------------------- model.nativeContext
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({operationId:"model.nativeContext", input:{planOnly:true}, context});
  ok(res.status === "NOT_RUN", "a plan is explicitly NOT_RUN");
  ok(res.result.separation.length >= 6, "the native and system limits are separated");
  ok(res.resume && res.resume.key, "an outstanding measurement is resumable");
  ok(res.evidence.some(e => e.verdict === "NOT_RUN"), "the plan is not presented as a measurement");
}

// -------------------------------------------------------------- model.fuse
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({operationId:"model.fuse", input:{ratio:0.5}, context});
  ok(res.status === "NOT_RUN", "a fusion without real checkpoints is NOT_RUN");
  ok(/not a model fusion/.test(res.result.reason), "the result refuses to pass a fixture off as a fusion");
  ok(res.resume && res.resume.position === "awaiting checkpoints", "the outstanding fusion is resumable");
}

// --------------------------------------------------------- model.evaluate
{
  const p = createIntelligenceProvider(makeHost());
  const tasks = [
    {id:"t1", scorer:"exact_match", expected:"4"},
    {id:"t2", scorer:"contains_all", mustContain:["日本語","数値"]}
  ];
  const res = await p.execute({
    operationId:"model.evaluate",
    input:{
      candidates:[{id:"baseline", kind:"baseline"}, {id:"candidate", kind:"fused"}],
      tasks,
      runCandidate: async ({candidate}) => ({
        output: candidate.id === "baseline" ? "3" : "4 日本語 数値",
        measurements:{elapsedMs:2}
      })
    },
    context
  });
  ok(res.status === "SUCCEEDED", "evaluation succeeds");
  ok(res.result.results.length === 2, "both candidates are scored");
  ok(res.result.results.find(r => r.id === "candidate").objectiveScore >
     res.result.results.find(r => r.id === "baseline").objectiveScore, "the better candidate scores higher");
  ok(res.result.results.find(r => r.id === "candidate").objectiveScore === 0.5, "the candidate scores 1 on one task and 0 on the other");
  ok(res.result.comparison.comparisons.find(c => c.id === "candidate").verdict === "ABOVE_BASELINE",
    "the improvement is measured against the baseline");
  ok(res.result.results.every(r => r.subjective.status === "NOT_SCORED_HERE"), "subjective quality stays separate");
}

// -------------------------------------------------------- learning.reassess
{
  const p = createIntelligenceProvider(makeHost({verifyOutcomeEvidence:({item,outcomes})=>item.ref==='run-1#latency'&&outcomes.observed.latency===99}));
  const request = {
    operationId:"learning.reassess",
    input:{
      premises:[{id:"p1", statement:"前提", status:"verified", evidenceRef:"log", dependsOn:[]}],
      routes:[{id:"r1", kind:"modify", reason:"修正", reversible:true, status:"candidate", metrics:{}}],
      conclusions:[{id:"c1", statement:"結論", dependsOn:["p1"], value:1, unit:"count"}],
      outcomes:{expected:{latency:10}, observed:{latency:99}, premiseByField:{latency:"p1"}, ref:"run-1"}
    },
    context
  };
  const res=await p.execute(request);
  const untrusted=await createIntelligenceProvider(makeHost()).execute(request);
  ok(untrusted.result.demotedIds.length===0,"model-supplied independent evidence is advisory only");
  ok(res.status === "SUCCEEDED", "reassessment succeeds");
  ok(res.result.outcomeVerification.verdict === "CONTRADICTED", "the outcome is verified first");
  ok(res.result.demotedIds.includes("p1"), "the contradicted premise is demoted");
  ok(res.result.nextActions.some(a => a.kind === "RECOMPUTE_CONCLUSION"), "the dependent conclusion is queued");
  ok(res.evidence.some(e => e.verdict === "NO_AUTHORITY_CHANGE"), "the operation grants no authority");
}

// -------------------------------------------------------- learning.evaluate
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({
    operationId:"learning.evaluate",
    input:{
      training:[{id:"tr1", content:"同じ内容"}],
      evaluation:[{id:"ev1", content:"同じ内容"}],
      before:[{id:"ev1", content:"同じ内容", score:1}],
      after:[{id:"ev1", content:"同じ内容", score:2}],
      unusedExamples:[{id:"ev1", content:"同じ内容"}]
    },
    context
  });
  ok(res.status === "PARTIAL", "a leaked evaluation set is not reported as clean");
  ok(res.result.separation.leakedCount === 1, "the leak is detected");
  ok(res.result.improvement.verdict === "IMPROVED_ON_HELD_OUT", "the held-out comparison is still reported");
  ok(res.result.policyCheck.accepted === true, "a learning proposal that touches nothing protected is accepted");
}

// ------------------------------------------- the host capability gate is used
{
  const host = makeHost();
  host.capabilities = ["model.inventory"];
  host.runCapability = async ({capabilityId, input, context}) => {
    calls.runCapability++;
    return {status:"SUCCEEDED", result:{gated:true, capabilityId}};
  };
  const p = createIntelligenceProvider(host);
  const res = await p.execute({operationId:"model.inventory", input:{}, context});
  ok(calls.runCapability === 1, "the host capability gate was used");
  ok(res.result.gated === true, "the gated result is returned");
  ok(res.evidence.some(e => e.executionPath === "host.runCapability"), "the delegated path is recorded");
}

// --------------------------------------------------------- error is not success
{
  const p = createIntelligenceProvider(makeHost());
  const res = await p.execute({
    operationId:"document.ingest", input:{text:""}, context
  });
  ok(res.status === "SUCCEEDED" || res.status === "FAILED", "an empty document is handled deterministically");
  if(res.status === "FAILED") ok(res.result === null, "a failed operation carries no result");
}

fs.rmSync(tmp, {recursive:true, force:true});
console.log(checks + " intelligence-provider contract checks PASS");
