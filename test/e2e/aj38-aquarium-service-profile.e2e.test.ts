import { spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createConnection, createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import { envelopeOf, errorEnvelopeOf, registerCleanup, runCleanups, sorage, storageProof } from "./helpers";

/**
 * AJ-38: Aquarium service profile and Gul client contract (EPIC-026, Milestone M12,
 * TASK-183, ADR-0042, SVC-001 to SVC-014, GEN-005, SEC-001, SEC-002, SEC-017,
 * SEC-020, CHN-010, RDR-001, RDR-002).
 *
 * Drives the compiled `dist/sorage` binary with a Gul-shaped HTTP/1.1 client fixture
 * strictly from published `run/daemon.json` (`socketPath`), `GET /aquarium/v1/describe`,
 * `GET /aquarium/v1/operations`, and parsed repository-tracked `docs/specs/schemas/openapi-v1.json`
 * (resolving operation methods/paths via OpenAPI `operationId`, list paging via
 * `x-aquarium-list-continuation`, and Memo replay headers/outcomes via
 * `x-aquarium-contract.idempotency["key-replay-only"]`) over an isolated temporary
 * `SORAGE_HOME` (`<= 103` UTF-8 bytes socket path).
 *
 * Companion M12 contract and integration suites (also executed inside `make test`):
 * - `apps/daemon/test/contract/service-profile.contract.test.ts` (describe/manifest/OpenAPI goldens & drift)
 * - `apps/daemon/test/int/uds-client.int.test.ts` (dual-listener drain, socket guards, UDS client boundary)
 * - `apps/daemon/test/int/service-profile.int.test.ts` (multi-shape routing, side-effect-free backup.status)
 * - `apps/daemon/test/int/aquarium-headers.int.test.ts` (exhaustive 11-header I2 grammar, scrubbing, precedence)
 * - `apps/daemon/test/int/channel-read-routes.int.test.ts` (Channel read CLI/MCP parity, cursor/bounds, zero-write)
 * - `apps/daemon/test/int/disposition-and-changes.int.test.ts` (attachment disposition, tied-ms/materialization markers)
 *
 * Single-user host environment limit: `crossUidConnectTested: false` (same-UID POSIX
 * `0700`/`0600` confinement and startup ownership/mode refusal are verified; direct
 * cross-UID connect denial requires a second OS user account and is not claimed here).
 */

const TRACKED_OPENAPI_PATH = fileURLToPath(new URL("../../docs/specs/schemas/openapi-v1.json", import.meta.url));
const PINNED_OPERATIONS_PATH = fileURLToPath(
  new URL("../../apps/daemon/test/contract/golden/aquarium-operations.json", import.meta.url),
);
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ISO_TIMESTAMP_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const CLIENT_LOCAL_ONLY_MESSAGE = "local-only operations are refused on the client context";

/** Independent normative oracle from docs/specs/interfaces-and-operations.md §43.3 (39 remote ops). */
const APPROVED_REMOTE_OPERATIONS = [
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

const RETRYABLE_ERROR_CODES = [
  "ARTIFACT_MATERIALIZING",
  "BACKUP_IN_PROGRESS",
  "SERVICE_PAUSED",
  "STORAGE_INSPECTION_UNAVAILABLE",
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

interface DaemonRecord {
  pid: number;
  host: string;
  port: number;
  socketPath: string;
  startedAt: string;
  version: string;
  installationId: string;
}

interface DescribeDoc {
  schema: string;
  tool: string;
  tool_version: string;
  instance_id: string;
  peer_check: string;
  api: Array<{ base: string; contract: string; digest: string; envelope: string }>;
  manifest: string;
  events: Array<{ mode: string; scope: string; operation: string; marker: string }>;
  required_headers: string[];
  capabilities: string[];
  content_origins: string[];
}

interface ManifestOp {
  id: string;
  operation?: string;
  method?: string;
  path?: string;
  shape?: { content_type: string; variant: string };
  class: string;
  remote: boolean;
  actor?: string;
  idempotency?: string;
  preconditions?: Array<{ in: string; name: string }>;
  effects?: string[];
  body?: string;
  response?: string;
  request_headers?: string[];
  response_headers?: string[];
}

interface ManifestError {
  code: string;
  http_status: number;
  action_class: string;
  retryable: boolean;
}

interface OperationsDoc {
  schema: string;
  tool: string;
  api: string;
  operations: ManifestOp[];
  errors: ManifestError[];
}

interface OpenApiListContinuation {
  itemPath: string;
  cursorParam?: string;
  limitParam?: string;
  nextCursorPath?: string;
  afterParam?: string;
  sequenceField?: string;
  paging?: string;
}

interface OpenApiReplayOnlyContract {
  idempotencyKeyHeader: string;
  modeHeader: string;
  executeModes: string[];
  recoveryMode: string;
  replayFlagPath: string;
  missErrorCode: string;
  missHttpStatus: number;
}

interface OpenApiOperationObject {
  operationId?: string;
  "x-aquarium-list-continuation"?: OpenApiListContinuation;
}

interface OpenApiDoc {
  openapi: string;
  servers: Array<{ url: string }>;
  "x-aquarium-contract": {
    envelope: string;
    idempotency: {
      "key-replay-only": OpenApiReplayOnlyContract;
    };
    listContinuation: Record<string, OpenApiListContinuation>;
  };
  paths: Record<string, Record<string, OpenApiOperationObject>>;
}

interface OpenApiRouteInfo {
  method: string;
  path: string;
  listContinuation?: OpenApiListContinuation | undefined;
}

interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  rawBytes: Buffer;
}

afterEach(runCleanups);

function shortTempHome(prefix = "sr38-"): string {
  const base = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
  const dir = mkdtempSync(join(base, prefix));
  registerCleanup(() => rmSync(dir, { recursive: true, force: true }));
  const sockPath = join(dir, "run", "daemon.sock");
  expect(Buffer.byteLength(sockPath, "utf8")).toBeLessThanOrEqual(103);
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
    method?: string | undefined;
    host?: string | null | undefined;
    bearer?: string | undefined;
    body?: unknown;
    rawBody?: Buffer | string | undefined;
    contentType?: string | undefined;
    headers?: Record<string, string | string[]> | undefined;
  } = {},
): Promise<HttpResult> {
  const payload =
    init.rawBody !== undefined ? init.rawBody : init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const headers: Record<string, string | string[]> = {};
  if (init.host !== null) {
    headers.host = init.host ?? ("socketPath" in target ? "localhost" : `127.0.0.1:${target.port}`);
  }
  if (init.bearer !== undefined) headers.authorization = `Bearer ${init.bearer}`;
  if (init.contentType !== undefined) headers["content-type"] = init.contentType;
  else if (init.body !== undefined) headers["content-type"] = "application/json";
  if (payload !== undefined) headers["content-length"] = String(Buffer.byteLength(payload));
  if (init.headers !== undefined) {
    for (const [k, v] of Object.entries(init.headers)) {
      headers[k] = v;
    }
  }
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        ...target,
        path,
        method: init.method ?? "GET",
        headers,
        agent: false,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const rawBytes = Buffer.concat(chunks);
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: rawBytes.toString("utf8"),
            rawBytes,
          });
        });
      },
    );
    outgoing.on("error", reject);
    if (payload !== undefined) outgoing.write(payload);
    outgoing.end();
  });
}

function rawUdsHttp(
  socketPath: string,
  rawRequest: string,
): Promise<{ status: number; headers: Record<string, string>; body: string }> {
  return new Promise((resolve, reject) => {
    const socket = createConnection(socketPath, () => {
      socket.write(rawRequest);
    });
    const chunks: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => chunks.push(chunk));
    socket.on("end", () => {
      const text = Buffer.concat(chunks).toString("utf8");
      const split = text.indexOf("\r\n\r\n");
      const head = split === -1 ? text : text.slice(0, split);
      const body = split === -1 ? "" : text.slice(split + 4);
      const lines = head.split("\r\n");
      const status = Number(/^HTTP\/\d\.\d\s+(\d{3})/.exec(lines[0] ?? "")?.[1] ?? "0");
      const headers: Record<string, string> = {};
      for (const line of lines.slice(1)) {
        const colon = line.indexOf(":");
        if (colon !== -1) headers[line.slice(0, colon).trim().toLowerCase()] = line.slice(colon + 1).trim();
      }
      resolve({ status, headers, body });
    });
    socket.on("error", reject);
  });
}

function jsonOf<T = Record<string, unknown>>(res: HttpResult): T {
  return JSON.parse(res.body) as T;
}

function getAtPath(root: unknown, dottedPath: string): unknown {
  let cursor: unknown = root;
  for (const segment of dottedPath.split(".")) {
    if (cursor === null || typeof cursor !== "object" || !(segment in (cursor as Record<string, unknown>))) {
      return undefined;
    }
    cursor = (cursor as Record<string, unknown>)[segment];
  }
  return cursor;
}

function assertIsoTimestamp(value: unknown, label: string): void {
  expect(typeof value, `${label} must be a string`).toBe("string");
  expect(value as string, `${label} must be ISO-8601 UTC`).toMatch(ISO_TIMESTAMP_RE);
  expect(Number.isNaN(Date.parse(value as string)), `${label} must parse as a valid date`).toBe(false);
}

/** Creates a genuine stale S_IFSOCK entry by binding in a child and SIGKILLing it. */
async function plantStaleUnixSocket(socketPath: string, octalMode: string): Promise<void> {
  const script = `
    import { chmodSync } from "node:fs";
    import { createServer } from "node:net";
    const s = createServer();
    s.listen(process.argv[1], () => {
      chmodSync(process.argv[1], Number.parseInt(process.argv[2], 8));
      process.stdout.write("READY\\n");
    });
  `;
  const child = spawn(process.execPath, ["-e", script, socketPath, octalMode], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  await new Promise<void>((resolve, reject) => {
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
      if (stdout.includes("READY")) {
        child.kill("SIGKILL");
        resolve();
      }
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    child.on("error", reject);
    child.on("exit", (code) => {
      if (!stdout.includes("READY")) reject(new Error(`stale socket helper exited ${String(code)}: ${stderr}`));
    });
  });
  await new Promise<void>((resolve) => child.once("close", () => resolve()));
}

/**
 * Gul-shaped HTTP/1.1 client driven exclusively by published `run/daemon.json`
 * (`socketPath`), `GET /aquarium/v1/describe`, `GET /aquarium/v1/operations`,
 * and parsed repository-tracked `docs/specs/schemas/openapi-v1.json`.
 */
class GulClientFixture {
  readonly daemonRecord: DaemonRecord;
  readonly socketPath: string;
  readonly describe: DescribeDoc;
  readonly operations: OperationsDoc;
  readonly operationsRawBytes: Buffer;
  readonly openApi: OpenApiDoc;
  readonly openApiDigest: string;
  readonly apiBase: string;
  readonly replayContract: OpenApiReplayOnlyContract;
  private readonly opIndex: Map<string, ManifestOp>;
  private readonly openApiOpIndex: Map<string, OpenApiRouteInfo>;

  private constructor(
    daemonRecord: DaemonRecord,
    describe: DescribeDoc,
    operations: OperationsDoc,
    operationsRawBytes: Buffer,
    openApi: OpenApiDoc,
    openApiDigest: string,
  ) {
    this.daemonRecord = daemonRecord;
    this.socketPath = daemonRecord.socketPath;
    this.describe = describe;
    this.operations = operations;
    this.operationsRawBytes = operationsRawBytes;
    this.openApi = openApi;
    this.openApiDigest = openApiDigest;
    this.apiBase = openApi.servers[0]?.url ?? "";
    this.replayContract = openApi["x-aquarium-contract"].idempotency["key-replay-only"];
    this.opIndex = new Map(operations.operations.map((op) => [op.id, op]));
    this.openApiOpIndex = new Map();
    for (const [pathTemplate, methods] of Object.entries(openApi.paths)) {
      for (const [method, spec] of Object.entries(methods)) {
        if (typeof spec.operationId === "string") {
          this.openApiOpIndex.set(spec.operationId, {
            method: method.toUpperCase(),
            path: pathTemplate,
            listContinuation: spec["x-aquarium-list-continuation"],
          });
        }
      }
    }
  }

  static async connect(home: string, openApiPath = TRACKED_OPENAPI_PATH): Promise<GulClientFixture> {
    const record = JSON.parse(readFileSync(join(home, "run", "daemon.json"), "utf8")) as DaemonRecord;
    const descRes = await sendHttp({ socketPath: record.socketPath }, "/aquarium/v1/describe");
    if (descRes.status !== 200) {
      throw new Error(`describe failed (${descRes.status}): ${descRes.body}`);
    }
    const describe = jsonOf<DescribeDoc>(descRes);
    const openApiRaw = readFileSync(openApiPath);
    const openApiDigest = `sha256:${createHash("sha256").update(openApiRaw).digest("hex")}`;
    if (describe.api[0]?.digest !== openApiDigest) {
      throw new Error(`OpenAPI digest mismatch: describe=${describe.api[0]?.digest} vs tracked=${openApiDigest}`);
    }
    const openApi = JSON.parse(openApiRaw.toString("utf8")) as OpenApiDoc;
    const opsRes = await sendHttp({ socketPath: record.socketPath }, describe.manifest);
    if (opsRes.status !== 200) {
      throw new Error(`operations manifest failed (${opsRes.status}): ${opsRes.body}`);
    }
    const operations = jsonOf<OperationsDoc>(opsRes);
    return new GulClientFixture(record, describe, operations, opsRes.rawBytes, openApi, openApiDigest);
  }

  op(id: string): ManifestOp {
    const entry = this.opIndex.get(id);
    if (entry === undefined) throw new Error(`operation '${id}' not found in published manifest`);
    return entry;
  }

  openApiRoute(manifestOpId: string): OpenApiRouteInfo {
    const entry = this.op(manifestOpId);
    const operationId = entry.operation ?? entry.id;
    const route = this.openApiOpIndex.get(operationId);
    if (route === undefined) {
      throw new Error(`operationId '${operationId}' (for '${manifestOpId}') not found in parsed OpenAPI 3.1`);
    }
    if (entry.method !== route.method || entry.path !== route.path) {
      throw new Error(
        `manifest/OpenAPI route drift for '${manifestOpId}': manifest=${entry.method} ${entry.path} vs openapi=${route.method} ${route.path}`,
      );
    }
    return route;
  }

  listContinuation(operationId: string): OpenApiListContinuation {
    const fromRoute = this.openApiRoute(operationId).listContinuation;
    const fromRoot = this.openApi["x-aquarium-contract"].listContinuation[operationId];
    if (fromRoute === undefined || fromRoot === undefined) {
      throw new Error(`missing x-aquarium-list-continuation metadata for '${operationId}'`);
    }
    expect(fromRoute).toEqual(fromRoot);
    return fromRoute;
  }

  extractListPage<T>(
    operationId: string,
    envelope: Record<string, unknown>,
  ): { items: T[]; nextCursor: string | null } {
    const cont = this.listContinuation(operationId);
    const items = getAtPath(envelope, cont.itemPath);
    if (!Array.isArray(items)) {
      throw new Error(`expected array at '${cont.itemPath}' for '${operationId}'`);
    }
    let nextCursor: string | null = null;
    if (cont.nextCursorPath !== undefined) {
      const rawNextCursor = getAtPath(envelope, cont.nextCursorPath);
      expect(
        rawNextCursor === null || typeof rawNextCursor === "string",
        `expected string or null at '${cont.nextCursorPath}' for '${operationId}', got ${String(rawNextCursor)}`,
      ).toBe(true);
      nextCursor = rawNextCursor as string | null;
    }
    return { items: items as T[], nextCursor };
  }

  replayHeaders(idempotencyKey: string, mode: "execute" | "replay-only"): Record<string, string> {
    if (mode === "replay-only") {
      return {
        [this.replayContract.idempotencyKeyHeader]: idempotencyKey,
        [this.replayContract.modeHeader]: this.replayContract.recoveryMode,
      };
    }
    return { [this.replayContract.idempotencyKeyHeader]: idempotencyKey };
  }

  async invoke(
    operationId: string,
    options: {
      params?: Record<string, string>;
      query?: Record<string, string>;
      body?: unknown;
      rawBody?: Buffer | string;
      contentType?: string;
      headers?: Record<string, string | string[]>;
      bearer?: string;
    } = {},
  ): Promise<HttpResult> {
    const route = this.openApiRoute(operationId);
    let resolvedPath = `${this.apiBase}${route.path}`;
    for (const [key, value] of Object.entries(options.params ?? {})) {
      resolvedPath = resolvedPath.replace(`{${key}}`, encodeURIComponent(value));
    }
    if (options.query !== undefined && Object.keys(options.query).length > 0) {
      const qs = new URLSearchParams(options.query).toString();
      resolvedPath = `${resolvedPath}?${qs}`;
    }
    return sendHttp({ socketPath: this.socketPath }, resolvedPath, {
      method: route.method,
      body: options.body,
      rawBody: options.rawBody,
      contentType: options.contentType,
      headers: options.headers,
      bearer: options.bearer,
    });
  }
}

const VALID_I2_ACTION_HEADERS: Record<string, string> = {
  "Aquarium-Client": "gul/0.1.0",
  "Aquarium-Actor": "user",
  "Aquarium-Actor-Via": "web",
  "Aquarium-Principal-Ref": "google:aj38principalref0001",
  "Aquarium-Request-Id": "aqreq_aj38_0123456789abcdef",
  "Aquarium-Origin": "remote",
  "Aquarium-Shell-Origin": "https://cockpit.example:8443",
  "Aquarium-Auth-Strength": "step-up",
  "Aquarium-Step-Up-At": "2026-12-17T00:00:00Z",
  "Aquarium-Context": "aq:task:sorage:TASK-183",
};

const VALID_I2_READ_HEADERS: Record<string, string> = {
  ...VALID_I2_ACTION_HEADERS,
  "Aquarium-Passive-Read": "1",
};

const I2_LEAK_SENTINELS = [
  "aj38principalref0001",
  "aqreq_aj38_0123456789abcdef",
  "cockpit.example",
  "aq:task:sorage:TASK-183",
] as const;

function startDaemon(home: string): void {
  registerCleanup(() => {
    sorage(["daemon", "stop"], { home });
  });
  const started = sorage(["daemon", "start", "--json"], { home });
  expect(started.status, `daemon start failed: ${started.stderr}`).toBe(0);
}

describe("AJ-38: Aquarium service profile and Gul client contract (compiled binary)", () => {
  // --- (h) Startup permissions, 0755 run/ refusal & recovery, stale-socket & >103B guards, Host gate, clean stop ---
  it("enforces owner-only run/ & daemon.sock startup checks, recovers from 0755 & stale sockets, refuses unsafe paths/hosts, and stops cleanly", async () => {
    const home = shortTempHome("sr38-boot-");
    const port = await freePort();
    const init = sorage(
      ["init", "--vault", join(home, "vault"), "--port", String(port), "--non-interactive", "--json"],
      { home },
    );
    expect(init.status, init.stderr).toBe(0);

    const runDir = join(home, "run");
    const sockPath = join(runDir, "daemon.sock");
    const lockPath = join(runDir, "daemon.lock");
    const daemonJsonPath = join(runDir, "daemon.json");

    // Fresh init creates run/ with 0700.
    expect(lstatSync(runDir).mode & 0o777).toBe(0o700);

    // 1. Pre-existing 0755 run/ directory is refused before writing daemon.lock, then recovers cleanly after chmod 0700.
    chmodSync(runDir, 0o755);
    const badDirStart = sorage(["daemon", "start", "--json"], { home });
    expect(badDirStart.status).not.toBe(0);
    expect(errorEnvelopeOf(badDirStart).error.code).toBe("CONFIG_INVALID");
    expect(existsSync(lockPath)).toBe(false);
    expect(existsSync(daemonJsonPath)).toBe(false);

    chmodSync(runDir, 0o700);

    // 2. Non-socket regular file at run/daemon.sock is refused with CONFIG_INVALID.
    writeFileSync(sockPath, "not-a-socket", { mode: 0o600 });
    const regFileStart = sorage(["daemon", "start", "--json"], { home });
    expect(regFileStart.status).not.toBe(0);
    expect(errorEnvelopeOf(regFileStart).error.code).toBe("CONFIG_INVALID");
    rmSync(sockPath, { force: true });

    // 3. Stale socket with unsafe 0644 permissions is refused with CONFIG_INVALID.
    await plantStaleUnixSocket(sockPath, "0644");
    expect(lstatSync(sockPath).isSocket()).toBe(true);
    expect(lstatSync(sockPath).mode & 0o777).toBe(0o644);
    const unsafeSockStart = sorage(["daemon", "start", "--json"], { home });
    expect(unsafeSockStart.status).not.toBe(0);
    expect(errorEnvelopeOf(unsafeSockStart).error.code).toBe("CONFIG_INVALID");
    rmSync(sockPath, { force: true });

    // 4. Valid owner-only 0600 stale socket is unlinked after daemon.lock and replaced cleanly.
    await plantStaleUnixSocket(sockPath, "0600");
    expect(lstatSync(sockPath).isSocket()).toBe(true);
    startDaemon(home);

    const dirStat = lstatSync(runDir);
    const sockStat = lstatSync(sockPath);
    const myUid = process.getuid?.();
    expect(dirStat.isDirectory()).toBe(true);
    expect(dirStat.mode & 0o777).toBe(0o700);
    expect(sockStat.isSocket()).toBe(true);
    expect(sockStat.mode & 0o777).toBe(0o600);
    if (myUid !== undefined) {
      expect(dirStat.uid).toBe(myUid);
      expect(sockStat.uid).toBe(myUid);
    }

    const daemonRecord = JSON.parse(readFileSync(daemonJsonPath, "utf8")) as DaemonRecord;
    expect(daemonRecord.socketPath).toBe(sockPath);
    expect(daemonRecord.port).toBe(port);
    expect(daemonRecord.host).toBe("127.0.0.1");

    // 5. Portless Host: localhost gate on UDS: port-qualified, IP-literal, foreign, and missing Host fail 421 HOST_NOT_ALLOWED.
    for (const badHost of [`localhost:${port}`, "127.0.0.1", `127.0.0.1:${port}`, "evil.example"]) {
      const res = await sendHttp({ socketPath: sockPath }, "/aquarium/v1/describe", { host: badHost });
      expect(res.status, `Host=${badHost}`).toBe(421);
      expect(jsonOf(res)).toMatchObject({ ok: false, error: { code: "HOST_NOT_ALLOWED" } });
    }
    const missingHost = await rawUdsHttp(sockPath, "GET /aquarium/v1/describe HTTP/1.1\r\nConnection: close\r\n\r\n");
    expect(missingHost.status).toBe(421);
    expect(JSON.parse(missingHost.body)).toMatchObject({ ok: false, error: { code: "HOST_NOT_ALLOWED" } });

    // 6. Overlong SORAGE_HOME (>103-byte sun_path) fails closed at daemon start with CONFIG_INVALID.
    const longBase = shortTempHome("sr38-long-");
    const overlongHome = join(longBase, "a".repeat(90));
    mkdirSync(overlongHome, { recursive: true });
    expect(Buffer.byteLength(join(overlongHome, "run", "daemon.sock"), "utf8")).toBeGreaterThan(103);
    const longPort = await freePort();
    expect(
      sorage(
        ["init", "--vault", join(overlongHome, "vault"), "--port", String(longPort), "--non-interactive", "--json"],
        { home: overlongHome },
      ).status,
    ).toBe(0);
    const longStart = sorage(["daemon", "start", "--json"], { home: overlongHome });
    expect(longStart.status).not.toBe(0);
    expect(errorEnvelopeOf(longStart).error.code).toBe("CONFIG_INVALID");

    // 7. Clean daemon stop removes daemon.json and daemon.sock; subsequent UDS connect fails cleanly.
    const stop = sorage(["daemon", "stop", "--json"], { home });
    expect(stop.status, stop.stderr).toBe(0);
    expect(envelopeOf(stop)).toMatchObject({ ok: true, data: { stopped: true } });
    expect(existsSync(daemonJsonPath)).toBe(false);
    expect(existsSync(sockPath)).toBe(false);
    await expect(sendHttp({ socketPath: sockPath }, "/aquarium/v1/describe")).rejects.toThrow();
  });

  it("completes the full Gul-shaped UDS qualification journey against the compiled daemon while preserving loopback access", async () => {
    const home = shortTempHome("sr38-full-");
    const workA = shortTempHome("sr38-wa-");
    const workB = shortTempHome("sr38-wb-");
    const port = await freePort();

    expect(
      sorage(["init", "--vault", join(home, "vault"), "--port", String(port), "--non-interactive", "--json"], { home })
        .status,
    ).toBe(0);
    // Enable info logging so ordinary logged reads emit structured clientContext entries beside requestId.
    expect(sorage(["config", "set", "logging.level", "info", "--as-user", "--json"], { home }).status).toBe(0);

    const addA = sorage(["project", "add", "--name", "Alpha", "--dir", workA, "--json"], { home });
    expect(addA.status, addA.stderr).toBe(0);
    const projectA = (envelopeOf(addA) as { data: { project: { id: string; slug: string } } }).data.project;

    const addB = sorage(["project", "add", "--name", "Beta", "--dir", workB, "--json"], { home });
    expect(addB.status, addB.stderr).toBe(0);

    // Seed Markdown and Unicode binary Handoffs via compiled CLI.
    const mdFile = join(home, "brief.md");
    const mdContent = "# AJ-38 Brief\n\nQualification payload for Gul over UDS.\n";
    writeFileSync(mdFile, mdContent, "utf8");
    const sendMd = sorage(
      ["send", "--to", "beta", "--title", "AJ-38 Markdown", "--file", mdFile, "--allow-external-source", "--json"],
      { home, cwd: workA },
    );
    expect(sendMd.status, sendMd.stderr).toBe(0);
    const mdHandoffId = (envelopeOf(sendMd) as { data: { handoffs: Array<{ handoffId: string }> } }).data.handoffs[0]
      ?.handoffId as string;

    // Seed a Review Note on a separate Handoff so review_note.get and comment.get both return real records.
    const noteSend = sorage(
      ["send", "--to", "beta", "--title", "AJ-38 Noted", "--file", mdFile, "--allow-external-source", "--json"],
      { home, cwd: workA },
    );
    expect(noteSend.status, noteSend.stderr).toBe(0);
    const notedHandoffId = (envelopeOf(noteSend) as { data: { handoffs: Array<{ handoffId: string }> } }).data
      .handoffs[0]?.handoffId as string;
    const setNote = sorage(
      [
        "review",
        "set",
        notedHandoffId,
        "--text",
        "Clarify section 2",
        "--target-revision",
        "1",
        "--expected-row-version",
        "1",
        "--json",
      ],
      { home, cwd: workB },
    );
    expect(setNote.status, setNote.stderr).toBe(0);

    // Seed a binary Handoff with a Unicode filename (`보고서-data.bin` -> header-safe `___-data.bin`).
    const binName = "보고서-data.bin";
    const binFile = join(home, binName);
    const binBytes = Buffer.from([0x00, 0x01, 0x02, 0x7f, 0x80, 0xfe, 0xff, 0x41, 0x4a, 0x33, 0x38]);
    writeFileSync(binFile, binBytes);
    const sendBin = sorage(
      ["send", "--to", "beta", "--title", "AJ-38 Binary", "--file", binFile, "--allow-external-source", "--json"],
      { home, cwd: workA },
    );
    expect(sendBin.status, sendBin.stderr).toBe(0);
    const binHandoffId = (envelopeOf(sendBin) as { data: { handoffs: Array<{ handoffId: string }> } }).data.handoffs[0]
      ?.handoffId as string;

    // Seed a Project Memo via compiled CLI.
    const seedMemo = sorage(
      ["memo", "add", "--project", "alpha", "--title", "Seed memo", "--body", "Initial body", "--json"],
      { home, cwd: workA },
    );
    expect(seedMemo.status, seedMemo.stderr).toBe(0);
    const seededMemoId = (envelopeOf(seedMemo) as { data: { memo: { id: string } } }).data.memo.id;

    // Seed two Channels (one open with handled report seq=1, unhandled question seq=2, unhandled report seq=3; one closed).
    expect(sorage(["channel", "create", "squad-open", "--main", "co", "--json"], { home }).status).toBe(0);
    expect(sorage(["channel", "add", "squad-open", "worker-1", "--role", "worker", "--json"], { home }).status).toBe(0);
    expect(
      sorage(["channel", "post", "squad-open", "--from", "worker-1", "--kind", "report", "--body", "Msg 1", "--json"], {
        home,
      }).status,
    ).toBe(0);
    expect(sorage(["channel", "ack", "squad-open", "1", "--note", "Handled 1", "--json"], { home }).status).toBe(0);
    expect(
      sorage(
        ["channel", "post", "squad-open", "--from", "worker-1", "--kind", "question", "--body", "Msg 2", "--json"],
        { home },
      ).status,
    ).toBe(0);
    expect(
      sorage(["channel", "post", "squad-open", "--from", "worker-1", "--kind", "report", "--body", "Msg 3", "--json"], {
        home,
      }).status,
    ).toBe(0);
    expect(sorage(["channel", "create", "squad-closed", "--main", "co", "--json"], { home }).status).toBe(0);
    expect(sorage(["channel", "close", "squad-closed", "--json"], { home }).status).toBe(0);

    // Start the compiled daemon and attach the Gul-shaped client strictly via daemon.json + describe + manifest + parsed OpenAPI 3.1.
    startDaemon(home);
    const apiToken = readFileSync(join(home, "state", "api-token"), "utf8").trim();
    const loopback = { host: "127.0.0.1", port };
    const gul = await GulClientFixture.connect(home, TRACKED_OPENAPI_PATH);

    // --- (a) Pinned discovery: describe, operations manifest, parsed OpenAPI 3.1 digest, 74 errors, 39/39 remote ops ---
    expect(gul.openApi.openapi).toBe("3.1.0");
    expect(gul.openApi["x-aquarium-contract"].envelope).toBe("sorage.envelope/v1");
    expect(gul.describe).toMatchObject({
      schema: "aquarium.describe/v1",
      tool: "sorage",
      tool_version: gul.daemonRecord.version,
      instance_id: gul.daemonRecord.installationId,
      peer_check: "path-permissions",
      manifest: "/aquarium/v1/operations",
      required_headers: [],
      capabilities: ["handoffs", "memos", "channels.read", "context_refs"],
      content_origins: [],
    });
    expect(gul.describe.api).toEqual([
      {
        base: "/api/v1",
        contract: "openapi-3.1",
        digest: gul.openApiDigest,
        envelope: "sorage.envelope/v1",
      },
    ]);
    expect(gul.describe.events).toEqual([
      {
        mode: "poll",
        scope: "tool",
        operation: "runtime.changes",
        marker: "data.marker",
      },
    ]);

    // Closed Interface Set v1 §5.1/§5.2 schema (no embedded digest, sensitivity, or extra policy keys)
    // and deterministic raw-byte SHA-256 pinning (R1-19).
    const expectedManifestDigest = createHash("sha256").update(readFileSync(PINNED_OPERATIONS_PATH)).digest("hex");
    const observedManifestDigest = createHash("sha256").update(gul.operationsRawBytes).digest("hex");
    expect(observedManifestDigest).toBe(expectedManifestDigest);
    for (const key of Object.keys(gul.operations)) {
      expect(CLOSED_MANIFEST_ROOT_KEYS.has(key), `unexpected manifest root key: ${key}`).toBe(true);
    }
    expect(gul.operations.schema).toBe("aquarium.operation-manifest/v1");
    expect(gul.operations.tool).toBe("sorage");
    expect(gul.operations.api).toBe("/api/v1");

    for (const op of gul.operations.operations) {
      for (const key of Object.keys(op)) {
        expect(CLOSED_MANIFEST_OPERATION_KEYS.has(key), `unexpected key '${key}' on op '${op.id}'`).toBe(true);
      }
      if (op.method !== undefined && op.path !== undefined) {
        // Every HTTP operation in the manifest resolves to an identical method/path in parsed OpenAPI 3.1.
        gul.openApiRoute(op.id);
      }
      if (op.shape !== undefined) {
        for (const key of Object.keys(op.shape)) {
          expect(CLOSED_SHAPE_KEYS.has(key), `unexpected shape key '${key}' on '${op.id}'`).toBe(true);
        }
      }
      for (const pre of op.preconditions ?? []) {
        for (const key of Object.keys(pre)) {
          expect(CLOSED_PRECONDITION_KEYS.has(key), `unexpected precondition key '${key}' on '${op.id}'`).toBe(true);
        }
      }
    }

    // Exact 71 operations (39/39 D16 remote); session.exchange, handoff.upload, and handoff.revise.upload retired in M13.
    expect(gul.operations.operations).toHaveLength(71);
    for (const retiredId of ["session.exchange", "handoff.upload", "handoff.revise.upload"]) {
      expect(
        gul.operations.operations.find((op) => op.id === retiredId),
        retiredId,
      ).toBeUndefined();
    }
    const remoteIds = gul.operations.operations
      .filter((op) => op.remote)
      .map((op) => op.id)
      .sort();
    expect(remoteIds).toEqual([...APPROVED_REMOTE_OPERATIONS].sort());
    expect(gul.op("diagnostics.get")).toMatchObject({ class: "local_only", remote: false });
    expect(gul.op("handoff.revise.path")).toMatchObject({ class: "local_only", remote: false });
    expect(gul.op("handoff.revise.no_change")).toMatchObject({ class: "action", remote: false });

    // Exact 74-code error table (ARTIFACT_TOO_LARGE and CHN_TOO_LARGE retired in M15 EPIC-030) with only the 4 safe transient retryable codes and CONTENT_MATERIALIZING reconcile/false.
    expect(gul.operations.errors).toHaveLength(74);
    for (const entry of gul.operations.errors) {
      for (const key of Object.keys(entry)) {
        expect(CLOSED_MANIFEST_ERROR_KEYS.has(key), `unexpected error key '${key}'`).toBe(true);
      }
    }
    const retryableCodes = gul.operations.errors
      .filter((e) => e.retryable)
      .map((e) => e.code)
      .sort();
    expect(retryableCodes).toEqual([...RETRYABLE_ERROR_CODES].sort());
    expect(gul.operations.errors.find((e) => e.code === "CONTENT_MATERIALIZING")).toEqual({
      code: "CONTENT_MATERIALIZING",
      http_status: 409,
      action_class: "reconcile",
      retryable: false,
    });

    // Empty JSON body on revise fails 422 CONFIG_INVALID on UDS, and mixed ReviseByPath+ReviseNoChange body
    // fails 422 CONFIG_INVALID on authenticated loopback (where UDS local_only 403 does not precede shape check).
    const emptyRevise = await gul.invoke("handoff.revise.no_change", {
      params: { id: notedHandoffId },
      body: { expectedRowVersion: 2 },
    });
    expect(emptyRevise.status).toBe(422);
    expect(jsonOf(emptyRevise)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const reviseRoute = gul.openApiRoute("handoff.revise.no_change");
    const mixedRevise = await sendHttp(
      loopback,
      `${gul.apiBase}${reviseRoute.path.replace("{id}", encodeURIComponent(notedHandoffId))}`,
      {
        method: reviseRoute.method,
        bearer: apiToken,
        body: { path: mdFile, noChange: true, reason: "Conflicting shape", expectedRowVersion: 2, asUser: true },
      },
    );
    expect(mixedRevise.status, mixedRevise.body).toBe(422);
    expect(jsonOf(mixedRevise)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // Native malformed JSON on Memo route preserves 422 MEMO_INVALID_INPUT (not overwritten by CONFIG_INVALID).
    const malformedMemo = await gul.invoke("memo.add", {
      contentType: "application/json",
      rawBody: '{"projectId":',
    });
    expect(malformedMemo.status, malformedMemo.body).toBe(422);
    expect(jsonOf(malformedMemo)).toMatchObject({ ok: false, error: { code: "MEMO_INVALID_INPUT" } });

    // --- (b) Manifest/OpenAPI-driven reads with advisory I2 headers, structured logging beside requestId, zero leakage ---
    const logPath = join(home, "logs", "sorage.log");
    const handoffListRes = await gul.invoke("handoff.list", {
      query: { asUser: "true" },
      headers: VALID_I2_READ_HEADERS,
    });
    expect(handoffListRes.status, handoffListRes.body).toBe(200);
    const handoffListEnv = jsonOf<Record<string, unknown>>(handoffListRes);
    const handoffPage = gul.extractListPage<{ id: string }>("handoff.list", handoffListEnv);
    expect(handoffPage.items.map((h) => h.id)).toEqual(
      expect.arrayContaining([mdHandoffId, notedHandoffId, binHandoffId]),
    );
    const handoffListReqId = (handoffListEnv.meta as { requestId: string }).requestId;
    expect(handoffListReqId).toMatch(UUID_RE);
    for (const sentinel of I2_LEAK_SENTINELS) {
      expect(handoffListRes.body).not.toContain(sentinel);
    }

    // Structured log entry records validated I2 clientContext beside Sorage's own requestId.
    expect(existsSync(logPath)).toBe(true);
    const logEntries = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => JSON.parse(line) as Record<string, unknown>);
    const matchedLog = logEntries.find((entry) => entry.requestId === handoffListReqId);
    expect(matchedLog).toBeDefined();
    expect(matchedLog?.clientContext).toMatchObject({
      client: "gul/0.1.0",
      actor: "user",
      actorVia: "web",
      principalRef: "google:aj38principalref0001",
      requestId: "aqreq_aj38_0123456789abcdef",
      origin: "remote",
      shellOrigin: "https://cockpit.example:8443",
      authStrength: "step-up",
      stepUpAt: "2026-12-17T00:00:00Z",
      passiveRead: true,
      context: ["aq:task:sorage:TASK-183"],
    });

    // Remaining manifest/OpenAPI-driven reads: Handoff detail, artifact, comment, review-note, events (bare array), Memos, Projects, config, vault.status.
    const hGet = await gul.invoke("handoff.get", {
      params: { id: notedHandoffId },
      query: { asUser: "true" },
      headers: VALID_I2_READ_HEADERS,
    });
    expect(hGet.status).toBe(200);
    expect(jsonOf<{ data: { id: string } }>(hGet).data.id).toBe(notedHandoffId);

    const hArt = await gul.invoke("handoff.artifact", {
      params: { id: notedHandoffId },
      query: { asUser: "true" },
    });
    expect(hArt.status).toBe(200);
    expect(jsonOf<{ data: { artifact: { originalName: string } } }>(hArt).data.artifact.originalName).toBe("brief.md");

    const hComment = await gul.invoke("handoff.comment.get", {
      params: { id: notedHandoffId },
      query: { asUser: "true" },
    });
    expect(hComment.status).toBe(200);
    expect(jsonOf<{ data: { body: string } }>(hComment).data.body).toBe("Clarify section 2");

    const hNote = await gul.invoke("handoff.review_note.get", {
      params: { id: notedHandoffId },
      query: { asUser: "true" },
    });
    expect(hNote.status).toBe(200);
    expect(jsonOf<{ data: { body: string } }>(hNote).data.body).toBe("Clarify section 2");

    const hEvents = await gul.invoke("handoff.events", {
      params: { id: notedHandoffId },
      query: { asUser: "true" },
    });
    expect(hEvents.status).toBe(200);
    const hEventItems = gul.extractListPage("handoff.events", jsonOf<Record<string, unknown>>(hEvents)).items;
    expect(hEventItems.length).toBeGreaterThan(0);

    const mList = await gul.invoke("memo.list", {
      query: { allProjects: "true" },
      headers: VALID_I2_READ_HEADERS,
    });
    expect(mList.status).toBe(200);
    const mPage = gul.extractListPage<{ id: string }>("memo.list", jsonOf<Record<string, unknown>>(mList));
    expect(mPage.items.map((m) => m.id)).toContain(seededMemoId);

    const mGet = await gul.invoke("memo.get", { params: { id: seededMemoId } });
    expect(mGet.status).toBe(200);
    expect(jsonOf<{ data: { id: string; title: string } }>(mGet).data).toMatchObject({
      id: seededMemoId,
      title: "Seed memo",
    });

    const pList = await gul.invoke("project.list");
    expect(pList.status).toBe(200);
    const pListItems = gul.extractListPage("project.list", jsonOf<Record<string, unknown>>(pList)).items;
    expect(pListItems.length).toBeGreaterThanOrEqual(2);

    const pGet = await gul.invoke("project.get", { params: { id: projectA.slug } });
    expect(pGet.status).toBe(200);
    expect(jsonOf<{ data: { project: { slug: string } } }>(pGet).data.project.slug).toBe("alpha");

    const cfgGet = await gul.invoke("config.get");
    expect(cfgGet.status).toBe(200);
    expect(jsonOf<{ data: { configRevision: number } }>(cfgGet).data.configRevision).toBeGreaterThanOrEqual(1);

    const vaultStatus = await gul.invoke("vault.status");
    expect(vaultStatus.status).toBe(200);
    expect(jsonOf<{ data: { marker: { installationId: string } } }>(vaultStatus).data.marker.installationId).toBe(
      gul.daemonRecord.installationId,
    );

    // Side-effect-free backup.status: writes nothing to state/, vault/, or logs/ even with expired fetch-cache present.
    const fetchCacheDir = join(home, "state", "fetch-cache");
    mkdirSync(fetchCacheDir, { recursive: true });
    const expiredCacheFile = join(fetchCacheDir, "aj38-expired.txt");
    writeFileSync(expiredCacheFile, "expired cache entry\n", "utf8");
    const past = new Date("2020-01-01T00:00:00.000Z");
    utimesSync(expiredCacheFile, past, past);
    const backupStateBefore = storageProof(join(home, "state"));
    const backupVaultBefore = storageProof(join(home, "vault"));
    const backupLogsBefore = storageProof(join(home, "logs"));
    const backupStatus = await gul.invoke("backup.status", { headers: VALID_I2_READ_HEADERS });
    expect(backupStatus.status).toBe(200);
    expect(jsonOf<{ data: { schedule: unknown } }>(backupStatus).data).toHaveProperty("schedule");
    expect(storageProof(join(home, "state"))).toEqual(backupStateBefore);
    expect(storageProof(join(home, "vault"))).toEqual(backupVaultBefore);
    expect(storageProof(join(home, "logs"))).toEqual(backupLogsBefore);

    // --- (d) read_with_effect Artifact body read (handoff.content) + first-fetch change-marker advance ---
    // D9 contradiction 1: Aquarium-Passive-Read: 1 is refused (422 CONFIG_INVALID) BEFORE opening or settling.
    const passiveContent = await gul.invoke("handoff.content", {
      params: { id: mdHandoffId },
      query: { as: "beta" },
      headers: { "Aquarium-Passive-Read": "1" },
    });
    expect(passiveContent.status).toBe(422);
    expect(jsonOf(passiveContent)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // Invalid disposition value is refused (422 CONFIG_INVALID) BEFORE opening or settling.
    const badDisposition = await gul.invoke("handoff.content", {
      params: { id: mdHandoffId },
      query: { as: "beta", disposition: "inline" },
    });
    expect(badDisposition.status).toBe(422);
    expect(jsonOf(badDisposition)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // Confirm mdHandoff is still unconfirmed & unfetched after both refusals, and capture changes marker before first fetch.
    const mdBeforeFetch = jsonOf<{
      data: { firstFetchedAt: string | null; read: { status: string }; rowVersion: number };
    }>(await gul.invoke("handoff.get", { params: { id: mdHandoffId }, query: { as: "beta" } })).data;
    expect(mdBeforeFetch.firstFetchedAt).toBeNull();
    expect(mdBeforeFetch.read.status).toBe("unconfirmed");
    expect(mdBeforeFetch.rowVersion).toBe(1);

    const changesBeforeFirstFetch = jsonOf<{
      data: { marker: string; domains: { handoffs: string; memos: string; channels: string } };
    }>(await gul.invoke("runtime.changes")).data;

    // Default inline read for .md settles firstFetchedAt & read receipt without bumping rowVersion, AND advances domains.handoffs marker.
    const mdInline = await gul.invoke("handoff.content", {
      params: { id: mdHandoffId },
      query: { as: "beta" },
    });
    expect(mdInline.status).toBe(200);
    expect(mdInline.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(mdInline.headers["content-disposition"]).toBeUndefined();
    expect(mdInline.headers["accept-ranges"]).toBe("bytes");
    const mdEtag = String(mdInline.headers.etag ?? "");
    expect(mdEtag.length).toBeGreaterThan(0);
    expect(mdInline.body).toBe(mdContent);

    const mdAfterFetch = jsonOf<{
      data: { firstFetchedAt: string | null; read: { status: string }; rowVersion: number };
    }>(await gul.invoke("handoff.get", { params: { id: mdHandoffId }, query: { as: "beta" } })).data;
    assertIsoTimestamp(mdAfterFetch.firstFetchedAt, "mdAfterFetch.firstFetchedAt");
    expect(mdAfterFetch.read.status).toBe("read");
    expect(mdAfterFetch.rowVersion).toBe(1);

    const changesAfterFirstFetch = jsonOf<{
      data: { marker: string; domains: { handoffs: string; memos: string; channels: string } };
    }>(await gul.invoke("runtime.changes")).data;
    expect(changesAfterFirstFetch.marker).not.toBe(changesBeforeFirstFetch.marker);
    expect(changesAfterFirstFetch.domains.handoffs).not.toBe(changesBeforeFirstFetch.domains.handoffs);
    expect(changesAfterFirstFetch.domains.memos).toBe(changesBeforeFirstFetch.domains.memos);
    expect(changesAfterFirstFetch.domains.channels).toBe(changesBeforeFirstFetch.domains.channels);

    // ?disposition=attachment delivers exact safe attachment header for .md while preserving ETag, Range, and If-Range.
    const mdAttachment = await gul.invoke("handoff.content", {
      params: { id: mdHandoffId },
      query: { as: "beta", disposition: "attachment" },
    });
    expect(mdAttachment.status).toBe(200);
    expect(mdAttachment.headers["content-disposition"]).toBe('attachment; filename="brief.md"');
    expect(mdAttachment.headers.etag).toBe(mdEtag);
    expect(mdAttachment.body).toBe(mdContent);

    const mdRange = await gul.invoke("handoff.content", {
      params: { id: mdHandoffId },
      query: { as: "beta", disposition: "attachment" },
      headers: { range: "bytes=0-4", "if-range": mdEtag },
    });
    expect(mdRange.status).toBe(206);
    expect(mdRange.headers["content-disposition"]).toBe('attachment; filename="brief.md"');
    expect(String(mdRange.headers["content-range"] ?? "")).toMatch(/^bytes 0-4\//);
    expect(mdRange.body).toBe(mdContent.slice(0, 5));

    const mdIfRangeMismatch = await gul.invoke("handoff.content", {
      params: { id: mdHandoffId },
      query: { as: "beta", disposition: "attachment" },
      headers: { range: "bytes=0-4", "if-range": '"mismatched-etag"' },
    });
    expect(mdIfRangeMismatch.status).toBe(200);
    expect(mdIfRangeMismatch.headers["content-disposition"]).toBe('attachment; filename="brief.md"');
    expect(mdIfRangeMismatch.body).toBe(mdContent);

    // Binary Unicode-named Artifact (`보고서-data.bin`): verify BOTH omitted default AND ?disposition=attachment
    // deliver exact safe quoted ASCII filename (`attachment; filename="___-data.bin"`), identical ETag & bytes,
    // and settle valid ISO firstFetchedAt + read receipt.
    const binDefault = await gul.invoke("handoff.content", {
      params: { id: binHandoffId },
      query: { as: "beta" },
    });
    expect(binDefault.status).toBe(200);
    expect(binDefault.headers["content-type"]).toBe("application/octet-stream");
    expect(binDefault.headers["content-disposition"]).toBe('attachment; filename="___-data.bin"');
    const binEtag = String(binDefault.headers.etag ?? "");
    expect(binEtag.length).toBeGreaterThan(0);
    expect(binDefault.rawBytes.equals(binBytes)).toBe(true);

    const binAttachment = await gul.invoke("handoff.content", {
      params: { id: binHandoffId },
      query: { as: "beta", disposition: "attachment" },
    });
    expect(binAttachment.status).toBe(200);
    expect(binAttachment.headers["content-type"]).toBe("application/octet-stream");
    expect(binAttachment.headers["content-disposition"]).toBe('attachment; filename="___-data.bin"');
    expect(binAttachment.headers.etag).toBe(binEtag);
    expect(binAttachment.rawBytes.equals(binBytes)).toBe(true);

    const binAfterFetch = jsonOf<{
      data: { firstFetchedAt: string | null; read: { status: string } };
    }>(await gul.invoke("handoff.get", { params: { id: binHandoffId }, query: { as: "beta" } })).data;
    assertIsoTimestamp(binAfterFetch.firstFetchedAt, "binAfterFetch.firstFetchedAt");
    expect(binAfterFetch.read.status).toBe("read");

    // --- (c) Approved remote actions with manifest/OpenAPI preconditions & idempotency + I2 non-leakage & contradictions ---
    expect(gul.op("handoff.accept").preconditions).toEqual(
      expect.arrayContaining([
        { in: "body", name: "expectedRevision" },
        { in: "body", name: "expectedRowVersion" },
      ]),
    );
    const staleAccept = await gul.invoke("handoff.accept", {
      params: { id: mdHandoffId },
      body: { asUser: true, expectedRevision: 1, expectedRowVersion: 99 },
    });
    expect(staleAccept.status).toBe(409);
    expect(jsonOf(staleAccept)).toMatchObject({ ok: false, error: { code: "ROW_VERSION_CONFLICT" } });

    // Execute event-producing actions WITH non-passive I2 Aquarium-* headers and prove zero leakage into emitted events or records.
    const okAccept = await gul.invoke("handoff.accept", {
      params: { id: mdHandoffId },
      body: { asUser: true, expectedRevision: 1, expectedRowVersion: 1 },
      headers: VALID_I2_ACTION_HEADERS,
    });
    expect(okAccept.status, okAccept.body).toBe(200);
    expect(jsonOf<{ data: { reviewState: string; rowVersion: number } }>(okAccept).data).toMatchObject({
      reviewState: "accepted",
      rowVersion: 2,
    });

    const okPin = await gul.invoke("handoff.pin", {
      params: { id: mdHandoffId },
      body: { asUser: true, expectedRowVersion: 2 },
      headers: VALID_I2_ACTION_HEADERS,
    });
    expect(okPin.status, okPin.body).toBe(200);
    expect(jsonOf<{ data: { pinned: boolean; rowVersion: number } }>(okPin).data).toMatchObject({
      pinned: true,
      rowVersion: 3,
    });

    const acceptedRecord = await gul.invoke("handoff.get", { params: { id: mdHandoffId }, query: { asUser: "true" } });
    const acceptedEvents = await gul.invoke("handoff.events", {
      params: { id: mdHandoffId },
      query: { asUser: "true" },
    });
    expect(acceptedRecord.status).toBe(200);
    expect(acceptedEvents.status).toBe(200);
    const emittedEventTypes = gul
      .extractListPage<{ eventType: string }>("handoff.events", jsonOf(acceptedEvents))
      .items.map((event) => event.eventType);
    expect(emittedEventTypes).toEqual(expect.arrayContaining(["HANDOFF_ACCEPTED", "HANDOFF_PINNED"]));
    for (const sentinel of I2_LEAK_SENTINELS) {
      expect(okAccept.body).not.toContain(sentinel);
      expect(okPin.body).not.toContain(sentinel);
      expect(acceptedRecord.body).not.toContain(sentinel);
      expect(acceptedEvents.body).not.toContain(sentinel);
    }

    // Memo create/update/done driven from OpenAPI `x-aquarium-contract.idempotency["key-replay-only"]`.
    expect(gul.op("memo.add").idempotency).toBe("key-replay-only");
    expect(gul.op("memo.update").preconditions).toEqual([{ in: "body", name: "expectedRowVersion" }]);
    const memoAddKey = randomUUID();
    const memoPayload = { projectId: projectA.id, title: "Gul UDS memo", body: "Created over UDS" };
    const memoCreated = await gul.invoke("memo.add", {
      body: memoPayload,
      headers: gul.replayHeaders(memoAddKey, "execute"),
    });
    expect(memoCreated.status, memoCreated.body).toBe(200);
    const memoCreatedEnv = jsonOf<Record<string, unknown>>(memoCreated);
    expect(getAtPath(memoCreatedEnv, gul.replayContract.replayFlagPath)).toBe(false);
    const createdMemoData = memoCreatedEnv.data as { memo: { id: string; rowVersion: number } };

    const memoReplay = await gul.invoke("memo.add", {
      body: memoPayload,
      headers: gul.replayHeaders(memoAddKey, "replay-only"),
    });
    expect(memoReplay.status, memoReplay.body).toBe(200);
    const memoReplayEnv = jsonOf<Record<string, unknown>>(memoReplay);
    expect(getAtPath(memoReplayEnv, gul.replayContract.replayFlagPath)).toBe(true);
    expect((memoReplayEnv.data as { memo: { id: string } }).memo.id).toBe(createdMemoData.memo.id);

    // Replay-only miss refuses with OpenAPI-declared miss status/code AND leaves Memo inventory + domains.memos marker unchanged.
    const memosBeforeMiss = gul
      .extractListPage<{ id: string }>(
        "memo.list",
        jsonOf<Record<string, unknown>>(await gul.invoke("memo.list", { query: { allProjects: "true" } })),
      )
      .items.map((m) => m.id);
    const memoMarkerBeforeMiss = jsonOf<{ data: { domains: { memos: string } } }>(await gul.invoke("runtime.changes"))
      .data.domains.memos;

    const memoReplayMiss = await gul.invoke("memo.add", {
      body: { projectId: projectA.id, title: "Must not execute", body: "Never saved" },
      headers: gul.replayHeaders(randomUUID(), "replay-only"),
    });
    expect(memoReplayMiss.status).toBe(gul.replayContract.missHttpStatus);
    expect(jsonOf(memoReplayMiss)).toMatchObject({
      ok: false,
      error: { code: gul.replayContract.missErrorCode },
    });

    const memosAfterMiss = gul
      .extractListPage<{ id: string }>(
        "memo.list",
        jsonOf<Record<string, unknown>>(await gul.invoke("memo.list", { query: { allProjects: "true" } })),
      )
      .items.map((m) => m.id);
    const memoMarkerAfterMiss = jsonOf<{ data: { domains: { memos: string } } }>(await gul.invoke("runtime.changes"))
      .data.domains.memos;
    expect(memosAfterMiss).toEqual(memosBeforeMiss);
    expect(memoMarkerAfterMiss).toBe(memoMarkerBeforeMiss);

    const staleMemoUpdate = await gul.invoke("memo.update", {
      params: { id: createdMemoData.memo.id },
      body: { title: "Stale update", expectedRowVersion: 99 },
      headers: gul.replayHeaders(randomUUID(), "execute"),
    });
    expect(staleMemoUpdate.status).toBe(409);
    expect(jsonOf(staleMemoUpdate)).toMatchObject({ ok: false, error: { code: "ROW_VERSION_CONFLICT" } });

    const updateKey = randomUUID();
    const updateBody = { title: "Updated over UDS", expectedRowVersion: createdMemoData.memo.rowVersion };
    const okMemoUpdate = await gul.invoke("memo.update", {
      params: { id: createdMemoData.memo.id },
      body: updateBody,
      headers: gul.replayHeaders(updateKey, "execute"),
    });
    expect(okMemoUpdate.status, okMemoUpdate.body).toBe(200);
    const updatedVersion = jsonOf<{ data: { memo: { rowVersion: number } } }>(okMemoUpdate).data.memo.rowVersion;

    const okMemoUpdateReplay = await gul.invoke("memo.update", {
      params: { id: createdMemoData.memo.id },
      body: updateBody,
      headers: gul.replayHeaders(updateKey, "replay-only"),
    });
    expect(okMemoUpdateReplay.status, okMemoUpdateReplay.body).toBe(200);
    const okMemoUpdateReplayEnv = jsonOf<Record<string, unknown>>(okMemoUpdateReplay);
    expect(getAtPath(okMemoUpdateReplayEnv, gul.replayContract.replayFlagPath)).toBe(true);
    expect((okMemoUpdateReplayEnv.data as { memo: { rowVersion: number } }).memo.rowVersion).toBe(updatedVersion);

    const doneKey = randomUUID();
    const doneBody = { expectedRowVersion: updatedVersion };
    const okMemoDone = await gul.invoke("memo.done", {
      params: { id: createdMemoData.memo.id },
      body: doneBody,
      headers: gul.replayHeaders(doneKey, "execute"),
    });
    expect(okMemoDone.status, okMemoDone.body).toBe(200);
    expect(jsonOf<{ data: { memo: { state: string } } }>(okMemoDone).data.memo.state).toBe("done");

    const okMemoDoneReplay = await gul.invoke("memo.done", {
      params: { id: createdMemoData.memo.id },
      body: doneBody,
      headers: gul.replayHeaders(doneKey, "replay-only"),
    });
    expect(okMemoDoneReplay.status, okMemoDoneReplay.body).toBe(200);
    const okMemoDoneReplayEnv = jsonOf<Record<string, unknown>>(okMemoDoneReplay);
    expect(getAtPath(okMemoDoneReplayEnv, gul.replayContract.replayFlagPath)).toBe(true);
    expect((okMemoDoneReplayEnv.data as { memo: { state: string } }).memo.state).toBe("done");

    // I2 contradiction 2 (Aquarium-Actor: user paired with as=<project>), malformed I2, and duplicate raw I2 fail 422 CONFIG_INVALID.
    const actorConflict = await gul.invoke("handoff.get", {
      params: { id: mdHandoffId },
      query: { as: "beta" },
      headers: { "Aquarium-Actor": "user" },
    });
    expect(actorConflict.status).toBe(422);
    expect(jsonOf(actorConflict)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const badI2 = await gul.invoke("handoff.list", {
      query: { asUser: "true" },
      headers: { "Aquarium-Step-Up-At": "2026-12-17T00:00:00Z" },
    });
    expect(badI2.status).toBe(422);
    expect(jsonOf(badI2)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const dupI2Raw = await rawUdsHttp(
      gul.socketPath,
      "GET /api/v1/handoffs?asUser=true HTTP/1.1\r\nHost: localhost\r\nAquarium-Origin: remote\r\nAquarium-Origin: local\r\nConnection: close\r\n\r\n",
    );
    expect(dupI2Raw.status).toBe(422);
    expect(JSON.parse(dupI2Raw.body)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // --- (e) Refused local_only operations over UDS client (authentic payloads, 403 FORBIDDEN_ACTOR + exact UDS reason, zero side effects) ---
    const projectListBefore = gul.extractListPage("project.list", jsonOf(await gul.invoke("project.list"))).items;
    const tokenBefore = readFileSync(join(home, "state", "api-token"), "utf8");
    const handoffCountBefore = gul.extractListPage(
      "handoff.list",
      jsonOf(await gul.invoke("handoff.list", { query: { asUser: "true" } })),
    ).items.length;

    const localOnlyCalls: Array<{ label: string; run: () => Promise<HttpResult> }> = [
      { label: "diagnostics.get", run: () => gul.invoke("diagnostics.get") },
      // Even supplying the real Installation API token over UDS never upgrades the client context.
      {
        label: "diagnostics.get (with stray bearer)",
        run: () => gul.invoke("diagnostics.get", { bearer: apiToken }),
      },
      {
        label: "handoff.import_path",
        run: () =>
          gul.invoke("handoff.import_path", {
            body: {
              path: mdFile,
              to: ["beta"],
              title: "Blocked",
              as: "alpha",
              asUser: true,
              allowExternalSource: true,
            },
          }),
      },
      {
        label: "handoff.revise.path",
        run: () =>
          gul.invoke("handoff.revise.path", {
            params: { id: notedHandoffId },
            body: { path: mdFile, expectedRowVersion: 2, asUser: true, allowExternalSource: true },
          }),
      },
      {
        label: "handoff.artifact.reveal",
        run: () =>
          gul.invoke("handoff.artifact.reveal", {
            params: { id: notedHandoffId },
            query: { asUser: "true" },
            body: { asUser: true },
          }),
      },
      {
        label: "vault.move",
        run: () => gul.invoke("vault.move", { body: { to: join(home, "moved-vault"), asUser: true } }),
      },
      {
        label: "token.rotate",
        run: () => gul.invoke("token.rotate", { body: { asUser: true } }),
      },
      {
        label: "project.create",
        run: () => gul.invoke("project.create", { body: { name: "Blocked", dir: workA, asUser: true } }),
      },
      {
        label: "project.bind",
        run: () => gul.invoke("project.bind", { params: { id: projectA.slug }, body: { dir: workB, asUser: true } }),
      },
      {
        label: "project.unbind",
        run: () =>
          gul.invoke("project.unbind", {
            params: { id: projectA.slug, bindingId: "00000000-0000-0000-0000-000000000000" },
            body: { dir: workA, asUser: true },
          }),
      },
      {
        label: "project.resolve",
        run: () => gul.invoke("project.resolve", { body: { path: workA, as: "alpha" } }),
      },
    ];

    for (const testCase of localOnlyCalls) {
      const res = await testCase.run();
      expect(res.status, `${testCase.label}: ${res.body}`).toBe(403);
      expect(jsonOf(res), testCase.label).toMatchObject({
        ok: false,
        error: { code: "FORBIDDEN_ACTOR", message: CLIENT_LOCAL_ONLY_MESSAGE },
      });
    }

    // Retired Web routes return exact real router outcomes on UDS (404 / 405 / 422) and unauthenticated loopback (401).
    const udsTarget = { socketPath: gul.daemonRecord.socketPath };
    const udsRetiredSession = await sendHttp(udsTarget, "/api/v1/session", {
      method: "POST",
      body: { secret: "not-valid" },
    });
    expect(udsRetiredSession.status).toBe(404);
    expect(jsonOf(udsRetiredSession)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
    const loopbackUnauthSession = await sendHttp(loopback, "/api/v1/session", {
      method: "POST",
      body: { secret: "not-valid" },
    });
    expect(loopbackUnauthSession.status).toBe(401);
    expect(jsonOf(loopbackUnauthSession)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    const udsRetiredUpload = await sendHttp(udsTarget, "/api/v1/handoffs/upload", {
      method: "POST",
      contentType: "multipart/form-data; boundary=----aj38",
      rawBody:
        '------aj38\r\nContent-Disposition: form-data; name="to"\r\n\r\nbeta\r\n------aj38\r\nContent-Disposition: form-data; name="file"; filename="blocked.md"\r\nContent-Type: text/markdown\r\n\r\n# Blocked\r\n------aj38--\r\n',
    });
    expect(udsRetiredUpload.status).toBe(405);
    expect(jsonOf(udsRetiredUpload)).toMatchObject({ ok: false, error: { code: "METHOD_NOT_ALLOWED" } });

    const udsRetiredReviseMultipart = await sendHttp(udsTarget, `/api/v1/handoffs/${notedHandoffId}/revise`, {
      method: "POST",
      contentType: "multipart/form-data; boundary=----aj38rev",
      rawBody:
        '------aj38rev\r\nContent-Disposition: form-data; name="file"; filename="revised.md"\r\nContent-Type: text/markdown\r\n\r\n# Blocked\r\n------aj38rev--\r\n',
    });
    expect(udsRetiredReviseMultipart.status).toBe(422);
    expect(jsonOf(udsRetiredReviseMultipart)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    expect(readFileSync(join(home, "state", "api-token"), "utf8")).toBe(tokenBefore);
    expect(gul.extractListPage("project.list", jsonOf(await gul.invoke("project.list"))).items).toEqual(
      projectListBefore,
    );
    expect(
      gul.extractListPage("handoff.list", jsonOf(await gul.invoke("handoff.list", { query: { asUser: "true" } }))).items
        .length,
    ).toBe(handoffCountBefore);

    // --- (f) All 3 zero-write Channel reads with valid I2 headers + non-vacuous kind filter + 405/404 enforcement ---
    const cliChanList = envelopeOf(sorage(["channel", "list", "--state", "all", "--json"], { home })).data as {
      items: Array<{ name: string }>;
    };
    const cliChanShow = envelopeOf(sorage(["channel", "show", "squad-open", "--json"], { home })).data;
    const cliChanMsgs = envelopeOf(sorage(["channel", "messages", "squad-open", "--all", "--json"], { home })).data;

    const chanListCont = gul.listContinuation("channel.list");
    const chanMsgsCont = gul.listContinuation("channel.messages");
    const chanStateBefore = storageProof(join(home, "state"));
    const chanVaultBefore = storageProof(join(home, "vault"));
    const chanLogsBefore = storageProof(join(home, "logs"));

    const chListAll = await gul.invoke("channel.list", {
      query: { state: "all", [chanListCont.limitParam ?? "limit"]: "1" },
      headers: VALID_I2_READ_HEADERS,
    });
    expect(chListAll.status, chListAll.body).toBe(200);
    const chPage1 = gul.extractListPage<{ name: string }>("channel.list", jsonOf(chListAll));
    expect(chPage1.items).toHaveLength(1);
    expect(chPage1.nextCursor).not.toBeNull();

    const chListPage2 = await gul.invoke("channel.list", {
      query: {
        state: "all",
        [chanListCont.limitParam ?? "limit"]: "1",
        [chanListCont.cursorParam ?? "cursor"]: chPage1.nextCursor as string,
      },
      headers: VALID_I2_READ_HEADERS,
    });
    expect(chListPage2.status, chListPage2.body).toBe(200);
    const chPage2 = gul.extractListPage<{ name: string }>("channel.list", jsonOf(chListPage2));
    expect([...chPage1.items, ...chPage2.items]).toEqual(cliChanList.items);

    const chShow = await gul.invoke("channel.get", {
      params: { channel: "squad-open" },
      headers: VALID_I2_READ_HEADERS,
    });
    expect(chShow.status, chShow.body).toBe(200);
    expect(jsonOf<{ data: unknown }>(chShow).data).toEqual(cliChanShow);

    const chMsgs = await gul.invoke("channel.messages", {
      params: { channel: "squad-open" },
      query: {
        all: "true",
        [chanMsgsCont.afterParam ?? "after"]: "0",
        from: "worker-1",
        [chanMsgsCont.limitParam ?? "limit"]: "10",
      },
      headers: VALID_I2_READ_HEADERS,
    });
    expect(chMsgs.status, chMsgs.body).toBe(200);
    expect(jsonOf<{ data: unknown }>(chMsgs).data).toEqual(cliChanMsgs);
    const allSeqs = gul.extractListPage<{ seq: number }>("channel.messages", jsonOf(chMsgs)).items.map((m) => m.seq);
    expect(allSeqs).toEqual([1, 2, 3]);

    // Non-vacuous `kind=question` filter: both `all=true` (seqs 1, 2, 3) and unhandled (seqs 2, 3) contain competing `report` messages.
    const chMsgsFilteredAll = await gul.invoke("channel.messages", {
      params: { channel: "squad-open" },
      query: { all: "true", kind: "question" },
      headers: VALID_I2_READ_HEADERS,
    });
    expect(chMsgsFilteredAll.status).toBe(200);
    expect(
      gul.extractListPage<{ seq: number }>("channel.messages", jsonOf(chMsgsFilteredAll)).items.map((m) => m.seq),
    ).toEqual([2]);

    const chMsgsFilteredUnhandled = await gul.invoke("channel.messages", {
      params: { channel: "squad-open" },
      query: { kind: "question" },
      headers: VALID_I2_READ_HEADERS,
    });
    expect(chMsgsFilteredUnhandled.status).toBe(200);
    expect(
      gul.extractListPage<{ seq: number }>("channel.messages", jsonOf(chMsgsFilteredUnhandled)).items.map((m) => m.seq),
    ).toEqual([2]);

    // Invalid I2 header on Channel read also refuses with 422 CONFIG_INVALID and writes nothing.
    const chBadI2 = await gul.invoke("channel.list", { headers: { "Aquarium-Origin": "invalid" } });
    expect(chBadI2.status).toBe(422);
    expect(jsonOf(chBadI2)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // Zero writes to SQLite/WAL/SHM, Vault, and logs/sorage.log across all Channel reads & refusals.
    expect(storageProof(join(home, "state"))).toEqual(chanStateBefore);
    expect(storageProof(join(home, "vault"))).toEqual(chanVaultBefore);
    expect(storageProof(join(home, "logs"))).toEqual(chanLogsBefore);

    // 405 METHOD_NOT_ALLOWED on POST /api/v1/channels and 404 NOT_FOUND on unlisted /ack.
    const chPost = await sendHttp({ socketPath: gul.socketPath }, "/api/v1/channels", {
      method: "POST",
      body: { name: "nope", main: "co" },
    });
    expect(chPost.status).toBe(405);
    expect(chPost.headers.allow).toBe("GET");
    expect(jsonOf(chPost)).toMatchObject({ ok: false, error: { code: "METHOD_NOT_ALLOWED" } });

    const chAck = await sendHttp({ socketPath: gul.socketPath }, "/api/v1/channels/squad-open/ack", {
      method: "POST",
      body: { seq: 2 },
    });
    expect(chAck.status).toBe(404);
    expect(jsonOf(chAck)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });

    // --- (g) Zero-write GET /api/v1/changes: stable across reads, advances per domain, zero writes ---
    const changesStateBefore = storageProof(join(home, "state"));
    const changesVaultBefore = storageProof(join(home, "vault"));
    const changesLogsBefore = storageProof(join(home, "logs"));

    const changes1 = await gul.invoke("runtime.changes", { headers: VALID_I2_READ_HEADERS });
    const changes2 = await gul.invoke("runtime.changes", { headers: VALID_I2_READ_HEADERS });
    expect(changes1.status, changes1.body).toBe(200);
    expect(changes2.status, changes2.body).toBe(200);
    const c1 = jsonOf<{
      data: { epoch: string; marker: string; domains: { handoffs: string; memos: string; channels: string } };
      meta: { requestId: string };
    }>(changes1);
    const c2 = jsonOf<{
      data: { epoch: string; marker: string; domains: { handoffs: string; memos: string; channels: string } };
      meta: { requestId: string };
    }>(changes2);
    expect(c1.data.epoch).toBe(gul.daemonRecord.installationId);
    expect(c2.data).toEqual(c1.data);
    expect(c2.meta.requestId).not.toBe(c1.meta.requestId);
    expect(storageProof(join(home, "state"))).toEqual(changesStateBefore);
    expect(storageProof(join(home, "vault"))).toEqual(changesVaultBefore);
    expect(storageProof(join(home, "logs"))).toEqual(changesLogsBefore);

    // Advance handoffs domain only.
    const unpinRes = await gul.invoke("handoff.unpin", {
      params: { id: mdHandoffId },
      body: { asUser: true, expectedRowVersion: 3 },
    });
    expect(unpinRes.status, unpinRes.body).toBe(200);
    const cAfterHandoff = jsonOf<{
      data: { marker: string; domains: { handoffs: string; memos: string; channels: string } };
    }>(await gul.invoke("runtime.changes")).data;
    expect(cAfterHandoff.marker).not.toBe(c1.data.marker);
    expect(cAfterHandoff.domains.handoffs).not.toBe(c1.data.domains.handoffs);
    expect(cAfterHandoff.domains.memos).toBe(c1.data.domains.memos);
    expect(cAfterHandoff.domains.channels).toBe(c1.data.domains.channels);

    // Advance memos domain only.
    const reopenRes = await gul.invoke("memo.reopen", {
      params: { id: createdMemoData.memo.id },
      body: { expectedRowVersion: updatedVersion + 1 },
      headers: gul.replayHeaders(randomUUID(), "execute"),
    });
    expect(reopenRes.status, reopenRes.body).toBe(200);
    const cAfterMemo = jsonOf<{
      data: { marker: string; domains: { handoffs: string; memos: string; channels: string } };
    }>(await gul.invoke("runtime.changes")).data;
    expect(cAfterMemo.marker).not.toBe(cAfterHandoff.marker);
    expect(cAfterMemo.domains.handoffs).toBe(cAfterHandoff.domains.handoffs);
    expect(cAfterMemo.domains.memos).not.toBe(cAfterHandoff.domains.memos);
    expect(cAfterMemo.domains.channels).toBe(cAfterHandoff.domains.channels);

    // Advance channels domain only via CLI channel ack.
    expect(sorage(["channel", "ack", "squad-open", "2", "--note", "Done", "--json"], { home }).status).toBe(0);
    const cAfterChannel = jsonOf<{
      data: { marker: string; domains: { handoffs: string; memos: string; channels: string } };
    }>(await gul.invoke("runtime.changes")).data;
    expect(cAfterChannel.marker).not.toBe(cAfterMemo.marker);
    expect(cAfterChannel.domains.handoffs).toBe(cAfterMemo.domains.handoffs);
    expect(cAfterChannel.domains.memos).toBe(cAfterMemo.domains.memos);
    expect(cAfterChannel.domains.channels).not.toBe(cAfterMemo.domains.channels);

    // --- (i) Unchanged loopback API-token access alongside UDS client + final clean stop ---
    const unauthLoopbackDesc = await sendHttp(loopback, "/aquarium/v1/describe");
    expect(unauthLoopbackDesc.status).toBe(401);
    expect(jsonOf(unauthLoopbackDesc)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    const unauthLoopbackDiag = await sendHttp(loopback, "/api/v1/diagnostics");
    expect(unauthLoopbackDiag.status).toBe(401);
    expect(jsonOf(unauthLoopbackDiag)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    const authHealth = await sendHttp(loopback, "/api/v1/health", { bearer: apiToken });
    expect(authHealth.status).toBe(200);
    expect(jsonOf<{ data: { installationId: string } }>(authHealth).data.installationId).toBe(
      gul.daemonRecord.installationId,
    );

    // Loopback API token retains access to local_only diagnostics.get (refused on UDS client).
    const authDiagnostics = await sendHttp(loopback, "/api/v1/diagnostics", { bearer: apiToken });
    expect(authDiagnostics.status).toBe(200);

    const authDescribe = await sendHttp(loopback, "/aquarium/v1/describe", { bearer: apiToken });
    expect(authDescribe.status).toBe(200);
    expect(jsonOf<DescribeDoc>(authDescribe)).toEqual(gul.describe);

    const authChanges = await sendHttp(loopback, "/api/v1/changes", { bearer: apiToken });
    expect(authChanges.status).toBe(200);
    expect(jsonOf<{ data: unknown }>(authChanges).data).toEqual(cAfterChannel);

    // Clean stop & unavailable UDS.
    const stop = sorage(["daemon", "stop", "--json"], { home });
    expect(stop.status, stop.stderr).toBe(0);
    expect(existsSync(join(home, "run", "daemon.json"))).toBe(false);
    expect(existsSync(gul.socketPath)).toBe(false);
    await expect(gul.invoke("runtime.changes")).rejects.toThrow();
  });
});
