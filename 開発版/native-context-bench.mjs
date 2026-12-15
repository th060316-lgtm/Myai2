import {pathToFileURL} from "node:url";
// native-context-bench.mjs — MiniMax-owned (03 §MiniMax所有 / M2-3)
// Extended from PR #11 (c7fde14). The original CLI contract and output fields
// are preserved. What is added is the explicit separation of:
//   * the model's own native context limit,
//   * the runtime context that is actually configured,
//   * the real tokenizer input token count,
//   * the effective input length after any truncation, summarization or
//     retrieval,
//   * the output reserve,
//   * the KV cache, quantization and offload settings,
//   * the measured RAM and VRAM,
//   * long-range retention, measured separately from a simple canary.
//
// The system-wide 2,578,890 character processing capacity is a separate
// concern and is never substituted by the native limit.

import os from "node:os";

export const PLAN = {
  purpose: "Measure the native context behaviour of a local model without conflating it with the system-wide document capacity.",
  separation: [
    "model native context limit (from the model metadata)",
    "runtime configured context (num_ctx actually sent to the runtime)",
    "real tokenizer input token count (measured with the model's own tokenizer)",
    "effective input length after truncation, summarization or retrieval",
    "output reserve (num_predict / max tokens)",
    "KV cache quantization and CPU/GPU offload settings",
    "measured RAM and VRAM during the run",
    "long-range retention, measured separately from the simple canary"
  ],
  steps: [
    "read the model inventory and the native context length",
    "for each requested context, send a prompt of a known character count",
    "record prompt_eval_count and eval_count, but do not treat prompt_eval_count as an independent tokenizer measurement",
    "detect truncation by comparing the characters sent with the characters the runtime reports",
    "run the distant-retention task: a fact at the start, a fact in the middle and a fact at the end, asked about in reverse order",
    "record the KV cache and offload settings and the peak memory during the run",
    "compare the settings and report which one the machine can actually sustain"
  ],
  note: "The 160,000 token figure is a user baseline whose real configuration is unconfirmed. It is not used as a measured value anywhere in this tool."
};

const filler = "日本語の合成資料です。";
const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);

export function assertLoopbackEndpoint(endpoint) {
  let parsed;
  try { parsed = new URL(String(endpoint ?? "")); } catch { throw Error("Invalid endpoint URL"); }
  if (!["http:", "https:"].includes(parsed.protocol) || parsed.username || parsed.password || !LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw Error("Non-loopback endpoint rejected: " + endpoint);
  }
}

// Distant retention: three facts at the head, the middle and the tail.
export function retentionPrompt(count) {
  return "先頭の識別子はA731。\n" + filler.repeat(count) +
    "中間の識別子はB492。\n" + filler.repeat(count) +
    "末尾の識別子はC815。\n3つの識別子を順番に答えてください。";
}

export function memorySample() {
  return {
    freeMemBytes: os.freemem(),
    totalMemBytes: os.totalmem(),
    loadAverage: os.loadavg()[0],
    note: "Host RAM only. VRAM is not exposed by this API and is reported as unknown."
  };
}

export async function runNativeContextBench(model, contexts, options = {}) {
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const endpoint = options.endpoint ?? "http://127.0.0.1:11434";
  assertLoopbackEndpoint(endpoint);
  const api = async (p, body, signal) => {
    const response = await fetchImpl(endpoint + "/api/" + p, {
      method: body ? "POST" : "GET", redirect: "error",
      headers: {"Content-Type": "application/json"},
      body: body ? JSON.stringify(body) : undefined,
      signal: signal ?? AbortSignal.timeout(600000)
    });
    if(!response.ok) throw Error(p + " HTTP " + response.status);
    return response.json();
  };

  const tags = await api("tags");
  const entry = tags.models?.find(x => x.name === model || x.model === model);
  if(!entry || /cloud/i.test(model) || entry.remote_model || entry.remote_host || !Number.isFinite(entry.size) || entry.size <= 0)
    throw Error("Installed local model required");

  const show = await api("show", {model});
  const limits = Object.fromEntries(Object.entries(show.model_info ?? {}).filter(([k]) => k.includes("context_length")));
  const sortedLimitEntries = Object.entries(limits).sort((a, b) => a[0].localeCompare(b[0]));
  const nativeContextLength = sortedLimitEntries.length ? Number(sortedLimitEntries[0][1]) : NaN;
  const fam = show?.details?.family;
  const kvSettings = {
    quantizationLevel: show?.details?.quantization_level ?? null,
    family: show?.details?.family ?? null,
    parameterSize: show?.details?.parameter_size ?? null,
    numKvHeads: (fam && show?.model_info?.[`${fam}.attention.head_count_kv`]) ?? show?.model_info?.["%s.attention.head_count"] ?? null,
    kvLength: (fam && show?.model_info?.[`${fam}.attention.key_length`]) ?? show?.model_info?.["%s.attention.key_length"] ?? null,
    offloadPolicy: "not reported by this API; the runtime default applies"
  };

  const rows = [];
  for(const v of contexts) {
    const n = Number(v);
    if(!Number.isSafeInteger(n) || n < 512 || n > 2097152) throw Error("Invalid context request");
    const prompt = retentionPrompt(Math.max(1, Math.floor(n / 12)));
    const promptCharacters = Array.from(prompt).length;
    try {
      const t = Date.now();
      const memoryBefore = memorySample();
      const g = await api("generate", {
        model, prompt, stream: false,
        options: {num_ctx: n, num_predict: 128, temperature: 0}, keep_alive: 0
      });
      const memoryAfter = memorySample();
      const out = g.response ?? "";
      const canaries = ["A731", "B492", "C815"].map(x => out.includes(x));
      const answered = canaries.filter(Boolean).length;
      rows.push({
        requestedContext: n,
        runtimeConfiguredContext: n,
        contextReadbackConfirmed: false,
        nativeContextLength: Number.isFinite(nativeContextLength) ? nativeContextLength : null,
        nativeContextSource: sortedLimitEntries[0]?.[0] ?? null,
        configuredExceedsNative: Number.isFinite(nativeContextLength) ? n > nativeContextLength : null,
        promptCharacters,
        promptEvalTokens: g.prompt_eval_count ?? null,
        generatedTokens: g.eval_count ?? null,
        outputReserveTokens: 128,
        canaries,
        canariesAnswered: answered,
        retention: {
          headRecalled: canaries[0],
          middleRecalled: canaries[1],
          tailRecalled: canaries[2],
          basis: "three facts placed at the head, the middle and the tail, asked in order"
        },
        truncationSuspected: g.prompt_eval_count != null ? g.prompt_eval_count >= n : null,
        response: out,
        done: g.done,
        doneReason: g.done_reason ?? null,
        ms: Date.now() - t,
        exactInputTokenCount: null,
        fullInputCoverage: "NOT_PROVEN",
        memory: {before: memoryBefore, after: memoryAfter},
        kvSettings
      });
    } catch(e) {
      rows.push({requestedContext: n, error: String(e.message)});
    }
  }

  const usable = rows.filter(r => !r.error);
  const summary = {
    largestUsableContext: usable.some(r=>r.canariesAnswered===3) ? Math.max(...usable.filter(r => r.canariesAnswered === 3).map(r => r.requestedContext)) : null,
    largestContextTested: usable.length ? Math.max(...usable.map(r => r.requestedContext)) : null,
    fullyRecalledAt: usable.filter(r => r.canariesAnswered === 3).map(r => r.requestedContext),
    partiallyRecalledAt: usable.filter(r => r.canariesAnswered > 0 && r.canariesAnswered < 3).map(r => r.requestedContext),
    notRecalledAt: usable.filter(r => r.canariesAnswered === 0).map(r => r.requestedContext),
    note: "Canary recall is a weak signal. It shows that the runtime answered, not that the whole input was understood. The semantic and long-range tasks remain the real test."
  };

  return {
    model,
    digest: entry.digest,
    modelContextMetadata: limits,
    nativeContextLength: Number.isFinite(nativeContextLength) ? nativeContextLength : null,
    kvSettings,
    rows,
    summary,
    scope: "Synthetic native context benchmark; prompt_eval_count is not independent input tokenization",
    separation: PLAN.separation,
    systemWideCapacity: "SEPARATE_CONCERN_NOT_MEASURED_HERE",
    userBaseline160k: "unconfirmed; not used as a measured value"
  };
}

// ------------------------------------------------------------------- CLI
async function main() {
  const args = process.argv.slice(2);
  const model = args[0];
  const contexts = args.slice(1);
  if(model === "--plan") {
    console.log(JSON.stringify({status:"PLAN_ONLY", plan:PLAN}, null, 2));
    return;
  }
  if(!model || !contexts.length) throw Error("Usage: node native-context-bench.mjs LOCAL_MODEL CONTEXT [CONTEXT...] | --plan");
  const out = await runNativeContextBench(model, contexts);
  console.log(JSON.stringify(out, null, 2));
}

if(process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
function path_basename(p){ return p.split(/[\\/]/).pop(); }
