import { describe, expect, it } from "vitest";
import {
  AQUARIUM_CONTEXT_MAX_BYTES,
  CONTEXT_REF_PATTERN,
  canonicalJson,
  MAX_CONTEXT_REF_BYTES,
  MAX_CONTEXT_REFS,
  mergeContextRefs,
  parseAmbientAquariumContext,
  parseContextRefsJson,
  parseMemoSnapshotV6,
  parseVersionedSnapshotManifest,
  redactSnapshotDataV6,
  type SnapshotDataV6,
  type SnapshotHandoffV6,
  type SnapshotMemoV6,
  serializeContextRefsJson,
  serializeMemoSnapshotV6,
  sha256OfText,
  snapshotFilesV6,
  validateExplicitContextRefs,
  validateSnapshot,
  validateSnapshotContextRefs,
  validateSnapshotHandoffV6,
  isValidContextRef,
} from "../../src/index";

const PROJECT_ID = "11111111-1111-4111-8111-111111111111";
const HANDOFF_ID = "22222222-2222-4222-8222-222222222222";
const MEMO_ID = "33333333-3333-4333-8333-333333333333";
const ARTIFACT_ID = "44444444-4444-4444-8444-444444444444";
const EVENT_MEMO_ID = "55555555-5555-4555-8555-555555555555";
const TIME = "2026-12-21T10:00:00.000Z";

const VALID_REFS = [
  "aq:sorage:handoff:22222222-2222-4222-8222-222222222222",
  "aq:sorage:memo:33333333-3333-4333-8333-333333333333",
  "aq:sorage:channel:44444444-4444-4444-8444-444444444444",
  "aq:sorage:exchange:55555555-5555-4555-8555-555555555555",
  // Verified Interface Set v1 §7.3 Git anchor test vectors (§44.5)
  "aq:git:repo:def1d916fe498a7319bc673ab7ab69b8e31e6404cdaa56222bd5ea613a920ac4",
  "aq:git:worktree:af0505fdc612ecfe26f0a012a3955d641b8851a8f20eec2173e04537937331b1",
  "aq:git:repo:a54bac72bbe6f965000b9753b3ee42431cf68425e7932ebf3535f4a4eeeac325",
  "aq:git:worktree:e273a037572c28f3860d9723276b9b7832bd37f3ef81372ecb60e22becd454ee",
  "aq:podway:run:run_1.2-Alpha",
] as const;

function makeRef(index: number): string {
  return `aq:tool0:item:ref-${String(index).padStart(2, "0")}`;
}

function makeV6Data(overrides: Partial<SnapshotDataV6> = {}): SnapshotDataV6 {
  const inlineBody = "hello handoff";
  const handoff: SnapshotHandoffV6 = {
    id: HANDOFF_ID,
    dispatchGroupId: null,
    supersedesHandoffId: null,
    title: "Correlation handoff",
    senderKind: "unregistered_workspace",
    senderProjectId: null,
    senderWorkspaceKey: "ws-key",
    senderPathSnapshot: "/Users/example/work/secret-dir",
    recipientProjectId: PROJECT_ID,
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
    artifact: {
      id: ARTIFACT_ID,
      handoffId: HANDOFF_ID,
      storageKey: null,
      inlineBody,
      originalName: "note.md",
      storedName: "note.md",
      mimeType: "text/markdown",
      sizeBytes: Buffer.byteLength(inlineBody, "utf8"),
      sha256: sha256OfText(inlineBody),
      importedFromPath: null,
      materialized: true,
      createdAt: TIME,
    },
    comment: null,
    read: { revision: 1, status: "unconfirmed", readAt: null },
    processing: { revision: 1, status: "not_started", startedAt: null, completedAt: null },
    deletionRequests: [],
    context_refs: [VALID_REFS[4], VALID_REFS[5]],
  };
  const memo: SnapshotMemoV6 = {
    id: MEMO_ID,
    projectId: PROJECT_ID,
    title: "Correlation memo",
    bodyContent: { kind: "inline", text: "memo body" },
    state: "open",
    rowVersion: 1,
    createdAt: TIME,
    updatedAt: TIME,
    createdBy: { kind: "user", id: null },
    updatedBy: { kind: "user", id: null },
    closedAt: null,
    closedBy: null,
    context_refs: [VALID_REFS[0], VALID_REFS[8]],
  };
  return {
    projects: [
      {
        id: PROJECT_ID,
        slug: "alpha",
        displayName: "Alpha",
        description: null,
        status: "active",
        createdAt: TIME,
        updatedAt: TIME,
        bindings: [
          {
            id: "66666666-6666-4666-8666-666666666666",
            installationId: "77777777-7777-4777-8777-777777777777",
            bindingKind: "directory",
            directory: "/Users/example/work/alpha",
            createdAt: TIME,
            updatedAt: TIME,
          },
        ],
      },
    ],
    handoffs: [handoff],
    memos: [memo],
    events: [
      {
        id: EVENT_MEMO_ID,
        handoffId: null,
        memoId: MEMO_ID,
        eventType: "MEMO_CREATED",
        actorKind: "user",
        actorId: null,
        rowVersion: 1,
        metadata: { projectId: PROJECT_ID, memoId: MEMO_ID, rowVersion: 1, toState: "open" },
        createdAt: TIME,
      },
    ],
    exchanges: [],
    exchangeRepresentation: "notices",
    ...overrides,
  };
}

describe("context-refs pure module (CTX-001 to CTX-003)", () => {
  it("pins exact grammar and size constants", () => {
    expect(CONTEXT_REF_PATTERN).toEqual(
      /^aq:[a-z][a-z0-9]{0,31}:[a-z][a-z0-9-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,186}$/,
    );
    expect(MAX_CONTEXT_REFS).toBe(16);
    expect(MAX_CONTEXT_REF_BYTES).toBe(256);
    expect(AQUARIUM_CONTEXT_MAX_BYTES).toBe(4_096);
  });

  it("accepts valid native, Git anchor, foreign, and 256-byte boundary refs and rejects malformed ones", () => {
    for (const ref of VALID_REFS) {
      expect(isValidContextRef(ref), ref).toBe(true);
    }
    const maxLenRef = `aq:${"a".repeat(32)}:${"b".repeat(32)}:${"c".repeat(187)}`;
    expect(Buffer.byteLength(maxLenRef, "utf8")).toBe(256);
    expect(isValidContextRef(maxLenRef)).toBe(true);

    const overMaxRef = `aq:${"a".repeat(32)}:${"b".repeat(32)}:${"c".repeat(188)}`;
    expect(Buffer.byteLength(overMaxRef, "utf8")).toBe(257);
    expect(isValidContextRef(overMaxRef)).toBe(false);

    for (const bad of [
      "",
      " aq:sorage:memo:abc",
      "aq:sorage:memo:abc ",
      "aq:Sorage:memo:abc",
      "aq:sorage:Memo:abc",
      "aq:1tool:kind:abc",
      "aq:tool:-kind:abc",
      "aq:tool:kind:-abc",
      "aq:tool:kind:.abc",
      "aq:tool:kind:a/b",
      "aq:tool:kind:a:b",
      "aq:tool:kind:한글",
      "/Users/example/src/project",
      "not-aq:tool:kind:abc",
      123,
      null,
      undefined,
      {},
    ]) {
      expect(isValidContextRef(bad), String(bad)).toBe(false);
    }
  });

  it("enforces explicit pre-dedup count <= 16 and deduplicates preserving first occurrence", () => {
    const deduped = validateExplicitContextRefs([VALID_REFS[1], VALID_REFS[0], VALID_REFS[1], VALID_REFS[4]]);
    expect(deduped).toEqual({ ok: true, value: [VALID_REFS[1], VALID_REFS[0], VALID_REFS[4]] });

    const sixteenDuplicates = Array.from({ length: 16 }, () => VALID_REFS[0]);
    expect(validateExplicitContextRefs(sixteenDuplicates)).toEqual({ ok: true, value: [VALID_REFS[0]] });

    // 17 explicit items MUST fail closed BEFORE deduplication even when all 17 are identical.
    const seventeenDuplicates = Array.from({ length: 17 }, () => VALID_REFS[0]);
    expect(validateExplicitContextRefs(seventeenDuplicates, "HANDOFF_INVALID_INPUT")).toMatchObject({
      ok: false,
      error: { code: "HANDOFF_INVALID_INPUT" },
    });

    expect(validateExplicitContextRefs("not-an-array", "MEMO_INVALID_INPUT")).toMatchObject({
      ok: false,
      error: { code: "MEMO_INVALID_INPUT" },
    });
    expect(validateExplicitContextRefs([VALID_REFS[0], "bad ref"], "MEMO_INVALID_INPUT")).toMatchObject({
      ok: false,
      error: { code: "MEMO_INVALID_INPUT" },
    });
  });

  it("enforces strict distinctness on snapshot and SQLite JSON validation", () => {
    expect(validateSnapshotContextRefs([VALID_REFS[0], VALID_REFS[1]])).toEqual({
      ok: true,
      value: [VALID_REFS[0], VALID_REFS[1]],
    });
    expect(validateSnapshotContextRefs([VALID_REFS[0], VALID_REFS[0]])).toMatchObject({
      ok: false,
      error: { code: "VAULT_INTEGRITY_ERROR" },
    });
    expect(validateSnapshotContextRefs(Array.from({ length: 17 }, (_, i) => makeRef(i)))).toMatchObject({
      ok: false,
      error: { code: "VAULT_INTEGRITY_ERROR" },
    });

    const serialized = serializeContextRefsJson([VALID_REFS[0], VALID_REFS[4]]);
    expect(serialized).toEqual({ ok: true, value: `["${VALID_REFS[0]}","${VALID_REFS[4]}"]` });
    expect(parseContextRefsJson("[]")).toEqual({ ok: true, value: [] });
    if (serialized.ok) {
      expect(parseContextRefsJson(serialized.value)).toEqual({ ok: true, value: [VALID_REFS[0], VALID_REFS[4]] });
    }
    expect(parseContextRefsJson(`["${VALID_REFS[0]}","${VALID_REFS[0]}"]`)).toMatchObject({
      ok: false,
      error: { code: "STORAGE_INTEGRITY_ERROR" },
    });
    expect(parseContextRefsJson("not-json")).toMatchObject({
      ok: false,
      error: { code: "STORAGE_INTEGRITY_ERROR" },
    });
    expect(parseContextRefsJson(42)).toMatchObject({
      ok: false,
      error: { code: "STORAGE_INTEGRITY_ERROR" },
    });
  });

  it("parses ambient AQUARIUM_CONTEXT and merges explicit-first with single stderr diagnostic", () => {
    expect(parseAmbientAquariumContext(undefined)).toEqual({ refs: [], ignoredReason: null, invalidCount: 0 });
    expect(parseAmbientAquariumContext("")).toEqual({ refs: [], ignoredReason: null, invalidCount: 0 });

    // Unknown top-level keys ignored silently.
    const unknownKeys = parseAmbientAquariumContext(
      JSON.stringify({ v: 1, refs: [VALID_REFS[0]], futureFlag: true, caller: "codex" }),
    );
    expect(unknownKeys).toEqual({ refs: [VALID_REFS[0]], ignoredReason: null, invalidCount: 0 });

    // Exact 4096-byte UTF-8 payload accepted; 4097 bytes ignored before JSON.parse.
    const prefix = '{"v":1,"refs":[],"pad":"';
    const suffix = '"}';
    const exact4096 = `${prefix}${"x".repeat(4096 - prefix.length - suffix.length)}${suffix}`;
    expect(Buffer.byteLength(exact4096, "utf8")).toBe(4096);
    expect(parseAmbientAquariumContext(exact4096)).toEqual({ refs: [], ignoredReason: null, invalidCount: 0 });

    const over4096 = `${prefix}${"x".repeat(4097 - prefix.length - suffix.length)}${suffix}`;
    expect(Buffer.byteLength(over4096, "utf8")).toBe(4097);
    const overMerged = mergeContextRefs([VALID_REFS[0]], parseAmbientAquariumContext(over4096));
    expect(overMerged).toEqual({
      ok: true,
      value: {
        refs: [VALID_REFS[0]],
        warning: "sorage: warning: AQUARIUM_CONTEXT ignored (exceeds 4096 bytes)",
        invalidCount: 0,
        overflowCount: 0,
        ignoredReason: "exceeds 4096 bytes",
      },
    });

    // Invalid JSON and unpaired surrogates.
    expect(parseAmbientAquariumContext("{bad-json-secret-token")).toEqual({
      refs: [],
      ignoredReason: "invalid JSON",
      invalidCount: 0,
    });
    expect(parseAmbientAquariumContext(`{"v":1,"refs":[],"s":"\uD800"}`)).toEqual({
      refs: [],
      ignoredReason: "invalid JSON",
      invalidCount: 0,
    });

    // Version checks: strict integer 1 only.
    for (const badVersion of ['"1"', "1.5", "2", "true", "null"]) {
      const parsed = parseAmbientAquariumContext(`{"v":${badVersion},"refs":[]}`);
      expect(parsed.ignoredReason, badVersion).toBe("unsupported version");
    }

    // Structure checks: missing v, missing refs, non-array refs, non-object root.
    for (const badStructure of ["null", "[]", '"text"', "1", '{"refs":[]}', '{"v":1}', '{"v":1,"refs":"x"}']) {
      const parsed = parseAmbientAquariumContext(badStructure);
      expect(parsed.ignoredReason, badStructure).toBe("invalid structure");
    }

    // Explicit-first merge, silent deduplication, and combined single diagnostic for invalid + overflow.
    const explicit = Array.from({ length: 14 }, (_, i) => makeRef(i));
    const ambientRaw = JSON.stringify({
      v: 1,
      refs: [
        makeRef(0), // duplicate of explicit -> silent
        "bad-secret-value", // invalid #1
        makeRef(14), // fits slot 15
        makeRef(14), // duplicate of earlier ambient -> silent
        makeRef(15), // fits slot 16
        123, // invalid #2
        makeRef(16), // overflow #1
        makeRef(17), // overflow #2
      ],
    });
    const merged = mergeContextRefs(explicit, parseAmbientAquariumContext(ambientRaw));
    expect(merged.ok).toBe(true);
    if (merged.ok) {
      expect(merged.value.refs).toHaveLength(16);
      expect(merged.value.refs).toEqual([...explicit, makeRef(14), makeRef(15)]);
      expect(merged.value.invalidCount).toBe(2);
      expect(merged.value.overflowCount).toBe(2);
      expect(merged.value.warning).toBe(
        "sorage: warning: AQUARIUM_CONTEXT dropped 2 invalid and 2 overflowing reference(s)",
      );
      expect(merged.value.warning).not.toContain("bad-secret-value");
    }

    // Duplicate overflowing ambient refs after 16 slots are full increment overflowCount only once (CTX-003 / §44.3).
    const fullExplicit = Array.from({ length: 16 }, (_, i) => makeRef(i));
    const dupOverflow = mergeContextRefs(
      fullExplicit,
      parseAmbientAquariumContext(
        JSON.stringify({ v: 1, refs: [makeRef(20), makeRef(20), makeRef(21), makeRef(20), makeRef(0)] }),
      ),
    );
    expect(dupOverflow).toEqual({
      ok: true,
      value: {
        refs: fullExplicit,
        warning: "sorage: warning: AQUARIUM_CONTEXT dropped 2 reference(s) beyond the 16-reference limit",
        invalidCount: 0,
        overflowCount: 2,
        ignoredReason: null,
      },
    });

    // Silent dedup emits no warning.
    const dupOnly = mergeContextRefs(
      [makeRef(0)],
      parseAmbientAquariumContext(JSON.stringify({ v: 1, refs: [makeRef(0)] })),
    );
    expect(dupOnly).toEqual({
      ok: true,
      value: { refs: [makeRef(0)], warning: null, invalidCount: 0, overflowCount: 0, ignoredReason: null },
    });
  });
});

describe("Backup Format 6 pure snapshot validation and redaction (CTX-006)", () => {
  it("emits formatVersion 6 with exact Format 5 manifest keys and never redacts context_refs", () => {
    const data = makeV6Data();
    const redacted = redactSnapshotDataV6(data);
    expect(redacted.handoffs[0]?.senderPathSnapshot).toBeUndefined();
    expect(redacted.projects[0]?.bindings[0]?.directory).toBeUndefined();
    expect(redacted.handoffs[0]?.context_refs).toEqual([VALID_REFS[4], VALID_REFS[5]]);
    expect(redacted.memos?.[0]?.context_refs).toEqual([VALID_REFS[0], VALID_REFS[8]]);

    const built = snapshotFilesV6(redacted);
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    expect(built.value.manifest.formatVersion).toBe(6);
    expect(Object.keys(built.value.manifest).sort()).toEqual([
      "contentDigests",
      "counts",
      "formatVersion",
      "memoDigests",
    ]);
    expect(Object.keys(built.value.manifest.counts).sort()).toEqual([
      "artifacts",
      "channels",
      "events",
      "exchanges",
      "handoffs",
      "memos",
      "projects",
    ]);

    const manifestRaw = String(built.value.files.find((f) => f.path === "manifest.json")?.content);
    expect(parseVersionedSnapshotManifest(manifestRaw)).toEqual({ ok: true, value: built.value.manifest });
    expect(validateSnapshot(redacted, built.value.manifest)).toEqual({ ok: true, value: { reviewNotes: 0 } });

    // Round-trip Memo V6 shard parser.
    const memoShard = serializeMemoSnapshotV6(data.memos?.[0] as SnapshotMemoV6);
    expect(memoShard.ok).toBe(true);
    if (memoShard.ok) {
      const parsedMemo = parseMemoSnapshotV6(memoShard.value.path, memoShard.value.bytes, memoShard.value.digest);
      expect(parsedMemo.ok).toBe(true);
      if (parsedMemo.ok) {
        expect(parsedMemo.value.context_refs).toEqual([VALID_REFS[0], VALID_REFS[8]]);
      }
    }
  });

  it("rejects missing, duplicate, malformed, or >16 context_refs in Format 6 and unexpected context_refs in legacy formats", () => {
    const data = makeV6Data();
    const built = snapshotFilesV6(data);
    if (!built.ok) throw new Error(built.error.message);

    const { context_refs: _missing, ...handoffWithoutRefs } = data.handoffs[0] as SnapshotHandoffV6;
    expect(validateSnapshotHandoffV6(handoffWithoutRefs)).toMatchObject({
      ok: false,
      error: { code: "VAULT_INTEGRITY_ERROR" },
    });
    expect(
      validateSnapshotHandoffV6({
        ...(data.handoffs[0] as SnapshotHandoffV6),
        context_refs: [VALID_REFS[0], VALID_REFS[0]],
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "VAULT_INTEGRITY_ERROR" },
    });
    expect(
      validateSnapshotHandoffV6({ ...(data.handoffs[0] as SnapshotHandoffV6), context_refs: [" bad "] }),
    ).toMatchObject({
      ok: false,
      error: { code: "VAULT_INTEGRITY_ERROR" },
    });
    expect(
      validateSnapshotHandoffV6({
        ...(data.handoffs[0] as SnapshotHandoffV6),
        context_refs: Array.from({ length: 17 }, (_, i) => makeRef(i)),
      }),
    ).toMatchObject({
      ok: false,
      error: { code: "VAULT_INTEGRITY_ERROR" },
    });

    // Format 6 Memo missing or duplicate context_refs fails closed.
    expect(
      serializeMemoSnapshotV6({ ...(data.memos?.[0] as SnapshotMemoV6), context_refs: [VALID_REFS[0], VALID_REFS[0]] }),
    ).toMatchObject({
      ok: false,
      error: { code: "VAULT_INTEGRITY_ERROR" },
    });

    // Format 1 legacy Handoff carrying unexpected context_refs fails closed.
    const legacyV1Handoff = {
      id: HANDOFF_ID,
      dispatchGroupId: null,
      supersedesHandoffId: null,
      title: "Legacy",
      senderKind: "user",
      senderProjectId: null,
      senderWorkspaceKey: null,
      recipientProjectId: PROJECT_ID,
      currentArtifactId: null,
      revision: 1,
      rowVersion: 1,
      reviewState: "accepted",
      acceptedRevision: 1,
      acceptedAt: TIME,
      declinedAt: null,
      declineReason: null,
      withdrawnAt: null,
      consecutiveNoChangeResolutions: 0,
      firstFetchedAt: null,
      reviewEngagedAt: null,
      pinned: false,
      archivedAt: null,
      deletedAt: TIME,
      createdAt: TIME,
      updatedAt: TIME,
      artifact: null,
      reviewNote: null,
      deletionRequests: [],
      context_refs: [],
    };
    expect(
      validateSnapshot(
        { projects: data.projects, handoffs: [legacyV1Handoff], events: [] },
        { formatVersion: 1, counts: { projects: 1, handoffs: 1, events: 0, artifacts: 0 } },
      ),
    ).toMatchObject({
      ok: false,
      error: { code: "VAULT_INTEGRITY_ERROR" },
    });

    // Format 8 manifest fails closed as VAULT_SCHEMA_UNSUPPORTED (Format 7 is supported in M15).
    const supportedV7 = canonicalJson({ ...built.value.manifest, formatVersion: 7 });
    expect(parseVersionedSnapshotManifest(supportedV7)).toMatchObject({ ok: true, value: { formatVersion: 7 } });
    const futureManifest = canonicalJson({ ...built.value.manifest, formatVersion: 8 });
    expect(parseVersionedSnapshotManifest(futureManifest)).toMatchObject({
      ok: false,
      error: { code: "VAULT_SCHEMA_UNSUPPORTED" },
    });
  });
});
