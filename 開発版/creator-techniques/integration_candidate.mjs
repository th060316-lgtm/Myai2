/**
 * M3-2 integration candidate (unverified external deliverable).
 *
 * Shows how technique registry outputs can connect to:
 *  - learning-core.mjs experience store shape
 *  - work-executor.mjs skill contract (id / execute / verify)
 *
 * This module does NOT patch or replace existing host files.
 * Internal integration must apply against the full repository.
 *
 * Shared interface change candidates (explicit, not applied):
 *  1. work-executor host.skills may accept a skill whose execute()
 *     shells out to Python technique_core via a trusted host runner.
 *  2. Experience records use the same kind vocabulary as learning-core
 *     (execution | failure | verification | knowledge | observation).
 *  3. resourceDemand fields for #38: optional meta.resourceDemand on
 *     execution results (estimateOrMeasured, kind, bytes/time).
 *
 * Authority / acceptance criteria are never modified by learning.
 */

import { createHash, randomUUID } from "node:crypto";
import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const INTEGRATION_CANDIDATE_VERSION = "0.1.0-m3-2";

const sha256 = (s) => createHash("sha256").update(String(s)).digest("hex");

/**
 * Map a technique_core experience dict into learning-core-compatible entry.
 * Does not write; caller passes to createExperienceStore().record or equivalent.
 */
export function mapTechniqueExperienceToLearning(entry) {
  if (!entry || typeof entry !== "object") throw new Error("entry required");
  const kind = entry.kind || "observation";
  const allowed = new Set([
    "execution", "failure", "decision", "verification", "observation",
    "recompute", "knowledge", "success_condition", "failure_condition",
  ]);
  if (!allowed.has(kind)) throw new Error("unsupported kind: " + kind);
  return {
    kind,
    statement: String(entry.statement || ""),
    scope: entry.scope ?? (entry.technique_id ? `technique:${entry.technique_id}` : null),
    confidence: entry.confidence ?? null,
    provenance: entry.provenance || { ref: "technique_core", kind: "code" },
    premises: [],
    dependsOn: [],
    evidence: Array.isArray(entry.evidence) ? entry.evidence : [],
    // technique-specific extension (learning-core ignores unknown fields if normalized)
    technique_id: entry.technique_id ?? null,
    success: entry.success ?? null,
    conditions: entry.conditions ?? {},
    version: 1,
  };
}

/**
 * Build a work-executor-style trusted skill that delegates to the Python
 * technique runner. Requires a host-supplied allowlist and path boundary.
 *
 * skill.execute(input, ctx) expects:
 *   input.techniqueId, input.payload, input.workDir
 * and returns { ok, result, verification, resourceDemand? }
 */
export function createTechniqueSkill(options = {}) {
  const pythonBin = options.pythonBin || "python3";
  const runnerScript = options.runnerScript || path.join(__dirname, "run_technique_cli.py");
  const skillId = options.id || "m3-2.technique.run";

  async function execute(input, ctx = {}) {
    if (!input || typeof input.techniqueId !== "string") {
      throw new Error("techniqueId required");
    }
    // Only the host owns the directory, permitted roots and deadline. The
    // planner's input is task data, never a source of execution authority.
    if (!options.workRoot || !Array.isArray(options.allowedRoots) || !options.allowedRoots.length)
      throw new Error("trusted workRoot and allowedRoots required");
    const root = fs.realpathSync(options.workRoot);
    const workDir = fs.mkdtempSync(path.join(root, "technique-"));
    const payloadPath = path.join(workDir, `input-${randomUUID()}.json`);
    const outputPath = path.join(workDir, `output-${randomUUID()}.json`);
    const timeoutMs = options.timeoutMs ?? 120000;
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 600000) throw Error("invalid host timeout");
    let success = false;
    try {
    fs.writeFileSync(payloadPath, JSON.stringify({
      technique_id: input.techniqueId,
      input: {...(input.payload || {}), output:path.join(workDir,'artifact'), ffmpeg:undefined},
      work_dir: workDir,
      allowed_roots: [workDir, ...options.allowedRoots.map(r=>fs.realpathSync(r))],
      timeout_s: timeoutMs / 1000,
    }), {encoding:"utf8", flag:"wx", mode:0o600});

    const args = [runnerScript, "--input", payloadPath, "--output", outputPath];
    const result = await runProcess(pythonBin, args, { timeoutMs, signal:ctx.signal });
    if (result.code !== 0) {
      const errText = (result.stderr || result.stdout || "").slice(-1500);
      throw new Error("technique runner failed: " + errText);
    }
    if (!fs.existsSync(outputPath)) throw new Error("runner produced no output file");
    if (fs.statSync(outputPath).size > 1024 * 1024) throw Error("runner output too large");
    const body = JSON.parse(fs.readFileSync(outputPath, "utf8"));
    if (body.ok !== true || body.verification?.ok !== true ||
        !Array.isArray(body.verification.checks) || !body.verification.checks.length ||
        body.verification.checks.some(c=>c.passed !== true)) throw Error("independent technique verification required");
    // optional resource hint for #38
    body.resourceDemand = body.resourceDemand || [
      {
        kind: "cpu_time",
        scope: "technique:" + input.techniqueId,
        estimateOrMeasured: "measured",
        basis: "wall_clock_ms",
        value: result.elapsedMs,
        unit: "ms",
      },
    ];
    body.workDir = workDir;
    success = true;
    return body;
    } finally {
      fs.rmSync(payloadPath, {force:true}); fs.rmSync(outputPath, {force:true});
      if (!success) fs.rmSync(workDir, {recursive:true, force:true});
    }
  }

  async function verify({ input, result }) {
    if (!(result?.ok === true && result.verification?.ok === true &&
      Array.isArray(result.verification.checks) && result.verification.checks.length > 0 &&
      result.verification.checks.every(c=>c.passed === true))) return false;
    const artifacts=result.verification.artifacts;
    if(!result.workDir||!artifacts||!Object.keys(artifacts).length)return false;
    const root=path.join(fs.realpathSync(result.workDir),'artifact');
    for(const [relative,expected] of Object.entries(artifacts)) {
      const file=path.resolve(root,relative);
      if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||fs.lstatSync(file).isSymbolicLink()||
        createHash('sha256').update(fs.readFileSync(file)).digest('hex')!==expected)return false;
    }
    return true;
  }

  return {
    id: skillId,
    execute,
    verify,
    meta: {
      candidate: true,
      integration: "m3-2",
      version: INTEGRATION_CANDIDATE_VERSION,
      note: "Host must inject this skill via trusted host.skills; not loadable from chat JSON.",
    },
  };
}

function runProcess(bin, args, { timeoutMs, signal }) {
  return new Promise((resolve) => {
    const start = Date.now();
    const child = spawn(bin, args, { stdio: ["ignore", "pipe", "pipe"], signal });
    let stdout = "";
    let stderr = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
    }, timeoutMs);
    child.stdout.on("data", (d) => { stdout = (stdout + d.toString()).slice(-65536); });
    child.stderr.on("data", (d) => { stderr = (stderr + d.toString()).slice(-65536); });
    child.on("error", (error) => {
      clearTimeout(timer);
      resolve({ code: null, stdout, stderr: String(error.message), elapsedMs: Date.now() - start });
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr, elapsedMs: Date.now() - start });
    });
  });
}

/**
 * Document-only helper: list proposed interface touch points for internal review.
 */
export function listInterfaceChangeCandidates() {
  return [
    {
      target: "開発版/work-executor.mjs",
      change: "Optional: allow host.skills to include createTechniqueSkill() result",
      risk: "low if host-trusted only; do not accept skill defs from model output",
      regression: "existing aggregate/reconcile/edit jobs; authorize path",
      applied: false,
    },
    {
      target: "開発版/learning-core.mjs",
      change: "Optional: accept mapTechniqueExperienceToLearning() entries",
      risk: "none if PROTECTED_KEYS still enforced",
      regression: "experience kinds validation",
      applied: false,
    },
    {
      target: "#38 resource scheduler",
      change: "Consume resourceDemand[] from technique execution results",
      risk: "schema agreement only; no scheduler replacement",
      regression: "none in this package",
      applied: false,
    },
  ];
}

// Self-check when run directly
if (import.meta.url === `file://${process.argv[1]}`) {
  console.log(JSON.stringify({
    version: INTEGRATION_CANDIDATE_VERSION,
    interfaces: listInterfaceChangeCandidates(),
  }, null, 2));
}
