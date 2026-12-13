'use strict';
// Host-only immutable release trees. User data/DB live outside releases.
// No model code, shell commands, registry writes or junction replacement.
const fs=require('node:fs');const path=require('node:path');const {createHash,randomUUID}=require('node:crypto');
const {acquireProcessLease}=require('../process-lease.cjs');
const sha=b=>createHash('sha256').update(b).digest('hex');
function regular(file){const s=fs.lstatSync(file);if(s.isSymbolicLink()||!s.isFile())throw Error('Only regular release files accepted: '+file);return s;}
function members(source){
 const out=[];function visit(dir){for(const name of fs.readdirSync(dir).sort()){const file=path.join(dir,name),s=fs.lstatSync(file);if(s.isSymbolicLink())throw Error('Release symlink rejected: '+file);if(s.isDirectory())visit(file);else if(s.isFile())out.push(path.relative(source,file).split(path.sep).join('/'));else throw Error('Special release file rejected: '+file);}}visit(source);return out;
}
function manifestFor(source){
 const files=members(source).map(file=>{const bytes=fs.readFileSync(path.join(source,file));return {path:file,bytes:bytes.length,sha256:sha(bytes)};});
 if(!files.length)throw Error('Empty release refused');
 if(files.some(f=>f.path==='release-manifest.json'))throw Error('Reserved release-manifest.json in source');
 return {version:1,files};
}
function validatedManifest(manifest){
 if(manifest?.version!==1||!Array.isArray(manifest.files)||!manifest.files.length)throw Error('Nonempty release manifest required');
 const paths=new Set();
 for(const f of manifest.files){if(typeof f.path!=='string'||f.path.includes('\\')||f.path.includes(':')||f.path.startsWith('/')||f.path.split('/').some(p=>!p||p==='.'||p==='..')||f.path==='release-manifest.json'||paths.has(f.path.toLowerCase())||!Number.isSafeInteger(f.bytes)||f.bytes<0||!/^[0-9a-f]{64}$/.test(f.sha256))throw Error('Invalid or case-colliding release member');paths.add(f.path.toLowerCase());}
 return manifest;
}
function verifyTree(source,manifest,{installed=false}={}){
 validatedManifest(manifest);
 if(installed){const file=path.join(source,'release-manifest.json');regular(file);const recorded=JSON.parse(fs.readFileSync(file,'utf8'));if(sha(JSON.stringify(recorded))!==sha(JSON.stringify(manifest)))throw Error('Release manifest integrity mismatch');}
 const actual=members(source).filter(f=>!installed||f!=='release-manifest.json');
 if(JSON.stringify(actual.slice().sort())!==JSON.stringify(manifest.files.map(f=>f.path).sort()))throw Error('Release inventory mismatch');
 for(const f of manifest.files){const file=path.join(source,f.path);regular(file);const bytes=fs.readFileSync(file);if(bytes.length!==f.bytes||sha(bytes)!==f.sha256)throw Error('Release integrity mismatch: '+f.path);}
 return true;
}
function atomicJson(file,value){const temp=file+'.'+randomUUID()+'.tmp';try{const fd=fs.openSync(temp,'wx',0o600);try{fs.writeFileSync(fd,JSON.stringify(value,null,2)+'\n');fs.fsyncSync(fd);}finally{fs.closeSync(fd);}fs.renameSync(temp,file);}finally{if(fs.existsSync(temp))fs.unlinkSync(temp);}}
function releasePath(root,id){if(typeof id!=='string'||!/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(id))throw Error('Invalid release ID');return path.join(root,'releases',id);}
function state(root){const file=path.join(root,'current.json');return fs.existsSync(file)?JSON.parse(fs.readFileSync(file,'utf8')):null;}
function resolveRelease(root){const current=state(root);if(!current)throw Error('No active release');const dir=releasePath(root,current.id);const manifest=JSON.parse(fs.readFileSync(path.join(dir,'release-manifest.json'),'utf8'));if(sha(JSON.stringify(manifest))!==current.manifestSha256)throw Error('Active manifest digest mismatch');verifyTree(dir,manifest,{installed:true});return {directory:dir,...current};}
function hostRoot(root){fs.mkdirSync(root,{recursive:true,mode:0o700});if(fs.lstatSync(root).isSymbolicLink())throw Error('Deployment root cannot be a symlink');const releases=path.join(root,'releases');fs.mkdirSync(releases,{recursive:true});if(fs.lstatSync(releases).isSymbolicLink())throw Error('Release directory cannot be a symlink');}
async function publishRelease({source,root,id,manifest,check}={}){
 source=path.resolve(source);root=path.resolve(root);const relative=path.relative(source,root);if(!relative||(!relative.startsWith('..'+path.sep)&&relative!=='..'&&!path.isAbsolute(relative)))throw Error('Deployment root must be outside source tree');
 validatedManifest(manifest);const destination=releasePath(root,id);hostRoot(root);const lease=acquireProcessLease(path.join(root,'deployment.lock'));const stage=path.join(root,'releases','.stage-'+randomUUID());
 try {
  if(fs.existsSync(destination))throw Error('Release ID already exists; immutable releases are never replaced');
  verifyTree(source,manifest);fs.mkdirSync(stage);
  for(const f of manifest.files){const src=path.join(source,f.path);regular(src);const bytes=fs.readFileSync(src);if(bytes.length!==f.bytes||sha(bytes)!==f.sha256)throw Error('Source changed during deployment: '+f.path);const dst=path.join(stage,f.path);fs.mkdirSync(path.dirname(dst),{recursive:true});fs.writeFileSync(dst,bytes,{flag:'wx',mode:fs.statSync(src).mode&0o777});}
  fs.writeFileSync(path.join(stage,'release-manifest.json'),JSON.stringify(manifest,null,2)+'\n',{flag:'wx'});verifyTree(stage,manifest,{installed:true});
  const health=check?await check(stage):null;if(check&&health!==true)throw Error('Candidate health check failed; active release preserved');
  verifyTree(stage,manifest,{installed:true});
  fs.renameSync(stage,destination);const previous=state(root);
  const current={version:1,id,previous:previous?.id??null,manifestSha256:sha(JSON.stringify(manifest)),at:new Date().toISOString(),health:check?'HOST_CHECK_PASSED':'NOT_RUN'};
  // Current is a single atomic file replacement. Previous tree/pointer remain
  // valid until here; no unlink-current + create-junction failure window.
  atomicJson(path.join(root,'current.json'),current);return resolveRelease(root);
 }finally{if(fs.existsSync(stage))fs.rmSync(stage,{recursive:true,force:true});lease.release();}
}
async function rollbackRelease({root,id,check}={}){
 root=path.resolve(root);hostRoot(root);const lease=acquireProcessLease(path.join(root,'deployment.lock'));
 try{const previous=state(root);id=id??previous?.previous;const dir=releasePath(root,id);const manifest=JSON.parse(fs.readFileSync(path.join(dir,'release-manifest.json'),'utf8'));verifyTree(dir,manifest,{installed:true});if(check&&await check(dir)!==true)throw Error('Rollback health check failed; active release preserved');verifyTree(dir,manifest,{installed:true});atomicJson(path.join(root,'current.json'),{version:1,id,previous:previous?.id??null,manifestSha256:sha(JSON.stringify(manifest)),at:new Date().toISOString(),health:check?'HOST_CHECK_PASSED':'NOT_RUN'});return resolveRelease(root);}finally{lease.release();}
}
module.exports={manifestFor,verifyTree,publishRelease,rollbackRelease,resolveRelease};
if(require.main===module){(async()=>{const [operation,...args]=process.argv.slice(2);if(operation==='manifest'&&args.length===1)console.log(JSON.stringify(manifestFor(path.resolve(args[0])),null,2));else if(operation==='publish'&&args.length===4)console.log(JSON.stringify(await publishRelease({source:args[0],root:args[1],id:args[2],manifest:JSON.parse(fs.readFileSync(args[3],'utf8'))}),null,2));else if(operation==='rollback'&&args.length>=1&&args.length<=2)console.log(JSON.stringify(await rollbackRelease({root:args[0],id:args[1]}),null,2));else if(operation==='resolve'&&args.length===1)console.log(JSON.stringify(resolveRelease(path.resolve(args[0])),null,2));else throw Error('Usage: release-manager.cjs manifest SOURCE | publish SOURCE ROOT ID MANIFEST | rollback ROOT [ID] | resolve ROOT');})().catch(e=>{console.error(e.message);process.exitCode=1;});}
