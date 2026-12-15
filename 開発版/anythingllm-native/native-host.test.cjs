'use strict';
const test=require('node:test');const assert=require('node:assert/strict');const http=require('node:http');const {once}=require('node:events');
const {runLocalJSON,localCapabilities}=require('./native-host.cjs');
const {wrapCandidateConnector}=require('./native-host.cjs');
const fs=require('node:fs'),os=require('node:os'),path=require('node:path'),{createHash}=require('node:crypto');
test('installed-local JSON adapter and separate reader/verifier transport (fixture model, not cognition)',async t=>{
 let calls=0;const server=http.createServer(async(req,res)=>{let raw='';for await(const chunk of req)raw+=chunk;res.setHeader('content-type','application/json');if(req.url==='/api/tags')return res.end(JSON.stringify({models:[{name:'qwen3:fixture',digest:'fixture-only',size:1}]}));if(req.url==='/api/show')return res.end(JSON.stringify({details:{family:'qwen3'},model_info:{'qwen3.context_length':4096}}));if(req.url==='/api/chat'){calls++;const body=JSON.parse(raw),system=body.messages[0].content;const output=system.startsWith('Read source')?[]:system.startsWith('Separately verify')?{status:'UNKNOWN',reason:'fixture has no semantic model'}:system.startsWith('Verify independently')?{fit:false,reason:'fixture denies intent'}:{ok:true};return res.end(JSON.stringify({message:{content:JSON.stringify(output)},done:true}));}res.statusCode=404;res.end('{}');});server.listen(0,'127.0.0.1');await once(server,'listening');t.after(()=>{server.closeAllConnections();server.close();});const model={id:'qwen3:fixture',endpoint:'http://127.0.0.1:'+server.address().port};
 assert.deepEqual(await runLocalJSON(model,'JSON',{}),{ok:true});const cap=localCapabilities({config:{semanticModels:{reader:model,verifier:model},intentVerifierModel:model}});assert.notEqual(cap.corpusReaderId,cap.corpusVerifierId);assert.deepEqual(await cap.corpusReader({}),[]);assert.equal((await cap.corpusVerifier({})).status,'UNKNOWN');assert.equal(await cap.verifyIntent({}),false);assert.equal(calls,4);
 await assert.rejects(runLocalJSON({...model,id:'gpt-4o'},'JSON',{}),/unavailable/);assert.equal(calls,4,'cloud ID cannot reach transport');
});
test('missing host model configuration creates no verifier claims',()=>{assert.deepEqual(localCapabilities({config:{}}),{});});
test('selected candidate wraps upstream context; unset, unauthorized and tampered candidates fall through',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-host-candidate-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const base=path.join(root,'base'),adapter=path.join(root,'adapter'),file=path.join(root,'config.json');fs.mkdirSync(base);fs.mkdirSync(adapter);
 fs.writeFileSync(path.join(base,'base.safetensors'),'base');fs.writeFileSync(path.join(adapter,'adapter_model.safetensors'),'adapter');
 const digest=p=>createHash('sha256').update(fs.readFileSync(p)).digest('hex');
 fs.writeFileSync(path.join(adapter,'myai2-distillation.json'),JSON.stringify({status:'ADAPTER_CANDIDATE',base,rightsAcknowledgement:'reviewed',sourceHashes:{'base.safetensors':digest(path.join(base,'base.safetensors'))},outputHashes:{'adapter_model.safetensors':digest(path.join(adapter,'adapter_model.safetensors'))},datasetHashes:{train:'a'.repeat(64)}}));
 const entry={id:'candidate',basePath:base,adapterPath:adapter,rightsRef:'reviewed',runtime:'peft-local'};
 const cfg={workspaces:{17:{userIds:[9],allowedRoots:[root],localCandidates:{enabled:true,chatEnabled:true,selectedId:'candidate',entries:[entry],python:process.execPath,contextTokens:1024}}}};
 const previous=process.env.MYAI2_NATIVE_CONFIG;process.env.MYAI2_NATIVE_CONFIG=file;t.after(()=>{if(previous===undefined)delete process.env.MYAI2_NATIVE_CONFIG;else process.env.MYAI2_NATIVE_CONFIG=previous;});
 fs.writeFileSync(file,JSON.stringify(cfg));const upstream={promptWindowLimit:()=>2048,compressMessages:async x=>[{role:'user',content:x.userPrompt}]};
 const wrapped=await wrapCandidateConnector(upstream,{workspaceId:17,userId:9});assert.notEqual(wrapped,upstream);assert.equal(wrapped.promptWindowLimit(),1024);assert.deepEqual(await wrapped.compressMessages({userPrompt:'history'}),[{role:'user',content:'history'}]);
 assert.equal(await wrapCandidateConnector(upstream,{workspaceId:17,userId:8}),upstream);
 cfg.workspaces[17].localCandidates.enabled=false;fs.writeFileSync(file,JSON.stringify(cfg));assert.equal(await wrapCandidateConnector(upstream,{workspaceId:17,userId:9}),upstream);
 cfg.workspaces[17].localCandidates.enabled=true;fs.writeFileSync(path.join(adapter,'adapter_model.safetensors'),'tamper');fs.writeFileSync(file,JSON.stringify(cfg));assert.equal(await wrapCandidateConnector(upstream,{workspaceId:17,userId:9}),upstream);
});
