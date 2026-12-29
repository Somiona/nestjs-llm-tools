import { defineConfig } from "tsup";

export default defineConfig({
  entry: {
    index: "index.ts",
    "adapters/openai": "lib/adapters/openai.ts",
    "adapters/anthropic": "lib/adapters/anthropic.ts",
    "adapters/gemini": "lib/adapters/gemini.ts",
    "presets/index": "lib/presets/index.ts",
    "presets/discovery": "lib/presets/discovery/index.ts",
    "presets/execution": "lib/presets/execution/index.ts",
    "presets/output": "lib/presets/output/index.ts",
  },
  format: ["cjs", "esm"],
  splitting: true,
  sourcemap: true,
  clean: true,
  dts: true,
  outDir: "dist",
});
