// resource-probe.mjs — M5-2 candidate. Node ESM. No install, no network, non-destructive.
// Separates MEASURED / ESTIMATED / UNAVAILABLE(null+reason). Fixed paths/PIDs/GPU ids are NOT assumed.
import os from 'node:os';
import fs from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';

const exec=promisify(execFile);

const now = () => Date.now();
const num = v => (typeof v === 'number' && Number.isFinite(v)) ? v : null;

async function run(exe, args, timeoutMs=4000) {
  const t = now();
  try {
    const {stdout:out} = await exec(exe, args, {encoding:'utf8', timeout:timeoutMs, windowsHide:true, shell:false, maxBuffer:2*1024*1024});
    return {ok:true, stdout:out, stderr:'', elapsedMs:now()-t, exe, args};
  } catch (e) {
    return {ok:false, stdout:e.stdout??'', stderr:String(e.stderr??e.message??e), elapsedMs:now()-t, exe, args, code:e.status??null};
  }
}
async function findExe(candidates) {
  const windows = process.platform === 'win32';
  const where = (process.env.SystemRoot ?? 'C:/Windows') + '/System32/where.exe';
  async function exists(file) {
    try { await fs.access(file); return true; } catch { return false; }
  }
  for (const candidate of candidates) {
    if (windows && await exists(where)) {
      const r = await run(where,[candidate],3000);
      if (r.ok) {
        for (const filename of r.stdout.split(/\r?\n/).map(s=>s.trim()).filter(Boolean)) {
          if (await exists(filename)) return filename;
        }
      }
    }
    for (const directory of (process.env.PATH??'').split(windows?';':':').filter(Boolean)) {
      const filename = directory+'/'+candidate;
      if (await exists(filename)) return filename;
    }
  }
  return null;
}

// ---- CPU / RAM / commit / paging ----
export async function probeCpuRam() {
  const out = {measured:true, basis:'os module + Windows PowerShell Get-Counter/CIM', counters:{}};
  out.totalRamBytes = os.totalmem();
  out.freeRamBytes = os.freemem();
  out.cpuCount = os.cpus().length;
  out.loadAvg1 = os.loadavg()[0];
  out.uptimeSec = os.uptime();
  // Windows specific non-destructive counters (best-effort)
  if (process.platform === 'win32') {
    const osInfo = await run('powershell.exe', ['-NoProfile','-NonInteractive','-Command',
      "$cs=Get-CimInstance Win32_OperatingSystem; " +
      "[pscustomobject]@{FreePhysicalMemory=$cs.FreePhysicalMemory*1024;TotalVisibleMemorySize=$cs.TotalVisibleMemorySize*1024;" +
      "TotalVirtualMemorySize=$cs.TotalVirtualMemorySize*1024;FreeVirtualMemory=$cs.FreeVirtualMemory*1024} | ConvertTo-Json -Compress"], 5000);
    if (osInfo.ok) {
      try {
        const j = JSON.parse(osInfo.stdout.trim());
        out.counters.freePhysicalBytes = num(j.FreePhysicalMemory);
        out.counters.totalVisibleBytes = num(j.TotalVisibleMemorySize);
        out.counters.totalVirtualBytes = num(j.TotalVirtualMemorySize);
        out.counters.freeVirtualBytes = num(j.FreeVirtualMemory);
      } catch { out.counters.parseError = 'cim-json-parse-failed'; }
    } else out.counters.cimError = osInfo.stderr.slice(0,200);

    // paging / commit
    const page = await run('powershell.exe', ['-NoProfile','-NonInteractive','-Command',
      "$c=Get-CimInstance Win32_PageFileUsage -ErrorAction SilentlyContinue; " +
      "if($c){$a=@();foreach($p in $c){$a+=[pscustomobject]@{Name=$p.Name;AllocatedBaseSize=$p.AllocatedBaseSize;CurrentUsage=$p.CurrentUsage;PeakUsage=$p.PeakUsage}};" +
      "$a | ConvertTo-Json -Compress} else {'[]'}"], 5000);
    if (page.ok) {
      try { out.paging = JSON.parse(page.stdout.trim() || '[]'); } catch { out.paging = []; }
    } else { out.paging = null; out.pagingReason = 'cim-pagefile-unavailable'; }
  } else {
    // POSIX best-effort
    const meminfo = await fs.readFile('/proc/meminfo','utf8').catch(()=>null);
    if (meminfo) {
      const pick = k => { const m = meminfo.match(new RegExp('^'+k+':\\s+(\\d+) kB','m')); return m ? Number(m[1])*1024 : null; };
      out.counters.memAvailableBytes = pick('MemAvailable');
      out.counters.memTotalBytes = pick('MemTotal');
      out.counters.swapTotalBytes = pick('SwapTotal');
      out.counters.swapFreeBytes = pick('SwapFree');
    } else { out.counters.procMeminfoReason = 'not-readable'; }
  }
  return out;
}

// ---- GPU (nvidia-smi) — unavailable => null + reason, NEVER fabricated ----
export async function probeGpu() {
  const out = {measured:false, basis:'nvidia-smi if present; else UNAVAILABLE', gpus:[], unavailableReason:null};
  const exe = await findExe(['nvidia-smi','nvidia-smi.exe']);
  if (!exe) { out.unavailableReason = 'nvidia-smi-not-found'; return out; }
  const r = await run(exe, ['--query-gpu=index,name,memory.total,memory.used,memory.free,utilization.gpu,utilization.memory,temperature.gpu,power.draw,power.limit',
    '--format=csv,noheader,nounits'], 5000);
  if (!r.ok) { out.unavailableReason = 'nvidia-smi-failed: '+r.stderr.slice(0,160); return out; }
  const rows = r.stdout.split(/\r?\n/).map(s=>s.trim()).filter(Boolean);
  for (const row of rows) {
    const c = row.split(',').map(s=>s.trim());
    if (c.length < 10) continue;
    out.gpus.push({
      index:Number(c[0]), name:c[1],
      totalVramMiB:num(Number(c[2])), usedVramMiB:num(Number(c[3])), freeVramMiB:num(Number(c[4])),
      utilGpuPct:num(Number(c[5])), utilMemPct:num(Number(c[6])),
      tempC:num(Number(c[7])), powerW:num(Number(c[8])), powerLimitW:num(Number(c[9]))
    });
  }
  out.measured = out.gpus.length > 0;
  // Shared/committed VRAM and PCIe bandwidth are NOT exposed here; do NOT fabricate.
  out.note = 'Per-GPU dedicated VRAM from nvidia-smi. WDDM shared VRAM and PCIe throughput are UNAVAILABLE via this probe; treat as unknown, not 0.';
  return out;
}

// ---- SSD / storage ----
export async function probeStorage(paths=[process.cwd()]) {
  const out = {measured:true, basis:'fs.statfs (Node 18.15+) best effort', volumes:[]};
  const resolved = await Promise.all(paths.map(async p=>{try{return await fs.realpath(p);}catch{return p;}}));
  const cand = [...new Set(resolved)];
  for (const v of cand) {
    try {
      if (typeof fs.statfs === 'function') {
        const s = await fs.statfs(v);
        out.volumes.push({path:v, totalBytes:Number(s.blocks)*Number(s.bsize), freeBytes:Number(s.bavail)*Number(s.bsize), bsize:Number(s.bsize), files:Number(s.files??0)});
      } else { out.volumes.push({path:v, unavailableReason:'statfs-not-available'}); }
    } catch (e) { out.volumes.push({path:v, error:String(e.message).slice(0,120)}); }
  }
  // Actual read/write throughput and IOPS are UNAVAILABLE here; a benchmark needs explicit host approval.
  out.note = 'Capacity/free from statfs. Throughput/IOPS/queue-depth are UNAVAILABLE without an approved timed IO probe.';
  return out;
}

// ---- model/KV observation via local Ollama (non-destructive list+show) ----
export async function probeModels(endpoint = 'http://127.0.0.1:11434', timeoutMs = 4000) {
  const out = {measured:false, basis:'ollama /api/tags + /api/show loopback only', models:[], unavailableReason:null};
  try {
    const url = new URL(endpoint);
    if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || !['127.0.0.1', 'localhost', '[::1]'].includes(url.hostname)) {
      out.unavailableReason = 'non-loopback-endpoint-rejected'; return out;
    }
    if (!Number.isSafeInteger(timeoutMs) || timeoutMs <= 0) throw Error('Invalid timeout');
    async function request(route, init={}) {
      const res = await fetch(endpoint.replace(/\/$/,'')+'/api/'+route, {...init, redirect:'error', signal:AbortSignal.timeout(timeoutMs)});
      if (!res.ok) throw Error('HTTP '+res.status);
      return res.json();
    }
    const tags = await request('tags', {method:'GET'});
    for (const m of (tags?.models??[])) {
      const id = m.name ?? m.model; if (!id) continue;
      const remote = Boolean(m.remote_model || m.remote_host);
      const rec = {id, digest:m.digest??null, sizeBytes:num(m.size), remote};
      if (!remote) {
        try {
          const j = await request('show', {method:'POST', headers:{'Content-Type':'application/json'}, body:JSON.stringify({model:id})});
          {
            const mi = j?.model_info ?? {};
            const ctxKey = Object.keys(mi).find(k=>/context_length$/i.test(k));
            rec.contextLength = ctxKey ? num(Number(mi[ctxKey])) : null;
            rec.contextLengthSource = ctxKey ?? null;
            rec.details = j?.details ?? null;
            // KV geometry if exposed
            rec.kvGeometry = {
              blockCount: num(Number(mi[ctxKey?.replace('context_length','block_count')??'']??NaN)),
              headCount: num(Number(Object.entries(mi).find(([k])=>/attention\.head_count$/.test(k))?.[1]??NaN)),
              headCountKv: num(Number(Object.entries(mi).find(([k])=>/attention\.head_count_kv$/.test(k))?.[1]??NaN)),
              keyLength: num(Number(Object.entries(mi).find(([k])=>/attention\.key_length$/.test(k))?.[1]??NaN)),
              valueLength: num(Number(Object.entries(mi).find(([k])=>/attention\.value_length$/.test(k))?.[1]??NaN)),
              embeddingLength: num(Number(Object.entries(mi).find(([k])=>/embedding_length$/.test(k))?.[1]??NaN)),
              raw: mi
            };
          }
        } catch (e) { rec.showError = String(e.message).slice(0,120); }
      }
      out.models.push(rec);
    }
    out.measured = out.models.length > 0;
  } catch (e) { out.unavailableReason = 'ollama-unreachable: '+String(e.message).slice(0,160); }
  return out;
}

export async function takeSnapshot(opts={}) {
  const [cpuRam,gpu,storage,models]=await Promise.all([
    probeCpuRam(),probeGpu(),probeStorage(opts.storagePaths??[process.cwd()]),
    probeModels(opts.ollamaUrl??'http://127.0.0.1:11434',opts.modelTimeoutMs??4000)
  ]);
  const snap = {
    schema: 1, at: new Date().toISOString(), scope: opts.scope ?? 'local-host',
    sampling: {intervalMs: opts.intervalMs ?? null, aggregation: opts.aggregation ?? 'single-shot'},
    cpuRam,gpu,storage,models
  };
  snap.missing = {
    sharedVram: 'UNAVAILABLE (WDDM shared not exposed; do NOT sum with RAM)',
    pcieBandwidth: 'UNAVAILABLE',
    ssdThroughput: 'UNAVAILABLE without approved IO probe',
    temperature: snap.gpu.gpus.length ? 'GPU temp from nvidia-smi' : 'CPU temp UNAVAILABLE'
  };
  return snap;
}
