import { reviewPremises, compareRoutes } from "./decision-core.mjs";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { collect,publicContext,assess,makeDispatcher } from "./thinking-core.mjs";
import { execute } from "./core.mjs";
import { lookupTerms, sourcePage } from "./language-core.mjs";
import { discover, choose } from "./goal-catalog.mjs";
const repo=process.env.MYAI2_REPO;
const ghPath=process.env.MYAI2_GH||"gh";
const storage=process.env.MYAI2_EVIDENCE_DIR;
if(!repo||!/^[-\w.]+\/[-\w.]+$/.test(repo)||!storage)throw Error("Set MYAI2_REPO and MYAI2_EVIDENCE_DIR via the installer");
mkdirSync(storage,{recursive:true});
const hash=s=>createHash("sha256").update(s).digest("hex");
function gh(...args){return execFileSync(ghPath,args,{encoding:"utf8",timeout:60000,maxBuffer:8*1024*1024,windowsHide:true,stdio:["ignore","pipe","pipe"]});}
const api=(path,...args)=>JSON.parse(gh("api","repos/"+repo+"/"+path,...args));
const list=path=>JSON.parse(gh("api","--paginate","--slurp","repos/"+repo+"/"+path)).flat();
const selections=new Map();
function current(snapshot){
 const id=selections.get(snapshot);if(!id)throw Error("Unknown snapshot; refresh context");
 const s=collect(api,list,id.major,id.medium);if(!s.linked)throw Error("Native parent unverified");return s;
}
function selectContext(major,medium){
 const catalog=discover(api,list),id=choose(catalog,major,medium);
 if(id.status)return {...id,catalog};
 const s=collect(api,list,id.major,id.medium);
 if(!s.linked)throw Error("Native parent unverified");
 const c=publicContext(s,hash);selections.set(c.snapshot,id);
 if(selections.size>128)selections.delete(selections.keys().next().value);
 return c;
}
const file=id=>{if(!/^[a-f0-9-]{36}$/.test(String(id)))throw Error("Invalid evidence ID");return join(storage,id+".json");};
const load=id=>JSON.parse(readFileSync(file(id),"utf8"));
const owns=e=>e.repo===repo&&Number.isSafeInteger(e.ids?.major)&&Number.isSafeInteger(e.ids?.medium);
const save=e=>writeFileSync(file(e.evidenceId),JSON.stringify(e,null,2),{encoding:"utf8",flag:"wx"});
const handlers={
 myai2_context:({detail="full",major,medium}={})=>{
   if(detail==="catalog")return discover(api,list);
   const c=selectContext(major,medium);if(!c.snapshot)return c;
   if(detail==="full")return c;
   if(detail!=="compact")throw Error("detail must be full or compact");
   const {project,longTerm,major,medium,...rest}=c;
   return {...rest,sourceStatus:"Partial context only. Before judging goals or authority read the required original sections with myai2_source; do not treat the manifest as the source.",sources:Object.entries({project,longTerm,major,medium}).map(([name,body])=>({name,characters:Array.from(body).length,headings:body.split("\n").filter(x=>/^#{1,4} /.test(x))}))};
 },
 myai2_source:({source,snapshot,offset=0,characters=3000})=>{
   const c=publicContext(current(snapshot),hash);
   if(c.snapshot!==snapshot)throw Error("Goal snapshot changed; refresh context");
   if(!["project","longTerm","major","medium"].includes(source))throw Error("Unknown source");
   return {source,snapshot,...sourcePage(c[source],offset,characters)};
 },
 myai2_language:({query,limit=6})=>lookupTerms(query,limit),
 myai2_execute:({snapshot,candidates})=>{
   const s=current(snapshot), context=publicContext(s,hash);
   if(snapshot!==context.snapshot)throw Error("Goal snapshot changed; refresh context and replan");
   const outcome=assess(s,candidates,execute);
   const unchanged=publicContext(current(snapshot),hash).snapshot===snapshot;
   const evidence={evidenceId:randomUUID(),repo,ids:s.ids,head:s.head,snapshot,createdAt:new Date().toISOString(),outcome,unchanged,status:unchanged?outcome.status:"NOT_ACCEPTED_SOURCE_CHANGED",expected:s.task.expected};
   save(evidence);
   const {expected,...modelVisible}=evidence;
   return modelVisible;
 },
 myai2_record:({evidenceId})=>{
   const e=load(evidenceId);
   if(!owns(e))throw Error("Evidence belongs to a different target");
   const major=e.ids.major;
   const s=collect(api,list,major,e.ids.medium);
   if(!s.linked||publicContext(s,hash).snapshot!==e.snapshot)throw Error("Snapshot changed; do not record stale evidence as current");
   const marker="Myai2 evidence ID: "+evidenceId;
   const existing=list("issues/"+major+"/comments").find(c=>String(c.body).split("\n").includes(marker));
   if(existing)return {alreadyRecorded:true,url:existing.html_url,id:existing.id};
   const body="## Execution evidence (not a new Medium)\n"+marker+"\nParent-Major: #"+major+"\nMedium comment: "+e.ids.medium+"\n\n"+JSON.stringify(e,null,2);
   const posted=api("issues/"+major+"/comments","-f","body="+body);
   return {recorded:true,url:posted.html_url,id:posted.id,status:e.status};
 },
 myai2_history:()=>readdirSync(storage).filter(n=>/^[a-f0-9-]{36}\.json$/.test(n)).map(n=>{try{return load(n.slice(0,-5));}catch{return null;}}).filter(e=>e&&owns(e)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,5).map(({expected,...modelVisible})=>modelVisible)
};
const tools=[
  {
    "name": "myai2_context",
    "description": "Read current goals, task input, actual column names and snapshot. full returns original goal documents; compact returns manifest, read originals with myai2_source before deciding.",
    "inputSchema": {
      "type": "object",
      "properties": {"detail":{"type":"string","enum":["full","compact","catalog"],"description":"Catalog lists current and historical goals; full is default."},"major":{"type":"integer","minimum":1},"medium":{"type":"integer","minimum":1}},
      "additionalProperties": false
    }
  },
  {
    "name": "myai2_execute",
    "description": "Execute Small plans and check results. group is a text COLUMN NAME; value is a numeric COLUMN NAME for group_sum, never an expression or computed answer. Read task.columns from context. For record_reconcile use task.referenceRows and task.reconcile, keyField and compareFields; no group/value required. If a candidate is invalid, revise from diagnostic.allowed.",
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
              "reason",
              "goalContribution"
            ],
            "properties": {
              "action": {
                "type": "string",
                "enum": [
                  "group_sum",
                  "group_count",
                  "record_reconcile"
                ]
              },
              "keyField":{"type":"string"},
              "compareFields":{"type":"array","minItems":1,"uniqueItems":true,"items":{"type":"string"}},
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
    "description": "Read recent locally generated execution evidence for this repository to support correction and route selection.",
    "inputSchema": {
      "type": "object",
      "properties": {},
      "additionalProperties": false
    }
  }
];
tools.push(
 {name:"myai2_language",description:"Japanese term definitions, readings and example usage for conversation and analysis. No matches means unknown to this glossary, not nonexistent.",inputSchema:{type:"object",required:["query"],properties:{query:{type:"string"},limit:{type:"integer",minimum:1,maximum:20}},additionalProperties:false}},
 {name:"myai2_source",description:"Read exact pages of original goal documents from the current snapshot; Medium task expected result remains withheld by verifier as before. Follow nextOffset until required source is read.",inputSchema:{type:"object",required:["source","snapshot"],properties:{source:{type:"string",enum:["project","longTerm","major","medium"]},snapshot:{type:"string"},offset:{type:"integer",minimum:0},characters:{type:"integer",minimum:1,maximum:16000}},additionalProperties:false}}
);
handlers.myai2_decision=({snapshot,options,premises=[],rejectedIds=[],reason})=>{
 const s=current(snapshot);if(publicContext(s,hash).snapshot!==snapshot)throw Error("Source changed; refresh context");
 if(typeof reason!=="string"||!reason.trim())throw Error("Decision purpose required");
 const analysis={routes:compareRoutes(options),premises:reviewPremises(premises,rejectedIds)};
 const e={decisionId:randomUUID(),repo,ids:s.ids,head:s.head,snapshot,createdAt:new Date().toISOString(),reason,claims:{options,premises,rejectedIds},analysis,kind:"ADVISORY_MODEL_CLAIMS_NOT_VERIFIED"};
 writeFileSync(join(storage,"decision-"+e.decisionId+".json"),JSON.stringify(e,null,2),{encoding:"utf8",flag:"wx"});return e;
};
handlers.myai2_decision_history=()=>readdirSync(storage).filter(n=>/^decision-[a-f0-9-]{36}\.json$/.test(n)).map(n=>{try{return JSON.parse(readFileSync(join(storage,n),"utf8"))}catch{return null}}).filter(e=>e&&owns(e)).sort((a,b)=>b.createdAt.localeCompare(a.createdAt)).slice(0,10);
tools.push({name:"myai2_decision",description:"Compare actual route candidates and identify dependencies affected by rejected premises, with supplied evidence references and uncertainty. Advisory only; does not grant authority or independently verify claims. Use reversible choices without unnecessary waiting.",inputSchema:{type:"object",required:["snapshot","options","reason"],properties:{snapshot:{type:"string"},reason:{type:"string"},options:{type:"array",minItems:1,items:{type:"object",required:["id","kind","reason","reversible","status","metrics"],properties:{id:{type:"string"},kind:{enum:["continue","modify","alternative","delegate","hold"]},reason:{type:"string"},reversible:{type:"boolean"},status:{enum:["candidate","blocked","unknown"]},constraintRef:{type:"string"},metrics:{type:"object",description:"Optional contribution,quality,evidence,success,time,cost,rework,intervention; null unknown, otherwise {low,high,basis: measured|fixture|estimate|assumption,ref}. Use same units across routes."}}}},premises:{type:"array",items:{type:"object",required:["id","statement","status","dependsOn"],properties:{id:{type:"string"},statement:{type:"string"},status:{enum:["verified","unverified","rejected"]},dependsOn:{type:"array",items:{type:"string"}},evidenceRef:{type:"string"}}}},rejectedIds:{type:"array",items:{type:"string"}}},additionalProperties:false}},{name:"myai2_decision_history",description:"Read last ten local advisory decision records scoped to this repository; model claims remain claims.",inputSchema:{type:"object",properties:{},additionalProperties:false}});
const dispatch=makeDispatcher(tools,handlers);
const lines=createInterface({input:process.stdin,crlfDelay:Infinity});
for await(const line of lines){
 try {const req=JSON.parse(line);const response=await dispatch(req);if(response)process.stdout.write(JSON.stringify(response)+"\n");}
 catch {process.stdout.write(JSON.stringify({jsonrpc:"2.0",id:null,error:{code:-32700,message:"Parse or processing error"}})+"\n");}
}
