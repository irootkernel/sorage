import { randomUUID } from "node:crypto";
import { mkdirSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Memo, MemoReceipt } from "../../packages/core/src/index";
import {
  apiTokenOf,
  buildMemoMultipart,
  cliJson,
  freePort,
  jsonOf,
  sendHttp,
  shortTempHome,
  startIsolatedDaemon,
} from "./daemon-http-helpers";
import { registerCleanup, runCleanups, sorage } from "./helpers";

/**
 * AJ-21-B (re-homed in M13 EPIC-027 TASK-187 under ADR-0043): HTTP and UDS Memo
 * lifecycle, search/pagination, observed-version conflict preservation, archived
 * Project boundaries, and `Idempotency-Mode: replay-only` recovery boundaries
 * (including daemon restart, expiry, restore-without-receipts, and failure paths)
 * against the compiled `dist/sorage` daemon (RET-004, RET-005, RET-007, MEM-007,
 * MEM-013).
 */
afterEach(() => runCleanups());

async function memoHttpFixture(prefix = "aj21-") {
  const env = await startIsolatedDaemon(prefix);
  const alphaDir = join(env.home, "alpha");
  const betaDir = join(env.home, "beta");
  mkdirSync(alphaDir, { recursive: true });
  mkdirSync(betaDir, { recursive: true });
  const alpha = cliJson<{ project: { id: string } }>(["project", "add", "--name", "Alpha", "--dir", alphaDir], {
    home: env.home,
    cwd: alphaDir,
  }).project.id;
  const beta = cliJson<{ project: { id: string } }>(["project", "add", "--name", "Beta", "--dir", betaDir], {
    home: env.home,
    cwd: betaDir,
  }).project.id;

  const inventory = (home = env.home) => {
    const db = new DatabaseSync(join(home, "state", "sorage.sqlite3"), { readOnly: true });
    try {
      return ["project_memos", "events", "idempotency_keys"].map((table) =>
        db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
      );
    } finally {
      db.close();
    }
  };
  const sql = (statement: string, ...values: Array<string | number>) => {
    const db = new DatabaseSync(join(env.home, "state", "sorage.sqlite3"));
    try {
      db.prepare(statement).run(...values);
    } finally {
      db.close();
    }
  };
  const show = (id: string): Memo => cliJson<Memo>(["memo", "show", id], { home: env.home });
  const addCli = (title: string, body = "", slug = "alpha"): Memo =>
    cliJson<MemoReceipt>(["memo", "add", "--project", slug, "--title", title, "--body", body], { home: env.home }).memo;

  return { ...env, alpha, beta, inventory, sql, show, addCli };
}

describe("AJ-21-B (re-homed HTTP/UDS): Memo lifecycle, conflicts, and replay-only recovery", () => {
  it("runs full JSON and multipart Memo CRUD, state filters, pagination, literal search, and Unicode/CRLF preservation over loopback and UDS", async () => {
    const f = await memoHttpFixture("aj21-crud-");

    // Create via loopback JSON with Korean, emoji, and untrusted HTML/Markdown preserved verbatim.
    const unicodeBody =
      "한글 😀\nSecond line\n<img src=https://attacker.invalid/a onerror=alert(1)>\n[unsafe](javascript:alert(1))\n![remote](https://attacker.invalid/b)";
    const createKey = randomUUID();
    const createdRes = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": createKey },
      body: { projectId: f.alpha, title: "한국어 reminder", body: unicodeBody },
    });
    expect(createdRes.status, createdRes.body).toBe(200);
    const created = jsonOf<{ ok: true; data: MemoReceipt }>(createdRes).data;
    expect(created.replayed).toBe(false);
    expect(created.memo.body).toBe(unicodeBody);
    expect(created.memo.state).toBe("open");
    expect(created.memo.rowVersion).toBe(1);
    const id = created.memo.id;

    // Multipart create over UDS client context in Beta succeeds cleanly with identical semantics.
    const mp = buildMemoMultipart({ projectId: f.beta, title: "Multipart CRLF" }, "one\r\n한글\r\n");
    const mpRes = await sendHttp(f.uds, "/api/v1/memos", {
      method: "POST",
      headers: { "idempotency-key": randomUUID() },
      contentType: mp.contentType,
      rawBody: mp.payload,
    });
    expect(mpRes.status, mpRes.body).toBe(200);
    const crlfMemo = jsonOf<{ data: MemoReceipt }>(mpRes).data.memo;
    expect(crlfMemo.body).toBe("one\r\n한글\r\n");

    // Title-only PATCH omits body and preserves exact CRLF bytes.
    const titlePatch = await sendHttp(f.uds, `/api/v1/memos/${crlfMemo.id}`, {
      method: "PATCH",
      headers: { "idempotency-key": randomUUID() },
      body: { title: "New CRLF title", expectedRowVersion: 1 },
    });
    expect(titlePatch.status, titlePatch.body).toBe(200);
    expect(f.show(crlfMemo.id)).toMatchObject({ title: "New CRLF title", body: "one\r\n한글\r\n", rowVersion: 2 });

    // Edit title, mark done, reopen, dismiss over HTTP/UDS and verify state filters.
    expect(
      (
        await sendHttp(f.loopback, `/api/v1/memos/${id}`, {
          method: "PATCH",
          bearer: f.token,
          headers: { "idempotency-key": randomUUID() },
          body: { title: "Edited", expectedRowVersion: 1 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await sendHttp(f.loopback, `/api/v1/memos/${id}/done`, {
          method: "POST",
          bearer: f.token,
          headers: { "idempotency-key": randomUUID() },
          body: { expectedRowVersion: 2 },
        })
      ).status,
    ).toBe(200);
    expect(f.show(id).state).toBe("done");

    const donePage = jsonOf<{ data: { items: Array<{ id: string }> } }>(
      await sendHttp(f.loopback, `/api/v1/memos?projectId=${f.alpha}&state=done`, { bearer: f.token }),
    ).data;
    expect(donePage.items.map((item) => item.id)).toEqual([id]);

    // Editing a closed Memo is refused before reopen.
    const editClosed = await sendHttp(f.loopback, `/api/v1/memos/${id}`, {
      method: "PATCH",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { title: "Blocked while done", expectedRowVersion: 3 },
    });
    expect(editClosed.status).toBe(409);

    expect(
      (
        await sendHttp(f.uds, `/api/v1/memos/${id}/reopen`, {
          method: "POST",
          headers: { "idempotency-key": randomUUID() },
          body: { expectedRowVersion: 3 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await sendHttp(f.uds, `/api/v1/memos/${id}/dismiss`, {
          method: "POST",
          headers: { "idempotency-key": randomUUID() },
          body: { expectedRowVersion: 4 },
        })
      ).status,
    ).toBe(200);

    const dismissedPage = jsonOf<{ data: { items: Array<{ id: string }> } }>(
      await sendHttp(f.uds, `/api/v1/memos?projectId=${f.alpha}&state=dismissed`),
    ).data;
    expect(dismissedPage.items.map((item) => item.id)).toEqual([id]);

    // After dismissing Alpha's sole Memo, Alpha's open Memo list is empty.
    const openAlphaPage = jsonOf<{ data: { items: Array<{ id: string }> } }>(
      await sendHttp(f.uds, `/api/v1/memos?projectId=${f.alpha}&state=open`),
    ).data;
    expect(openAlphaPage.items).toEqual([]);

    // Pagination across allProjects=true and literal search with +, &, ?, % characters.
    for (let index = 1; index <= 10; index++) f.addCli(`More ${index}`);
    f.addCli("Query a+b&c?d", "Special filter body", "beta");

    const page1 = jsonOf<{ data: { items: Array<{ id: string }>; nextCursor: string | null } }>(
      await sendHttp(f.loopback, "/api/v1/memos?allProjects=true&state=all&limit=10", { bearer: f.token }),
    ).data;
    expect(page1.items).toHaveLength(10);
    expect(page1.nextCursor).not.toBeNull();

    const page2 = jsonOf<{ data: { items: Array<{ id: string }>; nextCursor: string | null } }>(
      await sendHttp(
        f.loopback,
        `/api/v1/memos?allProjects=true&state=all&limit=10&cursor=${encodeURIComponent(page1.nextCursor ?? "")}`,
        { bearer: f.token },
      ),
    ).data;
    expect(page2.items).toHaveLength(3);
    expect(page2.nextCursor).toBeNull();

    const specialSearch = jsonOf<{ data: { items: Array<{ title: string }> } }>(
      await sendHttp(f.loopback, `/api/v1/memos?allProjects=true&state=all&query=${encodeURIComponent("a+b&c?d")}`, {
        bearer: f.token,
      }),
    ).data;
    expect(specialSearch.items).toHaveLength(1);
    expect(specialSearch.items[0]?.title).toBe("Query a+b&c?d");
  });

  it("enforces ROW_VERSION_CONFLICT without overwriting competing writes and enforces archived Project Memo rules", async () => {
    const f = await memoHttpFixture("aj21-conf-");
    const memo = f.addCli("Conflict target", "Initial body");

    // Competing CLI update moves rowVersion 1 -> 2.
    cliJson(["memo", "update", memo.id, "--body", "Other client", "--expected-row-version", "1"], { home: f.home });

    // Stale HTTP PATCH with expectedRowVersion=1 returns 409 ROW_VERSION_CONFLICT and preserves winning body.
    const stale = await sendHttp(f.loopback, `/api/v1/memos/${memo.id}`, {
      method: "PATCH",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { body: "Unsaved draft\n한글", expectedRowVersion: 1 },
    });
    expect(stale.status).toBe(409);
    expect(jsonOf(stale)).toMatchObject({ ok: false, error: { code: "ROW_VERSION_CONFLICT" } });
    expect(f.show(memo.id).body).toBe("Other client");

    // Explicit re-read and fresh mutation with expectedRowVersion=2 succeeds.
    const current = jsonOf<{ data: Memo }>(
      await sendHttp(f.loopback, `/api/v1/memos/${memo.id}`, { bearer: f.token }),
    ).data;
    expect(current.rowVersion).toBe(2);
    const fresh = await sendHttp(f.loopback, `/api/v1/memos/${memo.id}`, {
      method: "PATCH",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { body: "Unsaved draft\n한글", expectedRowVersion: 2 },
    });
    expect(fresh.status, fresh.body).toBe(200);
    expect(f.show(memo.id)).toMatchObject({ body: "Unsaved draft\n한글", rowVersion: 3 });

    // Archiving Project refuses new Memos and reopen with PROJECT_ARCHIVED (creating 0 rows), while allowing done on open Memos.
    cliJson(["project", "archive", "alpha", "--as-user"], { home: f.home });
    const beforeArchivedCreate = f.inventory();
    const blockedCreate = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { projectId: f.alpha, title: "Archived create", body: "Preserve this" },
    });
    expect(blockedCreate.status).toBe(409);
    expect(jsonOf(blockedCreate)).toMatchObject({ ok: false, error: { code: "PROJECT_ARCHIVED" } });
    expect(f.inventory()).toEqual(beforeArchivedCreate);

    const allowDone = await sendHttp(f.loopback, `/api/v1/memos/${memo.id}/done`, {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { expectedRowVersion: 3 },
    });
    expect(allowDone.status, allowDone.body).toBe(200);

    const blockedReopen = await sendHttp(f.loopback, `/api/v1/memos/${memo.id}/reopen`, {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { expectedRowVersion: 4 },
    });
    expect(blockedReopen.status).toBe(409);
    expect(jsonOf(blockedReopen)).toMatchObject({ ok: false, error: { code: "PROJECT_ARCHIVED" } });
  });

  it("enforces Idempotency-Mode: replay-only across daemon restart, never-arrived keys, expiry, conflicts, invalid auth, and unrelated writes", async () => {
    const f = await memoHttpFixture("aj21-rec-");

    // 1. Never-arrived key (persistence-before-dispatch crash): replay-only returns 409 MEMO_REPLAY_UNAVAILABLE with zero writes.
    const beforeNever = f.inventory();
    const neverArrived = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID(), "idempotency-mode": "replay-only" },
      body: { projectId: f.alpha, title: "Never arrived", body: "Original input" },
    });
    expect(neverArrived.status).toBe(409);
    expect(jsonOf(neverArrived)).toMatchObject({ ok: false, error: { code: "MEMO_REPLAY_UNAVAILABLE" } });
    expect(f.inventory()).toEqual(beforeNever);

    // 2. Committed execute followed by daemon restart: replay-only returns replayed=true with zero mutation.
    const keyA = randomUUID();
    const payloadA = { projectId: f.alpha, title: "Restart A", body: "Exact\nbody" };
    const execA = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": keyA, "idempotency-mode": "execute" },
      body: payloadA,
    });
    expect(execA.status).toBe(200);
    const afterExecA = f.inventory();

    // Restart daemon completely.
    cliJson(["daemon", "stop"], { home: f.home });
    cliJson(["daemon", "start"], { home: f.home });

    // Invalid bearer token during recovery returns 401 TOKEN_INVALID without touching receipts.
    const badAuthRecovery = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: "invalid-token",
      headers: { "idempotency-key": keyA, "idempotency-mode": "replay-only" },
      body: payloadA,
    });
    expect(badAuthRecovery.status).toBe(401);
    expect(jsonOf(badAuthRecovery)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });
    expect(f.inventory()).toEqual(afterExecA);

    // Valid replay-only over UDS settles the original receipt with replayed=true and zero DB changes.
    const replayedA = await sendHttp(f.uds, "/api/v1/memos", {
      method: "POST",
      headers: { "idempotency-key": keyA, "idempotency-mode": "replay-only" },
      body: payloadA,
    });
    expect(replayedA.status, replayedA.body).toBe(200);
    expect(jsonOf<{ data: MemoReceipt }>(replayedA).data).toMatchObject({
      replayed: true,
      memo: { title: "Restart A", body: "Exact\nbody" },
    });
    expect(f.inventory()).toEqual(afterExecA);

    // Mismatched payload under retained key returns 409 IDEMPOTENCY_CONFLICT without mutating state.
    const mismatch = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": keyA, "idempotency-mode": "replay-only" },
      body: { projectId: f.alpha, title: "Different title", body: "Exact\nbody" },
    });
    expect(mismatch.status).toBe(409);
    expect(jsonOf(mismatch)).toMatchObject({ ok: false, error: { code: "IDEMPOTENCY_CONFLICT" } });
    expect(f.inventory()).toEqual(afterExecA);

    // 3. Expired receipt returns 409 MEMO_REPLAY_UNAVAILABLE repeatedly with zero mutation.
    f.sql("UPDATE idempotency_keys SET expires_at = ? WHERE key = ?", "2000-01-01T00:00:00.000Z", keyA);
    const afterExpire = f.inventory();
    for (let i = 0; i < 2; i++) {
      const expired = await sendHttp(f.loopback, "/api/v1/memos", {
        method: "POST",
        bearer: f.token,
        headers: { "idempotency-key": keyA, "idempotency-mode": "replay-only" },
        body: payloadA,
      });
      expect(expired.status).toBe(409);
      expect(jsonOf(expired)).toMatchObject({ ok: false, error: { code: "MEMO_REPLAY_UNAVAILABLE" } });
      expect(f.inventory()).toEqual(afterExpire);
    }

    // 4. PATCH update replay-only settles historical receipt and allows a fresh follow-up update,
    //    while unrelated Memo B under its own key executes independently without altering Memo A.
    const memoAId = jsonOf<{ data: MemoReceipt }>(execA).data.memo.id;
    const updateKey = randomUUID();
    const updatePayload = { title: "Restart A updated", body: "Updated A body", expectedRowVersion: 1 };
    const execUpdateA = await sendHttp(f.loopback, `/api/v1/memos/${memoAId}`, {
      method: "PATCH",
      bearer: f.token,
      headers: { "idempotency-key": updateKey, "idempotency-mode": "execute" },
      body: updatePayload,
    });
    expect(execUpdateA.status, execUpdateA.body).toBe(200);
    const afterUpdateA = f.inventory();
    const replayUpdateA = await sendHttp(f.uds, `/api/v1/memos/${memoAId}`, {
      method: "PATCH",
      headers: { "idempotency-key": updateKey, "idempotency-mode": "replay-only" },
      body: updatePayload,
    });
    expect(replayUpdateA.status, replayUpdateA.body).toBe(200);
    expect(jsonOf<{ data: MemoReceipt }>(replayUpdateA).data).toMatchObject({
      replayed: true,
      memo: { id: memoAId, title: "Restart A updated", body: "Updated A body", rowVersion: 2 },
    });
    expect(f.inventory()).toEqual(afterUpdateA);
    const memoABeforeB = f.show(memoAId);

    const keyB = randomUUID();
    const execB = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": keyB, "idempotency-mode": "execute" },
      body: { projectId: f.beta, title: "Unrelated B", body: "B body" },
    });
    expect(execB.status).toBe(200);
    expect(jsonOf<{ data: MemoReceipt }>(execB).data.memo.title).toBe("Unrelated B");
    expect(f.show(memoAId)).toEqual(memoABeforeB);

    const beforeBadTitle = f.inventory();
    const badTitle = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { projectId: f.alpha, title: "x".repeat(201), body: "" },
    });
    expect(badTitle.status).toBe(422);
    expect(jsonOf(badTitle)).toMatchObject({ ok: false, error: { code: "MEMO_INVALID_INPUT" } });
    expect(f.inventory()).toEqual(beforeBadTitle);
  });

  it.each([false, true])(
    "returns MEMO_REPLAY_UNAVAILABLE with zero writes after same-Installation backup restore without receipts (snapshot after create: %s)",
    async (containsMemo) => {
      const f = await memoHttpFixture(containsMemo ? "aj21-r1-" : "aj21-r0-");
      if (!containsMemo) cliJson(["backup", "run", "--as-user"], { home: f.home });

      const key = randomUUID();
      const payload = { projectId: f.alpha, title: "Restored A", body: "Retained input" };
      const created = await sendHttp(f.loopback, "/api/v1/memos", {
        method: "POST",
        bearer: f.token,
        headers: { "idempotency-key": key, "idempotency-mode": "execute" },
        body: payload,
      });
      expect(created.status).toBe(200);
      if (containsMemo) cliJson(["backup", "run", "--as-user"], { home: f.home });

      cliJson(["daemon", "stop"], { home: f.home });

      const target = shortTempHome(containsMemo ? "aj21-t1-" : "aj21-t0-");
      const restorePort = await freePort();
      cliJson(["init", "--non-interactive"], { home: target });
      cliJson(["backup", "restore", "--from", join(f.home, "vault"), "--as-user", "--confirm"], { home: target });
      cliJson(["config", "set", "server.port", String(restorePort), "--as-user"], { home: target });
      cliJson(["daemon", "start"], { home: target });
      registerCleanup(() => {
        sorage(["daemon", "stop", "--json"], { home: target });
      });

      const before = f.inventory(target);
      expect(before[0]).toHaveLength(containsMemo ? 1 : 0);
      expect(before[2]).toHaveLength(0); // Receipts are excluded from backups.

      const targetToken = apiTokenOf(target);
      const recoveryRes = await sendHttp({ host: "127.0.0.1", port: restorePort }, "/api/v1/memos", {
        method: "POST",
        bearer: targetToken,
        headers: { "idempotency-key": key, "idempotency-mode": "replay-only" },
        body: payload,
      });
      expect(recoveryRes.status).toBe(409);
      expect(jsonOf(recoveryRes)).toMatchObject({ ok: false, error: { code: "MEMO_REPLAY_UNAVAILABLE" } });
      expect(f.inventory(target)).toEqual(before);
    },
  );
});
