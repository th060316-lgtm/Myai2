# Model-grounded corpus processing

The existing declarative `scanCorpus/queryCorpus/traceCorpus/editCorpus` path is
preserved. `queryCorpus` remains strict by default. Opt-in `errors:'partial'`
returns valid rows plus subject-specific contradiction/type errors in `unknown`,
with `status:'PARTIAL'` and `completeWithinSchema:false`. Invalid query syntax
still throws. The aggregate is explicitly the known subset, never a complete
answer when `unknown` is nonempty.

`readCorpusWithModel(documents, options)` scans every text chunk. Host options:
`reader`, `readerId`, `maxChars`, `previous`, `onCheckpoint`. Reader returns an
array of `{claim,quote}` objects. Optional `start/end` refer to absolute Unicode
code point positions in the entire source document. Quotes are never trimmed.
Each checkpoint now carries the entire document `sourceSha256` in addition to
chunk `inputHash` and reader identity. An old checkpoint lacking that hash must
be reread; it is not silently promoted. Checkpoint callback mutations cannot
change the in-memory accepted observations. Empty reader results remain explicit
`NO_CLAIMS` / `PARTIAL_CLAIMS`, not comprehension success.

`buildModelCorpusIndex(documents, reading, {verifier,verifierId,maxClaims})`
validates contiguous full-source coverage and source hashes, and turns structured
claims into the same query/trace/edit index. The host verifier is separate from
the reader (different nonempty identity), receives original sources plus an
immutable catalogue of claims, and returns `SUPPORTED`, `UNSUPPORTED`, or
`UNKNOWN`, with a reason. Distinct identity is a host contract, not proof that
two independent models were run. Quote equality alone does not promote facts.
The default semantic claim budget is 100,000 and can be changed by the host.

Structured reader output:

```js
{
  id: 'unique-claim-identity', claim: 'claim text', quote: 'exact source text',
  start: 0, end: 17,
  fact: { subject: '東京組', predicate: '費用', value: 120000,
          kind: 'fact' } // fact | relation | correction
}
```

Relations use the target subject identity as a string value. Corrections require
`supersedes:['specific-earlier-claim-id']`; unknown targets, cross-field targets,
self references and correction cycles are rejected. A correction only removes
explicit targets, retaining unrelated conflicting observations. Unsupported
claims and corrections to unverified targets do not enter the index. The
schema supports scalar facts; conditions and exceptions are evaluated using the
existing explicit query expressions rather than guessed from prose prefixes.
`traceCorpus` preserves all source edge evidence for multi-hop relations.
`editCorpus` still validates all original hash/span guards before changing any
returned document; it does not write files.

`analyzeCorpusFilesWithModel(inputs, options)` in `document-run.mjs` provides the
same route for trusted host text/DOCX source paths, returning `{reading,semantic,
query?}`. Callbacks are host code; neither document text nor model output grants
filesystem/tool authority. This route is embeddable rather than a CLI accepting
executable callbacks.

## Evidence and limits (2026-12-14)

`corpus-model.test.mjs` uses hand-labelled Japanese prose and fixture callbacks
to prove the pipeline, exact spans, corrections, multi-document conditions,
exceptions, trace, edits and false-claim rejection. No actual model inference is
claimed. `qa/pr33-integration-20261214` records a new benchmark and exact local
Qwen tokenizer measurement: 4,158,164 raw tokens, 10,000 accounts, expected sum
2,852,607, 5,715 selected accounts, 769 corrections and exact cross-document
edit/trace. The large benchmark remains synthetic declarative data, not general
natural-language understanding. Raw tokens exclude chat/system/output reserve.
Real-model entailment/causal quality, unseen general documents and Windows are
not established. Original Major Acceptance Gate remains unmet.
