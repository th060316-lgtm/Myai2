// Read-only handoff from #22 numerical fusion to a future local model loader.
// Byte integrity does not establish load compatibility or intelligence improvement.
import fs from 'node:fs';
import path from 'node:path';
import {createHash} from 'node:crypto';
import {pathBoundaryCheck} from './core.mjs';
export async function inspectFusionCandidate(directory,allowedRoots) {
 const checked=pathBoundaryCheck(directory,allowedRoots);
 if(!checked.ok) throw Error('Candidate outside host roots');
 const root=checked.real;
 const manifestPath=path.join(root,'myai2-fusion-manifest.json');
 const check=p=>{const c=pathBoundaryCheck(p,[root]);if(!c.ok||fs.lstatSync(p).isSymbolicLink()||!fs.statSync(p).isFile())throw Error('Unsafe candidate member');return c.real;};
 const bytes=fs.readFileSync(check(manifestPath));
 const manifest=JSON.parse(bytes.toString('utf8'));
 if(manifest.schemaVersion!==1||manifest.status!=='MODEL_NUMERICAL_CANDIDATE'||!manifest.outputFiles||typeof manifest.outputFiles!=='object'||Array.isArray(manifest.outputFiles)||!Object.keys(manifest.outputFiles).length) throw Error('Unsupported fusion candidate');
 const names=fs.readdirSync(root).filter(n=>n!=='myai2-fusion-manifest.json').sort();
 if(JSON.stringify(names)!==JSON.stringify(Object.keys(manifest.outputFiles).sort()))throw Error('Incomplete candidate file manifest');
 const measured={};
 for(const [name,expected] of Object.entries(manifest.outputFiles)) {
  if(path.basename(name)!==name||name==='.'||name==='..'||!/^[a-f0-9]{64}$/.test(expected))throw Error('Invalid candidate file manifest');
  const file=check(path.join(root,name)),digest=createHash('sha256');
  for await (const chunk of fs.createReadStream(file))digest.update(chunk);
  measured[name]=digest.digest('hex');if(measured[name]!==expected)throw Error('Candidate content changed: '+name);
 }
 if(!Object.hasOwn(measured,'config.json')||!Object.keys(measured).some(n=>n.endsWith('.safetensors')))throw Error('Missing model assets');
 return {status:'CANDIDATE_BYTES_VERIFIED',manifestSha256:createHash('sha256').update(bytes).digest('hex'),files:measured,method:manifest.method,tensorCount:manifest.tensorCount,modelQuality:'NOT_TESTED',loadInference:'NOT_TESTED',activation:'HOST_LOADER_AND_MODEL_EVALUATION_REQUIRED'};
}
