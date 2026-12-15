// Explicit local teacher collection. Output stays pending until independent review.
import fs from 'node:fs';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {createLocalModelRouter} from './model-backend.mjs';
import {collectTeacherAnswers} from './teacher-collect.mjs';
const hash = x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
export async function collectToFile(spec,output) {
  if(!Array.isArray(spec.items)||!Array.isArray(spec.finalEval)||!spec.finalEval.length||!spec.rightsRef)throw Error('Separate unused final evaluation and reviewed rights required');
  const absolute=path.resolve(output);
  if(!fs.existsSync(path.dirname(absolute)))throw Error('Output parent must exist');
  const lock=absolute+'.lock';
  const fd=fs.openSync(lock,'wx',0o600);
  try {
    const identity=hash({teacherModel:spec.teacherModel,backend:spec.backend,items:spec.items,finalEval:spec.finalEval,rightsRef:spec.rightsRef,options:spec.options});
    const prior=fs.existsSync(absolute)?JSON.parse(fs.readFileSync(absolute,'utf8')):null;
    if(prior && (prior.identity!==identity||!Array.isArray(prior.records)))throw Error('Collection identity changed or record file corrupt');
    const records=prior?.records??[];
    const todo=spec.items.filter(item=>!records.some(r=>r.prompt===item.prompt && (r.status==='SUCCEEDED'||r.status==='PARTIAL'||r.status==='SKIPPED_NEAR_DUPLICATE')));
    const router=createLocalModelRouter({config:spec.routerConfig??{}});
    for(const item of todo) {
      const collected=await collectTeacherAnswers({router,teacherModel:spec.teacherModel,backend:spec.backend,items:[item],options:spec.options,
        rightsRef:spec.rightsRef,finalEval:spec.finalEval,previousRecords:records});
      const added=collected.records.slice(records.length);
      if(!added.length)throw Error('Teacher collector returned no record');
      records.push(...added);
      const tmp=absolute+'.tmp';fs.writeFileSync(tmp,JSON.stringify({identity,records},null,2)+'\n',{flag:'w',mode:0o600});fs.renameSync(tmp,absolute);
    }
    return {identity,count:records.length,pending:records.filter(x=>x.review==='pending').length,output:absolute};
  } finally {fs.closeSync(fd);fs.unlinkSync(lock);}
}
if(process.argv[1]&&fileURLToPath(import.meta.url)===path.resolve(process.argv[1])) {
  if(process.argv.length!==4)throw Error('Usage: node teacher-collect-cli.mjs LOCAL_SPEC.json NEW_OR_RESUME_RECORDS.json');
  const spec=JSON.parse(fs.readFileSync(process.argv[2],'utf8'));
  console.log(JSON.stringify(await collectToFile(spec,process.argv[3])));
}
