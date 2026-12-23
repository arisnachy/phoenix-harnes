import unittest
import numpy as np
from sam2_gate import masks_evidence
class GateTest(unittest.TestCase):
    def test_bidirectional_and_protection(self):
        a=np.zeros((3,2,64,96),bool);b=a.copy()
        for v in (a,b):
            v[:,0,12:16,22:26]=True;v[:,1,30:40,50:60]=True
        b[1,0]=False
        a[2,1,12:16,22:26]=True;b[2,1,12:16,22:26]=True
        r,m=masks_evidence(a,b,['target','protected'])
        self.assertFalse(r['approved'])
        self.assertEqual(r['usableFrames'],1)
        self.assertEqual(int(np.count_nonzero(m[0])),16)
        self.assertEqual(int(np.count_nonzero(m[1:])),0)
        self.assertIn('target intersects protected identity',r['frameRows'][2]['warnings'])
if __name__=='__main__':unittest.main()
