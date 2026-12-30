import AudioPlayer, { type AudioPlayerHandle, type PlaybackActivity, type PlayerTrack } from "@/components/player/audio-player";
import SettingsDialog, { type AppSettings, type DependenciesReport, type HotkeyStatus, type VoiceInfo } from "@/components/settings-dialog";
import { Button } from "@/components/ui/button";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { VoiceSelector } from "@/components/voice-selector";
import { formatTime, makePassageTitle } from "@/lib/format";
import { KOKORO_VOICES } from "@/lib/kokoro-voices";
import { computeContentHash } from "@/lib/library";
import type { BookmarkDetail, BookmarkSummary, HistoryEntryDetail, HistorySummary, LanguageGuess, PdfInfo, PdfPageText, PronunciationRule, ResumeSession } from "@/lib/library";
import type { PassageSynthesisInfo, SegmentTiming } from "@/lib/passages";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AlertCircle, Highlighter, ScanText, Settings2, X } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";

type AppPhase = "idle" | "capturing" | "extracting" | "generating" | "playing" | "paused" | "error";

const PHASE_LABELS: Record<AppPhase, string> = {
    idle: "Idle",
    capturing: "Capturing screen",
    extracting: "Extracting text",
    generating: "Generating speech",
    playing: "Playing",
    paused: "Paused",
    error: "Error",
};

interface SessionTrack extends PlayerTrack {
    text: string;
    passageKey?: string;
    audioPath?: string;
    voiceKey?: string;
    segments?: SegmentTiming[];
    source?: "typed" | "selection" | "screen" | "pdf" | "history";
}

interface StartReadingOptions {
    origin?: "typed" | "selection" | "screen" | "pdf" | "history";
    historyId?: string;
    positionSec?: number;
    sentenceIndex?: number;
    title?: string;
    subtitle?: string;
    pdfPath?: string | null;
    pdfPage?: number | null;
    startPaused?: boolean;
}

interface CommandErrorShape {
    code?: string;
    message?: string;
}

interface MiniPayload {
    text: string | null;
    error: string | null;
    autoRead: boolean;
    source?: string | null;
}

interface FullPayload {
    text: string;
    autoRead: boolean;
}

function parseError(err: unknown): { code: string; message: string } {
    if (typeof err === "string") {
        return { code: "error", message: err };
    }
    if (err && typeof err === "object") {
        const e = err as CommandErrorShape;
        return {
            code: typeof e.code === "string" ? e.code : "error",
            message: typeof e.message === "string" ? e.message : JSON.stringify(err),
        };
    }
    return { code: "error", message: "Something went wrong." };
}

function shortVoiceSubtitle(modelPath: string | undefined): string {
    if (!modelPath) return "Piper · Voice";
    const file = modelPath.split("/").pop() ?? modelPath;
    const stem = file.replace(/\.onnx$/i, "");
    const parts = stem.split("-");
    if (parts.length >= 2 && parts[0].includes("_")) {
        const name = parts[1].charAt(0).toUpperCase() + parts[1].slice(1);
        return `Piper · ${name}`;
    }
    return `Piper · ${stem}`;
}

export function App() {
    const isMini = useMemo(() => getCurrentWindow().label === "mini", []);

    const [settings, setSettings] = useState<AppSettings | null>(null);
    const [text, setText] = useState("");
    const [sourceLabel, setSourceLabel] = useState("Typed text");
    const [phase, setPhase] = useState<AppPhase>("idle");
    const [statusDetail, setStatusDetail] = useState("Ready to read");
    const [errorMessage, setErrorMessage] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);
    const [tracks, setTracks] = useState<SessionTrack[]>([]);
    const [currentIndex, setCurrentIndex] = useState(-1);
    const [settingsOpen, setSettingsOpen] = useState(false);
    const [deps, setDeps] = useState<DependenciesReport | null>(null);
    const [hotkey, setHotkey] = useState<HotkeyStatus | null>(null);
    const [miniTextOpen, setMiniTextOpen] = useState(false);
    const [voices, setVoices] = useState<VoiceInfo[]>([]);
    const [history, setHistory] = useState<HistorySummary[]>([]);
    const [bookmarks, setBookmarks] = useState<BookmarkSummary[]>([]);
    const [resumeSession, setResumeSession] = useState<ResumeSession | null>(null);
    const [rules, setRules] = useState<PronunciationRule[]>([]);
    const [libraryOpen, setLibraryOpen] = useState(false);
    const [libraryTab, setLibraryTab] = useState<"history" | "bookmarks">("history");
    const [pdfInfo, setPdfInfo] = useState<PdfInfo | null>(null);
    const [pdfPage, setPdfPage] = useState(1);
    const [pdfContinuous, setPdfContinuous] = useState(false);
    const [exportProgress, setExportProgress] = useState<number | null>(null);
    const [languageSuggestion, setLanguageSuggestion] = useState<LanguageGuess | null>(null);
    const [activeSentenceIndex, setActiveSentenceIndex] = useState(0);
    const [activeHash, setActiveHash] = useState("");
    const saveQueueRef = useRef<Promise<unknown>>(Promise.resolve());

    const playerRef = useRef<AudioPlayerHandle | null>(null);
    const miniContentRef = useRef<HTMLDivElement | null>(null);
    const phaseRef = useRef<AppPhase>("idle");
    const tracksRef = useRef<SessionTrack[]>(tracks);
    tracksRef.current = tracks;
    const currentIndexRef = useRef(currentIndex);
    currentIndexRef.current = currentIndex;
    const settingsRef = useRef<AppSettings | null>(settings);
    settingsRef.current = settings;
    const generationTokenRef = useRef(0);
    const captureTokenRef = useRef(0);
    const noticeTimerRef = useRef<number | null>(null);
    const settingsOpenRef = useRef(false);
    settingsOpenRef.current = settingsOpen;
    const pdfContinuousRef = useRef(false);
    pdfContinuousRef.current = pdfContinuous;
    const posStateRef = useRef({ entryId: "" as string, positionSec: 0, sentenceIndex: 0, isPlaying: false, timer: null as number | null });

    const updatePhase = useCallback((next: AppPhase) => {
        phaseRef.current = next;
        setPhase(next);
    }, []);

    const showNotice = useCallback((message: string) => {
        setNotice(message);
        if (noticeTimerRef.current !== null) window.clearTimeout(noticeTimerRef.current);
        noticeTimerRef.current = window.setTimeout(() => {
            setNotice(null);
            noticeTimerRef.current = null;
        }, 4000);
    }, []);

    const currentVoiceKey = useMemo(() => {
        if (!settings) return "";
        return settings.speechEngine === "kokoro" ? `kokoro:${settings.kokoroSpeaker}` : `piper:${settings.modelPath}`;
    }, [settings]);

    const refreshSystemStatus = useCallback(() => {
        invoke<DependenciesReport>("check_dependencies", {
            piperBin: settingsRef.current?.piperBin ?? null,
            modelPath: settingsRef.current?.modelPath ?? null,
        })
            .then(setDeps)
            .catch(() => undefined);
        invoke<HotkeyStatus>("get_hotkey_status")
            .then(setHotkey)
            .catch(() => undefined);
    }, []);

    // Measure intrinsic content, independently of the viewport. Serialize resize
    // requests so rapid toggles cannot apply an older height after a newer one.
    useEffect(() => {
        const el = miniContentRef.current;
        if (!el) return;
        let disposed = false;
        let pending = 0;
        let applied = 0;
        let running = false;
        let raf = 0;
        const flush = async () => {
            if (running) return;
            running = true;
            try {
                while (!disposed && pending !== applied) {
                    const height = pending;
                    try {
                        await invoke(isMini ? "resize_mini_popup" : "resize_main_card", { height, viewportHeight: window.innerHeight });
                        applied = height;
                    } catch (err) {
                        console.warn("Could not resize mini player", err);
                        break;
                    }
                }
            } finally {
                running = false;
            }
        };
        const sync = () => {
            cancelAnimationFrame(raf);
            raf = requestAnimationFrame(() => {
                if (disposed) return;
                // Measure the content itself, never the viewport, plus the outer
                // transparent margin so shadows never get clipped.
                const wrapper = el.parentElement;
                const cs = wrapper ? getComputedStyle(wrapper) : null;
                const padY = cs ? parseFloat(cs.paddingTop) + parseFloat(cs.paddingBottom) : 0;
                pending = Math.ceil(el.getBoundingClientRect().height + padY);
                if (pending > padY) void flush();
            });
        };
        sync();
        const observer = new ResizeObserver(sync);
        observer.observe(el);
        return () => {
            disposed = true;
            cancelAnimationFrame(raf);
            observer.disconnect();
        };
    }, [isMini]);

    const handlePlaybackActivity = useCallback(
        (activity: PlaybackActivity) => {
            const current = phaseRef.current;
            if (current === "capturing" || current === "extracting" || current === "error") return;

            if (activity === "playing") {
                updatePhase("playing");
                setStatusDetail("Reading passage aloud");
            } else if (activity === "paused") {
                if (current === "generating") return;
                updatePhase("paused");
                setStatusDetail("Playback paused");
            } else if (activity === "ended") {
                updatePhase("idle");
                setStatusDetail("Finished reading passage");
            } else if (activity === "idle") {
                if (current === "generating") return;
                updatePhase("idle");
                setStatusDetail("Playback stopped");
            }
        },
        [updatePhase],
    );

    const flushPosition = useCallback(() => {
        const state = posStateRef.current;
        if (state.timer !== null) {
            window.clearTimeout(state.timer);
            state.timer = null;
        }
        if (!state.entryId) return;
        const { entryId, positionSec, sentenceIndex, isPlaying } = state;
        state.entryId = "";
        void invoke("update_playback_position", { entryId, positionSec, sentenceIndex, isPlaying }).catch(() => undefined);
        void invoke("set_last_session", { entryId, sentenceIndex, positionSec }).catch(() => undefined);
    }, []);

    const handlePositionChange = useCallback(
        (positionSec: number, sentenceIndex: number, isPlaying: boolean) => {
            if (isMini) return;
            setActiveSentenceIndex((prev) => (prev === sentenceIndex ? prev : sentenceIndex));
            const current = tracksRef.current[currentIndexRef.current];
            const state = posStateRef.current;
            if (!current?.historyId) {
                if (state.timer !== null) {
                    window.clearTimeout(state.timer);
                    state.timer = null;
                }
                state.entryId = "";
                return;
            }
            if (state.entryId && state.entryId !== current.historyId) flushPosition();
            state.entryId = current.historyId;
            state.positionSec = positionSec;
            state.sentenceIndex = sentenceIndex;
            state.isPlaying = isPlaying;
            if (state.timer !== null) window.clearTimeout(state.timer);
            state.timer = window.setTimeout(() => {
                state.timer = null;
                flushPosition();
            }, 1200);
        },
        [flushPosition, isMini],
    );

    const refreshLibrary = useCallback(() => {
        if (isMini) return;
        void invoke<HistorySummary[]>("get_history", { limit: 60 })
            .then(setHistory)
            .catch(() => undefined);
        void invoke<BookmarkSummary[]>("get_bookmarks")
            .then(setBookmarks)
            .catch(() => undefined);
        void invoke<ResumeSession | null>("get_resume_session")
            .then(setResumeSession)
            .catch(() => undefined);
        void invoke<PronunciationRule[]>("get_pronunciations")
            .then(setRules)
            .catch(() => undefined);
    }, [isMini]);

    const startReading = useCallback(
        async (sourceText: string, options: StartReadingOptions | "typed" | "screen" | "selection") => {
            if (sourceText.trim().length === 0) {
                updatePhase("error");
                setErrorMessage("Please enter or capture some text to read first.");
                setStatusDetail("Waiting for text to read");
                void invoke("send_notification", {
                    title: "Input needed",
                    body: "Enter text or select a screen region for Voltex to read.",
                }).catch(() => undefined);
                return;
            }

            const opts: StartReadingOptions = typeof options === "string" ? { origin: options } : options;
            const origin = opts.origin ?? "typed";
            const token = ++generationTokenRef.current;
            updatePhase("generating");
            setErrorMessage(null);
            setStatusDetail("Generating speech with Piper…");
            flushPosition();
            playerRef.current?.stop();
            void invoke("cancel_job", { kind: "tts" }).catch(() => undefined);

            try {
                const info = await invoke<PassageSynthesisInfo>("synthesize_passage", {
                    text: sourceText,
                    origin: origin === "typed" ? null : origin,
                });
                if (token !== generationTokenRef.current) return;
                const audioData = await invoke<ArrayBuffer>("read_passage_wav", { audioPath: info.audioPath });
                if (token !== generationTokenRef.current) return;

                const bytes = audioData instanceof ArrayBuffer ? new Uint8Array(audioData) : new Uint8Array(audioData as unknown as ArrayBuffer);
                if (bytes.byteLength === 0) {
                    throw new Error("Piper returned an empty audio file.");
                }
                const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
                const newTrack: SessionTrack = {
                    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                    title: opts.title ?? makePassageTitle(sourceText, isMini ? 28 : 36),
                    subtitle:
                        opts.subtitle ??
                        (settingsRef.current?.speechEngine === "kokoro"
                            ? `Kokoro · ${KOKORO_VOICES[settingsRef.current.kokoroSpeaker] ?? "Voice"}`
                            : shortVoiceSubtitle(settingsRef.current?.modelPath)),
                    src: blobUrl,
                    text: sourceText,
                    passageKey: info.passageKey,
                    audioPath: info.audioPath,
                    voiceKey: info.voiceKey,
                    segments: info.segments,
                    source: origin,
                    historyId: info.historyId ?? opts.historyId,
                    pdfPath: opts.pdfPath ?? undefined,
                    pdfPage: opts.pdfPage ?? undefined,
                    startPaused: opts.startPaused,
                    startPositionSec: opts.positionSec,
                };

                const existing = tracksRef.current;
                const nextTracks = [...existing, newTrack];
                while (nextTracks.length > 20) {
                    const removed = nextTracks.shift();
                    if (removed) URL.revokeObjectURL(removed.src);
                }
                tracksRef.current = nextTracks;
                setTracks(nextTracks);
                setCurrentIndex(nextTracks.length - 1);
                setStatusDetail(opts.startPaused ? "Paused at saved position" : "Starting playback…");
                if (!isMini) refreshLibrary();
            } catch (err) {
                if (token !== generationTokenRef.current) return;
                const info = parseError(err);
                if (info.code === "cancelled" || /cancelled/i.test(info.message)) {
                    updatePhase("idle");
                    setStatusDetail("Speech generation cancelled");
                    return;
                }
                updatePhase("error");
                setErrorMessage(info.message);
                setStatusDetail("Speech generation failed");
                refreshSystemStatus();
            }
        },
        [flushPosition, isMini, refreshLibrary, refreshSystemStatus, updatePhase],
    );

    const handleScreenRead = useCallback(
        async (origin: "screen" | "button") => {
            if (phaseRef.current === "capturing" || phaseRef.current === "extracting") {
                return;
            }

            const token = ++captureTokenRef.current;
            ++generationTokenRef.current;
            void invoke("cancel_job", { kind: "tts" }).catch(() => undefined);
            updatePhase("capturing");
            setErrorMessage(null);
            setStatusDetail("Select a screen region (Esc to cancel)");

            try {
                const extracted = await invoke<string>("capture_screen_text", { origin });
                if (token !== captureTokenRef.current) return;
                setText(extracted);
                setSourceLabel("Screen OCR — review & edit");
                await startReading(extracted, "screen");
            } catch (err) {
                if (token !== captureTokenRef.current) return;
                const info = parseError(err);
                if (info.code === "cancelled" || /cancelled/i.test(info.message)) {
                    updatePhase("idle");
                    setStatusDetail("Screen selection cancelled");
                    showNotice("Screen selection cancelled — nothing was changed.");
                } else {
                    updatePhase("error");
                    setErrorMessage(info.message);
                    setStatusDetail("Screen reading failed");
                    refreshSystemStatus();
                }
            }
        },
        [refreshSystemStatus, showNotice, startReading, updatePhase],
    );

    // Mini region-OCR capture button (always uses slurp/grim/Tesseract via start_capture_flow).
    const handleMiniCapture = useCallback(() => {
        void invoke("start_capture_flow").catch((err) => {
            const info = parseError(err);
            setErrorMessage(info.message);
            updatePhase("error");
            setStatusDetail("Screen reading failed");
        });
    }, [updatePhase]);

    // Explicitly read highlighted text (Wayland primary selection) without copying.
    const handleReadSelection = useCallback(async () => {
        const token = ++captureTokenRef.current;
        ++generationTokenRef.current;
        void invoke("cancel_job", { kind: "tts" }).catch(() => undefined);
        setErrorMessage(null);
        setStatusDetail("Reading highlighted selection…");

        try {
            const selected = await invoke<string>("read_selected_text");
            if (token !== captureTokenRef.current) return;
            setText(selected);
            setSourceLabel("Selected text");
            await startReading(selected, "selection");
        } catch (err) {
            if (token !== captureTokenRef.current) return;
            const info = parseError(err);
            updatePhase("error");
            setErrorMessage(info.message);
            setStatusDetail(info.code === "empty_selection" ? "No highlighted text" : "Could not read selection");
            if (info.code === "empty_selection") {
                void invoke("send_notification", {
                    title: "Input needed",
                    body: info.message,
                }).catch(() => undefined);
            }
            refreshSystemStatus();
        }
    }, [refreshSystemStatus, startReading, updatePhase]);

    const handleTextChange = useCallback(
        (value: string) => {
            setText(value);
            setSourceLabel("Edited text");
            if (phaseRef.current === "error") {
                updatePhase("idle");
                setErrorMessage(null);
                setStatusDetail("Ready to read");
            }
        },
        [updatePhase],
    );

    // Shared initial settings + backend status events (scoped to this window).
    useEffect(() => {
        const win = getCurrentWindow();
        invoke<VoiceInfo[]>("list_voices")
            .then(setVoices)
            .catch(() => undefined);
        invoke<AppSettings>("get_settings")
            .then((loaded) => setSettings(loaded))
            .catch((err) => {
                setErrorMessage(`Could not load settings: ${parseError(err).message}`);
                updatePhase("error");
            });

        invoke<DependenciesReport>("check_dependencies")
            .then(setDeps)
            .catch(() => undefined);
        invoke<HotkeyStatus>("get_hotkey_status")
            .then(setHotkey)
            .catch(() => undefined);

        const unListenFns: Array<() => void> = [];
        let disposed = false;

        const register = async <T,>(event: string, cb: (payload: T) => void) => {
            const unListen = await win.listen<T>(event, (e) => cb(e.payload));
            if (disposed) unListen();
            else unListenFns.push(unListen);
        };

        void register<string>("capture-stage", (stage) => {
            if (stage === "capturing") {
                updatePhase("capturing");
                setStatusDetail("Drag a rectangle around text (Esc to cancel)");
            } else if (stage === "extracting") {
                updatePhase("extracting");
                setStatusDetail("Running OCR on the selected region…");
            }
        });

        void register<AppSettings>("settings-changed", (next) => {
            setSettings(next);
        });

        void register<HotkeyStatus>("hotkey-status", (status) => {
            setHotkey(status);
        });

        return () => {
            disposed = true;
            for (const fn of unListenFns) fn();
        };
    }, [updatePhase]);

    useEffect(() => {
        refreshLibrary();
        if (isMini) return;
        let disposed = false;
        let unListen: (() => void) | null = null;
        getCurrentWindow()
            .listen<{ percent: number }>("export-progress", (e) => {
                if (!disposed) setExportProgress(Math.max(0, Math.min(100, Math.round(e.payload.percent))));
            })
            .then((fn) => {
                if (disposed) fn();
                else unListen = fn;
            });
        return () => {
            disposed = true;
            if (unListen) unListen();
        };
    }, [isMini, refreshLibrary]);

    useEffect(() => {
        if (isMini || !settings?.suggestLanguageVoice || text.trim().length < 20 || !currentVoiceKey) {
            setLanguageSuggestion(null);
            return;
        }
        let disposed = false;
        const timer = window.setTimeout(() => {
            void invoke<LanguageGuess>("suggest_language", { text })
                .then((guess) => {
                    if (disposed) return;
                    setLanguageSuggestion(guess.reliable && guess.suggestedVoice && guess.suggestedVoice !== currentVoiceKey ? guess : null);
                })
                .catch(() => undefined);
        }, 700);
        return () => {
            disposed = true;
            window.clearTimeout(timer);
        };
    }, [currentVoiceKey, isMini, settings?.suggestLanguageVoice, text]);

    useEffect(() => {
        const current = currentIndex >= 0 && currentIndex < tracks.length ? tracks[currentIndex] : null;
        const voiceKey = current?.voiceKey ?? currentVoiceKey;
        if (!current || !voiceKey) {
            setActiveHash("");
            return;
        }
        let disposed = false;
        void computeContentHash(current.text, voiceKey).then((hash) => {
            if (!disposed) setActiveHash(hash);
        });
        return () => {
            disposed = true;
        };
    }, [currentIndex, currentVoiceKey, tracks]);

    useEffect(() => {
        return () => flushPosition();
    }, [flushPosition]);

    // Mini popup window: pull payloads pushed by the background capture flow.
    useEffect(() => {
        if (!isMini) return;
        const win = getCurrentWindow();
        let disposed = false;
        let unListen: (() => void) | null = null;

        const consumeMiniPayload = async () => {
            try {
                const payload = await invoke<MiniPayload | null>("take_mini_payload");
                if (!payload || disposed) return;
                if (payload.error) {
                    ++generationTokenRef.current;
                    playerRef.current?.stop();
                    setErrorMessage(payload.error);
                    updatePhase("error");
                    setStatusDetail("Screen reading failed");
                    refreshSystemStatus();
                } else if (payload.text) {
                    setErrorMessage(null);
                    setText(payload.text);
                    const isSel = payload.source === "selection";
                    setSourceLabel(isSel ? "Selected text" : "Screen OCR — mini player");
                    if (payload.autoRead) {
                        await startReading(payload.text, isSel ? "selection" : "screen");
                    } else {
                        updatePhase("idle");
                        setStatusDetail("Review text or press Read");
                    }
                }
            } catch {
                // Ignore transient IPC errors during teardown.
            }
        };

        void consumeMiniPayload();
        win.listen("mini-payload", () => void consumeMiniPayload()).then((fn) => {
            if (disposed) fn();
            else unListen = fn;
        });

        return () => {
            disposed = true;
            if (unListen) unListen();
        };
    }, [isMini, refreshSystemStatus, startReading, updatePhase]);

    // Full main window: payloads forwarded from mini popup and stop-playback on global capture.
    useEffect(() => {
        if (isMini) return;
        const win = getCurrentWindow();
        let disposed = false;
        const unListeners: Array<() => void> = [];

        const consumeFullPayload = async () => {
            try {
                const payload = await invoke<FullPayload | null>("take_full_payload");
                if (!payload || disposed) return;
                setErrorMessage(null);
                setText(payload.text);
                setSourceLabel("Passage from mini player");
                if (payload.autoRead) {
                    await startReading(payload.text, "typed");
                } else {
                    if (phaseRef.current === "error") updatePhase("idle");
                    setStatusDetail("Ready to read");
                }
            } catch {
                // ignore
            }
        };

        void consumeFullPayload();
        win.listen("full-payload", () => void consumeFullPayload()).then((fn) => {
            if (disposed) fn();
            else unListeners.push(fn);
        });
        win.listen("stop-playback", () => {
            ++generationTokenRef.current;
            ++captureTokenRef.current;
            playerRef.current?.stop();
            if (phaseRef.current !== "error") {
                updatePhase("idle");
                setStatusDetail("Playback stopped");
            }
        }).then((fn) => {
            if (disposed) fn();
            else unListeners.push(fn);
        });

        return () => {
            disposed = true;
            for (const fn of unListeners) fn();
        };
    }, [isMini, startReading, updatePhase]);

    const cancelBusyWork = useCallback(() => {
        const current = phaseRef.current;
        if (current === "capturing" || current === "extracting") {
            ++captureTokenRef.current;
            void invoke("cancel_job", { kind: "capture" }).catch(() => undefined);
            updatePhase("idle");
            setStatusDetail("Screen selection cancelled");
            showNotice("Screen selection cancelled — nothing was changed.");
        } else if (current === "generating") {
            ++generationTokenRef.current;
            void invoke("cancel_job", { kind: "tts" }).catch(() => undefined);
            updatePhase("idle");
            setStatusDetail("Speech generation cancelled");
        }
    }, [showNotice, updatePhase]);

    const stopEverything = useCallback(() => {
        ++generationTokenRef.current;
        ++captureTokenRef.current;
        pdfContinuousRef.current = false;
        setPdfContinuous(false);
        void invoke("cancel_job", { kind: "tts" }).catch(() => undefined);
        void invoke("cancel_job", { kind: "capture" }).catch(() => undefined);
        void invoke("cancel_job", { kind: "preview" }).catch(() => undefined);
        playerRef.current?.stop();
        updatePhase("idle");
        setStatusDetail("Playback stopped");
    }, [updatePhase]);

    const handleSelectTrack = useCallback(
        (index: number) => {
            const target = tracksRef.current[index];
            if (!target) return;
            flushPosition();
            setCurrentIndex(index);
            setText(target.text);
            setSourceLabel("Session passage");
            setErrorMessage(null);
        },
        [flushPosition],
    );

    const pushTrack = useCallback(
        (track: SessionTrack) => {
            flushPosition();
            const existing = tracksRef.current;
            const nextTracks = [...existing, track];
            while (nextTracks.length > 20) {
                const removed = nextTracks.shift();
                if (removed) URL.revokeObjectURL(removed.src);
            }
            tracksRef.current = nextTracks;
            setTracks(nextTracks);
            setCurrentIndex(nextTracks.length - 1);
            setText(track.text);
            setErrorMessage(null);
            refreshLibrary();
        },
        [flushPosition, refreshLibrary],
    );

    const openHistoryEntry = useCallback(
        async (id: string) => {
            try {
                const entry = await invoke<HistoryEntryDetail>("get_history_entry", { id });
                ++generationTokenRef.current;
                playerRef.current?.stop();
                void invoke("cancel_job", { kind: "tts" }).catch(() => undefined);
                if (entry.audioPath) {
                    try {
                        const audioData = await invoke<ArrayBuffer>("read_passage_wav", { audioPath: entry.audioPath });
                        const bytes = audioData instanceof ArrayBuffer ? new Uint8Array(audioData) : new Uint8Array(audioData as unknown as ArrayBuffer);
                        if (bytes.byteLength > 0) {
                            const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
                            pushTrack({
                                id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                                title: entry.title,
                                subtitle: `${entry.source} · paused at ${formatTime(entry.positionSec)}`,
                                src: blobUrl,
                                text: entry.text,
                                audioPath: entry.audioPath,
                                voiceKey: entry.voiceKey,
                                segments: entry.segments,
                                source: "history",
                                historyId: entry.id,
                                pdfPath: entry.pdfPath ?? undefined,
                                pdfPage: entry.pdfPage ?? undefined,
                                startPaused: true,
                                startPositionSec: entry.positionSec,
                            });
                            setSourceLabel("History");
                            updatePhase("paused");
                            setStatusDetail("Paused at saved position");
                            setResumeSession(null);
                            return;
                        }
                    } catch {
                        // Regenerate if the cached WAV is no longer available.
                    }
                }
                setText(entry.text);
                setSourceLabel("History");
                setResumeSession(null);
                await startReading(entry.text, {
                    origin: "history",
                    historyId: entry.id,
                    positionSec: entry.positionSec,
                    title: entry.title,
                    pdfPath: entry.pdfPath ?? undefined,
                    pdfPage: entry.pdfPage ?? undefined,
                    startPaused: true,
                });
            } catch (err) {
                showNotice(`Could not open history entry: ${parseError(err).message}`);
            }
        },
        [pushTrack, showNotice, startReading, updatePhase],
    );

    const openBookmark = useCallback(
        async (id: string) => {
            try {
                const bookmark = await invoke<BookmarkDetail>("get_bookmark", { id });
                setText(bookmark.text);
                setSourceLabel("Bookmark");
                await startReading(bookmark.text, {
                    origin: "history",
                    positionSec: bookmark.positionSec,
                    title: bookmark.label,
                    pdfPath: bookmark.pdfPath ?? undefined,
                    pdfPage: bookmark.pdfPage ?? undefined,
                    startPaused: true,
                });
            } catch (err) {
                showNotice(`Could not open bookmark: ${parseError(err).message}`);
            }
        },
        [showNotice, startReading],
    );

    const toggleFavorite = useCallback(
        async (id: string) => {
            try {
                await invoke("toggle_history_favorite", { id });
                refreshLibrary();
            } catch (err) {
                showNotice(`Could not update favorite: ${parseError(err).message}`);
            }
        },
        [refreshLibrary, showNotice],
    );

    const deleteHistory = useCallback(
        async (id: string) => {
            try {
                await invoke("delete_history_entry", { id });
                if (tracksRef.current[currentIndexRef.current]?.historyId === id) {
                    tracksRef.current = tracksRef.current.map((t) => (t.historyId === id ? { ...t, historyId: undefined } : t));
                    setTracks(tracksRef.current);
                }
                refreshLibrary();
            } catch (err) {
                showNotice(`Could not delete history entry: ${parseError(err).message}`);
            }
        },
        [refreshLibrary, showNotice],
    );

    const clearHistory = useCallback(
        async (includeFavorites: boolean) => {
            try {
                await invoke("clear_history", { includeFavorites });
                tracksRef.current = tracksRef.current.map((t) => ({ ...t, historyId: undefined }));
                setTracks(tracksRef.current);
                refreshLibrary();
            } catch (err) {
                showNotice(`Could not clear history: ${parseError(err).message}`);
            }
        },
        [refreshLibrary, showNotice],
    );

    const deleteBookmark = useCallback(
        async (id: string) => {
            try {
                await invoke("delete_bookmark", { id });
                refreshLibrary();
            } catch (err) {
                showNotice(`Could not delete bookmark: ${parseError(err).message}`);
            }
        },
        [refreshLibrary, showNotice],
    );

    const addBookmark = useCallback(async () => {
        const current = tracksRef.current[currentIndexRef.current];
        if (!current) return;
        const sentenceIndex = Math.max(0, posStateRef.current.sentenceIndex);
        const seg = current.segments?.[sentenceIndex];
        const label = seg ? current.text.slice(seg.charStart, seg.charEnd).trim().slice(0, 100) || current.title : current.title;
        try {
            await invoke("add_bookmark", {
                label,
                text: current.text,
                sentenceIndex,
                positionSec: Math.max(0, posStateRef.current.positionSec),
                charOffset: seg?.charStart ?? 0,
                voiceKey: current.voiceKey ?? currentVoiceKey,
                source: current.source ?? "typed",
                audioPath: current.audioPath ?? null,
                pdfPath: current.pdfPath ?? null,
                pdfPage: current.pdfPage ?? null,
            });
            showNotice("Bookmark saved.");
            refreshLibrary();
        } catch (err) {
            showNotice(`Could not save bookmark: ${parseError(err).message}`);
        }
    }, [currentVoiceKey, refreshLibrary, showNotice]);

    const importPdf = useCallback(async () => {
        try {
            const picked = await invoke<string | null>("pick_pdf_path");
            if (!picked) return;
            updatePhase("extracting");
            setStatusDetail("Importing PDF…");
            const info = await invoke<PdfInfo>("import_pdf", { path: picked });
            const pageData = await invoke<PdfPageText>("read_pdf_page", { pathOrKey: info.key, page: 1 });
            setPdfInfo(info);
            setPdfPage(1);
            setText(pageData.text);
            setSourceLabel(`PDF · ${pageData.title} p.1`);
            setStatusDetail(`Page 1 of ${info.totalPages} ready`);
            updatePhase(pageData.text.trim() ? "idle" : "error");
            if (!pageData.text.trim()) setErrorMessage("This PDF appears to be scanned and OCR is unavailable.");
        } catch (err) {
            const info = parseError(err);
            setErrorMessage(info.message);
            updatePhase("error");
            setStatusDetail("Could not import PDF");
        }
    }, [updatePhase]);

    const selectPdfPage = useCallback(
        async (page: number) => {
            if (!pdfInfo) return;
            try {
                const data = await invoke<PdfPageText>("read_pdf_page", { pathOrKey: pdfInfo.key, page });
                setPdfPage(data.page);
                setText(data.text);
                setSourceLabel(`PDF · ${data.title} p.${data.page}`);
                setStatusDetail(`Page ${data.page} of ${data.totalPages} ready`);
                if (phaseRef.current === "error") updatePhase("idle");
            } catch (err) {
                showNotice(`Could not read PDF page: ${parseError(err).message}`);
            }
        },
        [pdfInfo, showNotice, updatePhase],
    );

    const readPdfPage = useCallback(() => {
        if (!pdfInfo || !text.trim()) return;
        void startReading(text, {
            origin: "pdf",
            title: `${pdfInfo.title} · p.${pdfPage}`,
            pdfPath: pdfInfo.path,
            pdfPage,
        });
    }, [pdfInfo, pdfPage, startReading, text]);

    const togglePdfContinuous = useCallback(() => {
        const next = !pdfContinuousRef.current;
        setPdfContinuous(next);
        pdfContinuousRef.current = next;
        if (!next || !pdfInfo) return;
        void (async () => {
            for (let page = pdfPage; page <= pdfInfo.totalPages && pdfContinuousRef.current; page++) {
                const data = await invoke<PdfPageText>("read_pdf_page", { pathOrKey: pdfInfo.key, page });
                setPdfPage(data.page);
                setText(data.text);
                if (!data.text.trim()) continue;
                await startReading(data.text, {
                    origin: "pdf",
                    title: `${pdfInfo.title} · p.${data.page}`,
                    pdfPath: pdfInfo.path,
                    pdfPage: data.page,
                });
                if (!pdfContinuousRef.current || phaseRef.current === "paused") break;
                await new Promise<void>((resolve) => {
                    const check = window.setInterval(() => {
                        if (phaseRef.current !== "playing" && phaseRef.current !== "generating") {
                            window.clearInterval(check);
                            resolve();
                        }
                    }, 250);
                });
            }
            pdfContinuousRef.current = false;
            setPdfContinuous(false);
        })().catch((err) => {
            pdfContinuousRef.current = false;
            setPdfContinuous(false);
            showNotice(`PDF reading stopped: ${parseError(err).message}`);
        });
    }, [pdfInfo, pdfPage, showNotice, startReading]);

    const exportMp3 = useCallback(async () => {
        const current = tracksRef.current[currentIndexRef.current];
        if (!current?.audioPath || exportProgress !== null) return;
        setExportProgress(0);
        try {
            await invoke<string>("save_audio_mp3", { audioPath: current.audioPath, title: current.title });
            showNotice("MP3 saved to Downloads.");
        } catch (err) {
            showNotice(`MP3 export failed: ${parseError(err).message}`);
        } finally {
            setExportProgress(null);
        }
    }, [exportProgress, showNotice]);

    const previewVoice = useCallback(
        async (voiceKey: string) => {
            try {
                const info = await invoke<{ audioPath: string }>("synthesize_preview", { voiceKey });
                const audioData = await invoke<ArrayBuffer>("read_passage_wav", { audioPath: info.audioPath });
                const bytes = audioData instanceof ArrayBuffer ? new Uint8Array(audioData) : new Uint8Array(audioData as unknown as ArrayBuffer);
                const url = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
                const audio = new Audio(url);
                audio.onended = () => URL.revokeObjectURL(url);
                await audio.play();
            } catch (err) {
                showNotice(`Voice preview failed: ${parseError(err).message}`);
            }
        },
        [showNotice],
    );

    // In-app keyboard shortcuts.
    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (settingsOpenRef.current) return;
            if (e.key === "Escape") {
                const current = phaseRef.current;
                if (current === "capturing" || current === "extracting" || current === "generating") {
                    e.preventDefault();
                    cancelBusyWork();
                } else if (current === "playing" || current === "paused") {
                    e.preventDefault();
                    stopEverything();
                }
                return;
            }
            if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) {
                e.preventDefault();
                void startReading(text, "typed");
                return;
            }
            if (e.key === " " && !e.ctrlKey && !e.altKey && !e.metaKey && !e.shiftKey) {
                const target = e.target as HTMLElement | null;
                const tag = target?.tagName ?? "";
                const interactive = tag === "TEXTAREA" || tag === "INPUT" || tag === "BUTTON" || tag === "SELECT" || target?.getAttribute("role") === "slider";
                if (!interactive) {
                    e.preventDefault();
                    playerRef.current?.togglePlay();
                }
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [cancelBusyWork, startReading, stopEverything, text]);

    // Revoke blob URLs on unmount.
    useEffect(() => {
        return () => {
            for (const t of tracksRef.current) {
                URL.revokeObjectURL(t.src);
            }
        };
    }, []);

    const isBusy = phase === "capturing" || phase === "extracting" || phase === "generating";
    const shortcutDisplay = hotkey?.shortcut || settings?.captureShortcut || "Ctrl+Shift+R";

    const savePreferences = useCallback(
        (patch: Partial<AppSettings>): Promise<boolean> => {
            const operation = saveQueueRef.current.then(async () => {
                const current = settingsRef.current;
                if (!current) return false;
                try {
                    const saved = await invoke<AppSettings>("save_settings", { newSettings: { ...current, ...patch } });
                    settingsRef.current = saved;
                    setSettings(saved);
                    return true;
                } catch (err) {
                    showNotice(`Could not save settings: ${parseError(err).message}`);
                    return false;
                }
            });
            saveQueueRef.current = operation;
            return operation;
        },
        [showNotice],
    );

    const applyLanguageVoice = useCallback(
        (voiceKey: string) => {
            if (voiceKey.startsWith("kokoro:")) {
                const id = Number(voiceKey.slice(7));
                if (Number.isFinite(id)) void savePreferences({ speechEngine: "kokoro", kokoroSpeaker: id });
            } else if (voiceKey.startsWith("piper:")) {
                void savePreferences({ speechEngine: "piper", modelPath: voiceKey.slice(6) });
            }
            setLanguageSuggestion(null);
        },
        [savePreferences],
    );

    const closeCard = useCallback(async () => {
        playerRef.current?.stop();
        try {
            if (isMini) await invoke("close_mini_popup");
            else await getCurrentWindow().hide();
        } catch {
            showNotice("Could not close the window.");
        }
    }, [isMini, showNotice]);

    const activeTrack = currentIndex >= 0 && currentIndex < tracks.length ? tracks[currentIndex] : null;
    const isBookmarked = !!activeHash && bookmarks.some((b) => b.contentHash === activeHash && b.sentenceIndex === activeSentenceIndex);

    return (
        <div className="w-full bg-transparent p-5 text-[#f5f5f3] select-none" data-phase={phase} data-mode={isMini ? "mini" : "card"} data-source={sourceLabel} data-status-detail={statusDetail}>
            <div ref={miniContentRef} className="w-full" data-part="card-content">
                {(errorMessage || notice || (deps && !deps.allReady)) && (
                    <div
                        className="mb-3 flex items-center justify-between gap-2 rounded-2xl bg-[#1b1b1b] px-3 py-2 text-xs text-[#f3f3f1] shadow-[0_14px_28px_-10px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.08)] ring-1 ring-white/8"
                        role="status"
                    >
                        <span className="flex min-w-0 items-center gap-2">
                            {errorMessage && <AlertCircle size={14} className="shrink-0 text-[#eb5f2f]" />}
                            <span className="line-clamp-3">{errorMessage || notice || "Speech or capture dependencies need attention."}</span>
                        </span>
                        {(errorMessage || notice) && (
                            <Tooltip>
                                <TooltipTrigger
                                    render={
                                        <Button
                                            variant="ghost"
                                            size="icon-xs"
                                            className="text-[#a8a8a2] hover:bg-white/8 hover:text-white"
                                            aria-label="Dismiss message"
                                            onClick={() => {
                                                setErrorMessage(null);
                                                setNotice(null);
                                            }}
                                        >
                                            <X />
                                        </Button>
                                    }
                                />
                                <TooltipContent side="bottom" align="end">
                                    Dismiss
                                </TooltipContent>
                            </Tooltip>
                        )}
                    </div>
                )}
                <AudioPlayer
                    ref={playerRef}
                    tracks={tracks}
                    currentIndex={currentIndex}
                    onSelectTrack={handleSelectTrack}
                    defaultSpeed={settings?.speechSpeed ?? 1}
                    onSpeedChange={(speechSpeed) => void savePreferences({ speechSpeed })}
                    onPlaybackActivity={handlePlaybackActivity}
                    onPositionChange={handlePositionChange}
                    statusLabel={PHASE_LABELS[phase]}
                    text={text}
                    onTextChange={handleTextChange}
                    onReadText={(value) => void startReading(value, "typed")}
                    onReadSelection={() => void handleReadSelection()}
                    onCaptureScreen={isMini ? handleMiniCapture : () => void handleScreenRead("button")}
                    isBusy={isBusy}
                    onCancelBusy={cancelBusyWork}
                    compact
                    textOpen={miniTextOpen}
                    onTextOpenChange={setMiniTextOpen}
                    exportProgress={exportProgress}
                    onExportMp3={() => void exportMp3()}
                    languageSuggestion={languageSuggestion}
                    onApplyLanguageVoice={applyLanguageVoice}
                    onDismissLanguageSuggestion={() => setLanguageSuggestion(null)}
                    library={
                        isMini
                            ? undefined
                            : {
                                  open: libraryOpen,
                                  onOpenChange: setLibraryOpen,
                                  tab: libraryTab,
                                  onTabChange: setLibraryTab,
                                  history,
                                  bookmarks,
                                  activeEntryId: activeTrack?.historyId,
                                  activeSentenceIndex,
                                  bookmarked: isBookmarked,
                                  onOpenHistory: (id) => void openHistoryEntry(id),
                                  onDeleteHistory: (id) => void deleteHistory(id),
                                  onClearHistory: (includeFavorites) => void clearHistory(includeFavorites),
                                  onToggleFavorite: (id) => void toggleFavorite(id),
                                  onOpenBookmark: (id) => void openBookmark(id),
                                  onDeleteBookmark: (id) => void deleteBookmark(id),
                                  onAddBookmark: () => void addBookmark(),
                              }
                    }
                    pdf={
                        isMini
                            ? undefined
                            : {
                                  info: pdfInfo,
                                  page: pdfPage,
                                  continuous: pdfContinuous,
                                  onImport: () => void importPdf(),
                                  onSelectPage: (page) => void selectPdfPage(page),
                                  onReadPage: readPdfPage,
                                  onToggleContinuous: togglePdfContinuous,
                              }
                    }
                    toolbar={
                        <>
                            {!isMini && resumeSession && (
                                <div
                                    className="mb-3 flex items-center gap-2 rounded-2xl bg-[#1b1b1b] px-3 py-2 text-xs text-[#f3f3f1] shadow-[0_14px_28px_-10px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.08)] ring-1 ring-white/8"
                                    data-part="resume-banner"
                                >
                                    <span className="min-w-0 flex-1 truncate">
                                        Resume “{resumeSession.entry.title}” at {formatTime(resumeSession.session.positionSec)}
                                    </span>
                                    <Button variant="default" size="xs" className="shrink-0 rounded-full px-3" onClick={() => void openHistoryEntry(resumeSession.session.entryId)}>
                                        Resume
                                    </Button>
                                    <Button variant="ghost" size="icon-xs" className="shrink-0 text-[#9a9a94]" onClick={() => setResumeSession(null)} aria-label="Dismiss resume banner">
                                        <X />
                                    </Button>
                                </div>
                            )}
                            <div className="mb-3 grid grid-cols-[minmax(0,1fr)_minmax(0,15rem)_auto] items-center gap-3">
                                <div className="flex min-w-0 items-center gap-2" data-tauri-drag-region title={statusDetail}>
                                    <span className="inline-flex h-6 w-6 items-center justify-center rounded-lg bg-[linear-gradient(180deg,#3a3a3a_0%,#242424_100%)] shadow-[0_6px_12px_-4px_rgba(0,0,0,0.7),inset_0_1px_0_rgba(255,255,255,0.16)] ring-1 ring-white/8">
                                        <span className="flex items-end gap-0.5">
                                            <span className="h-1.5 w-0.5 rounded-full bg-[#eb5f2f]" />
                                            <span className="h-2.5 w-0.5 rounded-full bg-[#eb5f2f]" />
                                            <span className="h-1.75 w-0.5 rounded-full bg-[#eb5f2f]" />
                                        </span>
                                    </span>
                                    <span className="truncate text-xs font-semibold tracking-[0.01em] text-[#d8d8d2]">Voltex</span>
                                </div>
                                <div className="min-w-0">{settings && <VoiceSelector settings={settings} voices={voices} onChange={(patch) => void savePreferences(patch)} />}</div>
                                <div className="flex shrink-0 items-center gap-2">
                                    <Tooltip>
                                        <TooltipTrigger
                                            render={
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    className="bg-[linear-gradient(180deg,#353535_0%,#262626_100%)] text-[#d4d4ce] shadow-[0_6px_14px_-4px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.14),inset_0_-1px_2px_rgba(0,0,0,0.4)] ring-1 ring-white/8 hover:bg-[linear-gradient(180deg,#3d3d3d_0%,#2c2c2c_100%)] hover:text-white"
                                                    aria-label="Read from screen"
                                                    disabled={phase === "capturing" || phase === "extracting"}
                                                    onClick={isMini ? handleMiniCapture : () => void handleScreenRead("button")}
                                                >
                                                    <ScanText />
                                                </Button>
                                            }
                                        />
                                        <TooltipContent side="bottom">
                                            Read from screen <kbd>OCR</kbd>
                                        </TooltipContent>
                                    </Tooltip>
                                    <Tooltip>
                                        <TooltipTrigger
                                            render={
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    className="bg-[linear-gradient(180deg,#353535_0%,#262626_100%)] text-[#d4d4ce] shadow-[0_6px_14px_-4px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.14),inset_0_-1px_2px_rgba(0,0,0,0.4)] ring-1 ring-white/8 hover:bg-[linear-gradient(180deg,#3d3d3d_0%,#2c2c2c_100%)] hover:text-white"
                                                    aria-label="Read selection"
                                                    disabled={phase === "capturing" || phase === "extracting"}
                                                    onClick={() => void handleReadSelection()}
                                                >
                                                    <Highlighter />
                                                </Button>
                                            }
                                        />
                                        <TooltipContent side="bottom">
                                            Read selection <kbd>{shortcutDisplay}</kbd>
                                        </TooltipContent>
                                    </Tooltip>
                                    <Tooltip>
                                        <TooltipTrigger
                                            render={
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    className="bg-[linear-gradient(180deg,#353535_0%,#262626_100%)] text-[#d4d4ce] shadow-[0_6px_14px_-4px_rgba(0,0,0,0.55),inset_0_1px_0_rgba(255,255,255,0.14),inset_0_-1px_2px_rgba(0,0,0,0.4)] ring-1 ring-white/8 hover:bg-[linear-gradient(180deg,#3d3d3d_0%,#2c2c2c_100%)] hover:text-white"
                                                    aria-label="Settings"
                                                    aria-expanded={settingsOpen}
                                                    onClick={() => setSettingsOpen((open) => !open)}
                                                >
                                                    <Settings2 />
                                                </Button>
                                            }
                                        />
                                        <TooltipContent side="bottom">{hotkey?.message ?? "Settings"}</TooltipContent>
                                    </Tooltip>
                                    <Tooltip>
                                        <TooltipTrigger
                                            render={
                                                <Button
                                                    variant="ghost"
                                                    size="icon"
                                                    className="text-[#9a9a94] hover:bg-white/6 hover:text-white"
                                                    aria-label="Close window"
                                                    onClick={() => void closeCard()}
                                                >
                                                    <X />
                                                </Button>
                                            }
                                        />
                                        <TooltipContent side="bottom" align="end">
                                            {isMini ? "Close" : "Hide window"}
                                        </TooltipContent>
                                    </Tooltip>
                                </div>
                            </div>
                        </>
                    }
                    settingsPanel={
                        settingsOpen && settings ? (
                            <SettingsDialog
                                initialSettings={settings}
                                onClose={() => setSettingsOpen(false)}
                                onSave={savePreferences}
                                voices={voices}
                                rules={rules}
                                onRulesChange={setRules}
                                onPreviewVoice={previewVoice}
                            />
                        ) : null
                    }
                />
            </div>
        </div>
    );
}

export default App;
