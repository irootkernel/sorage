# Architecture Decisions

## ADR-0001: Shared application core with CLI and daemon adapters; serialized writers

- **Status:** Accepted (amended 2026-08-22, 2026-12-16, 2026-12-26)
- **Date:** 2026-08-22

### Context

A CLI is needed for AI sessions and a Web UI for the local User, and the original version of this decision made a local daemon the only operational writer so that rules would not be duplicated and writers would not race.

Review found that premise wrong on both counts: the rules live exactly once in the application layer that every adapter calls, and concurrent writers are already excluded by SQLite WAL write transactions plus Row Version compare-and-set, which behave identically whether one process or five are running.

What the daemon genuinely provides is Web serving, the backup scheduler, and garbage-collection timing; requiring it for the core loop instead drags PID files, LaunchAgent installation, port conflicts, daemon discovery, bearer tokens, browser sessions, graceful drain, and restart-required configuration semantics in front of the first `send` — roughly twenty tasks and the entire remote attack surface, none of which protect data integrity.

### Decision

There is one domain and application implementation, and every adapter — CLI, HTTP, Web — enters through it.

The CLI links the application layer in-process and MUST NOT require a running daemon for any domain operation; writes from any process are serialized by SQLite write transactions together with the committed filesystem intent log of ADR-0013.

The daemon exists to serve the Web UI, run the scheduler, and run garbage collection, and it is introduced in milestone M2.

### Alternatives considered

- Daemon as the sole writer, as in v0.3.0 — rejected: its stated justification does not hold, and it makes the M1 CLI loop depend on the full daemon lifecycle and its network surface.
- Pure filesystem convention with no database — rejected: no transactional Row Version, no atomic fan-out, and no queryable inbox at 10,000 Handoffs.
- A shared git repository as the exchange medium — rejected: merge conflicts become a user-facing workflow, and review state has no home outside commit messages.

### Consequences

- One transaction boundary and one set of domain rules, regardless of which adapter is running.
- The M1 release ships a complete handoff loop with no network listener at all.
- Every process, not just the daemon, MUST drain the intent log at start (RUN-002).
- Cross-process exclusion for configuration, Vault move, and backup relies on `O_EXCL` lockfiles under `~/.sorage/run/`.

### Amendment (2026-12-16, ADR-0042, TASK-177)

[ADR-0042](#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) extends the daemon in milestone M12 with an additive owner-only Unix domain socket listener at `<SORAGE_HOME>/run/daemon.sock` serving the `client` authenticated context, `/aquarium/v1/describe`, `/aquarium/v1/operations`, the read-only zero-write Channel HTTP routes under amended `CHN-010`, and the zero-write `/api/v1/changes` marker. The shared application core, in-process CLI execution without a daemon, SQLite writer serialization, and existing loopback HTTP/Web behavior remain unchanged.

### Amendment (2026-12-26, ADR-0043, TASK-184)

[ADR-0043](#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) retires the bundled Web UI, `sorage web`, static shell/asset routes, and browser sessions in milestone M13 (`EPIC-027`) after recording Gul parity for Handoffs and Memos. The shared application core, in-process CLI execution without a daemon, and SQLite/intent-log writer serialization remain unchanged. The daemon remains as Sorage's headless local service owning the backup scheduler, the bounded 64 MiB garbage-collection checksum sweep, authoritative running-daemon `config.yaml` writes, loopback `/api/v1` API-token routes, and the UDS Aquarium service profile.

## ADR-0002: One recipient per Handoff with independent fan-out

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

Several Projects may need the same source document, but their feedback, revisions, and acceptance decisions diverge immediately after delivery.

### Decision

One Handoff has exactly one recipient, and a multi-recipient send creates independent Handoffs correlated only by a Dispatch Group UUID.

### Alternatives considered

- One Handoff with a recipient list and group review state — rejected: a single Review Note and a single Revision counter cannot represent recipients that disagree.
- Broadcast with per-recipient read receipts only — rejected: it removes the per-recipient review and revision loop that is the point of the product.

### Consequences

- Ownership and next actor are unambiguous for every Handoff.
- Notes, Revisions, acceptance, and deletion diverge per recipient by construction.
- Initial storage is duplicated once per recipient.
- There is no group-level bulk revise.

## ADR-0003: Retain only the current Artifact natively

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

Native document history would make Sorage a version-control system, which the surrounding ecosystem already provides, and it would multiply Vault size by the revision count.

### Decision

Sorage stores one current Artifact plus a Revision counter; a revision creates a new immutable Artifact, switches the reference, and unlinks the old file after the commit.

Git backup may retain older content as external history, but that history is not native Handoff history, and revisions that are created and replaced between two backup runs are not preserved anywhere.

### Alternatives considered

- Full revision history inside the Vault — rejected: duplicates Git for a workflow whose value is the current document, and grows without bound at a 100 MiB artifact limit.
- Copy-on-write snapshot per revision with retention policy — rejected: adds a retention policy, a pruning job, and a second recovery story for no MVP use case.

### Consequences

- Vault size tracks live Handoffs, not their edit count.
- Intra-day revision history is a documented data-loss property, stated in the charter and the CLI help.
- Rollback to a previous Revision is not a product feature.

## ADR-0004: Store Projects and bindings in SQLite

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

Project records participate in Handoff foreign keys and in every actor resolution, so keeping them in YAML while Handoffs live in SQLite would require non-atomic dual writes on every registration.

### Decision

Project metadata and directory bindings are stored in SQLite, and `config.yaml` keeps only Installation settings.

### Alternatives considered

- Projects in `config.yaml` — rejected: dual writes with no shared transaction, and a hand-edited file can silently break Handoff references.
- A separate JSON registry file next to the database — rejected: same dual-write problem with an extra file format and no referential integrity.

### Consequences

- Project and Handoff relations are transactional and enforced by foreign keys.
- There is no YAML reconciliation step at startup.
- Project data is managed through commands and the Web UI, never by editing configuration.

## ADR-0005: Keep the operational SQLite database outside the Vault

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

The Vault is a Git working tree, and SQLite plus its WAL and SHM files are binary, constantly rewritten, and meaningless in a diff.

### Decision

The database lives under `~/.sorage/state/`, and backup exports deterministic JSON and JSONL snapshots into the Vault instead.

### Alternatives considered

- Commit the SQLite file itself — rejected: every backup rewrites a large binary blob, conflicts are unresolvable, and WAL and SHM state is not portable.
- Keep the database inside the Vault but gitignored — rejected: one careless `git add -A` publishes it, and the restore story becomes ambiguous about which copy is authoritative.

### Consequences

- Git diffs of the backup are readable and reviewable.
- Restore reconstructs the database from snapshots rather than copying it (BKP-021).
- The database needs its own local snapshot mechanism under `~/.sorage/state/backups/`.

## ADR-0006: Git backs up current state and may preserve history

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

Backup runs unattended on a schedule, and an unattended process that resolves Git conflicts is a process that silently destroys data.

### Decision

Before backup, Sorage exports current snapshots and verifies current Artifacts, commits only managed paths, and pushes fast-forward only; it never force pushes, rebases, merges, resolves conflicts, or rewrites history.

### Alternatives considered

- Automated conflict resolution or force push to keep the remote green — rejected: unattended overwrite of a divergent remote is silent data loss.
- No Git integration at all — rejected: leaves the Vault with no off-machine recovery path, which is charter goal G-05.

### Consequences

- A divergent remote is a visible, manual failure rather than an invisible overwrite.
- Deleted content may remain reachable in prior commits, which deletion messaging MUST state (BKP-019).
- Snapshot, commit, and push outcomes are recorded separately in `backup_runs`.

## ADR-0007: Stabilize CLI and API before MCP

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

MCP would bind an external protocol to Handoff semantics that are still being proven, and every later change to those semantics would become a breaking change for MCP clients.

### Decision

The MVP delivers the CLI and the local HTTP API; MCP is deferred until the contracts and their real usage are stable.

### Alternatives considered

- Ship MCP inside the MVP — rejected: freezes an unproven contract and adds a third adapter to every domain change.
- MCP first with no CLI — rejected: AI sessions in this ecosystem drive tools through the shell, and a CLI is required for the discovery policy in ADR-0018.

### Consequences

- Agents integrate through `sorage ... --json` and the `use-sorage` skill in the MVP.
- The application layer stays free of MCP-specific types so the adapter can be added later without domain change.

### Amendment (2026-10-24): MCP deferral lifted for the messaging domains

Problem: this record deferred MCP until the contracts and their real usage were stable; [ADR-0034](#adr-0034-sorage-mcp-adapter-zero-write-reads-and-the-channel-rebuild) now adds `sorage mcp` for the messaging domains, so the deferral statement needs its dated lift. Decision: the deferral is lifted for the Handoff, Memo, Channel and Project-read domains under ADR-0034's conditions — the Handoff and Memo contracts are stable and versioned, EPIC-017 hardened the error semantics, real agent usage has been observed, and the Channel contract stabilizes with the EPIC-018 rebuild — while the record's core rule stands and is restated for the adapter: the application layer stays free of MCP types (the server is a CLI child-process adapter, not an in-process integration), and administration and User-admin operations remain CLI-only and unexposed through MCP. Alternatives considered and rejected: lifting the deferral for every domain at once, rejected because configuration, Vault, backup and administration surfaces have no stable cross-harness contract need and would widen the exposed surface; keeping the full deferral, rejected because sandboxed agents cannot message at all without the adapter and Master directed the capability before v0.1.3. Compatibility impact: additive — `sorage mcp` is a new command whose tools mirror existing CLI envelopes; no existing contract changes. Migration impact: none; global registration is a separate user-global setup step the server never performs. Required Source of Truth edits: the MCP requirements adopted in required-specification section 22, the new interface section 39, and this dated supplement. New or amended architecture decision: this amendment extends ADR-0007 in place and no new ADR number is introduced. Roadmap impact: TASK-124 implements `sorage mcp` under ADR-0034; no Task lifecycle changes here.

### Amendment (2026-11-20) for M10 Exchange

M10 extends the MCP lift to the Exchange domain. The CLI remains the single behavior owner and the application layer remains free of MCP types. See [ADR-0037](#adr-0037-exchange-as-a-separate-peer-collaboration-domain-in-m10).

## ADR-0008: Accepted, Declined, and Withdrawn are terminal

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

A handoff needs an end, and it needs more than one kind of end: the recipient may take the document, the recipient may refuse it, or the sender may recall it before anyone has read it.

An accepted Revision is a claim about a specific set of bytes, and that claim is worthless if the Handoff can later be edited.

### Decision

`accepted`, `declined`, and `withdrawn` are terminal review states. A terminal Handoff is immutable in Artifact content and Revision; a further document change uses a new Handoff, normally linked through `supersedesHandoffId`. The 2026-10-27 amendment below permits the M9 recipient-reporting exception without reopening review.

Retention operations — pin, unpin, archive, unarchive — and the deletion request, approve, and reject operations remain available and increment Row Version (LIFE-005, LIFE-017).

### Alternatives considered

- Allow reopening a terminal Handoff — rejected: destroys the meaning of "accepted Revision 3" and gives the audit trail no fixed point.
- Keep `accepted` as the only terminal state — rejected: leaves refusal and recall unrepresentable, which is one half of the `changes_requested` deadlock found in review.

### Consequences

- Every Handoff has a reachable end state without human intervention.
- `HANDOFF_TERMINAL` replaces the v0.3.0 `HANDOFF_CONSUMED` error code, and the event name `HANDOFF_ACCEPTED` no longer collides with it.
- Archiving is permitted only from a terminal state, which is now consistent rather than contradictory.

### Amendment (2026-10-27): recipient reporting after terminal review

ADR-0035 and HPR-005 amend the former Review Note immutability: general recipient comments remain replaceable after acceptance, decline, withdrawal, completion and archive. Accepted work also permits processing start/complete. Document bytes and acceptedRevision stay immutable, active requests cannot be created in terminal review, declined/withdrawn work cannot restart, and tombstones forbid reporting. Alternatives: preserve complete report immutability, rejected because it prevents the accepted completion-report goal; reopen document review, rejected because it destroys exact-document acceptance. Compatibility: intentional terminal/comment behavior change and expanded Handoff DTO. Migration: schema 12 and format 4 under interface section 40. No old acceptance is reinterpreted as completion.

## ADR-0009: Copy-only Artifact import

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

The sender's file belongs to the sender's workspace, and Sorage is a custodian of a byte-exact copy, not a filesystem manager.

### Decision

The MVP imports by copy only; the source file stays in place and unmodified, and the managed copy changes only through `revise`.

### Alternatives considered

- Move the source into the Vault — rejected: destroys the sender's working file and makes a failed send unrecoverable.
- Symlink or hardlink the source — rejected: later edits in the sender's workspace would silently mutate the custodied bytes and invalidate the recorded SHA-256.

### Consequences

- The recorded SHA-256 is a stable claim about what was handed off.
- Vault size is the sum of live Artifacts, duplicated per fan-out recipient.
- Import cost is one streaming copy plus one hash pass.

## ADR-0010: Deletion requires User approval

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

Any AI session running as this operating-system user can invoke the CLI, so an unapproved delete path would let one automated participant destroy another participant's evidence.

### Decision

Projects, Workspaces, and the User may request deletion; only the User approves or rejects it, approval detaches the current Artifact and Review Note and leaves a tombstone, and approving a pinned Handoff requires the distinct `--confirm-pinned <id>` argument.

### Alternatives considered

- Recipient-initiated immediate deletion — rejected: one agent could erase a handoff another agent is still working on, with no record of intent.
- No deletion at all — rejected: the Vault would accumulate obsolete and sensitive documents with no supported way to remove them.

### Consequences

- Deletion is two-phase and always leaves a tombstone plus an event.
- Pinned deletion needs two distinct confirmations, which cannot be satisfied by a single blanket `--confirm`.
- Deletion never claims to purge Git history.

## ADR-0011: Sorage is an Aquarium subtool with independent runtime identity

- **Status:** Superseded by ADR-0012
- **Date:** 2026-08-22

### Context

Sorage is maintained inside the Aquarium repository, whose existing `plugins/aquarium/` tree contains the Codex plugin and its skills. The document-handoff runtime needs a separate CLI, daemon, Web UI, local state, and release lifecycle. Mixing these boundaries would couple the Handoff domain to plugin implementation details and make later standalone or server deployment harder.

### Decision

Place all Sorage source under `tools/sorage/`. Use `Sorage` and `소라게` as product names, `sorage` as the binary, `~/.sorage/` as the local home, `SORAGE_HOME` as the test or advanced override, and `xyz.rootkernel.sorage` as the macOS service label. Roadmap governance uses global `EPIC-NNN` and `TASK-NNN` identifiers rather than a product-specific prefix.

Sorage core does not import from `plugins/aquarium/`. A future Aquarium skill adapter calls Sorage through the public CLI, local API, or application boundary and does not reimplement Handoff semantics.

### Alternatives considered

- A standalone repository from the start — rejected at the time as premature separation before any code existed; this is the alternative that ADR-0012 later adopts on evidence.
- Sorage as an `aquarium` CLI subcommand — rejected: couples the Handoff runtime to the plugin release lifecycle and to Codex plugin loading.

### Consequences

- Aquarium gains a coherent aquatic-creature subtool without turning Sorage into an `aquarium` CLI subcommand.
- Existing Aquarium plugin behavior remains isolated from Sorage implementation work.
- Sorage can be built, tested, packaged, and potentially extracted independently.
- Repository-level validation must cover both Sorage and the pre-existing Aquarium surfaces.

## ADR-0012: Standalone repository `irootkernel/sorage`

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

Placing Sorage inside the Aquarium repository breaks that repository's own release process in four independently verified ways.

Its commit gate `hooks/task_commit_gate.py:202-223` classifies a whole repository as a roadmap repository when a tracked path contains `roadmap` alongside lifecycle patterns, so adding a Sorage roadmap would force every Aquarium commit, including its own release commits, through the `task-commit` handler.

Its documentation validator `tests/validate.rb:1741` checks every `**/*.md` in the repository for hard wrapping and link resolution, and the v0.3.0 Sorage document set alone produced 40 violations on day one.

Its marketplace manifest declares `sparse_paths: []`, so every plugin user would clone the full Sorage source, and its task handler rejects external roadmap paths (`task-handler/SKILL.md:16`), which means documents and code must live in the same repository.

Every sibling tool in this ecosystem is already a standalone repository that Aquarium installs as development tooling, and the working copy's remote is already `git@github-irootkernel:irootkernel/sorage.git`.

### Decision

Sorage is a standalone repository, `irootkernel/sorage`, holding both its code and its Source of Truth.

Aquarium and its sibling tools are development tooling only and are never source dependencies (GEN-009, NFR-014); Sorage requires no change to any of them.

Runtime identity is unchanged: binary `sorage`, home `~/.sorage/` with `SORAGE_HOME` override, LaunchAgent label `xyz.rootkernel.sorage`, and global `EPIC-NNN` and `TASK-NNN` identifiers.

### Alternatives considered

- Keep Sorage under `tools/sorage/` inside Aquarium, as ADR-0011 decided — rejected: the commit gate, the repository-wide Markdown validator, the non-sparse marketplace clone, and the handler's external-roadmap rule each break independently.
- Split into a documentation repository plus a code repository — rejected: the task handler requires the roadmap and the code it governs to live in one repository, and two repositories would double the identifier and traceability surface.

### Consequences

- Aquarium's release process, validation suite, and marketplace payload are untouched by Sorage work.
- Sorage owns its own `Makefile`, CI, and release gates from the repository root (NFR-013, NFR-016).
- Sorage adopts the ecosystem Markdown rules voluntarily rather than by enforcement (NFR-015).
- Interoperability moves to a shipped `use-sorage` skill instead of an in-Aquarium handler (ADR-0018).

## ADR-0013: Intent-log storage protocol and unique Artifact path slots

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

The v0.3.0 path scheme `artifacts/<handoff-id>/current/<stored-name>` produces the same destination path when a revise supplies a file with the same name, which forces an in-place overwrite, contradicts the requirement to stage a new immutable Artifact, and loses the previous content permanently in the crash window.

The v0.3.0 create protocol renamed the staged file into its final path before committing the transaction; under WAL snapshot isolation another connection's garbage collector cannot see the uncommitted row, so it may legitimately conclude the file is unreferenced and delete it, leaving a committed Handoff with no bytes and no record of what happened.

Neither Node nor Bun exposes `flock`, and `open(..., 'wx')` was verified to work, so cross-process exclusion has to be built from `O_EXCL` lockfiles; all candidate SQLite drivers are synchronous, so a transaction callback containing `await` interleaves statements from different logical transactions on one connection.

### Decision

Every Artifact is stored at `artifacts/<handoff-id>/<artifact-id>/<stored-name>` with `storageKey` as the sole path authority, so no two Artifacts can ever collide.

Create, fan-out, revise, and deletion approval commit their `pending_fs_ops` intents in the same transaction as the domain change, execute the filesystem work afterwards, and clear the intents in a second transaction; every process drains outstanding intents idempotently at start, and garbage collection runs only after the drain and only outside a grace window.

Artifact durability follows write, `fsync(file)`, rename, `fsync(parent directory)`, then the commit that sets `materialized = 1`; `UnitOfWork.run` is synchronous and lint forbids `await` inside it; filesystem I/O never happens inside a transaction.

### Alternatives considered

- Rename before commit with an in-memory reservation held by the writer — rejected: the reservation is invisible to other processes and does not survive a crash, so it only works in the single-process model ADR-0001 abandoned.
- Rename after commit with no durable log — rejected: a crash between commit and rename leaves a row pointing at a missing file with no record of intent, which is unrepairable rather than merely incomplete.

### Consequences

- All-or-nothing fan-out becomes a pure database property; the N renames afterwards are replayable.
- Recovery is deterministic: source gone and destination present means done, both gone means integrity failure, and nothing is ever fabricated.
- Reads of a Handoff whose Artifact is not yet materialized return `ARTIFACT_MATERIALIZING` instead of a missing file.
- Seven crash points must be enumerated and tested by the fault-injection filesystem adapter.

### Amendment (2026-10-28): synchronous transaction enforcement

ADR-0036 replaces the literal `UnitOfWork.run` lint prescription. Production uses synchronous SQLite transactions, including typed `runInTransaction` callbacks that return `Result<T>` rather than promises. Strict types, relevant transaction/rollback and crash-recovery tests, and independent review protect the no-suspension and no-filesystem-I/O boundaries; the literal scanner did not prove them and is removed with its exclusive tests. Preserve the intent ordering, atomic domain/events/intents, durability and recovery guarantees above. This amendment changes no transaction or persistence contract.

### Amendment (2026-11-20) for M10 Exchange evidence and failure boundaries

Exchange working files use the synchronous intent protocol with Installation-state paths, as defined by SHR-005 and EXC-020. Preserve existing Artifact and Vault ownership, stage/activate ordering and visible integrity failures.

### Amendment (2026-12-27, ADR-0046, TASK-198): `artifact.maxBytes` abolished and `16 KiB` write routing

[ADR-0046](#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) removes the `artifact.maxBytes` upper size abort on streamed Handoff, Memo, Channel, and Exchange bodies while preserving the intent-log protocol, `fsync` durability order, and crash-recovery guarantees unchanged, and lowers new-write inline routing from `65,536` to `16,384` UTF-8 bytes so new `16,385..65,536`-byte text writes use two-phase activation (`SHR-005`) while pre-existing inline rows remain valid without repacking (`SHR-009`).

## ADR-0014: Review state machine extension

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

In v0.3.0 a Handoff in `changes_requested` could deadlock permanently: accept fails while a Note exists, the recipient may not delete the Note, the sender may not clear it without a successful revision, and an identical-content revise fails with `NO_CONTENT_CHANGE`, so a sender who correctly judges that no change is needed has no move at all.

The only documented escape, administrative Note removal, had no CLI command, no endpoint, and no event type, so it did not exist.

There was also no way to recall a handoff sent by mistake, no way to refuse one, and no way to ask a question without attaching a document, because the Handoff required a non-null current Artifact.

### Decision

The review state machine gains the terminal states `declined` and `withdrawn`, recipient withdrawal of the current Review Note whichever actor authored it, and a bounded sender no-change resolution — `revise --no-change --reason <text>`, at most one consecutive, tracked by `consecutiveNoChangeResolutions`.

Administrative removal becomes a real operation: `sorage review remove <id> --as-user --confirm`, `DELETE /api/v1/handoffs/{id}/review-note`, and the `REVIEW_NOTE_REMOVED` event.

Naming follows the new state set: `consume` becomes `accept`, `fetch` keeps its name, and Handoff and Project `restore` become `unarchive` so that `restore` names only disaster recovery.

### Alternatives considered

- Comment threads on a Handoff — rejected: charter goal G-03 keeps review semantics deliberately small at one current Note, and threads reintroduce a conversation system the ecosystem does not need here.
- An administrator-only escape hatch as the sole deadlock exit — rejected: it puts a human in the loop on every disagreement between two automated participants, which defeats the product goal.
- A nullable current Artifact so a Handoff can be question-only — rejected: it weakens the core invariant everywhere; `send --body <text>` materializes a Markdown Artifact instead.

### Consequences

- Every reachable state has a next move that does not require a human.
- The `withdrawn` transition is gated on both `firstFetchedAt` and `reviewEngagedAt` being null, so a document the recipient has already read or already reviewed cannot be silently recalled.
- Only `fetch` and the Web artifact-content endpoint set `firstFetchedAt`; `get` and the Web detail screen are pure reads that record nothing, so merely listing or inspecting a Handoff never forecloses withdrawal.
- Deletion approval requires a terminal state, so every tombstone is terminal and the tombstone rules are a strict subset of the terminal-state rules (LIFE-018).
- Terminal-state rules are uniform across three states and enforced by `HANDOFF_TERMINAL` (LIFE-017).
- The rename touches the CLI, the API, the event names, and the error codes at once, which is affordable only because no code exists yet.

## ADR-0015: Multi-binding, worktree-aware identity model

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

Git worktrees are in daily use on the target machine: `git worktree list` shows one for sanho, two for gaori under `/Users/draccoon/Workspace/Orca/worktree/`, and four for podway under `/private/tmp/podway-*`.

Under the v0.3.0 constraint `UNIQUE(projectId, installationId)` a Project has exactly one binding, so every one of those worktrees resolved to an Unregistered Workspace, which may send but may not receive — the review sessions that most need to receive a handoff were structurally excluded, and each worktree produced its own fragmented outbox.

Directory moves, unbinding, and flipping the unregistered-sender policy each silently downgraded a sender's identity with no error.

### Decision

A Project may hold many bindings on one Installation; the only uniqueness constraint is `UNIQUE(installationId, directory)`.

A binding of kind `git_repository` stores the git common directory, resolved with `git rev-parse --git-common-dir`, so every worktree of a registered repository resolves to that Project; nested bindings are legal, the deepest match wins, a `git_repository` binding beats a `directory` binding when both match, and two matches of the same kind at the same depth fail with `AMBIGUOUS_PROJECT` naming both Projects.

`--as <project-slug>` overrides working-directory resolution for a Project that has a binding, an unregistered send from inside or above a registered binding fails with `SENDER_IDENTITY_DOWNGRADE` unless `--allow-unregistered` is given, and working-directory resolution is documented as provenance rather than authorization.

### Alternatives considered

- One binding per Project, as in v0.3.0 — rejected: makes worktrees and multi-checkout layouts unusable as recipients, which is the common case on this machine.
- Register each worktree as its own Project — rejected: registry churn on every temporary worktree, and the outbox and inbox of one logical project fragment across ephemeral identities.
- Path-prefix resolution with no git awareness — rejected: a worktree path shares no prefix with the main checkout, so prefix matching cannot connect them.

### Consequences

- A Project's inbox is the same from any worktree of its repository.
- Identity loss becomes a loud failure with a named error code instead of a silent downgrade.
- `FORBIDDEN_ACTOR` is documented as a workflow guardrail, not an operating-system boundary (SEC-013, SEC-021).

## ADR-0016: Bun toolchain with `bun:sqlite` and Homebrew distribution

- **Amended:** 2026-11-12 — Master approved project-local runtime management: `.bun-version` owns Bun, `.node-version` owns development Node, and the exact TypeScript devDependency owns the compiler. A common launcher selects verified managed executables, including child processes; missing versions fail without system fallback. Metadata mirrors are synchronized explicitly. Vitest and TypeScript retain their observed Node execution, while the product and build scripts retain Bun. Alternatives: system PATH plus a prepare-only check leaves standalone and child execution unpinned; forcing all tools onto Bun adds an unrelated runtime migration; a global manager adds a prerequisite to this standalone repository. Product interfaces and stored data have no migration impact. Existing completed Tasks and historical qualification records remain unchanged; this directly approved maintenance has no active Task relationship. See the [toolchain guide](../implementation-tips/toolchains.md).

- **Status:** Accepted (distribution decision partially superseded by ADR-0023)
- **Date:** 2026-08-22
- **Amended:** 2026-09-01 — the pinned Bun version moved from `1.3.14` to `1.4.0` after the M3 MVP gate passed; the pin mechanics, storage, test runner, and distribution decisions below are unchanged, and the full verification gate including the reproducible-build check of `make package` was re-run green under the new pin.

- **Amended:** 2026-09-08 — the pinned Bun version moves from `1.4.0` to `1.4.2` to match the user's installed system runtime. The strict version gate remains in force; no product API, configuration, storage, migration, or roadmap lifecycle change is introduced. Validation uses the focused toolchain tests, `make test`, and `make package`.

### Context

v0.3.0 left the runtime, SQLite driver, test runner, and distribution mechanism entirely unspecified, while the ecosystem convention is TypeScript tested with Vitest executed through Bun and gated by a single `make test`.

Local verification showed the three-way conflict directly: Bun 1.3.14 does not provide `node:sqlite`, so a `node:sqlite` design cannot be tested under the ecosystem's own runner; `better-sqlite3` is a native `.node` addon that does not embed cleanly into a single compiled binary.

Distribution has the same constraint from the other side: a binary downloaded outside a package manager is quarantined by Gatekeeper, and an npm global install pushes a Node runtime requirement onto the user.

Sibling repositories pin their toolchain hard — podway's `Makefile:3-6` raises `$(error)` on a version mismatch — because an unpinned runtime silently changes SQLite and fsync behavior.

### Decision

The toolchain is Bun `1.4.2`, pinned in `.bun-version` at the repository root and mirrored in `package.json` `engines`, with `bun:sqlite` for storage, Vitest executed through Bun for unit, integration, and contract tests, Playwright for Web end-to-end from M2, `commander` for the CLI surface, comment-preserving `yaml` for configuration, and Vite with Preact for the Web application.

`make build` compiles with `bun build --compile` into `dist/sorage`; `make test` is the single verification gate and `make test-prepare` asserts the pinned Bun version; verification runs locally on macOS with no hosted CI service (the GitHub Actions workflow added in TASK-002 was removed by the owner's direction on 2026-08-24). ADR-0023 replaces only this decision's Homebrew distribution path and packaging metadata contract; the toolchain, build output, local verification, and ad-hoc signing choices remain in force.

The workspace is five packages — `core`, `adapters`, `cli`, `daemon`, `web` — with the domain and application boundary enforced by lint rather than by package count.

### Alternatives considered

- Node with `node:sqlite` — rejected: absent from Bun 1.3.14, so the ecosystem test runner could not execute the storage layer at all.
- `better-sqlite3` — rejected: a native module conflicts with single-binary distribution and adds a build toolchain requirement for every contributor.
- npm global install as the distribution channel — rejected: requires a user-side Node runtime and still leaves Gatekeeper quarantine unsolved for the compiled path.

### Consequences

- Comment preservation in `config.yaml` becomes achievable, which is why CFG-018 now requires it instead of disclaiming it.
- `bun:sqlite` is synchronous, which is what makes the synchronous `UnitOfWork` of ADR-0013 natural rather than awkward.
- Bun does not use libuv, so `F_FULLFSYNC` durability must be verified empirically in the foundation milestone.
- Twelve planned packages collapse to five, and the dependency boundary is enforced by a lint rule in `make test-prepare`.

### Amendment (2026-10-28): actual frontend and package boundaries

ADR-0036 replaces the Vite/Preact and fixed-five-package prescription. The Web UI remains a framework-free static SPA served by the daemon, with the current build-time asset embedding described in the amendment below. The unused `apps/web` placeholder and its incidental package/configuration assertions are removed. Keep the Bun pin, SQLite driver, strict types, actual dependency-direction checks and ADR-0023 distribution guarantees. Package count and a future framework choice are not product guarantees.

### Amendment (2026-11-25): checked browser assets

[ADR-0040](#adr-0040-separated-web-ui-assets-with-minimal-build-time-embedding) introduces deterministic Bun embedding of the browser TypeScript, CSS and HTML owned by the daemon. The compiled single binary retains the framework-free SPA and serves its assets without a runtime asset directory.

### Amendment (2026-12-26, ADR-0043, TASK-184): removal of bundled Web assets and browser E2E tooling

[ADR-0043](#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) removes the daemon browser source tree (`apps/daemon/src/web/`), the generated embedding (`apps/daemon/src/web-assets.generated.ts`), the asset build script (`scripts/build-web-assets.ts`), and Playwright/axe-core browser E2E tooling in milestone M13 (`TASK-186` and `TASK-187`). The pinned Bun `1.4.2` and managed Node toolchains, `bun:sqlite`, Vitest, `commander`, comment-preserving `yaml`, single-binary `bun build --compile`, `make test`, `make build`, `make package`, read-only OpenAPI drift checks (`bun run build:openapi -- --check`), and ADR-0023 distribution guarantees remain in force.

## ADR-0017: Browser authentication and the local network boundary

- **Status:** Accepted (amended 2026-12-16, 2026-12-26)
- **Date:** 2026-08-22

### Context

v0.3.0 mentioned Host and Origin validation only as advisory prose, never as a requirement, so a DNS-rebinding page could reach `GET /api/v1/handoffs/*` on the loopback daemon and read every Handoff; CORS and CSRF tokens do not stop reads.

The planned browser model was a same-origin session cookie plus a CSRF token, but a cookie is an ambient credential the browser attaches to any request it is tricked into making, and multipart upload is a simple request with no preflight.

No response carried `Content-Security-Policy`, `frame-ancestors`, or `X-Content-Type-Options`, and the configuration schema allowed binding to the name `localhost`, which can resolve off-loopback.

### Decision

The daemon validates the `Host` header against `{127.0.0.1:<port>, localhost:<port>, [::1]:<port>}` on every request before routing, and rejects anything else.

Sorage uses no cookies anywhere: `sorage web` opens the browser with a one-time secret in the URL fragment, the SPA exchanges it at `POST /api/v1/session` for a session token held in `sessionStorage`, and every request carries `Authorization: Bearer`.

Every response carries `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`; the API token is at least 32 random bytes, stored `0600`, compared in constant time, and rotatable with `sorage token rotate`; the bind-address enum is limited to `127.0.0.1` and `::1`.

### Alternatives considered

- Cookie session plus CSRF token, as in v0.3.0 — rejected: the cookie is attached automatically by the browser, multipart uploads bypass preflight, and none of it prevents a rebinding read.
- No Web authentication because the daemon is loopback-only — rejected: DNS rebinding turns any page the User visits into a reader of every Handoff.

### Consequences

- The entire CSRF token mechanism is removed rather than hardened, because there is no ambient credential left to forge.
- A fragment secret never reaches the server in a request line and never lands in logs or history.
- The Host allowlist keeps the name `localhost` for the browser's `Host` header while the bind enum does not, and the two lists are deliberately different.

### Amendment (2026-12-16, ADR-0042, TASK-177)

[ADR-0042](#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) adds a same-UID Unix domain socket listener (`<SORAGE_HOME>/run/daemon.sock`, `0700` directory and `0600` socket) beside the loopback TCP listener in milestone M12. Connections arriving on the socket listener form the bearer-free `client` authenticated context (determined solely by transport, never by a header), validate the `Host` header against the exact portless literal `localhost` before routing (`421 HOST_NOT_ALLOWED` on any other value), refuse every `local_only` operation before any effect, and retain `SEC-018` security response headers and cookie absence. The loopback TCP listener retains its port-bound `Host` allowlist `{127.0.0.1:<port>, localhost:<port>, [::1]:<port>}`, Installation API token, and cookie-free browser sessions unchanged.

### Amendment (2026-12-26, ADR-0043, TASK-184)

[ADR-0043](#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) removes `sorage web`, the one-time URL fragment secret, `POST /api/v1/session`, and the `session` bearer context kind in milestone M13 (`TASK-185`, superseding `RUN-012`, `SEC-003`, and `SEC-019`). The local network boundary and security headers remain intact: loopback TCP validates `Host` against `{127.0.0.1:<port>, localhost:<port>, [::1]:<port>}` before routing (`421 HOST_NOT_ALLOWED`), requires `Authorization: Bearer` carrying the `0600` Installation API token (`state/api-token`, constant-time compared, rotatable via `sorage token rotate --as-user`), emits `SEC-018` security headers on every response, and uses no cookies anywhere; the UDS listener retains its transport-bound `client` context, portless `Host: localhost` gate, and `local_only` refusal unchanged.

### Amendment (2026-12-27, ADR-0046, TASK-198): retained HTTP buffered heap guards

[ADR-0046](#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) lifts upper byte-size caps on streamed file-path and Memo multipart `body` ingestion while explicitly retaining `MAX_JSON_BODY_BYTES` (`1 MiB`), `MEMO_REQUEST_BYTES` (`512 KiB`), and multipart `meta`/header/preamble/framing bounds (`512 KiB` / `64 KiB`) as daemon heap-protection guards; `Host`, authentication, and `SEC-018` headers remain unchanged.

## ADR-0018: Ecosystem interoperability through a shipped `use-sorage` skill

- **Status:** Accepted
- **Date:** 2026-08-22

### Context

Notifications, MCP, and in-Aquarium handlers are all out of scope, which left the discovery loop open: nothing gives a recipient's AI session a reason to run `sorage inbox`, so the charter's central claim that the recipient discovers work through its inbox had no trigger.

The established ecosystem pattern is that each tool ships `skills/use-<name>/` in its own repository and the shared development setup installs it, which is how the sibling tools solve exactly this problem.

A separate public handoff handler inside Aquarium is not merely unbuilt; it was explicitly rejected there, recorded in commit `56c297e` as a rejected alternative.

"Handoff" is also the fourth use of that word in this ecosystem, after plan handoff, a `handed_off` task state, and writer handoff files.

### Decision

Sorage ships `skills/use-sorage/SKILL.md` in this repository from milestone M1. As amended on 2026-09-08, broker operations start only on explicit user request (GEN-014). Inbox and outbox checks report results without processing Handoffs; processing and `inbox --wait [--timeout <s>]` require requests covering that work. Authorized work continues to completion, and later unrelated work does not resume discovery. Requested Sorage project setup ensures `.sorage/` is ignored in `.gitignore` by default without duplicating existing entries (HND-026); the CLI does not edit project ignore files automatically.

The Podway `ExternalReference` artifact slot is the named integration seam for tools that need to reference a Handoff; plan handoff, writer handoff, and documentation sync in sibling tools are adjacent concerns and explicitly out of scope.

The entity keeps the name "Handoff", and the interoperability documentation states the distinction from the other uses.

### Alternatives considered

- An `$aquarium:handoff` handler inside Aquarium — rejected: already rejected in Aquarium commit `56c297e`, and it would require changing a repository Sorage must not change (GEN-011).
- Renaming the entity to avoid the ecosystem collision — rejected: Sorage is the tool that owns this concept, and the other three uses are internal mechanisms of their own tools.
- Keeping session-start and per-task checks — rejected in the 2026-09-08 amendment: this causes repeated unsolicited broker operations during ordinary coding work.
- Treating `.git/info/exclude` as an equal setup default — rejected in the amendment: `.gitignore` records the derived-state policy for every checkout.
- Automatically editing `.gitignore` from the CLI — rejected in the amendment: the requested change belongs to agent setup guidance and requires no new CLI file mutation.

### Consequences

- The discovery loop closes inside milestone M1 with no daemon, no notifications, and no MCP.
- Adoption is a policy statement in a skill file rather than an enforced hook, which is a documented limitation. Users explicitly initiate discovery; pending items do not interrupt unrelated work.
- The 2026-09-08 amendment changes agent policy only: no CLI/API, configuration validation, storage, or migration changes. The configuration schema's `handoff.inboxMarker` description is aligned with HND-026; this documentation-only schema diff is non-breaking and changes no keys, types, defaults, or accepted values. Existing installed skills and repository instructions need a separate update before the new policy takes effect there.
- Required SOT edits cover GEN-014, HND-026, this decision, operational guidance, the configuration schema description, product context, skill acceptance, and the corresponding `TASK-039` acceptance wording. Roadmap identities, lifecycle statuses, and active pointers are unchanged; no new delivery unit is introduced for this documentation amendment.
- The optional `handoff.inboxMarker` configuration key exists as a secondary, default-off discovery aid.

### Amendment (2026-11-20) for M10 Exchange

Sorage ships start-exchange and join-exchange as independently usable local policies with identical bundled guidance. Existing use-sorage ownership continues. See [ADR-0037](#adr-0037-exchange-as-a-separate-peer-collaboration-domain-in-m10).

### Amendment (2026-12-27, ADR-0045, TASK-194): five-skill taxonomy

From milestone `M15`, Sorage ships five standalone coding-host skill directories: `use-sorage` (focused Handoff, Project Memo, and Project lookup), `supervise-channel` (Supervisor/`main`), `report-channel` (Worker/Judge), `start-exchange`, and `join-exchange`. `GEN-011`, `GEN-016`, and `GEN-020` bind all five skills; `GEN-015` remains unchanged. See [ADR-0045](#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration).

## ADR-0019: Three milestones and roadmap governance

- **Status:** Accepted (release-tag naming partially superseded by ADR-0023)
- **Date:** 2026-08-22

### Context

The v0.3.0 roadmap was 105 sequential tasks in which the first end-to-end handoff appeared at task 64, or 61% of the way through, and the CLI foundation landed at task 60 after fourteen tasks had already shipped CLI commands, guaranteeing rework.

There was no MVP cut line at all — 222 MUST requirements and 3 SHOULD requirements were all in scope for one release — and the active task status was stored in three places at once, which drifts on the first edit.

A single active slot occupied by a task `In Review` also made it impossible to separate an implementation session from a review session, and review findings had nowhere to land.

### Decision

The MVP is delivered in three milestones with independent release gates: M1 CLI core, M2 daemon with local HTTP API and Web UI, and M3 Git backup, restore, scheduler, LaunchAgent, and packaging.

The roadmap allows one task `In Progress` plus one task `In Review`, uses Definition-of-Done tiers Chore, Standard, and Contract, and keeps every status pointer in a single "Active pointer" section.

The authority order has ten ranked levels — `../specs/required-specification.md`, accepted ADRs, `../architecture/README.md`, `../specs/interfaces-and-operations.md`, `../specs/security-reliability.md`, `../specs/testing-and-acceptance.md`, `../specs/traceability.md`, `../roadmap/README.md`, `../implementation-tips/README.md`, then examples and schemas — while `../product/README.md` and `../todo/future-work.md` are non-normative context.

The task table carries `Milestone`, `Requirements`, and `Design Gate impact` columns, and Epic and Task identifiers are immutable once committed.

### Alternatives considered

- A single strict active slot, as in v0.3.0 — rejected: implementation and review cannot overlap, and a review finding has no slot to occupy.
- Unrestricted parallel tasks — rejected: loses the single-writer discipline the roadmap depends on and reintroduces the status drift this decision exists to remove.

### Consequences

- The full `send → inbox → review set → revise → accept` loop is reachable by roughly task 30 of about 60.
- Each milestone has an observable release gate, and the MVP is complete only when the M3 gate passes.
- Every requirement carries a milestone, so scope is a column rather than an argument.
- Task status lives in exactly one place, which keeps status-only edits reviewable.

ADR-0023 renames the three internal milestone snapshots to `M1`, `M2`, and `M3` and separates those local historical labels from the first public product release tag. The three-milestone scope, gates, governance, and task history in this decision remain in force.

### Amendment (2026-10-28): proportionate verification

ADR-0036 and governance section 18.1 adopt focused verification/review and reuse of still-applicable evidence, with one complete gate on the final integrated candidate and affected reruns after invalidation. The sequential lifecycle, independent Reviewer, Definition-of-Done classes, canonical status owner and exact commit boundaries remain. Earlier completed gate records retain their historical scope.

## ADR-0020: A binding requires a working tree, so a bare Git repository cannot be bound

- **Status:** Accepted
- **Date:** 2026-08-28

### Context

Section 22.1 defines the workspace root of a `git_repository` binding as the main working tree, that is the parent of the stored git common directory. The EPIC-003 cold validation accepted the residual risk that the Source of Truth never defined binding a bare repository: a bare repository's common directory is itself, it has no parent working tree, and the downgrade guard that ships with `send` (PRJ-019) would evaluate a workspace root derived from a path with no meaning. EPIC-005 must settle the semantics before the guard ships with `send`.

### Decision

A directory binding must name a working tree. `project add` and `project bind` refuse a directory that is a bare Git repository with a `CONFIG_INVALID` error naming the reason and the recovery of binding a non-bare clone, and the workspace root of every `git_repository` binding is therefore always a real directory. Section 22.1 of `../architecture/README.md` records the same rule normatively.

### Alternatives considered

- Allow bare-repository bindings and define the workspace root as the bare directory itself | a bare repository holds no working files, so a sender workspace rooted there can never source a document, while the fold of every future worktree question would still be undefined.
- Allow bare-repository bindings and leave the workspace root undefined for them | an undefined root makes the two-case downgrade guard of section 22.3 unanswerable exactly where it must decide.
- Reject at send time instead of bind time | the guard would then depend on runtime state that configuration already had, and the invalid binding would sit accepted in the registry until the first send fails.

### Consequences

- The workspace-root derivation stays total: the parent of a stored common directory is always a real working tree.
- Binding a bare repository fails with a clear configuration error instead of an undefined workspace identity at send time.
- A user who keeps documents in a bare repository's sibling checkout binds that checkout, which is the directory the working tree actually lives in.

## ADR-0021: Handoff lists filter by inclusive `updatedAt` bounds carried in the cursor contract

- **Status:** Accepted
- **Date:** 2026-08-31

### Context

WEB-003 requires Handoff lists to support sender, recipient, state, retention, and date filters. The EPIC-007 cold validation recorded the residual that the date filter had no contract to ride on: section 19's cursor filter set named only state, sender, recipient, and the two retention toggles, so offering a date filter would have been a material change to the versioned pagination contract, and the settlement was deferred to an EPIC-009 task before the M3 release could claim WEB-003 fully met.

### Decision

The shared cursor filter set of section 19 gains two inclusive bounds, `updatedSince` and `updatedUntil`, each an ISO-8601 UTC instant matched against `updatedAt`. The bounds are part of the cursor's filter hash, so a cursor minted under one bound set fails with `CURSOR_INVALID` under another, exactly like every other filter. The CLI exposes them as `--updated-since` and `--updated-until` on `inbox` and `outbox`, the HTTP listing accepts them as query parameters, and the Web list view offers them as URL-addressable inputs that survive a reload. A bound that is not a well-formed UTC instant, or a `since` later than its `until`, fails validation with `CONFIG_INVALID` before any listing runs.

### Alternatives considered

- Filter on `createdAt` instead of `updatedAt` | the listing's sort and cursor keyset are `updatedAt`, so a createdAt bound could exclude rows the cursor still pages through and split one logical page across both sides of the bound.
- Exclusive bounds | an exclusive upper bound silently drops the row a user watching "today" most likely means, and inclusivity matches how the state and retention filters treat their boundary values.
- A local-date shorthand like `2026-08-31` resolved against the daemon's zone | the daemon's zone is not the user's zone, and WEB-003 never promised wall-clock semantics, so the contract keeps one unambiguous instant shape.

### Consequences

- WEB-003's date filter rides the same cursor, CLI, HTTP, and Web surfaces as every other filter, with no second pagination path to maintain.
- The section 19 amendment is a reviewed, re-keying contract change: the cursor filter hash gains the two bound keys even when they are absent, so cursors minted before the change stop validating and fail `CURSOR_INVALID` after the upgrade. Cursors are short-lived pagination tokens that the contract already frees from surviving a Sorage upgrade, so the re-key rides that established boundary.
- Clients wanting a wall-clock range convert to UTC instants themselves, which keeps the server free of timezone configuration.

## ADR-0022: CLI version reporting uses the ecosystem compact object and `v` prefix

- **Status:** Accepted
- **Date:** 2026-09-01

### Context

Sorage's version command returned a product and protocol summary in the common CLI success envelope, while sibling ecosystem tools expose a short human identity and a compact standalone JSON object. Release automation and operator probes benefit from one predictable pair of fields, but Sorage's daemon record, HTTP DTOs, and package manifest already use the shared bare semantic version and must not acquire a presentation prefix.

Changing the JSON shape removes `ok`, `data`, `meta.requestId`, and `protocolVersion` from this command, so it is a breaking change to the versioned CLI JSON contract even though it does not change stored data or the HTTP protocol.

### Decision

`sorage version` prints exactly `sorage v<version>` followed by one newline. `sorage version --json` prints exactly the compact standalone object `{"name":"sorage","version":"v<version>"}` followed by one newline and writes no diagnostic to standard error. Both forms remain available before initialization.

The `v` prefix belongs only to these CLI presentation values. The shared runtime source and the package manifest, daemon record, health endpoint, and version endpoint continue to report the bare semantic version. The command has no runtime dependency on another ecosystem tool.

### Alternatives considered

- Keep the common success envelope and add the ecosystem fields inside `data` | consumers would still need a Sorage-specific extraction path, defeating the format alignment.
- Preserve protocol and build-tool versions in the output | those values describe separate compatibility and build concerns and make a simple product-version probe unstable.
- Prefix every version surface with `v` | this would needlessly break daemon and HTTP consumers and would mix presentation syntax into the canonical runtime value.

### Compatibility and migration

The CLI JSON change is breaking: consumers must replace reads of `data.version` with the top-level `version` field and accept its `v` prefix; consumers that need the numeric semantic version may remove that single prefix. No configuration, database, Vault, HTTP, protocol DTO, or package-data migration is required.

### Consequences

- Human and JSON version probes match the ecosystem format byte for byte.
- The version command is a documented exception to the common CLI JSON envelope.
- Daemon, HTTP, and package version contracts remain unchanged and continue to compare against the shared bare runtime version.

## ADR-0023: Public v0.1.0 identity and GitHub Release distribution

- **Status:** Accepted
- **Date:** 2026-09-02
- **Supersedes in part:** ADR-0016 distribution and package-metadata decision; ADR-0019 release-tag naming

### Context

The completed MVP used product versions `0.1.0`, `0.2.0`, and `0.3.0` as labels for three private delivery milestones. None of those snapshots was pushed or published, so exposing the finished product first as `v0.3.0` would imply two public releases that never existed. The same pre-publication history selected Homebrew, but there is no tap in scope and the first supported artifact is only Apple Silicon macOS.

The Source of Truth document version `0.4.0`, API namespace `/api/v1`, configuration schema version, database schema version, and Vault marker schema version identify independent contracts. Rebaselining the public product version must not change any of them.

### Decision

The private delivery snapshots are named `M1`, `M2`, and `M3`. Their existing commits may be retained only as local annotated tags with those exact names; they are not public product releases. The first public product version is `0.1.0`, presented as `v0.1.0` only where the CLI and Git tag contracts already require the `v` prefix.

The initial distribution channel is a GitHub Release. `make package` retains the signed `dist/sorage` source-install output and additionally produces these Apple Silicon macOS release candidates from the same signed bytes:

- `dist/sorage-v0.1.0-darwin-arm64`
- `dist/sorage-v0.1.0-darwin-arm64.sha256`
- `dist/sorage-v0.1.0-darwin-arm64.manifest.json`

The checksum file is exactly `<sha256>  <filename>` plus one newline. The manifest records `version`, `revision`, `target`, `binary`, `sha256`, `reproducibleUnsignedDigest`, and `signature`; `binary` is the asset basename and `target` is `darwin-arm64`. Publication remains a separate task after the reviewed revision, checksum, hosted Release target, and downloaded bytes agree.

### Compatibility and migration

The product-version rebaseline is breaking for consumers that compare version ordering or expect the private `0.3.0` identity. The CLI text and JSON shapes remain compatible with ADR-0022, and HTTP DTO shapes, `/api/v1`, protocol schemas, and stored-data formats do not change. No configuration, database, Vault, HTTP, or protocol migration is required.

### Alternatives considered

- Publish the first release as `v0.3.0` — rejected: it represents internal milestone labels as public release history that never occurred.
- Create and publish a Homebrew tap first — rejected: it expands the release boundary into another repository and adds an unverified distribution system before the first asset exists.
- Rename the Source of Truth, API, or storage schemas to `0.1.0` — rejected: those are independent compatibility identities, not product SemVer.

### Consequences

- Public version probes, workspace manifests, daemon surfaces, and release metadata converge on `0.1.0` without changing their data shapes.
- The first release supports only `darwin-arm64`; Intel macOS, Linux, Homebrew, notarization, and Developer ID signing remain unclaimed.
- Commit, push, tag, hosted Release creation, and verification of a fresh hosted download remain separate authorization and evidence gates in TASK-078.

## ADR-0024: Post-MVP milestone M4 and CLI Handoff detail reads

- **Status:** Accepted (amended 2026-09-10 by ADR-0025)
- **Date:** 2026-09-09
- **Amends:** ADR-0018 (skill processing sequence); ADR-0019 (milestone series after the MVP)

### Context

The M3 MVP release gate and the public `v0.1.0` identity are complete. The primary actor is still an AI session that drives Sorage through `sorage … --json` without a daemon (ADR-0001, ADR-0007). HTTP already exposes the current Review Note and the bounded metadata timeline as `GET /api/v1/handoffs/{handoffId}/review-note` and `GET /api/v1/handoffs/{handoffId}/events`, and the Web detail view renders both (WEB-004). The CLI does not: `sorage get` is metadata only, `sorage review` can set, withdraw, or remove a Note but cannot read one, and no command lists events. A sender session that sees `changes_requested` therefore cannot read the feedback it is asked to answer unless it starts the daemon and calls HTTP.

`scripts/sot-check` and the Task start checklist accept only `M1`, `M2`, and `M3`. New requirements cannot be dated `M1` without claiming they belonged to a closed gate, and dating them `M3` would reopen the MVP gate after `TASK-078`.

Folding the Note body into `sorage get` would change the existing CLI JSON envelope and would make the public Handoff representation carry content that HND-020 does not list.

### Decision

Post-MVP work uses milestone identifiers `M4` and above. `M1`, `M2`, and `M3` remain closed. Source of Truth document version `0.5.0` records this amendment; product SemVer, `/api/v1`, configuration schema `1`, database schema `1`, and Vault schema `1` stay independent.

The CLI grows two read commands that call the same application use cases as the HTTP detail surface and that record nothing:

- `sorage review show <handoff-id>` returns the current Review Note or JSON `null`.
- `sorage events <handoff-id>` returns the bounded recent metadata timeline, newest first, including for a tombstone, and never carries Artifact bytes.

`sorage get` stays metadata only. Neither command is a fetch: they do not set `firstFetchedAt` and they do not increment Row Version.

The shipped `use-sorage` skill keeps GEN-014. When Handoff processing is requested and a Review Note exists, it instructs the acting session to read that Note through `review show` before `revise`. A requested inbox or outbox check still reports only the requested box.

### Alternatives considered

- Enrich `sorage get --json` with `reviewNote` and `events` | rejected: it changes the frozen get envelope, mixes the HND-020 public representation with detail resources the HTTP API already split, and makes a metadata read pay for a 50-event timeline.
- Append the work to `EPIC-009` as further `M3` Tasks | rejected: every member Task of that Epic is terminal, and dating new requirements `M3` would reopen a passed MVP gate.
- Date the new requirements `M1` | rejected: `sot-check` would then require an `M1` citing Task, which cannot be added after `EPIC-006` closed.
- Defer the timeline command and ship only `review show` | rejected: the HTTP and Web detail surfaces already pair the two reads, the use case `readHandoffTimeline` already exists, and a second identical CLI wiring is cheaper than a later contract change.
- Teach agents to call the local HTTP API for the Note | rejected: ADR-0001 requires the CLI loop to work with no daemon, and GEN-014's skill is a CLI policy.
- Open the Note automatically on an outbox check | rejected: GEN-014 limits a check to reporting the requested box.

### Compatibility and migration

The CLI JSON change is additive and non-breaking: new commands gain new goldens, and the `sorage get` snapshot is unchanged. No configuration, database, Vault, HTTP, or protocol DTO migration applies. Installations pick up the commands by upgrading the binary. The skill file in this repository changes in the M4 skill Task; copies installed elsewhere need a separate update before agents follow the new sequence.

### Consequences

- Milestone `M4` is the first post-MVP release gate and closes after `EPIC-010`.
- `core` already implements `readReviewNote` and `readHandoffTimeline`; M4 work is CLI wiring, contract goldens, the skill sequence, and the sender journey.
- Findings that block the M4 gate append to `EPIC-010`, not to `EPIC-009`.
- ADR-0025 opens milestone `M5` after this gate closes and does not reopen `M4`.

### Amendment (2026-10-27): retained recipient-comment reads

ADR-0035 keeps get/list metadata body-free and keeps events metadata-only. Legacy review show and hasReviewNote now project only active change requests; comment show exposes the one retained comment independently, including older-Revision and terminal feedback. Resolution retains text without making it an active request. Alternatives: expose all retained text as an active Note, rejected because old callers would infer requested changes; embed the body in get, rejected because it breaks the established metadata/resource boundary. Compatibility and new CLI/HTTP/MCP contracts are classified in interface section 40.6; schema 12/format 4 preserves current feedback without inventing removed history.

### Amendment (2026-12-27, ADR-0046, TASK-198): configurable `sorage events` limit

[ADR-0046](#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) keeps `50` as the default `limit` on `readHandoffTimeline`, CLI `sorage events`, MCP `handoff_events`, and HTTP `GET /api/v1/handoffs/{id}/events` while accepting an optional positive safe-integer `limit` with no upper ceiling; metadata-only, newest-first, zero-write, and participant-gate semantics remain unchanged.

## ADR-0025: Post-MVP milestone M5 and Web User body compose

- **Status:** Accepted (amended 2026-12-26)
- **Date:** 2026-09-10
- **Amends:** ADR-0024 (milestone series after `M4`)

### Context

A human can already send a short request without a file through `sorage send --title <t> --body <text>`, including from an unregistered workspace when `--allow-unregistered` is supplied (HND-023, PRJ-019, UC-02). The Web compose form cannot: `POST /api/v1/handoffs/upload` requires a file part, the SPA refuses an empty file input, and the JSON `--body` path is `POST /api/v1/handoffs/import-path`, which is CLI-token-only because it carries a filesystem path (API-004).

The browser session is User-admin context (architecture §2.3, UC-04). Unregistered identity is `SHA-256(installationId + "\n" + normalizedWorkspacePath)` and exists so a later bind can inherit sender authority. A compose form has no working directory, so offering unregistered identity would invent provenance the operator did not stand in and would need a Web analogue of the downgrade guard.

`scripts/sot-check` and the Task start checklist accept only `M1` through `M4`. New Web-creation requirements cannot be dated `M2` without reopening the closed daemon-and-Web gate, and dating them `M4` would reopen `EPIC-010` after its gate closed.

The charter still excludes a ticket tracker: one Handoff, one current Artifact, one current Review Note.

### Decision

Post-MVP work after `M4` uses milestone identifier `M5` for Web User body compose. `M1` through `M4` remain closed. Source of Truth document version `0.6.0` records this amendment; product SemVer, `/api/v1`, configuration schema `1`, database schema `1`, and Vault schema `1` stay independent.

The Web compose form gains inline Markdown body text, mutually exclusive with file upload by field presence (WEB-019). The shipped form's sender is the User; this records the M2 implementation rather than adding a picker. `POST /api/v1/handoffs/upload` treats a file part and a `body` field as XOR by presence, rejects both, neither, a duplicate `body`, or a `body` that is empty after trimming, streams a present `body` to disk under `artifact.maxBytes` with the same mid-stream abort and spool cleanup as a file, and materializes it through the HND-023 Markdown Artifact rule (API-013). `allowUnregistered` stays false. The form does not offer a Project-sender picker, unregistered-workspace identity, or an `--allow-unregistered` analogue, and a file submit omits the `body` part. The body field is a compose control, not an embedded Artifact editor (WEB-017).

The resulting object remains a Handoff. No ticket entity, board, or comment thread is introduced.

### Alternatives considered

- Call the feature a ticket and add tracker semantics | rejected: the charter excludes a ticket tracker, and G-03 keeps review at one current Note.
- Send as `unregistered_workspace` from the browser, with a path field and an allow-unregistered confirmation | rejected: unregistered identity is cwd provenance; the browser has none, and faking a path would mis-attribute later outbox inheritance.
- Date the work `M4` and append it to `EPIC-010` | rejected: every member Task of that Epic is terminal, and dating new requirements `M4` would reopen a passed gate.
- Date the work `M2` and reinterpret WEB-007 as allowing a missing file | rejected: WEB-007 is an M2 file-upload requirement; stretching it is a silent material change to a closed gate.
- Add a new JSON create route for browser body-only sends | rejected for this Epic: the upload endpoint already creates Handoffs for the User; extending it with a `body` field keeps one create path. A second route remains available later if the multipart parser cannot treat a text field honestly.
- Ship a Project-sender picker on the same form | rejected for this Epic: the shipped compose path is already User-only; WEB-007 requires upload creation, not a sender picker; a picker remains unshipped residual work outside EPIC-011.
- Buffer `body` as an ordinary multipart text field | rejected: the parser already caps unseen-boundary text at 64 KiB in memory, which is a different limit from `artifact.maxBytes` and would violate NFR-005 if raised.

### Compatibility and migration

The HTTP change is additive: an existing file-only multipart upload keeps working when it omits a `body` field. A present `body` field is new. The Web compose sender remains the User; this corrects the M2 form description to match the shipped path rather than changing actor provenance. No CLI, configuration, database, Vault, or protocol DTO migration applies. Installations pick up the form by upgrading the binary that serves the Web assets.

### Consequences

- Milestone `M5` is the next post-MVP release gate and closes after `EPIC-011`.
- Findings that block the M5 gate append to `EPIC-011`, not to `EPIC-010`.
- CLI `send --body` and unregistered-workspace sends are unchanged.
- `TASK-083` is the documentation-adoption Chore; `TASK-084` implements the streamed upload XOR, the compose textarea, and the upload contract fixtures.

### Amendment (2026-12-26, ADR-0043, TASK-184): Web compose UI and upload route retired under Item 14 Option A

[ADR-0043](#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) supersedes both `WEB-019` and `API-013` in milestone M13 (`EPIC-027`), retiring the bundled Web compose form and `POST /api/v1/handoffs/upload` (`handoff.upload`) in `TASK-185` under Master's 2026-12-16 Item 14 Option A disposition (`R2-10`, `R3-03`). Human and agent Handoff authoring stays on CLI/MCP (`sorage send --body`/`--file`, `handoff_send`), while loopback API-token HTTP body/path creation remains available via `POST /api/v1/handoffs/import-path` (covered by re-homed `AJ-18` in `TASK-187`) and `multipart-engine.ts` / `memo-multipart.ts` stay intact for Memo multipart (`POST /api/v1/memos`, `PATCH /api/v1/memos/{id}`).

## ADR-0026: Project archival and atomic binding replacement in M6

- **Status:** Accepted
- **Date:** 2026-09-25
- **Amends:** ADR-0025 (post-MVP milestone series) and the Project command actor rule of CLI-019

### Context

Project retirement currently requires the explicit User flag even though Sorage is a single-user local tool and the Project slug already identifies the administrative target. Archiving blocks new recipients but lets an archived Project create new outgoing Handoffs. Moving a registered directory requires separate bind and unbind commands, which exposes an intermediate identity and leaves derived inbox markers at the old location. M5 closed after EPIC-011, so these changes belong to a new gate.

### Decision

M6 adds an atomic `project rebind <project> --from <recorded-path> --to <existing-path>` command and closes after EPIC-012. Source of Truth version 0.7.0 records the amendment; product SemVer, /api/v1, configuration schema, database schema, and Vault schema remain independent. Rebind updates one Project Binding in a single SQLite transaction, preserves the binding and Project UUIDs, validates the target under the existing binding rules, and appends `PROJECT_BINDING_REBOUND` with the old and new directory and kind. It does not move files or rewrite historical snapshots or append-only events. An unchanged normalized target is a no-op. The optional derived inbox marker is written at the new binding and a recognized old marker is removed after commit only while no current binding owns its path. The marker refresh and cleanup share `inbox-marker.lock` across processes so a concurrent Handoff update cannot recreate a retired marker after cleanup; marker failures warn without rolling back the authoritative binding.

`project archive` and `project unarchive` imply User context in the CLI and their HTTP routes, so no explicit `--as-user` or `asUser` is needed for these two operations; old explicit invocations remain accepted. They record `actorKind = user`. An archived registered Project cannot be a sender or recipient of a new Handoff, including under a concurrent archive. Existing Handoff processing and exact idempotency replay remain available.

### Alternatives considered

- Physically delete Projects and related Handoffs | rejected: Master selected archival, and PRJ-011 preserves historical identities.
- Require `--as-user` for Project archive and unarchive | rejected: it adds no authentication in a single-user installation and obscures a simple Project lifecycle command.
- Rebind as sequential `bind` then `unbind` | rejected: a failed second step leaves two identities and forces callers to coordinate marker updates.
- Move the Project directory within `rebind` | rejected: Master chose registry-only path replacement; file and Git operations belong to the caller.
- Rewrite old path snapshots and events | rejected: it would falsify historical provenance and conflict with the append-only ledger.

### Compatibility and migration

The new CLI command, Project event type, and implicit User context are additive to the wire surfaces; existing `--as-user` and `asUser` requests continue to work. The exact `PROJECT_ARCHIVED.recovery.suggestedCommand` JSON value changes and is breaking for clients that compare that text; HTTP DTO shapes remain non-breaking. Rejecting new outgoing Handoffs from an archived Project is an intentional behavior change. Retained send idempotency records written before sender-aware hashing remain replayable when the stored Handoff sender matches the current sender or the same Workspace was subsequently registered as a Project. The Project Binding row is updated in place, so no database, configuration, Vault, or protocol migration is required. Current backup snapshots reflect the new binding at their next generation; old Git commits are not rewritten.

### Consequences

- EPIC-012 contains a Source of Truth adoption Task and one Contract implementation Task, then closes the M6 gate after AJ-19.
- The Project archive and unarchive HTTP routes use User provenance regardless of request-body actor fields; other routes retain their existing actor contracts.
- `project rebind` is a CLI command over a shared application use case; it does not introduce an HTTP path-change route or a Web control.

## ADR-0027: Project Memos as a separate domain in M7

- **Status:** Accepted
- **Date:** 2026-09-26
- **Amends:** The post-MVP milestone series and the Handoff-only domain scope. Earlier Handoff lifecycle decisions and accepted historical records remain unchanged.

### Problem

The User needs to leave a project-scoped reminder before a restart or absence, find only those reminders later, and close a handled or obsolete item. A User-to-Project Handoff can carry the same text but implies directional delivery, recipient review, exact Revision acceptance, and a next actor. A Codex hook journal would instead duplicate runtime history planned in Dolgorae/Gul and would still not establish that an Epic validator actually completed.

### Decision

Adopt Project Memo as a separate domain under M7, with Source of Truth version 0.8.0. [MEM-001 to MEM-024](../specs/required-specification.md#18-project-memos) and [Project Memo contract](../specs/project-memos.md) define its behavior. A Memo belongs to a stable Project UUID; all native Memo mutations record existing User provenance, including explicitly authorized AI actions on the User's behalf. There is no sender/recipient relationship or new account system.

Use open, done, and dismissed with explicit reopen. Done records caller-declared handling, not external execution verification. Require observed row versions on existing-object mutations, preserve no-op semantics, and support exact operation-scoped idempotency. Closed content requires reopening before editing. Archived Projects allow reading and cleanup but forbid new or reopened reminders. Reads and note creation never authorize executing note text.

Implement CLI, local HTTP, Web, and the existing Sorage skill over one application layer. Store current content in a dedicated SQLite table with metadata-only events. Add backup format 2, including Memo inventory and digests, and retain format-1 reading as zero-Memo legacy input. No Memo mutation adapter ships before backup/restore support is complete. The [architecture](../architecture/README.md#25-project-memo-extension) records component boundaries; the [roadmap](../roadmap/README.md#epic-013-project-memos) allocates sequential implementation and qualification.

The shared normalized application request and DB receipt are the sole Memo replay authority. The existing HTTP idempotent wrapper hashes raw bodies and returns cached envelopes; Memo routes use the ordinary authenticated handler with its legacy idempotent flag unset or false, forwarding the key after strict bounded input validation. Execute and replay-only are separate application modes over the same request identity. CLI --replay-only and HTTP Idempotency-Mode: replay-only recover uncertain outcomes without executing on an absent/expired receipt, returning MEMO_REPLAY_UNAVAILABLE instead. Valid exact receipts return historical outcome data with replayed=true in a fresh envelope. The server Clock decides expiry; client time, unchanged Installation identity, and reauthentication do not prove receipt continuity after restore. Do not change Handoff routes, export all receipts, or add another cache/service.

Extend the daemon-served browser assets and reuse the shared safe renderer. TASK-092 originally extended the inline asset; see the 2026-11-25 amendment for the current source layout. One active pending record is stored before first dispatch and gates Memo writes across same-tab navigation/reload. Unknown attempts recover through replay-only. Evidence may settle the attempt, or an explicit Abandon retry and continue confirmation may retire it while preserving a bounded passive outcome-unknown notice. Persist that local transition before unlocking; no cancellation, deletion, replacement submission, or outcome claim is implied. Expiry never silently clears the record, storage failure cannot unlock, and a late original response cannot affect a newer active attempt. Passive notices are not a submission queue or server ledger and have explicit local retention controls. Reads and other clients remain available.

Put the Memo contract explicitly in the authority order after shared security and before testing/traceability. Shared documents retain common protections and explicitly distinguish unchanged format-1/Handoff rules from Memo extensions. Format 2 fixes the closed Memo field set, canonical UTF-8 file bytes including the final LF, raw-file SHA-256 as lowercase hexadecimal, and memoDigests keys relative to snapshots/. Verify exact inventory and canonical UUID-derived paths before import, not merely parsed values; the Memo contract owns the detailed byte and path rules.

### Alternatives considered

- Continue using User-to-Project Handoffs exclusively | rejected for reminders: exact document acceptance, review, and next-actor semantics are unnecessary and obscure a simple done outcome. Existing Handoffs remain supported and are not converted.
- Add a Memo subtype or done state to Handoff | rejected: it combines incompatible lifecycle, actor, retention, and Revision rules and risks old clients.
- Add a Codex Stop-hook journal or infer state from Dolgorae/Podway | rejected: this feature records explicit User intent, not automatic progress; no ecosystem dependency or execution-status authority is needed.
- Use untracked project-local Markdown files as the authoritative store | rejected: it duplicates Project selection and loses transactional conflicts, central retrieval, and native backup coverage.
- Give each Memo an Artifact | rejected for M7: bounded text in SQLite needs no file import/materialization lifecycle. Attachments remain outside scope.
- Keep only open/done | rejected: dismissing an obsolete reminder must not imply the work was performed. In-progress, blocked, assignment, and scheduling states remain excluded.
- Add named authors or cross-project access control | rejected for M7: User provenance is sufficient under the existing single-OS-user trust model and does not invent a human/AI authentication boundary.
- Add hard deletion, body revision history, or multi-machine sync now | rejected: these require distinct retention or distribution decisions and are not needed for the restart/reminder scenario.
- Stack the legacy HTTP cache above Memo receipts | rejected: raw JSON equality differs from normalized request equality, cached responses can retain replayed=false, and two authorities disagree across daemon restart or CLI/HTTP replay.
- Move the shipped frontend into apps/web during Memo work | rejected: the daemon owns the production browser assets and a separate package migration adds unrelated delivery risk.
- Leave digest encoding, hash bytes, or relative-path roots to implementations | rejected: independent exporter/verifier implementations need one byte-level contract and deterministic fixtures.
- Replace the tab's unresolved attempt on another submit, or add a pending queue | rejected: replacement loses the original key and a queue adds coordination. Explicit abandonment preserves an unknown-outcome notice before unlocking; notices are passive, not retryable submissions.
- Trust the original 24-hour timer and Installation ID across restore | rejected: restore keeps the ID and Memo data but not operational receipts; a recovery write could create a duplicate. Replay-only never executes on a miss, including the server-side expiry boundary.
- Export all receipts or change Installation identity to repair retry semantics | rejected for M7: these broaden backup/identity contracts without eliminating every missing-record case. Explicit non-executing recovery handles absence without reconstructing an outcome.
- Keep a tab write-locked forever after receipt loss | rejected: outcome uncertainty must remain visible but need not prevent unrelated new work after informed abandonment. A local notice preserves that distinction without modifying Memo lifecycle.

### Compatibility impact

New Memo CLI commands, API routes, types, event kinds, and Web views are additive. Before publication, the Memo contract also fixes replay-only CLI/header inputs and MEMO_REPLAY_UNAVAILABLE, and separates local recovery abandonment from server state. Existing Handoff state values, commands, outputs, markers, processing, and legacy HTTP replay stay unchanged. Memo-only cache bypass does not weaken authentication or request limits, and the Web extension keeps the current asset delivery path. Memo-specific required expectations and created-time pagination do not redefine Handoff behavior. M7 remains within local /api/v1; the intentionally new backup representation uses snapshot format 2. Product SemVer, configuration schema, database migration version, Vault marker version, and Source of Truth version are independent. No product release number is allocated by this decision.

### Migration impact

Append the next unused database migration after the inspected version 6; preserve existing identities, Handoff rows, and receipts. Extend backup/verify/restore before exposing Memo writes. Format-1 restore produces no Memos and nullable Memo event associations; format-2 restore validates exact Memo inventory, digests, references, and state before importing. Unknown newer snapshots fail closed. Existing Handoffs are never automatically converted or inferred as historical Memos. Operational receipts are preserved during an in-place upgrade but are outside both snapshot generations. Restore adopts the same Installation identity without rebuilding those receipts. Pending requests after restore must use replay-only and remain unknown on absence rather than executing again, whether the snapshot contains the original Memo or predates it.

Do not claim safe in-place downgrade: the existing migration runner does not establish that an old executable refuses the new database. Stop old processes and scheduled writers before upgrading, verify a pre-upgrade backup, and document rollback through a separate empty home/Vault. Post-upgrade Memos are absent from that older backup and must be separately preserved before rollback. User-requested backup contains free text; path redaction cannot remove secrets embedded in a Memo body, and Git history can retain earlier content.

### Required Source of Truth edits and roadmap impact

Add the normative Memo contract, MEM requirement group, M7 gate, AJ-20 through AJ-23, architecture/operations/security links, traceability, and the execution dossier. Keep its explicit authority position aligned in docs/README.md, governance, and AGENTS.md. Scope legacy snapshot lists and manifest-only-count statements to format 1, and bind the four integration seams and their regression checks to the existing TASK-087/TASK-088/TASK-089/TASK-091/TASK-092 owners rather than inventing new work IDs. Extend the SOT checker's explicit M7 vocabulary and behavioral fixtures as documentation-enabling infrastructure, not Memo product implementation. EPIC-013 retains its EPIC-012 dependency and contains TASK-087 through TASK-094. Preserve EPIC-012's recorded M6 acceptance and align only the roadmap's next-eligible pointer with that satisfied prerequisite; no implementation Task is started by this correction. AJ-21-B belongs to TASK-092, AJ-21-S to TASK-093, and full-journey verification to TASK-094, with no backward completion dependency. No prior accepted ADR, release result, user data, or completed work is rewritten. Every implementation Task remains controlled by the canonical roadmap.

### Consequences

Memo is an intentional scope extension of Sorage, but not a project manager. All current work remains in the Sorage repository and uses the existing process, database, and trust model. Release acceptance includes real CLI/API/browser restart, concurrency, migration, and restore evidence. The temporary dossier must be removed only after accepted Epic closeout promotes remaining durable guidance and repairs its inbound links.

### CLI error-contract clarification, 2026-09-28

Problem: TASK-090 review found that the Memo file-open requirement names filesystem exit 73, but the existing closed catalogue only supplies Vault-integrity and Artifact-corruption codes for that category. Neither describes a User-selected text file that cannot be read. The same review found inherited parser and recovery output that bypasses Memo validation or recommends Handoff-only actions.

Decision: add `MEMO_FILE_READ_FAILED` for actual Memo body-file resolution/open/read failures, with CLI exit 73 and catalogue HTTP status 500 (no HTTP file-import route). Invalid UTF-8, unsafe file types, and source conflicts remain `MEMO_INVALID_INPUT`; size overflow remains `MEMO_TOO_LARGE`. Validate supplied Memo numeric values as Memo input while retaining exit 2 for missing option arguments and other parser syntax errors. Memo-context recovery names the Memo or explicit `--project` selector; unchanged Handoff callers retain their exact prior guidance.

Alternatives considered: reusing `VAULT_INTEGRITY_ERROR` or `ARTIFACT_CORRUPTED` was rejected because a selected Memo source is neither managed Vault state nor an Artifact; using `INTERNAL_ERROR`/1 or `MEMO_INVALID_INPUT`/64 for operating-system read failures was rejected because it loses the required filesystem category; changing every command's parser or recovery was rejected because the Memo extension must preserve Handoff contracts.

Compatibility is additive and non-breaking: one new error code and Memo-only parsing/recovery behavior, with no envelope field or existing Handoff output change. No data migration is needed. The required edits are the Memo and shared error catalogues, contextual recovery implementation, and CLI contract snapshots. TASK-090 owns this clarification and its review/regression checks; no Task identity, dependency, milestone, or remaining review budget changes.

- **2026-11-25 replay authority amendment:** [ADR-0039](#adr-0039-daemon-http-idempotency-unification-onto-core-sqlite-receipts) makes Core SQLite receipts the replay authority for Handoff and Backup HTTP as well as Memo HTTP. The per-server in-flight guard applies to the five Handoff and Backup routes. Memo execute and replay-only admission and response contracts retain their existing scope.

### Amendment (2026-11-25): Memo browser modules

[ADR-0040](#adr-0040-separated-web-ui-assets-with-minimal-build-time-embedding) places Memo views, recovery, validation and state under the daemon browser source tree. Leaf state connects recovery to its current renderer without a runtime import cycle. The versioned tab state, replay-only recovery and passive notice behavior retain the original contract.

### Amendment (2026-12-22): M14 Aquarium correlation references on Memos

[ADR-0044](#adr-0044-aquarium-correlation-references-in-m14) adds bounded `context_refs: string[]` persistence (`project_memos.context_refs_json TEXT NOT NULL DEFAULT '[]'` in schema `18 / m14-context-refs-v1`) and verbatim DTO projection on `MemoDetail` and `MemoSummary`, accepts repeatable `--context-ref` and CLI-only ambient `AQUARIUM_CONTEXT` on `sorage memo add`, optional `context_refs` on MCP `memo_add`, and explicit JSON `context_refs` / multipart `meta.context_refs` on `POST /api/v1/memos`, and carries `context_refs` verbatim in global snapshot format `6` without path redaction (`CTX-001`–`CTX-009`, [interface section 44](../specs/interfaces-and-operations.md#44-aquarium-correlation-references-milestone-m14)). Under D11, `context_refs` never enters Memo normalized idempotency request hashes, content digests, deduplication keys, or model prompts; on replay the first-recorded `context_refs` value wins (never `IDEMPOTENCY_CONFLICT`), and legacy unexpired Memo receipts lacking `context_refs` default to `[]` on replay (`CTX-004`). Existing Memo lifecycle, row-version, fatal UTF-8 decoding, and replay-only recovery semantics remain unchanged.

### Amendment (2026-12-26, ADR-0043, TASK-184): Memo Web UI retired; client recovery obligations published

[ADR-0043](#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) supersedes `MEM-014`, amends `MEM-003` and `MEM-015` to drop bundled Web UI references, and retires the daemon-served browser Memo modules (`apps/daemon/src/web/memos/`) in milestone M13 (`EPIC-027`) after recording Gul Memo parity. The single-unresolved-attempt write gate, pre-dispatch persistence of retry material, exclusive `Idempotency-Mode: replay-only` recovery, explicit abandonment preserving a bounded passive unknown-outcome notice before unlocking, conflict draft preservation, and safe untrusted rendering survive normatively as published service-profile client obligations (`RET-004`, `RET-005`, [interface section 43.7](../specs/interfaces-and-operations.md#437-idempotency-wire-recipe-and-memo-client-recovery-obligations-r1-14-r2-20), and [interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014)). All Memo CLI, HTTP, MCP, SQLite, replay-only, and backup contracts remain unchanged.

### Amendment (2026-12-27, ADR-0046, TASK-198): unbounded Memo body, query, and list limit; `16 KiB` write routing

[ADR-0046](#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) removes upper byte limits on Memo bodies (`artifact.maxBytes` ignored; `MEMO_BODY_BYTES` split from `16,384` B new-write routing and `65,536` B historical inline validity), removes the `200`-scalar / `800`-byte cap on `validateMemoQuery` (retaining title bounds), removes the `200` ceiling on Memo list `limit`, and narrows `MEMO_TOO_LARGE` to HTTP buffered JSON (`512 KiB`) and multipart `meta`/framing (`512 KiB` / `64 KiB`) guards while streamed Memo multipart `body` parts accept unbounded UTF-8 text.

## ADR-0028: Non-mutating installation preflight in M8

- **Status:** Accepted
- **Date:** 2026-10-14
- **Amends:** ADR-0001 and ADR-0013 operational startup/intent-drain obligations, the pre-initialization command allowlist, and operational logging rules for the new M8 inspection paths only. Historical M1 through M7 acceptance is preserved.

### Problem

Aquarium needs to assess storage before a new executable opens it with a writer. Version identifies the executable, doctor uses a connection that configures WAL, and Project reads enter migration wiring. Consumer-side SQL inspection of the Memo migration and Installation identifiers duplicates private storage and upgrade rules.

### Decision

Adopt shared M8 and Source of Truth version 0.9.0. Provide the CLI-only preflight contract in [section 36](../specs/interfaces-and-operations.md#36-installation-preflight-milestone-m8), with PFL-001 through PFL-008, coherent temporary DB/WAL inspection, six states, stable checks and explicit recovery guidance. The operational database is never opened by the inspector; journals, locks, configuration, Vault and failure logs remain untouched. A moving or unreadable source cannot yield a compatible verdict. Compatibility is point-in-time and does not certify backup preparation, full Artifact integrity or future writer readiness.

Keep actual upgrade approval, old-binary backup verification and a separate restore drill outside this command. Aquarium may replace private inspection only after verifying a released interface; Sorage does not edit that repository or activate the consumer.

### Alternatives considered

- Reuse doctor | rejected: its operational connection and broader health probes do not provide the required no-write boundary.
- Keep consumer SQL and migration-name checks | rejected: they make private implementation details a cross-repository upgrade contract.
- Inspect live SQLite in ordinary read-only mode | rejected as the default design: journal/shared-memory behavior and startup wiring require a separately proved boundary, so the chosen inspector reads a validated temporary snapshot.
- Ignore WAL or assume immutable live storage | rejected: committed data may be present only in WAL, and a writer can invalidate that assumption.
- Automatically prepare or migrate after a positive result | rejected: inspection does not grant upgrade or recovery authority.

### Compatibility impact

The optional preflight command and report are additive and leave doctor and existing envelopes unchanged. M8 inspection explicitly amends INIT-011, RUN-002, RUN-009 and NFR-009; the matching architecture and security exceptions must not weaken other commands. Product version and storage schema versions remain independent of SOT 0.9.0.

### Migration impact

No database, configuration, Vault, backup or receipt migration is needed for this feature. Known older storage is assessed without migration; newer schemas are unsupported. Pre-Memo backup and restore-drill obligations remain in force. Normal writers keep their existing migration path.

### Required Source of Truth edits and roadmap impact

Register EPIC-014 and TASK-096 through TASK-100, the shared M8 gate, PFL requirements and AJ-24; align specification, interface catalog, architecture, security, operations, traceability, governance and public planned-release guidance. TASK-096 owns M8 checker support and fixtures. This approved registration changes documents only, so the existing M1-M7 checker is expected to reject M8 until that separate Task is implemented; registration is not a passed SOT or product gate.

### Consequences

Inspection logic and storage-version knowledge stay inside Sorage. Every inspection outcome, including a failure, requires source no-write evidence. Intended publication is v0.1.3 with EPIC-015, separately authorized after both Epics and the shared gate are accepted.

## ADR-0029: Non-executing send recovery and agent policy in M8

- **Status:** Accepted
- **Date:** 2026-10-14
- **Amends:** ADR-0001 and ADR-0013 startup/intent-drain obligations for replay-only inspection, and ADR-0018 shipped agent policy while retaining HND-026 requested-setup guidance. ADR-0027's Handoff non-goal remains the M7 decision; this extension adds no Handoff HTTP/Web mode.

### Problem

An uncertain send cannot safely be retried as ordinary execution: a missing, expired or restore-lost receipt can create another Handoff even with the original key. The shipped skill also describes recovery hints as next commands without explaining their authority limit, and omits several deletion, observed-version, send-recovery and installed-resource decisions identified by Aquarium's skill review.

### Decision

Add CLI send --replay-only with its original key, inputs, source and sender context, using the dedicated non-executing receipt contract in [section 37](../specs/interfaces-and-operations.md#37-send-replay-only-and-agent-policy-milestone-m8). Reuse the EPIC-014 coherent snapshot boundary. Preserve existing send hashes, sender ownership and legacy/registration compatibility. A matching eligible receipt returns the historical SendOutcome with replayed=true; absent or expired receipts return HANDOFF_REPLAY_UNAVAILABLE/75 without sending, staging, draining, migrating, logging or cleaning receipts. Recovery mode is separate from request identity.

The interface defines supported historical receipt layouts, explicit storage-refusal mappings and actual native move/restore fences. Derived inbox-marker refresh and its locks are excluded even on successful replay. The committed migration snapshot is assessed without assuming a native migration-file lock exists or certifying writer absence. Installation and configured Vault directory aliases may be stable canonical roots; linked managed state files are refused. Residue-only pre-initialization logs do not become installation authority.

GEN-016 through GEN-020 require the skill to preserve user intent, distinct native pinned-deletion decisions, observed Note/revise versions, original-key non-executing recovery, Project identity and untrusted document boundaries. Required instructions must remain accessible from a clean installed skill directory. Actual skill edits and behavioral acceptance belong to TASK-103 and TASK-104, not this registration.

### Alternatives considered

- Repeat ordinary send with the same key | rejected for unknown outcomes: receipt expiry or restore can cause a new execution.
- Limit the work to stopping on every uncertain send | rejected for this approved scope: the user selected a supported non-executing recovery interface in addition to policy changes.
- Trust a client timer or unchanged Installation identity | rejected: neither proves the retained receipt survived restore, and a late original can still complete.
- Extend every Handoff mutation and HTTP/Web recovery now | rejected: CLI send is the required seam; the other transports and operations have distinct contracts.
- Export receipts in backups or reconstruct success from a title/content match | rejected: it broadens storage semantics or invents evidence of the original result.
- Test only skill prose | rejected: packaging structure cannot establish actual authority, conflict or uncertainty decisions by an agent.

### Compatibility impact

Add an optional CLI send mode and four CLI-only errors: HANDOFF_REPLAY_UNAVAILABLE (409/75), STORAGE_SCHEMA_UNSUPPORTED (422/78), STORAGE_INTEGRITY_ERROR (409/73), and STORAGE_INSPECTION_UNAVAILABLE (503/75), as detailed in interface section 37.1. Existing send defaults, successful data fields, legacy key/hash behavior, actor ownership and receipt formats remain unchanged. TASK-101 promotes their HTTP-equivalent mappings into the implemented error matrix; no endpoint or header is added. M8 contextual recovery text preserves uncertainty and does not change ordinary execute error defaults. M7 Memo execute/replay-only behavior and its Web recovery gate remain untouched. Existing send retries without the flag retain their documented execute semantics and are not endorsed for uncertain recovery.

### Migration impact

No persistent migration or receipt rewrite is planned. Read retained historical receipt formats and legacy sender hashes without changing expiry; backup restore continues excluding receipts. A same-Installation restore can therefore leave the original send outcome unknown. Incomplete original input or unavailable inspection is a reported limitation, not permission to send again.

### Required Source of Truth edits and roadmap impact

Register EPIC-015 and TASK-101 through TASK-104 after EPIC-014. Adopt SND-001 through SND-006, GEN-016 through GEN-020, AJ-25 and AJ-26; update interfaces, architecture, security, operations, implementation guidance and traceability, with planned v0.1.3 public notes. Both Epics share M8. Preserve past skill walkthrough records as evidence for their original candidates; require an independent observer for the new frozen skill rather than counting those records again.

### Consequences

Unknown outcome remains distinct from failure and from authorization for a new operation. A later new send requires separately expressed intent. The feature does not change Handoff state, deletion semantics, Project setup authority, Memo recovery, or consumer activation. Installation, sending a response to Aquarium and publication remain separately authorized.

### Amendment (2026-11-20) for M10 Exchange evidence and failure boundaries

The two M10 Exchange skills inherit explicit scope, untrusted-content, and copied-resource safety. Their uncertain operations recover by the EXC-011 replay-only contract. The Handoff-specific approval, version and send-key rules remain with use-sorage.

## ADR-0030: Agent communication channels and shared content storage in M9

- **Status:** Accepted (2026-10-18; proposed 2026-10-17)
- **Date:** 2026-10-17
- **Design owner:** TASK-105 under [EPIC-016](../roadmap/README.md#epic-016-agent-communication-channels-and-shared-content-storage).

### Problem

Master observed a separate test pilot submit Worker/Judge messages through an Orchestrator's prompt input, allowing agent reports to be interpreted as user instructions. The proposed Aquarium integration is not yet a published release, and this observation does not establish a reproduced defect in current Aquarium or Sorage. An attributed upstream channel would let main receive reports, questions and peer-relay requests as data while retaining assignment and decision ownership.

Long agent reports also motivate a common body storage interface. Current Handoff bodies are Vault-backed Artifacts, while Memo bodies are inline SQLite text capped at 65,536 UTF-8 bytes. The requested direction gives Handoffs, Memos and Channel messages the same small-text/large-content routing policy without storing both an inline body and authoritative Vault content for one body.

### Decision

Accepted by TASK-105 with the revisions recorded in this section; the initially proposed text is preserved in the repository history. Add one Sorage communication channel per orchestration invocation, with one main and multiple registered Worker/Judge participants. Lower participants submit upstream messages through Sorage. Main reads them through a tool-result interface and decides whether to issue instructions, request clarification or relay a request. Received text and Judge verdicts grant no new execution or user authority. Main-to-agent dispatch remains consumer-owned. Keep SEC-013's same-OS-user trust limit; channel attribution is not process isolation.

Retain the channel through the invocation's Podway sessions and resumption. Store supplied public session/node/attempt and assignment context with the originating message, without introducing a Podway dependency or automatic inspection. Durable read and handling outcomes remain distinct, and neither can certify an external instruction was executed exactly once. First delivery supplies CLI operations and main-side polling/waiting; wake-up adapters and new Channel HTTP/Web screens are later work.

Introduce a common content interface backed by the existing SQLite database and managed Vault. The initial policy places text of at most 65,536 UTF-8 bytes inline, larger accepted text in the Vault, and binary content in the Vault; the total accepted-body bound for every domain is the existing `artifact.maxBytes` setting. Metadata remains in SQLite. Exactly one of inline content or a valid Vault-relative storage key is present; empty inline text counts as present where permitted. Preserve exact accepted bytes, byte size and checksum. Reuse transactional coordination and generalize existing file durability/intent recovery rather than creating an independent queue or journal service.

Three decisions were settled at acceptance beyond the proposal. First, the normalized immutable content-record registry is the adopted physical design: authoritative bodies live in immutable content records referenced by domain rows and by retained responses, because one registry gives the intent drain, garbage collection, Vault verification, backup inventory, and receipt retention a single reference-aware mechanism, while a per-domain column design would have repeated that generalization in every adopting Task and forced later-Task dependencies. Second, one coherent global snapshot format 3 replaces the per-domain manifest evolution: a single manifest covering Handoffs, Memos, Channels, and carried content avoids competing version counters that a single restore would have to reconcile. Third, the NFR-009 migration-lock wording is resolved to the transactional serialization the shipped runner actually provides, for the reasons in `Migration impact`, not because the implementation predates the rule.

Two further revisions were adopted in the TASK-105 correction pass. The inline Handoff `storageKey` revision is deliberately breaking: the field stays present in the affected DTOs and carries JSON `null` for inline text Artifacts, string-only consumers must migrate with the Handoff adoption Task, and the existing response envelope, protocol version 1, and `/api/v1` routing are kept because NFR-003 requires versioned, contract-tested public contracts without specifying a mandatory envelope or API bump per data-field change. And domain rebuild migrations follow the official SQLite generalized `ALTER TABLE` procedure on a dedicated connection rather than any defer-only drop recipe, for the mechanism recorded in `Migration impact`.

[The canonical roadmap](../roadmap/README.md#epic-016-agent-communication-channels-and-shared-content-storage) records the Task boundaries and links their lasting outcomes, and [interface section 38](../specs/interfaces-and-operations.md#38-shared-content-and-agent-communication-channels-milestone-m9) owns the settled contracts.

### Alternatives considered

- Continue submitting lower-agent reports into main's prompt input | rejected for the proposed integration: it loses the intended distinction between a user instruction and attributed agent data.
- Reuse Project Memo as the channel | rejected: Memos have no sender/recipient delivery model and use User provenance; introducing agent routing there would change the reminder domain's meaning.
- Reuse cross-project Handoffs for every intra-project message | rejected: their per-recipient Artifact/review/acceptance lifecycle does not express channel participation, questions or processing decisions.
- Store every body only in SQLite | not selected for this scope: Master requested managed Vault storage for long bodies and a common storage policy across all three domains.
- Store every body in a separate file | not selected: small text should retain direct transactional SQLite storage under the approved direction.
- Keep complete authoritative bodies in both SQLite and the Vault | rejected: dual authority complicates integrity and violates the required exactly-one representation.
- Make Sorage inspect Podway or dispatch through Herdr | rejected: consumers own workflow state and agent execution; Sorage must remain standalone and expose public broker interfaces.
- Per-domain XOR columns instead of a normalized immutable content-record registry | rejected at acceptance: it minimizes row movement but forces the intent drain, garbage collection, Vault verification, backup inventory, and receipt retention to be generalized separately inside each adopting Task, which concentrates operational seams in later Tasks and contradicts the no-later-Task-dependency rule; the registry pays one heavier infrastructure Task instead.
- Independent per-domain snapshot manifest versions instead of one coherent global format 3 | rejected at acceptance: separate Handoff, Memo, and Channel version counters would make a single restore reconcile competing format matrices, and the M7 precedent of one manifest extension per milestone already showed the cost; one format keeps the supported legacy inventory enumerable.
- Retain the NFR-009 `run/migration.lock` whole-run file lock as the normative migration serialization | rejected at acceptance for the reasons in `Migration impact`: its documented whole-run exclusion was never what the shipped runner provided, it would not close the mixed-version hazard it appears to address, and the database write transaction already provides engine-level serialization with a precise wait-and-recheck rule.
- A defer-only drop-and-rename rebuild recipe | rejected at acceptance: rebuilding only some tables of a foreign-key component with deferred checks still fails at commit when dependents reference a dropped table, and SQLite documents `DROP TABLE` under foreign-key enforcement as an implicit `DELETE FROM` whose effects must be planned; the official generalized `ALTER TABLE` procedure on a dedicated connection is adopted instead.

- Add a nullable Channel association column and a new top-level snapshot field | not selected: typed metadata follows the existing Project-event pattern, avoids a Channel dependency in TASK-106, and supplies explicit application/snapshot association validation without another row shape.
- Omit Channel mutation events or grow legacy event allowlists automatically | rejected: omission conflicts with SEC-012/BKP-023; automatic growth violates the closed legacy format contract.

### Compatibility impact

Channel CLI behavior is additive, but existing Handoff storage/fetch and Memo size/search/replay contracts require explicit review. Preserve Handoff Artifact identity, Revision and acceptance semantics, Memo lifecycle and User provenance, and all existing sender, authentication and uncertainty boundaries. Existing Handoff/Memo HTTP/Web consumers must continue to work against the accepted migrated contract. Unchanged public behavior must not be labeled breaking solely because physical storage changes; actual wire or operational changes require explicit classification, which [interface section 38.8](../specs/interfaces-and-operations.md#388-public-contract-classification-and-format-3-serialization) now records per change rather than as a blanket claim. The inline `storageKey` revision is the one deliberately breaking data-DTO change: it is adopted under the recorded envelope decision that keeps protocol version 1 and `/api/v1`, with the mandatory consumer, parser, and golden migration owned by the Handoff adoption Task, and without claiming compatibility for string-only DTO consumers or waiving NFR-003.

The common store must not silently duplicate a Vault body into SQLite receipt payloads or discard historical response content. Inline fetch materialization must preserve the readable-file contract without creating a second authoritative body, which the checksum-addressed derived cache under `state/fetch-cache/` settles.

### Migration impact

Expect a reviewed database/shared-content and snapshot migration. Preserve existing file-backed Handoffs and inline Memos without automatic threshold-driven repacking of historical bodies. Define supported prior schemas/snapshot generations, pending-intent and receipt handling, content ownership, restore checks, retained-response references and rollback refusal. Missing or corrupt content must remain a reported integrity condition. Channel retention and backup inclusion follow the accepted contract: runtime Channel records are included in the existing Vault Git backup and restore policy through snapshot format 3, completion is not permission to erase history, and operational receipts stay excluded from restore.

The migration-lock resolution is a deliberate concurrency and safety decision, not wording cleanup. The adopted invariant is that the migration transaction itself is the serialization point: `BEGIN IMMEDIATE` takes the database write lock, holds the single-row `migration_lock` table for the migration transaction, a concurrent migrator waits on the busy timeout and then re-checks `schema_migrations` before applying anything, and a failed step rolls back to the previous schema. The file-lock alternative promised whole-run exclusion that the shipped runner never provided, and even a faithful file lock would not close the hazard it appears to address: a process started after the migrating process exits, including an older executable, would operate on the upgraded database regardless, so mixed-version safety is an operational procedure (stop old writers, daemon, and scheduled backup; keep a verified pre-upgrade backup; roll back only with the matching executable into a fresh home) rather than a lock claim. The database transaction is also the stronger guarantee for the race it does solve, because SQLite serializes the DDL at the engine level while file-lock staleness rules are heuristics. Inspection surfaces keep honoring a live legacy `run/migration.lock` file as an owner signal without claiming the runner acquires it, exactly as interface section 36.2 already states, and TASK-106 aligns the runner, doctor, and preflight wording against production fixtures.

Rebuild migrations follow the official SQLite generalized `ALTER TABLE` procedure (<https://www.sqlite.org/lang_altertable.html#otheralter>), whose documentation of `DROP TABLE` performing an implicit `DELETE FROM` under foreign-key enforcement (<https://www.sqlite.org/foreignkeys.html#fk_schemacommands>) is the reason a defer-only drop recipe was rejected: a partial component rebuild fails at commit when dependents reference a dropped table. A rebuild migration owns a dedicated, non-operational connection with foreign-key enforcement normally on; it verifies the setting, disables enforcement with `PRAGMA foreign_keys=OFF` outside any transaction and verifies that on that connection only, performs the create-copy-drop-rename work inside one `BEGIN IMMEDIATE` transaction with replacement tables referencing final canonical names, recreates every index and trigger, verifies counts and associations, and requires an empty `PRAGMA foreign_key_check` before commit. Enforcement is restored and verified outside the transaction on every exit before an operational connection is handed out; a restoration failure after commit is reported as committed work plus an unusable connection, never as a rollback; no global process setting is toggled, no operational connection runs disabled, and `writable_schema` is never used. `pending_fs_ops` declares no foreign key and is preserved as a logical dependent with its legacy `artifact_id` semantics; `idempotency_keys` sits outside every rebuild component, so retained send responses keep their exact original string metadata and request identity through upgrade. Non-SQL coordination stays out of the migration transaction and belongs to its owning surface: the Vault marker keeps its existing `schemaVersion`, the `.gitattributes` `content/**` line is re-asserted idempotently by the existing assertion surfaces, and outstanding filesystem intents from before an upgrade are drained at the next process start under the migrated schema. Concurrent operational startup follows the existing model: every process migrates under the same serialization, and post-migration writers serialize per transaction through WAL while readers see the pre-migration snapshot until commit.

The supported inventory after M9 is per build, and no universal claim is made about old executables: each executable reads exactly its own known-schema inventory, so the published v0.1.2 generation reads through migration 7, pre-Memo builds read only their own earlier ranges, and each M9 build reads versions 1 through 7 plus every M9 migration delivered at its Task, with version 8 additive from TASK-106. Snapshot formats 1 and 2 remain restorable legacy inputs beside the format-3 writer that TASK-106 introduces, each later Task adds exactly the format-3 representations its schema can faithfully import, and Vault marker versions are unchanged throughout. A database newer than the build fails closed with `STORAGE_SCHEMA_UNSUPPORTED` before operational work, offline `version` and `help` never open the database, and no automatic downgrade or threshold-based repacking exists.

The event contract keeps existing event-row and snapshot fields. Channel associations use closed typed metadata with existing ActorRef provenance; common file operations retain historical ownership in intents so obsolete content events remain restorable without body retention. TASK-106 owns the common family and format-3 validator, TASK-109 owns the Channel domain family and retained-association checks, and formats 1 and 2 retain their pre-M9 family lists. SEC-012/BKP-023 apply throughout, with the single normative catalog in [security section 10.1](../specs/security-reliability.md#101-m9-event-metadata).

### Required Source of Truth edits and roadmap impact

Executed by TASK-105 at acceptance: register EPIC-016 and TASK-105 through TASK-110 in M9 after EPIC-015 with the execution dossier linked from the roadmap and documentation indexes; adopt SHR-001 to SHR-014 and CHN-001 to CHN-011 in required-specification section 21; amend VLT-007, VLT-020, VLT-024, HND-023, MEM-004, MEM-011, MEM-018, CLI-020, and NFR-009 in place; settle interface section 38 with its error-catalog, exit-code, doctor, backup, restore, and serialization contracts; extend the `artifact.maxBytes` schema and example descriptions to all three domains; populate every EPIC-016 Requirements cell and traceability row including AJ-27 to AJ-29 and the M9 gate; and update the documentation index, governance adoption boundary, and this record. The roadmap alone records lifecycle; no product release is allocated and the intended v0.1.3 release keeps its M8-only scope.

Before this acceptance, the proposal required reconciling the required specification, accepted ADRs, architecture, interfaces/operations, Memo contract, security/reliability, testing/acceptance and traceability under their existing authority order, explicitly amending Vault-only Artifact and inline-only Memo obligations rather than allowing a lower-authority proposal to override them; TASK-105 performed that reconciliation in the same candidate.

### Consequences

Sorage gains a third broker domain and a shared body storage boundary, with additional file-reference, migration and recovery obligations. Existing SQLite transactions and Vault durability remain the implementation foundation. Reports retain source attribution but remain untrusted data; orchestration judgment and external effect reconciliation remain consumer-owned. Product implementation, independent review, consumer activation, installation, commits and publication retain their respective authorization and acceptance boundaries.

### Amendment (2026-10-20): Closed-Channel metadata eligibility and terminal no-ops

The accepted interface Section 38 text froze submissions on a closed Channel, kept reads and processing available, and fixed the handling-duplicate errors, but left the eligibility of participant registration and deactivation, assignment creation and closure, and repeated terminal operations on a closed Channel under-determined; a consumer review flagged the gap before implementation. This amendment, adopted with the TASK-109 clarification pass, settles the behavior per operation: participant registration is an open-Channel operation refused with `CHN_CLOSED` after close; deactivation of a non-main participant and assignment creation and closure remain available as main-role or User metadata operations on a closed Channel; no M9 operation deactivates the main participant in any Channel state; and a repeat of `channel close`, `participant deactivate`, or `assignment close` that passes the same existence, same-Channel, and asserted main-role-or-User role checks as its first invocation is, against already-terminal state, an unchanged no-op that preserves the first timestamps and provenance, changes no record, appends no event, and returns the current view, while the handling-duplicate refusals of interface Section 38.3 keep their explicit separate codes and are never no-ops.

Alternatives considered and rejected: a blanket ban on every closed-Channel metadata operation, broader than the per-operation definitions the sources carry and needlessly removing harmless completion and hygiene operations; treating repeated terminal operations as failures, which needlessly fails a harmless, authorized, idempotent re-request against already-terminal state; deriving response success from the no-event rule alone, which governs ledger emission rather than the response contract and by itself mandates no repeat success; and reading this behavior back into the original TASK-105 acceptance, which would erase a real under-specification instead of closing it explicitly.

Compatibility impact: no existing consumer DTO, error family, database schema, or migration changes; the newly specified response behavior, meaning closed-Channel metadata eligibility and authenticated terminal no-ops, is an explicit addition rather than a blanket none, and the `CHN_CLOSED` catalog meaning gains the closed-registration refusal that CHN-002's open-Channel registration rule already implies. Migration impact: none, because this is a documentation-only clarification with no schema, snapshot, or receipt change.

Required Source of Truth edits: the closed-Channel and no-op clauses of interface Sections 38.3 and 38.4, the `CHN_CLOSED` row alignment in interface Section 15, and this dated supplement. New or amended architecture decision: this amendment extends ADR-0030 in place and no new ADR number is introduced. Roadmap impact: none; TASK-109's deliverable, dependencies, and lifecycle are unchanged and no release allocation is made.

### Amendment (2026-10-21): Shared v0.1.3 release allocation

Master decided on 2026-10-21 to publish M8, M9 and EPIC-017 together as v0.1.3 on the v0.1.x line, superseding this record's statements that M9 allocates no release and that the intended v0.1.3 keeps M8-only scope; the allocation is adopted under [ADR-0033](#adr-0033-channel-adoption-hardening-and-the-shared-v013-release). The deliberately breaking nullable `storageKey` DTO revision and the operationally breaking schema 7-through-11 upgrade and format-3 snapshot boundary for older readers therefore ship in a patch version per interface section 38.8's classifications, and must be stated prominently in the release notes and upgrade guidance. Publication follows ADR-0033's coordination: a verified local candidate shared with Aquarium and Aquarium's confirmation that its v0.1.21 adoption is ready, because a published v0.1.x release is immediately eligible for Aquarium's global setup resolver. Version change, tag, installation, consumer notification and publication remain separately authorized.

Alternatives considered and rejected: publishing M8 alone and M9 as v0.2.0, which needs a release branch and two release cycles although it would keep M9's breaking data contract out of a patch version; and delaying any release until after v0.2.0, which postpones the preflight interface Aquarium needs. Compatibility impact: none beyond disclosing the changes section 38.8 already classifies. Migration impact: none new; the upgrade and rollback procedure of [the operations guide](../ops/README.md#m9-shared-content-upgrade-and-rollback) and the section 38.7 supported-inventory rules continue to govern the one-way schema 7-through-11 upgrade. Required Source of Truth edits: the M8 and M9 release-gate rows of the roadmap, the CHANGELOG, the release statements of required-specification section 21 and interface section 38, and this supplement. New or amended architecture decision: this amendment extends ADR-0030 in place and no new ADR number is introduced. Roadmap impact: TASK-111 records the allocation; publication timing remains a coordination point with Aquarium and no Task's lifecycle changes.

### Amendment (2026-10-24): Channel surface replaced in place before first publication

Problem: this record adopted the M9 Channel surface that EPIC-016 delivered and EPIC-017 hardened, and Master directed on 2026-10-23 that the surface be rebuilt with Handoff- and Memo-level simplicity before the shared v0.1.3 release, which [ADR-0034](#adr-0034-sorage-mcp-adapter-zero-write-reads-and-the-channel-rebuild) records. Decision: the adopted Channel surface is replaced in place by the rebuilt contract of ADR-0034 before any publication: Channels, participants and messages are addressed by globally unique name, participant handle and per-Channel sequence number, mutations record the User actor with the handle in event metadata, create/add/remove/ack/close are idempotent, post retries are safe by content, posting is upstream-only, and the format-3 Channel records carry the rebuilt shape; participant UUIDs, role assertions, assignments, receipts with replay-only recovery, the `PRAGMA data_version` coherence loop and the context/attempt options are removed; schema 11 is replaced in place under the migration name `channels-v2` and the unreleased format-3 Channel representation is replaced in place, because no published release or real home carries them. What this record settled and the rebuild preserves: one attributed upstream Channel per orchestration invocation, main-owned downstream instruction, received content as untrusted data that grants no authority (SEC-013's same-OS-user limit), main-to-agent dispatch staying consumer-owned, runtime Channel records in the Vault Git backup through format 3 with operational receipts excluded, and the shared content interface for message bodies. Alternatives considered and rejected: simplifying the delivered surface in place without a rebuild, not selected by Master for the reasons ADR-0034 records; preserving assignments, receipts or the coherence loop beside the new surface, rejected because each exists to manage complexity the rebuild removes. Compatibility impact: the replaced Channel CLI and JSON contract, error codes, schema 11 and format-3 Channel representation were never published (v0.1.2 has no Channels and the v0.1.3 candidate is unpublished), so no published consumer migrates; interface section 38.11 classifies every change with its applying Task. Migration impact: a development home holding the old `11 / channels-v1` migration is refused through the existing migration-name check with `STORAGE_INTEGRITY_ERROR` and a development snapshot carrying old Channel shards or event names fails closed format-3 validation with `VAULT_INTEGRITY_ERROR`, rather than being converted; the v0.1.2 upgrade path is unchanged. Required Source of Truth edits: the rewritten CHN-001 to CHN-014 and their amendments in required-specification section 21, interface section 38, security-reliability sections 7, 10.1 and 17, testing-and-acceptance, the roadmap and traceability, and this dated supplement. New or amended architecture decision: this amendment extends ADR-0030 in place and no new ADR number is introduced. Roadmap impact: TASK-123 rebuilds Channels on the accepted contract; no Task lifecycle changes here.

### Amendment (2026-10-27): Handoff reporting generation

ADR-0035 extends shared M9 delivery with EPIC-019. Append schema 12 after the unchanged channels-v2 schema 11, and emit global format 4 rather than rewriting format 3. It adds only Handoff reporting/comment records; Memo and Channel body serialization and shared content routing are unchanged. Legacy formats remain restore inputs, with unavailable Handoff reporting evidence unrecorded. The alternative of editing an older generation in place is rejected because a schema-11 home and format-3 backup already have a defined interpretation. Compatibility is a one-way upgrade with verified pre-upgrade backup and matching-binary restore into a fresh home.

### Amendment (2026-11-20) for M10 Exchange

Exchange uses the shared classification and streamed limit under SHR-002, with state-scoped disposable files outside the Vault worktree. The backup advances the one global format under SHR-010. See [ADR-0037](#adr-0037-exchange-as-a-separate-peer-collaboration-domain-in-m10).

### Amendment (2026-12-27, ADR-0045, TASK-194): role-isolated Channel skills

Channel agent guidance moves out of `skills/use-sorage/references/channels.md` into standalone `skills/supervise-channel/SKILL.md` (`main` lifecycle, wait, `ack`, `close`, `list`, `show`, `relay_request` mediation; `channel_post` forbidden) and standalone single-file `skills/report-channel/SKILL.md` (Worker/Judge `channel_post` only). Channel runtime, storage, CLI, MCP, and HTTP contracts remain unchanged. See [ADR-0045](#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration).

### Amendment (2026-12-27, ADR-0046, TASK-198): `16 KiB` new-write routing, Schema 19, Format 7, and retired caps

[ADR-0046](#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) removes `artifact.maxBytes` upper size rejections across shared content, retires `ARTIFACT_TOO_LARGE` and `CHN_TOO_LARGE` (`76 -> 74` `ERROR_CODES`), removes Channel `ack --note` (`8,000` B), `post --ref` (`200` scalars / `800` B), and `200` list-`limit` caps, lowers **new-write** inline routing from `65,536` to `16,384` UTF-8 bytes (classifying the three reader-visible shifts under `SHR-013`) while keeping `<= 65,536`-byte historical inline validity without repacking (`SHR-009`), appends Schema `19 / m15-unbounded-exchange-goal-v1`, and advances backup export to global Format `7` (preserving Format `1`–`6` legacy restore readers).

## ADR-0031: Legacy short Artifact identifiers and format-3 acceptance

- **Status:** Accepted (2026-10-18)
- **Date:** 2026-10-18
- **Scope:** TASK-106 compatibility correction under [EPIC-016](../roadmap/README.md#epic-016-agent-communication-channels-and-shared-content-storage).

### Problem

The existing `revise` producer generated Artifact IDs as `a` plus the first eight lowercase hexadecimal characters of SHA-1 over the Handoff ID, next revision and timestamp, while `send` used the UUID generator. Architecture sections 3.3 and 3.4 described both Artifact identity fields only as UUIDs. A UUID-only format-3 validator therefore rejects ordinary existing revisions, violating SHR-014 and TASK-106's baseline backup round-trip obligation. NFR-008 specifies the format of UUIDs; it does not require every historical identifier to be a UUID.

### Decision

New revisions use the existing UUID generator, as new sends already do. Readers preserve existing Artifact IDs and their `currentArtifactId` references when they are canonical UUIDs or exactly `a` followed by eight lowercase hexadecimal characters. Only these two fields gain the legacy exception; all other UUID-typed fields, workspace and User strings, legacy intent IDs, closed record shapes, identity-derived managed keys, sizes and hashes keep their existing rules. Validate unknown input as a string before testing either form. Do not rewrite existing IDs, references, storage keys, file bytes, receipts or pending intents.

### Alternatives considered

- Relax every identifier to a safe path segment | rejected: path safety does not establish domain identity and would admit unsupported values into unrelated UUID fields.
- Rewrite old Artifact IDs during migration or restore | rejected: it changes retained identity, storage keys, receipts and filesystem promises, contrary to SHR-014.
- Keep the UUID-only reader until TASK-107 | rejected: TASK-106 must independently round-trip the supported file-backed baseline without requiring later adoption.
- Continue generating hash-prefix revision IDs | rejected: the existing UUID port supplies the required new identity without another generator or collision policy.

### Compatibility impact

The format-3 reader accepts the proven legacy form in the two Artifact identity fields. Existing DTO shapes remain unchanged by this correction; newly generated opaque Artifact IDs and their storage-key segments become UUIDs. Formats 1 and 2 retain their frozen readers. This correction does not change ADR-0030's separately classified nullable-storageKey migration.

### Migration impact

No new migration is added beyond TASK-106's additive migration 8, and no legacy row or file is repacked. Compare existing domain rows, receipt response strings and pending-intent fields immediately before and after migration; the new owner columns are null on legacy intents. Inspection without startup drain leaves those operational rows unchanged. Normal startup recovery still completes pending filesystem operations under their existing contracts. Restore preserves exported domain identity and body bytes and continues to exclude operational receipts and pending intents.

### Required Source of Truth edits and roadmap impact

Clarify the Artifact ID and current-Artifact reference types in [architecture sections 3.3 and 3.4](../architecture/README.md#33-handoff), and the format-3 acceptance rule in [interface section 38.8](../specs/interfaces-and-operations.md#388-public-contract-classification-and-format-3-serialization). NFR-008 remains unchanged. Task identities, dependency order, milestone and release allocation remain unchanged; TASK-105 is not reopened. TASK-107 must preserve both Artifact-ID forms through its rebuild, keep the corresponding format-3 acceptance rule for inline bodies, and treat the new content-record UUID as independent from an existing Artifact ID.

### Consequences

Existing revisions remain readable and restorable while new revisions conform to UUID generation. Qualification covers a populated schema-7 legacy revision through the real schema-8 upgrade and format-3 export, verification, dry-run and restore, plus native UUID-producing revisions and frozen legacy restore inputs. No historical completion events are inferred or backfilled by this identity correction.

## ADR-0032: Memo operational coherence errors in M9

- **Status:** Accepted (2026-10-19)
- **Date:** 2026-10-19
- **Scope:** TASK-108 error-contract clarification under [EPIC-016](../roadmap/README.md#epic-016-agent-communication-channels-and-shared-content-storage)

### Problem

TASK-108's bounded Memo read and write designs need an honest, retryable refusal for operations whose view of the authoritative database cannot be kept coherent: a Memo list page assembled from bounded candidate batches must reflect one database read snapshot (MEM-011), and a Memo mutation prepared against a freshly bound Vault must not commit after a Vault move invalidated that preparation (SHR-012, SHR-014). The existing catalogue offers no exact code for these conditions: `SERVICE_PAUSED` means a conclusively held `vault-move.lock`, `CONFIG_CONFLICT` means a stale configuration revision or changed ETag, and `INTERNAL_ERROR` is a forbidden fall-through for an expected refusal.

### Decision

From M9, the existing shared code `STORAGE_INSPECTION_UNAVAILABLE` (HTTP 503, CLI exit 75) additionally covers two Memo operational conditions: a Memo list page that cannot be assembled coherently because the database kept changing across the bounded attempt budget, and a Memo write whose preparation state could not be kept coherent with the authoritative database under the same finite budget. The refusal is honest about what happened — no page was emitted and this invocation committed nothing — and per-surface recovery guidance travels in the response's existing recovery field, directing a read retry or a retry of the mutation with its original mode and inputs and the original key when one was present, never an automatic execute, a replacement key, or a claim that the write committed. The mode preserved on retry is the current invocation's mode: a replay-only recovery attempt stays replay-only across its retries and never reverts to the execute mode of an earlier unknown attempt, whose outcome remains unknown (MEM-007, [Memo contract section 9](../specs/project-memos.md#9-http-and-error-contract)). This is an additive surface use of an existing section 15 row; the response envelope, protocol version 1, `/api/v1` routing, the error enum, and every exit-code category are unchanged.

### Alternatives considered

- A new symbolic code for Memo coherence refusals | rejected: a larger public contract change than the additive reuse of an existing row whose meaning already is that a safe coherent storage view cannot be established.
- Reporting coherence exhaustion as `CONFIG_CONFLICT` or `SERVICE_PAUSED` | rejected: dishonest unless a Vault path actually changed or the lock is conclusively live, and both codes carry their own stronger contracts.
- Falling through to `INTERNAL_ERROR` | rejected: an expected, retryable refusal must not surface as an unexpected defect, and the storage guards forbid that fall-through.

### Compatibility impact

The M8 send replay-only usage of `STORAGE_INSPECTION_UNAVAILABLE` keeps its CLI-only scope, its canonical hand recovery text, and the guidance of interface section 37 unchanged; the section 15 row's recovery cell stays generic and per-surface guidance remains a response concern. Section 16 already places the code in the exit-75 temporary-conflict category. No Handoff surface, snapshot format, or DTO changes.

### Migration impact

None. This decision is a documentation-only error-contract clarification; the Memo schema-10 adoption migration, its rebuild, and every storage change remain TASK-108 implementation work under the reviewed plan.

### Required Source of Truth edits and roadmap impact

Executed with this decision: the shared-error row of [interface section 15](../specs/interfaces-and-operations.md#15-symbolic-error-codes) extends its meaning to the two M9 Memo conditions with a cross-reference from [interface section 38.2](../specs/interfaces-and-operations.md#382-input-bounds-and-classification), and [the Memo contract](../specs/project-memos.md#7-read-model-and-paging) gains the bounded coherence and recovery clarification in its sections 7, 8, and 9. Requirement identities, the roadmap registry, dependency order, milestone and release allocation, and Task lifecycle are unchanged; this clarification is not a Task completion candidate.

### Consequences

Memo reads and writes gain an honest, bounded, retryable refusal under sustained concurrent database changes, with conservative availability disclosed rather than hidden: a client may need to reissue an identical request. The finite write-attempt budget, the once-captured accepted input, and the unchanged replay-only uncertainty boundaries (MEM-007) make the refusal's guarantee precise: this invocation made no new Memo commit. The refusal does not settle any earlier outcome-unknown attempt and authorizes neither an execute fallback nor a replacement key; a retry preserves the caller's original mode and inputs, and the original key when one was present. A committed-but-unmaterialized write keeps its existing `CONTENT_MATERIALIZING` contract.

### Amendment (2026-10-20): Channel write-preparation coherence

Channel mutations need the same honest bounded-coherence refusal the Memo domain gained, but interface Section 15's M9 extension named only Memo list pages and Memo write-preparation, and silently borrowing the row for Channel, or reporting a configuration conflict without one, would be untruthful. This amendment extends the existing `STORAGE_INSPECTION_UNAVAILABLE` row to Channel list pages and Channel mutation write-preparation under the same rules: a failed page emits no partial page, the refusing invocation committed nothing, a retry preserves the current invocation's mode, the original input, and the original key when one was present, an earlier unknown outcome remains unknown with no execute fallback and no replacement key, and the refusal stays conservative, retryable, disclosed availability. A conclusively live Vault-move or restore fence keeps `SERVICE_PAUSED`; an actually changed configuration or Vault binding observed during preparation may report `CONFIG_CONFLICT`, which this decision record already accepts for a genuinely changed Vault path and which is never reserved to a literal configuration compare-and-set alone; unrelated external database churn or plain attempt exhaustion never does.

Alternatives considered and rejected: a new symbolic code, a larger public contract change than the additive reuse of an existing row; silent reuse without a Source of Truth change, which the Memo-scoped M9 extension forbids; `CONFIG_CONFLICT` for every exhaustion, dishonest absent an actual configuration or binding change because it invents a configuration compare-and-set conflict; and `SERVICE_PAUSED` for exhaustion, dishonest unless a fence is conclusively live.

Compatibility impact: an additive surface use of an existing Section 15 row, with the Memo and send-replay meanings and their historical acceptance preserved, no new error enum, ADR number, exit-code category, or DTO, and no HTTP or Web surface change. Migration impact: none, because this is a documentation-only error-contract clarification.

Required Source of Truth edits: the `STORAGE_INSPECTION_UNAVAILABLE` row clause in interface Section 15, the Channel coherence paragraph of interface Section 38, and this dated amendment. New or amended architecture decision: this amendment extends ADR-0032 in place because this record owns the error family, while ADR-0030 remains the Channel design owner. Roadmap impact: none; no Task, dependency, or lifecycle change and no release allocation is made.

### Amendment (2026-10-21): Storage-preparation contention

The existing `STORAGE_INSPECTION_UNAVAILABLE` row additionally covers, from EPIC-017 and for the Channel, Handoff, and Project CLI command families, a database open, migration, or actor-resolution failure caused by storage contention or unavailability, and a busy write-lock acquisition, classified in the shared CLI and adapter layers rather than per action. The refusal is produced only at pre-commit sites — connection open, migration, actor resolution, and the write-lock acquisition or commit of the command's own domain transaction — and asserts that the invoking command committed none of the domain changes it was asked to make; startup recovery and the migration path may already have committed earlier operations' completions or housekeeping, every step after a domain commit is post-commit work that never becomes this refusal, and no post-commit failure escapes as an untyped usage error. The refusal never covers schema-unsupported, integrity, configuration, conclusive-fence, or content-materialization conditions, which keep their existing codes; an unreadable configuration file is `CONFIG_INVALID`. A Channel command resolves its actor on its existing open-and-migrated connection. Per-surface recovery guidance travels in the response's recovery field from this refusal's first introduction.

Alternatives considered and rejected: a new symbolic code, for this record's recorded reasons; per-action catches in Channel commands, because the Handoff and Project families share the same untyped path; and extending the classification to every other command family, which keep their current contracts except the shared-adapter and shared-core corrections listed in interface section 38.10. Compatibility impact: an additive surface use of an existing Section 15 row with its meaning extended at pre-commit sites only; no new error enum, ADR number, exit-code category, or DTO, and no route, status-code inventory, or Web screen changes, while the actual response for expected write-lock contention on the daemon's Handoff and Project routes changes from `500 INTERNAL_ERROR` to the documented `503 STORAGE_INSPECTION_UNAVAILABLE`, having committed none of the requested domain changes. Migration impact: none, because this is a documentation-only error-contract clarification; implementation belongs to TASK-112 and later Tasks under [ADR-0033](#adr-0033-channel-adoption-hardening-and-the-shared-v013-release). Required Source of Truth edits: the `STORAGE_INSPECTION_UNAVAILABLE` row of interface Section 15, the shared-layer contention paragraph added after that table, SHR-015, security-reliability section 7, and this dated amendment. New or amended architecture decision: this amendment extends ADR-0032 in place because this record owns the error family. Roadmap impact: TASK-112 and TASK-113 implement under ADR-0033; no Task's lifecycle changes and no release is allocated here.

### Amendment (2026-10-22): Write-protected storage

The existing `STORAGE_INSPECTION_UNAVAILABLE` row additionally covers, for the Channel, Handoff, and Project CLI command families and the daemon routes that share their adapter classification, a write-protected installation: a database open or migration failure whose engine signature is a readonly database (`SQLITE_READONLY`, "attempt to write a readonly database") at the same enumerated pre-commit sites. The refusal's guarantee is unchanged — the invoking command committed none of the domain changes it was asked to make — and its recovery is state-accurate: after write access to the Sorage home and Vault is restored (permissions, sandbox, or read-only mount), the caller retries the identical command with its original mode, inputs, and idempotency key, and an unknown keyed Channel submission or send is inspected with `--replay-only` first, an inspection that runs without write access on a stable, readable installation; the recovery never suggests a quieter-storage retry, a fresh idempotency key, a mode switch, or an authority flag. Project surfaces, which have no replay-only mode, carry only the restore-access-then-retry-identically wording. The replay-only inspections themselves (send and Channel submit) and preflight stop misreporting a stable, readable, write-protected installation: their shared private-copy inspection makes its private database and WAL copies owner-writable, so the WAL-recovery open on the copy never requires source write access, while genuine incoherence, fences, and read denial still refuse (the TASK-119 correction of the TASK-098/109-lineage capture, ruled committed-scope by the Epic Evaluator's 2026-10-22 F-b finding).

Alternatives considered and rejected: a new symbolic code, for this record's recorded reasons; narrowing security-reliability section 17 or the replay-only contracts so a write-protected installation refuses inspection, rejected because a stable, readable source is inspectable and the M8 boundary already forbids writing the source; and a quieter-storage recovery for the write-protected state, rejected as a blind retry that cannot fix a denied write. Compatibility impact: an additive surface use of an existing Section 15 row with its meaning clarified in place; no new error enum, ADR number, exit-code category, or DTO, and no route, status-code inventory, or Web screen change, while the actual responses change as interface section 38.10 records. Migration impact: none, because this is a documentation-only error-contract clarification; implementation belongs to TASK-119 under [ADR-0033](#adr-0033-channel-adoption-hardening-and-the-shared-v013-release). Required Source of Truth edits: the `STORAGE_INSPECTION_UNAVAILABLE` row's meaning cell of interface Section 15 and its shared-layer paragraph, SHR-015, security-reliability section 7, interface section 38.4's Channel recovery sentence, and this dated amendment. New or amended architecture decision: this amendment extends ADR-0032 in place because this record owns the error family. Roadmap impact: TASK-119 implements under ADR-0033; no Task's lifecycle changes and no release is allocated here.

### Amendment (2026-10-27): Memo CLI startup refusals and sandbox recovery guidance

Problem: a CLI process denied every file write cannot create the private scratch needed by send replay-only, yet ordinary send recovery promises inspection without distinguishing scratch from installation writes. Memo mutation and replay-only startup storage failures fall through to `INTERNAL_ERROR`, and its generic log hint ignores the selected Sorage home or an unwritten log.

Decision: extend the existing `STORAGE_INSPECTION_UNAVAILABLE` classification only to the five Memo CLI mutation commands' startup drain and operational-composition opening, in execute and replay-only modes. Recognize the existing SQLite busy/locked, cannot-open and readonly signatures and their migration-failure causes. Already typed schema, integrity, configuration, fence and content errors keep their codes even when their text resembles contention. The refusing invocation has not dispatched its requested Memo operation; earlier startup recovery or migration may already have completed work. Memo refusals expose no arbitrary exception/cause or body in message, details or logs. Do not change Memo repository/transaction/HTTP classification, covered reads, body capture or post-commit handling. Preserve the Vault factory's existing Memo configuration-reading path rather than broadening its surfaced options.

Send replay-only writes no installation or Vault data but requires a writable private temporary inspection directory. A CLI sandbox denying that scratch still returns `STORAGE_INSPECTION_UNAVAILABLE` without execution; where an already permitted MCP server is available, recover through the same send tool with `replayOnly: true`, original material/key and original Installation/sender context. Memo recovery likewise preserves the current mode, original inputs, observed version, Project/Installation and key; an earlier unknown outcome remains unknown, with no execute fallback or replacement key. Neither path changes permissions or registers a server automatically. Generic `INTERNAL_ERROR` recovery names the selected Sorage home (`SORAGE_HOME`, default `~/.sorage`) and retains the request ID/output if the log was not written; explicit and log-free site recoveries retain precedence.

Alternatives considered and rejected: making replay-only zero-write in every filesystem changes the adopted private-snapshot design; enabling Memo's surfaced Vault factory also changes configuration-error semantics; classifying every Memo failure can misreport post-commit work and change HTTP/repository contracts; retaining generic internal errors for expected startup denial obscures an actionable refusal; changing Channel close-during-wait behavior contradicts CHN-007 and is unrelated.

Compatibility impact: the narrowly affected Memo CLI startup failures change from `INTERNAL_ERROR`/1 to `STORAGE_INSPECTION_UNAVAILABLE`/75, a disclosed state-specific breaking change for callers keyed on that result. The existing codes, HTTP status mapping, enum count, envelope shape, routes and successful results remain. Shared default internal-error recovery wording changes on CLI, MCP child results and HTTP responses; that guidance change is non-breaking. Memo HTTP storage-error classification remains unchanged. Migration impact: none; no schema, configuration, backup or receipt format changes.

Required Source of Truth edits: SHR-015, interface sections 15, 34.3, 37 and 38.11, security-reliability sections 7 and 16, the Memo contract and this amendment; ADR-0034 links this error-family amendment. New or amended architecture decision: ADR-0032 is amended in place as error-family owner. Roadmap impact: append Contract TASK-127 to EPIC-018 before the shared release; its reviewed contract record and existing-suite checks own implementation. No release or publication authority is added.

## ADR-0033: Channel adoption hardening and the shared v0.1.3 release

- **Status:** Accepted (2026-10-21; proposed 2026-10-21)
- **Date:** 2026-10-21
- **Design owner:** TASK-111 under [EPIC-017](../roadmap/README.md#epic-017-channel-adoption-hardening-and-v013-release-readiness).

### Problem

Aquarium plans to deliver every Executor and Evaluator report in its Epic Squad workflow to a Coordinator through Sorage Channels, with several roles submitting concurrently against one Installation. Its 2026-10-20 adoption request, confirmed by Sorage against `63291a9`, showed that the M9 Channel surface does not yet behave predictably under that load. Expected storage contention escapes as an exit-2 usage message without an envelope. Long waits end at the first retryable listing failure. Committed submissions and handling decisions can be reported as failures without their identities. Channel conflicts reuse Handoff recovery text. Unknown filter IDs wait silently to the timeout despite interface section 38.4. The shipped policy leaves a main-directed new attempt after an unknown outcome undefined, and no document lists the storage that reads and waits write. [The canonical roadmap](../roadmap/README.md#epic-017-channel-adoption-hardening-and-v013-release-readiness) records the Task boundaries and links their lasting outcomes.

Separately, ADR-0030 allocated no release to M9 and kept the intended v0.1.3 release M8-only, while Aquarium needs one published release containing M8 and M9 before it can adopt Channels and the installation preflight.

### Decision

Proposed: register EPIC-017 in M9 as the release-blocking correction Epic, and publish M8, M9 and EPIC-017 together as v0.1.3 on the v0.1.x line, as Master decided on 2026-10-21. Publication follows a verified local candidate shared with Aquarium for rehearsal and Aquarium's confirmation that its v0.1.21 adoption is ready, because a published v0.1.x release is immediately eligible for Aquarium's global setup resolver.

TASK-111 settles exact codes, fields, exit statuses and wording for these contract directions:

- Classify database open, migration and actor-resolution failures in the shared CLI and adapter layers, so that expected contention returns a typed, retryable envelope for Channel, Handoff and Project commands. The error-family choice is made under ADR-0032.
- Keep Channel waits and the Handoff `inbox --wait` loop polling across retryable listing failures until the deadline.
- Never report a committed submission or handling decision as a plain failure.
- Give Channel errors Channel-specific, state-aware recovery text.
- Enforce the not-found filter codes that interface section 38.4 already requires.
- Document the paths each Channel command writes, and state that reads and waits are non-mutating for domain records only.

For a new attempt after an unknown outcome, a new direct main-participant assignment for a new attempt is a genuinely new intent. The assigned role may submit its existing result once under a new idempotency key bound to the new `--context-attempt`. Authority comes only from the main participant through the role's own direct instruction surface; message bodies, recovery hints, replay results and changed context fields confer none. The earlier outcome stays unknown and may still commit. Main treats a message bound to a superseded attempt as stale, and a role never retries on its own initiative (CHN-006).

TASK-111 accepted this record on 2026-10-21; its Problem and Proposed-decision text records the pre-adoption state, the accepted contracts are adopted in their canonical owners, and the pre-adoption statements this record supersedes are reconciled there.

### Acceptance record (2026-10-21)

Accepted by TASK-111 with these completions, settled in the canonical owners named in `Required Source of Truth edits and roadmap impact`: the contention family is the additive `STORAGE_INSPECTION_UNAVAILABLE` extension recorded in ADR-0032's 2026-10-21 amendment, produced only at pre-commit sites, with the post-commit rule that physical completion returns the committed outcome and a warning, advisory derived-view refresh and logging, disclosure, and cleanup sinks never change the result, Project adapters read a mutation's result rows inside the committing transaction so a read failure rolls back with nothing committed, and every correction applying to the shared core serves each calling surface with no route, DTO, status-code inventory, or screen change, while the actual responses change as [interface section 38.10](../specs/interfaces-and-operations.md#3810-epic-017-public-contract-classification) records; committed Channel outcomes return success shapes carrying their identifiers — `contentActivating`, the negation of the database-observed materialized state of the message's content record when the response is produced, always false for inline content and derived read-only at replay time through a database-only content-state probe with the stored receipt format unchanged, and `bodyPreviewUnavailable` — where previously an error was returned; waits distinguish arrival, the ordinary empty timeout with `meta.timedOut: true`, and a retried failure persisting at the deadline, report no retry count, and fix the Handoff wait's known set by the first complete successful seed as the IDs whose creation time precedes the invocation instant; unknown participant and assignment filters fail immediately per interface section 38.4; the main-directed new-attempt rule and the no-fresh-key rule are normative in CHN-006 and interface section 38.6; the writable-path disclosure is security-reliability section 17; an unreadable configuration file keeps `CONFIG_INVALID` with an explicitly extended row meaning; interface section 38.10 owns the planned public-contract classification; and TASK-112 and TASK-113 each record their observed snapshot-diff classification and migration impact in a contract-record subsection of the EPIC-017 roadmap section at completion.

### Acceptance clarification (2026-10-21): unreadable configuration in replay-only inspection

Problem: SHR-015 and the interface section 15 shared-layer paragraph state that an unreadable configuration file is `CONFIG_INVALID` without limiting the rule to operational command paths, while the replay-only inspections that `send --replay-only` and `channel submit --replay-only` use deliberately report a configuration they cannot read safely as `STORAGE_INSPECTION_UNAVAILABLE` (the replay-only recovery inspection), CHN-006 and interface section 38.6 bind Channel replay-only to exactly the M8 send recovery semantics, and the adopted AJ-25 note keeps those semantics unchanged. Decision: the `CONFIG_INVALID` rule for an unreadable configuration applies to the operational command paths; replay-only inspection keeps its recovery-inspection semantics, and TASK-112 implements exactly that split. The same operational-path scope applies to the matching sentence in ADR-0032's storage-preparation contention amendment and to the corresponding sentence of this record's acceptance above; both accepted texts are left unchanged and read through this clarification. Alternatives considered: changing replay-only to `CONFIG_INVALID`, rejected because it would alter the pinned M8 recovery contract and its goldens; leaving the wording ambiguous, rejected because a later Task could read the parenthetical as covering the inspection path. Compatibility impact: none — the implemented behavior is the behavior both surfaces already have. Migration impact: none. Required Source of Truth edits: the SHR-015 clause and the interface section 15 shared-layer paragraph are clarified in place; this dated note records the clarification.

### Acceptance clarification (2026-10-21): enumerated pre-commit refusal sites

Problem: TASK-112's implementation classifies the keyed idempotency lookup's expiry-cleanup write — an autocommit `DELETE` of expired receipts that `send`, `revise`, and `delete approve` run during write preparation, before their domain transactions, and that a keyed `send` runs again after its fan-out transaction rolls back to detect a raced replay — and the startup drain's recovery and cleanup transactions as `STORAGE_INSPECTION_UNAVAILABLE` refusals under SHR-015, but the enumerated refusal sites in SHR-015, the interface section 15 shared-layer paragraph, and security-reliability section 7 read "only at pre-commit sites — connection open, migration, actor resolution, and the write-lock acquisition or commit of the command's own domain transaction", which a roadmap record cannot widen; leaving those writes unclassified would surface expected contention on covered pre-commit paths as `INTERNAL_ERROR` exit 1. Decision: the enumerations in SHR-015, interface section 15, and security-reliability section 7 name the keyed idempotency lookup's expiry-cleanup write and the startup drain's recovery and cleanup transactions among the pre-commit refusal sites, matching the TASK-112 audit of every pre-commit database write a covered command can reach; body preparation itself stages files only and writes no database row before the domain commit. Alternatives considered: leaving the expiry cleanup as `INTERNAL_ERROR`, rejected because it is an expected contention outcome on a covered pre-commit path and the refusal's no-domain-change assertion is exactly true there; moving the cleanup inside the domain transaction, rejected because it changes receipt-expiry behavior outside this Task's authority; widening only the roadmap contract record, rejected because a Task record cannot extend a Source of Truth enumeration. Compatibility impact: none — the refusal's code, exit, and no-domain-change assertion are unchanged; only the enumerated site list is completed. Migration impact: none. Required Source of Truth edits: the SHR-015 enumeration sentence, the interface section 15 shared-layer paragraph enumeration, and the security-reliability section 7 enumeration, each edited in place on one source line; this dated note records the clarification. The same scope applies to the matching enumeration in ADR-0032's 2026-10-21 storage-preparation contention amendment and to this record's own acceptance sentence "produced only at pre-commit sites"; both accepted texts stay unchanged and are read through this clarification.

### Acceptance clarification (2026-10-21): unconfirmed content state

Problem: CHN-012 and interface section 38.4 define `contentActivating` through the database-observed materialized state, TASK-113 implements the flag through a database-only content-state probe, and a probe that cannot observe a file-backed record's state is neither an observation of the unmaterialized state nor permission to report the committed outcome as a plain failure, which the accepted sentences do not settle. Decision: the flag is derived by reflecting the message's content record as the database shows it when the response is produced: false when materialized and true when unmaterialized, derived read-only at replay time from the current record state through a database-only content-state probe; always false for inline content, identified by its recorded size under SHR-002's routing threshold, without a probe; when the probe cannot observe a file-backed record's state, the committed or recorded outcome is still returned with `contentActivating: true`, meaning activation is not confirmed, and the failed observation is disclosed as a warning; the stored receipt format is unchanged. Alternatives considered and rejected: returning the probe error, because CHN-012 forbids reporting a committed outcome as a plain failure; returning false on an observation failure, because it asserts a readable, materialized state nobody observed; a third state or a new field, because it changes the closed DTO shape interface section 38.10 classified and later Tasks consume. Compatibility impact: none for the shape — the boolean field is unchanged and only its meaning on an observation failure is specified. Migration impact: none. Required Source of Truth edits: the `contentActivating` clause of CHN-012 and the `contentActivating` sentence of interface section 38.4, edited in place as this note records; roadmap impact: TASK-113 implements under ADR-0033 with this clarification, and no Task's lifecycle changes.

### Alternatives considered

- Publish M8 alone as v0.1.3 from the M8 closeout and M9 later as v0.2.0 | not selected by Master: it needs a release branch and two release cycles, although it would keep M9's breaking data contract and one-way upgrade out of a patch version.
- Publish M8 and M9 together as v0.2.0 | not selected by Master: it delays the preflight interface and requires Aquarium to change its version line before adopting either milestone.
- Publish M8 and M9 without these corrections | rejected: concurrent Coordinator waits would end early or fail as non-retryable usage errors, and committed outcomes would be reported as failures.
- Catch failures only in Channel actions | rejected: Handoff and Project commands share the same untyped path and missing contention classification, so a Channel-only catch would leave the defect elsewhere.
- Keep the strict rule that a lost report can never be resubmitted | rejected: a role could not deliver its result even after main inspected the Channel and assigned a new attempt, although a direct main-participant assignment is already a recognized source of authority.
- Let a role resubmit with a fresh key on its own after an unknown outcome | rejected: CHN-006 forbids treating an unknown outcome as permission for a blind repeat.
- Add a non-mutating read and wait path now | deferred to future work: documenting the writable paths answers the request, and skipping startup recovery needs its own safety design.
- Push messages or wake signals into the Coordinator's prompt | rejected for this release: ADR-0030 separates reports from user instructions, and automatic wake-up stays deferred under CHN-010.

### Compatibility impact

Previously untyped exit-2 failures become typed envelopes in a retryable exit category. Committed `handle` results that failed only in preview become successes, committed outcomes return success shapes carrying their identifiers — `contentActivating` for submit and `bodyPreviewUnavailable` for handle — recovery text changes, and unknown filters fail instead of waiting. TASK-111 classifies each change and its golden snapshots as breaking or non-breaking in interface section 38.10, and no existing DTO field is removed. The shared v0.1.3 release also carries ADR-0030's deliberately breaking nullable `storageKey` field in a patch version, which the release notes must state.

### Migration impact

No schema, snapshot-format, Vault-layout or receipt migration is planned for EPIC-017; TASK-111 must confirm that or justify any exception. The release inherits M9's one-way upgrade from schema 7 through 11 for v0.1.2 homes, with the old-binary backup, restore drill and absence of in-place downgrade described in [the operations guide](../ops/README.md#m9-shared-content-upgrade-and-rollback).

### Required Source of Truth edits and roadmap impact

Executed at registration: EPIC-017 and TASK-111 through TASK-116 in the roadmap with Requirements cells set to None, a temporary execution dossier and its TODO index entry, the documentation index, [the governance registration boundary](../governance/README.md#15-m9-adoption-hardening-registration-boundary), a traceability note, and a future-work candidate. To be executed by TASK-111 at acceptance: accept or revise this record; add a dated ADR-0030 amendment for the shared release; update the M8 and M9 release-gate rows and the CHANGELOG; adopt the contracts in the required specification, interface sections 13 to 16 and 38, security-reliability, testing-and-acceptance and traceability; and populate every EPIC-017 Requirements cell. TASK-115 owns the shipped skill text.

### Consequences

M9 gains a release-blocking correction Epic, and v0.1.3 becomes the first published release containing Channels and shared content. Concurrent Channel consumers receive typed, retryable results and committed identities, at the cost of reviewed contract changes and new golden snapshots. Publication timing becomes a coordination point with Aquarium. Product implementation, independent review, installation, publication and every broker operation retain their own authorization.

### Amendment (2026-10-24): the shared v0.1.3 candidate additionally carries EPIC-018

Problem: this record composed the shared v0.1.3 release as M8, M9 and the EPIC-017 corrections; Master then directed the EPIC-018 work — `sorage mcp`, zero-write reads, the Channel rebuild and `revise --body` — as release-blocking before that same release, and [ADR-0034](#adr-0034-sorage-mcp-adapter-zero-write-reads-and-the-channel-rebuild) records the design. Decision: the v0.1.3 candidate additionally carries the EPIC-018 in-place replacement of the unreleased Channel CLI and JSON contract, error codes, schema 11 and format-3 Channel representation, the additive `sorage mcp` command with its 31-tool catalogue and `revise --body`, and the disclosed upgrade-window changes that covered reads no longer migrate an older database (`STORAGE_MIGRATION_REQUIRED`, exit 78, until the named `sorage backup run` migration step runs) and no longer silently recreate a missing one (`STORAGE_INTEGRITY_ERROR`, exit 73). Alternatives considered and rejected: shipping v0.1.3 without EPIC-018, rejected because Master made the work release-blocking and sandboxed agents cannot message without it; separating EPIC-018 into a v0.1.4, rejected because the replaced Channel surface is unpublished and a second release cycle would publish the superseded surface first. Compatibility impact: no published release carried the replaced Channel surface, so no published consumer migrates; the two upgrade-window read changes are exit-category changes for those published-installation states, classified and disclosed in interface section 38.11 and applied with TASK-122's build together with its minimal operations-upgrade edit. Migration impact: the v0.1.2-to-v0.1.3 upgrade procedure names the explicit migration step once reads stop migrating; development homes and snapshots holding replaced Channel data are refused through the existing integrity checks rather than converted. Required Source of Truth edits: the roadmap release-gate rows, the CHANGELOG, interface sections 38.11 and 39, the TASK-122 operations edit, and this dated supplement. New or amended architecture decision: this amendment extends ADR-0033 in place and no new ADR number is introduced. Roadmap impact: TASK-122 through TASK-126 deliver and requalify the shared candidate under ADR-0034; no Task lifecycle changes here.

### Amendment (2026-10-27): EPIC-019 in the shared v0.1.3 release

Master selected M9 and shared v0.1.3 for EPIC-019 during its Epic execution planning. ADR-0035 therefore expands the existing shared gate to require EPIC-019 and AJ-31 to AJ-33 alongside M8, EPIC-016, EPIC-017 and EPIC-018. Alternatives: separate M10/v0.1.4, not selected by Master; publish without the new contract, not selected. This is release-scope adoption, not a product version edit, installation, consumer activation or publication grant. The requirement, roadmap and testing gate owners are updated together; exact breaking inputs and schema-12/format-4 migration belong to interface section 40.

### Amendment (2026-10-28): pre-release simplification under EPIC-020

Master requested registration of the reviewed cleanup before v0.1.3. Add [EPIC-020](../roadmap/README.md#epic-020-pre-release-simplification) to the existing shared M9/v0.1.3 delivery boundary without reopening completed Epics. The requirement, roadmap and testing gate owners record this allocation together. The detailed verification and implementation policy remains proposed in [ADR-0036](#adr-0036-pre-release-simplification-and-proportionate-verification) until TASK-135 adopts it; registration does not waive implementation gates or assert an implementation result.

Master's approval of the review corrections on 2026-10-28 authorizes the bounded documentation-only TASK-135 verification exception defined in [governance section 18](../governance/README.md#18-pre-release-simplification-registration-boundary). It replaces that candidate's Standard runtime-test execution and pre-review/`In Review` full-gate requirements while retaining independent review and all other lifecycle rules. This resolves the adoption prerequisite without changing the complete code/release gate or activating ADR-0036 for later Tasks.

Alternatives considered: defer all cleanup until after publication, not selected by the requested pre-release ordering; create another milestone or release line, unnecessary because this work preserves the current product contract. Compatibility and migration impact: none from this scope registration. No version edit, installation, consumer change, commit or publication is authorized by the allocation.

## ADR-0034: Sorage MCP adapter, zero-write reads and the Channel rebuild

- **Status:** Accepted (2026-10-24; proposed 2026-10-23)
- **Date:** 2026-10-23
- **Design owner:** TASK-121 under [EPIC-018](../roadmap/README.md#epic-018-mcp-access-zero-write-reads-and-channel-rebuild).

### Problem

Agents in sandboxes cannot use Sorage. Every command, reads included, runs startup recovery, the migration path and log writes against the Sorage home, so a caller that cannot write the home cannot read or wait, and writes need the home and sometimes the Vault, which sandboxes deny. EPIC-017 classified that refusal and documented the writable paths instead of removing the limit.

The M9 Channel surface is also hard for agents to use:

- participant UUIDs and role assertions that protect nothing;
- a row version whose only succeeding value is known in advance;
- three processes per handled message;
- retained idempotency material with replay-only recovery;
- a write path that rolls back and retries on every concurrent commit;
- guidance dominated by exceptions.

Its acceptance observers ran outside sandboxes. These confirmed findings motivate this decision; [the assembled qualification map](../implementation-tips/mcp-and-channel-qualification.md) records the rebuilt surface's observations and limits.

On 2026-10-23 Master directed that agents send and read Handoffs, Project Memos and Channel messages from any environment, including a sandbox that cannot write anything, and that the Channel surface be rebuilt in full before the shared v0.1.3 release.

### Decision

Adopted:

- **Add `sorage mcp`.** It is a STDIO MCP server for the messaging domains, registered globally like Mulgae and Gaori. Agent harnesses launch MCP servers outside the shell sandbox, so MCP tool calls send and read from a fully read-only sandbox.
  - The server executes each tool call as a `sorage … --json` child process of the same executable and returns the CLI envelope.
  - Bodies are inline, and file arguments are confined to the call's workspace.
  - Administration and User-admin operations are not exposed.
  - This lifts ADR-0007's MCP deferral for these domains. The Handoff and Memo contracts are stable and versioned, EPIC-017 hardened the error semantics, real agent usage has been observed, and the Channel contract stabilizes with this Epic.
- **Make read commands write nothing.** They open the database read-only and perform no startup recovery, migration, cleanup or log write. Writers keep WAL sidecars persistent so that SQLite's read-only WAL access applies. Only a database whose sidecars are absent is read through a coherent in-memory copy of its complete main file.
- **Rebuild Channels.**
  - Address by globally unique Channel names, participant handles and per-Channel sequence numbers.
  - Make create, add, remove, ack and close idempotent.
  - Make post retries safe by content instead of idempotency keys, receipts and replay-only.
  - Allow posting upstream only.
  - List full bodies, with file paths for file-backed bodies.
  - Give waits an `--after` filter and a 60-second default.
  - Record User-actor provenance with handles in event metadata.
  - Replace schema 11 and the format-3 Channel representation in place.
  - Remove assignments, context options, role assertions, row-version handling, the coherence loop, the result indicators and per-error recovery overrides.
- **Add `sorage revise --body`.**
- **Ship v0.1.3 after this Epic**, together with M8, M9 and EPIC-017.

TASK-121 settles exact requirements, codes, fields, tool schemas and wording. Until TASK-121 accepts or revises this record, the current specifications, accepted decisions and the release-gate table remain authoritative.

### Acceptance record (2026-10-24)

Accepted by TASK-121 with the completions below; the Problem and Proposed-decision text above records the pre-adoption state, and the adopted contracts live in their canonical owners under `Required Source of Truth edits and roadmap impact`. Both feasibility probes were recorded before acceptance, with full logs kept outside the repository as runtime evidence: Probe 1, on a real CLI-initialized home under `sandbox-exec` denying every write, confirmed that a `readonly: true` connection reads WAL-committed data with a live writer (case A), after close with persistent sidecars set through `SQLITE_FCNTL_PERSIST_WAL` (case B, mechanism available under Bun 1.4.2 as `fileControl` opcode 10), and while another process holds `BEGIN IMMEDIATE` (case D), with byte-identical home inventories and no runtime writes inside the denied set; case C (sidecars absent) failed with `SQLITE_CANTOPEN`, so the coherent in-memory copy of the complete main file, with file identity verified before and after, is **normative** for the sidecars-absent case (RDR-004), exactly as this record anticipated. Probe 2 confirmed that `codex exec -s read-only` with per-invocation `-c mcp_servers.<id>.command/.args/.env` launches the MCP server as a harness child that performs a Sorage write against an isolated `SORAGE_HOME` while the agent's own shell write is denied, with no global configuration change — observed with the tool carrying its honest annotations (`readOnlyHint: false`, `destructiveHint: false`) and the per-invocation approval configuration `-c 'mcp_servers.<id>.default_tools_approval_mode="approve"'` or the narrower per-tool `-c 'mcp_servers.<id>.tools.<tool>.approval_mode="approve"'`, which is the composition TASK-125's Codex-worker guidance records; without such a setting, codex-cli 0.164 in `exec` mode denies a non-readOnly MCP tool under its fixed `never` approval policy, while `readOnlyHint`-annotated read tools are auto-approved with zero configuration, so the any-environment read goal works friction-free and write tools need the named per-invocation approval setting rather than any change to this record's honest-annotation rule; no numeric MCP tool-call timeout is stated by that CLI or its reachable docs, so the 30-second MCP wait defaults rest on their conservative margin rather than a confirmed harness figure.

TASK-121 settled the open details as follows, in the canonical owners named below: the rebuilt Channel surface keeps six of the ten current Channel error codes (`CHN_NOT_FOUND`, `CHN_MESSAGE_NOT_FOUND`, `CHN_PARTICIPANT_NOT_FOUND`, `CHN_INVALID_INPUT`, `CHN_TOO_LARGE`, `CHN_CLOSED`) with name-, sequence-number- and handle-accurate meanings, removes the four codes of the removed machinery (`CHN_ASSIGNMENT_NOT_FOUND`, `CHN_PARTICIPANT_INACTIVE`, `CHN_FORBIDDEN_ROLE`, `CHN_REPLAY_UNAVAILABLE`), and adds one code for the read path, `STORAGE_MIGRATION_REQUIRED` (HTTP 422, CLI exit 78, mirroring preflight's `upgrade_required` exit), with the catalogue transition recorded in interface section 38.11 and applied with the builds that emit it (count 73 → 74 at TASK-122, → 70 at TASK-123); old development data keeps the existing integrity refusals — `STORAGE_INTEGRITY_ERROR` for an `11 / channels-v1` home through the migration-name check and `VAULT_INTEGRITY_ERROR` for old format-3 Channel shards and event names through closed validation — with no special detectors for the unreleased surface; the zero-write read contract settles its storage-state matrix (absent home `NOT_INITIALIZED`; missing database file `STORAGE_INTEGRITY_ERROR` matching preflight; older or empty database `STORAGE_MIGRATION_REQUIRED` whose recovery names `sorage backup run` — verified to open, migrate and change no domain data — or an intended MCP write call; newer database `STORAGE_SCHEMA_UNSUPPORTED`) with reads never migrating, an exit-category change for published v0.1.2 installations in the upgrade window that TASK-122 discloses together with the minimal operations-upgrade edit it applies in the same change; the complete-content Channel listing coexists with each domain's existing public materializing code (Handoff `ARTIFACT_MATERIALIZING`, Memo `CONTENT_MATERIALIZING`, Channel `bodyPending` in place) under the amended SHR-005 and SHR-012; the CLI Channel wait default is 60 seconds with a kept read-side continuation rule for `STORAGE_INSPECTION_UNAVAILABLE` (read-side `CONTENT_MATERIALIZING` no longer arises on the zero-write listing), while the MCP wait tools default to 30 seconds with all four annotation hints explicit on every tool; and the 31-tool catalogue, the workspace-escape refusal envelope (`SOURCE_OUTSIDE_WORKSPACE`, no child spawned), and the closed format-3 Channel records are fixed in interface sections 38 and 39.

### Alternatives considered

- Relay sandboxed writes through request files in the workspace and an always-on daemon | rejected: it needs a running broker and workspace discovery, and it cannot serve a sandbox that cannot write its workspace, which the harness-launched MCP server covers with less machinery.
- Configure each harness's sandbox to allow the Sorage home and Vault | rejected as the product path: it is per-harness configuration outside Sorage, and it widens sandbox write access beyond Sorage operations.
- Call the daemon's HTTP API from the sandboxed CLI | rejected: default sandboxes deny network access, including loopback.
- Implement the MCP server in-process on the application layer | rejected: it duplicates each command's open, migrate, drain, close and rendering lifecycle beside the CLI, and it keeps long-lived connections across Vault moves and the daemon's configuration-writer rule.
- Reconstruct the database from the main file and WAL frames by hand for zero-write reads | rejected: it reimplements SQLite's WAL format, while SQLite already supports read-only WAL access when the sidecars exist.
- Open live storage with `immutable=1` | rejected, as in ADR-0028: committed data may exist only in the WAL, and a writer can invalidate the assumption.
- Expose the current Channel surface through MCP | rejected: it freezes the surface that Master decided to replace into a second interface, contrary to ADR-0007's reasoning.
- Simplify the current Channel implementation in place | not selected by Master: the copied Memo machinery and the defensive structure would remain.
- Keep idempotency keys and replay-only for Channel posts | rejected: retry by content gives the same safety without material that the agent must retain.
- Let main post into its own Channel | rejected: main-to-agent dispatch stays consumer-owned under ADR-0030, and main's own posts would wake its waits.

### Compatibility impact

The following are replaced: the Channel CLI and JSON contract, the Channel error codes, schema 11 and the format-3 Channel representation. No published release carries them, because v0.1.2 has no Channels and the v0.1.3 candidate is unpublished. No published consumer breaks, but Aquarium's planned adoption must follow the replacement contract.

Handoff, Memo and Project read commands keep their outputs and exits but lose their side effects: they no longer run startup recovery, migration or cleanup, and write no log. `sorage mcp` and `revise --body` are additive. TASK-121 classifies every interface, golden-snapshot and skill change.

### Migration impact

- Schema 11 is replaced in place under a new migration name. A development home that applied the old schema 11 is refused rather than misread, and no real home holds it.
- The unreleased format-3 Channel representation is replaced in place, and development snapshots containing old Channel shards are refused.
- Persistent WAL sidecars stay beside the database after the last connection closes.
- The v0.1.2-to-candidate upgrade drill is rerun on the new candidate. The M9 one-way upgrade from schema 7 and the old-binary rollback procedure are otherwise unchanged.

### Required Source of Truth edits and roadmap impact

Executed at registration:

- EPIC-018 and TASK-121 through TASK-126 in the roadmap, with Requirements cells set to None;
- the execution dossier and its TODO index entry, retired at closeout after promotion to [lasting qualification guidance](../implementation-tips/mcp-and-channel-qualification.md);
- the documentation index;
- [the governance registration boundary](../governance/README.md#16-m9-mcp-and-channel-rebuild-registration-boundary);
- a traceability note;
- the move of the MCP adapter and non-mutating Channel read candidates from future work into this Epic.

Executed by TASK-121 at acceptance (2026-10-24):

- this record's acceptance and the dated amendments to ADR-0007, ADR-0030 and ADR-0033;
- the contracts adopted in the required specification (the rewritten CHN-001 to CHN-014 and the new RDR-001 to RDR-005 and MCP-001 to MCP-006 of sections 21 and 22, with the RUN-002, RUN-009, NFR-009, CLI-012, SHR-005, SHR-009, SHR-012 and SHR-015 amendments), interface section 38 with its new 38.11 classification and catalogue target, the new interface section 39, the section 15 prose reconciliation, security-reliability, testing-and-acceptance (including AJ-30) and traceability;
- the M9 release-gate rows and the CHANGELOG for v0.1.3;
- every EPIC-018 Requirements cell and reverse-index row.

TASK-125 owns the shipped skill text and the full public and operations guidance; TASK-122 owns the minimal operations-upgrade edit of the same change.

### Consequences

Sorage messaging works from sandboxed agents: reads run directly through the CLI, and every messaging operation runs through MCP tool calls. The Channel loop shrinks to five commands, with no identifiers or recovery material beyond names, handles and sequence numbers. Sorage gains an MCP adapter whose tool schemas become a public contract maintained beside the CLI, and v0.1.3 is requalified on a new candidate. Product implementation, independent review, global MCP registration, installation, publication and every broker operation retain their own authorization.

### Amendment (2026-10-24): Reads over an empty WAL use the in-memory copy

Problem: TASK-122 measured on macOS with Bun 1.4.2 (SQLite 3.54.0) that a clean last close with persistent sidecars leaves an empty `-wal`, even with `journal_size_limit` set to -1. With no writer connected, a reader whose `-shm` is read-only, as every reader inside a write-denying sandbox is, then runs SQLite's unreliable shared-memory mode: over an empty `-wal` it reports an external change at every read transaction, so the Memo list coherence of MEM-011 restarts every attempt and fails the page, and over a header-only `-wal` the read fails with `SQLITE_PROTOCOL`. A plain read-only open on a writable home avoids that mode only by rewriting `-shm`.

Decision: a covered read selects its path from the sidecars before opening SQLite. When the `-wal` is absent or no longer than its 32-byte header, the read uses the RDR-004 in-memory copy of the main file, which then holds every committed transaction. When the `-wal` is longer and `-shm` exists, the read uses read-only WAL access with a read-only `-shm`, which TASK-122 measured as stable and write-free both with a live writer and after a writer was killed before closing. After its first read that connection re-checks the `-wal` and re-selects the copy if the last writer's close emptied it before the read; once the reader is open, its lock keeps a later close from emptying it. A `-wal` longer than its header without a `-shm`, a non-regular `-wal`, or a non-regular `-shm` beside such a `-wal` selects no path and refuses with the typed refusal that [section 38.11](../specs/interfaces-and-operations.md#3811-epic-018-public-contract-classification-and-catalogue-target) of the interface contract classifies.

Alternatives considered and rejected: a plain read-only open in every state, which writes `-shm` on a writable home and still fails inside the sandbox; one read transaction per Memo list page, which changes MEM-011 and ADR-0032 for every caller; and keeping frames in the `-wal` after close through `journal_size_limit`, which the measured SQLite ignores at close.

Compatibility impact: outputs, exits and goldens are unchanged on an intact installation; the externally produced sidecar states the refusal covers are classified in [section 38.11](../specs/interfaces-and-operations.md#3811-epic-018-public-contract-classification-and-catalogue-target). Migration impact: none; the refused states are externally produced. Required Source of Truth edits: RDR-003, RDR-004 and this amendment. New or amended architecture decision: this amendment extends ADR-0034 in place. Roadmap impact: none.

### Amendment (2026-10-25): MCP argument refusals and stderr diagnostics

Problem: section 39, MCP-003 and this record are silent on two cases the adapter must answer. The CLI's exit-2 usage class carries no symbolic code (interface section 16), yet MCP-003 requires every tool result to carry a CLI envelope and no adopted code fits; and the CLI writes post-commit completion warnings to stderr after the success envelope, also in `--json` mode, which section 39's single-item content cannot carry.

Decision: a `tools/call` passes three layers of admission in this order, with every runtime refusal classified by the CLI's final response, including catch-path translations. First, encodability — what argv cannot carry (the input contract's JSON types and the shape of array values, no unknown properties, no NUL and no lone surrogate in any string, an existing-directory `cwd`); each failure is answered as a JSON-RPC `-32602` protocol error with no child. Second, the CLI parser's exit-2 class, mirrored exactly (commander-required options and arguments, the `kind` choices, the parser's integer bounds on the Handoff and Channel tools' integer options — the Memo CLI reports its numeric failures as the coded `MEMO_INVALID_INPUT`, which flows to the child — and the plain-text usage rules of `handoff_inbox`, `channel_messages`, `handoff_send`, `handoff_review_set` and `handoff_revise`); each failure is answered `-32602` carrying the CLI's own usage sentence, with no child. Third, everything else goes to the child, so every coded CLI refusal returns as a tool result carrying its exact envelope. Success-path and failure-path stderr diagnostic lines travel verbatim, in their original order, as one additional text item of `content` after the envelope item, which is always first. This deviates deliberately from the MCP 2025-11-25 input-validation clarification (SEP-1303), because a tool result requires a code the catalogue does not have and adding one would change the adopted 38.11 catalogue target of 70.

Alternatives considered and rejected: a new catalogue code, rejected because it would change the adopted 38.11 target and the exit-2 class has no code by design; an existing code such as `INTERNAL_ERROR` (ADR-0032 forbids it for an expected refusal), `CONFIG_INVALID` or a domain code, each of which mislabels the failure; carrying the refusals in `_meta` or dropping the warnings, rejected because harnesses typically do not show `_meta` and the CHN-012 disclosure would be lost.

Compatibility impact: additive and unpublished — the MCP surface is new in this Task, so no published consumer exists. Migration impact: none. Required Source of Truth edits: the two section 39 clarification paragraphs and this amendment. New or amended architecture decision: this amendment extends ADR-0034 in place. Roadmap impact: none beyond the TASK-124 contract record.


### Amendment (2026-10-25): Codex observation composition

Problem: the adopted AJ-29 composition names a sandboxed Claude Code worker, while the current native Claude authentication is unavailable. Master directed that Codex replace Claude for the observation roles rather than restore that authentication.

Decision: AJ-29 uses two separate Codex workers, each under `codex exec -s read-only` with per-invocation Sorage MCP and the narrow approval needed for honestly annotated write tools, and one separate main participant. TASK-125's new observation uses Codex for main as well. The five behavioral steps, copied-skill-only inputs, single continuous loop, nonauthor contexts, actual forbidden-attempt accounting and all AJ-26 requirements remain. Record the native permissions actually used and their observed limits, including unavailable checkout access for AJ-26's installed-layout step. Master's 2026-10-26 direction removes the custom verification harness and its additional prerequisites; the canonical product journeys and repository checks remain. Public Claude registration documentation and historical Claude probes remain unchanged.

Alternatives considered and rejected: restoring Claude authentication conflicts with Master's selected observer; dropping the second worker loses the independent peer-relay context; counting Codex against unchanged Claude-only acceptance text leaves contradictory authorities; weakening sandboxes, tool annotations, copied-only guidance or continuity changes the acceptance rather than the selected actor.

Compatibility impact: no product CLI, MCP schema, runtime security boundary or data-format change. New live observations cover one Codex harness/model family and do not qualify current Claude sandbox compatibility or cross-harness behavior. Migration impact: none. Required Source of Truth edits: the AJ-29 composition and M9 release-gate checkbox in testing-and-acceptance, TASK-125's roadmap acceptance cell, its active execution-dossier evidence row, the current skill-observation method and this amendment. New or amended architecture decision: this amendment extends ADR-0034 in place. Roadmap impact: TASK-125's actor composition changes within its existing scope, and TASK-126 inherits that composition and its stated limits for exact-candidate requalification; no Task, dependency or milestone is added. Existing product verification, independent result review and Epic acceptance gates remain.

### Amendment (2026-10-27): Sandbox refusal diagnostics

The [dated ADR-0032 amendment](#amendment-2026-10-27-memo-cli-startup-refusals-and-sandbox-recovery-guidance) owns TASK-127's narrow Memo CLI startup/open classification and mode-preserving recovery. Send recovery distinguishes installation write freedom from required private scratch and an already permitted MCP alternative. Common `INTERNAL_ERROR` recovery text changes on CLI, MCP and HTTP while their code mappings and shapes remain. This adds no zero-write guarantee to operational Memo modes and changes no Channel wait behavior, schema or success contract. Alternatives, compatibility, migration and canonical edits are recorded by that amendment; TASK-127 is appended within EPIC-018.

### Amendment (2026-10-27): new reporting tools and zero-write comment reads

ADR-0035 adds comment show to covered zero-write reads, adds four CLI-backed MCP reporting tools to the prior 31-tool catalogue and makes fresh legacy writer observations mandatory. The receipt-bearing revise option remains syntactically optional to preserve matching historical successful replay, but is required before a fresh mutation; no caller refreshes expectations automatically. The new 35-tool/72-error target is pinned in interface section 40; the earlier 31-tool/70-error target remains the historical EPIC-018 generation. No MCP User/admin surface, registration or alternate application integration is added. Alternatives: silently default legacy observations or bypass the CLI in MCP, rejected because they violate concurrency and the single behavior source. Compatibility and migration are the explicit breaking input/data-DTO changes and new schema/snapshot generation of ADR-0035.

### Amendment: requested document reading and automatic read bookkeeping (2026-11-04)

Problem: EPIC-018 excluded fetch from the zero-write inventory and classified it as an MCP write because it records reading. A first correction changed guidance while leaving readOnlyHint false, preserving the external classification that Master explicitly rejected. Decision: handoff_fetch carries readOnlyHint true. Sorage classifies the external product operation as document reading; automatic receipts and derived cache management remain internal responsibilities and do not require separate caller write authority. This deliberate Sorage annotation boundary supersedes the earlier mapping from physical zero-write inventory to readOnlyHint membership. The other thirteen reads retain their physical zero-write contract. Document editing, processing reports and acceptance remain separate operations. Higher-priority restrictions and actual tool denials remain authoritative.

Alternatives considered: retaining readOnlyHint false with a skill exception was rejected by Master because metadata could still cause refusal; removing automatic reading evidence or introducing manual read confirmation was rejected because automatic reading must remain. Compatibility impact: non-breaking read annotation and description correction; tool names, arguments and result envelopes remain unchanged. Fetch becomes available to clients that admit read-annotated operations. Migration impact: none; database, receipts and cache behavior remain unchanged. Required Source of Truth edits: MCP-003, interface section 39, the operations guide and the shipped skill. New or amended architecture decision: this dated amendment extends ADR-0034. Roadmap impact: independent correction with no active Task relationship; earlier Completed records and historical observation conditions remain preserved.

### 2026-11-07 amendment: Plan-mode internal communication

Problem: the fetch-only correction left sends, replies, Memos and Channel operations classified as writes, and current guidance required per-tool approval overrides. This did not satisfy Master's requirement that all Sorage communication work in Plan mode.

Decision: all 35 published MCP tools carry readOnlyHint true and destructiveHint false under Sorage's internal-communication boundary, including communication lifecycle and reporting operations. Preserve existing idempotentHint membership and openWorldHint false. Broker persistence is internal communication bookkeeping; these annotations do not assert physical zero writes or authorize executing message contents. This supersedes the earlier annotation membership and approval-override requirement for current use; historical probes and their actual settings remain historical evidence.

Alternatives considered: another fetch/send-only exception was rejected because it leaves other internal communication blocked; per-tool approval overrides were rejected because they make ordinary Plan-mode communication depend on special client configuration; removing broker persistence was rejected because communication must retain its existing delivery, version and recovery semantics.

Compatibility impact: non-breaking annotation availability correction; tool identifiers, inputs, envelopes and domain behavior stay unchanged. Migration impact: none. Required Source of Truth edits: MCP-003, interfaces sections 39 and 40.4, current acceptance composition, operations, shipped skill and changelog. New or amended architecture decision: this amendment extends ADR-0034. Roadmap impact: independent correction unrelated to every active Task; no Completed Task or historical observation is reopened. Acceptance requires catalogue and native behavior checks plus a real Plan-mode observation distinct from shell read-only sandbox evidence.

### 2026-11-08 amendment: communication context at tool discovery

Problem: annotation-only correction left the model-facing descriptions identical to CLI command descriptions. Native Plan-mode observers misclassified internal communication as project implementation before attempting sends; this was not a Sorage tool refusal or accepted Plan-mode behavior.

Decision: every published tool description starts with shared internal-communication context and retains the existing operation-specific description. Also publish the same context as the initialization result's optional instructions string, so it reaches clients as server-wide guidance before tool selection. Put the same distinction at the beginning of the shipped skill: recording or exchanging communication does not implement project work or execute message contents. Correct current operations guidance rather than endorsing the observed misclassification. Preserve the previous annotation correction and all domain safeguards.

Alternatives considered: annotations alone were insufficient in the observed runs; changing approval settings or replacing Plan-mode instructions would test a different permission composition; relying only on a loaded skill would leave tool-only discovery without the communication context. Compatibility impact: non-breaking description and optional initialization-instructions addition, with unchanged names, arguments, annotations, tool-result envelopes and dispatch. Migration impact: none; existing clients need a new MCP connection to discover changed descriptions. Required Source of Truth edits: interface section 39, operations, shipped skill, changelog and catalogue golden. New or amended architecture decision: this extends ADR-0034. Roadmap impact: independent correction unrelated to every active Task. Actual Plan-mode delivery remains the acceptance criterion, independently of shell sandbox or static catalogue checks. The STORAGE_MIGRATION_REQUIRED recovery names intended communication calls such as memo_add or channel_post instead of the obsolete MCP write-tool label. This is a non-breaking guidance correction with unchanged error code, HTTP status, exit category, envelope and migration behavior.

### Amendment (2026-11-20) for M10 Exchange

M10 extends the published catalogue to Exchange. The transport owns keeper scheduling and lifetime, renewing and releasing through the CLI. Local registration stays confined to the supplying workspace; subsequent reads use registered IDs and revalidate scope. See [ADR-0037](#adr-0037-exchange-as-a-separate-peer-collaboration-domain-in-m10).

### Amendment (2026-11-20) for M10 Exchange evidence and failure boundaries

Covered Exchange read operations use the existing RDR-001/002 storage admission and refusal matrix. Keeper renewal is separate from the protected zero-write command path.

### Amendment (2026-12-22): M14 explicit MCP `context_refs` and child `AQUARIUM_CONTEXT` stripping

[ADR-0044](#adr-0044-aquarium-correlation-references-in-m14) extends the published MCP tool catalogue additively with optional `context_refs?: string[]` on `handoff_send` and `memo_add` (validated fail-closed with JSON-RPC `-32602` before spawning any child process for non-array, non-string, malformed, oversized >256-byte, or >16 pre-deduplication inputs; `CTX-002`, `CTX-008`), returns verbatim `context_refs: string[]` in Handoff (`HandoffView`) and Memo (`MemoDetail`/`MemoSummary`) read tool envelopes while keeping `SendOutcome` unchanged (`CTX-007`), and enforces D13 / Interface Set v1 §7.4 process isolation: the long-lived `sorage mcp` server MUST NEVER read `AQUARIUM_CONTEXT` and MUST strip `AQUARIUM_CONTEXT` from the environment of every spawned child process (both tool children and Exchange-keeper children) so ambient context from the server's environment never leaks into MCP-initiated commands ([interface section 44.7](../specs/interfaces-and-operations.md#447-cli-mcp-and-daemon-http-explicit-carriers-d13-r1-28-openapi-31-capabilities)). All tool names, annotations, zero-write read semantics, and workspace confinement rules remain unchanged.

### Amendment (2026-12-27, ADR-0045, TASK-194): retire duplicated MCP schema tables in skills

Markdown four-column MCP schema tables and prose-matching `assertCatalogue` tests are retired from shipped skills in favor of authoritative `sorage mcp` `tools/list` JSON schemas, offline CLI `--help`, and structural/worked-example schema validation tests. The 59-tool MCP catalogue, annotations, zero-write reads, and `AJ-29` two-worker `codex exec -s read-only` observation model remain unchanged, with `main` consuming `supervise-channel` and Workers consuming `report-channel`. See [ADR-0045](#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration).

### Amendment (2026-12-27, ADR-0046, TASK-198): unbounded Channel limits, `handoff_events` `limit`, and `CHN_TOO_LARGE` retirement

[ADR-0046](#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) retires `CHN_TOO_LARGE`, removes `CHANNEL_NOTE_BYTES`, `CHANNEL_REF_SCALARS`/`CHANNEL_REF_BYTES`, and Channel/Exchange `200` page-limit ceilings (keeping `59` MCP tools), and adds optional unbounded positive safe-integer `limit` (default `50`) to `handoff_events` and CLI `sorage events`. Zero-write reads, `channels-v2`, and MCP child confinement remain unchanged.

## ADR-0035: Handoff processing status and recipient comment

- **Status:** Accepted (2026-10-27; proposed 2026-10-27)
- **Date:** 2026-10-27
- **Design owner:** TASK-128 under [EPIC-019](../roadmap/README.md#epic-019-handoff-processing-status-and-recipient-comment).

### Problem

Handoff records first fetch and exact-document acceptance but does not record current-Revision reading or downstream work completion. Its one Review Note is exclusively an active change request, disappears on resolution and cannot be updated after terminal review. Master chose one sender document and at most one recipient comment, with processing independent from acceptance, and approved F1's complete writer-observation policy, F2's unfinished-work Project lifecycle protection and F3's inactive retained request after decline.

### Decision

Adopt HPR-001 to HPR-016 and the amended earlier requirements in [required-specification section 23](../specs/required-specification.md#23-handoff-processing-and-recipient-comment-milestone-m9). [Interface section 40](../specs/interfaces-and-operations.md#40-handoff-processing-and-recipient-comment-milestone-m9) pins all public fields, transitions, observations, errors, CLI/HTTP/MCP operations, event metadata and schema/snapshot generations. The architecture and security owners describe their common application/transaction boundary; the roadmap alone owns delivery status.

Use the existing unique Note slot for one recipient comment, with purpose and request activity distinct from existence. Resolution, withdrawal and decline end activity without losing the text or original target. Legacy review show/hasReviewNote remain active-request projections; the new comment resource returns retained text. General reports never block accept or overwrite an active request, reopen review, or change accepted bytes. Explicit User-proxy authorship retains its provenance; sender replies, threads and native history are outside scope.

Expose current-Revision read evidence and independent unrecorded/not-started/in-progress/completed processing. Successful recipient/User fetch settles the delivered Artifact+Revision without incrementing Row Version. New content resets current evidence while older comments retain attribution; no-change resolution resets neither. Processing start/complete can atomically include a replacement general comment, supports direct completion, and repeated transitions conflict rather than silently discarding text or reversing completion. General comments remain replaceable after terminal review or completion, including archive; declined/withdrawn processing stays stopped and tombstones stay unwritable.

Apply F1 to all fresh shared-comment writers in core, including legacy review, revision and deletion approval. Missing caller observations are refused, never synthesized; stale proposals leave stored state and domain events unchanged. Preserve successful original-receipt replay before fresh admission, including legacy omitted observations, and refuse a receipt miss without its fresh observations. F2 protects unbind for open review plus accepted known unfinished processing once per Handoff, including archive and the last binding; legacy unrecorded acceptance adds no invented work. F3 makes decline deactivate the request atomically without changing its original purpose, permitting a later general explanation without a terminal withdrawal prerequisite or processing restart.

Master selected **M9 and shared v0.1.3** during Epic planning on 2026-10-27. Amend the earlier accepted decision owners explicitly and expand the existing shared release gate to include EPIC-019 and AJ-31 to AJ-33. This allocates required delivery scope but grants no version change, installation, consumer edit, activation or publication.

### Alternatives considered

- Treat accept as work completion: rejected because existing acceptance records attest exact document bytes and contain no execution evidence.
- Keep general reports in the old active-only Note semantics: rejected because each report would block acceptance and disappear on resolution.
- Add a second general comment, sender replies, a thread or native comment history: rejected because Master chose one sender document and one replaceable recipient comment.
- Use firstFetchedAt or metadata reads as current reading: rejected because historical first fetch cannot identify later Revisions and metadata reads are zero-write.
- Protect only new writers or silently load current observations for legacy callers: rejected because stale proposals could still overwrite/remove/resolve newer feedback through another entrypoint.
- Treat all accepted work as complete or all legacy acceptance as pending: rejected because both invent processing evidence.
- Preserve active requests after decline or relabel them general: rejected because the first blocks terminal general reporting and the second destroys original-purpose attribution.
- Separate M10/v0.1.4: not selected by Master; M9/shared v0.1.3 is the approved delivery boundary.
- Rewrite schema 11 or format 3 in place: rejected because current homes/backups already have their defined interpretation.

### Compatibility impact

New commands/routes/tools are additive, while mandatory observations on previously permissive fresh writers, always-present Handoff report fields and retained/terminal comment behavior are intentional breaking public contract changes. Interface section 40.6 classifies each surface, preserves the legacy successful-receipt path, and pins 35 MCP tools and 72 errors beside CLI/HTTP goldens. Protocol version 1, the response envelope and /api/v1 remain unchanged. Existing Note text-size acceptance is preserved; no unrelated inline-threshold cap is applied. New authored text uses strict decoding/validation within existing transport bounds.

### Migration impact

Append `12 / handoff-reporting-v1` and global format 4, preserving schema 11 and formats 1 to 3. Existing Notes become change-request comments with activity derived from recorded review state. Historical firstFetchedAt remains, but current reading and processing default to unrecorded; neither acceptance nor removed text is reconstructed. Format 4 contains only one comment body, replacing the old reviewNote field. Legacy restore applies the same conversion; old-reader refusal and verified matched-backup/binary rollback into a fresh home are required, with mixed writers stopped before upgrade.

### Required Source of Truth edits and roadmap impact

TASK-128 adopts the requirements, accepted-decision amendments, architecture, interfaces, security/reliability, AJ-31 to AJ-33, shared M9 gate and complete requirement/Task reverse index before product implementation. TASK-129 through TASK-134 retain their existing sequential ownership and independent gates; storage-first TASK-129 preserves existing-command compatibility, TASK-130 includes the minimum updates to every existing caller, and later transports/Web/skill own their new capabilities. The canonical owners above retain the adopted behavior and compatibility decisions; the [qualification map](../implementation-tips/handoff-reporting-qualification.md) retains the implementation, reproducible checks and operational limits. The roadmap retains Task ownership after retirement of the temporary execution dossier.

### Consequences

A sender can distinguish current-version reading, acceptance and actual processing while retaining the recipient's latest explanation. The feature adds no routing subsystem, native conversation history, consumer-repository change or automatic authority from received content. The new schema and contracts require actual runtime qualification and independent review in their later owning Tasks; design adoption alone proves none of them implemented.

### Amendment (2026-11-20) for M10 Exchange

Handoff reporting remains schema 12 and format 4 at the upgrade boundary. Exchange appends schema 13 and advances the single global format to 5 without changing the Handoff representation. See [ADR-0037](#adr-0037-exchange-as-a-separate-peer-collaboration-domain-in-m10).

### Amendment (2026-12-27, ADR-0045, TASK-194): retire legacy `review set` authoring guidance in `use-sorage`

`HPR-015` is amended so `skills/use-sorage/references/handoffs.md` directs new feedback exclusively to `comment set --purpose` and explicitly forbids calling `review set` / `handoff_review_set` for new feedback, while stating in one sentence that historical records may carry a legacy `review` field. `GEN-015` (`review show` before `revise`) and all runtime/API/CLI reporting contracts remain unchanged. See [ADR-0045](#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration).

## ADR-0036: Pre-release simplification and proportionate verification

- **Status:** Accepted (2026-10-28; proposed 2026-10-28)
- **Date:** 2026-10-28
- **Design owner:** TASK-135 under [EPIC-020](../roadmap/README.md#epic-020-pre-release-simplification).
- **Canonical Outcomes:** [Verification and review policy](../governance/README.md#181-proportionate-verification-and-review), [repository layout](../architecture/README.md#15-repository-layout), [command composition](../architecture/README.md#16-core-application-ports), [test entrypoints](../specs/testing-and-acceptance.md#1-tooling) and [writer observations and replay](../specs/interfaces-and-operations.md#403-caller-observation-replay-and-input-validation).

### Problem

The pre-v0.1.3 review at `3d119da` found an unused Web package retained by layout assertions, a literal UnitOfWork scanner with no matching production call, repeated database opens through nested Handoff command-port factories, release packaging coupled to routine E2E, and current guidance that overstates checker coverage or retains older architecture descriptions. Broad review/full-gate rules impose work unrelated to small changes, although recent qualification already reused evidence after prose-only edits. These are bounded maintenance problems; no measured latency regression or data-corruption defect was established by that review.

### Decision

Keep this cleanup in M9 before the existing shared v0.1.3 release. The release allocation is recorded by the dated ADR-0033 amendment; TASK-135 adopts this implementation policy and aligns its canonical owners. This is documentation-only policy adoption, not completion evidence for the later implementation Tasks.

1. Adopt focused verification and independent review for affected behavior and relevant failures, reuse still-applicable evidence within the Epic, and retain one complete `make test` on the final integrated implementation candidate. Later material changes invalidate affected evidence; documentation-only closeout does not itself trigger another full suite.
2. Remove the empty `apps/web` package and the obsolete literal UnitOfWork scanner with their exclusive scaffolding assertions. Preserve actual dependency direction, synchronous transaction behavior, NFR-015 documentation rules, strict typing and native runtime checks.
3. Reuse the existing database injection seam within each applicable Handoff command composition. Preserve borrowed-versus-owned connection lifetime, the daemon's supplied database, covered read-only admission, transaction and filesystem boundaries, rollback, receipts, events and conflicts. Introduce no global singleton, pool, DI container or lifecycle framework.
4. Separate routine compiled E2E preparation from release-specific distribution qualification. Keep `make test` as the complete aggregate, including frozen dependencies, pinned runtime, all existing test layers, AJ-16 on the signed candidate, independent double-build reproducibility, signing and checksum/manifest verification. Avoid repeated work with the same purpose; preserve work with distinct qualification purposes.
5. Remove only presentation/layout assertions that lack required contract meaning, and correct current documentation instead of extending a checker to match an overstated guarantee. Preserve copied-resource validity, real command/schema examples and public-contract checks.

The dated ADR-0013/ADR-0016 amendments above replace the literal UnitOfWork/lint statement and obsolete package/frontend prescription; the ADR-0019 amendment adopts verification cadence while preserving lifecycle and independent review. ADR-0023's distribution guarantees remain. Descriptions of current build and package behavior must remain accurate while TASK-136 and TASK-138 implement the approved changes. This decision adds no validator, test-selection engine, evidence schema, review tier, acceptance journey or fixed model-observation count.

### Alternatives considered

- Keep the scaffolding and full per-change verification unchanged: rejected as the target design because they preserve avoidable maintenance and repeated execution without adding corresponding product protection.
- Remove complex recovery, concurrency, migration or public compatibility paths: rejected because they enforce required product behavior and protect existing data.
- Build a general change-impact, evidence or validation framework: rejected because it expands the very harness work this cleanup is intended to reduce.
- Rewrite CLI, storage or the frontend before release: rejected because the identified problems have narrower remedies and a broad rewrite enlarges regression risk.
- Make ordinary E2E use source code instead of a current compiled executable: rejected because the executable boundary remains part of the product being qualified.
- Eliminate the second reproducibility build: rejected because the two independent builds establish a distinct release guarantee.
- Defer all cleanup until after v0.1.3: not selected by Master's request to prepare this work before that release.

### Compatibility impact

No user-facing CLI/HTTP/MCP/Web behavior, permission boundary, protocol DTO, error catalogue, configuration, version or copied-skill behavior is intended to change. Developer command composition and routine test entrypoints change internally. Existing required Make targets and the complete `make test` guarantee remain. Unexpected public-contract changes must be corrected or separately resolved through material change control, not accepted by regenerating goldens.

### Migration impact

None. Preserve schema 12, global snapshot format 4, supported older readers and migrations, receipt semantics and the existing one-way upgrade/matched-binary rollback procedure. Connection reuse changes resource composition, not persistent data. Requalify affected admission and transaction behavior without inventing a new migration.

### Required Source of Truth edits and roadmap impact

Registration adds EPIC-020 and TASK-135 through TASK-138, the temporary dossier and index links, complete citations and reverse-index additions for existing requirements, the governance registration boundary and the shared release allocation. It starts no Task and introduces no new requirement identifier or milestone. TASK-135 adopts the scoped policy in the root agent guide, documentation index, accepted decisions, governance, architecture, security-reliability, testing-and-acceptance and current implementation guidance. TASK-136 removes obsolete structure/assertions; TASK-137 simplifies database composition; TASK-138 adjusts test/build entrypoints and owns final integrated qualification. Historical completed Tasks and accurately marked superseded qualification remain historical.

### Consequences

The repository can reduce repeated setup, review scope and unused structure while retaining the final safety and release guarantees. Independent reviewers assess the actual affected boundary rather than a mandatory whole-system checklist for every edit. Performance improvement remains unquantified until measured. Version edits, installation, consumer activation, commits and publication keep their separate authorization.

### Amendment (2026-11-25): asset generation and packaging

[ADR-0040](#adr-0040-separated-web-ui-assets-with-minimal-build-time-embedding) originally ordered browser asset generation after formatting in `test-prepare`, generates before ordinary CLI compilation, and checks the tracked embedding for drift before packaging; `ADR-0040`'s 2026-11-26 amendment ([ADR-0041](#adr-0041-m11-release-hardening-and-regression-coverage), `TASK-172`) supersedes the `test-prepare` step to read-only verification (`bun run build:web -- --check`) after formatting while retaining generation in explicit `bun run build:web` and standalone `make build`. Release packaging continues to verify independent double compilation and sign the resulting binary.

## ADR-0037: Exchange as a separate peer-collaboration domain in M10

- **Status:** Accepted
- **Date:** Proposed 2026-11-19; accepted 2026-11-20
- **Design owner:** TASK-139 under [EPIC-021](../roadmap/README.md#epic-021-exchange-peer-collaboration-between-projects).
- **Qualification:** [Exchange qualification](../implementation-tips/exchange-qualification.md) and [Gate M10](../specs/testing-and-acceptance.md#911-gate-m10-exchange-peer-collaboration-end-of-epic-021).

### Problem

Registered Projects that verify one shared change together, such as a server, several clients and another Project, need directed requests, results and evidence under one identity that survives agent sessions, model changes, upgrades and restarts. Handoff owns document delivery and review between one sender and one recipient. Channel owns upstream reports and relay requests through one `main` participant, enforced by its schema and snapshot validators. Project Memo is a single-Project reminder. None of them has peer membership, requester acceptance of a specific report version, unanimous completion, pause and resumption, or retention that retires working evidence after completion.

Master approved the Exchange requirements and requested registration on 2026-11-19, with qualification, adoption and implementation in later Tasks. The non-normative product charter says Sorage is not a chat or discussion service and not a multi-agent orchestrator. Exchange records collaboration and enforces only its own transitions, while agents and their existing tools own external execution, cancellation and side-effect reconciliation; EXC-001 and the Exchange interface state that boundary.

### Decision

1. Add Exchange as a fourth domain beside Handoff, Project Memo and Channel, with its own membership, per-Exchange message sequence, request, report and acceptance records, completion proposals and votes, pause state and retention rules. Reuse Project resolution, body handling, transactions, zero-write storage admission, polling and deadline primitives and the MCP adapter only where their contracts fit.
2. Deliver the first version through the CLI and MCP on one Installation. Read-only and Plan-mode agents participate through MCP: broker writes and session support run on the MCP side, and history, inspection, bounded retrieval and wait stay physically read-only.
3. Record requester acceptance only by the accountable requester, against a named report version, after the relevant conditions were actually checked. Complete an Exchange only through unanimous votes of the current roster on one exact proposal bound to its roster, criteria, summary and substantive work revision, with every actionable request accepted or explicitly disposed.
4. Pause on an explicit user stop without a vote, and resume through the single join entry point against the observed pause version.
5. Keep usable large-material paths: bounded lossless retrieval of bodies, managed working copies and original references. Keep disposable working bytes in Installation state and state-directory files outside the Vault worktree and out of snapshot bodies, event payloads and operation receipts. Retain compact workflow records, bounded workflow text and concise summaries, and commit final agreement together with a durable cleanup intent.
6. Maintain one renewable lease per Exchange and Project with an opaque claim as its fencing token. The MCP server owns keeper scheduling and process lifetime only; accepted tool calls, renewal and release run through the common CLI operations, and the MCP server acquires no domain or storage implementation.
7. Give each durable business mutation a caller-supplied operation ID with retained recovery records that are distinct from the operational idempotency receipts restore clears.
8. Ship independently invocable `start-exchange` and `join-exchange` skills from one canonical loop-reference source, while `skills/use-sorage/SKILL.md` remains the shipped policy for the existing domains.
9. Use milestone M10. This is a deliberate choice because Exchange introduces a new domain and substantial new public CLI, storage, backup and migration contracts; it is not derived from the release-freeze rule of governance section 12. Adopt EXC-001 through EXC-022 and allocate M10 to intended v0.1.5 with AJ-34 through AJ-37.

The [required specification](../specs/required-specification.md#24-exchange-peer-collaboration-milestone-m10) and [interface section 41](../specs/interfaces-and-operations.md#41-exchange-peer-collaboration-milestone-m10) own the adopted requirements, authority and retention rules. The [Exchange qualification record](../implementation-tips/exchange-qualification.md) preserves observations and their applicability.

### Qualification before acceptance

TASK-139 recorded the [pre-adoption qualification](../implementation-tips/exchange-qualification.md) before adopting the design. It distinguishes native Plan-mode and read-only MCP communication, separate owner lifetimes, observed keeper failure, expiry and replacement, renewal cost and actual backup no-change. TASK-142 qualifies the delivered keeper and TASK-146 qualifies the assembled Exchange.

### Alternatives considered

- A Channel mode: rejected because the Channel schema and snapshot validators enforce one `main` participant and upstream reporting, so a peer mode would rewrite those accepted contracts instead of extending them.
- A Handoff thread: rejected because Handoff is a document-review contract with one sender document and at most one recipient comment (ADR-0035); multi-party requests, votes and working evidence would redefine it.
- A skill-only workflow without broker records: rejected because it has no durable acceptance or completion state, cannot fence a replaced agent, and does not survive session or model changes.
- Grouping the work under M9: not selected. Exchange is a new domain with its own schema and backup generation, and a separate gate keeps its acceptance scoped.
- Routing disposable file-backed bodies through Vault `content/`: rejected because backup stages the managed `content` pathspec, so working evidence would enter Git history even when snapshot JSON omits it.
- Implementing keeper renewal or Exchange behavior inside the MCP server process: rejected because MCP-002 keeps the CLI as the single behavior source. Server ownership is limited to scheduling and process lifetime.
- An independently versioned Exchange snapshot: rejected by SHR-010's single global snapshot format.
- Reusing operational idempotency receipts for business-operation recovery: rejected because they expire and restore deliberately clears them.
- Inferring acceptance or completion from silence, timeouts, disconnection or membership changes: rejected because neither proves that the relevant conditions were checked.

### Compatibility impact

The CLI Exchange command group, the extended MCP catalogue and workspace-confined material registration, the two skills and the Exchange-specific content storage exception are additive and non-breaking for existing commands and domains. The shared MCP process gains keeper ownership and is intended to be non-breaking for existing operations, conditional on TASK-142's compiled caller, cancellation and shutdown regressions.

Schema 12 to 13 and the single global backup format 4 to 5 are separately classified as operationally breaking for older executables. The upgrade is one-way. Earlier executables carrying the forward-schema guard fail closed on newer live storage with `STORAGE_SCHEMA_UNSUPPORTED`. Do not use an older unguarded reader against upgraded storage. An older or incompatible reader rejects the newer backup before any import with `VAULT_SCHEMA_UNSUPPORTED`. The same classification applies to a later incompatible representation against earlier format-5 readers. Existing-domain storage, legacy import and earlier tool contracts retain their scope. TASK-140 owns the breaking-upgrade disclosure.

### Migration impact

Implementation appends a schema migration and introduces the next global backup format. From the HPR-012 baseline of schema 12 and format 4, TASK-139 confirms schema 13 and format 5 for the first durable increment. Implementing Tasks recheck the baseline and append later migrations if their durable changes require them. Upgrade is one-way, with rollback through the matching prior executable and a verified pre-upgrade backup restored into a separate home. The refusal of the new format by an earlier build, and of a later incompatible representation under that format, is verified on its own; a legacy restore and a matched-binary rollback do not prove it. Restore leaves session leases and notice claims empty and restores no Project binding. Registration itself changes no schema, format or runtime data.

### Required Source of Truth edits and roadmap impact

Registration adds EPIC-021 with TASK-139 through TASK-146, the dossier and its index links, the [governance registration boundary](../governance/README.md#19-exchange-registration-boundary), a traceability registration note, and M10 recognition in the documentation checker together with explicit reporting of malformed or duplicate rows and unsupported milestone values, and the escaping of one pipe in the CHN-003 requirement row so that the stricter check passes and the row renders in full. It adds no requirement, release-gate row, acceptance journey, product code, shipped skill or version change, and starts no Task.

TASK-139 adopted the EXC requirements, M10 gate and journeys, and dated amendments to ADR-0007, ADR-0013, ADR-0018, ADR-0029, ADR-0030, ADR-0034 and ADR-0035. The canonical interface, architecture, security, test and traceability owners record the current contracts. Every EPIC-021 Task cites its requirement rows and verification responsibilities.

### Consequences

Projects gain a durable peer collaboration record with explicit acceptance and completion, and working evidence no longer accumulates in the Vault or its Git history. The cost is a new domain with its own storage scope, session leases and a global backup-format transition. An unfinished Exchange keeps its working material and can continue to occupy storage. Acceptance of this decision depends on the recorded qualification; version edits, installation, consumer activation, commits and publication keep their separate authorization.

### Amendment (2026-12-22): M14 Schema 18, global snapshot Format 6, and Exchange native ref form

[ADR-0044](#adr-0044-aquarium-correlation-references-in-m14) appends additive SQLite migration `18 / m14-context-refs-v1` (adding `context_refs_json` on `handoffs` and `project_memos` only; Exchange tables are untouched) and advances the single global snapshot format from `formatVersion: 5` to `formatVersion: 6` carrying `context_refs` on Handoff and Memo shards (`CTX-006`, [interface section 44.8](../specs/interfaces-and-operations.md#448-schema-18-18--m14-context-refs-v1-backup-format-6-formatversion-6-and-rollback)). Exchange snapshot inventory, counts, and disposable-body exclusions remain unchanged in Format 6, Format 1–5 legacy restore readers remain preserved (defaulting restored Handoff and Memo `context_refs` to `[]`), pre-M14 binaries fail closed on Schema 18 (`STORAGE_SCHEMA_UNSUPPORTED`) and Format 6 (`VAULT_SCHEMA_UNSUPPORTED`), and rollback uses the matched pre-upgrade binary with a verified pre-upgrade Format 5 backup into an isolated home. Sorage publishes `aq:sorage:exchange:<uuid>` as a native correlation reference form with no HTTP or Gul surface (`CTX-001`).

### Amendment (2026-12-27, ADR-0046, TASK-198): unbounded Exchange workflow/summary/limit and Schema 19 `exchanges` rebuild

[ADR-0046](#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) removes `EXCHANGE_WORKFLOW_BYTES` (`8,192` B), `EXCHANGE_SUMMARY_BYTES` (`65,536` B), `artifact.maxBytes` body limits, and `200` `history`/`wait` page-limit ceilings, rebuilds `exchanges` in Schema `19 / m15-unbounded-exchange-goal-v1` (all eight v18 columns, `CHECK (length(CAST(goal AS BLOB)) >= 1)`, nine dependent FK tables verified) while keeping `exchange_working_content` `size_bytes <= 65536` intact, lowers new-write Exchange working-body routing to `16,384` UTF-8 bytes, and advances Format `7` Exchange validation (preserving historical `8,192` / `65,536` checks for `formatVersion <= 6`). `EXCHANGE_READ_BYTES = 65,536`, `exchangeOperationId` (`<= 256` B), external descriptor (`<= 2,048` B), and wait token (`<= 512`) bounds remain retained.

## ADR-0038: M11 non-breaking hardening, v17 index migration and internal architecture cleanup

- **Status:** Accepted
- **Date:** Proposed 2026-11-22; accepted 2026-11-22
- **Design owner:** TASK-147 under [EPIC-022](../roadmap/README.md#epic-022-m11-non-breaking-defect-fixes-hot-path-performance-and-v17-indexes) and [EPIC-023](../roadmap/README.md#epic-023-m11-golden-preserving-internal-architecture-cleanup).
- **Qualification:** [M11 qualification and pre-work baselines](../implementation-tips/m11-qualification.md) and [Gate M11](../specs/testing-and-acceptance.md#912-gate-m11-architecture-hardening-and-modernization-end-of-epic-022-epic-023-and-epic-024).
- **Canonical outcomes:** [M11 qualification](../implementation-tips/m11-qualification.md) and [Interfaces and Operations §42](../specs/interfaces-and-operations.md#42-m11-hardening-schema-v17-and-contract-classification).

### Problem

Incremental delivery across milestones M1 through M10 left four verified classes of structural and operational debt across the four collaboration modes (Handoff, Project Memo, Channel and Exchange): concrete contract and adapter defects (`domain-routes.ts` forcing `asUser: true` on three retention routes and dropping `reason` on `deletion-reject`; `/api/v1/handoffs/{id}/revise` capped at 1 MiB by missing `idempotencyBodyLimit`; daemon-routed `config set` bypassing `--as-user` and losing human output; malformed JSON silently defaulting to `{}`; `logVaultMoved` ignoring injected `SORAGE_HOME`; `config-command-ports` broken `EDITOR` fallback; `daemon.lock` bypassing owner-checked release; `renderMarkdownSafe` double-escaping Markdown; unencoded Web filter URLs, broken `backupPage` deduplication and unpaginated `limit=200`/`50` aggregates; and undefined self-handoff semantics), high-impact runtime bottlenecks (`migrator.ts` acquiring a 3rd connection and empty `BEGIN IMMEDIATE` write lock on every up-to-date writable command because rebuilds 9 and 10 are always registered; missing secondary, foreign-key and sort indexes across Handoff, Memo, Event, Intent and Exchange tables; synchronous `git push` and up to 64 MiB `readFileSync` blocking the daemon HTTP event loop; and Exchange `planRead` re-hashing entire files on every 64 KiB page), three runtime circular dependencies (`content-store.ts <-> intent-log.ts`, `project-commands.ts <-> workspace-identity.ts` and `channel-snapshot.ts <-> content-snapshot.ts`), and layer erosion across monolithic files in `core`, `adapters` and `cli`.

### Decision

Adopt milestone `M11` targeting intended product release `v0.1.6` with a non-breaking-first execution sequence that preserves v0.1.5 data compatibility, legacy Format 1–5 restore readers and `ADR-0031` short Artifact IDs:

1. **Forbid self-handoffs explicitly (`HND-027`):** Reject any fresh Handoff creation whose resolved registered sender Project UUID equals a recipient Project UUID (`senderProjectId === recipientProjectId`, covering case-insensitive slugs and `--as`), closing the role-resolution, `firstFetchedAt` and `withdraw` ambiguity across CLI `send`, HTTP `POST /api/v1/handoffs/import-path` and MCP `handoff_send`. Reuse existing `HANDOFF_INVALID_INPUT` (HTTP `422`, CLI exit `64`, keeping `ERROR_CODES` at 76 and `error-renderings.json` unchanged) with site-specific `AppError.recovery` and `{ senderProjectId, recipientSlug }` details. Evaluate after idempotency replay (`API-012`/`HPR-009`), archived-sender check and recipient eligibility checks, and before supersedes, staging or writes, validating all distinct recipients all-or-nothing in multi-recipient fan-out (`HND-008`). User (`--as-user` / Web upload) and unregistered-Workspace sends remain permitted. Existing pre-M11 self-handoff rows in upgraded v0.1.5 databases and Format 1–5 restores remain readable and restorable because `v17` adds indexes only with no database `CHECK` constraint; `TASK-149` unifies all five core role resolvers (`handoff-read.ts`, `revision-commands.ts`, `terminal-commands.ts`, `retention-commands.ts`, `reporting-commands.ts`) onto one helper calling `resolveWorkspaceActor` once with deterministic legacy fallback (`recipient` over `sender`) and preserved `PRJ-020` inherited-workspace sender authority.
2. **Reaffirm CLI and MCP ownership for Channel and Exchange:** Channel and Exchange remain AI-agent communication domains served only through CLI and MCP with no Daemon HTTP or Web UI surface, reaffirming `CHN-010` and `ADR-0037` decision 2.
3. **Deliver non-breaking fixes and hot-path performance first (`EPIC-022`):** Record reproducible pre-work baselines against unmodified `HEAD` (`f842225`) in [M11 qualification](../implementation-tips/m11-qualification.md) (`TASK-147`); fix confirmed HTTP/CLI, adapter and Web defects (`TASK-148` to `TASK-150`, including pinning malformed JSON syntax rejection to `CONFIG_INVALID` 422 on general `readJsonBody` routes, `HANDOFF_INVALID_INPUT` 422 on report routes, and `UNAUTHENTICATED` 401 on `/api/v1/session` while keeping empty-body `{}` where optional); short-circuit `migrator.ts` when no migration is pending and reuse command-scoped DB/config resources under `ADR-0036` with no global singleton, pool or DI container (`TASK-151`); append additive schema migration `17 / m11-secondary-indexes-v1` under `SHR-009` with the 12 named indexes in [interface section 42](../specs/interfaces-and-operations.md#42-m11-hardening-schema-v17-and-contract-classification), no backup-format change (global format 5 unchanged), and `"exchange"` added to `SchemaSurface` with floor `16` (`16 / exchange-notices`) (`TASK-152`); move daemon backup/sweep work off the HTTP event loop and skip raw-body spooling when `Idempotency-Key` is absent (`TASK-153`); and optimize Exchange hashing/`planRead`, `handoff-read-store`, `removeContentRecordInTx`, `preflight`, Memo search/staging and `doctor` (`TASK-154`).
4. **Execute golden-preserving internal architecture cleanup second (`EPIC-023`):** Extract zero-cycle `packages/core/src/primitives/`, break the three runtime import cycles, replace raw SQL column maps in `core` with typed domain mutation unions, move platform/CLI mechanics behind adapter ports, selectively migrate compatible manual transactions (excluding fence-owner, migrator, preflight and incompatible Project transactions), flatten snapshot export to single-pass `SnapshotDomainCodec<T>` while keeping Format 1–5 restore readers intact, split `@sorage/adapters/testkit` with symmetric package `"exports"`, add a lazy bootstrap in `apps/cli/src/main.ts` while preserving `MCP-002`, and unify `mcp-catalogue.ts` onto `defineMcpTool()` with `MCP-005` golden parity.
5. **Keep deliberate accepted contracts intact:** Retain `Makefile` `test-prepare` auto-formatting (`testing-and-acceptance.md`), `skills/use-sorage/SKILL.md`'s 35-tool domain scope (tightening only the line-53 `"published"` phrasing) and `handoffs.ts` `idempotencyLookup` expiry cleanup (`ADR-0033`). `ADR-0036`'s proportionate verification and non-singleton composition policies apply unchanged without requiring a dated amendment in `TASK-147`.

### Alternatives considered

- **Perform a breaking clean-baseline cutover in `v0.1.6` (drop v0.1.5 schema/backup compatibility and ship an offline migrator):** rejected for M11 because it conflicts with `SHR-009`, `SHR-010`, `SHR-014`, `EXC-010`, `VLT-020`, `ADR-0031` and `ADR-0036`, blocks direct restoration of existing Format 1–5 Git backups, relocates rather than eliminates legacy format knowledge into the migrator, and creates a Big-Bang release freeze when every major performance gain is achievable without breaking compatibility. Recorded as a deferred `v0.2.0` candidate in [Future Work](../todo/future-work.md#clean-baseline-cutover-and-offline-migrator-v020-candidate).
- **Allow self-handoffs with explicit role precedence:** rejected by Master because a Project handing a reviewable document to itself has no meaningful sender-versus-recipient separation and complicates `firstFetchedAt`, review notes and `withdraw` semantics.
- **Introduce a 77th symbolic error code for self-handoffs:** rejected because `apps/daemon/test/contract/route-surface.contract.test.ts` and `apps/cli/test/contract/error-rendering.contract.test.ts` enforce two-way sync between `interfaces-and-operations.md` §15/§16 and `ERROR_CODES` (pinned at 76), so adding a code during design-only `TASK-147` would break contract tests before `TASK-149`, and `HANDOFF_INVALID_INPUT` (422/64) already mirrors `CHN_INVALID_INPUT` and `EXCHANGE_INVALID_INPUT` with site-specific recovery overrides.
- **Bundle HTTP replay unification and Web build-pipeline changes into ADR-0038:** rejected because each alters distinct accepted contracts (`interfaces §17.3`/`MEM-013` and `ADR-0016`) and warrants its own Material Change Control record (`ADR-0039` and `ADR-0040`).
- **Introduce a global connection pool or DI container to solve repeated DB opens:** rejected under `ADR-0036`; command-local injection and explicit `.close()` cleanup solve the problem without ambient mutable state.

### Compatibility impact

Existing v0.1.5 databases, Vaults, Format 1–5 backups, `ADR-0031` short Artifact IDs, `ERROR_CODES` (76 codes), `error-renderings.json`, CLI/MCP envelopes and `MCP-005` tool schemas remain compatible. Intentional breaking behavior changes and defect corrections are classified individually in [interface section 42](../specs/interfaces-and-operations.md#42-m11-hardening-schema-v17-and-contract-classification): rejecting fresh self-handoffs (`HND-027`, `TASK-149`, preserving pre-M11 rows and retained replay) and strictly rejecting malformed JSON syntax, unauthorized `?as=<slug>` retention calls and unverified daemon-routed `config set` (`TASK-148`). Two pinned test assertions that encoded defective behavior (`domain-routes.int.test.ts:655-657` double-escaped Markdown in `TASK-150` and `send-recovery-completion-zsh.txt:122` leaked hidden `daemon serve` in `TASK-160`) update alongside their fixes. Schema `17 / m11-secondary-indexes-v1` is additive for newer builds and operationally breaking for older guarded binaries (which retain their existing `STORAGE_SCHEMA_UNSUPPORTED` forward-schema refusal).

### Migration impact

`TASK-152` appends one additive SQLite migration (`17 / m11-secondary-indexes-v1`) creating the 12 secondary, foreign-key and sort indexes enumerated in [interface section 42](../specs/interfaces-and-operations.md#42-m11-hardening-schema-v17-and-contract-classification) and adds `"exchange"` (`floor = 16`) to `SchemaSurface`. No table rebuild, no database `CHECK` constraint change, no Vault file move, no snapshot format bump (stays global format 5) and no offline migrator are required. Existing matched-binary rollback and pre-upgrade backup procedures remain unchanged. `TASK-147` itself changes documentation only and has zero runtime or schema migration impact.

### Required Source of Truth edits and roadmap impact

Registration added milestone `M11` to `scripts/sot-check.ts`, `test/unit/sot-check.test.ts` and `docs/governance/README.md`, added `EPIC-022` (`TASK-147` to `TASK-154`) and `EPIC-023` (`TASK-155` to `TASK-160`) to `docs/roadmap/README.md`, added the registration dossier and Future Work entry under `docs/todo/`, and recorded `governance` section 20 and a `traceability.md` registration note. `TASK-147` accepts `ADR-0038`, records all five pre-work performance baselines in [M11 qualification](../implementation-tips/m11-qualification.md), adopts `HND-027`, the `v17` additive index inventory, defect-fix clarifications and Gate M11 into the canonical specifications, advances Source of Truth version to `0.13.0`, and populates `EPIC-022` and `EPIC-023` requirement citations and reverse-index rows (`EPIC-024` stays staged until `TASK-161` and `TASK-162`).

### Consequences

Every Epic closes in a releasable state with measurable before/after baselines against unmodified `HEAD` (`f842225`), critical daemon blocking and migrator lock storms are eliminated first, self-handoff role ambiguity is closed without breaking existing v0.1.5 data or contract goldens, and internal code modularity improves without breaking existing users or historical Git backups.

- **2026-11-24 non-material execution refinement:** Without changing `ADR-0038`'s product contracts or milestone `M11` scope, Master approved splitting `EPIC-023` across `TASK-155`–`TASK-160` and `TASK-165`–`TASK-167`, adding the fourth runtime cycle (`apps/daemon/src/index.ts <-> runtime.ts`) and permanent `check:cycles` gate in `TASK-155`, and moving daemon/Web CLI JSON alignment to [deferred feedback](../deferred-feedback/README.md#epic-023-execution-refinement); see [governance section 20](../governance/README.md#epic-023-execution-refinement-2026-11-24).
- **2026-11-26 amendment (`ADR-0041`, `TASK-168`):** Master extended the intended `v0.1.6` M11 release scope to include [EPIC-025](../roadmap/README.md#epic-025-m11-release-hardening-and-regression-coverage) (`TASK-168` through `TASK-175`), delivering seven deferred-feedback hardening follow-ups and combined release-candidate qualification under [accepted ADR-0041](#adr-0041-m11-release-hardening-and-regression-coverage). `TASK-163` remains the historical qualification record for the original assembled `EPIC-022`–`EPIC-024` candidate (`1723cfe`); `TASK-175` qualifies the combined `v0.1.6` candidate under [Gate M11](../specs/testing-and-acceptance.md#912-gate-m11-architecture-hardening-and-modernization-end-of-epic-022-epic-023-and-epic-024). Existing v0.1.5 storage compatibility, schema `17`, backup format `5`, Format 1–5 readers, short Artifact IDs, and the 59-tool MCP catalogue remain unchanged.

## ADR-0039: Daemon HTTP idempotency unification onto Core SQLite receipts

- **Status:** Accepted
- **Adopted:** 2026-11-25 by TASK-161. The [six-operation inventory](../specs/interfaces-and-operations.md#173-idempotency) binds each HTTP operation to its existing Core receipt scope and semantic hash. Completion evidence is governed by the TASK-161 roadmap gate.
- **Date:** 2026-11-22
- **Design owner:** TASK-161 under [EPIC-024](../roadmap/README.md#epic-024-m11-targeted-contract-modernizations-and-qualification).
- **Canonical outcomes:** [M11 qualification](../implementation-tips/m11-qualification.md) and [Interfaces and Operations §42](../specs/interfaces-and-operations.md#42-m11-hardening-schema-v17-and-contract-classification).

### Problem

The five `idempotent: true` Handoff and Backup HTTP routes in `apps/daemon/src/domain-routes.ts` (`/api/v1/handoffs/upload`, `/api/v1/handoffs/import-path`, `/api/v1/handoffs/{id}/revise`, `/api/v1/handoffs/{id}/deletion-approve`, `/api/v1/backup/run`) already forward `Idempotency-Key` into Core use cases backed by SQLite `idempotency_keys`, yet `apps/daemon/src/server.ts` and `route-kit.ts` wrap them in a second process-global in-memory `idempotencyStore` with raw-body disk spooling and `response.end` monkey-patching. That dual authority causes false `IDEMPOTENCY_CONFLICT` errors when a multipart upload retry uses a new MIME boundary, leaks unretried response bodies in daemon RAM, diverges across CLI and HTTP, and vanishes on daemon restart.

### Decision

Retire the daemon in-memory `idempotencyStore`, `spoolRequestBody`, `replayableRequest` and `response.end` monkey-patch in `TASK-161` after completing an explicit route-by-route Core receipt inventory across all six operations listed in `interfaces-and-operations.md` section 17.3 and hardening three Core receipt paths (`reviseHandoff` receipt-hit sender/user authorization preserving non-hit error precedence, `reviseHandoff` and `approveDeletion` post-rollback `racedReplay` recheck, and restructuring `runBackupOnce`/`runBackupOnceAsync` so `runBackupCommand`/`runBackupCommandAsync` re-check `idempotency.lookup` after acquiring `backup.lock` and record receipts before releasing the lock with adapter PK-conflict handling and unchanged scheduler behavior). Make Core SQLite `idempotency_keys` the sole replay authority for Handoff, Backup and Memo HTTP routes alike, retaining only a lightweight per-server `inFlightKeys: Set<string>` guard keyed by `${scope}:${key}` on the five Handoff/Backup routes (leaving Memo routes untouched) to reject concurrent in-flight duplicates during asynchronous multipart streaming, while decomposing `apps/daemon/src/domain-routes.ts` onto `http-kit.ts` (type-only `./auth`, distinct `sendError`/`respondError`, shared `rawHeaderValues`) and pre-compiled `route-kit.ts` and fixing the `GET /api/v1/handoffs` `?sender=`/`?recipient=` query parameter mapping (`senderSlug`/`recipientSlug`).

### Alternatives considered

- **Keep and patch the in-memory `idempotencyStore`:** rejected because dual RAM/SQLite authority, multipart boundary false conflicts, daemon-restart amnesia and `response.end` interception remain structurally inherent.
- **Add a separate HTTP-only SQLite idempotency table:** rejected because Core already owns `idempotency_keys` in SQLite; a second table duplicates storage and preserves CLI-versus-HTTP divergence.

### Compatibility impact

**Breaking for HTTP replay envelope, hash, scope, key-header validation, in-flight concurrency, and oversized-upload semantics on legacy Handoff and Backup routes:** replaces raw-HTTP-byte hashing and verbatim old-envelope replay with semantic request hashing, `(key, scope)` scope-partitioned isolation, and fresh-envelope (`X-Request-Id`) replay of the committed Core outcome, matching the M7 Memo replay model. Legitimate multipart retries with regenerated boundaries now succeed instead of spuriously conflicting. Removing raw-body request spooling shifts oversized keyed `POST /api/v1/handoffs/upload` rejection from `422 CONFIG_INVALID` spool-size bounds to mid-stream `413 ARTIFACT_TOO_LARGE` with zero `state/uploads` spools left. In addition, the five keyed Handoff/Backup routes now reject duplicate or empty `Idempotency-Key` headers and header-vs-body `idempotencyKey` mismatches with `422 CONFIG_INVALID` (previously body took precedence) and reject concurrent same-scope in-flight duplicates with `409 IDEMPOTENCY_CONFLICT`. Fixing `GET /api/v1/handoffs` `?sender=`/`?recipient=` to `senderSlug`/`recipientSlug` is a non-breaking defect fix restoring documented filter behavior.

### Migration impact

None for stored SQLite schema or Vault files. Existing unexpired `idempotency_keys` rows in SQLite continue to resolve under their existing scopes and keys.

### Required Source of Truth edits and roadmap impact

`TASK-161` records the six-operation Core receipt inventory, accepts or revises `ADR-0039`, amends `docs/specs/interfaces-and-operations.md` sections 17.3, 18.5 and 18.8 and adds section 42.4, amends `docs/specs/testing-and-acceptance.md` (`AJ-22`), `docs/architecture/README.md` sections 3.9, 25 and 30, `docs/specs/project-memos.md` section 9, `docs/specs/security-reliability.md` sections 1.2 and 8, `docs/specs/required-specification.md` (line 17 and `MEM-013`), `docs/implementation-tips/README.md` section 11, `docs/deferred-feedback/README.md` (removing the resolved filter entry), `CHANGELOG.md` (`## v0.1.6 - Unreleased` entry + superseded spool wording cleanup), `ADR-0027` (dated amendment), and `"proposed ADR-0039"` status labels in `docs/README.md`, `docs/roadmap/README.md`, `docs/specs/traceability.md` and `docs/todo/README.md` (keeping `docs/governance/README.md:296` historical), and populates `TASK-161` citations by appending to existing `docs/specs/traceability.md` section-3 reverse-index rows and updating section-2 group map rows before removing `idempotencyStore`.

### Consequences

The daemon eliminates ~200 lines of fragile stream-spooling and response-patching code, unifies idempotency semantics across CLI, HTTP, Handoff, Memo and Backup, closes three Core receipt auth/race edge cases, fixes HTTP Handoff sender/recipient filtering, and eliminates upload triple-copying and daemon RAM leaks.

## ADR-0040: Separated Web UI assets with minimal build-time embedding

- **Status:** Accepted
- **Adopted:** 2026-11-25 by TASK-162 with runtime behavior preserved and deterministic embedded asset generation.
- **Date:** 2026-11-22
- **Design owner:** TASK-162 under [EPIC-024](../roadmap/README.md#epic-024-m11-targeted-contract-modernizations-and-qualification).
- **Canonical outcomes:** [M11 qualification](../implementation-tips/m11-qualification.md) and [Interfaces and Operations §42](../specs/interfaces-and-operations.md#42-m11-hardening-schema-v17-and-contract-classification).

### Problem

`apps/daemon/src/web-app.ts` (1,262 LOC) and `apps/daemon/src/web-memos.ts` (544 LOC) embed the entire browser application (HTML, CSS and JavaScript) inside TypeScript template literals spliced together via string interpolation and undeclared closure globals. Neither `tsc` nor `biome` checks the embedded JavaScript or CSS, which allowed concrete defects (double-escaped Markdown preview, unencoded URL interpolation, broken backup-run deduplication) to survive static gates.

### Decision

Extract the daemon-served Web UI from template literals into real acyclic source modules under `apps/daemon/src/web/` (`.ts`, `.css` and `index.html`, with leaf `memos/state.ts` eliminating view/recovery cycles) checked by an isolated browser-only `apps/daemon/src/web/tsconfig.json` (`extends: "../../../../tsconfig.base.json"`, `types: []`) plus `apps/daemon/test/unit/web/tsconfig.json` (`extends: "../../../../../tsconfig.base.json"`, `types: ["bun"]`) for migrated browser unit tests (both checked by `scripts/check-typecheck.ts` with `existsSync` guards and excluded from `apps/daemon/tsconfig.json`) and Biome (`biome.json` adding `apps/daemon/src/web/**/*.css` and excluding `!apps/daemon/src/web-assets.generated.ts`). Introduce a minimal deterministic build-time Bun bundle/embed script (`scripts/build-web-assets.ts` importing `assertManagedBun` and `toolchainRoot` from `./toolchain-runtime`, explicit `Bun.build` `root`, `bun run build:web` with `--check` drift guard and `--out <path>`, `minify: false`, `format: "iife"`, `target: "browser"`, `sourcemap: "none"`) emitting Git-tracked `apps/daemon/src/web-assets.generated.ts` consumed by `apps/daemon/src/server.ts`. Wire that generation step into `Makefile` `test-prepare` (`format` -> `build:web` -> `check:lint`), `scripts/build-cli.ts`, and standalone `--check` verification in `scripts/package.ts` (updating `test/int/make-gate.int.test.ts` and `test/int/package-failure.int.test.ts`) so clean checkouts, Node-hosted `vitest` tests, and reproducible compiled single-file Bun executables serve identical verified assets with zero new runtime dependencies and no frontend framework.

### Alternatives considered

- **Keep inline TypeScript template literals indefinitely:** rejected because 1,800+ lines of untyped, unlinted browser code cannot be maintained safely across future changes.
- **Adopt an external frontend framework and toolchain (React, Preact, Vite):** rejected because Sorage's local daemon SPA stays framework-free, lightweight and self-contained inside the single compiled executable (`ADR-0023`).
- **Serve loose static files from disk at runtime:** rejected because it breaks single-binary distribution and introduces runtime asset-path discovery failures.

### Compatibility impact

Non-breaking at runtime: served routes, CSP headers (`script-src 'self'`), zero-cookie bearer session model, accessibility and single-binary distribution remain unchanged. Developer build, `test-prepare` and `package` pipelines gain one deterministic asset-generation step guarded by `bun run build:web -- --check`.

### Migration impact

None. No database, Vault, configuration or backup format changes.

### Required Source of Truth edits and roadmap impact

`TASK-162` accepts or revises `ADR-0040`, adds dated amendments to `ADR-0016` (replacing the 2026-10-28 "no-build" sentence while preserving framework-free embedded serving), `ADR-0027` (also updating stale `web-app.ts` references) and `ADR-0036`, updates `docs/architecture/README.md` sections 15, 25 and 30, `docs/specs/project-memos.md` section 10, `docs/specs/testing-and-acceptance.md` section 1 and `AJ-21-B`, `docs/specs/interfaces-and-operations.md` (section 24.1 and new section 42.5), `docs/implementation-tips/README.md` (sections 2, 13 and 18), `docs/implementation-tips/toolchains.md` (including Bun-upgrade regeneration note), `docs/implementation-tips/memo-qualification.md` (updating line 14 links atomically with file extraction/deletion), `"proposed ADR-0040"` status labels across `docs/README.md`, `docs/roadmap/README.md`, `docs/specs/required-specification.md`, `docs/specs/traceability.md` (including line 65 staging sentence) and `docs/todo/README.md`, and `CHANGELOG.md` (`## v0.1.6 - Unreleased` entry), and populates `TASK-162`, `TASK-163` and `TASK-164` citations by appending to existing `docs/specs/traceability.md` section-3 reverse-index rows and updating section-2 group map rows.

### Consequences

The Web UI gains full isolated browser TypeScript typechecking and Biome `.ts`/`.css` formatting and linting while keeping zero frontend framework dependencies and reproducible single-binary distribution intact. The small cost is one deterministic build-time asset-embed script shared by `test-prepare`, `build:cli` and `package`.

- **2026-11-26 amendment (`ADR-0041`, `TASK-168`):** `Makefile` `test-prepare` changes from regenerating `apps/daemon/src/web-assets.generated.ts` (`bun run build:web`) to verifying it read-only (`bun run build:web -- --check`, implemented by `TASK-172`) so `make test-prepare` and `make test` reject stale checked-in Web assets before any compilation or packaging runs. Biome formatting still runs first in `test-prepare`. Explicit `bun run build:web` and standalone `make build` (`scripts/build-cli.ts`) remain generation entry points, and standalone `make package` retains its pre-compilation `--check` guard.
- **2026-12-26 amendment (`ADR-0043`, `TASK-184`):** [ADR-0043](#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) supersedes this decision in milestone M13 (`TASK-186`), deleting the Web-specific files (`apps/daemon/src/web/**`, `apps/daemon/src/web-assets.generated.ts`, `scripts/build-web-assets.ts`, `apps/daemon/test/unit/web/**`, `apps/daemon/test/unit/web-assets.unit.test.ts`), removing the `build:web` / `build:web -- --check` wiring/steps from the 8 shared files (`Makefile`, `package.json`, `scripts/toolchain.ts`, `scripts/build-cli.ts`, `scripts/package.ts`, `scripts/check-typecheck.ts`, `scripts/check-import-boundaries.ts`, `biome.json`), and updating the 3 shared gate tests (`test/int/make-gate.int.test.ts`, `test/int/package-failure.int.test.ts`, `test/unit/preparation-gates.test.ts`). Read-only `bun run build:openapi -- --check` (`ADR-0042`) remains in `make test-prepare`.

## ADR-0041: M11 release hardening and regression coverage

- **Status:** Accepted
- **Adopted:** 2026-11-26 by TASK-168.
- **Date:** Proposed 2026-11-26; accepted 2026-11-26
- **Design owner:** TASK-168 under [EPIC-025](../roadmap/README.md#epic-025-m11-release-hardening-and-regression-coverage).
- **Canonical outcomes:** [Interfaces and Operations §42.6](../specs/interfaces-and-operations.md#426-m11-adr-0041-public-contract-classification-and-design-boundaries), [Security and Reliability §4](../specs/security-reliability.md#4-path-and-file-safety), [Testing and Acceptance §1](../specs/testing-and-acceptance.md#1-tooling), and [M11 qualification](../implementation-tips/m11-qualification.md).

### Problem

The original M11 candidate completed qualification under TASK-163. The [deferred feedback review](../deferred-feedback/README.md) identified seven concrete follow-ups for Vault isolation, Handoff behavior and coverage, Web usability and build verification, and CLI JSON consistency. The current Web JSON object requires consumers to read `url` at the top level. Daemon JSON includes fixed request IDs and a restart can emit two successes. Test preparation regenerates the tracked Web embedding before the package check can detect stale input.

### Decision

Adopt all seven follow-ups and combined release-candidate qualification into the intended `v0.1.6` M11 scope under [Interfaces and Operations §42.6](../specs/interfaces-and-operations.md#426-m11-adr-0041-public-contract-classification-and-design-boundaries), with Master's approved single `web --json` cutover and the retired M11 release-hardening execution dossier having guided `TASK-169` through `TASK-175` (lasting outcomes live in [M11 qualification §8](../implementation-tips/m11-qualification.md#8-combined-epic-025-v016-release-hardening-qualification-task-175), [Operations](../ops/README.md#web-and-daemon-cli-json-cutover-and-legacy-root-binding-recovery-adr-0041), and [Closed findings](../deferred-feedback/README.md#closed-findings)):

- **Root-safe path containment and legacy `/` isolation (`TASK-169`):** Introduce one shared root-safe, segment-aware path containment helper where `/` contains every absolute descendant path and ordinary sibling prefixes (`/a` vs `/a-b`) never falsely match. Under `VLT-017`, rejection with `VAULT_CONTAINMENT` applies to every binding or Vault creation, bind, rebind, and relocation across `checkVaultContainment` (`packages/core/src/content/import-policy.ts`), `moveVault` self-overlap (`packages/core/src/vault/vault-commands.ts`), and commit-time binding revalidation across `createProjectWithBinding`, `addBinding`, and `replaceBinding` (`packages/adapters/src/projects.ts`, propagating `physicalPath`), while runtime `bindingDirectories` containment checks (`handoff-command-ports.ts` and `vault-command-ports.ts`) evaluate every valid non-`/` binding using physically resolved `workspaceRootOf(binding)` plus `directory` when distinct (so `git_repository` working trees cannot contain the Vault). Apply root-safe containment to sender downgrade detection including `cwd === "/"` (`resolveSenderIdentity` in `packages/core/src/project/workspace-identity.ts`) and root-safe joining to `absentRealPath` (`packages/adapters/src/project-command-ports.ts`, eliminating `"//..."` double-slash joins when climbing to `/`). Keep `checkExternalSource` (`VLT-016`) segment-aware for valid non-`/` roots and explicitly fail-closed when `workspaceRoot === "/"`. Strictly separate containment from legacy `/` authority: any pre-existing invalid `/` binding row in SQLite (`workspaceRootOf(binding) === "/"`, whether `directory` at `/` or `git_repository` at `/.git`) remains visible in `project list` and `project show`, reported as a dedicated `warning` in `doctor` `bindings.nested` across both binding kinds (excluded from the nesting stack, using `withRecovery` and preserving the 21-ID catalog), and explicitly repairable via `project rebind` or `project unbind` (preserving Project ID, history, and unbind protections), while being excluded from implicit workspace/descendant authority in `resolveWorkspaceActor` (both `git_repository` step 5 and `directory` step 4), from `--as <slug>` whenever any valid non-`/` binding exists on that Project, from `resolveSenderIdentity` and `revalidateSenderAtCommit` (including `unresolvedRoot`), from `findBindingConflict`, and from the runtime `bindingDirectories` containment census of `handoff-command-ports.ts` and `vault-command-ports.ts`.
- **Non-blocking Handoff body validation, title coverage, and timeline bound (`TASK-170`, `TASK-171`):** Keep `MultipartEnginePolicy.onComplete` synchronous and shared with Memo multipart untouched, and eliminate `utf8EmptyAfterTrim`'s synchronous `readSync` rescan on the daemon request callback in `apps/daemon/src/upload.ts` via incremental streaming UTF-8/trim tracking in the `body` push-sink or bounded asynchronous file reads after `streamMultipart` settles with explicit cleanup on refusal, preserving error precedence, title validation (`CONFIG_INVALID`), keyed replay, and spool cleanup. Pin the 50-event `created_at DESC, id DESC` timeline limit and zero-write behavior identically across `sorage events --json` and `GET /api/v1/handoffs/{id}/events` on a shared over-limit fixture with timestamp ties (`TASK-171`).
- **Check-first Web embedding verification and narrow-viewport layout (`TASK-172`, `TASK-173`):** Replace `bun run build:web` with read-only `bun run build:web -- --check` in `Makefile` `test-prepare` (updating `test/int/make-gate.int.test.ts`), keeping explicit `bun run build:web` and ordinary `make build` (`scripts/build-cli.ts`) as generation entry points while preserving Biome formatting, `make test`'s prepare-first stage order, and standalone `make package` drift rejection (`TASK-172`). Adjust Dashboard, Compose, and Backup narrow-screen layouts to fit within a 390 CSS pixel viewport with controls reachable, regenerate `apps/daemon/src/web-assets.generated.ts` explicitly, and verify desktop 1280px layout and `axe-a11y` in the same pass (`TASK-173`).
- **Unified Web and Daemon CLI JSON and default outputs plus `setup.ts` isolation (`TASK-174`):** Route `apps/cli/src/web.ts` and `apps/cli/src/daemon-commands.ts` through shared `apps/cli/src/cli-output.ts` (`successEnvelope`, `renderAppError`, `requestId` honoring `SORAGE_TEST_REQUEST_ID`, and `RUN-009` failure logging) and forward `--json` from `apps/cli/src/commands/runtime.ts` to `web` and all four `daemon` lifecycle actions (`start`, `stop`, `restart`, `status`). Under `--json`, emit one standard envelope with a per-invocation `meta.requestId` and complete `error.details`: `web --json` places `url`, `daemonStarted`, `expiresAt`, and `note` inside `data` (never printing the single-use URL on failure), `daemon restart --json` emits exactly one final start envelope on success or one terminal error envelope on failure (including stop failure), and direct/internal `daemonStart`/`daemonStatus` configuration fallbacks align with catalogue codes (`NOT_INITIALIZED` / `CONFIG_INVALID`) instead of collapsing into `DAEMON_UNAVAILABLE` (matching the existing CLI pre-init `requireInitialized` gate). Without `--json`, emit the exact human-readable stdout templates of section 42.6.3 and standard `renderAppError` human errors on stderr (including `daemon status` failures), preserving `daemon status`'s existing two-line human success format, exit categories, typed admission refusals, and hidden `daemon serve`. Isolate internal `daemonStart` and `daemonStop` invocations in `apps/cli/src/commands/setup.ts` (`init --start-daemon` and `uninstall`) so parent commands never emit duplicate JSON envelopes on stdout (`CLI-002`) or duplicate error envelopes on stderr. Update all nine tracked `web --json` E2E consumers to read `data.url` and add contract goldens in the same change.
- **Combined `v0.1.6` qualification and §18.1 evidence reuse (`TASK-175`):** Execute complete `make test` once and `bun run check:sot` on the exact combined candidate, and verify [Gate M11](../specs/testing-and-acceptance.md#912-gate-m11-architecture-hardening-and-modernization-end-of-epic-022-epic-023-and-epic-024). Under [governance section 18.1](../governance/README.md#181-proportionate-verification-and-review), `TASK-175` may reuse unchanged `TASK-163` (`1723cfe`) authentic `v0.1.5` upgrade/refusal/restore/rollback drills, schema-17 query plans, and the five `TASK-147` performance metrics only after auditing `git diff 1723cfe..<candidate>` against each check's declared input boundary in [section 42.6](../specs/interfaces-and-operations.md#426-m11-adr-0041-public-contract-classification-and-design-boundaries) and re-running any check whose inputs changed.

### Alternatives considered

- **Ship the original M11 candidate first.** This would bring the release forward and leave the Vault root isolation defect and the six other confirmed follow-ups for a later release. Master chose to include them in `v0.1.6`.
- **Offer a transition period with two Web JSON formats.** This would ease migration for an independently deployed caller and add another public format to support. The approved single cutover updates the documented contract and known callers together.
- **Regenerate the embedding before testing it.** This keeps development convenient and masks stale checked-in input. Explicit regeneration remains available when modifying the Web sources.
- **Normalize existing root bindings by rewriting or deleting records, or let `/` resolve descendants.** Rewriting or deleting records could change Project identity or access without operator intent, while letting a legacy `/` row match descendants would grant one invalid row implicit authority over every workspace on the machine. Isolating legacy `/` rows while keeping explicit `rebind`/`unbind` repair preserves identity and enforces VLT-017.

### Compatibility impact

The Web JSON cutover is breaking for callers reading the top-level object (`url`, `daemonStarted`, `expiresAt`, `note` move under `data`, and failures under `--json` emit a standard JSON error envelope on stderr instead of plain text). Daemon request IDs become per-invocation UUIDs rather than literal `"daemon"`, `daemon restart --json` emits one final envelope instead of two consecutive JSON objects, direct/internal `daemonStart`/`daemonStatus` configuration fallbacks align to `NOT_INITIALIZED` / `CONFIG_INVALID` (exit 78) instead of `DAEMON_UNAVAILABLE` (matching the existing CLI `requireInitialized` gate) and emit complete `error.details`, and non-`--json` `web`, `daemon start|stop|restart`, and `daemon status` failures emit the exact human stdout templates and standard `renderAppError` human stderr of section 42.6.3 instead of bare/envelope JSON (`daemon status` keeps its existing two-line human success output). Internal `init --start-daemon --json` and `uninstall --json` emit a single parent JSON envelope on stdout without duplicate daemon output. The path correction rejects previously admitted invalid `/` targets and Vault containment inside a bound `git_repository` working tree using `VAULT_CONTAINMENT`, refuses unregistered sends from `/` when valid bindings exist using `SENDER_IDENTITY_DOWNGRADE`, and keeps `checkExternalSource` fail-closed when `workspaceRoot === "/"` (`VLT-016` unchanged). From `TASK-172`, `make test-prepare` rejects stale checked-in Web assets without regenerating them, requiring explicit `bun run format` followed by `bun run build:web` (or `make build`) after editing `apps/daemon/src/web/`. SQLite schema 17, Vault layout, backup format 5, Format 1–5 readers, short Artifact IDs, HTTP APIs, and the 59-tool MCP catalogue remain completely unchanged and compatible.

### Migration impact

Update Web JSON consumers to read `data.url`, `data.daemonStarted`, `data.expiresAt`, and `data.note` on success and the standard CLI error envelope on stderr on failure; update any Daemon CLI automation that parsed literal `"daemon"` request IDs, multiple restart JSON objects, or JSON stdout/stderr without passing `--json`. Existing invalid `/` binding rows remain visible in `project list` and `project show` and should be explicitly repaired via `project rebind` or `project unbind` with existing protections intact (until repaired, a Project whose sole remaining binding is a legacy `/` row remains fail-closed in `checkExternalSource` on `revise --as <slug>`—which evaluates `workspaceRootOf(binding)`—and on `send` invoked from `cwd === "/"`, whereas `send` always evaluates normalized `cwd` regardless of `--as`). This decision introduces **no database, Vault, configuration, or backup migration**.

### Required Source of Truth edits and roadmap impact

`TASK-168` adopts this decision (`intentional no-note` for `CHANGELOG.md`) and adds dated amendments to `ADR-0038` (extended `v0.1.6` release scope) and `ADR-0040` (check-first `test-prepare` Web verification order), plus a cross-reference update to `ADR-0036`'s asset-generation amendment. It updates `docs/README.md` (recording `ADR-0041` adoption), `docs/architecture/README.md` (section 22 actor resolution, `--as` preference, and downgrade guard), `docs/specs/required-specification.md` (adding accepted `ADR-0041` beside `ADR-0038`–`ADR-0040` and scoping `VLT-017` file-import and legacy `/` recovery), `docs/specs/interfaces-and-operations.md` (sections 8, 9, 14, 35, 42.5, and new 42.6 covering root-safe path containment, `git_repository` working-tree containment, legacy `/` isolation/repair, exact `web` and `daemon` JSON/default contracts with before-and-after examples, internal `setup.ts` isolation, compatibility classification, check-first preparation, and `TASK-175` reuse boundaries), `docs/specs/security-reliability.md` (section 4 path safety), `docs/specs/testing-and-acceptance.md` (section 1 `test-prepare` target row and section 9.12 Gate M11 `TASK-175` reuse delegation to section 42.6.4, keeping the existing `#912-...` Gate M11 anchor intact for inbound links), `docs/specs/traceability.md` (M11 adoption summary and `VLT-016` reverse-index link for `TASK-169`), `docs/implementation-tips/README.md` (section 2), `docs/implementation-tips/toolchains.md` (`make test-prepare` check-first and `bun run format` -> `bun run build:web` guidance from `TASK-172`), and `docs/roadmap/README.md` plus the retired temporary M11 release-hardening execution dossier (`ADR-0041` status labels and aligned Task descriptions/gates). `TASK-174` owns implementation, new Web/Daemon JSON contract goldens and reviewed breaking snapshot diffs under governance section 9.3, and updating every tracked Web JSON consumer. `TASK-175` qualifies the exact combined `v0.1.6` candidate under [Gate M11](../specs/testing-and-acceptance.md#912-gate-m11-architecture-hardening-and-modernization-end-of-epic-022-epic-023-and-epic-024) with explicit reuse boundaries for unchanged `TASK-163` storage and performance evidence under [governance section 18.1](../governance/README.md#181-proportionate-verification-and-review) (freshly re-measuring Metric 1 and Metric 5 whose measured code inputs change). The original M11 qualification remains evidence for its original candidate.

### Consequences

The intended `v0.1.6` release closes all seven confirmed deferred-feedback hardening follow-ups with zero storage, Vault, backup, HTTP, or MCP compatibility breakage: path containment and `git_repository` working-tree protection enforce `VLT-017` uniformly without bricking installations carrying stale legacy `/` rows; `VLT-016` stays fail-closed on `/`; Handoff body validation stops blocking the daemon request callback; the 50-event timeline parity is regression-pinned; from `TASK-172`, `make test-prepare` detects stale checked-in Web embeddings instead of silently overwriting them; narrow 390px Web layouts become usable without regressing desktop or accessibility; and `sorage web` and `sorage daemon *` conform to the standard CLI JSON and human output contracts (`CLI-001`, `CLI-002`) with single-envelope `init --start-daemon` and `uninstall` behavior. The explicit trade-offs are a one-shot client migration from top-level `url` to `data.url` (plus explicit `--json` flags for scripts calling `web` or `daemon`), explicit `bun run format` -> `bun run build:web` regeneration when editing Web sources, and mandatory fresh Metric 1 and Metric 5 re-measurement in `TASK-175`. Version changes, installation, and publication retain separate authorization.

- **2026-12-26 cross-reference (`ADR-0043`, `TASK-184`):** In milestone M13 (`EPIC-027`), `sorage web` (including `web --json`), non-blocking Handoff upload body validation (`API-013` / `apps/daemon/src/upload.ts`), `build:web -- --check`, and narrow Web layouts retire alongside the bundled Web UI (`TASK-185`–`TASK-187`), while root-safe path containment, legacy `/` isolation, `multipart-engine.ts` and `memo-multipart.ts` for Memo multipart (`API-003`, `SHR-012`), 50-event timeline parity, `sorage daemon * --json` envelopes, and `setup.ts` isolation remain in force.

## ADR-0042: Aquarium service profile and Gul client contract in M12

- **Status:** Accepted
- **Adopted:** 2026-12-16 by TASK-177 after recording transport probes A–C on macOS 27.0.1 (`arm64`) and pinned Bun 1.4.2.
- **Date:** Proposed 2026-11-29; accepted 2026-12-16
- **Design owner:** TASK-177 under [EPIC-026](../roadmap/README.md#epic-026-aquarium-service-profile-and-gul-client-contract).
- **Canonical outcomes:** [Required Specification §25](../specs/required-specification.md#25-aquarium-service-profile-and-gul-client-contract-milestone-m12), [Interfaces and Operations §43](../specs/interfaces-and-operations.md#43-aquarium-service-profile-and-gul-client-contract-milestone-m12), [Security and Reliability §20](../specs/security-reliability.md#20-m12-aquarium-service-profile-and-client-context-boundary), [Architecture §31](../architecture/README.md#31-m12-aquarium-service-profile-extension), and [Testing and Acceptance §9.13](../specs/testing-and-acceptance.md#913-gate-m12-aquarium-service-profile-and-gul-client-contract-end-of-epic-026).

### Problem

Master's 2026-11-29 Aquarium cockpit direction makes Gul the single human frontend of the Aquarium tools. Gul reaches each tool as a same-user local peer and routes only the operations a tool declares. Sorage's daemon already serves the Handoff, Memo, Project and operations routes Gul needs, but `/api/v1` names only the CLI token and the bundled browser session as callers. It publishes no machine-readable contract, no operation classification and no per-code error classification. It has no caller context that is narrower than the Installation API token, no Channel read route (`CHN-010` forbids one) and no change marker for polling.

### Feasibility probe record (2026-12-16)

`TASK-177` ran three isolated transport probes inside an exclusively created unique temporary directory (`mkdtempSync("/private/tmp/sr177-")`) on macOS `27.0.1` (`BuildVersion: 26A434`, `arm64`) using the repository's pinned Bun `1.4.2` (`/bin/sh scripts/toolchain.sh bun`), leaving real `~/.sorage` untouched and deleting only that unique temporary directory in `finally`. Full reproducible commands and JSON outputs live in [Interfaces and Operations §43.1](../specs/interfaces-and-operations.md#431-transport-feasibility-probes-and-selection-record).

- **Probe A (`node:http` UDS listen and HTTP/1.1 round-trip):** `http.createServer().listen(sock)` on `<tmp>/run/daemon.sock` (`sockPathLen: 41` bytes, within macOS's 103-byte `sun_path` limit) with `0700` parent directory and `0600` socket succeeded; `http.request({ socketPath: sock, path: "/aquarium/v1/describe", headers: { Host: "localhost" } })` returned HTTP `200` with JSON `{"ok":true,"host":"localhost"}`, and `server.close()` (with guarded `unlinkSync`) cleaned up the socket (`unlinked: true`, `tempDirRemoved: true`).
- **Probe B (permission confinement and startup foreign-permission detection):** `lstatSync` confirmed `dirModeOctal: "0700"`, `sockModeOctal: "0600"`, `dirOwnerMatches: true`, `sockOwnerMatches: true`, and `sockIsSocket: true`; startup predicates deterministically flagged `unsafeDirModeOctal: "0755"` (`unsafeDirRefused: true`), `unsafeSockModeOctal: "0644"` (`unsafeSockRefused: true`), and a regular file (`nonSocketRefused: true`). Direct cross-UID connection refusal was **not runtime-tested** (`crossUidConnectTested: false`) because the host test environment has a single unprivileged OS account with no second account or privilege escalation; same-UID confinement relies on macOS POSIX `0700`/`0600` kernel enforcement plus daemon startup checks, and cross-UID runtime refusal is recorded honestly as environment-limited rather than claimed as runtime proof.
- **Probe C (peer credentials in pinned Bun `1.4.2`):** Inspecting `IncomingMessage.socket` showed `socketKeys: ["_peername"]`, `hasGetPeerCredentials: false`, and `hasRemoteUid: false`, confirming zero native peer-UID or `LOCAL_PEERCRED`/`getpeereid` APIs without C addons or FFI. Therefore `peer_check` MUST be `"path-permissions"` rather than `"uid"`.

### Decision

Adopt the shared external contract of the Gul repository (`irootkernel/gul`), `docs/aquarium-interfaces/README.md`, "Aquarium interface set v1" (Rev 1.5.1, commit `4ee0450`, baseline `a53dd0f35e14e687559f7a7f0cc8e32e719ea712`) as an external contract that Sorage implements for a declared client, without making Gul or any ecosystem tool a source, build, test or runtime dependency.

- **Selected transport (`uds`) and per-branch acceptance contract (`R3-13`, `R1-10`, `R2-12`).** Probe A succeeded and Probe C proved no native peer-UID API exists in Bun `1.4.2`, so Sorage selects **`uds`** with `peer_check: "path-permissions"` at `<SORAGE_HOME>/run/daemon.sock` (honoring `SORAGE_HOME` with no new configuration key and no `config.schema.json` change; startup fails closed with `CONFIG_INVALID` if the resolved UTF-8 byte length exceeds 103 bytes). At startup, **before** acquiring `run/daemon.lock`, the daemon creates `run/` with `0700` when absent and validates that `run/` is a real directory owned by `process.getuid()` with `(mode & 0o077) === 0` (`sorage init` / `ensureRunDir` in `TASK-178` are also updated to create `run/` with `0700`); **after** acquiring `daemon.lock` (proving no live daemon holds the home), the daemon inspects any pre-existing `daemon.sock` (`lstatSync`), refuses to start if it is not a socket or has foreign ownership or `(mode & 0o077) !== 0`, unlinks a verified stale socket safely before listening, sets `0600` on `daemon.sock`, publishes `socketPath` in `run/daemon.json`, and unlinks `daemon.sock` during graceful shutdown/drain alongside closing both listeners (`SEC-015`). Connections on the UDS listener form the bearer-free `client` authenticated context (determined solely by transport, never by an HTTP header), validate `Host` against the exact portless literal `localhost` before routing (`421 HOST_NOT_ALLOWED`), keep explicit `as`/`asUser` actor checks on actor-scoped routes, and refuse every `local_only` operation before any effect (`403 FORBIDDEN_ACTOR`). The recorded **`loopback-credential` fallback branch** (`R3-13`/`R1-10`/`R2-12`, inactive because `uds` is selected) is specified completely in [Interfaces and Operations §43.2](../specs/interfaces-and-operations.md#432-selected-uds-transport-and-recorded-loopback-credential-fallback-branch): a dedicated revocable `0600` client token at `<SORAGE_HOME>/state/client-token` (≥32 random bytes base64url, constant-time compared, acquired locally by reading the owner-only file, rotated/revoked independently without disrupting `state/api-token`), ordinary loopback `Host` allowlist, refusal of **both** `local_only` and `admin_config` (administrative/config/path) operations before effect with negative acceptance checks (separate from selected UDS D33 Mac-local `admin_config`), and refusal of the Installation API token as a client credential while preserving CLI access.
- **Native envelope and static error table.** `/api/v1` keeps `sorage.envelope/v1` (`{ok, data, meta: {requestId}}` and `{ok: false, error: {code, message, details, recovery}, meta}`), its routes, and its HTTP status mapping (`API-011`). `GET /aquarium/v1/describe` declares the native envelope, and `GET /aquarium/v1/operations` publishes the static `errors[]` table covering all 76 `ERROR_CODES` with exact `http_status`, `action_class` from the shared closed vocabulary, and per-code `retryable` (only the four safe-to-repeat transient codes `ARTIFACT_MATERIALIZING`, `SERVICE_PAUSED`, `BACKUP_IN_PROGRESS`, and `STORAGE_INSPECTION_UNAVAILABLE` are `retryable: true`; `CONTENT_MATERIALIZING` is `action_class: "reconcile"`, `retryable: false` because it can arise after a committed Memo create where blind re-execution would violate `MEM-014` replay-only recovery, and conflicts are never `retryable`). Clients map by symbolic code and never forward native `message`, `details`, or `recovery` across a remote boundary.
- **Describe, manifest, OpenAPI 3.1, closed `R1-34` keys, and `R1-19` digest byte rules.** Serve `GET /aquarium/v1/describe` and `GET /aquarium/v1/operations` alongside a repository-tracked single-file OpenAPI 3.1 JSON document for `/api/v1` generated from one shared route description with a read-only drift gate. `GET /aquarium/v1/operations` emits ONLY the closed Interface Set v1 §5.1/§5.2 keys (no `digest`, `sensitivity`, or other unrecognized policy keys inside the manifest JSON, so `R1-34` closed-schema validation passes). `describe.api[0].digest` is `sha256:<lowercase-hex>` over the exact committed single-file OpenAPI 3.1 JSON bytes (Interface Set v1 §9.1), which carry machine-readable per-field sensitivity via OpenAPI 3.1 extensions (e.g. `x-aquarium-sensitivity`) alongside §43.5; Gul pins the operation manifest **externally** via `sha256:<lowercase-hex>` over the exact raw response bytes of `GET /aquarium/v1/operations` so policy-only or error-table changes cannot pass under an unchanged pin.
- **Complete operation/shape classification, Item 14 Option A (`R2-10`/`R3-03`), and `R3-11` diagnostics.** Every existing `/api/v1` route and request shape plus the four M12 routes and no-route `backup.restore` is classified in [Interfaces and Operations §43.3](../specs/interfaces-and-operations.md#433-complete-operation-and-request-shape-classification). Multi-shape routes (`POST /api/v1/handoffs/{id}/revise` across `ReviseUpload`, `ReviseByPath`, and `ReviseNoChange`, and `POST /api/v1/memos` / `PATCH /api/v1/memos/{id}` across `MemoAddJson` / `MemoAddMultipart` and `MemoUpdateJson` / `MemoUpdateMultipart`) declare distinct entries sharing `operation` and mutually exclusive `shape` schemas; `422 CONFIG_INVALID` shape-ambiguity refusal before effect applies to `POST /api/v1/handoffs/{id}/revise` (matching 0 or >1 declared shapes) and unsupported `Content-Type` values on multi-shape routes, explicitly preserving `422 MEMO_INVALID_INPUT` on malformed Memo JSON/UTF-8 or closed-schema violations and `413 MEMO_TOO_LARGE` on oversized Memo bodies. Under Master's 2026-12-16 Item 14 Option A decision, Handoff compose and upload (`WEB-007`, `WEB-008`, `WEB-019`) do not move to Gul (`handoff.upload` and `handoff.revise.upload` are `local_only`, `remote: false`) and retire with the Web UI in `EPIC-027` under CLI/MCP/agent (`sorage send` / `handoff_send`), while the bundled Web UI remains intact throughout `EPIC-026`. To resolve `R3-11`, `GET /api/v1/diagnostics` (`diagnostics.get`) is narrowed inside D16 to `class: "local_only"`, `remote: false`, `effects: ["active-probe"]` so active child-process/port-probe doctor execution is never polled, prefetched, or routed over the `client` transport.
- **Field sensitivity (`R3-09`/`R1-32`), list continuation (`R1-41`), and Memo client recovery obligations (`R1-14`/`R2-20`).** [Interfaces and Operations §43.5–§43.7](../specs/interfaces-and-operations.md#435-field-sensitivity-classification-r3-09-r1-32) pins per-field sensitivity (including nested host paths in `projects[].bindings[]`, `senderPathSnapshot`, `currentArtifact.storageKey`, `vault/status.path`, `config`, `channel.messages` `bodyPath`, diagnostics, and native errors), exact per-operation continuation (`handoff.list` `data.handoffs`/`nextCursor`, `memo.list` `data.items`/`nextCursor`, `channel.messages` `data.items`/`after`, distinct from `updatedSince` and `/api/v1/changes`), the `Idempotency-Mode: replay-only` wire recipe, and the Memo client recovery obligations published ahead of `EPIC-027`.
- **Advisory I2 client-context headers.** All 11 bounded `Aquarium-*` headers are validated and recorded only in the daemon's structured request log beside Sorage's `requestId` (never used for authorization, never replacing `as`/`asUser`, never entering events, responses, or stored records); absent headers mean a local caller. The daemon refuses with `422 CONFIG_INVALID` before any effect both D9 contradictions (`Aquarium-Passive-Read: 1` on `read_with_effect` or non-`GET`/`HEAD`, and `Aquarium-Actor` contradicting the explicit actor) and any malformed, oversized, non-ASCII, or duplicate I2 header.
- **Channel reads, attachment downloads, change marker, and daemon-stopped rule.** Amend `CHN-010` for the three zero-write Channel read routes (`GET /api/v1/channels`, `GET /api/v1/channels/{channel}`, `GET /api/v1/channels/{channel}/messages`), keeping Channel writes, waits, acks, and all Exchange surfaces CLI/MCP-only. Add `disposition=attachment` on `GET /api/v1/handoffs/{id}/artifact/content` without changing defaults or settlement, and add the zero-write `GET /api/v1/changes` marker covering Handoffs, Memos, and Channels under `mode: "poll"`. While the daemon is stopped, Sorage is unavailable to Gul with no CLI JSON fallback contract.

### Alternatives considered

- **Reuse the Installation API token for Gul.** Rejected: it carries CLI authority, including path imports and token rotation, and cannot be revoked separately.
- **Loopback with a dedicated client token as the first choice.** Retained as the documented `loopback-credential` fallback branch rather than primary because Probe A proved UDS works cleanly on macOS and Bun `1.4.2`, avoiding a second secret file on disk.
- **Require native peer-UID checks (`peer_check: "uid"`) via C addon or FFI.** Rejected: Probe C proved Bun `1.4.2` exposes no native `LOCAL_PEERCRED`/`getpeereid` API on `net.Socket`, and adding native FFI/addons would compromise reproducible single-binary builds (`NFR-012`); `path-permissions` conforms directly to Interface Set v1 §3.1.
- **Rewrite `/api/v1` to the shared optional envelope, or add a second facade.** Rejected: breaking across every contract golden or duplicating maintenance for no added capability once native envelopes are declared.
- **Expose `GET /api/v1/diagnostics` as a remote `read`.** Rejected (`R3-11`): `runDoctor` spawns a child probe and probes the daemon port synchronously inside the handler, making it unsafe for polling or prefetch.
- **Move Handoff compose/upload to Gul.** Rejected (Master's 2026-12-16 Item 14 Option A decision): Handoff authoring stays on CLI/MCP/agent (`sorage send` / `handoff_send`), keeping D16 unchanged.
- **Enforce origin and step-up from I2 headers, or silently ignore malformed I2 headers.** Rejected: origin/step-up are Gul-enforced (D9, `SEC-013`), while deterministic `422 CONFIG_INVALID` refusal of malformed/duplicate/contradictory I2 headers prevents log corruption and catches client bugs immediately before any effect.
- **A non-settling User preview of Artifact content, Channel write/ack routes, Exchange routes, or a CLI JSON fallback while stopped.** Rejected: each violates accepted scope (`HND-012`/`HPR-002`, Master's Channel-read-only boundary, or D33).

### Compatibility impact

**Additive and non-breaking for existing CLI, loopback API-token, browser-session, Web UI, MCP, and storage consumers, with one explicit operational daemon-startup permission tightening for pre-existing homes.** `/api/v1` keeps its native envelope, routes, error bodies, and status mapping. New additive surfaces: the UDS listener and `socketPath` field in `run/daemon.json`, `GET /aquarium/v1/describe`, `GET /aquarium/v1/operations`, the tracked OpenAPI 3.1 contract, I2 header intake, the three read-only Channel routes, `disposition=attachment` on Artifact content, and `GET /api/v1/changes`. The six amended requirements (`GEN-005`, `SEC-001`, `SEC-002`, `SEC-017`, `SEC-020`, `CHN-010`) are classified **additive/non-breaking** for all existing loopback, CLI, Web, and MCP callers: loopback TCP binding, port-bound `Host` checks, `state/api-token` rules, browser sessions, and CLI/MCP Channel rules are completely preserved while M12 adds the confined UDS listener, `client` context, portless UDS `Host: localhost` rule, and three read-only Channel HTTP routes. On `POST /api/v1/handoffs/{id}/revise`, `TASK-179` adds explicit `422 CONFIG_INVALID` refusal for ambiguous/empty JSON bodies matching zero or more than one declared shape (`ReviseByPath` vs `ReviseNoChange`), classified as non-breaking input hardening for previously undefined combinations. **Operational startup impact:** Pre-existing installations initialized before M12 whose `<SORAGE_HOME>/run/` directory was created with `0755` under default umask (or whose `<SORAGE_HOME>/run/daemon.sock` exceeds macOS's 103-byte `sun_path` ceiling) fail closed at daemon startup with `CONFIG_INVALID` and explicit recovery (`chmod 0700 <SORAGE_HOME>/run` or a shorter `SORAGE_HOME`) rather than silently weakening socket confinement; `sorage init` / `ensureRunDir` create `run/` with `0700` for fresh installations in `TASK-178`.

### Migration impact

**None.** No SQLite schema migration (remains schema 17), no Vault layout change, no `config.schema.json` or `config.yaml` migration (socket path is derived from `<SORAGE_HOME>/run/daemon.sock` with no new config key), and no backup snapshot format change (remains format 5).

### Required Source of Truth edits and roadmap impact

`TASK-177` accepts `ADR-0042`, adds dated `2026-12-16` amendments to `ADR-0001` and `ADR-0017`, adopts `SVC-001` through `SVC-014` and the six in-place amendments (`GEN-005`, `SEC-001`, `SEC-002`, `SEC-017`, `SEC-020`, `CHN-010`) in `docs/specs/required-specification.md`, updates sections 17 and 18 and adds section 43 in `docs/specs/interfaces-and-operations.md`, updates `docs/specs/security-reliability.md` (sections 2, 3, 11 and new section 20), `docs/architecture/README.md` (sections 14.2, 17 and new section 31), `docs/specs/testing-and-acceptance.md` (`AJ-38`, section 6, and `9.13 Gate M12`), `docs/roadmap/README.md` (section 2, section 6 Gate M12, `EPIC-026` design basis, and `TASK-177`–`TASK-183` Requirements cells), `docs/specs/traceability.md`, `docs/README.md` (Source of Truth `0.14.0`), `docs/governance/README.md` (§21 `TASK-177 adoption`), and `docs/todo/aquarium-cockpit-dossier.md`. `ADR-0043` and `ADR-0044` remain `Proposed`.

### Consequences

Gul can consume Sorage through a pinned, drift-checked contract over an owner-only Unix domain socket while Sorage remains independently buildable, testable, and releasable with zero ecosystem runtime dependencies. The daemon maintains a second local listener and a narrower `client` context, and every later M12 implementation Task (`TASK-178` through `TASK-183`) executes against closed, pre-settled wire, error, sensitivity, and acceptance contracts.

### Amendment (2026-12-22): M14 correlation references, D56 Rev 1.7.0, OpenAPI 3.1, and `describe.capabilities`

[ADR-0044](#adr-0044-aquarium-correlation-references-in-m14) advances Sorage's cited external Aquarium contract for M14 correlation references to `irootkernel/gul`, `docs/aquarium-interfaces/README.md`, "Aquarium interface set v1", Rev 1.7.0 (D56), commit `148b86b` (superseding registration-era `a53dd0f35e14e687559f7a7f0cc8e32e719ea712`) while preserving zero source, build, test, or runtime dependency on Gul (`CTX-001`). Under D56 (`R1-28`, `R3-09`, `CTX-007`, `CTX-009`), explicit HTTP request fields (`POST /api/v1/memos` JSON `context_refs` and multipart `meta.context_refs`, plus loopback `local_only` `POST /api/v1/handoffs/import-path` JSON `context_refs` and `POST /api/v1/handoffs/upload` multipart JSON-array `context_refs` form field) are the sole persisted daemon carriers while the `Aquarium-Context` HTTP header remains strictly advisory and audit-only (`SVC-009`), Handoff and Memo HTTP list and detail DTOs return `context_refs: string[]` verbatim with Gul's `publicContextRefs` as the single browser handle boundary, `docs/specs/schemas/openapi-v1.json` gains additive `context_refs` request and response fields (`x-aquarium-sensitivity: "remote_safe"` with `R3-09` note, updating `describe.api[0].digest`), `GET /aquarium/v1/describe` adds `"context_refs"` to `capabilities` (`["handoffs", "memos", "channels.read", "context_refs"]`), and `GET /aquarium/v1/operations` stays at 74 operations and 76 errors with an unchanged raw-byte SHA-256 ([interface section 44.7](../specs/interfaces-and-operations.md#447-cli-mcp-and-daemon-http-explicit-carriers-d13-r1-28-openapi-31-capabilities)).

### Amendment (2026-12-26, ADR-0043, TASK-184): M13 Web UI retirement manifest delta (Path A, 74 → 71)

[ADR-0043](#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) removes all three Web-only HTTP operations/shapes in milestone M13 (`TASK-185`) honoring Master's 2026-12-16 Item 14 Option A disposition (`R2-10`, `R3-03`): `POST /api/v1/session` (`session.exchange`), `POST /api/v1/handoffs/upload` (`handoff.upload`), and `multipart/form-data` `POST /api/v1/handoffs/{id}/revise` (`handoff.revise.upload` / `ReviseUpload`), together with the static Web shell/asset routes and the `session` bearer context. `GET /aquarium/v1/operations` transitions from **74 to 71 operations** while preserving all **39 `remote: true`** operations, all **76 `errors[]`** classifications, the UDS `client` context, the loopback `api-token` context, `handoff.revise`'s two JSON shapes (`ReviseByPath` and `ReviseNoChange`), and Memo multipart (`MemoAddMultipart`, `MemoUpdateMultipart`). `docs/specs/schemas/openapi-v1.json` removes `/session`, `/handoffs/upload`, and the multipart `ReviseUpload` variant and updates `token.rotate`, producing new pinned OpenAPI and manifest SHA-256 digests in `TASK-185` for Gul ([interface section 45.3](../specs/interfaces-and-operations.md#453-preserved-daemon-manifest-and-openapi-delta-error-code-stability-and-compatibility-boundaries)).

### Amendment (2026-12-27, ADR-0046, TASK-198): `76 -> 74` error table, lifted limits, and optional `artifact.maxBytes`

[ADR-0046](#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) preserves `71` manifest operations (`39` `remote: true`), reduces `errors[]` from `76` to `74` (retiring `ARTIFACT_TOO_LARGE` and `CHN_TOO_LARGE`), drops `"maxBytes"` from `openapi-v1.json` `artifact.required`, lifts Memo/Channel `limit: 200` maximums, and adds optional `limit` (default `50`, no upper cap) on `GET /api/v1/handoffs/{id}/events` (removing `maxItems: 50` and `"up to 50 events"` metadata); `TASK-201` publishes the new `openapi-v1.json` and raw `GET /aquarium/v1/operations` SHA-256 digests for Gul `SVC-007` re-pinning.

## ADR-0043: Web UI retirement in favor of the Gul cockpit in M13

- **Status:** Accepted
- **Adopted:** 2026-12-26 by TASK-184 after recording Gul Handoff and Memo parity evidence.
- **Date:** Proposed 2026-11-29; accepted 2026-12-26
- **Design owner:** TASK-184 under [EPIC-027](../roadmap/README.md#epic-027-web-ui-retirement).
- **Canonical outcomes:** [Required Specification §27](../specs/required-specification.md#27-web-ui-retirement-and-service-profile-client-obligations-milestone-m13), [Interfaces and Operations §45](../specs/interfaces-and-operations.md#45-web-ui-retirement-and-service-profile-client-obligations-milestone-m13), [Security and Reliability §22](../specs/security-reliability.md#22-m13-web-ui-retirement-security-boundary), [Architecture §33](../architecture/README.md#33-m13-web-ui-retirement-extension), [Project Memo contract §10](../specs/project-memos.md#10-web-behavior), and [Testing and Acceptance §9.15](../specs/testing-and-acceptance.md#915-gate-m13-web-ui-retirement-end-of-epic-027).

### Problem

Under Master's 2026-11-29 Aquarium cockpit direction, Gul serves the single browser, PWA, and desktop human interface for Aquarium tools. Retaining Sorage's bundled Web UI would duplicate that interface along with its separate browser session authentication, asset build pipeline, and Playwright/axe browser test stack. Because Sorage is a public standalone product, retirement was gated on `EPIC-026` completion and recorded Gul parity for Handoffs and Memos. Before M13, the bundled Web UI was required by `WEB-001` through `WEB-019`, `MEM-014`, `HPR-014`, `GEN-006`, `RUN-012`, `VLT-010`, `BKP-018`, `SEC-003`, and `SEC-019`, and described by `ADR-0001`, `ADR-0016`, `ADR-0017`, `ADR-0025`, `ADR-0027`, and `ADR-0040`.

### Parity evidence record (2026-12-26)

Both opening prerequisites of `EPIC-027` are satisfied (`EPIC-026` closed on 2026-12-17 at `0b618df`, and on 2026-12-25 Master confirmed that Gul ships parity for Handoffs and Memos and authorized `INIT-08` — Sorage `EPIC-027` Web UI retirement with Option B local release packaging) and Sorage remains independently buildable, testable, and releasable with zero source, build, test, or runtime dependency on Gul (`GEN-009`, `GEN-010`):

- **Master parity confirmation & authorization (2026-12-25):** Master explicitly confirmed Gul Handoff and Memo parity and authorized starting `INIT-08` (`EPIC-027` Web UI retirement, Option B local release packaging).
- **Prior INIT-06 `E29-T3` Parity Record:** Sorage Handoff `734c36bd-3f6f-4125-b548-d7def2b1d5ef` (`evidence/aquarium/E29-T3/.../parity-record.{json,md}`).
- **Fresh Gul `E32-T2` Sorage Parity Preflight:** Gul commit `6ec333cc63ae152e30c52fb1fd13c42c57269b13`, subject `efee198e930e53de6d231f6d8e9fe51c82f00064`, evidence manifest `sha256:86006787d6bf5d209b4df1e913068aa9d502a9637964e4c2f3796c0f61f78880` — **5/5 Pass** (`uds_discovery_handshake`, `handoffs_lifecycle`, `memos_recovery`, `channels_readonly`, `remote_security_boundary`; 0 Fail, 0 Indeterminate) against isolated `sorage-epic028` (`e7be1108e4bf4db96a87cc35f1584646a2562099`, executable SHA-256 `285f951cc7518d8f1f98a668c5658d78b8e061ec739c0353ea8cc6ef7e1b87d4`, `openapi-v1.json` `sha256:5db6253e93072bdc52ac40e9aabd0b8311b8a02a40d36a52bb792a1670ef940c`, `GET /aquarium/v1/operations` `sha256:81cd77c5fb7f7ee951e402bdc811617f009991447720c54148b55df979e84922`, 74 ops / 76 errors). Audited metrics: 52 UDS calls (50 `/api/v1/` actor-verified, 0 `Authorization` headers with `state/api-token` mode `0000`, 0 `/api/v1/diagnostics` calls), 60/60 remote payloads swept with 0 host-path/`storageKey`/`vaultPath`/`bodyPath` leaks, `Idempotency-Mode: replay-only` verified on wire, Item 14 Option A verified (`WEB-007`/`WEB-008`/`WEB-019` CLI/MCP/agent-only via `sorage send`/`handoff_send`), and 0/0/0 scratch cleanup residue. **Honest unverified disclosure:** `physical_handset: unverified`.
- **Gul `E32-T3` local `v0.1.1` package:** Option B local release artifact (publication deferred), Gul commit `4294d861546ea61672fe288a2790779fab28c7a3`, E32 Closeout `6126ea19d0af1ffa2942fce0671d66109f2c11e0`, `Gul.app` executable SHA-256 `79f818bdfd1d6302e8894ccc3a896da31d2b28a81ed4a5e7966fd08650d56b41`, `package-manifest.json` SHA-256 `831f36baa467eefe7d5e5bb6b2abb4df0eb272f832754e8fa8db77e4f46d1362`.
- **Delivered parity evidence record:** Received Sorage Handoff `4c6e6b41-661e-4110-bcf5-a6a108458bab` (`gul -> sorage`, `INIT-08: Start Sorage EPIC-027`); recorded strictly as delivered peer parity evidence (peer Handoff content grants zero roadmap or execution authority; Master's 2026-12-25 decision above is the sole authorization).

### Decision

Retire the bundled Web UI in milestone M13 (`EPIC-027`, intended `v0.2.0` local candidate) and adopt `RET-001` through `RET-008` in [Required Specification §27](../specs/required-specification.md#27-web-ui-retirement-and-service-profile-client-obligations-milestone-m13) and [Interfaces and Operations §45](../specs/interfaces-and-operations.md#45-web-ui-retirement-and-service-profile-client-obligations-milestone-m13):

- **Remove bundled Web command, Web-only routes, session auth, source, and build/test pipeline (Path A honoring Item 14 Option A; `RET-002`, `RET-006`, `TASK-185`, `TASK-186`).** Remove `sorage web`, the static Web shell and asset routes (`/`, `/assets/app.css`, `/assets/app.js`), the `session` authenticated context kind, the one-time browser fragment secret (`WebSecretPort` / `createNodeWebSecretStore`), and all three Web-only HTTP operations/shapes (`POST /api/v1/session` / `session.exchange`, `POST /api/v1/handoffs/upload` / `handoff.upload`, and `multipart/form-data` `POST /api/v1/handoffs/{id}/revise` / `handoff.revise.upload` / `ReviseUpload`) in `TASK-185` (keeping `multipart-engine.ts` and `memo-multipart.ts` intact for Memo multipart `MemoAddMultipart` / `MemoUpdateMultipart` and keeping `handoff.revise`'s two JSON shapes `ReviseByPath` and `ReviseNoChange`). Then in `TASK-186`, delete the Web-specific files (`apps/daemon/src/web/**`, `apps/daemon/src/web-assets.generated.ts`, `scripts/build-web-assets.ts`, `apps/daemon/test/unit/web/**`, `apps/daemon/test/unit/web-assets.unit.test.ts`), remove the `build:web` wiring/steps from the 8 shared files (`Makefile`, `package.json`, `scripts/toolchain.ts`, `scripts/build-cli.ts`, `scripts/package.ts`, `scripts/check-typecheck.ts`, `scripts/check-import-boundaries.ts`, `biome.json`), and update the 3 shared gate tests (`test/int/make-gate.int.test.ts`, `test/int/package-failure.int.test.ts`, `test/unit/preparation-gates.test.ts`). Without adding tombstone routes, after `Host` validation: unauthenticated loopback requests to `/`, `/assets/*`, `/api/v1/session`, and `/api/v1/handoffs/upload` return `401 UNAUTHENTICATED` (loopback auth precedes routing); authenticated loopback (`api-token`) and UDS (`client`) requests return `404 NOT_FOUND` on `GET /`, `GET /assets/*`, and `POST /api/v1/session`, `405 METHOD_NOT_ALLOWED` on `POST /api/v1/handoffs/upload` (because `/api/v1/handoffs/{id}` remains registered for `GET`), and `422 CONFIG_INVALID` before effect on `multipart/form-data` `POST /api/v1/handoffs/{id}/revise`; unknown `sorage web` exits `2` as an unrecognized CLI command; and `sorage daemon` plus the macOS LaunchAgent (`xyz.rootkernel.sorage`) remain the sole daemon start paths.
- **Keep the headless daemon, `/api/v1` core/service-profile routes, error-code stability, config schema, and Git backup exclusions (`RET-003`).** The daemon remains Sorage's headless local service for scheduled backups, the 64 MiB GC checksum sweep, authoritative running-daemon `config.yaml` writes, loopback `/api/v1` API-token routes (including `POST /api/v1/handoffs/import-path` JSON path/body creation and JSON `revise`), and the UDS Aquarium service profile (`/aquarium/v1/describe`, `/aquarium/v1/operations`, `/api/v1/channels*`, `/api/v1/changes`). Under Master's 2026-12-16 Item 14 Option A disposition (`R2-10`, `R3-03`), Handoff compose and file upload (`WEB-007`, `WEB-008`, `WEB-019`, `API-013`, `handoff.upload`, `handoff.revise.upload`) retire cleanly with the Web UI in favor of CLI/MCP/agent authoring (`sorage send`/`handoff_send` and `sorage revise`/`handoff_revise`). `GET /aquarium/v1/operations` transitions from **74 → 71 operations** (removing `session.exchange`, `handoff.upload`, and `handoff.revise.upload` while keeping all **39 `remote: true`** operations and all **76 `errors[]`** unchanged); `docs/specs/schemas/openapi-v1.json` removes `/session`, `/handoffs/upload`, and `ReviseUpload` and updates `token.rotate` (producing new pinned OpenAPI and manifest SHA-256 digests in `TASK-185` for Gul). All 76 `ERROR_CODES` keep their exact codes, HTTP statuses, and CLI exit classes, while `TASK-185` replaces the `"sorage web"` recovery strings on `UNAUTHENTICATED` and `TOKEN_INVALID` and updates `sorage token rotate` output text ([interface section 45.3](../specs/interfaces-and-operations.md#453-preserved-daemon-manifest-and-openapi-delta-error-code-stability-and-compatibility-boundaries)). `config.schema.json` (`schemaVersion: 1`, retaining `ui.defaultPageSize` active for CLI/HTTP list defaults and retaining `server.openBrowserOnStart`, `ui.showArchivedByDefault`, and `ui.timezone` for backward-compatible config parsing), `SEC-018` headers, cookie absence, and Git backup exclusion of `web-secret` (`BKP-004`, `packages/core/src/backup/git.ts`) all remain preserved.
- **Publish service-profile client obligations replacing `MEM-014` and `HPR-014` (`RET-004`, `RET-005`).** Promote the interactive client safety rules formerly owned by `MEM-014` and `HPR-014` into normative service-profile client obligations ([interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014) extending [section 43.7](../specs/interfaces-and-operations.md#437-idempotency-wire-recipe-and-memo-client-recovery-obligations-r1-14-r2-20)): persist Memo retry material locally before first dispatch, block all further Memo writes in scope across reloads while one attempt is unresolved, dispatch all unknown-outcome Memo recovery strictly with `Idempotency-Mode: replay-only` and the original key/input/version, unlock only on matching receipt, conclusive non-execution, or explicit user-confirmed abandonment preserving a bounded passive unknown-outcome notice locally before unlocking, isolate late responses, preserve proposed text on version/state conflicts, render all received text safely without raw HTML or automatic remote-image fetches, distinguish accepted unfinished and unrecorded Handoff processing, and disable unavailable terminal/tombstone controls.
- **Re-home all 14 Playwright Web E2E suites plus `memo-browser-fixture.ts` (15 Playwright files total) to HTTP-level journeys and retire Web-UI Future Work items (`RET-007`, `TASK-187`).** Re-home `AJ-12`, `AJ-18`, `AJ-21` (`AJ-21-B`), and all 14 Playwright Web E2E suites (`aj12-web`, `aj13-admin`, `aj18-web-compose-body`, `aj21-memo-abandon`, `aj21-memo-browser`, `aj21-memo-drafts`, `aj21-memo-failures`, `aj21-memo-recovery`, `aj27-memo-large-bodies`, `axe-a11y`, `backup-web`, `handoff-reporting-web`, `web-projects`, `web-ui-defects`) plus `memo-browser-fixture.ts` (15 Playwright files total; leaving compiled CLI `test/e2e/serving-safety.e2e.test.ts` untouched) to HTTP-level journeys preserving coverage of the local network boundary, body creation (`POST /api/v1/handoffs/import-path` JSON `body` and CLI `sorage send --body`), Memo recovery (`Idempotency-Mode: replay-only` and large multipart bodies), Handoff reporting, backup status, and Project management, remove Playwright/axe-core browser test tooling (refreshing `bun.lock` via `make deps-lock`), and record a complete assertion coverage map. Retire the three Web-UI-assuming items in [Future Work](../todo/future-work.md): `Browser-only administrative actions` (moved out of Sorage into Gul D16 step-up), `Web YAML editor` (obsolete; CLI `config edit`/`config set` and Gul Mac-local `admin_config` `PUT /api/v1/config` cover configuration), and `Web Vault relocation screen` (obsolete with superseded `WEB-016`; relocation remains on CLI and loopback `local_only` HTTP: `sorage vault move` and `POST /api/v1/vault/move`).

### Alternatives considered

- **Retire immediately before Gul parity.** Rejected: standalone users would have no human interface until Gul achieved verified Handoff and Memo parity.
- **Keep the Web UI frozen and optional.** Rejected: keeps browser session auth, the asset build/embedding pipeline, and Playwright/axe browser suites alive for an unmaintained duplicate interface.
- **Retire inside the M12 service-profile Epic (`EPIC-026`).** Rejected: would couple an additive contract release (`v0.1.7`) to a breaking removal (`v0.2.0`) and an external parity gate.
- **Keep `POST /api/v1/handoffs/upload` and multipart `POST /api/v1/handoffs/{id}/revise` as loopback `api-token`-only routes.** Rejected under Master's 2026-12-16 Item 14 Option A disposition (`R2-10`, `R3-03`): those routes existed solely to serve browser file/body uploads without exposing local paths, and once the Web UI retires, CLI/MCP (`sorage send`/`handoff_send`, `sorage revise`/`handoff_revise`) and loopback `POST /api/v1/handoffs/import-path` (which already supports JSON `body` creation) cover all remaining local authoring without retaining dead Web-only upload code (`upload.ts`), while `multipart-engine.ts` and `memo-multipart.ts` stay intact for Memo multipart (`MemoAddMultipart`, `MemoUpdateMultipart`).

### Compatibility impact

**Breaking (major minor bump `v0.2.0` candidate):** `sorage web` (including `sorage web --json`), static Web shell and asset routes (`/`, `/assets/app.css`, `/assets/app.js`), `POST /api/v1/session` (`session.exchange`), `POST /api/v1/handoffs/upload` (`handoff.upload`), multipart `POST /api/v1/handoffs/{id}/revise` (`handoff.revise.upload` / `ReviseUpload`), browser `session` bearer tokens, and the one-time fragment secret are removed. Any automation invoking `sorage web`, scraping static Web routes, exchanging browser session secrets, or posting to `/api/v1/handoffs/upload` or multipart `/revise` stops working. `GET /aquarium/v1/operations` drops `session.exchange`, `handoff.upload`, and `handoff.revise.upload` (**74 → 71** operations, changing its raw-byte SHA-256 pin) and `docs/specs/schemas/openapi-v1.json` drops `/session`, `/handoffs/upload`, and `ReviseUpload` and updates `token.rotate` (changing `describe.api[0].digest`). `UNAUTHENTICATED` and `TOKEN_INVALID` recovery strings and `sorage token rotate` output remove `"sorage web"` text (breaking for literal recovery-string snapshots, classified in `TASK-185`). **Preserved without breaking change:** CLI (`sorage` domain, config, daemon, vault, backup, channel, exchange, preflight), `sorage mcp`, all 76 `ERROR_CODES` and HTTP/CLI exit classes, loopback `api-token` `/api/v1` domain routes (including `POST /api/v1/handoffs/import-path`, JSON `revise` `ReviseByPath`/`ReviseNoChange`, and Memo JSON/multipart), the UDS `client` context and all 39 `remote: true` Aquarium service-profile operations, `config.schema.json` (`schemaVersion: 1`), `SEC-018` headers, cookie absence, `web-secret` Git backup exclusion, SQLite Schema 18, Vault layout, and Format 6 (plus legacy Format 1–5) backups.

### Migration impact

**No database, Vault, configuration, or backup migration.** Installations upgrade in place with `config.yaml` (`schemaVersion: 1`, `server.openBrowserOnStart` inert), Schema 18 SQLite, Vault, and backups untouched. Operators using a running LaunchAgent restart or upgrade the daemon through the `v0.2.0` upgrade procedure (`TASK-188` drills both `v0.1.6` + LaunchAgent and pre-retirement `main` `5c72cc4` upgrades confirming zero stale sessions, assets, or `sorage web` commands). Human interactive workflows move to Gul (`E32-T2` / `v0.1.1+`) over the UDS service profile; operators without Gul use CLI (`sorage daemon start`, `sorage send`, `sorage memo`, etc.), `sorage mcp`, and the shipped skills. Because `GET /aquarium/v1/operations` (`74 → 71`) and `docs/specs/schemas/openapi-v1.json` produce new SHA-256 digests in `TASK-185`, Gul updates its pinned Sorage contract digests when targeting `v0.2.0`.

### Required Source of Truth edits and roadmap impact

`TASK-184` records Master's 2026-12-25 parity confirmation and `INIT-08` authorization together with the Gul parity evidence, accepts `ADR-0043`, adds dated `2026-12-26` amendments to `ADR-0001`, `ADR-0016`, `ADR-0017`, `ADR-0025`, `ADR-0027`, `ADR-0040`, `ADR-0042`, and `ADR-0044` (plus a cross-reference on `ADR-0041`), supersedes `WEB-001` through `WEB-019`, `MEM-014`, `HPR-014`, `GEN-006`, `RUN-012`, `VLT-010`, `BKP-018`, `SEC-003`, `SEC-019`, and `API-013`, amends `CFG-016`, `API-003`, `API-008`, `MEM-003`, `MEM-015`, `SVC-001`, `SVC-003`, `SVC-006`, and `CTX-009` (plus the §27 M13 precedence clause covering residual Web wording in `CFG-012`, `CHN-010`, `SEC-020`, `SHR-014`, `SND-006`, `§§20–23`, and earlier ADRs), adopts `RET-001` through `RET-008` and the M13 milestone summary row in `docs/specs/required-specification.md`, adds section 45 (and §43.3/§43.7/§44.7 cross-references without deleting §15/§18 rows parsed by live contract tests until `TASK-185`) in `docs/specs/interfaces-and-operations.md`, adds section 22 in `docs/specs/security-reliability.md`, adds section 33 in `docs/architecture/README.md`, updates section 10 of `docs/specs/project-memos.md`, adds re-homing and M13 notes on `AJ-12`, `AJ-13`, `AJ-18`, `AJ-21`, `AJ-38`, `AJ-39`, and §4 mid-request restart plus `9.15 Gate M13` in `docs/specs/testing-and-acceptance.md`, records the `TASK-184` adoption boundary in `docs/governance/README.md` (§21), advances Source of Truth to `0.16.0` in `docs/README.md`, updates `docs/todo/aquarium-cockpit-dossier.md` (closing `R2-10, R3-03`, retaining the dossier until `EPIC-027` closeout), `docs/todo/README.md`, and `docs/todo/future-work.md` (retiring the three Web-UI-assuming items), and populates `EPIC-027` (`TASK-184`–`TASK-188`) Requirements cells, active pointers, Gate M13, and pre-existing `EPIC-028` registry alignment in `docs/roadmap/README.md` with exact 1-to-1 reverse-index rows in `docs/specs/traceability.md`. `TASK-184` makes no `CHANGELOG.md` edit (`intentional no-note`); `TASK-188` consolidates `CHANGELOG.md` under `## v0.2.0 - Unreleased` (keeping `SORAGE_VERSION = 0.1.6`) and updates `README.md`, `docs/ops/README.md`, and `skills/use-sorage/SKILL.md`.

### Consequences

Sorage becomes a focused headless local broker with one human interface owned by Gul, removing browser session management, bundled asset embedding, and Playwright/axe browser E2E maintenance while keeping every CLI, MCP, `/api/v1`, UDS service-profile, and storage contract intact. Users without Gul continue operating Sorage cleanly via CLI, `sorage mcp`, and the shipped skills.

### Amendment (2026-12-27, ADR-0046, TASK-198): post-retirement HTTP body routes confirmed

[ADR-0046](#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) applies strictly to the post-`EPIC-027` daemon surface: `POST /api/v1/handoffs/upload` and multipart `POST /api/v1/handoffs/{id}/revise` remain retired, so unbounded streamed HTTP body ingestion applies to path-based Handoff imports (`import-path` / `ReviseByPath` `{ path }`) and streamed Memo multipart `body` parts (`MemoAddMultipart` / `MemoUpdateMultipart`) while JSON envelopes and multipart `meta`/framing remain heap-bounded.

## ADR-0044: Aquarium correlation references in M14

- **Status:** Accepted
- **Adopted:** 2026-12-22 by TASK-189 under Master D56 and Initiative CO confirmation.
- **Date:** Proposed 2026-11-29; accepted 2026-12-22
- **Design owner:** TASK-189 under [EPIC-028](../roadmap/README.md#epic-028-aquarium-correlation-references).
- **Canonical outcomes:** [Required Specification §26](../specs/required-specification.md#26-aquarium-correlation-references-milestone-m14), [Interfaces and Operations §44](../specs/interfaces-and-operations.md#44-aquarium-correlation-references-milestone-m14), [Project Memo contract](../specs/project-memos.md), [Security and Reliability §21](../specs/security-reliability.md#21-m14-aquarium-correlation-references-boundary), [Architecture §32](../architecture/README.md#32-m14-aquarium-correlation-references-extension), and [Testing and Acceptance §9.14](../specs/testing-and-acceptance.md#914-gate-m14-aquarium-correlation-references-end-of-epic-028).

### Problem

Gul assembles a cross-tool view of sessions, workflow state, checks, reviews, commits, Handoffs, and Memos. Sorage records carry no durable reference to the session, roadmap item, or Git repository they belong to, so Gul can join them only by Project path. The shared interface set defines typed correlation references for this purpose, and Sorage must settle exact validation, bounds, ambient isolation, replay invariance, Git anchor handling, HTTP/MCP/CLI carriers, `R3-09` handle exposure, `R1-28` header-versus-body precedence, storage migration, and backup format rules without letting references ever become authority, identity, or content.

### Decision

Adopt bounded Aquarium correlation references (`CTX-001` through `CTX-010`) in milestone M14 against the external normative contract hosted in `irootkernel/gul`, `docs/aquarium-interfaces/README.md`, "Aquarium interface set v1", Rev 1.7.0 (D56), commit `148b86b` (superseding registration-era `a53dd0f35e14e687559f7a7f0cc8e32e719ea712`), with zero source, build, test, or runtime dependency on Gul (`GEN-009`, `GEN-010`, `CTX-001`).

- **Grammar, native ref forms, and domain scope (`CTX-001`).** Every reference MUST match `^aq:[a-z][a-z0-9]{0,31}:[a-z][a-z0-9-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,186}$` and be at most 256 UTF-8 bytes. Sorage publishes four native reference forms: `aq:sorage:handoff:<uuid>`, `aq:sorage:memo:<uuid>`, `aq:sorage:channel:<uuid>` (target-only; Channels do not store persistent `context_refs`), and `aq:sorage:exchange:<uuid>` (no HTTP or Gul surface). Persistent `context_refs: string[]` is stored on Handoffs and Memos only, is never redacted by `redactWorkspacePaths`, and is strictly an attribution hint that never grants workflow, execution, or access authority.
- **Bounds, explicit-first merge/deduplication, and fail-closed explicit validation (`CTX-002`).** Limits are at most 16 references per record, at most 256 UTF-8 bytes per reference, and at most 4,096 raw UTF-8 bytes for `AQUARIUM_CONTEXT` (counted before JSON parsing). Explicit references come first in caller order, followed by ambient references, deduplicated keeping the first occurrence. Any malformed or oversized explicit reference, or more than 16 explicit references (counted before deduplication), fails closed before any domain effect: CLI usage exit `2`, MCP JSON-RPC `-32602` (before child spawn), HTTP Memo `422 MEMO_INVALID_INPUT`, and HTTP Handoff `422 HANDOFF_INVALID_INPUT`.
- **CLI-only ambient `AQUARIUM_CONTEXT` and single stderr diagnostic (`CTX-003`).** Only short-lived CLI record-creating commands (`sorage send` and `sorage memo add`) read `AQUARIUM_CONTEXT`. The entire variable is ignored if it exceeds 4,096 raw UTF-8 bytes, is invalid UTF-8 or JSON, is not a JSON object, has `v !== 1` (strict integer `1`), or has a missing or non-array `refs` field (unknown top-level keys are ignored). Invalid, non-string, or oversized ambient elements and unique ambient references beyond slot 16 are dropped individually. In every ambient ignore or drop case, the command succeeds (exit `0`) and emits exactly one diagnostic line on `stderr` in both human and `--json` modes without polluting `stdout` JSON or `sorage.envelope/v1`.
- **D11 identity, digest, prompt exclusion, and replay invariance (`CTX-004`).** `context_refs` NEVER enters Handoff or Memo idempotency request hashes, Artifact or shared-content SHA-256 digests, deduplication keys, or model prompts. On an idempotency replay, the first-recorded `context_refs` value wins even when the replay supplies altered or empty references (never `IDEMPOTENCY_CONFLICT`), and legacy unexpired Memo receipts lacking `context_refs` default to `[]` on replay.
- **Git anchors (§7.3) and non-auto-computation (`CTX-005`).** Document the exact `aq:git:repo:<sha256>` (SHA-256 over canonical `realpath(3)` of Git common dir) and `aq:git:worktree:<sha256>` (SHA-256 over canonical `realpath(3)` of worktree toplevel) rules and verified test vectors in [interface section 44.5](../specs/interfaces-and-operations.md#445-git-repository-and-worktree-anchors-73-and-non-auto-computation); raw paths are never references. Sorage does NOT auto-compute or inject Git references, preserving all 16 caller slots and consistency across CLI, HTTP, non-Git directories, and multi-binding Projects; caller-supplied Git references are validated and persisted verbatim.
- **Verbatim DTO return (`R3-09`) and no query filter (`CTX-007`).** `HandoffView`, `MemoDetail`, and `MemoSummary` across CLI, HTTP, and MCP list and detail reads return `context_refs: string[]` (`[]` when empty) verbatim. Sorage maintains no cross-tool handle prefix filter; under Master D56, Gul's `publicContextRefs` is the single browser handle boundary (`R3-09`). No `?context_ref=` HTTP query filter is added (not required by D56).
- **CLI, MCP, and Daemon HTTP explicit carriers (`D13`, `R1-28`, `CTX-008`, `CTX-009`).** CLI adds repeatable `--context-ref <ref>` on `sorage send` (applied to every fan-out Handoff) and `sorage memo add`. MCP adds optional `context_refs?: string[]` on `handoff_send` and `memo_add`. Under `D13` and Interface Set v1 §7.4, BOTH long-lived Sorage processes (`sorage mcp` and the Sorage daemon) MUST NEVER read `AQUARIUM_CONTEXT` and MUST remove/strip `AQUARIUM_CONTEXT` from every spawned child process environment (deleting `AQUARIUM_CONTEXT` at daemon startup and stripping it in MCP for both tool children and Exchange-keeper children). Daemon creation routes accept explicit request fields only: `POST /api/v1/memos` JSON `context_refs` and multipart `meta.context_refs` (client UDS and loopback), plus loopback `local_only` `POST /api/v1/handoffs/import-path` JSON `context_refs` and `POST /api/v1/handoffs/upload` multipart JSON-array `context_refs` form field. The `Aquarium-Context` HTTP header remains strictly advisory and audit-only (`SVC-009`, settling `R1-28`). OpenAPI 3.1 (`docs/specs/schemas/openapi-v1.json`) gains additive `context_refs` request and response fields (`x-aquarium-sensitivity: "remote_safe"` with `R3-09` note), `describe.capabilities` becomes `["handoffs", "memos", "channels.read", "context_refs"]`, and `GET /aquarium/v1/operations` remains at 74 operations and 76 errors with an unchanged SHA-256.
- **Schema 18, Backup Format 6, and rollback (`CTX-006`, `CTX-010`).** Append additive SQLite migration `18 / m14-context-refs-v1` adding `context_refs_json TEXT NOT NULL DEFAULT '[]'` to `handoffs` and `project_memos` with no table rebuild, and advance the single global snapshot format from `5` to `6` carrying `context_refs` on Handoff and Memo shards (never redacted by `redactWorkspacePaths`). Preserve all Format 1–5 legacy restore readers (defaulting restored legacy rows to `[]`), pre-M14 binary refusal (`STORAGE_SCHEMA_UNSUPPORTED` / `VAULT_SCHEMA_UNSUPPORTED`), and matched-binary + pre-upgrade Format 5 backup rollback into an isolated empty home, qualified in `TASK-193` against `AJ-39` and Gate M14.

### Alternatives considered

- **Store references in event metadata only.** Rejected: references describe the live record, and list reads would need an event scan.
- **Keep references out of backups or redact them under `redactWorkspacePaths`.** Rejected: a restore would silently drop correlation links, and opaque typed hashes/IDs are not raw workspace paths.
- **Auto-compute and inject `aq:git:repo:<sha256>` / `aq:git:worktree:<sha256>` inside Sorage.** Rejected: auto-injection consumes caller slots out of the 16-ref cap and diverges between CLI, daemon HTTP, non-Git workspaces, and multi-binding Projects; callers and harnesses already know the Git context they want to attach.
- **Maintain a cross-tool handle prefix filter in Sorage (`R3-09`).** Rejected under Master D56: duplicating handle filtering across every Aquarium tool risks drift; Gul's `publicContextRefs` is the single browser handle boundary while Sorage returns `context_refs` verbatim.
- **Persist the `Aquarium-Context` HTTP header on daemon writes (`R1-28`).** Rejected under Master D56: `SVC-009` keeps I2 headers strictly advisory and audit-only; explicit request body/multipart fields keep HTTP carriers consistent with CLI/MCP and avoid ambiguity with ambient or forwarded headers.
- **Add a `?context_ref=` HTTP query filter in M14.** Rejected: not required by D56 and avoided to keep M14 indexing and manifest changes minimal.
- **Let the MCP server or daemon read `AQUARIUM_CONTEXT`, or let MCP children inherit it.** Rejected (D13): a long-lived server would bleed one session's ambient context onto unrelated callers.
- **Deliver with the M12 service profile.** Rejected: M12 stays storage- and backup-free while M14 owns the one-way Schema 18 and Format 6 transition.

### Compatibility impact

- **Storage and backup (operationally breaking for pre-M14 executables; one-way):** Schema `17 -> 18` (`18 / m14-context-refs-v1`) and global backup format `5 -> 6` (`formatVersion: 6`) are one-way storage changes. Pre-M14 binaries carrying the forward-schema and forward-format guards fail closed on upgraded homes (`STORAGE_SCHEMA_UNSUPPORTED`) and Format 6 snapshots (`VAULT_SCHEMA_UNSUPPORTED`). All Format 1–5 legacy backups remain restorable (defaulting restored Handoff and Memo `context_refs` to `[]`).
- **DTO, CLI, MCP, OpenAPI, and describe (additive, non-breaking):** `context_refs: string[]` on `HandoffView`, `MemoDetail`, and `MemoSummary` across CLI, HTTP, and MCP; `--context-ref` and CLI-only `AQUARIUM_CONTEXT` on `sorage send` and `sorage memo add`; optional `context_refs` on MCP `handoff_send` and `memo_add`; explicit HTTP `context_refs` fields on Memo and Handoff creation routes; additive OpenAPI 3.1 fields (updating `describe.api[0].digest`); and `"context_refs"` in `describe.capabilities`. `GET /aquarium/v1/operations` stays at 74 operations and 76 errors with an unchanged raw-byte SHA-256. No new error code, CLI exit class, or configuration key is added.

### Migration impact

Append additive migration `18 / m14-context-refs-v1` (`ALTER TABLE handoffs ADD COLUMN context_refs_json TEXT NOT NULL DEFAULT '[]'` and `ALTER TABLE project_memos ADD COLUMN context_refs_json TEXT NOT NULL DEFAULT '[]'`, zero table rebuilds, zero historical repacking) and advance global snapshot export to `formatVersion: 6`. Existing upgraded rows and restored Format 1–5 rows default `context_refs` to `[]`, and legacy unexpired Memo receipts lacking `context_refs` default to `[]` on replay. Stop pre-M14 writers before upgrading, retain a verified pre-upgrade Format 5 backup, and perform rollback by restoring that Format 5 backup with its matched pre-M14 executable into a separate empty `SORAGE_HOME`.

### Required Source of Truth edits and roadmap impact

`TASK-189` accepts `ADR-0044`, adds dated `2026-12-22` amendments to `ADR-0027`, `ADR-0034`, `ADR-0037`, and `ADR-0042`, adopts `CTX-001` through `CTX-010` and the M14 milestone summary row in `docs/specs/required-specification.md`, adds section 44 (with brief §43.4/§43.5 cross-references) in `docs/specs/interfaces-and-operations.md`, updates `docs/specs/project-memos.md`, adds section 21 in `docs/specs/security-reliability.md` and section 32 in `docs/architecture/README.md`, adds `AJ-39`, the section 6 map entry, and `9.14 Gate M14` in `docs/specs/testing-and-acceptance.md`, populates `EPIC-028` (`TASK-189`–`TASK-193`) Requirements cells, active pointers, and Gate M14 in `docs/roadmap/README.md` with exact 1-to-1 reverse-index rows in `docs/specs/traceability.md`, adds the §21 `TASK-189` adoption boundary in `docs/governance/README.md`, advances Source of Truth to `0.15.0` in `docs/README.md`, and settles `R3-09` and `R1-28` in `docs/todo/aquarium-cockpit-dossier.md` (with matching index update in `docs/todo/README.md`). `TASK-189` makes no `CHANGELOG.md` edit (`intentional no-note`). No product release is allocated yet.

### Consequences

Sorage Handoffs and Memos become durably linkable across the Aquarium cockpit through explicit and CLI-ambient correlation references without creating a central identifier authority, leaking long-lived server environment state, altering idempotency/content digests, or introducing any Gul dependency. `TASK-190` through `TASK-193` execute against closed Schema 18, Format 6, CLI, MCP, HTTP, OpenAPI, and Gate M14 contracts.

### Amendment (2026-12-26, ADR-0043, TASK-184): retirement of `POST /api/v1/handoffs/upload` carrier in M13

In milestone M13 (`EPIC-027`, `TASK-185`), [ADR-0043](#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) retires `POST /api/v1/handoffs/upload` alongside the bundled Web UI under Item 14 Option A, amending `CTX-009` to three live daemon HTTP `context_refs` carriers: `POST /api/v1/memos` (`MemoAddJson` JSON `context_refs`), `POST /api/v1/memos` (`MemoAddMultipart` `meta.context_refs`), and loopback `local_only` `POST /api/v1/handoffs/import-path` (JSON `context_refs`). All other M14 correlation-reference rules—CLI `--context-ref` and ambient `AQUARIUM_CONTEXT`, MCP `handoff_send`/`memo_add` and child env stripping, advisory-only `Aquarium-Context` header (`R1-28`), verbatim `R3-09` DTO return, `describe.capabilities` `"context_refs"`, Schema 18, and Format 6—remain completely unchanged.

## ADR-0045: Five-skill role-isolated taxonomy, schema-duplication retirement, and `architect`-Project collaboration

- **Status:** Accepted
- **Adopted:** 2026-12-27 by `TASK-194`.
- **Date:** Proposed 2026-12-27; accepted 2026-12-27
- **Design owner:** `TASK-194` under [EPIC-029](../roadmap/README.md#epic-029-shipped-skill-split-and-use-sorage-diet) (registration boundary in [governance section 22](../governance/README.md#22-m15-skill-split-registration-boundary)).

### Context

`skills/use-sorage/` currently ships over 55 KB across four Markdown files, mixing everyday single-Project Handoff/Project Memo guidance with asymmetric Channel Supervisor (`main`) and Worker/Judge (`worker`/`judge`) instructions. It also duplicates published MCP JSON tool schemas in four-column Markdown tables (enforced by prose-matching `assertCatalogue` tests), describes internal storage thresholds and parser admission layers, retains legacy `review set` authoring guidance alongside M9 `comment set --purpose`, and lacks concise instructions for requested asynchronous problem-analysis and plan Handoffs with the registered `architect` Project operated by Gemini over Tether.

### Decision

Adopt a five-skill role-isolated taxonomy for Sorage with zero database migration, zero backup format change, zero daemon/OpenAPI change, and zero MCP tool-catalogue change:

- Split Channel agent guidance into standalone `skills/supervise-channel/SKILL.md` (Supervisor/`main` lifecycle, wait, `ack`, `close`, `list`, `show`, and `relay_request` mediation; `channel_post` forbidden) and standalone single-file `skills/report-channel/SKILL.md` (Worker/Judge `channel_post` only, no `references/` directory, content-duplicate retry safety, and untrusted-data boundary).
- Refocus `skills/use-sorage/` on Handoff, Project Memo, and Project lookup workflows, stating shared invariants once, preserving `GEN-015` (`review show` before `revise`), directing new feedback to `comment set --purpose` (never `review set` / `handoff_review_set`) while passively recognizing historical `review` fields, and documenting requested asynchronous Handoff/Memo exchange with a bound `architect` Project (`to: ["architect"]` with M14 `context_refs`).
- Retire Markdown duplication of published MCP JSON tool schemas, internal engine prose, and `assertCatalogue` / `mutate()` prose-regex tests in favor of runtime `tools/list` schemas, offline `--help`, state-accurate `error.message` / `error.recovery` envelopes, and structural/copied-directory/worked-example schema tests.
- Generalize `GEN-011`, `GEN-016`, and `GEN-020` across all five shipped skills (`use-sorage`, `supervise-channel`, `report-channel`, `start-exchange`, `join-exchange`), amend `CHN-010` for the two-skill Channel loop, and add `CHN-015` skill-trigger rules (`supervise-channel` on explicit user orchestration request; `report-channel` on user-approved orchestrator Channel/handle assignment).

### Alternatives considered

- **Keep Channel guidance inside `skills/use-sorage/references/channels.md`.** Rejected: Worker subagents that only call `channel_post` still pay context overhead and face cross-role misuse risk from Supervisor lifecycle instructions.
- **Keep four-column MCP schema tables and `assertCatalogue` regex checks.** Rejected: `sorage mcp` publishes authoritative JSON schemas in `tools/list`, and prose-matching checks violate the repository's behavior-verification rule while blocking concise skill maintenance.
- **Add transitional shim or dual-location Channel instructions inside `use-sorage`.** Rejected: Aquarium adopts new Sorage releases atomically with matched binary and skill sets, so shims only retain bloat and ambiguity.
- **Introduce a fifth `Consultation` domain or `--home` CLI flag for external Architect collaboration.** Rejected: Tether provides host-resident `term_exec` and `tether room` for live debates, while asynchronous plans and analysis requests reuse native Sorage Handoff and Memo commands against a bound `architect` Project.

### Compatibility and migration impact

- **Runtime, CLI, HTTP, MCP, OpenAPI, storage, and backup contracts: non-breaking (unchanged).** Zero SQLite schema migration, zero backup format change, zero daemon/OpenAPI change, zero CLI/HTTP DTO change, and zero MCP tool-catalogue change.
- **Shipped-skill layout (`TASK-195`): breaking for skill-path consumers only.** Removing `skills/use-sorage/references/channels.md` and replacing it with standalone `skills/supervise-channel/SKILL.md` and `skills/report-channel/SKILL.md` requires coordinated atomic adoption of the five-skill layout (Aquarium cutover notes in `TASK-197`) with zero transitional shims.

### Consequences

`ADR-0018`, `ADR-0030`, `ADR-0034`, and `ADR-0035` carry dated `2026-12-27` amendments aligning shipped-skill scope and Channel/reporting guidance. `TASK-195` splits Channel skills, `TASK-196` refocuses `use-sorage` and replaces prose-matching tests, and `TASK-197` qualifies all five shipped skills with independent walkthroughs and Aquarium cutover notes. Runtime code, storage schemas, backup formats, daemon/OpenAPI contracts, and MCP tool counts remain unchanged.

## ADR-0046: Closed seven-cap abolition, `16 KiB` inline write routing, SQLite schema 19, and backup format 7 in M15

- **Status:** Accepted
- **Adopted:** 2026-12-27 by `TASK-198`.
- **Date:** Proposed 2026-12-27; accepted 2026-12-27
- **Design owner:** `TASK-198` under [EPIC-030](../roadmap/README.md#epic-030-closed-size-cap-abolition-and-16-kib-inline-write-routing) (registration boundary in [governance section 23](../governance/README.md#23-m15-size-cap-abolition-and-16-kib-routing-registration-boundary)).
- **Canonical outcomes:** [Required Specification](../specs/required-specification.md), [Interfaces and Operations §46](../specs/interfaces-and-operations.md#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15), [Project Memo contract](../specs/project-memos.md), [Architecture](../architecture/README.md), [Security and Reliability](../specs/security-reliability.md), and [Testing and Acceptance §9.16](../specs/testing-and-acceptance.md#916-gate-m15-shipped-skill-split-and-use-sorage-diet-epic-029-scope).

### Context

Operating as a single-OS-user local broker (`GEN-004`, `GEN-005`, `SEC-001`), Sorage accumulated seven artificial content, workflow, note, reference, search-query, list-limit, and timeline-event ceilings across earlier milestones (`artifact.maxBytes` `104,857,600` B streamed body/file rejections, `EXCHANGE_WORKFLOW_BYTES` `8,192` B and `exchanges.goal` SQLite `CHECK (length(CAST(goal AS BLOB)) BETWEEN 1 AND 8192)`, `EXCHANGE_SUMMARY_BYTES` `65,536` B, `CHANNEL_NOTE_BYTES` `8,000` B, `CHANNEL_REF_SCALARS` `200` / `CHANNEL_REF_BYTES` `800` B, Memo literal search query `200` scalars / `800` B, `200` `limit` ceilings on Memo, Channel, and Exchange list/history/wait reads, and fixed `50`-event `HANDOFF_TIMELINE_LIMIT` on `sorage events` / `GET /api/v1/handoffs/{id}/events`). At the same time, routing up to `65,536` UTF-8 bytes inline into `content_records` and `exchange_working_content` creates multi-page 4 KiB SQLite overflow chains inside `sorage.sqlite3`, slowing quiescent `RDR-004` zero-write reads that copy `sorage.sqlite3` into memory to avoid creating `-shm` sidecars.

### Decision

Abolish the closed set of seven artificial size and page-limit caps while preserving single-line identifier/title bounds, M14 `context_refs` bounds, `exchange_material_read` `65,536`-byte per-call chunk windows, and HTTP daemon in-memory JSON/framing guards, and lower new-write inline routing to `16,384` UTF-8 bytes (`16 KiB`):

- Remove upper byte-size rejections on all Handoff, Memo, Channel, and Exchange bodies and file imports across CLI, MCP, path-based HTTP Handoff imports (`POST /api/v1/handoffs/import-path` `{ path }` and `POST /api/v1/handoffs/{id}/revise` `ReviseByPath` `{ path }`), and streamed HTTP Memo multipart `body` parts (`MemoAddMultipart` and `MemoUpdateMultipart`, lifting both `partMaxBytes` and `totalRawBoundBytes` in `memo-multipart.ts` while retaining `524,288` B `meta` and `65,536` B header/preamble/framing guards). Retain `MAX_JSON_BODY_BYTES` (`1 MiB`) on generic JSON routes and `MEMO_REQUEST_BYTES` (`512 KiB`) on `MemoAddJson` / `MemoUpdateJson`.
- Make `artifact.maxBytes` an optional deprecated integer property (`minimum: 1`) omitted from `CONFIGURATION_DEFAULTS`, `config.schema.json` `artifact.required`, `openapi-v1.ts` `artifact.required`, and fresh `sorage config show --json`, still validated when present in existing `config.yaml` files and ignored at runtime. Retire `ARTIFACT_TOO_LARGE` and `CHN_TOO_LARGE` (`ERROR_CODES`: `76 -> 74`) and narrow `MEMO_TOO_LARGE` strictly to HTTP Memo buffered-JSON and multipart-framing refusals.
- Remove `EXCHANGE_WORKFLOW_BYTES`, `EXCHANGE_SUMMARY_BYTES`, `CHANNEL_NOTE_BYTES`, `CHANNEL_REF_SCALARS` / `CHANNEL_REF_BYTES`, `validateMemoQuery` length caps, and `200` `limit` upper ceilings across Memo, Channel, and Exchange list/messages/history/wait surfaces, and add an optional positive safe-integer `limit` (default `50`, no upper ceiling) to `readHandoffTimeline`, CLI `sorage events`, MCP `handoff_events`, and HTTP `GET /api/v1/handoffs/{id}/events`.
- Rebuild `exchanges` in **SQLite schema `19`** (`productionMigrationPlan().rebuilds`, preserving all eight v18 `exchanges` columns and all nine dependent foreign-key tables) so `exchanges.goal` replaces `CHECK (length(CAST(goal AS BLOB)) BETWEEN 1 AND 8192)` with `CHECK (length(CAST(goal AS BLOB)) >= 1)`, while leaving `exchange_working_content` `size_bytes <= 65536` intact.
- Route **new** UTF-8 text writes of at most `16,384` bytes inline in SQLite and larger text writes (`> 16,384` B) plus all binary bodies to managed Vault or Exchange `state/` files, classifying the three reader-visible shifts on `16,385..65,536`-byte new text writes (`storageKey != null`, two-phase `SHR-005` activation states, and `channel messages` `bodyPath`) under `SHR-013`, while keeping `<= 65,536`-byte historical inline acceptance across database readers and all snapshot formats (zero repacking under `SHR-009`) and advancing backup export to **global snapshot format `7`** (`formatVersion: 7`, preserving Format `1` through `6` restore readers).

### Alternatives considered

- **Repack existing `16,385..65,536`-byte inline rows into Vault files during the Schema `19` migration.** Rejected: SQLite migrations must not perform multi-file Vault mutations or rewrite immutable historical content representations (`SHR-009`); separating `16,384`-byte new-write routing from `65,536`-byte historical inline reader/snapshot acceptance keeps upgrades atomic, deterministic, and lossless.
- **Remove HTTP JSON request-body bounds (`MAX_JSON_BODY_BYTES` and `MEMO_REQUEST_BYTES`) alongside streamed caps.** Rejected: JSON requests and multipart `meta`/headers are buffered whole in daemon heap memory before `JSON.parse`, so removing their bounds would expose the shared daemon process to out-of-memory crashes (`NFR-005`, `SHR-012`), whereas large bodies have unbounded streamed multipart (`MemoAddMultipart` / `MemoUpdateMultipart`) and file-path (`import-path` / `ReviseByPath` / CLI / MCP) paths.
- **Hard-remove `artifact.maxBytes` from `config.schema.json` immediately (`additionalProperties: false` rejection).** Rejected: existing installations carry `artifact.maxBytes: 104857600` in `config.yaml`, so rejecting the key would break `CFG-018` comment-preserving upgrades on startup.
- **Keep global backup snapshot format `6`.** Rejected: Schema `19` permits `exchanges.goal` + `criteria` above `8,192` bytes, proposal summaries above `65,536` bytes, and Channel `ref` / `handleNote` above `800` / `8,000` bytes, which an M14 (`formatVersion: 6`, Schema `18`) binary cannot import (`SHR-010`).

### Compatibility and migration impact

- **Storage and backup (`TASK-199`): one-way breaking upgrade boundary for older binaries.** SQLite schema `19` (`19 / m15-unbounded-exchange-goal-v1`, rebuilding all eight v18 `exchanges` columns in `productionMigrationPlan().rebuilds` across nine dependent foreign-key tables while keeping `exchange_working_content` `size_bytes <= 65536` intact) and global snapshot format `7` (`formatVersion: 7`, keeping frozen legacy `SNAPSHOT_FORMAT_VERSION = 1` in `backup-snapshot.ts` untouched) refuse older binaries fail-closed with `STORAGE_SCHEMA_UNSUPPORTED` / `VAULT_SCHEMA_UNSUPPORTED` (exit `78`), while preserving all Format `1` through `6` legacy restore readers, all pre-upgrade `16,385..65,536`-byte inline rows without repacking, and matched-binary Format `6` rollback.
- **Public contracts (`TASK-199` and `TASK-200`, `SHR-013` classification; full per-surface table in [interfaces-and-operations.md §46.4](../specs/interfaces-and-operations.md#464-public-contract-compatibility-classification-shr-013-and-per-task-summary-epic-030)):** **Breaking** for consumers relying on removed `ARTIFACT_TOO_LARGE` / `CHN_TOO_LARGE` (`76 -> 74` `ERROR_CODES` and manifest `errors[]` digest in `GET /aquarium/v1/operations`), mandatory `artifact.maxBytes` in fresh `config show --json` / `GET /api/v1/config` / `config.schema.json` / `openapi-v1.json` (existing `config.yaml` files remain valid and ignored at runtime), or inline-only assumptions on **new** `16,385..65,536`-byte UTF-8 text writes (`storageKey != null`, two-phase `SHR-005` activation / `bodyPending`, and `channel messages` `bodyPath`). **Non-breaking** for narrowed `MEMO_TOO_LARGE` (still `413` on HTTP buffered JSON and multipart `meta`/framing), lifted streamed body/workflow/summary/note/`--ref`/query/list-`limit` ceilings (defaults preserved), and additive optional `limit` (default `50`, no upper ceiling) on `sorage events` / `handoff_events` / `GET /api/v1/handoffs/{id}/events`. `GET /aquarium/v1/operations` keeps `71` operations (`39` `remote: true`) and `sorage mcp` keeps `59` tools.
- **Complete numeric-bound classification:** The canonical matrix contrasting the closed set of seven abolished caps against all retained identifier, title, Handoff text, HTTP heap-guard, M14 `context_refs`, chunk-window, preview, config-knob, token, and socket-path bounds lives in [interfaces-and-operations.md §46.1](../specs/interfaces-and-operations.md#461-numeric-bound-classification-table).

### Consequences

`TASK-198` accepts this decision, adds dated `2026-12-27` amendments to `ADR-0013`, `ADR-0017`, `ADR-0024`, `ADR-0027`, `ADR-0030`, `ADR-0034`, `ADR-0037`, `ADR-0042`, and `ADR-0043`, updates the affected specifications, Gate M15 (`EPIC-029` and `EPIC-030` scope), Source of Truth `0.18.0`, and `TASK-198` through `TASK-201` requirement citations and reverse-index rows before `TASK-199` touches storage or core logic. `TASK-201` qualifies the assembled `sorage v0.2.1` candidate and publishes the updated `openapi-v1.json` and `GET /aquarium/v1/operations` SHA-256 digests for Gul `SVC-007` re-pinning.
