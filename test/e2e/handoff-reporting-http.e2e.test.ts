import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cliJson, jsonOf, sendHttp, startIsolatedDaemon } from "./daemon-http-helpers";
import { runCleanups } from "./helpers";

/**
 * Handoff recipient reporting HTTP E2E (re-homed from `handoff-reporting-web.e2e.test.ts`
 * in M13 EPIC-027 TASK-187 under ADR-0043): covers AJ-31 and AJ-32 reading
 * confirmation, processing lifecycle, general vs change_request comments,
 * observed-version and revision conflicts, terminal/archived/tombstone rules,
 * legacy unrecorded fixtures, and older-Revision attribution over authenticated
 * loopback HTTP and UDS (RET-005, RET-007, HPR-001 to HPR-013).
 */
let env: Awaited<ReturnType<typeof startIsolatedDaemon>>;

function sendFixture(title: string): string {
  const sent = cliJson<{ handoffs: Array<{ handoffId: string }> }>(
    [
      "send",
      "--as-user",
      "--to",
      "report-recipient",
      "--title",
      title,
      "--body",
      "# Untrusted document\n<script>window.pwned=true</script>\n",
    ],
    { home: env.home },
  );
  return sent.handoffs[0]?.handoffId ?? "";
}

beforeAll(async () => {
  env = await startIsolatedDaemon("hrep-");
  const work = join(env.home, "recipient");
  mkdirSync(work, { recursive: true });
  cliJson(["project", "add", "--name", "Report Recipient", "--dir", work], { home: env.home, cwd: work });
});

afterAll(() => runCleanups());

describe("HTTP Handoff recipient reporting (AJ-31/32 re-homed)", () => {
  it("reports reading, processing, and comments independently of acceptance and preserves declined, older-Revision, withdrawn, legacy unrecorded, and tombstone rules", async () => {
    const id = sendFixture("Report lifecycle");

    // Initial state: unconfirmed reading, not_started processing, null comment.
    const initial = jsonOf<{ data: Record<string, unknown> }>(
      await sendHttp(env.loopback, `/api/v1/handoffs/${id}?asUser=true`, { bearer: env.token }),
    ).data;
    expect(initial).toMatchObject({
      revision: 1,
      rowVersion: 1,
      read: { status: "unconfirmed" },
      processing: { status: "not_started" },
    });
    expect(
      jsonOf<{ data: unknown }>(
        await sendHttp(env.loopback, `/api/v1/handoffs/${id}/comment?asUser=true`, { bearer: env.token }),
      ).data,
    ).toBeNull();

    // Content delivery confirms Revision 1 reading without incrementing rowVersion, serving raw text verbatim.
    const content = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/artifact/content?asUser=true`, {
      bearer: env.token,
    });
    expect(content.status).toBe(200);
    expect(content.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(content.body).toContain("<script>window.pwned=true</script>");
    expect(cliJson(["get", id, "--as-user"], { home: env.home })).toMatchObject({
      rowVersion: 1,
      read: { status: "read", revision: 1 },
    });

    // General comment preserves exact text (including leading/trailing spaces, HTML tags, Korean) and bumps rowVersion.
    const exactComment = " General result <img src=x onerror='window.pwned=true'>\nSecond line 가 ";
    const setGeneral = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/comment?asUser=true`, {
      method: "PUT",
      bearer: env.token,
      body: { text: exactComment, purpose: "general", expectedRevision: 1, expectedRowVersion: 1 },
    });
    expect(setGeneral.status, setGeneral.body).toBe(200);
    expect(
      jsonOf<{ data: Record<string, unknown> }>(
        await sendHttp(env.loopback, `/api/v1/handoffs/${id}/comment?asUser=true`, { bearer: env.token }),
      ).data,
    ).toMatchObject({
      body: exactComment,
      purpose: "general",
      active: false,
      targetRevision: 1,
      authorKind: "user",
    });

    // Accept leaves processing not_started (acceptance != completion), reflected in both detail and outbox list.
    const accepted = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/accept?asUser=true`, {
      method: "POST",
      bearer: env.token,
      body: { expectedRevision: 1, expectedRowVersion: 2 },
    });
    expect(accepted.status, accepted.body).toBe(200);
    expect(cliJson(["get", id, "--as-user"], { home: env.home })).toMatchObject({
      reviewState: "accepted",
      processing: { status: "not_started" },
      nextActors: { reviewNextActor: null },
    });
    const outboxAfterAccept = jsonOf<{ data: { handoffs: Array<{ id: string; processing: { status: string } }> } }>(
      await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true&box=outbox", { bearer: env.token }),
    ).data.handoffs;
    expect(outboxAfterAccept.find((h) => h.id === id)?.processing.status).toBe("not_started");

    // Start processing with atomic comment over UDS -> in_progress, reflected in detail, comment, and list.
    const started = await sendHttp(env.uds, `/api/v1/handoffs/${id}/processing/start?asUser=true`, {
      method: "POST",
      body: { comment: "Started through explicit User proxy", expectedRevision: 1, expectedRowVersion: 3 },
    });
    expect(started.status, started.body).toBe(200);
    expect(cliJson(["get", id, "--as-user"], { home: env.home })).toMatchObject({
      reviewState: "accepted",
      processing: { status: "in_progress" },
    });
    expect(
      jsonOf<{ data: Record<string, unknown> }>(await sendHttp(env.uds, `/api/v1/handoffs/${id}/comment?asUser=true`))
        .data,
    ).toMatchObject({ body: "Started through explicit User proxy", purpose: "general", active: false });
    const outboxAfterStart = jsonOf<{ data: { handoffs: Array<{ id: string; processing: { status: string } }> } }>(
      await sendHttp(env.uds, "/api/v1/handoffs?asUser=true&box=outbox"),
    ).data.handoffs;
    expect(outboxAfterStart.find((h) => h.id === id)?.processing.status).toBe("in_progress");

    // Repeat start is refused with PROCESSING_STATE_CONFLICT.
    const repeatStart = await sendHttp(env.uds, `/api/v1/handoffs/${id}/processing/start?asUser=true`, {
      method: "POST",
      body: { expectedRevision: 1, expectedRowVersion: 4 },
    });
    expect(repeatStart.status).toBe(409);
    expect(jsonOf(repeatStart)).toMatchObject({ ok: false, error: { code: "PROCESSING_STATE_CONFLICT" } });

    // Complete processing with atomic comment -> completed, preserving acceptedRevision=1 and persisted comment.
    const completed = await sendHttp(env.uds, `/api/v1/handoffs/${id}/processing/complete?asUser=true`, {
      method: "POST",
      body: {
        comment: "Implemented and tested; please inspect the result.",
        expectedRevision: 1,
        expectedRowVersion: 4,
      },
    });
    expect(completed.status, completed.body).toBe(200);
    const acceptedDb = new DatabaseSync(join(env.home, "state", "sorage.sqlite3"), { readOnly: true });
    try {
      expect(acceptedDb.prepare("SELECT accepted_revision FROM handoffs WHERE id=?").get(id)).toEqual({
        accepted_revision: 1,
      });
    } finally {
      acceptedDb.close();
    }
    expect(cliJson(["get", id, "--as-user"], { home: env.home })).toMatchObject({
      reviewState: "accepted",
      processing: { status: "completed" },
    });
    expect(
      jsonOf<{ data: Record<string, unknown> }>(await sendHttp(env.uds, `/api/v1/handoffs/${id}/comment?asUser=true`))
        .data,
    ).toMatchObject({ body: "Implemented and tested; please inspect the result.", purpose: "general", active: false });

    // Archive + post-archive general comment keeps processing completed (verified in detail and includeArchived list).
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${id}/archive?asUser=true`, {
          method: "POST",
          bearer: env.token,
          body: {},
        })
      ).status,
    ).toBe(200);
    const postArchiveRowVersion = cliJson<{ rowVersion: number }>(["get", id, "--as-user"], {
      home: env.home,
    }).rowVersion;
    const archivedComment = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/comment?asUser=true`, {
      method: "PUT",
      bearer: env.token,
      body: {
        text: "Archived general update",
        purpose: "general",
        expectedRevision: 1,
        expectedRowVersion: postArchiveRowVersion,
      },
    });
    expect(archivedComment.status, archivedComment.body).toBe(200);
    expect(cliJson(["get", id, "--as-user"], { home: env.home })).toMatchObject({
      processing: { status: "completed" },
    });
    const outboxArchived = jsonOf<{ data: { handoffs: Array<{ id: string; processing: { status: string } }> } }>(
      await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true&box=outbox&includeArchived=true", {
        bearer: env.token,
      }),
    ).data.handoffs;
    expect(outboxArchived.find((h) => h.id === id)?.processing.status).toBe("completed");

    // Legacy unrecorded fixture returns unrecorded faithfully and direct complete retains prior comment.
    const legacy = sendFixture("Legacy unrecorded");
    cliJson(["accept", legacy, "--as-user", "--expected-revision", "1", "--expected-row-version", "1"], {
      home: env.home,
    });
    const db = new DatabaseSync(join(env.home, "state", "sorage.sqlite3"));
    try {
      db.prepare(
        "UPDATE handoffs SET read_status='unrecorded', read_revision=NULL, revision_read_at=NULL, processing_status='unrecorded' WHERE id=?",
      ).run(legacy);
    } finally {
      db.close();
    }
    const legacyGet = jsonOf<{ data: Record<string, unknown> }>(
      await sendHttp(env.loopback, `/api/v1/handoffs/${legacy}?asUser=true`, { bearer: env.token }),
    ).data;
    expect(legacyGet).toMatchObject({
      reviewState: "accepted",
      read: { status: "unrecorded" },
      processing: { status: "unrecorded" },
    });
    const outboxLegacy = jsonOf<{ data: { handoffs: Array<{ id: string; processing: { status: string } }> } }>(
      await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true&box=outbox", { bearer: env.token }),
    ).data.handoffs;
    expect(outboxLegacy.find((h) => h.id === legacy)?.processing.status).toBe("unrecorded");
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${legacy}/comment?asUser=true`, {
          method: "PUT",
          bearer: env.token,
          body: { text: "Retain this comment", purpose: "general", expectedRevision: 1, expectedRowVersion: 2 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${legacy}/processing/complete?asUser=true`, {
          method: "POST",
          bearer: env.token,
          body: { expectedRevision: 1, expectedRowVersion: 3 },
        })
      ).status,
    ).toBe(200);
    expect(cliJson(["get", legacy, "--as-user"], { home: env.home }).processing).toMatchObject({
      status: "completed",
      startedAt: null,
    });
    expect(cliJson<{ body: string }>(["comment", "show", legacy, "--as-user"], { home: env.home }).body).toBe(
      "Retain this comment",
    );

    // Active change_request blocks general comment replacement, processing/complete, accept, and start+comment,
    // while permitting commentless start and decline (which retains inactive attribution).
    const declined = sendFixture("Declined reporting");
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${declined}/comment?asUser=true`, {
          method: "PUT",
          bearer: env.token,
          body: {
            text: "Original explicit change request",
            purpose: "change_request",
            expectedRevision: 1,
            expectedRowVersion: 1,
          },
        })
      ).status,
    ).toBe(200);

    const blockedGeneral = await sendHttp(env.loopback, `/api/v1/handoffs/${declined}/comment?asUser=true`, {
      method: "PUT",
      bearer: env.token,
      body: { text: "Cannot replace active request", purpose: "general", expectedRevision: 1, expectedRowVersion: 2 },
    });
    expect(blockedGeneral.status).toBe(409);
    expect(jsonOf(blockedGeneral)).toMatchObject({ ok: false, error: { code: "REVIEW_NOTE_PRESENT" } });

    const blockedComplete = await sendHttp(
      env.loopback,
      `/api/v1/handoffs/${declined}/processing/complete?asUser=true`,
      {
        method: "POST",
        bearer: env.token,
        body: { expectedRevision: 1, expectedRowVersion: 2 },
      },
    );
    expect(blockedComplete.status).toBe(409);
    expect(jsonOf(blockedComplete)).toMatchObject({ ok: false, error: { code: "REVIEW_NOTE_PRESENT" } });

    const blockedAccept = await sendHttp(env.loopback, `/api/v1/handoffs/${declined}/accept?asUser=true`, {
      method: "POST",
      bearer: env.token,
      body: { expectedRevision: 1, expectedRowVersion: 2 },
    });
    expect(blockedAccept.status).toBe(409);
    expect(jsonOf(blockedAccept)).toMatchObject({ ok: false, error: { code: "REVIEW_NOTE_PRESENT" } });

    const blockedStartWithComment = await sendHttp(
      env.loopback,
      `/api/v1/handoffs/${declined}/processing/start?asUser=true`,
      {
        method: "POST",
        bearer: env.token,
        body: { comment: "Blocked while active request", expectedRevision: 1, expectedRowVersion: 2 },
      },
    );
    expect(blockedStartWithComment.status).toBe(409);
    expect(jsonOf(blockedStartWithComment)).toMatchObject({ ok: false, error: { code: "REVIEW_NOTE_PRESENT" } });

    // Commentless start succeeds while change_request is active, then decline stops processing.
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${declined}/processing/start?asUser=true`, {
          method: "POST",
          bearer: env.token,
          body: { expectedRevision: 1, expectedRowVersion: 2 },
        })
      ).status,
    ).toBe(200);
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${declined}/decline?asUser=true`, {
          method: "POST",
          bearer: env.token,
          body: { reason: "Out of scope", expectedRowVersion: 3 },
        })
      ).status,
    ).toBe(200);
    expect(
      jsonOf<{ data: Record<string, unknown> }>(
        await sendHttp(env.loopback, `/api/v1/handoffs/${declined}/comment?asUser=true`, { bearer: env.token }),
      ).data,
    ).toMatchObject({
      body: "Original explicit change request",
      purpose: "change_request",
      active: false,
      targetRevision: 1,
    });

    // General explanation after decline succeeds; read back terminal state/list; change_request and processing transitions fail HANDOFF_TERMINAL.
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${declined}/comment?asUser=true`, {
          method: "PUT",
          bearer: env.token,
          body: {
            text: "Later general explanation after decline",
            purpose: "general",
            expectedRevision: 1,
            expectedRowVersion: 4,
          },
        })
      ).status,
    ).toBe(200);
    expect(
      jsonOf<{ data: Record<string, unknown> }>(
        await sendHttp(env.loopback, `/api/v1/handoffs/${declined}?asUser=true`, { bearer: env.token }),
      ).data,
    ).toMatchObject({
      reviewState: "declined",
      processing: { status: "in_progress", completedAt: null },
    });
    expect(
      jsonOf<{ data: Record<string, unknown> }>(
        await sendHttp(env.loopback, `/api/v1/handoffs/${declined}/comment?asUser=true`, { bearer: env.token }),
      ).data,
    ).toMatchObject({
      body: "Later general explanation after decline",
      purpose: "general",
      active: false,
    });
    const inboxAfterDecline = jsonOf<{
      data: { handoffs: Array<{ id: string; reviewState: string; processing: { status: string } }> };
    }>(await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true", { bearer: env.token })).data.handoffs;
    expect(inboxAfterDecline.find((h) => h.id === declined)).toMatchObject({
      reviewState: "declined",
      processing: { status: "in_progress" },
    });
    const declinedChangeReq = await sendHttp(env.loopback, `/api/v1/handoffs/${declined}/comment?asUser=true`, {
      method: "PUT",
      bearer: env.token,
      body: { text: "Blocked", purpose: "change_request", expectedRevision: 1, expectedRowVersion: 5 },
    });
    expect(declinedChangeReq.status).toBe(409);
    expect(jsonOf(declinedChangeReq)).toMatchObject({ ok: false, error: { code: "HANDOFF_TERMINAL" } });

    const declinedComplete = await sendHttp(
      env.loopback,
      `/api/v1/handoffs/${declined}/processing/complete?asUser=true`,
      {
        method: "POST",
        bearer: env.token,
        body: { expectedRevision: 1, expectedRowVersion: 5 },
      },
    );
    expect(declinedComplete.status).toBe(409);
    expect(jsonOf(declinedComplete)).toMatchObject({ ok: false, error: { code: "HANDOFF_TERMINAL" } });

    // Older-Revision attribution survives revision to R2, and tombstone deletion clears comment and refuses writes.
    const older = sendFixture("Older attribution");
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${older}/comment?asUser=true`, {
          method: "PUT",
          bearer: env.token,
          body: { text: "Feedback about R1", purpose: "change_request", expectedRevision: 1, expectedRowVersion: 1 },
        })
      ).status,
    ).toBe(200);
    const replacementFile = join(env.home, "replacement.bin");
    writeFileSync(replacementFile, new Uint8Array([0, 1, 2, 3]));
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${older}/revise?asUser=true`, {
          method: "POST",
          bearer: env.token,
          body: { path: replacementFile, allowExternalSource: true, expectedRowVersion: 2 },
        })
      ).status,
    ).toBe(200);
    expect(cliJson(["get", older, "--as-user"], { home: env.home })).toMatchObject({
      revision: 2,
      read: { status: "unconfirmed" },
      processing: { status: "not_started" },
    });
    expect(
      jsonOf<{ data: Record<string, unknown> }>(
        await sendHttp(env.loopback, `/api/v1/handoffs/${older}/comment?asUser=true`, { bearer: env.token }),
      ).data,
    ).toMatchObject({ body: "Feedback about R1", targetRevision: 1, active: false });

    // Accept + delete tombstone removes comment and refuses comment mutations with HANDOFF_DELETED.
    cliJson(["accept", older, "--as-user", "--expected-revision", "2", "--expected-row-version", "3"], {
      home: env.home,
    });
    cliJson(["delete", "request", older, "--as-user"], { home: env.home });
    cliJson(["delete", "approve", older, "--as-user", "--confirm", "--expected-row-version", "5"], { home: env.home });
    const tombComment = await sendHttp(env.loopback, `/api/v1/handoffs/${older}/comment?asUser=true`, {
      method: "PUT",
      bearer: env.token,
      body: { text: "Blocked on tombstone", purpose: "general", expectedRevision: 2, expectedRowVersion: 6 },
    });
    expect(tombComment.status).toBe(409);
    expect(jsonOf(tombComment)).toMatchObject({ ok: false, error: { code: "HANDOFF_DELETED" } });

    // Withdrawn terminal Handoff permits general explanation (verified via detail/comment readback) but refuses processing start with HANDOFF_TERMINAL.
    const withdrawn = sendFixture("Withdrawn reporting");
    cliJson(["withdraw", withdrawn, "--as-user"], { home: env.home });
    const withdrawnRowVersion = cliJson<{ rowVersion: number }>(["get", withdrawn, "--as-user"], {
      home: env.home,
    }).rowVersion;
    expect(
      (
        await sendHttp(env.loopback, `/api/v1/handoffs/${withdrawn}/comment?asUser=true`, {
          method: "PUT",
          bearer: env.token,
          body: {
            text: "Terminal general explanation",
            purpose: "general",
            expectedRevision: 1,
            expectedRowVersion: withdrawnRowVersion,
          },
        })
      ).status,
    ).toBe(200);
    expect(
      jsonOf<{ data: Record<string, unknown> }>(
        await sendHttp(env.loopback, `/api/v1/handoffs/${withdrawn}?asUser=true`, { bearer: env.token }),
      ).data,
    ).toMatchObject({
      reviewState: "withdrawn",
      processing: { status: "not_started", completedAt: null },
    });
    expect(
      jsonOf<{ data: Record<string, unknown> }>(
        await sendHttp(env.loopback, `/api/v1/handoffs/${withdrawn}/comment?asUser=true`, { bearer: env.token }),
      ).data,
    ).toMatchObject({ body: "Terminal general explanation", purpose: "general", active: false });
    const withdrawnStart = await sendHttp(env.loopback, `/api/v1/handoffs/${withdrawn}/processing/start?asUser=true`, {
      method: "POST",
      bearer: env.token,
      body: { expectedRevision: 1, expectedRowVersion: withdrawnRowVersion + 1 },
    });
    expect(withdrawnStart.status).toBe(409);
    expect(jsonOf(withdrawnStart)).toMatchObject({ ok: false, error: { code: "HANDOFF_TERMINAL" } });
  });

  it("refuses stale ROW_VERSION_CONFLICT and REVISION_CONFLICT report proposals without mutating DB state until explicit reconciliation", async () => {
    const id = sendFixture("Conflict reporting");
    cliJson(
      [
        "comment",
        "set",
        id,
        "--as-user",
        "--text",
        "Competing writer",
        "--expected-revision",
        "1",
        "--expected-row-version",
        "1",
      ],
      { home: env.home },
    );

    const db = new DatabaseSync(join(env.home, "state", "sorage.sqlite3"), { readOnly: true });
    const state = () =>
      ["handoffs", "review_notes", "events"].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all());
    const before = state();
    try {
      const exact = " Unsent proposal <script>untrusted</script>\nLine 2 가 with trailing space ";
      const commentConflict = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/comment?asUser=true`, {
        method: "PUT",
        bearer: env.token,
        body: { text: exact, purpose: "change_request", expectedRevision: 1, expectedRowVersion: 1 },
      });
      expect(commentConflict.status).toBe(409);
      expect(jsonOf(commentConflict)).toMatchObject({ ok: false, error: { code: "ROW_VERSION_CONFLICT" } });
      expect(state()).toEqual(before);

      const completeConflict = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/processing/complete?asUser=true`, {
        method: "POST",
        bearer: env.token,
        body: { comment: exact, expectedRevision: 1, expectedRowVersion: 1 },
      });
      expect(completeConflict.status).toBe(409);
      expect(jsonOf(completeConflict)).toMatchObject({ ok: false, error: { code: "ROW_VERSION_CONFLICT" } });
      expect(state()).toEqual(before);

      // Reconcile with observed rowVersion=2.
      const reconciled = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/comment?asUser=true`, {
        method: "PUT",
        bearer: env.token,
        body: { text: "Reconciled deliberately", purpose: "general", expectedRevision: 1, expectedRowVersion: 2 },
      });
      expect(reconciled.status, reconciled.body).toBe(200);
      expect(cliJson<{ body: string }>(["comment", "show", id, "--as-user"], { home: env.home }).body).toBe(
        "Reconciled deliberately",
      );

      // Advance revision to R2 and submit stale expectedRevision=1 -> 409 REVISION_CONFLICT with zero DB writes.
      cliJson(["revise", id, "--as-user", "--body", "R2 document", "--expected-row-version", "3"], { home: env.home });
      const revBefore = state();
      const revConflict = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/comment?asUser=true`, {
        method: "PUT",
        bearer: env.token,
        body: { text: exact, purpose: "general", expectedRevision: 1, expectedRowVersion: 4 },
      });
      expect(revConflict.status).toBe(409);
      expect(jsonOf(revConflict)).toMatchObject({ ok: false, error: { code: "REVISION_CONFLICT" } });
      expect(state()).toEqual(revBefore);
    } finally {
      db.close();
    }
  });
});
