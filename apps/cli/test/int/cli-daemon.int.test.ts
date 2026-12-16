import { spawnSync } from "node:child_process";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/program";

const CLI_ENTRY = fileURLToPath(new URL("../../src/main.ts", import.meta.url));

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The TASK-044 lifecycle commands through the real CLI wiring where the runtime
 * boundary does not need a spawned daemon: the discovery failure and stale-record
 * cleanup. The spawn-and-conflict journey is AJ-11, exercised against the compiled
 * binary in the e2e suite.
 */
const homes: string[] = [];
afterEach(() => {
  while (homes.length > 0) {
    const home = homes.pop();
    if (home !== undefined) rmSync(home, { recursive: true, force: true });
  }
  delete process.env.SORAGE_HOME;
});

function tempHome(prefix: string): string {
  const home = mkdtempSync(join(tmpdir(), prefix));
  homes.push(home);
  process.env.SORAGE_HOME = home;
  return home;
}

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    ports: { out: (text: string) => out.push(text), err: (text: string) => err.push(text) },
    outText: () => out.join(""),
    errText: () => err.join(""),
  };
}

describe("sorage daemon lifecycle (RUN-006, RUN-013)", () => {
  it("reports DAEMON_UNAVAILABLE with per-invocation UUIDs in JSON and human stderr when no live record exists", () => {
    const home = tempHome("sorage-cli-daemon-none-");
    const sink = capture();
    expect(runCli(["init", "--vault", join(home, "vault"), "--non-interactive", "--json"], sink.ports)).toBe(0);
    const status1 = capture();
    const status2 = capture();
    expect(runCli(["daemon", "status", "--json"], status1.ports)).toBe(69);
    expect(runCli(["daemon", "status", "--json"], status2.ports)).toBe(69);
    expect(status1.outText()).toBe("");
    const env1 = JSON.parse(status1.errText());
    const env2 = JSON.parse(status2.errText());
    expect(env1).toMatchObject({
      ok: false,
      error: {
        code: "DAEMON_UNAVAILABLE",
        message: "no live daemon record was found",
        details: {},
        recovery: { suggestedCommand: "sorage daemon start" },
      },
    });
    expect(env1.meta.requestId).toMatch(UUID_RE);
    expect(env2.meta.requestId).toMatch(UUID_RE);
    expect(env1.meta.requestId).not.toBe(env2.meta.requestId);

    const human = capture();
    expect(runCli(["daemon", "status"], human.ports)).toBe(69);
    expect(human.outText()).toBe("");
    expect(human.errText()).toBe(
      "DAEMON_UNAVAILABLE: no live daemon record was found\nRecovery: sorage daemon start\n",
    );
  });

  it("reports DAEMON_UNAVAILABLE on stop in JSON and human forms when nothing is running", () => {
    const home = tempHome("sorage-cli-daemon-stop-");
    const sink = capture();
    expect(runCli(["init", "--vault", join(home, "vault"), "--non-interactive", "--json"], sink.ports)).toBe(0);
    const stop = capture();
    const code = runCli(["daemon", "stop", "--json"], stop.ports);
    expect(code).toBe(69);
    expect(stop.outText()).toBe("");
    const envelope = JSON.parse(stop.errText());
    expect(envelope.error.code).toBe("DAEMON_UNAVAILABLE");
    expect(envelope.error.details).toEqual({});
    expect(envelope.meta.requestId).toMatch(UUID_RE);

    const human = capture();
    expect(runCli(["daemon", "stop"], human.ports)).toBe(69);
    expect(human.outText()).toBe("");
    expect(human.errText()).toBe(
      "DAEMON_UNAVAILABLE: no live daemon record was found\nRecovery: sorage daemon start\n",
    );
  });

  it("refuses the lifecycle and web commands before initialization with NOT_INITIALIZED", () => {
    tempHome("sorage-cli-daemon-uninit-");
    const daemonSink = capture();
    expect(runCli(["daemon", "start", "--json"], daemonSink.ports)).toBe(78);
    expect(daemonSink.outText()).toBe("");
    const daemonErr = JSON.parse(daemonSink.errText());
    expect(daemonErr.error.code).toBe("NOT_INITIALIZED");
    expect(daemonErr.error.details.expectedConfigPath).toBeTypeOf("string");

    const webSink = capture();
    expect(runCli(["web", "--json"], webSink.ports)).toBe(78);
    expect(webSink.outText()).toBe("");
    const webErr = JSON.parse(webSink.errText());
    expect(webErr.error.code).toBe("NOT_INITIALIZED");
    expect(webErr.meta.requestId).toMatch(UUID_RE);
  });

  it("propagates CONFIG_INVALID and recovery on both daemon start and daemon serve for 0755 run/ and overlong SORAGE_HOME (TASK-178)", () => {
    const base = existsSync("/private/tmp") ? "/private/tmp" : tmpdir();
    const unsafeHome = mkdtempSync(join(base, "sr178-cli-0755-"));
    homes.push(unsafeHome);
    process.env.SORAGE_HOME = unsafeHome;
    expect(runCli(["init", "--vault", join(unsafeHome, "vault"), "--non-interactive", "--json"], capture().ports)).toBe(
      0,
    );
    const runDir = join(unsafeHome, "run");
    chmodSync(runDir, 0o755);

    const startJson = capture();
    expect(runCli(["daemon", "start", "--json"], startJson.ports)).toBe(78);
    expect(startJson.outText()).toBe("");
    expect(JSON.parse(startJson.errText())).toMatchObject({
      ok: false,
      error: {
        code: "CONFIG_INVALID",
        recovery: { suggestedCommand: `chmod 0700 ${runDir}` },
      },
    });

    const startHuman = capture();
    expect(runCli(["daemon", "start"], startHuman.ports)).toBe(78);
    expect(startHuman.errText()).toContain("CONFIG_INVALID:");
    expect(startHuman.errText()).toContain(`Recovery: chmod 0700 ${runDir}`);
    expect(startHuman.errText()).not.toContain("[object Object]");

    // Real foreground `daemon serve` renders structured recovery (never [object Object]).
    const serveHuman = spawnSync("bun", [CLI_ENTRY, "daemon", "serve"], {
      encoding: "utf8",
      env: { ...process.env, SORAGE_HOME: unsafeHome },
    });
    expect(serveHuman.status).toBe(78);
    expect(serveHuman.stderr).toContain("CONFIG_INVALID:");
    expect(serveHuman.stderr).toContain(`Recovery: chmod 0700 ${runDir}`);
    expect(serveHuman.stderr).not.toContain("[object Object]");
    expect(existsSync(join(runDir, "daemon.lock"))).toBe(false);

    const serveJson = spawnSync("bun", [CLI_ENTRY, "daemon", "serve", "--json"], {
      encoding: "utf8",
      env: { ...process.env, SORAGE_HOME: unsafeHome },
    });
    expect(serveJson.status).toBe(78);
    expect(JSON.parse(serveJson.stderr)).toMatchObject({
      ok: false,
      error: {
        code: "CONFIG_INVALID",
        recovery: { suggestedCommand: `chmod 0700 ${runDir}` },
      },
    });

    // Overlong SORAGE_HOME (>103 bytes for run/daemon.sock) fails closed on both start and serve.
    const longRoot = mkdtempSync(join(base, "sr178-cli-long-"));
    homes.push(longRoot);
    const longHome = join(longRoot, "x".repeat(90));
    mkdirSync(longHome, { recursive: true });
    process.env.SORAGE_HOME = longHome;
    expect(runCli(["init", "--vault", join(longHome, "vault"), "--non-interactive", "--json"], capture().ports)).toBe(
      0,
    );

    const longStart = capture();
    expect(runCli(["daemon", "start", "--json"], longStart.ports)).toBe(78);
    expect(JSON.parse(longStart.errText())).toMatchObject({
      ok: false,
      error: {
        code: "CONFIG_INVALID",
        recovery: { suggestedCommand: expect.stringContaining("SORAGE_HOME") },
      },
    });

    const longServe = spawnSync("bun", [CLI_ENTRY, "daemon", "serve", "--json"], {
      encoding: "utf8",
      env: { ...process.env, SORAGE_HOME: longHome },
    });
    expect(longServe.status).toBe(78);
    expect(JSON.parse(longServe.stderr)).toMatchObject({
      ok: false,
      error: {
        code: "CONFIG_INVALID",
        recovery: { suggestedCommand: expect.stringContaining("SORAGE_HOME") },
      },
    });
  });
});
