import react from "@vitejs/plugin-react";
import process from "node:process";
import { fileURLToPath } from "node:url";
import { defineConfig, normalizePath } from "vite";

const host = process.env.TAURI_DEV_HOST;

// https://vite.dev/config/
export default defineConfig(() => ({
    plugins: [react()],

    resolve: {
        alias: {
            "@": normalizePath(fileURLToPath(new URL("./src", import.meta.url))),
        },
    },

    // Vite options tailored for Tauri development and only applied in `tauri dev` or `tauri build`
    //
    // 1. prevent Vite from obscuring rust errors
    clearScreen: false,
    // 2. tauri expects a fixed port, fail if that port is not available
    server: {
        port: 1420,
        strictPort: true,
        host: host || false,
        // 3. tell Vite to ignore watching `src-tauri`
        watch: { ignored: ["**/src-tauri/**"] },
        hmr: host ? { host, port: 1421, protocol: "ws" } : undefined,
    },
}));
