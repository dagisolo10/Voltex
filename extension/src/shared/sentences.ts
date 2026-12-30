export interface SentenceSpan {
    index: number;
    text: string;
    charStart: number;
    charEnd: number;
}

const MAX_SEGMENT_CHARS = 320;
const TERMINALS = new Set([".", "!", "?", "…", "。", "！", "？"]);
const CJK_TERMINALS = new Set(["。", "！", "？"]);
const CLOSING = new Set(['"', "'", "”", "’", ")", "]", "」", "』", "】"]);
const CLAUSE_BREAKS = new Set([",", ";", "—", ":", "，", "；", "："]);
const QUOTE_OR_OPEN = new Set(['"', "'", "“", "‘", "(", "[", "「", "『", "【"]);
const ABBREVIATIONS = new Set(["mr", "mrs", "ms", "dr", "prof", "st", "vs", "etc", "eg", "ie", "fig", "no", "jr", "sr", "mt", "inc", "ltd", "co", "approx", "est", "us", "uk"]);

function isWhitespace(ch: string | undefined): boolean {
    return ch !== undefined && /\s/u.test(ch);
}

function isWordOrDot(ch: string | undefined): boolean {
    return ch !== undefined && /[A-Za-z.]/u.test(ch);
}

function isAbbreviationOrInitial(text: string, dotIndex: number): boolean {
    let start = dotIndex;
    while (start > 0 && isWordOrDot(text[start - 1])) start -= 1;
    if (start >= dotIndex) return false;
    const word = text.slice(start, dotIndex);
    const normalized = word.replace(/\./g, "").toLowerCase();
    if (ABBREVIATIONS.has(normalized)) return true;

    if (word.length === 1 && /[A-Za-z]/u.test(word)) {
        const before = start > 0 ? text[start - 1] : "";
        if (before === "" || isWhitespace(before) || QUOTE_OR_OPEN.has(before)) {
            let next = dotIndex + 1;
            while (next < text.length && isWhitespace(text[next])) next += 1;
            if (next + 1 < text.length && /[A-Za-z]/u.test(text[next]) && text[next + 1] === ".") {
                return true;
            }
            if (next < text.length && /[A-Z]/u.test(word) && /[A-Z]/u.test(text[next])) {
                return true;
            }
        }
    }
    return false;
}

function isBoundary(text: string, terminalIndex: number): boolean {
    const terminal = text[terminalIndex];
    if (!TERMINALS.has(terminal)) return false;
    if (CJK_TERMINALS.has(terminal)) return true;
    if (terminal === "." && isAbbreviationOrInitial(text, terminalIndex)) return false;

    let next = terminalIndex + 1;
    while (next < text.length && CLOSING.has(text[next])) next += 1;
    return next >= text.length || isWhitespace(text[next]);
}

function trimRange(text: string, start: number, end: number): [number, number] | null {
    let s = start;
    let e = end;
    while (s < e && isWhitespace(text[s])) s += 1;
    while (e > s && isWhitespace(text[e - 1])) e -= 1;
    return s < e ? [s, e] : null;
}

function splitOversize(text: string, start: number, end: number, out: Array<[number, number]>): void {
    let s = start;
    while (end - s > MAX_SEGMENT_CHARS) {
        const limit = s + MAX_SEGMENT_CHARS;
        const minCut = s + Math.floor(MAX_SEGMENT_CHARS * 0.45);
        let cut = -1;
        for (let i = limit - 1; i >= minCut; i -= 1) {
            if (CLAUSE_BREAKS.has(text[i])) {
                cut = i + 1;
                break;
            }
        }
        if (cut < 0) {
            for (let i = limit - 1; i >= s; i -= 1) {
                if (isWhitespace(text[i])) {
                    cut = i;
                    break;
                }
            }
        }
        if (cut <= s) cut = limit;
        const trimmed = trimRange(text, s, cut);
        if (trimmed) out.push(trimmed);
        s = cut;
    }
    const trimmed = trimRange(text, s, end);
    if (trimmed) out.push(trimmed);
}

export function splitSentences(text: string): SentenceSpan[] {
    const raw: Array<[number, number]> = [];
    let segmentStart = 0;
    for (let i = 0; i < text.length; i += 1) {
        if (!isBoundary(text, i)) continue;
        let end = i + 1;
        while (end < text.length && CLOSING.has(text[end])) end += 1;
        const trimmed = trimRange(text, segmentStart, end);
        if (trimmed) raw.push(trimmed);
        segmentStart = end;
    }
    const tail = trimRange(text, segmentStart, text.length);
    if (tail) raw.push(tail);

    const spans: Array<[number, number]> = [];
    for (const [start, end] of raw) {
        splitOversize(text, start, end, spans);
    }
    return spans.map(([charStart, charEnd], index) => ({
        index,
        charStart,
        charEnd,
        text: text.slice(charStart, charEnd),
    }));
}
