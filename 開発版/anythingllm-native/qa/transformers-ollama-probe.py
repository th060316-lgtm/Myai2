"""Offline Torch inference behind the subset of the Ollama API used by native-host."""
import argparse
from hashlib import file_digest
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
from pathlib import Path
from time import monotonic

import torch
from transformers import AutoModelForCausalLM, AutoTokenizer


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("model_dir", type=Path)
    parser.add_argument("--port", type=int, default=11445)
    parser.add_argument("--max-new-tokens", type=int, default=128)
    precision = parser.add_mutually_exclusive_group()
    precision.add_argument("--int8", action="store_true")
    precision.add_argument("--bf16", action="store_true")
    args = parser.parse_args()
    torch.set_num_threads(4)
    tokenizer = AutoTokenizer.from_pretrained(args.model_dir, local_files_only=True)
    model = AutoModelForCausalLM.from_pretrained(
        args.model_dir, local_files_only=True, torch_dtype=torch.bfloat16 if args.bf16 else torch.float32
    ).eval()
    if args.int8:
        torch.backends.quantized.engine = "x86"
        model = torch.ao.quantization.quantize_dynamic(model, {torch.nn.Linear}, dtype=torch.qint8, inplace=True)
    weights = args.model_dir / "model.safetensors"
    with weights.open("rb") as file:
        digest = file_digest(file, "sha256").hexdigest()
    model_id = "qwen2.5-0.5b-instruct"
    print(json.dumps({"weightsSha256": digest, "torch": torch.__version__, "dynamicInt8": args.int8, "bf16": args.bf16}), flush=True)

    class Handler(BaseHTTPRequestHandler):
        def reply(self, value, status=200):
            data = json.dumps(value).encode()
            self.send_response(status)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def do_GET(self):
            if self.path == "/api/tags":
                self.reply({"models": [{"name": model_id, "size": weights.stat().st_size, "digest": digest}]})
            else:
                self.reply({}, 404)

        def do_POST(self):
            if self.path != "/api/chat":
                self.reply({}, 404)
                return
            payload = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            if payload["model"] != model_id:
                self.reply({}, 400)
                return
            inputs = tokenizer.apply_chat_template(
                payload["messages"], add_generation_prompt=True, tokenize=True,
                return_dict=True, return_tensors="pt"
            )
            start = monotonic()
            with torch.inference_mode():
                output = model.generate(**inputs, do_sample=False, max_new_tokens=args.max_new_tokens)
            input_length = inputs["input_ids"].shape[1]
            generated = output[0, input_length:]
            message = tokenizer.decode(generated, skip_special_tokens=True).strip()
            eos_ids = model.generation_config.eos_token_id
            if isinstance(eos_ids, int):
                eos_ids = [eos_ids]
            stopped = int(generated[-1]) in eos_ids
            metrics = {"promptTokens": input_length, "completionTokens": len(generated),
                       "stop": "eos" if stopped else "output_limit",
                       "elapsedMs": round(1000 * (monotonic() - start))}
            print(json.dumps({"modelOutput": message, **metrics}, ensure_ascii=False), flush=True)
            self.reply({"model": model_id, "message": {"content": message},
                        "prompt_eval_count": input_length, "eval_count": len(generated),
                        "done": True, "done_reason": "stop" if stopped else "length"})

    HTTPServer(("127.0.0.1", args.port), Handler).serve_forever()


if __name__ == "__main__":
    main()
