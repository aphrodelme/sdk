import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", toll: "src/toll.ts", tabs: "src/tabs/index.ts" },
  outDir: "dist",
  format: ["esm"],
  target: "es2022",
  platform: "node",
  dts: true,
  external: ["viem", /^@x402\//],
  sourcemap: false,
  clean: true,
  splitting: false,
});
