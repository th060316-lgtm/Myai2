import { writeFileSync } from "node:fs";
import { resolve } from "node:path";
const args=process.argv.slice(2);
const opt=k=>{const i=args.indexOf(k);return i<0?undefined:args[i+1];};
const model=opt("--model"),ctx=Number(opt("--context")||8192),predict=Number(opt("--output")||2048);
if(!model||!Number.isSafeInteger(ctx)||!Number.isSafeInteger(predict)||ctx<512||predict<1||predict>=ctx)throw Error("Usage: node language-bench.mjs --model INSTALLED_MODEL [--context 8192] [--output 2048] [--report PATH]");
const root="http://127.0.0.1:11434";
async function request(path,body){
 const r=await fetch(root+path,{...(body?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(body)}:{}),signal:AbortSignal.timeout(600000),redirect:"error"});
 if(!r.ok)throw Error("Local Ollama HTTP "+r.status);
 return r.json();
}
const tags=await request("/api/tags");
const chosen=tags.models?.find(x=>x.name===model||x.model===model);
if(!chosen||chosen.remote_host||chosen.remote_model||/cloud/i.test(model))throw Error("Select an installed local model, not a cloud model");
const show=await request("/api/show",{model});
if(show.remote_host||show.remote_model)throw Error("Remote model not supported");
const cases=[
 {id:"vocabulary",prompt:"「相関」「因果」「反証」の意味の違いを、日本語で一例ずつ説明してください。"},
 {id:"dialogue",messages:[{role:"user",content:"小説の設定。Aは友人のBから本を借りた。返す日は来週の月曜。BはAに金を貸していない。"},{role:"assistant",content:"本を来週の月曜に返す設定ですね。"},{role:"user",content:"ではBが返却を求めた理由を考えて。未記載の動機は断定せず複数案を挙げて。"}]},
 {id:"tool-argument",prompt:"データ列は city（文字列）と price（数値）。group_sum は group に文字列列名、value に数値列名を取る。都市別価格合計を求めるJSONだけ返して。",required:{action:"group_sum",group:"city",value:"price"}}
];
const results=[];
for(const c of cases){
 const start=Date.now();
 try{
  const data=await request("/api/chat",{model,stream:false,messages:c.messages||[{role:"user",content:c.prompt}],options:{num_ctx:ctx,num_predict:predict,temperature:0}});
  const answer=data.message?.content||"";
  let exact=null;
  if(c.required){try{const x=JSON.parse(answer.replace(/^\s*```(?:json)?\s*|\s*```\s*$/g,""));exact=Object.entries(c.required).every(([k,v])=>x[k]===v);}catch{exact=false;}}
  results.push({id:c.id,answer,exact,elapsedMs:Date.now()-start,inputTokens:data.prompt_eval_count??null,generatedTokens:data.eval_count??null,doneReason:data.done_reason??null});
 }catch(e){results.push({id:c.id,error:String(e.message),elapsedMs:Date.now()-start});}
}
let running;try{running=await request("/api/ps");}catch(e){running={error:String(e.message)};}
const report={model,modelDigest:chosen.digest??null,requestedContext:ctx,requestedOutput:predict,createdAt:new Date().toISOString(),results,running,notes:"Vocabulary and dialogue quality require comparison/review; exact is only the JSON fixture check. Requested token settings are not proof of actual allocation."};
console.log(JSON.stringify(report,null,2));
if(opt("--report"))writeFileSync(resolve(opt("--report")),JSON.stringify(report,null,2),{encoding:"utf8",flag:"wx"});
