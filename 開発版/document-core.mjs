export function splitText(text,max=8000){
 if(typeof text!=="string"||!Number.isSafeInteger(max)||max<1)throw Error("Invalid input");
 const chars=Array.from(text),chunks=[];
 for(let start=0;start<chars.length;start+=max){const end=Math.min(start+max,chars.length);chunks.push({index:chunks.length,start,end,text:chars.slice(start,end).join("")});}
 return chunks;
}
export function coverage(text,chunks){
 const chars=Array.from(text);let next=0;
 for(let i=0;i<chunks.length;i++){const c=chunks[i];if(c.index!==i||c.start!==next||!Number.isSafeInteger(c.end)||c.end<=c.start||c.end>chars.length||chars.slice(c.start,c.end).join("")!==c.text)return false;next=c.end;}
 return next===chars.length;
}
export function verifyQuotes(chunk,claims){
 if(!Array.isArray(claims))return false;
 return claims.every(c=>typeof c.claim==="string"&&c.claim.trim()&&typeof c.quote==="string"&&c.quote.trim()&&chunk.text.includes(c.quote));
}
