import { chmodSync, lstatSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join, resolve } from "node:path";
import type { LockName } from "./lockfile";

/** Maximum UTF-8 byte length for a macOS Unix domain socket path (`sun_path` 104B minus NUL). */
export const MAX_UDS_SOCKET_PATH_BYTES = 103;

/**
 * The home path service (INIT-001, INIT-002, INIT-015): resolves the Sorage home from
 * the `SORAGE_HOME` override with the `~/.sorage` fallback and exposes the canonical
 * locations that every process shares.
 */
export interface HomePaths {
  /** The resolved Sorage home directory. */
  home: string;
  /** The canonical configuration file, `<home>/config.yaml` (INIT-002). */
  configFile: string;
  /** `<home>/state`, holding the database, the API token, and backup snapshots. */
  stateDir: string;
  /** `<home>/logs`, holding the structured log and its rotated siblings. */
  logsDir: string;
  /** `<home>/run`, holding `daemon.json`, `daemon.sock`, and the lockfile set. */
  runDir: string;
  /** `<home>/run/daemon.sock`, the owner-only local Unix domain socket (GEN-005, SVC-002). */
  daemonSocket: string;
  /** The canonical lockfile path for one lock of the normative set. */
  lockFile(name: LockName): string;
}

/** The environment slice the home resolution reads. */
export interface HomeEnvironment {
  SORAGE_HOME?: string | undefined;
}

/**
 * Ensures `<home>/run` exists with owner-only `0700` permissions when creating it
 * (GEN-005, SEC-001, SVC-002). An explicit `chmodSync` after creation prevents a
 * process umask such as `022` from leaving `0755`, while an already-existing entry
 * is left untouched so daemon startup fails closed on unsafe permissions or types.
 */
export function ensureRunDir(runDir: string): void {
  try {
    lstatSync(runDir);
    return;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
  mkdirSync(runDir, { recursive: true, mode: 0o700 });
  chmodSync(runDir, 0o700);
}

/**
 * Resolves the Sorage home to a canonical absolute path: `SORAGE_HOME` when set to a
 * non-blank value, and `~/.sorage` otherwise (INIT-015, GEN-005, SVC-002). A blank
 * override falls back rather than pointing the installation at the working directory.
 */
export function resolveHome(env: HomeEnvironment, userHome: string): string {
  const override = env.SORAGE_HOME;
  if (override !== undefined && override.trim() !== "") return resolve(override);
  return resolve(join(userHome, ".sorage"));
}

/** Builds the canonical location set for one resolved home. */
export function createHomePaths(env: HomeEnvironment, userHome: string): HomePaths {
  const home = resolveHome(env, userHome);
  const runDir = join(home, "run");
  return {
    home,
    configFile: join(home, "config.yaml"),
    stateDir: join(home, "state"),
    logsDir: join(home, "logs"),
    runDir,
    daemonSocket: join(runDir, "daemon.sock"),
    lockFile: (name) => join(runDir, `${name}.lock`),
  };
}

/** The production factory: the process environment and the operating-system home. */
export function createNodeHomePaths(env: NodeJS.ProcessEnv = process.env): HomePaths {
  return createHomePaths({ SORAGE_HOME: env.SORAGE_HOME }, homedir());
}
