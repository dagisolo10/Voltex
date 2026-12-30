import "./popup.css";

import { useEffect, useState } from "react";
import { createRoot } from "react-dom/client";

import nextIcon from "../../public/svgs/next.svg?raw";
import pauseIcon from "../../public/svgs/pause.svg?raw";
import playIcon from "../../public/svgs/play.svg?raw";
import previousIcon from "../../public/svgs/previous.svg?raw";
import closeIcon from "../../public/svgs/x.svg?raw";
import { PLAYBACK_RATES, VOLTEX_EXTRACT_ARTICLE, VOLTEX_GET_PLAYER_STATUS, VOLTEX_PLAYER_CONTROL, VOLTEX_READ_ACTIVE_TAB, type PlayerState } from "../shared/messages";
import { ReaderSelect } from "../shared/reader-select";
import { loadSettings, saveSettings } from "../shared/storage";

type StatusInfo = { ok: boolean; state?: PlayerState; currentSentence?: number; totalSentences?: number; message?: string };
type VoiceInfo = { name: string; lang: string };

function Svg({ source }: { source: string }) {
    return <span className="svg-icon" aria-hidden="true" dangerouslySetInnerHTML={{ __html: source }} />;
}

function App() {
    const [status, setStatus] = useState("Ready");
    const [player, setPlayer] = useState<StatusInfo>({ ok: false });
    const [rate, setRate] = useState(1);
    const [voiceName, setVoiceName] = useState<string | null>(null);
    const [favoriteVoices, setFavoriteVoices] = useState<string[]>([]);
    const [voices, setVoices] = useState<VoiceInfo[]>([]);
    const [autoScroll, setAutoScroll] = useState(true);
    const [busy, setBusy] = useState(false);
    const [shortcuts, setShortcuts] = useState<Record<string, string>>({});

    useEffect(() => {
        void loadSettings().then((s) => {
            setRate(s.rate);
            setVoiceName(s.voiceName);
            setFavoriteVoices(s.favoriteVoices);
            setAutoScroll(s.autoScroll);
        });
        void chrome.storage.local.get("voltex-web-voices").then((r) => {
            const stored = r["voltex-web-voices"] as VoiceInfo[] | undefined;
            if (Array.isArray(stored)) setVoices(stored);
        });
        const poll = () => {
            void chrome.runtime
                .sendMessage({ type: VOLTEX_GET_PLAYER_STATUS })
                .then((res: StatusInfo | undefined) => {
                    if (res && typeof res.state === "string") setPlayer(res);
                })
                .catch(() => undefined);
        };
        poll();
        const timer = window.setInterval(poll, 900);
        void chrome.commands
            .getAll()
            .then((cmds) => {
                const map: Record<string, string> = {};
                for (const cmd of cmds) if (cmd.name && cmd.shortcut) map[cmd.name] = cmd.shortcut;
                setShortcuts(map);
            })
            .catch(() => undefined);
        return () => window.clearInterval(timer);
    }, []);

    const control = async (action: string, extra?: Record<string, unknown>) => {
        try {
            await chrome.runtime.sendMessage({ type: VOLTEX_PLAYER_CONTROL, action, ...extra });
        } catch {
            setStatus("No reader on this tab yet.");
        }
    };

    const runAction = async (type: string, label: string) => {
        setBusy(true);
        setStatus(label);
        try {
            const res = (await chrome.runtime.sendMessage({ type })) as StatusInfo | undefined;
            if (res && res.ok === false) setStatus(res.message || "Could not start reading.");
            else setStatus("Playing in page overlay.");
        } catch {
            setStatus("Could not read this page.");
        } finally {
            setBusy(false);
        }
    };

    const changeRate = async (value: number) => {
        setRate(value);
        await saveSettings({ rate: value });
        await control("set-rate", { rate: value });
    };

    const changeVoice = async (value: string) => {
        const next = value || null;
        setVoiceName(next);
        await saveSettings({ voiceName: next });
        await control("set-voice", { voiceName: next });
    };

    const toggleFavorite = async () => {
        if (!voiceName) return;
        const next = favoriteVoices.includes(voiceName) ? favoriteVoices.filter((v) => v !== voiceName) : [...favoriteVoices, voiceName];
        setFavoriteVoices(next);
        await saveSettings({ favoriteVoices: next });
    };

    const toggleAutoScroll = async () => {
        const next = !autoScroll;
        setAutoScroll(next);
        await saveSettings({ autoScroll: next });
        await control("toggle-auto-scroll");
    };

    const isPlaying = player.state === "playing";
    const stateText =
        player.state === "preparing"
            ? "Preparing speech…"
            : player.state === "playing"
              ? `Playing · ${player.currentSentence ?? 0} of ${player.totalSentences ?? 0}`
              : player.state === "paused"
                ? `Paused · ${player.currentSentence ?? 0} of ${player.totalSentences ?? 0}`
                : player.state === "error"
                  ? player.message || "Playback error"
                  : status;

    return (
        <main className="popup">
            <div className="brand">
                <span className="logo" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                    <span />
                    <span />
                </span>
                <div>
                    <div className="name">Voltex Reader</div>
                    <div className="sub">Read selected text aloud</div>
                </div>
            </div>

            <div className="status-row" role="status">
                <span className={`status-dot ${player.state ?? "idle"}`} />
                <span className="status-text">{stateText}</span>
            </div>

            <div className="actions">
                <button className="primary" disabled={busy} onClick={() => void runAction(VOLTEX_READ_ACTIVE_TAB, "Reading selection…")}>
                    Read selected text
                </button>
                <button className="secondary" disabled={busy} onClick={() => void runAction(VOLTEX_EXTRACT_ARTICLE, "Extracting article…")}>
                    Read article
                </button>
            </div>

            <details className="playback-options">
                <summary>Playback & voice</summary>
                <div className="player-controls">
                    <button type="button" className="icon-btn" aria-label="Previous sentence" onClick={() => void control("prev")}>
                        <Svg source={previousIcon} />
                    </button>
                    <button type="button" className="icon-btn play" aria-label={isPlaying ? "Pause" : "Play"} onClick={() => void control("toggle")}>
                        <Svg source={isPlaying ? pauseIcon : playIcon} />
                    </button>
                    <button type="button" className="icon-btn" aria-label="Next sentence" onClick={() => void control("next")}>
                        <Svg source={nextIcon} />
                    </button>
                    <button type="button" className="icon-btn" aria-label="Close player" onClick={() => void control("close")}>
                        <Svg source={closeIcon} />
                    </button>
                </div>

                <div className="field">
                    <span>Playback speed</span>
                    <ReaderSelect
                        label="Playback speed"
                        value={String(rate)}
                        options={PLAYBACK_RATES.map((r) => ({ value: String(r), label: `${r}×` }))}
                        onChange={(value) => void changeRate(Number(value))}
                    />
                </div>
                <div className="field">
                    <span>Voice</span>
                    <ReaderSelect
                        label="Voice"
                        value={voiceName ?? "default"}
                        options={[
                            { value: "default", label: "Default voice" },
                            ...[...voices]
                                .sort((a, b) => a.name.localeCompare(b.name))
                                .map((v) => ({
                                    value: v.name,
                                    label: `${favoriteVoices.includes(v.name) ? "Favorite · " : ""}${v.name}`,
                                })),
                        ]}
                        onChange={(value) => void changeVoice(value === "default" ? "" : value)}
                    />
                </div>

                <div className="toggles">
                    <button type="button" className={`chip ${autoScroll ? "on" : ""}`} aria-pressed={autoScroll} onClick={() => void toggleAutoScroll()}>
                        Auto-scroll {autoScroll ? "on" : "off"}
                    </button>
                    <button type="button" className="chip" disabled={!voiceName} onClick={() => void toggleFavorite()}>
                        {voiceName && favoriteVoices.includes(voiceName) ? "Favorite voice" : "Save voice"}
                    </button>
                </div>
            </details>

            <p className="hint">
                Shortcuts: <code>{shortcuts["read-selection"] || "Ctrl+Shift+Y"}</code> selection · <code>{shortcuts["read-article"] || "Alt+Shift+A"}</code> article.
            </p>
        </main>
    );
}

createRoot(document.getElementById("root")!).render(<App />);
