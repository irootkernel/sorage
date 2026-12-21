import { type AppError, appError, type ErrorCode, err, ok, type Result } from "./errors";

/**
 * Aquarium correlation references (milestone M14, ADR-0044, interface section
 * 44, CTX-001 to CTX-003): pure grammar validation, explicit-first bounded
 * deduplication, canonical SQLite JSON serialization/parsing, strict Format 6
 * snapshot validation, and CLI-only ambient `AQUARIUM_CONTEXT` parsing/merge.
 */

export const CONTEXT_REF_PATTERN = /^aq:[a-z][a-z0-9]{0,31}:[a-z][a-z0-9-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,186}$/;
export const MAX_CONTEXT_REFS = 16;
export const MAX_CONTEXT_REF_BYTES = 256;
export const AQUARIUM_CONTEXT_MAX_BYTES = 4_096;

export const AQUARIUM_CONTEXT_WARNING_PREFIX = "sorage: warning: AQUARIUM_CONTEXT ";

export type AmbientAquariumContextIgnoreReason =
  | "exceeds 4096 bytes"
  | "invalid JSON"
  | "unsupported version"
  | "invalid structure";

export interface AmbientAquariumContextResult {
  refs: string[];
  ignoredReason: AmbientAquariumContextIgnoreReason | null;
  invalidCount: number;
}

export interface MergedContextRefsResult {
  refs: string[];
  warning: string | null;
  invalidCount: number;
  overflowCount: number;
  ignoredReason: AmbientAquariumContextIgnoreReason | null;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** True when `value` is a canonical UTF-8 correlation reference matching CTX-001 without trimming. */
export function isValidContextRef(value: unknown): value is string {
  return (
    typeof value === "string" &&
    Buffer.byteLength(value, "utf8") <= MAX_CONTEXT_REF_BYTES &&
    CONTEXT_REF_PATTERN.test(value)
  );
}

/**
 * Validates explicit caller-supplied correlation references fail-closed before
 * deduplication (CTX-002): rejects non-arrays, more than 16 raw entries, and
 * any non-string, >256-byte, or grammar-failing entry; deduplicates preserving
 * first occurrence.
 */
export function validateExplicitContextRefs(
  value: unknown,
  errorCode: ErrorCode = "CONFIG_INVALID",
): Result<string[], AppError> {
  if (!Array.isArray(value)) {
    return err(appError(errorCode, "context_refs must be an array of correlation reference strings"));
  }
  if (value.length > MAX_CONTEXT_REFS) {
    return err(
      appError(
        errorCode,
        `context_refs accepts at most ${String(MAX_CONTEXT_REFS)} explicit references before deduplication`,
        { count: value.length, maximum: MAX_CONTEXT_REFS },
      ),
    );
  }
  const seen = new Set<string>();
  const deduped: string[] = [];
  for (let index = 0; index < value.length; index++) {
    const entry: unknown = value[index];
    if (!isValidContextRef(entry)) {
      return err(
        appError(errorCode, `context_refs[${String(index)}] is not a valid Aquarium correlation reference`, {
          index,
        }),
      );
    }
    if (!seen.has(entry)) {
      seen.add(entry);
      deduped.push(entry);
    }
  }
  return ok(deduped);
}

/**
 * Strictly validates stored or Format-6 snapshot `context_refs` (CTX-006,
 * section 44.8): must be an array of at most 16 distinct valid correlation
 * reference strings. Duplicates, missing arrays, malformed entries, or >16
 * entries fail closed.
 */
export function validateSnapshotContextRefs(
  value: unknown,
  errorCode: ErrorCode = "VAULT_INTEGRITY_ERROR",
): Result<string[], AppError> {
  if (!Array.isArray(value)) {
    return err(appError(errorCode, "Snapshot context_refs must be an array of correlation reference strings"));
  }
  if (value.length > MAX_CONTEXT_REFS) {
    return err(
      appError(errorCode, `Snapshot context_refs exceeds the maximum of ${String(MAX_CONTEXT_REFS)} references`, {
        count: value.length,
        maximum: MAX_CONTEXT_REFS,
      }),
    );
  }
  const seen = new Set<string>();
  const refs: string[] = [];
  for (let index = 0; index < value.length; index++) {
    const entry: unknown = value[index];
    if (!isValidContextRef(entry)) {
      return err(
        appError(errorCode, `Snapshot context_refs[${String(index)}] is not a valid Aquarium correlation reference`, {
          index,
        }),
      );
    }
    if (seen.has(entry)) {
      return err(
        appError(errorCode, `Snapshot context_refs contains a duplicate reference at index ${String(index)}`, {
          index,
        }),
      );
    }
    seen.add(entry);
    refs.push(entry);
  }
  return ok(refs);
}

/** Serializes validated, distinct correlation references into canonical compact SQLite JSON text (`[]` or `["aq:..."]`). */
export function serializeContextRefsJson(refs: readonly string[]): Result<string, AppError> {
  const checked = validateSnapshotContextRefs(refs, "STORAGE_INTEGRITY_ERROR");
  if (!checked.ok) return checked;
  return ok(JSON.stringify(checked.value));
}

/** Parses persisted SQLite `context_refs_json` text into a validated, distinct string array. */
export function parseContextRefsJson(raw: unknown): Result<string[], AppError> {
  if (typeof raw !== "string") {
    return err(appError("STORAGE_INTEGRITY_ERROR", "Stored context_refs_json is not a string"));
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw) as unknown;
  } catch {
    return err(appError("STORAGE_INTEGRITY_ERROR", "Stored context_refs_json is not valid JSON"));
  }
  return validateSnapshotContextRefs(parsed, "STORAGE_INTEGRITY_ERROR");
}

/**
 * Parses an ambient `AQUARIUM_CONTEXT` string under section 44.3 (CTX-003):
 * checks the 4,096-byte raw UTF-8 cap before JSON parsing, ignores whole
 * malformed/wrong-version/wrong-structure payloads with a reason, ignores
 * unknown top-level keys silently, and drops invalid ref elements individually.
 */
export function parseAmbientAquariumContext(rawEnvValue: string | undefined): AmbientAquariumContextResult {
  if (rawEnvValue === undefined || rawEnvValue === "") {
    return { refs: [], ignoredReason: null, invalidCount: 0 };
  }
  if (Buffer.byteLength(rawEnvValue, "utf8") > AQUARIUM_CONTEXT_MAX_BYTES) {
    return { refs: [], ignoredReason: "exceeds 4096 bytes", invalidCount: 0 };
  }
  if (!rawEnvValue.isWellFormed()) {
    return { refs: [], ignoredReason: "invalid JSON", invalidCount: 0 };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawEnvValue) as unknown;
  } catch {
    return { refs: [], ignoredReason: "invalid JSON", invalidCount: 0 };
  }
  if (!isPlainObject(parsed)) {
    return { refs: [], ignoredReason: "invalid structure", invalidCount: 0 };
  }
  if (!Object.hasOwn(parsed, "v")) {
    return { refs: [], ignoredReason: "invalid structure", invalidCount: 0 };
  }
  if (typeof parsed.v !== "number" || !Number.isInteger(parsed.v) || parsed.v !== 1) {
    return { refs: [], ignoredReason: "unsupported version", invalidCount: 0 };
  }
  if (!Object.hasOwn(parsed, "refs") || !Array.isArray(parsed.refs)) {
    return { refs: [], ignoredReason: "invalid structure", invalidCount: 0 };
  }
  const refs: string[] = [];
  let invalidCount = 0;
  for (const entry of parsed.refs) {
    if (isValidContextRef(entry)) {
      refs.push(entry);
    } else {
      invalidCount += 1;
    }
  }
  return { refs, ignoredReason: null, invalidCount };
}

/** Formats the single-line stderr diagnostic for ambient `AQUARIUM_CONTEXT` issues (CTX-003), never echoing raw input. */
export function formatAquariumContextWarning(input: {
  ignoredReason: AmbientAquariumContextIgnoreReason | null;
  invalidCount: number;
  overflowCount: number;
}): string | null {
  if (input.ignoredReason !== null) {
    return `${AQUARIUM_CONTEXT_WARNING_PREFIX}ignored (${input.ignoredReason})`;
  }
  if (input.invalidCount > 0 && input.overflowCount > 0) {
    return `${AQUARIUM_CONTEXT_WARNING_PREFIX}dropped ${String(input.invalidCount)} invalid and ${String(input.overflowCount)} overflowing reference(s)`;
  }
  if (input.invalidCount > 0) {
    return `${AQUARIUM_CONTEXT_WARNING_PREFIX}dropped ${String(input.invalidCount)} invalid reference(s)`;
  }
  if (input.overflowCount > 0) {
    return `${AQUARIUM_CONTEXT_WARNING_PREFIX}dropped ${String(input.overflowCount)} reference(s) beyond the ${String(MAX_CONTEXT_REFS)}-reference limit`;
  }
  return null;
}

/**
 * Performs explicit-first bounded deduplication and ambient merge (CTX-002,
 * CTX-003): explicit references are validated fail-closed before deduplication,
 * then valid unseen ambient references are appended in order up to 16 slots,
 * deduplicating repeats silently and producing at most one combined stderr
 * diagnostic line.
 */
export function mergeContextRefs(
  explicitRefs: unknown,
  ambient: AmbientAquariumContextResult,
  errorCode: ErrorCode = "CONFIG_INVALID",
): Result<MergedContextRefsResult, AppError> {
  const validatedExplicit = validateExplicitContextRefs(explicitRefs, errorCode);
  if (!validatedExplicit.ok) return validatedExplicit;

  const merged = [...validatedExplicit.value];
  const seen = new Set<string>(merged);
  let overflowCount = 0;

  if (ambient.ignoredReason === null) {
    for (const ref of ambient.refs) {
      if (seen.has(ref)) continue;
      seen.add(ref);
      if (merged.length < MAX_CONTEXT_REFS) {
        merged.push(ref);
      } else {
        overflowCount += 1;
      }
    }
  }

  const warning = formatAquariumContextWarning({
    ignoredReason: ambient.ignoredReason,
    invalidCount: ambient.invalidCount,
    overflowCount,
  });

  return ok({
    refs: merged,
    warning,
    invalidCount: ambient.invalidCount,
    overflowCount,
    ignoredReason: ambient.ignoredReason,
  });
}
