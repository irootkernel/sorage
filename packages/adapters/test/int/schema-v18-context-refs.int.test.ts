import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  addMemo,
  backupRestore,
  backupVerify,
  canonicalJson,
  exportSnapshot,
  initializeInstallation,
  KNOWN_SCHEMA_HISTORY,
  knownSchemaMaximum,
  listMemos,
  memoSnapshotPath,
  type Result,
  SCHEMA_SURFACE_FLOORS,
  type SendOutcome,
  sendHandoffs,
  showMemo,
} from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { createNodeBackupCommandPorts } from "../../src/backup-command-ports";
import { createNodeHandoffReadPorts, createNodeSendPorts } from "../../src/handoff-command-ports";
import { createNodeInitPorts } from "../../src/init-ports";
import { createNodeMemoPorts } from "../../src/memo-command-ports";
import { inspectPreflight } from "../../src/preflight";
import { openSorageDatabase } from "../../src/sqlite/connection";
import { productionMigrationPlan } from "../../src/sqlite/migrations";
import { migrate, openAndMigrate, SchemaAdmissionError } from "../../src/sqlite/migrator";
import { openCoveredReadConnection } from "../../src/sqlite/read-admission";
import { FakeClock } from "../../src/testkit/fakes";
import { copyFixtureTreeToTempVault, TASK165_FIXTURE_ROOT } from "../fixtures/task165-snapshot-seeder";

const NOW = "2026-12-21T12:00:00.000Z";
const REF_GIT_REPO = "aq:git:repo:def1d916fe498a7319bc673ab7ab69b8e31e6404cdaa56222bd5ea613a920ac4";
const REF_GIT_WORKTREE = "aq:git:worktree:af0505fdc612ecfe26f0a012a3955d641b8851a8f20eec2173e04537937331b1";
const REF_FOREIGN = "aq:podway:run:run-2026-12-21_a.1";
const REF_ALT = "aq:herdr:pane:pane-001";

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

function unwrap<T, E extends { code: string; message: string }>(result: Result<T, E>): T {
  if (!result.ok) throw new Error(`${result.error.code}: ${result.error.message}`);
  return result.value;
}

function createIsolatedHome(prefix: string): {
  home: string;
  vault: string;
  database: string;
  alphaDir: string;
  betaDir: string;
  gammaDir: string;
  alphaId: string;
  betaId: string;
  gammaId: string;
} {
  const home = makeTempDir(prefix);
  const vault = join(home, "vault");
  const alphaDir = join(home, "work-alpha");
  const betaDir = join(home, "work-beta");
  const gammaDir = join(home, "work-gamma");
  mkdirSync(alphaDir, { recursive: true });
  mkdirSync(betaDir, { recursive: true });
  mkdirSync(gammaDir, { recursive: true });
  const clock = new FakeClock(Date.parse(NOW));
  unwrap(
    initializeInstallation(createNodeInitPorts({ env: { SORAGE_HOME: home }, userHome: home, clock }), {
      vaultPath: vault,
    }),
  );
  const database = join(home, "state", "sorage.sqlite3");
  const db = openSorageDatabase(database);
  const alphaId = "11111111-1111-4111-8111-111111111111";
  const betaId = "22222222-2222-4222-8222-222222222222";
  const gammaId = "33333333-3333-4333-8333-333333333333";
  const installId = JSON.parse(readFileSync(join(vault, ".sorage-vault.json"), "utf8")).installationId as string;
  try {
    const insertProject = db.prepare(
      "INSERT INTO projects (id, slug, display_name, description, status, created_at, updated_at) VALUES (?, ?, ?, NULL, 'active', ?, ?)",
    );
    const insertBinding = db.prepare(
      "INSERT INTO project_bindings (id, project_id, installation_id, binding_kind, directory, created_at, updated_at) VALUES (?, ?, ?, 'directory', ?, ?, ?)",
    );
    for (const [id, slug, dir] of [
      [alphaId, "alpha", alphaDir],
      [betaId, "beta", betaDir],
      [gammaId, "gamma", gammaDir],
    ] as const) {
      insertProject.run(id, slug, slug.toUpperCase(), NOW, NOW);
      insertBinding.run(randomUUID(), id, installId, dir, NOW, NOW);
    }
  } finally {
    db.close();
  }
  return { home, vault, database, alphaDir, betaDir, gammaDir, alphaId, betaId, gammaId };
}

function createEmptyTargetHome(prefix: string): { home: string; vault: string; database: string } {
  const home = makeTempDir(prefix);
  const vault = join(home, "vault");
  const clock = new FakeClock(Date.parse(NOW));
  unwrap(
    initializeInstallation(createNodeInitPorts({ env: { SORAGE_HOME: home }, userHome: home, clock }), {
      vaultPath: vault,
    }),
  );
  return { home, vault, database: join(home, "state", "sorage.sqlite3") };
}

describe("Schema 18 (m14-context-refs-v1) migration and forward-schema refusal", () => {
  it("upgrades a real schema-17 SQLite database additively to schema 18 with existing rows defaulting to '[]'", () => {
    const dir = makeTempDir("sorage-v17-to-v18-");
    const dbPath = join(dir, "sorage.sqlite3");
    const fullPlan = productionMigrationPlan();
    const v17Plan = {
      migrations: fullPlan.migrations.filter((m) => m.version <= 17),
      rebuilds: fullPlan.rebuilds.filter((m) => m.version <= 17),
    };

    const db = openSorageDatabase(dbPath);
    const handoffId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const memoId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const projectId = "11111111-1111-4111-8111-111111111111";
    const memoContentId = "cccccccc-cccc-4ccc-8ccc-cccccccccccc";
    try {
      migrate(db, v17Plan.migrations, () => NOW, { databasePath: dbPath, rebuilds: v17Plan.rebuilds });
      const maxBefore = (db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v;
      expect(maxBefore).toBe(17);

      const handoffColsBefore = (db.prepare("PRAGMA table_info(handoffs)").all() as Array<{ name: string }>).map(
        (c) => c.name,
      );
      const memoColsBefore = (db.prepare("PRAGMA table_info(project_memos)").all() as Array<{ name: string }>).map(
        (c) => c.name,
      );
      expect(handoffColsBefore).not.toContain("context_refs_json");
      expect(memoColsBefore).not.toContain("context_refs_json");

      db.prepare(
        "INSERT INTO projects (id, slug, display_name, description, status, created_at, updated_at) VALUES (?, 'alpha', 'Alpha', NULL, 'active', ?, ?)",
      ).run(projectId, NOW, NOW);
      const artifactId = "dddddddd-dddd-4ddd-8ddd-dddddddddddd";
      const artifactContentId = "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee";
      db.exec("BEGIN");
      db.exec("PRAGMA defer_foreign_keys = ON");
      db.prepare(
        `INSERT INTO content_records (id, inline_text, storage_key, size_bytes, sha256, materialized, created_at)
         VALUES (?, 'pre-m14 handoff', NULL, 15, ?, 1, ?)`,
      ).run(artifactContentId, createHash("sha256").update("pre-m14 handoff").digest("hex"), NOW);
      db.prepare(
        `INSERT INTO handoffs (id, title, sender_kind, recipient_project_id, current_artifact_id, revision, row_version, review_state,
          consecutive_no_change_resolutions, pinned, read_status, processing_status, created_at, updated_at)
         VALUES (?, 'Pre-M14 Handoff', 'user', ?, ?, 1, 1, 'awaiting_recipient', 0, 0, 'unconfirmed', 'not_started', ?, ?)`,
      ).run(handoffId, projectId, artifactId, NOW, NOW);
      db.prepare(
        `INSERT INTO artifacts (id, handoff_id, original_name, stored_name, mime_type, imported_from_path, created_at, content_record_id)
         VALUES (?, ?, 'note.md', 'note.md', 'text/markdown', NULL, ?, ?)`,
      ).run(artifactId, handoffId, NOW, artifactContentId);
      db.exec("COMMIT");
      db.prepare(
        `INSERT INTO content_records (id, inline_text, storage_key, size_bytes, sha256, materialized, created_at)
         VALUES (?, 'pre-m14 memo', NULL, 12, ?, 1, ?)`,
      ).run(memoContentId, createHash("sha256").update("pre-m14 memo").digest("hex"), NOW);
      db.prepare(
        `INSERT INTO project_memos (id, project_id, title, content_record_id, state, row_version, created_at, updated_at, created_by, updated_by, closed_at, closed_by)
         VALUES (?, ?, 'Pre-M14 Memo', ?, 'open', 1, ?, ?, '{"kind":"user","id":null}', '{"kind":"user","id":null}', NULL, NULL)`,
      ).run(memoId, projectId, memoContentId, NOW, NOW);
    } finally {
      db.close();
    }

    // Upgrade via production openAndMigrate to latest schema (18 + 19).
    const upgraded = openAndMigrate(dbPath, fullPlan.migrations, { rebuilds: fullPlan.rebuilds });
    try {
      expect(knownSchemaMaximum()).toBe(19);
      expect(SCHEMA_SURFACE_FLOORS).toEqual({
        operational: 1,
        preflight: 1,
        "send-replay": 4,
        memo: 7,
        channel: 11,
        exchange: 16,
      });
      const applied = upgraded.db
        .prepare("SELECT version, name FROM schema_migrations ORDER BY version")
        .all() as Array<{ version: number; name: string }>;
      expect(applied).toEqual([...KNOWN_SCHEMA_HISTORY]);
      expect(applied.at(-2)).toEqual({ version: 18, name: "m14-context-refs-v1" });
      expect(applied.at(-1)).toEqual({ version: 19, name: "m15-unbounded-exchange-goal-v1" });

      const handoffRow = upgraded.db.prepare("SELECT context_refs_json FROM handoffs WHERE id = ?").get(handoffId) as {
        context_refs_json: string;
      };
      const memoRow = upgraded.db.prepare("SELECT context_refs_json FROM project_memos WHERE id = ?").get(memoId) as {
        context_refs_json: string;
      };
      expect(handoffRow.context_refs_json).toBe("[]");
      expect(memoRow.context_refs_json).toBe("[]");
    } finally {
      upgraded.db.close();
    }
  });

  it("refuses a forward schema 20 database with STORAGE_SCHEMA_UNSUPPORTED across migrator, covered reads, and preflight", () => {
    const inst = createEmptyTargetHome("sorage-v20-forward-");
    const db = openSorageDatabase(inst.database);
    try {
      db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(
        20,
        "future-v20",
        NOW,
      );
    } finally {
      db.close();
    }

    const plan = productionMigrationPlan();
    let caught: unknown;
    try {
      openAndMigrate(inst.database, plan.migrations, { rebuilds: plan.rebuilds });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(SchemaAdmissionError);
    expect((caught as SchemaAdmissionError).error.code).toBe("STORAGE_SCHEMA_UNSUPPORTED");

    const covered = openCoveredReadConnection(inst.database, "handoff");
    expect(covered).toMatchObject({ ok: false, error: { code: "STORAGE_SCHEMA_UNSUPPORTED" } });

    const preflight = inspectPreflight(inst.home);
    expect(preflight.status).toBe("unsupported");
  });
});

describe("Internal context_refs persistence, DTO boundary, and D11 replay invariance", () => {
  it("persists context_refs on Handoffs and Memos, keeps public DTOs unchanged, and proves D11 replay invariance", () => {
    const inst = createIsolatedHome("sorage-v18-d11-");
    const clock = new FakeClock(Date.parse(NOW));
    const handoffKey = randomUUID();
    const memoKeyInline = randomUUID();
    const memoKeyFile = randomUUID();

    // 1. Handoff fan-out with duplicate explicit refs + D11 replay invariance.
    const handoffPorts = createNodeSendPorts({ env: { SORAGE_HOME: inst.home }, userHome: inst.home, clock });
    let firstSend: SendOutcome;
    let defaultSend: SendOutcome;
    try {
      firstSend = unwrap(
        sendHandoffs(handoffPorts, {
          to: ["beta", "gamma"],
          title: "D11 Handoff",
          body: "Handoff body content",
          allowExternalSource: false,
          allowUnregistered: false,
          idempotencyKey: handoffKey,
          path: inst.alphaDir,
          userHome: inst.home,
          contextRefs: [REF_GIT_REPO, REF_FOREIGN, REF_GIT_REPO, REF_GIT_WORKTREE],
        }),
      );
      expect(firstSend.replayed).toBe(false);
      expect(firstSend.handoffs).toHaveLength(2);
      // Boundary check: SendOutcome / SentHandoff stays unchanged in TASK-190.
      expect(Object.hasOwn(firstSend, "context_refs")).toBe(false);
      expect(Object.hasOwn(firstSend.handoffs[0] as object, "context_refs")).toBe(false);

      // Malformed / >16 explicit contextRefs MUST fail closed BEFORE receipt lookup.
      expect(
        sendHandoffs(handoffPorts, {
          to: ["beta", "gamma"],
          title: "D11 Handoff",
          body: "Handoff body content",
          allowExternalSource: false,
          allowUnregistered: false,
          idempotencyKey: handoffKey,
          path: inst.alphaDir,
          userHome: inst.home,
          contextRefs: ["invalid-ref"],
        }),
      ).toMatchObject({ ok: false, error: { code: "HANDOFF_INVALID_INPUT" } });
      expect(
        sendHandoffs(handoffPorts, {
          to: ["beta", "gamma"],
          title: "D11 Handoff",
          body: "Handoff body content",
          allowExternalSource: false,
          allowUnregistered: false,
          idempotencyKey: handoffKey,
          path: inst.alphaDir,
          userHome: inst.home,
          contextRefs: Array.from({ length: 17 }, () => REF_GIT_REPO),
        }),
      ).toMatchObject({ ok: false, error: { code: "HANDOFF_INVALID_INPUT" } });

      // Replay with altered & empty contextRefs MUST succeed without IDEMPOTENCY_CONFLICT and keep first-recorded refs.
      const replayedAltered = unwrap(
        sendHandoffs(handoffPorts, {
          to: ["beta", "gamma"],
          title: "D11 Handoff",
          body: "Handoff body content",
          allowExternalSource: false,
          allowUnregistered: false,
          idempotencyKey: handoffKey,
          path: inst.alphaDir,
          userHome: inst.home,
          contextRefs: [REF_ALT],
        }),
      );
      expect(replayedAltered).toEqual({ ...firstSend, replayed: true });
      const replayedEmpty = unwrap(
        sendHandoffs(handoffPorts, {
          to: ["beta", "gamma"],
          title: "D11 Handoff",
          body: "Handoff body content",
          allowExternalSource: false,
          allowUnregistered: false,
          idempotencyKey: handoffKey,
          path: inst.alphaDir,
          userHome: inst.home,
          contextRefs: [],
        }),
      );
      expect(replayedEmpty).toEqual({ ...firstSend, replayed: true });

      // Default send without contextRefs stores '[]'.
      defaultSend = unwrap(
        sendHandoffs(handoffPorts, {
          to: ["beta"],
          title: "Default Handoff",
          body: "Handoff body content",
          allowExternalSource: false,
          allowUnregistered: false,
          path: inst.alphaDir,
          userHome: inst.home,
        }),
      );
    } finally {
      handoffPorts.close();
    }

    // Verify read-store projects verbatim context_refs on public HandoffView (TASK-191, CTX-007).
    const readPorts = createNodeHandoffReadPorts({ env: { SORAGE_HOME: inst.home }, userHome: inst.home, clock });
    try {
      for (const sent of firstSend.handoffs) {
        const loaded = unwrap(readPorts.handoffs.loadHandoff(sent.handoffId));
        expect(loaded?.contextRefs).toEqual([REF_GIT_REPO, REF_FOREIGN, REF_GIT_WORKTREE]);
        expect(loaded?.view.context_refs).toEqual([REF_GIT_REPO, REF_FOREIGN, REF_GIT_WORKTREE]);
      }
      const defaultLoaded = unwrap(readPorts.handoffs.loadHandoff(defaultSend.handoffs[0]?.handoffId as string));
      expect(defaultLoaded?.contextRefs).toEqual([]);
      expect(defaultLoaded?.view.context_refs).toEqual([]);
    } finally {
      readPorts.close();
    }

    // 2. Memo creation (inline + file-backed >64KiB) with D11 replay invariance.
    const db = openSorageDatabase(inst.database);
    const memoPorts = createNodeMemoPorts({
      env: { SORAGE_HOME: inst.home },
      userHome: inst.home,
      database: db,
      clock,
    });
    let inlineMemoId = "";
    let fileMemoId = "";
    try {
      const inlineFirst = unwrap(
        addMemo(
          memoPorts,
          { projectId: inst.alphaId, title: "Inline Memo", body: "inline memo body" },
          { mode: "execute", idempotencyKey: memoKeyInline },
          undefined,
          [REF_FOREIGN, REF_GIT_REPO, REF_FOREIGN],
        ),
      );
      inlineMemoId = inlineFirst.memo.id;
      expect(inlineFirst.replayed).toBe(false);
      // TASK-191: MemoDetail and MemoSummary return verbatim context_refs.
      expect(inlineFirst.memo.context_refs).toEqual([REF_FOREIGN, REF_GIT_REPO]);
      expect(unwrap(showMemo(memoPorts, inlineMemoId)).context_refs).toEqual([REF_FOREIGN, REF_GIT_REPO]);
      const listed = unwrap(listMemos(memoPorts, { projectId: inst.alphaId }));
      expect(listed.items[0]?.context_refs).toEqual([REF_FOREIGN, REF_GIT_REPO]);

      // Invalid explicit contextRefs fails BEFORE receipt lookup.
      expect(
        addMemo(
          memoPorts,
          { projectId: inst.alphaId, title: "Inline Memo", body: "inline memo body" },
          { mode: "execute", idempotencyKey: memoKeyInline },
          undefined,
          ["bad-ref"],
        ),
      ).toMatchObject({ ok: false, error: { code: "MEMO_INVALID_INPUT" } });

      // Replay with altered & empty contextRefs (execute and replay-only) -> zero IDEMPOTENCY_CONFLICT.
      const inlineReplayAltered = unwrap(
        addMemo(
          memoPorts,
          { projectId: inst.alphaId, title: "Inline Memo", body: "inline memo body" },
          { mode: "execute", idempotencyKey: memoKeyInline },
          undefined,
          [REF_ALT],
        ),
      );
      expect(inlineReplayAltered).toEqual({ ...inlineFirst, replayed: true });
      const inlineReplayOnly = unwrap(
        addMemo(
          memoPorts,
          { projectId: inst.alphaId, title: "Inline Memo", body: "inline memo body" },
          { mode: "replay-only", idempotencyKey: memoKeyInline },
          undefined,
          [],
        ),
      );
      expect(inlineReplayOnly).toEqual({ ...inlineFirst, replayed: true });

      // File-backed Memo (>64 KiB) with contextRefs and replay invariance.
      const largeBody = `${"M".repeat(70_000)}\n`;
      const largeFirst = unwrap(
        addMemo(
          memoPorts,
          { projectId: inst.alphaId, title: "Large Memo", body: largeBody },
          { mode: "execute", idempotencyKey: memoKeyFile },
          undefined,
          [REF_GIT_WORKTREE],
        ),
      );
      fileMemoId = largeFirst.memo.id;
      const largeReplay = unwrap(
        addMemo(
          memoPorts,
          { projectId: inst.alphaId, title: "Large Memo", body: largeBody },
          { mode: "execute", idempotencyKey: memoKeyFile },
          undefined,
          [REF_ALT, REF_FOREIGN],
        ),
      );
      expect(largeReplay).toEqual({ ...largeFirst, replayed: true });

      // Default Memo without contextRefs stores '[]'.
      const defaultMemo = unwrap(addMemo(memoPorts, { projectId: inst.alphaId, title: "Default Memo", body: "plain" }));

      // Verify exact DB columns, D11 content digest equality, and zero context_refs in events.
      const handoffRows = db.prepare("SELECT id, context_refs_json FROM handoffs").all() as Array<{
        id: string;
        context_refs_json: string;
      }>;
      for (const sent of firstSend.handoffs) {
        expect(handoffRows.find((r) => r.id === sent.handoffId)?.context_refs_json).toBe(
          JSON.stringify([REF_GIT_REPO, REF_FOREIGN, REF_GIT_WORKTREE]),
        );
      }
      expect(handoffRows.find((r) => r.id === defaultSend.handoffs[0]?.handoffId)?.context_refs_json).toBe("[]");

      // Identical content body with vs without contextRefs produces identical content_records.sha256.
      const contentDigests = db
        .prepare("SELECT a.handoff_id, c.sha256 FROM artifacts a JOIN content_records c ON c.id = a.content_record_id")
        .all() as Array<{ handoff_id: string; sha256: string }>;
      const withRefsDigest = contentDigests.find((d) => d.handoff_id === firstSend.handoffs[0]?.handoffId)?.sha256;
      const withoutRefsDigest = contentDigests.find((d) => d.handoff_id === defaultSend.handoffs[0]?.handoffId)?.sha256;
      expect(withRefsDigest).toBe(withoutRefsDigest);

      const memoRows = db.prepare("SELECT id, context_refs_json FROM project_memos").all() as Array<{
        id: string;
        context_refs_json: string;
      }>;
      expect(memoRows.find((r) => r.id === inlineMemoId)?.context_refs_json).toBe(
        JSON.stringify([REF_FOREIGN, REF_GIT_REPO]),
      );
      expect(memoRows.find((r) => r.id === fileMemoId)?.context_refs_json).toBe(JSON.stringify([REF_GIT_WORKTREE]));
      expect(memoRows.find((r) => r.id === defaultMemo.memo.id)?.context_refs_json).toBe("[]");

      // No event metadata carries context_refs.
      const events = db.prepare("SELECT metadata_json FROM events").all() as Array<{ metadata_json: string }>;
      for (const row of events) {
        expect(row.metadata_json).not.toContain("context_refs");
        expect(row.metadata_json).not.toContain(REF_GIT_REPO);
        expect(row.metadata_json).not.toContain(REF_FOREIGN);
      }
    } finally {
      db.close();
    }
  });
});

describe("Backup Format 6 round-trip, strict validation, and Format 1-5 legacy compatibility", () => {
  it("round-trips Format 6 Handoffs and inline/file-backed Memos with redactWorkspacePaths: true", () => {
    const source = createIsolatedHome("sorage-f6-src-");
    const target = createEmptyTargetHome("sorage-f6-dst-");
    const clock = new FakeClock(Date.parse(NOW));

    // Seed Handoff (unregistered workspace so senderPathSnapshot is populated and gets redacted) + inline & file-backed Memos.
    const unregDir = makeTempDir("sorage-f6-unreg-");
    const handoffPorts = createNodeSendPorts({ env: { SORAGE_HOME: source.home }, userHome: source.home, clock });
    let handoffId = "";
    try {
      const sent = unwrap(
        sendHandoffs(handoffPorts, {
          to: ["beta"],
          title: "F6 Handoff",
          body: "Handoff body for F6",
          allowExternalSource: false,
          allowUnregistered: true,
          path: unregDir,
          userHome: source.home,
          contextRefs: [REF_GIT_REPO, REF_GIT_WORKTREE, REF_FOREIGN],
        }),
      );
      handoffId = sent.handoffs[0]?.handoffId as string;
    } finally {
      handoffPorts.close();
    }

    const db = openSorageDatabase(source.database);
    const memoPorts = createNodeMemoPorts({
      env: { SORAGE_HOME: source.home },
      userHome: source.home,
      database: db,
      clock,
    });
    let inlineMemoId = "";
    let fileMemoId = "";
    try {
      inlineMemoId = unwrap(
        addMemo(
          memoPorts,
          { projectId: source.alphaId, title: "F6 Inline Memo", body: "short body" },
          { mode: "execute" },
          undefined,
          [REF_FOREIGN, REF_ALT],
        ),
      ).memo.id;
      fileMemoId = unwrap(
        addMemo(
          memoPorts,
          { projectId: source.alphaId, title: "F6 File Memo", body: "L".repeat(70_000) },
          { mode: "execute" },
          undefined,
          [REF_GIT_REPO],
        ),
      ).memo.id;
    } finally {
      db.close();
    }

    // Export Format 6 with redactWorkspacePaths: true (default).
    const srcBackup = createNodeBackupCommandPorts({
      env: { SORAGE_HOME: source.home },
      userHome: source.home,
      clock,
    });
    const exportPorts = unwrap(srcBackup.exportPorts());
    expect(exportPorts.redactWorkspacePaths).toBe(true);
    unwrap(exportSnapshot(exportPorts));

    const manifest = JSON.parse(readFileSync(join(source.vault, "snapshots", "manifest.json"), "utf8")) as {
      formatVersion: number;
      counts: Record<string, number>;
      memoDigests: Record<string, string>;
      contentDigests: Record<string, string>;
    };
    expect(manifest.formatVersion).toBe(7);
    expect(Object.keys(manifest).sort()).toEqual(["contentDigests", "counts", "formatVersion", "memoDigests"]);

    // Verify Handoff shard: senderPathSnapshot redacted, context_refs preserved verbatim.
    const handoffShardPath = join(source.vault, "snapshots", "handoffs", handoffId.slice(0, 2), `${handoffId}.json`);
    const handoffShard = JSON.parse(readFileSync(handoffShardPath, "utf8")) as Record<string, unknown>;
    expect(Object.hasOwn(handoffShard, "senderPathSnapshot")).toBe(false);
    expect(handoffShard.context_refs).toEqual([REF_GIT_REPO, REF_GIT_WORKTREE, REF_FOREIGN]);

    // Verify Memo shards: context_refs preserved verbatim on both inline and file-backed shards.
    const inlineShard = JSON.parse(
      readFileSync(join(source.vault, "snapshots", unwrap(memoSnapshotPath(inlineMemoId))), "utf8"),
    ) as Record<string, unknown>;
    const fileShard = JSON.parse(
      readFileSync(join(source.vault, "snapshots", unwrap(memoSnapshotPath(fileMemoId))), "utf8"),
    ) as Record<string, unknown>;
    expect(inlineShard.context_refs).toEqual([REF_FOREIGN, REF_ALT]);
    expect(fileShard.context_refs).toEqual([REF_GIT_REPO]);

    // events.jsonl carries no context_refs.
    const eventsRaw = readFileSync(join(source.vault, "snapshots", "events.jsonl"), "utf8");
    expect(eventsRaw).not.toContain("context_refs");
    expect(eventsRaw).not.toContain(REF_GIT_REPO);

    // backupVerify succeeds (only expected finding is absent Git repo).
    const verified = unwrap(backupVerify(unwrap(srcBackup.verifyPorts()), { now: new Date(NOW) }));
    expect(verified.findings).toEqual([
      "The Vault has no Git repository; re-run sorage init --initialize-git to initialize one.",
    ]);

    // Dry-run and full restore into empty isolated target home.
    const restorePorts = unwrap(
      createNodeBackupCommandPorts({
        env: { SORAGE_HOME: target.home },
        userHome: target.home,
        sourcePath: source.vault,
        clock,
      }).restorePorts(),
    );
    unwrap(backupRestore(restorePorts, { dryRun: true }));
    unwrap(backupRestore(restorePorts, { dryRun: false }));

    const restoredDb = openSorageDatabase(target.database);
    try {
      const restoredHandoff = restoredDb
        .prepare("SELECT context_refs_json, sender_path_snapshot FROM handoffs WHERE id = ?")
        .get(handoffId) as { context_refs_json: string; sender_path_snapshot: string | null };
      expect(restoredHandoff.sender_path_snapshot).toBeNull();
      expect(restoredHandoff.context_refs_json).toBe(JSON.stringify([REF_GIT_REPO, REF_GIT_WORKTREE, REF_FOREIGN]));

      const restoredInline = restoredDb
        .prepare("SELECT context_refs_json FROM project_memos WHERE id = ?")
        .get(inlineMemoId) as { context_refs_json: string };
      const restoredFile = restoredDb
        .prepare("SELECT context_refs_json FROM project_memos WHERE id = ?")
        .get(fileMemoId) as { context_refs_json: string };
      expect(restoredInline.context_refs_json).toBe(JSON.stringify([REF_FOREIGN, REF_ALT]));
      expect(restoredFile.context_refs_json).toBe(JSON.stringify([REF_GIT_REPO]));
    } finally {
      restoredDb.close();
    }
  });

  it("refuses corrupt, duplicate, missing, or >16 Format 6 context_refs and forward format 7 before mutation", () => {
    const cases: Array<{
      label: string;
      expectedCode: "VAULT_INTEGRITY_ERROR" | "VAULT_SCHEMA_UNSUPPORTED";
      tamper: (vault: string, handoffId: string, memoId: string) => void;
    }> = [
      {
        label: "missing handoff context_refs",
        expectedCode: "VAULT_INTEGRITY_ERROR",
        tamper: (vault, handoffId) => {
          const path = join(vault, "snapshots", "handoffs", handoffId.slice(0, 2), `${handoffId}.json`);
          const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
          delete parsed.context_refs;
          writeFileSync(path, canonicalJson(parsed));
        },
      },
      {
        label: "duplicate handoff context_refs",
        expectedCode: "VAULT_INTEGRITY_ERROR",
        tamper: (vault, handoffId) => {
          const path = join(vault, "snapshots", "handoffs", handoffId.slice(0, 2), `${handoffId}.json`);
          const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
          parsed.context_refs = [REF_GIT_REPO, REF_GIT_REPO];
          writeFileSync(path, canonicalJson(parsed));
        },
      },
      {
        label: "malformed handoff context_refs",
        expectedCode: "VAULT_INTEGRITY_ERROR",
        tamper: (vault, handoffId) => {
          const path = join(vault, "snapshots", "handoffs", handoffId.slice(0, 2), `${handoffId}.json`);
          const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
          parsed.context_refs = [" aq:sorage:memo:bad "];
          writeFileSync(path, canonicalJson(parsed));
        },
      },
      {
        label: "missing memo context_refs (with updated digest)",
        expectedCode: "VAULT_INTEGRITY_ERROR",
        tamper: (vault, _handoffId, memoId) => {
          const rel = unwrap(memoSnapshotPath(memoId));
          const path = join(vault, "snapshots", rel);
          const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
          delete parsed.context_refs;
          const bytes = Buffer.from(canonicalJson(parsed), "utf8");
          writeFileSync(path, bytes);
          const manifestPath = join(vault, "snapshots", "manifest.json");
          const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { memoDigests: Record<string, string> };
          manifest.memoDigests[rel] = createHash("sha256").update(bytes).digest("hex");
          writeFileSync(manifestPath, canonicalJson(manifest));
        },
      },
      {
        label: "duplicate memo context_refs (with updated digest)",
        expectedCode: "VAULT_INTEGRITY_ERROR",
        tamper: (vault, _handoffId, memoId) => {
          const rel = unwrap(memoSnapshotPath(memoId));
          const path = join(vault, "snapshots", rel);
          const parsed = JSON.parse(readFileSync(path, "utf8")) as Record<string, unknown>;
          parsed.context_refs = [REF_FOREIGN, REF_FOREIGN];
          const bytes = Buffer.from(canonicalJson(parsed), "utf8");
          writeFileSync(path, bytes);
          const manifestPath = join(vault, "snapshots", "manifest.json");
          const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { memoDigests: Record<string, string> };
          manifest.memoDigests[rel] = createHash("sha256").update(bytes).digest("hex");
          writeFileSync(manifestPath, canonicalJson(manifest));
        },
      },
      {
        label: "forward formatVersion 8",
        expectedCode: "VAULT_SCHEMA_UNSUPPORTED",
        tamper: (vault) => {
          const manifestPath = join(vault, "snapshots", "manifest.json");
          const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as Record<string, unknown>;
          manifest.formatVersion = 8;
          writeFileSync(manifestPath, canonicalJson(manifest));
        },
      },
    ];

    for (const testCase of cases) {
      const source = createIsolatedHome("sorage-f6-corrupt-src-");
      const target = createEmptyTargetHome("sorage-f6-corrupt-dst-");
      const clock = new FakeClock(Date.parse(NOW));

      const handoffPorts = createNodeSendPorts({ env: { SORAGE_HOME: source.home }, userHome: source.home, clock });
      let handoffId = "";
      try {
        handoffId = unwrap(
          sendHandoffs(handoffPorts, {
            to: ["beta"],
            title: "Corrupt test",
            body: "body",
            allowExternalSource: false,
            allowUnregistered: false,
            path: source.alphaDir,
            userHome: source.home,
            contextRefs: [REF_GIT_REPO],
          }),
        ).handoffs[0]?.handoffId as string;
      } finally {
        handoffPorts.close();
      }

      const db = openSorageDatabase(source.database);
      let memoId = "";
      try {
        const memoPorts = createNodeMemoPorts({
          env: { SORAGE_HOME: source.home },
          userHome: source.home,
          database: db,
          clock,
        });
        memoId = unwrap(
          addMemo(
            memoPorts,
            { projectId: source.alphaId, title: "Corrupt memo", body: "body" },
            { mode: "execute" },
            undefined,
            [REF_FOREIGN],
          ),
        ).memo.id;
      } finally {
        db.close();
      }

      const srcBackup = createNodeBackupCommandPorts({
        env: { SORAGE_HOME: source.home },
        userHome: source.home,
        clock,
      });
      unwrap(exportSnapshot(unwrap(srcBackup.exportPorts())));

      testCase.tamper(source.vault, handoffId, memoId);

      const verifyRes = backupVerify(unwrap(srcBackup.verifyPorts()), { now: new Date(NOW) });
      expect(verifyRes, `verify: ${testCase.label}`).toMatchObject({
        ok: false,
        error: { code: testCase.expectedCode },
      });

      const restorePorts = unwrap(
        createNodeBackupCommandPorts({
          env: { SORAGE_HOME: target.home },
          userHome: target.home,
          sourcePath: source.vault,
          clock,
        }).restorePorts(),
      );
      expect(backupRestore(restorePorts, { dryRun: true }), `dry-run: ${testCase.label}`).toMatchObject({
        ok: false,
        error: { code: testCase.expectedCode },
      });
      expect(backupRestore(restorePorts, { dryRun: false }), `restore: ${testCase.label}`).toMatchObject({
        ok: false,
        error: { code: testCase.expectedCode },
      });

      // Target database must remain completely empty after refusal.
      const checkDb = openSorageDatabase(target.database);
      try {
        expect((checkDb.prepare("SELECT COUNT(*) AS n FROM projects").get() as { n: number }).n).toBe(0);
      } finally {
        checkDb.close();
      }
    }
  });

  it.each(["v1", "v2", "v3", "v4", "v5"] as const)(
    "restores frozen legacy Format %s defaulting context_refs_json to '[]' and rejects unexpected context_refs in legacy shards",
    (version) => {
      const fixtureVault = makeTempDir(`sorage-legacy-${version}-copy-`);
      copyFixtureTreeToTempVault(join(TASK165_FIXTURE_ROOT, "formats", version), fixtureVault, { artifactMode: 0o444 });
      const target = createEmptyTargetHome(`sorage-legacy-${version}-dst-`);
      const clock = new FakeClock(Date.parse(NOW));

      const restorePorts = unwrap(
        createNodeBackupCommandPorts({
          env: { SORAGE_HOME: target.home },
          userHome: target.home,
          sourcePath: fixtureVault,
          clock,
        }).restorePorts(),
      );
      unwrap(backupRestore(restorePorts, { dryRun: true }));
      unwrap(backupRestore(restorePorts, { dryRun: false }));

      const restoredDb = openSorageDatabase(target.database);
      try {
        const handoffs = restoredDb.prepare("SELECT id, context_refs_json FROM handoffs").all() as Array<{
          id: string;
          context_refs_json: string;
        }>;
        expect(handoffs.length).toBeGreaterThan(0);
        for (const row of handoffs) {
          expect(row.context_refs_json).toBe("[]");
        }
        const memos = restoredDb.prepare("SELECT id, context_refs_json FROM project_memos").all() as Array<{
          id: string;
          context_refs_json: string;
        }>;
        for (const row of memos) {
          expect(row.context_refs_json).toBe("[]");
        }

        // Now tamper a Handoff shard in the legacy copy with an unexpected context_refs key -> MUST fail closed!
        const firstHandoffId = handoffs[0]?.id as string;
        const shardPath = join(
          fixtureVault,
          "snapshots",
          "handoffs",
          firstHandoffId.slice(0, 2),
          `${firstHandoffId}.json`,
        );
        const shard = JSON.parse(readFileSync(shardPath, "utf8")) as Record<string, unknown>;
        shard.context_refs = [];
        writeFileSync(shardPath, canonicalJson(shard));

        const target2 = createEmptyTargetHome(`sorage-legacy-${version}-reject-handoff-`);
        const rejectPorts = unwrap(
          createNodeBackupCommandPorts({
            env: { SORAGE_HOME: target2.home },
            userHome: target2.home,
            sourcePath: fixtureVault,
            clock,
          }).restorePorts(),
        );
        expect(backupRestore(rejectPorts, { dryRun: true })).toMatchObject({
          ok: false,
          error: { code: "VAULT_INTEGRITY_ERROR" },
        });
        expect(backupRestore(rejectPorts, { dryRun: false })).toMatchObject({
          ok: false,
          error: { code: "VAULT_INTEGRITY_ERROR" },
        });

        // For Format 2-5 fixtures carrying Memos, also verify an unexpected context_refs on a Memo shard is rejected!
        if (memos.length > 0) {
          const memoVault = makeTempDir(`sorage-legacy-${version}-memo-copy-`);
          copyFixtureTreeToTempVault(join(TASK165_FIXTURE_ROOT, "formats", version), memoVault, {
            artifactMode: 0o444,
          });
          const memoRel = unwrap(memoSnapshotPath(memos[0]?.id as string));
          const memoShardPath = join(memoVault, "snapshots", memoRel);
          const memoShard = JSON.parse(readFileSync(memoShardPath, "utf8")) as Record<string, unknown>;
          memoShard.context_refs = [];
          const memoBytes = Buffer.from(canonicalJson(memoShard), "utf8");
          writeFileSync(memoShardPath, memoBytes);
          const manifestPath = join(memoVault, "snapshots", "manifest.json");
          const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { memoDigests: Record<string, string> };
          manifest.memoDigests[memoRel] = createHash("sha256").update(memoBytes).digest("hex");
          writeFileSync(manifestPath, canonicalJson(manifest));

          const target3 = createEmptyTargetHome(`sorage-legacy-${version}-reject-memo-`);
          const rejectMemoPorts = unwrap(
            createNodeBackupCommandPorts({
              env: { SORAGE_HOME: target3.home },
              userHome: target3.home,
              sourcePath: memoVault,
              clock,
            }).restorePorts(),
          );
          expect(backupRestore(rejectMemoPorts, { dryRun: true })).toMatchObject({
            ok: false,
            error: { code: "VAULT_INTEGRITY_ERROR" },
          });
          expect(backupRestore(rejectMemoPorts, { dryRun: false })).toMatchObject({
            ok: false,
            error: { code: "VAULT_INTEGRITY_ERROR" },
          });
        }
      } finally {
        restoredDb.close();
      }
    },
  );
});
