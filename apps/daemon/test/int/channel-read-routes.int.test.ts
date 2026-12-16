import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer as createNetServer, createConnection } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  captureChannelBodyText,
  createNodeChannelPorts,
  releaseAcceptedChannelBody,
} from "@sorage/adapters/src/channel-command-ports";
import { createNodeConfigCommandPorts } from "@sorage/adapters/src/config-command-ports";
import { openNodeDaemonDatabase } from "@sorage/adapters/src/daemon-command-ports";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import { createNodeWebSecretStore } from "@sorage/adapters/src/token-store";
import {
  ackMessages,
  addParticipant,
  closeChannel,
  createChannel,
  encodeCursor,
  filterHash,
  initializeInstallation,
  ok,
  postMessage,
  removeParticipant,
  setConfigurationValue,
} from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningDaemon, serveDaemon } from "../../src/runtime";

/**
 * TASK-181 integration tests (SVC-011, amended CHN-010, CHN-011, CHN-013,
 * RDR-001, RDR-002, SVC-009, SVC-010, interfaces-and-operations §43.9):
 * - Full CLI parity across `GET /api/v1/channels`, `GET /api/v1/channels/{channel}`,
 *   and `GET /api/v1/channels/{channel}/messages` (filters, paging, `ui.defaultPageSize`,
 *   URL-encoded names with spaces/slashes/Unicode, UUID lookup, inline/materialized/pending
 *   file-backed bodies, zero Project resolution under CHN-013).
 * - Both UDS (`client`, portless `Host: localhost`) and loopback (`api-token` & `session`)
 *   contexts return identical `data`.
 * - Strict zero-write proof: file inventory, mtimes/sizes/hashes of SQLite DB/WAL/SHM,
 *   Vault, `pending_fs_ops`, `fetch-cache`, and `logs/sorage.log` stay untouched across
 *   healthy reads (with all 11 valid I2 headers and `logging.level: "info"`), 4xx/422
 *   refusals, and read-only admission refusals (`423 SERVICE_PAUSED`, `409 VAULT_INTEGRITY_ERROR`).
 * - Host (`421`), Auth (`401`), and invalid/duplicate I2 (`422 CONFIG_INVALID`) refused
 *   BEFORE storage lookup with zero log writes.
 * - `405 METHOD_NOT_ALLOWED` (`Allow: GET`) on non-GET methods and `404 NOT_FOUND` on
 *   all unlisted Channel write/wait/ack/participant/close routes.
 */

interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const toolchainSh = join(repoRoot, "scripts/toolchain.sh");
const cliEntry = join(repoRoot, "apps/cli/src/main.ts");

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

function shortTempHome(prefix = "sr181-"): string {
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
    bearer?: string | undefined;
    body?: unknown;
    headers?: Record<string, string | string[]>;
  } = {},
): Promise<HttpResult> {
  const payload = init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const headers: Record<string, string | string[]> = {
    host: init.host ?? ("socketPath" in target ? "localhost" : `127.0.0.1:${target.port}`),
    ...(init.bearer !== undefined ? { authorization: `Bearer ${init.bearer}` } : {}),
    ...(payload !== undefined
      ? { "content-type": "application/json", "content-length": String(Buffer.byteLength(payload)) }
      : {}),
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

function runCliJson(home: string, args: string[]): Record<string, unknown> {
  const result = spawnSync("/bin/sh", [toolchainSh, "bun", cliEntry, ...args, "--json"], {
    cwd: repoRoot,
    env: { ...process.env, SORAGE_HOME: home },
    encoding: "utf8",
  });
  expect(result.status, `CLI ${args.join(" ")} stderr=${result.stderr}`).toBe(0);
  return JSON.parse(result.stdout) as Record<string, unknown>;
}

interface TreeDigestEntry {
  readonly relPath: string;
  readonly size: number;
  readonly mtimeMs: number;
  readonly sha256: string;
}

function snapshotTree(rootDir: string, prefix = ""): TreeDigestEntry[] {
  if (!existsSync(rootDir)) return [];
  const entries: TreeDigestEntry[] = [];
  for (const name of readdirSync(rootDir).sort()) {
    const full = join(rootDir, name);
    const relPath = prefix === "" ? name : `${prefix}/${name}`;
    const st = statSync(full);
    if (st.isDirectory()) {
      entries.push(...snapshotTree(full, relPath));
    } else if (st.isFile()) {
      entries.push({
        relPath,
        size: st.size,
        mtimeMs: st.mtimeMs,
        sha256: createHash("sha256").update(readFileSync(full)).digest("hex"),
      });
    }
  }
  return entries;
}

const VALID_ALL_11_HEADERS: Record<string, string> = {
  "Aquarium-Client": "gul-ch181/0.1.7",
  "Aquarium-Actor": "user",
  "Aquarium-Actor-Via": "gul-cockpit",
  "Aquarium-Principal-Ref": "local:ch181sentinel0123456789",
  "Aquarium-Request-Id": "aqreq_ch181_0123456789",
  "Aquarium-Origin": "remote",
  "Aquarium-Shell-Origin": "https://gul.ch181.local:8443",
  "Aquarium-Auth-Strength": "step-up",
  "Aquarium-Step-Up-At": "2026-12-17T08:15:00Z",
  "Aquarium-Passive-Read": "1",
  "Aquarium-Context": "aq:sorage:channel:ch181-ctx-1",
};

async function startChannelFixture(options: { logLevel?: "info" | "warn" } = {}) {
  const home = shortTempHome();
  process.env.SORAGE_HOME = home;
  const port = await freePort();
  const init = initializeInstallation(createNodeInitPorts(), {
    vaultPath: join(home, "vault"),
    serverPort: port,
  });
  expect(init.ok).toBe(true);
  if (options.logLevel !== undefined) {
    expect(
      setConfigurationValue(createNodeConfigCommandPorts(), {
        key: "logging.level",
        rawValue: options.logLevel,
        asUser: true,
      }).ok,
    ).toBe(true);
  }
  const apiToken = readFileSync(join(home, "state", "api-token"), "utf8").trim();

  // Seed Channels, participants, and messages (including tied timestamps, special names,
  // inline bodies, materialized >64 KiB file-backed body, and unactivated pending file-backed body).
  let tick = Date.parse("2026-12-17T08:00:00.000Z");
  const fixedClock = { now: () => new Date(tick) };
  const ports = createNodeChannelPorts({ clock: fixedClock });
  const cAlpha = createChannel(ports, { name: "team alpha", title: "Alpha Team", main: "co" });
  expect(cAlpha.ok).toBe(true);
  if (!cAlpha.ok) throw new Error(cAlpha.error.message);

  // Second channel shares the EXACT same createdAt timestamp as cAlpha to verify id DESC tie-breaking.
  const cSlash = createChannel(ports, { name: "org/sub", title: "Slash Channel", main: "lead" });
  expect(cSlash.ok).toBe(true);
  if (!cSlash.ok) throw new Error(cSlash.error.message);

  tick += 1000;
  const cUnicode = createChannel(ports, { name: "채널-하나", main: "main" });
  expect(cUnicode.ok).toBe(true);
  if (!cUnicode.ok) throw new Error(cUnicode.error.message);

  tick += 1000;
  const cClosed = createChannel(ports, { name: "closed-chan", title: "Closed Work", main: "co" });
  expect(cClosed.ok).toBe(true);
  if (!cClosed.ok) throw new Error(cClosed.error.message);
  expect(closeChannel(ports, { channelRef: cClosed.value.channel.id }).ok).toBe(true);

  // Add participants to cAlpha: w1 (worker), j1 (judge), wRemoved (removed worker).
  expect(addParticipant(ports, { channelRef: cAlpha.value.channel.id, handle: "w1", role: "worker" }).ok).toBe(true);
  expect(addParticipant(ports, { channelRef: cAlpha.value.channel.id, handle: "j1", role: "judge" }).ok).toBe(true);
  expect(addParticipant(ports, { channelRef: cAlpha.value.channel.id, handle: "wRemoved", role: "worker" }).ok).toBe(
    true,
  );

  const postText = (
    from: string,
    kind: "report" | "question" | "relay_request",
    text: string,
    extra: { to?: string; ref?: string } = {},
  ) => {
    tick += 1000;
    const cap = captureChannelBodyText(text, {
      maxBytes: ports.maxBytes,
      stateDir: ports.stateDir,
      spoolId: `sp-${String(tick)}`,
    });
    expect(cap.ok).toBe(true);
    if (!cap.ok) throw new Error(cap.error.message);
    try {
      const posted = postMessage(ports, {
        channelRef: cAlpha.value.channel.id,
        from,
        kind,
        ...extra,
        accepted: cap.value,
      });
      expect(posted.ok).toBe(true);
      if (!posted.ok) throw new Error(posted.error.message);
      return posted.value.message;
    } finally {
      releaseAcceptedChannelBody(cap.value);
    }
  };

  // seq 1: inline report from w1 (will be handled with note)
  postText("w1", "report", "\uFEFFFirst report\r\nwith BOM and CRLF", { ref: "TASK-181-seq1" });
  // seq 2: inline question from j1 (unhandled)
  postText("j1", "question", "Need clarification on <script>alert(1)</script>");
  // seq 3: inline relay_request from w1 to j1 (unhandled)
  postText("w1", "relay_request", "Please check relay body", { to: "j1", ref: "TASK-181-relay" });
  // seq 4: materialized file-backed (>64 KiB) report from w1 (unhandled)
  const largeMaterializedBody = `LARGE-MAT:${"A".repeat(70_000)}:END`;
  postText("w1", "report", largeMaterializedBody, { ref: "TASK-181-large" });

  // Ack seq 1 with note.
  expect(ackMessages(ports, { channelRef: cAlpha.value.channel.id, seqs: [1], note: "Reviewed seq 1" }).ok).toBe(true);

  // Create an unactivated file-backed message (seq 5) by simulating a paused post-commit activation
  // so SQLite has a real `materialized = 0` content record + `pending_fs_ops` activate intent + staged file.
  const originalActivate = ports.staging.activateContent;
  ports.staging.activateContent = () => ok({ status: "paused" as const });
  try {
    const largePendingBody = `LARGE-PEND:${"P".repeat(70_000)}:END`;
    const pendingPosted = postText("w1", "report", largePendingBody, { ref: "TASK-181-pending" });
    expect(pendingPosted.bodyPending).toBe(true);
    expect(pendingPosted.body).toBeNull();
    expect(pendingPosted.bodyPath).toBeNull();
  } finally {
    ports.staging.activateContent = originalActivate;
  }

  expect(removeParticipant(ports, { channelRef: cAlpha.value.channel.id, handle: "wRemoved" }).ok).toBe(true);
  ports.close();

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

  return {
    home,
    port,
    apiToken,
    sessionToken,
    running,
    channels: {
      alpha: cAlpha.value.channel,
      slash: cSlash.value.channel,
      unicode: cUnicode.value.channel,
      closed: cClosed.value.channel,
    },
    largeMaterializedBody,
  };
}

describe("Zero-write read-only Channel HTTP routes parity (SVC-011, CHN-010, CHN-013)", () => {
  it("matches CLI channel list, show, and messages across UDS and loopback with paging, filters, URL decoding, and ui.defaultPageSize", async () => {
    const fixture = await startChannelFixture();
    const uds = { socketPath: fixture.running.socketPath };
    const loopback = { host: "127.0.0.1", port: fixture.port };

    // 1. GET /api/v1/channels matches CLI `sorage channel list --json` (zero Projects registered, CHN-013).
    const cliListAll = runCliJson(fixture.home, ["channel", "list"]).data as { items: Array<{ id: string }> };
    const httpListUds = await sendHttp(uds, "/api/v1/channels");
    const httpListApi = await sendHttp(loopback, "/api/v1/channels", { bearer: fixture.apiToken });
    const httpListSession = await sendHttp(loopback, "/api/v1/channels", { bearer: fixture.sessionToken });
    expect(httpListUds.status).toBe(200);
    expect(httpListApi.status).toBe(200);
    expect(httpListSession.status).toBe(200);
    expect(jsonOf(httpListUds).data).toEqual({ items: cliListAll.items, nextCursor: null });
    expect(jsonOf(httpListApi).data).toEqual(jsonOf(httpListUds).data);
    expect(jsonOf(httpListSession).data).toEqual(jsonOf(httpListUds).data);

    // State filter parity (`open`, `closed`, `all`).
    for (const state of ["open", "closed", "all"] as const) {
      const cliState = runCliJson(fixture.home, ["channel", "list", "--state", state]).data as { items: unknown[] };
      const httpState = await sendHttp(uds, `/api/v1/channels?state=${state}`);
      expect(httpState.status, state).toBe(200);
      expect(jsonOf(httpState).data, state).toEqual({ items: cliState.items, nextCursor: null });
    }

    // Cursor pagination with limit=2 across all 4 channels (including tied timestamps alpha & slash).
    const p1 = jsonOf(await sendHttp(uds, "/api/v1/channels?limit=2")).data as {
      items: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(p1.items).toHaveLength(2);
    expect(p1.nextCursor).toEqual(expect.any(String));
    const cursor1 = p1.nextCursor ?? "";

    const p2 = jsonOf(await sendHttp(uds, `/api/v1/channels?limit=2&cursor=${encodeURIComponent(cursor1)}`)).data as {
      items: Array<{ id: string }>;
      nextCursor: string | null;
    };
    expect(p2.items).toHaveLength(2);
    expect(p2.nextCursor).toBeNull();
    expect([...p1.items, ...p2.items]).toEqual(cliListAll.items);

    // Cursor state-filter mismatch, tampered cursor, empty cursor, and foreign installation cursor -> 422 CURSOR_INVALID.
    const stateMismatch = await sendHttp(uds, `/api/v1/channels?state=open&cursor=${encodeURIComponent(cursor1)}`);
    expect(stateMismatch.status).toBe(422);
    expect(jsonOf(stateMismatch)).toMatchObject({ ok: false, error: { code: "CURSOR_INVALID" } });

    const foreignCursor = encodeCursor({
      filterHash: filterHash({ namespace: "channels", installationId: "other-install", state: "all" }),
      lastSortKey: JSON.stringify([fixture.channels.alpha.createdAt, fixture.channels.alpha.id]),
      limit: 2,
    });
    for (const badCursor of ["", "not-valid", `${p1.nextCursor}x`, foreignCursor]) {
      const res = await sendHttp(uds, `/api/v1/channels?cursor=${encodeURIComponent(badCursor)}`);
      expect(res.status, badCursor).toBe(422);
      expect(jsonOf(res), badCursor).toMatchObject({ ok: false, error: { code: "CURSOR_INVALID" } });
    }

    // Invalid query params on /channels -> 422 CHN_INVALID_INPUT.
    for (const badPath of [
      "/api/v1/channels?unknown=1",
      "/api/v1/channels?state=open&state=closed",
      "/api/v1/channels?limit=0",
      "/api/v1/channels?limit=201",
      "/api/v1/channels?limit=-1",
      "/api/v1/channels?limit=1.5",
      "/api/v1/channels?state=invalid",
    ]) {
      const res = await sendHttp(uds, badPath);
      expect(res.status, badPath).toBe(422);
      expect(jsonOf(res), badPath).toMatchObject({ ok: false, error: { code: "CHN_INVALID_INPUT" } });
    }

    // 2. GET /api/v1/channels/{channel}: URL-decoded names (space, slash, Unicode) and UUID parity with CLI `channel show`.
    for (const ref of [
      fixture.channels.alpha.id,
      fixture.channels.alpha.name,
      fixture.channels.slash.name,
      fixture.channels.unicode.name,
      fixture.channels.closed.name,
    ]) {
      const cliShow = runCliJson(fixture.home, ["channel", "show", ref]).data;
      const encoded = encodeURIComponent(ref);
      const httpShowUds = await sendHttp(uds, `/api/v1/channels/${encoded}`);
      const httpShowLoopback = await sendHttp(loopback, `/api/v1/channels/${encoded}`, { bearer: fixture.apiToken });
      expect(httpShowUds.status, ref).toBe(200);
      expect(httpShowLoopback.status, ref).toBe(200);
      expect(jsonOf(httpShowUds).data, ref).toEqual(cliShow);
      expect(jsonOf(httpShowLoopback).data, ref).toEqual(cliShow);
    }

    // Unknown channel -> 404 CHN_NOT_FOUND; any query param on show -> 422 CHN_INVALID_INPUT.
    const missingChan = await sendHttp(uds, "/api/v1/channels/does-not-exist");
    expect(missingChan.status).toBe(404);
    expect(jsonOf(missingChan)).toMatchObject({ ok: false, error: { code: "CHN_NOT_FOUND" } });
    const badShowQuery = await sendHttp(uds, `/api/v1/channels/${fixture.channels.alpha.id}?state=open`);
    expect(badShowQuery.status).toBe(422);
    expect(jsonOf(badShowQuery)).toMatchObject({ ok: false, error: { code: "CHN_INVALID_INPUT" } });

    // 3. GET /api/v1/channels/{channel}/messages: full CLI parity (unhandled default, all, after, from, kind, limit, file-backed & pending).
    const alphaEncoded = encodeURIComponent(fixture.channels.alpha.name);
    const cliUnread = runCliJson(fixture.home, ["channel", "messages", fixture.channels.alpha.name]).data as {
      items: Array<{ seq: number; body: string | null; bodyPath: string | null; bodyPending: boolean }>;
    };
    const httpUnread = await sendHttp(uds, `/api/v1/channels/${alphaEncoded}/messages`);
    expect(httpUnread.status).toBe(200);
    expect(jsonOf(httpUnread).data).toEqual(cliUnread);
    // Verify seq 2 (inline), seq 3 (relay), seq 4 (materialized file-backed), seq 5 (pending file-backed).
    expect(cliUnread.items.map((item) => item.seq)).toEqual([2, 3, 4, 5]);
    const seq4 = cliUnread.items.find((item) => item.seq === 4);
    expect(seq4?.body).toBe(fixture.largeMaterializedBody);
    expect(seq4?.bodyPath).toContain(join(fixture.home, "vault"));
    expect(seq4?.bodyPending).toBe(false);
    const seq5 = cliUnread.items.find((item) => item.seq === 5);
    expect(seq5?.body).toBeNull();
    expect(seq5?.bodyPath).toBeNull();
    expect(seq5?.bodyPending).toBe(true);

    // Explicit `all=false` matches default unhandled; `all=true` includes handled seq 1 with handleNote.
    expect(jsonOf(await sendHttp(uds, `/api/v1/channels/${alphaEncoded}/messages?all=false`)).data).toEqual(cliUnread);
    const cliAll = runCliJson(fixture.home, ["channel", "messages", fixture.channels.alpha.name, "--all"]).data;
    const httpAll = await sendHttp(uds, `/api/v1/channels/${fixture.channels.alpha.id}/messages?all=true`);
    expect(httpAll.status).toBe(200);
    expect(jsonOf(httpAll).data).toEqual(cliAll);

    // Filters: after, from, kind, limit combinations match CLI verbatim.
    const filterCases: Array<{ qs: string; cli: string[] }> = [
      { qs: "after=2&limit=2", cli: ["--after", "2", "--limit", "2"] },
      {
        qs: "all=true&after=0&from=w1&kind=report",
        cli: ["--all", "--after", "0", "--from", "w1", "--kind", "report"],
      },
      { qs: "from=j1&kind=question", cli: ["--from", "j1", "--kind", "question"] },
      { qs: "kind=relay_request", cli: ["--kind", "relay_request"] },
    ];
    for (const tc of filterCases) {
      const cliOut = runCliJson(fixture.home, ["channel", "messages", fixture.channels.alpha.id, ...tc.cli]).data;
      const httpOut = await sendHttp(uds, `/api/v1/channels/${fixture.channels.alpha.id}/messages?${tc.qs}`);
      expect(httpOut.status, tc.qs).toBe(200);
      expect(jsonOf(httpOut).data, tc.qs).toEqual(cliOut);
    }

    // Unknown or removed `--from` fails 404 CHN_PARTICIPANT_NOT_FOUND; missing channel fails 404 CHN_NOT_FOUND.
    for (const handle of ["nobody", "wRemoved"]) {
      const res = await sendHttp(uds, `/api/v1/channels/${alphaEncoded}/messages?from=${handle}`);
      expect(res.status, handle).toBe(404);
      expect(jsonOf(res), handle).toMatchObject({ ok: false, error: { code: "CHN_PARTICIPANT_NOT_FOUND" } });
    }
    const missingMsgChan = await sendHttp(uds, "/api/v1/channels/missing-chan/messages");
    expect(missingMsgChan.status).toBe(404);
    expect(jsonOf(missingMsgChan)).toMatchObject({ ok: false, error: { code: "CHN_NOT_FOUND" } });

    // Omitted `limit` on /messages defaults to configured `ui.defaultPageSize` (§43.9, SVC-011),
    // while explicit `limit` overrides it and `GET /api/v1/channels` keeps default 50.
    const cfgRes = await sendHttp(loopback, "/api/v1/config", { bearer: fixture.apiToken });
    expect(cfgRes.status).toBe(200);
    const cfgEtag = String(cfgRes.headers.etag ?? "");
    const setPageSize = await sendHttp(loopback, "/api/v1/config", {
      method: "PUT",
      bearer: fixture.apiToken,
      headers: { "if-match": cfgEtag },
      body: { key: "ui.defaultPageSize", value: "10" },
    });
    expect(setPageSize.status).toBe(200);

    // Seed a channel with 12 unhandled messages to prove omitted `limit` honors `ui.defaultPageSize: 10`.
    const bulkPorts = createNodeChannelPorts();
    try {
      const bulkChan = createChannel(bulkPorts, { name: "bulk-page-chan", main: "co" });
      expect(bulkChan.ok).toBe(true);
      if (!bulkChan.ok) throw new Error(bulkChan.error.message);
      expect(
        addParticipant(bulkPorts, { channelRef: bulkChan.value.channel.id, handle: "w1", role: "worker" }).ok,
      ).toBe(true);
      for (let i = 1; i <= 12; i += 1) {
        const cap = captureChannelBodyText(`bulk msg ${String(i)}`, {
          maxBytes: bulkPorts.maxBytes,
          stateDir: bulkPorts.stateDir,
          spoolId: `bulk-${String(i)}`,
        });
        expect(cap.ok).toBe(true);
        if (!cap.ok) throw new Error(cap.error.message);
        try {
          expect(
            postMessage(bulkPorts, {
              channelRef: bulkChan.value.channel.id,
              from: "w1",
              kind: "report",
              accepted: cap.value,
            }).ok,
          ).toBe(true);
        } finally {
          releaseAcceptedChannelBody(cap.value);
        }
      }
    } finally {
      bulkPorts.close();
    }

    const cliBulkDefault = runCliJson(fixture.home, ["channel", "messages", "bulk-page-chan"]).data as {
      items: Array<{ seq: number }>;
    };
    const defaultPaged = await sendHttp(uds, "/api/v1/channels/bulk-page-chan/messages");
    expect(defaultPaged.status).toBe(200);
    expect(jsonOf(defaultPaged).data).toEqual(cliBulkDefault);
    expect((jsonOf(defaultPaged).data as { items: Array<{ seq: number }> }).items.map((item) => item.seq)).toEqual([
      1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
    ]);

    // Sequence continuation via `after=10` returns the remaining 2 messages.
    const nextBulk = await sendHttp(uds, "/api/v1/channels/bulk-page-chan/messages?after=10");
    expect(nextBulk.status).toBe(200);
    expect((jsonOf(nextBulk).data as { items: Array<{ seq: number }> }).items.map((item) => item.seq)).toEqual([
      11, 12,
    ]);

    // Explicit `limit=12` overrides `ui.defaultPageSize: 10`.
    const explicitLimit = await sendHttp(uds, "/api/v1/channels/bulk-page-chan/messages?limit=12");
    expect(explicitLimit.status).toBe(200);
    expect((jsonOf(explicitLimit).data as { items: Array<{ seq: number }> }).items).toHaveLength(12);

    // Invalid/unknown/duplicate query params on /messages -> 422 CHN_INVALID_INPUT.
    for (const badQs of [
      "wait=true",
      "cursor=abc",
      "to=j1",
      "ref=TASK-181",
      "unhandled=true",
      "all=1",
      "all=true&all=false",
      "after=-1",
      "after=1.5",
      "kind=unknown",
      "limit=0",
      "limit=201",
      "from=",
    ]) {
      const res = await sendHttp(uds, `/api/v1/channels/${alphaEncoded}/messages?${badQs}`);
      expect(res.status, badQs).toBe(422);
      expect(jsonOf(res), badQs).toMatchObject({ ok: false, error: { code: "CHN_INVALID_INPUT" } });
    }
  });
});

describe("Strict zero-write invariant, I2 suppression, precedence, and method/route exclusion (RDR-001, RDR-002, SVC-009, SVC-010, SVC-011)", () => {
  it("writes nothing to SQLite, WAL, SHM, Vault, fetch-cache, or logs/sorage.log under logging.level=info and valid/invalid I2 headers", async () => {
    const fixture = await startChannelFixture({ logLevel: "info" });
    const uds = { socketPath: fixture.running.socketPath };
    const loopback = { host: "127.0.0.1", port: fixture.port };
    const alphaEncoded = encodeURIComponent(fixture.channels.alpha.name);
    const logPath = join(fixture.home, "logs", "sorage.log");

    // Remove logs/sorage.log created by the fixture's initial POST /api/v1/session call
    // so we prove zero creation and zero writes across all Channel reads & refusals.
    if (existsSync(logPath)) rmSync(logPath, { force: true });
    expect(existsSync(logPath)).toBe(false);

    // Plant expired fetch-cache file alongside the already-pending seq 5 activation intent in SQLite & vault/staging.
    const fetchCacheDir = join(fixture.home, "state", "fetch-cache");
    const cachedFile = join(fetchCacheDir, "ch181-expired.txt");
    mkdirSync(fetchCacheDir, { recursive: true });
    writeFileSync(cachedFile, "expired cached bytes\n", "utf8");
    const expiredAt = new Date("2020-01-01T00:00:00.000Z");
    utimesSync(cachedFile, expiredAt, expiredAt);

    // Capture full pre-read snapshots of state/, vault/, logs/, and pending_fs_ops/events counts.
    const stateBefore = snapshotTree(join(fixture.home, "state"));
    const vaultBefore = snapshotTree(join(fixture.home, "vault"));
    const logsBefore = snapshotTree(join(fixture.home, "logs"));

    // 1. Healthy reads with ALL 11 valid I2 headers across UDS and loopback.
    for (const path of [
      "/api/v1/channels",
      `/api/v1/channels/${alphaEncoded}`,
      `/api/v1/channels/${alphaEncoded}/messages?all=true`,
    ]) {
      const udsOk = await sendHttp(uds, path, { headers: VALID_ALL_11_HEADERS });
      expect(udsOk.status, `uds ${path}`).toBe(200);
      expect(udsOk.body).not.toContain("ch181sentinel");
      expect(udsOk.body).not.toContain("aqreq_ch181");
      expect(udsOk.body).not.toContain("ch181-ctx-1");

      const loopbackOk = await sendHttp(loopback, path, { bearer: fixture.apiToken, headers: VALID_ALL_11_HEADERS });
      expect(loopbackOk.status, `loopback ${path}`).toBe(200);
    }

    // 2. Host (421), Auth (401), and I2 (422 CONFIG_INVALID) precedence BEFORE query validation & lookup.
    const badI2 = { "Aquarium-Step-Up-At": "2026-12-17T08:15:00Z" };
    for (const path of [
      "/api/v1/channels?bogus=1",
      "/api/v1/channels/missing-chan?bogus=1",
      "/api/v1/channels/missing-chan/messages?bogus=1",
    ]) {
      // Host 421 wins over Auth & I2.
      expect((await sendHttp(uds, path, { host: `localhost:${fixture.port}`, headers: badI2 })).status, path).toBe(421);
      expect((await sendHttp(loopback, path, { host: "evil.example", headers: badI2 })).status, path).toBe(421);

      // Auth 401 wins over I2 on loopback.
      expect((await sendHttp(loopback, path, { headers: badI2 })).status, path).toBe(401);
      expect((await sendHttp(loopback, path, { bearer: "invalid", headers: badI2 })).status, path).toBe(401);

      // Invalid/unpaired I2 -> 422 CONFIG_INVALID BEFORE query validation (CHN_INVALID_INPUT) and lookup (CHN_NOT_FOUND)!
      const i2Refused = await sendHttp(uds, path, { headers: badI2 });
      expect(i2Refused.status, path).toBe(422);
      expect(jsonOf(i2Refused), path).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

      const i2Dup = await sendRawUdsHttp(
        fixture.running.socketPath,
        `GET ${path} HTTP/1.1\r\nHost: localhost\r\nAquarium-Origin: local\r\nAquarium-Origin: remote\r\nConnection: close\r\n\r\n`,
      );
      expect(i2Dup.status, `dup ${path}`).toBe(422);
      expect(jsonOf(i2Dup), `dup ${path}`).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    }

    // 3. Domain refusals (404 CHN_NOT_FOUND, 422 CHN_INVALID_INPUT, 422 CURSOR_INVALID) write nothing.
    expect((await sendHttp(uds, "/api/v1/channels/nope")).status).toBe(404);
    expect((await sendHttp(uds, "/api/v1/channels?cursor=bad")).status).toBe(422);
    expect((await sendHttp(uds, `/api/v1/channels/${alphaEncoded}/messages?wait=true`)).status).toBe(422);

    // Assert ZERO file mutations across state/, vault/, and logs/.
    expect(existsSync(logPath)).toBe(false);
    expect(snapshotTree(join(fixture.home, "state"))).toEqual(stateBefore);
    expect(snapshotTree(join(fixture.home, "vault"))).toEqual(vaultBefore);
    expect(snapshotTree(join(fixture.home, "logs"))).toEqual(logsBefore);

    // 4. RDR-002 read-only admission refusals (live vault-move.lock -> 423 SERVICE_PAUSED, corrupt marker -> 409 VAULT_INTEGRITY_ERROR).
    const moveLockPath = join(fixture.home, "run", "vault-move.lock");
    writeFileSync(
      moveLockPath,
      `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), hostname: "test-host" })}\n`,
      "utf8",
    );
    try {
      const paused = await sendHttp(uds, "/api/v1/channels");
      expect(paused.status).toBe(423);
      expect(jsonOf(paused)).toMatchObject({ ok: false, error: { code: "SERVICE_PAUSED" } });
    } finally {
      rmSync(moveLockPath, { force: true });
    }

    const markerPath = join(fixture.home, "vault", ".sorage-vault.json");
    const originalMarker = readFileSync(markerPath, "utf8");
    writeFileSync(markerPath, "{corrupt", "utf8");
    try {
      const corrupt = await sendHttp(uds, `/api/v1/channels/${alphaEncoded}/messages`);
      expect(corrupt.status).toBe(409);
      expect(jsonOf(corrupt)).toMatchObject({ ok: false, error: { code: "VAULT_INTEGRITY_ERROR" } });
    } finally {
      writeFileSync(markerPath, originalMarker, "utf8");
    }

    // Confirm logs/sorage.log STILL does not exist and pending_fs_ops + fetch-cache are intact.
    expect(existsSync(logPath)).toBe(false);
    expect(existsSync(cachedFile)).toBe(true);
    const db = openNodeDaemonDatabase(join(fixture.home, "state"));
    try {
      const pending = db.prepare("SELECT COUNT(*) AS n FROM pending_fs_ops").get() as { n: number };
      expect(pending.n).toBeGreaterThanOrEqual(1);
    } finally {
      db.close();
    }
  });

  it("refuses non-GET methods with 405 Allow: GET and refuses all unlisted Channel write/wait/ack routes with 404 (CHN-010, SVC-011)", async () => {
    const fixture = await startChannelFixture();
    const uds = { socketPath: fixture.running.socketPath };
    const loopback = { host: "127.0.0.1", port: fixture.port };
    const id = fixture.channels.alpha.id;

    // Non-GET methods on the 3 read-only routes -> 405 METHOD_NOT_ALLOWED with Allow: GET.
    for (const path of ["/api/v1/channels", `/api/v1/channels/${id}`, `/api/v1/channels/${id}/messages`]) {
      for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"] as const) {
        const udsRes = await sendHttp(uds, path, { method });
        expect(udsRes.status, `uds ${method} ${path}`).toBe(405);
        expect(udsRes.headers.allow, `uds allow ${method} ${path}`).toBe("GET");
        if (method !== "HEAD") {
          expect(jsonOf(udsRes)).toMatchObject({ ok: false, error: { code: "METHOD_NOT_ALLOWED" } });
        }

        const loopbackRes = await sendHttp(loopback, path, { method, bearer: fixture.apiToken });
        expect(loopbackRes.status, `loopback ${method} ${path}`).toBe(405);
        expect(loopbackRes.headers.allow, `loopback allow ${method} ${path}`).toBe("GET");
      }
    }

    // Unlisted Channel write/wait/ack/participant/close paths -> 404 NOT_FOUND.
    for (const unlistedPath of [
      `/api/v1/channels/${id}/ack`,
      `/api/v1/channels/${id}/close`,
      `/api/v1/channels/${id}/post`,
      `/api/v1/channels/${id}/participants`,
      `/api/v1/channels/${id}/participants/w1`,
      `/api/v1/channels/${id}/wait`,
      `/api/v1/channels/${id}/messages/wait`,
      `/api/v1/channels/${id}/messages/1/ack`,
    ]) {
      for (const method of ["GET", "POST"] as const) {
        const res = await sendHttp(uds, unlistedPath, { method });
        expect(res.status, `${method} ${unlistedPath}`).toBe(404);
        expect(jsonOf(res)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      }
    }
  });

  it("handles encoded dot Channel names (%2E, %2E%2E) vs 'messages', strict UTF-8 query decoding, and strict cursor timestamp validation (B1, B2, B3)", async () => {
    const fixture = await startChannelFixture({ logLevel: "info" });
    const uds = { socketPath: fixture.running.socketPath };
    const loopback = { host: "127.0.0.1", port: fixture.port };
    const logPath = join(fixture.home, "logs", "sorage.log");
    if (existsSync(logPath)) rmSync(logPath, { force: true });

    // Seed valid Channels named ".", "..", and "messages", plus a real active U+FFFD participant.
    const ports = createNodeChannelPorts();
    const installationId = ports.installationId;
    let dotChanId = "";
    let dotDotChanId = "";
    let messagesChanId = "";
    try {
      const seedChannel = (name: string, msgText: string, extraHandle?: string) => {
        const created = createChannel(ports, { name, main: "co" });
        expect(created.ok, name).toBe(true);
        if (!created.ok) throw new Error(created.error.message);
        const chanId = created.value.channel.id;
        expect(addParticipant(ports, { channelRef: chanId, handle: "w1", role: "worker" }).ok).toBe(true);
        if (extraHandle !== undefined) {
          expect(addParticipant(ports, { channelRef: chanId, handle: extraHandle, role: "worker" }).ok).toBe(true);
        }
        const postOne = (from: string, text: string, spoolSuffix: string) => {
          const cap = captureChannelBodyText(text, {
            maxBytes: ports.maxBytes,
            stateDir: ports.stateDir,
            spoolId: `r2-${spoolSuffix}`,
          });
          expect(cap.ok).toBe(true);
          if (!cap.ok) throw new Error(cap.error.message);
          try {
            expect(
              postMessage(ports, {
                channelRef: chanId,
                from,
                kind: "report",
                accepted: cap.value,
              }).ok,
            ).toBe(true);
          } finally {
            releaseAcceptedChannelBody(cap.value);
          }
        };
        postOne("w1", msgText, `${name}-w1`.replaceAll(".", "dot"));
        if (extraHandle !== undefined) {
          postOne(extraHandle, `from-fffd-in-${name}`, `${name}-fffd`.replaceAll(".", "dot"));
        }
        return chanId;
      };
      dotChanId = seedChannel(".", "body-for-single-dot", "\uFFFD");
      dotDotChanId = seedChannel("..", "body-for-double-dot");
      messagesChanId = seedChannel("messages", "body-for-literal-messages");
    } finally {
      ports.close();
    }

    // B1: Verify %2E, %2E%2E, and literal "messages" on BOTH UDS and loopback without dot-segment collapse.
    for (const [label, target, bearer] of [
      ["uds", uds, undefined],
      ["loopback", loopback, fixture.apiToken],
    ] as const) {
      const showDot = await sendHttp(target, "/api/v1/channels/%2E", { bearer });
      expect(showDot.status, `${label} show %2E`).toBe(200);
      expect((jsonOf(showDot).data as { channel: { id: string; name: string } }).channel).toMatchObject({
        id: dotChanId,
        name: ".",
      });

      const msgDot = await sendHttp(target, "/api/v1/channels/%2E/messages", { bearer });
      expect(msgDot.status, `${label} msg %2E`).toBe(200);
      expect((jsonOf(msgDot).data as { items: Array<{ body: string }> }).items[0]?.body).toBe("body-for-single-dot");

      const showDotDot = await sendHttp(target, "/api/v1/channels/%2E%2E", { bearer });
      expect(showDotDot.status, `${label} show %2E%2E`).toBe(200);
      expect((jsonOf(showDotDot).data as { channel: { id: string; name: string } }).channel).toMatchObject({
        id: dotDotChanId,
        name: "..",
      });

      const msgDotDot = await sendHttp(target, "/api/v1/channels/%2E%2E/messages", { bearer });
      expect(msgDotDot.status, `${label} msg %2E%2E`).toBe(200);
      expect((jsonOf(msgDotDot).data as { items: Array<{ body: string }> }).items.map((item) => item.body)).toEqual([
        "body-for-double-dot",
      ]);

      const showMessages = await sendHttp(target, "/api/v1/channels/messages", { bearer });
      expect(showMessages.status, `${label} show messages`).toBe(200);
      expect((jsonOf(showMessages).data as { channel: { id: string; name: string } }).channel).toMatchObject({
        id: messagesChanId,
        name: "messages",
      });

      const msgMessages = await sendHttp(target, "/api/v1/channels/messages/messages", { bearer });
      expect(msgMessages.status, `${label} msg messages`).toBe(200);
      expect((jsonOf(msgMessages).data as { items: Array<{ body: string }> }).items.map((item) => item.body)).toEqual([
        "body-for-literal-messages",
      ]);

      // Single-decode guard: %252E decodes once to literal "%2E" (not "."), so 404 CHN_NOT_FOUND.
      const doubleEncoded = await sendHttp(target, "/api/v1/channels/%252E", { bearer });
      expect(doubleEncoded.status, `${label} %252E`).toBe(404);
      expect(jsonOf(doubleEncoded)).toMatchObject({ ok: false, error: { code: "CHN_NOT_FOUND" } });

      // Invalid percent-encoding / UTF-8 in {channel} -> 422 CHN_INVALID_INPUT.
      for (const badPath of ["/api/v1/channels/%FF", "/api/v1/channels/%ZZ", "/api/v1/channels/%FF/messages"]) {
        const res = await sendHttp(target, badPath, { bearer });
        expect(res.status, `${label} ${badPath}`).toBe(422);
        expect(jsonOf(res)).toMatchObject({ ok: false, error: { code: "CHN_INVALID_INPUT" } });
      }

      // Raw dot traversal under /api/v1/channels/ and /assets/ cannot escape to sibling routes.
      for (const traversalPath of [
        "/api/v1/channels/%2E%2E/health",
        "/api/v1/channels/%2E/ack",
        "/api/v1/channels/../config",
        "/assets/../api/v1/health",
      ]) {
        const res = await sendHttp(target, traversalPath, { bearer });
        expect(res.status, `${label} ${traversalPath}`).toBe(404);
        expect(jsonOf(res)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      }

      // Non-GET on encoded dot routes still yields 405 Allow: GET.
      for (const dotPath of ["/api/v1/channels/%2E", "/api/v1/channels/%2E%2E/messages"]) {
        const postRes = await sendHttp(target, dotPath, { method: "POST", bearer });
        expect(postRes.status, `${label} POST ${dotPath}`).toBe(405);
        expect(postRes.headers.allow).toBe("GET");
      }
    }

    // B2: Malformed UTF-8 query `?from=%FF` fails 422 CHN_INVALID_INPUT instead of aliasing real U+FFFD handle,
    // while valid UTF-8 `%EF%BF%BD` queries the real active U+FFFD participant cleanly.
    const malformedFrom = await sendHttp(uds, "/api/v1/channels/%2E/messages?from=%FF");
    expect(malformedFrom.status).toBe(422);
    expect(jsonOf(malformedFrom)).toMatchObject({ ok: false, error: { code: "CHN_INVALID_INPUT" } });

    const validFffdFrom = await sendHttp(uds, "/api/v1/channels/%2E/messages?from=%EF%BF%BD");
    expect(validFffdFrom.status).toBe(200);
    expect((jsonOf(validFffdFrom).data as { items: Array<{ from: string; body: string }> }).items).toMatchObject([
      { from: "\uFFFD", body: "from-fffd-in-." },
    ]);

    // B3: Checksum-valid, state- and installation-bound cursor with invalid createdAt -> 422 CURSOR_INVALID (no page-1 repeat).
    const allHash = filterHash({ namespace: "channels", installationId, state: "all" });
    for (const badTs of ["not-a-timestamp", "2026-02-30T00:00:00.000Z", "2026-12-17T08:00:00Z"]) {
      const forgedCursor = encodeCursor({
        filterHash: allHash,
        lastSortKey: JSON.stringify([badTs, dotChanId]),
        limit: 2,
      });
      const res = await sendHttp(uds, `/api/v1/channels?cursor=${encodeURIComponent(forgedCursor)}`);
      expect(res.status, badTs).toBe(422);
      expect(jsonOf(res), badTs).toMatchObject({ ok: false, error: { code: "CURSOR_INVALID" } });
    }

    // Zero-write log suppression still holds across all B1/B2/B3 reads and refusals!
    expect(existsSync(logPath)).toBe(false);
  });
});
