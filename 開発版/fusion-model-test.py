"""Independent real Safetensors I/O tests; fixtures are synthetic, not real LLMs."""
import importlib.util
import json
from pathlib import Path
import tempfile
import unittest
from unittest.mock import patch
import numpy as np
from safetensors.numpy import save_file, load_file
from safetensors import deserialize

spec=importlib.util.spec_from_file_location('fusion_model',Path(__file__).with_name('fusion-model.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)


class WholeModelTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory(); self.root=Path(self.tmp.name)
        self.a,self.b,self.out=[self.root/k for k in ('a','b','merged')]
        self.expected={}
        for root,delta,groups in ((self.a,0,[['w1','w2'],['w3','empty']]),(self.b,8,[['w3'],['empty','w2','w1']])):
            root.mkdir()
            (root/'config.json').write_text(json.dumps(dict(model_type='fixture',architectures=['FixtureForCausalLM'],hidden_size=3)))
            (root/'tokenizer.json').write_text('{"fixture": true}')
            (root/'tokenizer_config.json').write_text('{"chat_template": "fixture"}')
            (root/'LICENSE').write_text('Synthetic fixture license; no model rights implied.')
            weight_map={}
            for i,keys in enumerate(groups):
                data={k:np.arange(0 if k=='empty' else {'w1':15,'w2':21,'w3':7}[k],dtype='f2' if k=='w2' else 'f4')+delta for k in keys}
                name=f'weights-{i}.safetensors'
                save_file(data,root/name)
                weight_map.update({k:name for k in keys})
                if delta==0: self.expected.update(data)
            (root/'model.safetensors.index.json').write_text(json.dumps(dict(weight_map=weight_map)))
        self.ack=[m.inspect_model(self.a)['licenses'],m.inspect_model(self.b)['licenses']]
    def tearDown(self): self.tmp.cleanup()
    def merge(self,**kw):
        return m.merge_models(self.a,self.b,self.out,license_acknowledgements=self.ack,chunk_values=3,max_shard_bytes=50,**kw)
    def test_repartitioned_models_independent_loader_and_source_integrity(self):
        before=[m.inspect_model(p)['files'] for p in (self.a,self.b)]
        result=self.merge(ratio=.25,backend='numpy')
        self.assertEqual(result['tensorCount'],4); self.assertEqual(result['shardCount'],3)
        self.assertEqual(result['modelQuality'],'NOT_TESTED')
        index=json.loads((self.out/'model.safetensors.index.json').read_text())
        loaded={}
        for name in set(index['weight_map'].values()):
            loaded.update(load_file(self.out/name))
        self.assertEqual(set(loaded),set(self.expected))
        for k,v in self.expected.items(): np.testing.assert_array_equal(loaded[k],v+2)
        self.assertEqual(before,[m.inspect_model(p)['files'] for p in (self.a,self.b)])
        self.assertEqual(m.inspect_model(self.out)['tokenizers'],m.inspect_model(self.a)['tokenizers'])
        self.assertEqual(m.verify_candidate(self.out)['status'],'CANDIDATE_INTEGRITY_VERIFIED')
        (self.out/'config.json').write_text('{}')
        with self.assertRaises(ValueError):m.verify_candidate(self.out)
    def test_manifest_cannot_omit_required_integrity_or_lie_about_inventory(self):
        self.merge()
        manifest_path=self.out/'myai2-fusion-manifest.json'
        original=json.loads(manifest_path.read_text())
        for field,changed in [('outputFiles',{k:v for k,v in original['outputFiles'].items() if k!='config.json'}),
                              ('outputShards',{}),('shardCount',99),('tensorBytes',1),('tensorCount',99)]:
            manifest={**original,field:changed};manifest_path.write_text(json.dumps(manifest))
            with self.assertRaises(ValueError):m.verify_candidate(self.out)
        manifest_path.write_text(json.dumps(original))
        self.assertEqual(m.verify_candidate(self.out)['status'],'CANDIDATE_INTEGRITY_VERIFIED')

    def test_repeated_fusion_retains_all_source_notices_and_verifies(self):
        self.merge()
        second=self.root/'second';final=self.root/'final'
        m.merge_models(self.a,self.b,second,ratio=.25,license_acknowledgements=self.ack)
        ack=[m.inspect_model(p)['licenses'] for p in (self.out,second)]
        manifest=m.merge_models(self.out,second,final,license_acknowledgements=ack)
        self.assertEqual(len(m.inspect_model(final)['licenses']),4)
        self.assertEqual(m.verify_candidate(final)['status'],'CANDIDATE_INTEGRITY_VERIFIED')
        self.assertEqual(manifest['modelQuality'],'NOT_TESTED')

    def test_scalar_backend(self):
        self.merge(ratio=.125,backend='scalar')
        index=json.loads((self.out/'model.safetensors.index.json').read_text())
        for k,name in index['weight_map'].items(): np.testing.assert_array_equal(load_file(self.out/name)[k],self.expected[k]+1)
    def test_incompatible_config_and_transfer_alternatives(self):
        (self.b/'config.json').write_text('{"hidden_size": 99}')
        result=m.compare_models(m.inspect_model(self.a),m.inspect_model(self.b))
        self.assertFalse(result['linearCompatible']); self.assertIn('OFFLINE_TEACHER_STUDENT_DISTILLATION',result['alternatives'])
        with self.assertRaises(ValueError):self.merge()
        self.assertFalse(self.out.exists())
    def test_tokenizer_mismatch(self):
        (self.b/'tokenizer_config.json').write_text('{"chat_template": "different"}')
        with self.assertRaises(ValueError):self.merge()
        self.assertFalse(self.out.exists())
    def test_license_requires_explicit_exact_ack(self):
        with self.assertRaises(ValueError):m.merge_models(self.a,self.b,self.out)
        (self.b/'LICENSE').write_text('Changed conditions')
        with self.assertRaises(ValueError):self.merge()
        self.assertFalse(self.out.exists())
    def test_quantization_not_silently_averaged(self):
        config=json.loads((self.a/'config.json').read_text());config['quantization_config']={'bits':4}
        (self.a/'config.json').write_text(json.dumps(config))
        with self.assertRaises(ValueError):self.merge()
    def test_index_path_traversal_symlink_duplicates(self):
        index=self.a/'model.safetensors.index.json';original=index.read_text()
        index.write_text('{"weight_map":{"w":"../elsewhere.safetensors"}}')
        with self.assertRaises(ValueError):m.inspect_model(self.a)
        index.write_text(original)
        (self.a/'weights-0.safetensors').unlink();(self.a/'weights-0.safetensors').symlink_to(self.b/'weights-0.safetensors')
        with self.assertRaises(ValueError):m.inspect_model(self.a)
    def test_index_disagreement(self):
        p=self.a/'model.safetensors.index.json';index=json.loads(p.read_text());index['weight_map']['w1']='weights-1.safetensors';p.write_text(json.dumps(index))
        with self.assertRaises(ValueError):self.merge()
    def test_output_existing_or_inside_source(self):
        self.out.mkdir()
        with self.assertRaises(FileExistsError):self.merge()
        self.assertTrue(self.out.is_dir());self.assertEqual(list(self.out.iterdir()),[])
        with self.assertRaises(ValueError):m.merge_models(self.a,self.b,self.a/'nested',license_acknowledgements=self.ack)
    def test_corruption_and_failure_cleanup(self):
        p=self.b/'weights-0.safetensors';p.write_bytes(p.read_bytes()[:-1])
        with self.assertRaises(ValueError):self.merge()
        self.assertFalse(self.out.exists());self.assertEqual(list(self.root.glob('.myai2-model-*')),[])
    def test_mid_write_failure_never_publishes(self):
        with patch.object(m.stream,'merge_block',side_effect=RuntimeError('disk/test failure')):
            with self.assertRaises(RuntimeError):self.merge()
        self.assertFalse(self.out.exists());self.assertEqual(list(self.root.glob('.myai2-model-*')),[])
    def test_concurrent_output_preserved(self):
        stage=self.root/'stage';stage.mkdir();(stage/'candidate').write_text('not yet published')
        self.out.mkdir();(self.out/'owner').write_text('preserve')
        with self.assertRaises(OSError):m.publish_directory(stage,self.out)
        self.assertEqual((self.out/'owner').read_text(),'preserve');self.assertTrue(stage.exists())
    def test_duplicate_json_keys_rejected(self):
        (self.a/'config.json').write_text('{"model_type":"a","model_type":"b"}')
        with self.assertRaises(ValueError):self.merge()
    def test_nonfinite_rejected_after_staging(self):
        save_file({'w3':np.array([float('nan')]*7,dtype='f4')},self.b/'weights-0.safetensors')
        with self.assertRaises(ValueError):self.merge()
        self.assertFalse(self.out.exists());self.assertEqual(list(self.root.glob('.myai2-model-*')),[])
    def test_bf16_official_deserializer(self):
        # BF16 values 1,2 and 3,4 encoded independently of merger implementation.
        import struct
        for root,values in ((self.a,[0x3f80,0x4000]),(self.b,[0x4040,0x4080])):
            header=json.dumps({'w':{'dtype':'BF16','shape':[2],'data_offsets':[0,4]}}).encode();header+=b' '*(-len(header)%8)
            (root/'model.safetensors').write_bytes(struct.pack('<Q',len(header))+header+struct.pack('<HH',*values))
            (root/'model.safetensors.index.json').unlink()
        self.merge(backend='scalar')
        raw=(self.out/'model-00001-of-00001.safetensors').read_bytes()
        decoded=dict(deserialize(raw))['w'];self.assertEqual(decoded['dtype'],'BF16')
        self.assertEqual(bytes(decoded['data']),struct.pack('<HH',0x4000,0x4040))

if __name__=='__main__':unittest.main(verbosity=2)
