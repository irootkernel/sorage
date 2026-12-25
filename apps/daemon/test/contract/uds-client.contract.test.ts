import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import { initializeInstallation } from "@sorage/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningDaemon, serveDaemon } from "../../src/runtime";
import { createDaemonServer } from "../../src/server";

/**
 * Contract over the UDS `client` context and `run/daemon.json` `socketPath`
 * (TASK-178, updated in TASK-185 / RET-002): pins the `socketPath` discovery
 * record shape, portless `Host: localhost` refusal, retired routes (`404` on `/`
 * and `/api/v1/session`, `405` on `/api/v1/handoffs/upload`, `422` on multipart
 * `/revise`), `403 FORBIDDEN_ACTOR` refusals on remaining `local_only` operations
 * (including `ReviseByPath`), and allowed `client` operations (`health` and
 * `ReviseNoChange`). Refresh with SORAGE_UPDATE_GOLDENS=1.
 */
const REQUEST_ID = "2f0ac9a0-0000-4000-8000-000000000178";
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const tmpRoot = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
const home = mkdtempSync(join(tmpRoot, "sr178c-"));
const senderDir = join(home, "sender");
const recipientDir = join(home, "recipient");
mkdirSync(senderDir, { recursive: true });
mkdirSync(recipientDir, { recursive: true });
const initialFile = join(senderDir, "v1.md");
const replacementFile = join(senderDir, "v2.md");
writeFileSync(initialFile, "# Initial\n", "utf8");
writeFileSync(replacementFile, "# Revised\n", "utf8");

let running: RunningDaemon | null = null;
let port = 0;
let apiToken = "";
let senderId = "";
let senderBindingId = "";
let handoffId = "";
const savedHome = process.env.SORAGE_HOME;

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

interface Captured {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

function captureHttp(
  target: { socketPath: string } | { host: string; port: number },
  path: string,
  init: {
    method?: string;
    host?: string;
    bearer?: string;
    body?: unknown;
    rawBody?: Buffer;
    contentType?: string;
  } = {},
): Promise<Captured> {
  const payload =
    init.rawBody !== undefined ? init.rawBody : init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const headers: Record<string, string> = {
    host: init.host ?? ("socketPath" in target ? "localhost" : `127.0.0.1:${target.port}`),
    ...(init.bearer !== undefined ? { authorization: `Bearer ${init.bearer}` } : {}),
    ...(init.contentType !== undefined
      ? { "content-type": init.contentType }
      : init.body !== undefined
        ? { "content-type": "application/json" }
        : {}),
    ...(payload !== undefined ? { "content-length": String(Buffer.byteLength(payload)) } : {}),
  };
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      { ...target, path, method: init.method ?? "GET", headers, agent: false },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const flat: Record<string, string> = {};
          for (const [name, value] of Object.entries(response.headers)) {
            if (name === "date" || name === "connection" || name === "keep-alive") continue;
            flat[name] = Array.isArray(value) ? value.join(", ") : (value ?? "");
          }
          resolve({
            status: response.statusCode ?? 0,
            headers: flat,
            body: JSON.parse(Buffer.concat(chunks).toString("utf8") || "null"),
          });
        });
      },
    );
    outgoing.on("error", reject);
    if (payload !== undefined) outgoing.write(payload);
    outgoing.end();
  });
}

function normalize(value: unknown, currentVersion: string): unknown {
  return JSON.parse(
    JSON.stringify(value, (key, item: unknown) => {
      if (key === "startedAt" && typeof item === "string") return "<startedAt>";
      if (key === "pid" && typeof item === "number") return "<pid>";
      if (key === "port" && typeof item === "number") return "<port>";
      if (typeof item === "string") {
        let out = item.replaceAll(home, "<home>");
        if (port > 0) out = out.replaceAll(String(port), "<port>");
        if (currentVersion !== "" && out === currentVersion) return "<version>";
        out = out.replace(UUID_PATTERN, (match) => (match.toLowerCase() === REQUEST_ID ? REQUEST_ID : "<uuid>"));
        return out;
      }
      return item;
    }),
  );
}

beforeAll(async () => {
  process.env.SORAGE_HOME = home;
  port = await freePort();
  const init = initializeInstallation(createNodeInitPorts(), {
    vaultPath: join(home, "vault"),
    serverPort: port,
  });
  expect(init.ok).toBe(true);
  apiToken = readFileSync(join(home, "state", "api-token"), "utf8").trim();

  running = await serveDaemon({
    serverFactory: (opts) =>
      createDaemonServer({
        ...opts,
        endpoints: { installationId: opts.endpoints.installationId, version: "0.1.7-contract" },
        idGenerator: { next: () => REQUEST_ID },
      }),
    scheduleSweep: () => () => {},
    scheduleBackup: () => () => {},
    armSignals: () => {},
  });

  const loopback = { host: "127.0.0.1", port };
  const addedSender = await captureHttp(loopback, "/api/v1/projects", {
    method: "POST",
    bearer: apiToken,
    body: { name: "Contract Sender", dir: senderDir, asUser: true },
  });
  expect(addedSender.status).toBe(201);
  senderId = (addedSender.body as { data: { project: { id: string } } }).data.project.id;
  senderBindingId = (addedSender.body as { data: { binding: { id: string } } }).data.binding.id;

  const addedRecipient = await captureHttp(loopback, "/api/v1/projects", {
    method: "POST",
    bearer: apiToken,
    body: { name: "Contract Recipient", dir: recipientDir, asUser: true },
  });
  expect(addedRecipient.status).toBe(201);

  const created = await captureHttp(loopback, "/api/v1/handoffs/import-path", {
    method: "POST",
    bearer: apiToken,
    body: {
      to: ["contract-recipient"],
      title: "UDS Contract Brief",
      path: initialFile,
      senderPath: senderDir,
      as: "contract-sender",
    },
  });
  expect(created.status).toBe(201);
  handoffId = (created.body as { data: { handoffs: Array<{ handoffId: string }> } }).data.handoffs[0]?.handoffId ?? "";
  expect(handoffId).not.toBe("");

  const noted = await captureHttp(loopback, `/api/v1/handoffs/${handoffId}/review-note`, {
    method: "PUT",
    bearer: apiToken,
    body: { text: "Needs clarification", as: "contract-recipient", targetRevision: 1, expectedRowVersion: 1 },
  });
  expect(noted.status).toBe(200);
});

afterAll(async () => {
  if (running !== null) await running.drain();
  if (savedHome === undefined) delete process.env.SORAGE_HOME;
  else process.env.SORAGE_HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

describe("UDS client context and daemon.json socketPath contract (TASK-178, SVC-002, SVC-003)", () => {
  it("pins daemon.json socketPath, portless Host refusal, local_only refusals, and allowed client responses", async () => {
    if (running === null) throw new Error("daemon did not start");
    const uds = { socketPath: running.socketPath };
    const boundary = "uds-contract-boundary";
    const multipartFile = Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="v2.md"\r\nContent-Type: text/markdown\r\n\r\n# v2\r\n--${boundary}--\r\n`,
    );

    const daemonRecord = JSON.parse(readFileSync(join(home, "run", "daemon.json"), "utf8")) as Record<string, unknown>;
    const responses = {
      healthOnUds: await captureHttp(uds, "/api/v1/health"),
      hostPortRejectedOnUds: await captureHttp(uds, "/api/v1/health", { host: "localhost:46321" }),
      webShellNotFoundOnUds: await captureHttp(uds, "/"),
      sessionRetiredNotFoundOnUds: await captureHttp(uds, "/api/v1/session", {
        method: "POST",
        body: { secret: "S".repeat(48) },
      }),
      tokenRotateRefusedEvenWithApiTokenHeader: await captureHttp(uds, "/api/v1/token/rotate", {
        method: "POST",
        bearer: apiToken,
      }),
      importPathRefusedOnUds: await captureHttp(uds, "/api/v1/handoffs/import-path", {
        method: "POST",
        bearer: apiToken,
        body: { to: ["contract-recipient"], title: "Blocked", path: initialFile, asUser: true },
      }),
      uploadRetiredMethodNotAllowedOnUds: await captureHttp(uds, "/api/v1/handoffs/upload", {
        method: "POST",
        contentType: `multipart/form-data; boundary=${boundary}`,
        rawBody: multipartFile,
      }),
      reviseByPathRefusedOnUds: await captureHttp(uds, `/api/v1/handoffs/${handoffId}/revise`, {
        method: "POST",
        bearer: apiToken,
        body: { path: replacementFile, as: "contract-sender", expectedRowVersion: 2 },
      }),
      reviseMultipartRetiredConfigInvalidOnUds: await captureHttp(uds, `/api/v1/handoffs/${handoffId}/revise`, {
        method: "POST",
        contentType: `multipart/form-data; boundary=${boundary}`,
        rawBody: multipartFile,
      }),
      revealRefusedOnUds: await captureHttp(uds, `/api/v1/handoffs/${handoffId}/artifact/reveal?asUser=true`, {
        method: "POST",
      }),
      vaultMoveRefusedOnUds: await captureHttp(uds, "/api/v1/vault/move", {
        method: "POST",
        body: { to: join(home, "moved"), asUser: true },
      }),
      projectCreateRefusedOnUds: await captureHttp(uds, "/api/v1/projects", {
        method: "POST",
        body: { name: "Blocked", dir: senderDir, asUser: true },
      }),
      projectBindRefusedOnUds: await captureHttp(uds, `/api/v1/projects/${senderId}/bindings`, {
        method: "POST",
        body: { dir: senderDir, asUser: true },
      }),
      projectUnbindRefusedOnUds: await captureHttp(uds, `/api/v1/projects/${senderId}/bindings/${senderBindingId}`, {
        method: "DELETE",
        body: { dir: senderDir, asUser: true },
      }),
      projectResolveRefusedOnUds: await captureHttp(uds, "/api/v1/projects/resolve", {
        method: "POST",
        body: { path: senderDir },
      }),
      diagnosticsRefusedOnUds: await captureHttp(uds, "/api/v1/diagnostics"),
      reviseNoChangeAllowedOnUds: await captureHttp(uds, `/api/v1/handoffs/${handoffId}/revise`, {
        method: "POST",
        body: { noChange: true, reason: "Clarified", as: "contract-sender", expectedRowVersion: 2 },
      }),
    };

    for (const captured of Object.values(responses)) {
      expect(captured.headers["set-cookie"]).toBeUndefined();
      expect(captured.headers["x-content-type-options"]).toBe("nosniff");
      expect(captured.headers["referrer-policy"]).toBe("no-referrer");
    }

    const serialized = `${JSON.stringify(normalize({ daemonRecord, responses }, running.record.version), null, 2)}\n`;
    const goldenPath = fileURLToPath(new URL("./golden/daemon-uds-client.json", import.meta.url));
    if (process.env.SORAGE_UPDATE_GOLDENS === "1") {
      mkdirSync(fileURLToPath(new URL("./golden/", import.meta.url)), { recursive: true });
      writeFileSync(goldenPath, serialized);
      return;
    }
    expect(serialized).toBe(readFileSync(goldenPath, "utf8"));
  });
});
