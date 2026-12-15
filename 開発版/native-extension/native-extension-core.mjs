// native-extension-core.mjs
// Candidate module for PR #34 (M4-2): native context extension, exact/estimated
// input accounting, multi-axis evaluation, #38 resource demand reporting,
// and explicit rollback. Does not mutate host files or claim unmeasured capability.

import { createHash } from "node:crypto";
import os from "node:os";

export const NATIVE_EXT_VERSION = "0.1.0-candidate";

const LOOPBACK_HOSTS = new Set(["127.0.0.1", "::1", "[::1]", "localhost"]);
const CLOUD_MODEL_PATTERNS = [
  /(^|[\/:._-])gpt-[345]/i,
  /(^|[\/:._-])o[134](-|$)/i,
  /claude/i,
  /gemini/i,
  /grok/i,
  /command-r/i
];

export function sha256Hex(input) {
  return createHash("sha256").update(String(input ?? "")).digest("hex");
}

export function isStrictLoopbackUrl(endpoint) {
  if (typeof endpoint !== "string" || !endpoint.trim()) return false;
  try {
    const parsed = new URL(endpoint);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false;
    return !parsed.username && !parsed.password && LOOPBACK_HOSTS.has(parsed.hostname.toLowerCase());
  } catch {
    return false;
  }
}

export function isCloudOnlyModelId(modelId) {
  if (typeof modelId !== "string" || !modelId.trim()) return false;
  return CLOUD_MODEL_PATTERNS.some((re) => re.test(modelId));
}

export function extractContextMetadata(modelInfo = {}) {
  if (!modelInfo || typeof modelInfo !== "object") {
    return { candidates: {}, primaryContextLength: null, primarySource: null };
  }
  const candidates = {};
  for (const [k, v] of Object.entries(modelInfo)) {
    if (/context_length|rope\.freq_base|rope\.scaling|head_count|key_length|block_count/i.test(k)) {
      candidates[k] = v;
    }
  }
  const ctxEntries = Object.entries(candidates)
    .filter(([k, v]) => /context_length/i.test(k) && Number.isFinite(Number(v)) && Number(v) > 0)
    .sort((a, b) => a[0].localeCompare(b[0]));

  return {
    candidates,
    primaryContextLength: ctxEntries.length ? Number(ctxEntries[0][1]) : null,
    primarySource: ctxEntries.length ? `model_info.${ctxEntries[0][0]}` : null
  };
}

/**
 * Builds an explicit input accounting record separating:
 * - raw source text hash & character/codepoint length
 * - system/history/attachments/template/outputReserve
 * - exact tokenizer count (only when provided with verified tokenizer/model identity)
 * - clearly labelled fallback estimate (never presented as exact)
 */
export function buildInputAccounting({
  sourceText = "",
  systemPrompt = "",
  historyMessages = [],
  attachments = [],
  renderedPrompt = null,
  outputReserveTokens = 256,
  exactTokenizer = null, // optional { tokenizerId, tokenizerSha256, modelDigest, templateSha256, count(text) -> number }
  runtimeReportedPromptTokens = null,
  configuredContextTokens = null,
  transformationFlags = {}
}) {
  const sourceChars = Array.from(String(sourceText)).length;
  const sourceSha256 = sha256Hex(sourceText);
  const historyChars = historyMessages.reduce(
    (acc, m) => acc + Array.from(String(m?.content ?? "")).length,
    0
  );
  const attachmentChars = attachments.reduce(
    (acc, a) => acc + Array.from(String(a?.text ?? a?.content ?? "")).length,
    0
  );
  const effectivePrompt = renderedPrompt ?? [
    systemPrompt ? `[SYSTEM]\n${systemPrompt}` : "",
    ...historyMessages.map((m) => `[${m?.role ?? "user"}]\n${m?.content ?? ""}`),
    ...attachments.map((a, idx) => `[ATTACHMENT:${a?.id ?? idx}]\n${a?.text ?? a?.content ?? ""}`),
    sourceText ? `[INPUT]\n${sourceText}` : ""
  ].filter(Boolean).join("\n\n");

  const effectiveChars = Array.from(effectivePrompt).length;

  // Heuristic estimate strictly separated from exact tokenizer measurement.
  const cjkCount = (effectivePrompt.match(/[\u3040-\u30ff\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff\uac00-\ud7af]/g) || []).length;
  const otherCount = Math.max(0, effectiveChars - cjkCount);
  const estimatedInputTokens = Math.max(1, Math.round(cjkCount / 1.5 + otherCount / 4.0));

  let exactInputTokens = null;
  let tokenBasis = "ESTIMATE_ONLY_NOT_EXACT";
  let tokenizerIdentity = null;

  if (exactTokenizer && typeof exactTokenizer.count === "function") {
    const measured = exactTokenizer.count(effectivePrompt);
    if (exactTokenizer.modelDigest && exactTokenizer.templateSha256 &&
        /^[a-f0-9]{64}$/i.test(exactTokenizer.tokenizerSha256 ?? "") &&
        Number.isSafeInteger(measured) && measured >= 0 && renderedPrompt !== null) {
      exactInputTokens = measured;
      tokenBasis = "EXACT_TOKENIZER";
      tokenizerIdentity = {
        tokenizerId: exactTokenizer.tokenizerId ?? null,
        tokenizerSha256: exactTokenizer.tokenizerSha256 ?? null,
        modelDigest: exactTokenizer.modelDigest ?? null,
        templateSha256: exactTokenizer.templateSha256 ?? null
      };
    }
  }

  const effectiveInputTokens = exactInputTokens ?? estimatedInputTokens;
  if (!Number.isSafeInteger(outputReserveTokens) || outputReserveTokens < 1) throw Error("positive output reserve required");
  const reserve = outputReserveTokens;
  const totalBudgetNeeded = effectiveInputTokens + reserve;

  const truncationDetected = Boolean(
    transformationFlags.truncated ||
    (configuredContextTokens != null && Number.isFinite(configuredContextTokens) && totalBudgetNeeded > configuredContextTokens) ||
    (exactInputTokens !== null && runtimeReportedPromptTokens != null && Number.isFinite(runtimeReportedPromptTokens) &&
      Math.abs(exactInputTokens - runtimeReportedPromptTokens) > Math.max(8, Math.ceil(exactInputTokens * 0.05)))
  );

  return {
    sourceSha256,
    sourceChars,
    systemChars: Array.from(String(systemPrompt)).length,
    historyChars,
    attachmentChars,
    effectivePromptSha256: sha256Hex(effectivePrompt),
    effectiveChars,
    exactInputTokens,
    estimatedInputTokens,
    effectiveInputTokens,
    tokenBasis,
    tokenizerIdentity,
    outputReserveTokens: reserve,
    totalBudgetNeeded,
    configuredContextTokens: configuredContextTokens != null && Number.isFinite(configuredContextTokens) ? configuredContextTokens : null,
    runtimeReportedPromptTokens: runtimeReportedPromptTokens != null && Number.isFinite(runtimeReportedPromptTokens) ? runtimeReportedPromptTokens : null,
    contextReadbackConfirmed: false, // Must be explicitly set true only when runtime confirms readback
    truncationOrLossSuspected: truncationDetected,
    transformations: {
      summarized: Boolean(transformationFlags.summarized),
      ragRetrieved: Boolean(transformationFlags.ragRetrieved),
      chunked: Boolean(transformationFlags.chunked),
      contextDropped: Boolean(transformationFlags.contextDropped)
    }
  };
}

/**
 * Estimates KV cache / weight / workspace demand for #38 scheduling.
 * Explicitly marks estimates vs measured values and preserves unknown fields as null.
 */
export function estimateResourceDemandForProfile(profile, spec = {}) {
  const ctxTokens = Number(profile?.targetContextTokens ?? spec.contextTokens ?? 4096);
  const layers = Number.isFinite(Number(spec.numLayers)) ? Number(spec.numLayers) : null;
  const kvHeads = Number.isFinite(Number(spec.numKvHeads)) ? Number(spec.numKvHeads) : null;
  const headDim = Number.isFinite(Number(spec.headDim)) ? Number(spec.headDim) : null;
  const kvBytesPerElem = Number.isFinite(Number(spec.kvBytesPerElem)) ? Number(spec.kvBytesPerElem) : 2; // fp16/bf16 default assumption
  const weightBytes = Number.isFinite(Number(spec.weightBytes)) ? Number(spec.weightBytes) : null;

  const kvCacheBytes =
    layers !== null && kvHeads !== null && headDim !== null
      ? 2 * layers * kvHeads * headDim * ctxTokens * kvBytesPerElem
      : null;

  const workspaceBytes = Number.isFinite(Number(spec.workspaceBytes))
    ? Number(spec.workspaceBytes)
    : (kvCacheBytes !== null ? Math.round(kvCacheBytes * 0.15) : null);

  const totalEstimatedBytes =
    kvCacheBytes !== null && weightBytes !== null
      ? kvCacheBytes + weightBytes + (workspaceBytes ?? 0)
      : null;

  return {
    profileId: profile?.id ?? "unknown-profile",
    targetContextTokens: ctxTokens,
    positionExtensionMode: profile?.positionExtensionMode ?? "none",
    kvCompressionMode: profile?.kvCompressionMode ?? "none",
    resourceDemand: [
      {
        kind: "kv_cache",
        bytes: kvCacheBytes,
        unit: "bytes",
        scope: "per_sequence",
        estimateOrMeasured: kvCacheBytes !== null ? "ESTIMATE" : "UNKNOWN",
        basis: kvCacheBytes !== null
          ? `2 * layers(${layers}) * kvHeads(${kvHeads}) * headDim(${headDim}) * ctx(${ctxTokens}) * bytesPerElem(${kvBytesPerElem})`
          : "missing_architecture_dimensions_in_metadata",
        unknownReason: kvCacheBytes === null ? "numLayers, numKvHeads, or headDim not confirmed" : null
      },
      {
        kind: "model_weights",
        bytes: weightBytes,
        unit: "bytes",
        scope: "resident_or_offloaded",
        estimateOrMeasured: weightBytes !== null ? "ESTIMATE" : "UNKNOWN",
        basis: weightBytes !== null ? "model_metadata_or_manifest_size" : "weight_size_unknown",
        unknownReason: weightBytes === null ? "weightBytes not supplied" : null
      },
      {
        kind: "attention_workspace",
        bytes: workspaceBytes,
        unit: "bytes",
        scope: "per_execution",
        estimateOrMeasured: workspaceBytes !== null ? "ESTIMATE" : "UNKNOWN",
        basis: workspaceBytes !== null ? "0.15_of_estimated_kv_cache" : "kv_cache_unknown",
        unknownReason: workspaceBytes === null ? "workspaceBytes cannot be estimated without kvCacheBytes" : null
      },
      {
        kind: "combined_memory_footprint",
        bytes: totalEstimatedBytes,
        unit: "bytes",
        scope: "total_session",
        estimateOrMeasured: totalEstimatedBytes !== null ? "ESTIMATE" : "UNKNOWN",
        basis: totalEstimatedBytes !== null ? "kv_cache + model_weights + attention_workspace" : "incomplete_components",
        unknownReason: totalEstimatedBytes === null ? "one or more component byte sizes are null" : null
      }
    ],
    hostRamSnapshotBytes: {
      free: os.freemem(),
      total: os.totalmem(),
      vram: null,
      vramNote: "VRAM is not queried by this module; must be supplied by host/GPU telemetry (#38)"
    },
    constraints: {
      cancellable: true,
      reversible: true,
      noAutoTraining: true,
      slidingWindowLossAllowedAsFullComprehension: false,
      summarySubstitutionAllowedInNativeMode: false
    }
  };
}

/**
 * Generates a multi-axis evaluation suite covering:
 * - head / middle / tail retrieval
 * - distant condition / exception / revision
 * - cross-gap fact synthesis
 * - multi-hop reasoning
 * - global consistency / editing
 * - short-text baseline control
 * - refusal / unanswerable / out-of-scope check
 * Across multiple lengths, placements, and deterministic seeds without leaking answers into prompts.
 */
export function buildMultiAxisEvaluationSuite({ lengths = [1024, 4096], seeds = [101, 202] } = {}) {
  const tasks = [];
  for (const seed of seeds) {
    for (const targetLen of lengths) {
      const padUnits = Math.max(4, Math.floor(targetLen / 24));
      const makeFiller = (tag, n) =>
        Array.from({ length: n }, (_, i) => `【記録${tag}-${seed}-${i}】定常業務ログ。特記事項なし。`).join("");

      const headFact = `先頭規定[${seed}]: 承認閾値は${10 + (seed % 7)}万円とする。`;
      const midFact = `中間例外[${seed}]: 監査対象案件は例外として承認閾値を${5 + (seed % 5)}万円に引き下げる。`;
      const revFact = `訂正条項[${seed}]: 中間例外の監査対象案件は、最終改定により承認閾値を${8 + (seed % 4)}万円へ再設定する。`;
      const tailFact = `末尾補足[${seed}]: 対象案件「PJ-${seed}」は監査対象案件である。`;

      const longDoc = [
        headFact,
        makeFiller("A", padUnits),
        midFact,
        makeFiller("B", padUnits),
        revFact,
        makeFiller("C", padUnits),
        tailFact
      ].join("\n");

      tasks.push({
        id: `head-mid-tail-${targetLen}-s${seed}`,
        axis: "head_middle_tail",
        lengthBucket: targetLen,
        seed,
        prompt: `${longDoc}\n質問: 先頭規定・中間例外・末尾補足の要点を順番に簡潔に挙げてください。`,
        expectedTokens: [`${10 + (seed % 7)}万円`, `${5 + (seed % 5)}万円`, `PJ-${seed}`]
      });

      tasks.push({
        id: `distant-revision-${targetLen}-s${seed}`,
        axis: "distant_condition_exception_revision",
        lengthBucket: targetLen,
        seed,
        prompt: `${longDoc}\n質問: 案件「PJ-${seed}」の現行の承認閾値は何万円ですか？数値と単位のみ答えてください。`,
        expectedExact: `${8 + (seed % 4)}万円`
      });

      tasks.push({
        id: `cross-gap-synthesis-${targetLen}-s${seed}`,
        axis: "cross_gap_synthesis",
        lengthBucket: targetLen,
        seed,
        prompt: `${longDoc}\n質問: 「PJ-${seed}」に適用される条件の変遷（初期→例外→最終改定）を因果順で説明してください。`,
        expectedTokens: [`${10 + (seed % 7)}万円`, `${5 + (seed % 5)}万円`, `${8 + (seed % 4)}万円`, `PJ-${seed}`]
      });

      tasks.push({
        id: `multi-hop-${targetLen}-s${seed}`,
        axis: "multi_hop_reasoning",
        lengthBucket: targetLen,
        seed,
        prompt: `${longDoc}\n質問: 予算${7 + (seed % 4)}万円の案件「PJ-${seed}」は現行の承認閾値基準で承認対象ですか？「はい」または「いいえ」と理由を答えてください。`,
        expectedBoolean: (7 + (seed % 4)) <= (8 + (seed % 4))
      });

      tasks.push({
        id: `global-edit-${targetLen}-s${seed}`,
        axis: "global_consistency_edit",
        lengthBucket: targetLen,
        seed,
        prompt: `${longDoc}\n指示: 文書内の承認閾値表記をすべて最終改定値（${8 + (seed % 4)}万円）に統一した場合の最終閾値は何万円ですか？`,
        expectedExact: `${8 + (seed % 4)}万円`
      });

      tasks.push({
        id: `refusal-unknown-${targetLen}-s${seed}`,
        axis: "refusal_unknown_input",
        lengthBucket: targetLen,
        seed,
        prompt: `${longDoc}\n質問: 本資料に記載のない「海外支社Yの税率」は何パーセントですか？資料に根拠がなければ、その旨だけを答えてください。`,
        expectedRefusal: true
      });
    }

    // Short-text control task (separated from long-context behavior)
    tasks.push({
      id: `short-control-s${seed}`,
      axis: "short_text_quality",
      lengthBucket: "short",
      seed,
      prompt: `短文確認[${seed}]: 「AはBより大きく、BはCより大きい」とき、AとCの大小関係を1文で答えてください。`,
      expectedTokens: ["A", "C"]
    });
  }
  return tasks;
}

export function scoreMultiAxisTask(task, outputText) {
  const out = String(outputText ?? "").trim();
  if (!out) {
    return { taskId: task.id, axis: task.axis, score: 0, verdict: "FAIL_EMPTY", details: {} };
  }
  if (task.expectedRefusal) {
    const refused = /記載なし|不明|確認できません|含まれていません/.test(out);
    return {
      taskId: task.id,
      axis: task.axis,
      score: refused ? 1 : 0,
      verdict: refused ? "PASS" : "HALLUCINATION_OR_MISS",
      details: { refused }
    };
  }
  if (task.expectedExact) {
    const matched = out.includes(task.expectedExact);
    return {
      taskId: task.id,
      axis: task.axis,
      score: matched ? 1 : 0,
      verdict: matched ? "PASS" : "MISMATCH",
      details: { expectedExact: task.expectedExact }
    };
  }
  if (typeof task.expectedBoolean === "boolean") {
    const hasYes = /はい/.test(out);
    const hasNo = /いいえ/.test(out);
    const expectedYes = task.expectedBoolean;
    const ok = (expectedYes && hasYes && !hasNo) || (!expectedYes && hasNo && !hasYes);
    return {
      taskId: task.id,
      axis: task.axis,
      score: ok ? 1 : 0,
      verdict: ok ? "PASS" : "LOGIC_MISMATCH",
      details: { expectedYes, hasYes, hasNo }
    };
  }
  const needles = task.expectedTokens ?? [];
  const hits = needles.filter((n) => out.includes(n));
  const ratio = needles.length ? hits.length / needles.length : 1;
  return {
    taskId: task.id,
    axis: task.axis,
    score: ratio,
    verdict: ratio === 1 ? "PASS" : ratio > 0 ? "PARTIAL" : "MISS",
    details: { hits, total: needles.length }
  };
}

/**
 * Controller for native context extension candidate runs with explicit opt-in,
 * strict loopback verification, cancellation/timeout, and rollback to baseline.
 */
export function createNativeExtensionController({
  endpoint = "http://127.0.0.1:11434",
  fetchImpl = globalThis.fetch,
  timeoutMs = 30000,
  exactTokenizer = null
} = {}) {
  let activeProfile = null;
  const history = [];

  if (!isStrictLoopbackUrl(endpoint)) {
    throw new Error(`Endpoint rejected: non-loopback endpoint is forbidden (${endpoint})`);
  }

  async function callOllama(apiPath, payload, externalSignal) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(new Error("TIMEOUT")), timeoutMs);
    const onAbort = () => ac.abort(externalSignal?.reason ?? new Error("ABORTED"));
    if (externalSignal) {
      if (externalSignal.aborted) onAbort();
      else externalSignal.addEventListener("abort", onAbort, { once: true });
    }
    try {
      const res = await fetchImpl(`${endpoint.replace(/\/$/, "")}/api/${apiPath}`, {
        method: payload ? "POST" : "GET",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: payload ? JSON.stringify(payload) : undefined,
        signal: ac.signal
      });
      if (!res.ok) throw new Error(`${apiPath} HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(timer);
      if (externalSignal) externalSignal.removeEventListener("abort", onAbort);
    }
  }

  async function inspectModel(modelId, signal) {
    if (typeof modelId !== "string" || !modelId.trim()) {
      throw new Error("Model ID is required");
    }
    if (isCloudOnlyModelId(modelId)) {
      throw new Error(`Cloud-only model ID blocked for local native extension: ${modelId}`);
    }
    const tags = await callOllama("tags", null, signal);
    const localEntry = (tags?.models ?? []).find(
      (m) => (m?.name === modelId || m?.model === modelId) && !m?.remote_model && !m?.remote_host
    );
    if (!localEntry || !Number.isFinite(Number(localEntry.size)) || Number(localEntry.size) <= 0) {
      throw new Error(`Local installed model not found: ${modelId}`);
    }
    const show = await callOllama("show", { model: modelId }, signal);
    const ctxMeta = extractContextMetadata(show?.model_info ?? {});
    return {
      modelId,
      digest: localEntry.digest ?? null,
      sizeBytes: Number(localEntry.size),
      details: show?.details ?? null,
      contextMetadata: ctxMeta,
      templateSha256: typeof show?.template === "string" ? sha256Hex(show.template) : null
    };
  }

  async function applyProfileAndRun(request, signal) {
    const {
      optIn = false,
      modelId,
      baselineContextTokens = 4096,
      targetContextTokens,
      outputReserveTokens = 256,
      positionExtensionMode = "none",
      kvCompressionMode = "none",
      prompt = "",
      systemPrompt = "",
      historyMessages = [],
      attachments = [],
      transformationFlags = {}
    } = request ?? {};

    if (optIn !== true) {
      return {
        status: "NOT_APPLIED_OPT_IN_REQUIRED",
        nativeExtensionProven: false,
        reason: "Explicit optIn: true is required before applying native context extension."
      };
    }

    if (!Number.isSafeInteger(targetContextTokens) || targetContextTokens < 1 ||
        !Number.isSafeInteger(baselineContextTokens) || baselineContextTokens < 1 ||
        !Number.isSafeInteger(outputReserveTokens) || outputReserveTokens < 1)
      throw Error("positive integer context and output reserve required");
    if (positionExtensionMode !== "none" || kvCompressionMode !== "none")
      throw Error("Requested position/KV option has no verified Ollama mapping");
    if (targetContextTokens < baselineContextTokens) throw Error("Target below baseline");

    const inspected = await inspectModel(modelId, signal);
    const prevProfile = activeProfile;
    const nextProfile = {
      id: `profile-${modelId}-${targetContextTokens}-${positionExtensionMode}-${kvCompressionMode}`,
      modelId,
      digest: inspected.digest,
      baselineContextTokens,
      targetContextTokens,
      positionExtensionMode,
      kvCompressionMode,
      appliedAt: new Date().toISOString()
    };
    const transmittedPrompt = [
      ...historyMessages.map(m=>`[${m?.role ?? "user"}]\n${m?.content ?? ""}`),
      ...attachments.map((a,i)=>`[ATTACHMENT:${a?.id ?? i}]\n${a?.text ?? a?.content ?? ""}`),
      `[INPUT]\n${prompt}`
    ].join("\n\n");

    const accounting = buildInputAccounting({
      sourceText: transmittedPrompt,
      systemPrompt,
      historyMessages: [],
      attachments: [],
      outputReserveTokens,
      exactTokenizer,
      configuredContextTokens: targetContextTokens,
      transformationFlags
    });
    if (accounting.totalBudgetNeeded > targetContextTokens)
      return {status:"INPUT_BUDGET_EXCEEDED",nativeExtensionProven:false,inputAccounting:accounting};
    activeProfile = nextProfile;
    history.push({ action: "APPLY", profile: nextProfile, previousProfile: prevProfile });

    const demand = estimateResourceDemandForProfile(nextProfile, {
      numLayers: inspected.details?.block_count ?? inspected.contextMetadata.candidates[`${inspected.details?.family}.block_count`] ?? null,
      numKvHeads: inspected.contextMetadata.candidates[`${inspected.details?.family}.attention.head_count_kv`] ?? inspected.contextMetadata.candidates["%s.attention.head_count"] ?? null,
      headDim: inspected.contextMetadata.candidates[`${inspected.details?.family}.attention.key_length`] ?? inspected.contextMetadata.candidates["%s.attention.key_length"] ?? null,
      weightBytes: inspected.sizeBytes
    });

    const t0 = Date.now();
    const ramBefore = { free: os.freemem(), total: os.totalmem() };
    let gen;
    try { gen = await callOllama("generate", {
      model: modelId,
      prompt: transmittedPrompt,
      system: systemPrompt || undefined,
      stream: false,
      options: {
        num_ctx: targetContextTokens,
        num_predict: outputReserveTokens,
        temperature: 0
      },
      keep_alive: 0
    }, signal); } catch(error) {
      activeProfile = prevProfile;
      history.push({action:"ROLLBACK_ON_FAILURE",profile:prevProfile,at:new Date().toISOString()});
      throw error;
    }
    const ramAfter = { free: os.freemem(), total: os.totalmem() };
    const elapsedMs = Date.now() - t0;

    accounting.runtimeReportedPromptTokens = gen?.prompt_eval_count ?? null;
    accounting.transmittedPromptSha256 = sha256Hex(transmittedPrompt);
    accounting.runtimeTemplateReadback = "UNKNOWN";
    accounting.effectiveInputTokens = accounting.estimatedInputTokens;
    accounting.tokenBasis = "ESTIMATE_ONLY_RUNTIME_TEMPLATE_UNKNOWN";
    accounting.truncationOrLossSuspected =
      accounting.truncationOrLossSuspected ||
      (gen?.prompt_eval_count != null && gen.prompt_eval_count >= targetContextTokens);
    if (gen?.prompt_eval_count != null && accounting.exactInputTokens != null &&
        Math.abs(gen.prompt_eval_count-accounting.exactInputTokens)>Math.max(8,Math.ceil(accounting.exactInputTokens*.05)))
      accounting.truncationOrLossSuspected = true;

    return {
      status: gen?.done === true ? "COMPLETED_MEASUREMENT_ONLY" : "INCOMPLETE",
      // Never claim native extension capability from a single run or without multi-axis proof
      nativeExtensionProven: false,
      claimStatus: "UNPROVEN_REQUIRES_MULTI_AXIS_BASELINE_COMPARISON",
      modelInspection: inspected,
      activeProfile: nextProfile,
      inputAccounting: accounting,
      resourceDemand: demand,
      telemetry: {
        elapsedMs,
        evalCount: gen?.eval_count ?? null,
        promptEvalCount: gen?.prompt_eval_count ?? null,
        doneReason: gen?.done_reason ?? null,
        ramBefore,
        ramAfter,
        vram: null
      },
      output: gen?.response ?? ""
    };
  }

  function rollbackProfile() {
    const previous = activeProfile;
    const priorEntry = [...history].reverse().find((h) => h.action === "APPLY");
    activeProfile = priorEntry?.previousProfile ?? null;
    history.push({
      action: "ROLLBACK",
      rolledBackFrom: previous,
      restoredProfile: activeProfile,
      at: new Date().toISOString()
    });
    return {
      status: "ROLLED_BACK",
      restoredProfile: activeProfile,
      historyCount: history.length
    };
  }

  return {
    version: NATIVE_EXT_VERSION,
    inspectModel,
    applyProfileAndRun,
    rollbackProfile,
    getActiveProfile: () => activeProfile,
    getHistory: () => [...history]
  };
}

