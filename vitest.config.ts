import { defineConfig } from "vitest/config";
import { BaseSequencer, type TestSpecification } from "vitest/node";

/** Vitest starts the biggest files first, and size mostly tells how long a file runs. The soak is a small file with a
 * long run: near the end of the line it ran on alone for up to a minute, and GitHub stops the tests after ten. */
class SoakFirst extends BaseSequencer {
  async sort(files: TestSpecification[]): Promise<TestSpecification[]> {
    const sorted = await super.sort(files), soak = (file: TestSpecification) => file.moduleId.endsWith("/automatic-soak.test.ts");
    return [...sorted.filter(soak), ...sorted.filter(file => !soak(file))];
  }
}

export default defineConfig({
  test: {
    setupFiles: ["./src/__tests__/offline.ts"],
    testTimeout: 30_000,
    teardownTimeout: 5_000,
    sequence: { sequencer: SoakFirst },
    include: ["src/__tests__/**/*.test.ts"],
    coverage: {
      provider: "v8",
      include: ["src/**/*.ts"],
      exclude: [
        "src/__tests__/**",
        "src/types.ts",
        "node_modules/**",
      ],
      thresholds: {
        statements: 60,
        branches: 50,
        functions: 55,
        lines: 60,
      },
      reporter: ["text", "text-summary", "json-summary"],
    },
  },
});
