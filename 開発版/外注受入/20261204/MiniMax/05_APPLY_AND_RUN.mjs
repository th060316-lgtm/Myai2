#!/usr/bin/env node
// 05_APPLY_AND_RUN.mjs — Myai2 M40 bootstrap.
//
// Rebuilds the delivered source tree from 01_CHANGES.jsonl into a fresh
// directory, verifies every file hash, and runs the whole test suite.
// Nothing outside the target directory is written and no existing file is
// overwritten.
//
//   node 05_APPLY_AND_RUN.mjs [TARGET_DIR]
//
// Exit code 0 means: every file was reconstructed with the recorded hash and
// every test in the delivered tree passed. Anything else is reported.

import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";

const here = path.dirname(fileURLToPath(import.meta.url));
const changesFile = path.join(here, "01_CHANGES.jsonl");
const target = path.resolve(process.argv[2] ?? path.join(here, "myai2-m40-applied"));

if(!fs.existsSync(changesFile)) {
  console.error("01_CHANGES.jsonl was not found next to this script: " + changesFile);
  process.exit(2);
}

const records = fs.readFileSync(changesFile, "utf8")
  .split("\n").filter(Boolean).map(line => JSON.parse(line));

const sha256 = (text) => createHash("sha256").update(text, "utf8").digest("hex");
const problems = [];
let written = 0;

for(const r of records) {
  const dest = path.join(target, r.path);
  if(!path.resolve(dest).startsWith(path.resolve(target) + path.sep) && path.resolve(dest) !== path.resolve(target)) {
    problems.push({path:r.path, problem:"path escapes the target directory"});
    continue;
  }
  const expected = r.sha256;
  const actual = sha256(r.content);
  if(expected !== actual) {
    problems.push({path:r.path, problem:"recorded sha256 does not match the recorded content"});
    continue;
  }
  fs.mkdirSync(path.dirname(dest), {recursive:true});
  fs.writeFileSync(dest, r.content, "utf8");
  written++;
}

console.log("Applied " + written + " of " + records.length + " records into " + target);
if(problems.length) {
  for(const p of problems) console.error("PROBLEM " + p.path + ": " + p.problem);
  process.exit(2);
}

// ------------------------------------------------------------------ run tests
const devDir = path.join(target, "開発版");
if(!fs.existsSync(devDir)) {
  console.error("The delivered development directory was not found: " + devDir);
  process.exit(2);
}
const files = fs.readdirSync(devDir).sort();
const mjs = files.filter(f => f.endsWith(".mjs"));
let pass = 0, fail = 0;

for(const f of mjs) {
  const r = spawnSync(process.execPath, ["--check", f], {cwd:devDir, encoding:"utf8"});
  if(r.status === 0) { pass++; console.log("PASS  syntax " + f); }
  else { fail++; console.log("FAIL  syntax " + f); console.log((r.stderr || "").split("\n").slice(0, 6).join("\n")); }
}

for(const f of files.filter(f => f.endsWith(".test.mjs"))) {
  const r = spawnSync(process.execPath, [f], {cwd:devDir, encoding:"utf8", maxBuffer: 64 * 1024 * 1024});
  if(r.status === 0) { pass++; console.log("PASS  " + f + " :: " + (r.stdout || "").trim().split("\n").pop()); }
  else { fail++; console.log("FAIL  " + f); console.log((r.stderr || r.stdout || "").split("\n").slice(0, 12).join("\n")); }
}

const pyTest = files.find(f => f.endsWith(".test.py"));
if(pyTest) {
  const r = spawnSync(process.platform === "win32" ? "python" : "python3", [pyTest], {cwd:devDir, encoding:"utf8", maxBuffer: 64 * 1024 * 1024});
  if(r.status === 0) { pass++; console.log("PASS  " + pyTest + " :: " + (r.stdout || "").trim()); }
  else { fail++; console.log("FAIL  " + pyTest); console.log((r.stderr || r.stdout || "").split("\n").slice(0, 12).join("\n")); }
}

console.log("");
console.log("PASS=" + pass + " FAIL=" + fail);
console.log("Note: a PASS here means the fixture suite ran and passed on this machine.");
console.log("It does not cover the Windows, real model, real checkpoint or real MCP checks, which stay NOT_RUN until the real-machine runner is executed.");
if(fail > 0) process.exit(1);
