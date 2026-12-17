import hashlib
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import phase1_probe as p

class ProbeTest(unittest.TestCase):
    def test_root_discovery_and_hash(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); core=root/'releases'/'new-id'/'core'
            f=core/p.FOCUS[0]; f.parent.mkdir(parents=True); f.write_bytes(b'test')
            items=p.inspect_root(root)
            self.assertEqual(len(items),1)
            self.assertEqual(items[0]['files'][p.FOCUS[0]],hashlib.sha256(b'test').hexdigest())
            self.assertIsNone(items[0]['files'][p.FOCUS[1]])
    def test_endpoint_rejection(self):
        for url in ('https://127.0.0.1','http://example.com','http://192.168.1.1','http://localhost/path','http://user:pass@localhost'):
            with self.subTest(url=url):
                with self.assertRaises(ValueError):p.endpoint(url)
        self.assertEqual(p.endpoint('http://[::1]:1234/'),'http://[::1]:1234')
    def test_zip_mismatch(self):
        with tempfile.TemporaryDirectory() as tmp, patch.object(p,'query_ollama',return_value={}):
            z=Path(tmp)/'candidate.zip';z.write_bytes(b'unrelated')
            r=p.inventory(tmp,z)
            self.assertFalse(r['focus_zips'][0]['matches_checkpoint'])
            self.assertEqual(r['installations'],[])
    def test_no_redirect(self):
        self.assertIsNone(p.NoRedirect().redirect_request(None,None,None,None,None,None))

if __name__=='__main__':unittest.main()
