"""Read-only Phase 1 inventory. No install, model pull, training or app modification."""
import argparse
import hashlib
import importlib.util
import ipaddress
import json
import os
from pathlib import Path
import platform
import shutil
import subprocess
import sys
import urllib.parse
import urllib.request

FOCUS = ('server/utils/chats/stream.js', 'server/utils/myai2/focus-reasoning.cjs', 'server/utils/myai2/focus-quantity.mjs')
ZIP = 'Myai2_Focus_Windows_Update_20261216.zip'
EXPECTED = '55926da98bdf362bd690999a6299ce95055245b37d2e049fbba248a4496d9fa8'


def digest(path):
    with path.open('rb') as stream:
        return hashlib.file_digest(stream, 'sha256').hexdigest() if hasattr(hashlib, 'file_digest') else hashlib.sha256(stream.read()).hexdigest()


def inspect_root(root):
    cores = [root, root / 'core']
    releases = root / 'releases'
    if releases.is_dir():
        cores.extend(p / 'core' for p in sorted(releases.iterdir()) if p.is_dir())
    return [{'core': str(c), 'files': {n: digest(c / n) if (c / n).is_file() else None for n in FOCUS}} for c in cores if (c / FOCUS[0]).is_file()]


def endpoint(url):
    p = urllib.parse.urlsplit(url)
    if p.scheme != 'http' or p.username or p.password or p.path not in ('', '/') or p.query or p.fragment:
        raise ValueError('Expected a plain local HTTP origin')
    host = p.hostname or ''
    if host != 'localhost' and not ipaddress.ip_address(host).is_loopback:
        raise ValueError('Only loopback endpoints are supported')
    return url.rstrip('/')


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def query_ollama(origin):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}), NoRedirect())
    result = {}
    for path in ('/api/version', '/api/tags', '/api/ps'):
        try:
            with opener.open(origin + path, timeout=3) as response:
                data = json.loads(response.read(2_000_001))
            if path == '/api/version':
                result[path] = {'version': data.get('version')}
            else:
                result[path] = [{k: m[k] for k in ('name','model','size','size_vram','digest','details','context_length') if k in m} for m in data.get('models', [])]
        except (OSError, ValueError, TypeError, KeyError, AttributeError) as e:
            result[path] = {'status': 'UNAVAILABLE', 'reason': type(e).__name__}
    return result


def inventory(root=None, focus_zip=None, origin='http://127.0.0.1:11434'):
    roots = [Path(root)] if root else []
    if os.getenv('LOCALAPPDATA'):
        roots.append(Path(os.environ['LOCALAPPDATA']) / 'Myai2-Dev')
    zip_candidates = [Path(focus_zip)] if focus_zip else [Path.cwd()/ZIP, Path.home()/'Downloads'/ZIP, Path.home()/'Downloads'/'Myai2new'/ZIP]
    zips = []
    for p in dict.fromkeys(zip_candidates):
        if p.is_file():
            h = digest(p)
            zips.append({'path':str(p),'size':p.stat().st_size,'sha256':h,'matches_checkpoint':h==EXPECTED})
    return {'schema':'myai2.phase1.inventory.v1','system':platform.platform(),'python':sys.version.split()[0],
            'tools':{n:shutil.which(n) for n in ('python','py','pwsh','node','ollama','nvidia-smi')},
            'python_modules':{n:importlib.util.find_spec(n) is not None for n in ('torch','transformers','peft','bitsandbytes')},
            'cpu_logical_count':os.cpu_count(), 'disk':dict(zip(('total','used','free'),shutil.disk_usage(Path.cwd()))),
            'installations':[item for r in dict.fromkeys(roots) for item in inspect_root(r)],'focus_zips':zips,
            'ollama':query_ollama(endpoint(origin)), 'notes':['Presence is not a working training/runtime proof.','No application or model modified.','An absent ZIP is not evidence of deletion.']}


if __name__ == '__main__':
    p=argparse.ArgumentParser(description=__doc__)
    p.add_argument('--root');p.add_argument('--focus-zip');p.add_argument('--ollama-url',default='http://127.0.0.1:11434')
    a=p.parse_args();print(json.dumps(inventory(a.root,a.focus_zip,a.ollama_url),ensure_ascii=False,indent=2))
