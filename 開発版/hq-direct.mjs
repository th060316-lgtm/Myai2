import { createHash } from "node:crypto";
import assert from "node:assert/strict";

const PREFIX="## Myai2 HQ direct message (not a new Medium)\n";
function parse(c,owner){
 if(c.user?.login!==owner||typeof c.body!=="string"||!c.body.startsWith(PREFIX))return null;
 try{
 const m=JSON.parse(c.body.slice(PREFIX.length));
 if(!["request","reply"].includes(m.kind)||!/^[-a-zA-Z0-9]{8,80}$/.test(m.key)||typeof m.text!=="string"||!m.text.trim()||m.text.length>16000||!Number.isSafeInteger(c.id)||c.id<1)return null;
 if(m.kind==="request"&&(m.from!=="chatgpt"||m.to!=="copilot"||m.replyTo!==null||!["production","management","sales","joint"].includes(m.hq)))return null;
 if(m.kind==="reply"&&(m.from!=="copilot"||m.to!=="chatgpt"||!Number.isSafeInteger(m.replyTo)||m.replyTo<1||!/^([a-f0-9]{64})$/.test(m.requestHash)))return null;
 return {...m,id:c.id};
 }catch{return null;}
}
function digest(q){return createHash("sha256").update(JSON.stringify([q.id,q.key,q.hq,q.text]),"utf8").digest("hex");}
function next(messages){
 const reqs=messages.filter(x=>x.kind==="request");
 const keys=new Set();
 let first=null;
 for(const q of reqs){
 if(keys.has(q.key))throw Error("Duplicate request key "+q.key);keys.add(q.key);
 const replies=messages.filter(x=>x.kind==="reply"&&x.replyTo===q.id);
 if(replies.length>1||replies.some(x=>x.key!==q.key||x.requestHash!==digest(q)))throw Error("Reply mismatch or duplicate: "+q.id);
 if(!replies.length&&first===null)first=q;
 }return first;
}
function replyFor(q,text,ms){
 if(typeof text!=="string"||!text.trim()||text.length>16000||!text.includes(q.key))throw Error("Copilot reply missing key or invalid length");
 return {kind:"reply",from:"copilot",to:"chatgpt",key:q.key,replyTo:q.id,requestHash:digest(q),elapsedMs:ms,text};
}
function selfTest(){
 const owner="test",q={kind:"request",from:"chatgpt",to:"copilot",key:"test-key-01",hq:"joint",replyTo:null,text:'日本語「引用」\\\n😀'};
 const c={id:1,user:{login:owner},body:PREFIX+JSON.stringify(q)};
 const a=parse(c,owner);
 assert.equal(a.text,q.text);
 assert.equal(parse(c,"other"),null);
 assert.equal(parse({...c,body:"## Myai2 relay message"},owner),null);
 assert.equal(next([a]),a);
 const b=replyFor(a,"test-key-01 日本語",1);
 assert.equal(next([a,{...b,id:2}]),null);
 assert.throws(()=>next([a,{...b,id:2,requestHash:"0".repeat(64)}]));
 assert.throws(()=>next([a,{...b,id:2},{...b,id:3}]));
 assert.throws(()=>next([a,{...a,id:3}]));
 assert.throws(()=>replyFor(a,"wrong",1));
 console.log("9 HQ DIRECT CONTRACT CHECKS PASS");
}
if(process.argv.includes("--self-test")){selfTest();process.exit(0);}
console.error("Legacy Copilot consultation is retired; use the Myai2 hotline for active GitHub communication.");
process.exitCode=1;
