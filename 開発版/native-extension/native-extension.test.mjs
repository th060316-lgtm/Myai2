// native-extension.test.mjs
// Self-contained test & fixture verification for native-extension-core.mjs.
// Uses an injected fetch and mock tokenizer; no network or external model required.

import assert from "node:assert/strict";
import {
  isStrictLoopbackUrl,
  isCloudOnlyModelId,
  extractContextMetadata,
  buildInputAccounting,
  estimateResourceDemandForProfile,
  buildMultiAxisEvaluationSuite,
  scoreMultiAxisTask,
  createNativeExtensionController
} from "./native-extension-core.mjs";

let passed = 0;
function check(cond, msg) {
  assert.ok(cond, msg);
  passed++;
}

// 1. Loopback & cloud model guardrails
check(isStrictLoopbackUrl("http://127.0.0.1:11434") === true, "127.0.0.1 is loopback");
check(isStrictLoopbackUrl("http://localhost:11434") === true, "localhost is loopback");
check(isStrictLoopbackUrl("http://192.168.1.50:11434") === false, "LAN IP is rejected");
check(isStrictLoopbackUrl("https://api.example.com/v1") === false, "public URL is rejected");
check(isCloudOnlyModelId("gpt-4o") === true, "gpt-4o flagged as cloud-only");
check(isCloudOnlyModelId("qwen3:4b") === false, "qwen3:4b not flagged as cloud-only");

// 2. Metadata extraction & #38 resource demand estimation
const meta = extractContextMetadata({
  "qwen3.context_length": 32768,
  "qwen3.block_count": 36,
  "qwen3.attention.head_count_kv": 8,
  "qwen3.attention.key_length": 128
});
check(meta.primaryContextLength === 32768, "primaryContextLength extracted");
check(meta.primarySource === "model_info.qwen3.context_length", "primarySource recorded");

const demand = estimateResourceDemandForProfile(
  { id: "p-32k", targetContextTokens: 32768, positionExtensionMode: "yarn-candidate", kvCompressionMode: "q8_0" },
  { numLayers: 36, numKvHeads: 8, headDim: 128, weightBytes: 2_600_000_000 }
);
check(demand.resourceDemand.length === 4, "4 resource demand items emitted");
check(demand.resourceDemand[0].bytes === 2 * 36 * 8 * 128 * 32768 * 2, "KV cache byte formula accurate");
check(demand.resourceDemand[0].estimateOrMeasured === "ESTIMATE", "KV cache marked as ESTIMATE");

// 3. Exact vs estimated input accounting & truncation detection
const estAcc = buildInputAccounting({
  sourceText: "先頭の識別子はA731。末尾の識別子はC815。",
  outputReserveTokens: 256,
  configuredContextTokens: 8192
});
check(estAcc.exactInputTokens === null, "exactInputTokens null without tokenizer");
check(estAcc.tokenBasis === "ESTIMATE_ONLY_NOT_EXACT", "estimate basis clearly marked");
check(estAcc.truncationOrLossSuspected === false, "no truncation suspected for small prompt");

const exactAcc = buildInputAccounting({
  sourceText: "A".repeat(500),
  renderedPrompt: "A".repeat(500),
  outputReserveTokens: 128,
  configuredContextTokens: 200,
  exactTokenizer: {
    tokenizerId: "fixture-tok-v1",
    tokenizerSha256: "0".repeat(64),
    modelDigest: "sha256:fixture",
    templateSha256: "1".repeat(64),
    count: (s) => Math.ceil(s.length / 4)
  }
});
check(exactAcc.tokenBasis === "EXACT_TOKENIZER", "exact tokenizer basis used");
check(exactAcc.truncationOrLossSuspected === true, "truncation detected when input+reserve exceeds num_ctx");

// 4. Multi-axis suite & scoring (without leaking answers in prompt)
const suite = buildMultiAxisEvaluationSuite({ lengths: [512], seeds: [101] });
check(suite.length === 7, "7 tasks per seed/length combination covering all required axes");
const refusalTask = suite.find((t) => t.axis === "refusal_unknown_input");
check(!refusalTask.prompt.includes("記載なし"), "refusal answer not leaked into prompt");
check(scoreMultiAxisTask(refusalTask, "記載なし").score === 1, "refusal scored 1 on proper refusal");
check(scoreMultiAxisTask(refusalTask, "15%です").score === 0, "hallucinated answer scored 0");

// 5. Controller opt-in, apply, measurement, and rollback with mock fetch
const calls = [];
const mockFetch = async (url, init) => {
  calls.push({ url, body: init?.body ? JSON.parse(init.body) : null });
  if (url.endsWith("/api/tags")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({ models: [{ name: "local-test:4b", digest: "sha256:test", size: 2_500_000_000 }] })
    };
  }
  if (url.endsWith("/api/show")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        details: { family: "qwen3", block_count: 32 },
        model_info: {
          "qwen3.context_length": 8192,
          "qwen3.attention.head_count_kv": 8,
          "qwen3.attention.key_length": 128
        },
        template: "{{ .Prompt }}"
      })
    };
  }
  if (url.endsWith("/api/generate")) {
    return {
      ok: true,
      status: 200,
      json: async () => ({
        response: "fixture-response",
        done: true,
        done_reason: "stop",
        prompt_eval_count: 120,
        eval_count: 16
      })
    };
  }
  throw new Error(`Unexpected URL: ${url}`);
};

const ctrl = createNativeExtensionController({
  endpoint: "http://127.0.0.1:11434",
  fetchImpl: mockFetch,
  timeoutMs: 5000,
  exactTokenizer: {
    tokenizerId: "mock-tok",
    tokenizerSha256: "f".repeat(64),
    modelDigest: "sha256:test",
    templateSha256: "e".repeat(64),
    count: (s) => Array.from(s).length
  }
});

const blockedNoOptIn = await ctrl.applyProfileAndRun({
  optIn: false,
  modelId: "local-test:4b",
  targetContextTokens: 16384,
  prompt: "hello"
});
check(blockedNoOptIn.status === "NOT_APPLIED_OPT_IN_REQUIRED", "optIn false blocks application");
check(blockedNoOptIn.nativeExtensionProven === false, "nativeExtensionProven false");

await assert.rejects(ctrl.applyProfileAndRun({optIn:true,modelId:'local-test:4b',targetContextTokens:16384,positionExtensionMode:'yarn-candidate'}),/no verified Ollama mapping/);
const runOut = await ctrl.applyProfileAndRun({
  optIn: true,
  modelId: "local-test:4b",
  targetContextTokens: 16384,
  outputReserveTokens: 256,
  positionExtensionMode: "none",
  prompt: "先頭の識別子はA731。末尾の識別子はC815。"
});
check(runOut.status === "COMPLETED_MEASUREMENT_ONLY", "status explicitly marked as measurement only");
check(runOut.nativeExtensionProven === false, "single run never self-certifies nativeExtensionProven");
check(runOut.inputAccounting.tokenBasis === "ESTIMATE_ONLY_RUNTIME_TEMPLATE_UNKNOWN", "runtime template is not counted as exact");
check(ctrl.getActiveProfile()?.targetContextTokens === 16384, "active profile recorded");

const rb = ctrl.rollbackProfile();
check(rb.status === "ROLLED_BACK" && rb.restoredProfile === null, "rollback restores prior profile state");
check(calls.some((c) => c.url.endsWith("/api/generate") && c.body?.options?.num_ctx === 16384), "num_ctx sent to generate");
const sent = await ctrl.applyProfileAndRun({optIn:true,modelId:'local-test:4b',targetContextTokens:8192,
 historyMessages:[{role:'user',content:'prior context'}],attachments:[{id:'a',text:'source attachment'}],prompt:'question'});
check(calls.at(-1).body.prompt.includes('prior context')&&calls.at(-1).body.prompt.includes('source attachment'), 'accounted history and attachments transmitted');
check(sent.inputAccounting.runtimeTemplateReadback==='UNKNOWN', 'runtime template remains unknown');

console.log(`${passed} native-extension assertions PASS with fixture transport and tokenizer; real runtime extension NOT_RUN`);

