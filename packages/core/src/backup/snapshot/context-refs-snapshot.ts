import { createHash } from "node:crypto";
import { type LegacyMemo, parseLegacyMemoDetail, parseMemoMetadata } from "../../memo/memo-protocol";
import { isCanonicalUuid } from "../../primitives/identity";
import { canonicalJson, canonicalJsonLine, parseUniqueSnapshotJson } from "../../primitives/json";
import { memoObject } from "../../primitives/validation";
import { validateSnapshotContextRefs } from "../../shared/context-refs";
import { type AppError, appError, err, ok, type Result } from "../../shared/errors";
import { compareSnapshotStrings, handoffShardPath, redactEventMetadata, type SnapshotFile } from "./backup-snapshot";
import {
  channelContentFilePath,
  channelSnapshotPath,
  proveChannelContentBytes,
  validateSnapshotChannelShard,
} from "./channel-snapshot";
import {
  runV6SnapshotCodecs,
  runV7SnapshotCodecs,
  type SnapshotCodecContext,
  type SnapshotDomainCodec,
} from "./codec-snapshot";
import {
  type MemoSnapshotV3Import,
  type SnapshotHandoffV3,
  type SnapshotMemoV3,
  validateSnapshotMemoContent,
} from "./content-snapshot";
import {
  EXCHANGE_SNAPSHOT_FILE,
  type ExchangeSnapshotRecord,
  type ExchangeSnapshotRepresentation,
  type SnapshotDataV5,
  serializeExchangeSnapshot,
  validateExchangeInventory,
} from "./exchange-snapshot";
import {
  type SnapshotHandoffV4,
  upgradeSnapshotHandoff,
  validateReportingSnapshotEvent,
  validateSnapshotHandoffV4,
} from "./handoff-reporting-snapshot";
import {
  type ContextRefsSnapshotManifest,
  type MemoSnapshotShard,
  type UnboundedSizeCapsSnapshotManifest,
  memoContentFilePath,
  memoIdFromSnapshotPath,
  memoSnapshotPath,
  parseSnapshotBodyContent,
} from "./memo-snapshot";

/**
 * Global Snapshot Format 6 (milestone M14, ADR-0044, interface section 44.8,
 * CTX-006, SHR-010): extends Format 5 with required closed `context_refs`
 * arrays on Handoff and Memo shards (`[]` when empty), never redacted by
 * `redactWorkspacePaths`, while preserving exact Format 5 manifest keys
 * (`formatVersion: 6`, `counts`, `memoDigests`, `contentDigests`) and keeping
 * all Format 1–5 legacy readers untouched.
 */

export interface SnapshotHandoffV6 extends SnapshotHandoffV4 {
  context_refs: string[];
}

export interface SnapshotMemoV6 extends SnapshotMemoV3 {
  context_refs: string[];
}

export interface MemoSnapshotV6Import extends MemoSnapshotV3Import {
  context_refs: string[];
}

export interface SnapshotDataV6 extends Omit<SnapshotDataV5, "handoffs" | "memos"> {
  handoffs: SnapshotHandoffV6[];
  memos?: SnapshotMemoV6[];
}

export type SnapshotDataV7 = SnapshotDataV6;

const FOUNDATION_REPRESENTATION: ExchangeSnapshotRepresentation = "foundation";

const MEMO_V6_FIELDS = [
  "id",
  "projectId",
  "title",
  "bodyContent",
  "context_refs",
  "state",
  "rowVersion",
  "createdAt",
  "updatedAt",
  "createdBy",
  "updatedBy",
  "closedAt",
  "closedBy",
];

function corrupt(message: string): Result<never, AppError> {
  return err(appError("VAULT_INTEGRITY_ERROR", message));
}

export function upgradeSnapshotHandoffToV6(
  handoff: SnapshotHandoffV3 | SnapshotHandoffV4 | SnapshotHandoffV6,
): SnapshotHandoffV6 {
  if ("context_refs" in handoff) return handoff;
  const v4 = "comment" in handoff ? handoff : upgradeSnapshotHandoff(handoff);
  return { ...v4, context_refs: [] };
}

export function upgradeSnapshotMemoToV6(memo: SnapshotMemoV3 | SnapshotMemoV6): SnapshotMemoV6 {
  return "context_refs" in memo ? memo : { ...memo, context_refs: [] };
}

/** Strips the Format-6 `context_refs` field after validation for unchanged V4 validators. */
export function contextRefsHandoffBase(handoff: SnapshotHandoffV6): SnapshotHandoffV4 {
  const { context_refs: _refs, ...base } = handoff;
  return base;
}

/** Strips the Format-6 `context_refs` field after validation for unchanged V3 Memo validators. */
export function contextRefsMemoBase(memo: SnapshotMemoV6): SnapshotMemoV3 {
  const { context_refs: _refs, ...base } = memo;
  return base;
}

/** Strictly validates one Format-6 Handoff shard, requiring valid distinct `context_refs`. */
export function validateSnapshotHandoffV6(value: unknown): Result<void, AppError> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return corrupt("Format-6 Handoff is not an object");
  }
  const record = value as Record<string, unknown>;
  if (!Object.hasOwn(record, "context_refs")) {
    return corrupt("Format-6 Handoff must carry a context_refs array");
  }
  const refs = validateSnapshotContextRefs(record.context_refs);
  if (!refs.ok) return refs;
  const { context_refs: _refs, ...base } = record;
  return validateSnapshotHandoffV4(base);
}

/** Serializes one Memo as its Format-6 shard carrying required closed `context_refs` (section 44.8). */
export function serializeMemoSnapshotV6(record: SnapshotMemoV6): Result<MemoSnapshotShard, AppError> {
  const refs = validateSnapshotContextRefs(record.context_refs);
  if (!refs.ok) return refs;
  const { bodyContent, context_refs, ...meta } = record;
  if (!parseMemoMetadata(meta).ok) return corrupt("Memo snapshot metadata is invalid");
  const wireBody =
    bodyContent.kind === "inline"
      ? { inline: bodyContent.text }
      : { contentPath: bodyContent.contentPath, sizeBytes: bodyContent.sizeBytes, sha256: bodyContent.sha256 };
  const parsedBody = parseSnapshotBodyContent(wireBody);
  if (!parsedBody.ok) return parsedBody;
  const path = memoSnapshotPath(record.id);
  if (!path.ok) return path;
  if (bodyContent.kind === "file-backed") {
    const bytes = new TextEncoder().encode(
      canonicalJson({
        ...meta,
        bodyContent: {
          contentPath: bodyContent.contentPath,
          sizeBytes: bodyContent.sizeBytes,
          sha256: bodyContent.sha256,
        },
        context_refs,
      }),
    );
    return ok({ path: path.value, bytes, digest: createHash("sha256").update(bytes).digest("hex") });
  }
  const checked = parseLegacyMemoDetail({ ...meta, body: bodyContent.text });
  if (!checked.ok) return corrupt("Memo snapshot fields are invalid");
  const { body: _body, ...checkedMeta } = checked.value;
  const bytes = new TextEncoder().encode(
    canonicalJson({
      ...checkedMeta,
      bodyContent: { inline: checked.value.body },
      context_refs,
    }),
  );
  return ok({ path: path.value, bytes, digest: createHash("sha256").update(bytes).digest("hex") });
}

/** Parses one Format-6 Memo shard, enforcing closed fields, strict `context_refs`, and exact canonical bytes. */
export function parseMemoSnapshotV6(
  path: string,
  bytes: Uint8Array,
  digest: string,
): Result<MemoSnapshotV6Import, AppError> {
  const id = memoIdFromSnapshotPath(path);
  if (!id.ok) return id;
  if (!/^[0-9a-f]{64}$/.test(digest) || createHash("sha256").update(bytes).digest("hex") !== digest) {
    return corrupt("Memo snapshot digest does not match its raw bytes");
  }
  let text: string;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);
  } catch {
    return corrupt("Memo snapshot is not valid UTF-8");
  }
  const parsed = parseUniqueSnapshotJson(text);
  if (!parsed.ok) return parsed;
  const value = parsed.value;
  if (!memoObject(value, MEMO_V6_FIELDS)) return corrupt("Format-6 Memo snapshot fields are invalid");
  const refs = validateSnapshotContextRefs(value.context_refs);
  if (!refs.ok) return refs;
  const body = parseSnapshotBodyContent(value.bodyContent);
  if (!body.ok) return body;
  const { bodyContent: _bodyContent, context_refs: _refs, ...meta } = value as Record<string, unknown>;
  if (body.value.kind === "inline") {
    const memo = { ...meta, body: body.value.text } as unknown as LegacyMemo;
    const detailed = parseLegacyMemoDetail(memo);
    if (!detailed.ok || detailed.value.id !== id.value) {
      return corrupt("Memo snapshot record does not match its closed schema or path");
    }
    const { body: _checkedBody, ...checkedMeta } = detailed.value;
    const roundTrip = canonicalJson({
      ...checkedMeta,
      bodyContent: { inline: body.value.text },
      context_refs: refs.value,
    });
    if (roundTrip !== text) return corrupt("Memo snapshot bytes are not canonical");
    return ok({ meta: checkedMeta, bodyContent: { kind: "inline", text: body.value.text }, context_refs: refs.value });
  }
  if (!isCanonicalUuid(meta.id) || meta.id !== id.value) {
    return corrupt("Memo snapshot record does not match its path");
  }
  const ownedContent = memoContentFilePath(meta.id, body.value.contentPath.split("/")[3] as string);
  if (!ownedContent.ok || ownedContent.value !== body.value.contentPath) {
    return corrupt("Memo snapshot content path does not match its owner");
  }
  const metadata = parseMemoMetadata(meta);
  if (!metadata.ok) return corrupt("Memo snapshot record does not match its closed schema");
  const roundTrip = canonicalJson({
    ...meta,
    bodyContent: { contentPath: body.value.contentPath, sizeBytes: body.value.sizeBytes, sha256: body.value.sha256 },
    context_refs: refs.value,
  });
  if (roundTrip !== text) return corrupt("Memo snapshot bytes are not canonical");
  return ok({
    meta: metadata.value,
    bodyContent: {
      kind: "file-backed",
      contentPath: body.value.contentPath,
      sizeBytes: body.value.sizeBytes,
      sha256: body.value.sha256,
    },
    context_refs: refs.value,
  });
}

/** Validates Format-6 Memo `context_refs` and delegates content checks to the V3 validator. */
export function validateSnapshotMemoContentV6(
  data: Pick<SnapshotDataV6, "memos" | "memoContentFiles">,
  digests?: Readonly<Record<string, string>>,
): Result<void, AppError> {
  const baseMemos: SnapshotMemoV3[] = [];
  for (const memo of data.memos ?? []) {
    if (!Object.hasOwn(memo, "context_refs")) {
      return corrupt("Format-6 Memo snapshot must carry a context_refs array");
    }
    const refs = validateSnapshotContextRefs(memo.context_refs);
    if (!refs.ok) return refs;
    baseMemos.push(contextRefsMemoBase(memo));
  }
  return validateSnapshotMemoContent(
    {
      memos: baseMemos,
      ...(data.memoContentFiles === undefined ? {} : { memoContentFiles: data.memoContentFiles }),
    },
    digests,
  );
}

/**
 * Applies `gitBackup.snapshot.redactWorkspacePaths` to a Format-6 snapshot:
 * strips `senderPathSnapshot`, binding `directory`, and path fields in event
 * metadata, while preserving `context_refs` verbatim on every Handoff and Memo
 * (CTX-001, CTX-006, section 44.8).
 */
export function redactSnapshotDataV6(data: SnapshotDataV6): SnapshotDataV6 {
  return {
    ...data,
    projects: data.projects.map((project) => ({
      ...project,
      bindings: project.bindings.map(({ directory: _directory, ...binding }) => binding),
    })),
    handoffs: data.handoffs.map(({ senderPathSnapshot: _path, ...handoff }) => handoff),
    events: data.events.map((event) => ({ ...event, metadata: redactEventMetadata(event.metadata) })),
  };
}

const preparedMemoStateV6 = new WeakMap<
  SnapshotCodecContext,
  { files: SnapshotFile[]; memoDigests: Record<string, string>; contentDigests: Record<string, string> }
>();
const preparedChannelStateV6 = new WeakMap<
  SnapshotCodecContext,
  { files: SnapshotFile[]; contentDigests: Record<string, string> }
>();
const preparedExchangeStateV6 = new WeakMap<
  SnapshotCodecContext,
  { records: ExchangeSnapshotRecord[]; representation: ExchangeSnapshotRepresentation }
>();

const projectsV6Codec: SnapshotDomainCodec<SnapshotDataV6> = {
  id: "projects",
  validate: () => ok(undefined),
  files: (data) => ok([{ path: "projects.json", content: canonicalJson(data.projects) }]),
  counts: (data) => ({ projects: data.projects.length }),
};

const handoffsV6Codec: SnapshotDomainCodec<SnapshotDataV6> = {
  id: "handoffs",
  validate: (data) => {
    const handoffsById = new Map<string, SnapshotHandoffV4>();
    for (const handoff of data.handoffs) {
      const valid = validateSnapshotHandoffV6(handoff);
      if (!valid.ok) return valid;
      if (!handoffsById.has(handoff.id)) handoffsById.set(handoff.id, contextRefsHandoffBase(handoff));
    }
    for (const event of data.events) {
      const valid = validateReportingSnapshotEvent(event, handoffsById);
      if (!valid.ok) return valid;
    }
    return ok(undefined);
  },
  files: (data) => {
    const byId = [...data.handoffs].sort((a, b) => compareSnapshotStrings(a.id, b.id));
    return ok(byId.map((handoff) => ({ path: handoffShardPath(handoff.id), content: canonicalJson(handoff) })));
  },
  counts: (data) => ({
    handoffs: data.handoffs.length,
    artifacts: data.handoffs.filter((handoff) => handoff.artifact !== null).length,
  }),
};

const memosV6Codec: SnapshotDomainCodec<SnapshotDataV6> = {
  id: "memos",
  validate: (data, context) => {
    const content = validateSnapshotMemoContentV6(data);
    if (!content.ok) return content;
    const files: SnapshotFile[] = [];
    const memoDigests: Record<string, string> = {};
    const contentDigests: Record<string, string> = {};
    for (const carried of data.memoContentFiles ?? []) {
      const carriedPath = memoContentFilePath(carried.memoId, carried.contentId);
      if (!carriedPath.ok) return carriedPath;
      if (context.carriedContent.has(carriedPath.value)) return corrupt("Duplicate Memo content file identity");
      const digest = createHash("sha256").update(carried.bytes).digest("hex");
      context.carriedContent.set(carriedPath.value, carried.bytes);
      context.contentDigests[carriedPath.value] = digest;
      contentDigests[carriedPath.value] = digest;
    }
    const memos = data.memos ?? [];
    for (const memo of [...memos].sort((a, b) => compareSnapshotStrings(a.id, b.id))) {
      const shard = serializeMemoSnapshotV6(memo);
      if (!shard.ok) return shard;
      if (Object.hasOwn(memoDigests, shard.value.path)) return corrupt("Duplicate Memo snapshot ID");
      memoDigests[shard.value.path] = shard.value.digest;
      context.memoDigests[shard.value.path] = shard.value.digest;
      files.push({ path: shard.value.path, content: Buffer.from(shard.value.bytes).toString("utf8") });
      if (memo.bodyContent.kind === "file-backed") {
        context.referencedContent.add(memo.bodyContent.contentPath);
        const bytes = context.carriedContent.get(memo.bodyContent.contentPath);
        if (bytes === undefined) {
          return corrupt("A file-backed Memo shard names a content file the export does not carry");
        }
        if (
          bytes.byteLength !== memo.bodyContent.sizeBytes ||
          context.contentDigests[memo.bodyContent.contentPath] !== memo.bodyContent.sha256
        ) {
          return corrupt("A file-backed Memo shard disagrees with its carried content file");
        }
        files.push({ path: memo.bodyContent.contentPath, content: bytes });
      }
    }
    preparedMemoStateV6.set(context, { files, memoDigests, contentDigests });
    return ok(undefined);
  },
  files: (_data, context) => ok(preparedMemoStateV6.get(context)?.files ?? []),
  counts: (data) => ({ memos: (data.memos ?? []).length }),
  digests: (_data, context) => {
    const state = preparedMemoStateV6.get(context);
    return state ? { memoDigests: state.memoDigests, contentDigests: state.contentDigests } : {};
  },
};

function makeChannelsV6Codec(formatVersion: 6 | 7): SnapshotDomainCodec<SnapshotDataV6> {
  return {
    id: "channels",
    validate: (data, context) => {
      const files: SnapshotFile[] = [];
      const contentDigests: Record<string, string> = {};
      for (const carried of data.channelContentFiles ?? []) {
        const carriedPath = channelContentFilePath(carried.channelId, carried.contentId);
        if (!carriedPath.ok) return carriedPath;
        if (context.carriedContent.has(carriedPath.value)) return corrupt("Duplicate Channel content file identity");
        const proof = proveChannelContentBytes(carried.bytes);
        if (!proof.ok) return proof;
        const digest = createHash("sha256").update(carried.bytes).digest("hex");
        context.carriedContent.set(carriedPath.value, carried.bytes);
        context.contentDigests[carriedPath.value] = digest;
        contentDigests[carriedPath.value] = digest;
      }
      const channels = data.channels ?? [];
      const channelIds = new Set<string>();
      for (const channel of [...channels].sort((a, b) => compareSnapshotStrings(a.id, b.id))) {
        const shard = validateSnapshotChannelShard(channel, formatVersion);
        if (!shard.ok) return shard;
        if (channelIds.has(channel.id)) return corrupt("Duplicate Channel snapshot ID");
        channelIds.add(channel.id);
        const shardPath = channelSnapshotPath(channel.id);
        if (!shardPath.ok) return shardPath;
        files.push({ path: shardPath.value, content: canonicalJson(channel) });
        for (const message of channel.messages) {
          if (!("contentPath" in message.bodyContent)) continue;
          const body = message.bodyContent;
          if (context.referencedContent.has(body.contentPath)) {
            return corrupt("Two file-backed records name one content file");
          }
          context.referencedContent.add(body.contentPath);
          const bytes = context.carriedContent.get(body.contentPath);
          if (bytes === undefined) {
            return corrupt("A file-backed Channel message names a content file the export does not carry");
          }
          if (bytes.byteLength !== body.sizeBytes || context.contentDigests[body.contentPath] !== body.sha256) {
            return corrupt("A file-backed Channel message disagrees with its carried content file");
          }
          files.push({ path: body.contentPath, content: bytes });
        }
      }
      if (context.carriedContent.size !== context.referencedContent.size) {
        return corrupt("The export carries a content file no shard names");
      }
      for (const contentPath of context.carriedContent.keys()) {
        if (!context.referencedContent.has(contentPath)) {
          return corrupt("The export carries a content file no shard names");
        }
      }
      preparedChannelStateV6.set(context, { files, contentDigests });
      return ok(undefined);
    },
    files: (_data, context) => ok(preparedChannelStateV6.get(context)?.files ?? []),
    counts: (data) => ({ channels: (data.channels ?? []).length }),
    digests: (_data, context) => {
      const state = preparedChannelStateV6.get(context);
      return state ? { contentDigests: state.contentDigests } : {};
    },
  };
}

const channelsV6Codec = makeChannelsV6Codec(6);
const channelsV7Codec = makeChannelsV6Codec(7);

const eventsV6Codec: SnapshotDomainCodec<SnapshotDataV6> = {
  id: "events",
  validate: () => ok(undefined),
  files: (data) => {
    const events = data.events
      .map((event) => ({ ...event, memoId: event.memoId ?? null }))
      .sort((a, b) => compareSnapshotStrings(a.createdAt, b.createdAt) || compareSnapshotStrings(a.id, b.id))
      .map(canonicalJsonLine)
      .join("");
    return ok([{ path: "events.jsonl", content: events }]);
  },
  counts: (data) => ({ events: data.events.length }),
};

function makeExchangesV6Codec(formatVersion: 6 | 7): SnapshotDomainCodec<SnapshotDataV6> {
  return {
    id: "exchanges",
    validationOrder: -1,
    placement: "after-manifest",
    validate: (data, context) => {
      const representation = data.exchangeRepresentation ?? FOUNDATION_REPRESENTATION;
      const inventory = validateExchangeInventory(
        data.exchanges,
        data.projects,
        data.exchanges.length,
        representation,
        formatVersion,
      );
      if (!inventory.ok) return inventory;
      preparedExchangeStateV6.set(context, { records: inventory.value, representation });
      return ok(undefined);
    },
    files: (_data, context) => {
      const state = preparedExchangeStateV6.get(context);
      if (!state) return corrupt("Exchange snapshot state was not prepared.");
      return ok([
        { path: EXCHANGE_SNAPSHOT_FILE, content: serializeExchangeSnapshot(state.records, state.representation) },
      ]);
    },
    counts: (data) => ({ exchanges: data.exchanges.length }),
  };
}

const exchangesV6Codec = makeExchangesV6Codec(6);
const exchangesV7Codec = makeExchangesV6Codec(7);

const V6_SNAPSHOT_CODECS: readonly SnapshotDomainCodec<SnapshotDataV6>[] = [
  projectsV6Codec,
  handoffsV6Codec,
  memosV6Codec,
  channelsV6Codec,
  eventsV6Codec,
  exchangesV6Codec,
];

const V7_SNAPSHOT_CODECS: readonly SnapshotDomainCodec<SnapshotDataV6>[] = [
  projectsV6Codec,
  handoffsV6Codec,
  memosV6Codec,
  channelsV7Codec,
  eventsV6Codec,
  exchangesV7Codec,
];

/** Builds the complete Format-6 snapshot export (M14, CTX-006, SHR-010). */
export function snapshotFilesV6(
  data: SnapshotDataV6,
): Result<{ files: SnapshotFile[]; manifest: ContextRefsSnapshotManifest }, AppError> {
  return runV6SnapshotCodecs(data, V6_SNAPSHOT_CODECS);
}

/** Builds the complete Format-7 snapshot export (M15, ADR-0046, SHR-010). */
export function snapshotFilesV7(
  data: SnapshotDataV7,
): Result<{ files: SnapshotFile[]; manifest: UnboundedSizeCapsSnapshotManifest }, AppError> {
  return runV7SnapshotCodecs(data, V7_SNAPSHOT_CODECS);
}
