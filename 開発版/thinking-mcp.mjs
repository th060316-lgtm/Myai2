/**
 * Integrated thinking-mcp for MYAI2-20261204-G60 (Grok-60)
 * Integrates main + goals (goal-catalog, fixed syntax) + decision (assessDecision path)
 * Features: dynamic selection (no fixed PR), snapshot persistence, authority inheritance,
 * offline/reconnect, independent verification, next-Small selection, evidence.
 * Does not own MiniMax intelligence body.
 */
import { reviewPremises, compareRoutes, assessDecision } from "./decision-core.mjs";
import { execFileSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync, readdirSync, existsSync, unlinkSync, renameSync } from "node:fs";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { collect, publicContext, assess, makeDispatcher } from "./thinking-core.mjs";
import { execute } from "./core.mjs";
import { lookupTerms, sourcePage } from "./language-core.mjs";
import { discover, choose } from "./goal-catalog.mjs";
import { createIntelligenceProvider,createLocalModelRouter } from './intelligence-provider.mjs';
import { createHostAuthorize,createOperationRegistry } from './host-contract.mjs';
import { listCatalog,executeOne,runCompositeChain,executeSharedWorkflow } from './software-adapters.mjs';
import { inventory } from './capability-inventory.mjs';
import { createExperienceStore } from './learning-core.mjs';

const repo = process.env.MYAI2_REPO;
const ghPath = process.env.MYAI2_GH || "gh";
const storage = process.env.MYAI2_EVIDENCE_DIR;
const offlineMode = process.env.MYAI2_OFFLINE === "1" || process.env.MYAI2_OFFLINE === "true";
const snapshotFile = storage ? join(storage, "snapshots.json") : null;
const selectionFile = storage ? join(storage, "selections.json") : null;

if (!repo || !/^[-\w.]+\/[-\w.]+$/.test(repo) || !storage) {
  throw Error("Set MYAI2_REPO and MYAI2_EVIDENCE_DIR via the installer");
}
mkdirSync(storage, { recursive: true });

const hash = s => createHash("sha256").update(s).digest("hex");

// Persistent selections & snapshots (survive restart)
function loadJson(path, fallback) {
  if (existsSync(path)) return JSON.parse(readFileSync(path, "utf8"));
  return fallback;
}
function saveJson(path, data) {
  const tmp=path+"."+randomUUID()+".tmp";writeFileSync(tmp,JSON.stringify(data,null,2),{encoding:"utf8",flag:"wx"});renameSync(tmp,path);
}
let selections = new Map(Object.entries(loadJson(selectionFile, {})));
let snapshotStore = loadJson(snapshotFile, {});

function persistSelections() {
  const obj = {};
  for (const [k, v] of selections) obj[k] = v;
  saveJson(selectionFile, obj);
}
function persistSnapshots() {
  saveJson(snapshotFile, snapshotStore);
}

function gh(...args) {
  if (offlineMode) throw Error("OFFLINE: GitHub API unavailable; use cached snapshot or reconnect");
  return execFileSync(/\.(?:cjs|mjs)$/.test(ghPath)?process.execPath:ghPath, /\.(?:cjs|mjs)$/.test(ghPath)?[ghPath,...args]:args, {
    encoding: "utf8", timeout: 60000, maxBuffer: 8 * 1024 * 1024,
    windowsHide: true, stdio: ["ignore", "pipe", "pipe"]
  });
}
const api = (path, ...args) => JSON.parse(gh("api", "repos/" + repo + "/" + path, ...args));
const list = path => JSON.parse(gh("api", "--paginate", "--slurp", "repos/" + repo + "/" + path)).flat();

function current(snapshot) {
  const id = selections.get(snapshot);
  if (!id) throw Error("Unknown snapshot; refresh context");
  // Prefer cached if offline or available
  if (offlineMode && snapshotStore[snapshot]?.linked && snapshotStore[snapshot]?.cacheRepo===repo) {
    const { cachedAt, authority, cacheRepo, ...cached } = snapshotStore[snapshot];
    return cached;
  }
  if (offlineMode) throw Error("OFFLINE and no cached body for snapshot " + snapshot);
  const s = collect(api, list, id.major, id.medium);
  if (!s.linked) throw Error("Native parent unverified");
  // Do not overwrite the historical snapshot with newly changed sources.
  if (publicContext(s, hash).snapshot === snapshot) {
    snapshotStore[snapshot] = { ...s, cachedAt: new Date().toISOString(), authority: id, cacheRepo:repo };
    persistSnapshots();
  }
  return s;
}

function selectContext(major, medium) {
  let catalog;
  try {
    catalog = offlineMode && Object.keys(snapshotStore).length
      ? { rows: Object.values(snapshotStore).filter(x => x.ids&&x.cacheRepo===repo).map(s => ({
          project: s.ids.project, longTerm: s.ids.longTerm, major: s.ids.major,
          title: s.majorTitle || "", state: "open", live: true,
          media: [{ id: s.ids.medium, status: "ACTIVE", executable: true }]
        })), rejected: [] }
      : discover(api, list);
  } catch (e) {
    if (offlineMode) throw e;
    throw e;
  }
  const id = choose(catalog, major, medium);
  if (id.status) return { ...id, catalog, offline: offlineMode };
  const s = offlineMode && snapshotStore[Object.keys(snapshotStore).find(k => {
    const c = snapshotStore[k];
    return c.cacheRepo===repo&&c.ids?.major === id.major && c.ids?.medium === id.medium;
  })]
    ? snapshotStore[Object.keys(snapshotStore).find(k => {
        const c = snapshotStore[k];
        return c.cacheRepo===repo&&c.ids?.major === id.major && c.ids?.medium === id.medium;
      })]
    : collect(api, list, id.major, id.medium);
  if (!s.linked) throw Error("Native parent unverified");
  const { cachedAt, authority, cacheRepo, ...source } = s;
  const c = publicContext(source, hash);
  selections.set(c.snapshot, id);
  if (selections.size > 256) {
    const first = selections.keys().next().value;
    selections.delete(first);
  }
  snapshotStore[c.snapshot] = { ...s, cachedAt: new Date().toISOString(), authority: id, cacheRepo:repo };
  persistSelections();
  persistSnapshots();
  return offlineMode ? {...c, offline:true, currentSourceVerified:false} : c;
}

const file = id => {
  if (!/^[a-f0-9-]{36}$/.test(String(id))) throw Error("Invalid evidence ID");
  return join(storage, id + ".json");
};
const load = id => JSON.parse(readFileSync(file(id), "utf8"));
const owns = e => e.repo === repo && Number.isSafeInteger(e.ids?.major) && Number.isSafeInteger(e.ids?.medium);
const save = e => writeFileSync(file(e.evidenceId), JSON.stringify(e, null, 2), { encoding: "utf8", flag: "wx" });

// Authority inheritance: child inherits parent scope, never expands
function inheritAuthority(parentAuth, childClaim) {
  if (!parentAuth) return { allowed: false, reason: "no parent authority", scope: null };
  const scope = {
    project: parentAuth.project,
    longTerm: parentAuth.longTerm,
    major: parentAuth.major,
    medium: parentAuth.medium,
    permissions: Array.isArray(parentAuth.permissions) ? [...parentAuth.permissions] : ["read", "execute_reversible"]
  };
  // Never grant extra
  if (childClaim?.permissions) {
    scope.permissions = scope.permissions.filter(p => childClaim.permissions.includes(p));
  }
  return { allowed: true, reason: "inherited", scope };
}

const handlers = {
  myai2_context: ({ detail = "full", major, medium } = {}) => {
    if (detail === "catalog") return offlineMode ? {offline:true, currentSourceVerified:false, snapshots:Object.entries(snapshotStore).filter(([,s])=>s.cacheRepo===repo).map(([snapshot,s])=>({snapshot,ids:s.ids,head:s.head,cachedAt:s.cachedAt}))} : discover(api, list);
    const c = selectContext(major, medium);
    if (!c.snapshot) return c;
    if (detail === "full") return c;
    if (detail !== "compact") throw Error("detail must be full or compact");
    // Fixed: rename to avoid shadowing parameters major/medium
    const { project, longTerm, major: majBody, medium: medBody, ...rest } = c;
    return {
      ...rest,
      sourceStatus: "Partial context only. Before judging goals or authority read the required original sections with myai2_source; do not treat the manifest as the source.",
      sources: Object.entries({ project, longTerm, major: majBody, medium: medBody }).map(([name, body]) => ({
        name,
        characters: Array.from(body || "").length,
        headings: String(body || "").split("\n").filter(x => /^#{1,4} /.test(x))
      }))
    };
  },
  myai2_source: ({ source, snapshot, offset = 0, characters = 3000 }) => {
    const c = publicContext(current(snapshot), hash);
    if (c.snapshot !== snapshot) throw Error("Goal snapshot changed; refresh context");
    if (!["project", "longTerm", "major", "medium"].includes(source)) throw Error("Unknown source");
    return { source, snapshot, ...sourcePage(c[source], offset, characters) };
  },
  myai2_language: ({ query, limit = 6 }) => lookupTerms(query, limit),
  myai2_execute: ({ snapshot, candidates }) => {
    const s = current(snapshot);
    const context = publicContext(s, hash);
    if (snapshot !== context.snapshot) throw Error("Goal snapshot changed; refresh context and replan");
    if(s.task.kind==="capability")throw Error("Use myai2_run for capability tasks");
    const outcome = assess(s, candidates, execute);
    let unchanged = false;
    try { unchanged = !offlineMode && publicContext(current(snapshot), hash).snapshot === snapshot; } catch {}
    const evidence = {
      evidenceId: randomUUID(),
      repo,
      ids: s.ids,
      head: s.head,
      snapshot,
      createdAt: new Date().toISOString(),
      outcome,
      unchanged,
      status: unchanged ? outcome.status : offlineMode ? "NOT_ACCEPTED_OFFLINE" : "NOT_ACCEPTED_SOURCE_CHANGED",
      expected: s.task?.expected,
      authority: inheritAuthority(snapshotStore[snapshot]?.authority || s.ids, null)
    };
    save(evidence);
    const { expected, ...modelVisible } = evidence;
    return modelVisible;
  },
  myai2_record: ({ evidenceId }) => {
    const e = load(evidenceId);
    if (!owns(e)) throw Error("Evidence belongs to a different target");
    const major = e.ids.major;
    if (offlineMode) {
      // Queue for later
      const queuePath = join(storage, "record-queue.json");
      const q = loadJson(queuePath, []);
      if (!q.some(item => item.evidenceId === evidenceId)) q.push({ evidenceId, queuedAt: new Date().toISOString() });
      saveJson(queuePath, q);
      return { queued: true, reason: "OFFLINE; will record on reconnect", evidenceId };
    }
    const marker = "Myai2 evidence ID: " + evidenceId;
    const existing = list("issues/" + major + "/comments").find(c => String(c.body).split("\n").includes(marker));
    if (existing) return { alreadyRecorded: true, url: existing.html_url, id: existing.id };
    const s = collect(api, list, major, e.ids.medium);
    if (!s.linked || publicContext(s, hash).snapshot !== e.snapshot) throw Error("Snapshot changed; do not record stale evidence as current");
    const body = "## Execution evidence (not a new Medium)\n" + marker + "\nParent-Major: #" + major + "\nMedium comment: " + e.ids.medium + "\n\n" + JSON.stringify(e, null, 2);
    const posted = api("issues/" + major + "/comments", "-f", "body=" + body);
    return { recorded: true, url: posted.html_url, id: posted.id, status: e.status };
  },
  myai2_history: () => readdirSync(storage)
    .filter(n => /^[a-f0-9-]{36}\.json$/.test(n))
    .map(n => { try { return load(n.slice(0, -5)); } catch { return null; } })
    .filter(e => e && owns(e))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .slice(0, 5)
    .map(({ expected, ...modelVisible }) => modelVisible),
  // Reconnect: flush offline queue and refresh
  myai2_reconnect: () => {
    if (offlineMode) return { status: "still_offline", message: "Unset MYAI2_OFFLINE to reconnect" };
    const queuePath = join(storage, "record-queue.json");
    const q = loadJson(queuePath, []);
    const results = [], remaining = [];
    for (const item of q) {
      try {
        results.push(handlers.myai2_record({ evidenceId: item.evidenceId }));
      } catch (e) {
        remaining.push(item);
        results.push({ evidenceId: item.evidenceId, error: String(e.message) });
      }
    }
    if (q.length) saveJson(queuePath, remaining);
    return { status: "reconnected", flushed: results.length - remaining.length, remaining: remaining.length, results };
  }
};

// Decision integration from #7
handlers.myai2_decision = ({ snapshot, options, reason, premises = [], rejectedIds = [] }) => {
  const s = current(snapshot);
  const context = publicContext(s, hash);
  if (snapshot !== context.snapshot) throw Error("Goal snapshot changed");
  if (typeof reason !== "string" || !reason.trim()) throw Error("Decision purpose required");
  const analysis = assessDecision
    ? assessDecision(options, premises, rejectedIds)
    : compareRoutes(options, premises);
  const e = {
    decisionId: randomUUID(),
    repo,
    ids: s.ids,
    snapshot,
    createdAt: new Date().toISOString(),
    reason,
    options,
    premises,
    rejectedIds,
    analysis,
    kind: "ADVISORY_MODEL_CLAIMS_NOT_VERIFIED",
    authority: inheritAuthority(snapshotStore[snapshot]?.authority || s.ids, null)
  };
  writeFileSync(join(storage, "decision-" + e.decisionId + ".json"), JSON.stringify(e, null, 2), { encoding: "utf8", flag: "wx" });
  return e;
};
handlers.myai2_decision_history = () => readdirSync(storage)
  .filter(n => /^decision-[a-f0-9-]{36}\.json$/.test(n))
  .map(n => { try { return JSON.parse(readFileSync(join(storage, n), "utf8")); } catch { return null; } })
  .filter(e => e && owns(e))
  .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
  .slice(0, 10);

// Next Small selection helper (not a new hierarchy layer)
handlers.myai2_next_small = ({ snapshot, constraints = {} }) => {
  const s = current(snapshot);
  const candidates = [];
  if(publicContext(s,hash).snapshot!==snapshot)throw Error("Snapshot changed");
  if(s.task.kind==='capability')return {snapshot,candidates:s.task.operations.map(operationId=>({id:randomUUID(),operationId,goal:s.task.goal})),selected:null,note:'Select based on actual goal, requirements and evidence; no automatic first-choice acceptance.'};
  // Derive practical next Small from residual / acceptance gaps
  const residual = s.task?.residual || s.task?.acceptanceGaps || [];
  for (const r of residual) {
    candidates.push({
      id: "small-" + randomUUID().slice(0, 8),
      goal: typeof r === "string" ? r : r.goal || String(r),
      contribution: r.contribution || "close residual",
      reversible: true,
      estimatedEffort: r.effort || "small"
    });
  }
  if (candidates.length === 0) {
    candidates.push({
      id: "small-explore-" + randomUUID().slice(0, 8),
      goal: "Discover next actionable residual from current Medium acceptance",
      contribution: "progress toward Long-term",
      reversible: true,
      estimatedEffort: "small"
    });
  }
  return {
    snapshot,
    candidates,
    selected: candidates[0],
    note: "Small is operational target only; does not create permanent 6th hierarchy layer"
  };
};

// Runtime is scoped to the selected, host-read Medium. Model inputs never supply authority or executable overrides.
const workspace=join(storage,'workspace-'+hash(repo).slice(0,16));mkdirSync(workspace,{recursive:true});
const receiptDir=join(workspace,'receipts');mkdirSync(receiptDir,{recursive:true});
const extraOps=[{id:'software.inventory',description:'Discover all 46 canonical software items; detection is not acceptance.'},{id:'software.execute',description:'Run one bounded functional probe; id is the canonical numeric software id.'},{id:'software.chain',description:'Run a registered multi-tool probe chain; not shared-artifact acceptance.'},{id:'software.workflow',description:'Run shared-artifact Node/Python/Git workflow with independent recomputation.'},{id:'learning.history',description:'Read persisted execution and failure records.'}];
const modelRouter=createLocalModelRouter({config:process.env.MYAI2_LOCAL_BACKENDS?{backends:JSON.parse(process.env.MYAI2_LOCAL_BACKENDS)}:{}});
const providerOps=createIntelligenceProvider().listOperations();
const registry=createOperationRegistry([...providerOps,...extraOps]);
const exposed=new Set([...providerOps,...extraOps].map(x=>x.id));
function boundTask(snapshot){const s=current(snapshot);if(publicContext(s,hash).snapshot!==snapshot)throw Error('Snapshot changed; refresh context');if(s.task.kind!=='capability')throw Error('Select a capability Medium');return s;}
handlers.myai2_capabilities=({snapshot})=>{const s=boundTask(snapshot);return {snapshot,operations:registry.list().filter(x=>exposed.has(x.id)&&s.task.operations.includes(x.id)),software:listCatalog(),workspace};};
handlers.myai2_run=async ({snapshot,operationId,input={},reason,goalContribution})=>{
 const s=boundTask(snapshot);if(!exposed.has(operationId)||!s.task.operations.includes(operationId))throw Error('Operation not authorized by current task');
 if(typeof reason!=='string'||!reason.trim()||typeof goalContribution!=='string'||!goalContribution.trim())throw Error('Reason and goal contribution required');
 const id=randomUUID(),ctx={ids:{...s.ids,small:id},snapshot,head:s.head,requestId:id,authority:'host-derived',route:'local_execute'};
 const authorize=createHostAuthorize({snapshot,ids:s.ids,allowedRoots:[workspace],capabilities:s.task.operations});
 const receipt=(e)=>{const rid=randomUUID();writeFileSync(join(receiptDir,rid+'.json'),JSON.stringify(e,null,2),{encoding:'utf8',flag:'wx'});return rid;};
 const provider=createIntelligenceProvider({workspaceRoot:workspace,storageRoot:workspace,authorize,runModel:(r,signal)=>modelRouter.runModel(r,signal),recordEvidence:receipt,runEvaluation:async ({candidate,task,options})=>{const res=await modelRouter.runModel({model:candidate.model??candidate.id,backend:candidate.backend,messages:[{role:'user',content:String(task.prompt??task.input??task.content??'')}],options});return {output:res.message,measurements:res.measurements,modelIdentity:res.modelIdentity,error:res.status==='SUCCEEDED'?null:JSON.stringify(res.unresolved)};}});
 let out;
 try{
 const grant=authorize({operationId,input,context:ctx});if(!grant.allowed)throw Error(grant.reason);
 if(operationId==='software.inventory')out={status:'SUCCEEDED',result:inventory(),unresolved:['Discovery is not 46-software functional acceptance']};
 else if(operationId==='software.execute'){if(!Number.isSafeInteger(input.id)||input.id<1||input.id>46)throw Error('Canonical id 1–46 required');const r=executeOne(input.id);out={status:r.status==='PASS'?'SUCCEEDED':r.status==='FAIL'?'FAILED':'UNVERIFIED',result:r};}
 else if(operationId==='software.chain'){if(typeof input.chainId!=='string')throw Error('chainId required');const r=runCompositeChain(input.chainId);out={status:r.status==='PASS'?'SUCCEEDED':'UNVERIFIED',result:r,unresolved:['Probe chain alone does not establish shared-artifact workflow acceptance']};}
 else if(operationId==='software.workflow'){const r=executeSharedWorkflow();out={status:r.status==='PASS'?'SUCCEEDED':r.status==='FAIL'?'FAILED':'UNVERIFIED',result:r};}
 else if(operationId==='learning.history'){const store=createExperienceStore({root:workspace});store.load();out={status:'SUCCEEDED',result:store.all()};}
 else out=await provider.execute({operationId,input,context:ctx});
 }catch(e){out={status:'FAILED',result:null,unresolved:[String(e.message)]};}
 // Full local result, never posted as model-authored acceptance or raw private input.
 const payload={operationId,input,context:ctx,reason,goalContribution,out};const payloadHash=hash(JSON.stringify(payload));const receiptId=receipt(payload);
 const store=createExperienceStore({root:workspace});store.load();store.record({kind:out.status==='SUCCEEDED'?'execution':'failure',statement:operationId+': '+out.status,provenance:{ref:receiptId,kind:'host_receipt'},scope:s.ids,outcome:out.status,independent:false});
 let unchanged=false;try{unchanged=!offlineMode&&publicContext(current(snapshot),hash).snapshot===snapshot;}catch{}
 const e={evidenceId:id,repo,ids:s.ids,head:s.head,snapshot,createdAt:new Date().toISOString(),status:unchanged?'EXECUTION_RECORDED_NOT_OBJECTIVE_ACCEPTANCE':offlineMode?'NOT_ACCEPTED_OFFLINE':'NOT_ACCEPTED_SOURCE_CHANGED',unchanged,outcome:{operationId,executionStatus:out.status,receiptId,payloadHash},authority:'host-checked',reasonHash:hash(reason),goalContributionHash:hash(goalContribution)};
 save(e);return {...e,localResult:out};
};
const tools = [
 {name:'myai2_capabilities',description:'List host-authorized operations for selected capability Medium.',inputSchema:{type:'object',required:['snapshot'],properties:{snapshot:{type:'string'}},additionalProperties:false}},
 {name:'myai2_run',description:'Execute one goal-scoped capability with host authorization and local evidence; not automatic acceptance.',inputSchema:{type:'object',required:['snapshot','operationId','input','reason','goalContribution'],properties:{snapshot:{type:'string'},operationId:{type:'string'},input:{type:'object'},reason:{type:'string'},goalContribution:{type:'string'}},additionalProperties:false}},
  {
    name: "myai2_context",
    description: "Load goal hierarchy context or catalog. Supports major/medium selection, catalog discovery, full/compact. Draft is candidate not auto-approve or auto-block.",
    inputSchema: {
      type: "object",
      properties: {
        detail: { type: "string", enum: ["full", "compact", "catalog"] },
        major: { type: "integer", minimum: 1 },
        medium: { type: "integer", minimum: 1 }
      },
      additionalProperties: false
    }
  },
  {
    name: "myai2_source",
    description: "Read exact pages of original goal documents from the current snapshot; Medium task expected result remains withheld by verifier. Follow nextOffset until required source is read.",
    inputSchema: {
      type: "object",
      required: ["source", "snapshot"],
      properties: {
        source: { type: "string", enum: ["project", "longTerm", "major", "medium"] },
        snapshot: { type: "string" },
        offset: { type: "integer", minimum: 0 },
        characters: { type: "integer", minimum: 1, maximum: 20000 }
      },
      additionalProperties: false
    }
  },
  {
    name: "myai2_language",
    description: "Japanese term definitions, readings and example usage for conversation and analysis.",
    inputSchema: {
      type: "object",
      required: ["query"],
      properties: {
        query: { type: "string" },
        limit: { type: "integer", minimum: 1, maximum: 20 }
      },
      additionalProperties: false
    }
  },
  {
    name: "myai2_execute",
    description: "Execute candidates against the locked snapshot. Host verifies; model does not see expected. Evidence is saved before any source re-fetch.",
    inputSchema: {
      type: "object",
      required: ["snapshot", "candidates"],
      properties: {
        snapshot: { type: "string" },
        candidates: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            required: ["action", "reason", "goalContribution"],
            properties: {
              action: { type: "string", enum: ["group_sum", "group_count", "record_reconcile"] },
              keyField: { type: "string" },
              compareFields: { type: "array", minItems: 1, uniqueItems: true, items: { type: "string" } },
              group: { type: "string" },
              value: { type: "string" },
              reason: { type: "string" },
              goalContribution: { type: "string" }
            },
            additionalProperties: false
          }
        }
      },
      additionalProperties: false
    }
  },
  {
    name: "myai2_record",
    description: "Record host-generated execution evidence. Offline queues for reconnect. Never accepts model-authored PASS.",
    inputSchema: {
      type: "object",
      required: ["evidenceId"],
      properties: { evidenceId: { type: "string" } },
      additionalProperties: false
    }
  },
  {
    name: "myai2_history",
    description: "Read recent locally generated execution evidence for correction and route selection.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "myai2_decision",
    description: "Compare route candidates and identify dependencies affected by rejected premises. Advisory only.",
    inputSchema: {
      type: "object",
      required: ["snapshot", "options", "reason"],
      properties: {
        snapshot: { type: "string" },
        reason: { type: "string" },
        options: {
          type: "array",
          minItems: 1,
          items: {
            type: "object",
            required: ["id", "kind", "reason", "reversible", "status", "metrics"],
            properties: {
              id: { type: "string" },
              kind: { enum: ["continue", "modify", "alternative", "delegate", "hold"] },
              reason: { type: "string" },
              reversible: { type: "boolean" },
              status: { enum: ["candidate", "blocked", "unknown"] },
              constraintRef: { type: "string" },
              dependsOn: { type: "array", items: {type:"string"} },
              metrics: { type: "object" }
            }
          }
        },
        premises: {
          type: "array",
          items: {
            type: "object",
            required: ["id", "statement", "status", "dependsOn"],
            properties: {
              id: { type: "string" },
              statement: { type: "string" },
              status: { enum: ["verified", "unverified", "rejected"] },
              dependsOn: { type: "array", items: { type: "string" } },
              evidenceRef: { type: "string" }
            }
          }
        },
        rejectedIds: { type: "array", items: { type: "string" } }
      },
      additionalProperties: false
    }
  },
  {
    name: "myai2_decision_history",
    description: "Read last ten local advisory decision records scoped to this repository.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  },
  {
    name: "myai2_next_small",
    description: "Propose next operational Small from residuals. Does not create permanent hierarchy layer.",
    inputSchema: {
      type: "object",
      required: ["snapshot"],
      properties: {
        snapshot: { type: "string" },
        constraints: { type: "object" }
      },
      additionalProperties: false
    }
  },
  {
    name: "myai2_reconnect",
    description: "Flush offline record queue and refresh after reconnect.",
    inputSchema: { type: "object", properties: {}, additionalProperties: false }
  }
];

const dispatch = makeDispatcher(tools, handlers);
const lines = createInterface({ input: process.stdin, crlfDelay: Infinity });
for await (const line of lines) {
  try {
    const req = JSON.parse(line);
    const response = await dispatch(req);
    if (response) process.stdout.write(JSON.stringify(response) + "\n");
  } catch {
    process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: null, error: { code: -32700, message: "Parse or processing error" } }) + "\n");
  }
}
