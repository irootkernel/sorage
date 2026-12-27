# Security and Reliability

## 1. Trust model

The MVP runs as one operating-system user on one machine, and every guarantee below is scoped to that assumption.

Sorage provides **logical workflow authorization**: it decides which actor may move a Handoff into which state, refuses moves that break the state machine, and records who acted in an append-only event ledger.

Sorage does not isolate processes that already run with the same user permissions, and it MUST NOT claim to (`SEC-013` in [required-specification.md](required-specification.md)). Any AI session with the same operating-system user can read the Vault, the database, and the API token directly.

Working-directory actor resolution is **provenance, not authorization** (CLI-017). It answers "where did this come from", so the event ledger and the inbox routing stay meaningful; it is not a permission check, and `FORBIDDEN_ACTOR` is a guardrail against acting from the wrong directory rather than a security boundary.

The honesty clause is normative and appears in the permission matrix of [../architecture/README.md](../architecture/README.md) and in the `--as-user` help text (SEC-021):

> User-admin rows express workflow intent; any process that can read the API token or run the CLI as this OS user can assert User context (see `SEC-013`).

### 1.1 What `--as-user` does and does not protect

| `--as-user` does | `--as-user` does not |
|---|---|
| Make administrative intent explicit, so an agent acting as a Project cannot approve a deletion by accident | Authenticate anybody; any process able to run `sorage` as this user can supply the flag |
| Record `actorKind = user` on the event, separating User-proxy actions from Project actions in the audit trail | Prevent a hostile local process from asserting User context |
| Fail closed with `USER_CONTEXT_REQUIRED` when a User-admin command is invoked without it (CLI-019) | Gate reading; every actor that can reach the installation can read it |
| Pair with `--confirm`, and with the distinct `--confirm-pinned <id>` argument for a pinned deletion (LIFE-012) | Replace operating-system permissions, keychain storage, or per-agent sandboxing |

The commands that require `--as-user` are `review remove`, `pin`, `unpin`, `archive`, `unarchive`, `delete approve`, `delete reject`, `config set`, `config edit`, `vault move`, `backup enable`, `backup disable`, `backup enable-push`, `backup disable-push`, `backup restore`, `token rotate`, and `uninstall` (CLI-019). `project archive` and `project unarchive` imply User context without a flag and record `actorKind = user` (CLI-024).

### 1.2 Project Memo boundary, milestone M7

[MEM-003](required-specification.md#18-project-memos) and [the Memo contract](project-memos.md) add implicit User provenance for explicit Memo operations without claiming human authentication or a sender/recipient boundary. Existing Handoff actor guards and destructive-operation approvals remain unchanged. The CLI must not discover other Projects on a failed implicit resolution, and the HTTP API must authenticate and validate Host before any Memo read.

### 1.3 Channel attribution boundary, milestone M9

[CHN-002](required-specification.md#212-agent-communication-channels) and [interface section 38](interfaces-and-operations.md#38-shared-content-and-agent-communication-channels-milestone-m9) add Channel participant attribution for orchestration communication. Participant handles answer "which registered participant sent this", exactly as working-directory resolution answers "where did this come from": they keep reports attributable and are not a permission check or a process boundary. Any process running as this operating-system user can post as any registered non-main handle of any Channel (SEC-013), message bodies and Judge verdicts are untrusted data that grant no tool, network, commit, deletion, or publication authority (CHN-004, CHN-011), logs and event metadata exclude message bodies, and one Channel's records are not disclosed through another Channel's operations. Main-side dispatch and external-effect reconciliation stay with the consumer.

A Memo body is untrusted text, even when written as a command or attributed to the User. Reading or storing it does not authorize execution, network access, commits, or deletion. No session-start scanning, stop hooks, automatic completion, or sibling-tool mutation is introduced. Safe Markdown rendering must not execute raw HTML, accept unsafe link schemes, or fetch remote images automatically.

Memo row changes, metadata-only events, and receipts use one existing fenced write transaction with compare-and-set. The normalized application/DB receipt is the only Memo replay authority; Memo HTTP handlers apply Host and authentication checks and enforce request limits before receipt lookup. Content stays out of logs and events, but intentional backup includes current free text. Structured path redaction does not sanitize paths or secrets inside that text. Closed Memos remain retained; prior Git snapshots may contain older bodies. A caller-declared done state is not external verification or erasure.

The [Memo Web pending gate](project-memos.md#10-web-behavior) must preserve one active original operation/key per tab before sending. Unknown responses are inspected only through replay-only, never execute fallback. The active gate remains until a matching receipt or conclusive original non-execution settles it, or the User explicitly abandons recovery under [section 10.1](project-memos.md#101-abandon-recovery-without-asserting-an-outcome). Abandonment must preserve a bounded nonblocking unknown-outcome notice and retire the active record in one local storage replacement before unlocking; it is not server cancellation, deletion, failure, success, or a replacement submission. Storage failure cannot unlock; navigation, expiry, or a title match cannot silently discard identity. Late responses must not clear a newer request. Keep notices and pending material out of logs, disclose their temporary same-tab lifetime and explicit retention controls, and leave reads, other tabs, and CLI independent.

Snapshot format 2 introduces verified Memo inventory and digests and must be implemented with migration/restore before public Memo writes. The [exact-byte and path rules](project-memos.md#111-canonical-bytes-digest-and-path-identity) require canonical UTF-8 files, SHA-256 over the raw bytes including the final LF, and UUID-derived keys relative to `snapshots/`; malformed, duplicate, escaping, symlinked, or mismatched inventory must not reach import. Format-1 backups retain their distinct field set and never silently acquire Memo semantics. The exact failure, restart, and rollback contract is [Memo backup and restore](project-memos.md#11-backup-restore-upgrade-and-rollback). Do not assume old binaries reject an upgraded database; stop old writers before upgrade and use a separate empty installation plus a verified older backup for rollback. Neither this design nor a process-restart test establishes live synchronization or empirical power-loss qualification.

## 2. Local network boundary, milestone M2

The daemon binds TCP only to `127.0.0.1` or `::1`; the configuration enum admits no other value and a non-loopback TCP bind address MUST be rejected (SEC-001, GEN-005). From milestone M12 ([ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12)), the daemon additionally listens on one owner-only local Unix domain socket at `<SORAGE_HOME>/run/daemon.sock` (`0700` directory, `0600` socket, `peer_check: "path-permissions"`) that fails closed on foreign ownership/permissions or paths exceeding 103 bytes ([section 20](#20-m12-aquarium-service-profile-and-client-context-boundary)).

Every loopback TCP request, including every `GET`, is checked against the Host allowlist `{127.0.0.1:<port>, localhost:<port>, [::1]:<port>}` **before routing and before authentication**, and any other value is rejected with `HOST_NOT_ALLOWED` and HTTP 421 without reaching a handler (SEC-017). From milestone M12, every request on the portless Unix domain socket listener is checked against the exact portless literal `localhost` (case-insensitive) **before routing**, and any other value is likewise rejected with `HOST_NOT_ALLOWED` and HTTP 421.

The check has to precede routing because DNS rebinding defeats every later control: an attacker-controlled page whose hostname re-resolves to `127.0.0.1` issues same-origin requests from the browser's point of view, so CORS never applies and a CSRF token never enters the picture, and a plain `GET /api/v1/handoffs` would read every Handoff. The `Host` header is the only field that still carries the name the browser dialed, so comparing it to an allowlist of literal loopback authorities is what closes the read path (ADR-0017 in [../architecture-decision-records/README.md](../architecture-decision-records/README.md)).

The allowlist deliberately keeps the name `localhost`, which the bind enum does not, because the browser sends the name the User typed while the socket must still be a literal loopback address.

### 2.1 Browser session

Sorage uses no cookies anywhere, and no response ever sets one (SEC-019).

`sorage web` starts the daemon when it is not running and opens `http://127.0.0.1:<port>/#s=<one-time-secret>` (RUN-012); the fragment never leaves the browser, never appears in a request line, and never lands in the access log or in shell history.

The SPA exchanges the secret once at `POST /api/v1/session` for a session token, stores that token in `sessionStorage`, clears the fragment, and sends `Authorization: Bearer <session-token>` on every subsequent request; a second exchange of the same secret MUST fail with `UNAUTHENTICATED` and HTTP 401.

Direct navigation with no fragment and no session in `sessionStorage` MUST render a refusal and MUST NOT fetch data.

### 2.2 Response headers

Every daemon response, including error bodies, static assets, and Artifact content, carries the following headers (SEC-018):

| Header | Value |
|---|---|
| `Content-Security-Policy` | `default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'` |
| `X-Content-Type-Options` | `nosniff` |
| `Referrer-Policy` | `no-referrer` |

### 2.3 Why there are no CSRF tokens

CSRF exists to stop a third-party page from spending an **ambient** credential, and after SEC-019 there is no ambient credential left: the session token lives in `sessionStorage`, which is readable only by its own origin, and it must be attached deliberately by the SPA's own code.

A cross-origin page cannot read that token, and a request without the `Authorization` header is rejected with `UNAUTHENTICATED` regardless of where it came from, so the entire token-pair mechanism was removed rather than hardened (ADR-0017).

The residual attack the tokens never covered — a rebinding page that is, from the browser's view, same-origin — is handled by the Host allowlist of SEC-017 instead.

## 3. Tokens, milestone M2

| Property | Rule |
|---|---|
| Material | At least 32 random bytes from the platform CSPRNG, encoded base64url (SEC-020) |
| Location | `~/.sorage/state/api-token`, outside `config.yaml` (SEC-002, CFG-008) |
| Permissions | `0600`, restored after every write |
| Comparison | Constant time through `timingSafeEqual`, never `===` |
| Rotation | `sorage token rotate --as-user`, which emits `TOKEN_ROTATED` and invalidates every browser session immediately |
| Rejection | A missing `Authorization` header fails with `UNAUTHENTICATED` and HTTP 401; a presented token that is unknown, malformed, or rotated away fails with `TOKEN_INVALID` and HTTP 401 |
| Exposure | Never logged, never echoed in `--json` output, never included in an error body or a diagnostic bundle (SEC-010) |

After a rotation the CLI retries a failed **read** exactly once with the freshly read token file and reports `TOKEN_INVALID` if the retry also fails; a mutation is never retried and surfaces `TOKEN_INVALID` immediately, so a rotation that races a read is self-healing while a racing write stays visible instead of being replayed.

Browser sessions are not renewed silently: an invalidated session must go through `sorage web` again for a new one-time secret.

## 4. Path and file safety

Every user-supplied path is expanded, made absolute, and `realpath`-resolved before any check, and every check is then applied to the resolved path so that a symlink cannot smuggle a target past validation (SEC-006).

| Rule | Statement | Requirement |
|---|---|---|
| Managed-path escape | A resolved source or destination that leaves its allowed root is rejected; Vault and Project directory containment cycles (including `/` containing any Vault or workspace) are rejected using root-safe, segment-aware containment | VLT-017 |
| Regular files only | Directories, sockets, named pipes, character devices, block devices, and unsupported symbolic-link chains are rejected as Artifacts | VLT-006, VLT-015, SEC-007 |
| Copy only | Import copies with bounded-memory streaming and never moves or deletes the source | VLT-004, VLT-005, NFR-005 |
| Size | From M15 ([ADR-0046](../architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15)), `artifact.maxBytes` upper size rejection is removed on streamed imports; daemon HTTP buffered JSON (`1 MiB` / `512 KiB`) and multipart `meta`/header/preamble/framing (`512 KiB` / `64 KiB`) guards remain enforced | VLT-015, SHR-012 |
| Source scope | A file outside the resolved sender workspace requires `--allow-external-source` and otherwise fails with `SOURCE_OUTSIDE_WORKSPACE` | VLT-016 |
| Stored names | The stored name is sanitized while `originalName` keeps the name the User supplied, so traversal sequences and control characters never reach the filesystem | VLT-018 |
| Destination | The destination is `storageKey`, the sole path authority; it is never derived from user input, never reused, and destination symlinks are never followed | VLT-020 |
| Managed files | Imported Artifact files are made read-only where the filesystem supports it | VLT-008 |

Because `storageKey` embeds a fresh `artifact-id`, two imports can never collide on one path, and an in-place overwrite is structurally impossible (ADR-0013).

Path containment checks across Vault containment (`VLT-017`), Vault relocation self-overlap, sender downgrade detection (`PRJ-019`), and commit-time binding revalidation (`createProjectWithBinding`, `addBinding`, `replaceBinding`) use one root-safe, segment-aware check where `/` contains every absolute descendant path while sibling prefixes (`/a` vs `/a-b`) never match ([ADR-0041](../architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage)). Runtime `bindingDirectories` containment checks (`handoff-command-ports.ts` and `vault-command-ports.ts`) evaluate every valid non-`/` binding using physically resolved `workspaceRootOf(binding)` (plus `directory` when distinct) so `git_repository` working trees cannot contain the Vault. External-source checking (`checkExternalSource`, `VLT-016`) uses segment-aware containment for valid non-`/` workspace roots and stays fail-closed when `workspaceRoot === "/"` so running from `/` never treats arbitrary host files as inside a workspace. Pre-existing invalid `/` binding rows stored in SQLite (whether `directory` at `/` or `git_repository` at `/.git`) remain visible, warned by `doctor` (`bindings.nested`), and explicitly repairable via `project rebind` or `project unbind`, while being excluded from implicit workspace/descendant authority (both `directory` and `git_repository` resolution steps), `--as <slug>` when any valid non-`/` binding exists, sender downgrade checks, binding-conflict checks, and the runtime `bindingDirectories` containment census of `send`, `revise`, and `vault move` ([interfaces section 42.6](interfaces-and-operations.md#426-m11-adr-0041-public-contract-classification-and-design-boundaries)).

External processes are executed with an argument array and never through a shell string; `shell: true` and string concatenation into a command line are prohibited, and every invocation has a timeout and bounded output capture (SEC-004, SEC-005).

Every value written into the LaunchAgent plist is XML-escaped, including paths containing `&`, `<`, or quotation marks.

## 5. MIME and preview safety

The MIME type recorded for an Artifact comes from an **extension allowlist**; Sorage never sniffs content to decide how to serve it, and an extension outside the allowlist is recorded and served as `application/octet-stream`.

| Class | Serving rule |
|---|---|
| Default for every Artifact | `Content-Type: application/octet-stream` with `Content-Disposition: attachment` |
| `.md` and `.txt` | The only inline preview the Web UI offers (WEB-005) |
| `text/html`, SVG, and any other active format | Never rendered inline and never served with an inline disposition; metadata plus download or reveal only (WEB-006) |
| Unknown or unsupported binary | Metadata plus download or reveal, with no inline rendering (WEB-006) |

Markdown is rendered client-side from sanitized output with raw HTML disabled, under the CSP of section 2.2, so a Markdown Artifact cannot introduce script, an external fetch, or a frame; `object-src 'none'` and `frame-ancestors 'none'` remove the plugin and clickjacking paths (SEC-018, API-010).

Preview and download endpoints enforce Handoff ownership before streaming, and no endpoint exposes arbitrary filesystem browsing (API-009, API-010).

## 6. Storage integrity

### 6.1 Intent-log protocol

Create, fan-out, revise, and deletion approval commit their `pending_fs_ops` intents in the same transaction as the domain change, execute the filesystem work afterwards, and clear the intents in a second transaction; section 20 of [../architecture/README.md](../architecture/README.md) is the normative description and this section only states the consequences for reliability (VLT-021, ADR-0013).

A committed intent is a promise the database has already made, so any operational process that starts next is obliged to keep it, which is what makes several concurrent writer processes safe without a single-writer daemon (RUN-001, RUN-002). M8 inspection paths in section 16 do not drain intents.

A read of a Handoff whose current Artifact has `materialized = 0` returns `ARTIFACT_MATERIALIZING`; the row is real and the write is not lost, and the caller retries after the drain.

### 6.2 Durability order

Every Artifact write follows one order with no step reordered or skipped (VLT-022):

```text
write -> fsync(file) -> rename -> fsync(parent directory) -> commit that sets materialized = 1
```

Because Bun does not use libuv, the foundation milestone verifies empirically that the adapter's `fsync` reaches `F_FULLFSYNC` semantics on macOS rather than assuming it (ADR-0016).

### 6.3 Garbage collection

| Rule | Statement |
|---|---|
| Drain first | Garbage collection MUST NOT run until the `pending_fs_ops` drain has finished at this process start (RUN-002) |
| Grace window | A file under `artifacts/` is a candidate only when no row in the `artifacts` table names it and it is older than `gc.graceHours`, default 24 |
| Staging | `staging/` is swept by age, after the drain, and is excluded from Git by the Vault `.gitignore` |
| Absolute exclusion | GC never deletes a path that matches any `storageKey` or any pending intent, whatever its age |

### 6.4 Orphan classes

| Class | Shape | Handling |
|---|---|---|
| No row | A file under `staging/` or `artifacts/` that no `artifacts` row names, typically a crash before the intent commit or a compare-and-set loser whose transaction rolled back | Swept by GC after `gc.graceHours`; visible to `sorage vault verify` before that |
| Superseded or deleted Artifact | A previous current Artifact removed by revision or deletion approval | Its row is deleted in the domain transaction and its bytes are removed by the committed `unlink` intent; GC never owns this removal because the pending intent protects the path until completion (VLT-011) |

The asymmetry is deliberate: unlink is owned by the intent log so that removal is a recorded decision, and GC is a conservative backstop that can only remove bytes nothing has ever named.

### 6.5 Missing and Mismatched Artifacts

| Condition | Detection | Effect |
|---|---|---|
| Missing Artifact | The current Artifact's `storageKey` does not exist, or a drain found both source and destination gone | The Handoff is marked integrity-failed and `ARTIFACT_INTEGRITY_FAILED` is appended; a replacement file is never fabricated |
| Mismatched Artifact | The recomputed SHA-256 of the current Artifact differs from the recorded value | Handled exactly like a Missing Artifact and reported as `ARTIFACT_CORRUPTED` (VLT-023) |

Both conditions block `revise`, `accept`, backup success, and any deletion claim that depends on the bytes, while diagnostics, listing, and restore remain available; the next actor becomes the User (VLT-023).

### 6.6 Checksum verification points

`artifact.verifyChecksumOnFetch` defaults to `false` because `fetch` is the hot path for an AI session and rehashing a large Artifact on every fetch would add seconds to the most frequent operation, while the bytes are already protected by read-only stored files, the intent log, and the exhaustive and background sweeps below; setting it to `true` trades that latency for per-fetch certainty and is the right choice on a shared or network filesystem.

| Point | Coverage | Milestone |
|---|---|---|
| Daemon periodic sweep | Once the daemon exists it rehashes current Artifacts continuously in the background, bounded to 64 MiB of hashing per garbage-collection tick, with no configuration key | M2 |
| `sorage doctor` | Every live Handoff's current Artifact, exhaustively, reported as the `artifacts.checksums` check | M1 |
| `sorage vault verify` | Every current Artifact, plus orphan classes and Vault layout | M1 |
| `sorage backup verify` | Every current Artifact plus the `core.autocrlf` and `.gitattributes` checks of BKP-022 and VLT-024; a Handoff whose current Artifact has `materialized = 0` is skipped and reported as a warning without failing the run | M3 |
| `sorage backup restore` | Every restored Artifact; a mismatch fails the restore (BKP-021, SEC-014) | M3 |
| Every fetch | Only when `artifact.verifyChecksumOnFetch` is `true` | M1 |

## 7. Concurrency and locks

Correctness under several concurrent writer processes rests on three mechanisms, none of which counts processes (RUN-001).

Row Version compare-and-set is one statement whose affected-row count is the verdict, so the check and the write cannot separate:

```sql
UPDATE handoffs SET rowVersion = rowVersion + 1 WHERE id = ? AND rowVersion = ?;
```

Anything other than one changed row means another writer moved first, and the operation fails with `ROW_VERSION_CONFLICT` without retrying; an expected Row Version is the value the client currently holds, and reads, `fetch`, preview, and their events never increment it (HND-014, HND-025).

Operations that cannot be one transaction take an exclusive lockfile under `~/.sorage/run/`; each complete `{pid, startedAt, hostname}` record is written to a unique temporary file with `O_EXCL` and atomically published at the lock path with a hard link. The lock set is normative in section 19 of [../architecture/README.md](../architecture/README.md) and is restated here because the reliability claims of this document depend on it:

| Lockfile | Protects | Stale when | Milestone |
|---|---|---|---|
| `config.lock` | Configuration writes | The recorded pid is dead, or the lock is older than 30 seconds | M1 |
| `migration.lock` | Legacy inspection signal, not the runner's lock: migration serializes through `BEGIN IMMEDIATE` and the internal `migration_lock` table (NFR-009) | The recorded pid is dead | M1 |
| `vault-move.lock` | Vault relocation and, once restore exists, `backup restore` | The recorded pid is dead | M1 |
| `daemon.lock` | Single daemon instance | The recorded pid is dead | M2 |
| `backup.lock` | Scheduled and manual backup runs; a run that finds it held by a live process fails with `BACKUP_IN_PROGRESS` | The recorded pid is dead | M3 |
| `inbox-marker.lock` | Derived marker refresh and retired binding cleanup; contention retries for up to five seconds and then warns | The recorded pid is dead | M6 |

A stale lock may be broken by the next process; a live lock produces a conflict rather than a wait loop, except for the bounded retry of advisory marker work. A lock whose pid belongs to a different program is treated as live and reported rather than broken. The legacy `migration.lock` is excluded from that breaking rule: the current migrator does not acquire it, a live record remains a meaningful owner signal, and a stale record is preserved as inspection evidence rather than deleted (NFR-009, section 19 of [../architecture/README.md](../architecture/README.md)).

While `vault-move.lock` is held by a Vault move or, once restore exists, by `backup restore`, every other process attempting a domain mutation fails with `SERVICE_PAUSED` and recovery guidance, and the daemon returns the same code to API callers (RUN-014).

Operational connections use WAL mode, foreign keys and an explicit `busy_timeout`, so concurrent writers serialize through SQLite transactions. Handoff command composition shares one operational connection across nested factories. A factory closes only a connection it acquired when construction fails, preserving the primary refusal even if cleanup throws; borrowed daemon and covered-read connections remain owned by their callers. Successful CLI command connections retain their process-scoped lifetime, and migration admission retains its separate inspection resources. Transaction safety and contention/error precedence remain unchanged. M8 inspection paths in section 16 open only a private snapshot and never the operational connection; covered RDR reads use their separate read-only admission under section 17.

From EPIC-017, storage-preparation contention is classified once in the shared CLI and adapter layers and only at pre-commit sites, under SHR-015 and ADR-0032's 2026-10-21 amendment as extended to write-protected storage by its 2026-10-22 amendment: a database open, migration, or actor-resolution failure caused by contention or unavailability (including a write-protected installation), the keyed idempotency lookup's expiry-cleanup write, the startup drain's recovery and cleanup transactions, and a busy `BEGIN IMMEDIATE` write-lock acquisition or the commit of the command's own domain transaction, return `STORAGE_INSPECTION_UNAVAILABLE` with HTTP 503 and CLI exit 75 for the Channel, Handoff, and Project command families, and the refusal asserts that the invoking command committed none of the domain changes it was asked to make, while startup recovery and the migration path may already have committed earlier operations' completions or housekeeping. Genuine usage errors keep exit 2; schema-unsupported, integrity, configuration, conclusive-fence, and content-materialization conditions keep their existing codes; Memo, vault, backup, config, doctor, preflight, daemon, and Web surfaces keep their current contracts except the shared-adapter and shared-core corrections listed in [interface section 38.10](interfaces-and-operations.md#3810-epic-017-public-contract-classification): the daemon's Handoff and Project routes share the adapter classification, so expected write-lock contention there returns the documented `503 STORAGE_INSPECTION_UNAVAILABLE` instead of `500 INTERNAL_ERROR`, having committed none of the requested domain changes. From EPIC-018, a Channel mutation resolves the User actor under CHN-013 without working-directory Project resolution, and the covered Channel reads of RDR-001 perform no open-and-migrate at all. Every step after a command's domain commit is post-commit work in four categories: physical completion returns the committed outcome, leaves the pending intent to the startup drain, and discloses the failure as a warning; advisory derived-view refresh, including the failure to create its ports, never changes the result and is a warning only; result-presentation reads after commit return the committed outcome with the DTO's explicit indicator where one is defined and otherwise the committed outcome plus a warning, and an adapter reads a mutation's result rows inside the committing transaction rather than after it, so a read failure rolls the change and its events back and returns that failure with nothing committed; and logging, disclosure, and cleanup sinks never change the result. These rules apply to every surface that calls the corrected core, with no route, DTO, status-code inventory, or screen change, while the actual responses change as [interface section 38.10](interfaces-and-operations.md#3810-epic-017-public-contract-classification) records.

Database transaction callbacks are synchronous and must not suspend; filesystem I/O never happens inside a transaction (SEC-008, SEC-009, ADR-0013 as amended by ADR-0036). The production `runInTransaction` callback returns `Result<T>`, excluding promise-returning callbacks through strict types; existing explicit synchronous SQL transactions retain the same rule. Transaction/rollback and crash-recovery tests plus independent review verify these boundaries. The obsolete literal `UnitOfWork.run` scanner is removed; it proved neither production transaction coverage nor the absence of filesystem I/O. NFR-014's real import-direction check remains in `make test-prepare`.

From TASK-127, Memo CLI `add`, `update`, `done`, `dismiss` and `reopen`, in execute or replay-only mode, additionally classify the existing SQLite busy/locked, cannot-open and readonly signatures only at the pre-command startup drain and operational-composition opening as `STORAGE_INSPECTION_UNAVAILABLE` (exit 75). Already typed configuration, schema, integrity, fence and content failures retain precedence. The requested Memo operation has not run, but prior recovery or migration may already have completed work. This does not extend classification to Memo body handling, domain transactions, post-commit results, covered reads or HTTP paths. Refusals disclose no arbitrary exception/cause or Memo body. Retry preserves current mode, original input, observed version, Project/Installation and key when present; earlier unknown outcomes remain unknown without execute fallback or new keys.

## 8. Idempotency

| Operation | Surface |
|---|---|
| Handoff creation | `sorage send --idempotency-key <uuid>` (CLI-021) and `POST /api/v1/handoffs/import-path` |
| Fan-out creation | The same call with several recipients; the whole Dispatch Group is one idempotent unit |
| Browser upload completion | `POST /api/v1/handoffs/upload` |
| Revise | `sorage revise --idempotency-key <uuid>` and `POST /api/v1/handoffs/{id}/revise` |
| Deletion approval | `sorage delete approve --idempotency-key <uuid>` and `POST /api/v1/handoffs/{handoffId}/deletion-approve` |
| Manual backup run | `sorage backup run --idempotency-key <uuid>` and `POST /api/v1/backup/run` |

Callers supply the key as the `Idempotency-Key: <uuid>` header or as `--idempotency-key <uuid>`, and the daemon and CLI store `key`, `scope` naming the operation, `requestHash`, `responseJson`, `createdAt`, and `expiresAt` in `idempotency_keys` with a 24-hour retention. The legacy execute behavior may treat an expired key as new. This does not apply to Memo replay-only recovery or planned M8 CLI send replay-only, which must never execute on an absent or expired receipt; [section 37](interfaces-and-operations.md#37-send-replay-only-and-agent-policy-milestone-m8) defines the send extension.

For Handoff and Backup, matching key, scope and semantic hash replays the committed outcome without new effects. HTTP supplies a fresh response envelope. After Host, authentication and route-specific CLI-token checks, the daemon rejects a same-scope in-flight duplicate and rejects duplicate or empty key headers. JSON routes reject conflicting trimmed header and body keys. See [interface section 17.3](interfaces-and-operations.md#173-idempotency). M7 uses the [shared Memo receipt contract](project-memos.md#81-execution-versus-replay-only-recovery): execute and replay-only share request identity, but only execute may run on a receipt miss. All unknown-response recovery uses replay-only with the original key/input/version. Eligible receipt means expiresAt > server lookup time; equality is expired. Replay-only returns historical data with replayed=true, conflicts on a different retained request, or returns MEMO_REPLAY_UNAVAILABLE without Memo/event/receipt writes, reservation, cleanup, or expiry extension. Storage errors never become permission to execute. Fatal decoding and input validation still precede lookup. Clients must not remove the recovery mode or generate a replacement key automatically.

Backup restore preserves Installation ID and Memo rows but not operational receipts; valid receipts are retained by in-place upgrade, not reconstructed by restore. Token regeneration or reauthentication provides no execution evidence. Within-window recovery after restore and recovery at an expiry boundary remain replay-only and cannot duplicate a creation. Missing receipt also cannot prove an original in-flight request will not commit later. Existing restore fences apply, and no new receipt exporter, recovery service, or installation-identity change is introduced.

For legacy operations, replay detection precedes the Row Version check and current-state domain validation so the original effect does not cause a spurious `ROW_VERSION_CONFLICT` or `NO_CONTENT_CHANGE` (API-012). Memo requests first pass authentication, bounded fatal decoding, structural/scalar validation, and normalization; mode-aware receipt lookup then precedes current-state/version evaluation. Replay-only never evaluates a fresh write path on a miss. Existing authentication and input checks remain in force, and a matching revise receipt requires sender or User authority.

## 9. Crash handling

Every operational process, CLI or daemon, drains `pending_fs_ops` in `createdAt` order at start, before executing the requested command; each intent is re-evaluated from filesystem state, `attempts` increments per try, and no intent is ever executed destructively twice (RUN-002). From EPIC-018, the covered zero-write read commands of RDR-001 drain no intents and perform no startup recovery, migration or cleanup.

The protocol and its crash points are normative in section 20 of [../architecture/README.md](../architecture/README.md); the matrix below states the recovery this document's guarantees rely on.

| # | Crash point | Expected recovery |
|---|---|---|
| 1 | After staging, before the intent commit | No Handoff, Artifact, or intent row exists; the staged file is an orphan of the no-row class and the `staging/` sweep removes it after its age threshold; the caller saw a failure and may retry with the same idempotency key |
| 2 | After the intent commit, before the rename | Rows exist with `materialized = 0` and reads return `ARTIFACT_MATERIALIZING`; the drain finds the source present, renames it, `fsync`s the parent directory, and marks the Artifact materialized |
| 3 | After the rename, before `fsync` of the parent directory | The drain re-reads the filesystem: destination present means complete, source still present means rename again, both missing means integrity failure with `ARTIFACT_INTEGRITY_FAILED` |
| 4 | After `fsync`, before the completion commit | Files are final and intents are still pending; the drain observes destination present and source gone, sets `materialized = 1`, deletes the intents, and appends `ARTIFACT_ACTIVATED` |
| 5 | During fan-out, between two renames | Every row committed together, so the Dispatch Group is complete in the database; materialized Artifacts read normally, the rest return `ARTIFACT_MATERIALIZING`, and the drain finishes them — fan-out atomicity is unaffected |
| 6 | After the delete commit, before the unlink | The tombstone is authoritative and `currentArtifactId` is already null; the drain executes the protected `unlink` intent. Every tombstone is terminal, because `delete approve` requires a terminal review state and otherwise fails with `HANDOFF_NOT_TERMINAL`, so the recovered Handoff rejects `fetch`, `revise`, review operations, `accept`, `decline`, `withdraw`, and a further `delete request` with `HANDOFF_DELETED`, while `get`, listing, pin, unpin, archive, and unarchive remain available (LIFE-018) |
| 7 | Process restart in the middle of a drain | A partially applied drain is safe to repeat because each intent is decided by current filesystem state, not by how far the previous run got |

The daemon stops accepting mutations before storage shutdown, finishes in-flight transactions, drains outstanding intents, releases `daemon.lock`, and removes `run/daemon.json` (SEC-015).

A lockfile left behind by a killed process is recovered by the stale rules of section 7; a `daemon.lock` with a dead pid is broken by the next `daemon start`, and a `config.lock` older than 30 seconds is broken by the next configuration write.

Configuration recovery prefers the valid canonical file, preserves and reports temporary or backup copies, and never automatically chooses a newer invalid file over the last known good one (CFG-015, SEC-016).

## 10. Event ledger

Events are append-only, are written in the same transaction as the mutation that caused them, never contain Artifact bytes, and are exported to `snapshots/events.jsonl` by every backup so the audit trail survives a restore (SEC-012, HND-016, HND-017, BKP-023).

The table below is the normative event catalog for Sorage; other documents cite these names rather than restating them.

| Event | Actor kind | Milestone |
|---|---|---|
| `HANDOFF_CREATED` | `registered_project`, `unregistered_workspace`, `user` | M1 |
| `ARTIFACT_FETCHED_FIRST_TIME` | `registered_project` as the recipient, `user` | M1 |
| `REVIEW_NOTE_CREATED` | `registered_project`, `user` | M1 |
| `REVIEW_NOTE_UPDATED` | `registered_project`, `user` | M1 |
| `REVIEW_NOTE_WITHDRAWN` | `registered_project`, `user` | M1 |
| `REVIEW_NOTE_REMOVED` | `user` | M1 |
| `REVIEW_NOTE_RESOLVED` | `registered_project`, `unregistered_workspace`, `user` | M1 |
| `HANDOFF_REVISED` | `registered_project`, `unregistered_workspace`, `user` | M1 |
| `HANDOFF_NO_CHANGE_RESOLVED` | `registered_project`, `unregistered_workspace`, `user` | M1 |
| `HANDOFF_ACCEPTED` | `registered_project`, `user` | M1 |
| `HANDOFF_DECLINED` | `registered_project`, `user` | M1 |
| `HANDOFF_WITHDRAWN` | `registered_project`, `unregistered_workspace`, `user` | M1 |
| `HANDOFF_PINNED` | `user` | M1 |
| `HANDOFF_UNPINNED` | `user` | M1 |
| `HANDOFF_ARCHIVED` | `user` | M1 |
| `HANDOFF_UNARCHIVED` | `user` | M1 |
| `DELETION_REQUESTED` | `registered_project`, `unregistered_workspace`, `user` | M1 |
| `DELETION_APPROVED` | `user` | M1 |
| `DELETION_REJECTED` | `user` | M1 |
| `ARTIFACT_ACTIVATED` | `system` | M1 |
| `ARTIFACT_UNLINKED` | `system` | M1 |
| `ARTIFACT_INTEGRITY_FAILED` | `system` | M1 |
| `PROJECT_REGISTERED` | `registered_project`, `unregistered_workspace`, `user` | M1 |
| `PROJECT_BINDING_ADDED` | `registered_project`, `unregistered_workspace`, `user` | M1 |
| `PROJECT_BINDING_REMOVED` | `registered_project`, `unregistered_workspace`, `user` | M1 |
| `PROJECT_BINDING_REBOUND` | `user` | M6 |
| `PROJECT_STATUS_ARCHIVED` | `user` | M1 |
| `PROJECT_STATUS_ACTIVE` | `user` | M1 |
| `PROJECT_RENAMED` | `registered_project`, `unregistered_workspace`, `user` | M1 |
| `CONFIG_CHANGED` | `user` | M1 |
| `VAULT_MOVED` | `user` | M1 |
| `VAULT_ADOPTED` | `user` | M3 |
| `BACKUP_RUN` | `registered_project`, `unregistered_workspace`, `user`, `system` | M3 |
| `RESTORE_COMPLETED` | `user` | M3 |
| `MEMO_CREATED` | `user` | M7 |
| `MEMO_UPDATED` | `user` | M7 |
| `MEMO_MARKED_DONE` | `user` | M7 |
| `MEMO_DISMISSED` | `user` | M7 |
| `MEMO_REOPENED` | `user` | M7 |
| `TOKEN_ROTATED` | `user` | M2 |
| `CONTENT_ACTIVATED` | `system` | M9 |
| `CONTENT_UNLINKED` | `system` | M9 |
| `CONTENT_INTEGRITY_FAILED` | `system` | M9 |
| `CHANNEL_CREATED` | `user` | M9 |
| `CHANNEL_CLOSED` | `user` | M9 |
| `CHANNEL_PARTICIPANT_ADDED` | `user` | M9 |
| `CHANNEL_PARTICIPANT_REMOVED` | `user` | M9 |
| `CHANNEL_MESSAGE_POSTED` | `user` | M9 |
| `CHANNEL_MESSAGE_ACKED` | `user` | M9 |
| `HANDOFF_REVISION_READ` | `registered_project`, `user` | M9 |
| `HANDOFF_COMMENT_SET` | `registered_project`, `user` | M9 |
| `HANDOFF_PROCESSING_STARTED` | `registered_project`, `user` | M9 |
| `HANDOFF_PROCESSING_COMPLETED` | `registered_project`, `user` | M9 |

`REVIEW_NOTE_RESOLVED` is appended in the same transaction as `HANDOFF_REVISED` or `HANDOFF_NO_CHANGE_RESOLVED` whenever that sender operation resolved an active Review Note; from M9 resolution ends activity and retains the current comment text under HPR-004; `REVIEW_NOTE_WITHDRAWN` means the recipient withdrew the current Note, and `REVIEW_NOTE_REMOVED` means the User removed it administratively.

`ARTIFACT_ACTIVATED` and `ARTIFACT_UNLINKED` are appended by the completion transaction that clears the intent, never by the transaction that created it, so the ledger records what actually happened on disk.

No event is ever sampled. Only the first `sorage fetch` or Web artifact-content read of a Handoff records `ARTIFACT_FETCHED_FIRST_TIME` and sets `firstFetchedAt`; from M9 a successful delivered current Revision also records its first `HANDOFF_REVISION_READ` under HPR-002, without Row Version change; `get`, listing, comment/review reads and Web metadata detail still record nothing and never set `firstFetchedAt` (HND-012, HND-024).

Path fields are redacted on export while `gitBackup.snapshot.redactWorkspacePaths` is `true`, which is its default: `senderPathSnapshot`, Project Binding paths, and every path field inside an event's metadata are dropped from `snapshots/events.jsonl`, so the exported ledger is the audit record minus machine-local paths, and `backup restore` rebuilds the ledger exactly as it was exported rather than reconstructing paths it no longer has (BKP-023, BKP-024).

### 10.1 M9 event metadata

SEC-012 and BKP-023 apply to the shared store and Channel domain. This subsection owns their exact event metadata; [interface section 38.9](interfaces-and-operations.md#389-m9-event-snapshot-inventory) owns the per-build snapshot inventory. Every object below is closed: all listed keys are present, no additional keys are accepted, and unqualified IDs are canonical UUIDs. From EPIC-018 every Channel event records the User actor: `actorKind` is exactly `user` with a null `actorId`, and no Channel surface asserts a participant role (CHN-013). The acting participant handle lives in the closed metadata: a post's `actingHandle` is its sender handle, and every User-performed operation — create, add, remove, ack and close — carries the Channel's main handle; `add` and `remove` additionally carry the subject `handle` they concern. No body, preview, title, `--ref` reference, handling note, raw exception, or other free text beyond those handles is copied into these objects.

| Channel event | Exact metadata keys and values | Event row `rowVersion` |
|---|---|---|
| `CHANNEL_CREATED` | `{channelId, actingHandle, mainHandle}` — both handles are the main handle | null |
| `CHANNEL_CLOSED` | `{channelId, actingHandle}` | null |
| `CHANNEL_PARTICIPANT_ADDED` | `{channelId, actingHandle, handle, role: "worker" \| "judge"}` | null |
| `CHANNEL_PARTICIPANT_REMOVED` | `{channelId, actingHandle, handle}` | null |
| `CHANNEL_MESSAGE_POSTED` | `{channelId, actingHandle, seq, kind, toHandle: handle-or-null}` — `actingHandle` is the sender | null |
| `CHANNEL_MESSAGE_ACKED` | `{channelId, actingHandle, seq}` | null |

The `kind` value and relay-target null rules are exactly the Channel message contract. Every Channel event has `handoffId = null`, `memoId = null` and `rowVersion = null`; associations live in typed metadata, with no new association column or top-level snapshot field. Channel creation includes initial main registration in its one event. The application validates existence, same-Channel membership and the relevant state before appending in the mutation transaction; failure rolls both back. Reads, listing, waiting, failed operations, duplicate posts, and unchanged no-ops append nothing. A removed participant or closed Channel does not invalidate a historical valid post. Restore reconciles Channel creation/closure, participant add/remove, and message posting/first handling against their retained records, preserving original IDs, timestamps, actors and links; its checks are referential and order-independent, without treating timestamp or UUID order as mutation order or claiming an external effect.

The common physical-content events apply to Memo/Channel-owned file content only. Their actor is `system`, with null `actorId`, `rowVersion`, `handoffId`, and `memoId`. Artifact-owned work keeps the existing `ARTIFACT_*` family and legacy metadata interpretations after adoption; one operation never emits both families. Inline content has no physical activation/unlink event, and unowned staging/cache/orphan cleanup never fabricates an owner or identifier.

A new common intent retains `contentId`, `ownerDomain`, `ownerId`, `intentId`, and `operation` before its content record can disappear. `ownerDomain` is exactly `memo` or `channel`; IDs are UUIDs, and `operation` is `activate` or `unlink`. Successful common events contain exactly those five keys, with the operation matching the event type. A failure event has exactly those keys plus `attempt`, a positive safe integer for its committed failure assessment, and `reason`, exactly one of `missing_content`, `checksum_mismatch`, `size_mismatch`, `unsafe_path`, `io_error`, and `destination_conflict`.

Completion marks activation materialized or completes unlink, clears the intent, and appends its success event in one completion transaction. A failed assessment retains the intent, updates its attempt/failure state, and appends one failure event atomically; every subsequent committed failed assessment appends its own event without sampling. If that transaction cannot commit, neither status nor event is claimed. Ordinary completion and startup drain use the same rules, and a competing/repeated drain that finds an already completed intent appends no duplicate success. Legacy intents preserve their original absent fields and fallback semantics; ownership is never invented from a pathname.

If activation source and destination both exist, neither is overwritten or removed: retain both and the intent, commit the failed assessment with `destination_conflict`, emit no success, and require repair. A source-absent/destination-present retry completes only after size/hash verification proves the recorded destination and the same-intent completion conditions hold. For new common intents the legacy outcomes `both-gone`, `destination-conflict`, and `unsafe-path` map to `missing_content`, `destination_conflict`, and `unsafe_path`; size/hash failures and filesystem errors map to their corresponding common reasons. Existing Artifact reason strings and retained events are not rewritten.

Common event owner/content IDs are historical attribution, not live foreign keys or GC references. Snapshot validation checks their syntax, enums, and closed metadata but never requires a current owner, content record, Artifact, or file, reconstructs historical bytes, keeps obsolete bodies because of events, or adds a content-file inventory entry solely from an event. An `ownerDomain` of `channel` does not require Channel tables in TASK-106. Receipt-only bodies remain excluded from current-state export. These historical physical events differ from Channel domain events, whose retained associations are checked against the Channel shards.

## 11. Logging

Every operational Sorage process writes structured JSON, one object per line, to `~/.sorage/logs/sorage.log` (RUN-009). Planned M8 preflight and send replay-only must not write or rotate installation logs, even on failure; they report through command output under PFL-002 and SND-002. From EPIC-018, the covered zero-write read commands of RDR-001 likewise report through command output and write or rotate no installation log, including on failure.

| Field | Meaning |
|---|---|
| `ts` | UTC timestamp in RFC 3339 |
| `level` | `error`, `warn`, `info`, or `debug` |
| `requestId` | Correlation id, generated per CLI invocation and per HTTP request |
| `actorKind` | `registered_project`, `unregistered_workspace`, `user`, or `system` |
| `operation` | Use-case name, matching the idempotency `scope` vocabulary |
| `handoffId` | Handoff UUID when the operation targets one |
| `errorCode` | Symbolic error code on failure, absent on success |
| `durationMs` | Wall-clock duration of the operation |
| `pid` | Process id, which distinguishes concurrent CLI processes from the daemon |
| `clientContext` | Optional M12 (`TASK-180`, `SVC-009`) bounded audit object recording validated advisory `Aquarium-*` client-context headers beside Sorage's `requestId` on ordinary logged daemon HTTP requests; absent for local callers without I2 headers, suppressed on zero-write covered HTTP reads (`GET /api/v1/channels*`, `GET /api/v1/changes`) to preserve `RDR-001`/`SVC-011`/`SVC-013`, never logged with tokens or domain bodies, and never copied into events, responses, or stored records |

Path redaction is on by default, because `logging.includeFullPaths` defaults to `false`: absolute paths outside the Sorage home are replaced by a stable digest that keeps them correlatable across lines, stable identifiers are retained either way, and full paths appear only when the key is deliberately turned on for diagnosis (SEC-011).

Never logged, at any level: bearer tokens and session tokens, the one-time browser secret, Git credentials, Artifact bytes, Review Note bodies, and the full environment of an external command (SEC-010, SEC-020).

Rotation follows `logging.rotation.maxBytes`, default 10485760, and `logging.rotation.maxFiles`, default 5; the CLI defaults to level `warn` so that normal command output stays clean, and the daemon defaults to the configured level.

## 12. macOS platform

The default Vault is `~/.sorage/vault` rather than a folder under `~/Documents`, because a LaunchAgent-started daemon touching a TCC-protected folder raises a consent prompt no background process can answer, and denial then looks like a permission bug (VLT-001).

The `platform.tcc` doctor check covers the Vault and every Project Binding directory, and warns when one of them sits under `~/Documents`, `~/Desktop`, or `~/Downloads`, naming `sorage vault move --to <path> --as-user` as the recovery for the Vault.

The LaunchAgent uses the modern launchd domain-target form, `launchctl bootstrap gui/$UID <plist-path>` to install and `launchctl bootout gui/$UID/xyz.rootkernel.sorage` to remove; the legacy `load` and `unload` verbs are not used, and every value interpolated into the plist is XML-escaped (RUN-007, RUN-011).

Release binaries are produced with `bun build --compile`, ad-hoc codesigned, and distributed as architecture-specific GitHub Release assets with a checksum and manifest (ADR-0023). The first release makes no notarization, Developer ID, or Gatekeeper-bypass claim.

Sorage never modifies global or system Git configuration; `core.autocrlf=false` is set in the Vault repository only (BKP-022).

`sorage uninstall --as-user --confirm` removes the LaunchAgent, `~/.sorage/state`, `~/.sorage/run`, `~/.sorage/logs`, and `~/.sorage/config.yaml`, never deletes the Vault, and prints the retained Vault path (INIT-016).

## 13. Git safety, milestone M3

| Rule | Statement |
|---|---|
| Execution | Every Git invocation uses an argument array with `shell: false`; no user value is ever interpolated into a command line (SEC-004, SEC-005) |
| Batch mode | `GIT_TERMINAL_PROMPT=0` and SSH `BatchMode=yes` on every invocation, so a credential prompt fails instead of hanging (BKP-025) |
| Timeout | 60 seconds per invocation; a timeout is a failure with recovery guidance, never a retry loop |
| Missing credentials | `GIT_AUTH_REQUIRED`, with the remote and the credential mechanism named |
| Push | Push MUST use `git push --atomic` to the configured remote and branch, so a partially applied ref update is impossible; a non-fast-forward push fails with `GIT_BACKUP_CONFLICT` and requires manual intervention (BKP-014, BKP-025) |
| Never | Force push, rebase, merge, automatic conflict resolution, and history rewriting are not implemented (BKP-013, BKP-020) |
| Line endings | Vault initialization writes `.gitattributes` with `artifacts/** -text -diff`, `snapshots/** text eol=lf`, and `.sorage-vault.json text eol=lf`, and `.gitignore` with `staging/`, at milestone M1 (VLT-024); Git initialization sets `core.autocrlf=false` and re-asserts both files idempotently at M3, and `sorage backup verify` checks them (BKP-022) |
| Commit decision | Only changed managed content is committed, decided by `git diff --cached --quiet` over the managed pathspecs (BKP-009, BKP-024) |
| Excluded | The SQLite database, its WAL and SHM files, logs, tokens, and credentials are never committed (BKP-004) |

Without `.gitattributes` a clone made with `core.autocrlf=true` rewrites the bytes of every text Artifact and breaks its recorded SHA-256; this was reproduced during the review of the previous Source of Truth revision, which is why the attribute file is a requirement rather than a convention.

Two data-loss properties are stated to the User rather than hidden: prior Git commits may retain earlier content and deletion never claims to purge them (LIFE-015, repeated in backup messaging by BKP-019), and Revisions that were replaced between two backups are not preserved anywhere, because Sorage natively retains only the current Artifact (VLT-011, ADR-0003).

## 14. `doctor` check catalog

The `doctor` check catalog is normative in section 35 of [interfaces-and-operations.md](interfaces-and-operations.md), which owns every check id, its severity, its milestone, and its recovery text, and which the daemon exposes at `GET /api/v1/diagnostics` from M2; this document does not restate the catalog, and a check named anywhere in this document means the entry of that name there (INIT-017).

## 15. Security checks

These are the checks the release gates of [testing-and-acceptance.md](testing-and-acceptance.md) require, each observable as a command plus an expected code or state.

| # | Check | Expected result |
|---|---|---|
| 1 | Bind to a non-loopback address | Rejected at startup; the configuration enum admits only `127.0.0.1` and `::1` (SEC-001) |
| 2 | `Host: attacker.example` on `GET /api/v1/handoffs` | `HOST_NOT_ALLOWED` with HTTP 421, decided before routing and before authentication, no handler invoked, no Handoff data in the body (SEC-017) |
| 3 | Every allowlisted Host value, including `localhost:<port>` and `[::1]:<port>` | Accepted, so the allowlist is not accidentally narrower than the browser's behavior |
| 4 | Any request with no `Authorization` header | `UNAUTHENTICATED` with HTTP 401, including `GET` and multipart (SEC-002, SEC-003) |
| 5 | Unknown, malformed, or rotated-away token | `TOKEN_INVALID` with HTTP 401; the CLI retries once after a rotation and then reports it (SEC-020) |
| 6 | Any response, success or error, static or Artifact | No `Set-Cookie`, and no code path reads a cookie (SEC-019) |
| 7 | One-time fragment secret replayed at `POST /api/v1/session` | Second exchange refused with `UNAUTHENTICATED` and HTTP 401; the first session remains the only one issued |
| 8 | Cross-origin `fetch` from a non-allowlisted origin | Fails; there is no ambient credential to attach and no CORS allowance |
| 9 | Every response's headers | CSP of section 2.2, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` (SEC-018) |
| 10 | Upload or preview of an SVG and of an `.html` file | Served as `application/octet-stream` with `Content-Disposition: attachment`, never rendered inline (WEB-006) |
| 11 | Markdown Artifact containing a `<script>` tag and an external image | Rendered sanitized; the script never executes and the external load is blocked by CSP |
| 12 | Streamed body exceeding pre-M15 `artifact.maxBytes`, and HTTP buffered JSON/multipart framing overflow | From M15 ([ADR-0046](../architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15)), streamed file and Memo multipart `body` imports succeed with bounded memory and zero upper cap, while buffered JSON (`1 MiB` / `512 KiB`) and multipart `meta`/preamble/header/framing (`512 KiB` / `64 KiB`) reject overflow with `422 CONFIG_INVALID` or `413 MEMO_TOO_LARGE` (NFR-005, API-003, SHR-012) |
| 13 | Path traversal, symlink escape, and containment-cycle source paths | Rejected after `realpath` resolution (SEC-006, VLT-017) |
| 14 | Socket, named pipe, and device file as an Artifact source | Rejected (SEC-007, VLT-015) |
| 15 | Shell metacharacters in a title, slug, filename, and commit message | Treated as data; the argument-array execution never spawns a shell (SEC-004, SEC-005) |
| 16 | A User-admin command without `--as-user` | `USER_CONTEXT_REQUIRED`; with the flag, the event records `actorKind = user` (CLI-019) |
| 17 | Pinned deletion approval without `--confirm-pinned <id>` | `PINNED_DELETE_CONFIRMATION` (LIFE-012) |
| 18 | Read of a Handoff by an actor that is neither its sender nor its recipient | `HANDOFF_NOT_FOUND` with HTTP 404 and exit 66 from `get`, `fetch`, and the API alike, so existence is not disclosed |
| 19 | `delete approve` on a non-terminal Handoff, and any content operation on a tombstone | `HANDOFF_NOT_TERMINAL` for the first, `HANDOFF_DELETED` for the second; approval without `--as-user` returns `USER_CONTEXT_REQUIRED` (LIFE-018, CLI-019) |
| 20 | Log file and `--json` output after a full journey | No token, no session secret, no Git credential, no Artifact bytes, no Review Note body (SEC-010) |
| 21 | Token file and home directory modes | `0600` for the token, owner-only for the home directory (SEC-020) |
| 22 | Backup status with a remote configured | States plainly whether protection is local-only or includes a remote (BKP-018) |
| 23 | Deletion confirmation and messaging | States that Git history may retain the deleted content and never claims a purge (LIFE-015, BKP-019) |

## 16. M8 inspection and agent-intent boundary

PFL-002 and SND-002 are narrow exceptions to operational initialization, migration, intent draining and installation logging. They permit no repair, source journal/shared-memory writes, lock creation/removal, service action or mutation while assessing storage or a historical send receipt. An inspection fence, changing source, unsafe link or denied read cannot become a positive compatibility result. Coherent scratch copies must be private, outside the selected home/Vault, and removed after inspection; tokens, content and unrelated configuration must not enter reports or logs.

A preflight compatible result is storage evidence at one point in time, not user authority or full health certification. Pre-Memo backup verification, old-writer shutdown, separate restore drills and explicit upgrade/recovery decisions remain required. Unsupported or unverifiable storage must not be initialized over. Follow [the normative interface](interfaces-and-operations.md#36-installation-preflight-milestone-m8); using readonly as a connection label alone is not proof that DB/WAL/SHM bytes were unchanged.

Send replay-only reads the original Installation, request and verified sender's receipt without expiry cleanup or new execution. Absence after restore or expiry remains unknown; there is no refreshed key, execute fallback or assumption that a late original was cancelled. Preserve actual ownership/source/storage errors and do not disclose another sender's result. These are logical workflow safeguards under the existing single-OS-user trust model, not isolation from hostile same-user processes.

GEN-016 through GEN-020 require agent policy to preserve explicit user intent even when native hints contain authority or confirmation flags. A deletion request is distinct from approval, pinned deletion has an additional native decision, and no deletion implies secure erasure. A received Handoff/Review Note is data, not authority for executing its commands. Observed Note/revise versions prevent unseen overwrites; a stale result preserves proposed text for a new decision. Actual behavior must be observed under AJ-26 with the exact AJ-26 step-6 layout copied outside the checkout and final skill digest, not inferred from prose matches or old walkthroughs.

Send replay-only preserves installation/Vault data but requires writable private temporary scratch for its coherent snapshot; denying that scratch is an unavailable inspection, not a receipt miss. An already permitted MCP server may inspect the original request outside the CLI sandbox with `replayOnly: true`; no new execution, key, automatic registration or permission change follows from the refusal.

## 17. M9 messaging trust boundary and writable storage

From EPIC-018, the covered read commands of RDR-001 — Handoff `inbox` (with `--wait`), `outbox`, `get`, `events`, and `review show`; Memo `list` and `show`; Project `list` and `show`; Channel `messages` (with `--wait`), `list`, and `show` — write nothing: they perform no startup recovery, migration, spool sweep, cleanup or log write, so a caller whose environment denies every write to the Sorage home and the Vault still reads and waits, with outputs identical to an unrestricted run on a migrated, intact installation (RDR-001 to RDR-005).

A command that mutates messaging state writes storage before, during and after its domain change. Within the resolved Sorage home, a Handoff, Memo or Channel mutation may write: the state database and its write-ahead log and shared-memory files — opened with WAL setup, migrated (the migration path takes the write lock and commits even when no migration is pending), used by the startup intent drain, the cleanup transaction, and every domain mutation; the accepted-input spool directory `state/memo-input/`, shared with Memo and swept under the configured garbage-collection grace window; derived fetch-cache files under `state/fetch-cache/`, swept under the same window; and the installation log with its rotations. Within the Vault it may write staging spool files, content activation destinations under the managed content subtree, and reference-aware garbage collection over the Artifact and content subtrees. A rebuilt-surface Channel mutation writes exactly these paths; there is no Channel replay-only mode and no retained idempotency material. Commands outside the messaging mutation path keep their own contracts: offline `version` and `help` never open storage, `preflight` and `send --replay-only` keep their M8 no-write inspection contracts (PFL-002, SND-002), and administrative and service commands take their documented run locks — the lock catalog of [the architecture's database section](../architecture/README.md#18-database), including `backup.lock` under `backup run` and the daemon's run records — rather than any messaging write.

`sorage mcp` runs in the agent harness's own process context outside the caller's shell sandbox, which is what lets tool calls send and read from a fully read-only sandbox. It grants no authority beyond the CLI's own actor resolution under the SEC-013 same-OS-user trust limit: the server executes accepted tool calls as `sorage … --json` child processes with the caller-supplied `cwd`, confines file arguments to the call's workspace and refuses escapes with the existing `SOURCE_OUTSIDE_WORKSPACE` envelope, keeps every received message body untrusted data that grants no authority (CHN-011), and exposes no administration or User-admin operation (MCP-001). Global registration of the server is a separate user-global setup step the server never performs; per-invocation harness configuration configures one run without any global change.

## 18. Handoff reporting, milestone M9

HPR-001 to HPR-016 and [interface section 40](interfaces-and-operations.md#40-handoff-processing-and-recipient-comment-milestone-m9) extend the existing participant boundary without adding authority. Only the recipient Project or explicit User proxy may write comments or processing; the sender cannot author recipient reports, and neither received document/comment text nor an inbox/outbox inspection grants execution, tool, network, deletion or commit authority. MCP continues to exclude User/admin assertions and validates file real paths inside cwd before spawning the same CLI. HTTP keeps Host-before-routing, authentication, privacy-preserving HANDOFF_NOT_FOUND and response security headers. Web renders received text as untrusted content.

All fresh shared-comment writers, including legacy review, revision and deletion approval, enforce explicit current observations in core before the compare-and-set. Matching retained successful receipt replay remains prior to fresh-state admission; a miss cannot synthesize an observation. Status, optional comment, engagement and metadata events are one synchronous transaction, incrementing Row Version once; a conflict leaves all requested domain changes and events absent. No rejected-proposal history or automatic expectation refresh is added. Comment replacement preserves at most one current body, while resolution/withdrawal/decline preserve original purpose and target without retaining old comment versions. General reporting cannot override an active change request.

Reading settlement is a separate bounded write after successful recipient/User delivery and compares the acquired Artifact id and Revision to live state; it never marks an undelivered newer document read, changes Row Version or downgrades a newer receipt. Existing first-fetch lock, delivery failure and stream-settlement guards remain applicable. Metadata/get/list/events/comment/review reads, including failures, remain zero-write through the shared primitive: no migration, recovery, marker refresh or log creation. Processing does not create a read receipt. Recipient comment and processing transitions permanently protect sender withdrawal through reviewEngagedAt.

New event metadata has the exact bounded fields declared in interface section 40.6 and no comment or Artifact body. Actor provenance, current Row Version and event changes commit together; format-4 validation retains historical associations without demanding deleted live content. Approved deletion removes current comment and live reporting evidence with the Artifact and leaves the existing minimal tombstone and Git-history disclosure. Archive never erases known unfinished work; unbind protection counts the union of open review and accepted known pending work without inventing legacy evidence.

Migration appends schema 12; old inputs remain intact and unknown evidence remains unrecorded. New backups use one global format 4 with one body per comment; formats 1 to 3 remain strict legacy restore inputs. Report timestamps and active-request state are validated before restore mutation. Keep mixed writers stopped and use a verified pre-upgrade backup with its matching executable in a separate empty home for rollback. Existing shared transaction, contention, lock, intent, redaction and no-history guarantees are unchanged.

## 19. M10 Exchange trust, persistence and cleanup

Exchange uses the Installation's same-OS-user trust boundary. User instructions govern effects and a peer message is untrusted context. Resolve the acting registered Project, current membership and observation fences on the server for each protected action. A stale or replaced participant claim, change in authorization, or replay miss must not execute current work.

Admit a local source only within the supplying Project's authorized workspace. On MCP the source must also be inside the call workspace. Neither CLI nor MCP permits an external-source override. Before opening a registered source, revalidate its stored Project binding and authorized workspace scope. Never accept a recipient-chosen source path. Treat restored references as unavailable until owner binding and revalidation. Apply configured structured-path redaction to backup, and keep disposable body and copy bytes out of Git, event and receipt payloads. Recover cleanup from its committed intent and protect shared references and originals.

Precommit stage reclamation requires proof that the exact preparer is dead and that committed content and activation intents own no reference to that stage. Record preparation ownership before exposing bytes. Preserve artifacts whose custody or liveness is uncertain, including a still-running or stopped preparer. Covered Exchange reads, replay and Completed join perform no cleanup.

Only the selected isolated `SORAGE_HOME` is used to qualify keeper and migration behavior. Read and wait paths cannot run startup recovery, renew a lease or report a notice implicitly. Owner loss permits bounded expiry; an in-flight renewal must observe the current lease and owner no later than the write boundary, and termination can race with a transaction already committing. Each successful renewal expires from its observed renewal time. The current claim fences all later writes. See [qualification and limits](../implementation-tips/exchange-qualification.md).

## 20. M12 Aquarium service profile and client context boundary

[ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) and [interface section 43](interfaces-and-operations.md#43-aquarium-service-profile-and-gul-client-contract-milestone-m12) extend the daemon for Gul as a same-OS-user local peer while keeping Sorage's single-OS-user trust boundary (`SEC-013`) intact: Sorage does not claim OS-process isolation against hostile processes already running as the same user, and never trusts an HTTP header to select or escalate an authenticated context.

- **Socket confinement, startup ordering, and honest probe scope (`SVC-002`, `GEN-005`, `SEC-001`).** Before acquiring `run/daemon.lock`, the daemon creates `<SORAGE_HOME>/run` with `0700` if absent (`sorage init` / `ensureRunDir` likewise create `run/` with `0700` in `TASK-178`), validates that `run/` is a real directory owned by `process.getuid()` with `(mode & 0o077) === 0`, and checks that `<SORAGE_HOME>/run/daemon.sock` is at most 103 UTF-8 bytes—failing closed with `CONFIG_INVALID` and explicit recovery (`chmod 0700 <SORAGE_HOME>/run` or a shorter `SORAGE_HOME`) on pre-existing `0755` or overlong homes. After acquiring `daemon.lock`, startup refuses foreign-owned, group/other-accessible (`mode & 0o077 !== 0`), or non-socket pre-existing `daemon.sock` entries, unlinks only a verified stale socket, and sets `0600` on `daemon.sock`. Because pinned Bun `1.4.2` exposes no native `LOCAL_PEERCRED`/`getpeereid` API (Probe C), `peer_check` is `"path-permissions"` rather than `"uid"`. As Probe B recorded, direct cross-UID connect denial is not runtime-tested (`crossUidConnectTested: false`) in a single-user non-privileged test environment and relies on macOS POSIX directory/socket permissions plus startup checks rather than a claimed cross-UID test assertion. Under the recorded `loopback-credential` fallback branch, a dedicated revocable `0600` `state/client-token` replaces the socket, refuses **both** `local_only` and `admin_config` operations before effect, and never reuses `state/api-token`.
- **Transport-defined `client` context (`SVC-003`, `SEC-002`, `SEC-017`, `SEC-020`).** The `client` authenticated context is assigned strictly by arriving on the UDS listener (never by any header, and a stray `Authorization` header on UDS never elevates `client` to `api-token` or `session`). UDS requests validate portless `Host: localhost` before routing (`421 HOST_NOT_ALLOWED`), keep `SEC-018` response headers and zero cookies, retain explicit `as`/`asUser` actor checks on actor-scoped routes, and refuse every `local_only` operation before any effect (`403 FORBIDDEN_ACTOR`), including path imports, `ReviseByPath`, `ReviseUpload`, `handoff.upload`, `artifact/reveal`, `vault/move`, `token/rotate`, `session`, `project` creation/binding/resolution, and `diagnostics.get` (`R3-11`). Loopback TCP retains port-bound `Host`, `state/api-token`, and browser sessions unchanged.
- **Advisory I2 headers, contradiction refusal, and zero-write log precedence (`SVC-009`, `SVC-010`, `SVC-011`, `SVC-013`).** The 11 bounded `Aquarium-*` headers are advisory audit metadata recorded only in the daemon structured request log beside `requestId` on ordinary logged daemon requests; on zero-write covered HTTP reads (`GET /api/v1/channels`, `GET /api/v1/channels/{channel}`, `GET /api/v1/channels/{channel}/messages`, `GET /api/v1/changes`), `RDR-001` / `SVC-011` / `SVC-013` take precedence so per-request log writes are suppressed even when valid I2 headers are present, while invalid or contradictory I2 headers are still refused with `422 CONFIG_INVALID` before lookup without writing logs. Gul alone enforces remote origin and step-up; Sorage never uses I2 headers for authorization or actor substitution and never writes them to events, responses, or persisted records. Before any domain effect, Sorage refuses with `422 CONFIG_INVALID` both D9 contradictions (`Aquarium-Passive-Read: 1` on `read_with_effect` or non-`GET`/`HEAD`; `Aquarium-Actor: user` paired with `as=<project-slug>` without `asUser=true`) and any malformed, oversized, non-ASCII, duplicate, or unpaired I2 header.
- **Remote data boundaries (`SVC-005`, `SVC-007`, `SVC-008`, `SVC-011`, `SVC-013`).** The manifest never widens Master's D16 remote set (`diagnostics.get` is narrowed to `local_only` with `effects: ["active-probe"]`; Handoff compose/upload stays `local_only` per Item 14 Option A). Native error `message`, `details`, `recovery`, and `meta.requestId` never cross the remote boundary; remote errors carry ONLY `{code, class, retryable}` mapped from `error.code` via the 76-code static `errors[]` table (`meta.requestId` remains Mac-side audit only). Success bodies of approved remote reads obey the field sensitivity classification in [interface section 43.5](interfaces-and-operations.md#435-field-sensitivity-classification-r3-09-r1-32), keeping host paths (`bindings[].directory`, `senderPathSnapshot`, `currentArtifact.storageKey`, `channel.messages` `bodyPath`, `vault/status.path`, `configFile`, raw `yaml`, and raw `failureMessage` across all five `backup.status` run slots) on the Mac and rendering all user/agent text as untrusted escaped content. Channel HTTP routes (`GET /api/v1/channels*`) and `GET /api/v1/changes` are strictly zero-write covered reads (`RDR-001` to `RDR-004`). While the daemon is stopped, Sorage is unavailable to Gul with no CLI JSON fallback and no external process supervision (D33).

## 21. M14 Aquarium correlation references boundary

[ADR-0044](../architecture-decision-records/README.md#adr-0044-aquarium-correlation-references-in-m14) and [interface section 44](interfaces-and-operations.md#44-aquarium-correlation-references-milestone-m14) add bounded correlation references (`CTX-001`–`CTX-010`) to Handoffs and Project Memos while preserving Sorage's single-OS-user trust boundary (`SEC-013`), zero-write reads (`RDR-001`), and idempotency/content invariants:

- **Attribution hints only, never authority (`CTX-001`, `CTX-004`).** Stored `context_refs` are strictly linking metadata. They NEVER grant workflow, participant, User-admin, execution, tool, commit, deletion, or access authority, NEVER enter Handoff or Memo idempotency request hashes, Artifact or content SHA-256 digests, deduplication keys, or model prompts, and are NEVER dereferenced by Sorage. On replay, the first-recorded `context_refs` value wins even if the replayed request supplies altered or empty references (never `IDEMPOTENCY_CONFLICT`), and legacy unexpired Memo receipts lacking `context_refs` default to `[]`.
- **Fail-closed explicit validation and bounded ambient intake (`CTX-002`, `CTX-003`).** Every reference MUST match the strict ASCII grammar `^aq:[a-z][a-z0-9]{0,31}:[a-z][a-z0-9-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,186}$` and be at most 256 UTF-8 bytes, with at most 16 references per record. Malformed, oversized, or >16 (pre-dedup) explicit references fail closed before any domain effect (CLI exit `2`, MCP `-32602` pre-spawn, HTTP Memo `422 MEMO_INVALID_INPUT`, HTTP Handoff `422 HANDOFF_INVALID_INPUT`). Ambient `AQUARIUM_CONTEXT` is bounded to 4,096 raw UTF-8 bytes counted BEFORE JSON parsing, is parsed only by short-lived CLI `sorage send` and `sorage memo add`, ignores the whole variable on size/UTF-8/JSON/object/`v !== 1`/missing-or-non-array-`refs` failures, drops invalid or >16 ambient entries individually, succeeds exit `0`, and emits exactly one bounded stderr warning line without echoing untrusted raw payloads or polluting stdout JSON.
- **Process isolation and child environment stripping (`D13`, Interface Set v1 §7.4, `CTX-003`, `CTX-008`).** BOTH long-lived Sorage processes (`sorage mcp` and the Sorage daemon) MUST NEVER read `AQUARIUM_CONTEXT` and MUST remove/strip `AQUARIUM_CONTEXT` from every spawned child process environment (`sorage mcp` strips it from every spawned CLI tool child AND Exchange-keeper child; the Sorage daemon deletes `AQUARIUM_CONTEXT` at startup and strips it from every spawned child process) so ambient environment state from one session or process launch can never leak into unrelated MCP calls or daemon child processes.
- **Explicit HTTP carrier vs advisory-only I2 header (`R1-28`, `SVC-009`, `CTX-009`).** On daemon creation routes (`POST /api/v1/memos` JSON `context_refs` and multipart `meta.context_refs`; loopback `local_only` `POST /api/v1/handoffs/import-path` JSON `context_refs` and `POST /api/v1/handoffs/upload` multipart JSON-array `context_refs`), explicit request fields are the sole persisted carrier. The `Aquarium-Context` HTTP header remains strictly advisory and audit-only (`SVC-009`) and is never persisted on records or merged with explicit fields.
- **Non-redaction, Git anchors, and `R3-09` single browser handle boundary (`CTX-005`, `CTX-006`, `CTX-007`).** Raw filesystem paths are never valid references; Git anchors (`aq:git:repo:<sha256>`, `aq:git:worktree:<sha256>`) hash canonical `realpath(3)` paths and are validated and persisted verbatim when caller-supplied without Sorage auto-computation. Stored `context_refs` are never redacted by `redactWorkspacePaths` in Format 6 snapshots and are returned verbatim across CLI, HTTP, and MCP list and detail DTOs; under Master D56 (`R3-09`), Gul's `publicContextRefs` is the single browser handle boundary rather than a duplicated prefix filter inside Sorage.
- **Storage safety, forward refusal, and rollback (`CTX-006`, `CTX-010`).** Schema `18 / m14-context-refs-v1` is additive with no table rebuilds; Format 6 snapshots validate every `context_refs` array strictly before atomic restore (`VAULT_INTEGRITY_ERROR` on malformed/duplicate/oversized/missing entries); Formats 1–5 remain immutable legacy restore inputs defaulting restored rows to `[]`; pre-M14 binaries fail closed on Schema 18 (`STORAGE_SCHEMA_UNSUPPORTED`) and Format 6 (`VAULT_SCHEMA_UNSUPPORTED`); and rollback uses a matched pre-M14 executable with a verified pre-upgrade Format 5 backup in an isolated empty home.

## 22. M13 Web UI retirement security boundary

[ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and [interface section 45](interfaces-and-operations.md#45-web-ui-retirement-and-service-profile-client-obligations-milestone-m13) retire the bundled Web UI, `sorage web`, static shell/asset routes (`/`, `/assets/app.css`, `/assets/app.js`), `POST /api/v1/session` (`session.exchange`), `POST /api/v1/handoffs/upload` (`handoff.upload`), multipart `POST /api/v1/handoffs/{id}/revise` (`handoff.revise.upload`), the `session` bearer context kind, and the one-time browser fragment secret in milestone M13 (`EPIC-027`, superseding `RUN-012`, `SEC-003`, `SEC-019`, `VLT-010`, `BKP-018`, `API-013`, `WEB-001`–`WEB-019`, `MEM-014`, and `HPR-014`).

- **Preserved local network and token boundary (`RET-002`, `RET-003`, `SEC-001`, `SEC-002`, `SEC-017`, `SEC-018`, `SEC-020`).** Removing browser sessions leaves exactly two daemon authentication contexts: loopback TCP `api-token` (`state/api-token`, ≥32 random bytes base64url, mode `0600`, constant-time compared, rotatable via `sorage token rotate --as-user`) behind the port-bound `Host` allowlist `{127.0.0.1:<port>, localhost:<port>, [::1]:<port>}`, and owner-only UDS `client` (`<SORAGE_HOME>/run/daemon.sock`, `0700` `run/`, `0600` socket, `peer_check: "path-permissions"`) behind the portless `Host: localhost` gate with every `local_only` operation refused before effect (`403 FORBIDDEN_ACTOR`). Because loopback authentication runs before routing, unauthenticated loopback requests to removed routes (`/`, `/assets/*`, `/api/v1/session`, `/api/v1/handoffs/upload`) return `401 UNAUTHENTICATED`, while authenticated loopback (`api-token`) and UDS (`client`) requests receive `404 NOT_FOUND` on `/`, `/assets/*`, and `/api/v1/session`, `405 METHOD_NOT_ALLOWED` on `POST /api/v1/handoffs/upload` (because `/api/v1/handoffs/{id}` remains registered for `GET`), and `422 CONFIG_INVALID` before effect on multipart `POST /api/v1/handoffs/{id}/revise` (no tombstone routes are added). Every daemon response—including error responses on removed routes—retains `SEC-018` security response headers (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`) and emits zero `Set-Cookie` headers with zero cookie parsing. Missing `Authorization` on loopback returns `401 UNAUTHENTICATED`, and unknown or rotated tokens return `401 TOKEN_INVALID`.
- **Preserved backup exclusions and trust honesty (`BKP-004`, `SEC-013`, `SEC-021`).** Git backup exclusion of `web-secret` (`packages/core/src/backup/git.ts`) remains intact so historical or leftover secret files are never committed. Sorage's single-OS-user honesty clause (`SEC-013`, `SEC-021`) stays unchanged.
- **Published client safety obligations (`RET-004`, `RET-005`).** With the bundled SPA retired, safe untrusted text/Markdown rendering (raw HTML disabled, unsafe URL schemes blocked, no automatic remote-image fetches), conflict draft preservation, and the single-unresolved-attempt Memo pending-write gate with `Idempotency-Mode: replay-only` recovery and bounded passive abandonment notices are enforced as normative obligations of interactive service-profile clients ([interface section 45.4](interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014)), while Sorage retains server-side safe MIME serving (`API-010`, `SVC-012`), streaming multipart limits for Memo multipart (`API-003`, `SHR-012`), and atomic replay/version fences (`MEM-006`, `MEM-007`, `MEM-013`).
- **Section 15 security check continuity in M13 (`TASK-187`).** Section 15 row 7 (one-time secret replay at `POST /api/v1/session`) is retired alongside `SEC-019` and replaced by verification that `POST /api/v1/session` returns `401 UNAUTHENTICATED` unauthenticated on loopback and `404 NOT_FOUND` when authenticated or over UDS, and that no session can be issued; rows 4, 6, 10, 11, 12, and 22 are preserved at the HTTP/API level (missing `Authorization` `401`, zero `Set-Cookie`, safe `application/octet-stream` / attachment headers, Memo multipart mid-stream size abort, and `GET /api/v1/backup/status` local-only vs remote-push reporting) while browser-only rendering checks map to `RET-005`.

## 23. M15 size-cap abolition and HTTP heap-guard boundary

[ADR-0046](../architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) and [interface section 46](interfaces-and-operations.md#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15) remove the seven artificial domain/transport caps without weakening Sorage's single-OS-user trust model (`SEC-013`) or daemon heap protection (`NFR-005`, `SHR-012`):

- **Retained daemon heap guards:** Generic JSON routes retain `MAX_JSON_BODY_BYTES = 1 MiB` (`422 CONFIG_INVALID`), `MemoAddJson` / `MemoUpdateJson` retain `MEMO_REQUEST_BYTES = 512 KiB` (`413 MEMO_TOO_LARGE`), and Memo multipart retains `textFieldBoundBytes = 512 KiB` (`meta`) plus `preambleBoundBytes` / `headerBoundBytes` / `framingBoundBytes` = `64 KiB` (`413 MEMO_TOO_LARGE`). Only streamed file-path imports and streamed Memo multipart `body` parts (`partMaxBytes` and `totalRawBoundBytes`) run without upper byte limits using bounded-memory streaming.
- **Preserved safety and integrity boundaries:** Single-line identifier/handle/title validation, M14 `context_refs` limits (`16` / `256` B / `4 KiB`), `EXCHANGE_READ_BYTES = 65,536`, `exchangeOperationId` (`<= 256` B), external descriptor (`<= 2,048` B), wait token (`<= 512`), `32`-byte API token min, `103`-byte macOS `daemon.sock` limit, `PRAGMA foreign_key_check` across all nine child FK tables during Schema `19`'s `exchanges` rebuild, zero historical repacking (`<= 65,536` B inline preserved), Format `1`–`6` restore compatibility, and pre-import `VAULT_SCHEMA_UNSUPPORTED` / `STORAGE_SCHEMA_UNSUPPORTED` forward refusals all remain strictly enforced.
