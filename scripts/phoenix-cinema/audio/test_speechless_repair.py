import tempfile,unittest
from pathlib import Path
import numpy as np
import speechless_repair as s
class SpeechlessProof(unittest.TestCase):
    def test_exact_av_and_failclosed(self):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as td:
            r=Path(td);src=r/'original.mp4'
            s.ff(['-f','lavfi','-i','testsrc2=size=96x64:rate=24:duration=2','-f','lavfi','-i','sine=frequency=333:sample_rate=32000:duration=2','-ac','2','-c:v','libx264','-threads','1','-c:a','aac','-t','2',str(src)])
            h=s.sha(src);w=32000
            p={'version':1,'fps':24,'status':'host-authorized-speechless-repair','sampleRate':w,'samples':2*w,'frames':48,
               'source':{'path':'original.mp4','sha256':h},'output':'repaired.mov','editSamples':[w,2*w],
               'plannedSpeechlessSamples':[w,2*w],'faultSamples':[int(1.15*w),int(1.8*w)],'donorSamples':[0,int(.5*w)],'crossfadeSamples':int(.10*w),
               'latestProtectedSpeechEndSample':int(.6*w),'preRollCorroboratedNonSpeech':True,'sameSceneDonor':True,'plannedDialogueInFault':False,'visualSpeechMotion':True,
               'extraSpeechEvidence':[{'sourceSha256':h,'engine':'synthetic-a','extraSpeech':True,'text':'fixture','timedFaultSamples':[int(1.15*w),int(1.8*w)]},{'sourceSha256':h,'engine':'synthetic-b','extraSpeech':True,'text':'fixture'}],
               'donorSpeechEvidence':[{'sourceSha256':h,'engine':i,'sampleWindow':[0,int(.5*w)],'text':'','nonDialogueVerified':True} for i in ('synthetic-a','synthetic-b')]}
            p['donorSpeechEvidence'].pop()
            with self.assertRaisesRegex(ValueError,'independent donor'):s.repair(r,p)
            p['donorSpeechEvidence'].append({'sourceSha256':h,'engine':'synthetic-b','sampleWindow':[0,int(.5*w)],'text':'','nonDialogueVerified':True})
            p['plannedSpeechlessSamples']=[w,int(1.9*w)]
            with self.assertRaisesRegex(ValueError,'timeline'):s.repair(r,p)
            p['plannedSpeechlessSamples']=[w,2*w]
            e=s.repair(r,p)
            self.assertTrue(e['videoPacketsExact']);self.assertTrue(e['outsideEditPcmExact']);self.assertFalse(e['approved']);self.assertTrue(e['visualSpeechMotionUnresolved'])
            self.assertEqual(s.sha(src),h)
            np.testing.assert_array_equal(s.pcm(src)[:w],s.pcm(r/'repaired.mov')[:w])
if __name__=='__main__':unittest.main()
