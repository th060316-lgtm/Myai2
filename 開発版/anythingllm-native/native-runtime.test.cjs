'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const {createNativeRuntime}=require('./native-runtime.cjs');
const {patchStream}=require('./prepare-overlay.cjs');
const scope={workspaceId:17,threadId:2,userId:9};
const runtime=createNativeRuntime({loadReconcile:()=>import('../reconcile-core.mjs')});
const rows=[{id:'a',amount:18},{id:'c',amount:7}], referenceRows=[{id:'a',amount:20},{id:'b',amount:5}];
const input={rows,referenceRows,keyField:'id',compareFields:['amount']};
const cmd=(operation,payload)=>'/myai2 '+operation+' '+JSON.stringify(payload);
test('ordinary chat is untouched',async()=>assert.equal(await runtime.handle('normal chat',scope),null));
test('explicit help and unknown command',async()=>{assert.equal((await runtime.handle('/myai2',scope)).status,'INFO');assert.equal((await runtime.handle('/myai2 run {}',scope)).status,'FAILED');});
test('real legacy reconciliation with independent expected result',async()=>{const out=await runtime.handle(cmd('reconcile',input),scope);assert.equal(out.status,'VERIFIED_OPERATION');assert.deepEqual(out.result,{missing:['b'],unexpected:['c'],changed:[{id:'a',field:'amount',reference:20,actual:18}]});assert.equal(out.evidence.verified,true);});
test('workspace identity comes from host scope',async()=>{const out=await runtime.handle(cmd('reconcile',{...input,workspaceId:999,userId:888}),scope);assert.deepEqual(out.evidence.scope,scope);});
test('missing scope fails',async()=>assert.equal((await runtime.handle(cmd('reconcile',input),{})).status,'FAILED'));
test('duplicate IDs fail',async()=>assert.equal((await runtime.handle(cmd('reconcile',{...input,rows:[rows[0],rows[0]]}),scope)).status,'FAILED'));
test('false success from operation fails independent comparison',async()=>{const r=createNativeRuntime({loadReconcile:async()=>({recordReconcile:()=>({pass:true,result:{missing:[],unexpected:[],changed:[]}})})});assert.equal((await r.handle(cmd('reconcile',input),scope)).status,'VERIFICATION_FAILED');});
test('invalid JSON fails',async()=>assert.equal((await runtime.handle('/myai2 reconcile {',scope)).status,'FAILED'));
test('document adapter checks genuine source spans (injected fixture)',async()=>{const r=createNativeRuntime({loadDocument:async()=>({qaOverDocument:()=>({quotes:[{start:0,end:2,quote:'資料'}],answer:'資料',answerBasis:'EXTRACTIVE_FROM_SOURCE'})})});assert.equal((await r.handle(cmd('document',{text:'資料です。',question:'資料'}),scope)).status,'VERIFIED_OPERATION');});
test('fabricated document quote is rejected (injected fixture)',async()=>{const r=createNativeRuntime({loadDocument:async()=>({qaOverDocument:()=>({quotes:[{start:0,end:2,quote:'虚偽'}],answer:'虚偽'})})});assert.equal((await r.handle(cmd('document',{text:'資料です。',question:'資料'}),scope)).status,'VERIFICATION_FAILED');});
test('unsupported upstream blob is refused',()=>assert.throws(()=>patchStream('not upstream'),/Unsupported/));

test('explicit read-only host policy is optional and does not inherit execution roots',async()=>{
 const open=createNativeRuntime();assert.equal((await open.handle('/myai2 help',scope)).status,'INFO');
 const denied=createNativeRuntime({getPolicy:()=>({enabled:false})});assert.equal((await denied.handle('/myai2 help',scope)).status,'FAILED');
 const user=createNativeRuntime({getPolicy:()=>({userIds:[999]})});assert.equal((await user.handle('/myai2 help',scope)).status,'FAILED');
});
