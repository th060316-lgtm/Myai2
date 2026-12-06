import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import {createHash} from 'node:crypto';
import {inspectFusionCandidate} from './model-candidate.mjs';
test('fusion handoff verifies real bytes and never declares model quality',async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'candidate-'));t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const files={'config.json':'{}','model.safetensors':'synthetic placeholder bytes'};
 const outputFiles={};for(const [name,bytes] of Object.entries(files)){fs.writeFileSync(path.join(root,name),bytes);outputFiles[name]=createHash('sha256').update(bytes).digest('hex');}
 const manifest={schemaVersion:1,status:'MODEL_NUMERICAL_CANDIDATE',outputFiles,method:'linear',tensorCount:1};
 fs.writeFileSync(path.join(root,'myai2-fusion-manifest.json'),JSON.stringify(manifest));
 const r=await inspectFusionCandidate(root,[root]);assert.equal(r.status,'CANDIDATE_BYTES_VERIFIED');assert.equal(r.loadInference,'NOT_TESTED');assert.equal(r.modelQuality,'NOT_TESTED');
 fs.appendFileSync(path.join(root,'model.safetensors'),'changed');await assert.rejects(inspectFusionCandidate(root,[root]),/changed/);
 delete manifest.outputFiles['model.safetensors'];fs.writeFileSync(path.join(root,'myai2-fusion-manifest.json'),JSON.stringify(manifest));await assert.rejects(inspectFusionCandidate(root,[root]),/Incomplete/);
 manifest.outputFiles={'../escape':'a'.repeat(64)};fs.writeFileSync(path.join(root,'myai2-fusion-manifest.json'),JSON.stringify(manifest));await assert.rejects(inspectFusionCandidate(root,[root]),/Incomplete|Invalid/);
});
