import unittest,tempfile,pathlib,hashlib
from fractions import Fraction
import numpy as np,av
import sys
sys.path.insert(0,str(pathlib.Path(__file__).resolve().parent))
from exact_media import inspect,trim
def fixture(path,frames):
    rate=32000;total=round(frames*rate/24)
    with av.open(str(path),'w') as out:
        v=out.add_stream('libx264',rate=24);v.width=64;v.height=48;v.pix_fmt='yuv420p'
        a=out.add_stream('aac',rate=rate);a.layout='stereo'
        for i in range(frames):
            pix=np.full((48,64,3),70+i%10,dtype=np.uint8)
            vf=av.VideoFrame.from_ndarray(pix,format='rgb24');vf.pts=i;vf.time_base=Fraction(1,24)
            out.mux(v.encode(vf))
        out.mux(v.encode(None))
        for i in range(0,total,1024):
            n=min(1024,total-i);w=np.sin(np.arange(i,i+n)*2*np.pi*110/rate).astype(np.float32)*.03
            af=av.AudioFrame.from_ndarray(np.stack([w,w]),format='fltp',layout='stereo');af.sample_rate=rate;af.pts=i;af.time_base=Fraction(1,rate)
            out.mux(a.encode(af))
        out.mux(a.encode(None))
class ExactMedia(unittest.TestCase):
    def test_16_preserves_original(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);p=root/'raw.mp4';q=root/'exact.mp4'
            fixture(p,396);before=hashlib.sha256(p.read_bytes()).hexdigest()
            result=trim(p,q,396,384)
            self.assertEqual(result['after']['videoFrames'],384);self.assertEqual(result['after']['audioSamples'],512000)
            self.assertEqual(result['trimmedFrames'],12);self.assertTrue(result['requiresIndependentSpeechProof'])
            self.assertEqual(hashlib.sha256(p.read_bytes()).hexdigest(),before)
            with self.assertRaises(ValueError):trim(p,q,396,384)
    def test_wrong_grid_and_short_media(self):
        with tempfile.TemporaryDirectory() as d:
            root=pathlib.Path(d);p=root/'raw.mp4';q=root/'exact.mp4'
            fixture(p,379)
            with self.assertRaises(ValueError):trim(p,q,379,384)
            with self.assertRaises(ValueError):inspect(p,384)
            self.assertFalse(q.exists())
if __name__=='__main__':unittest.main()
