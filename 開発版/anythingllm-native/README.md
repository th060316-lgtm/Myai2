# AnythingLLM internal candidate — 2026-12-06

This is an additive source overlay for public core commit
`758d816c9805a206d82df1b050a06020caad651b`. The Desktop Electron shell and Windows
installation are not included. It never edits the pinned source or installed app.

## Composition and merge order

Keep capability ownership in #26 (`work-executor.mjs`), #33 (`corpus-core.mjs`,
`document-core.mjs`), and #22 (`fusion-model.py`). #37 composes them directly in the
same server process; it does not use MCP to run these operations. #22 candidates
are read-only byte-verified handoffs, not activated models. Merge #26 and #33
before #37 if accepting these implementation subsets; #22 is independent.
The full original Major acceptance gates remain unmet; these dependencies are
implementation dependencies, not new strategic parent links.

Before merging dependencies, build the isolated overlay with:

```sh
node 開発版/anythingllm-native/prepare-overlay.cjs PINNED_CORE NEW_OVERLAY ../m26/開発版 ../m33/開発版
```

After dependencies are present in one checkout, omit the last two arguments.
Missing dependencies or an unexpected upstream stream.js blob fail before output
creation. Import closure and file SHA256 are recorded in the manifest. Apply the
produced files only to a separate candidate checkout, retaining the original as
rollback. This does not authorize deployment to the user's machine.

## Host configuration and natural goals

Set `MYAI2_NATIVE_CONFIG` to a server-owned JSON configuration, and `STORAGE_DIR`
to the server's existing writable storage. With no config, ordinary chat follows
upstream. Explicit `/myai2 reconcile JSON` and `/myai2 document JSON` use the
workspace's read-only operation policy or its configured workspace user list.
Never place secrets in this repository or in chat payloads.

Example configuration (replace IDs, paths, snapshot and installed model ID from
trusted records; no model is downloaded):

```json
{"workspaces":{"17":{"enabled":true,"userIds":[9],"allowedRoots":["C:/Myai2/work"],"goals":{"ids":{"project":14,"longTerm":16,"major":26,"medium":7450849551},"snapshot":"HOST_VERIFIED_SOURCE_SNAPSHOT"},"model":{"id":"INSTALLED_LOCAL_MODEL","endpoint":"http://127.0.0.1:11434","timeoutMs":60000},"resources":{"documents":[{"id":"ledger","path":"C:/Myai2/work/ledger.txt"}],"modelCandidates":{"candidate-a":"C:/Myai2/work/fused-model"}}}}}
```

### Work from ordinary chat uploads

An enabled workspace can use its standard thread attachments in a natural-language
work request. For example, upload a CSV and request a table quality report with
column types, coverage and missing values. The host keeps a private snapshot of
the selected upload and verifies its digest during resume. An output path may be
supplied within the configured work roots. For an upload profile with no path,
the host names the JSON report in the first configured work root.

The planner receives names, scoped IDs and bounded text excerpts. The executor
reads the complete selected parsed text. CSV, TSV and JSON table data can be
profiled; other parsed files remain text. The upload bridge currently budgets
16 distinct inputs and 1 MiB total parsed UTF-8 per turn. Unavailable input does
not prevent ordinary upstream chat. The profile's content verification checks
the calculations; intent remains marked `job-only` when no host verifier is configured.

Optional `goals.records` contains the raw `project`, `longTerm`, `major`, `medium`
records. Parent relationships are checked with the existing hierarchy parser.
Without records the evidence explicitly says host-configured IDs, not live
GitHub validation. A changed goal snapshot cannot silently resume old work.
Scope is supplied by validated AnythingLLM workspace/user/thread, never by the
model's JSON. Scope leases, job checkpoints, and provenance-linked experience
records survive service restart. Private state and config files are excluded
from model-selected read/write operations even when a wider root is configured.

The local model proposes `work`, `resume`, `corpus`, `candidate` or `chat` intent.
Only installed local Ollama inventory entries can be used; no remote fallback,
model download or training is performed. Work supports CSV/JSON aggregation,
record reconciliation and source-preserving text editing. Trusted skills can
extend #26; a plan cannot register executable code, grant permissions, change
acceptance, or declare its own verification. The natural goal is preserved by
the host. Corpus facts/conditions use #33's explicit extraction grammar; arbitrary
natural-language semantics are not established by those rules.

The hook runs after reserved commands and agent selection. Therefore upstream
`automatic` workspaces that choose the agent route remain agent-driven; native
natural work is available on the standard chat route (for example `chat` mode).
This is deliberate route preservation, not evidence of automatic agent integration.
Internal results are stored as included workspace chats. A DB failure produces an
abort rather than successful finalization; saved work must be inspected before
retrying. Output publication has its own resume/verification contract.

## Reproduction and evidence

```sh
MYAI2_UPSTREAM=PINNED_CORE MYAI2_EXECUTION_ASSETS=../m26/開発版 MYAI2_DOCUMENT_ASSETS=../m33/開発版 node --test 開発版/*.test.mjs 開発版/anythingllm-native/*.test.cjs
```

`qa/` records actual public-core HTTP, SQLite and frontend build checks. A
fixture planner in service tests is explicitly not real model intent evaluation.
Real model knowledge/reasoning/creative gains, Windows/Desktop deployment,
real provider/RAG answer quality, 46-software execution and Astra superiority
remain unverified. Source-span integrity does not establish semantic correctness.

## 2026-12-14 integration additions

`createNativeService` accepts trusted `verifyIntent`/`verifyArtifact` callbacks;
#26 receives the original message separately from the planner job. Resume retains
that original purpose. `resources.workIntents[SHA256(JSON.stringify(message))]`
may hold an independently prepared task contract. `requireIndependentIntent:true`
refuses execution when neither an independent task nor a verifier is available.
Default compatibility mode reports job-only verification without a semantic claim.

For the standard native host, optional `intentVerifierModel:{id,endpoint}` uses a
separate local-model invocation to check the original purpose and actual sources.
Optional `resources.corpusMode:"model"` and
`semanticModels:{reader:{id,endpoint},verifier:{id,endpoint}}` connect full source
chunk reading and separate meaning verification to #33. Both models must already
exist in local inventory; the existing loopback router grants no download or
training. The same model can be configured in both roles, but separate prompts do
not prove independent model judgment, accuracy or general comprehension. Grammar
mode remains the default. Missing callbacks in model mode fail explicitly. Corpus
read checkpoints preserve source hashes and original Unicode spans.

Transport retries with the same host request ID replay the saved response and
refuse a different message under that ID. A new request ID remains an intentional
new execution; equal goal text is not silently collapsed. Planner failures leave
best-effort local diagnostics and fall through to ordinary chat. Optional
`readOnlyOperations:{enabled,userIds}` applies a separate host policy to explicit
JSON-only legacy commands; no configuration preserves their existing availability.

Process leases publish complete owner records by atomic hardlink, identify process
birth where available, and never steal a live owner by elapsed time. Dead owners
remain immutable generation markers; concurrent reclaimers contend on the same
successor without deleting a newly acquired lease. Empty/corrupt legacy leases
require explicit host recovery while old owners are stopped. Hardlink-unavailable
filesystems fail explicitly rather than using an unsafe empty-lock fallback.

## Immutable release install/update/rollback candidate

`release-manager.cjs` packages an explicitly selected source tree using a complete
SHA256 manifest, recursively copies it into a new immutable release, verifies bytes
and manifest before and after a host health callback, and atomically replaces a
small `current.json` pointer. Old releases and external storage/SQLite data stay in
place. Rollback validates the selected old release before pointer replacement.
It does not edit an installed Desktop, change PATH/registry, use junctions, download
dependencies, stop servers, or move user data. Stop the candidate server before
activation; after resolving the verified release directory, start that tree with
the already available Node runtime and existing external storage configuration.
Package the release manager alongside its sibling `../process-lease.cjs`.

```sh
node release-manager.cjs manifest SOURCE > MANIFEST.json
node release-manager.cjs publish SOURCE NEW_DEPLOYMENT_ROOT RELEASE_ID MANIFEST.json
node release-manager.cjs resolve NEW_DEPLOYMENT_ROOT
node release-manager.cjs rollback NEW_DEPLOYMENT_ROOT
```

The CLI records health `NOT_RUN`; the programmatic API accepts a trusted
`check(candidateDirectory)` that must return exactly true. No health callback or
fixture test proves the real server/Windows gate. Tests cover recursive install,
update, rollback, DB preservation, corruption, source changes, pointer-write
failure, and mutations by health callbacks, on Linux. Windows/NTFS, Desktop,
real-model comprehension and actual on-machine install/update/restore remain
unverified; the original Major acceptance gate remains unmet.

### CPU planner probe

With the pinned upstream source available, run `node --test` on
`anythingllm-native/overlay-integration.test.cjs` with `MYAI2_UPSTREAM` set to
that source root. The local-model case also uses `MYAI2_TEST_LOCAL_MODEL_ENDPOINT`
and the installed model ID `qwen2.5-0.5b-instruct`. The optional
`qa/transformers-ollama-probe.py MODEL_DIR --bf16 --max-new-tokens 96` binds the
probe to loopback and loads local weights without a download. Start it with
`HF_HUB_OFFLINE=1 TRANSFORMERS_OFFLINE=1` and set the test endpoint to
`http://127.0.0.1:11445`. The probe calls the pinned chat handler using test
boundaries for authenticated scope, parsed-file results and chat database writes.

### Composable work

The local planner can propose a workflow as a sequence of available operation
IDs. The host checks input and output types before work starts and allows one
repair for an invalid plan. Administrators can supply a local
`fallbackPlannerModel` using the same fields as `model`. A workflow may reuse
an accepted recipe from the same conversation. The host resolves and validates
each operation again against the available catalog. Recipes store operation IDs,
without source text, paths or artifacts.

On hosts with FFprobe, the workflow catalog discovers it on the host PATH.
The workspace can bind a particular installation with the trusted
`software.ffprobe` absolute path. The operation feeds local SubRip text through
stdin and uses a separate cue parser to verify every reported time. Configure
`MYAI2_TEST_FFPROBE` to exercise the real binary in the overlay integration
suite. A job without an independent intent verifier continues to report its
intent-verification mode as `job-only`.

A local backend with JSON Schema output support may set
`model.structuredPlanning: true` (or set it on `fallbackPlannerModel`). Ollama
uses its `format` field. The OpenAI-compatible route uses `response_format`.
The host applies its own validation after inference in both modes.
[Ollama structured outputs](https://docs.ollama.com/capabilities/structured-outputs)

### Bounded corpus model requests

With the existing model corpus mode, a natural chat request can select
`documentIds` from host-configured documents or authenticated conversation
uploads. If no documents are configured, the current conversation uploads are
the default source set. Checkpoints are keyed by source digests, reader identity
and budget, with one atomic record per completed chunk. The historical
checkpoint can supply validated records to the new layout.

The default reader and verifier payload limit is 16 KiB of serialized UTF-8.
Hosts can set `semanticModels.maxInputBytes` and `semanticModels.maxChars`.
The embeddable APIs and trusted host capabilities can also supply separate
reader and verifier input measurement callbacks. A byte budget is a transport
bound. Use an exact tokenizer/template measurement and an output reserve to
establish the deployed model's usable context.

The verifier receives original source windows and explicit correction anchors
when a full-corpus request does not fit. Bounded observations can still feed
aggregation and relations. Incomplete semantic verification is reported as
`PARTIAL` through the query result so a subtotal cannot be mistaken for a
verified whole-corpus answer.

To reproduce the measurement, pipe
`node qa/corpus-input-budget-probe.mjs BASELINE_CODE_DIRECTORY`
from the development directory to
`python qa/corpus-input-budget-tokenize.py LOCAL_MODEL_DIRECTORY`
using the already installed tokenizer and Transformers package with offline
mode enabled. The probe labels model callbacks as fixtures and records the
actual chat template token counts. It makes no model inference calls.
