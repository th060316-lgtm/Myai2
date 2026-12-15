// native-candidate-path.mjs — M1-1 D1
// Host-authorized local candidate selection for AnythingLLM native path.
// Candidates are selected ONLY from host-configured identifiers + verified entities.
// Chat content cannot choose paths, start training, or escalate privilege.
// When unset/disabled, returns null so upstream normal chat is preserved.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

export const CANDIDATE_PATH_VERSION = "1.0.0";

function sha256file(filePath) {
  const h = createHash("sha256");
  const fd = fs.openSync(filePath, "r");
  try {
    const buf = Buffer.alloc(1024 * 1024);
    let n;
    while ((n = fs.readSync(fd, buf, 0, buf.length, null)) > 0) h.update(buf.subarray(0, n));
  } finally {
    fs.closeSync(fd);
  }
  return h.digest("hex");
}

/**
 * Read host config block for local candidates.
 * Expected shape under getConfig("workspace") or host-provided:
 * {
 *   localCandidates: {
 *     enabled: boolean,
 *     selectedId: string | null,
 *     entries: [{ id, basePath, adapterPath, runtime, verifiedAt, rightsRef }]
 *   }
 * }
 */
export function readCandidateConfig(getConfig, scope = "workspace") {
  const cfg = typeof getConfig === "function" ? getConfig(scope) : (getConfig ?? {});
  const block = cfg?.localCandidates ?? cfg?.myai2?.localCandidates ?? null;
  if (!block || block.enabled !== true) {
    return { enabled: false, selectedId: null, entries: [], reason: "disabled_or_unset" };
  }
  const entries = Array.isArray(block.entries) ? block.entries : [];
  return {
    enabled: true,
    selectedId: typeof block.selectedId === "string" ? block.selectedId : null,
    entries,
    reason: null
  };
}

/**
 * Verify a single candidate entry against disk (read-only).
 * Does NOT load model weights into memory; only checks presence + optional manifest.
 */
export function verifyCandidateEntry(entry, { allowedRoots = [] } = {}) {
  if (!entry || typeof entry.id !== "string") {
    return { ok: false, reason: "invalid_entry" };
  }
  const basePath = entry.basePath;
  const adapterPath = entry.adapterPath;
  if (typeof basePath !== "string" || typeof adapterPath !== "string") {
    return { ok: false, reason: "paths_required" };
  }
  // A trusted host must supply roots; resolve both sides to block symlink escape.
  if (!Array.isArray(allowedRoots) || !allowedRoots.length) return {ok:false,reason:"allowed_roots_required"};
  {
    const realBase = tryReal(basePath);
    const realAd = tryReal(adapterPath);
    const roots = allowedRoots.map(tryReal).filter(Boolean);
    const okRoot = (real) => real && roots.some((r) => real === r || real.startsWith(r.endsWith(path.sep) ? r : r + path.sep));
    if (!realBase || !okRoot(realBase)) return { ok: false, reason: "base_outside_allowed_roots" };
    if (!realAd || !okRoot(realAd)) return { ok: false, reason: "adapter_outside_allowed_roots" };
  }
  if (!fs.existsSync(basePath) || !fs.statSync(basePath).isDirectory()) {
    return { ok: false, reason: "base_missing" };
  }
  if (!fs.existsSync(adapterPath) || !fs.statSync(adapterPath).isDirectory()) {
    return { ok: false, reason: "adapter_missing" };
  }
  const manifestPath = path.join(adapterPath, "myai2-distillation.json");
  let manifest = null;
  if (fs.existsSync(manifestPath)) {
    try {
      manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8"));
    } catch {
      return { ok: false, reason: "manifest_corrupt" };
    }
    if (manifest.status !== "ADAPTER_CANDIDATE") {
      return { ok: false, reason: "manifest_status_not_candidate", status: manifest.status };
    }
  } else {
    return { ok: false, reason: "manifest_missing" };
  }
  if (!entry.rightsRef || !manifest.rightsAcknowledgement || entry.rightsRef !== manifest.rightsAcknowledgement) return {ok:false,reason:"rights_mismatch"};
  if (manifest.base !== tryReal(basePath) || !manifest.sourceHashes || !manifest.outputHashes || !manifest.datasetHashes || !Object.keys(manifest.sourceHashes).length || !Object.keys(manifest.outputHashes).length) return {ok:false,reason:"manifest_incomplete"};
  const verifyTree = (dir, hashes, excluded = []) => {
    const actual = {};
    function walk(p) {
      for (const dirent of fs.readdirSync(p, {withFileTypes:true})) {
        const file = path.join(p,dirent.name);
        if (dirent.isSymbolicLink()) throw Error("symlink in candidate tree");
        if (dirent.isDirectory()) walk(file);
        else if (dirent.isFile()) {
          const rel = path.relative(dir,file);
          if (!excluded.includes(rel)) actual[rel] = sha256file(file);
        } else throw Error("unsupported candidate file");
      }
    }
    walk(dir);
    return JSON.stringify(Object.entries(actual).sort()) === JSON.stringify(Object.entries(hashes).sort());
  };
  try {
    if (!verifyTree(basePath,manifest.sourceHashes)) return {ok:false,reason:"base_hash_mismatch"};
    if (!verifyTree(adapterPath,manifest.outputHashes,["myai2-distillation.json"])) return {ok:false,reason:"adapter_hash_mismatch"};
  } catch (e) { return {ok:false,reason:"integrity_error:"+e.message}; }
  if (!Object.keys(manifest.outputHashes).some(p => p.endsWith(".safetensors"))) return {ok:false,reason:"adapter_weights_missing"};
  return {
    ok: true,
    id: entry.id,
    basePath,
    adapterPath,
    runtime: entry.runtime ?? "peft-local",
    manifestStatus: manifest.status,
    rightsRef: entry.rightsRef,
    verifiedAt: new Date().toISOString()
  };
}

function tryReal(p) {
  try { return fs.realpathSync(p); } catch { return null; }
}

/**
 * Resolve the host-selected candidate for chat use.
 * Returns null when disabled/unset/invalid → caller must fall back to normal chat.
 */
export function resolveSelectedCandidate(getConfig, scope, opts = {}) {
  const cfg = readCandidateConfig(getConfig, scope);
  if (!cfg.enabled || !cfg.selectedId) {
    return { candidate: null, fallback: "normal_chat", reason: cfg.reason ?? "no_selection" };
  }
  const entry = cfg.entries.find((e) => e && e.id === cfg.selectedId);
  if (!entry) {
    return { candidate: null, fallback: "normal_chat", reason: "selected_id_not_in_entries" };
  }
  const v = verifyCandidateEntry(entry, opts);
  if (!v.ok) {
    return { candidate: null, fallback: "normal_chat", reason: "verification_failed:" + v.reason, detail: v };
  }
  return { candidate: v, fallback: null, reason: null };
}

/**
 * Build a runCandidate function for model-eval / fusion-evaluation from a verified entry.
 * Actual generation still goes through host-supplied runner (OpenAI-compat or PEFT loader).
 * This function only packages identity + delegates; it never starts training.
 */
export function makeRunCandidateFromEntry(entry, hostRunner) {
  if (typeof hostRunner !== "function") {
    throw new Error("hostRunner required");
  }
  return async function runCandidate(task, runOptions = {}, signal) {
    const started = Date.now();
    try {
      const out = await hostRunner({
        basePath: entry.basePath,
        adapterPath: entry.adapterPath,
        runtime: entry.runtime,
        prompt: task?.prompt ?? task?.input ?? "",
        messages: task?.messages,
        options: runOptions
      }, signal);
      return {
        output: out?.message ?? out?.output ?? null,
        measurements: {
          elapsedMs: Date.now() - started,
          ...(out?.measurements ?? {})
        },
        modelIdentity: {
          candidateId: entry.id,
          basePath: entry.basePath,
          adapterPath: entry.adapterPath,
          runtime: entry.runtime,
          provenance: "host-verified-candidate"
        },
        error: out?.error ?? null
      };
    } catch (e) {
      return {
        output: null,
        measurements: { elapsedMs: Date.now() - started },
        modelIdentity: { candidateId: entry.id, provenance: "host-verified-candidate" },
        error: String(e?.message ?? e)
      };
    }
  };
}

/** Disable / rollback helper: returns config patch that restores normal chat. */
export function disableCandidatePatch() {
  return {
    localCandidates: {
      enabled: false,
      selectedId: null,
      note: "Disabled by explicit operator action; normal upstream chat restored."
    }
  };
}
