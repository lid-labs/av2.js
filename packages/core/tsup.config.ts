import { defineConfig } from "tsup";

// Binaries loaded at run time from ../wasm/<st|mt>/: neither copied nor bundled
const wasm = /\.\.\/wasm\//;

export default defineConfig([
  {
    // transcode-client: entry point without dependencies, loadable as is by a page
    entry: ["src/index.ts", "src/transcode-client.ts"],
    format: ["esm"],
    // No shared chunk with a hashed name: the demo site copies named files
    splitting: false,
    clean: true,
    sourcemap: true,
    outDir: "dist",
    external: ["mp4box", wasm],
  },
  {
    // Standalone worker (mp4box included), loaded by URL: a single configuration with index.ts
    // would move mp4box into a shared chunk (plan review, 22/12)
    entry: ["src/transcode-worker.ts"],
    format: ["esm"],
    clean: false,
    sourcemap: true,
    splitting: false,
    outDir: "dist",
    noExternal: ["mp4box"],
    external: [wasm],
  },
]);
