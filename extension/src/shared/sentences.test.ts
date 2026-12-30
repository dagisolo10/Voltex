import { expect, test } from "bun:test";
import { readFileSync } from "node:fs";

import { splitSentences } from "./sentences";

const fixture = JSON.parse(readFileSync(new URL("../../../tests/fixtures/sentences.json", import.meta.url), "utf8")) as Array<{
    text: string;
    sentences: string[];
}>;

test("matches shared sentence fixture", () => {
    for (const { text, sentences } of fixture) {
        const actual = splitSentences(text);
        expect(actual.map((s) => s.text)).toEqual(sentences);
        for (const span of actual) {
            expect(text.slice(span.charStart, span.charEnd)).toBe(span.text);
        }
        expect(actual.map((s) => s.index)).toEqual(sentences.map((_, i) => i));
    }
});

test("caps oversized sentences while preserving offsets", () => {
    const text = `${"word ".repeat(140)}and more.`;
    const spans = splitSentences(text);
    expect(spans.length).toBeGreaterThanOrEqual(3);
    for (const span of spans) {
        expect(span.text.length).toBeLessThanOrEqual(320);
        expect(text.slice(span.charStart, span.charEnd)).toBe(span.text);
    }
});
