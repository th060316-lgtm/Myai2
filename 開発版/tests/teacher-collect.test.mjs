// Synthetic tests for teacher-collect (no real model)
import { nearDuplicate, normalizeForDedup, partitionSets, toDistillJsonl } from "../teacher-collect.mjs";
import assert from "node:assert/strict";

assert.equal(normalizeForDedup("  Ａ  B  "), "a b");
assert.ok(nearDuplicate("日本語のテスト", "日本語のテスト"));
assert.ok(!nearDuplicate("全く別の文です", "これは違う内容"));

const records = [
  { status: "SUCCEEDED", prompt: "p1", response: "r1", review: "accepted", teacherModel: "t", promptHash: "a", modelIdentity: {} },
  { status: "SUCCEEDED", prompt: "p2", response: "r2", review: "accepted", teacherModel: "t", promptHash: "b", modelIdentity: {} },
  { status: "SUCCEEDED", prompt: "p3", response: "r3", review: "accepted", teacherModel: "t", promptHash: "c", modelIdentity: {} },
  { status: "SUCCEEDED", prompt: "p4", response: "r4", review: "accepted", teacherModel: "t", promptHash: "d", modelIdentity: {} },
  { status: "FAILED", prompt: "p5", response: null, review: "pending", teacherModel: "t", promptHash: "e" },
];
const parts = partitionSets(records, { trainRatio: 0.5, holdoutRatio: 0.25, seed: 1 });
assert.ok(parts.train.length >= 1);
assert.ok(parts.holdout.length >= 1);
const jsonl = toDistillJsonl(records);
assert.ok(jsonl.includes('"prompt":"p1"'));
assert.throws(() => partitionSets([...records,{status:"SUCCEEDED",prompt:"p6",response:"r6",review:"pending"}], {finalEval:[{prompt:"p1"}]}), /leakage/);
assert.ok(!toDistillJsonl([{status:"PARTIAL",review:"accepted",prompt:"p",response:"r"}]).trim());
console.log("teacher-collect.test.mjs PASS");
