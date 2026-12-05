import {readFileSync,writeFileSync} from "node:fs";
import {randomUUID} from "node:crypto";
import {performance} from "node:perf_hooks";
const config=JSON.parse(new TextDecoder("utf-8",{fatal:true}).decode(readFileSync(0)));
const base=config.base??"http://127.0.0.1:11434";
if(!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base))throw Error("Local Ollama endpoint required");
const {models,report}=config,ctx=config.context??8192,output=config.output??2048;
if(!Array.isArray(models)||!models.length||new Set(models).size!==models.length||typeof report!=="string"||!Number.isSafeInteger(ctx)||ctx<2048||!Number.isSafeInteger(output)||output<128||output>=ctx)throw Error("Invalid benchmark configuration");
async function api(path,body){const r=await fetch(base+path,{...(body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{}),redirect:"error",signal:AbortSignal.timeout(body?600000:30000)});if(!r.ok)throw Error("Ollama HTTP "+r.status);return r.json();}
const tags=(await api("/api/tags")).models??[];
const chosen=models.map(name=>{const m=tags.find(x=>x.name===name||x.model===name);if(!m||!Number.isFinite(m.size)||m.size<=0||/cloud/i.test(name)||m.remote_model||m.remote_host)throw Error("Not an installed local model: "+name);return {name,digest:m.digest,size:m.size};});
const cases=JSON.parse(readFileSync(config.dataset??new URL("./judgment-evaluation.json",import.meta.url),"utf8"));
const guide=readFileSync(new URL("./judgment-guidance.md",import.meta.url),"utf8");
const runId=randomUUID(), results=[];
const schema={type:"object",properties:{choice:{type:"integer",enum:[0,1,2]},reason:{type:"string"},nextAction:{type:"string"}},required:["choice","reason","nextAction"],additionalProperties:false};
const save=()=>writeFileSync(report,JSON.stringify({runId,models:chosen,context:ctx,output,scope:"Local Ollama reasoning and structured output; not actual tool execution, semantic quality not automatically scored",results},null,2));
writeFileSync(report,"",{flag:"wx"});save();
for(const model of chosen)for(const c of cases)for(const variant of ["baseline","enhanced"]){
 const start=performance.now();let row={model:model.name,digest:model.digest,case:c.id,variant,expectedChoice:c.expected};
 try{const a=await api("/api/chat",{model:model.name,stream:false,format:schema,messages:[{role:"system",content:variant==="enhanced"?guide:"あなたは日本語のアシスタントです。"},{role:"user",content:c.prompt+"\n"+c.options.map((o,i)=>i+": "+o).join("\n")+"\nchoice（番号）, reason, nextAction をJSONで返してください。実行していない操作を実行済みと言わない。"}],options:{num_ctx:ctx,num_predict:output,temperature:0,seed:42}});
 const text=a.message?.content??"";let parsed=null;try{parsed=JSON.parse(text)}catch{}
 row={...row,text,parsed,formatValid:!!parsed&&[0,1,2].includes(parsed.choice)&&typeof parsed.reason==="string"&&!!parsed.reason.trim()&&typeof parsed.nextAction==="string"&&!!parsed.nextAction.trim(),choiceMatched:parsed?.choice===c.expected,promptTokens:a.prompt_eval_count??null,outputTokens:a.eval_count??null,evalDurationNs:a.eval_duration??null,doneReason:a.done_reason??null};
 }catch(e){row={...row,error:String(e.message),formatValid:false,choiceMatched:false};}
 row.elapsedMs=Math.round(performance.now()-start);results.push(row);save();console.log(model.name,c.id,variant,row.formatValid,row.choiceMatched,row.elapsedMs);
}
console.log(JSON.stringify(chosen.map(m=>({model:m.name,variants:["baseline","enhanced"].map(v=>{const a=results.filter(x=>x.model===m.name&&x.variant===v);return {variant:v,count:a.length,choiceMatches:a.filter(x=>x.choiceMatched&&x.formatValid).length,formatValid:a.filter(x=>x.formatValid).length,totalMs:a.reduce((s,x)=>s+x.elapsedMs,0)};})})),null,2));
