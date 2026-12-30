export const VOLTEX_READ_SELECTION = "VOLTEX_READ_SELECTION" as const;
export const VOLTEX_READ_ARTICLE = "VOLTEX_READ_ARTICLE" as const;
export const VOLTEX_PLAYER_CONTROL = "VOLTEX_PLAYER_CONTROL" as const;
export const VOLTEX_GET_SELECTION = "VOLTEX_GET_SELECTION" as const;
export const VOLTEX_READ_ACTIVE_TAB = "VOLTEX_READ_ACTIVE_TAB" as const;
export const VOLTEX_GET_PLAYER_STATUS = "VOLTEX_GET_PLAYER_STATUS" as const;
export const VOLTEX_GET_VOICES = "VOLTEX_GET_VOICES" as const;
export const VOLTEX_EXTRACT_ARTICLE = "VOLTEX_EXTRACT_ARTICLE" as const;

export const VOLTEX_MESSAGE = VOLTEX_READ_SELECTION;

export type PlayerState = "idle" | "preparing" | "playing" | "paused" | "error";

export type ReadSource = "context-menu" | "action" | "command" | "popup";

export type VoltexReadSelectionRequest = {
    type: typeof VOLTEX_READ_SELECTION;
    text: string;
    title?: string;
    url?: string;
    source: ReadSource;
};

export type VoltexReadArticleRequest = {
    type: typeof VOLTEX_READ_ARTICLE;
    title: string;
    text: string;
    paragraphs?: string[];
    url?: string;
    source?: ReadSource;
};

export type VoltexExtractArticleRequest = {
    type: typeof VOLTEX_EXTRACT_ARTICLE;
};

export type PlayerControlAction = "play" | "pause" | "toggle" | "stop" | "close" | "restart" | "next" | "prev" | "seek-sentence" | "set-rate" | "set-voice" | "toggle-auto-scroll";

export type VoltexPlayerControlRequest = {
    type: typeof VOLTEX_PLAYER_CONTROL;
    action: PlayerControlAction;
    index?: number;
    rate?: number;
    voiceName?: string;
};

export type VoltexReadRequest = VoltexReadSelectionRequest;

export type VoltexReadResponse = { ok: true; state?: PlayerState; currentSentence?: number; totalSentences?: number; message?: string } | { ok: false; error: string };

export type VoltexSettings = {
    rate: number;
    voiceName: string | null;
    favoriteVoices: string[];
    autoScroll: boolean;
    collapsed: boolean;
    playerPos: { x: number; y: number } | null;
};

export const DEFAULT_SETTINGS: VoltexSettings = {
    rate: 1,
    voiceName: null,
    favoriteVoices: [],
    autoScroll: true,
    collapsed: false,
    playerPos: null,
};

export const PLAYBACK_RATES = [0.75, 1, 1.25, 1.5, 1.75, 2];

export function isReadRequest(value: unknown): value is VoltexReadSelectionRequest {
    if (!value || typeof value !== "object") return false;
    const v = value as Record<string, unknown>;
    return v.type === VOLTEX_READ_SELECTION && typeof v.text === "string";
}

export function isArticleRequest(value: unknown): value is VoltexReadArticleRequest {
    if (!value || typeof value !== "object") return false;
    const v = value as Record<string, unknown>;
    return v.type === VOLTEX_READ_ARTICLE && typeof v.text === "string";
}

export function isPlayerControl(value: unknown): value is VoltexPlayerControlRequest {
    if (!value || typeof value !== "object") return false;
    const v = value as Record<string, unknown>;
    return v.type === VOLTEX_PLAYER_CONTROL && typeof v.action === "string";
}

export function isExtractArticleRequest(value: unknown): value is VoltexExtractArticleRequest {
    if (!value || typeof value !== "object") return false;
    return (value as Record<string, unknown>).type === VOLTEX_EXTRACT_ARTICLE;
}

export function statusResponse(state: PlayerState, currentSentence: number, totalSentences: number, message?: string): VoltexReadResponse {
    return { ok: true, state, currentSentence, totalSentences, ...(message ? { message } : {}) };
}
