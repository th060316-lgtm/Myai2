/**
 * core.mjs — expanded practical executor (Grok ownership)
 * Beyond original 3 aggregation ops. Host-controlled only.
 * Independent verification; model self-declare is never PASS basis.
 */
import { recordReconcile } from "./reconcile-core.mjs";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, lstatSync, realpathSync, renameSync, rmSync } from "node:fs";
import { join, resolve, dirname, basename, isAbsolute, relative, sep } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { executeOne } from "./software-adapters.mjs";

const sha256 = (buf) => createHash("sha256").update(buf).digest("hex");


export const CORE_OPERATIONS = [
  "group_sum", "group_count", "record_reconcile",
  "invoke_adapter", "chain_adapters",
  "safe_read", "safe_write", "verify_artifact",
  "ledger_append", "ledger_query",
  "path_boundary_check", "snapshot_compare"
];

function assertTask(task) {
  if (!task || typeof task !== "object") throw Error("invalid task");
}
function assertPlan(plan, allowed) {
  if (!plan || typeof plan !== "object") throw Error("invalid plan");
  if (!allowed.includes(plan.action)) throw Error("action not allowed: " + String(plan.action));
  if (typeof plan.reason !== "string" || !plan.reason.trim()) throw Error("plan.reason required");
}

/** Independent verification — never trusts plan.selfPass or model text. */
export function independentVerify(actual, expected, mode = "deep") {
  if (expected === undefined) return { pass: false, reason: "no expected" };
  if (mode === "keys") {
    const a = Object.keys(actual || {}).sort();
    const e = Object.keys(expected || {}).sort();
    const pass = JSON.stringify(a) === JSON.stringify(e);
    return { pass, reason: pass ? "keys match" : "key mismatch", actualKeys: a, expectedKeys: e };
  }
  if (mode === "hash") {
    const ah = typeof actual === "string" ? sha256(Buffer.from(actual)) : sha256(Buffer.from(JSON.stringify(actual)));
    const eh = typeof expected === "string" ? expected : (expected.hash || expected);
    return { pass: ah === eh, reason: ah === eh ? "hash match" : "hash mismatch", actualHash: ah, expectedHash: eh };
  }
  try {
    const pass = isDeepStrictEqual(actual, expected);
    return { pass, reason: pass ? "deep equal" : "value mismatch", actual, expected };
  } catch {
    return { pass: false, reason: "compare failed" };
  }
}

/** Path boundary with realpath; detects symlink/reparse. */
export function pathBoundaryCheck(targetPath, allowedRoots = [], opts = {}) {
  if (typeof targetPath !== "string" || !targetPath.trim()) return { ok: false, reason: "empty path" };
  let real;
  try {
    const abs = isAbsolute(targetPath) ? targetPath : resolve(opts.cwd || process.cwd(), targetPath);
    if (existsSync(abs)) real = realpathSync(abs);
    else {
      const parent = dirname(abs);
      if (!existsSync(parent)) return { ok: false, reason: "parent missing", abs };
      real = join(realpathSync(parent), basename(abs));
    }
  } catch (e) {
    return { ok: false, reason: "realpath failed: " + e.message };
  }
  const roots = (allowedRoots.length ? allowedRoots : [opts.cwd || process.cwd()]).map(r => {
    try { return realpathSync(r); } catch { return resolve(r); }
  });
  const inside = roots.some(root => {
    const relativePath = relative(root, real);
    return !isAbsolute(relativePath) && relativePath !== ".." && !relativePath.startsWith(".." + sep);
  });
  let link = false;
  try {
    const st = lstatSync(existsSync(targetPath) ? targetPath : dirname(targetPath));
    link = st.isSymbolicLink();
  } catch {}
  return { ok: inside, reason: inside ? (link ? "inside (symlink resolved)" : "inside") : "outside allowed roots", real, roots, isSymlink: link };
}

function runAggregation(task, plan) {
  if (!Array.isArray(task.rows) || !task.rows.length || !task.expected || typeof task.expected !== "object" || Array.isArray(task.expected)) {
    throw Error("invalid aggregation task");
  }
  if (!["group_sum", "group_count"].includes(plan.action) || typeof plan.group !== "string") throw Error("invalid aggregation plan");
  const counts = new Map();
  for (const row of task.rows) {
    if (!Object.hasOwn(row, plan.group) || typeof row[plan.group] !== "string") throw Error("invalid grouping column");
    const key = row[plan.group];
    let amount = 1;
    if (plan.action === "group_sum") {
      if (typeof plan.value !== "string" || !Object.hasOwn(row, plan.value) || !Number.isFinite(row[plan.value])) throw Error("invalid numeric column");
      amount = row[plan.value];
    }
    counts.set(key, (counts.get(key) ?? 0) + amount);
  }
  const result = Object.fromEntries(counts);
  const v = independentVerify(result, task.expected, "deep");
  return { result, pass: v.pass, expected: task.expected, verification: v };
}

function invokeAdapterOp(task, plan, host) {
  const id = plan.adapterId || plan.key || task.adapterId;
  if (!id) throw Error("adapterId required");
  if (typeof host.invokeAdapter === "function") {
    const r = host.invokeAdapter(id, host.adapterOverrides || {});
    const expected = task.expected || { status: "PASS" };
    const pass = r?.status === "PASS" && (expected.status ?? "PASS") === "PASS";
    return { result: r, pass, expected, verification: independentVerify(r?.status, expected.status || "PASS", "deep") };
  }
  try {
    const r = executeOne(id, host.adapterOverrides || {});
    const expected = task.expected || { status: "PASS" };
    const pass = !!(r && r.status === "PASS");
    return { result: r, pass, expected, verification: { pass, reason: pass ? "adapter PASS" : "adapter not PASS" } };
  } catch (e) {
    return { result: null, pass: false, expected: task.expected, verification: { pass: false, reason: "invoke_adapter: " + e.message } };
  }
}

function chainAdaptersOp(task, plan, host) {
  const chain=task.chain || plan.chain;
  if(!Array.isArray(chain)||chain.length<2)throw Error("chain requires >=2 steps");
  const details=[];let complete=true;
  for(const step of chain){
    const id=step.adapterId||step.key;
    const run=(adapterId)=>execute({goal:task.goal,expected:{status:"PASS"}},{action:"invoke_adapter",adapterId,reason:plan.reason},host);
    let out=run(id);details.push({id,...out});
    if(!out.pass){
      const alt=id==="python313"?"python312":null;
      if(alt&&Array.isArray(task.recovery)&&task.recovery.includes(alt)){out=run(alt);details.push({id:alt,recovery:true,...out});}
    }
    if(!out.pass){complete=false;break;}
  }
  return {result:{steps:details.length,details},pass:complete,expected:{allPass:true},verification:{pass:complete,reason:complete?"all steps checked":"chain incomplete"}};
}

function safeReadOp(task, plan, host) {
  const p = plan.path || task.path;
  const roots = host.allowedRoots || [];
  const check = pathBoundaryCheck(p, roots, { cwd: host.cwd });
  if (!check.ok) return { result: null, pass: false, expected: task.expected, verification: { pass: false, reason: check.reason }, boundary: check };
  if (!existsSync(check.real)) return { result: null, pass: false, expected: task.expected, verification: { pass: false, reason: "file missing" }, boundary: check };
  const buf = readFileSync(check.real);
  const content = plan.encoding === "buffer" ? buf : buf.toString(plan.encoding || "utf8");
  const h = sha256(buf);
  const expectedHash = task.expected?.hash;
  const pass = !!expectedHash && h === expectedHash;
  return {
    result: { path: check.real, hash: h, size: buf.length, preview: typeof content === "string" ? content.slice(0, 200) : undefined },
    pass,
    expected: task.expected || { hash: h },
    verification: expectedHash ? independentVerify(h, expectedHash) : { pass: false, reason: "read without independent expected hash" },
    boundary: check
  };
}

function safeWriteOp(task, plan, host) {
  const p = plan.path || task.path;
  const roots = host.allowedRoots || [];
  const check = pathBoundaryCheck(p, roots, { cwd: host.cwd });
  if (!check.ok) return { result: null, pass: false, expected: task.expected, verification: { pass: false, reason: check.reason }, boundary: check };
  const overwrite = task.overwrite === true;
  if (!overwrite && existsSync(check.real)) {
    return { result: null, pass: false, expected: task.expected, verification: { pass: false, reason: "output collision; authorize overwrite in the task" }, boundary: check };
  }
  mkdirSync(dirname(check.real), { recursive: true });
  const data = plan.content != null ? plan.content : task.content;
  if (data == null) throw Error("content required");
  const buf = Buffer.isBuffer(data) ? data : Buffer.from(String(data), plan.encoding || "utf8");
  if (overwrite) {
    const staging = join(dirname(check.real), ".myai2-write-" + randomUUID());
    try {
      const mode = existsSync(check.real) ? lstatSync(check.real).mode & 0o777 : 0o666;
      writeFileSync(staging, buf, { flag: "wx", mode });
      renameSync(staging, check.real);
    } finally {
      rmSync(staging, { force: true });
    }
  } else {
    writeFileSync(check.real, buf, { flag: "wx" });
  }
  const h = sha256(readFileSync(check.real));
  const pass=h===sha256(buf)&&(!task.expected?.hash||h===task.expected.hash);
  return { result: { path: check.real, hash: h, size: buf.length }, pass, expected: task.expected, verification: { pass, reason: "write readback" }, boundary: check };
}

function verifyArtifactOp(task, plan, host) {
  const p = plan.path || task.path;
  const roots = host.allowedRoots || [];
  const check = pathBoundaryCheck(p, roots, { cwd: host.cwd });
  if (!check.ok || !existsSync(check.real)) {
    return { result: null, pass: false, expected: task.expected, verification: { pass: false, reason: check.reason || "missing" } };
  }
  const buf = readFileSync(check.real);
  const h = sha256(buf);
  const expectedHash = task.expected?.hash;
  const v = expectedHash ? independentVerify(h, expectedHash) : { pass: false, reason: "no independent expected hash", hash: h };
  return { result: { path: check.real, hash: h, size: buf.length }, pass: v.pass, expected: task.expected, verification: v };
}

function ledgerPath(host) {
  const root = host.ledgerDir || host.storageRoot || join(process.cwd(), ".myai2-ledger");
  mkdirSync(root, { recursive: true });
  return join(root, "ledger.jsonl");
}

function ledgerAppendOp(task, plan, host) {
  const entry = {
    id: plan.id || randomUUID(),
    ts: new Date().toISOString(),
    kind: plan.kind || "event",
    correlationId: plan.correlationId || task.correlationId || null,
    actor: plan.actor || host.actor || "unknown",
    action: plan.ledgerAction || plan.action,
    status: plan.status || "recorded",
    intervention: plan.intervention || 0,
    quotaUsed: plan.quotaUsed || 0,
    durationMs: plan.durationMs || 0,
    resumeFrom: plan.resumeFrom || null,
    payload: plan.payload || task.payload || null,
    parentSnapshot: plan.parentSnapshot || host.context?.snapshot || null
  };
  writeFileSync(ledgerPath(host), JSON.stringify(entry) + "\n", { flag: "a" });
  return { result: { id: entry.id, written: true }, pass: true, expected: { written: true }, verification: { pass: true, reason: "appended" } };
}

function ledgerQueryOp(task, plan, host) {
  const p = ledgerPath(host);
  if (!existsSync(p)) return { result: { entries: [] }, pass: true, expected: task.expected, verification: { pass: true, reason: "empty ledger" } };
  const lines = readFileSync(p, "utf8").trim().split("\n").filter(Boolean);
  let entries = lines.map(l => { try { return JSON.parse(l); } catch { return null; } }).filter(Boolean);
  if (plan.correlationId) entries = entries.filter(e => e.correlationId === plan.correlationId);
  if (plan.actor) entries = entries.filter(e => e.actor === plan.actor);
  if (plan.kind) entries = entries.filter(e => e.kind === plan.kind);
  const byCorr = new Map();
  for (const e of entries) {
    if (!e.correlationId) continue;
    if (!byCorr.has(e.correlationId)) byCorr.set(e.correlationId, []);
    byCorr.get(e.correlationId).push(e);
  }
  const duplicates = [], incomplete = [];
  for (const [cid, list] of byCorr) {
    const statuses = list.map(x => x.status);
    if (list.length > 1 && new Set(list.map(x => x.action + ":" + x.status)).size < list.length) duplicates.push(cid);
    if (!statuses.includes("done") && !statuses.includes("accepted") && !statuses.includes("closed")) incomplete.push(cid);
  }
  return {
    result: { count: entries.length, entries: entries.slice(-50), duplicates, incomplete },
    pass: true,
    expected: task.expected,
    verification: { pass: true, reason: "query ok" }
  };
}

export function execute(task, plan, host = {}) {
  assertTask(task);
  assertPlan(plan, CORE_OPERATIONS);

  if (typeof host.authorize === "function") {
    const verdict = host.authorize({
      operationId: "core." + plan.action,
      input: { taskGoal: task.goal, plan },
      context: host.context || {}
    });
    if (verdict?.allowed !== true) {
      return {
        result: null, pass: false, expected: task.expected,
        verification: { pass: false, reason: "host denied: " + (verdict?.reason || "no explicit verdict") },
        authority: verdict
      };
    }
  }

  switch (plan.action) {
    case "record_reconcile": return recordReconcile(task,plan);
    case "group_sum":
    case "group_count":
      return runAggregation(task, plan);
    case "invoke_adapter":
      return invokeAdapterOp(task, plan, host);
    case "chain_adapters":
      return chainAdaptersOp(task, plan, host);
    case "safe_read":
      return safeReadOp(task, plan, host);
    case "safe_write":
      return safeWriteOp(task, plan, host);
    case "verify_artifact":
      return verifyArtifactOp(task, plan, host);
    case "ledger_append":
      return ledgerAppendOp(task, plan, host);
    case "ledger_query":
      return ledgerQueryOp(task, plan, host);
    case "path_boundary_check": {
      const roots = host.allowedRoots || [];
      const check = pathBoundaryCheck(plan.path || task.path, roots, { cwd: host.cwd });
      const pass = check.ok === true;
      return { result: check, pass, expected: { ok: true }, verification: { pass, reason: check.reason } };
    }
    case "snapshot_compare": {
      const a = plan.snapshotA || task.snapshotA;
      const b = plan.snapshotB || task.snapshotB;
      if (typeof a !== "string" || typeof b !== "string") throw Error("snapshotA/B required");
      const pass = a === b;
      return {
        result: { match: pass, a: a.slice(0, 16), b: b.slice(0, 16) },
        pass, expected: { match: true },
        verification: { pass, reason: pass ? "snapshots identical" : "snapshot drift" }
      };
    }
    default:
      throw Error("unhandled action: " + plan.action);
  }
}

export function parseTask(body) {
  const m = body.match(/```myai-task\s*\n([\s\S]*?)\n```/);
  if (!m) throw Error("Medium task contract missing");
  const t = JSON.parse(m[1]);
  if (typeof t.goal !== "string" || !t.goal.trim()) throw Error("task goal missing");
  return t;
}

export function parent(body, label) {
  const matches = [...body.matchAll(new RegExp("^" + label + ": #([1-9][0-9]*)\\s*$", "gm"))];
  if (matches.length !== 1) throw Error("one explicit " + label + " required");
  return Number(matches[0][1]);
}

export function listCoreOperations() {
  return CORE_OPERATIONS.slice();
}
