#!/usr/bin/env python3
"""CLI entry for technique_core — used by integration_candidate.mjs skill bridge."""
from __future__ import annotations

import argparse
import json
import sys
import time
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))

from technique_core import ExecutionContext, create_default_registry
from techniques_media import register_media_techniques
from techniques_document import register_document_techniques


def main() -> int:
    p = argparse.ArgumentParser()
    p.add_argument("--input", required=True)
    p.add_argument("--output", required=True)
    args = p.parse_args()
    payload = json.loads(Path(args.input).read_text(encoding="utf-8"))
    work_dir = Path(payload.get("work_dir") or Path(args.output).parent)
    allowed = [Path(r) for r in payload.get("allowed_roots") or [str(work_dir)]]
    timeout = float(payload.get("timeout_s") or 120)
    tech_id = payload["technique_id"]
    input_data = payload.get("input") or {}

    reg = create_default_registry(store_root=work_dir / ".technique-store")
    register_media_techniques(reg)
    register_document_techniques(reg)

    ctx = ExecutionContext(
        work_dir=work_dir,
        allowed_roots=allowed,
        timeout_s=timeout,
        network_allowed=False,
    )
    t0 = time.time()
    try:
        result = reg.run_technique(tech_id, input_data, ctx, verify=True)
        body = {
            "ok": True,
            "result": {k: v for k, v in result.get("result", {}).items() if k != "_reparse"},
            "verification": result.get("verification"),
            "technique_id": tech_id,
            "adapter": result.get("adapter"),
            "elapsed_s": time.time() - t0,
        }
    except Exception as e:
        body = {
            "ok": False,
            "error": f"{type(e).__name__}: {e}",
            "technique_id": tech_id,
            "elapsed_s": time.time() - t0,
        }
    Path(args.output).write_text(json.dumps(body, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return 0 if body.get("ok") else 1


if __name__ == "__main__":
    sys.exit(main())
