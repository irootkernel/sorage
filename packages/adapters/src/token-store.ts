import { existsSync, mkdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { randomBytes } from "node:crypto";
import { isWellFormedToken, type ApiTokenStorePort, type TokenEntropyPort } from "@sorage/core";
import { writeFileAtomic } from "./fs-atomic";

/**
 * The file-backed API token store (SEC-002, SEC-020): the Installation token lives
 * at `<stateDir>/api-token` with owner-only permissions and is replaced atomically
 * on rotation.
 */

const TOKEN_MODE = 0o600;

function atomicWrite(path: string, contents: string): void {
  writeFileAtomic(path, contents, {
    tempName: "pid",
    exclusiveTemp: false,
    createMode: TOKEN_MODE,
    finalMode: TOKEN_MODE,
    fileFsync: false,
    dirFsync: "none",
  });
}

/** The production entropy source: 32 random bytes from the platform CSPRNG. */
export function createNodeTokenEntropy(byteCount = 32): TokenEntropyPort {
  return {
    next: () => randomBytes(byteCount).toString("base64url"),
  };
}

export interface NodeApiTokenStoreOptions {
  stateDir: string;
  entropy?: TokenEntropyPort;
}

/** The Installation API token file (SEC-020). */
export function createNodeApiTokenStore(options: NodeApiTokenStoreOptions): ApiTokenStorePort {
  const path = join(options.stateDir, "api-token");
  const entropy = options.entropy ?? createNodeTokenEntropy();
  const write = (token: string): void => {
    mkdirSync(options.stateDir, { recursive: true });
    atomicWrite(path, token);
  };
  return {
    path,
    read: () => {
      try {
        const value = readFileSync(path, "utf8").trim();
        return value === "" ? null : value;
      } catch {
        return null;
      }
    },
    ensure: () => {
      const current = existsSync(path) ? readFileSync(path, "utf8").trim() : "";
      if (current !== "" && isWellFormedToken(current)) return { ok: true as const, value: { created: false } };
      write(entropy.next());
      return { ok: true as const, value: { created: true } };
    },
    rotate: () => {
      write(entropy.next());
      return { ok: true as const, value: { rotated: true as const } };
    },
  };
}

/** The stat mode of the token file, for the permission assertions of SEC-020. */
export function tokenFileMode(path: string): number | null {
  try {
    return statSync(path).mode & 0o777;
  } catch {
    return null;
  }
}
