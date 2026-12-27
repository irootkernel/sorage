import { createHash } from "node:crypto";
import {
  type SnapshotData,
  type SnapshotEvent,
  type SnapshotFile,
  snapshotFiles,
  snapshotManifest,
} from "./backup-snapshot";
import { validateSnapshotContextRefs } from "../../shared/context-refs";
import { type AppError, appError, err, ok, type Result } from "../../shared/errors";
import { isActorKind, isMemoEventType, type MemoEventType, snapshotEventTypeAllowed } from "../../shared/events";
import {
  type LegacyMemo,
  type LegacyMemoMetadata,
  parseLegacyMemoDetail,
  parseMemoMetadata,
} from "../../memo/memo-protocol";
import { isMemoRowVersion, isMemoTimestamp, isMemoUuid } from "../../memo/memos";
import { canonicalJson, canonicalJsonLine, parseUniqueSnapshotJson } from "../../primitives/json";
import { memoObject } from "../../primitives/validation";

/** Format 2 extends the legacy snapshot families with independently validated Memo shards. */
export interface MemoSnapshotManifest {
  formatVersion: 2;
  counts: { projects: number; handoffs: number; events: number; artifacts: number; memos: number };
  memoDigests: Record<string, string>;
}
export interface LegacySnapshotManifest {
  formatVersion: 1;
  counts: { projects: number; handoffs: number; events: number; artifacts: number };
}
/**
 * Format 3, the M9 global snapshot generation (SHR-010): the format-2 counts and
 * Memo digests plus the Channel count and the shared-content file inventory this
 * build exports as empty, with later generations growing both additively.
 */
export interface ContentSnapshotManifest {
  formatVersion: 3;
  counts: {
    projects: number;
    handoffs: number;
    events: number;
    artifacts: number;
    memos: number;
    channels: number;
  };
  memoDigests: Record<string, string>;
  contentDigests: Record<string, string>;
}
export interface HandoffReportingSnapshotManifest extends Omit<ContentSnapshotManifest, "formatVersion"> {
  formatVersion: 4;
}
export interface ExchangeSnapshotManifest extends Omit<ContentSnapshotManifest, "formatVersion" | "counts"> {
  formatVersion: 5;
  counts: ContentSnapshotManifest["counts"] & { exchanges: number };
}
export interface ContextRefsSnapshotManifest extends Omit<ExchangeSnapshotManifest, "formatVersion"> {
  formatVersion: 6;
}
/** Format 7 (milestone M15, ADR-0046): lifts historical Exchange/Channel byte bounds while preserving Format 6 framing and <= 65,536-byte inline acceptance. */
export interface UnboundedSizeCapsSnapshotManifest extends Omit<ExchangeSnapshotManifest, "formatVersion"> {
  formatVersion: 7;
}
export type VersionedSnapshotManifest =
  | LegacySnapshotManifest
  | MemoSnapshotManifest
  | ContentSnapshotManifest
  | HandoffReportingSnapshotManifest
  | ExchangeSnapshotManifest
  | ContextRefsSnapshotManifest
  | UnboundedSizeCapsSnapshotManifest;
export interface MemoSnapshotEvent extends SnapshotEvent {
  memoId: string | null;
}
export interface MemoSnapshotShard {
  path: string;
  bytes: Uint8Array;
  digest: string;
}

function corrupt(message: string): Result<never> {
  return err(appError("VAULT_INTEGRITY_ERROR", message));
}

/** The closed `BodyContent` union of section 38.8: exactly `inline`, or exactly the file-backed triple. */
export type SnapshotBodyContent = { inline: string } | { contentPath: string; sizeBytes: number; sha256: string };

export type ParsedBodyContent =
  | { kind: "inline"; text: string }
  | { kind: "file-backed"; contentPath: string; sizeBytes: number; sha256: string };

/**
 * Parses one `BodyContent` value: the inline form carries exactly the key
 * `inline` with the exact body text, the file-backed form carries exactly
 * `contentPath`, `sizeBytes`, and `sha256`, and any other shape is an integrity
 * failure. Which of the two valid forms this build may import is the caller's
 * classification; parsing only establishes that the shape is one of them.
 */
export function parseSnapshotBodyContent(value: unknown): Result<ParsedBodyContent, AppError> {
  if (value === null || typeof value !== "object" || Array.isArray(value))
    return corrupt("A bodyContent value is not an object");
  const keys = Object.keys(value).sort();
  if (keys.length === 1 && keys[0] === "inline") {
    if (typeof (value as { inline: unknown }).inline !== "string")
      return corrupt("An inline bodyContent value is not a string");
    return ok({ kind: "inline", text: (value as { inline: string }).inline });
  }
  if (keys.length === 3 && keys[0] === "contentPath" && keys[1] === "sha256" && keys[2] === "sizeBytes") {
    const record = value as { contentPath: unknown; sizeBytes: unknown; sha256: unknown };
    if (
      typeof record.contentPath !== "string" ||
      !isCanonicalContentFilePath(record.contentPath) ||
      typeof record.sizeBytes !== "number" ||
      !Number.isSafeInteger(record.sizeBytes) ||
      record.sizeBytes < 0 ||
      typeof record.sha256 !== "string" ||
      !/^[0-9a-f]{64}$/.test(record.sha256)
    )
      return corrupt("A file-backed bodyContent value is malformed");
    return ok({
      kind: "file-backed",
      contentPath: record.contentPath,
      sizeBytes: record.sizeBytes,
      sha256: record.sha256,
    });
  }
  return corrupt("A bodyContent value does not match its closed union");
}

/** The canonical snapshots/-relative content-file path for one file-backed Memo body. */
export function memoContentFilePath(memoId: string, contentId: string): Result<string> {
  if (!isMemoUuid(memoId) || !isMemoUuid(contentId)) return corrupt("The Memo content file identity is not canonical");
  return ok(`content/memo/${memoId}/${contentId}`);
}

export function memoSnapshotPath(id: string): Result<string> {
  if (!isMemoUuid(id)) return corrupt("Memo snapshot UUID is not canonical");
  return ok(`memos/${id.slice(0, 2)}/${id}.json`);
}

export function memoIdFromSnapshotPath(path: string): Result<string> {
  const match = /^memos\/[0-9a-f]{2}\/([0-9a-f-]+)\.json$/.exec(path);
  const id = match?.[1];
  if (id === undefined) return corrupt("Memo snapshot path is not canonical");
  const canonical = memoSnapshotPath(id);
  if (!canonical.ok || canonical.value !== path) return corrupt("Memo snapshot path does not match its UUID shard");
  return ok(id);
}

export function parseVersionedSnapshotManifest(text: string): Result<VersionedSnapshotManifest> {
  const parsed = parseUniqueSnapshotJson(text);
  if (!parsed.ok) return parsed;
  const value = parsed.value;
  if (!memoObject(value, ["formatVersion"], ["counts", "memoDigests", "contentDigests"]))
    return corrupt("Snapshot manifest is invalid");
  if (
    value.formatVersion !== 1 &&
    value.formatVersion !== 2 &&
    value.formatVersion !== 3 &&
    value.formatVersion !== 4 &&
    value.formatVersion !== 5 &&
    value.formatVersion !== 6 &&
    value.formatVersion !== 7
  )
    return err(appError("VAULT_SCHEMA_UNSUPPORTED", "Snapshot format is not supported"));
  const version2 = value.formatVersion === 2;
  const version3 =
    value.formatVersion === 3 ||
    value.formatVersion === 4 ||
    value.formatVersion === 5 ||
    value.formatVersion === 6 ||
    value.formatVersion === 7;
  if (
    !memoObject(
      value,
      version3
        ? ["formatVersion", "counts", "memoDigests", "contentDigests"]
        : version2
          ? ["formatVersion", "counts", "memoDigests"]
          : ["formatVersion", "counts"],
    )
  )
    return corrupt("Snapshot manifest fields are invalid");
  const countFields = [
    "projects",
    "handoffs",
    "events",
    "artifacts",
    ...(version2 || version3 ? ["memos"] : []),
    ...(version3 ? ["channels"] : []),
    ...(value.formatVersion === 5 || value.formatVersion === 6 || value.formatVersion === 7 ? ["exchanges"] : []),
  ];
  if (
    !memoObject(value.counts, countFields) ||
    !Object.values(value.counts).every((n) => typeof n === "number" && Number.isSafeInteger(n) && n >= 0)
  )
    return corrupt("Snapshot counts are invalid");
  if (version2 || version3) {
    if (value.memoDigests === null || typeof value.memoDigests !== "object" || Array.isArray(value.memoDigests))
      return corrupt("Memo digests must be an object");
    const digests = Object.entries(value.memoDigests);
    if (digests.length !== value.counts.memos) return corrupt("Memo digest count does not match the manifest");
    for (const [key, digest] of digests) {
      if (!memoIdFromSnapshotPath(key).ok || typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest))
        return corrupt("Memo digest entry is invalid");
    }
  }
  if (version3) {
    if (
      value.contentDigests === null ||
      typeof value.contentDigests !== "object" ||
      Array.isArray(value.contentDigests)
    )
      return corrupt("Content digests must be an object");
    for (const [key, digest] of Object.entries(value.contentDigests)) {
      if (!isCanonicalContentFilePath(key) || typeof digest !== "string" || !/^[0-9a-f]{64}$/.test(digest))
        return corrupt("Content digest entry is invalid");
    }
    if (canonicalJson(value) !== text) return corrupt("Format-3 manifest bytes are not canonical");
  } else if (version2) {
    if (canonicalJson(value) !== text) return corrupt("Format-2 manifest bytes are not canonical");
  }
  return ok(value as unknown as VersionedSnapshotManifest);
}

/** True when a path is a canonical `snapshots/`-relative shared-content file path of section 38.8. */
export function isCanonicalContentFilePath(path: string): boolean {
  if (!path.startsWith("content/")) return false;
  const segments = path.split("/").slice(1);
  if (segments.length === 0) return false;
  return segments.every((segment) => segment !== "" && segment !== "." && segment !== ".." && !segment.includes("\\"));
}

export function serializeMemoSnapshot(memo: LegacyMemo): Result<MemoSnapshotShard> {
  const checked = parseLegacyMemoDetail(memo);
  if (!checked.ok) return corrupt("Memo snapshot fields are invalid");
  const path = memoSnapshotPath(memo.id);
  if (!path.ok) return path;
  const bytes = new TextEncoder().encode(canonicalJson(memo));
  return ok({ path: path.value, bytes, digest: createHash("sha256").update(bytes).digest("hex") });
}

/** Caller performs bounded regular-file reads without following symlinks before this pure check. */
export function parseMemoSnapshot(path: string, bytes: Uint8Array, digest: string): Result<LegacyMemo> {
  const id = memoIdFromSnapshotPath(path);
  if (!id.ok) return id;
  if (!/^[0-9a-f]{64}$/.test(digest) || createHash("sha256").update(bytes).digest("hex") !== digest)
    return corrupt("Memo snapshot digest does not match its raw bytes");
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return corrupt("Memo snapshot is not valid UTF-8");
  }
  const parsed = parseUniqueSnapshotJson(text);
  if (!parsed.ok) return parsed;
  const memo = parseLegacyMemoDetail(parsed.value);
  if (!memo.ok || memo.value.id !== id.value)
    return corrupt("Memo snapshot record does not match its closed schema or path");
  if (canonicalJson(memo.value) !== text) return corrupt("Memo snapshot bytes are not canonical");
  return memo;
}

/** Legacy rows have no Memo association; formats 2 and 3 require an explicit nullable field. */
export function parseMemoEventAssociation(
  value: unknown,
  formatVersion: 1 | 2 | 3 | 4,
  memos: ReadonlyMap<string, LegacyMemoMetadata>,
): Result<MemoSnapshotEvent> {
  const fields = ["id", "handoffId", "eventType", "actorKind", "actorId", "rowVersion", "metadata", "createdAt"];
  if (!memoObject(value, [...fields, ...(formatVersion >= 2 ? ["memoId"] : [])]))
    return corrupt("Snapshot event fields are invalid");
  if (
    !isMemoUuid(value.id) ||
    (value.handoffId !== null && !isMemoUuid(value.handoffId)) ||
    typeof value.eventType !== "string" ||
    !snapshotEventTypeAllowed(formatVersion, value.eventType) ||
    typeof value.actorKind !== "string" ||
    !isActorKind(value.actorKind) ||
    (value.actorId !== null && typeof value.actorId !== "string") ||
    (value.rowVersion !== null && !isMemoRowVersion(value.rowVersion)) ||
    !isMemoTimestamp(value.createdAt) ||
    value.metadata === null ||
    typeof value.metadata !== "object" ||
    Array.isArray(value.metadata)
  )
    return corrupt("Snapshot event values are invalid");
  const memoId = formatVersion === 1 ? null : value.memoId;
  if (isMemoEventType(value.eventType)) {
    if (!isMemoUuid(memoId)) return corrupt("Memo event must identify a Memo");
    const memo = memos.get(memoId);
    const metadata = value.metadata;
    if (
      !memo ||
      !isMemoRowVersion(value.rowVersion) ||
      value.rowVersion > memo.rowVersion ||
      (value.eventType !== "MEMO_CREATED" && value.rowVersion < (value.eventType === "MEMO_REOPENED" ? 3 : 2)) ||
      value.handoffId !== null ||
      value.actorKind !== "user" ||
      value.actorId !== null ||
      metadata === null ||
      typeof metadata !== "object" ||
      !("projectId" in metadata) ||
      metadata.projectId !== memo.projectId ||
      !("memoId" in metadata) ||
      metadata.memoId !== memoId ||
      !("rowVersion" in metadata) ||
      metadata.rowVersion !== value.rowVersion ||
      !validMemoEventMetadata(metadata, value.eventType)
    )
      return corrupt("Memo event association is invalid");
    const resultingState =
      value.eventType === "MEMO_MARKED_DONE" ? "done" : value.eventType === "MEMO_DISMISSED" ? "dismissed" : "open";
    if (value.rowVersion === memo.rowVersion && memo.state !== resultingState)
      return corrupt("Latest Memo event state disagrees with its Memo");
  } else if (memoId !== null) return corrupt("Non-Memo event cannot identify a Memo");
  // The inventory reader reconciles full event histories and Project/Handoff references for other event kinds.
  return ok({ ...value, memoId } as unknown as MemoSnapshotEvent);
}

function validMemoEventMetadata(value: unknown, eventType: MemoEventType): boolean {
  const identity = ["projectId", "memoId", "rowVersion"];
  if (eventType === "MEMO_CREATED") {
    return memoObject(value, [...identity, "toState"]) && value.toState === "open" && value.rowVersion === 1;
  }
  if (eventType === "MEMO_UPDATED") {
    return (
      memoObject(value, [...identity, "changedFields"]) &&
      Array.isArray(value.changedFields) &&
      value.changedFields.length > 0 &&
      value.changedFields.every((field) => field === "title" || field === "body") &&
      new Set(value.changedFields).size === value.changedFields.length
    );
  }
  if (!memoObject(value, [...identity, "fromState", "toState"])) return false;
  switch (eventType) {
    case "MEMO_MARKED_DONE":
      return value.fromState === "open" && value.toState === "done";
    case "MEMO_DISMISSED":
      return value.fromState === "open" && value.toState === "dismissed";
    case "MEMO_REOPENED":
      return (value.fromState === "done" || value.fromState === "dismissed") && value.toState === "open";
  }
}

/** Publish each Memo's digest from the exact bytes that become its file content. */
export function snapshotFilesV2(data: SnapshotData): Result<{ files: SnapshotFile[]; manifest: MemoSnapshotManifest }> {
  const files = snapshotFiles({ projects: data.projects, handoffs: data.handoffs, events: [] }).filter(
    (file) => file.path !== "manifest.json" && file.path !== "events.jsonl",
  );
  const memoDigests: Record<string, string> = {};
  for (const memo of [...(data.memos ?? [])].sort((a, b) => a.id.localeCompare(b.id))) {
    const shard = serializeMemoSnapshot(memo);
    if (!shard.ok) return shard;
    if (Object.hasOwn(memoDigests, shard.value.path)) return corrupt("Duplicate Memo snapshot ID");
    memoDigests[shard.value.path] = shard.value.digest;
    files.push({ path: shard.value.path, content: Buffer.from(shard.value.bytes).toString("utf8") });
  }
  const events = data.events.map((event) => ({ ...event, memoId: event.memoId ?? null }));
  const manifest: MemoSnapshotManifest = {
    formatVersion: 2,
    counts: { ...snapshotManifest(data).counts, memos: data.memos?.length ?? 0 },
    memoDigests,
  };
  const valid = validateMemoInventory({ ...data, events }, manifest);
  if (!valid.ok) return valid;
  files.push({
    path: "events.jsonl",
    content: events
      .sort((a, b) =>
        a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : a.id < b.id ? -1 : a.id > b.id ? 1 : 0,
      )
      .map(canonicalJsonLine)
      .join(""),
  });
  files.push({ path: "manifest.json", content: canonicalJson(manifest) });
  return ok({ files, manifest });
}

/** Reconcile the whole Memo inventory and version-ordered history before any import. */
export function validateMemoInventory(
  data: Pick<SnapshotData, "projects" | "events"> & { memos?: Array<LegacyMemoMetadata & { body?: string }> },
  manifest: VersionedSnapshotManifest,
): Result<void> {
  const memos = data.memos ?? [];
  if (manifest.formatVersion === 1) {
    if (memos.length !== 0) return corrupt("Format 1 cannot contain Memos");
  } else if (memos.length !== manifest.counts.memos) {
    return corrupt("Memo count does not match inventory");
  }
  const projects = new Set(data.projects.map((project) => project.id));
  const owners = new Map<string, LegacyMemoMetadata>();
  for (const memo of memos) {
    if (manifest.formatVersion === 6 || manifest.formatVersion === 7) {
      if (!Object.hasOwn(memo, "context_refs")) {
        return corrupt(`Format-${String(manifest.formatVersion)} Memo snapshot omits context_refs`);
      }
      const validRefs = validateSnapshotContextRefs((memo as { context_refs?: unknown }).context_refs);
      if (!validRefs.ok) return validRefs;
    }
    const {
      bodyContent: _representation,
      context_refs: _contextRefs,
      ...rest
    } = memo as LegacyMemoMetadata & { bodyContent?: unknown; context_refs?: unknown };
    const metadata =
      manifest.formatVersion === 6 || manifest.formatVersion === 7
        ? rest
        : Object.hasOwn(memo, "context_refs")
          ? memo
          : rest;
    const valid = manifest.formatVersion >= 3 ? parseMemoMetadata(metadata) : parseLegacyMemoDetail(memo);
    if (!valid.ok || owners.has(memo.id) || !projects.has(memo.projectId))
      return corrupt("Memo identity, fields or owning Project are invalid");
    owners.set(memo.id, memo);
  }
  if (manifest.formatVersion !== 1) {
    const paths = memos.map((memo) => `memos/${memo.id.slice(0, 2)}/${memo.id}.json`);
    if (
      Object.keys(manifest.memoDigests).length !== paths.length ||
      paths.some((path) => !Object.hasOwn(manifest.memoDigests, path))
    )
      return corrupt("Memo digest inventory does not match its records");
  }
  const histories = new Map<string, MemoSnapshotEvent[]>();
  const ids = new Set<string>();
  for (const event of data.events) {
    if (ids.has(event.id)) return corrupt("Duplicate snapshot event ID");
    ids.add(event.id);
    if (!isMemoEventType(event.eventType)) {
      // Legacy event value validation is unchanged; only the association is versioned.
      if (manifest.formatVersion === 1 ? Object.hasOwn(event, "memoId") : event.memoId !== null)
        return corrupt("Non-Memo event association is invalid for this format");
      continue;
    }
    const parsed = parseMemoEventAssociation(
      event,
      manifest.formatVersion === 5 || manifest.formatVersion === 6 || manifest.formatVersion === 7
        ? 4
        : manifest.formatVersion,
      owners,
    );
    if (!parsed.ok) return parsed;
    const id = parsed.value.memoId as string;
    const history = histories.get(id) ?? [];
    history.push(parsed.value);
    histories.set(id, history);
  }
  for (const memo of memos) {
    const events = (histories.get(memo.id) ?? []).sort((a, b) => (a.rowVersion as number) - (b.rowVersion as number));
    if (events.length !== memo.rowVersion) return corrupt("Memo history is incomplete");
    let state = "open";
    for (const [index, event] of events.entries()) {
      if (event.rowVersion !== index + 1) return corrupt("Memo history versions are not contiguous");
      if (index === 0) {
        if (event.eventType !== "MEMO_CREATED" || event.createdAt !== memo.createdAt)
          return corrupt("Memo creation event disagrees with its row");
      } else if (event.eventType === "MEMO_CREATED") return corrupt("Memo history repeats creation");
      else if (event.eventType === "MEMO_UPDATED") {
        if (state !== "open") return corrupt("Memo history edits closed content");
      } else {
        if (event.metadata.fromState !== state) return corrupt("Memo history transition is inconsistent");
        state = String(event.metadata.toState);
      }
    }
    if (state !== memo.state || events.at(-1)?.createdAt !== memo.updatedAt)
      return corrupt("Memo history does not describe its current row");
  }
  return ok(undefined);
}
