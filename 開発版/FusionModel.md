# Offline whole-model numerical fusion candidate

`fusion-model.py` extends `fusion-stream.py` to dense, local Safetensors model directories. It matches tensors by key even when input shard partition and tensor ordering differ. One chunk from each source and one result chunk are held in memory; complete tensor arrays are not loaded. Headers, the tensor catalog, and provenance hashes remain in memory. `max_shard_bytes` is a soft payload budget: an individual tensor is never split and can exceed that budget. Output retains normal Hugging Face filenames, config/tokenizer assets and an index. This is container compatibility, not proof that a real architecture loads or improves.

Python 3.10+ is required. Runtime has a Python standard-library scalar path; NumPy is optional. Tests additionally require NumPy and the official Safetensors library. No model is downloaded and no custom model code or training runs.

## Use

1. Inspect two existing local model directories: `python fusion-model.py A B --inspect-only`.
2. Review both actual license/notice documents and the returned `licenseAcknowledgements` mappings. Save the exact two mappings as a JSON array. This is an operator acknowledgement, not automated license interpretation or proof that permission exists.
3. Run `python fusion-model.py A B NEW_OUTPUT --license-ack acknowledged.json --ratio 0.5 --chunk-values 262144 --max-shard-bytes 2000000000`.
4. Verify the published files: `python fusion-model.py --verify NEW_OUTPUT`.
5. Before deploying, load the candidate with the actual architecture/tokenizer/runtime and run fixed, held-out Japanese, reasoning, creative, knowledge and specialist tasks against both parents with identical settings. Measure regressions, interference, forgetting, latency and memory. None of these capability checks is inferred from numeric fusion.

Configuration must match except bookkeeping `_name_or_path` and `transformers_version`. All recognized tokenizer assets must match byte-for-byte, including chat-template and added-token configuration. Tensor names, shape and dtype must match. FP32, FP16 and BF16 are supported. No silent precision conversion or token alignment is performed. Quantization/custom executable architecture configuration is rejected from this direct route. The manifest declares `modelQuality: NOT_TESTED`, `loadInference: NOT_TESTED`, and `semanticCompatibility: USER_REVIEW_REQUIRED` even after numeric success.

Input index members must be flat local files; symlinks, duplicate JSON/tensor keys, header/index disagreement, malformed payloads, nonfinite results, existing outputs and outputs inside either source are rejected. All consumed inputs are SHA256 checked before and after processing. Output is built in a sibling staging directory and published with no-replace atomic directory rename (Linux `renameat2` or Windows rename). Other platforms fail publication instead of falling back to an overwrite-prone operation. A concurrent empty output is also preserved. Failure removes this invocation's stage. Power-loss durability and Windows filesystem behavior remain to be tested on the user's actual environment.

`myai2-fusion-manifest.json` records source/notice SHA256 mappings, every generated file's SHA256, numerical method and processing statistics. `verify_candidate()` validates these hashes and re-inspects all shard tensors. This provides integrity relative to the manifest; it does not authenticate a hostile manifest or certify model quality. AnythingLLM may use this verified candidate as a *candidate* supply record, never as an automatically promoted intelligence source.

## Other transfer routes

| Route | Applicability | Existing/reused implementation | Remaining capability evidence |
| --- | --- | --- | --- |
| Dense linear fusion | Equal tensor interpretation, config and tokenizer; shard layout may differ | `fusion-stream.py` and new `fusion-model.py` | Real architecture loading, inference, parent comparison and capability preservation |
| Adapter merge | Adapter matches exact base architecture, tensor layout and scale conventions | Existing `fusion-core.mjs` / `fusion-lab.mjs` adapter candidate utilities | Full model adapter provenance, real checkpoint reload and held-out evaluation; this new manager does not merge arbitrary adapters |
| Teacher/student distillation | Different hidden sizes, tokenizers or architecture, including the recorded 4B/9B mismatch | Existing model evaluation/provider assets can supply later local training/evaluation jobs; comparison reports this alternative | Licensed local teacher/student, explicit training authority, reproducible dataset, trainer and compute; not run here |
| Dequantize, merge, requantize | Quantized parents need valid conversion and target runtime support | Separate conversion stage required; rejected by direct numeric path | Quantization-specific numerical error and real-runtime capability comparison |

Architecture mismatch therefore selects a different research/transfer route; it does not establish that all fusion is impossible. No new model or actual training was authorized or acquired in this run. No local model weights were found in the task workspace/cache. Official Safetensors tests use generated numerical fixtures; they are not LLM intelligence evaluations.

## Installed-runtime capability comparison (2026-12-14)

`fusion-evaluation.mjs` connects the existing local model router to the existing
held-out evaluator. Import `evaluateFusionRuntime(spec, host)` or run
`node fusion-evaluation.mjs LOCAL_SPEC.json`. It neither imports weights into a
runtime nor downloads/trains models. Before this step, retain the existing
`fusion-model.py --verify` and AnythingLLM `inspectFusionCandidate` checks.

The specification contains `candidate` and nonempty `parents`, each with a unique
`id`, explicit `backend`, installed `model` name and exact `expectedDigest` from
local inventory. `routerConfig.backends` (CLI) or `host.routerHost.config`
(API) names local endpoints; the existing router rejects ungranted remote
endpoints. `conditions` requires `datasetVersion`, a `promptTemplate` containing
`{{prompt}}`, and explicit `settings` (`seed`, `temperature`, `num_ctx`,
`num_predict`). Tasks require unique `id`, `prompt`, `axis` and normal model-eval
scorer/ground truth. Missing/empty objective oracle fields, empty JSON field maps, nonfinite numeric targets and missing semantic rubrics are rejected before runtime requests. Creative quality requires the independent verifier; a formatting/keyword match is insufficient. Duplicate model digests under different ids are explicit non-independent-model confounds. Supported axes are `japanese`, `reasoning`, `creativity`,
`domain_knowledge`, `retention`. Examples should be frozen independently from
training material; `trainingSet` detects known exact overlaps. This does not
prove absence of unknown contamination.

Discovery must find the installed model and expected digest; no inference runs
if inventory binding fails. Each request rechecks its local digest, output model
identity and complete output status. Every parent and candidate receives the
same prompts/options. Dataset and template hashes, raw answers, source identity,
per-axis and per-task parent deltas, retention regressions, duration/token
accounting, host RSS and CPU are retained. Unknown runtime RAM/VRAM stays null.
Missing runtime quantization/template/context metadata, unequal quantization or
templates, or context requests beyond the reported maximum are explicit
comparison confounds. Neither two missing conditions nor `executionMode:
real_model` constitutes evidence.

For a separately judged creative or semantic task use `scorer:
external_verifier`, a nonempty `rubric`, and a frozen `assessmentKind` (`subjective` for creative quality, otherwise `objective` or `subjective`), then provide API `host.verifyOutput({task, output})`. This
callback receives no candidate branding and must return `{kind: 'objective' |
'subjective', score: 0..1, evidence: 'nonempty independent rationale'}`. The host
is responsible for the independent judge/rubric. Subjective scores are reported
separately in `subjectiveByAxis`; they never enter the objective composite.
Without the judge the task remains unscored, including in CLI execution.

`COMPARISON_RECORDED` means the configured measurements and judgments were
recorded, including regressions. It never means improvement, authentic model
weights, correct candidate-parent conversion lineage, reviewed license rights,
Major acceptance or activation. Transport can be a fixture; HTTP identity alone
cannot establish genuine model computation. Verify loader/conversion provenance,
exact artifact bytes and actual model rights independently before adoption.

The current environment found no real model weights and neither default local
runtime was reachable. Therefore no real LLM comparison, transfer gain,
interference/forgetting result or architecture load is claimed. Evidence under
`evidence/20261214-fusion/` includes this discovery and new regression execution.
The tests cover simulated HTTP responses and synthetic tensor fixtures, including
all finite binary16 patterns against NumPy and BF16 rounding vectors/finite word
round-trips. Windows single-shard publication now uses no-replace `os.rename`
instead of requiring hardlinks; the missing output parent is created. Windows
execution and power-loss behavior remain untested.
