// fixtures.mjs — MiniMax-owned test fixtures.
// Everything here is synthetic and self-generated. No third-party or
// copyrighted material is bundled. The DOCX writer uses ZIP STORE (no
// compression) so the reader in document-core.mjs is exercised end to end.

import zlib from "node:zlib";
import fs from "node:fs";
import path from "node:path";

const CRC_TABLE=(()=>{const t=new Int32Array(256);for(let n=0;n<256;n++){let c=n;for(let k=0;k<8;k++)c=c&1?0xEDB88320^(c>>>1):c>>>1;t[n]=c;}return t;})();
export function crc32(buf){let c=0xFFFFFFFF;for(let i=0;i<buf.length;i++)c=CRC_TABLE[(c^buf[i])&0xFF]^(c>>>8);return (c^0xFFFFFFFF)>>>0;}

export function makeZip(files){
 const chunks=[];const central=[];let offset=0;
 for(const [name,content] of files){
   const nameBuf=Buffer.from(name,"utf8");
   const data=Buffer.isBuffer(content)?content:Buffer.from(content,"utf8");
   const crc=crc32(data);
   const local=Buffer.alloc(30);
   local.writeUInt32LE(0x04034b50,0);local.writeUInt16LE(20,4);local.writeUInt16LE(0,6);
   local.writeUInt16LE(0,8);local.writeUInt16LE(0,10);local.writeUInt16LE(0,12);
   local.writeUInt32LE(crc,14);local.writeUInt32LE(data.length,18);local.writeUInt32LE(data.length,22);
   local.writeUInt16LE(nameBuf.length,26);local.writeUInt16LE(0,28);
   chunks.push(local,nameBuf,data);
   const cd=Buffer.alloc(46);
   cd.writeUInt32LE(0x02014b50,0);cd.writeUInt16LE(20,4);cd.writeUInt16LE(20,6);cd.writeUInt16LE(0,8);
   cd.writeUInt16LE(0,10);cd.writeUInt16LE(0,12);cd.writeUInt16LE(0,14);
   cd.writeUInt32LE(crc,16);cd.writeUInt32LE(data.length,20);cd.writeUInt32LE(data.length,24);
   cd.writeUInt16LE(nameBuf.length,28);cd.writeUInt16LE(0,30);cd.writeUInt16LE(0,32);
   cd.writeUInt16LE(0,34);cd.writeUInt16LE(0,36);cd.writeUInt32LE(0,38);
   cd.writeUInt32LE(offset,42);
   central.push(cd,nameBuf);
   offset+=local.length+nameBuf.length+data.length;
 }
 const cdBuf=Buffer.concat(central);
 const eocd=Buffer.alloc(22);
 eocd.writeUInt32LE(0x06054b50,0);eocd.writeUInt16LE(0,4);eocd.writeUInt16LE(0,6);
 eocd.writeUInt16LE(files.length,8);eocd.writeUInt16LE(files.length,10);
 eocd.writeUInt32LE(cdBuf.length,12);eocd.writeUInt32LE(offset,16);eocd.writeUInt16LE(0,20);
 return Buffer.concat([...chunks,cdBuf,eocd]);
}

function xmlEscape(s){
 return String(s).replace(/&/g,"&amp;").replace(/</g,"&lt;").replace(/>/g,"&gt;").replace(/"/g,"&quot;");
}

export function makeDocx(spec){
 const body=[];
 for(const item of spec.blocks??[]){
   if(item.kind==="table"){
     const rows=item.rows.map(row=>"<w:tr>"+row.map(cell=>
       "<w:tc><w:p><w:r><w:t xml:space=\"preserve\">"+xmlEscape(cell)+"</w:t></w:r></w:p></w:tc>").join("")+"</w:tr>").join("");
     body.push("<w:tbl>"+rows+"</w:tbl>");
     continue;
   }
   const style=item.style?("<w:pPr><w:pStyle w:val=\""+xmlEscape(item.style)+"\"/></w:pPr>"):"";
   const runs=String(item.text??"").split("\n").map((line,i)=>
     "<w:r><w:t xml:space=\"preserve\">"+xmlEscape(line)+"</w:t></w:r>"+(i<item.text.split("\n").length-1?"<w:r><w:br/></w:r>":"")).join("");
   body.push("<w:p>"+style+runs+"</w:p>");
 }
 const documentXml="<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"+
   "<w:document xmlns:w=\"http://schemas.openxmlformats.org/wordprocessingml/2006/main\">"+
   "<w:body>"+body.join("")+"<w:sectPr/></w:body></w:document>";
 const coreXml="<?xml version=\"1.0\" encoding=\"UTF-8\" standalone=\"yes\"?>"+
   "<cp:coreProperties xmlns:cp=\"http://schemas.openxmlformats.org/package/2006/metadata/core-properties\" "+
   "xmlns:dc=\"http://purl.org/dc/elements/1.1/\" xmlns:dcterms=\"http://purl.org/dc/terms/\">"+
   "<dc:title>"+xmlEscape(spec.title??"Synthetic fixture")+"</dc:title>"+
   "<dc:creator>"+xmlEscape(spec.creator??"fixture-generator")+"</dc:creator>"+
   "<dcterms:created>2026-12-04T00:00:00Z</dcterms:created>"+
   "</cp:coreProperties>";
 return makeZip([
   ["[Content_Types].xml","<?xml version=\"1.0\"?><Types xmlns=\"http://schemas.openxmlformats.org/package/2006/content-types\"/>"],
   ["word/document.xml",documentXml],
   ["docProps/core.xml",coreXml]
 ]);
}

// ---------------------------------------------------------------- corpus

export const FACT_SPEC = {
  // Specification of the fact value, independent of any implementation:
  // value = FNV-1a 32-bit over the UTF-8 bytes of (sectionId + "/" + factId),
  // reduced modulo 1000 and rendered as a zero-padded 3-digit decimal.
  name: "fnv1a32-mod1000",
  algorithm: "fnv1a32",
  modulus: 1000,
  width: 3
};

export function buildSyntheticCorpus(options={}){
 const totalCharacters=options.totalCharacters??2578890;
 const sections=options.sections??24;
 const factsPerSection=options.factsPerSection??12;
 const titles=options.titles??[];
 const answers={};
 const sectionParts=[];
 for(let s=1;s<=sections;s++){
   const sectionId="S"+String(s).padStart(3,"0");
   const title=titles[s-1]??("セクション "+sectionId+" 見出し");
   const buf=[];
   buf.push("# "+title+"\n\n");
   for(let f=1;f<=factsPerSection;f++){
     const factId="F"+String(f).padStart(3,"0");
     const value=factValue(sectionId,factId);
     answers[sectionId+"."+factId]=value;
     buf.push(sectionId+"-"+factId+" の値は "+value+" です。事実記録 "+sectionId+"-"+factId+"。\n");
   }
   buf.push(sectionId+" の処理は冬季のみ適用されます。ただし、試験環境ではこの条件を適用しない。\n");
   buf.push(sectionId+" の遅延は通信障害によるため、再試行で回復します。\n");
   buf.push("例外として "+sectionId+" は手動承認を要する。\n");
   if(s%6===0){
     buf.push("| 項目 | 値 |\n| --- | --- |\n");
     for(let f=1;f<=factsPerSection;f++){
       const factId="F"+String(f).padStart(3,"0");
       buf.push("| "+sectionId+"-"+factId+" | "+answers[sectionId+"."+factId]+" |\n");
     }
   }
   if(s===3)buf.push("先頭の参照標識 ANCHOR-HEAD はここで定義されます。\n\n");
   if(s===Math.floor(sections/2))buf.push("中間の参照標識 ANCHOR-MID はここで定義されます。\n\n");
   if(s===sections)buf.push("末尾の参照標識 ANCHOR-TAIL はここで定義されます。\n");
   sectionParts.push(buf.join(""));
 }
 const tailParts=[];
 tailParts.push("\n報告規則 R-001 は全案件に適用されます。\n");
 tailParts.push("報告規則 R-001 は全案件に適用されません。\n");
 const contentLen=sectionParts.reduce((a,b)=>a+b.length,0)+tailParts.join("").length;
 const slots=sections+1;
 const perSlot=Math.max(0,Math.floor((totalCharacters-contentLen)/slots));
 const fillerFor=(i)=>{
   const unit="補完行 "+String(i).padStart(9,"0")+" 。";
   let s="";
   while(s.length<perSlot)s+=unit;
   return s.slice(0,perSlot);
 };
 const parts=[];
 parts.push("# 合成 long document 合成検証資料\n\n");
 for(let i=0;i<sectionParts.length;i++){
   parts.push(sectionParts[i]);
   parts.push(fillerFor(i));
 }
 parts.push(tailParts.join(""));
 parts.push(fillerFor(sections));
 let text=parts.join("");
 const cpLen=Array.from(text).length;
 if(cpLen<totalCharacters){
   const unit="最終補完 。";
   let extra="";
   while(Array.from(extra).length<totalCharacters-cpLen)extra+=unit;
   text+=Array.from(extra).slice(0,totalCharacters-cpLen).join("");
 }
 const final=Array.from(text);
 if(final.length>totalCharacters){
   const trimmed=final.slice(0,totalCharacters).join("");
   return { text:trimmed, answers, characters:totalCharacters, sections, factsPerSection };
 }
 return { text, answers, characters:final.length, sections, factsPerSection };
}

// Generator-side implementation of FACT_SPEC.
export function factValue(sectionId,factId){
 const s=sectionId+"/"+factId;
 let h=0x811c9dc5;
 const bytes=Buffer.from(s,"utf8");
 for(const b of bytes){ h^=b; h=Math.imul(h,0x01000193)>>>0; }
 return String(h%FACT_SPEC.modulus).padStart(FACT_SPEC.width,"0");
}

export function makeSyntheticLongText(chars){
 const unit="日本語資料😀\n";
 const reps=Math.ceil(chars/unit.length);
 return unit.repeat(reps).slice(0,chars);
}

// ---------------------------------------------------------------- checkpoint
// An independent safetensors writer for F32 fixtures. It is written here
// rather than imported from fusion-core.mjs so the fixture does not depend on
// the implementation under test.
export function makeCheckpoint(dir, options = {}) {
 const tensors = options.tensors ?? {
  "model.layers.0.weight": {shape:[4], data:[1, 2, 3, 4]},
  "model.layers.1.weight": {shape:[2, 2], data:[1, 0, 0, 1]}
 };
 const names = Object.keys(tensors).sort();
 const chunks = [];
 const header = {};
 let offset = 0;
 for(const name of names) {
  const t = tensors[name];
  const count = t.shape.reduce((a, b) => a * b, 1);
  if(t.data.length !== count) throw new Error("fixture tensor shape mismatch: " + name);
  const buf = Buffer.alloc(count * 4);
  for(let i = 0; i < count; i++) buf.writeFloatLE(t.data[i], i * 4);
  header[name] = {dtype:"F32", shape:t.shape, data_offsets:[offset, offset + buf.length]};
  chunks.push(buf);
  offset += buf.length;
 }
 const headerBuf = Buffer.from(JSON.stringify(header), "utf8");
 const pad = (8 - (headerBuf.length % 8)) % 8;
 const headerPadded = Buffer.concat([headerBuf, Buffer.alloc(pad, 0x20)]);
 const len = Buffer.alloc(8);
 len.writeBigUInt64LE(BigInt(headerPadded.length));
 const weights = Buffer.concat([len, headerPadded, ...chunks]);
 fs.mkdirSync(dir, {recursive:true});
 fs.writeFileSync(path.join(dir, "model.safetensors"), weights);
 fs.writeFileSync(path.join(dir, "config.json"), JSON.stringify({
  architectures:[options.architecture ?? "llama"],
  hidden_size: options.hiddenSize ?? 4,
  ...(options.configExtra ?? {})
 }, null, 2));
 fs.writeFileSync(path.join(dir, "tokenizer.json"), JSON.stringify({
  version:"1.0", model:{type:"BPE"}, vocab: options.vocab ?? {}
 }, null, 2));
 fs.writeFileSync(path.join(dir, "tokenizer_config.json"), JSON.stringify({
  chat_template: options.chatTemplate ?? "{{ messages }}",
  ...(options.templateExtra ?? {})
 }, null, 2));
 return {dir, bytes: weights.length, tensors: names};
}
