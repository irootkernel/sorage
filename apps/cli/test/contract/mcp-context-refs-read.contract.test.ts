import { type ChildProcess, spawn, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { HandoffView, MemoDetail, MemoPage, MemoReceipt } from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { LineSplitter } from "./mcp-line-splitter";

/**
 * TASK-191 MCP read-DTO contract suite (CTX-007, R3-09, interface §44.6):
 * proves `handoff_inbox`, `handoff_outbox`, `handoff_get`, `memo_list`, and
 * `memo_show` over real `sorage mcp` STDIO return `context_refs: string[]`
 * verbatim (`[]` default and populated foreign handles including
 * `aq:haepari:lock-request:...` without handle-prefix filtering).
 */

const entry = fileURLToPath(new URL("../../src/main.ts", import.meta.url));
const REF_FOREIGN_LOCK = "aq:haepari:lock-request:req-mcp-1";
const REF_GIT_REPO = "aq:git:repo:def1d916fe498a7319bc673ab7ab69b8e31e6404cdaa56222bd5ea613a920ac4";
const REF_PODWAY = "aq:podway:run:mcp-run-5";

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

interface McpClient {
  call<T>(toolName: string, args: Record<string, unknown>): Promise<T>;
  close(): Promise<void>;
}

async function startMcp(home: string, cwd: string): Promise<McpClient> {
  const child: ChildProcess = spawn("bun", [entry, "mcp"], {
    cwd,
    env: { ...process.env, SORAGE_HOME: home },
    stdio: ["pipe", "pipe", "pipe"],
  });
  const pending = new Map<number, (msg: Record<string, unknown>) => void>();
  const splitter = new LineSplitter();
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
      pending.set(id, resolve);
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`MCP request ${method} timed out`));
      }, 15_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolve(msg);
      });
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });

  const init = await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "task-191-test", version: "1.0.0" },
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
    async call<T>(toolName: string, args: Record<string, unknown>): Promise<T> {
      const answer = await request("tools/call", {
        name: toolName,
        arguments: args,
      });
      const result = answer.result as {
        isError: boolean;
        structuredContent: { ok: boolean; data: T };
      };
      expect(result, JSON.stringify(answer)).toBeDefined();
      expect(result.isError, JSON.stringify(result)).toBe(false);
      expect(result.structuredContent.ok).toBe(true);
      return result.structuredContent.data;
    },
    close,
  };
}

describe("TASK-191 MCP read tools return verbatim context_refs", () => {
  it("returns default [] and populated foreign handles on handoff_inbox, handoff_outbox, handoff_get, memo_list, and memo_show", async () => {
    const home = mkdtempSync(join(tmpdir(), "sorage-mcp-ctx-"));
    cleanups.push(() => rmSync(home, { recursive: true, force: true }));
    const alphaDir = join(home, "alpha");
    const betaDir = join(home, "beta");
    mkdirSync(alphaDir, { recursive: true });
    mkdirSync(betaDir, { recursive: true });

    expect(runBunCli(["init", "--non-interactive"], home, home).status).toBe(0);
    expect(runBunCli(["project", "add", "--name", "Alpha", "--dir", alphaDir], home, home).status).toBe(0);
    expect(runBunCli(["project", "add", "--name", "Beta", "--dir", betaDir], home, home).status).toBe(0);

    const defaultSend = runBunCli(
      ["send", "--as", "alpha", "--to", "beta", "--title", "MCP default", "--body", "plain", "--json"],
      home,
      alphaDir,
    );
    expect(defaultSend.status, defaultSend.stderr).toBe(0);
    const defaultHandoffId = (JSON.parse(defaultSend.stdout) as { data: { handoffs: Array<{ handoffId: string }> } })
      .data.handoffs[0]?.handoffId as string;

    const corrSend = runBunCli(
      [
        "send",
        "--as",
        "alpha",
        "--to",
        "beta",
        "--title",
        "MCP correlated",
        "--body",
        "refs",
        "--context-ref",
        REF_FOREIGN_LOCK,
        "--context-ref",
        REF_GIT_REPO,
        "--json",
      ],
      home,
      alphaDir,
    );
    expect(corrSend.status, corrSend.stderr).toBe(0);
    const corrHandoffId = (JSON.parse(corrSend.stdout) as { data: { handoffs: Array<{ handoffId: string }> } }).data
      .handoffs[0]?.handoffId as string;

    const defaultMemo = runBunCli(
      ["memo", "add", "--project", "alpha", "--title", "MCP plain memo", "--body", "plain", "--json"],
      home,
      alphaDir,
    );
    expect(defaultMemo.status, defaultMemo.stderr).toBe(0);
    const defaultMemoId = (JSON.parse(defaultMemo.stdout) as { data: MemoReceipt }).data.memo.id;

    const corrMemo = runBunCli(
      [
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "MCP correlated memo",
        "--body",
        "refs",
        "--context-ref",
        REF_FOREIGN_LOCK,
        "--context-ref",
        REF_PODWAY,
        "--json",
      ],
      home,
      alphaDir,
    );
    expect(corrMemo.status, corrMemo.stderr).toBe(0);
    const corrMemoId = (JSON.parse(corrMemo.stdout) as { data: MemoReceipt }).data.memo.id;

    const betaMcp = await startMcp(home, betaDir);

    const gotDefault = await betaMcp.call<HandoffView>("handoff_get", { handoffId: defaultHandoffId });
    expect(gotDefault.context_refs).toEqual([]);

    const gotCorr = await betaMcp.call<HandoffView>("handoff_get", { handoffId: corrHandoffId });
    expect(gotCorr.context_refs).toEqual([REF_FOREIGN_LOCK, REF_GIT_REPO]);

    const inbox = await betaMcp.call<{ handoffs: HandoffView[] }>("handoff_inbox", {});
    expect(inbox.handoffs.find((h) => h.id === defaultHandoffId)?.context_refs).toEqual([]);
    expect(inbox.handoffs.find((h) => h.id === corrHandoffId)?.context_refs).toEqual([REF_FOREIGN_LOCK, REF_GIT_REPO]);

    const alphaMcp = await startMcp(home, alphaDir);

    const outbox = await alphaMcp.call<{ handoffs: HandoffView[] }>("handoff_outbox", {});
    expect(outbox.handoffs.find((h) => h.id === corrHandoffId)?.context_refs).toEqual([REF_FOREIGN_LOCK, REF_GIT_REPO]);

    const shownMemo = await alphaMcp.call<MemoDetail>("memo_show", { memoId: corrMemoId });
    expect(shownMemo.context_refs).toEqual([REF_FOREIGN_LOCK, REF_PODWAY]);

    const listedMemos = await alphaMcp.call<MemoPage>("memo_list", { project: "alpha" });
    expect(listedMemos.items.find((item) => item.id === defaultMemoId)?.context_refs).toEqual([]);
    expect(listedMemos.items.find((item) => item.id === corrMemoId)?.context_refs).toEqual([
      REF_FOREIGN_LOCK,
      REF_PODWAY,
    ]);
  }, 30_000);
});
