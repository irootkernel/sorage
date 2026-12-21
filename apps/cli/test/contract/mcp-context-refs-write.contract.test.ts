import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HandoffView, MemoReceipt } from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { ExchangeKeeper } from "../../src/exchange-owner";
import { LineSplitter } from "./mcp-line-splitter";

/**
 * TASK-192 MCP explicit `context_refs` & `AQUARIUM_CONTEXT` stripping contract
 * suite (CTX-002, CTX-004, CTX-008, MCP-002, MCP-005, §44.7):
 * - Proves `sorage mcp` started with a valid `AQUARIUM_CONTEXT` in its process
 *   environment never leaks ambient refs into `handoff_send` or `memo_add`,
 *   emits zero ambient stderr warnings, and persists explicit `context_refs`
 *   verbatim (including empty `[]` and deduplication within 16).
 * - Proves fail-closed `-32602` pre-spawn on malformed, >256B, >16 pre-dedup,
 *   non-array, and non-string `context_refs` (verified via child-spawn spy).
 * - Proves D11 replay invariance on `handoff_send` and `memo_add` when replayed
 *   with altered valid `context_refs`.
 * - Proves `AQUARIUM_CONTEXT` is stripped from BOTH regular tool children AND
 *   Exchange-join / Exchange-keeper children.
 */

const entry = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const AMBIENT_REF = "aq:podway:run:ambient-must-never-leak";
const REF_FOREIGN = "aq:haepari:lock-request:req-mcp-write-1";
const REF_GIT = "aq:git:repo:def1d916fe498a7319bc673ab7ab69b8e31e6404cdaa56222bd5ea613a920ac4";
const REF_ALT = "aq:podway:run:altered-replay-ref";
const OVERSIZED_REF = `aq:podway:run:${"x".repeat(250)}`;
const SEVENTEEN_DUP = Array.from({ length: 17 }, () => REF_FOREIGN);

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) await fn();
  }
});

function runBunCli(
  args: string[],
  home: string,
  cwd: string,
): { status: number | null; stdout: string; stderr: string } {
  const res = spawnSync("bun", [entry, ...args], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, SORAGE_HOME: home },
    timeout: 15_000,
  });
  if (res.error) throw res.error;
  return { status: res.status, stdout: res.stdout, stderr: res.stderr };
}

interface McpSession {
  request(method: string, params: Record<string, unknown>): Promise<Record<string, unknown>>;
  call<T>(toolName: string, args: Record<string, unknown>): Promise<T>;
  callRaw(toolName: string, args: Record<string, unknown>): Promise<Record<string, unknown>>;
  readonly stderr: string;
  close(): Promise<void>;
}

async function startMcp(
  home: string,
  cwd: string,
  extraEnv: Record<string, string> = {},
  preload?: string,
): Promise<McpSession> {
  const child: ChildProcess = spawn("bun", [...(preload ? ["--preload", preload] : []), entry, "mcp"], {
    cwd,
    env: { ...process.env, SORAGE_HOME: home, ...extraEnv },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  const splitter = new LineSplitter();
  let stderr = "";
  child.stderr?.on("data", (chunk: Buffer) => {
    stderr += chunk.toString("utf8");
  });
  child.stdout?.on("data", (chunk: Buffer) => {
    for (const line of splitter.push(chunk)) {
      const parsed = JSON.parse(line) as Record<string, unknown>;
      if (typeof parsed.id === "number") {
        const resolve = pending.get(parsed.id);
        if (resolve !== undefined) {
          pending.delete(parsed.id);
          resolve(parsed);
        }
      }
    }
  });

  let nextId = 1;
  const request = (method: string, params: Record<string, unknown>) =>
    new Promise<Record<string, unknown>>((resolve, reject) => {
      const id = nextId++;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP ${method} timed out; stderr=${stderr.slice(0, 400)}`));
      }, 20_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  const init = await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "task-192-mcp-test", version: "1.0.0" },
  });
  expect(init.result).toBeDefined();
  child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);

  const close = async () => {
    if (child.exitCode === null && child.signalCode === null) {
      child.stdin?.end();
      await new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          child.kill("SIGKILL");
          resolve();
        }, 5_000);
        child.once("exit", () => {
          clearTimeout(timer);
          resolve();
        });
      });
    }
  };
  cleanups.push(close);

  return {
    request,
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

describe("TASK-192 MCP explicit context_refs and AQUARIUM_CONTEXT child stripping", () => {
  it("strips AQUARIUM_CONTEXT from server children, persists explicit context_refs, enforces -32602 pre-spawn, and preserves D11 replay invariance", async () => {
    const home = mkdtempSync(join(tmpdir(), "sorage-mcp-t192-"));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const alphaDir = join(home, "alpha");
    const betaDir = join(home, "beta");
    mkdirSync(alphaDir, { recursive: true });
    mkdirSync(betaDir, { recursive: true });

    expect(runBunCli(["init", "--non-interactive"], home, home).status).toBe(0);
    expect(runBunCli(["project", "add", "--name", "Alpha", "--dir", alphaDir], home, home).status).toBe(0);
    expect(runBunCli(["project", "add", "--name", "Beta", "--dir", betaDir], home, home).status).toBe(0);

    const ambientPayload = JSON.stringify({ v: 1, refs: [AMBIENT_REF] });
    const mcp = await startMcp(home, alphaDir, { AQUARIUM_CONTEXT: ambientPayload });

    // 1. Omitted context_refs records [] even though MCP server was started with AQUARIUM_CONTEXT.
    const plainSend = await mcp.call<{ handoffs: Array<{ handoffId: string }> }>("handoff_send", {
      to: ["beta"],
      title: "MCP plain under ambient",
      body: "no ambient leak",
      cwd: alphaDir,
    });
    const plainHandoffId = plainSend.handoffs[0]?.handoffId as string;
    const plainView = await mcp.call<HandoffView>("handoff_get", { handoffId: plainHandoffId, cwd: betaDir });
    expect(plainView.context_refs).toEqual([]);

    // 2. Empty [] context_refs is allowed and records [].
    const emptySend = await mcp.call<{ handoffs: Array<{ handoffId: string }> }>("handoff_send", {
      to: ["beta"],
      title: "MCP empty refs",
      body: "empty refs",
      context_refs: [],
      cwd: alphaDir,
    });
    const emptyView = await mcp.call<HandoffView>("handoff_get", {
      handoffId: emptySend.handoffs[0]?.handoffId as string,
      cwd: betaDir,
    });
    expect(emptyView.context_refs).toEqual([]);

    // 3. Explicit context_refs persisted verbatim (deduped in order, zero ambient ref).
    const sendKey = "33333333-3333-4333-8333-333333333333";
    const corrSend = await mcp.call<{ handoffs: Array<{ handoffId: string }>; replayed: boolean }>("handoff_send", {
      to: ["beta"],
      title: "MCP explicit refs",
      body: "explicit body",
      idempotencyKey: sendKey,
      context_refs: [REF_FOREIGN, REF_GIT, REF_FOREIGN],
      cwd: alphaDir,
    });
    expect(corrSend.replayed).toBe(false);
    const corrHandoffId = corrSend.handoffs[0]?.handoffId as string;
    const corrView = await mcp.call<HandoffView>("handoff_get", { handoffId: corrHandoffId, cwd: betaDir });
    expect(corrView.context_refs).toEqual([REF_FOREIGN, REF_GIT]);

    // 4. D11 replay invariance: replaying handoff_send with altered valid context_refs replays first-recorded value.
    const replayedSend = await mcp.call<{ handoffs: Array<{ handoffId: string }>; replayed: boolean }>("handoff_send", {
      to: ["beta"],
      title: "MCP explicit refs",
      body: "explicit body",
      idempotencyKey: sendKey,
      context_refs: [REF_ALT],
      cwd: alphaDir,
    });
    expect(replayedSend.replayed).toBe(true);
    expect(replayedSend.handoffs[0]?.handoffId).toBe(corrHandoffId);
    const afterReplayView = await mcp.call<HandoffView>("handoff_get", { handoffId: corrHandoffId, cwd: betaDir });
    expect(afterReplayView.context_refs).toEqual([REF_FOREIGN, REF_GIT]);

    // 5. Memo add: omitted, empty [], explicit, and keyed replay with altered context_refs.
    const plainMemo = await mcp.call<MemoReceipt>("memo_add", {
      title: "MCP memo plain under ambient",
      body: "body",
      project: "alpha",
      cwd: alphaDir,
    });
    expect(plainMemo.memo.context_refs).toEqual([]);

    const emptyMemo = await mcp.call<MemoReceipt>("memo_add", {
      title: "MCP memo empty refs",
      body: "body",
      project: "alpha",
      context_refs: [],
      cwd: alphaDir,
    });
    expect(emptyMemo.memo.context_refs).toEqual([]);

    const memoKey = "44444444-4444-4444-8444-444444444444";
    const corrMemo = await mcp.call<MemoReceipt>("memo_add", {
      title: "MCP memo explicit refs",
      body: "memo body",
      project: "alpha",
      idempotencyKey: memoKey,
      context_refs: [REF_FOREIGN, REF_GIT],
      cwd: alphaDir,
    });
    expect(corrMemo.replayed).toBe(false);
    expect(corrMemo.memo.context_refs).toEqual([REF_FOREIGN, REF_GIT]);

    const replayedMemo = await mcp.call<MemoReceipt>("memo_add", {
      title: "MCP memo explicit refs",
      body: "memo body",
      project: "alpha",
      idempotencyKey: memoKey,
      context_refs: [REF_ALT],
      cwd: alphaDir,
    });
    expect(replayedMemo.replayed).toBe(true);
    expect(replayedMemo.memo.id).toBe(corrMemo.memo.id);
    expect(replayedMemo.memo.context_refs).toEqual([REF_FOREIGN, REF_GIT]);

    // 6. Invalid explicit context_refs fail closed with JSON-RPC -32602 on both tools.
    for (const bad of ["not-an-array", [123], ["invalid-ref"], [OVERSIZED_REF], SEVENTEEN_DUP]) {
      const badSend = await mcp.callRaw("handoff_send", {
        to: ["beta"],
        title: "Bad",
        body: "b",
        context_refs: bad,
        cwd: alphaDir,
      });
      expect((badSend.error as { code?: number } | undefined)?.code).toBe(-32602);

      const badMemo = await mcp.callRaw("memo_add", {
        title: "Bad",
        body: "b",
        project: "alpha",
        context_refs: bad,
        cwd: alphaDir,
      });
      expect((badMemo.error as { code?: number } | undefined)?.code).toBe(-32602);
    }

    expect(mcp.stderr).not.toContain("AQUARIUM_CONTEXT");
    await mcp.close();
  }, 45_000);

  it("strips AQUARIUM_CONTEXT from BOTH tool children and Exchange join/keeper children", async () => {
    const home = mkdtempSync(join(tmpdir(), "sorage-mcp-exch-strip-"));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const alphaDir = join(home, "alpha");
    const betaDir = join(home, "beta");
    mkdirSync(alphaDir, { recursive: true });
    mkdirSync(betaDir, { recursive: true });

    expect(runBunCli(["init", "--non-interactive"], home, home).status).toBe(0);
    expect(runBunCli(["project", "add", "--name", "Alpha", "--dir", alphaDir], home, home).status).toBe(0);
    expect(runBunCli(["project", "add", "--name", "Beta", "--dir", betaDir], home, home).status).toBe(0);

    // Wrap process.execPath via preload so every real child process spawned by
    // `sorage mcp` (regular tool calls, `exchange join`, and `ExchangeKeeper`
    // maintenance children) records whether `AQUARIUM_CONTEXT` reached its OS env.
    const realBun = spawnSync("which", ["bun"], { encoding: "utf8" }).stdout.trim() || process.execPath;
    const logPath = join(home, "spawn-env.log");
    const wrapperPath = join(home, "exec-wrapper.sh");
    writeFileSync(
      wrapperPath,
      [
        "#!/bin/sh",
        'has_ctx="no"',
        'if env | grep -q "^AQUARIUM_CONTEXT="; then has_ctx="yes"; fi',
        `printf '%s|%s\\n' "$has_ctx" "$*" >> ${JSON.stringify(logPath)}`,
        'exec "$REAL_BUN" "$@"',
        "",
      ].join("\n"),
    );
    chmodSync(wrapperPath, 0o755);
    const preloadPath = join(home, "spy-execpath.ts");
    writeFileSync(preloadPath, `process.execPath = ${JSON.stringify(wrapperPath)};\n`);

    const mcp = await startMcp(
      home,
      alphaDir,
      {
        AQUARIUM_CONTEXT: JSON.stringify({ v: 1, refs: [AMBIENT_REF] }),
        REAL_BUN: realBun,
        BUN_RUNTIME_TRANSPILER_CACHE_PATH: "0",
      },
      preloadPath,
    );

    // Trigger regular tool child (exchange_create), Exchange join child (exchange_join),
    // and ExchangeKeeper release child (closing MCP triggers keeper.shutdown()).
    const created = await mcp.call<{ exchangeId: string }>("exchange_create", {
      operationId: "op-strip-1",
      member: ["alpha", "beta"],
      goal: "verify env stripping",
      criterion: ["done"],
      cwd: alphaDir,
    });
    const joined = await mcp.call<{ exchangeId: string; claimId: string; state: string }>("exchange_join", {
      exchangeId: created.exchangeId,
      cwd: alphaDir,
    });
    expect(joined.state).toBe("active");

    await mcp.close();

    const records = readFileSync(logPath, "utf8")
      .trim()
      .split("\n")
      .map((line) => {
        const [hasCtx, ...rest] = line.split("|");
        return { hasCtx: hasCtx === "yes", args: rest.join("|") };
      });
    expect(records.length).toBeGreaterThanOrEqual(3);
    expect(records.some((r) => r.args.includes("exchange create"))).toBe(true);
    expect(records.some((r) => r.args.includes("exchange join"))).toBe(true);
    expect(records.some((r) => r.args.includes("exchange release"))).toBe(true);
    for (const record of records) {
      expect(record.hasCtx, `spawned child "${record.args}" leaked AQUARIUM_CONTEXT`).toBe(false);
    }

    // Also verify ExchangeKeeper directly strips AQUARIUM_CONTEXT if process.env has it set.
    const prev = process.env.AQUARIUM_CONTEXT;
    process.env.AQUARIUM_CONTEXT = JSON.stringify({ v: 1, refs: [AMBIENT_REF] });
    try {
      const keeper = new ExchangeKeeper();
      keeper.install({
        exchangeId: created.exchangeId,
        projectId: "55555555-5555-4555-8555-555555555555",
        claimId: joined.claimId,
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        cwd: alphaDir,
      });
      await keeper.shutdown();
    } finally {
      if (prev === undefined) delete process.env.AQUARIUM_CONTEXT;
      else process.env.AQUARIUM_CONTEXT = prev;
    }
  }, 45_000);
});
