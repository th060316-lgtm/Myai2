import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';
const REPO='th060316-lgtm/Myai2';
const decode=b=>new TextDecoder('utf-8',{fatal:true}).decode(b);
const parse=b=>JSON.parse(decode(b));
const hash=b=>createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
const requireThat=(v,m)=>{if(!v)throw Error(m);};
const names=['myai2_context','myai2_execute','myai2_record','myai2_history','myai2_language','myai2_source','myai2_decision','myai2_decision_history'];
const thinkingTests=['core.test.mjs','thinking.test.mjs','language.test.mjs','reconcile.test.mjs','decision.test.mjs'];
const relayTests=['relay.test.mjs','hotline-queue.test.mjs'];
function run(exe,args,options={}){
 const r=spawnSync(exe,args,{windowsHide:true,timeout:120000,maxBuffer:32*1024*1024,...options});
 if(r.error)throw r.error;
 requireThat(r.status===0,`${path.basename(exe)} failed (${r.status}): ${String(r.stderr??'').slice(0,3000)}`);
 return r.stdout;
}
function getTree(gh,ref){
 const get=endpoint=>parse(run(gh,['api','--method','GET',`repos/${REPO}/${endpoint}`]));
 const tree=get(`git/trees/${ref}?recursive=1`);
 requireThat(tree.truncated===false&&Array.isArray(tree.tree),'Incomplete source tree');
 const items=tree.tree.filter(x=>x.type==='blob'&&/^開発版\/[^/]+\.(mjs|md|json)$/.test(x.path));
 const seen=new Set();
 for(const x of items){const n=x.path.slice('開発版/'.length);requireThat(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(n)&&/^[a-f0-9]{40}$/.test(x.sha)&&x.mode==='100644'&&!seen.has(n.toLowerCase()),'Invalid/duplicate source entry');seen.add(n.toLowerCase());}
 return {items,get};
}
export function fetchSet(gh,ref,dest,required){
 const {items,get}=getTree(gh,ref), manifest=new Map();
 for(const n of required)requireThat(items.some(x=>x.path===`開発版/${n}`),`Required file missing: ${n}`);
 fs.mkdirSync(dest,{recursive:false});
 for(const x of items){
  const n=x.path.slice('開発版/'.length),a=get(`git/blobs/${x.sha}`);
  requireThat(a.encoding==='base64'&&typeof a.content==='string','Invalid blob encoding: '+n);
  const b=Buffer.from(a.content,'base64');
  requireThat(hash(b)===x.sha&&b.length===x.size,'Blob hash/size mismatch: '+n);
  fs.writeFileSync(path.join(dest,n),b,{flag:'wx'});manifest.set(n,x.sha);console.log('VERIFIED '+n);
 }
 requireThat(manifest.size===items.length&&manifest.size>0,'Empty/incomplete source set');return manifest;
}
function verifySet(dir,manifest){for(const [n,sha] of manifest)requireThat(hash(fs.readFileSync(path.join(dir,n)))===sha,'Readback mismatch: '+n);}
function testSet(dir,manifest,required,env){
 for(const n of manifest.keys())if(n.endsWith('.mjs'))run(process.execPath,['--check',path.join(dir,n)],{env});
 const tests=[...manifest.keys()].filter(n=>n.endsWith('.test.mjs'));
 for(const n of required)requireThat(tests.includes(n),'Missing test: '+n);
 for(const n of tests){const out=decode(run(process.execPath,[path.join(dir,n)],{env,cwd:dir}));requireThat(out.trim(),'Empty test output: '+n);console.log(n+': '+out.trim());}
 return tests.length;
}
function probe(dir,env){
 const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n';
 const raw=decode(run(process.execPath,[path.join(dir,'thinking-mcp.mjs')],{input,env,cwd:dir}));
 const rows=raw.trim().split(/\r?\n/).map(JSON.parse), result=rows.find(r=>r.id===1)?.result?.tools;
 requireThat(Array.isArray(result)&&new Set(result.map(t=>t.name)).size===names.length&&result.length===names.length&&names.every(n=>result.some(t=>t.name===n)),'MCP tool list mismatch');
 console.log('PASS: MCP tools/list (8 tools)');
}
export function upgrade({config,gh,mainRef,relayRef}){
 requireThat([mainRef,relayRef].every(r=>/^[a-f0-9]{40}$/.test(r)),'Invalid source commit');
 const raw=fs.readFileSync(config), cfg=parse(raw),entry=cfg.mcpServers?.myai2;
 requireThat(entry?.env?.MYAI2_REPO===REPO&&String(entry.env.MYAI2_MAJOR)==='5'&&Array.isArray(entry.args)&&path.isAbsolute(entry.args[0]??'')&&path.basename(entry.args[0])==='thinking-mcp.mjs','Existing Myai2 registration mismatch');
 const target=fs.realpathSync(entry.args[0]),dev=path.dirname(target);
 requireThat(fs.statSync(target).isFile()&&typeof entry.env.MYAI2_EVIDENCE_DIR==='string'&&entry.env.MYAI2_EVIDENCE_DIR.length>0,'Existing deployment/evidence configuration missing');
 requireThat(fs.existsSync(gh),'GitHub CLI executable missing');
 const id=randomUUID(),stage=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-upgrade-'));
 const main=path.join(stage,'thinking'),relay=path.join(stage,'relay');
 const env={...process.env,...entry.env,MYAI2_GH:gh,MYAI2_EVIDENCE_DIR:path.join(stage,'test-evidence')};
 const a=fetchSet(gh,mainRef,main,['thinking-mcp.mjs','decision-core.mjs','reconcile-core.mjs','judgment-guidance.md','judgment-learning.json','judgment-evaluation.json','judgment-bench.mjs',...thinkingTests]);
 const b=fetchSet(gh,relayRef,relay,['hotline.mjs','hotline-queue.mjs','relay-core.mjs','relay-mcp.mjs','relay-direct.mjs','hq-direct.mjs',...relayTests]);
 const count=testSet(main,a,thinkingTests,env)+testSet(relay,b,relayTests,env);
 for(const [n,args] of [['hotline.mjs',['--self-test']],['relay-direct.mjs',['--self-test']],['hq-direct.mjs',['--self-test']]]){const out=decode(run(process.execPath,[path.join(relay,n),...args],{env,cwd:relay}));requireThat(out.trim(),'Empty self-test output: '+n);console.log(n+': '+out.trim());}
 probe(main,env);verifySet(main,a);verifySet(relay,b);
 requireThat(fs.readFileSync(config).equals(raw),'MCP configuration changed during staging');
 const backup=path.join(dev,'.myai2-backup-'+id), relayDest=path.join(dev,'hotline-upgrade-'+id),applied=[];
 fs.mkdirSync(backup);fs.mkdirSync(relayDest);
 try{
  for(const [n,sha] of a){const t=path.join(dev,n);let old=false;try{const s=fs.lstatSync(t);requireThat(s.isFile()&&!s.isSymbolicLink(),'Unsafe target: '+n);old=true;}catch(e){if(e.code!=='ENOENT')throw e;}
   if(old)fs.copyFileSync(t,path.join(backup,n),fs.constants.COPYFILE_EXCL);
   applied.push({n,old});fs.copyFileSync(path.join(main,n),t);requireThat(hash(fs.readFileSync(t))===sha,'Deployment mismatch: '+n);
  }
  for(const [n] of b)fs.copyFileSync(path.join(relay,n),path.join(relayDest,n),fs.constants.COPYFILE_EXCL);
  verifySet(dev,a);verifySet(relayDest,b);probe(dev,env);
  requireThat(fs.readFileSync(config).equals(raw),'MCP config changed during deployment');
 }catch(e){const errors=[];for(const {n,old} of applied.reverse()){try{const t=path.join(dev,n);if(old)fs.copyFileSync(path.join(backup,n),t);else if(fs.existsSync(t))fs.unlinkSync(t);}catch(x){errors.push(n+': '+x.message);}}throw Error(`${e.message}; rollback ${errors.length?'INCOMPLETE '+errors.join('; '):'completed'}; backup=${backup}; stage=${stage}`);}
 console.log(JSON.stringify({status:'DEPLOYED_AND_TESTED',mainRef,relayRef,mainFiles:a.size,relayFiles:b.size,testFiles:count,selfTests:3,mcpTools:names.length,dev,backup,relayDest,stage,scope:'Node fixtures and MCP discovery, not real model inference or active hotline deployment'},null,2));
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){try{upgrade(JSON.parse(decode(fs.readFileSync(0))));}catch(e){console.error('MYAI2 UPDATE FAILED: '+e.message);process.exitCode=1;}}
