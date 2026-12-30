import WaveformArtwork from "@/components/player/waveform-artwork";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { clamp, formatTime } from "@/lib/format";
import type { BookmarkSummary, HistorySummary, LanguageGuess, PdfInfo } from "@/lib/library";
import { formatRelativeTime } from "@/lib/library";
import { findActiveSegment, type SegmentTiming } from "@/lib/passages";
import { decodeWavPcm, PcmSpectrumAnalyzer, type SpectrumSource } from "@/lib/pcm-spectrum";
import { invoke } from "@tauri-apps/api/core";
import {
    Bookmark,
    Check,
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    Download,
    FileText,
    Globe2,
    Highlighter,
    Library,
    Loader2,
    Pause,
    Pencil,
    Play,
    Repeat,
    RotateCcw,
    ScanText,
    Search,
    SkipBack,
    SkipForward,
    Square,
    Star,
    Trash2,
    Volume1,
    Volume2,
    VolumeX,
    X,
} from "lucide-react";
import {
    forwardRef,
    useCallback,
    useEffect,
    useImperativeHandle,
    useMemo,
    useRef,
    useState,
    type CSSProperties,
    type KeyboardEvent,
    type PointerEvent,
    type ReactElement,
    type ReactNode,
} from "react";

const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const INITIAL_VOLUME = 1;

// Convex, raised surfaces ("bump towards you" depth shadows) — matched to extension.
const RAISED_ICON_CLASS =
    "flex size-9 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#d8d8d3] bg-[linear-gradient(180deg,#3a3a3a_0%,#2a2a2a_100%)] shadow-[0_8px_16px_-4px_rgba(0,0,0,0.55),0_3px_6px_rgba(0,0,0,0.28),inset_0_1px_0_rgba(255,255,255,0.14),inset_0_-1.5px_3px_rgba(0,0,0,0.35)] ring-1 ring-white/[0.06] transition-all duration-150 select-none hover:-translate-y-[1px] hover:text-[#ffffff] hover:shadow-[0_10px_20px_-4px_rgba(0,0,0,0.62),0_4px_8px_rgba(0,0,0,0.32),inset_0_1px_0_rgba(255,255,255,0.18)] active:translate-y-[0.5px] active:shadow-[0_2px_5px_rgba(0,0,0,0.35),inset_0_2px_4px_rgba(0,0,0,0.28)] disabled:cursor-default disabled:opacity-35 disabled:hover:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#eb5f2f]/70";

const PLAY_CIRCLE_CLASS =
    "flex size-10 shrink-0 cursor-pointer items-center justify-center rounded-full text-[#1f1f1f] bg-[radial-gradient(circle_at_50%_25%,#ffffff_0%,#f7f7f5_58%,#e6e6e1_100%)] shadow-[0_10px_22px_-4px_rgba(0,0,0,0.65),0_4px_8px_rgba(0,0,0,0.35),inset_0_2px_1px_#ffffff,inset_0_-2px_4px_rgba(0,0,0,0.1)] ring-1 ring-black/10 transition-all duration-150 select-none hover:-translate-y-[1px] hover:shadow-[0_14px_26px_-4px_rgba(0,0,0,0.7),0_5px_10px_rgba(0,0,0,0.38),inset_0_2px_1px_#ffffff] active:translate-y-[1px] active:shadow-[0_3px_8px_rgba(0,0,0,0.4),inset_0_2px_4px_rgba(0,0,0,0.14)] disabled:cursor-default disabled:opacity-45 disabled:hover:translate-y-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#eb5f2f]/70";

const PILL_STYLE: CSSProperties = {
    border: "1px solid rgba(255,255,255,0.06)",
    background: "linear-gradient(180deg, #303030 0%, #242424 55%, #1c1c1c 100%)",
    boxShadow: "0 16px 30px -10px rgba(0,0,0,0.5), 0 6px 14px -4px rgba(0,0,0,0.35), 0 2px 4px rgba(0,0,0,0.22), inset 0 1.5px 1px rgba(255,255,255,0.16), inset 0 -2px 4px rgba(0,0,0,0.5)",
};

const CARD_STYLE: CSSProperties = {
    border: "1px solid rgba(255,255,255,0.08)",
    background: "linear-gradient(180deg, #1e1e1e 0%, #181818 100%)",
    boxShadow: "0 28px 60px -18px rgba(0,0,0,0.8), 0 10px 24px -10px rgba(0,0,0,0.55), 0 2px 6px rgba(0,0,0,0.35), inset 0 1px 0 rgba(255,255,255,0.08)",
};

function Hint({ label, children, side = "top", align = "center" }: { label: ReactNode; children: ReactElement; side?: "top" | "bottom"; align?: "start" | "center" | "end" }) {
    return (
        <Tooltip>
            <TooltipTrigger render={children} />
            <TooltipContent side={side} align={align}>
                {label}
            </TooltipContent>
        </Tooltip>
    );
}

export type PlaybackActivity = "idle" | "playing" | "paused" | "ended";

export interface PlayerTrack {
    id: string;
    title: string;
    subtitle: string;
    src: string;
    text?: string;
    segments?: SegmentTiming[];
    historyId?: string;
    audioPath?: string;
    pdfPath?: string;
    pdfPage?: number;
    startPaused?: boolean;
    startPositionSec?: number;
}

export interface AudioPlayerHandle {
    play: () => void;
    pause: () => void;
    togglePlay: () => void;
    stop: () => void;
    restart: () => void;
    seekTo: (seconds: number) => void;
}

export interface AudioPlayerLibraryProps {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    tab: "history" | "bookmarks";
    onTabChange: (tab: "history" | "bookmarks") => void;
    history: HistorySummary[];
    bookmarks: BookmarkSummary[];
    activeEntryId?: string;
    activeSentenceIndex: number;
    bookmarked: boolean;
    onOpenHistory: (id: string) => void;
    onDeleteHistory: (id: string) => void;
    onClearHistory: (includeFavorites: boolean) => void;
    onToggleFavorite: (id: string) => void;
    onOpenBookmark: (id: string) => void;
    onDeleteBookmark: (id: string) => void;
    onAddBookmark: () => void;
}

export interface AudioPlayerPdfProps {
    info: PdfInfo | null;
    page: number;
    continuous: boolean;
    onImport: () => void;
    onSelectPage: (page: number) => void;
    onReadPage: () => void;
    onToggleContinuous: () => void;
}

export interface AudioPlayerProps {
    tracks: PlayerTrack[];
    currentIndex: number;
    onSelectTrack: (index: number) => void;
    defaultSpeed?: number;
    onPlaybackActivity?: (activity: PlaybackActivity) => void;
    onPositionChange?: (positionSec: number, sentenceIndex: number, isPlaying: boolean) => void;
    /** Exact application state label (Idle, Playing, Paused, Generating speech, etc.). */
    statusLabel?: string;
    text?: string;
    onTextChange?: (value: string) => void;
    onReadText?: (value: string) => void;
    onReadSelection?: () => void;
    onCaptureScreen?: () => void;
    isBusy?: boolean;
    onCancelBusy?: () => void;
    compact?: boolean;
    textOpen?: boolean;
    onTextOpenChange?: (open: boolean) => void;
    toolbar?: ReactNode;
    settingsPanel?: ReactNode;
    onSpeedChange?: (speed: number) => void;
    library?: AudioPlayerLibraryProps;
    pdf?: AudioPlayerPdfProps;
    exportProgress?: number | null;
    onExportMp3?: () => void;
    languageSuggestion?: LanguageGuess | null;
    onApplyLanguageVoice?: (voiceKey: string) => void;
    onDismissLanguageSuggestion?: () => void;
}

function parseInvokeError(err: unknown): string {
    if (typeof err === "string") return err;
    if (err && typeof err === "object" && "message" in err) return String((err as { message: unknown }).message);
    return "Could not save audio file.";
}

const AudioPlayer = forwardRef<AudioPlayerHandle, AudioPlayerProps>(function AudioPlayer(
    {
        tracks,
        currentIndex,
        onSelectTrack,
        defaultSpeed = 1,
        onPlaybackActivity,
        statusLabel,
        text = "",
        onTextChange,
        onReadText,
        onReadSelection,
        onCaptureScreen,
        isBusy = false,
        onCancelBusy,
        compact = false,
        textOpen: textOpenProp,
        onTextOpenChange,
        toolbar,
        settingsPanel,
        onSpeedChange,
        onPositionChange,
        library,
        pdf,
        exportProgress = null,
        onExportMp3,
        languageSuggestion,
        onApplyLanguageVoice,
        onDismissLanguageSuggestion,
    },
    ref,
) {
    const audioRef = useRef<HTMLAudioElement | null>(null);
    const seekTrackRef = useRef<HTMLDivElement | null>(null);
    const volumeControlRef = useRef<HTMLDivElement | null>(null);
    const isScrubbingRef = useRef(false);
    const lastAudibleVolumeRef = useRef(INITIAL_VOLUME);
    const explicitStopRef = useRef(false);
    const expectedSrcRef = useRef("");
    const loadedTrackIdRef = useRef<string | null>(null);
    const pcmLoadTokenRef = useRef(0);
    const downloadTimerRef = useRef<number | null>(null);
    const activeSegmentRef = useRef(-1);
    const readContainerRef = useRef<HTMLDivElement | null>(null);
    const pendingStartRef = useRef<{ positionSec: number; paused: boolean } | null>(null);

    const analyserRef = useRef<SpectrumSource | null>(null);
    const activityCallbackRef = useRef(onPlaybackActivity);
    activityCallbackRef.current = onPlaybackActivity;
    const positionCallbackRef = useRef(onPositionChange);
    positionCallbackRef.current = onPositionChange;

    const currentTrack = currentIndex >= 0 && currentIndex < tracks.length ? tracks[currentIndex] : null;
    const hasPrev = currentIndex > 0;
    const hasNext = currentIndex >= 0 && currentIndex < tracks.length - 1;

    const [isPlaying, setIsPlaying] = useState(false);
    const [isEnded, setIsEnded] = useState(false);
    const [isScrubbing, setIsScrubbing] = useState(false);
    const [currentTime, setCurrentTime] = useState(0);
    const [duration, setDuration] = useState(0);
    const [volume, setVolume] = useState(INITIAL_VOLUME);
    const [isMuted, setIsMuted] = useState(false);
    const [repeat, setRepeat] = useState(false);
    const [playbackRate, setPlaybackRate] = useState(() => (PLAYBACK_RATES.includes(defaultSpeed) ? defaultSpeed : clamp(defaultSpeed || 1, 0.5, 2)));
    const [playbackError, setPlaybackError] = useState<string | null>(null);
    const [downloadState, setDownloadState] = useState<"idle" | "saving" | "saved">("idle");
    const [downloadMenuOpen, setDownloadMenuOpen] = useState(false);
    const [activeSegmentIndex, setActiveSegmentIndex] = useState(-1);
    const [readViewMode, setReadViewMode] = useState(true);
    const [showSentenceBar, setShowSentenceBar] = useState(true);
    const [historyQuery, setHistoryQuery] = useState("");
    const [confirmClear, setConfirmClear] = useState(false);

    const [internalTextOpen, setInternalTextOpen] = useState(false);
    const isTextOpen = textOpenProp ?? internalTextOpen;
    const setTextOpen = useCallback(
        (next: boolean) => {
            setInternalTextOpen(next);
            onTextOpenChange?.(next);
        },
        [onTextOpenChange],
    );

    const emitActivity = useCallback((activity: PlaybackActivity) => {
        activityCallbackRef.current?.(activity);
    }, []);

    const reportPosition = useCallback(
        (seconds: number, isPlaying: boolean) => {
            const segment = findActiveSegment(currentTrack?.segments, seconds);
            positionCallbackRef.current?.(seconds, Math.max(0, segment), isPlaying);
        },
        [currentTrack?.segments],
    );

    const syncActiveSegment = useCallback(
        (time: number) => {
            const next = findActiveSegment(currentTrack?.segments, time);
            if (next !== activeSegmentRef.current) {
                activeSegmentRef.current = next;
                setActiveSegmentIndex(next);
            }
        },
        [currentTrack?.segments],
    );

    // Direct <audio> output (no MediaElementSource) keeps WebKitGTK's clock exact;
    // live EQ bars come from a PCM FFT + RMS analyzer fed by audio.currentTime.
    const safePlay = useCallback(() => {
        const audio = audioRef.current;
        if (!audio || !currentTrack) return;
        explicitStopRef.current = false;
        if (audio.ended || (Number.isFinite(audio.duration) && audio.duration > 0 && audio.currentTime >= audio.duration - 0.03)) {
            audio.currentTime = 0;
        }
        audio.play().catch((err: unknown) => {
            if (err instanceof DOMException && err.name === "AbortError") return;
            setPlaybackError("Audio could not start playing. Check your audio output device and press Play.");
        });
    }, [currentTrack]);

    const pausePlayback = useCallback(() => {
        const audio = audioRef.current;
        if (!audio) return;
        audio.pause();
    }, []);

    const stopPlayback = useCallback(() => {
        const audio = audioRef.current;
        if (!audio) return;
        explicitStopRef.current = true;
        audio.pause();
        try {
            audio.currentTime = 0;
        } catch {
            // Ignore if no media is loaded yet.
        }
        setCurrentTime(0);
        setIsPlaying(false);
        setIsEnded(false);
        syncActiveSegment(0);
        emitActivity("idle");
    }, [emitActivity, syncActiveSegment]);

    const restartPlayback = useCallback(() => {
        const audio = audioRef.current;
        if (!audio || !currentTrack) return;
        explicitStopRef.current = false;
        try {
            audio.currentTime = 0;
        } catch {
            // Ignore until metadata is ready.
        }
        setCurrentTime(0);
        setIsEnded(false);
        syncActiveSegment(0);
        audio.play().catch(() => {
            setPlaybackError("Could not restart audio playback.");
        });
    }, [currentTrack, syncActiveSegment]);

    const seekTo = useCallback(
        (seconds: number) => {
            const audio = audioRef.current;
            if (!audio || !currentTrack) return;
            const dur = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : duration;
            if (!dur) return;
            const target = clamp(seconds, 0, dur);
            audio.currentTime = target;
            setCurrentTime(target);
            syncActiveSegment(target);
            reportPosition(target, !audio.paused);
            if (target < dur - 0.05) setIsEnded(false);
        },
        [currentTrack, duration, reportPosition, syncActiveSegment],
    );

    useImperativeHandle(
        ref,
        () => ({
            play: safePlay,
            pause: pausePlayback,
            togglePlay: () => {
                const audio = audioRef.current;
                if (!audio || !currentTrack) return;
                if (audio.paused) safePlay();
                else pausePlayback();
            },
            stop: stopPlayback,
            restart: restartPlayback,
            seekTo,
        }),
        [currentTrack, pausePlayback, restartPlayback, safePlay, seekTo, stopPlayback],
    );

    // Sync volume / speed / repeat to the underlying element.
    useEffect(() => {
        const audio = audioRef.current;
        if (!audio) return;
        audio.volume = volume;
        audio.muted = isMuted;
    }, [isMuted, volume]);

    useEffect(() => {
        const audio = audioRef.current;
        if (!audio) return;
        audio.playbackRate = playbackRate;
        audio.preservesPitch = true;
    }, [playbackRate]);

    // Keep defaultSpeed prop (e.g. updated from Settings) reflected when it changes externally.
    useEffect(() => {
        if (Number.isFinite(defaultSpeed) && defaultSpeed >= 0.25 && defaultSpeed <= 4) {
            setPlaybackRate(defaultSpeed);
        }
    }, [defaultSpeed]);

    useEffect(() => {
        const audio = audioRef.current;
        if (!audio) return;
        audio.loop = repeat;
    }, [repeat]);

    useEffect(() => {
        return () => {
            if (downloadTimerRef.current !== null) window.clearTimeout(downloadTimerRef.current);
        };
    }, []);

    // Attach real <audio> event listeners once.
    useEffect(() => {
        const audio = audioRef.current;
        if (!audio) return;

        const handleLoadedMetadata = () => {
            if (Number.isFinite(audio.duration)) setDuration(audio.duration);
            const pending = pendingStartRef.current;
            if (pending) {
                pendingStartRef.current = null;
                const target = clamp(pending.positionSec, 0, Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : pending.positionSec);
                try {
                    audio.currentTime = target;
                } catch {
                    // Metadata may not be seekable yet.
                }
                setCurrentTime(audio.currentTime);
                syncActiveSegment(audio.currentTime);
                reportPosition(audio.currentTime, false);
                if (pending.paused) {
                    audio.pause();
                    emitActivity("paused");
                }
                return;
            }
            setCurrentTime(audio.currentTime);
            syncActiveSegment(audio.currentTime);
        };
        const handleDurationChange = () => {
            if (Number.isFinite(audio.duration)) setDuration(audio.duration);
        };
        const handleTimeUpdate = () => {
            if (!isScrubbingRef.current) {
                setCurrentTime(audio.currentTime);
                syncActiveSegment(audio.currentTime);
                reportPosition(audio.currentTime, true);
            }
        };
        const handlePlay = () => {
            setIsPlaying(true);
            setIsEnded(false);
            setPlaybackError(null);
            emitActivity("playing");
        };
        const handlePause = () => {
            if (audio.ended) return;
            if (expectedSrcRef.current !== "" && audio.src !== expectedSrcRef.current) return;
            setIsPlaying(false);
            reportPosition(audio.currentTime, false);
            emitActivity(explicitStopRef.current ? "idle" : "paused");
        };
        const handleEnded = () => {
            setIsPlaying(false);
            setIsEnded(true);
            const end = Number.isFinite(audio.duration) ? audio.duration : audio.currentTime;
            setCurrentTime(end);
            syncActiveSegment(end);
            reportPosition(end, false);
            emitActivity("ended");
        };
        const handleVolumeChange = () => {
            setVolume(audio.volume);
            setIsMuted(audio.muted);
            if (audio.volume > 0 && !audio.muted) {
                lastAudibleVolumeRef.current = audio.volume;
            }
        };
        const handleRateChange = () => setPlaybackRate(audio.playbackRate);
        const handleError = () => {
            if (!audio.currentSrc || audio.currentSrc !== expectedSrcRef.current) return;
            if (audio.error) {
                setIsPlaying(false);
                setPlaybackError("Could not decode or play this generated audio.");
            }
        };

        audio.addEventListener("loadedmetadata", handleLoadedMetadata);
        audio.addEventListener("durationchange", handleDurationChange);
        audio.addEventListener("timeupdate", handleTimeUpdate);
        audio.addEventListener("play", handlePlay);
        audio.addEventListener("pause", handlePause);
        audio.addEventListener("ended", handleEnded);
        audio.addEventListener("volumechange", handleVolumeChange);
        audio.addEventListener("ratechange", handleRateChange);
        audio.addEventListener("error", handleError);

        return () => {
            audio.removeEventListener("loadedmetadata", handleLoadedMetadata);
            audio.removeEventListener("durationchange", handleDurationChange);
            audio.removeEventListener("timeupdate", handleTimeUpdate);
            audio.removeEventListener("play", handlePlay);
            audio.removeEventListener("pause", handlePause);
            audio.removeEventListener("ended", handleEnded);
            audio.removeEventListener("volumechange", handleVolumeChange);
            audio.removeEventListener("ratechange", handleRateChange);
            audio.removeEventListener("error", handleError);
        };
    }, [emitActivity, reportPosition, syncActiveSegment]);

    // Load a new selected passage and play it.
    useEffect(() => {
        const audio = audioRef.current;
        if (!audio) return;
        if (!currentTrack) {
            loadedTrackIdRef.current = null;
            expectedSrcRef.current = "";
            ++pcmLoadTokenRef.current;
            analyserRef.current = null;
            audio.pause();
            audio.removeAttribute("src");
            audio.load();
            setIsPlaying(false);
            setCurrentTime(0);
            setDuration(0);
            activeSegmentRef.current = -1;
            setActiveSegmentIndex(-1);
            return;
        }
        if (loadedTrackIdRef.current === currentTrack.id) return;

        loadedTrackIdRef.current = currentTrack.id;
        activeSegmentRef.current = -1;
        setActiveSegmentIndex(-1);
        if (currentTrack.segments?.length) setReadViewMode(true);
        const pcmToken = ++pcmLoadTokenRef.current;
        // Decode PCM once for the real-time FFT spectrum bars (and exact duration fallback).
        fetch(currentTrack.src)
            .then((r) => r.arrayBuffer())
            .then((buf) => {
                if (pcmLoadTokenRef.current !== pcmToken) return;
                const pcm = decodeWavPcm(new Uint8Array(buf));
                if (!pcm) return;
                analyserRef.current = new PcmSpectrumAnalyzer(pcm, () => {
                    const el = audioRef.current;
                    return el ? el.currentTime : 0;
                });
                if (pcm.duration > 0) {
                    const el = audioRef.current;
                    if (el && (!Number.isFinite(el.duration) || el.duration <= 0)) setDuration(pcm.duration);
                }
            })
            .catch(() => undefined);
        expectedSrcRef.current = new URL(currentTrack.src, window.location.href).href;
        // audio.src getter resolves to the exact same absolute URL string.
        explicitStopRef.current = false;
        setPlaybackError(null);
        setIsEnded(false);
        setCurrentTime(0);
        setDuration(0);

        pendingStartRef.current = currentTrack.startPaused ? { positionSec: currentTrack.startPositionSec ?? 0, paused: true } : null;
        audio.pause();
        audio.src = currentTrack.src;
        audio.load();
        audio.playbackRate = playbackRate;
        audio.volume = volume;
        audio.muted = isMuted;
        if (currentTrack.startPaused) {
            emitActivity("paused");
        } else {
            audio.play().catch((err: unknown) => {
                if (err instanceof DOMException && err.name === "AbortError") return;
                // Autoplay may be deferred by webview policy; keep track ready for Play.
                emitActivity("paused");
            });
        }
        // eslint-disable-next-line react-hooks/exhaustive-deps
    }, [currentTrack?.id]);

    // Smooth progress while playing.
    useEffect(() => {
        if (!isPlaying) return;
        let raf = 0;
        let lastPaint = 0;
        const tick = (now: number) => {
            const audio = audioRef.current;
            if (audio && !audio.paused) {
                if (now - lastPaint >= 40) {
                    lastPaint = now;
                    if (!isScrubbingRef.current) {
                        setCurrentTime(audio.currentTime);
                        syncActiveSegment(audio.currentTime);
                        reportPosition(audio.currentTime, true);
                    }
                }
                raf = requestAnimationFrame(tick);
            }
        };
        raf = requestAnimationFrame(tick);
        return () => cancelAnimationFrame(raf);
    }, [isPlaying, reportPosition, syncActiveSegment]);

    // Mouse wheel over the volume control adjusts volume smoothly.
    useEffect(() => {
        const el = volumeControlRef.current;
        if (!el) return;
        const onWheel = (e: WheelEvent) => {
            e.preventDefault();
            const delta = e.deltaY < 0 ? 0.05 : -0.05;
            const next = clamp(volume + delta, 0, 1);
            setVolume(next);
            setIsMuted(next === 0);
        };
        el.addEventListener("wheel", onWheel, { passive: false });
        return () => el.removeEventListener("wheel", onWheel);
    }, [volume]);

    const ratio = duration > 0 ? clamp(currentTime / duration, 0, 1) : 0;
    const effectiveVolume = isMuted ? 0 : volume;
    const segments = currentTrack?.segments;
    const passageText = currentTrack?.text ?? text;
    const activeSegment = activeSegmentIndex >= 0 ? segments?.[activeSegmentIndex] : undefined;
    const highlightedSentence = activeSegment ? passageText.slice(activeSegment.charStart, activeSegment.charEnd) : "";

    const readParts = useMemo(() => {
        if (!segments?.length || !passageText) return [];
        const parts: Array<{ kind: "gap" | "sentence"; text: string; index: number; startSec: number }> = [];
        let cursor = 0;
        for (const seg of segments) {
            if (seg.charStart > cursor) {
                parts.push({ kind: "gap", text: passageText.slice(cursor, seg.charStart), index: seg.index, startSec: seg.startSec });
            }
            parts.push({
                kind: "sentence",
                text: passageText.slice(seg.charStart, seg.charEnd),
                index: seg.index,
                startSec: seg.startSec,
            });
            cursor = seg.charEnd;
        }
        if (cursor < passageText.length) {
            parts.push({ kind: "gap", text: passageText.slice(cursor), index: -1, startSec: 0 });
        }
        return parts;
    }, [passageText, segments]);

    useEffect(() => {
        if (!isTextOpen || !readViewMode || activeSegmentIndex < 0) return;
        const container = readContainerRef.current;
        const el = container?.querySelector<HTMLElement>(`[data-segment-index="${activeSegmentIndex}"]`);
        if (!container || !el) return;
        const containerRect = container.getBoundingClientRect();
        const elRect = el.getBoundingClientRect();
        const top = elRect.top - containerRect.top + container.scrollTop;
        const bottom = top + elRect.height;
        const viewTop = container.scrollTop;
        const viewBottom = viewTop + container.clientHeight;
        if (top < viewTop + 16 || bottom > viewBottom - 16) {
            container.scrollTo({ top: Math.max(0, top - container.clientHeight * 0.3), behavior: "smooth" });
        }
    }, [activeSegmentIndex, isTextOpen, readViewMode]);

    const seekFromClientX = (clientX: number) => {
        const track = seekTrackRef.current;
        if (!track || duration <= 0) return;
        const rect = track.getBoundingClientRect();
        const frac = clamp((clientX - rect.left) / rect.width, 0, 1);
        seekTo(frac * duration);
    };

    const handleSeekPointerDown = (e: PointerEvent<HTMLDivElement>) => {
        if (!currentTrack || duration <= 0) return;
        e.preventDefault();
        isScrubbingRef.current = true;
        setIsScrubbing(true);
        e.currentTarget.setPointerCapture(e.pointerId);
        seekFromClientX(e.clientX);
    };
    const handleSeekPointerMove = (e: PointerEvent<HTMLDivElement>) => {
        if (!isScrubbingRef.current) return;
        seekFromClientX(e.clientX);
    };
    const handleSeekPointerUp = (e: PointerEvent<HTMLDivElement>) => {
        if (!isScrubbingRef.current) return;
        isScrubbingRef.current = false;
        setIsScrubbing(false);
        if (e.currentTarget.hasPointerCapture(e.pointerId)) {
            e.currentTarget.releasePointerCapture(e.pointerId);
        }
    };

    const handleSeekKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
        if (!currentTrack) return;
        if (e.key === "ArrowRight") {
            e.preventDefault();
            seekTo(currentTime + 5);
        } else if (e.key === "ArrowLeft") {
            e.preventDefault();
            seekTo(currentTime - 5);
        } else if (e.key === "Home") {
            e.preventDefault();
            seekTo(0);
        } else if (e.key === "End") {
            e.preventDefault();
            seekTo(duration);
        }
    };

    const toggleMute = () => {
        const audio = audioRef.current;
        const audible = !isMuted && volume > 0;
        if (audible) {
            lastAudibleVolumeRef.current = volume;
            setIsMuted(true);
            if (audio) audio.muted = true;
        } else {
            const restored = volume === 0 ? Math.max(0.4, lastAudibleVolumeRef.current) : volume;
            setVolume(restored);
            setIsMuted(false);
            if (audio) {
                audio.muted = false;
                audio.volume = restored;
            }
        }
    };

    const togglePlayButton = () => {
        const audio = audioRef.current;
        if (!audio || !currentTrack) return;
        if (isPlaying && !audio.paused) pausePlayback();
        else safePlay();
    };

    const handlePrev = () => {
        if (!currentTrack) return;
        if (currentTime < 3 || !hasPrev) {
            restartPlayback();
        } else {
            onSelectTrack(currentIndex - 1);
        }
    };

    const handleNext = () => {
        if (hasNext) {
            onSelectTrack(currentIndex + 1);
        } else {
            restartPlayback();
        }
    };

    const handleDownload = async () => {
        if (!currentTrack || downloadState === "saving") return;
        setDownloadMenuOpen(false);
        setDownloadState("saving");
        try {
            const res = await fetch(currentTrack.src);
            if (!res.ok) throw new Error("Could not read the generated audio.");
            const buf = await res.arrayBuffer();
            const bytes = Array.from(new Uint8Array(buf));
            await invoke<string>("save_audio_wav", { bytes, title: currentTrack.title });
            setDownloadState("saved");
            if (downloadTimerRef.current !== null) window.clearTimeout(downloadTimerRef.current);
            downloadTimerRef.current = window.setTimeout(() => {
                setDownloadState("idle");
                downloadTimerRef.current = null;
            }, 1600);
        } catch (err) {
            setDownloadState("idle");
            const msg = parseInvokeError(err);
            setPlaybackError(msg);
            void invoke("send_notification", { title: "Download failed", body: msg }).catch(() => undefined);
        }
    };

    const handleExportMp3 = () => {
        setDownloadMenuOpen(false);
        onExportMp3?.();
    };

    const filteredHistory = useMemo(() => {
        const q = historyQuery.trim().toLowerCase();
        if (!q) return library?.history ?? [];
        return (library?.history ?? []).filter((item) => item.title.toLowerCase().includes(q) || item.source.toLowerCase().includes(q));
    }, [historyQuery, library?.history]);

    const VolumeIcon = effectiveVolume === 0 ? VolumeX : effectiveVolume < 0.45 ? Volume1 : Volume2;
    const resolvedStatusLabel = statusLabel ?? (isPlaying ? "Playing" : currentTrack ? (isEnded ? "Idle" : "Paused") : "Idle");
    const statusDotColor = isPlaying
        ? "#eb5f2f"
        : isBusy || resolvedStatusLabel === "Capturing screen" || resolvedStatusLabel === "Extracting text" || resolvedStatusLabel === "Generating speech"
          ? "#eb5f2f"
          : resolvedStatusLabel === "Paused"
            ? "#e5b454"
            : resolvedStatusLabel === "Error"
              ? "#e05244"
              : "#6f6f69";

    return (
        <div
            className="flex w-full flex-col items-center select-none"
            data-playing={isPlaying}
            data-repeat={repeat}
            data-current-time={currentTime.toFixed(3)}
            data-duration={duration.toFixed(3)}
            data-text-open={isTextOpen}
            data-active-segment={activeSegmentIndex}
        >
            <Card className="relative w-full gap-0 overflow-visible rounded-[22px] px-5 pt-4 pb-2 text-[#f5f5f3] ring-0" style={CARD_STYLE}>
                {toolbar}
                {settingsPanel}
                {languageSuggestion?.reliable && languageSuggestion.suggestedVoice && onApplyLanguageVoice && (
                    <div className="mb-2 flex items-center gap-2 rounded-xl bg-[#232323] px-3 py-2 text-[11px] text-[#d8d8d2] ring-1 ring-white/6" data-part="language-suggestion">
                        <Globe2 size={13} className="shrink-0 text-[#eb5f2f]" />
                        <span className="min-w-0 flex-1 truncate">
                            Detected {languageSuggestion.name} ({Math.round(languageSuggestion.confidence * 100)}%) · {languageSuggestion.reason}
                        </span>
                        <Button variant="outline" size="xs" className="shrink-0 rounded-full px-2.5" onClick={() => onApplyLanguageVoice(languageSuggestion.suggestedVoice!)}>
                            Use voice
                        </Button>
                        {onDismissLanguageSuggestion && (
                            <Button variant="ghost" size="icon-xs" className="shrink-0 text-[#9a9a94]" onClick={onDismissLanguageSuggestion} aria-label="Dismiss language suggestion">
                                <X />
                            </Button>
                        )}
                    </div>
                )}
                {pdf && (
                    <div className="mb-2 rounded-2xl bg-[#232323] p-2.5 shadow-[0_10px_22px_-6px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-white/6" data-part="pdf-panel">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-1.5 text-xs text-[#d8d8d2]">
                                <FileText size={13} className="shrink-0 text-[#eb5f2f]" />
                                <span className="truncate" title={pdf.info?.path}>
                                    {pdf.info?.title ?? "No PDF imported"}
                                </span>
                            </div>
                            <Button variant="outline" size="xs" className="shrink-0 rounded-full px-2.5" onClick={pdf.onImport}>
                                Open PDF
                            </Button>
                        </div>
                        {pdf.info && (
                            <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-[11px] text-[#b8b8b2] tabular-nums">
                                    <Button
                                        variant="outline"
                                        size="icon-xs"
                                        className="rounded-full"
                                        onClick={() => pdf.onSelectPage(Math.max(1, pdf.page - 1))}
                                        disabled={pdf.page <= 1}
                                        aria-label="Previous PDF page"
                                    >
                                        <ChevronLeft />
                                    </Button>
                                    <span>
                                        Page {pdf.page} / {pdf.info.totalPages}
                                    </span>
                                    <Button
                                        variant="outline"
                                        size="icon-xs"
                                        className="rounded-full"
                                        onClick={() => pdf.onSelectPage(Math.min(pdf.info?.totalPages ?? pdf.page, pdf.page + 1))}
                                        disabled={pdf.page >= (pdf.info?.totalPages ?? 1)}
                                        aria-label="Next PDF page"
                                    >
                                        <ChevronRight />
                                    </Button>
                                </div>
                                <div className="flex items-center gap-1.5">
                                    <Button variant={pdf.continuous ? "default" : "outline"} size="xs" className="rounded-full px-2.5" onClick={pdf.onToggleContinuous} aria-pressed={pdf.continuous}>
                                        {pdf.continuous ? "Continuous on" : "Read all"}
                                    </Button>
                                    <Button variant="default" size="xs" className="rounded-full px-2.5" onClick={pdf.onReadPage}>
                                        Read page
                                    </Button>
                                </div>
                            </div>
                        )}
                    </div>
                )}
                {library?.open && (
                    <div
                        className="mt-1 mb-2 rounded-2xl bg-[#232323] p-2.5 shadow-[0_10px_22px_-6px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-white/6"
                        data-part="library-panel"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1" role="tablist" aria-label="Library">
                                <Button
                                    variant={library.tab === "history" ? "default" : "ghost"}
                                    size="xs"
                                    className="rounded-full px-3"
                                    onClick={() => library.onTabChange("history")}
                                    role="tab"
                                    aria-selected={library.tab === "history"}
                                >
                                    History ({library.history.length})
                                </Button>
                                <Button
                                    variant={library.tab === "bookmarks" ? "default" : "ghost"}
                                    size="xs"
                                    className="rounded-full px-3"
                                    onClick={() => library.onTabChange("bookmarks")}
                                    role="tab"
                                    aria-selected={library.tab === "bookmarks"}
                                >
                                    Bookmarks ({library.bookmarks.length})
                                </Button>
                            </div>
                            <Button variant="ghost" size="icon-xs" className="text-[#9a9a94] hover:text-white" onClick={() => library.onOpenChange(false)} aria-label="Close library">
                                <X />
                            </Button>
                        </div>
                        {library.tab === "history" ? (
                            <div className="mt-2 space-y-2">
                                <div className="flex items-center gap-1.5">
                                    <div className="relative min-w-0 flex-1">
                                        <Search size={12} className="pointer-events-none absolute top-1/2 left-2.5 -translate-y-1/2 text-[#85857f]" />
                                        <input
                                            value={historyQuery}
                                            onChange={(e) => setHistoryQuery(e.target.value)}
                                            placeholder="Search history…"
                                            aria-label="Search history"
                                            className="h-7 w-full rounded-full bg-[#1a1a1a] pr-2.5 pl-7 text-[11px] text-[#f0f0ee] ring-1 ring-white/8 outline-none placeholder:text-[#7f7f79] focus:ring-[#eb5f2f]/50"
                                        />
                                    </div>
                                    {confirmClear ? (
                                        <div className="flex shrink-0 items-center gap-1">
                                            <Button
                                                variant="outline"
                                                size="xs"
                                                className="rounded-full px-2"
                                                onClick={() => {
                                                    library.onClearHistory(false);
                                                    setConfirmClear(false);
                                                }}
                                            >
                                                Keep favorites
                                            </Button>
                                            <Button
                                                variant="destructive"
                                                size="xs"
                                                className="rounded-full px-2"
                                                onClick={() => {
                                                    library.onClearHistory(true);
                                                    setConfirmClear(false);
                                                }}
                                            >
                                                Clear all
                                            </Button>
                                            <Button variant="ghost" size="icon-xs" onClick={() => setConfirmClear(false)} aria-label="Cancel clear">
                                                <X />
                                            </Button>
                                        </div>
                                    ) : (
                                        <Button variant="outline" size="xs" className="shrink-0 rounded-full px-2.5" onClick={() => setConfirmClear(true)} disabled={library.history.length === 0}>
                                            Clear
                                        </Button>
                                    )}
                                </div>
                                <div className="max-h-44 space-y-1 overflow-y-auto pr-0.5">
                                    {filteredHistory.length === 0 ? (
                                        <p className="py-3 text-center text-[11px] text-[#85857f]">No matching passages yet.</p>
                                    ) : (
                                        filteredHistory.map((item) => (
                                            <div
                                                key={item.id}
                                                className={`flex items-center gap-1.5 rounded-xl px-2 py-1.5 text-[11px] ${library.activeEntryId === item.id ? "bg-[#eb5f2f]/14 ring-1 ring-[#eb5f2f]/30" : "bg-[#1a1a1a] ring-1 ring-white/6"}`}
                                            >
                                                <button type="button" onClick={() => library.onOpenHistory(item.id)} className="flex min-w-0 flex-1 flex-col text-left" title={item.title}>
                                                    <span className="truncate font-medium text-[#e8e8e4]">{item.title}</span>
                                                    <span className="truncate text-[10px] text-[#8f8f89]">
                                                        {formatRelativeTime(item.lastPlayedAtMs)} · {formatTime(item.positionSec)} · {item.source}
                                                    </span>
                                                </button>
                                                <Button
                                                    variant="ghost"
                                                    size="icon-xs"
                                                    className={item.favorite ? "shrink-0 text-[#eb5f2f]" : "shrink-0 text-[#85857f] hover:text-white"}
                                                    onClick={() => library.onToggleFavorite(item.id)}
                                                    aria-label={item.favorite ? "Remove from favorites" : "Add to favorites"}
                                                    aria-pressed={item.favorite}
                                                >
                                                    <Star size={12} fill={item.favorite ? "currentColor" : "none"} />
                                                </Button>
                                                <Button
                                                    variant="ghost"
                                                    size="icon-xs"
                                                    className="shrink-0 text-[#85857f] hover:text-[#ff7a6a]"
                                                    onClick={() => library.onDeleteHistory(item.id)}
                                                    aria-label="Delete history entry"
                                                >
                                                    <Trash2 size={12} />
                                                </Button>
                                            </div>
                                        ))
                                    )}
                                </div>
                            </div>
                        ) : (
                            <div className="mt-2 max-h-44 space-y-1 overflow-y-auto pr-0.5">
                                {library.bookmarks.length === 0 ? (
                                    <p className="py-3 text-center text-[11px] text-[#85857f]">No bookmarks yet — save a sentence while reading.</p>
                                ) : (
                                    library.bookmarks.map((item) => (
                                        <div key={item.id} className="flex items-center gap-1.5 rounded-xl bg-[#1a1a1a] px-2 py-1.5 text-[11px] ring-1 ring-white/6">
                                            <button type="button" onClick={() => library.onOpenBookmark(item.id)} className="flex min-w-0 flex-1 flex-col text-left" title={item.label}>
                                                <span className="truncate font-medium text-[#e8e8e4]">{item.label}</span>
                                                <span className="truncate text-[10px] text-[#8f8f89]">
                                                    Sentence {item.sentenceIndex + 1} · {formatTime(item.positionSec)} · {formatRelativeTime(item.createdAtMs)}
                                                </span>
                                            </button>
                                            <Button
                                                variant="ghost"
                                                size="icon-xs"
                                                className="shrink-0 text-[#85857f] hover:text-[#ff7a6a]"
                                                onClick={() => library.onDeleteBookmark(item.id)}
                                                aria-label="Delete bookmark"
                                            >
                                                <Trash2 size={12} />
                                            </Button>
                                        </div>
                                    ))
                                )}
                            </div>
                        )}
                    </div>
                )}
                {/* Header: title + live status subtitle */}
                <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0 flex-1">
                        <div className="truncate text-[18px] leading-6 font-semibold tracking-[-0.02em] text-[#f3f3f1]" title={currentTrack?.title ?? "Audio"}>
                            {currentTrack?.title ?? "Audio"}
                        </div>
                        <div className="mt-1 flex items-center gap-1.5 text-[12px] leading-4 text-[#9a9a95]" data-state-badge={resolvedStatusLabel}>
                            <span className={`size-1.5 shrink-0 rounded-full ${isBusy || isPlaying ? "dot-pulse" : ""}`} style={{ backgroundColor: statusDotColor }} />
                            <span className="shrink-0 font-medium text-[#d0d0ca]">{resolvedStatusLabel}</span>
                            <span className="shrink-0 text-[#6f6f6a]">·</span>
                            <span className="truncate text-[#a8a8a2]" title={playbackError ?? currentTrack?.subtitle ?? "Ready to read"}>
                                {playbackError ? "Playback error" : isEnded && !isPlaying ? "Finished reading" : (currentTrack?.subtitle ?? "Ready to read")}
                            </span>
                        </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                        {segments?.length ? (
                            <Hint label={showSentenceBar ? "Hide current sentence" : "Show current sentence"} side="bottom" align="end">
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    type="button"
                                    onClick={() => setShowSentenceBar((v) => !v)}
                                    className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[#242424] shadow-[0_4px_10px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform hover:-translate-y-px active:translate-y-0 ${showSentenceBar ? "text-[#eb5f2f]" : "text-[#a8a8a2]"}`}
                                    aria-label={showSentenceBar ? "Hide current sentence" : "Show current sentence"}
                                    aria-pressed={showSentenceBar}
                                >
                                    <Highlighter size={13} strokeWidth={2.2} />
                                </Button>
                            </Hint>
                        ) : null}
                        {library && (
                            <Hint label={library.bookmarked ? "Remove bookmark" : "Bookmark this sentence"} side="bottom" align="end">
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    type="button"
                                    onClick={library.onAddBookmark}
                                    disabled={!currentTrack}
                                    className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[#242424] shadow-[0_4px_10px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform hover:-translate-y-px active:translate-y-0 ${library.bookmarked ? "text-[#eb5f2f]" : "text-[#a8a8a2]"}`}
                                    aria-label={library.bookmarked ? "Remove bookmark" : "Bookmark this sentence"}
                                    aria-pressed={library.bookmarked}
                                >
                                    <Bookmark size={13} strokeWidth={2.2} fill={library.bookmarked ? "currentColor" : "none"} />
                                </Button>
                            </Hint>
                        )}
                        {library && (
                            <Hint label={library.open ? "Close library" : "History & bookmarks"} side="bottom" align="end">
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    type="button"
                                    onClick={() => library.onOpenChange(!library.open)}
                                    className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[#242424] shadow-[0_4px_10px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform hover:-translate-y-px active:translate-y-0 ${library.open ? "text-[#eb5f2f]" : "text-[#a8a8a2]"}`}
                                    aria-label={library.open ? "Close library" : "Open history and bookmarks"}
                                    aria-expanded={library.open}
                                >
                                    <Library size={13} strokeWidth={2.2} />
                                </Button>
                            </Hint>
                        )}
                        {pdf && (
                            <Hint label="Import PDF" side="bottom" align="end">
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    type="button"
                                    onClick={pdf.onImport}
                                    className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[#242424] text-[#a8a8a2] shadow-[0_4px_10px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform hover:-translate-y-px hover:text-[#f0f0ee] active:translate-y-0"
                                    aria-label="Import PDF"
                                >
                                    <FileText size={13} strokeWidth={2.2} />
                                </Button>
                            </Hint>
                        )}
                        {isBusy && onCancelBusy && (
                            <Hint label="Cancel current operation" side="bottom" align="end">
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    type="button"
                                    onClick={onCancelBusy}
                                    className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full bg-[#242424] text-white shadow-[0_4px_10px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.2)] transition-transform hover:-translate-y-px active:translate-y-0"
                                    aria-label="Cancel ongoing work"
                                >
                                    <X size={13} strokeWidth={2.4} />
                                </Button>
                            </Hint>
                        )}
                    </div>
                </div>

                {showSentenceBar && highlightedSentence && (
                    <button
                        type="button"
                        data-part="current-sentence"
                        data-segment-index={activeSegmentIndex}
                        onClick={() => setTextOpen(true)}
                        className="mt-2.5 flex w-full cursor-pointer items-center gap-2 rounded-xl bg-[#eb5f2f]/12 px-3 py-1.5 text-left text-[12px] leading-snug text-[#fff0e8] ring-1 ring-[#eb5f2f]/25 transition-colors hover:bg-[#eb5f2f]/18"
                        aria-label="Current sentence — open highlighted passage"
                    >
                        <span className="h-4 w-0.5 shrink-0 rounded-full bg-[#eb5f2f]" />
                        <span className="line-clamp-2 select-text">{highlightedSentence}</span>
                    </button>
                )}

                {/* Raised dark player pill (reference: #242424 full-round pill, white play circle, EQ bars, time) */}
                <div className="mt-3.5 flex h-15 items-center gap-3 rounded-full px-3.5" style={PILL_STYLE} data-part="player-pill">
                    <Hint
                        label={
                            !currentTrack ? (
                                "No passage loaded yet"
                            ) : isPlaying ? (
                                <>
                                    Pause <kbd>Space</kbd>
                                </>
                            ) : isEnded ? (
                                "Play again"
                            ) : (
                                <>
                                    Play <kbd>Space</kbd>
                                </>
                            )
                        }
                    >
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            type="button"
                            className={PLAY_CIRCLE_CLASS}
                            onClick={togglePlayButton}
                            disabled={!currentTrack}
                            aria-label={isPlaying ? "Pause" : isEnded ? "Replay" : "Play"}
                            data-part="play-button"
                        >
                            {isPlaying ? <Pause size={16} strokeWidth={1.8} fill="currentColor" /> : <Play size={16} strokeWidth={1.8} fill="currentColor" className="ml-0.5" />}
                        </Button>
                    </Hint>

                    <div className="h-10 min-w-0 flex-1" aria-label="Voice equalizer">
                        <WaveformArtwork analyserRef={analyserRef} active={isPlaying} className="h-full w-full" />
                    </div>

                    <span className="min-w-9 shrink-0 text-right text-[12.5px] font-medium text-[#d6d6d6] tabular-nums" title="Total duration" data-part="pill-duration">
                        {formatTime(duration)}
                    </span>
                </div>

                {/* Slim timeline: current time, seek bar, remaining time */}
                <div className="mt-2.5 flex items-center gap-2.5 px-0.5">
                    <span className="w-8 shrink-0 text-right text-[11px] text-[#a8a8a2] tabular-nums" data-part="current-time">
                        {formatTime(currentTime)}
                    </span>
                    <div
                        ref={seekTrackRef}
                        role="slider"
                        tabIndex={currentTrack ? 0 : -1}
                        aria-label="Seek timeline"
                        aria-valuemin={0}
                        aria-valuemax={Math.round(duration)}
                        aria-valuenow={Math.round(currentTime)}
                        title={currentTrack ? "Click or drag to seek (arrow keys ±5s)" : "Generate speech to enable seeking"}
                        className={`group relative flex h-5 flex-1 items-center rounded-full focus-visible:ring-2 focus-visible:ring-[#eb5f2f]/60 focus-visible:outline-none ${
                            currentTrack ? "cursor-pointer" : "cursor-default"
                        }`}
                        onPointerDown={handleSeekPointerDown}
                        onPointerMove={handleSeekPointerMove}
                        onPointerUp={handleSeekPointerUp}
                        onPointerCancel={handleSeekPointerUp}
                        onKeyDown={handleSeekKeyDown}
                    >
                        <div className="relative h-1.25 w-full rounded-full bg-[#3a3a38] shadow-[inset_0_1px_3px_rgba(0,0,0,0.45)]">
                            <div
                                className="absolute inset-y-0 left-0 rounded-full bg-[linear-gradient(90deg,#eb5f2f_0%,#f08a63_100%)] shadow-[0_0_10px_rgba(235,95,47,0.35)]"
                                style={{ width: `${ratio * 100}%` }}
                                data-progress={ratio.toFixed(3)}
                            />
                            {/* Raised knob that bumps above the card surface */}
                            <div
                                className={`absolute top-1/2 size-3.5 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[radial-gradient(circle_at_50%_30%,#ffffff_0%,#ecece8_100%)] shadow-[0_3px_8px_rgba(0,0,0,0.45),0_1px_2px_rgba(0,0,0,0.3),inset_0_1px_0_#ffffff] ring-1 ring-black/20 transition-transform ${
                                    isScrubbing ? "scale-125" : "scale-100"
                                }`}
                                style={{ left: `${ratio * 100}%` }}
                            />
                        </div>
                    </div>
                    <span className="w-9 shrink-0 text-[11px] text-[#a8a8a2] tabular-nums" title="Total duration" data-part="total-time">
                        {formatTime(duration)}
                    </span>
                </div>

                {/* Bottom row: transport icon buttons (left) and minimal utility icons (right) */}
                <div className="mt-2 flex items-center justify-between gap-3 px-0.5">
                    <div className="flex shrink-0 items-center gap-2">
                        <Hint label={hasPrev && currentTime >= 3 ? "Previous passage" : "Restart from beginning"}>
                            <Button variant="ghost" size="icon-sm" type="button" className={RAISED_ICON_CLASS} onClick={handlePrev} disabled={!currentTrack} aria-label="Previous">
                                <SkipBack size={13} strokeWidth={2.2} fill="currentColor" />
                            </Button>
                        </Hint>
                        <Hint label="Restart from beginning">
                            <Button variant="ghost" size="icon-sm" type="button" className={RAISED_ICON_CLASS} onClick={restartPlayback} disabled={!currentTrack} aria-label="Restart">
                                <RotateCcw size={13} strokeWidth={2.2} />
                            </Button>
                        </Hint>
                        <Hint label="Stop">
                            <Button variant="ghost" size="icon-sm" type="button" className={RAISED_ICON_CLASS} onClick={stopPlayback} disabled={!currentTrack} aria-label="Stop">
                                <Square size={12} strokeWidth={0} fill="currentColor" />
                            </Button>
                        </Hint>
                        <Hint label={hasNext ? "Next passage" : "Restart passage"}>
                            <Button variant="ghost" size="icon-sm" type="button" className={RAISED_ICON_CLASS} onClick={handleNext} disabled={!currentTrack} aria-label="Next">
                                <SkipForward size={13} strokeWidth={2.2} fill="currentColor" />
                            </Button>
                        </Hint>
                        <Hint label={repeat ? "Repeat on" : "Repeat off"}>
                            <Button
                                variant="ghost"
                                size="icon-sm"
                                type="button"
                                className={`${RAISED_ICON_CLASS} ${repeat ? "bg-[linear-gradient(180deg,#3f302b_0%,#2e2522_100%)]! text-[#eb5f2f]!" : ""}`}
                                onClick={() => setRepeat((r) => !r)}
                                aria-label="Repeat"
                                aria-pressed={repeat}
                            >
                                <Repeat size={14} strokeWidth={2} />
                            </Button>
                        </Hint>

                        {/* Volume icon (click mutes/unmutes; hover reveals slim volume slider) */}
                        <div ref={volumeControlRef} className="group relative">
                            <Button variant="ghost" size="icon-sm" type="button" className={RAISED_ICON_CLASS} onClick={toggleMute} aria-label={effectiveVolume === 0 ? "Unmute" : "Mute"}>
                                <VolumeIcon size={14} strokeWidth={2} />
                            </Button>
                            <div className="pointer-events-none absolute bottom-9 left-1/2 z-20 -translate-x-1/2 opacity-0 transition-all duration-150 group-focus-within:pointer-events-auto group-focus-within:opacity-100 group-hover:pointer-events-auto group-hover:opacity-100">
                                <div className="flex items-center gap-2 rounded-full bg-[#242424] px-3 py-2 shadow-[0_10px_24px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.12)]">
                                    <input
                                        type="range"
                                        min={0}
                                        max={1}
                                        step={0.02}
                                        value={effectiveVolume}
                                        aria-label="Volume level"
                                        onChange={(e) => {
                                            const next = clamp(Number(e.target.value), 0, 1);
                                            setVolume(next);
                                            setIsMuted(next === 0);
                                        }}
                                        className="h-1 w-20 cursor-pointer accent-[#eb5f2f]"
                                    />
                                    <span className="w-7 text-right text-[10px] text-[#d4d4d4] tabular-nums">{Math.round(effectiveVolume * 100)}%</span>
                                </div>
                            </div>
                        </div>
                    </div>

                    <div className="flex shrink-0 items-center gap-2">
                        <Select
                            value={String(playbackRate)}
                            onValueChange={(value) => {
                                const speed = Number(value);
                                if (!PLAYBACK_RATES.includes(speed)) return;
                                setPlaybackRate(speed);
                                onSpeedChange?.(speed);
                            }}
                        >
                            <SelectTrigger
                                aria-label="Playback speed"
                                className="h-9 w-20 shrink-0 rounded-full border-white/10 bg-[linear-gradient(180deg,#353535_0%,#262626_100%)] px-3 text-sm font-semibold text-[#f0f0ee] tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.12),0_4px_10px_-4px_rgba(0,0,0,0.5)]"
                            >
                                <SelectValue>{playbackRate}×</SelectValue>
                            </SelectTrigger>
                            <SelectContent align="end" alignItemWithTrigger={false}>
                                {PLAYBACK_RATES.map((speed) => (
                                    <SelectItem key={speed} value={String(speed)}>
                                        {speed}×
                                    </SelectItem>
                                ))}
                            </SelectContent>
                        </Select>

                        {/* Download WAV or MP3 */}
                        <div className="relative">
                            <Hint
                                label={
                                    exportProgress !== null
                                        ? `Exporting MP3 ${exportProgress}%`
                                        : downloadState === "saved"
                                          ? "Saved to Downloads"
                                          : downloadState === "saving"
                                            ? "Saving audio…"
                                            : "Download audio"
                                }
                                align="end"
                            >
                                <Button
                                    variant="ghost"
                                    size="icon-sm"
                                    type="button"
                                    className={`${RAISED_ICON_CLASS} ${downloadState === "saved" ? "text-emerald-600!" : ""}`}
                                    onClick={() => setDownloadMenuOpen((v) => !v)}
                                    disabled={!currentTrack || downloadState === "saving" || exportProgress !== null}
                                    aria-label="Download audio"
                                    aria-expanded={downloadMenuOpen}
                                >
                                    {exportProgress !== null || downloadState === "saving" ? (
                                        <Loader2 size={14} className="animate-spin" />
                                    ) : downloadState === "saved" ? (
                                        <Check size={14} strokeWidth={2.4} />
                                    ) : (
                                        <Download size={14} strokeWidth={2} />
                                    )}
                                </Button>
                            </Hint>
                            {downloadMenuOpen && (
                                <div className="absolute right-0 bottom-11 z-30 flex min-w-32 flex-col gap-1 rounded-2xl bg-[#242424] p-1.5 shadow-[0_14px_28px_-8px_rgba(0,0,0,0.65),inset_0_1px_0_rgba(255,255,255,0.12)] ring-1 ring-white/10">
                                    <Button variant="ghost" size="xs" className="justify-start rounded-xl px-3 text-[#e8e8e4]" onClick={() => void handleDownload()}>
                                        <Download size={12} /> Download WAV
                                    </Button>
                                    {onExportMp3 && currentTrack?.audioPath && (
                                        <Button variant="ghost" size="xs" className="justify-start rounded-xl px-3 text-[#e8e8e4]" onClick={handleExportMp3}>
                                            <Download size={12} /> Download MP3
                                        </Button>
                                    )}
                                </div>
                            )}
                        </div>
                    </div>
                </div>

                {exportProgress !== null && (
                    <p className="mt-2 text-[11px] leading-snug text-[#e5b454] tabular-nums" role="status">
                        Encoding MP3… {exportProgress}%
                    </p>
                )}
                {playbackError && (
                    <p className="mt-2 text-[11px] leading-snug text-[#ff7a6a]" role="status">
                        {playbackError}
                    </p>
                )}

                {/* Collapsible text section: hidden initially, opens UPWARDS above the bottom chevron */}
                <div
                    hidden={!isTextOpen}
                    style={!isTextOpen ? { display: "none" } : undefined}
                    className={`grid ${compact ? "" : "transition-[grid-template-rows,opacity,margin] duration-300 ease-out"} ${isTextOpen ? "mt-3 grid-rows-[1fr] opacity-100" : "mt-0 grid-rows-[0fr] opacity-0"}`}
                    aria-hidden={!isTextOpen}
                    data-part="text-drawer"
                >
                    <div className="min-h-0 overflow-hidden">
                        <div
                            className={`rounded-2xl bg-[#232323] p-3 shadow-[0_10px_22px_-6px_rgba(0,0,0,0.45),0_3px_6px_rgba(0,0,0,0.25),inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-white/6 ${compact ? "" : "transition-transform duration-300"} ${
                                isTextOpen ? "translate-y-0" : "translate-y-4"
                            }`}
                        >
                            {readViewMode && readParts.length > 0 ? (
                                <div
                                    ref={readContainerRef}
                                    data-part="highlighted-read-view"
                                    className="relative max-h-44 min-h-17 overflow-y-auto rounded-xl bg-[#1a1a1a] px-3 py-2 text-[12.5px] leading-normal text-[#d8d8d2] shadow-[inset_0_2px_6px_rgba(0,0,0,0.35)] ring-1 ring-white/8 select-text"
                                >
                                    {readParts.map((part, i) =>
                                        part.kind === "gap" ? (
                                            <span key={`gap-${i}`} className="whitespace-pre-wrap">
                                                {part.text}
                                            </span>
                                        ) : (
                                            <span
                                                key={`seg-${part.index}`}
                                                data-segment-index={part.index}
                                                onClick={() => {
                                                    seekTo(part.startSec + 0.01);
                                                    safePlay();
                                                }}
                                                className={`cursor-pointer rounded-sm box-decoration-clone transition-colors ${
                                                    activeSegmentIndex === part.index ? "bg-[#eb5f2f]/28 px-0.5 text-[#fff3ee]" : "hover:bg-white/6"
                                                }`}
                                                title="Click to play from this sentence"
                                            >
                                                {part.text}
                                            </span>
                                        ),
                                    )}
                                </div>
                            ) : (
                                <Textarea
                                    value={text}
                                    rows={3}
                                    tabIndex={isTextOpen ? 0 : -1}
                                    onChange={(e) => onTextChange?.(e.target.value)}
                                    onKeyDown={(e) => {
                                        if (e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey) {
                                            e.preventDefault();
                                            if (text.trim().length > 0) onReadText?.(text);
                                        }
                                    }}
                                    placeholder="Text to read appears here — edit if needed…"
                                    aria-label="Passage text to read"
                                    spellCheck
                                    className="block max-h-36 min-h-17 w-full resize-none rounded-xl bg-[#1a1a1a] px-3 py-2 text-[12.5px] leading-normal text-[#f0f0ee] shadow-[inset_0_2px_6px_rgba(0,0,0,0.35)] ring-1 ring-white/8 outline-none select-text placeholder:text-[#7f7f79] focus:ring-[#eb5f2f]/50"
                                />
                            )}

                            <div className="mt-3 flex flex-wrap items-center justify-between gap-x-4 gap-y-3">
                                <div className="flex min-w-0 flex-wrap items-center gap-2">
                                    <span className="text-xs whitespace-nowrap text-[#a0a09a] tabular-nums">{text.length} chars</span>
                                    {tracks.length > 1 && (
                                        <div className="flex flex-wrap items-center gap-1.5" aria-label="Session passages">
                                            {tracks.slice(-6).map((track, offset) => {
                                                const idx = tracks.length - Math.min(tracks.length, 6) + offset;
                                                const active = idx === currentIndex;
                                                return (
                                                    <Hint key={track.id} label={track.title}>
                                                        <Button
                                                            variant={active ? "default" : "outline"}
                                                            size="xs"
                                                            type="button"
                                                            className="min-w-6 rounded-full px-2 tabular-nums"
                                                            onClick={() => onSelectTrack(idx)}
                                                            aria-label={`Session passage ${idx + 1}`}
                                                            aria-pressed={active}
                                                        >
                                                            {idx + 1}
                                                        </Button>
                                                    </Hint>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>

                                <div className="ml-auto flex shrink-0 items-center gap-2">
                                    {readParts.length > 0 && (
                                        <Hint label={readViewMode ? "Edit passage text" : "Follow along with highlighting"}>
                                            <Button
                                                variant="outline"
                                                size="icon-sm"
                                                type="button"
                                                className="size-9 rounded-full"
                                                onClick={() => setReadViewMode((v) => !v)}
                                                aria-label={readViewMode ? "Edit passage text" : "Show highlighted passage"}
                                                aria-pressed={readViewMode}
                                            >
                                                {readViewMode ? <Pencil className="size-4" /> : <Highlighter className="size-4" />}
                                            </Button>
                                        </Hint>
                                    )}
                                    {onReadSelection && (
                                        <Hint label="Read highlighted text">
                                            <Button
                                                variant="outline"
                                                size="icon-sm"
                                                type="button"
                                                className="size-9 rounded-full"
                                                onClick={onReadSelection}
                                                disabled={isBusy}
                                                aria-label="Drawer read selection"
                                            >
                                                <Highlighter className="size-4" />
                                            </Button>
                                        </Hint>
                                    )}
                                    {onCaptureScreen && (
                                        <Hint label="Capture screen region (OCR)">
                                            <Button
                                                variant="outline"
                                                size="icon-sm"
                                                type="button"
                                                className="size-9 rounded-full"
                                                onClick={onCaptureScreen}
                                                disabled={isBusy}
                                                aria-label="Drawer capture screen"
                                            >
                                                <ScanText className="size-4" />
                                            </Button>
                                        </Hint>
                                    )}
                                    {isBusy && onCancelBusy ? (
                                        <Button variant="default" size="sm" type="button" className="h-9 rounded-full px-4" onClick={onCancelBusy}>
                                            <Loader2 className="size-4 animate-spin" /> Cancel
                                        </Button>
                                    ) : (
                                        <Hint
                                            label={
                                                <>
                                                    Generate speech <kbd>Enter</kbd>
                                                </>
                                            }
                                        >
                                            <Button
                                                variant="default"
                                                size="sm"
                                                type="button"
                                                className="h-9 min-w-20 rounded-full px-4"
                                                onClick={() => onReadText?.(text)}
                                                disabled={text.trim().length === 0 || !onReadText}
                                                aria-label="Read text"
                                            >
                                                <Play size={12} strokeWidth={0} fill="currentColor" className="ml-px" />
                                                Read
                                            </Button>
                                        </Hint>
                                    )}
                                </div>
                            </div>
                        </div>
                    </div>
                </div>

                {/* Bottom chevron handle: opens the input section upwards, closes it back down */}
                <div className="mt-1.5 flex h-6 items-center justify-center">
                    <Hint label={isTextOpen ? "Hide text input" : "Show text to read"}>
                        <Button
                            variant="ghost"
                            size="icon-sm"
                            type="button"
                            onClick={() => setTextOpen(!isTextOpen)}
                            aria-expanded={isTextOpen}
                            aria-label={isTextOpen ? "Hide text input" : "Show text input"}
                            className="flex h-5 w-14 cursor-pointer items-center justify-center rounded-full bg-white text-[#8f8f88] shadow-[0_3px_7px_-1px_rgba(0,0,0,0.14),0_1px_2px_rgba(0,0,0,0.08),inset_0_1px_0_#ffffff] ring-1 ring-black/5 transition-all hover:translate-y-[-0.5px] hover:bg-[#f0f0ec] hover:text-[#2b2b2b] active:translate-y-0"
                            data-part="text-chevron"
                        >
                            {isTextOpen ? <ChevronUp size={14} strokeWidth={2.2} /> : <ChevronDown size={14} strokeWidth={2.2} />}
                        </Button>
                    </Hint>
                </div>
            </Card>

            {/* Screen-reader live status */}
            <span className="sr-only" aria-live="polite">
                {currentTrack ? `${isPlaying ? "Playing" : "Paused"}: ${currentTrack.title}` : "Player idle"}
            </span>

            <audio ref={audioRef} preload="auto" hidden style={{ display: "none" }} />
        </div>
    );
});

export default AudioPlayer;
