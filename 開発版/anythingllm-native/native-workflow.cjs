'use strict';

const fs=require('node:fs');
const path=require('node:path');
const {execFile}=require('node:child_process');
const {promisify}=require('node:util');
const {isDeepStrictEqual}=require('node:util');
const invoke=promisify(execFile);

function normalize(text) {return text.replace(/^\uFEFF/,'').replace(/\r\n?/g,'\n');}
function lines(text) {return text.split('\n').filter(line=>line.trim()!=='');}
function durationMs(value) {
  const [h,m,s,ms]=value.split(/[:,]/).map(Number);
  return ((h*60+m)*60+s)*1000+ms;
}

function expectedSubtitles(text) {
  return normalize(text).trim().split(/\n[ \t]*\n/).map(block=>{
    const [index,timing,...captions]=block.split('\n');
    const match=timing?.match(/^(\d{2}:[0-5]\d:[0-5]\d,\d{3})\s+-->\s+(\d{2}:[0-5]\d:[0-5]\d,\d{3})$/);
    if(!/^\d+$/.test(index)||!match||!captions.some(line=>line.trim()))throw Error('Invalid SubRip cue');
    const startMs=durationMs(match[1]),endMs=durationMs(match[2]);
    if(endMs<=startMs)throw Error('SubRip cue has no positive duration');
    return {startMs,endMs};
  });
}

function installedProbe(hostPath) {
  const candidates=hostPath?[hostPath]:(process.env.PATH??'').split(path.delimiter)
    .filter(dir=>path.isAbsolute(dir))
    .map(dir=>path.join(dir,process.platform==='win32'?'ffprobe.exe':'ffprobe'));
  for(const candidate of candidates) {
    if(path.isAbsolute(candidate)) {
      try {
        fs.accessSync(candidate,fs.constants.X_OK);
        if(fs.statSync(candidate).isFile())return fs.realpathSync(candidate);
      } catch {}
    }
  }
}

function probe(input,binary,signal) {
  return new Promise((resolve,reject)=>{
    const pending=invoke(binary,['-v','error','-f','srt','-protocol_whitelist','pipe','-show_entries','stream=codec_name,codec_type:packet=pts_time,duration_time','-of','json','-i','pipe:0'],{
      signal,timeout:15000,maxBuffer:2*1024*1024,windowsHide:true,
      env:{PATH:path.dirname(binary),LANG:'C',...(process.env.SystemRoot?{SystemRoot:process.env.SystemRoot}:{})},
    });
    pending.child.stdin.on('error',()=>{});
    pending.child.stdin.end(input,'utf8');
    pending.then(({stdout})=>{
      const data=JSON.parse(stdout);
      if(data.streams?.length!==1||data.streams[0].codec_name!=='subrip'||data.streams[0].codec_type!=='subtitle')throw Error('Unexpected subtitle decoder result');
      const cues=data.packets.map(packet=>{
        const startMs=Math.round(Number(packet.pts_time)*1000);
        return {startMs,endMs:startMs+Math.round(Number(packet.duration_time)*1000)};
      });
      resolve({codec:'subrip',cues});
    }).catch(reject);
  });
}

function createWorkflowCatalog({ffprobe,extensions=[]}={}) {
  const skills=[
    {id:'text.normalize',input:'text',output:'text',purpose:'Normalize text line endings and remove a leading BOM.',
      execute:normalize,verify:(input,output)=>output===input.split(/\r\n|\r|\n/).join('\n').replace(/^\uFEFF/,'')},
    {id:'text.lines',input:'text',output:'lines',purpose:'Extract nonblank lines while retaining their exact text.',
      execute:input=>lines(normalize(input)),verify:(input,output)=>isDeepStrictEqual(output,Array.from(normalize(input).matchAll(/^[^\n]+$/gm),m=>m[0]).filter(s=>s.trim()))},
    {id:'lines.measure',input:'lines',output:'json',purpose:'Measure line count and longest line in Unicode code points.',
      execute:input=>({lineCount:input.length,longestLine:input.reduce((longest,line)=>Math.max(longest,[...line].length),0)}),
      verify:(input,output)=>isDeepStrictEqual(output,{lineCount:input.length,longestLine:input.map(line=>Array.from(line).length).sort((a,b)=>b-a)[0]??0})},
  ];
  const binary=installedProbe(ffprobe);
  if(binary)skills.push({
    id:'subtitles.inspect',input:'text',output:'json',purpose:'Inspect SubRip subtitle codec and every cue start/end using installed FFprobe.',
    execute:(input,signal)=>probe(input,binary,signal),
    verify:(input,output)=>isDeepStrictEqual(output,{codec:'subrip',cues:expectedSubtitles(input)}),
  });
  const catalog=new Map(skills.map(skill=>[skill.id,skill]));
  for(const skill of extensions) {
    if(!skill||typeof skill.id!=='string'||!skill.id.trim()||catalog.has(skill.id)
      ||typeof skill.input!=='string'||typeof skill.output!=='string'||typeof skill.purpose!=='string'
      ||typeof skill.execute!=='function'||typeof skill.verify!=='function'||skill.idempotent!==true)throw Error('Invalid host workflow operation');
    catalog.set(skill.id,skill);
  }
  return catalog;
}

function workflowSteps(job,catalog) {
  if(!Array.isArray(job.steps)||!job.steps.length||job.steps.length>16)throw Error('Workflow requires 1–16 operations');
  let input='text';
  const operations=job.steps.map(id=>{
    const skill=catalog.get(id);
    if(!skill||skill.input!==input)throw Error('Unavailable or incompatible workflow operation: '+String(id).slice(0,80));
    input=skill.output;
    return skill;
  });
  return operations;
}

function compileWorkflow(job,catalog) {
  const operations=workflowSteps(job,catalog);
  const kind=operations.at(-1).output==='text'?'edit':'workflow';
  const source={id:'source',routes:[{skill:'source.read',input:{path:job.source,format:'text'}}]};
  const transforms=operations.map((skill,i)=>({id:'operation'+i,routes:[{
    skill:skill.id,input:{value:{$step:i===0?'source':'operation'+(i-1)},fromSource:i===0},
  }]}));
  const last=transforms.at(-1).id;
  const publish={id:'publish',routes:[{skill:'artifact.publish',input:{path:job.output,kind,value:{$step:last}}}]};
  const value=input=>input.fromSource?input.value.data:input.value;
  return {
    planner:()=>({steps:[source,...transforms,publish]}),
    skills:[...new Map(operations.map(skill=>[skill.id,skill])).values()].map(skill=>({id:skill.id,idempotent:true,
      execute:(input,{signal})=>skill.execute(value(input),signal),
      verify:({input,result})=>skill.verify(value(input),result),
    })),
    accept:({phase,results,proposedArtifact,artifacts})=>{
      if(phase==='before-publication')return proposedArtifact.path===job.output&&proposedArtifact.kind===kind&&isDeepStrictEqual(proposedArtifact.value,results[last]);
      return artifacts.length===1&&artifacts[0].path===fs.realpathSync(job.output);
    },
  };
}

function describeWorkflow(catalog) {
  return [...catalog.values()].map(({id,input,output,purpose})=>({id,input,output,purpose}));
}

module.exports={createWorkflowCatalog,workflowSteps,compileWorkflow,describeWorkflow};
