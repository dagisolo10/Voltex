import { RAISED_CARD_STYLE, RAISED_INPUT_CLASS, RAISED_LIGHT_BTN_CLASS, DARK_PILL_BTN_CLASS, DARK_PILL_BTN_STYLE } from "@/lib/surface-styles";
import { invoke } from "@tauri-apps/api/core";
import { Check, Loader2, SlidersHorizontal, X } from "lucide-react";
import { useEffect, useState, type KeyboardEvent as ReactKeyboardEvent } from "react";

export interface AppSettings {
    piperBin: string;
    modelPath: string;
    speechSpeed: number;
    captureShortcut: string;
}

export interface VoiceInfo {
    path: string;
    name: string;
    label: string;
    hasConfig: boolean;
}

export interface DependencyItem {
    key: string;
    label: string;
    ok: boolean;
    detail: string;
}

export interface DependenciesReport {
    items: DependencyItem[];
    speechReady: boolean;
    captureReady: boolean;
    allReady: boolean;
}

export interface HotkeyStatus {
    supported: boolean;
    active: boolean;
    shortcut: string;
    message: string;
}

interface SettingsDialogProps {
    initialSettings: AppSettings;
    onClose: () => void;
    onSaved: (saved: AppSettings) => void;
}

function normalizeError(err: unknown): string {
    if (typeof err === "string") return err;
    if (err && typeof err === "object" && "message" in err) {
        return String((err as { message: unknown }).message);
    }
    return "Could not save settings.";
}

function eventKeyLabel(key: string): string {
    const named: Record<string, string> = {
        " ": "Space",
        Enter: "Enter",
        Tab: "Tab",
        Backspace: "Backspace",
        ArrowUp: "Up",
        ArrowDown: "Down",
        ArrowLeft: "Left",
        ArrowRight: "Right",
    };
    if (named[key]) return named[key];
    if (key.length === 1 && /[a-z0-9]/i.test(key)) return key.toUpperCase();
    if (/^F\d{1,2}$/i.test(key)) return key.toUpperCase();
    if (key.length === 1) return key;
    return key;
}

export default function SettingsDialog({ initialSettings, onClose, onSaved }: SettingsDialogProps) {
    const [draft, setDraft] = useState<AppSettings>({ ...initialSettings });
    const [voices, setVoices] = useState<VoiceInfo[]>([]);
    const [deps, setDeps] = useState<DependenciesReport | null>(null);
    const [hotkey, setHotkey] = useState<HotkeyStatus | null>(null);
    const [checking, setChecking] = useState(false);
    const [saving, setSaving] = useState(false);
    const [error, setError] = useState<string | null>(null);
    const [recheckNote, setRecheckNote] = useState<string | null>(null);

    const refreshVoices = () => {
        invoke<VoiceInfo[]>("list_voices")
            .then(setVoices)
            .catch(() => undefined);
    };

    const refreshDeps = (piperBin?: string, modelPath?: string) => {
        setChecking(true);
        return invoke<DependenciesReport>("check_dependencies", {
            piperBin: piperBin ?? null,
            modelPath: modelPath ?? null,
        })
            .then(setDeps)
            .catch(() => undefined)
            .finally(() => setChecking(false));
    };

    useEffect(() => {
        refreshVoices();
        void refreshDeps(initialSettings.piperBin, initialSettings.modelPath);
        invoke<HotkeyStatus>("get_hotkey_status")
            .then(setHotkey)
            .catch(() => undefined);
    }, [initialSettings.modelPath, initialSettings.piperBin]);

    useEffect(() => {
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                e.stopPropagation();
                onClose();
            }
        };
        window.addEventListener("keydown", onKey, true);
        return () => window.removeEventListener("keydown", onKey, true);
    }, [onClose]);

    const handleShortcutKeyDown = (e: ReactKeyboardEvent<HTMLInputElement>) => {
        const pureModifiers = ["Control", "Shift", "Alt", "Meta", "CapsLock", "NumLock"];
        if (pureModifiers.includes(e.key)) return;

        const isFunctionKey = /^F\d{1,2}$/i.test(e.key);
        const hasModifier = e.ctrlKey || e.altKey || e.metaKey || (e.shiftKey && (isFunctionKey || e.key === " "));

        if (hasModifier || isFunctionKey) {
            e.preventDefault();
            const parts: string[] = [];
            if (e.ctrlKey) parts.push("Ctrl");
            if (e.altKey) parts.push("Alt");
            if (e.shiftKey) parts.push("Shift");
            if (e.metaKey) parts.push("Super");
            parts.push(eventKeyLabel(e.key));
            setDraft((d) => ({ ...d, captureShortcut: parts.join("+") }));
            setError(null);
        }
    };

    const handleSave = async () => {
        if (saving) return;
        setSaving(true);
        setError(null);
        try {
            const saved = await invoke<AppSettings>("save_settings", {
                newSettings: {
                    piperBin: draft.piperBin.trim(),
                    modelPath: draft.modelPath.trim(),
                    speechSpeed: draft.speechSpeed,
                    captureShortcut: draft.captureShortcut.trim(),
                },
            });
            onSaved(saved);
            onClose();
        } catch (err) {
            setError(normalizeError(err));
        } finally {
            setSaving(false);
        }
    };

    const speedPresets = [0.75, 1, 1.25, 1.5, 2];
    const isSelectValueKnown = voices.some((v) => v.path === draft.modelPath);
    const badDeps = deps?.items.filter((d) => !d.ok) ?? [];
    const labelClass = "mb-1.5 block text-xs font-medium text-[#5f5f5a]";
    const sectionTitleClass = "text-[11px] font-semibold tracking-[0.08em] text-[#7d7d77] uppercase";
    const innerCardStyle = {
        boxShadow: "0 10px 24px -10px rgba(0,0,0,0.14), 0 2px 6px -2px rgba(0,0,0,0.07), inset 0 1.5px 0 #ffffff",
    };

    return (
        <div
            className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-5 backdrop-blur-sm"
            onMouseDown={(e) => {
                if (e.target === e.currentTarget) onClose();
            }}
            role="dialog"
            aria-modal="true"
            aria-label="Settings"
        >
            <div className="flex max-h-[92vh] w-full max-w-170 flex-col overflow-hidden rounded-[28px] bg-[#fbfbf9] text-[#262626] ring-1 ring-black/5" style={RAISED_CARD_STYLE}>
                {/* Header */}
                <div className="flex items-center justify-between px-6 pt-5 pb-3">
                    <div className="flex items-center gap-3">
                        <span className="flex size-9 items-center justify-center rounded-full bg-[#242424] text-white shadow-[0_6px_14px_-3px_rgba(0,0,0,0.35),inset_0_1px_0_rgba(255,255,255,0.18)]">
                            <SlidersHorizontal size={15} />
                        </span>
                        <div>
                            <h2 className="text-[17px] font-semibold tracking-[-0.01em] text-[#262626]">Settings</h2>
                            <p className="text-xs text-[#83837e]">Stored locally on your device — works offline after setup.</p>
                        </div>
                    </div>
                    <button type="button" onClick={onClose} className={`${RAISED_LIGHT_BTN_CLASS} size-8`} aria-label="Close settings">
                        <X size={15} />
                    </button>
                </div>

                {/* Scrollable body */}
                <div className="settings-scroll flex-1 space-y-4 overflow-y-auto px-6 py-2">
                    {error && (
                        <div className="rounded-2xl bg-[#fff1ec] px-4 py-3 text-xs leading-relaxed text-[#b0341f] shadow-[inset_0_0_0_1px_rgba(235,95,47,0.25)]" role="alert">
                            {error}
                        </div>
                    )}

                    {/* Voice & Piper engine */}
                    <section className="space-y-3 rounded-[22px] bg-[#f3f3ef] p-4" style={innerCardStyle}>
                        <div className="flex items-center justify-between">
                            <h3 className={sectionTitleClass}>Voice &amp; Piper engine</h3>
                            <button
                                type="button"
                                onClick={() => {
                                    setRecheckNote(null);
                                    void refreshDeps(draft.piperBin, draft.modelPath).then(() => {
                                        setRecheckNote("Checked current paths above.");
                                    });
                                }}
                                className="cursor-pointer text-xs font-semibold text-[#e5531f] hover:underline"
                            >
                                {checking ? "Checking…" : "Test paths"}
                            </button>
                        </div>

                        <div>
                            <label className={labelClass} htmlFor="voice-select">
                                Installed voice
                            </label>
                            <select
                                id="voice-select"
                                className={RAISED_INPUT_CLASS}
                                value={isSelectValueKnown ? draft.modelPath : "__custom__"}
                                onChange={(e) => {
                                    if (e.target.value !== "__custom__") {
                                        setDraft((d) => ({ ...d, modelPath: e.target.value }));
                                    }
                                }}
                            >
                                {voices.map((v) => (
                                    <option key={v.path} value={v.path}>
                                        {v.label}
                                        {v.hasConfig ? "" : " (missing .json)"}
                                    </option>
                                ))}
                                {!isSelectValueKnown && <option value="__custom__">Custom model path (below)</option>}
                            </select>
                        </div>

                        <div>
                            <label className={labelClass} htmlFor="model-path">
                                Model location (.onnx — matching .onnx.json required next to it)
                            </label>
                            <input
                                id="model-path"
                                className={RAISED_INPUT_CLASS}
                                value={draft.modelPath}
                                onChange={(e) => setDraft((d) => ({ ...d, modelPath: e.target.value }))}
                                placeholder="/path/to/en_US-mike-medium.onnx"
                                spellCheck={false}
                            />
                        </div>

                        <div>
                            <label className={labelClass} htmlFor="piper-bin">
                                Piper executable location
                            </label>
                            <input
                                id="piper-bin"
                                className={RAISED_INPUT_CLASS}
                                value={draft.piperBin}
                                onChange={(e) => setDraft((d) => ({ ...d, piperBin: e.target.value }))}
                                placeholder="/home/you/.local/share/piper-venv/bin/piper"
                                spellCheck={false}
                            />
                            {recheckNote && <p className="mt-1.5 text-[11px] text-[#83837e]">{recheckNote}</p>}
                        </div>
                    </section>

                    {/* Speed & shortcut side by side */}
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                        <section className="space-y-2.5 rounded-[22px] bg-[#f3f3ef] p-4" style={innerCardStyle}>
                            <div className="flex items-center justify-between">
                                <label htmlFor="speed-range" className={sectionTitleClass}>
                                    Default speed
                                </label>
                                <span className="rounded-full bg-[#242424] px-2.5 py-0.5 text-[11px] font-semibold text-white tabular-nums shadow-[inset_0_1px_0_rgba(255,255,255,0.18)]">
                                    {draft.speechSpeed.toFixed(2)}×
                                </span>
                            </div>
                            <input
                                id="speed-range"
                                type="range"
                                min={0.5}
                                max={2.5}
                                step={0.05}
                                value={draft.speechSpeed}
                                onChange={(e) => setDraft((d) => ({ ...d, speechSpeed: Number(e.target.value) }))}
                                className="w-full cursor-pointer accent-[#eb5f2f]"
                            />
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                                {speedPresets.map((preset) => {
                                    const active = Math.abs(draft.speechSpeed - preset) < 0.001;
                                    return (
                                        <button
                                            key={preset}
                                            type="button"
                                            onClick={() => setDraft((d) => ({ ...d, speechSpeed: preset }))}
                                            className={
                                                active
                                                    ? "cursor-pointer rounded-full bg-[#242424] px-2.5 py-1 text-[11px] font-semibold text-white shadow-[0_4px_10px_-2px_rgba(0,0,0,0.3),inset_0_1px_0_rgba(255,255,255,0.2)]"
                                                    : `${RAISED_LIGHT_BTN_CLASS} px-2.5 py-1 text-[11px] font-medium`
                                            }
                                        >
                                            {preset}×
                                        </button>
                                    );
                                })}
                            </div>
                        </section>

                        <section className="space-y-2 rounded-[22px] bg-[#f3f3ef] p-4" style={innerCardStyle}>
                            <label htmlFor="shortcut-input" className={sectionTitleClass}>
                                Global read shortcut
                            </label>
                            <input
                                id="shortcut-input"
                                className={`${RAISED_INPUT_CLASS} font-mono text-[12.5px]`}
                                value={draft.captureShortcut}
                                onKeyDown={handleShortcutKeyDown}
                                onChange={(e) => setDraft((d) => ({ ...d, captureShortcut: e.target.value }))}
                                placeholder="Ctrl+Shift+R"
                                spellCheck={false}
                            />
                            <p className="text-[11px] leading-relaxed text-[#7d7d77]">
                                Press a combo to set. {hotkey ? <span className={`font-medium ${hotkey.active ? "text-emerald-700" : "text-amber-700"}`}>{hotkey.message}</span> : null}
                            </p>
                        </section>
                    </div>

                    {/* System components */}
                    <section className="space-y-2.5 rounded-[22px] bg-[#f3f3ef] p-4" style={innerCardStyle}>
                        <h3 className={sectionTitleClass}>System components</h3>
                        {deps ? (
                            <>
                                <div className="grid grid-cols-3 gap-2">
                                    {deps.items.map((item) => (
                                        <div
                                            key={item.key}
                                            title={item.detail}
                                            className={`flex items-center gap-1.5 rounded-xl bg-white px-2.5 py-2 text-xs shadow-[0_3px_8px_-2px_rgba(0,0,0,0.1),inset_0_1px_0_#ffffff] ring-1 ring-black/5 ${
                                                item.ok ? "text-[#3c3c38]" : "text-[#c23a26]"
                                            }`}
                                        >
                                            {item.ok ? <Check size={13} className="shrink-0 text-emerald-600" /> : <X size={13} className="shrink-0 text-red-500" />}
                                            <span className="truncate font-medium">{item.label}</span>
                                        </div>
                                    ))}
                                </div>
                                {badDeps.length > 0 && (
                                    <div className="space-y-1 rounded-xl bg-[#fff1ec] p-3 text-[11px] leading-relaxed text-[#a8321d]">
                                        {badDeps.map((d) => (
                                            <p key={d.key}>• {d.detail}</p>
                                        ))}
                                    </div>
                                )}
                            </>
                        ) : (
                            <p className="flex items-center gap-2 text-xs text-[#7d7d77]">
                                <Loader2 size={13} className="animate-spin" /> Checking system dependencies…
                            </p>
                        )}
                    </section>
                </div>

                {/* Footer */}
                <div className="flex items-center justify-end gap-2.5 px-6 pt-3 pb-5">
                    <button type="button" onClick={onClose} className={`${RAISED_LIGHT_BTN_CLASS} px-5 py-2 text-xs font-semibold`}>
                        Cancel
                    </button>
                    <button type="button" onClick={() => void handleSave()} disabled={saving} className={`${DARK_PILL_BTN_CLASS} gap-2 px-5 py-2 text-xs font-semibold`} style={DARK_PILL_BTN_STYLE}>
                        {saving && <Loader2 size={13} className="animate-spin" />}
                        Save settings
                    </button>
                </div>
            </div>
        </div>
    );
}
