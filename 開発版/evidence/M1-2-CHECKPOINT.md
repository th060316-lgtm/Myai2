# Tactical Checkpoint — 2026-12-06 / whole-model numerical fusion

Strategic Issue: #15, Project #14.
Current Tactical Objective: #22 / Medium M1-2.2 (PR comment 7450870234).
Strategic Contribution: Extend the inherited bounded-memory shard merger into a model-directory candidate supply path; preserve tensor interpretation, tokenizer and source provenance across re-sharding and repeated fusion.

## Change Boundary

Preserve / Must Not Regress: Existing fusion-core/fusion-lab and single-shard execution, source models, Git history, model acquisition/training authority, free/local/offline operation. No main merge or user-PC changes.
Change Scope / Rationale: Add whole-model Python manager, independent I/O tests, reproducible numerical benchmark, usage/route comparison and evidence. Remove unnecessary PyTorch dependency from inherited BF16 tests while retaining independent numerical BF16 assertions and official Safetensors deserialization. Existing merger code remains unchanged.
Regression Surface: FP32/FP16/BF16 numerical paths, old JS fusion tests, source/output preservation, index/config/tokenizer/notice integrity and atomic publication.

## Completed

- Added fusion-model.py: multiple source shards, independently partitioned B, tensor-key matching, chunked scalar/NumPy interpolation, generated index and configurable output shard budget (individual tensors remain indivisible).
- Reject duplicate/malformed indexes, symbolic/traversal shard paths, tensor/config/tokenizer mismatch, direct quantized/custom-code averaging, output overwrite, nonfinite results and changed inputs.
- Require explicit exact notice SHA256 acknowledgement; preserve both source notice sets including repeated fusion lineage. No automatic legal permission claim.
- Stage then publish complete directory using no-replace atomic rename. Linux exercised; Windows code path not exercised.
- Added verify_candidate plus --verify: exact required-file hash coverage, shard inventory/count, tensor count/bytes checks. Numerical and integrity status remain distinct from real-model capability.
- Independent QA found missing integrity coverage enforcement and repeated-notice detection defects; both corrected with regression tests before publication.

## Verified

- Python 3.12.16, NumPy 2.3.5, Safetensors 0.8.0; official Safetensors installed only in /tmp/myai2-fusion-deps for this isolated execution.
- 17 whole-model tests PASS: official output readback and independent values, different input partitions, scalar/NumPy, FP16/FP32, BF16 official deserialization, config/tokenizer/license incompatibility, malformed index, symlink/traversal, source preservation, corrupted input, failed-write cleanup, preexisting/concurrent output preservation, malformed manifest inventory and repeated fusion.
- Inherited fusion-stream-test.py 7 tests PASS; original fusion-core.test.mjs reports 3 compatibility plus 105 numeric/adapter/checkpoint assertions PASS.
- Synthetic whole-model benchmark with chunk_values=65536: source models 8 MiB each -> peak RSS 26788 KiB / 0.125 s; 64 MiB each -> 37456 KiB / 0.455 s. Full output arrays independently equal 3; consumed source SHA256 unchanged. Benchmark excludes fixture generation and official post-load verification from merge process RSS/time. These are local Linux synthetic observations, not constant-memory proof for all models or user-PC predictions.
- Logs: M1-2-whole-model-tests.txt, M1-2-model-scale.jsonl, M1-2-environment.json. Reproduce from 開発版 with Python fusion-model-test.py, fusion-stream-test.py, fusion-model-bench.py and node --test fusion-core.test.mjs; install test deps separately if absent. Runtime scalar path itself has no NumPy/Safetensors requirement.

## Current Position

MODEL_NUMERICAL_CANDIDATE implementation; #22 overall Acceptance Gate remains unmet. Merge readiness classification: conditional candidate for this numerical implementation, not accepted model-intelligence fusion. Whole-model candidate manifest can feed #37 intelligence-source candidate registration only after integrity verification; it must retain NOT_TESTED quality/inference.

## Blocker / Unresolved

No real model weights found in task workspace/cache. No new model acquisition or training run authorized/performed. Actual architecture/config/tokenizer loader, inference, same-condition parent/candidate ability comparison, Japanese/knowledge/reasoning/creativity/specialist improvements, interference/forgetting and Windows real-machine behavior remain unverified. Arbitrary adapter full-model execution, distillation training and quantized conversion are separate transfer routes, not implemented by this manager; existing adapter assets remain preserved.

## Next Action

In the authorized local-model environment, inspect compatible parent checkpoints and notice terms, generate a candidate, verify integrity, load architecture/tokenizer with actual runtime and run held-out identical-condition parent/candidate evaluation. For 4B/9B incompatible architecture use the documented adapter-with-matching-base or teacher/student distillation route with explicit training authority; do not force arithmetic averaging.

## Do Not Redo

Do not recreate inherited fusion assets or repeat structural strategy classification. Do not report synthetic container/numerical success as real LLM improvement. Reuse committed tests and manager; re-evaluate only changed assumptions or failures.
