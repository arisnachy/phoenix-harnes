import tempfile, unittest
from pathlib import Path
import numpy as np
import tracked_composite as c

class RepairProof(unittest.TestCase):
    def test_tracked_matte_exact_native_pixels_and_aac(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as td:
            r=Path(td)
            c.run(['-f','lavfi','-i','testsrc2=size=96x64:rate=24:duration=2','-f','lavfi','-i','sine=frequency=333:sample_rate=32000:duration=2','-c:v','libx264','-threads','2','-c:a','aac','-t','2',str(r/'original.mp4')])
            c.run(['-f','lavfi','-i','color=red:size=96x64:rate=24:duration=0.5','-c:v','libx264','-threads','2',str(r/'edited.mp4')])
            m=np.zeros((12,64,96),np.uint8); bounds=[]
            for i in range(12):
                x=12+i; y=18
                m[i,y:y+8,x:x+8]=255
                m[i,y:y+1,x:x+8]=128
                bounds.append([x,y,x+8,y+8])
            (r/'matte.raw').write_bytes(m.tobytes())
            entry=lambda n:{'path':n,'sha256':c.digest(r/n)}
            p={'version':1,'fps':24,'trackingStatus':'approved-tracked-matte','width':96,'height':64,'sourceFrames':48,'startFrame':18,'endFrame':30,'original':entry('original.mp4'),'edited':entry('edited.mp4'),'mask':entry('matte.raw'),'frameBounds':bounds,'output':'candidate.mp4'}
            e=c.repair(r,p)
            self.assertTrue(e['audioPacketsAndTimingExact'])
            self.assertTrue(e['decodedAudioExact'])
            self.assertTrue(e['decodedOutsideMaskExact'])
            self.assertFalse(e['approved'])
            self.assertEqual(c.digest(r/'original.mp4'),p['original']['sha256'])
            self.assertEqual(e['perFrameMattePixels'],[64]*12)
            with self.assertRaisesRegex(ValueError,'reserved'): c.repair(r,p)
            p['output']='bad.mp4';p['frameBounds'][0]=[0,0,4,4]
            with self.assertRaisesRegex(ValueError,'exceeds'):c.repair(r,p)
            self.assertFalse((r/'bad.mp4').exists())

if __name__=='__main__':unittest.main()
