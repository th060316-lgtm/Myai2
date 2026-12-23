import assert from "node:assert/strict";
import { execute,parseTask,parent } from "./core.mjs";
const task={"goal":"カテゴリ別の金額合計","rows":[{"category":"A","amount":7},{"category":"B","amount":3},{"category":"A","amount":5}],"expected":{"A":12,"B":3}};
const good={"action":"group_sum","group":"category","value":"amount","reason":"合計"};
assert.equal(execute(task,good).pass,true);
assert.equal(execute(task,{...good,action:"group_count"}).pass,false);
assert.equal(execute({...task,expected:{A:13,B:3}},good).pass,false);
assert.throws(()=>execute(task,{...good,action:"shell"}));
assert.throws(()=>execute(task,{...good,value:"category"}));
assert.throws(()=>parent("Parent-Long-term: #2\nParent-Long-term: #3","Parent-Long-term"));
assert.equal(parseTask("```myai-task\n"+JSON.stringify(task)+"\n```").goal,task.goal);
assert.equal(parent("Parent-Long-term: #2\n","Parent-Long-term"),2);
console.log("8 core checks PASS");

{
 const {validateAggregationPlan,publicEvidence} = await import("./run.mjs");
 assert.deepEqual(validateAggregationPlan({action:"group_count",group:"team",reason:"count",extra:"ignored"}),
   {action:"group_count",group:"team",reason:"count"});
 assert.throws(() => validateAggregationPlan({action:"out-of-scope",reason:"unknown operation"}), /aggregation contract/);
 assert.throws(() => validateAggregationPlan({action:"group_sum",group:"team",reason:"sum"}), /Invalid aggregation/);
 const report = publicEvidence({project:41,longTerm:16,major:25,medium:7,prHead:"revision",unchanged:true,status:"PASS",
   attempts:[{plan:{reason:"private"},outcome:{expected:"private",result:"private"}}]});
 assert.deepEqual(report,{project:41,longTerm:16,major:25,medium:7,prHead:"revision",attemptCount:1,unchanged:true,status:"PASS"});
}
