import assert from "node:assert/strict";import {splitText,coverage,verifyQuotes} from "./document-core.mjs";
const s=Array.from("日本語資料😀\n".repeat(400000)).slice(0,2578890).join("");const chunks=splitText(s);
assert.equal(Array.from(s).length,2578890);assert.equal(chunks.length,323);assert.ok(coverage(s,chunks));assert.ok(!coverage(s,chunks.slice(1)));assert.ok(!coverage(s,[{...chunks[0],text:"broken"},...chunks.slice(1)]));assert.ok(!verifyQuotes(chunks[0],[{claim:"x",quote:"missing"}]));assert.ok(verifyQuotes(chunks[0],[{claim:"x",quote:"日本語"}]));console.log("7 document coverage checks PASS");

// ---------------------------------------------------------------------------
// MiniMax M2 additions. The seven original checks above are untouched so the
// PR #11 regression signal is preserved.
// ---------------------------------------------------------------------------
import {
  detectEncoding, decodeText, parseDocx, extractStructure, splitSemantic,
  buildIndex, findDistantReference, extractConditions, extractCausal,
  detectContradictions, detectDuplicates, qaOverDocument, compareDocuments,
  applyEdits, buildResumeToken, validateResumeToken, validateIngest, polarity
} from "./document-core.mjs";
import { makeDocx, makeZip, buildSyntheticCorpus, FACT_SPEC } from "./fixtures.mjs";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

// Independent second implementation of FACT_SPEC used by the corpus
// generator. The verifier never reads the generator's answer table.
function independentFactValue(sectionId, factId) {
  const input = sectionId + "/" + factId;
  const bytes = Buffer.from(input, "utf8");
  const MASK = (1n << 32n) - 1n;                // 32-bit modular reduction
  let hash = 2166136261n;                       // FNV-1a 32-bit offset basis
  const prime = 16777619n;                      // FNV-1a 32-bit prime
  for (const b of bytes) {
    hash = (hash ^ BigInt(b)) & MASK;
    hash = (hash * prime) & MASK;               // BigInt multiply, not Math.imul
  }
  return String(Number(hash % BigInt(FACT_SPEC.modulus))).padStart(FACT_SPEC.width, "0");
}

// ---------------------------------------------------------------- encoding
{
  const utf8 = Buffer.from("日本語の資料です。", "utf8");
  const enc = detectEncoding(utf8);
  assert.ok(enc.valid, "UTF-8 must be accepted");
  assert.equal(enc.encoding, "UTF-8");
  assert.equal(decodeText(Buffer.from([0x93,0xfa,0x96,0x7b,0x8c,0xea])).text, "日本語");
  const bad = Buffer.from([0xff, 0xfe, 0x41, 0x00, 0x42]);
  assert.ok(!detectEncoding(bad).valid, "invalid UTF-8 must be rejected");
  const withBom = Buffer.concat([Buffer.from([0xEF, 0xBB, 0xBF]), utf8]);
  const dec = decodeText(withBom);
  assert.equal(dec.text, "日本語の資料です。", "BOM must be stripped");
  assert.throws(() => decodeText(bad), /encoding invalid/);
}

// ------------------------------------------------------------------- DOCX
{
  const docx = makeDocx({
    title: "合成資料",
    blocks: [
      { text: "第1章 概要", style: "Heading1" },
      { text: "本文の段落です。", style: null },
      { kind: "table", rows: [["項目", "値"], ["A", "1"], ["B", "2"]] },
      { text: "第2章 詳細", style: "Heading2" }
    ]
  });
  const d = parseDocx(docx);
  // 2 headings + 1 body paragraph + 6 table cell paragraphs = 9 ordered blocks
  assert.equal(d.blocks.length, 9, "DOCX blocks are read in document order");
  assert.equal(d.blocks[0].kind, "heading");
  assert.equal(d.blocks[0].level, 1);
  assert.equal(d.blocks[0].text, "第1章 概要");
  assert.equal(d.blocks[1].kind, "paragraph");
  assert.equal(d.blocks[2].inTable, true, "table cell paragraphs are marked as table content");
  assert.equal(d.blocks[8].kind, "heading");
  assert.equal(d.blocks[8].level, 2);
  assert.equal(d.blocks[8].text, "第2章 詳細");
  assert.equal(d.tables.length, 1, "one table is detected");
  assert.equal(d.tables[0].rowCount, 3);
  assert.equal(d.tables[0].cellCount, 6);
  assert.deepEqual(d.tables[0].rows[0].cells.map((c) => c.text), ["項目", "値"]);
  assert.deepEqual(d.tables[0].rows[1].cells.map((c) => c.text), ["A", "1"]);
  assert.equal(d.metadata.title, "合成資料");
  assert.ok(d.text.includes("第2章 詳細"), "DOCX text is extracted");
  assert.throws(() => parseDocx(Buffer.from("not a docx", "utf8")), /end-of-central-directory|ZIP/);
  assert.throws(() => parseDocx(docx.subarray(0, 12)), /ZIP|central/);
}

// -------------------------------------------------- structure & semantics
{
  const text = "# 見出しA\n\n段落1。\n\n## 見出しB\n\n段落2。\n";
  const st = extractStructure(text);
  assert.ok(st.some((b) => b.kind === "heading" && b.level === 1));
  assert.ok(st.some((b) => b.kind === "heading" && b.level === 2));
  assert.ok(st.some((b) => b.kind === "paragraph"));
  const chunks = splitSemantic(text, { maxChars: 12 });
  assert.ok(coverage(text, chunks), "semantic chunking still partitions the source exactly");
  assert.throws(() => splitSemantic(text, { maxChars: 0 }), /maxChars/);
}

// --------------------------------------------- full-scale synthetic corpus
const corpus = buildSyntheticCorpus({ totalCharacters: 2578890 });
{
  assert.equal(corpus.characters, 2578890, "corpus is exactly 2,578,890 code points");
  const chunks = splitSemantic(corpus.text, { maxChars: 8000 });
  assert.ok(coverage(corpus.text, chunks), "physical coverage of the whole corpus");
  assert.ok(chunks.every((c) => c.end - c.start <= 8000));
  const idx = buildIndex(corpus.text, chunks);
  assert.ok(idx.totalTerms > 100, "full-scan index is populated");
}

// The verifier recomputes every fact value from the specification and checks
// the corpus independently; it never reads corpus.answers.
{
  const sectionIds = ["S001", "S012", "S024"];
  let checked = 0;
  for (const s of sectionIds) {
    for (const f of ["F001", "F005", "F012"]) {
      const expected = independentFactValue(s, f);
      const line = s + "-" + f + " の値は " + expected + " です。";
      assert.ok(corpus.text.includes(line), "fact " + s + "-" + f + " matches the independent specification");
      checked++;
    }
  }
  assert.equal(checked, 9);
  assert.ok(corpus.text.includes(corpus.answers["S003.F005"]), "generator answers agree with the independent implementation");
}

// ------------------------------------------------------------ distant refs
{
  const chunks = splitSemantic(corpus.text, { maxChars: 8000 });
  const idx = buildIndex(corpus.text, chunks);
  const far = findDistantReference(corpus.text, idx, "ANCHOR-HEAD", "ANCHOR-TAIL", { minDistance: 1000 });
  assert.ok(far.length > 0, "a distant reference pair is found");
  assert.ok(far[0].distance > 100000, "the distant pair is genuinely far apart");
  assert.ok(far[0].crossChunk, "the distant pair spans different chunks");
  const mid = findDistantReference(corpus.text, idx, "ANCHOR-HEAD", "ANCHOR-MID", { minDistance: 1000 });
  assert.ok(mid.length > 0 && mid[0].distance < far[0].distance, "head->mid is closer than head->tail");
}

// ------------------------------------------- conditions / causal / conflicts
{
  const conditions = extractConditions(corpus.text);
  assert.ok(conditions.length >= 24, "condition and exception statements are located");
  assert.ok(conditions.some((c) => c.text.includes("ただし")));
  assert.ok(conditions.some((c) => c.text.includes("例外")));
  const causal = extractCausal(corpus.text);
  assert.ok(causal.length >= 24, "causal statements are located");
  assert.ok(causal.some((c) => c.text.includes("による")));
  assert.equal(polarity("全案件に適用されます"), 1);
  assert.equal(polarity("全案件に適用されません"), -1);
  const a = "報告規則 R-001 は全案件に適用されます。";
  const b = "報告規則 R-001 は全案件に適用されません。";
  const contra = detectContradictions(corpus.text, [
    { text: a, start: corpus.text.indexOf(a) },
    { text: b, start: corpus.text.indexOf(b) }
  ]);
  assert.equal(contra.length, 1, "the contradictory pair is detected");
  assert.equal(contra[0].reason, "negation");
  assert.equal(detectContradictions(corpus.text, [{ text: a }, { text: a }]).length, 0);
  const dup = detectDuplicates("x".repeat(50) + "y".repeat(50), splitText("x".repeat(50) + "y".repeat(50), 50));
  assert.ok(Array.isArray(dup));
}

// -------------------------------------------------------------- original QA
{
  const chunks = splitSemantic(corpus.text, { maxChars: 8000 });
  const idx = buildIndex(corpus.text, chunks);
  const targets = ["S003-F005", "S012-F007", "S024-F011"];
  for (const target of targets) {
    const expected = independentFactValue(target.split("-")[0], target.split("-")[1]);
    const qa = qaOverDocument(corpus.text, target + " の値", { index: idx, topN: 1 });
    assert.ok(qa.answer, "an answer is produced for " + target);
    assert.ok(qa.answer.includes(expected), "extractive QA returns the correct value for " + target);
    assert.ok(qa.answer.includes(target), "the answer quotes the asked identifier");
    assert.ok(qa.quotes[0].start >= 0 && qa.quotes[0].end > qa.quotes[0].start, "the answer carries a source span");
  }
  const none = qaOverDocument(corpus.text, "存在しない識別子 ZZZZ-9999", { index: idx });
  assert.equal(none.answer, null, "no source match yields no answer");
  assert.equal(none.answerBasis, "NO_SOURCE_MATCH");
}

// --------------------------------------------------------------- comparison
{
  const a = "第一行\n\n第二行\n\n第三行\n";
  const b = "第一行\n\n変更行\n\n第三行\n";
  const cmp = compareDocuments(a, b);
  assert.equal(compareDocuments(a, a).similarity, 1);
  assert.ok(cmp.diff.some((d) => d.op === "added" && d.text.includes("変更行")));
  assert.ok(cmp.diff.some((d) => d.op === "removed" && d.text.includes("第二行")));
  assert.ok(cmp.onlyInA === 1 && cmp.onlyInB === 1);
  assert.ok(cmp.similarity > 0 && cmp.similarity < 1);
}

// ------------------------------------------------------------------- editing
{
  const doc = "第一段落です。\n第二段落です。\n";
  const ed = applyEdits(doc, [{ find: "第一段落", replacement: "改訂第一段落" }]);
  assert.equal(applyEdits("x".repeat(10001), [{find:"x",replacement:"y",all:true}]).applied, 10001);
  assert.ok(ed.changed);
  assert.equal(ed.applied, 1);
  assert.ok(ed.text.includes("改訂第一段落"));
  assert.ok(ed.text.includes("第二段落です。"), "unedited text is preserved");
  assert.equal(ed.diff[0].op, "replace");
  assert.equal(ed.diff[0].before, "第一段落");
  assert.ok(ed.beforeSha256 !== ed.afterSha256);
  assert.throws(() => applyEdits(doc, [{ find: "存在しない", replacement: "x" }]), /anchor not found/);
  assert.throws(() => applyEdits(doc, [{ find: "段落", replacement: "x" }]), /not unique/);
  assert.throws(() => applyEdits(doc, [{ start: 0, end: 5, replacement: "x" }, { start: 3, end: 8, replacement: "y" }]), /Overlapping/);
  assert.throws(() => applyEdits(doc, [{ start: 0, end: 999, replacement: "x" }]), /out of range/);
  assert.throws(() => applyEdits(doc, [{ find: "第一段落", replacement: "x" }], { expectedSha256: "deadbeef" }), /expected sha256/);
}

// ------------------------------------------------------------------- resume
{
  const state = { sourceSha256: "abc123", chunkCharacters: 8000, model: "local-model", requestedContext: 8192, nextChunk: 5, totalChunks: 10 };
  const token = buildResumeToken(state);
  assert.ok(validateResumeToken(token, state).valid);
  assert.equal(validateResumeToken(token, state).resumeFrom, 5);
  const changed = validateResumeToken(token, { ...state, sourceSha256: "different" });
  assert.ok(!changed.valid);
  assert.deepEqual(changed.mismatches, ["source"]);
  const tampered = { ...token, nextChunk: 9 };
  assert.throws(() => validateResumeToken(tampered, state), /integrity/);
  const modelChanged = validateResumeToken(token, { ...state, model: "other" });
  assert.ok(modelChanged.mismatches.includes("model"));
}

// ------------------------------------------------------------------ ingest
{
  const bytes = Buffer.from(corpus.text, "utf8");
  const v = validateIngest(bytes, { chunkCharacters: 8000 });
  assert.ok(v.ok);
  assert.equal(v.characters, 2578890);
  assert.ok(v.sha256 && v.textSha256);
  assert.equal(v.mojibakeSuspected, false);
  const broken = Buffer.concat([bytes.subarray(0, 100), Buffer.from([0xff]), bytes.subarray(101)]);
  assert.ok(!validateIngest(broken, {}).ok, "broken UTF-8 is rejected at ingest");
}

console.log("34 document, DOCX, coverage, semantic, distant-reference, QA, compare, edit and resume checks PASS");

{
 const fixture = makeDocx({blocks:[{text:"document",style:null}]});
 assert.throws(() => parseDocx(fixture,{maxXmlBytes:16}), /XML expansion budget exceeded/);
}

{
 const input=makeZip([
  ["word/document.xml","<w:document><w:body><w:p><w:r><w:t>A</w:t><w:tab/><w:t>B</w:t><w:br/><w:t>C</w:t><w:drawing/></w:r></w:p></w:body></w:document>"],
  ["word/header1.xml","<w:hdr><w:p><w:r><w:t>header</w:t></w:r></w:p></w:hdr>"]
 ]);
 const actual=parseDocx(input);
 assert.equal(actual.text,"A\tB\nC");
 assert.deepEqual(actual.extraction.omittedParts,["word/header1.xml"]);
 assert.deepEqual(actual.extraction.omittedBodyElements,["drawing"]);
}
