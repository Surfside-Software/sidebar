import { defineConfig } from "vite-plus";
import { formatIgnores, lintSettings } from "./tools/lint.ts";

export default defineConfig({
  server: { watch: { ignored: ["**/repos/**"] } },
  lint: lintSettings(),
  fmt: { ignorePatterns: formatIgnores },
  test: { include: ["tests/**/*.test.ts"] },
});
