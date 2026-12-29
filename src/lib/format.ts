export function formatTime(seconds: number): string {
    if (!Number.isFinite(seconds) || seconds < 0) {
        return "0:00";
    }
    const totalSeconds = Math.floor(seconds);
    const hours = Math.floor(totalSeconds / 3600);
    const minutes = Math.floor((totalSeconds % 3600) / 60);
    const secs = totalSeconds % 60;
    const paddedSecs = String(secs).padStart(2, "0");
    if (hours > 0) {
        return `${hours}:${String(minutes).padStart(2, "0")}:${paddedSecs}`;
    }
    return `${minutes}:${paddedSecs}`;
}

export function clamp(value: number, min: number, max: number): number {
    return Math.min(max, Math.max(min, value));
}

export function makePassageTitle(text: string, maxChars = 26): string {
    const compact = text.replace(/\s+/g, " ").trim();
    if (compact.length <= maxChars) {
        return compact || "Untitled reading";
    }
    const slice = compact.slice(0, maxChars + 1);
    const lastSpace = slice.lastIndexOf(" ");
    const cut = lastSpace >= Math.floor(maxChars * 0.5) ? lastSpace : maxChars;
    return `${slice.slice(0, cut).replace(/[.,;:!?—-]+$/, "")}…`;
}
