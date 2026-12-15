#!/usr/bin/env python3
"""Document / tabular report techniques for M3-2 candidate.

Domain distinct from audio and pure SVG:
  - tabular data → CSV (editable) + Markdown report + simple bar chart PNG + optional PDF summary

Uses only free local libs available in the evaluation environment (PIL, reportlab optional).
Demonstrates multi-format editable intermediate and quality checks across media types.
"""
from __future__ import annotations

import csv
import hashlib
import json
from pathlib import Path
from typing import Any, Dict, List, Optional, Sequence

from technique_core import (
    Provenance,
    QualityCriterion,
    Technique,
    TechniqueRegistry,
    ExecutionContext,
    sha256_file,
)


def register_document_techniques(registry: TechniqueRegistry) -> None:
    prov = Provenance(
        ref="techniques_document.py / tabular_report",
        kind="code",
        version="0.1.0",
        rights="local-personal / candidate",
        notes="PIL for chart; reportlab for PDF when present; CSV+MD always produced.",
    )
    tech = Technique(
        id="document.tabular.report.v1",
        name="Tabular data → multi-format editable report package",
        domain="tabular-report",
        description=(
            "Rows (list of dicts or CSV path) → report/ package containing: "
            "data.csv (re-editable), report.md, chart.png, optional summary.pdf, "
            "and package.json with hashes. Demonstrates transfer of provenance + "
            "editable intermediate pattern to document field."
        ),
        provenance=prov,
        input_schema={
            "type": "object",
            "required": ["rows", "output"],
            "properties": {
                "rows": {"type": "array"},
                "columns": {"type": "array"},
                "output": {"type": "string"},
                "title": {"type": "string"},
                "value_key": {"type": "string"},
                "label_key": {"type": "string"},
                "make_pdf": {"type": "boolean"},
            },
        },
        output_schema={"type": "object"},
        quality=[
            QualityCriterion("csv_exists", "data.csv present", "exists", {"path": "data.csv"}),
            QualityCriterion("md_exists", "report.md present", "exists", {"path": "report.md"}),
            QualityCriterion("json_exists", "package.json present", "exists", {"path": "package.json"}),
            QualityCriterion("chart_exists", "chart.png present", "exists", {"path": "chart.png"}),
            QualityCriterion("md_has_title", "Markdown contains title", "content_contains", {"path": "report.md", "text": "#"}),
            QualityCriterion("csv_reparse", "CSV row count matches", "reparse"),
        ],
        adapters=["tabular_python_local"],
        rights_summary="Local generation only; no external templates or paid fonts required",
        transfer_notes=(
            "CSV is universal for spreadsheet tools; MD for docs; PNG for slides; "
            "PDF optional when reportlab is installed. Same package can feed other softwares."
        ),
        version="0.1.0",
        tags=["csv", "markdown", "chart", "pdf", "editable"],
    )
    registry.register_technique(tech)

    def adapter(tech: Technique, input_data: dict, ctx: ExecutionContext, reg: TechniqueRegistry) -> dict:
        out = Path(input_data["output"])
        out_parent = reg.resolve_path(
            out.parent if out.parent.as_posix() != "." else ctx.work_dir, ctx
        )
        out = out_parent / out.name
        if out.exists():
            raise ValueError("Output directory must not already exist")
        out.mkdir(parents=False)

        rows: List[dict] = list(input_data["rows"])
        if not rows:
            raise ValueError("rows must be non-empty")
        columns = input_data.get("columns") or list(rows[0].keys())
        title = input_data.get("title") or "Report"
        label_key = input_data.get("label_key") or columns[0]
        value_key = input_data.get("value_key") or (columns[1] if len(columns) > 1 else columns[0])
        make_pdf = bool(input_data.get("make_pdf", True))

        # CSV
        csv_path = out / "data.csv"
        with csv_path.open("w", encoding="utf-8-sig", newline="") as f:
            w = csv.DictWriter(f, fieldnames=columns, extrasaction="ignore")
            w.writeheader()
            for r in rows:
                w.writerow({c: ("'" + v if isinstance(v:=r.get(c, ""),str) and v.lstrip().startswith(("=", "+", "-", "@")) else v) for c in columns})

        # Markdown
        md_lines = [f"# {title}", "", f"Rows: {len(rows)}", "", "| " + " | ".join(columns) + " |",
                    "| " + " | ".join("---" for _ in columns) + " |"]
        for r in rows:
            md_lines.append("| " + " | ".join(str(r.get(c, "")).replace("|", "\\|").replace("\n", "<br>") for c in columns) + " |")
        md_lines.append("")
        md_text = "\n".join(md_lines) + "\n"
        (out / "report.md").write_text(md_text, encoding="utf-8")

        # Chart PNG via PIL
        chart_path = out / "chart.png"
        _render_bar_chart(chart_path, rows, label_key, value_key, title)

        # Optional PDF
        pdf_path = None
        pdf_error = None
        if make_pdf:
            try:
                pdf_path = out / "summary.pdf"
                _render_pdf(pdf_path, title, rows, columns)
            except Exception as e:
                pdf_error = str(e)
                pdf_path = None

        files = {}
        for p in out.iterdir():
            if p.is_file():
                files[p.name] = sha256_file(p)

        package = {
            "schema": "myai2.tabular-report.v1",
            "title": title,
            "row_count": len(rows),
            "columns": columns,
            "label_key": label_key,
            "value_key": value_key,
            "files": files,
            "pdf_error": pdf_error,
        }
        (out / "package.json").write_text(
            json.dumps(package, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
        )
        # package.json hashes payload files; a manifest cannot contain its own final hash.

        def _reparse() -> bool:
            with csv_path.open(encoding="utf-8-sig", newline="") as f:
                loaded = list(csv.DictReader(f))
            return len(loaded) == len(rows)

        return {
            "output_dir": str(out),
            "project": package,
            "row_count": len(rows),
            "pdf_written": pdf_path is not None,
            "_reparse": _reparse,
        }

    registry.register_adapter("tabular_python_local", adapter)


def _render_bar_chart(path: Path, rows: Sequence[dict], label_key: str, value_key: str, title: str) -> None:
    from PIL import Image, ImageDraw, ImageFont

    width, height = 640, 360
    margin = 40
    img = Image.new("RGB", (width, height), (248, 249, 250))
    draw = ImageDraw.Draw(img)
    try:
        font = ImageFont.load_default()
    except Exception:
        font = None

    values = []
    labels = []
    for r in rows:
        try:
            values.append(float(r.get(value_key, 0)))
        except (TypeError, ValueError):
            values.append(0.0)
        labels.append(str(r.get(label_key, ""))[:12])

    max_v = max(values) if values else 1.0
    if max_v <= 0:
        max_v = 1.0
    n = len(values)
    bar_w = max(8, (width - 2 * margin) // max(n, 1) - 8)
    draw.text((margin, 10), title[:60], fill=(33, 37, 41), font=font)

    for i, (lab, val) in enumerate(zip(labels, values)):
        x0 = margin + i * (bar_w + 8)
        bar_h = int((height - 2 * margin - 20) * (val / max_v))
        y0 = height - margin - bar_h
        draw.rectangle([x0, y0, x0 + bar_w, height - margin], fill=(76, 110, 245))
        draw.text((x0, height - margin + 4), lab, fill=(73, 80, 87), font=font)

    img.save(path, format="PNG")


def _render_pdf(path: Path, title: str, rows: Sequence[dict], columns: Sequence[str]) -> None:
    from reportlab.lib.pagesizes import A4
    from reportlab.pdfgen import canvas

    c = canvas.Canvas(str(path), pagesize=A4)
    width, height = A4
    y = height - 50
    c.setFont("Helvetica-Bold", 14)
    c.drawString(40, y, title[:80])
    y -= 30
    c.setFont("Helvetica", 9)
    header = " | ".join(str(col)[:16] for col in columns)
    c.drawString(40, y, header[:100])
    y -= 16
    for r in rows[:40]:
        line = " | ".join(str(r.get(col, ""))[:16] for col in columns)
        c.drawString(40, y, line[:100])
        y -= 14
        if y < 50:
            c.showPage()
            y = height - 50
            c.setFont("Helvetica", 9)
    c.save()
