export function compareModels(a,b){
 const errors=[];
 if(!a.architecture||a.architecture!==b.architecture)errors.push("architecture");
 if(!a.configHash||a.configHash!==b.configHash)errors.push("configuration");
 if(!a.tokenizerHash||a.tokenizerHash!==b.tokenizerHash)errors.push("tokenizer");
 if(!a.templateHash||a.templateHash!==b.templateHash)errors.push("template");
 if(!a.tensors||!b.tensors||JSON.stringify(a.tensors)!==JSON.stringify(b.tensors)||!Object.keys(a.tensors).length)errors.push("tensor contract");
 if(!a.licenseRef||!b.licenseRef||a.licenseReviewed!==true||b.licenseReviewed!==true)errors.push("license review");
 return {compatibleCandidate:errors.length===0,errors};
}
