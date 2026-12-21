import { defineConfig } from "vitest/config";

import { fileURLToPath } from "node:url";

export default defineConfig({
  resolve: {
    alias: {
      "bun:sqlite": fileURLToPath(
        new URL("./test/aliases/bun-sqlite.ts", import.meta.url.replace(/vitest.[a-z]+.config.ts$/, "")),
      ),
    },
  },
  test: {
    name: "contract",
    include: ["**/test/contract/**/*.test.ts"],
    passWithNoTests: true,
    setupFiles: [
      fileURLToPath(
        new URL("./test/setup/scrub-aquarium-context.ts", import.meta.url.replace(/vitest.[a-z]+.config.ts$/, "")),
      ),
    ],
  },
});
