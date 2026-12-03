import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";

/** Serves the test host; see host.ts. */
export default defineConfig({
  root: fileURLToPath(new URL(".", import.meta.url)),
  server: {
    port: 5174,
    proxy: {
      "/mcp": {
        target:
          process.env.MCP_URL ??
          "http://localhost:3000/headless/api/orders/mcp",
        changeOrigin: true,
        ignorePath: true,
      },
    },
  },
});
