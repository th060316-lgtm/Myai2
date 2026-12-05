// Internal intake regression: fixture GH only, no real network, no user files.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {createInterface} from 'node:readline';
import {once} from 'node:events';
const tmp=fs.mkdtempSync(path.join(os.tmpdir(),'myai-intake-'));
const mock=path.join(tmp,'gh.cjs');const state=path.join(tmp,'state.json');
const task={goal:'sum',rows:[{category:'A',amount:7},{category:'B',amount:3},{category:'A',amount:5}],expected:{A:12,B:3}};
const major={number:9,state:'open',title:'fixture',body:'Parent-Long-term: #2',head:{sha:'fixture-head'}};
const medium={id:101,body:'## Medium: fixture\nParent-Major: #9\nStatus: ACTIVE\n```myai-task\n'+JSON.stringify(task)+'\n```'};
const general={id:103,body:'## Medium: capability\nParent-Major: #9\nStatus: ACTIVE\n```myai-task\n'+JSON.stringify({kind:'capability',goal:'document ingestion',operations:['document.ingest','learning.history']})+'\n```'};
const init={'pulls?state=all&per_page=100':[major],'pulls/9':major,'issues/2':{number:2,state:'open',body:'Parent-Project: #1'},'issues/1':{number:1,state:'open',body:'Fixture goal'},'issues/1/sub_issues':[{number:2}],'issues/9/comments':[medium,general]};
fs.writeFileSync(state,JSON.stringify(init));
fs.writeFileSync(mock,`#!${process.execPath}\nconst fs=require('node:fs');const a=process.argv.slice(2),p=a.find(x=>x.startsWith('repos/fixture/local/')).slice('repos/fixture/local/'.length).replace(/\\?per_page=100$/,'');const file=process.env.FIXTURE_STATE,s=JSON.parse(fs.readFileSync(file,'utf8'));const key=p==='pulls?state=all'?'pulls?state=all&per_page=100':p;let value=s[key];if(!value){console.error('missing fixture',key);process.exit(1)}if(a.includes('-f')){const body=a[a.indexOf('-f')+1].slice(5);const row={id:102,body,html_url:'fixture://comment/102'};value.push(row);fs.writeFileSync(file,JSON.stringify(s));value=row;}else if(a.includes('--slurp'))value=[value];console.log(JSON.stringify(value));\n`,{mode:0o700});
const tools=['myai2_context','myai2_source','myai2_language','myai2_execute','myai2_record','myai2_history','myai2_decision','myai2_decision_history'];
let seq=0;
async function start(offline=false){const child=spawn(process.execPath,['thinking-mcp.mjs'],{cwd:new URL('.',import.meta.url),env:{PATH:process.env.PATH,MYAI2_REPO:'fixture/local',MYAI2_GH:mock,MYAI2_EVIDENCE_DIR:tmp,FIXTURE_STATE:state,MYAI2_OFFLINE:offline?'1':'0'},stdio:['pipe','pipe','pipe']});let err='';child.stderr.on('data',x=>err+=x);const lines=createInterface({input:child.stdout})[Symbol.asyncIterator]();return {async call(method,params){child.stdin.write(JSON.stringify({jsonrpc:'2.0',id:++seq,method,params})+'\n');const line=await lines.next();if(line.done)throw Error('MCP closed: '+err);const r=JSON.parse(line.value);assert.equal(r.id,seq);return r.result},async invoke(name,args){const r=await this.call('tools/call',{name,arguments:args});if(r.isError)throw Error(r.content[0].text);return JSON.parse(r.content[0].text)},async close(){child.stdin.end();await once(child,'exit')}}}
let a;
try{
 a=await start();const list=await a.call('tools/list');assert.ok(tools.every(t=>list.tools.some(x=>x.name===t)));assert.equal(new Set(list.tools.map(t=>t.name)).size,list.tools.length);assert.equal((await a.call('initialize',{protocolVersion:'2025-06-18'})).protocolVersion,'2025-06-18');
 const c=await a.invoke('myai2_context',{major:9,medium:101});assert.ok(c.snapshot);assert.equal(c.task.expected,undefined);
 assert.ok((await a.invoke('myai2_source',{snapshot:c.snapshot,source:'project'})).text.includes('Fixture goal'));
 const e=await a.invoke('myai2_execute',{snapshot:c.snapshot,candidates:[{action:'group_sum',group:'category',value:'amount',reason:'sum',goalContribution:'fixture'}]});assert.equal(e.status,'TASK_AND_HIERARCHY_VERIFIED');assert.equal(e.expected,undefined);
 const dec=await a.invoke('myai2_decision',{snapshot:c.snapshot,reason:'fixture',options:[{id:'a',kind:'continue',reason:'fixture',reversible:true,status:'candidate',metrics:{}}]});assert.deepEqual(dec.analysis.routes.availableReversible,['a']);
 const rec=await a.invoke('myai2_record',{evidenceId:e.evidenceId});assert.equal(rec.recorded,true);assert.equal((await a.invoke('myai2_record',{evidenceId:e.evidenceId})).alreadyRecorded,true);
 const g=await a.invoke('myai2_context',{major:9,medium:103});assert.equal(g.task.kind,'capability');
 const caps=await a.invoke('myai2_capabilities',{snapshot:g.snapshot});assert.equal(caps.operations.length,2);
 await assert.rejects(a.invoke('myai2_run',{snapshot:g.snapshot,operationId:'model.chat',input:{},reason:'test',goalContribution:'test'}),/not authorized/);
 const ing=await a.invoke('myai2_run',{snapshot:g.snapshot,operationId:'document.ingest',input:{text:'日本語の資料。条件A。'},reason:'ingest',goalContribution:'document processing'});assert.equal(ing.localResult.status,'SUCCEEDED');assert.equal(ing.status,'EXECUTION_RECORDED_NOT_OBJECTIVE_ACCEPTANCE');
 const hist=await a.invoke('myai2_run',{snapshot:g.snapshot,operationId:'learning.history',input:{},reason:'read',goalContribution:'resume'});assert.ok(hist.localResult.result.some(x=>x.statement==='document.ingest: SUCCEEDED'));
 // Stale snapshot after source change is not executable.
 const changed=JSON.parse(fs.readFileSync(state));changed['issues/1'].body='Changed fixture';fs.writeFileSync(state,JSON.stringify(changed));await assert.rejects(a.invoke('myai2_execute',{snapshot:c.snapshot,candidates:[{action:'group_sum',group:'category',value:'amount',reason:'sum',goalContribution:'fixture'}]}),/Snapshot changed|snapshot changed/);
 await a.close();a=null;
 // Restart offline: cached original remains readable, but no fresh acceptance.
 a=await start(true);assert.equal((await a.invoke('myai2_source',{snapshot:c.snapshot,source:'project'})).text,'Fixture goal');
 const off=await a.invoke('myai2_execute',{snapshot:c.snapshot,candidates:[{action:'group_sum',group:'category',value:'amount',reason:'sum',goalContribution:'fixture'}]});assert.equal(off.status,'NOT_ACCEPTED_OFFLINE');assert.equal((await a.invoke('myai2_record',{evidenceId:off.evidenceId})).queued,true);await a.close();a=null;
 a=await start();const result=await a.invoke('myai2_reconnect',{});assert.equal(result.remaining,1);assert.equal(result.flushed,0);assert.ok(JSON.parse(fs.readFileSync(path.join(tmp,'record-queue.json'))).some(x=>x.evidenceId===off.evidenceId));
 console.log('MCP fixture: initialize/tools/list, context, source, execute, decision, record, stale source, offline restart and retained failed queue PASS');
}finally{if(a)await a.close();fs.rmSync(tmp,{recursive:true,force:true});}
