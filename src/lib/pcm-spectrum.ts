/**
 * Real-time FFT spectrum computed directly from Piper's decoded WAV PCM samples
 * at the live <audio> playback position.
 *
 * Why not Web Audio's `createMediaElementSource` + `AnalyserNode`?
 * On WebKitGTK (Linux Tauri), routing a <audio> element through MediaElementSource
 * breaks position reporting: currentTime jumps ahead by ~1.11s at preroll and the
 * `ended` event fires ~1s before the last syllable finishes playing through speakers.
 * Direct <audio> playback keeps exact position/duration/ended timing; this analyzer
 * derives true frequency-band magnitudes from the same PCM samples at that exact clock.
 */

export interface DecodedPcm {
    samples: Float32Array;
    sampleRate: number;
    duration: number;
}

export function decodeWavPcm(bytes: Uint8Array): DecodedPcm | null {
    try {
        if (bytes.byteLength < 44) return null;
        const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
        const tag = (offset: number) => String.fromCharCode(bytes[offset], bytes[offset + 1], bytes[offset + 2], bytes[offset + 3]);
        if (tag(0) !== "RIFF" || tag(8) !== "WAVE") return null;

        let offset = 12;
        let audioFormat = 0;
        let channels = 1;
        let sampleRate = 22050;
        let bitsPerSample = 16;
        let dataStart = -1;
        let dataSize = 0;

        while (offset + 8 <= bytes.byteLength) {
            const id = tag(offset);
            const size = view.getUint32(offset + 4, true);
            const body = offset + 8;
            if (body + size > bytes.byteLength) break;
            if (id === "fmt " && size >= 16) {
                audioFormat = view.getUint16(body, true);
                channels = Math.max(1, view.getUint16(body + 2, true));
                sampleRate = view.getUint32(body + 4, true);
                bitsPerSample = view.getUint16(body + 14, true);
                // WAVE_FORMAT_EXTENSIBLE: SubFormat GUID starts at byte 24 of fmt body.
                if (audioFormat === 0xfffe && size >= 40) {
                    audioFormat = view.getUint16(body + 24, true);
                }
            } else if (id === "data") {
                dataStart = body;
                dataSize = size;
                break;
            }
            offset = body + size + (size % 2);
        }

        if (dataStart < 0 || dataSize <= 0 || sampleRate <= 0) return null;
        const bytesPerSample = Math.ceil(bitsPerSample / 8);
        if (bytesPerSample <= 0) return null;
        const frameCount = Math.floor(dataSize / (bytesPerSample * channels));
        if (frameCount <= 0) return null;

        const samples = new Float32Array(frameCount);
        let p = dataStart;
        for (let i = 0; i < frameCount; i++) {
            let sum = 0;
            for (let c = 0; c < channels; c++) {
                if (audioFormat === 3 && bitsPerSample === 32) {
                    sum += view.getFloat32(p, true);
                } else if (bitsPerSample === 16) {
                    sum += view.getInt16(p, true) / 32768;
                } else if (bitsPerSample === 24) {
                    const v = bytes[p] | (bytes[p + 1] << 8) | (bytes[p + 2] << 16);
                    sum += ((v & 0x800000) !== 0 ? v - 0x1000000 : v) / 8388608;
                } else if (bitsPerSample === 32) {
                    sum += view.getInt32(p, true) / 2147483648;
                } else if (bitsPerSample === 8) {
                    sum += (bytes[p] - 128) / 128;
                }
                p += bytesPerSample;
            }
            samples[i] = sum / channels;
        }

        return { samples, sampleRate, duration: frameCount / sampleRate };
    } catch {
        return null;
    }
}

interface FftTables {
    cos: Float32Array;
    sin: Float32Array;
    rev: Uint32Array;
    window: Float32Array;
    norm: number;
}

const fftTableCache = new Map<number, FftTables>();

function getFftTables(size: number): FftTables {
    const cached = fftTableCache.get(size);
    if (cached) return cached;

    const cos = new Float32Array(size / 2);
    const sin = new Float32Array(size / 2);
    for (let i = 0; i < size / 2; i++) {
        cos[i] = Math.cos((-2 * Math.PI * i) / size);
        sin[i] = Math.sin((-2 * Math.PI * i) / size);
    }

    const rev = new Uint32Array(size);
    let bits = 0;
    while (1 << bits < size) bits++;
    for (let i = 0; i < size; i++) {
        let r = 0;
        for (let b = 0; b < bits; b++) {
            if ((i & (1 << b)) !== 0) r |= 1 << (bits - 1 - b);
        }
        rev[i] = r;
    }

    const window = new Float32Array(size);
    let winSum = 0;
    for (let i = 0; i < size; i++) {
        window[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (size - 1)));
        winSum += window[i];
    }
    const norm = winSum > 0 ? 2 / winSum : 2 / size;

    const tables = { cos, sin, rev, window, norm };
    fftTableCache.set(size, tables);
    return tables;
}

function fftInPlace(re: Float32Array, im: Float32Array, tables: FftTables) {
    const n = re.length;
    for (let i = 0; i < n; i++) {
        const j = tables.rev[i];
        if (j > i) {
            const tr = re[i];
            re[i] = re[j];
            re[j] = tr;
            const ti = im[i];
            im[i] = im[j];
            im[j] = ti;
        }
    }

    for (let len = 2; len <= n; len <<= 1) {
        const half = len >> 1;
        const step = n / len;
        for (let i = 0; i < n; i += len) {
            for (let j = 0, k = 0; j < half; j++, k += step) {
                const wr = tables.cos[k];
                const wi = tables.sin[k];
                const a = i + j;
                const b = a + half;
                const xr = re[b] * wr - im[b] * wi;
                const xi = re[b] * wi + im[b] * wr;
                re[b] = re[a] - xr;
                im[b] = im[a] - xi;
                re[a] += xr;
                im[a] += xi;
            }
        }
    }
}

export interface SpectrumSource {
    readonly fftSize: number;
    readonly sampleRate: number;
    getByteFrequencyData(out: Uint8Array): void;
    /** Smoothed speech loudness (0..1) at the current playback position. */
    getVoiceLevel?: () => number;
}

/**
 * Frequency-domain analyzer fed by PCM samples at the current playback time.
 */
export class PcmSpectrumAnalyzer implements SpectrumSource {
    readonly fftSize: number;
    readonly sampleRate: number;
    private readonly pcm: DecodedPcm;
    private readonly getPlaybackSeconds: () => number;
    private readonly re: Float32Array;
    private readonly im: Float32Array;
    private readonly tables: FftTables;

    constructor(pcm: DecodedPcm, getPlaybackSeconds: () => number, fftSize = 1024) {
        this.pcm = pcm;
        this.fftSize = fftSize;
        this.sampleRate = pcm.sampleRate;
        this.getPlaybackSeconds = getPlaybackSeconds;
        this.re = new Float32Array(fftSize);
        this.im = new Float32Array(fftSize);
        this.tables = getFftTables(fftSize);
    }

    getByteFrequencyData(out: Uint8Array) {
        out.fill(0);
        const { samples } = this.pcm;
        if (samples.length === 0) return;

        const n = this.fftSize;
        // Sample a window centered slightly ahead of currentTime to match speaker latency.
        const center = (this.getPlaybackSeconds() + 0.035) * this.sampleRate;
        const start = Math.round(center - n / 2);
        const { window } = this.tables;

        for (let i = 0; i < n; i++) {
            const idx = start + i;
            const s = idx >= 0 && idx < samples.length ? samples[idx] : 0;
            this.re[i] = s * window[i];
            this.im[i] = 0;
        }

        fftInPlace(this.re, this.im, this.tables);

        const bins = Math.min(out.length, n / 2);
        for (let k = 1; k < bins; k++) {
            const mag = Math.hypot(this.re[k], this.im[k]) * this.tables.norm;
            const db = 20 * Math.log10(mag + 1e-9);
            // Map speech formant dynamic range (-64 dB .. -18 dB) into 0..255 like AnalyserNode.
            const v = Math.round(((db - -64) / (-18 - -64)) * 255);
            out[k] = v < 0 ? 0 : v > 255 ? 255 : v;
        }
    }

    /**
     * Short-time RMS energy (±20 ms window at the playback position) converted to a
     * perceptual 0..1 loudness value. Silence / pauses between sentences return 0,
     * so equalizer bars stay calm instead of dancing on background noise.
     */
    getVoiceLevel(): number {
        const { samples, sampleRate } = this.pcm;
        if (samples.length === 0) return 0;
        const center = (this.getPlaybackSeconds() + 0.035) * sampleRate;
        const half = Math.max(64, Math.round(0.02 * sampleRate));
        const start = Math.max(0, Math.round(center) - half);
        const end = Math.min(samples.length, Math.round(center) + half);
        if (end <= start) return 0;

        let sumSq = 0;
        for (let i = start; i < end; i++) {
            const s = samples[i];
            sumSq += s * s;
        }
        const rms = Math.sqrt(sumSq / (end - start));
        if (rms < 0.005) return 0;
        // Perceptual curve: soft speech (rms ~0.02) -> ~0.35, normal speech (~0.08) -> ~0.75, loud -> 1.
        const norm = Math.min(1, Math.pow(Math.min(1, rms / 0.22), 0.62));
        return norm;
    }
}
