export const VOLTEX_MESSAGE = "VOLTEX_READ_SELECTION" as const;

export type VoltexReadRequest = {
    type: typeof VOLTEX_MESSAGE;
    text: string;
    title?: string;
    url?: string;
    source: "context-menu" | "action" | "command" | "popup";
};

export type VoltexReadResponse = { ok: true } | { ok: false; error: string };

export type VoltexSettings = {
    rate: number;
    voiceName: string | null;
};

export const DEFAULT_SETTINGS: VoltexSettings = {
    rate: 1,
    voiceName: null,
};

export function isReadRequest(value: unknown): value is VoltexReadRequest {
    if (!value || typeof value !== "object") return false;
    const v = value as Record<string, unknown>;
    return v.type === VOLTEX_MESSAGE && typeof v.text === "string";
}
