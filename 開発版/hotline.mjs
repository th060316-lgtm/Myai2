import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync, readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import {runQueue} from './hotline-queue.mjs';
import {githubProcessEnv} from './relay-core.mjs';

const PREFIX='## Myai2 hotline message (not a new Medium)\n';
const actors=['chatgpt','anythingllm'];
const goodText=t=>typeof t==='string'&&t.trim()&&t.length<=16000;
function valid(m){
 return m&&actors.includes(m.from)&&actors.includes(m.to)&&m.from!==m.to&&typeof m.key==='string'&&/^[a-zA-Z0-9-]{8,80}$/.test(m.key)&&goodText(m.text)&&(
  (m.kind==='request'&&m.replyTo===null&&(m.from==='chatgpt'||goodText(m.userText)))||
  (m.kind==='result'&&Number.isSafeInteger(m.replyTo)&&m.replyTo>0&&/^[a-f0-9]{64}$/.test(m.requestHash)&&['candidate','failed'].includes(m.status)));
}
function hash(q){return createHash('sha256').update(JSON.stringify([q.id,q.key,q.from,q.to,q.text,q.userText??null]),'utf8').digest('hex');}
function parse(c,owner){
 if(c.user?.login!==owner||typeof c.body!=='string'||!c.body.startsWith(PREFIX))return null;
 const m=JSON.parse(c.body.slice(PREFIX.length));
 if(!valid(m)||!Number.isSafeInteger(c.id)||c.id<1)throw Error('Invalid hotline record '+c.id);
 return {...m,id:c.id};
}
function audit(all){
 const reqs=all.filter(x=>x.kind==='request'),keys=new Set(),results=new Map();
 for(const q of reqs){if(keys.has(q.key))throw Error('Duplicate request key '+q.key);keys.add(q.key);}
 for(const x of all.filter(x=>x.kind==='result')){
  const q=reqs.find(y=>y.id===x.replyTo);
  if(!q||q.key!==x.key||q.from!==x.to||q.to!==x.from||x.requestHash!==hash(q)||results.has(q.id))throw Error('Conflicting result '+x.id);
  results.set(q.id,x);
 }
 return {reqs,results};
}
function result(q,text,status='candidate'){const m={kind:'result',from:q.to,to:q.from,key:q.key,replyTo:q.id,requestHash:hash(q),status,text};if(!valid(m))throw Error('Invalid result');return m;}
function selfTest(){
 const q={kind:'request',from:'chatgpt',to:'anythingllm',key:'test-1234',replyTo:null,text:'日本語「引用」\n\\😀'};
 const a=parse({user:{login:'u'},body:PREFIX+JSON.stringify(q),id:1},'u');
 assert.equal(a.text,q.text);assert.equal(parse({user:{login:'v'},body:PREFIX+JSON.stringify(q),id:1},'u'),null);
 const b={...result(a,'回答'),id:2};assert.equal(audit([a,b]).results.get(1),b);
 assert.throws(()=>audit([a,b,{...b,id:3}]));assert.throws(()=>audit([a,{...a,id:4}]));assert.throws(()=>audit([a,{...b,requestHash:'0'.repeat(64)}]));
 assert.throws(()=>audit([a,{...b,from:'chatgpt',to:'anythingllm'}]));assert.throws(()=>audit([b]));
 assert.equal(audit([a,{...a,id:4,key:'test-5678'},b]).reqs.length,2);
 const r={...q,from:'anythingllm',to:'chatgpt',userText:'元の依頼'};assert.ok(valid(r));assert.ok(!valid({...r,userText:null}));assert.notEqual(hash({...r,id:1}),hash({...a}));
 console.log('12 HOTLINE CONTRACT CHECKS PASS');
}
if(process.argv.includes('--self-test')){selfTest();process.exit(0);}
try{
 const cfg=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(readFileSync(0)));
 const {repo,pr,gh,storage,base,apiKey,workspaceName,mode,text}=cfg;
 if(!/^[-\w.]+\/[-\w.]+$/.test(repo)||!Number.isSafeInteger(pr)||pr<1||!existsSync(gh)||typeof storage!=='string'||!['receive','receive-batch','send','read','publish'].includes(mode))throw Error('Invalid hotline configuration');
 mkdirSync(storage,{recursive:true});
 const call=(args,input)=>JSON.parse(execFileSync(gh,['api',...args],{
  encoding:'utf8',timeout:60000,maxBuffer:32*1024*1024,windowsHide:true,
  stdio:[input===undefined?'ignore':'pipe','pipe','pipe'],input,env:githubProcessEnv()
 }));
 const api=(...args)=>call(args);
 const owner=api('user').login,path='repos/'+repo;
 const repository=api(path);
 if(typeof repository.private!=='boolean')throw Error('Repository visibility could not be verified');
 if(api(path+'/pulls/'+pr).state!=='open')throw Error('PR is not open');
 const inbox=()=>api('--paginate','--slurp',path+'/issues/'+pr+'/comments').flat().map(c=>parse(c,owner)).filter(Boolean).sort((a,b)=>a.id-b.id);
 const get=()=>audit(inbox());
 function post(m,publicationApproved=false){
  if(!valid(m))throw Error('Invalid message');
  const all=inbox();audit(all);
  if(m.kind==='result'){
   const q=all.find(x=>x.id===m.replyTo&&x.kind==='request');
   if(!q||hash(q)!==m.requestHash||q.key!==m.key||q.to!==m.from||q.from!==m.to)throw Error('Request changed or missing');
  }
  const matches=all.filter(x=>x.kind===m.kind&&(m.kind==='request'?x.key===m.key:x.replyTo===m.replyTo));
  const same=x=>Object.keys(m).every(k=>x[k]===m[k]);
  if(matches.length>1||matches.some(x=>!same(x)))throw Error('Conflicting prior message');
  if(matches.length)return matches[0];
  if(!repository.private&&!publicationApproved)throw Error('PUBLICATION_REVIEW_REQUIRED: candidate saved locally; review its exact contents before posting');
  const raw=call([path+'/issues/'+pr+'/comments','--method','POST','--input','-'],JSON.stringify({body:PREFIX+JSON.stringify(m)}));
  const after=inbox();audit(after);const x=after.find(x=>x.id===raw.id&&same(x));if(!x)throw Error('GitHub readback failed');return x;
 }
 const url=x=>'https://github.com/'+repo+'/pull/'+pr+'#issuecomment-'+x.id;
 if(mode==='read'){
  const a=get(),sent=a.reqs.filter(q=>q.from==='anythingllm');
  for(const q of sent){const r=a.results.get(q.id);console.log(q.id,r?r.status:'PENDING',r?url(r):url(q));if(r)console.log(r.text);}
  process.exit(0);
 }
 if(mode==='publish'){
  if(!/^(?:outgoing|result-[1-9]\d*)\.json$/.test(cfg.file??''))throw Error('Invalid saved publication file');
  const file=readFileSync(join(storage,cfg.file));
  const approved=cfg.approvedPublication;
  if(approved?.repo!==repo||approved?.pr!==pr||approved.sha256!==createHash('sha256').update(file).digest('hex'))throw Error('Reviewed content or destination changed');
  const record=post(JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(file)),true);
  console.log('HOTLINE PUBLICATION RECORDED',url(record));
  process.exit(0);
 }
 if(!/^http:\/\/127\.0\.0\.1:\d{1,5}$/.test(base)||!goodText(apiKey))throw Error('Local API configuration required');
 async function local(endpoint,body){const res=await fetch(base+endpoint,{headers:{Authorization:'Bearer '+apiKey,...(body?{'Content-Type':'application/json; charset=utf-8'}:{})},...(body?{method:'POST',body:JSON.stringify(body)}:{}),redirect:'error',signal:AbortSignal.timeout(body?600000:30000)});if(!res.ok)throw Error('Local API HTTP '+res.status);return res.json();}
 const ws=(await local('/api/v1/workspaces')).workspaces??[];
 const matching=ws.filter(w=>w.name===workspaceName&&w.slug);
 const w=matching.length===1?matching[0]:!workspaceName&&ws.length===1&&ws[0].slug?ws[0]:null;
 if(!w)throw Error('Select an existing workspace: '+ws.map(x=>x.name).join(', '));
 async function chat(message,key){const a=await local('/api/v1/workspace/'+encodeURIComponent(w.slug)+'/chat',{message,mode:'chat',sessionId:'myai2-hotline-'+key});if(a.error||!goodText(a.textResponse)||/<tool_call>/i.test(a.textResponse))throw Error('Invalid local model response');return a.textResponse;}
 const lock=join(storage,'active.lock');writeFileSync(lock,String(process.pid),{flag:'wx'});
 try{
  if(mode==='receive'||mode==='receive-batch'){
   const maxCases=mode==='receive'?1:cfg.maxCases;
   if(mode==='receive-batch'&&cfg.localProviderVerified!==true)throw Error('Confirm this workspace uses a local model before opt-in batch');
   const pending=()=>{const a=get();return a.reqs.filter(q=>q.to==='anythingllm'&&!a.results.has(q.id)&&(!cfg.requestId||q.id===cfg.requestId));};
   const deadline=Date.now()+Math.max(0,Math.min(600,Number(cfg.waitSeconds)||0))*1000;
   while(!pending().length&&Date.now()<deadline)await new Promise(r=>setTimeout(r,3000));
   const pathFor=(q,kind)=>join(storage,kind+'-'+q.id+'.json');
   const matches=(q,m)=>valid(m)&&m.kind==='result'&&m.replyTo===q.id&&m.key===q.key&&m.from===q.to&&m.to===q.from&&m.requestHash===hash(q);
   const report=await runQueue({pending,maxCases,admissionMs:cfg.admissionMs??1200000,matches,
    load:q=>{const f=pathFor(q,'started'),g=pathFor(q,'result');if(existsSync(f)&&JSON.parse(readFileSync(f,'utf8')).hash!==hash(q))throw Error('Journal request mismatch');return {started:existsSync(f),result:existsSync(g)?JSON.parse(readFileSync(g,'utf8')):null};},
    claim:q=>writeFileSync(pathFor(q,'started'),JSON.stringify({hash:hash(q),at:new Date().toISOString()}),{flag:'wx'}),
    invoke:async q=>result(q,await chat('今回の依頼原文に基づき、許可された分析・設計・文章作成を実行し、具体的成果と未確認事項を日本語で返してください。単なる受領・復唱で終了せず、未実行を成功扱いしない。追加の外部操作・課金・コード実行・次案件開始は行わない。\n'+JSON.stringify({key:q.key,text:q.text}),q.key)),
    save:(q,m)=>writeFileSync(pathFor(q,'result'),JSON.stringify(m),{flag:'wx'}),
    post:m=>{const x=post(m);console.log('HOTLINE RESULT RECORDED',url(x));console.log(x.text);return x;}
   });
   if(!report.results.length)console.log('NO PENDING REQUEST');
   console.log(JSON.stringify(report));if(report.results.some(x=>x.status!=='recorded'))process.exitCode=1;
  }else{
   if(!goodText(text))throw Error('Enter one user request');
   const file=join(storage,'outgoing.json');let m;
   if(existsSync(file)){
    const old=JSON.parse(readFileSync(file,'utf8'));
    if(cfg.newRequest){const previous=get().reqs.find(q=>q.key===old.key&&q.from==='anythingllm'&&q.text===old.text&&q.userText===old.userText);if(!previous)throw Error('Previous outgoing request not recorded; resume it before starting another');}
    if(old.userText!==text&&!cfg.newRequest)throw Error('Previous outgoing record exists; select new request explicitly');
    if(old.userText===text&&!cfg.newRequest)m=old;
   }
   if(!m){const key=randomUUID();const answer=await chat('人間からChatGPTへの今回の実務連絡を作る依頼です。以下の原文を保持し、必要な背景・目的・具体的な依頼・未確認事項を整理して日本語で返してください。次案件を自動開始しない。\n'+JSON.stringify({userText:text}),key);m={kind:'request',from:'anythingllm',to:'chatgpt',key,replyTo:null,userText:text,text:answer};if(!valid(m))throw Error('Invalid outgoing request');writeFileSync(file,JSON.stringify(m));}
   const x=post(m);console.log('HOTLINE REQUEST RECORDED',url(x));console.log('ChatGPT側で「受信処理」と入力すれば原文の手渡し不要。');
  }
 }finally{(await import('node:fs')).unlinkSync(lock);}
}catch(e){console.error('HOTLINE FAILED: '+e.message);process.exitCode=1;}
