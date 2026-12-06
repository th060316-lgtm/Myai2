'use strict';
// QA instrumentation: permit loopback only; no provider/telemetry/model outbound.
const net = require('node:net');
const tls = require('node:tls');
const allowed = h => ['localhost','127.0.0.1','::1','[::1]'].includes(h);
const originalSocketConnect=net.Socket.prototype.connect;
net.Socket.prototype.connect=function(...args){
 const a=Array.isArray(args[0])?args[0]:args;
 const first=a[0];
 const host=typeof first==='object'?first.host||first.hostname||'localhost':typeof a[1]==='string'?a[1]:'localhost';
 if(!allowed(host)) throw Error('QA offline guard blocked outbound socket');
 return originalSocketConnect.apply(this,args);
};
for (const mod of [net,tls]) {
 const original = mod.connect;
 mod.connect = function(...args) {
  const a=args[0];
  const host=typeof a==='object' ? a.host || a.hostname || 'localhost' : typeof args[1]==='string' ? args[1] : 'localhost';
  if (!allowed(host)) throw Error('QA offline guard blocked outbound connection');
  return original.apply(this,args);
 };
}
const originalFetch = globalThis.fetch;
globalThis.fetch = async function(input,...args) {
 const u=new URL(typeof input==='string'||input instanceof URL ? input : input.url);
 if(!allowed(u.hostname)) throw Error('QA offline guard blocked outbound fetch');
 return originalFetch(input,...args);
};
// All listeners bind only loopback, regardless of upstream default.
const listen = net.Server.prototype.listen;
net.Server.prototype.listen = function(...args) {
 if(typeof args[0]==='number' || typeof args[0]==='string' && /^\d+$/.test(args[0])) args.splice(1,typeof args[1]==='string'?1:0,'127.0.0.1');
 else if(args[0] && typeof args[0]==='object' && 'port' in args[0]) args[0]={...args[0],host:'127.0.0.1'};
 return listen.apply(this,args);
};
