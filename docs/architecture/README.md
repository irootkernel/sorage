# Domain and Architecture

## 1. Canonical terms

| Term | Definition |
|---|---|
| Installation | One Sorage setup for one operating-system user and one Sorage home directory |
| Vault | Configured directory storing current managed Artifacts and Git backup snapshots |
| Project | Stable logical participant registered in Sorage |
| Project Memo | M7 project-scoped reminder with open/done/dismissed state, independent of Handoff delivery and acceptance |
| Project Binding | Normalized directory mapping a Project to this Installation |
| Binding Kind | Whether a Project Binding matches a git repository through its git common directory or a plain directory |
| Unbound Project | Active Project with zero Project Bindings; a derived condition, not a status value |
| Workspace | Current directory context used by a CLI actor |
| Unregistered Workspace | Workspace not matched to a Project Binding |
| Handoff | One sender-to-one-recipient document delivery and review lifecycle |
| Dispatch Group | Correlation UUID shared by Handoffs created from one multi-recipient send |
| Artifact | The one current managed document attached to a Handoff; its accepted bytes are stored either as a Vault file or, from M9, inline in the database content records |
| Materialization | Making the current body available; inline content is complete at commit and a readable fetch path is derived lazily, while a Vault file becomes available after activation |
| Revision | Counter beginning at 1 and increasing only when Artifact content changes |
| Row Version | Counter increasing on every Handoff mutation for optimistic concurrency |
| Review Note | The one current recipient-authored or User-authored feedback item for a Handoff |
| Accepted | Terminal state recording that the recipient accepted one exact Revision |
| Declined | Terminal state recording that the recipient rejected the Handoff with a reason |
| Withdrawn | Terminal state recording that the sender cancelled a Handoff that was never fetched |
| Terminal state | Review state that accepts no further content mutation: `accepted`, `declined`, or `withdrawn` |
| Intent | Committed row describing a filesystem operation the Installation still owes, stored in `pending_fs_ops` |
| Provenance | Recorded origin of an operation, derived from working directory or an explicit override, not an authorization boundary |
| Tombstone | Minimal retained metadata after approved deletion; always terminal, because approval requires a terminal state |
| Snapshot | Git-backup representation of current metadata, not the operational database |

## 2. Actor types

```text
registered_project
unregistered_workspace
user
system
```

Actor resolution is **provenance**, not authorization. It records where an operation came from so the event ledger and the next-actor derivation stay meaningful. It does not isolate one AI session from another.

### 2.1 Registered Project actor

Resolved from the current working directory by the longest matching Project Binding.

When the working directory is inside a git working tree, resolution compares against the git common directory produced by `git rev-parse --path-format=absolute --git-common-dir`, so every worktree of a registered repository resolves to the same Project (PRJ-017).

`--as <project-slug>` overrides directory-based resolution for a registered Project. The Project MUST exist and MUST have at least one binding on this Installation; the resolved `senderKind` remains `registered_project` (PRJ-018).

### 2.2 Unregistered Workspace actor

Created when no binding matches and policy permits unregistered senders.

```text
workspaceKey = SHA-256(installationId + "\n" + normalizedWorkspacePath)
```

The raw path may be retained locally for usability. The workspace key is the stable identity, and `installationId` is preserved across restore so the key remains reproducible.

Sending as an unregistered Workspace fails with `SENDER_IDENTITY_DOWNGRADE`, unless `--allow-unregistered` is supplied, whenever the working directory sits in the neighbourhood of a binding; section 22.3 defines the two cases exactly (PRJ-019).

### 2.3 User actor

The local human administrator, operating through the Web UI or through a CLI command invoked with `--as-user`.

`--as-user` selects User-admin context explicitly and records `actorKind = user` on every resulting event (CLI-019). A User-admin command invoked without it returns `USER_CONTEXT_REQUIRED`.

> User-admin rows express workflow intent; any process that can read the API token or run the CLI as this OS user can assert User context (see `SEC-013` in [../specs/required-specification.md](../specs/required-specification.md)).

### 2.4 System actor

The daemon, backup scheduler, migration runner, intent drainer, and garbage collector.

## 3. Core entities

### 3.1 Project

```text
Project
- id: UUID
- slug: string, case-insensitive unique
- displayName: string
- description: nullable string
- status: active | archived
- createdAt: timestamp
- updatedAt: timestamp
```

An Unbound Project is an `active` Project with zero Project Bindings. It is derived from the binding count, never stored as a `status` value. An Unbound Project cannot receive new Handoffs, and both `project list` and `doctor` flag it (PRJ-022).

A slug collision under case-insensitive comparison returns `PROJECT_SLUG_CONFLICT`.

An **open Handoff** is a non-deleted Handoff in `awaiting_recipient` or `changes_requested`. Project unbind confirmation protects this set and, from M9, accepted Handoffs with recorded `not_started` or `in_progress` work, including archive, once per Handoff (PRJ-022, HPR-011). It applies to every binding removal, including the last. Accepted unrecorded legacy evidence contributes no inferred pending work; deletion removes the live contribution.

### 3.2 Project Binding

```text
ProjectBinding
- id: UUID
- projectId: UUID
- installationId: UUID
- directory: normalized real path
- bindingKind: git_repository | directory
- createdAt: timestamp
- updatedAt: timestamp
```

For `bindingKind = git_repository` the stored `directory` is the git common directory, so every worktree of that repository matches one binding. For `bindingKind = directory` the stored `directory` is the normalized real path itself.

```text
UNIQUE(installationId, directory)
```

That is the only uniqueness constraint on bindings. A Project MAY have many bindings on one Installation (PRJ-016).

A `project bind` whose directory is already bound, or whose directory lies inside an already-bound git repository, returns `BINDING_DUPLICATE`; binding an individual worktree path is that error, because worktrees already resolve through the common directory. A binding that would place the Vault inside a Project directory, or a Project directory inside the Vault, returns `VAULT_CONTAINMENT` (VLT-017).

`project rebind` updates one binding row by id under one write transaction and appends `PROJECT_BINDING_REBOUND`. It keeps Project and binding ids and never rewrites historical path snapshots or events. A same-binding normalized target produces no update or event. Derived marker changes happen after commit and remain advisory.

### 3.3 Handoff

```text
Handoff
- id: UUID
- dispatchGroupId: nullable UUID
- supersedesHandoffId: nullable UUID
- title: string
- senderKind: registered_project | unregistered_workspace | user
- senderProjectId: nullable UUID
- senderWorkspaceKey: nullable string
- senderPathSnapshot: nullable string
- recipientProjectId: UUID
- currentArtifactId: nullable UUID or legacy short Artifact identifier (section 3.4)
- revision: integer >= 1
- rowVersion: integer >= 1
- reviewState: awaiting_recipient | changes_requested | accepted | declined | withdrawn
- acceptedRevision: nullable integer
- acceptedAt: nullable timestamp
- declinedAt: nullable timestamp
- declineReason: nullable string
- withdrawnAt: nullable timestamp
- consecutiveNoChangeResolutions: integer >= 0
- firstFetchedAt: nullable timestamp
- reviewEngagedAt: nullable timestamp
- readStatus: unrecorded | unconfirmed | read
- readRevision: nullable integer
- revisionReadAt: nullable timestamp
- processingStatus: unrecorded | not_started | in_progress | completed
- processingStartedAt: nullable timestamp
- processingCompletedAt: nullable timestamp
- pinned: boolean
- archivedAt: nullable timestamp
- deletedAt: nullable timestamp
- createdAt: timestamp
- updatedAt: timestamp
```

`currentArtifactId` is null only for a tombstone, that is, only when `deletedAt` is set (HND-001).

`consecutiveNoChangeResolutions` counts no-change resolutions since the last content revision and resets to 0 whenever the Artifact content changes.

`reviewEngagedAt` is set by the first recipient comment or processing transition, including legacy `review set`, and is never cleared by request withdrawal, resolution or administrative removal. Together with `firstFetchedAt` it records that the recipient has engaged, which is what makes `withdraw` unavailable.

`supersedesHandoffId` is validated at creation (HND-018): the target MUST exist, otherwise `HANDOFF_NOT_FOUND`, and MUST be in a terminal state, otherwise `HANDOFF_NOT_TERMINAL`. The target need not share the recipient, a tombstone may be superseded, and every Handoff of one fan-out may reference the same predecessor.

### 3.4 Artifact

```text
Artifact
- id: UUID or legacy short Artifact identifier
- handoffId: UUID
- contentRecordId: private immutable content-record UUID
- originalName: string
- storedName: string
- mimeType: string
- importedFromPath: nullable string
- createdAt: timestamp
```

A legacy short Artifact identifier is exactly `a` followed by eight lowercase hexadecimal characters, for example `a1b2c3d4e`. The pre-M9 `revise` producer generated this form; existing Artifact IDs and their `currentArtifactId` references remain valid and MUST be preserved. Every new Artifact uses a UUID, including new revisions. [ADR-0031](../architecture-decision-records/README.md#adr-0031-legacy-short-artifact-identifiers-and-format-3-acceptance) records this compatibility boundary; other UUID-typed fields retain their existing rules.

This is the normalized persistence model. The referenced record owns the mutually exclusive inline text or managed storage key, byte size, SHA-256 and materialization flag defined in [section 27](#27-m9-shared-content-and-channel-extension) and [interface section 38.1](../specs/interfaces-and-operations.md#381-shared-content-store). Public Artifact summaries project those values without exposing `contentRecordId`: `storageKey` is always present and is `string | null`, null exactly for inline content. [Interface section 38.8](../specs/interfaces-and-operations.md#388-public-contract-classification-and-format-3-serialization) owns this breaking data-DTO change and its unchanged envelope decision.

For a file-backed Artifact, `storageKey` is the sole location authority inside the Vault; never reconstruct a path from other fields (VLT-020). Its `artifacts/<handoff-id>/<artifact-id>/<stored-name>` slot keeps each Revision independent. Inline content has no Vault key: the shared body port resolves the Artifact's record, and `fetch` derives a read-only checksum-addressed local file under the home state tree (SHR-006). Cache absence or repair does not change the authoritative body.

An inline record is materialized in the accepting transaction, even before a fetch-cache file exists. A file record is unmaterialized until activation confirms its managed file; body acquisition then returns `ARTIFACT_MATERIALIZING`, while metadata reads retain the real unmaterialized summary. A living Handoff's missing Artifact, wrong Artifact owner or missing record produces the private integrity marker, resolved after authorization and visible-page selection as `ARTIFACT_CORRUPTED`, without projecting another Handoff's body (HND-020, SHR-004, SHR-014).

Only `currentArtifactId` is live. A superseded Artifact row leaves in the revision transaction; the retired content record is removed only after the same-transaction reference proof permits it. File-backed retirement additionally commits its real `unlink` Intent; inline retirement creates no file intent or physical event. Garbage collection preserves live, pending and retained-response references under [interface section 38.1](../specs/interfaces-and-operations.md#381-shared-content-store).

### 3.5 Recipient comment and legacy Review Note

```text
RecipientComment
- handoffId: UUID, unique
- purpose: general | change_request
- active: boolean
- authorKind: registered_project | user
- authorProjectId: nullable UUID
- targetRevision: integer
- body: string
- createdAt: timestamp
- updatedAt: timestamp
```

`authorProjectId` is null when `authorKind = user`, so a User-authored proxy comment remains representable without inventing a Project identity. The same unique `review_notes` persistence slot carries the comment; a legacy Review Note is only the active change-request projection. General or inactive retained comments remain available through the comment resource, not through `hasReviewNote` or `review show`. Section 28 and interface section 40 own the M9 transition and serialization rules.

### 3.6 Deletion Request

```text
DeletionRequest
- id: UUID
- handoffId: UUID
- requestedByKind: actor type
- requestedById: nullable UUID or workspace key
- reason: nullable string
- status: pending | approved | rejected
- requestedAt: timestamp
- resolvedAt: nullable timestamp
- resolvedByUser: nullable string
- resolutionNote: nullable string
```

At most one pending Deletion Request may exist per Handoff.

### 3.7 Event

```text
Event
- id: UUID
- handoffId: nullable UUID
- eventType: string
- actorKind: actor type
- actorId: nullable string
- rowVersion: nullable integer
- metadataJson: JSON
- createdAt: timestamp
```

Events contain metadata, identifiers, hashes, and transitions. They do not contain historical Artifact bytes.

### 3.8 Pending Filesystem Operation

```text
PendingFsOp
- id: UUID
- op: activate | unlink
- fromPath: nullable string
- toPath: string
- artifactId: nullable UUID
- createdAt: timestamp
- attempts: integer
```

A row in `pending_fs_ops` is a committed Intent. Its presence means the database already believes the effect will happen, so operational processes are obliged to complete it before doing anything else. The M8 inspection paths explicitly do not execute it; see [section 26](#26-m8-inspection-and-send-recovery-boundaries).

### 3.9 Idempotency Key

```text
IdempotencyKey
- key: string
- scope: operation name
- requestHash: string
- responseJson: JSON
- createdAt: timestamp
- expiresAt: timestamp, createdAt plus 24 hours
```

Handoff and Backup share the Core SQLite receipt authority across CLI and HTTP. A matching key, scope and semantic request hash returns the committed outcome, and a different hash returns `IDEMPOTENCY_CONFLICT`. HTTP wraps the outcome with `replayed: true` and a fresh request envelope. Replay detection precedes Row Version evaluation (API-012). Memo uses a separate normalized receipt namespace and its original execute and non-executing replay-only policies.

## 4. Review state machine

### 4.1 Diagram

```mermaid
stateDiagram-v2
    [*] --> awaiting_recipient: create, Revision 1
    awaiting_recipient --> changes_requested: recipient sets Review Note
    awaiting_recipient --> awaiting_recipient: sender revises with changed content, Revision +1
    awaiting_recipient --> accepted: recipient accepts this exact Revision
    awaiting_recipient --> declined: recipient declines with a reason
    awaiting_recipient --> withdrawn: sender withdraws, firstFetchedAt is null
    changes_requested --> changes_requested: recipient updates its Review Note
    changes_requested --> awaiting_recipient: recipient withdraws its Review Note
    changes_requested --> awaiting_recipient: sender revises with changed content, request resolved, Revision +1
    changes_requested --> awaiting_recipient: sender no-change resolution with a reason
    changes_requested --> awaiting_recipient: User removes the Review Note, audited
    changes_requested --> declined: recipient declines with a reason
    accepted --> [*]
    declined --> [*]
    withdrawn --> [*]
```

There are five review states and three terminal states. `accepted`, `declined`, and `withdrawn` are terminal for content; a later change uses a new Handoff, normally with `supersedesHandoffId`.

### 4.2 Transition table

| From | Operation | Actor | Guard | To | Revision effect | Row Version effect | Events emitted |
|---|---|---|---|---|---|---|---|
| none | `send` | Sender Project, Workspace, or User | Recipient active and bound; source staged and verified; any `--supersedes` target exists and is terminal | `awaiting_recipient` | set to 1 | set to 1 | `HANDOFF_CREATED`, then `ARTIFACT_ACTIVATED` on completion |
| `awaiting_recipient` | `review set` | Recipient or User | Explicit target Revision and Row Version match; sender may never author a Note | `changes_requested` | unchanged | +1 | `REVIEW_NOTE_CREATED` |
| `changes_requested` | `review set` | Recipient or User | Explicit target Revision and Row Version match | `changes_requested` | unchanged | +1 | `REVIEW_NOTE_UPDATED` |
| `changes_requested` | `review withdraw` | Recipient | A Review Note exists on the recipient's inbox Handoff, whichever actor authored it | `awaiting_recipient` | unchanged | +1 | `REVIEW_NOTE_WITHDRAWN` |
| Any non-terminal | `review remove --as-user --confirm` | User | A current comment exists; observed Row Version matches; action is audited | `awaiting_recipient` for an active request, otherwise unchanged | unchanged | +1 | `REVIEW_NOTE_REMOVED` |
| `awaiting_recipient` | `revise --file` | Sender or User | New SHA-256 differs, else `NO_CONTENT_CHANGE` | `awaiting_recipient` | +1 | +1 | `HANDOFF_REVISED`, `ARTIFACT_ACTIVATED`, `ARTIFACT_UNLINKED` |
| `changes_requested` | `revise --file` | Sender or User | New SHA-256 differs; request activity ends in the same transaction, comment text/target retained; counter resets to 0 | `awaiting_recipient` | +1 | +1 | `HANDOFF_REVISED`, `REVIEW_NOTE_RESOLVED`, `ARTIFACT_ACTIVATED`, `ARTIFACT_UNLINKED` |
| `changes_requested` | `revise --no-change --reason` | Sender or User | `consecutiveNoChangeResolutions` is 0, else `NO_CHANGE_LIMIT`; reason non-empty | `awaiting_recipient` | unchanged | +1 | `HANDOFF_NO_CHANGE_RESOLVED`, `REVIEW_NOTE_RESOLVED` |
| `awaiting_recipient` | `revise --no-change --reason` | Sender or User | Rejected with `NO_REVIEW_NOTE`; there is no Note to resolve | unchanged | unchanged | unchanged | none |
| `awaiting_recipient` | `accept --expected-revision --expected-row-version` | Recipient or User | No active change request, else `REVIEW_NOTE_PRESENT`; the current Artifact has `materialized = 1`, else `ARTIFACT_MATERIALIZING`; both expected values match | `accepted` | unchanged | +1 | `HANDOFF_ACCEPTED` |
| `awaiting_recipient` | `decline --reason --expected-row-version` | Recipient or User | Reason non-empty; expected Row Version matches | `declined` | unchanged | +1 | `HANDOFF_DECLINED` |
| `changes_requested` | `decline --reason --expected-row-version` | Recipient or User | Reason non-empty; expected Row Version matches | `declined` | unchanged | +1 | `HANDOFF_DECLINED` |
| `awaiting_recipient` | `withdraw` | Sender or User | `firstFetchedAt` is null and `reviewEngagedAt` is null, else `HANDOFF_ALREADY_FETCHED` | `withdrawn` | unchanged | +1 | `HANDOFF_WITHDRAWN` |
| `changes_requested` | `withdraw` | Sender or User | Rejected with `REVIEW_NOTE_PRESENT` | unchanged | unchanged | unchanged | none |
| Any except a tombstone | `get`, `inbox`, `outbox` | Sender, Recipient, or User | Participant only; a non-participant read returns `HANDOFF_NOT_FOUND` | unchanged | unchanged | unchanged | none; `firstFetchedAt` is never set by a read of metadata |
| Any except a tombstone | `fetch`, `GET /api/v1/handoffs/{id}/artifact/content` | Sender, Recipient, or User | Participant only; the current Artifact has `materialized = 1`, else `ARTIFACT_MATERIALIZING` | unchanged | unchanged | unchanged | historical `ARTIFACT_FETCHED_FIRST_TIME` once plus M9 `HANDOFF_REVISION_READ` when delivered current-Revision evidence first settles; Row Version unchanged; sender fetch records neither |
| Any, terminal included | `pin`, `unpin` | User | `--as-user` | unchanged | unchanged | +1 | `HANDOFF_PINNED`, `HANDOFF_UNPINNED` |
| Terminal only | `archive` | User | `--as-user`; a non-terminal Handoff returns `HANDOFF_ARCHIVE_INVALID` | unchanged | unchanged | +1 | `HANDOFF_ARCHIVED` |
| Terminal and archived | `unarchive` | User | `--as-user`; `archivedAt` is set, else `HANDOFF_NOT_ARCHIVED` | unchanged | unchanged | +1 | `HANDOFF_UNARCHIVED` |
| Any except a tombstone | `delete request` | Sender, Recipient, or User | No request is already pending, else `DELETION_ALREADY_REQUESTED` | unchanged | unchanged | +1 | `DELETION_REQUESTED` |
| Terminal, request pending | `delete approve --as-user --confirm` | User | Review state is terminal, else `HANDOFF_NOT_TERMINAL`; `--confirm-pinned <id>` additionally required when pinned, else `PINNED_DELETE_CONFIRMATION` | unchanged; `deletedAt` set, tombstone | unchanged | +1 | `DELETION_APPROVED`, then `ARTIFACT_UNLINKED` |
| Request pending | `delete reject --as-user` | User | A request is pending | unchanged | unchanged | +1 | `DELETION_REJECTED` |
| Terminal | `revise`, `review set`, `review withdraw`, `review remove`, `accept`, `decline`, `withdraw` | Any | Rejected with `HANDOFF_TERMINAL` | unchanged | unchanged | unchanged | none |
| Tombstone | `fetch`, `revise`, `review set`, `review withdraw`, `review remove`, `accept`, `decline`, `withdraw`, `delete request` | Any | Rejected with `HANDOFF_DELETED` | unchanged | unchanged | unchanged | none |
| Tombstone | `get`, `inbox`, `outbox`, `pin`, `unpin`, `archive`, `unarchive` | Sender, Recipient, or User for the reads; User for the rest | Allowed; every tombstone is terminal, so `archive` is always valid | unchanged | unchanged | unchanged for the reads, +1 for `pin`, `unpin`, `archive`, `unarchive` | `HANDOFF_PINNED`, `HANDOFF_UNPINNED`, `HANDOFF_ARCHIVED`, `HANDOFF_UNARCHIVED` |

The table has 25 rows. Every review-state transition of the state machine appears in it, and every remaining state and operation pair, including every operation on a tombstone, appears as an explicit rejection row naming its error code. Any pair that is not listed is undefined and MUST be rejected.

## 5. Orthogonal lifecycle fields

| Field | Owner | Meaning |
|---|---|---|
| `pinned` | Handoff | User marks the Handoff for long-term retention, independent of review state |
| `archivedAt` | Handoff | Terminal Handoff is hidden from the default operational list; reversible with `unarchive` |
| `deletedAt` | Handoff | Tombstone marker; content was deleted and only minimal metadata remains |
| Pending Deletion Request | DeletionRequest | Pending User decision, independent of review state |
| `firstFetchedAt` | Handoff | Timestamp of the first `fetch` or artifact-content read by the recipient Project or the User; a sender read never sets it, so null means the recipient has never pulled the bytes |
| `reviewEngagedAt` | Handoff | Timestamp of the first recipient comment or processing action, including review set; never cleared, so withdrawn or removed feedback still counts as engagement |
| `materialized` | Artifact content record, projected in its summary | Inline content is complete at commit; a file becomes available after activation, and false prevents body acquisition with `ARTIFACT_MATERIALIZING` |

These fields are not folded into one large state enum. `firstFetchedAt` and `reviewEngagedAt` are exposed in public Handoff representations (HND-024) because together they are the guard for `withdraw`, and neither increments Row Version when it is set.

Operations that remain allowed in a terminal state, each incrementing Row Version: `pin`, `unpin`, `archive`, `unarchive`, `delete request`, `delete approve`, `delete reject` (LIFE-017).

Operations rejected in a terminal state with `HANDOFF_TERMINAL`: `revise`, `review set`, `review withdraw`, `review remove`, `accept`, `decline`, `withdraw`.

Terminal review immutability covers Artifact content and Revision. M9 permits general recipient reporting under section 28 without reopening review; retention and approved deletion remain available (LIFE-005).

Deletion approval requires a terminal review state, so **every tombstone is terminal** (LIFE-018). A tombstone is therefore a strictly narrower condition than a terminal state, and it carries its own rejection list.

Operations rejected on a tombstone with `HANDOFF_DELETED`: `fetch`, `revise`, `review set`, `review withdraw`, `review remove`, `accept`, `decline`, `withdraw`, `delete request`.

Operations that remain allowed on a tombstone: `get`, listing through `inbox` and `outbox`, `pin`, `unpin`, `archive`, and `unarchive`. Listings include tombstones only with `--include-deleted`.

## 6. Next actor derivation

| Condition | Next actor |
|---|---|
| `awaiting_recipient` | Recipient Project |
| `changes_requested` | Sender identity |
| `accepted` | None |
| `declined` | None |
| `withdrawn` | None |
| `deletedAt` set, tombstone | None |
| Pending deletion request | User, in addition to the review next actor |
| Integrity or configuration failure | User |

The protocol SHOULD expose `reviewNextActor` and `administrativeNextActor` separately.

## 7. Permission matrix

| Operation | Sender | Recipient | User |
|---|---:|---:|---:|
| Create Handoff | Yes | Yes, when acting as sender | Yes |
| Read Handoff | Own outbox | Own inbox | Yes |
| Materialize current Artifact | Own outbox | Own inbox | Yes |
| Create or update Review Note | No | Yes | Yes |
| Withdraw own Review Note | No | Yes | No; the User removes a Note only through the audited administrative removal (REV-016) |
| Remove Review Note administratively | No | No | Yes, `--as-user`, audited |
| Revise Artifact | Yes | No | Yes |
| No-change resolution | Yes | No | Yes |
| Accept | No | Yes | Yes |
| Decline | No | Yes | Yes |
| Withdraw Handoff | Yes | No | Yes |
| Pin or unpin | No | No | Yes, `--as-user` |
| Archive | No | No | Yes, `--as-user` |
| Unarchive | No | No | Yes, `--as-user` |
| Request deletion | Yes | Yes | Yes |
| Approve or reject deletion | No | No | Yes, `--as-user` |
| Reopen a terminal Handoff | No | No | Not supported |

> User-admin rows express workflow intent; any process that can read the API token or run the CLI as this OS user can assert User context (see `SEC-013` in [../specs/required-specification.md](../specs/required-specification.md)).

The User may act as an administrative proxy, but the event MUST record `user`, not the Project.

From M11 (HND-027, `ADR-0038`), fresh Handoff creation forbids a resolved registered sender Project from sending to itself (`senderProjectId === recipientProjectId`), failing all-or-nothing with `HANDOFF_INVALID_INPUT` before staging or persistence across single and fan-out sends. Read, revision, terminal, retention and reporting use cases (`handoff-read.ts`, `revision-commands.ts`, `terminal-commands.ts`, `retention-commands.ts`, `reporting-commands.ts`) share one unified Handoff role-resolution helper that resolves workspace identity once, preserves `PRJ-020` inherited-workspace sender authority, and uses deterministic `recipient`-over-`sender` fallback for any pre-M11 self-handoff rows retained in upgraded v0.1.5 databases or Format 1–5 restores.

### 7.1 Administrative operations

Installation-scoped operations are not Handoff mutations, so the Sender and Recipient columns do not apply; the table states whether User-admin context (`--as-user`, CLI-019) is required. The resolved provenance actor, or `user`, is recorded in the event ledger either way.

| Operation | Context required | Notes |
|---|---|---|
| Configuration write, `config set` and `config edit` | User, `--as-user` | Serialized by `config.lock`; the daemon is the authority while running (CFG-019) |
| Configuration read, `config show` and `config validate` | Any actor | Read-only |
| Vault status and verify, `vault status` and `vault verify` | Any actor | Read-only checks |
| Vault move, `vault move` | User, `--as-user` | Serialized by `vault-move.lock`; other processes receive `SERVICE_PAUSED` (RUN-014) |
| Backup run, status, and verify | Any actor | `backup run` is serialized by `backup.lock`; a concurrent run returns `BACKUP_IN_PROGRESS` |
| Backup enable, disable, enable-push, and disable-push | User, `--as-user` | Writes configuration, so it follows the configuration write rules |
| Backup restore, `backup restore --as-user --confirm` | User, `--as-user` | Bootstrap-only against an empty database (`RESTORE_TARGET_NOT_EMPTY` otherwise); the daemon must be idle; `--dry-run` needs no `--confirm` |
| Daemon lifecycle, `daemon start`, `stop`, `restart`, `status`, and `web` | Any actor | Process control only; no Handoff is mutated |
| Token rotation, `token rotate` | User, `--as-user` | Invalidates browser sessions (SEC-020) |
| Uninstall, `uninstall` | User, `--as-user --confirm` | Never deletes the Vault (INIT-016) |
| Project add, bind, unbind, rename, list, show, and resolve | Any actor | Unbinding a Project with open review or accepted known unfinished work requires `--confirm` (PRJ-022, HPR-011) |
| Project rebind | User, implicit | Atomically replaces one binding; historical paths remain unchanged (PRJ-024) |
| Project archive and unarchive | User, implicit | Existing Handoffs remain operable; new Project sends and receipts fail (PRJ-023) |

A User-admin operation invoked without `--as-user` returns `USER_CONTEXT_REQUIRED` (CLI-019). The honesty clause above applies to this block unchanged: `--as-user` expresses workflow intent, not an operating-system boundary.

## 8. Multi-recipient fan-out

Input:

```text
sender: Project A
recipients: Project B, Project C, Project D
source: contract.md
```

Output:

```text
Dispatch Group G
- Handoff HB -> Project B
- Handoff HC -> Project C
- Handoff HD -> Project D
```

Invariants:

- Each Handoff has a unique UUID.
- Each Handoff has its own Artifact and independent immutable content record; file-backed copies also have independent `storageKey` slots.
- Initial hashes may match.
- Revisions diverge independently.
- Review Notes diverge independently.
- Acceptance, decline, withdrawal, pinning, archiving, and deletion diverge independently.
- Creation is all-or-nothing.
- Dispatch Group is correlation metadata only.

All-or-nothing creation is a database property. Every Handoff, Artifact and content record, its domain event and any keyed response, and the activation intents for file-backed copies commit together. Inline copies are complete at that commit and create no physical event. A crash between file renames cannot create a partial Dispatch Group; its remaining file activations converge through the drain.

## 9. Revision semantics

- Revision starts at 1.
- Revision increases only when the current Artifact SHA-256 changes.
- Review Note creation, update, withdrawal, and administrative removal do not increase Revision.
- A no-change resolution does not increase Revision; it deactivates the change request and returns the Handoff to `awaiting_recipient`, while retaining the recipient comment text and purpose. The legacy Review Note projection then becomes null; [interface section 40](../specs/interfaces-and-operations.md#40-handoff-processing-and-recipient-comment-milestone-m9) owns the current comment contract.
- Pin, unpin, archive, unarchive, deletion request, fetch, and configuration do not increase Revision.
- `consecutiveNoChangeResolutions` resets to 0 on every content revision.
- Row Version increases exactly once for every successful Handoff mutation, including Note withdrawal, administrative Note removal, no-change resolution, pin, unpin, archive, unarchive, and deletion decisions.
- Reads, `fetch`, the Web artifact-content endpoint, and the events they emit never increment Row Version (HND-025). Recording `firstFetchedAt` is part of that read path and is likewise not a Row Version bump.
- Only `fetch` and the Web artifact-content endpoint set `firstFetchedAt` and emit `ARTIFACT_FETCHED_FIRST_TIME`, only on the first such read, and only when the actor is the recipient Project or the User; the sender reading its own Handoff sets nothing, because the field exists to record recipient engagement (HND-012). There is no later sampling. `get`, the Web detail screen, and listings are metadata reads that set nothing and emit nothing (HND-012).
- `--expected-row-version` is the value the client currently holds, not the value it expects afterwards (HND-025). A client that sent a Handoff and observed Row Version 1 passes `1` to its next mutation.
- `--expected-row-version` is mandatory for `accept` and `decline` and, from M9, for every fresh legacy/new writer named in [interface section 40.3](../specs/interfaces-and-operations.md#403-caller-observation-replay-and-input-validation). Operations outside that matrix retain their existing optional guards, enforced whenever supplied. Receipt-bearing `revise` and deletion approval keep syntactically optional observations to admit a matching historical successful receipt, but a receipt miss cannot perform a fresh mutation without the caller's required observations (HND-014, HPR-008, HPR-009).
- A stale Row Version produces `ROW_VERSION_CONFLICT`; a stale target Revision produces `REVISION_CONFLICT`.
- Same-content revise produces `NO_CONTENT_CHANGE` unless the sender explicitly uses `revise --no-change --reason`, which is valid only in `changes_requested` and returns `NO_REVIEW_NOTE` anywhere else.
- Sorage never continues a Revision series across Handoffs. Work that continues after a terminal state starts a new Handoff carrying `--supersedes <id>`, whose target MUST exist (`HANDOFF_NOT_FOUND`) and MUST be terminal (`HANDOFF_NOT_TERMINAL`); the target may be a tombstone, need not share the recipient, and may be referenced by every Handoff of one fan-out (HND-018).

## 10. Review Note semantics

- Maximum cardinality is one per Handoff.
- It belongs to one exact target Revision, and creation or update against a stale target Revision fails.
- `authorKind` records whether the recipient Project or the User wrote it; `authorProjectId` is null for a User-authored Note.
- The sender MUST NOT author a Review Note on its own Handoff.
- `sorage get` exposes `hasReviewNote` and never the Note body. From milestone M4 the active Note is read through `sorage review show`, which calls the same use case as `GET /api/v1/handoffs/{id}/review-note` and records nothing (CLI-022, ADR-0024).
- From milestone M4 the bounded metadata timeline is read through `sorage events`, which calls the same use case as `GET /api/v1/handoffs/{id}/events`, includes tombstones, and never carries Artifact bytes (CLI-023, HND-017).
- The recipient may update the body while the state remains `changes_requested`.
- The recipient may withdraw the current Note whichever actor authored it, which returns the Handoff to `awaiting_recipient` with the Revision unchanged and emits `REVIEW_NOTE_WITHDRAWN` (REV-016); the User removes a Note only through `review remove --as-user` (REV-015).
- The sender cannot remove comment text. Changed-content revision or one bounded no-change resolution ends an active request in the same transaction; M9 retains the comment body, original purpose and target Revision.
- Whenever a sender operation resolves an active request, `REVIEW_NOTE_RESOLVED` is appended in the same transaction as `HANDOFF_REVISED` or `HANDOFF_NO_CHANGE_RESOLVED`. The three request-resolution/removal events are distinct by actor: `REVIEW_NOTE_RESOLVED` is the sender, `REVIEW_NOTE_WITHDRAWN` is the recipient, and `REVIEW_NOTE_REMOVED` is the User.
- A no-change resolution requires a reason, removes the Note, keeps the Revision, and emits `HANDOFF_NO_CHANGE_RESOLVED` (REV-017). It is valid only in `changes_requested`; elsewhere it returns `NO_REVIEW_NOTE`.
- No-change resolution is bounded: it is allowed only while `consecutiveNoChangeResolutions` is 0, so two consecutive no-change resolutions are impossible and the second attempt returns `NO_CHANGE_LIMIT`. The next resolution after one no-change resolution MUST change content.
- The User may remove any current comment from a non-terminal Handoff through `review remove --as-user --confirm` with current Row Version; it is audited as `REVIEW_NOTE_REMOVED`, returns an active request to `awaiting_recipient` and otherwise preserves review state (REV-015).
- Sorage does not provide native historical Review Note versions.

## 11. Accept semantics

Accept means:

> The recipient accepts this exact Revision of the Handoff.

Accept explicitly does **not** mean that any downstream action was completed. Sorage records agreement about a document, not the execution of the work the document describes.

Accept also does not mean:

- The file was opened.
- The file was downloaded.
- The Handoff is archived.
- The Handoff is pinned.
- The Handoff is deleted.

Accept records the exact Revision in `acceptedRevision` and the moment in `acceptedAt`. It fails with `REVIEW_NOTE_PRESENT` while an active change request exists, fails with `ARTIFACT_MATERIALIZING` while the current Artifact has `materialized = 0`, and requires both `--expected-revision` and `--expected-row-version`.

The two other terminal outcomes are recorded the same way. Decline records `declinedAt` and a mandatory `declineReason`. Withdraw records `withdrawnAt` and is available only while the recipient has neither fetched nor reviewed, that is while `firstFetchedAt` and `reviewEngagedAt` are both null; a fetched Handoff returns `HANDOFF_ALREADY_FETCHED` and a Handoff carrying a Note returns `REVIEW_NOTE_PRESENT`. All three are immutable in content, and all three keep retention operations and approved deletion available.

## 12. Deletion semantics

Deletion is two-phase:

1. Project, Workspace, or User creates a Deletion Request. This is allowed in any state that is not already a tombstone; a second request while one is pending returns `DELETION_ALREADY_REQUESTED`.
2. User approves or rejects it with `--as-user`. Approval requires a terminal review state, otherwise `HANDOFF_NOT_TERMINAL`; a pinned Handoff additionally requires `--confirm-pinned <id>`, otherwise `PINNED_DELETE_CONFIRMATION` (LIFE-012, LIFE-018).

Because approval is possible only from a terminal state, every tombstone is terminal, and an in-flight Handoff must first be accepted, declined, or withdrawn before its bytes can be removed.

Approval first verifies that the current Artifact exists and matches its recorded SHA-256, failing with `ARTIFACT_CORRUPTED` otherwise; one transaction then sets `deletedAt`, detaches `currentArtifactId` to null, deletes the current Review Note and Artifact row, inserts an `unlink` Intent for the Artifact path, and appends `DELETION_APPROVED` (VLT-023).

After that commit:

- The committed `unlink` Intent is executed and then cleared, emitting `ARTIFACT_UNLINKED`.
- An Intent that cannot yet be executed stays pending and is visible as cleanup pending; garbage collection never touches a path named by a pending Intent.
- A minimal Handoff tombstone remains, with `currentArtifactId` null.
- The tombstone rejects `fetch`, `revise`, `review set`, `review withdraw`, `review remove`, `accept`, `decline`, `withdraw`, and `delete request` with `HANDOFF_DELETED`, while `get`, listing, `pin`, `unpin`, `archive`, and `unarchive` stay available (LIFE-018).
- The event ledger records the approval.
- Git history is not rewritten, and deletion never claims to purge earlier commits (LIFE-015).

## 13. Architectural style

Sorage is a ports-and-adapters application whose rules live in one place and are entered by more than one process.

```mermaid
flowchart LR
    AI[AI Session or Terminal User]
    Browser[Local Browser]
    CLI[sorage CLI process]
    Daemon[Sorage daemon, M2]
    App[Application layer in core]
    DB[(SQLite)]
    Vault[(Vault)]
    Git[Git repository, M3]
    Launchd[macOS LaunchAgent, M3]

    AI --> CLI
    Browser -->|Web SPA over loopback HTTP| Daemon
    CLI -->|direct in-process call| App
    Daemon --> App
    App --> DB
    App --> Vault
    App --> Git
    Launchd --> Daemon
```

The CLI does not call the daemon for domain operations. It links the application layer and executes the use case in its own process, so milestone M1 works with no daemon installed (RUN-003). The daemon reaches the same use cases through the same application layer and adds no domain rules of its own.

RUN-001 replaces the earlier single-writer rule with explicit serialization. Correctness under several concurrent writer processes comes from three mechanisms, none of which depends on how many processes exist:

- One SQLite write transaction at a time per database, using WAL mode and an explicit `busy_timeout`, so writes queue rather than interleave.
- Row Version compare-and-set on every Handoff mutation, so a writer that acted on stale state fails loudly with `ROW_VERSION_CONFLICT` instead of overwriting.
- The committed filesystem intent log, so every filesystem effect is replayable by whichever process runs next.

Operations that cannot be expressed as one database transaction, such as a configuration write, a Vault move, or a backup run, are additionally serialized by `O_EXCL` lockfiles under `~/.sorage/run/` (see section 19).

## 14. Process responsibilities

### 14.1 CLI

- Parse commands and flags, and render human or JSON output.
- Resolve actor provenance from the working directory, `--as`, or `--as-user`.
- Drain `pending_fs_ops` at operational process start, before executing the requested command (RUN-002); M8 preflight and send replay-only bypass this step under section 26, and from EPIC-018 the covered zero-write read commands of RDR-001 bypass it as well.
- Call application use cases directly, in-process, through the same ports the daemon uses.
- Never issue raw SQL and never write managed Vault paths outside the application layer (CLI-018).
- Contact the daemon only for `web` and `daemon` commands, where `DAEMON_UNAVAILABLE` is meaningful.
- Read `~/.sorage/run/daemon.json` to discover a running daemon.

### 14.2 Daemon, milestone M2 and M3

- Serve the Web SPA and `/api/v1` on a loopback TCP interface only, and from milestone M12 ([ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12)) additionally serve `/api/v1` (excluding `local_only` operations), `/aquarium/v1/describe`, and `/aquarium/v1/operations` on an owner-only local Unix domain socket at `<SORAGE_HOME>/run/daemon.sock` under the `client` authenticated context.
- Validate the Host header against the loopback allowlist (or exact portless `localhost` on the M12 UDS listener) before routing (SEC-017), and set `Content-Security-Policy`, `X-Content-Type-Options`, and `Referrer-Policy` on every response (SEC-018).
- Authenticate every loopback request with `Authorization: Bearer`, exchange the one-time browser secret for a session token, assign the bearer-free `client` context strictly by transport on the M12 UDS listener, and use no cookies (SEC-019, SVC-003).
- Own the API token file and implement `token rotate` (SEC-020).
- Act as the only Sorage writer of `config.yaml` while running, so every CLI configuration write goes through `PUT /api/v1/config` (CFG-019).
- Run the backup scheduler on a 60-second tick and the garbage collector; it is the only process that runs scheduled jobs (RUN-002).
- Run the periodic Artifact checksum sweep, bounded to 64 MiB of reads per garbage-collection tick. No process performs a checksum sweep at start-up; exhaustive verification belongs to `doctor` and `vault verify`.
- Drain `pending_fs_ops` at start, exactly like the CLI.
- Publish `~/.sorage/run/daemon.json` and hold `daemon.lock` for its lifetime.
- Execute the same application use cases as the CLI; hold no additional domain rules.

### 14.3 Web SPA

- Present dashboard, Handoff lists, detail, Projects, backup, and settings screens.
- Upload files through streaming multipart, or from milestone M5 supply inline Markdown body text mutually exclusive with a file (WEB-019, API-013).
- Render safe previews.
- Invoke User-admin actions.
- Show configuration as a read-only YAML view (WEB-014).
- Never bypass the local API.

## 15. Repository layout

Sorage is a standalone repository. It builds, tests, and packages from its own root (NFR-013).

```text
sorage/
├── README.md
├── AGENTS.md
├── Makefile
├── package.json
├── bun.lock
├── .bun-version
├── docs/
├── skills/
│   └── use-sorage/
│       └── SKILL.md
├── packages/
│   ├── core/                     # domain, application use cases, protocol DTOs
│   └── adapters/                 # SQLite, filesystem, git, macOS, HTTP, testkit
├── apps/
│   ├── cli/
│   └── daemon/                  # headless HTTP and UDS local service
├── migrations/
└── scripts/
```

Dependency direction:

```mermaid
flowchart TD
    Apps[apps: cli, daemon]
    Adapters[adapters]
    Core[core: domain, application, protocol]

    Apps --> Adapters
    Adapters --> Core
    Apps -.->|use cases and DTOs| Core
```

Rules:

- `core` is the domain model plus the application use cases plus the versioned protocol DTOs, in one package.
- `core` MUST NOT import `adapters`, MUST NOT import `apps`, and MUST NOT import any ecosystem tool; the boundary is lint-enforced and runs inside `make test-prepare` (NFR-014).
- `adapters` implements the ports declared in `core` and depends on `core` only.
- `apps/*` import `core` application use cases and protocol DTOs and compose adapters at their entry point; they never import domain internals.
- Database rows never leave `adapters`; public responses use protocol DTOs.
- Under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) (milestone M13, [section 33](#33-m13-web-ui-retirement-extension)), the daemon is a headless local service serving `/api/v1` and `/aquarium/v1` over loopback TCP and the owner-only UDS socket with zero embedded Web assets; Gul owns the human UI over the service profile with zero build, test, or runtime dependency from Sorage.

### 15.1 Ecosystem boundary

- Aquarium, Podway, Mulgae, Gaori, and Sanho are development tooling for this repository. None of them is a source dependency of any Sorage package, at build time or at run time (GEN-009, GEN-010).
- Their use is declared in `AGENTS.md` at the repository root, which is the only place the development workflow binds to them.
- Discovery for recipient sessions ships as `skills/use-sorage/SKILL.md` inside this repository. Sorage adds no handler and requires no change to Aquarium (GEN-011).
- Interoperability with a sibling tool happens by invoking the public `sorage` CLI or the local API, never by importing Sorage packages.
- Runtime identity is independent of the tooling: `sorage`, `~/.sorage/`, `SORAGE_HOME`, and `xyz.rootkernel.sorage`.

## 16. Core application ports

```typescript
interface ProjectRepository {}
interface HandoffRepository {}
interface EventRepository {}
interface ArtifactStore {}
interface IntentLog {}
interface IdempotencyStore {}
interface ConfigStore {}
interface BackupService {}
interface VaultGitRepository {}
interface Lock {}
interface Clock {}
interface IdGenerator {}
interface ActorResolver {}
interface PlatformService {}
interface UnitOfWork {}
```

`VaultGitRepository` and `BackupService` arrive with milestone M3; `PlatformService` is defined in section 23. Interfaces are designed around application behavior, not adapter convenience.

`UnitOfWork` below is a schematic application boundary, not a required production symbol. Production uses explicit synchronous SQLite transactions, including the typed `runInTransaction` helper in `packages/adapters/src/sqlite/transaction.ts`; its work callback returns `Result<T>` rather than a promise. Suspending a transaction would let statements from another logical transaction interleave on the same connection:

```typescript
interface UnitOfWork {
  run<T>(fn: (tx: Tx) => T): T;
}
```

Transaction callbacks must not suspend, and filesystem I/O must remain outside transactions. Strict callback types, transaction/rollback tests, crash-recovery checks and independent review enforce the actual boundaries; lint does not prove either property. The obsolete literal `UnitOfWork.run` scanner is removed; no production transaction depended on it. NFR-014's actual import-direction checks remain. Staging and verification run before the transaction; renames and unlinks run after it.

Handoff Send, Read, Review, Terminal, Revision and Retention factories share one operational SQLite connection throughout each composition, including nested Project and Handoff ports. An outer factory without an injected database acquires and migrates that connection once; migration admission can still use its own short-lived inspection resources. If construction fails after acquisition, the outer factory closes its owned connection without replacing the original refusal if cleanup also fails. Successful CLI ports keep the existing process-scoped lifetime. An injected connection is borrowed: nested factories neither reopen nor migrate it and never close it, on success or failure. The daemon retains shutdown ownership, while covered-read callers retain admission and close their exact read connection in `finally`, including each inbox-wait poll. Read composition builds its Project resolver, Handoff and Review stores, timeline and required body-read ports directly, without Send's ArtifactStore, body-preparation bindings or binding-directory lookup. This changes resource composition, not transactions, replay, contention classification or post-commit warnings.

## 17. Operational storage

Sorage home:

```text
~/.sorage/
├── config.yaml
├── config.yaml.bak               # last valid copy, replaced only after full validation
├── vault/                        # default Vault, configurable
├── state/
│   ├── sorage.sqlite3            # plus -wal and -shm
│   ├── api-token                 # M2, mode 0600, at least 32 random bytes, base64url
│   ├── backups/                  # database snapshots taken with VACUUM INTO
│   └── fetch-cache/              # M9, derived read-only inline fetch files, grace swept (SHR-006)
├── logs/
│   └── sorage.log                # plus rotated files
└── run/
    ├── daemon.json               # {pid, host, port, socketPath (M12), startedAt, version, installationId}
    ├── daemon.sock               # M12, mode 0600 inside 0700 run/, owner-only UDS for client context (ADR-0042)
    ├── daemon.lock
    ├── config.lock
    ├── backup.lock
    ├── migration.lock            # legacy inspection signal; the runner does not acquire it (NFR-009)
    ├── vault-move.lock
    └── inbox-marker.lock
```

Vault:

```text
<Vault>/
├── .sorage-vault.json            # {type, schemaVersion, installationId, createdAt}
├── .gitattributes                # artifacts/** -text -diff ; content/** -text -diff (M9) ; snapshots/** text eol=lf ; snapshots/content/** -text -diff (M9, after general rule) ; .sorage-vault.json text eol=lf
├── .gitignore                    # staging/
├── artifacts/
│   └── <handoff-id>/
│       └── <artifact-id>/
│           └── <stored-name>
├── content/                      # M9, managed shared content: memo/<memo-id>/<content-id> and channel/<channel-id>/<content-id>
├── snapshots/
│   ├── projects.json
│   ├── handoffs/
│   │   └── <first-2-hex-of-id>/
│   │       └── <handoff-id>.json
│   ├── events.jsonl
│   └── manifest.json
└── staging/
```

`.gitattributes` is written at Vault initialization and checked by `backup verify`. Without it a clone with `core.autocrlf=true` rewrites text Artifact bytes and breaks their recorded SHA-256 (BKP-022).

`snapshots/handoffs/` is sharded by the first two hexadecimal characters of the Handoff UUID so a ten-thousand-Handoff Vault never puts ten thousand files in one directory.

`snapshots/events.jsonl` carries the exported event ledger, so the audit trail survives a restore (BKP-023).

`staging/` is ignored by Git and is swept only after the intent drain has finished.

## 18. Database

Operational SQLite requirements (M8 inspection instead uses the separate source-copy boundary in section 26):

- Explicit, immutable migrations tracked in `schema_migrations`
- Foreign keys enabled on every connection; the only exception is the dedicated, non-operational rebuild-migration connection of SHR-009, whose documented disable window outside any transaction is verified and restored on that connection alone
- WAL mode
- Explicit `busy_timeout`
- One write connection per process
- Prepared statements
- One transaction for every mutation, with its events appended inside the same transaction
- UTC timestamps

Tables:

```text
schema_migrations
projects
project_bindings
handoffs
artifacts
review_notes
deletion_requests
events
pending_fs_ops
idempotency_keys
backup_runs
project_memos                      # M7
content_records                    # M9, immutable shared content registry (SHR-004)
channels                           # M9, rebuilt as channels-v2 with channel_participants and channel_messages
```

`backup_runs` is the only scheduler authority; there is no separate scheduler state file.

Indexes:

- `handoffs(recipientProjectId, reviewState, updatedAt)` for inbox listing
- `handoffs(senderProjectId, reviewState, updatedAt)` for outbox listing by Project
- `handoffs(senderWorkspaceKey)` for outbox listing by Workspace
- `handoffs(dispatchGroupId)` for fan-out correlation
- `pending_fs_ops(createdAt)` for drain ordering
- `idempotency_keys(expiresAt)` for expiry sweeps
- `events(handoffId, createdAt)` for the detail timeline
- `artifacts(handoffId)` for orphan detection and garbage collection
- Schema `17 / m11-secondary-indexes-v1` (M11, `TASK-152`) appends 12 additive secondary, foreign-key and sort indexes across `content_records`, `pending_fs_ops`, `project_memos`, `handoffs`, `events`, `exchange_claims`, `exchange_notice_claims`, `exchange_materials`, `exchange_cleanup_items` and `idempotency_keys` without rebuilding tables or changing global backup format 5; see [interface section 42.2](../specs/interfaces-and-operations.md#422-schema-17--m11-secondary-indexes-v1-additive-index-inventory-task-152)

Uniqueness constraints:

- `projects.slug`, compared case-insensitively
- `project_bindings(installationId, directory)`
- `review_notes.handoffId`
- `idempotency_keys(key, scope)`

## 19. Mutation coordination

Every mutation follows the same shape:

1. Resolve actor provenance and check the permission matrix.
2. Replay the idempotency key when one was supplied, before anything else.
3. Load the current Handoff and compare the expected Row Version or ETag when supplied.
4. Stage and verify filesystem inputs, outside any transaction.
5. Run one synchronous write transaction containing the domain mutation, the Row Version compare-and-set, the Intent rows, and the event rows.
6. Execute the committed Intents after the commit returns.
7. Run one short transaction that records completion and deletes the executed Intents.
8. Leave anything still unfinished to the idempotent drain and to garbage collection.

Row Version compare-and-set is a single statement, and the driver's affected-row count is the verdict:

```sql
UPDATE handoffs SET rowVersion = rowVersion + 1 WHERE id = ? AND rowVersion = ?;
```

The application checks `changes === 1`. Any other value means another writer moved the row first, and the operation fails with `ROW_VERSION_CONFLICT` without retrying. Domain column assignments join the same statement, so the check and the write cannot separate.

Operations that span more than one transaction, or that touch files outside the intent log, take an exclusive lockfile under `~/.sorage/run/`. The complete record is written to a unique temporary file with `O_EXCL` and atomically published at the lock path with a hard link:

| Lockfile | Protects |
|---|---|
| `config.lock` | Configuration writes |
| `vault-move.lock` | Vault relocation and, once restore exists, backup restore |
| `backup.lock` | Backup runs, scheduled or manual |
| `daemon.lock` | Single daemon instance |
| `migration.lock` | Legacy inspection signal only: from the resolved NFR-009 contract the migration runner serializes on the database write transaction through `BEGIN IMMEDIATE` and the `migration_lock` table and does not acquire this file; inspection surfaces honor a live record and preserve stale evidence |
| `inbox-marker.lock` | Derived inbox marker refresh and retired binding cleanup |

Each lockfile contains `{pid, startedAt, hostname}`. A lock is stale when its `pid` is not alive; `config.lock` is additionally stale when older than 30 seconds, while `daemon.lock`, `backup.lock`, `vault-move.lock`, `migration.lock`, and `inbox-marker.lock` have no age limit because their operations may legitimately run long. A stale lock may be broken by the next process; a live lock produces a conflict, except that advisory marker work retries for up to five seconds and then warns without failing its domain command. The legacy `migration.lock` is excluded from that breaking rule: the current migrator does not acquire it, a live record from an older writer remains a meaningful owner signal, and a stale record is preserved as inspection evidence rather than deleted (NFR-009, the table row above, and interface section 36.2).

Schema migration runs at process start under the resolved NFR-009 contract: the runner serializes on the database write lock through a single `BEGIN IMMEDIATE` transaction holding the current internal `migration_lock` table, a waiter blocks on the busy timeout and then re-reads the schema history in `schema_migrations` after that serialization before applying anything, and a failure rolls back the whole migration transaction and its history (NFR-009). From EPIC-018, the covered zero-write read commands of RDR-001 are outside this startup path: they inspect the schema read-only and never migrate.

The pre-M9 wording of NFR-009 prescribed the `run/migration.lock` whole-run file lock, and that wording is history: M9 resolved the requirement itself to the transactional runner above. Inspection keeps the M8 policy for a present file — a live record is honored as an owner signal and stale evidence is preserved, and inspection neither creates nor removes the file (section 26, interface section 36.2). No current operational surface acquires or deletes the migration file; manual user recovery guidance is unchanged.

## 20. Filesystem and database atomicity

### 20.1 Why an intent log

SQLite and the filesystem do not share a transaction, so one of the two effects always lands first. Renaming before the commit lets another connection's garbage collector delete a file whose row is not yet visible. Renaming after the commit without a record leaves an unrepairable gap when the process dies in between.

Sorage closes both gaps by committing the *intention* first. A row in `pending_fs_ops` is a promise that the database has already made, and every operational process is obliged to keep it; M8 inspection paths in section 26 leave intents untouched (VLT-021).

### 20.2 Durability order

Every file-backed Artifact write uses the same order, with no step reordered or skipped (VLT-022):

```text
write -> fsync(file) -> rename -> fsync(parent directory) -> commit that marks it materialized
```

Shared routing is defined in [interface section 38.2](../specs/interfaces-and-operations.md#382-input-bounds-and-classification). Inline preparation verifies bounded exact UTF-8 bytes outside the transaction, then commits the complete content record, Artifact, Handoff change, events and optional receipt atomically with no filesystem intent. Domain transactions contain neither filesystem I/O nor `await`; derived fetch-cache creation is a later read-path operation. A mixed operation uses this inline arm and the file-backed discipline below without a partial domain commit.

### 20.3 Create and fan-out

1. Prepare all N bodies through shared routing; stage only file-backed copies under `<Vault>/staging/<uuid>`.
2. Verify every body's size and SHA-256, and `fsync` each staged file.
3. One transaction: insert all Handoff and Artifact rows and their independent content records, with file records at `materialized = 0` and inline records complete; insert activation intents only for file-backed copies, append every `HANDOFF_CREATED` and retain any keyed response; commit.
4. Rename each staged file to its `storageKey` path and `fsync` the parent directory.
5. One transaction: set `materialized = 1`, delete the executed Intents, append `ARTIFACT_ACTIVATED`; commit.

### 20.4 Revise

1. Apply the actor, state, Note and observed-version guards, verify the current body's ownership and checksum, and prepare the replacement through shared routing. Stage only a file-backed replacement. The no-change resolution also verifies the existing body before claiming success.
2. One transaction: insert a new immutable content record and a new Artifact, switch `currentArtifactId`, increment Revision, apply the Row Version compare-and-set, end any active request while retaining its comment and remove the retired Artifact, and remove the retired record only through the reference proof. Insert an `activate` Intent for a new file and an `unlink` Intent for a retired file, append `HANDOFF_REVISED` and, when an active request was resolved, `REVIEW_NOTE_RESOLVED`; commit.
3. Execute the applicable file intents, then settle them with their physical events. An inline side has no corresponding file intent or physical event; all four inline/file transitions retain the same atomic domain semantics.

Because the new Artifact has its own `artifact-id` segment, the old file is never overwritten in place, and a crash cannot destroy the previous Revision before the new one is durable (VLT-012).

### 20.5 Delete approval

Deletion requires a terminal review state. The transaction still rechecks the current state and Row Version, so a competing deletion cannot turn an earlier read into permission to delete different content.

1. Before the transaction, verify that the current Artifact exists and that its recomputed SHA-256 matches; otherwise fail with `ARTIFACT_CORRUPTED` without claiming deletion (VLT-023).
2. One transaction: set `deletedAt`, set `currentArtifactId` to null, delete any current Review Note and Artifact, and remove the unreferenced record through the same-transaction reference proof; insert an `unlink` Intent only for a real file-backed Artifact, append `DELETION_APPROVED`; commit.
3. Execute and settle any file unlink with `ARTIFACT_UNLINKED`. Inline deletion is complete with the domain commit and manufactures no key, file intent or physical event.

### 20.6 Recovery and garbage collection

At every operational process start, CLI or daemon, excluding M8 inspection paths in section 26, drain `pending_fs_ops` in `createdAt` order and idempotently:

- `activate`: validate managed paths and source/destination state before placement. A source-absent/destination-present legacy Artifact retry syncs its validated parent before completion; the common-content executor additionally verifies recorded size and SHA-256. A both-present conflict retains the evidence rather than overwriting it.
- `activate`, source and destination both missing: retain the failed intent and append the integrity-failure event. Never fabricate a replacement file.
- `unlink`: defer while an unsettled activation for the same key exists, then validate ownership and remove the managed target, syncing its parent; an already absent target can settle without inventing bytes.
- Ordinary post-commit execution and restart drain share the same settlement. The winning transaction rechecks the pending operation, key and Artifact association, and commits completion, intent removal and its success event together. Competing drains cannot duplicate success, and failed assessments retain their intent and failure accounting.

After the drain, run reference-aware record cleanup in its own fenced writer transaction, then recompute physical protection before sweeping. A missing or inconsistent live ownership link makes the proof unavailable: propagate the failure and run neither physical GC nor the fetch-cache sweep. With a valid proof:

- Sweep `staging/` by age.
- Sweep unreferenced regular files under `artifacts/` and `content/` after `gc.graceHours`; never follow linked or special managed entries.
- Preserve keys referenced by live records, pending intents or unexpired retained responses, whatever their age. Record references and physical-key references remain distinct, as [section 38.1](../specs/interfaces-and-operations.md#381-shared-content-store) specifies.
- Sweep derived fetch-cache entries under the same grace policy without removing authoritative records or bodies.

An integrity-failed Handoff behaves like a Missing Artifact: revise, accept, backup success, and deletion claims that depend on the bytes are blocked, while diagnostics and restore remain available (VLT-023).

### 20.7 Visibility while unmaterialized

Body acquisition for a present file-backed Artifact with `materialized = 0` returns `ARTIFACT_MATERIALIZING`. The caller can retry after the drain; metadata reads retain its genuine summary and administrative next actor. Missing metadata and wrong ownership instead return `ARTIFACT_CORRUPTED` after the existing actor, state, Note, observed-version and page-selection guards. Inline content is complete at commit and never waits for a fetch-cache file to become authoritative.

### 20.8 Crash points

These seven points describe physical file work. An inline-only body has no staging, rename or unlink intermediate: its accepting transaction commits the domain change, complete record, events and optional receipt together, or rolls them all back. File-backed parts of mixed work retain the following recovery obligations.

| # | Crash point | Expected recovery outcome |
|---|---|---|
| 1 | After staging, before the intent commit | No Handoff, Artifact, or Intent row exists. The staged file is unreferenced and the `staging/` sweep removes it after its age threshold. The caller saw a failure and may retry, reusing the same idempotency key. |
| 2 | After the intent commit, before the rename | Rows exist with `materialized = 0`. Reads return `ARTIFACT_MATERIALIZING`. The next drain finds the source present, renames it, and marks the Artifact materialized. |
| 3 | After the rename, before `fsync` of the parent directory | The rename may or may not have survived. The drain re-reads the filesystem: destination present means complete; source still present means rename again; both missing means integrity failure. |
| 4 | After `fsync`, before the completion commit | Files are in their final place and Intents are still pending. The drain observes destination present and source gone, sets `materialized = 1`, and deletes the Intents. |
| 5 | During fan-out, between two renames | All rows committed together, so the Dispatch Group is complete in the database. Materialized Artifacts are readable, unmaterialized ones return `ARTIFACT_MATERIALIZING`, and the drain finishes the remainder. Fan-out atomicity is unaffected. |
| 6 | After the delete commit, before the unlink | The tombstone is authoritative and `currentArtifactId` is already null. The file is protected by the pending `unlink` Intent, and the drain removes it before clearing that Intent. |
| 7 | Process restart in the middle of a drain | Each Intent is re-evaluated from filesystem state, so a partially applied drain is safe to repeat. `attempts` increments per try, ordering stays `createdAt`, and no Intent is ever executed destructively twice. |

## 21. Configuration atomicity

1. Acquire `~/.sorage/run/config.lock` by atomically publishing a complete lock record; a lock whose `pid` is dead or whose `startedAt` is older than 30 seconds is stale and may be broken.
2. Read the current configuration and compute its ETag as a hash of the file content, not from `configRevision`, because a manual edit does not bump the counter (CFG-019).
3. Compare the supplied `If-Match` or expected ETag; a mismatch returns `CONFIG_CONFLICT`.
4. Validate the complete proposed configuration against the schema, with declared defaults applied (CFG-020).
5. Write a temporary file in the same directory, preserving existing YAML comments (CFG-018).
6. Flush and `fsync` the temporary file.
7. Replace the single `.bak` copy only after the new configuration passed full validation, so a rejected write can never destroy the last known good copy.
8. Rename the temporary file onto `config.yaml`, then `fsync` the parent directory.
9. Restore owner-only permissions.
10. Release the lock.
11. Reload permitted fields and mark the fields that require a daemon restart.

While the daemon is running it is the only Sorage writer of `config.yaml` (CFG-019), and the CLI routes every write through `PUT /api/v1/config` with `If-Match`. The CLI writes the file directly only when no daemon is running, and always under the lock.

An invalid change leaves the previous valid configuration active, and a newer invalid file is never chosen automatically over a valid canonical one.

## 22. Actor resolution

The CLI supplies the current working directory as actor context. Resolution is a pure function of the normalized path and the binding set, so `sorage project resolve --path <path>` reproduces exactly what any command would have used.

### 22.1 Workspace root of a binding

Every binding has a workspace root, which is the directory the binding claims on disk:

- For `bindingKind = directory`, the workspace root is the stored `directory` itself.
- For `bindingKind = git_repository`, the stored `directory` is the git common directory and the workspace root is the main working tree, that is the parent of the common directory. Linked worktrees lie outside that root and are matched through the common directory instead, which is why they never need their own binding.
- A binding must name a working tree, so a bare Git repository cannot be bound (ADR-0020): its common directory is itself and has no parent working tree, and `project add` and `project bind` refuse it with a configuration error rather than leaving the workspace root undefined.

### 22.2 Resolution order

1. Normalize the candidate path: expand `~`, make it absolute, and resolve symlinks.
2. When the path is inside a git working tree, resolve `git rev-parse --path-format=absolute --git-common-dir` and normalize the result, so every worktree of one repository yields the same directory.
3. Match against Project Bindings, excluding pre-existing invalid legacy `/` rows whose workspace root is `/` (whether `directory` at `/` or `git_repository` at `/.git`) from both `git_repository` and `directory` matching ([ADR-0041](../architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage), [interfaces section 42.6.2](../specs/interfaces-and-operations.md#4262-boundary-1-root-safe-containment-vs-legacy--binding-isolation-task-169)). A valid `git_repository` binding matches when its stored common directory equals the resolved common directory. A valid `directory` binding matches when its stored directory is the path itself or one of its ancestors.
4. Select the longest matching prefix; nested bindings are allowed and the deepest match wins (PRJ-007, PRJ-008).
5. When a `git_repository` binding and a `directory` binding both match, the `git_repository` binding wins, whatever the depths are. A checkout is identified by its repository, not by whichever enclosing folder happens to be bound.
6. When two bindings of the same kind match at the same depth, which is reachable only through a bind mount or an APFS firmlink, which `realpath` does not collapse, compare the stored directories physically (`dev`/`ino`): one physical directory under two Projects fails with `AMBIGUOUS_PROJECT` naming both Projects, one physical directory under one Project resolves to it, and a probe the platform cannot answer stays ambiguous rather than guessing; `--as <project-slug>` is the documented escape. `doctor` reports the same condition ahead of time as `bindings.ambiguous`. The tie itself is unreachable through the command surface - the registry's unique `(installation, directory)` constraint forbids identical stored spellings, and two distinct spellings cannot both prefix-match one canonical query path - so the comparison is defense in depth for restored or directly edited data, proven at the use-case layer.
7. Return the registered Project actor when a binding matched.
8. `--as <project-slug>` overrides steps 3 to 7 when it is supplied; a multi-bound Project excludes legacy `/` rows whenever it has at least one valid non-`/` binding (falling back to a legacy `/` row only when it is the Project's sole binding so `--as` does not falsely report `PROJECT_UNBOUND` before repair) and selects the code-point-first binding directory deterministically, ordered by Unicode code point rather than UTF-16 code unit so astral-plane names order stably ([ADR-0041](../architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage), [interfaces section 42.6.2](../specs/interfaces-and-operations.md#4262-boundary-1-root-safe-containment-vs-legacy--binding-isolation-task-169)). The named Project MUST exist, otherwise `PROJECT_NOT_FOUND`, and MUST have at least one binding on this Installation, otherwise `PROJECT_UNBOUND`. It is also the documented way out of `AMBIGUOUS_PROJECT` (PRJ-018).
9. `--as-user` selects User-admin context; the actor becomes `user` and the event records `actorKind = user` (CLI-019).
10. Otherwise derive an unregistered Workspace when policy permits, subject to the downgrade guard below.

### 22.3 Downgrade guard

PRJ-019 compares the normalized working directory against every valid non-`/` binding's **workspace root** using root-safe, segment-aware containment (excluding pre-existing invalid legacy `/` rows), not against the stored directory, so a `git_repository` binding is judged by the tree a user actually stands in ([ADR-0041](../architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage), [interfaces section 42.6.2](../specs/interfaces-and-operations.md#4262-boundary-1-root-safe-containment-vs-legacy--binding-isolation-task-169)). Falling back to an unregistered Workspace fails with `SENDER_IDENTITY_DOWNGRADE`, unless `--allow-unregistered` is supplied, in exactly two cases:

- The working directory is an ancestor of a valid workspace root (including `cwd === "/"` whenever any valid non-`/` binding exists). Running `sorage send` from `~/projects` or `/` while `~/projects/dolgorae` is bound would otherwise silently demote a registered sender to an anonymous Workspace.
- The working directory is contained in a workspace root but resolves to no Project. This is the nested independent repository case: a separate git repository checked out inside a bound tree has its own common directory, which matches no binding, so the guard fires instead of quietly inventing a Workspace identity inside someone else's Project.

A working directory inside any worktree of a bound repository always resolves to that Project and never downgrades, because step 2 folds every worktree onto the one common directory the binding stores.

### 22.4 Provenance, not authorization

A Workspace that is registered as a Project later inherits authority over the Handoffs it already sent, while the original `senderKind` and `senderPathSnapshot` remain historically accurate (PRJ-015, PRJ-020).

This is provenance and logical workflow routing, not operating-system isolation. `FORBIDDEN_ACTOR` is a guardrail against acting from the wrong directory, not a security boundary.

## 23. Platform abstraction

```typescript
interface PlatformService {
  installUserService(): Promise<void>;
  uninstallUserService(): Promise<void>;
  revealInFileManager(path: string): Promise<void>;
  openBrowser(url: string): Promise<void>;
  getDefaultDataDirectories(): PlatformDirectories;
}
```

`installUserService` uses the modern launchd domain-target form, `launchctl bootstrap gui/$UID <plist-path>`, and `uninstallUserService` uses the matching `launchctl bootout gui/$UID/xyz.rootkernel.sorage`. The legacy `load` and `unload` verbs are not used.

Every value written into the LaunchAgent plist MUST be XML-escaped, including paths that contain `&`, `<`, or quotation marks.

The MVP implementation is macOS. Linux adds systemd and file-manager adapters without changing `core`.

## 24. Future server compatibility

Mandatory seams:

- Stable Project IDs
- Installation ID
- Project Binding separate from Project
- ArtifactStore interface
- Materialization rather than path as global identity
- Versioned API DTOs
- Actor context abstraction
- One recipient per Handoff
- No MCP-specific domain types

The CLI transport adapter is the seam that makes a future remote deployment possible. The CLI calls a use-case interface, and whether that interface is satisfied by a direct in-process call or by an HTTP client is an adapter choice, invisible to the command implementations.

## 25. Project Memo extension

ADR-0027 adds the independent M7 domain specified in [Project Memo contract](../specs/project-memos.md). This section describes the required architecture, not installed feature readiness; consult the roadmap. The existing Handoff entity, Revision, terminal-state immutability, actor-role matrix, next-actor derivation, and derived inbox marker retain their scope and behavior. Memo state does not enter any of those models.

`packages/core` owns Memo values, bounded input validation, transitions, Project selection semantics, concurrency/idempotency policy, application use cases, and DTOs. `packages/adapters` owns the Project-linked SQLite repository, Memo event association, parameterized list/search, atomic receipts, and snapshot export/restore. `apps/cli` imports bounded text and calls the use cases in-process. `apps/daemon` authenticates and bounds the HTTP operations and owns the browser source under `apps/daemon/src/web/`. Its `server.ts` serves the generated HTML, CSS and JavaScript embedded in the compiled binary. The Memo UI shares this pipeline and the `renderMarkdownSafe` implementation; the unused `apps/web` scaffold has been removed. No frontend package migration, framework, second asset pipeline, new process, or changed dependency direction is introduced.

The Memo application and its DB receipt decide semantic replay across CLI and HTTP. Memo routes use the ordinary authenticated handler after bounded parsing and validation. The daemon compiles routes once and applies the per-server scope/key guard to keyed Handoff and Backup requests after Host, authentication, and route-specific CLI-token admission. Memo routes omit that guard. CLI `--replay-only` and HTTP `Idempotency-Mode: replay-only` select the common non-executing Memo branch using the original key, input and version. Enforce `expiresAt > server lookup time` and existing restore fences. In replay-only, neither a receipt miss nor a storage error permits a business write, expiry cleanup or fallback to execute.

Operational Memo content lives in `project_memos`, keyed by immutable Memo and Project UUIDs. Extend `events` with nullable Memo association and keep Memo events disjoint from Handoff queries. Reuse the existing SQLite transaction and pause fences; the Memo row, event, and optional receipt commit together. Memo bodies route through the shared content store of [section 27](#27-m9-shared-content-and-channel-extension): a body at or below the inline threshold commits an inline content record with no filesystem intent, while a larger accepted body becomes a file-backed content record whose activation and retirement carry the same filesystem-intent discipline as Handoff Artifacts. Existing filesystem-intent behavior for Handoffs remains untouched.

Memo operations use implicit User provenance rather than resolving a directional sender. The existing Project archive/unarchive implicit-User amendment and this Memo rule are explicit exceptions to the flag-based User description in section 2.3. Provenance does not authenticate human keystrokes or isolate same-user processes. Project selection is independent: direct slug/ID works for an active unbound Project, while current-directory inference uses the native worktree resolver without broad discovery.

The legacy snapshot inventory remains format 1. Format 2 adds current Memo content and metadata events, with Memo shards, `counts.memos`, and the deterministic `memoDigests` map. [The Memo byte contract](../specs/project-memos.md#111-canonical-bytes-digest-and-path-identity) fixes canonical UTF-8 serialization including the final LF, raw-file SHA-256, lowercase hexadecimal encoding, and `snapshots/`-relative canonical map keys; verify/dry-run/restore must reject inventory, path, digest, and semantic mismatches before import. Format-1 backups retain their original read contract and represent zero Memos. Backup/restore support precedes public mutation adapters. In-place database upgrade preserves valid operational receipts; backup snapshots do not carry them and restore must not reconstruct them. Restore preserves the Installation ID and Memo data, so neither that identity nor reauthentication proves receipt continuity. Replay-only recovery returns unknown/unavailable without another write when the receipt is absent, whether the snapshot contains the original Memo or predates it. Current content is retained, not every previous body; no Memo purge or synchronization protocol is introduced. The exact lifecycle, field, paging, transport, upgrade, and rollback details are owned by the Memo contract rather than duplicated here. In particular, an old executable must not be assumed to safely reject the upgraded database.

CLI/API/UI layers depend on the application contract, not on one another's private persistence or human-readable output. Stale versions fail instead of being silently refreshed. One tab-wide active-attempt gate protects all Memo writes across navigation/reload, and the browser persists retry material before first dispatch. All uncertain recovery is replay-only, not an ordinary write retry. Receipt evidence or conclusive original non-execution settles the attempt. Alternatively, explicit abandonment atomically preserves a bounded passive unknown-outcome notice while retiring the active record before unlocking. The browser does not cancel server work, submit a replacement, or declare success/failure on that transition. Storage errors cannot unlock, expiry cannot silently clear identity, and late callbacks cannot affect a newer attempt. Read/navigation/draft actions and other tabs/CLI remain independent. Exact local notice fields, capacity, and explicit retention controls are owned by Memo contract section 10.1, not a new server ledger. A Memo containing an Epic ID remains untrusted text; storing it or marking it done never invokes a tool or establishes external completion.

## 26. M8 inspection and send recovery boundaries

[ADR-0028](../architecture-decision-records/README.md#adr-0028-non-mutating-installation-preflight-in-m8) and [ADR-0029](../architecture-decision-records/README.md#adr-0029-non-executing-send-recovery-and-agent-policy-in-m8) define the planned extension. [Interface sections 36 and 37](../specs/interfaces-and-operations.md#36-installation-preflight-milestone-m8) own its public contract; the [roadmap](../roadmap/README.md) alone determines readiness. No M8 command or changed skill behavior is implemented by registering these documents.

Core owns pure preflight assessment, checked report/receipt values and the non-executing send-recovery use case. Adapters own configuration/path inspection, coherent temporary DB/WAL capture, supported schema interpretation, sender/identity verification, lookup Clock and receipt read ports. CLI selects inspection before ordinary initialized-command, database, send, intent-drain and logging wiring; it renders results, errors, help and completion. No daemon, Web, consumer repository or ecosystem runtime dependency is added.

The inspector reads source bytes but opens SQLite only in a private coherent copy, with committed WAL data included and source stability and inspection fences checked. The normal connection factory and migration runner are operational writer wiring and cannot be reused on the selected installation. Temporary-copy writes are separate from original storage and are cleaned up. Ordinary operational PRAGMAs, startup recovery and logging remain unchanged for every other command, except the covered zero-write read commands of RDR-001, which from EPIC-018 perform no startup recovery, migration or logging.

Send recovery uses a dedicated inspection port, not HandoffWritePort.idempotencyLookup, which performs expiry cleanup. Its retained send receipts remain in the existing namespace and format; the mode is not in the business hash. Match verified original sender and legacy identity rules, sample the Clock in the snapshot read, filter expiresAt > now and return historical SendOutcome with replayed=true. A receipt miss cannot invoke send staging, createFanout, intent drain, activation or receipt cleanup. Existing HTTP replay wrappers and Memo receipt paths are unchanged.

The shared adapter inspection scope retains the captured expanded configuration, validated migration prefix and a SELECT-only private reader for one consumer invocation. Capture retries finish before the consumer runs; a consumer error is never retried as capture. The scope closes its database and removes private scratch in a finally block, including failed final metadata reads and consumer exceptions. Recovery uses these retained causes before the preflight report projection combines them: live fences remain distinct from uncertain probes, Vault marker identity remains distinct from database/binding identity, and a conclusively missing database remains a storage-integrity failure under a supported configured Vault alias. Registry and receipt readers validate raw field types and enums without operational configuration rereads or enum defaults. Historical outcome validation uses retained immutable Handoff relationships and never requires an old Artifact row or file.

The shipped skill remains policy, not an authentication boundary or workflow engine. Its independently observed M8 behavior covers native destructive decisions, observed versions and original-request recovery; setup ownership and untrusted content cannot be inferred from a recovery hint. Current historical acceptance remains attached to its original candidate.

## 27. M9 shared content and Channel extension

[ADR-0030](../architecture-decision-records/README.md#adr-0030-agent-communication-channels-and-shared-content-storage-in-m9) adds the shared content boundary and the Channel domain specified in [required-specification section 21](../specs/required-specification.md#21-agent-communication-channels-and-shared-content-storage-milestone-m9) and [interface section 38](../specs/interfaces-and-operations.md#38-shared-content-and-agent-communication-channels-milestone-m9). This section describes the required architecture, not installed feature readiness; consult the roadmap. The existing Handoff, Memo, actor, security, and backup models retain their scope and behavior except where section 21 amends them in place.

`packages/core` owns the shared content value model: the XOR representation, routing threshold and classification, byte size and SHA-256 rules, managed-key validation, the immutable content-record concept, and one `ContentStore` port through which Handoff Artifact bodies, Memo bodies, and Channel message bodies are stored and read without the caller selecting a backend. `packages/adapters` owns the SQLite content-record table, the Vault `content/<domain>/<owner-id>/<content-id>` layout, staging and intent activation for file-backed bodies, reference-aware garbage collection, checksum census, the derived fetch cache under the Sorage home, and snapshot content files. `apps/cli` binds the new Channel commands and body-file input in-process; `apps/daemon` keeps its existing Handoff and Memo HTTP/Web surfaces and gains no Channel surface.

The Channel domain is rebuilt under ADR-0034 to Handoff- and Memo-level simplicity: channels, participants, and messages persisted in SQLite with message bodies through the shared content interface, addressed by globally unique Channel name, participant handle, and per-Channel sequence number. Core owns lifecycle, registration, the duplicate-by-content post rule, ack semantics, and wait semantics; adapters own the `channels-v2` tables and transactions through the shared transaction helper also used by Memo; the CLI and the `sorage mcp` tools are the first-delivery transports. Mutations record the User actor with the handle in event metadata, and no Channel command resolves a working-directory Project. There is no ecosystem dependency, no automatic wake-up, no inference from the working directory, and no participant-UUID, role-assertion, assignment, receipt, replay-only, or coherence-loop machinery.

The persistence rules of sections 17 to 20 extend unchanged: synchronous UnitOfWork transactions with no filesystem I/O or `await` inside, post-commit intent execution and drain for file-backed bodies, WAL writer serialization, the vault-move fences, and the existing crash-point discipline. The migration model is additive-first: version 8 delivers the shared infrastructure without rebuilding any domain table, TASK-107 then rebuilds the `artifacts`/`handoffs` cycle with its incoming dependents, TASK-108 rebuilds `project_memos` with `events`, and every rebuild follows the official SQLite generalized `ALTER TABLE` procedure of SHR-009 on a dedicated non-operational connection, ending with an empty `PRAGMA foreign_key_check` before commit. Backup moves to one coherent global snapshot format 3 covering all domains and carried content, with formats 1 and 2 as restorable legacy inputs; operational receipts stay outside restore. Rollback is the documented backup-plus-matched-executable procedure; old executables are never assumed to read an upgraded home, and a database newer than the build fails closed with `STORAGE_SCHEMA_UNSUPPORTED` before operational work.

M9 retains the shared event row and records Channel associations in the closed typed metadata of [the event catalog](../specs/security-reliability.md#101-m9-event-metadata), following existing Project-event practice. TASK-106 implements common physical-content events and historical-owner intent metadata without Channel tables; TASK-109 implements Channel domain events and stronger retained-association validation. Completion state, intent removal, and success events commit together, while failed assessments retain the intent and their event atomically. Historical physical-event IDs neither pin bodies nor require live owners at restore; no new Channel association column or separate audit service is introduced.

## 28. M9 Handoff reporting extension

ADR-0035 adopts HPR-001 to HPR-016. The existing terminal review machine remains terminal for document content; accepted bytes and acceptedRevision cannot change. The recipient or explicit User proxy can still leave a general comment after any terminal outcome or archive, and can start/complete accepted work without reopening review. Declined/withdrawn work is displayed as stopped from its review state; stored historical processing evidence is retained and never interpreted as ongoing work. Tombstones admit no report writes.

[Interface section 40](../specs/interfaces-and-operations.md#40-handoff-processing-and-recipient-comment-milestone-m9) owns exact public records, full transition/observation tables, events and errors. Core owns comment purpose/activity, processing transitions, actor and expected-version guards; adapters extend the existing unique Note slot and Handoff row in migration `12 / handoff-reporting-v1`, settle reading against delivered Artifact+Revision without a Row Version bump and commit report/comment/events together. CLI, HTTP, MCP and the daemon-served Web call those same use cases. The unused `apps/web` scaffold has been removed; the daemon owns the Web surface.

`readStatus` distinguishes unknown legacy evidence from a known unconfirmed current document. A read record has readRevision equal to current Revision and a non-null revisionReadAt; other statuses have null readRevision and revisionReadAt. Public evidence still names current Revision in every case. Processing timestamp combinations follow section 40.1. New sends initialize unconfirmed/not_started; changed content resets the two current evidence dimensions, while bounded no-change resolution preserves them. The unique comment retains its original target, author, purpose and body when request activity ends. Stored activity is updated atomically with review transitions; validation enforces equivalence to the change_request/changes_requested predicate. General comment replacement cannot bypass an active request.

All fresh legacy/new writers use observed versions in the common application layer. Matching retained receipt replay precedes fresh-domain admission and never defaults missing observations. A conflict leaves requested comment/status/events unchanged and preserves caller proposals. Existing mutation lock, intent-log and post-commit success rules apply; no filesystem I/O or await enters UnitOfWork. Reading records are recipient delivery evidence, not a metadata-read side effect or a processing authority grant.

One coherent global format 4 carries these fields in each Handoff shard and only one full comment body, replacing the old reviewNote field. Formats 1 to 3 are immutable legacy inputs; their Note conversion derives activity from recorded review state and leaves reading/processing unrecorded. Other domain serialization, canonical bytes, redaction and content digests keep their existing contracts. The build-level known inventory advances through schema 12, while older binaries and matched-backup rollback retain their own supported ranges. TASK-129 delivers storage/export/restore with legacy-command compatibility; TASK-130 then introduces new state initialization, public projection and writer semantics, including minimum existing-caller updates. No earlier Task depends on a later UI or transport capability to pass its gate.

## 29. M10 Exchange extension

Exchange adds domain transitions, ports and use cases in packages/core, SQLite migrations, storage and backup adapters in packages/adapters, and CLI and MCP transport composition in apps/cli. Keep Exchange state and authorities separate from Handoff delivery, Project Memo and Channel relay. Reuse the project resolver, transaction boundary, byte limits and zero-write admission through existing interfaces whose assumptions fit. The daemon and Web ownership remain with their existing domains.

Separate the Installation-state scope for working bytes from Vault-managed content keys. Retained Exchange state and operation references participate in the single global format. Claims, notice claims and disposable bodies do not enter that format. Store current claim and write-order fences transactionally; apply external cleanup after the durable final agreement and cleanup intent. The common CLI operations own lease state. The MCP server owns lifetime and scheduling only and the long-running CLI session owner shares the same operations. See [the interface](../specs/interfaces-and-operations.md#41-exchange-peer-collaboration-milestone-m10).

Keep historical participation and attribution available to the current roster. Current membership, current ownership, exact observed versions and current claims determine write authority. A pause, removal or final agreement revokes the affected claims in the same writer transaction as its domain transition. The final vote validates the proposal and every actionable request while holding that transaction and publishes durable cleanup intent with the retained result. Managed files are reclaimed afterward through the exact state-scoped intent and reference checks.

## 30. M11 hardening and internal architecture boundaries

[ADR-0038](../architecture-decision-records/README.md#adr-0038-m11-non-breaking-hardening-v17-index-migration-and-internal-architecture-cleanup) governs M11 hardening across [EPIC-022](../roadmap/README.md#epic-022-m11-non-breaking-defect-fixes-hot-path-performance-and-v17-indexes) and [EPIC-023](../roadmap/README.md#epic-023-m11-golden-preserving-internal-architecture-cleanup) while preserving full v0.1.5 data compatibility, Format 1–5 legacy backup restore readers, `ADR-0031` short Artifact IDs, `ADR-0033` `idempotencyLookup` expiry cleanup, `ADR-0036` command-local non-singleton composition, `MCP-002` keeper placement and `MCP-005` published tool schemas. Startup migration short-circuits when `toApply.length === 0` (`TASK-151`); schema `17 / m11-secondary-indexes-v1` appends 12 indexes and registers `"exchange"` at floor `16` in `SchemaSurface` (`TASK-152`); daemon backup and sweep ticks move off the HTTP event loop (`TASK-153`); and under the [2026-11-24 EPIC-023 execution refinement](../governance/README.md#epic-023-execution-refinement-2026-11-24), `EPIC-023` (`TASK-155`–`TASK-160` and `TASK-165`–`TASK-167`) eliminates every runtime import cycle across `core`, `adapters`, `cli` and `daemon` with a permanent `check:cycles` gate in `make test-prepare`, purifies `packages/core` of infrastructure literals, lazy-loads `@sorage/daemon` from a thin `apps/cli/src/main.ts` bootstrap, flattens V5 snapshot export to `SnapshotDomainCodec<T>` behind characterization goldens without dropping legacy restore readers, reorganizes `core` into bounded directories and adds package `"exports"` maps. Channel and Exchange remain CLI-and-MCP-only domains (`CHN-010`, `ADR-0037`). `TASK-161` adopts `ADR-0039` for unified Core SQLite replay. `TASK-162` adopts `ADR-0040` for deterministic Web asset embedding.

## 31. M12 Aquarium service profile extension

[ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) extends `apps/daemon` in milestone M12 so Gul can reach a running Sorage daemon as a declared same-user local peer without introducing any ecosystem source, build, test, or runtime dependency (`SVC-001`) and without altering SQLite schema 17, Vault layout, backup format 5, `config.schema.json`, CLI in-process execution, or bundled Web UI behavior.

- **Dual-listener daemon runtime (`TASK-178`, `SVC-002`, `SVC-003`):** `apps/daemon/src/runtime.ts` binds the existing loopback TCP `node:http` server plus a second `node:http` server listening on `<SORAGE_HOME>/run/daemon.sock` (`peer_check: "path-permissions"`). Before acquiring `run/daemon.lock`, startup creates `run/` with `0700` if absent (`sorage init` / `ensureRunDir` likewise create `run/` with `0700`), validates `run/` ownership/mode (`0700`, real directory, `uid === process.getuid()`) and the 103-byte socket-path limit, and fails closed with `CONFIG_INVALID` and explicit recovery on pre-existing `0755` or overlong homes; after acquiring `daemon.lock`, startup validates and unlinks verified stale sockets, sets `0600` on `daemon.sock`, and unlinks `daemon.sock` on stop/drain. Both listeners share one `createDaemonRequestHandler` parameterized by listener transport (`loopback` vs `uds`), one `inFlight` counter, and one `SEC-015` graceful drain. `run/daemon.json` publishes `socketPath` alongside `pid`, `host`, `port`, `startedAt`, `version`, and `installationId`.
- **Single-source route description, service profile, and OpenAPI 3.1 (`TASK-179`, `TASK-180`, `SVC-004`–`SVC-010`):** A single route-description registry inside `apps/daemon` drives route registration, `GET /aquarium/v1/describe`, `GET /aquarium/v1/operations` (emitting ONLY closed Interface Set v1 §5.1/§5.2 keys, per-shape disambiguation, and the static 76-code `errors[]` table derived from `packages/core`'s `ERROR_CODES` and `errorSpec`), and generation of the repository-tracked single-file OpenAPI 3.1 JSON contract (including machine-readable sensitivity extensions), guarded read-only in `make test-prepare` / `make test-contract`. Before exposing `GET /api/v1/backup/status` as a passive pollable `read`, `apps/daemon` serves it over a side-effect-free read path (omitting `drainAtStart` / startup maintenance). Advisory I2 `Aquarium-*` header parsing, contradiction/malformation refusal (`422 CONFIG_INVALID`), and bounded `clientContext` structured logging run in the daemon request pipeline before domain dispatch (with per-request log writes suppressed on zero-write covered HTTP routes to preserve `RDR-001`), keeping `packages/core` free of HTTP and Aquarium transport types (`NFR-002`, `NFR-014`).
- **Zero-write Channel reads, attachment downloads, and change marker (`TASK-181`, `TASK-182`, `SVC-011`–`SVC-013`):** `GET /api/v1/channels` (cursor-paged from the start), `GET /api/v1/channels/{channel}`, `GET /api/v1/channels/{channel}/messages`, and `GET /api/v1/changes` reuse the covered zero-write read storage primitive (`RDR-001`–`RDR-004`) and existing Core read use cases without opening operational write connections, resolving working-directory Projects, or writing to `logs/sorage.log`. `GET /api/v1/handoffs/{id}/artifact/content?disposition=attachment` alters response disposition headers only and reuses existing streaming and first-fetch/reading settlement unchanged. Exchange remains CLI-and-MCP-only (`ADR-0037`).

## 32. M14 Aquarium correlation references extension

[ADR-0044](../architecture-decision-records/README.md#adr-0044-aquarium-correlation-references-in-m14) extends `packages/core`, `packages/adapters`, `apps/cli`, and `apps/daemon` in milestone M14 so Handoffs and Project Memos record bounded Aquarium correlation references (`CTX-001`–`CTX-010`, [interface section 44](../specs/interfaces-and-operations.md#44-aquarium-correlation-references-milestone-m14)) with zero source, build, test, or runtime dependency on Gul (`GEN-009`, `GEN-010`, `NFR-014`).

- **Pure validation, merge, and DTO projection in `packages/core` (`TASK-190`, `TASK-191`):** One pure, side-effect-free `context-refs` module in `packages/core` owns grammar validation (`CTX-001`), pre-deduplication explicit limit checking (`<= 16`), 4,096-byte raw `AQUARIUM_CONTEXT` parsing and per-element drop accounting, explicit-first deduplicating merge, and canonical JSON serialization/deserialization without touching `process.env` or filesystem paths (`NFR-002`). Handoff and Memo creation use cases accept validated `context_refs`, explicitly exclude `context_refs` from idempotency request hashes and content digests (`CTX-004`), normalize legacy unexpired Memo receipts lacking `context_refs` to `[]`, and project verbatim `context_refs: string[]` onto `HandoffView`, `MemoDetail`, and `MemoSummary` (`CTX-007`). Sorage performs no automatic Git anchor computation (`CTX-005`) and no cross-tool handle prefix filtering (`R3-09`).
- **Additive Schema 18 and Format 6 persistence in `packages/adapters` (`TASK-190`):** Append migration `18 / m14-context-refs-v1` (`ALTER TABLE handoffs ADD COLUMN context_refs_json TEXT NOT NULL DEFAULT '[]'` and `ALTER TABLE project_memos ADD COLUMN context_refs_json TEXT NOT NULL DEFAULT '[]'`, zero table rebuilds) to `KNOWN_SCHEMA_HISTORY` and the SQLite migration runner (`SHR-009`). Advance the single-pass `SnapshotDomainCodec` backup writer from `formatVersion: 5` to `formatVersion: 6` carrying `context_refs` verbatim (never redacted by `redactWorkspacePaths`) on Handoff and Memo shards while preserving every Format 1–5 legacy restore reader (`SHR-010`, `CTX-006`).
- **CLI ambient boundary, long-lived process stripping, and explicit HTTP carriers (`TASK-191`, `TASK-192`):** `apps/cli` adds repeatable `--context-ref` on `sorage send` (persisted onto every fan-out Handoff) and `sorage memo add`, reads `process.env.AQUARIUM_CONTEXT` exclusively inside those two short-lived CLI commands, and emits at most one stderr warning line on ambient ignore/drop without altering stdout JSON (`CTX-003`, `CTX-008`). `apps/cli`'s MCP adapter adds optional `context_refs?: string[]` to `handoff_send` and `memo_add` (fail-closed `-32602` before child spawn) and unconditionally strips `AQUARIUM_CONTEXT` from every spawned tool child AND Exchange-keeper child (`D13`, Interface Set v1 §7.4). `apps/daemon` deletes `AQUARIUM_CONTEXT` at daemon startup and strips it from every spawned child process environment, accepts explicit `context_refs` fields on `POST /api/v1/memos` (JSON & multipart `meta`), `POST /api/v1/handoffs/import-path`, and `POST /api/v1/handoffs/upload`, keeps the `Aquarium-Context` HTTP header strictly advisory/audit-only (`SVC-009`, `R1-28`), updates `docs/specs/schemas/openapi-v1.json` for both request and response schemas (`x-aquarium-sensitivity: "remote_safe"` + `R3-09` note, updating `describe.api[0].digest`), and adds `"context_refs"` to `describe.capabilities` while leaving `GET /aquarium/v1/operations` at 74 operations and 76 errors with an unchanged raw-byte SHA-256 (`CTX-009`).

## 33. M13 Web UI retirement extension

[ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) retires the bundled browser UI and converts `apps/daemon` into a headless local service in milestone M13 (`EPIC-027`, `RET-001`–`RET-008`) after recording Gul parity for Handoffs and Memos, preserving zero source, build, test, or runtime dependency on Gul (`GEN-009`, `GEN-010`, `NFR-014`).

- **Headless daemon surface (`TASK-185`, `RET-002`, `RET-003`):** `apps/cli` removes `sorage web` (`apps/cli/src/web.ts`), leaving `sorage daemon start|stop|restart|status` and the macOS LaunchAgent (`xyz.rootkernel.sorage`) as the sole daemon start paths. `apps/daemon` removes static shell/asset serving (`/`, `/assets/app.css`, `/assets/app.js`), `POST /api/v1/session` (`session.exchange`), `POST /api/v1/handoffs/upload` (`handoff.upload`), multipart `POST /api/v1/handoffs/{id}/revise` (`handoff.revise.upload` / `ReviseUpload`), `apps/daemon/src/upload.ts`, the `session` authenticated context kind, and the one-time fragment secret store (`WebSecretPort` in `packages/core/src/runtime/tokens.ts`, `createNodeWebSecretStore` in `packages/adapters/src/token-store.ts`, and its wiring in `apps/daemon/src/runtime.ts`), while `packages/core/src/shared/errors.ts` updates the `UNAUTHENTICATED` and `TOKEN_INVALID` default recovery strings to remove `"sorage web"`. The daemon retains scheduled backups (`BKP-002`, `BKP-015`, `BKP-026`), the 64 MiB GC checksum sweep (`SEC-014`), authoritative running-daemon `config.yaml` writes (`CFG-019`), loopback TCP (`api-token` bearer auth) + owner-only UDS (`client` context) listeners, `multipart-engine.ts` / `memo-multipart.ts` for Memo multipart (`MemoAddMultipart`, `MemoUpdateMultipart`), `GET /aquarium/v1/describe`, `GET /aquarium/v1/operations` (`74 → 71` operations, 39 `remote: true`, 76 `errors[]`), and `docs/specs/schemas/openapi-v1.json`.
- **Removal of browser source, embedding, and Playwright tooling (`TASK-186`, `TASK-187`, `RET-006`, `RET-007`):** `TASK-186` deletes ONLY Web-specific files (`apps/daemon/src/web/`, `apps/daemon/src/web-assets.generated.ts`, `scripts/build-web-assets.ts`, the browser `tsconfig` files and browser unit tests, and `apps/daemon/test/unit/web-assets.unit.test.ts`), removes `build:web` wiring and checks from the 8 shared build/gate files (`package.json`, `Makefile`, `scripts/build-cli.ts`, `scripts/package.ts`, `biome.json`, `scripts/check-typecheck.ts`, `scripts/toolchain.ts`, and `scripts/check-import-boundaries.ts`), and updates the 3 shared gate tests (`test/int/make-gate.int.test.ts`, `test/int/package-failure.int.test.ts`, and `test/unit/preparation-gates.test.ts`); the compiled `dist/sorage` binary embeds zero Web assets while `make test-prepare` keeps read-only `bun run build:openapi -- --check`. `TASK-187` removes Playwright and axe-core dependencies (refreshing `bun.lock`) and re-homes all 14 Playwright Web E2E suites plus `memo-browser-fixture.ts` (15 Playwright files total; leaving compiled CLI `serving-safety.e2e.test.ts` untouched) to HTTP-level E2E journeys with a reviewed assertion coverage map.
- **Preserved domain core, adapters, and storage:** Beyond removing `WebSecretPort` (`packages/core/src/runtime/tokens.ts`), `createNodeWebSecretStore` (`packages/adapters/src/token-store.ts`), and `"sorage web"` recovery text (`packages/core/src/shared/errors.ts`), domain storage, use cases, backup, CLI in-process execution without a daemon, `sorage mcp`, `config.schema.json` (`schemaVersion: 1`, `ui.defaultPageSize` active and `server.openBrowserOnStart` / `ui.showArchivedByDefault` / `ui.timezone` accepted for backward-compatible parsing), `web-secret` Git backup exclusion (`BKP-004`), SQLite Schema 18, Vault layout, and Format 6 (plus Format 1–5 legacy restore) backups remain preserved.

## 34. M15 size-cap abolition, `16 KiB` write routing, Schema 19, and Format 7

[ADR-0046](../architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) and [interface section 46](../specs/interfaces-and-operations.md#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15) establish three architectural boundaries in milestone `M15` (`EPIC-030`, intended `v0.2.1`):

- **Three-tier content-size separation in `packages/core` and `packages/adapters` (`TASK-199`):** New UTF-8 text writes route inline at `<= 16,384` bytes (`CONTENT_INLINE_ROUTING_THRESHOLD_BYTES`, including lowering `snapshotBodyOf`'s `file` routing floor and `inline` ceiling in `memos.ts` from `65,536` to `16,384`) and file-backed above `16,384` bytes with no `artifact.maxBytes` upper cap; SQLite readers, `exchange_working_content` `CHECK (... AND size_bytes <= 65536)`, legacy embedded receipts, and Format `3`–`7` inline snapshot validators preserve `<= 65,536`-byte historical inline acceptance (`HISTORICAL_CONTENT_INLINE_MAX_UTF8_BYTES`, zero repacking under `SHR-009`); live Memo validation helpers remove default `65,536`-byte upper bounds.
- **Schema `19` rebuild and global backup Format `7` (`TASK-199`):** `productionMigrationPlan().rebuilds` registers `19 / m15-unbounded-exchange-goal-v1`, rebuilding `exchanges` across all eight v18 columns with `CHECK (length(CAST(goal AS BLOB)) >= 1)`, `migration_v19_assertions`, and whole-DB `PRAGMA foreign_key_check` across all nine child foreign-key tables while keeping `exchange_working_content` `size_bytes <= 65536` intact and `"exchange"` `SchemaSurface` floor at `16`. Backup export advances via `codec-snapshot.ts` / `context-refs-snapshot.ts` / `memo-snapshot.ts` to `formatVersion: 7` (leaving frozen legacy `SNAPSHOT_FORMAT_VERSION = 1` in `backup-snapshot.ts` untouched) with explicit `formatVersion` threading preserving historical Format `5`/`6` byte bounds for `formatVersion <= 6` and capturing a pinned Format `6` regression fixture beforehand.
- **Post-`EPIC-027` daemon streaming and `76 -> 74` error surface (`TASK-200`):** `apps/daemon` removes `partMaxBytes` and `totalRawBoundBytes` upper limits for streamed Memo multipart `body` parts (`memo-multipart.ts`, `multipart-engine.ts`) while keeping `MAX_JSON_BODY_BYTES` (`1 MiB`), `MEMO_REQUEST_BYTES` (`512 KiB`), and multipart `meta`/preamble/header/framing (`512 KiB` / `64 KiB`) heap guards. `ERROR_CODES` retires `ARTIFACT_TOO_LARGE` and `CHN_TOO_LARGE` (`76 -> 74`), `GET /aquarium/v1/operations` keeps `71` operations (`39` `remote: true`), and `sorage mcp` keeps `59` tools.
