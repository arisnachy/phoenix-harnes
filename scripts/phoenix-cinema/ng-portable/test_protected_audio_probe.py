import unittest
import tempfile
import wave
from pathlib import Path
import numpy as np
import protected_ambient_seam
from protected_audio_probe import compare_audio, read_guide_clock, decode_native_audio
from protected_ambient_seam import compare_ambient_seam, match_ambient_lead, compare_retained_ambient_seam

class ProtectedAudioProbeTests(unittest.TestCase):
    def setUp(self):
        rng = np.random.default_rng(42)
        self.expected = rng.normal(0, .025, (2, 210667))
        self.expected[:, 13333:105493] *= 4
        self.cue = (13333, 105493)

    def test_bounded_lag_and_gain(self):
        actual = np.zeros_like(self.expected)
        actual[:, 133:] = self.expected[:, :-133] * .96
        self.assertTrue(compare_audio(self.expected, actual, self.cue)["passed"])

    def test_missing_tail_and_substituted_speech_fail(self):
        for lo, hi in [(80000, 105493), (150000, 210667), (13333, 105493)]:
            actual = self.expected.copy()
            actual[:, lo:hi] = 0
            self.assertFalse(compare_audio(self.expected, actual, self.cue)["passed"])

    def test_silent_reference_detects_invented_audio(self):
        expected = self.expected.copy()
        expected[:, 105493:] = 0
        self.assertTrue(compare_audio(expected, expected, self.cue)["passed"])
        self.assertFalse(compare_audio(expected, self.expected, self.cue)["passed"])

    def test_invalid_clock_and_clipping_fail(self):
        with self.assertRaises(ValueError):
            compare_audio(self.expected, self.expected[:, :-1], self.cue)
        actual = self.expected.copy()
        actual[0, 50000] = 1.2
        self.assertFalse(compare_audio(self.expected, actual, self.cue)["passed"])

    def test_cue_comes_from_real_guide_samples_and_frame_not_caller_duration(self):
        with tempfile.TemporaryDirectory() as tmp:
            guide = Path(tmp) / "guide.wav"
            with wave.open(str(guide), "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(24000)
                w.writeframes(bytes(69120*2))
            self.assertEqual(read_guide_clock(guide, 10), (13333, 92160))
            for frame in (-1, 157, 159, 0.5):
                with self.assertRaises(ValueError):
                    read_guide_clock(guide, frame)
            guide.write_bytes(guide.read_bytes()[:-2])
            with self.assertRaises(ValueError):
                read_guide_clock(guide, 10)

    def test_real_encoded_invalid_media_is_rejected(self):
        import av
        with tempfile.TemporaryDirectory() as tmp:
            path = Path(tmp) / "wrong-clock.mp4"
            with av.open(str(path), "w") as container:
                video = container.add_stream("libx264", rate=24)
                video.width, video.height, video.pix_fmt = 16, 16, "yuv420p"
                audio = container.add_stream("aac", rate=32000)
                audio.layout = "stereo"
                for _ in range(24):
                    frame = av.VideoFrame.from_ndarray(np.zeros((16,16,3), dtype=np.uint8), format="rgb24")
                    for packet in video.encode(frame):
                        container.mux(packet)
                for packet in video.encode():
                    container.mux(packet)
                frame = av.AudioFrame.from_ndarray(np.zeros((2,32000), dtype=np.float32), format="fltp", layout="stereo")
                frame.sample_rate = 32000
                for packet in audio.encode(frame):
                    container.mux(packet)
                for packet in audio.encode():
                    container.mux(packet)
            self.assertGreater(path.stat().st_size, 100)
            with self.assertRaises(ValueError):
                decode_native_audio(path)

    def test_continuous_ambience_rejects_loudness_jump_even_when_dialogue_is_exact(self):
        rng = np.random.default_rng(23)
        preceding = rng.normal(0, .0021, (2, 32000))
        following = rng.normal(0, .0267, (2, 32000))
        bad = compare_ambient_seam(preceding, following)
        self.assertFalse(bad["passed"])
        self.assertGreater(bad["deltaDb"], 20)
        corrected = following * (.0021 / .0267)
        self.assertTrue(compare_ambient_seam(preceding, corrected)["passed"])

    def test_retained_edit_boundary_cannot_be_replaced_by_raw_clip_tail(self):
        rng = np.random.default_rng(9)
        previous = rng.normal(0, .002, (2, 210667))
        previous[:, 184000:192000] *= 4
        following = rng.normal(0, .002, (2, 210667))
        self.assertTrue(compare_ambient_seam(previous, following)["passed"])
        result = compare_retained_ambient_seam(previous, following, previous_end_frame=144, next_start_frame=0)
        self.assertFalse(result["passed"])
        self.assertEqual(result["previousEndSample"], 192000)
        self.assertLess(result["deltaDb"], -9)
        self.assertTrue(compare_retained_ambient_seam(previous, following, previous_end_frame=158, next_start_frame=0)["passed"])
        for bad in (-1, 0, 159, 143.5):
            with self.assertRaises(ValueError):
                compare_retained_ambient_seam(previous, following, previous_end_frame=bad, next_start_frame=0)

    def test_native_seam_proof_binds_exact_artifacts_and_editorial_clock(self):
        from unittest.mock import patch
        rng = np.random.default_rng(27)
        previous = rng.normal(0, .002, (2, 210667))
        previous[:, 184000:192000] *= 4
        following = rng.normal(0, .002, (2, 210667))
        with tempfile.TemporaryDirectory() as tmp:
            a, b = Path(tmp) / "prior.mp4", Path(tmp) / "next.mp4"
            a.write_bytes(b"actual prior"); b.write_bytes(b"actual next")
            import hashlib
            ah, bh = hashlib.sha256(a.read_bytes()).hexdigest(), hashlib.sha256(b.read_bytes()).hexdigest()
            with patch("protected_ambient_seam.decode_native_seam_audio", side_effect=[previous, following]) as decode:
                result = protected_ambient_seam.measure_native_retained_seam(
                    a, b, previous_sha=ah, following_sha=bh, previous_frames=158, following_frames=158,
                    previous_end_frame=144, next_start_frame=0)
            self.assertEqual(decode.call_count, 2)
            self.assertEqual(result["previousVideoSha"], ah)
            self.assertEqual(result["followingVideoSha"], bh)
            self.assertEqual(result["previousEndSample"], 192000)
            self.assertFalse(result["passed"])
            self.assertEqual(result["speechFreeCertification"], "caller-required")
            b.write_bytes(b"tampered")
            with patch("protected_ambient_seam.decode_native_seam_audio") as decode:
                with self.assertRaises(ValueError):
                    protected_ambient_seam.measure_native_retained_seam(
                        a, b, previous_sha=ah, following_sha=bh, previous_frames=158, following_frames=158,
                        previous_end_frame=144, next_start_frame=0)
                decode.assert_not_called()

    def test_retained_pcm_mix_preserves_exact_actor_residual_and_untouched_tail(self):
        rng = np.random.default_rng(41)
        previous = rng.normal(0, .002, (2, 210667))
        previous[:, 184000:192000] *= 4
        ambience = rng.integers(-1600, 1600, (2, 210667), dtype=np.int16)
        actor = np.zeros_like(ambience)
        actor[:, 13333:105493] = rng.integers(-2500, 2500, (2, 92160), dtype=np.int16)
        mix = ambience + actor
        repaired, repaired_ambience, proof = protected_ambient_seam.repair_retained_pcm_mix(
            previous, mix, ambience, previous_end_frame=144, cue=(13333, 105493))
        self.assertTrue(proof["passed"])
        self.assertEqual(proof["previousEndSample"], 192000)
        self.assertTrue(np.array_equal(repaired.astype(np.int32)-repaired_ambience.astype(np.int32), actor))
        self.assertTrue(np.array_equal(repaired[:, 32000:], mix[:, 32000:]))
        self.assertTrue(np.array_equal(repaired_ambience[:, 32000:], ambience[:, 32000:]))
        damaged = mix.copy()
        damaged[0, 10] += 1
        with self.assertRaises(ValueError):
            protected_ambient_seam.repair_retained_pcm_mix(
                previous, damaged, ambience, previous_end_frame=144, cue=(13333, 105493))

    def test_match_only_ambient_preserving_actor_and_tail(self):
        rng = np.random.default_rng(70)
        previous = rng.normal(0, .0021, (2, 32000))
        ambient = rng.normal(0, .027, (2, 210667))
        actor = np.zeros_like(ambient)
        actor[:, 13333:105493] = rng.normal(0, .05, (2, 92160))
        adjusted = match_ambient_lead(previous, ambient)
        self.assertTrue(compare_ambient_seam(previous, adjusted)["passed"])
        self.assertTrue(np.array_equal(adjusted[:, 32000:], ambient[:, 32000:]))
        self.assertTrue(np.allclose((actor + adjusted) - adjusted, actor))
        with self.assertRaises(ValueError):
            match_ambient_lead(previous * 30, ambient * .001)

if __name__ == "__main__":
    unittest.main()