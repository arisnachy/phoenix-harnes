
import unittest, tempfile
from pathlib import Path
import numpy as np
import av
from scene_probe import probe,digest,read_metrics
class SceneProbeTests(unittest.TestCase):
    def test_metrics(self):
        a=np.zeros((54,96,3),dtype=np.uint8)
        self.assertEqual(read_metrics(a,a)["pixelDifference"],0)
        b=np.full_like(a,240)
        self.assertGreater(read_metrics(a,b)["histogramDifference"],.99)
    def test_real_synthetic_cut_and_binding(self):
        with tempfile.TemporaryDirectory() as d:
            p=Path(d).resolve()/'clip.mp4'
            with av.open(str(p),'w') as out:
                s=out.add_stream('libx264',rate=24)
                s.width=96;s.height=54;s.pix_fmt='yuv420p';s.thread_count=1
                for i in range(12):
                    pixels=np.full((54,96,3),20 if i<6 else 230,dtype=np.uint8)
                    for packet in s.encode(av.VideoFrame.from_ndarray(pixels,format='rgb24')):out.mux(packet)
                for packet in s.encode():out.mux(packet)
            sha=digest(p)
            r=probe(p.parent,p,sha,12,[6])
            self.assertEqual([c['frame'] for c in r['cuts']],[6])
            self.assertEqual(r['certification'],'candidate-only')
            self.assertEqual(r['boundaryMetrics'][0]['frame'],6)
            with self.assertRaises(ValueError):probe(p.parent,p,'a'*64,12,[6])
            with self.assertRaises(ValueError):probe(p.parent,p,sha,11,[6])
            with self.assertRaises(ValueError):probe(p,p,sha,12,[6])
if __name__=='__main__': unittest.main()
