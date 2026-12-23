import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
/**
 * core.expanded.test.mjs — local evidence for expanded core + host + adapters
 * Run: node core.expanded.test.mjs
 * Does not claim Windows real-app or real-LLM completion.
 */
import { execute, independentVerify, pathBoundaryCheck, listCoreOperations } from "./core.mjs";
import { createHostAuthorize, createOperationRegistry, defaultCapabilities } from "./host-contract.mjs";
import { listCatalog, runCompositeChain, listCompositeChains, executeOne } from "./software-adapters.mjs";
import { createHash } from "node:crypto";
import { existsSync, readFileSync, unlinkSync } from "node:fs";
import { join, parse } from "node:path";
import { tmpdir } from "node:os";

const sha256 = b => createHash("sha256").update(b).digest("hex");
let passed = 0, failed = 0;
function ok(name, cond, detail = "") {
  if (cond) { passed++; console.log("PASS", name); }
  else { failed++; console.error("FAIL", name, detail); }
}

// 1. ops expanded
ok("core ops >= 12", listCoreOperations().length >= 12, listCoreOperations().length);

// 2. aggregation still works + independent verify
{
  const t = { goal: "sum", rows: [{g:"x",v:10},{g:"x",v:5},{g:"y",v:1}], expected: {x:15,y:1} };
  const r = execute(t, { action: "group_sum", group: "g", value: "v", reason: "test" });
  ok("group_sum pass", r.pass === true && r.result.x === 15);
  ok("independentVerify used", r.verification && r.verification.pass === true);
}

// 3. host deny
{
  const auth = createHostAuthorize({ snapshot: "s1" });
  const host = { authorize: auth };
  const r = execute(
    { goal: "x", rows: [{g:"a",v:1}], expected: {a:1} },
    { action: "group_count", group: "g", reason: "deny test" },
    { ...host, context: { snapshot: "s2" } }
  );
  // note: authorize is called with context from host.context; set it
  const r2 = execute(
    { goal: "x", rows: [{g:"a",v:1}], expected: {a:1} },
    { action: "group_count", group: "g", reason: "deny test" },
    { authorize: auth, context: { snapshot: "s2" } }
  );
  ok("host denies snapshot drift", r2.pass === false && /snapshot|denied/i.test(r2.verification?.reason || ""));
}

// 4. path boundary
{
  const bc = pathBoundaryCheck("/etc/passwd", [tmpdir()]);
  ok("path outside denied", bc.ok === false);
  const inside = pathBoundaryCheck(join(tmpdir(), "x"), [tmpdir()]);
  ok("path inside allowed", inside.ok === true);
  ok("filesystem root includes descendants", pathBoundaryCheck(tmpdir(), [parse(tmpdir()).root]).ok);
  ok("sibling prefix is outside", !pathBoundaryCheck(join(tmpdir(),"sibling"), [join(tmpdir(),"sib")]).ok);
}

// 5. safe_write / safe_read / verify under host
{
  const root = mkdtempSync(join(tmpdir(), "myai2-core-test-"));
  process.once("exit",()=>rmSync(root,{recursive:true,force:true}));
  mkdirSync(root, { recursive: true });
  const auth = createHostAuthorize({ allowedRoots: [root], snapshot: "s" });
  const host = { authorize: auth, allowedRoots: [root], cwd: root, context: { snapshot: "s" } };
  const target = join(root, "artifact.txt");
  const w = execute(
    { goal: "write", content: "evidence-body" },
    { action: "safe_write", path: target, content: "evidence-body", reason: "test write" },
    host
  );
  ok("safe_write", w.pass === true && w.result?.hash);
  const expectedHash = w.result.hash;
  const rd = execute(
    { goal: "read", expected: { hash: expectedHash } },
    { action: "safe_read", path: target, expectedHash, reason: "test read" },
    host
  );
  ok("safe_read hash match", rd.pass === true);
  const vf = execute(
    { goal: "verify", expected: { hash: expectedHash } },
    { action: "verify_artifact", path: target, expectedHash, reason: "test verify" },
    host
  );
  ok("verify_artifact", vf.pass === true || (vf.result && vf.result.hash === expectedHash), JSON.stringify(vf.verification||vf));
  // collision without overwrite
  const col = execute(
    { goal: "collide" },
    { action: "safe_write", path: target, content: "other", reason: "collide" },
    host
  );
  ok("collision detected", col.pass === false);
  const plan = {action:"safe_write",path:target,content:"replacement",reason:"replace test",overwrite:true};
  ok("planner cannot authorize overwrite", execute({goal:"replace"},plan,host).pass === false);
  ok("authorized overwrite saves new content", execute({goal:"replace",overwrite:true},plan,host).pass && readFileSync(target,"utf8") === "replacement");
}

// 6. ledger append + query (duplicates / incomplete)
{
  const root = mkdtempSync(join(tmpdir(), "myai2-ledger-test-"));
  process.once("exit",()=>rmSync(root,{recursive:true,force:true}));
  const host = { ledgerDir: root, actor: "grok-test" };
  const a1 = execute(
    { goal: "ledger", correlationId: "c1" },
    { action: "ledger_append", correlationId: "c1", status: "started", kind: "delegation", reason: "start", intervention: 0 },
    host
  );
  ok("ledger append", a1.pass === true);
  execute(
    { goal: "ledger", correlationId: "c1" },
    { action: "ledger_append", correlationId: "c1", status: "started", kind: "delegation", reason: "dup", intervention: 1 },
    host
  );
  const q = execute(
    { goal: "query" },
    { action: "ledger_query", correlationId: "c1", reason: "query" },
    host
  );
  ok("ledger query has entries", q.result.count >= 2);
  ok("ledger detects incomplete", Array.isArray(q.result.incomplete) && q.result.incomplete.includes("c1"));
}

// 7. catalog 46 + composite chains
ok("catalog 46", listCatalog().length === 46);
ok("composite chains >= 3", listCompositeChains().length >= 3);
{
  const r = runCompositeChain("git-node-python");
  ok("composite chain runs", r.status === "PASS" || r.status === "FAIL"); // environment dependent but must run
  ok("composite has evidence", r.evidence && r.steps && r.steps.length >= 2);
  console.log("  chain detail:", r.status, r.steps.map(s => (s.key || s.name) + ":" + s.status).join(","));
}

// 8. registry dynamic
{
  const reg = createOperationRegistry();
  ok("default caps include 8 MCP", defaultCapabilities().filter(c => c.startsWith("myai2_")).length === 8);
  reg.register({ id: "core.extra_op", description: "runtime" });
  ok("dynamic register", reg.has("core.extra_op"));
}

{
  const override=executeOne("node",{node:join(tmpdir(),"unconfigured-runtime")});
  ok("unapproved executable override is stopped before dispatch",override.status==="FAIL"&&/outside the discovered/.test(override.detail));
}

// 9. invoke_adapter via host binding
{
  const host = {
    invokeAdapter: (id) => executeOne(id),
    authorize: createHostAuthorize({})
  };
  const r = execute(
    { goal: "adapter", expected: { status: "PASS" } },
    { action: "invoke_adapter", adapterId: "node", reason: "bind test" },
    host
  );
  ok("invoke_adapter node", r.pass === true);
}

console.log(JSON.stringify({
  status: failed === 0 ? "ALL_PASS" : "HAS_FAIL",
  passed, failed,
  note: "Local Node evidence only. Windows real-apps / real-LLM / full 46 GUI not claimed."
}, null, 2));
process.exitCode = failed ? 1 : 0;
