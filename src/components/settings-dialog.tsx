import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { KOKORO_VOICES } from "@/lib/kokoro-voices";
import type { PronunciationRule } from "@/lib/library";
import { invoke } from "@tauri-apps/api/core";
import { Check, Play, Plus, Trash2, X } from "lucide-react";
import { useEffect, useState, type KeyboardEvent } from "react";

export interface AppSettings {
    piperBin: string;
    modelPath: string;
    speechSpeed: number;
    captureShortcut: string;
    speechEngine: "piper" | "kokoro";
    kokoroPython: string;
    kokoroDir: string;
    kokoroSpeaker: number;
    favoriteVoices: string[];
    suggestLanguageVoice: boolean;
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
    onSave: (patch: Partial<AppSettings>) => Promise<boolean>;
    voices: VoiceInfo[];
    rules: PronunciationRule[];
    onRulesChange: (rules: PronunciationRule[]) => void;
    onPreviewVoice: (voiceKey: string) => Promise<void>;
}

function newRule(): PronunciationRule {
    return {
        id: `rule-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        pattern: "",
        replacement: "",
        scope: "global",
        caseSensitive: false,
        enabled: true,
    };
}

export default function SettingsDialog({ initialSettings, onClose, onSave, voices, rules, onRulesChange, onPreviewVoice }: SettingsDialogProps) {
    const [shortcut, setShortcut] = useState(initialSettings.captureShortcut);
    const [suggestVoice, setSuggestVoice] = useState(initialSettings.suggestLanguageVoice);
    const [saving, setSaving] = useState(false);
    const [previewVoiceKey, setPreviewVoiceKey] = useState<string>(initialSettings.speechEngine === "kokoro" ? `kokoro:${initialSettings.kokoroSpeaker}` : `piper:${initialSettings.modelPath}`);
    const [previewing, setPreviewing] = useState(false);
    const [previewText, setPreviewText] = useState("Voltex reads nginx.conf and Node.js aloud just right.");
    const [previewOutput, setPreviewOutput] = useState<string | null>(null);
    const [rulesSaving, setRulesSaving] = useState(false);

    useEffect(() => {
        const timer = window.setTimeout(() => {
            if (rules.some((r) => r.pattern.trim() && r.enabled)) {
                void invoke<string>("preview_pronunciation", { text: previewText, rules })
                    .then(setPreviewOutput)
                    .catch(() => setPreviewOutput(null));
            } else {
                setPreviewOutput(null);
            }
        }, 200);
        return () => window.clearTimeout(timer);
    }, [previewText, rules]);

    const captureShortcut = (event: KeyboardEvent<HTMLInputElement>) => {
        event.preventDefault();
        const key = event.key;
        if (["Control", "Shift", "Alt", "Meta"].includes(key)) return;
        const parts = [];
        if (event.ctrlKey) parts.push("Ctrl");
        if (event.altKey) parts.push("Alt");
        if (event.shiftKey) parts.push("Shift");
        if (event.metaKey) parts.push("Super");
        parts.push(key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key);
        setShortcut(parts.join("+"));
    };

    const voiceOptions: Array<{ key: string; label: string }> = [
        ...voices.filter((v) => v.hasConfig).map((v) => ({ key: `piper:${v.path}`, label: `${v.label} · Piper` })),
        ...KOKORO_VOICES.map((name, id) => ({ key: `kokoro:${id}`, label: `${name} · Kokoro` })),
    ];

    const updateRule = (id: string, patch: Partial<PronunciationRule>) => {
        onRulesChange(rules.map((r) => (r.id === id ? { ...r, ...patch } : r)));
    };

    return (
        <section
            aria-label="Settings"
            className="mt-1 mb-3 max-h-[min(28rem,60vh)] space-y-3 overflow-y-auto rounded-2xl bg-[#232323] p-3.5 shadow-[0_10px_22px_-6px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-white/6"
        >
            <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold text-[#f3f3f1]">Settings</h2>
                <Button variant="ghost" size="icon-sm" className="text-[#cfcfc9] hover:bg-white/8 hover:text-white" onClick={onClose} aria-label="Close settings">
                    <X />
                </Button>
            </div>
            <label className="block space-y-1.5 text-xs font-medium text-[#b8b8b2]">
                <span>Capture shortcut</span>
                <Input
                    className="border-white/10 bg-[#1a1a1a] text-[#f3f3f1] shadow-[inset_0_2px_6px_rgba(0,0,0,0.35)]"
                    value={shortcut}
                    onKeyDown={captureShortcut}
                    onChange={(e) => setShortcut(e.target.value)}
                />
            </label>
            <label className="flex cursor-pointer items-center gap-2 text-xs text-[#c8c8c2]">
                <input type="checkbox" checked={suggestVoice} onChange={(e) => setSuggestVoice(e.target.checked)} className="accent-[#eb5f2f]" />
                Suggest a matching voice from detected language
            </label>
            <div className="rounded-xl bg-[#1a1a1a] p-2.5 ring-1 ring-white/6">
                <div className="flex items-center justify-between gap-2 text-xs text-[#b8b8b2]">
                    <span className="font-medium">Preview a voice</span>
                    <Button
                        variant="outline"
                        size="xs"
                        className="rounded-full px-2.5"
                        disabled={previewing || !previewVoiceKey}
                        onClick={async () => {
                            setPreviewing(true);
                            try {
                                await onPreviewVoice(previewVoiceKey);
                            } finally {
                                setPreviewing(false);
                            }
                        }}
                    >
                        <Play size={11} fill="currentColor" /> {previewing ? "Preparing…" : "Play"}
                    </Button>
                </div>
                <Select
                    value={previewVoiceKey}
                    onValueChange={(value) => {
                        if (value) setPreviewVoiceKey(value);
                    }}
                >
                    <SelectTrigger aria-label="Voice to preview" className="mt-2 h-8 w-full rounded-full border-white/10 bg-[#242424] px-3 text-xs text-[#f0f0ee]">
                        <SelectValue />
                    </SelectTrigger>
                    <SelectContent align="start">
                        {voiceOptions.map((v) => (
                            <SelectItem key={v.key} value={v.key}>
                                {v.label}
                            </SelectItem>
                        ))}
                    </SelectContent>
                </Select>
            </div>
            <div className="rounded-xl bg-[#1a1a1a] p-2.5 ring-1 ring-white/6">
                <div className="flex items-center justify-between gap-2 text-xs text-[#b8b8b2]">
                    <span className="font-medium">Pronunciation rules</span>
                    <div className="flex items-center gap-1">
                        <Button variant="outline" size="xs" className="rounded-full px-2" onClick={() => onRulesChange([...rules, newRule()])} disabled={rules.length >= 500}>
                            <Plus size={11} /> Add
                        </Button>
                        <Button
                            variant="default"
                            size="xs"
                            className="rounded-full px-2.5"
                            disabled={rulesSaving}
                            onClick={async () => {
                                setRulesSaving(true);
                                try {
                                    await invoke("save_pronunciations", { rules });
                                } finally {
                                    setRulesSaving(false);
                                }
                            }}
                        >
                            <Check size={11} /> Save
                        </Button>
                    </div>
                </div>
                <div className="mt-2 max-h-40 space-y-1.5 overflow-y-auto pr-0.5">
                    {rules.length === 0 ? (
                        <p className="py-2 text-center text-[11px] text-[#85857f]">No custom pronunciations yet.</p>
                    ) : (
                        rules.map((rule) => (
                            <div key={rule.id} className="space-y-1.5 rounded-lg bg-[#242424] p-2 ring-1 ring-white/6">
                                <div className="flex items-center gap-1.5">
                                    <input
                                        value={rule.pattern}
                                        onChange={(e) => updateRule(rule.id, { pattern: e.target.value })}
                                        placeholder="written form"
                                        aria-label="Pronunciation pattern"
                                        className="h-7 min-w-0 flex-1 rounded-md bg-[#1a1a1a] px-2 text-[11px] text-[#f0f0ee] ring-1 ring-white/8 outline-none placeholder:text-[#7f7f79]"
                                    />
                                    <span className="text-[11px] text-[#85857f]">→</span>
                                    <input
                                        value={rule.replacement}
                                        onChange={(e) => updateRule(rule.id, { replacement: e.target.value })}
                                        placeholder="spoken form"
                                        aria-label="Pronunciation replacement"
                                        className="h-7 min-w-0 flex-1 rounded-md bg-[#1a1a1a] px-2 text-[11px] text-[#f0f0ee] ring-1 ring-white/8 outline-none placeholder:text-[#7f7f79]"
                                    />
                                    <Button
                                        variant="ghost"
                                        size="icon-xs"
                                        className="shrink-0 text-[#85857f] hover:text-[#ff7a6a]"
                                        onClick={() => onRulesChange(rules.filter((r) => r.id !== rule.id))}
                                        aria-label="Delete pronunciation rule"
                                    >
                                        <Trash2 size={12} />
                                    </Button>
                                </div>
                                <div className="flex flex-wrap items-center gap-2 text-[10px] text-[#a8a8a2]">
                                    <Select
                                        value={rule.scope}
                                        onValueChange={(scope) => {
                                            if (scope) updateRule(rule.id, { scope });
                                        }}
                                    >
                                        <SelectTrigger aria-label="Rule scope" className="h-6 w-32 rounded-full border-white/10 bg-[#1a1a1a] px-2 text-[10px]">
                                            <SelectValue />
                                        </SelectTrigger>
                                        <SelectContent align="start">
                                            <SelectItem value="global">All voices</SelectItem>
                                            {voiceOptions.map((v) => (
                                                <SelectItem key={v.key} value={`voice:${v.key}`}>
                                                    {v.label}
                                                </SelectItem>
                                            ))}
                                        </SelectContent>
                                    </Select>
                                    <label className="flex cursor-pointer items-center gap-1">
                                        <input type="checkbox" checked={rule.caseSensitive} onChange={(e) => updateRule(rule.id, { caseSensitive: e.target.checked })} className="accent-[#eb5f2f]" />
                                        Match case
                                    </label>
                                    <label className="flex cursor-pointer items-center gap-1">
                                        <input type="checkbox" checked={rule.enabled} onChange={(e) => updateRule(rule.id, { enabled: e.target.checked })} className="accent-[#eb5f2f]" />
                                        Enabled
                                    </label>
                                </div>
                            </div>
                        ))
                    )}
                </div>
                <input
                    value={previewText}
                    onChange={(e) => setPreviewText(e.target.value)}
                    placeholder="Preview text"
                    aria-label="Pronunciation preview text"
                    className="mt-2 h-7 w-full rounded-md bg-[#1a1a1a] px-2 text-[11px] text-[#f0f0ee] ring-1 ring-white/8 outline-none placeholder:text-[#7f7f79]"
                />
                {previewOutput && (
                    <p className="mt-1 text-[10px] text-[#e5b454]" data-part="pronunciation-preview">
                        Spoken as: {previewOutput}
                    </p>
                )}
            </div>
            <Button
                size="sm"
                className="bg-[linear-gradient(180deg,#eb5f2f_0%,#d54e22_100%)] text-white shadow-[0_8px_18px_-6px_rgba(235,95,47,0.5),inset_0_1px_0_rgba(255,255,255,0.25)] hover:brightness-110"
                disabled={saving || !shortcut.trim()}
                onClick={async () => {
                    setSaving(true);
                    const saved = await onSave({ captureShortcut: shortcut.trim(), suggestLanguageVoice: suggestVoice });
                    setSaving(false);
                    if (saved) onClose();
                }}
            >
                <Check /> Save settings
            </Button>
        </section>
    );
}
