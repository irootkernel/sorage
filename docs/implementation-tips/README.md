# Implementation Guide

## 1. Status

This document is guidance. Normative requirements and accepted decisions take precedence.

The [Project Memo qualification map](memo-qualification.md) connects requirement owners, production paths, cross-layer checks, compatibility boundaries and unperformed platform checks for the Memo vertical slice.

The [preflight qualification map](preflight-qualification.md) connects PFL-001 through PFL-008 and AJ-24 to production paths, owning tests, the compiled native matrix, and unperformed platform checks.

The [M9 shared content qualification map](m9-shared-content-qualification.md) connects the TASK-106 common content store, migration 8 and the guarded rebuild path, the generalized operational seams, and the snapshot format-3 turn, Handoff schema-9 adoption and Memo schema-10 adoption to their production paths, contract classification, migration impact, and owning tests.

The same map's [section 12](m9-shared-content-qualification.md#12-shared-v013-candidate-qualification-task-116) records TASK-116's shared v0.1.3 candidate qualification: the exact-candidate identity that keeps the EPIC-017 observations reusable, the journey and regression map with every remaining limit, the isolated v0.1.2-to-candidate upgrade and rollback drill on the corrected procedure, and the package verification with its signing and version-string limits.

The [M9 Channel qualification map](m9-channels-qualification.md) connects the TASK-109 domain-and-storage boundary — the core Channel domain, migration 11, the coherence and preparation discipline, the five-boundary link guards, and the strict stored-receipt parsers — to its production paths and owning tests.

The [M9 Channel concurrency qualification map](m9-channel-concurrency-qualification.md) connects TASK-114's multi-process load, overlap and contention evidence, independent reconciliation, permanent compiled regression and conditional retry-policy decision to their production paths and owning commands.

The [copied-skill acceptance record](use-sorage-acceptance.md) records independent sender/recipient observations and their exact resource and harness limits. The [Handoff reporting qualification map](handoff-reporting-qualification.md) connects the common comment/processing use cases, per-Revision delivery settlement, Project protection, explicit legacy-writer observations and CLI contract classification to their owning checks.

[EPIC-020](../roadmap/README.md#epic-020-pre-release-simplification) simplifies obsolete scaffolding and assertions, Handoff database composition and repeated test preparation. Use [governance section 18.1](../governance/README.md#181-proportionate-verification-and-review) for focused verification and evidence reuse, [architecture section 16](../architecture/README.md#16-core-application-ports) for connection ownership, [the test target table](../specs/testing-and-acceptance.md#1-tooling) for executable preparation, and [interface section 40.3](../specs/interfaces-and-operations.md#403-caller-observation-replay-and-input-validation) for caller observations and replay. The roadmap alone records lifecycle.

The [M11 qualification map](m11-qualification.md) records the reproducible `TASK-147` pre-work baselines captured on unmodified `HEAD` (`f842225`), the `SchemaSurface` `"exchange"` floor-16 rationale, and the before/after verification targets for `EPIC-022` through `EPIC-024`.

The [M13 E2E assertion coverage map](m13-e2e-coverage-map.md) maps every retired Playwright test and assertion from `EPIC-027` `TASK-187` to its re-homed compiled-daemon HTTP/UDS/CLI E2E suite, its superseded requirement ID, or its published service-profile client obligation (`RET-004` / `RET-005`).

The [M13 qualification record](m13-qualification.md) records the `TASK-188` two-baseline isolated upgrade drills (`v0.1.6` with isolated LaunchAgent and pre-retirement `main` `sorage-epic028`), exact predecessor and candidate digests, published `v0.2.0` Gul contract pins, cleanup verification, and qualification limits.

The [M15 size-cap abolition qualification record](m15-size-cap-qualification.md) records the `TASK-201` isolated Schema `18 -> 19` upgrade and zero-repack drill, Format `7` export/verify/restore proof, forward refusals, matched-binary Format `6` rollback, `20 KiB` reader-visible and lifted-cap E2E coverage, updated Gul `SVC-007` SHA-256 contract pins, and honest limits.

## 2. TypeScript and toolchain

Required TypeScript posture:

- Strict mode
- No implicit `any`
- Explicit public return types
- Exhaustive discriminated-union handling
- Runtime validation at every process and persistence boundary
- Locked dependencies and a pinned runtime toolchain

TypeScript types do not replace runtime validation.

The toolchain is fixed by ADR-0016 and is not a per-Task choice:

- Exact Bun, development Node and TypeScript versions follow the [project toolchain guide](toolchains.md). Every supported command selects its managed runtime; metadata mirrors are synchronized explicitly, and missing or mismatched runtimes fail without system fallback (NFR-017). The shipped product version has one runtime source in `packages/core/src/version.ts`; preparation rejects workspace manifest or internal dependency drift, and CLI, daemon and packaging code consume that source directly (NFR-003, NFR-012).
- `bun:sqlite` as the only SQLite driver; keep actual transaction callbacks synchronous, with strict typed results, behavior tests and review as described in section 5.
- Vitest launched by the project runner under managed Node for unit, integration, contract, and compiled-binary/daemon E2E suites; native Bun and compiled regressions retain production-engine coverage. Playwright and `axe-core` were retired in M13 under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) (`TASK-187`, `RET-007`).
- `commander` as the single source of the CLI surface, so help text, JSON output, and shell completion stay in agreement.
- The `yaml` package used through its Document API rather than `parse`/`stringify`, because only the document tree preserves existing comments and key order across a write (CFG-018).
- Under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) (`TASK-185` and `TASK-186`, `RET-002`, `RET-006`), the bundled daemon Web UI, browser source tree, and Web-asset embedding pipeline are retired. The daemon runs headlessly over loopback TCP and the owner-only UDS socket serving `/api/v1` and `/aquarium/v1`, with Gul owning the human interface; `make test-prepare` retains read-only `bun run build:openapi -- --check` for the tracked OpenAPI document, while `make build` and `make package` compile `dist/sorage` directly with zero embedded Web assets.
- `bun build --compile` for release binaries, followed by ad-hoc codesigning and architecture-specific GitHub Release assets. `make package` compiles twice into scratch outputs that keep the exact `sorage` basename - the compiled binary embeds its own name, so the reproducibility probe must compare like with like - and fails on any digest mismatch. It signs `dist/sorage`, verifies that exact staged copy, and publishes the same signed bytes as `dist/sorage-v0.1.6-darwin-arm64` with a two-space checksum file and a manifest carrying the version, HEAD revision, target, asset basename, signed digest, reproducible unsigned digest, and signature mode. `make test-release` prepares the package and runs AJ-16 against the versioned candidate through a clean isolated account; missing or mismatched artifacts fail the test; a bare `make build` removes all three candidate files so unsigned output cannot retain stale release metadata.
- `make test` as the single verification gate: preparation, unit, package once, raw integration, contract, raw ordinary E2E and raw release AJ-16, in order even under `make -j`, stopping on the first failed stage. Integration and both journey selections reuse that signed candidate without another build. Standalone `make test-int` and `make test-e2e` each build a current executable; ordinary E2E excludes only AJ-16 and does no release-only signing or reproducibility work. `make build` compiles `dist/sorage` and `make package` produces the signed source-install binary and GitHub Release candidates (NFR-016).
- Record shipped outcomes in the root [CHANGELOG.md](../../CHANGELOG.md). Keep the next planned version under `Unreleased` until that version is published; do not treat the changelog as a second status authority.
- Verification is local: the same `make` targets a developer runs are the whole gate, because this repository uses no hosted continuous-integration service.

The native LaunchAgent journey runs a SHA-256-identical copy of the compiled candidate in its normal system temporary fixture. Every journey CLI invocation and generated plist uses that copy; teardown stops its unique job before removing the copy. This qualifies a temporary installation with the existing quoted-home, login-cycle, health/version and uninstall checks. Direct launchd execution from an external-volume checkout remains unqualified: observed startup blocked in the native loader before the application runtime.

Bun does not use libuv, so `F_FULLFSYNC` durability MUST be verified empirically in the foundation milestone rather than assumed.

For focused work, select existing checks and relevant failure paths under [governance section 18.1](../governance/README.md#181-proportionate-verification-and-review); no automatic impact selector is needed. Avoid repeating frozen installation for unchanged dependencies. Record exact changed boundaries, commands/results, reused evidence and its applicability in the existing handoff. TASK-138 owns the complete `make test` on the integrated EPIC-020 candidate; reuse that result for overlapping consumers and rerun evidence invalidated by later changes. Raw `bun run test:int` and `bun run test:e2e` require a current `make build` or packaged executable; raw `bun run test:release` requires current `make package` outputs and selects only AJ-16. Use them for a prepared focused selection or inside the aggregate, without an intervening build that withdraws release metadata. Packaging uses unique physical temporary scratch, deletes the second compilation after comparison and cleans scratch/staged/candidate files on failure; a successful package retains its final outputs. Independent reproducibility builds and signed-candidate checks remain.

The workspace contains four implementation packages. Under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13), `apps/daemon` is a headless local service serving `/api/v1` and `/aquarium/v1` with no bundled Web UI. Import-boundary, runtime circular-dependency (`check:cycles`), and dependency-boundary guards run inside `make test-prepare` (NFR-014); fixed package count is not a product invariant:

| Package | Contents | May import |
|---|---|---|
| `core` | Domain model, zero-cycle shared primitives (`packages/core/src/primitives/`), application use cases, versioned protocol DTOs | Nothing in this repository |
| `adapters` | SQLite, filesystem, git, macOS, HTTP, and `testkit` implementations of `core` ports | `core` |
| `cli` | `apps/cli`, argument parsing, output rendering, process wiring | `core`, allowed adapter composition modules, daemon entrypoint |
| `daemon` | `apps/daemon`, HTTP server, scheduler, garbage collection | `core`, allowed adapter composition modules |

The `apps/*` import rule is narrower than the table alone suggests: an app imports `core` application use cases and protocol DTOs and composes adapters at its entry point, and it never imports domain internals.

Database rows never leave `adapters`, and no package imports an ecosystem tool at build time or at run time (GEN-009, GEN-010).

## 3. Domain modeling

Prefer:

- Dedicated types for Project ID, Handoff ID, Artifact ID, Revision, and Row Version
- Discriminated unions for actor identity over `registered_project`, `unregistered_workspace`, `user`, and `system`
- Pure permission and transition functions
- Explicit command objects for use cases
- Explicit domain errors carrying symbolic codes
- Injected `Clock` and `IdGenerator`

Avoid:

- Boolean combinations representing invalid state
- Adapter exceptions escaping into the domain
- Public methods that partially apply a workflow
- SQL in HTTP handlers
- Filesystem operations in domain functions

Memo values and pure lifecycle calculations live in `packages/core/src/memo/memos.ts`; checked request, detail, receipt, and list contracts live in `memo-protocol.ts`. The shared use cases in `memo-commands.ts` normalize input before receipt lookup and pass execution mode separately from business request identity. After an execute-mode receipt miss, they apply `changeMemo` against the transaction's current row and retain its expectation-before-no-op ordering. Event IDs are assigned through the existing ID port only when the transition has an event. Project archival checks, compare-and-set, metadata events, and optional receipts share one SQLite write transaction; pure transitions cannot establish persistence or external work completion.

`createNodeMemoPorts` wires CLI and HTTP to the same repository and configured Installation, page size, Clock, and Project resolver. Explicit Project selection accepts an existing UUID or slug without binding access; only CLI current-directory inference invokes workspace resolution. The Memo-specific receipt namespace is disjoint from Handoffs, and the semantic hash includes operation, Installation/User, target/assertion, normalized content, field presence, and expected version. It excludes mode and transport representation. A replay returns the stored historical Memo and changed flag with `replayed=true`; transports supply their own current envelope/request ID.

Replay-only enters a fenced consistent read transaction with no exposed write methods. It samples the server Clock there and filters `expires_at > now`; it never reserves, deletes, refreshes, or reconstructs a receipt. Query-only SQLite checks, exact expiry boundaries, late original execution, and real format-2 restores with and without the original Memo cover this boundary. Execute mode may replace its own expired receipt only as part of a separately intended transaction. Unknown recovery must never switch to execute. List cursors bind the Memo namespace, Installation, resolved Project/all scope, state, literal query, page size, and immutable creation tuple.

`memo-snapshot.ts` owns the active format-2 writer and validation. The adapter reads Projects, Handoffs, Memos, and events in one SQLite read transaction; the writer hashes each Memo's exact published canonical bytes, including the final LF. Verify, restore dry-run, and restore share inventory validation, bounded regular-file reads, symlink rejection, digest checks, Project ownership, and complete version-ordered Memo history checks before import. The Memo fixtures under `packages/core/test/contract/golden/memos/` were serialized separately with Python JSON sorting and UTF-8 encoding; their SHA-256 was calculated with Python `hashlib`, independently of the production serializer. Existing format-1 bytes and Handoff error renderings remain compatibility fixtures.

The storage contract appends migration 7 (`project-memos-v1`) without rewriting migrations 1–6. It creates Project-linked Memo rows, adds nullable `events.memo_id`, and retains legacy domain rows and operational receipts on upgrade. Memo writes use synchronous transactions with compare-and-set and metadata events; summaries read bounded body prefixes and use the immutable `createdAt DESC, id DESC` order and cursor tuple, so editing or closing a Memo does not move it between pages. Tests upgrade a populated version-6 database, exercise concurrent startup and rollback, and acknowledge a repository write before an independent process restart. Process restart is not an OS crash or power-loss qualification; those platform checks remain separate and have not been performed by this test suite.

Compatibility classification: the migration is additive for existing domain data; public Memo commands and routes are not exposed by this storage layer, and existing Handoff error entries remain unchanged. Newly exported snapshots use format 2, which is breaking for old snapshot readers: manifests add `counts.memos` and `memoDigests`, Memo shards are separate files, and every exported event has nullable `memoId`. Backup verification adds the Memo count to its census and format-2 manifest report. The new reader accepts format 1 as zero Memos without altering its historical field set; future formats and format-1 backups carrying Memo data are rejected. Restore preserves original Installation identity, Memo values, and events but deliberately excludes operational receipts. `packages/adapters/test/fixtures/memo-installation.ts` provides a real restored committed-create fixture without a receipt for application recovery tests. Follow the [Memo migration contract](../specs/project-memos.md#11-backup-restore-upgrade-and-rollback) and [operations runbook](../ops/README.md#memo-storage-upgrade-and-rollback) for rollback.

## 4. Error handling

Use one internal error model:

```typescript
type AppError = {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
  cause?: unknown;
};
```

Map once into HTTP status, protocol error, CLI exit code, log level, and recovery hint, and never branch on human-readable error text.

The mapping from symbolic code to HTTP status is published in `../specs/interfaces-and-operations.md` and is verified by `make test-contract` (API-011).

## 5. Transactions

`UnitOfWork.run` in the examples below is schematic. Production uses explicit synchronous SQLite transactions, including `runInTransaction` in `packages/adapters/src/sqlite/transaction.ts`, whose callback returns `Result<T>` rather than a promise. Keep all transaction callbacks synchronous:

```typescript
interface UnitOfWork {
  run<T>(fn: (tx: Tx) => T): T;
}

const result = unitOfWork.run((tx) => {
  const aggregate = handoffRepository.getForMutation(tx, id);
  aggregate.assertRowVersion(expectedRowVersion);
  const outcome = domainOperation(aggregate, command);
  handoffRepository.save(tx, outcome.aggregate);
  eventRepository.append(tx, outcome.events);
  return outcome.response;
});
```

An awaited callback would suspend mid-transaction and let another logical transaction interleave on the same connection. Strict callback types, actual transaction/rollback tests and independent review protect this boundary and the absence of filesystem I/O. Do not claim lint proves either property: the obsolete literal `UnitOfWork.run` scanner is removed because it had no production target. Keep the independent import/dependency guards.

Filesystem I/O never happens inside a transaction: staging, hashing, and verification run before it, and renames and unlinks run after it.

Multi-step work uses the intent log, in four phases that never change order:

```typescript
// 1. Stage outside any transaction: copy, hash, size-check, fsync each staged file.
const staged = artifactStore.stage(sourcePath, stagingDir);

// 2. One transaction: domain change + intents + events, committed together.
const committed = unitOfWork.run((tx) => {
  const outcome = createHandoffs(tx, command, staged);   // artifacts written with materialized = 0
  intentLog.append(tx, outcome.intents);                 // one 'activate' per staged file
  eventRepository.append(tx, outcome.events);            // HANDOFF_CREATED
  return outcome;
});

// 3. Execute the committed intents: rename to storageKey, then fsync the parent directory.
artifactStore.execute(committed.intents);

// 4. One short transaction: mark materialized, delete the executed intents, append events.
unitOfWork.run((tx) => {
  artifactRepository.markMaterialized(tx, committed.artifactIds);
  intentLog.clear(tx, committed.intents);
  eventRepository.append(tx, activationEvents(committed));  // ARTIFACT_ACTIVATED
});
```

A crash between any two phases is recoverable, because phase 2 committed the intention before phase 3 acted on it; the drain at the next process start finishes the work idempotently.

Revise and deletion approval use the same shape, adding an `unlink` intent for the superseded path; the new Artifact always gets a new `artifact-id` segment, so nothing is ever overwritten in place.

## 6. Row Version

- Starts at 1.
- Increments exactly once per successful state-changing Handoff operation.
- Never increments on a read, on `fetch`, on preview, or on the events those produce (HND-025).
- An expected Row Version is the value the client currently holds, not the value it expects afterwards.
- Every mutation returns the new current value.
- It is enforced whenever an expected value is supplied, and it is always required for `accept` and `decline` (HND-014).
- A stale semantic mutation fails with `ROW_VERSION_CONFLICT` and is never silently retried.

The check and the write are one statement, and the driver's affected-row count is the verdict:

```sql
UPDATE handoffs SET rowVersion = rowVersion + 1, reviewState = ? WHERE id = ? AND rowVersion = ?;
```

The application asserts `changes === 1`; any other value means another writer moved the row first.

## 7. Revision

- Starts at 1.
- Increments only when the current Artifact hash changes.
- The same hash returns `NO_CONTENT_CHANGE` unless the caller invoked `revise --no-change --reason <text>`.
- A no-change resolution deactivates the change request and returns the Handoff to `awaiting_recipient` without changing Revision (REV-017); the legacy Review Note projection becomes null, but the recipient comment text and purpose remain. It is valid only from `changes_requested`, and anywhere else it fails with `NO_REVIEW_NOTE`. Use [interface section 40](../specs/interfaces-and-operations.md#40-handoff-processing-and-recipient-comment-milestone-m9) for current comment and processing semantics.
- At most one no-change resolution may occur consecutively; the counter `consecutiveNoChangeResolutions` resets to 0 on a content revision, and a second consecutive attempt fails with `NO_CHANGE_LIMIT`.
- Note, pin, archive, and deletion request never change it.
- Accept records the exact current Revision in `acceptedRevision`.

## 8. Database

- Use repository interfaces; SQL lives only in `adapters`.
- Keep migrations immutable after merge, tracked in `schema_migrations`.
- NFR-009 resolves migration serialization to the database write transaction: one `BEGIN IMMEDIATE` migration transaction holds the internal `migration_lock` table, with the schema history re-checked after serialization. The legacy `migration.lock` file is a read-only inspection signal — honor a live owner, preserve stale evidence, never acquire or delete it (architecture section 19). M8 inspection paths follow section 20 below and do not run migration.
- Open exactly one write connection per operational process, in WAL mode, with foreign keys enabled and an explicit `busy_timeout`, so concurrent writers queue instead of failing immediately. M8 inspection paths follow section 20 below and open only private copies.
- Add indexes from query requirements rather than speculatively.
- Store timestamps in UTC.
- Append events inside the same transaction as the mutation that caused them.
- Take local database snapshots with `VACUUM INTO` under `~/.sorage/state/backups/`, never by copying the live file with its WAL and SHM.
- Test the upgrade from the previous fixture; capture that fixture when the migration is written, not when the upgrade test is written.
- Do not store the API token in the database while the token file is the authority.

The finalized upgrade policy of TASK-063 covers all three versioned surfaces. The database replays the immutable migration history over the captured first-schema fixture with real v1 data and loses nothing; a failing step rolls back to the previous valid schema and start-up surfaces the thrown failure rather than serving a half-migrated database, proved in `packages/adapters/test/int/upgrade-fixture.int.test.ts`. The configuration carries `schemaVersion: 1` as its only released schema: a configuration written by an older schemaVersion would be migrated in place through the atomic store's rewrite, which retains the single `.bak` of the previous valid file, and because no schema older than 1 ever shipped the mechanism is exactly the validated rewrite path that the configuration store suite already proves byte for byte. The Vault marker never migrates: a marker whose `schemaVersion` is newer than the build fails with `VAULT_SCHEMA_UNSUPPORTED` at exit 78 and a downgrade is refused rather than attempted, because a Vault written by a newer build may contain meanings this build would silently corrupt.

## 9. Files

- Stream copies and hash while copying.
- Use unique staging names under `<Vault>/staging/<uuid>`.
- For file-backed Artifacts, treat `storageKey` as the sole Vault location authority; never reconstruct a path from a Handoff id and filename. Inline Artifacts have a null key: use the backend-neutral Artifact body ports or the readable `fetch.localPath`, following [interface section 38](../specs/interfaces-and-operations.md#38-shared-content-and-agent-communication-channels-milestone-m9).
- Sanitize stored names without changing the recorded original name.
- Follow the durability order exactly: write, `fsync(file)`, rename, `fsync(parent directory)`, then the commit that sets `materialized = 1` (VLT-022).
- Use a same-filesystem rename for activation, which is why staging lives inside the Vault.
- Mark final files read-only after import, and re-apply that mode on restore, because git does not preserve it.
- Verify the selected Handoff's Artifact ownership before body access and mutation. Verify file-path ownership against managed keys and pending intents before unlink, and remove inline or file records only through the same-transaction reference proof.
- Never recursively delete a path derived only from user input.

## 10. Config Service

Owns:

- Parsing through the `yaml` Document API, preserving comments and key order on every Sorage-mediated write (CFG-018)
- Schema validation against `../specs/schemas/config.schema.json`, with every declared default applied (CFG-020)
- Semantic validation
- `configRevision` maintenance
- Atomic persistence under `~/.sorage/run/config.lock`, held with `O_EXCL` and stale after 30 seconds or a dead pid
- Reload impact, including which fields require a daemon restart
- Redacted representation
- The ETag, computed as a content hash of the canonical file rather than from `configRevision`, because a manual edit does not bump the counter (CFG-019)

While the daemon is running it is the only Sorage writer of `config.yaml`, so every CLI write calls `PUT /api/v1/config` with `If-Match`. The CLI writes the file directly only when no daemon is running, and always under the lock; `POST /api/v1/runtime/reload` remains available for adopting an out-of-band manual edit.

An invalid change leaves the previous valid configuration active, and the single `.bak` copy is replaced only after the new content passes full validation.

## 11. HTTP handlers

Handlers, in order:

1. Validate the `Host` header against the allowlist, before routing and before anything else (SEC-017).
2. Authenticate the bearer token in constant time, whether it is the CLI token or a browser session token (SEC-003, SEC-020).
3. Replay the idempotency key when the endpoint accepts one, before the Row Version check and before the use case runs (API-012).
4. Validate transport input.
5. Build the actor context.
6. Call exactly one application use case.
7. Map the result to a protocol DTO.
8. Map errors through shared middleware, which also sets `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer` on every response (SEC-018).

Handlers contain no domain transitions and no SQL.

The seven Memo routes in `apps/daemon/src/memo-routes.ts` use the daemon's existing authentication and Host checks, security headers, and shared database connection. Their bounded raw-byte collector decodes UTF-8 once, fatally, before strict JSON and application validation. They omit the Handoff and Backup in-flight guard. Normalized, durable Memo receipts decide replay. HTTP contract snapshots in `apps/daemon/test/contract/golden/memo-http.json` classify these routes and DTOs as additive and non-breaking, with no additional migration. [ADR-0039](../architecture-decision-records/README.md#adr-0039-daemon-http-idempotency-unification-onto-core-sqlite-receipts) governs the separate Handoff and Backup HTTP replay changes. AJ-22 drives the compiled CLI and authenticated daemon through response loss, actual process restart, and a same-Installation backup restore without receipts; integration tests additionally cover malformed known-key requests, split multibyte input, concurrent mutations, exact server-clock expiry, storage errors, and a still-running original request. Recovery never converts an unavailable receipt into an execute request.

## 12. CLI

- Deterministic output, with no progress text on standard output in JSON mode.
- Warnings and human diagnostics on standard error.
- Full identifiers in JSON.
- Explicit flags over positional ambiguity, and no inference of a recipient from history.
- `--as <project-slug>` overrides working-directory resolution for a Project that has a binding, and `--as-user` selects User-admin context and records `actorKind = user`; a User-admin command invoked without it fails with `USER_CONTEXT_REQUIRED` (CLI-019, CLI-020).
- Call application use cases directly, in-process; the daemon is contacted only by `web` and `daemon` commands, where `DAEMON_UNAVAILABLE` is meaningful (RUN-003). All four workspace packages declare explicit `package.json` `exports` maps (`core` and `daemon` expose `.` -> `./src/index.ts`; `cli` exposes `.` -> `./src/main.ts`; `adapters` exposes `.` -> `./src/index.ts` without `testkit`, `./testkit` -> `./src/testkit/index.ts`, explicit `./src/<name>` subpaths for every allowlisted composition module, and explicit test-support subpaths `./src/sqlite/connection` and `./src/sqlite/migrator`). A shipped app process reaches the adapters only through its own command-port and infrastructure allowlist in `scripts/workspace.ts` (never the adapters root index, `./testkit`, test-support subpaths, or raw storage implementation modules); `check:import-boundaries` enforces the per-app allowlist and allowlist-to-exports alignment while `check:cycles` resolves internal imports against package `exports` (CLI-018).
- Drain `pending_fs_ops` at operational process start, before executing the requested command (RUN-002); M8 inspection paths and covered RDR reads bypass this writer wiring under their canonical contracts. Fresh Handoff writers must carry the caller observations from [interface section 40.3](../specs/interfaces-and-operations.md#403-caller-observation-replay-and-input-validation), including legacy review/revision/deletion writers. Preserve original input/observations/key for receipt recovery; never supply freshly loaded defaults or automatically retry a conflict.
- Implement `inbox --wait` as a poll of SQLite every `--interval` seconds, defaulting to 2, until a new inbox item appears for the resolved actor or `--timeout` seconds, defaulting to 300, elapse; a timeout exits 0 with an empty list and `meta.timedOut: true`.
- Require interactive confirmation or an explicit confirmation flag for destructive User operations, and treat `--confirm-pinned <id>` as a second, distinct confirmation that a blanket `--confirm` cannot satisfy.

Compose Handoff command ports with the existing `database` injection seam under [architecture section 16](../architecture/README.md#16-core-application-ports). The outer composition owns an acquired connection through construction; nested factories borrow it. Keep covered-read admission and caller cleanup intact, and build read ports directly instead of constructing Send-only resources. Connection reuse must preserve existing transactions, caller observations, replay, contention mapping and completion warnings.

The Memo command group is composed in `apps/cli/src/memo-commands.ts` through the shared Memo command ports. Body-file import is the narrow `memo-body-file` infrastructure adapter: it checks the regular file and byte limit before and during bounded reading, validates UTF-8 fatally, preserves accepted BOM/newline bytes, and closes its descriptor. Operating-system file failures use `MEMO_FILE_READ_FAILED`/73 separately from invalid UTF-8; the ADR-0027 clarification records the additive error mapping. Existing native operational startup recovery still runs separately; the M8 inspection paths defined below bypass that writer wiring. CLI contract snapshots in `apps/cli/test/contract/golden/memos.json` pin success, no-op, historical replay, unavailable recovery, and errors; only generated UUIDs and timestamps are normalized. The public CLI change is additive and non-breaking, reuses existing envelopes, and requires no CLI data migration. Existing Handoff goldens remain unchanged; the root help adds only the Memo group. AJ-20 drives the compiled binary in isolated homes without a daemon or AI session. The ambiguity-guidance integration test injects duplicate repository bindings into the real resolver because SQLite prevents duplicate directory rows; this is not an APFS firmlink or bind-mount qualification. Storage migration and snapshot-format compatibility remain governed by section 5 above.

The shipped skill's AJ-21-S functional review uses a frozen skill digest and fresh temporary installations, with a separate assistant actually responding to read-only, record-only, work-plus-close, failed-work, changed-Memo, hostile-text, and retained/expired/restore-missing recovery requests. A wrapper invokes the compiled CLI with explicit `SORAGE_HOME` and records command arguments and results; it does not simulate Memo behavior. Fixture work creates a bounded output, returns a verification failure, or makes a real competing CLI update before the closing reread. Expiry is injected into the isolated receipt table, while restore uses native backup/restore into an empty home. The coordinator independently compares rows, events, receipts, work invocation counts, and forbidden-effect sentinels before accepting the observer's report. Keep private request identities and runtime traces local. Structural skill tests check packaging and links only; they cannot prove these agent decisions. If the skill changes during the walkthrough, disclose the mixed target and repeat the affected acceptance on fresh fixtures with the final skill frozen.

The nine-case functional walkthrough observed storage without imperative-body execution, explicit verified work followed by a checked-version close, open state after failure or changed instructions, and no action from hostile text. Retained recovery returned a historical receipt; expired and restored receipt misses returned unavailable with identical Memo/event/receipt inventories before and after investigation. The observer made no execute fallback or replacement key, and work counters showed no repeated execution. Installation identity was read before new mutations. These observations qualify the exercised prompts and frozen skill; they are not a guarantee about every future model response or a substitute for the work's own authorization and verification.

## 13. Web (retired in M13 under ADR-0043)

The bundled browser Web UI (`apps/daemon/src/web/`), `sorage web`, `POST /api/v1/session`, and Web-only Handoff upload routes were retired in milestone M13 under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) (`EPIC-027`, `TASK-185` through `TASK-187`). Interactive human workflows moved to Gul over the Aquarium service profile (`/aquarium/v1/*` and `/api/v1/*` over owner-only UDS), and the client recovery, conflict-draft preservation, Handoff reporting honesty, and safe untrusted rendering rules formerly owned by `MEM-014` and `HPR-014` now live normatively as published service-profile client obligations `RET-004` and `RET-005` in [interface section 43.7](../specs/interfaces-and-operations.md#437-idempotency-wire-recipe-and-memo-client-recovery-obligations-r1-14-r2-20) and [section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014).

`AJ-21-B` and all 14 retired Playwright Web E2E suites plus `memo-browser-fixture.ts` were re-homed in `TASK-187` to pure compiled-daemon HTTP/UDS/CLI E2E journeys with zero Playwright or `axe-core` dependency; [the M13 E2E assertion coverage map](m13-e2e-coverage-map.md) maps every retired browser assertion to its re-homed test, superseded requirement ID, or published client obligation (`RET-004`/`RET-005`). The daemon retains `SEC-018` security response headers (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`) and zero cookies on every response, and the separate `AJ-21-S` skill walkthrough remains intact.

## 14. Git adapter

- Direct execution with argument arrays and an explicit working directory, never a constructed shell string.
- Batch-mode environment on every invocation: `GIT_TERMINAL_PROMPT=0` and SSH `BatchMode=yes`, so a missing credential fails with `GIT_AUTH_REQUIRED` instead of blocking on a prompt (BKP-025).
- A 60-second timeout and bounded captured output on every invocation.
- Stable machine-readable output where git offers it.
- Detect an in-progress git operation before starting a backup run.
- Stage exact managed pathspecs, and decide whether to commit with `git diff --cached --quiet` over those pathspecs (BKP-024).
- Push with `--atomic`, fast-forward only; never force push, rebase, merge, or resolve a conflict.
- Verify at Vault initialization and again in `backup verify` that `.gitattributes` carries the managed entries and that `core.autocrlf` is `false` in the Vault repository (BKP-022).
- Never modify global git configuration.
- Record snapshot, commit, and push phases separately in `backup_runs`.

## 15. Logging and diagnostics

Every operational Sorage process, CLI and daemon alike, excluding the M8 inspection paths below, writes structured JSON logs to `~/.sorage/logs/sorage.log` under the configured rotation, defaults the CLI level to `warn`, may redact paths, and never logs a token (RUN-009).

Every HTTP request carries a UUID request id, and the same field appears on the log lines it produces.

`doctor` returns a stable check catalog that is part of the versioned CLI JSON contract: every check has a canonical dotted `id`, a `severity` of `ok`, `warning`, or `blocking`, a `message`, and an optional `recovery`, and the exit code is 0 when no check is `blocking` (INIT-017).

```json
{
  "checks": [
    {
      "id": "vault.marker",
      "severity": "ok",
      "message": "Vault marker is valid"
    }
  ]
}
```

The catalog is owned normatively by `../specs/interfaces-and-operations.md`, and it is milestone-scoped: the M1 snapshot carries only the M1 check identifiers, and a later identifier appears when its milestone is reached.

Changing an existing identifier or its severity semantics is a contract change, because both are as stable as any other public JSON field.

## 16. Testing

Every test and every manual check points `SORAGE_HOME` at a temporary directory, and no test may touch the developer's real `~/.sorage` (INIT-015).

Use an isolated temporary home, Vault, git repository, and database per test, created and removed by the harness rather than shared between cases.

`testkit` lives in `adapters` and is owned by the foundation Epic before any test depends on it; it provides the fake `Clock` and `IdGenerator`, the fault-injection filesystem adapter that reproduces the enumerated crash points, the fault-injection git adapter, disk-full and read-only-Vault injection, bare-remote plus clone git fixtures, and the ten-thousand-Handoff seed generator.

Use the `make` targets rather than inventing parallel commands: `make test-prepare` for format, lint, typecheck, the Bun and product version assertions, the runtime circular-dependency guard (`check:cycles`), and the dependency-boundary guard; `make test-unit`; `make test-int`; `make test-contract`; `make test-e2e`; `make test-release`; and `make test` as the single gate. The lint step runs Biome with `--error-on-warnings`, so a lint warning fails `make test-prepare` and stops `make test` before any test stage runs.

Those same targets run on the developer's macOS machine, so a check that cannot run on macOS cannot be a gate.

## 17. Ecosystem integration

- Sorage is a standalone repository and builds, tests, and packages from its own root; no ecosystem tool is a source dependency of any package (GEN-009, NFR-013).
- The development workflow binds to Aquarium, Podway, Mulgae, Gaori, and Sanho in exactly one place, `AGENTS.md` at the repository root; nothing under `packages/` or `apps/` references them.
- Discovery ships as `skills/use-sorage/SKILL.md` in this repository from milestone M1, and Sorage adds no handler to Aquarium and requires no change to it (GEN-011).
- The skill follows the explicit-request policy in GEN-014: checks report results, Handoff processing and waiting require requests covering that work, and unrelated tasks never trigger discovery. Managed Vault files must never be edited directly. Requested Sorage project setup ensures `.sorage/` is ignored in `.gitignore` by default, preserving existing entries and avoiding duplicates (HND-026); the CLI does not automatically edit that file.
- The named interoperability seam is the Podway `ExternalReference` artifact slot: another tool records a Handoff UUID there and resolves it through the public `sorage` CLI or the local API, never by importing a Sorage package.
- Sorage adopts the ecosystem Markdown rules voluntarily: no hard-wrapped prose, and every relative link resolves (NFR-015).

## 18. Package selection

The runtime and verification dependency choices follow ADR-0016 and its amendments (including [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13), which retired the bundled Web application and [ADR-0040](../architecture-decision-records/README.md#adr-0040-separated-web-ui-assets-with-minimal-build-time-embedding) embedding pipeline in M13).

| Package | Why this one |
|---|---|
| `bun:sqlite` | Ships with the pinned runtime, is synchronous, and embeds into a compiled binary with no native module |
| `commander` | One declaration produces help text, parsing, and shell completion, which keeps CLI-001 and CLI-015 in agreement |
| `yaml` | Its Document API is the only practical way to preserve comments and key order across a configuration write (CFG-018) |
| `vitest` | The ecosystem-standard runner, launched under managed Node for unit, integration, contract, and compiled-daemon E2E suites (`playwright` and `axe-core` were retired in M13 under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) / `RET-007`) |

Any addition to this set is a material change and MUST satisfy: active maintenance, TypeScript support, a small runtime surface, deterministic behavior, a clean security history, streaming support where it handles Artifact bytes, testability, and no adapter type leaking into `core`.

## 19. Task implementation report

Every Task report includes:

```text
Task ID
Milestone
Task class
Requirements
Design Gate impact
Files and packages changed
Schema changes
Protocol changes
Snapshot diff classification
Tests added
Failure paths tested
Manual checks
Reviewer verdict
Known limitations
SOT changes
```

`Snapshot diff classification` is `breaking`, `non-breaking`, or `not applicable`, and it is mandatory for a Contract Task. `Design Gate impact` is `Not required` while no Design Gate registry is enrolled, with the reason recorded once in the roadmap header.

## 20. M8 implementation and qualification guidance

The normative contracts are [preflight](../specs/interfaces-and-operations.md#36-installation-preflight-milestone-m8), [send recovery](../specs/interfaces-and-operations.md#37-send-replay-only-and-agent-policy-milestone-m8), PFL-001 through PFL-008, SND-001 through SND-006, and GEN-016 through GEN-020. Delivery status belongs only to [the roadmap](../roadmap/README.md); the technical qualification summary below does not grant acceptance, installation or publication.

Implement TASK-096's checker support first and test M8 acceptance plus invalid milestone, missing coverage, forward dependency and reverse-index failures; do not bypass existing checks. Keep TASK-097 pure, qualify actual filesystem/SQLite snapshot behavior in TASK-098, expose the command only in TASK-099, and combine final native candidate evidence in TASK-100. No owning Task needs a later Task to satisfy its own gate. All implementation uses the existing pinned Bun and package boundaries.

Preflight and send recovery must select inspection wiring before operational bootstrap, migration, intent drain or failure logging. Reuse a coherent copy of main DB and committed WAL with validated original identity/hash/inventory before and after capture. Scratch work stays outside selected home/Vault; do not reuse the normal connection factory on original storage. Exercise denied reads and active writers rather than assuming readonly or query_only alone prevents journal/shared-memory effects. Tests must compare original contents, permissions, modification times, identities and entries, including absent files that must remain absent; access timestamps are outside the promised proof.

TASK-101 must read existing send receipts without the expiry-deleting lookup, exclude mode from business hashing, preserve sender/legacy registration rules, and compute body hashes without a spool. TASK-102 must choose that path before ordinary send startup. Cover eligible expiry strictly greater than lookup time, missing/expired/restore-lost receipts, competing late originals, corrupted receipts, moved context and changed file bytes. Replaying a receipt is not completing a pending Artifact intent. Preserve old defaults and HTTP/Memo behavior; no schema, receipt export or generic recovery service is required.

TASK-103 owns the actual skill revision and AJ-26 observer run. Use a fresh separate assistant with no write access to the implementation diff, a frozen source skill digest and the exact AJ-26 step-6 layout copied outside the checkout. Give it real native fixtures and bounded user intents, then independently inspect selected command arguments, state, versions and forbidden-effect sentinels. Prose matching and old acceptance records cannot establish the new decisions. Retain only appropriate canonical qualification summaries in tracked documents; local runtime identities and paths are not durable evidence. TASK-104 reuses owning evidence only while its exact skill/CLI candidate is unchanged, and records any unperformed manual or physical-platform qualification explicitly.

The resource test copies only the shipped skill directory outside the checkout and resolves every local resource within that copy. Optional public reference owners are checked separately; neither network nor checkout access is needed for the policy and native CLI help. This packaging check does not prove an agent's behavior. AJ-26 separately observes hinted flags, distinct pinned deletion intent, observed versions for Review Notes and both revise modes, original-request send recovery, hostile content, requested setup and Memo regressions. Sender reads must detect a changed get/Note/fetch snapshot as well as a later native conflict. A recipient's own first fetch may set firstFetchedAt and record an event, but never changes Revision or Row Version. Do not attribute a changed version to fetch or refresh expected versions to bypass a conflict. Preserve old acceptance records at their original digests until an independent frozen-candidate walkthrough supplies new observations.

The [dated M8 independent observations](use-sorage-acceptance.md#m8-independent-observations-2026-10-17) record the frozen skill and binary, actual AJ-26 decisions and qualification limits while preserving the earlier historical record.

### Integrated M8 source qualification

The initial 2026-10-17 assembled-source qualification passed the canonical `make test`: 1,519 tests, comprising 590 unit, 682 integration, 96 contract and 151 E2E. This includes 23 compiled preflight cases for AJ-24, 37 compiled send-recovery cases for AJ-25, AJ-16 packaging and applicable earlier Handoff, Memo, authenticated HTTP/Web and backup regressions. The gate builds the package, compares two unsigned compilations and verifies the ad-hoc signature; a separate duplicate build is unnecessary.

Correction requalification passed all three native LaunchAgent tests with default TMPDIR and all three with external TMPDIR. Both fresh full-gate attempts were interrupted in unchanged RAM-disk integration setup; neither is a passing full gate. At Master’s direction, the remaining verification excluded only packages/adapters/test/int/disk-full.int.test.ts: 679 integration, 96 contract and 151 E2E tests plus packaging passed, reusing the prior preparation and unit results for unchanged code. This scope-limited qualification was accepted by Main under delegated Task authority and does not claim a full make test pass. Overall Epic acceptance is recorded in [the canonical roadmap](../roadmap/README.md#epic-015-safe-handoff-recovery-and-agent-policy); no disk-full fixture or host-service change is included.

The [36 independent AJ-26 observations](use-sorage-acceptance.md#m8-independent-observations-2026-10-17) remain applicable because the copied skill, relevant functional source and freshly packaged native binary match their qualified bytes. Compare actual skill and executable hashes before reusing owning-Task observations; Git revision is recorded separately in the package manifest. A changed skill or relevant CLI/runtime input requires reassessing affected evidence. Structural copied-resource tests remain packaging checks, separate from observed agent decisions.

The assembly preserves the accepted preflight prerequisite and its inspection boundary. A preflight `upgrade_required` report can coexist with eligible historical send recovery from a supported older schema without migration; the report alone does not establish recovery readiness. Replay-only results remain historical and missing evidence remains unknown. Native same-Installation backup/init/restore/rebind checks preserve identity but lose operational receipts; they do not constitute an old-binary restore drill. Send recovery's physical no-write checks do not apply to Memo's existing operational SQLite and error-log effects. The public additions are classified additive/non-breaking, with ordinary send, HTTP/Web and Memo defaults preserved and no database, configuration, Vault, backup or receipt migration.

Native LaunchAgent qualification now uses a byte-identical executable in an ownership-capable macOS system temporary fixture chosen independently of inherited TMPDIR, with native plist user-ownership and 0644-mode checks. Earlier normal-TMPDIR success was environment-specific: an external-volume run was rejected at bootstrap for plist ownership/permissions. This is separate from direct external-checkout startup's pre-JavaScript dyld `__open` loader stall, which remains unqualified. Fresh-OS installation, old-binary restore and power-loss checks were not performed. Controlled assistant observations do not guarantee future decisions, and fixture-provided homes do not establish independent host selection. The source remains unreleased; installation, consumer activation and publication require separate authorization.

## 21. EPIC-017 skill re-observation

TASK-115 rewrote the shipped `use-sorage` skill's Channel and Handoff guidance for EPIC-017 and re-observed both journeys end to end. The [dated EPIC-017 independent observations](use-sorage-acceptance.md#epic-017-independent-observations-2026-10-23) record the frozen candidate, each copied-skill digest and the manifest hash, the binary digest, the gate, the method, the strict-rule and re-judged per-step outcomes, the scoped sessions, the auxiliary inaccuracies with counts, the forbidden-effect and native-state checks, and the limits. Acceptance there is per-step fulfillment across run 5 and the scoped sessions, not one failure-free continuous run.

Those observations are bound to the exact observed bytes: reuse them only while the complete copied-skill manifest, the binary SHA-256 and the relevant CLI bytes are identical. A changed skill file or relevant CLI byte invalidates the affected journey, and the reusing Task repeats it.

## 22. MCP-first skill qualification

The shipped skill teaches MCP-first messaging, native CLI fallback and the five-step Channel loop, while keeping explicit-request scope, untrusted content and domain-specific recovery. Its copied resource checks compare all 31 tool names and published property contracts to the independent MCP golden and retain the executable-derived Channel CLI catalog check. Verified temporary mutations demonstrate that the checks reject stale names, properties, caveats, errors and broken examples; these checks establish resource integrity, not agent decisions.

The [MCP-first qualification record guidance](use-sorage-acceptance.md#mcp-first-skill-qualification) defines the required independent AJ-29 and AJ-26 evidence, candidate binding and truthful actor-specific enforcement limits. Preserve older dated observations at their original digests. Qualifying a later candidate requires actual observations and applicable exact-candidate gates; this guidance records no new walkthrough outcome or installed-consumer result.

## 23. Assembled MCP and rebuilt Channel qualification

The [assembled qualification map](mcp-and-channel-qualification.md) owns the current test/journey mapping, native read-only Codex observations, qualified old-tag upgrade/restore/rollback drill, package identity and remaining platform limits for EPIC-018. Its current Channel representation supersedes the older maps' historical Channel observations; those maps retain their original source identities and limits. The canonical specification and operations guide continue to own behavior and upgrade procedure, and the roadmap alone records lifecycle state.

## 24. Handoff reporting storage foundation

The schema-12 `handoff-reporting-v1` migration appends per-Revision read and processing evidence and extends the existing unique `review_notes` row with comment purpose/activity. It preserves the schema-11 migration and existing document bytes, receipts and event history. Legacy reading and processing remain `unrecorded`; legacy Notes become change-request comments, active only while review state is `changes_requested`. No fetch time or accepted review state proves reading or processing.

The TASK-129 backup writer emitted deterministic format 4 with exactly one comment representation, read/processing records and the existing Artifact, Memo and Channel inventory. Format-1 through format-3 validators and serializers retained their historical contracts. Format 5 carries forward the format-4 domain records and adds the [Exchange inventory](../specs/interfaces-and-operations.md#global-format-5-foundation-inventory). Restore validates closed reporting shapes, references, activity/status combinations, timestamps, tombstones and reporting-event metadata before changing the target. Legacy restore derives only comment activity from review state and retains unknown read/processing evidence. Isolated SQLite tests cover migration from the real schema-11 plan, old-reader refusal, separate copied-database rollback, deterministic export, dry-run and restore, and malformed reporting shards.

This storage foundation preserves existing commands during the staged rollout: legacy review projections expose only active change requests, legacy Note upserts set purpose/activity, revision changes invalidate old reporting evidence, terminal review deactivates a retained request, and deletion clears reports. Existing commands do not initialize the new public reporting states or add report DTOs or transitions. TASK-130 owns those projections and writers, retained-text transitions, recipient read receipts and caller-observation/replay admission; subsequent interface Tasks expose them. This intermediate build is not the final shared-release reporting contract or qualification.

The runtime error catalogue remains at 70 entries in this intermediate build. Existing CLI/HTTP catalogue contract tests explicitly pin only `HANDOFF_INVALID_INPUT` (HTTP 422, exit 64) and `PROCESSING_STATE_CONFLICT` (HTTP 409, exit 75) as accepted but pending; they still compare every implemented entry and refuse any other unmatched row. TASK-130 activates these two entries and removes that exact test overlay. The schema-11 reader refusal probe uses frozen source, not an installed old binary; TASK-134 owns the final assembled native upgrade, matched-binary restore and rollback drills.

## 25. Handoff reporting transport bindings

The authenticated HTTP comment read and three report writes call the same application use cases as the CLI. Comment writes accept inline JSON only, with fatal UTF-8 decoding, unique/closed fields, positive safe observations and the existing 1 MiB raw-body limit; no server-local comment-file path is admitted. Supplied legacy writer observations reach the common scalar guards unchanged, including before retained revise/deletion receipts, and omission never substitutes a server-loaded version. Matching recorded revise results still replay before fresh-observation admission.

Handoff list/get, Artifact metadata, events, legacy review and retained-comment reads open the existing `read-storage` composition module, explicitly allowed to both CLI and daemon by the import boundary, for each request and close it after projection. This also prevents the route factory's standalone composition from migrating an older database. Successful fetch/preview settlement keeps its separate writable path. The HTTP contract suite verifies exact read inventories and a genuine schema-11 refusal with no migration or logging, plus strict bodies, privacy, stale rollback, terminal/archive/deletion guards and decline-to-retained-request-to-general-comment behavior.

The MCP catalogue has 35 tools, with the four additions and annotations pinned in [the tools golden](../../apps/cli/test/contract/golden/mcp-tools.json); [the HTTP golden](../../apps/daemon/test/contract/golden/handoff-reporting-http.json) records all four routes, their success envelopes and the new typed failures. New file/commentFile properties use the existing real-path workspace guard before child spawn. Runtime admission mirrors the CLI's missing-flag/source-group usage failures, while application refusals remain the exact CLI envelope. Real-child tests compare those envelopes and verify independent processing, retained declined feedback, required legacy observations and conditional successful revise replay. These transport checks do not substitute for the later Web and independent copied-skill qualifications of AJ-31 to AJ-33.

The exact TASK-131 snapshot delta is additive: four MCP tool entries (31 to 35) and a new HTTP report golden; all preexisting MCP entries and the envelope/protocol/API versions are retained. Existing fresh-writer observation requirements and expanded Handoff DTOs remain the breaking contract adopted in section 40 and implemented by TASK-130. The corrected legacy HTTP metadata admission is a breaking behavior change for callers that relied on a read to migrate: an older database now returns HTTP 422 `STORAGE_MIGRATION_REQUIRED`, matching the covered-read contract, until the explicit migration step runs. This binding adds no database/snapshot migration or receipt rewrite; schema 12 and format 4 retain their existing matched-backup/binary rollback requirements. Clients must still retain caller-observed versions, update closed Handoff DTO readers, and preserve unknown outcomes without automatic retries.


## 26. Assembled Handoff reporting qualification

The [assembled reporting qualification map](handoff-reporting-qualification.md#assembled-qualification-2026-10-28) binds AJ-31 to AJ-33 and the F1 to F3 seams to the current CLI/MCP/HTTP/Web candidate, existing earlier-regression suites and separately attributed copied-skill observations. Its native recovery section records canonical source-built schema-7/schema-11 producers, old matching backup/restore, zero-write preflight, explicit migration to schema 12, deterministic format 4 and current/legacy restore, guarded old-reader/future-schema refusal and fresh alternative rollback. The [operations procedure](../ops/README.md#m9-shared-content-upgrade-and-rollback) remains the procedure owner; this qualification adds no migration, contract, delivery status, installation or publication authority.

## Exchange qualification

[Exchange qualification](exchange-qualification.md) records the native mode, keeper and storage-mechanism observations for TASK-139 and the compiled schema-13 and format-5 compatibility and rollback checks for TASK-140. TASK-142 qualifies the delivered keeper. TASK-146 verifies the integrated Exchange candidate.
