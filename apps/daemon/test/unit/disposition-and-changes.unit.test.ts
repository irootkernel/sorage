import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { openNodeDaemonDatabase } from "@sorage/adapters/src/daemon-command-ports";
import { createNodeInitPorts } from "@sorage/adapters/src/init-ports";
import {
  computeDomainChanges,
  readCoveredDomainChanges,
  sanitizeChangesError,
} from "@sorage/adapters/src/read-storage";
import { appError, initializeInstallation } from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import {
  headerSafeFilename,
  ifRangeMatchesEtag,
  parseArtifactContentDisposition,
} from "../../src/routes/handoff-read-routes";
import { parseChangesQuery } from "../../src/routes/ops-routes";

const tempDirs: string[] = [];
const savedHome = process.env.SORAGE_HOME;
afterEach(() => {
  if (savedHome === undefined) delete process.env.SORAGE_HOME;
  else process.env.SORAGE_HOME = savedHome;
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("parseArtifactContentDisposition (SVC-012, §43.9)", () => {
  it("returns undefined when disposition is omitted", () => {
    for (const url of [
      "/api/v1/handoffs/abc/artifact/content",
      "/api/v1/handoffs/abc/artifact/content?",
      "/api/v1/handoffs/abc/artifact/content?as=beta",
      "/api/v1/handoffs/abc/artifact/content?asUser=true",
      "/api/v1/handoffs/abc/artifact/content?as=beta&asUser=false",
    ]) {
      expect(parseArtifactContentDisposition(url), url).toEqual({ ok: true, value: undefined });
    }
  });

  it("accepts exact lowercase disposition=attachment (including percent-encoded characters)", () => {
    for (const url of [
      "/api/v1/handoffs/abc/artifact/content?disposition=attachment",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=attachment",
      "/api/v1/handoffs/abc/artifact/content?disposition=attachment&asUser=true",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=att%61chment",
      "/api/v1/handoffs/abc/artifact/content?as=beta&%64isposition=attachment",
    ]) {
      expect(parseArtifactContentDisposition(url), url).toEqual({ ok: true, value: "attachment" });
    }
  });

  it("refuses any invalid, empty, uppercase, whitespace, duplicate, or malformed disposition with CONFIG_INVALID", () => {
    for (const url of [
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=inline",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=Attachment",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=ATTACHMENT",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=%20attachment",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=attachment%20",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=+attachment",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=attachment+",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=attachment&disposition=attachment",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=attachment&disposition=inline",
      "/api/v1/handoffs/abc/artifact/content?as=beta&%64isposition=inline",
      "/api/v1/handoffs/abc/artifact/content?as=beta&%64isposition=attachment&disposition=attachment",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=%FF",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=%2",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=%ZZ",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=%C0%AF",
      "/api/v1/handoffs/abc/artifact/content?as=beta&disposition=%ED%A0%80",
      "/api/v1/handoffs/abc/artifact/content?%FF=1",
    ]) {
      const parsed = parseArtifactContentDisposition(url);
      expect(parsed.ok, url).toBe(false);
      if (!parsed.ok) {
        expect(parsed.error.code, url).toBe("CONFIG_INVALID");
      }
    }
  });
});

describe("parseChangesQuery (SVC-013, §43.9)", () => {
  it("accepts empty query strings", () => {
    expect(parseChangesQuery("/api/v1/changes")).toEqual({ ok: true, value: undefined });
    expect(parseChangesQuery("/api/v1/changes?")).toEqual({ ok: true, value: undefined });
    expect(parseChangesQuery("/api/v1/changes#frag")).toEqual({ ok: true, value: undefined });
  });

  it("refuses any query parameter or malformed percent-encoding with CONFIG_INVALID", () => {
    for (const url of [
      "/api/v1/changes?since=abc",
      "/api/v1/changes?marker=123",
      "/api/v1/changes?foo",
      "/api/v1/changes?%FF=1",
      "/api/v1/changes?a=%2",
    ]) {
      const parsed = parseChangesQuery(url);
      expect(parsed.ok, url).toBe(false);
      if (!parsed.ok) {
        expect(parsed.error.code, url).toBe("CONFIG_INVALID");
      }
    }
  });
});

describe("computeDomainChanges deterministic SQLite digests (SVC-013, §43.9)", () => {
  it("computes deterministic digests across empty, tombstoned, and tied-timestamp states", () => {
    const base = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
    const dir = mkdtempSync(join(base, "sr182u-"));
    tempDirs.push(dir);
    process.env.SORAGE_HOME = dir;
    const init = initializeInstallation(createNodeInitPorts(), {
      vaultPath: join(dir, "vault"),
      serverPort: 46399,
    });
    expect(init.ok).toBe(true);
    const db = openNodeDaemonDatabase(join(dir, "state"));
    try {
      const epochA = "11111111-1111-4111-8111-111111111111";
      const epochB = "22222222-2222-4222-8222-222222222222";
      const first = computeDomainChanges(db, epochA);
      const repeat = computeDomainChanges(db, epochA);
      expect(first.ok).toBe(true);
      expect(repeat).toEqual(first);
      if (!first.ok) throw new Error(first.error.message);

      expect(first.value.epoch).toBe(epochA);
      expect(first.value.marker).toMatch(/^[0-9a-f]{64}$/);
      expect(first.value.domains.handoffs).toMatch(/^[0-9a-f]{64}$/);
      expect(first.value.domains.memos).toMatch(/^[0-9a-f]{64}$/);
      expect(first.value.domains.channels).toMatch(/^[0-9a-f]{64}$/);

      // Changing installationId epoch changes top-level marker while domain digests stay identical.
      const diffEpoch = computeDomainChanges(db, epochB);
      expect(diffEpoch.ok).toBe(true);
      if (!diffEpoch.ok) throw new Error(diffEpoch.error.message);
      expect(diffEpoch.value.domains).toEqual(first.value.domains);
      expect(diffEpoch.value.marker).not.toBe(first.value.marker);

      // Seed a project and a tombstoned handoff (current_artifact_id IS NULL) to prove LEFT JOIN inclusion.
      const ts = "2026-12-17T08:00:00.000Z";
      db.prepare(
        `INSERT INTO projects (id, slug, display_name, description, status, created_at, updated_at)
         VALUES ('p1', 'alpha', 'Alpha', NULL, 'active', ?, ?)`,
      ).run(ts, ts);
      db.prepare(
        `INSERT INTO handoffs (
          id, title, sender_kind, recipient_project_id, current_artifact_id,
          revision, row_version, review_state, deleted_at, created_at, updated_at
        ) VALUES ('h-tomb', 'Deleted', 'user', 'p1', NULL, 1, 2, 'accepted', ?, ?, ?)`,
      ).run(ts, ts, ts);

      const withTombstone = computeDomainChanges(db, epochA);
      expect(withTombstone.ok).toBe(true);
      if (!withTombstone.ok) throw new Error(withTombstone.error.message);
      expect(withTombstone.value.domains.handoffs).not.toBe(first.value.domains.handoffs);
      expect(withTombstone.value.domains.memos).toBe(first.value.domains.memos);
      expect(withTombstone.value.domains.channels).toBe(first.value.domains.channels);

      // Tied-timestamp pin/archive row_version bump on the tombstone still advances handoffs digest.
      db.prepare(`UPDATE handoffs SET row_version = 3, pinned = 1 WHERE id = 'h-tomb'`).run();
      const pinnedTombstone = computeDomainChanges(db, epochA);
      expect(pinnedTombstone.ok).toBe(true);
      if (!pinnedTombstone.ok) throw new Error(pinnedTombstone.error.message);
      expect(pinnedTombstone.value.domains.handoffs).not.toBe(withTombstone.value.domains.handoffs);
      expect(pinnedTombstone.value.marker).not.toBe(withTombstone.value.marker);

      // Deletion request requested_at / resolved_at transitions advance handoffs digest even on tied timestamps.
      db.prepare(
        `INSERT INTO deletion_requests (id, handoff_id, requested_by_kind, status, requested_at, resolved_at)
         VALUES ('dr1', 'h-tomb', 'user', 'pending', ?, NULL)`,
      ).run(ts);
      const withDelReq = computeDomainChanges(db, epochA);
      expect(withDelReq.ok).toBe(true);
      if (!withDelReq.ok) throw new Error(withDelReq.error.message);
      expect(withDelReq.value.domains.handoffs).not.toBe(pinnedTombstone.value.domains.handoffs);

      db.prepare(`UPDATE deletion_requests SET status = 'rejected', resolved_at = ? WHERE id = 'dr1'`).run(ts);
      const resolvedDelReq = computeDomainChanges(db, epochA);
      expect(resolvedDelReq.ok).toBe(true);
      if (!resolvedDelReq.ok) throw new Error(resolvedDelReq.error.message);
      expect(resolvedDelReq.value.domains.handoffs).not.toBe(withDelReq.value.domains.handoffs);
    } finally {
      db.close();
    }
  });
});

describe("headerSafeFilename and ifRangeMatchesEtag (B1, B3, SVC-012)", () => {
  it("strips path prefixes, sanitizes control and non-ASCII bytes to printable ASCII, and guards empty/dot names", () => {
    expect(headerSafeFilename("notes.txt")).toBe("notes.txt");
    expect(headerSafeFilename('spec "v1".md')).toBe("spec _v1_.md");
    expect(headerSafeFilename("nested/dir/report.md")).toBe("report.md");
    expect(headerSafeFilename("C:\\Users\\alice\\secret\\report.md")).toBe("report.md");
    expect(headerSafeFilename("a/b\\c/file.bin")).toBe("file.bin");
    expect(headerSafeFilename("안내.md")).toBe("__.md");
    expect(headerSafeFilename("보고서 v2.txt")).toBe("___ v2.txt");
    expect(headerSafeFilename("a\r\nb\x00\x1f\x7fc.md")).toBe("a__b___c.md");
    expect(headerSafeFilename("")).toBe("artifact");
    expect(headerSafeFilename("   ")).toBe("artifact");
    expect(headerSafeFilename(".")).toBe("artifact");
    expect(headerSafeFilename("..")).toBe("artifact");
    expect(headerSafeFilename("nested/dir/")).toBe("artifact");
    expect(headerSafeFilename("nested/..")).toBe("artifact");
  });

  it("evaluates RFC 9110 §13.1.5 If-Range using strict strong ETag comparison", () => {
    const etag = '"deadbeef"';
    expect(ifRangeMatchesEtag([], etag)).toBe(true);
    expect(ifRangeMatchesEtag([etag], etag)).toBe(true);
    expect(ifRangeMatchesEtag([`  ${etag}  `], etag)).toBe(true);
    expect(ifRangeMatchesEtag(['"stale123"'], etag)).toBe(false);
    expect(ifRangeMatchesEtag([`W/${etag}`], etag)).toBe(false);
    expect(ifRangeMatchesEtag(["Wed, 21 Oct 2026 07:28:00 GMT"], etag)).toBe(false);
    expect(ifRangeMatchesEtag([etag, etag], etag)).toBe(false);
  });
});

describe("sanitizeChangesError and runtime contention surface (B2, NB #1, SVC-013)", () => {
  it("scrubs host paths from storage/Vault error envelopes while keeping code, safe details, and recovery", () => {
    const home = "/Users/alice/My Home";
    const vault = "/Users/alice/My Vault";

    const paused = sanitizeChangesError(
      {
        ...appError("SERVICE_PAUSED", "A Vault move or restore is in progress.", {
          lockPath: `${home}/run/vault-move.lock`,
        }),
        recovery: { suggestedCommand: "Wait and retry" },
      },
      [home],
    );
    expect(paused.code).toBe("SERVICE_PAUSED");
    expect(paused.details).toBeUndefined();
    expect(JSON.stringify(paused)).not.toContain(home);

    const vaultErr = sanitizeChangesError(
      {
        ...appError("VAULT_INTEGRITY_ERROR", `The Vault marker at ${vault}/.sorage-vault.json cannot be read.`, {
          vaultPath: vault,
          entryCount: 3,
        }),
        recovery: { suggestedCommand: "Confirm Vault readability" },
      },
      [home],
    );
    expect(vaultErr.code).toBe("VAULT_INTEGRITY_ERROR");
    expect(vaultErr.details).toEqual({ entryCount: 3 });
    expect(vaultErr.recovery).toEqual({ suggestedCommand: "Confirm Vault readability" });
    expect(JSON.stringify(vaultErr)).not.toContain(vault);

    const contentionErr = sanitizeChangesError(
      appError("STORAGE_INSPECTION_UNAVAILABLE", "Runtime storage is contended.", {
        storageContention: true,
        cause: `SQLITE_CANTOPEN ${home}/state/sorage.sqlite3`,
      }),
      [home],
    );
    expect(contentionErr.code).toBe("STORAGE_INSPECTION_UNAVAILABLE");
    expect(contentionErr.details).toEqual({ storageContention: true });
    expect(JSON.stringify(contentionErr)).not.toContain(home);

    const configYamlErr = sanitizeChangesError(
      {
        ...appError(
          "CONFIG_INVALID",
          `Invalid config.yaml: duplicate key vault.path:\n  path: ~/Private/Company/Vault\n  path: /Volumes/Work Drive/Clients/Secret/docs`,
          { configFile: `${home}/config.yaml`, path: "/Volumes/Work Drive/Clients/Secret/docs" },
        ),
        recovery: { suggestedCommand: "Fix config.yaml and run sorage config validate" },
      },
      [home],
    );
    expect(configYamlErr.code).toBe("CONFIG_INVALID");
    expect(configYamlErr.message).toBe("Sorage configuration is invalid or unreadable.");
    expect(configYamlErr.details).toBeUndefined();
    expect(configYamlErr.recovery).toEqual({ suggestedCommand: "Fix config.yaml and run sorage config validate" });
    const serializedConfigErr = JSON.stringify(configYamlErr);
    expect(serializedConfigErr).not.toContain("~/Private/Company/Vault");
    expect(serializedConfigErr).not.toContain("/Volumes/Work Drive/Clients/Secret/docs");
    expect(serializedConfigErr).not.toContain("Work Drive");
    expect(serializedConfigErr).not.toContain("Private/Company");
    expect(serializedConfigErr).not.toContain(home);
  });

  it("maps open-stage sidecar-gap contention to retryable 503 STORAGE_INSPECTION_UNAVAILABLE without host paths", () => {
    const base = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
    const dir = mkdtempSync(join(base, "sr182c-"));
    tempDirs.push(dir);
    process.env.SORAGE_HOME = dir;
    const init = initializeInstallation(createNodeInitPorts(), {
      vaultPath: join(dir, "vault"),
      serverPort: 46398,
    });
    expect(init.ok).toBe(true);

    // Create a WAL > 32 bytes with NO -shm companion to trigger open-stage sidecarGap contention.
    const walPath = join(dir, "state", "sorage.sqlite3-wal");
    const shmPath = join(dir, "state", "sorage.sqlite3-shm");
    if (existsSync(shmPath)) rmSync(shmPath, { force: true });
    writeFileSync(walPath, Buffer.alloc(64, 0x01));

    const res = readCoveredDomainChanges();
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.error.code).toBe("STORAGE_INSPECTION_UNAVAILABLE");
      expect(res.error.details).toEqual({ storageContention: true });
      expect(res.error.message).not.toContain("Memo storage");
      expect(JSON.stringify(res.error)).not.toContain(dir);
    }
  });
});
