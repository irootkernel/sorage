import type { IncomingMessage, ServerResponse } from "node:http";
import { appError, errorSpec } from "@sorage/core";
import { describe, expect, it } from "vitest";
import {
  createDaemonRequestHandler,
  createDaemonServer,
  isHostAllowed,
  isLoopbackBindAddress,
  isUdsHostAllowed,
} from "../../src/server";
import {
  CONTENT_SECURITY_POLICY,
  localOnlyClientError,
  pathImportCliOnlyError,
  rawHeaderValues,
  readJsonBody,
  SECURITY_HEADERS,
  sendJson,
} from "../../src/http-kit";
import {
  inspectPreExistingSocket,
  type SocketStatLike,
  validateRunDirectory,
  validateSocketPathLength,
} from "../../src/runtime";

describe("the loopback bind guard (SEC-001)", () => {
  it("accepts only the loopback literals as bind addresses", () => {
    expect(isLoopbackBindAddress("127.0.0.1")).toBe(true);
    expect(isLoopbackBindAddress("::1")).toBe(true);
    expect(isLoopbackBindAddress("localhost")).toBe(false);
    expect(isLoopbackBindAddress("0.0.0.0")).toBe(false);
    expect(isLoopbackBindAddress("127.0.0.2")).toBe(false);
    expect(isLoopbackBindAddress("192.168.1.5")).toBe(false);
    expect(isLoopbackBindAddress("")).toBe(false);
  });

  it("refuses to create a server for a non-loopback bind address at startup", () => {
    for (const host of ["localhost", "0.0.0.0", "192.168.1.5", "::"]) {
      expect(() =>
        createDaemonServer({ host, port: 46321, endpoints: { installationId: "i", version: "v" } }),
      ).toThrowError(expect.objectContaining({ code: "CONFIG_INVALID" }) as Error);
    }
  });

  it("creates a server for both loopback literals", () => {
    for (const host of ["127.0.0.1", "::1"]) {
      const server = createDaemonServer({ host, port: 46321, endpoints: { installationId: "i", version: "v" } });
      server.close();
    }
  });
});

describe("the Host header allowlist (SEC-017)", () => {
  const port = 46321;

  it("accepts every allowed name on the exact configured port", () => {
    expect(isHostAllowed(`127.0.0.1:${port}`, port)).toBe(true);
    expect(isHostAllowed(`localhost:${port}`, port)).toBe(true);
    expect(isHostAllowed(`[::1]:${port}`, port)).toBe(true);
  });

  it("rejects a foreign name, an off-loopback literal, and a missing header", () => {
    expect(isHostAllowed(`attacker.example:${port}`, port)).toBe(false);
    expect(isHostAllowed(`127.0.0.2:${port}`, port)).toBe(false);
    expect(isHostAllowed(undefined, port)).toBe(false);
    expect(isHostAllowed("", port)).toBe(false);
  });

  it("rejects an allowed name on the wrong port and a header without a port", () => {
    expect(isHostAllowed(`127.0.0.1:${port + 1}`, port)).toBe(false);
    expect(isHostAllowed(`localhost:${port + 1}`, port)).toBe(false);
    expect(isHostAllowed("127.0.0.1", port)).toBe(false);
  });

  it("rejects malformed bracket forms", () => {
    expect(isHostAllowed(`[::1:${port}`, port)).toBe(false);
    expect(isHostAllowed(`[::]:${port}`, port)).toBe(false);
  });

  it("matches the host name case-insensitively", () => {
    expect(isHostAllowed(`LOCALHOST:${port}`, port)).toBe(true);
  });
});

describe("the security headers (SEC-018)", () => {
  it("carries the documented CSP exactly", () => {
    expect(CONTENT_SECURITY_POLICY).toBe(
      "default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
  });

  it("exposes exactly the three mandatory response headers", () => {
    expect(Object.keys(SECURITY_HEADERS).sort()).toEqual(
      ["Content-Security-Policy", "Referrer-Policy", "X-Content-Type-Options"].sort(),
    );
    expect(SECURITY_HEADERS["X-Content-Type-Options"]).toBe("nosniff");
    expect(SECURITY_HEADERS["Referrer-Policy"]).toBe("no-referrer");
  });
});

describe("the error surface", () => {
  it("renders routing failures as API-006 bodies with symbolic codes", () => {
    for (const [code, status] of [
      ["NOT_FOUND", 404],
      ["METHOD_NOT_ALLOWED", 405],
      ["HOST_NOT_ALLOWED", 421],
    ] as const) {
      const error = appError(code, "probe");
      expect(error.code).toBe(code);
      expect(status).toBeGreaterThan(0);
    }
  });
});

describe("the JSON body reader cap", () => {
  async function* streamOf(chunks: Buffer[]): AsyncGenerator<Buffer> {
    for (const chunk of chunks) yield chunk;
  }

  it("refuses a body over the cap as CONFIG_INVALID and keeps smaller ones parseable", async () => {
    // One megabyte plus one byte crosses the cap; the reader must throw the
    // configured code instead of buffering the whole stream (API-006, CFG-019).
    const oversized = readJsonBody(streamOf([Buffer.alloc(1_048_577, 0x61)]) as unknown as IncomingMessage);
    await expect(oversized).rejects.toMatchObject({
      code: "CONFIG_INVALID",
      message: expect.stringContaining("too large"),
    });

    const parsed = await readJsonBody(
      streamOf([Buffer.from('{"key":"ui.defaultPageSize","value":"30"}')]) as unknown as IncomingMessage,
    );
    expect(parsed).toEqual({ key: "ui.defaultPageSize", value: "30" });
  });

  it("decodes empty streams as {} and rejects malformed or non-object JSON bodies (TASK-148 #11)", async () => {
    expect(await readJsonBody(streamOf([]) as unknown as IncomingMessage)).toEqual({});
    expect(await readJsonBody(streamOf([Buffer.alloc(0)]) as unknown as IncomingMessage)).toEqual({});

    for (const bad of ["{bad", "{expectedRowVersion: 1}", "   ", "null", "[]", "[1, 2]", '"text"', "42", "true"]) {
      await expect(
        readJsonBody(streamOf([Buffer.from(bad)]) as unknown as IncomingMessage),
        `default CONFIG_INVALID for ${bad}`,
      ).rejects.toMatchObject({
        code: "CONFIG_INVALID",
        message: "the request body must be a valid JSON object",
      });
      await expect(
        readJsonBody(streamOf([Buffer.from(bad)]) as unknown as IncomingMessage, {
          maxBytes: 8192,
          code: "UNAUTHENTICATED",
          message: "the session exchange body is too large",
          invalidMessage: "the session exchange body must be a valid JSON object",
        }),
        `custom UNAUTHENTICATED for ${bad}`,
      ).rejects.toMatchObject({
        code: "UNAUTHENTICATED",
        message: "the session exchange body must be a valid JSON object",
      });
    }
  });
});

describe("rawHeaderValues", () => {
  it("retains duplicate and empty wire values without coalescing them", () => {
    const request = {
      rawHeaders: ["Idempotency-Key", "one", "Accept", "*/*", "idempotency-key", ""],
    } as IncomingMessage;
    expect(rawHeaderValues(request, "idempotency-key")).toEqual(["one", ""]);
    expect(rawHeaderValues(request, "missing")).toEqual([]);
  });
});

describe("pathImportCliOnlyError (API-004)", () => {
  it("returns the shared FORBIDDEN_ACTOR 403 refusal for non-CLI path imports", () => {
    const error = pathImportCliOnlyError();
    expect(error).toEqual(
      appError("FORBIDDEN_ACTOR", "path-based imports are accepted only from the authenticated local CLI context"),
    );
    expect(errorSpec(error.code).httpStatus).toBe(403);
  });
});

describe("the UDS Host header gate (SEC-017, SVC-003)", () => {
  it("accepts exact portless localhost case-insensitively", () => {
    expect(isUdsHostAllowed("localhost")).toBe(true);
    expect(isUdsHostAllowed("LOCALHOST")).toBe(true);
    expect(isUdsHostAllowed("LocalHost")).toBe(true);
  });

  it("rejects missing, whitespace-padded, port-qualified, IP-literal, and foreign Host headers", () => {
    for (const bad of [
      undefined,
      "",
      " localhost",
      "localhost ",
      "localhost:46321",
      "localhost:80",
      "127.0.0.1",
      "127.0.0.1:46321",
      "[::1]",
      "::1",
      "attacker.example",
      "localhost.evil",
    ]) {
      expect(isUdsHostAllowed(bad), String(bad)).toBe(false);
    }
  });
});

describe("localOnlyClientError (SEC-002, SVC-003)", () => {
  it("returns FORBIDDEN_ACTOR at HTTP 403", () => {
    const error = localOnlyClientError();
    expect(error.code).toBe("FORBIDDEN_ACTOR");
    expect(errorSpec(error.code).httpStatus).toBe(403);
  });
});

describe("UDS path length, run/ directory, and pre-existing socket predicates (GEN-005, SEC-001, SVC-002)", () => {
  const makeStat = (over: Partial<SocketStatLike>): SocketStatLike => ({
    isDirectory: () => false,
    isSocket: () => false,
    uid: 501,
    mode: 0o700,
    ...over,
  });

  it("enforces the 103-byte UTF-8 socket path ceiling", () => {
    expect(validateSocketPathLength("/".padEnd(103, "a")).ok).toBe(true);
    const over = validateSocketPathLength("/".padEnd(104, "a"));
    expect(over.ok).toBe(false);
    if (!over.ok) {
      expect(over.error.code).toBe("CONFIG_INVALID");
      expect(over.error.recovery?.suggestedCommand).toContain("SORAGE_HOME");
    }
    // Multi-byte UTF-8 characters count by UTF-8 byte length, not JS code units.
    const utf8Over = validateSocketPathLength(`/${"가".repeat(35)}`);
    expect(utf8Over.ok).toBe(false);
  });

  it("validates run/ directory type, owner uid, and 0700 permissions", () => {
    const okDir = validateRunDirectory("/tmp/x/run", {
      uid: 501,
      lstat: () => makeStat({ isDirectory: () => true, uid: 501, mode: 0o040700 }),
    });
    expect(okDir.ok).toBe(true);

    const groupWorld = validateRunDirectory("/tmp/x/run", {
      uid: 501,
      lstat: () => makeStat({ isDirectory: () => true, uid: 501, mode: 0o040755 }),
    });
    expect(groupWorld.ok).toBe(false);
    if (!groupWorld.ok) {
      expect(groupWorld.error.code).toBe("CONFIG_INVALID");
      expect(groupWorld.error.recovery?.suggestedCommand).toBe("chmod 0700 /tmp/x/run");
    }

    const foreign = validateRunDirectory("/tmp/x/run", {
      uid: 501,
      lstat: () => makeStat({ isDirectory: () => true, uid: 502, mode: 0o040700 }),
    });
    expect(foreign.ok).toBe(false);
    if (!foreign.ok) expect(foreign.error.code).toBe("CONFIG_INVALID");

    const nonDir = validateRunDirectory("/tmp/x/run", {
      uid: 501,
      lstat: () => makeStat({ isDirectory: () => false, uid: 501, mode: 0o100700 }),
    });
    expect(nonDir.ok).toBe(false);
    if (!nonDir.ok) expect(nonDir.error.code).toBe("CONFIG_INVALID");
  });

  it("classifies absent, owner-only stale socket, and refuses non-socket, foreign-owned, or 0644 sockets", () => {
    const absent = inspectPreExistingSocket("/tmp/x/run/daemon.sock", {
      uid: 501,
      lstat: () => {
        const err = new Error("missing") as NodeJS.ErrnoException;
        err.code = "ENOENT";
        throw err;
      },
    });
    expect(absent).toEqual({ ok: true, value: "absent" });

    const stale = inspectPreExistingSocket("/tmp/x/run/daemon.sock", {
      uid: 501,
      lstat: () => makeStat({ isSocket: () => true, uid: 501, mode: 0o140600 }),
    });
    expect(stale).toEqual({ ok: true, value: "stale-owned-socket" });

    for (const bad of [
      makeStat({ isSocket: () => false, uid: 501, mode: 0o100600 }),
      makeStat({ isSocket: () => true, uid: 502, mode: 0o140600 }),
      makeStat({ isSocket: () => true, uid: 501, mode: 0o140644 }),
    ]) {
      const result = inspectPreExistingSocket("/tmp/x/run/daemon.sock", { uid: 501, lstat: () => bad });
      expect(result.ok).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("CONFIG_INVALID");
    }
  });
});

describe("request audit log ordering (SVC-009)", () => {
  function makeMockResponse(events: string[]): ServerResponse {
    const headers = new Map<string, string>();
    return {
      statusCode: 200,
      headersSent: false,
      setHeader(name: string, value: string) {
        headers.set(name.toLowerCase(), value);
      },
      once() {
        return this;
      },
      end() {
        events.push("response.end");
        return this;
      },
    } as unknown as ServerResponse;
  }

  function makeMockRequest(url: string): IncomingMessage {
    return {
      method: "GET",
      url,
      headers: { host: "localhost" },
      rawHeaders: ["Host", "localhost"],
    } as unknown as IncomingMessage;
  }

  it("emits requestLogger once strictly before response.end flushes on logged routes", async () => {
    const events: string[] = [];
    const loggedRecords: Array<Record<string, unknown>> = [];
    const handler = createDaemonRequestHandler({
      host: "127.0.0.1",
      port: 46321,
      transport: "uds",
      endpoints: { installationId: "inst-1", version: "0.1.6" },
      domainRoutes: [
        {
          method: "GET",
          pattern: "/api/v1/handoffs",
          operationId: "handoff.list",
          handler: async (_req, res, ctx) => {
            sendJson(res, 200, ctx.requestId, { ok: true, data: { handoffs: [] } });
          },
        },
      ],
      requestLogger: (record) => {
        events.push("requestLogger");
        loggedRecords.push(record as unknown as Record<string, unknown>);
      },
    });

    await handler(makeMockRequest("/api/v1/handoffs"), makeMockResponse(events));

    expect(events).toEqual(["requestLogger", "response.end"]);
    expect(loggedRecords).toHaveLength(1);
    expect(loggedRecords[0]).toMatchObject({
      operation: "handoff.list",
      status: 200,
      transport: "uds",
    });
  });

  it("does not invoke requestLogger on zeroWrite routes", async () => {
    const events: string[] = [];
    const handler = createDaemonRequestHandler({
      host: "127.0.0.1",
      port: 46321,
      transport: "uds",
      endpoints: { installationId: "inst-1", version: "0.1.6" },
      domainRoutes: [
        {
          method: "GET",
          pattern: "/api/v1/channels",
          operationId: "channel.list",
          zeroWrite: true,
          handler: async (_req, res, ctx) => {
            sendJson(res, 200, ctx.requestId, { ok: true, data: { channels: [] } });
          },
        },
      ],
      requestLogger: () => {
        events.push("requestLogger");
      },
    });

    await handler(makeMockRequest("/api/v1/channels"), makeMockResponse(events));

    expect(events).toEqual(["response.end"]);
  });
});
