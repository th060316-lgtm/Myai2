"""Offline response distillation candidate. Never downloads or activates a model."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import random
import unicodedata


def digest(path):
    h = hashlib.sha256()
    with path.open('rb') as f:
        for block in iter(lambda: f.read(1024 * 1024), b''):
            h.update(block)
    return h.hexdigest()


def key(text):
    return ' '.join(unicodedata.normalize('NFKC', text).casefold().split())


def load_pairs(path):
    rows = []
    for n, line in enumerate(Path(path).read_text(encoding='utf-8-sig').splitlines(), 1):
        if not line.strip():
            continue
        row = json.loads(line)
        if not isinstance(row, dict) or any(not isinstance(row.get(k), str) or not row[k].strip()
                for k in ('prompt', 'response', 'source')):
            raise ValueError(f'Invalid prompt/response/source at line {n}')
        rows.append({k: row[k] for k in ('prompt', 'response', 'source')})
    if not rows:
        raise ValueError('Empty dataset')
    return rows


def check_split(train, held):
    if not train or not held:
        raise ValueError('Both training and holdout are required for this experiment')
    if {key(r['prompt']) for r in train} & {key(r['prompt']) for r in held}:
        raise ValueError('Training/holdout normalized prompt overlap')


def encode(tokenizer, row, limit):
    """Mask prompt tokens; fail explicitly on incompatible templates, not silent truncation."""
    prompt = [{'role': 'user', 'content': row['prompt']}]
    prefix = tokenizer.apply_chat_template(prompt, tokenize=True, add_generation_prompt=True)
    full = tokenizer.apply_chat_template(prompt + [{'role': 'assistant', 'content': row['response']}],
                                         tokenize=True, add_generation_prompt=False)
    # Some templates return BatchEncoding, others list[int].
    if hasattr(prefix, 'keys'):
        prefix = prefix['input_ids']
    if hasattr(full, 'keys'):
        full = full['input_ids']
    prefix, full = list(prefix), list(full)
    if not prefix or len(full) <= len(prefix) or full[:len(prefix)] != prefix:
        raise ValueError('Chat template does not have a stable generation prefix; use a compatible template/encoder')
    if len(full) > limit:
        raise ValueError(f'Example requires {len(full)} tokens, exceeds experiment limit {limit}; not truncated')
    return full, [-100] * len(prefix) + full[len(prefix):]


def loss_of(model, example, device):
    import torch
    ids, labels = example
    x = torch.tensor([ids], dtype=torch.long, device=device)
    y = torch.tensor([labels], dtype=torch.long, device=device)
    loss = model(input_ids=x, labels=y).loss
    if not bool(torch.isfinite(loss).item()):
        raise RuntimeError('Non-finite training/evaluation loss')
    return loss, sum(t != -100 for t in labels[1:])


def measure(model, examples, device):
    import torch
    model.eval()
    total = tokens = 0
    with torch.no_grad():
        for example in examples:
            loss, n = loss_of(model, example, device)
            total += float(loss.item()) * n
            tokens += n
    if not tokens:
        raise ValueError('No supervised tokens')
    return total / tokens


def fit(model, train, held, device, epochs, lr, seed):
    """Fit only explicitly trainable parameters, using teacher text as supervision."""
    import torch
    if epochs < 1 or not math.isfinite(lr) or lr <= 0:
        raise ValueError('Invalid training budget')
    params = [p for p in model.parameters() if p.requires_grad]
    if not params or not any(not p.requires_grad for p in model.parameters()):
        raise ValueError('Expected adapter-only trainable model with frozen base')
    before = measure(model, held, device)
    optimizer = torch.optim.AdamW(params, lr=lr)
    rng = random.Random(seed)
    torch.manual_seed(seed)
    steps = 0
    for _ in range(epochs):
        order = list(range(len(train)))
        rng.shuffle(order)
        model.train()
        for i in order:
            optimizer.zero_grad(set_to_none=True)
            loss, _ = loss_of(model, train[i], device)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(params, 1.0, error_if_nonfinite=True)
            optimizer.step()
            if any(not bool(torch.isfinite(p).all().item()) for p in params):
                raise RuntimeError('Non-finite adapter weights')
            steps += 1
    return {'heldoutLossBefore': before, 'heldoutLossAfter': measure(model, held, device),
            'optimizerSteps': steps, 'trainableParameters': sum(p.numel() for p in params),
            'capability': 'NOT_TESTED', 'activation': 'NOT_ACTIVATED'}


def run(args):
    # This is a separate, explicitly invoked experiment; no network or dependency installer.
    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['TRANSFORMERS_OFFLINE'] = '1'
    import torch
    from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    base = Path(args.base).resolve(strict=True)
    out = Path(args.output).resolve()
    if not base.is_dir() or out.exists() or base in out.parents or out in base.parents:
        raise ValueError('Use existing local base and new output directory outside it')
    if not args.rights.strip():
        raise ValueError('Record actual operator-reviewed base and teacher/data rights')
    dataset_hashes = {k: digest(Path(p)) for k, p in [('train', args.train), ('holdout', args.holdout)]}
    train, held = load_pairs(args.train), load_pairs(args.holdout)
    check_split(train, held)
    source_hashes = {str(p.relative_to(base)): digest(p) for p in sorted(base.rglob('*')) if p.is_file()}
    if not any(p.endswith('.safetensors') for p in source_hashes):
        raise ValueError('This route needs existing Hugging Face Safetensors weights, not GGUF')
    device = ('cuda' if torch.cuda.is_available() else 'cpu') if args.device == 'auto' else args.device
    if args.nf4 and not device.startswith('cuda'):
        raise ValueError('This NF4 route needs available CUDA; choose dense CPU route or another trainer')
    tokenizer = AutoTokenizer.from_pretrained(str(base), local_files_only=True, trust_remote_code=False)
    training = [encode(tokenizer, row, args.max_tokens) for row in train]
    holdout = [encode(tokenizer, row, args.max_tokens) for row in held]
    torch.manual_seed(args.seed)
    opts = dict(local_files_only=True, trust_remote_code=False, use_safetensors=True)
    if args.nf4:
        dtype = torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16
        opts.update(quantization_config=BitsAndBytesConfig(load_in_4bit=True, bnb_4bit_quant_type='nf4',
            bnb_4bit_use_double_quant=True, bnb_4bit_compute_dtype=dtype), device_map={'': device})
    else:
        opts.update(torch_dtype=torch.float32 if device == 'cpu' else torch.bfloat16 if torch.cuda.is_bf16_supported() else torch.float16)
    model = AutoModelForCausalLM.from_pretrained(str(base), **opts)
    if args.nf4:
        model = prepare_model_for_kbit_training(model)
    else:
        model.to(device)
    model.config.use_cache = False
    model = get_peft_model(model, LoraConfig(r=args.rank, lora_alpha=2*args.rank,
        target_modules=args.targets, bias='none', task_type='CAUSAL_LM'))
    if any(p.requires_grad and 'lora_' not in name for name, p in model.named_parameters()):
        raise RuntimeError('Unexpected trainable non-LoRA parameter')
    result = fit(model, training, holdout, device, args.epochs, args.lr, args.seed)
    after_hashes = {str(p.relative_to(base)): digest(p) for p in sorted(base.rglob('*')) if p.is_file()}
    if after_hashes != source_hashes or any(digest(Path(p)) != dataset_hashes[k] for k,p in [('train', args.train),('holdout', args.holdout)]):
        raise RuntimeError('Input changed during experiment; candidate not published')
    out.mkdir(parents=True, exist_ok=False)
    # A partial output without the final manifest is not a completed candidate.
    model.save_pretrained(str(out), safe_serialization=True)
    result.update(status='ADAPTER_CANDIDATE', sourceHashes=source_hashes, datasetHashes=dataset_hashes,
                  outputHashes={str(p.relative_to(out)):digest(p) for p in sorted(out.rglob('*')) if p.is_file()},
                  rightsAcknowledgement=args.rights, trainExamples=len(train), holdoutExamples=len(held),
                  seed=args.seed, epochs=args.epochs, learningRate=args.lr, rank=args.rank,
                  targets=args.targets, maxTokens=args.max_tokens, device=device, nf4=args.nf4,
                  base=str(base), torchVersion=torch.__version__, holdoutScope='normalized prompt overlap only',
                  teacherSources=sorted({r['source'] for r in train}),
                  holdoutSources=sorted({r['source'] for r in held}))
    with (out/'myai2-distillation.json').open('x', encoding='utf-8') as f:
        json.dump(result, f, ensure_ascii=False, indent=2)
    return result


def main():
    p = argparse.ArgumentParser(description=__doc__)
    for k in ('base', 'train', 'holdout', 'output', 'rights'):
        p.add_argument('--'+k, required=True)
    p.add_argument('--device', default='auto')
    p.add_argument('--nf4', action='store_true')
    p.add_argument('--rank', type=int, default=8)
    p.add_argument('--targets', nargs='+', default=['all-linear'])
    p.add_argument('--max-tokens', type=int, default=1024)
    p.add_argument('--epochs', type=int, default=1)
    p.add_argument('--lr', type=float, default=0.0002)
    p.add_argument('--seed', type=int, default=42)
    a = p.parse_args()
    if a.targets == ['all-linear']:
        a.targets = 'all-linear'
    print(json.dumps(run(a), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
