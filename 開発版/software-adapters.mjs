/**
 * software-adapters.mjs — Grok-60 full 46-item adapters + individual verify + batch harness
 * Detection alone is not completion. Each item has executeAdapter + verifyAdapter.
 * Windows/real-app paths marked NOT_RUN when environment cannot execute.
 */
import { execFileSync, spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync, readdirSync, rmSync, realpathSync } from "node:fs";
import { join, basename, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { tmpdir } from "node:os";

const __dirname = dirname(fileURLToPath(import.meta.url));
const WORK = process.env.MYAI2_ADAPTER_WORK || join(tmpdir(), "myai2-adapters-" + process.pid);
mkdirSync(WORK, { recursive: true });

const sha256 = buf => createHash("sha256").update(buf).digest("hex");
function run(cmd, args = [], opts = {}) {
  try {
    const r = spawnSync(cmd, args, {
      encoding: "utf8", timeout: opts.timeout || 30000,
      maxBuffer: 8 * 1024 * 1024, windowsHide: true,
      env: { ...Object.fromEntries(Object.entries(process.env).filter(([key])=>/^(PATH|PATHEXT|SystemRoot|WINDIR|COMSPEC|LANG|LC_[A-Z_]+|TEMP|TMP|TMPDIR|HOME|USERPROFILE|APPDATA|LOCALAPPDATA|ProgramFiles(?:\(x86\))?|JAVA_HOME)$/i.test(key))), ...(opts.env || {}) },
      cwd: opts.cwd || WORK
    });
    return {
      started: !r.error, exit: r.status, signal: r.signal,
      stdout: (r.stdout || "").trim(), stderr: (r.stderr || "").trim(),
      error: r.error ? String(r.error.message) : null, ms: 0
    };
  } catch (e) {
    return { started: false, exit: -1, stdout: "", stderr: "", error: String(e.message), ms: 0 };
  }
}

// Catalog (ID, name, key, kind, detect candidates, individual test intent)
const CATALOG = [
  { id: 1, name: "Visual Studio Community", key: "vs-community", kind: "ide", platform: "win" },
  { id: 2, name: "Visual Studio Code", key: "vscode", kind: "editor", platform: "any" },
  { id: 3, name: "Git for Windows", key: "git", kind: "cli", platform: "any" },
  { id: 4, name: "Git LFS", key: "git-lfs", kind: "cli", platform: "any" },
  { id: 5, name: "GitHub CLI", key: "gh", kind: "cli", platform: "any" },
  { id: 6, name: "Python 3.13", key: "python313", kind: "runtime", platform: "any" },
  { id: 7, name: "Python 3.12", key: "python312", kind: "runtime", platform: "any" },
  { id: 8, name: "Node.js LTS", key: "node", kind: "runtime", platform: "any" },
  { id: 9, name: "PowerShell 7", key: "pwsh", kind: "cli", platform: "any" },
  { id: 10, name: "CMake", key: "cmake", kind: "build", platform: "any" },
  { id: 11, name: "Ninja", key: "ninja", kind: "build", platform: "any" },
  { id: 12, name: "Eclipse Temurin OpenJDK 21", key: "jdk21", kind: "runtime", platform: "any" },
  { id: 13, name: "7-Zip", key: "7z", kind: "cli", platform: "any" },
  { id: 14, name: "FFmpeg", key: "ffmpeg", kind: "media", platform: "any" },
  { id: 15, name: "AutoHotkey v2", key: "ahk", kind: "gui-script", platform: "win" },
  { id: 16, name: "OBS Studio", key: "obs", kind: "media", platform: "win" },
  { id: 17, name: "Unity Hub", key: "unity-hub", kind: "game", platform: "win" },
  { id: 18, name: "Unity CLI", key: "unity-cli", kind: "game", platform: "win" },
  { id: 19, name: "Unity Editor LTS＋Windows IL2CPP", key: "unity-editor", kind: "game", platform: "win" },
  { id: 20, name: "Godot Standard", key: "godot", kind: "game", platform: "any" },
  { id: 21, name: "Krita", key: "krita", kind: "image", platform: "any" },
  { id: 22, name: "Inkscape", key: "inkscape", kind: "image", platform: "any" },
  { id: 23, name: "Shotcut", key: "shotcut", kind: "media", platform: "any" },
  { id: 24, name: "REAPER", key: "reaper", kind: "audio", platform: "win" },
  { id: 25, name: "Audacity", key: "audacity", kind: "audio", platform: "any" },
  { id: 26, name: "LibreOffice", key: "libreoffice", kind: "office", platform: "any" },
  { id: 27, name: "Zotero", key: "zotero", kind: "research", platform: "any" },
  { id: 28, name: "Obsidian", key: "obsidian", kind: "notes", platform: "any" },
  { id: 29, name: "DuckDB CLI", key: "duckdb-cli", kind: "data", platform: "any" },
  { id: 30, name: "QGIS LTR", key: "qgis", kind: "geo", platform: "any" },
  { id: 31, name: "diagrams.net Desktop", key: "drawio", kind: "diagram", platform: "any" },
  { id: 32, name: "Ollama", key: "ollama", kind: "llm", platform: "any" },
  { id: 33, name: "LM Studio", key: "lmstudio", kind: "llm", platform: "any" },
  { id: 34, name: "llama.cpp", key: "llamacpp", kind: "llm", platform: "any" },
  { id: 35, name: "ComfyUI NVIDIA Portable", key: "comfyui", kind: "image-gen", platform: "win" },
  { id: 36, name: "whisper.cpp", key: "whispercpp", kind: "asr", platform: "any" },
  { id: 37, name: "Tesseract OCR", key: "tesseract", kind: "ocr", platform: "any" },
  { id: 38, name: "Steamworks SDK", key: "steamworks", kind: "sdk", platform: "win" },
  { id: 39, name: "JupyterLab", key: "jupyter", kind: "notebook", platform: "any" },
  { id: 40, name: "DuckDB Python", key: "duckdb-py", kind: "data", platform: "any" },
  { id: 41, name: "Open WebUI", key: "openwebui", kind: "llm-ui", platform: "any" },
  { id: 42, name: "Open WebUI Desktop", key: "openwebui-desktop", kind: "llm-ui", platform: "any" },
  { id: 43, name: "faster-whisper", key: "faster-whisper", kind: "asr", platform: "any" },
  { id: 44, name: "OpenAI Whisper", key: "openai-whisper", kind: "asr", platform: "any" },
  { id: 45, name: "MCP Python SDK", key: "mcp-python", kind: "sdk", platform: "any" },
  { id: 46, name: "Playwright＋Chromium", key: "playwright", kind: "browser", platform: "any" }
];

function which(names) {
  for (const n of names) {
    const r = run(process.platform === "win32" ? "where" : "which", [n]);
    if (r.exit === 0 && r.stdout) {
      const p = r.stdout.split(/\r?\n/)[0].trim();
      if (p && existsSync(p)) return p;
    }
  }
  return null;
}

// --- Detection ---
function detect(item, overrides = {}) {
  const candidates = {
    git: ["git"], "git-lfs": ["git-lfs"], gh: ["gh"],
    python313: ["python3.13", "python"], python312: ["python3.12", "python3"],
    node: ["node"], pwsh: ["pwsh", "powershell"],
    cmake: ["cmake"], ninja: ["ninja"], jdk21: ["java"],
    "7z": ["7z", "7za"], ffmpeg: ["ffmpeg"],
    duckdbcli: ["duckdb"], "duckdb-cli": ["duckdb"],
    tesseract: ["tesseract"], ollama: ["ollama"],
    godot: ["godot", "godot4"], vscode: ["code", "code.cmd"],
    libreoffice: ["soffice", "libreoffice"],
    inkscape: ["inkscape"], krita: ["krita"],
    shotcut: ["shotcut"], audacity: ["audacity"],
    jupyter: ["jupyter"], "mcp-python": ["python", "python3"],
    playwright: ["playwright"]
  };
  const names = candidates[item.key] || [item.key];
  const official=canonical.find(x=>x.id===item.id);
  const hints=official?.hint?[process.env.ProgramFiles,process.env['ProgramFiles(x86)'],process.env.LOCALAPPDATA].filter(Boolean).map(r=>join(r,official.hint)):[];
  const p = which([...names,...(official?.command?[official.command]:[])])||hints.find(x=>existsSync(x));
  if (Object.hasOwn(overrides,item.key)) {
    const requested=overrides[item.key];
    if (typeof requested!=="string"||!p||!existsSync(requested)||realpathSync(requested)!==realpathSync(p)) {
      return {path:null,source:"UNAPPROVED_OVERRIDE"};
    }
  }
  return p ? { path: p, source: "path" } : { path: null, source: "not_found" };
}

// --- Individual execute + verify for each ---
const adapters = {};

function makeResult(item, phase, ok, detail, evidence = {}) {
  return {
    id: item.id, key: item.key, name: item.name,
    phase, status: ok ? "PASS" : (detail?.includes("NOT_RUN") ? "NOT_RUN" : "FAIL"),
    detail, evidence, ts: new Date().toISOString()
  };
}

// Generic CLI compute test (17*19=323)
function cliCompute(item, exe, args, expected = "323") {
  if (!exe) return makeResult(item, "execute", false, "executable not found");
  const r = run(exe, args);
  const pass = r.exit === 0 && r.stdout.trim() === expected;
  return makeResult(item, "execute", pass, pass ? "compute ok" : `exit=${r.exit} out=${r.stdout.slice(0,100)}`, { stdout: r.stdout.slice(0,200), expected });
}

adapters.git = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "git not found");
  const dir = join(WORK, "git-iso-" + randomUUID().slice(0, 8));
  mkdirSync(dir, { recursive: true });
  const r1 = run(det.path, ["init"], { cwd: dir });
  writeFileSync(join(dir, "a.txt"), "hello");
  const r2 = run(det.path, ["add", "a.txt"], { cwd: dir });
  const r3 = run(det.path, ["-c", "user.email=t@t", "-c", "user.name=t", "commit", "-m", "t"], { cwd: dir });
  const r4 = run(det.path, ["rev-parse", "HEAD"], { cwd: dir });
  const ok = r1.exit === 0 && r2.exit === 0 && r3.exit === 0 && r4.exit === 0 && /^[a-f0-9]{40}$/.test(r4.stdout);
  return makeResult(item, "execute", ok, ok ? "isolated commit ok" : "git ops failed", { head: r4.stdout });
};

adapters["git-lfs"] = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "git-lfs not found");
  const r = run(det.path, ["version"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || r.error || "version");
};

adapters.gh = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "gh not found");
  const r = run(det.path, ["--version"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || r.error);
};

adapters.python313 = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "python3.13 not found");
  const r = run(det.path, ["-c", "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}', 17*19)"]);
  const ok = r.exit === 0 && r.stdout.includes("3.13") && r.stdout.includes("323");
  return makeResult(item, "execute", ok, ok ? "version+compute" : r.stdout || r.error);
};
adapters.python312 = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "python3.12 not found");
  const r = run(det.path, ["-c", "import sys; print(f'{sys.version_info.major}.{sys.version_info.minor}', 17*19)"]);
  const ok = r.exit === 0 && r.stdout.includes("3.12") && r.stdout.includes("323");
  return makeResult(item, "execute", ok, ok ? "version+compute" : r.stdout || r.error);
};
adapters.node = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "node not found");
  const r = run(det.path, ["-e", "console.log(17*19)"]);
  return makeResult(item, "execute", r.exit === 0 && r.stdout.trim() === "323", r.stdout || r.error);
};
adapters.pwsh = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "pwsh not found");
  const r = run(det.path, ["-NoProfile", "-NonInteractive", "-Command", "[Console]::Write(17*19)"]);
  return makeResult(item, "execute", r.exit === 0 && r.stdout.trim() === "323", r.stdout || r.error);
};
adapters.cmake = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "cmake not found");
  const r = run(det.path, ["--version"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout.split("\n")[0] || r.error);
};
adapters.ninja = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "ninja not found");
  const r = run(det.path, ["--version"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || r.error);
};
adapters.jdk21 = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "java not found");
  const r = run(det.path, ["-version"]);
  // version goes to stderr
  const out = (r.stderr || r.stdout || "");
  return makeResult(item, "execute", r.exit === 0 && /version "?21/.test(out), out.slice(0, 120));
};
adapters["7z"] = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "7z not found");
  const src = join(WORK, randomUUID()+".txt");
  writeFileSync(src, "payload-" + randomUUID());
  const arch = join(WORK, randomUUID()+".7z");
  const r1 = run(det.path, ["a", arch, src]);
  const r2 = run(det.path, ["t", arch]);
  return makeResult(item, "execute", r1.exit === 0 && r2.exit === 0, "archive+test");
};
adapters.ffmpeg = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "ffmpeg not found");
  const out = join(WORK, randomUUID()+".wav");
  const r = run(det.path, ["-y", "-f", "lavfi", "-i", "sine=frequency=440:duration=0.1", out], { timeout: 15000 });
  const ok = r.exit === 0 && existsSync(out);
  return makeResult(item, "execute", ok, ok ? "sine wav generated" : (r.stderr || r.error || "").slice(0, 150));
};
adapters["duckdb-cli"] = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "duckdb not found");
  const r = run(det.path, ["-csv", "-noheader", ":memory:", "SELECT 17*19;"]);
  return makeResult(item, "execute", r.exit === 0 && r.stdout.trim() === "323", r.stdout || r.error);
};
adapters.tesseract = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "tesseract not found");
  const r = run(det.path, ["--version"]);
  return makeResult(item, "execute", r.exit === 0, (r.stdout || r.stderr || "").slice(0, 100));
};
adapters.ollama = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "ollama not found");
  const r = run(det.path, ["--version"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || r.error);
};
adapters.vscode = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "code not found");
  const r = run(det.path, ["--version"]);
  return makeResult(item, "execute", r.exit === 0, (r.stdout || "").split("\n")[0]);
};
adapters.godot = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "godot not found");
  const r = run(det.path, ["--version"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || r.error);
};

// Windows-only or heavy: mark NOT_RUN on non-Windows or missing
function notRunWin(item, reason = "Windows/real-app required; current env cannot execute") {
  return makeResult(item, "execute", false, "NOT_RUN: " + reason);
}

["vs-community", "ahk", "obs", "unity-hub", "unity-cli", "unity-editor", "reaper", "steamworks", "comfyui", "lmstudio", "openwebui-desktop"].forEach(k => {
  adapters[k] = (item) => notRunWin(item);
});

// Fallbacks for remaining
adapters.krita = (item, det) => det.path ? makeResult(item, "execute", false, "NOT_RUN: detection only " + det.path) : makeResult(item, "execute", false, "NOT_RUN: krita binary not in PATH");
adapters.inkscape = (item, det) => det.path ? makeResult(item, "execute", false, "NOT_RUN: detection only") : makeResult(item, "execute", false, "NOT_RUN: inkscape not in PATH");
adapters.shotcut = (item, det) => det.path ? makeResult(item, "execute", false, "NOT_RUN: detection only") : makeResult(item, "execute", false, "NOT_RUN: shotcut not in PATH");
adapters.audacity = (item, det) => det.path ? makeResult(item, "execute", false, "NOT_RUN: detection only") : makeResult(item, "execute", false, "NOT_RUN: audacity not in PATH");
adapters.libreoffice = (item, det) => {
  if (!det.path) return makeResult(item, "execute", false, "NOT_RUN: soffice not in PATH");
  const r = run(det.path, ["--version"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || r.error);
};
adapters.zotero = (item) => makeResult(item, "execute", false, "NOT_RUN: GUI/app launch not automated here");
adapters.obsidian = (item) => makeResult(item, "execute", false, "NOT_RUN: GUI/app launch not automated here");
adapters.qgis = (item) => makeResult(item, "execute", false, "NOT_RUN: QGIS binary not probed in this env");
adapters.drawio = (item) => makeResult(item, "execute", false, "NOT_RUN: diagrams.net desktop not probed");
adapters.llamacpp = (item) => makeResult(item, "execute", false, "NOT_RUN: llama.cpp binary not in PATH");
adapters.whispercpp = (item) => makeResult(item, "execute", false, "NOT_RUN: whisper.cpp not in PATH");
adapters.jupyter = (item, det) => {
  const r = run("jupyter", ["--version"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || "jupyter not found");
};
adapters["duckdb-py"] = (item) => {
  const r = run("python3", ["-c", "import duckdb; print(duckdb.__version__)"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || r.error || "duckdb module missing");
};
adapters.openwebui = (item) => makeResult(item, "execute", false, "NOT_RUN: service/container not started");
adapters["faster-whisper"] = (item) => {
  const r = run("python3", ["-c", "import faster_whisper; print('ok')"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || "module missing");
};
adapters["openai-whisper"] = (item) => {
  const r = run("python3", ["-c", "import whisper; print('ok')"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || "module missing");
};
adapters["mcp-python"] = (item) => {
  const r = run("python3", ["-c", "import mcp; print(getattr(mcp,'__version__','ok'))"]);
  return makeResult(item, "execute", r.exit === 0, r.stdout || "mcp package missing");
};
adapters.playwright = (item, det) => {
  // No implicit npx download. Prefer already-installed local binary only.
  const local = which(["playwright"]);
  if (!local) return makeResult(item, "execute", false, "NOT_RUN: playwright binary not preinstalled (npx implicit DL forbidden)");
  const r = run(local, ["--version"], { timeout: 15000 });
  return makeResult(item, "execute", r.exit === 0, r.stdout || r.error || "version failed", { path: local });
};

// Functional evidence is distinct from version/import probes.
const versionOnly=new Set(["git-lfs","gh","tesseract","ollama","vscode","godot","libreoffice","jupyter","faster-whisper","openai-whisper","mcp-python","playwright"]);
const originalExecute=Object.fromEntries([...versionOnly].filter(k=>adapters[k]).map(k=>[k,adapters[k]]));
for(const [k,fn] of Object.entries(originalExecute))adapters[k]=(item,det)=>{
  const r=fn(item,det);return r.status==="PASS"?{...r,status:"NOT_RUN",phase:"probe",detail:"NOT_RUN: version/import only; "+r.detail}:r;
};
function isolated(item,det,fn){if(!det.path)return makeResult(item,"execute",false,"NOT_RUN: not located");const dir=join(WORK,randomUUID());mkdirSync(dir);try{return fn(dir);}catch(e){return makeResult(item,"execute",false,String(e.message));}}
adapters.cmake=(item,det)=>isolated(item,det,dir=>{const f=join(dir,"calc.cmake");writeFileSync(f,"math(EXPR V \"17*19\")\nfile(WRITE result.txt \"${V}\")\n");const r=run(det.path,["-P",f],{cwd:dir});const result=existsSync(join(dir,"result.txt"))?readFileSync(join(dir,"result.txt"),"utf8"):null;return makeResult(item,"execute",r.exit===0&&result==="323","CMake script output",{result});});
adapters.ninja=(item,det)=>isolated(item,det,dir=>{const node=process.execPath.replaceAll("$","$$");writeFileSync(join(dir,"build.ninja"),`rule calc\n  command = "${node}" -e "require('fs').writeFileSync('result.txt',String(17*19))"\nbuild result.txt: calc\n`);const r=run(det.path,["-f","build.ninja"],{cwd:dir});const result=existsSync(join(dir,"result.txt"))?readFileSync(join(dir,"result.txt"),"utf8"):null;return makeResult(item,"execute",r.exit===0&&result==="323","Ninja output",{result});});
adapters["duckdb-py"]=(item,det)=>{const exe=det.path||which(["python3.13","python3.12","python","python3"]);return cliCompute(item,exe,["-c","import duckdb; print(duckdb.sql('select 17*19').fetchone()[0])"]);};
adapters.jdk21=(item,det)=>isolated(item,det,dir=>{const f=join(dir,"Calc.java");writeFileSync(f,"class Calc { public static void main(String[] a) { System.out.print(17*19); } }");const v=run(det.path,["-version"]),r=run(det.path,[f],{cwd:dir});return makeResult(item,"execute",v.exit===0&&/version \"?21(?:\.|\")/.test(v.stderr+v.stdout)&&r.exit===0&&r.stdout.trim()==="323","Java source execution",{version:v.stderr,output:r.stdout});});
// Public API

// --- Composite chains (3+ real software) with failure recovery + evidence ---
const COMPOSITE_CHAINS = [
  {
    id: "git-node-python",
    name: "git + node + python compute chain",
    steps: ["git", "node", "python313"],
    recovery: ["python312"]
  },
  {
    id: "ffmpeg-python-node",
    name: "ffmpeg probe + python + node",
    steps: ["ffmpeg", "python313", "node"],
    recovery: ["python312"]
  },
  {
    id: "cmake-ninja-node",
    name: "cmake + ninja + node",
    steps: ["cmake", "ninja", "node"],
    recovery: []
  }
];

export function listCompositeChains() {
  return COMPOSITE_CHAINS.map(c => ({ id: c.id, name: c.name, steps: c.steps.slice(), recovery: (c.recovery||[]).slice() }));
}

export function runCompositeChain(chainIdOrObj, overrides = {}) {
 const chain=typeof chainIdOrObj==="string"?COMPOSITE_CHAINS.find(c=>c.id===chainIdOrObj):chainIdOrObj;
 if(!chain)throw Error("unknown composite chain");
 const steps=[];let completed=0;
 for(const key of chain.steps){let r=executeOne(key,overrides);steps.push(r);
   if(r.status!=="PASS"&&key==="python313"&&chain.recovery?.includes("python312")){r=executeOne("python312",overrides);steps.push({...r,recovery:true,replaces:key});}
   if(r.status!=="PASS")break;completed++;
 }
 return {id:chain.id,name:chain.name,status:completed===chain.steps.length?"PASS":"FAIL",steps,evidence:{completed,required:chain.steps.length,scope:"ordered independent capability probes, not shared-artifact workflow",hashes:steps.map(r=>sha256(JSON.stringify(r)))},ts:new Date().toISOString()};
}

export function runAllCompositeChains(overrides = {}) {
  return COMPOSITE_CHAINS.map(c => {
    try { return runCompositeChain(c, overrides); }
    catch (e) { return { id: c.id, status: "FAIL", detail: e.message }; }
  });
}

const canonical=JSON.parse(readFileSync(new URL('./software-catalog.json',import.meta.url),'utf8'));
export function executeSharedWorkflow(){
 const dir=join(WORK,'workflow-'+randomUUID());mkdirSync(dir);const input=[{category:'A',amount:7},{category:'B',amount:3},{category:'A',amount:5}];writeFileSync(join(dir,'input.json'),JSON.stringify(input));
 const steps=[];const node=process.execPath;const py=detect(CATALOG.find(x=>x.id===6)).path||detect(CATALOG.find(x=>x.id===7)).path;const git=detect(CATALOG.find(x=>x.id===3)).path;
 if(!py||!git)return {status:'NOT_RUN',reason:'Existing Python and Git required for this particular route',steps};
 const invoke=(name,exe,args)=>{const r=run(exe,args,{cwd:dir});steps.push({name,exit:r.exit,error:r.error,stdout:r.stdout});if(r.exit!==0)throw Error(name+' failed');};
 try{invoke('Node',node,['-e',"const f=require('fs');const rows=JSON.parse(f.readFileSync('input.json'));f.writeFileSync('rows.json',JSON.stringify(rows.map(x=>[x.category,x.amount])))"]);
 invoke('Python',py,['-c',"import json; from collections import defaultdict; s=defaultdict(int); [s.__setitem__(k,s[k]+v) for k,v in json.load(open('rows.json'))]; json.dump(dict(s),open('result.json','w'),sort_keys=True)"]);
 invoke('Git init',git,['init','-q']);invoke('Git stage',git,['add','input.json','rows.json','result.json']);invoke('Git readback',git,['show',':result.json']);
 const independent={};for(const x of input)independent[x.category]=(independent[x.category]||0)+x.amount;const actual=JSON.parse(steps.at(-1).stdout);const match=JSON.stringify(actual)===JSON.stringify(independent);const raw=readFileSync(join(dir,'result.json'));const bytesMatch=steps.at(-1).stdout===raw.toString('utf8');return {status:match&&bytesMatch?'PASS':'FAIL',steps,actual,expected:independent,artifactSHA256:sha256(raw),sharedArtifacts:['input.json','rows.json','result.json'],directory:dir};
 }catch(e){return {status:'FAIL',steps,reason:String(e.message),directory:dir};}
}
export function listCatalog() {
  return CATALOG.map(c => ({...canonical.find(x=>x.id===c.id), adapterKey:c.key,kind:c.kind,platform:c.platform}));
}

export function detectAll(overrides = {}) {
  return CATALOG.map(item => {
    const det = detect(item, overrides);
    return { ...item, detection: det };
  });
}

export function executeOne(idOrKey, overrides = {}) {
  const item = CATALOG.find(c => c.id === idOrKey || c.key === idOrKey || canonical.find(x=>x.id===c.id)?.key===idOrKey);
  if (!item) throw Error("Unknown software id/key: " + idOrKey);
  const det = detect(item, overrides);
  if(det.source==="UNAPPROVED_OVERRIDE")return makeResult(item,"execute",false,"Override is outside the discovered executable binding");
  const fn = adapters[item.key] || ((it) => makeResult(it, "execute", false, "no adapter implemented"));
  return fn(item, det);
}

export function executeAll(overrides = {}, opts = {}) {
  const results = [];
  for (const item of CATALOG) {
    try {
      results.push(executeOne(item.id, overrides));
    } catch (e) {
      results.push(makeResult(item, "execute", false, "exception: " + e.message));
    }
    if (opts.stopOnFail && results[results.length - 1].status === "FAIL") break;
  }
  return results;
}

export function verifyBatch(results) {
  const summary = { total: results.length, PASS: 0, FAIL: 0, NOT_RUN: 0, byId: {} };
  for (const r of results) {
    summary[r.status] = (summary[r.status] || 0) + 1;
    summary.byId[r.id] = r.status;
  }
  return summary;
}

// Composite practical paths (document→analyze→report etc.) as candidate routes
export function compositeRoutes() {
  return [
    {
      id: "route-doc-analyze-report",
      steps: [
        { soft: 26, action: "export/convert document" },
        { soft: 6, action: "python analyze" },
        { soft: 13, action: "package results" }
      ],
      note: "candidate path; actual selection is AI-driven"
    },
    {
      id: "route-media-transcribe-edit",
      steps: [
        { soft: 14, action: "ffmpeg extract audio" },
        { soft: 36, action: "whisper.cpp transcribe" },
        { soft: 25, action: "audacity or reaper edit" }
      ]
    },
    {
      id: "route-game-build-qa",
      steps: [
        { soft: 20, action: "godot export" },
        { soft: 3, action: "git commit artifact" },
        { soft: 46, action: "playwright smoke" }
      ]
    }
  ];
}

if (process.argv[1] && process.argv[1].endsWith("software-adapters.mjs")) {
  const overrides = process.argv[2] ? JSON.parse(readFileSync(process.argv[2], "utf8")) : {};
  const results = executeAll(overrides);
  const summary = verifyBatch(results);
  console.log(JSON.stringify({ summary, results }, null, 2));
}
