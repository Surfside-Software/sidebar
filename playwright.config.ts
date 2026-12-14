import { defineConfig } from "@playwright/test";

export default defineConfig({
  testDir: "./tests/e2e",
  use: { baseURL: "http://127.0.0.1:4173" },
  webServer: {
    command: "node scripts/smoke-server.ts",
    wait: { stdout: /Worker smoke server ready/ },
    timeout: 60000,
  },
});
