# Actual public core verification

These results are **actual HTTP + actual Prisma SQLite** tests of the pinned
AnythingLLM public core with the generated Myai2 overlay. They do not use a
fixture WorkspaceChats model, mocked HTTP route, or replacement chat stream.
The original local provider is unavailable; its error path was checked, not
successful LLM inference or RAG answer quality. The agent test reaches the
real websocket handshake and DB invocation, not an agent task's completion.

`core-http-result.json` contains nine checks, including process restart with
persisted history. `overlay-import-result.json` records the tested overlay
asset hashes and deployed ESM import closure. `environment-result.json`
separates the earlier baseline, frontend build, and unavailable browser UI.
These checkpoints do not establish Windows or Project acceptance.

## Reproduction on a disposable checkout

Use a new copy of public core commit
`758d816c9805a206d82df1b050a06020caad651b`. Never run this against an installed
application or user data. Boot creates internal application keys, onboarding
settings, cache and job data even though the test cleans up only its uniquely
named workspace records. The test requires an explicit disposable flag.

1. Install server dependencies inside the isolated copy, then generate Prisma
   and deploy the existing migrations. In this run npm's default resolution
   failed on upstream `apache-arrow@19` versus LanceDB's peer range <=18.1.
   `npm install --ignore-scripts --legacy-peer-deps --no-audit --no-fund`
   succeeded (1101 packages /54 seconds). Install `zod@3.25.76 --no-save` with
   the same flags to resolve MCP's `zod/v3` import; npm had selected3.23.5.
   No global install, administrator operation or model acquisition was used.
2. From `server`, run `node_modules/.bin/prisma generate` and
   `node_modules/.bin/prisma migrate deploy` (41 migrations passed).
3. Generate an overlay using `prepare-overlay.cjs`, supplying this PR's asset
   root, #26's execution asset root and #33's document asset root. Copy only
   that generated overlay into the disposable core. The pinned source checkout
   remains unchanged. The JSON manifest gives each tested asset's hash.
4. Run the harness from any directory:

   ```sh
   MYAI2_QA_DISPOSABLE=1 MYAI2_QA_CORE=/absolute/disposable-core \
   MYAI2_QA_OUTPUT=/absolute/new-evidence-directory \
   node /absolute/Myai2/開発版/anythingllm-native/qa/core-http-smoke.cjs
   ```

The child server and HTTP client run inside the same execution namespace.
`offline-guard.cjs` blocks non-loopback fetch/socket connections and binds
listeners to loopback; telemetry is disabled. This is QA instrumentation,
not a production security boundary. It does not replace the core's actual
DB, middleware, routes, stream or internal modules. The local model endpoint
127.0.0.1:11434 is intentionally unavailable in this run. Start with no native
workspace config in the isolated test environment; explicit operations are
checked without pretending that a local planner model is installed.

## Frontend and remaining UI limit

Frontend dependency installation passed (642 packages /30 seconds) using
`--ignore-scripts --legacy-peer-deps`. The pinned source imports
`regenerator-runtime` without an installed direct dependency; adding it
`--no-save` to the isolated candidate permitted `VITE_API_BASE=/api npm run
build` to finish in28.50 seconds. Its postbuild renames index.html to
_index.html. This is a successful build, not a rendered UI test.

Actual Playwright launch could not start: the installed chromium wrapper
references a missing binary. A scratch-only headless-shell download failed
with CDN403/fallback400. No screenshot, human UI evaluation, Windows Desktop
installation, or update/restore success is claimed.

## Natural-message transport with fixture planner output

`fixture-planner-http.cjs` checks the complete public-core connection:
HTTP chat → native-host `planLocal` → loopback Ollama inventory and chat
transport → #26's actual filesystem executor → actual SQLite chat → full
server restart → native saved-job resume. Five checks passed. The CSV input
is independently checked against output `{a:8,b:7}`; source bytes and output
modification time remain unchanged on resume, and two chat records are saved.
The host owns the configured goals, workspace authorization and file roots.

**The model inventory and returned planner JSON are fixtures.** This verifies
transport, direct module composition, actual artifact generation, persistence
and resumption. It is not real-model natural language understanding, capability
improvement, or an independent external AI evaluation. The fixture endpoint
never downloads a model or forwards anything externally.

Run against the same disposable core with the latest generated overlay:

```sh
MYAI2_QA_DISPOSABLE=1 MYAI2_QA_CORE=/absolute/disposable-core \
MYAI2_QA_OUTPUT=/absolute/new-evidence-directory \
node /absolute/Myai2/開発版/anythingllm-native/qa/fixture-planner-http.cjs
```

The harness creates and removes its own temporary host config, input, artifact,
private native state and uniquely named DB workspace. `fixture-planner-result.json`
contains the five results and exact fixture transport calls.
`fixture-planner-overlay.json` records hashes of the generated candidate assets
used in this test; the earlier import-closure evidence has its own manifest.
The first harness attempt incorrectly expected skill objects, while the actual
registered skill catalog returns string IDs. Correcting that test assertion
permitted the successful final run; no product source change was required.

## Four-PR isolated integration

`integration-result.json` records the exact tested code assets and inherited
proof boundaries. All four branches were merged into a local candidate without
conflicts; no integration branch, new PR or main merge was published. Final Node
run:83/83 pass,0 skipped; Python whole-model17,stream7 and tokenizer28 checks pass.
The first final Node run exposed inherited PID-based temporary directory reuse
in `core.expanded.test.mjs`. Its before-log is retained. The test now uses unique
mkdtemp roots; non-overwrite runtime behavior was preserved, and the final full
suite passed. Do not hide the earlier failure or infer production runtime change.

The real #22 numerical fixture output was inspected by #37's candidate handoff.
This proves byte-level connection only. Original gates stay unchecked. Review
#26/#33 before #37; #22 is independent. Read the original Major acceptance gates
before deciding whether to accept partial implementation into main.

## Latest integration — 2026-12-14

`20261214/WORK_REPORT.md` and `20261214/RESULTS.json` supersede the execution
counts for the latest code. The older files above remain historical evidence.
Latest: combined Node136/136, Python17+10, tokenizer28; actual pinned core/SQLite
HTTP9/9 plus expanded fixture transport12/12 on both #37 and four-Major overlays.
The expanded fixture harness also checks independent original-intent column
rejection before publication, corrected-plan artifact generation, local semantic
reader/separate verifier transport, saved-read reuse, and stale original rejection.
The inventory/model responses are fixtures; semantic understanding is not claimed.
The original Major Gates remain unmet. The latest report binds exact tested code
hashes and records the initial harness-status mismatch and packaging regression.
