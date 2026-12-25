import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, describe, expect, it } from "vitest";
import type { Memo, MemoReceipt } from "../../packages/core/src/index";
import { buildMemoMultipart, cliJson, jsonOf, sendHttp, startIsolatedDaemon } from "./daemon-http-helpers";
import { runCleanups } from "./helpers";

/**
 * AJ-27 (re-homed in M13 EPIC-027 TASK-187 under ADR-0043): large-body (>64 KiB
 * Vault threshold and >512 KiB JSON cap) Memo HTTP and UDS multipart ingestion,
 * byte-exact BOM/CR/LF cross-transport replay, title-only historical preservation,
 * `artifact.maxBytes` cap enforcement, and multipart validation refusals against
 * the compiled `dist/sorage` daemon (RET-007, SHR-012, MEM-007, MEM-013).
 */
const JSON_CAP = 524_288;

afterEach(() => runCleanups());

async function largeMemoFixture(prefix = "aj27-") {
  const env = await startIsolatedDaemon(prefix);
  const alphaDir = join(env.home, "alpha");
  mkdirSync(alphaDir, { recursive: true });
  const projectId = cliJson<{ project: { id: string } }>(["project", "add", "--name", "Alpha", "--dir", alphaDir], {
    home: env.home,
    cwd: alphaDir,
  }).project.id;

  const inventory = () => {
    const db = new DatabaseSync(join(env.home, "state", "sorage.sqlite3"), { readOnly: true });
    try {
      return ["project_memos", "events", "idempotency_keys"].map((table) =>
        db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
      );
    } finally {
      db.close();
    }
  };
  const show = (id: string): Memo => cliJson<Memo>(["memo", "show", id], { home: env.home });
  const bodyFile = (name: string, body: string): string => {
    const file = join(env.home, name);
    writeFileSync(file, Buffer.from(body, "utf8"));
    return file;
  };
  const setArtifactMaxBytes = async (value: number) => {
    const current = jsonOf<{ data: { etag: string } }>(
      await sendHttp(env.loopback, "/api/v1/config", { bearer: env.token }),
    ).data;
    const put = await sendHttp(env.loopback, "/api/v1/config", {
      method: "PUT",
      bearer: env.token,
      headers: { "if-match": current.etag },
      body: { key: "artifact.maxBytes", value: String(value) },
    });
    expect(put.status, put.body).toBe(200);
  };

  return { ...env, projectId, inventory, show, bodyFile, setArtifactMaxBytes };
}

describe("AJ-27 (re-homed HTTP/UDS): Memo large bodies and multipart wire contract", () => {
  it("keeps small JSON creates and persists/replays >512 KiB multipart creates & updates over loopback and UDS", async () => {
    const f = await largeMemoFixture("aj27-wire-");

    // Small JSON route continues unchanged.
    const smallRes = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { projectId: f.projectId, title: "Small JSON", body: "small\nbody" },
    });
    expect(smallRes.status, smallRes.body).toBe(200);
    expect(jsonOf<{ data: MemoReceipt }>(smallRes).data.memo.body).toBe("small\nbody");

    // >512 KiB JSON request is rejected with 413 MEMO_TOO_LARGE; multipart accepts it and stores in Vault.
    const bigBody = `\uFEFF${"Large body 😀 line\n".repeat(25_000)}x`;
    expect(Buffer.byteLength(bigBody, "utf8")).toBeGreaterThan(JSON_CAP);

    const bigJson = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { projectId: f.projectId, title: "JSON cap exceeded", body: bigBody },
    });
    expect(bigJson.status).toBe(413);
    expect(jsonOf(bigJson)).toMatchObject({ ok: false, error: { code: "MEMO_TOO_LARGE" } });

    const createKey = randomUUID();
    const mpCreate = buildMemoMultipart({ projectId: f.projectId, title: "Large multipart" }, bigBody);
    const created = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": createKey, "idempotency-mode": "execute" },
      contentType: mpCreate.contentType,
      rawBody: mpCreate.payload,
    });
    expect(created.status, created.body).toBe(200);
    const memoId = jsonOf<{ data: MemoReceipt }>(created).data.memo.id;
    expect(f.show(memoId).body).toBe(bigBody);
    const afterCreate = f.inventory();

    // Replay the exact >512 KiB multipart request over UDS in replay-only mode: replayed=true, zero writes.
    const replayed = await sendHttp(f.uds, "/api/v1/memos", {
      method: "POST",
      headers: { "idempotency-key": createKey, "idempotency-mode": "replay-only" },
      contentType: mpCreate.contentType,
      rawBody: mpCreate.payload,
    });
    expect(replayed.status, replayed.body).toBe(200);
    expect(jsonOf<{ data: MemoReceipt }>(replayed).data).toMatchObject({
      replayed: true,
      memo: { id: memoId, title: "Large multipart", body: bigBody },
    });
    expect(f.inventory()).toEqual(afterCreate);

    // Multipart PATCH over UDS replaces body with another >512 KiB payload cleanly.
    const updatedBody = `${"Updated large multipart line\r\n".repeat(20_000)}end`;
    expect(Buffer.byteLength(updatedBody, "utf8")).toBeGreaterThan(JSON_CAP);
    const mpPatch = buildMemoMultipart({ title: "Large updated", expectedRowVersion: 1 }, updatedBody);
    const patched = await sendHttp(f.uds, `/api/v1/memos/${memoId}`, {
      method: "PATCH",
      headers: { "idempotency-key": randomUUID() },
      contentType: mpPatch.contentType,
      rawBody: mpPatch.payload,
    });
    expect(patched.status, patched.body).toBe(200);
    expect(f.show(memoId)).toMatchObject({ title: "Large updated", body: updatedBody, rowVersion: 2 });
  });

  it("replays CLI-executed >512 KiB BOM/LF/CR/CRLF/no-final-LF originals over HTTP multipart replay-only with zero mutation", async () => {
    const f = await largeMemoFixture("aj27-bom-");
    const variants = [
      { title: "Wire BOM", body: `\uFEFF${"bom wire line\n".repeat(42_000)}` },
      { title: "Wire lone LF", body: "lf wire line\n".repeat(42_000) },
      { title: "Wire lone CR", body: "cr wire line\r".repeat(42_000) },
      { title: "Wire CRLF", body: "crlf wire line\r\n".repeat(36_000) },
      { title: "Wire no final LF", body: `${"nfl wire line\r\n".repeat(36_000)}tail without final newline` },
    ];
    for (const variant of variants) {
      expect(Buffer.byteLength(variant.body, "utf8")).toBeGreaterThan(JSON_CAP);
      const file = f.bodyFile("wire-body.md", variant.body);
      const key = randomUUID();
      const created = cliJson<MemoReceipt>(
        ["memo", "add", "--project", "alpha", "--title", variant.title, "--body-file", file, "--idempotency-key", key],
        { home: f.home },
      );
      const before = f.inventory();
      const mp = buildMemoMultipart({ projectId: created.memo.projectId, title: variant.title }, variant.body);
      const replay = await sendHttp(f.loopback, "/api/v1/memos", {
        method: "POST",
        bearer: f.token,
        headers: { "idempotency-key": key, "idempotency-mode": "replay-only" },
        contentType: mp.contentType,
        rawBody: mp.payload,
      });
      expect(replay.status, variant.title).toBe(200);
      const receipt = jsonOf<{ data: MemoReceipt }>(replay).data;
      expect(receipt.replayed).toBe(true);
      expect(receipt.memo.id).toBe(created.memo.id);
      expect(receipt.memo.body).toBe(variant.body);
      expect(f.inventory()).toEqual(before);
    }
  });

  it("enforces lowered artifact.maxBytes across new writes, historical reads, title-only edits, and bodyless vs body-bearing replays", async () => {
    const f = await largeMemoFixture("aj27-cap-");

    // Seed historical >512 KiB Memo and a bodyless title-update receipt + a >64 KiB Memo before lowering the cap.
    const bigBody = "\uFEFFlowered cap historic\r\nmixed\rlone\n".repeat(18_000);
    expect(Buffer.byteLength(bigBody, "utf8")).toBeGreaterThan(JSON_CAP);
    const historic = cliJson<MemoReceipt>(
      [
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "Historic large",
        "--body-file",
        f.bodyFile("historic.md", bigBody),
      ],
      { home: f.home },
    ).memo;

    const replayKey = randomUUID();
    cliJson(
      [
        "memo",
        "update",
        historic.id,
        "--title",
        "Settle title",
        "--expected-row-version",
        "1",
        "--idempotency-key",
        replayKey,
      ],
      { home: f.home },
    );

    const midBody = "mid body line for replay refusal\n".repeat(2400);
    expect(Buffer.byteLength(midBody, "utf8")).toBeGreaterThan(65_536);
    expect(Buffer.byteLength(midBody, "utf8")).toBeLessThan(JSON_CAP);
    const midKey = randomUUID();
    const midOriginal = cliJson<MemoReceipt>(
      [
        "memo",
        "add",
        "--project",
        "alpha",
        "--title",
        "Replay refused",
        "--body-file",
        f.bodyFile("mid.md", midBody),
        "--idempotency-key",
        midKey,
      ],
      { home: f.home },
    ).memo;

    await f.setArtifactMaxBytes(65_536);

    // 1. New over-cap create is rejected with 413 MEMO_TOO_LARGE on both JSON and multipart.
    const refusedBody = "refused body line\n".repeat(6000);
    const refusedMp = buildMemoMultipart({ projectId: f.projectId, title: "Refused" }, refusedBody);
    const refusedRes = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      contentType: refusedMp.contentType,
      rawBody: refusedMp.payload,
    });
    expect(refusedRes.status).toBe(413);
    expect(jsonOf(refusedRes)).toMatchObject({ ok: false, error: { code: "MEMO_TOO_LARGE" } });

    // 2. Historical >512 KiB body stays readable via GET, and title-only JSON PATCH preserves exact bytes.
    const readHistoric = await sendHttp(f.loopback, `/api/v1/memos/${historic.id}`, { bearer: f.token });
    expect(readHistoric.status).toBe(200);
    expect(jsonOf<{ data: Memo }>(readHistoric).data.body).toBe(bigBody);

    const titleOnly = await sendHttp(f.loopback, `/api/v1/memos/${historic.id}`, {
      method: "PATCH",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      body: { title: "Renamed under cap", expectedRowVersion: 2 },
    });
    expect(titleOnly.status, titleOnly.body).toBe(200);
    expect(f.show(historic.id)).toMatchObject({ title: "Renamed under cap", body: bigBody, rowVersion: 3 });

    // 3. Bodyless replay-only settles even though the stored Memo body exceeds the lowered cap.
    const bodylessReplay = await sendHttp(f.loopback, `/api/v1/memos/${historic.id}`, {
      method: "PATCH",
      bearer: f.token,
      headers: { "idempotency-key": replayKey, "idempotency-mode": "replay-only" },
      body: { title: "Settle title", expectedRowVersion: 1 },
    });
    expect(bodylessReplay.status, bodylessReplay.body).toBe(200);
    expect(jsonOf<{ data: MemoReceipt }>(bodylessReplay).data).toMatchObject({
      replayed: true,
      memo: { id: historic.id, title: "Settle title", body: bigBody },
    });
    expect(f.show(historic.id).title).toBe("Renamed under cap");

    // 4. Body-bearing replay above the lowered cap fails 413 MEMO_TOO_LARGE until cap is restored.
    const midMp = buildMemoMultipart({ projectId: midOriginal.projectId, title: "Replay refused" }, midBody);
    const cappedReplay = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": midKey, "idempotency-mode": "replay-only" },
      contentType: midMp.contentType,
      rawBody: midMp.payload,
    });
    expect(cappedReplay.status).toBe(413);
    expect(jsonOf(cappedReplay)).toMatchObject({ ok: false, error: { code: "MEMO_TOO_LARGE" } });

    await f.setArtifactMaxBytes(104_857_600);
    const restoredReplay = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": midKey, "idempotency-mode": "replay-only" },
      contentType: midMp.contentType,
      rawBody: midMp.payload,
    });
    expect(restoredReplay.status, restoredReplay.body).toBe(200);
    expect(jsonOf<{ data: MemoReceipt }>(restoredReplay).data).toMatchObject({
      replayed: true,
      memo: { id: midOriginal.id, body: midBody },
    });
  });

  it("refuses malformed multipart parts, filename attributes, and unsupported Content-Type without DB writes", async () => {
    const f = await largeMemoFixture("aj27-bad-");
    const before = f.inventory();

    const withFilename = Buffer.from(
      '--b\r\nContent-Disposition: form-data; name="meta"\r\nContent-Type: application/json\r\n\r\n{"projectId":"' +
        f.projectId +
        '","title":"Bad"}\r\n--b\r\nContent-Disposition: form-data; name="body"; filename="evil.txt"\r\nContent-Type: text/plain\r\n\r\nhi\r\n--b--\r\n',
      "utf8",
    );
    const fnRes = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      contentType: "multipart/form-data; boundary=b",
      rawBody: withFilename,
    });
    expect(fnRes.status).toBe(422);
    expect(jsonOf(fnRes)).toMatchObject({ ok: false, error: { code: "MEMO_INVALID_INPUT" } });

    const badContentType = await sendHttp(f.loopback, "/api/v1/memos", {
      method: "POST",
      bearer: f.token,
      headers: { "idempotency-key": randomUUID() },
      contentType: "text/plain",
      rawBody: "raw text",
    });
    expect(badContentType.status).toBe(422);
    expect(jsonOf(badContentType)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    expect(f.inventory()).toEqual(before);
  });
});
