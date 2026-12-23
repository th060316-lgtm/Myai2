"""Offline whole-model Safetensors fusion. Numerical candidate, never a quality verdict.

Only dense FP32/FP16/BF16 checkpoints with equal semantic configuration and tokenizer
assets are linearly merged. Input shard partition/order may differ. No downloads,
model code execution, training, or changes to input directories are performed.
"""
import argparse
import ctypes
import importlib.util
import json
import math
import os
import re
from pathlib import Path
import shutil
import struct
import sys
import tempfile

_spec = importlib.util.spec_from_file_location('fusion_stream', Path(__file__).with_name('fusion-stream.py'))
stream = importlib.util.module_from_spec(_spec)
_spec.loader.exec_module(stream)
TOKENIZER_FILES = ('tokenizer.json', 'tokenizer.model', 'spiece.model', 'vocab.json', 'vocab.txt', 'merges.txt', 'tokenizer_config.json', 'special_tokens_map.json', 'added_tokens.json', 'chat_template.jinja')


def read_json(path):
    return json.loads(path.read_text(encoding='utf-8'), object_pairs_hook=stream.unique)


def file_sha(path):
    with path.open('rb') as f:
        return stream.digest(f)


def member(root, name):
    """Index members are flat checkpoint filenames, never arbitrary paths/symlinks."""
    if not isinstance(name, str) or '/' in name or '\\' in name or name in ('', '.', '..'):
        raise ValueError('Unsafe model member: ' + str(name))
    p = root / name
    if p.is_symlink() or not p.is_file():
        raise ValueError('Missing or symbolic model member: ' + name)
    return p


def inspect_model(directory):
    root = Path(directory).resolve(strict=True)
    if not root.is_dir():
        raise ValueError('Model input must be a directory')
    config_path = member(root, 'config.json')
    config = read_json(config_path)
    if not isinstance(config, dict):
        raise ValueError('config.json must be an object')
    if config.get('quantization_config') or config.get('auto_map'):
        raise ValueError('Quantized or executable custom-code model requires a separate conversion/transfer route')
    index_path = root / 'model.safetensors.index.json'
    index = None
    if index_path.exists():
        member(root, index_path.name)
        index = read_json(index_path)
        weight_map = index.get('weight_map')
        if not isinstance(weight_map, dict) or not weight_map:
            raise ValueError('Invalid shard index')
        if not all(isinstance(k,str) and isinstance(v,str) for k,v in weight_map.items()):
            raise ValueError('Index tensor/file names must be strings')
        names = sorted(set(weight_map.values()))
    else:
        weight_map = None
        names = ['model.safetensors']
    entries, assets = {}, {'config.json': file_sha(config_path)}
    if index:
        assets[index_path.name] = file_sha(index_path)
    for name in names:
        if not isinstance(name, str) or not name.endswith('.safetensors'):
            raise ValueError('Index must reference Safetensors shards')
        path = member(root, name)
        with path.open('rb') as f:
            base, tensors, _ = stream.inspect(f)
        assets[name] = file_sha(path)
        for key, (dtype, shape, start, end) in tensors.items():
            if key in entries:
                raise ValueError('Duplicate tensor across shards: ' + key)
            if weight_map is not None and weight_map.get(key) != name:
                raise ValueError('Index/header disagreement: ' + key)
            entries[key] = dict(file=name, base=base, dtype=dtype, shape=list(shape), start=start, end=end)
    if weight_map is not None and set(weight_map) != set(entries):
        raise ValueError('Index tensor set mismatch')
    tokenizers = {}
    for name in TOKENIZER_FILES:
        if (root / name).exists():
            tokenizers[name] = file_sha(member(root, name))
    if not any(name in tokenizers for name in ('tokenizer.json', 'tokenizer.model', 'spiece.model', 'vocab.json', 'vocab.txt')):
        raise ValueError('Local tokenizer assets required')
    licenses = {}
    for p in root.iterdir():
        if re.match(r'^(?:source_[ab]_)*(?:license|copying|notice)',p.name.lower()):
            licenses[p.name] = file_sha(member(root, p.name))
    if not licenses:
        raise ValueError('Local license/notice provenance required; no license inferred')
    for name in ('generation_config.json',):
        if (root / name).exists():
            assets[name] = file_sha(member(root, name))
    assets.update(tokenizers)
    assets.update(licenses)
    return dict(root=str(root), config=config, tensors=entries, tokenizers=tokenizers, licenses=licenses, files=assets)


def semantic_config(config, primary_generation=False):
    # These upstream bookkeeping values do not affect token/weight interpretation.
    excluded = {'_name_or_path', 'transformers_version'}
    if primary_generation:
        excluded.update(('bos_token_id', 'eos_token_id', 'pad_token_id', 'transformers.js_config'))
    comparable = {k:v for k,v in config.items() if k not in excluded}
    if primary_generation:
        # Transformers LlamaConfig defines mlp_bias=False when omitted.
        comparable.setdefault('mlp_bias', False)
    return comparable


_GENERATION_METADATA = {'bos_token', 'eos_token', 'pad_token', 'additional_special_tokens', 'chat_template'}


def shared_llama_tokenizer(a, b):
    # Preserve the full tokenization/ID table. The primary chat template and
    # generation markers may differ, while every marker must already be a token.
    if not a['tokenizers'].get('tokenizer.json'):
        return False
    def data(model):
        cfg = model['tokenizers']
        fixed = {k:v for k,v in cfg.items() if k not in ('tokenizer_config.json','special_tokens_map.json','chat_template.jinja')}
        root = Path(model['root'])
        tokens = read_json(member(root,'tokenizer.json'))
        known = {t['content'] for t in tokens.get('added_tokens',[]) if isinstance(t,dict) and isinstance(t.get('content'),str)}
        remaining = {}
        for name in ('tokenizer_config.json','special_tokens_map.json'):
            if name not in cfg:
                continue
            meta = read_json(member(root,name))
            if not isinstance(meta,dict):
                return None
            for key in ('bos_token','eos_token','pad_token','additional_special_tokens'):
                values = meta.get(key)
                if values is None:
                    continue
                values = values if isinstance(values,list) else [values]
                if any((item.get('content') if isinstance(item,dict) else item) not in known for item in values):
                    return None
            remaining[name] = {k:v for k,v in meta.items() if k not in _GENERATION_METADATA}
        return fixed, remaining
    first, second = data(a), data(b)
    return first is not None and first == second


def compare_models(a, b, primary_generation=False):
    reasons = []
    llama = a['config'].get('model_type') == b['config'].get('model_type') == 'llama'
    generation_override = primary_generation and llama
    if primary_generation and not llama:
        reasons.append('PRIMARY_GENERATION_POLICY_REQUIRES_LLAMA')
    if semantic_config(a['config'],generation_override) != semantic_config(b['config'],generation_override):
        reasons.append('MODEL_CONFIG_MISMATCH')
    if a['tokenizers'] != b['tokenizers'] and not (generation_override and shared_llama_tokenizer(a,b)):
        reasons.append('TOKENIZER_MISMATCH')
    signature = lambda model: {k:(v['dtype'],v['shape']) for k,v in model['tensors'].items()}
    if signature(a) != signature(b):
        reasons.append('TENSOR_NAME_SHAPE_DTYPE_MISMATCH')
    return dict(linearCompatible=not reasons, reasons=reasons,
                alternatives=['ADAPTER_MERGE_WITH_MATCHING_BASE', 'OFFLINE_TEACHER_STUDENT_DISTILLATION'] if reasons else [],
                semanticCompatibility='USER_REVIEW_REQUIRED', modelQuality='NOT_TESTED',
                generationPolicy='PRIMARY_LLAMA' if generation_override else 'IDENTICAL')


def publish_directory(stage, output):
    """Atomically publish without overwriting even an empty concurrent directory."""
    if sys.platform == 'linux':
        libc = ctypes.CDLL(None, use_errno=True)
        rename = getattr(libc, 'renameat2', None)
        if rename is None:
            raise OSError('Atomic no-replace directory publication unavailable')
        rename.argtypes = [ctypes.c_int, ctypes.c_char_p, ctypes.c_int, ctypes.c_char_p, ctypes.c_uint]
        rename.restype = ctypes.c_int
        if rename(-100, os.fsencode(stage), -100, os.fsencode(output), 1) != 0:
            code = ctypes.get_errno()
            raise OSError(code, os.strerror(code), str(output))
    elif os.name == 'nt':
        os.rename(stage, output)  # Windows rename fails for any preexisting target.
    else:
        raise OSError('Atomic no-replace publication is supported on Linux/Windows only')


def shard_groups(tensors, budget):
    groups, current, size = [], [], 0
    for key in sorted(tensors):
        entry = tensors[key]
        length = entry['end'] - entry['start']
        if current and size > 0 and size + length > budget:
            groups.append(current); current, size = [], 0
        current.append(key); size += length
    if current:
        groups.append(current)
    return groups


def merge_models(a_dir, b_dir, output_dir, ratio=.5, chunk_values=262144,
                 max_shard_bytes=2_000_000_000, backend='auto', license_acknowledgements=None, primary_generation=False):
    if not math.isfinite(ratio) or not 0 < ratio < 1 or type(chunk_values) is not int or chunk_values < 1:
        raise ValueError('Invalid ratio/chunk size')
    if type(max_shard_bytes) is not int or max_shard_bytes < 1 or backend not in ('auto', 'numpy', 'scalar'):
        raise ValueError('Invalid shard budget/backend')
    output = Path(output_dir).absolute()
    if output.exists() or output.is_symlink():
        raise FileExistsError('Output must not exist')
    a, b = inspect_model(a_dir), inspect_model(b_dir)
    if Path(a['root']) == Path(b['root']):
        raise ValueError('Distinct model directories required')
    for source in (a,b):
        if Path(source['root']) in output.resolve().parents:
            raise ValueError('Output cannot be inside a source model')
    comparison = compare_models(a,b,primary_generation)
    if {t['file']:a['files'][t['file']] for t in a['tensors'].values()} == {t['file']:b['files'][t['file']] for t in b['tensors'].values()}:
        raise ValueError('Distinct checkpoint weights required')
    if not comparison['linearCompatible']:
        raise ValueError(json.dumps(comparison))
    acknowledgements = license_acknowledgements or []
    expected = [source['licenses'] for source in (a,b)]
    if acknowledgements != expected:
        raise ValueError('Explicit acknowledgement of both exact license SHA256 mappings required')
    np = None
    if backend != 'scalar':
        try:
            import numpy as np
        except ImportError:
            if backend == 'numpy':
                raise
    output.parent.mkdir(parents=True, exist_ok=True)
    stage = Path(tempfile.mkdtemp(prefix='.myai2-model-', dir=output.parent))
    try:
        groups = shard_groups(a['tensors'], max_shard_bytes)
        weight_map, outputs, blocks, checks, total_size = {}, {}, 0, 0, 0
        for group_index, keys in enumerate(groups, 1):
            name = f'model-{group_index:05d}-of-{len(groups):05d}.safetensors'
            header, cursor = {'__metadata__': {'format':'pt'}}, 0
            for key in keys:
                t = a['tensors'][key]; length = t['end']-t['start']
                header[key] = dict(dtype=t['dtype'], shape=t['shape'], data_offsets=[cursor,cursor+length])
                cursor += length; weight_map[key] = name
            raw = json.dumps(header, ensure_ascii=False, separators=(',', ':')).encode('utf-8')
            raw += b' ' * (-len(raw) % 8)
            target = stage / name
            with target.open('xb') as dest:
                dest.write(struct.pack('<Q',len(raw))); dest.write(raw)
                for key in keys:
                    ta,tb = a['tensors'][key],b['tensors'][key]
                    width = stream.WIDTH[ta['dtype']]
                    with member(Path(a['root']),ta['file']).open('rb') as af, member(Path(b['root']),tb['file']).open('rb') as bf:
                        af.seek(ta['base']+ta['start']); bf.seek(tb['base']+tb['start'])
                        for offset in range(0,ta['end']-ta['start'],chunk_values*width):
                            count = min(chunk_values*width,ta['end']-ta['start']-offset)
                            aa,bb = af.read(count),bf.read(count)
                            if len(aa)!=count or len(bb)!=count:
                                raise ValueError('Source truncated during merge')
                            result = stream.merge_block(aa,bb,ta['dtype'],ratio,np)
                            # Round-trip every chunk; catches storage overflow as well as NaN.
                            finite = (np.all((np.frombuffer(result,'<u2') & 0x7f80) != 0x7f80) if ta['dtype']=='BF16' else np.isfinite(np.frombuffer(result,'<f4' if ta['dtype']=='F32' else '<f2')).all()) if np is not None else all(math.isfinite(v) for v in stream.decode_scalar(result,ta['dtype']))
                            if not finite:
                                raise ValueError('Merged storage overflow/non-finite')
                            for index in {0,count//width//2,count//width-1}:
                                pos=index*width
                                x=next(stream.decode_scalar(aa[pos:pos+width],ta['dtype']))
                                y=next(stream.decode_scalar(bb[pos:pos+width],ta['dtype']))
                                if result[pos:pos+width] != stream.encode_scalar(x*(1-ratio)+y*ratio,ta['dtype']):
                                    raise ValueError('Independent numeric verification failed')
                                checks+=1
                            dest.write(result); blocks+=1
                dest.flush(); os.fsync(dest.fileno())
            with target.open('rb') as merged:
                stream.inspect(merged)
            outputs[name] = file_sha(target); total_size += cursor
        for name in ('config.json', 'generation_config.json', *a['tokenizers']):
            source = Path(a['root']) / name
            if source.exists():
                shutil.copyfile(member(Path(a['root']),name),stage/name)
        for label,source in (('A',a),('B',b)):
            for name in source['licenses']:
                shutil.copyfile(member(Path(source['root']),name),stage/f'SOURCE_{label}_{name}')
        (stage/'model.safetensors.index.json').write_text(json.dumps(dict(metadata=dict(total_size=total_size),weight_map=weight_map),indent=2),encoding='utf-8')
        for source in (a,b):
            if any(file_sha(member(Path(source['root']),name)) != sha for name,sha in source['files'].items()):
                raise ValueError('Source changed during merge')
        manifest = dict(schemaVersion=1,status='MODEL_NUMERICAL_CANDIDATE',method='linear',ratio=ratio,
                        backend='numpy' if np is not None else 'scalar',tensorCount=len(weight_map),
                        shardCount=len(groups),tensorBytes=total_size,chunks=blocks,sampleChecks=checks,
                        chunkValues=chunk_values,maxShardBytes=max_shard_bytes,
                        sources=[dict(files=s['files'],licenses=s['licenses']) for s in (a,b)],
                        outputShards=outputs,outputFiles={p.name:file_sha(p) for p in stage.iterdir()},sourceUnchanged=True,configTokenizerMatch=a['config']==b['config'] and a['tokenizers']==b['tokenizers'],
                        generationPolicy=comparison['generationPolicy'],tensorContractCompatible=True,
                        licenseReview='USER_ACKNOWLEDGED_EXACT_DOCUMENTS_NOT_LEGAL_VERDICT',
                        modelQuality='NOT_TESTED',loadInference='NOT_TESTED',semanticCompatibility='USER_REVIEW_REQUIRED')
        (stage/'myai2-fusion-manifest.json').write_text(json.dumps(manifest,indent=2,ensure_ascii=False),encoding='utf-8')
        publish_directory(stage,output)
        return manifest
    finally:
        if stage.exists():
            shutil.rmtree(stage)


def verify_candidate(directory):
    """Verify the published candidate before registering it as an intelligence source.

    Integrity and tensor/container loadability are checked; inference/quality still
    requires the real model runtime and separate fixed evaluation tasks.
    """
    root = Path(directory).resolve(strict=True)
    manifest = read_json(member(root,'myai2-fusion-manifest.json'))
    if manifest.get('schemaVersion') != 1 or manifest.get('status') != 'MODEL_NUMERICAL_CANDIDATE':
        raise ValueError('Unsupported candidate manifest')
    files = manifest.get('outputFiles')
    if not isinstance(files,dict) or not files:
        raise ValueError('Missing output integrity evidence')
    model = inspect_model(root)
    if set(files) != set(model['files']):
        raise ValueError('Candidate integrity manifest must cover every required model file exactly')
    for name,expected in files.items():
        if model['files'][name] != expected:
            raise ValueError('Candidate file changed: ' + name)
    shard_names = {t['file'] for t in model['tensors'].values()}
    shard_hashes = {name:model['files'][name] for name in shard_names}
    if manifest.get('outputShards') != shard_hashes or manifest.get('shardCount') != len(shard_names):
        raise ValueError('Candidate shard inventory mismatch')
    actual_bytes = sum(t['end']-t['start'] for t in model['tensors'].values())
    if len(model['tensors']) != manifest['tensorCount'] or manifest.get('tensorBytes') != actual_bytes:
        raise ValueError('Candidate tensor inventory mismatch')
    return dict(status='CANDIDATE_INTEGRITY_VERIFIED',manifestSha256=file_sha(root/'myai2-fusion-manifest.json'),
                tensorCount=manifest['tensorCount'],modelQuality='NOT_TESTED',loadInference='NOT_TESTED')


def main():
    parser=argparse.ArgumentParser(description=__doc__)
    parser.add_argument('a',nargs='?'); parser.add_argument('b',nargs='?'); parser.add_argument('output',nargs='?')
    parser.add_argument('--verify',metavar='MODEL_DIRECTORY')
    parser.add_argument('--inspect-only',action='store_true')
    parser.add_argument('--license-ack',help='JSON file containing [A license filename:SHA256 mapping, B mapping]')
    parser.add_argument('--ratio',type=float,default=.5)
    parser.add_argument('--primary-generation',action='store_true',help='Keep first Llama checkpoint generation metadata; require identical tokenization/IDs and compatible architecture')
    parser.add_argument('--chunk-values',type=int,default=262144)
    parser.add_argument('--max-shard-bytes',type=int,default=2_000_000_000)
    parser.add_argument('--backend',choices=['auto','numpy','scalar'],default='auto')
    args=parser.parse_args()
    if args.verify:
        print(json.dumps(verify_candidate(args.verify),indent=2)); return
    if not args.a or not args.b:
        parser.error('two local model directories are required')
    if args.inspect_only:
        a,b=inspect_model(args.a),inspect_model(args.b)
        result=dict(comparison=compare_models(a,b,args.primary_generation),licenseAcknowledgements=[a['licenses'],b['licenses']],tensorCounts=[len(a['tensors']),len(b['tensors'])])
    else:
        if not args.output or not args.license_ack:
            parser.error('output and --license-ack are required to merge')
        result=merge_models(args.a,args.b,args.output,args.ratio,args.chunk_values,args.max_shard_bytes,args.backend,read_json(Path(args.license_ack)),primary_generation=args.primary_generation)
    print(json.dumps(result,indent=2,ensure_ascii=False))


if __name__=='__main__':
    main()
