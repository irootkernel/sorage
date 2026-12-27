import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  CONTENT_INLINE_ROUTING_THRESHOLD_BYTES,
  canonicalJson,
  defaultConfiguration,
  exchangeControlOutcome,
  HISTORICAL_CONTENT_INLINE_MAX_UTF8_BYTES,
  parseLeafValue,
  parseLegacyMemoDetail,
  parseMemoDetail,
  parseMemoListFilter,
  parseStoredMemoReceipt,
  parseVersionedSnapshotManifest,
  readHandoffTimeline,
  type SnapshotDataV6,
  snapshotFilesV6,
  snapshotFilesV7,
  validateConfiguration,
  validateExchangeInventory,
  validateHandleNote,
  validateMemoBody,
  validateMemoQuery,
  validateMessageRef,
  validateSnapshot,
  validateSnapshotChannelShard,
  withLeaf,
} from "../../src/index";

const INSTALL_ID = "10000000-0000-4000-8000-000000000001";
const PROJECT_A = "11000000-0000-4000-8000-000000000001";
const PROJECT_B = "11000000-0000-4000-8000-000000000002";
const HANDOFF_ID = "21000000-0000-4000-8000-000000000001";
const ARTIFACT_ID = "22000000-0000-4000-8000-000000000001";
const MEMO_ID = "31000000-0000-4000-8000-000000000001";
const CHANNEL_ID = "41000000-0000-4000-8000-000000000001";
const EXCHANGE_ID = "51000000-0000-4000-8000-000000000001";
const TIME = "2026-12-27T00:00:00.000Z";

function sha256(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

function baseV6Data(overrides: Partial<SnapshotDataV6> = {}): SnapshotDataV6 {
  const inlineText20k = "H".repeat(20_480);
  const memoText20k = "M".repeat(20_480);
  const chText20k = "C".repeat(20_480);
  return {
    projects: [
      {
        id: PROJECT_A,
        slug: "alpha",
        displayName: "Alpha",
        description: null,
        status: "active",
        createdAt: TIME,
        updatedAt: TIME,
        bindings: [],
      },
      {
        id: PROJECT_B,
        slug: "beta",
        displayName: "Beta",
        description: null,
        status: "active",
        createdAt: TIME,
        updatedAt: TIME,
        bindings: [],
      },
    ],
    handoffs: [
      {
        id: HANDOFF_ID,
        dispatchGroupId: null,
        supersedesHandoffId: null,
        title: "Inline 20 KiB Handoff",
        senderKind: "registered_project",
        senderProjectId: PROJECT_A,
        senderWorkspaceKey: null,
        recipientProjectId: PROJECT_B,
        currentArtifactId: ARTIFACT_ID,
        revision: 1,
        rowVersion: 1,
        reviewState: "awaiting_recipient",
        acceptedRevision: null,
        acceptedAt: null,
        declinedAt: null,
        declineReason: null,
        withdrawnAt: null,
        consecutiveNoChangeResolutions: 0,
        firstFetchedAt: null,
        reviewEngagedAt: null,
        pinned: false,
        archivedAt: null,
        deletedAt: null,
        createdAt: TIME,
        updatedAt: TIME,
        read: { status: "unconfirmed", revision: 1, readAt: null },
        processing: { status: "not_started", revision: 1, startedAt: null, completedAt: null },
        comment: null,
        context_refs: [],
        artifact: {
          id: ARTIFACT_ID,
          handoffId: HANDOFF_ID,
          storageKey: null,
          inlineBody: inlineText20k,
          originalName: "inline.md",
          storedName: "inline.md",
          mimeType: "text/markdown",
          sizeBytes: inlineText20k.length,
          sha256: sha256(inlineText20k),
          importedFromPath: null,
          materialized: true,
          createdAt: TIME,
        },
        deletionRequests: [],
      },
    ],
    memos: [
      {
        id: MEMO_ID,
        projectId: PROJECT_A,
        title: "Inline 20 KiB Memo",
        bodyContent: { kind: "inline", text: memoText20k },
        context_refs: [],
        state: "open",
        rowVersion: 1,
        createdAt: TIME,
        updatedAt: TIME,
        createdBy: { kind: "user", id: null },
        updatedBy: { kind: "user", id: null },
        closedAt: null,
        closedBy: null,
      },
    ],
    channels: [
      {
        id: CHANNEL_ID,
        name: "m15-ch",
        title: "M15",
        state: "open",
        main: "main",
        createdAt: TIME,
        closedAt: null,
        participants: [
          { handle: "main", role: "main", addedAt: TIME, removedAt: null },
          { handle: "w1", role: "worker", addedAt: TIME, removedAt: null },
        ],
        messages: [
          {
            seq: 1,
            senderHandle: "w1",
            kind: "report",
            toHandle: null,
            ref: "r".repeat(900),
            bodyContent: { inline: chText20k },
            handled: true,
            handledAt: TIME,
            handleNote: "n".repeat(8_500),
            createdAt: TIME,
          },
        ],
      },
    ],
    events: [
      {
        id: "61000000-0000-4000-8000-000000000001",
        handoffId: HANDOFF_ID,
        memoId: null,
        eventType: "HANDOFF_CREATED",
        actorKind: "registered_project",
        actorId: PROJECT_A,
        rowVersion: 1,
        metadata: { title: "Inline 20 KiB Handoff" },
        createdAt: TIME,
      },
      {
        id: "62000000-0000-4000-8000-000000000001",
        handoffId: null,
        memoId: MEMO_ID,
        eventType: "MEMO_CREATED",
        actorKind: "user",
        actorId: null,
        rowVersion: 1,
        metadata: { projectId: PROJECT_A, memoId: MEMO_ID, rowVersion: 1, toState: "open" },
        createdAt: TIME,
      },
      {
        id: "63000000-0000-4000-8000-000000000001",
        handoffId: null,
        memoId: null,
        eventType: "CHANNEL_CREATED",
        actorKind: "user",
        actorId: null,
        rowVersion: null,
        metadata: { channelId: CHANNEL_ID, actingHandle: "main", mainHandle: "main" },
        createdAt: TIME,
      },
      {
        id: "63000000-0000-4000-8000-000000000002",
        handoffId: null,
        memoId: null,
        eventType: "CHANNEL_PARTICIPANT_ADDED",
        actorKind: "user",
        actorId: null,
        rowVersion: null,
        metadata: { channelId: CHANNEL_ID, actingHandle: "main", handle: "w1", role: "worker" },
        createdAt: TIME,
      },
      {
        id: "63000000-0000-4000-8000-000000000003",
        handoffId: null,
        memoId: null,
        eventType: "CHANNEL_MESSAGE_POSTED",
        actorKind: "user",
        actorId: null,
        rowVersion: null,
        metadata: { channelId: CHANNEL_ID, actingHandle: "w1", seq: 1, kind: "report", toHandle: null },
        createdAt: TIME,
      },
      {
        id: "63000000-0000-4000-8000-000000000004",
        handoffId: null,
        memoId: null,
        eventType: "CHANNEL_MESSAGE_ACKED",
        actorKind: "user",
        actorId: null,
        rowVersion: null,
        metadata: { channelId: CHANNEL_ID, actingHandle: "main", seq: 1 },
        createdAt: TIME,
      },
    ],
    exchanges: [
      {
        id: EXCHANGE_ID,
        openingProjectId: PROJECT_A,
        goal: "G".repeat(9_000),
        criteria: ["All bytes preserved"],
        createdAt: TIME,
        members: [PROJECT_A, PROJECT_B],
        readRanges: [],
        creationOutcomes: [],
        collaboration: {
          lastSeq: 4,
          messages: [
            {
              seq: 1,
              senderId: PROJECT_A,
              recipientId: PROJECT_B,
              kind: "request",
              replyTo: null,
              materialId: null,
              requestId: "52000000-0000-4000-8000-000000000001",
              reportVersion: null,
              createdAt: TIME,
            },
          ],
          requests: [
            {
              id: "52000000-0000-4000-8000-000000000001",
              requesterId: PROJECT_A,
              assigneeId: PROJECT_B,
              assignmentVersion: 1,
              condition: "C".repeat(9_000),
              criteria: ["Unbounded condition"],
            },
          ],
          reports: [],
          acceptances: [],
          materials: [],
          operations: [
            {
              projectId: PROJECT_A,
              operationId: "op-req-1",
              fingerprint: sha256("req-1"),
              outcome: {
                kind: "request",
                exchangeId: EXCHANGE_ID,
                seq: 1,
                requestId: "52000000-0000-4000-8000-000000000001",
                assignmentVersion: 1,
              },
            },
            {
              projectId: PROJECT_A,
              operationId: "op-pause-1",
              fingerprint: sha256("pause-1"),
              outcome: exchangeControlOutcome(EXCHANGE_ID, 2, {
                kind: "pause",
                pause: { version: 1, reason: "R".repeat(9_000), question: "Q".repeat(100) },
              }),
            },
            {
              projectId: PROJECT_A,
              operationId: "op-resume-1",
              fingerprint: sha256("resume-1"),
              outcome: exchangeControlOutcome(EXCHANGE_ID, 3, {
                kind: "resume",
                pauseVersion: 1,
                decision: "D".repeat(9_000),
              }),
            },
            {
              projectId: PROJECT_A,
              operationId: "op-propose-1",
              fingerprint: sha256("propose-1"),
              outcome: exchangeControlOutcome(EXCHANGE_ID, 4, {
                kind: "propose",
                proposal: {
                  version: 1,
                  proposerId: PROJECT_A,
                  members: [PROJECT_A, PROJECT_B],
                  rosterVersion: 1,
                  workRevision: 2,
                  criterion: ["All bytes preserved"],
                  summary: "S".repeat(70_000),
                  report: [],
                  disposition: [],
                },
              }),
            },
          ],
        },
        lifecycle: {
          initialMembers: [PROJECT_A, PROJECT_B],
          workRevision: 2,
          transitions: [
            {
              seq: 2,
              workRevision: 2,
              actorId: PROJECT_A,
              operationId: "op-pause-1",
              transition: {
                kind: "pause",
                pause: { version: 1, reason: "R".repeat(9_000), question: "Q".repeat(100) },
              },
            },
            {
              seq: 3,
              workRevision: 2,
              actorId: PROJECT_A,
              operationId: "op-resume-1",
              transition: {
                kind: "resume",
                pauseVersion: 1,
                decision: "D".repeat(9_000),
              },
            },
            {
              seq: 4,
              workRevision: 2,
              actorId: PROJECT_A,
              operationId: "op-propose-1",
              transition: {
                kind: "propose",
                proposal: {
                  version: 1,
                  proposerId: PROJECT_A,
                  members: [PROJECT_A, PROJECT_B],
                  rosterVersion: 1,
                  workRevision: 2,
                  criterion: ["All bytes preserved"],
                  summary: "S".repeat(70_000),
                  report: [],
                  disposition: [],
                },
              },
            },
          ],
        },
      },
    ],
    exchangeRepresentation: "lifecycle",
    ...overrides,
  };
}

describe("TASK-199 three-tier content size separation and lifted core caps", () => {
  it("exports 16 KiB new-write threshold and 64 KiB historical inline ceiling separately", () => {
    expect(CONTENT_INLINE_ROUTING_THRESHOLD_BYTES).toBe(16_384);
    expect(HISTORICAL_CONTENT_INLINE_MAX_UTF8_BYTES).toBe(65_536);
  });

  it("keeps live Memo body/query/limit unbounded while preserving 65,536-byte historical inline receipt bounds", () => {
    const bigBody = "B".repeat(70_000);
    expect(validateMemoBody(bigBody).ok).toBe(true);
    expect(validateMemoQuery("Q".repeat(2_000)).ok).toBe(true);
    expect(parseMemoListFilter({ projectId: PROJECT_A, limit: 1_000 }, 50)).toMatchObject({
      ok: true,
      value: { limit: 1_000 },
    });

    const baseMeta = {
      id: MEMO_ID,
      projectId: PROJECT_A,
      title: "Big",
      state: "open" as const,
      rowVersion: 1,
      createdAt: TIME,
      updatedAt: TIME,
      createdBy: { kind: "user" as const, id: null },
      updatedBy: { kind: "user" as const, id: null },
      closedAt: null,
      closedBy: null,
    };
    expect(parseMemoDetail({ ...baseMeta, body: bigBody, context_refs: [] }).ok).toBe(true);
    expect(parseLegacyMemoDetail({ ...baseMeta, body: "I".repeat(65_536) }).ok).toBe(true);
    expect(parseLegacyMemoDetail({ ...baseMeta, body: bigBody }).ok).toBe(false);
    expect(
      parseStoredMemoReceipt({ memo: { ...baseMeta, body: bigBody, context_refs: [] }, changed: true, replayed: false })
        .ok,
    ).toBe(false);
    expect(
      parseStoredMemoReceipt({
        memo: { ...baseMeta, body: "I".repeat(65_536), context_refs: [] },
        changed: true,
        replayed: false,
      }).ok,
    ).toBe(true);
  });

  it("preserves verbatim Channel note text including empty strings and lifts ref/note caps", () => {
    expect(validateHandleNote("")).toEqual({ ok: true, value: "" });
    expect(validateHandleNote("  kept verbatim  ")).toEqual({ ok: true, value: "  kept verbatim  " });
    expect(validateHandleNote("N".repeat(10_000)).ok).toBe(true);
    expect(validateHandleNote("N".repeat(10_000), { historicalBounds: true }).ok).toBe(false);
    expect(validateMessageRef(`  ${"R".repeat(900)}  `)).toEqual({ ok: true, value: "R".repeat(900) });
    expect(validateMessageRef("R".repeat(900), { historicalBounds: true }).ok).toBe(false);
  });

  it("supports optional deprecated artifact.maxBytes in defaults, validation, parseLeafValue, and withLeaf", () => {
    const fresh = defaultConfiguration(INSTALL_ID);
    expect(Object.hasOwn(fresh.artifact, "maxBytes")).toBe(false);
    expect(validateConfiguration(fresh).ok).toBe(true);
    expect(validateConfiguration({ ...fresh, artifact: { ...fresh.artifact, maxBytes: 1 } }).ok).toBe(true);
    for (const bad of [0, -1, 1.5, "100", null]) {
      expect(validateConfiguration({ ...fresh, artifact: { ...fresh.artifact, maxBytes: bad } }).ok).toBe(false);
    }
    expect(parseLeafValue("artifact.maxBytes", "4096")).toEqual({ ok: true, value: 4096 });
    expect(parseLeafValue("artifact.maxBytes", "nope").ok).toBe(false);
    const updated = withLeaf(fresh, "artifact.maxBytes", 8192);
    expect(updated.ok && updated.value.artifact.maxBytes).toBe(8192);
  });

  it("accepts optional unbounded positive safe-integer limit on readHandoffTimeline (default 50)", () => {
    const calls: number[] = [];
    const ports = {
      installationId: INSTALL_ID,
      projects: {
        findBySlug: () => ({ ok: true as const, value: null }),
        findById: () => ({ ok: true as const, value: null }),
        listBindings: () => ({ ok: true as const, value: [] }),
      },
      handoffs: {
        findHandoffView: () => ({
          ok: true as const,
          value: {
            id: HANDOFF_ID,
            senderKind: "user" as const,
            senderProjectId: null,
            senderWorkspaceKey: null,
            recipientProjectId: PROJECT_B,
            deletedAt: null,
          },
        }),
      },
      reviews: {
        findNote: () => ({ ok: true as const, value: null }),
        findComment: () => ({ ok: true as const, value: null }),
      },
      events: {
        listRecent: (_handoffId: string, limit: number) => {
          calls.push(limit);
          return { ok: true as const, value: [] };
        },
      },
    } as unknown as Parameters<typeof readHandoffTimeline>[0];

    const actor = { asUser: true, as: undefined, path: "/tmp", userHome: "/tmp" };
    expect(readHandoffTimeline(ports, actor, HANDOFF_ID).ok).toBe(true);
    expect(readHandoffTimeline(ports, actor, HANDOFF_ID, 250).ok).toBe(true);
    expect(calls).toEqual([50, 250]);
    for (const bad of [0, -1, 1.5, Number.NaN, Number.MAX_SAFE_INTEGER + 1]) {
      expect(readHandoffTimeline(ports, actor, HANDOFF_ID, bad)).toMatchObject({
        ok: false,
        error: { code: "HANDOFF_INVALID_INPUT" },
      });
    }
  });
});

describe("TASK-199 Format 7 vs Format <= 6 validation and F-02 formatVersion threading", () => {
  it("accepts unbounded Exchange/Channel text and 20 KiB historical inline records in Format 7 while rejecting them in Format <= 6", () => {
    const data = baseV6Data();
    const builtV7 = snapshotFilesV7(data);
    expect(builtV7.ok, builtV7.ok ? "" : builtV7.error.message).toBe(true);
    if (!builtV7.ok) return;
    expect(builtV7.value.manifest.formatVersion).toBe(7);

    // Format 7 validateSnapshot MUST preserve formatVersion 7 through recursive delegation (F-02).
    const validatedV7 = validateSnapshot(data, builtV7.value.manifest);
    expect(validatedV7.ok, validatedV7.ok ? "" : validatedV7.error.message).toBe(true);

    // Format 6 MUST still reject oversized Exchange goal, Channel ref/note, and summary.
    expect(snapshotFilesV6(data).ok).toBe(false);
    expect(validateExchangeInventory(data.exchanges, data.projects, 1, "lifecycle", 6).ok).toBe(false);
    expect(validateSnapshotChannelShard(data.channels?.[0], 6).ok).toBe(false);
    expect(validateSnapshotChannelShard(data.channels?.[0], 7).ok).toBe(true);

    // Forward formatVersion 8 fails closed.
    const futureManifest = canonicalJson({ ...builtV7.value.manifest, formatVersion: 8 });
    expect(parseVersionedSnapshotManifest(futureManifest)).toMatchObject({
      ok: false,
      error: { code: "VAULT_SCHEMA_UNSUPPORTED" },
    });
  });
});
