import importlib.util
import math
from pathlib import Path
import tempfile
import unittest
import numpy as np
from safetensors.numpy import save_file, load_file
import json
import struct
from safetensors import deserialize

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
        values=[-100.,-1.5,.25,2.,16.,32.,.125]
        header=json.dumps({'w':{'dtype':'BF16','shape':[7],'data_offsets':[0,14]}}).encode()
        header+=b' '*(-len(header)%8)
        for path,data in ((self.a,values),(self.b,list(reversed(values)))):
            path.write_bytes(struct.pack('<Q',len(header))+header+b''.join(struct.pack('<f',v)[2:] for v in data))
        # Independently precomputed BF16 round-to-nearest-even values.
        expected=[-62.5,11.0625,6.15625,2.,10.125,19.5,-37.5]
        for backend in ('numpy','scalar'):
            dst=self.root/(backend+'.safetensors');m.merge(self.a,self.b,dst,.375,3,backend)
            raw=bytes(dict(deserialize(dst.read_bytes()))['w']['data'])
            actual=[struct.unpack('<f',b'\0\0'+raw[i:i+2])[0] for i in range(0,len(raw),2)]
            self.assertEqual(actual,expected)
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
