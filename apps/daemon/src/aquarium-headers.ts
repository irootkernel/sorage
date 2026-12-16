import type { IncomingMessage } from "node:http";
import { type AppError, appError, err, ok, type Result } from "@sorage/core";

/**
 * Advisory I2 `Aquarium-*` client-context header validation and D9 contradiction
 * checks (ADR-0042, SVC-009, SVC-010, SEC-010, interfaces-and-operations §43.8).
 *
 * Every header value is strictly bounded and validated from `rawHeaders` (never
 * relying on comma-joined `req.headers`), and refusal errors NEVER interpolate raw
 * header values into `error.message` or `error.details`.
 */

export const AQUARIUM_HEADER_NAMES = [
  "Aquarium-Client",
  "Aquarium-Actor",
  "Aquarium-Actor-Via",
  "Aquarium-Principal-Ref",
  "Aquarium-Request-Id",
  "Aquarium-Origin",
  "Aquarium-Shell-Origin",
  "Aquarium-Auth-Strength",
  "Aquarium-Step-Up-At",
  "Aquarium-Passive-Read",
  "Aquarium-Context",
] as const;

export type AquariumHeaderName = (typeof AQUARIUM_HEADER_NAMES)[number];

export const AQUARIUM_CONTEXT_MAX_BYTES = 4_096;
export const AQUARIUM_CONTEXT_MAX_REFS = 16;
export const AQUARIUM_CONTEXT_REF_MAX_BYTES = 256;

const VISIBLE_ASCII_RE = /^[\x20-\x7e]*$/;
const CLIENT_RE = /^[a-z][a-z0-9-]{0,31}\/[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$/;
const ACTOR_VIA_RE = /^[a-z][a-z0-9-]{0,31}$/;
const PRINCIPAL_REF_RE = /^[a-z][a-z0-9-]{0,31}:[A-Za-z0-9_-]{16,128}$/;
const REQUEST_ID_RE = /^[A-Za-z0-9_-]{16,64}$/;
const SHELL_ORIGIN_RE = /^https?:\/\/[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?$/;
const STEP_UP_AT_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const I5_CONTEXT_REF_RE = /^aq:[a-z][a-z0-9]{0,31}:[a-z][a-z0-9-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,186}$/;

const CANONICAL_BY_LOWER = new Map<string, AquariumHeaderName>(
  AQUARIUM_HEADER_NAMES.map((name) => [name.toLowerCase(), name]),
);

/** Validated, bounded advisory I2 client-context record for `logs/sorage.log`. */
export interface AquariumClientContext {
  readonly client?: string;
  readonly actor?: "user";
  readonly actorVia?: string;
  readonly principalRef?: string;
  readonly requestId?: string;
  readonly origin?: "remote" | "local";
  readonly shellOrigin?: string;
  readonly authStrength?: "session" | "step-up";
  readonly stepUpAt?: string;
  readonly passiveRead?: true;
  readonly context?: readonly string[];
}

function headerInvalid(header: AquariumHeaderName, reason: string, message: string): Result<never, AppError> {
  return err(appError("CONFIG_INVALID", message, { header, reason }));
}

function isValidUtcInstant(value: string): boolean {
  const match = STEP_UP_AT_RE.exec(value);
  if (match === null) return false;
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const hour = Number(match[4]);
  const minute = Number(match[5]);
  const second = Number(match[6]);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59) return false;
  const date = new Date(0);
  date.setUTCFullYear(year, month - 1, day);
  date.setUTCHours(hour, minute, second, 0);
  return (
    date.getUTCFullYear() === year &&
    date.getUTCMonth() === month - 1 &&
    date.getUTCDate() === day &&
    date.getUTCHours() === hour &&
    date.getUTCMinutes() === minute &&
    date.getUTCSeconds() === second
  );
}

function isValidShellOrigin(value: string): boolean {
  return SHELL_ORIGIN_RE.test(value);
}

function parseContextHeader(raw: string, trimmed: string): Result<readonly string[], AppError> {
  if (Buffer.byteLength(raw, "utf8") > AQUARIUM_CONTEXT_MAX_BYTES) {
    return headerInvalid(
      "Aquarium-Context",
      "too_large",
      `Aquarium-Context exceeds the ${AQUARIUM_CONTEXT_MAX_BYTES}-byte limit`,
    );
  }
  const refs = trimmed.split(/, ?/);
  if (refs.length < 1 || refs.length > AQUARIUM_CONTEXT_MAX_REFS) {
    return headerInvalid(
      "Aquarium-Context",
      "count_out_of_range",
      `Aquarium-Context must contain 1 to ${AQUARIUM_CONTEXT_MAX_REFS} comma-separated I5 references`,
    );
  }
  for (const ref of refs) {
    if (Buffer.byteLength(ref, "utf8") > AQUARIUM_CONTEXT_REF_MAX_BYTES || !I5_CONTEXT_REF_RE.test(ref)) {
      return headerInvalid(
        "Aquarium-Context",
        "invalid_ref",
        "Aquarium-Context contains an invalid or oversized I5 reference",
      );
    }
  }
  return ok(refs);
}

/**
 * Parses and validates all 11 advisory I2 `Aquarium-*` headers from raw HTTP header
 * pairs (`[name0, value0, name1, value1, ...]`). Returns `ok(undefined)` when no
 * recognized `Aquarium-*` header is present (ordinary local caller).
 */
export function parseAquariumRawHeaders(
  rawHeaders: readonly string[],
): Result<AquariumClientContext | undefined, AppError> {
  const seen = new Map<AquariumHeaderName, string>();
  for (let i = 0; i < rawHeaders.length; i += 2) {
    const name = rawHeaders[i];
    if (name === undefined) continue;
    const canonical = CANONICAL_BY_LOWER.get(name.toLowerCase());
    if (canonical === undefined) continue;
    if (seen.has(canonical)) {
      return headerInvalid(canonical, "duplicate", `${canonical} header must appear at most once`);
    }
    seen.set(canonical, rawHeaders[i + 1] ?? "");
  }
  if (seen.size === 0) return ok(undefined);

  const parsed: {
    client?: string;
    actor?: "user";
    actorVia?: string;
    principalRef?: string;
    requestId?: string;
    origin?: "remote" | "local";
    shellOrigin?: string;
    authStrength?: "session" | "step-up";
    stepUpAt?: string;
    passiveRead?: true;
    context?: readonly string[];
  } = {};

  for (const [header, raw] of seen.entries()) {
    if (Buffer.byteLength(raw, "utf8") > AQUARIUM_CONTEXT_MAX_BYTES) {
      return headerInvalid(header, "too_large", `${header} exceeds maximum allowed byte length`);
    }
    if (!VISIBLE_ASCII_RE.test(raw)) {
      return headerInvalid(
        header,
        "invalid_characters",
        `${header} must contain visible ASCII characters (0x20-0x7E) only`,
      );
    }
    const trimmed = raw.trim();
    if (trimmed === "") {
      return headerInvalid(header, "empty", `${header} must not be empty`);
    }

    switch (header) {
      case "Aquarium-Client":
        if (!CLIENT_RE.test(trimmed)) {
          return headerInvalid(
            header,
            "invalid_format",
            "Aquarium-Client does not match the required client/version grammar",
          );
        }
        parsed.client = trimmed;
        break;
      case "Aquarium-Actor":
        if (trimmed !== "user") {
          return headerInvalid(header, "invalid_value", "Aquarium-Actor must be the exact literal 'user'");
        }
        parsed.actor = "user";
        break;
      case "Aquarium-Actor-Via":
        if (!ACTOR_VIA_RE.test(trimmed)) {
          return headerInvalid(
            header,
            "invalid_format",
            "Aquarium-Actor-Via does not match the required identifier grammar",
          );
        }
        parsed.actorVia = trimmed;
        break;
      case "Aquarium-Principal-Ref":
        if (!PRINCIPAL_REF_RE.test(trimmed)) {
          return headerInvalid(
            header,
            "invalid_format",
            "Aquarium-Principal-Ref does not match the required principal reference grammar",
          );
        }
        parsed.principalRef = trimmed;
        break;
      case "Aquarium-Request-Id":
        if (!REQUEST_ID_RE.test(trimmed)) {
          return headerInvalid(
            header,
            "invalid_format",
            "Aquarium-Request-Id must be 16 to 64 base64url/ASCII identifier characters",
          );
        }
        parsed.requestId = trimmed;
        break;
      case "Aquarium-Origin":
        if (trimmed !== "remote" && trimmed !== "local") {
          return headerInvalid(header, "invalid_value", "Aquarium-Origin must be 'remote' or 'local'");
        }
        parsed.origin = trimmed;
        break;
      case "Aquarium-Shell-Origin":
        if (!isValidShellOrigin(trimmed)) {
          return headerInvalid(
            header,
            "invalid_format",
            "Aquarium-Shell-Origin must be an http(s) origin without path, query, or fragment",
          );
        }
        parsed.shellOrigin = trimmed;
        break;
      case "Aquarium-Auth-Strength":
        if (trimmed !== "session" && trimmed !== "step-up") {
          return headerInvalid(header, "invalid_value", "Aquarium-Auth-Strength must be 'session' or 'step-up'");
        }
        parsed.authStrength = trimmed;
        break;
      case "Aquarium-Step-Up-At":
        if (!isValidUtcInstant(trimmed)) {
          return headerInvalid(
            header,
            "invalid_format",
            "Aquarium-Step-Up-At must be a valid UTC instant in YYYY-MM-DDTHH:MM:SSZ format",
          );
        }
        parsed.stepUpAt = trimmed;
        break;
      case "Aquarium-Passive-Read":
        if (trimmed !== "1") {
          return headerInvalid(header, "invalid_value", "Aquarium-Passive-Read must be the exact literal '1'");
        }
        parsed.passiveRead = true;
        break;
      case "Aquarium-Context": {
        const refs = parseContextHeader(raw, trimmed);
        if (!refs.ok) return refs;
        parsed.context = refs.value;
        break;
      }
    }
  }

  // Pairing rule (§43.8, SVC-010): Aquarium-Step-Up-At is permitted ONLY when
  // Aquarium-Auth-Strength: step-up is also present.
  if (parsed.stepUpAt !== undefined && parsed.authStrength !== "step-up") {
    return headerInvalid(
      "Aquarium-Step-Up-At",
      "missing_step_up_strength",
      "Aquarium-Step-Up-At requires Aquarium-Auth-Strength: step-up",
    );
  }

  return ok(parsed);
}

/** Parses and validates the 11 advisory I2 `Aquarium-*` headers from an HTTP request. */
export function parseAquariumHeaders(request: IncomingMessage): Result<AquariumClientContext | undefined, AppError> {
  return parseAquariumRawHeaders(request.rawHeaders);
}

/**
 * Enforces D9 contradiction 1 (§43.8, SVC-010): `Aquarium-Passive-Read: 1` is permitted
 * ONLY on `GET` / `HEAD` requests of class `read`. Refuses `read_with_effect`,
 * `local_only`, mutations, and non-`GET`/`HEAD` methods with `422 CONFIG_INVALID`.
 */
export function validatePassiveRead(
  clientContext: AquariumClientContext | undefined,
  method: string,
  passiveReadAllowed: boolean,
): Result<void, AppError> {
  if (clientContext?.passiveRead !== true) return ok(undefined);
  if ((method !== "GET" && method !== "HEAD") || !passiveReadAllowed) {
    return headerInvalid(
      "Aquarium-Passive-Read",
      "passive_read_contradiction",
      "Aquarium-Passive-Read: 1 is permitted only on GET or HEAD operations of class 'read'",
    );
  }
  return ok(undefined);
}

/**
 * Enforces D9 contradiction 2 (§43.8, SVC-010): `Aquarium-Actor: user` contradicts
 * an explicit `as=<project-slug>` actor supplied without `asUser=true` on an
 * actor-scoped route.
 */
export function validateActorContradiction(
  clientContext: AquariumClientContext | undefined,
  as: string | undefined,
  asUser: boolean | undefined,
): Result<void, AppError> {
  if (clientContext?.actor !== "user") return ok(undefined);
  if (as !== undefined && asUser !== true) {
    return headerInvalid(
      "Aquarium-Actor",
      "actor_contradiction",
      "Aquarium-Actor: user contradicts an explicit project actor parameter without asUser=true",
    );
  }
  return ok(undefined);
}
