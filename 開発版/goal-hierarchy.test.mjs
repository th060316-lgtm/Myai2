import test from "node:test";
import assert from "node:assert/strict";
import {majorParents,getParent,checkProjectDeclaration,resolveProjectVision} from "./goal-hierarchy.mjs";
import {collect,publicContext} from "./thinking-core.mjs";
import {discover} from "./goal-catalog.mjs";
const jp="直属親：#19（Project #14）。横断依存は親子関係ではない。";
test("old and current Major formats",()=>{
 assert.deepEqual(majorParents(jp),{longTerm:19,project:14});
 assert.deepEqual(majorParents("Parent-Long-term: #19"),{longTerm:19,project:null});
 assert.deepEqual(majorParents(jp+"\nParent-Long-term: #19"),{longTerm:19,project:14});
 assert.equal(getParent("Parent-Project: #14","Parent-Project"),14);
 assert.equal(getParent("Parent-Major: #37","Parent-Major"),37);
 assert.equal(majorParents("\x60\x60\x60\nParent-Long-term: #99\n\x60\x60\x60\n"+jp).longTerm,19);
});
test("conflicting or duplicated parents fail",()=>{
 assert.throws(()=>majorParents(jp+"\nParent-Long-term: #20"));
 assert.throws(()=>majorParents(jp+"\n"+jp));
 assert.throws(()=>majorParents("no parent"));
 assert.throws(()=>checkProjectDeclaration(jp,15));
 assert.throws(()=>getParent("Parent-Project: #14\nParent-Project: #14","Parent-Project"));
});
test("catalog and collect share hierarchy checks",()=>{
 const pr={number:37,state:"open",head:{sha:"fixture"},body:jp};
 const lt={number:19,state:"open",body:"Parent-Project: #14"},project={number:14,state:"open",body:"goal"};
 const medium={id:123,body:'## Medium: Test\nParent-Major: #37\nStatus: ACTIVE\n\x60\x60\x60myai-task\n{"goal":"sum","rows":[{"x":1}],"expected":{"a":1}}\n\x60\x60\x60'};
 const api=k=>k==="pulls/37"?pr:k==="issues/19"?lt:project;
 const list=k=>k.startsWith("pulls?")?[pr]:k.includes("sub_issues")?[lt]:[medium];
 assert.equal(discover(api,list).rows[0].media[0].executable,true);
 assert.deepEqual(collect(api,list,37).ids,{project:14,longTerm:19,major:37,medium:123});
 const fake={...pr,body:jp.replace("Project #14","Project #99")};
 assert.equal(discover(api,k=>k.startsWith("pulls?")?[fake]:list(k)).rejected.length,1);
 assert.throws(()=>collect(k=>k==="pulls/37"?fake:api(k),list,37));
});

test("the current Project checks its native Vision and carries the original into execution context",()=>{
 const vision={number:14,body:"Vision original",state:"open"};
 const project={number:41,body:"Parent-Vision: #14",state:"open"};
 const lt={number:19,body:"Parent-Project: #41",state:"open"};
 const pr={number:37,body:"Parent-Long-term: #19",state:"open",head:{sha:"test-target"}};
 const medium={id:123,body:"## Medium: fixture\nParent-Major: #37\nStatus: ACTIVE\n```myai-task\n"+JSON.stringify({goal:"fixture",rows:[{x:"a"}],expected:{a:1}})+"\n```"};
 const api=k=>({"issues/14":vision,"issues/41":project,"issues/19":lt,"pulls/37":pr})[k];
 const list=k=>({"issues/14/sub_issues":[project],"issues/41/sub_issues":[lt],"issues/37/comments":[medium],"issues/37/comments?per_page=100":[medium],"pulls?state=all&per_page=100":[pr]})[k]??[];
 const snapshot=collect(api,list,37);
 assert.equal(snapshot.ids.vision,14);
 assert.equal(publicContext(snapshot,()=> "hash").vision,"Vision original");
 assert.equal(discover(api,list).rows[0].vision,14);
 const broken=k=>k==="issues/14/sub_issues"?[]:list(k);
 assert.throws(()=>collect(api,broken,37),/Unverified native Vision/);
 assert.match(discover(api,broken).rejected[0].reason,/Unverified native Vision/);
 assert.throws(()=>resolveProjectVision({...project,body:"Parent-Vision: #41"},api,list),/cycle/);
 assert.throws(()=>resolveProjectVision({...project,body:"Parent-Vision: #14\nParent-Vision: #15"},api,list),/Exactly one/);
});
