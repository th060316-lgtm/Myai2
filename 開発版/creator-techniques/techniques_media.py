#!/usr/bin/env python3
"""Media-domain techniques for M3-2 candidate.

1) dialogue_ffmpeg — inherits creator-dialogue.py (script → PCM + SRT/VTT + editable project)
2) svg_diagram — structured nodes/edges → editable SVG (different field: vector graphics)

Both produce re-editable intermediate data and independent verification hooks.
"""
from __future__ import annotations

import csv
import hashlib
import json
import shutil
import struct
import tempfile
import wave
from pathlib import Path
from typing import Any, Dict, List, Optional

from technique_core import (
    Provenance,
    QualityCriterion,
    Technique,
    TechniqueRegistry,
    ExecutionContext,
    PathBoundaryError,
    sha256_file,
    safe_cli_execute,
)

# ---------------------------------------------------------------------------
# Import / locate existing creator-dialogue (provided source, not modified in place)
# ---------------------------------------------------------------------------

def _load_dialogue_module(search_roots: List[Path], expected_sha256: str):
    from types import ModuleType
    candidates = []
    for root in search_roots:
        p = root / "creator-dialogue.py"
        if p.is_file():
            candidates.append(p)
        p2 = root / "開発版" / "creator-dialogue.py"
        if p2.is_file():
            candidates.append(p2)
    # also relative to this file's restored tree
    here = Path(__file__).resolve().parent
    for extra in [
        here.parent / "pr30_extract" / "restored" / "開発版" / "creator-dialogue.py",
        here / "vendor" / "creator-dialogue.py",
    ]:
        if extra.is_file():
            candidates.append(extra)
    if not candidates:
        raise FileNotFoundError(
            "creator-dialogue.py not found in search roots; "
            "place the provided source under vendor/ or pass dialogue_module_path"
        )
    path = candidates[0]
    source = path.read_bytes()
    if hashlib.sha256(source).hexdigest() != expected_sha256:
        raise RuntimeError("Trusted dialogue implementation hash mismatch")
    mod = ModuleType("creator_dialogue_m32")
    mod.__file__ = str(path)
    exec(compile(source, str(path), "exec"), mod.__dict__)
    return mod, path


def register_media_techniques(registry: TechniqueRegistry, *, dialogue_module_path: Optional[Path] = None, ffmpeg_executable: Optional[Path] = None) -> None:
    # ---- Technique 1: dialogue (FFmpeg path) ----
    dialogue_prov = Provenance(
        ref="開発版/creator-dialogue.py",
        kind="code",
        version="from head 5b98ff94a3c96384e07c403e7dcbb5daeff1fe10",
        content_sha256="7f71d6f5e1cf6cea0f8882c3c2a223c7348b73a121aad583a6bcc4098145f2b9",
        rights="local-personal / project internal",
        notes="Inherited from M3-2.1; eSpeak-generated samples are fixtures only, not product dependency.",
    )
    dialogue_tech = Technique(
        id="media.dialogue.ffmpeg.v1",
        name="Creator dialogue → editable audio/subtitle project",
        domain="audio-dialogue",
        description=(
            "Speaker/dialogue CSV|TSV|TXT + per-line audio clips → unified PCM, "
            "timeline.json, SRT/VTT, optional preview MKV. Sources never modified."
        ),
        provenance=dialogue_prov,
        input_schema={
            "type": "object",
            "required": ["script", "clips", "output"],
            "properties": {
                "script": {"type": "string"},
                "clips": {"type": "array", "items": {"type": "string"}},
                "output": {"type": "string"},
                "format": {"enum": ["csv", "tsv", "txt"]},
                "sample_rate": {"type": "integer"},
                "gap_ms": {"type": "integer"},
                "preview": {"type": "boolean"},
            },
        },
        output_schema={
            "type": "object",
            "properties": {
                "output_dir": {"type": "string"},
                "project": {"type": "object"},
            },
        },
        quality=[
            QualityCriterion("script_roundtrip", "script.csv re-reads to original rows", "reparse"),
            QualityCriterion("srt_exists", "subtitles.srt present", "exists", {"path": "subtitles.srt"}),
            QualityCriterion("vtt_exists", "subtitles.vtt present", "exists", {"path": "subtitles.vtt"}),
            QualityCriterion("timeline_exists", "timeline.json present", "exists", {"path": "timeline.json"}),
            QualityCriterion("wav_exists", "narration.wav present", "exists", {"path": "narration.wav"}),
            QualityCriterion("preview_streams", "preview.mkv has audio+subtitle when requested", "ffprobe", {"path": "preview.mkv"}),
            QualityCriterion("frame_count", "totalFrames positive", "numeric_range", {"key": "totalFrames", "min": 1, "max": 10_000_000}),
        ],
        adapters=["dialogue_python_local"],
        rights_summary="Uses local FFmpeg; no network; sources immutable; eSpeak not required at runtime",
        transfer_notes=(
            "Same timeline + SRT can be imported into YMM4 / Shotcut style tools when available. "
            "Adapter keeps file-only intermediate so GUI softwares are not a hard dependency."
        ),
        version="1.1.0-m3-2",
        tags=["ffmpeg", "subtitle", "pcm", "editable-project"],
    )
    registry.register_technique(dialogue_tech)

    def dialogue_adapter(tech: Technique, input_data: dict, ctx: ExecutionContext, reg: TechniqueRegistry) -> dict:
        search = [Path(__file__).resolve().parent.parent]
        if dialogue_module_path:
            search = [Path(dialogue_module_path).parent]
        if "ffmpeg" in input_data:
            raise ValueError("Executable selection belongs to the host")
        mod, src_path = _load_dialogue_module(search, tech.provenance.content_sha256)
        script = reg.resolve_path(input_data["script"], ctx, must_exist=True)
        clips = [reg.resolve_path(c, ctx, must_exist=True) for c in input_data["clips"]]
        out = Path(input_data["output"])
        # output must be under allowed root
        out_parent = reg.resolve_path(out.parent if out.parent.as_posix() != "." else ctx.work_dir, ctx)
        out = out_parent / out.name
        if out.exists():
            raise ValueError("Output directory must not already exist")
        kwargs = {
            "script": script,
            "clips": clips,
            "output": out,
            "format": input_data.get("format"),
            "sample_rate": int(input_data.get("sample_rate", 48000)),
            "channels": int(input_data.get("channels", 1)),
            "gap_ms": int(input_data.get("gap_ms", 120)),
            "timeout": min(float(input_data.get("timeout", 180)), ctx.timeout_s),
            "preview": bool(input_data.get("preview", False)),
        }
        if ffmpeg_executable is not None:
            configured = Path(ffmpeg_executable)
            if not configured.is_absolute() or not configured.is_file():
                raise ValueError("Invalid host FFmpeg executable")
            kwargs["ffmpeg"] = str(configured.resolve(strict=True))
        project = mod.build_project(**kwargs)
        return {
            "output_dir": str(out),
            "project": project,
            "source_module": str(src_path),
            "totalFrames": project.get("totalFrames"),
            "_reparse": lambda: mod.read_script(out / "script.csv") == [
                [line["speaker"], line["dialogue"]] for line in project["lines"]
            ],
        }

    registry.register_adapter("dialogue_python_local", dialogue_adapter)

    # ---- Technique 2: SVG diagram (different domain) ----
    svg_prov = Provenance(
        ref="techniques_media.py / svg_diagram",
        kind="code",
        version="0.1.0",
        rights="local-personal / candidate implementation",
        notes="Pure Python SVG generation; no external paid assets; editable source retained.",
    )
    svg_tech = Technique(
        id="media.vector.diagram.v1",
        name="Structured graph → editable SVG diagram",
        domain="vector-diagram",
        description=(
            "Nodes + edges JSON/CSV → standalone SVG with positions, labels, and "
            "sidecar JSON for re-edit. Demonstrates transfer of 'editable intermediate' "
            "pattern from audio domain to vector graphics."
        ),
        provenance=svg_prov,
        input_schema={
            "type": "object",
            "required": ["nodes", "output"],
            "properties": {
                "nodes": {"type": "array"},
                "edges": {"type": "array"},
                "output": {"type": "string"},
                "title": {"type": "string"},
                "width": {"type": "integer"},
                "height": {"type": "integer"},
            },
        },
        output_schema={"type": "object", "properties": {"output_dir": {"type": "string"}}},
        quality=[
            QualityCriterion("svg_exists", "diagram.svg present", "exists", {"path": "diagram.svg"}),
            QualityCriterion("meta_exists", "diagram.json present", "exists", {"path": "diagram.json"}),
            QualityCriterion("svg_has_svg_tag", "SVG root element", "content_contains", {"path": "diagram.svg", "text": "<svg"}),
            QualityCriterion("svg_has_title", "title embedded when provided", "content_contains", {"path": "diagram.svg", "text": "<title"}),
        ],
        adapters=["svg_pure_python"],
        rights_summary="Self-contained SVG; no external fonts/network required for basic render",
        transfer_notes="SVG can be opened in Inkscape, browser, or further processed by FFmpeg/rsvg.",
        version="0.1.0",
        tags=["svg", "diagram", "editable", "vector"],
    )
    registry.register_technique(svg_tech)

    def svg_adapter(tech: Technique, input_data: dict, ctx: ExecutionContext, reg: TechniqueRegistry) -> dict:
        out = Path(input_data["output"])
        out_parent = reg.resolve_path(out.parent if out.parent.as_posix() != "." else ctx.work_dir, ctx)
        out = out_parent / out.name
        if out.exists():
            raise ValueError("Output directory must not already exist")
        out.mkdir(parents=False)
        nodes = input_data["nodes"]
        edges = input_data.get("edges") or []
        title = input_data.get("title") or "Diagram"
        width = int(input_data.get("width", 640))
        height = int(input_data.get("height", 400))
        if not (64 <= width <= 10000 and 64 <= height <= 10000):
            raise ValueError("diagram dimensions outside supported range")

        # Simple force-free layout: place nodes on a circle / grid
        n = max(len(nodes), 1)
        import math
        positions = {}
        for i, node in enumerate(nodes):
            nid = str(node.get("id", i))
            if "x" in node and "y" in node:
                positions[nid] = (float(node["x"]), float(node["y"]))
            else:
                angle = 2 * math.pi * i / n - math.pi / 2
                r = min(width, height) * 0.35
                positions[nid] = (width / 2 + r * math.cos(angle), height / 2 + r * math.sin(angle))

        parts = [
            f'<?xml version="1.0" encoding="UTF-8"?>',
            f'<svg xmlns="http://www.w3.org/2000/svg" width="{width}" height="{height}" viewBox="0 0 {width} {height}">',
            f"<title>{_xml_escape(title)}</title>",
            f'<rect width="100%" height="100%" fill="#f8f9fa"/>',
        ]
        for e in edges:
            src = str(e.get("from") or e.get("source"))
            dst = str(e.get("to") or e.get("target"))
            if src in positions and dst in positions:
                x1, y1 = positions[src]
                x2, y2 = positions[dst]
                parts.append(
                    f'<line x1="{x1:.1f}" y1="{y1:.1f}" x2="{x2:.1f}" y2="{y2:.1f}" '
                    f'stroke="#495057" stroke-width="2"/>'
                )
        for node in nodes:
            nid = str(node.get("id", ""))
            label = str(node.get("label", nid))
            x, y = positions[nid]
            r = float(node.get("r", 28))
            fill = str(node.get("fill", "#4c6ef5"))
            if not math.isfinite(r) or r <= 0 or r > max(width, height):
                raise ValueError("invalid node radius")
            if not (fill.startswith("#") and len(fill) in (4, 7, 9) and all(c in "0123456789abcdefABCDEF" for c in fill[1:])):
                raise ValueError("only hex color values are supported")
            parts.append(f'<circle cx="{x:.1f}" cy="{y:.1f}" r="{r}" fill="{fill}" stroke="#212529" stroke-width="1.5"/>')
            parts.append(
                f'<text x="{x:.1f}" y="{y:.1f}" text-anchor="middle" dominant-baseline="central" '
                f'fill="white" font-family="sans-serif" font-size="12">{_xml_escape(label)}</text>'
            )
        parts.append("</svg>")
        svg_text = "\n".join(parts) + "\n"
        (out / "diagram.svg").write_text(svg_text, encoding="utf-8")
        meta = {
            "schema": "myai2.vector-diagram.v1",
            "title": title,
            "width": width,
            "height": height,
            "nodes": nodes,
            "edges": edges,
            "positions": {k: {"x": v[0], "y": v[1]} for k, v in positions.items()},
            "files": {
                "diagram.svg": hashlib.sha256(svg_text.encode("utf-8")).hexdigest(),
            },
        }
        (out / "diagram.json").write_text(json.dumps(meta, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        return {
            "output_dir": str(out),
            "project": meta,
            "node_count": len(nodes),
            "edge_count": len(edges),
        }

    registry.register_adapter("svg_pure_python", svg_adapter)


def _xml_escape(s: str) -> str:
    return (
        s.replace("&", "&amp;")
        .replace("<", "&lt;")
        .replace(">", "&gt;")
        .replace('"', "&quot;")
    )


# ---------------------------------------------------------------------------
# Fixture helpers for tests (synthetic audio, no eSpeak required)
# ---------------------------------------------------------------------------

def write_silence_wav(path: Path, rate: int, frames: int, level: int = 0) -> Path:
    path = Path(path)
    with wave.open(str(path), "wb") as w:
        w.setparams((1, 2, rate, frames, "NONE", "not compressed"))
        w.writeframes(struct.pack("<h", level) * frames)
    return path
