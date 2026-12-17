#!/usr/bin/env python3
"""Myai2 M3-2 candidate: Technique acquisition, provenance, verification, reuse core.

Independent module. Does not require full Myai2 host. Records provenance, rights,
quality criteria, execution conditions. Supports multiple adapters (CLI, pure-Python,
file-only). Experience entries are compatible in shape with learning-core.mjs kinds.

This is an external unverified candidate. Does not claim formal adoption or authority change.
"""
from __future__ import annotations

import hashlib
import json
import os
import shutil
import subprocess
import tempfile
import time
import traceback
from dataclasses import asdict, dataclass, field
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Callable, Dict, List, Optional, Sequence, Tuple

TECHNIQUE_CORE_VERSION = "0.3.0-m3-2-candidate"
SCHEMA = "myai2.technique.v1"


def utc_now() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%S.%fZ")


def sha256_file(path: Path) -> str:
    h = hashlib.sha256()
    with path.open("rb") as f:
        for chunk in iter(lambda: f.read(1024 * 1024), b""):
            h.update(chunk)
    return h.hexdigest()


def sha256_text(text: str) -> str:
    return hashlib.sha256(text.encode("utf-8")).hexdigest()


@dataclass
class Provenance:
    """Source of a technique: document, code path, author note, version, hash."""
    ref: str
    kind: str = "code"  # code | document | observation | transfer
    version: Optional[str] = None
    content_sha256: Optional[str] = None
    rights: str = "unknown"  # unknown | public-domain | oss-permissive | local-personal | restricted
    notes: str = ""

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class QualityCriterion:
    id: str
    description: str
    check: str  # machine-readable hint: exists | sha256 | content_contains | ffprobe | reparse | numeric_range
    params: dict = field(default_factory=dict)


@dataclass
class Technique:
    """Reusable production technique with conditions and independent verification hooks."""
    id: str
    name: str
    domain: str  # e.g. audio-dialogue, vector-diagram, tabular-report
    description: str
    provenance: Provenance
    input_schema: dict
    output_schema: dict
    quality: List[QualityCriterion]
    adapters: List[str]  # preferred adapter ids
    rights_summary: str
    transfer_notes: str = ""
    version: str = "1.0.0"
    tags: List[str] = field(default_factory=list)

    def to_dict(self) -> dict:
        d = asdict(self)
        d["provenance"] = self.provenance.to_dict()
        d["quality"] = [asdict(q) for q in self.quality]
        return d


@dataclass
class ExecutionContext:
    work_dir: Path
    allowed_roots: List[Path]
    timeout_s: float = 120.0
    network_allowed: bool = False
    env_whitelist: Optional[Dict[str, str]] = None
    host_executor: Optional[Callable] = None  # optional trusted host runner
    dry_run: bool = False


@dataclass
class VerificationResult:
    ok: bool
    checks: List[dict]
    message: str = ""
    artifacts: Dict[str, str] = field(default_factory=dict)  # relative path -> sha256

    def to_dict(self) -> dict:
        return asdict(self)


@dataclass
class ExperienceRecord:
    """Shape close to learning-core.mjs EXPERIENCE_KINDS for later bridge."""
    kind: str  # execution | failure | verification | knowledge | observation
    statement: str
    provenance: dict
    scope: Optional[str] = None
    confidence: Optional[float] = None
    evidence: List[dict] = field(default_factory=list)
    technique_id: Optional[str] = None
    success: Optional[bool] = None
    conditions: dict = field(default_factory=dict)
    timestamp: str = field(default_factory=utc_now)
    id: Optional[str] = None

    def finalize(self) -> "ExperienceRecord":
        if not self.id:
            payload = json.dumps({
                "kind": self.kind,
                "statement": self.statement,
                "technique_id": self.technique_id,
                "timestamp": self.timestamp,
            }, sort_keys=True, ensure_ascii=False)
            self.id = sha256_text(payload)
        return self

    def to_dict(self) -> dict:
        self.finalize()
        return asdict(self)


class PathBoundaryError(RuntimeError):
    pass


class TechniqueRegistry:
    def __init__(self, store_root: Optional[Path] = None):
        self._techniques: Dict[str, Technique] = {}
        self._adapters: Dict[str, Callable] = {}
        self.store_root = Path(store_root) if store_root else None
        self._experiences: List[ExperienceRecord] = []
        if self.store_root:
            self.store_root.mkdir(parents=True, exist_ok=True)

    def register_technique(self, tech: Technique) -> None:
        if tech.id in self._techniques:
            raise ValueError(f"Duplicate technique id: {tech.id}")
        self._techniques[tech.id] = tech

    def register_adapter(self, adapter_id: str, fn: Callable) -> None:
        if adapter_id in self._adapters:
            raise ValueError(f"Duplicate adapter: {adapter_id}")
        self._adapters[adapter_id] = fn

    def get(self, tech_id: str) -> Technique:
        if tech_id not in self._techniques:
            raise KeyError(f"Unknown technique: {tech_id}")
        return self._techniques[tech_id]

    def list_techniques(self) -> List[dict]:
        return [t.to_dict() for t in self._techniques.values()]

    def list_adapters(self) -> List[str]:
        return list(self._adapters.keys())

    def record_experience(self, rec: ExperienceRecord) -> dict:
        rec.finalize()
        self._experiences.append(rec)
        if self.store_root:
            path = self.store_root / "experiences.jsonl"
            with path.open("a", encoding="utf-8") as f:
                f.write(json.dumps(rec.to_dict(), ensure_ascii=False) + "\n")
        return rec.to_dict()

    def search_experience(self, *, technique_id: Optional[str] = None, kind: Optional[str] = None,
                          success: Optional[bool] = None) -> List[dict]:
        # Reopen verified experience in a later process. A corrupt trailing record
        # must never become an apparently successful technique recommendation.
        records = self._experiences
        if self.store_root and (self.store_root / "experiences.jsonl").exists():
            records = []
            for line in (self.store_root / "experiences.jsonl").read_text(encoding="utf-8").splitlines():
                if line.strip():
                    records.append(ExperienceRecord(**json.loads(line)))
        out = []
        for e in records:
            if technique_id and e.technique_id != technique_id:
                continue
            if kind and e.kind != kind:
                continue
            if success is not None and e.success != success:
                continue
            out.append(e.to_dict())
        return out

    def resolve_path(self, p: Path | str, ctx: ExecutionContext, *, must_exist: bool = False) -> Path:
        path = Path(p).resolve()
        roots = [r.resolve() for r in ctx.allowed_roots]
        ok = any(path == r or r in path.parents for r in roots)
        if not ok:
            raise PathBoundaryError(f"Path outside allowed roots: {path}")
        if must_exist and not path.exists():
            raise FileNotFoundError(str(path))
        return path

    def run_technique(
        self,
        tech_id: str,
        input_data: dict,
        ctx: ExecutionContext,
        *,
        preferred_adapter: Optional[str] = None,
        verify: bool = True,
    ) -> dict:
        tech = self.get(tech_id)
        adapters = [preferred_adapter] if preferred_adapter else tech.adapters
        adapters = [a for a in adapters if a]
        last_err: Optional[Exception] = None
        result: Optional[dict] = None
        used_adapter = None

        for aid in adapters:
            if aid not in self._adapters:
                continue
            try:
                if ctx.dry_run:
                    result = {
                        "dry_run": True,
                        "technique_id": tech_id,
                        "adapter": aid,
                        "message": "No side effects (dry_run)",
                    }
                else:
                    result = self._adapters[aid](tech, input_data, ctx, self)
                used_adapter = aid
                break
            except Exception as e:
                last_err = e
                self.record_experience(ExperienceRecord(
                    kind="failure",
                    statement=f"Adapter {aid} failed for {tech_id}: {type(e).__name__}: {e}",
                    provenance={"ref": f"technique_core/{TECHNIQUE_CORE_VERSION}", "kind": "code"},
                    technique_id=tech_id,
                    success=False,
                    conditions={"adapter": aid, "error": str(e)},
                    evidence=[{"kind": "traceback", "ref": traceback.format_exc()[-2000:]}],
                ))
                continue

        if result is None:
            msg = f"No usable adapter for {tech_id}. Last error: {last_err}"
            self.record_experience(ExperienceRecord(
                kind="failure",
                statement=msg,
                provenance={"ref": f"technique_core/{TECHNIQUE_CORE_VERSION}", "kind": "code"},
                technique_id=tech_id,
                success=False,
            ))
            raise RuntimeError(msg) from last_err

        verification = None
        if verify and not ctx.dry_run:
            verification = self._default_verify(tech, input_data, result, ctx)
            self.record_experience(ExperienceRecord(
                kind="verification",
                statement=f"Verification for {tech_id}: {'PASS' if verification.ok else 'FAIL'} — {verification.message}",
                provenance={"ref": f"technique_core/{TECHNIQUE_CORE_VERSION}", "kind": "code"},
                technique_id=tech_id,
                success=verification.ok,
                evidence=[{"kind": "check", "ref": c.get("id", "?"), "detail": c} for c in verification.checks],
                conditions={"adapter": used_adapter},
            ))
            if not verification.ok:
                raise RuntimeError(f"Independent verification failed: {verification.message}")

        if ctx.dry_run:
            return {"technique_id": tech_id, "adapter": used_adapter, "result": result,
                    "verification": None, "technique_version": tech.version,
                    "core_version": TECHNIQUE_CORE_VERSION}
        self.record_experience(ExperienceRecord(
            kind="execution",
            statement=f"Executed {tech_id} via {used_adapter}",
            provenance=tech.provenance.to_dict(),
            technique_id=tech_id,
            success=True,
            conditions={
                "adapter": used_adapter,
                "domain": tech.domain,
                "rights": tech.rights_summary,
            },
            evidence=[{"kind": "result_keys", "ref": ",".join(sorted(result.keys()))}],
            confidence=0.7 if verification and verification.ok else 0.4,
        ))

        return {
            "technique_id": tech_id,
            "adapter": used_adapter,
            "result": result,
            "verification": verification.to_dict() if verification else None,
            "technique_version": tech.version,
            "core_version": TECHNIQUE_CORE_VERSION,
        }

    def _default_verify(self, tech: Technique, input_data: dict, result: dict, ctx: ExecutionContext) -> VerificationResult:
        checks = []
        ok = True
        artifacts = {}
        out_dir = result.get("output_dir")
        if out_dir:
            out_path = Path(out_dir)
            for p in out_path.rglob("*"):
                if p.is_file():
                    rel = str(p.relative_to(out_path))
                    artifacts[rel] = sha256_file(p)

        for crit in tech.quality:
            cid = crit.id
            passed = False
            detail = ""
            try:
                if crit.check == "exists":
                    rel = crit.params.get("path")
                    if out_dir and rel:
                        p = Path(out_dir) / rel
                        passed = p.is_file()
                        detail = f"exists={passed} size={p.stat().st_size if passed else 0}"
                    else:
                        detail = "missing path param or output_dir"
                elif crit.check == "sha256":
                    rel = crit.params.get("path")
                    expected = crit.params.get("sha256")
                    if out_dir and rel and expected:
                        p = Path(out_dir) / rel
                        actual = sha256_file(p) if p.is_file() else None
                        passed = actual == expected
                        detail = f"expected={expected[:12]}… actual={(actual or 'missing')[:12]}…"
                    else:
                        detail = "sha256 check needs path+expected"
                elif crit.check == "content_contains":
                    rel = crit.params.get("path")
                    needle = crit.params.get("text", "")
                    encoding = crit.params.get("encoding", "utf-8")
                    if out_dir and rel:
                        p = Path(out_dir) / rel
                        text = p.read_text(encoding=encoding) if p.is_file() else ""
                        passed = needle in text
                        detail = f"needle found={passed}"
                    else:
                        detail = "missing path"
                elif crit.check == "reparse":
                    # technique-specific reparse hook may be in result
                    reparse_fn = result.get("_reparse")
                    if callable(reparse_fn):
                        passed = bool(reparse_fn())
                        detail = "reparse callable"
                    else:
                        # generic: timeline/json exists and loads
                        if out_dir and (Path(out_dir) / "timeline.json").is_file():
                            data = json.loads((Path(out_dir) / "timeline.json").read_text(encoding="utf-8"))
                            passed = isinstance(data, dict) and "schema" in data
                            detail = f"timeline schema={data.get('schema')}"
                        else:
                            detail = "no reparse target"
                            passed = False
                elif crit.check == "ffprobe":
                    rel = crit.params.get("path", "preview.mkv")
                    if out_dir and shutil.which("ffprobe"):
                        p = Path(out_dir) / rel
                        if p.is_file():
                            proc = subprocess.run(
                                ["ffprobe", "-v", "error", "-show_streams", "-of", "json", str(p)],
                                capture_output=True, text=True, timeout=30,
                            )
                            passed = proc.returncode == 0
                            detail = f"ffprobe rc={proc.returncode}"
                        else:
                            detail = "file missing"
                    else:
                        detail = "ffprobe unavailable or no out_dir"
                        passed = False
                elif crit.check == "numeric_range":
                    key = crit.params.get("key")
                    lo = crit.params.get("min")
                    hi = crit.params.get("max")
                    val = result.get(key)
                    if val is None and "project" in result:
                        val = result["project"].get(key)
                    if isinstance(val, (int, float)) and lo is not None and hi is not None:
                        passed = lo <= val <= hi
                        detail = f"{val} in [{lo},{hi}]"
                    else:
                        detail = f"value={val}"
                else:
                    detail = f"unknown check type {crit.check}"
                    passed = False
            except Exception as e:
                passed = False
                detail = f"exception: {e}"
            checks.append({"id": cid, "description": crit.description, "passed": passed, "detail": detail})
            if not passed:
                ok = False

        msg = "all checks passed" if ok else "one or more checks failed"
        return VerificationResult(ok=ok, checks=checks, message=msg, artifacts=artifacts)


def safe_cli_execute(
    exe: str,
    args: Sequence[str],
    *,
    timeout: float,
    cwd: Optional[Path] = None,
    env: Optional[dict] = None,
    allowed_bins: Optional[Sequence[str]] = None,
) -> subprocess.CompletedProcess:
    """Minimal sandbox: no shell, fixed binary list, timeout, no network env forced."""
    bin_path = shutil.which(exe)
    if not bin_path:
        raise RuntimeError(f"Executable not found: {exe}")
    if allowed_bins is not None:
        names = {Path(b).name for b in allowed_bins}
        if Path(bin_path).name not in names and exe not in names:
            raise RuntimeError(f"Binary not in allowlist: {exe}")
    clean_env = os.environ.copy()
    # Reduce accidental network side-effects for media tools
    clean_env.pop("http_proxy", None)
    clean_env.pop("https_proxy", None)
    clean_env.pop("HTTP_PROXY", None)
    clean_env.pop("HTTPS_PROXY", None)
    if env:
        clean_env.update(env)
    return subprocess.run(
        [bin_path, *args],
        stdin=subprocess.DEVNULL,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        timeout=timeout,
        cwd=str(cwd) if cwd else None,
        env=clean_env,
        check=False,
    )


def create_default_registry(store_root: Optional[Path] = None) -> TechniqueRegistry:
    """Factory used by tests and integration candidates."""
    reg = TechniqueRegistry(store_root=store_root)
    # Adapters and techniques are registered by technique modules.
    return reg
