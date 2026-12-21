import { createHash } from "node:crypto";
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import { createNodeLaunchAgentPorts } from "@sorage/adapters/src/launchagent-ports";
import { createNodeProjectPorts } from "@sorage/adapters/src/project-command-ports";
import {
  type HandoffView,
  type MemoDetail,
  type MemoPage,
  type MemoReceipt,
  addProject,
  initializeInstallation,
} from "@sorage/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { DescribeDocument } from "../../src/operation-catalog";
import { type RunningDaemon, serveDaemon } from "../../src/runtime";

/**
 * TASK-192 Daemon HTTP explicit `context_refs` carriers, `Aquarium-Context`
 * header audit-only boundary, D11 replay invariance, OpenAPI/describe/operations
 * verification, and daemon/adapter `AQUARIUM_CONTEXT` stripping (CTX-002,
 * CTX-004, CTX-008, CTX-009, SVC-004, SVC-007, SVC-009, §44.7).
 */

const REF_FOREIGN = "aq:haepari:lock-request:req-http-t192-1";
const REF_GIT = "aq:git:repo:def1d916fe498a7319bc673ab7ab69b8e31e6404cdaa56222bd5ea613a920ac4";
const REF_ALT = "aq:podway:run:http-altered-ref";
const REF_HEADER_ONLY = "aq:podway:run:header-audit-only";
const REF_AMBIENT = "aq:podway:run:daemon-ambient-must-strip";
const OVERSIZED_REF = `aq:podway:run:${"z".repeat(250)}`;
const SEVENTEEN_DUP = Array.from({ length: 17 }, () => REF_FOREIGN);
const K6_OPERATIONS_SHA256 = "81cd77c5fb7f7ee951e402bdc811617f009991447720c54148b55df979e84922";

const trackedOpenApiPath = fileURLToPath(new URL("../../../../docs/specs/schemas/openapi-v1.json", import.meta.url));
const tmpRoot = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
const home = mkdtempSync(join(tmpRoot, "sr192h-"));
const alphaDir = join(home, "alpha");
const betaDir = join(home, "beta");
const savedHome = process.env.SORAGE_HOME;
const savedAmbient = process.env.AQUARIUM_CONTEXT;

let running: RunningDaemon | null = null;
let port = 0;
let apiToken = "";
let alphaId = "";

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

interface HttpResult {
  status: number;
  rawBody: string;
  body: Record<string, unknown>;
}

function sendHttp(
  target: { socketPath: string } | { host: string; port: number },
  path: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | Buffer;
  } = {},
): Promise<HttpResult> {
  const headers: Record<string, string> = {
    host: "socketPath" in target ? "localhost" : `127.0.0.1:${target.port}`,
    ...options.headers,
  };
  return new Promise((resolve, reject) => {
    const req = httpRequest({ ...target, path, method: options.method ?? "GET", headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const rawBody = Buffer.concat(chunks).toString("utf8");
        resolve({
          status: res.statusCode ?? 0,
          rawBody,
          body: JSON.parse(rawBody) as Record<string, unknown>,
        });
      });
    });
    req.on("error", reject);
    if (options.body !== undefined) req.write(options.body);
    req.end();
  });
}

function buildMultipart(
  boundary: string,
  parts: Array<{ name: string; filename?: string; contentType?: string; value: string }>,
): Buffer {
  const lines: string[] = [];
  for (const part of parts) {
    lines.push(`--${boundary}`);
    const filenameAttr = part.filename !== undefined ? `; filename="${part.filename}"` : "";
    lines.push(`Content-Disposition: form-data; name="${part.name}"${filenameAttr}`);
    if (part.contentType !== undefined) lines.push(`Content-Type: ${part.contentType}`);
    lines.push("");
    lines.push(part.value);
  }
  lines.push(`--${boundary}--`, "");
  return Buffer.from(lines.join("\r\n"), "utf8");
}

function loopbackTarget() {
  return { host: "127.0.0.1", port };
}

function udsTarget() {
  if (running === null) throw new Error("daemon not started");
  return { socketPath: running.socketPath };
}

beforeAll(async () => {
  process.env.SORAGE_HOME = home;
  mkdirSync(alphaDir, { recursive: true });
  mkdirSync(betaDir, { recursive: true });
  port = await freePort();
  const init = initializeInstallation(createNodeInitPorts(), {
    vaultPath: join(home, "vault"),
    serverPort: port,
  });
  expect(init.ok).toBe(true);
  const projectPorts = createNodeProjectPorts();
  try {
    const addedA = addProject(projectPorts, {
      name: "Alpha",
      dir: alphaDir,
      userHome: homedir(),
      actor: { kind: "user", id: null },
    });
    const addedB = addProject(projectPorts, {
      name: "Beta",
      dir: betaDir,
      userHome: homedir(),
      actor: { kind: "user", id: null },
    });
    expect(addedA.ok && addedB.ok).toBe(true);
    if (addedA.ok) alphaId = addedA.value.project.id;
  } finally {
    projectPorts.close();
  }
  apiToken = readFileSync(join(home, "state", "api-token"), "utf8").trim();

  // Set AQUARIUM_CONTEXT before daemon startup; serveDaemon MUST delete it.
  process.env.AQUARIUM_CONTEXT = JSON.stringify({ v: 1, refs: [REF_AMBIENT] });
  running = await serveDaemon({
    scheduleSweep: () => () => {},
    scheduleBackup: () => () => {},
    armSignals: () => {},
  });
});

afterAll(async () => {
  if (running !== null) await running.drain();
  if (savedHome === undefined) delete process.env.SORAGE_HOME;
  else process.env.SORAGE_HOME = savedHome;
  if (savedAmbient === undefined) delete process.env.AQUARIUM_CONTEXT;
  else process.env.AQUARIUM_CONTEXT = savedAmbient;
  rmSync(home, { recursive: true, force: true });
});

describe("TASK-192 Daemon AQUARIUM_CONTEXT stripping (CTX-008, §44.7)", () => {
  it("deleted process.env.AQUARIUM_CONTEXT at daemon startup", () => {
    expect("AQUARIUM_CONTEXT" in process.env).toBe(false);
    expect(process.env.AQUARIUM_CONTEXT).toBeUndefined();
  });

  it("strips AQUARIUM_CONTEXT from LaunchAgent child environments spawned by adapters", () => {
    const probeDir = join(home, "env-probe");
    mkdirSync(probeDir, { recursive: true });
    const fakeLaunchctl = join(probeDir, "fake-launchctl.sh");
    writeFileSync(
      fakeLaunchctl,
      '#!/bin/sh\nif env | grep -q "^AQUARIUM_CONTEXT="; then echo "LEAKED" >&2; exit 9; fi\nexit 0\n',
    );
    chmodSync(fakeLaunchctl, 0o755);

    const prev = process.env.AQUARIUM_CONTEXT;
    process.env.AQUARIUM_CONTEXT = JSON.stringify({ v: 1, refs: [REF_AMBIENT] });
    try {
      const laPorts = createNodeLaunchAgentPorts({ launchctlBin: fakeLaunchctl });
      expect(laPorts.isLoaded(501)).toBe(true);
    } finally {
      if (prev === undefined) delete process.env.AQUARIUM_CONTEXT;
      else process.env.AQUARIUM_CONTEXT = prev;
    }
  });
});

describe("TASK-192 POST /api/v1/memos explicit context_refs across UDS client and loopback", () => {
  for (const transport of ["uds", "loopback"] as const) {
    const target = () => (transport === "uds" ? udsTarget() : loopbackTarget());
    const authHeaders = (): Record<string, string> =>
      transport === "loopback" ? { authorization: `Bearer ${apiToken}` } : {};

    it(`[${transport}] persists JSON context_refs, ignores Aquarium-Context header, preserves D11 replay, and fails closed 422`, async () => {
      // 1. Aquarium-Context header alone is strictly advisory/audit-only (never persisted).
      const headerOnly = await sendHttp(target(), "/api/v1/memos", {
        method: "POST",
        headers: {
          ...authHeaders(),
          "content-type": "application/json",
          "aquarium-context": REF_HEADER_ONLY,
        },
        body: JSON.stringify({ projectId: alphaId, title: `Header only ${transport}`, body: "plain" }),
      });
      expect(headerOnly.status).toBe(200);
      expect((headerOnly.body.data as MemoReceipt).memo.context_refs).toEqual([]);

      // 2. Explicit JSON context_refs persisted verbatim (deduped) without merging Aquarium-Context header.
      const idemKey =
        transport === "uds" ? "66666666-6666-4666-8666-666666666661" : "66666666-6666-4666-8666-666666666662";
      const created = await sendHttp(target(), "/api/v1/memos", {
        method: "POST",
        headers: {
          ...authHeaders(),
          "content-type": "application/json",
          "idempotency-key": idemKey,
          "aquarium-context": REF_HEADER_ONLY,
        },
        body: JSON.stringify({
          projectId: alphaId,
          title: `JSON refs ${transport}`,
          body: "memo body",
          context_refs: [REF_FOREIGN, REF_GIT, REF_FOREIGN],
        }),
      });
      expect(created.status).toBe(200);
      const createdReceipt = created.body.data as MemoReceipt;
      expect(createdReceipt.replayed).toBe(false);
      expect(createdReceipt.memo.context_refs).toEqual([REF_FOREIGN, REF_GIT]);

      // Readback via GET detail and GET list.
      const shown = await sendHttp(target(), `/api/v1/memos/${createdReceipt.memo.id}`, {
        headers: authHeaders(),
      });
      expect(shown.status).toBe(200);
      expect((shown.body.data as MemoDetail).context_refs).toEqual([REF_FOREIGN, REF_GIT]);

      const listed = await sendHttp(target(), `/api/v1/memos?projectId=${alphaId}`, {
        headers: authHeaders(),
      });
      expect(listed.status).toBe(200);
      expect((listed.body.data as MemoPage).items.find((i) => i.id === createdReceipt.memo.id)?.context_refs).toEqual([
        REF_FOREIGN,
        REF_GIT,
      ]);

      // 3. Keyed replay (execute & replay-only) with altered valid context_refs returns 200 replayed:true with first-recorded refs.
      for (const mode of ["execute", "replay-only"] as const) {
        const replayed = await sendHttp(target(), "/api/v1/memos", {
          method: "POST",
          headers: {
            ...authHeaders(),
            "content-type": "application/json",
            "idempotency-key": idemKey,
            "idempotency-mode": mode,
          },
          body: JSON.stringify({
            projectId: alphaId,
            title: `JSON refs ${transport}`,
            body: "memo body",
            context_refs: [REF_ALT],
          }),
        });
        expect(replayed.status, `${transport} ${mode} replay`).toBe(200);
        const replayReceipt = replayed.body.data as MemoReceipt;
        expect(replayReceipt.replayed).toBe(true);
        expect(replayReceipt.memo.id).toBe(createdReceipt.memo.id);
        expect(replayReceipt.memo.context_refs).toEqual([REF_FOREIGN, REF_GIT]);
      }

      // 4. Invalid explicit context_refs (including on replay) fails closed 422 MEMO_INVALID_INPUT before receipt lookup.
      for (const bad of ["not-array", null, [42], ["bad-ref"], [OVERSIZED_REF], SEVENTEEN_DUP]) {
        const res = await sendHttp(target(), "/api/v1/memos", {
          method: "POST",
          headers: {
            ...authHeaders(),
            "content-type": "application/json",
            "idempotency-key": idemKey,
          },
          body: JSON.stringify({
            projectId: alphaId,
            title: `JSON refs ${transport}`,
            body: "memo body",
            context_refs: bad,
          }),
        });
        expect(res.status).toBe(422);
        expect((res.body.error as { code?: string }).code).toBe("MEMO_INVALID_INPUT");
      }
    });

    it(`[${transport}] persists multipart meta.context_refs (with and without body part), preserves D11 replay, and fails closed 422`, async () => {
      const boundary = `----SorageMemoBoundary${transport}`;
      const mpKey =
        transport === "uds" ? "77777777-7777-4777-8777-777777777771" : "77777777-7777-4777-8777-777777777772";

      // Multipart with body part + meta.context_refs + Aquarium-Context header.
      const payload = buildMultipart(boundary, [
        {
          name: "meta",
          contentType: "application/json",
          value: JSON.stringify({
            projectId: alphaId,
            title: `Multipart refs ${transport}`,
            context_refs: [REF_FOREIGN, REF_GIT],
          }),
        },
        { name: "body", contentType: "text/plain", value: "multipart body text" },
      ]);
      const created = await sendHttp(target(), "/api/v1/memos", {
        method: "POST",
        headers: {
          ...authHeaders(),
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "idempotency-key": mpKey,
          "aquarium-context": REF_HEADER_ONLY,
        },
        body: payload,
      });
      expect(created.status).toBe(200);
      const createdReceipt = created.body.data as MemoReceipt;
      expect(createdReceipt.replayed).toBe(false);
      expect(createdReceipt.memo.context_refs).toEqual([REF_FOREIGN, REF_GIT]);

      // Multipart without body part + meta.context_refs.
      const noBodyPayload = buildMultipart(boundary, [
        {
          name: "meta",
          contentType: "application/json",
          value: JSON.stringify({
            projectId: alphaId,
            title: `Multipart no-body refs ${transport}`,
            context_refs: [REF_GIT],
          }),
        },
      ]);
      const noBodyCreated = await sendHttp(target(), "/api/v1/memos", {
        method: "POST",
        headers: {
          ...authHeaders(),
          "content-type": `multipart/form-data; boundary=${boundary}`,
        },
        body: noBodyPayload,
      });
      expect(noBodyCreated.status).toBe(200);
      expect((noBodyCreated.body.data as MemoReceipt).memo.context_refs).toEqual([REF_GIT]);

      // Keyed replay with altered meta.context_refs returns first-recorded refs.
      const replayPayload = buildMultipart(boundary, [
        {
          name: "meta",
          contentType: "application/json",
          value: JSON.stringify({
            projectId: alphaId,
            title: `Multipart refs ${transport}`,
            context_refs: [REF_ALT],
          }),
        },
        { name: "body", contentType: "text/plain", value: "multipart body text" },
      ]);
      const replayed = await sendHttp(target(), "/api/v1/memos", {
        method: "POST",
        headers: {
          ...authHeaders(),
          "content-type": `multipart/form-data; boundary=${boundary}`,
          "idempotency-key": mpKey,
        },
        body: replayPayload,
      });
      expect(replayed.status).toBe(200);
      expect((replayed.body.data as MemoReceipt).replayed).toBe(true);
      expect((replayed.body.data as MemoReceipt).memo.context_refs).toEqual([REF_FOREIGN, REF_GIT]);

      // Invalid meta.context_refs fails closed 422 MEMO_INVALID_INPUT.
      const badPayload = buildMultipart(boundary, [
        {
          name: "meta",
          contentType: "application/json",
          value: JSON.stringify({
            projectId: alphaId,
            title: `Multipart bad refs ${transport}`,
            context_refs: SEVENTEEN_DUP,
          }),
        },
        { name: "body", contentType: "text/plain", value: "body" },
      ]);
      const badRes = await sendHttp(target(), "/api/v1/memos", {
        method: "POST",
        headers: {
          ...authHeaders(),
          "content-type": `multipart/form-data; boundary=${boundary}`,
        },
        body: badPayload,
      });
      expect(badRes.status).toBe(422);
      expect((badRes.body.error as { code?: string }).code).toBe("MEMO_INVALID_INPUT");
    });
  }
});

describe("TASK-192 loopback POST /api/v1/handoffs/import-path and /upload explicit context_refs", () => {
  it("POST /api/v1/handoffs/import-path persists context_refs, ignores Aquarium-Context header, preserves D11 replay, and fails closed 422 before source checks", async () => {
    const auth = { authorization: `Bearer ${apiToken}`, "content-type": "application/json" };
    const docPath = join(alphaDir, "import-doc.md");
    writeFileSync(docPath, "# Imported document\n", "utf8");

    // 1. Header-only Aquarium-Context never persists.
    const headerOnly = await sendHttp(loopbackTarget(), "/api/v1/handoffs/import-path", {
      method: "POST",
      headers: { ...auth, "aquarium-context": REF_HEADER_ONLY },
      body: JSON.stringify({
        to: ["beta"],
        title: "Import header-only",
        path: docPath,
        senderPath: alphaDir,
        as: "alpha",
      }),
    });
    expect(headerOnly.status).toBe(201);
    const headerHandoffId = (headerOnly.body.data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]
      ?.handoffId as string;
    const headerView = await sendHttp(loopbackTarget(), `/api/v1/handoffs/${headerHandoffId}?asUser=true`, {
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect((headerView.body.data as HandoffView).context_refs).toEqual([]);

    // 2. Explicit context_refs persisted verbatim (deduped) + keyed replay with altered refs.
    const importKey = "88888888-8888-4888-8888-888888888881";
    const created = await sendHttp(loopbackTarget(), "/api/v1/handoffs/import-path", {
      method: "POST",
      headers: { ...auth, "idempotency-key": importKey, "aquarium-context": REF_HEADER_ONLY },
      body: JSON.stringify({
        to: ["beta"],
        title: "Import explicit refs",
        path: docPath,
        senderPath: alphaDir,
        as: "alpha",
        context_refs: [REF_FOREIGN, REF_GIT, REF_FOREIGN],
      }),
    });
    expect(created.status).toBe(201);
    const handoffId = (created.body.data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]
      ?.handoffId as string;
    const got = await sendHttp(loopbackTarget(), `/api/v1/handoffs/${handoffId}?asUser=true`, {
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect((got.body.data as HandoffView).context_refs).toEqual([REF_FOREIGN, REF_GIT]);

    const replayed = await sendHttp(loopbackTarget(), "/api/v1/handoffs/import-path", {
      method: "POST",
      headers: { ...auth, "idempotency-key": importKey },
      body: JSON.stringify({
        to: ["beta"],
        title: "Import explicit refs",
        path: docPath,
        senderPath: alphaDir,
        as: "alpha",
        context_refs: [REF_ALT],
      }),
    });
    expect(replayed.status).toBe(201);
    expect((replayed.body.data as { replayed: boolean }).replayed).toBe(true);
    const afterReplay = await sendHttp(loopbackTarget(), `/api/v1/handoffs/${handoffId}?asUser=true`, {
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect((afterReplay.body.data as HandoffView).context_refs).toEqual([REF_FOREIGN, REF_GIT]);

    // 3. Invalid context_refs fails closed 422 HANDOFF_INVALID_INPUT BEFORE source/staging/receipt checks (even with missing file).
    for (const bad of ["not-array", null, [123], ["invalid"], [OVERSIZED_REF], SEVENTEEN_DUP]) {
      const res = await sendHttp(loopbackTarget(), "/api/v1/handoffs/import-path", {
        method: "POST",
        headers: { ...auth, "idempotency-key": importKey },
        body: JSON.stringify({
          to: ["beta"],
          title: "Bad import",
          path: join(alphaDir, "does-not-exist.md"),
          senderPath: alphaDir,
          as: "alpha",
          context_refs: bad,
        }),
      });
      expect(res.status).toBe(422);
      expect((res.body.error as { code?: string }).code).toBe("HANDOFF_INVALID_INPUT");
    }
  });

  it("POST /api/v1/handoffs/upload persists JSON-array context_refs field, rejects duplicates/invalid with 422, ignores Aquarium-Context header, and preserves D11 replay", async () => {
    const boundary = "----SorageUploadT192Boundary";
    const uploadKey = "99999999-9999-4999-8999-999999999991";

    // 1. Valid upload with context_refs text field + Aquarium-Context header (header ignored).
    const validForm = buildMultipart(boundary, [
      { name: "to", value: "beta" },
      { name: "title", value: "Upload explicit refs" },
      { name: "context_refs", value: JSON.stringify([REF_FOREIGN, REF_GIT, REF_FOREIGN]) },
      { name: "file", filename: "upload.md", contentType: "text/markdown", value: "# Uploaded\n" },
    ]);
    const uploaded = await sendHttp(loopbackTarget(), "/api/v1/handoffs/upload", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "idempotency-key": uploadKey,
        "aquarium-context": REF_HEADER_ONLY,
      },
      body: validForm,
    });
    expect(uploaded.status).toBe(201);
    const handoffId = (uploaded.body.data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]
      ?.handoffId as string;
    const got = await sendHttp(loopbackTarget(), `/api/v1/handoffs/${handoffId}?asUser=true`, {
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect((got.body.data as HandoffView).context_refs).toEqual([REF_FOREIGN, REF_GIT]);

    // 2. Keyed replay with altered valid context_refs preserves first-recorded refs.
    const replayForm = buildMultipart(boundary, [
      { name: "to", value: "beta" },
      { name: "title", value: "Upload explicit refs" },
      { name: "context_refs", value: JSON.stringify([REF_ALT]) },
      { name: "file", filename: "upload.md", contentType: "text/markdown", value: "# Uploaded\n" },
    ]);
    const replayed = await sendHttp(loopbackTarget(), "/api/v1/handoffs/upload", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": `multipart/form-data; boundary=${boundary}`,
        "idempotency-key": uploadKey,
      },
      body: replayForm,
    });
    expect(replayed.status).toBe(201);
    expect((replayed.body.data as { replayed: boolean }).replayed).toBe(true);
    const afterReplay = await sendHttp(loopbackTarget(), `/api/v1/handoffs/${handoffId}?asUser=true`, {
      headers: { authorization: `Bearer ${apiToken}` },
    });
    expect((afterReplay.body.data as HandoffView).context_refs).toEqual([REF_FOREIGN, REF_GIT]);

    // 3. Duplicate context_refs parts fail closed 422 HANDOFF_INVALID_INPUT.
    const dupPartsForm = buildMultipart(boundary, [
      { name: "to", value: "beta" },
      { name: "title", value: "Duplicate parts" },
      { name: "context_refs", value: JSON.stringify([REF_FOREIGN]) },
      { name: "context_refs", value: JSON.stringify([REF_GIT]) },
      { name: "body", value: "inline body" },
    ]);
    const dupRes = await sendHttp(loopbackTarget(), "/api/v1/handoffs/upload", {
      method: "POST",
      headers: {
        authorization: `Bearer ${apiToken}`,
        "content-type": `multipart/form-data; boundary=${boundary}`,
      },
      body: dupPartsForm,
    });
    expect(dupRes.status).toBe(422);
    expect((dupRes.body.error as { code?: string }).code).toBe("HANDOFF_INVALID_INPUT");

    // 4. Malformed JSON, non-array, non-string, invalid ref, >256B, >16 pre-dedup all fail closed 422 HANDOFF_INVALID_INPUT.
    for (const rawValue of [
      "{not-json",
      "",
      "{}",
      JSON.stringify(REF_FOREIGN),
      JSON.stringify([123]),
      JSON.stringify(["bad-ref"]),
      JSON.stringify([OVERSIZED_REF]),
      JSON.stringify(SEVENTEEN_DUP),
    ]) {
      const badForm = buildMultipart(boundary, [
        { name: "to", value: "beta" },
        { name: "title", value: "Bad upload" },
        { name: "context_refs", value: rawValue },
        { name: "body", value: "inline body" },
      ]);
      const badRes = await sendHttp(loopbackTarget(), "/api/v1/handoffs/upload", {
        method: "POST",
        headers: {
          authorization: `Bearer ${apiToken}`,
          "content-type": `multipart/form-data; boundary=${boundary}`,
        },
        body: badForm,
      });
      expect(badRes.status, `rawValue=${rawValue}`).toBe(422);
      expect((badRes.body.error as { code?: string }).code).toBe("HANDOFF_INVALID_INPUT");
    }
  });
});

describe("TASK-192 describe.capabilities, OpenAPI digest, and unchanged K6 operations manifest", () => {
  it("exposes context_refs capability, matches tracked openapi-v1.json digest, and keeps /aquarium/v1/operations SHA-256 unchanged", async () => {
    const descRes = await sendHttp(udsTarget(), "/aquarium/v1/describe");
    expect(descRes.status).toBe(200);
    const describeDoc = descRes.body as unknown as DescribeDocument;
    expect(describeDoc.capabilities).toEqual(["handoffs", "memos", "channels.read", "context_refs"]);

    const expectedOpenApiDigest = `sha256:${createHash("sha256").update(readFileSync(trackedOpenApiPath)).digest("hex")}`;
    expect(describeDoc.api[0]?.digest).toBe(expectedOpenApiDigest);

    const opsRes = await sendHttp(udsTarget(), "/aquarium/v1/operations");
    expect(opsRes.status).toBe(200);
    const opsSha = createHash("sha256").update(Buffer.from(opsRes.rawBody, "utf8")).digest("hex");
    expect(opsSha).toBe(K6_OPERATIONS_SHA256);
    expect((opsRes.body.operations as unknown[]).length).toBe(74);
    expect((opsRes.body.errors as unknown[]).length).toBe(76);
  });
});
