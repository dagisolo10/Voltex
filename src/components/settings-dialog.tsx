import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Check, X } from "lucide-react";
import { useState, type KeyboardEvent } from "react";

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

export default function SettingsDialog({ initialSettings, onClose, onSave }: { initialSettings: AppSettings; onClose: () => void; onSave: (patch: Partial<AppSettings>) => Promise<boolean> }) {
    const [shortcut, setShortcut] = useState(initialSettings.captureShortcut);
    const [saving, setSaving] = useState(false);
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
    return (
        <section
            aria-label="Settings"
            className="mt-1 mb-3 space-y-3 rounded-2xl bg-[#232323] p-3.5 shadow-[0_10px_22px_-6px_rgba(0,0,0,0.45),inset_0_1px_0_rgba(255,255,255,0.06)] ring-1 ring-white/6"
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
            <Button
                size="sm"
                className="bg-[linear-gradient(180deg,#eb5f2f_0%,#d54e22_100%)] text-white shadow-[0_8px_18px_-6px_rgba(235,95,47,0.5),inset_0_1px_0_rgba(255,255,255,0.25)] hover:brightness-110"
                disabled={saving || !shortcut.trim()}
                onClick={async () => {
                    setSaving(true);
                    const saved = await onSave({ captureShortcut: shortcut.trim() });
                    setSaving(false);
                    if (saved) onClose();
                }}
            >
                <Check /> Save settings
            </Button>
        </section>
    );
}
