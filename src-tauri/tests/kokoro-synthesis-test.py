"""Exercise the bundled adapter without downloading model weights."""
import io
import runpy
import sys
import tempfile
import unittest
import wave
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import Mock, patch


class KokoroAdapterTest(unittest.TestCase):
    def test_speaker_and_pcm_output(self):
        config = Mock()
        config.validate.return_value = True
        engine = Mock()
        engine.generate.return_value = SimpleNamespace(samples=[0.0, 0.5, -0.5], sample_rate=24000)
        sherpa = SimpleNamespace(
            OfflineTtsConfig=Mock(return_value=config),
            OfflineTtsModelConfig=Mock(),
            OfflineTtsKokoroModelConfig=Mock(),
            OfflineTts=Mock(return_value=engine),
        )
        script = Path(__file__).resolve().parents[1] / "src/kokoro-synthesis.py"
        with tempfile.TemporaryDirectory() as tmp:
            output = Path(tmp) / "output.wav"
            with patch.dict(sys.modules, {"sherpa_onnx": sherpa}), \
                 patch.object(sys, "argv", [str(script), tmp, "3", str(output)]), \
                 patch.object(sys, "stdin", io.StringIO("Hello there.")):
                runpy.run_path(str(script), run_name="__main__")
            engine.generate.assert_called_once_with(text="Hello there.", sid=3, speed=1.0)
            with wave.open(str(output)) as wav:
                self.assertEqual(wav.getframerate(), 24000)
                self.assertEqual(wav.getnchannels(), 1)
                self.assertEqual(wav.getnframes(), 3)


if __name__ == "__main__":
    unittest.main()
