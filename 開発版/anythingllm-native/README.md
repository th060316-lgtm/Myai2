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
upstream unchanged; explicit `/myai2 reconcile JSON` and `/myai2 document JSON`
remain available. Never place secrets in this repository or in chat payloads.

Example configuration (replace IDs, paths, snapshot and installed model ID from
trusted records; no model is downloaded):

```json
{"workspaces":{"17":{"enabled":true,"userIds":[9],"allowedRoots":["C:/Myai2/work"],"goals":{"ids":{"project":14,"longTerm":16,"major":26,"medium":7450849551},"snapshot":"HOST_VERIFIED_SOURCE_SNAPSHOT"},"model":{"id":"INSTALLED_LOCAL_MODEL","endpoint":"http://127.0.0.1:11434","timeoutMs":60000},"resources":{"documents":[{"id":"ledger","path":"C:/Myai2/work/ledger.txt"}],"modelCandidates":{"candidate-a":"C:/Myai2/work/fused-model"}}}}}
```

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
