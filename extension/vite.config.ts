import react from "@vitejs/plugin-react";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, normalizePath } from "vite";

const root = fileURLToPath(new URL(".", import.meta.url));
const repoSrc = fileURLToPath(new URL("../src", import.meta.url));
const target = process.env.EXT_TARGET || "popup";

const common = {
    root,
    plugins: [react()],
    resolve: {
        alias: {
            "@": normalizePath(repoSrc),
        },
    },
    base: "./",
};

export default defineConfig(() => {
    if (target === "background") {
        return {
            ...common,
            build: {
                outDir: resolve(root, "../dist-extension"),
                emptyOutDir: false,
                rollupOptions: {
                    input: resolve(root, "src/background/background.ts"),
                    output: {
                        format: "es",
                        entryFileNames: "background.js",
                        codeSplitting: false,
                    },
                },
            },
        };
    }

    if (target === "content") {
        return {
            ...common,
            build: {
                outDir: resolve(root, "../dist-extension"),
                emptyOutDir: false,
                rollupOptions: {
                    input: resolve(root, "src/content/content.ts"),
                    output: {
                        format: "iife",
                        entryFileNames: "content.js",
                        codeSplitting: false,
                    },
                },
            },
        };
    }

    // popup (default)
    return {
        ...common,
        build: {
            outDir: resolve(root, "../dist-extension"),
            emptyOutDir: true,
            rollupOptions: {
                input: {
                    popup: resolve(root, "src/popup/index.html"),
                },
                output: {
                    entryFileNames: "assets/[name]-[hash].js",
                    chunkFileNames: "assets/[name]-[hash].js",
                    assetFileNames: "assets/[name]-[hash][extname]",
                },
            },
        },
    };
});
