import { mkdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cliJson, jsonOf, sendHttp, startIsolatedDaemon } from "./daemon-http-helpers";
import { runCleanups } from "./helpers";

/**
 * AJ-18 (re-homed in M13 EPIC-027 TASK-187 under ADR-0043): body creation over
 * authenticated loopback `POST /api/v1/handoffs/import-path` JSON `body` and CLI
 * `sorage send --body` (HND-023 Markdown materialization, User actor, multi-recipient
 * fan-out, inline reveal/fetch settlement, raw-text safety, input refusals, and
 * retirement of `POST /api/v1/handoffs/upload` under RET-002, RET-003, RET-007).
 */
let env: Awaited<ReturnType<typeof startIsolatedDaemon>>;

beforeAll(async () => {
  env = await startIsolatedDaemon("aj18-");
  for (const name of ["alpha", "beta"]) {
    const dir = join(env.home, name);
    mkdirSync(dir, { recursive: true });
    cliJson(["project", "add", "--name", name, "--dir", dir], { home: env.home, cwd: dir });
  }
});

afterAll(() => runCleanups());

describe("AJ-18 HTTP and CLI body composition and retired upload refusal", () => {
  it("creates User-authored Markdown Handoffs via loopback import-path JSON body, supports fan-out, enforces XOR/empty/cap refusals, and keeps path import", async () => {
    const bodyText = "# Compose body\n\nfrom authenticated loopback JSON.\n";
    const created = await sendHttp(env.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: env.token,
      body: {
        asUser: true,
        to: ["beta"],
        title: "Compose Body",
        body: bodyText,
      },
    });
    expect(created.status, created.body).toBe(201);
    const createdData = jsonOf<{
      ok: true;
      data: { handoffs: Array<{ handoffId: string }> };
    }>(created).data;
    expect(createdData.handoffs).toHaveLength(1);
    const handoffId = createdData.handoffs[0]?.handoffId ?? "";

    const detailRes = await sendHttp(env.loopback, `/api/v1/handoffs/${handoffId}?asUser=true`, {
      bearer: env.token,
    });
    expect(detailRes.status).toBe(200);
    const detail = jsonOf<{
      data: {
        senderKind: string;
        reviewState: string;
        currentArtifact: { originalName: string; mimeType: string; storageKey: string | null };
      };
    }>(detailRes).data;
    expect(detail.senderKind).toBe("user");
    expect(detail.reviewState).toBe("awaiting_recipient");
    expect(detail.currentArtifact.originalName).toBe("compose-body-1.md");
    expect(detail.currentArtifact.mimeType).toBe("text/markdown");
    expect(detail.currentArtifact.storageKey).toBeNull();

    // Content download with ?disposition=attachment returns exact UTF-8 bytes and attachment filename.
    const download = await sendHttp(
      env.loopback,
      `/api/v1/handoffs/${handoffId}/artifact/content?asUser=true&disposition=attachment`,
      { bearer: env.token },
    );
    expect(download.status).toBe(200);
    expect(download.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(download.headers["content-disposition"]).toBe('attachment; filename="compose-body-1.md"');
    expect(download.body).toBe(bodyText);

    // Multi-recipient body fan-out creates independent Handoffs under one Dispatch Group.
    const fanOut = await sendHttp(env.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: env.token,
      body: {
        asUser: true,
        to: ["alpha", "beta"],
        title: "Fanout Body",
        body: "# Shared fanout body\n",
      },
    });
    expect(fanOut.status, fanOut.body).toBe(201);
    const fanOutData = jsonOf<{
      data: { dispatchGroupId: string; handoffs: Array<{ handoffId: string }> };
    }>(fanOut).data;
    expect(fanOutData.dispatchGroupId).toBeTruthy();
    expect(fanOutData.handoffs).toHaveLength(2);
    expect(fanOutData.handoffs[0]?.handoffId).not.toBe(fanOutData.handoffs[1]?.handoffId);

    // Input refusals: both path and body, neither, whitespace-only body, and oversized body.
    const sampleFile = join(env.home, "sample.md");
    writeFileSync(sampleFile, "# File still works\n", "utf8");

    const both = await sendHttp(env.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: env.token,
      body: {
        asUser: true,
        allowExternalSource: true,
        to: ["beta"],
        title: "Both refused",
        path: sampleFile,
        body: "# should not send",
      },
    });
    expect(both.status).toBe(422);
    expect(jsonOf(both)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const neither = await sendHttp(env.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: env.token,
      body: { asUser: true, to: ["beta"], title: "Neither refused" },
    });
    expect(neither.status).toBe(422);
    expect(jsonOf(neither)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    const emptyBody = await sendHttp(env.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: env.token,
      body: { asUser: true, to: ["beta"], title: "Empty body refused", body: "   \n\t  " },
    });
    expect(emptyBody.status).toBe(422);
    expect(jsonOf(emptyBody)).toMatchObject({ ok: false, error: { code: "CONFIG_INVALID" } });

    // File path import continues to work cleanly.
    const fileOnly = await sendHttp(env.loopback, "/api/v1/handoffs/import-path", {
      method: "POST",
      bearer: env.token,
      body: {
        asUser: true,
        allowExternalSource: true,
        to: ["beta"],
        title: "File still works",
        path: sampleFile,
      },
    });
    expect(fileOnly.status, fileOnly.body).toBe(201);
    const fileId = jsonOf<{ data: { handoffs: Array<{ handoffId: string }> } }>(fileOnly).data.handoffs[0]?.handoffId;
    const fileDetail = jsonOf<{ data: { currentArtifact: { originalName: string } } }>(
      await sendHttp(env.loopback, `/api/v1/handoffs/${fileId}?asUser=true`, { bearer: env.token }),
    ).data;
    expect(fileDetail.currentArtifact.originalName).toBe("sample.md");

    // Oversized body above lowered artifact.maxBytes is refused without creating a Handoff.
    const cfg = jsonOf<{ data: { etag: string } }>(
      await sendHttp(env.loopback, "/api/v1/config", { bearer: env.token }),
    ).data;
    const lowerCap = await sendHttp(env.loopback, "/api/v1/config", {
      method: "PUT",
      bearer: env.token,
      headers: { "if-match": cfg.etag },
      body: { key: "artifact.maxBytes", value: "1024" },
    });
    expect(lowerCap.status).toBe(200);
    const loweredEtag = jsonOf<{ data: { etag: string } }>(lowerCap).data.etag;
    try {
      const oversized = await sendHttp(env.loopback, "/api/v1/handoffs/import-path", {
        method: "POST",
        bearer: env.token,
        body: { asUser: true, to: ["beta"], title: "Too large", body: "x".repeat(2048) },
      });
      expect(oversized.status).toBe(413);
      expect(jsonOf(oversized)).toMatchObject({ ok: false, error: { code: "ARTIFACT_TOO_LARGE" } });
    } finally {
      await sendHttp(env.loopback, "/api/v1/config", {
        method: "PUT",
        bearer: env.token,
        headers: { "if-match": loweredEtag },
        body: { key: "artifact.maxBytes", value: "104857600" },
      });
    }
  });

  it("materializes CLI sorage send --body inline, reveals without settling a fetch, serves raw Markdown safely, and refuses retired upload/UDS import-path", async () => {
    const rawBody =
      '# Inline safety <T> & Co\n\n<img id="artifact-xss-probe" src=x onerror="window.__artifactXss=true">\n\n[unsafe](javascript:alert(1))\n\n![remote](https://attacker.invalid/pixel)\n';
    const cliSent = cliJson<{ handoffs: Array<{ handoffId: string }> }>(
      ["send", "--as-user", "--to", "beta", "--title", "Inline safety", "--body", rawBody],
      { home: env.home },
    );
    const id = cliSent.handoffs[0]?.handoffId ?? "";
    expect(id).not.toBe("");

    const detailBefore = jsonOf<{
      data: {
        firstFetchedAt: string | null;
        currentArtifact: { originalName: string; storageKey: string | null; sha256: string };
      };
    }>(await sendHttp(env.loopback, `/api/v1/handoffs/${id}?asUser=true`, { bearer: env.token })).data;
    expect(detailBefore.currentArtifact.originalName).toBe("inline-safety-1.md");
    expect(detailBefore.currentArtifact.storageKey).toBeNull();
    expect(detailBefore.firstFetchedAt).toBeNull();

    // Reveal materializes the read-only 0o444 fetch-cache file without settling firstFetchedAt.
    const revealed = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/artifact/reveal?asUser=true`, {
      method: "POST",
      bearer: env.token,
    });
    expect(revealed.status, revealed.body).toBe(200);
    const localPath = jsonOf<{ data: { localPath: string } }>(revealed).data.localPath;
    expect(localPath).toBe(join(env.home, "state", "fetch-cache", detailBefore.currentArtifact.sha256));
    expect(readFileSync(localPath, "utf8")).toBe(rawBody);
    expect(statSync(localPath).mode & 0o777).toBe(0o444);

    const eventsBeforeContent = cliJson<Array<{ eventType: string }>>(["events", id, "--as-user"], { home: env.home });
    expect(eventsBeforeContent.filter((e) => e.eventType === "ARTIFACT_FETCHED_FIRST_TIME")).toHaveLength(0);
    expect(
      jsonOf<{ data: { firstFetchedAt: string | null } }>(
        await sendHttp(env.loopback, `/api/v1/handoffs/${id}?asUser=true`, { bearer: env.token }),
      ).data.firstFetchedAt,
    ).toBeNull();

    // GET /artifact/content serves verbatim UTF-8 text/plain with nosniff + CSP and settles first fetch once.
    const content = await sendHttp(env.loopback, `/api/v1/handoffs/${id}/artifact/content?asUser=true`, {
      bearer: env.token,
    });
    expect(content.status).toBe(200);
    expect(content.headers["content-type"]).toBe("text/plain; charset=utf-8");
    expect(content.headers["x-content-type-options"]).toBe("nosniff");
    expect(content.body).toBe(rawBody);

    const eventsAfterContent = cliJson<Array<{ eventType: string }>>(["events", id, "--as-user"], { home: env.home });
    expect(eventsAfterContent.filter((e) => e.eventType === "ARTIFACT_FETCHED_FIRST_TIME")).toHaveLength(1);

    // Retired POST /api/v1/handoffs/upload returns 401 unauthenticated on loopback, and 405 authenticated & over UDS.
    const uploadUnauth = await sendHttp(env.loopback, "/api/v1/handoffs/upload", { method: "POST" });
    expect(uploadUnauth.status).toBe(401);
    expect(jsonOf(uploadUnauth)).toMatchObject({ ok: false, error: { code: "UNAUTHENTICATED" } });

    const uploadLoopback = await sendHttp(env.loopback, "/api/v1/handoffs/upload", {
      method: "POST",
      bearer: env.token,
    });
    expect(uploadLoopback.status).toBe(405);
    expect(jsonOf(uploadLoopback)).toMatchObject({ ok: false, error: { code: "METHOD_NOT_ALLOWED" } });

    const uploadUds = await sendHttp(env.uds, "/api/v1/handoffs/upload", { method: "POST" });
    expect(uploadUds.status).toBe(405);
    expect(jsonOf(uploadUds)).toMatchObject({ ok: false, error: { code: "METHOD_NOT_ALLOWED" } });

    // Local-only POST /api/v1/handoffs/import-path is refused over UDS client context (403 FORBIDDEN_ACTOR).
    const udsImport = await sendHttp(env.uds, "/api/v1/handoffs/import-path", {
      method: "POST",
      body: { asUser: true, to: ["beta"], title: "Blocked on UDS", body: "# blocked\n" },
    });
    expect(udsImport.status).toBe(403);
    expect(jsonOf(udsImport)).toMatchObject({ ok: false, error: { code: "FORBIDDEN_ACTOR" } });
  });
});
