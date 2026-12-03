"""Offline exact raw-text token measurement for a specified local tokenizer.json."""
import argparse
import hashlib
import json
from pathlib import Path
from tokenizers import Tokenizer

def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("tokenizer", type=Path)
    parser.add_argument("input", type=Path)
    args = parser.parse_args()
    raw = args.input.read_bytes()
    text = raw.decode("utf-8", errors="strict")
    tokenizer_data = args.tokenizer.read_bytes()
    tokenizer = Tokenizer.from_file(str(args.tokenizer))
    encoded = tokenizer.encode(text, add_special_tokens=False)
    print(json.dumps({
        "characters": len(text),
        "source_sha256": hashlib.sha256(raw).hexdigest(),
        "tokenizer_sha256": hashlib.sha256(tokenizer_data).hexdigest(),
        "raw_input_tokens": len(encoded.ids),
        "scope": "Exact raw text for this tokenizer; chat template, system prompt, output reserve and deployed model identity not included."
    }, ensure_ascii=False))

if __name__ == "__main__":
    main()
