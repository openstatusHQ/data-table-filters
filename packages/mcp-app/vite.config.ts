import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { defineConfig } from "vite";
import { viteSingleFile } from "vite-plugin-singlefile";

/**
 * Builds the table view as one HTML file with every script and style inlined:
 * an MCP Apps host renders it in a sandboxed iframe with no network access.
 * `scripts/emit.mjs` then writes it into the registry as a string.
 */
export default defineConfig({
  plugins: [tailwindcss(), viteSingleFile()],
  resolve: {
    // The registry sources resolve packages from their own folder. Without
    // this, a context library (React, nuqs, React Query) can load twice and
    // its provider and hooks stop seeing each other.
    dedupe: ["react", "react-dom", "nuqs", "@tanstack/react-query"],
    alias: {
      "@dtf/registry": fileURLToPath(
        new URL("../registry/src", import.meta.url),
      ),
    },
  },
  esbuild: { jsx: "automatic" },
  define: { "process.env.NODE_ENV": JSON.stringify("production") },
  build: {
    outDir: "dist",
    emptyOutDir: true,
    // Inlined into one document; a split chunk would have nowhere to load from.
    assetsInlineLimit: Number.MAX_SAFE_INTEGER,
    cssCodeSplit: false,
    chunkSizeWarningLimit: 4096,
    reportCompressedSize: false,
  },
});
