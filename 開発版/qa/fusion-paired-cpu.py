"""Paired, offline Smoke evaluation of the fixed SmolLM2 checkpoints."""
import argparse
import hashlib
import json
import re
import time
import unicodedata
from pathlib import Path

CASES = (
    ("en-add-a", "en-add", "A box contains 8 yellow beads and 9 white beads. How many beads are in it? Reply with digits only.", "17", "number", ()),
    ("en-add-b", "en-add", "A bag contains 6 orange discs and 8 purple discs. How many discs are in it? Reply with digits only.", "14", "number", ()),
    ("ja-add-a", "ja-add", "赤いペンが4本、青いペンが7本あります。全部で何本ですか。数字だけで答えてください。", "11", "number", ()),
    ("ja-add-b", "ja-add", "白い皿が8枚、緑の皿が5枚あります。全部で何枚ですか。数字だけで答えてください。", "13", "number", ()),
    ("schedule-a", "schedule", "The studio is closed on Friday and opens on Saturday. On which day does the studio open? Reply with the day only.", "Saturday", "choice", ("Friday", "Saturday")),
    ("schedule-b", "schedule", "The archive is closed on Monday and opens on Tuesday. On which day does the archive open? Reply with the day only.", "Tuesday", "choice", ("Monday", "Tuesday")),
    ("order-a", "order", "Which letter comes first alphabetically, K or D? Reply with the single uppercase letter.", "D", "choice", ("K", "D")),
    ("order-b", "order", "Which letter comes first alphabetically, P or H? Reply with the single uppercase letter.", "H", "choice", ("P", "H")),
)
INSTRUCT_SHA = "5af571cbf074e6d21a03528d2330792e532ca608f24ac70a143f6b369968ab8c"
MERGED_SHA = "2db1229d860263aa739094617e307c6b5bdee997494a0caf9d855c774a41a443"


def score(text, expected, kind, choices=()):
    """Report exact formatting and conservative, unambiguous content separately."""
    observed = unicodedata.normalize("NFKC", text).strip()
    if kind == "number":
        format_ok = bool(re.fullmatch(r"[0-9]+", observed))
        numbers = set(re.findall(r"(?<![0-9.+-])[+-]?[0-9]+(?![0-9]|\.[0-9]|[A-Za-z])", observed))
        explicit = set(re.findall(
            r"(?:[=＝]|(?:answer|total)\s*(?:is|:)|(?:答え|合計)\s*(?:は|:))\s*([+-]?[0-9]+)(?![0-9]|\.[0-9])",
            observed, flags=re.I))
        if len(explicit) == 1:
            return format_ok, explicit == {expected}
        return format_ok, not explicit and numbers == {expected}
    format_ok = observed in choices
    short = observed.strip(" \t\n.!?\"'")
    if short.casefold() in {choice.casefold() for choice in choices}:
        return format_ok, short.casefold() == expected.casefold()
    choices_pattern = "|".join(re.escape(choice) for choice in choices)
    if len(expected) == 1:
        claims = re.findall(
            r"\b(?:the letter\s+)?[\"']?(" + choices_pattern + r")[\"']?\s+(?:comes|is|appears|goes)\s+(?:alphabetically\s+)?first\b",
            observed, flags=re.I)
    else:
        claims = re.findall(
            r"\b(?:opens|is open|will open)\s+on\s+(" + choices_pattern + r")\b",
            observed, flags=re.I)
    return format_ok, {claim.casefold() for claim in claims} == {expected.casefold()}


def stop_reason(tokens, eos_id, cap):
    if tokens and tokens[-1] == eos_id:
        return "EOS"
    if len(tokens) >= cap:
        return "OUTPUT_CAP"
    return "OTHER"


def verify_sha(path, expected):
    with path.open("rb") as stream:
        actual = hashlib.file_digest(stream, "sha256").hexdigest()
    if actual != expected:
        raise ValueError(f"Unexpected weights at {path.name}")
    return actual


def evaluate(workdir, threads, cap):
    import torch
    import transformers
    from transformers import AutoModelForCausalLM, AutoTokenizer, GenerationConfig

    torch.set_num_threads(threads)
    control = workdir / "instruct"
    candidate = workdir / "merged"
    checks = {
        "instruct": verify_sha(control / "model.safetensors", INSTRUCT_SHA),
        "merged": verify_sha(candidate / "model-00001-of-00001.safetensors", MERGED_SHA),
    }
    tokenizer = AutoTokenizer.from_pretrained(control, local_files_only=True, trust_remote_code=False)
    eos = tokenizer.eos_token_id
    settings = GenerationConfig(do_sample=False, max_new_tokens=cap,
                                bos_token_id=tokenizer.bos_token_id, pad_token_id=eos, eos_token_id=eos)
    rows = []
    for name, directory in (("instruct", control), ("merged", candidate)):
        start = time.perf_counter()
        model = AutoModelForCausalLM.from_pretrained(
            directory, local_files_only=True, trust_remote_code=False, use_safetensors=True,
            torch_dtype=torch.float32).eval()
        load_seconds = round(time.perf_counter() - start, 4)
        for case_id, pair, prompt, expected, kind, choices in CASES:
            rendered = tokenizer.apply_chat_template([{"role": "user", "content": prompt}],
                                                      tokenize=False, add_generation_prompt=True)
            encoded = tokenizer(rendered, return_tensors="pt", add_special_tokens=False)
            start = time.perf_counter()
            with torch.inference_mode():
                generated = model.generate(**encoded, generation_config=settings)
            input_tokens = encoded["input_ids"].shape[1]
            added = generated[0, input_tokens:].tolist()
            output = tokenizer.decode(added, skip_special_tokens=True).strip()
            format_ok, correct = score(output, expected, kind, choices)
            rows.append(dict(model=name, case_id=case_id, pair=pair, prompt=prompt,
                             expected=expected, output=output, format_ok=format_ok, content_correct=correct,
                             exact=output == expected, input_tokens=input_tokens, output_tokens=len(added),
                             stop=stop_reason(added, eos, cap), elapsed_seconds=round(time.perf_counter()-start, 4),
                             load_seconds=load_seconds))
            print(f"{name} {case_id}: {rows[-1]['stop']}", flush=True)
        del model
    summary = {}
    for name in checks:
        subset = [r for r in rows if r["model"] == name]
        summary[name] = {
            k: sum(r[k] for r in subset) for k in ("format_ok", "content_correct", "exact")
        } | {"cases": len(subset), "EOS": sum(r["stop"] == "EOS" for r in subset),
             "OUTPUT_CAP": sum(r["stop"] == "OUTPUT_CAP" for r in subset)}
    return dict(scope="Newly authored paired CPU smoke cases. Only these tasks and fixed checkpoints were tested.",
                previous_exact_5_case_run="Preserved separately, 0/5 for each checkpoint",
                torch=torch.__version__, transformers=transformers.__version__, threads=threads,
                weights_sha256=checks, max_new_tokens=cap, eos_token_id=eos, dtype="float32",
                sample=False, scoring_revision="predicate-aware-v1", summary=summary, cases=rows)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("workdir", type=Path)
    parser.add_argument("output", type=Path)
    parser.add_argument("--threads", type=int, default=2)
    parser.add_argument("--max-new-tokens", type=int, default=16)
    args = parser.parse_args()
    if args.threads < 1 or args.max_new_tokens < 1:
        parser.error("threads and max-new-tokens must be positive")
    if args.output.exists():
        parser.error("output already exists")
    result = evaluate(args.workdir, args.threads, args.max_new_tokens)
    with args.output.open("x") as stream:
        json.dump(result, stream, ensure_ascii=False, indent=2)
        stream.write("\n")
    print(json.dumps(result["summary"]))
