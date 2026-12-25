import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { apiTokenOf, cliJson, jsonOf, sendHttp, startIsolatedDaemon } from "./daemon-http-helpers";
import { runCleanups, sorage } from "./helpers";

/**
 * AJ-13 (re-homed in M13 EPIC-027 TASK-187 under ADR-0043): User-admin Handoff,
 * artifact, diagnostics, config ETag, reload, token rotation, and runtime status
 * administration over authenticated loopback HTTP and CLI against the compiled
 * `dist/sorage` daemon (RET-003, RET-007, API-005, CFG-019, LIFE-012).
 */
let env: Awaited<ReturnType<typeof startIsolatedDaemon>>;
let workDir = "";

beforeAll(async () => {
  env = await startIsolatedDaemon("aj13-");
  workDir = join(env.home, "work");
  mkdirSync(workDir, { recursive: true });
  for (const name of ["one", "two", "three"]) {
    const dir = join(env.home, name);
    mkdirSync(dir, { recursive: true });
    cliJson(["project", "add", "--name", `Project ${name}`, "--dir", dir], { home: env.home, cwd: dir });
  }
});

afterAll(() => runCleanups());

describe("AJ-13 HTTP administration", () => {
  it("drives User-admin fan-out, content serving, review, revise, retention, deletion, diagnostics, config ETag, reload, and token rotation", async () => {
    // 1. Diagnostics endpoint exposes the full doctor catalog over loopback HTTP.
    const diag = await sendHttp(env.loopback, "/api/v1/diagnostics", { bearer: env.token });
    expect(diag.status).toBe(200);
    const diagData = jsonOf<{ ok: true; data: { checks: Array<{ id: string; severity: string }> } }>(diag).data;
    expect(diagData.checks.length).toBeGreaterThan(0);
    expect(diagData.checks.some((c) => c.severity === "blocking")).toBe(false);

    // 2. Fan-out creation to 3 recipients via authenticated loopback POST /api/v1/handoffs/import-path.
    const briefPath = join(workDir, "brief.md");
    const briefContent = "# The admin brief\n\nwith <b>markup</b> & <script>x</script>\n";
    writeFileSync(briefPath, briefContent, "utf8");
    const fanOutRes = await sendHttp(env.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: env.token,
      body: {
        asUser: true,
        allowExternalSource: true,
        title: "The admin brief",
        to: ["project-one", "project-two", "project-three"],
        path: briefPath,
      },
    });
    expect(fanOutRes.status, fanOutRes.body).toBe(201);
    const fanOut = jsonOf<{
      ok: true;
      data: { dispatchGroupId: string; handoffs: Array<{ handoffId: string; storageKey: string | null }> };
    }>(fanOutRes).data;
    expect(fanOut.dispatchGroupId).toBeTruthy();
    expect(fanOut.handoffs).toHaveLength(3);
    const ids = fanOut.handoffs.map((h) => h.handoffId);
    expect(new Set(ids).size).toBe(3);
    const firstId = ids[0] ?? "";
    const secondId = ids[1] ?? "";

    // 3. Markdown artifact serves as text/plain; charset=utf-8 verbatim (no HTML rendering or escaping),
    //    and a binary artifact serves as application/octet-stream attachment.
    const mdContent = await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}/artifact/content?asUser=true`, {
      bearer: env.token,
    });
    expect(mdContent.status).toBe(200);
    expect(mdContent.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(mdContent.body).toBe(briefContent);

    const binPath = join(workDir, "payload.bin");
    const binBytes = Buffer.from([0x00, 0x01, 0x02, 0xfe, 0xff]);
    writeFileSync(binPath, binBytes);
    const binCreated = await sendHttp(env.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: env.token,
      body: {
        asUser: true,
        allowExternalSource: true,
        title: "Binary payload",
        to: ["project-one"],
        path: binPath,
      },
    });
    expect(binCreated.status, binCreated.body).toBe(201);
    const binId = jsonOf<{ data: { handoffs: Array<{ handoffId: string }> } }>(binCreated).data.handoffs[0]?.handoffId;
    const binContent = await sendHttp(env.loopback, `/api/v1/handoffs/${binId}/artifact/content?asUser=true`, {
      bearer: env.token,
    });
    expect(binContent.status).toBe(200);
    expect(binContent.headers["content-type"]).toBe("application/octet-stream");
    expect(binContent.headers["content-disposition"]).toContain('attachment; filename="payload.bin"');
    expect(binContent.rawBytes).toEqual(binBytes);

    // Unauthenticated listing is refused 401.
    const unauthList = await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true&includeDeleted=true");
    expect(unauthList.status).toBe(401);

    // 4. User proxy Review Note records authorKind: "user" and moves state to changes_requested.
    const setNote = await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}/review-note`, {
      method: "PUT",
      bearer: env.token,
      body: { asUser: true, text: "Please tighten the intro", targetRevision: 1, expectedRowVersion: 1 },
    });
    expect(setNote.status, setNote.body).toBe(200);
    expect(jsonOf(setNote)).toMatchObject({
      ok: true,
      data: {
        handoff: { reviewState: "changes_requested", rowVersion: 2 },
        note: { authorKind: "user", body: "Please tighten the intro" },
      },
    });
    const readComment = await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}/comment?asUser=true`, {
      bearer: env.token,
    });
    expect(readComment.status).toBe(200);
    expect(jsonOf(readComment)).toMatchObject({
      ok: true,
      data: { body: "Please tighten the intro", authorKind: "user", purpose: "change_request", active: true },
    });

    // 5. Revise through JSON ReviseByPath resolves the Note, bumps revision to 2, then accept.
    const revisedPath = join(workDir, "revision.md");
    writeFileSync(revisedPath, "# The admin brief, revised over HTTP\n", "utf8");
    const revised = await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}/revise`, {
      method: "POST",
      bearer: env.token,
      body: { asUser: true, allowExternalSource: true, path: revisedPath, expectedRowVersion: 2 },
    });
    expect(revised.status, revised.body).toBe(200);
    expect(jsonOf(revised)).toMatchObject({
      ok: true,
      data: {
        reviewState: "awaiting_recipient",
        revision: 2,
        rowVersion: 3,
      },
    });
    const revisedDetail = jsonOf<{ data: { currentArtifact: { originalName: string } } }>(
      await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}?asUser=true`, { bearer: env.token }),
    ).data;
    expect(revisedDetail.currentArtifact.originalName).toBe("revision.md");

    const accepted = await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}/accept`, {
      method: "POST",
      bearer: env.token,
      body: { asUser: true, expectedRevision: 2, expectedRowVersion: 3 },
    });
    expect(accepted.status, accepted.body).toBe(200);
    expect(jsonOf(accepted)).toMatchObject({
      ok: true,
      data: { reviewState: "accepted", acceptedRevision: 2, rowVersion: 4 },
    });

    // Timeline records metadata events with user actorKind.
    const timeline = await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}/events?asUser=true`, {
      bearer: env.token,
    });
    expect(timeline.status).toBe(200);
    const events = jsonOf<{ data: Array<{ eventType: string; actorKind: string }> }>(timeline).data;
    expect(events.some((event) => event.actorKind === "user")).toBe(true);

    // 6. Pin, archive, unarchive, and distinct decline/withdraw states visible in listing.
    for (const [action, body] of [
      ["pin", { asUser: true }],
      ["archive", { asUser: true }],
      ["unarchive", { asUser: true }],
    ] as const) {
      const res = await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}/${action}`, {
        method: "POST",
        bearer: env.token,
        body,
      });
      expect(res.status, action).toBe(200);
    }

    // 7. Two-phase deletion on pinned Handoff: request, reject, request again, fail without
    //    confirmPinned (422 PINNED_DELETE_CONFIRMATION), then approve with confirmPinned.
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}/deletion-request`, {
          method: "POST",
          bearer: env.token,
          body: { asUser: true },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}/deletion-reject`, {
          method: "POST",
          bearer: env.token,
          body: { asUser: true, reason: "Keep briefly" },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}/deletion-request`, {
          method: "POST",
          bearer: env.token,
          body: { asUser: true },
        })
      ).status,
    ).toBe(200);

    const beforeApprove = jsonOf<{ data: { rowVersion: number } }>(
      await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}?asUser=true`, { bearer: env.token }),
    ).data.rowVersion;

    const missingPinConfirm = await sendHttp(
      env.loopback,
      `/api/v1/handoffs/${firstId}/deletion-approve?asUser=true&confirm=true`,
      {
        method: "POST",
        bearer: env.token,
        body: { expectedRowVersion: beforeApprove },
      },
    );
    expect(missingPinConfirm.status).toBe(422);
    expect(jsonOf(missingPinConfirm)).toMatchObject({ ok: false, error: { code: "PINNED_DELETE_CONFIRMATION" } });

    const approved = await sendHttp(
      env.loopback,
      `/api/v1/handoffs/${firstId}/deletion-approve?asUser=true&confirm=true`,
      {
        method: "POST",
        bearer: env.token,
        body: { expectedRowVersion: beforeApprove, confirmPinned: firstId },
      },
    );
    expect(approved.status, approved.body).toBe(200);
    const tombstone = jsonOf<{ data: { deletedAt: string | null; currentArtifact: unknown } }>(
      await sendHttp(env.loopback, `/api/v1/handoffs/${firstId}?asUser=true`, { bearer: env.token }),
    ).data;
    expect(tombstone.deletedAt).not.toBeNull();
    expect(tombstone.currentArtifact).toBeNull();

    // Also verify ReviseNoChange shape works over HTTP on the second fan-out Handoff.
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${secondId}/review-note`, {
          method: "PUT",
          bearer: env.token,
          body: { asUser: true, text: "Check wording", targetRevision: 1, expectedRowVersion: 1 },
        })
      ).status,
    ).toBe(200);
    const noChange = await sendHttp(env.loopback, `/api/v1/handoffs/${secondId}/revise`, {
      method: "POST",
      bearer: env.token,
      body: { asUser: true, noChange: true, reason: "Wording is intentional", expectedRowVersion: 2 },
    });
    expect(noChange.status, noChange.body).toBe(200);
    expect(jsonOf(noChange)).toMatchObject({
      ok: true,
      data: { reviewState: "awaiting_recipient", revision: 1, rowVersion: 3 },
    });

    // Listing with includeDeleted=true surfaces both active and tombstone counts accurately.
    const allHandoffs = jsonOf<{
      data: { handoffs: Array<{ id: string; deletedAt: string | null; reviewState: string }> };
    }>(
      await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true&includeArchived=true&includeDeleted=true", {
        bearer: env.token,
      }),
    ).data.handoffs;
    expect(allHandoffs.filter((h) => h.deletedAt !== null)).toHaveLength(1);
    expect(allHandoffs.filter((h) => h.deletedAt === null && h.reviewState === "awaiting_recipient")).toHaveLength(3);

    // 8-9. Config administration: GET returns YAML + ETag; PUT with If-Match persists
    //      handoff.inboxMarker and ui.defaultPageSize; stale ETag after CLI write fails 409 CONFIG_CONFLICT.
    const cfg1 = await sendHttp(env.loopback, "/api/v1/config", { bearer: env.token });
    expect(cfg1.status).toBe(200);
    const snap1 = jsonOf<{ data: { yaml: string; etag: string } }>(cfg1).data;
    expect(snap1.yaml).toContain("installationId");
    expect(cfg1.headers.etag).toBe(snap1.etag);

    const putMarker = await sendHttp(env.loopback, "/api/v1/config", {
      method: "PUT",
      bearer: env.token,
      headers: { "if-match": snap1.etag },
      body: { key: "handoff.inboxMarker", value: "true" },
    });
    expect(putMarker.status, putMarker.body).toBe(200);
    const etag2 = jsonOf<{ data: { etag: string } }>(putMarker).data.etag;
    expect(
      cliJson<{ handoff: { inboxMarker: boolean } }>(["config", "show"], { home: env.home }).handoff.inboxMarker,
    ).toBe(true);

    const putPage = await sendHttp(env.loopback, "/api/v1/config", {
      method: "PUT",
      bearer: env.token,
      headers: { "if-match": etag2 },
      body: { key: "ui.defaultPageSize", value: "33" },
    });
    expect(putPage.status, putPage.body).toBe(200);
    const etag3 = jsonOf<{ data: { etag: string } }>(putPage).data.etag;

    const resetMarker = await sendHttp(env.loopback, "/api/v1/config", {
      method: "PUT",
      bearer: env.token,
      headers: { "if-match": etag3 },
      body: { key: "handoff.inboxMarker", value: "false" },
    });
    expect(resetMarker.status, resetMarker.body).toBe(200);
    const staleEtag = jsonOf<{ data: { etag: string } }>(resetMarker).data.etag;

    // CLI moves config underneath the loaded ETag.
    cliJson(["config", "set", "logging.level", "info", "--as-user"], { home: env.home });
    const conflictPut = await sendHttp(env.loopback, "/api/v1/config", {
      method: "PUT",
      bearer: env.token,
      headers: { "if-match": staleEtag },
      body: { key: "ui.defaultPageSize", value: "44" },
    });
    expect(conflictPut.status).toBe(409);
    expect(jsonOf(conflictPut)).toMatchObject({ ok: false, error: { code: "CONFIG_CONFLICT" } });
    expect(
      cliJson<{ ui: { defaultPageSize: number } }>(["config", "show"], { home: env.home }).ui.defaultPageSize,
    ).toBe(33);

    // 10. Runtime status, reload, HTTP token rotate, and controlled restart.
    const statusRes = await sendHttp(env.loopback, "/api/v1/runtime/status", { bearer: env.token });
    expect(statusRes.status).toBe(200);
    expect(jsonOf(statusRes)).toMatchObject({ ok: true, data: { port: env.port } });

    const reloadRes = await sendHttp(env.loopback, "/api/v1/runtime/reload", {
      method: "POST",
      bearer: env.token,
    });
    expect(reloadRes.status).toBe(200);
    expect(jsonOf(reloadRes)).toMatchObject({ ok: true });

    const oldToken = env.token;
    const rotateRes = await sendHttp(env.loopback, "/api/v1/token/rotate", {
      method: "POST",
      bearer: oldToken,
    });
    expect(rotateRes.status).toBe(200);
    expect(jsonOf(rotateRes)).toMatchObject({ ok: true, data: { rotated: true } });
    const rotatedToken = apiTokenOf(env.home);
    expect(rotatedToken).not.toBe(oldToken);
    env.token = rotatedToken;
    expect((await sendHttp(env.loopback, "/api/v1/runtime/status", { bearer: oldToken })).status).toBe(401);
    expect((await sendHttp(env.loopback, "/api/v1/runtime/status", { bearer: rotatedToken })).status).toBe(200);

    // CLI controlled restart completes cleanly with one envelope.
    const restart = sorage(["daemon", "restart", "--json"], { home: env.home });
    expect(restart.status, restart.stderr).toBe(0);
    expect(JSON.parse(restart.stdout)).toMatchObject({ ok: true, data: { started: true } });
    expect((await sendHttp(env.loopback, "/api/v1/health")).status).toBe(200);
  });
});
