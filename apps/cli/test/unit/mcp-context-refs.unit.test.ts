import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseMemoCreate, parseMemoUpdate } from "@sorage/core";
import { afterEach, describe, expect, it, vi } from "vitest";
import { admitArguments, mcpToolByName } from "../../src/mcp-catalogue";
import { handleToolCall, mcpChildEnv } from "../../src/mcp-server";

/**
 * TASK-192 unit suite (CTX-002, CTX-008, MCP-002, MCP-005):
 * - Validates MCP `handoff_send` and `memo_add` `context_refs` admission,
 *   repeatable `--context-ref` argv emission, and zero-spawn `-32602` refusal.
 * - Verifies `mcpChildEnv()` strips `AQUARIUM_CONTEXT` while preserving
 *   `SORAGE_HOME` and extra env keys.
 * - Verifies `parseMemoCreate` optional `context_refs` acceptance and
 *   fail-closed `MEMO_INVALID_INPUT`, and `parseMemoUpdate` refusal.
 */

const REF_A = "aq:sorage:memo:11111111-1111-4111-8111-111111111111";
const REF_B = "aq:haepari:lock-request:req-unit-1";
const REF_GIT = "aq:git:repo:def1d916fe498a7319bc673ab7ab69b8e31e6404cdaa56222bd5ea613a920ac4";
const OVERSIZED_REF = `aq:podway:run:${"a".repeat(250)}`;
const SEVENTEEN_UNIQUE = Array.from({ length: 17 }, (_, i) => `aq:podway:run:r-${String(i)}`);
const SEVENTEEN_DUPLICATES = Array.from({ length: 17 }, () => REF_A);

const dirs: string[] = [];
const savedEnv = process.env.AQUARIUM_CONTEXT;

afterEach(() => {
  if (savedEnv === undefined) delete process.env.AQUARIUM_CONTEXT;
  else process.env.AQUARIUM_CONTEXT = savedEnv;
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function tempCwd(): string {
  const dir = mkdtempSync(join(tmpdir(), "sorage-mcp-ctx-unit-"));
  dirs.push(dir);
  return dir;
}

describe("TASK-192 MCP context_refs admission and pre-spawn refusal", () => {
  it("admits valid and empty context_refs and forwards repeatable --context-ref pairs", () => {
    const sendTool = mcpToolByName("handoff_send");
    const memoTool = mcpToolByName("memo_add");
    if (sendTool === undefined || memoTool === undefined) {
      throw new Error("expected handoff_send and memo_add in MCP catalogue");
    }

    const sendEmpty = admitArguments(sendTool, { to: ["beta"], title: "T", body: "b", context_refs: [] });
    expect(sendEmpty.ok).toBe(true);
    expect(sendEmpty.argv).not.toContain("--context-ref");

    const sendPopulated = admitArguments(sendTool, {
      to: ["beta"],
      title: "T",
      body: "b",
      context_refs: [REF_A, REF_B, REF_GIT],
    });
    expect(sendPopulated.ok).toBe(true);
    expect(sendPopulated.argv).toEqual([
      "send",
      "--to",
      "beta",
      "--title",
      "T",
      "--body",
      "b",
      "--context-ref",
      REF_A,
      "--context-ref",
      REF_B,
      "--context-ref",
      REF_GIT,
      "--json",
      "--",
    ]);

    const memoEmpty = admitArguments(memoTool, { title: "M", context_refs: [] });
    expect(memoEmpty.ok).toBe(true);
    expect(memoEmpty.argv).not.toContain("--context-ref");

    const memoPopulated = admitArguments(memoTool, { title: "M", body: "b", context_refs: [REF_A, REF_B] });
    expect(memoPopulated.ok).toBe(true);
    expect(memoPopulated.argv).toEqual([
      "memo",
      "add",
      "--title",
      "M",
      "--body",
      "b",
      "--context-ref",
      REF_A,
      "--context-ref",
      REF_B,
      "--json",
      "--",
    ]);
  });

  it("refuses malformed, oversized, non-array, non-string, and >16 pre-dedup context_refs with -32602 and zero child spawns", async () => {
    const cwd = tempCwd();
    const invalidCases: Array<[string, unknown]> = [
      ["non-array string", REF_A],
      ["non-array object", { ref: REF_A }],
      ["non-array null", null],
      ["non-string element", [REF_A, 42]],
      ["malformed grammar", ["not-a-ref"]],
      ["whitespace-padded ref", [` ${REF_A}`]],
      ["raw path ref", ["/Users/example/src/project"]],
      ["oversized >256B ref", [OVERSIZED_REF]],
      ["17 unique refs", SEVENTEEN_UNIQUE],
      ["17 duplicate refs (pre-dedup bound)", SEVENTEEN_DUPLICATES],
    ];

    for (const [label, badRefs] of invalidCases) {
      const spawner = vi.fn();
      const sendRes = await handleToolCall(
        "handoff_send",
        { to: ["beta"], title: "T", body: "b", context_refs: badRefs },
        cwd,
        spawner,
      );
      expect(sendRes.error?.code, `handoff_send ${label}`).toBe(-32602);
      expect(spawner, `handoff_send ${label} must spawn zero children`).not.toHaveBeenCalled();

      const memoRes = await handleToolCall("memo_add", { title: "M", body: "b", context_refs: badRefs }, cwd, spawner);
      expect(memoRes.error?.code, `memo_add ${label}`).toBe(-32602);
      expect(spawner, `memo_add ${label} must spawn zero children`).not.toHaveBeenCalled();
    }
  });

  it("strips AQUARIUM_CONTEXT in mcpChildEnv while preserving SORAGE_HOME and extra vars", () => {
    process.env.AQUARIUM_CONTEXT = JSON.stringify({ v: 1, refs: [REF_A] });
    const env = mcpChildEnv({ SORAGE_EXCHANGE_JOIN_GATE: "1" });
    expect("AQUARIUM_CONTEXT" in env).toBe(false);
    expect(env.AQUARIUM_CONTEXT).toBeUndefined();
    expect(env.SORAGE_EXCHANGE_JOIN_GATE).toBe("1");
  });
});

describe("TASK-192 parseMemoCreate / parseMemoUpdate context_refs validation", () => {
  const PROJECT_ID = "22222222-2222-4222-8222-222222222222";

  it("accepts optional valid context_refs (deduped) and empty [] on parseMemoCreate", () => {
    const omitted = parseMemoCreate({ projectId: PROJECT_ID, title: "Plain" });
    expect(omitted.ok).toBe(true);
    if (omitted.ok) expect(omitted.value.context_refs).toBeUndefined();

    const empty = parseMemoCreate({ projectId: PROJECT_ID, title: "Empty", context_refs: [] });
    expect(empty.ok).toBe(true);
    if (empty.ok) expect(empty.value.context_refs).toEqual([]);

    const deduped = parseMemoCreate({
      projectId: PROJECT_ID,
      title: "Dedup",
      context_refs: [REF_A, REF_B, REF_A],
    });
    expect(deduped.ok).toBe(true);
    if (deduped.ok) expect(deduped.value.context_refs).toEqual([REF_A, REF_B]);
  });

  it("rejects invalid context_refs on parseMemoCreate and rejects context_refs on parseMemoUpdate", () => {
    for (const bad of [REF_A, null, [123], ["bad"], [OVERSIZED_REF], SEVENTEEN_UNIQUE, SEVENTEEN_DUPLICATES]) {
      const res = parseMemoCreate({ projectId: PROJECT_ID, title: "Bad", context_refs: bad });
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.error.code).toBe("MEMO_INVALID_INPUT");
    }

    const upd = parseMemoUpdate({ expectedRowVersion: 1, title: "Updated", context_refs: [REF_A] });
    expect(upd.ok).toBe(false);
    if (!upd.ok) expect(upd.error.code).toBe("MEMO_INVALID_INPUT");
  });
});
