import fs from "node:fs";import path from "node:path";import {spawnSync} from "node:child_process";import {fileURLToPath} from "node:url";
const catalog=JSON.parse(fs.readFileSync(new URL("./software-catalog.json",import.meta.url),"utf8"));
export function makeRecord(item,located,probe){return {id:item.id,key:item.key,name:item.name,location:located??null,stage:{detected:located?"OBSERVED":"NOT_LOCATED",started:probe?.started?"OBSERVED":"UNTESTED",connected:"UNTESTED",functional:probe?.pass===true?"PASS":probe?.pass===false?"FAIL":"UNTESTED",verified:probe?.pass===true?"EXACT_FIXTURE_MATCH":"UNTESTED",crossTool:"UNTESTED",accepted:"UNTESTED"},probe:probe??null,acceptance:item.acceptance};}
function run(exe,args){const t=Date.now();const x=spawnSync(exe,args,{encoding:"utf8",timeout:15000,maxBuffer:1024*1024,windowsHide:true,shell:false});return {started:!x.error,exit:x.status,stdout:x.stdout??"",error:x.error?.message??null,ms:Date.now()-t};}
const firstFile=xs=>xs.find(x=>x&&path.isAbsolute(x)&&fs.existsSync(x)&&fs.statSync(x).isFile())??null;
function locate(item,overrides){
 if(overrides[item.key])return firstFile([overrides[item.key]]);
 const roots=[process.env.ProgramFiles,process.env["ProgramFiles(x86)"],process.env.LOCALAPPDATA].filter(Boolean);
 const hints=item.hint?roots.map(r=>path.join(r,item.hint)):[];
 // .cmd needs shell; do not automatically execute it.
 if(item.command&&process.platform==="win32"){const where=path.join(process.env.SystemRoot??"C:/Windows","System32","where.exe");const w=run(where,[item.command]);if(w.exit===0)hints.push(...w.stdout.split(/\r?\n/).map(s=>s.trim()));}
 return firstFile(hints);
}
function verify(item,exe){
 if(!exe)return null;
 let args,expected;
 if(item.key==="node"){args=["-e","process.stdout.write(String(17*19))"];expected="323";}
 else if(item.key==="pwsh"){args=["-NoProfile","-NonInteractive","-Command","[Console]::Write(17*19)"];expected="323";}
 else if(item.key==="python313"||item.key==="python312"){const version=item.key==="python313"?"3.13":"3.12";args=[...(path.basename(exe).toLowerCase()==="py.exe"?["-"+version]:[]),"-c","import sys; print(str(sys.version_info.major)+'.'+str(sys.version_info.minor),17*19)"];expected=version+" 323";}
 else if(item.key==="duckdb-cli"){args=["-csv","-noheader",":memory:","SELECT 17*19;"];expected="323";}
 else return null;
 const p=run(exe,args);return {started:p.started,exit:p.exit,ms:p.ms,pass:p.exit===0&&p.stdout.trim()===expected,error:p.error,expected,actual:p.stdout.trim().slice(0,200)};
}
export function inventory(overrides={}){
 const out=[];
 for(const item of catalog){
 try{let exe=locate(item,overrides);
 // Generic Python is not evidence of the module or ComfyUI installation.
 if(item.module&&exe){const p=run(exe,["-c","import importlib.util,sys; print(int(importlib.util.find_spec(sys.argv[1]) is not None))",item.module]);if(p.exit!==0||p.stdout.trim()!=="1")exe=null;}
 if(["comfyui","steamworks"].includes(item.key))exe=null;
 out.push(makeRecord(item,exe,verify(item,exe)));
 }catch(e){out.push({...makeRecord(item,null,null),diagnostic:String(e.message)});}
 }
 return out;
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
 const overrides=process.argv[2]?JSON.parse(fs.readFileSync(process.argv[2],"utf8")):{};
 const results=inventory(overrides);
 console.log(JSON.stringify({scope:"Bounded initial discovery; not full capability acceptance",results},null,2));
}
