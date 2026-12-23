import unittest,sys
from pathlib import Path
import torch
sys.path.insert(0,str(Path(__file__).parent/'PHOENIX-H3-LocalInpaint'))
from mask_core import temporal_shape,pooled_matte

class PoolMaskTest(unittest.TestCase):
    def test_transient_not_lost(self):
        x=torch.zeros(22,64,96,3)
        x[9,17,33,:]=1
        pooled=pooled_matte(x,(1,24,7,4,6))
        self.assertEqual(tuple(pooled.shape),(1,1,7,4,6))
        self.assertGreater(float(pooled.sum()),0.)
        self.assertGreater(float(pooled[0,0,:,1,2].sum()),0.)
        self.assertEqual(float(pooled[0,0,:,2,2].sum()),0.)
    def test_invalid(self):
        with self.assertRaises(ValueError): temporal_shape(21)
        with self.assertRaises(ValueError): pooled_matte(torch.zeros(22,64,96,3),(1,24,7,4,6))
        with self.assertRaises(ValueError): pooled_matte(torch.ones(22,64,96,3),(1,24,7,4,6))
if __name__=='__main__':unittest.main()
