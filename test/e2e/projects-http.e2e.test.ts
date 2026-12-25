import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cliJson, jsonOf, sendHttp, startIsolatedDaemon } from "./daemon-http-helpers";
import { runCleanups } from "./helpers";

/**
 * Projects & Handoff listing HTTP E2E (re-homed from `web-projects.e2e.test.ts`
 * plus the surviving non-DOM `#6a` filter-encoding and `#6c` >200-row pagination
 * invariants from `web-ui-defects.e2e.test.ts` in M13 EPIC-027 TASK-187 under
 * ADR-0043): covers HTTP Project CRUD, bindings, root containment refusal,
 * unregistered Workspace visibility, `sender`/`recipient`/`state` filters with
 * special characters, and multi-page cursor pagination over >200 Handoffs
 * (RET-003, RET-007, PRJ-016, PRJ-022).
 */
let env: Awaited<ReturnType<typeof startIsolatedDaemon>>;

function seedBulkHandoffs(home: string, recipientProjectId: string, count: number): void {
  const db = new DatabaseSync(join(home, "state", "sorage.sqlite3"));
  try {
    db.exec("PRAGMA foreign_keys = ON");
    db.exec("BEGIN IMMEDIATE");
    db.exec("PRAGMA defer_foreign_keys = ON");
    const insertRecord = db.prepare(
      "INSERT INTO content_records (id, inline_text, storage_key, size_bytes, sha256, materialized, created_at) VALUES (?, CAST(? AS TEXT), NULL, ?, ?, 1, ?)",
    );
    const insertHandoff = db.prepare(
      "INSERT INTO handoffs (id, dispatch_group_id, supersedes_handoff_id, title, sender_kind, sender_project_id, sender_workspace_key, sender_path_snapshot, recipient_project_id, current_artifact_id, revision, row_version, review_state, consecutive_no_change_resolutions, pinned, read_status, processing_status, created_at, updated_at) VALUES (?, NULL, NULL, ?, 'user', NULL, NULL, NULL, ?, ?, 1, 1, 'awaiting_recipient', 0, 0, 'unconfirmed', 'not_started', ?, ?)",
    );
    const insertArtifact = db.prepare(
      "INSERT INTO artifacts (id, handoff_id, original_name, stored_name, mime_type, imported_from_path, created_at, content_record_id) VALUES (?, ?, ?, ?, 'text/markdown', NULL, ?, ?)",
    );
    const baseMs = Date.parse("2026-06-01T00:00:00.000Z");
    for (let i = 0; i < count; i++) {
      const hid = randomUUID();
      const aid = randomUUID();
      const cid = randomUUID();
      const body = `# Seeded ${i + 1}\n`;
      const digest = createHash("sha256").update(body, "utf8").digest("hex");
      const ts = new Date(baseMs + i * 1000).toISOString();
      insertRecord.run(cid, body, Buffer.byteLength(body, "utf8"), digest, ts);
      insertHandoff.run(hid, `Seeded Handoff ${i + 1}`, recipientProjectId, aid, ts, ts);
      insertArtifact.run(aid, hid, `seed-${i + 1}.md`, `seed-${i + 1}.md`, ts, cid);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  } finally {
    db.close();
  }
}

beforeAll(async () => {
  env = await startIsolatedDaemon("prjhttp-");
});

afterAll(() => runCleanups());

describe("HTTP Project lifecycle, containment, and Handoff filter/pagination queries", () => {
  it("adds, lists, shows, binds, unbinds, renames, archives, unarchives, and enforces root containment identically to the CLI", async () => {
    const firstDir = join(env.home, "first");
    const secondDir = join(env.home, "second");
    mkdirSync(firstDir, { recursive: true });
    mkdirSync(secondDir, { recursive: true });
    writeFileSync(join(firstDir, "note.md"), "# hi\n", "utf8");

    // Register Project over authenticated loopback HTTP.
    const added = await sendHttp(env.loopback, "/api/v1/projects", {
      method: "POST",
      bearer: env.token,
      body: { name: "HTTP Surface", dir: firstDir, asUser: true },
    });
    expect(added.status, added.body).toBe(201);
    const created = jsonOf<{ data: { project: { id: string; slug: string } } }>(added).data.project;
    expect(created.slug).toBe("http-surface");

    // Root containment refusal: binding "/" is rejected with 422 VAULT_CONTAINMENT.
    const rootBind = await sendHttp(env.loopback, `/api/v1/projects/${created.slug}/bindings`, {
      method: "POST",
      bearer: env.token,
      body: { dir: "/", asUser: true },
    });
    expect(rootBind.status).toBe(422);
    expect(jsonOf(rootBind)).toMatchObject({ ok: false, error: { code: "VAULT_CONTAINMENT" } });

    // Add a second binding and then remove it.
    const bound = await sendHttp(env.loopback, `/api/v1/projects/${created.slug}/bindings`, {
      method: "POST",
      bearer: env.token,
      body: { dir: secondDir, asUser: true },
    });
    expect(bound.status, bound.body).toBe(201);
    const bindingId = jsonOf<{ data: { id: string } }>(bound).data.id;

    const unbound = await sendHttp(
      env.loopback,
      `/api/v1/projects/${created.slug}/bindings/${bindingId}?dir=${encodeURIComponent(secondDir)}`,
      {
        method: "DELETE",
        bearer: env.token,
        body: { asUser: true },
      },
    );
    expect(unbound.status, unbound.body).toBe(200);

    // Rename, archive, and unarchive over HTTP.
    const renamed = await sendHttp(env.loopback, `/api/v1/projects/${created.slug}`, {
      method: "PATCH",
      bearer: env.token,
      body: { name: "HTTP Surface 2", asUser: true },
    });
    expect(renamed.status, renamed.body).toBe(200);

    expect(
      (
        await sendHttp(env.loopback, `/api/v1/projects/${created.slug}/archive`, {
          method: "POST",
          bearer: env.token,
        })
      ).status,
    ).toBe(200);
    expect(
      jsonOf<{ data: { project: { status: string } } }>(await sendHttp(env.uds, `/api/v1/projects/${created.slug}`))
        .data.project.status,
    ).toBe("archived");

    expect(
      (
        await sendHttp(env.loopback, `/api/v1/projects/${created.slug}/unarchive`, {
          method: "POST",
          bearer: env.token,
        })
      ).status,
    ).toBe(200);

    // CLI and UDS list/detail agree identically on final state.
    const cliView = cliJson<{ project: { displayName: string; status: string }; bindings: unknown[] }>(
      ["project", "show", "http-surface"],
      { home: env.home },
    );
    expect(cliView.project.displayName).toBe("HTTP Surface 2");
    expect(cliView.project.status).toBe("active");
    expect(cliView.bindings).toHaveLength(1);

    const udsList = jsonOf<{ data: Array<{ project: { slug: string; displayName: string } }> }>(
      await sendHttp(env.uds, "/api/v1/projects"),
    ).data;
    expect(
      udsList.some((entry) => entry.project.slug === "http-surface" && entry.project.displayName === "HTTP Surface 2"),
    ).toBe(true);

    // Unregistered Workspace send appears in Handoff listing as unregistered_workspace, never as a Project.
    const outside = join(env.home, "outside");
    mkdirSync(outside, { recursive: true });
    writeFileSync(join(outside, "loose.md"), "# loose\n", "utf8");
    const looseSent = cliJson<{ handoffs: Array<{ handoffId: string }> }>(
      ["send", "--to", "http-surface", "--title", "Loose", "--file", join(outside, "loose.md")],
      { home: env.home, cwd: outside },
    );
    const looseDetail = jsonOf<{ data: { senderKind: string; senderWorkspaceKey: string } }>(
      await sendHttp(env.loopback, `/api/v1/handoffs/${looseSent.handoffs[0]?.handoffId}?asUser=true`, {
        bearer: env.token,
      }),
    ).data;
    expect(looseDetail.senderKind).toBe("unregistered_workspace");
    expect(looseDetail.senderWorkspaceKey).toBeTruthy();

    // Post-send Project list confirms the unregistered Workspace was never registered as a recipient Project.
    const projectsAfterLoose = jsonOf<{ data: Array<{ project: { slug: string } }> }>(
      await sendHttp(env.loopback, "/api/v1/projects", { bearer: env.token }),
    ).data;
    expect(projectsAfterLoose.map((entry) => entry.project.slug)).toEqual(["http-surface"]);

    // Local-only project mutation routes are refused on UDS client context (403 FORBIDDEN_ACTOR).
    const udsCreateRefused = await sendHttp(env.uds, "/api/v1/projects", {
      method: "POST",
      body: { name: "Blocked UDS", dir: secondDir, asUser: true },
    });
    expect(udsCreateRefused.status).toBe(403);
    expect(jsonOf(udsCreateRefused)).toMatchObject({ ok: false, error: { code: "FORBIDDEN_ACTOR" } });
  });

  it("filters Handoffs by sender/recipient/state with encoded special characters and paginates completely beyond 200 rows", async () => {
    const alphaDir = join(env.home, "filter-alpha");
    const recvDir = join(env.home, "filter-receiver");
    const outsideDir = join(env.home, "outside-beyond-200");
    mkdirSync(alphaDir, { recursive: true });
    mkdirSync(recvDir, { recursive: true });
    mkdirSync(outsideDir, { recursive: true });

    const alphaId = cliJson<{ project: { id: string } }>(["project", "add", "--name", "Alpha", "--dir", alphaDir], {
      home: env.home,
      cwd: alphaDir,
    }).project.id;
    cliJson(["project", "add", "--name", "Filter Receiver", "--dir", recvDir], { home: env.home, cwd: recvDir });

    const matchingTitle = "Matching Sender and Recipient";
    cliJson(["send", "--to", "filter-receiver", "--title", matchingTitle, "--body", "Filter fixture"], {
      home: env.home,
      cwd: alphaDir,
    });

    // Deleted Handoff that must NOT leak when an injected sender value contains `&includeDeleted=true`.
    const deletedTitle = "Deleted Secret Handoff";
    const deletedId = cliJson<{ handoffs: Array<{ handoffId: string }> }>(
      ["send", "--as-user", "--to", "alpha", "--title", deletedTitle, "--body", "Tombstone body"],
      { home: env.home },
    ).handoffs[0]?.handoffId as string;
    cliJson(["accept", deletedId, "--as-user", "--expected-revision", "1", "--expected-row-version", "1"], {
      home: env.home,
    });
    cliJson(["delete", "request", deletedId, "--as-user"], { home: env.home });
    cliJson(["delete", "approve", deletedId, "--as-user", "--confirm", "--expected-row-version", "3"], {
      home: env.home,
    });

    // Old pending deletion request and old unregistered send pushed past row #200.
    const oldDeletionTitle = "Old Pending Deletion Beyond 200";
    const oldDeletionId = cliJson<{ handoffs: Array<{ handoffId: string }> }>(
      ["send", "--as-user", "--to", "alpha", "--title", oldDeletionTitle, "--body", "Old pending deletion"],
      { home: env.home },
    ).handoffs[0]?.handoffId as string;
    cliJson(["delete", "request", oldDeletionId, "--as-user"], { home: env.home });

    const looseDoc = join(outsideDir, "loose2.md");
    writeFileSync(looseDoc, "# Loose doc 2\n", "utf8");
    const unregId = cliJson<{ handoffs: Array<{ handoffId: string }> }>(
      ["send", "--to", "alpha", "--title", "Old Unregistered Beyond 200", "--file", looseDoc, "--allow-unregistered"],
      { home: env.home, cwd: outsideDir },
    ).handoffs[0]?.handoffId as string;
    const unregKey = cliJson<{ senderWorkspaceKey: string }>(["get", unregId, "--as-user"], {
      home: env.home,
    }).senderWorkspaceKey;

    const db = new DatabaseSync(join(env.home, "state", "sorage.sqlite3"));
    try {
      db.prepare("UPDATE handoffs SET updated_at = '2025-01-01T00:00:01.000Z' WHERE id = ?").run(oldDeletionId);
      db.prepare("UPDATE handoffs SET updated_at = '2025-01-01T00:00:02.000Z' WHERE id = ?").run(unregId);
    } finally {
      db.close();
    }

    seedBulkHandoffs(env.home, alphaId, 202);

    // 1. Exact sender + recipient filter returns only the matching Handoff.
    const matched = jsonOf<{ data: { handoffs: Array<{ title: string }> } }>(
      await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true&sender=alpha&recipient=filter-receiver", {
        bearer: env.token,
      }),
    ).data;
    expect(matched.handoffs).toHaveLength(1);
    expect(matched.handoffs[0]?.title).toBe(matchingTitle);

    // 2. Properly URL-encoded sender containing `+`, `&`, `?`, `%` does not inject includeDeleted=true or leak tombstones,
    //    and explicit state filtering excludes non-matching states and handles encoded special characters cleanly.
    const injectedSender = "alpha+beta&includeDeleted=true?x=1%20";
    const injectedRes = await sendHttp(
      env.loopback,
      `/api/v1/handoffs?asUser=true&sender=${encodeURIComponent(injectedSender)}`,
      { bearer: env.token },
    );
    expect(injectedRes.status).toBe(200);
    const injectedItems = jsonOf<{ data: { handoffs: Array<{ title: string }> } }>(injectedRes).data.handoffs;
    expect(injectedItems).toHaveLength(0);
    expect(injectedRes.body).not.toContain(deletedTitle);

    const acceptedOnly = jsonOf<{ data: { handoffs: Array<{ id: string; reviewState: string }> } }>(
      await sendHttp(env.loopback, "/api/v1/handoffs?asUser=true&state=accepted&includeDeleted=true", {
        bearer: env.token,
      }),
    ).data.handoffs;
    expect(acceptedOnly).toHaveLength(1);
    expect(acceptedOnly[0]).toMatchObject({ id: deletedId, reviewState: "accepted" });

    const specialState = "a+b&c?d%e";
    const specialStateRes = await sendHttp(
      env.loopback,
      `/api/v1/handoffs?asUser=true&state=${encodeURIComponent(specialState)}`,
      { bearer: env.token },
    );
    expect(specialStateRes.status).toBe(200);
    expect(jsonOf<{ data: { handoffs: unknown[] } }>(specialStateRes).data.handoffs).toEqual([]);

    // 3. Multi-page cursor enumeration beyond 200 rows discovers every unique Handoff (207 total),
    //    including the old pending deletion request (pendingDeletionRequest=true) and old unregistered workspace.
    const collected: Array<{
      id: string;
      title: string;
      pendingDeletionRequest: boolean;
      senderWorkspaceKey?: string | null;
      deletedAt?: string | null;
    }> = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const qs = new URLSearchParams({ asUser: "true", includeArchived: "true", includeDeleted: "true", limit: "200" });
      if (cursor !== null) qs.set("cursor", cursor);
      const res = await sendHttp(env.loopback, `/api/v1/handoffs?${qs.toString()}`, { bearer: env.token });
      expect(res.status, res.body).toBe(200);
      const page = jsonOf<{
        data: {
          handoffs: Array<{
            id: string;
            title: string;
            pendingDeletionRequest: boolean;
            senderWorkspaceKey?: string | null;
            deletedAt?: string | null;
          }>;
          nextCursor: string | null;
        };
      }>(res).data;
      collected.push(...page.handoffs);
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor !== null);

    expect(pages).toBe(2);
    expect(collected).toHaveLength(207);
    expect(new Set(collected.map((item) => item.id)).size).toBe(207);
    const oldDeletionRow = collected.find((item) => item.id === oldDeletionId);
    expect(oldDeletionRow).toMatchObject({ title: oldDeletionTitle, pendingDeletionRequest: true });
    expect(collected.some((item) => item.id === unregId && item.senderWorkspaceKey === unregKey)).toBe(true);
    expect(collected.filter((item) => item.deletedAt !== null && item.title === deletedTitle)).toHaveLength(1);
  });
});
