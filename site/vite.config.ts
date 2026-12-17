import { sveltekit } from "@sveltejs/kit/vite";
import { defineConfig } from "vite-plus";
import { formatIgnores, lintSettings } from "./tools/lint.ts";

export default defineConfig({
  plugins: [sveltekit()],
  lint: lintSettings(),
  fmt: { svelte: true, ignorePatterns: formatIgnores },
  test: { include: ["tests/**/*.test.ts"] },
});
