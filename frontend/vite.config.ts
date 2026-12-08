import { defineConfig } from "vitest/config";

// In dev, tiles/styles/api are proxied to the nginx edge from deploy/docker-compose.yml.
const edge = process.env.MAP_EDGE_URL ?? "http://localhost:8080";

export default defineConfig({
  server: {
    port: 5173,
    proxy: {
      "/tiles": edge,
      "/styles": edge,
      "/fonts": edge,
      "/api": edge,
      "/config.json": edge,
    },
  },
  build: {
    target: "es2022",
    sourcemap: true,
    // MapLibre (~1 MB) gets its own chunk, so app releases don't invalidate it in browser caches.
    chunkSizeWarningLimit: 1200,
    rolldownOptions: {
      // Main app + the Khmer label diagnostic page.
      input: { main: "index.html", "khmer-labels": "khmer-labels.html" },
      output: {
        advancedChunks: { groups: [{ name: "maplibre", test: /node_modules[\\/]maplibre-gl/ }] },
      },
    },
  },
  test: {
    include: ["src/**/*.test.ts"],
  },
});
