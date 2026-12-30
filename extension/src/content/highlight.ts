const HIGHLIGHT_NAME = "voltex-current-sentence";
const STYLE_ID = "voltex-highlight-style";
const BLOCK_SELECTOR = "p, li, blockquote, h1, h2, h3, h4, h5, h6, pre, td, dd, figcaption, article, section, div";
const PREFERRED_SELECTOR = "p, li, blockquote, h1, h2, h3, h4, h5, h6, pre, td, dd, figcaption";

type CharPos = { node: Text; offset: number };
type CharMap = { normalized: string; map: CharPos[] };

const charMapCache = new WeakMap<Element, CharMap>();

export function normalizeForMatch(value: string): string {
    return value.replace(/\s+/g, " ").trim();
}

export function isVisible(element: Element): boolean {
    const rects = element.getClientRects();
    if (rects.length === 0) return false;
    const style = getComputedStyle(element);
    return style.visibility !== "hidden" && style.display !== "none" && Number(style.opacity) > 0;
}

export function mountHighlightStyle(): void {
    if (document.getElementById(STYLE_ID)) return;
    const style = document.createElement("style");
    style.id = STYLE_ID;
    style.textContent = `::highlight(${HIGHLIGHT_NAME}) { background-color: rgba(235, 95, 47, 0.26); color: inherit; border-radius: 3px; }`;
    (document.head ?? document.documentElement).appendChild(style);
}

export function clearPageHighlight(): void {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    if (registry) registry.delete(HIGHLIGHT_NAME);
}

export function setPageRange(range: Range | null): void {
    const registry = (CSS as unknown as { highlights?: Map<string, unknown> }).highlights;
    if (!range || !registry || typeof Highlight === "undefined") {
        clearPageHighlight();
        return;
    }
    mountHighlightStyle();
    try {
        registry.set(HIGHLIGHT_NAME, new Highlight(range));
    } catch {
        clearPageHighlight();
    }
}

function buildCharMap(element: Element): CharMap {
    const cached = charMapCache.get(element);
    if (cached) return cached;

    const walker = document.createTreeWalker(element, NodeFilter.SHOW_TEXT, {
        acceptNode(node) {
            const parent = node.parentElement;
            if (!parent) return NodeFilter.FILTER_REJECT;
            if (parent.closest("script, style, noscript, svg, [data-voltex-ignore]")) return NodeFilter.FILTER_REJECT;
            if (!isVisible(parent)) return NodeFilter.FILTER_REJECT;
            return NodeFilter.FILTER_ACCEPT;
        },
    });

    const rawPositions: CharPos[] = [];
    let raw = "";
    let node: Node | null;
    while ((node = walker.nextNode())) {
        const textNode = node as Text;
        const value = textNode.data ?? "";
        for (let i = 0; i < value.length; i++) {
            raw += value[i];
            rawPositions.push({ node: textNode, offset: i });
        }
    }

    const normalized: string[] = [];
    const map: CharPos[] = [];
    let pendingSpace = false;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw[i];
        if (/\s/.test(ch)) {
            if (map.length > 0) pendingSpace = true;
            continue;
        }
        if (pendingSpace) {
            normalized.push(" ");
            map.push(rawPositions[i]);
            pendingSpace = false;
        }
        normalized.push(ch);
        map.push(rawPositions[i]);
    }

    const result: CharMap = { normalized: normalized.join(""), map };
    charMapCache.set(element, result);
    return result;
}

function toRange(charMap: CharMap, start: number, end: number): Range | null {
    const first = charMap.map[start];
    const last = charMap.map[end - 1];
    if (!first || !last || !first.node.isConnected || !last.node.isConnected) return null;
    const range = document.createRange();
    try {
        range.setStart(first.node, first.offset);
        range.setEnd(last.node, last.offset + 1);
        return range;
    } catch {
        return null;
    }
}

export function rangeForSentenceInBlock(block: Element | null | undefined, sentenceText: string): Range | null {
    if (!block) return null;
    const needle = normalizeForMatch(sentenceText);
    if (needle.length < 2) return null;
    const { normalized, map } = buildCharMap(block);
    if (!normalized) return null;

    const fullStart = normalized.indexOf(needle);
    if (fullStart >= 0) return toRange({ normalized, map }, fullStart, fullStart + needle.length);

    const head = needle.slice(0, Math.min(40, needle.length));
    const headStart = normalized.indexOf(head);
    if (headStart >= 0) {
        const tail = needle.slice(-Math.min(28, needle.length));
        const tailEnd = tail.length >= head.length ? headStart + head.length : normalized.indexOf(tail, headStart + head.length - tail.length);
        const end = tailEnd >= headStart + head.length ? tailEnd + tail.length : Math.min(headStart + head.length, normalized.length);
        return toRange({ normalized, map }, headStart, end);
    }

    const tail = needle.slice(-Math.min(32, needle.length));
    const tailStart = normalized.indexOf(tail);
    if (tailStart >= 0) return toRange({ normalized, map }, tailStart, tailStart + tail.length);
    return null;
}

export function rangeForSentence(sentenceText: string, preferredBlock?: Element | null, trackedBlocks?: Element[]): Range | null {
    const needle = normalizeForMatch(sentenceText);
    if (needle.length < 2) return null;

    if (preferredBlock) {
        const direct = rangeForSentenceInBlock(preferredBlock, needle);
        if (direct) return direct;
    }

    const head = needle.slice(0, Math.min(40, needle.length));
    const candidates: Element[] = [];
    const roots = trackedBlocks?.length ? trackedBlocks : Array.from(document.querySelectorAll(BLOCK_SELECTOR));
    for (const el of roots) {
        if (!el.isConnected || !isVisible(el)) continue;
        if (el.closest("[data-voltex-ignore]")) continue;
        const { normalized } = buildCharMap(el);
        if (normalized.includes(head)) candidates.push(el);
    }
    candidates.sort((a, b) => {
        const aPreferred = a.matches(PREFERRED_SELECTOR) ? 0 : 1;
        const bPreferred = b.matches(PREFERRED_SELECTOR) ? 0 : 1;
        if (aPreferred !== bPreferred) return aPreferred - bPreferred;
        return buildCharMap(a).normalized.length - buildCharMap(b).normalized.length;
    });
    for (const el of candidates.slice(0, 12)) {
        const range = rangeForSentenceInBlock(el, needle);
        if (range) return range;
    }
    return null;
}

export function findParagraphElement(paragraphText: string): Element | null {
    const needle = normalizeForMatch(paragraphText);
    if (needle.length < 2) return null;
    const head = needle.slice(0, Math.min(60, needle.length));
    const preferred = Array.from(document.querySelectorAll(PREFERRED_SELECTOR));
    const candidates = preferred.filter((el) => el.isConnected && isVisible(el) && buildCharMap(el).normalized.includes(head));
    candidates.sort((a, b) => buildCharMap(a).normalized.length - buildCharMap(b).normalized.length);
    return candidates[0] ?? null;
}

export function scrollToRange(range: Range): void {
    const rect = range.getBoundingClientRect();
    const targetRect = rect.height > 0 ? rect : range.getClientRects()[0];
    if (!targetRect) return;

    const reduceMotion = window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;
    const behavior: ScrollBehavior = reduceMotion ? "auto" : "smooth";

    let parent = range.startContainer.parentElement;
    let scroller: HTMLElement | null = null;
    const parents: HTMLElement[] = [];
    while (parent) {
        parents.push(parent);
        parent = parent.parentElement;
    }
    for (const el of parents) {
        const overflow = getComputedStyle(el).overflowY;
        if ((overflow === "auto" || overflow === "scroll" || overflow === "overlay") && el.scrollHeight > el.clientHeight + 8) {
            scroller = el;
            break;
        }
    }

    if (!scroller) {
        const pad = Math.max(80, window.innerHeight * 0.2);
        if (targetRect.top < pad || targetRect.bottom > window.innerHeight - pad) {
            window.scrollTo({ top: window.scrollY + targetRect.top - pad, behavior });
        }
        return;
    }

    const box = scroller.getBoundingClientRect();
    const pad = Math.max(32, box.height * 0.18);
    if (targetRect.top < box.top + pad || targetRect.bottom > box.bottom - pad) {
        scroller.scrollTo({ top: scroller.scrollTop + (targetRect.top - box.top) - pad, behavior });
    }
}
