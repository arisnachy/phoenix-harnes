import unittest
import numpy as np
from audio_continuity import assess
RATE=32000
HASH="a"*64
def plan(intent="same-environment",voice=()):
    return {"version":1,"status":"trusted-host-continuity-analysis","fps":24,"frames":192,"sampleRate":RATE,"source":{"sha256":HASH},
        "speech":{"sourceSha256":HASH,"status":"corroborated-full-track","checkedSamples":[0,8*RATE],
            "recognizers":[{"engine":n,"sourceSha256":HASH,"fullTrack":True,"receiptSha256":str(i+1)*64} for i,n in enumerate(("A","B"))],
            "asrSpeechSamples":list(voice),"vad":{"sourceSha256":HASH,"receiptSha256":"3"*64,"checkedSamples":[0,8*RATE],"voiceSamples":list(voice)}},
        "seams":[{"physicalFrame":96,"acousticIntent":intent,"beforeEnvironmentId":"rain","afterEnvironmentId":"rain"}]}
def synthetic(dull=True):
    rng=np.random.default_rng(1);n=4*RATE
    first=rng.normal(0,.006,(n,2))
    if not dull:return np.concatenate((first,rng.normal(0,.006,(n,2))))
    noise=rng.normal(0,1,(n,2))
    freq=np.fft.rfftfreq(n,1/RATE)
    f=np.fft.irfft(np.fft.rfft(noise,axis=0)*np.exp(-(freq[:,None]/600)**4),n=n,axis=0)
    f*=np.std(first)/np.std(f)
    return np.concatenate((first,f))
class TestContinuity(unittest.TestCase):
    def test_same_environment_dulling(self):
        r=assess(synthetic(),plan())
        s=r["seams"][0]
        self.assertEqual(s["status"],"review-corroborated-acoustic-shift")
        self.assertTrue(s["candidatePlanningEligible"])
        self.assertFalse(r["approved"]);self.assertFalse(r["audioModified"])
    def test_unknown_or_motivated(self):
        for intent,status in (("unknown","review-acoustic-perspective-unknown"),("intentional-transition","intentional-transition-observed")):
            s=assess(synthetic(),plan(intent))["seams"][0]
            self.assertEqual(s["status"],status);self.assertFalse(s["candidatePlanningEligible"])
    def test_no_artificial_warning_on_matched_noise(self):
        s=assess(synthetic(False),plan())["seams"][0]
        self.assertEqual(s["status"],"no-large-immediate-acoustic-shift")
    def test_protected_spoken_seam(self):
        s=assess(synthetic(),plan(voice=[[round(3.8*RATE),round(4.3*RATE)]]))["seams"][0]
        self.assertEqual(s["status"],"review-persistent-acoustic-shift-seam-obscured")
        self.assertFalse(s["candidatePlanningEligible"])
        s=assess(synthetic(),plan(voice=[[0,8*RATE]]))["seams"][0]
        self.assertEqual(s["status"],"uncertain-insufficient-speech-free-evidence")
    def test_missing_or_stale_speech_rejected(self):
        for mode in ("missing","duplicate","stale"):
            p=plan()
            if mode=="missing":p["speech"].pop("vad")
            if mode=="duplicate":p["speech"]["recognizers"][1]["engine"]="A"
            if mode=="stale":p["speech"]["sourceSha256"]="b"*64
            with self.assertRaises(ValueError):assess(synthetic(),p)
    def test_nonstationary_gap_not_eligible(self):
        x=synthetic();x[4*RATE:]=0
        s=assess(x,plan())["seams"][0]
        self.assertFalse(s["candidatePlanningEligible"])
    def test_invalid_intent_or_clock(self):
        p=plan();p["seams"][0]["afterEnvironmentId"]="different"
        with self.assertRaises(ValueError):assess(synthetic(),p)
        p=plan();p["seams"][0]["physicalFrame"]=192
        with self.assertRaises(ValueError):assess(synthetic(),p)
    def test_preserve_input(self):
        x=synthetic();before=x.copy();assess(x,plan());np.testing.assert_array_equal(x,before)
if __name__=="__main__":unittest.main()
