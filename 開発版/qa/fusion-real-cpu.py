
import hashlib, json, time
from importlib.metadata import version
from pathlib import Path
import torch
from transformers import AutoTokenizer,AutoModelForCausalLM
torch.set_num_threads(min(4, len(__import__('os').sched_getaffinity(0))))
sources=json.loads(Path('sources.json').read_text())
tokenizer=AutoTokenizer.from_pretrained('instruct',trust_remote_code=False,local_files_only=True)
tasks=[
 {"id":"arithmetic","prompt":"What is 7 plus 6? Answer with only the number.","expected":"13"},
 {"id":"quantity","prompt":"A box has 5 red and 4 blue pencils. How many pencils are in the box? Answer with only the number.","expected":"9"},
 {"id":"reference","prompt":"The workshop is closed Tuesday and open Wednesday. On which day is it open? Answer with one word.","expected":"Wednesday"},
 {"id":"sorting","prompt":"Which letter comes first alphabetically: F or B? Answer with one letter.","expected":"B"},
 {"id":"japanese","prompt":"「赤い箱には3本、青い箱には2本の鉛筆があります。全部で何本ですか。数字だけで答えてください。」","expected":"5"},
 {"id":"creativity","prompt":"Write one short sentence combining an observatory with an unexpected use for rain."},
]
cases=[]
for kind in ['base','instruct','merged']:
 if not Path(kind).exists(): continue
 started=time.perf_counter()
 if kind in sources:
    model_file=Path(kind,'model.safetensors')
    with model_file.open('rb') as f: actual=hashlib.file_digest(f,'sha256').hexdigest()
    if actual!=sources[kind]['upstream_weight_sha256']: raise ValueError('Checkpoint digest differs from upstream LFS metadata')
 model=AutoModelForCausalLM.from_pretrained(kind,trust_remote_code=False,local_files_only=True,use_safetensors=True,torch_dtype=torch.float32).eval()
 load=float(time.perf_counter()-started)
 results=[]
 with torch.inference_mode():
  for case in tasks:
   text=tokenizer.apply_chat_template([{'role':'user','content':case['prompt']}],tokenize=False,add_generation_prompt=True)
   tokens=tokenizer(text,return_tensors='pt',add_special_tokens=False)
   before=time.perf_counter()
   result=model.generate(**tokens,max_new_tokens=32,do_sample=False,pad_token_id=tokenizer.eos_token_id)
   ids=result[0,tokens['input_ids'].shape[1]:]
   answer=tokenizer.decode(ids,skip_special_tokens=True).strip()
   results.append({**case,'actual':answer,'exact':(answer==case['expected']) if 'expected' in case else None,'prompt_tokens':int(tokens['input_ids'].shape[1]),'generated_tokens':len(ids),'seconds':round(time.perf_counter()-before,4)})
 item={'model':kind,'parameters':sum(p.numel() for p in model.parameters()),'load_seconds':round(load,3),'exact_matches':sum(r['exact'] is True for r in results),'exact_tasks':sum(r['exact'] is not None for r in results),'tasks':results}
 print(json.dumps({'model':kind,'matches':item['exact_matches'],'load_seconds':item['load_seconds']},ensure_ascii=False),flush=True)
 cases.append(item)
 del model
report={'scope':'SmolLM2 matched CPU smoke with a fixed instruct chat template; small authored cases and one unscored creative output; neither GPT-4o/Astra nor native AnythingLLM integration tested',
        'torch':torch.__version__,'threads':torch.get_num_threads(),'sources':sources,'results':cases}
report['generation_stop_policy']='Each checkpoint generation_config EOS; shared prompt template, 32-token cap and greedy decoding.'
report['packages']={name:version(name) for name in ('transformers','safetensors','numpy')}
for filename,key in [('compatibility.json','default_contract'),('compatibility-primary.json','fusion_contract')]:
 if Path(filename).exists(): report[key]=json.loads(Path(filename).read_text())['comparison']
if Path('merged-verify.json').exists(): report['fusion_verification']=json.loads(Path('merged-verify.json').read_text())
Path('real-model-evidence.json').write_text(json.dumps(report,ensure_ascii=False,indent=2)+'\n')
