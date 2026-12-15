import test from 'node:test';
import assert from 'node:assert/strict';
import {makeDocx} from './fixtures.mjs';
import {parseDocx,cp,spanText,detectDuplicates,extractCausal} from './document-core.mjs';
test('F-4 DOCX block and table ranges include joining separators and Unicode',()=>{
 const d=parseDocx(makeDocx({blocks:[{text:'🦊第一段落'},{text:'第二段落'},{kind:'table',rows:[['項目','値'],['A','1']]},{text:'終端'}]}));
 const chars=cp(d.text); for(const b of d.blocks) assert.equal(spanText(chars,b.start,b.end),b.text);
 for(const t of d.tables) assert.equal(spanText(chars,t.start,t.end),t.rows.flatMap(r=>r.cells.flatMap(c=>c.paragraphs.map(b=>b.text))).join('\n'));
});
test('F-6 equal prefixes are not duplicates, exact normalized repeats are',()=>{
 const a='同じ共通文'.repeat(60),x=a+'甲',y=a+'乙'; const chunks=[x,y,x].map((text,index)=>({text,index,start:0,end:cp(text).length}));
 assert.deepEqual(detectDuplicates(x+y+x,chunks).map(({duplicateOf,duplicate})=>[duplicateOf,duplicate]),[[0,2]]);
});
test('F-5 accidental control-character regex is not a causal relation',()=>{
 assert.deepEqual(extractCausal('kreuz\b'),[]);assert.ok(extractCausal('結果として').length);
});
