import "./player";

import { VOLTEX_GET_SELECTION } from "../shared/messages";

const INSTALLED_KEY = "__voltexSelectionListenerInstalled";

function selectedText(): string {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) return "";
    return selection.toString().replace(/\s+/g, " ").trim();
}

const globals = globalThis as typeof globalThis & { [INSTALLED_KEY]?: boolean };
if (!globals[INSTALLED_KEY]) {
    globals[INSTALLED_KEY] = true;
    chrome.runtime.onMessage.addListener((message: unknown, _sender, sendResponse) => {
        if (message !== VOLTEX_GET_SELECTION && (typeof message !== "object" || message === null || (message as { type?: unknown }).type !== VOLTEX_GET_SELECTION)) {
            return false;
        }
        sendResponse({ text: selectedText(), title: document.title, url: location.href });
        return false;
    });
}
