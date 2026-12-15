import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createTechniqueSkill} from './integration_candidate.mjs';
test('trusted Python bridge produces verified editable diagram and table without honoring arbitrary output path',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-tech-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const skill=createTechniqueSkill({pythonBin:'python3',workRoot:root,allowedRoots:[root]});
 const outside=path.join(os.tmpdir(),'myai2-untrusted-output-'+process.pid);
 const diagram=await skill.execute({techniqueId:'media.vector.diagram.v1',payload:{
  output:outside,title:'制作から検証',nodes:[{id:'a',label:'制作'},{id:'b',label:'検証'}],edges:[{from:'a',to:'b'}]}});
 assert.equal(await skill.verify({result:diagram}),true);
 assert.ok(fs.readFileSync(path.join(diagram.workDir,'artifact','diagram.svg'),'utf8').includes('制作から検証'));
 assert.equal(fs.existsSync(outside),false);
 const report=await skill.execute({techniqueId:'document.tabular.report.v1',payload:{
  output:outside,title:'集計',rows:[{name:'音声',value:7},{name:'字幕',value:3}],
  columns:['name','value'],label_key:'name',value_key:'value',make_pdf:false}});
 assert.equal(await skill.verify({result:report}),true);
 assert.ok(fs.readFileSync(path.join(report.workDir,'artifact','data.csv'),'utf8').includes('字幕'));
 assert.equal(fs.existsSync(outside),false);
});
