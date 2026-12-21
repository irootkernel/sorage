import { chmodSync, lstatSync, unlinkSync } from "node:fs";
import type { Server } from "node:http";
import { join } from "node:path";
import {
  type AppError,
  appError,
  backupTickDecision,
  ERROR_CODES,
  err,
  ok,
  type Result,
  runBackupOnceAsync,
  setConfigurationValue,
  showConfiguration,
  SORAGE_VERSION,
} from "@sorage/core";
import { createNodeBackupCommandPorts } from "@sorage/adapters/src/backup-command-ports";
import {
  createNodeDaemonPorts,
  type DaemonRunRecord,
  inspectPreExistingSocket,
  openNodeDaemonDatabase,
  schemaAdmissionOf,
  type SocketStatLike,
  validateRunDirectory,
  validateSocketPathLength,
} from "@sorage/adapters/src/daemon-command-ports";
import type { Configuration } from "@sorage/core";
import { createNodeConfigCommandPorts } from "@sorage/adapters/src/config-command-ports";
import { ensureRunDir } from "@sorage/adapters/src/home";
import { createLogger } from "@sorage/adapters/src/logging";
import {
  createNodeApiTokenStore,
  createNodeTokenEntropy,
  createNodeWebSecretStore,
} from "@sorage/adapters/src/token-store";
import { createSessionService, type SessionService } from "./auth";
import { createDomainRoutes } from "./domain-routes";
import { createDaemonServer, type DaemonConfigService, type DaemonServerOptions } from "./server";
import { createHash } from "node:crypto";

export { inspectPreExistingSocket, type SocketStatLike, validateRunDirectory, validateSocketPathLength };

/**
 * The in-process daemon runtime behind `daemon serve`, `sorage daemon start`, and
 * `sorage web`'s spawned child (RUN-005, RUN-013, SEC-015): the lifetime
 * `daemon.lock`, the atomically written `run/daemon.json` record at bind, the
 * graceful drain that refuses new mutations before closing, and the periodic
 * Artifact checksum sweep bounded to 64 MiB per garbage-collection tick.
 */

/** The garbage-collection tick the sweep rides on; deliberately without a configuration key. */
export const SWEEP_TICK_MS = 60_000;

/** The byte budget one sweep tick may read (domain-and-architecture section 14.2). */
export const SWEEP_BYTE_BUDGET = 64 * 1024 * 1024;

export interface SweepTickResult {
  checked: number;
  mismatches: string[];
  bytes: number;
  failure?: { code: string; message: string };
}

export interface BackupTickResult {
  action: string;
  triggeredBy?: string;
  nextDueAt: string | null;
  run?: unknown;
}

export interface ServeDaemonOptions {
  /** Wired automatically from the process when absent; tests inject a prepared server. */
  serverFactory?: (options: DaemonServerOptions) => Server;
  /** The tick driver; production uses a timer, tests drive ticks by hand. */
  scheduleSweep?: (run: () => Promise<SweepTickResult>) => () => void;
  /** The backup tick driver; production uses a 60-second timer, tests drive it by hand. */
  scheduleBackup?: (run: () => Promise<BackupTickResult>) => () => void;
  /** The clock the backup tick decides against; tests drive it across DST days and sleep gaps. */
  now?: () => Date;
  /** The drain signal to arm; production arms SIGTERM and SIGINT. */
  armSignals?: (drain: () => void) => void;
  /** How the process ends after a controlled restart; tests keep the runner alive. */
  restartExit?: (code: number) => void;
}

export interface RunningDaemon {
  host: string;
  port: number;
  socketPath: string;
  record: DaemonRunRecord & { socketPath: string };
  /** Performs one bounded sweep tick immediately. */
  runSweepTick(): Promise<SweepTickResult>;
  /** Performs one backup scheduler tick immediately and reports what it decided. */
  runBackupTick(): Promise<BackupTickResult>;
  /** Drains: refuses mutations, waits for in-flight requests and background ticks, then closes storage. */
  drain(): Promise<void>;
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

function verifyBoundSocket(socketPath: string, expectedUid: number | undefined): Result<void, AppError> {
  try {
    chmodSync(socketPath, 0o600);
    const st = lstatSync(socketPath);
    if (!st.isSocket()) {
      return err(appError("CONFIG_INVALID", `bound path ${socketPath} is not a Unix domain socket`, { socketPath }));
    }
    if (expectedUid !== undefined && st.uid !== expectedUid) {
      return err(
        appError("CONFIG_INVALID", `bound socket ${socketPath} is owned by uid ${st.uid}, expected ${expectedUid}`, {
          socketPath,
          uid: st.uid,
          expectedUid,
        }),
      );
    }
    if ((st.mode & 0o077) !== 0) {
      const mode = formatOctalMode(st.mode);
      return err(
        appError("CONFIG_INVALID", `bound socket ${socketPath} has unsafe permissions ${mode}`, { socketPath, mode }),
      );
    }
    return ok(undefined);
  } catch (error) {
    return err(
      appError("CONFIG_INVALID", `could not secure Unix domain socket ${socketPath}: ${String(error)}`, {
        socketPath,
      }),
    );
  }
}

function unlinkOwnedSocketIfSafe(socketPath: string, expectedUid: number | undefined): void {
  const checked = inspectPreExistingSocket(socketPath, { uid: expectedUid });
  if (!checked.ok || checked.value !== "stale-owned-socket") return;
  try {
    unlinkSync(socketPath);
  } catch {
    // Already removed by server close or concurrent teardown.
  }
}

const CLOSE_IDLE_FALLBACK_MS = 200;

function closeHttpServer(server: Server, options: { forceImmediate?: boolean } = {}): Promise<void> {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    let finished = false;
    let fallbackTimer: ReturnType<typeof setTimeout> | undefined;
    const finish = () => {
      if (finished) return;
      finished = true;
      if (fallbackTimer !== undefined) clearTimeout(fallbackTimer);
      resolve();
    };
    server.close(finish);
    if (options.forceImmediate === true) {
      server.closeAllConnections?.();
    } else {
      server.closeIdleConnections?.();
      // Half-open or idle-stuck sockets that do not count as active HTTP
      // requests must never deadlock graceful drain or lock/socket cleanup.
      fallbackTimer = setTimeout(() => {
        server.closeAllConnections?.();
      }, CLOSE_IDLE_FALLBACK_MS);
      fallbackTimer.unref?.();
    }
  });
}

const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set(ERROR_CODES);

function isAppErrorLike(value: unknown): value is AppError {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { code?: unknown; message?: unknown };
  return (
    typeof candidate.code === "string" && KNOWN_ERROR_CODES.has(candidate.code) && typeof candidate.message === "string"
  );
}

function toAppError(error: unknown, fallbackMessage: string): AppError {
  if (isAppErrorLike(error)) return error;
  const causeMessage = error instanceof Error ? error.message : String(error);
  return appError("INTERNAL_ERROR", `${fallbackMessage}: ${causeMessage}`);
}

export function serveDaemon(options: ServeDaemonOptions = {}): Promise<RunningDaemon> {
  // CTX-008 / Gul §7.4: the long-lived daemon never reads or propagates AQUARIUM_CONTEXT.
  delete process.env.AQUARIUM_CONTEXT;
  const config = showConfiguration(createNodeConfigCommandPorts());
  if (!config.ok) return Promise.reject(config.error);
  const { host, port } = config.value.server;
  const ports = createNodeDaemonPorts();
  const runDir = ports.home.runDir;
  const socketPath = ports.home.daemonSocket;
  const myUid = process.getuid?.();

  // Pre-lock UDS confinement checks (GEN-005, SEC-001, SVC-002): enforce the
  // 103-byte platform path ceiling, create `run/` with 0700 if absent, and fail
  // closed on any non-directory, foreign-owned, or group/other-accessible `run/`
  // BEFORE writing `run/daemon.lock`.
  const lengthCheck = validateSocketPathLength(socketPath);
  if (!lengthCheck.ok) return Promise.reject(lengthCheck.error);
  try {
    ensureRunDir(runDir);
  } catch (error) {
    return Promise.reject(
      configInvalidWithRecovery(
        `could not create owner-only run directory ${runDir}: ${String(error)}`,
        { runDir },
        `chmod 0700 ${runDir}`,
      ),
    );
  }
  const runDirCheck = validateRunDirectory(runDir, { uid: myUid });
  if (!runDirCheck.ok) return Promise.reject(runDirCheck.error);

  const lock = ports.acquireDaemonLock();
  if (!lock.ok) {
    return Promise.reject(
      appError("SERVICE_PAUSED", "another daemon holds daemon.lock; stop it before starting a new one"),
    );
  }

  // The database open is the first operational step that can throw after the
  // lock is held — a refused schema admission surfaces here — so it runs
  // before the token, session service, listeners, daemon record, or any timer
  // exists, and its failure releases only this process's own lock and closes
  // its own failed connection. Nothing of a foreign daemon is touched.
  const stateDir = ports.home.stateDir;
  let database: ReturnType<typeof openNodeDaemonDatabase>;
  try {
    database = openNodeDaemonDatabase(stateDir);
  } catch (error) {
    lock.release?.();
    const admission = schemaAdmissionOf(error);
    return Promise.reject(
      admission ?? appError("INTERNAL_ERROR", `the daemon database could not be opened: ${String(error)}`),
    );
  }
  let databaseClosed = false;
  const closeDatabase = () => {
    if (databaseClosed) return;
    databaseClosed = true;
    try {
      database.close();
    } catch {
      // A failed connection is closed on refusal below; nothing to double-close.
    }
  };

  // After holding daemon.lock and opening storage, inspect any pre-existing
  // daemon.sock: refuse unsafe/foreign/non-socket entries without unlinking, and
  // unlink only a verified owner-only stale socket before binding UDS.
  const preSocket = inspectPreExistingSocket(socketPath, { uid: myUid });
  if (!preSocket.ok) {
    closeDatabase();
    lock.release?.();
    return Promise.reject(preSocket.error);
  }
  if (preSocket.value === "stale-owned-socket") {
    try {
      unlinkSync(socketPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        closeDatabase();
        lock.release?.();
        return Promise.reject(
          appError("CONFIG_INVALID", `could not remove stale Unix domain socket ${socketPath}: ${String(error)}`, {
            socketPath,
          }),
        );
      }
    }
  }

  let auth: SessionService | undefined;
  const logger = createInstanceLogger(ports.home, config.value.logging, () => auth?.activeSecrets?.() ?? []);

  let token: ReturnType<typeof createNodeApiTokenStore>;
  let tcpServer: Server;
  let udsServer: Server;
  let draining = false;
  let inFlight = 0;
  // Late-bound so the restart hook and the listen callback share one drain.
  let drain: () => Promise<void> = async () => {};
  try {
    token = createNodeApiTokenStore({ stateDir });
    token.ensure();
    auth = createSessionService({
      token,
      webSecret: createNodeWebSecretStore({ stateDir, clock: { now: () => new Date() } }),
      entropy: createNodeTokenEntropy(),
    });

    const serverFactory = options.serverFactory ?? createDaemonServer;
    const configService = createDaemonConfigService({
      host,
      port,
      startedAt: new Date().toISOString(),
    });
    const domainRoutes = createDomainRoutes({ database });
    const inFlightKeys = new Set<string>();
    const sharedServerOptions: Omit<DaemonServerOptions, "transport"> = {
      host,
      port,
      inFlightKeys,
      endpoints: { installationId: config.value.installationId, version: SORAGE_VERSION },
      auth,
      tokenRotate: () => token.rotate(),
      config: configService,
      domainRoutes,
      requestLogger: (record) => {
        logger.info("daemon.http_request", { ...record });
      },
      onRestartRequest: () => {
        // The controlled restart of RUN-008: answer, then run the same graceful
        // drain SEC-015 mandates for a stop - refuse mutations, let in-flight
        // requests finish - before the listeners, the socket, the record, and the lock go.
        setTimeout(() => {
          void drain().then(() => (options.restartExit ?? ((code: number) => process.exit(code)))(0));
        }, 50);
      },
      isDraining: () => draining,
      onRequestStart: () => {
        inFlight += 1;
      },
      onRequestEnd: () => {
        inFlight -= 1;
      },
    };
    tcpServer = serverFactory({ ...sharedServerOptions, transport: "loopback" });
    udsServer = serverFactory({ ...sharedServerOptions, transport: "uds" });
  } catch (error) {
    closeDatabase();
    lock.release?.();
    return Promise.reject(toAppError(error, "the daemon server could not be created"));
  }

  let sweepCursor: string | null = null;
  let sweepRunning = false;
  let sweepInFlight: Promise<SweepTickResult> | null = null;
  let sweepAbort: {
    readonly signal: {
      readonly aborted: boolean;
      addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
      removeEventListener(type: "abort", listener: () => void): void;
    };
    abort(): void;
  } | null = null;

  const createAbortController = () => {
    const Ctor = AbortController as unknown as new () => {
      readonly signal: {
        readonly aborted: boolean;
        addEventListener(type: "abort", listener: () => void, options?: { once?: boolean }): void;
        removeEventListener(type: "abort", listener: () => void): void;
      };
      abort(): void;
    };
    return new Ctor();
  };

  const runSweepTick = (): Promise<SweepTickResult> => {
    if (draining || sweepRunning) {
      return Promise.resolve({ checked: 0, mismatches: [], bytes: 0 });
    }
    sweepRunning = true;
    const controller = createAbortController();
    sweepAbort = controller;
    const task = (async (): Promise<SweepTickResult> => {
      try {
        if (draining || controller.signal.aborted) {
          return { checked: 0, mismatches: [], bytes: 0 };
        }
        const batch = ports.nextArtifactBatch(sweepCursor, SWEEP_BYTE_BUDGET, { database });
        if (batch.failure !== undefined) {
          // An unverifiable Artifact-record relationship is reported honestly: the
          // tick hashes nothing, keeps its cursor so a repaired installation
          // resumes at the same position, and stays alive — the timer keeps
          // running and never surfaces this as an uncaught exception.
          logger.warn("daemon.artifact_sweep_unverified", {
            code: batch.failure.code,
            message: batch.failure.message,
          });
          return { checked: 0, mismatches: [], bytes: 0, failure: batch.failure };
        }
        const mismatches: string[] = [];
        let bytes = 0;
        let checked = 0;
        for (const record of batch.records) {
          if (draining || controller.signal.aborted) {
            // Aborting mid-sweep during drain must not record false mismatches,
            // log corruption, or skip unchecked records on the cursor.
            return { checked, mismatches, bytes };
          }
          const digest = await ports.hashArtifact(record.storageKey, {
            vaultPath: batch.vaultPath,
            signal: controller.signal,
          });
          if (draining || controller.signal.aborted) {
            return { checked, mismatches, bytes };
          }
          checked += 1;
          bytes += record.bytes;
          if (digest !== record.sha256) mismatches.push(record.storageKey);
        }
        sweepCursor = batch.nextCursor;
        if (mismatches.length > 0) {
          logger.warn("daemon.artifact_corrupted", {
            code: "ARTIFACT_CORRUPTED",
            count: mismatches.length,
            storageKeys: mismatches,
          });
        }
        return { checked, mismatches, bytes };
      } finally {
        if (sweepAbort === controller) sweepAbort = null;
        sweepRunning = false;
        sweepInFlight = null;
      }
    })();
    if (sweepRunning) sweepInFlight = task;
    return task;
  };

  let stopSweep = () => {};
  let stopBackup = () => {};

  // The backup scheduler of section 29 (RUN-002): only the daemon schedules.
  // Every tick re-reads the configuration so a reloaded gitBackup.* key takes
  // effect on the next tick, and every run it triggers goes through the same
  // engine and backup.lock a manual run uses — asynchronously so slow Git
  // operations never stall the HTTP event loop.
  let backupTickRunning = false;
  let backupTickInFlight: Promise<BackupTickResult> | null = null;

  const runBackupTick = (): Promise<BackupTickResult> => {
    if (draining || backupTickRunning) {
      return Promise.resolve({ action: "none", nextDueAt: null });
    }
    backupTickRunning = true;
    const task = (async (): Promise<BackupTickResult> => {
      try {
        if (draining) return { action: "none", nextDueAt: null };
        const current = showConfiguration(createNodeConfigCommandPorts());
        if (!current.ok) return { action: "none", nextDueAt: null };
        const spec = {
          enabled: current.value.gitBackup.enabled,
          at: current.value.gitBackup.schedule.at,
          timezone: current.value.gitBackup.schedule.timezone,
          catchUpAfterMissedRun: current.value.gitBackup.schedule.catchUpAfterMissedRun,
        };
        const backupPorts = createNodeBackupCommandPorts();
        const statusPorts = backupPorts.statusPorts();
        const lastRunAt = statusPorts.ok ? statusPorts.value.lastRunAt() : { ok: false as const };
        const decision = backupTickDecision(
          spec,
          (options.now ?? (() => new Date()))(),
          lastRunAt.ok ? lastRunAt.value : null,
        );
        if (decision.action !== "run") {
          return { action: "none", nextDueAt: decision.nextDueAt };
        }
        const runPorts = backupPorts.asyncRunPorts(decision.triggeredBy);
        if (!runPorts.ok) {
          logger.warn("daemon.backup_run_refused", { code: runPorts.error.code });
          return { action: "refused", triggeredBy: decision.triggeredBy, nextDueAt: decision.nextDueAt };
        }
        const run = await runBackupOnceAsync(runPorts.value);
        if (!run.ok) {
          // BACKUP_IN_PROGRESS from a concurrent holder is an expected refusal;
          // the next tick re-evaluates coverage once that run finishes.
          logger.warn("daemon.backup_run_failed", { code: run.error.code, triggeredBy: decision.triggeredBy });
          return { action: "failed", triggeredBy: decision.triggeredBy, nextDueAt: decision.nextDueAt };
        }
        return {
          action: "ran",
          triggeredBy: decision.triggeredBy,
          nextDueAt: decision.nextDueAt,
          run: run.value,
        };
      } finally {
        backupTickRunning = false;
        backupTickInFlight = null;
      }
    })();
    if (backupTickRunning) backupTickInFlight = task;
    return task;
  };

  return new Promise((resolve, reject) => {
    let settled = false;
    let udsSocketCreated = false;
    let daemonRecordWritten = false;
    const rollback = async (error: unknown): Promise<void> => {
      if (settled) return;
      settled = true;
      stopSweep();
      stopBackup();
      await Promise.all([
        closeHttpServer(udsServer, { forceImmediate: true }),
        closeHttpServer(tcpServer, { forceImmediate: true }),
      ]);
      if (udsSocketCreated) unlinkOwnedSocketIfSafe(socketPath, myUid);
      if (daemonRecordWritten) ports.removeDaemonRecord();
      closeDatabase();
      lock.release?.();
      reject(toAppError(error, "the daemon failed during startup"));
    };

    tcpServer.once("error", (error: Error) => {
      void rollback(appError("PORT_IN_USE", `the configured port is already bound: ${error.message}`));
    });
    try {
      tcpServer.listen(port, host, () => {
        udsServer.once("error", (error: Error) => {
          void rollback(
            appError("CONFIG_INVALID", `the Unix domain socket ${socketPath} could not be bound: ${error.message}`, {
              socketPath,
            }),
          );
        });
        try {
          udsServer.listen(socketPath, () => {
            try {
              udsSocketCreated = true;
              const verified = verifyBoundSocket(socketPath, myUid);
              if (!verified.ok) {
                void rollback(verified.error);
                return;
              }
              // Arm background intervals only after both listeners are bound so a bind
              // failure never leaves timers running against a closed database.
              stopSweep =
                options.scheduleSweep === undefined ? scheduleTimer(runSweepTick) : options.scheduleSweep(runSweepTick);
              stopBackup =
                options.scheduleBackup === undefined
                  ? scheduleTimer(runBackupTick)
                  : options.scheduleBackup(runBackupTick);
              const record: DaemonRunRecord & { socketPath: string } = {
                pid: process.pid,
                host,
                port,
                socketPath,
                startedAt: new Date().toISOString(),
                version: SORAGE_VERSION,
                installationId: config.value.installationId,
              };
              // The record is the bind marker: written atomically only after both listeners succeeded.
              ports.writeDaemonRecord(record);
              daemonRecordWritten = true;

              let drainPromise: Promise<void> | null = null;
              drain = () => {
                if (drainPromise !== null) return drainPromise;
                drainPromise = (async () => {
                  // Refuse new mutations across both listeners first and abort any
                  // in-progress sweep; wait for in-flight HTTP requests across both
                  // listeners and active background ticks within the drain budget
                  // before closing both listeners, unlinking daemon.sock, removing
                  // daemon.json, closing storage, and releasing daemon.lock (SEC-015, SVC-002).
                  draining = true;
                  stopSweep();
                  stopBackup();
                  sweepAbort?.abort();
                  // Yield once so requests already queued in the event loop are admitted and
                  // answered with SERVICE_PAUSED rather than losing their connection.
                  await new Promise((wake) => setImmediate(wake));
                  const deadline = Date.now() + 10_000;
                  const background: Array<Promise<unknown>> = [];
                  if (sweepInFlight !== null) background.push(sweepInFlight);
                  if (backupTickInFlight !== null) background.push(backupTickInFlight);
                  if (background.length > 0) {
                    const remaining = Math.max(0, deadline - Date.now());
                    let drainTimer: ReturnType<typeof setTimeout> | undefined;
                    try {
                      await Promise.race([
                        Promise.allSettled(background),
                        new Promise<void>((wake) => {
                          drainTimer = setTimeout(wake, remaining);
                          drainTimer.unref?.();
                        }),
                      ]);
                    } finally {
                      if (drainTimer !== undefined) clearTimeout(drainTimer);
                    }
                  }
                  while (inFlight > 0 && Date.now() < deadline) {
                    await new Promise((wake) => setTimeout(wake, 20));
                  }
                  const forceImmediate = inFlight > 0;
                  await Promise.all([
                    closeHttpServer(tcpServer, { forceImmediate }),
                    closeHttpServer(udsServer, { forceImmediate }),
                  ]);
                  unlinkOwnedSocketIfSafe(socketPath, myUid);
                  closeDatabase();
                  ports.removeDaemonRecord();
                  lock.release?.();
                })();
                return drainPromise;
              };
              if (options.armSignals !== undefined) {
                options.armSignals(() => {
                  void drain().then(() => process.exit(0));
                });
              }
              settled = true;
              resolve({
                host,
                port,
                socketPath,
                record,
                runSweepTick,
                runBackupTick,
                drain: async () => {
                  await drain();
                  tcpServer.closeAllConnections?.();
                  udsServer.closeAllConnections?.();
                },
              });
            } catch (error) {
              void rollback(toAppError(error, "could not finish daemon startup"));
            }
          });
        } catch (error) {
          void rollback(toAppError(error, `the Unix domain socket ${socketPath} could not be bound`));
        }
      });
    } catch (error) {
      void rollback(toAppError(error, `the configured port ${port} could not be bound`));
    }
  });
}

/**
 * The daemon-side configuration service (CFG-016, CFG-019): while the daemon runs it
 * is the only writer of `config.yaml`, so reads return the canonical text and the
 * content-hash ETag, writes are fenced on that hash exactly like the CLI's revision
 * fence, and a reload reports which fields still require a restart (RUN-008).
 */
export function createDaemonConfigService(running: {
  host: string;
  port: number;
  startedAt: string;
}): DaemonConfigService {
  const ports = createNodeConfigCommandPorts();
  const restartRequiredOf = (config: Configuration): string[] => {
    const fields: string[] = [];
    if (config.server.host !== running.host) fields.push("server.host");
    if (config.server.port !== running.port) fields.push("server.port");
    return fields;
  };
  return {
    get: () => {
      const current = ports.store.read();
      if (!current.ok) return current;
      if (current.value === null) {
        return { ok: false, error: appError("NOT_INITIALIZED", "Sorage has not been initialized.") };
      }
      const yaml = ports.store.readText();
      if (yaml === null) {
        return { ok: false, error: appError("NOT_INITIALIZED", "Sorage has not been initialized.") };
      }
      return {
        ok: true,
        value: {
          config: current.value.config as unknown as Record<string, unknown>,
          yaml,
          etag: `sha256:${createHash("sha256").update(yaml).digest("hex")}`,
          configRevision: current.value.config.configRevision,
          configFile: ports.configFile,
        },
      };
    },
    set: (input) => {
      // The If-Match fence: a caller holding an older content hash conflicts exactly
      // like a stale revision does (CFG-019), before any write is attempted.
      const current = ports.store.read();
      if (!current.ok) return current;
      if (current.value === null) {
        return { ok: false, error: appError("NOT_INITIALIZED", "Sorage has not been initialized.") };
      }
      if (current.value.etag !== input.etag.replace(/^sha256:/, "")) {
        return {
          ok: false,
          error: appError("CONFIG_CONFLICT", "the configuration changed since it was read; reload it and retry", {
            expected: input.etag,
          }),
        };
      }
      const changed = setConfigurationValue(ports, {
        key: input.key,
        rawValue: input.rawValue,
        asUser: true,
        ...(input.expectedRevision !== undefined ? { expectedRevision: input.expectedRevision } : {}),
      });
      if (!changed.ok) return changed;
      const snapshot = ports.store.readText();
      if (snapshot === null) {
        return { ok: false, error: appError("INTERNAL_ERROR", "the configuration vanished after the write") };
      }
      return {
        ok: true,
        value: {
          key: changed.value.key,
          value: changed.value.value,
          configRevision: changed.value.configRevision,
          etag: `sha256:${createHash("sha256").update(snapshot).digest("hex")}`,
        },
      };
    },
    reload: () => {
      const current = ports.store.read();
      if (!current.ok) return current;
      if (current.value === null) {
        return { ok: false, error: appError("NOT_INITIALIZED", "Sorage has not been initialized.") };
      }
      return {
        ok: true,
        value: {
          applied: [
            "handoff.*",
            "artifact.*",
            "gitBackup.*",
            "ui.*",
            "logging.*",
            "server.autoStart",
            "server.openBrowserOnStart",
          ],
          restartRequired: restartRequiredOf(current.value.config),
        },
      };
    },
    status: () => {
      const current = ports.store.read();
      if (!current.ok) return current;
      if (current.value === null) {
        return { ok: false, error: appError("NOT_INITIALIZED", "Sorage has not been initialized.") };
      }
      return {
        ok: true,
        value: {
          startedAt: running.startedAt,
          host: running.host,
          port: running.port,
          restartRequired: restartRequiredOf(current.value.config),
        },
      };
    },
  };
}

function scheduleTimer(run: () => Promise<unknown>): () => void {
  const timer = setInterval(() => {
    void Promise.resolve()
      .then(() => run())
      .catch(() => {
        // Scheduled ticks log their own failures; never surface an unhandled rejection.
      });
  }, SWEEP_TICK_MS);
  return () => clearInterval(timer);
}

function createInstanceLogger(
  home: { logsDir: string; home: string },
  logging: Configuration["logging"],
  secrets: () => readonly string[],
): Pick<ReturnType<typeof createLogger>, "info" | "warn"> {
  try {
    return createLogger({
      file: join(home.logsDir, "sorage.log"),
      level: logging.level,
      rotation: logging.rotation,
      includeFullPaths: logging.includeFullPaths,
      homePath: home.home,
      secrets,
    });
  } catch {
    return silentLogger;
  }
}

const silentLogger = {
  info: (_event: string, _fields?: Record<string, unknown>) => {},
  warn: (_event: string, _fields?: Record<string, unknown>) => {},
};
