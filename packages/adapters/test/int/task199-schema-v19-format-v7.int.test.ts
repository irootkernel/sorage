import { createHash, randomUUID } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  ackMessages,
  addMemo,
  addParticipant,
  backupRestore,
  canonicalJson,
  createChannel,
  defaultConfiguration,
  exportSnapshot,
  initializeInstallation,
  KNOWN_SCHEMA_HISTORY,
  knownSchemaMaximum,
  listChannelMessages,
  postMessage,
  type Result,
  sendHandoffs,
  showMemo,
} from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { createNodeBackupCommandPorts } from "../../src/backup-command-ports";
import {
  captureChannelBodyText,
  createNodeChannelPorts,
  releaseAcceptedChannelBody,
} from "../../src/channel-command-ports";
import {
  applyConfigurationToDocument,
  emptyConfigurationDocument,
  parseConfigurationFile,
} from "../../src/config-codec";
import { createNodeHandoffReadPorts, createNodeSendPorts } from "../../src/handoff-command-ports";
import { createNodeInitPorts } from "../../src/init-ports";
import { createNodeMemoPorts } from "../../src/memo-command-ports";
import { createExchangeWorkingStore } from "../../src/exchange-working-store";
import { inspectPreflight } from "../../src/preflight";
import { openSorageDatabase } from "../../src/sqlite/connection";
import { productionMigrationPlan } from "../../src/sqlite/migrations";
import { migrate, openAndMigrate, SchemaAdmissionError } from "../../src/sqlite/migrator";
import { openCoveredReadConnection } from "../../src/sqlite/read-admission";
import { FakeClock } from "../../src/testkit/fakes";

const NOW = "2026-12-27T08:00:00.000Z";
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

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function createHome(prefix: string) {
  const home = makeTempDir(prefix);
  const vault = join(home, "vault");
  const alphaDir = join(home, "alpha");
  const betaDir = join(home, "beta");
  mkdirSync(alphaDir, { recursive: true });
  mkdirSync(betaDir, { recursive: true });
  const clock = new FakeClock(Date.parse(NOW));
  unwrap(
    initializeInstallation(createNodeInitPorts({ env: { SORAGE_HOME: home }, userHome: home, clock }), {
      vaultPath: vault,
    }),
  );
  const database = join(home, "state", "sorage.sqlite3");
  const installId = JSON.parse(readFileSync(join(vault, ".sorage-vault.json"), "utf8")).installationId as string;
  const alphaId = "11111111-1111-4111-8111-111111111111";
  const betaId = "22222222-2222-4222-8222-222222222222";
  const db = openSorageDatabase(database);
  try {
    const insertProject = db.prepare(
      "INSERT INTO projects (id, slug, display_name, description, status, created_at, updated_at) VALUES (?, ?, ?, NULL, 'active', ?, ?)",
    );
    const insertBinding = db.prepare(
      "INSERT INTO project_bindings (id, project_id, installation_id, binding_kind, directory, created_at, updated_at) VALUES (?, ?, ?, 'directory', ?, ?, ?)",
    );
    insertProject.run(alphaId, "alpha", "Alpha", NOW, NOW);
    insertProject.run(betaId, "beta", "Beta", NOW, NOW);
    insertBinding.run(randomUUID(), alphaId, installId, alphaDir, NOW, NOW);
    insertBinding.run(randomUUID(), betaId, installId, betaDir, NOW, NOW);
  } finally {
    db.close();
  }
  return { home, vault, database, alphaDir, betaDir, alphaId, betaId, clock };
}

function createEmptyTarget(prefix: string) {
  const home = makeTempDir(prefix);
  const vault = join(home, "vault");
  const clock = new FakeClock(Date.parse(NOW));
  unwrap(
    initializeInstallation(createNodeInitPorts({ env: { SORAGE_HOME: home }, userHome: home, clock }), {
      vaultPath: vault,
    }),
  );
  return { home, vault, database: join(home, "state", "sorage.sqlite3"), clock };
}

describe("TASK-199 Schema 18 -> 19 rebuild and forward schema 20 refusal", () => {
  it("rebuilds exchanges preserving all 8 columns, 9 FK tables, 20 KiB historical inline rows, and exchange_working_content <= 65536 CHECK", () => {
    const dir = makeTempDir("sorage-v18-to-v19-");
    const dbPath = join(dir, "sorage.sqlite3");
    const fullPlan = productionMigrationPlan();
    const v18Plan = {
      migrations: fullPlan.migrations.filter((m) => m.version <= 18),
      rebuilds: fullPlan.rebuilds.filter((m) => m.version <= 18),
    };

    const alphaId = "11111111-1111-4111-8111-111111111111";
    const betaId = "22222222-2222-4222-8222-222222222222";
    const exchangeId = "51000000-0000-4000-8000-000000000001";
    const contentId = "54000000-0000-4000-8000-000000000001";
    const materialId = "53000000-0000-4000-8000-000000000001";
    const requestId = "52000000-0000-4000-8000-000000000001";
    const inline20k = "W".repeat(20_480);

    const db = openSorageDatabase(dbPath);
    try {
      migrate(db, v18Plan.migrations, () => NOW, { databasePath: dbPath, rebuilds: v18Plan.rebuilds });
      expect((db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v).toBe(18);

      // Confirm v18 rejects > 8192-byte goal.
      db.prepare(
        "INSERT INTO projects (id, slug, display_name, description, status, created_at, updated_at) VALUES (?, 'alpha', 'Alpha', NULL, 'active', ?, ?)",
      ).run(alphaId, NOW, NOW);
      db.prepare(
        "INSERT INTO projects (id, slug, display_name, description, status, created_at, updated_at) VALUES (?, 'beta', 'Beta', NULL, 'active', ?, ?)",
      ).run(betaId, NOW, NOW);
      expect(() =>
        db
          .prepare(
            "INSERT INTO exchanges (id, opening_project_id, goal, criteria_json, created_at, last_seq, work_revision, notice_compatibility_at) VALUES (?, ?, ?, '[\"ok\"]', ?, 0, 1, NULL)",
          )
          .run(exchangeId, alphaId, "G".repeat(8_193), NOW),
      ).toThrow();

      // Seed exchanges with all 8 columns and all 9 dependent FK tables + 20 KiB inline working content.
      db.exec("BEGIN");
      db.prepare(
        `INSERT INTO exchanges (id, opening_project_id, goal, criteria_json, created_at, last_seq, work_revision, notice_compatibility_at)
         VALUES (?, ?, 'Original goal', '["crit-1"]', ?, 2, 3, ?)`,
      ).run(exchangeId, alphaId, NOW, NOW);
      db.prepare("INSERT INTO exchange_members (exchange_id, project_id) VALUES (?, ?), (?, ?)").run(
        exchangeId,
        alphaId,
        exchangeId,
        betaId,
      );
      db.prepare(
        "INSERT INTO exchange_creation_outcomes (project_id, operation_id, exchange_id, fingerprint) VALUES (?, 'op-create', ?, ?)",
      ).run(alphaId, exchangeId, sha256("create"));
      db.prepare(
        "INSERT INTO exchange_working_content (id, exchange_id, inline_text, storage_key, size_bytes, sha256, materialized) VALUES (?, ?, ?, NULL, ?, ?, 1)",
      ).run(contentId, exchangeId, inline20k, inline20k.length, sha256(inline20k));
      db.prepare(
        "INSERT INTO exchange_materials (exchange_id, id, owner_project_id, kind, content_id, size_bytes, sha256, scope_json, available) VALUES (?, ?, ?, 'body', ?, ?, ?, NULL, 1)",
      ).run(exchangeId, materialId, alphaId, contentId, inline20k.length, sha256(inline20k));
      db.prepare(
        "INSERT INTO exchange_requests (exchange_id, id, requester_id, assignee_id, assignment_version, condition, criteria_json) VALUES (?, ?, ?, ?, 1, 'cond', '[\"done\"]')",
      ).run(exchangeId, requestId, alphaId, betaId);
      db.prepare(
        "INSERT INTO exchange_messages (exchange_id, seq, sender_id, recipient_id, kind, reply_to, material_id, request_id, report_version, created_at) VALUES (?, 1, ?, ?, 'information', NULL, ?, NULL, NULL, ?)",
      ).run(exchangeId, alphaId, betaId, materialId, NOW);
      db.prepare(
        "INSERT INTO exchange_operation_outcomes (exchange_id, project_id, operation_id, fingerprint, outcome_json) VALUES (?, ?, 'op-pause', ?, '{\"kind\":\"pause\"}')",
      ).run(exchangeId, alphaId, sha256("pause"));
      db.prepare(
        "INSERT INTO exchange_transitions (exchange_id, seq, work_revision, actor_id, operation_id, transition_json, recorded_at) VALUES (?, 2, 3, ?, 'op-pause', '{\"kind\":\"pause\"}', ?)",
      ).run(exchangeId, alphaId, NOW);
      db.prepare("INSERT INTO exchange_cleanup_intents (exchange_id, failure) VALUES (?, 0)").run(exchangeId);
      db.exec("COMMIT");
    } finally {
      db.close();
    }

    const upgraded = openAndMigrate(dbPath, fullPlan.migrations, { rebuilds: fullPlan.rebuilds });
    try {
      expect(knownSchemaMaximum()).toBe(19);
      const applied = upgraded.db
        .prepare("SELECT version, name FROM schema_migrations ORDER BY version")
        .all() as Array<{ version: number; name: string }>;
      expect(applied).toEqual([...KNOWN_SCHEMA_HISTORY]);
      expect(applied.at(-1)).toEqual({ version: 19, name: "m15-unbounded-exchange-goal-v1" });
      expect(upgraded.db.prepare("PRAGMA foreign_key_check").all()).toEqual([]);

      const row = upgraded.db.prepare("SELECT * FROM exchanges WHERE id = ?").get(exchangeId) as Record<
        string,
        unknown
      >;
      expect(row).toEqual({
        id: exchangeId,
        opening_project_id: alphaId,
        goal: "Original goal",
        criteria_json: '["crit-1"]',
        created_at: NOW,
        last_seq: 2,
        work_revision: 3,
        notice_compatibility_at: NOW,
      });

      for (const table of [
        "exchange_members",
        "exchange_creation_outcomes",
        "exchange_working_content",
        "exchange_materials",
        "exchange_requests",
        "exchange_messages",
        "exchange_operation_outcomes",
        "exchange_transitions",
        "exchange_cleanup_intents",
      ]) {
        const count = (upgraded.db.prepare(`SELECT COUNT(*) AS n FROM ${table}`).get() as { n: number }).n;
        expect(count, table).toBeGreaterThanOrEqual(1);
      }

      // 20 KiB historical inline row preserved intact (zero repacking).
      const wc = upgraded.db
        .prepare("SELECT inline_text, storage_key, size_bytes FROM exchange_working_content WHERE id = ?")
        .get(contentId) as { inline_text: string; storage_key: string | null; size_bytes: number };
      expect(wc.storage_key).toBeNull();
      expect(wc.size_bytes).toBe(20_480);
      expect(wc.inline_text).toBe(inline20k);

      // Schema 19 allows > 8,192 B exchanges.goal while retaining <= 65,536 CHECK on exchange_working_content.
      const bigGoalExchangeId = "51000000-0000-4000-8000-000000000002";
      const bigGoal = "G".repeat(12_000);
      upgraded.db
        .prepare(
          "INSERT INTO exchanges (id, opening_project_id, goal, criteria_json, created_at) VALUES (?, ?, ?, '[\"ok\"]', ?)",
        )
        .run(bigGoalExchangeId, alphaId, bigGoal, NOW);
      const inserted = upgraded.db.prepare("SELECT goal FROM exchanges WHERE id = ?").get(bigGoalExchangeId) as {
        goal: string;
      };
      expect(inserted.goal.length).toBe(12_000);

      const over64k = "X".repeat(65_537);
      expect(() =>
        upgraded.db
          .prepare(
            "INSERT INTO exchange_working_content (id, exchange_id, inline_text, storage_key, size_bytes, sha256, materialized) VALUES (?, ?, ?, NULL, ?, ?, 1)",
          )
          .run("54000000-0000-4000-8000-000000000099", exchangeId, over64k, over64k.length, sha256(over64k)),
      ).toThrow();
    } finally {
      upgraded.db.close();
    }
  });

  it("refuses a forward schema 20 database with STORAGE_SCHEMA_UNSUPPORTED across migrator, covered reads, and preflight", () => {
    const inst = createEmptyTarget("sorage-v20-forward-");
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
    expect(openCoveredReadConnection(inst.database, "handoff")).toMatchObject({
      ok: false,
      error: { code: "STORAGE_SCHEMA_UNSUPPORTED" },
    });
    expect(inspectPreflight(inst.home).status).toBe("unsupported");
  });
});

describe("TASK-199 16 KiB new-write routing and optional deprecated artifact.maxBytes", () => {
  it("routes 16,384 B inline and 16,385 B file-backed across Handoff, Memo, Channel, and Exchange", () => {
    const inst = createHome("sorage-16k-routing-");
    const body16k = "A".repeat(16_384);
    const body16kPlus1 = "B".repeat(16_385);

    // 1. Handoff
    const sendPorts = createNodeSendPorts({ env: { SORAGE_HOME: inst.home }, userHome: inst.home, clock: inst.clock });
    let hInlineId = "";
    let hFileId = "";
    try {
      hInlineId = unwrap(
        sendHandoffs(sendPorts, {
          to: ["beta"],
          title: "16K Inline",
          body: body16k,
          allowExternalSource: false,
          allowUnregistered: false,
          path: inst.alphaDir,
          userHome: inst.home,
        }),
      ).handoffs[0]?.handoffId as string;
      hFileId = unwrap(
        sendHandoffs(sendPorts, {
          to: ["beta"],
          title: "16K+1 File",
          body: body16kPlus1,
          allowExternalSource: false,
          allowUnregistered: false,
          path: inst.alphaDir,
          userHome: inst.home,
        }),
      ).handoffs[0]?.handoffId as string;
    } finally {
      sendPorts.close();
    }
    const readPorts = createNodeHandoffReadPorts({
      env: { SORAGE_HOME: inst.home },
      userHome: inst.home,
      clock: inst.clock,
    });
    try {
      expect(unwrap(readPorts.handoffs.loadHandoff(hInlineId))?.view.currentArtifact?.storageKey).toBeNull();
      expect(unwrap(readPorts.handoffs.loadHandoff(hFileId))?.view.currentArtifact?.storageKey).toMatch(/^artifacts\//);
    } finally {
      readPorts.close();
    }

    // 2. Memo (including > 65,536 B file-backed readback)
    const db = openSorageDatabase(inst.database);
    const memoPorts = createNodeMemoPorts({
      env: { SORAGE_HOME: inst.home },
      userHome: inst.home,
      database: db,
      clock: inst.clock,
    });
    const mInline = unwrap(addMemo(memoPorts, { projectId: inst.alphaId, title: "M16K", body: body16k })).memo.id;
    const mFile = unwrap(addMemo(memoPorts, { projectId: inst.alphaId, title: "M16K+1", body: body16kPlus1 })).memo.id;
    const mBig = unwrap(addMemo(memoPorts, { projectId: inst.alphaId, title: "M70K", body: "Z".repeat(70_000) })).memo
      .id;
    expect(unwrap(showMemo(memoPorts, mInline)).body).toBe(body16k);
    expect(unwrap(showMemo(memoPorts, mFile)).body).toBe(body16kPlus1);
    expect(unwrap(showMemo(memoPorts, mBig)).body.length).toBe(70_000);
    const memoStorage = db
      .prepare(
        "SELECT m.id, cr.storage_key FROM project_memos m JOIN content_records cr ON cr.id = m.content_record_id",
      )
      .all() as Array<{ id: string; storage_key: string | null }>;
    expect(memoStorage.find((r) => r.id === mInline)?.storage_key).toBeNull();
    expect(memoStorage.find((r) => r.id === mFile)?.storage_key).toMatch(/^content\/memo\//);
    expect(memoStorage.find((r) => r.id === mBig)?.storage_key).toMatch(/^content\/memo\//);

    // 3. Channel (with > 800 B ref and > 8,000 B handleNote)
    const chPorts = createNodeChannelPorts({
      env: { SORAGE_HOME: inst.home },
      userHome: inst.home,
      database: db,
      clock: inst.clock,
    });
    unwrap(createChannel(chPorts, { name: "routing-ch" }));
    unwrap(addParticipant(chPorts, { channelRef: "routing-ch", handle: "w1", role: "worker" }));
    const a16 = unwrap(captureChannelBodyText(body16k, { stateDir: chPorts.stateDir, spoolId: randomUUID() }));
    const a16p1 = unwrap(captureChannelBodyText(body16kPlus1, { stateDir: chPorts.stateDir, spoolId: randomUUID() }));
    try {
      expect(a16.kind).toBe("text");
      expect(a16p1.kind).toBe("spool");
      unwrap(postMessage(chPorts, { channelRef: "routing-ch", from: "w1", kind: "report", accepted: a16 }));
      unwrap(
        postMessage(chPorts, {
          channelRef: "routing-ch",
          from: "w1",
          kind: "report",
          ref: "r".repeat(900),
          accepted: a16p1,
        }),
      );
      unwrap(ackMessages(chPorts, { channelRef: "routing-ch", seqs: [1, 2], note: "n".repeat(8_500) }));
    } finally {
      releaseAcceptedChannelBody(a16);
      releaseAcceptedChannelBody(a16p1);
    }
    const msgs = unwrap(listChannelMessages(chPorts, { channelRef: "routing-ch", all: true })).items;
    expect(msgs[0]?.body).toBe(body16k);
    expect(msgs[0]?.bodyPath).toBeNull();
    expect(msgs[1]?.body).toBe(body16kPlus1);
    expect(msgs[1]?.bodyPath).not.toBeNull();
    expect(msgs[1]?.ref?.length).toBe(900);
    expect(msgs[1]?.handleNote?.length).toBe(8_500);

    // 4. Exchange working content routing (16,384 B inline vs 16,385 B file-backed)
    const exchangeId = "51000000-0000-4000-8000-000000000010";
    db.prepare(
      "INSERT INTO exchanges (id, opening_project_id, goal, criteria_json, created_at) VALUES (?, ?, ?, '[\"ok\"]', ?)",
    ).run(exchangeId, inst.alphaId, "G".repeat(9_000), NOW);
    const workingStore = createExchangeWorkingStore({
      db,
      stateDir: join(inst.home, "state"),
      vaultPath: inst.vault,
    });
    const wInline = unwrap(
      workingStore.write({
        exchangeId,
        classification: "text",
        chunks: [Buffer.from(body16k, "utf8")],
      }),
    );
    const wFile = unwrap(
      workingStore.write({
        exchangeId,
        classification: "text",
        chunks: [Buffer.from(body16kPlus1, "utf8")],
      }),
    );
    const wcRows = db
      .prepare("SELECT id, storage_key FROM exchange_working_content WHERE id IN (?, ?)")
      .all(wInline.id, wFile.id) as Array<{ id: string; storage_key: string | null }>;
    expect(wcRows.find((r) => r.id === wInline.id)?.storage_key).toBeNull();
    expect(wcRows.find((r) => r.id === wFile.id)?.storage_key).toMatch(/^content\//);
    db.close();
  });

  it("omits artifact.maxBytes from fresh config-codec output and preserves it when explicitly present", () => {
    const installId = "10000000-0000-4000-8000-000000000009";
    const freshDoc = emptyConfigurationDocument();
    applyConfigurationToDocument(freshDoc, defaultConfiguration(installId));
    const freshText = freshDoc.toString({ lineWidth: 0 });
    expect(freshText).not.toContain("artifact:\n  maxBytes:");
    const parsedFresh = unwrap(parseConfigurationFile(freshText)).config;
    expect(Object.hasOwn(parsedFresh.artifact, "maxBytes")).toBe(false);

    const legacyConfig = defaultConfiguration(installId);
    legacyConfig.artifact.maxBytes = 100;
    const legacyDoc = emptyConfigurationDocument();
    applyConfigurationToDocument(legacyDoc, legacyConfig);
    const legacyText = legacyDoc.toString({ lineWidth: 0 });
    expect(legacyText).toContain("maxBytes: 100");
    expect(unwrap(parseConfigurationFile(legacyText)).config.artifact.maxBytes).toBe(100);
  });
});

describe("TASK-199 Format 7 backup export/restore round-trip with oversized fields & historical inline 20 KiB rows", () => {
  it("exports Format 7, restores cleanly with F-02 formatVersion threading, and refuses Format 8", () => {
    const src = createHome("sorage-f7-src-");
    const dst = createEmptyTarget("sorage-f7-dst-");
    const inline20k = "I".repeat(20_480);

    // Seed Exchange with > 8,192 B goal, Channel with > 800 B ref & > 8,000 B note, and preserved 20 KiB inline rows.
    const db = openSorageDatabase(src.database);
    const exchangeId = "51000000-0000-4000-8000-000000000020";
    try {
      db.prepare(
        "INSERT INTO exchanges (id, opening_project_id, goal, criteria_json, created_at, last_seq, work_revision, notice_compatibility_at) VALUES (?, ?, ?, '[\"preserved\"]', ?, 0, 1, ?)",
      ).run(exchangeId, src.alphaId, "G".repeat(9_500), NOW, NOW);
      db.prepare("INSERT INTO exchange_members (exchange_id, project_id) VALUES (?, ?), (?, ?)").run(
        exchangeId,
        src.alphaId,
        exchangeId,
        src.betaId,
      );

      // Historical 20 KiB inline Memo.
      const mRecordId = randomUUID();
      const memoId = "31000000-0000-4000-8000-000000000020";
      db.prepare(
        "INSERT INTO content_records (id, inline_text, storage_key, size_bytes, sha256, materialized, created_at) VALUES (?, ?, NULL, ?, ?, 1, ?)",
      ).run(mRecordId, inline20k, inline20k.length, sha256(inline20k), NOW);
      db.prepare(
        'INSERT INTO project_memos (id, project_id, title, content_record_id, state, row_version, created_at, updated_at, created_by, updated_by, closed_at, closed_by, context_refs_json) VALUES (?, ?, \'Historical 20K\', ?, \'open\', 1, ?, ?, \'{"kind":"user","id":null}\', \'{"kind":"user","id":null}\', NULL, NULL, \'[]\')',
      ).run(memoId, src.alphaId, mRecordId, NOW, NOW);
      db.prepare(
        "INSERT INTO events (id, handoff_id, memo_id, event_type, actor_kind, actor_id, row_version, metadata_json, created_at) VALUES (?, NULL, ?, 'MEMO_CREATED', 'user', NULL, 1, ?, ?)",
      ).run(
        randomUUID(),
        memoId,
        JSON.stringify({ projectId: src.alphaId, memoId, rowVersion: 1, toState: "open" }),
        NOW,
      );

      // Channel with > 800 B ref and > 8,000 B note + 20 KiB inline body.
      const chPorts = createNodeChannelPorts({
        env: { SORAGE_HOME: src.home },
        userHome: src.home,
        database: db,
        clock: src.clock,
      });
      const chId = unwrap(createChannel(chPorts, { name: "f7-ch" })).channel.id;
      unwrap(addParticipant(chPorts, { channelRef: "f7-ch", handle: "w1", role: "worker" }));
      const cRecordId = randomUUID();
      db.prepare(
        "INSERT INTO content_records (id, inline_text, storage_key, size_bytes, sha256, materialized, created_at) VALUES (?, ?, NULL, ?, ?, 1, ?)",
      ).run(cRecordId, inline20k, inline20k.length, sha256(inline20k), NOW);
      db.prepare(
        "INSERT INTO channel_messages (channel_id, seq, sender_handle, kind, to_handle, ref, content_record_id, handled, handled_at, handle_note, created_at) VALUES (?, 1, 'w1', 'report', NULL, ?, ?, 1, ?, ?, ?)",
      ).run(chId, "r".repeat(900), cRecordId, NOW, "n".repeat(8_500), NOW);
      db.prepare(
        "INSERT INTO events (id, handoff_id, memo_id, event_type, actor_kind, actor_id, row_version, metadata_json, created_at) VALUES (?, NULL, NULL, 'CHANNEL_MESSAGE_POSTED', 'user', NULL, NULL, ?, ?)",
      ).run(
        randomUUID(),
        JSON.stringify({ channelId: chId, actingHandle: "w1", seq: 1, kind: "report", toHandle: null }),
        NOW,
      );
      db.prepare(
        "INSERT INTO events (id, handoff_id, memo_id, event_type, actor_kind, actor_id, row_version, metadata_json, created_at) VALUES (?, NULL, NULL, 'CHANNEL_MESSAGE_ACKED', 'user', NULL, NULL, ?, ?)",
      ).run(randomUUID(), JSON.stringify({ channelId: chId, actingHandle: "main", seq: 1 }), NOW);
    } finally {
      db.close();
    }

    const srcBackup = createNodeBackupCommandPorts({
      env: { SORAGE_HOME: src.home },
      userHome: src.home,
      clock: src.clock,
    });
    unwrap(exportSnapshot(unwrap(srcBackup.exportPorts())));

    const manifestPath = join(src.vault, "snapshots", "manifest.json");
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8")) as { formatVersion: number };
    expect(manifest.formatVersion).toBe(7);

    // Dry-run and full restore into fresh empty target home.
    const dstBackup = unwrap(
      createNodeBackupCommandPorts({
        env: { SORAGE_HOME: dst.home },
        userHome: dst.home,
        sourcePath: src.vault,
        clock: dst.clock,
      }).restorePorts(),
    );
    unwrap(backupRestore(dstBackup, { dryRun: true }));
    unwrap(backupRestore(dstBackup, { dryRun: false }));

    const restoredDb = openSorageDatabase(dst.database);
    try {
      const ex = restoredDb.prepare("SELECT goal FROM exchanges WHERE id = ?").get(exchangeId) as { goal: string };
      expect(ex.goal.length).toBe(9_500);
      const chMsg = restoredDb
        .prepare(
          "SELECT m.ref, m.handle_note, c.inline_text, c.storage_key FROM channel_messages m JOIN content_records c ON c.id = m.content_record_id",
        )
        .get() as { ref: string; handle_note: string; inline_text: string; storage_key: string | null };
      expect(chMsg.ref.length).toBe(900);
      expect(chMsg.handle_note.length).toBe(8_500);
      expect(chMsg.storage_key).toBeNull();
      expect(chMsg.inline_text).toBe(inline20k);
      const memo = restoredDb
        .prepare(
          "SELECT c.inline_text, c.storage_key FROM project_memos m JOIN content_records c ON c.id = m.content_record_id",
        )
        .get() as { inline_text: string; storage_key: string | null };
      expect(memo.storage_key).toBeNull();
      expect(memo.inline_text).toBe(inline20k);
    } finally {
      restoredDb.close();
    }

    // Forward Format 8 refusal.
    writeFileSync(manifestPath, canonicalJson({ ...manifest, formatVersion: 8 }));
    const futureTarget = createEmptyTarget("sorage-f8-refuse-");
    const futurePorts = unwrap(
      createNodeBackupCommandPorts({
        env: { SORAGE_HOME: futureTarget.home },
        userHome: futureTarget.home,
        sourcePath: src.vault,
        clock: futureTarget.clock,
      }).restorePorts(),
    );
    expect(backupRestore(futurePorts, { dryRun: true })).toMatchObject({
      ok: false,
      error: { code: "VAULT_SCHEMA_UNSUPPORTED" },
    });
  });
});
