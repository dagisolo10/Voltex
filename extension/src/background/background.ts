import { VOLTEX_MESSAGE, type VoltexReadResponse } from "../shared/messages";

const MENU_ID = "voltex-read-selection";

function installMenu() {
    chrome.contextMenus.removeAll(() => {
        chrome.contextMenus.create({
            id: MENU_ID,
            title: "Read selection with Voltex",
            contexts: ["selection"],
        });
    });
}

chrome.runtime.onInstalled.addListener(() => {
    installMenu();
});

chrome.runtime.onStartup?.addListener(() => {
    installMenu();
});

async function sendToTab(tabId: number, text: string, source: "context-menu" | "command" | "action") {
    const payload = { type: VOLTEX_MESSAGE, text, source } as const;
    try {
        await chrome.tabs.sendMessage(tabId, payload);
    } catch {
        // Content script may not be injected yet (e.g. just installed / restricted pages).
        try {
            await chrome.scripting.executeScript({ target: { tabId }, files: ["content.js"] });
            await chrome.tabs.sendMessage(tabId, payload);
        } catch (err) {
            console.warn("Voltex: could not deliver read request", err);
        }
    }
}

chrome.contextMenus.onClicked.addListener(async (info, tab) => {
    if (info.menuItemId !== MENU_ID || !tab?.id) return;
    const text = (info.selectionText || "").trim();
    if (!text) return;
    await sendToTab(tab.id, text, "context-menu");
});

chrome.commands.onCommand.addListener(async (command) => {
    if (command !== "read-selection") return;
    const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
    if (!tab?.id) return;
    try {
        const [{ result }] = await chrome.scripting.executeScript({
            target: { tabId: tab.id },
            func: () => window.getSelection()?.toString() ?? "",
        });
        const text = typeof result === "string" ? result.trim() : "";
        if (text) await sendToTab(tab.id, text, "command");
    } catch (err) {
        console.warn("Voltex: command selection read failed", err);
    }
});

// Allow popup to ask the active tab for selection.
chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse: (r: VoltexReadResponse | { text: string }) => void) => {
    const m = message as { type?: string } | null;
    if (m?.type === "VOLTEX_GET_SELECTION") {
        (async () => {
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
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
    return false;
});
