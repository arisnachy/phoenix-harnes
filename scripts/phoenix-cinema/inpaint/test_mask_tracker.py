import unittest
import numpy as np
from mask_tracker import propose
class TrackerTest(unittest.TestCase):
    def test_tracking_and_protected_occlusion(self):
        rng=np.random.default_rng(42)
        pattern=rng.integers(20,250,(12,8,3),dtype=np.uint8)
        a=np.zeros((10,72,96,3),np.uint8)
        protect=[[] for _ in a]
        for i in range(len(a)):
            a[i,25:37,20+i:28+i]=pattern
            a[i,48:60,60:68]=pattern
        protect[5]=[[24,24,30,35]]
        res=propose(a,[20,25,28,37],protect,search_radius=6)
        self.assertFalse(res['approved'])
        self.assertEqual([r['bbox'] for r in res['rows']],[[20+i,25,28+i,37] for i in range(10)])
        self.assertIn('protected object overlap',res['rows'][5]['warnings'])
        self.assertFalse(res['rows'][4]['warnings'])
        self.assertIn('independent semantic protection not provided',propose(a,[20,25,28,37],None,search_radius=6)['rows'][0]['warnings'])
    def test_occlusion_not_silently_approved(self):
        rng=np.random.default_rng(2)
        a=np.zeros((3,72,96,3),np.uint8);a[0,24:36,20:28]=rng.integers(20,250,(12,8,3),dtype=np.uint8)
        p=propose(a,[20,24,28,36],[[],[],[]],search_radius=6)
        self.assertIn('template drift or occlusion',p['rows'][1]['warnings'])
        self.assertFalse(p['approved'])
if __name__=='__main__':unittest.main()
