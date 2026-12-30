"""Kokoro synthesis with an English pronunciation fallback for missing words."""
import array
import ctypes
import re
import sys
import tempfile
import wave
from pathlib import Path


def kokoro_phonemes(ipa):
    # Convert eSpeak's IPA to the symbols used by Kokoro's English vocabulary.
    replacements = (
        ("dʒ", "ʤ"), ("tʃ", "ʧ"), ("aɪ", "I"), ("aʊ", "W"),
        ("ɔɪ", "Y"), ("eɪ", "A"), ("oʊ", "O"), ("əʊ", "O"),
        ("ɝ", "ɜɹ"), ("ɚ", "əɹ"), ("ɐ", "ə"), ("ɫ", "l"),
        ("ɾ", "T"), ("ː", ""), ("͡", ""),
    )
    for old, new in replacements:
        ipa = ipa.replace(old, new)
    return ipa.strip()


class EnglishPhonemizer:
    def __init__(self):
        try:
            import espeakng_loader
        except ImportError as exc:
            raise RuntimeError(
                "Kokoro needs espeakng-loader for words outside its dictionary. "
                "Install it in the Kokoro Python environment."
            ) from exc
        self.lib = ctypes.CDLL(espeakng_loader.get_library_path())
        self.lib.espeak_Initialize.argtypes = [ctypes.c_int, ctypes.c_int, ctypes.c_char_p, ctypes.c_int]
        self.lib.espeak_Initialize.restype = ctypes.c_int
        data_parent = str(Path(espeakng_loader.get_data_path()).parent).encode("utf-8")
        if self.lib.espeak_Initialize(0, 0, data_parent, 0) <= 0:
            raise RuntimeError("Could not initialize eSpeak NG.")
        self.lib.espeak_SetVoiceByName.argtypes = [ctypes.c_char_p]
        if self.lib.espeak_SetVoiceByName(b"en-us") != 0:
            raise RuntimeError("Could not select the English eSpeak NG voice.")
        self.lib.espeak_TextToPhonemes.argtypes = [ctypes.POINTER(ctypes.c_void_p), ctypes.c_int, ctypes.c_int]
        self.lib.espeak_TextToPhonemes.restype = ctypes.c_char_p

    def __call__(self, word):
        buffer = ctypes.create_string_buffer(word.encode("utf-8"))
        cursor = ctypes.cast(buffer, ctypes.c_void_p)
        clauses = []
        while cursor.value:
            result = self.lib.espeak_TextToPhonemes(ctypes.byref(cursor), 1, 2)
            if result:
                clauses.append(result.decode("utf-8"))
        return kokoro_phonemes(" ".join(clauses))


def normalize_text(text):
    cleaned = []
    for ch in text:
        if ch in {"\u00ad", "\u034f", "\u061c", "\u180e", "\u200b", "\u200c", "\u200d", "\u200e", "\u200f", "\u202a", "\u202b", "\u202c", "\u202d", "\u202e", "\u2060", "\u2066", "\u2067", "\u2068", "\u2069", "\ufeff"}:
            cleaned.append(" ")
            continue
        if ord(ch) < 32 and ch not in "\n\r\t":
            cleaned.append(" ")
            continue
        # Em/en dashes read naturally as a pause.
        if ch in {"\u2012", "\u2013", "\u2014", "\u2015", "\u2e3a", "\u2e3b"}:
            cleaned.append(", ")
            continue
        # Hyphen/minus variants and ASCII '-' can break Kokoro tokenization;
        # normalize to a space so words remain speakable.
        if ch in {"-", "\u2010", "\u2011", "\u2212", "\ufe58", "\ufe63", "\uff0d"}:
            cleaned.append(" ")
            continue
        # Markdown/list markers are not meaningful speech.
        if ch in {"*", "`", "#", "|", "~"}:
            cleaned.append(" ")
            continue
        cleaned.append(ch)
    text = "".join(cleaned).replace("\ufffd", " ")
    text = text.translate(str.maketrans({"’": "'", "‘": "'", "“": " ", "”": " ", '"': " "}))
    text = re.sub(r"(?<!\w)'|'(?!\w)", " ", text)
    # Collapse repeated punctuation/whitespace left by replacements.
    text = re.sub(r"\s*,\s*", ", ", text)
    text = re.sub(r"(,\s*){2,}", ", ", text)
    text = re.sub(r"\s+", " ", text).strip()
    return text


def make_supplement(text, lexicons, tokens_file, output):
    known = set()
    for lexicon in lexicons:
        with lexicon.open(encoding="utf-8") as source:
            for line in source:
                fields = line.split(maxsplit=1)
                if len(fields) == 2:
                    known.add(fields[0].lower())
    allowed = {" "}
    with tokens_file.open(encoding="utf-8") as source:
        for line in source:
            fields = line.rstrip("\n").rsplit(maxsplit=1)
            if len(fields) == 2:
                allowed.add(fields[0])
    words = re.findall(r"[^\s,.!?;:，、。！？；：…]+", text)
    missing = sorted({word.lower() for word in words if any(c.isalnum() for c in word)} - known)
    if not missing:
        return False
    phonemize = EnglishPhonemizer()
    with output.open("w", encoding="utf-8") as target:
        for word in missing:
            phones = phonemize(word)
            if not phones or any(char not in allowed for char in phones):
                raise RuntimeError(f"Could not pronounce the word {word!r} with the Kokoro vocabulary.")
            target.write(f"{word} {' '.join(phones)}\n")
    return True


def main():
    import sherpa_onnx

    model_dir = Path(sys.argv[1])
    speaker = int(sys.argv[2])
    output = sys.argv[3]
    text = normalize_text(sys.stdin.read().strip())
    lexicons = [model_dir / "lexicon-us-en.txt", model_dir / "lexicon-zh.txt"]
    with tempfile.TemporaryDirectory(prefix="voltex-pronunciation-") as temp:
        extra = Path(temp) / "lexicon.txt"
        paths = list(lexicons)
        try:
            if make_supplement(text, lexicons, model_dir / "tokens.txt", extra):
                paths.append(extra)
        except Exception as exc:
            # Best-effort only: keep reading even if a symbol/word can't be
            # phonemized by the fallback path; the engine may still handle it.
            print(f"pronunciation supplement skipped: {exc}", file=sys.stderr)
        config = sherpa_onnx.OfflineTtsConfig(
            model=sherpa_onnx.OfflineTtsModelConfig(
                kokoro=sherpa_onnx.OfflineTtsKokoroModelConfig(
                    model=str(model_dir / "model.onnx"),
                    voices=str(model_dir / "voices.bin"),
                    tokens=str(model_dir / "tokens.txt"),
                    data_dir=str(model_dir / "espeak-ng-data"),
                    lexicon=",".join(str(path) for path in paths),
                ),
                num_threads=2,
            )
        )
        if not config.validate():
            raise ValueError("Invalid Kokoro model configuration")
        tts = sherpa_onnx.OfflineTts(config)
        try:
            audio = tts.generate(text=text, sid=speaker, speed=1.0)
        except Exception:
            # Retry with a more aggressively cleaned string so odd punctuation/
            # symbols don't block reading the whole passage.
            safe = re.sub(r"[^\w\s,.!?;:'()]", " ", text, flags=re.UNICODE)
            safe = " ".join(safe.split())
            if not safe or safe == text:
                raise
            audio = tts.generate(text=safe, sid=speaker, speed=1.0)
    samples = array.array("h", (max(-32768, min(32767, round(float(s) * 32767))) for s in audio.samples))
    if sys.byteorder != "little":
        samples.byteswap()
    with wave.open(output, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(audio.sample_rate)
        wav.writeframes(samples.tobytes())


if __name__ == "__main__":
    main()
