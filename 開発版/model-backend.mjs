// model-backend.mjs — MiniMax-owned (03 §"推論backendの循環依存を避けるための補足")
// Exports createLocalModelRouter(host) -> { listModels(), runModel(request) }.
// The router NEVER calls the intelligence provider (no recursion) and never
// mutates the workspace. Real endpoints, models, resources and authority are
// injected by the host; this module only discovers, measures and reports.

import { createHash } from "node:crypto";

export const ROUTER_VERSION = "1.1.0";

const LOOPBACK = new Set(["127.0.0.1", "::1", "localhost", "[::1]"]);
// Cloud-only model families must never be silently routed to a local endpoint
// that cannot serve them, and never silently routed to a cloud endpoint.
const CLOUD_PATTERNS = [
  /(^|[\/:._-])gpt-[34]/i, /(^|[\/:._-])o[134](-|$)/i, /claude/i, /gemini/i,
  /mistral-(large|medium)/i, /llama-?3\.1-(405b|70b)/i, /command-r/i, /grok/i
];

export function isLoopbackEndpoint(endpoint) {
  try {
    const u = new URL(endpoint);
    return (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password && !u.hash && !u.search && LOOPBACK.has(u.hostname.toLowerCase());
  } catch { return false; }
}

export function classifyModelId(id) {
  if (typeof id !== "string" || !id.trim()) return "UNKNOWN";
  if (CLOUD_PATTERNS.some((re) => re.test(id))) return "CLOUD_ONLY";
  if (/(^|[\/:._-])(qwen|llama|mistral|gemma|phi|deepseek|qwen2|qwen3)/i.test(id)) return "LOCAL_FAMILY";
  return "UNKNOWN";
}

function sha256(text) { return createHash("sha256").update(text).digest("hex"); }

// A backend descriptor is only ever constructed from host-provided or
// documented-default local configuration. No endpoint is contacted at init.
export function normalizeBackends(config = {}, host = {}) {
  const explicit = Array.isArray(config.backends) ? config.backends : null;
  const probe = config.probeLocalEndpoints !== false && host.probeLocalEndpoints !== false;
  const out = [];
  const push = (id, endpoint, protocol, extra = {}) => {
    if (!endpoint) return;
    const loopback = isLoopbackEndpoint(endpoint);
    out.push({
      id, endpoint, protocol,
      loopback,
      reachable: null,
      error: null,
      probe,
      // Cloud endpoints are recorded so they can be reported as BLOCKED
      // instead of silently contacted.
      policy: loopback ? "LOCAL_ALLOWED" : "REMOTE_REQUIRES_EXPLICIT_HOST_GRANT",
      ...extra
    });
  };
  if (explicit) {
    for (const b of explicit) {
      if (!b || typeof b.id !== "string" || typeof b.endpoint !== "string") continue;
      push(b.id, b.endpoint, b.protocol ?? "openai-compatible", {
        models: Array.isArray(b.models) ? b.models : [],
        licenseRef: b.licenseRef ?? null,
        note: b.note ?? null
      });
    }
    return out;
  }
  push("ollama", config.ollamaUrl ?? host.ollamaUrl ?? "http://127.0.0.1:11434", "ollama");
  if (probe) {
    push("openai-compatible", config.openaiCompatibleUrl ?? "http://127.0.0.1:1234", "openai-compatible", { label: "LM Studio / llama.cpp server (OpenAI-compatible)" });
  }
  return out;
}

function contextLengthFrom(info) {
  if (!info || typeof info !== "object") return { value: null, source: null };
  const entries = Object.entries(info).filter(([k]) => /context_length/i.test(k));
  if (!entries.length) return { value: null, source: null };
  entries.sort((a, b) => (a[0] < b[0] ? -1 : 1));
  const v = Number(entries[0][1]);
  if (!Number.isFinite(v) || v <= 0) return { value: null, source: null };
  return { value: v, source: "model_info." + entries[0][0] };
}

export function createLocalModelRouter(host = {}) {
  const config = host.config ?? {};
  const backends = normalizeBackends(config, host);
  const fetchImpl = host.fetch ?? globalThis.fetch;
  const timeoutMs = Number(config.timeoutMs ?? host.timeoutMs ?? 600000);
  // Re-entrancy guard: the router must not call itself through host.runModel.
  const inRouterCall = { active: false };

  async function request(backend, p, body, signal) {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const onAbort = () => ac.abort();
    if (signal) signal.addEventListener("abort", onAbort, { once: true });
    try {
      const url = backend.protocol === "ollama"
        ? backend.endpoint.replace(/\/$/, "") + "/api/" + p
        : backend.endpoint.replace(/\/$/, "") + p;
      const res = await fetchImpl(url, {
        method: body ? "POST" : "GET",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: ac.signal
      });
      if (res.redirected || (res.url && new URL(res.url).origin !== new URL(url).origin)) throw new Error("Redirected model request rejected");
      if (!res.ok) throw new Error(p + " HTTP " + res.status);
      return await res.json();
    } finally {
      clearTimeout(timer);
      if (signal) signal.removeEventListener("abort", onAbort);
    }
  }

  async function probeOllama(backend, signal) {
    const tags = await request(backend, "tags", null, signal);
    const models = Array.isArray(tags?.models) ? tags.models : [];
    const list = [];
    for (const entry of models) {
      const id = entry?.name ?? entry?.model;
      if (typeof id !== "string" || !id) continue;
      const remote = Boolean(entry?.remote_model || entry?.remote_host);
      let details = null, modelInfo = null, template = null, modelfile = null;
      let showError = null;
      try {
        const show = await request(backend, "show", { model: id }, signal);
        details = show?.details ?? null;
        modelInfo = show?.model_info ?? null;
        template = typeof show?.template === "string" ? show.template : null;
        modelfile = typeof show?.modelfile === "string" ? show.modelfile : null;
      } catch (e) { showError = String(e?.message ?? e); }
      const ctx = contextLengthFrom(modelInfo);
      list.push({
        backend: backend.id,
        id,
        digest: entry?.digest ?? null,
        family: details?.family ?? null,
        parameterSize: details?.parameter_size ?? null,
        quantization: details?.quantization_level ?? null,
        families: details?.families ?? null,
        contextLength: ctx.value,
        contextLengthSource: ctx.source,
        templateHash: template ? sha256(template) : null,
        templatePresent: template !== null,
        sizeBytes: Number.isFinite(entry?.size) ? entry.size : null,
        remote,
        showError,
        licenseRef: null,
        licenseStatus: "UNKNOWN_LOCAL_CARD_NOT_READ",
        provenance: "local"
      });
    }
    return list;
  }

  async function probeOpenAICompatible(backend, signal) {
    const res = await request(backend, "/v1/models", null, signal);
    const list = [];
    for (const m of Array.isArray(res?.data) ? res.data : []) {
      const id = m?.id;
      if (typeof id !== "string" || !id) continue;
      list.push({
        backend: backend.id,
        id,
        digest: null,
        family: null,
        parameterSize: null,
        quantization: null,
        families: null,
        contextLength: null,
        contextLengthSource: null,
        templateHash: null,
        templatePresent: null,
        sizeBytes: null,
        remote: Boolean(m?.remote_model || m?.remote_host || m?.remote),
        showError: null,
        licenseRef: null,
        licenseStatus: "UNKNOWN_LOCAL_CARD_NOT_READ",
        provenance: "local"
      });
    }
    return list;
  }

  async function listModels(signal) {
    const t0 = Date.now();
    const perBackend = [];
    const models = [];
    const unresolved = [];
    for (const backend of backends) {
      if (!backend.loopback && backend.policy === "REMOTE_REQUIRES_EXPLICIT_HOST_GRANT") {
        const denied = { id: backend.id, endpoint: backend.endpoint, reachable: false, error: "REMOTE_ENDPOINT_NOT_GRANTED", models: [] };
        perBackend.push(denied);
        unresolved.push({ backend: backend.id, reason: "Remote endpoint is not loopback; host did not grant external inference. No request was sent." });
        continue;
      }
      try {
        const list = backend.protocol === "ollama"
          ? await probeOllama(backend, signal)
          : await probeOpenAICompatible(backend, signal);
        backend.reachable = true;
        backend.error = null;
        perBackend.push({ id: backend.id, endpoint: backend.endpoint, reachable: true, error: null, models: list.map((m) => m.id) });
        models.push(...list);
      } catch (e) {
        backend.reachable = false;
        backend.error = String(e?.message ?? e);
        perBackend.push({ id: backend.id, endpoint: backend.endpoint, reachable: false, error: backend.error, models: [] });
        unresolved.push({ backend: backend.id, reason: "Backend unreachable: " + backend.error });
      }
    }
    const local = models.filter((m) => !m.remote);
    return {
      status: local.length ? "SUCCEEDED" : (unresolved.length ? "UNVERIFIED" : "FAILED"),
      routerVersion: ROUTER_VERSION,
      backends: perBackend,
      models,
      localModelCount: local.length,
      remoteModelCount: models.length - local.length,
      measurements: { elapsedMs: Date.now() - t0, backendsProbed: perBackend.length },
      evidence: [{
        kind: "host_measurement",
        statement: "Backend reachability and model identity read from local endpoints only.",
        basis: "measured",
        scope: "local-loopback-only"
      }],
      unresolved
    };
  }

  function resolveBackend(id) {
    if (id) return backends.find((b) => b.id === id) ?? null;
    // No backend was named: prefer the first registered ollama backend,
    // otherwise the first registered backend. The choice is reported.
    return backends.find((b) => b.protocol === "ollama") ?? backends[0] ?? null;
  }

  async function runModel(req = {}, signal) {
    const started = Date.now();
    const modelId = req.model;
    const backendId = req.backend;
    const modelIdentity = {
      backend: backendId ?? null,
      requestedModel: modelId ?? null,
      resolvedModel: null,
      digest: null,
      parameterSize: null,
      quantization: null,
      contextLength: null,
      contextLengthSource: null,
      templateHash: null,
      provenance: null,
      identityBasis: "unresolved"
    };
    const settings = { ...(req.options ?? {}) };
    const evidence = [];
    const unresolved = [];
    if (typeof modelId !== "string" || !modelId.trim()) {
      return {
        status: "FAILED", message: null, modelIdentity, settings,
        measurements: { elapsedMs: Date.now() - started },
        evidence: [{ kind: "host_verification", statement: "model must be a non-empty string", basis: "measured", verdict: "REJECTED" }],
        unresolved: ["No model requested."], error: "invalid request: model"
      };
    }
    const family = classifyModelId(modelId);
    if (family === "CLOUD_ONLY") {
      // Cloud inference must not become a silent default for normal operation.
      const hasLocal = backends.some((b) => b.loopback);
      unresolved.push({
        reason: "Requested model identifier matches a cloud-only family. A local endpoint cannot serve it.",
        modelId,
        localBackendsPresent: hasLocal
      });
      return {
        status: "BLOCKED",
        message: null,
        modelIdentity: { ...modelIdentity, modelFamily: family },
        settings,
        measurements: { elapsedMs: Date.now() - started },
        evidence: [{
          kind: "host_verification",
          statement: "Model identifier classified as cloud-only; no request was sent. Cloud inference is not a required or default runtime source.",
          basis: "measured",
          verdict: "BLOCKED"
        }],
        unresolved,
        error: "cloud-only model identifier rejected for local runtime"
      };
    }

    const backend = resolveBackend(backendId);
    if (!backend) {
      return {
        status: "FAILED", message: null, modelIdentity, settings,
        measurements: { elapsedMs: Date.now() - started },
        evidence: [{ kind: "host_verification", statement: "Unknown or missing backend", basis: "measured", verdict: "REJECTED" }],
        unresolved: ["Backend '" + String(backendId) + "' is not registered in this router."],
        error: "unknown backend"
      };
    }
    if (!backend.loopback && backend.policy === "REMOTE_REQUIRES_EXPLICIT_HOST_GRANT") {
      return {
        status: "BLOCKED", message: null, modelIdentity, settings,
        measurements: { elapsedMs: Date.now() - started },
        evidence: [{ kind: "host_verification", statement: "Remote inference endpoint not granted by host", basis: "measured", verdict: "BLOCKED" }],
        unresolved: ["Endpoint " + backend.endpoint + " is not loopback and was not granted."],
        error: "remote endpoint not granted"
      };
    }
    let payload;
    let promptTokens = null;
    let completionTokens = null;
    let message = null;
    let finishReason = null;
    let truncated = false;

    try {
      if (backend.protocol === "ollama") {
        const tags = await request(backend, "tags", null, signal);
        const local = (tags?.models ?? []).find(m => (m.name ?? m.model) === modelId && !m.remote_model && !m.remote_host);
        if (!local) throw Error("Requested model is not in the installed local inventory");
        modelIdentity.digest = local.digest ?? null;
        payload = await request(backend, "chat", {
          model: modelId,
          messages: Array.isArray(req.messages) ? req.messages : [],
          stream: false,
          options: settings
        }, signal);
        modelIdentity.resolvedModel = payload?.model ?? modelId;
        modelIdentity.provenance = "local";
        modelIdentity.identityBasis = "backend-response";
        promptTokens = payload?.prompt_eval_count ?? null;
        completionTokens = payload?.eval_count ?? null;
        message = payload?.message?.content ?? payload?.response ?? null;
        finishReason = payload?.done_reason ?? (payload?.done === false ? "length" : "stop");
        truncated = finishReason === "length";
        evidence.push({
          kind: "model_output",
          statement: "Ollama local chat completed",
          basis: "measured",
          protocol: "ollama"
        });
      } else if (backend.protocol === "openai-compatible") {
        const inventory = await probeOpenAICompatible(backend, signal);
        const installed = inventory.find(m => m.id === modelId && !m.remote);
        if (!installed) throw Error("Requested model is not in the local backend inventory");
        // Local OpenAI-compatible path (LM Studio / llama.cpp server / vLLM / text-generation-webui etc.)
        // Only loopback endpoints that passed policy checks reach here.
        const body = {
          model: modelId,
          messages: Array.isArray(req.messages) ? req.messages : [],
          stream: false,
          temperature: settings.temperature ?? settings.temp ?? undefined,
          top_p: settings.top_p ?? settings.topP ?? undefined,
          max_tokens: settings.max_tokens ?? settings.num_predict ?? settings.maxTokens ?? undefined,
          stop: settings.stop ?? undefined
        };
        // Drop undefined keys to avoid strict servers rejecting the body.
        for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
        payload = await request(backend, "/v1/chat/completions", body, signal);
        const choice = Array.isArray(payload?.choices) ? payload.choices[0] : null;
        if (payload?.model && payload.model !== modelId) throw Error("Runtime responded with a different model identity");
        message = choice?.message?.content ?? choice?.text ?? null;
        finishReason = choice?.finish_reason ?? null;
        if (!finishReason || !["stop","length"].includes(finishReason)) throw Error("Incomplete or unsupported finish reason");
        truncated = finishReason === "length";
        modelIdentity.resolvedModel = payload?.model ?? modelId;
        modelIdentity.provenance = "local";
        modelIdentity.identityBasis = "backend-response";
        const usage = payload?.usage ?? {};
        promptTokens = usage.prompt_tokens ?? usage.promptTokens ?? null;
        completionTokens = usage.completion_tokens ?? usage.completionTokens ?? null;
        evidence.push({
          kind: "model_output",
          statement: "OpenAI-compatible local chat completed on loopback endpoint",
          basis: "measured",
          protocol: "openai-compatible",
          endpoint: backend.endpoint,
          finishReason,
          truncated
        });
      } else {
        return {
          status: "UNVERIFIED", message: null, modelIdentity, settings,
          measurements: { elapsedMs: Date.now() - started },
          evidence: [{ kind: "host_verification", statement: "Unknown backend protocol: " + String(backend.protocol), basis: "measured", verdict: "NOT_IMPLEMENTED" }],
          unresolved: ["Unsupported protocol " + String(backend.protocol)],
          error: "unsupported protocol"
        };
      }
    } catch (e) {
      return {
        status: "FAILED", message: null, modelIdentity, settings,
        measurements: { elapsedMs: Date.now() - started },
        evidence: [{ kind: "host_verification", statement: "Local inference transport failed", basis: "measured", verdict: "FAILED", detail: String(e?.message ?? e) }],
        unresolved: ["Inference transport error: " + String(e?.message ?? e)],
        error: String(e?.message ?? e)
      };
    }

    evidence.push({
      kind: "model_output",
      statement: "Text produced by the local model runtime.",
      basis: "measured",
      chars: typeof message === "string" ? message.length : 0,
      finishReason: finishReason ?? null,
      truncated: truncated
    });
    evidence.push({
      kind: "host_verification",
      statement: "Backend response received; token counts are the runtime's own accounting and are not an independent tokenizer measurement.",
      basis: "measured",
      verdict: "RECEIVED"
    });
    if (truncated) unresolved.push("Runtime reported truncated output (finish_reason=length or done=false).");
    const hasText = typeof message === "string" && message.trim().length > 0;
    const status = hasText ? (truncated ? "PARTIAL" : "SUCCEEDED") : "FAILED";
    return {
      status,
      message,
      modelIdentity,
      settings,
      finishReason: finishReason ?? null,
      truncated,
      measurements: {
        elapsedMs: Date.now() - started,
        promptTokens,
        completionTokens,
        totalTokens: Number.isFinite(promptTokens) && Number.isFinite(completionTokens) ? promptTokens + completionTokens : null,
        loadDurationMs: Number.isFinite(payload?.load_duration) ? payload.load_duration / 1e6 : null,
        totalDurationMs: Number.isFinite(payload?.total_duration) ? payload.total_duration / 1e6 : null
      },
      evidence,
      unresolved,
      raw: {
        done: payload?.done ?? (finishReason === "stop" ? true : null),
        doneReason: payload?.done_reason ?? finishReason ?? null,
        finishReason: finishReason ?? null
      }
    };
  }

  return {
    version: ROUTER_VERSION,
    backends: backends.map((b) => ({ id: b.id, endpoint: b.endpoint, protocol: b.protocol, policy: b.policy })),
    listModels,
    runModel,
    _internal: { inRouterCall }
  };
}
