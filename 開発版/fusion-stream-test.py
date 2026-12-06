import importlib.util
import math
from pathlib import Path
import tempfile
import unittest
import numpy as np
from safetensors.numpy import save_file, load_file
import torch
from safetensors.torch import save_file as torch_save, load_file as torch_load

spec=importlib.util.spec_from_file_location('fusion_stream',Path(__file__).with_name('fusion-stream.py'))
m=importlib.util.module_from_spec(spec);spec.loader.exec_module(m)

class FusionTests(unittest.TestCase):
    def setUp(self):
        self.tmp=tempfile.TemporaryDirectory();self.root=Path(self.tmp.name)
        self.a,self.b,self.out=[self.root/(x+'.safetensors') for x in ('a','b','out')]
    def tearDown(self): self.tmp.cleanup()
    def data(self):
        a={'f32':np.arange(31,dtype=np.float32)-12,'f16':np.arange(29,dtype=np.float16)*.25,'empty':np.zeros(0,dtype=np.float32)}
        b={k:-v+2 for k,v in a.items()};save_file(a,self.a);save_file(b,self.b);return a,b
    def test_numpy_and_scalar(self):
        a,b=self.data();before=[p.read_bytes() for p in (self.a,self.b)]
        for backend in ('numpy','scalar'):
            dst=self.root/(backend+'.safetensors');result=m.merge(self.a,self.b,dst,.25,7,backend)
            loaded=load_file(dst)
            for key in a:np.testing.assert_array_equal(loaded[key],(.75*a[key].astype('f8')+.25*b[key].astype('f8')).astype(a[key].dtype))
            self.assertGreater(result['chunks'],4);self.assertEqual(result['modelQuality'],'NOT_TESTED')
        self.assertEqual([p.read_bytes() for p in (self.a,self.b)],before)
    def test_bfloat16(self):
        a=torch.tensor([-100.,-1.5,.25,2.,16.,32.,.125],dtype=torch.bfloat16);b=a.flip(0)
        torch_save({'w':a},self.a);torch_save({'w':b},self.b)
        for backend in ('numpy','scalar'):
            dst=self.root/(backend+'.safetensors');m.merge(self.a,self.b,dst,.375,3,backend)
            self.assertTrue(torch.equal(torch_load(dst)['w'],(.625*a.float()+.375*b.float()).bfloat16()))
    def test_shape_mismatch(self):
        self.data();save_file({'f32':np.zeros(2,dtype='f4')},self.b)
        with self.assertRaises(ValueError):m.merge(self.a,self.b,self.out)
        self.assertFalse(self.out.exists())
    def test_existing_output(self):
        self.data();self.out.write_bytes(b'preserve')
        with self.assertRaises(ValueError):m.merge(self.a,self.b,self.out)
        self.assertEqual(self.out.read_bytes(),b'preserve')
    def test_corrupt_payload(self):
        self.data();self.b.write_bytes(self.b.read_bytes()[:-1])
        with self.assertRaises(ValueError):m.merge(self.a,self.b,self.out)
        self.assertFalse(self.out.exists())
    def test_nonfinite(self):
        save_file({'w':np.array([float('nan')],dtype='f4')},self.a);save_file({'w':np.zeros(1,dtype='f4')},self.b)
        with self.assertRaises(ValueError):m.merge(self.a,self.b,self.out)
        self.assertFalse(self.out.exists());self.assertEqual(list(self.root.glob('.myai2-merge-*')),[])
    def test_same_source_and_bad_ratio(self):
        self.data()
        with self.assertRaises(ValueError):m.merge(self.a,self.a,self.out)
        with self.assertRaises(ValueError):m.merge(self.a,self.b,self.out,1.5)
        self.assertFalse(self.out.exists())

if __name__=='__main__':unittest.main(verbosity=2)
