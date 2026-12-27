import importlib.util
from pathlib import Path
import unittest

spec=importlib.util.spec_from_file_location("worker",Path(__file__).with_name("phoenix-local-expert-ecg.py"))
worker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class ECGWorkerTests(unittest.TestCase):
    def test_exact_shape_and_labels(self):
        def sample(): return {"sampleRateHz":500,"unit":"mV","leads":[{"name":n,"samples":[0.1,0.2]*1250} for n in worker.LEADS]}
        self.assertEqual(worker.validate_source(sample()),2500)
        bad=sample();bad["leads"][0]["name"]="V6"
        with self.assertRaises(ValueError): worker.validate_source(bad)
        bad=sample();bad["leads"][0]["samples"][4]=float("nan")
        with self.assertRaises(ValueError): worker.validate_source(bad)
        bad=sample();bad["sampleRateHz"]=250
        with self.assertRaises(ValueError): worker.validate_source(bad)

if __name__=="__main__":unittest.main()
