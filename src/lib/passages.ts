export interface SegmentTiming {
    index: number;
    charStart: number;
    charEnd: number;
    startSec: number;
    endSec: number;
}

export interface PassageSynthesisInfo {
    audioPath: string;
    passageKey: string;
    voiceKey: string;
    durationSec: number;
    sampleRate: number;
    segments: SegmentTiming[];
    historyId?: string | null;
}

export function findActiveSegment(segments: SegmentTiming[] | undefined, time: number): number {
    if (!segments || segments.length === 0) return -1;
    if (time <= segments[0].startSec) return segments[0].index;
    let low = 0;
    let high = segments.length - 1;
    while (low <= high) {
        const mid = (low + high) >> 1;
        const seg = segments[mid];
        if (time < seg.startSec) high = mid - 1;
        else if (time >= seg.endSec) low = mid + 1;
        else return seg.index;
    }
    return segments[segments.length - 1].index;
}
