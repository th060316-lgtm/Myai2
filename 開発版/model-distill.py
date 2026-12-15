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


def fit(model, train, held, device, epochs, lr, seed, resume=None, checkpoint_path=None, checkpoint_every=0, identity=None):
    """Fit only explicitly trainable parameters, using teacher text as supervision."""
    import torch
    if epochs < 1 or not math.isfinite(lr) or lr <= 0:
        raise ValueError('Invalid training budget')
    params = [p for p in model.parameters() if p.requires_grad]
    if not params or not any(not p.requires_grad for p in model.parameters()):
        raise ValueError('Expected adapter-only trainable model with frozen base')
    optimizer = torch.optim.AdamW(params, lr=lr)
    rng = random.Random(seed)
    torch.manual_seed(seed)
    steps = epoch = position = 0
    order = []
    if resume:
        meta = load_checkpoint(resume, model, optimizer, expected_identity=identity, expected_epochs=epochs, train_length=len(train))
        steps, epoch, position = (meta[k] for k in ('steps', 'epoch', 'position'))
        order = meta['order']
        if not isinstance(order, list) or sorted(order) != list(range(len(train))) or not 0 <= position <= len(order) or not 0 <= epoch <= epochs:
            raise ValueError('Corrupt checkpoint cursor')
        rng.setstate(_tuple_tree(meta['randomState']))
        torch.set_rng_state(meta['torchRng'])
        if device.startswith('cuda'):
            torch.cuda.set_rng_state_all(meta['cudaRng'])
        before = meta['heldoutLossBefore']
    else:
        before = measure(model, held, device)
    if checkpoint_every < 0:
        raise ValueError('Invalid checkpoint interval')
    while epoch < epochs:
        if not order:
            order = list(range(len(train)))
            rng.shuffle(order)
        model.train()
        for i in order[position:]:
            optimizer.zero_grad(set_to_none=True)
            loss, _ = loss_of(model, train[i], device)
            loss.backward()
            torch.nn.utils.clip_grad_norm_(params, 1.0, error_if_nonfinite=True)
            optimizer.step()
            if any(not bool(torch.isfinite(p).all().item()) for p in params):
                raise RuntimeError('Non-finite adapter weights')
            steps += 1
            position += 1
            if checkpoint_every and steps % checkpoint_every == 0 and checkpoint_path:
                save_checkpoint(checkpoint_path, model, optimizer, {
                    'identity': identity, 'epochs': epochs, 'steps': steps, 'epoch': epoch,
                    'position': position, 'order': order, 'randomState': rng.getstate(),
                    'torchRng': torch.get_rng_state(),
                    'cudaRng': torch.cuda.get_rng_state_all() if device.startswith('cuda') else None,
                    'heldoutLossBefore': before})
        epoch += 1
        position = 0
        order = []
    return {'heldoutLossBefore': before, 'heldoutLossAfter': measure(model, held, device),
            'optimizerSteps': steps, 'trainableParameters': sum(p.numel() for p in params),
            'capability': 'NOT_TESTED', 'activation': 'NOT_ACTIVATED'}


def _tuple_tree(x):
    return tuple(_tuple_tree(v) for v in x) if isinstance(x, (tuple, list)) else x



def probe_resources(device_pref="auto"):
    """Return measured resource summary without downloading anything."""
    import torch
    info = {
        "torchVersion": torch.__version__,
        "cudaAvailable": bool(torch.cuda.is_available()),
        "cudaDeviceCount": int(torch.cuda.device_count()) if torch.cuda.is_available() else 0,
        "devicePref": device_pref,
    }
    if torch.cuda.is_available():
        try:
            props = torch.cuda.get_device_properties(0)
            info["gpuName"] = getattr(props, "name", None)
            info["gpuTotalMemoryBytes"] = int(getattr(props, "total_memory", 0))
        except Exception as e:
            info["gpuProbeError"] = str(e)
    try:
        import psutil
        vm = psutil.virtual_memory()
        info["ramTotalBytes"] = int(vm.total)
        info["ramAvailableBytes"] = int(vm.available)
    except Exception:
        info["ramTotalBytes"] = None
        info["ramAvailableBytes"] = None
    return info


def save_checkpoint(path, model, optimizer, meta):
    """Atomic-ish checkpoint: write tmp then rename. Stores only adapter + optimizer + meta."""
    import torch
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(path.suffix + ".tmp")
    payload = {
        "meta": meta,
        "adapter": {k: v.detach().cpu() for k, v in model.state_dict().items() if "lora_" in k.lower()},
        "optimizer": optimizer.state_dict() if optimizer is not None else None,
    }
    torch.save(payload, tmp)
    if not payload['adapter']:
        raise ValueError('No LoRA weights to checkpoint')
    tmp.replace(path)
    path.with_suffix(path.suffix + '.sha256').write_text(digest(path), encoding='ascii')
    return digest(path)


def load_checkpoint(path, model, optimizer=None, *, expected_identity=None, expected_epochs=None, train_length=None):
    import torch
    path = Path(path)
    if not path.is_file():
        raise FileNotFoundError(str(path))
    sidecar = path.with_suffix(path.suffix + '.sha256')
    if not sidecar.is_file() or sidecar.read_text(encoding='ascii').strip() != digest(path):
        raise ValueError('Checkpoint integrity mismatch')
    payload = torch.load(path, map_location="cpu", weights_only=True)
    if not isinstance(payload, dict) or "adapter" not in payload:
        raise ValueError("Checkpoint missing adapter payload")
    meta = payload.get('meta')
    if not isinstance(meta, dict):
        raise ValueError('Checkpoint metadata missing')
    if expected_epochs is not None:
        if meta.get('identity') != expected_identity or meta.get('epochs') != expected_epochs:
            raise ValueError('Resume identity or training budget changed')
        steps, epoch, position, order = (meta.get(k) for k in ('steps', 'epoch', 'position', 'order'))
        if (type(steps) is not int or type(epoch) is not int or type(position) is not int
                or not isinstance(order, list) or any(type(i) is not int for i in order)
                or train_length is None or sorted(order) != list(range(train_length))
                or not 0 <= epoch < expected_epochs or not 1 <= position <= train_length
                or steps != epoch * train_length + position or payload.get('optimizer') is None):
            raise ValueError('Corrupt checkpoint cursor or optimizer missing')
    expected = {k for k in model.state_dict() if 'lora_' in k.lower()}
    if not expected or set(payload['adapter']) != expected:
        raise ValueError('Checkpoint adapter keys mismatch')
    for k, v in payload['adapter'].items():
        if v.shape != model.state_dict()[k].shape:
            raise ValueError('Checkpoint adapter shape mismatch')
    missing, unexpected = model.load_state_dict(payload["adapter"], strict=False)
    # Only LoRA keys should load; unexpected non-lora is a problem
    bad = [k for k in unexpected if "lora" not in k.lower()]
    if bad:
        raise RuntimeError(f"Unexpected non-adapter keys in checkpoint: {bad[:5]}")
    if optimizer is not None and payload.get("optimizer") is not None:
        optimizer.load_state_dict(payload["optimizer"])
    return meta


def verify_candidate_dir(out_dir, base_dir, expected_manifest="myai2-distillation.json"):
    """Post-train integrity: manifest present, adapter files exist, base unchanged."""
    out = Path(out_dir)
    base = Path(base_dir)
    if not out.is_dir():
        return {"ok": False, "reason": "output dir missing"}
    man = out / expected_manifest
    if not man.is_file():
        return {"ok": False, "reason": "manifest missing — incomplete candidate"}
    try:
        meta = json.loads(man.read_text(encoding="utf-8"))
    except Exception as e:
        return {"ok": False, "reason": f"manifest unreadable: {e}"}
    if meta.get('status') != 'ADAPTER_CANDIDATE' or not isinstance(meta.get('rightsAcknowledgement'), str) or not meta['rightsAcknowledgement'].strip():
        return {'ok': False, 'reason': 'candidate status or rights missing'}
    if str(base.resolve()) != meta.get('base'):
        return {'ok': False, 'reason': 'candidate base mismatch'}
    for name in ('sourceHashes', 'outputHashes', 'datasetHashes'):
        if not isinstance(meta.get(name), dict) or not meta[name] or any(not isinstance(v,str) or len(v)!=64 for v in meta[name].values()):
            return {'ok': False, 'reason': name+' missing or invalid'}
    if (out / 'adapter_model.bin').exists():
        return {'ok': False, 'reason': 'pickle adapter is not supported'}
    adapter_files = list(out.rglob("*.safetensors"))
    if not adapter_files:
        return {"ok": False, "reason": "no adapter weight files"}
    if any(p.is_symlink() for p in base.rglob('*')) or any(p.is_symlink() for p in out.rglob('*')):
        return {'ok': False, 'reason': 'symlink in model tree'}
    current = {str(p.relative_to(base)): digest(p) for p in sorted(base.rglob("*")) if p.is_file()}
    if current != meta['sourceHashes']:
        return {'ok': False, 'reason': 'base weights changed since training'}
    outputs = {str(p.relative_to(out)): digest(p) for p in sorted(out.rglob('*')) if p.is_file() and p != man}
    if outputs != meta['outputHashes']:
        return {'ok': False, 'reason': 'candidate output hash mismatch'}
    return {"ok": True, "manifest": meta, "adapterFiles": [str(p.relative_to(out)) for p in adapter_files]}


def reload_adapter_for_inference(base_dir, adapter_dir, device="cpu"):
    """Safe reload path for evaluation: frozen base + PEFT adapter, no training side effects."""
    import torch
    from transformers import AutoTokenizer, AutoModelForCausalLM
    from peft import PeftModel
    base = Path(base_dir).resolve(strict=True)
    adapter = Path(adapter_dir).resolve(strict=True)
    v = verify_candidate_dir(adapter, base)
    if not v.get("ok"):
        raise RuntimeError("Candidate verification failed: " + v.get("reason", "unknown"))
    tokenizer = AutoTokenizer.from_pretrained(str(base), local_files_only=True, trust_remote_code=False)
    model = AutoModelForCausalLM.from_pretrained(
        str(base), local_files_only=True, trust_remote_code=False, use_safetensors=True,
        torch_dtype=torch.float32 if device == "cpu" else torch.float16
    )
    model = PeftModel.from_pretrained(model, str(adapter), local_files_only=True, is_trainable=False)
    model.to(device)
    model.eval()
    return tokenizer, model, v


def generate_candidate(base_dir, adapter_dir, prompt, device='cpu', max_new_tokens=128):
    import torch
    messages = prompt if isinstance(prompt,list) else [{'role':'user','content':prompt}]
    if not messages or any(not isinstance(m,dict) or m.get('role') not in ('system','user','assistant') or not isinstance(m.get('content'),str) for m in messages) or not 1 <= max_new_tokens <= 4096:
        raise ValueError('Prompt or generation budget invalid')
    tokenizer, model, verification = reload_adapter_for_inference(base_dir, adapter_dir, device)
    ids = tokenizer.apply_chat_template(messages, tokenize=True, add_generation_prompt=True, return_tensors='pt').to(device)
    with torch.no_grad():
        generated = model.generate(ids, max_new_tokens=max_new_tokens, do_sample=False)
    return {'output': tokenizer.decode(generated[0][ids.shape[-1]:], skip_special_tokens=True),
            'candidateStatus': verification['manifest']['status'], 'capability': 'NOT_EVALUATED'}


def run(args):
    # This is a separate, explicitly invoked experiment; no network or dependency installer.
    os.environ['HF_HUB_OFFLINE'] = '1'
    os.environ['TRANSFORMERS_OFFLINE'] = '1'
    base = Path(args.base).resolve(strict=True)
    out = Path(args.output).resolve()
    if getattr(args, 'verify_only', False):
        return verify_candidate_dir(out if out.exists() else Path(args.output), base)
    import torch
    if getattr(args, 'prompt', None) is not None:
        return generate_candidate(base, out, args.prompt, args.device if args.device != 'auto' else ('cuda' if torch.cuda.is_available() else 'cpu'), args.max_new_tokens)
    if getattr(args, 'messages_stdin', False):
        import sys
        messages=json.load(sys.stdin)
        return generate_candidate(base,out,messages,args.device if args.device != 'auto' else ('cuda' if torch.cuda.is_available() else 'cpu'),args.max_new_tokens)
    from transformers import AutoTokenizer, AutoModelForCausalLM, BitsAndBytesConfig
    from peft import LoraConfig, get_peft_model, prepare_model_for_kbit_training
    resource_info = probe_resources(args.device)
    for field in ('train', 'holdout', 'rights'):
        if not getattr(args, field):
            raise ValueError(field + ' required for training')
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
    identity = {'baseHashes':source_hashes,'datasetHashes':dataset_hashes,'rights':args.rights,
                'targets':args.targets,'rank':args.rank,'lr':args.lr,'seed':args.seed,
                'maxTokens':args.max_tokens,'nf4':args.nf4,'device':device}
    checkpoint_path = Path(args.resume) if args.resume else out.with_suffix('.checkpoint.pt')
    result = fit(model, training, holdout, device, args.epochs, args.lr, args.seed,
                 resume=args.resume, checkpoint_path=checkpoint_path,
                 checkpoint_every=args.checkpoint_every, identity=identity)
    after_hashes = {str(p.relative_to(base)): digest(p) for p in sorted(base.rglob('*')) if p.is_file()}
    if after_hashes != source_hashes or any(digest(Path(p)) != dataset_hashes[k] for k,p in [('train', args.train),('holdout', args.holdout)]):
        raise RuntimeError('Input changed during experiment; candidate not published')
    out.mkdir(parents=True, exist_ok=False)
    # A partial output without the final manifest is not a completed candidate.
    model.save_pretrained(str(out), safe_serialization=True)
    result.update(status='ADAPTER_CANDIDATE', resources=resource_info, sourceHashes=source_hashes, datasetHashes=dataset_hashes,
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
    for k in ('base', 'output'):
        p.add_argument('--'+k, required=True)
    for k in ('train', 'holdout', 'rights'):
        p.add_argument('--'+k)
    p.add_argument('--device', default='auto')
    p.add_argument('--nf4', action='store_true')
    p.add_argument('--rank', type=int, default=8)
    p.add_argument('--targets', nargs='+', default=['all-linear'])
    p.add_argument('--max-tokens', type=int, default=1024)
    p.add_argument('--epochs', type=int, default=1)
    p.add_argument('--lr', type=float, default=0.0002)
    p.add_argument('--seed', type=int, default=42)
    p.add_argument('--resume', default=None, help='Path to previous checkpoint to resume from')
    p.add_argument('--checkpoint-every', type=int, default=0, help='Save intermediate checkpoint every N steps (0=off)')
    p.add_argument('--verify-only', action='store_true', help='Only verify an existing candidate dir and exit')
    p.add_argument('--prompt', default=None, help='Explicit local candidate generation; no training')
    p.add_argument('--messages-stdin', action='store_true', help='Read prepared chat messages as JSON from stdin')
    p.add_argument('--max-new-tokens', type=int, default=128)
    a = p.parse_args()
    if a.targets == ['all-linear']:
        a.targets = 'all-linear'
    print(json.dumps(run(a), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
