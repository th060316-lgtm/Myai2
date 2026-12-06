'use strict';
// Produce a separate overlay for a pinned AnythingLLM public core. Never edit the source tree.
const fs=require('node:fs');
const path=require('node:path');
const {createHash}=require('node:crypto');
const BASE='fdd90e4cd13e93832163d8f8e08c8efa0f146d7f';
const ANCHOR='  // If is agent enabled chat we will exit this flow early.';
const IMPORT='const { handleMyai2 } = require("../myai2/native-runtime.cjs");\n';
const HOOK=`  const myai2 = await handleMyai2(message, {
    workspaceId: workspace.id, threadId: thread?.id ?? null, userId: user?.id ?? null,
  });
  if (myai2) {
    const textResponse = JSON.stringify(myai2, null, 2);
    const { chat } = await WorkspaceChats.new({
      workspaceId: workspace.id, prompt: message,
      response: { text: textResponse, sources: [], type: chatMode, attachments },
      threadId: thread?.id || null, include: false, user,
    });
    writeResponseChunk(response, {
      uuid, type: "textResponseChunk", textResponse, sources: [], close: false,
    });
    writeResponseChunk(response, {
      uuid, type: "finalizeResponseStream", close: true, error: false, chatId: chat?.id,
    });
    return;
  }

`;
function blobSha(bytes){return createHash('sha1').update('blob '+bytes.length+'\0').update(bytes).digest('hex');}
function patchStream(source){
  if (blobSha(Buffer.from(source))!==BASE) throw Error('Unsupported stream.js blob; no overlay produced.');
  if(source.split(ANCHOR).length!==2) throw Error('Unexpected chat hook anchor.');
  return IMPORT+source.replace(ANCHOR,HOOK+ANCHOR);
}
function prepare(sourceRoot,outputRoot,assetRoot=path.join(__dirname,'..')){
  const source=path.resolve(sourceRoot), output=path.resolve(outputRoot);
  if(fs.existsSync(output)) throw Error('Output must not exist.');
  const stream=fs.readFileSync(path.join(source,'server/utils/chats/stream.js'),'utf8');
  const patched=patchStream(stream);
  // Resolve all inputs before creating any output.
  const files=[['server/utils/chats/stream.js',Buffer.from(patched)],...['native-runtime.cjs','reconcile-core.mjs','document-core.mjs'].map(name=>['server/utils/myai2/'+name,fs.readFileSync(name==='native-runtime.cjs'?path.join(__dirname,name):path.join(assetRoot,name))])];
  fs.mkdirSync(output,{recursive:false});
  for(const [rel,bytes] of files){const file=path.join(output,rel);fs.mkdirSync(path.dirname(file),{recursive:true});fs.writeFileSync(file,bytes,{flag:'wx'});}
  const manifest={upstreamCommit:'758d816c9805a206d82df1b050a06020caad651b',originalStreamBlob:BASE,files:files.map(([path,bytes])=>({path,sha256:createHash('sha256').update(bytes).digest('hex')}))};
  fs.writeFileSync(path.join(output,'myai2-overlay-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});
  return manifest;
}
module.exports={prepare,patchStream,blobSha};
if(require.main===module){if(process.argv.length!==4)throw Error('Usage: node prepare-overlay.cjs SOURCE_CORE NEW_OUTPUT_DIR');console.log(JSON.stringify(prepare(process.argv[2],process.argv[3]),null,2));}
