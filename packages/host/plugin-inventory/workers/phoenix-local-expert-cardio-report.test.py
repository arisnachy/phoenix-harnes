import hashlib
import importlib.util
from pathlib import Path
import tempfile
import unittest

spec=importlib.util.spec_from_file_location("worker",Path(__file__).with_name("phoenix-local-expert-ecg.py"))
worker=importlib.util.module_from_spec(spec)
spec.loader.exec_module(worker)

class CardioReportTest(unittest.TestCase):
    def setUp(self):
        import math
        self.data={"sampleRateHz":500,"unit":"mV","leads":[{"name":lead,"samples":[math.sin(i/50+j) for i in range(5000)]} for j,lead in enumerate(worker.LEADS)]}
        self.scores=[[0.1]*17,[0.2]*17]

    def test_pdf_contains_every_window_and_binds_evidence(self):
        with tempfile.TemporaryDirectory() as t:
            path=Path(t)/"report.pdf"
            result=worker.render_cardio_report(self.data,self.scores,"a"*64,path)
            self.assertEqual(result["pages"],3)
            self.assertEqual(result["inputSha256"],"a"*64)
            self.assertEqual(result["reportSha256"],hashlib.sha256(path.read_bytes()).hexdigest())
            self.assertEqual(result["medicalUse"],"research-support-only")
            self.assertTrue(path.read_bytes().startswith(b"%PDF-"))
            self.assertEqual(result["leadCount"],12)
            self.assertEqual(result["durationSeconds"],10)

    def test_does_not_generate_for_mismatched_windows(self):
        with tempfile.TemporaryDirectory() as t:
            path=Path(t)/"report.pdf"
            with self.assertRaises(ValueError): worker.render_cardio_report(self.data,self.scores[:1],"a"*64,path)
            self.assertFalse(path.exists())

if __name__=="__main__": unittest.main()
