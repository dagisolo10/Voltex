import { DEFAULT_SETTINGS, type VoltexSettings } from "./messages";

const KEY = "voltex-settings";

export async function loadSettings(): Promise<VoltexSettings> {
    try {
        const raw = await chrome.storage.local.get(KEY);
        const v = (raw?.[KEY] ?? {}) as Partial<VoltexSettings>;
        const rate = typeof v.rate === "number" && Number.isFinite(v.rate) ? Math.min(2, Math.max(0.5, v.rate)) : DEFAULT_SETTINGS.rate;
        const voiceName = typeof v.voiceName === "string" && v.voiceName ? v.voiceName : null;
        return { rate, voiceName };
    } catch {
        return { ...DEFAULT_SETTINGS };
    }
}

export async function saveSettings(patch: Partial<VoltexSettings>): Promise<VoltexSettings> {
    const current = await loadSettings();
    const next: VoltexSettings = {
        rate: typeof patch.rate === "number" && Number.isFinite(patch.rate) ? Math.min(2, Math.max(0.5, patch.rate)) : current.rate,
        voiceName: patch.voiceName === undefined ? current.voiceName : patch.voiceName || null,
    };
    await chrome.storage.local.set({ [KEY]: next });
    return next;
}
