// Strict, transport-independent parent resolution for old and current Myai2 records.
function lines(body) {
  let fence=null;
  return String(body??"").split(/\r?\n/).filter(line=>{
    const m=line.match(/^\s*([`~]{3,})/);
    if(m){if(!fence)fence=m[1];else if(m[1][0]===fence[0]&&m[1].length>=fence.length)fence=null;return false;}
    return !fence;
  });
}
function id(s){const n=Number(s);if(!Number.isSafeInteger(n)||n<1)throw Error("Invalid parent ID");return n;}
export function majorParents(body){
  const english=[],japanese=[];
  for(const line of lines(body)){
    if(/^Parent-Long-term\s*:/i.test(line)){
      const m=/^Parent-Long-term: #([1-9]\d*)[ \t]*$/.exec(line);
      if(!m)throw Error("Invalid Parent-Long-term declaration");english.push(id(m[1]));
    }
    if(/^直属親[：:]/.test(line)){
      const m=/^直属親[：:] ?#([1-9]\d*)（Project #([1-9]\d*)）。(?: ?横断依存は親子関係ではない。)?[ \t]*$/.exec(line);
      if(!m)throw Error("Invalid current Major parent declaration");japanese.push({longTerm:id(m[1]),project:id(m[2])});
    }
  }
  if(english.length>1||japanese.length>1||(!english.length&&!japanese.length))throw Error("Exactly one unambiguous Major parent required");
  if(english.length&&japanese.length&&english[0]!==japanese[0].longTerm)throw Error("Conflicting Major parent declarations");
  return {longTerm:english[0]??japanese[0].longTerm,project:japanese[0]?.project??null};
}
export function getParent(body,label){
  if(label==="Parent-Long-term")return majorParents(body).longTerm;
  if(!["Parent-Vision","Parent-Project","Parent-Major"].includes(label))throw Error("Unknown parent label");
  const candidates=lines(body).filter(l=>l.startsWith(label+":"));
  if(candidates.length!==1)throw Error("Exactly one "+label+" required");
  const match=new RegExp("^"+label+": #([1-9][0-9]*)[ \\t]*$").exec(candidates[0]);
  if(!match)throw Error("Invalid "+label);return id(match[1]);
}
export function checkProjectDeclaration(majorBody,project){
  const stated=majorParents(majorBody).project;
  if(stated!==null&&stated!==project)throw Error("Major Project declaration conflicts with Long-term parent");
}

export function resolveProjectVision(project, api, list, descendants = []) {
  const declared = lines(project.body).some(line => /^Parent-Vision\s*:/i.test(line));
  if (!declared) return null;
  const number = getParent(project.body, "Parent-Vision");
  if (number === project.number || descendants.includes(number)) throw Error("Vision cycle in goal hierarchy");
  const vision = api("issues/" + number);
  if (vision?.pull_request || vision?.number !== number || typeof vision.body !== "string") {
    throw Error("Invalid Vision");
  }
  if (!list("issues/" + number + "/sub_issues").some(child => child.number === project.number)) {
    throw Error("Unverified native Vision relationship");
  }
  return vision;
}
