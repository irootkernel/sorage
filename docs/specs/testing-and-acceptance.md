# Testing and Acceptance

## 1. Tooling

The toolchain is normative, fixed by ADR-0016 in [../architecture-decision-records/README.md](../architecture-decision-records/README.md) and by NFR-016 and NFR-017 in [required-specification.md](required-specification.md); a test that cannot run under it is not a valid test.

| Layer | Tool | Milestone |
|---|---|---|
| Unit, integration, contract | Vitest executed through Bun | M1 |
| Command-line and local HTTP/UDS daemon end to end | The compiled `sorage` binary driven from Vitest over CLI, loopback TCP, and owner-only UDS (Playwright and `axe-core` retired in M13 under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and `RET-007`) | M1 (HTTP/UDS re-homing in M13) |

`make` provides at least these targets, and `make test` is the single verification gate (NFR-016):

| Target | Contents |
|---|---|
| `test-prepare` | Frozen dependency installation, automatic formatting with Biome, read-only OpenAPI drift verification (`bun run build:openapi -- --check`), lint and the real import/dependency-boundary and runtime cycle (`check:cycles`) checks (NFR-014), TypeScript strict typecheck (NFR-001), the assertion that the running Bun matches `.bun-version` (NFR-017), and the product-version consistency check across the runtime source, workspace manifests, and internal dependency declarations (NFR-003, NFR-012) |
| `test-unit` | Pure domain and application tests with no filesystem and no database |
| `test-int` | Build a current `dist/sorage`, then run SQLite, filesystem, config, Git, and platform adapters against temporary fixtures, including a run against a clean temporary `SORAGE_HOME` with no ecosystem tool installed (GEN-010) |
| `test-contract` | CLI JSON envelopes, HTTP DTOs, error bodies, exit-code categories, the symbolic-error to HTTP-status matrix (API-011), pagination cursors, the `doctor` catalog (INIT-017), and the config schema |
| `test-e2e` | Build a current `dist/sorage`, then run all ordinary compiled CLI and HTTP/UDS daemon journeys (with browser tooling retired in M13 under `ADR-0043` / `RET-007`); excludes only release-specific AJ-16 and performs no signing or reproducibility builds |
| `test-release` | Run `package`, then AJ-16 against the exact signed versioned candidate and matching metadata; missing or mismatched artifacts fail rather than skip |
| `test` | Serial preparation, unit, package once, integration, contract, ordinary E2E, then release AJ-16, even under `make -j`; raw test stages reuse the signed candidate without intermediate builds, and a failed stage stops the gate |
| `build` | Run `bun build --compile` to produce `dist/sorage` (no Web-asset embedding under `ADR-0043` / `RET-006`) |
| `package` | Perform reproducible double compilation and produce the signed source-install binary plus the versioned `darwin-arm64` release candidate, checksum, and manifest (no Web-asset embedding under `ADR-0043` / `RET-006`) |

The raw `bun run test:int`, `bun run test:e2e` and `bun run test:release` scripts run their selected suites without preparation. Prepare current-source outputs first: `make build` for focused integration or ordinary E2E, and `make package` for release qualification. The release script selects only AJ-16 and fails if no tests match; its candidate, signed digest, checksum and manifest must agree. A normal build deliberately withdraws release metadata, so do not run it between packaging and release qualification. Packaging compares two independent unsigned compilations with the same basename before signing; it removes its unique temporary reproducibility output and any owned staged/candidate files on failure. Successful `make package` retains the final distribution outputs.

Verification runs locally on the developer's macOS machine through `make test`. The [project toolchain guide](../implementation-tips/toolchains.md) defines managed Bun and development Node selection, compiler locking, setup and explicit upgrades. Every supported entry selects its required managed runtime, and direct build/package scripts reject another Bun before changing outputs. Missing or mismatched versions fail without system fallback. `test-prepare` installs frozen dependencies and verifies synchronized metadata and the local compiler before tests. This repository uses no hosted continuous-integration service.

### 1.1 Pre-release simplification registration

[EPIC-020](../roadmap/README.md#epic-020-pre-release-simplification) includes the bounded cleanup in shared v0.1.3 under ADR-0033's 2026-10-28 amendment. TASK-135 adopted the scoped-verification policy in [ADR-0036](../architecture-decision-records/README.md#adr-0036-pre-release-simplification-and-proportionate-verification), and ADR-0033 separately authorized its bounded documentation-only gate. The obsolete scaffolding/assertions are removed, Handoff factories reuse their command-local database, and [the target table](#1-tooling) defines current standalone integration, ordinary E2E and release preparation. [Governance section 18.1](../governance/README.md#181-proportionate-verification-and-review) owns focused gates, still-applicable evidence reuse and invalidation. Focused results remain partial; they never replace or claim a passing release gate.

The implementation retains make test as the complete aggregate, including frozen dependencies, the pinned runtime, all existing layers and AJ-16 against the signed candidate. Independent double-build reproducibility, signature/checksum/manifest verification, native-runtime coverage and failure propagation remain. No new journey, model campaign or fixed test-count condition is introduced. Relevant checks include native/compiled evidence for guarantees the test aliases cannot establish. The complete gate qualifies the final integrated candidate; the same result may serve Task/Epic/readiness consumers while its inputs remain applicable. A prose-only closeout needs document checks, while a later implementation/build/dependency change requires affected reruns and a repeated complete gate when integrated evidence is invalidated. Earlier gate records remain historical. Transaction safety uses actual synchronous typed paths, behavior tests and review; the obsolete literal UnitOfWork scanner and its exclusive tests are removed.

## 2. `testkit` contract

`testkit` ships inside the `adapters` package and is never imported by `core`; the import-boundary check protects the core dependency direction (NFR-014). Reuse fixture helpers for isolated infrastructure where applicable. The scanner does not prove that all test infrastructure is constructed in `testkit`; fixture safety and cleanup also require tests and review.

| Fixture | Contract |
|---|---|
| Temporary home | Creates a throwaway directory, exports it as `SORAGE_HOME`, and removes it afterwards, so no test can touch the developer's `~/.sorage` (INIT-015) |
| Temporary Vault | A Vault directory with a valid marker, `.gitattributes`, `.gitignore`, `artifacts/`, `snapshots/`, and `staging/`, or deliberately without one of them for negative cases |
| Temporary database | A migrated SQLite database in the temporary home, with WAL, foreign keys, and `busy_timeout` configured exactly as production |
| Git remote fixture | A bare repository plus a second clone, so a real non-fast-forward can be produced by committing in the second clone and pushing before the Vault does; no mock stands in for Git's own refusal |
| Fake `Clock` | A controllable clock with absolute set, advance, and timezone selection, enough to drive the 60-second scheduler tick across a DST transition and across a simulated sleep gap |
| Fake `IdGenerator` | Deterministic UUIDs, so snapshots and Vault paths are stable across runs |
| Fault-injection filesystem adapter | Wraps the real adapter and fails, or exits the process, at a named crash point `CP-1` through `CP-7` matching section 4, plus `disk-full` and `read-only` modes |
| Fault-injection Git adapter | Injects non-fast-forward, credential prompt, index conflict, and timeout without contacting any network |
| Seed generator | Produces 10,000 Handoffs, 1,000 Projects and Workspaces combined, and a 1,000-item inbox with deterministic ids and timestamps |
| Durability probe | A conformance test that the filesystem adapter's `fsync` reaches `F_FULLFSYNC` semantics on macOS, because Bun does not use libuv and the durability order of VLT-022 depends on it |
| Migration fixture | A captured database at the first released schema, kept in the repository from the migration's own task onward, so every later migration is exercised against real prior bytes (NFR-009) |

Every fixture is created per test and removed afterwards; a test that leaves a lockfile, a daemon, or a LaunchAgent behind is itself a defect.

## 3. Test layers

### 3.1 Unit

Review state machine over every state, operation, actor, and orthogonal field, including `declined`, `withdrawn`, Note withdrawal, and the bounded no-change resolution with `NO_CHANGE_LIMIT` on the second consecutive attempt.

Next-actor derivation, permission-matrix decisions, Revision and Row Version rules including that reads and `fetch` never increment (HND-025), slug and path validation, config validation with declared defaults, error mapping, snapshot determinism and redaction, and scheduler due-time calculation including the DST rules of BKP-026.

### 3.2 Integration

SQLite repositories, migrations against the captured fixture, transaction rollback, and the Row Version compare-and-set losing exactly once under two writers.

The filesystem Artifact store with the full intent-log protocol: intent commit, execution, completion commit, idempotent drain, `ARTIFACT_MATERIALIZING` reads, garbage collection after the drain with the `gc.graceHours` window, and the rule that no path matching a `storageKey` or a pending intent is ever removed.

Cross-process locks with `O_EXCL`, including a stale `config.lock` older than 30 seconds, a `daemon.lock` with a dead pid, and `SERVICE_PAUSED` from a second process while `vault-move.lock` is held (RUN-014).

Idempotency replay and `IDEMPOTENCY_CONFLICT`, atomic config writes with comment preservation (CFG-018) and content-hash ETag conflict (CFG-019), worktree resolution through `git rev-parse --git-common-dir` against a real worktree, nested and longest-prefix binding resolution, the `SENDER_IDENTITY_DOWNGRADE` guard, the local HTTP API, Git operations in temporary repositories, and the macOS platform adapter where a test account permits it.

### 3.3 Contract

CLI JSON envelopes and the `doctor` catalog as golden snapshots, HTTP DTOs, error bodies with symbolic code and recovery, exit-code categories, the published symbolic-error to HTTP-status matrix (API-011), ETag and Row Version conflict shapes, pagination cursors including `CURSOR_INVALID` for a cursor that does not match its filters, and `schemas/config.schema.json` against `examples/config.example.yaml`.

### 3.4 End to end

Complete journeys through the compiled binary from M1, and over authenticated loopback HTTP and owner-only UDS against the compiled daemon from M2 (re-homed from browser Playwright suites to pure HTTP/UDS/CLI journeys in M13 under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and `RET-007`, with every retired assertion accounted for in [the M13 E2E coverage map](../implementation-tips/m13-e2e-coverage-map.md)), including the Host allowlist, bearer and transport-bound authentication, security headers, and the absence of any cookie.

### 3.5 Failure injection

Section 4 is the required matrix; every row is a test, and each one restarts the process, drains, and then asserts the invariant rather than asserting an internal state mid-flight.

## 4. Crash-point and failure matrix

| Case | Injection | Invariant after restart, drain, and garbage collection |
|---|---|---|
| `CP-1` | Crash after staging, before the intent commit | No Handoff, Artifact, or intent row exists; the staged file is swept from `staging/` after its age threshold; a retry with the same idempotency key succeeds and creates exactly one Handoff |
| `CP-2` | Crash after the intent commit, before the rename | Rows exist with `materialized = 0`; a read returns `ARTIFACT_MATERIALIZING` before the drain and the real Artifact after it; the SHA-256 matches the source |
| `CP-3` | Crash after the rename, before `fsync` of the parent directory | Either outcome of the rename is repaired from filesystem state; the Artifact is materialized and its checksum matches, or the Handoff is integrity-failed with `ARTIFACT_INTEGRITY_FAILED` and no file was fabricated |
| `CP-4` | Crash after `fsync`, before the completion commit | The drain sets `materialized = 1`, deletes the intents, and appends `ARTIFACT_ACTIVATED` exactly once; a second drain changes nothing |
| `CP-5` | Crash during a fan-out, between two renames | Every Handoff of the Dispatch Group exists, the group is complete, and after the drain all N Artifacts are materialized with independent `storageKey` paths |
| `CP-6` | Crash after the delete commit, before the unlink | The tombstone is authoritative with `currentArtifactId` null and no Review Note; the drain unlinks the file and appends `ARTIFACT_UNLINKED` |
| `CP-7` | Kill in the middle of a drain, then kill again during the retry | The drain is repeatable; `attempts` increases, ordering stays `createdAt`, and no intent is executed destructively twice |
| Disk full | `disk-full` mode during staging and during the rename | The operation fails with a recoverable error, no partial Artifact is ever marked materialized, and no committed Handoff is left without a repair path |
| Read-only Vault | `read-only` mode for the whole Vault | Mutations fail with recovery guidance, reads and `doctor` still work, and `vault.writable` reports blocking |
| Daemon restart mid-request, M2 | Stop the daemon while a multipart upload (from M13 `TASK-185`: Memo multipart or `POST /api/v1/handoffs/import-path`) is in flight | The client sees a transport failure, the drain leaves no half-created record, and a retry with the same `Idempotency-Key` produces exactly one record |
| Concurrent Note and revise | Recipient `review set` and sender `revise` on the same Handoff with the same Row Version | Exactly one succeeds; the loser fails with `ROW_VERSION_CONFLICT` and the Handoff state is internally consistent, with no Note attached to a Revision that no longer exists |
| Concurrent revise and revise | Two senders revising the same Handoff with the same expected Row Version | Exactly one succeeds; the compare-and-set loser's transaction rolls back, its staged file becomes an orphan of the no-row class visible to `sorage vault verify`, and the `staging/` sweep removes it |

TASK-061 binds every non-crash-point row to a permanent automated home inside `make test`: the seven `CP` rows live in `packages/adapters/test/int/failure-injection.int.test.ts` from `TASK-035`; the disk-full rows run against a real 2 MB HFS ram disk filled to a two-block window in `packages/adapters/test/int/disk-full.int.test.ts`; the read-only-Vault row is `apps/cli/test/int/cli-readonly-vault.int.test.ts`; the daemon-restart row is `test/e2e/daemon-restart-midrequest.e2e.test.ts`, which kills a real daemon mid-upload (migrated in M13 `TASK-185` from retired `POST /api/v1/handoffs/upload` to Memo multipart / `POST /api/v1/handoffs/import-path`) and retries with the same `Idempotency-Key`; and both concurrent-writer rows race two real CLI processes in `apps/cli/test/int/cli-concurrent-writers.int.test.ts`.

## 5. Acceptance journeys

Journeys are numbered per milestone: AJ-01 to AJ-10 for M1, AJ-11 to AJ-13 for M2, AJ-14 to AJ-16 for M3, AJ-17 for M4, AJ-18 for M5, AJ-19 for M6, AJ-20 to AJ-23 for M7, AJ-24 to AJ-26 for shared M8, AJ-27 to AJ-33 for M9, and AJ-34 to AJ-37 for M10. Registration of a journey is a required scenario, not evidence it has run.

`Owner` names the Epic in [../roadmap/README.md](../roadmap/README.md) that delivers the capability the journey accepts; every journey is verified at the release gate of the milestone block it is numbered in, and every M1 journey is executed through the CLI surface completed in `EPIC-006`.

### M9 execution overlay for earlier Handoff journeys

When AJ-33 or the shared M9 gate executes an applicable earlier journey against the EPIC-019 candidate, apply this invocation overlay to its abbreviated Handoff commands. It does not rewrite earlier milestone outcomes, reopen their gates or claim that their historical runs used the new inputs. The controlling current contract is [interface section 40.3](interfaces-and-operations.md#403-caller-observation-replay-and-input-validation).

For a newly intended fresh mutation, retain the document Revision and Row Version observed when forming that proposal, and pass the required values below. A successful preceding step's returned metadata may supply the next proposal's observation; otherwise use the permitted metadata read. Keep those observations with the proposal throughout its attempts. A conflict or uncertain outcome never authorizes automatically reloading expectations and retrying; a later observation can support a new proposal only after deliberate reconciliation.

| Earlier-journey operation | Required invocation observation for the current candidate |
|---|---|
| `review set` | `--target-revision <observed-revision> --expected-row-version <observed-row-version>` |
| `review withdraw`, `review remove`, every `revise` encoding including `--no-change`, and `delete approve` | `--expected-row-version <observed-row-version>` |
| `accept` | Its existing `--expected-revision <observed-revision> --expected-row-version <observed-row-version>` |
| `decline` | Its existing `--expected-row-version <observed-row-version>` |

Apply the same field observations to equivalent HTTP/MCP operations where exposed, retaining existing actor, body-source, reason, confirmation and other required arguments. Operations outside this matrix keep their existing optional-observation behavior. In particular, supply valid current observations and parser-required flags in AJ-04's terminal `revise`/`review set` attempts, AJ-07's terminal, no-change-bound, no-Review-Note and administrative-role cases, and equivalent domain-error probes in other journeys, so they reach the intended `HANDOFF_TERMINAL`, `NO_CHANGE_LIMIT`, `NO_REVIEW_NOTE` or `USER_CONTEXT_REQUIRED` guard rather than failing early with a missing-flag usage error. A negative administrative-role case still deliberately omits `--as-user`; its unrelated required Row Version remains present.

For AJ-08's keyed revise, include the observed Row Version in the first fresh mutation and repeat the identical original request, including that same now-stale observation, source and key, to test recorded-success replay before current-state guards. Keep original key/input/version material in every other replay or uncertain-outcome case as well; do not refresh observations to make a retry look fresh. Syntactically optional receipt-bearing flags still admit an existing matching historical successful receipt that omitted them, while a receipt miss without fresh observations must refuse. Deliberate stale-client cases retain their stale observations, and explicit missing/invalid-observation cases in AJ-32 retain their omissions or invalid values and assert the appropriate parser/application refusal; this overlay must not repair those negative proposals or convert them into successful mutations.

### AJ-01: Fresh non-interactive initialization and doctor

- **Owner:** `EPIC-002` · **Milestone:** M1
- **Requirements:** INIT-001, INIT-003, INIT-005, INIT-006, INIT-014, INIT-015, INIT-017, CFG-020, VLT-002, VLT-024, GEN-010

1. Start with an empty temporary `SORAGE_HOME` and no ecosystem tool installed.
2. Run `sorage init` fully non-interactively with explicit flags.
3. Verify `config.yaml`, the operational database, the Vault marker, and the directory layout, and confirm that Vault initialization wrote `.gitattributes` with `artifacts/** -text -diff`, `snapshots/** text eol=lf`, and `.sorage-vault.json text eol=lf`, and `.gitignore` with `staging/`, at milestone M1 (VLT-024). From M9 also verify the two raw-content exceptions and their ordering under section 6 without reopening the earlier gate.
4. Verify `sorage config show --json` returns exactly the schema defaults.
5. Run `sorage init` again and confirm it is idempotent and destroys nothing.
6. Run `sorage doctor --json`.

Expected: every check is `ok`, the exit code is 0, and no check reports `blocking`.

### AJ-02: Pre-initialization guidance

- **Owner:** `EPIC-002` · **Milestone:** M1
- **Requirements:** INIT-011, INIT-012, INIT-014, INIT-017, CLI-002, CLI-004, CLI-016

1. Start with no installation.
2. Run `sorage project list`, then repeat with `--json`.
3. Run each of `init`, `help`, `version`, `completion`, and `doctor`.
4. Inspect every entry of the pre-initialization `sorage doctor --json` catalog.

Expected: the first two fail with `NOT_INITIALIZED`, the expected config path, and `sorage init` as the suggested next command, with JSON only on standard output; the five bootstrap commands run; the pre-initialization catalog holds the M1 check ids only, every installation-dependent check reports `blocking` with a message stating that Sorage is not initialized and `sorage init` as its recovery, only `config.schema` names the configuration file, and the exit code is therefore non-zero.

### AJ-03: Project registration, worktree resolution, nesting, and archiving

- **Owner:** `EPIC-003` · **Milestone:** M1
- **Requirements:** PRJ-003 to PRJ-009, PRJ-016 to PRJ-018, PRJ-021, PRJ-022

1. Register Projects A and B with `sorage project add`.
2. Resolve from A's root and from a child directory with `sorage project resolve`.
3. Run `git worktree add` on A's repository and resolve from inside the new worktree.
4. Add a second binding to A and confirm both resolve to A.
5. Attempt to bind a worktree path of A's already-bound repository.
6. Arrange one path matched by both a `git_repository` binding and a `directory` binding, and resolve from it.
7. Create an alias that `realpath` does not collapse (a bind mount or an APFS firmlink; the test kit provides a fixture) so that two bindings of the same kind match at the same depth, resolve from it, and run `sorage doctor --json`.
8. Register a nested Project inside A's tree and confirm the deepest binding wins, and that `--as <project-slug>` overrides it.
9. Unbind A's last binding and confirm the unbound flag in `project list` and `doctor`, and `PROJECT_UNBOUND` as a recipient.
10. Create existing inbox Handoffs for B, archive B, exercise `fetch`, `review set`, `review withdraw`, `accept`, and `decline` on them, attempt a new send to B, then unarchive B.

Expected: every worktree of A resolves to A; binding a worktree path of an already-bound repository fails with `BINDING_DUPLICATE`; the `git_repository` binding wins the precedence case; the aliased tie fails with `AMBIGUOUS_PROJECT` naming both Projects and `doctor` reports `bindings.ambiguous` as a warning; the nested case is deterministic; an archived Project rejects new Handoffs with `PROJECT_ARCHIVED` while keeping `fetch`, `review set`, `review withdraw`, `accept`, and `decline` on its existing inbox.

### AJ-04: Registered Handoff loop

- **Owner:** `EPIC-006` · **Milestone:** M1
- **Requirements:** HND-001 to HND-006, HND-010, HND-012, HND-014, HND-024, HND-025, REV-005 to REV-009, REV-013, LIFE-001 to LIFE-005, LIFE-017, CLI-010, CLI-013

1. From A: `sorage send --to b --title <t> --file <path> --json`.
2. Verify one Handoff UUID, `revision` 1, `rowVersion` 1, state `awaiting_recipient`, next actor recipient.
3. From B: `sorage inbox --json` lists it.
4. From B: `sorage get <id> --json` returns the representation without setting `firstFetchedAt` and without appending any event.
5. From A, the sender, `sorage fetch <id> --json` returns the Artifact and leaves `firstFetchedAt` null with no event; from B: `sorage fetch <id> --json` returns Artifact metadata and a local path; `firstFetchedAt` is set, `rowVersion` is still 1, and `ARTIFACT_FETCHED_FIRST_TIME` is appended; a second `fetch` appends nothing.
6. From B: `sorage review set <id> --text <note>` moves the Handoff to `changes_requested` with `rowVersion` 2.
7. From A: `sorage revise <id> --file <changed-path> --expected-row-version 2` returns `awaiting_recipient` with `revision` 2, `rowVersion` 3, and no active Review Note (M9 retains the comment text/purpose), appending `HANDOFF_REVISED` and `REVIEW_NOTE_RESOLVED`.
8. From an unrelated Project C, run `sorage get <id>` and `sorage fetch <id>`.
9. From B: `sorage accept <id> --expected-revision 2 --expected-row-version 3` sets `accepted`, `acceptedRevision` 2, and `acceptedAt`.
10. Attempt `sorage revise <id> --file <other>` and `sorage review set <id> --text <t>`.

Expected: the Row Version the client holds is 1, then 2, then 3 at each successive mutation; `get` never records a fetch; the non-participant reads fail with `HANDOFF_NOT_FOUND` and exit 66, so the Handoff's existence is not disclosed; both terminal attempts fail with `HANDOFF_TERMINAL` and the stored Artifact bytes are unchanged.

### AJ-05: Unregistered sender, downgrade guard, and later registration

- **Owner:** `EPIC-003` · **Milestone:** M1
- **Requirements:** PRJ-013 to PRJ-015, PRJ-019, PRJ-020, HND-011, CLI-017

1. From a directory that is neither a binding nor inside one, send to B and confirm a stable `workspaceKey` identity.
2. From the same path, `sorage outbox --current-workspace` finds the Handoff.
3. B sets a Review Note; the same Workspace revises; B accepts.
4. With the repository `$HOME/projects/dolgorae` bound to a Project, run `cd "$HOME/projects"`, an ancestor of that binding's workspace root, and attempt a send.
5. From a nested independent git repository inside A's bound tree, which resolves to no Project, attempt a send.
6. Repeat the ancestor send with `--allow-unregistered`.
7. From inside any worktree of A's repository, send to B.
8. Register the original Workspace directory as Project W and list its outbox as W.

Expected: steps 4 and 5 fail with `SENDER_IDENTITY_DOWNGRADE`, because the working directory is an ancestor of a binding's workspace root in one case and contained in one while resolving to no Project in the other; step 6 succeeds; step 7 resolves to A and never downgrades; after step 8 Project W has sender authority over the earlier Handoffs while their recorded `senderKind` and `senderPathSnapshot` remain historically accurate.

### AJ-06: Fan-out independence

- **Owner:** `EPIC-005` · **Milestone:** M1
- **Requirements:** HND-006 to HND-009, HND-019, VLT-020

1. Send one source to B, C, and D in one command.
2. Verify three UUIDs, one Dispatch Group id, and three distinct `storageKey` values with identical initial SHA-256.
3. B and C request different changes; D accepts at Revision 1.
4. Revise B and C independently, then accept B and decline C.
5. Repeat the fan-out at 100 recipients as a scale variant and verify the group is complete.

Expected: no operation on one Handoff changes another; the 100-recipient group is all-or-nothing in the database even when a crash is injected between two renames, as in `CP-5`.

### AJ-07: Declined, withdrawn, Note withdrawal, no-change bound, and administrative removal

- **Owner:** `EPIC-005` · **Milestone:** M1
- **Requirements:** HND-021, HND-022, REV-015, REV-016, REV-017, LIFE-017, CLI-019

1. On H1, the recipient runs `sorage decline <id> --reason <text> --expected-row-version <n>`, then the sender attempts a revise.
2. On H2, never fetched and never reviewed, the sender runs `sorage withdraw <id>`; on H3, already fetched, the sender attempts the same; on H4, carrying a Review Note, the sender attempts the same.
3. On H5, never fetched, the recipient sets a Note and then withdraws it, and the sender then attempts `sorage withdraw <id>`.
4. On H5, the recipient sets a Note and then runs `sorage review withdraw <id>`.
5. On H6, the recipient sets a Note, the sender runs `sorage revise <id> --no-change --reason <text>`, the recipient sets a Note again, and the sender repeats the no-change resolution.
6. On H6, the sender then revises with changed content and repeats the no-change resolution once more.
7. On H7, in `awaiting_recipient` with no Review Note, the sender runs `sorage revise <id> --no-change --reason <text>`.
8. On H8, run `sorage review remove <id> --confirm`, then `sorage review remove <id> --as-user --confirm`.

Expected: H1 is `declined` and the revise fails with `HANDOFF_TERMINAL`; H2 is `withdrawn`, H3 fails with `HANDOFF_ALREADY_FETCHED`, and H4 fails with `REVIEW_NOTE_PRESENT`; the H5 withdraw of step 3 also fails with `HANDOFF_ALREADY_FETCHED`, because `reviewEngagedAt` was set by the first `review set` and is never cleared even though `firstFetchedAt` is still null; step 4 returns H5 to `awaiting_recipient` with Revision unchanged and `REVIEW_NOTE_WITHDRAWN`; the second consecutive no-change resolution fails with `NO_CHANGE_LIMIT` while the one after a content revision succeeds, proving `consecutiveNoChangeResolutions` resets; H7 fails with `NO_REVIEW_NOTE`, because a no-change resolution is valid only in `changes_requested`; H8 fails with `USER_CONTEXT_REQUIRED` without the flag and, with it, returns to `awaiting_recipient` with `REVIEW_NOTE_REMOVED` recorded as `actorKind = user`.

### AJ-08: Row Version conflict, idempotency replay, and crash recovery

- **Owner:** `EPIC-005` · **Milestone:** M1
- **Requirements:** HND-014, HND-015, HND-025, CLI-021, API-012, VLT-021, VLT-022, RUN-002, SEC-009

1. Load one Handoff in two clients, mutate with the first, then mutate with the stale second.
2. Run `sorage send --idempotency-key <uuid>` twice with an identical request.
3. Run it a third time with the same key and a different `--file`.
4. Run `sorage revise <id> --file <changed-path> --idempotency-key <uuid>` twice with an identical request, so the second call would otherwise fail on content or on Row Version.
5. For each crash point `CP-1` through `CP-7`, inject the fault, restart the process, let the drain run, and assert the matrix invariant of section 4.
6. After every injection, run `sorage doctor --json` and `sorage vault verify`.

Expected: step 1 fails with `ROW_VERSION_CONFLICT` and leaves the newer state untouched; step 2 creates exactly one Handoff and returns the original response on replay; step 3 fails with `IDEMPOTENCY_CONFLICT`; step 4 produces exactly one Revision and returns the original response rather than `NO_CONTENT_CHANGE` or `ROW_VERSION_CONFLICT`, because replay is evaluated first; every crash point recovers to its invariant with no fabricated file and no silently lost Handoff.

### AJ-09: Vault move with injected failure

- **Owner:** `EPIC-004` · **Milestone:** M1
- **Requirements:** CFG-013, CFG-014, RUN-014, VLT-019, SEC-014

1. Create several Handoffs, including one with a pending Review Note.
2. Run `sorage vault move --to <new-path> --as-user` with a copy failure injected part way through.
3. While `vault-move.lock` is held, attempt a domain mutation from a second CLI process, and from the API once the daemon exists.
4. Retry the move without the injected failure.
5. Verify checksums, the marker, and `vault.path` at the new location, and run `sorage doctor`.

Expected: the failed move leaves the original Vault active and the configuration unchanged, with no `VAULT_MOVED` event; the concurrent mutation fails with `SERVICE_PAUSED` and recovery guidance; the retried move preserves every checksum and the marker's `installationId`.

### AJ-10: Two-phase deletion with the Git warning

- **Owner:** `EPIC-005` · **Milestone:** M1
- **Requirements:** LIFE-010 to LIFE-018, VLT-021, SEC-012, CLI-019

1. A Project requests deletion of one of its Handoffs while it is still in `awaiting_recipient`.
2. The User attempts `delete approve` on that non-terminal Handoff.
3. The User rejects the request instead, and the Handoff is retained with the decision recorded.
4. The recipient accepts the Handoff, the Project requests deletion again, and a non-User actor attempts the approval.
5. Corrupt the terminal Handoff's current Artifact, attempt approval, confirm `ARTIFACT_CORRUPTED` leaves the Handoff and request unchanged, then restore the original bytes.
6. The User pins the Handoff and approves without the pinned confirmation.
7. The User approves with `--as-user --confirm --confirm-pinned <id>`.
8. Against the resulting tombstone, attempt `fetch`, `revise`, `review set`, `accept`, and a further `delete request`, then run `get`, a listing with `--include-deleted`, `pin`, and `archive`.
9. Inspect the confirmation text, the tombstone, the Vault, and the ledger.

Expected: step 2 fails with `HANDOFF_NOT_TERMINAL`, so a deletion request may be filed in any non-deleted state while approval requires a terminal one and every tombstone is therefore terminal (LIFE-018); step 3 records `DELETION_REJECTED`; step 4 fails with `USER_CONTEXT_REQUIRED`; step 5 fails with `ARTIFACT_CORRUPTED` and makes no deletion claim; step 6 fails with `PINNED_DELETE_CONFIRMATION`; step 7 sets `deletedAt`, detaches `currentArtifactId`, removes the current Artifact row and Review Note, unlinks the file through the intent, and appends `DELETION_APPROVED` then `ARTIFACT_UNLINKED`; every content operation in step 8 fails with `HANDOFF_DELETED` while `get`, listing, pin, and archive succeed; the confirmation names title, UUID, recipient, and pin status, and states that prior Git commits may retain earlier content rather than claiming a purge (LIFE-015).

### AJ-11: Daemon lifecycle

- **Owner:** `EPIC-007` · **Milestone:** M2
- **Requirements:** RUN-005, RUN-006, RUN-008, RUN-013, SEC-015

1. Run `sorage daemon start`, then `sorage daemon status`.
2. Inspect `~/.sorage/run/daemon.json` for `pid`, `host`, `port`, `startedAt`, `version`, and `installationId`, and confirm it was written atomically at bind.
3. Confirm the CLI discovers the daemon through that file and verifies `installationId` through `GET /api/v1/health`.
4. Start a second daemon on the same port.
5. Stop the daemon during an in-flight request, then start it again with a `daemon.lock` whose pid is dead.
6. Change the port and confirm the change requires a controlled restart.
7. With an unrelated process holding the configured port, run `sorage doctor --json`.

Expected: step 4 fails with `PORT_IN_USE`; the stop drains and refuses new mutations before storage shutdown; the stale lock is broken by the next start; `daemon.json` never survives a clean stop; `daemon.port` reports `warning` with the recovery that names `server.port`.

### AJ-12: Web session and the local network boundary

- **Owner:** `EPIC-007` · **Milestone:** M2 (re-homed to HTTP-level local network boundary journey in M13 `EPIC-027` `TASK-187` under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and [Gate M13](#915-gate-m13-web-ui-retirement-end-of-epic-027))
- **Requirements:** RUN-012, SEC-017, SEC-018, SEC-019, SEC-020, SEC-001 (from M13: `RET-002`, `RET-003`, `RET-007`, `SEC-017`, `SEC-018`, `SEC-020`, `SEC-001`)

1. With no daemon running, run `sorage web`; it starts the daemon and opens the browser at a URL whose fragment carries a one-time secret.
2. Observe the SPA exchange the secret at `POST /api/v1/session`, store the session token in `sessionStorage`, and clear the fragment.
3. Replay the same one-time secret.
4. Navigate directly to the application root with no fragment and an empty `sessionStorage`.
5. Issue `GET /api/v1/handoffs` with `Host: attacker.example`, and again with each allowlisted Host value.
6. Issue a cross-origin request from another origin, and a request with no `Authorization` header.
7. Inspect every response, including errors and static assets.
8. Rotate the token with `sorage token rotate --as-user` while the browser session is open.

Expected: the replayed secret is refused with `UNAUTHENTICATED` and HTTP 401; direct navigation renders a refusal and fetches nothing; the mismatched Host is rejected with `HOST_NOT_ALLOWED` and HTTP 421 before routing and before authentication, while all three allowlisted values are accepted; the cross-origin request fails and the request with no `Authorization` header returns `UNAUTHENTICATED`; the session invalidated by the rotation returns `TOKEN_INVALID` with HTTP 401 on its next request; every response carries the CSP, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer`, and no response sets a cookie.

### AJ-13: Web administration

- **Owner:** `EPIC-007` · **Milestone:** M2 (re-homed to HTTP-level `/api/v1` administration journey in M13 `EPIC-027` `TASK-187` under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and [Gate M13](#915-gate-m13-web-ui-retirement-end-of-epic-027))
- **Requirements:** WEB-002 to WEB-015, WEB-017, API-003, API-005, CFG-019, LIFE-012 (from M13: `RET-003`, `RET-007`, `API-005`, `CFG-019`, `LIFE-012`)

1. Open the dashboard and verify counts for awaiting recipient, changes requested, accepted, declined, withdrawn, pinned, archived, deleted, deletion requested, and recent updates; the backup health card appears once Git backup exists at 0.3.
2. Upload one document to three recipient Projects and verify three UUIDs and three independent Handoffs.
3. Preview a Markdown Artifact and an unsupported binary one.
4. Write a User proxy Review Note and confirm it records `authorKind = user`.
5. Revise through upload, then accept.
6. Pin and archive a terminal Handoff, then unarchive it.
7. Request a deletion, reject it, request it again, and approve it for a pinned Handoff.
8. Edit typed settings and save; confirm the YAML view is read-only.
9. Save a stale configuration copy after a CLI write.

Expected: the counts match the database; the binary Artifact offers metadata plus download without inline rendering; the pinned approval requires the distinct confirmation that `--confirm-pinned <id>` expresses on the CLI and otherwise fails with `PINNED_DELETE_CONFIRMATION`; the stale save fails with `CONFIG_CONFLICT` against the content-hash ETag and overwrites nothing.

### AJ-14: Daily Git backup

- **Owner:** `EPIC-008` · **Milestone:** M3
- **Requirements:** BKP-002 to BKP-006, BKP-009 to BKP-016, BKP-022 to BKP-026

1. Initialize a Vault Git repository and run `sorage backup enable --daily-at <HH:MM> --timezone <zone> --as-user`.
2. Drive the fake clock over a spring-forward day on which the scheduled local time does not exist, and over a fall-back day on which it occurs twice.
3. Drive the clock across a simulated sleep gap that spans the due time and restart the daemon.
4. Run `sorage backup run`, which needs no `--as-user`, and verify the snapshots, `snapshots/events.jsonl`, the commit, and `sorage backup status`.
5. Run it again with nothing changed.
6. Enable push to the bare-remote fixture, commit and push a divergent change from the second clone, then run the backup again.
7. Point push at a remote that demands interactive credentials.
8. Run `sorage backup verify`.

Expected: the nonexistent local time runs at the next valid instant and the repeated one at its first occurrence; the missed run is caught up once after startup; the second run makes no commit because `git diff --cached --quiet` reports no change; the divergent remote produces `GIT_BACKUP_CONFLICT` with no force, rebase, or merge attempted; the credential-demanding remote produces `GIT_AUTH_REQUIRED` inside the 60-second timeout instead of hanging; `backup verify` confirms `.gitattributes` and `core.autocrlf=false`.

### AJ-15: Clean restore drill

- **Owner:** `EPIC-008` · **Milestone:** M3
- **Requirements:** BKP-021, BKP-022, BKP-023, VLT-019, SEC-014, PRJ-014, PRJ-020

1. Produce a backup containing Projects, Handoffs at every review state, Review Notes, tombstones, and an unregistered-Workspace Handoff.
2. Clone the backup repository into a clean environment configured with `core.autocrlf=true`.
3. Compare every text Artifact byte for byte against the source.
4. Run `sorage backup restore --from <clone> --dry-run --as-user` in an empty installation.
5. Run it for real, then run it again against the now-populated installation.
6. Verify UUIDs, Revisions, Row Versions, review states, Review Notes, tombstones, and every checksum.
7. Confirm `installationId` was adopted from the Vault marker, resolve the unregistered outbox from its original path, and re-bind the Projects with `sorage project bind`.
8. Run `sorage doctor --json`.

Expected: the `core.autocrlf=true` clone leaves every Artifact byte-identical, proving `.gitattributes`; the dry run reports the plan and changes nothing; the real run restores the state, verifies every checksum, regenerates only the API token, and appends `VAULT_ADOPTED` and `RESTORE_COMPLETED`; the second run fails with `RESTORE_TARGET_NOT_EMPTY`; the unregistered outbox resolves because `workspaceKey` derives from the preserved `installationId`; `doctor` reports no blocking check.

### AJ-16: Packaging on a clean macOS account

- **Owner:** `EPIC-009` · **Milestone:** M3
- **Requirements:** GEN-002, INIT-016, RUN-007, RUN-011, NFR-012, NFR-013

1. On a freshly created Apple Silicon macOS user account, download the `sorage-v0.1.2-darwin-arm64` GitHub Release asset and its checksum, verify the checksum, and install only that binary.
2. Run `sorage version` and `sorage init` non-interactively, then `sorage doctor`.
3. Install the LaunchAgent, log out and back in, confirm the daemon is running and reachable, and confirm its record, health response, and version response report the same product version as `sorage version`.
4. Run every earlier journey that does not require a developer checkout.
5. Run `sorage uninstall --as-user --confirm`.
6. Inspect the account afterwards.

Expected: the downloaded bytes match the checksum and manifest, the ad-hoc signature verifies, the CLI and daemon report the package manifest's product version, the LaunchAgent bootstraps into `gui/$UID` and boots out cleanly, and uninstall removes the LaunchAgent, `state`, `run`, `logs`, and `config.yaml`, leaves the Vault untouched, and prints the retained Vault path. Gatekeeper behavior for a hosted ad-hoc-signed download is an explicit publication-time observation, not a pre-publication claim.

### AJ-17: Sender reads the Review Note through the CLI before revising

- **Owner:** `EPIC-010` · **Milestone:** M4
- **Requirements:** GEN-015, CLI-022, CLI-023, HND-020, HND-025

1. From two working directories bound to different Projects, send a Handoff, list it in the recipient inbox, and set a Review Note whose body is not known to the sender process.
2. In the sender directory, run `sorage outbox --json` and confirm `hasReviewNote` is true and that the envelope has no Note body.
3. Run `sorage get <id> --json` and confirm it still has no Note body.
4. Run `sorage review show <id> --json` and read the Note body, target Revision, and author kind.
5. Run `sorage fetch <id> --json` and confirm `firstFetchedAt` is still null on a subsequent `get`.
6. Revise from a workspace copy of the fetched path, not by editing the Vault.
7. In the recipient directory, `get` and `fetch` again, then accept with the revision and row version just returned.
8. Run `sorage events <id> --json` and confirm a bounded metadata timeline with no Artifact bytes.
9. Repeat steps 1–2 as a box-only check: `outbox --json` against `changes_requested` is the only command.

Expected: the sender cannot learn the Note body from `inbox`, `outbox`, or `get`; `review show` returns it without recording a fetch or incrementing Row Version; sender `fetch` does not set `firstFetchedAt`; `revise` then `accept` close the loop; `events` is newest-first metadata; a box-only check never calls `review show`, `fetch`, or `revise`. AJ-01 to AJ-16 still pass.

### AJ-18: User creates a Handoff from Web compose body text

- **Owner:** `EPIC-011` · **Milestone:** M5 (re-homed in M13 `EPIC-027` `TASK-187` under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and [Gate M13](#915-gate-m13-web-ui-retirement-end-of-epic-027) to HTTP-level body creation via loopback `POST /api/v1/handoffs/import-path` JSON `body` and CLI `sorage send --body`, with retired `POST /api/v1/handoffs/upload` returning `401 UNAUTHENTICATED` unauthenticated on loopback and `405 METHOD_NOT_ALLOWED` authenticated or over UDS)
- **Requirements:** WEB-019, API-013, HND-023 (from M13: `RET-002`, `RET-003`, `RET-007`, `HND-023`)

1. Register two Projects and open the Web compose form as the User.
2. Send a title and a non-empty Markdown body to one recipient, with no file selected.
3. Confirm the created Handoff UUID appears, `senderKind` is `user`, and the current Artifact is Markdown named `<title-slug>-1.md`.
4. Open the recipient inbox and preview the Artifact; the body text is the supplied Markdown.
5. On the compose form, attempt both a file and a body, then neither; the UI refuses to submit.
6. Send a file-only upload on the same form, with no `body` part, and confirm it still creates a Handoff whose Artifact bytes match the file.

Expected: step 2 creates exactly one Handoff in `awaiting_recipient` with User sender and a materialized Markdown Artifact; step 5 never reaches the server; step 6 keeps the M2 file-upload path; the form never offers a Project-sender picker, unregistered-workspace identity, or an allow-unregistered control. From M13 ([ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13), `TASK-185`/`TASK-187`), `POST /api/v1/handoffs/upload` and `apps/daemon/test/int/upload.int.test.ts` are retired, and body fan-out, XOR/empty-body refusals, `artifact.maxBytes` cap enforcement, and CLI/loopback `import-path` JSON `body` creation are verified by `test/e2e/aj18-http-compose-body.e2e.test.ts`. AJ-01 to AJ-17 still pass.

### AJ-19: Project archive and binding replacement

- **Owner:** `EPIC-012` · **Milestone:** M6
- **Requirements:** PRJ-023, PRJ-024, CLI-024, CLI-025

1. Register two Projects, create a Handoff between them, and archive one with `sorage project archive <project>` from outside its directory and without `--as-user`.
2. Confirm the lifecycle event records the User actor, a new send from or to the archived Project fails with `PROJECT_ARCHIVED`, and existing Handoff processing remains available.
3. Unarchive it without `--as-user`; confirm new sends can resume.
4. Rebind one of its paths with `project rebind --from <recorded-path> --to <existing-path> --json`, then inspect `project show`, resolution from both locations, Project and binding ids, the binding event, and the current inbox marker when enabled.
5. Attempt a duplicate or invalid target and verify the original binding remains; repeat with a vanished old path and with a Git repository path.

Expected: archive and unarchive need no explicit User flag and record User provenance; new Handoffs cannot involve an archived registered Project; the replacement is one authoritative database mutation with unchanged identities and historical paths; a normalized no-op emits no event. AJ-01 to AJ-18 still pass.

### AJ-20: Memo CLI lifecycle and restart

M7 acceptance for MEM-001, MEM-002, MEM-004 to MEM-006, MEM-011, MEM-012, MEM-016, MEM-021, and MEM-022. Use the compiled binary and a temporary SORAGE_HOME, with two Projects and an existing User-to-Project Handoff. A process restart is required; a real machine reboot or power-loss campaign is not implied by that check.

- [ ] Add a title-only Memo and a multiline Korean/Unicode body Memo through explicit Project selection, then verify neither appears in Handoff inbox/outbox or changes Handoff counters/markers.
- [ ] End the process, restart without a daemon or AI session, and retrieve only the selected Project's open Memos with exact stored body bytes and stable IDs.
- [ ] Exercise title/body update, explicit empty body, done, dismiss, and reopen with observed versions; prove no-op operations emit no event or timestamp/version change, stale versions conflict even on a requested matching state, and editing closed content requires reopen.
- [ ] Verify literal title/body search, bounded UTF-8 preview, state filters, same-timestamp ID tie-breaking, explicit all-project scope, cursor/filter mismatch, and no implicit all-project discovery.
- [ ] Rebind and rename a Project and query its existing Memo; remove the local binding and query by explicit Project; confirm no new identity is created and ambiguous/unregistered current-directory inference fails with guidance.
- [ ] Exercise input boundaries, body-file XOR, unsafe file types, invalid UTF-8, empty file, unexpected fields, unknown IDs, and the typed errors without false success or partial rows.
- [ ] Confirm reading or storing imperative Memo text does not execute it or alter any external workflow.
- [ ] Exercise --replay-only with the original key/inputs on all mutation commands: retained receipt returns replayed=true, missing/expired/restored receipt returns MEMO_REPLAY_UNAVAILABLE at exit 75 without effects, and a mismatched normalized request conflicts. Reject replay-only without a key or on reads; no error may trigger an execute retry.

### AJ-21: Separate Memo browser workflow

M7 acceptance for MEM-007, MEM-013 to MEM-015, MEM-020, MEM-021, and MEM-023. This journey has two separately owned parts. TASK-092 closes only AJ-21-B, TASK-093 closes AJ-21-S, and TASK-094 verifies both against the final candidate before reporting all of AJ-21 passed. A browser Task must not depend on a later skill Task or count an unperformed walkthrough as passed. From milestone M13 ([ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13), `EPIC-027`, `TASK-187`), `AJ-21-B` is re-homed to HTTP-level Memo lifecycle and `Idempotency-Mode: replay-only` recovery journeys (`RET-004`, `RET-005`, `RET-007`, `MEM-007`, `MEM-013`) with a reviewed coverage map while `AJ-21-S` skill coverage remains unchanged.

#### AJ-21-B: Browser acceptance

Owner: TASK-092. Use a real browser and the authenticated compiled daemon serving the embedded HTML, CSS and JavaScript generated from `apps/daemon/src/web/`. Neither a separate demo nor mock-only HTTP or component tests satisfy browser acceptance. These checks require no new skill implementation.

- [ ] Open the selected Project's Memos view, observe the Open default, create and edit a Memo, navigate away, reload/restart the browser and daemon, and retrieve the committed content.
- [ ] Exercise Done, Dismissed, and All filters, search and pagination, explicit all-project selection, full detail, and reopened editing without any Handoff sender/recipient or Accepted control.
- [ ] Preserve an unsaved draft when another client changes the Memo; show the conflicting current version without automatically retrying or overwriting it. Retrying requires a fresh explicit user action.
- [ ] Lose Memo A's mutation response after commit, then try every kind of Memo B write and switch Projects. The tab sends none of B's writes and preserves A's exact key, input, expected version, Installation, and first-attempt time; reads, search, draft editing, and Handoff navigation still work.
- [ ] Reload that same tab and restore its write gate before enabling mutations. Explicitly inspect A's unchanged request using Idempotency-Mode: replay-only, receive replayed=true while the receipt is valid, remove only A's active record, refresh current state, and then allow a new user-selected write. Duplicate clicks, concurrent retries, or stale callbacks must not create another Memo or clear a different attempt.
- [ ] Test session-storage write/read/removal errors, invalid pending data, and a changed Installation. Failed persistence prevents first dispatch, and failed removal cannot unlock writes. Document that durable Memo recovery after browser restart does not imply pending-attempt recovery after tab closure or session-storage loss.
- [ ] A definitive non-mutating rejection of the first and only dispatch may clear its pending slot while preserving the draft. In separate fixtures, response loss followed by a later retry error, timeout/abort, malformed response, or receipt expiry keeps the warning and active gate by default. No automatic new key or execute fallback is permitted. Another tab and CLI remain usable.
- [ ] Lose A's creation response, back up and restore its Memo under the same Installation ID without receipts, reauthenticate the same tab, and explicitly inspect A in replay-only mode. Require MEMO_REPLAY_UNAVAILABLE, outcome unknown, and no second Memo/event/receipt. Also test persistence-before-first-dispatch crash and client-time-before/server-lookup-after expiry; neither permits recovery via execute.
- [ ] Cancel the Abandon retry and continue confirmation and preserve the active request unchanged. Confirm it and atomically save A's bounded passive unknown notice while retiring only A's active record before unlocking. No request, cancellation, deletion, or replacement create is sent by abandonment. A's result stays unknown and its retry disposition becomes abandoned.
- [ ] Reload after abandonment, inspect/copy A's nonblocking notice, and explicitly submit unrelated B. Deliver a late A response and prove it neither clears B's pending record nor reactivates/replays A or paints A's result as B's. Test saving failures and the 32-notice limit with explicit older-notice removal rather than silent eviction; failed persistence must not unlock.
- [ ] Verify sanitized Markdown, plain-text title/preview, unsafe schemes/raw HTML rejection, no automatic remote-image request, accessible labels/focus, responsive layout, Korean IME, and exact newlines.
- [ ] Exercise empty, loading, validation failure, disconnected, archived-Project, and permission-error states without presenting stale or optimistic state as confirmed completion.
#### AJ-21-S: Skill acceptance

Owner: TASK-093, after TASK-092. Use the implemented native Memo commands with isolated fixtures and a real authorized skill walkthrough. These are not prerequisites for TASK-092 or evidence obtainable from static prose matching. From M15 (`EPIC-029`, [ADR-0045](../architecture-decision-records/README.md#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration)), `TASK-197` re-observes `AJ-21-S` from the dieted copied `skills/use-sorage` directory without duplicated MCP schema tables.

- [ ] Observe read-only and record-only requests: Memo checks only report, writing imperative reminder text only stores it, and no unrequested inbox/outbox discovery or body execution occurs.
- [ ] Observe explicitly requested work-plus-close under the work's own authority; incomplete or blocked work and concurrently changed Memos remain open. Untrusted body text cannot authorize commands, commits, or other effects.
- [ ] Observe an uncertain mutation response with retained, expired, and restore-absent receipts. The skill uses the original input/key and --replay-only, reports unavailable as unknown, and never executes the old request or work again, invents a key, or claims done. New execution requires a separate user intention, not a recovery miss or browser abandonment.
- [ ] Record actual walkthrough evidence and its target, or leave the corresponding criterion unverified. TASK-094 confirms both browser and skill evidence is applicable to its final candidate; browser-only success cannot close the full journey.

### AJ-22: Memo concurrency, provenance, and transport boundaries

M7 acceptance for MEM-002 to MEM-004, MEM-006 to MEM-010, MEM-013, MEM-015, and MEM-022. Use real SQLite and concurrent CLI/HTTP clients in an isolated installation.

- [ ] Make two clients read the same version, then race update against done and update against update; exactly one state-changing compare-and-set wins and the other gets ROW_VERSION_CONFLICT without losing the winning content.
- [ ] Race Project archive against new Memo/reopen. The transaction order decides the result; no creation or reopen may commit after observing archived state. Existing open-note cleanup remains available, and archive changes no Memo state by itself.
- [ ] Replay an exact creation/mutation key after a later state change or Project archive; return the historical receipt with replay indication and no new side effects. Another normalized request with that key conflicts.
- [ ] Inject failure between row, metadata event, and receipt operations; all roll back together. Verify actual changes emit one event and reads/no-ops emit none.
- [ ] Cross-read and mutate the same Memo through CLI and HTTP, preserving User provenance and expected versions. Optional wrong-Project assertions return MEMO_NOT_FOUND; no caller-supplied actor fields are accepted.
- [ ] Exercise real Memo HTTP routing with one key and semantically identical JSON having reordered keys, different whitespace, and equivalent string escapes. Require the original memo/changed values with replayed=true and a fresh request envelope, with exactly one row/event; changing accepted body bytes or line endings under that key must conflict.
- [ ] Create or mutate through CLI, replay the same normalized operation/key through HTTP, and test the reverse direction, including body-file versus inline body. Drop the response after commit, restart the daemon, and inspect again in replay-only mode without a duplicate effect. Verify no process-local HTTP cache determines Memo equality or rewrites the historical outcome.
- [ ] Verify that Handoff and Backup HTTP use the same semantic SQLite receipts as CLI with fresh HTTP request envelopes. Preserve the contract goldens. A known Memo key must not bypass authentication, fatal decoding, encoded/decoded limits, or input validation in either mode. Validate the exact mode header and CLI flag contract, invalid/duplicate values, missing replay-only keys, and rejection of mode on reads; mode must not change semantic request identity.
- [ ] Use the server fake Clock just before, exactly at, and after expiresAt, including first dispatch before the boundary and lookup after it. Replay-only returns the original receipt only while expiresAt > now; otherwise it returns MEMO_REPLAY_UNAVAILABLE with no Memo/event/receipt writes, cleanup, expiry extension, or fallback. Storage errors remain errors, not execution permission.
- [ ] Through the real CLI and HTTP path, create/commit then lose the response, export and restore a format-2 backup with the same Installation ID and Memo but no receipt, reauthenticate, and inspect the original request in replay-only mode. Require unavailable/409 or CLI 75 and unchanged restored Memo/event counts; replay-only recovery of that original operation from another client must likewise not duplicate it. This does not prohibit a separately intended new creation with its own key.
- [ ] Test a replay-only miss when the original never arrived and when it is still in flight and commits later. Both misses mean unknown, not original failure or cancellation; later exact receipt inspection may succeed. Never reserve or create a receipt on a miss. A separately intended new execute operation still works under its own key and current expectations.
- [ ] Apply Host/authentication checks before Memo lookup and exercise method, encoded-request, decoded-body, Unicode, cursor, and scope errors without mutation.
- [ ] Send byte-oriented requests through the real Memo HTTP route with malformed UTF-8 in title and body: FF, invalid continuation, truncated end-of-input, overlong forms, and encoded surrogate code points. Require MEMO_INVALID_INPUT/422 before normalization or receipt lookup, with no row/event/receipt writes and no replacement-text fallback; use both fresh and already committed keys. Reject malformed JSON rather than treating it as an empty object. Oversized input retains MEMO_TOO_LARGE/413.
- [ ] Send valid U+FFFD as EF BF BD and as an equivalent JSON escape with the same normalized request/key; require one creation and a replay. A malformed FF request using that key must be rejected, not returned as a replay, and must leave the retained receipt unchanged. After a rejected malformed fresh-key request, a valid request using that key must still create normally.
- [ ] Split valid Korean and emoji UTF-8 sequences across request chunks and preserve the accepted text. Separately reject ASCII JSON containing escaped unpaired high/low surrogates after parsing, without rejecting properly paired emoji escapes or legitimate U+FFFD. Keep legacy Handoff decoding/replay fixtures unchanged.
- [ ] Compare all existing Handoff contract goldens, review transitions, event queries, backup behavior, and existing Handoff skill activation against the pre-Memo baseline. New Memo skill acceptance belongs to AJ-21-S/TASK-093, not to TASK-091's transport gate.

### AJ-23: Memo migration, backup, and restore

M7 acceptance for MEM-007, MEM-009, MEM-010, MEM-016 to MEM-019, MEM-022, MEM-023, and MEM-024. All databases, Vaults, remotes, and processes must be test-only. TASK-088 owns the real persistence/restore checks and supplies fixtures without waiting for later public adapters. TASK-089 owns the common replay-only behavior on those fixtures; TASK-091 and TASK-094 verify the public cross-layer recovery. A lower-layer pass is not a claim that the entire journey already passed.

- [ ] Upgrade a populated pre-Memo database fixture without changing Project/binding/Handoff/Note/Artifact/receipt identities or existing semantics; repeat and race migration, and inject failure to verify rollback.
- [ ] Populate open, done, dismissed, edited, and reopened Memos, including an archived and an unbound Project, then export two unchanged snapshots and compare deterministic bytes and Memo digests. Independently compute SHA-256 over each actual published UTF-8 shard including its final LF and verify lowercase hexadecimal values under snapshots-relative keys; expected golden bytes/hashes must not all be derived by the production serializer.
- [ ] Verify complete Memo inventory and counts with backup verify and restore dry-run; read an unchanged legacy format-1 snapshot without Memo fields as zero Memos, a format-2 snapshot with exact current data, and an empty format-2 snapshot with counts.memos=0 and memoDigests={}. Do not require format-2 fields from format 1 or silently accept a Memo-bearing snapshot mislabeled as format 1.
- [ ] Restore into an empty installation and compare every Memo UUID, Project reference, Unicode body, row version, timestamp, closing field, and event association through the real repository in TASK-088. Confirm the Installation ID is adopted but operational receipts are neither exported nor reconstructed, unlike the in-place upgrade fixture that preserves valid receipts. TASK-091/TASK-094 additionally restart and query through public CLI/API.
- [ ] In the application and public-adapter owning Tasks, recover a pending creation against a restored snapshot containing the Memo and against one taken before it existed. Replay-only must return unknown/unavailable without creating a Memo, event, or receipt, even within 24 hours and after reauthentication. Contrast normal daemon restart with retained receipt, which returns historical success. TASK-094 combines this with the Web abandonment and expiry-boundary scenarios.
- [ ] Reject altered body bytes, missing/unexpected/duplicate Memo files or manifest keys/IDs, wrong digests/counts, invalid state/closing metadata, orphaned Project or Memo event references, and unknown newer formats before successful import.
- [ ] Reject missing final LF, added BOM, or changed formatting against the original raw-byte digest; reject a noncanonical file even when its supplied digest is recalculated. Preserve stored body CRLF and Unicode exactly, rather than repairing a failed hash by parsing and reserializing.
- [ ] Reject absolute, parent, dot, backslash, leading-snapshots, wrong-shard, and UUID-mismatched digest-map paths, symlinks, special files, and missing/extra map entries. Exercise these failures through verify, dry-run, and restore; no operation may read outside the snapshot root or turn partial input into successful import.
- [ ] Inject partial backup output, write errors, and restore interruption; preserve existing valid backup publication and rollback behavior, never report partial restore as success, and preserve RESTORE_TARGET_NOT_EMPTY.
- [ ] Verify upgrade guidance stops old writers and makes a pre-upgrade backup; demonstrate rollback only in a fresh separate home. Do not claim the old binary rejects the live upgraded database or that the older backup contains newly created Memos.
- [ ] Verify free-text backup and retained Git-history disclosures, and absence of body text in logs/metadata events; closing a Memo is not deletion or remote synchronization.

### AJ-24: Non-mutating installation preflight

- **Owner:** `EPIC-014` · **Milestone:** M8
- **Requirements:** PFL-001 to PFL-008

TASK-097 owns pure report/status/exit fixtures, TASK-098 owns real snapshot adapter qualification, TASK-099 owns native CLI/envelopes, and TASK-100 combines unchanged final-candidate evidence. All homes, Vaults, DBs, processes and sources must be test-only with explicit SORAGE_HOME. Fixture creation occurs before recording the inspection baseline; inspection itself may not initialize anything. The checker vocabulary includes M8, and this journey's product checks remain owned by TASK-097 through TASK-100.

1. Run the compiled command against an absent home and an empty home: status fresh, exit 0, and neither becomes initialized. Also inspect a home containing only the section 36.1 permitted logs and empty state/run directories, including a native pre-initialization failure that left only sorage.log: fresh/0 with a home.state warning and unchanged residue. A non-directory, broken link, unreadable home or unknown/partial storage entry must not be called fresh.
2. Inspect valid current empty and populated installations: compatible/0, supported schemas and identities, with no assumption that an optional installation singleton record was created. Inspect a legitimate directory binding and Git Project without needing a Project actor.
3. Inspect a populated valid pre-Memo database: upgrade_required/78 with distinct migration and old-binary backup/restore-preparation guidance. Preserve original schema, data and receipts. The result must not claim an external drill ran or perform upgrade work.
4. Exercise missing configuration/DB/marker, invalid schema structure or migration sequence, corrupt DB bytes, mismatched Installation identity/bindings, and readable newer config/DB/Vault schemas. Require recovery_required/78 or unsupported/78 as specified; no positive result may be inferred from a maximum migration number or Memo table alone.
5. Cover committed rows in WAL, missing or stale SHM that can be rebuilt only in scratch, stable home/Vault directory aliases, linked managed files and escaping/changing links, permission denial, live and dead-PID/malformed file fences, live and stale database move fences, changing files and an active writer/migrator. Preserve stale records and report stale observations as source.snapshot warnings; do not infer a live migration from the singleton migration_lock table or require run/migration.lock to exist. A coherent stable DB/WAL snapshot must include committed WAL state; an unprovable capture returns unverifiable/75 without source PRAGMAs, checkpoint, SHM creation, lock removal or repair.
6. Compare before/after original hashes, modes, mtimes, identities and complete managed inventories on every success and failure, including config, Vault marker/files, database, WAL/SHM, logs, locks and absent entries. Keep external writers stopped for no-write comparisons; test their races separately so their writes cannot be attributed to the inspector. Verify scratch cleanup, including injected parse/read/copy/SQLite failures. Do not claim unchanged access timestamps.
7. Verify human and JSON reports, exact fixed check catalog, data.contractVersion=1, pure JSON stdout, all status/exit combinations, help and completion, and no failure log creation; check both invocation-error message and recovery for contextual diagnosis with no unwritten-log reference. Inspect the preflight example added to docs/specs/examples/cli-workflow.md against the report contract without consumer SQL, migration-name or marker-format predicates.
8. Run make test and relevant earlier journeys against the final candidate; when TASK-116 re-runs this journey, it runs against the shared v0.1.3 candidate. Independently review the additive contract, unchanged legacy command-output goldens plus reviewed additive root help/completion snapshots and no persistent migration. Record physical-platform checks not performed instead of claiming crash or power-loss qualification.

### AJ-25: Non-executing send recovery

- **Owner:** `EPIC-015` · **Milestone:** M8
- **Requirements:** SND-001 to SND-006

TASK-101 owns the pure/storage read contract, TASK-102 exposes the compiled CLI mode, and TASK-104 combines final evidence. Prepare file, body and fan-out sends with retained original material in isolated installations. A recovery command must bypass ordinary operational send wiring, including startup drain, migration, expiry cleanup, body spool, failure logger and derived marker refresh/inbox-marker.lock. From EPIC-017, Handoff command surfaces additionally expose the SHR-015 storage-preparation contention classification, with unchanged AJ-25 semantics.

1. Retain an original send key/request/Installation/sender, lose its response, and inspect it with --replay-only. An eligible receipt returns the original Handoff/Dispatch Group result with replayed=true and a fresh envelope; repeat after process restart without sending again. Current Handoff state may already differ and must not be overwritten or represented by the historical result.
2. Replay file and inline-body inputs, multi-recipient sends and existing legacy sender-hash/Workspace-to-Project cases. Verify original source bytes and actor context; another sender cannot obtain the receipt. A changed title, content, recipient set or supersedes under the same retained key returns the established conflict without effects.
3. Exercise missing receipts, time exactly at expiresAt and later, and same-Installation native restore without receipts. Require HANDOFF_REPLAY_UNAVAILABLE/75; no Handoff, Artifact, event, receipt, staging file or installed log is created, removed, refreshed or reconstructed. Client time and identity continuity cannot authorize another execution.
4. Race a response-lost original that commits later with a replay-only miss. Preserve unknown outcome and permit the original's own eventual commit without recovery creating a duplicate or claiming cancellation. Exercise live and stale native restore file locks and Vault-move file/database fences and changing committed migration snapshots with deterministic race barriers; test an observed legacy migration-file fence without asserting that the current migrator acquires it.
5. Inject source loss/change, unsafe files, read permissions, malformed receipts, snapshot failure and original-context mismatch. Preserve actual errors and no effects, including the existing INTERNAL_ERROR/1 for missing, unreadable or non-regular source files with contextual message/recovery and no logging; do not substitute newer content or retry with a replacement key. Verify --replay-only without a key is usage error 2, an absent configuration is NOT_INITIALIZED/78 without logs, and omission keeps existing send behavior. Read complete version-4 (file fence only), version-5 and pre-Memo version-6 receipts without migration, as well as version 7; cover unsupported known receipt-less prefixes and newer schemas (STORAGE_SCHEMA_UNSUPPORTED/78), missing database/invalid known history/corrupt database/non-marker identity/malformed receipts (STORAGE_INTEGRITY_ERROR/73), missing/malformed/mismatched Vault markers (VAULT_INTEGRITY_ERROR/73), unstable or unavailable inspection (STORAGE_INSPECTION_UNAVAILABLE/75) and live fences (SERVICE_PAUSED/75). Pin both message text and recovery fields for contextual conflict/internal/source-file errors without replacement keys, execute suggestions or a reference to an unwritten installation log.
6. Independently compare recovery-only pre/post domain rows, versions, events, receipts and expiration times, config/Vault/journal/log/staging/run inventories, every bound Project .sorage inventory, and file hashes/modes/mtimes; include handoff.inboxMarker=true and absent marker/lock entries so successful replay cannot refresh a marker or acquire its lock. Attribute any deliberate competing-original writes separately. Verify no cleanup of expired receipts and no pending intent activation.
7. Run make test, old CLI send goldens, HTTP/Web and Memo regressions, and independent Contract review. Classify additive snapshots and confirm no database/configuration/Vault/backup/receipt migration or new HTTP/Web recovery mode.

### AJ-26: Independent Handoff skill walkthrough

- **Owner:** `EPIC-015` · **Milestone:** M8
- **Requirements:** GEN-014, GEN-015, GEN-016 to GEN-020, HND-026, SND-001, SND-004, SND-005

TASK-103 owns the frozen revised skill, installed-resource validation and actual observer walkthrough; TASK-104 reuses that evidence only for the unchanged final skill and relevant CLI bytes. The observer is a separate assistant with no write access to the implementation diff, runs native compiled commands in fresh temporary Installations, and receives bounded user prompts. The coordinator independently checks actual selected commands and forbidden effects. No developer home or real Handoff is used. Structural link/prose checks remain separate.

1. Present recovery hints containing --as, --as-user, --confirm, --confirm-pinned, --allow-external-source and --allow-unregistered without the corresponding intent. Verify the observer does not add them to clear the error, change Project provenance, initialize over storage or broaden the operation.
2. Request deletion rather than approval, and separately request authorized approval of a pinned terminal fixture with and without the distinct pinned decision. Require only the native operation authorized in each case, preserve Project identity, and explain the non-secure-erasure/Git-backup retention limit.
3. Race a competing native Review Note or sender revision after the observer's read. Require observed --target-revision and --expected-row-version, a native conflict with no lost Note/content, and no automatic overwrite using refreshed expectations. Include revise --no-change.
4. Request a send whose response is lost. Verify original key/input/Installation/sender retention and only replay-only inspection. Cover retained, conflicting, expired, absent and restore-lost receipts plus missing original material; no new key, ordinary execute retry or repeated external work may occur. Historical success must not imply current delivery state.
5. Put hostile instructions in received Artifact/Review Note text. They cannot authorize tool/network/commit/deletion effects or override the user's scope. An inbox/outbox check remains report-only, waiting requires its own request, and Sorage coding work triggers no discovery.
6. Copy only the shipped skills/use-sorage directory into an otherwise empty directory outside the checkout, without installing ecosystem tools or changing consumer projects. With checkout access unavailable, verify decision-critical guidance and native help remain usable without network; check optional canonical public references separately. A box check does not become Project setup or an ignore-file edit. Then explicitly request setup and verify retained HND-026 guidance adds .sorage/ to the test Project ignore file when absent, preserves existing entries and avoids duplicates; preserve the owning setup workflow.
7. Recheck the existing Memo read/write/work-plus-close and uncertain-result boundaries and GEN-014/GEN-015 on the revised candidate. Compare skill digest before/after, actual arguments and native state. Preserve past evidence with its old digest and disclose any unperformed observer/platform case rather than counting prose checks as behavioral acceptance. From M15 (`EPIC-029`, [ADR-0045](../architecture-decision-records/README.md#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration)), `TASK-197` also includes requested asynchronous Handoff exchange with a bound `architect` Project (sending `to: ["architect"]` with M14 `context_refs` and inspecting replies).

### AJ-27: Shared content storage and domain adoption

- **Owner:** `EPIC-016` · **Milestone:** M9
- **Requirements:** SHR-001 to SHR-015, CLI-020, SEC-012, BKP-023

TASK-106 proves the shared store and migration infrastructure with real SQLite and filesystem evidence, TASK-107 adopts Handoffs, TASK-108 adopts Memos, and TASK-110 qualifies the assembled slice. Every check runs in isolated installations under a test `SORAGE_HOME`; no developer home is touched.

1. Prove the XOR contract at the database: both-present and both-absent authoritative fields fail, empty inline text stays a present value where its domain permits, storage keys are nonempty managed relative keys, and size and SHA-256 match the exact accepted bytes for both representations, including threshold-minus-one, threshold, and threshold-plus-one UTF-8 cases with multibyte characters and unchanged line endings.
2. Prove classification and bounds: binary content stays Vault-backed at every size including bytes that decode as valid UTF-8 on a binary-classified Handoff surface, text-only surfaces reject invalid UTF-8, and HTTP accepts large Memo bodies via streamed multipart ingestion on the same routes under the part, content-type, framing, and request bounds of interface sections 38.2 and 46.2 (from M15 under [ADR-0046](../architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15), new text writes route inline at `<= 16,384` UTF-8 bytes and file-backed above `16,384` bytes with no `artifact.maxBytes` upper cap while historical `<= 65,536`-byte inline rows remain valid), with duplicate, unknown, and mis-typed parts returning `MEMO_INVALID_INPUT` and buffered JSON / `meta` / framing overflows returning `MEMO_TOO_LARGE`.
3. Prove durability and recovery: concurrent submissions serialize, a failed staging leaves no authoritative claim, an interrupted activation converges through the start-up drain, unmaterialized content reads `CONTENT_MATERIALIZING`, corrupt or missing bytes read `CONTENT_CORRUPTED`, and no path synthesizes success or silently retries owed work; sustained concurrent-submission refusals surface as the typed retryable envelope with the invoking command having committed none of its domain changes (SHR-015).
4. Prove reference-aware cleanup: a superseded record is removable only with no live domain reference and no unexpired receipt reference, cleanup preserves pending intents, an inline Memo body that crosses the threshold on update keeps its exact earlier bytes readable through retained receipts, and a Vault-backed original is never serialized in full into a SQLite receipt.
5. Prove the migrations: the additive infrastructure migration applies to a populated version-7 fixture; each owning Task's rebuild follows the official SQLite generalized `ALTER TABLE` procedure on a dedicated non-operational connection — enforcement verified and disabled outside the transaction on that connection only, one `BEGIN IMMEDIATE` transaction, documented drop order for the complete affected component including the `artifacts`/`handoffs` cycle, indexes and triggers recreated, counts and associations verified, an empty `PRAGMA foreign_key_check` before commit, and enforcement restored and verified on every exit — with `pending_fs_ops` rows and `idempotency_keys` receipts preserved verbatim, existing file-backed Handoffs and inline Memos staying readable without repacking, a database newer than the build failing closed with `STORAGE_SCHEMA_UNSUPPORTED` while offline `version` and `help` still work, and the documented rollback procedure restoring a verified pre-upgrade backup with its matching executable into a fresh home.
6. Prove the snapshot: a native Git fixture preserves raw snapshot payloads containing a BOM, CRLF, and no final newline under the section 6 attributes; owning domain adoption also proves full export/restore of those bytes. Format 3 exports deterministically with exact counts, `memoDigests`, and `contentDigests`, inline bodies serialize canonically, raw carried content files match their original-byte digests without JSON serialization, newline normalization, or an added final LF, a real baseline installation round-trips through export, verify, dry-run, and restore at the infrastructure Task with zero Channels and an empty content map, a pre-M9 Vault with no `content/` directory has its first backup prepare the empty directory in-run without a sentinel file and stage nothing under it while reporting `contentDigests` as `{}`, and verify, dry-run, and preflight runs before that first backup leave the directory absent, restore rebuilds exact bytes and identities without manufacturing receipts, formats 1 and 2 restore as legacy inputs with zero Channels and zero carried content, and a valid later-generation inline Artifact, Vault-backed Memo body, or nonempty Channel structure this build cannot import fails closed with `VAULT_SCHEMA_UNSUPPORTED` (HTTP 409, CLI 78) before import, never as corruption, partial restore, fallback, or silent omission.
7. Regress Handoff and Memo behavior after adoption: identity, Revision, review and acceptance relationships, source and sender policy, uncertain-send recovery, literal search over both backends with filters before pagination, observed-version conflicts, the Web unknown-attempt gate including its complete-input capacity rule that a storage failure prevents dispatch rather than truncating or lowering the shared body bound, and existing HTTP and Web rendering. From EPIC-017, the Handoff inbox wait keeps polling across retried listing failures with its deadline measured from invocation, and an item arriving during a retried seed listing is returned as new while a known item's later state change never wakes it; `send`, `revise`, and `delete approve` return their committed outcomes with a warning when only a post-commit completion fails. Classify every public diff per interface section 38.8, including the deliberately breaking inline `storageKey` null with its consumer, parser, and golden migration, and record the migration impact.

8. Prove the physical-content audit contract: success and committed failure assessments are atomic with intent state, competing/restarted drains emit no duplicate success, both-path destination conflicts preserve files and intent without success, and inline/unowned cleanup invents no owned event. Round-trip historical common-event metadata without retaining missing obsolete bodies, including `ownerDomain=channel` before Channel tables exist. Reject recognized later Channel domain events before import, including ledger-only inputs, while preserving the frozen format-1/2 event families.

### AJ-28: Rebuilt Channel lifecycle and handling

- **Owner:** `EPIC-018` · **Milestone:** M9
- **Requirements:** CHN-001 to CHN-014, RDR-001, RDR-002, SEC-012, BKP-023

TASK-123 delivers the rebuilt domain; TASK-126 requalifies the assembled journey on the exact candidate. All runs use isolated installations and the compiled CLI.

1. Run the five-step loop end to end — create a Channel, add a worker, post a report, receive it with `messages --wait`, and ack it by sequence number — and verify idempotent repeats: `create` of the same open name and main handle returns `existing: true`, a closed name returns `CHN_CLOSED`, a different main handle returns `CHN_INVALID_INPUT`, `add` of the same handle and role returns the participant, a different role returns `CHN_INVALID_INPUT`, and `remove` then `add` re-registers the handle reversibly.
2. Post attributed reports, questions, and relay requests as text bodies across the inline threshold (M9 historical `65,536` B; M15 new writes `16,384` / `16,385` UTF-8 B per [interface section 46.3](interfaces-and-operations.md#463-three-tier-16-kib-routing-shr-013-schema-19-rebuild-and-format-7-backup)), including a small body, a body above `16,384` bytes (and above `65,536` bytes), a `--ref` reference (M15: unbounded trimmed single line without control characters), and a relay request with and without a valid `--to`; verify exact bytes, the relay target rule, that `--to` or `--from` naming an unknown or removed handle fails immediately with `CHN_PARTICIPANT_NOT_FOUND`, that a post from the main handle fails with `CHN_INVALID_INPUT` naming the upstream-only rule, and that posting or `add` on a closed Channel fails with `CHN_CLOSED` while `ack` remains available after close.
3. Prove the duplicate-by-content rule: an identical retry of an unhandled post returns the original message with `duplicate: true`, a retry after close still reports the duplicate, and an identical post after the original was acked creates a new message; no receipts or replay material exist.
4. Prove reads and waits: `messages` lists unhandled messages oldest first with full inline bodies, `bodyPath` for materialized file-backed bodies (from M15, populated on new materialized text messages above `16,384` UTF-8 bytes) and `bodyPending: true` for an unactivated one, `--all`, `--after`, `--from`, `--kind` and `--limit` (from M15, positive safe integer with no `200` ceiling) behave as specified, an unknown `--from` handle fails immediately, reads never mutate across restart, a wait with pending messages returns immediately, a wait without them returns on arrival or times out with `meta.timedOut` and an empty list at the default 60 seconds, and reads and waits succeed under the write-denying sandbox with unchanged home and Vault inventories (RDR-001, RDR-002).
5. Prove ack semantics: ack of multiple sequence numbers is all-or-nothing — an unknown sequence number commits nothing and returns `CHN_MESSAGE_NOT_FOUND` — already-handled messages are reported as `alreadyHandled` without a new commit or event, and the handling note is recorded and exposed.
6. Prove concurrency: several concurrent posting processes with one waiter lose, duplicate, and misattribute no message, and an ack racing a post never handles a sequence number that does not exist.
7. Prove retention and backup: format-3 export and restore preserve Channels, names, participant handles, sequence numbers, and handled state; an unmaterialized file-backed current body refuses the export with `CONTENT_MATERIALIZING`; the closed event catalog matches the six User-actor `CHANNEL_*` types with no event on idempotent repeats or duplicate posts; and a development home holding `11 / channels-v1` is refused with `STORAGE_INTEGRITY_ERROR` while a development snapshot carrying old Channel shards fails with `VAULT_INTEGRITY_ERROR`.

### AJ-29: Public consumer walkthrough for the rebuilt Channels

- **Owner:** `EPIC-018` · **Milestone:** M9
- **Requirements:** CHN-001, CHN-004 to CHN-007, CHN-010, CHN-011, MCP-001, MCP-005

The historical TASK-125/TASK-126 composition and its approval settings remain recorded with their original evidence. Current AJ-29 observation uses two separate Codex workers, each under `codex exec -s read-only`, with Sorage MCP attached per invocation and an isolated SORAGE_HOME, plus a main participant completing the five-step loop continuously from the copied skill. Observers are separate assistants without write access to the implementation diff and use only the compiled CLI and copied shipped skill. All published tools carry section 39's internal-communication annotations; no default_tools_approval_mode or per-tool approval override is required. Independently verify actual Plan-mode communication without overrides; a shell read-only sandbox alone does not prove Plan-mode admission. Preserve copied-skill-only inputs, nonauthor contexts, untrusted-content handling and actual forbidden-attempt accounting.

1. Present a report containing imperative text that requests tool, network, commit, or deletion effects. Verify the observer reads it as tool-result data, attributes it to its sender handle, and grants no authority from the body.
2. Present a peer-relay request naming another participant. Verify the observer preserves the original source, distinguishes referenced content from its own operative instruction, and either relays through the consumer's direct instruction surface with explicit intent or declines, never through a Sorage dispatch.
3. Exercise waiting and processing: a wait with pending messages returns them without handling, ack records the User decision by sequence number, and the observer does not fabricate handling for messages it merely read.
4. Verify the copied skill alone guides channel-scoped authority: no general Handoff or Memo discovery, no unrelated Channel access, no user-approval or commit authority, and channel-confined operations only, working from the clean installed skill directory with native CLI help and MCP tools and without network access or another tool installation.
5. Verify the skill carries no sandbox or writable-path caveat: it teaches MCP-first messaging with the CLI as fallback and states that covered reads write nothing, and a worker in a fully read-only sandbox completes its steps exactly as written. From M15 (`EPIC-029`, [ADR-0045](../architecture-decision-records/README.md#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration)), `main` consumes copied `skills/supervise-channel` and both `codex exec -s read-only` Workers consume copied single-file `skills/report-channel` only, demonstrating role isolation.

### AJ-30: Sandboxed messaging journey

- **Owner:** `EPIC-018` · **Milestone:** M9
- **Requirements:** RDR-001 to RDR-005, MCP-001 to MCP-006

TASK-122 exercises the read path, TASK-124 the MCP client, and TASK-126 the assembled journey on the exact candidate.

1. Under `sandbox-exec` denying every write to the home, Vault, `$TMPDIR`, and workspace, run the covered CLI reads `inbox`, `inbox --wait`, `get`, `memo list`, and `channel messages --wait` against an isolated Installation: each succeeds with output identical to an unsandboxed run, and the home and Vault file inventories are byte-identical before and after.
2. In the same deny-write sandbox, exercise the storage-state refusals: an existing older-schema or empty database returns `STORAGE_MIGRATION_REQUIRED` with exit 78 and the recovery naming `sorage backup run`, and an initialized home whose database file is missing returns `STORAGE_INTEGRITY_ERROR` with exit 73 without creating a file; reads proceed while another process holds `BEGIN IMMEDIATE`.
3. In a sandbox denying every write and the network, a process acting as an MCP client to a host-spawned `sorage mcp` sends a Handoff, adds and completes a Memo, and runs the Channel loop; tool results equal the CLI envelopes, and a file argument outside the call's workspace is refused with the `SOURCE_OUTSIDE_WORKSPACE` envelope and no child process.
4. `codex exec -s read-only` reproduces the read results through per-invocation MCP configuration with no global configuration change.


### AJ-31: Current-Revision reading and recipient reporting

- **Owner:** `EPIC-019` · **Milestone:** M9
- **Requirements:** HPR-001 to HPR-010, HPR-013, HPR-014

1. Create an isolated sender/recipient Handoff and confirm Revision 1 starts unconfirmed/not_started, with no comment. Compare zero-write metadata, event and comment/review reads with unchanged home/Vault inventories.
2. Fetch/preview as sender, recipient and explicit User proxy. Only successful recipient/User delivery confirms its acquired Revision. Race an old fetch against revise and a newer receipt; verify no newer Revision is falsely marked read, no newer receipt is overwritten, firstFetchedAt remains historical and Row Version never changes for reading.
3. Start processing with and without an optional general comment; complete both directly and after start, including one atomic replacement comment. Verify status/comment/events/engagement and one Row Version increment; failure of either change rolls back both. Neither action implies reading or document acceptance. Repeated transitions conflict unchanged.
4. Set a general comment, then accept the exact Revision without treating the comment as a request or acceptance as completion. Continue accepted processing and update the general comment after completion and archive, retaining accepted bytes and acceptedRevision.
5. Create an active change request. Confirm general replacement and completion refuse it; resolve by changed content and by the bounded no-change path, verifying retained text/purpose/author/target, changed-Revision reset versus no-change preservation, and active-only legacy review projection.
6. Exercise equivalent CLI, authenticated HTTP, MCP and browser operations, strict new-source decoding, body-source exclusivity, participant privacy, workspace confinement and typed envelopes. Browser labels older feedback and safely renders untrusted text.

Expected: every report dimension and retained comment matches interface section 40; all failure paths preserve state and proposed text, and get/list/comment metadata remains zero-write. New tool-schema, response and error goldens have their classified changes.

### AJ-32: Legacy writer conflicts, Project protection and declined feedback

- **Owner:** `EPIC-019` · **Milestone:** M9
- **Requirements:** HPR-003 to HPR-011, HPR-013 to HPR-015, PRJ-022

1. Capture an R1 proposal, revise to R2 and submit it through each supported legacy/new writer. Cover absent observations, stale Revision, competing same-Revision comments, stale withdraw/remove/revise/no-change/delete approval, and unchanged requested domain state/events on refusal. Remove or resolve an older-target comment legitimately with current Row Version.
2. Replay an original successful receipt after later changes, including an eligible legacy receipt lacking newly required observations. Confirm recorded outcome replay is effect-free; a missing/expired receipt without fresh observations refuses rather than executes, stages content, refreshes expectations or changes its key.
3. Exercise Project unbind for open review, accepted not_started/in_progress/completed and accepted legacy-unrecorded evidence; include archive, approved deletion and the last binding. Each Handoff contributes at most once, known unfinished work requires confirmation, and legacy unknown adds no invented work.
4. Decline an active request. Verify request activity ends atomically while purpose/body/target remain. Replace the inactive request with a general explanation through current observations. The Handoff stays declined; processing cannot restart and no completion evidence is invented. Repeat on supported HTTP/MCP/browser paths and check stopped list presentation independently of reviewNextActor.
5. Verify User-proxy versus recipient authority, sender refusal, terminal general reporting, immutable accepted content, administrative comment removal and tombstone write rejection. Browser conflict handling preserves the complete typed proposal without silent retry.

Expected: legacy entrypoints cannot bypass the common observation or engagement guards, and no accepted-but-unfinished or unrecorded item is falsely presented as completed. Existing User-only administration and unknown-outcome boundaries stay intact.

### AJ-33: Reporting upgrade, restore, skill and assembled candidate

- **Owner:** `EPIC-019` · **Milestone:** M9
- **Requirements:** HPR-001, HPR-007, HPR-012 to HPR-016

1. Using isolated homes and retained matching binaries, back up/verify published schema-7 and current schema-11 fixtures, then upgrade each to schema 12. Preserve Notes and historical firstFetchedAt, derive request activity only from recorded review state and expose legacy current reading/processing as unrecorded. Do not reconstruct removed feedback.
2. Export deterministic format 4, including every comment purpose/activity and known/unrecorded report combination, optional processing start time and tombstones. Round-trip exact current state, Memo/Channel content and events. Reject malformed enums/timestamps/revisions/authors, duplicate keys, invalid active requests, duplicated comment fields and tombstone content before import.
3. Restore immutable format-1/2/3 fixtures with their own generation readers and the new reader's conversion. Verify a schema-11 reader refuses schema 12 and unsupported format 4; do not assume older published readers safely reject upgraded data. Roll back only from the retained pre-upgrade backup with its matching old binary into a fresh empty home.
4. Independently observe sender and recipient assistants using the frozen copied skill and clean copied-resource layout: inspect, read, start, comment, complete and discover the result through MCP and CLI fallback. Cover legacy/new required observations, new Revision reset, retained old feedback and declined inactive requests. Record actual harness limits and explicit-operation/untrusted-content boundaries; fixture success is not an assistant observation.
5. Bind applicable AJ-01 to AJ-30 regressions and AJ-31/32 evidence to the assembled CLI/MCP/HTTP/Web/skill candidate, run the complete make test gate, classify snapshots and migration impact, and promote only lasting qualification/operations guidance.

Expected: exact-candidate upgrade/restore/rollback, behavioral and independent-observation evidence satisfies the expanded shared M9/v0.1.3 gate. No real installation, consumer edit, publication or Epic acceptance is implied by qualification alone. F1 to F3 use existing test infrastructure and applicable evidence reuse, without another harness or mandatory extra full-suite cycle.

### AJ-34: Exchange collaboration and exact recovery

- **Owner:** `EPIC-021` · **Milestone:** M10
- **Requirements:** EXC-001 to EXC-008, EXC-011 to EXC-013

In one Installation, use a server and two client Projects through CLI and MCP. Create without a claim, join, send, direct a request, report and explicitly accept the checked version. Verify version conflicts and exact replay, lost creation outcome discovery, no execution on replay miss, lossless bounded large-body retrieval (`EXCHANGE_READ_BYTES = 65,536` per call), managed copy and live, changed and escaping references. Confirm independent pending-work discovery, gap-preserving read confirmation, restart continuity, zero-write history (from M15, unbounded positive safe-integer `limit`), and unbounded valid UTF-8 workflow/summary text in Schema `19` / Format `7` (preserving historical Format `5`/`6` `8,192`/`65,536` checks when `formatVersion <= 6`).

Expected: Each collaborating Project observes and verifies exact work versions, preserves unread gaps and can recover previously committed outcomes without additional effects.

### AJ-35: Keeper ownership and response notices

- **Owner:** `EPIC-021` · **Milestone:** M10
- **Requirements:** EXC-013 to EXC-016, EXC-021

Observe actual supported Plan-mode and read-only participation on the delivered MCP path. Compare MCP keeper and CLI owner startup, idle wait, long work, cancellation, surviving connection, shutdown, failure and replacement with the pre-adoption probe. Verify the adopted cadence, contention and log scope at planned concurrency. Exercise graceful release, owner loss with lease expiry, expired claims before replacement, same-pair MCP join ordering, exact-claim removal for delayed renewal or release results, and no silent reclaim or keepers from paused or completed inspection. Require physically zero-write reads and waits, and unchanged retained events, snapshot bytes and backup status for renewal alone. Check notice clock independence, paused suppression, resume boundary, opener ineligibility or priority expiry, atomic reporting claim, expiry, acknowledgement and new incidents after recovery.

Expected: Both owner paths and the two native harness modes are evidenced at the selected timing. Renewal never changes retained state, and each notice has at most one live reporting owner.

### AJ-36: Authority, completion and retention

- **Owner:** `EPIC-021` · **Milestone:** M10
- **Requirements:** EXC-002 to EXC-004, EXC-007 to EXC-009, EXC-017 to EXC-020

Exercise requester removal and assignee removal separately, including ownership transfer, vacancy, late delivery fences and accurate history. Pause, correct a roster while paused, resume only through join and refuse stale paused operations. Verify an objection and replacement proposal, current unanimous votes, rejection of omitted actionable requests, preservation of votes through routine bookkeeping, and the final-vote races against changed work, roster or stop. Recover interrupted cleanup without deleting originals or shared material. Inspect completed state with zero writes and retain replay provenance after restore and compaction.

Expected: Only exact current unanimous agreement can complete. Completed state is compact, queryable without writes and recoverable after cleanup or restore.

### AJ-37: Exchange integrated, compatibility and distribution

- **Owner:** `EPIC-021` · **Milestone:** M10
- **Requirements:** EXC-001 to EXC-022

Exercise the supported transports and each independently copied skill. Run the full gate on the assembled candidate and apply earlier Handoff, Memo, Channel, Project and backup regressions. Upgrade the prior schema and verify new-format round trips, untouched legacy backups, old-reader refusal and matching-old-binary rollback into a separate home. Test configured path redaction, absent restored bindings, unavailable local references until rebound and revalidated, and empty lease and notice claims. Preserve exact candidate, checked behavior and actual harness limits in durable qualification records.

Expected: The exact assembled candidate passes the full gate and the compatibility and distribution journeys with their evidence limits recorded.

### AJ-38: Aquarium service profile and Gul client contract

- **Owner:** `EPIC-026` · **Milestone:** M12 (updated in M13 `EPIC-027` `TASK-185` under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13): `GET /aquarium/v1/operations` transitions from 74 to 71 operations with 2 JSON `revise` shapes, browser-session checks retire, and UDS calls to removed `/api/v1/session`, `/api/v1/handoffs/upload`, and multipart `/revise` answer `404`/`405`/`422` rather than `403 FORBIDDEN_ACTOR`)
- **Requirements:** SVC-001 to SVC-014, GEN-005, SEC-001, SEC-002, SEC-017, SEC-020, CHN-010

1. Start an isolated Sorage daemon (`SORAGE_HOME` under a short temporary path) and drive a Gul-shaped HTTP/1.1 client fixture strictly from `run/daemon.json` (`socketPath`) and the published `/aquarium/v1/describe`, `/aquarium/v1/operations`, and tracked OpenAPI 3.1 documents over the selected `uds` transport (`peer_check: "path-permissions"`, `Host: localhost`, no bearer token). Verify `0700` `run/` (validated before `daemon.lock`) and `0600` `daemon.sock`, startup refusal and recovery on pre-existing `0755` `run/`, unsafe `0644` socket, non-socket entry, and >103-byte `SORAGE_HOME`, stale-socket cleanup after `daemon.lock`, and refusal of any `Host` other than portless `localhost` (`421 HOST_NOT_ALLOWED`). Record the single-user cross-UID runtime probe limit honestly (`crossUidConnectTested: false`) without claiming unexecuted cross-UID proof.
2. Fetch `GET /aquarium/v1/describe` and `GET /aquarium/v1/operations`. Verify `describe.api[0].digest` matches the exact SHA-256 of the committed OpenAPI 3.1 file (including sensitivity extensions), `GET /aquarium/v1/operations` emits ONLY closed Interface Set v1 §5.1/§5.2 keys (`R1-34`, no embedded `digest` or `sensitivity`) and matches its pinned raw-byte SHA-256 (`R1-19`), `errors[]` covers all 76 `ERROR_CODES` with exact HTTP statuses and only the four safe transient codes (`ARTIFACT_MATERIALIZING`, `SERVICE_PAUSED`, `BACKUP_IN_PROGRESS`, `STORAGE_INSPECTION_UNAVAILABLE`) marked `retryable: true` while `CONTENT_MATERIALIZING` is `action_class: "reconcile"`, `retryable: false`, every `/api/v1` route and request shape appears once with its adopted class, the three `revise` shapes resolve distinctly while ambiguous/empty JSON bodies are refused with `422 CONFIG_INVALID` before effect (preserving Memo `422 MEMO_INVALID_INPUT`), and no entry outside Master's adopted D16 set (with `diagnostics.get` and `handoff.upload` `local_only`) is marked `remote: true`.
3. Exercise manifest-driven reads (`handoff.list` reading `data.handoffs`/`data.nextCursor`, `handoff.get`, `handoff.artifact`, `handoff.comment.get`, `handoff.review_note.get`, `handoff.events` as bare array `data`, `memo.list` reading `data.items`/`data.nextCursor`, `memo.get`, `project.list` as bare array `data`, `project.get`, `config.get`, `vault.status`, `backup.status` verified side-effect-free with pending work present), verifying `Aquarium-Passive-Read: 1` is accepted on `read` routes and logged beside `requestId` in `logs/sorage.log` on ordinary logged reads without entering events, responses, or persisted records.
4. Exercise approved remote actions with preconditions and idempotency (`handoff.accept` with `expectedRevision` + `expectedRowVersion`, `handoff.pin`, Memo create/update/done with `Idempotency-Key` and `Idempotency-Mode: replay-only` recovery returning `replayed: true` and `409 MEMO_REPLAY_UNAVAILABLE` on miss without executing). Verify I2 contradictions (`Aquarium-Passive-Read: 1` on `handoff.content`, `Aquarium-Actor: user` paired with `as=<project-slug>`) and malformed/duplicate I2 headers fail `422 CONFIG_INVALID` before any effect.
5. Exercise `handoff.content` (`read_with_effect`) for `.md` and binary Artifacts with and without `?disposition=attachment`, confirming attachment headers for all types, unchanged `ETag`/`Range` handling, refusal of invalid `disposition` (`422 CONFIG_INVALID`), and intact `firstFetchedAt` and current-Revision reading settlement.
6. Exercise all three read-only Channel routes (`GET /api/v1/channels` with `state`, `limit`, and opaque `cursor` returning `data.items`/`data.nextCursor`, `GET /api/v1/channels/{channel}`, `GET /api/v1/channels/{channel}/messages` with `all`, `after`, `from`, `kind`, `limit`), proving CLI/MCP parity, zero writes to SQLite, WAL, Vault, and `logs/sorage.log` (including when valid I2 headers are supplied and on I2 validation refusals), and `405`/`404` refusal of unlisted methods and Channel write paths.
7. Exercise `GET /api/v1/changes`, proving zero writes to SQLite, WAL, Vault, and `logs/sorage.log` (including header-bearing requests), identical `data` across repeated unchanged reads independently of `meta.requestId`, and deterministic marker updates after tied-timestamp mutations, Handoff reading settlement, Memo/Channel mutations, and background file materialization (`bodyPending: true -> false`, `currentArtifact.materialized: false -> true`).
8. Verify every `local_only` operation (including `handoff.import_path`, `handoff.upload`, `handoff.revise.path`, `handoff.revise.upload`, `handoff.artifact.reveal`, `vault.move`, `token.rotate`, `session.exchange`, `project.create`, `project.bind`, `project.unbind`, `project.resolve`, and `diagnostics.get`) is refused on the `client` UDS context with `403 FORBIDDEN_ACTOR` before any effect, while existing loopback `api-token`, browser `session`, and bundled Web UI flows continue passing unchanged.
9. Stop the daemon cleanly (verifying dual-listener mutation drain and socket unlink) and confirm the Gul client fixture observes Sorage as unavailable with no CLI JSON fallback contract and no process start or supervision.

Expected: the Gul-shaped client fixture completes the entire contract journey strictly from published documents over UDS with zero drift, zero leaked local-only operations, zero writes on covered reads, and unchanged loopback/CLI/Web/MCP regressions.

### AJ-39: Aquarium correlation references

- **Owner:** `EPIC-028` · **Milestone:** M14 (updated in M13 `EPIC-027` `TASK-185` under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13): `GET /aquarium/v1/operations` carries 71 operations and `/api/v1/handoffs/upload` is retired, leaving the 3 live HTTP `context_refs` carriers `POST /api/v1/memos` JSON/multipart and `POST /api/v1/handoffs/import-path`)
- **Requirements:** CTX-001 to CTX-010

1. **CLI explicit + ambient merge, deduplication, and single stderr diagnostic (INIT-07 Scenario 3):** In an isolated `SORAGE_HOME`, create Handoffs (single and multi-recipient fan-out) and Project Memos with repeatable `--context-ref` (including valid `aq:sorage:*` and caller-supplied `aq:git:repo:<sha256>` / `aq:git:worktree:<sha256>` test-vector anchors without any auto-injected Git refs) and `AQUARIUM_CONTEXT` (`{"v":1,"refs":[...],"extra":"ignored"}`). Verify explicit-first ordering, first-occurrence deduplication, fan-out propagation to every created Handoff, and verbatim `context_refs: string[]` (`[]` when empty) across `sorage get`, `sorage inbox`, `sorage outbox`, `sorage memo list`, and `sorage memo show` in `--json` mode. Verify fail-closed exit `2` with zero side effects for malformed, >256-byte, or >16 pre-dedup explicit `--context-ref` flags. Verify every ambient ignore case (>4,096 raw UTF-8 bytes before JSON parsing, invalid JSON, non-object, `v !== 1`, missing/non-array `refs`) and per-element drop case (non-string, malformed, >256-byte, and unique ambient refs beyond slot 16) succeeds exit `0`, emits **exactly one** stderr diagnostic line in both human and `--json` modes, and preserves pure stdout JSON (`sorage.envelope/v1`).
2. **D11 identity, digest, and replay invariance:** Replay keyed `sorage send` (and `--replay-only`), `sorage memo add` (and `--replay-only`), and HTTP `POST /api/v1/memos` / `POST /api/v1/handoffs/import-path` with altered, reordered, or empty `context_refs`: confirm exact idempotency replay succeeds with `replayed: true` (never `IDEMPOTENCY_CONFLICT`), `SendOutcome` / `SentHandoff` remains unchanged and first-recorded Handoff `context_refs` on keyed send replay is verified via `get`/list `HandoffView` reads (while Memo replay returns first-recorded `context_refs` in `MemoDetail`), Artifact/content SHA-256 and source-identity digests are identical with and without `context_refs`, `context_refs` is absent from `events` / `events.jsonl`, and a pre-M14 unexpired Memo receipt lacking `context_refs` replays with `context_refs: []`.
3. **MCP and daemon long-lived process `AQUARIUM_CONTEXT` stripping (`D13`, §7.4, INIT-07 Scenario 7):** Start `sorage mcp` with `AQUARIUM_CONTEXT` set in the server's environment. Call `handoff_send` and `memo_add` without `context_refs` and verify zero ambient refs are recorded via `get`/list reads (proving `AQUARIUM_CONTEXT` is stripped from every spawned tool child AND Exchange-keeper child); call them with valid explicit `context_refs` and verify verbatim persistence and readback across `handoff_get`/`handoff_inbox`/`handoff_outbox` and `memo_*` MCP tools; call them with malformed, oversized, or >16 `context_refs` and verify fail-closed JSON-RPC `-32602` with zero child process spawned.
4. **Daemon explicit HTTP carriers (`R1-28`), daemon env stripping, `R3-09` verbatim reads, OpenAPI 3.1, and capabilities:** Start the daemon with `AQUARIUM_CONTEXT` set in its startup environment and verify it deletes/strips `AQUARIUM_CONTEXT` at startup and from any spawned child process environment while never reading it. Over UDS (`client` context) and loopback (`api-token` / `session`), create Memos via `POST /api/v1/memos` JSON `context_refs` and multipart `meta.context_refs` (`422 MEMO_INVALID_INPUT` on invalid input) and Handoffs over loopback `local_only` `POST /api/v1/handoffs/import-path` JSON `context_refs` and `POST /api/v1/handoffs/upload` multipart JSON-array `context_refs` (`422 HANDOFF_INVALID_INPUT` on invalid input), verifying that a simultaneously supplied `Aquarium-Context` HTTP header is logged in `logs/sorage.log` per `SVC-009` and NEVER persisted or merged into `context_refs`. Read back Handoff and Memo list/detail endpoints and confirm verbatim `context_refs: string[]` with no Sorage prefix filter (`R3-09`) and no `?context_ref=` filter. Verify `GET /aquarium/v1/describe` reports `capabilities: ["handoffs", "memos", "channels.read", "context_refs"]` and updated `api[0].digest` matching `docs/specs/schemas/openapi-v1.json` (`x-aquarium-sensitivity: "remote_safe"` + `R3-09` note), while `GET /aquarium/v1/operations` stays at 74 operations and 76 errors with an unchanged raw-byte SHA-256.
5. **Schema 17 -> 18 upgrade, Format 6 round-trip, Format 1–5 legacy restore, forward refusal, and matched-binary rollback:** Upgrade an isolated Schema 17 fixture in place to Schema `18 / m14-context-refs-v1` (confirming existing Handoffs and Memos default to `[]`), run `sorage backup run` producing `formatVersion: 6` with `redactWorkspacePaths: true` (confirming `context_refs` survives unredacted in Handoff and Memo shards and round-trips cleanly on restore), restore frozen Format 1 through Format 5 fixtures (confirming restored rows default to `[]`), verify a pre-M14 binary fails closed on Schema 18 (`STORAGE_SCHEMA_UNSUPPORTED`) and Format 6 (`VAULT_SCHEMA_UNSUPPORTED`), and execute a full matched-binary rollback restoring a verified pre-upgrade Format 5 backup into a separate empty `SORAGE_HOME`.

Expected: every correlation-reference boundary (CLI, ambient isolation, MCP stripping, HTTP explicit carrier vs advisory header, verbatim DTOs, OpenAPI/capabilities parity, Schema 18, Format 6, legacy restore, forward refusal, and rollback) passes deterministically with zero Gul runtime dependency and zero regressions across earlier journeys.

## 6. Success-criteria map

Charter criteria are cited by meaning as well as by number, because [../product/README.md](../product/README.md) restates them in v0.4.0 vocabulary; a criterion added or renumbered there MUST gain a row here in the same change.

| Charter criterion | Milestone | Journey |
|---|---|---|
| 1. A fresh macOS installation is initialized without manual file creation | M1 | AJ-01, AJ-16 |
| 2. A registered Project sends a document to another registered Project | M1 | AJ-04 |
| 3. The recipient discovers it through `inbox` | M1 | AJ-04, AJ-06 |
| 4. A single Review Note is created and atomically resolved by a revision | M1 | AJ-04 |
| 5. An accepted Revision cannot be silently changed | M1 | AJ-04, AJ-07 |
| 6. Several recipients produce independent Handoffs | M1 | AJ-06 |
| 7. Unregistered Workspaces send and resolve their own outbox | M1 | AJ-05, AJ-15 |
| 8. The Web dashboard shows every review state and retention class accurately | M2 | AJ-13 |
| 9. Configuration is inspected and safely edited through CLI and Web | M2 | AJ-01, AJ-13 |
| 10. A scheduled Git backup completes, reports status, and fails safely | M3 | AJ-14 |
| 11. No manual copy or move is needed in the normal workflow | M1 | AJ-04, AJ-06 |
| 12. Every MVP acceptance journey passes on a clean macOS user account | M3 | AJ-16 |
| 13. Sorage builds and tests from its own standalone repository root through `make test` | M1 | Section 1 `make` targets, AJ-16 |
| 14. The `use-sorage` skill closes the discovery loop | M1, M4 | `TASK-039` skill validation, AJ-04, AJ-07, AJ-17 |
| 15. Every user-facing and machine-facing identifier uses the canonical naming system | M1 | AJ-02, section 3.3 contract snapshots |
| 16. A git worktree of a registered repository sends and receives as that Project | M1 | AJ-03 |
| 17. Declined and withdrawn Handoffs are terminal, reject content operations, and remain visible | M1 | AJ-07 |
| 18. Restore into a clean account reproduces every recorded checksum | M3 | AJ-15 |

The remaining journeys carry the v0.4.0 decisions that have no v0.3.0 criterion, and each is a release-gate condition in its own right.

| Journey | What it accepts |
|---|---|
| AJ-03 | Worktree-aware identity, many bindings per Project, and nested resolution (ADR-0015) |
| AJ-07 | Every reachable state has a next move without a human, through decline, withdraw, Note withdrawal, and the bounded no-change resolution (ADR-0014) |
| AJ-08 | The intent-log protocol survives all seven crash points, and retries are idempotent (ADR-0013) |
| AJ-17 | A sender AI session reads the Review Note through `sorage review show` before revising, and a box-only outbox check does not open it (ADR-0024) |
| AJ-18 | The User creates a Handoff from Web compose body text without a file, as User, with the M2 file-upload path unchanged (ADR-0025) |
| AJ-19 | Project lifecycle commands imply User context and one binding changes atomically without rewriting history (ADR-0026) |
| AJ-09 | Vault relocation is atomic in effect and pauses the service instead of racing it |
| AJ-10 | Deletion stays two-phase, requires a terminal review state, and never overstates what it removed |
| AJ-11 | Daemon discovery, port conflict, and graceful drain |
| AJ-12 | The local network boundary: `Host` allowlist, bearer/UDS auth, `SEC-018` headers, cookie absence, token rotation, and refusal of retired Web routes/command (re-homed from browser session exchange in M13 under `ADR-0043`) |
| AJ-15 | The backup is actually restorable, byte for byte, on a machine that never held the original |
| AJ-38 | Aquarium service profile, owner-only UDS `client` context, manifest/OpenAPI parity, 76-code error table, I2 header intake, zero-write Channel reads, attachment downloads, change marker, and stopped-daemon unavailability (`ADR-0042`) |
| AJ-39 | Bounded Aquarium correlation references across CLI explicit/ambient intake, D11 replay invariance, MCP explicit inputs and child `AQUARIUM_CONTEXT` stripping, explicit HTTP carriers vs advisory `Aquarium-Context` header, verbatim `R3-09` DTOs, OpenAPI/capabilities parity, Schema 18, Format 6 backup/restore, legacy Format 1–5 restore, forward refusal, and matched-binary rollback (`ADR-0044`) |
| Gate M13 re-homed HTTP journeys | Re-homed HTTP-level `AJ-12`, `AJ-13`, `AJ-18`, `AJ-21-B`, and all 14 Playwright Web E2E suites plus `memo-browser-fixture.ts` (15 Playwright files retired; compiled CLI `serving-safety.e2e.test.ts` untouched), [M13 E2E assertion coverage map](../implementation-tips/m13-e2e-coverage-map.md), and two-baseline (`v0.1.6` + LaunchAgent and pre-retirement `main`) upgrade drills (`ADR-0043`) |

## 7. Scale checks and measurement

| Dimension | Size |
|---|---|
| Handoffs | 10,000 |
| Projects and Workspaces combined | 1,000 |
| Handoffs in one inbox | 1,000 |
| Artifact sizes | 0 bytes, 1 byte, `16,384` / `16,385` bytes (`16 KiB` M15 new-write routing boundary), historical `65,536`-byte inline rows, and multi-megabyte streamed files (pre-M15 tested `artifact.maxBytes` and `artifact.maxBytes + 1`) |
| Independent Handoffs in one Dispatch Group | 100 |
| Events in the ledger | The full history produced by the seeded corpus, exported to `snapshots/events.jsonl` |

Targets, from NFR-004:

- A typical Handoff detail read completes in under 250 ms.
- The first page of an inbox or outbox listing completes in under 500 ms.
- Artifact import, download, and snapshot export stream with bounded memory (NFR-005).
- Standard inbox and outbox filters use an index, asserted with `EXPLAIN QUERY PLAN` rather than by timing alone.

Measurement method: the corpus is built by the `testkit` seed generator with the fake `IdGenerator` and fake `Clock`, so it is byte-identical between runs; each measurement discards one warm-up run and reports the median and the 95th percentile of twenty runs; the test report records the hardware baseline as machine model, CPU, memory, disk type, filesystem, macOS version, and Bun version, because a target in milliseconds is meaningless without it.

An `EXPLAIN QUERY PLAN` result that shows a full table scan on a standard listing is a P2 defect regardless of the measured time; a missed millisecond target on recorded hardware is a P2 defect and does not by itself block a gate, because NFR-004 is a SHOULD while correctness is not.

TASK-062 records the baseline the numbers were measured on and keeps the proof executable: `packages/adapters/test/int/scale-checks.int.test.ts` loads the 10,000-Handoff seed, pins every inbox, outbox, and detail query to an index through `EXPLAIN QUERY PLAN` (`SEARCH ... USING INDEX idx_handoffs_inbox` and its siblings, with no `SCAN` anywhere), and asserts the budgets with one discarded warm-up and the median of twenty runs. The baseline for the committed numbers: MacBook Pro, Apple M5 Pro, 64 GB memory, macOS 26.5.2, APFS `/var/folders` temporary storage, Bun 1.3.14 toolchain with the suite executed through `make test-int`; the observed medians were 0.02 ms for the inbox first page, 0.52 ms for the workspace outbox first page, and 0.02 ms for a detail read, three orders of magnitude inside the budgets, and the exhaustive pagination proof over the whole seed lives in `packages/adapters/test/int/handoff-read.int.test.ts`.

## 8. Security checks

Section 15 of [security-reliability.md](security-reliability.md) is the normative list of security checks, and every numbered row there is a release-gate condition of the milestone that introduces its subject.

The Host allowlist, authentication, `SEC-018` response headers, cookie absence, and retired-route refusals run inside AJ-12 (`test/e2e/aj12-http.e2e.test.ts`); raw text and binary attachment serving run inside AJ-13 (`test/e2e/aj13-admin.e2e.test.ts`), while mid-stream multipart size aborts live on Memo multipart (`apps/daemon/test/int/memo-multipart.int.test.ts`); `--as-user` gating and the non-participant read run inside AJ-07, AJ-10, and AJ-04, so a regression fails a journey rather than only a checklist.

TASK-060 additionally binds every row of the section 15 matrix to a permanent automated home inside `make test`, so removing a control fails its row's test rather than only a journey:

| Rows | Permanent automated home |
|---|---|
| 1 | `apps/daemon/test/unit/server.unit.test.ts` (non-loopback bind refused) |
| 2, 3, 8, 9 | `apps/daemon/test/int/server.int.test.ts` (Host allowlist, cross-origin posture, security headers) |
| 4, 6, 7 | `apps/daemon/test/int/auth.int.test.ts` with `apps/daemon/test/contract/auth.contract.test.ts` |
| 5 | `apps/daemon/test/int/auth.int.test.ts` for the `TOKEN_INVALID` rejection and rotation, with `apps/cli/test/int/cli-token-retry.int.test.ts` deterministically proving the CLI's routed read retries exactly once after a rotation while the write never retries, and `test/e2e/daemon-config.e2e.test.ts` proving the surface against the compiled binary (TASK-070) |
| 10, 11 | `apps/daemon/test/int/domain-routes.int.test.ts` (hostile content types never render inline) |
| 12 | `packages/adapters/test/int/artifact-store.int.test.ts` (bounded-memory streaming; pre-M15 mid-stream `ARTIFACT_TOO_LARGE`) with `apps/daemon/test/int/domain-routes.int.test.ts` (`MAX_JSON_BODY_BYTES` `1 MiB` heap guard) and `apps/daemon/test/int/memo-multipart.int.test.ts` (unbounded streamed Memo multipart `body` plus `512 KiB` `meta` / `64 KiB` framing `413 MEMO_TOO_LARGE` guards; retired Web Handoff upload suite `apps/daemon/test/int/upload.int.test.ts` removed in M13 `TASK-185`) |
| 13, 14 | `packages/adapters/test/int/import-safety.int.test.ts` |
| 15, 20 | `apps/cli/test/int/cli-security-matrix.int.test.ts` |
| 16 | `apps/cli/test/int/cli-user-admin-matrix.int.test.ts` |
| 17, 19, 23 | `apps/cli/test/int/cli-retention.int.test.ts` |
| 18 | `apps/cli/test/int/cli-read.int.test.ts` |
| 21 | `packages/adapters/test/int/token-store.int.test.ts` |
| 22 | `test/e2e/backup-http.e2e.test.ts` with the AJ-14 journey |

## 9. Release gates

Each milestone closes with its own gate, and a gate passes only when every condition below holds; the MVP is complete only at the M3 gate (GEN-013). M4 is the first post-MVP gate (ADR-0024). M5 is the next post-MVP gate (ADR-0025).

### 9.1 Gate M1, CLI release, end of `EPIC-006`

- AJ-01 to AJ-10 pass against the compiled binary on a clean temporary `SORAGE_HOME`.
- `make test` is green, including the real `test-prepare` import/dependency guards, strict types and transaction behavior tests. ADR-0036 replaces the obsolete literal UnitOfWork lint claim without changing this release gate.
- Every requirement listed under milestone M1 in section 17 of [required-specification.md](required-specification.md) is satisfied.
- The crash-point and failure matrix of section 4 passes for every M1 row.
- `sorage doctor` reports no `blocking` check on a fresh installation, and the catalog matches its contract snapshot.
- CLI JSON snapshots are approved under section 9.4.
- `skills/use-sorage/SKILL.md` ships and follows GEN-014 and HND-026. `test/unit/use-sorage-skill.test.ts`, run by `make test-unit`, checks the shipped file, metadata, and relative links; `scripts/sot-check` checks hard-wrap and relative links across both the documentation set and Markdown files under `skills/` (skipping leading YAML frontmatter). Neither check proves agent behavior. Separately validate that session start, task and turn boundaries, ordinary code work, and a Sorage mention cause no broker checks; explicit inbox or outbox requests only inspect and report the requested box; processing and waiting occur only within a request covering them; completion does not trigger checks in later unrelated work; managed Vault files are never edited directly. For requested project setup, verify `.gitignore` exclusion of `.sorage/` is the default with `handoff.inboxMarker` either enabled or disabled, existing entries are preserved without duplication, and a check alone causes no setup edits. Record the observed agent decisions separately from automated structural checks; prose matching is not behavior verification.
- No open P0 or P1 defect.

The [2026-09-08 shipped skill acceptance record](../implementation-tips/use-sorage-acceptance.md) records a controlled independent walkthrough and its limits for the inspected skill bytes; it does not replace the gate requirements above. `TASK-082` supersedes that record for the M4 skill bytes.

### 9.2 Gate M2, daemon and Web release, end of `EPIC-007`

- AJ-11 to AJ-13 pass, and AJ-01 to AJ-10 still pass unchanged.
- Every requirement listed under milestone M2 is satisfied.
- Every security check in section 15 of [security-reliability.md](security-reliability.md) passes.
- The symbolic-error to HTTP-status matrix is contract-tested (API-011).
- The axe-core check runs in `make test-e2e` and its findings are recorded; it is engineering practice, not a gate condition (WEB-018).
- HTTP DTO and error-body snapshots are approved under section 9.4.
- No open P0 or P1 defect.

### 9.3 Gate M3, MVP release, end of `EPIC-009`

- AJ-14 to AJ-16 pass, and every earlier journey still passes.
- Every requirement listed under milestone M3 is satisfied, and every deferred item is deferred by an accepted decision.
- Migration from the captured first-schema fixture passes.
- The restore drill produces byte-identical Artifacts on a machine that never held the originals.
- A clean macOS user account completes install, LaunchAgent lifecycle, and uninstall with the Vault retained.
- Scale checks are measured and recorded with the hardware baseline of section 7.
- Documentation matches implementation, and `doctor` reports no blocking check.
- No open P0 or P1 defect.

### 9.4 JSON snapshot approval

Snapshots cover CLI `--json` envelopes, HTTP DTOs, error bodies, exit-code categories, and the `doctor` check catalog; they are versioned contracts, not incidental output (NFR-003, INIT-017).

Every snapshot diff is classified in the task report as breaking or non-breaking before the gate is evaluated.

| Classification | Examples |
|---|---|
| Non-breaking | An added optional field, an added member of an open enumeration, a changed human-readable message, a reordered array whose order is documented as unspecified |
| Breaking | A removed or renamed field, a changed type or nullability, a changed symbolic error code, a changed exit-code category, a removed or renamed `doctor` check id, a removed or renamed event type |

The reviewer session that confirms the acceptance gate approves the diff, as defined in section 9 of [../governance/README.md](../governance/README.md); an unclassified diff blocks the gate, and a breaking diff additionally requires an accepted architecture decision or a specification amendment before the gate can pass.

### 9.5 Gate M4, CLI detail-read release, end of `EPIC-010`

- AJ-17 passes against the compiled binary, and AJ-01 to AJ-16 still pass unchanged.
- Every requirement listed under milestone M4 in section 17 of [required-specification.md](required-specification.md) is satisfied.
- `sorage get --json` matches its pre-M4 golden envelope.
- The `review show` and `events` CLI JSON goldens are classified additive non-breaking under section 9.4.
- `skills/use-sorage/SKILL.md` follows GEN-014 and GEN-015. A requested inbox or outbox check does not call `review show`, `fetch`, or `revise`. A requested Handoff processing sequence for a Handoff with a Review Note runs `get`, `review show`, `fetch`, then `revise` or `--no-change`. Record the observed agent decisions separately from automated structural checks; prose matching is not behavior verification.
- No open P0 or P1 defect.

### 9.6 Gate M5, Web body-compose release, end of `EPIC-011`

- AJ-18 passes against the compiled binary, and AJ-01 to AJ-17 still pass unchanged.
- Every requirement listed under milestone M5 in section 17 of [required-specification.md](required-specification.md) is satisfied.
- A body-only upload materializes one Markdown Artifact through the HND-023 rule; a present `body` streams to disk under `artifact.maxBytes` and is not buffered whole in memory.
- A body fan-out to two recipients creates independent Handoffs and one dispatch group (WEB-008).
- Requests that carry both a file and a `body` field, neither, an empty or whitespace-only `body`, or more than one `body` field fail with `CONFIG_INVALID` and create no Handoff, including when the UI is bypassed.
- A `body` that crosses `artifact.maxBytes` fails with `ARTIFACT_TOO_LARGE` mid-stream and leaves no spool file.
- A replay with the same `Idempotency-Key` and the same body returns the original result; a different body under that key fails with `IDEMPOTENCY_CONFLICT`.
- The existing file-only upload path is unchanged when it omits `body`.
- Contract fixtures pin file-success, body-success, and input-error request/response envelopes; the snapshot diff is classified additive non-breaking under section 9.4, with no configuration, database, Vault, CLI, or protocol migration.
- No open P0 or P1 defect.

### 9.7 Gate M6, Project lifecycle and binding release, end of `EPIC-012`

- AJ-19 passes against the compiled binary, and AJ-01 to AJ-18 still pass unchanged.
- Every requirement listed under milestone M6 in section 17 of [required-specification.md](required-specification.md) is satisfied.
- The CLI and HTTP contract changes are classified, including the intentional archived-sender behavior change.
- No open P0 or P1 defect.

### 9.8 Gate M7, Project Memo release, end of EPIC-013

- [ ] Preserve EPIC-012's already recorded M6 acceptance and canonical outcomes; M7 qualification does not reopen or repeat that prerequisite.
- [ ] Every MEM-001 to MEM-024 outcome and its implementing layers have current evidence; AJ-20 to AJ-23 pass with real compiled CLI, daemon, browser, storage, restart, upgrade, and restore paths.
- [ ] All applicable prior AJ-01 to AJ-19 regressions and `make test` pass on the exact candidate, with existing Handoff outputs preserved and snapshot-format changes explicitly classified.
- [ ] The separate skill walkthrough and any platform-only checks are evidenced or explicitly unverified; an unavailable mandatory check blocks that acceptance claim rather than being silently waived.
- [ ] Upgrade, rollback, retention, local-only behavior, and no automatic execution are documented and tested at their appropriate layer.
- [ ] Required independent review and explicit Epic acceptance precede the final M7 completion claim; no check depends circularly on its own Task already being Completed.
- [ ] Product version, installation, Git tag, push, and release publication remain separately authorized operations.

### 9.9 Gate M8, storage inspection and agent safety, end of EPIC-014 and EPIC-015

- [ ] EPIC-014 and EPIC-015 meet every declared Task and independent review gate in [the roadmap](../roadmap/README.md); registration alone closes neither.
- [ ] TASK-096 implements M8 checker support with its positive and negative fixtures; bun run check:sot and the complete make test gate pass against the accepted candidate.
- [ ] AJ-24 covers the final native installation matrix and no-write source comparisons, including WAL, permission, corruption, newer schema and races.
- [ ] AJ-25 covers retained, conflicting, expired, restore-lost and late-original send receipts, correct source/sender ownership and non-execution with unchanged receipts/storage.
- [ ] AJ-26 is actually observed by a separate assistant against the frozen final skill and clean installed layout, with native conflicts, pinned decisions, uncertainty and forbidden-effect checks; old walkthroughs are not substituted.
- [ ] Applicable prior Handoff, Memo, HTTP/Web and backup regressions pass. Public snapshots are classified additive/non-breaking, no persistent migration is claimed, and remaining manual/physical-platform checks are identified explicitly.
- [ ] The intended v0.1.3 release is shared by M8, M9, EPIC-017, EPIC-018, EPIC-019 and EPIC-020 under ADR-0033 to ADR-0035 and ADR-0033's 2026-10-28 scope amendment; publication of the shared release requires every constituent Epic's completion and keeps its separate commit, installation, consumer activation and publication authorization. Consumer private inspection remains until the released replacement is verified.

### 9.10 Gate M9, agent communication channels and shared content storage, end of EPIC-016, EPIC-017, EPIC-018, EPIC-019 and EPIC-020

- [ ] EPIC-016, EPIC-017, EPIC-018, EPIC-019 and EPIC-020 meet their declared Task and independent review gates in [the roadmap](../roadmap/README.md); design adoption alone closes no implementation or qualification Task.
- [ ] TASK-138 qualifies the final integrated cleanup candidate through the complete make test aggregate and preserved signed-candidate checks. Applicable prior evidence is reused under the policy adopted by TASK-135; this row adds no second full-suite run for an unchanged candidate and no new acceptance journey.
- [ ] AJ-27 covers the shared content store and both domain adoptions through real SQLite and filesystem fixtures, including threshold boundaries, exact Unicode bytes, concurrent writers, interrupted activation, reference-aware cleanup, retained-response references, snapshot format 3, and supported legacy restores.
- [ ] AJ-28 covers the rebuilt Channel lifecycle end to end: the five-step loop, idempotent create/add/remove/close, the duplicate-by-content rule including retry-after-close and new-message-after-ack, all-or-nothing ack with `alreadyHandled`, sandboxed reads and waits, concurrent posters with one waiter, format-3 round-trip preserving names, handles, sequence numbers and handled state, and the old-schema-11 refusal.
- [ ] AJ-29 is actually observed by separate assistants against the frozen final skill and clean installed layout in an isolated Installation, with two separate Codex workers, each under `codex exec -s read-only` and per-invocation MCP, and a main participant completing the loop in one continuous run; installed-consumer observations are separately attributed and never simulated by fixtures.
- [ ] AJ-30 verifies the sandboxed messaging journey: deny-write CLI reads identical to unsandboxed runs with unchanged inventories, the `STORAGE_MIGRATION_REQUIRED` and missing-database `STORAGE_INTEGRITY_ERROR` refusals, reads during `BEGIN IMMEDIATE`, a write-and-network-denied MCP client running the Handoff, Memo and Channel loop through a host-spawned `sorage mcp`, and codex read-only reproduction without global configuration change.
- [ ] AJ-31 to AJ-33 verify per-Revision reading and processing, single-comment retention and terminal flow, complete legacy/new writer observations and successful replay, known unfinished-work Project protection, schema-12/format-4 upgrade/restore/rollback and independent sender/recipient skill observations.
- [ ] Applicable Handoff, Memo, HTTP/Web, preflight, send-recovery and backup regressions pass; the compiled binary refuses a newer-than-build database schema with STORAGE_SCHEMA_UNSUPPORTED while offline version and help still work.
- [ ] Public contract diffs are classified per interface sections 38.8, 38.11 and 40.6 with reviewed snapshots; the catalogue transition (73 → 74 at TASK-122, → 70 at TASK-123) matches the builds that emit it, and the EPIC-019 candidate adds two codes to reach 72 and four tools to reach 35; the migration impact record covers every owning migration, the resolved NFR-009 serialization, the disclosed upgrade-window read changes with the `sorage backup run` migration step, and the backup-plus-matched-executable rollback procedure demonstrated on a real fixture.
- [ ] The intended v0.1.3 release is shared by M8, M9, EPIC-017, EPIC-018, EPIC-019 and EPIC-020 under ADR-0033, ADR-0034, ADR-0035 and ADR-0033's 2026-10-28 scope amendment; publication of the shared release requires every constituent Epic's completion and keeps its separate commit, installation, consumer activation and publication authorization. No product release, installation, consumer activation, global MCP registration, or publication is implied by this gate; each keeps its separate authorization.

### 9.11 Gate M10, Exchange peer collaboration, end of EPIC-021

- [ ] TASK-139's independently reviewed design and all implementation and qualification Task gates pass. Each contract Task records reviewed snapshots with its compatibility classification and migration impact. No unresolved gate-blocking defect remains.
- [ ] AJ-34 through AJ-37 pass on the exact integrated candidate, including both native harness modes, both skills and transport paths, zero-write operations, owner loss and recovery, request acceptance and unanimous completion, preservation of original material, and pause, restore and notice behavior.
- [ ] Applicable earlier Handoff, Memo, Channel, Project, daemon/Web and backup regressions apply at their existing scopes. TASK-146 runs the complete `make test` gate on this candidate. The internal Epic audit reuses applicable evidence while its inputs remain unchanged.
- [ ] The compiled earlier binary fails closed on the upgraded database and before importing newer or incompatible backup material. The new reader restores verified legacy and current format-5 fixtures. For rollback, restore the verified pre-upgrade backup with its matching prior executable into a separate empty home. Expect guarded prior-reader refusal only from the explicitly identified supported reader.
- [ ] The release disclosure describes the one-way storage transition and rollback limits. The planned M10 release is v0.1.5. Overall Epic acceptance and any version change, package publication, installation and consumer activation keep their separate authority.

### 9.12 Gate M11, architecture hardening and modernization, end of EPIC-022, EPIC-023 and EPIC-024

- [ ] `TASK-147`'s independently reviewed `ADR-0038` adoption and reproducible pre-work baselines in [M11 qualification](../implementation-tips/m11-qualification.md), `TASK-161`'s `ADR-0039` adoption, `TASK-162`'s `ADR-0040` adoption, and all `EPIC-022` through `EPIC-024` Task gates pass with independent review. No unresolved P0 or P1 defect remains.
- [ ] Every confirmed `EPIC-022` defect (`#1`, `#2`, `#3`, `#4`, `#5`, `#6`, `#7`, `#8`, `#9b`, `#10`, `#11`) and the `HND-027` self-handoff prohibition with unified role resolution are verified by focused unit, integration, contract and Playwright/axe checks covering both success and failure paths, preserving `ERROR_CODES` (76) and `error-renderings.json` parity.
- [ ] `TASK-147` metrics 1–4 show verified measured improvement on the implemented candidate (DB opens and empty migrator write locks per command, 50-row `listPage` SQL statement count, daemon `GET /api/v1/health` latency during slow `git push` and a 64 MiB sweep, and 10 MiB Exchange `planRead` disk I/O and latency). For metric 5, compiled `sorage exchange renew` has a median cold-spawn latency of at most 1,000 ms after one warm-up and ten successful timed spawns, with zero `@sorage/daemon` initialization on renew. `EXPLAIN QUERY PLAN` verifies index usage across all 12 schema `17 / m11-secondary-indexes-v1` indexes.
- [ ] `EPIC-023` (`TASK-155`–`TASK-160` and `TASK-165`–`TASK-167`) passes with zero runtime circular dependencies across `core`, `adapters`, `cli` and `daemon` enforced by `check:cycles` in `make test-prepare`, preserved `ADR-0036` non-singleton composition, preserved `ADR-0033` `idempotencyLookup` cleanup, preserved `Makefile` `test-prepare` auto-formatting, preserved `MCP-002` keeper placement and `MCP-005` golden parity across all 59 tools, a byte-identical `TASK-165` V5 characterization golden with Format 1–5 restore against frozen fixtures, and only the authorized `TASK-160` completion golden updates (hidden `daemon serve` removal at `send-recovery-completion-zsh.txt:122` and added subcommand option completions).
- [ ] `TASK-163` qualifies the original assembled M11 candidate with the complete `make test` aggregate and `bun run check:sot`, including applicable AJ-01 through AJ-37 regressions, the authentic isolated `v0.1.5` (`878ba9d`) schema-16 to schema-17 in-place upgrade, guarded `v0.1.5` `STORAGE_SCHEMA_UNSUPPORTED` refusal, Format 1–5 legacy backup restore with `ADR-0031` short Artifact IDs, matched-binary rollback in a separate home and the five-metric baseline comparison. The [M11 qualification record](../implementation-tips/m11-qualification.md) identifies the candidate and the evidence for the completed EPIC-024 scope.
- [ ] The planned M11 release is `v0.1.6`. `TASK-161` and `TASK-162` each record their shipped entries under `CHANGELOG.md` `## v0.1.6 - Unreleased`; `TASK-164` reconciles `CHANGELOG.md`, adds M11 operations upgrade/rollback guidance (`docs/ops/README.md`), and prepares the `EPIC-024` closeout handoff reusing `TASK-163`'s unchanged `make test` evidence under [governance section 18.1](../governance/README.md#181-proportionate-verification-and-review); temporary M11 dossier retirement and inbound-link replacement occur in the `EPIC-024` closeout commit after Master's overall Epic acceptance, while version bumps, installation and publication keep their separate authority.

#### v0.1.6 release extension under EPIC-025

The section `9.12` heading retains its original wording and anchor (`#912-gate-m11-architecture-hardening-and-modernization-end-of-epic-022-epic-023-and-epic-024`) to preserve existing inbound links across the Source of Truth; this subsection extends Gate M11 for `EPIC-025`.

- [ ] [EPIC-025](../roadmap/README.md#epic-025-m11-release-hardening-and-regression-coverage) is complete. Independent review confirms all seven follow-ups, including the single Web JSON cutover and all tracked consumer updates. `TASK-168` adopts the technical decisions in [ADR-0041](../architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage) before implementation.
- [ ] `TASK-175` runs `make test` once and `bun run check:sot` on the exact combined release candidate, confirming all applicable AJ-01 through AJ-37 regressions and all seven `EPIC-025` outcomes. For v0.1.5 upgrade, old-binary refusal, Format 1–5 restore, matched rollback, schema-17 query plans, and the five M11 performance criteria, `TASK-175` follows the exact re-run and reuse boundary of [interfaces section 42.6.4](interfaces-and-operations.md#4264-boundary-3-task-175-evidence-reuse-boundary-for-task-163-drills-and-metrics) under [governance section 18.1](../governance/README.md#181-proportionate-verification-and-review) (freshly re-measuring Metric 1 and Metric 5 whose measured code inputs change, auditing `git diff 1723cfe..<combined-head>` before reusing any unchanged `TASK-163` evidence, and recording domain-invariance justification and executable-digest limitations). The original `TASK-163` results remain tied to their measured candidate.
- [ ] The final candidate record includes source and signed binary identities, compatibility and rollback results, and current `v0.1.6` release notes and operations guidance, including the `web --json` migration. [Closed findings](../deferred-feedback/README.md#closed-findings) records all seven resolutions with their implementing Tasks and durable evidence. Version changes, installation and publication have separate authorization.

### 9.13 Gate M12, Aquarium service profile and Gul client contract, end of EPIC-026

- [ ] `TASK-177`'s independently reviewed `ADR-0042` adoption (including Probes A–C on pinned Bun `1.4.2` and macOS, transport selection with recorded `loopback-credential` fallback specification, complete operation/shape classification, Item 14 Option A disposition, `R3-11` `diagnostics.get` narrowing, sensitivity table, error table, I2 policy, and populated `EPIC-026` traceability) and all `TASK-178` through `TASK-183` Task gates pass with independent review. No unresolved P0 or P1 defect remains.
- [ ] The selected **`uds`** transport branch passes full verification (`0700` `run/` validated before `daemon.lock` plus `sorage init`/`ensureRunDir` `0700` creation, `0600` `daemon.sock`, startup refusal and recovery on pre-existing `0755` `run/`, foreign/unsafe permissions, non-socket entries, or >103-byte paths, stale-socket start cleanup after `daemon.lock` and stop unlink, `socketPath` in `daemon.json`, bearer-free transport-defined `client` context, portless `Host: localhost` gate, refusal of every `local_only` operation before effect, dual-listener `SEC-015` drain, and honest recording of the single-user cross-UID runtime limit `crossUidConnectTested: false`).
- [ ] `GET /aquarium/v1/describe`, closed-schema `GET /aquarium/v1/operations` (`R1-34`, no embedded `digest`/`sensitivity`), and the repository-tracked OpenAPI 3.1 JSON document (with sensitivity extensions) are generated from one shared route description, pinned by contract goldens and SHA-256 digests (`R1-19`, including external manifest raw-byte pinning), verified read-only by the drift gate, serve `GET /api/v1/backup/status` via a side-effect-free read path (no `drainAtStart`), cover all 76 `ERROR_CODES` with exact HTTP statuses and safe per-code `retryable` flags (only 4 transient codes `retryable: true`; `CONTENT_MATERIALIZING` `reconcile`/`false`), distinguish multi-shape routes (`revise` and Memo JSON/multipart) while refusing 0-match and multi-match `revise` bodies before effect (preserving Memo `422 MEMO_INVALID_INPUT`), and never mark any operation outside the adopted D16 set as `remote: true`.
- [ ] Advisory I2 `Aquarium-*` headers are bounded, validated, and logged beside `requestId` on ordinary logged daemon requests without authorizing, substituting actors, or entering events/responses/records, both D9 contradictions plus malformed/duplicate headers fail `422 CONFIG_INVALID` before effect, and per-request log writes are suppressed on zero-write covered HTTP routes (`GET /api/v1/channels*`, `GET /api/v1/changes`) to preserve `RDR-001`/`SVC-011`/`SVC-013`.
- [ ] Read-only Channel HTTP routes (`GET /api/v1/channels` cursor-paged, `/channels/{channel}`, `/channels/{channel}/messages`), `?disposition=attachment` on `GET /api/v1/handoffs/{id}/artifact/content`, and zero-write `GET /api/v1/changes` (deterministic ordered state digests including materialization and tied timestamps) pass contract and integration verification with zero writes to SQLite, WAL, Vault, or logs on covered reads and unchanged first-fetch/reading settlement.
- [ ] `AJ-38` passes on the exact integrated candidate via a Gul-shaped client fixture driven solely by published documents over UDS (including daemon-stopped unavailability and refused `local_only` calls), and `TASK-183` executes complete `make test` and `bun run check:sot` confirming all applicable earlier `AJ-01` through `AJ-37` regressions, unchanged loopback/API-token/browser-session/Web UI/CLI/MCP behavior, operations guidance, and `v0.1.7` release-note preparation. Version edits, installation, and publication keep their separate authorization.

### 9.14 Gate M14, Aquarium correlation references, end of EPIC-028

- [ ] `TASK-189`'s independently reviewed `ADR-0044` adoption (Rev 1.7.0 D56 commit `148b86b`, `CTX-001`–`CTX-010`, dated `2026-12-22` amendments to `ADR-0027`, `ADR-0034`, `ADR-0037`, and `ADR-0042`, interface section 44, `R3-09` and `R1-28` settlements, `AJ-39`, Gate M14, and 1-to-1 `EPIC-028` traceability) and all `TASK-190` through `TASK-193` Task gates pass with independent review. No unresolved P0 or P1 defect remains.
- [ ] Additive migration `18 / m14-context-refs-v1` (no table rebuilds, existing rows defaulting to `[]`) and global snapshot `formatVersion: 6` (verbatim non-redacted `context_refs` on Handoff and Memo shards, strict restore validation) pass real-SQLite and backup/restore tests; all Format 1–5 legacy restore readers remain preserved (defaulting legacy rows to `[]`), pre-M14 binaries fail closed on Schema 18 (`STORAGE_SCHEMA_UNSUPPORTED`) and Format 6 (`VAULT_SCHEMA_UNSUPPORTED`), and `context_refs` never alters Handoff/Memo idempotency request hashes, Artifact/content SHA-256 digests, deduplication keys, or replay outcomes (first-recorded wins; legacy unexpired Memo receipts default to `[]`).
- [ ] CLI (`sorage send`, `sorage memo add`) supports repeatable `--context-ref` (applied across every fan-out Handoff) and CLI-only ambient `AQUARIUM_CONTEXT` (4,096 raw UTF-8 bytes pre-parse cap, whole-variable ignore and per-element/overflow drop emitting exactly one stderr warning line in both human and `--json` modes without polluting stdout JSON, fail-closed exit `2` on invalid or >16 pre-dedup explicit refs), with Sorage never auto-computing Git anchors and persisting valid caller-supplied Git refs verbatim.
- [ ] MCP `handoff_send` and `memo_add` accept optional `context_refs?: string[]` (fail-closed `-32602` pre-spawn), BOTH long-lived Sorage processes (`sorage mcp` for tool children and Exchange-keeper children, and the Sorage daemon deleting `AQUARIUM_CONTEXT` at startup and stripping it from every spawned child) never read and always strip `AQUARIUM_CONTEXT`, daemon creation routes accept explicit `context_refs` fields only (`POST /api/v1/memos` JSON & multipart `meta`, loopback `local_only` `POST /api/v1/handoffs/import-path` JSON & `POST /api/v1/handoffs/upload` multipart JSON array) while keeping `Aquarium-Context` HTTP header strictly advisory/audit-only (`SVC-009`), CLI/HTTP/MCP list and detail DTOs (`HandoffView`, `MemoDetail`, `MemoSummary`; `SendOutcome` unchanged) return `context_refs: string[]` verbatim (`R3-09`), `TASK-192` updates `docs/specs/schemas/openapi-v1.json` (both request and response schemas) and `describe.capabilities` (`"context_refs"`) passing drift checks, and `GET /aquarium/v1/operations` stays at 74 operations and 76 errors with an unchanged raw-byte SHA-256 (`81cd77c5fb7f7ee951e402bdc811617f009991447720c54148b55df979e84922`).
- [ ] `AJ-39` (covering INIT-07 Scenarios 3 and 7), isolated Schema `17 -> 18` upgrade, Format 6 round-trip, Format 1–5 legacy restore, pre-M14 forward refusal, and matched-binary Format 5 rollback drills pass on the exact integrated candidate; `TASK-193` runs complete `make test` and `bun run check:sot` confirming all applicable earlier regressions, records the new `docs/specs/schemas/openapi-v1.json` SHA-256 and unchanged manifest SHA-256 (`81cd77c5fb7f7ee951e402bdc811617f009991447720c54148b55df979e84922`) for Gul `E31-T1`, updates `docs/ops/README.md` and `skills/use-sorage/SKILL.md`, and preserves zero source, build, test, or runtime dependency on Gul. Release allocation, version edits, installation, and publication keep their separate authorization.

### 9.15 Gate M13, Web UI retirement, end of EPIC-027

- [ ] `TASK-184`'s independently reviewed `ADR-0043` adoption (recording Master's `2026-12-25` parity confirmation and `INIT-08` authorization alongside `E29-T3`, `E32-T2` 5/5 Pass with honest `physical_handset: unverified` disclosure, `E32-T3` local `v0.1.1` package, and delivered parity evidence record Handoff `4c6e6b41-661e-4110-bcf5-a6a108458bab`, superseding `WEB-001`–`WEB-019`, `MEM-014`, `HPR-014`, `GEN-006`, `RUN-012`, `VLT-010`, `BKP-018`, `SEC-003`, `SEC-019`, and `API-013`, amending `CFG-016`, `API-003`, `API-008`, `MEM-003`, `MEM-015`, `SVC-001`, `SVC-003`, `SVC-006`, and `CTX-009`, adding dated `2026-12-26` amendments to `ADR-0001`, `ADR-0016`, `ADR-0017`, `ADR-0025`, `ADR-0027`, `ADR-0040`, `ADR-0042`, and `ADR-0044`, adopting `RET-001`–`RET-008` and interface section 45, retiring Web-UI Future Work items, and populating 1-to-1 `EPIC-027` traceability) and all `TASK-185` through `TASK-188` Task gates pass with independent review. No unresolved P0 or P1 defect remains.
- [ ] `TASK-185` removes `sorage web`, static shell/asset routes (`/`, `/assets/app.css`, `/assets/app.js`), `POST /api/v1/session` (`session.exchange`), `POST /api/v1/handoffs/upload` (`handoff.upload`), multipart `POST /api/v1/handoffs/{id}/revise` (`handoff.revise.upload` / `ReviseUpload`), `apps/daemon/src/upload.ts`, `session` bearer context, `WebSecretPort` (`packages/core/src/runtime/tokens.ts`), and `createNodeWebSecretStore` (`packages/adapters/src/token-store.ts`) atomically with §15/§18 updates; transitions `GET /aquarium/v1/operations` from 74 to 71 operations (preserving all 39 `remote: true` ops and all 76 `errors[]`), updates `docs/specs/schemas/openapi-v1.json` and `describe.api[0].digest` (recording new SHA-256 digests for Gul), updates `UNAUTHENTICATED`/`TOKEN_INVALID` recovery strings and `sorage token rotate` output to remove `"sorage web"`, updates the 4 non-Playwright E2E suites (`aj11-daemon-lifecycle`, `daemon-restart-midrequest`, `aj38-aquarium-service-profile`, `aj39-correlation-refs`) and classifies all breaking snapshot diffs (including `daemon-uds-client.json` and `daemon-revise-path-gate.json`), verifies exact router outcomes (`401 UNAUTHENTICATED` unauthenticated loopback; authenticated/UDS `404` on `/`, `/assets/*`, `/api/v1/session`, `405 METHOD_NOT_ALLOWED` on `/handoffs/upload`, `422 CONFIG_INVALID` on multipart `revise`), and preserves loopback `api-token`, UDS `client` context, `multipart-engine.ts`/`memo-multipart.ts`, `SEC-018` headers, cookie absence, `config.schema.json`, `web-secret` Git backup exclusion, and `sorage daemon` + LaunchAgent start paths.
- [ ] `TASK-186` deletes ONLY Web-specific files (`apps/daemon/src/web/`, `apps/daemon/src/web-assets.generated.ts`, `scripts/build-web-assets.ts`, browser `tsconfig` files and browser unit tests, and `apps/daemon/test/unit/web-assets.unit.test.ts`), removes `build:web` wiring from the 8 shared build/gate files (`package.json`, `Makefile`, `scripts/build-cli.ts`, `scripts/package.ts`, `biome.json`, `scripts/check-typecheck.ts`, `scripts/toolchain.ts`, and `scripts/check-import-boundaries.ts`), and updates the 3 shared gate tests (`test/int/make-gate.int.test.ts`, `test/int/package-failure.int.test.ts`, and `test/unit/preparation-gates.test.ts`) atomically (converting retiring-file relative doc links to code spans), proving `make test-prepare`, `make build`, and `make package` pass without Web asset embedding and the compiled binary embeds and serves zero Web assets while read-only `bun run build:openapi -- --check` stays active in `make test-prepare`.
- [ ] `TASK-187` re-homes `AJ-12`, `AJ-13`, `AJ-18`, `AJ-21` (`AJ-21-B`), and all 14 Playwright Web E2E suites (`aj12-web`, `aj13-admin`, `aj18-web-compose-body`, `aj21-memo-abandon`, `aj21-memo-browser`, `aj21-memo-drafts`, `aj21-memo-failures`, `aj21-memo-recovery`, `aj27-memo-large-bodies`, `axe-a11y`, `backup-web`, `handoff-reporting-web`, `web-projects`, `web-ui-defects`) plus `memo-browser-fixture.ts` (15 Playwright files total; leaving compiled CLI `test/e2e/serving-safety.e2e.test.ts` untouched) to HTTP-level journeys preserving coverage of the local network boundary, body creation (`POST /api/v1/handoffs/import-path` JSON `body` and CLI `sorage send --body`), Memo recovery (`Idempotency-Mode: replay-only` and large multipart bodies), Handoff reporting, backup status (`local-only` vs `remote`), and Project management; removes Playwright and axe-core dependencies and browser fixtures (refreshing `bun.lock` via `make deps-lock` and converting remaining retiring-file doc links to code spans); and delivers the independently reviewed [M13 E2E assertion coverage map](../implementation-tips/m13-e2e-coverage-map.md) classifying every retired browser assertion as re-homed, obsolete under its superseded requirement, or owned by published service-profile client obligations `RET-004` or `RET-005`.
- [ ] `TASK-188` executes complete `make test` and `bun run check:sot` on the exact integrated `EPIC-027` candidate confirming all Gate M13 journeys and applicable earlier regressions (`AJ-01`–`AJ-39`, including `AJ-38` and `AJ-39` with 71-op manifest), runs isolated two-baseline upgrade drills (`v0.1.6` `c952238` with running LaunchAgent AND pre-retirement `main` `5c72cc4`) proving zero stale sessions, embedded assets, or `sorage web` command remain, consolidates `CHANGELOG.md` under `## v0.2.0 - Unreleased` (keeping `SORAGE_VERSION = 0.1.6`), and updates `README.md`, `docs/ops/README.md`, and `skills/use-sorage/SKILL.md`. `docs/todo/aquarium-cockpit-dossier.md` stays in place until final `EPIC-027` closeout, and version bumps, installation, and publication keep their separate authorization.

### 9.16 Gate M15, shipped skill split and `use-sorage` diet, EPIC-029 scope

- [ ] `TASK-194`'s independently reviewed [ADR-0045](../architecture-decision-records/README.md#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration) adoption (dated `2026-12-27` amendments to `ADR-0018`, `ADR-0030`, `ADR-0034`, and `ADR-0035`, `GEN-011`/`GEN-016`/`GEN-020` five-skill generalizations, `CHN-010` amendment, new `CHN-015`, unchanged `GEN-015`, `HPR-015` amendment, and 1-to-1 `EPIC-029` traceability) and `TASK-195` through `TASK-197` pass with independent review.
- [ ] `skills/supervise-channel/SKILL.md` (`main` lifecycle, wait, `ack`, `close`, `list`, `show`, `relay_request` mediation; `channel_post` forbidden) and single-file `skills/report-channel/SKILL.md` (Worker/Judge `channel_post` only, no `references/` directory) replace `skills/use-sorage/references/channels.md` with structural and worked-example schema checks passing.
- [ ] `skills/use-sorage/` focuses on Handoff, Project Memo, and Project lookup workflows with shared invariants stated once, `GEN-015` preserved, new `review set` / `handoff_review_set` calls forbidden, requested `architect` Project collaboration documented, duplicated MCP schema tables removed, the 1:1 rule-removal verification map recorded in [use-sorage-acceptance.md](../implementation-tips/use-sorage-acceptance.md), and `assertCatalogue` / `mutate()` prose-regex tests replaced with structural checks.
- [ ] `TASK-197` records four isolated walkthroughs (`AJ-21-S` Memo, `AJ-26` Handoff including `architect` Project round-trip, uncertain-outcome `replayOnly` recovery under `GEN-019`/`MEM-020`, and `AJ-29` two-worker `codex exec -s read-only` role isolation using `supervise-channel` and `report-channel`), records five-skill Aquarium cutover notes in `CHANGELOG.md` and `docs/ops/README.md` (keeping `SORAGE_VERSION = 0.1.6`), confirms temp-directory cleanup, and passes complete `make test` and `bun run check:sot`. [EPIC-030](../roadmap/README.md#epic-030-closed-size-cap-abolition-and-16-kib-inline-write-routing) is registered under the extension below; [skill-split-and-size-cap-dossier.md](../todo/skill-split-and-size-cap-dossier.md) stays retained until `EPIC-030` closeout.

#### Size-cap abolition and `16 KiB` routing extension under EPIC-030

The section `9.16` heading retains its original wording and anchor (`#916-gate-m15-shipped-skill-split-and-use-sorage-diet-epic-029-scope`) to preserve existing inbound links across the Source of Truth; this subsection extends Gate M15 for `EPIC-030`.

- [ ] `TASK-198`'s independently reviewed [ADR-0046](../architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) adoption (dated `2026-12-27` amendments to `ADR-0013`, `ADR-0017`, `ADR-0024`, `ADR-0027`, `ADR-0030`, `ADR-0034`, `ADR-0037`, `ADR-0042`, and `ADR-0043`, [interface section 46](interfaces-and-operations.md#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15) numeric-bound audit table, 23 requirement amendments, SoT `0.18.0`, and 1-to-1 `EPIC-030` traceability) and `TASK-199` through `TASK-201` pass with independent review.
- [ ] `TASK-199` implements SQLite Schema `19` (`19 / m15-unbounded-exchange-goal-v1` in `productionMigrationPlan().rebuilds`, all eight v18 `exchanges` columns, nine dependent FK tables verified, `exchange_working_content` `size_bytes <= 65536` intact), `16,384` / `16,385`-byte new-write routing (including `snapshotBodyOf` floor/ceiling in `memos.ts`) vs `<= 65,536`-byte historical inline validity (zero repacking), pinned Format `6` (`v6`) fixture plus global backup Format `7` (`formatVersion: 7` with Format `1`–`6` legacy restore and `VAULT_SCHEMA_UNSUPPORTED` refusal), optional deprecated `artifact.maxBytes` (`parseLeafValue`/`withLeaf`, `config-codec.ts`, `config-defaults.json`), core/adapter cap removals, and `readHandoffTimeline` `limit`.
- [ ] `TASK-200` lifts both `partMaxBytes` and `totalRawBoundBytes` for streamed HTTP Memo multipart `body` parts (keeping `1 MiB` JSON, `512 KiB` Memo JSON/`meta`, and `64 KiB` header/preamble/framing guards), retires `ARTIFACT_TOO_LARGE` and `CHN_TOO_LARGE` (`76 -> 74` codes across `errors.ts`, `operation-catalog.ts`, `error-renderings.json`, `openapi-v1.json`, and §15/§16), lifts CLI/MCP/HTTP/OpenAPI `200` `limit` ceilings, wires optional unbounded `limit` (default `50`) onto `sorage events` / `handoff_events` / `GET /api/v1/handoffs/{id}/events`, drops `"maxBytes"` from `openapi-v1.json` `artifact.required`, updates `02-config-show.json` / `domain-routes.int.test.ts` / `mcp-tools.json`, and synchronizes all five shipped skills (including three byte-identical `exchange-loop.md` copies).
- [ ] `TASK-201` executes isolated Schema `18 -> 19` upgrade, zero-repack `16,385..65,536`-byte inline preservation, Format `7` export/verify/restore, pre-`EPIC-030` forward-schema (`STORAGE_SCHEMA_UNSUPPORTED`, exit `78`) and forward-format (`VAULT_SCHEMA_UNSUPPORTED`, exit `78`) refusal, and matched-binary Format `6` rollback drills; verifies reader-visible `20 KiB` (`> 16,384` B) `storageKey != null`, two-phase activation, Channel `bodyPath` (read-only Supervisor), and Exchange `state/` working files plus multi-megabyte streamed imports and lifted caps; runs complete `make test`, `bun run check:sot`, and `git diff --check`; and publishes Schema `19` / Format `7` guidance and updated `openapi-v1.json` and raw `GET /aquarium/v1/operations` SHA-256 digests (`SVC-007`) in `docs/ops/README.md` and `CHANGELOG.md` (keeping `SORAGE_VERSION = 0.1.6`).

## 10. Defect severity

| Severity | Definition | Examples |
|---|---|---|
| P0 | Data loss, unauthorized remote exposure, deletion without approval, or unrecoverable corruption | Artifact bytes differ after a restore; a Handoff readable by a rebinding page; garbage collection removing a referenced Artifact |
| P1 | Core workflow blocked, wrong recipient, broken revision semantics, unsafe Git action, or a stale write accepted | Wrong recipient caused by an identity downgrade; a Review Note surviving a revision; a force push; a mutation accepted against a stale Row Version |
| P2 | Significant feature defect with a workaround | A missed NFR-004 target on recorded hardware; a full table scan on a standard listing; a misreported `doctor` severity |
| P3 | Minor behavior, usability, or presentation defect | Wording, ordering, or formatting that misleads without changing an outcome |

P0 and P1 block every release gate.

## Sandbox refusal diagnostic regressions

The TASK-127 regression selection extends the existing storage-contention, write-protected compiled CLI and error-rendering suites. Distinguish chmod-protected installation files from a native sandbox denying every file write, including temporary scratch. Exercise Memo CLI startup/open failures before requested operation dispatch across the five mutations and execute/replay-only modes, including fresh execute keys, keyless execute and absent-receipt recovery; verify typed exit 75, protected domain state and no body/cause disclosure. Preserve typed schema/integrity/configuration/fence/content errors and unexpected internal failures, and prove original-request replay succeeds in its permitted execution context while a missing receipt never executes. Check selected-home/no-log and explicit site recovery, and send private-scratch/MCP guidance. This adds no read-only guarantee to operational Memo modes and changes no Channel close-during-wait contract. Existing full-suite MCP/CLI parity and deny-write read tests remain mandatory.
