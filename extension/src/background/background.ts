import {
    VOLTEX_EXTRACT_ARTICLE,
    VOLTEX_GET_PLAYER_STATUS,
    VOLTEX_GET_SELECTION,
    VOLTEX_READ_ACTIVE_TAB,
    VOLTEX_READ_ARTICLE,
    VOLTEX_READ_SELECTION,
    isPlayerControl,
    type ReadSource,
    type VoltexReadResponse,
} from "../shared/messages";
import { extractArticleFromDom, type ExtractedArticle } from "./article";

const MENU_SELECTION = "voltex-read-selection";
const MENU_ARTICLE = "voltex-read-article";

function installMenus(): void {
    chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({ id: MENU_SELECTION, title: "Read selection with Voltex", contexts: ["selection"] });
        chrome.contextMenus.create({ id: MENU_ARTICLE, title: "Read article with Voltex", contexts: ["page"] });
    });
}

chrome.runtime.onInstalled.addListener(installMenus);
chrome.runtime.onStartup?.addListener(installMenus);

async function sendToTab(tabId: number, payload: unknown): Promise<VoltexReadResponse | undefined> {
    try {
        const response = await chrome.tabs.sendMessage(tabId, payload);
        return response as VoltexReadResponse | undefined;
    } catch {
        try {
            await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
            const response = await chrome.tabs.sendMessage(tabId, payload);
            return response as VoltexReadResponse | undefined;
        } catch (err) {
            console.warn("Voltex: could not deliver message", err);
            return { ok: false, error: "Cannot inject reader into this page." };
        }
    }
}

async function activeTab(): Promise<chrome.tabs.Tab | undefined> {
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    return tab;
}

async function readSelectionFromActiveTab(source: ReadSource): Promise<VoltexReadResponse> {
    const tab = await activeTab();
    if (!tab?.id) return { ok: false, error: "No active tab." };
    let text = "";
    try {
        const [{ result }] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => window.getSelection()?.toString() ?? "",
        });
        text = typeof result === "string" ? result.replace(/\s+/g, " ").trim() : "";
    } catch {
        return { ok: false, error: "Cannot read selection on this page." };
    }
    if (!text) return { ok: false, error: "Select some text first." };
    const response = await sendToTab(tab.id, {
        type: VOLTEX_READ_SELECTION,
        text,
        title: tab.title,
        url: tab.url,
        source,
    });
    return response ?? { ok: true };
}

async function readArticleFromActiveTab(source: ReadSource): Promise<VoltexReadResponse> {
    const tab = await activeTab();
    if (!tab?.id) return { ok: false, error: "No active tab." };
    let article: ExtractedArticle | undefined;
    try {
        const [{ result }] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: extractArticleFromDom,
        });
        article = result as ExtractedArticle | undefined;
    } catch {
        return { ok: false, error: "Cannot read this page." };
    }
    const paragraphs = article?.paragraphs ?? [];
    const text = paragraphs.join("\n\n");
    if (!text.trim()) return { ok: false, error: "No readable article text found on this page." };
    const response = await sendToTab(tab.id, {
        type: VOLTEX_READ_ARTICLE,
        title: article?.title || tab.title || "Article",
        text,
        paragraphs,
        url: tab.url,
        source,
    });
    return response ?? { ok: true };
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId === MENU_SELECTION && tab?.id) {
        const text = (info.selectionText || "").trim();
        if (!text) return;
        await sendToTab(tab.id, { type: VOLTEX_READ_SELECTION, text, title: tab.title, url: tab.url, source: "context-menu" });
    } else if (info.menuItemId === MENU_ARTICLE && tab?.id) {
        await readArticleFromActiveTab("context-menu");
    }
});

chrome.commands.onCommand.addListener(async (command) => {
    if (command === "read-selection") await readSelectionFromActiveTab("command");
    else if (command === "read-article") await readArticleFromActiveTab("command");
});

chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
    const m = message as { type?: unknown } | null;
    if (!m || typeof m.type !== "string") return false;

    if (m.type === VOLTEX_GET_SELECTION) {
        void (async () => {
            const tab = await activeTab();
            if (!tab?.id) return sendResponse({ text: "" });
            try {
                const [{ result }] = await chrome.scripting.executeScript({
                    target: { tabId: tab.id },
                    func: () => window.getSelection()?.toString() ?? "",
                });
                sendResponse({ text: typeof result === "string" ? result : "" });
            } catch {
                sendResponse({ text: "" });
            }
        })();
        return true;
    }

    if (m.type === VOLTEX_EXTRACT_ARTICLE) {
        void readArticleFromActiveTab("action").then(sendResponse);
        return true;
    }

    if (m.type === VOLTEX_READ_ACTIVE_TAB) {
        void readSelectionFromActiveTab("action").then(sendResponse);
        return true;
    }

    if (m.type === VOLTEX_GET_PLAYER_STATUS) {
        void (async () => {
            const tab = await activeTab();
            if (!tab?.id) return sendResponse({ ok: false, error: "No active tab." });
            sendResponse(await sendToTab(tab.id, { type: VOLTEX_GET_PLAYER_STATUS }));
        })();
        return true;
    }

    if (isPlayerControl(message)) {
        void (async () => {
            const tab = await activeTab();
            if (!tab?.id) return sendResponse({ ok: false, error: "No active tab." });
            sendResponse(await sendToTab(tab.id, message));
        })();
        return true;
    }

    return false;
});
