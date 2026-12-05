/**
 * host-contract.mjs — authority, capability, path, schema gate (Grok)
 * Model-declared authority is never trusted. Host decides via:
 * parent/snapshot consistency, capability registry, input schema, allowed routes.
 */
import { pathBoundaryCheck } from "./core.mjs";
import { createHash } from "node:crypto";

const sha256 = s => createHash("sha256").update(String(s)).digest("hex");

/** Capability registry: existing 8 MCP tools + core practical ops */
const DEFAULT_CAPABILITIES = new Set([
  "myai2_context", "myai2_execute", "myai2_record", "myai2_history",
  "myai2_language", "myai2_source", "myai2_decision", "myai2_decision_history",
  "core.group_sum", "core.group_count", "core.record_reconcile",
  "core.invoke_adapter", "core.chain_adapters",
  "core.safe_read", "core.safe_write", "core.verify_artifact",
  "core.ledger_append", "core.ledger_query",
  "core.path_boundary_check", "core.snapshot_compare"
]);

const ALLOWED_ROUTES = new Set([
  "local_execute", "local_verify", "ledger", "adapter", "document_local", "goal_read"
]);

/**
 * Create a host authorize function.
 * @param {object} opts
 * @param {string} opts.snapshot - current goal snapshot hash
 * @param {object} opts.ids - {project, longTerm, major, medium}
 * @param {string[]} opts.allowedRoots
 * @param {Set|string[]} opts.capabilities - extra allowed ops
 * @param {Set|string[]} opts.routes
 */
export function createHostAuthorize(opts = {}) {
  const caps = new Set([...DEFAULT_CAPABILITIES, ...(opts.capabilities || [])]);
  const routes = new Set([...(opts.routes || ALLOWED_ROUTES)]);
  const roots = opts.allowedRoots || [];
  const expectedSnapshot = opts.snapshot || null;
  const ids = opts.ids || null;

  return function authorize({ operationId, input, context }) {
    const evidence = [];
    // 1. capability
    if (!caps.has(operationId)) {
      return {
        allowed: false,
        reason: "operation not in capability registry: " + operationId,
        scope: "capability",
        authorityChecked: true,
        evidence
      };
    }
    evidence.push({ check: "capability", ok: true, operationId });

    // 2. snapshot consistency (if host has one)
    if (expectedSnapshot && context?.snapshot !== expectedSnapshot) {
      return {
        allowed: false,
        reason: "snapshot drift; refresh context",
        scope: "snapshot",
        authorityChecked: true,
        evidence
      };
    }
    if (expectedSnapshot) evidence.push({ check: "snapshot", ok: true });

    // 3. parent/ids consistency
    if (ids) {
      for (const k of ["project", "longTerm", "major", "medium"]) {
        if (ids[k] != null && ids[k] !== context?.ids?.[k]) {
          return {
            allowed: false,
            reason: `parent id mismatch on ${k}`,
            scope: "parent",
            authorityChecked: true,
            evidence
          };
        }
      }
      evidence.push({ check: "parent", ok: true });
    }

    // 4. route
    const route = context?.route || input?.route || "local_execute";
    if (!routes.has(route)) {
      return {
        allowed: false,
        reason: "route not permitted: " + route,
        scope: "route",
        authorityChecked: true,
        evidence
      };
    }
    evidence.push({ check: "route", ok: true, route });

    // 5. path boundary for path-bearing ops
    if (operationId.includes("safe_") || operationId.includes("path_") || operationId.includes("verify_artifact")) {
      const p = input?.plan?.path || input?.path || context?.path;
      if (p) {
        const bc = pathBoundaryCheck(p, roots, { cwd: opts.cwd });
        if (!bc.ok) {
          return {
            allowed: false,
            reason: "path boundary: " + bc.reason,
            scope: "path",
            authorityChecked: true,
            evidence: [...evidence, { check: "path", ok: false, ...bc }]
          };
        }
        evidence.push({ check: "path", ok: true, real: bc.real });
      }
    }

    // 6. light input schema for known ops
    if (operationId === "core.chain_adapters") {
      const chain = input?.plan?.chain || input?.chain;
      if (!Array.isArray(chain) || chain.length < 2) {
        return {
          allowed: false,
          reason: "chain_adapters requires chain length >= 2",
          scope: "schema",
          authorityChecked: true,
          evidence
        };
      }
    }

    return {
      allowed: true,
      reason: "host checks passed",
      scope: "host",
      authorityChecked: true,
      evidence
    };
  };
}

/**
 * Dynamic operation registry (existing 8 + new practical ops).
 */
export function createOperationRegistry(extra = []) {
  const map = new Map();
  for (const id of DEFAULT_CAPABILITIES) map.set(id, { id, source: "default" });
  for (const e of extra) {
    const id = typeof e === "string" ? e : e.id;
    map.set(id, typeof e === "string" ? { id, source: "extra" } : { ...e, source: e.source || "extra" });
  }
  return {
    has: (id) => map.has(id),
    get: (id) => map.get(id),
    list: () => [...map.values()],
    register(op) {
      if (!op || !op.id) throw Error("op.id required");
      if (map.has(op.id) && !op.overwrite) throw Error("already registered: " + op.id);
      map.set(op.id, { ...op, source: op.source || "runtime" });
      return true;
    },
    unregister(id) { return map.delete(id); }
  };
}

export function defaultCapabilities() {
  return [...DEFAULT_CAPABILITIES];
}
