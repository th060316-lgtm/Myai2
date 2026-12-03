export function discover(api,list){
 const prs=list("pulls?state=all&per_page=100");
 const rows=[], rejected=[], cache=new Map();
 const parent=(body,label)=>{const m=[...String(body??"").matchAll(new RegExp("^"+label+": #([1-9][0-9]*)[ \\t]*$","gm"))];if(m.length!==1||!Number.isSafeInteger(Number(m[0][1])))throw Error("Invalid "+label);return Number(m[0][1]);};
 const read=p=>{if(!cache.has(p))cache.set(p,api(p));return cache.get(p);};
 const children=p=>{const k="issues/"+p+"/sub_issues";if(!cache.has(k))cache.set(k,list(k));return cache.get(k);};
 for(const pr of prs){
  try{
   const m=pr.number,l=parent(pr.body,"Parent-Long-term"),lt=read("issues/"+l),p=parent(lt.body,"Parent-Project"),project=read("issues/"+p);
   if(new Set([p,l,m]).size!==3||lt.pull_request||project.pull_request||lt.number!==l||project.number!==p||!children(p).some(x=>x.number===l))throw Error("Unverified native hierarchy");
   const live=pr.state==="open"&&lt.state==="open"&&project.state==="open";
   const media=[];
   for(const c of list("issues/"+m+"/comments?per_page=100")){
    if(!/^## Medium:/m.test(c.body??""))continue;
    try{
     if(parent(c.body,"Parent-Major")!==m)throw Error("Medium parent mismatch");
     const status=[...c.body.matchAll(/^Status: ([A-Z_]+)[ \t]*\r?$/gm)];
     if(status.length!==1)throw Error("Invalid Medium status");
     const contracts=[...c.body.matchAll(/```myai-task[ \t]*\r?\n([\s\S]*?)\r?\n```/g)];
     let executable=false;
     if(contracts.length===1){const t=JSON.parse(contracts[0][1]);executable=typeof t.goal==="string"&&!!t.goal.trim()&&Array.isArray(t.rows)&&!!t.expected&&typeof t.expected==="object";}
     media.push({id:c.id,status:status[0][1],title:c.body.match(/^## Medium:\s*(.*)$/m)?.[1],executable:live&&status[0][1]==="ACTIVE"&&executable});
    }catch(e){rejected.push({major:m,medium:c.id,reason:String(e.message)});}
   }
   rows.push({project:p,longTerm:l,major:m,title:pr.title,state:pr.state,live,media});
  }catch(e){rejected.push({major:pr.number,reason:String(e.message)});}
 }
 rows.sort((a,b)=>a.project-b.project||a.longTerm-b.longTerm||a.major-b.major);
 return {rows,rejected};
}
export function choose(catalog,major,medium){
 if(major!==undefined&&(!Number.isSafeInteger(major)||major<1))throw Error("Invalid Major");
 if(medium!==undefined&&(!Number.isSafeInteger(medium)||medium<1||major===undefined))throw Error("Medium requires Major");
 const candidates=catalog.rows.flatMap(r=>r.media.filter(m=>m.executable).map(m=>({major:r.major,medium:m.id,project:r.project,longTerm:r.longTerm}))).filter(x=>(major===undefined||x.major===major)&&(medium===undefined||x.medium===medium));
 if(candidates.length===1)return candidates[0];
 return {status:candidates.length?"SELECT_CANDIDATE":"NO_EXECUTABLE_MEDIUM",candidates};
}
