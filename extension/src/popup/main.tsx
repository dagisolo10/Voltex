import { createRoot } from "react-dom/client";
import "./popup.css";

function App() {
    const readSelection = async () => {
        const status = document.getElementById("status");
        if (status) status.textContent = "Reading selection…";
        try {
            const res = await chrome.runtime.sendMessage({ type: "VOLTEX_GET_SELECTION" });
            const text = typeof res?.text === "string" ? res.text.trim() : "";
            if (!text) {
                if (status) status.textContent = "Select text on the page first.";
                return;
            }
            const [tab] = await chrome.tabs.query({ active: true, currentWindow: true });
            if (!tab?.id) {
                if (status) status.textContent = "No active tab.";
                return;
            }
            await chrome.tabs.sendMessage(tab.id, { type: "VOLTEX_READ_SELECTION", text, source: "popup" });
            if (status) status.textContent = "Playing in page overlay.";
            window.close();
        } catch {
            if (status) status.textContent = "Could not read selection on this page.";
        }
    };

    return (
        <main className="popup">
            <div className="brand">
                <span className="logo" aria-hidden="true">
                    <span />
                    <span />
                    <span />
                    <span />
                    <span />
                </span>
                <div>
                    <div className="name">Voltex Reader</div>
                    <div className="sub">Read selected text aloud</div>
                </div>
            </div>

            <button className="primary" onClick={() => void readSelection()}>
                Read selected text
            </button>

            <p id="status" className="hint">
                Tip: select text on any page, then right-click <b>Read selection with Voltex</b>. Shortcut: <code>Ctrl+Shift+Y</code>.
            </p>
        </main>
    );
}

createRoot(document.getElementById("root")!).render(<App />);
