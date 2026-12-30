import { expect, test } from "bun:test";

import { findActiveSegment, type SegmentTiming } from "./passages";

const segments: SegmentTiming[] = [
    { index: 0, charStart: 0, charEnd: 12, startSec: 0, endSec: 1.2 },
    { index: 1, charStart: 13, charEnd: 30, startSec: 1.2, endSec: 2.8 },
    { index: 2, charStart: 31, charEnd: 45, startSec: 2.8, endSec: 4.1 },
];

test("finds active segment at boundaries, inside, and after the end", () => {
    expect(findActiveSegment(undefined, 0)).toBe(-1);
    expect(findActiveSegment([], 0)).toBe(-1);
    expect(findActiveSegment(segments, 0)).toBe(0);
    expect(findActiveSegment(segments, 1.19)).toBe(0);
    expect(findActiveSegment(segments, 1.2)).toBe(1);
    expect(findActiveSegment(segments, 2.79)).toBe(1);
    expect(findActiveSegment(segments, 2.8)).toBe(2);
    expect(findActiveSegment(segments, 4.1)).toBe(2);
    expect(findActiveSegment(segments, 99)).toBe(2);
});
