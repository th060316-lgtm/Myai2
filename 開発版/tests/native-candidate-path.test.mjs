// Fixture tests for native-candidate-path
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import assert from "node:assert/strict";
import {
  readCandidateConfig, verifyCandidateEntry, resolveSelectedCandidate, disableCandidatePatch
} from "../native-candidate-path.mjs";
import {createHash} from "node:crypto";

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "myai2-cand-"));
const base = path.join(tmp, "base");
const adapter = path.join(tmp, "adapter");
fs.mkdirSync(base);
fs.mkdirSync(adapter);
fs.writeFileSync(path.join(base,"model.safetensors"),"base");
fs.writeFileSync(path.join(adapter, "adapter_model.safetensors"), "fake");
const hash = p => createHash("sha256").update(fs.readFileSync(p)).digest("hex");
fs.writeFileSync(path.join(adapter, "myai2-distillation.json"), JSON.stringify({
  status: "ADAPTER_CANDIDATE", rightsAcknowledgement: "test-rights", base,
  sourceHashes:{"model.safetensors":hash(path.join(base,"model.safetensors"))},
  outputHashes:{"adapter_model.safetensors":hash(path.join(adapter,"adapter_model.safetensors"))},
  datasetHashes:{train:"a".repeat(64)}
}));

const entry = { id: "c1", basePath: base, adapterPath: adapter, runtime: "peft-local", rightsRef: "test-rights" };
const v = verifyCandidateEntry(entry,{allowedRoots:[tmp]});
assert.equal(v.ok, true, JSON.stringify(v));

const getConfig = () => ({
  localCandidates: {
    enabled: true,
    selectedId: "c1",
    entries: [entry]
  }
});
const resolved = resolveSelectedCandidate(getConfig, "workspace",{allowedRoots:[tmp]});
assert.ok(resolved.candidate);
assert.equal(resolved.fallback, null);
assert.equal(verifyCandidateEntry(entry).ok,false);
fs.writeFileSync(path.join(adapter,"adapter_model.safetensors"),"tampered");
assert.equal(verifyCandidateEntry(entry,{allowedRoots:[tmp]}).reason,"adapter_hash_mismatch");

const off = readCandidateConfig(() => ({}));
assert.equal(off.enabled, false);

const patch = disableCandidatePatch();
assert.equal(patch.localCandidates.enabled, false);
console.log("native-candidate-path.test.mjs PASS");
fs.rmSync(tmp, { recursive: true, force: true });
