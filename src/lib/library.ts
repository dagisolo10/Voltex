export interface SegmentTiming {
    index: number;
    charStart: number;
    charEnd: number;
    startSec: number;
    endSec: number;
}

export interface HistorySummary {
    id: string;
    title: string;
    charCount: number;
    source: string;
    voiceKey: string;
    audioPath?: string | null;
    positionSec: number;
    sentenceIndex: number;
    durationSec: number;
    createdAtMs: number;
    lastPlayedAtMs: number;
    playCount: number;
    favorite: boolean;
    contentHash: string;
    pdfPath?: string | null;
    pdfPage?: number | null;
}

export interface HistoryEntryDetail extends HistorySummary {
    text: string;
    segments: SegmentTiming[];
}

export interface BookmarkSummary {
    id: string;
    label: string;
    sentenceIndex: number;
    positionSec: number;
    charOffset: number;
    voiceKey: string;
    source: string;
    createdAtMs: number;
    audioPath?: string | null;
    pdfPath?: string | null;
    pdfPage?: number | null;
    contentHash: string;
}

export interface BookmarkDetail extends BookmarkSummary {
    text: string;
    segments: SegmentTiming[];
}

export interface LastSession {
    entryId: string;
    sentenceIndex: number;
    positionSec: number;
    updatedAtMs: number;
}

export interface ResumeSession {
    session: LastSession;
    entry: HistoryEntryDetail;
}

export interface PronunciationRule {
    id: string;
    pattern: string;
    replacement: string;
    scope: string;
    caseSensitive: boolean;
    enabled: boolean;
}

export interface PdfInfo {
    key: string;
    path: string;
    title: string;
    totalPages: number;
    charCount: number;
}

export interface PdfPageText {
    key: string;
    path: string;
    title: string;
    page: number;
    totalPages: number;
    text: string;
}

export interface LanguageGuess {
    code: string;
    name: string;
    confidence: number;
    reliable: boolean;
    suggestedVoice: string | null;
    reason: string;
}

export async function computeContentHash(text: string, voiceKey: string): Promise<string> {
    const normalized = text.trim().split(/\s+/).join(" ");
    const bytes = new TextEncoder().encode(`${normalized}\0${voiceKey}`);
    const digest = await crypto.subtle.digest("SHA-256", bytes);
    return Array.from(new Uint8Array(digest))
        .slice(0, 8)
        .map((b) => b.toString(16).padStart(2, "0"))
        .join("");
}

export function formatRelativeTime(ms: number): string {
    const delta = Date.now() - ms;
    if (!Number.isFinite(delta) || delta < 0) return "just now";
    const mins = Math.floor(delta / 60_000);
    if (mins < 1) return "just now";
    if (mins < 60) return `${mins}m ago`;
    const hours = Math.floor(mins / 60);
    if (hours < 24) return `${hours}h ago`;
    const days = Math.floor(hours / 24);
    if (days < 30) return `${days}d ago`;
    return new Date(ms).toLocaleDateString();
}
