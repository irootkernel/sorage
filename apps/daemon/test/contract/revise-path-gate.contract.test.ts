import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import { initializeInstallation } from "@sorage/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { type RunningDaemon, serveDaemon } from "../../src/runtime";
import { createDaemonServer } from "../../src/server";

/**
 * Contract over the per-shape API-004 / SVC-003 / RET-002 gate on
 * POST /api/v1/handoffs/{id}/revise: pins the exact FORBIDDEN_ACTOR refusal envelopes
 * for UDS `client` JSON path and allowExternalSource requests beside
 * POST /api/v1/handoffs/import-path, confirms UDS `client` JSON no-change revisions
 * remain accepted, and verifies loopback `api-token` ReviseByPath still succeeds.
 * Refresh with SORAGE_UPDATE_GOLDENS=1.
 */
const REQUEST_ID = "2f0ac9a0-0000-4000-8000-000000000176";
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const tmpRoot = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
const home = mkdtempSync(join(tmpRoot, "sr185rg-"));
const senderDir = join(home, "sender");
const recipientDir = join(home, "recipient");
const externalDir = join(home, "external");
mkdirSync(senderDir, { recursive: true });
mkdirSync(recipientDir, { recursive: true });
mkdirSync(externalDir, { recursive: true });
const initialFile = join(senderDir, "v1.md");
const replacementFile = join(senderDir, "v2.md");
const externalFile = join(externalDir, "secret.md");
writeFileSync(initialFile, "# Initial brief\n", "utf8");
writeFileSync(replacementFile, "# Revised brief\n", "utf8");
writeFileSync(externalFile, "# External file\n", "utf8");

let running: RunningDaemon | null = null;
let port = 0;
let apiToken = "";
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

function capture(
  target: { socketPath: string } | { host: string; port: number },
  path: string,
  init: { method?: string; bearer?: string; body?: unknown } = {},
): Promise<Captured> {
  return new Promise((resolve, reject) => {
    const payload = init.body === undefined ? null : JSON.stringify(init.body);
    const headers: Record<string, string> = {
      host: "socketPath" in target ? "localhost" : `127.0.0.1:${target.port}`,
      ...(init.bearer !== undefined ? { authorization: `Bearer ${init.bearer}` } : {}),
      ...(payload !== null ? { "content-type": "application/json" } : {}),
    };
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
    if (payload !== null) outgoing.write(payload);
    outgoing.end();
  });
}

function normalize(value: unknown): unknown {
  return JSON.parse(
    JSON.stringify(value, (_key, item: unknown) =>
      typeof item === "string"
        ? item.replace(UUID_PATTERN, (match) => (match.toLowerCase() === REQUEST_ID ? REQUEST_ID : "<uuid>"))
        : item,
    ),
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
  for (const [name, dir] of [
    ["Revise Sender", senderDir],
    ["Revise Recipient", recipientDir],
  ] as const) {
    const added = await capture(loopback, "/api/v1/projects", {
      method: "POST",
      bearer: apiToken,
      body: { name, dir, asUser: true },
    });
    expect(added.status).toBe(201);
  }
  const created = await capture(loopback, "/api/v1/handoffs/import-path", {
    method: "POST",
    bearer: apiToken,
    body: {
      to: ["revise-recipient"],
      title: "Contract Brief",
      path: initialFile,
      senderPath: senderDir,
      as: "revise-sender",
    },
  });
  expect(created.status).toBe(201);
  handoffId = ((created.body as { data: { handoffs: Array<{ handoffId: string }> } }).data.handoffs[0]?.handoffId ??
    "") as string;
  expect(handoffId).not.toBe("");

  const noted = await capture(loopback, `/api/v1/handoffs/${handoffId}/review-note`, {
    method: "PUT",
    bearer: apiToken,
    body: { text: "Needs update", as: "revise-recipient", targetRevision: 1, expectedRowVersion: 1 },
  });
  expect(noted.status).toBe(200);
});

afterAll(async () => {
  if (running !== null) await running.drain();
  if (savedHome === undefined) delete process.env.SORAGE_HOME;
  else process.env.SORAGE_HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

describe("path-based revise API-token gate contract (API-004, SVC-003, TASK-185)", () => {
  it("pins identical FORBIDDEN_ACTOR refusals on UDS client beside import-path, preserves UDS no-change, and allows loopback api-token ReviseByPath", async () => {
    if (running === null) throw new Error("daemon did not start");
    const uds = { socketPath: running.socketPath };
    const loopback = { host: "127.0.0.1", port };

    const importPathOnUds = await capture(uds, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: { to: ["revise-recipient"], title: "Blocked", path: initialFile, asUser: true },
    });
    const revisePathOnUds = await capture(uds, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: apiToken,
      body: { path: replacementFile, as: "revise-sender", expectedRowVersion: 2 },
    });
    const revisePathExternalOverrideOnUds = await capture(uds, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: apiToken,
      body: { path: externalFile, allowExternalSource: true, asUser: true, expectedRowVersion: 2 },
    });
    const reviseAllowExternalOnlyOnUds = await capture(uds, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: apiToken,
      body: { noChange: true, reason: "Keep current", allowExternalSource: false, asUser: true, expectedRowVersion: 2 },
    });
    const reviseNoChangeOnUds = await capture(uds, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      body: { noChange: true, reason: "Keep current", asUser: true, expectedRowVersion: 2 },
    });

    // Exact parity between POST /api/v1/handoffs/import-path and every gated JSON revise refusal on UDS.
    for (const refused of [revisePathOnUds, revisePathExternalOverrideOnUds, reviseAllowExternalOnlyOnUds]) {
      expect(refused).toEqual(importPathOnUds);
    }

    // Loopback api-token ReviseByPath remains accepted.
    const revisePathWithApiToken = await capture(loopback, `/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: apiToken,
      body: { path: replacementFile, as: "revise-sender", expectedRowVersion: 3 },
    });
    expect(revisePathWithApiToken.status).toBe(200);

    const captured = normalize({
      importPathOnUds,
      revisePathOnUds,
      revisePathExternalOverrideOnUds,
      reviseAllowExternalOnlyOnUds,
      reviseNoChangeOnUds,
    });
    const serialized = `${JSON.stringify({ responses: captured }, null, 2)}\n`;
    const goldenPath = fileURLToPath(new URL("./golden/daemon-revise-path-gate.json", import.meta.url));
    if (process.env.SORAGE_UPDATE_GOLDENS === "1") {
      mkdirSync(fileURLToPath(new URL("./golden/", import.meta.url)), { recursive: true });
      writeFileSync(goldenPath, serialized);
      return;
    }
    expect(serialized).toBe(readFileSync(goldenPath, "utf8"));
  });
});
