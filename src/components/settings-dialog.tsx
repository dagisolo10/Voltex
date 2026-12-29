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
        <section aria-label="Settings" className="mt-3 space-y-3 rounded-2xl bg-[#f0f0ec] p-3 ring-1 ring-black/5">
            <div className="flex items-center justify-between">
                <h2 className="text-sm font-semibold">Settings</h2>
                <Button variant="outline" size="icon-sm" onClick={onClose} aria-label="Close settings">
                    <X />
                </Button>
            </div>
            <label className="block space-y-1.5 text-xs font-medium text-[#666660]">
                <span>Capture shortcut</span>
                <Input value={shortcut} onKeyDown={captureShortcut} onChange={(e) => setShortcut(e.target.value)} />
            </label>
            <Button
                size="sm"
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
