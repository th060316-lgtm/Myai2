import assert from "node:assert/strict";
import {discover,choose} from "./goal-catalog.mjs";
const body="## Medium: fixture\nParent-Major: #9\nStatus: ACTIVE\n```myai-task\n{\"goal\":\"x\",\"rows\":[],\"expected\":{}}\n```";
const api=p=>({"issues/2":{number:2,state:"open",body:"Parent-Project: #1"},"issues/1":{number:1,state:"open"}}[p]);
const list=p=>p.startsWith("pulls")?[{number:9,state:"open",body:"Parent-Long-term: #2"},{number:5,state:"closed",body:"Parent-Long-term: #2"},{number:8,state:"closed",body:""}]:p.includes("sub_issues")?[{number:2}]:p.includes("/9/")?[{id:1,body},{id:2,body}]:[];
const cat=discover(api,list);
assert.equal(cat.rows.length,2);assert.equal(cat.rejected.length,1);assert.equal(choose(cat).status,"SELECT_CANDIDATE");assert.equal(choose(cat,9,2).medium,2);assert.equal(choose(cat,5).status,"NO_EXECUTABLE_MEDIUM");assert.throws(()=>choose(cat,undefined,2));
assert.equal(discover(api,p=>p.includes("sub_issues")?[]:list(p)).rows.length,0);
console.log("7 goal catalog checks PASS");
