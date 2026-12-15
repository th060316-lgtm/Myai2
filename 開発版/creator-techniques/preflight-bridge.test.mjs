import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {createTechniqueSkill} from './integration_candidate.mjs';
test('missing Python executable is rejected rather than crashing Node', async t=>{
 const root=fs.mkdtempSync(path.join(os.tmpdir(),'myai2-bridge-'));
 t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
 const skill=createTechniqueSkill({pythonBin:path.join(root,'missing-executable'),workRoot:root,allowedRoots:[root]});
 await assert.rejects(skill.execute({techniqueId:'fixture',workDir:'/tmp/untrusted',allowedRoots:['/'],timeout_s:1}),/technique runner failed/);
});
