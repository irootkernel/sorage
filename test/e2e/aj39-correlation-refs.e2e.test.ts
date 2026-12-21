import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { fileURLToPath } from "node:url";
import { afterEach, describe, expect, it } from "vitest";
import type { SorageSqlite } from "../../packages/adapters/src/sqlite/connection";
import { productionMigrationPlan } from "../../packages/adapters/src/sqlite/migrations";
import { migrate } from "../../packages/adapters/src/sqlite/migrator";
import {
  BINARY,
  envelopeOf,
  git,
  makeTempDir,
  registerCleanup,
  type Run,
  runCleanups,
  sorage,
  storageProof,
} from "./helpers";

/**
 * AJ-39: Aquarium correlation references (EPIC-028, Milestone M14, TASK-193,
 * ADR-0044, CTX-001 to CTX-010, INIT-07 Scenarios 3 & 7, R1-28, R3-09).
 *
 * Drives the compiled `dist/sorage` binary across all five AJ-39 steps using
 * strictly isolated temporary `SORAGE_HOME` directories (short paths under
 * `/tmp` for daemon UDS tests so `sun_path <= 103` bytes), never touching the
 * user's real `~/.sorage`.
 */

const TRACKED_OPENAPI_PATH = fileURLToPath(new URL("../../docs/specs/schemas/openapi-v1.json", import.meta.url));
const TASK165_FORMATS_ROOT = fileURLToPath(
  new URL("../../packages/adapters/test/fixtures/task165-snapshots/formats", import.meta.url),
);

const EXPECTED_OPENAPI_DIGEST = "sha256:5db6253e93072bdc52ac40e9aabd0b8311b8a02a40d36a52bb792a1670ef940c";
const EXPECTED_OPERATIONS_SHA256 = "81cd77c5fb7f7ee951e402bdc811617f009991447720c54148b55df979e84922";

const REF_GIT_REPO = "aq:git:repo:def1d916fe498a7319bc673ab7ab69b8e31e6404cdaa56222bd5ea613a920ac4";
const REF_GIT_WORKTREE = "aq:git:worktree:af0505fdc612ecfe26f0a012a3955d641b8851a8f20eec2173e04537937331b1";
const REF_FOREIGN = "aq:haepari:lock-request:req-aj39-1";
const REF_PODWAY = "aq:podway:run:run-aj39-alpha";
const REF_MULGAE = "aq:mulgae:review:rev-aj39-01";
const REF_ALT = "aq:herdr:pane:pane-aj39-alt";
const REF_AMBIENT_A = "aq:podway:run:ambient-a";
const REF_AMBIENT_B = "aq:mulgae:review:ambient-b";
const REF_AMBIENT_MCP = "aq:podway:run:mcp-ambient-must-never-leak";
const REF_AMBIENT_DAEMON = "aq:podway:run:daemon-ambient-must-never-leak";
const REF_HEADER_AUDIT = "aq:podway:run:header-audit-only-aj39";
const OVERSIZED_REF = `aq:podway:run:${"x".repeat(250)}`;
const WARNING_PREFIX = "sorage: warning: AQUARIUM_CONTEXT ";

function makeIndexedRef(index: number): string {
  return `aq:sorage:memo:00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

afterEach(runCleanups);

function runSorage(
  args: string[],
  options: {
    home: string;
    cwd?: string | undefined;
    aquariumContext?: string | undefined;
    env?: Record<string, string> | undefined;
  },
): Run {
  const env: Record<string, string> = { ...(options.env ?? {}) };
  // Explicitly clear AQUARIUM_CONTEXT unless this call sets one.
  if (options.aquariumContext !== undefined) {
    env.AQUARIUM_CONTEXT = options.aquariumContext;
  } else if (!("AQUARIUM_CONTEXT" in env)) {
    env.AQUARIUM_CONTEXT = undefined as unknown as string;
  }
  return sorage(args, { home: options.home, cwd: options.cwd, env });
}

function okData<T = Record<string, unknown>>(run: Run): T {
  expect(run.status, `stdout=${run.stdout}\nstderr=${run.stderr}`).toBe(0);
  const env = envelopeOf(run) as { ok: boolean; data: T; meta: Record<string, unknown> };
  expect(env.ok).toBe(true);
  expect(Object.keys(env).sort()).toEqual(["data", "meta", "ok"]);
  expect(Object.keys(env.meta)).toEqual(["requestId"]);
  return env.data;
}

function nonEmptyLines(text: string): string[] {
  return text.split("\n").filter((line) => line.length > 0);
}

function shortTempHome(prefix = "sr39-"): string {
  const base = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
  const dir = mkdtempSync(join(base, prefix));
  registerCleanup(() => rmSync(dir, { recursive: true, force: true }));
  const sockPath = join(dir, "run", "daemon.sock");
  expect(Buffer.byteLength(sockPath, "utf8")).toBeLessThanOrEqual(103);
  return dir;
}

function freePort(): Promise<number> {
  return new Promise((resolvePort, reject) => {
    const probe = createNetServer();
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(() => resolvePort(port));
    });
    probe.on("error", reject);
  });
}

interface HttpResult {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  rawBytes: Buffer;
}

function sendHttp(
  target: { socketPath: string } | { host: string; port: number },
  path: string,
  init: {
    method?: string | undefined;
    bearer?: string | undefined;
    body?: unknown;
    rawBody?: Buffer | string | undefined;
    contentType?: string | undefined;
    headers?: Record<string, string | string[]> | undefined;
  } = {},
): Promise<HttpResult> {
  const payload =
    init.rawBody !== undefined ? init.rawBody : init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const headers: Record<string, string | string[]> = {
    host: "socketPath" in target ? "localhost" : `127.0.0.1:${target.port}`,
  };
  if (init.bearer !== undefined) headers.authorization = `Bearer ${init.bearer}`;
  if (init.contentType !== undefined) headers["content-type"] = init.contentType;
  else if (init.body !== undefined) headers["content-type"] = "application/json";
  if (payload !== undefined) headers["content-length"] = String(Buffer.byteLength(payload));
  if (init.headers !== undefined) {
    for (const [k, v] of Object.entries(init.headers)) {
      headers[k] = v;
    }
  }
  return new Promise((resolveHttp, reject) => {
    const req = httpRequest({ ...target, path, method: init.method ?? "GET", headers, agent: false }, (res) => {
      const chunks: Buffer[] = [];
      res.on("data", (chunk: Buffer) => chunks.push(chunk));
      res.on("end", () => {
        const rawBytes = Buffer.concat(chunks);
        resolveHttp({
          status: res.statusCode ?? 0,
          headers: res.headers,
          body: rawBytes.toString("utf8"),
          rawBytes,
        });
      });
    });
    req.on("error", reject);
    if (payload !== undefined) req.write(payload);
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

function copyFixtureTree(sourceDir: string, destDir: string): void {
  mkdirSync(destDir, { recursive: true });
  const walk = (src: string, dst: string, relPrefix: string): void => {
    for (const entry of readdirSync(src, { withFileTypes: true })) {
      const srcPath = join(src, entry.name);
      const dstPath = join(dst, entry.name);
      const rel = `${relPrefix}${entry.name}`;
      if (entry.isDirectory()) {
        mkdirSync(dstPath, { recursive: true });
        walk(srcPath, dstPath, `${rel}/`);
      } else if (entry.isFile()) {
        writeFileSync(dstPath, readFileSync(srcPath));
        const mode = rel.startsWith("artifacts/") || rel.startsWith("content/") ? 0o444 : 0o644;
        chmodSync(dstPath, mode);
      }
    }
  };
  walk(sourceDir, destDir, "");
}

function threeProjectGitFixture(prefix: string): {
  home: string;
  workA: string;
  workB: string;
  workC: string;
  alphaId: string;
  betaId: string;
} {
  const home = makeTempDir(`${prefix}-home-`);
  const workA = makeTempDir(`${prefix}-work-a-`);
  const workB = makeTempDir(`${prefix}-work-b-`);
  const workC = makeTempDir(`${prefix}-work-c-`);
  // Initialize workA as a real Git repository to prove zero Git ref auto-injection (CTX-005).
  git(workA, ["init", "--initial-branch=main"]);
  writeFileSync(join(workA, "README.md"), "# alpha\n", "utf8");
  git(workA, ["add", "."]);
  git(workA, ["-c", "user.name=AJ39", "-c", "user.email=aj39@example.invalid", "commit", "-m", "init"]);

  expect(runSorage(["init", "--non-interactive", "--json"], { home }).status).toBe(0);
  const alphaId = okData<{ project: { id: string } }>(
    runSorage(["project", "add", "--name", "Alpha", "--dir", workA, "--json"], { home }),
  ).project.id;
  const betaId = okData<{ project: { id: string } }>(
    runSorage(["project", "add", "--name", "Beta", "--dir", workB, "--json"], { home }),
  ).project.id;
  expect(runSorage(["project", "add", "--name", "Gamma", "--dir", workC, "--json"], { home }).status).toBe(0);
  return { home, workA, workB, workC, alphaId, betaId };
}

interface CompiledMcpSession {
  call<T>(toolName: string, args: Record<string, unknown>): Promise<T>;
  callRaw(toolName: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  readonly stderr: string;
  close(): Promise<void>;
}

async function startCompiledMcp(
  home: string,
  cwd: string,
  extraEnv: Record<string, string>,
): Promise<CompiledMcpSession> {
  const child: ChildProcess = spawn(BINARY, ["mcp"], {
    cwd,
    env: {
      ...process.env,
      SORAGE_HOME: home,
      ...extraEnv,
    },
    stdio: ["pipe", "pipe", "pipe"],
  });

  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  let buf = "";
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    buf += chunk.toString("utf8");
    for (;;) {
      const nl = buf.indexOf("\n");
      if (nl === -1) break;
      const line = buf.slice(0, nl).trim();
      buf = buf.slice(nl + 1);
      if (line.length === 0) continue;
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (typeof parsed.id === "number") {
        const resolver = pending.get(parsed.id);
        if (resolver !== undefined) {
          pending.delete(parsed.id);
          resolver(parsed);
        }
      }
    }
  });

  let nextId = 1;
  const request = (method: string, params: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolveReq, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`compiled MCP ${method} timed out; stderr=${stderr.slice(0, 400)}`));
      }, 20_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolveReq(msg);
      });
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.stdin?.end();
      await new Promise<void>((resolveClose) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolveClose();
        }, 5_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolveClose();
        });
      });
    }
  };
  registerCleanup(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });

  const init = await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "aj39-e2e-mcp", version: "1.0.0" },
  });
  expect(init.result).toBeDefined();
  child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);

  return {
    async callRaw(toolName: string, args: Record<string, unknown>): Promise<Record<string, unknown>> {
      return await request("tools/call", { name: toolName, arguments: args });
    },
    async call<T>(toolName: string, args: Record<string, unknown>): Promise<T> {
      const answer = await request("tools/call", { name: toolName, arguments: args });
      const result = answer.result as {
        isError: boolean;
        content: Array<{ type: string; text: string }>;
        structuredContent: { ok: boolean; data: T };
      };
      expect(result, JSON.stringify(answer)).toBeDefined();
      expect(result.isError, JSON.stringify(result)).toBe(false);
      expect(result.structuredContent.ok).toBe(true);
      expect(result.content).toHaveLength(1);
      return result.structuredContent.data;
    },
    get stderr() {
      return stderr;
    },
    close,
  };
}

describe("AJ-39: Aquarium correlation references (compiled binary)", () => {
  // --- Step 1: CLI explicit --context-ref, Git non-auto-injection, ambient AQUARIUM_CONTEXT, fail-closed exit 2, verbatim reads ---
  it("Step 1: enforces CLI explicit --context-ref, fan-out, zero Git auto-injection, ambient merge/ignore/drop single stderr line, fail-closed exit 2, and verbatim DTOs", () => {
    const f = threeProjectGitFixture("aj39-s1");

    // 1a. Sending and adding a Memo from a real Git repo with NO refs records [] (zero Git auto-injection).
    const plainSend = okData<{ handoffs: Array<{ handoffId: string }> }>(
      runSorage(["send", "--to", "beta", "--title", "Plain git repo send", "--body", "plain", "--json"], {
        home: f.home,
        cwd: f.workA,
      }),
    );
    expect("context_refs" in plainSend).toBe(false);
    expect("context_refs" in (plainSend.handoffs[0] as Record<string, unknown>)).toBe(false);
    const plainHandoffId = plainSend.handoffs[0]?.handoffId as string;
    expect(
      okData<{ context_refs: string[] }>(runSorage(["get", plainHandoffId, "--json"], { home: f.home, cwd: f.workB }))
        .context_refs,
    ).toEqual([]);

    const plainMemo = okData<{ memo: { id: string; context_refs: string[] } }>(
      runSorage(["memo", "add", "--project", "alpha", "--title", "Plain git repo memo", "--body", "plain", "--json"], {
        home: f.home,
        cwd: f.workA,
      }),
    ).memo;
    expect(plainMemo.context_refs).toEqual([]);

    // 1b. Multi-recipient fan-out + explicit --context-ref (including caller-supplied Git anchors & foreign refs) + valid ambient with extra key.
    const validAmbient = JSON.stringify({
      v: 1,
      refs: [REF_GIT_REPO, REF_AMBIENT_A, REF_AMBIENT_B, REF_AMBIENT_A],
      extra: { futureField: "ignored-silently" },
    });
    const fanoutRun = runSorage(
      [
        "send",
        "--to",
        "beta",
        "--to",
        "gamma",
        "--title",
        "Fanout correlated",
        "--body",
        "fanout body",
        "--context-ref",
        REF_FOREIGN,
        "--context-ref",
        REF_GIT_REPO,
        "--context-ref",
        REF_GIT_WORKTREE,
        "--context-ref",
        REF_FOREIGN,
        "--json",
      ],
      { home: f.home, cwd: f.workA, aquariumContext: validAmbient },
    );
    expect(fanoutRun.stderr).toBe("");
    const fanoutData = okData<{ handoffs: Array<{ handoffId: string }> }>(fanoutRun);
    expect(fanoutData.handoffs).toHaveLength(2);
    const expectedMerged = [REF_FOREIGN, REF_GIT_REPO, REF_GIT_WORKTREE, REF_AMBIENT_A, REF_AMBIENT_B];

    for (const [idx, recipientCwd] of [f.workB, f.workC].entries()) {
      const hid = fanoutData.handoffs[idx]?.handoffId as string;
      const got = okData<{ context_refs: string[] }>(
        runSorage(["get", hid, "--json"], { home: f.home, cwd: recipientCwd }),
      );
      expect(got.context_refs).toEqual(expectedMerged);

      const inbox = okData<{ handoffs: Array<{ id: string; context_refs: string[] }> }>(
        runSorage(["inbox", "--json"], { home: f.home, cwd: recipientCwd }),
      );
      expect(inbox.handoffs.find((h) => h.id === hid)?.context_refs).toEqual(expectedMerged);
    }

    const outbox = okData<{ handoffs: Array<{ id: string; context_refs: string[] }> }>(
      runSorage(["outbox", "--json"], { home: f.home, cwd: f.workA }),
    );
    for (const h of fanoutData.handoffs) {
      expect(outbox.handoffs.find((row) => row.id === h.handoffId)?.context_refs).toEqual(expectedMerged);
    }

    // 1c. Memo add with explicit + valid ambient merge & verbatim readback via memo show / memo list.
    const memoMergeRun = runSorage(
      [
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "Correlated memo",
        "--body",
        "memo body",
        "--context-ref",
        REF_FOREIGN,
        "--context-ref",
        REF_GIT_REPO,
        "--context-ref",
        REF_GIT_WORKTREE,
        "--json",
      ],
      { home: f.home, cwd: f.workA, aquariumContext: validAmbient },
    );
    expect(memoMergeRun.stderr).toBe("");
    const corrMemo = okData<{ memo: { id: string; context_refs: string[] } }>(memoMergeRun).memo;
    expect(corrMemo.context_refs).toEqual(expectedMerged);
    expect(
      okData<{ context_refs: string[] }>(
        runSorage(["memo", "show", corrMemo.id, "--json"], { home: f.home, cwd: f.workA }),
      ).context_refs,
    ).toEqual(expectedMerged);
    const memoList = okData<{ items: Array<{ id: string; context_refs: string[] }> }>(
      runSorage(["memo", "list", "--project", "alpha", "--json"], { home: f.home, cwd: f.workA }),
    );
    expect(memoList.items.find((m) => m.id === corrMemo.id)?.context_refs).toEqual(expectedMerged);

    // 1d. Whole-variable ambient ignore cases (>4096B, bad JSON, non-object, wrong v, bad refs):
    // exit 0, zero ambient refs kept, EXACTLY ONE stderr warning line in BOTH --json and human modes, pure stdout JSON.
    const over4096 = `{"v":1,"refs":["aq:podway:run:pad"],"pad":"${"a".repeat(4100)}"}`;
    expect(Buffer.byteLength(over4096, "utf8")).toBeGreaterThan(4096);
    const ignoreCases: Array<{ label: string; envValue: string; reasonFragment: string }> = [
      { label: ">4096B", envValue: over4096, reasonFragment: "exceeds 4096 bytes" },
      { label: "bad JSON", envValue: "{not-valid-json", reasonFragment: "invalid JSON" },
      { label: "non-object", envValue: "[]", reasonFragment: "invalid structure" },
      {
        label: "wrong v",
        envValue: JSON.stringify({ v: 2, refs: [REF_AMBIENT_A] }),
        reasonFragment: "unsupported version",
      },
      {
        label: "bad refs",
        envValue: JSON.stringify({ v: 1, refs: "not-an-array" }),
        reasonFragment: "invalid structure",
      },
    ];

    for (const tc of ignoreCases) {
      // --json mode (sorage send)
      const sendJson = runSorage(
        [
          "send",
          "--to",
          "beta",
          "--title",
          `Ignore ${tc.label} json`,
          "--body",
          "b",
          "--context-ref",
          REF_PODWAY,
          "--json",
        ],
        { home: f.home, cwd: f.workA, aquariumContext: tc.envValue },
      );
      const sendData = okData<{ handoffs: Array<{ handoffId: string }> }>(sendJson);
      const sendErrLines = nonEmptyLines(sendJson.stderr);
      expect(sendErrLines, `send --json ignore ${tc.label}`).toHaveLength(1);
      expect(sendErrLines[0]).toContain(`${WARNING_PREFIX}ignored (${tc.reasonFragment})`);
      expect(
        okData<{ context_refs: string[] }>(
          runSorage(["get", sendData.handoffs[0]?.handoffId as string, "--json"], { home: f.home, cwd: f.workB }),
        ).context_refs,
      ).toEqual([REF_PODWAY]);

      // human mode (sorage memo add)
      const memoHuman = runSorage(
        [
          "memo",
          "add",
          "--project",
          "alpha",
          "--title",
          `Ignore ${tc.label} human`,
          "--body",
          "b",
          "--context-ref",
          REF_PODWAY,
        ],
        { home: f.home, cwd: f.workA, aquariumContext: tc.envValue },
      );
      expect(memoHuman.status, `memo human ignore ${tc.label}`).toBe(0);
      const memoErrLines = nonEmptyLines(memoHuman.stderr);
      expect(memoErrLines, `memo human ignore ${tc.label}`).toHaveLength(1);
      expect(memoErrLines[0]).toContain(`${WARNING_PREFIX}ignored (${tc.reasonFragment})`);
    }

    // 1e. Per-element drop (bad element, >256B, >16 unique overflow, and combined invalid + overflow) -> EXACTLY ONE stderr line!
    const fourteenExplicit = Array.from({ length: 14 }, (_, i) => makeIndexedRef(i + 1));
    const explicitFlags = fourteenExplicit.flatMap((r) => ["--context-ref", r]);
    const dropAndOverflowEnv = JSON.stringify({
      v: 1,
      refs: [
        123,
        "bad-ref",
        OVERSIZED_REF,
        makeIndexedRef(1), // duplicate of explicit -> silent dedup
        makeIndexedRef(15), // fits slot 15
        makeIndexedRef(16), // fits slot 16
        makeIndexedRef(17), // overflow 1
        makeIndexedRef(18), // overflow 2
      ],
    });

    const dropJson = runSorage(
      ["send", "--to", "beta", "--title", "Drop and overflow json", "--body", "b", ...explicitFlags, "--json"],
      { home: f.home, cwd: f.workA, aquariumContext: dropAndOverflowEnv },
    );
    const dropSendId = okData<{ handoffs: Array<{ handoffId: string }> }>(dropJson).handoffs[0]?.handoffId as string;
    const dropJsonErr = nonEmptyLines(dropJson.stderr);
    expect(dropJsonErr).toHaveLength(1);
    expect(dropJsonErr[0]).toBe(`${WARNING_PREFIX}dropped 3 invalid and 2 overflowing reference(s)`);
    expect(
      okData<{ context_refs: string[] }>(runSorage(["get", dropSendId, "--json"], { home: f.home, cwd: f.workB }))
        .context_refs,
    ).toEqual(Array.from({ length: 16 }, (_, i) => makeIndexedRef(i + 1)));

    const dropHuman = runSorage(
      ["memo", "add", "--project", "alpha", "--title", "Drop and overflow human", "--body", "b", ...explicitFlags],
      { home: f.home, cwd: f.workA, aquariumContext: dropAndOverflowEnv },
    );
    expect(dropHuman.status).toBe(0);
    const dropHumanErr = nonEmptyLines(dropHuman.stderr);
    expect(dropHumanErr).toHaveLength(1);
    expect(dropHumanErr[0]).toBe(`${WARNING_PREFIX}dropped 3 invalid and 2 overflowing reference(s)`);

    // 1f. Fail-closed exit 2 with zero side effects on invalid, >256B, or >16 pre-dedup explicit --context-ref flags.
    const beforeHandoffs = okData<{ handoffs: unknown[] }>(
      runSorage(["outbox", "--json"], { home: f.home, cwd: f.workA }),
    ).handoffs.length;
    const beforeMemos = okData<{ items: unknown[] }>(
      runSorage(["memo", "list", "--project", "alpha", "--state", "all", "--json"], { home: f.home, cwd: f.workA }),
    ).items.length;

    const seventeenDupFlags = Array.from({ length: 17 }, () => ["--context-ref", REF_PODWAY]).flat();
    for (const badFlags of [
      ["--context-ref", "not-a-valid-ref"],
      ["--context-ref", ` ${REF_PODWAY}`],
      ["--context-ref", OVERSIZED_REF],
      seventeenDupFlags,
    ]) {
      const badSend = runSorage(
        ["send", "--to", "beta", "--title", "Must fail", "--body", "b", ...badFlags, "--json"],
        { home: f.home, cwd: f.workA },
      );
      expect(badSend.status).toBe(2);

      const badMemo = runSorage(
        ["memo", "add", "--project", "alpha", "--title", "Must fail", "--body", "b", ...badFlags, "--json"],
        { home: f.home, cwd: f.workA },
      );
      expect(badMemo.status).toBe(2);
    }

    expect(
      okData<{ handoffs: unknown[] }>(runSorage(["outbox", "--json"], { home: f.home, cwd: f.workA })).handoffs.length,
    ).toBe(beforeHandoffs);
    expect(
      okData<{ items: unknown[] }>(
        runSorage(["memo", "list", "--project", "alpha", "--state", "all", "--json"], { home: f.home, cwd: f.workA }),
      ).items.length,
    ).toBe(beforeMemos);
  });

  // --- Step 2: D11 identity, digest, and replay invariance ---
  it("Step 2: preserves D11 replay invariance on keyed send & memo add (including --replay-only), identical SHA-256 digests, event exclusion, and legacy Memo receipt normalization", () => {
    const f = threeProjectGitFixture("aj39-s2");
    const sharedBody = "Identical D11 payload content\n";

    // 2a. Keyed send + replay with altered, reordered, and empty context_refs (+ --replay-only ignoring malformed AQUARIUM_CONTEXT).
    const sendKey = randomUUID();
    const firstSend = okData<{ dispatchGroupId: string; replayed: boolean; handoffs: Array<{ handoffId: string }> }>(
      runSorage(
        [
          "send",
          "--to",
          "beta",
          "--title",
          "D11 keyed send",
          "--body",
          sharedBody,
          "--idempotency-key",
          sendKey,
          "--context-ref",
          REF_FOREIGN,
          "--context-ref",
          REF_GIT_REPO,
          "--json",
        ],
        { home: f.home, cwd: f.workA },
      ),
    );
    expect(firstSend.replayed).toBe(false);
    const sendId = firstSend.handoffs[0]?.handoffId as string;
    const firstView = okData<{ context_refs: string[]; currentArtifact: { sha256: string } }>(
      runSorage(["get", sendId, "--json"], { home: f.home, cwd: f.workB }),
    );
    expect(firstView.context_refs).toEqual([REF_FOREIGN, REF_GIT_REPO]);

    // Compare Artifact SHA-256 against an identical send WITHOUT context_refs.
    const noRefSend = okData<{ handoffs: Array<{ handoffId: string }> }>(
      runSorage(["send", "--to", "beta", "--title", "D11 no-ref send", "--body", sharedBody, "--json"], {
        home: f.home,
        cwd: f.workA,
      }),
    );
    const noRefView = okData<{ currentArtifact: { sha256: string } }>(
      runSorage(["get", noRefSend.handoffs[0]?.handoffId as string, "--json"], { home: f.home, cwd: f.workB }),
    );
    expect(firstView.currentArtifact.sha256).toBe(noRefView.currentArtifact.sha256);

    for (const variant of [
      ["--context-ref", REF_ALT],
      ["--context-ref", REF_GIT_REPO, "--context-ref", REF_FOREIGN],
      [],
    ]) {
      const replayExec = okData<{ dispatchGroupId: string; replayed: boolean; handoffs: Array<{ handoffId: string }> }>(
        runSorage(
          [
            "send",
            "--to",
            "beta",
            "--title",
            "D11 keyed send",
            "--body",
            sharedBody,
            "--idempotency-key",
            sendKey,
            ...variant,
            "--json",
          ],
          { home: f.home, cwd: f.workA },
        ),
      );
      expect(replayExec.replayed).toBe(true);
      expect(replayExec.dispatchGroupId).toBe(firstSend.dispatchGroupId);
      expect(replayExec.handoffs).toEqual(firstSend.handoffs);
      expect("context_refs" in replayExec).toBe(false);

      // --replay-only MUST also succeed and MUST NOT read malformed AQUARIUM_CONTEXT or emit warnings.
      const replayOnlyRun = runSorage(
        [
          "send",
          "--to",
          "beta",
          "--title",
          "D11 keyed send",
          "--body",
          sharedBody,
          "--idempotency-key",
          sendKey,
          "--replay-only",
          ...variant,
          "--json",
        ],
        { home: f.home, cwd: f.workA, aquariumContext: "{malformed-must-not-warn" },
      );
      expect(replayOnlyRun.stderr).toBe("");
      const replayOnly = okData<{ replayed: boolean; handoffs: Array<{ handoffId: string }> }>(replayOnlyRun);
      expect(replayOnly.replayed).toBe(true);
      expect(replayOnly.handoffs).toEqual(firstSend.handoffs);
    }

    expect(
      okData<{ context_refs: string[] }>(runSorage(["get", sendId, "--json"], { home: f.home, cwd: f.workB }))
        .context_refs,
    ).toEqual([REF_FOREIGN, REF_GIT_REPO]);

    // 2b. Keyed memo add + replay (execute & --replay-only) with altered/reordered/empty context_refs.
    const memoKey = randomUUID();
    const firstMemo = okData<{ replayed: boolean; memo: { id: string; context_refs: string[] } }>(
      runSorage(
        [
          "memo",
          "add",
          "--project",
          "alpha",
          "--title",
          "D11 keyed memo",
          "--body",
          sharedBody,
          "--idempotency-key",
          memoKey,
          "--context-ref",
          REF_FOREIGN,
          "--context-ref",
          REF_MULGAE,
          "--json",
        ],
        { home: f.home, cwd: f.workA },
      ),
    );
    expect(firstMemo.replayed).toBe(false);
    expect(firstMemo.memo.context_refs).toEqual([REF_FOREIGN, REF_MULGAE]);

    const noRefMemo = okData<{ memo: { id: string } }>(
      runSorage(["memo", "add", "--project", "alpha", "--title", "D11 no-ref memo", "--body", sharedBody, "--json"], {
        home: f.home,
        cwd: f.workA,
      }),
    ).memo;

    for (const variant of [
      ["--context-ref", REF_ALT],
      ["--context-ref", REF_MULGAE, "--context-ref", REF_FOREIGN],
      [],
    ]) {
      const replayMemoExec = okData<{ replayed: boolean; memo: { id: string; context_refs: string[] } }>(
        runSorage(
          [
            "memo",
            "add",
            "--project",
            "alpha",
            "--title",
            "D11 keyed memo",
            "--body",
            sharedBody,
            "--idempotency-key",
            memoKey,
            ...variant,
            "--json",
          ],
          { home: f.home, cwd: f.workA },
        ),
      );
      expect(replayMemoExec.replayed).toBe(true);
      expect(replayMemoExec.memo.id).toBe(firstMemo.memo.id);
      expect(replayMemoExec.memo.context_refs).toEqual([REF_FOREIGN, REF_MULGAE]);

      const replayMemoOnlyRun = runSorage(
        [
          "memo",
          "add",
          "--project",
          "alpha",
          "--title",
          "D11 keyed memo",
          "--body",
          sharedBody,
          "--idempotency-key",
          memoKey,
          "--replay-only",
          ...variant,
          "--json",
        ],
        { home: f.home, cwd: f.workA, aquariumContext: "{malformed-must-not-warn" },
      );
      expect(replayMemoOnlyRun.stderr).toBe("");
      const replayMemoOnly = okData<{ replayed: boolean; memo: { id: string; context_refs: string[] } }>(
        replayMemoOnlyRun,
      );
      expect(replayMemoOnly.replayed).toBe(true);
      expect(replayMemoOnly.memo.id).toBe(firstMemo.memo.id);
      expect(replayMemoOnly.memo.context_refs).toEqual([REF_FOREIGN, REF_MULGAE]);
    }

    // 2c. Verify identical Memo content_records.sha256, absence from SQLite events & snapshots/events.jsonl,
    // and legacy pre-M14 Memo receipt lacking context_refs normalizing to [].
    expect(runSorage(["backup", "run", "--as-user", "--json"], { home: f.home }).status).toBe(0);
    const eventsJsonl = readFileSync(join(f.home, "vault", "snapshots", "events.jsonl"), "utf8");
    for (const ref of [REF_FOREIGN, REF_GIT_REPO, REF_MULGAE, REF_ALT, "context_refs"]) {
      expect(eventsJsonl).not.toContain(ref);
    }

    const legacyKey = randomUUID();
    const legacyMemo = okData<{ memo: { id: string } }>(
      runSorage(
        [
          "memo",
          "add",
          "--project",
          "alpha",
          "--title",
          "Legacy receipt memo",
          "--body",
          "legacy",
          "--idempotency-key",
          legacyKey,
          "--json",
        ],
        { home: f.home, cwd: f.workA },
      ),
    ).memo;

    const db = new DatabaseSync(join(f.home, "state", "sorage.sqlite3"));
    try {
      const shaRow = (id: string) =>
        (
          db
            .prepare(
              "SELECT cr.sha256 FROM project_memos m JOIN content_records cr ON cr.id = m.content_record_id WHERE m.id = ?",
            )
            .get(id) as { sha256: string }
        ).sha256;
      expect(shaRow(firstMemo.memo.id)).toBe(shaRow(noRefMemo.id));

      const eventMetas = (db.prepare("SELECT metadata_json FROM events").all() as Array<{ metadata_json: string }>).map(
        (r) => r.metadata_json,
      );
      for (const meta of eventMetas) {
        expect(meta).not.toContain(REF_FOREIGN);
        expect(meta).not.toContain(REF_GIT_REPO);
        expect(meta).not.toContain("context_refs");
      }

      // Simulate an unexpired pre-M14 Memo receipt whose response_json omits `context_refs`.
      const receiptRow = db
        .prepare("SELECT scope, response_json FROM idempotency_keys WHERE key = ?")
        .get(legacyKey) as { scope: string; response_json: string };
      expect(receiptRow).toBeDefined();
      const parsedReceipt = JSON.parse(receiptRow.response_json) as { memo: Record<string, unknown> };
      delete parsedReceipt.memo.context_refs;
      db.prepare("UPDATE idempotency_keys SET response_json = ? WHERE key = ? AND scope = ?").run(
        JSON.stringify(parsedReceipt),
        legacyKey,
        receiptRow.scope,
      );
    } finally {
      db.close();
    }

    const legacyReplayed = okData<{ replayed: boolean; memo: { id: string; context_refs: string[] } }>(
      runSorage(
        [
          "memo",
          "add",
          "--project",
          "alpha",
          "--title",
          "Legacy receipt memo",
          "--body",
          "legacy",
          "--idempotency-key",
          legacyKey,
          "--replay-only",
          "--json",
        ],
        { home: f.home, cwd: f.workA },
      ),
    );
    expect(legacyReplayed.replayed).toBe(true);
    expect(legacyReplayed.memo.id).toBe(legacyMemo.id);
    expect(legacyReplayed.memo.context_refs).toEqual([]);
  });

  // --- Step 3: Compiled `sorage mcp` stripping AQUARIUM_CONTEXT, explicit persistence, verbatim readback, -32602 pre-spawn ---
  it("Step 3: compiled sorage mcp strips AQUARIUM_CONTEXT from children, persists explicit context_refs, reads back verbatim, and refuses invalid with -32602 without spawning", async () => {
    const f = threeProjectGitFixture("aj39-s3");
    const mcp = await startCompiledMcp(f.home, f.workA, {
      AQUARIUM_CONTEXT: JSON.stringify({ v: 1, refs: [REF_AMBIENT_MCP] }),
    });

    try {
      // 3a. Without context_refs -> records [] despite valid AQUARIUM_CONTEXT in MCP server env.
      const plainSend = await mcp.call<{ handoffs: Array<{ handoffId: string }> }>("handoff_send", {
        to: ["beta"],
        title: "MCP plain",
        body: "plain",
        cwd: f.workA,
      });
      const plainHid = plainSend.handoffs[0]?.handoffId as string;
      expect(
        (await mcp.call<{ context_refs: string[] }>("handoff_get", { handoffId: plainHid, cwd: f.workB })).context_refs,
      ).toEqual([]);

      const plainMemo = await mcp.call<{ memo: { id: string; context_refs: string[] } }>("memo_add", {
        title: "MCP plain memo",
        body: "plain",
        project: "alpha",
        cwd: f.workA,
      });
      expect(plainMemo.memo.context_refs).toEqual([]);

      // 3b. With explicit context_refs -> persists verbatim and reads back across all Handoff and Memo read tools.
      const explicitRefs = [REF_FOREIGN, REF_GIT_REPO, REF_GIT_WORKTREE];
      const corrSend = await mcp.call<{ handoffs: Array<{ handoffId: string }> }>("handoff_send", {
        to: ["beta"],
        title: "MCP correlated",
        body: "correlated",
        context_refs: [...explicitRefs, REF_FOREIGN],
        cwd: f.workA,
      });
      const corrHid = corrSend.handoffs[0]?.handoffId as string;

      expect(
        (await mcp.call<{ context_refs: string[] }>("handoff_get", { handoffId: corrHid, cwd: f.workB })).context_refs,
      ).toEqual(explicitRefs);
      const inbox = await mcp.call<{ handoffs: Array<{ id: string; context_refs: string[] }> }>("handoff_inbox", {
        cwd: f.workB,
      });
      expect(inbox.handoffs.find((h) => h.id === corrHid)?.context_refs).toEqual(explicitRefs);
      const outbox = await mcp.call<{ handoffs: Array<{ id: string; context_refs: string[] }> }>("handoff_outbox", {
        cwd: f.workA,
      });
      expect(outbox.handoffs.find((h) => h.id === corrHid)?.context_refs).toEqual(explicitRefs);

      const corrMemo = await mcp.call<{ memo: { id: string; context_refs: string[] } }>("memo_add", {
        title: "MCP correlated memo",
        body: "correlated",
        project: "alpha",
        context_refs: [...explicitRefs, REF_GIT_REPO],
        cwd: f.workA,
      });
      expect(corrMemo.memo.context_refs).toEqual(explicitRefs);
      expect(
        (await mcp.call<{ context_refs: string[] }>("memo_show", { memoId: corrMemo.memo.id, cwd: f.workA }))
          .context_refs,
      ).toEqual(explicitRefs);
      const memoList = await mcp.call<{ items: Array<{ id: string; context_refs: string[] }> }>("memo_list", {
        project: "alpha",
        cwd: f.workA,
      });
      expect(memoList.items.find((m) => m.id === corrMemo.memo.id)?.context_refs).toEqual(explicitRefs);

      // 3c. Malformed, >256B, >16 pre-dedup, non-array, non-string -> JSON-RPC -32602 with zero child spawn (state & log untouched).
      const stateBefore = storageProof(join(f.home, "state"));
      const logBefore = storageProof(join(f.home, "logs"));
      const seventeenDups = Array.from({ length: 17 }, () => REF_FOREIGN);

      for (const bad of ["not-an-array", [42], ["bad-ref"], [OVERSIZED_REF], seventeenDups]) {
        const badSend = await mcp.callRaw("handoff_send", {
          to: ["beta"],
          title: "Bad MCP send",
          body: "b",
          context_refs: bad,
          cwd: f.workA,
        });
        expect((badSend.error as { code?: number } | undefined)?.code).toBe(-32602);

        const badMemo = await mcp.callRaw("memo_add", {
          title: "Bad MCP memo",
          body: "b",
          project: "alpha",
          context_refs: bad,
          cwd: f.workA,
        });
        expect((badMemo.error as { code?: number } | undefined)?.code).toBe(-32602);
      }

      expect(storageProof(join(f.home, "state"))).toEqual(stateBefore);
      expect(storageProof(join(f.home, "logs"))).toEqual(logBefore);
      expect(mcp.stderr).not.toContain("AQUARIUM_CONTEXT");
    } finally {
      await mcp.close();
    }
  }, 45_000);

  // --- Step 4: Compiled daemon started with AQUARIUM_CONTEXT, UDS & loopback explicit carriers, audit-only header, D11 HTTP replay, R3-09, describe & operations ---
  it("Step 4: compiled daemon strips AQUARIUM_CONTEXT, persists explicit HTTP carriers only, keeps Aquarium-Context audit-only in logs, preserves D11 HTTP replay, and matches describe/OpenAPI/operations digests", async () => {
    const home = shortTempHome("sr39-d-");
    const workA = shortTempHome("sr39-wa-");
    const workB = shortTempHome("sr39-wb-");
    const port = await freePort();

    expect(
      runSorage(["init", "--vault", join(home, "vault"), "--port", String(port), "--non-interactive", "--json"], {
        home,
      }).status,
    ).toBe(0);
    expect(runSorage(["config", "set", "logging.level", "info", "--as-user", "--json"], { home }).status).toBe(0);

    const alphaId = okData<{ project: { id: string } }>(
      runSorage(["project", "add", "--name", "Alpha", "--dir", workA, "--json"], { home }),
    ).project.id;
    expect(runSorage(["project", "add", "--name", "Beta", "--dir", workB, "--json"], { home }).status).toBe(0);

    const apiToken = readFileSync(join(home, "state", "api-token"), "utf8").trim();

    // Start the compiled daemon with valid AQUARIUM_CONTEXT in its startup environment.
    registerCleanup(() => {
      runSorage(["daemon", "stop"], { home });
    });
    const started = runSorage(["daemon", "start", "--json"], {
      home,
      aquariumContext: JSON.stringify({ v: 1, refs: [REF_AMBIENT_DAEMON] }),
    });
    expect(started.status, started.stderr).toBe(0);

    const daemonRecord = JSON.parse(readFileSync(join(home, "run", "daemon.json"), "utf8")) as {
      socketPath: string;
      port: number;
    };
    const uds = { socketPath: daemonRecord.socketPath };
    const loopback = { host: "127.0.0.1", port: daemonRecord.port };

    // 4a. GET /aquarium/v1/describe & GET /aquarium/v1/operations exact capabilities, digests, and counts.
    const descRes = await sendHttp(uds, "/aquarium/v1/describe");
    expect(descRes.status).toBe(200);
    const describeDoc = JSON.parse(descRes.body) as {
      capabilities: string[];
      api: Array<{ digest: string }>;
    };
    expect(describeDoc.capabilities).toEqual(["handoffs", "memos", "channels.read", "context_refs"]);
    const trackedOpenApiRaw = readFileSync(TRACKED_OPENAPI_PATH);
    const trackedOpenApiDigest = `sha256:${createHash("sha256").update(trackedOpenApiRaw).digest("hex")}`;
    expect(trackedOpenApiDigest).toBe(EXPECTED_OPENAPI_DIGEST);
    expect(describeDoc.api[0]?.digest).toBe(EXPECTED_OPENAPI_DIGEST);

    const openApiDoc = JSON.parse(trackedOpenApiRaw.toString("utf8")) as {
      paths: Record<string, { get?: { parameters?: Array<{ name: string }> } }>;
      components: {
        schemas: Record<
          string,
          { properties?: Record<string, { "x-aquarium-sensitivity"?: string; description?: string }> }
        >;
      };
    };
    for (const schemaName of ["HandoffView", "MemoDetail", "MemoSummary"]) {
      const prop = openApiDoc.components.schemas[schemaName]?.properties?.context_refs;
      expect(prop?.["x-aquarium-sensitivity"], schemaName).toBe("remote_safe");
      expect(prop?.description, schemaName).toContain("R3-09");
    }
    for (const listPath of ["/handoffs", "/memos"]) {
      const names = (openApiDoc.paths[listPath]?.get?.parameters ?? []).map((p) => p.name);
      expect(names).not.toContain("context_ref");
    }

    const opsRes = await sendHttp(uds, "/aquarium/v1/operations");
    expect(opsRes.status).toBe(200);
    expect(createHash("sha256").update(opsRes.rawBytes).digest("hex")).toBe(EXPECTED_OPERATIONS_SHA256);
    const opsDoc = JSON.parse(opsRes.body) as { operations: unknown[]; errors: unknown[] };
    expect(opsDoc.operations).toHaveLength(74);
    expect(opsDoc.errors).toHaveLength(76);

    // 4b. Over UDS (client) AND loopback (api-token): POST /api/v1/memos JSON & multipart meta.context_refs + D11 replay + 422.
    const seventeenDups = Array.from({ length: 17 }, () => REF_FOREIGN);
    for (const mode of ["uds", "loopback"] as const) {
      const target = mode === "uds" ? uds : loopback;
      const bearer = mode === "loopback" ? apiToken : undefined;

      // Without context_refs + Aquarium-Context header -> [] persisted (neither env AQUARIUM_CONTEXT nor header leaks).
      const headerOnlyMemo = await sendHttp(target, "/api/v1/memos", {
        method: "POST",
        bearer,
        headers: { "aquarium-context": REF_HEADER_AUDIT },
        body: { projectId: alphaId, title: `Header only ${mode}`, body: "plain" },
      });
      expect(headerOnlyMemo.status).toBe(200);
      expect((JSON.parse(headerOnlyMemo.body).data as { memo: { context_refs: string[] } }).memo.context_refs).toEqual(
        [],
      );

      // JSON explicit context_refs + Aquarium-Context header + D11 keyed replay.
      const memoKey = randomUUID();
      const jsonMemo = await sendHttp(target, "/api/v1/memos", {
        method: "POST",
        bearer,
        headers: { "idempotency-key": memoKey, "aquarium-context": REF_HEADER_AUDIT },
        body: {
          projectId: alphaId,
          title: `JSON memo ${mode}`,
          body: "memo body",
          context_refs: [REF_FOREIGN, REF_GIT_REPO, REF_FOREIGN],
        },
      });
      expect(jsonMemo.status).toBe(200);
      const jsonMemoData = JSON.parse(jsonMemo.body).data as {
        replayed: boolean;
        memo: { id: string; context_refs: string[] };
      };
      expect(jsonMemoData.replayed).toBe(false);
      expect(jsonMemoData.memo.context_refs).toEqual([REF_FOREIGN, REF_GIT_REPO]);

      // Keyed replay with altered, reordered, and empty context_refs.
      for (const altered of [[REF_ALT], [REF_GIT_REPO, REF_FOREIGN], []]) {
        const replayRes = await sendHttp(target, "/api/v1/memos", {
          method: "POST",
          bearer,
          headers: { "idempotency-key": memoKey },
          body: {
            projectId: alphaId,
            title: `JSON memo ${mode}`,
            body: "memo body",
            context_refs: altered,
          },
        });
        expect(replayRes.status).toBe(200);
        const replayData = JSON.parse(replayRes.body).data as {
          replayed: boolean;
          memo: { id: string; context_refs: string[] };
        };
        expect(replayData.replayed).toBe(true);
        expect(replayData.memo.id).toBe(jsonMemoData.memo.id);
        expect(replayData.memo.context_refs).toEqual([REF_FOREIGN, REF_GIT_REPO]);
      }

      // Multipart meta.context_refs.
      const boundary = `----AJ39Memo${mode}`;
      const mpBody = buildMultipart(boundary, [
        {
          name: "meta",
          contentType: "application/json",
          value: JSON.stringify({
            projectId: alphaId,
            title: `Multipart memo ${mode}`,
            context_refs: [REF_FOREIGN, REF_GIT_WORKTREE],
          }),
        },
        { name: "body", contentType: "text/plain", value: "multipart text" },
      ]);
      const mpRes = await sendHttp(target, "/api/v1/memos", {
        method: "POST",
        bearer,
        contentType: `multipart/form-data; boundary=${boundary}`,
        headers: { "aquarium-context": REF_HEADER_AUDIT },
        rawBody: mpBody,
      });
      expect(mpRes.status).toBe(200);
      expect((JSON.parse(mpRes.body).data as { memo: { context_refs: string[] } }).memo.context_refs).toEqual([
        REF_FOREIGN,
        REF_GIT_WORKTREE,
      ]);

      // Invalid JSON & multipart context_refs -> 422 MEMO_INVALID_INPUT.
      for (const bad of ["bad", [123], ["invalid-ref"], [OVERSIZED_REF], seventeenDups]) {
        const badJson = await sendHttp(target, "/api/v1/memos", {
          method: "POST",
          bearer,
          body: { projectId: alphaId, title: "Bad", body: "b", context_refs: bad },
        });
        expect(badJson.status).toBe(422);
        expect((JSON.parse(badJson.body).error as { code: string }).code).toBe("MEMO_INVALID_INPUT");
      }

      const badMp = await sendHttp(target, "/api/v1/memos", {
        method: "POST",
        bearer,
        contentType: `multipart/form-data; boundary=${boundary}`,
        rawBody: buildMultipart(boundary, [
          {
            name: "meta",
            contentType: "application/json",
            value: JSON.stringify({ projectId: alphaId, title: "Bad mp", context_refs: ["invalid-ref"] }),
          },
          { name: "body", contentType: "text/plain", value: "b" },
        ]),
      });
      expect(badMp.status).toBe(422);
      expect((JSON.parse(badMp.body).error as { code: string }).code).toBe("MEMO_INVALID_INPUT");
    }

    // 4c. Loopback local_only POST /api/v1/handoffs/import-path JSON & POST /api/v1/handoffs/upload multipart.
    const importFile = join(workA, "aj39-import.md");
    writeFileSync(importFile, "# AJ-39 Import\n", "utf8");

    // UDS client context refuses local_only import-path and upload with 403 FORBIDDEN_ACTOR.
    const udsRefused = await sendHttp(uds, "/api/v1/handoffs/import-path", {
      method: "POST",
      body: { to: ["beta"], title: "Refused", path: importFile, senderPath: workA, as: "alpha" },
    });
    expect(udsRefused.status).toBe(403);
    expect((JSON.parse(udsRefused.body).error as { code: string }).code).toBe("FORBIDDEN_ACTOR");

    // Loopback import-path with explicit refs + Aquarium-Context header + D11 replay + 422.
    const importKey = randomUUID();
    const impCreated = await sendHttp(loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      headers: { "idempotency-key": importKey, "aquarium-context": REF_HEADER_AUDIT },
      body: {
        to: ["beta"],
        title: "Loopback import refs",
        path: importFile,
        senderPath: workA,
        as: "alpha",
        context_refs: [REF_FOREIGN, REF_GIT_REPO, REF_FOREIGN],
      },
    });
    expect(impCreated.status).toBe(201);
    const impData = JSON.parse(impCreated.body).data as {
      replayed: boolean;
      handoffs: Array<{ handoffId: string }>;
    };
    const impHandoffId = impData.handoffs[0]?.handoffId as string;

    const impDetail = await sendHttp(uds, `/api/v1/handoffs/${impHandoffId}?asUser=true`);
    expect(impDetail.status).toBe(200);
    expect((JSON.parse(impDetail.body).data as { context_refs: string[] }).context_refs).toEqual([
      REF_FOREIGN,
      REF_GIT_REPO,
    ]);

    for (const altered of [[REF_ALT], [REF_GIT_REPO, REF_FOREIGN], []]) {
      const impReplay = await sendHttp(loopback, "/api/v1/handoffs/import-path", {
        method: "POST",
        bearer: apiToken,
        headers: { "idempotency-key": importKey },
        body: {
          to: ["beta"],
          title: "Loopback import refs",
          path: importFile,
          senderPath: workA,
          as: "alpha",
          context_refs: altered,
        },
      });
      expect(impReplay.status).toBe(201);
      const impReplayData = JSON.parse(impReplay.body).data as {
        replayed: boolean;
        handoffs: Array<{ handoffId: string }>;
      };
      expect(impReplayData.replayed).toBe(true);
      expect(impReplayData.handoffs).toEqual(impData.handoffs);
    }
    expect(
      (
        JSON.parse((await sendHttp(uds, `/api/v1/handoffs/${impHandoffId}?asUser=true`)).body).data as {
          context_refs: string[];
        }
      ).context_refs,
    ).toEqual([REF_FOREIGN, REF_GIT_REPO]);

    const badImp = await sendHttp(loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: apiToken,
      body: {
        to: ["beta"],
        title: "Bad import",
        path: importFile,
        senderPath: workA,
        as: "alpha",
        context_refs: ["bad-ref"],
      },
    });
    expect(badImp.status).toBe(422);
    expect((JSON.parse(badImp.body).error as { code: string }).code).toBe("HANDOFF_INVALID_INPUT");

    // Loopback upload multipart JSON-array context_refs + Aquarium-Context header + 422.
    const upBoundary = "----AJ39Upload";
    const upCreated = await sendHttp(loopback, "/api/v1/handoffs/upload", {
      method: "POST",
      bearer: apiToken,
      contentType: `multipart/form-data; boundary=${upBoundary}`,
      headers: { "aquarium-context": REF_HEADER_AUDIT },
      rawBody: buildMultipart(upBoundary, [
        { name: "to", value: "beta" },
        { name: "title", value: "Loopback upload refs" },
        { name: "context_refs", value: JSON.stringify([REF_FOREIGN, REF_GIT_WORKTREE]) },
        { name: "file", filename: "up.md", contentType: "text/markdown", value: "# Upload\n" },
      ]),
    });
    expect(upCreated.status).toBe(201);
    const upHandoffId = (JSON.parse(upCreated.body).data as { handoffs: Array<{ handoffId: string }> }).handoffs[0]
      ?.handoffId as string;

    const badUp = await sendHttp(loopback, "/api/v1/handoffs/upload", {
      method: "POST",
      bearer: apiToken,
      contentType: `multipart/form-data; boundary=${upBoundary}`,
      rawBody: buildMultipart(upBoundary, [
        { name: "to", value: "beta" },
        { name: "title", value: "Bad upload" },
        { name: "context_refs", value: "{not-json" },
        { name: "body", value: "inline" },
      ]),
    });
    expect(badUp.status).toBe(422);
    expect((JSON.parse(badUp.body).error as { code: string }).code).toBe("HANDOFF_INVALID_INPUT");

    // 4d. R3-09 verbatim list/detail DTOs (no prefix filter; unknown ?context_ref= does not filter).
    const handoffList = await sendHttp(uds, "/api/v1/handoffs?asUser=true&context_ref=aq:nonexistent:x:y");
    expect(handoffList.status).toBe(200);
    const listedHandoffs = (
      JSON.parse(handoffList.body).data as { handoffs: Array<{ id: string; context_refs: string[] }> }
    ).handoffs;
    expect(listedHandoffs.find((h) => h.id === impHandoffId)?.context_refs).toEqual([REF_FOREIGN, REF_GIT_REPO]);
    expect(listedHandoffs.find((h) => h.id === upHandoffId)?.context_refs).toEqual([REF_FOREIGN, REF_GIT_WORKTREE]);

    // 4e. Verify Aquarium-Context header logged in logs/sorage.log (SVC-009), and daemon env AQUARIUM_CONTEXT never leaked.
    const logText = readFileSync(join(home, "logs", "sorage.log"), "utf8");
    expect(logText).toContain(REF_HEADER_AUDIT);
    expect(logText).not.toContain(REF_AMBIENT_DAEMON);

    const stopped = runSorage(["daemon", "stop", "--json"], { home });
    expect(stopped.status, stopped.stderr).toBe(0);
  });

  // --- Step 5: Schema 17 -> 18 in-place upgrade, Format 6 with redactWorkspacePaths: true, Format 1-5 legacy restore ---
  it("Step 5: upgrades Schema 17 -> 18 in place, round-trips Format 6 with redactWorkspacePaths: true preserving context_refs unredacted, and restores Format 1-5 fixtures defaulting to []", () => {
    // 5a. Build an isolated Schema 17 installation with pre-M14 Handoff and Memo rows.
    const home = makeTempDir("aj39-s5-v17-");
    const workA = realpathSync.native(makeTempDir("aj39-s5-wa-"));
    const workB = realpathSync.native(makeTempDir("aj39-s5-wb-"));
    expect(runSorage(["init", "--non-interactive", "--json"], { home }).status).toBe(0);

    const vaultPath = join(home, "vault");
    const installId = (
      JSON.parse(readFileSync(join(vaultPath, ".sorage-vault.json"), "utf8")) as { installationId: string }
    ).installationId;
    const dbPath = join(home, "state", "sorage.sqlite3");
    for (const suffix of ["", "-wal", "-shm"]) {
      rmSync(`${dbPath}${suffix}`, { force: true });
    }

    const now = "2026-12-20T10:00:00.000Z";
    const alphaId = "11111111-1111-4111-8111-111111111111";
    const betaId = "22222222-2222-4222-8222-222222222222";
    const preHandoffId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const preArtifactId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
    const preArtContentId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
    const preMemoId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const preMemoContentId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";

    const fullPlan = productionMigrationPlan();
    const v17Db = new DatabaseSync(dbPath);
    try {
      v17Db.exec("PRAGMA journal_mode = WAL");
      v17Db.exec("PRAGMA foreign_keys = ON");
      migrate(
        v17Db as unknown as SorageSqlite,
        fullPlan.migrations.filter((m) => m.version <= 17),
        () => now,
        { databasePath: dbPath, rebuilds: fullPlan.rebuilds.filter((m) => m.version <= 17) },
      );
      v17Db
        .prepare("INSERT INTO installation (id, installation_id, schema_version, created_at) VALUES (1, ?, 1, ?)")
        .run(installId, now);
      v17Db
        .prepare(
          "INSERT INTO projects (id, slug, display_name, description, status, created_at, updated_at) VALUES (?, ?, ?, NULL, 'active', ?, ?)",
        )
        .run(alphaId, "alpha", "Alpha", now, now);
      v17Db
        .prepare(
          "INSERT INTO projects (id, slug, display_name, description, status, created_at, updated_at) VALUES (?, ?, ?, NULL, 'active', ?, ?)",
        )
        .run(betaId, "beta", "Beta", now, now);
      v17Db
        .prepare(
          "INSERT INTO project_bindings (id, project_id, installation_id, binding_kind, directory, created_at, updated_at) VALUES (?, ?, ?, 'directory', ?, ?, ?)",
        )
        .run(randomUUID(), alphaId, installId, workA, now, now);
      v17Db
        .prepare(
          "INSERT INTO project_bindings (id, project_id, installation_id, binding_kind, directory, created_at, updated_at) VALUES (?, ?, ?, 'directory', ?, ?, ?)",
        )
        .run(randomUUID(), betaId, installId, workB, now, now);

      v17Db.exec("BEGIN");
      v17Db.exec("PRAGMA defer_foreign_keys = ON");
      v17Db
        .prepare(
          "INSERT INTO content_records (id, inline_text, storage_key, size_bytes, sha256, materialized, created_at) VALUES (?, ?, NULL, ?, ?, 1, ?)",
        )
        .run(
          preArtContentId,
          "pre-m14 handoff",
          Buffer.byteLength("pre-m14 handoff", "utf8"),
          createHash("sha256").update("pre-m14 handoff").digest("hex"),
          now,
        );
      v17Db
        .prepare(
          `INSERT INTO handoffs (id, title, sender_kind, sender_project_id, recipient_project_id, current_artifact_id, revision, row_version, review_state,
             consecutive_no_change_resolutions, pinned, read_status, processing_status, created_at, updated_at)
           VALUES (?, 'Pre-M14 Handoff', 'registered_project', ?, ?, ?, 1, 1, 'awaiting_recipient', 0, 0, 'unconfirmed', 'not_started', ?, ?)`,
        )
        .run(preHandoffId, alphaId, betaId, preArtifactId, now, now);
      v17Db
        .prepare(
          "INSERT INTO artifacts (id, handoff_id, original_name, stored_name, mime_type, imported_from_path, created_at, content_record_id) VALUES (?, ?, 'pre.md', 'pre.md', 'text/markdown', NULL, ?, ?)",
        )
        .run(preArtifactId, preHandoffId, now, preArtContentId);
      v17Db.exec("COMMIT");

      v17Db
        .prepare(
          "INSERT INTO content_records (id, inline_text, storage_key, size_bytes, sha256, materialized, created_at) VALUES (?, ?, NULL, ?, ?, 1, ?)",
        )
        .run(
          preMemoContentId,
          "pre-m14 memo",
          Buffer.byteLength("pre-m14 memo", "utf8"),
          createHash("sha256").update("pre-m14 memo").digest("hex"),
          now,
        );
      v17Db
        .prepare(
          `INSERT INTO project_memos (id, project_id, title, content_record_id, state, row_version, created_at, updated_at, created_by, updated_by, closed_at, closed_by)
           VALUES (?, ?, 'Pre-M14 Memo', ?, 'open', 1, ?, ?, '{"kind":"user","id":null}', '{"kind":"user","id":null}', NULL, NULL)`,
        )
        .run(preMemoId, alphaId, preMemoContentId, now, now);
      v17Db
        .prepare(
          `INSERT INTO events (id, handoff_id, memo_id, event_type, actor_kind, actor_id, row_version, metadata_json, created_at)
           VALUES (?, NULL, ?, 'MEMO_CREATED', 'user', NULL, 1, ?, ?)`,
        )
        .run(
          randomUUID(),
          preMemoId,
          JSON.stringify({ projectId: alphaId, memoId: preMemoId, rowVersion: 1, toState: "open" }),
          now,
        );
      v17Db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
    } finally {
      v17Db.close();
    }

    // Preflight detects Schema 17 -> upgrade_required (exit 78).
    const preflightBefore = runSorage(["preflight", "--json"], { home });
    expect(preflightBefore.status).toBe(78);
    expect(envelopeOf(preflightBefore)).toMatchObject({
      ok: true,
      data: { status: "upgrade_required" },
    });

    // Enable redactWorkspacePaths: true and run backup -> upgrades in-place to Schema 18.
    expect(
      runSorage(["config", "set", "gitBackup.snapshot.redactWorkspacePaths", "true", "--as-user", "--json"], { home })
        .status,
    ).toBe(0);
    expect(runSorage(["backup", "run", "--as-user", "--json"], { home }).status).toBe(0);

    const preflightAfter = runSorage(["preflight", "--json"], { home });
    expect(preflightAfter.status).toBe(0);
    expect(envelopeOf(preflightAfter)).toMatchObject({
      ok: true,
      data: { status: "compatible" },
    });

    // Pre-existing Handoff and Memo default to context_refs: [].
    expect(
      okData<{ context_refs: string[] }>(runSorage(["get", preHandoffId, "--json"], { home, cwd: workB })).context_refs,
    ).toEqual([]);
    expect(
      okData<{ context_refs: string[] }>(runSorage(["memo", "show", preMemoId, "--json"], { home, cwd: workA }))
        .context_refs,
    ).toEqual([]);

    // 5b. Add correlated Handoff & Memo, run Format 6 backup with redactWorkspacePaths: true, verify shards & clean restore round-trip.
    const roundTripRefs = [REF_FOREIGN, REF_GIT_REPO, REF_GIT_WORKTREE];
    const corrHandoffId = okData<{ handoffs: Array<{ handoffId: string }> }>(
      runSorage(
        [
          "send",
          "--to",
          "beta",
          "--title",
          "Format 6 correlated handoff",
          "--body",
          "f6 body",
          "--context-ref",
          REF_FOREIGN,
          "--context-ref",
          REF_GIT_REPO,
          "--context-ref",
          REF_GIT_WORKTREE,
          "--json",
        ],
        { home, cwd: workA },
      ),
    ).handoffs[0]?.handoffId as string;

    const corrMemoId = okData<{ memo: { id: string } }>(
      runSorage(
        [
          "memo",
          "add",
          "--project",
          "alpha",
          "--title",
          "Format 6 correlated memo",
          "--body",
          "f6 memo",
          "--context-ref",
          REF_FOREIGN,
          "--context-ref",
          REF_GIT_REPO,
          "--context-ref",
          REF_GIT_WORKTREE,
          "--json",
        ],
        { home, cwd: workA },
      ),
    ).memo.id;

    const backupRun2 = runSorage(["backup", "run", "--as-user", "--json"], { home });
    expect(backupRun2.status, `backup run stderr=${backupRun2.stderr}`).toBe(0);
    const backupVerify2 = runSorage(["backup", "verify", "--as-user", "--json"], { home });
    expect(backupVerify2.status, `backup verify stderr=${backupVerify2.stderr}`).toBe(0);

    const manifest = JSON.parse(readFileSync(join(vaultPath, "snapshots", "manifest.json"), "utf8")) as {
      formatVersion: number;
    };
    expect(manifest.formatVersion).toBe(6);

    const handoffShardRaw = readFileSync(
      join(vaultPath, "snapshots", "handoffs", corrHandoffId.slice(0, 2), `${corrHandoffId}.json`),
      "utf8",
    );
    const handoffShard = JSON.parse(handoffShardRaw) as { context_refs: string[] };
    expect(handoffShard.context_refs).toEqual(roundTripRefs);
    expect(handoffShardRaw).not.toContain(workA);
    expect(readFileSync(join(vaultPath, "snapshots", "projects.json"), "utf8")).not.toContain(workA);

    const memoShard = JSON.parse(
      readFileSync(join(vaultPath, "snapshots", "memos", corrMemoId.slice(0, 2), `${corrMemoId}.json`), "utf8"),
    ) as { context_refs: string[] };
    expect(memoShard.context_refs).toEqual(roundTripRefs);

    const f6Target = makeTempDir("aj39-s5-f6-restore-");
    expect(runSorage(["init", "--non-interactive", "--json"], { home: f6Target }).status).toBe(0);
    expect(
      runSorage(["backup", "restore", "--from", vaultPath, "--dry-run", "--as-user", "--json"], { home: f6Target })
        .status,
    ).toBe(0);
    expect(
      runSorage(["backup", "restore", "--from", vaultPath, "--confirm", "--as-user", "--json"], { home: f6Target })
        .status,
    ).toBe(0);
    expect(runSorage(["vault", "verify", "--json"], { home: f6Target }).status).toBe(0);

    expect(
      okData<{ context_refs: string[] }>(runSorage(["get", preHandoffId, "--as-user", "--json"], { home: f6Target }))
        .context_refs,
    ).toEqual([]);
    expect(
      okData<{ context_refs: string[] }>(runSorage(["get", corrHandoffId, "--as-user", "--json"], { home: f6Target }))
        .context_refs,
    ).toEqual(roundTripRefs);
    expect(
      okData<{ context_refs: string[] }>(runSorage(["memo", "show", preMemoId, "--json"], { home: f6Target }))
        .context_refs,
    ).toEqual([]);
    expect(
      okData<{ context_refs: string[] }>(runSorage(["memo", "show", corrMemoId, "--json"], { home: f6Target }))
        .context_refs,
    ).toEqual(roundTripRefs);

    // 5c. Restore frozen Format 1 through Format 5 legacy vaults via compiled binary -> every restored row defaults to [].
    for (const ver of ["v1", "v2", "v3", "v4", "v5"] as const) {
      const legacyVault = makeTempDir(`aj39-s5-legacy-${ver}-vault-`);
      copyFixtureTree(resolve(TASK165_FORMATS_ROOT, ver), legacyVault);

      const legacyTarget = makeTempDir(`aj39-s5-legacy-${ver}-home-`);
      expect(runSorage(["init", "--non-interactive", "--json"], { home: legacyTarget }).status).toBe(0);
      expect(
        runSorage(["backup", "restore", "--from", legacyVault, "--dry-run", "--as-user", "--json"], {
          home: legacyTarget,
        }).status,
        `legacy ${ver} dry-run`,
      ).toBe(0);
      expect(
        runSorage(["backup", "restore", "--from", legacyVault, "--confirm", "--as-user", "--json"], {
          home: legacyTarget,
        }).status,
        `legacy ${ver} restore`,
      ).toBe(0);

      const restoredDb = new DatabaseSync(join(legacyTarget, "state", "sorage.sqlite3"));
      let handoffIds: string[] = [];
      let memoIds: string[] = [];
      try {
        const hRows = restoredDb.prepare("SELECT id, context_refs_json FROM handoffs").all() as Array<{
          id: string;
          context_refs_json: string;
        }>;
        expect(hRows.length, `legacy ${ver} handoffs`).toBeGreaterThan(0);
        for (const r of hRows) expect(r.context_refs_json).toBe("[]");
        handoffIds = hRows.map((r) => r.id);

        const mRows = restoredDb.prepare("SELECT id, context_refs_json FROM project_memos").all() as Array<{
          id: string;
          context_refs_json: string;
        }>;
        for (const r of mRows) expect(r.context_refs_json).toBe("[]");
        memoIds = mRows.map((r) => r.id);
      } finally {
        restoredDb.close();
      }

      // Confirm compiled CLI DTO readback also reports context_refs: [].
      for (const hid of handoffIds) {
        expect(
          okData<{ context_refs: string[] }>(runSorage(["get", hid, "--as-user", "--json"], { home: legacyTarget }))
            .context_refs,
        ).toEqual([]);
      }
      for (const mid of memoIds) {
        expect(
          okData<{ context_refs: string[] }>(runSorage(["memo", "show", mid, "--json"], { home: legacyTarget }))
            .context_refs,
        ).toEqual([]);
      }
    }
  });
});
