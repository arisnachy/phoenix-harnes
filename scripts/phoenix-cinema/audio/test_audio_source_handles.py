import unittest
import numpy as np
from audio_source_handles import propose_handle_mix, pcm_sha, frame_sample

RATE=32000
def fixture(mode="j"):
    # Nonintegral 24fps-to-sample mapping: 107 frames each.
    n=frame_sample(214,RATE); cut=frame_sample(107,RATE)
    a=np.full((cut+RATE,2),.03,dtype="<f4")
    b=np.full((n-cut+RATE,2),-.03,dtype="<f4")
    head=RATE//2
    native=np.concatenate((a[head:head+cut],b[head:head+n-cut]))
    sources={"a":a,"b":b}
    evidence=lambda pcm,frame_count:{"pcmSha256":pcm_sha(pcm),"speechFreeAndEventFree":[[0,len(pcm)]],
      "evidenceSha256":"d"*64,"nativeRate":RATE,"nativeChannels":2,"commercialSourceVerified":True,
      "sourceMediaSha256":"e"*64}
    plan={"version":1,"status":"host-authorized-audio-handle-candidate","frames":214,"fps":24,"sampleRate":RATE,
      "nativePcmSha256":pcm_sha(native),"nativeMasterSha256":"f"*64,"sourceEvidence":{
      "a":evidence(a,107),"b":evidence(b,107)},"shots":[{"id":"a","firstFrame":0,"endFrameExclusive":107,"sourceInSample":head},
       {"id":"b","firstFrame":107,"endFrameExclusive":214,"sourceInSample":head}],
      "joins":[{"physicalFrame":107,"mode":mode,"centerOffsetFrames":-2 if mode=="j" else 2 if mode=="l" else 0,
      "halfWidthFrames":2,"intent":"same-environment","beforeEnvironmentId":"rain","afterEnvironmentId":"rain",
      "masterSpeechFreeAndEventFree":[[cut-RATE//3,cut+RATE//3]],"masterEvidenceSha256":"c"*64}]}
    return native,sources,plan
class Handles(unittest.TestCase):
    def test_j_and_l_fixed_picture_clock(self):
        for mode in ("j","l","center"):
            native,sources,plan=fixture(mode); original=native.copy()
            out,r=propose_handle_mix(native,sources,plan)
            j=r["joins"][0];a,b=j["editSamples"]
            self.assertEqual(out.shape,native.shape)
            self.assertEqual(r["nativeSamples"],frame_sample(214,RATE))
            np.testing.assert_array_equal(out[:a],native[:a])
            np.testing.assert_array_equal(out[b:],native[b:])
            np.testing.assert_array_equal(native,original)
            self.assertFalse(r["approved"])
            self.assertTrue(a<=j["audioCenterSample"]<b)
            cut=frame_sample(107,RATE)
            if mode=="j": self.assertLess(j["audioCenterSample"],cut)
            if mode=="l": self.assertGreater(j["audioCenterSample"],cut)
            self.assertLess(np.max(np.abs(np.diff(out[a:b,0]))),.001)
    def test_real_source_handles_not_repeated_core_audio(self):
        for mode in ("j","l"):
            native,sources,plan=fixture(mode)
            cut=frame_sample(107,RATE)
            if mode=="j":
                sources["b"][:RATE//2]=.12
                key="b"
            else:
                sources["a"][RATE//2+cut:]=-.15
                key="a"
            plan["sourceEvidence"][key]["pcmSha256"]=pcm_sha(sources[key])
            out,r=propose_handle_mix(native,sources,plan)
            a,b=r["joins"][0]["editSamples"]
            if mode=="j": self.assertGreater(out[b-1,0],.11)
            else: self.assertLess(out[a,0],-.14)
    def test_donor_and_master_must_be_evidence_covered(self):
        for kind in ("source","master"):
            native,sources,plan=fixture()
            if kind=="source":plan["sourceEvidence"]["b"]["speechFreeAndEventFree"]=[[0,1]]
            else:plan["joins"][0]["masterSpeechFreeAndEventFree"]=[[0,1]]
            with self.assertRaises(ValueError):propose_handle_mix(native,sources,plan)
    def test_missing_handles_no_padding(self):
        native,sources,plan=fixture("j"); sources["b"]=sources["b"][RATE//2:]
        plan["sourceEvidence"]["b"]["pcmSha256"]=pcm_sha(sources["b"])
        plan["sourceEvidence"]["b"]["speechFreeAndEventFree"]=[[0,len(sources["b"])]]
        plan["shots"][1]["sourceInSample"]=0
        with self.assertRaises(ValueError):propose_handle_mix(native,sources,plan)
    def test_intentional_or_ambiguous_transition_not_overwritten(self):
        for intent in ("intentional-transition","unknown"):
            native,sources,plan=fixture();plan["joins"][0]["intent"]=intent
            with self.assertRaises(ValueError):propose_handle_mix(native,sources,plan)
    def test_stale_evidence_and_non_native_input_fail(self):
        native,sources,plan=fixture(); sources["b"][0,0]=.5
        with self.assertRaises(ValueError):propose_handle_mix(native,sources,plan)
        native,sources,plan=fixture(); native[0,0]=.5;plan["nativePcmSha256"]=pcm_sha(native)
        with self.assertRaises(ValueError):propose_handle_mix(native,sources,plan)
    def test_no_op_preserves_all_pcm(self):
        native,sources,plan=fixture();plan["joins"]=[]
        out,r=propose_handle_mix(native,sources,plan)
        np.testing.assert_array_equal(out,native)
        self.assertFalse(r["approved"])
    def test_invalid_offset(self):
        native,sources,plan=fixture();plan["joins"][0]["centerOffsetFrames"]=11
        with self.assertRaises(ValueError):propose_handle_mix(native,sources,plan)
    def test_frame_clock_no_accumulated_rounding(self):
        self.assertEqual(frame_sample(107,RATE),142667)
        self.assertEqual(frame_sample(214,RATE),285333)
if __name__=="__main__":unittest.main()
