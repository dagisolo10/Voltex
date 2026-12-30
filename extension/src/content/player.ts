import { createElement } from "react";
import { createRoot, type Root } from "react-dom/client";

import downIcon from "../../public/svgs/chevron-down.svg?raw";
import upIcon from "../../public/svgs/chevron-up.svg?raw";
import nextIcon from "../../public/svgs/next.svg?raw";
import pauseIcon from "../../public/svgs/pause.svg?raw";
import stopIcon from "../../public/svgs/stop.svg?raw";
import playIcon from "../../public/svgs/play.svg?raw";
import previousIcon from "../../public/svgs/previous.svg?raw";
import closeIcon from "../../public/svgs/x.svg?raw";
import heartIcon from "../../public/svgs/heart.svg?raw";
import {
    DEFAULT_SETTINGS,
    isArticleRequest,
    isPlayerControl,
    isReadRequest,
    PLAYBACK_RATES,
    statusResponse,
    VOLTEX_GET_PLAYER_STATUS,
    type PlayerState,
    type VoltexReadResponse,
    type VoltexSettings,
} from "../shared/messages";
import { ReaderSelect } from "../shared/reader-select";
import { splitSentences, type SentenceSpan } from "../shared/sentences";
import { loadSettings, saveSettings } from "../shared/storage";
import { clearPageHighlight, findParagraphElement, rangeForSentence, scrollToRange, setPageRange } from "./highlight";

const HOST_ID = "voltex-reader-root";
const VOICES_STORAGE_KEY = "voltex-web-voices";

type PlaybackItem = {
    text: string;
    title: string;
    sourceUrl: string;
    sentences: SentenceSpan[];
    paragraphElements?: Array<Element | null>;
    sentenceParagraphs?: number[];
};

type VoiceInfo = { name: string; lang: string };

let item: PlaybackItem | null = null;
let settings: VoltexSettings = { ...DEFAULT_SETTINGS };
let state: PlayerState = "idle";
let currentIndex = -1;
let activeToken = 0;
let keepAliveTimer: number | null = null;
let prepTimeout: number | null = null;
let lastCharIndex = 0;
let lastWordStartIndex = 0;
let voices: SpeechSynthesisVoice[] = [];
let ranges: Array<Range | null> = [];
let errorMessage = "";
let transcriptOpen = false;
let host: HTMLElement | null = null;
let shadow: ShadowRoot | null = null;
let settled = false;
let selectRoots: Root[] = [];

function icon(node: HTMLElement, svg: string): void {
    node.innerHTML = svg;
    const graphic = node.querySelector("svg");
    graphic?.setAttribute("aria-hidden", "true");
    graphic?.setAttribute("width", "13");
    graphic?.setAttribute("height", "13");
}

function mountSelect(parent: HTMLElement, props: Parameters<typeof ReaderSelect>[0]): void {
    const container = el("div", "voltex-select-wrap");
    parent.appendChild(container);
    const root = createRoot(container);
    selectRoots.push(root);
    root.render(createElement(ReaderSelect, { ...props, portalContainer: shadow }));
}

function disposeSelects(): void {
    for (const root of selectRoots) root.unmount();
    selectRoots = [];
}

function el<K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
}

function hostStyles(): string {
    return `
:host { all: initial; position: fixed; z-index: 2147483647; display: block; width: min(340px, calc(100vw - 24px)); }
    .voltex-card {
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

:host { all: initial; position: fixed; z-index: 2147483647; display: block; width: min(340px, calc(100vw - 24px)); }
* { box-sizing: border-box; font-family: Inter, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
.voltex-card {
  position: relative; width: 100%;
  background: #1b1b1b; color: #f2f2f0; border: 1px solid rgba(255,255,255,0.08);
  border-radius: 22px; box-shadow: 0 28px 60px -18px rgba(0,0,0,.8), 0 10px 24px -10px rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.08);
  padding: 14px 14px 12px;
  overflow: hidden; user-select: none;
}
.voltex-header { display: flex; align-items: center; gap: 8px; padding: 11px 12px 8px; cursor: grab; }
.voltex-header:active { cursor: grabbing; }
.voltex-title { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-size: 12.5px; font-weight: 600; color: #f4f3f1; }
.voltex-badge { flex: none; font-size: 10px; padding: 2px 6px; border-radius: 999px; background: rgba(235,95,47,0.18); color: #ffb99e; }
.voltex-icon { flex: none; width: 26px; height: 26px; border: 0; border-radius: 999px; background: #303030; color: #d6d6d2; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; font-size: 13px; line-height: 1; padding: 0; }
.voltex-icon { transition: transform 0.14s ease; }
.voltex-icon:hover { background: #3b3b3b; color: #fff; transform: scale(1.045); }
.voltex-icon:active { transform: scale(0.95); }
.voltex-status { display: flex; align-items: center; gap: 8px; padding: 0 14px 8px; font-size: 11.5px; color: #b4b4ae; min-height: 22px; }
.voltex-dot { width: 7px; height: 7px; border-radius: 50%; background: #eb5f2f; flex: none; }
.voltex-dot[data-state="preparing"] { position: relative; background: #eb5f2f; }
.voltex-dot[data-state="preparing"]::after { content: ""; position: absolute; inset: -3px; border: 1px solid #eb5f2f; border-radius: 50%; animation: voltex-ping 1.2s ease-out infinite; }
@keyframes voltex-ping { 0% { transform: scale(.65); opacity: 1; } 100% { transform: scale(1.7); opacity: 0; } }
@media (prefers-reduced-motion: reduce) { .voltex-dot[data-state="preparing"]::after { animation: none; } }
.voltex-dot[data-state="idle"] { background: #7d7d77; }
.voltex-dot[data-state="paused"] { background: #d4a24c; }
.voltex-dot[data-state="error"] { background: #ef5d4f; }
.voltex-status-text { flex: 1; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.voltex-sentence { display: flex; align-items: flex-start; gap: 8px; margin: 0 12px 10px; padding: 8px 10px; border-radius: 12px; background: rgba(235,95,47,0.12); border: 1px solid rgba(235,95,47,0.24); text-align: left; width: calc(100% - 24px); color: #fff0e8; font-size: 12px; line-height: 1.45; cursor: pointer; }
.voltex-sentence:hover { background: rgba(235,95,47,0.18); }
.voltex-sentence-bar { width: 3px; align-self: stretch; border-radius: 2px; background: #eb5f2f; flex: none; }
.voltex-sentence-text { flex: 1; display: -webkit-box; -webkit-line-clamp: 2; -webkit-box-orient: vertical; overflow: hidden; user-select: text; }
.voltex-progress { margin: 0 12px 8px; height: 4px; border-radius: 999px; background: #383838; overflow: hidden; cursor: pointer; }
.voltex-progress-fill { height: 100%; background: #eb5f2f; border-radius: 999px; }
.voltex-controls { display: flex; align-items: center; gap: 6px; padding: 0 12px 10px; }
.voltex-btn { border: 0; border-radius: 999px; height: 30px; min-width: 30px; padding: 0 9px; background: #323232; color: #e8e8e4; display: inline-flex; align-items: center; justify-content: center; cursor: pointer; font-size: 12px; transition: transform 0.14s ease; }
.voltex-btn:hover:not(:disabled) { background: #3f3f3f; transform: scale(1.045); }
.voltex-btn:active:not(:disabled) { transform: scale(0.95); }
.voltex-btn:disabled { opacity: 0.4; cursor: default; }
.voltex-play { width: 38px; height: 38px; min-width: 38px; background: #f4f4f2; color: #1e1e1e; font-size: 15px; font-weight: 700; }
.voltex-play:hover:not(:disabled) { background: #fff; }
.voltex-spacer { flex: 1; }
.voltex-select { border: 0; border-radius: 999px; height: 28px; padding: 0 8px; background: #323232; color: #e8e8e4; font-size: 11px; max-width: 108px; cursor: pointer; transition: transform 0.14s ease; }
.voltex-select:hover { transform: scale(1.045); }
.voltex-select:active { transform: scale(0.95); }
.voltex-select option { background: #242424; color: #f2f2f0; }
.voltex-select-wrap { min-width: 0; }

[data-slot="select-trigger"] { display: flex; align-items: center; justify-content: space-between; gap: 5px; width: 100%; height: 30px; padding: 0 8px; border: 1px solid #414141; border-radius: 999px; background: #303030; color: #f0f0ee; font-size: 11px; cursor: pointer; }
[data-slot="select-trigger"]:hover { background: #3b3b3b; }
[data-slot="select-value"] { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
[data-slot="select-trigger"] svg { width: 12px; height: 12px; flex: none; }
[data-slot="select-positioner"] { z-index: 2147483647; }
[data-slot="select-indicator"] { position: absolute; right: 6px; }
[data-slot="select-content"] { background: #292929; color: #f0f0ee; border: 1px solid #454545; border-radius: 12px; padding: 4px; min-width: 130px; max-height: 230px; overflow: auto; z-index: 2147483647; box-shadow: 0 10px 24px #0008; }
[data-slot="select-item"] { position: relative; display: flex; align-items: center; padding: 6px 24px 6px 8px; border-radius: 7px; font-size: 11px; cursor: pointer; }
[data-slot="select-item"][data-highlighted] { background: #414141; }
[data-slot="select-item"] svg { width: 11px; height: 11px; }
[data-slot="select-scroll-up-button"], [data-slot="select-scroll-down-button"] { display: none; }
.voltex-tools { display: flex; align-items: center; gap: 6px; padding: 0 12px 11px; border-top: 1px solid rgba(255,255,255,0.07); padding-top: 9px; }
.voltex-tool { border: 1px solid rgba(255,255,255,0.1); border-radius: 999px; height: 25px; padding: 0 8px; background: transparent; color: #b8b8b2; font-size: 10.5px; cursor: pointer; display: inline-flex; align-items: center; gap: 4px; }
.voltex-tool[aria-pressed="true"] { color: #ffb99e; background: rgba(235,95,47,0.14); border-color: rgba(235,95,47,0.3); }
.voltex-tool { transition: transform 0.14s ease; }
.voltex-tool:hover { color: #fff; transform: scale(1.045); }
.voltex-tool:active { transform: scale(0.95); }
.voltex-transcript { max-height: 180px; overflow-y: auto; margin: 0 12px 12px; padding: 8px 10px; border-radius: 12px; background: #1a1a1a; border: 1px solid rgba(255,255,255,0.07); font-size: 12px; line-height: 1.55; color: #bcbcb6; user-select: text; }
.voltex-transcript[hidden] { display: none; }
.voltex-ts { cursor: pointer; border-radius: 4px; padding: 1px 2px; }
.voltex-ts:hover { background: rgba(255,255,255,0.07); color: #fff; }
.voltex-ts[data-active="true"] { background: rgba(235,95,47,0.28); color: #fff3ee; }
.voltex-card[data-collapsed="true"] .voltex-status,
.voltex-card[data-collapsed="true"] .voltex-sentence,
.voltex-card[data-collapsed="true"] .voltex-progress,
.voltex-card[data-collapsed="true"] .voltex-controls,
.voltex-card[data-collapsed="true"] .voltex-tools,
.voltex-card[data-collapsed="true"] .voltex-transcript { display: none; }
.voltex-card[data-collapsed="true"] .voltex-header { padding-bottom: 11px; }
.voltex-select-row { display: flex; gap: 8px; margin-top: 9px; }
.voltex-select-row .voltex-select-wrap { flex: 1; }
.voltex-controls .voltex-select-wrap { margin-left: auto; }
.voltex-favorite[aria-pressed="true"] { color: #ff7957; }
.voltex-favorite[aria-pressed="true"] svg { fill: currentColor; }
.voltex-brand { min-width: 0; flex: 1; }
.voltex-brand-row { display: flex; align-items: center; gap: 8px; }
.voltex-brand-row .voltex-title { flex: none; }
/* Main-branch card, with the new controls arranged below the player. */
.voltex-header { padding: 0; gap: 8px; }
.voltex-title { font-size: 12px; font-weight: 700; }
.voltex-icon { background: transparent; color: #bdbdb8; }
.voltex-status { padding: 2px 0 0; min-height: 14px; gap: 7px; font-size: 11px; }
.voltex-status .voltex-icon { width: 20px; height: 20px; }
.voltex-pill { margin-top: 12px; background: linear-gradient(180deg,#303030 0%,#242424 55%,#1c1c1c 100%); border-radius: 999px; padding: 10px 12px; display: flex; align-items: center; gap: 10px; box-shadow: 0 16px 30px -10px rgba(0,0,0,.5), inset 0 1.5px 1px rgba(255,255,255,.16), inset 0 -2px 4px rgba(0,0,0,.5); }
.voltex-pill .voltex-play { width: 40px; height: 40px; min-width: 40px; background: radial-gradient(circle at 50% 25%,#fff 0%,#f7f7f5 60%,#e8e8e3 100%); box-shadow: 0 6px 14px -3px rgba(0,0,0,.3), inset 0 1.5px 0 #fff; }
.voltex-meta { min-width: 0; flex: 1; cursor: pointer; border: 0; background: transparent; text-align: left; padding: 0; }
.voltex-meta-title { display: block; font-size: 13px; font-weight: 600; color: #f3f3f1; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.voltex-meta-sub { display: block; font-size: 11px; color: #9a9a95; margin-top: 2px; white-space: nowrap; overflow: hidden; text-overflow: ellipsis; }
.voltex-controls { gap: 8px; padding: 0; margin-top: 10px; }
.voltex-controls .voltex-btn { width: 30px; min-width: 30px; height: 30px; padding: 0; color: #f2f2f2; background: linear-gradient(180deg,#303030,#242424 55%,#1c1c1c); box-shadow: 0 8px 18px -6px rgba(0,0,0,.55), inset 0 1px 0 rgba(255,255,255,.16); }
.voltex-controls .voltex-btn:hover:not(:disabled) { background: #3b3b3b; }
.voltex-progress { margin: 9px 2px 0; height: 3px; }
.voltex-card[data-collapsed="true"] .voltex-select-row,
.voltex-card[data-collapsed="true"] .voltex-pill,
.voltex-card[data-collapsed="true"] .voltex-progress { display: none; }
.voltex-card[data-collapsed="true"] .voltex-header { padding: 0; }
.voltex-card[data-collapsed="true"] .voltex-status { display: none; }

`;
}

function ensureHost(): void {
    if (host?.isConnected && shadow) return;
    host = document.getElementById(HOST_ID);
    if (!host) {
        host = document.createElement("div");
        host.id = HOST_ID;
        host.setAttribute("data-voltex-ignore", "");
        document.documentElement.appendChild(host);
    }
    shadow = host.shadowRoot ?? host.attachShadow({ mode: "open" });
    const style = el("style");
    style.textContent = hostStyles();
    shadow.replaceChildren(style);
    const card = el("div", "voltex-card");
    shadow.appendChild(card);
    applyPosition();
    render();
}

function applyPosition(): void {
    if (!host) return;
    const width = Math.min(340, window.innerWidth - 24);
    const height = host.offsetHeight || 200;
    const pos = settings.playerPos;
    const x = pos ? Math.max(8, Math.min(pos.x, window.innerWidth - width - 8)) : window.innerWidth - width - 16;
    const y = pos ? Math.max(8, Math.min(pos.y, window.innerHeight - height - 8)) : Math.max(8, window.innerHeight - height - 16);
    host.style.left = `${x}px`;
    host.style.top = `${y}px`;
    host.style.right = "auto";
    host.style.bottom = "auto";
}

function saveCurrentPosition(): void {
    if (!host) return;
    const { x, y } = host.getBoundingClientRect();
    if (settings.playerPos?.x === x && settings.playerPos?.y === y) return;
    void saveSettings({ playerPos: { x, y } });
    settings.playerPos = { x, y };
}

function card(): HTMLElement | null {
    return shadow?.querySelector<HTMLElement>(".voltex-card") ?? null;
}

function statusText(): string {
    if (state === "preparing") return "Preparing speech…";
    if (state === "error") return errorMessage || "Playback failed";
    const count = item?.sentences.length ?? 0;
    const num = Math.max(1, currentIndex + 1);
    if (state === "playing") return `Playing · sentence ${num} of ${count}`;
    if (state === "paused") return `Paused · sentence ${num} of ${count}`;
    if (settled && count > 0) return `Finished · ${count} sentences`;
    return `${count} sentences ready`;
}

function currentSentenceText(): string {
    if (!item || currentIndex < 0) return "";
    return item.sentences[currentIndex]?.text ?? "";
}

function render(): void {
    const root = card();
    if (!root) return;
    root.dataset.collapsed = String(settings.collapsed);
    disposeSelects();
    root.replaceChildren();

    const header = el("div", "voltex-header");
    const title = el("div", "voltex-title", "Voltex Reader");
    title.title = item?.title || "Voltex Reader";
    const brand = el("div", "voltex-brand");
    const brandRow = el("div", "voltex-brand-row");
    brandRow.appendChild(title);
    brand.appendChild(brandRow);
    header.appendChild(brand);

    const collapseBtn = el("button", "voltex-icon");
    icon(collapseBtn, settings.collapsed ? downIcon : upIcon);
    collapseBtn.type = "button";
    collapseBtn.title = settings.collapsed ? "Expand player" : "Collapse player";
    collapseBtn.setAttribute("aria-label", collapseBtn.title);
    collapseBtn.onclick = () => {
        void saveSettings({ collapsed: !settings.collapsed });
        settings.collapsed = !settings.collapsed;
        render();
        applyPosition();
    };
    header.appendChild(collapseBtn);

    const closeBtn = el("button", "voltex-icon");
    icon(closeBtn, closeIcon);
    closeBtn.type = "button";
    closeBtn.title = "Close player";
    closeBtn.setAttribute("aria-label", "Close player");
    closeBtn.onclick = () => control("close");
    header.appendChild(closeBtn);

    let dragging = false;
    let dragStart = { x: 0, y: 0, left: 0, top: 0 };
    header.onpointerdown = (e) => {
        if ((e.target as HTMLElement).closest("button")) return;
        dragging = true;
        dragStart = { x: e.clientX, y: e.clientY, left: host?.getBoundingClientRect().left ?? 0, top: host?.getBoundingClientRect().top ?? 0 };
        header.setPointerCapture(e.pointerId);
    };
    header.onpointermove = (e) => {
        if (!dragging || !host) return;
        const width = host.getBoundingClientRect().width;
        const x = Math.max(8, Math.min(dragStart.left + e.clientX - dragStart.x, window.innerWidth - width - 8));
        const y = Math.max(8, Math.min(dragStart.top + e.clientY - dragStart.y, window.innerHeight - 60));
        host.style.left = `${x}px`;
        host.style.top = `${y}px`;
    };
    header.onpointerup = () => {
        if (!dragging) return;
        dragging = false;
        saveCurrentPosition();
    };
    root.appendChild(header);

    const status = el("div", "voltex-status");
    const dot = el("span", "voltex-dot");
    dot.dataset.state = state;
    brandRow.prepend(dot);
    status.appendChild(el("span", "voltex-status-text", statusText()));
    if (state === "preparing") {
        const cancel = el("button", "voltex-icon");
        icon(cancel, closeIcon);
        cancel.type = "button";
        cancel.title = "Cancel preparation";
        cancel.setAttribute("aria-label", "Cancel preparation");
        cancel.onclick = () => control("stop");
        status.appendChild(cancel);
    }
    brand.appendChild(status);

    const total = item?.sentences.length ?? 0;
    const progress = el("div", "voltex-progress");
    progress.setAttribute("role", "slider");
    progress.setAttribute("aria-label", "Sentence position");
    progress.setAttribute("aria-valuemin", "0");
    progress.setAttribute("aria-valuemax", String(Math.max(1, total)));
    progress.setAttribute("aria-valuenow", String(Math.max(0, currentIndex + 1)));
    const fill = el("div", "voltex-progress-fill");
    fill.style.width = total > 0 ? `${((Math.max(0, currentIndex + 1) / total) * 100).toFixed(1)}%` : "0%";
    progress.appendChild(fill);
    progress.onclick = (e) => {
        if (!item || item.sentences.length === 0) return;
        const rect = progress.getBoundingClientRect();
        const fraction = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
        void seekSentence(Math.floor(fraction * item.sentences.length));
    };

    const controls = el("div", "voltex-controls");
    const prevBtn = el("button", "voltex-btn");
    icon(prevBtn, previousIcon);
    prevBtn.type = "button";
    prevBtn.title = "Previous sentence";
    prevBtn.setAttribute("aria-label", "Previous sentence");
    prevBtn.disabled = !item || state === "preparing";
    prevBtn.onclick = () => control("prev");

    const playBtn = el("button", "voltex-btn voltex-play");
    icon(playBtn, state === "playing" ? pauseIcon : playIcon);
    playBtn.type = "button";
    playBtn.title = state === "playing" ? "Pause" : "Play";
    playBtn.setAttribute("aria-label", playBtn.title);
    playBtn.disabled = !item || state === "preparing";
    playBtn.onclick = () => control("toggle");
    const pill = el("div", "voltex-pill");
    pill.appendChild(playBtn);
    const meta = el("button", "voltex-meta");
    meta.type = "button";
    meta.title = "Show or hide transcript";
    meta.appendChild(el("span", "voltex-meta-title", item?.title || "Read selected text aloud"));
    meta.appendChild(el("span", "voltex-meta-sub", settings.voiceName || pickVoice()?.name || "System voice"));
    meta.onclick = () => {
        transcriptOpen = !transcriptOpen;
        render();
    };
    pill.appendChild(meta);
    root.appendChild(pill);
    root.appendChild(progress);
    controls.appendChild(prevBtn);

    const nextBtn = el("button", "voltex-btn");
    icon(nextBtn, nextIcon);
    nextBtn.type = "button";
    nextBtn.title = "Next sentence";
    nextBtn.setAttribute("aria-label", "Next sentence");
    nextBtn.disabled = !item || state === "preparing";
    nextBtn.onclick = () => control("next");
    controls.appendChild(nextBtn);
    const restartBtn = el("button", "voltex-btn");
    icon(
        restartBtn,
        `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 12a9 9 0 1 0 9-9 9 9 0 0 0-6.7 2.7L3 8"/><path d="M3 3v5h5"/></svg>`,
    );
    restartBtn.title = "Restart";
    restartBtn.setAttribute("aria-label", "Restart");
    restartBtn.onclick = () => control("restart");
    controls.appendChild(restartBtn);
    const stopBtn = el("button", "voltex-btn");
    icon(stopBtn, stopIcon);
    stopBtn.title = "Stop";
    stopBtn.setAttribute("aria-label", "Stop");
    stopBtn.onclick = () => control("stop");
    controls.appendChild(stopBtn);

    const selectRow = el("div", "voltex-select-row");
    mountSelect(controls, {
        value: String(settings.rate),
        label: "Playback speed",
        options: PLAYBACK_RATES.map((rate) => ({ value: String(rate), label: `${rate}×` })),
        onChange: (value) => void setRate(Number(value)),
    });
    mountSelect(selectRow, {
        value: settings.voiceName ?? "default",
        label: "Reading voice",
        options: [
            { value: "default", label: "Default voice" },
            ...[...voices]
                .sort((a, b) => Number(settings.favoriteVoices.includes(b.name)) - Number(settings.favoriteVoices.includes(a.name)) || a.name.localeCompare(b.name))
                .map((voice) => ({
                    value: voice.name,
                    label: `${settings.favoriteVoices.includes(voice.name) ? "Favorite · " : ""}${voice.name}`,
                })),
        ],
        onChange: (value) => void setVoice(value === "default" ? null : value),
    });
    const favoriteName = settings.voiceName ?? pickVoice()?.name ?? null;
    const isFavorite = !!favoriteName && settings.favoriteVoices.includes(favoriteName);
    const favoriteBtn = el("button", "voltex-icon voltex-favorite");
    favoriteBtn.type = "button";
    icon(favoriteBtn, heartIcon);
    favoriteBtn.disabled = !favoriteName;
    favoriteBtn.setAttribute("aria-pressed", String(isFavorite));
    favoriteBtn.title = isFavorite ? "Remove favorite voice" : "Favorite voice";
    favoriteBtn.setAttribute("aria-label", favoriteBtn.title);
    favoriteBtn.onclick = () => {
        if (favoriteName) void toggleFavoriteVoice(favoriteName);
    };
    selectRow.appendChild(favoriteBtn);
    root.appendChild(controls);
    root.appendChild(selectRow);

    const transcript = el("div", "voltex-transcript");
    transcript.hidden = !transcriptOpen;
    transcript.setAttribute("data-part", "transcript");
    if (item) {
        item.sentences.forEach((sentence, idx) => {
            const span = el("span", "voltex-ts", `${sentence.text} `);
            span.dataset.sentenceIndex = String(idx);
            span.dataset.active = String(idx === currentIndex);
            span.onclick = () => void seekSentence(idx);
            transcript.appendChild(span);
        });
    }
    root.appendChild(transcript);
}

function refreshStatus(): void {
    const root = card();
    if (!root) return;
    const dot = root.querySelector<HTMLElement>(".voltex-dot");
    const text = root.querySelector<HTMLElement>(".voltex-status-text");
    if (dot) dot.dataset.state = state;
    if (text) text.textContent = statusText();
    const playBtn = root.querySelector<HTMLButtonElement>(".voltex-play");
    if (playBtn) {
        icon(playBtn, state === "playing" ? pauseIcon : playIcon);
        playBtn.title = state === "playing" ? "Pause" : "Play";
        playBtn.setAttribute("aria-label", playBtn.title);
        playBtn.disabled = !item || state === "preparing";
    }
    const cancel = root.querySelector<HTMLButtonElement>(".voltex-status .voltex-icon");
    if (state === "preparing" && !cancel) render();
    else if (state !== "preparing" && cancel) render();
}

function updateActiveVisuals(): void {
    const root = card();
    if (root) {
        const sentenceText = root.querySelector<HTMLElement>(".voltex-sentence-text");
        if (sentenceText) sentenceText.textContent = currentSentenceText();
        const progress = root.querySelector<HTMLElement>(".voltex-progress");
        const fill = root.querySelector<HTMLElement>(".voltex-progress-fill");
        const total = item?.sentences.length ?? 0;
        if (progress) progress.setAttribute("aria-valuenow", String(Math.max(0, currentIndex + 1)));
        if (fill) fill.style.width = total > 0 ? `${((Math.max(0, currentIndex + 1) / total) * 100).toFixed(1)}%` : "0%";
        root.querySelectorAll<HTMLElement>(".voltex-ts").forEach((span) => {
            span.dataset.active = String(Number(span.dataset.sentenceIndex) === currentIndex);
        });
        const activeSpan = root.querySelector<HTMLElement>(`.voltex-ts[data-sentence-index="${currentIndex}"]`);
        if (activeSpan && transcriptOpen) {
            const container = root.querySelector<HTMLElement>(".voltex-transcript");
            if (container) {
                const top = activeSpan.offsetTop - container.offsetTop;
                const bottom = top + activeSpan.offsetHeight;
                if (top < container.scrollTop || bottom > container.scrollTop + container.clientHeight) {
                    container.scrollTo({ top: Math.max(0, top - container.clientHeight * 0.3), behavior: "smooth" });
                }
            }
        }
    }

    if (!item || currentIndex < 0) {
        clearPageHighlight();
        return;
    }
    const sentence = item.sentences[currentIndex];
    const preferred = item.sentenceParagraphs?.[currentIndex] !== undefined ? item.paragraphElements?.[item.sentenceParagraphs[currentIndex]] : null;
    let range = ranges[currentIndex];
    if (!range || !range.startContainer.isConnected) {
        const blocks = item.paragraphElements?.filter((e): e is Element => !!e && e.isConnected);
        range = rangeForSentence(sentence.text, preferred, blocks);
        ranges[currentIndex] = range;
    }
    setPageRange(range);
    if (settings.autoScroll && range) scrollToRange(range);
}

function persistVoices(): void {
    const infos: VoiceInfo[] = voices.map((v) => ({ name: v.name, lang: v.lang }));
    void chrome.storage.local.set({ [VOICES_STORAGE_KEY]: infos });
}

function loadVoices(): Promise<SpeechSynthesisVoice[]> {
    const existing = window.speechSynthesis.getVoices();
    if (existing.length > 0) {
        voices = existing;
        persistVoices();
        return Promise.resolve(voices);
    }
    return new Promise((resolve) => {
        let done = false;
        const finish = () => {
            if (done) return;
            done = true;
            window.speechSynthesis.removeEventListener("voiceschanged", finish);
            voices = window.speechSynthesis.getVoices();
            persistVoices();
            resolve(voices);
        };
        window.speechSynthesis.addEventListener("voiceschanged", finish);
        window.setTimeout(finish, 1200);
    });
}

function pickVoice(): SpeechSynthesisVoice | null {
    if (voices.length === 0) voices = window.speechSynthesis.getVoices();
    if (settings.voiceName) {
        const exact = voices.find((v) => v.name === settings.voiceName);
        if (exact) return exact;
    }
    return voices.find((v) => /^en[-_]/i.test(v.lang) && /natural|google|samantha|daniel|alex/i.test(v.name)) ?? voices.find((v) => /^en[-_]/i.test(v.lang)) ?? voices[0] ?? null;
}

function startWatchdog(): void {
    stopWatchdog();
    keepAliveTimer = window.setInterval(() => {
        if (state !== "playing") return;
        window.speechSynthesis.resume();
    }, 5000);
}

function stopWatchdog(): void {
    if (keepAliveTimer !== null) {
        window.clearInterval(keepAliveTimer);
        keepAliveTimer = null;
    }
    if (prepTimeout !== null) {
        window.clearTimeout(prepTimeout);
        prepTimeout = null;
    }
}

function cancelSynthesis(): void {
    activeToken++;
    stopWatchdog();
    window.speechSynthesis.cancel();
}

async function speakAt(index: number, options?: { startOffset?: number; startPaused?: boolean }): Promise<void> {
    if (!item || index < 0 || index >= item.sentences.length) return;
    cancelSynthesis();
    const token = activeToken;
    const sentences = item.sentences;
    const voice = pickVoice();
    currentIndex = index;
    settled = false;
    state = "preparing";
    errorMessage = "";
    lastCharIndex = options?.startOffset ?? 0;
    lastWordStartIndex = lastCharIndex;

    // Web Speech owns audio generation. Keep at most the current utterance and
    // two following sentences in its queue so the browser can prepare ahead.
    let nextToQueue = index;
    const queueThrough = (lastIndex: number) => {
        while (token === activeToken && nextToQueue <= lastIndex && nextToQueue < sentences.length) {
            const sentenceIndex = nextToQueue++;
            const fullText = sentences[sentenceIndex].text;
            const offset = sentenceIndex === index ? Math.max(0, Math.min(options?.startOffset ?? 0, Math.max(0, fullText.length - 1))) : 0;
            const utterance = new SpeechSynthesisUtterance(fullText.slice(offset));
            if (voice) utterance.voice = voice;
            utterance.lang = voice?.lang || "en-US";
            utterance.rate = Math.max(0.5, Math.min(2, settings.rate));
            utterance.pitch = 1;
            utterance.onboundary = (event) => {
                if (token !== activeToken || currentIndex !== sentenceIndex) return;
                lastCharIndex = offset + event.charIndex;
                if (event.name === "word") lastWordStartIndex = lastCharIndex;
            };
            utterance.onstart = () => {
                if (token !== activeToken) return;
                if (prepTimeout !== null) window.clearTimeout(prepTimeout);
                prepTimeout = null;
                currentIndex = sentenceIndex;
                lastCharIndex = offset;
                lastWordStartIndex = offset;
                if (options?.startPaused && sentenceIndex === index) {
                    window.speechSynthesis.pause();
                    state = "paused";
                } else {
                    state = "playing";
                }
                updateActiveVisuals();
                refreshStatus();
                queueThrough(sentenceIndex + 2);
            };
            utterance.onend = () => {
                if (token !== activeToken) return;
                if (sentenceIndex === sentences.length - 1) {
                    state = "idle";
                    settled = true;
                    stopWatchdog();
                    refreshStatus();
                }
            };
            utterance.onerror = (event) => {
                if (token !== activeToken || event.error === "interrupted" || event.error === "canceled") return;
                state = "error";
                errorMessage = event.error === "not-allowed" ? "Click Play to start audio" : `Playback error (${event.error}) — click to retry`;
                cancelSynthesis();
                render();
            };
            window.speechSynthesis.speak(utterance);
        }
    };

    updateActiveVisuals();
    refreshStatus();
    startWatchdog();
    prepTimeout = window.setTimeout(() => {
        if (token !== activeToken || state !== "preparing") return;
        cancelSynthesis();
        state = "error";
        errorMessage = "Voice did not start — check Chrome voices";
        render();
    }, 12000);
    await new Promise((resolve) => window.setTimeout(resolve, 50));
    if (token !== activeToken) return;
    window.speechSynthesis.resume();
    queueThrough(index);
}

async function startReading(nextItem: PlaybackItem): Promise<void> {
    cancelSynthesis();
    const token = activeToken;
    item = nextItem;
    currentIndex = -1;
    settled = false;
    errorMessage = "";
    ranges = new Array(item.sentences.length).fill(null);
    state = "preparing";
    settings = await loadSettings();
    if (token !== activeToken) return;
    ensureHost();
    render();
    applyPosition();
    await loadVoices();
    if (token !== activeToken || state !== "preparing") return;
    if (item.sentences.length === 0) {
        state = "error";
        errorMessage = "No readable sentences found.";
        render();
        return;
    }
    void speakAt(0);
}

async function setRate(rate: number): Promise<void> {
    if (!PLAYBACK_RATES.includes(rate)) return;
    settings = await saveSettings({ rate });
    render();
    if (item && (state === "playing" || state === "preparing" || state === "paused") && currentIndex >= 0) {
        const sentenceText = item.sentences[currentIndex]?.text ?? "";
        const offset = Math.max(0, Math.min(sentenceText.length - 1, lastWordStartIndex || lastCharIndex));
        void speakAt(currentIndex, { startOffset: offset, startPaused: state === "paused" });
    }
}

async function setVoice(name: string | null): Promise<void> {
    settings = await saveSettings({ voiceName: name });
    render();
    if (item && (state === "playing" || state === "paused") && currentIndex >= 0) {
        const sentenceText = item.sentences[currentIndex]?.text ?? "";
        const offset = Math.max(0, Math.min(sentenceText.length - 1, lastWordStartIndex || lastCharIndex));
        void speakAt(currentIndex, { startOffset: offset, startPaused: state === "paused" });
    }
}

async function toggleFavoriteVoice(name: string): Promise<void> {
    const exists = settings.favoriteVoices.includes(name);
    settings = await saveSettings({ favoriteVoices: exists ? settings.favoriteVoices.filter((v) => v !== name) : [...settings.favoriteVoices, name] });
    render();
}

async function seekSentence(index: number): Promise<void> {
    if (!item || item.sentences.length === 0) return;
    settings = await loadSettings();
    speakAt(Math.max(0, Math.min(index, item.sentences.length - 1)));
}

function control(action: string, index?: number): void {
    switch (action) {
        case "play":
            if (item && state !== "playing") {
                if (currentIndex < 0 || state === "idle" || state === "error") void seekSentence(Math.max(0, currentIndex));
                else if (state === "paused") {
                    window.speechSynthesis.resume();
                    state = "playing";
                    refreshStatus();
                }
            }
            break;
        case "pause":
            if (state === "playing") {
                window.speechSynthesis.pause();
                state = "paused";
                refreshStatus();
            }
            break;
        case "toggle":
            control(state === "playing" ? "pause" : "play");
            break;
        case "restart":
            void seekSentence(0);
            break;
        case "next":
            if (item) void seekSentence(Math.min(currentIndex + 1, item.sentences.length - 1));
            break;
        case "prev":
            if (item) void seekSentence(Math.max(0, currentIndex - 1));
            break;
        case "seek-sentence":
            if (typeof index === "number") void seekSentence(index);
            break;
        case "stop":
            cancelSynthesis();
            clearPageHighlight();
            currentIndex = -1;
            state = "idle";
            settled = false;
            errorMessage = "";
            refreshStatus();
            break;
        case "close":
            cancelSynthesis();
            clearPageHighlight();
            item = null;
            currentIndex = -1;
            state = "idle";
            settled = false;
            disposeSelects();
            host?.remove();
            host = null;
            shadow = null;
            break;
        case "toggle-auto-scroll":
            void saveSettings({ autoScroll: !settings.autoScroll }).then((next) => {
                settings = next;
                render();
            });
            break;
        case "set-rate":
            if (typeof index === "number") void setRate(index);
            break;
        default:
            break;
    }
}

function buildArticleItem(title: string, text: string, paragraphs?: string[], url?: string): PlaybackItem {
    const combined = text.trim() || (paragraphs ?? []).join("\n\n").trim();
    const sentences = splitSentences(combined);
    const paragraphElements = paragraphs?.length ? paragraphs.map((p) => findParagraphElement(p)) : undefined;
    const sentenceParagraphs: number[] = [];
    if (paragraphElements && paragraphs?.length) {
        let cursor = 0;
        const starts = paragraphs.map((p) => {
            const idx = combined.indexOf(p.trim(), cursor);
            const start = idx >= 0 ? idx : cursor;
            cursor = start + p.trim().length;
            return start;
        });
        for (const sentence of sentences) {
            let found = 0;
            for (let i = 0; i < starts.length; i++) {
                if (starts[i] <= sentence.charStart) found = i;
                else break;
            }
            sentenceParagraphs.push(found);
        }
    }
    return { text: combined, title, sourceUrl: url ?? "", sentences, paragraphElements, sentenceParagraphs };
}

function handleMessage(message: unknown): Promise<VoltexReadResponse> | VoltexReadResponse | undefined {
    if (isReadRequest(message)) {
        const sentences = splitSentences(message.text);
        return startReading({ text: message.text, title: message.title || document.title || "Selection", sourceUrl: message.url || location.href, sentences }).then(() =>
            statusResponse(state, currentIndex, item?.sentences.length ?? 0),
        );
    }
    if (isArticleRequest(message)) {
        return startReading(buildArticleItem(message.title, message.text, message.paragraphs, message.url)).then(() => statusResponse(state, currentIndex, item?.sentences.length ?? 0));
    }
    if (isPlayerControl(message)) {
        if (message.action === "set-rate" && typeof message.rate === "number") void setRate(message.rate);
        else if (message.action === "set-voice") void setVoice(message.voiceName ?? null);
        else control(message.action, message.index);
        return statusResponse(state, currentIndex, item?.sentences.length ?? 0);
    }
    if (message === VOLTEX_GET_PLAYER_STATUS || (typeof message === "object" && message !== null && (message as { type?: unknown }).type === VOLTEX_GET_PLAYER_STATUS)) {
        return statusResponse(state, currentIndex, item?.sentences.length ?? 0);
    }
    return undefined;
}

type ReaderBridge = { handle: typeof handleMessage };
const globalBridge = globalThis as unknown as { __voltexReaderBridge?: ReaderBridge };
if (globalBridge.__voltexReaderBridge) {
    globalBridge.__voltexReaderBridge.handle = handleMessage;
} else {
    globalBridge.__voltexReaderBridge = { handle: handleMessage };
    chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
        const result = globalBridge.__voltexReaderBridge?.handle(message);
        if (result && typeof (result as Promise<unknown>).then === "function") {
            (result as Promise<VoltexReadResponse>).then(sendResponse).catch((error: unknown) => sendResponse({ ok: false, error: String(error) }));
            return true;
        }
        if (result !== undefined) sendResponse(result);
        return false;
    });
}

void loadVoices();
window.addEventListener("resize", applyPosition);
