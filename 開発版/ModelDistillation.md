# M1-1.2 / LT1: Offline response distillation experiment (candidate)

This additional route complements existing fusion-model.py, model-eval.mjs and fusion-evaluation.mjs.
Dense weight fusion requires matching tensor semantics. Response distillation can instead use
reviewed prompt/teacher-answer pairs with a student tokenizer, even when teacher and student
architectures differ. It trains candidate LoRA weights; this is not merely model routing and
does not require a teacher at later student inference. It does not replace #22's other transfer routes.

## Invocation and scope
No dependency installation, model acquisition, automatic activation, system PATH changes, or
modification of a running installation. Invoke only with authorization for actual training and
locally available compatible dependencies, base Hugging Face Safetensors, and reviewed data
rights. PyTorch, Transformers and PEFT capabilities must be checked in the actual environment;
optional NF4 additionally needs a working CUDA/bitsandbytes path. Existing Ollama GGUF is not
directly a HF training checkpoint. This is one optional research route, not a universal requirement.

Training and holdout JSONL rows each contain prompt, response and source strings. Use reviewed
teacher responses (source identifies their origin/model/version). Keep independently authored
holdout answers and later final/creative/regression tasks outside training. Normalized exact
prompt overlap is rejected, but this does not establish semantic non-overlap.
Use --base, --train, --holdout, --output and --rights with local paths and reviewed rights note;
--device, --nf4, --rank, --targets, --max-tokens, --epochs, --lr and --seed are experiment options.
See --help. The selected chat template must preserve a generation prefix; incompatible templates
need a separate encoding path. No silent truncation. Only assistant continuation receives loss.
No claim of multimodal model support. The exact local architecture and dependencies still need a smoke test.

Candidate output is separate and must not exist. Source and dataset SHA256s and output hashes
are recorded; final myai2-distillation.json marks candidate publication, not acceptance.
If interrupted before publication, an incomplete folder must not be accepted. No resume/checkpoint
mechanism in this first trainer. Real model loading, PEFT serialization/reload, runtime identity,
Windows CPU/GPU performance and deployment are not verified. Holdout loss is diagnostic only.

## 2026-12-15 evidence and research
Isolated Linux, Python 3.13.5, installed PyTorch. Four synthetic unit tests passed; py_compile passed.
Actual 40 optimizer steps on synthetic frozen-base student: loss 2.1694068908691406 -> 0.06356050074100494;
frozen base unchanged, trainable parameter changed. Tests use a toy tokenizer/student, not a pretrained LLM,
and do not test PEFT, NF4, or real quality. No teacher model or real training data downloaded.
Research references:
- https://huggingface.co/docs/peft/en/developer_guides/quantization
- https://huggingface.co/docs/peft/package_reference/lora
- https://huggingface.co/docs/transformers/main/chat_templating
- https://huggingface.co/Qwen/Qwen3.5-9B
- https://huggingface.co/tokyotech-llm/Qwen3-Swallow-8B-RL-v0.2
- https://huggingface.co/cyberagent/CAT-Thinking-8B
- https://arxiv.org/abs/2502.12143
Compare Japanese-specialized teacher candidates, general 4B/9B sources, and other local models
against actual licensing and measured memory/quality. Do not equate architecture similarity,
published scores or lower loss with Myai2's capability gain. Next: actual local model inventory,
choose compatible assets and encoder, use independent examples, train with authorized budget,
reload candidate and compare student/teacher/adapter with unchanged held-out real tasks and
resource measurements. Existing #21 and #15 gates remain unchanged.
