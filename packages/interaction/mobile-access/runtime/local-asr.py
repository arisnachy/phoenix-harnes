"""Single-process CPU recognizer for bounded 16 kHz mono PCM16 utterances.

Wire on stdin: little-endian uint32 byte count followed by PCM bytes.
One JSON response per utterance on stdout. Never log or store the audio.
"""
import json
import struct
import sys
from pathlib import Path
from time import monotonic

import numpy as np
import sherpa_onnx


def emit(**fields):
    print(json.dumps(fields, ensure_ascii=True), flush=True)


def main():
    root = Path(sys.argv[1]).resolve(strict=True)
    start = monotonic()
    recognizer = sherpa_onnx.OfflineRecognizer.from_transducer(
        tokens=str(root / "tokens.txt"), encoder=str(root / "encoder.int8.onnx"),
        decoder=str(root / "decoder.int8.onnx"), joiner=str(root / "joiner.int8.onnx"),
        num_threads=2, sample_rate=16000, feature_dim=80,
        model_type="nemo_transducer", provider="cpu")
    emit(ready=True, load_ms=round((monotonic() - start)*1000))
    source = sys.stdin.buffer
    while True:
        header = source.read(4)
        if not header:
            return
        if len(header) != 4:
            raise SystemExit(2)
        count, = struct.unpack("<I", header)
        if count % 2 or not 640 <= count <= 32000 * 30:
            raise SystemExit(2)
        pcm = source.read(count)
        if len(pcm) != count:
            raise SystemExit(2)
        start = monotonic()
        samples = np.frombuffer(pcm, dtype="<i2").astype(np.float32) / 32768
        del pcm
        if np.max(np.abs(samples)) < 0.003:
            emit(text="", decode_ms=0)
            continue
        stream = recognizer.create_stream()
        stream.accept_waveform(16000, samples)
        recognizer.decode_stream(stream)
        emit(text=stream.result.text.strip(), decode_ms=round((monotonic() - start)*1000))
        del stream, samples


if __name__ == "__main__":
    main()
