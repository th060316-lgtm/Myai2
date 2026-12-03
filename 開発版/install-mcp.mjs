import { existsSync, readFileSync, writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { execFileSync } from "node:child_process";
import { buildConfig, getParent } from "./thinking-core.mjs";
const args=process.argv.slice(2);
const opt=k=>{const i=args.indexOf(k);return i<0?undefined:args[i+1];};
const repo=opt("--repo"),major=Number(opt("--major"));
if(!repo||!/^[-\w.]+\/[-\w.]+$/.test(repo)||!Number.isSafeInteger(major)||major<1)throw Error("Usage: node install-mcp.mjs --repo OWNER/REPO --major PR [--config PATH] [--gh PATH] [--register-subissues NUMBERS]");
const home=process.env.APPDATA;
const path=resolve(opt("--config")||(home?join(home,"anythingllm-desktop","storage","plugins","anythingllm_mcp_servers.json"):"anythingllm_mcp_servers.json"));
if(!existsSync(path))throw Error("MCP config not found. Open Agent Skills or supply the existing file with --config; no config changed.");
const ghPath=opt("--gh")||(process.platform==="win32"?execFileSync("where.exe",["gh"],{encoding:"utf8"}).trim().split(/\r?\n/)[0]:"gh");
const target=JSON.parse(execFileSync(ghPath,["api","repos/"+repo+"/pulls/"+major],{encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:60000}));
if(target.state!=="open"||target.number!==major)throw Error("Target PR not open");
const requested=opt("--register-subissues");
if(requested){
  const call=(p,...a)=>JSON.parse(execFileSync(ghPath,["api","repos/"+repo+"/"+p,...a],{encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:60000}));
  const children=p=>JSON.parse(execFileSync(ghPath,["api","--paginate","--slurp","repos/"+repo+"/issues/"+p+"/sub_issues"],{encoding:"utf8",stdio:["ignore","pipe","pipe"],timeout:60000})).flat();
  const longNumber=getParent(target.body,"Parent-Long-term");
  const projectNumber=getParent(call("issues/"+longNumber).body,"Parent-Project");
  const parent=call("issues/"+projectNumber);
  if(parent.pull_request||parent.state!=="open")throw Error("Invalid Project");
  const nums=[...new Set(requested.split(",").map(Number))];
  const planned=nums.map(n=>{
    if(!Number.isSafeInteger(n)||n<1||n===projectNumber||n===major)throw Error("Invalid child number");
    const issue=call("issues/"+n);
    if(issue.pull_request||issue.state!=="open"||getParent(issue.body,"Parent-Project")!==projectNumber)throw Error("Child parent mismatch: "+n);
    return issue;
  });
  for(const issue of planned){
    if(!children(projectNumber).some(c=>c.number===issue.number))
      call("issues/"+projectNumber+"/sub_issues","-X","POST","-F","sub_issue_id="+issue.id);
  }
  if(!planned.every(issue=>children(projectNumber).some(c=>c.number===issue.number)))throw Error("Native child link readback failed");
  console.log("Native child links verified: "+nums.join(","));
}
const entry={command:process.execPath,args:[fileURLToPath(new URL("./thinking-mcp.mjs",import.meta.url))],env:{MYAI2_REPO:repo,MYAI2_MAJOR:String(major),MYAI2_GH:ghPath,MYAI2_EVIDENCE_DIR:join(dirname(path),"myai2-evidence",repo.replace("/","--"),String(major))}};
const raw=readFileSync(path,"utf8"), existing=JSON.parse(raw.replace(/^\uFEFF/,""));
const next=buildConfig(existing,entry);
if(JSON.stringify(existing)===JSON.stringify(next)){console.log("Already configured: "+path);process.exit(0);}
const backup=path+".myai2-"+Date.now()+".bak";
copyFileSync(path,backup);
writeFileSync(path,JSON.stringify(next,null,2)+"\n","utf8");
const check=JSON.parse(readFileSync(path,"utf8"));
if(JSON.stringify(check)!==JSON.stringify(next)){copyFileSync(backup,path);throw Error("Config readback failed; backup restored");}
console.log(JSON.stringify({configured:path,backup,repo,major,next:"Open AnythingLLM Agent Skills and Refresh. Use the configured local LLM."},null,2));
