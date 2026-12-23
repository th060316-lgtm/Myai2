import { reconcileGuide } from "./reconcile-core.mjs";
import { columnGuide, diagnosePlan } from "./language-core.mjs";
import {getParent,checkProjectDeclaration,resolveProjectVision} from "./goal-hierarchy.mjs";
export {getParent};

export function validTask(task){
 return typeof task?.goal==='string'&&!!task.goal.trim()&&(task.kind==='capability' ? Array.isArray(task.operations)&&task.operations.length>0&&task.operations.every(x=>typeof x==='string'&&/^[a-zA-Z0-9_.-]+$/.test(x))&&new Set(task.operations).size===task.operations.length : Array.isArray(task.rows)&&!!task.expected&&typeof task.expected==='object');
}
export function collect(api,list,major,medium){
  const pr=api("pulls/"+major);
  if(pr.state!=="open"||pr.number!==major)throw Error("Major is not an open matching PR");
  const l=getParent(pr.body,"Parent-Long-term"), lt=api("issues/"+l);
  if(lt.pull_request||lt.state!=="open"||lt.number!==l)throw Error("Invalid Long-term");
  const p=getParent(lt.body,"Parent-Project"), project=api("issues/"+p);
  checkProjectDeclaration(pr.body,p);
  if(p===l||p===major||l===major||project.pull_request||project.state!=="open"||project.number!==p)throw Error("Invalid Project");
  const vision=resolveProjectVision(project,api,list,[l,major]);
  if(vision&&vision.state!=="open")throw Error("Vision is not open");
  const linked=list("issues/"+p+"/sub_issues").some(x=>x.number===l);
  const active=list("issues/"+major+"/comments").filter(x=>(medium===undefined||x.id===medium)&&/^## Medium:/m.test(x.body)&&/^Status: ACTIVE[ \t]*$/m.test(x.body)&&x.body.includes("```myai-task"));
  if(active.length!==1)throw Error("Expected one active executable Medium for this scenario");
  const m=active[0];
  if(getParent(m.body,"Parent-Major")!==major)throw Error("Medium parent mismatch");
  const matches=[...m.body.matchAll(/```myai-task[ \t]*\r?\n([\s\S]*?)\r?\n```/g)];
  if(matches.length!==1)throw Error("Expected one task contract");
  const task=JSON.parse(matches[0][1]);
  if(!validTask(task))throw Error("Invalid task");
  return {ids:{...(vision?{vision:vision.number}:{}),project:p,longTerm:l,major,medium:m.id},linked,head:pr.head.sha,source:{...(vision?{vision:vision.body}:{}),project:project.body,longTerm:lt.body,major:pr.body,medium:m.body},task};
}

export function publicContext(s,hash){
 if(s.task.kind==='capability')return {ids:s.ids,nativeParentVerified:s.linked,head:s.head,snapshot:hash(JSON.stringify(s)),...s.source,task:{goal:s.task.goal,kind:s.task.kind,operations:s.task.operations},availableActions:s.task.operations.map(action=>({action}))};
  return {ids:s.ids,nativeParentVerified:s.linked,head:s.head,snapshot:hash(JSON.stringify(s)),...(s.source.vision?{vision:s.source.vision}:{}),project:s.source.project,longTerm:s.source.longTerm,major:s.source.major,medium:s.source.medium.replace(/```myai-task[ \t]*\r?\n[\s\S]*?\r?\n```/g,"[Task contract: expected result retained by verifier]"),task:{goal:s.task.goal,rows:s.task.rows,columns:columnGuide(s.task.rows),...(Array.isArray(s.task.referenceRows)?{referenceRows:s.task.referenceRows,reconcile:reconcileGuide(s.task.rows,s.task.referenceRows)}:{})},availableActions:[{action:"group_sum",description:"Sum a numeric field grouped by a text field"},{action:"group_count",description:"Count rows grouped by a text field"},...(Array.isArray(s.task.referenceRows)?[{action:"record_reconcile",description:"Compare observed rows with referenceRows using keyField and compareFields; missing, unexpected, changed"}]:[])]};
}

export function assess(s,candidates,execute){
  if(!Array.isArray(candidates)||candidates.length===0||candidates.length>12)throw Error("Provide 1 to 12 candidates for this initial scenario");
  const results=candidates.map((c,i)=>{
    try{
      if(!c||typeof c.goalContribution!=="string"||!c.goalContribution.trim())throw Error("Explain the contribution to the parent goal");
      const diagnostic=c.action==='record_reconcile'?{valid:true}:diagnosePlan(s.task.rows,c);
      if(!diagnostic.valid)return {index:i,matched:false,error:"Invalid tool argument; revise using actual column names",diagnostic};
      const out=execute(s.task,c);
      return {index:i,plan:{action:c.action,...(c.action==='record_reconcile'?{keyField:c.keyField,compareFields:c.compareFields}:{group:c.group,value:c.value??null}),reason:c.reason,goalContribution:c.goalContribution},actual:out.result,matched:out.pass===true};
    }catch(e){return {index:i,matched:false,error:String(e.message)};}
  });
  const selected=results.find(x=>x.matched)??null;
  return {results,selected,verifiedTask:!!selected,verifiedHierarchy:s.linked===true,status:selected?(s.linked?"TASK_AND_HIERARCHY_VERIFIED":"TASK_ONLY_PARENT_UNVERIFIED"):"NOT_ACCEPTED"};
}

export function makeDispatcher(tools,handlers){
  const versions=["2024-11-05","2025-03-26","2025-06-18","2025-11-25"];
  return async function dispatch(req){
    const id=req?.id;
    if(id===undefined)return undefined;
    const response={jsonrpc:"2.0",id};
    if(req.jsonrpc!=="2.0"||typeof req.method!=="string")return {...response,error:{code:-32600,message:"Invalid request"}};
    if(req.method==="initialize")return {...response,result:{protocolVersion:versions.includes(req.params?.protocolVersion)?req.params.protocolVersion:"2025-06-18",capabilities:{tools:{}},serverInfo:{name:"myai2-goal-engine",version:"0.1.0"},instructions:"Get current context first, compare alternatives when useful, execute against evidence, then record the result. Do not treat an unverified task as complete."}};
    if(req.method==="ping")return {...response,result:{}};
    if(req.method==="tools/list")return {...response,result:{tools}};
    if(req.method==="tools/call"){
      try{
        const name=req.params?.name;
        if(!Object.hasOwn(handlers,name))throw Error("Unknown tool");
        const value=await handlers[name](req.params?.arguments??{});
        return {...response,result:{content:[{type:"text",text:JSON.stringify(value)}]}};
      }catch(e){return {...response,result:{isError:true,content:[{type:"text",text:String(e.message)}]}};}
    }
    return {...response,error:{code:-32601,message:"Method not found"}};
  };
}

export function buildConfig(existing,entry){
  if(!existing||typeof existing!=="object"||Array.isArray(existing))throw Error("Invalid MCP config");
  if(existing.mcpServers!==undefined&&(!existing.mcpServers||typeof existing.mcpServers!=="object"||Array.isArray(existing.mcpServers)))throw Error("Invalid mcpServers");
  return {...existing,mcpServers:{...(existing.mcpServers??{}),myai2:entry}};
}
