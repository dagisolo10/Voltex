import AudioPlayer, { type AudioPlayerHandle, type PlaybackActivity, type PlayerTrack } from "@/components/player/audio-player";
import SettingsDialog, { type AppSettings, type DependenciesReport, type HotkeyStatus } from "@/components/settings-dialog";
import { makePassageTitle } from "@/lib/format";
import { DARK_PILL_BTN_CLASS, DARK_PILL_BTN_STYLE, DARK_PILL_STYLE, RAISED_LIGHT_BTN_CLASS } from "@/lib/surface-styles";
import { invoke } from "@tauri-apps/api/core";
import { getCurrentWindow } from "@tauri-apps/api/window";
import { AlertCircle, Highlighter, Loader2, Maximize2, ScanText, SlidersHorizontal, X } from "lucide-react";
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

const STATE_DOT_COLORS: Record<AppPhase, string> = {
    idle: "#9a9a94",
    capturing: "#eb5f2f",
    extracting: "#eb5f2f",
    generating: "#eb5f2f",
    playing: "#eb5f2f",
    paused: "#e5b454",
    error: "#ff5f56",
};

function LogoMark({ small = false }: { small?: boolean }) {
    const size = small ? 20 : 38;
    return (
        <div
            className={`flex ${small ? "size-5 rounded-[6px]" : "size-[38px] rounded-[13px]"} shrink-0 items-center justify-center bg-[linear-gradient(180deg,#ffffff_0%,#ededE8_100%)] ring-1 ring-black/5 ${
                small ? "shadow-[0_2px_5px_rgba(0,0,0,0.3),inset_0_1px_0_#ffffff]" : "shadow-[0_10px_22px_-6px_rgba(0,0,0,0.6),0_3px_8px_rgba(0,0,0,0.3),inset_0_1.5px_0_#ffffff]"
            }`}
        >
            <svg width={size * 0.64} height={size * 0.64} viewBox="0 0 24 24" aria-hidden="true">
                <g stroke="#eb5f2f" strokeWidth="2.4" strokeLinecap="round">
                    <path d="M4 10v4" />
                    <path d="M8 6.5v11" />
                    <path d="M12 4v16" />
                    <path d="M16 7.5v9" />
                    <path d="M20 10.5v3" />
                </g>
            </svg>
        </div>
    );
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

    const playerRef = useRef<AudioPlayerHandle | null>(null);
    const miniContentRef = useRef<HTMLDivElement | null>(null);
    const phaseRef = useRef<AppPhase>("idle");
    const tracksRef = useRef<SessionTrack[]>(tracks);
    tracksRef.current = tracks;
    const settingsRef = useRef<AppSettings | null>(settings);
    settingsRef.current = settings;
    const generationTokenRef = useRef(0);
    const captureTokenRef = useRef(0);
    const noticeTimerRef = useRef<number | null>(null);
    const settingsOpenRef = useRef(false);
    settingsOpenRef.current = settingsOpen;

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
        if (!isMini) return;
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
                        await invoke("resize_mini_popup", { height, viewportHeight: window.innerHeight });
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
                // Measure the content itself, never the viewport. The wrapper has
                // 10px of padding on each edge.
                pending = Math.ceil(el.getBoundingClientRect().height + 20);
                if (pending > 20) void flush();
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

    const startReading = useCallback(
        async (sourceText: string, origin: "typed" | "screen" | "selection") => {
            if (sourceText.trim().length === 0) {
                updatePhase("error");
                setErrorMessage("Please enter or capture some text to read first.");
                setStatusDetail("Waiting for text to read");
                void invoke("send_notification", {
                    title: "Input needed",
                    body: "Enter text or select a screen region for Reading Assistant to read.",
                }).catch(() => undefined);
                return;
            }

            const token = ++generationTokenRef.current;
            updatePhase("generating");
            setErrorMessage(null);
            setStatusDetail("Generating speech with Piper…");
            playerRef.current?.stop();
            void invoke("cancel_job", { kind: "tts" }).catch(() => undefined);

            try {
                const audioData = await invoke<ArrayBuffer>("synthesize_speech", {
                    text: sourceText,
                    origin: origin === "typed" ? null : origin,
                });
                if (token !== generationTokenRef.current) return;

                const bytes = audioData instanceof ArrayBuffer ? new Uint8Array(audioData) : new Uint8Array(audioData as unknown as ArrayBuffer);
                if (bytes.byteLength === 0) {
                    throw new Error("Piper returned an empty audio file.");
                }
                const blobUrl = URL.createObjectURL(new Blob([bytes], { type: "audio/wav" }));
                const newTrack: SessionTrack = {
                    id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
                    title: makePassageTitle(sourceText, isMini ? 28 : 36),
                    subtitle: shortVoiceSubtitle(settingsRef.current?.modelPath),
                    src: blobUrl,
                    text: sourceText,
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
                setStatusDetail("Starting playback…");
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
        [isMini, refreshSystemStatus, updatePhase],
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
        void invoke("cancel_job", { kind: "tts" }).catch(() => undefined);
        void invoke("cancel_job", { kind: "capture" }).catch(() => undefined);
        playerRef.current?.stop();
        updatePhase("idle");
        setStatusDetail("Playback stopped");
    }, [updatePhase]);

    const handleSelectTrack = useCallback((index: number) => {
        const target = tracksRef.current[index];
        if (!target) return;
        setCurrentIndex(index);
        setText(target.text);
        setSourceLabel("Session passage");
        setErrorMessage(null);
    }, []);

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

    const openFullAppFromMini = useCallback(async () => {
        try {
            await invoke("open_full_app", {
                text: text.trim().length > 0 ? text : null,
                autoRead: phaseRef.current === "playing",
            });
        } catch (err) {
            showNotice(`Could not open full app: ${parseError(err).message}`);
        }
    }, [showNotice, text]);

    const closeMiniPopup = useCallback(async () => {
        try {
            playerRef.current?.stop();
            await invoke("close_mini_popup");
        } catch {
            try {
                await getCurrentWindow().close();
            } catch {
                // ignore
            }
        }
    }, []);

    if (isMini) {
        return (
            <div
                className="w-full bg-[#0b0b0c] p-2.5 text-[#262626] select-none"
                data-phase={phase}
                data-mode="mini"
                data-source={sourceLabel}
                data-status-detail={statusDetail}
            >
                <div ref={miniContentRef} className="flex w-full shrink-0 flex-col gap-2" data-part="mini-content">
                    {/* Slim dark remote-control strip (drag handle + minimal icon actions) */}
                    <div className="flex h-8 shrink-0 cursor-default items-center justify-between gap-2 rounded-full px-2.5" style={DARK_PILL_STYLE} data-tauri-drag-region data-part="mini-toolbar">
                        <div className="flex min-w-0 items-center gap-2" data-tauri-drag-region title={statusDetail}>
                            <span data-tauri-drag-region>
                                <LogoMark small />
                            </span>
                            <span className="text-[11px] font-semibold tracking-tight text-[#f0f0ee]" data-tauri-drag-region>
                                Reading Assistant
                            </span>
                            <span className="text-[10px] font-medium text-[#8d8d88] tabular-nums" data-tauri-drag-region>
                                {shortcutDisplay}
                            </span>
                        </div>

                        <div className="flex shrink-0 items-center gap-1">
                            <button
                                type="button"
                                onClick={handleMiniCapture}
                                disabled={phase === "capturing" || phase === "extracting"}
                                className="flex size-6 cursor-pointer items-center justify-center rounded-full text-[#e8e8e5] transition-all hover:bg-white/15 hover:text-white active:scale-95 disabled:opacity-35"
                                title={`Capture screen region (OCR) — ${shortcutDisplay}`}
                                aria-label="Capture screen region"
                                data-action="mini-capture"
                            >
                                <ScanText size={13} strokeWidth={2.1} />
                            </button>
                            <button
                                type="button"
                                onClick={() => void handleReadSelection()}
                                disabled={phase === "capturing" || phase === "extracting"}
                                className="flex size-6 cursor-pointer items-center justify-center rounded-full text-[#e8e8e5] transition-all hover:bg-white/15 hover:text-white active:scale-95 disabled:opacity-35"
                                title="Read highlighted text without copying"
                                aria-label="Read selection"
                                data-action="mini-selection"
                            >
                                <Highlighter size={13} strokeWidth={2.1} />
                            </button>
                            <button
                                type="button"
                                onClick={() => void openFullAppFromMini()}
                                className="flex size-6 cursor-pointer items-center justify-center rounded-full text-[#e8e8e5] transition-all hover:bg-white/15 hover:text-white active:scale-95"
                                title="Open full app (independent window)"
                                aria-label="Open full app"
                                data-action="mini-open-full"
                            >
                                <Maximize2 size={12} strokeWidth={2.2} />
                            </button>
                            <button
                                type="button"
                                onClick={() => void closeMiniPopup()}
                                className="flex size-6 cursor-pointer items-center justify-center rounded-full text-[#bdbdb8] transition-all hover:bg-white/15 hover:text-white active:scale-95"
                                title="Dismiss popup (app keeps running in background)"
                                aria-label="Close mini player"
                                data-action="mini-close"
                            >
                                <X size={14} strokeWidth={2.2} />
                            </button>
                        </div>
                    </div>

                    {errorMessage && (
                        <div
                            className="flex shrink-0 items-start justify-between gap-2 rounded-2xl bg-[#fff3ef] px-3 py-2 text-[11px] leading-snug text-[#b0341f] ring-1 ring-[#eb5f2f]/25"
                            style={{ boxShadow: "0 8px 18px -6px rgba(0,0,0,0.45), inset 0 1px 0 #ffffff" }}
                            role="alert"
                        >
                            <div className="flex min-w-0 items-start gap-1.5">
                                <AlertCircle size={13} className="mt-0.5 shrink-0 text-[#e5531f]" />
                                <span className="line-clamp-3" title={errorMessage}>
                                    {errorMessage}
                                </span>
                            </div>
                            <button type="button" onClick={() => setErrorMessage(null)} className="shrink-0 cursor-pointer text-[#d0654c] hover:text-[#8c2412]" aria-label="Dismiss error">
                                <X size={12} />
                            </button>
                        </div>
                    )}

                    {!errorMessage && notice && (
                        <div className="flex shrink-0 items-center justify-between gap-2 rounded-full bg-[#fbfbf9] px-3 py-1.5 text-[11px] text-[#4c4c47] shadow-lg ring-1 ring-black/5" role="status">
                            <span className="truncate" title={notice}>
                                {notice}
                            </span>
                            <button type="button" onClick={() => setNotice(null)} className="shrink-0 cursor-pointer text-[#8a8a84] hover:text-[#222]" aria-label="Dismiss notice">
                                <X size={12} />
                            </button>
                        </div>
                    )}

                    <AudioPlayer
                        ref={playerRef}
                        tracks={tracks}
                        currentIndex={currentIndex}
                        onSelectTrack={handleSelectTrack}
                        defaultSpeed={settings?.speechSpeed ?? 1}
                        onPlaybackActivity={handlePlaybackActivity}
                        statusLabel={PHASE_LABELS[phase]}
                        text={text}
                        onTextChange={handleTextChange}
                        onReadText={(value) => void startReading(value, "typed")}
                        onReadSelection={() => void handleReadSelection()}
                        onCaptureScreen={handleMiniCapture}
                        isBusy={isBusy}
                        onCancelBusy={cancelBusyWork}
                        compact={true}
                        textOpen={miniTextOpen}
                        onTextOpenChange={setMiniTextOpen}
                    />
                </div>
            </div>
        );
    }

    return (
        <div
            className="flex h-screen w-screen flex-col overflow-hidden text-[#f5f5f3] select-none"
            style={{ background: "radial-gradient(ellipse at 50% 30%, #1c1c1f 0%, #111113 55%, #09090a 100%)" }}
            data-phase={phase}
            data-mode="full"
            data-source={sourceLabel}
            data-status-detail={statusDetail}
        >
            {/* Top bar */}
            <header className="flex shrink-0 items-center justify-between gap-4 px-7 pt-5 pb-3">
                <div className="flex min-w-0 items-center gap-3">
                    <LogoMark />
                    <span className="truncate text-[16px] font-semibold tracking-tight text-white">Reading Assistant</span>

                    <div
                        className="ml-1 flex shrink-0 items-center gap-2 rounded-full px-3 py-1.5"
                        style={DARK_PILL_STYLE}
                        data-state-badge={PHASE_LABELS[phase]}
                        role="status"
                        aria-label={`App state: ${PHASE_LABELS[phase]}`}
                    >
                        <span className={`size-2 rounded-full ${isBusy || phase === "playing" ? "dot-pulse" : ""}`} style={{ backgroundColor: STATE_DOT_COLORS[phase] }} />
                        <span className="text-xs font-medium text-[#f0f0ee]">{PHASE_LABELS[phase]}</span>
                    </div>

                    <span className="hidden max-w-72 truncate text-xs text-[#8a8a85] xl:inline" title={statusDetail}>
                        {statusDetail}
                    </span>
                </div>

                <div className="flex shrink-0 items-center gap-2.5">
                    <button
                        type="button"
                        onClick={() => setSettingsOpen(true)}
                        className={`${DARK_PILL_BTN_CLASS} gap-2.5 px-3.5 py-2`}
                        style={DARK_PILL_BTN_STYLE}
                        title={hotkey?.message ?? `Global shortcut: ${shortcutDisplay}`}
                    >
                        <span className="font-mono text-[11px] font-medium tracking-tight text-[#e8e8e5] tabular-nums">{shortcutDisplay}</span>
                        <span
                            className={`size-1.5 rounded-full ${hotkey?.active ? "bg-emerald-400" : "bg-amber-400"}`}
                            aria-label={hotkey?.active ? "Global shortcut active" : "Global shortcut inactive"}
                        />
                    </button>

                    <button type="button" onClick={() => setSettingsOpen(true)} className={`${RAISED_LIGHT_BTN_CLASS} gap-2 px-4 py-2 text-xs font-semibold`}>
                        <SlidersHorizontal size={14} />
                        Settings
                    </button>
                </div>
            </header>

            {/* Error / notice banners */}
            {(errorMessage || notice) && (
                <div className="mx-auto w-full max-w-170 shrink-0 px-6 pt-1">
                    {errorMessage && (
                        <div
                            className="flex items-start justify-between gap-3 rounded-2xl bg-[#fff3ef] px-4 py-2.5 text-xs leading-relaxed text-[#b0341f] shadow-[0_14px_30px_-12px_rgba(0,0,0,0.7),inset_0_1px_0_#ffffff]"
                            role="alert"
                        >
                            <div className="flex items-start gap-2">
                                <AlertCircle size={15} className="mt-0.5 shrink-0 text-[#e5531f]" />
                                <span>
                                    <strong className="font-semibold">Error: </strong>
                                    {errorMessage}
                                </span>
                            </div>
                            <button type="button" onClick={() => setErrorMessage(null)} className="cursor-pointer text-[#d0654c] hover:text-[#8c2412]" aria-label="Dismiss error">
                                <X size={15} />
                            </button>
                        </div>
                    )}
                    {!errorMessage && notice && (
                        <div className="flex items-center justify-between gap-3 rounded-2xl bg-[#fbfbf9] px-4 py-2 text-xs text-[#3d3d38] shadow-[0_14px_30px_-12px_rgba(0,0,0,0.7),inset_0_1px_0_#ffffff]">
                            <span>{notice}</span>
                            <button type="button" onClick={() => setNotice(null)} className="cursor-pointer text-[#8a8a84] hover:text-[#222]" aria-label="Dismiss notice">
                                <X size={14} />
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* Center stage: player is the hero, text input stays tucked inside its bottom chevron drawer */}
            <main className="flex min-h-0 flex-1 flex-col items-center justify-center overflow-y-auto px-6 py-3">
                <div className="flex w-full max-w-160 flex-col items-center">
                    <div className="mb-5 flex flex-wrap items-center justify-center gap-2.5">
                        <button
                            type="button"
                            onClick={() => void handleScreenRead("button")}
                            disabled={phase === "capturing" || phase === "extracting"}
                            className={`${DARK_PILL_BTN_CLASS} gap-2 px-4 py-2 text-xs font-semibold`}
                            style={DARK_PILL_BTN_STYLE}
                            title={`Select a screen region, extract its text and read it (${shortcutDisplay} also reads highlighted text first)`}
                            aria-label="Read from screen"
                        >
                            <ScanText size={14} className="text-[#ff7d52]" />
                            Read from screen
                        </button>

                        <button
                            type="button"
                            onClick={() => void handleReadSelection()}
                            disabled={phase === "capturing" || phase === "extracting"}
                            className={`${RAISED_LIGHT_BTN_CLASS} gap-2 px-4 py-2 text-xs font-semibold`}
                            title="Read currently highlighted text from any app without copying to clipboard"
                            aria-label="Read selection"
                        >
                            <Highlighter size={13} />
                            Read selection
                        </button>

                        {isBusy && (
                            <button type="button" onClick={cancelBusyWork} className={`${RAISED_LIGHT_BTN_CLASS} gap-1.5 px-3.5 py-2 text-xs font-semibold`} title="Cancel current operation">
                                <Loader2 size={12} className="animate-spin" />
                                Cancel
                            </button>
                        )}
                    </div>

                    <AudioPlayer
                        ref={playerRef}
                        tracks={tracks}
                        currentIndex={currentIndex}
                        onSelectTrack={handleSelectTrack}
                        defaultSpeed={settings?.speechSpeed ?? 1}
                        onPlaybackActivity={handlePlaybackActivity}
                        statusLabel={PHASE_LABELS[phase]}
                        text={text}
                        onTextChange={handleTextChange}
                        onReadText={(value) => void startReading(value, "typed")}
                        onReadSelection={() => void handleReadSelection()}
                        onCaptureScreen={() => void handleScreenRead("button")}
                        isBusy={isBusy}
                        onCancelBusy={cancelBusyWork}
                    />

                    {/* Session passages (appears once multiple passages exist) */}
                    {tracks.length > 1 && (
                        <div className="mt-5 flex max-w-full flex-wrap items-center justify-center gap-1.5" aria-label="Session passages">
                            {tracks.slice(-6).map((track, offset) => {
                                const idx = tracks.length - Math.min(tracks.length, 6) + offset;
                                const active = idx === currentIndex;
                                return (
                                    <button
                                        key={track.id}
                                        type="button"
                                        onClick={() => handleSelectTrack(idx)}
                                        title={track.title}
                                        aria-label={`Session passage ${idx + 1}`}
                                        className={`max-w-36 truncate rounded-full px-3 py-1 text-[11px] font-medium transition-all ${
                                            active
                                                ? "bg-[#242424] text-white shadow-[0_6px_14px_-4px_rgba(0,0,0,0.6),inset_0_1px_0_rgba(255,255,255,0.18)]"
                                                : "bg-white/6 text-[#b5b5b0] hover:bg-white/12 hover:text-white"
                                        }`}
                                    >
                                        {track.title}
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    <div className="mt-5 flex w-full items-center justify-between gap-3 px-1 text-[11px] text-[#74746f]">
                        <span>Space play/pause · Ctrl+Enter read · Esc stop · {shortcutDisplay} reads selection anywhere</span>
                        {deps && !deps.allReady ? (
                            <button type="button" onClick={() => setSettingsOpen(true)} className="shrink-0 cursor-pointer font-medium text-[#f0b357] hover:underline">
                                Dependencies missing — check Settings
                            </button>
                        ) : deps?.allReady ? (
                            <span className="flex shrink-0 items-center gap-1.5 text-[#86cfa5]">
                                <span className="size-1.5 rounded-full bg-emerald-400" />
                                Offline ready
                            </span>
                        ) : null}
                    </div>
                </div>
            </main>

            {settingsOpen && settings && (
                <SettingsDialog
                    initialSettings={settings}
                    onClose={() => setSettingsOpen(false)}
                    onSaved={(saved) => {
                        setSettings(saved);
                        refreshSystemStatus();
                        showNotice("Settings saved.");
                    }}
                />
            )}
        </div>
    );
}

export default App;
