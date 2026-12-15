import { defineConfig } from "vite-plus";
import { formatIgnores, lintSettings } from "./tools/lint.ts";

export default defineConfig({
  server: { watch: { ignored: ["**/repos/**"] } },
  lint: {
    ...lintSettings(),
    overrides: [
      {
        files: ["cli/**/*.ts"],
        rules: {
          "typescript/no-explicit-any": "error" as const,
          "typescript/no-non-null-assertion": "error" as const,
          "typescript/no-unnecessary-type-assertion": "error" as const,
          "typescript/no-unsafe-type-assertion": "error" as const,
          "typescript/no-unsafe-assignment": "error" as const,
          "typescript/no-unsafe-argument": "error" as const,
          "typescript/no-unsafe-member-access": "error" as const,
          "typescript/no-unsafe-call": "error" as const,
          "typescript/no-unsafe-return": "error" as const,
          "typescript/no-floating-promises": "error" as const,
          "typescript/no-misused-promises": "error" as const,
          "typescript/ban-ts-comment": "error" as const,
        },
      },
    ],
  },
  fmt: { ignorePatterns: formatIgnores },
  test: { include: ["tests/**/*.test.ts"] },
});
