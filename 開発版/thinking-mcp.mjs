import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { collect,publicContext,assess,makeDispatcher } from "./thinking-core.mjs";
import { execute } from "./core.mjs";
const repo=process.env.MYAI2_REPO, major=Number(process.env.MYAI2_MAJOR);
const ghPath=process.env.MYAI2_GH||"gh";
const storage=process.env.MYAI2_EVIDENCE_DIR;
if(!repo||!/^[-\w.]+\/[-\w.]+$/.test(repo)||!Number.isSafeInteger(major)||major<1||!storage)throw Error("Set MYAI2_REPO, MYAI2_MAJOR, MYAI2_EVIDENCE_DIR via the installer");
mkdirSync(storage,{recursive:true});
const hash=s=>createHash("sha256").update(s).digest("hex");
function gh(...args){return execFileSync(ghPath,args,{encoding:"utf8",timeout:60000,maxBuffer:8*1024*1024,windowsHide:true,stdio:["ignore","pipe","pipe"]});}
const api=(path,...args)=>JSON.parse(gh("api","repos/"+repo+"/"+path,...args));
const list=path=>JSON.parse(gh("api","--paginate","--slurp","repos/"+repo+"/"+path)).flat();
const current=()=>collect(api,list,major);
const file=id=>{if(!/^[a-f0-9-]{36}$/.test(String(id)))throw Error("Invalid evidence ID");return join(storage,id+".json");};
const load=id=>JSON.parse(readFileSync(file(id),"utf8"));
const owns=e=>e.repo===repo&&e.ids?.major===major;
const save=e=>writeFileSync(file(e.evidenceId),JSON.stringify(e,null,2),{encoding:"utf8",flag:"wx"});
const handlers={
 myai2_context:()=>publicContext(current(),hash),
 myai2_execute:({snapshot,candidates})=>{
   const s=current(), context=publicContext(s,hash);
   if(snapshot!==context.snapshot)throw Error("Goal snapshot changed; refresh context and replan");
   const outcome=assess(s,candidates,execute);
   const unchanged=publicContext(current(),hash).snapshot===snapshot;
   const evidence={evidenceId:randomUUID(),repo,ids:s.ids,head:s.head,snapshot,createdAt:new Date().toISOString(),outcome,unchanged,status:unchanged?outcome.status:"NOT_ACCEPTED_SOURCE_CHANGED",expected:s.task.expected};
   save(evidence);
   return evidence;
 },
 myai2_record:({evidenceId})=>{
   const e=load(evidenceId);
   if(!owns(e))throw Error("Evidence belongs to a different target");
   if(publicContext(current(),hash).snapshot!==e.snapshot)throw Error("Snapshot changed; do not record stale evidence as current");
   const marker="Myai2 evidence ID: "+evidenceId;
   const existing=list("issues/"+major+"/comments").find(c=>String(c.body).split("\n").includes(marker));
   if(existing)return {alreadyRecorded:true,url:existing.html_url,id:existing.id};
   const body="## Execution evidence (not a new Medium)\n"+marker+"\nParent-Major: #"+major+"\nMedium comment: "+e.ids.medium+"\n\n"+JSON.stringify(e,null,2);
   const posted=api("issues/"+major+"/comments","-f","body="+body);
   return {recorded:true,url:posted.html_url,id:posted.id,status:e.status};
 },
 myai2_history:()=>readdirSync(storage).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n)).map(n=>{try{return load(n.slice(0,-5));}catch{return null;}}).filter(e=>e&&owns(e)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,5)
};
const tools=[
  {
    "name": "myai2_context",
    "description": "Read the current Project, Long-term, Major and active Medium from the configured GitHub repository. Return verified hierarchy state, task input and snapshot ID. Call this before planning.",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    }
  },
  {
    "name": "myai2_execute",
    "description": "Execute one or several alternative Small plans for the active task, compare actual results with the independent expected result, and save local execution evidence. Does not change upper goals.",
    "inputSchema": {
      "type": "object",
      "required": [
        "snapshot",
        "candidates"
      ],
      "properties": {
        "snapshot": {
          "type": "string"
        },
        "candidates": {
          "type": "array",
          "minItems": 1,
          "maxItems": 12,
          "items": {
            "type": "object",
            "required": [
              "action",
              "group",
              "reason",
              "goalContribution"
            ],
            "properties": {
              "action": {
                "type": "string",
                "enum": [
                  "group_sum",
                  "group_count"
                ]
              },
              "group": {
                "type": "string"
              },
              "value": {
                "type": "string"
              },
              "reason": {
                "type": "string"
              },
              "goalContribution": {
                "type": "string"
              }
            },
            "additionalProperties": false
          }
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "myai2_record",
    "description": "Record host-generated execution evidence for this Major in its GitHub PR comments. Supply the evidence ID from myai2_execute; the tool rechecks the original goal snapshot and never accepts a model-authored PASS.",
    "inputSchema": {
      "type": "object",
      "required": [
        "evidenceId"
      ],
      "properties": {
        "evidenceId": {
          "type": "string"
        }
      },
      "additionalProperties": false
    }
  },
  {
    "name": "myai2_history",
    "description": "Read recent locally generated execution evidence for this repository and Major to support correction and route selection.",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    }
  }
];
const dispatch=makeDispatcher(tools,handlers);
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of lines){
 try {const req=JSON.parse(line);const response=await dispatch(req);if(response)process.stdout.write(JSON.stringify(response)+"\n");}
 catch {process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Parse or processing error"}})+"\n");}
}
