import test from "node:test";
import assert from "node:assert/strict";
import {qaOverDocument} from "./document-core.mjs";

const cases=[
["Japanese embedded word","先頭の規則は冬季限定です。例外は試験環境です。","冬季","冬季"],
["Japanese exception","旧規則は冬季限定です。試験環境は適用除外です。","試験環境","試験環境"],
["Japanese natural-language query","冬季の規則は適用される。試験環境は適用除外です。","試験環境の条件は何ですか？","試験環境"],
["Astral character before term","😀先頭。試験環境は適用除外です。","試験環境","試験環境"],
["Existing English lookup","The rule applies only in winter. The test environment is exempt.","winter","winter"],
["Existing spaced Japanese","冬季 の規則。試験環境 は例外。","冬季","冬季"],
["Absent English word","The rule is winter-only.","summer",null],
["Absent Japanese word","規則は冬季限定です。","夏季",null],
["Cross-chunk term","規則は試験環境のみ適用除外です。","試験環境","試験環境",5],
["Distant occurrences","冬季 の規則。"+"中間資料。".repeat(2000)+"末尾の規則は冬季限定です。","冬季","末尾"]
];
for(const [name,source,query,expected,maxChars] of cases){
 test(name,()=>{
   const result=qaOverDocument(source,query,maxChars?{maxChars}:{});
   if(expected===null)assert.equal(result.answer,null);
   else assert.ok(result.answer?.includes(expected));
   for(const quote of result.quotes)assert.equal(Array.from(source).slice(quote.start,quote.end).join(""),quote.quote);
 });
}
