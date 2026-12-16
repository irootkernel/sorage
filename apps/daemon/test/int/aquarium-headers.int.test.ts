import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer as createNetServer, createConnection } from "node:net";
import { join } from "node:path";
import { createNodeConfigCommandPorts } from "@sorage/adapters/src/config-command-ports";
import { openNodeDaemonDatabase } from "@sorage/adapters/src/daemon-command-ports";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import { createNodeApiTokenStore, createNodeWebSecretStore } from "@sorage/adapters/src/token-store";
import { initializeInstallation, setConfigurationValue } from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningDaemon, serveDaemon } from "../../src/runtime";

/**
 * TASK-180 integration tests (SVC-009, SVC-010, SEC-010, §43.8):
 * - All 11 valid I2 `Aquarium-*` headers logged under `clientContext` beside `requestId` in `logs/sorage.log`.
 * - Absent I2 headers behave as ordinary local caller with `clientContext` omitted.
 * - Zero leakage of I2 values into HTTP responses, SQLite `events`, or `handoff.events`, and `SEC-010` token scrubbing.
 * - Zero-write covered routes (`GET /aquarium/v1/describe`, `GET /aquarium/v1/operations`, `GET /api/v1/backup/status`)
 *   suppress `logs/sorage.log` writes on BOTH valid I2 reads AND `422 CONFIG_INVALID` I2 refusals.
 * - Malformed, oversized, non-ASCII, duplicate raw headers, and unpaired `Aquarium-Step-Up-At` fail `422 CONFIG_INVALID`
 *   before any lookup, `inFlightKeys` reservation, or domain effect.
 * - D9 contradiction 1 (`Aquarium-Passive-Read: 1` on `read_with_effect`, `local_only`, or non-GET/HEAD) and
 *   D9 contradiction 2 (`Aquarium-Actor: user` paired with `as=<slug>` without `asUser=true`) fail `422 CONFIG_INVALID`
 *   before any effect, while `Aquarium-Actor: user` never substitutes for missing explicit `as`/`asUser`.
 * - Host (`421`), Auth (`401`), and UDS `local_only` (`403`) precedence preserved before I2 validation (`422`).
 */

interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

interface LogLine {
  ts?: string;
  level?: string;
  event?: string;
  requestId?: string;
  pid?: number;
  transport?: string;
  method?: string;
  path?: string;
  operation?: string;
  status?: number;
  durationMs?: number;
  errorCode?: string;
  clientContext?: Record<string, unknown>;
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

function shortTempHome(prefix = "sr180-"): string {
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

function sendHttp(
  target: { socketPath: string } | { host: string; port: number },
  path: string,
  init: {
    method?: string;
    host?: string;
    bearer?: string;
    body?: unknown;
    rawBody?: Buffer | string;
    contentType?: string;
    headers?: Record<string, string | string[]>;
  } = {},
): Promise<HttpResult> {
  const payload =
    init.rawBody !== undefined ? init.rawBody : init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const headers: Record<string, string | string[]> = {
    host: init.host ?? ("socketPath" in target ? "localhost" : `127.0.0.1:${target.port}`),
    ...(init.bearer !== undefined ? { authorization: `Bearer ${init.bearer}` } : {}),
    ...(init.contentType !== undefined
      ? { "content-type": init.contentType }
      : init.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
    ...(payload !== undefined ? { "content-length": String(Buffer.byteLength(payload)) } : {}),
    ...(init.headers ?? {}),
  };
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      { ...target, path, method: init.method ?? "GET", headers, agent: false },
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

/** Sends a raw HTTP/1.1 request over UDS so exact duplicate header lines reach `rawHeaders`. */
function sendRawUdsHttp(socketPath: string, rawRequest: string): Promise<{ status: number; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection({ path: socketPath }, () => {
      socket.write(rawRequest);
    });
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("error", reject);
    socket.on("end", () => {
      const full = Buffer.concat(chunks).toString("utf8");
      const split = full.indexOf("\r\n\r\n");
      const head = split === -1 ? full : full.slice(0, split);
      const body = split === -1 ? "" : full.slice(split + 4);
      const statusMatch = /^HTTP\/1\.1 (\d{3})/.exec(head);
      resolve({ status: Number(statusMatch?.[1] ?? 0), body });
    });
  });
}

function jsonOf(res: { body: string }): Record<string, unknown> {
  return JSON.parse(res.body) as Record<string, unknown>;
}

function readLogLines(home: string): LogLine[] {
  const path = join(home, "logs", "sorage.log");
  if (!existsSync(path)) return [];
  const text = readFileSync(path, "utf8").trim();
  if (text === "") return [];
  return text.split("\n").map((line) => JSON.parse(line) as LogLine);
}

const VALID_ALL_11_HEADERS: Record<string, string> = {
  "Aquarium-Client": "gul-sentinel/0.1.7+rc.1",
  "Aquarium-Actor": "user",
  "Aquarium-Actor-Via": "gul-cockpit",
  "Aquarium-Principal-Ref": "local:sentinel0123456789",
  "Aquarium-Request-Id": "aqreq_sentinel_0123456789",
  "Aquarium-Origin": "remote",
  "Aquarium-Shell-Origin": "https://gul.sentinel.local:8443",
  "Aquarium-Auth-Strength": "step-up",
  "Aquarium-Step-Up-At": "2026-12-17T07:38:55Z",
  "Aquarium-Passive-Read": "1",
  "Aquarium-Context": "aq:sorage:handoff:ctx-sentinel-1, aq:gul:session:ctx-sentinel-2",
};

async function startFixture(options: { logLevel?: "debug" | "info" | "warn" | "error" } = {}): Promise<{
  home: string;
  port: number;
  apiToken: string;
  sessionToken: string;
  running: RunningDaemon;
  senderDir: string;
  recipientDir: string;
  handoffId: string;
}> {
  const home = shortTempHome();
  process.env.SORAGE_HOME = home;
  const port = await freePort();
  const init = initializeInstallation(createNodeInitPorts(), {
    vaultPath: join(home, "vault"),
    serverPort: port,
  });
  expect(init.ok).toBe(true);
  if (options.logLevel !== undefined) {
    const updated = setConfigurationValue(createNodeConfigCommandPorts(), {
      key: "logging.level",
      rawValue: options.logLevel,
      asUser: true,
    });
    expect(updated.ok).toBe(true);
  }
  const apiToken = readFileSync(join(home, "state", "api-token"), "utf8").trim();
  const running = await serveDaemon({
    scheduleSweep: () => () => {},
    scheduleBackup: () => () => {},
    armSignals: () => {},
  });
  activeDaemons.push(running);

  const webSecrets = createNodeWebSecretStore({ stateDir: join(home, "state"), clock: { now: () => new Date() } });
  const issued = webSecrets.issue();
  if (!issued.ok) throw new Error(issued.error.message);
  const exchanged = await sendHttp({ host: "127.0.0.1", port }, "/api/v1/session", {
    method: "POST",
    body: { secret: issued.value.secret },
  });
  expect(exchanged.status).toBe(200);
  const sessionToken = (jsonOf(exchanged).data as { token: string }).token;

  const loopback = { host: "127.0.0.1", port };
  const senderDir = join(home, "sender");
  const recipientDir = join(home, "recipient");
  mkdirSync(senderDir, { recursive: true });
  mkdirSync(recipientDir, { recursive: true });
  const v1 = join(senderDir, "v1.md");
  writeFileSync(v1, "# I2 Test Brief\n", "utf8");

  expect(
    (
      await sendHttp(loopback, "/api/v1/projects", {
        method: "POST",
        bearer: apiToken,
        body: { name: "Sender", dir: senderDir, asUser: true },
      })
    ).status,
  ).toBe(201);
  expect(
    (
      await sendHttp(loopback, "/api/v1/projects", {
        method: "POST",
        bearer: apiToken,
        body: { name: "Recipient", dir: recipientDir, asUser: true },
      })
    ).status,
  ).toBe(201);

  const sent = await sendHttp(loopback, "/api/v1/handoffs/import-path", {
    method: "POST",
    bearer: apiToken,
    body: { to: ["recipient"], title: "I2 Handoff", path: v1, senderPath: senderDir, as: "sender" },
  });
  expect(sent.status).toBe(201);
  const handoffId = (jsonOf(sent).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]?.handoffId ?? "";
  expect(handoffId).not.toBe("");

  return { home, port, apiToken, sessionToken, running, senderDir, recipientDir, handoffId };
}

describe("Zero-write log suppression with I2 header validation (SVC-009, SVC-010)", () => {
  it("suppresses logs/sorage.log on describe, operations, and backup/status for both valid I2 reads and 422 I2 refusals", async () => {
    const home = shortTempHome("sr180z-");
    process.env.SORAGE_HOME = home;
    const port = await freePort();
    const init = initializeInstallation(createNodeInitPorts(), {
      vaultPath: join(home, "vault"),
      serverPort: port,
    });
    expect(init.ok).toBe(true);
    // Explicitly enable logging.level=info so zero-write suppression is proven
    // under active info request logging rather than default warn filtering (B6).
    expect(
      setConfigurationValue(createNodeConfigCommandPorts(), {
        key: "logging.level",
        rawValue: "info",
        asUser: true,
      }).ok,
    ).toBe(true);
    const apiToken = readFileSync(join(home, "state", "api-token"), "utf8").trim();
    const running = await serveDaemon({
      scheduleSweep: () => () => {},
      scheduleBackup: () => () => {},
      armSignals: () => {},
    });
    activeDaemons.push(running);

    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };
    const logPath = join(home, "logs", "sorage.log");
    expect(existsSync(logPath)).toBe(false);

    // Valid all-11 I2 headers on all three zero-write covered routes over UDS and loopback.
    for (const path of ["/aquarium/v1/describe", "/aquarium/v1/operations", "/api/v1/backup/status"]) {
      const udsOk = await sendHttp(uds, path, { headers: VALID_ALL_11_HEADERS });
      expect(udsOk.status, `uds ${path}`).toBe(200);
      const loopbackOk = await sendHttp(loopback, path, { bearer: apiToken, headers: VALID_ALL_11_HEADERS });
      expect(loopbackOk.status, `loopback ${path}`).toBe(200);

      // Invalid / unpaired I2 headers are still refused with 422 CONFIG_INVALID before lookup.
      const badStepUp = await sendHttp(uds, path, {
        headers: { "Aquarium-Step-Up-At": "2026-12-17T07:38:55Z" },
      });
      expect(badStepUp.status, `badStepUp ${path}`).toBe(422);
      expect(jsonOf(badStepUp)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

      const badActor = await sendHttp(uds, path, {
        headers: { "Aquarium-Actor": "not-user" },
      });
      expect(badActor.status, `badActor ${path}`).toBe(422);
      expect(jsonOf(badActor)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

      // Duplicate raw header refused with 422 CONFIG_INVALID without logging.
      const dup = await sendRawUdsHttp(
        running.socketPath,
        `GET ${path} HTTP/1.1\r\nHost: localhost\r\nAquarium-Origin: local\r\nAquarium-Origin: remote\r\nConnection: close\r\n\r\n`,
      );
      expect(dup.status, `dup ${path}`).toBe(422);
      expect(jsonOf(dup)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    }

    // Zero writes to logs/sorage.log across all healthy reads and all refusals.
    expect(existsSync(logPath)).toBe(false);
  });

  it("honors configured logging.level=warn by suppressing info daemon.http_request entries (B6)", async () => {
    const { home, port, apiToken, running } = await startFixture({ logLevel: "warn" });
    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };
    const logPath = join(home, "logs", "sorage.log");

    expect((await sendHttp(uds, "/api/v1/projects", { headers: VALID_ALL_11_HEADERS })).status).toBe(200);
    expect((await sendHttp(loopback, "/api/v1/projects", { bearer: apiToken })).status).toBe(200);
    expect(existsSync(logPath)).toBe(false);
  });
});

describe("Advisory I2 header intake, structured logging, and non-leakage (SVC-009, SEC-010)", () => {
  it("logs all 11 validated I2 headers under clientContext beside requestId, omits clientContext for local callers, and leaks nothing to responses, events, or tokens", async () => {
    const { home, port, apiToken, sessionToken, running, handoffId } = await startFixture({ logLevel: "info" });
    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };

    // 1. Ordinary UDS read with all 11 valid I2 headers.
    const udsRes = await sendHttp(uds, `/api/v1/handoffs/${handoffId}?asUser=true`, {
      headers: VALID_ALL_11_HEADERS,
    });
    expect(udsRes.status).toBe(200);
    const udsRequestId = (jsonOf(udsRes).meta as { requestId: string }).requestId;

    // 2. Ordinary loopback read without any I2 headers (local caller).
    const localRes = await sendHttp(loopback, "/api/v1/projects", { bearer: apiToken });
    expect(localRes.status).toBe(200);
    const localRequestId = (jsonOf(localRes).meta as { requestId: string }).requestId;

    // 3. Ordinary UDS mutation with valid I2 headers (without Passive-Read) to prove zero event leakage.
    const { "Aquarium-Passive-Read": _omitPassive, ...mutationI2Headers } = VALID_ALL_11_HEADERS;
    const pinRes = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/pin`, {
      method: "POST",
      headers: mutationI2Headers,
      body: { asUser: true, expectedRowVersion: 1 },
    });
    expect(pinRes.status).toBe(200);
    const pinRequestId = (jsonOf(pinRes).meta as { requestId: string }).requestId;

    // 4. SEC-010: even if a caller echoes the API token or session token inside a syntactically
    //    valid Aquarium-Request-Id or Aquarium-Principal-Ref, the log file must scrub all token material.
    const tokenEchoRes = await sendHttp(loopback, "/api/v1/projects", {
      bearer: apiToken,
      headers: {
        "Aquarium-Request-Id": apiToken.slice(0, 32),
        "Aquarium-Principal-Ref": `local:${sessionToken}`,
      },
    });
    expect(tokenEchoRes.status).toBe(200);

    // Inspect logs/sorage.log.
    const rawLog = readFileSync(join(home, "logs", "sorage.log"), "utf8");
    expect(rawLog).not.toContain(apiToken);
    expect(rawLog).not.toContain(apiToken.slice(0, 12));
    expect(rawLog).not.toContain(sessionToken);
    expect(rawLog).not.toContain(sessionToken.slice(0, 12));

    const lines = readLogLines(home);
    const udsEntry = lines.find((line) => line.requestId === udsRequestId && line.event === "daemon.http_request");
    expect(udsEntry).toBeDefined();
    expect(udsEntry).toMatchObject({
      event: "daemon.http_request",
      requestId: udsRequestId,
      transport: "uds",
      method: "GET",
      operation: "handoff.get",
      status: 200,
      clientContext: {
        client: "gul-sentinel/0.1.7+rc.1",
        actor: "user",
        actorVia: "gul-cockpit",
        principalRef: "local:sentinel0123456789",
        requestId: "aqreq_sentinel_0123456789",
        origin: "remote",
        shellOrigin: "https://gul.sentinel.local:8443",
        authStrength: "step-up",
        stepUpAt: "2026-12-17T07:38:55Z",
        passiveRead: true,
        context: ["aq:sorage:handoff:ctx-sentinel-1", "aq:gul:session:ctx-sentinel-2"],
      },
    });

    const localEntry = lines.find((line) => line.requestId === localRequestId && line.event === "daemon.http_request");
    expect(localEntry).toBeDefined();
    expect(localEntry?.clientContext).toBeUndefined();

    const pinEntry = lines.find((line) => line.requestId === pinRequestId && line.event === "daemon.http_request");
    expect(pinEntry?.clientContext?.actor).toBe("user");
    expect(pinEntry?.clientContext?.passiveRead).toBeUndefined();

    // Verify ZERO leakage of any I2 header value into HTTP responses or SQLite events.
    const sentinels = [
      "gul-sentinel",
      "sentinel0123456789",
      "aqreq_sentinel_0123456789",
      "gul.sentinel.local",
      "ctx-sentinel-1",
      "ctx-sentinel-2",
    ];
    for (const response of [udsRes, pinRes]) {
      const responseDump = JSON.stringify({ headers: response.headers, body: response.body });
      for (const sentinel of sentinels) {
        expect(responseDump).not.toContain(sentinel);
      }
    }
    const eventsRes = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/events?asUser=true`);
    expect(eventsRes.status).toBe(200);
    for (const sentinel of sentinels) {
      expect(eventsRes.body).not.toContain(sentinel);
    }

    const db = openNodeDaemonDatabase(join(home, "state"));
    try {
      const allEvents = JSON.stringify(db.prepare("SELECT * FROM events").all());
      for (const sentinel of sentinels) {
        expect(allEvents).not.toContain(sentinel);
      }
    } finally {
      db.close();
    }

    // Confirm zero-write backup/status after normal requests does not grow sorage.log.
    const sizeBefore = statSync(join(home, "logs", "sorage.log")).size;
    expect((await sendHttp(uds, "/api/v1/backup/status", { headers: VALID_ALL_11_HEADERS })).status).toBe(200);
    expect(statSync(join(home, "logs", "sorage.log")).size).toBe(sizeBefore);
  });

  it("synchronizes SEC-010 scrubbing with live sessions and out-of-band token rotation without failed-exchange poisoning (B4)", async () => {
    const { home, port, sessionToken: firstSession, running } = await startFixture({ logLevel: "info" });
    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };
    const stateDir = join(home, "state");
    const webSecrets = createNodeWebSecretStore({ stateDir, clock: { now: () => new Date() } });

    // (a) 70 failed unauthenticated POST /api/v1/session exchanges (including an unrelated
    //     legitimate I2 value `gul-cockpit`) must neither evict live session scrubbing
    //     nor poison unrelated log fields.
    const poisonProbe = await sendHttp(loopback, "/api/v1/session", {
      method: "POST",
      body: { secret: "gul-cockpit" },
    });
    expect(poisonProbe.status).toBe(401);
    for (let i = 0; i < 69; i += 1) {
      const failed = await sendHttp(loopback, "/api/v1/session", {
        method: "POST",
        body: { secret: `failed-secret-attempt-${String(i).padStart(4, "0")}` },
      });
      expect(failed.status).toBe(401);
    }

    // (b) 36 additional valid live session exchanges must NEVER evict the 1st live session token.
    for (let i = 0; i < 36; i += 1) {
      const issued = webSecrets.issue();
      if (!issued.ok) throw new Error(issued.error.message);
      const exchanged = await sendHttp(loopback, "/api/v1/session", {
        method: "POST",
        body: { secret: issued.value.secret },
      });
      expect(exchanged.status).toBe(200);
    }

    const sessionEcho = await sendHttp(uds, "/api/v1/projects", {
      headers: {
        "Aquarium-Actor-Via": "gul-cockpit",
        "Aquarium-Principal-Ref": `local:${firstSession}`,
      },
    });
    expect(sessionEcho.status).toBe(200);
    const sessionEchoId = (jsonOf(sessionEcho).meta as { requestId: string }).requestId;

    // (c) Out-of-band CLI token rotation must immediately scrub the new API token on the next log line.
    const tokenStore = createNodeApiTokenStore({ stateDir });
    const rotated = tokenStore.rotate();
    expect(rotated.ok).toBe(true);
    const rotatedApiToken = tokenStore.read();
    expect(rotatedApiToken).not.toBeNull();
    const newToken = rotatedApiToken as string;

    const rotatedEcho = await sendHttp(uds, "/api/v1/projects", {
      headers: {
        "Aquarium-Request-Id": newToken.slice(0, 32),
      },
    });
    expect(rotatedEcho.status).toBe(200);
    const rotatedEchoId = (jsonOf(rotatedEcho).meta as { requestId: string }).requestId;

    const rawLog = readFileSync(join(home, "logs", "sorage.log"), "utf8");
    expect(rawLog).not.toContain(firstSession);
    expect(rawLog).not.toContain(firstSession.slice(0, 12));
    expect(rawLog).not.toContain(newToken);
    expect(rawLog).not.toContain(newToken.slice(0, 12));

    const lines = readLogLines(home);
    const sessionLine = lines.find((line) => line.requestId === sessionEchoId);
    expect(sessionLine?.clientContext).toMatchObject({
      actorVia: "gul-cockpit",
      principalRef: "local:[redacted]",
    });
    const rotatedLine = lines.find((line) => line.requestId === rotatedEchoId);
    expect(rotatedLine?.clientContext).toMatchObject({
      requestId: "[redacted]",
    });

    // (d) R3-1: POST /api/v1/token/rotate invalidates live sessions before finally logs
    //     `daemon.http_request`; an invalidated session token placed in Aquarium-Principal-Ref
    //     on that very rotate request must STILL be scrubbed from logs/sorage.log.
    const preRotateIssued = webSecrets.issue();
    if (!preRotateIssued.ok) throw new Error(preRotateIssued.error.message);
    const preRotateExchanged = await sendHttp(loopback, "/api/v1/session", {
      method: "POST",
      body: { secret: preRotateIssued.value.secret },
    });
    expect(preRotateExchanged.status).toBe(200);
    const invalidatedSession = (jsonOf(preRotateExchanged).data as { token: string }).token;

    const rotateRes = await sendHttp(loopback, "/api/v1/token/rotate", {
      method: "POST",
      bearer: newToken,
      headers: {
        "Aquarium-Principal-Ref": `local:${invalidatedSession}`,
      },
    });
    expect(rotateRes.status).toBe(200);
    const rotateRequestId = (jsonOf(rotateRes).meta as { requestId: string }).requestId;

    const rawLogAfterRotate = readFileSync(join(home, "logs", "sorage.log"), "utf8");
    expect(rawLogAfterRotate).not.toContain(invalidatedSession);
    expect(rawLogAfterRotate).not.toContain(invalidatedSession.slice(0, 8));
    expect(rawLogAfterRotate).not.toContain(invalidatedSession.slice(8, 16));
    const rotateLine = readLogLines(home).find((line) => line.requestId === rotateRequestId);
    expect(rotateLine).toMatchObject({
      operation: "token.rotate",
      status: 200,
      clientContext: {
        principalRef: "local:[redacted]",
      },
    });
  });
});

describe("D9 contradictions, malformation refusals, and error precedence (SVC-010, §43.8)", () => {
  it("refuses Aquarium-Passive-Read: 1 on read_with_effect, local_only GET, and non-GET/HEAD before any effect", async () => {
    const { port, apiToken, running, handoffId } = await startFixture();
    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };

    const eventsBefore = (
      jsonOf(await sendHttp(uds, `/api/v1/handoffs/${handoffId}/events?asUser=true`)).data as unknown[]
    ).length;

    // 1. GET /api/v1/handoffs/{id}/artifact/content (read_with_effect) -> 422 before first-fetch!
    const contentRefused = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/artifact/content?as=recipient`, {
      headers: { "Aquarium-Passive-Read": "1" },
    });
    expect(contentRefused.status).toBe(422);
    expect(jsonOf(contentRefused)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const detailAfter = jsonOf(await sendHttp(uds, `/api/v1/handoffs/${handoffId}?asUser=true`)).data as {
      firstFetchedAt: string | null;
      read: { status: string; readAt: string | null };
    };
    expect(detailAfter.firstFetchedAt).toBeNull();
    expect(detailAfter.read).toMatchObject({ status: "unconfirmed", readAt: null });
    const eventsAfter = (
      jsonOf(await sendHttp(uds, `/api/v1/handoffs/${handoffId}/events?asUser=true`)).data as unknown[]
    ).length;
    expect(eventsAfter).toBe(eventsBefore);

    // 2. GET /api/v1/diagnostics on loopback (class: local_only, active-probe) -> 422.
    const diagRefused = await sendHttp(loopback, "/api/v1/diagnostics", {
      bearer: apiToken,
      headers: { "Aquarium-Passive-Read": "1" },
    });
    expect(diagRefused.status).toBe(422);
    expect(jsonOf(diagRefused)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // 3. POST /api/v1/config/validate (non-GET even though class: read) -> 422.
    const validateRefused = await sendHttp(uds, "/api/v1/config/validate", {
      method: "POST",
      headers: { "Aquarium-Passive-Read": "1" },
    });
    expect(validateRefused.status).toBe(422);
    expect(jsonOf(validateRefused)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // 4. Mutations (POST accept, PUT config, POST memos) with Passive-Read: 1 -> 422 before effect.
    const acceptRefused = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/accept`, {
      method: "POST",
      headers: { "Aquarium-Passive-Read": "1" },
      body: { as: "recipient", expectedRevision: 1, expectedRowVersion: 1 },
    });
    expect(acceptRefused.status).toBe(422);
    expect(jsonOf(acceptRefused)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const putConfigRefused = await sendHttp(uds, "/api/v1/config", {
      method: "PUT",
      headers: { "Aquarium-Passive-Read": "1" },
      body: { key: "ui.defaultPageSize", value: "25" },
    });
    expect(putConfigRefused.status).toBe(422);
    expect(jsonOf(putConfigRefused)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const stillAwaiting = jsonOf(await sendHttp(uds, `/api/v1/handoffs/${handoffId}?asUser=true`)).data as {
      reviewState: string;
      rowVersion: number;
    };
    expect(stillAwaiting).toMatchObject({ reviewState: "awaiting_recipient", rowVersion: 1 });
  });

  it("refuses Aquarium-Actor: user contradicting explicit as=<slug> across query and body routes, while never substituting for missing actor", async () => {
    const { port, apiToken, running, handoffId } = await startFixture();
    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };

    // Add a review note so revise NoChange is eligible later.
    expect(
      (
        await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/review-note`, {
          method: "PUT",
          bearer: apiToken,
          body: { text: "Please clarify", as: "recipient", targetRevision: 1, expectedRowVersion: 1 },
        })
      ).status,
    ).toBe(200);

    // 1. Query-scoped reads: ?as=sender without asUser=true -> 422 CONFIG_INVALID.
    for (const path of [
      "/api/v1/handoffs?as=sender",
      `/api/v1/handoffs/${handoffId}?as=sender`,
      `/api/v1/handoffs/${handoffId}/artifact/content?as=recipient`,
    ]) {
      const res = await sendHttp(uds, path, { headers: { "Aquarium-Actor": "user" } });
      expect(res.status, path).toBe(422);
      expect(jsonOf(res), path).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    }
    // Confirm artifact/content refusal recorded NO first fetch.
    const beforeCheck = jsonOf(await sendHttp(uds, `/api/v1/handoffs/${handoffId}?asUser=true`)).data as {
      firstFetchedAt: string | null;
      rowVersion: number;
    };
    expect(beforeCheck).toMatchObject({ firstFetchedAt: null, rowVersion: 2 });

    // 2. Body-scoped mutations: { as: "recipient" } without asUser: true -> 422 before effect.
    const acceptContradiction = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/accept`, {
      method: "POST",
      headers: { "Aquarium-Actor": "user" },
      body: { as: "recipient", expectedRevision: 1, expectedRowVersion: 2 },
    });
    expect(acceptContradiction.status).toBe(422);
    expect(jsonOf(acceptContradiction)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const commentContradiction = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/comment`, {
      method: "PUT",
      headers: { "Aquarium-Actor": "user" },
      body: { as: "recipient", expectedRevision: 1, expectedRowVersion: 2, text: "blocked" },
    });
    expect(commentContradiction.status).toBe(422);
    expect(jsonOf(commentContradiction)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const renameContradiction = await sendHttp(uds, "/api/v1/projects/sender", {
      method: "PATCH",
      headers: { "Aquarium-Actor": "user" },
      body: { as: "sender", name: "Should Not Rename" },
    });
    expect(renameContradiction.status).toBe(422);
    expect(jsonOf(renameContradiction)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    const senderProject = jsonOf(await sendHttp(uds, "/api/v1/projects/sender")).data as {
      project: { displayName: string };
    };
    expect(senderProject.project.displayName).toBe("Sender");

    // 3. Keyed UDS revise with Aquarium-Actor contradiction refuses BEFORE inFlightKeys / receipt!
    const reviseKey = "i2-contradiction-key-1";
    const reviseContradiction = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      headers: { "Aquarium-Actor": "user", "Idempotency-Key": reviseKey },
      body: { noChange: true, reason: "blocked", as: "sender", expectedRowVersion: 2 },
    });
    expect(reviseContradiction.status).toBe(422);
    expect(jsonOf(reviseContradiction)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // Reusing the same Idempotency-Key with valid actor executes cleanly (not poisoned by refused call).
    const reviseValid = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      headers: { "Aquarium-Actor": "user", "Idempotency-Key": reviseKey },
      body: { noChange: true, reason: "Clarified cleanly", asUser: true, expectedRowVersion: 2 },
    });
    expect(reviseValid.status).toBe(200);
    expect(jsonOf(reviseValid).data).toMatchObject({ revision: 1, rowVersion: 3, replayed: false });

    // 4. Positive: matching asUser=true OR as=sender&asUser=true succeeds.
    expect(
      (await sendHttp(uds, "/api/v1/handoffs?asUser=true", { headers: { "Aquarium-Actor": "user" } })).status,
    ).toBe(200);
    expect(
      (await sendHttp(uds, "/api/v1/handoffs?as=sender&asUser=true", { headers: { "Aquarium-Actor": "user" } })).status,
    ).toBe(200);
    expect((await sendHttp(uds, "/api/v1/projects", { headers: { "Aquarium-Actor": "user" } })).status).toBe(200);

    // 5. Non-substitution: Aquarium-Actor: user NEVER replaces missing explicit as / asUser!
    const missingActor = await sendHttp(uds, "/api/v1/handoffs", { headers: { "Aquarium-Actor": "user" } });
    expect(missingActor.status).toBe(403);
    expect(jsonOf(missingActor)).toMatchObject({ ok: false, error: { code: "FORBIDDEN_ACTOR" } });

    const missingBackupUser = await sendHttp(uds, "/api/v1/backup/enable", {
      method: "POST",
      headers: { "Aquarium-Actor": "user" },
      body: {},
    });
    expect(missingBackupUser.status).toBe(403);
    expect(jsonOf(missingBackupUser)).toMatchObject({ ok: false, error: { code: "USER_CONTEXT_REQUIRED" } });
  });

  it("preserves Host (421), Auth (401), and UDS local_only (403) precedence before I2 validation (422) and refuses malformed/duplicate I2 headers without logging raw junk", async () => {
    const { home, port, apiToken, sessionToken, running, handoffId } = await startFixture({ logLevel: "info" });
    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };
    const badHeaders = {
      "Aquarium-Actor": "bad-sentinel-actor",
      "Aquarium-Passive-Read": "1",
    };

    // 1. Host (421) precedes I2 (422) on both UDS and loopback.
    expect((await sendHttp(uds, "/api/v1/projects", { host: `localhost:${port}`, headers: badHeaders })).status).toBe(
      421,
    );
    expect((await sendHttp(loopback, "/api/v1/projects", { host: "evil.example", headers: badHeaders })).status).toBe(
      421,
    );

    // 2. Auth (401) precedes I2 (422) on loopback.
    expect((await sendHttp(loopback, "/api/v1/projects", { headers: badHeaders })).status).toBe(401);
    expect(
      (await sendHttp(loopback, "/api/v1/projects", { bearer: "invalid-token", headers: badHeaders })).status,
    ).toBe(401);

    // 3. UDS local_only (403 FORBIDDEN_ACTOR) precedes I2 (422), including mixed-class
    //    revise local_only shapes ReviseUpload and ReviseByPath (B1).
    for (const [method, path] of [
      ["GET", "/api/v1/diagnostics"],
      ["POST", "/api/v1/projects"],
      ["POST", "/api/v1/session"],
      ["POST", "/api/v1/token/rotate"],
      ["POST", "/api/v1/handoffs/import-path"],
      ["POST", `/api/v1/handoffs/${handoffId}/artifact/reveal`],
    ] as const) {
      const res = await sendHttp(uds, path, { method, headers: badHeaders });
      expect(res.status, `${method} ${path}`).toBe(403);
      expect(jsonOf(res), `${method} ${path}`).toMatchObject({ ok: false, error: { code: "FORBIDDEN_ACTOR" } });
    }

    const boundary = "b1-revise-boundary";
    const multipartBody = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="v2.md"\r\nContent-Type: text/markdown\r\n\r\n# v2\r\n--${boundary}--\r\n`,
    );
    for (const i2Case of [{ "Aquarium-Client": "MALFORMED" }, { "Aquarium-Passive-Read": "1" }] as const) {
      const udsUpload = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/revise`, {
        method: "POST",
        contentType: `multipart/form-data; boundary=${boundary}`,
        rawBody: multipartBody,
        headers: i2Case,
      });
      expect(udsUpload.status, `UDS ReviseUpload ${JSON.stringify(i2Case)}`).toBe(403);
      expect(jsonOf(udsUpload)).toMatchObject({ ok: false, error: { code: "FORBIDDEN_ACTOR" } });

      for (const pathBody of [{ path: "/tmp/doc.md", as: "sender" }, { allowExternalSource: true }]) {
        const udsByPath = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/revise`, {
          method: "POST",
          body: pathBody,
          headers: i2Case,
        });
        expect(udsByPath.status, `UDS ReviseByPath ${JSON.stringify(pathBody)} ${JSON.stringify(i2Case)}`).toBe(403);
        expect(jsonOf(udsByPath)).toMatchObject({ ok: false, error: { code: "FORBIDDEN_ACTOR" } });
      }
    }

    // B3: Loopback POST /api/v1/projects/resolve refuses Aquarium-Actor: user contradicting
    //     explicit query or body `as` (without asUser=true) BEFORE project lookup (422, not 404).
    const resolveQuery = await sendHttp(loopback, "/api/v1/projects/resolve?as=does-not-exist", {
      method: "POST",
      bearer: apiToken,
      headers: { "Aquarium-Actor": "user" },
      body: {},
    });
    expect(resolveQuery.status).toBe(422);
    expect(jsonOf(resolveQuery)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const resolveBody = await sendHttp(loopback, "/api/v1/projects/resolve", {
      method: "POST",
      bearer: apiToken,
      headers: { "Aquarium-Actor": "user" },
      body: { as: "does-not-exist" },
    });
    expect(resolveBody.status).toBe(422);
    expect(jsonOf(resolveBody)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const resolveValid = await sendHttp(loopback, "/api/v1/projects/resolve", {
      method: "POST",
      bearer: apiToken,
      headers: { "Aquarium-Actor": "user" },
      body: { as: "sender", asUser: true },
    });
    expect(resolveValid.status).toBe(200);

    // B3 / TE NB: Loopback multipart revise with Aquarium-Actor: user + form field as=sender
    // refuses with 422 CONFIG_INVALID, zero domain effect, and cleans up spooled upload.
    const multipartWithAs = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="as"\r\n\r\nsender\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="v2.md"\r\nContent-Type: text/markdown\r\n\r\n# blocked\r\n--${boundary}--\r\n`,
    );
    const multipartContradiction = await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: sessionToken,
      contentType: `multipart/form-data; boundary=${boundary}`,
      rawBody: multipartWithAs,
      headers: { "Aquarium-Actor": "user" },
    });
    expect(multipartContradiction.status).toBe(422);
    expect(jsonOf(multipartContradiction)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    const uploadsDir = join(home, "state", "uploads");
    expect(existsSync(uploadsDir) ? readdirSync(uploadsDir) : []).toEqual([]);

    // 4. Duplicate raw header on ordinary route fails 422 CONFIG_INVALID, and malformed values
    //    never land in logs/sorage.log or error response body.
    const dupRes = await sendRawUdsHttp(
      running.socketPath,
      "GET /api/v1/projects HTTP/1.1\r\nHost: localhost\r\nAquarium-Client: gul-dup-secret/1.0\r\nAquarium-Client: gul-dup-secret/2.0\r\nConnection: close\r\n\r\n",
    );
    expect(dupRes.status).toBe(422);
    expect(jsonOf(dupRes)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    expect(dupRes.body).not.toContain("gul-dup-secret");

    const badValRes = await sendHttp(uds, "/api/v1/projects", {
      headers: { "Aquarium-Client": "INVALID-LEAK-SENTINEL" },
    });
    expect(badValRes.status).toBe(422);
    expect(badValRes.body).not.toContain("INVALID-LEAK-SENTINEL");

    const logText = readFileSync(join(home, "logs", "sorage.log"), "utf8");
    expect(logText).not.toContain("gul-dup-secret");
    expect(logText).not.toContain("INVALID-LEAK-SENTINEL");
  });

  it("refuses UDS Aquarium-Actor contradictions on revise and deletion-approve BEFORE checking or reserving busy/free inFlightKeys (B2)", async () => {
    const { port, apiToken, running, senderDir, handoffId } = await startFixture();
    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };
    const v2 = join(senderDir, "v2-b2.md");
    writeFileSync(v2, "# I2 Test Brief v2\n", "utf8");

    // Put handoff into changes_requested for revise, then accept + deletion-request for deletion-approve.
    expect(
      (
        await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/review-note`, {
          method: "PUT",
          bearer: apiToken,
          body: { text: "Clarify B2", as: "recipient", targetRevision: 1, expectedRowVersion: 1 },
        })
      ).status,
    ).toBe(200);

    // Helper: start a slow loopback keyed JSON request that holds `inFlightKeys` mid-body,
    // fire a UDS request with the SAME Idempotency-Key while busy, then finish the loopback request.
    const probeBusyInFlight = async (
      path: string,
      sharedKey: string,
      loopbackPayload: string,
      udsContradictingBody: Record<string, unknown>,
    ): Promise<{ udsResult: HttpResult; loopbackResult: HttpResult }> => {
      const splitAt = Math.floor(loopbackPayload.length / 2);
      let udsResult: HttpResult | undefined;
      const loopbackResult = await new Promise<HttpResult>((resolve, reject) => {
        const req1 = httpRequest(
          {
            host: "127.0.0.1",
            port,
            path,
            method: "POST",
            headers: {
              host: `127.0.0.1:${port}`,
              authorization: `Bearer ${apiToken}`,
              "content-type": "application/json",
              "idempotency-key": sharedKey,
              "content-length": String(Buffer.byteLength(loopbackPayload)),
            },
            agent: false,
          },
          (res) => {
            const chunks: Buffer[] = [];
            res.on("data", (c: Buffer) => chunks.push(c));
            res.on("end", () =>
              resolve({
                status: res.statusCode ?? 0,
                headers: res.headers,
                body: Buffer.concat(chunks).toString("utf8"),
              }),
            );
          },
        );
        req1.on("error", reject);
        req1.write(loopbackPayload.slice(0, splitAt));
        setTimeout(() => {
          void (async () => {
            try {
              udsResult = await sendHttp(uds, path, {
                method: "POST",
                headers: { "Aquarium-Actor": "user", "Idempotency-Key": sharedKey },
                body: udsContradictingBody,
              });
              req1.end(loopbackPayload.slice(splitAt));
            } catch (error) {
              req1.destroy();
              reject(error);
            }
          })();
        }, 40);
      });
      if (udsResult === undefined) throw new Error("UDS probe did not complete");
      return { udsResult, loopbackResult };
    };

    // 1a. UDS revise free-key slow contradicting request never reserves inFlightKeys:
    //     while the UDS contradicting body is paused mid-stream, an authorized loopback
    //     request with the same key completes cleanly (200, not 409).
    const freeReviseKey = "b2-free-slow-revise-key";
    const slowReviseBody = JSON.stringify({
      noChange: true,
      reason: "Slow UDS contradicting",
      as: "sender",
      expectedRowVersion: 2,
    });
    const slowReviseSplit = Math.floor(slowReviseBody.length / 2);
    let concurrentReviseRes: HttpResult | undefined;
    const slowUdsRevise = await new Promise<HttpResult>((resolve, reject) => {
      const req = httpRequest(
        {
          socketPath: running.socketPath,
          path: `/api/v1/handoffs/${handoffId}/revise`,
          method: "POST",
          headers: {
            host: "localhost",
            "content-type": "application/json",
            "aquarium-actor": "user",
            "idempotency-key": freeReviseKey,
            "content-length": String(Buffer.byteLength(slowReviseBody)),
          },
          agent: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      req.on("error", reject);
      req.write(slowReviseBody.slice(0, slowReviseSplit));
      setTimeout(() => {
        void (async () => {
          try {
            concurrentReviseRes = await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/revise`, {
              method: "POST",
              bearer: apiToken,
              headers: { "Idempotency-Key": freeReviseKey },
              body: { noChange: true, reason: "Concurrent authorized owner", as: "sender", expectedRowVersion: 2 },
            });
            req.end(slowReviseBody.slice(slowReviseSplit));
          } catch (error) {
            req.destroy();
            reject(error);
          }
        })();
      }, 40);
    });
    expect(concurrentReviseRes?.status).toBe(200);
    expect(slowUdsRevise.status).toBe(422);
    expect(jsonOf(slowUdsRevise)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // Re-add review note at rowVersion 3 -> 4 so busy-key revise can run cleanly.
    expect(
      (
        await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/review-note`, {
          method: "PUT",
          bearer: apiToken,
          body: { text: "Clarify B2 round 2", as: "recipient", targetRevision: 1, expectedRowVersion: 3 },
        })
      ).status,
    ).toBe(200);

    // 1b. UDS revise busy-key collision: returns 422 CONFIG_INVALID (not 409 IDEMPOTENCY_CONFLICT).
    //     Loopback owner uses ReviseByPath (v2) to satisfy NO_CHANGE_LIMIT after 1a's noChange resolution.
    const reviseBusy = await probeBusyInFlight(
      `/api/v1/handoffs/${handoffId}/revise`,
      "b2-busy-revise-key",
      JSON.stringify({ path: v2, as: "sender", expectedRowVersion: 4 }),
      { noChange: true, reason: "UDS contradicting", as: "sender", expectedRowVersion: 4 },
    );
    expect(reviseBusy.udsResult.status).toBe(422);
    expect(jsonOf(reviseBusy.udsResult)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    expect(reviseBusy.loopbackResult.status).toBe(200);
    expect(jsonOf(reviseBusy.loopbackResult).data).toMatchObject({ revision: 2, rowVersion: 5, replayed: false });

    // Transition handoff to terminal (accept -> rowVersion 6) and request deletion (rowVersion 7).
    expect(
      (
        await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/accept`, {
          method: "POST",
          bearer: apiToken,
          body: { as: "recipient", expectedRevision: 2, expectedRowVersion: 5 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/deletion-request`, {
          method: "POST",
          bearer: apiToken,
          body: { as: "recipient", expectedRowVersion: 6 },
        })
      ).status,
    ).toBe(200);

    // 2. UDS deletion-approve free-key: slow contradicting request paused mid-body never reserves
    //    inFlightKeys, so a concurrent authorized request does not see 409 and completes cleanly.
    const freeKey = "b2-free-deletion-key";
    const slowDeleteBody = JSON.stringify({ as: "sender", confirm: true, expectedRowVersion: 7 });
    const slowDeleteSplit = Math.floor(slowDeleteBody.length / 2);
    let busyCheckDuringFree: HttpResult | undefined;
    const slowUdsDelete = await new Promise<HttpResult>((resolve, reject) => {
      const req = httpRequest(
        {
          socketPath: running.socketPath,
          path: `/api/v1/handoffs/${handoffId}/deletion-approve`,
          method: "POST",
          headers: {
            host: "localhost",
            "content-type": "application/json",
            "aquarium-actor": "user",
            "idempotency-key": freeKey,
            "content-length": String(Buffer.byteLength(slowDeleteBody)),
          },
          agent: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      req.on("error", reject);
      req.write(slowDeleteBody.slice(0, slowDeleteSplit));
      setTimeout(() => {
        void (async () => {
          try {
            // Confirm `freeKey` was NOT reserved by the slow UDS contradicting request:
            // sending a loopback request with wrong confirm gets 422 CONFIRMATION_REQUIRED (not 409).
            busyCheckDuringFree = await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/deletion-approve`, {
              method: "POST",
              bearer: apiToken,
              headers: { "Idempotency-Key": freeKey },
              body: { asUser: true, confirm: false, expectedRowVersion: 7 },
            });
            req.end(slowDeleteBody.slice(slowDeleteSplit));
          } catch (error) {
            req.destroy();
            reject(error);
          }
        })();
      }, 40);
    });
    expect(busyCheckDuringFree?.status).toBe(422);
    expect(jsonOf(busyCheckDuringFree as HttpResult)).toMatchObject({
      ok: false,
      error: { code: "CONFIRMATION_REQUIRED" },
    });
    expect(slowUdsDelete.status).toBe(422);
    expect(jsonOf(slowUdsDelete)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // 3. UDS deletion-approve busy-key collision: while loopback holds `freeKey` in flight,
    //    contradicting UDS request returns 422 CONFIG_INVALID (not 409 IDEMPOTENCY_CONFLICT),
    //    and loopback owner completes cleanly with 200.
    const deletionBusy = await probeBusyInFlight(
      `/api/v1/handoffs/${handoffId}/deletion-approve`,
      freeKey,
      JSON.stringify({ asUser: true, confirm: true, expectedRowVersion: 7 }),
      { as: "sender", confirm: true, expectedRowVersion: 7 },
    );
    expect(deletionBusy.udsResult.status).toBe(422);
    expect(jsonOf(deletionBusy.udsResult)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    expect(deletionBusy.loopbackResult.status).toBe(200);
  });

  it("reserves inFlightKeys before awaiting body on ordinary UDS deletion-approve without Aquarium-Actor: user (R3-2)", async () => {
    const { port, apiToken, running, handoffId } = await startFixture();
    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };

    // Transition handoff to terminal (accept -> rowVersion 2) and request deletion (rowVersion 3).
    expect(
      (
        await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/accept`, {
          method: "POST",
          bearer: apiToken,
          body: { as: "recipient", expectedRevision: 1, expectedRowVersion: 1 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/deletion-request`, {
          method: "POST",
          bearer: apiToken,
          body: { as: "recipient", expectedRowVersion: 2 },
        })
      ).status,
    ).toBe(200);

    const sharedKey = "r3-uds-early-flight-key";
    const fullBody = JSON.stringify({ asUser: true, confirm: true, expectedRowVersion: 3 });
    const splitAt = Math.floor(fullBody.length / 2);
    let duplicateRes: HttpResult | undefined;
    const firstRes = await new Promise<HttpResult>((resolve, reject) => {
      const req = httpRequest(
        {
          socketPath: running.socketPath,
          path: `/api/v1/handoffs/${handoffId}/deletion-approve`,
          method: "POST",
          headers: {
            host: "localhost",
            "content-type": "application/json",
            "idempotency-key": sharedKey,
            "content-length": String(Buffer.byteLength(fullBody)),
          },
          agent: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c: Buffer) => chunks.push(c));
          res.on("end", () =>
            resolve({
              status: res.statusCode ?? 0,
              headers: res.headers,
              body: Buffer.concat(chunks).toString("utf8"),
            }),
          );
        },
      );
      req.on("error", reject);
      req.write(fullBody.slice(0, splitAt));
      setTimeout(() => {
        void (async () => {
          try {
            duplicateRes = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/deletion-approve`, {
              method: "POST",
              headers: { "Idempotency-Key": sharedKey },
              body: { asUser: true, confirm: true, expectedRowVersion: 3 },
            });
            req.end(fullBody.slice(splitAt));
          } catch (error) {
            req.destroy();
            reject(error);
          }
        })();
      }, 40);
    });

    expect(duplicateRes?.status).toBe(409);
    expect(jsonOf(duplicateRes as HttpResult)).toMatchObject({ ok: false, error: { code: "IDEMPOTENCY_CONFLICT" } });
    expect(firstRes.status).toBe(200);
  });
});
