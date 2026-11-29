import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { createServer as createNetServer, type AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import {
  createNodeApiTokenStore,
  createNodeTokenEntropy,
  createNodeWebSecretStore,
} from "@sorage/adapters/src/token-store";
import { initializeInstallation } from "@sorage/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createSessionService } from "../../src/auth";
import { createDomainRoutes } from "../../src/domain-routes";
import { createDaemonConfigService } from "../../src/runtime";
import { createDaemonServer } from "../../src/server";

/**
 * TASK-176 contract over the per-shape API-004 gate on POST /api/v1/handoffs/{id}/revise:
 * pins the exact FORBIDDEN_ACTOR refusal envelopes for browser-session JSON path and
 * allowExternalSource requests beside POST /api/v1/handoffs/import-path, and confirms
 * browser-session JSON no-change revisions remain accepted. Refresh with SORAGE_UPDATE_GOLDENS=1.
 */
const REQUEST_ID = "2f0ac9a0-0000-4000-8000-000000000176";
const UUID_PATTERN = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;

const home = mkdtempSync(join(tmpdir(), "sorage-revise-gate-contract-"));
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

let port = 0;
let apiToken = "";
let sessionToken = "";
let handoffId = "";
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

interface Captured {
  status: number;
  headers: Record<string, string>;
  body: unknown;
}

function capture(path: string, init: { method?: string; bearer?: string; body?: unknown }): Promise<Captured> {
  return new Promise((resolve, reject) => {
    const payload = init.body === undefined ? null : JSON.stringify(init.body);
    const headers: Record<string, string> = {
      host: `127.0.0.1:${port}`,
      ...(init.bearer !== undefined ? { authorization: `Bearer ${init.bearer}` } : {}),
      ...(payload !== null ? { "content-type": "application/json" } : {}),
    };
    const outgoing = httpRequest(
      { host: "127.0.0.1", port, path, method: init.method ?? "GET", headers, agent: false },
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
  const init = initializeInstallation(createNodeInitPorts(), { vaultPath: join(home, "vault") });
  expect(init.ok).toBe(true);
  port = await freePort();
  const stateDir = join(home, "state");
  const tokenStore = createNodeApiTokenStore({ stateDir });
  tokenStore.ensure();
  apiToken = tokenStore.read() as string;
  const webSecret = createNodeWebSecretStore({ stateDir, clock: { now: () => new Date() } });
  const server = createDaemonServer({
    host: "127.0.0.1",
    port,
    endpoints: { installationId: init.ok ? init.value.installationId : "x", version: "0.1.7-contract" },
    idGenerator: { next: () => REQUEST_ID },
    auth: createSessionService({ token: tokenStore, webSecret, entropy: createNodeTokenEntropy() }),
    tokenRotate: () => tokenStore.rotate(),
    config: createDaemonConfigService({ host: "127.0.0.1", port, startedAt: "2026-11-29T00:00:00.000Z" }),
    domainRoutes: createDomainRoutes({}),
  });
  await new Promise<void>((resolve) => server.listen(port, "127.0.0.1", resolve));
  closer.push(() => server.close());

  for (const [name, dir] of [
    ["Revise Sender", senderDir],
    ["Revise Recipient", recipientDir],
  ] as const) {
    const added = await capture("/api/v1/projects", {
      method: "POST",
      bearer: apiToken,
      body: { name, dir, asUser: true },
    });
    expect(added.status).toBe(201);
  }
  const created = await capture("/api/v1/handoffs/import-path", {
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

  const noted = await capture(`/api/v1/handoffs/${handoffId}/review-note`, {
    method: "PUT",
    bearer: apiToken,
    body: { text: "Needs update", as: "revise-recipient", targetRevision: 1, expectedRowVersion: 1 },
  });
  expect(noted.status).toBe(200);

  const issued = webSecret.issue();
  expect(issued.ok).toBe(true);
  if (!issued.ok) return;
  const exchanged = await capture("/api/v1/session", { method: "POST", body: { secret: issued.value.secret } });
  expect(exchanged.status).toBe(200);
  sessionToken = (exchanged.body as { data: { token: string } }).data.token;
});

afterAll(() => {
  for (const close of closer) close();
  delete process.env.SORAGE_HOME;
  rmSync(home, { recursive: true, force: true });
});

describe("path-based revise API-token gate contract (API-004, TASK-176)", () => {
  it("pins identical FORBIDDEN_ACTOR refusals beside import-path and preserves session no-change revise", async () => {
    const importPathWithSession = await capture("/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: sessionToken,
      body: { to: ["revise-recipient"], title: "Blocked", path: initialFile, asUser: true },
    });
    const revisePathWithSession = await capture(`/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: sessionToken,
      body: { path: replacementFile, as: "revise-sender", expectedRowVersion: 2 },
    });
    const revisePathExternalOverrideWithSession = await capture(`/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: sessionToken,
      body: { path: externalFile, allowExternalSource: true, asUser: true, expectedRowVersion: 2 },
    });
    const reviseAllowExternalOnlyWithSession = await capture(`/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: sessionToken,
      body: { noChange: true, reason: "Keep current", allowExternalSource: false, asUser: true, expectedRowVersion: 2 },
    });
    const reviseNoChangeWithSession = await capture(`/api/v1/handoffs/${handoffId}/revise`, {
      method: "POST",
      bearer: sessionToken,
      body: { noChange: true, reason: "Keep current", asUser: true, expectedRowVersion: 2 },
    });

    // Exact parity between POST /api/v1/handoffs/import-path and every gated JSON revise refusal.
    for (const refused of [
      revisePathWithSession,
      revisePathExternalOverrideWithSession,
      reviseAllowExternalOnlyWithSession,
    ]) {
      expect(refused).toEqual(importPathWithSession);
    }

    const captured = normalize({
      importPathWithSession,
      revisePathWithSession,
      revisePathExternalOverrideWithSession,
      reviseAllowExternalOnlyWithSession,
      reviseNoChangeWithSession,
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
