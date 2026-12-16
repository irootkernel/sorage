import { homedir } from "node:os";
import { existsSync, lstatSync, readFileSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import {
  appError,
  err,
  isManagedContentStorageKey,
  isManagedStorageKey,
  ok,
  type AppError,
  type Result,
} from "@sorage/core";
import type { Configuration } from "@sorage/core";
import { createConfigStore } from "./config-store";
import { validateArtifactContentLinks } from "./content-layout";
import { writeFileAtomic } from "./fs-atomic";
import { createNodeHomePaths, ensureRunDir, MAX_UDS_SOCKET_PATH_BYTES, type HomePaths } from "./home";
import { acquireLock, createNodeLockProbePorts, isPidAlive } from "./lockfile";
import { digestManagedFileAsync, type ManagedAbortSignal } from "./managed-paths";
import { asAppCommandError } from "./storage-contention";
import { openSorageDatabase } from "./sqlite/connection";
import { productionMigrationPlan } from "./sqlite/migrations";
import { asSchemaAdmission, openAndMigrate } from "./sqlite/migrator";
import { withInstallationInspection } from "./preflight";

/**
 * The daemon composition surface (RUN-006, RUN-013, SEC-015): the atomic
 * `run/daemon.json` record, the lifetime `daemon.lock` with dead-pid recovery, the
 * configuration read, and the bounded Artifact checksum query the periodic sweep
 * walks. The daemon and the CLI reach these through this module only.
 */
export interface DaemonRunRecord {
  pid: number;
  host: string;
  port: number;
  /** Canonical local Unix domain socket path `<SORAGE_HOME>/run/daemon.sock` (GEN-005, SVC-002). */
  socketPath?: string | undefined;
  startedAt: string;
  version: string;
  installationId: string;
}

export interface DaemonLockAcquisition {
  ok: boolean;
  /** The reason a live lock could not be taken; absent when `ok` is true. */
  reason?: "live-owner";
  release?(): void;
}

export interface ArtifactSweepBatch {
  records: Array<{ storageKey: string; sha256: string; bytes: number }>;
  /** The cursor the next tick starts from, or null when the registry was fully walked. */
  nextCursor: string | null;
  /** The bytes this batch plans to read, bounded by the tick budget. */
  plannedBytes: number;
  /** The resolved Vault root used to plan this batch, reused by the tick's hash pass. */
  vaultPath?: string;
  /**
   * Present when the Artifact-record relationship could not be verified: the
   * tick reports the failure honestly, hashes nothing, and keeps its cursor so
   * a repaired installation resumes at the same position. Never an uncaught
   * exception — the daemon's sweep timer must stay alive.
   */
  failure?: Pick<AppError, "code" | "message">;
}

export interface ArtifactBatchOptions {
  /** Optional daemon-owned SQLite connection to reuse without reopening the database. */
  database?: NodeDaemonDatabase | undefined;
  /** Optional pre-resolved Vault path to avoid re-reading config.yaml. */
  vaultPath?: string | undefined;
}

export interface HashArtifactOptions {
  /** Optional pre-resolved Vault path from the batch to avoid re-reading config.yaml per file. */
  vaultPath?: string | undefined;
  /** Optional abort signal triggered during daemon drain. */
  signal?: ManagedAbortSignal | undefined;
}

export interface NodeDaemonPorts {
  home: HomePaths;
  /** Reads the resolved configuration, or null before initialization. */
  readConfiguration(): Result<{ config: Configuration; installationId: string } | null, AppError>;
  readDaemonRecord(): DaemonRunRecord | null;
  writeDaemonRecord(record: DaemonRunRecord): void;
  removeDaemonRecord(): void;
  acquireDaemonLock(): DaemonLockAcquisition;
  isPidAlive(pid: number): boolean;
  /** One bounded batch of materialized Artifact records ordered by storage key. */
  nextArtifactBatch(fromKey: string | null, byteBudget: number, options?: ArtifactBatchOptions): ArtifactSweepBatch;
  /** Recomputes the SHA-256 of one stored Artifact file asynchronously via streaming; null when unreadable or aborted. */
  hashArtifact(storageKey: string, options?: HashArtifactOptions): Promise<string | null>;
  /** The resolved Vault path of the current configuration, or null. */
  vaultPath(): string | null;
}

export interface NodeDaemonPortsOptions {
  env?: NodeJS.ProcessEnv | undefined;
}

/** The daemon-owned database handle exposed only through this composition module. */
export type NodeDaemonDatabase = ReturnType<typeof openAndMigrate>["db"];

/** Opens and migrates the one connection the daemon owns for its whole lifetime. */
export function openNodeDaemonDatabase(stateDir: string): NodeDaemonDatabase {
  const plan = productionMigrationPlan();
  return openAndMigrate(join(stateDir, "sorage.sqlite3"), plan.migrations, { rebuilds: plan.rebuilds }).db;
}

export function createNodeDaemonPorts(options: NodeDaemonPortsOptions = {}): NodeDaemonPorts {
  const home = createNodeHomePaths(options.env ?? process.env);
  const daemonJson = join(home.runDir, "daemon.json");
  const userHome = options.env?.HOME ?? options.env?.USERPROFILE ?? homedir();
  const store = createConfigStore({ home, lockPorts: createNodeLockProbePorts(), userHome });

  return {
    home,
    readConfiguration: () => {
      const current = store.read();
      if (!current.ok) return current;
      if (current.value === null) return ok(null);
      return ok({ config: current.value.config, installationId: current.value.config.installationId });
    },
    readDaemonRecord: () => {
      try {
        return JSON.parse(readFileSync(daemonJson, "utf8")) as DaemonRunRecord;
      } catch {
        return null;
      }
    },
    writeDaemonRecord: (record) => {
      ensureRunDir(home.runDir);
      atomicWrite(daemonJson, `${JSON.stringify(record, null, 2)}\n`);
    },
    removeDaemonRecord: () => {
      try {
        unlinkSync(daemonJson);
      } catch {
        // A clean stop is idempotent; the record may already be gone.
      }
    },
    acquireDaemonLock: () => {
      const acquisition = acquireLock({
        path: home.lockFile("daemon"),
        lock: "daemon",
        ports: createNodeLockProbePorts(),
      });
      if (acquisition.ok) return { ok: true, release: acquisition.release };
      return { ok: false, reason: "live-owner" };
    },
    isPidAlive,
    nextArtifactBatch: (fromKey, byteBudget, batchOptions) => {
      const databasePath = join(home.stateDir, "sorage.sqlite3");
      if (batchOptions?.database === undefined && !existsSync(databasePath)) {
        return { records: [], nextCursor: null, plannedBytes: 0 };
      }
      const vault = batchOptions?.vaultPath ?? vaultPathOf(store);
      if (vault === null) return { records: [], nextCursor: null, plannedBytes: 0 };

      const borrowedDb = batchOptions?.database;
      const db = borrowedDb ?? openSorageDatabase(databasePath);
      try {
        // The shared content-link guard runs before the cursor and materialized
        // filters: an Artifact whose authoritative record row is missing must
        // surface as an explicit failed batch the runtime reports, never as a
        // silently shortened — falsely healthy — walk (SHR-004, SEC-014).
        const links = validateArtifactContentLinks(db);
        if (!links.ok) {
          return {
            records: [],
            nextCursor: fromKey,
            plannedBytes: 0,
            vaultPath: vault,
            failure: { code: links.error.code, message: links.error.message },
          };
        }
        // The cursor names the first record the previous tick could not fit, so the
        // walk resumes at that record itself, never skipping past it.
        const statement =
          fromKey === null
            ? db.prepare(
                "SELECT c.storage_key AS storage_key, c.sha256 AS sha256 FROM artifacts a JOIN content_records c ON c.id = a.content_record_id WHERE c.materialized = 1 AND c.storage_key IS NOT NULL ORDER BY c.storage_key",
              )
            : db.prepare(
                "SELECT c.storage_key AS storage_key, c.sha256 AS sha256 FROM artifacts a JOIN content_records c ON c.id = a.content_record_id WHERE c.materialized = 1 AND c.storage_key IS NOT NULL AND c.storage_key >= ? ORDER BY c.storage_key",
              );
        const fetched = (fromKey === null ? statement.all() : statement.all(fromKey)) as unknown as Array<{
          storage_key: string;
          sha256: string;
        }>;
        const rows = fetched;
        const records: ArtifactSweepBatch["records"] = [];
        let planned = 0;
        for (const row of rows) {
          const size = artifactSize(vault, row.storage_key);
          if (size === null) {
            // An unreadable file is itself a mismatch the hash step reports.
            records.push({ storageKey: row.storage_key, sha256: row.sha256, bytes: 0 });
            continue;
          }
          if (planned > 0 && planned + size > byteBudget) {
            // Keep the batch within the tick budget; resume here next tick.
            return { records, nextCursor: row.storage_key, plannedBytes: planned, vaultPath: vault };
          }
          records.push({ storageKey: row.storage_key, sha256: row.sha256, bytes: size });
          planned += size;
        }
        return { records, nextCursor: null, plannedBytes: planned, vaultPath: vault };
      } finally {
        if (borrowedDb === undefined) db.close();
      }
    },
    hashArtifact: async (storageKey, hashOptions) => {
      if (hashOptions?.signal?.aborted) return null;
      const vault = hashOptions?.vaultPath ?? vaultPathOf(store);
      if (vault === null) return null;
      if (!isManagedStorageKey(storageKey) && !isManagedContentStorageKey(storageKey)) return null;
      try {
        const { sha256 } = await digestManagedFileAsync(vault, storageKey, { signal: hashOptions?.signal });
        return sha256;
      } catch {
        return null;
      }
    },
    vaultPath: () => vaultPathOf(store),
  };
}

function vaultPathOf(store: ReturnType<typeof createConfigStore>): string | null {
  const current = store.read();
  return current.ok && current.value !== null ? current.value.config.vault.path : null;
}

function artifactSize(vault: string, storageKey: string): number | null {
  // A storage key is vault-relative and already carries its artifacts/ segment.
  try {
    return statSync(join(vault, storageKey)).size;
  } catch {
    return null;
  }
}

/** The durable write every run-record change uses: temp file, fsync, rename, fsync dir. */
export function atomicWrite(path: string, contents: string): void {
  writeFileAtomic(path, contents, {
    tempName: "pid",
    exclusiveTemp: false,
    fileFsync: true,
    dirFsync: "best-effort",
  });
}

/** Apps classify only the migrator's typed admission exceptions through composition. */
export function schemaAdmissionOf(error: unknown): AppError | null {
  return asSchemaAdmission(error);
}

/** Apps classify the composition carrier through the same admitted seam (SHR-015). */
export function appCommandErrorOf(error: unknown): AppError | null {
  return asAppCommandError(error)?.error ?? null;
}

/** Inspect a coherent private copy without opening the selected DB or its sidecars. */
export function daemonStartAdmissionRefusal(env: NodeJS.ProcessEnv = process.env): AppError | null {
  const home = createNodeHomePaths(env);
  return withInstallationInspection(home.home, { userHome: env.HOME ?? homedir() }, (observation) => {
    const database = observation.facts.database.kind;
    if (database === "newer" || database === "maximum-version-only" || database === "memo-table-only")
      return appError(
        "STORAGE_SCHEMA_UNSUPPORTED",
        "The database history is newer than or unsupported by this executable.",
      );
    if (database === "invalid-structure" || database === "corrupt" || database === "unsupported-format")
      return appError("STORAGE_INTEGRITY_ERROR", "The database history or storage structure is invalid.");
    // Unavailable inspection is not evidence of schema refusal. The child
    // still performs real admission; ordinary startup diagnostics remain.
    return null;
  });
}

export interface SocketStatLike {
  isDirectory(): boolean;
  isSocket(): boolean;
  uid: number;
  mode: number;
}

function formatOctalMode(mode: number): string {
  return (mode & 0o777).toString(8).padStart(4, "0");
}

function configInvalidWithRecovery(
  message: string,
  details: Record<string, unknown>,
  suggestedCommand: string,
): AppError {
  return { ...appError("CONFIG_INVALID", message, details), recovery: { suggestedCommand } };
}

/**
 * Verifies the resolved Unix domain socket path stays within macOS's 103-byte
 * `sun_path` ceiling (GEN-005, SEC-001, SVC-002).
 */
export function validateSocketPathLength(socketPath: string): Result<void, AppError> {
  const bytes = Buffer.byteLength(socketPath, "utf8");
  if (bytes > MAX_UDS_SOCKET_PATH_BYTES) {
    return err(
      configInvalidWithRecovery(
        `the Unix domain socket path ${socketPath} is ${bytes} UTF-8 bytes, exceeding the ${MAX_UDS_SOCKET_PATH_BYTES}-byte limit`,
        { socketPath, bytes, maxBytes: MAX_UDS_SOCKET_PATH_BYTES },
        "Set SORAGE_HOME to a shorter directory path (at most 87 UTF-8 bytes so <SORAGE_HOME>/run/daemon.sock fits within 103 bytes)",
      ),
    );
  }
  return ok(undefined);
}

/**
 * Validates that `<SORAGE_HOME>/run` is a real directory owned by the current user
 * with no group or other permissions (`(mode & 0o077) === 0`) before acquiring
 * `run/daemon.lock` (GEN-005, SEC-001, SVC-002).
 */
export function validateRunDirectory(
  runDir: string,
  options: { uid?: number | undefined; lstat?: (path: string) => SocketStatLike } = {},
): Result<void, AppError> {
  const expectedUid = options.uid ?? process.getuid?.();
  const statFn = options.lstat ?? ((path: string) => lstatSync(path));
  let st: SocketStatLike;
  try {
    st = statFn(runDir);
  } catch (error) {
    return err(
      configInvalidWithRecovery(
        `could not inspect run directory ${runDir}: ${String(error)}`,
        { runDir },
        `chmod 0700 ${runDir}`,
      ),
    );
  }
  if (!st.isDirectory()) {
    return err(
      configInvalidWithRecovery(
        `the run path ${runDir} is not a directory; an owner-only 0700 directory is required`,
        { runDir },
        `Remove the non-directory entry at ${runDir}, create it as a directory, and run chmod 0700 ${runDir}`,
      ),
    );
  }
  if (expectedUid !== undefined && st.uid !== expectedUid) {
    return err(
      configInvalidWithRecovery(
        `the run directory ${runDir} is owned by uid ${st.uid}, expected ${expectedUid}`,
        { runDir, uid: st.uid, expectedUid },
        `Restore ownership of ${runDir} to the current user and run chmod 0700 ${runDir}`,
      ),
    );
  }
  if ((st.mode & 0o077) !== 0) {
    const mode = formatOctalMode(st.mode);
    return err(
      configInvalidWithRecovery(
        `the run directory ${runDir} has unsafe permissions ${mode}; owner-only 0700 is required`,
        { runDir, mode },
        `chmod 0700 ${runDir}`,
      ),
    );
  }
  return ok(undefined);
}

/**
 * Inspects any pre-existing `<SORAGE_HOME>/run/daemon.sock` entry: refuses
 * non-socket, foreign-owned, or group/other-accessible entries with
 * `CONFIG_INVALID`, and classifies only a verified owner-only stale socket as
 * safe to unlink once `daemon.lock` is held (SEC-001, SVC-002).
 */
export function inspectPreExistingSocket(
  socketPath: string,
  options: { uid?: number | undefined; lstat?: (path: string) => SocketStatLike } = {},
): Result<"absent" | "stale-owned-socket", AppError> {
  const expectedUid = options.uid ?? process.getuid?.();
  const statFn = options.lstat ?? ((path: string) => lstatSync(path));
  let st: SocketStatLike;
  try {
    st = statFn(socketPath);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return ok("absent");
    return err(
      configInvalidWithRecovery(
        `could not inspect pre-existing socket path ${socketPath}: ${String(error)}`,
        { socketPath },
        `Inspect and remove the unsafe entry at ${socketPath}, then restart the daemon`,
      ),
    );
  }
  if (!st.isSocket()) {
    return err(
      configInvalidWithRecovery(
        `pre-existing path ${socketPath} is not a Unix domain socket`,
        { socketPath },
        `Remove the non-socket entry at ${socketPath} and restart the daemon`,
      ),
    );
  }
  if (expectedUid !== undefined && st.uid !== expectedUid) {
    return err(
      configInvalidWithRecovery(
        `pre-existing socket ${socketPath} is owned by uid ${st.uid}, expected ${expectedUid}`,
        { socketPath, uid: st.uid, expectedUid },
        `Inspect and remove the foreign-owned entry at ${socketPath}, then restart the daemon`,
      ),
    );
  }
  if ((st.mode & 0o077) !== 0) {
    const mode = formatOctalMode(st.mode);
    return err(
      configInvalidWithRecovery(
        `pre-existing socket ${socketPath} has unsafe permissions ${mode}; owner-only 0600 is required`,
        { socketPath, mode },
        `Remove the unsafe socket at ${socketPath} and restart the daemon`,
      ),
    );
  }
  return ok("stale-owned-socket");
}

/**
 * Read-only UDS startup preflight for `sorage daemon start` before spawning a
 * detached `daemon serve` child (GEN-005, SEC-001, SVC-002): validates the
 * 103-byte socket path ceiling, an existing `run/` directory's owner-only 0700
 * confinement, and any pre-existing `daemon.sock` entry without creating or
 * modifying anything on disk.
 */
export function daemonStartUdsPreflightRefusal(env: NodeJS.ProcessEnv = process.env): AppError | null {
  const home = createNodeHomePaths(env);
  const lengthCheck = validateSocketPathLength(home.daemonSocket);
  if (!lengthCheck.ok) return lengthCheck.error;
  let runExists = true;
  try {
    lstatSync(home.runDir);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") runExists = false;
  }
  if (runExists) {
    const dirCheck = validateRunDirectory(home.runDir);
    if (!dirCheck.ok) return dirCheck.error;
    const sockCheck = inspectPreExistingSocket(home.daemonSocket);
    if (!sockCheck.ok) return sockCheck.error;
  }
  return null;
}
