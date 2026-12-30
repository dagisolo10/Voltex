import { DEFAULT_SETTINGS, PLAYBACK_RATES, type VoltexSettings } from "./messages";

const KEY = "voltex-settings";

export async function loadSettings(): Promise<VoltexSettings> {
    const raw = await chrome.storage.sync.get(KEY);
    const stored = raw[KEY] as Partial<VoltexSettings> | undefined;
    if (!stored) return { ...DEFAULT_SETTINGS };
    return {
        rate: typeof stored.rate === "number" && PLAYBACK_RATES.includes(stored.rate) ? stored.rate : DEFAULT_SETTINGS.rate,
        voiceName: typeof stored.voiceName === "string" ? stored.voiceName : null,
        favoriteVoices: Array.isArray(stored.favoriteVoices) ? stored.favoriteVoices.filter((v): v is string => typeof v === "string") : [],
        autoScroll: typeof stored.autoScroll === "boolean" ? stored.autoScroll : DEFAULT_SETTINGS.autoScroll,
        collapsed: typeof stored.collapsed === "boolean" ? stored.collapsed : DEFAULT_SETTINGS.collapsed,
        playerPos: stored.playerPos && typeof stored.playerPos.x === "number" && typeof stored.playerPos.y === "number" ? { x: stored.playerPos.x, y: stored.playerPos.y } : null,
    };
}

export async function saveSettings(patch: Partial<VoltexSettings>): Promise<VoltexSettings> {
    const current = await loadSettings();
    const next: VoltexSettings = {
        ...current,
        ...patch,
        favoriteVoices: patch.favoriteVoices ? Array.from(new Set(patch.favoriteVoices)) : current.favoriteVoices,
        playerPos: patch.playerPos === undefined ? current.playerPos : patch.playerPos,
    };
    await chrome.storage.sync.set({ [KEY]: next });
    return next;
}
