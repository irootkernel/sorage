import { randomUUID } from "node:crypto";
import { closeSync, linkSync, openSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { hostname } from "node:os";
import { dirname, join } from "node:path";
import { type AppError, appError } from "@sorage/core";
import { ensureRunDir } from "./home";

/** The normative lockfile set under `<home>/run` (domain-and-architecture section 19). */
export type LockName = "config" | "daemon" | "backup" | "vault-move" | "migration" | "inbox-marker";

/** The record every lockfile carries. */
export interface LockRecord {
  pid: number;
  startedAt: string;
  hostname: string;
}

/** UTC clock port, structural twin of the core Clock so adapters stay self-contained. */
export interface LockClock {
  now(): Date;
}

export class SystemLockClock implements LockClock {
  now(): Date {
    return new Date();
  }
}

/** The probes a staleness decision needs; every one is injectable for tests. */
export interface LockProbePorts {
  clock: LockClock;
  hostname: () => string;
  isPidAlive: (pid: number) => boolean;
}

/** `config.lock` is additionally stale after this window; the other locks may run long. */
export const CONFIG_LOCK_MAX_AGE_MS = 30_000;

export type StaleReason = "dead-pid" | "expired" | "malformed";

export interface StalenessVerdict {
  stale: boolean;
  reason?: StaleReason;
}

/**
 * The documented staleness rules: every lock is stale when its recorded pid is not
 * alive, `config.lock` additionally when it is older than 30 seconds, and a record
 * that cannot be parsed cannot prove a live owner, so it is stale as well.
 */
export function evaluateStaleness(
  lock: LockName,
  record: LockRecord | undefined,
  now: Date,
  isPidAlive: (pid: number) => boolean,
): StalenessVerdict {
  if (record === undefined || !Number.isInteger(record.pid) || record.pid <= 0) {
    return { stale: true, reason: "malformed" };
  }
  const startedAtMs = Date.parse(record.startedAt);
  if (Number.isNaN(startedAtMs)) return { stale: true, reason: "malformed" };
  if (!isPidAlive(record.pid)) return { stale: true, reason: "dead-pid" };
  if (lock === "config" && now.getTime() - startedAtMs > CONFIG_LOCK_MAX_AGE_MS) {
    return { stale: true, reason: "expired" };
  }
  return { stale: false };
}

/** Parses one lockfile body; anything that is not a complete record is rejected. */
export function parseLockRecord(text: string): LockRecord | undefined {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (typeof value !== "object" || value === null) return undefined;
  const candidate = value as Partial<LockRecord>;
  if (
    typeof candidate.pid !== "number" ||
    typeof candidate.startedAt !== "string" ||
    typeof candidate.hostname !== "string"
  ) {
    return undefined;
  }
  return { pid: candidate.pid, startedAt: candidate.startedAt, hostname: candidate.hostname };
}

export interface LockConflict {
  kind: "live-lock";
  lock: LockName;
  path: string;
  record: LockRecord | undefined;
}

export type LockAcquisition =
  | { ok: true; record: LockRecord; release: () => void }
  | { ok: false; error: LockConflict };

export interface AcquireLockOptions {
  path: string;
  lock: LockName;
  ports: LockProbePorts;
  /** Defaults to the acquiring process's own pid. */
  pid?: number | undefined;
}

/** The production probe set: the wall clock, the machine hostname, and signal-zero liveness. */
export function createNodeLockProbePorts(clock: LockClock = new SystemLockClock()): LockProbePorts {
  return {
    clock,
    hostname: () => hostname(),
    isPidAlive,
  };
}

/**
 * Signal-zero liveness: success or EPERM both mean the pid exists; ESRCH means dead.
 */
export function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/**
 * Acquires one exclusive lockfile by atomically publishing its complete record.
 * A stale lock is broken and taken
 * over, but only while its body is still the exact bytes that were judged stale,
 * so a lock another process freshly acquired in between is a conflict rather
 * than something this process may destroy; a live lock produces a conflict
 * rather than a wait loop.
 */
export function acquireLock(options: AcquireLockOptions): LockAcquisition {
  const { path, lock, ports } = options;
  ensureRunDir(dirname(path));
  const record: LockRecord = {
    pid: options.pid ?? process.pid,
    startedAt: ports.clock.now().toISOString(),
    hostname: ports.hostname(),
  };
  const first = writeExclusive(path, record);
  if (first) return { ok: true, record, release: () => releaseLockIfRecord(path, record) };

  const judgedRaw = readBody(path);
  const existing = parseLockRecord(judgedRaw);
  const verdict = evaluateStaleness(lock, existing, ports.clock.now(), ports.isPidAlive);
  if (!verdict.stale) {
    return { ok: false, error: { kind: "live-lock", lock, path, record: existing } };
  }
  breakStaleLockIfUnchanged(path, judgedRaw);
  if (writeExclusive(path, record)) return { ok: true, record, release: () => releaseLockIfRecord(path, record) };
  return { ok: false, error: { kind: "live-lock", lock, path, record: parseLockRecord(readBody(path)) } };
}

/** Reads the record a lockfile carries without acquiring anything. */
export function readLock(path: string): LockRecord | undefined {
  return parseLockRecord(readBody(path));
}

/**
 * True while a live vault-move.lock is held in this run directory (RUN-014): a
 * stale lock whose pid is dead does not pause anyone, because the next process
 * may break it.
 */
export function vaultMoveLockHeld(runDir: string): boolean {
  const path = join(runDir, "vault-move.lock");
  const record = readLock(path);
  if (record === undefined) return false;
  const verdict = evaluateStaleness("vault-move", record, new Date(), isPidAlive);
  return !verdict.stale;
}

/**
 * The `SERVICE_PAUSED` refusal a live vault-move.lock produces, in one place
 * the intent drain and the covered Memo reads share so the two cannot drift
 * apart. The message is the drain's existing wording, kept verbatim because
 * RDR-005 preserves the covered reads' existing output.
 */
export function vaultMovePauseRefusal(lockPath: string | undefined): AppError {
  return appError(
    "SERVICE_PAUSED",
    "A Vault move or restore is in progress; the intent drain paused instead of racing it.",
    { lockPath },
  );
}

/** Releases a lockfile; releasing an absent lock is not an error. */
export function releaseLock(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // Already gone; release is idempotent.
  }
}

/**
 * Releases a lockfile only while it still carries this holder's own record
 * (section 7 live-lock guarantee): a release whose lock was broken and taken
 * over by another process must never delete that process's live lock, which
 * would unpause every mutation the lock fences.
 */
export function releaseLockIfRecord(path: string, record: LockRecord): void {
  const current = parseLockRecord(readBody(path));
  if (current === undefined || !recordsEqual(current, record)) return;
  try {
    unlinkSync(path);
  } catch {
    // Already gone; release is idempotent.
  }
}

/**
 * Removes a verified-stale lock only when its body is still the exact bytes
 * that were judged stale. Two processes may judge the same stale record
 * concurrently; whichever loses the race finds a changed body — the winner's
 * fresh live record — and must leave it in place instead of unlinking it.
 */
export function breakStaleLockIfUnchanged(path: string, judgedRaw: string): boolean {
  if (readBody(path) !== judgedRaw) return false;
  try {
    unlinkSync(path);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  return true;
}

function recordsEqual(a: LockRecord, b: LockRecord): boolean {
  return a.pid === b.pid && a.startedAt === b.startedAt && a.hostname === b.hostname;
}

function writeExclusive(path: string, record: LockRecord): boolean {
  const temporary = `${path}.${process.pid}.${randomUUID()}.tmp`;
  let handle: number | undefined;
  try {
    // Publish a fully written record with one atomic hard link. An O_EXCL lock
    // file opened before its body is written can be mistaken for a stale lock.
    handle = openSync(temporary, "wx", 0o600);
    try {
      writeFileSync(handle, `${JSON.stringify(record)}\n`);
    } finally {
      closeSync(handle);
    }
    try {
      linkSync(temporary, path);
      return true;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      return false;
    }
  } finally {
    if (handle !== undefined) {
      try {
        unlinkSync(temporary);
      } catch {
        // The published lock remains authoritative if temporary cleanup fails.
      }
    }
  }
}

function readBody(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}
