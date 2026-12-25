import { spawn } from "node:child_process";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createConnection, createServer as createNetServer } from "node:net";
import { join, resolve } from "node:path";
import { createNodeConfigCommandPorts } from "@sorage/adapters/src/config-command-ports";
import { createNodeDaemonPorts } from "@sorage/adapters/src/daemon-command-ports";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import { initializeInstallation } from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningDaemon, serveDaemon } from "../../src/runtime";
import { createDaemonServer, type DaemonServerOptions } from "../../src/server";

/**
 * TASK-178 integration verification (GEN-005, SEC-001, SEC-002, SEC-015, SEC-017,
 * SEC-018, SEC-020, SVC-001..SVC-003): owner-only UDS startup/recovery/cleanup,
 * `daemon.json` `socketPath`, portless `Host: localhost`, bearer-free `client`
 * context without header escalation, exhaustive refusal of all 12 `local_only`
 * operations with zero side effects, unchanged loopback listener, and dual-listener
 * `SEC-015` graceful drain.
 */

interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const activeDaemons: RunningDaemon[] = [];
const tempDirs: string[] = [];
const savedHome = process.env.SORAGE_HOME;

afterEach(async () => {
  while (activeDaemons.length > 0) {
    const daemon = activeDaemons.pop();
    if (daemon !== undefined) await daemon.drain();
  }
  if (savedHome === undefined) delete process.env.SORAGE_HOME;
  else process.env.SORAGE_HOME = savedHome;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function shortTempHome(prefix = "sr178-"): string {
  const base = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
  const dir = mkdtempSync(join(base, prefix));
  tempDirs.push(dir);
  return dir;
}

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(port));
    });
    probe.on("error", reject);
  });
}

async function initHome(
  home: string,
  port?: number,
): Promise<{ installationId: string; port: number; apiToken: string }> {
  process.env.SORAGE_HOME = home;
  const assignedPort = port ?? (await freePort());
  const init = initializeInstallation(createNodeInitPorts(), {
    vaultPath: join(home, "vault"),
    serverPort: assignedPort,
  });
  expect(init.ok).toBe(true);
  if (!init.ok) throw new Error(init.error.message);
  const apiToken = readFileSync(join(home, "state", "api-token"), "utf8").trim();
  return { installationId: init.value.installationId, port: assignedPort, apiToken };
}

function udsRequest(
  socketPath: string,
  path: string,
  init: {
    method?: string;
    host?: string | null;
    bearer?: string;
    body?: unknown;
    rawBody?: Buffer | string;
    contentType?: string;
  } = {},
): Promise<HttpResult> {
  const payload =
    init.rawBody !== undefined ? init.rawBody : init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const headers: Record<string, string> = {};
  if (init.host !== null) headers.host = init.host ?? "localhost";
  if (init.bearer !== undefined) headers.authorization = `Bearer ${init.bearer}`;
  if (init.contentType !== undefined) headers["content-type"] = init.contentType;
  else if (init.body !== undefined) headers["content-type"] = "application/json";
  if (payload !== undefined) headers["content-length"] = String(Buffer.byteLength(payload));
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        socketPath,
        path,
        method: init.method ?? "GET",
        headers,
        agent: false,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    outgoing.on("error", reject);
    if (payload !== undefined) outgoing.write(payload);
    outgoing.end();
  });
}

function tcpRequest(
  port: number,
  path: string,
  init: {
    method?: string;
    host?: string;
    bearer?: string;
    body?: unknown;
    rawBody?: Buffer | string;
    contentType?: string;
  } = {},
): Promise<HttpResult> {
  const payload =
    init.rawBody !== undefined ? init.rawBody : init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const headers: Record<string, string> = {
    host: init.host ?? `127.0.0.1:${port}`,
  };
  if (init.bearer !== undefined) headers.authorization = `Bearer ${init.bearer}`;
  if (init.contentType !== undefined) headers["content-type"] = init.contentType;
  else if (init.body !== undefined) headers["content-type"] = "application/json";
  if (payload !== undefined) headers["content-length"] = String(Buffer.byteLength(payload));
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port,
        path,
        method: init.method ?? "GET",
        headers,
        agent: false,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }),
        );
      },
    );
    outgoing.on("error", reject);
    if (payload !== undefined) outgoing.write(payload);
    outgoing.end();
  });
}

/** Sends raw HTTP wire bytes over UDS to test absent/empty Host headers that node:http auto-fills. */
function rawUdsHttp(
  socketPath: string,
  rawRequest: string,
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath, () => {
      socket.write(rawRequest);
    });
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const split = text.indexOf("\r\n\r\n");
      const head = split === -1 ? text : text.slice(0, split);
      const body = split === -1 ? "" : text.slice(split + 4);
      const lines = head.split("\r\n");
      const status = Number(/^HTTP\/\d\.\d\s+(\d{3})/.exec(lines[0] ?? "")?.[1] ?? "0");
      const headers: Record<string, string> = {};
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(":");
        if (colon !== -1) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
      }
      resolve({ status, headers, body });
    });
    socket.on("error", reject);
  });
}

function jsonOf(res: HttpResult): Record<string, unknown> {
  return JSON.parse(res.body) as Record<string, unknown>;
}

/** Creates a genuine stale S_IFSOCK entry by binding in a child and SIGKILLing it. */
async function plantStaleUnixSocket(socketPath: string, octalMode: string): Promise<void> {
  const script = `
    import { chmodSync } from "node:fs";
    import { createServer } from "node:net";
    const s = createServer();
    s.listen(process.argv[1], () => {
      chmodSync(process.argv[1], Number.parseInt(process.argv[2], 8));
      process.stdout.write("READY\\n");
    });
  `;
  const child = spawn(process.execPath, ["--input-type=module", "-e", script, socketPath, octalMode], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    let out = "";
    let err = "";
    child.stdout.on("data", (d: Buffer) => {
      out += d.toString("utf8");
      if (out.includes("READY\n")) resolve();
    });
    child.stderr.on("data", (d: Buffer) => {
      err += d.toString("utf8");
    });
    child.once("exit", (code) => {
      if (!out.includes("READY\n")) reject(new Error(`stale socket helper exited ${String(code)}: ${err}`));
    });
  });
  const exited = new Promise<void>((resolve) => child.once("exit", () => resolve()));
  child.kill("SIGKILL");
  await exited;
  expect(lstatSync(socketPath).isSocket()).toBe(true);
}

function multipartUploadBody(
  boundary: string,
  fields: Record<string, string>,
  file?: { name: string; text: string },
): Buffer {
  const parts: Buffer[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`));
  }
  if (file !== undefined) {
    parts.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${file.name}"\r\nContent-Type: text/markdown\r\n\r\n${file.text}\r\n`,
      ),
    );
  }
  parts.push(Buffer.from(`--${boundary}--\r\n`));
  return Buffer.concat(parts);
}

describe("UDS transport startup, permissions, stale-socket recovery, and fail-closed checks (SVC-002)", () => {
  it("creates 0700 run/, 0600 daemon.sock, publishes socketPath in daemon.json, and unlinks cleanly on drain", async () => {
    const home = shortTempHome();
    const { installationId, port } = await initHome(home);
    const runDir = join(home, "run");
    const socketPath = join(runDir, "daemon.sock");
    expect(lstatSync(runDir).mode & 0o777).toBe(0o700);

    const running = await serveDaemon({
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(running);

    expect(running.socketPath).toBe(socketPath);
    expect(running.record.socketPath).toBe(socketPath);
    const sockStat = lstatSync(socketPath);
    expect(sockStat.isSocket()).toBe(true);
    expect(sockStat.uid).toBe(process.getuid?.());
    expect(sockStat.mode & 0o777).toBe(0o600);

    const diskRecord = JSON.parse(readFileSync(join(runDir, "daemon.json"), "utf8")) as Record<string, unknown>;
    expect(diskRecord).toMatchObject({
      pid: process.pid,
      host: "127.0.0.1",
      port,
      socketPath,
      installationId,
    });

    await running.drain();
    activeDaemons.pop();

    expect(existsSync(socketPath)).toBe(false);
    expect(existsSync(join(runDir, "daemon.json"))).toBe(false);
    const lock = createNodeDaemonPorts({ env: { SORAGE_HOME: home } }).acquireDaemonLock();
    expect(lock.ok).toBe(true);
    lock.release?.();
  });

  it("cleans up a verified owner-only 0600 stale socket at startup after acquiring daemon.lock", async () => {
    const home = shortTempHome();
    await initHome(home);
    const socketPath = join(home, "run", "daemon.sock");
    await plantStaleUnixSocket(socketPath, "0600");

    const running = await serveDaemon({
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(running);

    const health = await udsRequest(socketPath, "/api/v1/health");
    expect(health.status).toBe(200);
    expect(lstatSync(socketPath).mode & 0o777).toBe(0o600);

    await running.drain();
    activeDaemons.pop();
    expect(existsSync(socketPath)).toBe(false);
  });

  it("fails closed with CONFIG_INVALID and chmod 0700 recovery on 0755 run/ before daemon.lock, then recovers after chmod", async () => {
    const home = shortTempHome();
    await initHome(home);
    const runDir = join(home, "run");
    chmodSync(runDir, 0o755);

    await expect(
      serveDaemon({ scheduleSweep: () => () => {}, scheduleBackup: () => () => {}, armSignals: () => {} }),
    ).rejects.toMatchObject({
      code: "CONFIG_INVALID",
      recovery: { suggestedCommand: `chmod 0700 ${runDir}` },
    });
    // Pre-lock check: daemon.lock and daemon.json were never created.
    expect(existsSync(join(runDir, "daemon.lock"))).toBe(false);
    expect(existsSync(join(runDir, "daemon.json"))).toBe(false);

    // Explicit operator recovery restores startup.
    chmodSync(runDir, 0o700);
    const running = await serveDaemon({
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(running);
    expect((await udsRequest(running.socketPath, "/api/v1/health")).status).toBe(200);
  });

  it("fails closed before daemon.lock on non-directory run/ (regular file or symlink)", async () => {
    for (const kind of ["file", "symlink"] as const) {
      const home = shortTempHome();
      await initHome(home);
      const runDir = join(home, "run");
      rmSync(runDir, { recursive: true, force: true });
      if (kind === "file") {
        writeFileSync(runDir, "not-a-dir", { mode: 0o700 });
      } else {
        const target = join(home, "real-run");
        mkdirSync(target, { mode: 0o700 });
        chmodSync(target, 0o700);
        symlinkSync(target, runDir);
      }

      await expect(
        serveDaemon({ scheduleSweep: () => () => {}, scheduleBackup: () => () => {}, armSignals: () => {} }),
      ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    }
  });

  it("fails closed before daemon.lock when <SORAGE_HOME>/run/daemon.sock exceeds 103 UTF-8 bytes", async () => {
    const base = shortTempHome("sr178-long-");
    const longHome = join(base, "a".repeat(90));
    mkdirSync(longHome, { recursive: true });
    await initHome(longHome);
    const runDir = join(longHome, "run");

    await expect(
      serveDaemon({ scheduleSweep: () => () => {}, scheduleBackup: () => () => {}, armSignals: () => {} }),
    ).rejects.toMatchObject({
      code: "CONFIG_INVALID",
      recovery: { suggestedCommand: expect.stringContaining("SORAGE_HOME") },
    });
    expect(existsSync(join(runDir, "daemon.lock"))).toBe(false);
    expect(existsSync(join(runDir, "daemon.json"))).toBe(false);
  });

  it("fails closed on non-socket or 0644 pre-existing daemon.sock without unlinking it and releases daemon.lock cleanly", async () => {
    // 1. Regular file at daemon.sock
    const fileHome = shortTempHome();
    await initHome(fileHome);
    const regPath = join(fileHome, "run", "daemon.sock");
    writeFileSync(regPath, "keep-me", { mode: 0o600 });
    await expect(
      serveDaemon({ scheduleSweep: () => () => {}, scheduleBackup: () => () => {}, armSignals: () => {} }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(readFileSync(regPath, "utf8")).toBe("keep-me");
    expect(existsSync(join(fileHome, "run", "daemon.lock"))).toBe(false);
    expect(existsSync(join(fileHome, "run", "daemon.json"))).toBe(false);

    // 2. Group/other-accessible 0644 socket at daemon.sock
    const modeHome = shortTempHome();
    await initHome(modeHome);
    const unsafeSock = join(modeHome, "run", "daemon.sock");
    await plantStaleUnixSocket(unsafeSock, "0644");
    await expect(
      serveDaemon({ scheduleSweep: () => () => {}, scheduleBackup: () => () => {}, armSignals: () => {} }),
    ).rejects.toMatchObject({ code: "CONFIG_INVALID" });
    expect(existsSync(unsafeSock)).toBe(true);
    expect(lstatSync(unsafeSock).mode & 0o777).toBe(0o644);
    expect(existsSync(join(modeHome, "run", "daemon.lock"))).toBe(false);
    expect(existsSync(join(modeHome, "run", "daemon.json"))).toBe(false);
  });
});

describe("UDS portless Host gate, bearer-free client context, and all 12 local_only refusals (SVC-003)", () => {
  it("enforces Host: localhost, denies header escalation, blocks all 12 local_only ops with zero side effects, and keeps loopback unchanged", async () => {
    const home = shortTempHome();
    const { port, apiToken } = await initHome(home);
    const senderDir = join(home, "sender");
    const recipientDir = join(home, "recipient");
    const extraDir = join(home, "extra");
    const movedVault = join(home, "moved-vault");
    mkdirSync(senderDir, { recursive: true });
    mkdirSync(recipientDir, { recursive: true });
    mkdirSync(extraDir, { recursive: true });
    const v1 = join(senderDir, "v1.md");
    const v2 = join(senderDir, "v2.md");
    writeFileSync(v1, "# v1\n", "utf8");
    writeFileSync(v2, "# v2\n", "utf8");

    const running = await serveDaemon({
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(running);
    const sock = running.socketPath;

    // Seed two projects and a handoff in changes_requested over loopback API token.
    const addSender = await tcpRequest(port, "/api/v1/projects", {
      method: "POST",
      bearer: apiToken,
      body: { name: "Sender", dir: senderDir, asUser: true },
    });
    expect(addSender.status).toBe(201);
    const senderId = (jsonOf(addSender).data as { project: { id: string } }).project.id;
    const senderBindingId = (jsonOf(addSender).data as { binding: { id: string } }).binding.id;

    const addRecipient = await tcpRequest(port, "/api/v1/projects", {
      method: "POST",
      bearer: apiToken,
      body: { name: "Recipient", dir: recipientDir, asUser: true },
    });
    expect(addRecipient.status).toBe(201);

    const sent = await tcpRequest(port, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["recipient"], title: "UDS Brief", path: v1, senderPath: senderDir, as: "sender" },
    });
    expect(sent.status).toBe(201);
    const handoffId = (jsonOf(sent).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]?.handoffId ?? "";
    expect(handoffId).not.toBe("");

    const noted = await tcpRequest(port, `/api/v1/handoffs/${handoffId}/review-note`, {
      method: "PUT",
      bearer: apiToken,
      body: { text: "Please clarify", as: "recipient", targetRevision: 1, expectedRowVersion: 1 },
    });
    expect(noted.status).toBe(200);

    // 1. Portless Host gate on UDS vs port-bound Host on loopback.
    for (const host of ["localhost", "LOCALHOST"]) {
      const okHealth = await udsRequest(sock, "/api/v1/health", { host });
      expect(okHealth.status).toBe(200);
      expect(okHealth.headers["x-content-type-options"]).toBe("nosniff");
      expect(okHealth.headers["referrer-policy"]).toBe("no-referrer");
      expect(okHealth.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(okHealth.headers["set-cookie"]).toBeUndefined();
    }
    for (const badHost of [`localhost:${port}`, "127.0.0.1", `127.0.0.1:${port}`, "[::1]", "evil.example"]) {
      const refused = await udsRequest(sock, "/api/v1/health", { host: badHost });
      expect(refused.status, `UDS bad Host=${badHost}`).toBe(421);
      expect(jsonOf(refused)).toMatchObject({ ok: false, error: { code: "HOST_NOT_ALLOWED" } });
    }
    // Missing Host on raw HTTP/1.1 (requireHostHeader: false), HTTP/1.0, and empty Host on HTTP/1.1.
    for (const [label, wire] of [
      ["HTTP/1.1 missing Host", "GET /api/v1/health HTTP/1.1\r\nConnection: close\r\n\r\n"],
      ["HTTP/1.0 missing Host", "GET /api/v1/health HTTP/1.0\r\nConnection: close\r\n\r\n"],
      ["HTTP/1.1 empty Host", "GET /api/v1/health HTTP/1.1\r\nHost: \r\nConnection: close\r\n\r\n"],
    ] as const) {
      const rawRes = await rawUdsHttp(sock, wire);
      expect(rawRes.status, label).toBe(421);
      expect(rawRes.headers["x-content-type-options"], label).toBe("nosniff");
      expect(rawRes.headers["referrer-policy"], label).toBe("no-referrer");
      expect(rawRes.headers["content-security-policy"], label).toContain("default-src 'self'");
      expect(JSON.parse(rawRes.body), label).toMatchObject({
        ok: false,
        error: {
          code: "HOST_NOT_ALLOWED",
          recovery: {
            suggestedCommand: "Send Host: localhost (without a port) when connecting over the Unix domain socket",
          },
        },
      });
    }
    expect((await tcpRequest(port, "/api/v1/health", { host: "localhost" })).status).toBe(421);
    expect((await tcpRequest(port, "/api/v1/health", { host: `localhost:${port}` })).status).toBe(200);

    // 2. Retired Web shell routes return 404 on UDS, 401 unauthenticated on loopback, and 404 authenticated on loopback.
    for (const asset of ["/", "/assets/app.css", "/assets/app.js"]) {
      expect((await udsRequest(sock, asset)).status).toBe(404);
      expect((await tcpRequest(port, asset)).status).toBe(401);
      expect((await tcpRequest(port, asset, { bearer: apiToken })).status).toBe(404);
    }

    // 3. Loopback never grants client context without bearer token.
    expect((await tcpRequest(port, "/api/v1/projects")).status).toBe(401);

    // 4. Retired Web routes return exact real router outcomes on UDS and loopback (RET-002):
    //    - POST /api/v1/session -> 404 on UDS & authenticated loopback, 401 unauthenticated loopback
    //    - POST /api/v1/handoffs/upload -> 405 on UDS & authenticated loopback, 401 unauthenticated loopback
    //    - multipart POST /api/v1/handoffs/{id}/revise -> 422 CONFIG_INVALID on UDS & authenticated loopback
    const boundary = "uds-test-boundary";
    const uploadPayload = multipartUploadBody(
      boundary,
      { title: "Blocked", to: "recipient" },
      { name: "a.md", text: "hi" },
    );
    const reviseUploadPayload = multipartUploadBody(
      boundary,
      { as: "sender", expectedRowVersion: "2" },
      { name: "v2.md", text: "# v2\n" },
    );
    expect(
      (await udsRequest(sock, "/api/v1/session", { method: "POST", bearer: apiToken, body: { secret: "x" } })).status,
    ).toBe(404);
    expect((await tcpRequest(port, "/api/v1/session", { method: "POST", body: { secret: "x" } })).status).toBe(401);
    expect(
      (await tcpRequest(port, "/api/v1/session", { method: "POST", bearer: apiToken, body: { secret: "x" } })).status,
    ).toBe(404);
    expect(
      (
        await udsRequest(sock, "/api/v1/handoffs/upload", {
          method: "POST",
          bearer: apiToken,
          contentType: `multipart/form-data; boundary=${boundary}`,
          rawBody: uploadPayload,
        })
      ).status,
    ).toBe(405);
    expect(
      (
        await tcpRequest(port, "/api/v1/handoffs/upload", {
          method: "POST",
          contentType: `multipart/form-data; boundary=${boundary}`,
          rawBody: uploadPayload,
        })
      ).status,
    ).toBe(401);
    expect(
      (
        await tcpRequest(port, "/api/v1/handoffs/upload", {
          method: "POST",
          bearer: apiToken,
          contentType: `multipart/form-data; boundary=${boundary}`,
          rawBody: uploadPayload,
        })
      ).status,
    ).toBe(405);
    const udsReviseMultipart = await udsRequest(sock, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: apiToken,
      contentType: `Multipart/Form-Data; boundary=${boundary}`,
      rawBody: reviseUploadPayload,
    });
    expect(udsReviseMultipart.status).toBe(422);
    expect(jsonOf(udsReviseMultipart)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // 5. All remaining local_only operations MUST fail with 403 FORBIDDEN_ACTOR on UDS
    //    even when presenting a stray `Authorization: Bearer <real-api-token>`!
    const localOnlyCases: Array<{ name: string; req: () => Promise<HttpResult> }> = [
      {
        name: "1. POST /api/v1/handoffs/import-path",
        req: () =>
          udsRequest(sock, "/api/v1/handoffs/import-path", {
            method: "POST",
            bearer: apiToken,
            body: { to: ["recipient"], title: "Blocked", path: v1, senderPath: senderDir, as: "sender" },
          }),
      },
      {
        name: "2a. POST /api/v1/handoffs/{id}/revise (ReviseByPath)",
        req: () =>
          udsRequest(sock, `/api/v1/handoffs/${handoffId}/revise`, {
            method: "POST",
            bearer: apiToken,
            body: { path: v2, as: "sender", expectedRowVersion: 2 },
          }),
      },
      {
        name: "2b. POST /api/v1/handoffs/{id}/revise (ReviseByPath allowExternalSource)",
        req: () =>
          udsRequest(sock, `/api/v1/handoffs/${handoffId}/revise`, {
            method: "POST",
            bearer: apiToken,
            body: { noChange: true, reason: "x", allowExternalSource: true, as: "sender", expectedRowVersion: 2 },
          }),
      },
      {
        name: "3. POST /api/v1/handoffs/{id}/artifact/reveal",
        req: () =>
          udsRequest(sock, `/api/v1/handoffs/${handoffId}/artifact/reveal?asUser=true`, {
            method: "POST",
            bearer: apiToken,
          }),
      },
      {
        name: "4. POST /api/v1/vault/move",
        req: () =>
          udsRequest(sock, "/api/v1/vault/move", {
            method: "POST",
            bearer: apiToken,
            body: { to: movedVault, asUser: true },
          }),
      },
      {
        name: "5. POST /api/v1/token/rotate",
        req: () =>
          udsRequest(sock, "/api/v1/token/rotate", {
            method: "POST",
            bearer: apiToken,
          }),
      },
      {
        name: "6. POST /api/v1/projects",
        req: () =>
          udsRequest(sock, "/api/v1/projects", {
            method: "POST",
            bearer: apiToken,
            body: { name: "Blocked Project", dir: extraDir, asUser: true },
          }),
      },
      {
        name: "7. POST /api/v1/projects/{id}/bindings",
        req: () =>
          udsRequest(sock, `/api/v1/projects/${senderId}/bindings`, {
            method: "POST",
            bearer: apiToken,
            body: { dir: extraDir, asUser: true },
          }),
      },
      {
        name: "8. DELETE /api/v1/projects/{id}/bindings/{bindingId}",
        req: () =>
          udsRequest(sock, `/api/v1/projects/${senderId}/bindings/${senderBindingId}`, {
            method: "DELETE",
            bearer: apiToken,
            body: { dir: senderDir, confirm: true, asUser: true },
          }),
      },
      {
        name: "9. POST /api/v1/projects/resolve",
        req: () =>
          udsRequest(sock, "/api/v1/projects/resolve", {
            method: "POST",
            bearer: apiToken,
            body: { path: senderDir },
          }),
      },
      {
        name: "10. GET /api/v1/diagnostics",
        req: () => udsRequest(sock, "/api/v1/diagnostics", { bearer: apiToken }),
      },
    ];

    for (const item of localOnlyCases) {
      const res = await item.req();
      expect(res.status, item.name).toBe(403);
      expect(jsonOf(res), item.name).toMatchObject({ ok: false, error: { code: "FORBIDDEN_ACTOR" } });
      expect(res.headers["set-cookie"]).toBeUndefined();
    }

    // Verify ZERO side effects from any refused local_only call:
    // - API token unchanged
    expect(readFileSync(join(home, "state", "api-token"), "utf8").trim()).toBe(apiToken);
    // - Upload spool untouched
    const uploadsDir = join(home, "state", "uploads");
    expect(existsSync(uploadsDir) ? readdirSync(uploadsDir) : []).toEqual([]);
    // - Vault not moved
    expect(existsSync(movedVault)).toBe(false);

    // 6. Allowed client operations succeed bearer-free over UDS with explicit actor rules preserved:
    const projectsUds = await udsRequest(sock, "/api/v1/projects");
    expect(projectsUds.status).toBe(200);
    expect((jsonOf(projectsUds).data as unknown[]).length).toBe(2);

    const projectDetailUds = await udsRequest(sock, "/api/v1/projects/sender");
    expect(projectDetailUds.status).toBe(200);
    expect((jsonOf(projectDetailUds).data as { bindings: unknown[] }).bindings).toHaveLength(1);

    // Explicit actor still required on actor-scoped routes.
    expect((await udsRequest(sock, "/api/v1/handoffs")).status).toBe(403);
    const handoffsUds = await udsRequest(sock, "/api/v1/handoffs?asUser=true");
    expect(handoffsUds.status).toBe(200);
    expect((jsonOf(handoffsUds).data as { handoffs: unknown[] }).handoffs).toHaveLength(1);

    // ReviseNoChange succeeds on UDS with explicit actor (handoff is still at revision 1, rowVersion 2).
    const noChange = await udsRequest(sock, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      body: { noChange: true, reason: "Clarified out of band", as: "sender", expectedRowVersion: 2 },
    });
    expect(noChange.status).toBe(200);
    expect(jsonOf(noChange)).toMatchObject({
      ok: true,
      data: { handoffId, revision: 1, rowVersion: 3 },
    });

    // Memo list & create succeed bearer-free over UDS.
    const memosBefore = await udsRequest(sock, "/api/v1/memos?allProjects=true");
    expect(memosBefore.status).toBe(200);
    const memoAdd = await udsRequest(sock, "/api/v1/memos", {
      method: "POST",
      body: { projectId: senderId, title: "Client Memo", body: "Created over UDS" },
    });
    expect(memoAdd.status).toBe(200);

    // Rotating state/api-token on loopback invalidates the old API token without disrupting UDS client reads (SEC-020).
    const rotated = await tcpRequest(port, "/api/v1/token/rotate", { method: "POST", bearer: apiToken });
    expect(rotated.status).toBe(200);
    expect((await tcpRequest(port, "/api/v1/projects", { bearer: apiToken })).status).toBe(401);
    expect((await udsRequest(sock, "/api/v1/projects")).status).toBe(200);
  });
});

describe("dual-listener SEC-015 graceful mutation drain", () => {
  it("refuses new mutations with 423 SERVICE_PAUSED on both loopback and UDS and waits for in-flight requests on both", async () => {
    const home = shortTempHome();
    const { port, apiToken } = await initHome(home);

    const tcpEntered = Promise.withResolvers<void>();
    const udsEntered = Promise.withResolvers<void>();
    const tcpRelease = Promise.withResolvers<void>();
    const udsRelease = Promise.withResolvers<void>();

    const running = await serveDaemon({
      serverFactory: (opts: DaemonServerOptions) =>
        createDaemonServer({
          ...opts,
          domainRoutes: [
            ...(opts.domainRoutes ?? []),
            {
              method: "GET",
              pattern: "/api/v1/test-slow",
              handler: async (_req, res, ctx) => {
                if (opts.transport === "uds") {
                  udsEntered.resolve();
                  await udsRelease.promise;
                } else {
                  tcpEntered.resolve();
                  await tcpRelease.promise;
                }
                res.statusCode = 200;
                res.setHeader("Content-Type", "application/json; charset=utf-8");
                res.end(JSON.stringify({ ok: true, transport: opts.transport, requestId: ctx.requestId }));
              },
            },
          ],
        }),
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(running);

    const slowTcp = tcpRequest(port, "/api/v1/test-slow", { bearer: apiToken });
    const slowUds = udsRequest(running.socketPath, "/api/v1/test-slow");
    await Promise.all([tcpEntered.promise, udsEntered.promise]);

    let drainDone = false;
    const drainPromise = running.drain().then(() => {
      drainDone = true;
    });
    await new Promise((wake) => setTimeout(wake, 40));

    // Both listeners refuse new mutations with 423 SERVICE_PAUSED while draining.
    const tcpMutation = await tcpRequest(port, "/api/v1/memos", {
      method: "POST",
      bearer: apiToken,
      body: { title: "late" },
    });
    expect(tcpMutation.status).toBe(423);
    expect(jsonOf(tcpMutation)).toMatchObject({ ok: false, error: { code: "SERVICE_PAUSED" } });

    const udsMutation = await udsRequest(running.socketPath, "/api/v1/memos", {
      method: "POST",
      body: { title: "late" },
    });
    expect(udsMutation.status).toBe(423);
    expect(jsonOf(udsMutation)).toMatchObject({ ok: false, error: { code: "SERVICE_PAUSED" } });

    // Drain waits until BOTH loopback and UDS in-flight requests complete.
    expect(drainDone).toBe(false);
    tcpRelease.resolve();
    expect((await slowTcp).status).toBe(200);
    await new Promise((wake) => setTimeout(wake, 40));
    expect(drainDone).toBe(false);

    udsRelease.resolve();
    expect((await slowUds).status).toBe(200);
    await drainPromise;
    activeDaemons.pop();

    expect(drainDone).toBe(true);
    expect(existsSync(running.socketPath)).toBe(false);
    expect(existsSync(join(home, "run", "daemon.json"))).toBe(false);
    const lock = createNodeDaemonPorts({ env: { SORAGE_HOME: home } }).acquireDaemonLock();
    expect(lock.ok).toBe(true);
    lock.release?.();
    // Config store remains healthy after clean drain.
    expect(createNodeConfigCommandPorts().store.read().ok).toBe(true);
  }, 15_000);

  it("completes drain promptly even with stalled half-open UDS and TCP sockets and allows clean restart (TE-05)", async () => {
    const home = shortTempHome();
    const { port } = await initHome(home);
    const running = await serveDaemon({
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(running);

    // Open half-open raw sockets that never finish sending HTTP headers.
    const rawUds = createConnection(running.socketPath);
    const rawTcp = createConnection({ host: "127.0.0.1", port });
    rawUds.on("error", () => {});
    rawTcp.on("error", () => {});
    await Promise.all([
      new Promise<void>((r) => rawUds.once("connect", r)),
      new Promise<void>((r) => rawTcp.once("connect", r)),
    ]);
    rawUds.write("GET /api/v1/health HTTP/1.1\r\n");
    rawTcp.write("GET /api/v1/health HTTP/1.1\r\n");

    try {
      const started = Date.now();
      await running.drain();
      activeDaemons.pop();
      expect(Date.now() - started).toBeLessThan(3_000);
      expect(existsSync(running.socketPath)).toBe(false);
      expect(existsSync(join(home, "run", "daemon.json"))).toBe(false);
    } finally {
      rawUds.destroy();
      rawTcp.destroy();
    }

    // Immediate subsequent startup acquires daemon.lock and binds cleanly.
    const restarted = await serveDaemon({
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(restarted);
    expect((await udsRequest(restarted.socketPath, "/api/v1/health")).status).toBe(200);
  }, 15_000);
});

describe("TASK-178 round-2 hardening regressions (relative SORAGE_HOME, revise pre-idempotency gate, startup rollback)", () => {
  it("resolves relative SORAGE_HOME to canonical absolute socketPath and fails closed when resolved path exceeds 103 bytes", async () => {
    const prevCwd = process.cwd();
    const shortParent = shortTempHome("sr178-rel-");
    const longBase = shortTempHome("sr178-rellong-");
    const deepCwd = join(longBase, "d".repeat(80));
    mkdirSync(deepCwd, { recursive: true });
    try {
      // 1. Short cwd + relative SORAGE_HOME -> canonical absolute socketPath in daemon.json.
      process.chdir(shortParent);
      process.env.SORAGE_HOME = "./rel";
      const port1 = await freePort();
      const init1 = initializeInstallation(createNodeInitPorts(), {
        vaultPath: join(shortParent, "rel", "vault"),
        serverPort: port1,
      });
      expect(init1.ok).toBe(true);
      const running = await serveDaemon({
        scheduleSweep: () => () => {},
        scheduleBackup: () => () => {},
        armSignals: () => {},
      });
      activeDaemons.push(running);
      const expectedAbsSock = resolve(shortParent, "rel", "run", "daemon.sock");
      expect(running.socketPath).toBe(expectedAbsSock);
      expect(running.record.socketPath).toBe(expectedAbsSock);
      const diskRecord = JSON.parse(readFileSync(resolve(shortParent, "rel", "run", "daemon.json"), "utf8")) as {
        socketPath: string;
      };
      expect(diskRecord.socketPath).toBe(expectedAbsSock);
      await running.drain();
      activeDaemons.pop();

      // 2. Deep cwd + relative SORAGE_HOME -> resolved path > 103 bytes fails closed CONFIG_INVALID.
      process.chdir(deepCwd);
      process.env.SORAGE_HOME = "./rel";
      const port2 = await freePort();
      const init2 = initializeInstallation(createNodeInitPorts(), {
        vaultPath: join(deepCwd, "rel", "vault"),
        serverPort: port2,
      });
      expect(init2.ok).toBe(true);
      await expect(
        serveDaemon({ scheduleSweep: () => () => {}, scheduleBackup: () => () => {}, armSignals: () => {} }),
      ).rejects.toMatchObject({
        code: "CONFIG_INVALID",
        recovery: { suggestedCommand: expect.stringContaining("SORAGE_HOME") },
      });
    } finally {
      process.chdir(prevCwd);
    }
  });

  it("refuses UDS client ReviseUpload and ReviseByPath with 403 BEFORE inFlightKeys reservation or collision", async () => {
    const home = shortTempHome();
    const { port, apiToken } = await initHome(home);
    const inFlightEntered = Promise.withResolvers<void>();
    const releaseInFlight = Promise.withResolvers<void>();
    let loopbackCalls = 0;

    const running = await serveDaemon({
      serverFactory: (opts: DaemonServerOptions) =>
        createDaemonServer({
          ...opts,
          domainRoutes: [
            {
              method: "POST",
              pattern: "/api/v1/handoffs/{id}/revise",
              idempotencyScope: "revise",
              handler: async (_req, res, ctx) => {
                loopbackCalls += 1;
                if (loopbackCalls === 1) {
                  inFlightEntered.resolve();
                  await releaseInFlight.promise;
                }
                res.statusCode = 200;
                res.setHeader("Content-Type", "application/json; charset=utf-8");
                res.end(JSON.stringify({ ok: true, data: { call: loopbackCalls, requestId: ctx.requestId } }));
              },
            },
          ],
        }),
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(running);

    const key = "shared-revise-key";
    const boundary = "pre-flight-boundary";
    const multipartBody = multipartUploadBody(boundary, { as: "sender" }, { name: "v2.md", text: "new" });

    // Hold key K in flight via an authorized loopback API-token revise.
    const inFlightReq = new Promise<HttpResult>((resolveReq, rejectReq) => {
      const payload = JSON.stringify({ noChange: true, reason: "ok", as: "sender", expectedRowVersion: 1 });
      const outgoing = httpRequest(
        {
          host: "127.0.0.1",
          port,
          path: "/api/v1/handoffs/h-1/revise",
          method: "POST",
          headers: {
            host: `127.0.0.1:${port}`,
            authorization: `Bearer ${apiToken}`,
            "content-type": "application/json",
            "idempotency-key": key,
            "content-length": String(Buffer.byteLength(payload)),
          },
          agent: false,
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (c: Buffer) => chunks.push(c));
          response.on("end", () =>
            resolveReq({
              status: response.statusCode ?? 0,
              headers: response.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      outgoing.on("error", rejectReq);
      outgoing.end(payload);
    });
    await inFlightEntered.promise;

    const sendUdsWithKey = (
      idempotencyKey: string,
      init: { body?: unknown; rawBody?: Buffer; contentType?: string },
    ): Promise<HttpResult> =>
      new Promise((resolveReq, rejectReq) => {
        const payload = init.rawBody ?? JSON.stringify(init.body);
        const outgoing = httpRequest(
          {
            socketPath: running.socketPath,
            path: "/api/v1/handoffs/h-1/revise",
            method: "POST",
            headers: {
              host: "localhost",
              "idempotency-key": idempotencyKey,
              "content-type": init.contentType ?? "application/json",
              "content-length": String(Buffer.byteLength(payload)),
            },
            agent: false,
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (c: Buffer) => chunks.push(c));
            response.on("end", () =>
              resolveReq({
                status: response.statusCode ?? 0,
                headers: response.headers,
                body: Buffer.concat(chunks).toString("utf8"),
              }),
            );
          },
        );
        outgoing.on("error", rejectReq);
        outgoing.end(payload);
      });

    try {
      // Retired multipart revise returns 422 CONFIG_INVALID (not 409) and ReviseByPath returns 403 FORBIDDEN_ACTOR (not 409).
      const udsUpload = await sendUdsWithKey(key, {
        contentType: `  Multipart/Form-Data; boundary=${boundary}`,
        rawBody: multipartBody,
      });
      expect(udsUpload.status).toBe(422);
      expect(jsonOf(udsUpload)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

      const udsPath = await sendUdsWithKey(key, {
        body: { path: "/etc/hosts", as: "sender", expectedRowVersion: 1 },
      });
      expect(udsPath.status).toBe(403);
      expect(jsonOf(udsPath)).toMatchObject({ ok: false, error: { code: "FORBIDDEN_ACTOR" } });

      // Allowed ReviseNoChange with the same in-flight key still hits 409 IDEMPOTENCY_CONFLICT.
      const udsNoChangeConflict = await sendUdsWithKey(key, {
        body: { noChange: true, reason: "keep", as: "sender", expectedRowVersion: 1 },
      });
      expect(udsNoChangeConflict.status).toBe(409);
      expect(jsonOf(udsNoChangeConflict)).toMatchObject({ ok: false, error: { code: "IDEMPOTENCY_CONFLICT" } });
    } finally {
      releaseInFlight.resolve();
    }
    expect((await inFlightReq).status).toBe(200);

    // Refused UDS ReviseByPath with a fresh key K2 never reserves K2 or blocks loopback.
    const refusedFresh = await sendUdsWithKey("fresh-key-k2", {
      body: { allowExternalSource: true, as: "sender", expectedRowVersion: 1 },
    });
    expect(refusedFresh.status).toBe(403);
    const loopbackAfter = await tcpRequest(port, "/api/v1/handoffs/h-1/revise", {
      method: "POST",
      bearer: apiToken,
      body: { noChange: true, reason: "ok", as: "sender", expectedRowVersion: 1 },
    });
    expect(loopbackAfter.status).toBe(200);
  });

  it("rolls back cleanly on synchronous second listen() throw and EISDIR writeDaemonRecord failure without touching foreign entries (TE-06)", async () => {
    // (a) Synchronous throw from UDS listen() rolls back TCP listener, DB, and daemon.lock cleanly.
    const homeA = shortTempHome();
    await initHome(homeA);
    await expect(
      serveDaemon({
        serverFactory: (opts) => {
          const srv = createDaemonServer(opts);
          if (opts.transport === "uds") {
            srv.listen = (() => {
              throw Object.assign(new Error("synthetic sync listen throw"), { code: "EACCES" });
            }) as typeof srv.listen;
          }
          return srv;
        },
        scheduleSweep: () => () => {},
        scheduleBackup: () => () => {},
        armSignals: () => {},
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(existsSync(join(homeA, "run", "daemon.lock"))).toBe(false);
    expect(existsSync(join(homeA, "run", "daemon.json"))).toBe(false);
    expect(existsSync(join(homeA, "run", "daemon.sock"))).toBe(false);
    // Clean subsequent startup succeeds immediately on the same port.
    const recoveredA = await serveDaemon({
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(recoveredA);
    expect((await udsRequest(recoveredA.socketPath, "/api/v1/health")).status).toBe(200);
    await recoveredA.drain();
    activeDaemons.pop();

    // (b) Real EISDIR on writeDaemonRecord (directory planted at run/daemon.json) maps to INTERNAL_ERROR,
    // closes both listeners, unlinks own daemon.sock, releases daemon.lock, and leaves foreign directory intact.
    const homeB = shortTempHome();
    await initHome(homeB);
    const foreignRecordDir = join(homeB, "run", "daemon.json");
    mkdirSync(foreignRecordDir, { mode: 0o700 });
    await expect(
      serveDaemon({
        scheduleSweep: () => () => {},
        scheduleBackup: () => () => {},
        armSignals: () => {},
      }),
    ).rejects.toMatchObject({ code: "INTERNAL_ERROR" });
    expect(lstatSync(foreignRecordDir).isDirectory()).toBe(true);
    expect(existsSync(join(homeB, "run", "daemon.sock"))).toBe(false);
    expect(existsSync(join(homeB, "run", "daemon.lock"))).toBe(false);

    rmSync(foreignRecordDir, { recursive: true, force: true });
    const recoveredB = await serveDaemon({
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(recoveredB);
    expect((await udsRequest(recoveredB.socketPath, "/api/v1/health")).status).toBe(200);
  });
});
