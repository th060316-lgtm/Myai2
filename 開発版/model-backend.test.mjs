// model-backend.test.mjs — MiniMax-owned
// The router is exercised with an injected fetch. No network traffic leaves
// the process and no real model is contacted.
import assert from "node:assert/strict";
import { createLocalModelRouter, classifyModelId, isLoopbackEndpoint, ROUTER_VERSION } from "./model-backend.mjs";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

let checks = 0;
const ok = (c, m) => { assert.ok(c, m); checks++; };

// ------------------------------------------------------------- helpers
{
  ok(isLoopbackEndpoint("http://127.0.0.1:11434"), "127.0.0.1 is loopback");
  ok(isLoopbackEndpoint("http://localhost:1234"), "localhost is loopback");
  ok(!isLoopbackEndpoint("https://api.openai.com"), "a public endpoint is not loopback");
  ok(!isLoopbackEndpoint("http://192.168.1.10:11434"), "a LAN endpoint is not loopback");
  ok(!isLoopbackEndpoint("not a url"), "a malformed endpoint is not loopback");
  ok(classifyModelId("gpt-4o-mini") === "CLOUD_ONLY", "a chatgpt family id is cloud only");
  ok(classifyModelId("claude-3") === "CLOUD_ONLY", "a claude id is cloud only");
  ok(classifyModelId("qwen3:4b") === "LOCAL_FAMILY", "a qwen id is a local family");
  ok(classifyModelId("llama3.2:3b") === "LOCAL_FAMILY", "a llama id is a local family");
  ok(classifyModelId("mystery-model") === "UNKNOWN", "an unknown id stays unknown");
}

// ------------------------------------------- no endpoint: honest reporting
{
  const router = createLocalModelRouter({
    config:{backends:[{id:"ollama", endpoint:"http://127.0.0.1:11434", protocol:"ollama"}]},
    fetch: async () => { throw new Error("connection refused"); },
    timeoutMs:1000
  });
  const inv = await router.listModels();
  ok(inv.status === "UNVERIFIED", "an unreachable backend is reported as unverified");
  ok(inv.localModelCount === 0, "no model is invented");
  ok(inv.backends[0].reachable === false, "the backend is marked unreachable");
  ok(inv.unresolved.length === 1, "the reason is unresolved");
  ok(inv.evidence.every(e => e.kind === "host_measurement"), "inventory evidence is measurement only");
}

// --------------------------------------------- injected ollama inventory
{
  const calls = [];
  const fakeFetch = async (url, opts) => {
    calls.push({url, method:opts?.method});
    const body = url.endsWith("/api/tags")
      ? {models:[{name:"qwen3:4b", digest:"sha256:abc123", size:2600000000}]}
      : {model:"qwen3:4b", done:true,
         details:{family:"qwen3", parameter_size:"4.0B", quantization_level:"Q4_K_M", families:["qwen3"]},
         model_info:{"qwen3.context_length":40960, "qwen3.block_count":36},
         template:"{{ .System }} {{ .Prompt }}",
         message:{content:"回答"}, prompt_eval_count:12, eval_count:5, done_reason:"stop"};
    return {ok:true, status:200, json:async () => body};
  };
  const router = createLocalModelRouter({
    config:{backends:[{id:"ollama", endpoint:"http://127.0.0.1:11434", protocol:"ollama"}]},
    fetch: fakeFetch
  });
  const inv = await router.listModels();
  ok(inv.status === "SUCCEEDED", "a reachable backend is reported");
  ok(inv.localModelCount === 1, "one local model is found");
  const m = inv.models[0];
  ok(m.id === "qwen3:4b" && m.digest === "sha256:abc123", "identity and digest are read");
  ok(m.contextLength === 40960, "the native context length is read from the model metadata");
  ok(m.contextLengthSource === "model_info.qwen3.context_length", "the context length source is recorded");
  ok(m.quantization === "Q4_K_M" && m.parameterSize === "4.0B", "quantization and size are read");
  ok(m.templatePresent === true && m.templateHash && m.templateHash.length === 64, "the chat template is hashed");
  ok(m.licenseStatus === "UNKNOWN_LOCAL_CARD_NOT_READ", "an unread licence is unknown, not assumed");
  ok(m.remote === false, "the model is local");
  ok(calls.every(c => c.url.startsWith("http://127.0.0.1:11434")), "only the configured loopback endpoint is contacted");

  // runModel through the same transport
  const res = await router.runModel({model:"qwen3:4b", messages:[{role:"user", content:"hi"}], options:{num_ctx:8192}});
  ok(res.status === "SUCCEEDED", "the model call succeeds");
  ok(res.message === "回答", "the model text is returned");
  ok(res.modelIdentity.resolvedModel === "qwen3:4b", "the resolved model identity is reported");
  ok(res.measurements.promptTokens === 12 && res.measurements.completionTokens === 5, "the token accounting is reported");
  ok(res.evidence.some(e => e.kind === "model_output"), "the model output is labelled");
  ok(res.evidence.some(e => e.kind === "host_verification"), "the host verification is labelled");
  ok(/not an independent tokenizer/.test(res.evidence.find(e => e.kind === "host_verification").statement),
    "prompt_eval_count is not presented as an independent tokenizer measurement");
}

// ------------------------------------------------------- cloud is refused
{
  let contacted = 0;
  const router = createLocalModelRouter({
    config:{backends:[{id:"ollama", endpoint:"http://127.0.0.1:11434", protocol:"ollama"}]},
    fetch: async () => { contacted++; return {ok:true, status:200, json:async () => ({})}; }
  });
  const res = await router.runModel({model:"gpt-4o", messages:[]});
  ok(res.status === "BLOCKED", "a cloud-only model is blocked");
  ok(contacted === 1, "only the local inventory is checked for an uninstalled model");
  ok(res.unresolved.length > 0, "the block explains itself");
  const res2 = await router.runModel({model:"qwen3:4b", backend:"openai-compatible", messages:[]});
  ok(res2.status === "FAILED", "an unregistered backend fails");
  const res3 = await router.runModel({model:"", messages:[]});
  ok(res3.status === "FAILED", "an empty model fails");
  ok(res3.error.includes("model"), "the failure names the model");
}

// -------------------------------------------------- remote endpoint refused
{
  let contacted = 0;
  const router = createLocalModelRouter({
    config:{backends:[{id:"remote", endpoint:"https://example.invalid/v1", protocol:"openai-compatible"}]},
    fetch: async () => { contacted++; return {ok:true, status:200, json:async () => ({})}; }
  });
  const inv = await router.listModels();
  ok(contacted === 0, "a remote endpoint is never contacted");
  ok(inv.backends[0].reachable === false, "the remote backend is reported unreachable");
  ok(inv.unresolved.some(u => /loopback/.test(u.reason)), "the reason explains the loopback policy");
  const res = await router.runModel({model:"qwen3:4b", backend:"remote", messages:[]});
  ok(res.status === "BLOCKED", "running against a remote backend is blocked");
}

// --------------------------------------- openai-compatible transport is honest
{
  const router = createLocalModelRouter({
    config:{backends:[{id:"openai-compatible", endpoint:"http://127.0.0.1:1234", protocol:"openai-compatible"}]},
    fetch: async () => ({ok:true, status:200, json:async () => ({data:[{id:"local-model"}]})})
  });
  const inv = await router.listModels();
  ok(inv.status === "SUCCEEDED", "an openai-compatible backend can be listed");
  ok(inv.models[0].contextLength === null, "an unknown context length stays null");
  ok(inv.models[0].contextLengthSource === null, "no context length source is invented");
  const res = await router.runModel({model:"local-model", messages:[]});
  ok(res.status === "UNVERIFIED", "the openai-compatible inference transport is not silently claimed");
  ok(/weight SHA-256/.test(res.unresolved[0]), "configured weight provenance is required");
}

// ------------------------------------------------------ no recursion
{
  const src = fs.readFileSync(path.join(path.dirname(fileURLToPath(import.meta.url)), "model-backend.mjs"), "utf8");
  ok(!/intelligence-provider/.test(src), "the router never imports the provider, so there is no recursive call");
  ok(typeof ROUTER_VERSION === "string", "the router reports its version");
}


{
  const schema={type:'object',required:['kind'],properties:{kind:{enum:['chat','work']}}};
  for(const protocol of ['ollama','openai-compatible']) {
    const bodies=[];
    const model='local-test-model';
    const router=createLocalModelRouter({
      responseSchema:schema,
      config:{backends:[{id:'local',protocol,endpoint:'http://127.0.0.1:11434',localModels:{
        [model]:{weightsSha256:'a'.repeat(64),licenseRef:'fixture'}
      }}]},
      fetch:async(url,options)=>{
        let payload;
        if(url.endsWith('/api/tags'))payload={models:[{name:model,size:1}]};
        else if(url.endsWith('/v1/models'))payload={data:[{id:model}]};
        else {
          bodies.push(JSON.parse(options.body));
          payload=protocol==='ollama'?{model,done:true,message:{content:'{"kind":"chat"}'}}:
            {model,choices:[{finish_reason:'stop',message:{content:'{"kind":"chat"}'}}]};
        }
        return {ok:true,status:200,json:async()=>payload};
      },
    });
    const result=await router.runModel({model,messages:[],responseSchema:{type:'string'}});
    ok(result.status==='SUCCEEDED',protocol+' accepts the fixture plan');
    const actual=protocol==='ollama'?bodies[0].format:bodies[0].response_format.json_schema.schema;
    assert.deepEqual(actual,schema,protocol+' uses the host schema instead of inference request data');
    checks++;
  }
}
console.log(checks + " model-backend inventory, cloud block, loopback policy and transport checks PASS");

{
 const calls=[];
 const router=createLocalModelRouter({config:{backends:[
   {id:"lan",endpoint:"http://192.168.1.10:1234/v1",protocol:"openai-compatible",allowPrivateLan:true,
    localModels:{"local-model":{weightsSha256:"a".repeat(64),licenseRef:"Reviewed local model card"}}},
   {id:"public",endpoint:"https://example.invalid",protocol:"openai-compatible",allowPrivateLan:true}
 ]},fetch:async (url,options)=>{
   calls.push(url);
   assert.equal(options.redirect,"error");
   return {ok:true,json:async()=>url.endsWith("/models")?{data:[{id:"local-model"}]}:
     {model:"local-model",choices:[{finish_reason:"stop",message:{content:"local response"}}],usage:{prompt_tokens:3,completion_tokens:2}}};
 }});
 const r=await router.runModel({backend:"lan",model:"local-model",messages:[],options:{num_predict:10}});
 assert.equal(r.status,"SUCCEEDED");
 assert.equal(r.measurements.completionTokens,2);
 assert.deepEqual(calls,["http://192.168.1.10:1234/v1/models","http://192.168.1.10:1234/v1/chat/completions"]);
 assert.equal((await router.runModel({backend:"public",model:"local-model",messages:[]})).status,"BLOCKED");
 assert.equal(calls.length,2);
}
