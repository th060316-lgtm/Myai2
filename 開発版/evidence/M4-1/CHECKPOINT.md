# Tactical Checkpoint — M4-1 / 2026-12-06
Strategic Issue: #18 / Project #14
Current Tactical Objective: #33 / M4-1.2 full-source structured reasoning and edits
Strategic Contribution: long inputs now support source-addressed cross-document conditions, exceptions, correction precedence, unresolved-contradiction rejection, exact numeric aggregation and relation traversal. Existing source-backed document extraction is retained.

## Change Boundary
Preserve / Must Not Regress: document-core split/coverage/quote/edit contracts, DOCX, original MCP/46-software routes, original input, goal hierarchy, offline runtime and permissions.
Change Scope / Rationale: add corpus-core/corpus-bench; expose through document-run direct API and corpus CLI. Fix two evidence failures: nonexistent explicit identifiers incorrectly matched generic CJK words; astral code points shifted condition/causal source spans.
Regression Surface: all existing Node tests, existing tokenizer-measure tests, original document CLI and fixture, native source references. No user PC changes, model weights, model training, main merge or stable promotion.

## Completed
- Declarative host-configured extractors scan every source line. Each recognized assertion carries source SHA256, line, code-point span, exact quote and editable value span. Unrecognized nonempty lines remain visible; no general comprehension claim.
- Explicit numeric revisions supersede old values; same-revision conflicts remain unresolved and querying them rejects rather than last-wins.
- JSON AST conditions and exceptions, three-valued unknown handling, explicit or observed-field subject domains, sum/count/min/max; missing values and unknown predicates cannot masquerade as complete. Source relations support bounded traversal and cycle detection.
- Two-document source edits verify hashes and quotes before constructing changes, reuse existing applyEdits and preserve originals.
- Optional host-model reader scans all chunks, checks exact quotations and emits per-chunk checkpoints; changed inputs or reader identity reject stale reuse. This test uses a callback fixture, not an LLM.
- Existing document-run exposes analyzeCorpusFiles and `corpus MANIFEST_JSON` CLI. No new network dependency in runtime.

## Verified
- `node --test 開発版/*.test.mjs`: see node-regression.log. Includes real filesystem/CLI tests, existing document/core/thinking/provider/46-catalog tests and corpus cases.
- `python 開発版/tokenizer-measure.test.py`: 28 checks pass.
- One intermediate full-suite run reported core.expanded.test.mjs failed; the final full rerun passes. No core/adapter implementation or test was changed. Earlier failure details were not retained, so the intermittent cause is unconfirmed; concurrent adapter fixture interference is a possibility, not an established finding.
- `node 開発版/corpus-bench.mjs OUTPUT_DIR`: existing synthetic fixture generator plus distributed ledger/conditions/corrections; 3 docs, 5,078,968 source characters, 40,780 assertions, 10,000 accounts; 769 corrections; independent eligible count 5,715 and sum 2,852,607 both match; source relation path and 2-document edit pass.
- Official Qwen/Qwen2.5-0.5B tokenizer (pinned revision and SHA in token-count.json) counts 4,158,164 actual tokens on 5,078,970 characters including two document separators. Input SHA256 recorded. Tokenizer definition only, no weights acquired. Raw-text count; deployed model context length and chat template are separate and untested.
- corpus-report.json records Linux Node24 timing/resource measurements: scan ~466ms, query ~42ms, cross-document edit ~740ms, peak RSS 610644 KiB including fixture construction. These are synthetic structured-data measurements and not Windows performance predictions.
- Independent internal QA found aggregate-domain omission and conservative boolean truth-table defects; reproduced and repaired with regression cases.

## Current Position
Functional code candidate; Major Acceptance Gate remains UNMET. The actual-token quantity requirement and tested structured operations advance; unrestricted natural-language condition/causal interpretation, loss accounting across model chunk boundaries, real model inference/quality, broad multi-document consistency and Windows deployment remain unverified. Quote validation alone is not semantic validation.

## Reproduction
1. `node --test 開発版/*.test.mjs`
2. `python 開発版/tokenizer-measure.test.py`
3. `node 開発版/corpus-bench.mjs OUTPUT_DIR`
4. With an already available tokenizers runtime and the pinned tokenizer JSON: `python 開発版/tokenizer-measure.py TOKENIZER_JSON OUTPUT_DIR/all-input.txt --model-id Qwen/Qwen2.5-0.5B`. Verify source and tokenizer SHA256 against token-count.json. The test dependency and tokenizer definition were isolated in scratch, not installed on the user's PC and not required for normal corpus operations.

## Blocker / Unresolved
No installed local LLM or user Windows connection; no real model reasoning/retention test. Synthetic schema extraction and callback fixtures cannot prove general semantic understanding. Explicit revision numbers are trusted source data conventions, not authority inferred from arbitrary text. Extractor regexes and query AST are trusted host configuration and must not be accepted as source-granted execution permissions.

## Next Action
Integrate corpus-core API into #37 internally; use a permitted installed local model reader for real source understanding, relation compression and independent semantic quality evaluation on the same token-measured corpus and non-synthetic documents. Evaluate unsupported text and chunk-boundary losses explicitly.

## Do Not Redo
Do not substitute character count for the measured token count, retry the fixed absent-identifier bug without new evidence, claim model inference from a reader callback, duplicate old fixture generation, or call this Major/Project complete.

## Follow-up — English compound-word preservation
The absent-identifier gate now applies to digit-bearing compound identifiers only. Natural hyphenated words such as `winter-only` retain the existing component-word lookup. Added regression; affected corpus/CJK/document suites rerun successfully (21 Node tests, including the existing 7+34 document assertion suites). This does not broaden retrieval into semantic inference.
