"""Reproduce synthetic whole-model memory/time measurements; no LLM quality claims."""
import importlib.util
import json
from pathlib import Path
import subprocess
import struct
import sys
import tempfile
import numpy as np
from safetensors import safe_open

HERE=Path(__file__).resolve().parent
spec=importlib.util.spec_from_file_location('fusion_model',HERE/'fusion-model.py')
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)


def run():
    if sys.platform!='linux':
        raise SystemExit('This RSS benchmark uses Linux ru_maxrss (KiB); fusion itself supports Linux/Windows')
    with tempfile.TemporaryDirectory(prefix='myai2-model-scale-') as directory:
        root=Path(directory)
        for mib in (8,64):
            trial=root/str(mib);trial.mkdir()
            for label,value in [('a',1.),('b',5.)]:
                p=trial/label;p.mkdir()
                (p/'config.json').write_text('{"model_type":"synthetic-scale"}')
                (p/'tokenizer.json').write_text('{"synthetic":true}')
                (p/'LICENSE').write_text('Synthetic numerical fixture only')
                weight_map={}
                for n in range(2):
                    name=f'shard-{n}.safetensors';count=mib*1024*1024//8
                    raw=json.dumps({f'w{n}':{'dtype':'F32','shape':[count],'data_offsets':[0,count*4]}}).encode();raw+=b' '*(-len(raw)%8)
                    with (p/name).open('wb') as f:
                        f.write(struct.pack('<Q',len(raw))+raw)
                        block=np.full(65536,value,dtype='f4').tobytes()
                        for start in range(0,count,65536):
                            f.write(block[:min(65536,count-start)*4])
                    weight_map[f'w{n}']=name
                (p/'model.safetensors.index.json').write_text(json.dumps({'weight_map':weight_map}))
            ack=[m.inspect_model(trial/k)['licenses'] for k in ('a','b')]
            (trial/'ack.json').write_text(json.dumps(ack))
            wrapper="import runpy,resource,time,sys,json; start=time.monotonic(); sys.argv=sys.argv[1:]; runpy.run_path(sys.argv[0],run_name='__main__'); print(json.dumps(dict(peakRssKiB=resource.getrusage(resource.RUSAGE_SELF).ru_maxrss,elapsedSeconds=round(time.monotonic()-start,3))),file=sys.stderr)"
            command=[sys.executable,'-c',wrapper,str(HERE/'fusion-model.py'),str(trial/'a'),str(trial/'b'),str(trial/'out'),'--license-ack',str(trial/'ack.json'),'--chunk-values','65536','--max-shard-bytes','8388608']
            measured=subprocess.run(command,text=True,capture_output=True,check=True)
            manifest=json.loads(measured.stdout);result=json.loads(measured.stderr.strip().splitlines()[-1])
            result.update(sourceMiBEach=mib,sourceCount=2,outputShards=manifest['shardCount'],chunks=manifest['chunks'],sourceUnchanged=manifest['sourceUnchanged'])
            for name in manifest['outputShards']:
                with safe_open(trial/'out'/name,framework='np') as f:
                    for key in f.keys():
                        if not np.all(f.get_tensor(key)==3.):
                            raise AssertionError('Independent expected=3 mismatch')
            result['allOutputElementsEqualIndependentExpected3']=True
            print(json.dumps(result),flush=True)

if __name__=='__main__':run()
