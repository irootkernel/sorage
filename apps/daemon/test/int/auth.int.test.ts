import { createServer as createNetServer, type AddressInfo } from "node:net";
import { request as httpRequest } from "node:http";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createNodeApiTokenStore } from "@sorage/adapters/src/token-store";
import { createSessionService } from "../../src/auth";
import { createDaemonServer } from "../../src/server";

/**
 * The authentication surface over a real socket (SEC-002, SEC-020, RET-002):
 * bearer rules, retired `/api/v1/session` responses (401 unauthenticated, 404
 * authenticated), draining refusal, and rotation invalidating the prior API token.
 */
const installationId = "0f0e0d0c-0b0a-4000-8000-000000000002";
const version = "9.9.99-auth";

let port = 0;
let stateDir = "";
let tokenStore: ReturnType<typeof createNodeApiTokenStore>;
let session: ReturnType<typeof createSessionService>;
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

beforeAll(async () => {
  stateDir = mkdtempSync(join(tmpdir(), "sorage-daemon-auth-"));
  port = await freePort();
  tokenStore = createNodeApiTokenStore({ stateDir });
  tokenStore.ensure();
  session = createSessionService({ token: tokenStore });
  const server = createDaemonServer({
    host: "127.0.0.1",
    port,
    endpoints: { installationId, version },
    auth: session,
    tokenRotate: () => tokenStore.rotate(),
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  closer.push(() => server.close());
});

afterAll(() => {
  for (const close of closer) close();
  rmSync(stateDir, { recursive: true, force: true });
});

interface TestResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
}

function request(
  path: string,
  init?: { method?: string; bearer?: string | null; body?: unknown; rawBody?: string },
): Promise<TestResponse> {
  const headers: Record<string, string> = { host: `127.0.0.1:${port}` };
  if (init?.bearer !== undefined && init?.bearer !== null) headers.authorization = `Bearer ${init.bearer}`;
  const payload =
    init?.rawBody !== undefined ? init.rawBody : init?.body === undefined ? null : JSON.stringify(init.body);
  if (payload !== null) headers["content-type"] = "application/json";
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      { host: "127.0.0.1", port, path, method: init?.method ?? "GET", headers },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    outgoing.on("error", reject);
    if (payload !== null) outgoing.write(payload);
    outgoing.end();
  });
}

function json(response: TestResponse) {
  return JSON.parse(response.body);
}

describe("bearer rules on a protected route (SEC-020)", () => {
  it("rejects a missing Authorization header with UNAUTHENTICATED at 401", async () => {
    const response = await request("/api/v1/token/rotate", { method: "POST" });
    expect(response.status).toBe(401);
    expect(json(response)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
  });

  it("rejects an unknown token with TOKEN_INVALID at 401", async () => {
    const response = await request("/api/v1/token/rotate", { method: "POST", bearer: "A".repeat(43) });
    expect(response.status).toBe(401);
    expect(json(response)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });
  });
});

describe("the public meta endpoints stay unauthenticated", () => {
  it("serves health without a bearer token", async () => {
    const response = await request("/api/v1/health");
    expect(response.status).toBe(200);
  });
});

describe("retired /api/v1/session route (RET-002, TASK-185)", () => {
  it("returns 401 UNAUTHENTICATED unauthenticated and 404 NOT_FOUND authenticated with no cookies", async () => {
    const unauthPost = await request("/api/v1/session", { method: "POST", body: { secret: "S".repeat(48) } });
    expect(unauthPost.status).toBe(401);
    expect(json(unauthPost)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    expect(unauthPost.headers["set-cookie"]).toBeUndefined();

    const unauthGet = await request("/api/v1/session");
    expect(unauthGet.status).toBe(401);
    expect(json(unauthGet)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    const authedPost = await request("/api/v1/session", {
      method: "POST",
      bearer: tokenStore.read(),
      body: { secret: "S".repeat(48) },
    });
    expect(authedPost.status).toBe(404);
    expect(json(authedPost)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    expect(authedPost.headers["set-cookie"]).toBeUndefined();
  });
});

describe("a draining daemon refuses new mutations (SEC-015)", () => {
  it("answers a mutation with SERVICE_PAUSED at 423 while reads still answer", async () => {
    const drainPort = await freePort();
    let draining = false;
    const server = createDaemonServer({
      host: "127.0.0.1",
      port: drainPort,
      endpoints: { installationId, version },
      isDraining: () => draining,
    });
    await new Promise<void>((resolve) => server.listen(drainPort, "127.0.0.1", resolve));
    closer.push(() => server.close());
    draining = true;
    const mutation = await new Promise<{ status: number; body: string }>((resolve, reject) => {
      const outgoing = httpRequest(
        {
          host: "127.0.0.1",
          port: drainPort,
          path: "/api/v1/token/rotate",
          method: "POST",
          headers: { host: `127.0.0.1:${drainPort}` },
        },
        (response) => {
          const chunks: Buffer[] = [];
          response.on("data", (chunk: Buffer) => chunks.push(chunk));
          response.on("end", () =>
            resolve({ status: response.statusCode ?? 0, body: Buffer.concat(chunks).toString("utf8") }),
          );
        },
      );
      outgoing.on("error", reject);
      outgoing.end("{}");
    });
    expect(mutation.status).toBe(423);
    expect(JSON.parse(mutation.body)).toMatchObject({ error: { code: "SERVICE_PAUSED" } });
    // A read-only request during the same drain still answers.
    const health = await request("/api/v1/health");
    expect(health.status).toBe(200);
  });
});

describe("rotation invalidates the previous Installation API token (SEC-020)", () => {
  it("rotates for the Installation token and rejects pre-rotation material immediately", async () => {
    const stale = tokenStore.read() as string;
    const rotated = await request("/api/v1/token/rotate", { method: "POST", bearer: stale });
    expect(rotated.status).toBe(200);
    expect(json(rotated)).toMatchObject({ ok: true, data: { rotated: true } });
    const fresh = tokenStore.read() as string;
    expect(fresh).not.toBe(stale);
    expect(rotated.headers["set-cookie"]).toBeUndefined();
    expect(session.authenticate(stale)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });
    expect(session.authenticate(fresh)).toMatchObject({ ok: true, context: { kind: "api-token" } });
  });
});
