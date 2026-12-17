import { createHash, randomUUID } from "node:crypto";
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
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { join } from "node:path";
import {
  captureChannelBodyText,
  createNodeChannelPorts,
  releaseAcceptedChannelBody,
} from "@sorage/adapters/src/channel-command-ports";
import { createNodeConfigCommandPorts } from "@sorage/adapters/src/config-command-ports";
import { openNodeDaemonDatabase } from "@sorage/adapters/src/daemon-command-ports";
import { createNodeSendPorts } from "@sorage/adapters/src/handoff-command-ports";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import { captureMemoBodyText } from "@sorage/adapters/src/memo-body-file";
import { createNodeMemoPorts } from "@sorage/adapters/src/memo-command-ports";
import { createNodeProjectPorts } from "@sorage/adapters/src/project-command-ports";
import { createNodeWebSecretStore } from "@sorage/adapters/src/token-store";
import { createNodeVaultCommandPorts } from "@sorage/adapters/src/vault-command-ports";
import {
  ackMessages,
  addMemo,
  addParticipant,
  addProject,
  appError,
  closeChannel,
  createChannel,
  err,
  initializeInstallation,
  ok,
  postMessage,
  removeParticipant,
  sendHandoffs,
  setConfigurationValue,
  SystemClock,
  USER_ACTOR,
} from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningDaemon, serveDaemon } from "../../src/runtime";

/**
 * TASK-182 live integration tests (`SVC-012`, `SVC-013`, `HND-012`, `HPR-002`,
 * `RDR-001`, `RDR-002`, `SVC-009`, `SVC-010`, interfaces-and-operations §43.9):
 *
 * Part A (`?disposition=attachment` on `GET /api/v1/handoffs/{id}/artifact/content`):
 * - `.md`, `.txt`, and binary `.bin` Artifacts with omitted vs `?disposition=attachment`
 *   across UDS `client` and loopback (`api-token` & `session`), safe filename escaping,
 *   preserved `Content-Type`, `ETag`, `Accept-Ranges`, `Range` (`206`/`416`), `SEC-018`.
 * - `first-fetch` and `read-receipt` settlement preserved (`HND-012`, `HPR-002`) without
 *   `rowVersion` bump; sender fetch settles neither; `416` settles neither.
 * - Strict `422 CONFIG_INVALID` refusal on invalid/empty/uppercase/whitespace/duplicate/
 *   malformed `disposition` BEFORE opening Artifact, BEFORE settlement, BEFORE `drainAtStart`,
 *   and BEFORE storage/Vault lookup, preserving Host `421`, Auth `401`, and I2 `422`
 *   (`Aquarium-Passive-Read: 1`, `Aquarium-Actor: user`) precedence.
 *
 * Part B (Zero-write `GET /api/v1/changes`):
 * - Deterministic stability across consecutive reads (UDS `client`, loopback `api-token`
 *   and `session`) independently of `meta.requestId`, with `epoch === installationId`
 *   and zero content or host-path leakage.
 * - Domain-isolated marker advancement across EVERY Handoff mutation (including pending
 *   Artifact materialization `0 -> 1`, tied-ms first-fetch/read-receipt, comment,
 *   processing, review-note, revise, accept, deletion-request/reject/approve, and
 *   tombstone pin/archive via `LEFT JOIN`), EVERY Memo mutation (including pending
 *   materialization `0 -> 1`, update, done, reopen, dismiss), and EVERY Channel mutation
 *   (create, participant add/remove, post, pending materialization `0 -> 1`, tied-ms ack,
 *   close).
 * - Strict zero-write proof with `logging.level: "info"`, all 11 valid I2 headers, and
 *   unactivated `pending_fs_ops`: zero writes to SQLite DB/WAL/SHM, Vault, fetch-cache,
 *   or `logs/sorage.log`.
 * - Precedence & admission: Host `421`, Auth `401`, I2 `422`, query params `422`, `405`
 *   with `Allow: GET`, `423 SERVICE_PAUSED` under `vault-move.lock`, and `409 VAULT_INTEGRITY_ERROR`
 *   under corrupted Vault marker — all with zero writes.
 */

interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  rawBytes: Buffer;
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

function shortTempHome(prefix = "sr182-"): string {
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
        response.on("end", () => {
          const rawBytes = Buffer.concat(chunks);
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: rawBytes.toString("utf8"),
            rawBytes,
          });
        });
      },
    );
    outgoing.on("error", reject);
    if (payload !== undefined) outgoing.write(payload);
    outgoing.end();
  });
}

function jsonOf(res: { body: string }): Record<string, unknown> {
  return JSON.parse(res.body) as Record<string, unknown>;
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
  "Aquarium-Client": "gul-ch182/0.1.7",
  "Aquarium-Actor": "user",
  "Aquarium-Actor-Via": "gul-cockpit",
  "Aquarium-Principal-Ref": "local:ch182sentinel0123456789",
  "Aquarium-Request-Id": "aqreq_ch182_0123456789",
  "Aquarium-Origin": "remote",
  "Aquarium-Shell-Origin": "https://gul.ch182.local:8443",
  "Aquarium-Auth-Strength": "step-up",
  "Aquarium-Step-Up-At": "2026-12-17T08:45:00Z",
  "Aquarium-Passive-Read": "1",
  "Aquarium-Context": "aq:sorage:changes:ch182-ctx-1",
};

interface ChangesData {
  epoch: string;
  marker: string;
  domains: {
    handoffs: string;
    memos: string;
    channels: string;
  };
}

async function startFixture(options: { logLevel?: "info" | "warn"; seedBeforeStart?: () => void } = {}) {
  const home = shortTempHome();
  process.env.SORAGE_HOME = home;
  const port = await freePort();
  const init = initializeInstallation(createNodeInitPorts(), {
    vaultPath: join(home, "vault"),
    serverPort: port,
  });
  expect(init.ok).toBe(true);
  if (!init.ok) throw new Error(init.error.message);

  if (options.logLevel !== undefined) {
    expect(
      setConfigurationValue(createNodeConfigCommandPorts(), {
        key: "logging.level",
        rawValue: options.logLevel,
        asUser: true,
      }).ok,
    ).toBe(true);
  }

  const senderDir = join(home, "ws-sender");
  const recipientDir = join(home, "ws-recipient");
  mkdirSync(senderDir, { recursive: true });
  mkdirSync(recipientDir, { recursive: true });

  const projectPorts = createNodeProjectPorts();
  let senderProjectId = "";
  let recipientProjectId = "";
  try {
    const pSender = addProject(projectPorts, {
      name: "Sender Project",
      slug: "sender",
      dir: senderDir,
      userHome: home,
      actor: USER_ACTOR,
    });
    const pRecipient = addProject(projectPorts, {
      name: "Recipient Project",
      slug: "recipient",
      dir: recipientDir,
      userHome: home,
      actor: USER_ACTOR,
    });
    expect(pSender.ok).toBe(true);
    expect(pRecipient.ok).toBe(true);
    if (!pSender.ok || !pRecipient.ok) throw new Error("project registration failed");
    senderProjectId = pSender.value.project.id;
    recipientProjectId = pRecipient.value.project.id;
  } finally {
    projectPorts.close();
  }

  options.seedBeforeStart?.();

  const apiToken = readFileSync(join(home, "state", "api-token"), "utf8").trim();
  const running = await serveDaemon({
    scheduleSweep: () => () => {},
    scheduleBackup: () => () => {},
    armSignals: () => {},
  });
  activeDaemons.push(running);

  // Mint one browser session token via loopback session exchange.
  const secretStore = createNodeWebSecretStore({ stateDir: join(home, "state"), clock: new SystemClock() });
  const issued = secretStore.issue();
  expect(issued.ok).toBe(true);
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
    installationId: init.value.installationId,
    senderDir,
    recipientDir,
    senderProjectId,
    recipientProjectId,
    running,
    uds: { socketPath: running.socketPath },
    loopback: { host: "127.0.0.1", port },
  };
}

describe("TASK-182 Part A: ?disposition=attachment on GET /api/v1/handoffs/{id}/artifact/content (SVC-012)", () => {
  it("serves .md, .txt, and binary Artifacts as attachments with safe filename escaping, preserved Content-Type/ETag/Range/SEC-018, and first-fetch/read-receipt settlement", async () => {
    const fx = await startFixture();

    // Seed .md (quoted name), .txt, and .bin artifacts in sender workspace.
    const mdFile = join(fx.senderDir, 'spec "v1".md');
    const txtFile = join(fx.senderDir, "notes.txt");
    const binFile = join(fx.senderDir, "archive.bin");
    const mdContent = "# Architecture Spec\nLine two of markdown.\n";
    const txtContent = "Plain text body for range and disposition checks.\n";
    const binContent = Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff, 0x42]);
    writeFileSync(mdFile, mdContent, "utf8");
    writeFileSync(txtFile, txtContent, "utf8");
    writeFileSync(binFile, binContent);

    const createHandoffFromPath = async (filePath: string, title: string): Promise<string> => {
      const res = await sendHttp(fx.loopback, "/api/v1/handoffs/import-path", {
        method: "POST",
        bearer: fx.apiToken,
        body: { as: "sender", to: "recipient", title, path: filePath },
      });
      expect(res.status, res.body).toBe(201);
      const created = (jsonOf(res).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0];
      if (created === undefined) throw new Error("expected created handoff");
      return created.handoffId;
    };

    const mdId = await createHandoffFromPath(mdFile, "Markdown Spec");
    const txtId = await createHandoffFromPath(txtFile, "Plain Notes");
    const binId = await createHandoffFromPath(binFile, "Binary Bundle");

    // 1. Default (omitted disposition) on .md -> inline text/plain without Content-Disposition (sender read -> no settlement).
    const mdInline = await sendHttp(fx.uds, `/api/v1/handoffs/${mdId}/artifact/content?as=sender`);
    expect(mdInline.status).toBe(200);
    expect(mdInline.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(mdInline.headers["content-disposition"]).toBeUndefined();
    expect(mdInline.headers.etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(mdInline.headers["accept-ranges"]).toBe("bytes");
    expect(mdInline.headers["x-content-type-options"]).toBe("nosniff");
    expect(mdInline.headers["referrer-policy"]).toBe("no-referrer");
    expect(mdInline.headers["content-security-policy"]).toContain("default-src 'self'");
    expect(mdInline.body).toBe(mdContent);

    // Sender read with ?disposition=attachment -> attachment header with escaped filename, STILL no recipient settlement!
    const mdSenderAttach = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${mdId}/artifact/content?as=sender&disposition=attachment`,
    );
    expect(mdSenderAttach.status).toBe(200);
    expect(mdSenderAttach.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(mdSenderAttach.headers["content-disposition"]).toBe('attachment; filename="spec _v1_.md"');
    expect(mdSenderAttach.headers.etag).toBe(mdInline.headers.etag);
    expect(mdSenderAttach.body).toBe(mdContent);

    const detailBeforeRecipient = jsonOf(await sendHttp(fx.uds, `/api/v1/handoffs/${mdId}?as=recipient`)).data as {
      rowVersion: number;
      firstFetchedAt: string | null;
      read: { status: string; readAt: string | null };
    };
    expect(detailBeforeRecipient.firstFetchedAt).toBeNull();
    expect(detailBeforeRecipient.read.status).toBe("unconfirmed");
    expect(detailBeforeRecipient.rowVersion).toBe(1);

    // 2. Recipient fetch of .md with ?disposition=attachment over UDS settles first-fetch AND read-receipt without rowVersion bump!
    const mdRecipientAttach = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${mdId}/artifact/content?as=recipient&disposition=attachment`,
    );
    expect(mdRecipientAttach.status).toBe(200);
    expect(mdRecipientAttach.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(mdRecipientAttach.headers["content-disposition"]).toBe('attachment; filename="spec _v1_.md"');
    expect(mdRecipientAttach.headers.etag).toBe(mdInline.headers.etag);
    expect(mdRecipientAttach.body).toBe(mdContent);

    const detailAfterRecipient = jsonOf(await sendHttp(fx.uds, `/api/v1/handoffs/${mdId}?as=recipient`)).data as {
      rowVersion: number;
      firstFetchedAt: string | null;
      read: { revision: number; status: string; readAt: string | null };
    };
    expect(detailAfterRecipient.firstFetchedAt).not.toBeNull();
    expect(detailAfterRecipient.read.status).toBe("read");
    expect(detailAfterRecipient.read.revision).toBe(1);
    expect(detailAfterRecipient.read.readAt).not.toBeNull();
    expect(detailAfterRecipient.rowVersion).toBe(1);

    // 3. .txt with ?disposition=attachment + Range 416 (unsatisfiable) -> 416 with attachment header & ETag, NO settlement!
    const txt416 = await sendHttp(
      fx.loopback,
      `/api/v1/handoffs/${txtId}/artifact/content?as=recipient&disposition=attachment`,
      { bearer: fx.apiToken, headers: { range: "bytes=99999-" } },
    );
    expect(txt416.status).toBe(416);
    expect(txt416.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(txt416.headers["content-disposition"]).toBe('attachment; filename="notes.txt"');
    expect(txt416.headers["content-range"]).toBe(`bytes */${Buffer.byteLength(txtContent)}`);
    expect(txt416.headers.etag).toMatch(/^"[0-9a-f]{64}"$/);

    const txtAfter416 = jsonOf(await sendHttp(fx.uds, `/api/v1/handoffs/${txtId}?as=recipient`)).data as {
      firstFetchedAt: string | null;
      read: { status: string };
    };
    expect(txtAfter416.firstFetchedAt).toBeNull();
    expect(txtAfter416.read.status).toBe("unconfirmed");

    // 4. .txt with ?disposition=attachment + Range 206 -> 206 partial bytes, attachment header, settles first-fetch!
    const txt206 = await sendHttp(
      fx.loopback,
      `/api/v1/handoffs/${txtId}/artifact/content?as=recipient&disposition=attachment`,
      { bearer: fx.sessionToken, headers: { range: "bytes=0-9" } },
    );
    expect(txt206.status).toBe(206);
    expect(txt206.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(txt206.headers["content-disposition"]).toBe('attachment; filename="notes.txt"');
    expect(txt206.headers["content-range"]).toBe(`bytes 0-9/${Buffer.byteLength(txtContent)}`);
    expect(txt206.headers.etag).toBe(txt416.headers.etag);
    expect(txt206.body).toBe(txtContent.slice(0, 10));

    const txtAfter206 = jsonOf(await sendHttp(fx.uds, `/api/v1/handoffs/${txtId}?as=recipient`)).data as {
      firstFetchedAt: string | null;
      read: { status: string };
    };
    expect(txtAfter206.firstFetchedAt).not.toBeNull();
    expect(txtAfter206.read.status).toBe("read");

    // 5. Binary .bin artifact: omitted vs ?disposition=attachment both emit octet-stream + attachment header.
    const binDefault = await sendHttp(fx.uds, `/api/v1/handoffs/${binId}/artifact/content?as=sender`);
    const binAttach = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${binId}/artifact/content?as=sender&disposition=attachment`,
    );
    expect(binDefault.status).toBe(200);
    expect(binAttach.status).toBe(200);
    expect(binDefault.headers["content-type"]).toBe("application/octet-stream");
    expect(binAttach.headers["content-type"]).toBe("application/octet-stream");
    expect(binDefault.headers["content-disposition"]).toBe('attachment; filename="archive.bin"');
    expect(binAttach.headers["content-disposition"]).toBe('attachment; filename="archive.bin"');
    expect(binAttach.headers.etag).toBe(binDefault.headers.etag);
    expect(binAttach.rawBytes).toEqual(binContent);
  });

  it("sanitizes path-bearing, control-character, and Unicode filenames in Content-Disposition across 200/206/416 and honors If-Range (B1, B3)", async () => {
    const fx = await startFixture();

    const uploadMultipart = (filename: string, title: string, content: string): Promise<HttpResult> => {
      const boundary = "----sorage182r2boundary";
      const body = Buffer.concat([
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="to"\r\n\r\nrecipient\r\n`),
        Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="title"\r\n\r\n${title}\r\n`),
        Buffer.from(
          `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: application/octet-stream\r\n\r\n`,
        ),
        Buffer.from(content, "utf8"),
        Buffer.from(`\r\n--${boundary}--\r\n`),
      ]);
      return new Promise((resolve, reject) => {
        const outgoing = httpRequest(
          {
            host: "127.0.0.1",
            port: fx.port,
            path: "/api/v1/handoffs/upload",
            method: "POST",
            headers: {
              host: `127.0.0.1:${fx.port}`,
              authorization: `Bearer ${fx.sessionToken}`,
              "content-type": `multipart/form-data; boundary=${boundary}`,
              "content-length": String(body.byteLength),
            },
            agent: false,
          },
          (response) => {
            const chunks: Buffer[] = [];
            response.on("data", (chunk: Buffer) => chunks.push(chunk));
            response.on("end", () => {
              const rawBytes = Buffer.concat(chunks);
              resolve({
                status: response.statusCode ?? 0,
                headers: response.headers,
                body: rawBytes.toString("utf8"),
                rawBytes,
              });
            });
          },
        );
        outgoing.on("error", reject);
        outgoing.write(body);
        outgoing.end();
      });
    };

    // 1. B1: Path-bearing multipart filename `nested/dir/report.md` -> basename-only `report.md` (no path leak!).
    const pathContent = "# Nested Report\nBody line for range and If-Range tests.\n";
    const pathUpload = await uploadMultipart("nested/dir/report.md", "Nested Path Doc", pathContent);
    expect(pathUpload.status, pathUpload.body).toBe(201);
    const pathHandoffId =
      (jsonOf(pathUpload).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]?.handoffId ?? "";

    // Unsatisfiable Range on path-bearing filename -> 416 with basename-only filename and NO settlement.
    const path416 = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${pathHandoffId}/artifact/content?as=recipient&disposition=attachment`,
      { headers: { range: "bytes=99999-" } },
    );
    expect(path416.status).toBe(416);
    expect(path416.headers["content-disposition"]).toBe('attachment; filename="report.md"');
    expect(String(path416.headers["content-disposition"])).not.toContain("nested");
    const pathEtag = String(path416.headers.etag ?? "");
    expect(pathEtag).toMatch(/^"[0-9a-f]{64}"$/);

    const pathBeforeSettle = jsonOf(await sendHttp(fx.uds, `/api/v1/handoffs/${pathHandoffId}?as=recipient`)).data as {
      firstFetchedAt: string | null;
      read: { status: string };
    };
    expect(pathBeforeSettle.firstFetchedAt).toBeNull();
    expect(pathBeforeSettle.read.status).toBe("unconfirmed");

    // B3: Stale If-Range + Range (with ?disposition=attachment) -> full 200 OK + settles first-fetch & read-receipt!
    const staleEtag = `"${"0".repeat(64)}"`;
    const stale200Attach = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${pathHandoffId}/artifact/content?as=recipient&disposition=attachment`,
      { headers: { range: "bytes=0-14", "if-range": staleEtag } },
    );
    expect(stale200Attach.status).toBe(200);
    expect(stale200Attach.headers["content-range"]).toBeUndefined();
    expect(stale200Attach.headers["content-length"]).toBe(String(Buffer.byteLength(pathContent)));
    expect(stale200Attach.headers.etag).toBe(pathEtag);
    expect(stale200Attach.headers["content-disposition"]).toBe('attachment; filename="report.md"');
    expect(stale200Attach.body).toBe(pathContent);

    const pathAfterSettle = jsonOf(await sendHttp(fx.uds, `/api/v1/handoffs/${pathHandoffId}?as=recipient`)).data as {
      firstFetchedAt: string | null;
      read: { status: string };
    };
    expect(pathAfterSettle.firstFetchedAt).not.toBeNull();
    expect(pathAfterSettle.read.status).toBe("read");

    // B3: Matching If-Range + Range -> 206 Partial Content (both with ?disposition=attachment and omitted default).
    const match206 = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${pathHandoffId}/artifact/content?as=recipient&disposition=attachment`,
      { headers: { range: "bytes=0-14", "if-range": pathEtag } },
    );
    expect(match206.status).toBe(206);
    expect(match206.headers["content-range"]).toBe(`bytes 0-14/${Buffer.byteLength(pathContent)}`);
    expect(match206.headers["content-disposition"]).toBe('attachment; filename="report.md"');
    expect(match206.body).toBe(pathContent.slice(0, 15));

    const match206Inline = await sendHttp(fx.uds, `/api/v1/handoffs/${pathHandoffId}/artifact/content?as=recipient`, {
      headers: { range: "bytes=0-14", "if-range": pathEtag },
    });
    expect(match206Inline.status).toBe(206);
    expect(match206Inline.headers["content-range"]).toBe(`bytes 0-14/${Buffer.byteLength(pathContent)}`);
    expect(match206Inline.headers["content-disposition"]).toBeUndefined();
    expect(match206Inline.body).toBe(pathContent.slice(0, 15));

    // B3: Stale If-Range and weak If-Range (W/"...") with omitted disposition -> full 200 OK inline (no Content-Disposition).
    for (const ifRange of [staleEtag, `W/${pathEtag}`]) {
      const full200 = await sendHttp(fx.uds, `/api/v1/handoffs/${pathHandoffId}/artifact/content?as=recipient`, {
        headers: { range: "bytes=0-4", "if-range": ifRange },
      });
      expect(full200.status, ifRange).toBe(200);
      expect(full200.headers["content-range"], ifRange).toBeUndefined();
      expect(full200.headers["content-disposition"], ifRange).toBeUndefined();
      expect(full200.body, ifRange).toBe(pathContent);
    }

    // B3: Unsatisfiable Range + stale If-Range ignores Range and returns full 200 OK (RFC 9110 §13.1.5).
    const unsatStale = await sendHttp(fx.uds, `/api/v1/handoffs/${pathHandoffId}/artifact/content?as=recipient`, {
      headers: { range: "bytes=99999-", "if-range": staleEtag },
    });
    expect(unsatStale.status).toBe(200);
    expect(unsatStale.body).toBe(pathContent);

    // 2. B1: Legal Unicode filename `안내.md` (import-path) -> printable-ASCII fallback `__.md`, NO ERR_INVALID_CHAR 500!
    const unicodeMdFile = join(fx.senderDir, "안내.md");
    const unicodeMdBody = "# 한글 안내 문서\nSecond line.\n";
    writeFileSync(unicodeMdFile, unicodeMdBody, "utf8");
    const unicodeCreated = await sendHttp(fx.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: fx.apiToken,
      body: { as: "sender", to: "recipient", title: "Unicode Guide", path: unicodeMdFile },
    });
    expect(unicodeCreated.status, unicodeCreated.body).toBe(201);
    const unicodeId =
      (jsonOf(unicodeCreated).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]?.handoffId ?? "";

    // 416 on Unicode .md with ?disposition=attachment -> 416 (NOT 500!), printable-ASCII filename, no settlement.
    const unicode416 = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${unicodeId}/artifact/content?as=recipient&disposition=attachment`,
      { headers: { range: "bytes=99999-" } },
    );
    expect(unicode416.status).toBe(416);
    expect(unicode416.headers["content-disposition"]).toBe('attachment; filename="__.md"');

    // 200 on Unicode .md with ?disposition=attachment -> 200, full UTF-8 body, settles first-fetch & read-receipt!
    const unicode200 = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${unicodeId}/artifact/content?as=recipient&disposition=attachment`,
    );
    expect(unicode200.status).toBe(200);
    expect(unicode200.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(unicode200.headers["content-disposition"]).toBe('attachment; filename="__.md"');
    expect(unicode200.body).toBe(unicodeMdBody);

    const unicodeDetail = jsonOf(await sendHttp(fx.uds, `/api/v1/handoffs/${unicodeId}?as=recipient`)).data as {
      firstFetchedAt: string | null;
      read: { status: string };
    };
    expect(unicodeDetail.firstFetchedAt).not.toBeNull();
    expect(unicodeDetail.read.status).toBe("read");

    // 3. B1: Binary Unicode file `자료.bin` -> printable-ASCII `__.bin` on both default and ?disposition=attachment.
    const unicodeBinFile = join(fx.senderDir, "자료.bin");
    const unicodeBinBytes = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    writeFileSync(unicodeBinFile, unicodeBinBytes);
    const binUniCreated = await sendHttp(fx.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: fx.apiToken,
      body: { as: "sender", to: "recipient", title: "Unicode Binary", path: unicodeBinFile },
    });
    expect(binUniCreated.status).toBe(201);
    const binUniId =
      (jsonOf(binUniCreated).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]?.handoffId ?? "";

    const binUniRes = await sendHttp(fx.uds, `/api/v1/handoffs/${binUniId}/artifact/content?as=sender`);
    expect(binUniRes.status).toBe(200);
    expect(binUniRes.headers["content-type"]).toBe("application/octet-stream");
    expect(binUniRes.headers["content-disposition"]).toBe('attachment; filename="__.bin"');
    expect(binUniRes.rawBytes).toEqual(unicodeBinBytes);

    // 4. B1: Control-character filename (tab / vertical tab) -> sanitized to printable ASCII, never throws ERR_INVALID_CHAR.
    const ctrlUpload = await uploadMultipart("ctrl\tname.md", "Control Filename", "# Ctrl\n");
    expect(ctrlUpload.status, ctrlUpload.body).toBe(201);
    const ctrlId = (jsonOf(ctrlUpload).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]?.handoffId ?? "";
    const ctrlRes = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${ctrlId}/artifact/content?as=recipient&disposition=attachment`,
    );
    expect(ctrlRes.status).toBe(200);
    expect(ctrlRes.headers["content-disposition"]).toBe('attachment; filename="ctrl_name.md"');
  });

  it("refuses invalid/duplicate/malformed disposition with 422 CONFIG_INVALID BEFORE opening, settling, or storage/Vault lookup while keeping 421/401/I2 422 precedence", async () => {
    const fx = await startFixture();

    const mdFile = join(fx.senderDir, "unfetched.md");
    writeFileSync(mdFile, "# Unfetched Doc\n", "utf8");
    const created = await sendHttp(fx.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: fx.apiToken,
      body: { as: "sender", to: "recipient", title: "Unfetched", path: mdFile },
    });
    expect(created.status).toBe(201);
    const handoffId = (jsonOf(created).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]?.handoffId ?? "";

    // Precedence 1: Bad Host -> 421 HOST_NOT_ALLOWED even with invalid disposition.
    const badHost = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${handoffId}/artifact/content?as=recipient&disposition=inline`,
      {
        host: "evil.example",
      },
    );
    expect(badHost.status).toBe(421);
    expect(jsonOf(badHost)).toMatchObject({ ok: false, error: { code: "HOST_NOT_ALLOWED" } });

    // Precedence 2: Missing / invalid Auth on loopback -> 401 UNAUTHENTICATED / TOKEN_INVALID even with invalid disposition.
    const noAuth = await sendHttp(
      fx.loopback,
      `/api/v1/handoffs/${handoffId}/artifact/content?as=recipient&disposition=inline`,
    );
    expect(noAuth.status).toBe(401);
    expect(jsonOf(noAuth)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    // Precedence 3: I2 Aquarium-Passive-Read: 1 -> 422 CONFIG_INVALID (Aquarium-Passive-Read) before handler!
    for (const query of ["as=recipient&disposition=attachment", "as=recipient&disposition=inline"]) {
      const passiveRefused = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/artifact/content?${query}`, {
        headers: { "Aquarium-Passive-Read": "1" },
      });
      expect(passiveRefused.status, query).toBe(422);
      expect(jsonOf(passiveRefused)).toMatchObject({
        ok: false,
        error: { code: "CONFIG_INVALID", details: { header: "Aquarium-Passive-Read" } },
      });
    }

    // Precedence 4: I2 Aquarium-Actor contradiction -> 422 CONFIG_INVALID (Aquarium-Actor) before handler!
    const actorContradiction = await sendHttp(
      fx.uds,
      `/api/v1/handoffs/${handoffId}/artifact/content?as=recipient&disposition=attachment`,
      { headers: { "Aquarium-Actor": "user" } },
    );
    expect(actorContradiction.status).toBe(422);
    expect(jsonOf(actorContradiction)).toMatchObject({
      ok: false,
      error: { code: "CONFIG_INVALID", details: { header: "Aquarium-Actor" } },
    });

    // Invalid disposition values -> 422 CONFIG_INVALID BEFORE opening or settling.
    for (const badQuery of [
      "as=recipient&disposition=inline",
      "as=recipient&disposition=",
      "as=recipient&disposition",
      "as=recipient&disposition=ATTACHMENT",
      "as=recipient&disposition=%20attachment",
      "as=recipient&disposition=attachment+",
      "as=recipient&disposition=attachment&disposition=attachment",
      "as=recipient&disposition=attachment&disposition=inline",
      "as=recipient&%64isposition=inline",
      "as=recipient&disposition=%FF",
      "as=recipient&disposition=%2",
      "disposition=inline",
    ]) {
      const res = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/artifact/content?${badQuery}`);
      expect(res.status, badQuery).toBe(422);
      expect(jsonOf(res), badQuery).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    }

    // Verify NO first-fetch and NO read-receipt were recorded by any of the refusals!
    const detailAfter = jsonOf(await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}?as=recipient`)).data as {
      firstFetchedAt: string | null;
      read: { status: string };
    };
    expect(detailAfter.firstFetchedAt).toBeNull();
    expect(detailAfter.read.status).toBe("unconfirmed");

    // Prove invalid disposition refuses BEFORE drainAtStart / Vault / storage lookup:
    // Plant a live vault-move.lock; valid disposition hits 423 SERVICE_PAUSED, while invalid disposition still hits 422 CONFIG_INVALID!
    const moveLockPath = join(fx.home, "run", "vault-move.lock");
    writeFileSync(
      moveLockPath,
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), hostname: "localhost" }),
      "utf8",
    );
    try {
      const invalidUnderLock = await sendHttp(
        fx.uds,
        `/api/v1/handoffs/${handoffId}/artifact/content?as=recipient&disposition=inline`,
      );
      expect(invalidUnderLock.status).toBe(422);
      expect(jsonOf(invalidUnderLock)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

      const validUnderLock = await sendHttp(
        fx.uds,
        `/api/v1/handoffs/${handoffId}/artifact/content?as=recipient&disposition=attachment`,
      );
      expect(validUnderLock.status).toBe(423);
      expect(jsonOf(validUnderLock)).toMatchObject({ ok: false, error: { code: "SERVICE_PAUSED" } });
    } finally {
      rmSync(moveLockPath, { force: true });
    }
  });
});

describe("TASK-182 Part B: Zero-write GET /api/v1/changes (SVC-013, RDR-001, RDR-002)", () => {
  it("returns deterministic identical data across repeated UDS and loopback reads, advances per-domain markers on every mutation and materialization transition, and leaks no content or host paths", async () => {
    const fx = await startFixture();

    const readChanges = async (
      target: { socketPath: string } | { host: string; port: number } = fx.uds,
      bearer?: string,
    ): Promise<{ data: ChangesData; requestId: string; rawBody: string }> => {
      const res = await sendHttp(target, "/api/v1/changes", { bearer });
      expect(res.status, res.body).toBe(200);
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
      const parsed = jsonOf(res) as { ok: true; data: ChangesData; meta: { requestId: string } };
      expect(parsed.ok).toBe(true);
      expect(parsed.data.epoch).toBe(fx.installationId);
      expect(parsed.data.marker).toMatch(/^[0-9a-f]{64}$/);
      expect(parsed.data.domains.handoffs).toMatch(/^[0-9a-f]{64}$/);
      expect(parsed.data.domains.memos).toMatch(/^[0-9a-f]{64}$/);
      expect(parsed.data.domains.channels).toMatch(/^[0-9a-f]{64}$/);
      return { data: parsed.data, requestId: parsed.meta.requestId, rawBody: res.body };
    };

    // 1. Repeated unchanged reads across UDS client, loopback api-token, and loopback session return identical data
    //    independently of fresh meta.requestId.
    const r1 = await readChanges(fx.uds);
    const r2 = await readChanges(fx.loopback, fx.apiToken);
    const r3 = await readChanges(fx.loopback, fx.sessionToken);
    expect(r2.data).toEqual(r1.data);
    expect(r3.data).toEqual(r1.data);
    expect(new Set([r1.requestId, r2.requestId, r3.requestId]).size).toBe(3);

    const expectDomainChanged = async (
      prev: ChangesData,
      expectedChanged: "handoffs" | "memos" | "channels",
      label: string,
    ): Promise<ChangesData> => {
      const next = (await readChanges()).data;
      expect(next.marker, `${label}: marker changed`).not.toBe(prev.marker);
      for (const domain of ["handoffs", "memos", "channels"] as const) {
        if (domain === expectedChanged) {
          expect(next.domains[domain], `${label}: domains.${domain} changed`).not.toBe(prev.domains[domain]);
        } else {
          expect(next.domains[domain], `${label}: domains.${domain} unchanged`).toBe(prev.domains[domain]);
        }
      }
      // Verify immediate repeat is stable.
      expect((await readChanges()).data, `${label}: repeat stable`).toEqual(next);
      return next;
    };

    // ---- HANDOFFS domain transitions ----------------------------------------
    let cur = r1.data;
    const handoffSentinel = "SECRET_HANDOFF_BODY_SENTINEL_182";
    const bigHandoffFile = join(fx.senderDir, "large-spec.bin");
    writeFileSync(bigHandoffFile, `${handoffSentinel}:${"H".repeat(70_000)}`, "utf8");

    // 2a. Create file-backed Handoff with deferred activation (materialized = 0).
    let handoffId = "";
    const sendPorts = createNodeSendPorts();
    try {
      const origActivate = sendPorts.artifactStore.activate;
      sendPorts.artifactStore.activate = () => err(appError("SERVICE_PAUSED", "deferred in test"));
      try {
        const sent = sendHandoffs(sendPorts, {
          to: ["recipient"],
          title: `Title ${handoffSentinel}`,
          file: bigHandoffFile,
          originalName: "large-spec.bin",
          allowExternalSource: false,
          allowUnregistered: false,
          path: fx.senderDir,
          userHome: fx.home,
          as: "sender",
        });
        expect(sent.ok).toBe(true);
        if (!sent.ok) throw new Error(sent.error.message);
        handoffId = sent.value.handoffs[0]?.handoffId ?? "";
      } finally {
        sendPorts.artifactStore.activate = origActivate;
      }
    } finally {
      sendPorts.close();
    }
    cur = await expectDomainChanged(cur, "handoffs", "handoff create (materialized=0)");

    // 2b. Materialize pending Artifact (materialized: 0 -> 1 without rowVersion bump!).
    const drainedHandoff = createNodeVaultCommandPorts().drainAtStart();
    expect(drainedHandoff.ok).toBe(true);
    cur = await expectDomainChanged(cur, "handoffs", "handoff artifact materialization 0->1");

    // 2c. Recipient first-fetch & read-receipt settlement (no rowVersion bump!).
    const fetched = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/artifact/content?as=recipient`);
    expect(fetched.status).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff first-fetch & read-receipt");

    // 2d. Recipient comment set (review_notes).
    const commentSet = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/comment?as=recipient`, {
      method: "PUT",
      body: { text: "Looks good so far", purpose: "general", expectedRevision: 1, expectedRowVersion: 1 },
    });
    expect(commentSet.status, commentSet.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff comment set");

    // 2e. Processing start & complete.
    const procStart = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/processing/start?as=recipient`, {
      method: "POST",
      body: { expectedRevision: 1, expectedRowVersion: 2 },
    });
    expect(procStart.status, procStart.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff processing start");

    const procComplete = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/processing/complete?as=recipient`, {
      method: "POST",
      body: { expectedRevision: 1, expectedRowVersion: 3 },
    });
    expect(procComplete.status, procComplete.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff processing complete");

    // 2f. Review note set -> revise no-change -> accept.
    const revNote = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/review-note?as=recipient`, {
      method: "PUT",
      body: { text: "Clarify header", targetRevision: 1, expectedRowVersion: 4 },
    });
    expect(revNote.status, revNote.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff review-note set");

    const reviseNoChange = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/revise?as=sender`, {
      method: "POST",
      body: { noChange: true, reason: "Clarified out of band", expectedRowVersion: 5 },
    });
    expect(reviseNoChange.status, reviseNoChange.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff revise no-change");

    const accepted = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/accept?as=recipient`, {
      method: "POST",
      body: { expectedRevision: 1, expectedRowVersion: 6 },
    });
    expect(accepted.status, accepted.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff accept");

    // 2g. Deletion request -> deletion reject -> deletion request -> deletion approve (tombstone!).
    const delReq1 = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/deletion-request?as=recipient`, {
      method: "POST",
      body: { reason: "Cleanup 1", expectedRowVersion: 7 },
    });
    expect(delReq1.status, delReq1.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff deletion-request 1");

    const delRej = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/deletion-reject?asUser=true`, {
      method: "POST",
      body: { reason: "Keep for now", expectedRowVersion: 8 },
    });
    expect(delRej.status, delRej.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff deletion-reject");

    const delReq2 = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/deletion-request?as=recipient`, {
      method: "POST",
      body: { reason: "Cleanup 2", expectedRowVersion: 9 },
    });
    expect(delReq2.status, delReq2.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff deletion-request 2");

    const delApprove = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/deletion-approve?asUser=true`, {
      method: "POST",
      body: { confirm: true, expectedRowVersion: 10 },
    });
    expect(delApprove.status, delApprove.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "handoff deletion-approve (tombstone)");

    // 2h. Pin & archive ON the tombstone (current_artifact_id IS NULL) MUST still advance domains.handoffs via LEFT JOIN!
    const pinTombstone = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/pin?asUser=true`, {
      method: "POST",
      body: { expectedRowVersion: 11 },
    });
    expect(pinTombstone.status, pinTombstone.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "tombstone handoff pin");

    const archiveTombstone = await sendHttp(fx.uds, `/api/v1/handoffs/${handoffId}/archive?asUser=true`, {
      method: "POST",
      body: { expectedRowVersion: 12 },
    });
    expect(archiveTombstone.status, archiveTombstone.body).toBe(200);
    cur = await expectDomainChanged(cur, "handoffs", "tombstone handoff archive");

    // ---- MEMOS domain transitions -------------------------------------------
    const memoSentinel = "SECRET_MEMO_BODY_SENTINEL_182";
    let memoId = "";
    const memoPorts = createNodeMemoPorts();
    try {
      const origActivate = memoPorts.staging.activateContent;
      memoPorts.staging.activateContent = () => ok({ status: "paused" as const });
      const cap = captureMemoBodyText(`${memoSentinel}:${"M".repeat(70_000)}`, {
        maxBytes: memoPorts.maxBytes,
        stateDir: memoPorts.stateDir,
        spoolId: "memo-182-pending",
      });
      expect(cap.ok).toBe(true);
      if (!cap.ok) throw new Error(cap.error.message);
      try {
        const added = addMemo(
          memoPorts,
          { projectId: fx.recipientProjectId, title: `Memo ${memoSentinel}` },
          { mode: "execute", idempotencyKey: randomUUID().toLowerCase() },
          cap.value,
        );
        // Post-commit paused activation commits the Memo with materialized = 0 and returns CONTENT_MATERIALIZING (MEM-014).
        expect(added.ok).toBe(false);
        if (!added.ok) expect(added.error.code).toBe("CONTENT_MATERIALIZING");
      } finally {
        memoPorts.staging.activateContent = origActivate;
        memoPorts.releaseAcceptedBody(cap.value);
      }
    } finally {
      memoPorts.close();
    }
    cur = await expectDomainChanged(cur, "memos", "memo add (materialized=0)");

    // Materialize pending Memo file-backed content (materialized: 0 -> 1 without rowVersion bump!).
    const drainedMemo = createNodeVaultCommandPorts().drainAtStart();
    expect(drainedMemo.ok).toBe(true);
    cur = await expectDomainChanged(cur, "memos", "memo content materialization 0->1");

    const listedMemos = await sendHttp(fx.uds, `/api/v1/memos?projectId=${fx.recipientProjectId}`);
    expect(listedMemos.status, listedMemos.body).toBe(200);
    memoId = (jsonOf(listedMemos).data as { items: Array<{ id: string }> }).items[0]?.id ?? "";
    expect(memoId).not.toBe("");

    // Memo update -> done -> reopen -> dismiss over UDS.
    const memoUpdate = await sendHttp(fx.uds, `/api/v1/memos/${memoId}`, {
      method: "PATCH",
      headers: { "Idempotency-Key": randomUUID().toLowerCase() },
      body: { expectedRowVersion: 1, title: "Updated Memo Title" },
    });
    expect(memoUpdate.status, memoUpdate.body).toBe(200);
    cur = await expectDomainChanged(cur, "memos", "memo update");

    const memoDone = await sendHttp(fx.uds, `/api/v1/memos/${memoId}/done`, {
      method: "POST",
      headers: { "Idempotency-Key": randomUUID().toLowerCase() },
      body: { expectedRowVersion: 2 },
    });
    expect(memoDone.status, memoDone.body).toBe(200);
    cur = await expectDomainChanged(cur, "memos", "memo done");

    const memoReopen = await sendHttp(fx.uds, `/api/v1/memos/${memoId}/reopen`, {
      method: "POST",
      headers: { "Idempotency-Key": randomUUID().toLowerCase() },
      body: { expectedRowVersion: 3 },
    });
    expect(memoReopen.status, memoReopen.body).toBe(200);
    cur = await expectDomainChanged(cur, "memos", "memo reopen");

    const memoDismiss = await sendHttp(fx.uds, `/api/v1/memos/${memoId}/dismiss`, {
      method: "POST",
      headers: { "Idempotency-Key": randomUUID().toLowerCase() },
      body: { expectedRowVersion: 4 },
    });
    expect(memoDismiss.status, memoDismiss.body).toBe(200);
    cur = await expectDomainChanged(cur, "memos", "memo dismiss");

    // ---- CHANNELS domain transitions ----------------------------------------
    const channelSentinel = "SECRET_CHANNEL_BODY_SENTINEL_182";
    const fixedClock = { now: () => new Date("2026-12-17T08:30:00.000Z") };
    const chPorts = createNodeChannelPorts({ clock: fixedClock });
    let channelId = "";
    try {
      const ch = createChannel(chPorts, { name: `chan-${channelSentinel}`, main: "co" });
      expect(ch.ok).toBe(true);
      if (!ch.ok) throw new Error(ch.error.message);
      channelId = ch.value.channel.id;
      cur = await expectDomainChanged(cur, "channels", "channel create");

      expect(addParticipant(chPorts, { channelRef: channelId, handle: "w1", role: "worker" }).ok).toBe(true);
      cur = await expectDomainChanged(cur, "channels", "channel participant add");

      // Post unactivated file-backed (>64 KiB) message (bodyPending: true, materialized = 0) at fixedClock.
      const origActivate = chPorts.staging.activateContent;
      chPorts.staging.activateContent = () => ok({ status: "paused" as const });
      const cap = captureChannelBodyText(`${channelSentinel}:${"C".repeat(70_000)}`, {
        maxBytes: chPorts.maxBytes,
        stateDir: chPorts.stateDir,
        spoolId: "ch-182-pending",
      });
      expect(cap.ok).toBe(true);
      if (!cap.ok) throw new Error(cap.error.message);
      try {
        const posted = postMessage(chPorts, {
          channelRef: channelId,
          from: "w1",
          kind: "report",
          accepted: cap.value,
        });
        expect(posted.ok).toBe(true);
      } finally {
        chPorts.staging.activateContent = origActivate;
        releaseAcceptedChannelBody(cap.value);
      }
      cur = await expectDomainChanged(cur, "channels", "channel post (bodyPending=true, materialized=0)");

      // Materialize pending Channel message (bodyPending: true -> false, materialized: 0 -> 1).
      expect(createNodeVaultCommandPorts().drainAtStart().ok).toBe(true);
      cur = await expectDomainChanged(cur, "channels", "channel message materialization 0->1");

      // Ack at exact same tied millisecond timestamp!
      expect(ackMessages(chPorts, { channelRef: channelId, seqs: [1], note: "Done" }).ok).toBe(true);
      cur = await expectDomainChanged(cur, "channels", "channel tied-ms ack");

      expect(removeParticipant(chPorts, { channelRef: channelId, handle: "w1" }).ok).toBe(true);
      cur = await expectDomainChanged(cur, "channels", "channel participant remove");

      expect(closeChannel(chPorts, { channelRef: channelId }).ok).toBe(true);
      cur = await expectDomainChanged(cur, "channels", "channel close");
    } finally {
      chPorts.close();
    }

    // Verify ZERO content or host-path leakage in GET /api/v1/changes response body!
    const finalRead = await readChanges(fx.uds);
    for (const sentinel of [handoffSentinel, memoSentinel, channelSentinel, fx.home]) {
      expect(finalRead.rawBody).not.toContain(sentinel);
    }
  });

  it("enforces strict zero-write (DB/WAL/SHM, Vault, fetch-cache, logs/sorage.log) with all 11 I2 headers & logging.level=info, plus 421/401/422/405 and read-only Vault admission", async () => {
    // Seed an unactivated pending_fs_ops intent before serveDaemon starts so we prove
    // GET /api/v1/changes NEVER drains it and writes zero bytes to DB/WAL/SHM/Vault/logs.
    const fx = await startFixture({
      logLevel: "info",
      seedBeforeStart: () => {
        const chPorts = createNodeChannelPorts();
        try {
          const ch = createChannel(chPorts, { name: "zero-write-check", main: "co" });
          expect(ch.ok).toBe(true);
          if (!ch.ok) throw new Error(ch.error.message);
          expect(addParticipant(chPorts, { channelRef: ch.value.channel.id, handle: "w1", role: "worker" }).ok).toBe(
            true,
          );
          const origActivate = chPorts.staging.activateContent;
          chPorts.staging.activateContent = () => ok({ status: "paused" as const });
          const cap = captureChannelBodyText(`ZW:${"Z".repeat(70_000)}`, {
            maxBytes: chPorts.maxBytes,
            stateDir: chPorts.stateDir,
            spoolId: "zw-182",
          });
          expect(cap.ok).toBe(true);
          if (!cap.ok) throw new Error(cap.error.message);
          try {
            expect(
              postMessage(chPorts, {
                channelRef: ch.value.channel.id,
                from: "w1",
                kind: "report",
                accepted: cap.value,
              }).ok,
            ).toBe(true);
          } finally {
            chPorts.staging.activateContent = origActivate;
            releaseAcceptedChannelBody(cap.value);
          }
        } finally {
          chPorts.close();
        }
      },
    });

    // Plant an expired fetch-cache file to prove GET /api/v1/changes never sweeps it.
    const fetchCacheDir = join(fx.home, "state", "fetch-cache");
    const cachedFile = join(fetchCacheDir, "ch182-expired.txt");
    mkdirSync(fetchCacheDir, { recursive: true });
    writeFileSync(cachedFile, "expired cached bytes\n", "utf8");
    const expiredAt = new Date("2020-01-01T00:00:00.000Z");
    utimesSync(cachedFile, expiredAt, expiredAt);

    // Remove any log file created during setup so we prove zero-write creates/writes NOTHING.
    const logPath = join(fx.home, "logs", "sorage.log");
    if (existsSync(logPath)) rmSync(logPath, { force: true });

    const beforeState = snapshotTree(join(fx.home, "state"));
    const beforeVault = snapshotTree(join(fx.home, "vault"));
    const beforeLogs = snapshotTree(join(fx.home, "logs"));

    // Healthy reads with ALL 11 valid I2 headers (including Aquarium-Passive-Read: 1) over UDS & loopback.
    const udsOk = await sendHttp(fx.uds, "/api/v1/changes", { headers: VALID_ALL_11_HEADERS });
    expect(udsOk.status, udsOk.body).toBe(200);
    const loopbackOk = await sendHttp(fx.loopback, "/api/v1/changes", {
      bearer: fx.apiToken,
      headers: VALID_ALL_11_HEADERS,
    });
    expect(loopbackOk.status, loopbackOk.body).toBe(200);
    expect(jsonOf(loopbackOk).data).toEqual(jsonOf(udsOk).data);

    // Refusals: bad Host (421), missing Auth (401), invalid I2 (422), unknown/malformed query params (422), non-GET (405 Allow: GET).
    const badHost = await sendHttp(fx.uds, "/api/v1/changes", { host: "evil.example" });
    expect(badHost.status).toBe(421);
    expect(jsonOf(badHost)).toMatchObject({ ok: false, error: { code: "HOST_NOT_ALLOWED" } });

    const noAuth = await sendHttp(fx.loopback, "/api/v1/changes");
    expect(noAuth.status).toBe(401);
    expect(jsonOf(noAuth)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    const badI2 = await sendHttp(fx.uds, "/api/v1/changes", { headers: { "Aquarium-Origin": "invalid" } });
    expect(badI2.status).toBe(422);
    expect(jsonOf(badI2)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    for (const badPath of ["/api/v1/changes?since=abc", "/api/v1/changes?foo", "/api/v1/changes?%FF=1"]) {
      const badQuery = await sendHttp(fx.uds, badPath);
      expect(badQuery.status, badPath).toBe(422);
      expect(jsonOf(badQuery), badPath).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    }

    for (const method of ["POST", "PUT", "PATCH", "DELETE", "HEAD"] as const) {
      const methodRes = await sendHttp(fx.uds, "/api/v1/changes", { method });
      expect(methodRes.status, method).toBe(405);
      expect(methodRes.headers.allow, method).toBe("GET");
    }

    // Assert ZERO filesystem writes across state/, vault/, and logs/ (and logs/sorage.log still absent)!
    expect(existsSync(logPath)).toBe(false);
    expect(snapshotTree(join(fx.home, "state"))).toEqual(beforeState);
    expect(snapshotTree(join(fx.home, "vault"))).toEqual(beforeVault);
    expect(snapshotTree(join(fx.home, "logs"))).toEqual(beforeLogs);

    // Confirm pending_fs_ops intent was NOT drained.
    const dbCheck = openNodeDaemonDatabase(join(fx.home, "state"));
    try {
      const pending = dbCheck.prepare("SELECT COUNT(*) AS n FROM pending_fs_ops").get() as { n: number };
      expect(pending.n).toBe(1);
    } finally {
      dbCheck.close();
    }

    // Read-only Vault admission under vault-move.lock:
    // - I2 / query validation STILL fails 422 BEFORE storage/Vault lookup.
    // - Valid GET /api/v1/changes returns 423 SERVICE_PAUSED with zero writes.
    const moveLockPath = join(fx.home, "run", "vault-move.lock");
    writeFileSync(
      moveLockPath,
      JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), hostname: "localhost" }),
      "utf8",
    );
    try {
      const badI2UnderLock = await sendHttp(fx.uds, "/api/v1/changes", { headers: { "Aquarium-Origin": "bad" } });
      expect(badI2UnderLock.status).toBe(422);
      expect(jsonOf(badI2UnderLock)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

      const badQueryUnderLock = await sendHttp(fx.uds, "/api/v1/changes?since=1");
      expect(badQueryUnderLock.status).toBe(422);
      expect(jsonOf(badQueryUnderLock)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

      const paused = await sendHttp(fx.uds, "/api/v1/changes");
      expect(paused.status).toBe(423);
      expect(jsonOf(paused)).toMatchObject({ ok: false, error: { code: "SERVICE_PAUSED" } });
      // B2 (SVC-013): ENTIRE 423 response body must exclude host home, Vault, and lock paths.
      expect(paused.body).not.toContain(fx.home);
      expect(paused.body).not.toContain(join(fx.home, "vault"));
      expect(paused.body).not.toContain("vault-move.lock");
      expect((jsonOf(paused).error as { details?: Record<string, unknown> }).details?.lockPath).toBeUndefined();
    } finally {
      rmSync(moveLockPath, { force: true });
    }

    // Corrupted Vault marker -> 409 VAULT_INTEGRITY_ERROR with zero log writes and zero host paths (B2).
    const markerPath = join(fx.home, "vault", ".sorage-vault.json");
    const savedMarker = readFileSync(markerPath);
    writeFileSync(markerPath, "{not-valid-json", "utf8");
    try {
      const corruptVault = await sendHttp(fx.uds, "/api/v1/changes");
      expect(corruptVault.status).toBe(409);
      expect(jsonOf(corruptVault)).toMatchObject({ ok: false, error: { code: "VAULT_INTEGRITY_ERROR" } });
      expect(corruptVault.body).not.toContain(fx.home);
      expect(corruptVault.body).not.toContain(join(fx.home, "vault"));
      expect((jsonOf(corruptVault).error as { details?: Record<string, unknown> }).details?.vaultPath).toBeUndefined();
      expect(
        (jsonOf(corruptVault).error as { recovery?: { suggestedCommand?: string } }).recovery?.suggestedCommand,
      ).toBeTruthy();
    } finally {
      writeFileSync(markerPath, savedMarker);
    }

    // Missing Vault marker -> 409 VAULT_INTEGRITY_ERROR with message scrubbing and zero host paths (B2).
    rmSync(markerPath, { force: true });
    try {
      const missingMarker = await sendHttp(fx.uds, "/api/v1/changes");
      expect(missingMarker.status).toBe(409);
      expect(jsonOf(missingMarker)).toMatchObject({ ok: false, error: { code: "VAULT_INTEGRITY_ERROR" } });
      expect(missingMarker.body).not.toContain(fx.home);
      expect(missingMarker.body).not.toContain(join(fx.home, "vault"));
      expect((jsonOf(missingMarker).error as { details?: Record<string, unknown> }).details?.vaultPath).toBeUndefined();
    } finally {
      writeFileSync(markerPath, savedMarker);
    }

    expect(existsSync(logPath)).toBe(false);
  });
});
