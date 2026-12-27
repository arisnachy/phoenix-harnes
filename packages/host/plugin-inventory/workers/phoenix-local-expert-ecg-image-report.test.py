import hashlib
import importlib.util
import tempfile
import unittest
from pathlib import Path
from PIL import Image, ImageDraw

script=Path(__file__).with_name("phoenix-local-expert-ecg-image-report.py")
spec=importlib.util.spec_from_file_location("image_report",script)
mod=importlib.util.module_from_spec(spec)
spec.loader.exec_module(mod)

class ImageReportTest(unittest.TestCase):
    def run_fixture(self, dims, receipt, expected_status, blank=False):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp); image=root/"fixture.png"; out=root/"out.pdf"
            raster=Image.new("RGB",dims,"white")
            if not blank:ImageDraw.Draw(raster).line((10,10,dims[0]-10,dims[1]-10),fill="black",width=3)
            raster.save(image)
            digest=hashlib.sha256(image.read_bytes()).hexdigest()
            if receipt is not None: receipt={**receipt,"inputSha256":digest,"outputSha256":hashlib.sha256(receipt["qualitativeText"].encode()).hexdigest()}
            result=mod.render_ecg_image_report(image,out,digest,receipt)
            self.assertTrue(out.read_bytes().startswith(b"%PDF"))
            self.assertEqual(result["sourceSha256"],digest)
            self.assertEqual(result["reportSha256"],hashlib.sha256(out.read_bytes()).hexdigest())
            self.assertEqual(result["resolution"],list(dims))
            self.assertEqual(result["status"],expected_status)
            self.assertIsNone(result["measurements"])
            self.assertIsNone(result["anatomicalLocalization"])
            self.assertEqual(result["medicalUse"],"research-support-only")
            return result
    def test_low_resolution_abstains_even_if_model_returned_a_claim(self):
        receipt={"backend":"PULSE-7B","revision":"3b497b425ade2717f76ba0b14202823b83668011","status":"succeeded","qualitativeText":"Un hallazgo no verificado con 72 lpm"}
        r=self.run_fixture((576,300),receipt,"insufficient-image-resolution")
        self.assertFalse(r["modelObservationsIncluded"])
    def test_missing_model_is_not_medical_analysis(self):
        r=self.run_fixture((1600,900),None,"specialist-not-executed")
        self.assertFalse(r["modelObservationsIncluded"])
    def test_readable_image_separates_unverified_model_observations(self):
        receipt={"backend":"PULSE-7B","revision":"3b497b425ade2717f76ba0b14202823b83668011","status":"succeeded","qualitativeText":"Trazado de investigación, hallazgos no confirmados."}
        r=self.run_fixture((1600,900),receipt,"research-only")
        self.assertTrue(r["modelObservationsIncluded"])
        self.assertEqual(r["pages"],2)
    def test_blank_high_resolution_abstains(self):
        receipt={"backend":"PULSE-7B","revision":mod.REVISION,"status":"succeeded","qualitativeText":"Unverified finding."}
        r=self.run_fixture((1600,900),receipt,"insufficient-image-content",blank=True)
        self.assertFalse(r["modelObservationsIncluded"])
    def test_unverified_model_output_is_rejected(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp);f=p/"x.png";Image.new("RGB",(1600,900)).save(f)
            digest=hashlib.sha256(f.read_bytes()).hexdigest()
            receipt={"backend":"PULSE-7B","revision":"3b497b425ade2717f76ba0b14202823b83668011","status":"succeeded","inputSha256":digest,"outputSha256":"0"*64,"qualitativeText":"unverified"}
            with self.assertRaises(ValueError):
                mod.render_ecg_image_report(f,p/"out.pdf",digest,receipt)
    def test_only_exact_bound_source_is_accepted(self):
        with tempfile.TemporaryDirectory() as tmp:
            p=Path(tmp);f=p/"x.png";Image.new("RGB",(600,320)).save(f)
            with self.assertRaises(ValueError):
                mod.render_ecg_image_report(f,p/"out.pdf","0"*64,None)
            self.assertFalse((p/"out.pdf").exists())
if __name__=="__main__":unittest.main()
