import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import { initializeInstallation } from "@sorage/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDomainRoutes } from "../../src/domain-routes";
import { buildOpenApiV1Json, OPENAPI_V1_DIGEST } from "../../src/openapi-v1";
import {
  API_V1_BASE,
  buildOperationManifest,
  CATALOG_HTTP_ROUTES,
  type DescribeDocument,
  type OperationManifestDocument,
} from "../../src/operation-catalog";
import { type RunningDaemon, serveDaemon } from "../../src/runtime";
import { configRoutes, createDaemonServer, daemonRoutes, SERVER_AUTH_ROUTE_METADATA } from "../../src/server";

/**
 * TASK-179 contracts (SVC-001, SVC-004 through SVC-007, NFR-003, ADR-0042):
 * - Pins `GET /aquarium/v1/describe` and `GET /aquarium/v1/operations` byte-for-byte goldens.
 * - Enforces closed R1-34 manifest keys (no `digest`, no `sensitivity`, no unknown policy keys).
 * - Enforces exact D16 `remote: true` ceiling (fails on ANY extra OR missing remote operation).
 * - Enforces zero drift between daemon routes, manifest, and tracked `docs/specs/schemas/openapi-v1.json`.
 * - Verifies `x-aquarium-sensitivity` on remote reads, `R1-14` `key-replay-only`, and `R1-41` continuation metadata.
 * Refresh goldens with `SORAGE_UPDATE_GOLDENS=1`.
 */

const REQUEST_ID = "2f0ac9a0-0000-4000-8000-000000000179";
const INSTALLATION_ID = "1a2b3c4d-0000-4000-8000-000000000179";
const VERSION = "0.1.7-contract";

const trackedOpenApiPath = fileURLToPath(new URL("../../../../docs/specs/schemas/openapi-v1.json", import.meta.url));
const describeGoldenPath = fileURLToPath(new URL("./golden/aquarium-describe.json", import.meta.url));
const operationsGoldenPath = fileURLToPath(new URL("./golden/aquarium-operations.json", import.meta.url));

/**
 * Independent normative oracle copied verbatim from interfaces-and-operations.md §43.3
 * for TASK-179 (pre-TASK-181 Channel reads and pre-TASK-182 `/api/v1/changes`).
 * Any extra OR missing `remote: true` entry in the manifest MUST fail this test (D16 ceiling).
 */
const APPROVED_REMOTE_OPERATIONS_T179 = [
  "backup.status",
  "config.get",
  "handoff.accept",
  "handoff.archive",
  "handoff.artifact",
  "handoff.comment.get",
  "handoff.content",
  "handoff.decline",
  "handoff.deletion_approve",
  "handoff.deletion_reject",
  "handoff.deletion_request",
  "handoff.events",
  "handoff.get",
  "handoff.list",
  "handoff.pin",
  "handoff.review_note.get",
  "handoff.review_note.remove",
  "handoff.unarchive",
  "handoff.unpin",
  "memo.add",
  "memo.add.multipart",
  "memo.dismiss",
  "memo.done",
  "memo.get",
  "memo.list",
  "memo.reopen",
  "memo.update",
  "memo.update.multipart",
  "project.get",
  "project.list",
  "runtime.identity",
  "runtime.readiness",
  "runtime.status",
  "runtime.version",
  "vault.status",
] as const;

const CLOSED_MANIFEST_ROOT_KEYS = new Set(["schema", "tool", "api", "operations", "errors"]);
const CLOSED_MANIFEST_OPERATION_KEYS = new Set([
  "id",
  "operation",
  "method",
  "path",
  "shape",
  "class",
  "remote",
  "actor",
  "idempotency",
  "preconditions",
  "effects",
  "body",
  "response",
  "request_headers",
  "response_headers",
]);
const CLOSED_SHAPE_KEYS = new Set(["content_type", "variant"]);
const CLOSED_PRECONDITION_KEYS = new Set(["in", "name"]);

const tmpRoot = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
const home = mkdtempSync(join(tmpRoot, "sr179c-"));
const savedHome = process.env.SORAGE_HOME;
let running: RunningDaemon | null = null;
let port = 0;
let apiToken = "";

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
  rawBody: string;
}

function captureHttp(
  target: { socketPath: string } | { host: string; port: number },
  path: string,
  init: { method?: string; host?: string; bearer?: string } = {},
): Promise<Captured> {
  const headers: Record<string, string> = {
    host: init.host ?? ("socketPath" in target ? "localhost" : `127.0.0.1:${target.port}`),
    ...(init.bearer !== undefined ? { authorization: `Bearer ${init.bearer}` } : {}),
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
            rawBody: Buffer.concat(chunks).toString("utf8"),
          });
        });
      },
    );
    outgoing.on("error", reject);
    outgoing.end();
  });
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
        endpoints: { installationId: INSTALLATION_ID, version: VERSION },
        idGenerator: { next: () => REQUEST_ID },
      }),
    scheduleSweep: () => () => {},
    scheduleBackup: () => () => {},
    armSignals: () => {},
  });
});

afterAll(async () => {
  if (running !== null) await running.drain();
  if (savedHome === undefined) delete process.env.SORAGE_HOME;
  else process.env.SORAGE_HOME = savedHome;
  rmSync(home, { recursive: true, force: true });
});

describe("Aquarium service profile contract goldens (SVC-004, SVC-005)", () => {
  it("pins GET /aquarium/v1/describe across UDS and loopback and matches tracked OpenAPI SHA-256", async () => {
    if (running === null) throw new Error("daemon did not start");
    const uds = await captureHttp({ socketPath: running.socketPath }, "/aquarium/v1/describe");
    const loopback = await captureHttp({ host: "127.0.0.1", port }, "/aquarium/v1/describe", { bearer: apiToken });
    expect(uds.status).toBe(200);
    expect(loopback.status).toBe(200);
    expect(uds.rawBody).toBe(loopback.rawBody);

    for (const res of [uds, loopback]) {
      expect(res.headers["set-cookie"]).toBeUndefined();
      expect(res.headers["x-content-type-options"]).toBe("nosniff");
      expect(res.headers["referrer-policy"]).toBe("no-referrer");
      expect(res.headers["content-security-policy"]).toContain("default-src 'self'");
      expect(res.headers["content-type"]).toBe("application/json; charset=utf-8");
    }

    const parsed = JSON.parse(uds.rawBody) as DescribeDocument;
    expect(parsed.schema).toBe("aquarium.describe/v1");
    expect("ok" in parsed).toBe(false);
    const trackedDigest = `sha256:${createHash("sha256").update(readFileSync(trackedOpenApiPath)).digest("hex")}`;
    expect(parsed.api[0]?.digest).toBe(trackedDigest);
    expect(parsed.api[0]?.digest).toBe(OPENAPI_V1_DIGEST);

    if (process.env.SORAGE_UPDATE_GOLDENS === "1") {
      mkdirSync(fileURLToPath(new URL("./golden/", import.meta.url)), { recursive: true });
      writeFileSync(describeGoldenPath, uds.rawBody);
      return;
    }
    expect(uds.rawBody).toBe(readFileSync(describeGoldenPath, "utf8"));
  });

  it("pins GET /aquarium/v1/operations and enforces closed R1-34 keys", async () => {
    if (running === null) throw new Error("daemon did not start");
    const uds = await captureHttp({ socketPath: running.socketPath }, "/aquarium/v1/operations");
    const loopback = await captureHttp({ host: "127.0.0.1", port }, "/aquarium/v1/operations", { bearer: apiToken });
    expect(uds.status).toBe(200);
    expect(loopback.status).toBe(200);
    expect(uds.rawBody).toBe(loopback.rawBody);

    const parsed = JSON.parse(uds.rawBody) as OperationManifestDocument;
    expect(parsed.schema).toBe("aquarium.operation-manifest/v1");
    expect("ok" in parsed).toBe(false);
    expect(parsed.errors).toEqual([]);

    // R1-34 closed-key check at root, per-operation, shape, and precondition objects.
    for (const key of Object.keys(parsed)) {
      expect(CLOSED_MANIFEST_ROOT_KEYS.has(key), `unexpected root key ${key}`).toBe(true);
    }
    expect("digest" in parsed).toBe(false);
    expect("sensitivity" in parsed).toBe(false);

    const seenIds = new Set<string>();
    for (const op of parsed.operations) {
      expect(seenIds.has(op.id), `duplicate operation id ${op.id}`).toBe(false);
      seenIds.add(op.id);
      for (const key of Object.keys(op)) {
        expect(CLOSED_MANIFEST_OPERATION_KEYS.has(key), `unexpected key ${key} on ${op.id}`).toBe(true);
      }
      expect("digest" in op).toBe(false);
      expect("sensitivity" in op).toBe(false);
      if (op.id === "backup.restore") {
        expect(op.method).toBeUndefined();
        expect(op.path).toBeUndefined();
      } else {
        expect(op.method).toBeDefined();
        expect(op.path).toBeDefined();
        expect(op.path?.startsWith("/"), `${op.id} path starts with /`).toBe(true);
        expect(op.path?.startsWith(API_V1_BASE), `${op.id} path must be API-relative, not /api/v1-prefixed`).toBe(
          false,
        );
      }
      if (op.shape !== undefined) {
        for (const key of Object.keys(op.shape)) {
          expect(CLOSED_SHAPE_KEYS.has(key), `unexpected shape key ${key} on ${op.id}`).toBe(true);
        }
        expect(op.operation, `${op.id} with shape must declare shared operation`).toBeDefined();
      }
      if (op.preconditions !== undefined) {
        for (const pre of op.preconditions) {
          for (const key of Object.keys(pre)) {
            expect(CLOSED_PRECONDITION_KEYS.has(key), `unexpected precondition key ${key} on ${op.id}`).toBe(true);
          }
        }
      }
    }

    if (process.env.SORAGE_UPDATE_GOLDENS === "1") {
      mkdirSync(fileURLToPath(new URL("./golden/", import.meta.url)), { recursive: true });
      writeFileSync(operationsGoldenPath, uds.rawBody);
      return;
    }
    expect(uds.rawBody).toBe(readFileSync(operationsGoldenPath, "utf8"));
  });
});

describe("D16 remote-scope ceiling and multi-shape parity (SVC-005, SVC-006)", () => {
  it("marks remote: true for the EXACT approved TASK-179 D16 set and nothing extra or missing", () => {
    const manifest = buildOperationManifest();
    const actualRemote = manifest.operations
      .filter((op) => op.remote)
      .map((op) => op.id)
      .sort();
    expect(actualRemote).toEqual([...APPROVED_REMOTE_OPERATIONS_T179].sort());

    // Explicit regressions for R3-11 and Item 14 Option A.
    for (const localOnlyId of [
      "diagnostics.get",
      "handoff.upload",
      "handoff.revise.upload",
      "handoff.revise.path",
      "handoff.import_path",
      "backup.restore",
    ]) {
      const entry = manifest.operations.find((op) => op.id === localOnlyId);
      expect(entry, localOnlyId).toBeDefined();
      expect(entry?.class, localOnlyId).toBe("local_only");
      expect(entry?.remote, localOnlyId).toBe(false);
    }
  });

  it("declares 3 distinct revise shapes and 2 shapes each for memo add/update sharing one operationId", () => {
    const manifest = buildOperationManifest();
    const reviseEntries = manifest.operations.filter(
      (op) => op.method === "POST" && op.path === "/handoffs/{id}/revise",
    );
    expect(reviseEntries.map((op) => ({ id: op.id, operation: op.operation, shape: op.shape }))).toEqual([
      {
        id: "handoff.revise.upload",
        operation: "handoff.revise",
        shape: { content_type: "multipart/form-data", variant: "ReviseUpload" },
      },
      {
        id: "handoff.revise.path",
        operation: "handoff.revise",
        shape: { content_type: "application/json", variant: "ReviseByPath" },
      },
      {
        id: "handoff.revise.no_change",
        operation: "handoff.revise",
        shape: { content_type: "application/json", variant: "ReviseNoChange" },
      },
    ]);

    const memoAddEntries = manifest.operations.filter((op) => op.method === "POST" && op.path === "/memos");
    expect(memoAddEntries.map((op) => ({ id: op.id, operation: op.operation, shape: op.shape }))).toEqual([
      {
        id: "memo.add",
        operation: "memo.add",
        shape: { content_type: "application/json", variant: "MemoAddJson" },
      },
      {
        id: "memo.add.multipart",
        operation: "memo.add",
        shape: { content_type: "multipart/form-data", variant: "MemoAddMultipart" },
      },
    ]);

    const memoUpdateEntries = manifest.operations.filter((op) => op.method === "PATCH" && op.path === "/memos/{id}");
    expect(memoUpdateEntries.map((op) => ({ id: op.id, operation: op.operation, shape: op.shape }))).toEqual([
      {
        id: "memo.update",
        operation: "memo.update",
        shape: { content_type: "application/json", variant: "MemoUpdateJson" },
      },
      {
        id: "memo.update.multipart",
        operation: "memo.update",
        shape: { content_type: "multipart/form-data", variant: "MemoUpdateMultipart" },
      },
    ]);
  });
});

describe("Zero-drift parity across daemon routes, manifest, and tracked OpenAPI 3.1 (SVC-005, SVC-007)", () => {
  it("matches every implemented /api/v1 daemon route 1-to-1 with catalog, manifest, and OpenAPI", () => {
    const authRoutes = Object.values(SERVER_AUTH_ROUTE_METADATA);
    const implementedRoutes = [
      ...daemonRoutes({ endpoints: { installationId: "i", version: "v" }, readiness: () => ({ ready: true }) }).map(
        (route) => `${route.method} ${route.path}`,
      ),
      ...configRoutes({ includeWebShell: false }).map((route) => `${route.method} ${route.path}`),
      ...createDomainRoutes({}).map((route) => `${route.method} ${route.pattern}`),
      ...authRoutes.map((route) => `${route.method} ${route.pattern}`),
    ].sort();

    const catalogRoutes = CATALOG_HTTP_ROUTES.map((route) => `${route.method} ${route.fullPath}`).sort();
    expect(implementedRoutes).toEqual(catalogRoutes);

    // Every live domain route AND live auth control route's localOnly / cliTokenOnly /
    // idempotencyScope flags agree with CATALOG_HTTP_ROUTES (B5).
    const domainRoutes = createDomainRoutes({});
    for (const route of domainRoutes) {
      const cat = CATALOG_HTTP_ROUTES.find((item) => item.method === route.method && item.fullPath === route.pattern);
      expect(cat, `${route.method} ${route.pattern}`).toBeDefined();
      expect(Boolean(route.localOnly), `${route.method} ${route.pattern} localOnly`).toBe(cat?.localOnly);
      expect(Boolean(route.cliTokenOnly), `${route.method} ${route.pattern} cliTokenOnly`).toBe(cat?.cliTokenOnly);
      expect(route.idempotencyScope, `${route.method} ${route.pattern} idempotencyScope`).toBe(cat?.idempotencyScope);
    }
    for (const route of authRoutes) {
      const cat = CATALOG_HTTP_ROUTES.find((item) => item.method === route.method && item.fullPath === route.pattern);
      expect(cat, `${route.method} ${route.pattern}`).toBeDefined();
      expect(Boolean(route.localOnly), `${route.method} ${route.pattern} localOnly`).toBe(cat?.localOnly);
      expect(Boolean(route.cliTokenOnly), `${route.method} ${route.pattern} cliTokenOnly`).toBe(cat?.cliTokenOnly);
    }

    // Tracked OpenAPI bytes match generator byte-for-byte.
    const trackedRaw = readFileSync(trackedOpenApiPath, "utf8");
    expect(trackedRaw).toBe(buildOpenApiV1Json());

    const openapi = JSON.parse(trackedRaw) as {
      openapi: string;
      servers: Array<{ url: string }>;
      paths: Record<
        string,
        Record<
          string,
          {
            operationId: string;
            parameters?: Array<{ name: string; in: string; schema?: Record<string, unknown> }>;
            requestBody?: {
              content?: Record<
                string,
                {
                  schema?: {
                    $ref?: string;
                    oneOf?: Array<{ $ref?: string }>;
                  };
                }
              >;
            };
          }
        >
      >;
      components: { schemas: Record<string, unknown> };
      "x-aquarium-contract": {
        envelope: string;
        idempotency: { "key-replay-only": { modeHeader: string; recoveryMode: string; missErrorCode: string } };
        listContinuation: Record<string, { itemPath: string }>;
      };
    };
    expect(openapi.openapi).toBe("3.1.0");
    expect(openapi.servers[0]?.url).toBe(API_V1_BASE);

    const openApiRouteOps: string[] = [];
    for (const [pathKey, methods] of Object.entries(openapi.paths)) {
      for (const [method, op] of Object.entries(methods)) {
        openApiRouteOps.push(`${method.toUpperCase()} ${pathKey} -> ${op.operationId}`);
      }
    }
    const manifest = buildOperationManifest();
    const manifestRouteOps = [
      ...new Set(
        manifest.operations
          .filter((op) => op.method !== undefined && op.path !== undefined)
          .map((op) => `${op.method} ${op.path} -> ${op.operation ?? op.id}`),
      ),
    ];
    expect(openApiRouteOps.sort()).toEqual(manifestRouteOps.sort());

    // Exact per-operation `paths[p][m].requestBody.content[content_type].schema` variant traversal (B5).
    const refNameOf = (ref: string | undefined): string => {
      expect(ref, "schema $ref").toMatch(/^#\/components\/schemas\/[A-Za-z0-9_]+$/);
      return (ref as string).slice("#/components/schemas/".length);
    };
    const manifestShapesByOpAndType = new Map<string, string[]>();
    for (const op of manifest.operations) {
      if (op.shape === undefined) continue;
      expect(op.method).toBeDefined();
      expect(op.path).toBeDefined();
      const key = `${op.method} ${op.path} :: ${op.shape.content_type}`;
      const list = manifestShapesByOpAndType.get(key) ?? [];
      list.push(op.shape.variant);
      manifestShapesByOpAndType.set(key, list);
    }
    for (const [key, expectedVariants] of manifestShapesByOpAndType.entries()) {
      const [methodPath, contentType] = key.split(" :: ") as [string, string];
      const [method, apiPath] = methodPath.split(" ") as [string, string];
      const opObj = openapi.paths[apiPath]?.[method.toLowerCase()];
      expect(opObj, `OpenAPI operation for ${methodPath}`).toBeDefined();
      const contentEntry = opObj?.requestBody?.content?.[contentType];
      expect(contentEntry, `OpenAPI requestBody.content[${contentType}] for ${methodPath}`).toBeDefined();
      const schema = contentEntry?.schema;
      const openApiVariants =
        schema?.oneOf !== undefined ? schema.oneOf.map((branch) => refNameOf(branch.$ref)) : [refNameOf(schema?.$ref)];
      expect(openApiVariants.sort(), `variant set for ${key}`).toEqual([...expectedVariants].sort());
      for (const variant of openApiVariants) {
        expect(
          Object.hasOwn(openapi.components.schemas, variant),
          `OpenAPI missing component schema for variant ${variant}`,
        ).toBe(true);
      }
    }

    // Also verify multi-shape OpenAPI routes declare NO unlisted content types.
    for (const route of CATALOG_HTTP_ROUTES) {
      if (route.entries.length <= 1) continue;
      const expectedTypes = [...new Set(route.entries.map((entry) => entry.shape?.content_type))].sort();
      const actualTypes = Object.keys(
        openapi.paths[route.apiPath]?.[route.method.toLowerCase()]?.requestBody?.content ?? {},
      ).sort();
      expect(actualTypes, `content types for ${route.method} ${route.apiPath}`).toEqual(expectedTypes);
    }

    // B6: Memo Idempotency-Key canonical lowercase UUID regex & MemoUpdate* title-or-body constraints.
    const canonicalUuidPattern = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";
    for (const [apiPath, method] of [
      ["/memos", "post"],
      ["/memos/{id}", "patch"],
      ["/memos/{id}/done", "post"],
      ["/memos/{id}/dismiss", "post"],
      ["/memos/{id}/reopen", "post"],
    ] as const) {
      const params = openapi.paths[apiPath]?.[method]?.parameters ?? [];
      const keyParam = params.find((param) => param.in === "header" && param.name === "Idempotency-Key");
      expect(keyParam?.schema, `${method} ${apiPath} Idempotency-Key`).toMatchObject({
        type: "string",
        format: "uuid",
        pattern: canonicalUuidPattern,
      });
    }

    const schemas = openapi.components.schemas as Record<
      string,
      {
        required?: string[];
        anyOf?: unknown[];
        not?: unknown;
        properties?: Record<string, Record<string, unknown>>;
      }
    >;
    expect(schemas.MemoUpdateJson?.required).toEqual(["expectedRowVersion"]);
    expect(schemas.MemoUpdateJson?.anyOf).toEqual([{ required: ["title"] }, { required: ["body"] }]);
    expect(schemas.MemoUpdateMultipart?.required).toEqual(["meta"]);
    expect(schemas.MemoUpdateMultipart?.anyOf).toEqual([
      { properties: { meta: { required: ["title"] } } },
      { required: ["body"] },
    ]);
    expect(schemas.ReviseUpload?.required).toEqual(["file"]);
    expect(schemas.ReviseByPath?.required).toEqual(["path"]);
    expect(schemas.ReviseNoChange?.required).toEqual(["noChange", "reason"]);

    // R1-14 key-replay-only wire recipe and R1-41 list continuation declarations.
    expect(openapi["x-aquarium-contract"].envelope).toBe("sorage.envelope/v1");
    expect(openapi["x-aquarium-contract"].idempotency["key-replay-only"]).toMatchObject({
      modeHeader: "Idempotency-Mode",
      recoveryMode: "replay-only",
      missErrorCode: "MEMO_REPLAY_UNAVAILABLE",
    });
    expect(openapi["x-aquarium-contract"].listContinuation["handoff.list"]?.itemPath).toBe("data.handoffs");
    expect(openapi["x-aquarium-contract"].listContinuation["memo.list"]?.itemPath).toBe("data.items");

    // R3-09 / R1-32 mac_only sensitivity pin on critical host-path/internal/error fields (§43.5).
    expect(schemas.RuntimeStatusData?.properties?.host?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.RuntimeStatusData?.properties?.port?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.ProjectBinding?.properties?.directory?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.ProjectBinding?.properties?.installationId?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.HandoffView?.properties?.senderPathSnapshot?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.HandoffView?.properties?.senderWorkspaceKey?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.HandoffArtifactSummary?.properties?.storageKey?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.ConfigSnapshotData?.properties?.configFile?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.ConfigSnapshotData?.properties?.yaml?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.VaultStatusData?.properties?.path?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.VaultStatusData?.properties?.layoutProblems?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.BackupRunRow?.properties?.failureMessage?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.EnvelopeMeta?.properties?.requestId?.["x-aquarium-sensitivity"]).toBe("mac_only");
    const errProps = schemas.ErrorEnvelope?.properties?.error as {
      properties?: Record<string, Record<string, unknown>>;
    };
    expect(errProps?.properties?.code?.["x-aquarium-sensitivity"]).toBe("remote_safe");
    expect(errProps?.properties?.message?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(errProps?.properties?.details?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(errProps?.properties?.recovery?.["x-aquarium-sensitivity"]).toBe("mac_only");
  });
});
