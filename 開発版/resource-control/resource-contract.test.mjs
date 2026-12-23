import test from 'node:test';
import assert from 'node:assert/strict';
import {resolveResourceAdmission,gpuMemoryEstimate} from './resource-contract.mjs';
test('resume uses original goal key and keeps approval',()=>{
 const resources={resourceAdmissionEnabled:true,resourceJobs:{original:{kind:'learning_probe'}},learningApprovals:{original:'A'}};
 const a=resolveResourceAdmission({resources,goalKey:'original',required:true});
 assert.equal(a.mode,'ADMIT');assert.equal(a.approvalRef,'A');
 assert.equal(resolveResourceAdmission({resources,goalKey:'resume',required:true}).mode,'PAUSE');
});
test('managed resume cannot bypass removal or disabling; unmanaged compatibility',()=>{
 assert.equal(resolveResourceAdmission({resources:{},goalKey:'g',required:true}).mode,'PAUSE');
 assert.equal(resolveResourceAdmission({resources:{resourceAdmissionEnabled:false,resourceJobs:{g:{}}},goalKey:'g',required:true}).mode,'PAUSE');
 assert.equal(resolveResourceAdmission({resources:{},goalKey:'g'}).mode,'LEGACY');
});
test('GPU reserve includes KV and workspace, cap is weights only',()=>{
 assert.equal(gpuMemoryEstimate({weightBytes:100,kvBytes:20,workspaceBytes:5,weightCapBytes:60}),85);
 assert.equal(gpuMemoryEstimate({weightBytes:100,kvBytes:20,workspaceBytes:5}),125);
 assert.throws(()=>gpuMemoryEstimate({weightBytes:100,kvBytes:20,workspaceBytes:5,weightCapBytes:-1}));
});
