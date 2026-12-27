import { defineConfig } from "vitest/config";
export default defineConfig({
  test: {
    include: [
      "tests/unit/authenticity-*.test.ts",
      "tests/unit/image-forensics-batch.test.ts",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "lcov"],
      include: ["src/integrity/**/*.ts"],
      thresholds: {
        statements: 75,
        branches: 60,
        functions: 80,
        lines: 78,
      },
    },
  },
});
