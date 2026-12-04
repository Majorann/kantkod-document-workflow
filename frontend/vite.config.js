import { defineConfig } from "vite";
import { resolve } from "node:path";

export default defineConfig({
  server: { proxy: { "/api": "http://127.0.0.1:8000" } },
  build: {
    rollupOptions: {
      input: {
        main: resolve(import.meta.dirname, "index.html"),
        workspace: resolve(import.meta.dirname, "workspace.html"),
        dinocube: resolve(import.meta.dirname, "dinocube/dinocube.html"),
      },
    },
  },
});
