'use strict';
// A pinned, additive overlay. No installed application or source checkout is edited.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const BASE='fdd90e4cd13e93832163d8f8e08c8efa0f146d7f';
const ANCHOR='  if (isAgentChat) return;';
const IMPORT='const { handleMyai2Chat, wrapCandidateConnector } = require("../myai2/native-host.cjs");\n';
const HOOK=`
  const myai2Abort = new AbortController();
  const myai2OnClose = () => myai2Abort.abort();
  response.once?.("close", myai2OnClose);
  let myai2;
  try {
    myai2 = await handleMyai2Chat(message, {
      workspaceId: workspace.id, threadId: thread?.id ?? null, userId: user?.id ?? null,
    }, { requestId: uuid, signal: myai2Abort.signal });
  } finally {
    response.removeListener?.("close", myai2OnClose);
  }
  if (myai2Abort.signal.aborted) return;
  if (myai2) {
    const textResponse = JSON.stringify(myai2, null, 2);
    const saved = await WorkspaceChats.new({
      workspaceId: workspace.id, prompt: message,
      response: { text: textResponse, sources: [], type: chatMode, attachments },
      threadId: thread?.id || null, include: true, user,
    });
    if (!saved?.chat?.id) {
      writeResponseChunk(response, {
        uuid, type: "abort", close: true,
        error: "Internal result exists but chat persistence failed; inspect saved job before retrying.",
      });
      return;
    }
    writeResponseChunk(response, {
      uuid, type: "textResponseChunk", textResponse, sources: [], close: false,
    });
    writeResponseChunk(response, {
      uuid, type: "finalizeResponseStream", close: true, error: false, chatId: saved.chat.id,
    });
    return;
  }
`;
function blobSha(bytes){return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');}
function patchStream(source){
  if(blobSha(Buffer.from(source))!==BASE) throw Error('Unsupported stream.js blob; no overlay produced.');
  if(source.split(ANCHOR).length!==2) throw Error('Unexpected chat hook anchor.');
  const withHook=source.replace(ANCHOR,ANCHOR+'\n'+HOOK);
  const connector='  abortConnectorOnClientDisconnect(response, LLMConnector);';
  if(withHook.split(connector).length!==2)throw Error('Unexpected provider hook anchor');
  return IMPORT+withHook.replace('    connector: LLMConnector,','    connector: upstreamConnector,')
    .replace(connector,'  const LLMConnector = await wrapCandidateConnector(upstreamConnector, {workspaceId: workspace.id, threadId: thread?.id ?? null, userId: user?.id ?? null});\n'+connector);
}
function prepare(sourceRoot,outputRoot,assetRoot=path.join(__dirname,'..'),dependencies={}) {
  const source=path.resolve(sourceRoot),output=path.resolve(outputRoot);
  if(fs.existsSync(output)) throw Error('Output must not exist.');
  const patched=patchStream(fs.readFileSync(path.join(source,'server/utils/chats/stream.js'),'utf8'));
  const files=[['server/utils/chats/stream.js',Buffer.from(patched)]];
  const add=(name,file)=>{
    const destination='server/utils/myai2/'+name,bytes=fs.readFileSync(file);
    const existing=files.find(([rel])=>rel===destination);
    if(existing) {
      if(!existing[1].equals(bytes))throw Error('Conflicting internal dependency: '+name);
      return;
    }
    files.push([destination,bytes]);
  };
  for(const name of ['native-runtime.cjs','native-service.cjs','native-host.cjs']) add(name,path.join(__dirname,name));
  add('process-lease.cjs',path.join(assetRoot,'process-lease.cjs'));
  add('model-distill.py',path.join(assetRoot,'model-distill.py'));
  // Include source modules (not tests/fixtures/MCP entry points) through their local import closure.
  const roots={...Object.fromEntries(['work-executor.mjs'].map(n=>[n,dependencies.executionRoot??assetRoot])),...Object.fromEntries(['corpus-core.mjs','document-core.mjs'].map(n=>[n,dependencies.documentRoot??assetRoot]))};
  const seen=new Set();
  function include(name) {
    if(seen.has(name)) return; seen.add(name);
    if(path.basename(name)!==name) throw Error('Only flat internal asset imports supported: '+name);
    const file=path.join(roots[name]??assetRoot,name);
    const bytes=fs.readFileSync(file); add(name,file);
    for(const match of bytes.toString().matchAll(/(?:from\s*|import\s*\()\s*["']\.\/([^"']+)["']/g)) include(match[1]);
  }
  for(const name of ['reconcile-core.mjs','document-core.mjs','work-executor.mjs','corpus-core.mjs','learning-core.mjs','model-backend.mjs','goal-hierarchy.mjs','model-candidate.mjs','native-candidate-path.mjs']) include(name);
  // software-adapters reads its catalog at runtime, outside the import graph.
  if(seen.has('software-adapters.mjs')) include('software-catalog.json');
  fs.mkdirSync(output,{recursive:false});
  try {
    for(const [rel,bytes] of files){const file=path.join(output,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes,{flag:'wx'});}
    const manifest={upstreamCommit:'758d816c9805a206d82df1b050a06020caad651b',originalStreamBlob:BASE,dependencies:{execution:!!dependencies.executionRoot,documents:!!dependencies.documentRoot},files:files.map(([path,bytes])=>({path,sha256:createHash('sha256').update(bytes).digest('hex')}))};
    fs.writeFileSync(path.join(output,'myai2-overlay-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});return manifest;
  } catch(error) {fs.rmSync(output,{recursive:true,force:true});throw error;}
}
module.exports={prepare,patchStream,blobSha};
if(require.main===module){if(process.argv.length<4||process.argv.length>6)throw Error('Usage: node prepare-overlay.cjs SOURCE_CORE NEW_OUTPUT_DIR [EXECUTION_ASSETS DOCUMENT_ASSETS]');console.log(JSON.stringify(prepare(process.argv[2],process.argv[3],path.join(__dirname,'..'),{executionRoot:process.argv[4],documentRoot:process.argv[5]}),null,2));}
