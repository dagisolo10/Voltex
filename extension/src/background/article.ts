export type ExtractedArticle = {
    title: string;
    paragraphs: string[];
    siteName: string;
    charCount: number;
};

export function extractArticleFromDom(): ExtractedArticle {
    const noiseSelector = [
        "script",
        "style",
        "noscript",
        "template",
        "svg",
        "canvas",
        "iframe",
        "form",
        "nav",
        "header",
        "footer",
        "aside",
        "[role='navigation']",
        "[role='banner']",
        "[role='contentinfo']",
        "[aria-hidden='true']",
        ".ad",
        ".ads",
        ".advertisement",
        ".sidebar",
        ".comments",
        ".related",
        ".share",
        ".cookie",
        ".modal",
        ".popup",
        ".newsletter",
        ".social",
    ].join(",");
    const positiveHint = /article|content|post|story|entry|main|body|text|prose|reader|blog/i;
    const negativeHint = /nav|side|comment|footer|header|ad|share|related|menu|bar|promo|cookie|modal|sidebar/i;
    const boilerplate = /^(share|tweet|subscribe|sign up|log in|read more|continue reading|advertisement|sponsored|cookie|privacy|terms|all rights reserved|©|follow us|back to top|skip to content)/i;
    const maxChars = 60000;
    const clean = (value: string) => value.replace(/\s+/g, " ").trim();

    const doc = document.cloneNode(true) as Document;
    doc.querySelectorAll(noiseSelector).forEach((node) => node.remove());

    const metaTitle = doc.querySelector('meta[property="og:title"]')?.getAttribute("content") ?? doc.title;
    const siteName = clean(doc.querySelector('meta[property="og:site_name"]')?.getAttribute("content") ?? location.hostname);
    const title = clean(metaTitle) || siteName || "Article";

    const candidates = Array.from(doc.querySelectorAll("article, main, [role='main'], section, div, td"));
    let best: Element | null = null;
    let bestScore = -Infinity;

    for (const node of candidates) {
        const text = clean(node.textContent ?? "");
        if (text.length < 200 || text.length > 100000) continue;
        const paragraphs = node.querySelectorAll("p").length;
        if (paragraphs < 2) continue;
        const linkText = Array.from(node.querySelectorAll("a")).reduce((sum, a) => sum + clean(a.textContent ?? "").length, 0);
        const linkDensity = linkText / Math.max(1, text.length);
        if (linkDensity > 0.35) continue;

        const hint = `${node.className} ${node.id} ${node.getAttribute("role") ?? ""} ${node.getAttribute("aria-label") ?? ""}`;
        let score = Math.min(120, paragraphs * 3) + Math.log10(text.length) * 10 - linkDensity * 120;
        if (node.matches("article, main, [role='main']")) score += 35;
        if (positiveHint.test(hint)) score += 25;
        if (negativeHint.test(hint)) score -= 45;
        if (score > bestScore) {
            bestScore = score;
            best = node;
        }
    }

    const root = best ?? doc.body;
    const seen = new Set<string>();
    const paragraphs: string[] = [];
    let total = 0;

    const nodes = root.querySelectorAll("h1, h2, h3, h4, p, li, blockquote, pre");
    for (const node of nodes) {
        if (node.closest("a")) continue;
        const text = clean(node.textContent ?? "");
        const isHeading = /^H[1-4]$/.test(node.tagName);
        if (!text || (!isHeading && text.length < 25)) continue;
        if (boilerplate.test(text) || text.length > 4000) continue;
        if (seen.has(text)) continue;
        seen.add(text);
        const linkText = Array.from(node.querySelectorAll("a")).reduce((sum, a) => sum + clean(a.textContent ?? "").length, 0);
        if (!isHeading && linkText / Math.max(1, text.length) > 0.55) continue;
        if (total + text.length > maxChars) break;
        paragraphs.push(text);
        total += text.length + 2;
    }

    return { title, paragraphs, siteName, charCount: total };
}
