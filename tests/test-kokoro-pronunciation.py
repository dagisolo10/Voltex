"""Tests for Kokoro's pronunciation fallback; no model download required."""
import importlib.util
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "src-tauri/src/kokoro-synthesis.py"
spec = importlib.util.spec_from_file_location("kokoro_synthesis", SCRIPT)
module = importlib.util.module_from_spec(spec)
spec.loader.exec_module(module)


class PronunciationTests(unittest.TestCase):
    def test_ipa_conversion(self):
        self.assertEqual(module.kokoro_phonemes("wˈeɪtɪd"), "wˈAtɪd")
        self.assertEqual(module.kokoro_phonemes("kˈæɹiɪŋ"), "kˈæɹiɪŋ")
        self.assertEqual(module.kokoro_phonemes("dʒaɪ"), "ʤI")

    def test_typographic_quotes(self):
        self.assertEqual(module.normalize_text("“Don’t” — wait."), "Don't, wait.")

    def test_ascii_hyphen_and_bullets(self):
        self.assertEqual(module.normalize_text("- first - second"), "first second")
        self.assertEqual(module.normalize_text("state-of-the-art"), "state of the art")

    def test_only_missing_words_are_added(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            lexicon = root / "lexicon.txt"
            lexicon.write_text("hello h ə l ˈ O\n", encoding="utf-8")
            tokens = root / "tokens.txt"
            tokens.write_text("w 1\nˈ 2\nA 3\nt 4\nɪ 5\nd 6\n", encoding="utf-8")
            output = root / "extra.txt"
            with patch.object(module, "EnglishPhonemizer", return_value=lambda word: "wˈAtɪd"):
                self.assertTrue(module.make_supplement("Hello waited, waited.", [lexicon], tokens, output))
            self.assertEqual(output.read_text(encoding="utf-8"), "waited w ˈ A t ɪ d\n")

    def test_rejects_unknown_phonemes(self):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            lexicon = root / "lexicon.txt"
            lexicon.write_text("", encoding="utf-8")
            tokens = root / "tokens.txt"
            tokens.write_text("a 1\n", encoding="utf-8")
            with patch.object(module, "EnglishPhonemizer", return_value=lambda word: "☃"):
                with self.assertRaisesRegex(RuntimeError, "Could not pronounce"):
                    module.make_supplement("unknown", [lexicon], tokens, root / "extra.txt")


if __name__ == "__main__":
    unittest.main()

