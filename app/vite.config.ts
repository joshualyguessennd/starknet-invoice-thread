import { resolve } from "node:path";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

const here = import.meta.dirname;

export default defineConfig({
  plugins: [react()],
  resolve: {
    alias: { "@client": resolve(here, "../client/src") },
    // The client library is imported from source. Make it use this package's copies of
    // these, so there is exactly one of each in the bundle.
    dedupe: ["starknet", "zod"],
  },
  server: {
    host: "127.0.0.1",
    port: 5173,
    strictPort: true,
    fs: { allow: [resolve(here, "..")] },
    // Same-origin paths for the two local services, so the browser needs no CORS.
    proxy: {
      "/rpc": { target: "http://127.0.0.1:5050", changeOrigin: true },
      "/relay": {
        target: "http://127.0.0.1:8787",
        changeOrigin: true,
        rewrite: (path) => path.replace(/^\/relay/, ""),
      },
    },
  },
});
