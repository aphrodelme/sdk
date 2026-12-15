import { defineConfig } from "tsup";

export default defineConfig({
  entry: { index: "src/index.ts", toll: "src/toll.ts", tabs: "src/tabs/index.ts", pq: "src/pq.ts" },
  outDir: "dist",
  format: ["esm"],
  target: "es2022",
  platform: "node",
  dts: true,
  external: ["viem", /^@x402\//, /^@noble\/post-quantum/],
  sourcemap: false,
  clean: true,
  splitting: false,
});
