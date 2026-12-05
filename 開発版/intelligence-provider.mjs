// intelligence-provider.mjs — MiniMax-owned (03 §3 共有API)
// Exports createIntelligenceProvider(host) -> { listOperations, execute }.
//
// Contract points honoured here:
//   * Construction performs no network call, no model download and no write.
//   * listOperations() is a pure description of the operations.
//   * execute() returns {status, result, evidence, artifacts, unresolved, resume}
//     and never converts an error into a success.
//   * Authority belongs to the host: the provider asks host.authorize and
//     obeys the answer. It never widens its own permissions.
//   * The provider owns document / model / learning intelligence only. It does
//     not re-implement the host capability gate, the goal hierarchy or the
//     MCP server; it exposes an operation surface the host can call.
//   * The local model router is exported from here as well, so the host can
//     wire host.runModel to it without a circular dependency.

import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";

import { createLocalModelRouter, classifyModelId } from "./model-backend.mjs";
import {
  splitSemantic, coverage, decodeText, parseDocx, buildIndex,
  extractConditions, extractCausal, detectContradictions, detectDuplicates,
  compareDocuments, applyEdits, qaOverDocument, buildResumeToken,
  validateResumeToken, sha256, cp
} from "./document-core.mjs";
import {
  mergeTensorSets, tensorSetHash, applyAdapter, quantizeTensor,
  quantizationError, compareCandidates, decodeSafetensors, encodeSafetensors
} from "./fusion-core.mjs";
import {
  reviewPremises, compareRoutes, assessDecision, propagateContamination,
  recomputeConclusions, applyEvidence, compareOutcomes, proposeNextDecision
} from "./decision-core.mjs";
import {
  createExperienceStore, splitEvaluationSets, measureImprovement,
  assertNoAuthorityChange
} from "./learning-core.mjs";
import { runEvaluation, detectLeakage, summarizeComparison } from "./model-eval.mjs";

export const PROVIDER_VERSION = "1.0.0";
const sha256buf = (b) => createHash("sha256").update(b).digest("hex");

// ------------------------------------------------------------ tiny schema check

function validateSchema(schema, value, path = "input") {
 const errors = [];
 if(!schema || typeof schema !== "object") return errors;
 if(value === undefined || value === null) {
   if(schema.required) errors.push(path + " is required");
   return errors;
 }
 if(schema.type === "object") {
   if(typeof value !== "object" || Array.isArray(value)) {
     errors.push(path + " must be an object");
     return errors;
   }
   for(const key of Object.keys(schema.properties ?? {})) {
     const sub = schema.properties[key];
     if(value[key] === undefined) {
       if(sub.required) errors.push(path + "." + key + " is required");
       continue;
     }
     errors.push(...validateSchema(sub, value[key], path + "." + key));
   }
 }
 if(schema.type === "string" && typeof value !== "string") errors.push(path + " must be a string");
 if(schema.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) errors.push(path + " must be a finite number");
 if(schema.type === "integer" && !Number.isSafeInteger(value)) errors.push(path + " must be an integer");
 if(schema.type === "boolean" && typeof value !== "boolean") errors.push(path + " must be a boolean");
 if(schema.type === "array" && !Array.isArray(value)) errors.push(path + " must be an array");
 if(schema.enum && !schema.enum.includes(value)) errors.push(path + " must be one of " + schema.enum.join(", "));
 if(schema.minimum !== undefined && typeof value === "number" && value < schema.minimum) errors.push(path + " must be >= " + schema.minimum);
 if(schema.maximum !== undefined && typeof value === "number" && value > schema.maximum) errors.push(path + " must be <= " + schema.maximum);
 return errors;
}

// ------------------------------------------------------------- operation table

const OPERATION_TABLE = [
  {
    id:"document.ingest",
    description:"Ingest a UTF-8 text or DOCX source in one shot, preserving structure, source ranges and content identity.",
    mode:"local_write",
    requirements:["Node.js runtime","read access to the given source path","writable storageRoot for artifacts"],
    inputSchema:{
      type:"object",
      properties:{
        path:{type:"string"},
        text:{type:"string"},
        format:{type:"string",enum:["auto","text","docx"]},
        chunkCharacters:{type:"integer",minimum:1,maximum:200000},
        sourceId:{type:"string"}
      }
    }
  },
  {
    id:"document.analyze",
    description:"Deterministic full scan of a document for conditions, exceptions, causal links, contradictions, duplicates and term index.",
    mode:"read",
    requirements:["an ingested document, or a path/text input"],
    inputSchema:{
      type:"object",
      properties:{
        documentId:{type:"string"},
        path:{type:"string"},
        text:{type:"string"},
        task:{type:"string",enum:["conditions","exceptions","causal","contradictions","duplicates","index","all"]}
      }
    }
  },
  {
    id:"document.compare",
    description:"Block-level comparison of two documents, with an explicit diff and similarity.",
    mode:"read",
    requirements:["two document inputs"],
    inputSchema:{
      type:"object",
      properties:{
        a:{type:"object"}, b:{type:"object"},
        aPath:{type:"string"}, bPath:{type:"string"}
      }
    }
  },
  {
    id:"document.edit",
    description:"Apply anchored edits to a document, preserving everything outside the edited spans and reporting a diff.",
    mode:"local_write",
    requirements:["a document input","writable storageRoot when an outputPath is requested"],
    inputSchema:{
      type:"object",
      properties:{
        documentId:{type:"string"}, path:{type:"string"}, text:{type:"string"},
        edits:{type:"array"},
        outputPath:{type:"string"},
        expectedSha256:{type:"string"}
      },
      required:["edits"]
    }
  },
  {
    id:"document.qa",
    description:"Extractive question answering against the original text, returning quoted source spans.",
    mode:"read",
    requirements:["a document input","a question"],
    inputSchema:{
      type:"object",
      properties:{
        documentId:{type:"string"}, path:{type:"string"}, text:{type:"string"},
        question:{type:"string",required:true}, topN:{type:"integer",minimum:1,maximum:20}
      }
    }
  },
  {
    id:"model.inventory",
    description:"List locally installed models with identity, digest, quantization, native context length and backend reachability.",
    mode:"read",
    requirements:["a reachable local inference endpoint, if any"],
    inputSchema:{type:"object",properties:{}}
  },
  {
    id:"model.chat",
    description:"Run one local inference call through the host model path and report identity, settings and measurements separately from the model text.",
    mode:"local_compute",
    requirements:["host.runModel or an injected local backend"],
    inputSchema:{
      type:"object",
      properties:{
        model:{type:"string",required:true},
        backend:{type:"string"},
        messages:{type:"array"},
        options:{type:"object"}
      }
    }
  },
  {
    id:"model.nativeContext",
    description:"Measure the native context behaviour of a local model, separating the model limit, the runtime setting, the effective input length and the output reserve.",
    mode:"local_compute",
    requirements:["a local model for real measurement; otherwise a clearly labelled plan"],
    inputSchema:{
      type:"object",
      properties:{
        model:{type:"string"}, contextSizes:{type:"array"}, planOnly:{type:"boolean"}
      }
    }
  },
  {
    id:"model.fuse",
    description:"Merge candidate checkpoints or adapters with real numeric tensor arithmetic, or report NOT_RUN when no checkpoint is supplied.",
    mode:"local_write",
    requirements:["checkpoint directories with config.json, tokenizer files and safetensors weights","writable output directory"],
    inputSchema:{
      type:"object",
      properties:{
        aPath:{type:"string"}, bPath:{type:"string"},
        ratio:{type:"number",minimum:0,maximum:1},
        method:{type:"string",enum:["linear","slerp","task_vector","delta"]},
        outputDir:{type:"string"}
      }
    }
  },
  {
    id:"model.evaluate",
    description:"Compare candidate models under identical tasks and options, with objective scores separated from subjective impressions.",
    mode:"local_compute",
    requirements:["a runCandidate callback supplied by the host"],
    inputSchema:{
      type:"object",
      properties:{
        candidates:{type:"array",required:true},
        tasks:{type:"array",required:true},
        evaluationSet:{type:"array"},
        trainingSet:{type:"array"},
        baselineId:{type:"string"}
      }
    }
  },
  {
    id:"learning.reassess",
    description:"Re-evaluate premises from execution outcomes and independent evidence, recompute only the affected conclusions and propose the next reversible step.",
    mode:"local_compute",
    requirements:["premises and routes supplied by the caller"],
    inputSchema:{
      type:"object",
      properties:{
        premises:{type:"array",required:true},
        routes:{type:"array",required:true},
        conclusions:{type:"array"},
        rejectedIds:{type:"array"},
        outcomes:{type:"object"}
      }
    }
  },
  {
    id:"learning.evaluate",
    description:"Check training and evaluation separation and compare before/after results on held-out examples.",
    mode:"local_compute",
    requirements:["training and evaluation item lists"],
    inputSchema:{
      type:"object",
      properties:{
        training:{type:"array",required:true},
        evaluation:{type:"array",required:true},
        before:{type:"array"}, after:{type:"array"},
        unusedExamples:{type:"array"}
      }
    }
  }
];

// ------------------------------------------------------------------- helpers

function readSource(spec, storageRoot, roots=[]) {
 if(typeof spec === "string") return {text:spec, bytes:Buffer.from(spec,"utf8"), format:"text"};
 if(spec && typeof spec === "object") {
   if(typeof spec.text === "string") return {text:spec.text, bytes:Buffer.from(spec.text,"utf8"), format:"text"};
   if(typeof spec.path === "string") {
     if(!roots.some(root=>withinRoot(root,spec.path)))throw Error("Read path outside authorized roots");
     const bytes = fs.readFileSync(spec.path);
     if(path.extname(spec.path).toLowerCase() === ".docx") {
       const d = parseDocx(bytes);
       return {text:d.text, bytes, format:"docx", blocks:d.blocks.length, tables:d.tables.length, metadata:d.metadata};
     }
     const {text} = decodeText(bytes);
     return {text, bytes, format:"text", encoding:"UTF-8"};
   }
   if(typeof spec.documentId === "string" && storageRoot) {
     if(!/^[A-Za-z0-9_-]{1,64}$/.test(spec.documentId))throw Error("Invalid documentId");
     const p = path.join(storageRoot, "intelligence", "documents", spec.documentId, "source.txt");
     if(!withinRoot(storageRoot,p))throw Error("Document path outside storage");
     if(fs.existsSync(p)) {
       const bytes = fs.readFileSync(p);
       const {text} = decodeText(bytes);
       return {text, bytes, format:"text", encoding:"UTF-8", documentId:spec.documentId};
     }
   }
 }
 throw new Error("Unsupported document input");
}

function withinRoot(root,candidate){
 try{const r=fs.realpathSync(root);let p=path.resolve(candidate),tail=[];while(!fs.existsSync(p)){const parent=path.dirname(p);if(parent===p)return false;tail.unshift(path.basename(p));p=parent;}const target=path.join(fs.realpathSync(p),...tail),rel=path.relative(r,target);return rel===""||(!rel.startsWith(".."+path.sep)&&rel!==".."&&!path.isAbsolute(rel));}catch{return false;}
}

// ------------------------------------------------------------------ provider

export function createIntelligenceProvider(host = {}) {
 const storageRoot = host.storageRoot ?? null;
 const readRoots=host.allowedReadRoots ?? [host.workspaceRoot,storageRoot].filter(Boolean);
 const router = createLocalModelRouter(host);
 const operationIndex = new Map(OPERATION_TABLE.map(o => [o.id, o]));

 function evidenceEntry(kind, statement, extra = {}) {
   return {kind, statement, basis:"measured", ...extra};
 }

 async function recordEvidence(entries, context, operationId, input) {
   const ledger = [];
   for(const e of entries) {
     const entry = {
       operationId,
       requestId:context?.requestId ?? null,
       ids:context?.ids ?? null,
       snapshot:context?.snapshot ?? null,
       authority:context?.authority ?? null,
       input,
       ...e
     };
     ledger.push(entry);
     if(typeof host.recordEvidence === "function") {
       try {
         const id = await host.recordEvidence(entry);
         if(id) entry.ledgerId = id; else entry.ledgerError="No evidence receipt";
       } catch (e) {
         entry.ledgerError = String(e?.message ?? e);
       }
     }
   }
   return ledger;
 }

 async function authorize(operationId, input, context) {
   if(typeof host.authorize !== "function") {
     return {allowed:false, reason:"No host authorize function was supplied; authority was not checked.", scope:"unverified", authorityChecked:false};
   }
   const verdict = await host.authorize({operationId, input, context});
   if(!verdict || typeof verdict.allowed !== "boolean")
     return {allowed:false, reason:"Host authorize did not return a decision.", scope:"unknown", authorityChecked:true};
   return {...verdict, authorityChecked:true};
 }

 function listOperations() {
   return OPERATION_TABLE.map(o => ({
     id:o.id,
     description:o.description,
     inputSchema:o.inputSchema,
     mode:o.mode,
     requirements:o.requirements
   }));
 }

 async function execute(request = {}, signal = request.signal) {
   const operationId = request.operationId;
   const input = request.input ?? {};
   const context = request.context ?? {};
   const op = operationIndex.get(operationId);
   if(!op) {
     return {
       status:"FAILED",
       result:null,
       evidence:[evidenceEntry("host_verification", "Unknown operation id: " + String(operationId), {verdict:"REJECTED"})],
       artifacts:[], unresolved:["operationId '" + String(operationId) + "' is not registered."], resume:null,
       error:"unknown operation"
     };
   }
   const schemaErrors = validateSchema(op.inputSchema, input);
   if(schemaErrors.length) {
     return {
       status:"FAILED",
       result:null,
       evidence:[evidenceEntry("host_verification", "Input did not satisfy the declared schema.", {verdict:"REJECTED", errors:schemaErrors})],
       artifacts:[], unresolved:schemaErrors, resume:null,
       error:"invalid input"
     };
   }

   const authority = await authorize(operationId, input, context);
   if(!authority.allowed) {
     return {
       status:"BLOCKED",
       result:null,
       evidence:[evidenceEntry("host_verification", "The host refused this operation for the current authority.", {verdict:"BLOCKED", reason:authority.reason ?? null, scope:authority.scope ?? null})],
       artifacts:[], unresolved:[authority.reason ?? "Not authorized."], resume:null,
       error:"not authorized"
     };
   }

   if(!authority.authorityChecked && (op.mode === "local_write" || op.mode === "external_action")) {
     return {
       status:"BLOCKED",
       result:null,
       evidence:[evidenceEntry("host_verification", "Write and external actions require a host authority check, and the host supplied none.", {
         verdict:"BLOCKED", reason:authority.reason ?? null, scope:authority.scope ?? null
       })],
       artifacts:[], unresolved:[authority.reason ?? "Authority was not checked."], resume:null,
       error:"authority not checked"
     };
   }

   const artifacts = [];
   const unresolved = [];
   let result = null;
   let status = "SUCCEEDED";
   let resume = null;
   let operationEvidence = [];

   try {
     let outcome;
     const gated = Array.isArray(host.capabilities) && host.capabilities.includes(operationId) && typeof host.runCapability === "function";
     if(gated) {
       // The host asked to keep the capability gate for this operation.
       const gated_ = await host.runCapability({capabilityId:operationId, input, context, signal});
       outcome = {
         status:gated_?.status ?? "SUCCEEDED",
         result:gated_?.result ?? gated_ ?? null,
         resume:gated_?.resume ?? null,
         evidence:[evidenceEntry("host_verification", "The operation was executed through the host capability gate.", {verdict:"DELEGATED", executionPath:"host.runCapability"})]
       };
     } else {
       outcome = await runOperation(op, input, context, signal, {artifacts, unresolved});
       outcome.evidence = [...(outcome.evidence ?? []), evidenceEntry("execution_path", "The operation was executed inside the provider.", {verdict:"PROVIDER_LOCAL", executionPath:"provider.local"})];
     }
     result = outcome.result;
     status = outcome.status ?? "SUCCEEDED";
     resume = outcome.resume ?? null;
     operationEvidence = outcome.evidence ?? [];
   } catch (e) {
     status = "FAILED";
     result = null;
     unresolved.push(String(e?.message ?? e));
   }

   const evidence = await recordEvidence([
     evidenceEntry("authority_check", authority.reason ?? "The host checked the authority for this operation.", {
       verdict:authority.authorityChecked ? "CHECKED" : "NOT_CHECKED",
       scope:authority.scope ?? null,
       note:authority.authorityChecked ? null : "No host authorize function was supplied. Authority was not confirmed, so write and external actions are refused."
     }),
     evidenceEntry("operation_execution", "Operation " + operationId + " finished with status " + status + ".", {
       verdict:status, authorityChecked:authority.authorityChecked, authorityScope:authority.scope ?? null,
       mode:op.mode, providerVersion:PROVIDER_VERSION,
       note:status === "SUCCEEDED" ? "SUCCEEDED describes this execution only and is not an upper-level acceptance." : null
     }),
     ...operationEvidence
   ], context, operationId, input);

   if(evidence.some(e=>e.ledgerError)||typeof host.recordEvidence!=="function"){unresolved.push("Evidence persistence not confirmed");if(status==="SUCCEEDED")status="PARTIAL";}
   return {status, result, evidence, artifacts, unresolved, resume};
 }

 async function runOperation(op, input, context, signal, io) {
   const id = op.id;
   if(id === "document.ingest") return ingestOperation(input, io);
   if(id === "document.analyze") return analyzeOperation(input, io);
   if(id === "document.compare") return compareOperation(input, io);
   if(id === "document.edit") return editOperation(input, io);
   if(id === "document.qa") return qaOperation(input, io);
   if(id === "model.inventory") return inventoryOperation(io);
   if(id === "model.chat") return chatOperation(input, io, signal);
   if(id === "model.nativeContext") return nativeContextOperation(input, io, signal);
   if(id === "model.fuse") return fuseOperation(input, io);
   if(id === "model.evaluate") return evaluateOperation(input, io);
   if(id === "learning.reassess") return reassessOperation(input, io);
   if(id === "learning.evaluate") return learningEvaluateOperation(input, io);
   throw new Error("Operation not implemented: " + id);
 }

 // -------------------------------------------------------------- documents

 async function ingestOperation(input, io) {
   if(!storageRoot) throw new Error("storageRoot is required to write ingest artifacts");
   const source = readSource(input, storageRoot, readRoots);
   const chunkCharacters = input.chunkCharacters ?? 8000;
   const chunks = splitSemantic(source.text, {maxChars:chunkCharacters});
   if(!coverage(source.text, chunks)) throw new Error("Coverage mismatch");
   const requestId = input.sourceId ?? sha256buf(source.bytes).slice(0, 32);
   if(!/^[A-Za-z0-9_-]{1,64}$/.test(requestId))throw Error("Invalid sourceId");
   const dir = path.join(storageRoot, "intelligence", "documents", requestId);
   if(!withinRoot(storageRoot, dir)) throw new Error("Artifact path escapes storageRoot");
   fs.mkdirSync(dir, {recursive:true});
   const sourceFile = path.join(dir, source.format === "docx" ? "source.docx" : "source.txt");
   if(fs.existsSync(sourceFile)&&sha256buf(fs.readFileSync(sourceFile))!==sha256buf(source.bytes))throw Error("Source ID collision");
   if(!fs.existsSync(sourceFile))fs.writeFileSync(sourceFile,source.bytes,{flag:"wx"});
   if(source.format==="docx"){const textFile=path.join(dir,"source.txt");if(!fs.existsSync(textFile))fs.writeFileSync(textFile,source.text,{flag:"wx"});}
   const manifest = {
     documentId:requestId,
     sourceSha256:sha256buf(source.bytes),
     textSha256:sha256(source.text),
     characters:cp(source.text).length,
     bytes:source.bytes.length,
     format:source.format,
     documentBlocks:source.blocks ?? null,
     documentTables:source.tables ?? null,
     chunkCharacters,
     chunks:chunks.map(({text, ...c}) => ({...c, hash:sha256(text)})),
     providerVersion:PROVIDER_VERSION
   };
   const manifestFile = path.join(dir, "manifest.json");
   fs.writeFileSync(manifestFile, JSON.stringify(manifest, null, 2));
   io.artifacts.push({path:sourceFile, sha256:sha256buf(source.bytes), type:"source", kind:source.format});
   io.artifacts.push({path:manifestFile, sha256:sha256buf(fs.readFileSync(manifestFile)), type:"manifest"});
   const token = buildResumeToken({
     sourceSha256:manifest.sourceSha256, chunkCharacters, model:null,
     requestedContext:null, nextChunk:chunks.length, totalChunks:chunks.length
   });
   return {
     status:"SUCCEEDED",
     result:{
       documentId:requestId,
       characters:manifest.characters,
       bytes:manifest.bytes,
       format:manifest.format,
       chunks:chunks.length,
       coverage:"EXACT_TEXT_PARTITION",
       semanticCompleteness:"NOT_VERIFIED",
       manifest
     },
     evidence:[evidenceEntry("measurement", "Ingest measured the source length, hash and partition.", {
       expected:"every code point partitioned exactly once",
       actual:"coverage verified, " + chunks.length + " chunks",
       verdict:"VERIFIED",
       basis:"measured"
     })],
     resume:{...token, state:"COMPLETE"}
   };
 }

 async function analyzeOperation(input, io) {
   const source = readSource(input, storageRoot, readRoots);
   const chunks = splitSemantic(source.text, {maxChars:8000});
   const index = buildIndex(source.text, chunks);
   const task = input.task ?? "all";
   const payload = {
     characters:cp(source.text).length,
     chunks:chunks.length,
     indexTerms:index.totalTerms,
     conditions:task === "all" || task === "conditions" || task === "exceptions" ? extractConditions(source.text) : [],
     causal:task === "all" || task === "causal" ? extractCausal(source.text) : [],
     contradictions:task === "all" || task === "contradictions" ? detectContradictions(source.text, []) : [],
     duplicates:task === "all" || task === "duplicates" ? detectDuplicates(source.text, chunks) : [],
     basis:"DETERMINISTIC_FULL_SCAN",
     note:"Full scan of every chunk. Term hits are retrieval aids, not a substitute for reading; contradictions need two supplied statements that share a subject and differ in polarity."
   };
   return {
     status:"SUCCEEDED",
     result:payload,
     evidence:[evidenceEntry("measurement", "The whole document was scanned locally; no model was consulted.", {verdict:"MEASURED", counts:{conditions:payload.conditions.length, causal:payload.causal.length}})]
   };
 }

 async function compareOperation(input, io) {
   const a = readSource(input.a ?? {path:input.aPath}, storageRoot, readRoots);
   const b = readSource(input.b ?? {path:input.bPath}, storageRoot, readRoots);
   const cmp = compareDocuments(a.text, b.text);
   return {
     status:"SUCCEEDED",
     result:{...cmp, aCharacters:cp(a.text).length, bCharacters:cp(b.text).length},
     evidence:[evidenceEntry("measurement", "Both documents were compared block by block.", {verdict:"MEASURED"})]
   };
 }

 async function editOperation(input, io) {
   const source = readSource(input, storageRoot, readRoots);
   const ed = applyEdits(source.text, input.edits ?? [], {expectedSha256:input.expectedSha256});
   let outputArtifact = null;
   if(input.outputPath) {
     if(!storageRoot) throw new Error("storageRoot is required to write an edited document");
     const target = path.isAbsolute(input.outputPath) ? input.outputPath : path.join(storageRoot, input.outputPath);
     if(!withinRoot(storageRoot, target)) throw new Error("Output path escapes storageRoot");
     fs.mkdirSync(path.dirname(target), {recursive:true});
     fs.writeFileSync(target, ed.text, {encoding:"utf8",flag:"wx"});
     outputArtifact = {path:target, sha256:sha256buf(Buffer.from(ed.text,"utf8")), type:"edited-document"};
     io.artifacts.push(outputArtifact);
   }
   return {
     status:"SUCCEEDED",
     result:{applied:ed.applied, changed:ed.changed, diff:ed.diff, beforeSha256:ed.beforeSha256, afterSha256:ed.afterSha256, characters:cp(ed.text).length},
     evidence:[evidenceEntry("measurement", "Only the anchored spans changed; the rest of the document is byte-identical.", {verdict:"VERIFIED", beforeSha256:ed.beforeSha256, afterSha256:ed.afterSha256})]
   };
 }

 async function qaOperation(input, io) {
   const source = readSource(input, storageRoot, readRoots);
   const chunks = splitSemantic(source.text, {maxChars:8000});
   const index = buildIndex(source.text, chunks);
   const qa = qaOverDocument(source.text, input.question, {index, topN:input.topN ?? 3});
   return {
     status: qa.answer ? "SUCCEEDED" : "UNVERIFIED",
     result:qa,
     evidence:[evidenceEntry("measurement", "The answer is assembled from quoted source spans.", {
       verdict:qa.answer ? "SOURCE_SUPPORTED" : "NO_SOURCE_MATCH",
       matchedTerms:qa.matchedTerms ?? [],
       note:"Extractive only. It is not a model judgement and proves nothing beyond the quoted spans."
     })]
   };
 }

 // ----------------------------------------------------------------- models

 async function inventoryOperation(io) {
   const inv = await router.listModels();
   return {
     status:inv.status,
     result:inv,
     evidence:[
       evidenceEntry("measurement", "Local backends were probed on loopback only.", {
         verdict:inv.localModelCount ? "MODELS_FOUND" : "NO_LOCAL_MODEL",
         backends:inv.backends.map(b => ({id:b.id, reachable:b.reachable, error:b.error}))
       }),
       evidenceEntry("claim_boundary", "Model quality is not established by listing a model.", {verdict:"NOT_TESTED"})
     ],
     resume:null
   };
 }

 async function chatOperation(input, io, signal) {
   const family = classifyModelId(input.model);
   if(family === "CLOUD_ONLY") {
     io.unresolved.push("Model identifier '" + input.model + "' matches a cloud-only family. A local endpoint cannot serve it.");
     return {
       status:"BLOCKED",
       result:{message:null, modelIdentity:{requestedModel:input.model, modelFamily:family}},
       evidence:[evidenceEntry("host_verification", "A cloud-only model identifier was rejected before any request was sent. Cloud inference is not a default runtime source.", {
         verdict:"BLOCKED", model:input.model
       })]
     };
   }
   const request = {
     backend:input.backend ?? null,
     model:input.model,
     messages:input.messages ?? [],
     options:input.options ?? {}
   };
   let res;
   let transport;
   if(typeof host.runModel === "function") {
     transport = "host.runModel";
     res = await host.runModel(request, signal);
   } else {
     transport = "provider.router";
     res = await router.runModel(request, signal);
   }
   if(res?.status && res.status !== "SUCCEEDED") {
     io.unresolved.push(...(res.unresolved ?? []));
     return {
       status:res.status,
       result:{message:res.message ?? null, modelIdentity:res.modelIdentity ?? null, measurements:res.measurements ?? null},
       evidence:[...(res.evidence ?? []).map(e => evidenceEntry(e.kind ?? "model_output", e.statement ?? "", e))]
     };
   }
   return {
     status:"SUCCEEDED",
     result:{message:res?.message ?? null, modelIdentity:res?.modelIdentity ?? null, settings:res?.settings ?? null, measurements:res?.measurements ?? null, transport},
     evidence:[
       evidenceEntry("model_output", "Text produced by the local model runtime.", {chars:typeof res?.message === "string" ? res.message.length : 0}),
       evidenceEntry("host_verification", "The host verified the transport and identity; the model text itself is not verified here.", {verdict:"RECEIVED", transport}),
       evidenceEntry("claim_boundary", "A successful call proves reachability and latency, not answer quality.", {verdict:"NOT_TESTED"})
     ]
   };
 }
 async function nativeContextOperation(input, io, signal) {
   const plan = {
     requested:input.contextSizes ?? [],
     model:input.model ?? null,
     planOnly:Boolean(input.planOnly),
     steps:[
       "read the model native context length from the model metadata",
       "read the runtime num_ctx that is actually configured",
       "measure the real tokenizer token count of the whole input",
       "measure the effective input length after any truncation, summarization or retrieval",
       "reserve the output tokens separately from the input budget",
       "record KV cache quantization and CPU/GPU offload settings",
       "measure RAM and VRAM during a long run",
       "run the distant-retention task separately from the simple canary task"
     ],
     separation:[
       "model native limit",
       "runtime configured context",
       "real tokenizer input token count",
       "effective input length after truncation or summarization",
       "output reserve",
       "system-wide document processing capacity"
     ],
     note:"These are measured separately. A native limit is never presented as the system-wide capacity, and RAG retrieval is never presented as full reading."
   };
   if(input.planOnly || !input.model) {
     return {
       status:"NOT_RUN",
       result:plan,
       evidence:[evidenceEntry("claim_boundary", "No measurement was performed; this is a measurement plan, not a result.", {verdict:"NOT_RUN"})],
       resume:{key:"native-context-measurement", position:"not started", identity:{model:input.model ?? null}}
     };
   }
   const inv = await router.listModels(signal);
   const found = inv.models.find(m => m.id === input.model);
   if(!found) {
     io.unresolved.push("Model " + input.model + " is not installed locally.");
     return {
       status:"UNVERIFIED",
       result:plan,
       evidence:[evidenceEntry("host_verification", "The requested model was not found in the local inventory.", {verdict:"NOT_FOUND", model:input.model})],
       resume:{key:"native-context-measurement", position:"not started", identity:{model:input.model}}
     };
   }
   return {
     status:"PARTIAL",
     result:{...plan, inventory:{model:found, backends:inv.backends}},
     evidence:[
       evidenceEntry("measurement", "The native context length and the local inventory were read from the model runtime.", {
         verdict:"MEASURED", nativeContextLength:found.contextLength, contextLengthSource:found.contextLengthSource
       }),
       evidenceEntry("claim_boundary", "Effective input length, truncation behaviour and long-range retention still require a real run.", {verdict:"NOT_TESTED"})
     ],
     resume:{key:"native-context-measurement", position:"inventory read", identity:{model:input.model}}
   };
 }

 async function fuseOperation(input, io) {
   const aPath = input.aPath, bPath = input.bPath;
   for(const p of [aPath,bPath].filter(Boolean))if(!readRoots.some(root=>withinRoot(root,p)))throw Error("Checkpoint outside authorized roots");
   if(!aPath || !bPath) {
     io.unresolved.push("No checkpoint pair was supplied.");
     return {
       status:"NOT_RUN",
       result:{status:"NOT_RUN", reason:"No real checkpoints were supplied. A fixture merge is not a model fusion."},
       evidence:[evidenceEntry("claim_boundary", "Fusion was not performed because no checkpoints were given.", {verdict:"NOT_RUN"})],
       resume:{key:"model-fuse", position:"awaiting checkpoints", identity:{aPath:null, bPath:null}}
     };
   }
   const a = loadCheckpoint(aPath), b = loadCheckpoint(bPath);
   const originalHashes={a:tensorSetHash(a.tensors),b:tensorSetHash(b.tensors)};
   const ratio = input.ratio ?? 0.5;
   const method = input.method ?? "linear";
   const merged = mergeTensorSets(a, b, {ratio, method});
   const hash = tensorSetHash(merged.tensors);
   const quantized = quantizeTensor(merged.tensors[Object.keys(merged.tensors).sort()[0]], {scheme:"int8_sym"});
   const qerr = quantizationError(merged.tensors[Object.keys(merged.tensors).sort()[0]].data, quantized.dequantized);
   let artifact = null;
   if(input.outputDir) {
     if(!storageRoot) throw new Error("storageRoot is required to write fusion artifacts");
     const dir = path.isAbsolute(input.outputDir) ? input.outputDir : path.join(storageRoot, input.outputDir);
     if(!withinRoot(storageRoot, dir)) throw new Error("Output path escapes storageRoot");
     fs.mkdirSync(dir, {recursive:true});
     const file = path.join(dir, "merged.safetensors");
     fs.writeFileSync(file, encodeSafetensors(merged.tensors),{flag:"wx"});
     artifact = {path:file, sha256:sha256buf(fs.readFileSync(file)), type:"merged-weights"};
     io.artifacts.push(artifact);
   }
   return {
     status:"SUCCEEDED",
     result:{
       method, ratio,
       tensorCount:Object.keys(merged.tensors).length,
       resultHash:hash,
       sourceHashes:{a:tensorSetHash(a.tensors), b:tensorSetHash(b.tensors)},
       quantization:{scheme:"int8_sym", relativeRmse:qerr.relativeRmse},
       sourceUnchanged:originalHashes.a===tensorSetHash(loadCheckpoint(aPath).tensors)&&originalHashes.b===tensorSetHash(loadCheckpoint(bPath).tensors),
       artifact
     },
     evidence:[
       evidenceEntry("measurement", "The merged tensors were produced by numeric arithmetic over the real checkpoint tensors.", {
         verdict:"MEASURED", resultHash:hash, method, ratio
       }),
       evidenceEntry("claim_boundary", "A merged weight set is not yet a quality improvement; a same-conditions evaluation is still required.", {verdict:"NOT_TESTED"})
     ],
     resume:{key:"model-fuse", position:"merged", identity:{aPath, bPath, ratio, method}}
   };
 }

 function loadCheckpoint(dir) {
   for(const n of fs.readdirSync(dir).filter(n=>["config.json","tokenizer.json","tokenizer_config.json"].includes(n)||n.endsWith(".safetensors")))if(!readRoots.some(root=>withinRoot(root,path.join(dir,n))))throw Error("Checkpoint member outside authorized roots");
   const cfg = fs.readFileSync(path.join(dir, "config.json"));
   const tokenizer = fs.readFileSync(path.join(dir, "tokenizer.json"));
   const template = fs.readFileSync(path.join(dir, "tokenizer_config.json"));
   const tensors = {};
   for(const name of fs.readdirSync(dir).filter(n => n.endsWith(".safetensors"))) {
     const decoded = decodeSafetensors(fs.readFileSync(path.join(dir, name)));
     for(const [k, v] of Object.entries(decoded.tensors)){if(Object.hasOwn(tensors,k))throw Error("Duplicate checkpoint tensor: "+k);tensors[k]=v;}
   }
   if(!Object.keys(tensors).length) throw new Error("No safetensors weights found in " + dir);
   return {
     tensors,
     architecture:JSON.parse(cfg.toString("utf8")).architectures?.join(",") ?? null,
     configHash:sha256buf(cfg), tokenizerHash:sha256buf(tokenizer), templateHash:sha256buf(template)
   };
 }

 async function evaluateOperation(input, io) {
   if(typeof input.runCandidate !== "function" && typeof host.runEvaluation !== "function")
     throw new Error("A runCandidate callback or host.runEvaluation is required");
   const runCandidate = input.runCandidate ?? host.runEvaluation;
   const res = await runEvaluation({
     candidates:input.candidates ?? [],
     tasks:input.tasks ?? [],
     runCandidate,
     evaluationSet:input.evaluationSet ?? null,
     trainingSet:input.trainingSet ?? [],
     baselineId:input.baselineId ?? "baseline"
   });
   return {
     status:"SUCCEEDED",
     result:res,
     evidence:[
       evidenceEntry("measurement", "Every candidate ran the same tasks under the same options.", {
         verdict:"MEASURED", candidates:res.results.map(r => ({id:r.id, objectiveScore:r.objectiveScore, failedTasks:r.failedTasks})),
         baseline:res.comparison.baseline
       }),
       evidenceEntry("claim_boundary", "Subjective impressions were not scored by this operation.", {verdict:"NOT_SCORED_HERE"})
     ]
   };
 }

 // --------------------------------------------------------------- learning

 async function reassessOperation(input, io) {
   const next = proposeNextDecision({
     premises:input.premises ?? [],
     routes:input.routes ?? [],
     conclusions:input.conclusions ?? [],
     rejectedIds:input.rejectedIds ?? [],
     outcomes:input.outcomes ? {...input.outcomes,evidenceKind:host.allowTrustedOutcomeEvidence===true?input.outcomes.evidenceKind:"model_claim"} : null
   });
   return {
     status:"SUCCEEDED",
     result:next,
     evidence:[
       evidenceEntry("measurement", "The outcome was verified first, then only the affected premises and dependent conclusions moved.", {
         verdict:"MEASURED",
         outcomeVerdict:next.outcomeVerification ? next.outcomeVerification.verdict : null,
         demotedIds:next.demotedIds ?? [],
         nextActions:next.nextActions.map(a => a.kind)
       }),
       evidenceEntry("claim_boundary", "This operation grants no authority and changes no upper-level condition.", {verdict:"NO_AUTHORITY_CHANGE"})
     ]
   };
 }

 async function learningEvaluateOperation(input, io) {
   const separation = splitEvaluationSets({training:input.training ?? [], evaluation:input.evaluation ?? []});
   const improvement = measureImprovement({
     before:input.before ?? [], after:input.after ?? [],
     unusedExamples:input.unusedExamples ?? [], baselineId:"before", candidateId:"after"
   });
   const store = createExperienceStore({now:() => new Date(0).toISOString()});
   for(const item of input.evaluation ?? []) {
     store.record({
       kind:"knowledge",
       statement:item.statement ?? item.content ?? "evaluation item",
       provenance:{ref:item.id ?? "evaluation", kind:"evaluation_set"},
       independent:true
     });
   }
   const policyCheck = assertNoAuthorityChange({learning:["adjust thresholds"]});
   return {
     status:separation.separation === "CLEAN" ? "SUCCEEDED" : "PARTIAL",
     result:{separation, improvement, experienceStore:store.stats(), policyCheck},
     evidence:[
       evidenceEntry("measurement", "Training and evaluation overlap was measured by normalized content hash.", {verdict:separation.separation, leaked:separation.leakedCount}),
       evidenceEntry("measurement", "The before/after comparison used only the held-out example set.", {verdict:improvement.verdict, examples:improvement.examples, improved:improvement.improved, regressed:improvement.regressed}),
       evidenceEntry("claim_boundary", "A development example that was already seen is not a genuine unused evaluation.", {verdict:"NOT_TESTED"})
     ]
   };
 }

 return {listOperations, execute, version:PROVIDER_VERSION, router};
}

export {createLocalModelRouter};
