import assert from 'node:assert/strict';
import fs from 'node:fs';import os from 'node:os';import path from 'node:path';
import http from 'node:http';import {once} from 'node:events';
import {collectToFile} from '../teacher-collect-cli.mjs';
const dir=fs.mkdtempSync(path.join(os.tmpdir(),'teacher-cli-'));
const server=http.createServer((req,res)=>{
  res.setHeader('content-type','application/json');
  if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:fixture',digest:'fixture'}]}));
  if(req.url==='/api/chat')return res.end(JSON.stringify({model:'qwen3:fixture',message:{content:'fixture answer'},done:true}));
  res.end('{}');
});
server.listen(0,'127.0.0.1');await once(server,'listening');
try {
  const output=path.join(dir,'records.json');
  const spec={teacherModel:'qwen3:fixture',backend:'local',routerConfig:{backends:[{id:'local',protocol:'ollama',endpoint:'http://127.0.0.1:'+server.address().port}]},
    rightsRef:'fixture-only',items:[{id:'a',prompt:'distinct training prompt'}],finalEval:[{id:'b',prompt:'separate final evaluation'}]};
  const first=await collectToFile(spec,output),again=await collectToFile(spec,output);
  assert.equal(first.count,1);assert.equal(again.count,1);assert.equal(first.pending,1);
  const records=JSON.parse(fs.readFileSync(output)).records;assert.equal(records[0].review,'pending');
  assert.ok(!fs.existsSync(output+'.lock'));
  await assert.rejects(collectToFile({...spec,items:[{prompt:'separate final evaluation'}]},output));
} finally {server.closeAllConnections();server.close();fs.rmSync(dir,{recursive:true,force:true});}
console.log('teacher-collect-cli.test.mjs PASS');
