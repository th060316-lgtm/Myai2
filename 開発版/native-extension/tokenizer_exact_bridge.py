#!/usr/bin/env python3
"""Exact and estimated token accounting bridge for PR #34 (M4-2).

Separates raw source text, system/history/attachments/chat-template rendering,
output budget reserve, exact tokenizers measurement (with optional SHA-256
identity check), and clearly labelled character-based estimates.
"""

import argparse
import hashlib
import json
from pathlib import Path
from typing import Any, Dict, List, Optional


def sha256_bytes(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def is_cjk_char(ch: str) -> bool:
    code = ord(ch)
    return (
        0x3040 <= code <= 0x30FF
        or 0x3400 <= code <= 0x4DBF
        or 0x4E00 <= code <= 0x9FFF
        or 0xF900 <= code <= 0xFAFF
        or 0xAC00 <= code <= 0xD7AF
    )


def estimate_tokens_clearly_labelled(text: str) -> int:
    cjk = sum(1 for ch in text if is_cjk_char(ch))
    other = len(text) - cjk
    return max(0, int(round(cjk / 1.5 + other / 4.0)))


def compose_effective_input(
    source_text: str,
    system_prompt: str = "",
    messages: Optional[List[Dict[str, Any]]] = None,
    attachments: Optional[List[Dict[str, Any]]] = None,
    template_text: Optional[str] = None,
) -> Dict[str, Any]:
    msgs = messages or []
    atts = attachments or []
    parts: List[str] = []

    if system_prompt:
        parts.append(f"[SYSTEM]\n{system_prompt}")
    for m in msgs:
        role = str(m.get("role", "user"))
        content = str(m.get("content", ""))
        parts.append(f"[{role}]\n{content}")
    for idx, a in enumerate(atts):
        aid = str(a.get("id", idx))
        atext = str(a.get("text", a.get("content", "")))
        parts.append(f"[ATTACHMENT:{aid}]\n{atext}")
    if source_text:
        parts.append(f"[SOURCE]\n{source_text}")

    joined = "\n\n".join(parts)
    if template_text:
        # Explicit approximation label: generic string substitution is NOT guaranteed
        # to match full Jinja2 / runtime chat template rendering.
        rendered = template_text.replace("{{EFFECTIVE_INPUT}}", joined)
        if rendered == template_text:
            rendered = f"{template_text}\n{joined}"
        render_basis = "APPROXIMATE_TEMPLATE_WRAPPER_NOT_FULL_JINJA"
    else:
        rendered = joined
        render_basis = "CONCATENATED_COMPONENTS_NO_TEMPLATE"

    return {
        "effective_text": rendered,
        "effective_chars": len(rendered),
        "effective_sha256": sha256_bytes(rendered.encode("utf-8")),
        "render_basis": render_basis,
        "component_chars": {
            "source": len(source_text),
            "system": len(system_prompt),
            "messages": sum(len(str(m.get("content", ""))) for m in msgs),
            "attachments": sum(len(str(a.get("text", a.get("content", "")))) for a in atts),
        },
    }


def measure_with_tokenizer(
    tokenizer_path: Path,
    source_path: Path,
    expected_tokenizer_sha256: Optional[str] = None,
    output_reserve_tokens: int = 0,
    system_prompt: str = "",
    messages_path: Optional[Path] = None,
    attachments_path: Optional[Path] = None,
    template_path: Optional[Path] = None,
    model_id: Optional[str] = None,
    model_digest: Optional[str] = None,
) -> Dict[str, Any]:
    raw_source = source_path.read_bytes()
    source_text = raw_source.decode("utf-8", errors="strict")
    tok_bytes = tokenizer_path.read_bytes()
    actual_tok_sha = sha256_bytes(tok_bytes)

    sha_match: Optional[bool] = None
    if expected_tokenizer_sha256:
        sha_match = actual_tok_sha.lower() == expected_tokenizer_sha256.strip().lower()

    messages = json.loads(messages_path.read_text(encoding="utf-8")) if messages_path and messages_path.exists() else []
    attachments = json.loads(attachments_path.read_text(encoding="utf-8")) if attachments_path and attachments_path.exists() else []
    template_text = template_path.read_text(encoding="utf-8", errors="replace") if template_path and template_path.exists() else None

    composed = compose_effective_input(
        source_text=source_text,
        system_prompt=system_prompt,
        messages=messages,
        attachments=attachments,
        template_text=template_text,
    )

    report: Dict[str, Any] = {
        "model_id": model_id,
        "model_digest": model_digest,
        "source_sha256": sha256_bytes(raw_source),
        "source_chars": len(source_text),
        "tokenizer_sha256": actual_tok_sha,
        "expected_tokenizer_sha256": expected_tokenizer_sha256,
        "tokenizer_sha256_verified": sha_match,
        "tokenizer_available": False,
        "raw_exact_tokens": None,
        "effective_exact_tokens": None,
        "token_basis": "NOT_RUN",
        "output_reserve_tokens": max(0, int(output_reserve_tokens)),
        "total_tokens_with_reserve_exact": None,
        "estimated_effective_tokens": estimate_tokens_clearly_labelled(composed["effective_text"]),
        "estimate_basis": "ESTIMATE_ONLY: CJK 1.5 chars/token, other 4.0 chars/token (not exact tokenizer)",
        "composed": {
            "effective_chars": composed["effective_chars"],
            "effective_sha256": composed["effective_sha256"],
            "render_basis": composed["render_basis"],
            "component_chars": composed["component_chars"],
        },
        "notes": [],
    }

    if sha_match is False:
        report["notes"].append(
            "WARNING: tokenizer.json SHA-256 does not match expected_tokenizer_sha256."
        )
        return report

    try:
        from tokenizers import Tokenizer  # type: ignore

        tok = Tokenizer.from_file(str(tokenizer_path))
        raw_enc = tok.encode(source_text, add_special_tokens=False)
        eff_enc = tok.encode(composed["effective_text"], add_special_tokens=True)
        report["tokenizer_available"] = True
        report["raw_exact_tokens"] = len(raw_enc.ids)
        report["effective_exact_tokens"] = len(eff_enc.ids)
        report["token_basis"] = "EXACT_TOKENIZER"
        report["total_tokens_with_reserve_exact"] = len(eff_enc.ids) + report["output_reserve_tokens"]
        report["notes"].append("Exact counts produced by local tokenizers library.")
    except Exception as exc:
        report["notes"].append(
            f"Exact tokenizer NOT_RUN ({exc}). Use estimated_effective_tokens only as an estimate."
        )

    return report


def main() -> None:
    parser = argparse.ArgumentParser(description="Measure exact/estimated tokens with identity checks.")
    parser.add_argument("tokenizer", type=Path)
    parser.add_argument("input", type=Path)
    parser.add_argument("--tokenizer-sha256", default=None)
    parser.add_argument("--output-reserve", type=int, default=0)
    parser.add_argument("--system-prompt", default="")
    parser.add_argument("--chat-messages", type=Path, default=None)
    parser.add_argument("--attachments", type=Path, default=None)
    parser.add_argument("--chat-template", type=Path, default=None)
    parser.add_argument("--model-id", default=None)
    parser.add_argument("--model-digest", default=None)
    args = parser.parse_args()

    out = measure_with_tokenizer(
        tokenizer_path=args.tokenizer,
        source_path=args.input,
        expected_tokenizer_sha256=args.tokenizer_sha256,
        output_reserve_tokens=args.output_reserve,
        system_prompt=args.system_prompt,
        messages_path=args.chat_messages,
        attachments_path=args.attachments,
        template_path=args.chat_template,
        model_id=args.model_id,
        model_digest=args.model_digest,
    )
    print(json.dumps(out, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()

