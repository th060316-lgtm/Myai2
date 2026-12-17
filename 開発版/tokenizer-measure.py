"""Offline token measurement for a specified local tokenizer.json.

Extended from PR #11 (c7fde14). The original exact measurement path is kept
unchanged when the optional 'tokenizers' package is available.

Two rules matter here:
  * Characters and tokens are never conflated. The exact path reports the
    token count produced by the model's own tokenizer.
  * If the exact tokenizer is not installed, the tool does NOT silently
    substitute an approximation. It reports the character count, states that
    the exact token count is NOT_RUN, and gives a clearly labelled estimate
    with its own basis. Installing a new Python package is not permitted by
    the deployment rules, so the exact path is left for a machine that
    already has the tokenizer available.

Usage:
  python tokenizer-measure.py TOKENIZER_JSON INPUT_FILE
      [--output-reserve N] [--model-id ID] [--chat-template FILE]
      [--chat-messages FILE]
"""
import argparse
import hashlib
import json
import os
import sys
from pathlib import Path

CHARACTER_ESTIMATE_RATIO = 1.0
CJK_CHARACTERS_PER_TOKEN = 1.5
LATIN_CHARACTERS_PER_TOKEN = 4.0


def is_cjk(ch):
    o = ord(ch)
    return (
        0x3040 <= o <= 0x30FF
        or 0x3400 <= o <= 0x4DBF
        or 0x4E00 <= o <= 0x9FFF
        or 0xF900 <= o <= 0xFAFF
        or 0xAC00 <= o <= 0xD7AF
    )


def estimate_tokens(text):
    """A clearly labelled estimate. It is NOT a tokenizer measurement."""
    cjk = sum(1 for ch in text if is_cjk(ch))
    other = len(text) - cjk
    est = cjk / CJK_CHARACTERS_PER_TOKEN + other / LATIN_CHARACTERS_PER_TOKEN
    return int(round(est))


def measure_exact(tokenizer_path, text, add_special_tokens=False):
    from tokenizers import Tokenizer

    tokenizer = Tokenizer.from_file(str(tokenizer_path))
    encoded = tokenizer.encode(text, add_special_tokens=add_special_tokens)
    return len(encoded.ids)


def render_chat_template(template, messages):
    """Render a Jinja-like chat template for measurement only.

    This is a best-effort renderer for simple {{ content }} / {{ role }}
    templates. It is used to estimate the chat-formatted size and is reported
    as an approximation unless the runtime tokenizer is used directly.
    """
    rendered = []
    for message in messages:
        rendered.append(str(message.get("content", "")))
    out = template
    for message in messages:
        out = out.replace("{{ messages }}", "")
        out = out.replace("{{ .Content }}", str(message.get("content", "")))
        out = out.replace("{{ .Role }}", str(message.get("role", "")))
        out = out.replace("{{content}}", str(message.get("content", "")))
        out = out.replace("{{role}}", str(message.get("role", "")))
    if "{{ messages }}" not in out and messages:
        body = "\n".join(
            "%s: %s" % (m.get("role", ""), m.get("content", "")) for m in messages
        )
        out = out + body
    return out


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("tokenizer", type=Path)
    parser.add_argument("input", type=Path)
    parser.add_argument("--output-reserve", type=int, default=0)
    parser.add_argument("--model-id", default=None)
    parser.add_argument("--chat-template", type=Path, default=None)
    parser.add_argument("--chat-messages", type=Path, default=None)
    parser.add_argument("--tokenizer-sha256", default=None)
    args = parser.parse_args()

    raw = args.input.read_bytes()
    text = raw.decode("utf-8", errors="strict")
    tokenizer_data = args.tokenizer.read_bytes()
    tokenizer_sha = hashlib.sha256(tokenizer_data).hexdigest()

    result = {
        "characters": len(text),
        "source_sha256": hashlib.sha256(raw).hexdigest(),
        "tokenizer_sha256": tokenizer_sha,
        "expected_tokenizer_sha256": args.tokenizer_sha256,
        "tokenizer_sha256_verified": (
            tokenizer_sha.lower() == args.tokenizer_sha256.strip().lower()
            if args.tokenizer_sha256 else None
        ),
        "model_id": args.model_id,
        "tokenizer_available": False,
        "raw_input_tokens": None,
        "token_basis": "NOT_RUN",
        "output_reserve_tokens": args.output_reserve,
        "estimated_total_with_reserve": None,
        "character_estimate_tokens": estimate_tokens(text),
        "character_estimate_basis": (
            "CJK %.1f chars/token, other %.1f chars/token. ESTIMATE ONLY, not a tokenizer "
            "measurement." % (CJK_CHARACTERS_PER_TOKEN, LATIN_CHARACTERS_PER_TOKEN)
        ),
        "chat": {"template_present": False, "messages_present": False,
                 "chat_characters": None, "chat_tokens": None, "chat_basis": "NOT_RUN"},
        "scope": (
            "Exact raw text for this tokenizer; chat template, system prompt, output reserve "
            "and deployed model identity not included."
        ),
        "notes": [],
    }

    try:
        if result["tokenizer_sha256_verified"] is False:
            raise ValueError("Tokenizer SHA256 mismatch")
        exact = measure_exact(args.tokenizer, text)
        result["tokenizer_available"] = True
        result["raw_input_tokens"] = exact
        result["token_basis"] = "EXACT_TOKENIZER"
        result["estimated_total_with_reserve"] = exact + args.output_reserve
        result["notes"].append(
            "raw_input_tokens is the exact count produced by this tokenizer.json."
        )
    except Exception as exc:  # noqa: BLE001 - the exact path is optional by design
        result["notes"].append(
            "Exact tokenization NOT_RUN: %s. Installing a new Python package is not permitted, "
            "so no approximate count is presented as an exact one." % exc
        )

    if args.chat_template or args.chat_messages:
        template = ""
        if args.chat_template and args.chat_template.exists():
            template = args.chat_template.read_text(encoding="utf-8", errors="replace")
            result["chat"]["template_present"] = True
        messages = []
        if args.chat_messages and args.chat_messages.exists():
            messages = json.loads(args.chat_messages.read_text(encoding="utf-8"))
            result["chat"]["messages_present"] = True
        if template and messages and result["tokenizer_sha256_verified"] is not False:
            rendered = render_chat_template(template, messages)
            result["chat"]["chat_characters"] = len(rendered)
            try:
                result["chat"]["chat_tokens"] = measure_exact(args.tokenizer, rendered)
                result["chat"]["chat_basis"] = "EXACT_TOKENIZER"
            except Exception:
                result["chat"]["chat_tokens"] = estimate_tokens(rendered)
                result["chat"]["chat_basis"] = "ESTIMATE_NOT_EXACT"
                result["notes"].append(
                    "Chat-formatted token count is an estimate because the exact tokenizer was unavailable."
                )
        else:
            result["chat"]["chat_basis"] = "NOT_RUN"
            result["notes"].append(
                "A chat template and chat messages were required to measure the chat-formatted size."
            )

    if result["raw_input_tokens"] is None:
        result["scope"] = (
            "Character count is exact. The token count was NOT_RUN because the tokenizer "
            "runtime was unavailable; the estimate is reported separately and is not a "
            "substitute for a tokenizer measurement."
        )

    print(json.dumps(result, ensure_ascii=False))


if __name__ == "__main__":
    main()
