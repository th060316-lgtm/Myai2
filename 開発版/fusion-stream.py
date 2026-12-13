"""Bounded-memory, same-shard Safetensors linear merge; candidate, not model QA."""
import argparse
import hashlib
import json
import math
import os
from pathlib import Path
import struct
import tempfile

WIDTH = {'F32': 4, 'F16': 2, 'BF16': 2}


def unique(pairs):
    out = {}
    for k, v in pairs:
        if k in out:
            raise ValueError('Duplicate header key: ' + k)
        out[k] = v
    return out


def inspect(f):
    f.seek(0)
    prefix = f.read(8)
    if len(prefix) != 8:
        raise ValueError('Short header')
    n = struct.unpack('<Q', prefix)[0]
    if not 2 <= n <= 100_000_000:
        raise ValueError('Invalid header length')
    raw = f.read(n)
    if len(raw) != n or not raw.startswith(b'{'):
        raise ValueError('Invalid header')
    header = json.loads(raw, object_pairs_hook=unique)
    meta = header.pop('__metadata__', {})
    if not isinstance(meta, dict) or not all(isinstance(v, str) for v in meta.values()):
        raise ValueError('Invalid metadata')
    entries = {}
    for key, t in header.items():
        dtype, shape, offsets = t['dtype'], t['shape'], t['data_offsets']
        if dtype not in WIDTH or not isinstance(shape, list) or any(type(v) is not int or v < 0 for v in shape):
            raise ValueError('Unsupported tensor: ' + key)
        if not isinstance(offsets, list) or len(offsets) != 2 or any(type(v) is not int or v < 0 for v in offsets):
            raise ValueError('Invalid offsets: ' + key)
        start, end = offsets
        if end - start != math.prod(shape) * WIDTH[dtype]:
            raise ValueError('Invalid tensor length: ' + key)
        entries[key] = (dtype, tuple(shape), start, end)
    cursor = 0
    for _, _, start, end in sorted(entries.values(), key=lambda t: (t[2], t[3])):
        if start != cursor:
            raise ValueError('Overlapping or missing tensor bytes')
        cursor = end
    if not entries or f.seek(0, 2) != 8 + n + cursor:
        raise ValueError('Tensor payload length mismatch')
    return 8 + n, entries, raw


def digest(f):
    f.seek(0)
    h = hashlib.sha256()
    while block := f.read(1024 * 1024):
        h.update(block)
    return h.hexdigest()


def decode_scalar(data, dtype):
    if dtype == 'BF16':
        return (struct.unpack('<f', b'\0\0' + data[i:i+2])[0] for i in range(0, len(data), 2))
    return (v[0] for v in struct.iter_unpack('<f' if dtype == 'F32' else '<e', data))


def encode_scalar(v, dtype):
    if not math.isfinite(v):
        raise ValueError('Non-finite merged value')
    if dtype == 'BF16':
        bits = struct.unpack('<I', struct.pack('<f', v))[0]
        return struct.pack('<H', ((bits + 0x7fff + ((bits >> 16) & 1)) >> 16) & 0xffff)
    return struct.pack('<f' if dtype == 'F32' else '<e', v)


def merge_block(a, b, dtype, ratio, np):
    if np is None:
        return b''.join(encode_scalar((1-ratio)*x + ratio*y, dtype) for x,y in zip(decode_scalar(a,dtype),decode_scalar(b,dtype)))
    def decode(data):
        if dtype == 'BF16':
            return (np.frombuffer(data, '<u2').astype('<u4') << 16).view('<f4').astype('<f8')
        return np.frombuffer(data, '<f4' if dtype == 'F32' else '<f2').astype('<f8')
    v = (1-ratio)*decode(a) + ratio*decode(b)
    if not np.isfinite(v).all():
        raise ValueError('Non-finite merged value')
    if dtype == 'BF16':
        bits = v.astype('<f4').view('<u4')
        return ((bits + 0x7fff + ((bits >> 16) & 1)) >> 16).astype('<u2').tobytes()
    return v.astype('<f4' if dtype == 'F32' else '<f2').tobytes()


def merge(a_path, b_path, output, ratio=0.5, chunk_values=262144, backend='auto'):
    a_path, b_path, output = map(Path, (a_path, b_path, output))
    if not math.isfinite(ratio) or not 0 < ratio < 1 or type(chunk_values) is not int or chunk_values < 1:
        raise ValueError('Invalid ratio/chunk size')
    if backend not in ('auto','scalar','numpy'):
        raise ValueError('Unknown backend')
    if a_path.samefile(b_path) or output.exists():
        raise ValueError('Distinct inputs and new output required')
    np = None
    if backend != 'scalar':
        try:
            import numpy as np
        except ImportError:
            if backend == 'numpy':
                raise
    with a_path.open('rb') as a, b_path.open('rb') as b:
        a_base, ae, raw = inspect(a)
        b_base, be, _ = inspect(b)
        if {k:v[:2] for k,v in ae.items()} != {k:v[:2] for k,v in be.items()}:
            raise ValueError('Incompatible tensor names, shapes or dtypes')
        before = [digest(a), digest(b)]
        output.parent.mkdir(parents=True, exist_ok=True)
        fd, temp = tempfile.mkstemp(prefix='.myai2-merge-', dir=output.parent)
        checks = blocks = 0
        try:
            with os.fdopen(fd, 'w+b') as dest:
                dest.write(struct.pack('<Q',len(raw)) + raw)
                for key,(dtype,shape,start,end) in sorted(ae.items(),key=lambda item:(item[1][2],item[1][3])):
                    a.seek(a_base + start); b.seek(b_base + be[key][2])
                    width = WIDTH[dtype]
                    for offset in range(0,end-start,chunk_values*width):
                        count = min(chunk_values*width,end-start-offset)
                        aa,bb = a.read(count),b.read(count)
                        if len(aa)!=count or len(bb)!=count:
                            raise ValueError('Short tensor read')
                        merged=merge_block(aa,bb,dtype,ratio,np)
                        if len(merged)!=count:
                            raise ValueError('Invalid merged length')
                        for i in {0,count//width//2,count//width-1}:
                            pos=i*width
                            x=next(decode_scalar(aa[pos:pos+width],dtype)); y=next(decode_scalar(bb[pos:pos+width],dtype))
                            expected=encode_scalar(x*(1-ratio)+y*ratio,dtype)
                            if merged[pos:pos+width]!=expected:
                                raise ValueError('Independent numeric spot check failed')
                            checks+=1
                        dest.write(merged);blocks+=1
                dest.flush(); os.fsync(dest.fileno())
                _, actual, _ = inspect(dest)
                if actual != ae or before != [digest(a),digest(b)]:
                    raise ValueError('Output structure or source integrity changed')
                result_hash=digest(dest)
            if os.name == 'nt':
                os.rename(temp,output)  # no-replace Windows publication; no hardlink privilege required
            else:
                os.link(temp,output)  # publish completed candidate, never replace an existing path
            return {'status':'TENSOR_SHARD_MERGED','backend':'numpy' if np is not None else 'scalar','tensorCount':len(ae),'chunks':blocks,'sampleChecks':checks,'chunkValues':chunk_values,'sourceSha256':before,'outputSha256':result_hash,'sourceUnchanged':True,'modelQuality':'NOT_TESTED','semanticCompatibility':'NOT_ESTABLISHED'}
        finally:
            if os.path.exists(temp):
                os.unlink(temp)


if __name__=='__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('a');p.add_argument('b');p.add_argument('output')
    p.add_argument('--ratio',type=float,default=0.5)
    p.add_argument('--chunk-values',type=int,default=262144)
    p.add_argument('--backend',choices=['auto','numpy','scalar'],default='auto')
    x=p.parse_args()
    print(json.dumps(merge(x.a,x.b,x.output,x.ratio,x.chunk_values,x.backend),indent=2))
