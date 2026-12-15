import assert from 'node:assert/strict';
import {fileURLToPath} from 'node:url';
import path from 'node:path';
import {readTasks, evaluateDistillation} from '../distill-evaluation.mjs';
const root=path.dirname(fileURLToPath(import.meta.url));
const tasks=readTasks(path.join(root,'../fixtures/eval-tasks-ja.jsonl'));
assert.equal(tasks.length,8);
assert.deepEqual([...new Set(tasks.map(t=>t.axis))].sort(),['creativity','domain_knowledge','japanese','reasoning','retention']);
assert.ok(tasks.filter(t=>t.scorer==='external_verifier').every(t=>t.rubric && t.assessmentKind==='subjective'));
let fetches=0;
const result=await evaluateDistillation({
  candidates:[{id:'base',backend:'local',model:'fixture'},{id:'student',backend:'local',model:'fixture'}],
  tasks:tasks.filter(t=>t.scorer==='exact_match'),allowedRoots:[root],
  routerHost:{config:{backends:[{id:'local',endpoint:'http://127.0.0.1:1234',protocol:'openai-compatible'}]},
    fetch:async url=>{fetches++;return {ok:true,json:async()=>url.endsWith('/v1/models')?{data:[{id:'fixture'}]}:{model:'fixture',choices:[{message:{content:'1'},finish_reason:'stop'}]}};}},
});
assert.equal(result.evaluation.results.length,2);
assert.equal(result.evaluation.results[0].tasks.length,3);
assert.equal(result.capability,'NOT_ACCEPTED');
assert.ok(fetches>=8);
assert.equal(result.byAxis.reasoning.base.total,2);
console.log('distill-evaluation.test.mjs PASS');
