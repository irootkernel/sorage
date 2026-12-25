import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { isWellFormedToken } from "@sorage/core";
import { withTempHome } from "../../src/testkit";
import { createNodeApiTokenStore, createNodeTokenEntropy, tokenFileMode } from "../../src/token-store";

describe("the Installation API token file (SEC-020, SEC-002)", () => {
  it("creates a token of at least 32 random bytes with owner-only permissions", async () => {
    await withTempHome((home) => {
      const store = createNodeApiTokenStore({ stateDir: join(home, "state") });
      const created = store.ensure();
      expect(created.ok).toBe(true);
      const token = store.read();
      expect(token).not.toBeNull();
      expect(isWellFormedToken(token as string)).toBe(true);
      expect(tokenFileMode(store.path)).toBe(0o600);
    });
  });

  it("is idempotent: ensure keeps an existing valid token", async () => {
    await withTempHome((home) => {
      const store = createNodeApiTokenStore({ stateDir: join(home, "state") });
      store.ensure();
      const first = store.read();
      const again = store.ensure();
      expect(again.ok && again.value.created).toBe(false);
      expect(store.read()).toBe(first);
    });
  });

  it("replaces an unusable file on ensure and restores 0600 after rotation", async () => {
    await withTempHome((home) => {
      const stateDir = join(home, "state");
      mkdirSync(stateDir, { recursive: true });
      const store = createNodeApiTokenStore({ stateDir });
      writeFileSync(store.path, "not-a-token", { mode: 0o644 });
      store.ensure();
      expect(isWellFormedToken(store.read() as string)).toBe(true);
      expect(tokenFileMode(store.path)).toBe(0o600);

      const before = store.read();
      const rotated = store.rotate();
      expect(rotated.ok).toBe(true);
      const after = store.read();
      expect(after).not.toBe(before);
      expect(tokenFileMode(store.path)).toBe(0o600);
    });
  });

  it("reads a missing file as null and never throws", async () => {
    await withTempHome((home) => {
      const store = createNodeApiTokenStore({ stateDir: join(home, "state") });
      expect(store.read()).toBeNull();
    });
  });

  it("generates fresh material every draw", async () => {
    const entropy = createNodeTokenEntropy();
    expect(entropy.next()).not.toBe(entropy.next());
  });
});
