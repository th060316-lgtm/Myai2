'use strict';
// Shared filesystem lease. A dead claim is retained as a generation marker:
// reclamation NEVER unlinks a pathname another contender may have acquired.
const fs=require('node:fs');
const path=require('node:path');
const {createHash,randomUUID}=require('node:crypto');
const {execFileSync}=require('node:child_process');
const sha=s=>createHash('sha256').update(s).digest('hex');
function processBirth(pid) {
  try {
    if(process.platform==='linux') {
      const stat=fs.readFileSync(`/proc/${pid}/stat`,'utf8');
      // comm may contain spaces and ')'; starttime is field 22, after final ')'.
      return 'linux:'+fs.readFileSync('/proc/sys/kernel/random/boot_id','utf8').trim()+':'+stat.slice(stat.lastIndexOf(')')+2).split(' ')[19];
    }
    if(process.platform==='win32') {
      const value=execFileSync('powershell.exe',['-NoProfile','-NonInteractive','-Command',`(Get-Process -Id ${pid} -ErrorAction Stop).StartTime.ToUniversalTime().Ticks`],{encoding:'utf8',timeout:5000,windowsHide:true}).trim();
      return /^\d+$/.test(value)?'windows:'+value:null;
    }
  } catch {}
  return null; // Unknown identity is never evidence that a live PID is stale.
}
function ownerDead(owner) {
  if(!Number.isSafeInteger(owner?.pid)||owner.pid<1) return false;
  try {process.kill(owner.pid,0);}catch(e){return e.code==='ESRCH';}
  const current=processBirth(owner.pid);
  return !!(owner.birth&&current&&owner.birth!==current);
}
function leaseError(code,message){const e=Error(message);e.code=code;return e;}
function acquireProcessLease(base,{maxGenerations=256}={}) {
  const parent=path.dirname(base);fs.mkdirSync(parent,{recursive:true,mode:0o700});
  const body=JSON.stringify({version:2,pid:process.pid,birth:processBirth(process.pid),nonce:randomUUID()});
  const prepared=path.join(parent,'.lease-'+randomUUID()+'.tmp');
  fs.writeFileSync(prepared,body,{flag:'wx',mode:0o600});
  let file=base;
  try {
    for(let generation=0;generation<maxGenerations;generation++) {
      try {
        // NTFS and POSIX hardlink creation atomically publishes complete bytes.
        // Do not fall back to open('wx') + write: a crash would leave empty lock.
        fs.linkSync(prepared,file);
        let released=false;
        return {file,release(){
          if(released)return;released=true;
          try {if(fs.readFileSync(file,'utf8')===body)fs.unlinkSync(file);}catch(e){if(e.code!=='ENOENT')throw e;}
        }};
      } catch(e) {
        if(e.code!=='EEXIST')throw e;
        let stat;try{stat=fs.lstatSync(file);}catch(e){if(e.code==='ENOENT'){generation--;continue;}throw e;}
        if(stat.isSymbolicLink())throw leaseError('LEASE_RECOVERY_REQUIRED','Symlink lease rejected: '+file);
        let previous,owner;
        try {previous=fs.readFileSync(file,'utf8');owner=JSON.parse(previous);}catch(e) {
          if(e.code==='ENOENT'){generation--;continue;}
          throw leaseError('LEASE_RECOVERY_REQUIRED','Incomplete legacy lease requires host recovery with all old owners stopped: '+file);
        }
        if(!Number.isSafeInteger(owner?.pid)||owner.pid<1)throw leaseError('LEASE_RECOVERY_REQUIRED','Invalid lease owner: '+file);
        if(!ownerDead(owner))throw leaseError('LEASE_BUSY','Lease is owned by a live or unverifiable process: '+owner.pid);
        // The stale file stays immutable. Competing reclaimers converge on one
        // successor; neither can unlink the other's newly published claim.
        file=base+'.next-'+sha(previous);
      }
    }
    throw leaseError('LEASE_RECOVERY_REQUIRED','Lease generation limit reached; inspect abandoned claims: '+base);
  } finally {fs.unlinkSync(prepared);}
}
module.exports={acquireProcessLease,processBirth,ownerDead};
