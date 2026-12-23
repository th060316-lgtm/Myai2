import { execFileSync } from "node:child_process";
import { isAbsolute } from "node:path";
import { createInterface } from "node:readline";
import { githubProcessEnv, parseMessage } from "./relay-core.mjs";

const repo=process.env.MYAI2_REPO,major=Number(process.env.MYAI2_RELAY_PR),gh=process.env.MYAI2_GH;
if(!/^[-\w.]+\/[-\w.]+$/.test(repo??"")||!Number.isSafeInteger(major)||major<1||!gh||!isAbsolute(gh))throw Error("Relay configuration incomplete");
const repository="repos/"+repo;
const call=(...args)=>JSON.parse(execFileSync(gh,["api","--method","GET",...args],{
 encoding:"utf8",windowsHide:true,timeout:60000,maxBuffer:16*1024*1024,stdio:["ignore","pipe","pipe"],env:githubProcessEnv()
}));
function inbox(){
 const author=call("user").login;
 if(!author)throw Error("Authenticated GitHub author unavailable");
 const rows=call("--paginate","--slurp",repository+"/issues/"+major+"/comments").flat();
 return {messages:rows.map(comment=>parseMessage(comment,author)).filter(Boolean)};
}
const tool={name:"relay_inbox",description:"Read historical relay records authored by the authenticated GitHub account.",inputSchema:{type:"object",properties:{},additionalProperties:false}};

if(process.argv.length>2)throw Error("Use the Myai2 hotline for active GitHub communication");
for await(const line of createInterface({input:process.stdin,crlfDelay:Infinity})){
 let q;
 try{
  q=JSON.parse(line);
  if(q.id===undefined)continue;
  let result;
  if(q.method==="initialize")result={protocolVersion:["2024-11-05","2025-03-26","2025-06-18","2025-11-25"].includes(q.params?.protocolVersion)?q.params.protocolVersion:"2025-06-18",capabilities:{tools:{}},serverInfo:{name:"myai2-relay-history",version:"1.0.0"}};
  else if(q.method==="ping")result={};
  else if(q.method==="tools/list")result={tools:[tool]};
  else if(q.method==="tools/call"&&q.params?.name===tool.name)result={content:[{type:"text",text:JSON.stringify(inbox())}]};
  else throw Error("Relay history only. Active GitHub communication uses the Myai2 hotline.");
  console.log(JSON.stringify({jsonrpc:"2.0",id:q.id,result}));
 }catch(e){console.log(JSON.stringify({jsonrpc:"2.0",id:q?.id??null,result:{isError:true,content:[{type:"text",text:String(e.message).slice(0,2000)}]}}));}
}
