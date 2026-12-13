'use strict';
const {createHash} = require('node:crypto');
const path=require('node:path');
const fs=require('node:fs');
const {pathToFileURL}=require('node:url');
const root=fs.existsSync(path.join(__dirname,'core.mjs'))?__dirname:path.join(__dirname,'..');
const asset=name=>import(pathToFileURL(path.join(root,name)).href);
const PREFIX = '/myai2';
const MAX_BYTES = 1024 * 1024; // Initial command transport limit, not model capacity.
function digest(value) { return createHash('sha256').update(JSON.stringify(value)).digest('hex'); }
function parse(message) {
  if (typeof message !== 'string' || !(message === PREFIX || message.startsWith(PREFIX + ' '))) return null;
  const tail = message.slice(PREFIX.length).trim();
  if (!tail || tail === 'help') return {operation:'help'};
  const match = /^(reconcile|document)\s+([\s\S]+)$/.exec(tail);
  if (!match) throw Error('Use /myai2 help, reconcile JSON, or document JSON.');
  if (Buffer.byteLength(match[2]) > MAX_BYTES) throw Error('Initial command payload exceeds 1 MiB.');
  const input = JSON.parse(match[2]);
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw Error('JSON object required.');
  return {operation:match[1],input};
}
function requireText(value, name) {
  if (typeof value !== 'string' || !value.trim()) throw Error(name + ' is required.');
  return value;
}
function reconcileExpected(rows, refs, key, fields) {
  if (![rows, refs, fields].every(Array.isArray) || !fields.length || fields.some(f=>typeof f!=='string' || !f.trim() || f===key) || new Set(fields).size!==fields.length) throw Error('Invalid columns or rows.');
  const index = list => {
    const map = new Map();
    for (const row of list) {
      if (!row || typeof row!=='object' || Array.isArray(row) || !Object.hasOwn(row,key) || typeof row[key]!=='string' || !row[key].trim() || map.has(row[key])) throw Error('Invalid or duplicate ID.');
      for(const f of fields) if(!Object.hasOwn(row,f) || !(row[f]===null || typeof row[f]==='string' || typeof row[f]==='boolean' || Number.isFinite(row[f]))) throw Error('Invalid compare field.');
      map.set(row[key], row);
    }
    return map;
  };
  const a=index(rows), b=index(refs);
  const missing=[], unexpected=[], changed=[];
  for(const [id,ref] of b) {
    if(!a.has(id)) {missing.push(id); continue;}
    for(const field of fields) if(ref[field]!==a.get(id)[field]) changed.push({id,field,reference:ref[field],actual:a.get(id)[field]});
  }
  for(const id of a.keys()) if(!b.has(id)) unexpected.push(id);
  return {missing,unexpected,changed};
}
function createNativeRuntime({getPolicy,loadReconcile=()=>asset('reconcile-core.mjs'),loadDocument=()=>asset('document-core.mjs')}={}) {
  async function handle(message, scope) {
    // Only the validated chat handler supplies scope; JSON cannot select another workspace/user.
    if (typeof message !== 'string' || !(message === PREFIX || message.startsWith(PREFIX+' '))) return null;
    try {
      if (scope?.workspaceId == null) throw Error('Validated workspace required.');
      const cmd = parse(message);
      const policy=getPolicy?await getPolicy(scope):null;
      // Legacy operations only inspect supplied JSON. An explicit host policy can
      // restrict them without making natural-execution configuration mandatory.
      if(policy?.enabled===false || (Array.isArray(policy?.userIds)&&!policy.userIds.includes(scope.userId??null)))throw Error('Explicit internal operation denied by host policy');
      if (cmd.operation==='help') return {handled:true,status:'INFO',operation:'help',result:{commands:['/myai2 reconcile {"rows":[],"referenceRows":[],"keyField":"id","compareFields":["amount"]}','/myai2 document {"text":"source text","question":"query"}'],note:'Internal read-only operations; not autonomous task completion.'}};
      const input=cmd.input;
      let result, verified, basis;
      if(cmd.operation==='reconcile') {
        const keyField=requireText(input.keyField,'keyField'), compareFields=input.compareFields;
        const expected=reconcileExpected(input.rows,input.referenceRows,keyField,compareFields);
        const {recordReconcile}=await loadReconcile();
        const out=recordReconcile({goal:'Compare records',rows:input.rows,referenceRows:input.referenceRows,expected},{action:'record_reconcile',keyField,compareFields,reason:'Direct internal reconciliation',goalContribution:'Compare supplied records'});
        result=out.result;
        // Compare independently calculated result, not a model or module assertion.
        const normalize=x=>({missing:[...x.missing].sort(),unexpected:[...x.unexpected].sort(),changed:[...x.changed].sort((a,b)=>JSON.stringify([a.id,a.field]) < JSON.stringify([b.id,b.field]) ? -1 : JSON.stringify([a.id,a.field]) > JSON.stringify([b.id,b.field]) ? 1 : 0)});
        verified=out.pass===true && digest(normalize(result))===digest(normalize(expected));
        basis='independent record comparison';
      } else {
        const text=requireText(input.text,'text'), question=requireText(input.question,'question');
        const {qaOverDocument}=await loadDocument();
        result=qaOverDocument(text,question,{topN:3});
        const chars=Array.from(text);
        verified=Array.isArray(result.quotes) && result.quotes.every(q=>Number.isSafeInteger(q.start)&&Number.isSafeInteger(q.end)&&q.start>=0&&q.end>q.start&&q.end<=chars.length&&chars.slice(q.start,q.end).join('')===q.quote) && (result.quotes.length>0 ? result.answer===result.quotes.map(q=>q.quote).join(' … ') : result.answer===null && result.answerBasis==='NO_SOURCE_MATCH');
        basis='source span integrity, not semantic answer correctness';
      }
      return {handled:true,status:verified?'VERIFIED_OPERATION':'VERIFICATION_FAILED',operation:cmd.operation,result,evidence:{basis,inputDigest:digest(input),resultDigest:digest(result),scope:{workspaceId:scope.workspaceId,threadId:scope.threadId??null,userId:scope.userId??null},verified}};
    } catch (error) { return {handled:true,status:'FAILED',error:String(error.message).slice(0,400)}; }
  }
  return {handle};
}
const runtime=createNativeRuntime();
module.exports={createNativeRuntime,handleMyai2:runtime.handle};
