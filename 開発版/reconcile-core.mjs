export function reconcileGuide(rows,referenceRows){
 if(!Array.isArray(rows)||!Array.isArray(referenceRows))return null;
 const all=[...rows,...referenceRows];if(!all.length||!all.every(x=>x&&typeof x==="object"&&!Array.isArray(x)))return {keyFields:[],compareFields:[]};
 const common=Object.keys(all[0]).filter(k=>all.every(x=>Object.hasOwn(x,k)));
 const scalar=v=>v===null||typeof v==="string"||typeof v==="boolean"||Number.isFinite(v);
 return {keyFields:common.filter(k=>all.every(x=>typeof x[k]==="string"&&x[k].trim())&&[rows,referenceRows].every(a=>new Set(a.map(x=>x[k])).size===a.length)),compareFields:common.filter(k=>all.every(x=>scalar(x[k]))).sort()};
}

export function recordReconcile(task,plan){
 if(!task||!Array.isArray(task.rows)||!Array.isArray(task.referenceRows)||typeof task.goal!=="string"||!task.goal.trim())throw Error("Invalid reconciliation task");
 if(!plan||plan.action!=="record_reconcile"||typeof plan.reason!=="string"||!plan.reason.trim()||typeof plan.goalContribution!=="string"||!plan.goalContribution.trim())throw Error("Invalid reconciliation plan");
 const {keyField,compareFields}=plan;
 if(typeof keyField!=="string"||!keyField.trim()||!Array.isArray(compareFields)||!compareFields.length||compareFields.some(k=>typeof k!=="string"||!k.trim()||k===keyField)||new Set(compareFields).size!==compareFields.length)throw Error("Invalid keyField or compareFields");
 const scalar=v=>v===null||typeof v==="string"||typeof v==="boolean"||Number.isFinite(v);
 const index=rows=>{const m=new Map();for(const row of rows){if(!row||typeof row!=="object"||Array.isArray(row)||!Object.hasOwn(row,keyField)||typeof row[keyField]!=="string"||!row[keyField].trim()||m.has(row[keyField]))throw Error("Invalid or duplicate ID");for(const f of compareFields)if(!Object.hasOwn(row,f)||!scalar(row[f]))throw Error("Invalid compare column or value: "+f);m.set(row[keyField],row);}return m;};
 const a=index(task.rows),b=index(task.referenceRows);
 const missing=[...b.keys()].filter(k=>!a.has(k)).sort(),unexpected=[...a.keys()].filter(k=>!b.has(k)).sort(),changed=[];
 for(const id of [...b.keys()].filter(k=>a.has(k)).sort())for(const field of [...compareFields].sort())if(b.get(id)[field]!==a.get(id)[field])changed.push({id,field,reference:b.get(id)[field],actual:a.get(id)[field]});
 const e=task.expected, exact=(o,keys)=>o&&typeof o==="object"&&!Array.isArray(o)&&Object.keys(o).sort().join("\n")===[...keys].sort().join("\n");
 if(!exact(e,["missing","unexpected","changed"])||![e.missing,e.unexpected,e.changed].every(Array.isArray))throw Error("Invalid expected reconciliation");
 for(const arr of [e.missing,e.unexpected])if(arr.some(v=>typeof v!=="string"||!v.trim())||new Set(arr).size!==arr.length)throw Error("Invalid expected IDs");
 const seen=new Set();for(const c of e.changed){if(!exact(c,["id","field","reference","actual"])||typeof c.id!=="string"||!c.id.trim()||typeof c.field!=="string"||!c.field.trim()||!scalar(c.reference)||!scalar(c.actual))throw Error("Invalid expected change");const k=JSON.stringify([c.id,c.field]);if(seen.has(k))throw Error("Duplicate expected change");seen.add(k);}
 const pass=JSON.stringify(missing)===JSON.stringify([...e.missing].sort())&&JSON.stringify(unexpected)===JSON.stringify([...e.unexpected].sort())&&changed.length===e.changed.length&&changed.every(c=>e.changed.some(x=>x.id===c.id&&x.field===c.field&&x.reference===c.reference&&x.actual===c.actual));
 return {result:{missing,unexpected,changed},pass,expected:e};
}
