import { createHash } from "node:crypto";
import { type AppError, appError, ok, type Result } from "@sorage/core";
import type { SorageSqlite } from "./sqlite/connection";
import { runInTransaction } from "./sqlite/transaction";
import { contentionKindOf } from "./storage-contention";

/**
 * Deterministic, zero-write per-domain change marker computation for
 * `GET /api/v1/changes` (TASK-182, SVC-013, RDR-001, RDR-002,
 * interfaces-and-operations §43.9).
 *
 * Computes SHA-256 digests over canonical ordered metadata rows inside one
 * read-only `BEGIN`/`COMMIT` snapshot without reading body text or host paths:
 * - `domains.handoffs`: `handoffs` LEFT JOIN `artifacts` LEFT JOIN `content_records`
 *   (so tombstoned Handoffs with null `current_artifact_id` and their pin/archive
 *   updates stay included), `review_notes`, and `deletion_requests`
 *   (`requested_at`/`resolved_at`).
 * - `domains.memos`: `project_memos` LEFT JOIN `content_records`.
 * - `domains.channels`: `channels`, `channel_participants`, and `channel_messages`
 *   LEFT JOIN `content_records`.
 * - `marker`: SHA-256 over the canonical encoding of `(epoch, handoffs, memos, channels)`.
 */

export interface RuntimeChangesDomains {
  readonly handoffs: string;
  readonly memos: string;
  readonly channels: string;
}

export interface RuntimeChangesSnapshot {
  readonly epoch: string;
  readonly marker: string;
  readonly domains: RuntimeChangesDomains;
}

interface HandoffChangeRow {
  id: string;
  row_version: number;
  updated_at: string;
  first_fetched_at: string | null;
  read_status: string;
  read_revision: number | null;
  revision_read_at: string | null;
  processing_status: string;
  materialized: number | null;
}

interface ReviewNoteChangeRow {
  handoff_id: string;
  purpose: string;
  active: number;
  target_revision: number;
  updated_at: string;
}

interface DeletionRequestChangeRow {
  id: string;
  handoff_id: string;
  status: string;
  requested_at: string;
  resolved_at: string | null;
}

interface MemoChangeRow {
  id: string;
  row_version: number;
  state: string;
  updated_at: string;
  materialized: number | null;
}

interface ChannelChangeRow {
  id: string;
  state: string;
  closed_at: string | null;
}

interface ChannelParticipantChangeRow {
  channel_id: string;
  handle: string;
  role: string;
  added_at: string;
  removed_at: string | null;
}

interface ChannelMessageChangeRow {
  channel_id: string;
  seq: number;
  handled: number;
  handled_at: string | null;
  materialized: number | null;
}

const HANDOFFS_CHANGE_SQL = `
SELECT
  h.id AS id,
  h.row_version AS row_version,
  h.updated_at AS updated_at,
  h.first_fetched_at AS first_fetched_at,
  h.read_status AS read_status,
  h.read_revision AS read_revision,
  h.revision_read_at AS revision_read_at,
  h.processing_status AS processing_status,
  cr.materialized AS materialized
FROM handoffs h
LEFT JOIN artifacts a ON a.id = h.current_artifact_id
LEFT JOIN content_records cr ON cr.id = a.content_record_id
ORDER BY h.id ASC
`;

const REVIEW_NOTES_CHANGE_SQL = `
SELECT
  handoff_id,
  purpose,
  active,
  target_revision,
  updated_at
FROM review_notes
ORDER BY handoff_id ASC
`;

const DELETION_REQUESTS_CHANGE_SQL = `
SELECT
  id,
  handoff_id,
  status,
  requested_at,
  resolved_at
FROM deletion_requests
ORDER BY id ASC
`;

const MEMOS_CHANGE_SQL = `
SELECT
  m.id AS id,
  m.row_version AS row_version,
  m.state AS state,
  m.updated_at AS updated_at,
  cr.materialized AS materialized
FROM project_memos m
LEFT JOIN content_records cr ON cr.id = m.content_record_id
ORDER BY m.id ASC
`;

const CHANNELS_CHANGE_SQL = `
SELECT
  id,
  state,
  closed_at
FROM channels
ORDER BY id ASC
`;

const CHANNEL_PARTICIPANTS_CHANGE_SQL = `
SELECT
  channel_id,
  handle,
  role,
  added_at,
  removed_at
FROM channel_participants
ORDER BY channel_id ASC, handle ASC
`;

const CHANNEL_MESSAGES_CHANGE_SQL = `
SELECT
  cm.channel_id AS channel_id,
  cm.seq AS seq,
  cm.handled AS handled,
  cm.handled_at AS handled_at,
  cr.materialized AS materialized
FROM channel_messages cm
LEFT JOIN content_records cr ON cr.id = cm.content_record_id
ORDER BY cm.channel_id ASC, cm.seq ASC
`;

function queryAll<Row>(db: SorageSqlite, sql: string): Row[] {
  const statement = db.prepare<Row>(sql);
  try {
    return statement.all();
  } finally {
    statement.finalize?.();
  }
}

function computeHandoffsDigest(db: SorageSqlite): string {
  const hash = createHash("sha256");
  hash.update("handoffs:v1\n", "utf8");
  const handoffs = queryAll<HandoffChangeRow>(db, HANDOFFS_CHANGE_SQL);
  for (const row of handoffs) {
    hash.update(
      `${JSON.stringify([
        row.id,
        row.row_version,
        row.updated_at,
        row.first_fetched_at,
        row.read_status,
        row.read_revision,
        row.revision_read_at,
        row.processing_status,
        row.materialized,
      ])}\n`,
      "utf8",
    );
  }
  hash.update("review_notes:v1\n", "utf8");
  const reviewNotes = queryAll<ReviewNoteChangeRow>(db, REVIEW_NOTES_CHANGE_SQL);
  for (const row of reviewNotes) {
    hash.update(
      `${JSON.stringify([row.handoff_id, row.purpose, row.active, row.target_revision, row.updated_at])}\n`,
      "utf8",
    );
  }
  hash.update("deletion_requests:v1\n", "utf8");
  const deletionRequests = queryAll<DeletionRequestChangeRow>(db, DELETION_REQUESTS_CHANGE_SQL);
  for (const row of deletionRequests) {
    hash.update(`${JSON.stringify([row.id, row.handoff_id, row.status, row.requested_at, row.resolved_at])}\n`, "utf8");
  }
  return hash.digest("hex");
}

function computeMemosDigest(db: SorageSqlite): string {
  const hash = createHash("sha256");
  hash.update("memos:v1\n", "utf8");
  const memos = queryAll<MemoChangeRow>(db, MEMOS_CHANGE_SQL);
  for (const row of memos) {
    hash.update(`${JSON.stringify([row.id, row.row_version, row.state, row.updated_at, row.materialized])}\n`, "utf8");
  }
  return hash.digest("hex");
}

function computeChannelsDigest(db: SorageSqlite): string {
  const hash = createHash("sha256");
  hash.update("channels:v1\n", "utf8");
  const channels = queryAll<ChannelChangeRow>(db, CHANNELS_CHANGE_SQL);
  for (const row of channels) {
    hash.update(`${JSON.stringify([row.id, row.state, row.closed_at])}\n`, "utf8");
  }
  hash.update("channel_participants:v1\n", "utf8");
  const participants = queryAll<ChannelParticipantChangeRow>(db, CHANNEL_PARTICIPANTS_CHANGE_SQL);
  for (const row of participants) {
    hash.update(`${JSON.stringify([row.channel_id, row.handle, row.role, row.added_at, row.removed_at])}\n`, "utf8");
  }
  hash.update("channel_messages:v1\n", "utf8");
  const messages = queryAll<ChannelMessageChangeRow>(db, CHANNEL_MESSAGES_CHANGE_SQL);
  for (const row of messages) {
    hash.update(
      `${JSON.stringify([row.channel_id, row.seq, row.handled, row.handled_at, row.materialized])}\n`,
      "utf8",
    );
  }
  return hash.digest("hex");
}

/**
 * Computes deterministic per-domain and aggregate SHA-256 change markers from one
 * consistent read-only SQLite snapshot (`BEGIN`/`COMMIT` without SQL write fence).
 */
export function computeDomainChanges(db: SorageSqlite, epoch: string): Result<RuntimeChangesSnapshot, AppError> {
  return runInTransaction(
    db,
    "BEGIN",
    () => {
      const handoffs = computeHandoffsDigest(db);
      const memos = computeMemosDigest(db);
      const channels = computeChannelsDigest(db);
      const marker = createHash("sha256")
        .update(`changes:v1\n${JSON.stringify([epoch, handoffs, memos, channels])}\n`, "utf8")
        .digest("hex");
      return ok({
        epoch,
        marker,
        domains: { handoffs, memos, channels },
      });
    },
    {
      checkFence: false,
      failure: (error) => {
        if (contentionKindOf(error) !== null) {
          return appError(
            "STORAGE_INSPECTION_UNAVAILABLE",
            "Storage is temporarily unavailable while computing change markers; retry identically.",
            { storageContention: true, cause: String(error) },
          );
        }
        return appError(
          "INTERNAL_ERROR",
          `Change marker storage read failed: ${error instanceof Error ? error.message : String(error)}.`,
          { cause: String(error) },
        );
      },
    },
  );
}
