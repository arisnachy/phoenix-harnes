import importlib.util,json,hashlib,tempfile,unittest
from pathlib import Path
spec=importlib.util.spec_from_file_location("worker",Path(__file__).with_name("phoenix-local-expert-pulse-digital.py"))
w=importlib.util.module_from_spec(spec);spec.loader.exec_module(w)
class PulseDigitalTests(unittest.TestCase):
    def make_source(self,job,seconds=5):
        # Deterministic numerical fixture only; not a patient or diagnostic test.
        import math
        d={"sampleRateHz":500,"unit":"mV","seconds":seconds,"leads":[{"name":l,"samples":[math.sin(i/20+j) for i in range(seconds*500)]} for j,l in enumerate(w.LEADS)]}
        w.write_json(job/"digital.json",d)
        return d
    def test_every_window_is_rendered_and_reported(self):
        with tempfile.TemporaryDirectory() as tmp:
            job=Path(tmp);self.make_source(job,10)
            d,h=w.source(job);w.chart(job,d,h)
            charts=json.loads((job/"charts.json").read_text());self.assertEqual(len(charts["windows"]),2)
            text="Synthetic format test only."
            labels=[{"inputSha256":x["sha256"],"outputSha256":hashlib.sha256(text.encode()).hexdigest(),"qualitativeText":text} for x in charts["windows"]]
            w.write_json(job/"pulse-results.json",{"sourceSha256":h,"backend":"PULSE-7B","revision":w.REVISION,"windows":labels})
            w.report(job,d,h)
            r=json.loads((job/"pulse-digital-receipt.json").read_text())
            self.assertEqual(r["pages"],4);self.assertEqual(r["windows"],2)
            self.assertIsNone(r["measurements"]);self.assertIsNone(r["anatomicalLocalization"])
    def test_invalid_sample_and_missing_lead_fail(self):
        with tempfile.TemporaryDirectory() as tmp:
            job=Path(tmp);d=self.make_source(job)
            d["leads"].pop();(job/"digital.json").write_text(json.dumps(d))
            with self.assertRaises(ValueError):w.source(job)
    def test_rejected_tampered_inference(self):
        with tempfile.TemporaryDirectory() as tmp:
            job=Path(tmp);self.make_source(job)
            d,h=w.source(job);w.chart(job,d,h)
            w.write_json(job/"pulse-results.json",{"sourceSha256":h,"backend":"PULSE-7B","revision":w.REVISION,"windows":[{"inputSha256":"a"*64,"outputSha256":"b"*64,"qualitativeText":"fake"}]})
            with self.assertRaises(ValueError):w.report(job,d,h)
if __name__=="__main__":unittest.main()