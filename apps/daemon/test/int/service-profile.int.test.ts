import {
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { openNodeDaemonDatabase } from "@sorage/adapters/src/daemon-command-ports";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import { createNodeWebSecretStore } from "@sorage/adapters/src/token-store";
import { initializeInstallation } from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { type RunningDaemon, serveDaemon } from "../../src/runtime";

/**
 * TASK-179 integration verification (SVC-004, SVC-005, SVC-006):
 * - Auth, Host, method, and zero-write behavior of `GET /aquarium/v1/describe` and `GET /aquarium/v1/operations`.
 * - Strict 3-shape disambiguation on `POST /api/v1/handoffs/{id}/revise` (0-match, >1-match, unsupported Content-Type,
 *   and mixed multipart fields fail with 422 CONFIG_INVALID before any effect).
 * - Multi-shape Memo routes refuse unsupported Content-Type with 422 CONFIG_INVALID while preserving native
 *   422 MEMO_INVALID_INPUT and 413 MEMO_TOO_LARGE precedence.
 * - Side-effect-free `GET /api/v1/backup/status` (TE03) leaves pending intents, staging files, and fetch-cache untouched.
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

function shortTempHome(prefix = "sr179-"): string {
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
  } = {},
): Promise<HttpResult> {
  const payload =
    init.rawBody !== undefined ? init.rawBody : init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const headers: Record<string, string> = {
    host: init.host ?? ("socketPath" in target ? "localhost" : `127.0.0.1:${target.port}`),
  };
  if (init.bearer !== undefined) headers.authorization = `Bearer ${init.bearer}`;
  if (init.contentType !== undefined) headers["content-type"] = init.contentType;
  else if (init.body !== undefined) headers["content-type"] = "application/json";
  if (payload !== undefined) headers["content-length"] = String(Buffer.byteLength(payload));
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

function jsonOf(res: HttpResult): Record<string, unknown> {
  return JSON.parse(res.body) as Record<string, unknown>;
}

async function startFixture(): Promise<{
  home: string;
  port: number;
  apiToken: string;
  sessionToken: string;
  running: RunningDaemon;
}> {
  const home = shortTempHome();
  process.env.SORAGE_HOME = home;
  const port = await freePort();
  const init = initializeInstallation(createNodeInitPorts(), {
    vaultPath: join(home, "vault"),
    serverPort: port,
  });
  expect(init.ok).toBe(true);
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
  return { home, port, apiToken, sessionToken, running };
}

describe("GET /aquarium/v1/describe and GET /aquarium/v1/operations transport & auth gates (SVC-004, SVC-005)", () => {
  it("serves raw documents on UDS client and authenticated loopback while refusing unauthenticated, bad Host, and wrong method", async () => {
    const { port, apiToken, sessionToken, running } = await startFixture();
    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };

    for (const path of ["/aquarium/v1/describe", "/aquarium/v1/operations"]) {
      // Loopback requires bearer auth (`api-token` or `session`) and port-bound Host.
      expect((await sendHttp(loopback, path)).status).toBe(401);
      expect((await sendHttp(loopback, path, { bearer: "wrong-token" })).status).toBe(401);
      expect((await sendHttp(loopback, path, { bearer: apiToken, host: "evil.example" })).status).toBe(421);
      expect((await sendHttp(loopback, path, { bearer: apiToken })).status).toBe(200);
      expect((await sendHttp(loopback, path, { bearer: sessionToken })).status).toBe(200);
      const loopbackPost = await sendHttp(loopback, path, { method: "POST", bearer: apiToken });
      expect(loopbackPost.status).toBe(405);
      expect(loopbackPost.headers.allow).toBe("GET");

      // UDS requires portless Host: localhost and no bearer token.
      expect((await sendHttp(uds, path, { host: `localhost:${port}` })).status).toBe(421);
      expect((await sendHttp(uds, path)).status).toBe(200);
      const udsPost = await sendHttp(uds, path, { method: "POST" });
      expect(udsPost.status).toBe(405);
      expect(udsPost.headers.allow).toBe("GET");
    }
  });
});

describe("Strict 3-shape revise disambiguation and Memo Content-Type precedence (SVC-006)", () => {
  it("refuses 0-match, >1-match, mixed multipart, and unsupported Content-Type revise calls with 422 CONFIG_INVALID before any effect", async () => {
    const { home, port, apiToken, sessionToken, running } = await startFixture();
    const loopback = { host: "127.0.0.1", port };
    const uds = { socketPath: running.socketPath };

    const senderDir = join(home, "sender");
    const recipientDir = join(home, "recipient");
    mkdirSync(senderDir, { recursive: true });
    mkdirSync(recipientDir, { recursive: true });
    const v1 = join(senderDir, "v1.md");
    const v2 = join(senderDir, "v2.md");
    writeFileSync(v1, "# v1\n", "utf8");
    writeFileSync(v2, "# v2\n", "utf8");

    const addSender = await sendHttp(loopback, "/api/v1/projects", {
      method: "POST",
      bearer: apiToken,
      body: { name: "Sender", dir: senderDir, asUser: true },
    });
    expect(addSender.status).toBe(201);
    const senderId = (jsonOf(addSender).data as { project: { id: string } }).project.id;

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
      body: { to: ["recipient"], title: "Shape Brief", path: v1, senderPath: senderDir, as: "sender" },
    });
    expect(sent.status).toBe(201);
    const handoffId = (jsonOf(sent).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]?.handoffId ?? "";
    expect(handoffId).not.toBe("");

    expect(
      (
        await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/review-note`, {
          method: "PUT",
          bearer: apiToken,
          body: { text: "Clarify", as: "recipient", targetRevision: 1, expectedRowVersion: 1 },
        })
      ).status,
    ).toBe(200);

    const eventsBefore = (
      jsonOf(await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/events?asUser=true`, { bearer: apiToken }))
        .data as unknown[]
    ).length;

    // 0-match and >1-match JSON bodies on API token -> 422 CONFIG_INVALID.
    for (const badBody of [
      {},
      { as: "sender", expectedRowVersion: 2 },
      { noChange: false, reason: "nope", as: "sender", expectedRowVersion: 2 },
      { noChange: true, as: "sender", expectedRowVersion: 2 },
      { noChange: true, reason: "   ", as: "sender", expectedRowVersion: 2 },
      { path: "", as: "sender", expectedRowVersion: 2 },
      { allowExternalSource: true, as: "sender", expectedRowVersion: 2 },
      { path: v2, noChange: true, reason: "both shapes", as: "sender", expectedRowVersion: 2 },
      { path: v2, reason: "mixed fields", as: "sender", expectedRowVersion: 2 },
      { noChange: true, reason: "mixed", allowExternalSource: false, as: "sender", expectedRowVersion: 2 },
    ]) {
      const res = await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/revise`, {
        method: "POST",
        bearer: apiToken,
        body: badBody,
      });
      expect(res.status, JSON.stringify(badBody)).toBe(422);
      expect(jsonOf(res), JSON.stringify(badBody)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    }

    // 0-match on UDS client -> 422 CONFIG_INVALID.
    const udsEmpty = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      body: { as: "sender", expectedRowVersion: 2 },
    });
    expect(udsEmpty.status).toBe(422);
    expect(jsonOf(udsEmpty)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // Unsupported, explicit empty, and malformed Content-Type (e.g. `; charset=utf-8`) on revise -> 422 CONFIG_INVALID (B3).
    for (const target of [loopback, uds]) {
      for (const badHeader of ["text/plain", "", "   ", "; charset=utf-8"]) {
        const badType = await sendHttp(target, `/api/v1/handoffs/${handoffId}/revise`, {
          method: "POST",
          ...(target === loopback ? { bearer: apiToken } : {}),
          contentType: badHeader,
          rawBody: JSON.stringify({ noChange: true, reason: "must not execute", as: "sender", expectedRowVersion: 2 }),
        });
        expect(badType.status, `${"socketPath" in target ? "uds" : "loopback"} ct=${JSON.stringify(badHeader)}`).toBe(
          422,
        );
        expect(jsonOf(badType)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
      }
    }

    // Multipart ReviseUpload mixing ReviseNoChange fields -> 422 CONFIG_INVALID and zero spool leak.
    const boundary = "revise-mixed-boundary";
    const mixedMultipart = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="noChange"\r\n\r\ntrue\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="v2.md"\r\nContent-Type: text/markdown\r\n\r\n# v2\r\n--${boundary}--\r\n`,
    );
    const mixedUpload = await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/revise?asUser=true`, {
      method: "POST",
      bearer: sessionToken,
      contentType: `multipart/form-data; boundary=${boundary}`,
      rawBody: mixedMultipart,
    });
    expect(mixedUpload.status).toBe(422);
    expect(jsonOf(mixedUpload)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // B2: Multipart ReviseUpload with wrong filename-bearing field name (`path`, `noChange`, `reason`, `other`)
    // or a `body` part -> 422 CONFIG_INVALID with zero mutation and full spool cleanup; UDS still returns 403 first.
    for (const wrongField of ["path", "noChange", "reason", "other"]) {
      const wrongPartBody = Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="${wrongField}"; filename="v2.md"\r\nContent-Type: text/markdown\r\n\r\n# wrong part\r\n--${boundary}--\r\n`,
      );
      const loopbackWrong = await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/revise?asUser=true`, {
        method: "POST",
        bearer: sessionToken,
        contentType: `multipart/form-data; boundary=${boundary}`,
        rawBody: wrongPartBody,
      });
      expect(loopbackWrong.status, `wrongField=${wrongField}`).toBe(422);
      expect(jsonOf(loopbackWrong), `wrongField=${wrongField}`).toMatchObject({
        ok: false,
        error: { code: "CONFIG_INVALID" },
      });

      const udsWrong = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/revise?asUser=true`, {
        method: "POST",
        contentType: `multipart/form-data; boundary=${boundary}`,
        rawBody: wrongPartBody,
      });
      expect(udsWrong.status, `uds wrongField=${wrongField}`).toBe(403);
      expect(jsonOf(udsWrong)).toMatchObject({ ok: false, error: { code: "FORBIDDEN_ACTOR" } });
    }
    const uploadsDir = join(home, "state", "uploads");
    expect(existsSync(uploadsDir) ? readdirSync(uploadsDir) : []).toEqual([]);

    // Confirm ZERO domain side effects occurred from any refused request.
    const handoffAfter = jsonOf(
      await sendHttp(loopback, `/api/v1/handoffs/${handoffId}?asUser=true`, { bearer: apiToken }),
    ).data as { revision: number; rowVersion: number; reviewState: string };
    expect(handoffAfter).toMatchObject({ revision: 1, rowVersion: 2, reviewState: "changes_requested" });
    const eventsAfter = (
      jsonOf(await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/events?asUser=true`, { bearer: apiToken }))
        .data as unknown[]
    ).length;
    expect(eventsAfter).toBe(eventsBefore);

    // B2 positive: all 3 valid revise shapes execute cleanly in sequence.
    // 1) ReviseNoChange on UDS client (rowVersion 2 -> 3, revision stays 1).
    const okNoChange = await sendHttp(uds, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      body: { noChange: true, reason: "Clarified", as: "sender", expectedRowVersion: 2 },
    });
    expect(okNoChange.status).toBe(200);
    expect(jsonOf(okNoChange).data).toMatchObject({ revision: 1, rowVersion: 3 });

    // 2) ReviseUpload on loopback session with field name="file" (rowVersion 3 -> 4, revision 1 -> 2).
    const validUploadBody = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="expectedRowVersion"\r\n\r\n3\r\n--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="v2-upload.md"\r\nContent-Type: text/markdown\r\n\r\n# v2 uploaded\r\n--${boundary}--\r\n`,
    );
    const okUpload = await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/revise?asUser=true`, {
      method: "POST",
      bearer: sessionToken,
      contentType: `multipart/form-data; boundary=${boundary}`,
      rawBody: validUploadBody,
    });
    expect(okUpload.status).toBe(200);
    expect(jsonOf(okUpload).data).toMatchObject({ revision: 2, rowVersion: 4 });

    // 3) ReviseByPath on loopback API token (rowVersion 4 -> 5, revision 2 -> 3).
    const okByPath = await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: apiToken,
      body: { path: v2, as: "sender", expectedRowVersion: 4 },
    });
    expect(okByPath.status).toBe(200);
    expect(jsonOf(okByPath).data).toMatchObject({ revision: 3, rowVersion: 5 });

    // Multi-shape Memo routes: explicit empty/malformed/unsupported Content-Type -> 422 CONFIG_INVALID (B3),
    // while JSON malformed UTF-8 / invalid JSON / >512 KiB preserve 422 MEMO_INVALID_INPUT and 413 MEMO_TOO_LARGE.
    for (const badHeader of ["text/plain", "", "   ", "; charset=utf-8"]) {
      const memoBadType = await sendHttp(loopback, "/api/v1/memos", {
        method: "POST",
        bearer: apiToken,
        contentType: badHeader,
        rawBody: JSON.stringify({ projectId: senderId, title: "Must not create", body: "Blocked" }),
      });
      expect(memoBadType.status, `memo POST ct=${JSON.stringify(badHeader)}`).toBe(422);
      expect(jsonOf(memoBadType)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    }

    const memoInvalidUtf8 = await sendHttp(loopback, "/api/v1/memos", {
      method: "POST",
      bearer: apiToken,
      contentType: "application/json",
      rawBody: Buffer.from([0xff]),
    });
    expect(memoInvalidUtf8.status).toBe(422);
    expect(jsonOf(memoInvalidUtf8)).toMatchObject({ ok: false, error: { code: "MEMO_INVALID_INPUT" } });

    const memoTooLarge = await sendHttp(loopback, "/api/v1/memos", {
      method: "POST",
      bearer: apiToken,
      contentType: "application/json",
      rawBody: Buffer.alloc(512 * 1024 + 1, 0x20),
    });
    expect(memoTooLarge.status).toBe(413);
    expect(jsonOf(memoTooLarge)).toMatchObject({ ok: false, error: { code: "MEMO_TOO_LARGE" } });

    // Create a Memo cleanly and verify PATCH /api/v1/memos/{id} refuses explicit empty/malformed/unsupported Content-Type.
    const createdMemo = await sendHttp(loopback, "/api/v1/memos", {
      method: "POST",
      bearer: apiToken,
      body: { projectId: senderId, title: "Valid Memo", body: "Hello" },
    });
    expect(createdMemo.status).toBe(200);
    const memoId = (jsonOf(createdMemo).data as { memo: { id: string } }).memo.id;
    for (const badHeader of ["application/xml", "", "   ", "; charset=utf-8"]) {
      const memoPatchBadType = await sendHttp(loopback, `/api/v1/memos/${memoId}`, {
        method: "PATCH",
        bearer: apiToken,
        contentType: badHeader,
        rawBody: JSON.stringify({ expectedRowVersion: 1, title: "Must not update" }),
      });
      expect(memoPatchBadType.status, `memo PATCH ct=${JSON.stringify(badHeader)}`).toBe(422);
      expect(jsonOf(memoPatchBadType)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    }
  });

  it("reserves inFlightKeys before awaiting loopback JSON revise body so overlapping keyed streams serialize with 409 (B1)", async () => {
    const { home, port, apiToken } = await startFixture();
    const loopback = { host: "127.0.0.1", port };

    const senderDir = join(home, "sender-b1");
    const recipientDir = join(home, "recipient-b1");
    mkdirSync(senderDir, { recursive: true });
    mkdirSync(recipientDir, { recursive: true });
    const v1 = join(senderDir, "v1.md");
    writeFileSync(v1, "# v1\n", "utf8");

    expect(
      (
        await sendHttp(loopback, "/api/v1/projects", {
          method: "POST",
          bearer: apiToken,
          body: { name: "B1 Sender", dir: senderDir, asUser: true },
        })
      ).status,
    ).toBe(201);
    expect(
      (
        await sendHttp(loopback, "/api/v1/projects", {
          method: "POST",
          bearer: apiToken,
          body: { name: "B1 Recipient", dir: recipientDir, asUser: true },
        })
      ).status,
    ).toBe(201);

    const sent = await sendHttp(loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["b1-recipient"], title: "B1 Brief", path: v1, senderPath: senderDir, as: "b1-sender" },
    });
    expect(sent.status).toBe(201);
    const handoffId = (jsonOf(sent).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]?.handoffId ?? "";
    expect(handoffId).not.toBe("");

    expect(
      (
        await sendHttp(loopback, `/api/v1/handoffs/${handoffId}/review-note`, {
          method: "PUT",
          bearer: apiToken,
          body: { text: "Clarify B1", as: "b1-recipient", targetRevision: 1, expectedRowVersion: 1 },
        })
      ).status,
    ).toBe(200);

    const sharedKey = "b1-loopback-overlap-key";
    const fullPayload = JSON.stringify({
      noChange: true,
      reason: "Slow first request",
      as: "b1-sender",
      expectedRowVersion: 2,
    });
    const splitAt = Math.floor(fullPayload.length / 2);

    // Start first keyed loopback JSON revise and pause mid-body so the handler is awaiting body chunks.
    const firstResponsePromise = new Promise<HttpResult>((resolve, reject) => {
      const req1 = httpRequest(
        {
          host: "127.0.0.1",
          port,
          path: `/api/v1/handoffs/${handoffId}/revise`,
          method: "POST",
          headers: {
            host: `127.0.0.1:${port}`,
            authorization: `Bearer ${apiToken}`,
            "content-type": "application/json",
            "idempotency-key": sharedKey,
            "content-length": String(Buffer.byteLength(fullPayload)),
          },
          agent: false,
        },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (chunk: Buffer) => chunks.push(chunk));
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
      req1.write(fullPayload.slice(0, splitAt));
      // Give the daemon one turn to receive headers + first chunk and reserve inFlightKeys,
      // then fire the overlapping second request before finishing req1.
      setTimeout(() => {
        void (async () => {
          try {
            const second = await new Promise<HttpResult>((resolve2, reject2) => {
              const req2 = httpRequest(
                {
                  host: "127.0.0.1",
                  port,
                  path: `/api/v1/handoffs/${handoffId}/revise`,
                  method: "POST",
                  headers: {
                    host: `127.0.0.1:${port}`,
                    authorization: `Bearer ${apiToken}`,
                    "content-type": "application/json",
                    "idempotency-key": sharedKey,
                    "content-length": String(Buffer.byteLength(fullPayload)),
                  },
                  agent: false,
                },
                (res2) => {
                  const chunks2: Buffer[] = [];
                  res2.on("data", (c: Buffer) => chunks2.push(c));
                  res2.on("end", () =>
                    resolve2({
                      status: res2.statusCode ?? 0,
                      headers: res2.headers,
                      body: Buffer.concat(chunks2).toString("utf8"),
                    }),
                  );
                },
              );
              req2.on("error", reject2);
              req2.end(fullPayload);
            });
            expect(second.status).toBe(409);
            expect(jsonOf(second)).toMatchObject({ ok: false, error: { code: "IDEMPOTENCY_CONFLICT" } });
            req1.end(fullPayload.slice(splitAt));
          } catch (error) {
            req1.destroy();
            reject(error);
          }
        })();
      }, 40);
    });

    const first = await firstResponsePromise;
    expect(first.status).toBe(200);
    expect(jsonOf(first).data).toMatchObject({ handoffId, revision: 1, rowVersion: 3, replayed: false });

    // Confirm inFlightKeys was released in finally: subsequent identical keyed call replays cleanly.
    const replay = await new Promise<HttpResult>((resolve, reject) => {
      const req3 = httpRequest(
        {
          host: "127.0.0.1",
          port,
          path: `/api/v1/handoffs/${handoffId}/revise`,
          method: "POST",
          headers: {
            host: `127.0.0.1:${port}`,
            authorization: `Bearer ${apiToken}`,
            "content-type": "application/json",
            "idempotency-key": sharedKey,
            "content-length": String(Buffer.byteLength(fullPayload)),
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
      req3.on("error", reject);
      req3.end(fullPayload);
    });
    expect(replay.status).toBe(200);
    expect(jsonOf(replay).data).toMatchObject({ handoffId, revision: 1, rowVersion: 3, replayed: true });
  });
});

describe("Side-effect-free GET /api/v1/backup/status (TE03, SVC-005)", () => {
  it("reads backup status over UDS and loopback without draining pending_fs_ops, activating staged files, or sweeping fetch-cache", async () => {
    const { home, port, apiToken, running } = await startFixture();
    const loopback = { host: "127.0.0.1", port };
    const uds = { socketPath: running.socketPath };

    // Plant genuine pending startup-maintenance work:
    // 1. A staged file under <vault>/staging/ plus a pending_fs_ops activate row in SQLite.
    // 2. An old file under <home>/state/fetch-cache/.
    const stagingDir = join(home, "vault", "staging");
    const stagedFile = join(stagingDir, "pending-artifact.staged");
    mkdirSync(stagingDir, { recursive: true });
    writeFileSync(stagedFile, "unactivated bytes\n", "utf8");

    const fetchCacheDir = join(home, "state", "fetch-cache");
    const cachedFile = join(fetchCacheDir, "deadbeef.txt");
    mkdirSync(fetchCacheDir, { recursive: true });
    writeFileSync(cachedFile, "cached inline bytes\n", "utf8");
    // Backdate mtime well past the 24h gc.graceHours sweep window (B4) so any
    // accidental startup cache sweep would delete this file and fail the test.
    const expiredAt = new Date("2020-01-01T00:00:00.000Z");
    utimesSync(cachedFile, expiredAt, expiredAt);

    const db = openNodeDaemonDatabase(join(home, "state"));
    try {
      db.prepare(
        `INSERT INTO pending_fs_ops (id, op, from_path, to_path, artifact_id, created_at)
         VALUES (?, 'activate', ?, ?, NULL, ?)`,
      ).run(
        "te03-pending-intent",
        "staging/pending-artifact.staged",
        "artifacts/2026/12/te03-artifact.md",
        "2020-01-01T00:00:00.000Z",
      );
      const pendingBefore = db.prepare("SELECT * FROM pending_fs_ops ORDER BY id").all();
      const eventsBefore = db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number };

      // Poll GET /api/v1/backup/status (and describe/operations) across both UDS and loopback.
      for (const res of [
        await sendHttp(uds, "/api/v1/backup/status"),
        await sendHttp(loopback, "/api/v1/backup/status", { bearer: apiToken }),
        await sendHttp(uds, "/aquarium/v1/describe"),
        await sendHttp(uds, "/aquarium/v1/operations"),
      ]) {
        expect(res.status).toBe(200);
      }

      const statusPayload = jsonOf(await sendHttp(uds, "/api/v1/backup/status"));
      expect(statusPayload).toMatchObject({
        ok: true,
        data: {
          lastAttempt: null,
          lastSuccess: null,
          lastCommit: null,
          lastPush: null,
          lastFailure: null,
          schedule: { enabled: false },
        },
      });

      // Verify pending maintenance work was completely untouched.
      const pendingAfter = db.prepare("SELECT * FROM pending_fs_ops ORDER BY id").all();
      const eventsAfter = db.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number };
      expect(pendingAfter).toEqual(pendingBefore);
      expect(eventsAfter).toEqual(eventsBefore);
      expect(existsSync(stagedFile)).toBe(true);
      expect(existsSync(join(home, "vault", "artifacts/2026/12/te03-artifact.md"))).toBe(false);
      expect(existsSync(cachedFile)).toBe(true);

      // B4: Read-only vault admission still enforces live vault-move.lock (423 SERVICE_PAUSED)
      // and Vault marker validation (409 VAULT_INTEGRITY_ERROR) without mutating pending work.
      const moveLockPath = join(home, "run", "vault-move.lock");
      writeFileSync(
        moveLockPath,
        `${JSON.stringify({ pid: process.pid, startedAt: new Date().toISOString(), hostname: "test-host" })}\n`,
        "utf8",
      );
      try {
        const paused = await sendHttp(uds, "/api/v1/backup/status");
        expect(paused.status).toBe(423);
        expect(jsonOf(paused)).toMatchObject({ ok: false, error: { code: "SERVICE_PAUSED" } });
      } finally {
        rmSync(moveLockPath, { force: true });
      }

      const markerPath = join(home, "vault", ".sorage-vault.json");
      const originalMarker = readFileSync(markerPath, "utf8");
      writeFileSync(markerPath, "{corrupt-marker", "utf8");
      try {
        const corrupt = await sendHttp(uds, "/api/v1/backup/status");
        expect(corrupt.status).toBe(409);
        expect(jsonOf(corrupt)).toMatchObject({ ok: false, error: { code: "VAULT_INTEGRITY_ERROR" } });
      } finally {
        writeFileSync(markerPath, originalMarker, "utf8");
      }

      // Pending work remains untouched even after admission refusals.
      expect(db.prepare("SELECT * FROM pending_fs_ops ORDER BY id").all()).toEqual(pendingBefore);
      expect(existsSync(stagedFile)).toBe(true);
      expect(existsSync(cachedFile)).toBe(true);
    } finally {
      db.close();
    }
  });
});
