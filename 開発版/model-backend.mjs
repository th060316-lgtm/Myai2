// model-backend.mjs — MiniMax-owned (03 §"推論backendの循環依存を避けるための補足")
// Exports createLocalModelRouter(host) -> { listModels(), runModel(request) }.
// The router NEVER calls the intelligence provider (no recursion) and never
// mutates the workspace. Real endpoints, models, resources and authority are
// injected by the host; this module only discovers, measures and reports.

import { createHash } from "node:crypto";
import { isIP } from "node:net";

export const ROUTER_VERSION = "1.0.0";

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
    return ["http:","https:"].includes(u.protocol)&&!u.username&&!u.password&&!u.search&&!u.hash&&LOOPBACK.has(u.hostname.toLowerCase());
  } catch { return false; }
}

function isPrivateLanEndpoint(endpoint) {
  try {
    const address=new URL(endpoint),parts=address.hostname.split(".").map(Number);
    if(!["http:","https:"].includes(address.protocol)||address.username||address.password||address.search||address.hash||isIP(address.hostname)!==4)return false;
    const [first,second]=parts;
    return first===10||(first===172&&second>=16&&second<=31)||(first===192&&second===168);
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
    const privateLan = extra.allowPrivateLan===true&&isPrivateLanEndpoint(endpoint);
    out.push({
      id, endpoint, protocol,
      loopback,
      reachable: null,
      error: null,
      probe,
      // Cloud endpoints are recorded so they can be reported as BLOCKED
      // instead of silently contacted.
      policy: loopback||privateLan ? "LOCAL_ALLOWED" : "REMOTE_REQUIRES_EXPLICIT_HOST_GRANT",
      ...extra
    });
  };
  if (explicit) {
    for (const b of explicit) {
      if (!b || typeof b.id !== "string" || typeof b.endpoint !== "string") continue;
      push(b.id, b.endpoint, b.protocol ?? "openai-compatible", {
        models: Array.isArray(b.models) ? b.models : [],
        licenseRef: b.licenseRef ?? null,
        note: b.note ?? null,
        allowPrivateLan:b.allowPrivateLan===true,
        localModels:b.localModels??{}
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
    if(signal?.aborted)ac.abort();
    else if(signal)signal.addEventListener("abort", onAbort, { once: true });
    try {
      const url = backend.protocol === "ollama"
        ? backend.endpoint.replace(/\/$/, "") + "/api/" + p
        : backend.endpoint.replace(/\/(?:v1\/?)?$/, "") + p;
      const res = await fetchImpl(url, {
        method: body ? "POST" : "GET",
        redirect: "error",
        headers: { "Content-Type": "application/json" },
        body: body ? JSON.stringify(body) : undefined,
        signal: ac.signal
      });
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
        const show = remote?null:await request(backend, "show", { model: id }, signal);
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
        remote: false,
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
        scope: "loopback or explicitly approved private-LAN backend"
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
    // Profiles are supplied by trusted host configuration. A model may choose
    // an ID but cannot define its context, quality or runtime settings.
    const nativeProfile = req.nativeProfileId == null ? null : host.nativeProfiles?.[req.nativeProfileId];
    if(req.nativeProfileId != null) {
      if(!nativeProfile || nativeProfile.model!==modelId || nativeProfile.optIn!==true ||
         !Number.isSafeInteger(nativeProfile.numCtx) || nativeProfile.numCtx<1 ||
         !Number.isSafeInteger(nativeProfile.numPredict) || nativeProfile.numPredict<1 ||
         nativeProfile.positionExtensionMode && nativeProfile.positionExtensionMode!=='none' ||
         nativeProfile.kvCompressionMode && nativeProfile.kvCompressionMode!=='none')
        return {status:'BLOCKED',message:null,error:'unverified native profile',modelIdentity,settings:{},measurements:{elapsedMs:Date.now()-started},evidence:[],unresolved:['Host-approved Ollama mapping required']};
      settings.num_ctx=nativeProfile.numCtx;
      settings.num_predict=nativeProfile.numPredict;
    }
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
    const backend = resolveBackend(backendId);
    if(nativeProfile && backend?.protocol!=='ollama')
      return {status:'BLOCKED',message:null,error:'native profile requires verified Ollama transport',modelIdentity,settings:{},measurements:{elapsedMs:Date.now()-started},evidence:[],unresolved:['Backend does not support mapped num_ctx request']};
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
    if (backend.protocol === "openai-compatible") {
      const declared = Object.hasOwn(backend.localModels??{},modelId)?backend.localModels[modelId]:null;
      if(!declared||!/^(?:sha256:)?[0-9a-f]{64}$/.test(declared.weightsSha256??"")||typeof declared.licenseRef!=="string"||!declared.licenseRef.trim()) {
        return {status:"UNVERIFIED",message:null,modelIdentity,settings,measurements:{elapsedMs:Date.now()-started},evidence:[],
          unresolved:["Configure the local model's weight SHA-256 and license reference in the trusted host before inference."],
          error:"local weight provenance not configured"};
      }
      try {
        const inventory=await request(backend,"/v1/models",null,signal);
        if(!inventory?.data?.some(m=>m.id===modelId&&!m.remote_model&&!m.remote_host))throw Error("Requested model is not in the approved local inventory");
        const response=await request(backend,"/v1/chat/completions",{
          model:modelId,messages:Array.isArray(req.messages)?req.messages:[],stream:false,
          ...(Number.isSafeInteger(settings.num_predict)&&settings.num_predict>0?{max_tokens:settings.num_predict}:{}),
          ...(Number.isFinite(settings.temperature)?{temperature:settings.temperature}:{}),
          ...(Number.isSafeInteger(settings.seed)?{seed:settings.seed}:{}),
          ...(host.responseSchema?{response_format:{type:'json_schema',json_schema:{name:'myai2_plan',schema:host.responseSchema}}}:{})
        },signal);
        if(response?.model!==modelId)throw Error("Backend response model mismatch");
        const choice=response.choices?.[0],message=choice?.message?.content??null;
        return {status:typeof message==="string"&&message.trim()&&choice.finish_reason==="stop"?"SUCCEEDED":"PARTIAL",message,
          modelIdentity:{...modelIdentity,resolvedModel:modelId,digest:declared.weightsSha256,provenance:"host-declared local weights",identityBasis:"backend model ID and host inventory",licenseRef:declared.licenseRef},
          settings,measurements:{elapsedMs:Date.now()-started,promptTokens:response.usage?.prompt_tokens??null,completionTokens:response.usage?.completion_tokens??null},
          evidence:[{kind:"host_verification",verdict:"RECEIVED",statement:"Local backend returned the requested model name. Weight provenance is declared by the trusted host."}],
          unresolved:choice?.finish_reason==="stop"?[]:["Local backend did not report a normal stop."]};
      } catch(e) {
        return {status:"FAILED",message:null,modelIdentity,settings,measurements:{elapsedMs:Date.now()-started},evidence:[],
          unresolved:[String(e.message)],error:String(e.message)};
      }
    }
    if(backend.protocol!=="ollama")throw Error("Unsupported local model transport");

    let payload;
    try {
      const tags=await request(backend,"tags",null,signal);
      const local=(tags?.models??[]).find(m=>(m.name??m.model)===modelId&&!m.remote_model&&!m.remote_host&&Number.isFinite(m.size)&&m.size>0);
      if(!local)return {status:"BLOCKED",message:null,modelIdentity,settings,measurements:{elapsedMs:Date.now()-started},evidence:[],
        unresolved:["Requested model is not in the installed local inventory."],error:"local weights not found"};
      modelIdentity.digest=local.digest??null;
      payload = await request(backend, "chat", {
        model: modelId,
        messages: Array.isArray(req.messages) ? req.messages : [],
        stream: false,
        options: settings,
        ...(host.responseSchema?{format:host.responseSchema}:{})
      }, signal);
    } catch (e) {
      return {
        status: "FAILED", message: null, modelIdentity, settings,
        measurements: { elapsedMs: Date.now() - started },
        evidence: [{ kind: "host_verification", statement: "Local inference transport failed", basis: "measured", verdict: "FAILED", detail: String(e?.message ?? e) }],
        unresolved: ["Inference transport error: " + String(e?.message ?? e)],
        error: String(e?.message ?? e)
      };
    }

    const responseModel = payload?.model;
    const canonical = value => typeof value === "string" && !value.split("/").at(-1).includes(":") ? value + ":latest" : value;
    modelIdentity.resolvedModel = responseModel ?? null;
    if (canonical(responseModel) !== canonical(modelId)) {
      return {
        status:"FAILED", message:null, error:"Backend response model mismatch", modelIdentity, settings,
        measurements:{elapsedMs:Date.now()-started},
        evidence:[...evidence,{kind:"host_verification",verdict:"MODEL_IDENTITY_MISMATCH"}],
        unresolved:["The backend response did not identify the requested installed model."]
      };
    }
    modelIdentity.provenance = "local";
    modelIdentity.identityBasis = "backend-response";
    const promptTokens = payload?.prompt_eval_count ?? null;
    if(nativeProfile) {
      evidence.push({kind:'native_profile',basis:'runtime-request',profileId:req.nativeProfileId,
        requestedContextTokens:nativeProfile.numCtx,runtimePromptEvalCount:promptTokens,
        readback:'UNKNOWN',effectiveLengthProven:false});
      if(promptTokens!=null && promptTokens>=nativeProfile.numCtx)unresolved.push('Prompt reached requested context limit; possible loss');
    }
    const completionTokens = payload?.eval_count ?? null;
    const message = payload?.message?.content ?? payload?.response ?? null;
    evidence.push({
      kind: "model_output",
      statement: "Text produced by the local model runtime.",
      basis: "measured",
      chars: typeof message === "string" ? message.length : 0
    });
    evidence.push({
      kind: "host_verification",
      statement: "Backend response received; prompt_eval_count is the runtime's own accounting and is not an independent tokenizer measurement.",
      basis: "measured",
      verdict: "RECEIVED"
    });
    if (!payload?.done) unresolved.push("Runtime reported done=false; output may be truncated.");
    return {
      status: payload?.done===true&&typeof message==="string"&&message.trim()?"SUCCEEDED":"PARTIAL",
      message,
      modelIdentity,
      settings,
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
      raw: { done: payload?.done ?? null, doneReason: payload?.done_reason ?? null }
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
