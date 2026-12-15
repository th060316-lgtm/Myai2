/** Host-owned Node -> Python/SQLite -> HTML task, using the real software catalog.
 * Not an LLM planner or proof of Windows application execution. No shell or network.
 */
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';
import { createWorkExecutor } from './work-executor.mjs';
const root=path.resolve(process.argv[2]??'software-demo-output'),python=process.argv[3]??process.env.MYAI2_PYTHON;
if(!python||!path.isAbsolute(python)||!fs.existsSync(python))throw Error('Supply discovered absolute Python executable as third argument or MYAI2_PYTHON');
fs.mkdirSync(root,{recursive:true});
const source=fileURLToPath(new URL('./software-catalog.json',import.meta.url)),catalog=JSON.parse(fs.readFileSync(source,'utf8')),output=path.join(root,'software-report.html'),goal='ソフトウェア一覧をID順に整理し、名称・起動コマンド・受入条件を保持したHTMLレポートを作成';
const digest=x=>createHash('sha256').update(x).digest('hex'),escape=x=>String(x).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;').replaceAll("'",'&#x27;');
function py(code,input){const r=spawnSync(python,['-I','-c',code],{input:JSON.stringify(input),encoding:'utf8',timeout:15000,maxBuffer:8*1024*1024});if(r.error||r.status!==0)throw Error('Python skill failed: '+(r.error?.message??r.stderr));return JSON.parse(r.stdout);}
const sqlite=`import json,sqlite3,sys
rows=json.load(sys.stdin)
c=sqlite3.connect(':memory:')
c.execute('create table software (id integer primary key, name text not null, command text not null, acceptance text not null)')
c.executemany('insert into software values (?,?,?,?)', [(r['id'],r['name'],r['command'],r['acceptance']) for r in rows])
print(json.dumps([dict(zip(['id','name','command','acceptance'],r)) for r in c.execute('select id,name,command,acceptance from software order by id')],ensure_ascii=False))`;
const render=`import json,html,sys
rows=json.load(sys.stdin)
s='<html lang="ja"><meta charset="utf-8"><title>Software report</title><table><tr><th>ID</th><th>Name</th><th>Command</th><th>Acceptance</th></tr>'
for r in rows:s+='<tr>'+''.join('<td>'+html.escape(str(r[k]))+'</td>' for k in ['id','name','command','acceptance'])+'</tr>'
print(json.dumps(s+'</table></html>',ensure_ascii=False))`;
const expected=catalog.map(({id,name,command,acceptance})=>({id,name,command,acceptance})).sort((a,b)=>a.id-b.id);
function verifyHtml(value){if(typeof value!=='string')return false;const rows=[...value.matchAll(/<tr><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><td>(.*?)<\/td><\/tr>/gs)].map(m=>m.slice(1));return rows.length===expected.length&&rows.every((r,i)=>r.every((v,j)=>v===escape(expected[i][['id','name','command','acceptance'][j]])));}
const plan=job=>({steps:[{id:'source',routes:[{skill:'source.read',input:{path:job.source}}]},{id:'database',routes:[{skill:'python.sqlite',input:{source:{$step:'source'}}}]},{id:'html',routes:[{skill:'python.html',input:{rows:{$step:'database'}}}]},{id:'publish',routes:[{skill:'artifact.publish',input:{path:job.output,kind:'edit',value:{$step:'html'}}}]}]});
const host={storageRoot:path.join(root,'state'),allowedRoots:[root,path.dirname(source)],context:{project:14,major:26,task:'real-catalog-report-v1'},authorize:()=>({allowed:true}),planner:plan,requireIndependentIntent:true,
 verifyIntent:({originalGoal,job,sources})=>originalGoal===goal&&job.kind==='custom'&&job.source===source&&job.output===output&&sources[0].sha256===digest(fs.readFileSync(source)),
 verifyArtifact:({value})=>verifyHtml(value),accept:({artifacts})=>artifacts.length===1&&verifyHtml(fs.readFileSync(artifacts[0].path,'utf8')),
 skills:[{id:'python.sqlite',idempotent:true,execute:({source})=>py(sqlite,source.data),verify:({result})=>JSON.stringify(result)===JSON.stringify(expected)},{id:'python.html',idempotent:true,execute:({rows})=>py(render,rows),verify:({result})=>verifyHtml(result)}]};
const job={goal,kind:'custom',source,output},t0=performance.now();
const paused=await createWorkExecutor(host).run(job,{id:'catalog-report',originalGoal:goal,maxSteps:2});assert.equal(paused.status,'PAUSED');assert.equal(fs.existsSync(output),false);
const completed=await createWorkExecutor(host).run(job,{id:'catalog-report',originalGoal:goal});assert.equal(completed.status,'ACCEPTED');assert.equal(verifyHtml(fs.readFileSync(output,'utf8')),true);
const again=await createWorkExecutor(host).run(job,{id:'catalog-report',originalGoal:goal});assert.equal(again.attempts.length,4);
const version=spawnSync(python,['--version'],{encoding:'utf8'});
const report={kind:'real-project-catalog, host-planned Node/Python/SQLite/HTML workflow',environment:{node:process.version,python:version.stdout.trim(),platform:process.platform},sourceSha256:digest(fs.readFileSync(source)),records:expected.length,steps:completed.completed.length,resume:true,replayedSteps:again.attempts.length-completed.attempts.length,durationMs:performance.now()-t0,status:completed.status,metrics:completed.metrics,intentEvidence:completed.intentEvidence,artifact:{path:path.basename(output),sha256:digest(fs.readFileSync(output))},limits:['No real LLM unknown-goal planning','No Windows application execution','Python executable is trusted host configuration; no arbitrary model shell','Catalog records describe software, not verified installations']};
fs.writeFileSync(path.join(root,'RESULTS.json'),JSON.stringify(report,null,2)+'\n',{flag:'wx'});console.log(JSON.stringify(report,null,2));
