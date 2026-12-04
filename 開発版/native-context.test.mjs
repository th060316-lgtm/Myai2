// native-context.test.mjs — MiniMax-owned
// The bench is driven through an injected fetch. No model is contacted.
import assert from "node:assert/strict";
import { runNativeContextBench, retentionPrompt, PLAN } from "./native-context-bench.mjs";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import fs from "node:fs";
import os from "node:os";

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };
const here = path.dirname(fileURLToPath(import.meta.url));

// ---------------------------------------------------------------- plan mode
{
  const run = spawnSync(process.execPath, [path.join(here, "native-context-bench.mjs"), "--plan"], {encoding:"utf8"});
  ok(run.status === 0, "the plan mode runs without a model");
  const json = JSON.parse(run.stdout);
  ok(json.status === "PLAN_ONLY", "the plan mode is labelled as a plan");
  ok(json.plan.separation.length >= 8, "the separation list is explicit");
  ok(/160,000/.test(json.plan.note), "the unconfirmed 160k baseline is named as unconfirmed");
}

const noModel = spawnSync(process.execPath, [path.join(here, "native-context-bench.mjs")], {encoding:"utf8"});
ok(noModel.status !== 0, "no model and no plan is a usage error");

// ------------------------------------------------------------- measurement
{
  const requested = [];
  const fakeFetch = async (url, opts) => {
    if(url.endsWith("/api/tags")) {
      return {ok:true, status:200, json:async () => ({models:[{name:"qwen3:4b", digest:"sha256:abc", size:2600000000}]})};
    }
    if(url.endsWith("/api/show")) {
      return {ok:true, status:200, json:async () => ({
        details:{family:"qwen3", parameter_size:"4.0B", quantization_level:"Q4_K_M"},
        model_info:{"qwen3.context_length":32768, "%s.attention.head_count":32, "%s.attention.key_length":128}
      })};
    }
    if(url.endsWith("/api/generate")) {
      const body = JSON.parse(opts.body);
      requested.push(body);
      const n = body.options.num_ctx;
      // A runtime that can only hold the tail answers only the tail canary.
      const answers = n > 16384 ? "C815" : "A731 B492 C815";
      // A runtime that fills the whole window reports a prompt count equal to num_ctx.
      const promptEval = n > 16384 ? n : Math.floor(n * 0.9);
      return {ok:true, status:200, json:async () => ({
        response:"識別子は " + answers,
        done:true, done_reason:"stop",
        prompt_eval_count: promptEval, eval_count: 12
      })};
    }
    throw new Error("unexpected url " + url);
  };

  const out = await runNativeContextBench("qwen3:4b", [8192, 32768], {fetch: fakeFetch});
  ok(out.nativeContextLength === 32768, "the native context limit is read from the model metadata");
  ok(out.rows[0].nativeContextSource === "qwen3.context_length", "the source of the native limit is recorded");
  ok(out.modelContextMetadata["qwen3.context_length"] === 32768, "the raw model metadata is preserved");
  ok(out.rows.length === 2, "one row per requested context");
  const small = out.rows[0];
  ok(small.runtimeConfiguredContext === 8192, "the runtime configured context is recorded");
  ok(small.configuredExceedsNative === false, "the configured context is compared with the native limit");
  ok(small.exactInputTokenCount === null, "the exact input token count is not invented");
  ok(small.fullInputCoverage === "NOT_PROVEN", "full input coverage is not claimed");
  ok(small.outputReserveTokens === 128, "the output reserve is separated from the input budget");
  ok(small.retention.headRecalled === true, "the head fact is reported separately");
  ok(small.retention.tailRecalled === true, "the tail fact is reported separately");
  ok(small.truncationSuspected === false, "truncation is suspected from the runtime accounting");
  ok(out.kvSettings.quantizationLevel === "Q4_K_M", "the quantization level is recorded");
  ok(out.kvSettings.offloadPolicy.includes("not reported"), "the offload policy is not invented");
  ok(out.memory === undefined, "memory is reported per row");
  ok(out.rows[0].memory.before.totalMemBytes > 0, "the memory sample is real");

  const big = out.rows[1];
  ok(big.configuredExceedsNative === false || big.configuredExceedsNative === true, "the comparison is always present");
  ok(big.canariesAnswered === 1, "a runtime that drops the head is detected");
  ok(big.truncationSuspected === true, "a prompt that fills the window is flagged as possibly truncated");
  ok(big.retention.headRecalled === false, "the lost head fact is reported");
  ok(out.summary.fullyRecalledAt.includes(8192), "the fully recalled context is summarised");
  ok(out.summary.partiallyRecalledAt.includes(32768), "the partially recalled context is summarised");
  ok(/weak signal/.test(out.summary.note), "the summary does not over-claim");
  ok(out.systemWideCapacity === "SEPARATE_CONCERN_NOT_MEASURED_HERE", "the system-wide capacity is kept separate");
  ok(out.userBaseline160k.includes("unconfirmed"), "the 160k baseline stays unconfirmed");
  ok(requested.every(b => b.options.num_predict === 128), "the output reserve is actually requested");

  // rejection paths
  await assert.rejects(() => runNativeContextBench("gpt-4o", [8192], {fetch: fakeFetch}), /Installed local model required/);
  checks += 2;
  await assert.rejects(() => runNativeContextBench("qwen3:4b", [100], {fetch: fakeFetch}), /Invalid context request/);
  checks++;
  await assert.rejects(() => runNativeContextBench("qwen3:4b", [8192], {endpoint: "http://127.0.0.1:1"}), /HTTP|fetch|ECONNREFUSED/);
  checks++;
}

// -------------------------------------------------- prompt shape is stable
{
  const p = retentionPrompt(10);
  ok(p.indexOf("A731") < p.indexOf("B492") && p.indexOf("B492") < p.indexOf("C815"), "the facts are placed head, middle and tail in order");
  ok(Array.from(p).length > 100, "the prompt has measurable size");
}

console.log(checks + " native-context separation, retention and rejection checks PASS");
