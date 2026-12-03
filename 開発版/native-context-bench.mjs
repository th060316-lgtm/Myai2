const [model,...contexts]=process.argv.slice(2);if(!model||!contexts.length)throw Error("Usage: node native-context-bench.mjs LOCAL_MODEL CONTEXT [CONTEXT...]");
const api=async(p,body)=>{const response=await fetch("http://127.0.0.1:11434/api/"+p,{method:body?"POST":"GET",redirect:"error",headers:{"Content-Type":"application/json"},body:body?JSON.stringify(body):undefined,signal:AbortSignal.timeout(600000)});if(!response.ok)throw Error(p+" HTTP "+response.status);return response.json();};
const tags=await api("tags");const entry=tags.models?.find(x=>x.name===model||x.model===model);if(!entry||/cloud/i.test(model)||entry.remote_model||entry.remote_host||!Number.isFinite(entry.size)||entry.size<=0)throw Error("Installed local model required");
const show=await api("show",{model});const limits=Object.fromEntries(Object.entries(show.model_info??{}).filter(([k])=>k.includes("context_length")));
const rows=[];
for(const v of contexts){const n=Number(v);if(!Number.isSafeInteger(n)||n<512||n>2097152)throw Error("Invalid context request");
const filler="日本語の合成資料です。";const count=Math.max(1,Math.floor(n/12));const prompt="先頭の識別子はA731。\n"+filler.repeat(count)+"\n中間の識別子はB492。\n"+filler.repeat(count)+"\n末尾の識別子はC815。\n3つの識別子を順番に答えてください。";
try{const t=Date.now();const g=await api("generate",{model,prompt,stream:false,options:{num_ctx:n,num_predict:128,temperature:0},keep_alive:0});const out=g.response??"";rows.push({requestedContext:n,promptCharacters:Array.from(prompt).length,promptEvalTokens:g.prompt_eval_count??null,generatedTokens:g.eval_count??null,canaries:["A731","B492","C815"].map(x=>out.includes(x)),response:out,done:g.done,ms:Date.now()-t,exactInputTokenCount:null,fullInputCoverage:"NOT_PROVEN"});}catch(e){rows.push({requestedContext:n,error:String(e.message)});}
}
console.log(JSON.stringify({model,digest:entry.digest,modelContextMetadata:limits,rows,scope:"Synthetic native context benchmark; prompt_eval_count is not independent input tokenization"},null,2));
