"""tokenizer-measure tests.

Two paths are exercised:
  1. The real environment, where the optional 'tokenizers' package is absent.
     The exact token count must then be reported as NOT_RUN and the estimate
     must be labelled as an estimate. Nothing may be presented as exact.
  2. A stub 'tokenizers' module on PYTHONPATH, so the exact code path is
     executed and its output contract is verified. The stub is a test double:
     it is NOT the real tokenizer package and the counts it produces are not
     real token counts.
"""
import json
import os
import subprocess
import sys
import tempfile
from pathlib import Path

HERE = Path(__file__).resolve().parent
SCRIPT = HERE / "tokenizer-measure.py"

CHECKS = 0


def ok(condition, message):
    global CHECKS
    assert condition, message
    CHECKS += 1


def run_tool(tokenizer, source, extra=None, env=None, cwd=None):
    cmd = [sys.executable, str(SCRIPT), str(tokenizer), str(source)]
    if extra:
        cmd.extend(extra)
    run_env = dict(os.environ)
    if env:
        run_env.update(env)
    proc = subprocess.run(cmd, capture_output=True, text=True, env=run_env, cwd=cwd)
    return proc


STUB = """
class _Encoding:
    def __init__(self, ids):
        self.ids = ids


class Tokenizer:
    def __init__(self, path):
        self.path = path

    @staticmethod
    def from_file(path):
        return Tokenizer(path)

    def encode(self, text, add_special_tokens=False):
        # Deterministic test double: not a real tokenizer.
        return _Encoding(list(range(max(1, len(text) // 4))))
"""


def main():
    tmp = Path(tempfile.mkdtemp(prefix="myai2-tokenizer-"))

    tokenizer = tmp / "tokenizer.json"
    tokenizer.write_text(json.dumps({"version": "1.0", "model": {"type": "BPE"}}), encoding="utf-8")
    source = tmp / "input.txt"
    text = "日本語の合成資料です。" * 200
    source.write_text(text, encoding="utf-8")

    # ------------------------------------------------ exact path is NOT_RUN
    proc = run_tool(tokenizer, source)
    ok(proc.returncode == 0, "the tool runs without the optional package")
    out = json.loads(proc.stdout)
    ok(out["characters"] == len(text), "the character count is exact")
    ok(out["tokenizer_available"] is False, "the unavailable tokenizer is reported")
    ok(out["raw_input_tokens"] is None, "no token count is invented")
    ok(out["token_basis"] == "NOT_RUN", "the token basis is explicitly NOT_RUN")
    ok(out["character_estimate_tokens"] > 0, "a labelled estimate is still reported")
    ok("ESTIMATE ONLY" in out["character_estimate_basis"], "the estimate is labelled as an estimate")
    ok(any("NOT_RUN" in note for note in out["notes"]), "the notes explain the NOT_RUN")
    ok(out["source_sha256"], "the source hash is recorded")
    ok(out["tokenizer_sha256"], "the tokenizer hash is recorded")
    ok(out["scope"].startswith("Character count is exact"), "the scope states the limitation")

    # ------------------------------------------- exact path with a test double
    stub_dir = tmp / "stub"
    (stub_dir / "tokenizers").mkdir(parents=True)
    (stub_dir / "tokenizers" / "__init__.py").write_text(STUB, encoding="utf-8")
    proc = run_tool(tokenizer, source, env={"PYTHONPATH": str(stub_dir)})
    ok(proc.returncode == 0, "the tool runs with the test double on PYTHONPATH")
    out2 = json.loads(proc.stdout)
    ok(out2["tokenizer_available"] is True, "the exact path is taken")
    ok(out2["raw_input_tokens"] == max(1, len(text) // 4), "the exact path returns the tokenizer count")
    ok(out2["token_basis"] == "EXACT_TOKENIZER", "the exact basis is reported")
    ok(out2["estimated_total_with_reserve"] == out2["raw_input_tokens"], "the reserve is added separately")
    ok(any("exact count" in note for note in out2["notes"]), "the exact path is described")

    # ------------------------------------------------------------- chat path
    template = tmp / "template.jinja"
    template.write_text("{{ messages }}", encoding="utf-8")
    messages = tmp / "messages.json"
    messages.write_text(json.dumps([{"role": "user", "content": "こんにちは"}]), encoding="utf-8")
    proc = run_tool(tokenizer, source, [
        "--chat-template", str(template),
        "--chat-messages", str(messages),
        "--output-reserve", "512",
        "--model-id", "local-fixture",
    ], env={"PYTHONPATH": str(stub_dir)})
    ok(proc.returncode == 0, "the chat path runs")
    out3 = json.loads(proc.stdout)
    ok(out3["chat"]["template_present"] is True, "the chat template is detected")
    ok(out3["chat"]["messages_present"] is True, "the chat messages are detected")
    ok(out3["chat"]["chat_characters"] is not None, "the chat-formatted size is measured")
    ok(out3["chat"]["chat_tokens"] is not None, "the chat token count is measured")
    ok(out3["output_reserve_tokens"] == 512, "the output reserve is recorded")
    ok(out3["model_id"] == "local-fixture", "the model identity is carried through")
    ok(out3["estimated_total_with_reserve"] == out3["raw_input_tokens"] + 512,
       "the reserve is added to the raw input only, never mixed into it")

    # ------------------------------------------- chat path without a tokenizer
    proc = run_tool(tokenizer, source, [
        "--chat-template", str(template),
        "--chat-messages", str(messages),
    ])
    out4 = json.loads(proc.stdout)
    ok(out4["chat"]["chat_basis"] == "ESTIMATE_NOT_EXACT", "the chat estimate is labelled")
    ok(any("estimate" in note.lower() for note in out4["notes"]), "the estimate is explained in the notes")

    # --------------------------------------------------------- error handling
    broken = tmp / "broken.txt"
    broken.write_bytes(bytes([0xff, 0xfe, 0x00]) + b"bad")
    proc = run_tool(tokenizer, broken)
    ok(proc.returncode != 0, "invalid UTF-8 is rejected")

    print("%d tokenizer-measure checks PASS" % CHECKS)


if __name__ == "__main__":
    main()
