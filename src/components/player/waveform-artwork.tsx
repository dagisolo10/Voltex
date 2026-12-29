import type { SpectrumSource } from "@/lib/pcm-spectrum";
import { useEffect, useRef, type RefObject } from "react";

export interface WaveformArtworkProps {
    analyserRef: RefObject<SpectrumSource | null>;
    active: boolean;
    className?: string;
    barCount?: number;
}

const DEFAULT_BAR_COUNT = 40;
const REST_BAR_HEIGHT = 4.5;

/**
 * Live voice equalizer strip (centered rounded bars on a transparent background).
 *
 * Bars are driven strictly by the actual PCM waveform at the live <audio> position:
 *  - per-bar energy comes from log-spaced speech formant bands (110 Hz – 4.6 kHz),
 *  - overall swell follows real voice loudness (RMS envelope), so bars rise and fall
 *    with syllables instead of dancing randomly,
 *  - neighboring bands are blended spatially and smoothed in time (fast attack,
 *    gentle release) to prevent single-bin jitter,
 *  - during pauses or when paused/stopped, every bar settles to the same low rest
 *    height (no static silhouette, no idle animation).
 */
export default function WaveformArtwork({ analyserRef, active, className = "", barCount = DEFAULT_BAR_COUNT }: WaveformArtworkProps) {
    const wrapRef = useRef<HTMLDivElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const heightsRef = useRef<number[]>(Array.from({ length: barCount }, () => REST_BAR_HEIGHT));

    useEffect(() => {
        if (heightsRef.current.length !== barCount) {
            heightsRef.current = Array.from({ length: barCount }, () => REST_BAR_HEIGHT);
        }
    }, [barCount]);

    useEffect(() => {
        const canvas = canvasRef.current;
        const wrap = wrapRef.current;
        if (!canvas || !wrap) return;
        const ctx = canvas.getContext("2d");
        if (!ctx) return;

        let cssW = wrap.clientWidth || 300;
        let cssH = wrap.clientHeight || 40;
        const resize = () => {
            const w = wrap.clientWidth || cssW;
            const h = wrap.clientHeight || cssH;
            cssW = w;
            cssH = h;
            const dpr = Math.min(3, window.devicePixelRatio || 1);
            canvas.width = Math.max(1, Math.round(w * dpr));
            canvas.height = Math.max(1, Math.round(h * dpr));
        };
        resize();
        const ro = new ResizeObserver(resize);
        ro.observe(wrap);

        const heights = heightsRef.current;
        let freqData = new Uint8Array(512);
        let levels = new Float32Array(barCount);
        let smoothed = new Float32Array(barCount);
        let rafId = 0;

        const drawFrame = () => {
            const dpr = Math.min(3, window.devicePixelRatio || 1);
            ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
            ctx.clearRect(0, 0, cssW, cssH);

            const gapRatio = 0.34;
            const pitch = cssW / barCount;
            const barW = Math.max(2, Math.min(4, pitch * gapRatio));
            const maxBarH = Math.max(REST_BAR_HEIGHT, cssH - 4);
            const midY = cssH / 2;

            for (let i = 0; i < barCount; i++) {
                const h = Math.max(REST_BAR_HEIGHT, Math.min(maxBarH, heights[i]));
                const energy = Math.min(1, Math.max(0, (h - REST_BAR_HEIGHT) / Math.max(1, maxBarH - REST_BAR_HEIGHT)));
                const cx = pitch * (i + 0.5);
                ctx.fillStyle = `rgba(214, 214, 214, ${(0.58 + 0.42 * energy).toFixed(3)})`;
                ctx.beginPath();
                ctx.roundRect(cx - barW / 2, midY - h / 2, barW, h, barW / 2);
                ctx.fill();
            }
        };

        const tick = () => {
            const analyser = analyserRef.current;
            const useLiveAudio = active && analyser != null;
            let maxDelta = 0;

            if (useLiveAudio && analyser) {
                const needed = Math.max(64, analyser.fftSize / 2);
                if (freqData.length !== needed) freqData = new Uint8Array(needed);
                analyser.getByteFrequencyData(freqData);
                const voice = analyser.getVoiceLevel ? analyser.getVoiceLevel() : 0.5;
                const binHz = analyser.sampleRate / analyser.fftSize;

                for (let i = 0; i < barCount; i++) {
                    const t0 = i / barCount;
                    const t1 = (i + 1) / barCount;
                    // Log-spaced speech formant bands: 110 Hz .. 4600 Hz.
                    const fStart = 110 * Math.pow(4600 / 110, t0);
                    const fEnd = 110 * Math.pow(4600 / 110, t1);
                    const startBin = Math.max(1, Math.floor(fStart / binHz));
                    const endBin = Math.min(freqData.length - 1, Math.max(startBin + 1, Math.ceil(fEnd / binHz)));
                    let sum = 0;
                    let count = 0;
                    for (let b = startBin; b < endBin; b++) {
                        sum += freqData[b];
                        count++;
                    }
                    const band = count > 0 ? sum / count / 255 : 0;
                    // Noise/silence gate: below threshold means no voice in this band -> flat rest.
                    const gated = band < 0.16 ? 0 : (band - 0.16) / 0.84;
                    // Couple to real voice loudness so bars breathe with syllables together.
                    const level = Math.pow(gated, 0.92) * (0.45 + 0.75 * voice);
                    levels[i] = Math.min(1, level);
                }

                // Spatial 3-tap smoothing so adjacent bars flow together instead of spiking alone.
                for (let i = 0; i < barCount; i++) {
                    const left = levels[Math.max(0, i - 1)];
                    const mid = levels[i];
                    const right = levels[Math.min(barCount - 1, i + 1)];
                    smoothed[i] = left * 0.2 + mid * 0.6 + right * 0.2;
                }
            } else {
                smoothed.fill(0);
            }

            const maxH = Math.max(REST_BAR_HEIGHT, cssH - 4);
            for (let i = 0; i < barCount; i++) {
                const level = smoothed[i];
                const target = level < 0.015 ? REST_BAR_HEIGHT : REST_BAR_HEIGHT + level * (maxH - REST_BAR_HEIGHT);
                const ease = target > heights[i] ? 0.36 : 0.16;
                const next = heights[i] + (target - heights[i]) * ease;
                const delta = Math.abs(next - heights[i]);
                if (delta > maxDelta) maxDelta = delta;
                heights[i] = delta < 0.04 ? target : next;
            }

            drawFrame();
            if (active || maxDelta > 0.04) {
                rafId = requestAnimationFrame(tick);
            }
        };

        drawFrame();
        rafId = requestAnimationFrame(tick);

        return () => {
            cancelAnimationFrame(rafId);
            ro.disconnect();
        };
    }, [active, analyserRef, barCount]);

    return (
        <div ref={wrapRef} className={`relative overflow-hidden ${className}`} aria-hidden="true">
            <canvas ref={canvasRef} className="block h-full w-full" />
        </div>
    );
}
