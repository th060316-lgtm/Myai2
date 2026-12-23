import fs from 'node:fs';
import path from 'node:path';
import {createHash,randomUUID} from 'node:crypto';
import {spawnSync} from 'node:child_process';
import {pathToFileURL} from 'node:url';

const decode=b=>new TextDecoder('utf-8',{fatal:true}).decode(b);
const parse=b=>JSON.parse(decode(b));
const hash=b=>createHash('sha1').update(`blob ${b.length}\0`).update(b).digest('hex');
const requireThat=(v,m)=>{if(!v)throw Error(m);};
const commitId=/^[a-f0-9]{40}$/;
const repoName=/^[-\w.]+\/[-\w.]+$/;
const releaseFile=/^[a-zA-Z0-9][a-zA-Z0-9._-]*\.(?:mjs|cjs|md|json|py|ps1)$/;
function approvalCheck(repo,refs,approved){
 requireThat(refs.every(commitId.test.bind(commitId)),'Invalid source commit');
 requireThat(Array.isArray(approved)&&refs.every(ref=>approved.includes(repo+'@'+ref)),'Each exact repository and commit requires host approval');
}
export function verifySourceCommit(ref,response){
 requireThat(response?.sha===ref&&commitId.test(response?.commit?.tree?.sha??''),'GitHub commit response does not match the approved ref');
 const verification=response.commit.verification;
 requireThat(verification?.verified===true&&verification.reason==='valid'&&typeof verification.signature==='string'&&verification.signature.trim(),'GitHub commit signature is not verified');
 return response.commit.tree.sha;
}
function testEnvironment(stage){
 const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|PATHEXT|SystemRoot|WINDIR|COMSPEC|LANG|LC_[A-Z_]+)$/i.test(key)));
 return {...env,TMP:stage,TEMP:stage,TMPDIR:stage,MYAI2_EVIDENCE_DIR:path.join(stage,'test-evidence')};
}
const names=['myai2_context','myai2_execute','myai2_record','myai2_history','myai2_language','myai2_source','myai2_decision','myai2_decision_history'];
const thinkingTests=['core.test.mjs','thinking.test.mjs','language.test.mjs','reconcile.test.mjs','decision.test.mjs'];
const relayTests=['relay.test.mjs','hotline-queue.test.mjs'];
function run(exe,args,options={}){
 const r=spawnSync(exe,args,{windowsHide:true,timeout:120000,maxBuffer:32*1024*1024,...options});
 if(r.error)throw r.error;
 requireThat(r.status===0,`${path.basename(exe)} failed (${r.status}): ${String(r.stderr??'').slice(0,3000)}`);
 return r.stdout;
}
function getTree(gh,ref,repo){
 const get=endpoint=>parse(run(gh,['api','--method','GET',`repos/${repo}/${endpoint}`]));
 const tree=get(`git/trees/${ref}?recursive=1`);
 requireThat(tree.truncated===false&&Array.isArray(tree.tree),'Incomplete source tree');
 const items=tree.tree.filter(x=>x.type==='blob'&&x.path.startsWith('開発版/')&&releaseFile.test(x.path.slice('開発版/'.length)));
 const seen=new Set();
 for(const x of items){const n=x.path.slice('開発版/'.length);requireThat(/^[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(n)&&/^[a-f0-9]{40}$/.test(x.sha)&&x.mode==='100644'&&!seen.has(n.toLowerCase()),'Invalid/duplicate source entry');seen.add(n.toLowerCase());}
 return {items,get};
}
export function fetchSet(gh,ref,dest,required,repo){
 const {items,get}=getTree(gh,ref,repo), manifest=new Map();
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
 for(const n of manifest.keys())if(/\.(?:mjs|cjs)$/.test(n))run(process.execPath,['--check',path.join(dir,n)],{env});
 const tests=[...manifest.keys()].filter(n=>/\.test\.(?:mjs|cjs)$/.test(n));
 for(const n of required)requireThat(tests.includes(n),'Missing test: '+n);
 for(const n of tests){const out=decode(run(process.execPath,[path.join(dir,n)],{env,cwd:dir}));requireThat(out.trim(),'Empty test output: '+n);console.log(n+': '+out.trim());}
 return tests.length;
}
function probe(dir,env){
 const input=JSON.stringify({jsonrpc:'2.0',id:1,method:'tools/list'})+'\n';
 const raw=decode(run(process.execPath,[path.join(dir,'thinking-mcp.mjs')],{input,env,cwd:dir}));
 const rows=raw.trim().split(/\r?\n/).map(JSON.parse), result=rows.find(r=>r.id===1)?.result?.tools;
 requireThat(Array.isArray(result)&&new Set(result.map(t=>t.name)).size===result.length&&names.every(n=>result.some(t=>t.name===n)),'MCP tool list mismatch');
 requireThat(['myai2_capabilities','myai2_run'].every(n=>result.some(t=>t.name===n)),'New capability MCP tools missing');console.log('PASS: MCP tools/list ('+result.length+' tools)');
}
export function upgrade({config,gh,mainRef,relayRef=mainRef,runMachineQa=false},{approvedSources=[]}={}){
 requireThat([mainRef,relayRef].every(ref=>commitId.test(ref??'')),'Invalid source commit');
 // Approval is supplied by the invoking host, never by the deployment request on stdin.
 requireThat(approvedSources.length>0,'Exact repository and commit approval required');
 const configFile=fs.realpathSync(config),raw=fs.readFileSync(configFile),cfg=parse(raw),entry=cfg.mcpServers?.myai2;
 const repo=entry?.env?.MYAI2_REPO??'';
 requireThat(repoName.test(repo)&&Array.isArray(entry.args)&&path.isAbsolute(entry.args[0]??'')&&path.basename(entry.args[0])==='thinking-mcp.mjs','Existing Myai2 registration mismatch');
 approvalCheck(repo,[mainRef,relayRef],approvedSources);
 const target=fs.realpathSync(entry.args[0]),dev=path.dirname(target);
 const previousRelease=path.dirname(dev);
 const releaseParent=path.basename(dev)==='thinking'&&path.basename(previousRelease).startsWith('myai2-release-')?path.dirname(previousRelease):previousRelease;
 requireThat(fs.statSync(target).isFile()&&typeof entry.env.MYAI2_EVIDENCE_DIR==='string'&&entry.env.MYAI2_EVIDENCE_DIR.length>0,'Existing deployment/evidence configuration missing');
 requireThat(path.isAbsolute(gh)&&fs.statSync(gh).isFile(),'Absolute GitHub CLI executable required');
 const id=randomUUID();
 const lock=configFile+'.myai2-upgrade.lock';
 fs.mkdirSync(lock,{mode:0o700});
 let stage,temporaryConfig;
 try{
  requireThat(fs.readFileSync(configFile).equals(raw),'MCP configuration changed before staging');
  const commitTree=ref=>verifySourceCommit(ref,parse(run(gh,['api','--method','GET','repos/'+repo+'/commits/'+ref])));
  const mainTree=commitTree(mainRef),relayTree=relayRef===mainRef?mainTree:commitTree(relayRef);
  // A complete staged release lives beside the current one. Activation only replaces the config atomically.
  stage=fs.mkdtempSync(path.join(releaseParent,'.myai2-stage-'));
  const main=path.join(stage,'thinking'),relay=path.join(stage,'relay');
  const env=testEnvironment(stage);
  const a=fetchSet(gh,mainTree,main,['thinking-mcp.mjs','decision-core.mjs','reconcile-core.mjs','judgment-guidance.md','judgment-learning.json','judgment-evaluation.json','judgment-bench.mjs',...thinkingTests],repo);
  const b=fetchSet(gh,relayTree,relay,['hotline.mjs','hotline-queue.mjs','relay-core.mjs','relay-mcp.mjs','relay-direct.mjs','hq-direct.mjs',...relayTests],repo);
  const count=testSet(main,a,[...thinkingTests,...(mainRef===relayRef?relayTests:[])],env)+(mainRef===relayRef?0:testSet(relay,b,relayTests,env));
  for(const n of ['hotline.mjs','relay-direct.mjs','hq-direct.mjs']){
   const out=decode(run(process.execPath,[path.join(relay,n),'--self-test'],{env,cwd:relay}));
   requireThat(out.trim(),'Empty self-test output: '+n);
   console.log(n+': '+out.trim());
  }
  probe(main,{...env,MYAI2_REPO:repo,MYAI2_OFFLINE:'1'});
  verifySet(main,a);
  verifySet(relay,b);
  if(runMachineQa){
   run(process.execPath,[path.join(main,'machine-qa.mjs'),path.join(stage,'machine-evidence')],{env,cwd:main,stdio:'inherit',timeout:1800000});
  }
  const release=path.join(releaseParent,'myai2-release-'+id);
  fs.renameSync(stage,release);
  stage=null;
  const backup=configFile+'.myai2-backup-'+id;
  const mode=fs.statSync(configFile).mode&0o777;
  fs.writeFileSync(backup,raw,{flag:'wx',mode});
  entry.args[0]=path.join(release,'thinking','thinking-mcp.mjs');
  temporaryConfig=configFile+'.myai2-next-'+id;
  fs.writeFileSync(temporaryConfig,JSON.stringify(cfg,null,2),{flag:'wx',mode});
  requireThat(fs.readFileSync(configFile).equals(raw),'MCP configuration changed during staging');
  fs.renameSync(temporaryConfig,configFile);
  temporaryConfig=null;
  console.log(JSON.stringify({status:'DEPLOYED_AND_TESTED',mainRef,relayRef,mainFiles:a.size,relayFiles:b.size,testFiles:count,selfTests:3,requiredLegacyMcpTools:names.length,dev:path.dirname(entry.args[0]),backup,relayDest:path.join(release,'relay'),scope:'Pinned release, Node tests and MCP discovery'},null,2));
 } finally {
  if(temporaryConfig)fs.rmSync(temporaryConfig,{force:true});
  if(stage)fs.rmSync(stage,{recursive:true,force:true});
  fs.rmdirSync(lock);
 }
}

if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href){
 try {
  const options=process.argv.slice(2);
  requireThat(options.every(arg=>arg.startsWith('--approve=')),'Use --approve=OWNER/REPO@COMMIT for each reviewed source');
  upgrade(JSON.parse(decode(fs.readFileSync(0))),{approvedSources:options.map(arg=>arg.slice('--approve='.length))});
 } catch(e){console.error('MYAI2 UPDATE FAILED: '+e.message);process.exitCode=1;}
}
