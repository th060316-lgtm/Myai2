"""Count captured prompts with the existing model's actual chat template."""
from hashlib import file_digest
import json
from pathlib import Path
import sys

from transformers import AutoTokenizer


model_path = Path(sys.argv[1])
tokenizer = AutoTokenizer.from_pretrained(model_path, local_files_only=True)
report = json.load(sys.stdin)
window, reserve = 4096, 512
report["modelInference"] = "NOT_RUN"
report["scope"] = "Exact tokenizer and chat-template measurement of callback payloads"
report["exampleContextTokens"] = window
report["exampleOutputReserve"] = reserve
report["tokenizer"] = {}
for name in ("tokenizer.json", "tokenizer_config.json"):
    with (model_path / name).open("rb") as file:
        report["tokenizer"][name] = file_digest(file, "sha256").hexdigest()
for run in report["runs"]:
    prompts = run.pop("prompts")
    run["requests"] = {}
    for phase in ("reader", "verifier"):
        items = [item for item in prompts if item["phase"] == phase]
        lengths = [
            len(tokenizer.apply_chat_template(item["messages"], tokenize=True, add_generation_prompt=True))
            for item in items
        ]
        run["requests"][phase] = {
            "count": len(items),
            "peakPayloadBytes": max(item["bytes"] for item in items),
            "peakChatTokens": max(lengths),
            "outsideExampleWindow": sum(n + reserve > window for n in lengths),
            "actualChatTokens": lengths,
        }
print(json.dumps(report, ensure_ascii=False, indent=2))
