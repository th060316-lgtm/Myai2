import fs from "node:fs";import path from "node:path";import {createHash} from "node:crypto";import {spawnSync} from "node:child_process";import {compareModels} from "./fusion-core.mjs";
const hash=b=>createHash("sha256").update(b).digest("hex");
function inspect(dir,licenseRef,licenseReviewed){
 const file=n=>fs.readFileSync(path.join(dir,n));const config=file("config.json"),j=JSON.parse(config),tokenizer=file("tokenizer.json"),tc=file("tokenizer_config.json");
 const tensors={};let bytes=0;
 for(const n of fs.readdirSync(dir).filter(n=>n.endsWith(".safetensors")).sort()){
 const p=path.join(dir,n),fd=fs.openSync(p,"r");
 try{const prefix=Buffer.alloc(8);if(fs.readSync(fd,prefix,0,8,0)!==8)throw Error("Short header");const len=Number(prefix.readBigUInt64LE());if(!Number.isSafeInteger(len)||len<2||len>100000000)throw Error("Invalid header size");const h=Buffer.alloc(len);if(fs.readSync(fd,h,0,len,8)!==len)throw Error("Short tensor header");const parsed=JSON.parse(h.toString("utf8"));
 const size=fs.fstatSync(fd).size;bytes+=size;
 for(const [k,v] of Object.entries(parsed)){if(k==="__metadata__")continue;if(Object.hasOwn(tensors,k)||!Array.isArray(v.shape)||!Array.isArray(v.data_offsets)||v.data_offsets[0]<0||v.data_offsets[1]>size-8-len||v.data_offsets[1]<v.data_offsets[0])throw Error("Invalid tensor "+k);tensors[k]={shape:v.shape,dtype:v.dtype};}
 }finally{fs.closeSync(fd);}
 }
 return {architecture:j.architectures?.join(",")??null,configHash:hash(config),tokenizerHash:hash(tokenizer),templateHash:hash(tc),tensors:Object.fromEntries(Object.entries(tensors).sort(([a],[b])=>a.localeCompare(b))),bytes,licenseRef,licenseReviewed};
}
const [planPath,output,mergeCli]=process.argv.slice(2);
if(!planPath||!output)throw Error("Usage: node fusion-lab.mjs PLAN_JSON NEW_OUTPUT_DIR [ABSOLUTE_MERGEKIT_EXE]");
const plan=JSON.parse(fs.readFileSync(planPath,"utf8"));if(plan.models?.length!==2)throw Error("This first linear experiment requires two source checkpoints");
const models=plan.models.map(x=>({...x,path:fs.realpathSync(x.path)}));
if(models[0].path===models[1].path)throw Error("Distinct source checkpoints required");
if(fs.existsSync(output))throw Error("Output must be new, never overwrite original");
const [a,b]=models.map(x=>inspect(x.path,x.licenseRef,x.licenseReviewed));const result=compareModels(a,b);
if(!result.compatibleCandidate)throw Error(JSON.stringify(result));
const ratio=plan.ratio??0.5;if(typeof ratio!=="number"||!Number.isFinite(ratio)||ratio<=0||ratio>=1)throw Error("Invalid ratio");
const parent=fs.realpathSync(path.dirname(path.resolve(output))),target=path.join(parent,path.basename(output));for(const m of models){const rel=path.relative(m.path,target);if(!rel.startsWith(".."+path.sep)&&rel!==".."&&!path.isAbsolute(rel))throw Error("Output within source");}
const free=fs.statfsSync(parent,{bigint:true});if(free.bavail*free.bsize<BigInt(Math.max(a.bytes,b.bytes))*2n)throw Error("Insufficient free disk for initial candidate");
const config={merge_method:"linear",models:models.map((m,i)=>({model:m.path,parameters:{weight:i===0?1-ratio:ratio}})),parameters:{normalize:true},dtype:"float16"};
const conf=target+".merge.json";fs.writeFileSync(conf,JSON.stringify(config,null,2),{flag:"wx"});
if(!mergeCli){console.log(JSON.stringify({status:"PLAN_ONLY",config:conf,sourceBytes:[a.bytes,b.bytes]},null,2));process.exit(0);}
if(!path.isAbsolute(mergeCli)||!fs.existsSync(mergeCli))throw Error("Locate existing MergeKit executable");
const run=spawnSync(mergeCli,[conf,target],{shell:false,stdio:"inherit",env:{...process.env,HF_HUB_OFFLINE:"1",TRANSFORMERS_OFFLINE:"1"},timeout:3600000,windowsHide:true});
if(run.error||run.status!==0)throw Error("Merge failed; candidate not accepted");
const merged=inspect(target,"derived; review required",false);
if(JSON.stringify(merged.tensors)!==JSON.stringify(a.tensors))console.error("Output tensor metadata differs; inspect dtype/shape before acceptance");
console.log(JSON.stringify({status:"MERGE_OUTPUT_UNBENCHMARKED",output:target,outputBytes:merged.bytes,sourceBytes:[a.bytes,b.bytes],modelQuality:"UNTESTED"},null,2));
