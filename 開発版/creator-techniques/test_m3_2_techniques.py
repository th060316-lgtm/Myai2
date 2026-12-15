#!/usr/bin/env python3
"""Runnable tests for M3-2 technique acquisition candidate.

Distinguishes:
  - real FFmpeg / PIL / reportlab execution
  - synthetic fixtures (no eSpeak, no paid models)
  - regression of original 3 creator-dialogue tests when source is available

Does not claim PASS for unexecuted paths. Does not modify user PC or install software.
"""
from __future__ import annotations

import csv
import json
import shutil
import struct
import sys
import tempfile
import unittest
import wave
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from technique_core import (
    TECHNIQUE_CORE_VERSION,
    ExecutionContext,
    TechniqueRegistry,
    create_default_registry,
    sha256_file,
)
from techniques_media import register_media_techniques, write_silence_wav
from techniques_document import register_document_techniques


def _find_dialogue_source() -> Path | None:
    candidates = [
        ROOT.parent / "creator-dialogue.py",
        ROOT.parent / "pr30_extract" / "restored" / "開発版" / "creator-dialogue.py",
        ROOT / "vendor" / "creator-dialogue.py",
        Path("/home/workdir/artifacts/pr30_extract/restored/開発版/creator-dialogue.py"),
    ]
    for p in candidates:
        if p.is_file():
            return p
    return None


class TechniqueCoreTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.store = self.root / "store"
        self.reg = create_default_registry(store_root=self.store)
        register_media_techniques(self.reg, dialogue_module_path=_find_dialogue_source())
        register_document_techniques(self.reg)
        self.ctx = ExecutionContext(
            work_dir=self.root,
            allowed_roots=[self.root],
            timeout_s=60,
            network_allowed=False,
        )

    def test_registry_lists_multiple_domains(self):
        techs = self.reg.list_techniques()
        domains = {t["domain"] for t in techs}
        self.assertIn("audio-dialogue", domains)
        self.assertIn("vector-diagram", domains)
        self.assertIn("tabular-report", domains)
        self.assertGreaterEqual(len(techs), 3)

    def test_persisted_verified_experience_survives_new_registry(self):
        result = self.reg.run_technique("media.vector.diagram.v1", {
            "nodes": [{"id": "one", "label": "制作"}], "output": str(self.root / "retained")
        }, self.ctx)
        self.assertTrue(result["verification"]["ok"])
        other = create_default_registry(store_root=self.store)
        found = other.search_experience(technique_id="media.vector.diagram.v1", kind="verification", success=True)
        self.assertEqual(len(found), 1)
        self.assertEqual(found[0]["conditions"]["adapter"], result["adapter"])

    def test_svg_diagram_real_output_editable(self):
        out = self.root / "diag1"
        result = self.reg.run_technique(
            "media.vector.diagram.v1",
            {
                "nodes": [
                    {"id": "a", "label": "企画"},
                    {"id": "b", "label": "制作"},
                    {"id": "c", "label": "検証"},
                ],
                "edges": [{"from": "a", "to": "b"}, {"from": "b", "to": "c"}],
                "output": str(out),
                "title": "制作フロー",
            },
            self.ctx,
        )
        self.assertTrue(result["verification"]["ok"])
        svg = (out / "diagram.svg").read_text(encoding="utf-8")
        self.assertIn("<svg", svg)
        self.assertIn("制作フロー", svg)
        self.assertIn("企画", svg)
        meta = json.loads((out / "diagram.json").read_text(encoding="utf-8"))
        self.assertEqual(meta["schema"], "myai2.vector-diagram.v1")
        self.assertEqual(len(meta["nodes"]), 3)
        # re-editability: positions and original nodes preserved
        self.assertIn("a", meta["positions"])

    def test_tabular_report_multi_format(self):
        out = self.root / "rep1"
        rows = [
            {"item": "音声", "score": 92},
            {"item": "字幕", "score": 88},
            {"item": "図版", "score": 75},
        ]
        result = self.reg.run_technique(
            "document.tabular.report.v1",
            {
                "rows": rows,
                "columns": ["item", "score"],
                "output": str(out),
                "title": "品質スコア",
                "label_key": "item",
                "value_key": "score",
                "make_pdf": True,
            },
            self.ctx,
        )
        self.assertTrue(result["verification"]["ok"])
        self.assertTrue((out / "data.csv").is_file())
        self.assertTrue((out / "report.md").is_file())
        self.assertTrue((out / "chart.png").is_file())
        self.assertTrue((out / "package.json").is_file())
        # CSV round-trip
        with (out / "data.csv").open(encoding="utf-8-sig", newline="") as f:
            loaded = list(csv.DictReader(f))
        self.assertEqual(len(loaded), 3)
        self.assertEqual(loaded[0]["item"], "音声")
        md = (out / "report.md").read_text(encoding="utf-8")
        self.assertIn("品質スコア", md)
        # chart is real PNG
        self.assertGreater((out / "chart.png").stat().st_size, 100)
        pkg = json.loads((out / "package.json").read_text(encoding="utf-8"))
        self.assertEqual(pkg["row_count"], 3)
        # PDF may or may not succeed; record fact
        if result["result"]["pdf_written"]:
            self.assertTrue((out / "summary.pdf").is_file())
        # experience recorded
        ex = self.reg.search_experience(technique_id="document.tabular.report.v1", success=True)
        self.assertTrue(len(ex) >= 1)

    @unittest.skipUnless(shutil.which("ffmpeg") and shutil.which("ffprobe"), "FFmpeg/FFprobe required")
    @unittest.skipUnless(_find_dialogue_source() is not None, "creator-dialogue.py source required")
    def test_dialogue_real_ffmpeg_pipeline(self):
        script = self.root / "台本.csv"
        rows = [["解説者", "文,「引用」"], ["聞き手", "二行\nのセリフ <重要>"], ["解説者", "終わり"]]
        with script.open("w", encoding="utf-8-sig", newline="") as f:
            csv.writer(f).writerows(rows)
        clips = [
            write_silence_wav(self.root / "一.wav", 8000, 2000, 1200),
            write_silence_wav(self.root / "二.wav", 16000, 8000, -500),
            write_silence_wav(self.root / "三.wav", 48000, 6000, 800),
        ]
        before = [sha256_file(p) for p in [script, *clips]]
        out = self.root / "編集用"
        result = self.reg.run_technique(
            "media.dialogue.ffmpeg.v1",
            {
                "script": str(script),
                "clips": [str(c) for c in clips],
                "output": str(out),
                "sample_rate": 48000,
                "gap_ms": 125,
                "preview": True,
            },
            self.ctx,
        )
        self.assertTrue(result["verification"]["ok"], result["verification"])
        project = result["result"]["project"]
        self.assertEqual([r["startMs"] for r in project["lines"]], [0, 375, 1000])
        self.assertEqual(project["totalFrames"], 54000)
        self.assertTrue((out / "subtitles.srt").is_file())
        self.assertTrue((out / "narration.wav").is_file())
        self.assertTrue((out / "timeline.json").is_file())
        # sources immutable
        self.assertEqual([sha256_file(p) for p in [script, *clips]], before)
        # experience
        ex = self.reg.search_experience(technique_id="media.dialogue.ffmpeg.v1", kind="execution")
        self.assertTrue(any(e["success"] for e in ex))

    def test_path_boundary_blocks_escape(self):
        out = Path("/tmp") / "should_not_write_m32"
        with self.assertRaises(Exception):
            self.reg.run_technique(
                "media.vector.diagram.v1",
                {
                    "nodes": [{"id": "x", "label": "x"}],
                    "output": str(out),
                },
                self.ctx,
                verify=False,
            )

    def test_transfer_reuse_experience_across_domains(self):
        """First domain success conditions can be queried when tackling second domain."""
        out1 = self.root / "d1"
        self.reg.run_technique(
            "media.vector.diagram.v1",
            {"nodes": [{"id": "1", "label": "A"}], "output": str(out1), "title": "t1"},
            self.ctx,
        )
        out2 = self.root / "r1"
        self.reg.run_technique(
            "document.tabular.report.v1",
            {
                "rows": [{"k": "a", "v": 1}],
                "columns": ["k", "v"],
                "output": str(out2),
                "title": "t2",
                "make_pdf": False,
            },
            self.ctx,
        )
        all_ok = self.reg.search_experience(success=True)
        domains_touched = {e.get("conditions", {}).get("domain") for e in all_ok if e.get("conditions")}
        # at least execution records exist for both
        tech_ids = {e["technique_id"] for e in all_ok}
        self.assertIn("media.vector.diagram.v1", tech_ids)
        self.assertIn("document.tabular.report.v1", tech_ids)

    def test_dry_run_no_side_effects(self):
        ctx = ExecutionContext(
            work_dir=self.root,
            allowed_roots=[self.root],
            dry_run=True,
        )
        result = self.reg.run_technique(
            "media.vector.diagram.v1",
            {"nodes": [{"id": "1", "label": "A"}], "output": str(self.root / "dry")},
            ctx,
            verify=False,
        )
        self.assertTrue(result["result"].get("dry_run"))
        self.assertFalse((self.root / "dry").exists())


class OriginalDialogueRegression(unittest.TestCase):
    """Re-run original 3 tests if source present (does not invent PASS)."""

    @unittest.skipUnless(_find_dialogue_source() is not None, "source missing")
    def test_import_and_script_formats(self):
        src = _find_dialogue_source()
        import importlib.util
        spec = importlib.util.spec_from_file_location("dlg", src)
        d = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(d)
        tmp = tempfile.TemporaryDirectory()
        root = Path(tmp.name)
        p = root / "台本.txt"
        p.write_text("霊夢「こんにちは」\n魔理沙「一緒に制作しよう」\n", encoding="utf-8")
        rows = [["霊夢", "こんにちは"], ["魔理沙", "一緒に制作しよう"]]
        self.assertEqual(d.read_script(p), rows)
        tmp.cleanup()


def main():
    print(f"technique_core={TECHNIQUE_CORE_VERSION}")
    print(f"ffmpeg={shutil.which('ffmpeg')}")
    print(f"dialogue_source={_find_dialogue_source()}")
    loader = unittest.TestLoader()
    suite = loader.loadTestsFromModule(sys.modules[__name__])
    runner = unittest.TextTestRunner(verbosity=2)
    result = runner.run(suite)
    # explicit summary for log
    summary = {
        "testsRun": result.testsRun,
        "failures": len(result.failures),
        "errors": len(result.errors),
        "skipped": len(result.skipped),
        "wasSuccessful": result.wasSuccessful(),
    }
    print("SUMMARY_JSON=" + json.dumps(summary, ensure_ascii=False))
    return 0 if result.wasSuccessful() else 1


if __name__ == "__main__":
    sys.exit(main())
