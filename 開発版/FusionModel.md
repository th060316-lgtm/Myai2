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
