import unittest
import tempfile
import wave
from pathlib import Path
import numpy as np
import protected_audio_probe as legacy
from protected_audio_probe_native15 import compare_long_audio, read_long_guide_clock, SAMPLES

class Native15AudioProbeTests(unittest.TestCase):
    def test_exact_long_clock_and_corruption_late_in_the_take(self):
        audio = np.random.default_rng(42).normal(0, .015, (2, SAMPLES))
        audio[:, 240000:320000] *= 5
        self.assertTrue(compare_long_audio(audio, audio, (240000, 320000))["passed"])
        damaged = audio.copy()
        damaged[:, 430000:] = 0
        self.assertFalse(compare_long_audio(audio, damaged, (240000, 320000))["passed"])
        with self.assertRaises(ValueError):
            compare_long_audio(audio[:, :210667], audio[:, :210667], (5000, 10000))
        self.assertEqual(legacy.SAMPLES, 210667)

    def test_retained_clock_rejects_cue_that_crosses_editorial_tail(self):
        with tempfile.TemporaryDirectory() as tmp:
            guide = Path(tmp)/"guide.wav"
            with wave.open(str(guide), "wb") as w:
                w.setnchannels(1)
                w.setsampwidth(2)
                w.setframerate(32000)
                w.writeframes(bytes(16000*2))
            self.assertEqual(read_long_guide_clock(guide, 180), (240000, 16000))
            with self.assertRaises(ValueError):
                read_long_guide_clock(guide, 348)

if __name__ == "__main__":
    unittest.main()
