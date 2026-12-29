"""Kokoro v1.0 synthesis via the optional sherpa-onnx Python runtime."""
import array
import sys
import wave
from pathlib import Path

import sherpa_onnx

model_dir = Path(sys.argv[1])
speaker = int(sys.argv[2])
output = sys.argv[3]
text = sys.stdin.read().strip()
config = sherpa_onnx.OfflineTtsConfig(
    model=sherpa_onnx.OfflineTtsModelConfig(
        kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
            model=str(model_dir / "model.onnx"),
            voices=str(model_dir / "voices.bin"),
            tokens=str(model_dir / "tokens.txt"),
            data_dir=str(model_dir / "espeak-ng-data"),
            lexicon=",".join(str(model_dir / name) for name in ("lexicon-us-en.txt", "lexicon-zh.txt")),
        ),
        num_threads=2,
    )
)
if not config.validate():
    raise ValueError("Invalid Kokoro model configuration")
tts = sherpa_onnx.OfflineTts(config)
audio = tts.generate(text=text, sid=speaker, speed=1.0)
samples = array.array("h", (max(-32768, min(32767, round(float(s) * 32767))) for s in audio.samples))
if sys.byteorder != "little":
    samples.byteswap()
with wave.open(output, "wb") as wav:
    wav.setnchannels(1)
    wav.setsampwidth(2)
    wav.setframerate(audio.sample_rate)
    wav.writeframes(samples.tobytes())
