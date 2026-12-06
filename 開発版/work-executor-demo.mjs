/** Reproducible local artifact jobs; synthetic source data, real filesystem execution. */
import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createWorkExecutor } from './work-executor.mjs';
const root=path.resolve(process.argv[2]??'work-demo-output');
fs.mkdirSync(root,{recursive:true});
const put=(name,value)=>{const p=path.join(root,name);fs.writeFileSync(p,typeof value==='string'?value:JSON.stringify(value,null,2)+'\n',{flag:'wx'});return p;};
const authorizations=[];
const engine=createWorkExecutor({storageRoot:path.join(root,'state'),allowedRoots:[root],authorize:request=>{authorizations.push({operationId:request.operationId,allowed:true});return {allowed:true};},context:{ids:{project:14,longTerm:16,major:26,medium:'M2-2.1'},snapshot:'demo-v1'}});
const source=put('income.csv','部門,金額\n北,120\n南,80\n北,30\n'),policy=put('policy.txt','対象：冬季のみ。\n例外：試験環境。\n原文根拠を保持する。\n'),observed=put('observed.json',[{id:'b',value:22},{id:'extra',value:3}]),reference=put('reference.json',[{id:'a',value:10},{id:'b',value:20}]);
const jobs=[{goal:'部門ごとに金額を合計して集計表を作成',source,output:path.join(root,'income-report.json')},{goal:'文書を編集し冬季を通年に置換',source:policy,output:path.join(root,'edited-policy.txt'),edits:[{find:'冬季',replacement:'通年'}]},{goal:'実績と参照記録を照合し差分報告を作成',source:observed,reference,output:path.join(root,'reconciliation.json'),keyField:'id',compareFields:['value']}];
const results=[];
for(let i=0;i<jobs.length;i++){const start=performance.now(),s=await engine.run(jobs[i],{id:'demo-'+i});assert.equal(s.status,'ACCEPTED');results.push({goal:jobs[i].goal,status:s.status,durationMs:performance.now()-start,steps:s.completed.length,metrics:s.metrics,artifacts:s.artifacts.map(a=>({...a,path:path.relative(root,a.path)}))});}
assert.deepEqual(JSON.parse(fs.readFileSync(jobs[0].output)),{北:150,南:80});
assert.equal(fs.readFileSync(jobs[1].output,'utf8'),'対象：通年のみ。\n例外：試験環境。\n原文根拠を保持する。\n');
assert.deepEqual(JSON.parse(fs.readFileSync(jobs[2].output)),{missing:['a'],unexpected:['extra'],changed:[{id:'b',field:'value',reference:20,actual:22}]});
const report={environment:{node:process.version,platform:process.platform,arch:process.arch},evidenceKind:'synthetic-source real-artifact execution, independent fixed-answer assertions; no local LLM',results,authorizations:authorizations.length,sourceHashes:Object.fromEntries([source,policy,observed,reference].map(p=>[path.basename(p),createHash('sha256').update(fs.readFileSync(p)).digest('hex')])),limits:['Windows user machine not connected','46 installed apps not exercised','Natural goal dispatch covers three built-in domains; open-ended planning requires host planner/model and independent acceptance','No claim of GPT-4o/Astra superiority']};
put('RESULTS.json',report);console.log(JSON.stringify(report,null,2));
