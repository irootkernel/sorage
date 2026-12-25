import { chmodSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, unlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, describe, expect, it } from "vitest";
import type { ApiTokenStorePort } from "@sorage/core";
import { createNodeApiTokenStore } from "@sorage/adapters/src/token-store";
import { bearerValue, createSessionService } from "../../src/auth";

/** The API-token authentication service contract behind SEC-002, SEC-020, and RET-002. */
const stateDir = mkdtempSync(join(tmpdir(), "sorage-session-unit-"));
afterAll(() => rmSync(stateDir, { recursive: true, force: true }));

function build() {
  const token = createNodeApiTokenStore({ stateDir });
  token.ensure();
  return { token, service: createSessionService({ token }) };
}

describe("bearer extraction", () => {
  it("extracts the token after the scheme and rejects other forms", () => {
    expect(bearerValue("Bearer abc")).toBe("abc");
    expect(bearerValue("bearer abc")).toBeNull();
    expect(bearerValue("Basic abc")).toBeNull();
    expect(bearerValue(undefined)).toBeNull();
    expect(bearerValue("Bearer ")).toBeNull();
  });
});

describe("the API-token authentication lifecycle", () => {
  it("authenticates the Installation token and rejects old or unknown tokens after rotation", () => {
    const { token, service } = build();
    const apiToken = token.read() as string;
    expect(service.authenticate(apiToken)).toMatchObject({ ok: true, context: { kind: "api-token" } });
    expect(service.authenticate("A".repeat(48))).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });

    token.rotate();
    const afterRotation = service.authenticate(apiToken);
    expect(afterRotation).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });
    expect(service.authenticate(token.read() as string)).toMatchObject({ ok: true, context: { kind: "api-token" } });
  });

  it("caches API token stat/mtime across repeated requests and detects same-tick rotations", () => {
    const dir = mkdtempSync(join(tmpdir(), "sorage-session-cache-"));
    try {
      const inner = createNodeApiTokenStore({ stateDir: dir });
      inner.ensure();
      let readCalls = 0;
      const spiedToken: ApiTokenStorePort = {
        path: inner.path,
        read: () => {
          readCalls += 1;
          return inner.read();
        },
        ensure: () => inner.ensure(),
        rotate: () => inner.rotate(),
      };
      const service = createSessionService({ token: spiedToken });
      const apiToken = inner.read() as string;

      // Repeated authentications hit the stat cache.
      for (let i = 0; i < 10; i += 1) {
        expect(service.authenticate(apiToken)).toMatchObject({ ok: true, context: { kind: "api-token" } });
      }
      expect(readCalls).toBe(1);

      // Back-to-back rotations in the same millisecond invalidate via inode/ctimeNs/mtimeNs.
      inner.rotate();
      const midToken = inner.read() as string;
      expect(service.authenticate(apiToken)).toMatchObject({
        ok: false,
        error: { code: "TOKEN_INVALID" },
      });
      expect(service.authenticate(midToken)).toMatchObject({ ok: true, context: { kind: "api-token" } });
      expect(readCalls).toBe(2);

      inner.rotate();
      const latestToken = inner.read() as string;
      expect(latestToken).not.toBe(midToken);
      expect(service.authenticate(midToken).ok).toBe(false);
      expect(service.authenticate(latestToken)).toMatchObject({ ok: true, context: { kind: "api-token" } });
      expect(readCalls).toBe(3);
      expect(service.activeSecrets?.()).toEqual(expect.arrayContaining([apiToken, midToken, latestToken]));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("fails closed when the token file is deleted, emptied, corrupted, or non-regular", () => {
    const dir = mkdtempSync(join(tmpdir(), "sorage-session-failclosed-"));
    try {
      const token = createNodeApiTokenStore({ stateDir: dir });
      token.ensure();
      const service = createSessionService({ token });

      // 1. Truncated/empty file fails closed.
      const firstToken = token.read() as string;
      expect(service.authenticate(firstToken).ok).toBe(true);
      writeFileSync(token.path, "   \n");
      expect(service.authenticate(firstToken)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });

      // 2. Corrupted/changed file fails closed for prior tokens.
      token.rotate();
      const oldApi = token.read() as string;
      writeFileSync(token.path, "corrupted-material");
      expect(service.authenticate(oldApi)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });

      // 3. Deleted file fails closed.
      token.rotate();
      const deletedApi = token.read() as string;
      unlinkSync(token.path);
      expect(service.authenticate(deletedApi)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });

      // 4. Non-regular path (directory in place of token file) fails closed.
      mkdirSync(token.path, { recursive: true });
      expect(service.authenticate(deletedApi)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });
      rmSync(token.path, { recursive: true, force: true });

      // 5. Dangling symlink and symlink-to-directory fail closed.
      symlinkSync(join(dir, "missing-target"), token.path);
      expect(service.authenticate(deletedApi)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });
      unlinkSync(token.path);

      const targetDir = join(dir, "some-dir");
      mkdirSync(targetDir, { recursive: true });
      symlinkSync(targetDir, token.path);
      expect(service.authenticate(deletedApi)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });
      unlinkSync(token.path);

      // 6. Unreadable file (chmod 000) fails closed and recovers immediately on chmod 0600 (skip if running as root).
      if (process.getuid?.() !== 0) {
        token.rotate();
        const apiAfterRotate = token.read() as string;
        chmodSync(token.path, 0o000);
        try {
          expect(service.authenticate(apiAfterRotate)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });
        } finally {
          chmodSync(token.path, 0o600);
        }
        // Recovery after permission restoration must not be latched closed by a negative cache.
        expect(service.authenticate(apiAfterRotate)).toMatchObject({ ok: true, context: { kind: "api-token" } });
      }
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  it("does not negatively cache transient null reads from the token store", () => {
    const dir = mkdtempSync(join(tmpdir(), "sorage-session-transient-"));
    try {
      const inner = createNodeApiTokenStore({ stateDir: dir });
      inner.ensure();
      const realToken = inner.read() as string;
      let failReadOnce = true;
      const flakyToken: ApiTokenStorePort = {
        path: inner.path,
        read: () => {
          if (failReadOnce) {
            failReadOnce = false;
            return null;
          }
          return inner.read();
        },
        ensure: () => inner.ensure(),
        rotate: () => inner.rotate(),
      };
      const service = createSessionService({ token: flakyToken });
      // First read returns transient null -> fails closed without caching null.
      expect(service.authenticate(realToken)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });
      // Next read on the same unchanged stat succeeds immediately.
      expect(service.authenticate(realToken)).toMatchObject({ ok: true, context: { kind: "api-token" } });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
