import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiTokenOf, cliJson, jsonOf, sendHttp, startIsolatedDaemon } from "./daemon-http-helpers";
import { runCleanups, sorage } from "./helpers";

/**
 * AJ-12 (re-homed in M13 EPIC-027 TASK-187 under ADR-0043): HTTP local-network
 * boundary, Host allowlist, authentication, SEC-018 headers, cookie absence,
 * token rotation, refusal of retired Web routes/command, and conflict-state
 * preservation against the compiled `dist/sorage` daemon over loopback TCP and
 * owner-only UDS (RET-002, RET-003, RET-007, SEC-001, SEC-017, SEC-018, SEC-020).
 */
let env: Awaited<ReturnType<typeof startIsolatedDaemon>>;
let seededHandoffId = "";

beforeAll(async () => {
  env = await startIsolatedDaemon("aj12-");
  const work = join(env.home, "work");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "brief.md"), "# The HTTP boundary brief\n");
  cliJson(["project", "add", "--name", "Boundary App", "--dir", work], { home: env.home, cwd: work });
  const sent = cliJson<{ handoffs: Array<{ handoffId: string }> }>(
    [
      "send",
      "--as-user",
      "--allow-external-source",
      "--to",
      "boundary-app",
      "--title",
      "The HTTP boundary brief",
      "--file",
      join(work, "brief.md"),
    ],
    { home: env.home, cwd: work },
  );
  seededHandoffId = sent.handoffs[0]?.handoffId ?? "";
  expect(seededHandoffId).not.toBe("");
});

afterAll(() => runCleanups());

describe("AJ-12 HTTP local network boundary and Web retirement", () => {
  it("enforces Host allowlist before routing, auth boundaries, SEC-018 headers, cookie absence, retired route refusals, and token rotation", async () => {
    // 1. Retired `sorage web` CLI command fails with usage exit 2.
    for (const args of [["web"], ["web", "--json"]]) {
      const retired = sorage(args, { home: env.home });
      expect(retired.status, args.join(" ")).toBe(2);
      expect(retired.stdout).toBe("");
      expect(retired.stderr).toContain("unknown command 'web'");
    }

    // 2. Mismatched Host is rejected with 421 HOST_NOT_ALLOWED before routing and auth
    //    on both loopback TCP and UDS, while every allowlisted Host succeeds.
    const rebinding = await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true", {
      host: `attacker.example:${env.port}`,
      bearer: env.token,
    });
    expect(rebinding.status).toBe(421);
    expect(jsonOf(rebinding)).toMatchObject({ ok: false, error: { code: "HOST_NOT_ALLOWED" } });

    const udsBadHost = await sendHttp(env.uds, "/api/v1/health", {
      host: `127.0.0.1:${env.port}`,
    });
    expect(udsBadHost.status).toBe(421);
    expect(jsonOf(udsBadHost)).toMatchObject({ ok: false, error: { code: "HOST_NOT_ALLOWED" } });

    for (const hostName of ["127.0.0.1", "localhost", "[::1]"]) {
      const allowed = await sendHttp(env.loopback, "/api/v1/health", { host: `${hostName}:${env.port}` });
      expect(allowed.status, hostName).toBe(200);
    }
    const udsAllowed = await sendHttp(env.uds, "/api/v1/health", { host: "localhost" });
    expect(udsAllowed.status).toBe(200);

    // 3. Unauthenticated loopback requests fail 401 UNAUTHENTICATED (including retired
    //    static/session/upload paths) with recovery naming state/api-token and never "sorage web".
    const anonymous = await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true");
    expect(anonymous.status).toBe(401);
    const anonBody = jsonOf<{ ok: false; error: { code: string; recovery?: { message?: string } } }>(anonymous);
    expect(anonBody.error.code).toBe("UNAUTHENTICATED");
    expect(anonymous.body).toContain("state/api-token");
    expect(anonymous.body).not.toContain("sorage web");

    for (const probe of [
      { method: "GET", path: "/" },
      { method: "GET", path: "/assets/app.css" },
      { method: "GET", path: "/assets/app.js" },
      { method: "POST", path: "/api/v1/session" },
      { method: "POST", path: "/api/v1/handoffs/upload" },
    ]) {
      const res = await sendHttp(env.loopback, probe.path, { method: probe.method });
      expect(res.status, `unauth loopback ${probe.method} ${probe.path}`).toBe(401);
      expect(jsonOf(res)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });
    }

    // 4. Invalid bearer token returns 401 TOKEN_INVALID without referencing "sorage web".
    const wrongBearer = await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true", {
      bearer: "not-a-valid-api-token",
    });
    expect(wrongBearer.status).toBe(401);
    expect(jsonOf(wrongBearer)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });
    expect(wrongBearer.body).toContain("state/api-token");
    expect(wrongBearer.body).not.toContain("sorage web");

    // 5. Authenticated loopback and UDS return exact router outcomes for retired routes:
    //    404 on /, /assets/*, /api/v1/session; 405 on POST /api/v1/handoffs/upload;
    //    422 CONFIG_INVALID on multipart POST /api/v1/handoffs/{id}/revise.
    const multipartBody = Buffer.from(
      '--b\r\nContent-Disposition: form-data; name="file"; filename="r.md"\r\nContent-Type: text/markdown\r\n\r\n# r\n\r\n--b--\r\n',
      "utf8",
    );
    for (const channel of [
      { name: "loopback", target: env.loopback, bearer: env.token },
      { name: "uds", target: env.uds, bearer: undefined },
    ]) {
      for (const path of ["/", "/assets/app.css", "/assets/app.js"]) {
        const res = await sendHttp(channel.target, path, { bearer: channel.bearer });
        expect(res.status, `${channel.name} GET ${path}`).toBe(404);
        expect(jsonOf(res)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });
      }
      const sessionRes = await sendHttp(channel.target, "/api/v1/session", {
        method: "POST",
        bearer: channel.bearer,
        body: { secret: "retired" },
      });
      expect(sessionRes.status, `${channel.name} POST /api/v1/session`).toBe(404);
      expect(jsonOf(sessionRes)).toMatchObject({ ok: false, error: { code: "NOT_FOUND" } });

      const uploadRes = await sendHttp(channel.target, "/api/v1/handoffs/upload", {
        method: "POST",
        bearer: channel.bearer,
        rawBody: multipartBody,
        contentType: "multipart/form-data; boundary=b",
      });
      expect(uploadRes.status, `${channel.name} POST /api/v1/handoffs/upload`).toBe(405);
      expect(jsonOf(uploadRes)).toMatchObject({ ok: false, error: { code: "METHOD_NOT_ALLOWED" } });

      const reviseMultipart = await sendHttp(channel.target, `/api/v1/handoffs/${seededHandoffId}/revise?asUser=true`, {
        method: "POST",
        bearer: channel.bearer,
        rawBody: multipartBody,
        contentType: "multipart/form-data; boundary=b",
      });
      expect(reviseMultipart.status, `${channel.name} multipart revise`).toBe(422);
      expect(jsonOf(reviseMultipart)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });
    }

    // 6. Authenticated listing and detail endpoints return exact metadata and filtered views.
    //    Add a non-matching changes_requested Handoff so an ignored state filter fails loudly.
    const otherSent = cliJson<{ handoffs: Array<{ handoffId: string }> }>(
      ["send", "--as-user", "--to", "boundary-app", "--title", "Non-matching state", "--body", "Other state body"],
      { home: env.home },
    );
    const otherHandoffId = otherSent.handoffs[0]?.handoffId ?? "";
    cliJson(
      [
        "review",
        "set",
        otherHandoffId,
        "--as-user",
        "--text",
        "Move out of awaiting_recipient",
        "--target-revision",
        "1",
        "--expected-row-version",
        "1",
      ],
      { home: env.home },
    );
    const filtered = await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true&state=awaiting_recipient", {
      bearer: env.token,
    });
    expect(filtered.status).toBe(200);
    const listData = jsonOf<{ ok: true; data: { handoffs: Array<{ id: string; reviewState: string }> } }>(
      filtered,
    ).data;
    expect(listData.handoffs).toHaveLength(1);
    expect(listData.handoffs.every((item) => item.reviewState === "awaiting_recipient")).toBe(true);
    expect(listData.handoffs[0]?.id).toBe(seededHandoffId);

    const detail = await sendHttp(env.loopback, `/api/v1/handoffs/${seededHandoffId}?asUser=true`, {
      bearer: env.token,
    });
    expect(detail.status).toBe(200);
    expect(jsonOf(detail)).toMatchObject({
      ok: true,
      data: {
        id: seededHandoffId,
        revision: 1,
        rowVersion: 1,
        reviewState: "awaiting_recipient",
      },
    });

    // 7. Every response (errors, health, loopback auth, UDS) carries SEC-018 headers and no Set-Cookie.
    for (const response of [rebinding, udsBadHost, anonymous, wrongBearer, udsAllowed, filtered, detail]) {
      expect(response.headers["content-security-policy"]).toBeDefined();
      expect(response.headers["x-content-type-options"]).toBe("nosniff");
      expect(response.headers["referrer-policy"]).toBe("no-referrer");
      expect(response.headers["set-cookie"]).toBeUndefined();
    }

    // 8. Token rotation invalidates the old bearer token while the new api-token and UDS continue working.
    const oldToken = env.token;
    const rotate = sorage(["token", "rotate", "--as-user", "--json"], { home: env.home });
    expect(rotate.status, rotate.stderr).toBe(0);
    expect(rotate.stdout).not.toContain("sorage web");
    expect(JSON.parse(rotate.stdout)).toMatchObject({
      ok: true,
      data: { rotated: true },
    });

    const staleTokenRes = await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true", { bearer: oldToken });
    expect(staleTokenRes.status).toBe(401);
    expect(jsonOf(staleTokenRes)).toMatchObject({ ok: false, error: { code: "TOKEN_INVALID" } });

    const newToken = apiTokenOf(env.home);
    expect(newToken).not.toBe(oldToken);
    env.token = newToken;

    const freshTokenRes = await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true", { bearer: newToken });
    expect(freshTokenRes.status).toBe(200);
    const udsAfterRotate = await sendHttp(env.uds, `/api/v1/handoffs/${seededHandoffId}?asUser=true`);
    expect(udsAfterRotate.status).toBe(200);
  });

  it("refuses stale observed-version Review Note writes with 409 ROW_VERSION_CONFLICT without mutating state until explicit reconciliation", async () => {
    const sent = cliJson<{ handoffs: Array<{ handoffId: string }> }>(
      ["send", "--as-user", "--to", "boundary-app", "--title", "Conflict preservation", "--body", "Conflict document"],
      { home: env.home },
    );
    const id = sent.handoffs[0]?.handoffId ?? "";
    expect(id).not.toBe("");

    // Competing writer advances the Handoff from rowVersion 1 to 2.
    cliJson(
      [
        "review",
        "set",
        id,
        "--as-user",
        "--text",
        "Competing same-Revision writer",
        "--target-revision",
        "1",
        "--expected-row-version",
        "1",
      ],
      { home: env.home },
    );

    const db = new DatabaseSync(join(env.home, "state", "sorage.sqlite3"), { readOnly: true });
    const snapshot = () =>
      Object.fromEntries(
        ["handoffs", "review_notes", "events"].map((table) => [
          table,
          db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all(),
        ]),
      );
    const before = snapshot();
    try {
      const proposal = " Keep this exact proposal: <script>untrusted</script>\nSecond line 가 with trailing space ";
      for (let attempt = 0; attempt < 2; attempt++) {
        const conflict = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/review-note`, {
          method: "PUT",
          bearer: env.token,
          body: { text: proposal, targetRevision: 1, expectedRowVersion: 1, asUser: true },
        });
        expect(conflict.status).toBe(409);
        expect(jsonOf(conflict)).toMatchObject({ ok: false, error: { code: "ROW_VERSION_CONFLICT" } });
        expect(snapshot()).toEqual(before);
      }

      // Explicit re-read acquires rowVersion 2; reconciled proposal succeeds.
      const reread = await sendHttp(env.loopback, `/api/v1/handoffs/${id}?asUser=true`, { bearer: env.token });
      expect(reread.status).toBe(200);
      const currentVersion = jsonOf<{ data: { rowVersion: number } }>(reread).data.rowVersion;
      expect(currentVersion).toBe(2);

      const reconciled = "Explicitly reconciled report";
      const okWrite = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/review-note`, {
        method: "PUT",
        bearer: env.token,
        body: { text: reconciled, targetRevision: 1, expectedRowVersion: currentVersion, asUser: true },
      });
      expect(okWrite.status).toBe(200);
      expect(db.prepare("SELECT body FROM review_notes WHERE handoff_id=?").get(id)).toEqual({ body: reconciled });
    } finally {
      db.close();
    }
  });
});
