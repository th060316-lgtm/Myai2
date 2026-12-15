import hashlib, json, pathlib, subprocess, sys, tempfile, unittest
class Preflight(unittest.TestCase):
    def test_cli_tabular_serializes_verified_result_and_hashes(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=pathlib.Path(tmp); payload=root/'request.json'; response=root/'response.json'; out=root/'report'
            payload.write_text(json.dumps({'technique_id':'document.tabular.report.v1','work_dir':str(root),'allowed_roots':[str(root)],'input':{'rows':[{'k':'A','v':2},{'k':'B','v':3}],'columns':['k','v'],'output':str(out),'make_pdf':False}}),encoding='utf-8')
            run=subprocess.run([sys.executable,str(pathlib.Path(__file__).with_name('run_technique_cli.py')),'--input',str(payload),'--output',str(response)],capture_output=True,text=True,timeout=30)
            self.assertEqual(run.returncode,0,run.stderr)
            data=json.loads(response.read_text(encoding='utf-8'));self.assertTrue(data['verification']['ok']);self.assertNotIn('_reparse',data['result'])
            manifest=json.loads((out/'package.json').read_text(encoding='utf-8'));self.assertNotIn('package.json',manifest['files'])
            for name,sha in manifest['files'].items():self.assertEqual(hashlib.sha256((out/name).read_bytes()).hexdigest(),sha)
if __name__=='__main__':unittest.main()
