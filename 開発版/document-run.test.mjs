// document-run tests: ingest, DOCX ingest, resume, invalidation, corruption
// rejection, local semantic scan, and the compare/edit/qa subcommands.
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { ingest, localSemanticPass } from "./document-run.mjs";
import { splitText } from "./document-core.mjs";
import { makeDocx, buildSyntheticCorpus } from "./fixtures.mjs";

const here = path.dirname(fileURLToPath(import.meta.url));
const runner = path.join(here, "document-run.mjs");
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "myai2-docrun-"));
const corpus = buildSyntheticCorpus({ totalCharacters: 120000 });

const txtFile = path.join(tmp, "source.txt");
fs.writeFileSync(txtFile, corpus.text, "utf8");
const changed = path.join(tmp, "changed.txt");
const docxFile = path.join(tmp, "source.docx");
fs.writeFileSync(docxFile, makeDocx({
  title: "合成",
  blocks: [
    { text: "# 見出しA", style: "Heading1" },
    { text: "本文の段落。冬季のみ適用されます。ただし試験は除く。", style: null },
    { kind: "table", rows: [["項目", "値"], ["A", "1"]] },
    { text: "# 見出しB", style: "Heading1" },
    { text: "遅延は通信障害によるため回復します。", style: null }
  ]
}));

let checks = 0;
const ok = (cond, msg) => { assert.ok(cond, msg); checks++; };

// ---------------------------------------------------------------- text ingest
{
  const out = path.join(tmp, "out-text");
  const r = await ingest(txtFile, out, { chunkCharacters: 8000 });
  ok(r.characters === corpus.characters, "ingest reports the code point count");
  ok(r.chunks >= Math.ceil(corpus.characters / 8000), "semantic chunking never produces fewer chunks than a fixed-width split");
  const manifestForChunks = JSON.parse(fs.readFileSync(path.join(tmp, "out-text", "manifest.json"), "utf8"));
  ok(manifestForChunks.chunks.every((c) => c.end - c.start <= 8000), "no chunk exceeds the configured size");
  ok(r.sourceCoverage === "EXACT_TEXT_PARTITION", "physical coverage is asserted");
  ok(r.semanticCompleteness === "NOT_VERIFIED_BY_MODEL", "model-free ingest does not claim semantic completeness");
  ok(r.semanticScan.conditions > 0 && r.semanticScan.causal > 0, "local semantic scan finds conditions and causal links");
  ok(r.resume && r.resume.tokenSha256, "a resume token is produced");
  const manifest = JSON.parse(fs.readFileSync(path.join(out, "manifest.json"), "utf8"));
  ok(manifest.sourceHash && manifest.textHash && manifest.characters === corpus.characters, "manifest records hash and size");
  ok(manifest.chunks.every((c) => c.hash && c.end > c.start), "manifest records per-chunk hash and range");
  ok(fs.existsSync(path.join(out, "semantic-index.json")), "semantic index artifact exists");
  ok(fs.existsSync(path.join(out, "resume.json")), "resume artifact exists");

  // resume: the same source and configuration must be accepted and reused
  const r2 = await ingest(txtFile, out, { chunkCharacters: 8000 });
  ok(r2.reusedChunks === r.chunks, "a second run reuses the existing chunks");
  ok(r2.status === "INGESTED_ONLY", "resume keeps the ingest-only status");

  // content change must invalidate
  fs.writeFileSync(changed, corpus.text + "追記。", "utf8");
  await assert.rejects(() => ingest(changed, out, { chunkCharacters: 8000 }), /different source or configuration/);
  checks++;

  // a corrupted chunk must be detected on readback
  const chunkFile = path.join(out, "chunk-0.json");
  const chunk = JSON.parse(fs.readFileSync(chunkFile, "utf8"));
  chunk.text = "tampered";
  fs.writeFileSync(chunkFile, JSON.stringify(chunk));
  await assert.rejects(() => ingest(txtFile, out, { chunkCharacters: 8000 }), /Chunk readback mismatch/);
  checks++;
}

// ---------------------------------------------------------------- DOCX ingest
{
  const out = path.join(tmp, "out-docx");
  const r = await ingest(docxFile, out, { chunkCharacters: 400 });
  ok(r.format === "docx", "the DOCX format is detected");
  // 2 headings + 2 body paragraphs + 4 table cell paragraphs
  ok(r.documentBlocks === 8, "DOCX block count is preserved");
  ok(r.documentTables === 1, "DOCX table count is preserved");
  ok(r.characters > 0, "DOCX text is extracted");
  ok(r.semanticScan.conditions > 0, "conditions are found inside the DOCX");
  const manifestPath=path.join(out,"manifest.json");
  const legacy=JSON.parse(fs.readFileSync(manifestPath,"utf8"));
  delete legacy.documentExtraction;
  fs.writeFileSync(manifestPath,JSON.stringify(legacy));
  const resumed=await ingest(docxFile,out,{chunkCharacters:400});
  assert.equal(resumed.reusedChunks,r.chunks);
  assert.equal(resumed.documentExtraction.scope,"MAIN_DOCUMENT_TEXT");
}

// ------------------------------------------------------- local semantic pass
{
  const chunks = splitText(corpus.text, 8000);
  const pass = localSemanticPass(corpus.text, chunks);
  ok(pass.basis === "DETERMINISTIC_FULL_SCAN", "the semantic pass declares its basis");
  ok(pass.chunkCount === chunks.length, "every chunk is scanned");
  ok(pass.conditions.length >= 24 && pass.causal.length >= 24, "conditions and causal links are located");
  ok(pass.indexTerms > 100, "the full-scan index is populated");
}

// ------------------------------------------------------------- CLI subcommands
{
  fs.writeFileSync(path.join(tmp, "compare"), "a file sharing the subcommand name");
  const cmp = spawnSync(process.execPath, [runner, "compare", txtFile, docxFile], { encoding: "utf8", cwd: tmp });
  for (const [prefix, output] of [[["ingest"], "explicit"], [[], "positional"]]) {
    const result = spawnSync(process.execPath, [runner, ...prefix, docxFile, path.join(tmp, output)], { encoding: "utf8" });
    ok(result.status === 0, output + " ingest exits cleanly: " + result.stderr);
    ok(JSON.parse(result.stdout).status === "INGESTED_ONLY", output + " ingest reports its result");
  }
  ok(cmp.status === 0, "compare exits cleanly");
  const cmpJson = JSON.parse(cmp.stdout);
  ok(Array.isArray(cmpJson.diff), "compare returns a diff");

  const editTarget = path.join(tmp, "edited.txt");
  const ed = spawnSync(process.execPath, [runner, "edit", txtFile, editTarget, "事実記録 S001-F001=>事実記録 S001-EDITED"], { encoding: "utf8" });
  ok(ed.status === 0, "edit exits cleanly: " + ed.stderr);
  const edJson = JSON.parse(ed.stdout);
  ok(edJson.applied === 1 && edJson.changed === true, "edit reports one applied change");
  ok(fs.readFileSync(editTarget, "utf8").includes("S001-EDITED"), "the edited file is written");

  // an ambiguous anchor must be refused rather than silently editing the first hit
  const ambTarget = path.join(tmp, "ambiguous.txt");
  const amb = spawnSync(process.execPath, [runner, "edit", txtFile, ambTarget, "S001-F001=>X"], { encoding: "utf8" });
  ok(amb.status !== 0, "an ambiguous anchor fails loudly");
  ok(/not unique/.test(amb.stderr), "the failure explains the ambiguity");
  ok(!fs.existsSync(ambTarget), "no output file is written on a rejected edit");

  const qa = spawnSync(process.execPath, [runner, "qa", txtFile, "S003-F005 の値"], { encoding: "utf8" });
  ok(qa.status === 0, "qa exits cleanly");
  const qaJson = JSON.parse(qa.stdout);
  ok(qaJson.answer && qaJson.answer.includes("S003-F005"), "qa quotes the asked identifier from the source");

  const sem = spawnSync(process.execPath, [runner, "semantic", txtFile], { encoding: "utf8" });
  ok(sem.status === 0, "semantic exits cleanly");
  ok(JSON.parse(sem.stdout).conditions.length > 0, "the semantic subcommand reports findings");

  const rc = spawnSync(process.execPath, [runner, "resume-check", path.join(tmp, "out-text"), txtFile], { encoding: "utf8" });
  ok(rc.status === 0, "resume-check exits cleanly");
  ok(JSON.parse(rc.stdout).valid === true, "resume-check validates the token against the source");

  const bad = spawnSync(process.execPath, [runner, "resume-check", path.join(tmp, "out-text"), changed], { encoding: "utf8" });
  ok(bad.status === 0, "resume-check on a changed source still reports");
  ok(JSON.parse(bad.stdout).valid === false, "resume-check rejects a changed source");
}

fs.rmSync(tmp, { recursive: true, force: true });
console.log(checks + " document-run ingest, resume, DOCX, corruption and CLI checks PASS");
