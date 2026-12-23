
import hashlib, json, tempfile, unittest, wave, math
from pathlib import Path
import numpy as np
import imageio_ffmpeg
import sound_director as sd

RATE=48000
def digest(p):return hashlib.sha256(p.read_bytes()).hexdigest()
def wav_file(path, seconds, peak=.3, hz=220):
    t=np.arange(round(seconds*RATE), dtype=np.float64)/RATE
    data=(peak*np.sin(2*np.pi*hz*t)).astype(np.float32)
    stereo=np.stack([data,data],axis=1)
    sd.write_float_wav_fixture(path,stereo) if hasattr(sd,'write_float_wav_fixture') else None
    with wave.open(str(path),'wb') as w:
        w.setnchannels(2);w.setsampwidth(2);w.setframerate(RATE)
        w.writeframes((stereo*32767).astype('<i2').tobytes())
    return path
def plan_for(root,seconds=8,overlay=True,native_peak=.25):
    native=wav_file(root/'native.wav',seconds,native_peak,220)
    music=wav_file(root/'bed.wav',5,.65,117)
    total=seconds*24
    shots=[{'id':'shot'+str(i//96+1),'firstFrame':i,'lastExclusive':min(total,i+96),'expectedLines':[]} for i in range(0,total,96)]
    shots[0]['expectedLines']=[{'id':'hello','speaker':'Lucia','text':'Buenos dias'}]
    p={'version':1,'fps':24,'totalFrames':total,'native':{'path':'native.wav','sha256':digest(native)},'shots':shots,
        'layers':[{'id':'bed','assetId':'score','role':'music','startFrame':0,'endFrame':total,'gainDb':-8,'loop':True}] if overlay else [],'addedSilence':[]}
    rights={'version':1,'nativeSha256':digest(native),'nativeCommercialStatus':'unreviewed',
        'assets':{'score':{'path':'bed.wav','sha256':digest(music),'license':'own-original','commercialUse':'cleared','source':'synthetic sine fixture','attribution':'','loopSafe':True}}}
    review={'version':1,'nativeSha256':digest(native),'method':'dual-local-asr','status':'corroborated',
        'lines':[{'id':'hello','speaker':'Lucia','text':'Buenos dias','startFrame':24,'endFrame':48,'latestEndFrame':50}]}
    return p,rights,review
class SoundDirectorTest(unittest.TestCase):
    def run_case(self,fn):
        with tempfile.TemporaryDirectory(dir=Path(__file__).parent) as tmp:
            fn(Path(tmp))
    def test_native_only_unchanged_and_unverified_rights_visible(self):
        def check(r):
            p,a,s=plan_for(r,overlay=False)
            before=digest(r/'native.wav')
            result=sd.mix(r,p,a,None,'out')
            self.assertEqual(result['status'],'preserved-native')
            self.assertEqual(result['nativeSha256'],before)
            self.assertEqual(digest(r/'native.wav'),before)
            self.assertEqual(result['commercialReadiness'],'native-rights-unreviewed')
            self.assertFalse((r/'out').exists())
        self.run_case(check)
    def test_continuous_layer_ducking_only_added_audio_and_no_clipping(self):
        def check(r):
            p,a,s=plan_for(r)
            before=digest(r/'native.wav')
            out=sd.mix(r,p,a,s,'out')
            f=r/'out'/'candidate.wav'
            x=sd.decode_audio(r/'native.wav',8.1)
            y=sd.decode_audio(f,8.1)
            self.assertEqual(x.shape,y.shape)
            z=y-x
            rms=lambda data:float(np.sqrt(np.mean(np.square(data))))
            self.assertLess(rms(z[round(1.25*RATE):round(1.75*RATE)])/rms(z[round(2.6*RATE):round(3.1*RATE)]),.23)
            # First 4s seam must not reset the music asset's sample phase.
            self.assertLess(float(np.max(np.abs(z[4*RATE]-z[4*RATE-1]))),.025)
            self.assertLessEqual(float(np.max(np.abs(y))),.901)
            self.assertEqual(out['status'],'candidate-needs-audio-review')
            self.assertEqual(out['technical']['samples'],8*RATE)
            self.assertEqual(out['technical']['nativeGain'],1)
            self.assertFalse(out['approved'])
            self.assertEqual(digest(r/'native.wav'),before)
        self.run_case(check)
    def test_unverified_speech_rejected_without_output(self):
        def check(r):
            p,a,s=plan_for(r)
            with self.assertRaisesRegex(ValueError,'speech'):sd.mix(r,p,a,None,'out')
            self.assertFalse((r/'out').exists())
        self.run_case(check)
    def test_noncommercial_and_tampered_assets_rejected(self):
        def check(r):
            p,a,s=plan_for(r)
            a['assets']['score']['license']='CC-BY-NC-4.0'
            with self.assertRaisesRegex(ValueError,'license'):sd.mix(r,p,a,s,'out')
            a['assets']['score']['license']='own-original'
            a['assets']['score']['sha256']='0'*64
            with self.assertRaisesRegex(ValueError,'hash'):sd.mix(r,p,a,s,'out')
            self.assertFalse((r/'out').exists())
        self.run_case(check)
    def test_silence_is_only_added_layers_and_headroom_never_native_gain(self):
        def check(r):
            p,a,s=plan_for(r,native_peak=.85)
            p['addedSilence']=[{'startFrame':144,'endFrame':168}]
            out=sd.mix(r,p,a,s,'out')
            x=sd.decode_audio(r/'native.wav',8.1)
            y=sd.decode_audio(r/'out'/'candidate.wav',8.1)
            np.testing.assert_allclose(x[round(6.2*RATE):round(6.8*RATE)],y[round(6.2*RATE):round(6.8*RATE)],atol=1e-7)
            self.assertEqual(out['technical']['nativeGain'],1)
            self.assertLess(out['technical']['addedGainScale'],1)
            self.assertLessEqual(float(np.max(np.abs(y))),.901)
        self.run_case(check)
    def test_60_120_180_second_timeline_plans_are_contiguous_and_bounded(self):
        def check(r):
            p,a,s=plan_for(r)
            for secs in [60,120,180]:
                p['totalFrames']=secs*24
                p['shots']=[{'id':str(i),'firstFrame':i,'lastExclusive':i+96,'expectedLines':[]} for i in range(0,secs*24,96)]
                p['layers'][0]['endFrame']=secs*24
                self.assertEqual(sd.validate_timeline(p)['samples'],secs*RATE)
            p['shots'][1]['firstFrame']+=1
            with self.assertRaisesRegex(ValueError,'contiguous'):sd.validate_timeline(p)
        self.run_case(check)
    def test_path_escape_and_overwrite_are_rejected(self):
        def check(r):
            p,a,s=plan_for(r)
            a['assets']['score']['path']='../bed.wav'
            with self.assertRaisesRegex(ValueError,'path'):sd.mix(r,p,a,s,'out')
            a['assets']['score']['path']='bed.wav'
            (r/'out').mkdir()
            with self.assertRaisesRegex(ValueError,'exists'):sd.mix(r,p,a,s,'out')
        self.run_case(check)

    def test_video_mux_decoded_frames_unchanged_and_audio_exact(self):
        def check(r):
            p,a,s=plan_for(r)
            # A known 8-second video, 192 frames, with silent encoder-padding tail.
            sd.ffmpeg(['-f','lavfi','-i','testsrc2=size=96x64:rate=24:duration=8',
                       '-i',str(r/'native.wav'),'-af','afade=t=out:st=7.6:d=0.2',
                       '-c:v','libx264','-pix_fmt','yuv420p','-c:a','aac','-t','8',str(r/'native.mp4')])
            h=digest(r/'native.mp4')
            p['native']={'path':'native.mp4','sha256':h}
            a['nativeSha256']=s['nativeSha256']=h
            out=sd.mix(r,p,a,s,'out',mux_video=True)
            self.assertEqual(out['video']['videoDecodedSha256'],sd.video_sha(r/'native.mp4'))
            self.assertEqual(out['video']['videoDecodedSha256'],sd.video_sha(r/'out'/'candidate.mp4'))
            self.assertEqual(digest(r/'native.mp4'),h)
            self.assertEqual(out['status'],'candidate-needs-audio-review')
            self.assertFalse(out['approved'])
        self.run_case(check)

    def test_actual_180_second_mix(self):
        def check(r):
            p,a,s=plan_for(r,seconds=180)
            out=sd.mix(r,p,a,s,'out')
            self.assertEqual(out['technical']['samples'],180*RATE)
            self.assertEqual(len(out['technical']['seams']),44)
            self.assertLessEqual(out['technical']['candidatePeak'],.90001)
            self.assertFalse(out['approved'])
        self.run_case(check)

if __name__=='__main__':unittest.main()
