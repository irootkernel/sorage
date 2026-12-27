import { type ChildProcess, spawn } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Memo, MemoReceipt } from "../../packages/core/src/index";
import { buildMemoMultipart, cliJson, jsonOf, sendHttp, startIsolatedDaemon } from "./daemon-http-helpers";
import { spawnSync } from "node:child_process";
import { BINARY, registerCleanup, runCleanups } from "./helpers";

function cliJsonLarge<T = Record<string, unknown>>(
  args: string[],
  options: { home: string; cwd?: string | undefined },
): T {
  const result = spawnSync(BINARY, [...args, "--json"], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
    cwd: options.cwd ?? options.home,
    env: { ...process.env, SORAGE_HOME: options.home, SORAGE_TEST_REQUEST_ID: undefined },
  });
  expect(result.status, `${args.join(" ")}: ${result.stderr}`).toBe(0);
  return (JSON.parse(result.stdout) as { data: T }).data;
}

/**
 * M15 size-cap abolition and 16 KiB write-routing qualification (EPIC-030,
 * TASK-201, ADR-0046): verifies 20 KiB reader-visible file-backed routing
 * across Handoff, Memo, Channel, and Exchange; 2 MiB streamed CLI and HTTP
 * Memo multipart imports alongside the 512 KiB buffered JSON guard; and
 * lifted Exchange, Channel, Memo, and Handoff events bounds across CLI, HTTP,
 * and compiled MCP.
 */

const TWENTY_KIB = 20_480;
const TWO_MIB = 2 * 1024 * 1024;
const JSON_GUARD = 524_288;

afterEach(() => runCleanups());

function exactText(bytes: number, marker: string): string {
  const suffix = `\n${marker}\n`;
  const padLen = bytes - Buffer.byteLength(suffix, "utf8");
  expect(padLen).toBeGreaterThan(0);
  const text = `${"a".repeat(padLen)}${suffix}`;
  expect(Buffer.byteLength(text, "utf8")).toBe(bytes);
  return text;
}

function sha256(input: string | Buffer): string {
  return createHash("sha256").update(input).digest("hex");
}

interface CompiledMcp {
  call<T>(toolName: string, args: Record<string, unknown>): Promise<T>;
  close(): Promise<void>;
}

async function startCompiledMcp(home: string, cwd: string): Promise<CompiledMcp> {
  const child: ChildProcess = spawn(BINARY, ["mcp"], {
    cwd,
    env: { ...process.env, SORAGE_HOME: home },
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
        reject(new Error(`MCP ${method} timed out: ${stderr.slice(0, 400)}`));
      }, 20_000);
      pending.set(id, (msg) => {
        clearTimeout(timer);
        resolveReq(msg);
      });
      child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", id, method, params })}\n`);
    });
  registerCleanup(() => {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
  });
  const init = await request("initialize", {
    protocolVersion: "2025-11-25",
    capabilities: {},
    clientInfo: { name: "m15-size-cap-e2e", version: "1.0.0" },
  });
  expect(init.result).toBeDefined();
  child.stdin?.write(`${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized", params: {} })}\n`);
  return {
    async call<T>(toolName: string, args: Record<string, unknown>): Promise<T> {
      const answer = await request("tools/call", { name: toolName, arguments: args });
      const result = answer.result as {
        isError: boolean;
        structuredContent: { ok: boolean; data: T };
      };
      expect(result, JSON.stringify(answer)).toBeDefined();
      expect(result.isError, JSON.stringify(result)).toBe(false);
      expect(result.structuredContent.ok).toBe(true);
      return result.structuredContent.data;
    },
    async close() {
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
    },
  };
}

async function setupFixture(prefix: string) {
  const env = await startIsolatedDaemon(prefix);
  const alphaDir = join(env.home, "alpha");
  const betaDir = join(env.home, "beta");
  mkdirSync(alphaDir, { recursive: true });
  mkdirSync(betaDir, { recursive: true });
  const alphaId = cliJson<{ project: { id: string } }>(["project", "add", "--name", "Alpha", "--dir", alphaDir], {
    home: env.home,
    cwd: alphaDir,
  }).project.id;
  cliJson(["project", "add", "--name", "Beta", "--dir", betaDir], { home: env.home, cwd: betaDir });
  return { ...env, alphaDir, betaDir, alphaId };
}

describe("M15 size-cap abolition and 16 KiB write routing (compiled binary)", () => {
  it("routes new 20 KiB UTF-8 writes to file-backed storage across Handoff, Memo, Channel, and Exchange", async () => {
    const f = await setupFixture("m15-20k-");

    // Handoff: storageKey != null, fetch and HTTP content return exact 20 KiB.
    const handoffText = exactText(TWENTY_KIB, "M15_HANDOFF_20K_END");
    const handoffFile = join(f.alphaDir, "handoff-20k.md");
    writeFileSync(handoffFile, handoffText, "utf8");
    const sent = cliJson<{ handoffs: Array<{ handoffId: string; storageKey: string | null }> }>(
      ["send", "--to", "beta", "--title", "20K Handoff", "--file", handoffFile],
      { home: f.home, cwd: f.alphaDir },
    ).handoffs[0];
    expect(sent?.storageKey).not.toBeNull();
    const fetched = cliJson<{ localPath: string }>(["fetch", sent?.handoffId ?? ""], {
      home: f.home,
      cwd: f.betaDir,
    });
    expect(readFileSync(fetched.localPath, "utf8")).toBe(handoffText);
    const httpContent = await sendHttp(f.uds, `/api/v1/handoffs/${sent?.handoffId ?? ""}/artifact/content?as=beta`);
    expect(httpContent.status).toBe(200);
    expect(httpContent.body).toBe(handoffText);

    // Memo: file-backed content_records row, exact memo show, literal --query matches tail marker.
    const memoNeedle = "M15_MEMO_20K_NEEDLE";
    const memoText = exactText(TWENTY_KIB, memoNeedle);
    const memoFile = join(f.alphaDir, "memo-20k.md");
    writeFileSync(memoFile, memoText, "utf8");
    const memo = cliJson<MemoReceipt>(
      ["memo", "add", "--project", "alpha", "--title", "20K Memo", "--body-file", memoFile],
      { home: f.home, cwd: f.alphaDir },
    ).memo;
    expect(cliJson<Memo>(["memo", "show", memo.id], { home: f.home }).body).toBe(memoText);
    const matchedMemos = cliJson<{ items: Array<{ id: string }> }>(
      ["memo", "list", "--project", "alpha", "--query", memoNeedle],
      { home: f.home },
    );
    expect(matchedMemos.items.map((item) => item.id)).toEqual([memo.id]);

    // Channel: bodyPath populated alongside exact 20 KiB body.
    const chanText = exactText(TWENTY_KIB, "M15_CHANNEL_20K_END");
    const chanFile = join(f.alphaDir, "chan-20k.md");
    writeFileSync(chanFile, chanText, "utf8");
    cliJson(["channel", "create", "c20k"], { home: f.home });
    cliJson(["channel", "add", "c20k", "worker", "--role", "worker"], { home: f.home });
    cliJson(["channel", "post", "c20k", "--from", "worker", "--kind", "report", "--body-file", chanFile], {
      home: f.home,
      cwd: f.alphaDir,
    });
    const chanMsgs = cliJson<{ items: Array<{ body: string; bodyPath: string | null; bodyPending: boolean }> }>(
      ["channel", "messages", "c20k"],
      { home: f.home },
    ).items;
    expect(chanMsgs).toHaveLength(1);
    expect(chanMsgs[0]?.bodyPending).toBe(false);
    expect(chanMsgs[0]?.bodyPath).toContain("content/channel/");
    expect(readFileSync(chanMsgs[0]?.bodyPath ?? "", "utf8")).toBe(chanText);
    expect(chanMsgs[0]?.body).toBe(chanText);

    // Exchange: send and report route 20 KiB bodies to state/ working files and read back via material-read.
    const ex = cliJson<{ exchangeId: string }>(
      [
        "exchange",
        "create",
        "--member",
        "beta",
        "--goal",
        "20K routing check",
        "--criterion",
        "File-backed working content",
        "--operation-id",
        "c-20k",
      ],
      { home: f.home, cwd: f.alphaDir },
    );
    const alphaClaim = cliJson<{ claimId: string }>(["exchange", "join", ex.exchangeId], {
      home: f.home,
      cwd: f.alphaDir,
    }).claimId;
    const req = cliJson<{ requestId: string }>(
      [
        "exchange",
        "request",
        ex.exchangeId,
        "--claim",
        alphaClaim,
        "--assignee",
        "beta",
        "--condition",
        "Return 20K report",
        "--criterion",
        "Exact bytes",
        "--operation-id",
        "req-20k",
      ],
      { home: f.home, cwd: f.alphaDir },
    );
    const betaClaim = cliJson<{ claimId: string }>(["exchange", "join", ex.exchangeId], {
      home: f.home,
      cwd: f.betaDir,
    }).claimId;
    const sendText = exactText(TWENTY_KIB, "M15_EX_SEND_20K_END");
    const sendFile = join(f.alphaDir, "ex-send-20k.txt");
    writeFileSync(sendFile, sendText, "utf8");
    const sentEx = cliJson<{ materialId: string }>(
      ["exchange", "send", ex.exchangeId, "--claim", alphaClaim, "--operation-id", "send-20k", "--file", sendFile],
      { home: f.home, cwd: f.alphaDir },
    );
    const reportText = exactText(TWENTY_KIB, "M15_EX_REPORT_20K_END");
    const reportFile = join(f.betaDir, "ex-report-20k.txt");
    writeFileSync(reportFile, reportText, "utf8");
    const repEx = cliJson<{ materialId: string }>(
      [
        "exchange",
        "report",
        ex.exchangeId,
        "--claim",
        betaClaim,
        "--request",
        req.requestId,
        "--assignment-version",
        "1",
        "--operation-id",
        "rep-20k",
        "--file",
        reportFile,
      ],
      { home: f.home, cwd: f.betaDir },
    );

    for (const [materialId, expected] of [
      [sentEx.materialId, sendText],
      [repEx.materialId, reportText],
    ] as const) {
      const read = cliJson<{ bytes: string; end: boolean }>(
        ["exchange", "material-read", ex.exchangeId, materialId, "--offset", "0", "--limit", "65536"],
        { home: f.home, cwd: f.alphaDir },
      );
      expect(read.end).toBe(true);
      expect(Buffer.from(read.bytes, "base64").toString("utf8")).toBe(expected);
    }

    const db = new DatabaseSync(join(f.home, "state", "sorage.sqlite3"), { readOnly: true });
    try {
      const memoContent = db
        .prepare(
          "SELECT c.inline_text, c.storage_key FROM project_memos m JOIN content_records c ON c.id = m.content_record_id WHERE m.id = ?",
        )
        .get(memo.id) as { inline_text: string | null; storage_key: string | null };
      expect(memoContent.inline_text).toBeNull();
      expect(memoContent.storage_key).toMatch(/^content\/memo\//);

      const exRows = db
        .prepare("SELECT inline_text, storage_key, size_bytes FROM exchange_working_content WHERE exchange_id = ?")
        .all(ex.exchangeId) as Array<{ inline_text: string | null; storage_key: string | null; size_bytes: number }>;
      expect(exRows).toHaveLength(2);
      for (const row of exRows) {
        expect(row.size_bytes).toBe(TWENTY_KIB);
        expect(row.inline_text).toBeNull();
        expect(row.storage_key).toMatch(/^content\//);
      }
    } finally {
      db.close();
    }
  });

  it("streams 2 MiB CLI Handoff/Memo file imports and HTTP Memo multipart while retaining 413 MEMO_TOO_LARGE on >512 KiB JSON", async () => {
    const f = await setupFixture("m15-2m-");
    const bigText = exactText(TWO_MIB, "M15_TWO_MIB_TAIL");
    const bigHash = sha256(bigText);
    const bigFile = join(f.alphaDir, "big-2m.md");
    writeFileSync(bigFile, bigText, "utf8");

    // Streamed CLI Handoff file import.
    const sent = cliJson<{ handoffs: Array<{ handoffId: string; storageKey: string | null }> }>(
      ["send", "--to", "beta", "--title", "2M Handoff", "--file", bigFile],
      { home: f.home, cwd: f.alphaDir },
    ).handoffs[0];
    expect(sent?.storageKey).not.toBeNull();
    const fetched = cliJson<{ localPath: string }>(["fetch", sent?.handoffId ?? ""], {
      home: f.home,
      cwd: f.betaDir,
    });
    expect(sha256(readFileSync(fetched.localPath))).toBe(bigHash);

    // Streamed CLI Memo file import (>1 MiB stdout uses explicit maxBuffer).
    const cliMemo = cliJsonLarge<MemoReceipt>(
      ["memo", "add", "--project", "alpha", "--title", "2M CLI Memo", "--body-file", bigFile],
      { home: f.home, cwd: f.alphaDir },
    ).memo;
    expect(sha256(cliJsonLarge<Memo>(["memo", "show", cliMemo.id], { home: f.home }).body)).toBe(bigHash);

    // Buffered JSON > 512 KiB remains refused with 413 MEMO_TOO_LARGE.
    const overJsonGuard = "j".repeat(JSON_GUARD + 16);
    const jsonRefusal = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { projectId: f.alphaId, title: "Too big JSON", body: overJsonGuard },
    });
    expect(jsonRefusal.status).toBe(413);
    expect(jsonOf(jsonRefusal)).toMatchObject({ ok: false, error: { code: "MEMO_TOO_LARGE" } });

    // Streamed HTTP MemoAddMultipart & MemoUpdateMultipart with 2 MiB bodies.
    const addMp = buildMemoMultipart({ projectId: f.alphaId, title: "2M MP Memo" }, bigText);
    const addRes = await sendHttp(f.uds, "/api/v1/memos", {
      method: "POST",
      headers: { "idempotency-key": randomUUID() },
      contentType: addMp.contentType,
      rawBody: addMp.payload,
    });
    expect(addRes.status, addRes.body).toBe(200);
    const mpMemoId = jsonOf<{ data: MemoReceipt }>(addRes).data.memo.id;
    expect(sha256(jsonOf<{ data: MemoReceipt }>(addRes).data.memo.body)).toBe(bigHash);

    const updatedText = exactText(TWO_MIB, "M15_TWO_MIB_UPDATED_TAIL");
    const updatedHash = sha256(updatedText);
    const patchMp = buildMemoMultipart({ title: "2M MP Updated", expectedRowVersion: 1 }, updatedText);
    const patchRes = await sendHttp(f.loopback, `/api/v1/memos/${mpMemoId}`, {
      method: "PATCH",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      contentType: patchMp.contentType,
      rawBody: patchMp.payload,
    });
    expect(patchRes.status, patchRes.body).toBe(200);
    expect(sha256(cliJsonLarge<Memo>(["memo", "show", mpMemoId], { home: f.home }).body)).toBe(updatedHash);
  });

  it("honors lifted goal, summary, ack note, post ref, memo query, >200 limits, and >50 events across CLI, HTTP, and MCP", async () => {
    const f = await setupFixture("m15-caps-");

    // Exchange: >8,192 B goal and >65,536 B propose --summary.
    const longGoal = exactText(9_000, "M15_LONG_GOAL_END");
    const longSummary = exactText(70_000, "M15_LONG_SUMMARY_END");
    const ex = cliJson<{ exchangeId: string }>(
      [
        "exchange",
        "create",
        "--member",
        "beta",
        "--goal",
        longGoal,
        "--criterion",
        "Long goal and summary accepted",
        "--operation-id",
        "c-long",
      ],
      { home: f.home, cwd: f.alphaDir },
    );
    const alphaClaim = cliJson<{ claimId: string }>(["exchange", "join", ex.exchangeId], {
      home: f.home,
      cwd: f.alphaDir,
    }).claimId;
    const proposed = cliJson<{ proposalVersion: number }>(
      [
        "exchange",
        "propose",
        ex.exchangeId,
        "--claim",
        alphaClaim,
        "--roster-version",
        "1",
        "--work-revision",
        "1",
        "--summary",
        longSummary,
        "--criterion",
        "Long goal and summary accepted",
        "--operation-id",
        "prop-long",
      ],
      { home: f.home, cwd: f.alphaDir },
    );
    expect(proposed.proposalVersion).toBe(1);
    const inspected = cliJson<{ goal: string; proposal: { summary: string } }>(["exchange", "inspect", ex.exchangeId], {
      home: f.home,
      cwd: f.alphaDir,
    });
    expect(inspected.goal).toBe(longGoal);
    expect(inspected.proposal.summary).toBe(longSummary);

    // Channel: >800 B --ref and >8,000 B ack --note.
    const longRef = `ref-${"r".repeat(1_000)}`;
    const longNote = `note-${"n".repeat(9_000)}`;
    cliJson(["channel", "create", "caps"], { home: f.home });
    cliJson(["channel", "add", "caps", "worker", "--role", "worker"], { home: f.home });
    const posted = cliJson<{ message: { seq: number; ref: string } }>(
      ["channel", "post", "caps", "--from", "worker", "--kind", "report", "--ref", longRef, "--body", "hi"],
      { home: f.home },
    );
    expect(posted.message.ref).toBe(longRef);
    const acked = cliJson<{ handled: number[]; alreadyHandled: number[]; note: string | null }>(
      ["channel", "ack", "caps", String(posted.message.seq), "--note", longNote],
      { home: f.home },
    );
    expect(acked.handled).toEqual([posted.message.seq]);
    expect(acked.note).toBe(longNote);

    // Memo: >800 B --query matches verbatim.
    const longQuery = `q-${"m".repeat(1_000)}`;
    const queriedMemo = cliJson<MemoReceipt>(
      ["memo", "add", "--project", "alpha", "--title", "Long query target", "--body", `before ${longQuery} after`],
      { home: f.home },
    ).memo;
    const foundByLongQuery = cliJson<{ items: Array<{ id: string }> }>(
      ["memo", "list", "--project", "alpha", "--query", longQuery],
      { home: f.home },
    );
    expect(foundByLongQuery.items.map((item) => item.id)).toEqual([queriedMemo.id]);

    // Seed 205 Memos, 205 Channel messages, 205 Exchange messages, and 60 Handoff events directly for fast non-vacuous >200 / >50 proof.
    const handoffId = cliJson<{ handoffs: Array<{ handoffId: string }> }>(
      ["send", "--to", "beta", "--title", "Many events", "--body", "seed"],
      { home: f.home, cwd: f.alphaDir },
    ).handoffs[0]?.handoffId as string;

    const db = new DatabaseSync(join(f.home, "state", "sorage.sqlite3"));
    try {
      db.exec("PRAGMA foreign_keys = ON");
      db.exec("BEGIN");
      const now = "2026-12-27T08:00:00.000Z";
      const channelRow = db.prepare("SELECT id FROM channels WHERE name = 'caps'").get() as { id: string };
      const insertContent = db.prepare(
        "INSERT INTO content_records (id, inline_text, storage_key, size_bytes, sha256, materialized, created_at) VALUES (?, ?, NULL, ?, ?, 1, ?)",
      );
      const insertMemo = db.prepare(
        `INSERT INTO project_memos (id, project_id, title, content_record_id, state, row_version, created_at, updated_at, created_by, updated_by, closed_at, closed_by, context_refs_json)
         VALUES (?, ?, ?, ?, 'open', 1, ?, ?, '{"kind":"user","id":null}', '{"kind":"user","id":null}', NULL, NULL, '[]')`,
      );
      const insertChanMsg = db.prepare(
        `INSERT INTO channel_messages (channel_id, seq, sender_handle, kind, to_handle, ref, content_record_id, handled, handled_at, handle_note, created_at)
         VALUES (?, ?, 'worker', 'report', NULL, NULL, ?, 0, NULL, NULL, ?)`,
      );
      for (let i = 0; i < 205; i++) {
        const ts = new Date(Date.parse(now) + i).toISOString();
        const mBody = `seed memo ${i}`;
        const mcId = randomUUID();
        insertContent.run(mcId, mBody, Buffer.byteLength(mBody, "utf8"), sha256(mBody), ts);
        insertMemo.run(randomUUID(), f.alphaId, `Seed ${i}`, mcId, ts, ts);

        const cBody = `seed chan ${i}`;
        const ccId = randomUUID();
        insertContent.run(ccId, cBody, Buffer.byteLength(cBody, "utf8"), sha256(cBody), ts);
        insertChanMsg.run(channelRow.id, i + 2, ccId, ts);
      }

      const insertExContent = db.prepare(
        "INSERT INTO exchange_working_content (id, exchange_id, inline_text, storage_key, size_bytes, sha256, materialized) VALUES (?, ?, ?, NULL, ?, ?, 1)",
      );
      const insertExMaterial = db.prepare(
        "INSERT INTO exchange_materials (exchange_id, id, owner_project_id, kind, content_id, size_bytes, sha256, scope_json, available, retired) VALUES (?, ?, ?, 'body', ?, ?, ?, NULL, 1, 0)",
      );
      const insertExMsg = db.prepare(
        "INSERT INTO exchange_messages (exchange_id, seq, sender_id, recipient_id, kind, reply_to, material_id, request_id, report_version, created_at) VALUES (?, ?, ?, NULL, 'information', NULL, ?, NULL, NULL, ?)",
      );
      for (let seq = 1; seq <= 205; seq++) {
        const ts = new Date(Date.parse(now) + seq).toISOString();
        const eBody = `ex ${seq}`;
        const eContentId = randomUUID();
        const eMatId = randomUUID();
        const eHash = sha256(eBody);
        insertExContent.run(eContentId, ex.exchangeId, eBody, Buffer.byteLength(eBody, "utf8"), eHash);
        insertExMaterial.run(ex.exchangeId, eMatId, f.alphaId, eContentId, Buffer.byteLength(eBody, "utf8"), eHash);
        insertExMsg.run(ex.exchangeId, seq, f.alphaId, eMatId, ts);
      }
      db.prepare("UPDATE exchanges SET last_seq = 205 WHERE id = ?").run(ex.exchangeId);

      const insertEvent = db.prepare(
        "INSERT INTO events (id, handoff_id, memo_id, event_type, actor_kind, actor_id, row_version, metadata_json, created_at) VALUES (?, ?, NULL, 'HANDOFF_PINNED', 'user', NULL, 1, '{}', ?)",
      );
      for (let i = 0; i < 60; i++) {
        insertEvent.run(randomUUID(), handoffId, new Date(Date.parse(now) + i).toISOString());
      }
      db.exec("COMMIT");
      expect(db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);
    } finally {
      db.close();
    }

    // CLI + HTTP >200 list limits.
    expect(
      cliJson<{ items: unknown[] }>(["memo", "list", "--project", "alpha", "--limit", "205"], { home: f.home }).items,
    ).toHaveLength(205);
    const httpMemos = await sendHttp(f.uds, `/api/v1/memos?projectId=${f.alphaId}&limit=205`);
    expect(httpMemos.status, httpMemos.body).toBe(200);
    expect(jsonOf<{ data: { items: unknown[] } }>(httpMemos).data.items).toHaveLength(205);

    expect(
      cliJson<{ items: unknown[] }>(["channel", "messages", "caps", "--all", "--limit", "205"], { home: f.home }).items,
    ).toHaveLength(205);
    const httpChanMsgs = await sendHttp(f.uds, "/api/v1/channels/caps/messages?all=true&limit=205");
    expect(httpChanMsgs.status, httpChanMsgs.body).toBe(200);
    expect(jsonOf<{ data: { items: unknown[] } }>(httpChanMsgs).data.items).toHaveLength(205);

    expect(
      cliJson<{ messages: unknown[] }>(["exchange", "history", ex.exchangeId, "--limit", "205"], {
        home: f.home,
        cwd: f.alphaDir,
      }).messages,
    ).toHaveLength(205);

    // CLI + HTTP >50 events limit.
    expect(cliJson<unknown[]>(["events", handoffId, "--as-user", "--limit", "60"], { home: f.home })).toHaveLength(60);
    const httpEvents = await sendHttp(f.uds, `/api/v1/handoffs/${handoffId}/events?asUser=true&limit=60`);
    expect(httpEvents.status, httpEvents.body).toBe(200);
    expect(jsonOf<{ data: unknown[] }>(httpEvents).data).toHaveLength(60);

    // Compiled MCP handoff_events (limit 60) and exchange_history (limit 205).
    const mcp = await startCompiledMcp(f.home, f.alphaDir);
    try {
      const mcpEvents = await mcp.call<unknown[]>("handoff_events", {
        handoffId,
        limit: 60,
        cwd: f.alphaDir,
      });
      expect(mcpEvents).toHaveLength(60);
      const mcpHistory = await mcp.call<{ messages: unknown[] }>("exchange_history", {
        exchangeId: ex.exchangeId,
        limit: 205,
        cwd: f.alphaDir,
      });
      expect(mcpHistory.messages).toHaveLength(205);
    } finally {
      await mcp.close();
    }
  });
});
