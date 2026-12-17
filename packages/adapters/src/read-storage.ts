import { homedir } from "node:os";
import { join, resolve } from "node:path";
import { type AppError, appError, err, expandConfigurationPath, ok, type Result } from "@sorage/core";
import { createConfigStore } from "./config-store";
import { computeDomainChanges, type RuntimeChangesDomains, type RuntimeChangesSnapshot } from "./domain-changes";
import { createHomePaths, type HomeEnvironment, type HomePaths } from "./home";
import { createNodeLockProbePorts, vaultMoveLockHeld, vaultMovePauseRefusal } from "./lockfile";
import type { ContentionSurface } from "./storage-contention";
import { type CoveredReadConnection, openCoveredReadConnection } from "./sqlite/read-admission";
import { openVault } from "./vault";

/**
 * The composition entry of the covered zero-write reads (RDR-001, RDR-002):
 * the CLI opens storage here, injects the returned connection into the
 * existing domain port factories through their `database` seam, and closes it
 * when the command ends. Nothing on this path drains intents, migrates,
 * sweeps a spool, cleans up, or writes a log; the initialization gate is the
 * same operational configuration read every composition performs, and the
 * storage state matrix lives in the shared primitive.
 *
 * `vaultAdmission` preserves, read-only and write-free, exactly the admission
 * sequence a covered read's pre-Task path performed: the Memo reads' startup
 * drain checked the vault-move fence and then opened the Vault before serving,
 * so the covered Memo reads keep both checks with their existing refusal
 * envelopes — `SERVICE_PAUSED` under a live `vault-move.lock`, then
 * `openVault`'s state-specific refusal (RDR-005 keeps the existing exits;
 * `vaultMoveLockHeld` only reads the lock and probes the pid, and `openVault`
 * writes nothing). The Handoff and Project reads never ran the drain and pass
 * no flag.
 */

export interface CoveredReadStorageOptions {
  env?: HomeEnvironment | undefined;
  userHome?: string | undefined;
  /**
   * The invoking command family whose stamped refusal a storage-state failure
   * carries (SHR-015); the Memo composition has no surface and keeps its
   * existing unclassified `INTERNAL_ERROR` for residual failures.
   */
  surface?: ContentionSurface | undefined;
  /**
   * Perform the read-only vault-move fence check and Vault admission after
   * storage opens. Reserved for the covered reads whose pre-Task path made
   * these checks (today the Memo reads, through their drain); callers whose
   * path did not must not pass this.
   */
  vaultAdmission?: boolean;
}

export interface CoveredReadStorage extends CoveredReadConnection {
  home: HomePaths;
  databasePath: string;
  installationId: string;
}

export type { RuntimeChangesDomains, RuntimeChangesSnapshot };
export { computeDomainChanges };

export function openCoveredReadStorage(options: CoveredReadStorageOptions = {}): Result<CoveredReadStorage, AppError> {
  const env = options.env ?? process.env;
  const userHome = options.userHome ?? homedir();
  const home = createHomePaths({ SORAGE_HOME: env.SORAGE_HOME }, userHome);
  const config = createConfigStore({ home, lockPorts: createNodeLockProbePorts(), userHome });
  const read = config.readForOperation();
  if (!read.ok) return err(read.error);
  if (read.value === null) {
    return err(
      appError("NOT_INITIALIZED", "Sorage has not been initialized.", { expectedConfigPath: home.configFile }),
    );
  }
  const databasePath = resolve(home.stateDir, "sorage.sqlite3");
  const connection = openCoveredReadConnection(databasePath, options.surface);
  if (!connection.ok) return err(connection.error);
  if (options.vaultAdmission === true) {
    // The pre-Task drain's order, kept read-only: the vault-move fence first,
    // then the Vault admission. `vaultMoveLockHeld` reads the lock and probes
    // the pid; the shared refusal builder keeps the drain's envelope verbatim.
    if (vaultMoveLockHeld(home.runDir)) {
      connection.value.close();
      return err(vaultMovePauseRefusal(join(home.runDir, "vault-move.lock")));
    }
    // The same expanded path and installation identity the drain's admission
    // used; the refusal keeps openVault's state-specific recovery verbatim.
    const vaultPath = expandConfigurationPath(read.value.config.vault.path, userHome, home.home);
    const vault = openVault(vaultPath, read.value.config.installationId);
    if (!vault.ok) {
      connection.value.close();
      return err(vault.error);
    }
  }
  return ok({
    ...connection.value,
    home,
    databasePath,
    installationId: read.value.config.installationId,
  });
}

const SAFE_CHANGES_DETAIL_KEYS = new Set([
  "appliedMaximum",
  "knownMaximum",
  "storageContention",
  "entryCount",
  "schemaVersion",
  "supportedSchemaVersion",
]);

const PATH_DETAIL_KEYS = [
  "vaultPath",
  "lockPath",
  "databasePath",
  "sidecarPath",
  "expectedConfigPath",
  "configFile",
  "path",
] as const;

const FIXED_CHANGES_ERROR_MESSAGES: Readonly<Record<string, string>> = {
  CONFIG_INVALID: "Sorage configuration is invalid or unreadable.",
  NOT_INITIALIZED: "Sorage has not been initialized.",
  SERVICE_PAUSED: "A Vault move or restore is in progress; wait for it to finish and retry.",
  VAULT_INTEGRITY_ERROR: "Vault integrity verification failed.",
  VAULT_SCHEMA_UNSUPPORTED: "The Vault schema version is not supported by this build.",
  STORAGE_INTEGRITY_ERROR: "Storage integrity verification failed.",
  STORAGE_MIGRATION_REQUIRED: "The database schema requires migration before this read can proceed.",
  STORAGE_SCHEMA_UNSUPPORTED: "The database schema version is not supported by this build.",
  STORAGE_INSPECTION_UNAVAILABLE: "Runtime storage is temporarily unavailable; retry identically.",
  INTERNAL_ERROR: "Change marker storage read failed.",
};

function scrubHostPathsFromText(text: string, knownPaths: readonly string[]): string {
  let scrubbed = text;
  const sorted = [...new Set(knownPaths.filter((p) => p !== ""))].sort((a, b) => b.length - a.length);
  for (const path of sorted) {
    scrubbed = scrubbed.replaceAll(path, "<redacted>");
  }
  // Defense in depth: scrub any remaining absolute POSIX, home-tilde, or Windows path tokens
  // preceded by start-of-string, whitespace, or delimiter characters.
  scrubbed = scrubbed.replace(/(^|[\s'"(=:])(?:~\/[^\s'",:;()]+|(\/[^\s'",:;()]+)+)/g, "$1<redacted>");
  scrubbed = scrubbed.replace(/(^|[\s'"(=:])[A-Za-z]:\\[^\s'",:;()]+/g, "$1<redacted>");
  return scrubbed;
}

/**
 * Strips host filesystem paths and raw YAML excerpts from `GET /api/v1/changes`
 * storage/config/Vault error envelopes (`SVC-013`, B2) using fixed remote-safe
 * messages while preserving exact symbolic `code`, HTTP status mapping, safe
 * non-path details, and actionable recovery guidance.
 */
export function sanitizeChangesError(error: AppError, knownPaths: readonly string[] = []): AppError {
  const paths = [...knownPaths];
  if (error.details !== undefined) {
    for (const key of PATH_DETAIL_KEYS) {
      const value = error.details[key];
      if (typeof value === "string" && value !== "") {
        paths.push(value);
        if (key === "vaultPath") {
          paths.push(join(value, ".sorage-vault.json"));
        }
      }
    }
  }
  const message = FIXED_CHANGES_ERROR_MESSAGES[error.code] ?? scrubHostPathsFromText(error.message, paths);
  let safeDetails: Record<string, unknown> | undefined;
  if (error.details !== undefined) {
    const kept: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(error.details)) {
      if (SAFE_CHANGES_DETAIL_KEYS.has(key)) kept[key] = value;
    }
    if (Object.keys(kept).length > 0) safeDetails = kept;
  }
  const recovery =
    error.recovery !== undefined
      ? {
          ...error.recovery,
          ...(error.recovery.suggestedCommand !== undefined
            ? { suggestedCommand: scrubHostPathsFromText(error.recovery.suggestedCommand, paths) }
            : {}),
        }
      : undefined;
  return {
    code: error.code,
    message,
    ...(safeDetails !== undefined ? { details: safeDetails } : {}),
    ...(recovery !== undefined ? { recovery } : {}),
  };
}

/**
 * Computes the zero-write per-domain change marker snapshot for `GET /api/v1/changes`
 * (SVC-013, RDR-001, RDR-002, interfaces-and-operations §43.9) over the covered
 * read-only storage path with read-only vault-move fence and Vault marker admission.
 *
 * Uses the `"runtime"` contention surface so open-stage contention surfaces
 * retryable `503 STORAGE_INSPECTION_UNAVAILABLE` rather than a Memo-worded 500,
 * and scrubs host paths from every returned error envelope (`SVC-013`).
 */
export function readCoveredDomainChanges(
  options: CoveredReadStorageOptions = {},
): Result<RuntimeChangesSnapshot, AppError> {
  const env = options.env ?? process.env;
  const userHome = options.userHome ?? homedir();
  const home = createHomePaths({ SORAGE_HOME: env.SORAGE_HOME }, userHome);
  const knownPaths = [home.home, home.configFile, home.stateDir, home.runDir];
  const storage = openCoveredReadStorage({
    ...options,
    surface: options.surface ?? "runtime",
    vaultAdmission: true,
  });
  if (!storage.ok) return err(sanitizeChangesError(storage.error, knownPaths));
  try {
    const computed = computeDomainChanges(storage.value.db, storage.value.installationId);
    return computed.ok ? computed : err(sanitizeChangesError(computed.error, knownPaths));
  } finally {
    storage.value.close();
  }
}
