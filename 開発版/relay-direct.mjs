import { spawnSync } from "node:child_process";

function decodeRelay(stdout){
 const lines=stdout.split(/\r?\n/).filter(x=>x.trim()).map(x=>JSON.parse(x));
 const res=lines.filter(x=>x.id===2);
 if(res.length!==1||res[0].error||res[0].result?.isError)throw Error("Relay RPC: "+(res[0]?.result?.content?.[0]?.text??JSON.stringify(res[0]?.error??"missing response")));
 if(typeof res[0].result?.content?.[0]?.text!=="string")throw Error("Relay response lacks text");
 return JSON.parse(res[0].result.content[0].text);
}

const utf8 = new TextDecoder("utf-8",{fatal:true});
const sample={messages:[{text:'日本語「引用」\n"引用符"\\甲😀乙'}]};
if(process.argv.includes("--self-test")){
 const wire=JSON.stringify({jsonrpc:"2.0",id:1,result:{}})+"\n"+JSON.stringify({jsonrpc:"2.0",id:2,result:{content:[{type:"text",text:JSON.stringify(sample)}]}})+"\n";
 const child=spawnSync(process.execPath,["-e","process.stdin.pipe(process.stdout)"],{input:Buffer.from(wire,"utf8"),timeout:10000,windowsHide:true});
 if(child.error||child.status!==0||JSON.stringify(decodeRelay(utf8.decode(child.stdout)))!==JSON.stringify(sample))throw Error("UTF-8 roundtrip failed");
 let caught=false;try{decodeRelay('{"id":2,"result":{"isError":true,"content":[{"text":"failure"}]}}')}catch{caught=true;}if(!caught)throw Error("RPC error fixture failed");
 console.log("UTF8 NODE ROUND TRIP PASS; RPC error handling PASS");process.exit(0);
}
console.error("Legacy Copilot relay is retired; use the Myai2 hotline for active GitHub communication.");
process.exitCode=1;
