/**
 * G60 integration / regression harness (fixture, no real GitHub)
 */
import { createHash } from "node:crypto";
import { writeFileSync, mkdirSync, readFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { listCatalog, executeAll, verifyBatch, compositeRoutes } from "./software-adapters.mjs";
import { createIntelligenceProvider } from "./intelligence-provider-stub.mjs";

const outDir = process.env.MYAI2_TEST_OUT || join(process.cwd(), "test-out");
mkdirSync(outDir, { recursive: true });
const log = [];
function rec(name, ok, detail) {
  const e = { name, ok, detail, ts: new Date().toISOString() };
  log.push(e);
  console.log(`[${ok ? "PASS" : "FAIL"}] ${name}: ${detail}`);
  return e;
}

// 1. Catalog completeness
const cat = listCatalog();
rec("catalog_46", cat.length === 46, `count=${cat.length}`);

// 2. Adapters batch
const results = executeAll({});
const summary = verifyBatch(results);
rec("adapters_batch", summary.total === 46, JSON.stringify(summary));
writeFileSync(join(outDir, "adapter-results.json"), JSON.stringify({ summary, results }, null, 2));

// 3. Composite routes present
const routes = compositeRoutes();
rec("composite_routes", routes.length >= 3, `routes=${routes.length}`);

// 4. Intelligence provider contract
const evidenceLog = [];
const host = {
  workspaceRoot: outDir,
  storageRoot: outDir,
  async authorize() { return { allowed: true, reason: "fixture", scope: { project: 1 } }; },
  async recordEvidence(e) { evidenceLog.push(e); return "ev-" + evidenceLog.length; },
  async runCapability() { return { status: "SUCCEEDED" }; },
  async runModel() { return { text: "fixture" }; }
};
const provider = createIntelligenceProvider(host);
const ops = await provider.listOperations();
rec("provider_list", Array.isArray(ops) && ops.length >= 3, `ops=${ops.length}`);
const ex = await provider.execute({ operationId: "model.inventory", input: {}, context: { ids: { project: 1 } } });
rec("provider_execute", ex.status === "SUCCEEDED", JSON.stringify(ex.status));
const bad = await provider.execute({ operationId: "no.such", input: {} });
rec("provider_unknown", bad.status === "FAILED" || bad.status === "BLOCKED", bad.status);

// 5. thinking-mcp syntax
import { execFileSync } from "node:child_process";
try {
  execFileSync("node", ["--check", "thinking-mcp.mjs"], { cwd: process.cwd() });
  rec("thinking_mcp_syntax", true, "ok");
} catch (e) {
  rec("thinking_mcp_syntax", false, String(e.message));
}

// 6. goal-catalog / capability present
rec("goal_catalog_present", existsSync("goal-catalog.mjs"), "file");
rec("capability_inventory_present", existsSync("capability-inventory.mjs"), "file");
rec("software_adapters_present", existsSync("software-adapters.mjs"), "file");

// Summary
const passed = log.filter(x => x.ok).length;
const failed = log.filter(x => !x.ok).length;
const report = { passed, failed, total: log.length, log, adapterSummary: summary };
writeFileSync(join(outDir, "g60-test-report.json"), JSON.stringify(report, null, 2));
console.log(JSON.stringify({ passed, failed, total: log.length }, null, 2));
process.exit(failed > 0 ? 1 : 0);
