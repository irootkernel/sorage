import { randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import {
  composeMemoRequestDigest,
  type HandoffView,
  type MemoDetail,
  type MemoPage,
  type MemoReceipt,
  memoTextBodySource,
} from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../../src/program";

/**
 * TASK-191 CLI correlation-reference integration suite (CTX-001 to CTX-005,
 * CTX-007, CTX-008, interface section 44.1-44.7):
 * - Verbatim `context_refs: string[]` on HandoffView, MemoDetail, MemoSummary
 *   while SendOutcome / SentHandoff stay unchanged;
 * - Repeatable `--context-ref <ref>` on `sorage send` (single + multi-recipient
 *   fan-out) and `sorage memo add`;
 * - Fail-closed exit 2 pre-dedup explicit validation before any domain effect;
 * - CLI-only ambient `AQUARIUM_CONTEXT` intake, explicit-first merge, silent
 *   dedup, single-line stderr diagnostic in both human and `--json` modes;
 * - Zero `AQUARIUM_CONTEXT` read or warning under `--replay-only` and on every
 *   other CLI command;
 * - Keyed replay invariance (first-recorded `context_refs` wins with zero
 *   conflict) and legacy unexpired pre-M14 Memo receipt normalization to `[]`.
 */

const REF_GIT_REPO = "aq:git:repo:def1d916fe498a7319bc673ab7ab69b8e31e6404cdaa56222bd5ea613a920ac4";
const REF_GIT_WORKTREE = "aq:git:worktree:af0505fdc612ecfe26f0a012a3955d641b8851a8f20eec2173e04537937331b1";
const REF_FOREIGN_LOCK = "aq:haepari:lock-request:req-42.alpha_1";
const REF_PODWAY = "aq:podway:run:run-2026-01";
const REF_MULGAE = "aq:mulgae:review:rev-77";

function makeRef(index: number): string {
  return `aq:sorage:memo:00000000-0000-4000-8000-${String(index).padStart(12, "0")}`;
}

const cleanups: Array<() => void> = [];
const originalHome = process.env.SORAGE_HOME;
const originalAquariumContext = process.env.AQUARIUM_CONTEXT;

afterEach(() => {
  while (cleanups.length > 0) {
    const fn = cleanups.pop();
    if (fn !== undefined) fn();
  }
  if (originalHome === undefined) delete process.env.SORAGE_HOME;
  else process.env.SORAGE_HOME = originalHome;
  if (originalAquariumContext === undefined) delete process.env.AQUARIUM_CONTEXT;
  else process.env.AQUARIUM_CONTEXT = originalAquariumContext;
});

function capture() {
  const out: string[] = [];
  const err: string[] = [];
  return {
    ports: {
      out: (text: string) => out.push(text),
      err: (text: string) => err.push(text),
    },
    outText(): string {
      return out.join("");
    },
    errText(): string {
      return err.join("");
    },
  };
}

function runWithEnv(argv: string[], aquariumContext?: string): { code: number; stdout: string; stderr: string } {
  const prev = process.env.AQUARIUM_CONTEXT;
  if (aquariumContext === undefined) delete process.env.AQUARIUM_CONTEXT;
  else process.env.AQUARIUM_CONTEXT = aquariumContext;
  const io = capture();
  try {
    const code = runCli(argv, io.ports);
    return { code, stdout: io.outText(), stderr: io.errText() };
  } finally {
    if (prev === undefined) delete process.env.AQUARIUM_CONTEXT;
    else process.env.AQUARIUM_CONTEXT = prev;
  }
}

function parseOkData<T>(result: { code: number; stdout: string; stderr: string }): T {
  expect(result.code, `stdout=${result.stdout}\nstderr=${result.stderr}`).toBe(0);
  const envelope = JSON.parse(result.stdout) as { ok: boolean; meta: { requestId: string }; data: T };
  expect(envelope.ok).toBe(true);
  expect(Object.keys(envelope).sort()).toEqual(["data", "meta", "ok"]);
  expect(Object.keys(envelope.meta)).toEqual(["requestId"]);
  return envelope.data;
}

function nonEmptyLines(text: string): string[] {
  return text.split("\n").filter((line) => line.length > 0);
}

function setupWorkspace() {
  const home = mkdtempSync(join(tmpdir(), "sorage-ctx-cli-"));
  cleanups.push(() => rmSync(home, { recursive: true, force: true }));
  process.env.SORAGE_HOME = home;
  delete process.env.AQUARIUM_CONTEXT;

  expect(runWithEnv(["init", "--non-interactive"]).code).toBe(0);
  const alphaDir = join(home, "alpha");
  const betaDir = join(home, "beta");
  const gammaDir = join(home, "gamma");
  mkdirSync(alphaDir, { recursive: true });
  mkdirSync(betaDir, { recursive: true });
  mkdirSync(gammaDir, { recursive: true });

  expect(runWithEnv(["project", "add", "--name", "Alpha", "--dir", alphaDir]).code).toBe(0);
  expect(runWithEnv(["project", "add", "--name", "Beta", "--dir", betaDir]).code).toBe(0);
  expect(runWithEnv(["project", "add", "--name", "Gamma", "--dir", gammaDir]).code).toBe(0);

  const dbPath = join(home, "state", "sorage.sqlite3");
  const db = new DatabaseSync(dbPath);
  cleanups.push(() => db.close());

  const projectId = (slug: string): string =>
    (db.prepare("SELECT id FROM projects WHERE slug = ?").get(slug) as { id: string }).id;
  const configShow = parseOkData<{ installationId: string }>(runWithEnv(["config", "show", "--json"]));
  const installationId = configShow.installationId;

  return { home, alphaDir, betaDir, gammaDir, db, projectId, installationId };
}

describe("TASK-191 CLI correlation references and DTO projection", () => {
  it("projects verbatim context_refs on HandoffView and Memo DTOs across single send, fan-out, and Memo lifecycle while keeping SendOutcome unchanged", () => {
    setupWorkspace();

    // Default send without context refs -> SendOutcome has no context_refs, HandoffView defaults to [].
    const defaultSend = runWithEnv([
      "send",
      "--as",
      "alpha",
      "--to",
      "beta",
      "--title",
      "Default refs",
      "--body",
      "Body without refs",
      "--json",
    ]);
    const defaultOutcome = parseOkData<{
      handoffs: Array<Record<string, unknown> & { handoffId: string }>;
      dispatchGroupId: string | null;
      replayed: boolean;
    }>(defaultSend);
    expect(defaultSend.stderr).toBe("");
    expect("context_refs" in defaultOutcome).toBe(false);
    expect("context_refs" in (defaultOutcome.handoffs[0] ?? {})).toBe(false);

    const defaultId = defaultOutcome.handoffs[0]?.handoffId as string;
    const defaultView = parseOkData<HandoffView>(runWithEnv(["get", defaultId, "--as-user", "--json"]));
    expect(defaultView.context_refs).toEqual([]);

    // Fan-out send with repeatable --context-ref including foreign handles (R3-09 verbatim).
    const fanoutSend = runWithEnv([
      "send",
      "--as",
      "alpha",
      "--to",
      "beta",
      "--to",
      "gamma",
      "--title",
      "Fanout with refs",
      "--body",
      "Shared fanout document",
      "--context-ref",
      REF_FOREIGN_LOCK,
      "--context-ref",
      REF_GIT_REPO,
      "--context-ref",
      REF_FOREIGN_LOCK,
      "--context-ref",
      REF_GIT_WORKTREE,
      "--json",
    ]);
    const fanoutOutcome = parseOkData<{
      handoffs: Array<Record<string, unknown> & { handoffId: string; recipientSlug: string }>;
      dispatchGroupId: string | null;
      replayed: boolean;
    }>(fanoutSend);
    expect(fanoutSend.stderr).toBe("");
    expect(fanoutOutcome.handoffs).toHaveLength(2);
    expect(fanoutOutcome.dispatchGroupId).not.toBeNull();
    for (const sent of fanoutOutcome.handoffs) {
      expect("context_refs" in sent).toBe(false);
    }

    const expectedRefs = [REF_FOREIGN_LOCK, REF_GIT_REPO, REF_GIT_WORKTREE];
    for (const sent of fanoutOutcome.handoffs) {
      const got = parseOkData<HandoffView>(runWithEnv(["get", sent.handoffId, "--as-user", "--json"]));
      expect(got.context_refs).toEqual(expectedRefs);
    }

    // Verify inbox and outbox return exact stored order verbatim.
    const betaInbox = parseOkData<{ handoffs: HandoffView[] }>(runWithEnv(["inbox", "--as", "beta", "--json"]));
    expect(betaInbox.handoffs.find((h) => h.id === defaultId)?.context_refs).toEqual([]);
    expect(betaInbox.handoffs.find((h) => h.id === fanoutOutcome.handoffs[0]?.handoffId)?.context_refs).toEqual(
      expectedRefs,
    );

    const alphaOutbox = parseOkData<{ handoffs: HandoffView[] }>(runWithEnv(["outbox", "--as", "alpha", "--json"]));
    for (const sent of fanoutOutcome.handoffs) {
      expect(alphaOutbox.handoffs.find((h) => h.id === sent.handoffId)?.context_refs).toEqual(expectedRefs);
    }

    // View-returning Handoff mutation preserves context_refs on HandoffView.
    const betaHandoffId = fanoutOutcome.handoffs[0]?.handoffId as string;
    const commented = parseOkData<{ handoff: HandoffView }>(
      runWithEnv([
        "comment",
        "set",
        betaHandoffId,
        "--as",
        "beta",
        "--text",
        "Reviewing",
        "--expected-revision",
        "1",
        "--expected-row-version",
        "1",
        "--json",
      ]),
    );
    expect(commented.handoff.context_refs).toEqual(expectedRefs);

    // Memo add with default empty refs and with repeatable --context-ref.
    const defaultMemo = parseOkData<MemoReceipt>(
      runWithEnv(["memo", "add", "--project", "alpha", "--title", "Plain memo", "--body", "Plain body", "--json"]),
    );
    expect(defaultMemo.memo.context_refs).toEqual([]);

    const refsMemo = parseOkData<MemoReceipt>(
      runWithEnv([
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "Correlated memo",
        "--body",
        "Body with refs",
        "--context-ref",
        REF_FOREIGN_LOCK,
        "--context-ref",
        REF_PODWAY,
        "--context-ref",
        REF_FOREIGN_LOCK,
        "--json",
      ]),
    );
    expect(refsMemo.memo.context_refs).toEqual([REF_FOREIGN_LOCK, REF_PODWAY]);

    const shown = parseOkData<MemoDetail>(runWithEnv(["memo", "show", refsMemo.memo.id, "--json"]));
    expect(shown.context_refs).toEqual([REF_FOREIGN_LOCK, REF_PODWAY]);

    const listed = parseOkData<MemoPage>(runWithEnv(["memo", "list", "--project", "alpha", "--json"]));
    expect(listed.items.find((item) => item.id === defaultMemo.memo.id)?.context_refs).toEqual([]);
    expect(listed.items.find((item) => item.id === refsMemo.memo.id)?.context_refs).toEqual([
      REF_FOREIGN_LOCK,
      REF_PODWAY,
    ]);

    // Memo mutations preserve context_refs on MemoDetail.
    const updated = parseOkData<MemoReceipt>(
      runWithEnv([
        "memo",
        "update",
        refsMemo.memo.id,
        "--title",
        "Correlated memo v2",
        "--expected-row-version",
        "1",
        "--json",
      ]),
    );
    expect(updated.memo.context_refs).toEqual([REF_FOREIGN_LOCK, REF_PODWAY]);
  });

  it("fails closed with exit 2 before deduplication and before any domain effect on malformed, >256B, or >16 explicit --context-ref flags", () => {
    const f = setupWorkspace();
    const countHandoffs = () => (f.db.prepare("SELECT COUNT(*) AS n FROM handoffs").get() as { n: number }).n;
    const countMemos = () => (f.db.prepare("SELECT COUNT(*) AS n FROM project_memos").get() as { n: number }).n;

    const over256 = `aq:${"a".repeat(32)}:${"b".repeat(32)}:${"c".repeat(188)}`;
    expect(Buffer.byteLength(over256, "utf8")).toBe(257);

    const badRefs = [" bad-whitespace", `${REF_PODWAY} `, "aq:Upper:kind:id", "/Users/example/src/repo", over256];
    for (const bad of badRefs) {
      for (const jsonFlag of [[], ["--json"]]) {
        const sendRes = runWithEnv([
          "send",
          "--as",
          "alpha",
          "--to",
          "beta",
          "--title",
          "Bad ref",
          "--body",
          "Should not write",
          "--context-ref",
          bad,
          ...jsonFlag,
        ]);
        expect(sendRes.code, `send bad=${bad}`).toBe(2);
        expect(sendRes.stdout).toBe("");
        expect(sendRes.stderr).toContain("sorage:");

        const memoRes = runWithEnv([
          "memo",
          "add",
          "--project",
          "alpha",
          "--title",
          "Bad ref memo",
          "--body",
          "Should not write",
          "--context-ref",
          bad,
          ...jsonFlag,
        ]);
        expect(memoRes.code, `memo bad=${bad}`).toBe(2);
        expect(memoRes.stdout).toBe("");
        expect(memoRes.stderr).toContain("sorage:");
      }
    }

    // 17 explicit --context-ref flags fail closed exit 2 BEFORE deduplication even when all 17 are identical.
    const seventeenDupFlags = Array.from({ length: 17 }, () => ["--context-ref", REF_PODWAY]).flat();
    expect(
      runWithEnv(["send", "--as", "alpha", "--to", "beta", "--title", "Too many", "--body", "x", ...seventeenDupFlags])
        .code,
    ).toBe(2);
    expect(
      runWithEnv([
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "Too many",
        "--body",
        "x",
        ...seventeenDupFlags,
        "--json",
      ]).code,
    ).toBe(2);

    // Malformed explicit --context-ref also fails closed exit 2 under --replay-only before receipt lookup.
    const unusedKey = randomUUID();
    expect(
      runWithEnv([
        "send",
        "--as",
        "alpha",
        "--to",
        "beta",
        "--title",
        "Replay bad ref",
        "--body",
        "x",
        "--idempotency-key",
        unusedKey,
        "--replay-only",
        "--context-ref",
        "not-valid",
      ]).code,
    ).toBe(2);
    expect(
      runWithEnv([
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "Replay bad ref",
        "--body",
        "x",
        "--idempotency-key",
        unusedKey,
        "--replay-only",
        "--context-ref",
        "not-valid",
      ]).code,
    ).toBe(2);

    expect(countHandoffs()).toBe(0);
    expect(countMemos()).toBe(0);

    // Control: 16 identical explicit flags succeed and deduplicate to 1.
    const sixteenDupFlags = Array.from({ length: 16 }, () => ["--context-ref", REF_PODWAY]).flat();
    const okMemo = parseOkData<MemoReceipt>(
      runWithEnv([
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "Sixteen dupes",
        "--body",
        "x",
        ...sixteenDupFlags,
        "--json",
      ]),
    );
    expect(okMemo.memo.context_refs).toEqual([REF_PODWAY]);
  });

  it("handles all ambient AQUARIUM_CONTEXT cases on send and memo add with explicit-first merge and exactly one stderr line in human and --json modes", () => {
    const f = setupWorkspace();

    // 1. Valid ambient + unknown top-level keys + silent dedup against explicit -> zero stderr warnings.
    const validAmbient = JSON.stringify({
      v: 1,
      refs: [REF_PODWAY, REF_MULGAE, REF_MULGAE],
      caller: "codex-cli",
      futureMeta: { nested: true },
    });
    const sendMerged = runWithEnv(
      [
        "send",
        "--as",
        "alpha",
        "--to",
        "beta",
        "--title",
        "Explicit first",
        "--body",
        "doc",
        "--context-ref",
        REF_FOREIGN_LOCK,
        "--context-ref",
        REF_PODWAY,
        "--json",
      ],
      validAmbient,
    );
    expect(sendMerged.stderr).toBe("");
    const sendId = parseOkData<{ handoffs: Array<{ handoffId: string }> }>(sendMerged).handoffs[0]?.handoffId as string;
    expect(parseOkData<HandoffView>(runWithEnv(["get", sendId, "--as-user", "--json"])).context_refs).toEqual([
      REF_FOREIGN_LOCK,
      REF_PODWAY,
      REF_MULGAE,
    ]);

    const memoMerged = runWithEnv(
      [
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "Explicit first memo",
        "--body",
        "m",
        "--context-ref",
        REF_FOREIGN_LOCK,
        "--context-ref",
        REF_PODWAY,
        "--json",
      ],
      validAmbient,
    );
    expect(memoMerged.stderr).toBe("");
    expect(parseOkData<MemoReceipt>(memoMerged).memo.context_refs).toEqual([REF_FOREIGN_LOCK, REF_PODWAY, REF_MULGAE]);

    // 2. Whole-variable ignore cases across both human and --json modes for both commands.
    const prefix = '{"v":1,"refs":[],"pad":"';
    const over4096 = `${prefix}${"x".repeat(4097 - prefix.length - 2)}"}`;
    expect(Buffer.byteLength(over4096, "utf8")).toBe(4097);

    const wholeIgnoreCases: Array<{ label: string; raw: string; expectedWarning: string }> = [
      {
        label: "exceeds 4096 bytes",
        raw: over4096,
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (exceeds 4096 bytes)",
      },
      {
        label: "invalid JSON with secret",
        raw: "{not-json-TOPSECRET_TOKEN_999",
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (invalid JSON)",
      },
      {
        label: "invalid UTF-8 replacement outside JSON string",
        raw: "\uFFFD",
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (invalid JSON)",
      },
      {
        label: "non-object null",
        raw: "null",
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (invalid structure)",
      },
      {
        label: "non-object array",
        raw: "[]",
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (invalid structure)",
      },
      {
        label: "missing v",
        raw: '{"refs":[]}',
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (invalid structure)",
      },
      {
        label: "version string",
        raw: '{"v":"1","refs":[]}',
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (unsupported version)",
      },
      {
        label: "version float",
        raw: '{"v":1.5,"refs":[]}',
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (unsupported version)",
      },
      {
        label: "version 2",
        raw: '{"v":2,"refs":[]}',
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (unsupported version)",
      },
      {
        label: "version bool",
        raw: '{"v":true,"refs":[]}',
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (unsupported version)",
      },
      {
        label: "version null",
        raw: '{"v":null,"refs":[]}',
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (unsupported version)",
      },
      {
        label: "missing refs",
        raw: '{"v":1}',
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (invalid structure)",
      },
      {
        label: "null refs",
        raw: '{"v":1,"refs":null}',
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (invalid structure)",
      },
      {
        label: "non-array refs",
        raw: '{"v":1,"refs":"aq:sorage:memo:abc"}',
        expectedWarning: "sorage: warning: AQUARIUM_CONTEXT ignored (invalid structure)",
      },
    ];

    for (const tc of wholeIgnoreCases) {
      for (const jsonMode of [false, true]) {
        const jsonFlag = jsonMode ? ["--json"] : [];
        const sendRes = runWithEnv(
          [
            "send",
            "--as",
            "alpha",
            "--to",
            "beta",
            "--title",
            `Send ${tc.label}`,
            "--body",
            "doc",
            "--context-ref",
            REF_GIT_REPO,
            ...jsonFlag,
          ],
          tc.raw,
        );
        expect(sendRes.code, `send ${tc.label} json=${String(jsonMode)}`).toBe(0);
        expect(nonEmptyLines(sendRes.stderr), `send stderr ${tc.label}`).toEqual([tc.expectedWarning]);
        expect(sendRes.stderr).not.toContain("TOPSECRET_TOKEN_999");
        if (jsonMode) {
          const id = parseOkData<{ handoffs: Array<{ handoffId: string }> }>(sendRes).handoffs[0]?.handoffId as string;
          expect(parseOkData<HandoffView>(runWithEnv(["get", id, "--as-user", "--json"])).context_refs).toEqual([
            REF_GIT_REPO,
          ]);
        }

        const memoRes = runWithEnv(
          [
            "memo",
            "add",
            "--project",
            "alpha",
            "--title",
            `Memo ${tc.label}`,
            "--body",
            "m",
            "--context-ref",
            REF_GIT_REPO,
            ...jsonFlag,
          ],
          tc.raw,
        );
        expect(memoRes.code, `memo ${tc.label} json=${String(jsonMode)}`).toBe(0);
        expect(nonEmptyLines(memoRes.stderr), `memo stderr ${tc.label}`).toEqual([tc.expectedWarning]);
        expect(memoRes.stderr).not.toContain("TOPSECRET_TOKEN_999");
        if (jsonMode) {
          expect(parseOkData<MemoReceipt>(memoRes).memo.context_refs).toEqual([REF_GIT_REPO]);
        }
      }
    }

    // 3. Per-element invalid drop + >16 overflow combined into ONE single stderr line in both human & --json modes.
    const explicit14 = Array.from({ length: 14 }, (_, i) => makeRef(i));
    const explicitFlags = explicit14.flatMap((ref) => ["--context-ref", ref]);
    const over256 = `aq:${"a".repeat(32)}:${"b".repeat(32)}:${"c".repeat(188)}`;
    const combinedAmbient = JSON.stringify({
      v: 1,
      refs: [
        makeRef(0), // duplicate of explicit -> silent
        "bad-secret-element", // invalid #1
        42, // invalid #2
        over256, // invalid #3
        makeRef(14), // fits slot 15
        makeRef(14), // duplicate ambient -> silent
        makeRef(15), // fits slot 16
        makeRef(16), // overflow #1
        makeRef(16), // duplicate overflow -> counted once
        makeRef(17), // overflow #2
      ],
    });
    const expectedCombinedWarning =
      "sorage: warning: AQUARIUM_CONTEXT dropped 3 invalid and 2 overflowing reference(s)";
    const expectedFinal16 = [...explicit14, makeRef(14), makeRef(15)];

    for (const jsonMode of [false, true]) {
      const jsonFlag = jsonMode ? ["--json"] : [];
      const sendCombined = runWithEnv(
        ["send", "--as", "alpha", "--to", "beta", "--title", "Combined", "--body", "b", ...explicitFlags, ...jsonFlag],
        combinedAmbient,
      );
      expect(sendCombined.code).toBe(0);
      expect(nonEmptyLines(sendCombined.stderr)).toEqual([expectedCombinedWarning]);
      expect(sendCombined.stderr).not.toContain("bad-secret-element");
      if (jsonMode) {
        const id = parseOkData<{ handoffs: Array<{ handoffId: string }> }>(sendCombined).handoffs[0]
          ?.handoffId as string;
        expect(parseOkData<HandoffView>(runWithEnv(["get", id, "--as-user", "--json"])).context_refs).toEqual(
          expectedFinal16,
        );
      }

      const memoCombined = runWithEnv(
        ["memo", "add", "--project", "alpha", "--title", "Combined", "--body", "b", ...explicitFlags, ...jsonFlag],
        combinedAmbient,
      );
      expect(memoCombined.code).toBe(0);
      expect(nonEmptyLines(memoCombined.stderr)).toEqual([expectedCombinedWarning]);
      expect(memoCombined.stderr).not.toContain("bad-secret-element");
      if (jsonMode) {
        expect(parseOkData<MemoReceipt>(memoCombined).memo.context_refs).toEqual(expectedFinal16);
      }
    }

    // Ensure workspace remained cleanly isolated (sanity check on f.home).
    expect(f.projectId("alpha")).toBeTruthy();
  });

  it("never reads AQUARIUM_CONTEXT under --replay-only or on non-create commands, and rejects --context-ref on other commands", () => {
    const f = setupWorkspace();
    const sendKey = randomUUID();
    const memoKey = randomUUID();

    // Create initial keyed Handoff and Memo with explicit refs.
    const firstSend = parseOkData<{ handoffs: Array<{ handoffId: string }>; replayed: boolean }>(
      runWithEnv([
        "send",
        "--as",
        "alpha",
        "--to",
        "beta",
        "--title",
        "Keyed send",
        "--body",
        "Keyed send body",
        "--idempotency-key",
        sendKey,
        "--context-ref",
        REF_GIT_REPO,
        "--context-ref",
        REF_FOREIGN_LOCK,
        "--json",
      ]),
    );
    expect(firstSend.replayed).toBe(false);
    const handoffId = firstSend.handoffs[0]?.handoffId as string;

    const firstMemo = parseOkData<MemoReceipt>(
      runWithEnv([
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "Keyed memo",
        "--body",
        "Keyed memo body",
        "--idempotency-key",
        memoKey,
        "--context-ref",
        REF_PODWAY,
        "--context-ref",
        REF_FOREIGN_LOCK,
        "--json",
      ]),
    );
    expect(firstMemo.replayed).toBe(false);
    expect(firstMemo.memo.context_refs).toEqual([REF_PODWAY, REF_FOREIGN_LOCK]);

    // --replay-only with broken AQUARIUM_CONTEXT MUST NOT read it and MUST emit ZERO stderr warnings.
    for (const badEnv of ["{broken-json", "x".repeat(5000)]) {
      const sendReplayOnly = runWithEnv(
        [
          "send",
          "--as",
          "alpha",
          "--to",
          "beta",
          "--title",
          "Keyed send",
          "--body",
          "Keyed send body",
          "--idempotency-key",
          sendKey,
          "--replay-only",
          "--context-ref",
          REF_MULGAE,
          "--json",
        ],
        badEnv,
      );
      expect(sendReplayOnly.code).toBe(0);
      expect(sendReplayOnly.stderr).toBe("");
      const replayedSend = parseOkData<{ handoffs: Array<{ handoffId: string }>; replayed: boolean }>(sendReplayOnly);
      expect(replayedSend.replayed).toBe(true);
      expect(replayedSend.handoffs[0]?.handoffId).toBe(handoffId);

      const memoReplayOnly = runWithEnv(
        [
          "memo",
          "add",
          "--project",
          "alpha",
          "--title",
          "Keyed memo",
          "--body",
          "Keyed memo body",
          "--idempotency-key",
          memoKey,
          "--replay-only",
          "--context-ref",
          REF_MULGAE,
          "--json",
        ],
        badEnv,
      );
      expect(memoReplayOnly.code).toBe(0);
      expect(memoReplayOnly.stderr).toBe("");
      const replayedMemo = parseOkData<MemoReceipt>(memoReplayOnly);
      expect(replayedMemo.replayed).toBe(true);
      expect(replayedMemo.memo.context_refs).toEqual([REF_PODWAY, REF_FOREIGN_LOCK]);
    }

    // Execute-mode keyed replay with altered/empty refs & altered ambient returns first-recorded context_refs with zero conflict.
    const sendExecuteReplay = runWithEnv(
      [
        "send",
        "--as",
        "alpha",
        "--to",
        "beta",
        "--title",
        "Keyed send",
        "--body",
        "Keyed send body",
        "--idempotency-key",
        sendKey,
        "--context-ref",
        REF_MULGAE,
        "--json",
      ],
      JSON.stringify({ v: 1, refs: [REF_GIT_WORKTREE] }),
    );
    expect(sendExecuteReplay.code).toBe(0);
    expect(sendExecuteReplay.stderr).toBe("");
    expect(parseOkData<{ replayed: boolean }>(sendExecuteReplay).replayed).toBe(true);
    expect(parseOkData<HandoffView>(runWithEnv(["get", handoffId, "--as-user", "--json"])).context_refs).toEqual([
      REF_GIT_REPO,
      REF_FOREIGN_LOCK,
    ]);

    const memoExecuteReplay = runWithEnv(
      [
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "Keyed memo",
        "--body",
        "Keyed memo body",
        "--idempotency-key",
        memoKey,
        "--json",
      ],
      JSON.stringify({ v: 1, refs: [REF_GIT_WORKTREE] }),
    );
    expect(memoExecuteReplay.code).toBe(0);
    expect(memoExecuteReplay.stderr).toBe("");
    const replayedMemoExec = parseOkData<MemoReceipt>(memoExecuteReplay);
    expect(replayedMemoExec.replayed).toBe(true);
    expect(replayedMemoExec.memo.context_refs).toEqual([REF_PODWAY, REF_FOREIGN_LOCK]);

    // Other CLI commands ignore AQUARIUM_CONTEXT completely (zero stderr warnings).
    for (const argv of [
      ["get", handoffId, "--as-user", "--json"],
      ["inbox", "--as", "beta", "--json"],
      ["outbox", "--as", "alpha", "--json"],
      ["memo", "list", "--project", "alpha", "--json"],
      ["memo", "show", firstMemo.memo.id, "--json"],
      ["memo", "update", firstMemo.memo.id, "--title", "Keyed memo edited", "--expected-row-version", "1", "--json"],
    ]) {
      const res = runWithEnv(argv, "{broken-ambient-json");
      expect(res.code, argv.join(" ")).toBe(0);
      expect(res.stderr, argv.join(" ")).toBe("");
    }

    // Other CLI commands reject --context-ref with usage error exit 2.
    for (const argv of [
      ["inbox", "--as", "beta", "--context-ref", REF_PODWAY],
      ["outbox", "--as", "alpha", "--context-ref", REF_PODWAY],
      ["get", handoffId, "--as-user", "--context-ref", REF_PODWAY],
      ["revise", handoffId, "--as", "alpha", "--body", "v2", "--context-ref", REF_PODWAY],
      ["memo", "list", "--project", "alpha", "--context-ref", REF_PODWAY],
      ["memo", "show", firstMemo.memo.id, "--context-ref", REF_PODWAY],
      ["memo", "update", firstMemo.memo.id, "--title", "x", "--expected-row-version", "2", "--context-ref", REF_PODWAY],
    ]) {
      const res = runWithEnv(argv);
      expect(res.code, argv.join(" ")).toBe(2);
    }

    expect(f.home).toBeTruthy();
  });

  it("replays a legacy unexpired pre-M14 Memo receipt lacking context_refs as context_refs: [] (CTX-004, §44.4)", () => {
    const f = setupWorkspace();
    const projectId = f.projectId("alpha");
    const legacyKey = randomUUID();
    const legacyMemoId = randomUUID();
    const title = "Legacy unexpired receipt";
    const body = "Recorded before M14";
    const now = "2026-12-20T00:00:00.000Z";
    const futureExpiry = "2099-01-01T00:00:00.000Z";

    const digest = composeMemoRequestDigest(
      { kind: "add", operation: "add", installationId: f.installationId, projectId, title },
      { present: true, source: memoTextBodySource(body) },
    );
    expect(digest.ok).toBe(true);
    if (!digest.ok) return;

    // Seed a legacy pre-M14 receipt row whose response_json omits `context_refs` entirely.
    const legacyReceiptJson = JSON.stringify({
      memo: {
        id: legacyMemoId,
        projectId,
        title,
        body,
        state: "open",
        rowVersion: 1,
        createdAt: now,
        updatedAt: now,
        createdBy: { kind: "user", id: null },
        updatedBy: { kind: "user", id: null },
        closedAt: null,
        closedBy: null,
      },
      changed: true,
      replayed: false,
    });
    f.db
      .prepare(
        "INSERT INTO idempotency_keys (key, scope, request_hash, response_json, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)",
      )
      .run(legacyKey, `memo:${f.installationId}:user`, digest.value.digest, legacyReceiptJson, now, futureExpiry);

    // Replay in both --replay-only and execute modes (even with new --context-ref supplied): returns context_refs: [].
    for (const extraArgs of [["--replay-only"], ["--context-ref", REF_PODWAY]]) {
      const res = runWithEnv([
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        title,
        "--body",
        body,
        "--idempotency-key",
        legacyKey,
        ...extraArgs,
        "--json",
      ]);
      expect(res.code, extraArgs.join(" ")).toBe(0);
      expect(res.stderr).toBe("");
      const replayed = parseOkData<MemoReceipt>(res);
      expect(replayed.replayed).toBe(true);
      expect(replayed.memo.id).toBe(legacyMemoId);
      expect(replayed.memo.context_refs).toEqual([]);
    }
  });

  it("supports file-based send with repeatable --context-ref", () => {
    const f = setupWorkspace();
    const docPath = join(f.alphaDir, "spec.md");
    writeFileSync(docPath, "# File handoff\n");

    const res = runWithEnv([
      "send",
      "--as",
      "alpha",
      "--to",
      "beta",
      "--title",
      "File send with refs",
      "--file",
      docPath,
      "--allow-external-source",
      "--context-ref",
      REF_GIT_REPO,
      "--context-ref",
      REF_FOREIGN_LOCK,
      "--json",
    ]);
    const id = parseOkData<{ handoffs: Array<{ handoffId: string }> }>(res).handoffs[0]?.handoffId as string;
    const view = parseOkData<HandoffView>(runWithEnv(["get", id, "--as-user", "--json"]));
    expect(view.context_refs).toEqual([REF_GIT_REPO, REF_FOREIGN_LOCK]);
  });
});
