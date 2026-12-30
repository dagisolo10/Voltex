import pauseSvgRaw from "../../public/svgs/pause.svg?raw";
import playSvgRaw from "../../public/svgs/play.svg?raw";
import stopSvgRaw from "../../public/svgs/stop.svg?raw";
import { isReadRequest, type VoltexReadResponse } from "../shared/messages";

const HOST_ID = "voltex-reader-root";

type PlayerState = "idle" | "playing" | "paused";

function ensureHost(): { host: HTMLDivElement; shadow: ShadowRoot; root: HTMLDivElement } {
    let host = document.getElementById(HOST_ID) as HTMLDivElement | null;
    if (host && host.shadowRoot) {
        return {
            host,
            shadow: host.shadowRoot,
            root: host.shadowRoot.querySelector<HTMLDivElement>("[data-voltex-root]")!,
        };
    }
    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.all = "initial";
    host.style.position = "fixed";
    host.style.right = "18px";
    host.style.bottom = "18px";
    host.style.zIndex = "2147483647";
    const shadow = host.attachShadow({ mode: "open" });
    const style = document.createElement("style");
    style.textContent = `
    :host { all: initial; }
    .card {
      width: 340px; color: #f5f5f3; font-family: Inter, system-ui, -apple-system, Segoe UI, sans-serif;
      background: #1b1b1b; border: 1px solid rgba(255,255,255,0.08); border-radius: 22px;
      box-shadow: 0 28px 60px -18px rgba(0,0,0,.8), 0 10px 24px -10px rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.08);
      padding: 14px 14px 12px; box-sizing: border-box;
    }
    .row { display:flex; align-items:center; gap:10px; }
    .between { justify-content: space-between; }
    .brand { font-size: 12px; font-weight: 700; color: #f0f0ee; letter-spacing: .01em; }
    .status { font-size: 11px; color: #a8a8a2; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; max-width: 240px; }
    .dot { width:7px; height:7px; border-radius:999px; background:#9a9a94; flex: 0 0 auto; }
    .dot.playing { background:#eb5f2f; box-shadow: 0 0 0 4px rgba(235,95,47,.12); }
    .dot.paused { background:#e5b454; }
    .btn {
      appearance:none; border:0; cursor:pointer; color:#2f2f2f; background: linear-gradient(180deg,#ffffff 0%,#f0f0ec 100%);
      border-radius: 999px; width: 30px; height: 30px; display:inline-flex; align-items:center; justify-content:center;
      box-shadow: 0 6px 14px -3px rgba(0,0,0,.3), 0 2px 5px rgba(0,0,0,.14), inset 0 1.5px 0 #fff; font-size: 13px;
      transition: transform 0.14s ease;
    }
    .btn:hover:not(:disabled) { transform: scale(1.045); }
    .btn:active:not(:disabled) { transform: scale(0.95); }
    .btn svg { display: block; flex: none; }
    .btn.primary { width: 40px; height: 40px; background: radial-gradient(circle at 50% 25%,#ffffff 0%,#f7f7f5 60%,#e8e8e3 100%); color:#222; }
    .btn.dark { color:#f2f2f2; background: linear-gradient(180deg,#303030 0%,#242424 55%,#1c1c1c 100%); box-shadow: 0 8px 18px -6px rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.16); }
    .btn:disabled { opacity:.45; cursor: default; }
    .pill {
      margin-top: 12px; background: linear-gradient(180deg,#303030 0%,#242424 55%,#1c1c1c 100%);
      border-radius: 999px; padding: 10px 12px; display:flex; align-items:center; gap:10px;
      box-shadow: 0 16px 30px -10px rgba(0,0,0,.5), inset 0 1.5px 1px rgba(255,255,255,.16), inset 0 -2px 4px rgba(0,0,0,.5);
    }
    .meta { min-width:0; flex:1; }
    .title { font-size: 13px; font-weight: 600; color:#f3f3f1; white-space: nowrap; overflow:hidden; text-overflow: ellipsis; }
    .sub { font-size: 11px; color:#9a9a95; margin-top:2px; white-space: nowrap; overflow:hidden; text-overflow: ellipsis; }
    .controls { display:flex; align-items:center; gap:8px; margin-top: 10px; }
    .rate {
      margin-left:auto; font-family: inherit; font-size:11px; color:#d8d8d3; cursor:pointer;
      background:#2a2a2a; border:1px solid rgba(255,255,255,.08); border-radius:999px; padding:6px 10px;
      transition: transform 0.14s ease;
    }
    .rate:hover { transform: scale(1.045); }
    .rate:active { transform: scale(0.95); }
    .hint { margin-top: 10px; font-size: 10px; color:#8a8a85; line-height:1.4; }
    .close { background: transparent; color:#bdbdb8; box-shadow:none; width:26px; height:26px; font-size:15px; }
  `;
    const root = document.createElement("div");
    root.className = "card";
    root.setAttribute("data-voltex-root", "true");
    shadow.append(style, root);
    document.documentElement.appendChild(host);
    return { host, shadow, root };
}

let currentText = "";
let state: PlayerState = "idle";
let rate = 1;
let voices: SpeechSynthesisVoice[] = [];

type StoredSettings = { rate?: number; voiceName?: string | null };

function loadRate() {
    try {
        chrome.storage?.local?.get("voltex-settings", (r: Record<string, unknown>) => {
            const v = r?.["voltex-settings"] as StoredSettings | undefined;
            if (v && typeof v.rate === "number") rate = Math.min(2, Math.max(0.5, v.rate));
            if (document.getElementById(HOST_ID)) render();
        });
    } catch {
        /* ignore */
    }
}
function saveRate() {
    try {
        chrome.storage?.local?.get("voltex-settings", (r: Record<string, unknown>) => {
            const cur = (r?.["voltex-settings"] ?? {}) as StoredSettings;
            chrome.storage.local.set({ "voltex-settings": { ...cur, rate } });
        });
    } catch {
        /* ignore */
    }
}

function pickVoice(): SpeechSynthesisVoice | null {
    if (!voices.length) voices = window.speechSynthesis.getVoices();
    const en = voices.filter((v) => /en(-|_|$)/i.test(v.lang));
    const preferred = en.find((v) => /natural|neural|google us english|samantha|microsoft/i.test(v.name));
    return preferred ?? en[0] ?? voices[0] ?? null;
}

function titleFor(text: string): string {
    const compact = text.replace(/\s+/g, " ").trim();
    return compact.length > 44 ? compact.slice(0, 44).trimEnd() + "…" : compact || "Selection";
}

function svgFromFile(raw: string, size: number): string {
    // Use the SVG file contents directly, keeping its own fill/stroke attributes,
    // and only set the rendered pixel size.
    return raw.replace(/<svg\b([^>]*)>/, (_match, attrs: string) => {
        const cleaned = attrs.replace(/\s(width|height)="[^"]*"/g, "").replace(/\sstyle="[^"]*"/g, "");
        return `<svg${cleaned} width="${size}" height="${size}" style="display:block" aria-hidden="true">`;
    });
}

const ICONS = {
    play: svgFromFile(playSvgRaw, 13),
    pause: svgFromFile(pauseSvgRaw, 13),
    stop: svgFromFile(stopSvgRaw, 12),
    restart: `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" style="display:block" aria-hidden="true"><path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8"/><path d="M3 3v5h5"/></svg>`,
    close: `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" stroke-width="2" style="display:block" aria-hidden="true"><path d="M18 6 6 18"/><path d="m6 6 12 12"/></svg>`,
};

function render() {
    const { root } = ensureHost();
    const label = state === "playing" ? "Playing" : state === "paused" ? "Paused" : "Ready";
    const dotClass = state === "playing" ? "dot playing" : state === "paused" ? "dot paused" : "dot";
    const canControl = currentText.trim().length > 0;
    const nextTitle = titleFor(currentText);
    root.innerHTML = `
    <div class="row between">
      <div>
        <div class="row" style="gap:8px"><span class="${dotClass}"></span><span class="brand">Voltex Reader</span></div>
        <div class="status" title="${label}">${label}${currentText ? " · selected text" : " · select text, then right-click"}</div>
      </div>
      <button class="btn close" data-act="close" title="Close" aria-label="Close">${ICONS.close}</button>
    </div>
    <div class="pill">
      <button class="btn primary" data-act="toggle" ${canControl ? "" : "disabled"} title="${state === "playing" ? "Pause" : "Play"}" aria-label="${state === "playing" ? "Pause" : "Play"}">${state === "playing" ? ICONS.pause : ICONS.play}</button>
      <div class="meta">
        <div class="title" title="${escapeHtml(nextTitle)}">${escapeHtml(nextTitle || "Read selected text aloud")}</div>
        <div class="sub">${escapeHtml(pickVoice()?.name ?? "System voice")}</div>
      </div>
    </div>
    <div class="controls">
      <button class="btn dark" data-act="restart" ${canControl ? "" : "disabled"} title="Restart" aria-label="Restart">${ICONS.restart}</button>
      <button class="btn dark" data-act="stop" ${canControl ? "" : "disabled"} title="Stop" aria-label="Stop">${ICONS.stop}</button>
      <button class="rate" data-act="rate" title="Playback speed" aria-label="Playback speed">${rate.toFixed(rate % 1 ? 2 : 0)}× speed</button>
    </div>
    <div class="hint">Tip: select text on the page, then right-click → <b>Read selection with Voltex</b>.</div>
  `;
    root.querySelector<HTMLButtonElement>('[data-act="close"]')!.onclick = () => {
        stop();
        hostRemove();
    };
    root.querySelector<HTMLButtonElement>('[data-act="toggle"]')!.onclick = () => toggle();
    root.querySelector<HTMLButtonElement>('[data-act="restart"]')!.onclick = () => restart();
    root.querySelector<HTMLButtonElement>('[data-act="stop"]')!.onclick = () => stop();
    root.querySelector<HTMLButtonElement>('[data-act="rate"]')!.onclick = () => cycleRate();
}

function escapeHtml(s: string): string {
    return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c] || c);
}

function hostRemove() {
    document.getElementById(HOST_ID)?.remove();
}

function speak(text: string) {
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(text);
    const voice = pickVoice();
    if (voice) u.voice = voice;
    u.rate = rate;
    u.pitch = 1;
    u.onstart = () => {
        state = "playing";
        render();
    };
    u.onend = () => {
        state = "idle";
        render();
    };
    u.onerror = () => {
        state = "idle";
        render();
    };
    u.onpause = () => {
        state = "paused";
        render();
    };
    u.onresume = () => {
        state = "playing";
        render();
    };
    window.speechSynthesis.speak(u);
}

function toggle() {
    if (!currentText.trim()) return;
    if (state === "playing") {
        window.speechSynthesis.pause();
        state = "paused";
        render();
        return;
    }
    if (state === "paused") {
        window.speechSynthesis.resume();
        state = "playing";
        render();
        return;
    }
    speak(currentText);
}
function restart() {
    if (currentText.trim()) {
        state = "playing";
        render();
        speak(currentText);
    }
}
function stop() {
    window.speechSynthesis.cancel();
    state = "idle";
    render();
}
function cycleRate() {
    const steps = [0.75, 1, 1.25, 1.5, 1.75, 2];
    const i = steps.indexOf(rate);
    rate = steps[(i + 1) % steps.length];
    saveRate();
    if (state === "playing" || state === "paused") {
        const was = state;
        restart();
        if (was === "paused") {
            window.speechSynthesis.pause();
            state = "paused";
            render();
        }
    } else render();
}

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse: (r: VoltexReadResponse) => void) => {
    if (!isReadRequest(message)) return;
    const text = (message.text || "").trim();
    if (!text) {
        sendResponse({ ok: false, error: "No selected text." });
        return;
    }
    currentText = text;
    loadRate();
    if (!voices.length) {
        voices = window.speechSynthesis.getVoices();
        window.speechSynthesis.onvoiceschanged = () => {
            voices = window.speechSynthesis.getVoices();
            if (document.getElementById(HOST_ID)) render();
        };
    }
    render();
    speak(text);
    sendResponse({ ok: true });
});

loadRate();
