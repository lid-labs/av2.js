import { defineConfig } from "tsup";

export default defineConfig({
  entry: ["src/index.ts"],
  format: ["esm"],
  clean: true,
  sourcemap: true,
  outDir: "dist",
  // Resolved by the application (or an import map in the demo): no copy of the client
  external: ["@av2js/core", "@av2js/core/client"],
});
