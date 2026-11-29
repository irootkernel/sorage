import { DatabaseSync } from "node:sqlite";
import { spawnSync } from "node:child_process";
import {
  appendFileSync,
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { tmpdir } from "node:os";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import * as handoffCommandPorts from "@sorage/adapters/src/handoff-command-ports";
import { openNodeDaemonDatabase } from "@sorage/adapters/src/daemon-command-ports";
import * as sqliteConnections from "@sorage/adapters/src/sqlite/connection";
import {
  createNodeApiTokenStore,
  createNodeTokenEntropy,
  createNodeWebSecretStore,
} from "@sorage/adapters/src/token-store";
import { appError, err, initializeInstallation, knownSchemaMaximum } from "@sorage/core";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { createSessionService } from "../../src/auth";
import { createDomainRoutes } from "../../src/domain-routes";
import type { RouteEntryInternal } from "../../src/route-kit";
import { createDaemonConfigService } from "../../src/runtime";
import { createDaemonServer } from "../../src/server";

/**
 * The TASK-046 domain surface over a real socket and a real installation: every
 * route calls the same core use case its CLI command calls, the actor is named
 * explicitly, path-based imports stay CLI-token-only (API-004), the Idempotency-Key
 * replay runs before the Row Version check (API-012), and Artifact content answers
 * Range with the recorded SHA-256 as its ETag.
 */
const home = mkdtempSync(join(tmpdir(), "sorage-domain-routes-"));
const senderDir = join(home, "sender");
const recipientDir = join(home, "recipient");
mkdirSync(senderDir, { recursive: true });
mkdirSync(recipientDir, { recursive: true });
writeFileSync(join(senderDir, "brief.md"), "# The integration brief\n");

let port = 0;
let apiToken: string;
let handoffId = "";
let rowVersion = 1;
let revision = 1;
const closer: Array<() => void> = [];

function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.listen(0, "127.0.0.1", () => {
      const free = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(free));
    });
    probe.on("error", reject);
  });
}

interface TestResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function call(
  path: string,
  init?: {
    method?: string;
    bearer?: string | null;
    body?: unknown;
    extra?: Record<string, string | string[]>;
    rawBody?: Buffer;
  },
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const headers: Record<string, string | string[]> = {
      host: `127.0.0.1:${port}`,
      ...(init?.bearer !== undefined && init?.bearer !== null ? { authorization: `Bearer ${init.bearer}` } : {}),
      ...(init?.extra ?? {}),
    };
    const payload =
      init?.rawBody !== undefined ? init.rawBody : init?.body === undefined ? null : JSON.stringify(init.body);
    if (payload !== null && init?.rawBody === undefined) headers["content-type"] = "application/json";
    const outgoing = httpRequest(
      // Blocking database fixtures can outlive a pooled socket's idle timeout.
      { host: "127.0.0.1", port, path, method: init?.method ?? "GET", headers, agent: false },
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
    outgoing.on("error", (error) => {
      error.message += ` (${init?.method ?? "GET"} ${path}; reusedSocket=${outgoing.reusedSocket})`;
      reject(error);
    });
    if (payload !== null) outgoing.write(payload);
    outgoing.end();
  });
}

function json(response: TestResponse) {
  return JSON.parse(response.body);
}

/** A second server on its own port, for one self-contained describe's routes. */
async function serveRoutes(
  routes: RouteEntryInternal[],
): Promise<{ address: string; portNumber: number; close: () => Promise<void> }> {
  const freePortNumber = await freePort();
  const stateDir = join(home, "state");
  const tokenStore = createNodeApiTokenStore({ stateDir });
  tokenStore.ensure();
  const sessionAuth = createSessionService({
    token: tokenStore,
    webSecret: createNodeWebSecretStore({ stateDir, clock: { now: () => new Date() } }),
    entropy: createNodeTokenEntropy(),
  });
  const server = createDaemonServer({
    host: "127.0.0.1",
    port: freePortNumber,
    endpoints: { installationId: "x", version: "9.9.99-contention" },
    auth: sessionAuth,
    tokenRotate: () => tokenStore.rotate(),
    config: createDaemonConfigService({
      host: "127.0.0.1",
      port: freePortNumber,
      startedAt: "2026-08-30T00:00:00.000Z",
    }),
    domainRoutes: routes,
  });
  await new Promise<void>((resolve) => server.listen(freePortNumber, "127.0.0.1", resolve));
  return {
    portNumber: freePortNumber,
    address: "127.0.0.1",
    close: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
      }),
  };
}

function callPort(
  portNumber: number,
  path: string,
  init?: { method?: string; bearer?: string | null; body?: unknown },
): Promise<TestResponse> {
  return new Promise((resolve, reject) => {
    const payload = init?.body === undefined ? null : JSON.stringify(init.body);
    const outgoing = httpRequest(
      {
        host: "127.0.0.1",
        port: portNumber,
        path,
        method: init?.method ?? "GET",
        agent: false,
        headers: {
          ...(init?.bearer !== undefined && init?.bearer !== null ? { authorization: `Bearer ${init.bearer}` } : {}),
          ...(payload !== null ? { "content-type": "application/json" } : {}),
        },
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
    if (payload !== null) outgoing.write(payload);
    outgoing.end();
  });
}

beforeAll(async () => {
  process.env.SORAGE_HOME = home;
  const init = initializeInstallation(createNodeInitPorts(), { vaultPath: join(home, "vault") });
  expect(init.ok).toBe(true);
  port = await freePort();
  const stateDir = join(home, "state");
  const tokenStore = createNodeApiTokenStore({ stateDir });
  tokenStore.ensure();
  apiToken = tokenStore.read() as string;
  const auth = createSessionService({
    token: tokenStore,
    webSecret: createNodeWebSecretStore({ stateDir, clock: { now: () => new Date() } }),
    entropy: createNodeTokenEntropy(),
  });
  const server = createDaemonServer({
    host: "127.0.0.1",
    port,
    endpoints: { installationId: init.ok ? init.value.installationId : "x", version: "9.9.99-domain" },
    auth,
    tokenRotate: () => tokenStore.rotate(),
    config: createDaemonConfigService({ host: "127.0.0.1", port, startedAt: "2026-08-30T00:00:00.000Z" }),
    domainRoutes: createDomainRoutes({}),
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  closer.push(() => server.close());
});

afterAll(() => {
  for (const close of closer) close();
  delete process.env.SORAGE_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe("the actor rule", () => {
  it("refuses a request that names no acting context", async () => {
    const response = await call("/api/v1/handoffs", { bearer: apiToken });
    expect(response.status).toBe(403);
    expect(json(response)).toMatchObject({ error: { code: "FORBIDDEN_ACTOR" } });
  });
});

describe("the project surface", () => {
  it("registers, lists, shows, renames, binds, and archives through the routes", async () => {
    const created = await call("/api/v1/projects", {
      method: "POST",
      bearer: apiToken,
      body: { name: "Web App", dir: recipientDir, asUser: true },
    });
    expect(created.status).toBe(201);
    expect(json(created).data.project.slug).toBe("web-app");

    const listed = await call("/api/v1/projects", { bearer: apiToken });
    expect(json(listed).data).toHaveLength(1);

    const shown = await call("/api/v1/projects/web-app", { bearer: apiToken });
    expect(json(shown).data.project.slug).toBe("web-app");

    const renamed = await call("/api/v1/projects/web-app", {
      method: "PATCH",
      bearer: apiToken,
      body: { name: "Web App 2", asUser: true },
    });
    expect(json(renamed).data.displayName).toBe("Web App 2");

    const bound = await call("/api/v1/projects/web-app/bindings", {
      method: "POST",
      bearer: apiToken,
      body: { dir: senderDir, asUser: true },
    });
    expect(bound.status).toBe(201);

    const resolved = await call("/api/v1/projects/resolve", {
      method: "POST",
      bearer: apiToken,
      body: { path: recipientDir },
    });
    expect(resolved.status).toBe(200);
    expect(json(resolved).data.kind).toBe("registered_project");

    const archived = await call("/api/v1/projects/web-app/archive", { method: "POST", bearer: apiToken });
    expect(archived.status).toBe(200);
    expect(json(archived).data.status).toBe("archived");
    const unarchived = await call("/api/v1/projects/web-app/unarchive", { method: "POST", bearer: apiToken });
    expect(unarchived.status).toBe(200);
    expect(json(unarchived).data.status).toBe("active");
  });
});

describe("the handoff lifecycle", () => {
  it("creates from a path with the CLI token and refuses a session token", async () => {
    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "Brief", path: join(senderDir, "brief.md"), asUser: true },
    });
    expect(created.status).toBe(201);
    handoffId = String(json(created).data.handoffs[0].handoffId ?? json(created).data.handoffs[0].id);
    expect(typeof handoffId).toBe("string");
    revision = 1;
    rowVersion = 1;

    // A browser session cannot use the path-based import (API-004).
    const secret = createNodeWebSecretStore({
      stateDir: join(home, "state"),
      clock: { now: () => new Date() },
    }).issue();
    expect(secret.ok).toBe(true);
    if (!secret.ok) return;
    const exchanged = await call("/api/v1/session", {
      method: "POST",
      body: { secret: secret.value.secret },
    });
    const sessionToken = json(exchanged).data.token as string;
    const refused = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: sessionToken,
      body: { to: ["web-app"], title: "Brief", path: join(senderDir, "brief.md"), asUser: true },
    });
    expect(refused.status).toBe(403);
    expect(json(refused)).toMatchObject({ error: { code: "FORBIDDEN_ACTOR" } });
  });

  it("lists, reads, and serves Artifact content with Range and ETag", async () => {
    const inbox = await call(`/api/v1/handoffs?as=web-app`, { bearer: apiToken });
    expect(json(inbox).data.handoffs.length).toBeGreaterThanOrEqual(1);

    const detail = await call(`/api/v1/handoffs/${handoffId}?as=web-app`, { bearer: apiToken });
    expect(json(detail).data.id).toBe(handoffId);

    const content = await call(`/api/v1/handoffs/${handoffId}/artifact/content?as=web-app`, { bearer: apiToken });

    expect(content.status).toBe(200);
    const etag = String(content.headers.etag);
    expect(etag).toMatch(/^"[0-9a-f]{64}"$/);
    expect(content.headers["accept-ranges"]).toBe("bytes");
    // Section 11.2: a .md Artifact serves as inline UTF-8 text for preview, so it
    // carries no attachment disposition; only non-previewable bytes do.
    expect(content.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(content.headers["content-disposition"]).toBeUndefined();

    const partial = await call(`/api/v1/handoffs/${handoffId}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: "bytes=0-3" },
    });
    expect(partial.status).toBe(206);
    expect(partial.body).toBe("# Th");
    expect(partial.headers["content-range"]).toBe(`bytes 0-3/${content.body.length}`);

    // A suffix range serves the final N bytes, never a range from zero (section 18.4).
    const size = content.body.length;
    const suffix = await call(`/api/v1/handoffs/${handoffId}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: `bytes=-${Math.min(6, size)}` },
    });
    expect(suffix.status).toBe(206);
    expect(suffix.body).toBe(content.body.slice(-6));
    expect(suffix.headers["content-range"]).toBe(`bytes ${size - 6}-${size - 1}/${size}`);

    // A suffix that covers the whole file serves it all; bytes=-0 is unsatisfiable.
    const whole = await call(`/api/v1/handoffs/${handoffId}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: `bytes=-${size + 100}` },
    });
    expect(whole.status).toBe(206);
    expect(whole.body).toBe(content.body);
    expect(whole.headers["content-range"]).toBe(`bytes 0-${size - 1}/${size}`);
    const unsatisfiable = await call(`/api/v1/handoffs/${handoffId}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: "bytes=-0" },
    });
    expect(unsatisfiable.status).toBe(416);

    // A non-previewable Artifact serves as an attachment under its original name.
    writeFileSync(join(senderDir, "render.png"), "\u0089PNG-render-bytes");
    const binary = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "Render", path: join(senderDir, "render.png"), asUser: true },
    });
    expect(binary.status).toBe(201);
    const binaryId = json(binary).data.handoffs[0].handoffId as string;
    const served = await call(`/api/v1/handoffs/${binaryId}/artifact/content?as=web-app`, { bearer: apiToken });
    expect(served.status).toBe(200);
    expect(served.headers["content-type"]).toBe("application/octet-stream");
    expect(String(served.headers["content-disposition"])).toContain('attachment; filename="render.png"');

    // The User participates in every Handoff; this is an authorized control.
    const user = await call(`/api/v1/handoffs/${handoffId}?asUser=true`, { bearer: apiToken });
    expect(user.status).toBe(200);
  });

  it("runs the review loop through the routes with the documented conflicts", async () => {
    const noted = await call(`/api/v1/handoffs/${handoffId}/review-note`, {
      method: "PUT",
      bearer: apiToken,
      body: { text: "Tighten the intro", as: "web-app", targetRevision: revision, expectedRowVersion: rowVersion },
    });
    expect(noted.status).toBe(200);
    rowVersion = json(noted).data.handoff.rowVersion;

    const withdrawn = await call(`/api/v1/handoffs/${handoffId}/review-note/withdraw`, {
      method: "POST",
      bearer: apiToken,
      body: { as: "web-app", expectedRowVersion: rowVersion },
    });
    expect(withdrawn.status).toBe(200);
    rowVersion = json(withdrawn).data.handoff.rowVersion;

    // With no Note left, the stale expectation surfaces as the documented conflict.
    const stale = await call(`/api/v1/handoffs/${handoffId}/accept`, {
      method: "POST",
      bearer: apiToken,
      body: { expectedRevision: revision, expectedRowVersion: rowVersion - 1, as: "web-app" },
    });
    expect(stale.status).toBe(409);
    expect(json(stale)).toMatchObject({ error: { code: "ROW_VERSION_CONFLICT" } });

    const accepted = await call(`/api/v1/handoffs/${handoffId}/accept`, {
      method: "POST",
      bearer: apiToken,
      body: { expectedRevision: revision, expectedRowVersion: rowVersion, as: "web-app" },
    });
    expect(accepted.status).toBe(200);
    expect(json(accepted).data.reviewState).toBe("accepted");

    const terminal = await call(`/api/v1/handoffs/${handoffId}/pin`, {
      method: "POST",
      bearer: apiToken,
      body: { asUser: true },
    });
    expect(terminal.status).toBe(200);
  });

  it("rejects missing terminal expectations honestly instead of a bogus conflict", async () => {
    // A fresh awaiting Handoff whose expectations nobody moved.
    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "Honest", body: "expectations", asUser: true },
    });
    expect(created.status).toBe(201);
    const id = json(created).data.handoffs[0].handoffId as string;

    // accept without expectedRevision is malformed input, not a stale read.
    const acceptMissing = await call(`/api/v1/handoffs/${id}/accept`, {
      method: "POST",
      bearer: apiToken,
      body: { expectedRowVersion: 1, as: "web-app" },
    });
    expect(acceptMissing.status).toBe(422);
    expect(json(acceptMissing)).toMatchObject({ error: { code: "CONFIG_INVALID" } });

    const declineMissing = await call(`/api/v1/handoffs/${id}/decline`, {
      method: "POST",
      bearer: apiToken,
      body: { reason: "why", as: "web-app" },
    });
    expect(declineMissing.status).toBe(422);
    expect(json(declineMissing)).toMatchObject({ error: { code: "CONFIG_INVALID" } });

    const nonNumeric = await call(`/api/v1/handoffs/${id}/accept`, {
      method: "POST",
      bearer: apiToken,
      body: { expectedRevision: "2", expectedRowVersion: 1, as: "web-app" },
    });
    expect(nonNumeric.status).toBe(422);
    expect(json(nonNumeric)).toMatchObject({ error: { code: "CONFIG_INVALID" } });
  });

  it("revises through a browser multipart upload and records the uploaded filename", async () => {
    // A fresh User-sent Handoff so the same actor may revise it.
    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "Revise me", body: "first", asUser: true },
    });
    expect(created.status).toBe(201);
    const id = json(created).data.handoffs[0].handoffId as string;
    expect(id).not.toBe("");

    const noted = await call(`/api/v1/handoffs/${id}/review-note`, {
      method: "PUT",
      bearer: apiToken,
      body: { text: "Tighten", as: "web-app", targetRevision: 1, expectedRowVersion: 1 },
    });
    expect(noted.status).toBe(200);

    // The note endpoint returns the current Note with its author kind while one exists.
    const noteWhilePresent = await call(`/api/v1/handoffs/${id}/review-note?asUser=true`, { bearer: apiToken });
    expect(noteWhilePresent.status).toBe(200);
    expect(json(noteWhilePresent).data).toMatchObject({ body: "Tighten", authorKind: "registered_project" });

    // A browser session token: section 18.5 documents the multipart shape for the
    // browser, so the route must accept it rather than the CLI token only.
    const secret = createNodeWebSecretStore({
      stateDir: join(home, "state"),
      clock: { now: () => new Date() },
    }).issue();
    expect(secret.ok).toBe(true);
    if (!secret.ok) return;
    const exchanged = await call("/api/v1/session", { method: "POST", body: { secret: secret.value.secret } });
    const browser = json(exchanged).data.token as string;

    const boundary = "revise-boundary-1a";
    const multipartBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="expectedRowVersion"\r\n\r\n2\r\n`),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="revision.md"\r\nContent-Type: text/markdown\r\n\r\n`,
      ),
      Buffer.from("# revised through the browser\n"),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const revised = await call(`/api/v1/handoffs/${id}/revise?asUser=true`, {
      method: "POST",
      bearer: browser,
      rawBody: multipartBody,
      extra: { "content-type": `multipart/form-data; boundary=${boundary}` },
    });
    expect(revised.status).toBe(200);
    expect(json(revised).data.revision).toBe(2);
    expect(json(revised).data.reviewState).toBe("awaiting_recipient");

    // The revision resolved the Note, so the endpoint now reads null, and the
    // bounded timeline carries the revision events with their actor kinds.
    const noteAfter = await call(`/api/v1/handoffs/${id}/review-note?asUser=true`, { bearer: apiToken });
    expect(noteAfter.status).toBe(200);
    expect(json(noteAfter).data).toBeNull();
    const timeline = await call(`/api/v1/handoffs/${id}/events?asUser=true`, { bearer: apiToken });
    expect(timeline.status).toBe(200);
    const types = json(timeline).data.map((entry: { eventType: string }) => entry.eventType);
    expect(types).toContain("HANDOFF_REVISED");
    expect(types).toContain("REVIEW_NOTE_RESOLVED");

    // The spool path is opaque, so the browser's filename is what gets recorded.
    const detail = await call(`/api/v1/handoffs/${id}?asUser=true`, { bearer: apiToken });
    expect(json(detail).data.currentArtifact.originalName).toBe("revision.md");
    expect(json(detail).data.currentArtifact.mimeType).toBe("text/markdown");
  });
});

describe("the Idempotency-Key replay (API-012)", () => {
  it("refuses empty, duplicate, and header/body conflicting keys after authentication", async () => {
    const path = "/api/v1/handoffs/import-path";
    const body = { to: ["web-app"], title: "Key admission", body: "One", asUser: true, idempotencyKey: "body-key" };
    for (const key of [" ", ["one", "two"], "different-key"]) {
      const refused = await call(path, {
        method: "POST",
        bearer: apiToken,
        extra: { "idempotency-key": key },
        body,
      });
      expect(refused.status, refused.body).toBe(422);
      expect(json(refused).error.code).toBe("CONFIG_INVALID");
    }
    const valid = await call(path, {
      method: "POST",
      bearer: apiToken,
      extra: { "idempotency-key": "body-key" },
      body: { ...body, idempotencyKey: " body-key " },
    });
    expect(valid.status, valid.body).toBe(201);
  });

  it("applies sender and recipient filters and binds both to the listing cursor", async () => {
    const parties = ["Filter Sender", "Filter Receiver", "Filter Other"];
    for (const name of parties) {
      const dir = join(home, name);
      mkdirSync(dir, { recursive: true });
      const result = await call("/api/v1/projects", {
        method: "POST",
        bearer: apiToken,
        body: { name, dir, asUser: true },
      });
      expect(result.status, result.body).toBe(201);
    }
    for (const [as, to, title] of [
      ["filter-sender", "filter-receiver", "First matching"],
      ["filter-sender", "filter-receiver", "Second matching"],
      ["filter-sender", "filter-other", "Other recipient"],
      ["filter-other", "filter-receiver", "Other sender"],
    ]) {
      const result = await call("/api/v1/handoffs/import-path", {
        method: "POST",
        bearer: apiToken,
        body: { to: [to], title, body: title, as },
      });
      expect(result.status, result.body).toBe(201);
    }
    const root = "/api/v1/handoffs?asUser=true";
    const sender = await call(`${root}&sender=filter-sender`, { bearer: apiToken });
    expect(
      json(sender)
        .data.handoffs.map((h: { title: string }) => h.title)
        .sort(),
    ).toEqual(["First matching", "Other recipient", "Second matching"]);
    const recipient = await call(`${root}&recipient=filter-receiver`, { bearer: apiToken });
    expect(
      json(recipient)
        .data.handoffs.map((h: { title: string }) => h.title)
        .sort(),
    ).toEqual(["First matching", "Other sender", "Second matching"]);
    const sameFilters = `${root}&sender=filter-sender&recipient=filter-receiver&limit=1`;
    const page = await call(sameFilters, { bearer: apiToken });
    expect(page.status).toBe(200);
    const firstPage = json(page).data;
    expect(firstPage.handoffs).toHaveLength(1);
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    expect(firstPage.nextCursor).not.toBe("");
    const cursor = encodeURIComponent(firstPage.nextCursor);
    const next = await call(`${sameFilters}&cursor=${cursor}`, { bearer: apiToken });
    expect(next.status).toBe(200);
    const nextPage = json(next).data;
    expect(nextPage.handoffs).toHaveLength(1);
    expect([firstPage.handoffs[0].title, nextPage.handoffs[0].title].sort()).toEqual([
      "First matching",
      "Second matching",
    ]);
    expect(nextPage.nextCursor).toBeNull();
    for (const filters of [
      "sender=filter-other&recipient=filter-receiver",
      "sender=filter-sender&recipient=filter-other",
    ]) {
      const mismatch = await call(`${root}&${filters}&limit=1&cursor=${cursor}`, { bearer: apiToken });
      expect(json(mismatch).error.code).toBe("CURSOR_INVALID");
    }
  });

  it("replays an identical deletion approval and conflicts when confirmPinned changes", async () => {
    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "Deletion receipt", body: "Once", asUser: true },
    });
    expect(created.status, created.body).toBe(201);
    const handoff = `/api/v1/handoffs/${json(created).data.handoffs[0].handoffId}`;
    const accepted = await call(`${handoff}/accept`, {
      method: "POST",
      bearer: apiToken,
      body: { as: "web-app", expectedRevision: 1, expectedRowVersion: 1 },
    });
    expect(accepted.status, accepted.body).toBe(200);
    const requested = await call(`${handoff}/deletion-request`, {
      method: "POST",
      bearer: apiToken,
      body: { as: "web-app", expectedRowVersion: 2 },
    });
    expect(requested.status, requested.body).toBe(200);
    const request = {
      method: "POST",
      bearer: apiToken,
      extra: { "idempotency-key": "task161-deletion-receipt" },
      body: { asUser: true, confirm: true, expectedRowVersion: 3 },
    };
    const first = await call(`${handoff}/deletion-approve`, request);
    expect(first.status, first.body).toBe(200);
    expect(json(first).data.deleted).toBe(true);
    const same = await call(`${handoff}/deletion-approve`, request);
    expect(same.status, same.body).toBe(200);
    expect(json(same).data).toEqual({ ...json(first).data, replayed: true });
    const changed = await call(`${handoff}/deletion-approve`, {
      ...request,
      body: { ...request.body, confirmPinned: json(first).data.handoffId },
    });
    expect(changed.status, changed.body).toBe(409);
    expect(json(changed).error.code).toBe("IDEMPOTENCY_CONFLICT");
  });

  it("does not replay a different HTTP sender under the same key", async () => {
    const alphaDir = join(home, "sender-alpha");
    const gammaDir = join(home, "sender-gamma");
    mkdirSync(alphaDir, { recursive: true });
    mkdirSync(gammaDir, { recursive: true });
    for (const [name, dir] of [
      ["Replay Alpha", alphaDir],
      ["Replay Gamma", gammaDir],
    ]) {
      const created = await call("/api/v1/projects", {
        method: "POST",
        bearer: apiToken,
        body: { name, dir, asUser: true },
      });
      expect(created.status).toBe(201);
    }
    const key = "bda34afb-23fa-48b5-9069-4aa6719cff84";
    const request = {
      method: "POST",
      bearer: apiToken,
      extra: { "idempotency-key": key },
      body: { to: ["web-app"], title: "Sender", body: "Same" },
    };
    const first = await call("/api/v1/handoffs/import-path?as=replay-alpha", request);
    expect(first.status).toBe(201);
    const archived = await call("/api/v1/projects/replay-alpha/archive", { method: "POST", bearer: apiToken });
    expect(archived.status).toBe(200);
    const replay = await call("/api/v1/handoffs/import-path?as=replay-alpha", request);
    expect(replay.status).toBe(201);
    expect(json(replay).data.handoffs[0].handoffId).toBe(json(first).data.handoffs[0].handoffId);
    const different = await call("/api/v1/handoffs/import-path?as=replay-gamma", request);
    expect(different.status).toBe(409);
    expect(json(different)).toMatchObject({ error: { code: "IDEMPOTENCY_CONFLICT" } });
  });
  it("replays the stored response before any Row Version precondition", async () => {
    const secret2 = createNodeWebSecretStore({
      stateDir: join(home, "state"),
      clock: { now: () => new Date() },
    }).issue();
    expect(secret2.ok).toBe(true);
    if (!secret2.ok) return;
    const key = "11111111-2222-4333-8444-555555555555";
    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      extra: { "idempotency-key": key },
      body: { to: ["web-app"], title: "Idempotent", body: "Once", asUser: true },
    });
    expect(created.status).toBe(201);
    const firstId = json(created).data.handoffs?.[0]?.id ?? json(created).data.id;

    // The same key and body replays the original response even though the Row
    // Version of nothing moved: replay is evaluated first.
    const replay = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      extra: { "idempotency-key": key },
      body: { to: ["web-app"], title: "Idempotent", body: "Once", asUser: true },
    });
    expect(replay.status).toBe(201);
    const replayId = json(replay).data.handoffs?.[0]?.id ?? json(replay).data.id;
    expect(replayId).toBe(firstId);

    const conflict = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      extra: { "idempotency-key": key },
      body: { to: ["web-app"], title: "Different", body: "Twice", asUser: true },
    });
    expect(conflict.status).toBe(409);
    expect(json(conflict)).toMatchObject({ error: { code: "IDEMPOTENCY_CONFLICT" } });
  });
});

describe("matrix rows 10 and 11: hostile content types never render inline (WEB-006)", () => {
  it("serves an SVG and an .html Artifact as attachments, never inline", async () => {
    writeFileSync(
      join(senderDir, "badge.svg"),
      '<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>\n',
    );
    writeFileSync(join(senderDir, "page.html"), "<!doctype html><html><script>alert(2)</script></html>\n");
    for (const [name, file] of [
      ["SVG", "badge.svg"],
      ["HTML", "page.html"],
    ] as const) {
      const created = await call("/api/v1/handoffs/import-path", {
        method: "POST",
        bearer: apiToken,
        body: { to: ["web-app"], title: `${name} upload`, path: join(senderDir, file), asUser: true },
      });
      expect(created.status).toBe(201);
      const id = json(created).data.handoffs[0].handoffId as string;
      const served = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
      expect(served.status).toBe(200);
      // Neither hostile type is ever served with a content type a browser renders.
      expect(served.headers["content-type"]).toBe("application/octet-stream");
      expect(String(served.headers["content-disposition"])).toContain(`attachment; filename="${file}"`);
    }
  });

  it("serves Markdown as text, never as a browser-parsed document type", async () => {
    // The safe-preview contract has two halves: the server never labels a
    // document Artifact text/html, and the client script escapes before it
    // re-enables the tiny Markdown subset, so a <script> tag rides as text.
    writeFileSync(
      join(senderDir, "hostile.md"),
      '# Title\n\n<script>alert(3)</script> and <img src="https://evil.example/x.png">\n',
    );
    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "Hostile markdown", path: join(senderDir, "hostile.md"), asUser: true },
    });
    expect(created.status).toBe(201);
    const id = json(created).data.handoffs[0].handoffId as string;
    const served = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
    expect(served.status).toBe(200);
    expect(String(served.headers["content-type"])).toContain("text/");
    expect(String(served.headers["content-type"])).not.toContain("html");
    expect(served.body).toContain("<script>alert(3)</script>");
    // The client script builds DOM nodes exclusively through textContent (never
    // innerHTML, and without double-escaping HTML entities); the CSP of row 9
    // blocks external image loads.
    const script = await call("/assets/app.js", { bearer: null });
    expect(script.status).toBe(200);
    expect(script.body).not.toContain("innerHTML");
    expect(script.body).toContain("renderMarkdownSafe");
    expect(script.body).toContain("node.textContent =");
    expect(script.body).not.toContain('replace(/</g, "&lt;")');
  });
});

describe("no route exposes filesystem browsing", () => {
  it("treats traversal-shaped ids as unknown Handoffs", async () => {
    const response = await call("/api/v1/handoffs/..%2F..%2Fetc?asUser=true", { bearer: apiToken });
    expect(response.status).toBe(404);
  });
});

describe("diagnostics schema admission", () => {
  it("preserves supported reports and maps a forward refusal through authenticated HTTP", async () => {
    const supported = await call("/api/v1/diagnostics", { bearer: apiToken });
    expect(supported.status).toBe(200);
    expect(json(supported).data.checks).toHaveLength(21);
    const database = join(home, "state/sorage.sqlite3");
    const writer = new DatabaseSync(database);
    const operationalOpen = vi.spyOn(sqliteConnections, "openSorageDatabase");
    try {
      writer.prepare("INSERT INTO schema_migrations VALUES(?, 'future', '2026-01-01')").run(knownSchemaMaximum() + 1);
      // Keep a known connection alive so finalizing earlier request connections
      // cannot checkpoint their WAL inside the endpoint's byte-comparison window.
      const before = readFileSync(database);
      const walFile = `${database}-wal`;
      expect(existsSync(walFile)).toBe(true);
      const beforeWal = readFileSync(walFile);
      expect(beforeWal.byteLength).toBeGreaterThan(0);
      const unauthorized = await call("/api/v1/diagnostics", { bearer: null });
      expect(unauthorized.status).toBe(401);
      const refused = await call("/api/v1/diagnostics", {
        bearer: apiToken,
        extra: { "x-request-id": "diagnostics-future" },
      });
      expect(refused.status).toBe(422);
      expect(json(refused)).toMatchObject({ ok: false, error: { code: "STORAGE_SCHEMA_UNSUPPORTED" } });
      expect(json(refused).meta.requestId).toBe(refused.headers["x-request-id"]);
      expect(readFileSync(database)).toEqual(before);
      expect(existsSync(walFile)).toBe(true);
      const afterWal = readFileSync(walFile);
      expect(afterWal.byteLength).toBe(beforeWal.byteLength);
      expect(afterWal).toEqual(beforeWal);
      expect(operationalOpen.mock.calls.filter(([path]) => path === database)).toHaveLength(0);
    } finally {
      try {
        writer.prepare("DELETE FROM schema_migrations WHERE version=?").run(knownSchemaMaximum() + 1);
      } finally {
        operationalOpen.mockRestore();
        writer.close();
      }
    }
  });
});

describe("the serving boundary over authenticated HTTP", () => {
  function withDatabase<T>(body: (db: DatabaseSync) => T): T {
    const db = new DatabaseSync(join(home, "state/sorage.sqlite3"));
    try {
      return body(db);
    } finally {
      db.close();
    }
  }

  function firstFetchedAt(handoffId: string): string | null {
    return withDatabase(
      (db) =>
        (
          db.prepare("SELECT first_fetched_at FROM handoffs WHERE id = ?").get(handoffId) as {
            first_fetched_at: string | null;
          }
        ).first_fetched_at,
    );
  }

  function fetchEvents(handoffId: string): number {
    return withDatabase(
      (db) =>
        (
          db
            .prepare(
              "SELECT COUNT(*) AS count FROM events WHERE handoff_id = ? AND event_type = 'ARTIFACT_FETCHED_FIRST_TIME'",
            )
            .get(handoffId) as { count: number }
        ).count,
    );
  }

  async function createFreshHandoff(title: string, fileName: string, content: string | Buffer): Promise<string> {
    writeFileSync(join(senderDir, fileName), content);
    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title, path: join(senderDir, fileName), asUser: true },
    });
    expect(created.status).toBe(201);
    const id = json(created).data.handoffs[0].handoffId as string;
    expect(typeof id).toBe("string");
    return id;
  }

  function leafOf(handoffId: string): string {
    return withDatabase((db) => {
      const row = db
        .prepare(
          "SELECT c.storage_key AS storage_key FROM handoffs h JOIN artifacts a ON a.id = h.current_artifact_id JOIN content_records c ON c.id = a.content_record_id WHERE h.id = ?",
        )
        .get(handoffId) as { storage_key: string };
      return join(home, "vault", row.storage_key);
    });
  }

  it.each(["md", "bin"] as const)(
    "preserves %s headers on a quiet 416, then settles on admission",
    async (extension) => {
      const name = `range-admission.${extension}`;
      const id = await createFreshHandoff("Range admission", name, "# Range admission\n");
      const detail = await call(`/api/v1/handoffs/${id}?as=web-app`, { bearer: apiToken });
      expect(detail.status).toBe(200);
      const digest = json(detail).data.currentArtifact.sha256 as string;
      const refused = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, {
        bearer: apiToken,
        extra: { range: "bytes=999999-" },
      });
      expect(refused.status).toBe(416);
      expect(String(refused.headers["content-range"])).toMatch(/^bytes \*\//);
      expect(refused.headers.etag).toBe(`"${digest}"`);
      expect(refused.headers["accept-ranges"]).toBe("bytes");
      expect(refused.headers["x-content-type-options"]).toBe("nosniff");
      expect(typeof refused.headers["x-request-id"]).toBe("string");
      expect(refused.headers["content-type"]).toBe(
        extension === "md" ? "text/plain; charset=utf-8" : "application/octet-stream",
      );
      expect(refused.headers["content-disposition"]).toBe(
        extension === "md" ? undefined : `attachment; filename="${name}"`,
      );
      expect(refused.body).toBe("");
      expect(firstFetchedAt(id)).toBeNull();
      expect(fetchEvents(id)).toBe(0);
      const served = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
      expect(served.status).toBe(200);
      expect(firstFetchedAt(id)).not.toBeNull();
      expect(fetchEvents(id)).toBe(1);
    },
  );

  it("reveal returns the readable local path without settling a first fetch", async () => {
    const id = await createFreshHandoff("Reveal silence", "reveal-silence.md", "# Reveal silence\n");
    const revealed = await call(`/api/v1/handoffs/${id}/artifact/reveal?as=web-app`, {
      method: "POST",
      bearer: apiToken,
      body: {},
    });
    expect(revealed.status).toBe(200);
    const localPath = json(revealed).data.localPath as string;
    expect(typeof localPath).toBe("string");
    expect(readFileSync(localPath, "utf8")).toBe("# Reveal silence\n");
    expect(firstFetchedAt(id)).toBeNull();
    expect(fetchEvents(id)).toBe(0);
  });

  it("hides live and deleted Handoffs from an unrelated Project before any content work", async () => {
    const outsiderDir = join(home, "unrelated-reader");
    mkdirSync(outsiderDir);
    const registered = await call("/api/v1/projects", {
      method: "POST",
      bearer: apiToken,
      body: { name: "Unrelated Reader", dir: outsiderDir, asUser: true },
    });
    expect(registered.status).toBe(201);
    const outsider = json(registered).data.project.slug as string;
    const live = await createFreshHandoff("Private live", "private-live.md", "# Private live\n");
    const deleted = await createFreshHandoff("Private tombstone", "private-tombstone.md", "# Private tombstone\n");
    const declined = await call(`/api/v1/handoffs/${deleted}/decline`, {
      method: "POST",
      bearer: apiToken,
      body: { as: "web-app", reason: "Finish this fixture", expectedRowVersion: 1 },
    });
    expect(declined.status).toBe(200);
    const requested = await call(`/api/v1/handoffs/${deleted}/deletion-request`, {
      method: "POST",
      bearer: apiToken,
      body: { asUser: true, expectedRowVersion: json(declined).data.rowVersion },
    });
    expect(requested.status).toBe(200);
    const approved = await call(`/api/v1/handoffs/${deleted}/deletion-approve`, {
      method: "POST",
      bearer: apiToken,
      body: { asUser: true, confirm: true, expectedRowVersion: json(requested).data.rowVersion },
    });
    expect(approved.status).toBe(200);
    expect(json(approved).data.deleted).toBe(true);
    const original = handoffCommandPorts.createNodeHandoffReadPorts;
    const calls = { checksum: 0, path: 0, open: 0, settle: 0 };
    const factory = vi.spyOn(handoffCommandPorts, "createNodeHandoffReadPorts").mockImplementation((options) => {
      const ports = original(options);
      return {
        ...ports,
        // Even an enabled checksum policy must remain behind participant and
        // authorized-tombstone checks. SQL, files and HTTP stay real.
        config: { ...ports.config, verifyChecksumOnFetch: true },
        handoffs: {
          ...ports.handoffs,
          recordFirstFetch: (id, event, delivered) => {
            calls.settle += 1;
            return ports.handoffs.recordFirstFetch(id, event, delivered);
          },
        },
        artifact: {
          verifyArtifactBody: (id, policy) => {
            calls.checksum += 1;
            return ports.artifact.verifyArtifactBody(id, policy);
          },
          localPathOfArtifact: (id) => {
            calls.path += 1;
            return ports.artifact.localPathOfArtifact(id);
          },
          openArtifactBody: (id, policy) => {
            calls.open += 1;
            return ports.artifact.openArtifactBody(id, policy);
          },
        },
      };
    });
    try {
      for (const surface of ["content", "reveal"] as const) {
        const failures: Array<{ code: string; message: string }> = [];
        for (const id of [live, deleted]) {
          const refused = await call(`/api/v1/handoffs/${id}/artifact/${surface}?as=${outsider}`, {
            method: surface === "content" ? "GET" : "POST",
            bearer: apiToken,
          });
          expect(refused.status).toBe(404);
          const error = json(refused).error as { code: string; message: string };
          expect(error.code).toBe("HANDOFF_NOT_FOUND");
          expect(refused.body).not.toContain("# Private");
          failures.push({ code: error.code, message: error.message });
        }
        expect(failures[0]).toEqual(failures[1]);
        for (const actor of ["as=web-app", "asUser=true"]) {
          const tombstone = await call(`/api/v1/handoffs/${deleted}/artifact/${surface}?${actor}`, {
            method: surface === "content" ? "GET" : "POST",
            bearer: apiToken,
          });
          expect(tombstone.status).toBe(409);
          expect(json(tombstone).error.code).toBe("HANDOFF_DELETED");
        }
      }
      expect(calls).toEqual({ checksum: 0, path: 0, open: 0, settle: 0 });
      for (const id of [live, deleted]) {
        expect(firstFetchedAt(id)).toBeNull();
        expect(fetchEvents(id)).toBe(0);
      }
    } finally {
      factory.mockRestore();
    }
  });

  it.each(["typed", "thrown"] as const)("closes the acquired body on a %s settlement failure", async (kind) => {
    const id = await createFreshHandoff(`Settlement ${kind}`, `settlement-${kind}.md`, "# Not yet served\n");
    const original = handoffCommandPorts.createNodeHandoffReadPorts;
    let opens = 0;
    let closes = 0;
    let settlements = 0;
    const factory = vi.spyOn(handoffCommandPorts, "createNodeHandoffReadPorts").mockImplementation((options) => {
      const ports = original(options);
      return {
        ...ports,
        handoffs: {
          ...ports.handoffs,
          recordFirstFetch: () => {
            settlements += 1;
            if (kind === "thrown") throw new Error("injected settlement failure");
            return err(appError("INTERNAL_ERROR", "injected settlement failure"));
          },
        },
        artifact: {
          ...ports.artifact,
          openArtifactBody: (id, policy) => {
            const opened = ports.artifact.openArtifactBody(id, policy);
            if (!opened.ok) return opened;
            opens += 1;
            let closed = false;
            return {
              ok: true,
              value: {
                ...opened.value,
                close: () => {
                  if (closed) return;
                  closed = true;
                  closes += 1;
                  opened.value.close();
                },
              },
            };
          },
        },
      };
    });
    try {
      const refused = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
      expect(refused.status).toBe(500);
      expect(json(refused)).toMatchObject({ ok: false, error: { code: "INTERNAL_ERROR" } });
      expect(opens).toBe(1);
      expect(settlements).toBe(1);
      expect(closes).toBe(1);
      expect(firstFetchedAt(id)).toBeNull();
      expect(fetchEvents(id)).toBe(0);
    } finally {
      factory.mockRestore();
    }
    const healthy = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
    expect(healthy.status).toBe(200);
    expect(healthy.body).toBe("# Not yet served\n");
    expect(fetchEvents(id)).toBe(1);
  });

  it.each(["leaf", "parent", "fifo", "missing"] as const)("refuses %s over HTTP before settling", async (kind) => {
    const id = await createFreshHandoff("Symlink canary", "symlink-canary.bin", "# Symlink canary\n");
    const leaf = leafOf(id);
    const outsideDir = join(home, `owned-outside-${kind}`);
    mkdirSync(outsideDir);
    const outside = join(outsideDir, basename(leaf));
    writeFileSync(outside, "owned bytes outside the Vault");
    const outsideInventory = readdirSync(outsideDir);
    rmSync(leaf);
    if (kind === "leaf") symlinkSync(outside, leaf);
    if (kind === "parent") {
      rmSync(dirname(leaf), { recursive: true });
      symlinkSync(outsideDir, dirname(leaf));
    }
    if (kind === "fifo") expect(spawnSync("mkfifo", [leaf]).status).toBe(0);
    const refused = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
    expect(refused.status).not.toBe(200);
    expect(json(refused)).toMatchObject({ ok: false, error: { code: "ARTIFACT_CORRUPTED" } });
    expect(refused.body).not.toContain("owned bytes outside the Vault");
    expect(readFileSync(outside, "utf8")).toBe("owned bytes outside the Vault");
    expect(readdirSync(outsideDir)).toEqual(outsideInventory);
    expect(firstFetchedAt(id)).toBeNull();
    expect(fetchEvents(id)).toBe(0);
  });

  it("terminates a client-aborted stream within bounds and keeps the daemon serving", async () => {
    const large = Buffer.alloc(3 * 1024 * 1024, 0x62);
    const id = await createFreshHandoff("Abort mid stream", "abort-stream.bin", large);
    const aborted = await new Promise<boolean>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: "127.0.0.1",
          port,
          path: `/api/v1/handoffs/${id}/artifact/content?as=web-app`,
          headers: { authorization: `Bearer ${apiToken}` },
        },
        (response) => {
          response.once("data", () => outgoing.destroy());
          response.on("aborted", () => resolve(true));
          response.on("end", () => resolve(false));
        },
      );
      outgoing.on("error", (error) => {
        if ((error as NodeJS.ErrnoException).code === "ECONNRESET") resolve(true);
        else reject(error);
      });
      outgoing.end();
    });
    expect(aborted).toBe(true);
    // The aborted exchange was admitted, so its first fetch settled at
    // admission; the daemon itself stays healthy and serves the whole body.
    expect(firstFetchedAt(id)).not.toBeNull();
    const served = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
    expect(served.status).toBe(200);
    expect(Buffer.byteLength(served.body, "utf8")).toBe(large.byteLength);
  });

  // ---- Selected-read Artifact ownership (SHR-004) ---------------------------
  function rowVersionOf(handoffId: string): number {
    return withDatabase(
      (db) =>
        (db.prepare("SELECT row_version FROM handoffs WHERE id = ?").get(handoffId) as { row_version: number })
          .row_version,
    );
  }

  /** Full row dumps, not counts: refusals must leave every affected table byte-identical. */
  function fullSqlState(): Record<string, unknown[]> {
    return withDatabase((db) => ({
      handoffs: db.prepare("SELECT * FROM handoffs ORDER BY rowid").all(),
      artifacts: db.prepare("SELECT * FROM artifacts ORDER BY rowid").all(),
      records: db.prepare("SELECT * FROM content_records ORDER BY rowid").all(),
      notes: db.prepare("SELECT * FROM review_notes ORDER BY rowid").all(),
      events: db.prepare("SELECT * FROM events ORDER BY rowid").all(),
      intents: db.prepare("SELECT * FROM pending_fs_ops ORDER BY rowid").all(),
      receipts: db.prepare("SELECT * FROM idempotency_keys ORDER BY rowid").all(),
      deletionRequests: db.prepare("SELECT * FROM deletion_requests ORDER BY rowid").all(),
    }));
  }

  function storageKeyOf(handoffId: string): string | null {
    return withDatabase(
      (db) =>
        (
          db
            .prepare(
              "SELECT c.storage_key AS storage_key FROM handoffs h JOIN artifacts a ON a.id = h.current_artifact_id JOIN content_records c ON c.id = a.content_record_id WHERE h.id = ?",
            )
            .get(handoffId) as { storage_key: string | null }
        ).storage_key,
    );
  }

  function currentArtifactOf(handoffId: string): string {
    return withDatabase(
      (db) =>
        (
          db.prepare("SELECT current_artifact_id FROM handoffs WHERE id = ?").get(handoffId) as {
            current_artifact_id: string;
          }
        ).current_artifact_id,
    );
  }

  function repointCurrentArtifact(handoffId: string, artifactId: string): void {
    withDatabase((db) =>
      db.prepare("UPDATE handoffs SET current_artifact_id = ? WHERE id = ?").run(artifactId, handoffId),
    );
  }

  it.each(["inline-md", "file-bin"] as const)(
    "never projects another Handoff's %s Artifact body: reads refuse, mutations fail closed, the neighbor stays healthy",
    async (representation) => {
      const extension = representation === "inline-md" ? "md" : "bin";
      const ownBody =
        representation === "inline-md" ? "# Alpha private brief\n" : Buffer.from([0x0a, 0x0b, 0xfc, 0xfd]);
      const otherBody =
        representation === "inline-md" ? "# Beta private brief\n" : Buffer.from([0x7a, 0x7b, 0x7c, 0x7d]);
      // A second recipient Project owns the Artifact whose id the fault will
      // borrow: both bodies come from the real producer, and the dotted
      // logical names prove each production representation before the fault.
      const secondDir = join(home, `owner-second-${representation}`);
      mkdirSync(secondDir);
      const registered = await call("/api/v1/projects", {
        method: "POST",
        bearer: apiToken,
        body: { name: `Owner Second ${representation}`, dir: secondDir, asUser: true },
      });
      expect(registered.status).toBe(201);
      const secondSlug = json(registered).data.project.slug as string;
      writeFileSync(join(senderDir, `owner-beta.${extension}`), otherBody);
      const betaCreated = await call("/api/v1/handoffs/import-path", {
        method: "POST",
        bearer: apiToken,
        body: {
          to: [secondSlug],
          title: `Owner beta ${representation}`,
          path: join(senderDir, `owner-beta.${extension}`),
          asUser: true,
        },
      });
      expect(betaCreated.status).toBe(201);
      const betaId = json(betaCreated).data.handoffs[0].handoffId as string;
      expect(storageKeyOf(betaId)).toEqual(representation === "inline-md" ? null : expect.any(String));
      const unrelated = await call(`/api/v1/handoffs/${betaId}?as=web-app`, { bearer: apiToken });
      expect(unrelated.status).toBe(404);
      expect(json(unrelated)).toMatchObject({ error: { code: "HANDOFF_NOT_FOUND" } });

      // Three fault targets: a note-free awaiting Handoff isolates the accept
      // gate, a noted twin carries revise and no-change, a terminal twin
      // carries the deletion approval.
      const alphaClean = await createFreshHandoff(
        `Owner alpha clean ${representation}`,
        `owner-alpha-clean.${extension}`,
        ownBody,
      );
      const alphaId = await createFreshHandoff(`Owner alpha ${representation}`, `owner-alpha.${extension}`, ownBody);
      expect(storageKeyOf(alphaId)).toEqual(representation === "inline-md" ? null : expect.any(String));
      const noted = await call(`/api/v1/handoffs/${alphaId}/review-note`, {
        method: "PUT",
        bearer: apiToken,
        body: { as: "web-app", text: "Clarify ownership", targetRevision: 1, expectedRowVersion: 1 },
      });
      expect(noted.status).toBe(200);
      const alphaTerminal = await createFreshHandoff(
        `Owner alpha terminal ${representation}`,
        `owner-alpha-term.${extension}`,
        ownBody,
      );
      const declined = await call(`/api/v1/handoffs/${alphaTerminal}/decline`, {
        method: "POST",
        bearer: apiToken,
        body: { as: "web-app", reason: "ownership probe", expectedRowVersion: 1 },
      });
      expect(declined.status).toBe(200);
      const requested = await call(`/api/v1/handoffs/${alphaTerminal}/deletion-request`, {
        method: "POST",
        bearer: apiToken,
        body: { asUser: true, expectedRowVersion: json(declined).data.rowVersion },
      });
      expect(requested.status).toBe(200);

      // The SQL fault: FK-legal keys, empty foreign_key_check, wrong owner.
      // The full-state baseline is captured AFTER the fault and the
      // preconditions, so only the refused operations' zero-effect is judged.
      const betaArtifact = currentArtifactOf(betaId);
      const originalArtifacts = [alphaClean, alphaId, alphaTerminal].map((id) => [id, currentArtifactOf(id)] as const);
      try {
        for (const id of [alphaClean, alphaId, alphaTerminal]) repointCurrentArtifact(id, betaArtifact);
        expect(withDatabase((db) => (db.prepare("PRAGMA foreign_key_check").all() as unknown[]).length)).toBe(0);
        const baseline = fullSqlState();
        const cleanVersion = rowVersionOf(alphaClean);
        const notedVersion = rowVersionOf(alphaId);
        const terminalVersion = rowVersionOf(alphaTerminal);

        // Reads refuse without ever carrying the beta bytes.
        for (const id of [alphaClean, alphaId, alphaTerminal]) {
          const detail = await call(`/api/v1/handoffs/${id}?as=web-app`, { bearer: apiToken });
          expect(detail.status).toBe(409);
          expect(json(detail)).toMatchObject({ ok: false, error: { code: "ARTIFACT_CORRUPTED" } });
          expect(detail.body).not.toContain("Beta private");
          const content = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
          expect(content.status).toBe(409);
          expect(json(content)).toMatchObject({ ok: false, error: { code: "ARTIFACT_CORRUPTED" } });
          expect(content.body).not.toContain("Beta private");
          expect(firstFetchedAt(id)).toBeNull();
          expect(fetchEvents(id)).toBe(0);
        }
        // A participant of the other Handoff learns nothing about either.
        const outsider = await call(`/api/v1/handoffs/${alphaId}?as=${secondSlug}`, { bearer: apiToken });
        expect(outsider.status).toBe(404);
        expect(json(outsider)).toMatchObject({ error: { code: "HANDOFF_NOT_FOUND" } });

        // The mutations all fail closed against the borrowed body.
        const accepted = await call(`/api/v1/handoffs/${alphaClean}/accept`, {
          method: "POST",
          bearer: apiToken,
          body: { as: "web-app", expectedRevision: 1, expectedRowVersion: cleanVersion },
        });
        expect(accepted.status).toBe(409);
        expect(json(accepted)).toMatchObject({ error: { code: "ARTIFACT_CORRUPTED" } });
        const replacement = join(senderDir, `owner-replacement.${extension}`);
        writeFileSync(
          replacement,
          representation === "inline-md" ? "# Clean replacement\n" : Buffer.from([0x01, 0x02]),
        );
        const revised = await call(`/api/v1/handoffs/${alphaId}/revise`, {
          method: "POST",
          bearer: apiToken,
          body: { path: replacement, asUser: true, allowExternalSource: true, expectedRowVersion: notedVersion },
        });
        expect(revised.status).toBe(409);
        expect(json(revised)).toMatchObject({ error: { code: "ARTIFACT_CORRUPTED" } });
        const noChange = await call(`/api/v1/handoffs/${alphaId}/revise`, {
          method: "POST",
          bearer: apiToken,
          body: { noChange: true, reason: "ownership probe", asUser: true, expectedRowVersion: notedVersion },
        });
        expect(noChange.status).toBe(409);
        expect(json(noChange)).toMatchObject({ error: { code: "ARTIFACT_CORRUPTED" } });
        const approved = await call(`/api/v1/handoffs/${alphaTerminal}/deletion-approve`, {
          method: "POST",
          bearer: apiToken,
          body: { asUser: true, confirm: true, expectedRowVersion: terminalVersion },
        });
        expect(approved.status).toBe(409);
        expect(json(approved)).toMatchObject({ error: { code: "ARTIFACT_CORRUPTED" } });

        // Nothing mutated, and the borrowed-from neighbor still serves exactly.
        expect(fullSqlState()).toEqual(baseline);
        const betaServed = await call(`/api/v1/handoffs/${betaId}/artifact/content?as=${secondSlug}`, {
          bearer: apiToken,
        });
        expect(betaServed.status).toBe(200);
        expect(betaServed.body).toContain(
          representation === "inline-md" ? "# Beta private brief" : String.fromCharCode(0x7a, 0x7b, 0x7c, 0x7d),
        );
      } finally {
        // Undo only this test's injected corruption. Later deletion controls
        // need a complete global reference proof before removing any record.
        for (const [id, artifactId] of originalArtifacts) repointCurrentArtifact(id, artifactId);
      }
    },
  );

  it("keeps a legitimate tombstone with a NULL current Artifact readable after its Artifact row is gone", async () => {
    const id = await createFreshHandoff("Tombstone owner control", "tombstone-owner.md", "# Tombstone control\n");
    const declined = await call(`/api/v1/handoffs/${id}/decline`, {
      method: "POST",
      bearer: apiToken,
      body: { as: "web-app", reason: "done", expectedRowVersion: 1 },
    });
    expect(declined.status).toBe(200);
    const requested = await call(`/api/v1/handoffs/${id}/deletion-request`, {
      method: "POST",
      bearer: apiToken,
      body: { asUser: true, expectedRowVersion: json(declined).data.rowVersion },
    });
    expect(requested.status).toBe(200);
    const approved = await call(`/api/v1/handoffs/${id}/deletion-approve`, {
      method: "POST",
      bearer: apiToken,
      body: { asUser: true, confirm: true, expectedRowVersion: json(requested).data.rowVersion },
    });
    expect(approved.status).toBe(200);
    expect(json(approved).data.deleted).toBe(true);
    // The legitimate tombstone keeps metadata readability with its NULL
    // current Artifact: no wrong-owner pointer, no CHECK tampering.
    const detail = await call(`/api/v1/handoffs/${id}?as=web-app`, { bearer: apiToken });
    expect(detail.status).toBe(200);
    expect(json(detail).data.currentArtifact).toBeNull();
  });

  // ---- Actual opened-descriptor extent (section 11.3) ------------------------
  function growLeaf(id: string, extra: string): void {
    const leaf = leafOf(id);
    chmodSync(leaf, 0o644);
    appendFileSync(leaf, extra);
    chmodSync(leaf, 0o444);
  }

  function shrinkLeaf(id: string, shorter: Buffer): void {
    const leaf = leafOf(id);
    chmodSync(leaf, 0o644);
    writeFileSync(leaf, shorter);
    chmodSync(leaf, 0o444);
  }

  it("serves a file that grew on disk at its true extent and settles exactly once", async () => {
    const original = Buffer.from([0x11, 0x22, 0x33, 0x44]);
    const id = await createFreshHandoff("Grown file", "grown-file.bin", original);
    const appended = "GROWN-TAIL";
    growLeaf(id, appended);
    const leaf = leafOf(id);
    expect(statSync(leaf).size).toBe(original.byteLength + appended.length);
    const served = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
    expect(served.status).toBe(200);
    expect(Buffer.byteLength(served.body, "utf8")).toBe(original.byteLength + appended.length);
    expect(served.headers["content-length"]).toBe(String(original.byteLength + appended.length));
    expect(served.body.endsWith(appended)).toBe(true);
    const metadata = await call(`/api/v1/handoffs/${id}?as=web-app`, { bearer: apiToken });
    expect(json(metadata).data.currentArtifact.sizeBytes).toBe(original.byteLength);
    expect(served.headers.etag).toBe(`"${json(metadata).data.currentArtifact.sha256}"`);
    expect(firstFetchedAt(id)).not.toBeNull();
    expect(fetchEvents(id)).toBe(1);
    const suffix = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: "bytes=-5" },
    });
    expect(suffix.status).toBe(206);
    expect(suffix.body).toBe("-TAIL");
    const tail = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: "bytes=4-8" },
    });
    expect(tail.status).toBe(206);
    expect(tail.headers["content-range"]).toBe(`bytes 4-8/${original.byteLength + appended.length}`);
    expect(tail.body).toBe("GROWN");
    expect(fetchEvents(id)).toBe(1);
    expect(rowVersionOf(id)).toBe(1);
    const beyond = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: `bytes=${original.byteLength + appended.length + 10}-` },
    });
    expect(beyond.status).toBe(416);
  });

  it("answers a fresh grown Handoff's beyond-extent range with a quiet 416", async () => {
    const id = await createFreshHandoff("Grown quiet 416", "grown-quiet.bin", Buffer.from([0x51, 0x52]));
    growLeaf(id, "!");
    const refused = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: "bytes=999999-" },
    });
    expect(refused.status).toBe(416);
    expect(firstFetchedAt(id)).toBeNull();
    expect(fetchEvents(id)).toBe(0);
  });

  it("serves a file already shrunk before open at its true short extent, and 416s beyond it before any settlement", async () => {
    const id = await createFreshHandoff("Shrunk file", "shrunk-file.bin", Buffer.alloc(64, 0x64));
    const shorter = Buffer.from([0x01, 0x02, 0x03]);
    shrinkLeaf(id, shorter);
    const served = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
    expect(served.status).toBe(200);
    expect(Buffer.byteLength(served.body, "utf8")).toBe(shorter.byteLength);
    expect(served.headers["content-length"]).toBe(String(shorter.byteLength));
    expect(firstFetchedAt(id)).not.toBeNull();
    expect(fetchEvents(id)).toBe(1);
    const suffix = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: "bytes=-2" },
    });
    expect(suffix.status).toBe(206);
    expect(Buffer.from(suffix.body)).toEqual(shorter.subarray(1));

    const fresh = await createFreshHandoff("Shrunk quiet 416", "shrunk-quiet.bin", Buffer.alloc(64, 0x65));
    shrinkLeaf(fresh, Buffer.from([0x0a]));
    const refused = await call(`/api/v1/handoffs/${fresh}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: "bytes=50-" },
    });
    expect(refused.status).toBe(416);
    expect(firstFetchedAt(fresh)).toBeNull();
    expect(fetchEvents(fresh)).toBe(0);
    // The true extent admits a real range of the short body.
    const ranged = await call(`/api/v1/handoffs/${fresh}/artifact/content?as=web-app`, {
      bearer: apiToken,
      extra: { range: "bytes=0-0" },
    });
    expect(ranged.status).toBe(206);
    expect(Buffer.from(ranged.body)[0]).toBe(0x0a);
  });

  it.each(["growth", "shrink"] as const)(
    "refuses %s under the strict recorded-size and hash policy before any settlement",
    async (fault) => {
      const id = await createFreshHandoff(`Strict ${fault}`, `strict-${fault}.bin`, Buffer.from([0x71, 0x72, 0x73]));
      if (fault === "growth") growLeaf(id, "DIVERGENT");
      else shrinkLeaf(id, Buffer.from("x"));
      const original = handoffCommandPorts.createNodeHandoffReadPorts;
      const factory = vi.spyOn(handoffCommandPorts, "createNodeHandoffReadPorts").mockImplementation((options) => {
        const ports = original(options);
        return { ...ports, config: { ...ports.config, verifyChecksumOnFetch: true } };
      });
      try {
        const refused = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
        expect(refused.status).not.toBe(200);
        expect(json(refused)).toMatchObject({ ok: false, error: { code: "ARTIFACT_CORRUPTED" } });
        expect(firstFetchedAt(id)).toBeNull();
        expect(fetchEvents(id)).toBe(0);
        // No handle can have been handed out past the strict gate, so a repeat
        // request after the policy is dropped still serves coherently.
      } finally {
        factory.mockRestore();
      }
      const relaxed = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
      expect(relaxed.status).toBe(200);
      expect(relaxed.body).toBe(fault === "growth" ? "qrsDIVERGENT" : "x");
      expect(fetchEvents(id)).toBe(1);
    },
  );

  it("closes the acquired body handle once a true-extent serve completes", async () => {
    const id = await createFreshHandoff("Closure serve", "closure-serve.bin", Buffer.from([0x81, 0x82, 0x83, 0x84]));
    const original = handoffCommandPorts.createNodeHandoffReadPorts;
    let opens = 0;
    let closes = 0;
    const factory = vi.spyOn(handoffCommandPorts, "createNodeHandoffReadPorts").mockImplementation((options) => {
      const ports = original(options);
      return {
        ...ports,
        artifact: {
          ...ports.artifact,
          openArtifactBody: (artifactId: string, policy: unknown) => {
            const opened = ports.artifact.openArtifactBody(artifactId, policy as never);
            if (!opened.ok) return opened;
            opens += 1;
            let closed = false;
            return {
              ok: true as const,
              value: {
                ...opened.value,
                close: () => {
                  if (closed) return;
                  closed = true;
                  closes += 1;
                  opened.value.close();
                },
              },
            };
          },
        },
      };
    });
    try {
      const served = await call(`/api/v1/handoffs/${id}/artifact/content?as=web-app`, { bearer: apiToken });
      expect(served.status).toBe(200);
      expect(opens).toBe(1);
      expect(closes).toBe(1);
      expect(fetchEvents(id)).toBe(1);
    } finally {
      factory.mockRestore();
    }
  });

  // ---- Inline tamper read surface over a real producer (SHR-003) -------------
  // The four-gate mutation matrix for file/inline-text/inline-SHA tampering
  // lives at the adapters layer over the real stores; this HTTP case proves
  // only what the transport uniquely shows — the typed refusal carries no
  // tampered bytes and settles nothing.
  it.each(["text", "sha"] as const)(
    "refuses an inline %s tamper at the content boundary without settling",
    async (variant) => {
      const alphaId = await createFreshHandoff(
        `Inline tamper ${variant}`,
        `inline-tamper-${variant}.md`,
        "# Original inline brief\n",
      );
      const neighborId = await createFreshHandoff(
        `Inline neighbor ${variant}`,
        `inline-neighbor-${variant}.md`,
        "# Neighbor intact\n",
      );
      expect(storageKeyOf(alphaId)).toBeNull();
      const recordId = withDatabase((db) => {
        const row = db
          .prepare(
            "SELECT c.id AS id FROM handoffs h JOIN artifacts a ON a.id = h.current_artifact_id JOIN content_records c ON c.id = a.content_record_id WHERE h.id = ?",
          )
          .get(alphaId) as { id: string };
        return row.id;
      });
      withDatabase((db) => {
        if (variant === "text") {
          db.prepare("UPDATE content_records SET inline_text = ? WHERE id = ?").run(
            "# Tampered inline brief\n",
            recordId,
          );
        } else {
          db.prepare("UPDATE content_records SET sha256 = ? WHERE id = ?").run("ab".repeat(32), recordId);
        }
      });
      const baseline = fullSqlState();
      const refused = await call(`/api/v1/handoffs/${alphaId}/artifact/content?as=web-app`, { bearer: apiToken });
      expect(refused.status).not.toBe(200);
      expect(json(refused)).toMatchObject({ ok: false, error: { code: "ARTIFACT_CORRUPTED" } });
      expect(refused.body).not.toContain("Tampered inline brief");
      expect(refused.body).not.toContain("Original inline brief");
      expect(firstFetchedAt(alphaId)).toBeNull();
      expect(fetchEvents(alphaId)).toBe(0);
      expect(fullSqlState()).toEqual(baseline);
      const neighbor = await call(`/api/v1/handoffs/${neighborId}/artifact/content?as=web-app`, { bearer: apiToken });
      expect(neighbor.status).toBe(200);
      expect(neighbor.body).toBe("# Neighbor intact\n");
    },
  );
});

describe("the SHR-015 shared-adapter classification on daemon routes", () => {
  it(
    "returns the documented 503 refusal with nothing committed when a write route meets a held write lock",
    { timeout: 30_000 },
    async () => {
      // Production wires the daemon's Handoff and Project routes over one
      // already-open database; this route set reproduces that composition.
      mkdirSync(join(home, "contended"), { recursive: true });
      const database = openNodeDaemonDatabase(join(home, "state"));
      try {
        const routes = createDomainRoutes({ database });
        const served = await serveRoutes(routes);
        try {
          const holder = new DatabaseSync(join(home, "state", "sorage.sqlite3"));
          const projectsBefore = (holder.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number }).n;
          const eventsBefore = (holder.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n;
          holder.exec("BEGIN IMMEDIATE");
          try {
            const refused = await callPort(served.portNumber, "/api/v1/projects", {
              method: "POST",
              bearer: apiToken,
              body: { name: "Contended", dir: join(home, "contended"), asUser: true },
            });
            expect(refused.status).toBe(503);
            expect(json(refused)).toMatchObject({ ok: false, error: { code: "STORAGE_INSPECTION_UNAVAILABLE" } });
            expect(json(refused).error.message).toContain("Project storage is contended");
            expect(json(refused).error.recovery.suggestedCommand).toBe(
              "Retry the same command when storage is quieter; it committed none of the changes it was asked to make.",
            );
            expect((holder.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number }).n).toBe(
              projectsBefore,
            );
            expect((holder.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n).toBe(eventsBefore);
          } finally {
            holder.exec("ROLLBACK");
            holder.close();
          }
          const created = await callPort(served.portNumber, "/api/v1/projects", {
            method: "POST",
            bearer: apiToken,
            body: { name: "Contended", dir: join(home, "contended"), asUser: true },
          });
          expect(created.status).toBe(201);
        } finally {
          await served.close();
        }
      } finally {
        database.close();
      }
    },
  );

  it(
    "returns the normal success with a server-side warning when a committed send's completion fails",
    { timeout: 30_000 },
    async () => {
      mkdirSync(join(home, "contended"), { recursive: true });
      const warnings: Array<{ text: string; code: string }> = [];
      const emitWarning = vi.spyOn(process, "emitWarning").mockImplementation(((text: unknown, code?: unknown) => {
        warnings.push({ text: String(text), code: String(code ?? "") });
      }) as typeof process.emitWarning);
      const realSend = handoffCommandPorts.createNodeSendPorts;
      const sendSpy = vi.spyOn(handoffCommandPorts, "createNodeSendPorts").mockImplementation((options = {}) => {
        const ports = realSend(options);
        ports.handoffs.completeActivations = () =>
          err(appError("INTERNAL_ERROR", "injected daemon completion failure"));
        return ports;
      });
      try {
        // Register the recipient through the routes so the case is order-independent.
        const registered = await call("/api/v1/projects", {
          method: "POST",
          bearer: apiToken,
          body: { name: "Web App", dir: recipientDir, asUser: true },
        });
        if (registered.status === 409 || json(registered).error?.code === "PROJECT_SLUG_CONFLICT") {
          // Already registered by an earlier describe; the conflict is expected.
        } else {
          expect(registered.status, registered.body).toBe(201);
        }
        const created = await call("/api/v1/handoffs/import-path", {
          method: "POST",
          bearer: apiToken,
          body: {
            to: ["web-app"],
            title: "Contended brief",
            body: `# brief\n${"x".repeat(70_000)}\n`,
            senderPath: senderDir,
            asUser: true,
          },
        });
        expect(created.status, created.body).toBe(201);
        const payload = json(created);
        expect(payload.ok).toBe(true);
        expect(payload.data.handoffs).toHaveLength(1);
        expect(
          warnings.some(
            (warning) => warning.code === "SORAGE_COMPLETION" && warning.text.includes("The Handoff fan-out committed"),
          ),
        ).toBe(true);
      } finally {
        sendSpy.mockRestore();
        emitWarning.mockRestore();
      }
    },
  );

  it(
    "keeps the committed route response unchanged when the warning sink itself throws",
    { timeout: 30_000 },
    async () => {
      const emitWarning = vi.spyOn(process, "emitWarning").mockImplementation((() => {
        throw new Error("injected emitWarning failure");
      }) as typeof process.emitWarning);
      const realSend = handoffCommandPorts.createNodeSendPorts;
      const sendSpy = vi.spyOn(handoffCommandPorts, "createNodeSendPorts").mockImplementation((options = {}) => {
        const ports = realSend(options);
        ports.handoffs.completeActivations = () =>
          err(appError("INTERNAL_ERROR", "injected daemon completion failure"));
        return ports;
      });
      try {
        const registered = await call("/api/v1/projects", {
          method: "POST",
          bearer: apiToken,
          body: { name: "Web App", dir: recipientDir, asUser: true },
        });
        if (registered.status === 409 || json(registered).error?.code === "PROJECT_SLUG_CONFLICT") {
          // Already registered by an earlier describe; the conflict is expected.
        } else {
          expect(registered.status, registered.body).toBe(201);
        }
        const created = await call("/api/v1/handoffs/import-path", {
          method: "POST",
          bearer: apiToken,
          body: {
            to: ["web-app"],
            title: "Throwing sink brief",
            body: `# brief\n${"y".repeat(70_000)}\n`,
            senderPath: senderDir,
            asUser: true,
          },
        });
        expect(created.status, created.body).toBe(201);
        const payload = json(created);
        expect(payload.ok).toBe(true);
        expect(payload.data.handoffs).toHaveLength(1);
      } finally {
        sendSpy.mockRestore();
        emitWarning.mockRestore();
      }
    },
  );
});

describe("TASK-148 HTTP contract defect fixes (#1, #2, #11)", () => {
  function multipartReviseBody(
    boundary: string,
    expectedRowVersion: number,
    filename: string,
    content: Buffer,
  ): Buffer {
    return Buffer.concat([
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="expectedRowVersion"\r\n\r\n${expectedRowVersion}\r\n`,
      ),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\nContent-Type: text/markdown\r\n\r\n`,
      ),
      content,
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
  }

  async function issueBrowserToken(): Promise<string> {
    const secret = createNodeWebSecretStore({
      stateDir: join(home, "state"),
      clock: { now: () => new Date() },
    }).issue();
    expect(secret.ok).toBe(true);
    if (!secret.ok) throw new Error("secret issue failed");
    const exchanged = await call("/api/v1/session", { method: "POST", body: { secret: secret.value.secret } });
    expect(exchanged.status).toBe(200);
    return json(exchanged).data.token as string;
  }

  it("enforces asUser: true on archive, unarchive and deletion-reject and records deletion-reject reason (#1)", async () => {
    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "Retention gate", body: "initial", asUser: true },
    });
    expect(created.status).toBe(201);
    const id = json(created).data.handoffs[0].handoffId as string;

    const accepted = await call(`/api/v1/handoffs/${id}/accept`, {
      method: "POST",
      bearer: apiToken,
      body: { expectedRevision: 1, expectedRowVersion: 1, as: "web-app" },
    });
    expect(accepted.status).toBe(200);

    // ?as=web-app (and body { as: "web-app" }) must be refused with 403 USER_CONTEXT_REQUIRED on archive.
    const archiveAsQuery = await call(`/api/v1/handoffs/${id}/archive?as=web-app`, {
      method: "POST",
      bearer: apiToken,
    });
    expect(archiveAsQuery.status).toBe(403);
    expect(json(archiveAsQuery)).toMatchObject({ ok: false, error: { code: "USER_CONTEXT_REQUIRED" } });

    const archiveAsBody = await call(`/api/v1/handoffs/${id}/archive`, {
      method: "POST",
      bearer: apiToken,
      body: { as: "web-app" },
    });
    expect(archiveAsBody.status).toBe(403);
    expect(json(archiveAsBody)).toMatchObject({ ok: false, error: { code: "USER_CONTEXT_REQUIRED" } });

    // Authorized User archives cleanly.
    const archived = await call(`/api/v1/handoffs/${id}/archive?asUser=true`, { method: "POST", bearer: apiToken });
    expect(archived.status).toBe(200);
    expect(json(archived).data.archived).toBe(true);

    // ?as=web-app must be refused on unarchive.
    const unarchiveAsQuery = await call(`/api/v1/handoffs/${id}/unarchive?as=web-app`, {
      method: "POST",
      bearer: apiToken,
    });
    expect(unarchiveAsQuery.status).toBe(403);
    expect(json(unarchiveAsQuery)).toMatchObject({ ok: false, error: { code: "USER_CONTEXT_REQUIRED" } });

    // Authorized User unarchives cleanly.
    const unarchived = await call(`/api/v1/handoffs/${id}/unarchive`, {
      method: "POST",
      bearer: apiToken,
      body: { asUser: true },
    });
    expect(unarchived.status).toBe(200);
    expect(json(unarchived).data.archived).toBe(false);

    // Participant requests deletion.
    const requested = await call(`/api/v1/handoffs/${id}/deletion-request`, {
      method: "POST",
      bearer: apiToken,
      body: { as: "web-app" },
    });
    expect(requested.status).toBe(200);

    // ?as=web-app must be refused on deletion-reject.
    const rejectAsProject = await call(`/api/v1/handoffs/${id}/deletion-reject?as=web-app`, {
      method: "POST",
      bearer: apiToken,
      body: { reason: "Project should not reject" },
    });
    expect(rejectAsProject.status).toBe(403);
    expect(json(rejectAsProject)).toMatchObject({ ok: false, error: { code: "USER_CONTEXT_REQUIRED" } });

    // Authorized User rejects deletion with reason and persists it in event metadata and deletion_requests.resolution_note.
    const rejected = await call(`/api/v1/handoffs/${id}/deletion-reject`, {
      method: "POST",
      bearer: apiToken,
      body: { asUser: true, reason: "Keep for audit trail" },
    });
    expect(rejected.status).toBe(200);

    const timeline = await call(`/api/v1/handoffs/${id}/events?asUser=true`, { bearer: apiToken });
    expect(timeline.status).toBe(200);
    const rejectedEvent = (json(timeline).data as Array<{ eventType: string }>).find(
      (entry) => entry.eventType === "DELETION_REJECTED",
    );
    expect(rejectedEvent).toBeDefined();

    const db = new DatabaseSync(join(home, "state/sorage.sqlite3"));
    try {
      const eventRow = db
        .prepare(
          "SELECT metadata_json FROM events WHERE handoff_id = ? AND event_type = 'DELETION_REJECTED' ORDER BY rowid DESC LIMIT 1",
        )
        .get(id) as { metadata_json: string } | undefined;
      expect(eventRow).toBeDefined();
      expect(JSON.parse(eventRow?.metadata_json ?? "{}")).toEqual({ reason: "Keep for audit trail" });
      const row = db
        .prepare(
          "SELECT status, resolution_note FROM deletion_requests WHERE handoff_id = ? ORDER BY rowid DESC LIMIT 1",
        )
        .get(id) as { status: string; resolution_note: string | null } | undefined;
      expect(row).toEqual({ status: "rejected", resolution_note: "Keep for audit trail" });
    } finally {
      db.close();
    }

    // Rejecting a second request without reason still succeeds with null resolution_note.
    const requestedAgain = await call(`/api/v1/handoffs/${id}/deletion-request`, {
      method: "POST",
      bearer: apiToken,
      body: { as: "web-app" },
    });
    expect(requestedAgain.status).toBe(200);
    const rejectedWithoutReason = await call(`/api/v1/handoffs/${id}/deletion-reject?asUser=true`, {
      method: "POST",
      bearer: apiToken,
    });
    expect(rejectedWithoutReason.status).toBe(200);
    const db2 = new DatabaseSync(join(home, "state/sorage.sqlite3"));
    try {
      const eventRow = db2
        .prepare(
          "SELECT metadata_json FROM events WHERE handoff_id = ? AND event_type = 'DELETION_REJECTED' ORDER BY rowid DESC LIMIT 1",
        )
        .get(id) as { metadata_json: string } | undefined;
      expect(JSON.parse(eventRow?.metadata_json ?? "{}")).toEqual({ reason: null });
      const row = db2
        .prepare(
          "SELECT status, resolution_note FROM deletion_requests WHERE handoff_id = ? ORDER BY rowid DESC LIMIT 1",
        )
        .get(id) as { status: string; resolution_note: string | null } | undefined;
      expect(row).toEqual({ status: "rejected", resolution_note: null });
    } finally {
      db2.close();
    }
  });

  it("allows multipart revise above 1 MiB up to artifact.maxBytes with and without Idempotency-Key and aborts oversized files (#2)", async () => {
    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "Large revise", body: "v1", asUser: true },
    });
    expect(created.status).toBe(201);
    const id = json(created).data.handoffs[0].handoffId as string;

    const note1 = await call(`/api/v1/handoffs/${id}/review-note`, {
      method: "PUT",
      bearer: apiToken,
      body: { text: "Need larger body", as: "web-app", targetRevision: 1, expectedRowVersion: 1 },
    });
    expect(note1.status).toBe(200);

    const browser = await issueBrowserToken();
    const payloadA = Buffer.from(`# Large revision A\n${"a".repeat(1_200_000)}\n`);
    const boundaryA = "revise-large-no-key";
    const revisedNoKey = await call(`/api/v1/handoffs/${id}/revise?asUser=true`, {
      method: "POST",
      bearer: browser,
      rawBody: multipartReviseBody(boundaryA, 2, "large-a.md", payloadA),
      extra: { "content-type": `multipart/form-data; boundary=${boundaryA}` },
    });
    expect(revisedNoKey.status, revisedNoKey.body).toBe(200);
    expect(json(revisedNoKey).data.revision).toBe(2);
    const storedA = await call(`/api/v1/handoffs/${id}/artifact/content?asUser=true`, { bearer: apiToken });
    expect(storedA.status).toBe(200);
    expect(Buffer.byteLength(storedA.body, "utf8")).toBe(payloadA.byteLength);
    expect(storedA.body).toBe(payloadA.toString("utf8"));

    // Second revision > 1 MiB WITH Idempotency-Key: replay succeeds and altered payload conflicts.
    const note2 = await call(`/api/v1/handoffs/${id}/review-note`, {
      method: "PUT",
      bearer: apiToken,
      body: { text: "Need idempotent larger body", as: "web-app", targetRevision: 2, expectedRowVersion: 3 },
    });
    expect(note2.status).toBe(200);

    const key = "14800002-1111-4222-8333-444444444444";
    const payloadB = Buffer.from(`# Large revision B\n${"b".repeat(1_250_000)}\n`);
    const boundaryB = "revise-large-with-key";
    const bodyB = multipartReviseBody(boundaryB, 4, "large-b.md", payloadB);
    const revisedWithKey = await call(`/api/v1/handoffs/${id}/revise?asUser=true`, {
      method: "POST",
      bearer: browser,
      rawBody: bodyB,
      extra: { "content-type": `multipart/form-data; boundary=${boundaryB}`, "idempotency-key": key },
    });
    expect(revisedWithKey.status, revisedWithKey.body).toBe(200);
    expect(json(revisedWithKey).data.revision).toBe(3);

    const retryBoundary = "revise-regenerated-boundary";
    const replayed = await call(`/api/v1/handoffs/${id}/revise?asUser=true`, {
      method: "POST",
      bearer: browser,
      rawBody: multipartReviseBody(retryBoundary, 4, "large-b.md", payloadB),
      extra: { "content-type": `multipart/form-data; boundary=${retryBoundary}`, "idempotency-key": key },
    });
    expect(replayed.status).toBe(200);
    expect(json(replayed).data).toMatchObject({ revision: 3, replayed: true });
    expect(replayed.headers["x-request-id"]).not.toBe(revisedWithKey.headers["x-request-id"]);

    const conflicted = await call(`/api/v1/handoffs/${id}/revise?asUser=true`, {
      method: "POST",
      bearer: browser,
      rawBody: multipartReviseBody(boundaryB, 4, "large-b.md", Buffer.from(`# Different\n${"c".repeat(1_250_000)}\n`)),
      extra: { "content-type": `multipart/form-data; boundary=${boundaryB}`, "idempotency-key": key },
    });
    expect(conflicted.status).toBe(409);
    expect(json(conflicted)).toMatchObject({ ok: false, error: { code: "IDEMPOTENCY_CONFLICT" } });

    // Lower artifact.maxBytes temporarily to verify oversized revise aborts with 413 ARTIFACT_TOO_LARGE and cleans spools.
    const cfgBefore = await call("/api/v1/config", { bearer: apiToken });
    const origMaxBytes = String(json(cfgBefore).data.config.artifact.maxBytes);
    let currentEtag = String(cfgBefore.headers.etag);
    try {
      const lowered = await call("/api/v1/config", {
        method: "PUT",
        bearer: apiToken,
        extra: { "if-match": currentEtag },
        body: { key: "artifact.maxBytes", value: "1100000" },
      });
      expect(lowered.status).toBe(200);
      currentEtag = String(lowered.headers.etag);

      const note3 = await call(`/api/v1/handoffs/${id}/review-note`, {
        method: "PUT",
        bearer: apiToken,
        body: { text: "Try too big", as: "web-app", targetRevision: 3, expectedRowVersion: 5 },
      });
      expect(note3.status).toBe(200);

      const tooBig = await call(`/api/v1/handoffs/${id}/revise?asUser=true`, {
        method: "POST",
        bearer: browser,
        rawBody: multipartReviseBody("revise-too-big", 6, "too-big.md", Buffer.alloc(1_200_000, 0x78)),
        extra: { "content-type": "multipart/form-data; boundary=revise-too-big" },
      });
      expect(tooBig.status).toBe(413);
      expect(json(tooBig)).toMatchObject({ ok: false, error: { code: "ARTIFACT_TOO_LARGE" } });
      const uploadsDir = join(home, "state", "uploads");
      expect(existsSync(uploadsDir) ? readdirSync(uploadsDir) : []).toEqual([]);
    } finally {
      await call("/api/v1/config", {
        method: "PUT",
        bearer: apiToken,
        extra: { "if-match": currentEtag },
        body: { key: "artifact.maxBytes", value: origMaxBytes },
      });
    }
  });

  it("rejects malformed and non-object JSON without dropping expectedRowVersion or pinning Idempotency-Key (#11)", async () => {
    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "Strict JSON", body: "initial", asUser: true },
    });
    expect(created.status).toBe(201);
    const id = json(created).data.handoffs[0].handoffId as string;

    // Malformed JSON carrying a stale expectedRowVersion must fail with 422 CONFIG_INVALID, NOT fall back to {} and mutate.
    for (const bad of ['{"expectedRowVersion": 999', "   ", "null", "[]", '"str"', "42"]) {
      const pinned = await call(`/api/v1/handoffs/${id}/pin?asUser=true`, {
        method: "POST",
        bearer: apiToken,
        rawBody: Buffer.from(bad, "utf8"),
        extra: { "content-type": "application/json" },
      });
      expect(pinned.status, bad).toBe(422);
      expect(json(pinned), bad).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    }

    const unchanged = await call(`/api/v1/handoffs/${id}?asUser=true`, { bearer: apiToken });
    expect(json(unchanged).data.pinned).toBe(false);
    expect(json(unchanged).data.rowVersion).toBe(1);

    // Empty body continues to decode as {} on optional-body routes.
    const emptyPin = await call(`/api/v1/handoffs/${id}/pin?asUser=true`, {
      method: "POST",
      bearer: apiToken,
    });
    expect(emptyPin.status).toBe(200);
    expect(json(emptyPin).data.pinned).toBe(true);

    // Malformed JSON on an idempotent route fails with 422 CONFIG_INVALID and discards the in-flight key so retry succeeds.
    const key = "14800011-1111-4222-8333-444444444444";
    const badImport = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      rawBody: Buffer.from('{"to":["web-app"', "utf8"),
      extra: { "content-type": "application/json", "idempotency-key": key },
    });
    expect(badImport.status).toBe(422);
    expect(json(badImport)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const goodRetry = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "Recovered after bad JSON", body: "valid", asUser: true },
      extra: { "idempotency-key": key },
    });
    expect(goodRetry.status).toBe(201);
    expect(json(goodRetry).data.handoffs).toHaveLength(1);
  });

  it("refuses self-handoffs all-or-nothing with HTTP 422 HANDOFF_INVALID_INPUT on import-path while allowing asUser (HND-027, TASK-149)", async () => {
    const countHandoffs = () => {
      const db = new DatabaseSync(join(home, "state", "sorage.sqlite3"));
      try {
        return Number((db.prepare("SELECT COUNT(*) AS n FROM handoffs").get() as { n: number }).n);
      } finally {
        db.close();
      }
    };
    const before = countHandoffs();

    const single = await call("/api/v1/handoffs/import-path?as=web-app", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["WEB-APP"], title: "Self HTTP", body: "self body" },
    });
    expect(single.status).toBe(422);
    expect(json(single)).toMatchObject({
      ok: false,
      error: {
        code: "HANDOFF_INVALID_INPUT",
        details: { recipientSlug: "web-app" },
        recovery: {
          suggestedCommand: "Choose a different --to recipient Project, or send with --as <other-project> or --as-user",
        },
      },
    });
    expect(typeof json(single).error.details.senderProjectId).toBe("string");

    const peerDir = join(home, "self-peer");
    mkdirSync(peerDir, { recursive: true });
    const addPeer = await call("/api/v1/projects", {
      method: "POST",
      bearer: apiToken,
      body: { name: "Self Peer", dir: peerDir, asUser: true },
    });
    expect(addPeer.status).toBe(201);

    const fanout = await call("/api/v1/handoffs/import-path?as=web-app", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["self-peer", "web-app"], title: "Fanout HTTP", body: "fanout body" },
    });
    expect(fanout.status).toBe(422);
    expect(json(fanout)).toMatchObject({
      ok: false,
      error: { code: "HANDOFF_INVALID_INPUT", details: { recipientSlug: "web-app" } },
    });
    expect(countHandoffs()).toBe(before);

    const allowedUser = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["web-app"], title: "User send", body: "allowed user body", asUser: true },
    });
    expect(allowedUser.status).toBe(201);
    expect(countHandoffs()).toBe(before + 1);
  });
});

describe("Handoff timeline bound parity (CLI-023, WEB-004, TASK-171)", () => {
  it("returns identical newest-50 events in created_at DESC, id DESC order with cutoff ties and zero writes across HTTP and CLI", async () => {
    const senderPath = join(home, "timeline-sender");
    const recipientPath = join(home, "timeline-recipient");
    const strangerPath = join(home, "timeline-stranger");
    mkdirSync(senderPath, { recursive: true });
    mkdirSync(recipientPath, { recursive: true });
    mkdirSync(strangerPath, { recursive: true });

    for (const [name, dir] of [
      ["Timeline Sender", senderPath],
      ["Timeline Recipient", recipientPath],
      ["Timeline Stranger", strangerPath],
    ] as const) {
      const added = await call("/api/v1/projects", {
        method: "POST",
        bearer: apiToken,
        body: { name, dir, asUser: true },
      });
      expect(added.status).toBe(201);
    }

    const targetCreated = await call("/api/v1/handoffs/import-path?as=timeline-sender", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["timeline-recipient"], title: "Timeline Target", body: "# Target\n" },
    });
    expect(targetCreated.status).toBe(201);
    const targetId = String(json(targetCreated).data.handoffs[0].handoffId);

    const otherCreated = await call("/api/v1/handoffs/import-path?as=timeline-sender", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["timeline-recipient"], title: "Timeline Other", body: "# Other\n" },
    });
    expect(otherCreated.status).toBe(201);
    const otherId = String(json(otherCreated).data.handoffs[0].handoffId);

    // Seed identical deterministic over-limit fixture directly into the shared SQLite database:
    // 5 older events, 10 identical-timestamp ties spanning the 50-event cutoff (scrambled rowids),
    // 45 newer events (out-of-order insertion), plus 10 strictly newer events on otherId.
    const db = new DatabaseSync(join(home, "state", "sorage.sqlite3"));
    const insert = db.prepare(
      "INSERT INTO events (id, handoff_id, memo_id, event_type, actor_kind, actor_id, row_version, metadata_json, created_at) VALUES (?, ?, NULL, ?, 'user', NULL, 1, ?, ?)",
    );
    const pad2 = (n: number) => String(n).padStart(2, "0");
    try {
      for (const n of [3, 1, 5, 2, 4]) {
        insert.run(
          `evt-old-${pad2(n)}`,
          targetId,
          "REVIEW_NOTE_UPDATED",
          '{"secretBody":"must-not-leak","group":"old"}',
          `2099-01-01T00:00:${pad2(n)}.000Z`,
        );
      }
      for (const n of [5, 2, 9, 1, 8, 4, 10, 3, 7, 6]) {
        insert.run(
          `evt-tie-${pad2(n)}`,
          targetId,
          "REVIEW_NOTE_UPDATED",
          '{"secretBody":"must-not-leak","group":"tie"}',
          "2099-01-01T00:01:00.000Z",
        );
      }
      const newOrder: number[] = [];
      for (let n = 1; n <= 45; n += 2) newOrder.push(n);
      for (let n = 44; n >= 2; n -= 2) newOrder.push(n);
      for (const n of newOrder) {
        insert.run(
          `evt-new-${pad2(n)}`,
          targetId,
          "REVIEW_NOTE_UPDATED",
          '{"secretBody":"must-not-leak","group":"new"}',
          `2099-01-01T00:02:${pad2(n)}.000Z`,
        );
      }
      for (let n = 1; n <= 10; n += 1) {
        insert.run(
          `evt-other-${pad2(n)}`,
          otherId,
          "REVIEW_NOTE_UPDATED",
          '{"secretBody":"must-not-leak","group":"other"}',
          `2099-03-01T00:00:${pad2(n)}.000Z`,
        );
      }
    } finally {
      db.close();
    }

    const expectedTop50 = [
      ...Array.from({ length: 45 }, (_, index) => `evt-new-${pad2(45 - index)}`),
      "evt-tie-10",
      "evt-tie-09",
      "evt-tie-08",
      "evt-tie-07",
      "evt-tie-06",
    ];

    const snapshotState = () => {
      const checkDb = new DatabaseSync(join(home, "state", "sorage.sqlite3"));
      try {
        const handoff = checkDb
          .prepare(
            "SELECT revision, row_version, review_state, first_fetched_at, review_engaged_at, updated_at FROM handoffs WHERE id = ?",
          )
          .get(targetId);
        const events = checkDb.prepare("SELECT COUNT(*) AS count, MAX(rowid) AS max_rowid FROM events").get() as {
          count: number;
          max_rowid: number;
        };
        return { handoff, events };
      } finally {
        checkDb.close();
      }
    };

    const before = snapshotState();

    // Verify HTTP GET /api/v1/handoffs/{id}/events for sender, recipient, and User.
    const httpRecipient = await call(`/api/v1/handoffs/${targetId}/events?as=timeline-recipient`, { bearer: apiToken });
    expect(httpRecipient.status).toBe(200);
    const httpEvents = json(httpRecipient).data as Array<Record<string, unknown>>;
    expect(httpEvents).toHaveLength(50);
    expect(httpEvents.map((entry) => entry.id)).toEqual(expectedTop50);

    const httpSender = await call(`/api/v1/handoffs/${targetId}/events?as=timeline-sender`, { bearer: apiToken });
    expect(httpSender.status).toBe(200);
    expect(json(httpSender).data).toEqual(httpEvents);

    const httpUser = await call(`/api/v1/handoffs/${targetId}/events?asUser=true`, { bearer: apiToken });
    expect(httpUser.status).toBe(200);
    expect(json(httpUser).data).toEqual(httpEvents);

    // Non-participant Project is hidden behind HANDOFF_NOT_FOUND on HTTP.
    const httpDenied = await call(`/api/v1/handoffs/${targetId}/events?as=timeline-stranger`, { bearer: apiToken });
    expect(httpDenied.status).toBe(404);
    expect(json(httpDenied).error.code).toBe("HANDOFF_NOT_FOUND");

    // Verify compiled CLI `sorage events --json` against the exact same database returns identical 50 events for recipient, sender, and User.
    const compiledBinary = fileURLToPath(new URL("../../../../dist/sorage", import.meta.url));
    for (const [args, cwd] of [
      [["events", targetId, "--as", "timeline-recipient", "--json"], recipientPath],
      [["events", targetId, "--as", "timeline-sender", "--json"], senderPath],
      [["events", targetId, "--as-user", "--json"], recipientPath],
    ] as const) {
      const cliRun = spawnSync(compiledBinary, [...args], {
        cwd,
        encoding: "utf8",
        env: { ...process.env, SORAGE_HOME: home },
      });
      expect(cliRun.status, cliRun.stderr).toBe(0);
      const cliEvents = (JSON.parse(cliRun.stdout) as { data: Array<Record<string, unknown>> }).data;
      expect(cliEvents).toHaveLength(50);
      expect(cliEvents.map((entry) => entry.id)).toEqual(expectedTop50);
      expect(cliEvents).toEqual(httpEvents);
    }

    // Non-participant Project is hidden behind HANDOFF_NOT_FOUND on CLI.
    const cliDenied = spawnSync(compiledBinary, ["events", targetId, "--as", "timeline-stranger", "--json"], {
      cwd: strangerPath,
      encoding: "utf8",
      env: { ...process.env, SORAGE_HOME: home },
    });
    expect(cliDenied.status).toBe(66);
    expect((JSON.parse(cliDenied.stderr) as { error: { code: string } }).error.code).toBe("HANDOFF_NOT_FOUND");

    // Verify metadata-only shape, evicted boundary/cross-handoff IDs, and zero database mutation.
    for (const evicted of ["evt-tie-05", "evt-tie-01", "evt-old-05", "evt-other-10"]) {
      expect(httpEvents.map((entry) => entry.id)).not.toContain(evicted);
    }
    expect(httpEvents.some((entry) => entry.eventType === "HANDOFF_CREATED")).toBe(false);
    for (const entry of httpEvents) {
      expect(Object.keys(entry).sort()).toEqual(["actorId", "actorKind", "createdAt", "eventType", "id", "rowVersion"]);
      expect(JSON.stringify(entry)).not.toContain("must-not-leak");
    }
    expect(snapshotState()).toEqual(before);
  });
});

describe("TASK-176 path-based revise API-token gate (API-004)", () => {
  async function issueSessionToken(): Promise<string> {
    const secret = createNodeWebSecretStore({
      stateDir: join(home, "state"),
      clock: { now: () => new Date() },
    }).issue();
    expect(secret.ok).toBe(true);
    if (!secret.ok) throw new Error("failed to issue web secret");
    const exchanged = await call("/api/v1/session", { method: "POST", body: { secret: secret.value.secret } });
    expect(exchanged.status).toBe(200);
    return json(exchanged).data.token as string;
  }

  function snapshotDomainTables(): Record<string, unknown[]> {
    const db = new DatabaseSync(join(home, "state", "sorage.sqlite3"), { readOnly: true });
    try {
      return {
        handoffs: db.prepare("SELECT * FROM handoffs ORDER BY rowid").all(),
        artifacts: db.prepare("SELECT * FROM artifacts ORDER BY rowid").all(),
        records: db.prepare("SELECT * FROM content_records ORDER BY rowid").all(),
        notes: db.prepare("SELECT * FROM review_notes ORDER BY rowid").all(),
        events: db.prepare("SELECT * FROM events ORDER BY rowid").all(),
        intents: db.prepare("SELECT * FROM pending_fs_ops ORDER BY rowid").all(),
        receipts: db.prepare("SELECT * FROM idempotency_keys ORDER BY rowid").all(),
        deletionRequests: db.prepare("SELECT * FROM deletion_requests ORDER BY rowid").all(),
      };
    } finally {
      db.close();
    }
  }

  it("refuses session-token JSON path and external-source revise before reading any source while preserving API-token and session shapes", async () => {
    const reviseSenderDir = join(home, "revise-gate-sender");
    const reviseExternalDir = join(home, "revise-gate-external");
    mkdirSync(reviseSenderDir, { recursive: true });
    mkdirSync(reviseExternalDir, { recursive: true });
    const initialFile = join(reviseSenderDir, "v1.md");
    const inWorkspaceV2 = join(reviseSenderDir, "v2.md");
    const externalV3 = join(reviseExternalDir, "external-v3.md");
    const nonexistentPath = join(home, "never-created-revise-probe.md");
    writeFileSync(initialFile, "# Revision 1\n", "utf8");
    writeFileSync(inWorkspaceV2, "# Revision 2 in workspace\n", "utf8");
    writeFileSync(externalV3, "# Revision 3 outside workspace\n", "utf8");

    const projectAdded = await call("/api/v1/projects", {
      method: "POST",
      bearer: apiToken,
      body: { name: "Revise Gate Sender", dir: reviseSenderDir, asUser: true },
    });
    expect(projectAdded.status, projectAdded.body).toBe(201);

    const created = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: {
        to: ["web-app"],
        title: "Revise Gate Brief",
        path: initialFile,
        senderPath: reviseSenderDir,
        as: "revise-gate-sender",
      },
    });
    expect(created.status, created.body).toBe(201);
    const id = json(created).data.handoffs[0].handoffId as string;

    const noted = await call(`/api/v1/handoffs/${id}/review-note`, {
      method: "PUT",
      bearer: apiToken,
      body: { text: "Please revise", as: "web-app", targetRevision: 1, expectedRowVersion: 1 },
    });
    expect(noted.status, noted.body).toBe(200);

    const sessionToken = await issueSessionToken();
    const importPathRefusal = await call("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: sessionToken,
      body: { to: ["web-app"], title: "Blocked", path: initialFile, asUser: true },
    });
    expect(importPathRefusal.status).toBe(403);
    const expectedRefusal = json(importPathRefusal).error as { code: string; message: string };
    expect(expectedRefusal.code).toBe("FORBIDDEN_ACTOR");

    const beforeRefusals = snapshotDomainTables();
    const refusalCases: Array<{
      name: string;
      body: Record<string, unknown>;
      extra?: Record<string, string>;
    }> = [
      {
        name: "in-workspace path as sender",
        body: { path: inWorkspaceV2, as: "revise-gate-sender", expectedRowVersion: 2 },
      },
      {
        name: "external path with allowExternalSource true",
        body: { path: externalV3, allowExternalSource: true, asUser: true, expectedRowVersion: 2 },
      },
      {
        name: "external path with allowExternalSource false",
        body: { path: externalV3, allowExternalSource: false, asUser: true, expectedRowVersion: 2 },
      },
      {
        name: "nonexistent path refused before filesystem read",
        body: { path: nonexistentPath, asUser: true, expectedRowVersion: 2 },
      },
      {
        name: "directory path refused before source stat",
        body: { path: reviseSenderDir, asUser: true, expectedRowVersion: 2 },
      },
      {
        name: "mixed path and noChange payload",
        body: { path: inWorkspaceV2, noChange: true, reason: "mixed", asUser: true, expectedRowVersion: 2 },
      },
      {
        name: "noChange carrying allowExternalSource true",
        body: { noChange: true, reason: "kept", allowExternalSource: true, asUser: true, expectedRowVersion: 2 },
      },
      {
        name: "noChange carrying allowExternalSource false",
        body: { noChange: true, reason: "kept", allowExternalSource: false, asUser: true, expectedRowVersion: 2 },
      },
      {
        name: "path without actor context",
        body: { path: inWorkspaceV2, expectedRowVersion: 2 },
      },
      {
        name: "path with conflicting header and body idempotency keys",
        body: { path: inWorkspaceV2, idempotencyKey: "body-key", asUser: true, expectedRowVersion: 2 },
        extra: { "idempotency-key": "header-key" },
      },
    ];

    for (const testCase of refusalCases) {
      const refused = await call(`/api/v1/handoffs/${id}/revise`, {
        method: "POST",
        bearer: sessionToken,
        body: testCase.body,
        ...(testCase.extra !== undefined ? { extra: testCase.extra } : {}),
      });
      expect(refused.status, `${testCase.name}: ${refused.body}`).toBe(403);
      expect(json(refused).error, testCase.name).toMatchObject({
        code: expectedRefusal.code,
        message: expectedRefusal.message,
      });
    }
    expect(snapshotDomainTables()).toEqual(beforeRefusals);
    const unchanged = await call(`/api/v1/handoffs/${id}?asUser=true`, { bearer: apiToken });
    expect(json(unchanged).data).toMatchObject({ revision: 1, rowVersion: 2, reviewState: "changes_requested" });

    // Session token keeps JSON no-change resolution.
    const sessionNoChange = await call(`/api/v1/handoffs/${id}/revise`, {
      method: "POST",
      bearer: sessionToken,
      body: { noChange: true, reason: "No document edit needed", asUser: true, expectedRowVersion: 2 },
    });
    expect(sessionNoChange.status, sessionNoChange.body).toBe(200);
    expect(json(sessionNoChange).data).toMatchObject({ revision: 1, rowVersion: 3, reviewState: "awaiting_recipient" });

    // Session token keeps multipart upload revision.
    const boundary = "task-176-session-multipart";
    const multipartBody = Buffer.concat([
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="expectedRowVersion"\r\n\r\n3\r\n`),
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="session-upload.md"\r\nContent-Type: text/markdown\r\n\r\n`,
      ),
      Buffer.from("# Revised via browser upload\n"),
      Buffer.from(`\r\n--${boundary}--\r\n`),
    ]);
    const sessionMultipart = await call(`/api/v1/handoffs/${id}/revise?asUser=true`, {
      method: "POST",
      bearer: sessionToken,
      rawBody: multipartBody,
      extra: { "content-type": `multipart/form-data; boundary=${boundary}` },
    });
    expect(sessionMultipart.status, sessionMultipart.body).toBe(200);
    expect(json(sessionMultipart).data).toMatchObject({ revision: 2, rowVersion: 4 });

    // API token keeps in-workspace JSON path revision.
    const apiWorkspaceRevise = await call(`/api/v1/handoffs/${id}/revise`, {
      method: "POST",
      bearer: apiToken,
      body: { path: realpathSync(inWorkspaceV2), as: "revise-gate-sender", expectedRowVersion: 4 },
    });
    expect(apiWorkspaceRevise.status, apiWorkspaceRevise.body).toBe(200);
    expect(json(apiWorkspaceRevise).data).toMatchObject({ revision: 3, rowVersion: 5, replayed: false });

    // API token enforces workspace boundary without allowExternalSource and accepts it with the override + replay.
    const apiExternalRefused = await call(`/api/v1/handoffs/${id}/revise`, {
      method: "POST",
      bearer: apiToken,
      body: { path: realpathSync(externalV3), as: "revise-gate-sender", expectedRowVersion: 5 },
    });
    expect(apiExternalRefused.status, apiExternalRefused.body).toBe(403);
    expect(json(apiExternalRefused).error.code).toBe("SOURCE_OUTSIDE_WORKSPACE");

    const replayKey = "task-176-api-path-replay";
    const apiExternalAllowed = await call(`/api/v1/handoffs/${id}/revise`, {
      method: "POST",
      bearer: apiToken,
      extra: { "idempotency-key": replayKey },
      body: { path: externalV3, allowExternalSource: true, as: "revise-gate-sender", expectedRowVersion: 5 },
    });
    expect(apiExternalAllowed.status, apiExternalAllowed.body).toBe(200);
    expect(json(apiExternalAllowed).data).toMatchObject({ revision: 4, rowVersion: 6, replayed: false });

    const apiReplayed = await call(`/api/v1/handoffs/${id}/revise`, {
      method: "POST",
      bearer: apiToken,
      extra: { "idempotency-key": replayKey },
      body: { path: externalV3, allowExternalSource: true, as: "revise-gate-sender" },
    });
    expect(apiReplayed.status, apiReplayed.body).toBe(200);
    expect(json(apiReplayed).data).toEqual({ ...json(apiExternalAllowed).data, replayed: true });
    expect(apiReplayed.headers["x-request-id"]).not.toBe(apiExternalAllowed.headers["x-request-id"]);

    // A browser session cannot replay a committed API-token path revise receipt either.
    const sessionReplayBlocked = await call(`/api/v1/handoffs/${id}/revise`, {
      method: "POST",
      bearer: sessionToken,
      extra: { "idempotency-key": replayKey },
      body: { path: externalV3, allowExternalSource: true, as: "revise-gate-sender" },
    });
    expect(sessionReplayBlocked.status, sessionReplayBlocked.body).toBe(403);
    expect(json(sessionReplayBlocked).error).toMatchObject({
      code: expectedRefusal.code,
      message: expectedRefusal.message,
    });
  });
});
