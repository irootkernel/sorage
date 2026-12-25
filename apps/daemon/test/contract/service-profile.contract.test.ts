import { createHash } from "node:crypto";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import { ERROR_CODES, type ErrorCode, errorSpec, initializeInstallation } from "@sorage/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDomainRoutes } from "../../src/domain-routes";
import { buildOpenApiV1Json, OPENAPI_V1_DIGEST } from "../../src/openapi-v1";
import {
  API_V1_BASE,
  buildOperationManifest,
  CATALOG_HTTP_ROUTES,
  type DescribeDocument,
  type ErrorActionClass,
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
 * for TASK-182 (complete 39 approved D16 remote operations: TASK-181 38 + `runtime.changes`).
 * Any extra OR missing `remote: true` entry in the manifest MUST fail this test (D16 ceiling).
 */
const APPROVED_REMOTE_OPERATIONS_T182 = [
  "backup.status",
  "channel.get",
  "channel.list",
  "channel.messages",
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
  "runtime.changes",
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
const CLOSED_MANIFEST_ERROR_KEYS = new Set(["code", "http_status", "action_class", "retryable"]);
const CLOSED_ACTION_CLASSES = new Set<ErrorActionClass>([
  "retry",
  "refresh",
  "reconcile",
  "fix_request",
  "denied",
  "target_missing",
  "unavailable",
  "incompatible",
  "operator_repair",
]);

/**
 * Independent normative oracle copied verbatim from interfaces-and-operations.md §43.6
 * covering all 76 published symbolic error codes (`SVC-008`, `API-011`).
 */
const EXPECTED_ERROR_ORACLE_S43_6: ReadonlyArray<readonly [ErrorCode, number, ErrorActionClass, boolean]> = [
  // retry (4)
  ["ARTIFACT_MATERIALIZING", 409, "retry", true],
  ["SERVICE_PAUSED", 423, "retry", true],
  ["BACKUP_IN_PROGRESS", 409, "retry", true],
  ["STORAGE_INSPECTION_UNAVAILABLE", 503, "retry", true],
  // refresh (20)
  ["CONFIG_CONFLICT", 409, "refresh", false],
  ["PROJECT_ARCHIVED", 409, "refresh", false],
  ["PROJECT_UNBOUND", 409, "refresh", false],
  ["PROJECT_SLUG_CONFLICT", 409, "refresh", false],
  ["BINDING_DUPLICATE", 409, "refresh", false],
  ["PROCESSING_STATE_CONFLICT", 409, "refresh", false],
  ["ROW_VERSION_CONFLICT", 409, "refresh", false],
  ["REVISION_CONFLICT", 409, "refresh", false],
  ["REVIEW_NOTE_PRESENT", 409, "refresh", false],
  ["NO_REVIEW_NOTE", 409, "refresh", false],
  ["HANDOFF_TERMINAL", 409, "refresh", false],
  ["HANDOFF_NOT_TERMINAL", 409, "refresh", false],
  ["HANDOFF_ALREADY_FETCHED", 409, "refresh", false],
  ["HANDOFF_ARCHIVE_INVALID", 409, "refresh", false],
  ["HANDOFF_NOT_ARCHIVED", 409, "refresh", false],
  ["DELETION_ALREADY_REQUESTED", 409, "refresh", false],
  ["CURSOR_INVALID", 422, "refresh", false],
  ["MEMO_NOT_OPEN", 409, "refresh", false],
  ["CHN_CLOSED", 409, "refresh", false],
  ["EXCHANGE_CLAIM_CONFLICT", 409, "refresh", false],
  // reconcile (4)
  ["CONTENT_MATERIALIZING", 409, "reconcile", false],
  ["MEMO_REPLAY_UNAVAILABLE", 409, "reconcile", false],
  ["HANDOFF_REPLAY_UNAVAILABLE", 409, "reconcile", false],
  ["EXCHANGE_REPLAY_UNAVAILABLE", 409, "reconcile", false],
  // fix_request (18)
  ["CONFIG_INVALID", 422, "fix_request", false],
  ["UNREGISTERED_RECIPIENT", 422, "fix_request", false],
  ["AMBIGUOUS_PROJECT", 409, "fix_request", false],
  ["SENDER_IDENTITY_DOWNGRADE", 409, "fix_request", false],
  ["VAULT_CONTAINMENT", 422, "fix_request", false],
  ["HANDOFF_INVALID_INPUT", 422, "fix_request", false],
  ["CONFIRMATION_REQUIRED", 422, "fix_request", false],
  ["METHOD_NOT_ALLOWED", 405, "fix_request", false],
  ["NO_CONTENT_CHANGE", 422, "fix_request", false],
  ["NO_CHANGE_LIMIT", 409, "fix_request", false],
  ["PINNED_DELETE_CONFIRMATION", 422, "fix_request", false],
  ["IDEMPOTENCY_CONFLICT", 409, "fix_request", false],
  ["ARTIFACT_TOO_LARGE", 413, "fix_request", false],
  ["MEMO_INVALID_INPUT", 422, "fix_request", false],
  ["MEMO_TOO_LARGE", 413, "fix_request", false],
  ["CHN_INVALID_INPUT", 422, "fix_request", false],
  ["CHN_TOO_LARGE", 413, "fix_request", false],
  ["EXCHANGE_INVALID_INPUT", 422, "fix_request", false],
  // denied (6)
  ["FORBIDDEN_ACTOR", 403, "denied", false],
  ["USER_CONTEXT_REQUIRED", 403, "denied", false],
  ["HOST_NOT_ALLOWED", 421, "denied", false],
  ["UNAUTHENTICATED", 401, "denied", false],
  ["TOKEN_INVALID", 401, "denied", false],
  ["SOURCE_OUTSIDE_WORKSPACE", 403, "denied", false],
  // target_missing (8)
  ["PROJECT_NOT_FOUND", 404, "target_missing", false],
  ["HANDOFF_NOT_FOUND", 404, "target_missing", false],
  ["NOT_FOUND", 404, "target_missing", false],
  ["HANDOFF_DELETED", 409, "target_missing", false],
  ["MEMO_NOT_FOUND", 404, "target_missing", false],
  ["CHN_NOT_FOUND", 404, "target_missing", false],
  ["CHN_MESSAGE_NOT_FOUND", 404, "target_missing", false],
  ["CHN_PARTICIPANT_NOT_FOUND", 404, "target_missing", false],
  // unavailable (3)
  ["NOT_INITIALIZED", 503, "unavailable", false],
  ["DAEMON_UNAVAILABLE", 503, "unavailable", false],
  ["EXCHANGE_MATERIAL_UNAVAILABLE", 409, "unavailable", false],
  // incompatible (2)
  ["VAULT_SCHEMA_UNSUPPORTED", 409, "incompatible", false],
  ["STORAGE_SCHEMA_UNSUPPORTED", 422, "incompatible", false],
  // operator_repair (11)
  ["ARTIFACT_CORRUPTED", 409, "operator_repair", false],
  ["CONTENT_CORRUPTED", 409, "operator_repair", false],
  ["VAULT_INTEGRITY_ERROR", 409, "operator_repair", false],
  ["PORT_IN_USE", 409, "operator_repair", false],
  ["GIT_BACKUP_CONFLICT", 409, "operator_repair", false],
  ["GIT_AUTH_REQUIRED", 409, "operator_repair", false],
  ["RESTORE_TARGET_NOT_EMPTY", 409, "operator_repair", false],
  ["MEMO_FILE_READ_FAILED", 500, "operator_repair", false],
  ["STORAGE_INTEGRITY_ERROR", 409, "operator_repair", false],
  ["STORAGE_MIGRATION_REQUIRED", 422, "operator_repair", false],
  ["INTERNAL_ERROR", 500, "operator_repair", false],
];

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
    expect(parsed.capabilities).toEqual(["handoffs", "memos", "channels.read", "context_refs"]);
    expect(parsed.events).toEqual([
      {
        mode: "poll",
        scope: "tool",
        operation: "runtime.changes",
        marker: "data.marker",
      },
    ]);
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
    expect(parsed.errors).toHaveLength(76);

    // R1-34 closed-key check at root, per-operation, shape, precondition, and error objects.
    for (const key of Object.keys(parsed)) {
      expect(CLOSED_MANIFEST_ROOT_KEYS.has(key), `unexpected root key ${key}`).toBe(true);
    }
    expect("digest" in parsed).toBe(false);
    expect("sensitivity" in parsed).toBe(false);

    for (const entry of parsed.errors) {
      for (const key of Object.keys(entry)) {
        expect(CLOSED_MANIFEST_ERROR_KEYS.has(key), `unexpected error key ${key} on ${entry.code}`).toBe(true);
      }
      expect(Object.keys(entry).sort()).toEqual(["action_class", "code", "http_status", "retryable"]);
      expect(CLOSED_ACTION_CLASSES.has(entry.action_class), `invalid action_class on ${entry.code}`).toBe(true);
    }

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
    expect(createHash("sha256").update(Buffer.from(uds.rawBody, "utf8")).digest("hex")).toBe(
      "5644910baa010837319ebb32a2a210182fa54da79a061eba766bc9e99dbe7d27",
    );
  });

  it("publishes exact 76/76 ERROR_CODES with API-011 HTTP statuses, §43.6 action_class, and 4-code retryable set (SVC-008)", () => {
    const manifest = buildOperationManifest();
    expect(ERROR_CODES).toHaveLength(76);
    expect(EXPECTED_ERROR_ORACLE_S43_6).toHaveLength(76);
    expect(manifest.errors).toHaveLength(ERROR_CODES.length);

    // 1:1 coverage with ERROR_CODES (no duplicates, no missing, no extra).
    const manifestCodes = manifest.errors.map((entry) => entry.code);
    expect(new Set(manifestCodes).size).toBe(ERROR_CODES.length);
    expect([...manifestCodes].sort()).toEqual([...ERROR_CODES].sort());

    const byCode = new Map(manifest.errors.map((entry) => [entry.code, entry]));
    for (const [code, expectedStatus, expectedActionClass, expectedRetryable] of EXPECTED_ERROR_ORACLE_S43_6) {
      const actual = byCode.get(code);
      expect(actual, `missing manifest error entry for ${code}`).toBeDefined();
      expect(actual?.http_status, `${code} http_status vs §43.6`).toBe(expectedStatus);
      expect(actual?.http_status, `${code} http_status vs API-011 errorSpec`).toBe(errorSpec(code).httpStatus);
      expect(actual?.action_class, `${code} action_class`).toBe(expectedActionClass);
      expect(actual?.retryable, `${code} retryable`).toBe(expectedRetryable);
      expect(Object.keys(actual ?? {}).sort()).toEqual(["action_class", "code", "http_status", "retryable"]);
    }

    // Strict 4-code retryable: true invariant.
    const retryableCodes = manifest.errors
      .filter((entry) => entry.retryable)
      .map((entry) => entry.code)
      .sort();
    expect(retryableCodes).toEqual([
      "ARTIFACT_MATERIALIZING",
      "BACKUP_IN_PROGRESS",
      "SERVICE_PAUSED",
      "STORAGE_INSPECTION_UNAVAILABLE",
    ]);

    // Explicit regression: CONTENT_MATERIALIZING is reconcile + retryable: false (MEM-014).
    expect(byCode.get("CONTENT_MATERIALIZING")).toEqual({
      code: "CONTENT_MATERIALIZING",
      http_status: 409,
      action_class: "reconcile",
      retryable: false,
    });
  });
});

describe("D16 remote-scope ceiling and multi-shape parity (SVC-005, SVC-006, SVC-011, SVC-013)", () => {
  it("marks remote: true for the EXACT approved TASK-182 D16 set (39 operations) and nothing extra or missing", () => {
    const manifest = buildOperationManifest();
    const actualRemote = manifest.operations
      .filter((op) => op.remote)
      .map((op) => op.id)
      .sort();
    expect(actualRemote).toHaveLength(39);
    expect(actualRemote).toEqual([...APPROVED_REMOTE_OPERATIONS_T182].sort());

    expect(manifest.operations).toHaveLength(71);

    // Explicit regressions for R3-11 and M13 retired Web-only ops.
    for (const retiredId of ["session.exchange", "handoff.upload", "handoff.revise.upload"]) {
      expect(
        manifest.operations.find((op) => op.id === retiredId),
        retiredId,
      ).toBeUndefined();
    }
    for (const localOnlyId of ["diagnostics.get", "handoff.revise.path", "handoff.import_path", "backup.restore"]) {
      const entry = manifest.operations.find((op) => op.id === localOnlyId);
      expect(entry, localOnlyId).toBeDefined();
      expect(entry?.class, localOnlyId).toBe("local_only");
      expect(entry?.remote, localOnlyId).toBe(false);
    }
  });

  it("declares 2 distinct JSON revise shapes and 2 shapes each for memo add/update sharing one operationId", () => {
    const manifest = buildOperationManifest();
    const reviseEntries = manifest.operations.filter(
      (op) => op.method === "POST" && op.path === "/handoffs/{id}/revise",
    );
    expect(reviseEntries.map((op) => ({ id: op.id, operation: op.operation, shape: op.shape }))).toEqual([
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
      ...configRoutes({}).map((route) => `${route.method} ${route.path}`),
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
    expect(schemas.ReviseUpload).toBeUndefined();
    expect(schemas.HandoffUploadRequest).toBeUndefined();
    expect(schemas.SessionExchangeRequest).toBeUndefined();
    expect(schemas.SessionExchangeData).toBeUndefined();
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
    expect(openapi["x-aquarium-contract"].listContinuation["channel.list"]).toEqual({
      itemPath: "data.items",
      cursorParam: "cursor",
      limitParam: "limit",
      nextCursorPath: "data.nextCursor",
    });
    expect(openapi["x-aquarium-contract"].listContinuation["channel.messages"]).toEqual({
      itemPath: "data.items",
      afterParam: "after",
      limitParam: "limit",
      sequenceField: "seq",
    });

    // B4: Channel messages OpenAPI parameter bounds (`after` safe integer max & `from` 64-scalar handle bound).
    const chMsgParams = openapi.paths["/channels/{channel}/messages"]?.get?.parameters ?? [];
    expect(chMsgParams.find((param) => param.in === "query" && param.name === "after")?.schema).toEqual({
      type: "integer",
      minimum: 0,
      maximum: 9007199254740991,
    });
    expect(chMsgParams.find((param) => param.in === "query" && param.name === "from")?.schema).toEqual({
      type: "string",
      minLength: 1,
      maxLength: 64,
    });

    // TASK-182: ?disposition=attachment query parameter on handoff.content & RuntimeChangesData sensitivity pins (§43.5, §43.9).
    const contentParams = openapi.paths["/handoffs/{id}/artifact/content"]?.get?.parameters ?? [];
    expect(contentParams.find((param) => param.in === "query" && param.name === "disposition")?.schema).toEqual({
      type: "string",
      enum: ["attachment"],
    });
    expect(schemas.RuntimeChangesData?.properties?.epoch?.["x-aquarium-sensitivity"]).toBe("remote_safe");
    expect(schemas.RuntimeChangesData?.properties?.marker?.["x-aquarium-sensitivity"]).toBe("remote_safe");
    expect(schemas.RuntimeChangesData?.properties?.domains?.["x-aquarium-sensitivity"]).toBe("remote_safe");
    const changeDomains = schemas.RuntimeChangesData?.properties?.domains as {
      properties?: Record<string, Record<string, unknown>>;
    };
    for (const domain of ["handoffs", "memos", "channels"] as const) {
      expect(changeDomains?.properties?.[domain]?.["x-aquarium-sensitivity"], `domains.${domain}`).toBe("remote_safe");
    }

    // R3-09 / R1-32 mac_only sensitivity pin on critical host-path/internal/error fields (§43.5).
    expect(schemas.RuntimeStatusData?.properties?.host?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.RuntimeStatusData?.properties?.port?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.ProjectBinding?.properties?.directory?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.ProjectBinding?.properties?.installationId?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.HandoffView?.properties?.senderPathSnapshot?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.HandoffView?.properties?.senderWorkspaceKey?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.HandoffView?.required).toContain("context_refs");
    expect(schemas.HandoffView?.properties?.context_refs?.["x-aquarium-sensitivity"]).toBe("remote_safe");
    expect(String(schemas.HandoffView?.properties?.context_refs?.description ?? "")).toContain("R3-09");
    expect(String(schemas.HandoffView?.properties?.context_refs?.description ?? "")).toContain("publicContextRefs");
    expect(schemas.MemoDetail?.required).toContain("context_refs");
    expect(schemas.MemoDetail?.properties?.context_refs?.["x-aquarium-sensitivity"]).toBe("remote_safe");
    expect(schemas.MemoSummary?.required).toContain("context_refs");
    expect(schemas.MemoSummary?.properties?.context_refs?.["x-aquarium-sensitivity"]).toBe("remote_safe");
    expect(schemas.MemoAddJson?.required).not.toContain("context_refs");
    expect(schemas.MemoAddJson?.properties?.context_refs).toMatchObject({ type: "array", maxItems: 16 });
    const memoAddMultipartMeta = schemas.MemoAddMultipart?.properties?.meta as {
      required?: string[];
      properties?: Record<string, Record<string, unknown>>;
    };
    expect(memoAddMultipartMeta?.required).not.toContain("context_refs");
    expect(memoAddMultipartMeta?.properties?.context_refs).toMatchObject({ type: "array", maxItems: 16 });
    expect(schemas.HandoffImportPathRequest?.required).not.toContain("context_refs");
    expect(schemas.HandoffImportPathRequest?.properties?.context_refs).toMatchObject({ type: "array", maxItems: 16 });
    expect(schemas.HandoffArtifactSummary?.properties?.storageKey?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.ConfigSnapshotData?.properties?.configFile?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.ConfigSnapshotData?.properties?.yaml?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.VaultStatusData?.properties?.path?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.VaultStatusData?.properties?.layoutProblems?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.BackupRunRow?.properties?.failureMessage?.["x-aquarium-sensitivity"]).toBe("mac_only");
    expect(schemas.ChannelMessageView?.properties?.bodyPath?.["x-aquarium-sensitivity"]).toBe("mac_only");
    for (const field of ["from", "to", "ref", "body", "handleNote"] as const) {
      expect(schemas.ChannelMessageView?.properties?.[field]?.["x-aquarium-sensitivity"], `msg.${field}`).toBe(
        "remote_untrusted_text",
      );
    }
    for (const field of ["seq", "kind", "bodyPending", "handled", "handledAt", "createdAt"] as const) {
      expect(schemas.ChannelMessageView?.properties?.[field]?.["x-aquarium-sensitivity"], `msg.${field}`).toBe(
        "remote_safe",
      );
    }
    for (const field of ["name", "title", "main"] as const) {
      expect(schemas.ChannelSummary?.properties?.[field]?.["x-aquarium-sensitivity"], `summary.${field}`).toBe(
        "remote_untrusted_text",
      );
      expect(schemas.ChannelView?.properties?.[field]?.["x-aquarium-sensitivity"], `view.${field}`).toBe(
        "remote_untrusted_text",
      );
    }
    for (const field of ["id", "state", "createdAt", "closedAt"] as const) {
      expect(schemas.ChannelSummary?.properties?.[field]?.["x-aquarium-sensitivity"], `summary.${field}`).toBe(
        "remote_safe",
      );
    }
    expect(schemas.ChannelListData?.properties?.nextCursor?.["x-aquarium-sensitivity"]).toBe("remote_safe");
    expect(schemas.ChannelParticipantView?.properties?.handle?.["x-aquarium-sensitivity"]).toBe(
      "remote_untrusted_text",
    );
    for (const field of ["role", "addedAt", "removedAt"] as const) {
      expect(schemas.ChannelParticipantView?.properties?.[field]?.["x-aquarium-sensitivity"], `part.${field}`).toBe(
        "remote_safe",
      );
    }
    for (const field of [
      "id",
      "state",
      "participantCount",
      "messageCount",
      "unhandledCount",
      "createdAt",
      "closedAt",
    ] as const) {
      expect(schemas.ChannelView?.properties?.[field]?.["x-aquarium-sensitivity"], `view.${field}`).toBe("remote_safe");
    }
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
