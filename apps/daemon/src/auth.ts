import { type BigIntStats, statSync } from "node:fs";
import { appError, tokensEqual, type AppError } from "@sorage/core";
import type { ApiTokenStorePort } from "@sorage/core";

/**
 * The bearer authentication layer of section 17 (SEC-002, SEC-020, RET-002):
 * a loopback request with no `Authorization` header is `UNAUTHENTICATED`, a
 * presented token that does not match the current Installation API token in
 * `state/api-token` is `TOKEN_INVALID`, and every UDS connection carries the
 * transport-bound `client` context without a bearer token.
 */

export type AuthenticatedKind = "api-token" | "client";

export interface AuthenticatedContext {
  kind: AuthenticatedKind;
}

export type AuthResult = { ok: true; context: AuthenticatedContext } | { ok: false; error: AppError };

export interface SessionService {
  /** Evaluates a presented bearer token against the Installation API token. */
  authenticate(presented: string): AuthResult;
  /** Clears cached token state immediately after rotation. */
  invalidate?(): void;
  /** Returns all live and rotated API token material that must be scrubbed from structured logs (SEC-010). */
  activeSecrets?(): readonly string[];
}

export interface SessionServiceOptions {
  token: ApiTokenStorePort;
}

interface CachedTokenStat {
  dev: bigint;
  ino: bigint;
  mode: bigint;
  size: bigint;
  mtimeNs: bigint;
  ctimeNs: bigint;
  value: string;
}

export function createSessionService(options: SessionServiceOptions): SessionService {
  // Redaction-only set of every genuine API token ever observed by this daemon
  // instance (live and rotated). Failed unauthenticated inputs never enter this
  // set (SEC-010).
  const redactedSecrets = new Set<string>();
  let cachedStat: CachedTokenStat | null = null;
  let lastToken: string | null = null;

  const updateObservedToken = (next: string | null): string | null => {
    if (next === null) {
      if (lastToken !== null) redactedSecrets.add(lastToken);
      lastToken = null;
      return null;
    }
    redactedSecrets.add(next);
    if (lastToken !== null && !tokensEqual(lastToken, next)) {
      redactedSecrets.add(lastToken);
    }
    lastToken = next;
    return next;
  };

  const readCurrentToken = (): string | null => {
    let st: BigIntStats | null = null;
    try {
      st = statSync(options.token.path, { bigint: true });
    } catch {
      // File missing, unreadable, or synthetic path in an in-memory test store:
      // never serve a stale cached value; fall back to the port's own read().
      cachedStat = null;
      return updateObservedToken(options.token.read());
    }
    if (!st.isFile()) {
      cachedStat = null;
      return updateObservedToken(null);
    }
    if (
      cachedStat !== null &&
      cachedStat.dev === st.dev &&
      cachedStat.ino === st.ino &&
      cachedStat.mode === st.mode &&
      cachedStat.size === st.size &&
      cachedStat.mtimeNs === st.mtimeNs &&
      cachedStat.ctimeNs === st.ctimeNs
    ) {
      return cachedStat.value;
    }
    const fresh = updateObservedToken(options.token.read());
    if (fresh === null) {
      // Never negatively cache null so transient read errors or same-tick permission
      // recovery do not latch authentication closed.
      cachedStat = null;
      return null;
    }
    cachedStat = {
      dev: st.dev,
      ino: st.ino,
      mode: st.mode,
      size: st.size,
      mtimeNs: st.mtimeNs,
      ctimeNs: st.ctimeNs,
      value: fresh,
    };
    return fresh;
  };

  return {
    authenticate: (presented: string) => {
      const current = readCurrentToken();
      if (current === null) {
        return { ok: false, error: appError("TOKEN_INVALID", "the presented token is unknown, rotated, or expired") };
      }
      if (tokensEqual(current, presented)) {
        return { ok: true, context: { kind: "api-token" } };
      }
      return { ok: false, error: appError("TOKEN_INVALID", "the presented token is unknown, rotated, or expired") };
    },
    invalidate: () => {
      if (lastToken !== null) redactedSecrets.add(lastToken);
      cachedStat = null;
      lastToken = null;
    },
    activeSecrets: () => {
      readCurrentToken();
      return [...redactedSecrets];
    },
  };
}

/** Extracts the bearer value from an `Authorization` header, or null when absent. */
export function bearerValue(header: string | undefined): string | null {
  if (header === undefined) return null;
  const match = /^Bearer[ ]+(\S+)$/.exec(header.trim());
  return match === null ? null : (match[1] ?? null);
}
