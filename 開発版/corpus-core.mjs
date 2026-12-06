// Full-source, source-addressed corpus operations. Structured facts are not
// general language comprehension. No source text or model callback grants tools.
import { sha256, applyEdits, splitSemantic } from './document-core.mjs';

const badKeys = new Set(['__proto__', 'prototype', 'constructor']);
function validDocuments(documents) {
  if (!Array.isArray(documents) || !documents.length) throw Error('Documents required');
  const ids = new Set();
  for (const d of documents) {
    if (typeof d.id !== 'string' || !d.id || ids.has(d.id) || typeof d.text !== 'string') throw Error('Unique document id and text required');
    ids.add(d.id);
  }
}
function atom(value) {
  try { const v = JSON.parse(value); if (typeof v === 'number' && !Number.isFinite(v)) throw Error(); return v; }
  catch { return value; }
}
export const DEFAULT_EXTRACTORS = [{
  // E.g. item42.amount = 17 @2. Values may be JSON scalars or plain text.
  pattern: '^\\s*(?<subject>[\\p{L}\\p{N}_:-]+)\\.(?<predicate>[\\p{L}\\p{N}_:-]+)\\s*=\\s*(?<value>.+?)(?:\\s+@(?<revision>\\d+))?\\s*$',
  flags: 'u'
}];
function compileExtractors(extractors) {
  return extractors.map((e, i) => {
    if (!e || typeof e.pattern !== 'string' || e.pattern.length > 4000) throw Error('Invalid extractor');
    // Patterns are trusted host configuration, never interpreted from a document.
    return { id: e.id ?? String(i), regex: new RegExp(e.pattern, (e.flags ?? 'u').replace(/[gyd]/g, '') + 'd') };
  });
}
function sourceInfo(d) { return { id: d.id, sha256: sha256(d.text), characters: [...d.text].length }; }
function addFact(index, fact) {
  if (typeof fact.subject !== 'string' || !fact.subject || typeof fact.predicate !== 'string' || !fact.predicate || badKeys.has(fact.subject) || badKeys.has(fact.predicate)) throw Error('Invalid fact identity');
  if (!Number.isSafeInteger(fact.revision) || fact.revision < 0) throw Error('Invalid revision');
  index.facts.push(fact);
}
function finish(index) {
  const groups = new Map();
  for (const f of index.facts) {
    const key = JSON.stringify([f.subject, f.predicate]);
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(f);
  }
  index.current = []; index.conflicts = []; index.superseded = [];
  for (const facts of groups.values()) {
    const rev = facts.reduce((v, f) => Math.max(v, f.revision), 0);
    const candidates = facts.filter(f => f.revision === rev);
    const distinct = new Set(candidates.map(f => JSON.stringify(f.value)));
    index.superseded.push(...facts.filter(f => f.revision !== rev));
    if (distinct.size > 1) index.conflicts.push({ subject: facts[0].subject, predicate: facts[0].predicate, revision: rev, candidates });
    else index.current.push({ ...candidates[0], evidence: candidates.map(f => f.source) });
  }
  index.coverage = { ...index.coverage, recognizedFacts: index.facts.length, unresolvedConflicts: index.conflicts.length };
  return index;
}

export function scanCorpus(documents, options = {}) {
  validDocuments(documents);
  const extractors = compileExtractors(options.extractors ?? DEFAULT_EXTRACTORS);
  const maxFacts = options.maxFacts ?? 1000000;
  if (!Number.isSafeInteger(maxFacts) || maxFacts < 1) throw Error('Invalid maxFacts');
  const index = { version: 1, basis: 'DECLARATIVE_FULL_SOURCE_SCAN', documents: documents.map(sourceInfo), facts: [], coverage: { lines: 0, matchedLines: 0, unrecognizedNonemptyLines: 0, characters: 0 }, comprehension: 'SCHEMA_LIMITED_NOT_GENERAL_MODEL_UNDERSTANDING' };
  for (const d of documents) {
    let cpOffset = 0, lineNumber = 0;
    // Incremental line traversal avoids an array containing every source code point.
    const lines = /[^\n]*(?:\n|$)/g;
    for (const match of d.text.matchAll(lines)) {
      if (!match[0]) continue;
      const line = match[0].endsWith('\n') ? match[0].slice(0, -1) : match[0];
      let matched = false; lineNumber++; index.coverage.lines++;
      for (const {id, regex} of extractors) {
        const m = regex.exec(line);
        if (!m) continue;
        const g = m.groups ?? {};
        if (!g.subject || !g.predicate || g.value === undefined) throw Error('Extractor needs subject/predicate/value groups');
        const quote = m[0], start = cpOffset + [...line.slice(0, m.index)].length;
        const valueSpan = m.indices.groups.value;
        const valueStart = cpOffset + [...line.slice(0, valueSpan[0])].length;
        addFact(index, { subject: g.subject, predicate: g.predicate, value: atom(g.value), revision: Number(g.revision ?? 0), extractor: id,
          source: { documentId: d.id, sha256: index.documents.find(x => x.id === d.id).sha256, line: lineNumber, start, end: start + [...quote].length, quote,
            valueStart, valueEnd: valueStart + [...g.value].length, valueQuote: g.value } });
        if (index.facts.length > maxFacts) throw Error('Fact budget exceeded; no partial answer returned');
        matched = true;
      }
      if (matched) index.coverage.matchedLines++;
      else if (line.trim()) index.coverage.unrecognizedNonemptyLines++;
      cpOffset += [...match[0]].length;
    }
    index.coverage.characters += cpOffset;
  }
  return finish(index);
}

function resolver(index) {
  const key = (subject, predicate) => JSON.stringify([subject,predicate]);
  const current = new Map(index.current.map(f=>[key(f.subject,f.predicate),f]));
  const conflicts = new Set(index.conflicts.map(f=>key(f.subject,f.predicate)));
  return (subject,predicate) => {
    if(conflicts.has(key(subject,predicate))) throw Error(`Unresolved contradiction: ${subject}.${predicate}`);
    return current.get(key(subject,predicate));
  };
}
function evaluate(expr, lookup, evidence, depth = 0) {
  if (depth > 32 || !expr || typeof expr !== 'object') throw Error('Invalid condition');
  if (expr.op === 'all' || expr.op === 'any') {
    if (!Array.isArray(expr.args) || !expr.args.length) throw Error('Condition args required');
    const values = expr.args.map(x => evaluate(x, lookup, evidence, depth + 1));
    if (expr.op === 'all') return values.includes(false) ? false : values.includes(null) ? null : true;
    return values.includes(true) ? true : values.includes(null) ? null : false;
  }
  if (expr.op === 'not') { const v = evaluate(expr.arg, lookup, evidence, depth + 1); return v === null ? null : !v; }
  const f = lookup(expr.predicate);
  if (!f) return null;
  evidence.push(...f.evidence);
  const a = f.value, b = expr.value;
  switch (expr.op) {
    case 'eq': return JSON.stringify(a) === JSON.stringify(b);
    case 'ne': return JSON.stringify(a) !== JSON.stringify(b);
    case 'gt': case 'gte': case 'lt': case 'lte':
      if (typeof a !== 'number' || typeof b !== 'number') throw Error('Numeric condition required');
      return ({gt:a>b,gte:a>=b,lt:a<b,lte:a<=b})[expr.op];
    case 'in': if (!Array.isArray(b)) throw Error('Array required'); return b.some(v => JSON.stringify(v) === JSON.stringify(a));
    default: throw Error('Unsupported condition operator');
  }
}

export function queryCorpus(index, query) {
  if (index.version !== 1 || typeof query.predicate !== 'string') throw Error('Corpus index and predicate required');
  const predicates = new Set([query.predicate]);
  function conditionFields(expr, depth=0) {
    if (!expr) return;
    if(depth>32) throw Error('Invalid condition');
    if(typeof expr.predicate==='string') predicates.add(expr.predicate);
    if(Array.isArray(expr.args)) expr.args.forEach(x=>conditionFields(x,depth+1));
    if(expr.arg) conditionFields(expr.arg,depth+1);
  }
  conditionFields(query.where); conditionFields(query.except);
  if(query.subjects && (!Array.isArray(query.subjects) || query.subjects.some(s=>typeof s!=='string'||!s)))throw Error('Invalid subject domain');
  const subjects = query.subject ? [query.subject] : query.subjects ? [...new Set(query.subjects)] : [...new Set(index.facts.filter(f => predicates.has(f.predicate)).map(f => f.subject))];
  const rows = [], excluded = [], unknown = subjects.length ? [] : [{subject:null,reason:'NO_MATCHING_SUBJECTS'}], resolved = resolver(index);
  for (const subject of subjects) {
    const evidence = [], lookup = p => resolved(subject, p);
    const fact = lookup(query.predicate);
    if (!fact) { unknown.push({ subject, reason: 'MISSING_VALUE' }); continue; }
    const condition = query.where ? evaluate(query.where, lookup, evidence) : true;
    const exception = query.except ? evaluate(query.except, lookup, evidence) : false;
    if (condition === null || exception === null) { unknown.push({ subject, reason: 'MISSING_CONDITION_OR_EXCEPTION' }); continue; }
    if (!condition || exception) { excluded.push({subject, evidence, reason: exception ? 'EXCEPTION' : 'CONDITION_FALSE'}); continue; }
    rows.push({subject, value: fact.value, evidence: [...fact.evidence, ...evidence]});
  }
  let value = null;
  if (query.aggregate) {
    if (!['sum','count','min','max'].includes(query.aggregate)) throw Error('Unsupported aggregate');
    if (query.aggregate === 'count') value = rows.length;
    else {
      if (rows.some(r => typeof r.value !== 'number' || !Number.isFinite(r.value))) throw Error('Numeric aggregate required');
      value = query.aggregate === 'sum' ? rows.reduce((s,r)=>s+r.value,0) : rows.length ? rows.reduce((s,r)=>query.aggregate==='min'?Math.min(s,r.value):Math.max(s,r.value),rows[0].value) : null;
      if (value !== null && !Number.isFinite(value)) throw Error('Aggregate overflow');
    }
  }
  return { basis: index.basis, rows, excluded, unknown, aggregate: query.aggregate ?? null, value, completeWithinSchema: unknown.length === 0, domain: query.subject||query.subjects ? "EXPLICIT_SUBJECT_DOMAIN" : "SUBJECTS_OBSERVED_IN_QUERY_FIELDS", sourceDocuments: index.documents };
}

// Follow explicit source relations; preserves all edge and final-value evidence.
export function traceCorpus(index, { subject, via = [], predicate, maxHops = 32 }) {
  if (!Array.isArray(via) || via.length > maxHops || maxHops > 128) throw Error('Relation hop budget exceeded');
  const evidence = [], visited = new Set([subject]), resolved = resolver(index);
  for (const relation of via) {
    const edge = resolved(subject, relation);
    if (!edge || typeof edge.value !== 'string') return { status: 'UNRESOLVED', subject, relation, evidence };
    evidence.push(...edge.evidence); subject = edge.value;
    if (visited.has(subject)) return { status: 'CYCLE', subject, evidence };
    visited.add(subject);
  }
  const fact = resolved(subject, predicate);
  return fact ? {status:'RESOLVED',subject,value:fact.value,evidence:[...evidence,...fact.evidence]} : {status:'UNRESOLVED',subject,predicate,evidence};
}

export function editCorpus(documents, proposals) {
  validDocuments(documents);
  if (!Array.isArray(proposals) || !proposals.length) throw Error('Edits required');
  const known = new Map(documents.map(d => [d.id,d]));
  for (const p of proposals) {
    const d = known.get(p.documentId);
    if (!d || p.sourceSha256 !== sha256(d.text) || typeof p.quote !== 'string' || !Number.isSafeInteger(p.start) || !Number.isSafeInteger(p.end) || [...d.text].slice(p.start,p.end).join('') !== p.quote) throw Error('Stale or invalid edit evidence');
  }
  // All proposals validate before constructing any changes. No filesystem writes.
  return documents.map(d => {
    const edits = proposals.filter(p => p.documentId === d.id);
    if (!edits.length) return {id:d.id,text:d.text,changed:false,beforeSha256:sha256(d.text),afterSha256:sha256(d.text),diff:[]};
    return {id:d.id,...applyEdits(d.text, edits.map(p=>({start:p.start,end:p.end,replacement:p.replacement,reason:p.reason})))};
  });
}

// Optional host model reader scans every chunk. It receives source data only.
// Exact quotes prove grounding, not claim truth or comprehension completeness.
export async function readCorpusWithModel(documents, { reader, readerId = "unspecified", maxChars = 8000, previous = [], onCheckpoint } = {}) {
  validDocuments(documents);
  if (typeof reader !== 'function') throw Error('Host model reader required');
  const results = [], manifest = documents.map(sourceInfo);
  const old = new Map(previous.map(r => [JSON.stringify([r.documentId,r.start,r.end]),r]));
  for (const d of documents) for (const chunk of splitSemantic(d.text,{maxChars})) {
    const key = JSON.stringify([d.id,chunk.start,chunk.end]), inputHash = sha256(chunk.text);
    let result = old.get(key);
    if (result && (result.inputHash !== inputHash || result.readerId !== readerId)) throw Error('Stale model read checkpoint');
    const claims = result?.claims ?? await reader({documentId:d.id,chunk:{...chunk},sourceSha256:manifest.find(m=>m.id===d.id).sha256});
    if (!Array.isArray(claims)) throw Error('Model reader must return claim array');
    for (const c of claims) if (typeof c.claim !== 'string' || !c.claim.trim() || typeof c.quote !== 'string' || !c.quote || !chunk.text.includes(c.quote)) throw Error('Ungrounded model claim');
    result = {documentId:d.id,start:chunk.start,end:chunk.end,inputHash,readerId,claims};
    results.push(result);
    if(onCheckpoint) await onCheckpoint({...result});
  }
  return {manifest,results,basis:'HOST_MODEL_EXACT_QUOTE_CHECKED',comprehension:'NOT_ESTABLISHED_BY_QUOTE_MATCH',chunksRead:results.length};
}
