import test from 'node:test';
import assert from 'node:assert/strict';
import {createLocalModelRouter} from '../model-backend.mjs';
test('host profile reaches normal Ollama chat and unsupported profile blocks before network',async()=>{
 const calls=[];
 const router=createLocalModelRouter({
  config:{backends:[{id:'ollama',endpoint:'http://127.0.0.1:11434',protocol:'ollama'}]},
  nativeProfiles:{extended:{model:'qwen3:4b',optIn:true,numCtx:8192,numPredict:256}},
  fetch:async(url,init)=>{
    calls.push({url,body:init.body?JSON.parse(init.body):null});
    return {ok:true,json:async()=>url.endsWith('/tags')
      ? {models:[{name:'qwen3:4b',size:1,digest:'sha256:local'}]}
      : {model:'qwen3:4b',done:true,message:{content:'回答'},prompt_eval_count:123,eval_count:5}};
  }
 });
 const messages=[{role:'system',content:'rules'},{role:'user',content:'attached context'}];
 const result=await router.runModel({model:'qwen3:4b',messages,nativeProfileId:'extended'});
 assert.equal(result.status,'SUCCEEDED');
 assert.deepEqual(calls.at(-1).body.messages,messages);
 assert.equal(calls.at(-1).body.options.num_ctx,8192);
 assert.equal(result.evidence.find(e=>e.kind==='native_profile').readback,'UNKNOWN');
 const before=calls.length;
 assert.equal((await router.runModel({model:'qwen3:4b',nativeProfileId:'untrusted'})).status,'BLOCKED');
 assert.equal(calls.length,before);
});
