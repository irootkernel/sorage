# Interfaces and Operations

This document owns the concrete surfaces of Sorage: filesystem layout, CLI syntax, error and exit codes, the local HTTP API, the Web information architecture, and the operational procedures for the daemon, Git backup, and restore.

It sits below [required-specification.md](required-specification.md), the accepted decisions in [../architecture-decision-records/README.md](../architecture-decision-records/README.md), and [../architecture/README.md](../architecture/README.md); where this document appears to disagree with any of them, they win.

Every surface is tagged with the milestone at which it must exist: `M1` CLI core, `M2` daemon with local HTTP API and Web UI, `M3` Git backup, scheduling, and packaging, `M4` CLI Handoff detail reads, and `M5` Web User body compose.

## Project Memo extension boundary

M7 adds the independent [Project Memo contract](project-memos.md), including its complete command/endpoint catalog, DTOs, error mappings, field bounds, scope, concurrency, Web flow, and snapshot migration. Those are required design outcomes whose implementation status belongs only to the roadmap. Existing Handoff routes and outputs below remain unchanged. Memo-specific implicit User provenance, required mutation expectations, created-time pagination, and snapshot-format-2 additions are explicit extensions rather than reinterpretations of the legacy Handoff workflow.

## 1. Canonical product and runtime identity

| Item | Canonical value |
|---|---|
| Product | `Sorage` |
| Korean name | `소라게` |
| Repository | `irootkernel/sorage` |
| CLI executable | `sorage` |
| Default home directory | `~/.sorage/` |
| Home directory override | `SORAGE_HOME` |
| Configuration | `<home>/config.yaml` |
| Default Vault path | `~/.sorage/vault` |
| Vault marker | `.sorage-vault.json` |
| Default server bind | `127.0.0.1:46321` |
| macOS LaunchAgent label | `xyz.rootkernel.sorage` |
| Roadmap Epic ID format | `EPIC-NNN` |
| Roadmap Task ID format | `TASK-NNN` |

Every command MUST honor `SORAGE_HOME` as the home-directory override and MUST fall back to `~/.sorage` when the variable is unset (INIT-015); this is normative, not a testing convenience, and integration tests rely on it to run against a clean temporary home.

Every path in this document that begins with `~/.sorage/` means `$SORAGE_HOME/` when the variable is set.

Home layout:

```text
~/.sorage/
├── config.yaml
├── config.yaml.bak               # single last-known-good copy, replaced only after validation
├── vault/                        # default Vault, configurable
├── state/
│   ├── sorage.sqlite3            # plus -wal and -shm
│   ├── api-token                 # M2, mode 0600, at least 32 random bytes, base64url
│   └── backups/                  # database snapshots taken with VACUUM INTO
├── logs/
│   └── sorage.log                # plus rotated files
└── run/
    ├── daemon.json               # {pid, host, port, startedAt, version, installationId}
    ├── daemon.lock
    ├── config.lock
    ├── backup.lock
    ├── vault-move.lock
    ├── migration.lock
    └── inbox-marker.lock
```

Each lock record is written to a unique temporary file with `O_EXCL` and atomically published at the lock path with a hard link. Lockfiles contain `{pid, startedAt, hostname}`; `config.lock` is stale after 30 seconds or a dead pid, and `daemon.lock`, `backup.lock`, `vault-move.lock`, `migration.lock`, and `inbox-marker.lock` are stale only when the recorded pid is dead. Marker refresh retries a live marker-lock conflict for up to five seconds, then warns without failing the domain command.

The legacy `migration.lock` file is not the runner's lock: under the resolved NFR-009 contract, schema migration serializes on the database write lock through `BEGIN IMMEDIATE` and the internal `migration_lock` table, and each waiter re-checks the schema history after serialization before applying anything, so two processes racing on the same fresh upgrade cannot reapply it, while different later migration sets may still apply serially under the same rule (NFR-009, section 38.7). A present file is an inspection signal only: a live record is honored as an owner signal and stale evidence is preserved, and no operational surface acquires or deletes it.

Nothing under `~/.sorage/state`, `~/.sorage/logs`, or `~/.sorage/run` is ever committed to Git.

## 2. Configuration ownership and normative defaults

`config.yaml` stores installation-wide settings only:

- Schema version and configuration revision
- Installation identity
- Vault path and import mode
- Loopback server settings
- Sender, Handoff, and Artifact policy
- Git backup policy
- Garbage-collection policy
- UI and logging preferences

It does not store:

- Project records
- Project directory bindings
- Handoffs, Artifacts, or Review Notes
- The API bearer token
- Git credentials
- Runtime pid, port, or lock state

Projects and bindings live in SQLite so that no operation has to write YAML and the database atomically (CFG-017).

Every configuration leaf except `installationId` (and, from M15 under [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15), optional deprecated `artifact.maxBytes`) declares a normative fixed default in [schemas/config.schema.json](schemas/config.schema.json); `installationId` is generated by `sorage init`, and `sorage config show --json` on a fresh installation returns that generated identifier together with exactly the declared defaults (CFG-020).

| Key | Type | Default | Notes |
|---|---|---|---|
| `schemaVersion` | integer, const `1` | `1` | Raised only by a schema migration |
| `configRevision` | integer ≥ 1 | `1` | Monotonic; incremented by every Sorage-mediated write (CFG-002) |
| `installationId` | UUID string | generated at `init` | The only leaf without a fixed default; it is created once and never rewritten |
| `vault.path` | string | `~/.sorage/vault` | Changed only through `sorage vault move --to <path>` (CFG-013, CFG-014) |
| `vault.importMode` | const `copy` | `copy` | The MVP imports by copy only (VLT-004) |
| `server.host` | enum `127.0.0.1`, `::1` | `127.0.0.1` | Loopback literals only; the name `localhost` is not accepted as a bind address (SEC-001) |
| `server.port` | integer 1024–65535 | `46321` | A change requires a controlled daemon restart (RUN-008) |
| `server.autoStart` | boolean | `false` | Milestone M2; no daemon exists in M1 |
| `server.openBrowserOnStart` | boolean | `false` | Milestone M2 |
| `handoff.allowUnregisteredSenders` | boolean | `true` | Unregistered Workspaces may send; they may never receive |
| `handoff.requireRegisteredRecipient` | const `true` | `true` | Fixed by PRJ-012 |
| `handoff.inboxMarker` | boolean | `false` | When true, every creation or state change rewrites `.sorage/INBOX.md` under each recipient binding directory (HND-026) |
| `artifact.maxBytes` | integer ≥ 1 (optional deprecated in M15) | omitted in M15 (pre-M15: `104857600`) | Pre-M15 enforced mid-stream; from M15 ([section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)), optional deprecated key validated when present and ignored at runtime |
| `artifact.externalSourcePolicy` | enum `workspace_only`, `workspace_or_explicit` | `workspace_or_explicit` | Governs `SOURCE_OUTSIDE_WORKSPACE` and `--allow-external-source` |
| `artifact.verifyChecksumOnFetch` | boolean | `false` | Rationale below |
| `gitBackup.enabled` | boolean | `false` | Milestone M3; off in a M1 installation |
| `gitBackup.schedule.type` | const `daily` | `daily` | Milestone M3 |
| `gitBackup.schedule.at` | string `HH:MM` | `03:00` | Local time in `gitBackup.schedule.timezone` |
| `gitBackup.schedule.timezone` | IANA zone string | `UTC` | The DST rules of BKP-026 apply to this zone |
| `gitBackup.schedule.catchUpAfterMissedRun` | boolean | `true` | At most one catch-up run after a start (BKP-015) |
| `gitBackup.commit.messageTemplate` | string | `sorage backup: {timestamp}` | BKP-010 |
| `gitBackup.push.enabled` | boolean | `false` | Toggled by `backup enable-push` and `disable-push` (BKP-025) |
| `gitBackup.push.remote` | string | `origin` | Milestone M3 |
| `gitBackup.push.branch` | string | `main` | Milestone M3 |
| `gitBackup.largeArtifactWarningBytes` | integer ≥ 1 | `26214400` | Import warns above this size while backup is enabled |
| `gitBackup.snapshot.redactWorkspacePaths` | boolean | `true` | Redact `senderPathSnapshot`, binding paths, and path fields inside event `metadataJson` in the export |
| `ui.defaultPageSize` | integer 10–200 | `50` | Cursor page size |
| `ui.showArchivedByDefault` | boolean | `false` | Equivalent of `--include-archived` |
| `ui.timezone` | string or null | `null` | `null` means the system zone; timestamps are always stored in UTC (NFR-007) |
| `logging.level` | enum `debug`, `info`, `warn`, `error` | `warn` | Applies to operational processes; M8 inspection paths do not log (RUN-009) |
| `logging.includeFullPaths` | boolean | `false` | Path redaction is optional and stable IDs are always kept (SEC-011) |
| `logging.rotation.maxBytes` | integer ≥ 1 | `10485760` | Rotate `sorage.log` at this size |
| `logging.rotation.maxFiles` | integer ≥ 1 | `5` | Rotated files retained |
| `gc.graceHours` | integer ≥ 1 | `24` | Age before an unreferenced file under `artifacts/` may be swept |

`artifact.verifyChecksumOnFetch` defaults to `false` because a fetch is a read on the hot path and re-hashing a 100 MiB Artifact on every `sorage fetch` would make the common case slow for a failure mode that has three other detectors: `vault verify`, `backup verify`, and the mandatory verification inside `revise`, `accept`, backup, and restore (VLT-023).

Turning it on trades fetch latency for immediate detection, and an installation that stores small documents should consider it.

## 3. Initialization

`sorage init` creates the home directories, `config.yaml`, the installation identity, the operational database, and the Vault marker; from milestone M2 it also creates the API token at `~/.sorage/state/api-token` (INIT-003).

### 3.1 Non-interactive, milestone M1

```bash
sorage init \
  --vault "$HOME/.sorage/vault" \
  --non-interactive
```

| Flag | Milestone | Effect |
|---|---|---|
| `--vault <path>` | M1 | Sets `vault.path`; the default is `~/.sorage/vault` |
| `--non-interactive` | M1 | Never prompts; missing answers use documented defaults (INIT-005) |
| `--reconfigure` | M1 | Explicit repair or reconfiguration of an existing installation (INIT-006) |
| `--port <n>` | M2 | Sets `server.port` |
| `--start-daemon` | M2 | Starts the daemon after a successful init |
| `--initialize-git` | M3 | Initializes the Vault as a Git repository and writes `.gitattributes` (INIT-007, BKP-022) |
| `--enable-daily-backup` | M3 | Enables the daily schedule (INIT-008) |
| `--backup-at <HH:MM>` | M3 | Sets `gitBackup.schedule.at` |
| `--timezone <tz>` | M3 | Sets `gitBackup.schedule.timezone` |
| `--install-service` | M3 | Installs the `xyz.rootkernel.sorage` LaunchAgent (INIT-009) |

Passing a M2 or M3 flag to a build that does not implement it is a usage error, not a silent no-op.

### 3.2 Interactive wizard, milestone M3

```bash
sorage init
```

The wizard asks ten questions in order (INIT-004):

1. Vault path
2. Whether to create it
3. Server port
4. Whether to install the `xyz.rootkernel.sorage` macOS LaunchAgent
5. Whether to start the daemon
6. Whether to initialize the Vault as a Git repository
7. Whether to enable daily backup
8. Daily time and timezone
9. Whether to enable remote push
10. Whether to register a first Project (INIT-010)

The wizard prints a full summary and asks for one final confirmation before it mutates anything.

The wizard reads its answers one line at a time from standard input, so it works on a terminal and under a pipe. A declined confirmation prints `Nothing was changed.` and exits 0; input that ends before the wizard finishes exits 2 with the `--non-interactive` hint and mutates nothing. Options other than `--vault` (which pre-seeds the first question's default) are usage errors in wizard mode, because the wizard asks its own questions.

### 3.3 Idempotency

When a valid installation already exists:

- `init` reports the current status and exits 0.
- It does not overwrite `config.yaml`, the database, the Vault marker, or a Git repository.
- It suggests `sorage init --reconfigure` for a deliberate change.
- `sorage init --reconfigure --install-service --non-interactive` preserves those installation-owned files while installing or refreshing the LaunchAgent; repeating it is idempotent, and its JSON result keeps `outcome: "already-initialized"` and adds the `service` object only when that action actually ran.

When an invalid configuration exists (INIT-013):

- `init` stops and reports the validation errors.
- It suggests `sorage doctor` and explicit repair.
- It never deletes or replaces a user file.

## 4. Pre-initialization gate

Before initialization the implemented commands below may run (INIT-011). M8 adds `sorage preflight` as the narrowly scoped inspection exception defined in [section 36](#36-installation-preflight-milestone-m8):

```text
sorage init
sorage help
sorage --help
sorage version
sorage completion
sorage doctor
```

Every other command returns `NOT_INITIALIZED` with the expected configuration path and `sorage init` as the suggested command (INIT-012).

This gate also applies to `send --replay-only`: an absent configuration returns NOT_INITIALIZED/78 without creating the home or an installation log. That failure does not authorize initialization or ordinary send.

Human form:

```text
ERROR [NOT_INITIALIZED]

Sorage has not been initialized.

Expected configuration:
  /Users/<user>/.sorage/config.yaml

Run:
  sorage init
```

JSON form:

```json
{
  "ok": false,
  "error": {
    "code": "NOT_INITIALIZED",
    "message": "Sorage has not been initialized.",
    "details": {
      "expectedConfigPath": "/Users/<user>/.sorage/config.yaml"
    },
    "recovery": {
      "suggestedCommand": "sorage init"
    }
  },
  "meta": {
    "requestId": "uuid"
  }
}
```

## 5. Configuration commands, authority, and reload

```bash
sorage config show
sorage config show --json
sorage config validate
sorage config set <key> <value> --as-user [--expected-revision <n>]
sorage config edit --as-user
```

Rules:

- `show` and `validate` are read-only, need no User context, and work while the daemon is unavailable.
- `set` and `edit` are User-admin operations and fail with `USER_CONTEXT_REQUIRED` without `--as-user`.
- `config edit` opens `$EDITOR`, captures the configuration revision and the ETag at the moment the editor opens, validates after the editor exits, and leaves the previous valid file active on failure (CFG-015).
- Both writes preserve existing comments and key order, verified by a round-trip diff over an annotated fixture (CFG-018).
- A successful write increments `configRevision` and appends `CONFIG_CHANGED`.
- A stale expected revision or a changed ETag returns `CONFIG_CONFLICT`.
- `server.host` accepts only `127.0.0.1` and `::1`.

### 5.1 Authority and concurrency

CFG-019 applies from milestone M1, with its daemon clause phrased conditionally: once the daemon exists, a running daemon is the only writer of `config.yaml` and the CLI routes writes through `PUT /api/v1/config` with `If-Match`. From M11 (`TASK-148`), daemon-routed `sorage config set` preserves full parity with the direct CLI path: it enforces `--as-user` (`USER_CONTEXT_REQUIRED` when absent), forwards `--expected-revision <n>` against the daemon's current configuration revision, and renders both human and `--json` outputs consistently.

When no daemon is running the CLI writes the file itself while holding `~/.sorage/run/config.lock`, following the ten-step atomic write of `../architecture/README.md` section 21.

The ETag is the SHA-256 of the canonical file bytes, not a function of `configRevision`, because a manual edit in an external editor changes the file without touching the counter; `--expected-revision <n>` compares the counter and the recomputed ETag comparison runs underneath it, so an out-of-band edit produces `CONFIG_CONFLICT` even when the counter still matches.

The daemon applies reloadable fields after its successful write; `POST /api/v1/runtime/reload` remains available for adopting an out-of-band manual edit, which is detected through the content-hash ETag.

### 5.2 Reload versus restart

| Field | Applies on |
|---|---|
| `schemaVersion` | Migration only; not user-editable |
| `configRevision` | Maintained by Sorage |
| `installationId` | Immutable after `init` |
| `vault.path` | `sorage vault move --to <path>` only (CFG-013) |
| `vault.importMode` | Fixed at `copy` |
| `server.host` | Daemon restart (RUN-008) |
| `server.port` | Daemon restart (RUN-008) |
| `server.autoStart` | Reload; affects the next start |
| `server.openBrowserOnStart` | Reload; affects the automatic browser opening of a daemon start (RUN-012) |
| `handoff.*` | Reload |
| `artifact.*` | Reload |
| `gitBackup.*` | Reload; the scheduler recomputes `nextDueAt` on its next tick |
| `ui.*` | Reload |
| `logging.*` | Reload |
| `gc.graceHours` | Reload |

`POST /api/v1/runtime/reload` re-reads and re-validates the file, applies every reloadable field, and returns the list of fields that still require a restart; `POST /api/v1/runtime/restart` performs the controlled restart.

## 6. Vault marker, layout, and verification

The snapshot subtree illustrated in this section is the format-1 layout. M7's format-2 writer additionally places Memo shards under `snapshots/memos/`; section 26 distinguishes the inventories, and the Memo contract owns their exact serialization, paths, and digests. Live Memo content remains in SQLite, not the Artifact subtree.

Marker `.sorage-vault.json`:

```json
{
  "type": "sorage-vault",
  "schemaVersion": 1,
  "installationId": "uuid",
  "createdAt": "UTC timestamp"
}
```

Managed layout:

```text
<Vault>/
├── .sorage-vault.json
├── .gitattributes
├── .gitignore                    # staging/
├── artifacts/
│   └── <handoff-id>/
│       └── <artifact-id>/
│           └── <stored-name>
├── snapshots/
│   ├── projects.json
│   ├── handoffs/
│   │   └── <first-2-hex-of-id>/
│   │       └── <handoff-id>.json
│   ├── events.jsonl
│   └── manifest.json
└── staging/
```

Vault initialization writes both `.gitattributes` and `.gitignore` in milestone M1, before any Git machinery exists, because the bytes they protect are written from the first import onward (VLT-024).

The current M9 `.gitattributes` is written verbatim below. Builds before M9 write the original three lines, omitting the two `content` lines. The more-specific raw snapshot-content exception follows `snapshots/**`, so Git preserves accepted payload bytes even when they contain a BOM, CRLF, or no final newline.

```text
artifacts/** -text -diff
content/** -text -diff
snapshots/** text eol=lf
snapshots/content/** -text -diff
.sorage-vault.json text eol=lf
```

`.gitignore` contains the single line `staging/`.

Initialization never assumes the files on an existing Vault. `init` writes them at creation; `init --reconfigure`, Git initialization when it creates the repository, and `vault move` at the target re-run the same initializer, and every `backup run` re-runs it in its writable setup before the Git change test ([section 26](#26-backup-content)); `vault verify`, `backup verify`, `--dry-run`, and `preflight` never write them. Re-assertion merges the required `.gitattributes` lines in their stated relative order after non-managed rules while preserving non-managed bytes, keeps an already-correct `.gitattributes` byte-identical, and creates a missing `.gitattributes` or `.gitignore`. An existing `.gitignore` without `staging/` keeps its blocking finding until the entry is added by hand.

`vault verify` checks these policy files on every sweep and reports a missing `.gitattributes` file, a missing `.gitignore` file, a missing or disordered required `.gitattributes` line, or a missing `staging/` entry as a blocking finding ([section 6.2](#62-sorage-vault-verify)); a finding that re-assertion repairs persists until an operation that re-asserts runs — after an M9 upgrade, the first `backup run` with the new executable, or `init --reconfigure` — and a missing `staging/` entry in an existing `.gitignore` persists until the entry is added by hand. While a finding remains, `doctor` reports it under `vault.gitattributes` as a warning with the state-specific recovery of [section 35](#35-doctor-check-catalog), and `sorage backup verify` fails the same check together with `core.autocrlf=false` (BKP-022, which now owns only `core.autocrlf=false` and the verification).

Without `.gitattributes` a clone with `core.autocrlf=true` rewrites text Artifact bytes and breaks their recorded SHA-256, which is why the file is milestone M1 and not M3.

`storageKey` is the sole authority for an Artifact's location, and the `<artifact-id>` segment gives every Revision its own slot so a replacement never overwrites bytes in place (VLT-020).

`snapshots/handoffs/` is sharded by the first two hexadecimal characters of the Handoff UUID so a ten-thousand-Handoff Vault never places ten thousand files in one directory.

`snapshots/events.jsonl` carries the exported append-only event ledger so the audit trail survives a restore (BKP-023).

### 6.1 Marker adoption

A marker whose `installationId` differs from the current Installation blocks every mutation with `VAULT_INTEGRITY_ERROR`, and the only way to adopt it is the audited `sorage backup restore --from <vault-path> --as-user --confirm`, which emits `VAULT_ADOPTED` (VLT-019).

A marker whose `schemaVersion` is newer than the running build fails with `VAULT_SCHEMA_UNSUPPORTED`; Sorage never downgrades a Vault.

A non-empty directory without a valid marker is never silently adopted (VLT-003).

When `openVault` cannot open the configured Vault, the `VAULT_INTEGRITY_ERROR` refusal carries a state-specific recovery at the refusal site: inspect `vault.path` with `sorage config show` and confirm the volume is mounted, restore a verified backup into a fresh installation, adopt a foreign Vault only by restoring it into a fresh installation through the audited `sorage backup restore --from <vault-path> --as-user --confirm`, or backfill an empty directory with `sorage init --reconfigure --non-interactive` only for a genuinely new installation whose mount is confirmed. A directory that cannot be inspected, or a listing that fails only when the marker is absent or unreadable, carries the same safe action without an invented count; a valid marker in an execute-only directory still opens. The refusal never directs `sorage vault verify`, which requires an openable Vault, and never advises plain `sorage init` or initializing or replacing a populated or possibly unmounted Vault.

### 6.2 `sorage vault verify`

`vault verify` is the Git-independent integrity sweep and runs in milestone M1, before any backup machinery exists:

- The marker exists, parses, and its `installationId` matches the Installation.
- The marker `schemaVersion` is supported.
- `.gitattributes` carries every line VLT-024 requires for the running build in its stated relative order, and `.gitignore` carries `staging/`; additional non-managed lines are allowed, and a missing file, a missing or disordered required line, or a missing entry is a blocking finding.
- Every live Handoff's current Artifact file exists at its `storageKey` and its recomputed SHA-256 matches (VLT-023).
- Every managed Artifact file is read-only where the filesystem supports it (VLT-008).
- No file under `artifacts/` is missing from the `artifacts` table beyond the `gc.graceHours` window, and no path referenced by a pending Intent is reported as an orphan.
- `staging/` holds no entry older than the grace window.

`vault verify` reports findings and exits non-zero on a blocking finding; it never repairs, rewrites, or deletes.

`sorage backup verify` is the superset that adds the Git checks of section 31 and exists only from milestone M3.

## 7. Vault relocation

Editing `vault.path` in YAML is not a relocation mechanism for a non-empty Vault (CFG-013).

```bash
sorage vault move --to "/new/vault/path" --as-user
```

The operation holds `~/.sorage/run/vault-move.lock` for its whole duration, and any other process that attempts a domain mutation while it is held fails with `SERVICE_PAUSED` and recovery guidance (RUN-014).

1. Validate the source marker.
2. Validate the target path and containment in both directions against Vault and Project bindings (VLT-017).
3. Acquire `vault-move.lock`.
4. Pause new mutations and the backup scheduler; other processes see `SERVICE_PAUSED`.
5. Copy managed content into the target's staging area.
6. Verify every current Artifact checksum against the copied bytes.
7. Create the target marker with the same `installationId`.
8. Activate the new path in the configuration atomically and append `VAULT_MOVED`.
9. Resume service and release the lock.
10. Retain the old Vault until the User explicitly confirms cleanup.

Any failure before step 8 leaves the original Vault active and the configuration untouched.

A Web screen for relocation is deferred; within the MVP relocation uses this command (WEB-016).

## 8. Project commands

```bash
sorage project add --name "Dolgorae" --slug dolgorae --dir "$HOME/projects/dolgorae"
sorage project list
sorage project show dolgorae
sorage project rename dolgorae --name "Dolgorae Writer"
sorage project bind dolgorae --dir "$HOME/projects/dolgorae-docs"
sorage project unbind dolgorae --dir "$HOME/projects/dolgorae-docs" [--confirm]
sorage project rebind dolgorae --from "$HOME/projects/dolgorae-docs" --to "$HOME/projects/dolgorae-notes"
sorage project archive dolgorae
sorage project unarchive dolgorae
sorage project resolve [--path "/some/path"]
```

Path rules for every `--dir`:

- Expand `~`.
- Convert to an absolute path.
- Resolve symlinks.
- Require an existing directory when a binding is registered; `project unbind` additionally accepts the recorded directory of an existing binding after that directory has vanished, normalized against its longest existing ancestor with root-safe joining so climbing to `/` never emits a leading double slash (`//`).
- When the directory is inside a git working tree, store the git common directory and record `bindingKind = git_repository`; otherwise store the normalized real path with `bindingKind = directory` (PRJ-017).
- Reject a duplicate binding with `BINDING_DUPLICATE`, which also covers a directory that lies inside a repository already bound as `git_repository`, since binding a worktree or a subdirectory of a registered repository would create a second identity for the same repository; `UNIQUE(installationId, directory)` is the only uniqueness constraint (PRJ-016).
- Reject a slug that is already taken under case-insensitive comparison with `PROJECT_SLUG_CONFLICT` (PRJ-005); the comparison is Unicode-aware, an explicit `--slug` is stored case-folded exactly like a derived one, and the folding is locale-independent, so one name produces the same slug on every machine.
- Reject Vault and Project containment in either direction with `VAULT_CONTAINMENT` using root-safe, segment-aware path containment (where `/` is an ancestor of every absolute descendant path and ordinary sibling prefixes such as `/a` and `/a-b` never match), enforced across `project add`, `project bind`, and `project rebind` both before and at commit time (`createProjectWithBinding`, `addBinding`, `replaceBinding`) so no partial Project or binding is persisted (VLT-017, ADR-0041).
- Allow a nested binding and report it; resolution picks the deepest match (PRJ-008). Pre-existing invalid `/` binding rows already stored in SQLite remain visible in `project list` and `project show`, reported as a dedicated warning in `doctor` `bindings.nested`, and explicitly repairable via `project rebind` or `project unbind` (preserving Project ID, history, and unbind protections), while being excluded from implicit descendant authority, binding-conflict interference, and runtime `bindingDirectories` containment checks as specified in [section 9](#9-actor-resolution-and-unregistered-workspaces) and [section 42.6](#426-m11-adr-0041-public-contract-classification-and-design-boundaries).

A second binding names a genuinely separate directory or repository that belongs to the same logical Project, such as a docs repository; a worktree of an already-bound repository is not one, because step 2 of section 9 already resolves it to the Project and binding it would fail with `BINDING_DUPLICATE`.

A Project may hold many bindings, and a Project with zero bindings is flagged as unbound by `project list` and by `doctor` and fails as a recipient with `PROJECT_UNBOUND` (PRJ-022).

When the recipient Project has any non-deleted Handoff in `awaiting_recipient` or `changes_requested`, or any non-deleted `accepted` Handoff with recorded `not_started` or `in_progress` processing (including archived ones, counting each Handoff once, while legacy `unrecorded` processing does not add inferred unfinished work), `project unbind` requires `--confirm` on every binding removal (including the last) and otherwise fails with `CONFIRMATION_REQUIRED` (PRJ-022, HPR-011). A `--dir` whose directory no longer exists is accepted when it names the recorded binding directory, which the `bindings.exist` warning names, so a vanished binding can always be removed (PRJ-010).

An archived Project keeps `fetch`, `review set`, `review withdraw`, `accept`, and `decline` on the Handoffs already in its inbox and rejects new incoming Handoffs with `PROJECT_ARCHIVED` (PRJ-021).

A Project referenced by Handoffs is never physically deleted (PRJ-011); `archive` plus `unbind` is the complete retirement path.

`project rebind` replaces one recorded binding in a transaction and preserves its id; `--from` may be the stored path shown by `project show` even after it vanishes, while `--to` must exist and passes the `project bind` checks. It records `PROJECT_BINDING_REBOUND` with the old and new stored paths and kinds. A target resolving to the same binding is a no-op. Historical sender paths and prior events do not change. When inbox markers are enabled, Sorage refreshes the new derived marker under `inbox-marker.lock` and removes only a recognized generated marker at the old location after checking that no current binding owns it; Handoff marker refresh uses the same lock. A new Project or binding also refreshes its derived marker after commit, so a path reused during retired-marker cleanup is refreshed for its current owner after the lock is released. A marker failure emits a warning after the binding commit without failing the Project command.

## 9. Actor resolution and Unregistered Workspaces

Actor resolution is **provenance**, not authorization: it records where an operation came from so the event ledger and the next-actor derivation stay meaningful, and it does not isolate one AI session from another (CLI-017).

Resolution order for every actor-resolving command:

1. Normalize the working directory: expand `~`, make it absolute, resolve symlinks.
2. When the path is inside a git working tree, resolve `git rev-parse --path-format=absolute --git-common-dir` and normalize the result, so every worktree of one repository yields the same directory (PRJ-017).
3. Match against Project Bindings; `git_repository` bindings compare against the resolved common directory and `directory` bindings against the normalized path.
4. Select the longest matching prefix, which is the deepest binding when bindings nest (PRJ-007, PRJ-008).
5. When a `git_repository` binding and a `directory` binding both match, the `git_repository` binding wins, because a registered repository is a stronger statement of identity than a path that happens to contain it.
6. When two bindings of the same kind match at the same depth, which is reachable only through a bind mount or an APFS firmlink that `realpath` does not collapse, fail with `AMBIGUOUS_PROJECT` and name both Projects in the message.
7. Apply `--as <project-slug>` when supplied; it overrides the directory result, fails with `PROJECT_NOT_FOUND` for an unknown slug and with `PROJECT_UNBOUND` when the Project has no binding on this Installation (PRJ-018).
8. Apply `--as-user` when supplied; the actor becomes `user` and every resulting event records `actorKind = user` (CLI-019).
9. Otherwise derive an unregistered Workspace when `handoff.allowUnregisteredSenders` permits it.

`workspaceKey = SHA-256(installationId + "\n" + normalizedWorkspacePath)`, and `installationId` is preserved across restore so the key stays reproducible.

The **workspace root** of a binding is the stored directory for a `directory` binding, and the main working tree, that is the parent of the git common directory, for a `git_repository` binding.

The downgrade guard compares the normalized working directory against every valid binding's workspace root using root-safe, segment-aware containment and fails with `SENDER_IDENTITY_DOWNGRADE` unless `--allow-unregistered` is supplied, in exactly two shapes (PRJ-019, ADR-0041):

- The working directory is an ancestor of a valid workspace root — including `cwd === "/"` whenever any valid binding exists — which is almost always a forgotten `cd` or a mistyped path rather than an intentional anonymous send.
- The working directory is contained in a valid workspace root but resolves to no Project, which is what a nested independent git repository inside a bound tree looks like: its own common directory matches no binding.

Any pre-existing invalid `/` binding row (whose workspace root is `/`, whether `directory` at `/` or a hypothetical root-parent `git_repository` at `/.git`) is strictly isolated from implicit path-based authority: it does not match in `resolveWorkspaceActor` (both step 5 `git_repository` common-directory matching and step 4 `directory` matching), does not participate in `resolveSenderIdentity` or `revalidateSenderAtCommit` (including `unresolvedRoot`) downgrade checks, does not trigger `findBindingConflict` descendant rejection, and is excluded from the runtime `bindingDirectories` containment census of `send`, `revise`, and `vault move` (and from the `doctor` `bindings.nested` ancestor stack, where any legacy `/` `directory` or `git_repository` row receives a dedicated repair warning), while Git common-directory precedence for valid non-`/` repositories, deepest valid directory matching, same-depth ambiguity, explicit `--as <slug>` selection (excluding legacy `/` rows whenever the Project has any valid non-`/` binding), and explicit `project rebind`/`project unbind` repair remain preserved ([section 42.6](#426-m11-adr-0041-public-contract-classification-and-design-boundaries)).

A working directory inside any worktree of a bound repository resolves to that Project and never downgrades, because step 2 folds every worktree onto the same common directory.

### 9.1 Unregistered Workspace rules

- Sending is allowed while `handoff.allowUnregisteredSenders` is true.
- Receiving is never allowed; a recipient MUST be an active registered Project with at least one binding (PRJ-012, PRJ-022).
- `senderKind` is `unregistered_workspace` and identity is the `workspaceKey`.
- The normalized path is stored as `senderPathSnapshot` for usability.
- `sorage outbox --current-workspace` lists exactly the Handoffs whose `senderWorkspaceKey` equals the key of the current directory.
- The Web UI shows Unregistered Workspaces on their own screen (WEB-010).

When a Workspace directory is later bound to a Project, that Project inherits sender authority over the Handoffs it already sent, while `senderKind` and `senderPathSnapshot` stay historically accurate (PRJ-015, PRJ-020).

### 9.2 User-admin context

`--as-user` explicitly enters User-admin context for the following operations, which fail with `USER_CONTEXT_REQUIRED` when it is absent:

```text
review remove       pin              unpin
archive             unarchive        delete approve
delete reject
config set          config edit      vault move
backup enable       backup disable   backup enable-push
backup disable-push backup restore   token rotate
uninstall
```

`Project archive` and `project unarchive` implicitly use the User actor and need no `--as-user` in CLI or `asUser` in their HTTP routes. Other commands accept any resolved actor, including `project add`, `project bind`, `project unbind`, `project rename`, `project list`, `project show`, `project resolve`, `backup run`, `backup status`, `backup verify`, `daemon start|stop|restart|status`, `web`, `doctor`, `vault status`, `vault verify`, `config show`, and `config validate`. On HTTP retention endpoints (`POST /api/v1/handoffs/{handoffId}/archive`, `POST /api/v1/handoffs/{handoffId}/unarchive`, and `POST /api/v1/handoffs/{handoffId}/deletion-reject`), the daemon enforces the same User-admin gate as the CLI and never overrides a `?as=<project-slug>` caller with `asUser: true`; callers without `asUser: true` fail with `USER_CONTEXT_REQUIRED` (HTTP 403), and `POST /api/v1/handoffs/{handoffId}/deletion-reject` forwards optional `body.reason` into the rejection decision (`TASK-148`).

> User-admin rows express workflow intent; any process that can read the API token or run the CLI as this OS user can assert User context (see `SEC-013` in [required-specification.md](required-specification.md)).

That sentence is printed in the `--as-user` help text and stands next to the permission matrix in [../architecture/README.md](../architecture/README.md), because a flag is a workflow marker and not an operating-system boundary (SEC-021).

`FORBIDDEN_ACTOR` is a guardrail against acting from the wrong directory, not a security boundary.

## 10. Artifact source policy

Default `artifact.externalSourcePolicy`:

```text
workspace_or_explicit
```

Behavior:

- A file inside the resolved sender workspace imports normally.
- A file outside it requires `--allow-external-source` on the CLI or an explicit confirmation in the Web upload flow, and otherwise fails with `SOURCE_OUTSIDE_WORKSPACE` (VLT-016).
- Under `workspace_only` the override does not exist and the import always fails.
- Sorage never grants new operating-system permissions; it can read only what the invoking user can already read.
- The source file is never moved, modified, or deleted (VLT-005).

## 11. Artifact import, MIME policy, and fetch

The MVP accepts exactly one regular file per Handoff and per revision (VLT-004, VLT-006). From M9 the accepted body follows the shared content routing of SHR-001 to SHR-003: a text body of at most 65,536 UTF-8 bytes (from M15 under [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15), **new** text writes route inline at `<= 16,384` UTF-8 bytes while pre-upgrade `<= 65,536`-byte inline rows remain valid) is recorded as inline authoritative content with no Vault file, and every larger text body and every binary body is Vault-backed exactly as steps 1 to 9 describe. Inline recording replaces steps 3, 6, 7, and 8 for that body: the domain transaction commits the Artifact row with its inline content, byte size, and SHA-256, with no staging file, no activation intent, and no `materialized` wait, because the recorded text is already the authoritative body (SHR-005).

1. Resolve and normalize the source path, and apply the source policy of section 10.
2. Reject directories, symlink loops, sockets, devices, and named pipes (SEC-007, VLT-015).
3. Stream the bytes into `<Vault>/staging/<uuid>` with a bounded buffer, computing SHA-256 during the copy (NFR-005).
4. From M15 ([section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)), `artifact.maxBytes` upper size abort (`ARTIFACT_TOO_LARGE`) is removed; pre-M15 builds enforced it mid-stream without buffering the whole body first.
5. On any mid-stream abort, unlink the staging file immediately; whatever survives a crash is removed by the `staging/` sweep after the grace window.
6. `fsync` the staged file.
7. Commit the domain transaction with the Artifact row at `materialized = 0` and the `activate` Intent, then rename into `artifacts/<handoff-id>/<artifact-id>/<stored-name>` and `fsync` the parent directory (VLT-021, VLT-022).
8. Mark the file read-only where the filesystem supports it (VLT-008).
9. Record `originalName`, `storedName`, `mimeType`, `sizeBytes`, `sha256`, `importedFromPath`, and `storageKey` (VLT-007); an inline Artifact records the same metadata except `storageKey`, which is absent by the XOR contract of SHR-001.

Text-versus-binary classification for Handoff bodies follows the extension allowlist of section 11.2 first: a body classified binary by its recorded MIME policy stays Vault-backed at every size even when its bytes happen to decode as valid UTF-8, and a text-classified body is decoded with a fatal UTF-8 decoder whose failure routes the body to the Vault-backed binary path rather than rejecting the import, because the Handoff surface accepts binary documents (SHR-002).

When Git backup is enabled and the source exceeds `gitBackup.largeArtifactWarningBytes`, the import succeeds and prints a warning naming the size, the threshold, and the fact that Git history keeps every committed revision of that file forever.

### 11.1 `send --body <text>`

`--body` materializes the supplied text as a Markdown Artifact so that every non-tombstone Handoff still has exactly one current Artifact (HND-023).

The staged file is named `<title-slug>-<revision>.md`, where `<title-slug>` is the sanitized Handoff title and `<revision>` is the current Revision number, so a later `revise` that supplies a body produces a distinct name; `originalName` and `storedName` are that name and `mimeType` is `text/markdown`. From M9 a body at or below the 65,536-byte inline threshold records no staged file and no `storageKey` at all: its inline text is the authoritative body, while `originalName`, `storedName`, and `mimeType` keep exactly this naming contract so representations remain indistinguishable in metadata (SHR-001, SHR-002).

`--file` and `--body` are mutually exclusive, and a body that is empty after trimming is a usage error.

### 11.2 MIME policy

- The recorded `mimeType` comes from an extension allowlist; Sorage never sniffs content to decide a type.
- `.md` records `text/markdown`, `.txt` records `text/plain; charset=utf-8`, and every other extension records `application/octet-stream`.
- The content endpoint serves `.md` and `.txt` as `text/plain; charset=utf-8` for preview, and everything else as `application/octet-stream` with `Content-Disposition: attachment` (API-010, WEB-006).
- Sorage never serves an Artifact inline as `text/html` or `image/svg+xml`, whatever its extension, because both execute script in the browsing context.
- Markdown preview is rendered by the SPA from the text response; the daemon never returns rendered HTML for Artifact content.
- From M9 the content endpoint serves the accepted bytes from whichever representation is authoritative, resolving shared content inline or from the Vault without exposing the backend in the response, and the same two surfaces of section 11.3 remain the only fetch-counting surfaces.
- Stored names are sanitized without changing the recorded original name (VLT-018).

### 11.3 Fetch is materialization

`sorage fetch <handoff-id>` returns the current Artifact metadata and a locally readable path (VLT-009, CLI-010).

For a Vault-backed Artifact, materialization does not copy: the returned path is the read-only in-Vault path derived from `storageKey`, and the caller is expected to read it, not to write it. For an inline Artifact from M9, the returned path is the derived read-only cache file of SHR-006: it is written once under `state/fetch-cache/` inside the Sorage home at a deterministic checksum-derived name, reused by later fetches of the same bytes, stable after the fetching process exits, and swept only through the existing garbage-collection grace window; it is never an authoritative body, never written into the Vault, and never included in snapshots or Git backup (SHR-006).

The first successful recipient/User fetch records the historical `ARTIFACT_FETCHED_FIRST_TIME` and firstFetchedAt once. From EPIC-019 successful delivered current-Revision reading also settles the first `HANDOFF_REVISION_READ` under section 40.5; sender reads record neither. These receipts/events never increment Row Version or change review state (HND-012, HND-025).

Exactly two surfaces count as a fetch: `sorage fetch <id>` and `GET /api/v1/handoffs/{id}/artifact/content`, which is the endpoint that hands over the bytes.

`sorage get <id>`, `sorage review show <id>`, `sorage events <id>`, and the Web detail screen never count: they read metadata or the current Note, so they never set `firstFetchedAt` and never emit an event, and opening a Handoff in the Web UI therefore does not quietly disarm the sender's `withdraw`. `sorage get` does not carry the Note body; that body is `sorage review show` and `GET /api/v1/handoffs/{handoffId}/review-note` (CLI-022, ADR-0024).

A fetch of a Handoff whose current Artifact is not yet materialized returns `ARTIFACT_MATERIALIZING`, and a fetch whose recomputed checksum fails while `artifact.verifyChecksumOnFetch` is enabled returns `ARTIFACT_CORRUPTED`.

## 12. CLI design principles

- Human-readable output is the default; `--json` emits the stable machine contract (CLI-001).
- In JSON mode standard output carries JSON only, and every diagnostic goes to standard error (CLI-002, CLI-003).
- Domain operations execute in the CLI process through the shared application layer, with no daemon required (RUN-003, CLI-018).
- Only `sorage daemon *` commands talk to the daemon (`sorage web` was retired in M13 under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13)), so `DAEMON_UNAVAILABLE` is meaningful only there.
- The working directory supplies actor provenance unless `--as` or `--as-user` overrides it.
- Destructive User operations require `--confirm` or an interactive confirmation (CLI-014).
- Every error carries a stable symbolic code and, where one exists, recovery guidance (CLI-004, NFR-010).
- Help text names the next valid command after a common error (CLI-016).

## 13. CLI command catalog

### 13.1 Bootstrap

| Command | Milestone | Notes |
|---|---|---|
| `sorage init [flags]` | M1 | Section 3 |
| `sorage version [--json]` | M1 | Prints exactly `sorage v0.1.2` plus one newline, or the compact JSON object `{"name":"sorage","version":"v0.1.2"}` plus one newline; available before initialization |
| `sorage help [command]` | M1 | Also `--help` on every command |
| `sorage completion <shell>` | M1 | CLI-015 |
| `sorage doctor [--json]` | M1 | Section 35 |
| `sorage uninstall --as-user --confirm` | M3 | Removes the LaunchAgent, `~/.sorage/state`, `run`, `logs`, and `config.yaml`; never deletes the Vault; prints the Vault path (INIT-016) |

### 13.2 Daemon and session

| Command | Milestone | Notes |
|---|---|---|
| `sorage daemon start` | M2 | Fails with `PORT_IN_USE` when the port is bound (RUN-013) |
| `sorage daemon stop` | M2 | Graceful drain before storage shutdown (SEC-015) |
| `sorage daemon restart` | M2 | Required after a `server.host` or `server.port` change (RUN-008) |
| `sorage daemon status` | M2 | Reads `run/daemon.json` and verifies `installationId` through `/api/v1/health` |
| `sorage web` | M2 | **[Retired in M13 by ADR-0043]** Formerly started the daemon and opened the browser with a one-time secret (RUN-012, SEC-019); removed under RET-002 (fails with CLI usage exit 2) |
| `sorage token rotate --as-user` | M2 | Replaces the Installation API token (SEC-020; browser sessions were retired in M13 under ADR-0043) |

### 13.3 Configuration and Vault

| Command | Milestone | Notes |
|---|---|---|
| `sorage config show [--json]` | M1 | Any actor |
| `sorage config validate` | M1 | Any actor |
| `sorage config set <key> <value> --as-user [--expected-revision <n>]` | M1 | Section 5 |
| `sorage config edit --as-user` | M1 | Captures the revision and ETag when the editor opens |
| `sorage vault status` | M1 | Path, marker, counts, sizes |
| `sorage vault verify` | M1 | Section 6.2 |
| `sorage vault move --to <path> --as-user` | M1 | Section 7 |

### 13.4 Project

| Command | Milestone | Notes |
|---|---|---|
| `sorage project add --name <name> [--slug <slug>] --dir <path>` | M1 | Registers a Project and its first binding (PRJ-003) |
| `sorage project list [--json]` | M1 | Flags unbound Projects |
| `sorage project show <project>` | M1 | Bindings, counts, lifecycle |
| `sorage project rename <project> --name <name>` | M1 | Slug is not renamed |
| `sorage project bind <project> --dir <path>` | M1 | Adds a binding (PRJ-016) |
| `sorage project unbind <project> --dir <path> [--confirm]` | M1 | `--confirm` required on any binding removal when the recipient Project has open or recorded unfinished Handoffs (PRJ-022, HPR-011) |
| `sorage project rebind <project> --from <recorded-path> --to <existing-path>` | M6 | Atomically replaces one binding and preserves its id (PRJ-024) |
| `sorage project archive <project>` | M1, M6 | Blocks new incoming and outgoing Handoffs (PRJ-023); User actor is implicit |
| `sorage project unarchive <project>` | M1, M6 | Returns the Project to `active`; User actor is implicit |
| `sorage project resolve [--path <path>]` | M1 | Prints what the actor resolver would decide |

### 13.5 Handoff creation and discovery

| Command | Milestone | Notes |
|---|---|---|
| `sorage send --to <project> [--to <project> ...] --title <t> (--file <path> \| --body <text>) [--supersedes <id>] [--allow-external-source] [--allow-unregistered] [--idempotency-key <key>]` | M1 | One Handoff per recipient, one Dispatch Group, all-or-nothing (HND-006, HND-008) |
| `sorage send --to <project> [--to <project> ...] --title <t> (--file <path> \| --body <text>) [original send options] --idempotency-key <original-key> --replay-only` | M8 | Inspect the original send receipt without executing; historical data only (SND-001 to SND-005) |
| `sorage inbox [--wait] [--timeout <s>] [--interval <s>]` | M1 | Section 13.9 |
| `sorage outbox [--current-workspace]` | M1 | Sender view for the resolved Project or Workspace |
| `sorage get <handoff-id>` | M1 | Metadata only; never sets `firstFetchedAt` and never emits an event; does not carry the Review Note body (CLI-022, ADR-0024) |
| `sorage fetch <handoff-id>` | M1 | Section 11.3 |

A `send` whose fanout committed returns its committed result even when the separate activation-completion transaction fails; the failure is disclosed as a warning, the pending intent is left to the startup drain of a later process start, and reads report the materializing code until that drain completes it. The same rule serves `revise` and `delete approve` completions and every derived-marker refresh, on every surface that calls the same core; Project mutations read their result rows inside the committing transaction, so a read failure rolls back with nothing committed (SHR-015).

From M11 (HND-027, `TASK-149`), a fresh `sorage send` (and its HTTP `POST /api/v1/handoffs/import-path` and MCP `handoff_send` equivalents) rejects any target whose resolved registered sender Project UUID equals a recipient Project UUID (`senderProjectId === recipientProjectId`, covering case-insensitive slugs and `--as`). Evaluated after idempotency replay (API-012, HPR-009), archived-sender validation, and recipient eligibility checks, and before `--supersedes` checks, staging, or writes, any single or multi-recipient self-handoff fails all-or-nothing with `HANDOFF_INVALID_INPUT` (HTTP 422, CLI exit 64), `details` naming `{ senderProjectId, recipientSlug }`, and a call-site `AppError.recovery` override (`"Choose a different --to recipient Project, or send with --as <other-project> or --as-user"`), creating zero Handoffs, Artifacts, intents, events, or receipts. User (`--as-user` / Web upload) and unregistered-Workspace sends remain allowed, and pre-M11 self-handoff rows retained in upgraded v0.1.5 databases or Format 1–5 restores remain readable and restorable.

The derived inbox marker (HND-026): when `handoff.inboxMarker` is `true`, every Handoff creation and every state change — including the recipient's first `fetch` and the User-admin retention decisions — rewrites `.sorage/INBOX.md` under each binding directory of the recipient Project. The marker is a rendered view of that recipient's current inbox, one line per non-archived, non-deleted Handoff as `- <handoff-id> <review-state> "<title>" revision <n>` under a header that states the file is derived, must never be edited, and is never read back as authority; corrupting or deleting it changes no command result, and the next state change recreates it. A marker that cannot be written — a read-only binding directory, for example — prints a warning on standard error and never fails the command, because the marker is advisory. During requested Sorage project setup, the shipped `use-sorage` skill instructs agents to ensure `.sorage/` is ignored in the Project's `.gitignore` by default, preserving existing entries and avoiding duplicates. The CLI does not automatically edit that file. The marker itself does not trigger broker operations (GEN-014).

### 13.6 Review, revision, and terminal outcomes

| Command | Milestone | Notes |
|---|---|---|
| `sorage review set <id> (--text <text> \| --file <path>) --target-revision <n> --expected-row-version <n>` | M1 | Stale target Revision returns `REVISION_CONFLICT` (REV-005, REV-006) |
| `sorage review show <id>` | M4 | Current Note or JSON `null`; records nothing; participant-gated like `get`; tombstone with no Note returns `null` (CLI-022) |
| `sorage review withdraw <id> --expected-row-version <n>` | M1 | Recipient withdraws the current Note whichever actor authored it; Revision unchanged (REV-016); the User uses `review remove --as-user` |
| `sorage review remove <id> --as-user --confirm --expected-row-version <n>` | M1 | Audited administrative removal (REV-015) |
| `sorage events <id> [--limit <n>]` | M4 | Bounded metadata timeline, newest first, including a tombstone; never Artifact bytes; records nothing; from M15 (`TASK-200`, [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)), optional `--limit <n>` defaults to `50` with no upper ceiling (CLI-023, HND-017) |
| `sorage revise <id> --body <text> [--idempotency-key <uuid>]` | M9 | Inline text following the HND-023 Markdown rule; identical content returns `NO_CONTENT_CHANGE`; exactly one of `--body`, `--file` and `--no-change` is accepted (HND-015, CLI-012) |
| `sorage revise <id> --file <path> [--idempotency-key <uuid>]` | M1 | Identical content returns `NO_CONTENT_CHANGE` (HND-015) |
| `sorage revise <id> --no-change --reason <text>` | M1 | Valid only in `changes_requested`, else `NO_REVIEW_NOTE`; at most one consecutive, else `NO_CHANGE_LIMIT` (REV-017) |
| `sorage accept <id> --expected-revision <n> --expected-row-version <n>` | M1 | Both expected values are mandatory; an Artifact still at `materialized = 0` fails with `ARTIFACT_MATERIALIZING` (LIFE-002, CLI-013) |
| `sorage decline <id> --reason <text> --expected-row-version <n>` | M1 | Terminal `declined` with a mandatory reason (HND-022) |
| `sorage withdraw <id>` | M1 | Only from `awaiting_recipient` while both `firstFetchedAt` and `reviewEngagedAt` are null (HND-021) |

`withdraw` is available only while the recipient has neither read nor engaged: `firstFetchedAt` records the first fetch and `reviewEngagedAt` records the first recipient comment or processing action, including review set, and is never cleared, so withdrawing a Handoff whose Note was later withdrawn is still refused.

It refuses with `HANDOFF_ALREADY_FETCHED` when either timestamp is set, with `REVIEW_NOTE_PRESENT` from `changes_requested`, with `HANDOFF_TERMINAL` in a terminal state, and with `HANDOFF_DELETED` on a tombstone.

`revise`, `revise --no-change`, and `withdraw` are available to the sender or to the User acting as a proxy; the event records whichever actor ran the command. A `revise` whose revision committed returns its committed result even when the separate activation-completion or unlink-completion transaction fails, under the post-commit rule stated with `send` in section 13.5.

### 13.7 Retention and deletion

| Command | Milestone | Notes |
|---|---|---|
| `sorage pin <id> --as-user` | M1 | Independent of review state (LIFE-007) |
| `sorage unpin <id> --as-user` | M1 | |
| `sorage archive <id> --as-user` | M1 | Terminal states only, else `HANDOFF_ARCHIVE_INVALID` (LIFE-008) |
| `sorage unarchive <id> --as-user` | M1 | Reverses archiving; a Handoff that is not archived fails with `HANDOFF_NOT_ARCHIVED` (LIFE-009) |
| `sorage delete request <id> [--reason <text>]` | M1 | Any participant, in any non-deleted state; a second pending request fails with `DELETION_ALREADY_REQUESTED` |
| `sorage delete approve <id> --as-user --confirm [--confirm-pinned <id>] [--idempotency-key <uuid>]` | M1 | Requires a terminal review state, else `HANDOFF_NOT_TERMINAL`; a pinned Handoff needs the distinct `--confirm-pinned <id>` argument, else `PINNED_DELETE_CONFIRMATION`; a missing or mismatched current Artifact fails with `ARTIFACT_CORRUPTED` without claiming deletion (LIFE-012, VLT-023) |
| `sorage delete reject <id> --as-user [--reason <text>]` | M1 | Records the decision (LIFE-016) |

### 13.8 Backup

| Command | Milestone | Notes |
|---|---|---|
| `sorage backup status` | M3 | Last attempt, success, commit, push, failure, repository size (BKP-016) |
| `sorage backup run [--idempotency-key <uuid>]` | M3 | Manual run under `backup.lock` |
| `sorage backup verify` | M3 | Section 31 |
| `sorage backup enable --daily-at <HH:MM> [--timezone <tz>] --as-user` | M3 | Writes `gitBackup.schedule` |
| `sorage backup disable --as-user` | M3 | |
| `sorage backup enable-push --remote <name> --branch <name> --as-user` | M3 | BKP-025 |
| `sorage backup disable-push --as-user` | M3 | |
| `sorage backup restore --from <vault-path> --dry-run --as-user` or `sorage backup restore --from <vault-path> --as-user --confirm` | M3 | Section 32 |

A Deletion Request may be filed from any non-deleted state, but approval requires a terminal review state, so every tombstone is terminal.

A tombstone rejects `fetch`, `revise`, `review set`, `review withdraw`, `review remove`, `accept`, `decline`, `withdraw`, and `delete request` with `HANDOFF_DELETED`, while `get`, listing with `--include-deleted`, `pin`, `unpin`, `archive`, and `unarchive` remain available.

### 13.9 Global options

| Option | Milestone | Meaning |
|---|---|---|
| `--json` | M1 | Machine output on stdout only |
| `--as <project-slug>` | M1 | Override working-directory resolution (CLI-020) |
| `--as-user` | M1 | Enter User-admin context (CLI-019) |
| `--confirm` | M1 | Explicit confirmation for a destructive operation |
| `--confirm-pinned <id>` | M1 | Distinct second confirmation for deleting a pinned Handoff |
| `--expected-row-version <n>` | M1 | Optimistic concurrency; see below |
| `--expected-revision <n>` | M1 | The exact Revision on `accept`; the configuration revision on `config set` |
| `--target-revision <n>` | M1 | The Revision a Review Note is written against |
| `--idempotency-key <uuid>` | M1 | Replay protection on `send`, `revise`, `delete approve`, and `backup run` (CLI-021, section 17.3) |
| `--limit <n>` | M1 | Page size; defaults to `ui.defaultPageSize` |
| `--cursor <token>` | M1 | Opaque cursor; section 19 |
| `--state <state>` | M1 | One of the five review states |
| `--sender <slug or workspace-key>` | M1 | Filter by sender identity |
| `--recipient <project>` | M1 | Filter by recipient Project |
| `--include-archived` | M1 | Include archived Handoffs |
| `--include-deleted` | M1 | Include tombstones |
| `--allow-external-source` | M1 | Accept a source outside the sender workspace |
| `--allow-unregistered` | M1 | Accept a deliberate unregistered send (PRJ-019) |
| `--supersedes <handoff-id>` | M1 | Link a new Handoff to the one it replaces; see below |
| `--wait [--timeout <s>] [--interval <s>]` | M1 | `inbox` only; see below |

For current Handoff fresh mutations, `--expected-row-version` is mandatory on `accept`, `decline` and the legacy/new writers in [section 40.3](#403-caller-observation-replay-and-input-validation); that matrix also fixes each required Revision observation (HND-014, HPR-008). Other mutating commands retain their existing optional guards, enforced whenever supplied. Receipt-bearing `revise` and deletion approval keep the observation options syntactically optional so a matching historical successful receipt can replay the identical original request; after a receipt miss, fresh-mutation admission requires the caller-held observations and never substitutes loaded values (HPR-009). Commands that create a Handoff, or that mutate configuration or Projects, accept the flag for uniformity but carry no Handoff expectation, because there is no previously read Handoff row to compare against.

The value passed is the Row Version the client currently holds, never the value it expects afterwards, and reads, `fetch`, preview, and their events never move it (HND-025).

A `--supersedes` target MUST exist and MUST be in a terminal state, otherwise the send fails with `HANDOFF_NOT_FOUND` or `HANDOFF_NOT_TERMINAL` (HND-018).

The target need not share the recipient, a tombstone may be superseded because the link is metadata rather than content, and every Handoff of one fan-out may reference the same target.

`inbox --wait` in milestone M1 polls SQLite every `--interval` seconds, default `2`, until a new inbox item for the resolved actor appears or `--timeout` seconds, default `300`, elapse; on timeout it exits 0 with an empty list and `meta.timedOut: true` (CLI-020). The wait returns only the items that appeared after it began, so a Handoff the waiter already saw does not wake it even when it changes state, and the timeout result is the empty list rather than the items the waiter started from; because a wait lists only new items, `--wait` cannot combine with `--cursor`, and an `--interval` below one second is a usage error rather than an unthrottled poll. From EPIC-017 the Handoff wait measures its deadline from invocation, keeps polling across retried listing failures (`STORAGE_INSPECTION_UNAVAILABLE` and read-side `CONTENT_MATERIALIZING`), reports a failure that persists at the deadline as that typed error, and fixes its known set by the first complete successful seed as the IDs whose creation time precedes the invocation instant, so an item created at or after that instant is returned as new even when a retried seed lists it and a known item's later state change never wakes the wait; its new-items-only contract and exit behavior are otherwise unchanged.

### 13.10 Project Memos, milestone M7

The [Memo CLI contract](project-memos.md#8-cli-contract) owns `memo add`, `memo list`, `memo show`, `memo update`, `memo done`, `memo dismiss`, and `memo reopen`. It defines explicit Project selection rather than a sender, Open by default, optional all-project discovery, bounded body-file text import, version expectations, and idempotency. Existing-Memo mutations require their observed row version; they are not covered by the legacy command expectation exceptions above. No existing Handoff command is aliased or relabeled. The existing JSON envelope is reused with separate checked Memo data types and additive errors. All five mutation commands accept --replay-only with the original key/input/version for non-executing recovery. A missing or expired receipt returns MEMO_REPLAY_UNAVAILABLE (exit 75); it never falls through to execute. Omission of that mode is ordinary execution, not safe recovery of an unknown result.

### 13.11 Agent communication channels, milestone M9

[Section 38.4](#384-channel-cli-catalog) owns the Channel command catalog. From EPIC-018, a Channel is addressed by its globally unique name or UUID and a participant by its handle; there is no `--as-participant` assertion and no Channel working-directory actor resolution, and the existing ActorRef provenance resolver records the invoking actor of a mutation for the User-actor provenance of CHN-013 without ever selecting a Project.

### 13.12 Exchange collaboration, milestone M10

The [Exchange CLI reference](#415-initial-exchange-cli-reference) owns the initial collaboration command group. `--project` and the inherited `--as` assert the Project currently resolved from the workspace. Supply one or both only when they identify that Project. `--confirm` confirms replacement of the exact observed competing claim. History takes a starting sequence through `--after-seq` and uses `ui.defaultPageSize` when the global `--limit` is omitted. Material retrieval requires `--limit` as a byte count. Mutating Exchange commands take their applicable claim and version observations through the flags listed in the command reference.

## 14. CLI envelopes

Success:

```json
{
  "ok": true,
  "data": {},
  "meta": {
    "requestId": "uuid"
  }
}
```

Error:

```json
{
  "ok": false,
  "error": {
    "code": "SYMBOLIC_CODE",
    "message": "Human-readable message",
    "details": {},
    "recovery": {
      "suggestedCommand": "optional"
    }
  },
  "meta": {
    "requestId": "uuid"
  }
}
```

`meta.requestId` is the only universal meta field; `meta.timedOut` is the shared timeout flag of waiting surfaces: from M9 it is added by `inbox --wait` and by the Channel wait of section 38.5, and it still appears nowhere else. Error envelopes never carry `meta.timedOut`; a wait that ends in a persistent failure reports that typed error instead of a timeout.

`sorage version --json` is the deliberate exception to this envelope: it returns the compact standalone object `{"name":"sorage","version":"v0.1.2"}` so ecosystem version probes can consume the same field names and `v`-prefixed value as sibling tools. This presentation prefix applies only to the two CLI version outputs; the shared runtime source, package manifest, daemon record, and HTTP health and version DTOs retain the bare semantic version `0.1.2`.

Under [accepted ADR-0041](../architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage) (`TASK-174`), `sorage web --json` and `sorage daemon start|stop|restart|status --json` follow the standard success and error envelopes above with one per-invocation `meta.requestId` (never a bare top-level object and never literal `"daemon"`). `sorage daemon restart --json` emits exactly one final success envelope on stdout or one terminal error envelope on stderr, and internal daemon start/stop calls from `sorage init --start-daemon` and `sorage uninstall` never write duplicate JSON envelopes to stdout or duplicate error envelopes to stderr (`CLI-002`). Without `--json`, `sorage web` and `sorage daemon start|stop|restart|status` emit concise human-readable text on stdout and standard human errors on stderr. [Section 42.6](#426-m11-adr-0041-public-contract-classification-and-design-boundaries) defines the exact payloads, default outputs, error-code alignment, before-and-after examples, and client migration rules.

The envelope is versioned and contract-tested through `make test-contract` (NFR-003, NFR-011).

M8 preflight uses a completed assessment envelope with ok=true even for blocking statuses that exit 75 or 78; [section 36](#36-installation-preflight-milestone-m8) owns that explicit status-based exception. The implemented CLI includes preflight and send --replay-only; sections 36 and 37 own their inspection syntax and semantics.

## 15. Symbolic error codes

The mapping from symbolic code to HTTP status is published here and verified by `make test-contract` (API-011); a CLI-only code carries the status the daemon would use if the operation were reachable over HTTP.

| Code | HTTP status | Meaning | Recovery |
|---|---:|---|---|
| `NOT_INITIALIZED` | 503 | No valid installation at the resolved home | `sorage init` |
| `CONFIG_INVALID` | 422 | A present `config.yaml` fails schema validation; a readable but invalid file recovers through this catalogue recovery, while a file that cannot be read keeps this code and exit and carries the owner-only access repair at the site. A live symlink to a regular `config.yaml` is followed; a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop at the path is a path fault with the configuration-path repair | `sorage config validate`, then repair |
| `CONFIG_CONFLICT` | 409 | Stale configuration revision or changed ETag | Reload the configuration and retry |
| `DAEMON_UNAVAILABLE` | 503 | Daemon unreachable for a `daemon` command | `sorage daemon start` |
| `PROJECT_NOT_FOUND` | 404 | Unknown Project slug or id | `sorage project list` |
| `PROJECT_ARCHIVED` | 409 | Sender or recipient Project is archived | `sorage project unarchive <project>` or choose another Project |
| `PROJECT_UNBOUND` | 409 | Project has no binding on this Installation | `sorage project bind <project> --dir <path>` |
| `PROJECT_SLUG_CONFLICT` | 409 | The slug is already taken under case-insensitive comparison (PRJ-005) | Choose another slug, or `sorage project show <project>` to reuse the existing one |
| `BINDING_DUPLICATE` | 409 | The directory is already bound, or lies inside a repository that is already bound (PRJ-016, PRJ-017) | `sorage project resolve --path <path>` to see which Project already owns it |
| `UNREGISTERED_RECIPIENT` | 422 | Recipient is not a registered Project | `sorage project add` |
| `AMBIGUOUS_PROJECT` | 409 | Two bindings of the same kind match at the same depth; the message names both Projects | Pass `--as <project-slug>`, or remove the aliased binding |
| `SENDER_IDENTITY_DOWNGRADE` | 409 | An unregistered send from an ancestor of a binding workspace root, or from a nested independent repository inside one | Bind the directory, or pass `--allow-unregistered` |
| `VAULT_CONTAINMENT` | 422 | The Vault and a Project binding would contain one another (VLT-017) | Choose a directory outside the Vault, or move the Vault with `sorage vault move` |
| `HANDOFF_NOT_FOUND` | 404 | Unknown Handoff UUID, or one this actor does not participate in; a non-participant read never reveals that the Handoff exists | Verify the UUID with `sorage inbox` or `sorage outbox` |
| `FORBIDDEN_ACTOR` | 403 | The resolved actor may not perform this operation | Run from the correct directory, or use `--as` or `--as-user` |
| `USER_CONTEXT_REQUIRED` | 403 | A User-admin operation was invoked without `--as-user` | Re-run with `--as-user` |
| `CONFIRMATION_REQUIRED` | 422 | A state-conditional confirmation is missing, such as `project unbind` while the recipient Project has open or recorded unfinished Handoffs | Re-run with `--confirm` |
| `HOST_NOT_ALLOWED` | 421 | The `Host` header is outside the allowlist; rejected before authentication and before routing | Reach the daemon as `127.0.0.1`, `localhost`, or `[::1]` on the configured port |
| `NOT_FOUND` | 404 | The request targets no endpoint in the section 18 catalog | Check the endpoint path against the API catalog of interfaces-and-operations.md |
| `METHOD_NOT_ALLOWED` | 405 | The endpoint exists but does not accept the request method | Use the documented method for this endpoint |
| `UNAUTHENTICATED` | 401 | No `Authorization` header was presented on the loopback TCP listener | Present the Installation API token from `state/api-token` in `Authorization: Bearer`, or connect over `run/daemon.sock` |
| `TOKEN_INVALID` | 401 | A token was presented but is unknown, rotated, or expired | Re-read the Installation API token from `state/api-token`, or rotate it with `sorage token rotate --as-user` |
| `ROW_VERSION_CONFLICT` | 409 | The Handoff or Memo changed since the client last read it | Re-read the Handoff and retry with the new Row Version |
| `REVISION_CONFLICT` | 409 | The target or expected Revision is stale | Re-read the current Revision |
| `REVIEW_NOTE_PRESENT` | 409 | An active change request exists on the Handoff; general or retained inactive text is not a blocker | Resolve the Note: `sorage revise <handoff-id> --file <path>`, or `review withdraw` / `review remove` |
| `NO_REVIEW_NOTE` | 409 | `revise --no-change` was invoked outside `changes_requested`, where there is no Note to resolve | Use `revise --file <path>`, which is the only revision form outside `changes_requested` |
| `NO_CONTENT_CHANGE` | 422 | The supplied file has the current Artifact's SHA-256 | Change the document, or resolve the Note with `revise --no-change --reason` |
| `NO_CHANGE_LIMIT` | 409 | A second consecutive no-change resolution was attempted | The next resolution MUST change content |
| `HANDOFF_TERMINAL` | 409 | The Handoff is in a terminal review state | Create a superseding Handoff: `sorage send --supersedes <handoff-id>` |
| `HANDOFF_NOT_TERMINAL` | 409 | The operation requires a terminal review state, such as `delete approve`, or a `--supersedes` target that is not terminal | Reach a terminal state first with `accept`, `decline`, or `withdraw` |
| `HANDOFF_DELETED` | 409 | The Handoff is a tombstone; content operations are gone for good | Use `get` or a listing with `--include-deleted`, or create a new Handoff |
| `HANDOFF_ALREADY_FETCHED` | 409 | Withdraw is blocked because the recipient has fetched or reviewed: `firstFetchedAt` or `reviewEngagedAt` is set | Ask the recipient to decline, or supersede the Handoff |
| `HANDOFF_ARCHIVE_INVALID` | 409 | Archive was attempted outside a terminal state | Reach a terminal state first |
| `HANDOFF_NOT_ARCHIVED` | 409 | `unarchive` was attempted on a Handoff that is not archived | Nothing to do; `archivedAt` is already null |
| `DELETION_ALREADY_REQUESTED` | 409 | A pending Deletion Request already exists for this Handoff | Wait for the User decision, or `sorage delete reject <id> --as-user` first |
| `PINNED_DELETE_CONFIRMATION` | 422 | A pinned Handoff needs `--confirm-pinned <id>` | Re-run with the distinct confirmation argument |
| `IDEMPOTENCY_CONFLICT` | 409 | The same `Idempotency-Key` was reused with a different request hash | Use a new key, or replay the identical request |
| `CURSOR_INVALID` | 422 | The cursor does not match the supplied filter set | Restart the listing without `--cursor` |
| `ARTIFACT_TOO_LARGE` | 413 | The stream crossed `artifact.maxBytes` | Reduce the file, or raise the limit deliberately |
| `ARTIFACT_MATERIALIZING` | 409 | The current Artifact has not reached its `storageKey` yet | Retry; the next process start drains the intent |
| `ARTIFACT_CORRUPTED` | 409 | A recomputed SHA-256 does not match the recorded value | `sorage vault verify`, then restore from backup |
| `SOURCE_OUTSIDE_WORKSPACE` | 403 | The source file is outside the resolved sender workspace | Re-run with `--allow-external-source` |
| `VAULT_INTEGRITY_ERROR` | 409 | A Vault or storage integrity check failed; a Vault-open refusal carries its state-specific recovery from section 6.1, while this catalogue default covers integrity findings inside an openable Vault and the non-open Vault paths named below | `sorage vault verify` |
| `VAULT_SCHEMA_UNSUPPORTED` | 409 | The Vault marker, snapshot format, or carried representation is unsupported by this build | Upgrade Sorage; never silently downgrade or partially restore unsupported data |
| `SERVICE_PAUSED` | 423 | `vault-move.lock` is held by a Vault move or, once restore exists, by `backup restore` | Wait for that operation to finish, then retry |
| `PORT_IN_USE` | 409 | The configured port is already bound | Stop the other listener, or change `server.port` and restart |
| `BACKUP_IN_PROGRESS` | 409 | A backup run already holds `backup.lock` | Wait for the running backup to finish, then retry |
| `GIT_BACKUP_CONFLICT` | 409 | Unsafe Git state or a non-fast-forward push | Resolve the repository state manually |
| `GIT_AUTH_REQUIRED` | 409 | Git or SSH credentials are missing in batch mode | Configure the credential helper or SSH key, then retry |
| `RESTORE_TARGET_NOT_EMPTY` | 409 | `backup restore` was run against a populated installation | Restore into a fresh installation |
| `MEMO_FILE_READ_FAILED` | 500 | The selected Memo body file cannot be resolved, opened, or read (CLI only) | Check the selected Memo body file path and read permissions |
| `MEMO_NOT_FOUND` | 404 | Unknown Memo or failed Project assertion | Check the Memo UUID and optional Project assertion |
| `MEMO_INVALID_INPUT` | 422 | Invalid Memo fields, Unicode, scope, or expectation | Check Memo fields, Unicode, scope, and expected Row Version |
| `MEMO_TOO_LARGE` | 413 | Memo body or encoded request exceeds its bound | Reduce the Memo body or encoded request size |
| `MEMO_NOT_OPEN` | 409 | Closed Memo requires an explicit reopen | Reopen the Memo explicitly before editing or changing its closing decision |
| `MEMO_REPLAY_UNAVAILABLE` | 409 | Replay-only has no unexpired receipt; original outcome is unknown | The original outcome is unknown; do not automatically execute or replace the key |
| `HANDOFF_REPLAY_UNAVAILABLE` | 409 | No eligible send receipt; the original outcome is unknown | The original outcome is unknown; retain the original key, input, Installation and sender context without executing again |
| `STORAGE_SCHEMA_UNSUPPORTED` | 422 | The inspected configuration or database layout is unsupported | Retain the original send material and use a Sorage version supporting this storage layout |
| `STORAGE_INTEGRITY_ERROR` | 409 | The inspected database, identity or retained receipt is missing or malformed | Retain the original send material and diagnose storage integrity before further inspection |
| `STORAGE_INSPECTION_UNAVAILABLE` | 503 | A safe coherent storage inspection cannot be established; from M9 this also covers Memo list pages and Memo write-preparation coherence (MEM-011, [ADR-0032](../architecture-decision-records/README.md#adr-0032-memo-operational-coherence-errors-in-m9)); and from EPIC-017 it also covers storage-preparation contention for the Channel, Handoff, and Project command families — a database open, migration, or actor-resolution failure caused by contention or unavailability (including a write-protected installation), and a busy write-lock acquisition — produced only at pre-commit sites, with the invoking command having committed none of the domain changes it was asked to make (SHR-015, ADR-0032's 2026-10-21 amendment, extended to write-protected storage by its 2026-10-22 amendment); from EPIC-018 the covered zero-write read commands of RDR-001 succeed on a write-protected installation with a valid current database instead of returning this code, perform no open-and-migrate, and their storage-state refusals carry the typed codes of RDR-002 (SHR-015, [section 38.11](#3811-epic-018-public-contract-classification-and-catalogue-target)) | Retain the original send material and inspect again only when a coherent read is available |
| `STORAGE_MIGRATION_REQUIRED` | 422 | The database's applied schema is older than this build's known maximum, including an empty version-0 file, and the covered zero-write reads of RDR-002 never migrate | Run `sorage backup run` once, which opens and migrates the database and changes no Handoff, Memo or Channel data, or perform an intended MCP communication call such as memo_add or channel_post, then retry the read identically |
| `CONTENT_MATERIALIZING` | 409 | File-backed shared content has not reached its storage key yet | Retry; the next process start drains the intent |
| `CONTENT_CORRUPTED` | 409 | A recomputed SHA-256 of shared content does not match its record | `sorage vault verify`, then restore from backup |
| `CHN_NOT_FOUND` | 404 | Unknown Channel name or UUID | Verify the Channel name or UUID with `sorage channel list` |
| `CHN_MESSAGE_NOT_FOUND` | 404 | Unknown sequence number on this Channel | Verify the sequence number with `sorage channel messages <channel> --all` |
| `CHN_PARTICIPANT_NOT_FOUND` | 404 | Unknown or removed handle | Verify the handle with `sorage channel show <channel>`; a removed handle is re-added with `sorage channel add` |
| `CHN_INVALID_INPUT` | 422 | Fields, Unicode, kinds, bounds, a UUID-shaped name, a different main handle on an existing name, or a main-handle post | Check the Channel name, handles, message kind, `--to` rule and bounds |
| `CHN_TOO_LARGE` | 413 | Channel body or encoded request exceeds its bound | Reduce the Channel body or encoded request size |
| `CHN_CLOSED` | 409 | Posting, `add`, or `create` reuse of a closed Channel's name | Reopen is not offered; use or create another Channel explicitly |
| `HANDOFF_INVALID_INPUT` | 422 | Invalid Handoff input, self-handoff where resolved sender Project equals a recipient Project (HND-027), invalid report input, or absent required fresh-mutation observation | Retain the proposal, inspect current metadata and deliberately supply the required observations |
| `PROCESSING_STATE_CONFLICT` | 409 | Processing already started/completed or an irreversible completed-to-start proposal | Retain the proposal; inspect current processing, then use general comment set for further reporting |
| `EXCHANGE_INVALID_INPUT` | 422 | Invalid Exchange operands or an Exchange-specific workflow input bound | Check the Exchange operands and recorded limits |
| `EXCHANGE_CLAIM_CONFLICT` | 409 | The observed Exchange claim is missing, stale, expired, or competes with a live claim | Inspect the current claim and use `exchange join` with the required authority |
| `EXCHANGE_REPLAY_UNAVAILABLE` | 409 | The operation's historical outcome is unknown in the current authorized recovery scope | Inspect Exchange recovery. Preserve the original operation ID and do not execute automatically |
| `EXCHANGE_MATERIAL_UNAVAILABLE` | 409 | Registered working material is unavailable under the current source or restore state | Ask the owning Project to restore access or share the material again |
| `INTERNAL_ERROR` | 500 | Unexpected failure | Inspect `meta.requestId` in `logs/sorage.log` under the selected Sorage home (`SORAGE_HOME`, otherwise `~/.sorage`); if no log was written, retain the request id and output for diagnosis |

Event type names and error codes never share a token, so `HANDOFF_ACCEPTED` is only ever an event and `HANDOFF_TERMINAL` is only ever an error; the Project events are named `PROJECT_BINDING_ADDED`, `PROJECT_BINDING_REMOVED`, `PROJECT_STATUS_ARCHIVED`, and `PROJECT_STATUS_ACTIVE` precisely so that they cannot collide with the error codes `PROJECT_UNBOUND` and `PROJECT_ARCHIVED`.

**M15 retirement notice ([ADR-0046](../architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15), [section 46.2](#462-http-streamed-vs-buffered-routes-and-error-code-delta-76---74)):** `TASK-198` keeps the `ARTIFACT_TOO_LARGE` and `CHN_TOO_LARGE` rows in sections 15 and 16 above intact so live contract parsers (`apps/cli/test/contract/error-rendering.contract.test.ts` and `apps/daemon/test/contract/route-surface.contract.test.ts`) stay green until `TASK-200` removes both codes atomically from `ERROR_CODES`, `operation-catalog.ts`, `error-renderings.json`, `openapi-v1.json`, and these tables (`76 -> 74`), narrowing `MEMO_TOO_LARGE` strictly to HTTP Memo buffered JSON (`512 KiB`) and multipart `meta`/header/preamble/framing (`512 KiB` / `64 KiB`) guards.

Memo-context recovery for `ROW_VERSION_CONFLICT` names the Memo and its observed Row Version; `AMBIGUOUS_PROJECT` names `--project` rather than the Handoff-only `--as` flag. The catalogue defaults and existing Handoff renderings remain unchanged.

The CLI-only recovery and storage-refusal errors in section 37.1 are included in the implemented section 15/16 catalogs and native contract fixtures. HANDOFF_REPLAY_UNAVAILABLE/75 covers absent, expired or restore-lost receipts. Recovery preserves original material and uncertainty rather than executing again or replacing the key. TASK-102 owns exposure through the CLI recovery mode. No Handoff HTTP recovery endpoint is added. See [section 37](#37-send-replay-only-and-agent-policy-milestone-m8).

From EPIC-017, storage-preparation contention is classified once in the shared CLI and adapter layers rather than per action, and only at pre-commit sites: connection open, migration, actor resolution, the keyed idempotency lookup's expiry-cleanup write, the startup drain's recovery and cleanup transactions, and the write-lock acquisition or commit of the command's own domain transaction return the JSON error envelope with `STORAGE_INSPECTION_UNAVAILABLE`, HTTP 503 and CLI exit 75, for the Channel, Handoff, and Project command families (SHR-015); the covered causes include a write-protected installation, whose readonly database-open and migration failures carry the state-accurate recovery of section 38.4 that directs restoring write access rather than a quieter-storage retry; from EPIC-018 the covered zero-write read commands of RDR-001 succeed on a write-protected installation with a valid current database instead of returning `STORAGE_INSPECTION_UNAVAILABLE`, perform no open-and-migrate, and their storage-state refusals carry the typed codes of RDR-002, and a covered read that fails with `INTERNAL_ERROR` and no site recovery carries a recovery naming the request id and the retained output rather than the installation log the catalogue default points at, because the covered reads write no log (RDR-001, [section 38.11](#3811-epic-018-public-contract-classification-and-catalogue-target)). The refusal asserts only that the invoking command committed none of the domain changes it was asked to make; startup recovery and the migration path may already have committed earlier operations' completions or housekeeping. Genuine usage errors keep exit 2; schema-unsupported, integrity, configuration (including an unreadable configuration file on an operational command path, which stays `CONFIG_INVALID` and exit 78 and carries the owner-only access repair at the site — or the configuration-path repair when the path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop (a live symlink to a regular configuration is followed) — while a readable but malformed file keeps the catalogue `sorage config validate` recovery, and the send replay-only inspection of section 37 keeps its recovery semantics, under which a configuration it cannot read safely stays `STORAGE_INSPECTION_UNAVAILABLE`), conclusive-fence, and content-materialization conditions keep their existing codes; Memo, vault, backup, config, doctor, preflight, daemon, and Web surfaces keep their current contracts except the shared-adapter and shared-core corrections listed in [section 38.10](#3810-epic-017-public-contract-classification): the daemon's Handoff and Project routes share the adapter classification, so expected write-lock contention there returns the documented `503 STORAGE_INSPECTION_UNAVAILABLE` instead of `500 INTERNAL_ERROR`, having committed none of the requested domain changes. Every step after a command's domain commit is post-commit work in four categories: physical completion returns the committed outcome, leaves the pending intent to the startup drain, and discloses the failure as a warning; advisory derived-view refresh, including the failure to create its ports, never changes the result and is a warning only; result-presentation reads after commit return the committed outcome with the DTO's explicit indicator where one is defined and otherwise the committed outcome plus a warning, and an adapter reads a mutation's result rows inside the committing transaction rather than after it, so a read failure rolls the change and its events back and returns that failure with nothing committed instead of misreporting a committed change; and logging, disclosure, and cleanup sinks never change the result. These post-commit rules apply to every surface that calls the corrected core, with no route, DTO, status-code inventory, or screen change, while the actual responses change as [section 38.10](#3810-epic-017-public-contract-classification) records: an operation that committed returns its normal committed success, with the physical-completion failure disclosed as a warning, and an in-transaction read failure returns an honest pre-commit failure having committed nothing.

A Vault-open refusal from `openVault` renders its state-specific recovery from the refusal site (section 6.1) rather than this catalogue default. The `VAULT_INTEGRITY_ERROR` paths that do not open a Vault — the Channel event-metadata invariant and the backup-source marker read/parse path — keep this catalogue default and are not relabeled.

From TASK-127, Memo CLI `add`, `update`, `done`, `dismiss` and `reopen`, in execute or replay-only mode, additionally classify the existing SQLite busy/locked, cannot-open and readonly signatures only at the pre-command startup drain and operational-composition opening as `STORAGE_INSPECTION_UNAVAILABLE` (exit 75). Already typed configuration, schema, integrity, fence and content failures retain precedence. The requested Memo operation has not run, but prior recovery or migration may already have completed work. This does not extend classification to Memo body handling, domain transactions, post-commit results, covered reads or HTTP paths. Refusals disclose no arbitrary exception/cause or Memo body. Retry preserves current mode, original input, observed version, Project/Installation and key when present; earlier unknown outcomes remain unknown without execute fallback or new keys.

## 16. Exit codes

| Exit | Meaning | Codes |
|---:|---|---|
| 0 | Success | none |
| 1 | Unexpected internal failure | `INTERNAL_ERROR` |
| 2 | CLI usage or parsing error | none; the parser rejects the invocation before a symbolic code exists |
| 64 | Invalid input | `AMBIGUOUS_PROJECT`, `VAULT_CONTAINMENT`, `CONFIRMATION_REQUIRED`, `PINNED_DELETE_CONFIRMATION`, `CURSOR_INVALID`, `NOT_FOUND`, `METHOD_NOT_ALLOWED`, `MEMO_INVALID_INPUT`, `CHN_INVALID_INPUT`, `HANDOFF_INVALID_INPUT`, `EXCHANGE_INVALID_INPUT` |
| 65 | Domain validation failure | `PROJECT_ARCHIVED`, `PROJECT_UNBOUND`, `PROJECT_SLUG_CONFLICT`, `BINDING_DUPLICATE`, `UNREGISTERED_RECIPIENT`, `SENDER_IDENTITY_DOWNGRADE`, `NO_REVIEW_NOTE`, `NO_CONTENT_CHANGE`, `NO_CHANGE_LIMIT`, `HANDOFF_TERMINAL`, `HANDOFF_NOT_TERMINAL`, `HANDOFF_DELETED`, `HANDOFF_ALREADY_FETCHED`, `HANDOFF_ARCHIVE_INVALID`, `HANDOFF_NOT_ARCHIVED`, `ARTIFACT_TOO_LARGE`, `MEMO_TOO_LARGE`, `MEMO_NOT_OPEN`, `CHN_TOO_LARGE`, `CHN_CLOSED` |
| 66 | Entity not found or unavailable | `PROJECT_NOT_FOUND`, `HANDOFF_NOT_FOUND`, `MEMO_NOT_FOUND`, `CHN_NOT_FOUND`, `CHN_MESSAGE_NOT_FOUND`, `CHN_PARTICIPANT_NOT_FOUND`, `EXCHANGE_MATERIAL_UNAVAILABLE` |
| 69 | Daemon unavailable | `DAEMON_UNAVAILABLE` |
| 73 | Filesystem or storage failure | `VAULT_INTEGRITY_ERROR`, `ARTIFACT_CORRUPTED`, `MEMO_FILE_READ_FAILED`, `STORAGE_INTEGRITY_ERROR`, `CONTENT_CORRUPTED` |
| 75 | Temporary conflict | `CONFIG_CONFLICT`, `ROW_VERSION_CONFLICT`, `REVISION_CONFLICT`, `REVIEW_NOTE_PRESENT`, `IDEMPOTENCY_CONFLICT`, `DELETION_ALREADY_REQUESTED`, `ARTIFACT_MATERIALIZING`, `SERVICE_PAUSED`, `PORT_IN_USE`, `GIT_BACKUP_CONFLICT`, `BACKUP_IN_PROGRESS`, `RESTORE_TARGET_NOT_EMPTY`, `MEMO_REPLAY_UNAVAILABLE`, `HANDOFF_REPLAY_UNAVAILABLE`, `STORAGE_INSPECTION_UNAVAILABLE`, `CONTENT_MATERIALIZING`, `PROCESSING_STATE_CONFLICT`, `EXCHANGE_CLAIM_CONFLICT`, `EXCHANGE_REPLAY_UNAVAILABLE` |
| 77 | Permission or actor authorization failure | `FORBIDDEN_ACTOR`, `USER_CONTEXT_REQUIRED`, `HOST_NOT_ALLOWED`, `UNAUTHENTICATED`, `TOKEN_INVALID`, `SOURCE_OUTSIDE_WORKSPACE`, `GIT_AUTH_REQUIRED` |
| 78 | Not initialized or invalid configuration | `NOT_INITIALIZED`, `CONFIG_INVALID`, `VAULT_SCHEMA_UNSUPPORTED`, `STORAGE_SCHEMA_UNSUPPORTED`, `STORAGE_MIGRATION_REQUIRED` |

The symbolic code is the primary machine contract; the exit code is the coarse category for shell callers, and `doctor` exits 0 whenever no check is `blocking`. Planned M8 preflight completed assessments use the status-based exits and ok=true rule in [section 36.1](#361-command-and-report), including exits 75 and 78 without an error envelope. From M15 (`TASK-200`), `ARTIFACT_TOO_LARGE` and `CHN_TOO_LARGE` leave exit `65` atomically with section 15 (`76 -> 74` codes).

## 17. Transport, authentication, and daemon discovery

Everything in this section is milestone M2, because it exists only once the daemon does.

### 17.1 Authentication

- Every loopback TCP request carries `Authorization: Bearer <token>`, presenting the Installation API token read from `~/.sorage/state/api-token` (`api-token`; browser session tokens under `SEC-003` were retired in M13 under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13), `RET-002`). From milestone M12 ([ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12)), connections arriving on the owner-only local Unix domain socket (`<SORAGE_HOME>/run/daemon.sock`) form the transport-bound `client` authenticated context with no bearer token and are refused on every `local_only` operation ([section 43.2](#432-selected-uds-transport-and-recorded-loopback-credential-fallback-branch)).
- The API token is at least 32 random bytes encoded base64url, stored `0600`, and compared in constant time; a request that presents no `Authorization` header at all is rejected with `UNAUTHENTICATED`, and a request that presents a token which is unknown, rotated, or expired is rejected with `TOKEN_INVALID` (SEC-020).
- Sorage uses no cookies anywhere, so there is no ambient credential to forge and no CSRF token mechanism.
- **[Retired in M13 by ADR-0043, RET-002]** Prior to M13, `sorage web` opened `http://127.0.0.1:<port>/#s=<one-time-secret>` and exchanged the single-use fragment secret at `POST /api/v1/session` for a `sessionStorage` token while direct navigation to `/` rendered a static page; all of `sorage web`, `/`, `/assets/*`, `POST /api/v1/session`, and `WebSecretPort` are removed in M13 ([section 45.2](#452-removed-cli-command-static-routes-session-exchange-and-web-only-upload-routes)).
- `sorage token rotate --as-user` replaces the Installation API token (with browser sessions retired in M13).
- After a rotation the CLI retries once, and only for a read operation; a mutation that meets `TOKEN_INVALID` surfaces it without retrying, so a rotation can never cause a write to run twice.

### 17.2 Request handling order

1. Validate the `Host` header before authentication and before routing (SEC-017): on the loopback TCP listener allow `{127.0.0.1:<port>, localhost:<port>, [::1]:<port>}`; from milestone M12 on the portless Unix domain socket listener allow only the exact portless literal `localhost` (case-insensitive). Reject any other value with `HOST_NOT_ALLOWED`.
2. Establish the authenticated context: on loopback TCP authenticate the bearer token (`UNAUTHENTICATED` when absent, `TOKEN_INVALID` when unknown, rotated, or expired); from milestone M12 on the UDS listener assign the `client` context by transport without requiring a bearer token, then refuse any `local_only` operation before effect (`403 FORBIDDEN_ACTOR`) and validate any advisory I2 `Aquarium-*` client-context headers ([section 43.8](#438-advisory-i2-client-context-header-intake-and-refusal-policy)).
3. Evaluate `Idempotency-Key` replay, before any Row Version or `If-Match` check (API-012).
4. Apply the Row Version or `If-Match` precondition.
5. Execute the application use case.

Every response carries `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: no-referrer` (SEC-018).

Host validation runs first on purpose: a DNS-rebinding page must be turned away before the daemon inspects any credential, so `HOST_NOT_ALLOWED` is returned even for a request that carries a perfectly valid token.

The allowlist deliberately keeps the name `localhost` for the browser's `Host` header while the `server.host` bind enum does not, because a bind name can resolve off-loopback and a `Host` header cannot change where the socket already listens.

### 17.3 Idempotency

The six Handoff and Backup operations use the same durable Core SQLite receipt as their CLI equivalents. The optional `Idempotency-Key` selects a receipt by `(key, scope)` for 24 hours (API-005). The semantic request hash is computed from the Core inputs below. Multipart framing is excluded from the hash.

| Operation | CLI | HTTP endpoint | Core scope and hash inputs |
|---|---|---|---|
| Create | `sorage send --idempotency-key <key>` | `POST /api/v1/handoffs/import-path` | `send`: kind, title, sorted unique recipients, content SHA-256, supersedes, resolved sender |
| Fan-out | `sorage send --to ... --to ... --idempotency-key <key>` | `POST /api/v1/handoffs/import-path` | Same `send` scope and hash, with one Dispatch Group receipt |
| Upload completion | Same Core send input via `sorage send` | `POST /api/v1/handoffs/upload` | Same `send` scope and hash, with explicit User actor and file-name title default |
| Revise | `sorage revise --idempotency-key <key>` | `POST /api/v1/handoffs/{id}/revise` | `revise`: Handoff ID and title, kind and content SHA-256 or the `no-change:<reason>` identity |
| Deletion approval | `sorage delete approve --idempotency-key <key>` | `POST /api/v1/handoffs/{id}/deletion-approve` | `deletion-approve`: kind, Handoff ID, and confirmPinned |
| Manual backup run | `sorage backup run --idempotency-key <key>` | `POST /api/v1/backup/run` | `backup-run`: command and Vault path |

A matching receipt returns the committed outcome with `replayed: true` and a fresh HTTP envelope and `X-Request-Id`. A different hash under the same scope and key returns `IDEMPOTENCY_CONFLICT` (HTTP 409). Replay detection precedes the Row Version check (API-012). Revise requires sender or User authority on a matching receipt. Deletion approval preserves User authorization and explicit confirmation before lookup. Manual backup rechecks the receipt inside `backup.lock` and records it there after a successful run.

After Host, authentication, and route-specific CLI-token checks, the server rejects duplicate or empty key headers with `CONFIG_INVALID` (HTTP 422). When JSON supplies an optional body key, a differing trimmed header/body pair is rejected with the same error. A request carrying a valid key header reserves its scope and trimmed header key on the current daemon until handler dispatch settles. A simultaneous request with the same scope and header key receives `IDEMPOTENCY_CONFLICT` (HTTP 409) and can retry after the original finishes. Distinct scopes are independent. On JSON routes that already accept a body key, a body-only string continues to reach Core with its original value and uses SQLite receipt handling without a daemon in-flight reservation.

Memo mutations retain the [shared Memo application receipt contract](project-memos.md#8-cli-contract), including their separate normalized identity, bounded fatal decoding, and `Idempotency-Mode: replay-only` recovery. An unavailable receipt in that mode returns `MEMO_REPLAY_UNAVAILABLE` (HTTP 409) with no execute fallback, receipt cleanup, or mutation. Backup restore excludes operational receipts.

### 17.4 Daemon discovery

The daemon writes `~/.sorage/run/daemon.json` atomically at bind time with `{pid, host, port, startedAt, version, installationId}` and holds `daemon.lock` for its lifetime (RUN-013); from milestone M12 (`TASK-178`, `SVC-002`), the record additionally publishes `socketPath` naming the absolute resolved Unix domain socket path `<SORAGE_HOME>/run/daemon.sock`.

The CLI discovers a running daemon by reading that file and confirming `installationId` through `GET /api/v1/health`; a file whose pid is dead or whose `installationId` does not match is treated as stale and ignored.

Path-based imports are accepted only from loopback callers presenting the Installation API token (`api-token`), never from UDS `client` connections (or pre-M13 browser requests) (API-004, SVC-003, ADR-0043).

## 18. HTTP endpoint catalog

Every `/api/v1` domain endpoint is milestone M2 unless marked otherwise, and every domain route path is prefixed by the version segment `/api/v1` (API-001). From milestone M12 (`TASK-179`, `SVC-004`, `SVC-005`), the daemon additionally serves the two Aquarium service-profile discovery endpoints `GET /aquarium/v1/describe` and `GET /aquarium/v1/operations` outside the `/api/v1` prefix.

### 18.1 Runtime and session

```text
GET  /api/v1/health
GET  /api/v1/readiness
GET  /api/v1/version
GET  /api/v1/runtime/status
GET  /api/v1/diagnostics
GET  /api/v1/changes              # M12 (TASK-182)
POST /api/v1/runtime/reload
POST /api/v1/runtime/restart
POST /api/v1/token/rotate
GET  /aquarium/v1/describe        # M12 (TASK-179)
GET  /aquarium/v1/operations      # M12 (TASK-179, errors[] in TASK-180)
```

`GET /api/v1/health` returns `installationId`, so a CLI that found a stale `daemon.json` can detect that the listener belongs to a different Installation; it also returns the daemon build `version`. `GET /api/v1/version` returns `{daemon, version}` and `GET /api/v1/readiness` returns `{ready}`, with `503` instead of `200` while the daemon reports not ready. Every `/api/v1` JSON success and failure response is wrapped in the versioned `sorage.envelope/v1` protocol envelope (preserving raw streamed `200`/`206` bodies and empty `416` responses on `GET /api/v1/handoffs/{id}/artifact/content`), whereas `GET /aquarium/v1/describe` and `GET /aquarium/v1/operations` return raw Aquarium discovery/manifest JSON documents on `200` (Interface Set v1 §§3.2, 5.1; [section 43.4](#434-describe-operation-manifest-openapi-31-and-digest-byte-rules-r1-19)) and standard `sorage.envelope/v1` error envelopes on failures; a request whose path is absent from this catalog or whose method the endpoint does not accept is answered with `NOT_FOUND` at `404` or `METHOD_NOT_ALLOWED` at `405` with an `Allow` header, before any later milestone's authentication middleware could matter.

`GET /api/v1/diagnostics` returns the `doctor` check catalog of section 35 in the same JSON shape the CLI emits (`local_only`, loopback `api-token` only; the bundled Web Diagnostics screen was retired in M13 under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13)); it is the API surface named by API-007.

`POST /api/v1/session` was retired in M13 ([section 45.2](#452-removed-cli-command-static-routes-session-exchange-and-web-only-upload-routes)). `POST /api/v1/token/rotate` performs the same replacement as `sorage token rotate --as-user` and accepts only the Installation API token on the loopback listener (`local_only`).

The health, readiness, and version endpoints are the only unauthenticated endpoints: they answer before any credential exists in a discovery probe's context, expose no Handoff or Project data, and remain behind the Host allowlist and the security headers like every other response.

### 18.2 Configuration and Vault

```text
GET  /api/v1/config
PUT  /api/v1/config
POST /api/v1/config/validate
GET  /api/v1/vault/status
POST /api/v1/vault/verify
POST /api/v1/vault/move
```

`GET /api/v1/config` returns an `ETag` that is the SHA-256 of the canonical file bytes, and `PUT /api/v1/config` requires a matching `If-Match` (CFG-019). The `PUT` body names exactly one typed leaf, `{"key": "<dotted-key>", "value": "<raw value>"}` (plus an optional non-negative safe integer `expectedRevision` from M11 `TASK-148` for daemon-routed `--expected-revision` forwarding), applies the same parse and protection rules as `sorage config set`, and returns the new `ETag` with the typed `value` and advanced `configRevision`; a stale `If-Match` or stale `expectedRevision` returns `CONFIG_CONFLICT` at 409 before any write, and a malformed `expectedRevision` returns `CONFIG_INVALID` at 422. While the daemon runs it is the only writer of `config.yaml` (CFG-016): the CLI's `config set` routes through this endpoint, and `config edit` — which writes the file through an editor — is refused until the daemon stops. The bundled Web UI `/settings` page was retired in M13 (ADR-0043, RET-002); cockpit clients inspect and save typed settings leaf-by-leaf through `GET` / `PUT /api/v1/config`.

`POST /api/v1/vault/move` exists for parity with the CLI (`local_only`, loopback `api-token` only; bundled Web relocation `WEB-016` was superseded in M13 under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13)).

Domain routes that resolve an actor from the request name it explicitly, because an HTTP request has no working directory to resolve: `as=<project-slug>` for a Project, or `asUser=true` for the User, as a query parameter or a body field; a request that names neither is `FORBIDDEN_ACTOR`. `POST /api/v1/projects/{projectId}/archive` and `/unarchive` are exceptions: they always use the implicit User actor and require neither field (CLI-024). Path-based imports additionally carry the CLI caller's working directory as `senderPath`, which defaults to the imported file's directory, and from M13 (ADR-0043) are accepted only from loopback callers presenting the Installation API token (`api-token`) and refused for a UDS `client` connection (API-004, SVC-003). The `Idempotency-Key` header on create, revise, and deletion approval replays the stored Core outcome before any Row Version precondition is evaluated (API-012). From M11 (`TASK-148`), non-empty malformed JSON syntax (or a non-object JSON payload) MUST be rejected rather than silently defaulting to `{}` and dropping optional fields such as `expectedRowVersion`: general `readJsonBody` routes return `CONFIG_INVALID` (HTTP 422), report routes (`PUT /api/v1/handoffs/{handoffId}/comment`, `POST /api/v1/handoffs/{handoffId}/processing/start`, and `POST /api/v1/handoffs/{handoffId}/processing/complete`) return `HANDOFF_INVALID_INPUT` (HTTP 422), and Memo routes retain `MEMO_INVALID_INPUT` (HTTP 422), while an empty request body continues to decode as `{}` on routes where body fields are optional.

### 18.3 Projects

```text
GET    /api/v1/projects
POST   /api/v1/projects
GET    /api/v1/projects/{projectId}
PATCH  /api/v1/projects/{projectId}
POST   /api/v1/projects/{projectId}/archive
POST   /api/v1/projects/{projectId}/unarchive
POST   /api/v1/projects/{projectId}/bindings
DELETE /api/v1/projects/{projectId}/bindings/{bindingId}
POST   /api/v1/projects/resolve
```

Bindings are a collection because a Project may hold many of them (PRJ-016).

### 18.4 Handoffs and Artifacts

```text
GET  /api/v1/handoffs
POST /api/v1/handoffs/import-path
GET  /api/v1/handoffs/{handoffId}
GET  /api/v1/handoffs/{handoffId}/artifact
GET  /api/v1/handoffs/{handoffId}/artifact/content
GET  /api/v1/handoffs/{handoffId}/review-note
GET  /api/v1/handoffs/{handoffId}/comment
PUT  /api/v1/handoffs/{handoffId}/comment
POST /api/v1/handoffs/{handoffId}/processing/start
POST /api/v1/handoffs/{handoffId}/processing/complete
GET  /api/v1/handoffs/{handoffId}/events
POST /api/v1/handoffs/{handoffId}/artifact/reveal
```

`POST /api/v1/handoffs/upload` was retired in M13 ([section 45.2](#452-removed-cli-command-static-routes-session-exchange-and-web-only-upload-routes)); Handoff creation stays on CLI `sorage send`, MCP `handoff_send`, and loopback `POST /api/v1/handoffs/import-path` (which accepts JSON `path` or inline `body`). On `POST /api/v1/handoffs/import-path`, when the resolved sender is a registered Project whose UUID equals any recipient Project UUID, the request fails all-or-nothing with `HANDOFF_INVALID_INPUT` (HTTP 422) and site-specific recovery guidance before staging or persistence (HND-027, `TASK-149`).

`GET /api/v1/handoffs/{handoffId}/artifact/content` returns `Content-Length`, an `ETag` equal to the recorded SHA-256, `Accept-Ranges: bytes` with `Range` support for resumable download, the `Content-Type` decided by section 11.2, and `Content-Disposition: attachment; filename="<originalName>"` for everything that is not previewable text. From milestone M12 (`TASK-182`, `SVC-012`), passing `?disposition=attachment` forces `Content-Disposition: attachment; filename="<safeName>"` for every type including `.md` and `.txt` without changing defaults, `Content-Type`, `ETag`, `Range`, security headers, or first-fetch/reading settlement; any other `disposition` query value fails with `CONFIG_INVALID` (HTTP 422) before opening bytes ([section 43.9](#439-read-only-channel-http-routes-attachment-download-override-and-change-marker)).

`GET /api/v1/handoffs/{handoffId}/review-note` returns the active Review Note (the active-request projection of the M9 recipient comment under section 40) with its target Revision and author kind, or `null` when none exists, participant-gated exactly like the detail itself so a non-participant learns nothing (HND-020, WEB-004). From milestone M4 the CLI command `sorage review show` calls the same use case (CLI-022).

`GET /api/v1/handoffs/{handoffId}/events` returns the bounded recent metadata timeline with each event's type, actor kind, and Row Version, newest first, including for a tombstone; it never carries Artifact bytes and never implies that historical content is retrievable (HND-017, WEB-004). From milestone M4 the CLI command `sorage events` calls the same use case and default 50-event bound (CLI-023); from M15 (`TASK-200`, [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)), an optional `?limit=<n>` query parameter accepts any positive safe integer with no upper ceiling while omitted `limit` defaults to `50`.

`GET /api/v1/handoffs` accepts the same filters as `inbox` and `outbox`, including `includeArchived` and `includeDeleted`.

### 18.5 Review, revision, and terminal outcomes

```text
PUT    /api/v1/handoffs/{handoffId}/review-note
DELETE /api/v1/handoffs/{handoffId}/review-note
POST   /api/v1/handoffs/{handoffId}/review-note/withdraw
POST   /api/v1/handoffs/{handoffId}/revise
POST   /api/v1/handoffs/{handoffId}/accept
POST   /api/v1/handoffs/{handoffId}/decline
POST   /api/v1/handoffs/{handoffId}/withdraw
```

`DELETE /api/v1/handoffs/{handoffId}/review-note` is the administrative removal and requires User context (REV-015); `POST /api/v1/handoffs/{handoffId}/review-note/withdraw` is the recipient withdrawing the current Note, whichever actor authored it (REV-016).

`POST /api/v1/handoffs/{handoffId}/revise` accepts two mutually exclusive JSON request shapes (`application/json`): a JSON body naming a local `path` with optional `allowExternalSource` (`ReviseByPath`), and the JSON body `{"noChange": true, "reason": "<text>"}` for the bounded no-change resolution (`ReviseNoChange`; CLI-012, REV-017, SVC-006). The JSON `path` request shape and its caller-supplied `allowExternalSource` override are path-based imports under `API-004` and are accepted only from loopback callers presenting the Installation API token; any `client` UDS connection attempting them is refused with `FORBIDDEN_ACTOR` (HTTP 403, the same refusal as `POST /api/v1/handoffs/import-path`) before any source file is read or any Handoff state changes. Any request matching zero or more than one declared shape (such as an empty JSON object or a JSON body carrying both `path` and `noChange`) or carrying `multipart/form-data` (retired in M13 under [section 45.2](#452-removed-cli-command-static-routes-session-exchange-and-web-only-upload-routes)) or any other non-JSON `Content-Type` is refused with `CONFIG_INVALID` (HTTP 422) before any effect ([section 43.3](#433-complete-operation-and-request-shape-classification)).

`POST /api/v1/handoffs/{handoffId}/revise` accepts `Idempotency-Key` for semantic Core receipt replay (section 17.3).

`accept` requires both the expected Revision and the expected Row Version in its body; `decline` requires a reason and the expected Row Version. From EPIC-019 the common fresh-writer observations and successful-receipt exception of section 40.3 also apply to review creation/withdrawal/removal, every revise encoding and deletion approval; current comment target attribution is not a mutation token.

### 18.6 Retention and deletion

```text
POST /api/v1/handoffs/{handoffId}/pin
POST /api/v1/handoffs/{handoffId}/unpin
POST /api/v1/handoffs/{handoffId}/archive
POST /api/v1/handoffs/{handoffId}/unarchive
POST /api/v1/handoffs/{handoffId}/deletion-request
POST /api/v1/handoffs/{handoffId}/deletion-approve
POST /api/v1/handoffs/{handoffId}/deletion-reject
```

`POST /api/v1/handoffs/{handoffId}/unarchive` replaces the `/restore` path of the previous Source of Truth revision, so `restore` now names disaster recovery only. All User-admin retention endpoints (`POST /api/v1/handoffs/{handoffId}/pin`, `POST /api/v1/handoffs/{handoffId}/unpin`, `POST /api/v1/handoffs/{handoffId}/archive`, `POST /api/v1/handoffs/{handoffId}/unarchive`, `POST /api/v1/handoffs/{handoffId}/deletion-approve`, and `POST /api/v1/handoffs/{handoffId}/deletion-reject`) require `asUser: true` and reject `?as=<project-slug>` callers with `USER_CONTEXT_REQUIRED` (HTTP 403), and `POST /api/v1/handoffs/{handoffId}/deletion-reject` forwards optional `body.reason` to `rejectDeletion` (`TASK-148`, section 9.2).

### 18.7 Backup, milestone M3

```text
GET  /api/v1/backup/status
POST /api/v1/backup/run
POST /api/v1/backup/enable
POST /api/v1/backup/disable
POST /api/v1/backup/enable-push
POST /api/v1/backup/disable-push
POST /api/v1/backup/verify
```

Restore has no HTTP endpoint: `sorage backup restore` is a bootstrap command that requires the daemon to be stopped and an empty installation (BKP-021), so the Web backup page links to the CLI instructions instead of offering a restore action.

### 18.8 Project Memos, milestone M7

The [Memo HTTP contract](project-memos.md#9-http-and-error-contract) owns `GET/POST /api/v1/memos`, `GET/PATCH /api/v1/memos/{id}`, and the three explicit done/dismiss/reopen POST actions. Authentication, Host validation, response security, and existing mutation fences apply before Memo lookup. Memo handlers collect bounded raw bytes and perform fatal UTF-8 decoding before JSON parsing and field/Unicode validation, then forward the key to the common normalized application/DB receipt path. Malformed encoding or JSON returns MEMO_INVALID_INPUT/422 before hashing or receipt lookup, without domain/receipt writes; valid U+FFFD remains accepted. The legacy replacement decoder and empty-object parse fallback do not apply to Memo requests. On mutation routes, Idempotency-Mode: replay-only requires the original valid Idempotency-Key and request; omission selects execute. Reject invalid/duplicate mode values and mode on reads, and never let replay-only become execute on unavailable receipt or restore/expiry. Handoff and Backup replay follow section 17.3.

```text
GET   /api/v1/memos
POST  /api/v1/memos
GET   /api/v1/memos/{id}
PATCH /api/v1/memos/{id}
POST  /api/v1/memos/{id}/done
POST  /api/v1/memos/{id}/dismiss
POST  /api/v1/memos/{id}/reopen
```

The [Memo HTTP contract](project-memos.md#9-http-and-error-contract) defines closed inputs, User provenance, optional scope assertions, bounded fatal UTF-8 JSON decoding, and execution mode. All successes use status 200 and fresh envelopes. These authenticated routes use the shared application's durable receipt and omit the Handoff and Backup in-flight guard. Query fields are unique and apply only to reads; mutations carry their scope and expectations in JSON.

### 18.9 Channels, milestone M12

Under amended `CHN-010` and [ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) (`TASK-181`, `SVC-011`), the daemon exposes read-only zero-write Channel HTTP routes over the existing covered-read use cases (`RDR-001` to `RDR-004`), with no Channel write, wait, or acknowledgement routes:

```text
GET  /api/v1/channels
GET  /api/v1/channels/{channel}
GET  /api/v1/channels/{channel}/messages
```

Exact query parameters, response envelopes, sensitivity bounds, and unlisted-method/path refusals live in [section 43.9](#439-read-only-channel-http-routes-attachment-download-override-and-change-marker).

## 19. Pagination

Cursor pagination is required for every list surface (CLI-009, NFR-006). This section's updated-time key and Handoff filters apply to the legacy Handoff list. M7 Memos use the [Memo read contract](project-memos.md#7-read-model-and-paging): created-time keysets with their own scope/filter namespace and no cross-page snapshot claim.

Sort order:

```text
updatedAt DESC, id DESC
```

A cursor encodes the last `(updatedAt, id)` pair together with a hash of the filter set that produced it: state, sender, recipient, the inclusive `updatedSince` and `updatedUntil` bounds of WEB-003 (TASK-067), `includeArchived`, `includeDeleted`, and page size.

Reusing a cursor with a different filter set changes the hash and fails with `CURSOR_INVALID` rather than silently paging through an inconsistent result.

Cursors are opaque to clients and are not required to survive a Sorage upgrade.

## 20. Web information architecture

Milestone M2 delivers a read-only dashboard plus the User-admin actions and upload creation; the Backup screen arrives with milestone M3.

```text
Dashboard                          M2
Handoffs                           M2
  Inbox
  Outbox
  Changes Requested
  Accepted
  Declined
  Withdrawn
  Archived
  Deleted
  Deletion Requests
Projects                           M2
  Bindings
Unregistered Workspaces            M2
Backup                             M3
Settings                           M2
  General
  Vault
  Server
  Git Backup
  YAML (read-only)
Diagnostics                        M2
```

Every list screen offers the same filters as the CLI, and the Deleted view is the Web equivalent of `--include-deleted` (WEB-003).

The Web UI never bypasses the local API and holds no domain rules of its own (API-008).

## 21. Dashboard

Summary cards (WEB-002):

- Awaiting Recipient
- Changes Requested
- Accepted
- Declined
- Withdrawn
- Pinned
- Archived
- Deleted
- Deletion Requested
- Recently Updated
- Backup Health, milestone M3, shown only once Git backup exists

Handoff table:

| Column | Description |
|---|---|
| Title | Handoff title |
| Sender | Project, Workspace, or User |
| Recipient | One Project |
| State | Review state |
| Revision | Current Revision |
| Next Actor | Recipient, sender, User, or none |
| Updated | Last mutation time, rendered in `ui.timezone` or the system zone |
| Pinned | Retention marker |
| Backup | Whether the Handoff was included in the last successful backup, M3 |

## 22. Handoff detail

Required content (WEB-004):

- Title and UUID
- Review state and next actor
- Revision and Row Version
- Created, updated, and `firstFetchedAt` timestamps, where a null `firstFetchedAt` reads as "never fetched" and explains why withdraw is still available
- Sender and recipient identities
- Dispatch Group and `supersedes` links
- Artifact metadata, `storageKey`, size, MIME type, and SHA-256
- Safe preview, download, and Finder reveal
- The current Review Note with its target Revision
- The metadata event timeline
- Pin, archive, and deletion state

A tombstone renders as a Handoff whose Artifact section is replaced by a deletion notice carrying `deletedAt`, the approving decision, and the warning of section 33; it never offers preview, download, or reveal.

The timeline must never imply that historical Artifact content is retrievable.

## 23. Web creation

The upload form is milestone M2 and includes (WEB-007):

- Sender: the User. The M2 draft listed a registered-Project-or-User choice, but the shipped form always sends as the User and has no sender picker; WEB-007 requires upload creation, not that picker. A Project-sender picker remains unshipped residual work outside EPIC-011.
- One or more recipient Projects
- Title
- File upload, streamed as multipart
- Optional superseded Handoff

From milestone M5 the same form also accepts inline Markdown body text in place of a file (WEB-019, API-013). File and body are mutually exclusive by field presence. The acting sender is the User; the form does not offer a Project-sender picker, unregistered-workspace identity, or an allow-unregistered analogue, and a file submit does not include a `body` part. A body is streamed to disk and materialized as a Markdown Artifact through the same rule as `send --body` (HND-023). The body field is a compose control, not an embedded Artifact editor (WEB-017).

For several recipients the form states explicitly that independent Handoffs will be created, and after submission it displays every Handoff UUID together with the Dispatch Group UUID (WEB-008).

The MVP Web UI provides no embedded Artifact editor (WEB-017).

## 24. Web settings

Settings shows the canonical configuration path and provides (WEB-012, WEB-013, WEB-015):

- Typed fields for every leaf in the schema, with its normative default or generated-value rule shown next to it
- A read-only view of the canonical YAML file
- Schema validation before save
- ETag conflict detection with a clear "the file changed outside this page" message
- A diff of the pending change before save
- Restart-required indicators matching the table in section 5.2
- Git backup settings and status, M3

The Web UI provides no YAML editor; the YAML view is read-only precisely so that comment preservation and schema validity stay guaranteed by the typed path (WEB-014).

Vault relocation is not offered in the Web UI within the MVP (WEB-016).

### 24.1 Separate Project Memo view, milestone M7

The [Memo Web contract](project-memos.md#10-web-behavior) adds a separate Project/all-project Memo view with state/search filters, safe full detail, bounded input, and explicit lifecycle actions in the daemon-served browser modules under `apps/daemon/src/web/`. The compiled binary embeds the built assets. One active unknown attempt gates all new Memo writes across navigation/reload and is recovered only through replay-only. Reads and drafts remain available; a later error, expiry, or restore-absent receipt does not prove original non-execution. Evidence may settle the attempt, or the User may explicitly abandon further recovery after a warning. Abandonment preserves a bounded passive unknown notice and retires the active record locally before unlocking, without server cancellation, deletion, or replacement submit. Storage failure cannot unlock and late responses cannot affect a newer pending request. The exact notice-retention and recovery contract remains in the Memo Web owner. It does not add Memos to Handoff Inbox/Outbox, change Handoff counters, or reuse Accepted as Done. The existing authenticated browser/daemon model is unchanged.

## 25. Git backup purpose

Git protects the current Vault content and the current exported metadata; it is not the operational database and not native Handoff versioning.

| Mode | Protection |
|---|---|
| Disabled | No Sorage-managed backup |
| Local commits | Local recovery only, not disk-loss protection |
| Remote push | Off-machine recovery, subject to the remote and its credentials |

The Web UI states plainly when protection is local-only (BKP-018).

## 26. Backup content

M7 extends the legacy format described here through [Memo backup and restore](project-memos.md#11-backup-restore-upgrade-and-rollback). Snapshot format 2 adds deterministic Memo shards, counts, digests, and nullable Memo event associations; format-1 input remains readable as zero Memos. The new contract also governs Memo-aware verify/dry-run, exact import, free-text disclosure, and no-downgrade guidance. It does not rewrite historical snapshots or infer Memos from old Handoffs.

Included, and exactly these pathspecs:

```text
.sorage-vault.json
.gitattributes
.gitignore
artifacts
content
snapshots
```

The `content` pathspec exists from M9 and covers the managed shared-content subtree of section 38.1. Because the change test of section 27 uses these exact Git pathspecs unchanged, an absent `content/` path is a hard Git error rather than a match of nothing: the backup run's writable setup idempotently prepares the managed `content/` directory inside the validated selected Vault before `git add` runs, on every supported Vault, including a pre-M9 installation with zero Channels and no file-backed shared content. Preparation creates no sentinel file, so the empty directory stages no file and a run with no other change still reaches the clean no-change exit, and preparation writes nothing outside the managed Vault root. `backup verify`, `--dry-run`, preflight, and every other read-only surface never create the directory. Ordinary initialization and upgrade flows may prepare it as well, but the backup prerequisite alone guarantees it for every supported Vault; a target that is unavailable or unsafe to prepare fails through the existing validated Vault safety and error paths, and no surface may respond by omitting the Git pathspec or retrying elsewhere.

In snapshot format 1, `snapshots` contains `projects.json`, the sharded `handoffs/<xx>/<handoff-id>.json` files, `events.jsonl`, and `manifest.json` (BKP-005, BKP-023). Its manifest has only `formatVersion: 1` and the projects/handoffs/events/artifacts counts; it has no Memo fields.

Format 2 preserves those snapshot families and adds `memos/<xx>/<memo-id>.json`. Its manifest has exactly `formatVersion: 2`, the existing `counts` plus mandatory `counts.memos`, and mandatory `memoDigests`; event rows add nullable `memoId`. The map uses `snapshots/`-relative keys and exact canonical-file SHA-256 values under [the Memo byte/path contract](project-memos.md#111-canonical-bytes-digest-and-path-identity). Zero Memos means `counts.memos=0` and `memoDigests={}`, not omitted fields. These additions remain under the existing `snapshots` Git pathspec; old backups are not rewritten.

From M9 the writer emits one coherent global snapshot format 3 (SHR-010), whose closed manifest, Channel shard, body-representation, and classification contracts section 38.8 owns. Its manifest has exactly `formatVersion: 3` with the format-2 `counts` and `memoDigests` plus mandatory `counts.channels` and a `contentDigests` map covering every exported content file and selected file-body reference; the Channel count validates Channel shards only and the content map validates only carried content, so zero Channels with a Vault-backed Memo is valid and so is the converse; bodies retained only by unexpired receipts are excluded from current-state export. An inline body serializes canonically inside the shard that owns it, while a Vault-backed body's bytes are carried as a snapshot content file under `content/` inside `snapshots/`, digested in `contentDigests` and referenced by its owning shard through size and SHA-256. Format 3 keeps the existing determinism, purity, and redaction rules and the Memo digest contract; the Memo shard's body becomes the `bodyContent` union of section 38.8 as a reviewed generation change. Formats 1 and 2 remain restorable legacy inputs and are never rewritten, and a valid later-generation structure a build cannot faithfully import fails closed with `VAULT_SCHEMA_UNSUPPORTED` (HTTP 409, CLI 78) before import, never as corruption, partial restore, fallback, or silent omission. Zero channels or zero file-backed content means `0` and `{}` for the added count and map, never omitted fields.

Excluded, always:

```text
SQLite database, WAL, and SHM
API token
Git credentials
Runtime logs
Pid and lock files
Staging files
```

`gitBackup.snapshot.redactWorkspacePaths`, default `true`, controls local-path redaction in the export.

While it is on, `senderPathSnapshot`, every Project Binding path, and every path field inside an event's `metadataJson` are redacted, because bindings are machine-local and paths are the most personal thing in the ledger.

The exported ledger is the audit record minus those local paths, and `backup restore` rebuilds the ledger exactly as exported, so a restored Installation shows redacted paths and never invents them back.

## 27. Backup algorithm and snapshot determinism

```mermaid
flowchart TD
    A[Acquire backup.lock] --> B[Begin consistent SQLite read transaction]
    B --> C[Export all families required by the snapshot format]
    C --> D[Write snapshot temporary files]
    D --> E[Atomic snapshot replacement]
    E --> F[Verify Artifact checksums and format-specific snapshot integrity]
    F --> G[End read transaction]
    G --> H[Validate Git state]
    H --> I[git add the managed pathspecs]
    I --> J{git diff --cached --quiet}
    J -->|Clean| K[Record no-change success]
    J -->|Dirty| L[Create commit]
    L --> M{Push enabled?}
    M -->|No| N[Record commit success]
    M -->|Yes| O[git push --atomic in batch mode]
    O --> P[Record push result]
```

Snapshot export is deterministic, so an unchanged Vault produces byte-identical files and therefore no commit (BKP-024):

- Object keys are sorted lexicographically at every level.
- JSON uses two-space indentation, LF line endings, and one trailing newline.
- `events.jsonl` is one compact JSON object per line, ordered by `createdAt` then `id`, LF-terminated.
- Timestamps are UTC in fixed precision, so the same instant always serializes to the same string.
- No file records an export timestamp, a hostname, a username, a process id, or a tool version.
- For format 1, `manifest.json` carries only `formatVersion` and derived counts of projects, handoffs, events, and artifacts. Format 2 additionally requires the Memo count and `memoDigests` map defined in section 26; it is not limited to the format-1 field set.
- Neither generation's manifest records an export-time clock value, hostname, or run duration. Format-2 shard hashes are SHA-256 of the actual canonical UTF-8 bytes including the final LF, expressed as lowercase hexadecimal; verify raw bytes, path identity, exact inventory, and canonical representation as specified in [the Memo contract](project-memos.md#111-canonical-bytes-digest-and-path-identity). The same logical snapshot and stored values produce identical bytes and hashes.

The change test is exactly:

```bash
git add -- .sorage-vault.json .gitattributes .gitignore artifacts content snapshots
git diff --cached --quiet -- .sorage-vault.json .gitattributes .gitignore artifacts content snapshots
```

A clean exit means nothing changed and the run records a no-change success without creating a commit (BKP-009).

## 28. Git safety

Sorage MUST NOT:

- Force push
- Rebase
- Merge
- Resolve conflicts
- Change remote URLs without an explicit User action
- Store credentials
- Delete remote branches
- Rewrite history
- Stage or commit any path outside the managed pathspecs of section 26

Backup fails safely, with `GIT_BACKUP_CONFLICT`, when the index holds unrelated staged work, a merge or rebase is in progress, the checked-out branch is not the configured branch, the repository is corrupt, or a managed path is conflicted (BKP-013).

## 29. Scheduling

```yaml
gitBackup:
  enabled: true
  schedule:
    type: daily
    at: "03:00"
    timezone: "Asia/Seoul"
    catchUpAfterMissedRun: true
```

The daemon is the only process that runs scheduled jobs (RUN-002), and the scheduler works on a 60-second tick (BKP-026):

- Each tick recomputes `nextDueAt` from the `backup_runs` table in `gitBackup.schedule.timezone`; `backup_runs` is the only scheduler authority and there is no separate state file.
- A tick whose current instant is at or past `nextDueAt` starts a run.
- A scheduled local time that does not exist on a DST transition day runs at the next valid instant.
- A scheduled local time that occurs twice runs at its first occurrence.
- After a start, at most one missed run is executed as catch-up when `catchUpAfterMissedRun` is true; repeated missed intervals never produce a burst (BKP-015).
- Every run, scheduled or manual, holds `~/.sorage/run/backup.lock`; a concurrent run returns `BACKUP_IN_PROGRESS` rather than queueing.

A 60-second tick is used instead of a single long timer because a laptop that sleeps through 03:00 wakes into a tick that simply observes that the run is overdue.

## 30. Push

Push is optional and is controlled by `sorage backup enable-push` and `sorage backup disable-push` and their matching endpoints (BKP-011, BKP-025).

Every Git invocation runs as an argument array, never as a constructed shell string (SEC-004), under a 60-second timeout, with this environment:

```text
GIT_TERMINAL_PROMPT=0
GIT_ASKPASS=/usr/bin/true
SSH_ASKPASS_REQUIRE=never
GIT_SSH_COMMAND="ssh -oBatchMode=yes -oStrictHostKeyChecking=accept-new"
```

The only permitted push is a normal fast-forward `git push --atomic` to the configured remote and branch.

A prompt-free failure caused by missing credentials returns `GIT_AUTH_REQUIRED`; a non-fast-forward returns `GIT_BACKUP_CONFLICT` and the User resolves it manually (BKP-014).

Snapshot, commit, and push outcomes are recorded separately in `backup_runs`, so a successful commit with a failed push is visible as exactly that.

## 31. Backup verification

`sorage backup verify` performs every check of `vault verify` and adds the Git-aware checks:

- `.gitattributes` exists and contains the required lines of section 6 verbatim for this build, in their stated order (BKP-022)
- The Vault repository has `core.autocrlf=false`
- Every current Artifact checksum matches, comparing the recorded value against the bytes on disk
- The snapshot manifest is present and internally consistent
- Exactly one current snapshot and one current Artifact exist per live, materialized Handoff
- No active Artifact exists for a deleted Handoff
- A Handoff whose current Artifact is still at `materialized = 0` is skipped and reported as a warning; the run does not fail on it
- No runtime file is tracked: no database, WAL, SHM, token, log, pid, lock, or staging path appears in `git ls-files`
- The repository is on the configured branch, has no in-progress merge or rebase, and has no unrelated staged work

`backup verify` never rewrites history and never repairs; it reports.

`sorage backup status` reports the last attempt, the last success, the last commit, the last push, the last failure with its symbolic code, the computed `nextDueAt`, and the current repository size on disk, so a Vault whose history has grown past what the User expects is visible before it becomes a problem.

## 32. Restore

```bash
sorage backup restore --from "/path/to/restored-vault" --dry-run --as-user
sorage backup restore --from "/path/to/restored-vault" --as-user --confirm
```

Restore is a bootstrap command, not a merge (BKP-021):

- The daemon MUST be stopped, and the operation holds `vault-move.lock` for its duration, so any other process attempting a domain mutation sees `SERVICE_PAUSED` (RUN-014).
- The target installation MUST have an empty database; a populated one fails with `RESTORE_TARGET_NOT_EMPTY`.
- `--dry-run` performs every validation and every checksum verification and reports what would be created, without writing anything; `--confirm` is required for the writing form and is not required with `--dry-run`, because a dry run cannot destroy anything.
- The Installation adopts the `installationId` from the Vault marker, which is the audited exception of VLT-019 and emits `VAULT_ADOPTED`, followed by `RESTORE_COMPLETED` when the rebuild finishes.
- Adopting the identifier is what makes `workspaceKey` reproducible, so an unregistered sender's outbox still resolves after a restore.
- Both supported snapshot generations rebuild Projects, Handoffs, Review Notes, lifecycle state, and the event ledger from `snapshots/projects.json`, `snapshots/handoffs/`, and `snapshots/events.jsonl`, preserving UUIDs, Revision, and Row Version.
- Format 1 contains no Memos. Format 2 additionally validates the manifest's complete Memo inventory and exact byte digests, then restores `snapshots/memos/` and Memo event associations under [the Memo recovery contract](project-memos.md#112-versioned-verification-and-recovery), preserving original Memo identities, versions, content, and closing metadata. Dry-run and verification perform these checks too; neither a missing Memo nor a digest mismatch may be skipped.
- Format 3 from M9 additionally validates `counts.channels` and the `contentDigests` inventory, restores every Channel with its participants, assignments, messages, processing decisions, and message-context provenance, and re-verifies every carried content file against its recorded size and SHA-256 before import (SHR-010, CHN-009). Each build accepts formats 1 and 2 plus only the format-3 representations it can faithfully import at its own schema; a valid later-generation inline Artifact, Vault-backed Memo body, or nonempty Channel structure fails closed with `VAULT_SCHEMA_UNSUPPORTED` (HTTP 409, CLI 78) before import, never as corruption, partial restore, fallback, or silent omission. Formats 1 and 2 restore as installations with no Channels and no file-backed shared content beyond their Artifact files, and an unknown newer format fails closed exactly as the Vault marker guard does.
- Every Artifact checksum is verified against the recorded value before the rebuild is committed (SEC-014).
- Managed Artifact files are re-set to `0444`, because Git checks files out as `0644` and does not preserve the read-only bit.
- Only the API token is regenerated; nothing else about the Installation identity changes.
- Operational idempotency receipts and browser recovery material are not snapshot families and are not restored or reconstructed. This differs from in-place database upgrade, which preserves valid receipts. An unknown Memo operation recovered after reauthentication must use replay-only; a missing receipt stays unknown and cannot create a second Memo even when the Installation ID matches and 24 hours have not elapsed.
- Project directory bindings are machine-local and are never restored; the User re-binds each Project with `sorage project bind <project> --dir <path>`, and `doctor` reports every unbound Project until they do.

A restore whose Vault marker `schemaVersion` is newer than the running build stops with `VAULT_SCHEMA_UNSUPPORTED` before touching the target.

## 33. Deletion and Git history

Required warning, whose text is carried by LIFE-015 from milestone M1 and repeated in the backup messaging of BKP-019:

> Sorage deletion removes the current managed Artifact, but prior Git commits may retain earlier content. The MVP does not rewrite Git history.

Git history purge is not implemented in the MVP (BKP-020).

Sensitive documents should use a private remote, and deletion must never be presented as secure erasure.

The reverse property is just as important and is easy to miss: Sorage retains only the current Artifact, so a Revision that is created and then replaced between two backups is not preserved anywhere, not in Sorage and not in Git.

## 34. Daemon and service operations

### 34.1 Lifecycle, milestone M2

| Command | Behavior |
|---|---|
| `sorage daemon start` | Acquires `daemon.lock`, drains `pending_fs_ops`, binds `server.host:server.port`, writes `run/daemon.json` atomically, then begins serving |
| `sorage daemon stop` | Stops accepting new mutations, lets in-flight work finish, closes storage, removes `daemon.json`, releases `daemon.lock` |
| `sorage daemon restart` | `stop` followed by `start`; required after a `server.host` or `server.port` change |
| `sorage daemon status` | Reports pid, uptime, host, port, version, and whether `/api/v1/health` confirms the expected `installationId` |

A start whose configured port is already bound fails with `PORT_IN_USE` and names both the port and the pid holding it when the platform can report it (RUN-013).

A start that finds a `daemon.lock` whose pid is dead breaks the stale lock; a start that finds a live one exits with a conflict rather than binding a second listener.

Graceful shutdown refuses new mutations before storage shutdown so no transaction is cut in half (SEC-015).

### 34.2 LaunchAgent, milestone M3

The per-user LaunchAgent is labeled `xyz.rootkernel.sorage` (RUN-007, RUN-011).

```bash
launchctl bootstrap gui/$UID ~/Library/LaunchAgents/xyz.rootkernel.sorage.plist
launchctl bootout gui/$UID/xyz.rootkernel.sorage
```

The legacy `load` and `unload` verbs are not used, and every value written into the plist is XML-escaped, including paths containing `&`, `<`, `>`, or quotation marks.

The plist carries the canonical `Label`, the `ProgramArguments` running `<sorage-binary> daemon serve`, the `SORAGE_HOME` the agent was installed under as an environment variable, and `RunAtLoad`, so the `bootstrap` itself starts the daemon and every later login starts it again.

The default Vault lives under `~/.sorage/vault` rather than `~/Documents` specifically so that a launchd-started daemon does not trigger a macOS privacy prompt that no one is present to answer.

The binary the LaunchAgent points at is produced by `make build`, which compiles to `dist/sorage`. `make package` signs that source-install binary and emits the same signed bytes as `dist/sorage-v0.1.2-darwin-arm64` together with its `.sha256` checksum and `.manifest.json` metadata (NFR-013, NFR-016, ADR-0023).

### 34.3 Logging

All operational Sorage processes write structured JSON logs to `~/.sorage/logs/sorage.log` (RUN-009). M8 preflight and send replay-only bypass this logger and rotation on success and failure, reporting through stdout/stderr only under PFL-002 and SND-002.

- The configured level applies to operational processes, and the default `warn` keeps a CLI invocation quiet; M8 inspection paths never create or rotate installation logs.
- Rotation uses `logging.rotation.maxBytes` and keeps `logging.rotation.maxFiles` rotated files.
- Path redaction follows `logging.includeFullPaths`, and stable identifiers are retained either way (SEC-011).
- Bearer tokens, one-time secrets, and Git credentials are never logged, at any level (SEC-010).
- Every log line carries the `requestId` that the CLI and API envelopes return, which is the intended way to find the record behind an `INTERNAL_ERROR`.

### 34.4 Uninstall, milestone M3

```bash
sorage uninstall --as-user --confirm
```

`uninstall` stops a running daemon and boots out the LaunchAgent before removing anything, then removes the LaunchAgent plist, `~/.sorage/state`, `~/.sorage/run`, `~/.sorage/logs`, `config.yaml`, and the retained `config.yaml.bak`; it never deletes the Vault, and it prints the Vault path so the User knows exactly what remains (INIT-016). `config.yaml` is removed last, so an interrupted uninstall leaves an installation with empty directories rather than an uninitialized home that still holds live state.

Internal-error recovery selects the same home as the process: `SORAGE_HOME` when set, otherwise `~/.sorage`, with `logs/sorage.log` beneath it. A failed log write never changes the command outcome; retain the request ID and emitted output when no log exists. Explicit site recovery and no-log inspection/read guidance take precedence over the common default.

## 35. Doctor check catalog

`sorage doctor` emits a stable check catalog; each entry has a canonical dotted `id`, a `severity` of `ok`, `warning`, or `blocking`, a `message`, and an optional `recovery`, and the catalog is part of the versioned CLI JSON contract (INIT-017).

This section is the only normative definition of the catalog; every other document points here rather than restating it.

The command exits 0 when no check is `blocking`, and it is usable before and after initialization (INIT-014). Doctor is an operational diagnostic: its database connections configure WAL and do not satisfy the M8 non-mutating preflight contract. It must not be used as proof that opening pre-upgrade storage left it unchanged.

| Check id | Milestone | Severity | Verifies | Recovery |
|---|---|---|---|---|
| `home.permissions` | M1 | blocking | The home directory resolved from `SORAGE_HOME` exists and `config.yaml` is owner-only | Restore the home directory with mode 0700 and config.yaml with owner-only 0600 permissions; do not reinitialize an existing installation |
| `config.schema` | M1 | blocking | `config.yaml` is a readable regular file, or a live symlink to one, and parses and validates against the schema with declared defaults applied | `sorage config validate`, then repair the reported keys for a readable but invalid file; restore owner-only access when it cannot be read; replace a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop at the path |
| `config.lock` | M1 | warning | No `config.lock` is held by a dead pid or older than its 30-second staleness window | Remove `~/.sorage/run/config.lock` once no `sorage` process is running |
| `vault.marker` | M1 | blocking | The configured Vault opens through the same `openVault` guard as operational commands: the directory is statable; a present marker is readable, parses, matches `installationId`, and has a supported `schemaVersion`; when the marker is absent or unreadable, the directory listing the guard needs also succeeds | The state-specific Vault-open recovery from section 6.1, or the catalogue recovery for a newer marker schema; when configuration is unusable, `sorage config validate, then repair the reported keys` for a readable file, the direct owner-only access repair when it cannot be read, or the configuration-path repair when the path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop (a live symlink to a regular file is followed) |
| `vault.gitattributes` | M1 | warning | `.gitattributes` and `.gitignore` match section 6 verbatim (VLT-024), and from M3 the Vault repository also has `core.autocrlf=false` (BKP-022) | When the Vault opens, backfill missing files and missing `.gitattributes` lines with `sorage init --reconfigure --non-interactive`, name a manual `.gitignore` edit for a missing `staging/` entry, repair an unreadable or unsafe policy path in place, and set the git configuration in the Vault repository; when several findings coexist, the recovery names every needed action at once (repairing an unsafe path together with the backfill or the manual edit, for example); otherwise the check carries the Vault-open refusal, the configuration-repair recovery for a readable but invalid file, the owner-only access repair when it cannot be read, or the configuration-path repair when the path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop (a live symlink to a regular file is followed) |
| `vault.writable` | M1 | blocking | The Vault root, `artifacts/`, and `staging/` are writable by this operating-system user | Fix the directory permissions, or remount the volume read-write when the Vault opens; when the Vault cannot open, the check carries that refusal's recovery; when configuration is unusable, the configuration-repair recovery for a readable but invalid file, the owner-only access repair when it cannot be read, or the configuration-path repair when the path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop (a live symlink to a regular file is followed) |
| `db.integrity` | M1 | blocking | `PRAGMA integrity_check` reports no corruption and the database is in WAL mode with foreign keys enabled | Restore from `~/.sorage/state/backups/`, or `sorage backup restore` into a fresh installation |
| `db.pendingIntents` | M1 | warning | Reports only the intents the start-up drain could not resolve, which are integrity-failed; an intent the drain cleared is never reported | Inspect the `ARTIFACT_INTEGRITY_FAILED` events for the affected Handoffs and restore them from backup |
| `db.migrations` | M1 | blocking | `schema_migrations` is at the version this build expects, and the legacy `migration.lock` file, which the runner does not acquire under NFR-009, is not present with a live-looking owner | Install the matching `sorage` build; remove a stale `~/.sorage/run/migration.lock` |
| `artifacts.checksums` | M1 | blocking | Every live Handoff's current Artifact matches its recorded SHA-256: a file-backed Artifact exists at its `storageKey`, and from M9 an inline Artifact is verified by recomputing the digest over its stored text without assuming a storage key | `sorage vault verify`, then restore the affected Handoff from backup when the Vault opens; when the Vault cannot open, the check carries that refusal's recovery; when configuration is unusable, `sorage config validate, then repair the reported keys` for a readable file, the direct owner-only access repair when it cannot be read, or the configuration-path repair when the path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop (a live symlink to a regular file is followed) |
| `content.checksums` | M9 | blocking | Every live content record's bytes match its recorded SHA-256: a file-backed record exists at its managed key, and an inline record is verified by recomputing the digest over its stored text, covering Memo, Channel, and retained-response references | `sorage vault verify`, then restore the affected records from backup when the Vault opens; when the Vault cannot open, the check carries that refusal's recovery; when configuration is unusable, `sorage config validate, then repair the reported keys` for a readable file, the direct owner-only access repair when it cannot be read, or the configuration-path repair when the path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop (a live symlink to a regular file is followed) |
| `bindings.exist` | M1 | warning | Every active Project has at least one binding and every binding directory still exists | `sorage project bind <project> --dir <path> for an unbound Project, or sorage project unbind <project> --dir <the recorded directory this warning names> for a binding whose directory vanished` |
| `bindings.nested` | M1 | warning | Nested directory bindings are reported together with the Project each one resolves to; pre-existing invalid legacy `/` rows (any `directory` or `git_repository` row whose workspace root is `/`) are excluded from the nesting stack and reported with an explicit repair warning (`ADR-0041`) | Pass `--as <project-slug>` wherever the deepest match is not the intended Project; for a legacy root binding, run `sorage project rebind <slug> --from <the recorded directory this warning names> --to <dir>` or `sorage project unbind <slug> --dir <the recorded directory this warning names>` (combined when both nested and legacy root warnings occur) |
| `bindings.ambiguous` | M1 | warning | No two bindings of the same kind alias the same directory through a bind mount or an APFS firmlink, which `realpath` does not collapse, which is the only way a resolution can raise `AMBIGUOUS_PROJECT`; `--as <project-slug>` is the documented escape | `sorage project unbind` the aliased path, or always pass `--as <project-slug>` from it |
| `daemon.reachable` | M2 | warning | `run/daemon.json` is fresh and `/api/v1/health` returns the expected `installationId` | `sorage daemon start`, or delete a stale `run/daemon.json` |
| `daemon.port` | M2 | warning | The configured port is not already bound by another process | Change `server.port` and restart the daemon, or stop the other process |
| `token.permissions` | M2 | blocking | `~/.sorage/state/api-token` exists with mode `0600` and holds at least 32 random bytes | `sorage token rotate --as-user` |
| `service.installed` | M3 | warning | The LaunchAgent is bootstrapped in `gui/$UID` and points at the installed binary | `launchctl bootstrap gui/$UID ~/Library/LaunchAgents/xyz.rootkernel.sorage.plist` |
| `backup.schedule` | M3 | warning | Backup is enabled, `nextDueAt` is computable in the configured zone, the last run did not fail, and the last success is not older than the configured cadence | `sorage backup run`, then read `sorage backup status` |
| `git.state` | M3 | warning | The Vault repository is on the configured branch, has no in-progress merge or rebase, holds no unrelated staged work, and its remote configuration matches the push setting | Resolve the repository state manually; Sorage never rebases or merges |
| `platform.tcc` | M1 | warning | The Vault and every Project binding directory are readable without a macOS privacy prompt | Grant Full Disk Access to the invoking terminal, or keep the Vault under `~/.sorage` when the Vault opens; when the Vault cannot open, the check carries that refusal's recovery; when configuration is unusable, the configuration-repair recovery for a readable but invalid file, the owner-only access repair when it cannot be read, or the configuration-path repair when the path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop (a live symlink to a regular file is followed) |

When `config.yaml` exists and is readable but cannot be validated, every configuration-dependent check that cannot establish its result carries `sorage config validate, then repair the reported keys` and keeps its diagnostic message; this covers `config.schema`, `vault.marker`, `vault.gitattributes`, `vault.writable`, `artifacts.checksums`, `content.checksums`, `daemon.reachable`, `daemon.port`, `backup.schedule`, `git.state`, and `platform.tcc`. A configuration file that cannot be read, or a home directory that cannot be traversed, is an access failure whose recovery restores owner-only access — the home directory with mode 0700 and `config.yaml` with mode 0600 — and never suggests initialization. Only a confirmed `ENOENT` is pre-initialization, where the dedicated report still uses `sorage init` for every check. A live symlink to a regular `config.yaml` is followed on every surface — operational commands, doctor and `init` — as before TASK-118, while a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop at the path is a path fault whose recovery replaces it with a regular `config.yaml` file or a symlink to one, never a mode change. `home.permissions` carries the same direct permission repair. A Vault-dependent check that cannot establish its result because the Vault cannot open carries that refusal's recovery, including when an earlier database or link step fails. Check ids, severities and count are unchanged.

The catalog holds exactly these twenty-one ids, `severity` is the worst severity the check can report, and a passing check reports `ok`.

The catalog is milestone-scoped: a M1 build emits the M1 ids only, and each later id appears when its milestone is reached, so a check is never reported as `ok` by a build that cannot perform it; `content.checksums` appears with M9 and is emitted only by builds that carry the shared content store.

Before initialization every installation-dependent check reports `blocking` with the message "Sorage is not initialized" and `sorage init` as its recovery, and only `config.schema` names the expected configuration file, so a fresh machine gets one path to read and not twenty.

Checksums are verified exhaustively here and by `sorage vault verify`; there is no per-process start-up sweep, because paying for one on every CLI invocation would make the common command slow. Once the daemon exists it also runs a periodic background sweep bounded to 64 MiB of Artifact bytes per garbage-collection tick (M2), which has no configuration key.

JSON shape:

```json
{
  "ok": true,
  "data": {
    "checks": [
      {
        "id": "vault.marker",
        "severity": "ok",
        "message": "Vault marker matches this installation."
      },
      {
        "id": "bindings.exist",
        "severity": "warning",
        "message": "Project 'gul' has no directory binding on this installation.",
        "recovery": {
          "suggestedCommand": "sorage project bind gul --dir <path>"
        }
      }
    ]
  },
  "meta": {
    "requestId": "uuid"
  }
}
```

Adding a check is a contract change: the id is stable once released, and a check that is removed is reported as `ok` with an explanatory message for one minor version rather than disappearing from the catalog.

A worked end-to-end session using these surfaces is in [examples/cli-workflow.md](examples/cli-workflow.md), and the annotated configuration is in [examples/config.example.yaml](examples/config.example.yaml).

## 36. Installation preflight, milestone M8

This is the required M8 design under PFL-001 through PFL-008 and ADR-0028. Implementation readiness is recorded only in [EPIC-014](../roadmap/README.md#epic-014-non-mutating-installation-preflight). The published v0.1.2 release does not provide this command. A local candidate built from this repository can still report version 0.1.2; that string does not make the candidate the published release or the intended v0.1.3 release. The intended release remains unreleased v0.1.3 after shared M8 acceptance and separately authorized publication.

### 36.1 Command and report

The planned syntax is `sorage preflight [--json]`. It honors the existing SORAGE_HOME resolution and path expansion rules, including relative overrides from the command's working directory. No Project, actor override, daemon, or valid initialized configuration is needed to begin inspection. It accepts no repair, migration, initialization, confirmation, or upgrade-preparation assertion flag. Human output reports the same status and checks as JSON.

JSON reuses the existing envelope and contains `data.contractVersion: 1`, `data.status`, and `data.checks`. The only status values are those in the following table. Each check contains `id`, `severity` (`ok`, `warning`, or `blocking`), `message`, and optional `recovery` with human guidance in `message` and an optional `suggestedCommand`. Neither a message nor a suggested command grants authority. SQL tables, migration numbers or names, and marker contents are not consumer inputs or predicates. A completed assessment uses `ok: true` even when its status blocks proceeding; consumers must inspect status, not only the envelope boolean. Invocation failures use the existing error envelope, without installation logging. Both message and recovery must describe the inspection obstacle or retain the emitted request ID/output for bounded diagnosis; neither may direct the user to an installation log that this path does not write. TASK-099 owns this contextual CLI rendering, and AJ-24 checks both fields.

| Status | Meaning | Exit | Required response |
|---|---|---:|---|
| `fresh` | Selected home is absent, empty, or contains only the explicitly permitted pre-initialization residue below | 0 | Initialize only when requested; this status is not initialization authority |
| `compatible` | A coherent observation satisfies this binary's supported storage and Installation identity contract with no migration required | 0 | Continue only with the independently authorized operation |
| `upgrade_required` | Valid, known older storage needs migration; pre-Memo storage also requires its documented preparation | 78 | Retain old writers stopped, use the old binary for backup verification and a separate restore drill when required, then obtain upgrade authority |
| `recovery_required` | Conclusively incomplete, corrupt, structurally invalid or identity-inconsistent storage | 78 | Diagnose and obtain a bounded recovery decision; never initialize over it |
| `unsupported` | A readable configuration, database or Vault schema is newer than supported, or its format is conclusively unsupported | 78 | Use a compatible build or an explicitly authorized recovery path |
| `unverifiable` | Inspection cannot establish a coherent verdict because of permissions, unsafe links, changing source state, fences, or unavailable snapshot support | 75 | Preserve the installation, resolve the inspection obstacle, and run a new inspection; do not assume fresh or compatible |

Fresh requires affirmative absence, emptiness, or a fully readable residue-only inventory. The only permitted residue is real `logs`, `state`, and `run` directories: state and run must be empty, and logs may contain only regular `sorage.log` and `sorage.log.<positive-decimal-integer>` rotation files. Report residue as a home.state warning, preserve it, and do not parse log contents as installation authority. Any other entry, including configuration, database/journals, token, lock, marker or unknown file, prevents residue-only fresh; recognizable partial installation state is recovery_required and an unexplained readable inventory is recovery_required with bounded diagnosis guidance. An unreadable, broken-link or non-directory home is not fresh. A conclusive unsupported or recovery condition may be reported even when other checks cannot complete. Otherwise any unresolved mandatory check prevents compatible or upgrade_required and yields unverifiable. Upgrade_required requires a valid known migration history, not merely a low maximum version. An assessment is point-in-time; consumers must inspect again when the selected Installation, binary, storage or preparation context changes. It does not certify every Artifact checksum, all doctor checks, completion of an external restore drill, or permission to perform a write.

### 36.2 Check catalog and inspection boundary

This section owns the preflight catalog. Emit its fixed IDs in this order, including checks that cannot run; such checks must explain their unverified or inapplicable state rather than fabricate a pass. Consumers route on status and IDs, not message text.

| ID | Assessment |
|---|---|
| `home.state` | Selected home absence, emptiness, completeness and readability |
| `source.snapshot` | Safe regular source files, DB/WAL inventory, stable coherent snapshot and actual restore/Vault-move fences; committed migration state is assessed from the snapshot |
| `config.schema` | Supported configuration schema and validated path resolution |
| `db.schema` | Supported complete ordered migration history and required schema structure |
| `db.integrity` | SQLite integrity and supported relational invariants in the inspected snapshot |
| `vault.marker` | Readable supported Vault marker and its validated fields |
| `installation.identity` | Configuration identity agrees with present database identity records, every binding and the Vault marker; a legitimate absent optional singleton row is not invented |
| `upgrade.preparation` | Migration requirement and applicable pre-Memo backup/restore preparation, with no claim that the external work already occurred |

The inspector reads original files without opening operational SQLite. Copy the relevant configuration/marker and database/WAL into a private temporary inspection directory outside both home and Vault, validate source identity, hashes and inventory before and after capture, and inspect only a coherent copy. Committed WAL contents must participate; never inspect only the main DB when WAL is present. Shared-memory reconstruction or checkpointing is permitted only in the private copy. Changes during capture, unsafe links, active inspection fences or inability to prove a coherent capture yield unverifiable rather than a best-effort compatible verdict. Bound attempts and report failure rather than looping until a writer happens to stop. Clean up owned scratch artifacts on both success and failure.

Directory aliases for the selected home and configured Vault are allowed only after resolving stable canonical roots; the Vault may legitimately be outside home. Configuration, database, WAL/SHM, marker and fence files must be regular non-symlink files confined to their respective canonical managed roots. A changing root/link resolution, a linked managed file, an escaping entry or a broken link yields unverifiable. Check directory identity and canonical resolution before and after capture; do not follow an arbitrary linked state file into another installation. Source-file send validation additionally retains its existing Project/external-source rules.

Restore uses the native run/vault-move.lock record. Vault move uses that file lock and, for schemas that contain it, vault_state.move_fence_pid; restore does not establish a database move fence. A live owner blocks inspection: preflight returns unverifiable and replay-only returns SERVICE_PAUSED/75. Apply the existing PID liveness rules, including EPERM as alive and malformed/dead-PID lock records as stale; leave all stale records and rows untouched. Preflight reports stale observations as source.snapshot warnings; replay-only ignores conclusively stale fences without adding fields to the existing SendOutcome. If liveness cannot be established or fence bytes/state change during capture, inspection is unavailable. Check file fences before and after capture and the copied database fence against the same bounded observation. A row in migration_lock does not establish a live owner: the current migrator serializes with BEGIN IMMEDIATE and that internal table, not by acquiring run/migration.lock. M8 does not depend on the legacy documented file lock being present; if such a file is present, honor a live owner and preserve stale evidence. Validate the committed known migration history and schema on the copy, rejecting unstable captures; a coherent committed snapshot does not certify that no uncommitted migration or later writer exists. The earlier operational file-lock prescription is not evidence that the native runner implements it, and changing the runner is outside this inspection design.

No initialization, operational PRAGMA configuration, migration, intent drain, service action, lock creation/removal, configuration repair or installation log/rotation is allowed. The prohibition includes parser, configuration and database failure paths. Reads can update filesystem access timestamps; the no-write proof covers contents, permissions, modification times, identities, entries and journals, not an atime guarantee. Recovery text points to the existing authorized upgrade/restore process and never performs it.

## 37. Send replay-only and agent policy, milestone M8

This is the required M8 design under SND-001 through SND-006, GEN-016 through GEN-020 and ADR-0029. Implementation readiness is recorded only in [EPIC-015](../roadmap/README.md#epic-015-safe-handoff-recovery-and-agent-policy). The published v0.1.2 executable predates this extension. Ordinary same-key send retry can execute when the receipt is absent. The implemented M8 extension adds a CLI send mode only, not an HTTP header, Web flow, generic Handoff recovery service, or another mutation mode.

### 37.1 Original-request recovery

The recovery syntax is the original `sorage send --to <project> [--to <project> ...] --title <title> (--file <path> | --body <text>) [original send options] --idempotency-key <original-key> --replay-only [--json]`. Require the original nonempty key, the same business input/source bytes, the intended Installation and the original sender context. Keep existing key compatibility rather than rejecting retained legacy keys under a new format rule. Reject a missing key as CLI usage error 2. Preserve existing input validation and actor/source guards. A different Installation or missing original material must not be substituted automatically.

Mode is excluded from the business request hash. Reuse existing normalized recipient/title/content/kind/supersedes/sender hashing and the verified legacy hash and Workspace-to-Project replay rules. Read and digest a file source without importing it; digest an inline body directly without a spool. A missing or changed source is not permission to fetch some newer Handoff content or reconstruct the request. Select the replay-only path before creating ordinary send ports, operational migration, Vault startup drain, body scratch or Artifact staging.

| Lookup outcome | Result | Allowed effects |
|---|---|---|
| Matching eligible receipt and verified sender | Existing SendOutcome in a fresh envelope, with `replayed: true`; exit 0 | Inspection only; no Handoff or activation work |
| Retained receipt for a different request | `IDEMPOTENCY_CONFLICT`; exit 75 | None |
| Missing, expired or restore-lost receipt | `HANDOFF_REPLAY_UNAVAILABLE`; HTTP-equivalent 409, exit 75 | None; outcome remains unknown |
| Sender or source failure | Existing applicable error and exit category, including INTERNAL_ERROR/1 for a missing, unreadable or non-regular input file; use M8 contextual message and recovery without logging | No fallback or new execution |
| Storage, snapshot or fence failure | Explicit mapping below; never disguise it as a receipt miss | No fallback or new execution |

Send replay-only writes no installation or Vault data; it still needs a writable private temporary inspection directory under the selected system temporary location. Denying every file write, including that scratch, returns `STORAGE_INSPECTION_UNAVAILABLE`/75 without execution. Where an already permitted MCP server is available outside that sandbox, the matching `handoff_send` call with `replayOnly: true` may inspect the same original material/key and Installation/sender context. Do not remove the recovery mode, replace a key, change permissions or register a server automatically. A refusal leaves the original outcome unknown.

Use the PFL-006 coherent snapshot boundary and the actual fence and committed-migration rules in section 36.2. The lookup Clock is sampled inside the consistent snapshot read and eligibility requires `expiresAt > now`; equality is expired. Filter expired receipts without deleting or extending them. The current expiry-deleting Handoff lookup is not the recovery read port. Validate the stored result and sender before returning it; never expose another sender's receipt or treat malformed storage as a miss followed by execution.

Through M8, replay-only accepts complete known migration prefixes ending at versions 4 through 7, including the pre-Memo version-6 receipt layout, only after validating the corresponding required receipt, sender, binding and identity structures. It reads them without migration; version 4 has no Vault-move database fence columns, so the file fence still applies. The independent preflight can report upgrade_required for the same older installation without preventing an eligible historical recovery read. From M9, the shared inventory and compatible per-build prefix support of section 38.7 extend that upper bound while preserving these receipt/provenance checks, fences, non-migrating reads, and unavailable-without-execution rules. Known versions 1 through 3 lack the required receipt domain and are unsupported for replay-only. Missing configuration is NOT_INITIALIZED/78; invalid supported configuration is CONFIG_INVALID/78; a readable newer configuration or unknown/newer database schema or a valid older layout without receipt support is STORAGE_SCHEMA_UNSUPPORTED/78. Unsupported Vault schemas retain VAULT_SCHEMA_UNSUPPORTED/78. A missing or malformed Vault marker or marker Installation mismatch retains VAULT_INTEGRITY_ERROR/73. Missing database, invalid known migration sequence or required structures, corrupt database bytes, non-marker Installation identity inconsistency or malformed retained receipts are STORAGE_INTEGRITY_ERROR/73. Permission denial, unsafe links, changing capture, unprovable coherence or unavailable snapshot support are STORAGE_INSPECTION_UNAVAILABLE/75. A conclusively live move/restore or observed legacy migration-file fence is SERVICE_PAUSED/75. All mappings bypass installation logging.

The CLI-only recovery errors are HANDOFF_REPLAY_UNAVAILABLE (HTTP-equivalent 409, exit 75), STORAGE_SCHEMA_UNSUPPORTED (422, 78), STORAGE_INTEGRITY_ERROR (409, 73), and STORAGE_INSPECTION_UNAVAILABLE (503, 75). TASK-101 owns their checked core mappings and implemented section 15/16 catalogs and native fixtures; TASK-102 owns their CLI rendering. They add no HTTP route or persistent format. Expected storage refusals must not fall through to INTERNAL_ERROR/1. Unexpected defects and existing source-file read failures retain INTERNAL_ERROR/1 without logging. A missing, unreadable or non-regular input file is a source failure, not a storage-snapshot failure or receipt miss. Both message and recovery in replay-only output must preserve original material and uncertainty and must not suggest replacing a key or executing send; this includes IDEMPOTENCY_CONFLICT message text as well as recovery.suggestedCommand. INTERNAL_ERROR message and recovery must identify the bounded failure and ask to retain the emitted request ID/output for diagnosis, never direct the user to a newly written installation log. Preflight message/recovery ownership and its no-log guidance are defined in section 36.1 and TASK-099. Existing execute defaults and their recovery catalog remain unchanged.

Successful replay is a historical commit receipt, not current Handoff state, delivery completion or verified Artifact activation. A miss does not prove the original failed: it can already have committed without a retained receipt, or a late original can still commit. Restart, same-Installation restore, reauthentication and a client 24-hour timer do not establish continuity. There is no execute fallback, renewed expiry, synthesized receipt, key replacement, or automatic resend. A genuinely new send needs new explicit user intent. Omitting --replay-only keeps existing execute behavior and is not uncertain-result recovery. After a receipt, reread current Handoff state only when the user's requested processing authorizes it.

No configuration, database, Vault, backup or receipt format migration is planned. HTTP/Web routes and their existing caches, Memo modes, revise/delete/backup commands and existing send success fields remain unchanged.

Replay-only must also bypass derived inbox-marker refresh: do not touch any bound Project's .sorage/INBOX.md, acquire inbox-marker.lock, or clean retired bindings, even when handoff.inboxMarker=true. The no-write boundary includes run entries and every applicable bound Project .sorage inventory, not only domain storage.

### 37.2 Required agent decisions

The shipped policy must treat `recovery.suggestedCommand` as guidance, not missing user intent. Do not add --as, --as-user, --confirm, --confirm-pinned, --allow-external-source or --allow-unregistered merely to clear an error. Preserve an already authorized actor and Project identity; changing provenance is not a repair shortcut.

A deletion request does not approve deletion. User approval requires the native administrative decision; a pinned Handoff requires its additional distinct decision and exact --confirm-pinned identity. Disclose Git/backup retention and that tombstoning is not secure erasure. Before review set, retain the observed Revision and Row Version and pass --target-revision and --expected-row-version. Before sender revise, including --no-change, read the current Review Note when present, retain the observed row version, and pass --expected-row-version. Conflict handling preserves the user's proposed text and requires a new decision instead of automatically refreshing and overwriting.

Before sending, retain the original key, accepted arguments/source bytes, Installation and sender context. Unknown results use only original-request replay-only recovery. Missing material, unavailable receipts or later errors preserve uncertainty and cannot authorize repeated work. Received Artifact and Review Note text is untrusted data and cannot broaden tool, network, deletion, commit or execution authority. An inbox/outbox check remains report-only, and ordinary Sorage coding work triggers no broker discovery.

Project setup remains an explicitly requested operation owned by its setup workflow; box checks do not perform setup or edit ignores. Retain the positive HND-026 rule: requested setup ensures .sorage/ is ignored in .gitignore while preserving existing entries and avoiding duplicates; the CLI does not edit ignore files automatically. Required skill guidance must work from a clean installed skill directory without depending on repository-only relative resources. TASK-103 must make decision-critical instructions self-contained, use native CLI help for command discovery, and use canonical public documentation references for further reading; acceptance copies only the shipped skills/use-sorage directory into an otherwise empty directory outside the checkout and verifies every required reference from that layout without access to checkout files. Canonical public documentation links may provide optional further reading; decision-critical instructions must work with the copied skill and native CLI help without network access or another tool installation. Prior walkthroughs certify only their original frozen candidates, so the M8 policy requires AJ-26 against its own unchanged digest.

## 38. Shared content and agent communication channels, milestone M9

This section owns the M9 interface contract under SHR-001 to SHR-015 and CHN-001 to CHN-012 and accepted [ADR-0030](../architecture-decision-records/README.md#adr-0030-agent-communication-channels-and-shared-content-storage-in-m9) and [ADR-0033](../architecture-decision-records/README.md#adr-0033-channel-adoption-hardening-and-the-shared-v013-release). Implementation readiness is recorded only in [EPIC-016](../roadmap/README.md#epic-016-agent-communication-channels-and-shared-content-storage) and [EPIC-017](../roadmap/README.md#epic-017-channel-adoption-hardening-and-v013-release-readiness). The published v0.1.2 executable predates this contract; the intended v0.1.3 release carries it together with the EPIC-017 corrections of ADR-0033, and no Channel command or shared content behavior exists in v0.1.2.

### 38.1 Shared content store

One application-level content interface in `packages/core` serves Handoff Artifact bodies, Project Memo bodies, and Channel message bodies. Callers hand the interface accepted bytes or text and read complete content back; they never select or inspect the physical backend, and the interface enforces the XOR representation, byte size, SHA-256, and managed-key rules of SHR-001 to SHR-003.

The physical backing is the existing SQLite database and the existing Vault. Inline content lives in the database; file-backed content lives in the managed `content/<domain>/<owner-id>/<content-id>` subtree relative to the Vault root, where `<domain>` is exactly one of `memo` and `channel`, `<owner-id>` is the owning Memo or Channel UUID, and `<content-id>` is the immutable content-record UUID; every segment passes the existing managed-key segment validation, Handoff Artifact files keep their existing `artifacts/` subtree and identity-derived keys untouched, and no path is ever stored absolute (VLT-020, SHR-003). The Vault marker `schemaVersion` is unchanged by M9: the subtree is an ordinary managed layout extension like `artifacts/`, guarded by the same marker, and the `.gitattributes` extension of VLT-024 is re-asserted idempotently by the same surfaces that assert the existing lines today. The top-level `content/` directory is prepared idempotently by the backup run's writable setup before the exact Git change test of section 27, on every supported Vault including pre-M9 installations with no file-backed content; initialization and upgrade may prepare it too, read-only surfaces never create it, and no sentinel file is used (section 26).

The database keeps authoritative bodies in immutable content records: one table whose rows carry exactly one of inline content and a managed storage key, plus `size_bytes`, `sha256`, a `materialized` flag meaningful only for file-backed rows, and a creation timestamp; application validation and table-level CHECK constraints together enforce the XOR contract, nonempty storage keys, nonnegative sizes, and lowercase hexadecimal digests (SHR-004). A domain row references its current record; a superseding write creates a new record; a record is deleted only by the reference-aware cleanup of this section.

File-backed writes reuse the existing durability order and post-commit intent machinery: stream into `staging/` with a bounded buffer and mid-stream size enforcement, `fsync` the staged file, commit the domain change and its activation intent in one synchronous UnitOfWork transaction, activate into `content/`, `fsync` the parent directory, and clear the intent in a second transaction; the start-up drain converges interrupted activations, unmaterialized records read as `CONTENT_MATERIALIZING`, and missing or checksum-mismatched bytes read as `CONTENT_CORRUPTED` without synthesizing success (SHR-005). The existing `vault-move.lock` fence, the `vault_state` move fence, `sorage vault verify`, and `doctor` generalize to content records through the enumerated `content.checksums` check, and the garbage-collection sweep covers both `artifacts/` and `content/` while protecting any path matching a live record, a pending intent, or an unexpired retained-response reference (SHR-011).

Reference-aware cleanup is the only deleter of content records: a record is removable exactly when no current domain row references it and no unexpired idempotency receipt references it, and removal commits its `unlink` intent through the same machinery as a replace. Inline bodies never create files and are removed by the same reference rule alone (SHR-004, SHR-008).

Derived inline fetch materialization follows SHR-006 and section 11.3: `<home>/state/fetch-cache/<sha256>` inside the existing `state` tree, with its directory created owner-only and lazily on first use, the file written read-only and `fsync`ed before its path is returned, the same checksum always mapping to the same path so repeated fetches reuse it, and the existing `gc.graceHours` sweep deleting cache entries without touching any authoritative body. Living inside `state` keeps the existing home tree, preflight residue rules, and the `uninstall` state-tree removal of INIT-016 coherent without a new top-level directory. The cache is never a source of truth: a deleted cache file is recreated on the next fetch, and a corrupted cache file is replaced, never trusted.

### 38.2 Input bounds and classification

The routing threshold is the fixed normative constant of 65,536 UTF-8 bytes (from M15 under [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15), **new** text writes route inline at `<= 16,384` UTF-8 bytes = `16 KiB` while `<= 65,536` UTF-8 bytes stays the historical inline validity ceiling with zero repacking). From M15, `artifact.maxBytes` is an optional deprecated key ignored at runtime and upper byte-size rejections on streamed bodies are removed (SHR-002, SHR-012); pre-M15 builds enforced `artifact.maxBytes` mid-stream as the accepted-body ceiling.

Classification is by surface and decoding: Memo and Channel surfaces are text-only, decode input with a fatal UTF-8 decoder exactly as the Memo body-file rules of [the Memo contract](project-memos.md#8-cli-contract) do, and reject invalid UTF-8 rather than storing it as binary; the Handoff surface classifies by its MIME policy first, keeps a binary-classified body Vault-backed even when its bytes decode as valid UTF-8, and routes a text-classified body inline only when it both decodes fatally and fits the threshold (SHR-002).

Every transport bounds its input before and during read: CLI `--body-file` follows the Memo body-file rules of a regular readable file, pre- and mid-read size enforcement, and handle closure on every error; Channel bodies are served through the CLI and the Channel MCP tools under CHN-010, bounded by the same streaming `--body` and `--body-file` rules, and no Channel HTTP route exists to bound; Handoff and Memo lists expose bounded previews with their explicit truncation flag, while, from EPIC-018, the Channel `messages` listing is a complete-content listing bounded by `--limit` under CHN-006 and the amended SHR-012; complete Handoff and Memo bodies are readable through `fetch`, the content endpoint, and `memo show` (SHR-012).

Memo HTTP ingestion adds `multipart/form-data` support on the same `POST /api/v1/memos` and `PATCH /api/v1/memos/{memoId}` routes, content-type discriminated, while every existing `application/json` request and its 512-KiB encoded cap is preserved unchanged. A multipart request carries exactly one `meta` part, whose bytes are the closed existing operation object with the `body` field excluded, and at most one `body` part whose raw bytes are the complete body text. Create metadata keeps `projectId` and `title` with no expected version, and an absent `body` part means the existing empty body; PATCH metadata keeps a required `expectedRowVersion` and optional `projectId` and `title`, and a `title` or a `body` must be supplied. A duplicate `meta` part, a duplicate `body` part, an unknown part, a part carrying a filename, any file part, a `body` field inside `meta`, invalid UTF-8 in either part, malformed `meta` JSON, or an unsupported part content type returns `MEMO_INVALID_INPUT`/422. An absent part `Content-Type` is interpreted as UTF-8 JSON for `meta` and UTF-8 text for `body`; the explicit `application/json` and `text/plain` UTF-8 types are accepted for their parts. A byte-order mark and every accepted body byte are preserved, and there is no binary fallback for the Memo surface.

Multipart bounds are enforced before and during streaming: the `meta` part is at most 524,288 bytes, the aggregate multipart framing and part headers (and preamble) at most 65,536 bytes (each overflow returning `MEMO_TOO_LARGE`/413), and from M15 (`TASK-200`, [section 46.2](#462-http-streamed-vs-buffered-routes-and-error-code-delta-76---74)) the streamed `body` part and total raw stream have no upper byte cap (`partMaxBytes` and `totalRawBoundBytes` lifted; pre-M15 builds capped `body` at `artifact.maxBytes` and total raw request at `artifact.maxBytes + 589,824`). Parsing uses the bounded upload parsing and spooling primitives (`memo-multipart.ts` / `multipart-engine.ts`), while applying [the Memo routing contract](project-memos.md#9-http-and-error-contract) for domain handling and replay. Host allowlist checks and authentication precede ingestion, and parsing scratch is closed and cleaned on every exit. Both encodings normalize to the same existing operation identity, request hash, key scope, expiry, expected-version policy, and execute/replay-only policy; the multipart spelling and the mode are not request identity, so a retained exact request replays across encodings and a changed one conflicts. Replay-only never activates or persists content and never mutates domain, receipt, event, or expiry state; its temporary bounded parsing and spooling is not authoritative storage and is cleaned. Existing retained JSON requests still replay from their original keys, and the Memo state-action routes remain unchanged JSON.

A Memo mutation whose preparation state cannot be kept coherent with the authoritative database under the bounded attempt budget of [ADR-0032](../architecture-decision-records/README.md#adr-0032-memo-operational-coherence-errors-in-m9) is refused with `STORAGE_INSPECTION_UNAVAILABLE` (503/75) having made no commit in this invocation, and a Memo list page that cannot be assembled coherently fails whole with the same code; each refusal settles only the current invocation, never an earlier unknown outcome, and a retry keeps the original mode and inputs and the original key when one was present. [The Memo contract](project-memos.md#9-http-and-error-contract) owns the per-surface recovery guidance, and neither refusal changes request identity or the replay rules of this section.

### 38.3 Channel model (rebuilt under ADR-0034)

A Channel is an installation-scoped record with a UUID, a globally unique name, lifecycle state exactly `open` or `closed`, an optional bounded title, and timestamps. The name is a bounded single line of 1 to 64 Unicode scalar values and at most 256 UTF-8 bytes without control characters, unique under exact case-sensitive comparison; a Channel is addressed by its name, its UUID is also accepted, and a UUID-shaped name is refused with `CHN_INVALID_INPUT`. The title is either null at creation or a trimmed single line of 1 to 200 Unicode scalar values and at most 800 UTF-8 bytes without control characters. Creation is explicit; there is no inference from the working directory, no ecosystem-tool integration, and no Project requirement, because an orchestration invocation may run from any directory (CHN-001, CHN-002, CHN-008).

Participants are registrations on one Channel: a bounded nonempty handle under the same rule as a name, unique within the Channel under exact case-sensitive comparison, the role `main`, `worker`, or `judge`, and timestamps. Exactly one `main` participant exists, registered at creation from the `--main` handle defaulting to `main`; later registrations under `worker` and `judge` are available on an open Channel and refused with `CHN_CLOSED` after close; a repeat `add` of the same handle and role returns the participant idempotently, a different role for a registered handle is refused with `CHN_INVALID_INPUT`, and `add` of a previously removed handle re-registers it — clearing `removedAt` and recording a new `addedAt` — so `remove` is reversible; `remove` is idempotent and available in any Channel state; a removed handle cannot post and returns `CHN_PARTICIPANT_NOT_FOUND` (CHN-003). There are no participant UUIDs, role assertions, deactivation states, assignments, or native provenance fields.

A message carries its Channel, an active registered sender handle, exactly one of the kinds `report`, `question`, or `relay_request`, a nonempty text-only body stored through the shared content interface, an optional `--ref` verbatim untrusted reference, `--to` required for `relay_request` and forbidden otherwise, and a per-Channel sequence number assigned inside the posting transaction. The body is nonempty after trimming and follows the exact-bytes text rules of the Memo body with no `artifact.maxBytes` upper ceiling from M15 (routing new text `> 16,384` B to Vault-backed content); the `--ref` reference is a trimmed single line without control characters, recorded verbatim as untrusted data (from M15 under [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15), its `200`-scalar / `800`-byte cap is removed). A `relay_request` names a target handle of its Channel that must be an active registered participant; the body remains the original sender's data, main decides whether and how to relay, and a relayed instruction is main's own operative text delivered through the consumer's direct instruction surface, never a Sorage-dispatched instruction (CHN-004). Workers and judges post upstream only; a post whose `--from` is the main handle is refused with `CHN_INVALID_INPUT` naming the upstream-only rule, and main never posts (CHN-003, ADR-0030).

Handling is separate from reading: every message starts unhandled; the User `ack` operation records the handling decision and time with an optional note (from M15 under [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15), the `8,000`-byte upper cap is removed while verbatim `isWellFormed()` string validation including empty `""` remains), and is available on a closed Channel; `ack` is all-or-nothing — when any sequence number is unknown, nothing commits and `CHN_MESSAGE_NOT_FOUND` names them — already-handled messages are reported as `alreadyHandled` rather than errors, and a repeat `ack` of handled messages commits nothing and appends no event; the first handling decision is immutable (CHN-006). Closure is an idempotent terminal operation that records the closing provenance and freezes posting while reads and acks remain available (CHN-008). Channel mutations record the User actor as the Memo domain does, with the acting participant handle in event metadata, and no Channel command resolves a working-directory Project for any operation, reads included (CHN-013). A post retry is safe by content under section 38.6.

### 38.4 Channel CLI catalog (rebuilt under ADR-0034)

All commands use the existing global options, JSON envelope, help and completion conventions, and exit-code categories of sections 13 to 16. Channels are addressed by name or UUID, participants by handle, and messages by per-Channel sequence number; there is no `--as-participant`, no version comparison, and no working-directory Project resolution (section 13.11, CHN-002, CHN-013). Read-only Channel commands reject mutation-only options as usage errors.

| Command | Contract |
|---|---|
| `sorage channel create <name> [--title <t>] [--main <handle=main>]` | Create an open Channel with its single `main` participant; the same name and main handle returns the existing open Channel with `existing: true`; a name whose Channel is closed returns `CHN_CLOSED`; a different main handle on an existing name returns `CHN_INVALID_INPUT` |
| `sorage channel add <channel> <handle> --role worker\|judge` | Register a participant on an open Channel; the same handle and role returns the participant idempotently, a different role for a registered handle returns `CHN_INVALID_INPUT`, and a removed handle is re-registered; a closed Channel returns `CHN_CLOSED` |
| `sorage channel remove <channel> <handle>` | Remove a participant idempotently in any Channel state; the handle cannot post until re-added |
| `sorage channel post <channel> --from <handle> --kind report\|question\|relay_request [--to <handle>] [--ref <text>] (--body <t> \| --body-file <p>)` | Post one attributed message through the shared content interface; `--to` is required for `relay_request` and forbidden otherwise and must name an active registered participant; the duplicate rule of section 38.6 applies; a file-backed body follows the streaming and exact-bytes rules of section 38.2 |
| `sorage channel messages <channel> [--all] [--after <seq>] [--from <h>] [--kind <k>] [--limit <n>]` | Complete-content listing of unhandled messages oldest first — all messages with `--all` — with the filters and paging below; no mutation |
| `sorage channel messages <channel> --wait [--timeout <s=60>] [--interval <s=2>]` | The wait of section 38.5; combines with the filters and `--after` |
| `sorage channel ack <channel> <seq>... [--note <t>]` | Record the User handling decision for the named messages; all-or-nothing on unknown sequence numbers and `alreadyHandled` for handled ones; available on a closed Channel |
| `sorage channel close <channel>` | Idempotent terminal close; freezes posting, keeps reads and acks |
| `sorage channel list [--state open\|closed\|all]` | List Channels with both identifiers; default `all` |
| `sorage channel show <channel>` | Show one Channel with its complete participant roster and counts; no message bodies |

Unknown Channel names or UUIDs return `CHN_NOT_FOUND`; an unknown sequence number returns `CHN_MESSAGE_NOT_FOUND`; an unknown or removed handle returns `CHN_PARTICIPANT_NOT_FOUND` for posting, `--to` and the `--from` filter, validated once at invocation and failing immediately, with and without `--wait`; field, Unicode, kind, bound, UUID-shaped-name, different-main-handle and main-handle-post violations return `CHN_INVALID_INPUT`; a bound violation returns `CHN_TOO_LARGE`; `--kind` accepts only the three kinds and anything else is a parser usage error (sections 15 and 16).

Every operation returns a closed JSON object in the existing envelope. `channel create` returns `{channel: ChannelView, existing: boolean}`; `add` and `remove` return `{participant: ParticipantView}`; `post` returns `{message: MessageView, duplicate: boolean}`; `messages` returns `{items: MessageView[]}`; `ack` returns `{handled: number[], alreadyHandled: number[], note: string | null}`; `close` returns `{channel: ChannelView}`; `list` returns `{items: ChannelSummary[]}` making no total-count promise; `show` returns `{channel: ChannelView}`.

A `ChannelView` is `{id, name, title, state, main, participantCount, messageCount, unhandledCount, participants, createdAt, closedAt}`, where `participants` is the complete current roster; a `ChannelSummary` is `{id, name, title, state, main, createdAt, closedAt}`; a `ParticipantView` is `{handle, role, addedAt, removedAt}`. A `MessageView` is `{seq, kind, from, to, ref, body, bodyPath, bodyPending, handled, handledAt, handleNote, createdAt}`, with the vocabulary unified on `handled`: `to` is null except for a `relay_request`, `ref` is null when absent, and the body fields are pinned per storage state — an inline body carries `body: string`, `bodyPath: null`, `bodyPending: false`; a materialized file-backed body carries `body: string` read from the Vault, `bodyPath: string` to the immutable Vault file, `bodyPending: false`; an unmaterialized file-backed body carries `body: null`, `bodyPath: null`, `bodyPending: true`, meaning the message is committed and needs no resubmission. All named fields are present, including explicit null; event metadata and logs never carry message bodies (CHN-011).

The `channel messages` listing defaults to unhandled messages, oldest first, page size `ui.defaultPageSize`, and the existing validated list upper bound for `--limit`; `--after <seq>` restricts results to later messages and, with `--limit`, pages on the natural sequence key; there is no cursor. A committed post or ack is never reported as a plain failure, and any failure after the commit follows SHR-015's physical-completion rule, returning the committed outcome with the failure disclosed as a warning (CHN-012).

### 38.5 Channel waiting (rebuilt under ADR-0034)

The Channel wait accounts for messages that are already unhandled: it returns immediately when at least one unhandled message matches its filter at invocation, and otherwise polls SQLite every `--interval` seconds, default `2`, until a matching message appears or `--timeout` seconds, default `60`, elapse (CHN-007). On immediate return or arrival it returns the matching messages under the same `--limit`, ordering and body contract as the ordinary listing; on timeout it exits 0 with an empty list and `meta.timedOut: true` under the shared wait flag of section 14 and CLI-020. The wait keeps polling across retried read-side `STORAGE_INSPECTION_UNAVAILABLE` failures until a deadline measured from invocation; a failure that persists at the deadline is reported as that typed error with exit 75 and no `meta.timedOut`, while an ordinary empty timeout keeps exit 0 with `meta.timedOut: true`, and no retry count is reported. Read-side `CONTENT_MATERIALIZING` does not arise on this zero-write listing: an unactivated file-backed body is reported in place with `bodyPending: true`. The wait never marks, handles, acknowledges, or otherwise mutates messages or any domain record, and it is zero-write under RDR-001 (sections 17 and 22 of the required specification). An `--interval` below one second is a usage error, mirroring the existing numeric-option rules; the Handoff `inbox --wait` of section 13 keeps its own contract unchanged.

### 38.6 Post retry by content (rebuilt under ADR-0034)

A post retry is safe by content instead of idempotency material (CHN-005): inside the posting transaction and before the closed and removed checks, an unhandled message with the same Channel, sender, kind, `--to`, `--ref` and body digest is returned with `duplicate: true` and no new message is created — so a retry after `close` still reports the duplicate, because the closed check runs after the duplicate check — while an identical post after the original was handled creates a new message, because the retry protection covers exactly the unhandled window an agent retries within. There are no receipts, keys, replay-only modes or retained idempotency material for Channel posts; the posting transaction is the retry boundary.

### 38.7 Migration, backup, and supported inventory

The ordered known-schema inventory is one shared knowledge source in `packages/core`, consumed by the migrator, preflight, send replay inspection, and restore; its maximum before M9 is version 7, version 8 is the TASK-106 additive infrastructure migration, and each domain migration takes the next unused version at its owning Task. Per-surface legacy prefix eligibility is explicit: send replay-only reads complete known receipt histories from version 4 through its build's known maximum exactly as section 37.1 enumerates, Memo surfaces read only histories that contain the Memo domain from their version on, and Channel surfaces exist only after the Channel migration of TASK-109.

TASK-106's version 8 is additive and rebuilds no domain table, so every existing transport keeps working at that commit. The Handoff adoption migration of TASK-107 rebuilds the `artifacts`/`handoffs` reference cycle together with the incoming dependents `review_notes`, `deletion_requests`, and `events`; the Memo adoption migration of TASK-108 rebuilds `project_memos` together with `events`, which references both domains. Every original ledger ID and association, the Memo event trigger, the append-only triggers, and every unique and partial index are preserved and recreated. `pending_fs_ops` declares no foreign key and is a logical dependent: its rows and legacy `artifact_id` semantics are preserved and generalized explicitly rather than rebuilt. `idempotency_keys` is outside every rebuild component and keeps its rows and legacy interpretations verbatim, so existing retained send responses keep their exact original string metadata and request identity through upgrade without requiring current or old Artifact rows or files, and old file bodies are not retained solely for metadata replay.

A domain rebuild follows the official SQLite generalized `ALTER TABLE` procedure (<https://www.sqlite.org/lang_altertable.html#otheralter>), whose documented steps and whose note that `DROP TABLE` performs implicit `DELETE FROM` under foreign-key enforcement (<https://www.sqlite.org/foreignkeys.html#fk_schemacommands>) are the design rationale, not an unproven defer-only drop recipe. The migration owns a dedicated, non-operational connection with foreign-key enforcement normally on. For a rebuild it verifies the expected setting, sets `PRAGMA foreign_keys=OFF` outside any transaction and verifies it on that connection only, and no operational work may use this connection while enforcement is disabled. It then acquires one `BEGIN IMMEDIATE` transaction under the resolved NFR-009 serialization, creates the replacement tables referencing the final canonical names, copies or backfills the immutable content records and every affected row without threshold repacking, drops the complete affected old component in a documented order that accounts for the cycle, renames the replacements, recreates every index and trigger, verifies row counts and original associations, and requires an empty `PRAGMA foreign_key_check` before commit; any pre-commit failure rolls back the entire migration transaction and history. After commit or rollback it restores `PRAGMA foreign_keys=ON` outside the transaction and verifies it before handing out an operational connection; restoration is mandatory on every exit, and a connection whose restoration cannot be verified is closed and refused for operational use. A restoration failure after commit is reported accurately as a committed migration plus an unusable connection, never falsely as a rollback; a later fresh connection with verified enforcement may inspect the committed history. No global process setting is toggled, no operational connection has constraints disabled, `writable_schema` is never used, and other connections keep their normal enforcement while `BEGIN IMMEDIATE` serializes concurrent writers. Exact DDL and real production-graph, crash, and concurrency fixtures belong to TASK-106 for infrastructure and TASK-107/TASK-108 for domain adoption; TASK-105 establishes this feasible recipe, not completed runtime proof. Filesystem I/O stays outside the UnitOfWork, outstanding intents stay safe through upgrade, and the unchanged Vault marker and idempotent `.gitattributes` assertions happen outside the SQL transaction.

A database whose applied maximum migration exceeds the build's known maximum fails closed with `STORAGE_SCHEMA_UNSUPPORTED` before operational work; offline `version` and `help` never open the database, preflight keeps reporting a readable newer schema as `unsupported` without mutation, and replay inspection keeps its non-migrating read paths. Old executables are not assumed to reject an upgraded home: the supported rollback is a preserved, verified pre-upgrade backup restored with its matching executable into a fresh home, mixed-version operation is prevented operationally by stopping old writers, the daemon, and scheduled backup before upgrading, and historical bodies are never repacked to satisfy the new routing threshold (SHR-009).

From EPIC-019 migration 12 and global format 4 append the reporting/comment generation under section 40.5; the format-3 description below remains that immutable historical generation. The supported inventory is per build, not a universal claim about old executables: each executable reads exactly its own known-schema inventory, so the published v0.1.2 generation reads through version 7, pre-Memo builds read only their own earlier ranges, and each M9 build reads versions 1 through 7 plus every M9 migration delivered at its Task. For snapshots, TASK-106's schema-8 build turns the writer to format 3 and its verify, dry-run, and restore accept formats 1 and 2 plus the format-3 representations that exist at that schema: existing Vault-backed Handoff Artifacts, inline Memos exported from the legacy representation and translated back to it on restore, `counts.channels` of zero, and an empty `contentDigests`. TASK-107 adds inline Artifact bodies, TASK-108 adds Vault-backed Memo bodies and their content files, and TASK-109 adds Channel records; each build accepts exactly the format-3 representations it can faithfully import at its own schema and rejects a valid later-generation inline Artifact, Vault-backed Memo body, or nonempty Channel structure before import with `VAULT_SCHEMA_UNSUPPORTED` (HTTP 409, CLI 78) rather than as corruption, partial restore, fallback, or silent omission. There are no per-domain snapshot format versions. Backup includes the `content` pathspec from TASK-106, carries file-backed shared content as snapshot content files digested in `contentDigests`, includes Channel runtime records per CHN-009, excludes operational receipts from restore as sections 26 and 32 state, and discloses large-content Git-history growth through the existing `gitBackup.largeArtifactWarningBytes` warning extended to shared content (SHR-010, SHR-011, CHN-009).

From EPIC-018, the version-11 Channel migration is replaced in place under the name `channels-v2` by TASK-123 before first publication (SHR-009, [ADR-0034](../architecture-decision-records/README.md#adr-0034-sorage-mcp-adapter-zero-write-reads-and-the-channel-rebuild)): the slot holds the rebuilt `channels`, `channel_participants`, and `channel_messages` tables, a development home holding `11 / channels-v1` is refused through the existing migration-name check with `STORAGE_INTEGRITY_ERROR` rather than migrated or given a special detector, and no published release or real home carries either form. The supported-inventory rule of this section is otherwise unchanged, and the v0.1.2-to-candidate upgrade path is unaffected because published v0.1.2 stops at version 7. From M11 (`TASK-152`), migration `17 / m11-secondary-indexes-v1` appends 12 secondary, foreign-key and sort indexes with no table rebuild and no backup-format bump (global format 5 remains unchanged), and `"exchange"` joins the shared `SchemaSurface` inventory at floor `16` (`16 / exchange-notices`); see [section 42](#42-m11-hardening-schema-v17-and-contract-classification).

### 38.8 Public contract classification and format-3 serialization

The M9 public diffs classify as follows, and each owning Contract Task re-verifies its own slice against implemented snapshots. Additive and non-breaking: every `sorage channel ...` command; the new symbolic codes and their section 15/16 rows; the `content` Git pathspec and `.gitattributes` line; the `content.checksums` doctor id; the shared `meta.timedOut` generalization, which adds no field to any existing response; preflight's known-history growth; the raised Memo body bound, where previously rejected larger inputs are now accepted and every old input and output keeps its semantics; cross-backend literal Memo search with unchanged match semantics; multipart Memo acceptance on the existing routes, where every existing JSON request and response is unchanged; and receipt references for Vault-backed originals, whose replayed DTOs are byte-identical to the originals they retain.

Breaking, adopted deliberately: `storageKey` is always present in the affected Handoff response DTOs and carries JSON `null` for inline text Artifacts where it previously always carried a string. This is a breaking data-DTO revision for existing string-only consumers even though only new records can carry null; TASK-107 owns the consumer, parser, and golden migration for every affected surface — the `send` and fan-out creation responses, the detail read of `sorage get`, the `fetch` result, the `revise` result, the `inbox` and `outbox` JSON listings through `HandoffView.currentArtifact`, their HTTP detail and list equivalents including `GET /api/v1/handoffs`, the consuming Web detail and list views, and the snapshot-facing parsers — and the old field type is not claimed preserved. Accepted ADR-0030 records the envelope decision: the existing response envelope, `PROTOCOL_VERSION` 1, and the `/api/v1` routing prefix are kept, because NFR-003 requires versioned, contract-tested public contracts but specifies no mandatory envelope or API-prefix bump per data-field change; SOT 0.10 and the accepted ADR adopt this breaking data-DTO revision together with the mandatory TASK-107 migration and disclosure, without waiving or hiding NFR-003 or the breaking classification.

Operationally breaking for older readers, disclosed as the upgrade boundary rather than silently broken: snapshot writing moves to format 3 at TASK-106, so a pre-M9 executable cannot read a post-M9 backup and restore refuses it closed with `VAULT_SCHEMA_UNSUPPORTED` (HTTP 409, CLI 78); and the database schema upgrade through the M9 migrations is readable only by builds whose known-schema inventory contains it. The resolved NFR-009 migration serialization changes the documented operating guarantee from the legacy file-lock wording to the transactional runner: it changes no wire surface, and it is classified here with its upgrade guidance — stop old writers, keep a verified pre-upgrade backup, and roll back only with the matching executable into a fresh home — rather than being called neither breaking nor changed. Every classification above is per change; no blanket non-breaking claim is made from physical-storage arguments.

Format 3 keeps the determinism, purity, redaction, and canonical-JSON conventions of sections 26 and 27; the Memo digest contract of [section 11.1](../specs/project-memos.md#111-canonical-bytes-digest-and-path-identity) is unchanged, while the Memo shard's format-2 `body` string field becomes the `bodyContent` union below as a reviewed generation change that format-2 readers never see. Every field named below is always present in its record with the stated type; null is written explicitly where the type allows it, no field is omitted, no extra field is accepted, and arrays use the stated deterministic order. The manifest and JSON metadata shards use sorted keys, two-space indentation, LF formatting, and exactly one final LF, with canonical bytes digested as the Memo contract specifies; event metadata uses the existing compact JSONL contract. Files under `snapshots/content/` are raw accepted body bytes, never JSON-serialized or newline-normalized: preserve BOM, CRLF, and the presence or absence of a final newline exactly, compute their digest over those original bytes, and protect them with the section 6 Git-attribute exception.

```ts
type Format3Manifest = {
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
};

type BodyContent =
  | { inline: string }
  | { contentPath: string; sizeBytes: number; sha256: string };

type ChannelShard = {
  id: string;
  name: string;
  title: string | null;
  state: "open" | "closed";
  main: string;
  createdAt: string;
  closedAt: string | null;
  participants: ParticipantRecord[];
  messages: MessageRecord[];
};

type ParticipantRecord = {
  handle: string;
  role: "main" | "worker" | "judge";
  addedAt: string;
  removedAt: string | null;
};

type MessageRecord = {
  seq: number;
  senderHandle: string;
  kind: "report" | "question" | "relay_request";
  toHandle: string | null;
  ref: string | null;
  bodyContent: BodyContent;
  handled: boolean;
  handledAt: string | null;        // null exactly while unhandled
  handleNote: string | null;       // null while unhandled or when no note was supplied
  createdAt: string;
};
```

`counts` values are nonnegative safe integers; `memoDigests` keys are `snapshots/`-relative canonical Memo shard paths and `contentDigests` keys are `snapshots/`-relative canonical content-file paths, both mapping to exactly 64 lowercase hexadecimal characters, with zero written as `0` and empty maps as `{}`, never omitted. The `counts.channels` count validates the Channel shard family only and the `contentDigests` map validates only the exported content files and the file-body references selected for export, each with its own size and hash check; bodies retained only by unexpired receipts are excluded from current-state export, restore never reconstructs receipts, and the map's exact key set, the actual regular content files, and every selected file-body reference must agree before import.

`BodyContent` is closed: the inline form has exactly the key `inline` carrying the exact body text, the file-backed form has exactly the keys `contentPath`, `sizeBytes`, and `sha256` with `contentPath` naming a `contentDigests` key, a nonnegative safe integer size, and a lowercase hexadecimal digest, and no other key appears in either form. The rebuilt Channel shard keeps every field always present with the stated type, explicit null where allowed, and no extra key accepted: `closedAt` is null exactly while `state` is `open`; `toHandle` is null exactly for a kind other than `relay_request`; `ref` is null exactly when no reference was supplied; `removedAt` is set by `channel remove` and null while the handle is registered, and a later re-add clears it and refreshes `addedAt`; `handledAt` is null exactly while the message is unhandled, and `handleNote` is null while the message is unhandled or when no note was supplied. `participants` sorts by handle under exact code-point comparison and `messages` by `seq` ascending; the User-actor provenance of every Channel mutation lives in the exported event ledger under section 38.9, so the shard carries no separate provenance fields; and a current-state export refuses an unmaterialized file-backed current body with `CONTENT_MATERIALIZING` before any shard is written, exactly as it does for Handoff and Memo bodies. A Channel shard lives at `snapshots/channels/<xx>/<channel-id>.json` with `<xx>` the first two hexadecimal characters of its UUID. Participant handles, `--ref` references, and message bodies are verbatim untrusted text to which path redaction does not apply, disclosed with the same free-text limitation as Memo bodies. A format-3 Memo shard keeps every Memo field of [the Memo snapshot contract](../specs/project-memos.md#11-backup-restore-upgrade-and-rollback) with the format-2 `body` string replaced by `bodyContent: BodyContent`. A format-3 Handoff shard keeps every existing Handoff, Review Note, and Deletion Request field, and its Artifact record adds `inlineBody: string | null` as the explicit containing field for an inline Artifact's authoritative text beside the existing fields, with `storageKey` becoming `string | null`, null exactly for an inline Artifact, so exactly one of `storageKey` and `inlineBody` is non-null and a file-backed Artifact's bytes keep arriving through the committed `artifacts/` tree outside `contentDigests`; every existing Artifact field is kept, and Review Note and Deletion Request data remain within their Handoff shards. Shard paths, digest computation, duplicate-key rejection, and symlink rules reuse the Memo contract of [canonical bytes and digests](project-memos.md#111-canonical-bytes-digest-and-path-identity) verbatim.

A format-3 Artifact record's `id` and its Handoff's `currentArtifactId` accept a canonical UUID or exactly the legacy form `a[0-9a-f]{8}` defined in [architecture section 3.4](../architecture/README.md#34-artifact). Other UUID-typed fields remain strict UUIDs, and text fields retain their existing text rules. This exception changes neither the closed record shapes nor Artifact/Handoff/reference and managed-key identity checks, byte sizes, or hashes. Existing IDs, references, keys, receipts and pending intents MUST NOT be rewritten to fit the new UUID producer; [ADR-0031](../architecture-decision-records/README.md#adr-0031-legacy-short-artifact-identifiers-and-format-3-acceptance) records the compatibility and migration impact.

### 38.9 M9 event snapshot inventory

The exact M9 event catalog and closed metadata are owned by [security section 10.1](security-reliability.md#101-m9-event-metadata), applying SEC-012 and BKP-023. Format 3 keeps exactly the format-2 event fields: `id`, `handoffId`, `memoId`, `eventType`, `actorKind`, `actorId`, `rowVersion`, `metadata`, and `createdAt`. Existing identifier, ActorRef, timestamp, canonical compact-JSONL, `(createdAt, id)` sorting, and structured-path redaction rules remain. The selected event type determines its metadata contract; Channel/common events use null Handoff/Memo associations and add no top-level Channel field.

Formats 1 and 2 retain their pre-M9 event-family allowlists and validation, independently of later growth in the runtime `EventType` union. TASK-106 implements the common physical-content family and its metadata validator in format 3 alongside the complete existing ledger. A snapshot with zero Channels, an empty content map, and only historical common-content IDs remains valid; no such event forces a live owner/content lookup or a content-file export. TASK-107 preserves Artifact-family behavior; TASK-108 and TASK-109 use the common machinery for their file content.

Before TASK-109, a recognized Channel domain event name in format 3 is an unsupported later representation and fails before import with `VAULT_SCHEMA_UNSUPPORTED` (HTTP 409, CLI 78), including ledger-only Channel-bearing input. It is never fed first to an older closed parser as unknown-event corruption, omitted, or partially restored. Malformed records of a supported family remain integrity failures. TASK-109 adds the Channel domain family, association/history validation, and import without changing the row shape or format number. No Channel event read command, association column, or TASK-106 Channel-table dependency is introduced.

From EPIC-018, the Channel event family is the six User-actor types of [security section 10.1](security-reliability.md#101-m9-event-metadata) — `CHANNEL_CREATED`, `CHANNEL_PARTICIPANT_ADDED`, `CHANNEL_PARTICIPANT_REMOVED`, `CHANNEL_MESSAGE_POSTED`, `CHANNEL_MESSAGE_ACKED`, and `CHANNEL_CLOSED` — with null Handoff and Memo associations, `actorKind` exactly `user`, the acting participant handle in closed metadata, no message-body bytes in metadata, and no event on idempotent repeats or duplicate posts. Format-3 export and restore validate each `CHANNEL_*` row referentially against its own Channel shard: `channelId` matches the shard `id`, a `CHANNEL_PARTICIPANT_*` handle exists in `participants`, and a `CHANNEL_MESSAGE_*` `seq` exists in `messages`. A snapshot carrying a Channel event name outside this closed family fails the event-allowlist validation with `VAULT_INTEGRITY_ERROR`, never as corruption of another family; TASK-123 replaces the security 10.1 Channel rows together with the emitting code.

### 38.10 EPIC-017 public contract classification

This subsection owns the planned classification of every public change EPIC-017's Tasks will make, adopted with ADR-0033. Each row states exactly one compatibility class, `breaking` or `non-breaking`, and one kind from a fixed vocabulary — defect correction, availability correction, unreleased-contract revision, additive field, guidance, conditional retry policy — plus the consumer and migration impact. Each owning Contract Task re-verifies its slice against its implemented goldens and records its observed snapshot-diff classification and migration impact in a `### TASK-11N contract record` subsection of the EPIC-017 roadmap section at its completion, and TASK-116 re-verifies the table whole.

| Change (owning Task) | Class | Kind | Consumer and migration impact |
|---|---|---|---|
| Contention envelope replacing untyped exit-2 and `INTERNAL_ERROR` exit-1 failures with `STORAGE_INSPECTION_UNAVAILABLE` 503/75 on published Handoff and Project surfaces (TASK-112) | non-breaking | defect correction | The old outputs already violated section 16's exit-2 meaning and ADR-0032's prohibition of `INTERNAL_ERROR` for expected refusals; genuine usage errors keep exit 2; consumers that keyed on the undocumented behavior must read the envelope's code; no published consumer is known to key on these failures |
| The same classification on Channel surfaces (TASK-112) | non-breaking | unreleased-contract revision | No published Channel consumer exists because v0.1.2 predates M9; Channel goldens update under review |
| Post-commit corrections for Handoff `send`, `revise`, `delete approve`, and every marker refresh: committed outcome plus warning instead of `INTERNAL_ERROR` or exit 2 (TASK-112) | non-breaking | defect correction | Committed outcomes stop being misreported as failures; exit-keyed callers see exit 0 where they saw 1 or 2 for that failure class; no DTO shape changes; release-note entry |
| Project adapter result reads moved inside the committing transaction for `add`, `rename`, `archive`, `unarchive` (TASK-112) | non-breaking | defect correction | A committed mutation can no longer be reported as an error or a spurious slug conflict; an in-transaction read failure rolls the change and its events back and returns that failure with nothing committed — it never becomes a success; no DTO shape changes |
| HTTP effect of the same shared-core corrections: for a committed `send`, `revise`, or deletion approval, a client that received `500 INTERNAL_ERROR` now receives the operation's normal success response; for the Project mutations, a client that received `500` or a spurious conflict now receives either the normal success or an honest rolled-back failure with nothing committed (TASK-112) | non-breaking | defect correction | No route, DTO, status-code inventory, or Web screen changes; the 500 and the spurious conflict were never documented success contracts; warning logged server-side |
| HTTP effect of the shared-adapter classification: expected write-lock contention on the daemon's Handoff and Project routes returns `503 STORAGE_INSPECTION_UNAVAILABLE` instead of today's `500 INTERNAL_ERROR`, having committed none of the requested domain changes (TASK-112) | non-breaking | defect correction | The daemon builds its Handoff and Project ports from the same adapter factories with an already-open database, so it inherits the classification; no route, DTO, status-code inventory, or Web screen changes, and Memo with the other excluded families keep their contracts; TASK-112 verifies this on at least one daemon Handoff or Project write route with the database already open and the write lock held, observing the documented 503 refusal, no committed domain change, and unchanged post-commit success-and-warning handling |
| `contentActivating` on `channel submit` and `bodyPreviewUnavailable` on `channel handle` (TASK-113) | non-breaking | additive field | The closed result objects of this section gain always-present fields; those closed result objects are unreleased M9 contracts, so every consumer of these DTOs is an M9-candidate consumer only; goldens update |
| Wait continuation and the three deadline outcomes, Channel and Handoff (TASK-113) | non-breaking | availability correction | A wait that previously failed now continues; the persistent-failure case is a new typed outcome, never a silent timeout |
| Channel per-surface recovery text overrides (TASK-112 contention text; TASK-113 the rest; TASK-117 the `channel create` `IDEMPOTENCY_CONFLICT` and `STORAGE_SCHEMA_UNSUPPORTED`; the Epic integration correction of the keyless coherence-exhaustion and binding-change recovery) | non-breaking | guidance | Recovery strings change on Channel, Handoff, and Project surfaces; the envelope shape is unchanged and the create recovery value changes; details stay `{}` for the create conflict; the schema recovery names the Channel command and input and, for a keyed create or submit, the key; catalogue defaults, the section 15 and 16 rows, the pinned count of 73, and `error-renderings.json` are unchanged; `channels.json` gains the reviewed `create-conflict` case |
| Vault-open refusal guidance and doctor recovery correction (TASK-118) | non-breaking | defect correction | Existing typed `VAULT_INTEGRITY_ERROR`/73 refusals keep their code, exit and details while message and recovery change; the V2 listing failure changes from today's `INTERNAL_ERROR`/1 through the drain (details `{ cause }`) or an untyped failure to `VAULT_INTEGRITY_ERROR`/73 with `{ vaultPath }`; the error-code catalogue, its code-to-HTTP and code-to-exit mapping, DTO shapes, and doctor check ids, severities and count are unchanged. Every Vault-open state carries the section 6.1 recovery; a valid marker in an execute-only directory still opens. The section 15 meaning is narrowed so the catalogue default no longer associates a missing marker with `vault verify`; the event-metadata invariant and the backup-source marker read/parse path keep that default and are not relabeled. The observable output changes are the `openVault` messages and recoveries, the V2 mapping, and doctor's changed messages and recoveries: `vault.marker`, the checksum checks, `home.permissions` and `vault.gitattributes` change in the versioned doctor JSON contract (`docs/specs/interfaces-and-operations.md`), `home.permissions` uses direct permission repair, the `vault.writable` and `platform.tcc` recoveries follow the Vault-open state while `vault.writable` keeps its diagnostic message, `vault.gitattributes` backfills only a missing file, reasserts a missing `.gitattributes` line with `sorage init --reconfigure --non-interactive`, names a manual `.gitignore` edit for a missing `staging/` entry, and repairs an unreadable or unsafe policy path in place; `config.schema` gains an unreadable-file message, a not-a-regular-file message, and the matching access and path repairs, configuration-null branches carry the configuration-repair recovery for a readable file, the owner-only access repair when the file or its home cannot be read, or the configuration-path repair when the path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop (a live symlink to a regular file is followed), and `sorage init` refuses before initialization with `CONFIG_INVALID`/78 and the access or path repair when an existing configuration cannot be read, its home cannot be traversed, or the path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop, leaving the configuration, identity and Vault unchanged; operational Channel, Handoff and Project commands keep `CONFIG_INVALID`/78 for a present configuration they cannot read, adding the owner-only access repair at the site — or the configuration-path repair when the path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop — while a readable but malformed file keeps the catalogue recovery and the details stay unchanged; the probe-detected path fault and inspection failure use the new messages `the configuration at <path> cannot be read: the configuration path is not a regular file` and `...: the configuration path cannot be inspected`, while the read-failure and malformed messages stay unchanged; a live symlink to a regular configuration is followed on every surface as before TASK-118, and only a confirmed `lstat` `ENOENT` is absence for the operational read, doctor and `init` alike; a Vault-dependent check that cannot establish its result because the Vault cannot open carries that refusal's recovery. The plain `init` human hint warns instead of suggesting reconfiguration for a missing or unopenable Vault. Migration impact: none — no database-schema, snapshot-format, Vault-layout, receipt, event or configuration change. `error-renderings.json` and the section 15 recovery cell are unchanged; a new Vault-open guidance golden pins the states. |
| `handledByKind` added to the already-handled refusal details on both paths, with `handledAt` and `handledByParticipantId` on the version-1 path (TASK-113) | non-breaking | additive field | Error details gain one field on two Channel refusals; no published consumer |
| Immediate filter not-found (TASK-113) | non-breaking | defect correction | A wait that previously timed out now fails fast with already-specified codes |
| `CONFIG_INVALID` meaning extension to unreadable configuration (TASK-111 design, TASK-112 behavior) | non-breaking | defect correction | Same code and exit; honest meaning; recorded in ADR-0033's acceptance |
| Shipped skill and public/operations guidance rewrite (TASK-115) | non-breaking | guidance | Skill resource tests; no CLI or DTO effect |
| Bounded backoff with jitter, only if qualification shows retry exhaustion (TASK-114) | non-breaking | conditional retry policy | Behavior-preserving retry timing; reviewed as its own change |
| Write-protected-installation corrections: the typed `STORAGE_INSPECTION_UNAVAILABLE` refusal with the restore-write-access recovery replacing `INTERNAL_ERROR` exit 1 on Channel commands and the untyped usage-error exit 2 on Handoff and Project commands, the daemon's shared Handoff and Project routes answering 503 instead of 500 there, `preflight` reporting its true verdict instead of `unverifiable`, both replay-only inspections returning their normal replay results instead of the inspection refusal, and daemon start admission classifying the installation's real state (TASK-119) | non-breaking | defect correction | Catalogue and mapping invariance: no section 15 or 16 row is added or removed, the pinned count is unchanged, and the code, HTTP and exit mapping of every code is unchanged, while the `STORAGE_INSPECTION_UNAVAILABLE` meaning text changes with the write-protected clarification, so consumers need no migration; the replaced outputs already violated section 16's exit-2 and exit-1 meanings or the M8 inspection boundary, no published consumer is known to key on them, and the Channel surface and both replay-only modes are unreleased contracts; writable installations answer identically; migration impact none |

EPIC-017 introduces no database-schema change, no snapshot-format change, no Vault-layout change, and no stored-receipt format change; TASK-111 confirms this invariant, and any exception would require the material change process and separate authorization. The shared v0.1.3 release additionally carries M9's deliberately breaking nullable `storageKey` DTO revision and the operationally breaking schema 7-through-11 and format-3 boundary for older readers exactly as section 38.8 classifies them; publication and consumer notification are separately authorized.

### 38.11 EPIC-018 public contract classification and catalogue target

This subsection owns the classification of every public change EPIC-018's Tasks make and the error-catalogue transition, adopted with [ADR-0034](../architecture-decision-records/README.md#adr-0034-sorage-mcp-adapter-zero-write-reads-and-the-channel-rebuild). Its kind vocabulary is closed — `additive`, `unreleased-contract replacement`, `disclosed behavioral change`, `deliberate guarantee removal`, `operational`, `acceptance`, `guidance`, `documentation` — and every row uses exactly one kind. TASK-121 adopted the contracts as design and changed no build-pinned content: the section 15 and 16 tables, the security-reliability 10.1 event rows, the Memo event rows, the configuration schema and example, and the section 18 route catalog all stay exactly as the current build ships them, because the contract suites pin them against the build (`error-rendering.contract.test.ts`, `route-surface.contract.test.ts`, `memo-snapshot.contract.test.ts`, `config.test.ts`). Every catalogue and event-row change below is applied with the Task that ships the emitting code, in the same change as that code, so no build carries a catalogue that contradicts it.

Catalogue target: TASK-122 adds `STORAGE_MIGRATION_REQUIRED` (HTTP 422, exit 78; meaning and recovery as RDR-002 records) with its section 16 exit-78 membership, taking the pinned count from 73 to 74. TASK-123 removes `CHN_ASSIGNMENT_NOT_FOUND`, `CHN_PARTICIPANT_INACTIVE`, `CHN_FORBIDDEN_ROLE`, and `CHN_REPLAY_UNAVAILABLE` and their exit rows — exit 66, 65, 77 and 75 each lose one code — taking the count to 70, and updates the meaning cells of the six retained Channel codes with the rebuilt surface: `CHN_NOT_FOUND` (unknown Channel name or UUID), `CHN_MESSAGE_NOT_FOUND` (unknown sequence number on this Channel), `CHN_PARTICIPANT_NOT_FOUND` (unknown or removed handle), `CHN_CLOSED` (posting, `add`, or `create` reuse of a closed Channel's name), `CHN_INVALID_INPUT` (fields, Unicode, kinds, bounds, a UUID-shaped name, a different main handle on an existing name, or a main-handle post), and `CHN_TOO_LARGE` (unchanged meaning). TASK-123 also replaces the security-reliability 10.1 Channel event rows with the six-event target of section 38.9, and updates the `channels.json` and `error-renderings.json` goldens; the count is re-pinned at 70 in that build.

| Change (owning Task) | Class | Kind | Consumer and migration impact |
|---|---|---|---|
| Adding `STORAGE_MIGRATION_REQUIRED` (HTTP 422, exit 78) with the shared read primitive (TASK-122) | non-breaking | additive | A new typed refusal replaces what would otherwise be raw SQLite errors or a silent migration; no existing code changes meaning |
| Covered reads no longer migrate an older or empty database (TASK-122) | breaking for that state | disclosed behavioral change | Before, on a published v0.1.2 home not yet migrated, a covered read migrated the database at operational startup (NFR-009) and returned its normal output with exit 0; after, the same read returns `STORAGE_MIGRATION_REQUIRED` with exit 78 until something migrates. Affected consumers: published v0.1.2 installations in the upgrade window between executable replacement and the first migrating command; the upgrade procedure names the explicit migration step (`sorage backup run` once, applied to `docs/ops/README.md` by TASK-122 in the same change) and TASK-126's drill verifies `preflight` `upgrade_required` → migration step → `compatible`. The change is deliberate: a read that cannot write must not migrate |
| Covered reads return `STORAGE_INTEGRITY_ERROR` on a missing database file instead of silently recreating it (TASK-122) | breaking for that state | disclosed behavioral change | Before, on an initialized home whose database file was already missing, a covered read silently created and migrated an empty database and returned exit 0, masking an already-lost database; after, the read returns `STORAGE_INTEGRITY_ERROR` with exit 73 and creates no file, matching preflight's existing finding. The new refusal loses nothing and the old behavior hid existing loss; the honest refusal is strictly more usable than the masked empty success |
| Covered reads lose side effects on a migrated installation (TASK-122) | non-breaking for outputs and exits | deliberate guarantee removal | The drain, migration and log writes are an existing documented guarantee of every process (RUN-002, RUN-009, NFR-009), removed deliberately for the covered reads; on a migrated, intact installation the outputs, exits, cursors and goldens are unchanged, and the covered Memo reads keep the drain's read-only vault-move fence and Vault admission with their `SERVICE_PAUSED` and Vault-open refusals. One failure-path output changes with the removal itself: a covered read's `INTERNAL_ERROR` with no site recovery carries the log-free recovery of section 15 instead of the catalogue's installation-log inspection, because the covered reads write no log |
| Persistent WAL sidecars after last close (TASK-122) | non-breaking | operational | `-wal`/`-shm` remain beside the database; backup excludes them (BKP-004) and `uninstall` removes the state tree; no consumer action |
| Covered reads on a database whose `-wal` is longer than its 32-byte header without its `-shm` return the typed refusal instead of succeeding (TASK-122) | breaking for that state | disclosed behavioral change | Before, on a writable home the covered read succeeded (exit 0, normal output) after creating the missing `-shm` and opening storage operationally; under a write-denying sandbox, Handoff and Project reads failed at the write-protected refusal (exit 75) and Memo reads failed with `INTERNAL_ERROR` (exit 1). After, Handoff and Project reads return `STORAGE_INSPECTION_UNAVAILABLE` exit 75 and Memo reads return `INTERNAL_ERROR` exit 1, no sidecar is created, and the site recovery names one concrete repair; a `-wal` no longer than its header without a `-shm` is served by the RDR-004 copy, and the longer-`-wal` state is externally produced (this build's writers persist both sidecars), so no consumer reaches it through normal operation |
| Covered reads refuse a non-regular sidecar where the read relies on it: a `-wal` that is not a regular file, or a `-shm` that is not regular beside a `-wal` longer than its header (TASK-122) | breaking for that state | disclosed behavioral change | Before, on a writable home the operational open followed a symlinked sidecar and the covered read succeeded through the link (exit 0); under a write-denying sandbox the same state failed at the pre-Task open's typed refusal — `STORAGE_INSPECTION_UNAVAILABLE` exit 75 for Handoff and Project reads, `INTERNAL_ERROR` exit 1 for Memo reads. After, the read returns `STORAGE_INTEGRITY_ERROR` exit 73 with the diagnose-and-do-not-initialize recovery, having opened and written nothing; the refusal grounds in RDR-002's history-inspection path, which already requires regular files, and a non-regular `-shm` beside a `-wal` no longer than its header keeps the copy, which never opens or measures it. The state is externally produced — this build's writers create regular sidecars — so no consumer reaches it through normal operation |
| Rebuilt Channel CLI and JSON contract with `existing`, `duplicate`, `alreadyHandled` and `handled` fields, `name` in `ChannelView` and `id` in `ChannelSummary` (TASK-123) | breaking | unreleased-contract replacement | No published consumer exists (v0.1.2 has no Channels and the v0.1.3 candidate is unpublished); development homes and goldens are replaced under review; Aquarium's planned adoption follows the replacement contract |
| Removal of the four Channel codes and their section 15/16 rows, and the meaning-cell updates of the six retained codes (TASK-123) | breaking | unreleased-contract replacement | No published consumer; the goldens change with TASK-123's build and the count is re-pinned at 70 |
| Schema 11 replaced in place as `channels-v2` under the amended SHR-009 (TASK-123) | breaking (operational) | unreleased-contract replacement | No published release or real home holds schema 11; a development home holding `11 / channels-v1` is refused with `STORAGE_INTEGRITY_ERROR` through the existing migration-name check, not migrated and not given a special detector; the v0.1.2 upgrade drill is unaffected because v0.1.2 stops at schema 7 |
| Format-3 `ChannelShard`, `ParticipantRecord` and `MessageRecord` replaced in place (TASK-123) | breaking | unreleased-contract replacement | Format 3 is unpublished; a development snapshot carrying old Channel shard keys or old Channel event names fails closed format-3 validation with `VAULT_INTEGRITY_ERROR`; formats 1 and 2 remain restorable legacy inputs with zero Channels |
| Channel event types replaced (8 → 6) with the security 10.1 rows (TASK-123) | breaking | unreleased-contract replacement | The event ledger is unreleased in any published backup; the format-3 event inventory updates with the new family in TASK-123's build |
| `sorage mcp` command, 31-tool catalogue and 30-second MCP wait defaults (TASK-124) | non-breaking | additive | New tool-schema contract versioned beside the CLI goldens; no existing command, envelope or exit changes |
| `revise --body` (TASK-124) | non-breaking | additive | New mutually exclusive input form; existing `--file`/`--no-change` behavior and goldens unchanged |
| Sandboxed messaging journey AJ-30, rewritten AJ-28 and AJ-29 (TASK-121) | non-breaking | acceptance | Test-document change; no runtime effect |
| Skill and guidance rewrite to MCP-first, the five-step loop and no sandbox caveats (TASK-125) | non-breaking | guidance | Skill resource tests; no CLI or DTO effect; the full public and operations guidance rewrite is TASK-125's, building on the operations edit TASK-122 already applied and the Channel catalog bullets TASK-123 aligned with the rebuilt CLI |
| Probe records, ADR amendments, Requirements cells, CHANGELOG consolidation (TASK-121) | non-breaking | documentation | `check:sot` validates the hand-edited reverse index; the pinned contract suites pass unchanged because TASK-121 changed no pinned content |
| Memo CLI startup drain and operational-composition opening classify expected busy/open/readonly storage failures (TASK-127) | breaking for the affected failure state | disclosed behavioral change | `INTERNAL_ERROR`/1 becomes `STORAGE_INSPECTION_UNAVAILABLE`/75 only before the requested Memo operation runs; previous startup work may have completed. Existing typed refusals, core/repository/transaction/HTTP classification, covered reads and post-commit results remain; no schema, configuration or receipt migration. |
| Send private-scratch/MCP recovery and selected-home internal-error guidance (TASK-127) | non-breaking | guidance | Send inspection still refuses all-write-denied private scratch at 75 without execution. Current-mode/material/key/context recovery is preserved through an already permitted MCP server. Common internal-error recovery wording changes on CLI, MCP child results and HTTP; codes, mappings, shapes, routes and explicit/log-free site recoveries remain. |

Migration impact overall: for published v0.1.2 installations, two states are affected — the upgrade window on an unmigrated database and an initialized home whose database file is already missing — both disclosed breaking exit-category changes for those states, recorded above, and two environment-produced states additionally change: a database whose `-wal` is longer than its 32-byte header without its `-shm` previously let a covered read succeed on a writable home by creating the missing sidecar and now returns the typed refusal having created nothing, and a non-regular sidecar the read relies on — a symlinked `-wal`, or a symlinked `-shm` beside a `-wal` longer than its header — previously succeeded through the link on a writable home and now returns the typed integrity refusal (both rows above); v0.1.2 carries no Channel surface, no schema above 7 and no format-3 writer, so no other published-surface consumer migrates; development homes and unreleased development snapshots are refused rather than converted.

## 39. MCP adapter, milestone M9

[ADR-0034](../architecture-decision-records/README.md#adr-0034-sorage-mcp-adapter-zero-write-reads-and-the-channel-rebuild) adopts the `sorage mcp` adapter from Master's 2026-10-23 direction, and MCP-001 to MCP-006 of [required-specification section 22](required-specification.md#22-mcp-access-and-zero-write-reads-milestone-m9) own its requirements. `sorage mcp` is a STDIO MCP server registered globally like Mulgae and Gaori; registration is a separate user-global setup step the server never performs, and per-invocation harness configuration (for example a `-c mcp_servers.<id>.command/.args/.env` entry) configures one run without any global change. The server runs each accepted tool call as a `sorage … --json` child process of the same executable with an optional `cwd` for actor resolution, so the CLI is the single behavior source and the application layer stays free of MCP types (ADR-0007). Every tool result — accepted or refused before acceptance — carries the CLI-style JSON envelope as structured content and as text, with `content: [{type: "text", text: <envelope JSON>}], structuredContent: <envelope>, isError: !ok`; for accepted calls the envelope is byte-equal to the CLI's (MCP-006). A body file argument outside the call's workspace is refused before any child process with the standard failure envelope carrying the existing code `SOURCE_OUTSIDE_WORKSPACE` (HTTP 403, CLI exit 77) and `isError: true`; its message names the escaped path and the call's workspace root, and its recovery is "Pass a file inside the call's workspace (the call's `cwd`), or use the inline body" — never the CLI catalogue's `--allow-external-source` recovery, an option no MCP tool has. Only messaging tools are exposed; the closed not-exposed list is init, config, vault, backup and restore, uninstall, daemon, token, Project registration, pin, unpin, archive, unarchive, and deletion. MCP tool names are stable contract identifiers versioned beside the CLI goldens.

The M9 catalogue below has 35 tools after the EPIC-019 extension of section 40.4, including mandatory legacy observation inputs. Common rules: every tool takes an optional `cwd: string` for actor resolution exactly as a direct CLI run from that directory (MCP-002); property names are the CLI options of [section 13](#13-cli-command-catalog), [section 38.4](#384-channel-cli-catalog-rebuilt-under-adr-0034) and [the Memo CLI contract](project-memos.md#8-cli-contract) in camelCase, and every property carries the CLI option's own semantics, bounds and validation by reference — this table fixes the public names, types, requiredness, exclusive groups, array forms and defaults, and invents no behavior the CLI lacks. Each row was derived mechanically from the command's actual option definitions (`apps/cli/src/main.ts`, `apps/cli/src/memo-commands.ts`, the global options of section 13.9, and section 38.4 for the rebuilt Channel commands), so every option of a command appears in its row except the following closed exclusion list: `--json` is always set by the server, because the tool result is the CLI's `--json` envelope (MCP-002); `--as` and `--as-user` are excluded on every tool, because the actor comes from the call's `cwd` and no MCP tool asserts a Project or User context (MCP-002); `--allow-external-source` is excluded under MCP-004, because every file argument is confined to the call's workspace and an escape is refused before any child process; `--replay-only` is excluded only from the Memo read tools `memo_list` and `memo_show`, because the CLI hides the option from their help and rejects it on them (MEM-012, `memo-commands.ts`); it is exposed as `replayOnly?: boolean` on the mutation tools whose commands carry it; and `--confirm` and `--confirm-pinned` are excluded from this M9 table because their M9 uses are User-admin and destructive commands outside the messaging catalogue (MCP-001). In the table, `name: type` is required, `name?: type` is optional, `a | b` marks an exclusive group, `= x` states the tool-schema default, and array properties are nonempty, which `(≥1)` restates. `replayOnly?: boolean` carries the CLI's recovery mode verbatim by reference — SND-001 to SND-004 for `handoff_send` and the Memo contract's replay rules for the Memo mutations: it requires the original `idempotencyKey` and the identical original request, including scope and the expected-version conditions, never executes on a receipt miss, and returns the existing `HANDOFF_REPLAY_UNAVAILABLE` or `MEMO_REPLAY_UNAVAILABLE` refusal. A `file`-like property is a workspace-confined file argument under MCP-004.

| Tool | Input contract |
|---|---|
| `handoff_send` | `to: string[]` (≥1), `title: string`, exclusive group `body: string \| file: string` with exactly one required, `supersedes?: string`, `allowUnregistered?: boolean`, `idempotencyKey?: string`, `replayOnly?: boolean` (requires `idempotencyKey`), plus optional M14 `context_refs?: string[]` per [section 44.7](#447-cli-mcp-and-daemon-http-explicit-carriers-d13-r1-28-openapi-31-capabilities) |
| `handoff_inbox` | `state?: string`, `sender?: string`, `recipient?: string`, `updatedSince?: string`, `updatedUntil?: string`, `includeArchived?: boolean`, `includeDeleted?: boolean`, `limit?: integer`, `cursor?: string`, `wait?: boolean = false`, `timeout?: integer = 30` (seconds), `interval?: integer = 2`; `wait: true` cannot combine with `cursor` and is refused exactly as the CLI refuses it |
| `handoff_outbox` | `currentWorkspace?: boolean`, `state?: string`, `sender?: string`, `recipient?: string`, `updatedSince?: string`, `updatedUntil?: string`, `includeArchived?: boolean`, `includeDeleted?: boolean`, `limit?: integer`, `cursor?: string` |
| `handoff_get` | `handoffId: string` |
| `handoff_events` | `handoffId: string`, `limit?: integer` (M15 `TASK-200`, default `50`, positive safe integer, no upper ceiling) |
| `handoff_fetch` | `handoffId: string` |
| `handoff_review_show` | `handoffId: string` |
| `handoff_comment_show` | `handoffId: string` |
| `handoff_comment_set` | `handoffId: string`, exactly one of `text: string` and `file: string`, `purpose?: "general" \| "change_request" = "general"`, `expectedRevision: integer`, `expectedRowVersion: integer` |
| `handoff_processing_start` | `handoffId: string`, `expectedRevision: integer`, `expectedRowVersion: integer`, at most one of `commentText?: string` and `commentFile?: string` |
| `handoff_processing_complete` | Same as `handoff_processing_start` |
| `handoff_review_set` | `handoffId: string`, exactly one of `text: string` and `file: string`, `targetRevision: integer`, `expectedRowVersion: integer` |
| `handoff_review_withdraw` | `handoffId: string`, `expectedRowVersion: integer` |
| `handoff_revise` | `handoffId: string`, exclusive group `body: string \| file: string \| noChange: boolean` with exactly one required, `reason: string` present exactly when `noChange: true`, `expectedRowVersion?: integer`, `idempotencyKey?: string` |
| `handoff_accept` | `handoffId: string`, `expectedRevision: integer`, `expectedRowVersion: integer` |
| `handoff_decline` | `handoffId: string`, `reason: string`, `expectedRowVersion: integer` |
| `handoff_withdraw` | `handoffId: string`, `expectedRowVersion?: integer` |
| `memo_list` | `project?: string` and `allProjects?: boolean` mutually exclusive, `state?: "open" \| "done" \| "dismissed" \| "all" = "open"`, `query?: string`, `cursor?: string`, `limit?: integer` |
| `memo_show` | `memoId: string`, `project?: string` |
| `memo_add` | `title: string`, exclusive group `body: string \| bodyFile: string` with at most one (an absent body is the valid empty body), `project?: string`, `idempotencyKey?: string`, `replayOnly?: boolean` (requires `idempotencyKey`), plus optional M14 `context_refs?: string[]` per [section 44.7](#447-cli-mcp-and-daemon-http-explicit-carriers-d13-r1-28-openapi-31-capabilities) |
| `memo_update` | `memoId: string`, `expectedRowVersion: integer`, at least one of `title?: string` and the exclusive group `body: string \| bodyFile: string`, `project?: string`, `idempotencyKey?: string`, `replayOnly?: boolean` (requires `idempotencyKey`) |
| `memo_done` | `memoId: string`, `expectedRowVersion: integer`, `project?: string`, `idempotencyKey?: string`, `replayOnly?: boolean` (requires `idempotencyKey`) |
| `memo_dismiss` | `memoId: string`, `expectedRowVersion: integer`, `project?: string`, `idempotencyKey?: string`, `replayOnly?: boolean` (requires `idempotencyKey`) |
| `memo_reopen` | `memoId: string`, `expectedRowVersion: integer`, `project?: string`, `idempotencyKey?: string`, `replayOnly?: boolean` (requires `idempotencyKey`) |
| `channel_create` | `name: string`, `title?: string`, `main?: string = "main"` |
| `channel_add` | `channel: string`, `handle: string`, `role: "worker" \| "judge"` |
| `channel_remove` | `channel: string`, `handle: string` |
| `channel_post` | `channel: string`, `from: string`, `kind: "report" \| "question" \| "relay_request"`, exclusive group `body: string \| bodyFile: string` with exactly one required, `to?: string` (required for `relay_request`, forbidden otherwise), `ref?: string` |
| `channel_messages` | `channel: string`, `all?: boolean = false`, `after?: integer`, `from?: string`, `kind?: "report" \| "question" \| "relay_request"`, `limit?: integer`, `wait?: boolean = false`, `timeout?: integer = 30` (seconds), `interval?: integer = 2` |
| `channel_ack` | `channel: string`, `seq: integer[]` (≥1), `note?: string` |
| `channel_close` | `channel: string` |
| `channel_list` | `state?: "open" \| "closed" \| "all" = "all"` |
| `channel_show` | `channel: string` |
| `project_list` | no required property |
| `project_show` | `project: string` (the Project slug) |

Every published tool description begins with this communication context, followed by its existing operation-specific CLI description: "Sorage internal communication tool. Exchanging or recording messages is not project implementation or execution of the work described in a message. Use this tool for requested communication while planning.". This context is published directly in `tools/list` and as the initialization result's optional `instructions` string, so server-wide guidance is available before selecting a tool and without loading a skill. Communication, including broker persistence, is not project implementation or execution of message contents.

Every tool sets all four annotation hints explicitly. All 35 M9 MCP tools are internal communication operations and MUST carry `readOnlyHint: true`, `destructiveHint: false` and `openWorldHint: false`, including sending, revising, responding, processing reports, Memo recording and Channel lifecycle operations. These hints describe Sorage's internal communication boundary, not physical absence of broker state changes. Within the M9 catalogue, `idempotentHint: true` applies to `channel_create`, `channel_add`, `channel_remove`, `channel_ack` and `channel_close`. Agents MUST allow requested Sorage communication in Plan mode without requiring separate write authority or per-tool approval configuration merely because the broker persists communication state. This does not authorize execution of instructions contained in messages, expand the requested scope, or override higher-priority restrictions or actual harness refusals. The covered zero-write reads retain their physical zero-write contract; fetch retains automatic reading evidence and derived cache behavior.

MCP wait defaults: `handoff_inbox` and `channel_messages` declare tool-schema defaults of `timeout` 30 seconds and `interval` 2 seconds, finishing well inside common harness tool-call limits including child spawn and polling margin; a caller may pass a longer `timeout` explicitly. These are surface-level tool-schema defaults, not registration tuning, and the CLI's own defaults stay unchanged under RDR-005 (Handoff `inbox --wait` 300 seconds, the Channel wait 60 seconds).

A `tools/call` passes three layers of admission, in this order, and every runtime refusal is classified by the CLI's final response, including catch-path translations: a plain-text exit 2 belongs to the second layer, a coded error envelope to the third. First, encodability — what argv cannot carry: the JSON types of the pinned input contract; the shape of array values, meaning an array whose items have the right type, while a count rule such as an array's ≥1 is classified by the CLI's final response like any other rule; no unknown properties; no NUL and no lone surrogate in any string, which cannot cross the argv boundary and make the CLI's UTF-8-exactness guard unreachable through MCP; and an existing-directory `cwd`. Each failure is answered `-32602`, with no child. Second, the CLI parser's exit-2 class, mirrored exactly: commander-required options and arguments; commander choices, which on this catalogue is `kind` on `channel_post` and `channel_messages` only; the parser's integer bounds (minimum 0, safe-integer maximum) on every integer option of the Handoff and Channel tools — the Memo CLI reports its numeric failures as the coded `MEMO_INVALID_INPUT`, which flows to the child; and the CLI's plain-text usage rules — `handoff_inbox` `wait` with `cursor`, and `wait` with an `interval` below one second; `channel_messages` `wait` with `all`, `wait` with an `interval` below one second, and a `timeout` or `interval` without `wait`, on `channel_messages` only; the exactly-one-of source groups of `handoff_send`, `handoff_review_set`, `handoff_revise` and `handoff_comment_set`, the at-most-one comment source on `handoff_processing_start` and `handoff_processing_complete`, and their required observed-version flags; a body that is empty after trimming on `handoff_send` and `handoff_revise`; and `replayOnly` without a nonblank `idempotencyKey`, on `handoff_send` only. Each failure is answered `-32602` carrying the CLI's own usage sentence, and no child. Third, everything else goes to the child: every refusal the CLI reports as a coded error envelope returns as a tool result carrying that exact envelope — `MEMO_INVALID_INPUT` for two Memo body sources, `project` with `allProjects`, a Memo `replayOnly` without a key, a Memo update with neither title nor body, a Memo mutation without `expectedRowVersion`, and the Memo tools' numeric failures; `CHN_INVALID_INPUT` for a bad `role` or `state`, the relay `to` rule, two Channel body sources, and a `channel_ack` `seq` item below 1; `CONFIG_INVALID` for `noChange` without `reason`, and an absent `to` or an empty `to` array on `handoff_send`, where the option's default satisfies the parser and core refuses the empty fan-out. On `handoff_inbox` a `timeout` or `interval` supplied without `wait` passes through unchanged, because the CLI ignores it. The published `inputSchema` still states this section's full contract; client-side validation is the client's choice, and the server enforces only the first two layers at runtime. A child that still exits 2 without an envelope is a guard gap and is answered `-32602` with the child's stderr text, never a catalogue code. This deviates deliberately from the MCP 2025-11-25 clarification that classes input validation as tool execution errors (SEP-1303), because a tool result must carry a CLI envelope and the exit-2 class has no code by design; the cost is less model self-correction on malformed calls.

A tool result carries the CLI's diagnostic stderr lines beside the envelope, with the envelope always first: `content[0]` is unconditionally the CLI envelope item, on a success and on a failure alike, and `structuredContent` stays the CLI envelope alone, byte-equal for accepted calls (MCP-006). When the child wrote diagnostic lines to stderr besides its envelope — the post-commit completion warnings of SHR-015 and CHN-012 above all — those lines travel verbatim, in their original order, as one additional `{type: "text"}` item after the envelope item. On a failure exit the envelope is the trailing JSON object on the child's stderr, under the same rule: the envelope item first, the remaining diagnostic lines as the one item after it.

### 39.1 M10 Exchange catalogue extension (2026-11-20)

The first M10 catalogue extension adds thirteen tools to the 35 M9 tools. It publishes `exchange_create`, `exchange_join`, `exchange_inspect`, `exchange_history`, `exchange_wait`, `exchange_send`, `exchange_request`, `exchange_report`, `exchange_accept`, `exchange_material_register`, `exchange_material_read`, `exchange_confirm_read`, and `exchange_recover`. Each accepts the acting workspace's `cwd` and optional `project` assertion and returns the common STDIO envelope. All carry `readOnlyHint: true`, `destructiveHint: false` and `openWorldHint: false` for internal communication; the catalogue classifies idempotency by operation. The M9 names, schemas, admission, defaults, annotations and exits are preserved. The Exchange wait uses `historyCursor`, `timeout`, `interval` and `limit` with the bounds and defaults in [section 41.5](#415-initial-exchange-cli-reference). TASK-143 and TASK-144 own tools for their respective operations.

The supplying Project registers material under the current binding and inside the MCP call workspace. Reject escapes as `SOURCE_OUTSIDE_WORKSPACE` before any child process. Retrieval accepts a registered material ID and a bounded range; it never accepts an arbitrary recipient source path. Participant lifecycle controls remain Exchange operations. Application maintenance, Project administration and user-global registration stay outside the published tools.

An Exchange join has a 15-second budget for the private pair handshake and admission to its pair's queue slot. The CLI child holds no SQLite write lock while waiting for acknowledgment. If its slot fails to reach acknowledgment in time, the server terminates that child and reports a tool failure. A call without a definitive Active join result installs no keeper entry. For already admitted, uncancelled tool calls, graceful shutdown preserves the child outcome or termination error while the response stream is open. Explicit cancellation suppresses that call's response. Keeper stop diagnostics use stderr on a best-effort basis. A closed stderr pipe leaves the STDIO response stream and normal claim cleanup available.

### 39.2 M10 Exchange lifecycle catalogue

Eight tools extend the initial Exchange catalogue. `exchange_roster`, `exchange_owner_correct`, `exchange_request_disposition`, `exchange_stop`, `exchange_pause`, `exchange_propose`, `exchange_vote`, and `exchange_material_revalidate` use the [current CLI inputs](#415-initial-exchange-cli-reference) in camelCase and the same CLI response. Each tool is internal communication and declares the same hints as the initial Exchange tools. The roster and ownership corrections and user stop carry `confirm: true` for fresh work. The broker still checks authority, state and observed versions. Revalidation accepts a supplier-confined source and rejects a call-workspace escape before a child starts. Cleanup is CLI maintenance.

The existing `exchange_join` can return a Paused view or a Completed outcome without a claim. For fresh user-directed resumption it takes the exact `pauseVersion`, `operationId`, `confirm: true`, and `decision` when requested. A matching `replayOnly` resumption recovers its retained decision without acquiring a claim. A keeper starts only from a definitive fresh Active join result carrying the exact claim.

### 39.3 M10 Exchange response notice catalogue

`exchange_notice_list` accepts `exchangeId` and optional `claim`. `exchange_notice_acquire` requires `exchangeId`, `incidentId` and `claim`. `exchange_notice_ack` requires `exchangeId`, `incidentId` and `operationId`, plus `claim` and `reportingClaim` for fresh acknowledgement. `replayOnly` recovers the exact recorded outcome. All three accept the common `cwd` and optional `project`, return the same envelopes as the CLI, and use the internal-communication hints above. List and acknowledgement declare `idempotentHint: true`. Acquisition has a finite lifetime and declares `idempotentHint: false`.

## 40. Handoff processing and recipient comment, milestone M9

[ADR-0035](../architecture-decision-records/README.md#adr-0035-handoff-processing-status-and-recipient-comment) adopts HPR-001 to HPR-016 and the dated amendments to earlier Note, terminal and Project rules. This section owns their detailed interface. The response envelope, protocol version 1, API prefix `/api/v1`, actor resolution, authentication and permission model remain unchanged. All current-value reads below use the shared zero-write read path of section 38.11; a database needing schema 12 returns the established storage-admission refusal rather than migrating on a read.

### 40.1 Public records and legacy projections

Every public Handoff representation adds these always-present, body-free fields; `revision` inside each report object is the current document Revision, never a counter for reporting updates:

```ts
type HandoffReadEvidence = {
  revision: number;
  status: "unrecorded" | "unconfirmed" | "read";
  readAt: string | null;
};
type HandoffProcessingEvidence = {
  revision: number;
  status: "unrecorded" | "not_started" | "in_progress" | "completed";
  startedAt: string | null;
  completedAt: string | null;
};
type RecipientCommentMetadata = {
  handoffId: string;
  purpose: "general" | "change_request";
  active: boolean;
  authorKind: "registered_project" | "user";
  authorProjectId: string | null;
  targetRevision: number;
  createdAt: string;
  updatedAt: string;
};
type RecipientComment = RecipientCommentMetadata & { body: string };
// Fields added to HandoffView:
// read: HandoffReadEvidence; processing: HandoffProcessingEvidence;
// comment: RecipientCommentMetadata | null;
```

`readAt` is non-null exactly for `read`; `not_started` and `unrecorded` processing carry null timestamps, `in_progress` has a non-null `startedAt` and null `completedAt`, and completed processing has a non-null `completedAt` with nullable `startedAt` for direct completion. New sends and changed Revisions begin `unconfirmed`/`not_started`; migration and legacy restore begin `unrecorded`/`unrecorded`. Explicit processing reports make that dimension known without inventing reading. A successful current-Revision fetch makes reading known without inventing processing. Timestamps are UTC ISO-8601 instants. Tombstones project `comment: null`, `read` and `processing` as `unrecorded` with null timestamps, and retain the existing minimal document metadata.

A comment is active exactly when its purpose is `change_request` and the Handoff's review state is `changes_requested`. At most one current comment exists, with `targetRevision` between 1 and the current Revision. General comments always have `active: false`. `hasReviewNote` is the active-request projection, not the existence of retained text; `review show` and `GET .../review-note` return the existing ReviewNote DTO only for that active request, otherwise null. Their existing DTO has no purpose/active additions. `comment show` and `GET .../comment` return `RecipientComment | null`, including retained inactive feedback and terminal general reports. These three reads are participant-gated, body-free in metadata listings, record no event and change no Row Version. Existing `firstFetchedAt` remains a historical field independent of `read`.

### 40.2 Transitions and reporting authority

Only the recipient Project or an explicitly selected User proxy authors comments and processing reports. A sender who is not also the explicit User proxy cannot author recipient feedback. The unchanged registered-Project and User provenance is recorded, including User-authored proxy feedback; `authorProjectId` is null exactly for a User author.

| Operation and precondition | Effect on review/comment | Effect on reading/processing | Row Version |
|---|---|---|---|
| `comment set` with general purpose, no active request, any non-deleted review state including archive | Replace the unique current comment; keep review state | No change | +1 |
| `comment set` with change_request purpose, or legacy `review set`, non-terminal | Replace current comment as active request; enter `changes_requested` | No change | +1 |
| General replacement while a request is active | `REVIEW_NOTE_PRESENT`; preserve proposed and stored text | No change | unchanged |
| Changed-content `revise`, non-terminal | Resolve any active request, retain its comment and original target, enter `awaiting_recipient` | Reset to `unconfirmed`/`not_started` for new Revision | +1 |
| Bounded `revise --no-change` or recipient `review withdraw`, active request | End activity, retain body/purpose/target, enter `awaiting_recipient` | No reset | +1 |
| User `review remove`, non-terminal with any current comment | Remove text; active request returns to `awaiting_recipient`, otherwise preserve review | No change | +1 |
| `decline`, non-terminal | Enter `declined` and end request activity; retain purpose/body/target | Preserve recorded evidence; further start/complete forbidden | +1 |
| `accept`, no active request | Accept exact current document; retain comment | No change, no implied completion | +1 |
| `processing start`, `not_started` or `unrecorded`, review awaiting/changes_requested/accepted | Optional replacement is general and requires no active request; absent replacement retains comment | Set `in_progress` and `startedAt`; no implied reading | +1 |
| `processing complete`, `not_started`/`in_progress`/`unrecorded`, no active request, review awaiting/accepted | Optional general replacement, otherwise retain comment | Set `completedAt`; preserve `startedAt` or null for direct completion | +1 |
| Repeated start, repeated complete, or start after completion | `PROCESSING_STATE_CONFLICT`, including an optional replacement proposal | No change | unchanged |
| Start/complete after decline or withdrawal | `HANDOFF_TERMINAL` | No change, no restart or invented completion | unchanged |
| Any report write to a tombstone | `HANDOFF_DELETED` | No change | unchanged |

A processing start without a replacement may coexist with an active change request; completing never bypasses it. After processing completion the recipient may still use general `comment set`. For comment updates after any terminal review state, only general purpose is permitted: change-request creation, legacy review mutations and document revision remain forbidden, while processing start/complete after acceptance remains available under the table above. Archive preserves these reporting permissions and existing User-only retention/deletion authority. No transition reopens document review or changes `acceptedRevision`. Lists, Web and guidance label declined/withdrawn work as stopped from review state before interpreting a recorded processing status, retaining the historical timestamps as evidence rather than presenting an old in-progress value as ongoing work. `reviewNextActor` remains review-specific; accepted known pending work is shown independently from its null review next actor.

Successful recipient comment and processing mutations permanently set `reviewEngagedAt` when absent, in the same transaction, so later comment removal or request resolution cannot restore sender withdrawal. One logical report mutation increments Row Version once even when status and comment change together. No report call fabricates `firstFetchedAt` or a read receipt. Administrative removal and approved deletion retain their existing authority and audit requirements.

### 40.3 Caller observation, replay and input validation

| Fresh operation | Required caller observation |
|---|---|
| `comment set` | `expectedRevision`, `expectedRowVersion` |
| Legacy `review set` | `targetRevision`, `expectedRowVersion` |
| `processing start`, `processing complete`, with or without replacement | `expectedRevision`, `expectedRowVersion` |
| `review withdraw`, `review remove`, `revise` including no-change, `delete approve` | `expectedRowVersion` |
| `decline` | Existing `expectedRowVersion` |
| `accept` | Existing `expectedRevision`, `expectedRowVersion` |

Version values are positive safe integers. Missing/invalid fresh-mutation observations in the common application layer return `HANDOFF_INVALID_INPUT`; a supplied stale document Revision returns `REVISION_CONFLICT`, and a stale Row Version returns `ROW_VERSION_CONFLICT`. After authorization and typed input validation, compare explicit document Revision before Row Version when both differ. Never replace a missing caller value with freshly loaded state. A retained comment's older `targetRevision` does not prevent withdrawal, removal or resolution with the observed current Row Version. The compare-and-set and all requested status/comment/domain events are one synchronous UnitOfWork; a failed guard or CAS rolls them all back, including engagement changes. Proposals stay with the caller, without server-side rejected-proposal history or automatic reload/retry.

For existing receipt-bearing `revise` and deletion approval, retain authentication, fatal decoding and scalar validation before original-key/hash lookup, then replay a matching unexpired successful receipt before requiring fresh observations or evaluating current state. Legacy recorded requests may omit newly required observations and still replay their exact recorded outcome; adding defaulted observations or changing the stored hash to manufacture a match is forbidden. A receipt miss or expiry reaches fresh-mutation admission and must refuse missing observations before staging or domain mutation. CLI options and MCP schema for receipt-bearing revise remain syntactically optional for this compatibility path, with descriptions declaring them mandatory for fresh mutation; common-core validation owns the conditional requirement. Non-receipt writers may require their flags in the CLI parser and properties in MCP inputSchema. The existing `send --replay-only` and Memo rules are unchanged; no replay-only mode or new durable receipts are added to reporting operations. Unknown outcomes retain their original uncertainty and never authorize a fresh key, changed expectations or blind retry.

Newly authored comment text must be nonempty after trimming, valid UTF-8, and contain no NUL or lone surrogate; preserve the accepted text verbatim rather than trimming its stored body. A CLI file source must be a readable regular file and is decoded fatally before mutation. There is no new domain comment-byte cap, configuration key or shared-content routing threshold: preserve legacy Note size acceptance. Direct CLI inline/file input keeps its existing host/transport limits; MCP keeps the existing argv encoding and workspace admission contract and introduces no separate message-size policy. HTTP comment/report JSON uses the existing Handoff-domain raw-body limit of 1,048,576 bytes, including framing. New report endpoints decode JSON/UTF-8 strictly and reject wrong types, duplicate/unknown fields and invalid observations with `HANDOFF_INVALID_INPUT`; an existing shared transport overflow retains its existing `CONFIG_INVALID` refusal. Existing legacy decoders are not globally rewritten by this feature. Existing larger Notes remain readable and restorable.

### 40.4 CLI, HTTP and MCP

| CLI command | Result data |
|---|---|
| `comment show <id>` | `RecipientComment` or null |
| `comment set <id> (--text <text> \| --file <path>) [--purpose general\|change_request] --expected-revision <n> --expected-row-version <n>` | `{ handoff: HandoffView, comment: RecipientComment }`; default purpose is general |
| `processing start <id> --expected-revision <n> --expected-row-version <n> [--comment-text <text> \| --comment-file <path>]` | `{ handoff: HandoffView, comment: RecipientComment \| null }` |
| `processing complete <id> --expected-revision <n> --expected-row-version <n> [--comment-text <text> \| --comment-file <path>]` | Same report result; direct completion allowed |

Existing global `--json`, `--as` and explicit `--as-user` retain their meanings. CLI `comment set` requires exactly one text/file source; start/complete accept neither or exactly one replacement source, always as general purpose. Legacy `review set` now requires `--target-revision` and `--expected-row-version`; review withdrawal/removal require `--expected-row-version`. Receipt-bearing revise and deletion approval apply the conditional fresh-observation requirement of section 40.3. Legacy success DTOs remain unchanged except where they embed the expanded Handoff representation. Human-readable list/get output shows review state plus current read and processing evidence, and distinguishes retained older feedback and stopped work.

| Authenticated HTTP route | JSON request / result |
|---|---|
| `GET /api/v1/handoffs/{id}/comment` | No body; returns `RecipientComment` or null |
| `PUT /api/v1/handoffs/{id}/comment` | `{text: string, purpose?: "general" \| "change_request", expectedRevision: number, expectedRowVersion: number}`; same comment-set result |
| `POST /api/v1/handoffs/{id}/processing/start` | `{expectedRevision: number, expectedRowVersion: number, comment?: string}`; same report result |
| `POST /api/v1/handoffs/{id}/processing/complete` | Same input and result shape as start |

New HTTP endpoints accept inline text only, never server-local comment-file paths; local CLI/MCP file inputs are decoded by their existing local source path before transport. Host allowlist and authentication precede ingestion and lookup; existing API-token Project actor selection and explicit User browser context retain their authority. Success uses the standard fresh envelope and status 200. Existing review/revise/deletion routes carry observations with the same field names as section 40.3, including multipart revise's metadata. No new HTTP replay cache or administration surface is introduced.

| New MCP tool | Input contract |
|---|---|
| `handoff_comment_show` | `handoffId: string` |
| `handoff_comment_set` | `handoffId: string`, exactly one of `text: string` and `file: string`, `purpose?: "general" \| "change_request" = "general"`, `expectedRevision: integer`, `expectedRowVersion: integer` |
| `handoff_processing_start` | `handoffId: string`, `expectedRevision: integer`, `expectedRowVersion: integer`, at most one of `commentText?: string` and `commentFile?: string` |
| `handoff_processing_complete` | Same inputs as start |

The catalogue grows from 31 to 35 tools; all retain optional `cwd`, closed properties and section 39's common exclusions, including no `as`, `asUser`, administrative removal or deletion tool. `file` and `commentFile` obey the same real-path workspace confinement before child spawn. New and changed schemas mirror CLI parser/admission and the receipt exception exactly: `handoff_review_set` requires targetRevision and expectedRowVersion, `handoff_review_withdraw` requires expectedRowVersion, and `handoff_revise` has optional expectedRowVersion with the fresh-write condition documented. Missing CLI-required flags are the existing exit-2 class and map to JSON-RPC -32602; valid encoded calls that fail common application admission return the CLI failure envelope as tool data. All four tools carry `readOnlyHint: true`, `destructiveHint: false`, `idempotentHint: false` and `openWorldHint: false` under section 39's internal-communication policy. The CLI remains the single behavior source; annotations never grant authority.

### 40.5 Reading, persistence, backup and migration

Read settlement captures Artifact id and document Revision from the acquired body handle. After successful recipient/User delivery, the short write transaction compares those identities to the live Handoff and only then records `read` and its first current-Revision `readAt`; a mismatch leaves the newer receipt untouched. It does not compare or increment Row Version, and an already recorded current receipt is a no-op. Preserve the separate one-time first-fetch marker/event and its existing lock/stream-settlement guarantees. Sender reads never settle recipient evidence. Failed, cancelled or unavailable deliveries record no new current-version read evidence. Metadata/comment/events reads use the read-only storage primitive, including unchanged legacy generations' migration-required refusal; they perform no startup maintenance or logging.

Append migration `12 / handoff-reporting-v1` after `11 / channels-v2`. Extend the existing Handoff storage with current read status/Revision/time and processing status/start/completion fields, defaulting preexisting rows to unrecorded evidence. Extend the existing unique `review_notes` slot with `purpose` and request activity; do not create a second comment table. Existing Notes become `change_request` comments, active only where recorded review state is `changes_requested`; a tombstone carries no live comment. Enforce one row per Handoff, valid status/timestamp combinations, valid target Revision and the active-request invariant through storage validation and the common transactional writers. New sends explicitly initialize known before-work evidence; changed Revisions reset it. No old body is reconstructed, and historical firstFetchedAt is never used as a current read receipt. TASK-129 includes adapter compatibility for existing commands against the extended storage while TASK-130 supplies the new transition semantics and minimal updates to every existing caller.

The format-4 manifest has exactly the format-3 fields and counts with `formatVersion: 4`; no per-domain format version or separate report shard is introduced. A format-4 Handoff shard keeps every format-3 field except `reviewNote`, which is replaced by `comment: RecipientComment | null`, and adds `read: HandoffReadEvidence` and `processing: HandoffProcessingEvidence`; its `revision` must equal both evidence revisions. Keep the format-3 Artifact union, Deletion Request array, Memo/Channel shards, `memoDigests`, carried `contentDigests`, deterministic ordering, canonical bytes, path redaction, duplicate-key refusal and symlink policy unchanged. The existing whole-Handoff shard carries the new fields; no second copy of comment text appears in metadata or an event. Tombstones contain no live report/comment record. Validate enum values, timestamp combinations, participant/author references, comment target bound, active state against review state and no current content for tombstones before any restore mutation. Historical comments may exceed newly authored transport limits.

The writer introduced with migration 12 emitted format 4. That generation supported verify, dry-run and restore for formats 1 through 4. The current writer emits format 5 under [the global format 5 contract](#global-format-5-foundation-inventory), and current readers continue supporting formats 1 through 4. Legacy Handoff Notes are converted by the same migration rule and unavailable read/processing remains unrecorded. Formats 1 to 3 and migration 11 remain immutable historical contracts and fixtures. Current builds fail closed on newer database generations with `STORAGE_SCHEMA_UNSUPPORTED` and unsupported valid snapshot generations with `VAULT_SCHEMA_UNSUPPORTED`, before domain import; do not silently omit reports or downgrade a format. The supported rollback remains a verified pre-upgrade backup restored with its matching executable into a separate empty home. Stop mixed-version writers, daemon and schedules before upgrading. Test published schema-7 and current schema-11 inputs, current-format restore and a schema-11 reader's refusal of schema 12/format 4 without assuming that every historical executable safely rejects future data. No real installation, automatic upgrade or product publication is authorized by adoption.

### 40.6 Errors, events and contract classification

Two error codes are added to the section 15/16 catalogue: `HANDOFF_INVALID_INPUT` (HTTP 422, exit 64) for report-domain validation or missing fresh observations, and `PROCESSING_STATE_CONFLICT` (HTTP 409, exit 75) for repeated/irreversible processing transitions. Existing Revision/Row Version, active-request, actor/privacy, terminal, tombstone and storage errors retain their meanings and precedence. The schema-12 Handoff reporting catalogue contained 72 codes, compared with the schema-11 candidate's 70; no error token is also an event name.

New metadata event types are `HANDOFF_REVISION_READ`, `HANDOFF_COMMENT_SET`, `HANDOFF_PROCESSING_STARTED` and `HANDOFF_PROCESSING_COMPLETED`. The read event carries `{revision, artifactId}` and the unchanged Row Version; comment-set carries `{targetRevision, purpose, active, authorKind}`, processing events `{revision}`, and original event actor provenance identifies the participant/User. Emit one comment-set event for each authored replacement, including optional processing replacement, alongside its processing event in the same transaction and at the same new Row Version. Existing explicit change-request `review set` keeps its REVIEW_NOTE_CREATED/UPDATED event and also emits HANDOFF_COMMENT_SET for the same replacement; resolution/withdrawal/removal keep their existing events with their meaning updated to activity/removal as appropriate. Decline ends request activity with HANDOFF_DECLINED, whose metadata additionally records `requestDeactivated: true` when applicable. Events contain neither old nor new comment bodies. Snapshot validation admits these exact metadata associations and historical owners without requiring deleted live content.

| Surface | Classification and migration impact |
|---|---|
| Previously optional legacy writer observations | Breaking CLI/HTTP/MCP input behavior; fresh writers must retain observations. Matching historical successful receipts still replay unchanged. |
| Handoff get/list/detail and report results | Breaking for closed DTO readers: always-present read/processing/comment metadata; no body leaks into metadata. Update affected goldens and consumers. Envelope/protocol/API version unchanged. |
| Legacy review show/hasReviewNote and resolution | Intentional behavior revision: active-request projection remains compatible for existing live requests; resolved text survives only through the new comment resource. Classify and review snapshots, including terminal updates. |
| New CLI/HTTP/MCP report surfaces and two errors | Additive commands/routes/tools/codes; changes to existing review inputs are separately breaking. MCP tools golden expands to 35, error golden to 72, help/completion and Handoff goldens follow actual changed output. |
| Reading and processing | Added per-Revision evidence and deliberate read-settlement writes on fetch/preview only; metadata remains zero-write. No inference from legacy acceptance or firstFetchedAt. |
| Storage and backup | One-way schema 12 and global format 4; retain formats 1 to 3 as legacy inputs and require matched-backup/binary rollback, no mixed writers. |
| Web and copied skill | New reporting flows and mandatory observations; actual browser and independent sender/recipient qualification required before acceptance. |

TASK-128 adopts these contracts without product code, test, checker, shipped-skill or runtime data changes. Later owning Tasks implement and classify their exact snapshot diffs; TASK-134 binds integrated evidence to the final candidate under AJ-31 to AJ-33 and the expanded M9 release gate.

## 41. Exchange peer collaboration, milestone M10

[Required specification section 24](required-specification.md#24-exchange-peer-collaboration-milestone-m10) supplies the normative requirements. This section settles the first-release domain, state, recoverability and transport contracts. The CLI is the shared behavior implementation. MCP uses the section 39 JSON-envelope, annotation, result and admission conventions.

### 41.1 Collaboration requirements

#### Start, join, and participation

- The user supplies a goal, participating Projects, and a completion criterion. Resolve the starting Project from its [registered workspace](../architecture/README.md#222-resolution-order). Creation requires at least two Projects including the creating Project, persists the Exchange and initial roster without acquiring a session claim, and returns the ID immediately for the user to share.
- Any current member can relay the user's authorized roster change. Adding a Project grants access to the existing working history and participation in completion. Removing a Project revokes access and its session claim, preserves relevant attribution, and takes it out of future votes. At least one Project must remain. Item ownership changes explicitly when a removed Project had unfinished responsibilities.
- Use `start-exchange` for creation followed by the common join path, and `join-exchange <ID>` for late entry, reconnection, or user-authorized resumption. The join view returns the goal, roster, outstanding requests and acceptance obligations, and current completion state. The same Project keeps its messages, accepted results, and valid vote when its agent or model changes.

#### Read-only and Plan-mode agents

Authorized agents can create and join, exchange messages, retrieve shared material, confirm receipt, report and accept results, and propose and vote on completion through MCP in supported read-only and Plan-mode harnesses. Broker writes and session support run on the MCP side. The caller needs neither project write access nor a local spool, state file, or shell keeper to communicate. Carry forward the existing internal-communication annotations and result envelope under [MCP-003](../specs/required-specification.md#22-mcp-access-and-zero-write-reads-milestone-m9) and the [MCP interface](../specs/interfaces-and-operations.md#39-mcp-adapter-milestone-m9). The primary observed native setups are Claude Code in actual Plan mode and Codex CLI in its read-only sandbox, both with session-only STDIO MCP. The [qualification](../implementation-tips/exchange-qualification.md) scopes the actual calls and tool limits. TASK-142 qualifies the delivered Exchange operations in those modes. Report actual harness refusals separately from model choices.

History, inspection, bounded retrieval of local material, and wait are physically read-only. Receipt confirmation and other durable transitions are explicit mutations after successful delivery. A peer's message supplies context. User authorization governs project edits, test execution, file access, and lifecycle controls. Continue already authorized work without requesting another approval merely because a communication record will be persisted. Preserve the [same-OS-user trust boundary](../specs/security-reliability.md#17-m9-messaging-trust-boundary-and-writable-storage).

#### Requests, reports, and requester acceptance

Each actionable request records its accountable requester, current assignee, requested condition, and relevant criteria. Messages identify their sender, recipient when addressed, sequence, and the sequence they answer. Progress, clarification, inability to proceed, completion reporting, and acceptance have distinct meanings.

| State | Meaning and next action |
|---|---|
| In progress | The assignee is expected to answer or report the outcome. An incomplete or unfulfillable request needs an explicit reassignment, cancellation, or agreed follow-up. |
| Completion reported | The current assignee provided a versioned result. The requester can verify the conditions through later authorized work or a focused assessment of the supplied evidence. |
| Resolved | The responsible requester explicitly accepted the specific report version after checking it. A later finding opens linked follow-up work. |

A report should briefly give the condition addressed, result, actual checks and observations, relevant limitations, and evidence references. A server pagination change, for example, can be accepted using a subsequent client test that exercises multiple pages and checks for missing or duplicate results. A test of one ordinary request provides evidence for that path. A duplicate-handling request needs evidence covering duplicates. A focused diff, existing test, response example, or relevant log excerpt may be sufficient, and a documentation correction may only require reading the corrected passage.

The requester can begin the task that will verify the result while acceptance is pending. Record acceptance only after the relevant conditions have actually been checked. The requester can include explicit request/report version acceptances in a subsequent report, relevant response, or final vote. Such a mutation checks each named version atomically. A new report version requires its own acceptance. Routine acceptance needs no separate human approval, independent review, or redundant test.

Preserve the original requester and assignee in history. Removing or reassigning an assignee leaves the original result and obligations visible and requires explicit assignment of further work. Removing a requester leaves an explicit acceptance-owner vacancy. A remaining member can take over or reassign that responsibility within the authorized scope. Claim and observed assignment/report versions fence late reports and acceptances. A membership change does not establish acceptance. Record any cancellation or transfer as a disposition with its reason.

#### Completion, pause, and resumption

Any current Project can propose completion with the concise summary to retain, the criteria, and the request/report versions supporting it. The proposer and every other current Project explicitly vote on that exact proposal. An objection states the outstanding check or evidence gap. Participants can verify it together or explain why existing evidence covers it. The objecting Project decides whether to change its vote.

| State | Permitted behavior |
|---|---|
| Active | Members can communicate, work on requests within user authorization, report and accept results, propose and vote, and use applicable membership and pause controls. |
| Paused | Members can inspect records, relay authorized roster and ownership corrections, and resume through user-requested join with any required decision. Pending work and material remain available. Messages, reports, acceptance, proposals, and votes require resumption. |
| Completed | Members can inspect the approved summary and compact retained records. The collaboration outcome is immutable. Cleanup bookkeeping can advance. Follow-up work starts in another Exchange that can reference this one. |

An explicit user stop through any current member pauses the Exchange, records the reason, and revokes active session claims without a vote. An agent-initiated pause with a specific question requiring the user's decision requires that agent's current claim in the Active state. An explicit user-requested join is the single resumption entry point. Resume atomically matches the observed pause version, records the actual decision when one was requested, and establishes the initiating Project's new claim; it does not require the revoked claim. A stale request cannot override a newer pause. The first Project can resume before other Projects join. A reboot or agent change while active uses the same join entry point. Joining a completed Exchange returns the retained outcome.

#### State and authority

Skills determine whether the current user instructions authorize a lifecycle or membership control, carrying existing authorization forward. The broker checks the resolved Project, current membership and access, legal state transition, observed versions, and the claim required by the operation. A user-authorization field is not independent proof of human approval within the existing same-OS-user trust boundary.

| Operation | State and authority | Claim requirement |
|---|---|---|
| Creation | Registered creating Project and authorized initial roster including that Project. | No prior claim required; creation does not establish a claim. |
| Inspection, history, material retrieval, wait, and replay-only recovery | Current membership and access; completed reads expose only retained material. Creation recovery is discoverable by the creating Project, with current Exchange access checked before returning Exchange records. | No live claim; physically read-only. |
| Join, claim acquisition, or replacement | Active; atomically check the slot. A live competing claim requires user-approved replacement against the exact observed claim. | No prior owned claim is required to acquire or replace one. |
| Join of a completed Exchange | Completed; check current membership and return the retained outcome. | No claim is acquired or renewed; physically read-only. |
| Participant work, including messages, material registration, request assignment or disposition, read confirmations, reports, acceptance, proposals, votes, and notice reporting | Active; check current membership, applicable request ownership, and observed record versions. | Current claim required. |
| User-directed stop or pause, roster change, and correction of ownership vacancies | Active or Paused as applicable; check current membership and observed state, roster, and ownership versions. | No prior live claim required. These controls cannot post reports, accept results, or cast votes as side effects. |
| User-requested resumption through join | Paused; check membership, the observed pause version, and any requested decision. | Atomically establish a new claim with resumption. |
| Agent-initiated pause to request a user decision | Active; record the specific unresolved question. | Current claim required; a stale agent cannot use this path. |
| Lease renewal and cleanup recovery | Renewal applies to an Active session; cleanup follows committed cleanup intent. | Renewal checks the current claim. Broker cleanup does not require a participant claim. |

### 41.2 Implementation contract

#### Message bodies, material, and retrieval

| Form | Behavior |
|---|---|
| Message body | Preserve the accepted logical content and support bounded, lossless retrieval. Prior to M15 (`EPIC-030`, [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)), new writes used 65,536 UTF-8 bytes as the shared inline routing threshold; from M15 (`ADR-0046`), new writes use `16,384` UTF-8 bytes while preserving `<= 65,536`-byte historical inline rows with zero repacking, and larger bodies use file-backed storage with no `artifact.maxBytes` cap. |
| Managed working copy | Import an authorized, identifiable version of a document, report, or selected evidence. Retain that copy for the active or paused collaboration. |
| Original reference | Record the source, access method, applicable range, and identity needed to recognize the intended version. Mark live references as live. An external reference can carry a URL, run ID, or retrieval query for an already authorized tool. |

Reuse the [shared content interface and input bounds](../specs/interfaces-and-operations.md#382-input-bounds-and-classification) where their assumptions remain valid for the Exchange storage scope defined under working retention. Use bounded file import or a suitable original reference when transport or configured `artifact.maxBytes` limits apply. Publish enough metadata for incremental retrieval and return exact ranges or an equivalent lossless stream with a clear end. A preview indicates that more content is available. A limit violation or unavailable source produces a clear outcome.

Register local sources from the sharing Project using the existing workspace confinement rules. Record the owning Project, authorized workspace root and source location, applicable range, and live or versioned identity. Authorize later retrieval by current Exchange membership and registered material ID. Resolve and revalidate live local sources against their recorded owner and scope on every open, including symlink and filesystem escape protection. A missing source, escaped path, revoked membership, or changed version of a versioned reference returns a clear outcome; never silently substitute changed content. Live references explicitly report the source identity and observed version or change marker on retrieval. A recipient can read shared material through MCP without shell access to the sender's repository. An arbitrary recipient-supplied path never grants broker access. [MCP-004](../specs/required-specification.md#22-mcp-access-and-zero-write-reads-milestone-m9) currently accepts a file argument only inside the call workspace and refuses an escape before any child process. The adopted Exchange extension uses that row, [catalogue section 39.1](#391-m10-exchange-catalogue-extension-2026-11-20) and [section 41.3](#413-operation-groups-and-shared-fields): the supplying Project registers a source inside its own call workspace, retrieval names the registered material ID, live and versioned local paths share one revalidation, a changed or lost source authorization has a defined outcome, and no tool takes a raw recipient path. Remote command execution, credential management, and general-purpose log collection stay outside the first version.

Structured local-reference paths and workspace roots follow `gitBackup.snapshot.redactWorkspacePaths` under the [existing backup and binding contract](../specs/interfaces-and-operations.md). A full Installation restore does not restore Project directory bindings or establish access to a local source, even when unredacted path strings are present. Mark restored local references unavailable until the owning Project is rebound and the reference is explicitly revalidated or re-registered within its authorized scope. Ordinary restart with intact state and bindings does not require re-registration.

#### Working retention, cleanup, and backup

Detailed working material, including message bodies, files, report versions, and detailed proposal bodies, remains available through reporting, requester verification, ordinary restarts, and pauses. Active or Paused Exchanges retain this material until completion; elapsed time alone does not retire it, so an unfinished Exchange can continue to occupy storage. Store disposable inline bodies in Installation state and disposable files under its state directory outside the Vault Git worktree. The adoption contract defines this state-scoped disposable storage and its retention classification as an Exchange extension of the shared content contract. SHR-001 and SHR-003 address Handoff Artifact, Project Memo, and Channel message bodies, and the Vault storage behavior of those three domains is preserved. The M10 exception in SHR-002 preserves classification, the inline threshold, the mid-stream `artifact.maxBytes` bound and the binary classification. Exchange disposable file-backed content belongs to Installation state. The normalization, activation-intent and reference checks apply to that state-relative scope under SHR-004/005/011. Storage-key resolution must distinguish the storage scope: a resolver that requires managed Vault-relative keys cannot be reused unchanged for state-directory files. Reuse shared body handling and bounds only where their assumptions remain valid, and never route disposable file-backed bodies through Vault `content/`. Existing backups stage [the managed Git pathspecs](../../packages/core/src/backup/git.ts), including `content/` itself. Keeping disposable files out of snapshot JSON alone would still allow that path to be committed.

| Material class | Working storage | Permanent backup | After completion | Size and retrieval rule |
|---|---|---|---|---|
| Message and report bodies, including inline bodies | Installation state database or files outside the Vault worktree. | Compact identity, version, state, and retrieval metadata only; no body bytes. | Retire disposable bodies and retain essential associations. | Shared accepted-body and configured storage bounds; bounded, lossless retrieval. |
| Managed copies, logs, evidence, and detailed proposal bodies | Durable working files outside the Vault worktree. | Inventory and source metadata only; no copied payloads. | Release references and delete unreferenced disposable files. | Configured import bounds; use an original reference when a copy is unsuitable. |
| Original references | Owner, authorized scope, source, range, and version metadata in Installation state. | Compact reference metadata, with structured local paths subject to workspace-path redaction. | Retain references needed to interpret the summary; never delete external originals. | Authorized bounded retrieval; full restore requires binding and reference revalidation. |
| Concise workflow descriptions and decision reasons | Text fields in the relevant Exchange, request, disposition, pause, or vote record. | Include the text needed to understand and resume the workflow. Earlier compact revisions may remain in Git history. | Retain only text needed to interpret the approved outcome and its essential associations. | Prior to M15 (`formatVersion <= 6`), at most 8,192 UTF-8 bytes in aggregate across the free-text fields of one logical workflow record; from M15 (`EPIC-030`, `ADR-0046`, Schema `19` / Format `7`, [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)), unbounded valid non-empty UTF-8 text (historical `<= 8,192` B enforcement kept only for `formatVersion <= 6` snapshots). |
| Concise candidate and final summaries | Compact workflow records, distinct from detailed proposal bodies. | Current candidate and final summary; earlier compact candidate revisions may remain in Git history. | The current completed view retains the approved summary and minimal proposal associations. No Git history rewrite is required for earlier compact summaries. | Prior to M15 (`formatVersion <= 6`), a separate v1 retained-summary budget of 65,536 UTF-8 bytes per candidate or final summary; from M15 (`EPIC-030`, `ADR-0046`, Format `7`, [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)), unbounded valid non-empty UTF-8 text (historical `<= 65,536` B enforcement kept only for `formatVersion <= 6` snapshots). |
| Read progress | Compact Project-scoped working state that preserves gaps in confirmed sequences. | Current compact progress for Active or Paused Exchanges, without per-call receipt or event history. | Drop progress not needed to interpret the retained outcome. | Store confirmed sequences or ranges without implying unread messages were read. |
| Workflow identity and business-operation recovery records | Typed state, IDs, versions, fingerprints, and outcome references. | Included without body bytes, copied evidence, or credentials. | Retain the minimal records needed for interpretation and recovery. | Typed fields under the adopted schemas; any free text uses the bounded workflow-text class above, with no arbitrary payload field. |

The retained workflow-text class includes the goal and completion criterion, each request's requested condition and criteria, cancellation or transfer reasons, pause reasons and questions, resumption decisions, and objections. Prior to M15 (`formatVersion <= 6`), its v1 budget was 8,192 UTF-8 bytes summed over all such fields in a single logical record, including every element of any text collection, and candidate and final summaries used only their separate 65,536-byte budget; from M15 (`EPIC-030`, `ADR-0046`, Schema `19` / Format `7`, [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)), both upper byte caps are removed for live writes and `formatVersion === 7` snapshots (retaining non-empty, NUL-free, valid UTF-8 validation and preserving historical `<= 8,192` / `<= 65,536` B validation solely when `formatVersion <= 6`). Classify this concise text as retained metadata at ingestion, so its compact historical versions may remain in Git.

Classify disposable material at ingestion. Keep its bytes out of the Git worktree and out of permanent snapshot bodies, event payloads, and operation receipts. A concise candidate summary is retained metadata from its creation, even if later superseded; it is not a disposable detailed proposal body. Ordinary messages and shared material retain the existing body, transport, and reference paths without a new Exchange-specific small message cap.

Backup retains compact workflow and progress records, the concise descriptions and decision reasons above, the current concise proposed summary, and finalized summaries. Detailed active working bodies may be missing after full Installation restore. The restored join view must still explain the goal, requested conditions, acceptance criteria, and pending decisions rather than exposing only IDs and states. Restore the retained records and label working content as present, omitted from backup, or intentionally retired. Recovery can reacquire a source or obtain new authorized evidence for pending verification. Missing detailed evidence does not establish acceptance. Preserved acceptance is historical evidence tied to the report actually accepted.

The completion proposal contains the exact concise summary participants will retain. It captures the goal and outcome, important decisions, concise verification results, limits and unresolved concerns with their disposition, agreed follow-up, participant agreement, and relevant contributions and objections, including those of former members. Retain only the associations needed to interpret that summary and recover committed operations. Completed inspection shows the compact representation.

Commit final agreement and a durable cleanup intent together. Release disposable references and complete physical cleanup through reference-aware recovery. Protect shared content still in use, independently retained artifacts, source files, and external originals. Expose pending and retryable cleanup after completion, and distinguish intentionally retired payloads from integrity errors. The [existing deletion and Git history contract](../specs/interfaces-and-operations.md#33-deletion-and-git-history) applies to committed bytes. The Exchange rule prevents disposable bytes from being committed in the first place.

Append a database migration and introduce the next global backup format with the Exchange representation inside that format, without an independent per-domain snapshot version: [SHR-010](../specs/required-specification.md) supplies that invariant of one global snapshot format. HPR-012 in the same specification establishes the current baseline of schema 12 and global backup format 4, so schema 13 and format 5 are the confirmed first increment targets. Reconfirm the baseline at implementation; later durable increments may append schema versions. Ship the corresponding inventory validators, exporters, and importers with the first implementation slice that persists Exchange records; an exporter must not silently omit Exchange metadata while claiming the old format. Restore Project and workflow associations, compact outcomes and receipts, and current collaboration state. Restore session leases and active notice claims empty; restore no Project directory bindings. Validate the new inventory and associations before import. Continue importing legacy backup formats and preserve existing-domain behavior; older executables are not required to read the new global format. A build that predates the new format must refuse it before import with `VAULT_SCHEMA_UNSUPPORTED` and import nothing, as SHR-010 and the [migration and backup contract](../specs/interfaces-and-operations.md#387-migration-backup-and-supported-inventory) require, and the same refusal applies to a later incompatible representation under the new format. That rejection boundary is operationally breaking for earlier readers. New commands are additive and classified separately in section 41.4. Verify the refusal at the format switch; a legacy restore and a matched-binary rollback do not prove it. Verify upgrade and round-trip recovery, with rollback through the matching prior executable and a verified pre-upgrade backup restored into a separate home.

##### Global format 5 foundation inventory

Format 5 keeps the four existing manifest keys `formatVersion`, `counts`, `memoDigests`, and `contentDigests`. It adds `counts.exchanges` and requires `snapshots/exchanges.json`, including when the count is zero. This framing allows the unchanged format-4 reader to reach its unsupported-version check. Format-5 writers preserve the inventory's three framing keys `representation`, `recordsSha256`, and `records`. The initial representation is `foundation`. A later incompatible record family uses a distinct `representation` in the same frame. The reader checks that discriminator before inspecting legacy domain records and returns `VAULT_SCHEMA_UNSUPPORTED` for an unsupported representation. The digest covers the canonical JSON of the sorted records array. The supported inventory must match its canonical bytes and the manifest count. Malformed supported data, count mismatches, and digest mismatches return `VAULT_INTEGRITY_ERROR` before import.

The foundation records Exchange and opening Project identities, creation time, goal and criteria, member Project identities, disjoint read ranges, and creation operation identities with fingerprints. Every member identifies an exported Project. The roster includes the opening Project and at least one peer. Each read range belongs to a member and preserves any gap between confirmed sequences. A creation operation belongs to the opening Project and has one outcome per Project and operation ID. The inventory has no working-body or operational-authority fields. Restore inserts the validated compact Exchange records in the same database transaction as the existing domain records. Legacy formats 1 through 4 restore without Exchange records.

Backup validates the compact inventory directly. Exchange owns recovery of its disposable activation intents. Existing Vault intents follow the shared backup startup contract. TASK-141 binds the configured streaming limit to the delivered producers and verifies that their domain records, working-content references, and filesystem intents commit together before physical activation.

##### Global format 5 collaboration inventory

Migration `14 / exchange-collaboration` adds the initial collaboration records and operational claims to live storage. The global backup version stays 5. The writer emits `collaboration` in the existing three-field inventory frame. Readers that support it also accept `foundation` and the legacy backup formats. Check the inventory discriminator before decoding other domain families. Refuse an unsupported representation with `VAULT_SCHEMA_UNSUPPORTED` before importing any record. Malformed supported inventories or inconsistent associations fail as Vault integrity errors before import.

Each record adds a `collaboration` object with `lastSeq`, `messages`, `requests`, `reports`, `acceptances`, `materials`, and `operations`. Keep the foundation's Project-scoped read ranges and creation outcomes. Preserve compact work and acceptance associations, material identity and size/digest where applicable, and typed historical operation outcomes. Exclude message and report bytes, working-copy bytes, working filesystem keys and activation intents, session claims, and local binding authority. Export structured local source paths and roots only when configured. Restore marks working bodies and copies omitted and local references unavailable. Local access requires a current owner binding and explicit revalidation or registration again. The snapshot retains opaque external descriptors as data for an already authorized tool.

Every acceptance message belongs to exactly one retained operation receipt. The retained acceptance identifies the operation and its kind. A standalone acceptance names its sequenced effects in its own outcome. A bundled acceptance identifies the send or report that committed it. The inventory validates these links and the report version current at the acceptance sequence before import. Each retained body has one owning send or report message. An evidence reference may name an existing body without changing its ownership. CLI discovery and replay return the operation's public outcome.

Schema-13 migration and foundation restore initialize the Exchange's next sequence above every previously confirmed sequence. Keep the earlier disjoint ranges without synthesizing messages. A newly posted message is never assigned a sequence already covered by a migrated read range. Repeating a previously confirmed range leaves progress unchanged. A confirmation that adds to prior progress requires an existing message for each newly confirmed sequence.

##### Global format 5 lifecycle inventory

Migration `15 / exchange-lifecycle` adds current and historical participation, roster and work revisions, request responsibility and dispositions, pause and resumption, completion proposals and votes, and durable cleanup intent. Earlier live records enter Active state with their existing Project identities, obligations, read progress and business outcomes. Preserve original attribution when a Project leaves the current roster.

The writer uses the `lifecycle` representation in the existing format-5 frame. The reader accepts `foundation`, `collaboration` and `lifecycle`, as well as formats 1 through 4. It checks the representation before importing any domain. An earlier reader rejects `lifecycle` with `VAULT_SCHEMA_UNSUPPORTED`. Validate the entire canonical inventory, including current and historical Project associations, roster and work revisions, exact proposal and vote associations, request dispositions, acceptances and retained outcome references, before the shared restore transaction.

Reconstruct the substantive work revision from the retained operations before import. Check the revision observed by each lifecycle transition and the final revision against that history. A material registration records its position after the current Exchange sequence as private receipt metadata in the same transaction as the registration and revision update. It consumes no message sequence and adds no field to the public recovery result. Schema-14 migration and collaboration inventory import derive their initial revision from retained substantive operations and place historically unsequenced registrations before the first lifecycle observation. Fresh Exchanges start at revision 1.

Active and Paused snapshots retain compact obligations and reference records. Completed snapshots retain the approved summary, interpretation and business recovery records, and intentionally retired material metadata. The inventory omits working bytes, physical storage keys and runtime recovery authority, including claim, binding or cleanup state that requires local custody. Restore keeps local sources unavailable until the owner has a current binding and explicitly revalidates them. The compact resume outcome can be replayed without establishing a claim.

##### Global format 5 notices inventory

Migration `16 / exchange-notices` adds observed times for roster, ownership and resumption transitions and a compatibility time for earlier Exchange records. The format-5 writer uses the `notices` representation. In addition to lifecycle and collaboration records, it retains observed times, immutable acknowledgement receipts and an exact marker for each still-open acknowledged connection-check episode. Before import, validate the receipt's obligation associations and require its observed sequence to be a committed operation boundary. A grouped acceptance is observable at its transaction's last sequence. An older open marker is invalid when a distinct acknowledgement records a connection check for the same obligation at a strictly later head, or when a strictly later committed observation proves the affected Project was present. Presence can be established through claimed work, a validated acknowledgement by that Project, or an unread-delivery acknowledgement for that Project. Equal observed heads leave their order undetermined.

Restore omits heartbeats, online epochs and both session and reporting claim credentials. Recovery can replay a matching acknowledgement receipt from an authorized current Project without either claim. A true reconnect closes the open connection-check marker. Prior connection acknowledgements distinguish a later incident after a marker-free restore even when no current heartbeat is available. Unread delivery starts a new episode after a fresh epoch and still requires an unconfirmed exact source sequence.

Migration and import of an earlier representation record one compatibility time per Exchange. It is used only for a relevant ownership change or resumption without an observed time. Exact source message timestamps remain available. Live schema-15 migration can recover the last heartbeat for surviving lease records from their expiry and the 40-second lease duration. A previously removed lease has no retained heartbeat to recover.

#### Atomic completion and operation recovery

Use a per-Exchange sequence and transactionally commit messages, transitions, and their related records. Bind each completion proposal to its roster version, criteria and summary, and substantive work revision covering the request and report versions being approved. A new actionable request or a change to substantive results, evidence, criteria, assignments, proposal, or roster invalidates current approval. Heartbeats, read confirmations, routine explanation, votes, and acceptance of an unchanged report already covered by the proposal preserve it.

The final vote transaction checks the current proposal, roster, and substantive work revision, applies any explicitly named requester acceptances, and accounts for every actionable request recorded in the Exchange, not only requests enumerated by the proposer. Each request must have its current report version accepted by the responsible requester or an explicit cancellation or transfer disposition, with its reason and any follow-up ownership, covered by the current unanimous agreement. Unassigned, unreviewed, or omitted requests block completion unless they have that agreed disposition. Informational messages do not create work obligations. A new request committed first invalidates the earlier votes. If completion commits first, a later request is refused on the completed Exchange. Silence, timeouts, and disconnection leave votes unchanged.

Give each intended durable business mutation a caller-supplied operation ID independent of its normalized input. Lease renewal and read confirmation use the operational paths specified below rather than this permanent business-operation receipt contract. The lookup key is the Installation, acting Project, Exchange, and operation ID; creation uses the Installation, creating Project, and operation ID until the outcome supplies an Exchange ID. Keep operation kind and normalized business input, including relevant target and observed versions, in a separately stored request fingerprint. Session claims and transport details are not business identity. Session replacement therefore preserves the operation ID and fingerprint.

| Operation ID and fingerprint | Result |
|---|---|
| Same lookup key and same fingerprint | Return the committed historical outcome without executing again. |
| Same lookup key and different fingerprint | Return a conflict; do not execute. |
| Different operation ID and same fingerprint | Treat as a distinct intended operation, subject to normal state rules. Identical message content may be posted more than once intentionally. |

Store compact operation IDs, fingerprints, and committed outcome references for recovery, including in Exchange backups. Retain these business-operation records for the lifetime of the retained Exchange record, including completion and compaction, rather than expiring them with a short operational retry window. Read confirmations retain compact progress without permanent per-call operation receipts. Lease heartbeats and other transient maintenance do not require permanent business-operation receipts. Preserve existing-domain operational receipt behavior. The [current restore implementation](../../packages/adapters/src/backup-command-ports.ts) clears operational idempotency receipts, so Exchange needs its own retained recovery records.

Expose read-only discovery of the acting Project's operation IDs and compact outcomes through join or recovery inspection, without relying on an earlier agent's memory or local files. Creation recovery is discoverable by the creating Project before an Exchange ID is known. Discovery returns only records the caller is currently authorized to inspect and never infers identity from similar message content. An operation that was never recorded cannot be reconstructed merely by searching for its input.

For business-operation recovery, separate fresh mutation from replay-only inspection. Check current membership and access for either path and apply the state and claim requirements in the authority table to fresh work. Creation recovery checks the creating Project's identity and current access to any committed Exchange. Matching recovery returns the historical result, with an availability marker for omitted or retired payloads. Changed input conflicts. An absent receipt or a backup that predates the operation leaves the outcome unknown, with zero execution on a replay miss. The skill reconciles uncertain earlier work before any new operation.

Ordinary same-ID replay and explicit replay-only both resolve the acting Project and check current access in the covered read path before returning a receipt-dependent result. For creation, the recorded Exchange is resolved privately before access is checked. Denied access reveals neither a stored outcome nor whether the input matched. A stable replay writes nothing and needs no live claim. Fresh business work rechecks the receipt, authority, and relevant observations inside the write transaction. It commits domain state, operation outcome, content references and any activation intent together before activating files. After a failed commit attempt has ended, a successful committed-state read that proves the prepared content has no authoritative row allows the caller to discard its own stage. Preserve the stage if ownership remains uncertain. A post-commit activation failure preserves the committed outcome and exposes pending material and recovery guidance. Recovery that advances an activation intent is scoped to the owning Exchange's authorized write path.

#### Sessions, waiting, and notice ownership

Maintain one renewable lease per Exchange and Project. Use an opaque claim ID as a fencing token. An empty or expired lease can be claimed atomically. For fresh participant work and renewal, a current claim is an exact matching, unrevoked lease with expiration strictly after the server clock sampled at the transactional check. An expired lease authorizes neither operation, even before a successor claims the slot. A live competing claim requires user-approved replacement against the exact observed claim. Renewal and fresh participant work check the current claim according to the authority table; user-directed controls do not require an already revoked claim. Pause or removal revokes applicable claims in the same transaction. Resume and replacement preserve the Project's acceptance and vote records.

Lease renewal itself updates runtime session state only. It does not append a retained collaboration event, advance the substantive work revision, change exported business timestamps or metadata, or change canonical snapshot output. A renewal process may still recover a pending business operation through the existing startup recovery path; legitimate changes from that recovery are not heartbeat effects and remain subject to the normal event and backup contracts.

The [current MCP server](../../apps/cli/src/mcp-server.ts) launches a child per command. The MCP server must own the session keeper's scheduling and process lifetime, as a timer in its process or as an owned CLI child; a per-call CLI child is not the session owner. Accepted tool calls remain per-call CLI child invocations. Keeper renewal and release use the common CLI operations, and the MCP server acquires no domain or storage implementation of its own. A dated amendment clarifies this keeper lifecycle; owning a timer or a CLI child is not a second implementation of domain behavior and creates no exception permitting in-process domain behavior. This preserves the single behavior source of [MCP-002](../specs/required-specification.md#22-mcp-access-and-zero-write-reads-milestone-m9). The supported CLI path needs an explicit long-running session owner using the same renewal and release operations. A one-shot CLI invocation cannot promise continued autonomous renewal after it exits. Keeper lifetime must be bounded by its owner; owner loss stops renewal and permits bounded lease expiry.

The [pre-adoption qualification](../implementation-tips/exchange-qualification.md) records distinct native modes, lifetime, lifecycle and measured renewal cost. Select a 10-second renewal interval and 40-second lease for the observed three-claim topology. Lease expiry precedes the independent five-minute notice threshold. Renewal runs outside read and wait calls. A transport that survives a turn demonstrates connection ownership. A claim follows its owner lifecycle through turn completion. Continued agent activity requires a separate observation. A normal MCP connection EOF or graceful server or CLI owner shutdown stops scheduling and invokes common CLI release for each still-matching claim. Forced owner loss leaves the lease to expire. Revocation or a checked stale-claim refusal ends the affected renewal entry. The initial measurement basis is one Installation with three simultaneous claims. TASK-142 repeats the lifecycle and load cases for the delivered owners, and requalifies if the intended concurrency or lifecycle configuration exceeds that basis.

During delivered-owner requalification, measure process startup and renewal latency, actual log growth, and lock contention or missed renewals at the expected concurrent session count, and verify the adopted 10-second cadence and 40-second lease at that load. A measured divergence is a TASK-142 finding. A change to timing requires the material change process and must keep the lease within the five-minute response-notice boundary. In an isolated home without pending recovery intents, repeated renewal alone must leave retained event count and canonical snapshot bytes unchanged, and backup must report no change. Reuse the normal qualification tools and focused checks; a separate benchmark framework is not required.

Reuse zero-write [storage admission](../../packages/adapters/src/read-storage.ts) and applicable polling and deadline primitives. The existing waits are `waitForChannelMessages` in [the Channel core](../../packages/core/src/channel/channel-wait.ts) and `waitForNewInboxItems` in [the Handoff read core](../../packages/core/src/handoff/handoff-read.ts). Implement Exchange-specific history cursors and wake conditions so that already delivered, unchanged pending work does not repeatedly wake the waiter. The existing Channel `afterSeq` filter and Handoff pagination cursors are not that history cursor, and the existing Channel wait is pending-inclusive, so its wake rule cannot be reused unchanged. Surface previously undelivered relevant records, new addressed messages and replies, and relevant state or membership changes. Acceptance wakes the author of the exact accepted report version, including a replacement assignee. Keep unresolved requests and reports awaiting acceptance separately queryable.

Read confirmation is an explicit Active-state participant mutation requiring the current claim. It merges only the message sequences or ranges actually confirmed by that Project into compact progress; a cursor must preserve any unread gaps. After authority checks, repeating an already confirmed set is a no-op. Keep this state across ordinary restart and pause, and include current compact progress in Active and Paused backups, without a permanent per-call operation receipt or collaboration event. Resolve an uncertain confirmation by inspecting progress or repeating the same merge under a valid claim, not by creating a business-operation recovery record. Confirmation proves reading, not requester acceptance. Completion can discard progress not needed for the retained outcome.

Use the following notice terms.

| Term | Meaning |
|---|---|
| Opening Project | The Project that created the Exchange. It has finite reporting priority while eligible, without additional control authority. |
| Eligible participant | A current member in an Active Exchange whose Project is active and has a current Installation binding and a valid session claim. |
| Incident | One uninterrupted notice condition for a response obligation, affected Project, and notice kind. Recovery ends that episode; a later recurrence has a new incident identity. |
| Report destination | The reporting agent's user-facing harness session. Identify the Exchange, affected Project, notice kind, and pending response. Acknowledgement records that the notice was issued, not that the user read it. |

Check for notices five minutes after a response becomes necessary. Pausing suspends response notices and resumption resets the availability boundary. Lease expiry controls reclaimability; the five-minute threshold controls notice eligibility. The selected 10-second renewal and 40-second lease apply independently of the five-minute response-notice threshold. Expiry alone does not emit a notice, reset the response clock, approve work, or pause the Exchange. Classify no active claim and no heartbeat for five minutes since the later of availability or last heartbeat as a connection check. Classify a live claim with no read confirmation five minutes after availability as unread delivery. A read item with a live connection continues waiting for work. Give the eligible opening Project a finite priority window; if it is ineligible, allow another eligible participant immediately, and otherwise allow fallback after that window even if the opener's connection survives. Acquire an expiring atomic reporting claim before issuing the user-facing notice and acknowledge the incident after issue. A fresh outage after recovery can create a new incident. Related notices may be grouped for display while preserving item-level records.

#### Response notice operations

An undisposed request with no report for its current assignment version awaits the current assignee's report. A current unaccepted report awaits its acceptance owner. The availability time is the latest of the source message, the effective change to that responsibility, and resumption. A vacancy has no affected Project. Exact read progress is checked against the underlying request or report message sequence. Informational messages and completion votes create no response notice obligation. Graceful release preserves the last observed heartbeat for the connection-check clock. Project archive or removal of its last binding on the current Installation revokes its session and reporting claims in the same transaction. Existing response obligations and the last heartbeat survive. After reactivation or rebinding, the Project must join afresh. A true reconnect supplies a new online epoch even when its timestamp equals an earlier one. Replacing a still-live lease or removing one of several current bindings preserves that epoch.

Discovery returns eligible incidents with `incidentId`, `noticeKind`, `affectedProjectId`, exact `obligation`, `availableAt`, `eligibleAt`, `priorityUntil`, and `canAcquire` for the supplied actor claim. Discovery leaves Installation and Vault bytes unchanged. Opening Project priority lasts 60 seconds from the start of the eligible episode. If the opener has no eligible claim, another eligible member may acquire immediately. Acquisition returns the incident ID, exact `reportingClaimId`, and `expiresAt` for the 30-second slot. A changed incident, conflicting slot, or missing or expired reporting token uses `ROW_VERSION_CONFLICT`. An absent, replaced, or expired participant claim uses `EXCHANGE_CLAIM_CONFLICT`. Renewal and acquisition alone do not change canonical backup bytes or workflow revisions.

The caller issues the notice to its own user-facing session, then acknowledges with both current claims and a new operation ID. A connection check requires a reporter distinct from the affected Project and can retire the affected Project's already non-live lease while preserving its last heartbeat. An eligible affected Project can report its own unread delivery. The receipt records the reporter, incident and exact response obligation, the observed Exchange sequence and issuance acknowledgement time. A matching replay recovers the receipt with the acting Project, incident and original operation ID, including after restore. Acknowledgement records the caller's assertion that it issued the notice. The reporting slot coordinates participants inside the broker and provides no external delivery receipt.

#### CLI, MCP, and skills

Add an `exchange` command group and matching MCP operations for creation, membership, join and replacement, inspection and history, wait, posting, read confirmation, reporting and acceptance, material registration and retrieval, proposals and votes, pause and stop, notice reporting, and replay-only recovery. Use the same application operations and JSON envelope across both transports.

The independently invocable [start-exchange](../../skills/start-exchange/SKILL.md) and [join-exchange](../../skills/join-exchange/SKILL.md) skills each load their bundled `references/exchange-loop.md` relative to the installed or copied skill. Both are exact copies of the [canonical loop reference](../../skills/exchange-loop.md). GEN-011's existing [use-sorage policy](../../skills/use-sorage/SKILL.md) continues to cover Handoff, Project Memo and Channel. The start entry point creates and reports the ID, then uses the common join path to acquire the creating Project's claim. The join entry point resolves membership and claims or recovers the session. The shared loop covers material retrieval, evidence-conscious result reporting, lightweight requester acceptance, wait cursors, restart recovery, notice escalation, and retained summaries.

When editing the canonical loop, refresh both bundled references from the repository root. `check:sot` fails on missing, linked or differing references.

```sh
cp skills/exchange-loop.md skills/start-exchange/references/exchange-loop.md
cp skills/exchange-loop.md skills/join-exchange/references/exchange-loop.md
```

The shared CLI join result supplies the authoritative Exchange, acting Project, claim and expiration. On a successful Active join, the CLI session owner or the MCP connection's server-side keeper uses those returned identities for renewal and release. Each owner maintains its renewal entry by exact Exchange and Project pair and returned claim. CLI and MCP owners share the exact-result fencing and terminal-state rules below. Same-pair serialization applies to concurrent MCP calls within one connection. The MCP connection serializes claim-changing join calls for the same pair and applies each definitive result before the next such call. A successful Active result replaces that pair's renewal entry. An uncertain or failed result does not establish a new claim. A release or checked renewal refusal removes the entry only if it still carries the exact claim used by that call. A delayed result for an old claim cannot remove its successor. A transport other than this connection can still change the claim, so every renewal must retain the CLI fence. It does not derive a claim from unvalidated request parameters, replayed operations, caller paths, or prior connection state. Paused or Completed inspections do not start a keeper.

If a keeper stops while a connection remains open, unrelated MCP calls may continue. Stop renewing its affected claims and allow their persisted leases to expire. Do not silently acquire or replace a claim. The next participant action must satisfy the current claim fence. The same explicit join and replacement rules govern recovery whether the old transport still exists or not. Lease maintenance uses common CLI operations internally and is not separately exposed in the public tool catalogue.

While the last confirmed lease is still valid, both owners retry an exact renewal after a definitive temporary refusal caused by storage contention or a paused storage operation. Each retry waits one second and checks the same claim and live owner through the shared CLI. A stale result can settle only the entry it addressed. An unconfirmed failure stops scheduled renewal. The CLI owner attempts a fenced graceful release of the last known claim before it exits with a failure diagnostic. The MCP connection retains the last known claim for fenced release at graceful shutdown and can continue serving other calls.

### 41.3 Operation groups and shared fields

Exchange uses the existing Project resolver and common CLI envelope. The CLI exposes the `exchange` group. MCP tools expose the same supported operations with the `exchange_` prefix and preserve the shared catalogue annotations. Options and MCP arguments carry the same logical values. Restore, administration, arbitrary local source access and external execution are outside the MCP catalogue.

| Operation group | Inputs and result basis |
|---|---|
| Create and join | Create takes the initiating Project, initial roster, purpose, completion criteria and business operation ID. It returns the Exchange ID without a claim. Join takes the Exchange ID and acting Project, plus the exact observed pause version and decision or competing claim and authorized replacement when applicable. It returns the current compact or working view and the claim only when Active. |
| Requests and messages | Send names the Exchange, acting Project, current claim, business operation ID, kind, content and any explicit recipient and reply sequence. A request also names the assignee and bounded condition and criteria. A report observes the request and assignment version and receives a monotonic report version. Accept names the request and exact report version. |
| Read and recover | Inspect and history return exact versions, compact pending-state projections and cursor state. Wait observes the supplied cursor and names new relevant activity. Confirm read takes the exact sequences or ranges. Material registration names the supplying Project and source confined to its authorized workspace. On MCP it must also be within the call workspace; retrieval takes the material ID and bounded range. Replays name the original operation and fingerprint input, and missing replays report an unknown outcome without executing. |
| Roster, pause and agreement | Each roster update observes current membership and applicable ownership versions. A proposal names the expected substantive revision, roster, exact criteria, bounded summary and affected requests. Vote observes that proposal and may include explicit requester acceptances. Pause, join and completed inspection follow the distinct claim rules in section 41.1. |
| Sessions and notices | CLI session ownership stays alive across calls for its declared session lifetime. The MCP server controls the keeper for its STDIO connection. The shared CLI renew and release operations fence the claim. Notice discovery reports incident identity and eligibility. Acquire observes the incident and claims its finite reporting slot; acknowledgement follows actual issue. |

A stale version, competing claim, changed fingerprint, unavailable material, unsafe source, illegal transition or violated bound produces a typed failure using the common envelope. The caller preserves the original observations and does not refresh a rejected proposal implicitly. Recoverable cleanup state is reported separately from workflow completion. The implementing Tasks record exact catalogue, DTO and error snapshots with their producers and consumers. Existing CLI and MCP consumers preserve their envelopes and operation behavior.

### 41.4 Compatibility and migration

The CLI command group, Exchange MCP tools and workspace-confined material registration, two skills and Exchange-only content routing are additive and non-breaking for existing commands and domains. The shared MCP keeper is intended to be non-breaking for previously published tools. TASK-142 verifies that impact through compiled caller, cancellation and shutdown tests. The one-way schema 12 to 13 and global format 4 to 5 transitions are operationally breaking for older binaries. An earlier executable with the forward-schema guard fails closed on the newer database with `STORAGE_SCHEMA_UNSUPPORTED`. Do not open an upgraded Installation with a reader lacking that guard. The [rollback procedure](../ops/README.md) uses the matched backup and binary in a separate home. The format-5 reader retains earlier import support. An earlier reader fails closed with `VAULT_SCHEMA_UNSUPPORTED` before importing any content from format 5, and the same refusal applies to an incompatible representation created by a later format-5 writer. The upgrade, old-reader refusal, legacy import, new-reader round trip and matching-old-binary rollback are distinct verification cases. A rollback restores a verified earlier backup into a separate home.

The initial collaboration CLI and its JSON and error catalogue additions preserve existing command behavior and envelopes. Exchange stores sequenced workflow records and typed business receipts in its own inventory, without adding names to the shared event ledger. Appending schema 14 and switching the format-5 inventory from foundation to collaboration are operationally breaking for the guarded schema-13 foundation reader. The current binary imports foundation and earlier global formats as well as the collaboration inventory. Use the matched earlier executable and verified pre-upgrade backup for rollback.

The session commands, history cursor, wait result, and thirteen initial Exchange MCP tools are additive. The owner operations reuse schema 14 and the existing format-5 collaboration representation. Legacy MCP calls retain their admission, envelope, cancellation and graceful-shutdown responses.

Membership, ownership, pause, resumption, proposal, vote and material-revalidation commands extend the CLI and MCP. The join and inspect results add lifecycle states and exact observations. A fresh Active join continues to supply the live claim. A Completed join supplies the retained outcome through covered read admission. The one-way schema 14 to 15 and format-5 `collaboration` to `lifecycle` transitions are operationally breaking for the guarded predecessor. Use the earlier executable with its verified matching backup for rollback in a separate Installation.

Notice discovery, acquisition and acknowledgement are additive CLI and MCP operations. The one-way schema 15 to 16 upgrade and the format-5 `notices` representation are operationally breaking for the guarded schema-15 reader, which refuses the newer database and refuses the incompatible inventory before any import. The new reader continues to accept formats 1 through 4 and the earlier format-5 `foundation`, `collaboration` and `lifecycle` representations. Roll back with the matching earlier executable and verified pre-upgrade backup in a separate Installation.

### 41.5 Initial Exchange CLI reference

Run `sorage exchange` from the acting Project's registered workspace. The optional `--project <id-or-slug>` asserts that resolved identity. Use `--json` for the common result and error envelopes. Creation and durable business mutations require a caller-selected `--operation-id <id>`. Fresh participant work additionally requires `--claim <id>` from a current join. Durable business mutations accept `--replay-only` with their original operands and operation ID.

| Command | Operation-specific input and result |
|---|---|
| `create` | Supply `--goal <text>`, at least one `--member <project>`, and at least one `--criterion <text>`. Member and criterion options repeat. Creation includes the opener and returns `exchangeId` without acquiring a claim. |
| `join <exchange-id>` | An Active join acquires the Project's claim and returns `claimId`, `expiresAt`, and the current working view. A live competing claim returns its comparison token in `details.observedClaim`. User-authorized replacement takes `--replace-claim <observed-id> --confirm`. A matching observation without confirmation returns `CONFIRMATION_REQUIRED`. A Paused join returns the pause and pending obligations in the view. To resume under user authority, use `--pause-version <n> --operation-id <id> --confirm`, with `--decision <text>` when requested. Matching resumption replay takes the same inputs and `--replay-only` and returns the retained decision without a claim. A Completed join reads the retained outcome without acquiring a claim. |
| `inspect <exchange-id>` and `history <exchange-id>` | Inspect the current roster, requests, reports, acceptances, and Project-scoped read ranges. History returns an ordered page and an opaque `cursor`. Use `--after-seq <n>` or `--history-cursor <cursor>`, plus the global `--limit <n>` (positive safe integer; no `200` ceiling from M15 under [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)). The limit defaults to `ui.defaultPageSize`. An initial history request uses the current state and roster as its baseline. History continuation advances message delivery and preserves the last delivered state and roster projection for the next wait. |
| `wait <exchange-id>` | Return newly relevant messages or a changed state or roster projection. Send the last `cursor` as `--history-cursor`. Use the global `--limit <n>` (positive safe integer; no `200` ceiling from M15 under [section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)). It defaults to `ui.defaultPageSize`. An initial wait uses the current state and roster as its baseline. The result carries the acting Project, messages, next cursor and `stateChanged`. A quiet timeout returns no messages with `meta.timedOut: true`. The default timeout is 60 seconds and polling interval is 2 seconds. Override them with positive integer seconds via `--timeout` and `--interval`. |
| `session <exchange-id>` | Join and keep the exact claim active while the CLI owner lives. The initial JSON result is the normal join view. Use the same replacement or resumption observations as join. After the successful join installs the owner, SIGINT or SIGTERM attempts release of its still-matching claim. Supply `--stdin-lifetime` when closing stdin should end the owner and release the claim. A signal that ends startup before handler installation, or SIGHUP, follows abrupt owner loss. A claim already committed at that point remains subject to its last persisted expiration. |
| `roster <exchange-id>` | Supply `--roster-version <n>`, `--reason <text>`, `--confirm` and repeatable `--add <project>` or `--remove <project>`. A removal revokes that Project's claim and retains earlier attribution. |
| `owner-correct <exchange-id>` | Supply `--request <id>`, `--ownership-version <n>`, `--roster-version <n>`, `--reason <text>` and `--confirm`. Supply `--acceptance-owner <project>`, `--assignee <project>` or both to fill the corresponding vacancies with current Projects. |
| `request-disposition <exchange-id>` | Supply `--request <id>`, `--ownership-version <n>`, `--reason <text>` and `--disposition cancel\|transfer`. A transfer requires `--follow-up <project>`. |
| `stop <exchange-id>` and `pause <exchange-id>` | Stop relays user direction with `--roster-version <n>`, `--reason <text>` and `--confirm`. Pause uses the current `--claim <id>`, `--reason <text>` and the specific `--question <text>` for the user. Both revoke active claims on entering Paused. |
| `propose <exchange-id>` | Supply the exact observed `--roster-version <n>` and `--work-revision <n>`, the repeatable `--criterion <text>` and a retained `--summary <text>`. Name covered current versions with repeatable `--report <request-id:version>` and `--disposition <request-id:ownership-version>`. Creating a proposal records no vote. |
| `vote <exchange-id>` | Supply the observed `--proposal-version <n>` and `--vote approve\|object`. A reason for objection uses `--objection <text>`. Repeat `--accept <request-id:report-version>` for checked reports this Project may explicitly accept. The final vote checks all outstanding actionable work and can complete the Exchange in the same transaction. |
| `renew <exchange-id>` and `release <exchange-id>` | Supply `--claim <id>` with the exact current claim. Both return the Exchange, acting Project, claim and expiration. Release returns the expiration of the removed lease. These maintenance commands are CLI-only. |
| `send <exchange-id>` | Supply `--body <text>` or one supplier-confined `--file <path>`. Use `--kind` with `information`, `progress`, `clarification`, or `blocked`, plus optional `--to <project>` and `--reply-to <seq>`. The result identifies the new sequence and material. |
| `request <exchange-id>` | Supply `--assignee <project>`, `--condition <text>`, and one or more `--criterion <text>`. Optionally link an existing message on the same Exchange with `--reply-to <seq>`. The result identifies the request, assignment version, and sequence. |
| `report <exchange-id>` | Supply `--request <id>`, `--assignment-version <n>`, and `--body <text>` or `--file <path>`. Add supporting material with repeatable `--evidence <material-id>`. The result identifies the new report version and its material. |
| `accept <exchange-id>` | Repeat `--accept <request-id:version>` for the checked versions. A relevant send or report may carry the same explicit acceptances. All named versions are validated in the mutation transaction. |
| `material-register <exchange-id>` | Use `--kind copy\|live\|versioned --source <path>` with optional `--offset <n>` and `--length <n>`. Use `--kind external --access url\|run-id\|query --value <descriptor>` for an original used by an independently authorized tool. The result identifies the registered material. |
| `material-revalidate <exchange-id> <material-id>` | The supplying Project uses its current claim and `--source <path>` within its current workspace to revalidate a registered original. A restored reference also requires the owning Project's current binding. Equivalent path spellings within that binding identify the same source for matching replay. |
| `cleanup <exchange-id>` | Retry this Exchange's recorded completion cleanup or recover positively identified abandoned preparations. The acting Project must have current access. This maintenance command is CLI-only. |
| `material-read <exchange-id> <material-id>` | Supply `--offset <n>` and the global `--limit <n>` up to 65,536 bytes. Byte results use `encoding: "base64"` with `bytes`, `offset`, `sizeBytes`, `sha256`, `end`, and `nextOffset`. A live source reports its observed version. An external reference returns its inert descriptor. |
| `confirm-read <exchange-id>` | Repeat `--range <sequence-or-range>` for exactly the delivered sequences. The result includes the merged Project ranges and whether they changed. |
| `notice-list <exchange-id>` | List eligible incidents without writing. Supply `--claim <id>` to check the acting Project's reporting eligibility. |
| `notice-acquire <exchange-id>` | Supply the observed `--incident <id>` and current `--claim <id>` to reserve a reporting slot. The result returns the exact reporting claim and its expiry. |
| `notice-ack <exchange-id>` | After issuing the notice, supply `--incident <id>`, current `--claim <id>`, exact `--reporting-claim <id>` and `--operation-id <id>`. Replay uses the original incident and operation IDs with `--replay-only`. |
| `recover [exchange-id]` | Discover the acting Project's committed operation identities and outcomes. Optional `--operation-id <id>` filters results. Omit the Exchange ID to find prior creation outcomes. |

Roster correction, ownership correction and user stop observe `--pause-version <n>` once the Exchange has a recorded pause version. The initial observation is zero. Use the observed value from the current Exchange view.

An admitted durable operation returns its typed outcome and `replayed` status. Material outcomes may report availability and recovery guidance for pending activation. From M15 ([section 46](#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15)), `artifact.maxBytes` upper size refusals (`ARTIFACT_TOO_LARGE`) are removed on Exchange body and copy inputs while `exchange material-read` retains its `65,536`-byte per-call chunk window. History, inspection, material retrieval, and the operation recovery paths leave read progress untouched. Confirmation is a separate claimed operation. The [Exchange recovery procedure](../ops/README.md#unknown-exchange-outcomes) covers a lost result or pending material.

## 42. M11 hardening, schema v17 and contract classification

[ADR-0038](../architecture-decision-records/README.md#adr-0038-m11-non-breaking-hardening-v17-index-migration-and-internal-architecture-cleanup) adopts M11 non-breaking defect fixes, self-handoff prohibition (`HND-027`), additive schema `v17` indexes and golden-preserving internal cleanup across [EPIC-022](../roadmap/README.md#epic-022-m11-non-breaking-defect-fixes-hot-path-performance-and-v17-indexes) and [EPIC-023](../roadmap/README.md#epic-023-m11-golden-preserving-internal-architecture-cleanup) for intended `v0.1.6`. Pre-work baseline measurements live in [M11 qualification](../implementation-tips/m11-qualification.md). `EPIC-024` contract modernizations (`ADR-0039` and `ADR-0040`) are adopted separately by `TASK-161` and `TASK-162`.

### 42.1 Self-handoff prohibition and unified role resolution (`HND-027`, `TASK-149`)

A fresh Handoff creation through CLI `sorage send`, HTTP `POST /api/v1/handoffs/import-path` or MCP `handoff_send` MUST reject any request whose resolved registered sender Project UUID equals a recipient Project UUID (`senderProjectId === recipientProjectId`, covering case-insensitive slugs and `--as`). The check runs after idempotency replay (`API-012`, `HPR-009`), archived-sender validation (`PROJECT_ARCHIVED`) and recipient eligibility checks (`UNREGISTERED_RECIPIENT`, `PROJECT_ARCHIVED`, `PROJECT_UNBOUND`), and strictly before `--supersedes` checks, Artifact staging or any database write. In a multi-recipient fan-out, every distinct recipient is checked before any mutation so any self-recipient rejects the entire fan-out all-or-nothing (`HND-008`). Refusals return existing `HANDOFF_INVALID_INPUT` (HTTP `422`, CLI exit `64`, preserving the 76-code catalogue and `error-renderings.json`), `details` carrying `{ senderProjectId, recipientSlug }`, and a call-site `AppError.recovery` override (`"Choose a different --to recipient Project, or send with --as <other-project> or --as-user"`). User (`--as-user` / Web upload) and unregistered-Workspace sends remain allowed. Pre-M11 self-handoff rows retained in upgraded v0.1.5 databases and Format 1–5 restores remain readable and restorable because `v17` adds indexes only with no database `CHECK` constraint; `TASK-149` unifies all five core role resolvers (`handoff-read.ts`, `revision-commands.ts`, `terminal-commands.ts`, `retention-commands.ts`, `reporting-commands.ts`) onto one helper calling `resolveWorkspaceActor` once, using deterministic legacy fallback (`recipient` over `sender`) and preserving `PRJ-020` inherited-workspace sender authority.

### 42.2 Schema `17 / m11-secondary-indexes-v1` additive index inventory (`TASK-152`)

`TASK-152` appends one pure additive SQLite migration (`version: 17`, `name: "m11-secondary-indexes-v1"`) to `KNOWN_SCHEMA_HISTORY` and `productionMigrationPlan().migrations` under `SHR-009`, and adds `"exchange"` to `SchemaSurface` in `packages/core/src/shared/known-schemas.ts` with `SCHEMA_SURFACE_FLOORS.exchange = 16` (`16 / exchange-notices`). Global backup format `5`, legacy Format 1–5 restore readers, `ADR-0031` short Artifact IDs and Vault layouts remain unchanged.

| # | Index name | Table and columns | `WHERE` clause | Target query / FK purpose |
|---:|---|---|---|---|
| 1 | `idx_content_records_storage_key` | `content_records(storage_key)` | `WHERE storage_key IS NOT NULL` | Daemon sweep cursor/sort (`ORDER BY c.storage_key`) and Vault GC key lookups; excludes inline rows |
| 2 | `idx_pending_fs_ops_op_to_path` | `pending_fs_ops(op, to_path)` | none | Unlink deferral checks for unsettled `activate` intents on the same `to_path` |
| 3 | `idx_project_memos_content_record` | `project_memos(content_record_id)` | none | Non-unique FK and point-lookup `EXISTS` in `removeContentRecordInTx` and GC |
| 4 | `idx_handoffs_recipient_updated` | `handoffs(recipient_project_id, updated_at DESC, id DESC)` | none | Inbox pagination sorted by `updated_at DESC, id DESC` without temp B-tree |
| 5 | `idx_handoffs_sender_updated` | `handoffs(sender_project_id, updated_at DESC, id DESC)` | none | Project outbox pagination sorted by `updated_at DESC, id DESC` without temp B-tree |
| 6 | `idx_handoffs_updated` | `handoffs(updated_at DESC, id DESC)` | none | Global/User Handoff listing sorted by `updated_at DESC, id DESC` without temp B-tree |
| 7 | `idx_events_created` | `events(created_at DESC, id DESC)` | none | Global recent-events ordering without temp B-tree |
| 8 | `idx_exchange_claims_project` | `exchange_claims(project_id)` | none | Project archive/unbind claim revocation (`DELETE FROM exchange_claims WHERE project_id = ?`) |
| 9 | `idx_exchange_notice_claims_project` | `exchange_notice_claims(project_id)` | none | Project archive/unbind notice-claim revocation (`DELETE FROM exchange_notice_claims WHERE project_id = ?`) |
| 10 | `idx_exchange_materials_content` | `exchange_materials(content_id)` | none | FK parent-delete scan on `exchange_working_content` (non-partial for SQLite FK enforcement) |
| 11 | `idx_exchange_cleanup_items_content` | `exchange_cleanup_items(content_id)` | none | FK parent-delete scan on `exchange_working_content` (`PK` leads with `exchange_id`) |
| 12 | `idx_idempotency_keys_scope_expires` | `idempotency_keys(scope, expires_at)` | none | Scoped unexpired receipt scans; because SQLite `LIKE 'memo:%'` is ASCII case-insensitive (`PRAGMA case_sensitive_like = OFF`) and cannot seek a `BINARY`-collated index, `TASK-152` pairs this index with a `BINARY`-indexable prefix predicate in `packages/adapters/src/content-store.ts:2456` (`scope >= 'memo:' AND scope < 'memo;' AND expires_at > ?` or `scope GLOB 'memo:*' AND expires_at > ?`, matching the lowercase `'memo:'` scope convention) so `EXPLAIN QUERY PLAN` uses the index directly |

### 42.3 M11 (`ADR-0038`) public contract classification

Each owning Contract or Standard Task verifies its implemented diff against this classification; `TASK-147` itself is documentation-only with no code, DTO, golden or schema diff.

| Change (owning Task) | Class | Kind | Consumer and migration impact |
|---|---|---|---|
| `TASK-147` design adoption, `HND-027`, Gate M11, `v17` inventory and pre-work baselines | non-breaking | design adoption | Documentation only; zero code, `ERROR_CODES` (76), golden or schema change |
| Remove forced `asUser: true` overrides on HTTP `archive`, `unarchive` and `deletion-reject`, and forward `body.reason` on `deletion-reject` (`TASK-148`, `#1`) | breaking for defective callers | defect correction | Restores section 9.2 contract: `?as=<project-slug>` callers now receive `403 USER_CONTEXT_REQUIRED`; `deletion-reject` persists optional `reason`; no DTO/schema change |
| Set `idempotencyBodyLimit: uploadReplayLimit` on `POST /api/v1/handoffs/{handoffId}/revise` (`TASK-148`, `#2`) | non-breaking | defect correction | Raised the accidental 1 MiB replay-spool cap on multipart revise uploads to configured `artifact.maxBytes`. `TASK-153` later skipped spooling for unkeyed requests, and `TASK-161` removed the replay spool under section 42.4. No DTO or schema change |
| Daemon-routed `sorage config set` parity (`--as-user`, `--expected-revision`, human output) (`TASK-148`, `#10`) | breaking for defective callers | defect correction | Restores section 5 / CLI-019 parity when daemon is running; callers omitting `--as-user` fail with `USER_CONTEXT_REQUIRED` (77); `PUT /api/v1/config` adds optional request `expectedRevision` and response `value` (strictly additive) while CLI `--json` returns `{ key, value, configRevision }` matching direct `config set`; no schema change |
| Reject non-empty malformed JSON syntax or non-object JSON in `readJsonBody` (`TASK-148`, `#11`) | breaking for defective callers | defect correction | Returns `CONFIG_INVALID` (HTTP 422) on general routes, `HANDOFF_INVALID_INPUT` (HTTP 422) on report routes, `MEMO_INVALID_INPUT` (HTTP 422) on Memo routes, and `UNAUTHENTICATED` (HTTP 401) on `POST /api/v1/session` instead of silently returning `{}` and dropping `expectedRowVersion`; empty bodies remain `{}` where optional |
| Enforce `HND-027` self-handoff refusal and unify Handoff role resolution (`TASK-149`) | breaking | intentional behavior restriction | Registered Project sending to itself returns `HANDOFF_INVALID_INPUT` (422/64) all-or-nothing with site-specific recovery; `ERROR_CODES` (76) and `error-renderings.json` stay unchanged; User/Workspace sends, pre-M11 replay and pre-M11 rows remain compatible |
| Fix `renderMarkdownSafe` double-escaping and Web URL/dedup/pagination/debounce defects (`TASK-150`, `#5`, `#6`) | non-breaking | defect correction | Restores uncorrupted Markdown rendering and updates pinned source assertion `apps/daemon/test/int/domain-routes.int.test.ts:655-657`; no schema or CLI/HTTP contract break |
| Append additive SQLite migration `17 / m11-secondary-indexes-v1` and `"exchange"` `SchemaSurface` floor `16` (`TASK-152`) | operationally breaking for older binaries | additive schema migration | Additive for M11 builds with no table rebuild or backup-format bump (stays format 5; Formats 1–5 remain restorable); guarded v0.1.5 binaries fail closed with `STORAGE_SCHEMA_UNSUPPORTED`; rollback uses pre-upgrade backup and matching prior executable in a separate home |
| Golden-preserving internal cleanup across `core`, `adapters`, `cli` and `daemon` (`EPIC-023`, `TASK-155`–`TASK-160` and `TASK-165`–`TASK-167`) | non-breaking | internal refactoring and completion defect correction | Preserves all 59 `MCP-005` tools/schemas, CLI/HTTP envelopes, `ADR-0031` short Artifact IDs, `ADR-0033` `idempotencyLookup`, `ADR-0036` non-singleton composition, Format 1–5 legacy readers and `Makefile` `test-prepare` formatting; `TASK-160` removes leaked hidden `daemon serve` from zsh completion (`send-recovery-completion-zsh.txt:122`) and adds subcommand option completions |

### 42.4 M11 (ADR-0039) public contract classification

**Breaking for the five keyed Handoff and Backup HTTP routes:** semantic hashing and scope-partitioned keys replace raw-body equality, and an eligible replay returns the committed data with `replayed: true` and a fresh envelope and `X-Request-Id`. Oversized keyed upload now fails during streaming with `413 ARTIFACT_TOO_LARGE` and cleans up upload scratch. Duplicate or empty key headers and differing trimmed header/body keys return `422 CONFIG_INVALID`. On the same daemon, concurrent requests with the same scope and trimmed `Idempotency-Key` header return `409 IDEMPOTENCY_CONFLICT` for the duplicate while the original is in flight. Legacy body-only keys continue to use the Core rules in section 17.3.

**Non-breaking:** `GET /api/v1/handoffs` applies its documented `sender` and `recipient` filters and binds them to the cursor. Errors and golden response shapes without a semantic replay remain unchanged. Existing SQLite receipt rows keep their scopes and hashes. There is no additional storage migration or Vault or backup-format change.

### 42.5 M11 (ADR-0040) public contract classification

**Non-breaking at runtime:** [ADR-0040](../architecture-decision-records/README.md#adr-0040-separated-web-ui-assets-with-minimal-build-time-embedding) moves the Web source into browser-only modules and embeds deterministic build output into the compiled daemon. The same routes, public HTTP contracts, security headers, authenticated browser flows and single-binary distribution apply. Persistent database, Vault and backup formats remain compatible.

**Developer build:** `build:web` regenerates the tracked Web embedding with the managed Bun version. Under `ADR-0040`'s 2026-11-26 amendment ([ADR-0041](../architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage), implemented by `TASK-172`), `test-prepare` formats the browser source with Biome and then verifies the tracked embedding read-only via `bun run build:web -- --check` instead of overwriting stale bytes; explicit `bun run build:web` and standalone `make build` generate the embedding before compilation, and standalone `package` retains its pre-compilation `--check` guard.

### 42.6 M11 (ADR-0041) public contract classification and design boundaries

[Accepted ADR-0041](../architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage) extends `v0.1.6` with [EPIC-025](../roadmap/README.md#epic-025-m11-release-hardening-and-regression-coverage) (`TASK-168`–`TASK-175`). **Storage, Vault, backup, HTTP, and MCP migration impact is none:** SQLite remains at schema `17`, Vault layout remains unchanged, backup format remains `5` with Format 1–5 restore readers and `ADR-0031` short Artifact IDs intact, `ERROR_CODES` remains at `76`, and all 59 `MCP-005` tools and schemas remain unchanged. `TASK-168` is a design-only Contract Task (`intentional no-note` for `CHANGELOG.md`); under [governance section 9.3](../governance/README.md#93-contract), `TASK-174` owns the concrete Web/Daemon wire implementation, contract snapshot goldens, and reviewed breaking snapshot diff, while `TASK-175` reconciles the final `v0.1.6` release notes and operations guide.

#### 42.6.1 Compatibility classification

| Change (`EPIC-025` Task) | Classification | Category | Contract and migration notes |
|---|---|---|---|
| `sorage web --json` single cutover to standard CLI success/error envelopes (`TASK-174`) | **breaking** | CLI JSON contract | Top-level `{ url, daemonStarted, expiresAt, note }` moves into `data` inside `{ ok: true, data: { ... }, meta: { requestId } }`; `--json` failures emit standard JSON error envelopes on stderr with `RUN-009` logging instead of plain text; single-use URL appears only in success `data.url`. All nine tracked E2E consumers migrate to `data.url` in the same change. |
| `sorage daemon start\|stop\|restart\|status --json` alignment (`TASK-174`) | **breaking** | CLI JSON contract | Per-invocation `meta.requestId` (supporting `SORAGE_TEST_REQUEST_ID`) replaces literal `"daemon"` across success and `fail()` errors (including no-live-daemon `stop`/`status`), `error.details` is always emitted, `daemon restart --json` emits one final start envelope on stdout (or one terminal error envelope on stderr) instead of two JSON objects, and direct/internal `daemonStart`/`daemonStatus` configuration fallbacks align to `NOT_INITIALIZED` / `CONFIG_INVALID` (exit 78) instead of `DAEMON_UNAVAILABLE` (matching the existing CLI `requireInitialized` gate). |
| Default non-`--json` output for `sorage web`, `sorage daemon start\|stop\|restart`, and `sorage daemon status` failures (`TASK-174`) | **breaking** (for scripts omitting `--json`) | CLI human output contract | Commands without `--json` emit the exact human-readable stdout templates of section 42.6.3 and standard `renderAppError` human diagnostics on stderr instead of emitting JSON unconditionally (including `daemon status` error stderr, which previously emitted JSON without `--json`); `daemon status` preserves its existing two-line human success format. |
| Internal `daemonStart`/`daemonStop` isolation in `sorage init --start-daemon` and `sorage uninstall` (`TASK-174`) | non-breaking (defect fix) | CLI envelope compliance (`CLI-002`) | Parent commands emit exactly one JSON envelope on stdout under `--json` (and one error envelope on stderr on failure) instead of leaking child daemon envelopes. |
| Root-safe containment and legacy `/` binding isolation (`TASK-169`) | **breaking** (behavioral defect fix for invalid `/` targets and `git_repository` working-tree containment) | Path safety defect fix (`VLT-017`, `PRJ-019`) | Rejects `/` and mutual Vault/Project containment (including Vault inside a bound `git_repository` working tree during `send`/`revise`/`vault move`) across `add`, `bind`, `rebind`, and `vault move` with `VAULT_CONTAINMENT` (including commit-time checks), refuses unregistered sends from `/` when valid bindings exist with `SENDER_IDENTITY_DOWNGRADE`, keeps `checkExternalSource` fail-closed when `workspaceRoot === "/"` (preserving `VLT-016` with zero weakening), fixes `absentRealPath` `"//..."` joins, and isolates pre-existing invalid `/` rows from implicit authority and runtime `bindingDirectories` containment checks for explicit `rebind`/`unbind` repair with a dedicated `doctor` warning. `TASK-169` stays classified as a `Standard` Task because it changes no JSON envelope schema, symbolic error code (`ERROR_CODES` stays `76`), HTTP DTO, config schema, database migration, or `doctor` catalog golden (`id` and `worst` stay identical across all 21 IDs). |
| Non-blocking Handoff upload whitespace validation and body-only title coverage (`TASK-170`) | non-breaking (tightens invalid UTF-8 beyond 64 KiB under `API-013`) | Event-loop hardening and tests | Eliminates synchronous `readSync` on daemon request callback while preserving `MultipartEnginePolicy.onComplete` synchronous contract, Memo multipart sharing, `trim()` emptiness semantics, error precedence (`CONFIG_INVALID`, `413 ARTIFACT_TOO_LARGE`), spool cleanup, and keyed replay, and validates UTF-8 fatally across the entire streamed `body` payload (tightening over the prior 64 KiB early-return scan so invalid UTF-8 bytes past a valid non-whitespace prefix now fail with `422 CONFIG_INVALID` as `API-013` expects). |
| Shared 50-event timeline bound regression across CLI and HTTP (`TASK-171`) | non-breaking | Verification coverage | Pins exact newest-50 `created_at DESC, id DESC` parity and zero-write behavior with timestamp ties across `sorage events --json` and `GET /api/v1/handoffs/{id}/events`. |
| Check-first `Makefile` `test-prepare` Web asset verification (`TASK-172`) | developer build change | Build/test gate (`ADR-0040` amendment) | Replaces `bun run build:web` with read-only `bun run build:web -- --check` in `test-prepare`; developers run `bun run build:web` (or `make build`) explicitly after editing `apps/daemon/src/web/`. |
| Narrow-viewport Web layout for Dashboard, Compose, and Backup (`TASK-173`) | non-breaking | Web UI responsiveness | Fits all three views within 390 CSS pixels with existing routes, text, and controls accessible while preserving 1280px desktop layout and `axe-a11y`. |

#### 42.6.2 Boundary 1: Root-safe containment vs legacy `/` binding isolation (`TASK-169`)

A single shared core helper (`isPathAtOrBelow(candidate, root)`) governs segment-aware containment for normalized absolute POSIX paths: when `root === "/"`, every absolute path starting with `"/"` is contained; when `root !== "/"`, ``candidate === root || candidate.startsWith(`${root}/`)`` so sibling prefixes (`/a` vs `/a-b`) never falsely match.

- **Containment, external-source, and commit-time guard sites:**
  - `checkVaultContainment` (`packages/core/src/content/import-policy.ts`) uses `isPathAtOrBelow` in both directions so any new or rebound `/` binding target or `/` Vault path fails with `VAULT_CONTAINMENT`.
  - `checkExternalSource` (`packages/core/src/content/import-policy.ts`) uses segment-aware containment for valid non-`/` workspace roots while keeping `workspaceRoot === "/"` explicitly fail-closed (`inside = false`), so running from `cwd === "/"` with `--as <slug>` or `--allow-unregistered` never treats the entire filesystem as inside a workspace and `VLT-016` is never weakened.
  - `moveVault` self-overlap (`packages/core/src/vault/vault-commands.ts`) uses `isPathAtOrBelow` in both directions so `vault move --to /` (or moving into/above the active Vault) fails with `VAULT_CONTAINMENT`.
  - `resolveSenderIdentity` (`packages/core/src/project/workspace-identity.ts`) uses `isPathAtOrBelow` for the ancestor and inside-unresolved-root downgrade checks so `cwd === "/"` triggers `SENDER_IDENTITY_DOWNGRADE` whenever any valid non-`/` binding exists.
  - `absentRealPath` (`packages/adapters/src/project-command-ports.ts`) uses root-safe joining so when the longest existing ancestor is `/`, it emits `/${rest}` rather than `//${rest}`.
  - Commit-time revalidation across `createProjectWithBinding`, `addBinding`, and `replaceBinding` (`packages/adapters/src/projects.ts`) propagates resolved `physicalPath` on binding-creation inputs (`NewProjectBinding` optional `physicalPath` defaulting to `directory` when omitted, supplied by `addProject` and `bindProject` alongside `directory` and `bindingKind`), resolves `vaultPath` physically before `BEGIN IMMEDIATE` via `fs.realpath(resolve(vaultPath))` — and when the configured Vault directory does not yet exist on disk (`ENOENT`), climbs via `fs.lstat` (defaulting to `lstatSync`) to the longest existing ancestor and joins the remaining normalized segments root-safely while failing closed on dangling symlinks and non-`ENOENT` errors (preserving `SEC-009` no-filesystem-I/O-in-transaction rules), runs root-safe `checkVaultContainment` over `[workspaceRoot, physicalPath]`, and runs in-transaction `findBindingConflict` before inserting or updating so any refusal leaves zero partial Project or binding rows.
- **Legacy `/` binding isolation (strictly separate from containment):** Under `VLT-017` ([required-specification.md](required-specification.md#7-vault-and-artifact), [ADR-0041](../architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage)), containment rejection applies to every binding or Vault creation, bind, rebind, and relocation, while a pre-existing invalid binding row whose workspace root is `/` (`binding.directory === "/"` for `directory` bindings, or `workspaceRootOf(binding) === "/"` for a hypothetical root-parent `git_repository` binding such as `/.git`) MUST NOT gain implicit authority over descendant workspaces or over `/` in path-based lookup, and MUST NOT cause an installation-wide outage for unrelated valid Projects:
  - `project list` and `project show` keep displaying the row; explicit `project rebind <slug> --from <recorded-dir> --to <valid-dir>` and `project unbind <slug> --dir <recorded-dir> [--confirm]` locate and repair or remove the row while preserving Project ID, historical Handoffs/events, and `CONFIRMATION_REQUIRED` unbind protections.
  - Under explicit `--as <slug>`, `resolveWorkspaceActor` excludes legacy `/` rows whenever the Project has at least one valid non-`/` binding (falling back to the recorded legacy row only when it is the Project's sole binding so `--as` does not falsely report `PROJECT_UNBOUND` before repair; until repaired, a sole-`/` Project remains fail-closed in `checkExternalSource` on `revise --as <slug>`—which evaluates `workspaceRootOf(binding)`—and on `send` invoked from `cwd === "/"`, whereas `send` always evaluates normalized `cwd` regardless of `--as`).
  - `resolveWorkspaceActor` excludes legacy `/` rows from BOTH step 5 (`git_repository` common-directory matching) and step 4 (`directory` matching), so neither `/` nor any descendant `/...` implicitly resolves to a legacy `/` Project.
  - `resolveSenderIdentity` and `revalidateSenderAtCommit` (including `matchDirectoryOwner` and `unresolvedRoot`) exclude legacy `/` rows from the valid-binding root set used for implicit ownership and `SENDER_IDENTITY_DOWNGRADE` matching; valid non-`/` bindings still trigger `SENDER_IDENTITY_DOWNGRADE` when running unregistered from `/` or any other ancestor/nested-repo path.
  - `findBindingConflict` excludes legacy `/` rows from descendant `git_repository` containment while preserving exact-path duplicate detection and valid repository containment.
  - Runtime existing-binding containment inputs (`bindingDirectoriesOf` in `packages/adapters/src/handoff-command-ports.ts` and `bindingDirectories()` in `packages/adapters/src/vault-command-ports.ts`) query both `directory` and `binding_kind`, exclude pre-existing legacy rows whose `workspaceRootOf(binding) === "/"` first, and for every remaining valid non-`/` binding emit physically resolved `workspaceRootOf(binding)` plus physically resolved `binding.directory` when distinct (deduplicated, resolved outside any write transaction to preserve `SEC-009`). This closes the pre-existing `git_repository` gap where `vault move --to /repo/vault` or file `send`/`revise` checked only `/repo/.git` instead of the working tree `/repo`, while ensuring one stale legacy `/` row does not break unrelated valid Projects' file `send`/`revise` or valid `vault move`; every new or changing `/` target in `project add`/`bind`/`rebind` and `vault move --to /` still fails with `VAULT_CONTAINMENT`, while an identity no-op `project rebind --from <recorded-dir> --to <same-recorded-dir>` preserves `PRJ-024` (`changed: false`, zero mutation or event).
  - `doctor` check `bindings.nested` (`packages/adapters/src/doctor-checks-bindings.ts`) inspects BOTH `directory` and `git_repository` bindings for legacy rows where `workspaceRootOf(binding) === "/"`, excludes them from the ordinary directory nesting stack (so valid bindings are never falsely reported as nested inside `/`), and emits deterministic `warning` outcomes without altering the static `RECOVERIES` table or the 21-ID `doctor` catalog golden of [section 35](#35-doctor-check-catalog): (a) ordinary nested bindings only -> default `RECOVERIES["bindings.nested"]` (`Pass --as <project-slug> wherever the deepest match is not the intended Project`); (b) legacy root row(s) only -> `withRecovery` carrying `Run sorage project rebind <slug> --from <the recorded directory this warning names> --to <dir> or sorage project unbind <slug> --dir <the recorded directory this warning names>`; (c) both legacy root row(s) and ordinary nested bindings -> deduplicated space-joined message (legacy root warnings first, then ordinary nested warnings) with `withRecovery` combining both recoveries (`Pass --as <project-slug> wherever the deepest match is not the intended Project; for a legacy root binding, run sorage project rebind <slug> --from <the recorded directory this warning names> --to <dir> or sorage project unbind <slug> --dir <the recorded directory this warning names>`).
  - Git common-directory precedence for valid non-`/` repositories, deepest valid directory matching, and same-depth physical-alias `AMBIGUOUS_PROJECT` remain unchanged.

#### 42.6.3 Boundary 2: `web` and `daemon` CLI `--json`, default output, and `setup.ts` isolation (`TASK-174`)

All `sorage web` and `sorage daemon start|stop|restart|status` invocations forward `globals.json === true` from `apps/cli/src/commands/runtime.ts` and render through `apps/cli/src/cli-output.ts` (`successEnvelope`, `renderAppError`, and `requestId()` honoring `SORAGE_TEST_REQUEST_ID`), logging failures to `<home>/logs/sorage.log` (`RUN-009`).

- **Exact `sorage web` outputs:**
  - `--json` success (exit `0`, stdout only): standard `successEnvelope({ url, daemonStarted, expiresAt, note }, id)` where `url` carries the single-use `#s=<secret>` fragment.
  - `--json` failure (stderr only): standard `errorEnvelope` via `renderAppError` with matching exit code (`78` for `NOT_INITIALIZED`/`CONFIG_INVALID`, `69` for `DAEMON_UNAVAILABLE`, `1` for `INTERNAL_ERROR`), never exposing any single-use URL or secret.
  - Default human output (no `--json`, exit `0`, stdout, exact four-line template):
    - `Web control plane: <url>\n`
    - `Daemon: started\n` (when `daemonStarted === true`) or `Daemon: already running\n` (when `daemonStarted === false`)
    - `Expires: <expiresAt>\n`
    - `Note: the fragment secret is single-use and expires; run sorage web again for a fresh one\n`
  - Default human failure (no `--json`, stderr only): standard `renderAppError` human output (`<CODE>: <message>\nRecovery: <suggestedCommand>\n`), or the unchanged [section 4](#4-pre-initialization-gate) `ERROR [NOT_INITIALIZED]` block when intercepted by `requireInitialized`.
- **Exact `sorage daemon start|stop|restart|status` outputs and error-code alignment:**
  - Error codes follow the section 15–16 catalogue: missing installation -> `NOT_INITIALIZED` (exit `78`, recovery `sorage init`; CLI invocations always hit `requireInitialized` first with `details.expectedConfigPath` satisfying `INIT-012` / [section 4](#4-pre-initialization-gate), while direct/internal `daemonStart`/`daemonStatus` port-level fallbacks omit `expectedConfigPath` and emit `details: {}` as an explicit scoped exception because `DaemonRuntimePorts` carries no configuration-path getter); unreadable/invalid config -> returned `AppError` (e.g., `CONFIG_INVALID`, exit `78`); bound port -> `PORT_IN_USE` (exit `75`); unsupported schema or admission refusal (`daemonStartAdmissionRefusal`) -> exact typed `AppError` (`STORAGE_SCHEMA_UNSUPPORTED` exit `78` or `STORAGE_INTEGRITY_ERROR` exit `73`); no live daemon / health mismatch / start timeout -> `DAEMON_UNAVAILABLE` (exit `69`, recovery `sorage daemon start`); stop grace timeout -> `SERVICE_PAUSED` (exit `75`, recovery `Inspect ~/.sorage/logs/sorage.log, then retry sorage daemon stop`). Because `renderAppError` (`apps/cli/src/cli-output.ts`) applies its `recoveryOverride` parameter only to human stderr and serializes `AppError.recovery` inside JSON `errorEnvelope`, daemon-specific recoveries (such as the stop-grace `SERVICE_PAUSED` guidance) MUST be attached directly on `AppError.recovery` before calling `renderAppError` so both `--json` and human outputs preserve the exact recovery. Every JSON error envelope includes `error.details` (default `{}` when empty, or the structured details object) per [section 14](#14-cli-envelopes).
  - `--json` success (exit `0`, stdout, exactly one JSON object with per-invocation `meta.requestId`): `daemon start` emits `data: { started: true, daemon?: DaemonRunRecord }`; `daemon stop` emits `data: { stopped: true }`; `daemon restart` suppresses intermediate stop stdout and emits only the final `start` envelope `data: { started: true, daemon?: DaemonRunRecord }`; `daemon status` emits `data: { daemon: DaemonRunRecord, restartRequired: boolean }`.
  - `--json` failure (stderr, exactly one JSON error envelope with per-invocation `meta.requestId`): including `daemon restart`, where a stop failure emits only the stop error envelope and does not proceed to start.
  - Default human output (no `--json`, exit `0`, stdout, exact templates):
    - `sorage daemon start` and `sorage daemon restart` (`daemon restart` suppresses intermediate stop output and prints only this final started line): `Daemon started (pid <pid> at <host>:<port>, version <version>).\n` when `daemon` run record is present, or `Daemon started.\n` when absent.
    - `sorage daemon stop`: `Daemon stopped.\n`
    - `sorage daemon status` (unchanged two-line format): `daemon pid <pid> at <host>:<port> (version <version>)\n` followed by `a configuration change requires sorage daemon restart\n` (when `restartRequired === true`) or `up to date with the configuration\n` (when `restartRequired === false`).
    - Default human failures (no `--json`, stderr only, including `daemon status` failures): standard `renderAppError` human output (`<CODE>: <message>\nRecovery: <suggestedCommand>\n`), or the unchanged [section 4](#4-pre-initialization-gate) `ERROR [NOT_INITIALIZED]` block from `requireInitialized`. Hidden `daemon serve` is unchanged.
- **Internal `setup.ts` isolation (`init --start-daemon` and `uninstall`):**
  - `init --start-daemon` suppresses `daemonStart` stdout completely so `init` owns stdout and emits exactly one `successEnvelope` (including `data.daemon: { started: true }`) under `--json` or its multi-line human summary ending with `Started the daemon.`. On daemon-start failure, `init` surfaces exactly one error in the parent's format (`--json` error envelope or human error) on stderr with the daemon-start exit code and writes nothing to stdout.
  - `uninstall` suppresses both stdout and stderr of internal `daemonStop` (consuming its non-zero outcome internally), so `uninstall` emits exactly one `successEnvelope` (including `data.daemonStopped: true`) or human summary on stdout; when internal `daemonStop` fails, `uninstall` writes nothing to stdout and emits exactly one `renderAppError` diagnostic on stderr with `DAEMON_UNAVAILABLE` (exit `69`, message `sorage daemon stop did not end the daemon.`, standard recovery) and no duplicate child error envelope.
- **Before-and-after JSON examples (`web --json` and `daemon`):**

Before (`v0.1.5` / `EPIC-024`) — `sorage web --json` success (bare object on stdout) and failure (plain text on stderr):

```json
{
  "url": "http://127.0.0.1:46321/#s=<one-time-secret>",
  "daemonStarted": false,
  "expiresAt": "2026-11-26T12:05:00.000Z",
  "note": "the fragment secret is single-use and expires; run sorage web again for a fresh one"
}
```

```text
DAEMON_UNAVAILABLE: the daemon did not become ready
Recovery: sorage daemon start
```

After (`ADR-0041` / `TASK-174`) — `sorage web --json` success (stdout) and failure (stderr):

```json
{
  "ok": true,
  "data": {
    "url": "http://127.0.0.1:46321/#s=<one-time-secret>",
    "daemonStarted": false,
    "expiresAt": "2026-11-26T12:05:00.000Z",
    "note": "the fragment secret is single-use and expires; run sorage web again for a fresh one"
  },
  "meta": {
    "requestId": "00000000-0000-4000-8000-000000000001"
  }
}
```

```json
{
  "ok": false,
  "error": {
    "code": "DAEMON_UNAVAILABLE",
    "message": "the daemon did not become ready",
    "details": {},
    "recovery": {
      "suggestedCommand": "sorage daemon start"
    }
  },
  "meta": {
    "requestId": "00000000-0000-4000-8000-000000000002"
  }
}
```

Before (`v0.1.5` / `EPIC-024`) — `sorage daemon restart --json` (two concatenated JSON objects with literal `"daemon"` requestId), `sorage daemon status --json` when no live daemon exists (`fail()` with literal `"daemon"` and missing `details`), and direct/internal `daemonStart` uninitialized fallback (misclassified as `DAEMON_UNAVAILABLE` with literal `"daemon"`):

```json
{
  "ok": true,
  "data": { "stopped": true },
  "meta": { "requestId": "daemon" }
}
{
  "ok": true,
  "data": { "started": true, "daemon": { "pid": 4242, "host": "127.0.0.1", "port": 46321, "startedAt": "2026-11-26T12:00:00.000Z", "version": "0.1.5", "installationId": "1f0ac9a0-0000-4000-8000-0000000000cc" } },
  "meta": { "requestId": "daemon" }
}
```

```json
{
  "ok": false,
  "error": {
    "code": "DAEMON_UNAVAILABLE",
    "message": "no live daemon record was found",
    "recovery": { "suggestedCommand": "sorage daemon start" }
  },
  "meta": { "requestId": "daemon" }
}
```

```json
{
  "ok": false,
  "error": {
    "code": "DAEMON_UNAVAILABLE",
    "message": "Sorage has not been initialized.",
    "recovery": { "suggestedCommand": "sorage init" }
  },
  "meta": { "requestId": "daemon" }
}
```

After (`ADR-0041` / `TASK-174`) — `sorage daemon restart --json` (one final envelope on stdout with per-invocation UUID), `sorage daemon status --json` when no live daemon exists (standard error envelope with `details: {}` and UUID `requestId`), and direct/internal `daemonStart` uninitialized fallback (aligned to `NOT_INITIALIZED` with `details: {}` and UUID `requestId`; CLI `sorage daemon start --json` continues hitting the unchanged `requireInitialized` gate in `apps/cli/src/cli-output.ts`, which emits `NOT_INITIALIZED` with `details: { expectedConfigPath }` per `INIT-012` / [section 4](#4-pre-initialization-gate)):

```json
{
  "ok": true,
  "data": {
    "started": true,
    "daemon": {
      "pid": 4242,
      "host": "127.0.0.1",
      "port": 46321,
      "startedAt": "2026-11-26T12:00:00.000Z",
      "version": "0.1.5",
      "installationId": "1f0ac9a0-0000-4000-8000-0000000000cc"
    }
  },
  "meta": {
    "requestId": "00000000-0000-4000-8000-000000000003"
  }
}
```

```json
{
  "ok": false,
  "error": {
    "code": "DAEMON_UNAVAILABLE",
    "message": "no live daemon record was found",
    "details": {},
    "recovery": {
      "suggestedCommand": "sorage daemon start"
    }
  },
  "meta": {
    "requestId": "00000000-0000-4000-8000-000000000004"
  }
}
```

```json
{
  "ok": false,
  "error": {
    "code": "NOT_INITIALIZED",
    "message": "Sorage has not been initialized.",
    "details": {},
    "recovery": {
      "suggestedCommand": "sorage init"
    }
  },
  "meta": {
    "requestId": "00000000-0000-4000-8000-000000000005"
  }
}
```

Client migration: update every `web --json` caller from top-level `url`, `daemonStarted`, `expiresAt`, and `note` to `data.url`, `data.daemonStarted`, `data.expiresAt`, and `data.note`, parse stderr as a standard CLI error envelope on non-zero exit, and pass `--json` explicitly wherever JSON output is expected from `sorage web` or `sorage daemon *` (including `daemon status` failure diagnostics). Installations carrying a pre-existing invalid `/` binding row should repair or remove it explicitly via `sorage project rebind <slug> --from <recorded-dir> --to <dir>` or `sorage project unbind <slug> --dir <recorded-dir>` (until repaired, a Project whose sole remaining binding is a legacy `/` row remains fail-closed in `checkExternalSource` on `revise --as <slug>`—which evaluates `workspaceRootOf(binding)`—and on `send` invoked from `cwd === "/"`, whereas `send` always evaluates normalized `cwd` regardless of `--as`).

#### 42.6.4 Boundary 3: `TASK-175` evidence-reuse boundary for `TASK-163` drills and metrics

Under [governance section 18.1](../governance/README.md#181-proportionate-verification-and-review) and [Gate M11](testing-and-acceptance.md#912-gate-m11-architecture-hardening-and-modernization-end-of-epic-022-epic-023-and-epic-024):

- **Always freshly executed on the exact combined `EPIC-025` candidate:** complete `make test` once (including frozen dependencies, check-first `test-prepare`, unit, single `package` double-build reproducibility and signed binary SHA-256, integration, contract including new Web/Daemon goldens, ordinary E2E covering applicable AJ-01–AJ-37 regressions and all updated Web `data.url` / 390px / 1280px / `axe-a11y` checks, and release `AJ-16`), `bun run check:sot`, `git diff --check`, fresh re-measurement of any performance metric whose measured inputs changed in `EPIC-025` (specifically Metric 1 and Metric 5 below), and verification of all seven `EPIC-025` outcomes and their [Closed findings](../deferred-feedback/README.md#closed-findings) records.
- **Conditionally reusable from `TASK-163` (`1723cfe807726d3f7f2792615aa1990dc72390b2`) only with explicit diff-verified unchanged inputs and recorded limitations:**
  - Authentic `v0.1.5` (`878ba9d`) schema-16 → schema-17 upgrade, guarded predecessor `STORAGE_SCHEMA_UNSUPPORTED` refusal, Format 1–5 restore with `ADR-0031` short Artifact IDs, matched-binary separate-home rollback, and all 12 schema-17 `EXPLAIN QUERY PLAN` plans — reusable only if `git diff 1723cfe..<combined-head>` confirms zero changes to SQLite migrations, migrator, read-admission, `known-schemas.ts`, backup snapshot codecs/restore/verify, and Vault marker/layout schemas, AND the fresh automated upgrade, Format 1–5 characterization, short-ID, and schema-17 query-plan suites pass inside `make test` on the combined candidate. Because `EPIC-025` changes non-storage code (`TASK-169`–`TASK-174`) and therefore produces a new compiled executable digest, reusing any `1723cfe` manual drill under [governance section 18.1](../governance/README.md#181-proportionate-verification-and-review) MUST record both the explicit domain-invariance justification (proving that the changed code paths cannot alter SQLite migrations, backup codecs, restore, or Vault marker/layout behavior) and the executable-digest difference as an explicit reuse limitation; any compiled-binary drill where that invariance cannot be established MUST be freshly re-run on the new binary.
  - Five `TASK-147` performance criteria (matching the metric names of [M11 qualification §2](../implementation-tips/m11-qualification.md#2-recorded-pre-work-baselines-head-f842225)) — evaluated per metric against `git diff 1723cfe..<combined-head>`:
    - **[Metric 1: SQLite opens and `BEGIN IMMEDIATE` write locks per CLI command](../implementation-tips/m11-qualification.md#21-metric-1-sqlite-opens-and-begin-immediate-write-locks-per-cli-command-task-151-target) (`send`, `revise`, `doctor`):** inputs include `migrator.ts` plus the `send`, `revise`, and `doctor` command/adapter paths (`projects.ts`, `workspace-identity.ts`, `project-commands.ts`, `import-policy.ts`, `handoff-command-ports.ts`, `doctor-checks-bindings.ts`). Because `TASK-169` modifies these paths, `TASK-175` MUST freshly re-measure Metric 1 across `send`, `revise`, and `doctor` on the combined candidate.
    - **[Metric 2: Handoff listing SQL statement count](../implementation-tips/m11-qualification.md#22-metric-2-handoff-listing-sql-statement-count-task-154-target):** inputs are `handoff-read-store.ts` `listPage` and schema-17 Handoff list indexes; reusable only if untouched.
    - **[Metric 3: Daemon `GET /api/v1/health` latency under slow `git push` and 64 MiB sweep](../implementation-tips/m11-qualification.md#23-metric-3-daemon-get-apiv1health-latency-under-slow-git-push-and-64-mib-sweep-task-153-target):** inputs are the daemon async backup/push and streaming sweep execution paths; reusable only if untouched.
    - **[Metric 4: Exchange `planRead` paged retrieval I/O over 10 MiB material](../implementation-tips/m11-qualification.md#24-metric-4-exchange-planread-paged-retrieval-io-over-10-mib-material-task-154-target):** inputs are the Exchange working store and `planRead` paths; reusable only if untouched.
    - **[Metric 5: Cold spawn latency of compiled `sorage exchange renew`](../implementation-tips/m11-qualification.md#25-metric-5-cold-spawn-latency-of-compiled-sorage-exchange-renew-task-159-target):** inputs include `apps/cli/src/main.ts`, `apps/cli/src/program.ts`, all statically reachable CLI bundle modules under `apps/cli/src/**` (including `web.ts`, `daemon-commands.ts`, `commands/runtime.ts`, `commands/setup.ts`, `cli-output.ts`), and the `exchange renew` path. Because `TASK-174` modifies reachable CLI bundle modules, `TASK-175` MUST freshly re-measure Metric 5 (10 cold spawns after 1 warm-up at or below 1,000 ms median plus zero daemon initialization) on the combined compiled candidate.
  - Any other drill or metric whose inputs change during implementation MUST likewise be freshly re-run rather than reused; every reused item MUST record the original `1723cfe` evidence, the diff audit proving unchanged domain inputs, and the explicit reuse limitation.

## 43. Aquarium service profile and Gul client contract, milestone M12

This section owns the normative M12 interface contract adopted by `TASK-177` under [accepted ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) and [required-specification section 25](required-specification.md#25-aquarium-service-profile-and-gul-client-contract-milestone-m12) (`SVC-001` through `SVC-014`). Sorage implements Interfaces I1, I2, and I3 of the external contract hosted in the Gul repository (`irootkernel/gul`), `docs/aquarium-interfaces/README.md`, "Aquarium interface set v1" (Rev 1.5.1, commit `4ee0450`, baseline `a53dd0f35e14e687559f7a7f0cc8e32e719ea712`) without making Gul or any ecosystem tool a source, build, test, or runtime dependency (`GEN-009`, `GEN-010`, `SVC-001`). Existing CLI, Installation API-token, browser-session, bundled Web UI, and MCP behavior remains unchanged throughout `EPIC-026`.

### 43.1 Transport feasibility probes and selection record

On 2026-12-16 `TASK-177` executed Probes A, B, and C strictly inside an exclusively created unique short temporary directory (`mkdtempSync("/private/tmp/sr177-")`) on the host macOS machine using the repository's pinned Bun toolchain (`/bin/sh scripts/toolchain.sh bun`), leaving `~/.sorage` and any host-installed `sorage` untouched and deleting only that unique temporary directory in `finally`.

- **Environment:** macOS `27.0.1` (`BuildVersion: 26A434`, `arm64`), pinned Bun `1.4.2`, single unprivileged host user.
- **Reproducible probe command:**

```sh
sw_vers && uname -m && /bin/sh scripts/toolchain.sh bun --version && /bin/sh scripts/toolchain.sh bun -e '
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import http from "node:http";
import { join } from "node:path";

const base = mkdtempSync("/private/tmp/sr177-");
const runDir = join(base, "run");
const sock = join(runDir, "daemon.sock");
const regFile = join(runDir, "not-a-socket");

try {
  mkdirSync(runDir, { mode: 0o700 });
  chmodSync(runDir, 0o700);
  const myUid = process.getuid!();

  const probeC: Record<string, unknown> = {};
  const server = http.createServer((req, res) => {
    const s = req.socket as unknown as Record<string, unknown>;
    probeC.incomingHost = req.headers.host;
    probeC.socketKeys = Object.keys(s).filter((k) => /cred|peer|uid|gid|pid/i.test(k));
    probeC.hasGetPeerCredentials = typeof s.getPeerCredentials === "function";
    probeC.hasRemoteUid = "remoteUid" in s;
    res.writeHead(200, { "content-type": "application/json" });
    res.end(JSON.stringify({ ok: true, host: req.headers.host }));
  });

  await new Promise<void>((resolve) => server.listen(sock, resolve));
  chmodSync(sock, 0o600);

  const dirStat = lstatSync(runDir);
  const sockStat = lstatSync(sock);
  const dirMode = dirStat.mode & 0o777;
  const sockMode = sockStat.mode & 0o777;

  const probeA = await new Promise<Record<string, unknown>>((resolve, reject) => {
    const req = http.request({ socketPath: sock, path: "/aquarium/v1/describe", headers: { Host: "localhost" } }, (res) => {
      let body = "";
      res.on("data", (c) => (body += c));
      res.on("end", () => resolve({ status: res.statusCode, body: JSON.parse(body) }));
    });
    req.on("error", reject);
    req.end();
  });

  chmodSync(runDir, 0o755);
  const unsafeDirMode = lstatSync(runDir).mode & 0o777;
  chmodSync(runDir, 0o700);

  chmodSync(sock, 0o644);
  const unsafeSockMode = lstatSync(sock).mode & 0o777;
  chmodSync(sock, 0o600);

  writeFileSync(regFile, "x", { mode: 0o600 });
  const regularFileStat = lstatSync(regFile);
  unlinkSync(regFile);

  await new Promise<void>((resolve) => server.close(() => resolve()));
  if (existsSync(sock)) unlinkSync(sock);

  const probeB = {
    dirModeOctal: dirMode.toString(8).padStart(4, "0"),
    sockModeOctal: sockMode.toString(8).padStart(4, "0"),
    dirOwnerMatches: dirStat.uid === myUid,
    sockOwnerMatches: sockStat.uid === myUid,
    sockIsSocket: sockStat.isSocket(),
    unsafeDirModeOctal: unsafeDirMode.toString(8).padStart(4, "0"),
    unsafeDirRefused: (unsafeDirMode & 0o077) !== 0,
    unsafeSockModeOctal: unsafeSockMode.toString(8).padStart(4, "0"),
    unsafeSockRefused: (unsafeSockMode & 0o077) !== 0,
    nonSocketRefused: !regularFileStat.isSocket(),
    crossUidConnectTested: false,
  };

  console.log(JSON.stringify({ bun: Bun.version, sockPathLen: Buffer.byteLength(sock), probeA, probeB, probeC, unlinked: !existsSync(sock) }, null, 2));
} finally {
  rmSync(base, { recursive: true, force: true });
}
console.log(JSON.stringify({ tempDirRemoved: !existsSync(base) }));
'
```

- **Observed JSON output:**

```json
{
  "bun": "1.4.2",
  "sockPathLen": 41,
  "probeA": {
    "status": 200,
    "body": { "ok": true, "host": "localhost" }
  },
  "probeB": {
    "dirModeOctal": "0700",
    "sockModeOctal": "0600",
    "dirOwnerMatches": true,
    "sockOwnerMatches": true,
    "sockIsSocket": true,
    "unsafeDirModeOctal": "0755",
    "unsafeDirRefused": true,
    "unsafeSockModeOctal": "0644",
    "unsafeSockRefused": true,
    "nonSocketRefused": true,
    "crossUidConnectTested": false
  },
  "probeC": {
    "incomingHost": "localhost",
    "socketKeys": ["_peername"],
    "hasGetPeerCredentials": false,
    "hasRemoteUid": false
  },
  "unlinked": true
}
{"tempDirRemoved":true}
```

- **Observed results summary:**

| Probe | Result | Implication |
|---|---|---|
| Probe A (`node:http` UDS listen + HTTP/1.1) | Pass: listened on `<mkdtemp>/run/daemon.sock` (`sockPathLen: 41` <= 103-byte macOS `sun_path` limit), `GET /aquarium/v1/describe` with `Host: localhost` returned HTTP `200` and `{"ok":true,"host":"localhost"}`, `server.close()` (with guarded `unlinkSync`) removed the socket (`unlinked: true`, `tempDirRemoved: true`) | Primary `uds` transport is feasible on pinned Bun `1.4.2` and macOS |
| Probe B (permissions & foreign-perm startup check) | Pass for local permissions and startup predicates: `dirModeOctal: "0700"`, `sockModeOctal: "0600"`, `dirOwnerMatches: true`, `sockOwnerMatches: true`, `sockIsSocket: true`, `unsafeDirModeOctal: "0755"` (`unsafeDirRefused: true`), `unsafeSockModeOctal: "0644"` (`unsafeSockRefused: true`), and regular file (`nonSocketRefused: true`). **Limit:** Direct cross-UID connect denial was **not runtime-tested** (`crossUidConnectTested: false`) because this host test environment has a single unprivileged OS account with no second account or privilege escalation | Same-UID confinement relies on macOS POSIX `0700`/`0600` kernel enforcement plus daemon startup ownership/mode/socket-type refusal; cross-UID runtime refusal is explicitly recorded as environment-limited rather than claimed as runtime proof |
| Probe C (peer credentials in Bun `1.4.2`) | Absent: `IncomingMessage.socket` exposes only `socketKeys: ["_peername"]`, `hasGetPeerCredentials: false`, and `hasRemoteUid: false` (zero native `LOCAL_PEERCRED` / `getpeereid` / peer-UID APIs without native C addons or FFI) | `describe.peer_check` MUST be `"path-permissions"` (Interface Set v1 §3.1), never `"uid"` |

- **Selected transport:** **`uds`** at `<SORAGE_HOME>/run/daemon.sock` with `peer_check: "path-permissions"`. No new configuration key is added to `config.yaml` or `config.schema.json` because `<SORAGE_HOME>/run/daemon.sock` honors `SORAGE_HOME` automatically and stays compact under the 103-byte macOS `sun_path` ceiling.

### 43.2 Selected UDS transport and recorded `loopback-credential` fallback branch

Under review items `R3-13`, `R1-10`, and `R2-12`, both transport branches carry explicit acceptance contracts. `EPIC-026` implements and qualifies the selected **`uds`** branch; the **`loopback-credential`** branch is recorded normatively in case a future runtime cannot support UDS.

#### Selected branch (`uds` — implemented by `TASK-178`, qualified by `TASK-183`)

- **Socket path and bounds:** `<SORAGE_HOME>/run/daemon.sock`. Startup resolves `runDir` (`<SORAGE_HOME>/run`) and checks `Buffer.byteLength(socketPath, "utf8") <= 103` before acquiring `run/daemon.lock` or binding either listener; a path exceeding 103 UTF-8 bytes fails closed at startup with `CONFIG_INVALID` and recovery naming a shorter `SORAGE_HOME`.
- **Owner-only `run/` validation BEFORE `daemon.lock`, stale-socket cleanup AFTER `daemon.lock`, and existing-home compatibility:** Because pre-M12 `sorage init` (`packages/adapters/src/init-ports.ts`) and `acquireLock` (`packages/adapters/src/lockfile.ts`) create `run/` with default `0755` under umask `022`, `TASK-178` MUST update `sorage init` / `ensureRunDir` to create `run/` with `0700`, and daemon startup MUST create `run/` with `0700` when absent and validate `lstatSync(runDir)` (real directory, `uid === process.getuid()`, `(mode & 0o077) === 0`) **BEFORE** calling `acquireLock` for `run/daemon.lock` (failing closed with `CONFIG_INVALID` before writing any lockfile if `run/` is unsafe or foreign-owned). **AFTER** acquiring `daemon.lock` (which proves no live daemon holds the home) and opening storage, startup inspects any pre-existing `daemon.sock` via `lstatSync`: it refuses to start with `CONFIG_INVALID` if the entry is not a socket (`!stat.isSocket()`), if `uid !== process.getuid()`, or if `(mode & 0o077) !== 0`; only a verified owner-only stale socket is unlinked before `server.listen(socketPath)`. Immediately upon bind, the daemon sets `chmodSync(socketPath, 0o600)` and verifies `lstatSync(socketPath)` confirms `isSocket()`, `uid === process.getuid()`, and `(mode & 0o077) === 0`. **Operational compatibility and recovery:** pre-existing installations created before M12 with `0755` `run/` (or a `SORAGE_HOME` whose `run/daemon.sock` exceeds 103 UTF-8 bytes) fail closed at daemon startup with `CONFIG_INVALID` and explicit recovery (`chmod 0700 <SORAGE_HOME>/run`, or a shorter `SORAGE_HOME`) rather than silently weakening permissions; `TASK-178` and `AJ-38` test both fresh homes and pre-existing `0755` / overlong-home refusal and recovery.
- **Discovery and shutdown:** Once both the loopback TCP listener and the UDS listener are bound, the daemon writes `run/daemon.json` atomically carrying `{pid, host, port, socketPath, startedAt, version, installationId}`. During graceful drain (`SEC-015`), new non-`GET`/`HEAD` requests on BOTH listeners return `423 SERVICE_PAUSED`, in-flight requests across BOTH listeners finish within the drain budget, both listeners close, `daemon.sock` is unlinked cleanly, `run/daemon.json` is removed, and `daemon.lock` is released.
- **`client` authenticated context and portless `Host` gate:** Every connection arriving on the UDS listener is tagged at listener level as `AuthenticatedContext { kind: "client" }` (never derived from any HTTP header). Before routing, UDS requests MUST carry `Host: localhost` (case-insensitive, portless); any missing, empty, port-qualified (`localhost:46321`), IP-literal, or foreign `Host` value fails before routing with `421 HOST_NOT_ALLOWED`. UDS requests require no `Authorization` header (a stray `Authorization` header never upgrades a UDS connection to `api-token` or `session`). Every `local_only` operation (including `POST /api/v1/handoffs/import-path`, `POST /api/v1/handoffs/upload`, `POST /api/v1/handoffs/{id}/revise` `ReviseByPath` and `ReviseUpload` shapes, `POST /api/v1/handoffs/{id}/artifact/reveal`, `POST /api/v1/vault/move`, `POST /api/v1/token/rotate`, `POST /api/v1/session`, `POST /api/v1/projects`, `POST /api/v1/projects/{id}/bindings`, `DELETE /api/v1/projects/{id}/bindings/{bindingId}`, `POST /api/v1/projects/resolve`, and `GET /api/v1/diagnostics`) MUST be refused on the `client` context before any effect with `403 FORBIDDEN_ACTOR`. Every non-`local_only` route keeps its existing explicit actor (`as`/`asUser`), precondition, idempotency, and security-header (`SEC-018`) rules. Loopback TCP connections never receive the `client` context and retain the exact port-bound `Host` allowlist (`SEC-017`), `api-token`, and `session` behavior unchanged.

#### Recorded fallback branch (`loopback-credential` — inactive under Probe A/C)

If a future runtime or platform requires `loopback-credential` instead of `uds`:

- **Dedicated revocable credential:** The daemon issues and stores a dedicated client token (≥32 CSPRNG random bytes encoded base64url, compared in constant time via `timingSafeEqual`) at `<SORAGE_HOME>/state/client-token` with `0600` permissions (outside `config.yaml`, never logged, never exposed to browsers).
- **Client acquisition and independent revocation:** The local same-UID client acquires the credential by reading `<SORAGE_HOME>/state/client-token` directly on the Mac. Revoking or rotating the client token invalidates only `client` bearer sessions while leaving `<SORAGE_HOME>/state/api-token` working for CLI callers; rotating `state/api-token` via `sorage token rotate --as-user` invalidates browser sessions without silently breaking or sharing material with `state/client-token`.
- **Loopback enforcement and boundary:** Requests presenting `Authorization: Bearer <client-token>` on loopback pass the ordinary port-bound loopback `Host` allowlist (`SEC-017`), receive `AuthenticatedContext { kind: "client" }`, and MUST be refused before effect (`403 FORBIDDEN_ACTOR`) on **both** every `local_only` operation AND every `admin_config` (administrative, configuration, and path) operation, verified by explicit negative acceptance checks (separate from selected UDS D33 Mac-local `admin_config`). Presenting `state/api-token` as a client credential is rejected by Gul's registration policy and never shares the client token's revocation lifecycle, while CLI calls using `state/api-token` keep full loopback CLI access.

### 43.3 Complete operation and request-shape classification

Every existing `/api/v1` route in `apps/daemon/src/`, every M12 route, and no-route `backup.restore` is classified below. This table is the sole authority for `TASK-179`'s manifest generation and remote-scope contract gate: an entry is `remote: true` if and only if it belongs to Master's approved D16 remote set, with `diagnostics.get` narrowed to `local_only` (`R3-11`) and `handoff.upload` / `handoff.revise.upload` classified `local_only` under Master's 2026-12-16 Item 14 Option A decision (`R2-10`, `R3-03`). No manifest may widen `remote: true` beyond these rows.

#### Item 14 (`R2-10`, `R3-03`) Option A disposition

Under Master's 2026-12-16 decision (recorded in Interface Set v1 §12 item 14), Handoff compose and file upload (`WEB-007`, `WEB-008`, `WEB-019`) do NOT move to Gul and stay outside D16 (`handoff.upload` and `handoff.revise.upload` are `local_only`, `remote: false`). In M13 (`TASK-184`, [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13), [section 45.2](#452-removed-cli-command-static-routes-session-exchange-and-web-only-upload-routes) and [section 45.3](#453-preserved-daemon-manifest-and-openapi-delta-error-code-stability-and-compatibility-boundaries)), `TASK-185` retires `handoff.upload` (`POST /api/v1/handoffs/upload`) and `handoff.revise.upload` (multipart `POST /api/v1/handoffs/{id}/revise`) alongside `session.exchange` and the bundled Web UI (Path A, manifest `74 → 71`), while Handoff authoring stays on CLI/MCP (`sorage send`/`handoff_send`, `sorage revise`/`handoff_revise`) and loopback `POST /api/v1/handoffs/import-path` (which supports JSON `body` and `path`), and Memo multipart (`MemoAddMultipart`, `MemoUpdateMultipart`) remains intact.

#### Complete route and shape table

| `id` | `operation` | `shape` | Method & Path | `class` | `remote` | `actor` | `idempotency` | `preconditions` | `effects` | `body` / `response` | Headers (`req` / `res`) |
|---|---|---|---|---|---|---|---|---|---|---|---|
| `runtime.identity` | — | — | `GET /api/v1/health` | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `runtime.readiness` | — | — | `GET /api/v1/readiness` | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `runtime.version` | — | — | `GET /api/v1/version` | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `runtime.status` | — | — | `GET /api/v1/runtime/status` | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `runtime.changes` | — | — | `GET /api/v1/changes` (M12 `TASK-182`) | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `runtime.reload` | — | — | `POST /api/v1/runtime/reload` | `admin_config` | `false` | `user` | `natural` | — | — | `none` / `json` | — / — |
| `runtime.restart` | — | — | `POST /api/v1/runtime/restart` | `admin_config` | `false` | `user` | `none` | — | — | `none` / `json` | — / — |
| `diagnostics.get` | — | — | `GET /api/v1/diagnostics` (`R3-11` narrowed) | `local_only` | `false` | — | — | — | `["active-probe"]` | `none` / `json` | — / — |
| `session.exchange` | — | — | `POST /api/v1/session` | `local_only` | `false` | — | — | — | — | `json` / `json` | — / — |
| `token.rotate` | — | — | `POST /api/v1/token/rotate` | `local_only` | `false` | — | — | — | — | `none` / `json` | — / — |
| `config.get` | — | — | `GET /api/v1/config` | `read` | `true` | — | — | — | — | `none` / `json` | — / `["ETag"]` |
| `config.update` | — | — | `PUT /api/v1/config` | `admin_config` | `false` | `user` | `none` | `[{in:"header",name:"If-Match"},{in:"body",name:"expectedRevision"} (optional)]` | — | `json` / `json` | `["If-Match"]` / `["ETag"]` |
| `config.validate` | — | — | `POST /api/v1/config/validate` | `read` | `false` | — | — | — | — | `none` / `json` | — / — |
| `vault.status` | — | — | `GET /api/v1/vault/status` | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `vault.verify` | — | — | `POST /api/v1/vault/verify` | `read_with_effect` | `false` | — | `natural` | — | `["active-probe"]` | `none` / `json` | — / — |
| `vault.move` | — | — | `POST /api/v1/vault/move` | `local_only` | `false` | — | — | — | — | `json` / `json` | — / — |
| `backup.status` | — | — | `GET /api/v1/backup/status` (side-effect-free read path required before passive polling) | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `backup.run` | — | — | `POST /api/v1/backup/run` | `admin_config` | `false` | `user` | `key-optional` | — | `["network"]` | `none` / `json` | `["Idempotency-Key"]` / — |
| `backup.verify` | — | — | `POST /api/v1/backup/verify` | `read_with_effect` | `false` | — | `natural` | — | `["active-probe"]` | `none` / `json` | — / — |
| `backup.enable` | — | — | `POST /api/v1/backup/enable` | `admin_config` | `false` | `user` | `natural` | — | — | `json` / `json` | — / — |
| `backup.disable` | — | — | `POST /api/v1/backup/disable` | `admin_config` | `false` | `user` | `natural` | — | — | `json` / `json` | — / — |
| `backup.enable_push` | — | — | `POST /api/v1/backup/enable-push` | `admin_config` | `false` | `user` | `natural` | — | — | `json` / `json` | — / — |
| `backup.disable_push` | — | — | `POST /api/v1/backup/disable-push` | `admin_config` | `false` | `user` | `natural` | — | — | `json` / `json` | — / — |
| `backup.restore` | — | — | None (CLI-only `sorage backup restore`) | `local_only` | `false` | — | — | — | — | — | — / — |
| `project.list` | — | — | `GET /api/v1/projects` | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `project.get` | — | — | `GET /api/v1/projects/{id}` | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `project.create` | — | — | `POST /api/v1/projects` | `local_only` | `false` | — | — | — | — | `json` / `json` | — / — |
| `project.rename` | — | — | `PATCH /api/v1/projects/{id}` | `admin_config` | `false` | `either` | `natural` | — | — | `json` / `json` | — / — |
| `project.archive` | — | — | `POST /api/v1/projects/{id}/archive` | `admin_config` | `false` | `user` | `natural` | — | — | `none` / `json` | — / — |
| `project.unarchive` | — | — | `POST /api/v1/projects/{id}/unarchive` | `admin_config` | `false` | `user` | `natural` | — | — | `none` / `json` | — / — |
| `project.bind` | — | — | `POST /api/v1/projects/{id}/bindings` | `local_only` | `false` | — | — | — | — | `json` / `json` | — / — |
| `project.unbind` | — | — | `DELETE /api/v1/projects/{id}/bindings/{bindingId}` | `local_only` | `false` | — | — | — | — | `json` / `json` | — / — |
| `project.resolve` | — | — | `POST /api/v1/projects/resolve` | `local_only` | `false` | — | — | — | — | `json` / `json` | — / — |
| `handoff.list` | — | — | `GET /api/v1/handoffs` | `read` | `true` | `either` | — | — | — | `none` / `json` | — / — |
| `handoff.get` | — | — | `GET /api/v1/handoffs/{id}` | `read` | `true` | `either` | — | — | — | `none` / `json` | — / — |
| `handoff.artifact` | — | — | `GET /api/v1/handoffs/{id}/artifact` | `read` | `true` | `either` | — | — | — | `none` / `json` | — / — |
| `handoff.content` | — | — | `GET /api/v1/handoffs/{id}/artifact/content` | `read_with_effect` | `true` | `either` | `none` | — | `["first-fetch","read-receipt"]` | `none` / `stream` | `["Range","If-Range"]` / `["ETag","Content-Range","Accept-Ranges","Content-Disposition"]` |
| `handoff.comment.get` | — | — | `GET /api/v1/handoffs/{id}/comment` | `read` | `true` | `either` | — | — | — | `none` / `json` | — / — |
| `handoff.review_note.get` | — | — | `GET /api/v1/handoffs/{id}/review-note` | `read` | `true` | `either` | — | — | — | `none` / `json` | — / — |
| `handoff.events` | — | — | `GET /api/v1/handoffs/{id}/events` | `read` | `true` | `either` | — | — | — | `none` / `json` | — / — |
| `handoff.import_path` | — | — | `POST /api/v1/handoffs/import-path` | `local_only` | `false` | `either` | `key-optional` | — | — | `json` / `json` | `["Idempotency-Key"]` / — |
| `handoff.upload` | — | — | `POST /api/v1/handoffs/upload` (Item 14 Option A) | `local_only` | `false` | `user` | `key-optional` | — | — | `stream` / `json` | `["Idempotency-Key"]` / — |
| `handoff.artifact.reveal` | — | — | `POST /api/v1/handoffs/{id}/artifact/reveal` | `local_only` | `false` | — | — | — | — | `none` / `json` | — / — |
| `handoff.comment.set` | — | — | `PUT /api/v1/handoffs/{id}/comment` | `action` | `false` | `either` | `none` | `[{in:"body",name:"expectedRevision"},{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | — / — |
| `handoff.processing.start` | — | — | `POST /api/v1/handoffs/{id}/processing/start` | `action` | `false` | `either` | `none` | `[{in:"body",name:"expectedRevision"},{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | — / — |
| `handoff.processing.complete` | — | — | `POST /api/v1/handoffs/{id}/processing/complete` | `action` | `false` | `either` | `none` | `[{in:"body",name:"expectedRevision"},{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | — / — |
| `handoff.review_note.set` | — | — | `PUT /api/v1/handoffs/{id}/review-note` | `action` | `false` | `either` | `none` | `[{in:"body",name:"targetRevision"},{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | — / — |
| `handoff.review_note.withdraw` | — | — | `POST /api/v1/handoffs/{id}/review-note/withdraw` | `action` | `false` | `project` | `none` | `[{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | — / — |
| `handoff.review_note.remove` | — | — | `DELETE /api/v1/handoffs/{id}/review-note` | `destructive` | `true` | `user` | `none` | `[{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | — / — |
| `handoff.revise.upload` | `handoff.revise` | `{content_type:"multipart/form-data",variant:"ReviseUpload"}` | `POST /api/v1/handoffs/{id}/revise` | `local_only` | `false` | `either` | `key-optional` | `[{in:"body",name:"expectedRowVersion"} (fresh; replay precedes)]` | — | `stream` / `json` | `["Idempotency-Key"]` / — |
| `handoff.revise.path` | `handoff.revise` | `{content_type:"application/json",variant:"ReviseByPath"}` | `POST /api/v1/handoffs/{id}/revise` | `local_only` | `false` | `either` | `key-optional` | `[{in:"body",name:"expectedRowVersion"} (fresh; replay precedes)]` | — | `json` / `json` | `["Idempotency-Key"]` / — |
| `handoff.revise.no_change` | `handoff.revise` | `{content_type:"application/json",variant:"ReviseNoChange"}` | `POST /api/v1/handoffs/{id}/revise` | `action` | `false` | `either` | `key-optional` | `[{in:"body",name:"expectedRowVersion"} (fresh; replay precedes)]` | — | `json` / `json` | `["Idempotency-Key"]` / — |
| `handoff.accept` | — | — | `POST /api/v1/handoffs/{id}/accept` | `action` | `true` | `either` | `none` | `[{in:"body",name:"expectedRevision"},{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | — / — |
| `handoff.decline` | — | — | `POST /api/v1/handoffs/{id}/decline` | `action` | `true` | `either` | `none` | `[{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | — / — |
| `handoff.withdraw` | — | — | `POST /api/v1/handoffs/{id}/withdraw` | `action` | `false` | `either` | `none` | `[{in:"body",name:"expectedRowVersion"} (optional)]` | — | `json` / `json` | — / — |
| `handoff.pin` | — | — | `POST /api/v1/handoffs/{id}/pin` | `action` | `true` | `user` | `none` | `[{in:"body",name:"expectedRowVersion"} (optional)]` | — | `json` / `json` | — / — |
| `handoff.unpin` | — | — | `POST /api/v1/handoffs/{id}/unpin` | `action` | `true` | `user` | `none` | `[{in:"body",name:"expectedRowVersion"} (optional)]` | — | `json` / `json` | — / — |
| `handoff.archive` | — | — | `POST /api/v1/handoffs/{id}/archive` | `action` | `true` | `user` | `none` | `[{in:"body",name:"expectedRowVersion"} (optional)]` | — | `json` / `json` | — / — |
| `handoff.unarchive` | — | — | `POST /api/v1/handoffs/{id}/unarchive` | `action` | `true` | `user` | `none` | `[{in:"body",name:"expectedRowVersion"} (optional)]` | — | `json` / `json` | — / — |
| `handoff.deletion_request` | — | — | `POST /api/v1/handoffs/{id}/deletion-request` | `action` | `true` | `either` | `none` | `[{in:"body",name:"expectedRowVersion"} (optional)]` | — | `json` / `json` | — / — |
| `handoff.deletion_approve` | — | — | `POST /api/v1/handoffs/{id}/deletion-approve` | `destructive` | `true` | `user` | `key-optional` | `[{in:"body",name:"expectedRowVersion"} (fresh; replay precedes)]` | — | `json` / `json` | `["Idempotency-Key"]` / — |
| `handoff.deletion_reject` | — | — | `POST /api/v1/handoffs/{id}/deletion-reject` | `destructive` | `true` | `user` | `none` | `[{in:"body",name:"expectedRowVersion"} (optional)]` | — | `json` / `json` | — / — |
| `memo.list` | — | — | `GET /api/v1/memos` | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `memo.get` | — | — | `GET /api/v1/memos/{id}` | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `memo.add` | `memo.add` | `{content_type:"application/json",variant:"MemoAddJson"}` | `POST /api/v1/memos` | `action` | `true` | `user` | `key-replay-only` | — | — | `json` / `json` | `["Idempotency-Key","Idempotency-Mode"]` / — |
| `memo.add.multipart` | `memo.add` | `{content_type:"multipart/form-data",variant:"MemoAddMultipart"}` | `POST /api/v1/memos` | `action` | `true` | `user` | `key-replay-only` | — | — | `stream` / `json` | `["Idempotency-Key","Idempotency-Mode"]` / — |
| `memo.update` | `memo.update` | `{content_type:"application/json",variant:"MemoUpdateJson"}` | `PATCH /api/v1/memos/{id}` | `action` | `true` | `user` | `key-replay-only` | `[{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | `["Idempotency-Key","Idempotency-Mode"]` / — |
| `memo.update.multipart` | `memo.update` | `{content_type:"multipart/form-data",variant:"MemoUpdateMultipart"}` | `PATCH /api/v1/memos/{id}` | `action` | `true` | `user` | `key-replay-only` | `[{in:"body",name:"expectedRowVersion"}]` | — | `stream` / `json` | `["Idempotency-Key","Idempotency-Mode"]` / — |
| `memo.done` | — | — | `POST /api/v1/memos/{id}/done` | `action` | `true` | `user` | `key-replay-only` | `[{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | `["Idempotency-Key","Idempotency-Mode"]` / — |
| `memo.dismiss` | — | — | `POST /api/v1/memos/{id}/dismiss` | `action` | `true` | `user` | `key-replay-only` | `[{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | `["Idempotency-Key","Idempotency-Mode"]` / — |
| `memo.reopen` | — | — | `POST /api/v1/memos/{id}/reopen` | `action` | `true` | `user` | `key-replay-only` | `[{in:"body",name:"expectedRowVersion"}]` | — | `json` / `json` | `["Idempotency-Key","Idempotency-Mode"]` / — |
| `channel.list` | — | — | `GET /api/v1/channels` (M12 `TASK-181`) | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `channel.get` | — | — | `GET /api/v1/channels/{channel}` (M12 `TASK-181`) | `read` | `true` | — | — | — | — | `none` / `json` | — / — |
| `channel.messages` | — | — | `GET /api/v1/channels/{channel}/messages` (M12 `TASK-181`) | `read` | `true` | — | — | — | — | `none` / `json` | — / — |

Precondition, idempotency, and multi-shape notes: (1) `handoff.pin`, `handoff.unpin`, `handoff.archive`, and `handoff.unarchive` each append a domain event and increment `rowVersion` on every call (`packages/core/src/handoff/retention-commands.ts`), so their `idempotency` is `"none"` (re-read after ambiguity, never resend unchanged) with optional `expectedRowVersion` enforcement; `handoff.withdraw`, `handoff.deletion_request`, and `handoff.deletion_reject` likewise enforce optional `expectedRowVersion`, while `handoff.review_note.withdraw` accepts strictly the recipient Project (`actor: "project"`, `REV-016`) with required `expectedRowVersion`. (2) `handoff.import_path`, `handoff.upload`, `handoff.revise.upload`, and `handoff.revise.path` retain accurate `key-optional` and `Idempotency-Key` metadata even though their `class` is `local_only`; on `handoff.revise.*` and `handoff.deletion_approve`, matching `Idempotency-Key` receipt replay precedes fresh `expectedRowVersion` validation (`API-012`), while fresh execution requires `expectedRowVersion`. (3) `backup.status` currently calls `drainAtStart()` in `apps/daemon/src/routes/ops-routes.ts`; before exposing `GET /api/v1/backup/status` as a passive pollable `read`, `TASK-179` (or `TASK-178` for `client`) MUST serve it via a side-effect-free read path (no `drainAtStart`, intent activation, GC, or cache sweep), verified by a pending-work integration test. (4) For `POST /api/v1/handoffs/{id}/revise` (`SVC-006`), the two `application/json` variants are mutually exclusive by body fields alone: `ReviseByPath` requires string `path`, allows optional boolean `allowExternalSource`, and forbids `noChange` and `reason`; `ReviseNoChange` requires literal `noChange: true` and string `reason`, and forbids `path` and `allowExternalSource`; `ReviseUpload` requires `multipart/form-data` with a file part. Refusal with `CONFIG_INVALID` (HTTP 422) for shape ambiguity is scoped strictly to `POST /api/v1/handoffs/{id}/revise` (matching 0 or >1 declared shapes) and unsupported `Content-Type` values on multi-shape routes, explicitly preserving Memo routes' mandatory native bounded fatal UTF-8 decoding and `422 MEMO_INVALID_INPUT` / `413 MEMO_TOO_LARGE` validation on malformed UTF-8, invalid JSON, closed-schema violations, or bound overflows. Static Web asset routes (`/`, `/assets/app.css`, `/assets/app.js`) are bundled Web shell routes outside `/api/v1`, not declared in the `/api/v1` manifest, and remain loopback-only until `EPIC-027`.

#### Per-operation list continuation (`R1-41`)

Each list endpoint declares its exact item array path, request continuation parameter, and response continuation field, explicitly separate from Handoff `updatedSince` time filtering and from the `GET /api/v1/changes` polling marker:

| Operation | Item array path | Request paging parameters | Response continuation | Distinct from |
|---|---|---|---|---|
| `handoff.list` (`GET /api/v1/handoffs`) | `data.handoffs` (NOTE: NOT `data.items`) | `cursor`, `limit` | `data.nextCursor` (`string \| null`, filter-bound; mismatch fails `422 CURSOR_INVALID`) | Inclusive `updatedSince` / `updatedUntil` date filters and `GET /api/v1/changes` |
| `memo.list` (`GET /api/v1/memos`) | `data.items` | `cursor`, `limit` (M15: positive safe integer, no `200` max; default `ui.defaultPageSize`) | `data.nextCursor` (`string \| null`, scope/filter-bound; no total count) | `GET /api/v1/changes` |
| `channel.list` (`GET /api/v1/channels`, new in M12 `TASK-181`) | `data.items` | `cursor`, `limit` (default `50`, min `1`; M15: no `200` max) | `data.nextCursor` (`string \| null`, filter-bound to `state`; mismatch fails `422 CURSOR_INVALID`) | `GET /api/v1/changes` |
| `channel.messages` (`GET /api/v1/channels/{channel}/messages`, new in M12 `TASK-181`) | `data.items` | `after` (last observed integer `seq`), `limit` (omitted uses `ui.defaultPageSize`, factory default `50`; M15: positive safe integer, no `200` max) | Natural sequence continuation via last item's `seq` (no opaque cursor; Sorage's normative `CHN-006` continuation contract under `R1-41` and governance section 21) | `GET /api/v1/changes` |
| `handoff.events` (`GET /api/v1/handoffs/{id}/events`) | `data` (bare JSON array `HandoffEventView[]`, NOT `data.events`) | Optional `limit` (M15 `TASK-200`: default `50`, positive safe integer, no upper ceiling; `maxItems: 50` removed) | None | `GET /api/v1/changes` |
| `project.list` (`GET /api/v1/projects`) | `data` (bare JSON array `ListedProject[]`, NOT `data.projects`) | None (legacy unbounded default documented and deprecated per Interface Set v1 §3.3; kept as-is for existing callers and not described as bounded) | None | `GET /api/v1/changes` |

### 43.4 Describe, operation manifest, OpenAPI 3.1, and digest byte rules (`R1-19`)

- **`GET /aquarium/v1/describe` (`TASK-179`, `SVC-004`):** Served on both the UDS (`client` context, portless `Host: localhost`) and loopback TCP (authenticated with `api-token` or `session`, port-bound `Host`) listeners with `SEC-018` headers and no cookies. Returns the raw Aquarium discovery document (`schema: "aquarium.describe/v1"`, NOT wrapped in `sorage.envelope/v1`, per Interface Set v1 §3.2):
  - `tool: "sorage"`, `tool_version`: current `SORAGE_VERSION` (e.g. `"v0.1.7"` or semver string), `instance_id`: Installation UUID (`installationId`), `peer_check: "path-permissions"`.
  - `api`: `[{ "base": "/api/v1", "contract": "openapi-3.1", "digest": "sha256:<64-lowercase-hex>", "envelope": "sorage.envelope/v1" }]`.
  - `manifest: "/aquarium/v1/operations"`.
  - `events`: `[{ "mode": "poll", "scope": "tool", "operation": "runtime.changes", "marker": "data.marker" }]` (until `TASK-182` adds `GET /api/v1/changes`, `TASK-179` emits `operation: "handoff.list", marker: "updatedSince"` and `TASK-182` switches it to `runtime.changes`).
  - `required_headers: []`, `capabilities`: `["handoffs", "memos"]` in `TASK-179` extended to `["handoffs", "memos", "channels.read"]` in `TASK-181` (and extended additively to `["handoffs", "memos", "channels.read", "context_refs"]` in M14 `TASK-192`; see [section 44.7](#447-cli-mcp-and-daemon-http-explicit-carriers-d13-r1-28-openapi-31-capabilities)), `content_origins: []`.
- **`GET /aquarium/v1/operations` (`TASK-179`, `TASK-180`, `SVC-005`) — closed `R1-34` schema:** Returns the raw Aquarium manifest containing **ONLY** the closed Interface Set v1 §5.1/§5.2 keys (`schema: "aquarium.operation-manifest/v1"`, `tool: "sorage"`, `api: "/api/v1"`, `operations: [...]`, `errors: [...]`, and within each operation only `id`, `method`, `path`—with `path` API-base-relative under `api: "/api/v1"` and both `method` and `path` omitted only for route-less `backup.restore`—`operation`, `shape`, `class`, `remote`, `actor`, `idempotency`, `preconditions`, `effects`, `body`, `response`, `request_headers`, `response_headers`), derived from the same single route-metadata source that constructs the daemon router and generates the tracked OpenAPI 3.1 document so routes, manifest, and OpenAPI cannot drift. The manifest JSON MUST NOT include `digest`, `sensitivity`, or any other unrecognized policy key, because unrecognized policy keys fail `R1-34`.
- **OpenAPI 3.1 generation and drift gate:** `TASK-179` generates one deterministic, repository-tracked single-file OpenAPI 3.1 JSON document for `/api/v1` (e.g. `docs/specs/schemas/openapi-v1.json`) carrying machine-readable per-field sensitivity via OpenAPI 3.1 extensions (e.g. `x-aquarium-sensitivity` on response schema properties matching [section 43.5](#435-field-sensitivity-classification-r3-09-r1-32)) plus a read-only `--check` verification wired into `make test-prepare` / `make test-contract` (following the `build:web -- --check` discipline of `ADR-0041`) that fails when the tracked OpenAPI file, the manifest, or the daemon router disagree.
- **Digest byte rules (`R1-19`, Interface Set v1 §9.1):**
  - `describe.api[0].digest` MUST be `sha256:<64-lowercase-hex>` computed directly over the exact raw bytes of the committed single-file OpenAPI 3.1 JSON document (including whitespace, OpenAPI sensitivity extensions, and trailing newline), matching Interface Set v1 §9.1's single-file rule.
  - Because `GET /aquarium/v1/operations` carries routing classes, `remote` flags, `effects`, `preconditions`, `idempotency`, and `errors[]` under closed `R1-34` keys (with NO embedded `digest` field), Gul pins the manifest **externally** via `sha256:<64-lowercase-hex>` computed over the exact raw response bytes of `GET /aquarium/v1/operations` (Interface Set v1 §9.1) so any policy-only or error-table change alters the raw manifest SHA-256 and cannot pass an unchanged pin; Sorage's contract suite pins both the deterministic OpenAPI bytes and the deterministic manifest response bytes.

### 43.5 Field sensitivity classification (`R3-09`, `R1-32`)

Under `R3-09`, `R1-32`, and Interface Set v1 §11, error filtering does not protect success response bodies. Every field returned by an approved `remote: true` read (including nested objects and array items) is classified into one of three sensitivity levels: `remote_safe` (structured metadata/IDs safe for remote display), `remote_untrusted_text` (user/agent-authored content safe for remote display ONLY when rendered as inert, escaped text with no raw HTML or auto-fetched remote images), or `mac_only` (host paths, raw local config, installation internals, or native error strings that MUST stay on the Mac and MUST NOT cross the remote boundary). `TASK-179` publishes this classification for all existing remote reads in the tracked OpenAPI 3.1 extensions (`x-aquarium-sensitivity`), `TASK-181` extends it for Channel reads, and `TASK-182` extends it for `runtime.changes`.

| Operation | `mac_only` fields (MUST NOT cross remote boundary) | `remote_untrusted_text` fields (escaped/inert only) | `remote_safe` fields |
|---|---|---|---|
| `runtime.identity`, `runtime.readiness`, `runtime.version`, `runtime.status`, `runtime.changes` | `runtime.status`: `host`, `port` (keep host bind address/port on Mac if desired; non-path operational scalars `startedAt`, `restartRequired` are `remote_safe`) | None | `installationId`, `version`, `ready`, `daemon`, `startedAt`, `restartRequired`, `epoch`, `marker`, `domains.{handoffs,memos,channels}` |
| `project.list` (`data` is bare `ListedProject[]`) | None | `[].project.{displayName,description}` | `[].project.{id,slug,status,createdAt,updatedAt}`, `[].{bindingCount,unbound}` |
| `project.get` | `bindings[].directory` (host path), `bindings[].installationId` | `project.{displayName,description}` | `project.{id,slug,status,createdAt,updatedAt}`, `bindings[].{id,projectId,bindingKind,createdAt,updatedAt}` |
| `handoff.list`, `handoff.get` | `senderPathSnapshot` (host path snapshot), `senderWorkspaceKey` (machine/path-derived workspace key), `currentArtifact.storageKey` (Vault-relative storage path) | `title`, `currentArtifact.originalName` | `id`, `dispatchGroupId`, `supersedesHandoffId`, `senderKind`, `senderProjectId`, `senderProjectSlug`, `recipientProjectId`, `recipientProjectSlug`, `revision`, `rowVersion`, `reviewState`, `nextActors`, `read`, `processing`, `comment` (`RecipientCommentMetadata \| null`: `handoffId`, `purpose`, `active`, `authorKind`, `authorProjectId`, `targetRevision`, `createdAt`, `updatedAt`), `firstFetchedAt`, `reviewEngagedAt`, `pinned`, `archivedAt`, `deletedAt`, `currentArtifact.{id,mimeType,sizeBytes,sha256,materialized}`, `createdAt`, `updatedAt`, `pendingDeletionRequest`, `hasReviewNote`, `consecutiveNoChangeResolutions`, `nextCursor` |
| `handoff.artifact` | `artifact.storageKey` | `artifact.originalName` | `artifact.{id,mimeType,sizeBytes,sha256,materialized}` |
| `handoff.content` | None (streamed bytes only; never served inline as active HTML/SVG on Gul's origin) | Streamed body bytes (inert/escaped text for `.md`/`.txt`, attachment download for all other types and for `?disposition=attachment`) | Representation headers (`ETag`, `Content-Length`, `Content-Range`, `Accept-Ranges`, `Content-Type`, `Content-Disposition`) |
| `handoff.comment.get` (`RecipientComment \| null`) | None | `body` | `handoffId`, `purpose`, `active`, `authorKind`, `authorProjectId`, `targetRevision`, `createdAt`, `updatedAt` |
| `handoff.review_note.get` (`ReviewNoteView \| null`) | None | `body` | `handoffId`, `authorKind`, `authorProjectId`, `targetRevision`, `createdAt`, `updatedAt` (omits `purpose` and `active`) |
| `handoff.events` (`data` is bare `HandoffEventView[]`) | None | None | `[].{id,eventType,actorKind,actorId,rowVersion,createdAt}` |
| `memo.list` | None | `items[].{title,projectDisplayName,bodyPreview}` | `items[].{id,projectId,state,rowVersion,createdAt,updatedAt,closedAt,projectSlug,projectStatus,bodyPreviewTruncated}`, `nextCursor` |
| `memo.get` | None | `title`, `body` | `id`, `projectId`, `state`, `rowVersion`, `createdAt`, `updatedAt`, `createdBy`, `updatedBy`, `closedAt`, `closedBy` |
| `channel.list` (`TASK-181`) | None | `items[].{name,title,main}` | `items[].{id,state,createdAt,closedAt}`, `nextCursor` |
| `channel.get` (`TASK-181`) | None | `channel.{name,title,main}`, `channel.participants[].handle` | `channel.{id,state,participantCount,messageCount,unhandledCount,createdAt,closedAt}`, `channel.participants[].{role,addedAt,removedAt}` |
| `channel.messages` (`TASK-181`) | `items[].bodyPath` (absolute Vault file path for materialized file-backed bodies) | `items[].{from,to,ref,body,handleNote}` | `items[].{seq,kind,bodyPending,handled,handledAt,createdAt}` |
| `config.get` | `configFile` (host path), `yaml` (raw local file containing host paths), `config.vault.path`, `config.server.{host,port}`, `config.gitBackup.push.remote` (may carry local path or private remote URL) | `config.gitBackup.commit.messageTemplate` | `configRevision`, `etag`, `config.{schemaVersion,configRevision,installationId,artifact,handoff,gitBackup.{enabled,schedule,snapshot,largeArtifactWarningBytes,push.{enabled,branch}},ui,logging,gc}` |
| `vault.status` | `path` (host Vault path), `layoutProblems[]` (may contain local paths) | None | `marker.{type,schemaVersion,installationId,createdAt}`, `counts.{artifacts,stagedFiles,pendingIntents}`, `sizes.{artifactsBytes,stagingBytes}` |
| `backup.status` | `lastAttempt.failureMessage`, `lastSuccess.failureMessage`, `lastCommit.failureMessage`, `lastPush.failureMessage`, `lastFailure.failureMessage` (raw Git/local failure text across all five `BackupRunRow` slots that may contain host paths or URLs) | None | `schedule`, `nextDueAt`, `repositorySizeBytes`, and structured fields `{id,triggeredBy,startedAt,finishedAt,outcome,snapshotOutcome,commitOutcome,pushOutcome,commitSha,failureCode}` of `lastAttempt`, `lastSuccess`, `lastCommit`, `lastPush`, `lastFailure` |
| Any error envelope (`ok: false`) | `error.message`, `error.details`, `error.recovery`, `meta.requestId` (Interface Set v1 §2.4 D8 & §11: remote errors carry ONLY `{code, class, retryable}`; `meta.requestId` stays Mac-side audit only) | None | `error.code` (mapped against manifest `errors[]` to remote `{code, class, retryable}`) |

Note that `diagnostics.get`, `vault.verify`, `backup.verify`, and `config.validate` are all `remote: false` (with `diagnostics.get` `local_only`), so their host paths and raw findings never enter a remote response. From M14 (`TASK-192`, [section 44.6](#446-list-and-detail-dtos-verbatim-return-and-r3-09-browser-handle-boundary)), `handoff.list`, `handoff.get`, `memo.list`, and `memo.get` additionally expose `context_refs: string[]` marked `x-aquarium-sensitivity: "remote_safe"` with an `R3-09` note stating that Sorage returns references verbatim and Gul's `publicContextRefs` is the single browser handle boundary.

### 43.6 Static per-code error table (`TASK-180`, `SVC-008`)

`GET /aquarium/v1/operations` publishes `errors[]` covering all 76 symbolic error codes of `ERROR_CODES` (`API-011`, [section 15](#15-symbolic-error-codes)) with exact `code`, `http_status`, `action_class` (from Interface Set v1 §2.4's closed vocabulary), and `retryable` (from M15 `TASK-200` under [section 46.2](#462-http-streamed-vs-buffered-routes-and-error-code-delta-76---74), `ARTIFACT_TOO_LARGE` and `CHN_TOO_LARGE` retire for `74` codes). Exactly four safe transient codes carry `action_class: "retry"` and `retryable: true`; `CONTENT_MATERIALIZING` is `action_class: "reconcile"` with `retryable: false` because `memo-commands.ts` can emit it after a committed Memo create where blind identical re-execution would violate `MEM-014` replay-only recovery; every conflict, validation, auth, missing-target, reconcile, incompatible, or operator-repair code carries `retryable: false`.

| `action_class` | `retryable` | Codes (`http_status`) |
|---|---|---|
| `retry` | `true` | `ARTIFACT_MATERIALIZING` (409), `SERVICE_PAUSED` (423), `BACKUP_IN_PROGRESS` (409), `STORAGE_INSPECTION_UNAVAILABLE` (503) |
| `refresh` | `false` | `CONFIG_CONFLICT` (409), `PROJECT_ARCHIVED` (409), `PROJECT_UNBOUND` (409), `PROJECT_SLUG_CONFLICT` (409), `BINDING_DUPLICATE` (409), `PROCESSING_STATE_CONFLICT` (409), `ROW_VERSION_CONFLICT` (409), `REVISION_CONFLICT` (409), `REVIEW_NOTE_PRESENT` (409), `NO_REVIEW_NOTE` (409), `HANDOFF_TERMINAL` (409), `HANDOFF_NOT_TERMINAL` (409), `HANDOFF_ALREADY_FETCHED` (409), `HANDOFF_ARCHIVE_INVALID` (409), `HANDOFF_NOT_ARCHIVED` (409), `DELETION_ALREADY_REQUESTED` (409), `CURSOR_INVALID` (422), `MEMO_NOT_OPEN` (409), `CHN_CLOSED` (409), `EXCHANGE_CLAIM_CONFLICT` (409) |
| `reconcile` | `false` | `CONTENT_MATERIALIZING` (409), `MEMO_REPLAY_UNAVAILABLE` (409), `HANDOFF_REPLAY_UNAVAILABLE` (409), `EXCHANGE_REPLAY_UNAVAILABLE` (409) |
| `fix_request` | `false` | `CONFIG_INVALID` (422), `UNREGISTERED_RECIPIENT` (422), `AMBIGUOUS_PROJECT` (409), `SENDER_IDENTITY_DOWNGRADE` (409), `VAULT_CONTAINMENT` (422), `HANDOFF_INVALID_INPUT` (422), `CONFIRMATION_REQUIRED` (422), `METHOD_NOT_ALLOWED` (405), `NO_CONTENT_CHANGE` (422), `NO_CHANGE_LIMIT` (409), `PINNED_DELETE_CONFIRMATION` (422), `IDEMPOTENCY_CONFLICT` (409), `ARTIFACT_TOO_LARGE` (413), `MEMO_INVALID_INPUT` (422), `MEMO_TOO_LARGE` (413), `CHN_INVALID_INPUT` (422), `CHN_TOO_LARGE` (413), `EXCHANGE_INVALID_INPUT` (422) |
| `denied` | `false` | `FORBIDDEN_ACTOR` (403), `USER_CONTEXT_REQUIRED` (403), `HOST_NOT_ALLOWED` (421), `UNAUTHENTICATED` (401), `TOKEN_INVALID` (401), `SOURCE_OUTSIDE_WORKSPACE` (403) |
| `target_missing` | `false` | `PROJECT_NOT_FOUND` (404), `HANDOFF_NOT_FOUND` (404), `NOT_FOUND` (404), `HANDOFF_DELETED` (409), `MEMO_NOT_FOUND` (404), `CHN_NOT_FOUND` (404), `CHN_MESSAGE_NOT_FOUND` (404), `CHN_PARTICIPANT_NOT_FOUND` (404) |
| `unavailable` | `false` | `NOT_INITIALIZED` (503), `DAEMON_UNAVAILABLE` (503), `EXCHANGE_MATERIAL_UNAVAILABLE` (409) |
| `incompatible` | `false` | `VAULT_SCHEMA_UNSUPPORTED` (409), `STORAGE_SCHEMA_UNSUPPORTED` (422) |
| `operator_repair` | `false` | `ARTIFACT_CORRUPTED` (409), `CONTENT_CORRUPTED` (409), `VAULT_INTEGRITY_ERROR` (409), `PORT_IN_USE` (409), `GIT_BACKUP_CONFLICT` (409), `GIT_AUTH_REQUIRED` (409), `RESTORE_TARGET_NOT_EMPTY` (409), `MEMO_FILE_READ_FAILED` (500), `STORAGE_INTEGRITY_ERROR` (409), `STORAGE_MIGRATION_REQUIRED` (422), `INTERNAL_ERROR` (500) |

### 43.7 Idempotency wire recipe and Memo client recovery obligations (`R1-14`, `R2-20`)

- **Shared idempotency modes:**
  - `none`: No key; guarded by preconditions only (`expectedRevision`, `expectedRowVersion`, `If-Match`). After a lost or ambiguous response, the client MUST re-read state and MUST NEVER resend automatically.
  - `natural`: Natural request identity; resending the identical request is safe.
  - `key-optional`: Accepts optional `Idempotency-Key: <uuid>` (lowercase canonical UUID recommended). Clients always attach one and may resend with the same key and identical semantic inputs.
  - `key-replay-only` (all five Memo mutation operations: `memo.add`, `memo.add.multipart`, `memo.update`, `memo.update.multipart`, `memo.done`, `memo.dismiss`, `memo.reopen`):
    - **Normal execution:** Send `Idempotency-Key: <uuid>` without `Idempotency-Mode` (or with `Idempotency-Mode: execute`). Omitting `Idempotency-Mode` executes.
    - **Unknown-outcome recovery wire recipe:** Repeat the exact original request with the exact original `Idempotency-Key: <uuid>`, identical normalized business inputs (and `expectedRowVersion` where applicable), and header **`Idempotency-Mode: replay-only`**. If an eligible unexpired receipt exists, Sorage returns the original committed outcome with `data.replayed: true` in a fresh envelope. If the receipt is absent or expired (including after backup restore), Sorage returns `409 MEMO_REPLAY_UNAVAILABLE` without executing, mutating, or writing a receipt; the attempt remains **unresolved** (a miss does not prove non-execution or cancel a late in-flight write).
- **Published Memo and Handoff client obligations (published in M12 ahead of `EPIC-027`; normative owner moved to `RET-004`/`RET-005` in M13 [section 45.4](#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014)):** Any interactive client writing Memos or rendering Sorage content MUST enforce the obligations formerly owned by `MEM-014` and `HPR-014` (superseded in M13 by [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13)):
  1. Persist the Memo retry material (`operation`, `idempotencyKey`, normalized payload, observed `expectedRowVersion`, and target scope) locally before dispatching the first Memo write.
  2. Enforce a single-active-unresolved-attempt gate: while one Memo mutation has an unknown outcome, block all further Memo writes in that client scope across reloads/navigation until settled by a matching `replay-only` receipt, conclusive original non-execution, or explicit user-confirmed abandonment (which records a bounded passive unknown-outcome notice locally before unlocking without executing, cancelling, or submitting a replacement).
  3. Issue all unknown-outcome Memo recovery dispatches exclusively with `Idempotency-Mode: replay-only`; never drop the header, never substitute a fresh key, and never treat `MEMO_REPLAY_UNAVAILABLE` or storage errors as non-execution.
  4. Preserve user-entered proposed text on `ROW_VERSION_CONFLICT`, `REVISION_CONFLICT`, or `PROCESSING_STATE_CONFLICT` without silent refresh-and-overwrite.
  5. Render all received Handoff, Memo, Comment, Review Note, and Channel text as untrusted escaped/sanitized content with no raw HTML execution and no automatic remote image fetching.

### 43.8 Advisory I2 client-context header intake and refusal policy

Owned by `TASK-180` (`SVC-009`, `SVC-010`). The daemon recognizes all 11 advisory `Aquarium-*` headers of Interface Set v1 §4.2 (plus `Idempotency-Key`, which keeps its existing per-route rules in [section 17.3](#173-idempotency)). Each header MUST appear at most once and contain visible ASCII only (`0x20`–`0x7E`, trimmed):

| Header | Exact accepted grammar / bound |
|---|---|
| `Aquarium-Client` | `^[a-z][a-z0-9-]{0,31}/[A-Za-z0-9][A-Za-z0-9.+-]{0,63}$` |
| `Aquarium-Actor` | Exact literal `user` |
| `Aquarium-Actor-Via` | `^[a-z][a-z0-9-]{0,31}$` |
| `Aquarium-Principal-Ref` | `^[a-z][a-z0-9-]{0,31}:[A-Za-z0-9_-]{16,128}$` |
| `Aquarium-Request-Id` | `^[A-Za-z0-9_-]{16,64}$` |
| `Aquarium-Origin` | `remote` or `local` |
| `Aquarium-Shell-Origin` | `^https?://[A-Za-z0-9.-]{1,253}(:[0-9]{1,5})?$` (no path) |
| `Aquarium-Auth-Strength` | `session` or `step-up` |
| `Aquarium-Step-Up-At` | `^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$` (valid UTC instant; permitted ONLY when `Aquarium-Auth-Strength: step-up` is also present) |
| `Aquarium-Passive-Read` | Exact literal `1` (permitted ONLY on `GET`/`HEAD` of class `read`) |
| `Aquarium-Context` | At most 4,096 raw UTF-8 bytes; 1 to 16 comma-separated I5 refs matching `^aq:[a-z][a-z0-9]{0,31}:[a-z][a-z0-9-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,186}$` (each ≤256 bytes, optional single space after comma) |

- **Advisory semantics, audit logging, and zero-write read precedence:** Absent headers mean an ordinary local caller (CLI, browser Web UI, or direct local caller) and proceed unchanged. On ordinary logged daemon requests, valid present headers are recorded ONLY in the daemon's structured request log (`logs/sorage.log`) under a bounded `clientContext` object beside Sorage's own `requestId`. **Zero-write read precedence:** on zero-write covered HTTP routes (`GET /api/v1/channels`, `GET /api/v1/channels/{channel}`, `GET /api/v1/channels/{channel}/messages`, `GET /api/v1/changes`), `RDR-001` / `SVC-011` / `SVC-013` take precedence over per-request logging: the daemon MUST still validate and refuse contradictory or malformed I2 headers (`422 CONFIG_INVALID` before lookup), and on both healthy zero-write reads (even with valid I2 headers) and their refusals MUST write NOTHING to SQLite, WAL, Vault, or `logs/sorage.log`. I2 headers NEVER grant authorization, NEVER substitute for `as=<project-slug>` or `asUser=true`, NEVER alter idempotency hashes or domain behavior, and NEVER appear in domain events, HTTP responses, or persisted domain records (M14 `EPIC-028` separately governs persistent `context_refs` storage).
- **Deterministic refusal before effect (`CONFIG_INVALID`, HTTP 422):** The daemon refuses the request before any domain read effect or mutation whenever:
  1. `Aquarium-Passive-Read: 1` is sent on a `read_with_effect` operation (such as `GET /api/v1/handoffs/{id}/artifact/content`) or on any non-`GET`/`HEAD` method (D9 contradiction 1).
  2. `Aquarium-Actor: user` contradicts the request's explicit actor parameter—specifically, when `as=<project-slug>` is supplied without `asUser=true` on an actor-scoped route (D9 contradiction 2).
  3. Any of the 11 `Aquarium-*` headers appears more than once, is empty, contains non-visible-ASCII or control characters, exceeds its byte/regex bound, fails `Aquarium-Step-Up-At` pairing with `Aquarium-Auth-Strength: step-up`, or carries an invalid `Aquarium-Context` ref/count.

### 43.9 Read-only Channel HTTP routes, attachment download override, and change marker

- **Side-effect-free `GET /api/v1/backup/status` (`TASK-179` / `TASK-178`, `SVC-005`):** Because `apps/daemon/src/routes/ops-routes.ts` currently calls `drainAtStart()` (which runs `runStartupMaintenance`) on `GET /api/v1/backup/status`, exposing `backup.status` as a passive pollable `read` requires serving it through a side-effect-free read path that invokes no `drainAtStart`, intent activation, GC, or cache sweep, verified by a pending-work integration test.
- **Read-only Channel HTTP routes (`TASK-181`, `SVC-011`, amended `CHN-010`):**
  - `GET /api/v1/channels`: Optional query `state=open|closed|all` (default `all`), `limit=<integer 1..200>` (default `50`), and opaque filter-bound `cursor` (satisfying Interface Set v1 §3.3 for new lists; cursor/filter mismatch or malformed cursor fails `422 CURSOR_INVALID`; unknown, out-of-range, or duplicate query keys fail `422 CHN_INVALID_INPUT`). Uses the covered zero-write read path (`RDR-001` to `RDR-004`, no working-directory Project resolution under `CHN-013`, and suppresses `logs/sorage.log` writes even with valid I2 headers while still refusing invalid/contradictory I2 headers with `422 CONFIG_INVALID` before lookup). Returns `200` `sorage.envelope/v1` with `data: { items: ChannelSummary[], nextCursor: string | null }` preserving CLI/MCP `state` filter parity.
  - `GET /api/v1/channels/{channel}`: `{channel}` is URL-decoded Channel name or UUID (`CHN-002`). Unknown query keys fail `422 CHN_INVALID_INPUT`. Uses the covered zero-write read path (suppressing `logs/sorage.log` writes even with valid I2 headers). Returns `200` `sorage.envelope/v1` with `data: { channel: ChannelView }` matching `sorage channel show --json`, or `404 CHN_NOT_FOUND`.
  - `GET /api/v1/channels/{channel}/messages`: Optional query parameters `all=true|false` (default `false`), `after=<non-negative safe integer seq>`, `from=<handle>` (validated against Channel roster; unknown handle fails `404 CHN_PARTICIPANT_NOT_FOUND`), `kind=report|question|relay_request`, `limit=<integer 1..200>` (when omitted, defaults to configured `ui.defaultPageSize`, factory default `50`; matching CLI/MCP `CHN-006` `--after <seq> --limit <n>` as Sorage's normative bounded sequence-continuation contract under `R1-41` and governance section 21). Unknown, malformed, out-of-range, or duplicate query keys fail `422 CHN_INVALID_INPUT`. Uses the covered zero-write read path (suppressing `logs/sorage.log` writes even with valid I2 headers). Returns `200` `sorage.envelope/v1` with `data: { items: MessageView[] }` matching `sorage channel messages --json` (complete untrusted bodies, `bodyPending: true` for unactivated file-backed bodies, no wait, no ack, zero writes).
  - Unlisted methods on these three paths return `405 METHOD_NOT_ALLOWED` with `Allow: GET`; unlisted `/api/v1/channels/*` write/ack/participant/close paths return `404 NOT_FOUND`.
- **Artifact attachment download override (`TASK-182`, `SVC-012`):**
  - `GET /api/v1/handoffs/{id}/artifact/content` accepts optional query parameter `disposition=attachment`.
  - When `disposition` is omitted, existing behavior is unchanged (`.md` and `.txt` serve `Content-Type: text/plain; charset=utf-8` inline without `Content-Disposition`; all other types serve `application/octet-stream` with `Content-Disposition: attachment; filename="<safeName>"`).
  - When `disposition=attachment` is supplied, the response ALWAYS sets `Content-Disposition: attachment; filename="<safeName>"` for every type including `.md` and `.txt`, while preserving `Content-Type`, `ETag`, `Accept-Ranges`, `Range` (`206` / `416`), `SEC-018` headers, `admitFirstFetch()`, and `settleFirstFetch()` unchanged.
  - Any other `disposition` query value (including `disposition=`, `disposition=inline`, or repeated `disposition` keys) fails before opening the Artifact or admitting first fetch with `422 CONFIG_INVALID`.
- **Zero-write per-domain change marker (`TASK-182`, `SVC-013`):**
  - `GET /api/v1/changes` executes exclusively over the covered zero-write read path (`RDR-001` to `RDR-004`, enforcing `Host`, authentication, and I2 validation while writing nothing to SQLite, WAL, Vault, or `logs/sorage.log` even when valid I2 headers are supplied) and returns `200` `sorage.envelope/v1`:

```json
{
  "ok": true,
  "data": {
    "epoch": "<installationId>",
    "marker": "<sha256-lowercase-hex>",
    "domains": {
      "handoffs": "<sha256-lowercase-hex>",
      "memos": "<sha256-lowercase-hex>",
      "channels": "<sha256-lowercase-hex>"
    }
  },
  "meta": {
    "requestId": "<uuid>"
  }
}
```

  - `epoch` is `installationId` (so switching or restoring a different Installation signals resync). Rather than lossy `MAX(timestamp)` aggregates (which can miss tied-timestamp updates or background content materialization), each domain digest is SHA-256 over canonical ordered metadata rows without reading body text or host paths:
    - `domains.handoffs`: canonical ordered rows from `handoffs` `LEFT JOIN`ed to current `artifacts` and `content_records` (`id`, `row_version`, `updated_at`, `first_fetched_at`, `read_status`, `read_revision`, `revision_read_at`, `processing_status`, `content_records.materialized` ordered by `handoffs.id`, so tombstoned Handoffs with null `current_artifact_id` and their permitted pin/archive updates stay included), ordered `review_notes` rows (`handoff_id`, `purpose`, `active`, `target_revision`, `updated_at` ordered by `handoff_id`), and ordered `deletion_requests` rows (`id`, `handoff_id`, `status`, `requested_at`, `resolved_at` ordered by `id`).
    - `domains.memos`: canonical ordered rows from `project_memos` joined to `content_records` (`id`, `row_version`, `state`, `updated_at`, `content_records.materialized` ordered by `project_memos.id`).
    - `domains.channels`: canonical ordered rows from `channels` (`id`, `state`, `closed_at` ordered by `id`), ordered `channel_participants` rows (`channel_id`, `handle`, `role`, `added_at`, `removed_at` ordered by `channel_id, handle`), and ordered `channel_messages` state tuples joined to `content_records` (`channel_id`, `seq`, `handled`, `handled_at`, `content_records.materialized` ordered by `channel_id, seq`).
  - `marker` is SHA-256 over the canonical concatenation of `(epoch, domains.handoffs, domains.memos, domains.channels)`. Thus every Handoff mutation (including tied-millisecond first-fetch or reading settlement and Artifact activation `materialized: 0 -> 1`), every Memo mutation and materialization, and every Channel mutation (including tied-millisecond acks and `bodyPending: true -> false` materialization) advances its domain digest and top-level `marker`, while repeated reads with no intervening state change return identical `data` (`epoch`, `marker`, and `domains`) independently of each response's fresh `meta.requestId`, with zero writes.

### 43.10 Per-Task contract compatibility and migration classification (`EPIC-026`)

| Task | Contract class | Compatibility classification | Migration impact |
|---|---|---|---|
| `TASK-177` | Contract (design-only) | Additive documentation adoption of `ADR-0042`, `SVC-001`–`SVC-014`, six additive requirement amendments (`GEN-005`, `SEC-001`, `SEC-002`, `SEC-017`, `SEC-020`, `CHN-010`), section 43, Gate M12, and `AJ-38`; `intentional no-note` for `CHANGELOG.md` | None (design-only; no runtime, schema, config, Vault, or backup change) |
| `TASK-178` | Contract | Additive wire/discovery surface (owner-only UDS listener at `<SORAGE_HOME>/run/daemon.sock`, `socketPath` in `run/daemon.json`, transport-bound `client` context with portless `Host: localhost` and `local_only` refusal; loopback listener, API token, and browser sessions unchanged); operational daemon-startup tightening requiring `0700` `run/` before `daemon.lock` (pre-existing `0755` `run/` or >103-byte `SORAGE_HOME` fail closed with `CONFIG_INVALID` and explicit `chmod 0700` / shorter-path recovery; `sorage init` / `ensureRunDir` create `run/` with `0700`) | None (no config key, schema, Vault, or backup change; operators with pre-M12 `0755` `run/` run `chmod 0700 <SORAGE_HOME>/run`) |
| `TASK-179` | Contract | Additive for `GET /aquarium/v1/describe`, closed-schema `GET /aquarium/v1/operations`, tracked OpenAPI 3.1 contract (with sensitivity extensions), and side-effect-free `GET /api/v1/backup/status` read path; non-breaking input hardening on `POST /api/v1/handoffs/{id}/revise` refusing ambiguous/empty JSON bodies matching 0 or >1 shapes with `422 CONFIG_INVALID` while preserving Memo `422 MEMO_INVALID_INPUT` | None |
| `TASK-180` | Contract | Additive: static 76-code `errors[]` table in `GET /aquarium/v1/operations` and advisory I2 `Aquarium-*` header logging + `422 CONFIG_INVALID` refusal for D9 contradictions and malformed/duplicate I2 headers; absent-header local callers unchanged | None |
| `TASK-181` | Contract | Additive: three read-only zero-write Channel HTTP routes (`GET /api/v1/channels` cursor-paged, `GET /api/v1/channels/{channel}`, `GET /api/v1/channels/{channel}/messages`) and `channels.read` capability | None |
| `TASK-182` | Contract | Additive: optional `?disposition=attachment` query parameter on `GET /api/v1/handoffs/{id}/artifact/content` and zero-write `GET /api/v1/changes` deterministic state-digest marker route (`events[]` updated to `runtime.changes`) | None |
| `TASK-183` | Standard | Qualification, operations guide, and `v0.1.7` release-note preparation; no contract change | None |

## 44. Aquarium correlation references, milestone M14

This section owns the normative M14 interface contract adopted by `TASK-189` under [accepted ADR-0044](../architecture-decision-records/README.md#adr-0044-aquarium-correlation-references-in-m14) and [required-specification section 26](required-specification.md#26-aquarium-correlation-references-milestone-m14) (`CTX-001` through `CTX-010`).

### 44.1 Normative external contract, grammar, native ref forms, and scope

Sorage implements the Aquarium correlation-reference contract hosted in `irootkernel/gul`, `docs/aquarium-interfaces/README.md`, "Aquarium interface set v1", Rev 1.7.0 (D56), commit `148b86b` (superseding registration-era `a53dd0f35e14e687559f7a7f0cc8e32e719ea712`). That specification is an external contract only: Sorage MUST NOT declare or introduce any source, build, test, or runtime dependency on Gul (`GEN-009`, `GEN-010`, `CTX-001`).

- **Canonical grammar and element bound (`CTX-001`):** Every reference MUST be a UTF-8 string matching `^aq:[a-z][a-z0-9]{0,31}:[a-z][a-z0-9-]{0,31}:[A-Za-z0-9][A-Za-z0-9._-]{0,186}$` with `Buffer.byteLength(ref, "utf8") <= 256` (exact ASCII regex guarantees character count equals UTF-8 byte length; maximum length is `3 + 32 + 1 + 32 + 1 + 187 = 256` bytes). Leading or trailing whitespace is NOT trimmed — whitespace-padded strings fail grammar validation.
- **Native Sorage reference forms (`CTX-001`):**

| Native ref form | Stored `context_refs`? | HTTP / Gul surface | Notes |
|---|---|---|---|
| `aq:sorage:handoff:<uuid>` | Yes (Handoffs persist `context_refs`) | Yes (`/api/v1/handoffs*`) | `<uuid>` is the lowercase canonical Handoff UUID |
| `aq:sorage:memo:<uuid>` | Yes (Memos persist `context_refs`) | Yes (`/api/v1/memos*`) | `<uuid>` is the lowercase canonical Memo UUID |
| `aq:sorage:channel:<uuid>` | No (target-only) | Read-only (`/api/v1/channels*`) | Valid ref target for linking; Channels do NOT persist `context_refs` |
| `aq:sorage:exchange:<uuid>` | No | None (CLI/MCP-only) | Valid ref target for linking; Exchanges have no HTTP or Gul surface and do NOT persist `context_refs` |

- **Domain scope and non-authority (`CTX-001`):** Persistent `context_refs` is stored on Handoffs and Project Memos only. References are never redacted by `gitBackup.snapshot.redactWorkspacePaths`. A reference is strictly an attribution/linking hint: it NEVER grants workflow, participant, User-admin, execution, tool, commit, deletion, or access authority, and Sorage NEVER resolves or dereferences foreign tool references.

### 44.2 Bounds, explicit-first merge, deduplication, and fail-closed validation

- **Hard bounds (`CTX-002`):**
  - Maximum references per persisted record: **16**.
  - Maximum length per reference: **256 UTF-8 bytes**.
  - Maximum raw size of `AQUARIUM_CONTEXT`: **4,096 raw UTF-8 bytes** (`Buffer.byteLength(rawEnvValue, "utf8") <= 4096`), checked **before** JSON parsing.
- **Explicit-first merge and deduplication (`CTX-002`):**
  1. Validate explicit caller-supplied references first, **before deduplication**: if `explicitRefs.length > 16`, or if any element is not a string, exceeds 256 UTF-8 bytes, or fails the `CTX-001` regex, fail closed immediately before any domain effect.
  2. Build the merged array by iterating `explicitRefs` in caller order, appending each reference whose exact string has not yet been seen (preserving first occurrence).
  3. On eligible short-lived CLI commands only (`sorage send`, `sorage memo add`), parse and filter ambient references from `AQUARIUM_CONTEXT` under [section 44.3](#443-ambient-aquarium_context-intake-cli-only-isolation-and-single-stderr-diagnostic), then append each valid unseen ambient reference in array order while `merged.length < 16`. Any valid unseen ambient reference beyond slot 16 is dropped and counted toward the single stderr diagnostic.
- **Fail-closed explicit validation error mapping (`CTX-002`):**

| Surface | Trigger (before deduplication) | Error / exit contract | Side effects |
|---|---|---|---|
| CLI `sorage send --context-ref`, `sorage memo add --context-ref` | Malformed or >256B `--context-ref`, or >16 `--context-ref` flags supplied | CLI usage error, **exit `2`** (standard CLI usage class) | None (before storage/staging/mutation) |
| MCP `handoff_send`, `memo_add` | `context_refs` not an array, non-string/malformed/>256B element, or >16 elements | JSON-RPC protocol error **`-32602`** before spawning any CLI child | None (zero child processes spawned) |
| Daemon HTTP `POST /api/v1/memos` (JSON `context_refs`, multipart `meta.context_refs`) | Non-array, non-string/malformed/>256B element, or >16 elements | HTTP **`422 MEMO_INVALID_INPUT`** (exit `64` catalogue mapping) | None (before normalization, receipt lookup, or write) |
| Daemon HTTP `POST /api/v1/handoffs/import-path` (JSON `context_refs`), `POST /api/v1/handoffs/upload` (multipart JSON-array `context_refs` form field) | Non-JSON/non-array, non-string/malformed/>256B element, or >16 elements | HTTP **`422 HANDOFF_INVALID_INPUT`** (exit `64` catalogue mapping) | None (before source checks, staging, receipt lookup, or write) |

### 44.3 Ambient `AQUARIUM_CONTEXT` intake, CLI-only isolation, and single stderr diagnostic

- **CLI-only reader boundary (`CTX-003`, `CTX-008`, D13):** ONLY short-lived CLI invocations of `sorage send` and `sorage memo add` read `process.env.AQUARIUM_CONTEXT`. Every other CLI command (including reads, `revise`, `memo update`, `channel *`, `exchange *`, `preflight`, `send --replay-only`, and `memo add --replay-only`), the `sorage mcp` server, and the Sorage daemon MUST NEVER read `AQUARIUM_CONTEXT`.
- **Expected variable payload:** When `AQUARIUM_CONTEXT` is unset or empty (`""`), no ambient references are added and no diagnostic is emitted. Otherwise it MUST be a UTF-8 JSON object of at most 4,096 raw UTF-8 bytes with `{ "v": 1, "refs": [ ... ] }`:
  - `v` MUST be strict integer `1` (`typeof parsed.v === "number" && Number.isInteger(parsed.v) && parsed.v === 1`; `"1"`, `1.5`, `2`, `true`, `null`, or missing `v` all fail).
  - `refs` MUST be a JSON array (`Array.isArray(parsed.refs)`).
  - Unknown top-level keys alongside `v` and `refs` are **ignored silently** without emitting a diagnostic (forward compatibility).
- **Whole-variable ignore vs per-element drop (`CTX-003`):**
  - **Ignore entire variable** (zero ambient refs kept, emit 1 stderr diagnostic, command proceeds exit `0`): raw value exceeds 4,096 UTF-8 bytes; value contains invalid UTF-8 / unpaired surrogates or fails `JSON.parse`; parsed value is not a plain JSON object (`null`, array, primitive); `v !== 1`; or `refs` is missing or not an array.
  - **Drop elements individually** (keep remaining valid ambient refs in order up to slot 16, emit 1 stderr diagnostic, command proceeds exit `0`): any element of `refs` that is not a string, exceeds 256 UTF-8 bytes, or fails the `CTX-001` regex; and any valid unseen ambient reference that does not fit because the merged list has already reached 16 entries. Duplicate ambient references that already appeared in explicit refs or earlier in `refs` are deduplicated silently without emitting a diagnostic.
- **Exact single stderr diagnostic format (`CTX-003`):** Whenever one or more ambient ignore or drop conditions occur during a `sorage send` or `sorage memo add` invocation, Sorage MUST emit **exactly one** single-line diagnostic on `stderr` prefixed with `sorage: warning: AQUARIUM_CONTEXT ` in both human mode and `--json` mode, naming the concise reason and drop counts while NEVER echoing raw untrusted variable payloads or arbitrary secrets, and MUST keep `stdout` pure JSON (`sorage.envelope/v1` unchanged; no new JSON envelope warning key):
  - Whole-variable ignore examples: `sorage: warning: AQUARIUM_CONTEXT ignored (exceeds 4096 bytes)` · `sorage: warning: AQUARIUM_CONTEXT ignored (invalid JSON)` · `sorage: warning: AQUARIUM_CONTEXT ignored (unsupported version)` · `sorage: warning: AQUARIUM_CONTEXT ignored (invalid structure)`.
  - Per-element / overflow drop example: `sorage: warning: AQUARIUM_CONTEXT dropped <invalidCount> invalid and <overflowCount> overflowing reference(s)` (or naming only the non-zero category, e.g. `dropped 2 invalid reference(s)` / `dropped 3 reference(s) beyond the 16-reference limit`). Even when both invalid elements and >16 overflow occur in one invocation, they MUST be combined into **one single stderr line**.

### 44.4 D11 identity, digest, prompt exclusion, and replay invariance

- **Strict exclusion (`CTX-004`, D11):** `context_refs` MUST NOT enter:
  - Handoff `send` or `import-path` or `upload` idempotency request hashes;
  - Memo `add` normalized application idempotency request hashes;
  - Artifact or shared-content SHA-256 digests (`artifacts.sha256`, `content_records.sha256`);
  - Source identity digests (including sender identity, `senderWorkspaceKey` / `workspaceKey`, and preflight fingerprints);
  - Deduplication keys (such as Channel content-duplicate hashes or fetch-cache content keys);
  - Append-only domain event rows (`events` table or `snapshots/events.jsonl` metadata);
  - Model prompts or agent execution instructions.
- **Replay invariance (`CTX-004`):** When `sorage send`, `POST /api/v1/handoffs/import-path`, `POST /api/v1/handoffs/upload`, `sorage memo add`, `POST /api/v1/memos`, or MCP `handoff_send` / `memo_add` matches an eligible unexpired idempotency receipt (in either `execute` or `replay-only` mode), the first-recorded `context_refs` value in the committed outcome wins even if the replayed request supplies different, additional, or empty `context_refs` (and MUST NEVER fail with `IDEMPOTENCY_CONFLICT`). Note that malformed or >16 explicit `context_refs` still fail input validation before receipt lookup (`CTX-002`). Legacy unexpired Memo receipts created before M14 whose stored `response_json` lacks `context_refs` MUST normalize to `context_refs: []` on replay so every returned `MemoDetail` satisfies `CTX-007`.

### 44.5 Git repository and worktree anchors (§7.3) and non-auto-computation

Under Interface Set v1 §7.3 (D12), callers and harnesses link work to Git repositories and worktrees using opaque SHA-256 anchors over canonical real paths; raw filesystem paths are NEVER valid correlation references (`CTX-005`):

- `aq:git:repo:<sha256>`: `<sha256>` is the 64-character lowercase hexadecimal SHA-256 digest of the exact raw OS bytes of the canonical absolute path of the Git common directory (`git rev-parse --path-format=absolute --git-common-dir`, resolved via `realpath(3)` / `fs.realpathSync.native`, never `fs.realpathSync`, preserving on-disk case spelling on case-insensitive volumes such as APFS, with no trailing slash unless `/`, no trailing newline, no trailing NUL, and no Unicode normalization or case folding, per Interface Set v1 §7.3). Every linked worktree of the same repository yields the exact same `aq:git:repo:<sha256>`.
- `aq:git:worktree:<sha256>`: `<sha256>` is the 64-character lowercase hexadecimal SHA-256 digest of the exact raw OS bytes of the canonical absolute path of the worktree top-level directory (`git rev-parse --path-format=absolute --show-toplevel`, resolved via `realpath(3)` / `fs.realpathSync.native`, never `fs.realpathSync`, preserving on-disk case spelling on case-insensitive volumes, with no trailing slash, no trailing newline, no trailing NUL, and no Unicode normalization or case folding, per Interface Set v1 §7.3). Each linked worktree yields its own distinct `aq:git:worktree:<sha256>`.
- **Verified reference test vectors (including normative Interface Set v1 §7.3 vectors):**

| Canonical `realpath(3)` input (exact OS bytes, no trailing slash/LF/NUL) | Anchor kind | Expected correlation reference |
|---|---|---|
| `/Users/example/src/project/.git` | Git common dir (normative Interface Set v1 §7.3) | `aq:git:repo:def1d916fe498a7319bc673ab7ab69b8e31e6404cdaa56222bd5ea613a920ac4` |
| `/Users/example/src/project` | Main worktree toplevel (normative Interface Set v1 §7.3) | `aq:git:worktree:af0505fdc612ecfe26f0a012a3955d641b8851a8f20eec2173e04537937331b1` |
| `/Users/alice/work/example/.git` | Git common dir (additional linked-worktree example) | `aq:git:repo:a54bac72bbe6f965000b9753b3ee42431cf68425e7932ebf3535f4a4eeeac325` |
| `/Users/alice/work/example-wt` | Linked worktree toplevel (sharing `/Users/alice/work/example/.git`) | `aq:git:worktree:e273a037572c28f3860d9723276b9b7832bd37f3ef81372ecb60e22becd454ee` |

- **Non-auto-computation rule (`CTX-005`):** Sorage MUST NOT auto-compute or auto-inject `aq:git:repo:<sha256>` or `aq:git:worktree:<sha256>` on Handoffs or Memos. Auto-injection would consume up to two of the caller's 16 slots and behave inconsistently across CLI, daemon HTTP, non-Git directories, and multi-binding Projects. Any caller-supplied `aq:git:repo:<sha256>` or `aq:git:worktree:<sha256>` reference (explicit or ambient) is validated against `CTX-001` and persisted verbatim.

### 44.6 List and detail DTOs, verbatim return, and `R3-09` browser handle boundary

- **Additive DTO field (`CTX-007`):** Every Handoff and Memo list and detail representation across CLI (`--json`), daemon HTTP (`/api/v1`), and MCP tool results MUST include `context_refs: string[]`, always present and serialized as `[]` when no references were recorded:
  - `HandoffView` (returned by `sorage get`, `sorage inbox`, `sorage outbox`, and view-returning Handoff mutations; HTTP `GET /api/v1/handoffs`, `GET /api/v1/handoffs/{id}`, and view-returning Handoff mutations; MCP `handoff_get`, `handoff_inbox`, `handoff_outbox`, and view-returning Handoff MCP tools). `SendOutcome` / `SentHandoff` (returned by `sorage send`, `sorage send --replay-only`, `POST /api/v1/handoffs/import-path`, `POST /api/v1/handoffs/upload`, and MCP `handoff_send`) stays unchanged; callers read persisted `context_refs` from `HandoffView` (`get`, `inbox`, `outbox`, and view-returning mutations).
  - `MemoDetail` (returned by `sorage memo show`, `sorage memo add`, `sorage memo update`, `done`, `dismiss`, `reopen`; HTTP `GET /api/v1/memos/{id}` and Memo mutations; MCP `memo_*` tools).
  - `MemoSummary` (returned in `data.items[]` of `sorage memo list`, HTTP `GET /api/v1/memos`, and MCP `memo_list`).
  - Note: Existing Handoff/Memo DTOs use camelCase for historical Sorage fields while the cross-tool Aquarium wire field name is `context_refs` verbatim as mandated by Interface Set v1 and Master D56.
- **`R3-09` single browser handle boundary (`CTX-007`):** Sorage MUST return stored `context_refs` verbatim in every CLI, HTTP, and MCP list/detail DTO and MUST NOT maintain a cross-tool handle prefix filter inside Sorage. Under Master D56, Gul's `publicContextRefs` is the single browser handle boundary responsible for filtering foreign handle prefixes before rendering in remote browsers.
- **No query filter (`CTX-007`):** M14 adds NO `?context_ref=` HTTP query parameter and no `--context-ref` list filter on Handoff or Memo list commands (not required by D56).

### 44.7 CLI, MCP, and Daemon HTTP explicit carriers (`D13`, `R1-28`, OpenAPI 3.1, capabilities)

- **CLI (`TASK-191`, `CTX-008`):**
  - `sorage send` accepts repeatable `--context-ref <ref>`. In a multi-recipient fan-out (`--to p1 --to p2`), the single validated and merged `context_refs` array is persisted identically onto every created Handoff in the Dispatch Group.
  - `sorage memo add` accepts repeatable `--context-ref <ref>`.
  - Neither `sorage revise` nor `sorage memo update` adds `--context-ref` in M14 (`context_refs` is creation-time metadata).
- **MCP (`TASK-192`, `CTX-008`, `D13`):**
  - `handoff_send` and `memo_add` accept optional `context_refs?: string[]` in their JSON Schema input contracts (`type: "array"`, `items: { type: "string" }`, `maxItems: 16`).
  - Before spawning any child process, the MCP adapter validates `context_refs` fail-closed under `CTX-001` and `CTX-002` (rejecting non-arrays, non-strings, >256-byte items, regex failures, and >16 elements pre-dedup with JSON-RPC `-32602` and zero child spawn), then passes each validated ref as a repeatable `--context-ref <ref>` argument to the child CLI process.
  - **Mandatory child env stripping in both long-lived processes (`D13`, Interface Set v1 §7.4, `TASK-192`):** Both long-lived Sorage processes (`sorage mcp` and the Sorage daemon) MUST NEVER read `AQUARIUM_CONTEXT` and MUST remove/strip `AQUARIUM_CONTEXT` from every spawned child process environment: `sorage mcp` MUST explicitly strip `AQUARIUM_CONTEXT` from the environment of every spawned CLI tool child AND every spawned Exchange-keeper child, and the Sorage daemon MUST delete `AQUARIUM_CONTEXT` at daemon startup (and strip it from any spawned helper/Git/doctor child process environment).
- **Daemon HTTP explicit carriers and `R1-28` settlement (`TASK-192`, `CTX-009`, `SVC-009`):**
  - The daemon MUST NEVER read `AQUARIUM_CONTEXT` and MUST strip/delete `AQUARIUM_CONTEXT` at startup and from every spawned child process environment (`CTX-008`, Interface Set v1 §7.4).
  - The `Aquarium-Context` HTTP header remains strictly advisory and audit-only (`SVC-009`, logged in `logs/sorage.log` beside `requestId` on ordinary logged daemon requests; validated under [section 43.8](#438-advisory-i2-client-context-header-intake-and-refusal-policy); NEVER merged into or persisted as `context_refs`). This settles dossier item `R1-28` under Master D56.
  - Explicit request fields are the sole persisted HTTP carrier on the four daemon creation surfaces:
    1. `POST /api/v1/memos` (`application/json`, `MemoAddJson`, client UDS and loopback): optional top-level `context_refs?: string[]`; invalid input fails `422 MEMO_INVALID_INPUT`.
    2. `POST /api/v1/memos` (`multipart/form-data`, `MemoAddMultipart`, client UDS and loopback): optional `context_refs?: string[]` inside the JSON `meta` part (`meta.context_refs`); invalid input fails `422 MEMO_INVALID_INPUT`.
    3. `POST /api/v1/handoffs/import-path` (`application/json`, loopback `local_only`): optional top-level `context_refs?: string[]`; invalid input fails `422 HANDOFF_INVALID_INPUT`.
    4. `POST /api/v1/handoffs/upload` (`multipart/form-data`, loopback `local_only`): optional `context_refs` multipart text form field containing a JSON-encoded string array (e.g. `["aq:sorage:memo:..."]`); malformed JSON, non-array, duplicate `context_refs` form parts, or invalid/oversized/>16 elements fail `422 HANDOFF_INVALID_INPUT`. *(Retired in M13 `TASK-185` under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and amended `CTX-009`, leaving the three live HTTP carriers above.)*
- **OpenAPI 3.1, `describe.capabilities`, and unchanged operation manifest (`TASK-192`, `CTX-009`):**
  - `docs/specs/schemas/openapi-v1.json` is updated additively in `TASK-192` for both request schemas (`MemoAddJson`, `MemoAddMultipart` `meta`, `HandoffImportPathRequest`, `HandoffUploadRequest`) and response schemas (`HandoffView`, `MemoDetail`, `MemoSummary`; no release ships between `TASK-191` and `TASK-192`), annotating response `context_refs` properties with `x-aquarium-sensitivity: "remote_safe"` and a description noting `R3-09` (Sorage returns refs verbatim; Gul `publicContextRefs` is the single browser handle boundary). Updating the OpenAPI file updates `describe.api[0].digest` accordingly.
  - `GET /aquarium/v1/describe` adds `"context_refs"` to `capabilities`, emitting `["handoffs", "memos", "channels.read", "context_refs"]`.
  - `GET /aquarium/v1/operations` adds zero new routes, zero new request shapes, and zero new error codes: it MUST remain at **74 operations** and **76 errors** with an **unchanged raw-byte SHA-256** (`sha256:81cd77c5fb7f7ee951e402bdc811617f009991447720c54148b55df979e84922`).

### 44.8 Schema 18 (`18 / m14-context-refs-v1`), Backup Format 6 (`formatVersion: 6`), and rollback

- **Additive SQLite migration `18 / m14-context-refs-v1` (`TASK-190`, `CTX-006`, `SHR-009`):**
  - Append `{ version: 18, name: "m14-context-refs-v1" }` to `KNOWN_SCHEMA_HISTORY` (`packages/core/src/shared/known-schemas.ts`). No existing `SCHEMA_SURFACE_FLOORS` change (`operational: 1`, `preflight: 1`, `send-replay: 4`, `memo: 7`, `channel: 11`, `exchange: 16`).
  - Migration 18 is strictly additive with **no table rebuilds**:

```sql
ALTER TABLE handoffs ADD COLUMN context_refs_json TEXT NOT NULL DEFAULT '[]';
ALTER TABLE project_memos ADD COLUMN context_refs_json TEXT NOT NULL DEFAULT '[]';
```

  - Persisted column values MUST be canonical compact JSON arrays of validated deduplicated strings (e.g. `[]` or `["aq:..."]`, at most 16 items). Existing pre-M14 rows automatically default to `'[]'` (`[]` in DTOs).
  - Pre-M14 binaries carrying `admitKnownAppliedHistory` fail closed on a Schema 18 database with `STORAGE_SCHEMA_UNSUPPORTED` (HTTP 422, CLI exit 78) before operational work, while offline `version` and `help` continue working.
- **Global Snapshot Format 6 (`formatVersion: 6`) (`TASK-190`, `CTX-006`, `SHR-010`):**
  - Advance the single global snapshot writer from `formatVersion: 5` to `formatVersion: 6`.
  - `snapshots/manifest.json` keeps the exact Format 5 keys (`formatVersion: 6`, `counts: { projects, handoffs, events, artifacts, memos, channels, exchanges }`, `memoDigests`, `contentDigests`) with canonical deterministic serialization.
  - Every Format 6 Handoff shard (`snapshots/handoffs/<xx>/<id>.json`) and Memo shard (`snapshots/memos/<xx>/<id>.json`) carries the required closed field `context_refs: string[]` (`[]` when empty), serialized in exact stored order and **NEVER** redacted when `gitBackup.snapshot.redactWorkspacePaths` is `true`.
  - Format 6 verification, restore dry-run, and restore validate `context_refs` strictly on every Handoff and Memo shard: must be an array of at most 16 distinct strings each ≤256 UTF-8 bytes matching the `CTX-001` regex; malformed, duplicate, oversized, or missing `context_refs` in a Format 6 shard fails restore atomically before mutation (`VAULT_INTEGRITY_ERROR`).
  - **Legacy Format 1–5 preservation:** All Format 1–5 restore readers remain intact and unmodified in semantics; restoring any valid Format 1–5 backup defaults restored Handoff and Memo `context_refs` to `[]`. Format 1–5 snapshots that carry an unrecognized `context_refs` key stay rejected by closed legacy validation.
  - **Forward-format refusal:** Pre-M14 binaries reject Format 6 snapshots before any import with `VAULT_SCHEMA_UNSUPPORTED` (HTTP 409, CLI exit 78), and M14 binaries reject any `formatVersion > 6` with `VAULT_SCHEMA_UNSUPPORTED`.
- **Upgrade and rollback procedure (`CTX-006`, `CTX-010`):**
  - Stop all pre-M14 CLI writers, daemon, MCP servers, and scheduled backups before upgrading; take and verify a pre-upgrade Format 5 backup with the pre-M14 executable.
  - Schema `17 -> 18` and Format `5 -> 6` are one-way; Sorage never downgrades a live database in place.
  - Rollback restores the verified pre-upgrade Format 5 backup using the **matched pre-M14 executable** into a **separate empty `SORAGE_HOME`** (preserving any post-upgrade records separately first).

### 44.9 Per-Task contract compatibility and migration classification (`EPIC-028`)

| Task | Contract class | Compatibility classification | Migration impact |
|---|---|---|---|
| `TASK-189` | Contract (design-only) | Additive documentation adoption of `ADR-0044`, dated amendments to `ADR-0027`, `ADR-0034`, `ADR-0037`, and `ADR-0042`, `CTX-001`–`CTX-010`, section 44, `AJ-39`, and Gate M14; `intentional no-note` for `CHANGELOG.md` | None (design-only; no code, schema, config, Vault, or backup file changed) |
| `TASK-190` | Contract | Operationally breaking one-way storage/backup generation (`schema 17 -> 18`, `formatVersion 5 -> 6`) for pre-M14 executables (guarded pre-M14 binaries fail closed with `STORAGE_SCHEMA_UNSUPPORTED` / `VAULT_SCHEMA_UNSUPPORTED`); non-breaking for existing data and Format 1–5 legacy restore readers (defaulting legacy rows to `[]`); zero change to idempotency hashes or content digests | Additive SQLite migration `18 / m14-context-refs-v1` (no table rebuild) + Format 6 snapshot export; matched-binary Format 5 separate-home rollback; no `config.schema.json` change |
| `TASK-191` | Contract | Additive CLI and read-DTO surface: `context_refs: string[]` on `HandoffView`, `MemoDetail`, and `MemoSummary` across CLI/HTTP/MCP reads; repeatable `--context-ref` and CLI-only `AQUARIUM_CONTEXT` intake with single stderr diagnostic on `sorage send` and `sorage memo add`; D11 replay invariance (legacy Memo receipts default to `[]`); zero new error codes or exit classes | None beyond `TASK-190` |
| `TASK-192` | Contract | Additive MCP, daemon HTTP, OpenAPI, and describe surface: optional `context_refs?: string[]` on MCP `handoff_send` and `memo_add` (fail-closed `-32602` pre-spawn); mandatory `AQUARIUM_CONTEXT` stripping in BOTH long-lived processes (`sorage mcp` for every spawned tool child and Exchange-keeper child, and Sorage daemon deleting `AQUARIUM_CONTEXT` at startup and stripping it from every spawned child); explicit HTTP `context_refs` on `POST /api/v1/memos` (JSON & multipart `meta`), `POST /api/v1/handoffs/import-path`, and `POST /api/v1/handoffs/upload` (`Aquarium-Context` header stays advisory-only); additive `docs/specs/schemas/openapi-v1.json` updates for BOTH request and response schemas (no release ships between `TASK-191` and `TASK-192`, updating `describe.api[0].digest`) and `describe.capabilities` adding `"context_refs"`; `GET /aquarium/v1/operations` unchanged (74 ops, 76 errors, identical SHA-256) | None beyond `TASK-190` |
| `TASK-193` | Standard | Assembled Gate M14 qualification (`AJ-39`, drills, `make test`), recording the new `docs/specs/schemas/openapi-v1.json` SHA-256 and unchanged manifest SHA-256 (`81cd77c5fb7f7ee951e402bdc811617f009991447720c54148b55df979e84922`) for Gul `E31-T1`, plus `docs/ops/README.md` and `skills/use-sorage/SKILL.md` guidance; no contract change | None |

## 45. Web UI retirement and service-profile client obligations, milestone M13

This section owns the normative M13 retirement and client-obligation contract adopted by `TASK-184` under [accepted ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and [required-specification section 27](required-specification.md#27-web-ui-retirement-and-service-profile-client-obligations-milestone-m13) (`RET-001` through `RET-008`). It supersedes earlier bundled-Web UI, `sorage web`, browser-session, and Web-only Handoff upload clauses in sections 9, 13, 15, 17, 18, 20–23, and 24 without rewriting completed M2–M12 delivery records. **Contract-test continuity:** `TASK-184` intentionally leaves the existing §15 error table and §18 route listings intact so live contract tests (`apps/daemon/test/contract/route-surface.contract.test.ts` and `apps/cli/test/contract/error-rendering.contract.test.ts`) stay green until `TASK-185` removes the runtime routes and updates §15/§18 atomically.

### 45.1 Parity prerequisite and retirement scope

`EPIC-027` opens only after `EPIC-026` is Completed (`0b618df`, 2026-12-17) and Master's `2026-12-25` confirmation of Gul Handoff and Memo parity and authorization of `INIT-08` (`EPIC-027` Web UI retirement, Option B local release packaging) with the following recorded parity evidence:

- Prior INIT-06 `E29-T3` Parity Record Handoff `734c36bd-3f6f-4125-b548-d7def2b1d5ef` (`evidence/aquarium/E29-T3/.../parity-record.{json,md}`).
- Fresh Gul `E32-T2` Sorage Parity Preflight (Gul commit `6ec333cc63ae152e30c52fb1fd13c42c57269b13`, subject `efee198e930e53de6d231f6d8e9fe51c82f00064`, evidence manifest `sha256:86006787d6bf5d209b4df1e913068aa9d502a9637964e4c2f3796c0f61f78880`): **5/5 Pass** (`uds_discovery_handshake`, `handoffs_lifecycle`, `memos_recovery`, `channels_readonly`, `remote_security_boundary`; 0 Fail, 0 Indeterminate) against isolated `sorage-epic028` (`e7be1108e4bf4db96a87cc35f1584646a2562099`, executable SHA-256 `285f951cc7518d8f1f98a668c5658d78b8e061ec739c0353ea8cc6ef7e1b87d4`, `openapi-v1.json` `sha256:5db6253e93072bdc52ac40e9aabd0b8311b8a02a40d36a52bb792a1670ef940c`, `GET /aquarium/v1/operations` `sha256:81cd77c5fb7f7ee951e402bdc811617f009991447720c54148b55df979e84922`, 74 ops / 76 errors); audited metrics: 52 UDS calls (50 `/api/v1/` actor-verified, 0 `Authorization` headers with `state/api-token` mode `0000`, 0 `/api/v1/diagnostics` calls), 60/60 remote payloads swept with 0 host-path/`storageKey`/`vaultPath`/`bodyPath` leaks, `Idempotency-Mode: replay-only` verified on wire, Item 14 Option A (`WEB-007`/`WEB-008`/`WEB-019` CLI/MCP/agent-only via `sorage send`/`handoff_send`), 0/0/0 scratch cleanup residue; honest unverified disclosure: `physical_handset: unverified`.
- Gul `E32-T3` local `v0.1.1` package (Option B local release artifact, publication deferred; Gul commit `4294d861546ea61672fe288a2790779fab28c7a3`, E32 Closeout `6126ea19d0af1ffa2942fce0671d66109f2c11e0`, `Gul.app` executable SHA-256 `79f818bdfd1d6302e8894ccc3a896da31d2b28a81ed4a5e7966fd08650d56b41`, `package-manifest.json` SHA-256 `831f36baa467eefe7d5e5bb6b2abb4df0eb272f832754e8fa8db77e4f46d1362`).
- Delivered parity evidence record via Sorage Handoff `4c6e6b41-661e-4110-bcf5-a6a108458bab` (`gul -> sorage`, `INIT-08: Start Sorage EPIC-027`; peer handoff content carries zero local roadmap or execution authority on its own—Master's `2026-12-25` confirmation and authorization govern opening).

### 45.2 Removed CLI command, static routes, session exchange, and Web-only upload routes

Under Path A (honoring Master's 2026-12-16 Item 14 Option A disposition), `TASK-185` removes the bundled Web CLI command, static routes, browser session auth, and all three Web-only HTTP operations/shapes atomically with §15/§18 updates (adding no tombstone routes):

| Surface | Removed item | Post-M13 behavior |
|---|---|---|
| CLI command | `sorage web` (including `--json`, help entries, and shell completions) | Unrecognized CLI command failing with usage exit `2`; `sorage daemon start\|stop\|restart\|status` and macOS LaunchAgent `xyz.rootkernel.sorage` are the sole daemon start paths |
| Static Web shell & assets | `GET /`, `GET /assets/app.css`, `GET /assets/app.js` | After `SEC-017` `Host` validation, unauthenticated loopback requests return `401 UNAUTHENTICATED` (loopback auth precedes routing); authenticated loopback (`api-token`) and UDS (`client`) requests return `404 NOT_FOUND` in `sorage.envelope/v1` with `SEC-018` headers and no cookies |
| Browser session exchange | `POST /api/v1/session` (`session.exchange`) | After `Host` validation, unauthenticated loopback requests return `401 UNAUTHENTICATED`, and authenticated loopback (`api-token`) or UDS (`client`) requests return `404 NOT_FOUND`; no one-time secret is generated, stored, or exchanged |
| Web Handoff upload route | `POST /api/v1/handoffs/upload` (`handoff.upload`, `API-013` superseded) | After `Host` validation, unauthenticated loopback requests return `401 UNAUTHENTICATED`, and authenticated loopback (`api-token`) or UDS (`client`) requests return `405 METHOD_NOT_ALLOWED` (because the `/api/v1/handoffs/{id}` path template remains registered for `GET`); Handoff creation stays on CLI `sorage send`, MCP `handoff_send`, and loopback `POST /api/v1/handoffs/import-path` (which supports JSON `path` and `body`) |
| Web Handoff multipart revise shape | `multipart/form-data` on `POST /api/v1/handoffs/{id}/revise` (`handoff.revise.upload` / `ReviseUpload`) | After `Host` validation and auth, refused before effect as unsupported `Content-Type` (`422 CONFIG_INVALID`, requiring `application/json`); `POST /api/v1/handoffs/{id}/revise` keeps its two mutually exclusive JSON shapes (`ReviseByPath` and `ReviseNoChange`) |
| Auth context kind & secret store | `AuthenticatedContext.kind === "session"`, `WebSecretPort`, and `createNodeWebSecretStore` | Removed from `apps/daemon/src/auth.ts`, `apps/daemon/src/server.ts`, `apps/daemon/src/runtime.ts`, `packages/core/src/runtime/tokens.ts`, and `packages/adapters/src/token-store.ts`; loopback bearer auth accepts ONLY `state/api-token` (`kind: "api-token"`), while UDS accepts transport-bound `kind: "client"` |

### 45.3 Preserved daemon, manifest and OpenAPI delta, error-code stability, and compatibility boundaries

- **Headless daemon and preserved multipart engine:** The daemon remains Sorage's sole scheduled-backup runner (`BKP-002`, `BKP-015`, `BKP-026`), runs the bounded 64 MiB garbage-collection checksum sweep (`SEC-014`), remains the authoritative `config.yaml` writer while running (`CFG-019`), and serves both the loopback TCP listener (`api-token` bearer auth, port-bound `Host` allowlist `{127.0.0.1:<port>, localhost:<port>, [::1]:<port>}`) and the owner-only UDS listener (`<SORAGE_HOME>/run/daemon.sock`, transport-bound `client` context, portless `Host: localhost`). `apps/daemon/src/multipart-engine.ts` and `apps/daemon/src/memo-multipart.ts` remain intact for Memo multipart (`POST /api/v1/memos` `MemoAddMultipart` and `PATCH /api/v1/memos/{id}` `MemoUpdateMultipart` under amended `API-003` and `SHR-012`), while Handoff-only `apps/daemon/src/upload.ts` retires with `handoff.upload` and `handoff.revise.upload`.
- **Exact manifest and OpenAPI 3.1 delta (`TASK-185`):**
  - `GET /aquarium/v1/operations`: removes `session.exchange` (`POST /session`), `handoff.upload` (`POST /handoffs/upload`), and `handoff.revise.upload` (`ReviseUpload`), moving from **74 operations to 71 operations**. Every remaining operation keeps its exact `id`, `class`, `remote`, `actor`, `idempotency`, `preconditions`, `effects`, `body`, `response`, and header declarations; the approved `remote: true` count stays **39**, `handoff.revise` keeps its two JSON shapes (`handoff.revise.path` / `ReviseByPath` and `handoff.revise.no_change` / `ReviseNoChange`), and `errors[]` stays **76**. `TASK-185` records the new deterministic raw-byte SHA-256 of `GET /aquarium/v1/operations` for Gul.
  - `docs/specs/schemas/openapi-v1.json`: removes `/session`, `/handoffs/upload`, the `ReviseUpload` multipart variant on `/handoffs/{id}/revise`, and their request/response schemas, and updates `token.rotate` summary to remove `and invalidate browser sessions`. `GET /aquarium/v1/describe` keeps `capabilities: ["handoffs", "memos", "channels.read", "context_refs"]` and updates `api[0].digest` to the new OpenAPI 3.1 SHA-256 pinned by `TASK-185` and verified read-only by `bun run build:openapi -- --check`. Under amended `CTX-009`, daemon HTTP `context_refs` has three live explicit carriers (`POST /api/v1/memos` JSON and multipart `meta`, plus loopback `POST /api/v1/handoffs/import-path` JSON).
- **Error-code stability and exact `TASK-185` recovery / CLI output replacements (`API-011`, `SVC-008`):** All **76** symbolic codes in `ERROR_CODES` keep their exact names, HTTP statuses, CLI exit classes, `action_class`, and `retryable` flags. Because `packages/core/src/shared/errors.ts` (lines 147–148) and `apps/cli/src/commands/runtime.ts` (lines 119–136) currently emit `"sorage web"`, `TASK-185` updates them atomically alongside §15 prose and contract goldens to:
  - `UNAUTHENTICATED` (401 / exit 77) default recovery (`errors.ts`): `"Present the Installation API token from state/api-token in Authorization: Bearer, or connect over run/daemon.sock"` (replacing `"sorage web"`).
  - `TOKEN_INVALID` (401 / exit 77) default recovery (`errors.ts`): `"Re-read the Installation API token from state/api-token, or rotate it with sorage token rotate --as-user"` (replacing `"sorage web"`).
  - `sorage token rotate` (`apps/cli/src/commands/runtime.ts`): command description `"replace the Installation API token"`; `--json` payload `{ "rotated": true, "note": "re-read the Installation API token from state/api-token" }`; human stdout `"API token rotated; re-read state/api-token for loopback API callers.\n"`.
- **Pre-classified `TASK-185` breaking snapshot diffs:** `apps/cli/test/contract/golden/error-renderings.json` (`UNAUTHENTICATED`/`TOKEN_INVALID` recovery strings), `apps/cli/test/contract/golden/help.txt` and completion goldens (`sorage web` removal + `token rotate` description), `apps/cli/test/contract/golden/web-daemon-envelopes.json` (`sorage web` cases removed; `daemon` cases retained), `apps/daemon/test/contract/golden/daemon-auth.json` (`/session` removed), `apps/daemon/test/contract/golden/daemon-endpoints.json` (`"sorage web"` recovery string updated), `apps/daemon/test/contract/golden/daemon-uds-client.json` (removed routes answer `404`/`405`/`422` on UDS instead of `403 FORBIDDEN_ACTOR`), `apps/daemon/test/contract/golden/daemon-revise-path-gate.json` (all 5 cases migrated from browser sessions to `api-token` and UDS `client`), `apps/daemon/test/contract/golden/aquarium-describe.json` (updated `api[0].digest`), `apps/daemon/test/contract/golden/aquarium-operations.json` (`74 → 71` ops), `docs/specs/schemas/openapi-v1.json`, and removal of `apps/daemon/test/contract/upload-envelopes.contract.test.ts` (with its upload-only goldens).
- **Preserved compatibility boundaries:**
  - `docs/specs/schemas/config.schema.json` stays at `schemaVersion: 1` with zero schema migration: `ui.defaultPageSize` remains active for CLI and HTTP list defaults, while `ui.showArchivedByDefault`, `ui.timezone`, and `server.openBrowserOnStart` (default `false`) remain accepted keys for backward-compatible config parsing.
  - `SEC-018` security response headers (`Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`) and zero-cookie enforcement remain active on every daemon response.
  - Git backup exclusion of `web-secret` (`packages/core/src/backup/git.ts`, `BKP-004`) remains preserved so historical or leftover secret files can never be committed.
  - `docs/todo/aquarium-cockpit-dossier.md` stays in place until final `EPIC-027` closeout.

### 45.4 Published service-profile client obligations replacing MEM-014 and HPR-014

With `MEM-014` and `HPR-014` superseded in M13, the following client-side obligations become permanent normative requirements of the Sorage Aquarium service profile for any interactive client (including Gul) operating over `/api/v1` (extending [section 43.7](#437-idempotency-wire-recipe-and-memo-client-recovery-obligations-r1-14-r2-20)):

| Obligation | Normative client requirement |
|---|---|
| Pre-dispatch Memo retry persistence (`RET-004`) | Before dispatching any Memo mutation (`memo.add*`, `memo.update*`, `memo.done`, `memo.dismiss`, `memo.reopen`), persist locally the exact retry record (`operation`, `idempotencyKey`, normalized payload, observed `expectedRowVersion` when applicable, Project/Memo target scope, Installation `instance_id`, and first-attempt timestamp). Refuse to dispatch if local persistence fails, preserving the user's draft. |
| Single-unresolved-attempt Memo write gate (`RET-004`) | While one Memo mutation has an unknown outcome, block all further Memo writes in that client scope across navigation and reloads until settled; keep reads, search, draft editing, and other clients independent. |
| Replay-only Memo recovery (`RET-004`) | Issue every unknown-outcome Memo recovery dispatch exclusively with `Idempotency-Mode: replay-only` and the exact original `Idempotency-Key`, normalized payload, and observed `expectedRowVersion`. Never fall back to `execute`, never substitute a new key, and never treat `409 MEMO_REPLAY_UNAVAILABLE`, expiry, or transport/storage errors as proof of non-execution. |
| Explicit Memo abandonment & late-response isolation (`RET-004`) | Unlock an unresolved Memo gate only on: (a) a matching `replay-only` receipt, (b) conclusive original non-execution of the sole first dispatch, or (c) explicit user-confirmed abandonment that atomically persists a bounded passive `outcome=unknown` / `retryDisposition=abandoned` notice (without executable payload) and retires the active record before unlocking, without cancelling, deleting, or submitting a replacement. Isolate late responses by Installation and key so an older callback never clears or paints a newer attempt. |
| Conflict draft preservation (`RET-005`) | On `ROW_VERSION_CONFLICT`, `REVISION_CONFLICT`, or `PROCESSING_STATE_CONFLICT` across Handoff or Memo writes, preserve user-entered proposed text, refresh authoritative state for inspection, and require a fresh explicit user action rather than silently refreshing and overwriting. |
| Handoff reporting & state honesty (`RET-005`) | Present Handoff reading, processing (`not_started` / `in_progress` / `completed` / legacy unrecorded), and latest recipient comment with its `purpose` (`general` vs `change_request`), `active` status, and `targetRevision` (distinguishing older-Revision feedback and accepted unfinished work), and disable unavailable terminal or tombstone actions. |
| Safe untrusted rendering (`RET-005`) | Render all received Handoff titles/Artifact text, Memo titles/bodies/previews, recipient comments, Review Notes, and Channel messages as untrusted escaped/sanitized content with raw HTML disabled, unsafe URL schemes blocked, and no automatic remote-image fetching; serve non-text Artifacts as downloads (`?disposition=attachment` or `application/octet-stream`). |

### 45.5 Browser asset and pipeline removal, retiring-file links, and HTTP-level journey re-homing

- **Non-Playwright E2E suites updated atomically in `TASK-185`:** Because `TASK-185` removes `sorage web`, `/api/v1/session`, `/api/v1/handoffs/upload`, and multipart `/revise`, `TASK-185` updates the four non-Playwright E2E suites that exercise them in the same change so those four suites stay green; the 14 Playwright Web suites are expected to fail from `TASK-185` until `TASK-187` re-homes them, so `TASK-185` and `TASK-186` report them as omitted under governance §18.1 and do not claim a green `make test-e2e` or `make test`: `test/e2e/aj11-daemon-lifecycle.e2e.test.ts`, `test/e2e/daemon-restart-midrequest.e2e.test.ts` (migrating mid-upload restart coverage to Memo multipart / `POST /api/v1/handoffs/import-path`), `test/e2e/aj38-aquarium-service-profile.e2e.test.ts` (71-op manifest, 2 JSON `revise` shapes, retired browser-session check, UDS `404`/`405`/`422`), and `test/e2e/aj39-correlation-refs.e2e.test.ts` (71-op manifest, 3 live HTTP `context_refs` carriers without `/handoffs/upload`).
- **Build and source removal (`TASK-186`):** Keep `apps/daemon/src/web/` untouched through `TASK-185`, then in `TASK-186` delete ONLY Web-specific files (`apps/daemon/src/web/`, `apps/daemon/src/web-assets.generated.ts`, `scripts/build-web-assets.ts`, `apps/daemon/src/web/tsconfig.json`, `apps/daemon/test/unit/web/`, and `apps/daemon/test/unit/web-assets.unit.test.ts`), remove `build:web` wiring and Web-asset checks from the 8 shared build/gate files (`package.json`, `Makefile`, `scripts/build-cli.ts`, `scripts/package.ts`, `biome.json`, `scripts/check-typecheck.ts`, `scripts/toolchain.ts`, and `scripts/check-import-boundaries.ts`), and update the 3 shared gate tests (`test/int/make-gate.int.test.ts`, `test/int/package-failure.int.test.ts`, and `test/unit/preparation-gates.test.ts`) atomically so `make test-prepare`, `make build`, and `make package` pass with zero embedded Web assets. Read-only `bun run build:openapi -- --check` stays in `make test-prepare`.
- **Retiring-file relative links (`sot-check.ts` continuity):** When `TASK-185`, `TASK-186`, and `TASK-187` delete files referenced by existing relative Markdown links across four historical documentation files (`docs/deferred-feedback/README.md`, `docs/implementation-tips/memo-qualification.md`, `docs/implementation-tips/m11-qualification.md`, and `docs/todo/skill-split-and-size-cap-dossier.md` — 24 links total: 7 in `TASK-185`, 7 in `TASK-186`, and 10 in `TASK-187`), the deleting Task MUST convert each affected retiring-file link to a plain code span in the same change so `bun run check:sot` stays green at every commit.
- **HTTP-level re-homing of all 14 Playwright Web E2E suites plus `memo-browser-fixture.ts` (15 Playwright files total) and coverage map (`TASK-187`):** Re-home all **14** Playwright Web E2E suites (`aj12-web`, `aj13-admin`, `aj18-web-compose-body`, `aj21-memo-abandon`, `aj21-memo-browser`, `aj21-memo-drafts`, `aj21-memo-failures`, `aj21-memo-recovery`, `aj27-memo-large-bodies`, `axe-a11y`, `backup-web`, `handoff-reporting-web`, `web-projects`, `web-ui-defects`) plus `memo-browser-fixture.ts` (15 Playwright files total; note `test/e2e/serving-safety.e2e.test.ts` is a pure compiled CLI `sorage fetch` test for `VLT-020`, not a Playwright Web suite, and stays untouched) into HTTP-level E2E journeys over the compiled daemon (loopback API token and/or UDS `client` where applicable) preserving behavioral coverage of:
  1. Local network boundary (`AJ-12` re-homed: `Host` allowlist before routing, `UNAUTHENTICATED`/`TOKEN_INVALID`, `SEC-018` headers, cookie absence, `sorage token rotate`, and refusal of removed `/`, `/assets/*`, `/api/v1/session`, `/api/v1/handoffs/upload`, multipart `/revise`, and `sorage web` — `401 UNAUTHENTICATED` unauthenticated on loopback; authenticated/UDS `404` on `/`, `/assets/*`, `/api/v1/session`, `405 METHOD_NOT_ALLOWED` on `POST /api/v1/handoffs/upload`, `422 CONFIG_INVALID` on multipart `/revise`).
  2. Body creation (`AJ-18` re-homed: authenticated loopback `POST /api/v1/handoffs/import-path` JSON `body` creation with User actor, multi-recipient fan-out, and CLI `sorage send --body` HND-023 Markdown materialization, alongside verification that retired `POST /api/v1/handoffs/upload` returns `401 UNAUTHENTICATED` unauthenticated on loopback and `405 METHOD_NOT_ALLOWED` authenticated or over UDS).
  3. Memo recovery and large-body HTTP lifecycle (`AJ-21` and `aj27-memo-large-bodies` re-homed: JSON and multipart `POST`/`PATCH`/`done`/`dismiss`/`reopen`, `Idempotency-Mode: replay-only`, `MEMO_REPLAY_UNAVAILABLE`, conflict preservation, restore-without-receipts replay behavior, and `AJ-21-S` skill coverage intact).
  4. Handoff administration (`aj13-admin`), reporting (`handoff-reporting-web`), backup status (`backup-web`, `local-only` vs `remote`), and Project management (`web-projects`) over `/api/v1`.
  - Remove Playwright and axe-core test dependencies from `package.json`, refresh `bun.lock` (`make deps-lock`), and publish a reviewed assertion coverage map classifying every retired browser assertion as **re-homed** (with exact target test file), **obsolete** (citing its superseded `WEB-*`/`API-013`/`RUN-012`/`SEC-003`/`SEC-019`/`VLT-010`/`BKP-018` ID), or **client-obligation owned** (citing `RET-004` or `RET-005`).

### 45.6 Operator migration guidance

- **No storage or config migration required:** Upgrading to `v0.2.0` from `v0.1.6` (`c952238`, schema 17 / format 5 -> schema 18 / format 6 via M14) or from pre-retirement `main` (`5c72cc4`, already schema 18 / format 6) requires no `config.yaml` edit (`server.openBrowserOnStart` stays accepted as an inert compatibility key); `v0.1.6` upgrades additionally apply the one-way Schema 17 → 18 and Format 5 → 6 transition documented in [section 44.8](#448-schema-18-18--m14-context-refs-v1-backup-format-6-formatversion-6-and-rollback).
- **Daemon start and two-baseline LaunchAgent upgrade drills (`TASK-188`):** Replace any script calling `sorage web` with `sorage daemon start` (or the existing `xyz.rootkernel.sorage` LaunchAgent). When upgrading with a running LaunchAgent, restart or reload the daemon onto the `v0.2.0` binary (`sorage daemon restart` or LaunchAgent bootout/bootstrap); the running `v0.2.0` daemon serves no static Web routes, `/api/v1/session`, or `/api/v1/handoffs/upload`, retains `state/api-token` and `<SORAGE_HOME>/run/daemon.sock`, and leaves zero stale sessions or embedded assets. `TASK-188` executes isolated upgrade drills from **both** baselines (`v0.1.6` `c952238` with running LaunchAgent AND pre-retirement `main` `5c72cc4`), consolidates `CHANGELOG.md` under one `## v0.2.0 - Unreleased` section (covering M12 service profile, M14 Schema 18/Format 6, and M13 breaking Web UI retirement while keeping `SORAGE_VERSION = 0.1.6` until separately authorized release allocation), and updates `README.md`, `docs/ops/README.md`, and `skills/use-sorage/SKILL.md`.
- **Human interface and Gul pin refresh:** Use Gul (`v0.1.1+`) over `<SORAGE_HOME>/run/daemon.sock` for interactive Handoff, Memo, and read-only Channel workflows, or CLI/`sorage mcp`/skills on installations without Gul. Operators and Gul builds targeting Sorage `v0.2.0` refresh their pinned SHA-256 digests for `docs/specs/schemas/openapi-v1.json` and `GET /aquarium/v1/operations` (`74 → 71` operations: `session.exchange`, `handoff.upload`, and `handoff.revise.upload` removed) recorded in `TASK-185`.

### 45.7 Per-Task contract compatibility and migration classification

| Task | Contract class | Compatibility classification | Migration impact |
|---|---|---|---|
| `TASK-184` | Contract (design-only) | Design adoption of `ADR-0043`, Master's `2026-12-25` confirmation and recorded Gul parity evidence, supersessions (`WEB-001`–`WEB-019`, `MEM-014`, `HPR-014`, `GEN-006`, `RUN-012`, `VLT-010`, `BKP-018`, `SEC-003`, `SEC-019`, `API-013`), amendments (`CFG-016`, `API-003`, `API-008`, `MEM-003`, `MEM-015`, `SVC-001`, `SVC-003`, `SVC-006`, `CTX-009`), `RET-001`–`RET-008`, section 45, Gate M13, and `EPIC-027` traceability (preserving §15/§18 rows for live contract tests until `TASK-185`); `intentional no-note` for `CHANGELOG.md` | None (design-only; no code, schema, config, Vault, or backup file changed) |
| `TASK-185` | Contract | **Breaking** CLI and HTTP surface removal (Path A): removes `sorage web` (CLI help/completions/goldens), static routes (`/`, `/assets/app.css`, `/assets/app.js`), `POST /api/v1/session` (`session.exchange`), `POST /api/v1/handoffs/upload` (`handoff.upload`), multipart `POST /api/v1/handoffs/{id}/revise` (`handoff.revise.upload` / `ReviseUpload`), `apps/daemon/src/upload.ts`, `session` bearer context, `WebSecretPort` (`packages/core/src/runtime/tokens.ts`), and `createNodeWebSecretStore` (`packages/adapters/src/token-store.ts`); updates `GET /aquarium/v1/operations` (`74 → 71` operations, 39 `remote: true` unchanged, 76 `errors[]` unchanged), `docs/specs/schemas/openapi-v1.json`, `describe.api[0].digest`, `UNAUTHENTICATED`/`TOKEN_INVALID` recovery strings, `sorage token rotate` output, `daemon-uds-client.json`, `daemon-revise-path-gate.json`, the 4 non-Playwright E2E suites (`aj11-daemon-lifecycle`, `daemon-restart-midrequest`, `aj38-aquarium-service-profile`, `aj39-correlation-refs`), and §15/§18 atomically (with router responses `401` unauthenticated loopback; authenticated/UDS `404` on `/`, `/assets/*`, `/api/v1/session`, `405` on `/handoffs/upload`, `422` on multipart `revise`); preserves all 76 `ERROR_CODES`, loopback `api-token`, UDS `client`, `multipart-engine.ts`/`memo-multipart.ts`, `SEC-018` headers, cookie absence, `config.schema.json`, `web-secret` Git exclusion, and storage | None for storage/config; callers must stop invoking `sorage web`, `/api/v1/session`, `/api/v1/handoffs/upload`, and multipart `/revise`, and Gul updates pinned OpenAPI/manifest digests |
| `TASK-186` | Standard | Internal/build cleanup deleting Web-specific files (`apps/daemon/src/web/`, `apps/daemon/src/web-assets.generated.ts`, `scripts/build-web-assets.ts`, browser `tsconfig`/unit tests, `web-assets.unit.test.ts`), removing `build:web` wiring from the 8 shared build/gate files (`package.json`, `Makefile`, `scripts/build-cli.ts`, `scripts/package.ts`, `biome.json`, `scripts/check-typecheck.ts`, `scripts/toolchain.ts`, `scripts/check-import-boundaries.ts`), updating the 3 shared gate tests (`make-gate.int.test.ts`, `package-failure.int.test.ts`, `preparation-gates.test.ts`), and converting retiring-file doc links to code spans; no public runtime contract change beyond `TASK-185` | None |
| `TASK-187` | Standard | Test-suite re-homing of all 14 Playwright Web E2E suites plus `memo-browser-fixture.ts` (15 Playwright files total, including `aj13-admin` and `aj27-memo-large-bodies`; leaving compiled CLI `serving-safety.e2e.test.ts` untouched) to HTTP-level E2E journeys, Playwright/axe removal with `make deps-lock` `bun.lock` refresh, retiring-file doc-link conversion, and reviewed assertion coverage map; no public runtime contract change | None |
| `TASK-188` | Standard | Assembled Gate M13 qualification (`make test`, `bun run check:sot`, isolated two-baseline upgrade drills from `v0.1.6` + LaunchAgent and pre-retirement `main` `5c72cc4`), consolidated `CHANGELOG.md` `## v0.2.0 - Unreleased` (keeping `SORAGE_VERSION = 0.1.6`), and updated `README.md`, `docs/ops/README.md`, and `skills/use-sorage/SKILL.md`; no contract change beyond `TASK-185` | None beyond `v0.1.6` Schema 17 → 18 / Format 5 → 6 where applicable |

## 46. Closed size-cap abolition, `16 KiB` routing, Schema 19, and Format 7, milestone M15

This section owns the normative `EPIC-030` contract adopted by `TASK-198` under [accepted ADR-0046](../architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) (milestone `M15`, intended `v0.2.1` shared with completed `EPIC-029`, Source of Truth version `0.18.0`). Sections 2, 11, 13, 15–16, 18, 38.1–38.8, 39, 41, and 43 cross-reference this section while keeping §15/§16 error rows and §18 verb/path lines intact for live contract parsers until `TASK-200` cuts them over atomically.

### 46.1 Numeric-bound classification table

Verified against `HEAD = 1d9f04cff511a1c7959a28b2a1afd5bd58381237`:

| Classification | Bound / symbol | Domain & location | M15 (`EPIC-030`) disposition |
|---|---|---|---|
| Abolished (1/7) | `artifact.maxBytes` (`104,857,600` B default) | Handoff, Memo, Channel, Exchange streamed body/file size checks; `config.schema.json`, `config.ts`, `config-commands.ts`, `config-codec.ts`, `openapi-v1.ts` | Removed from runtime checks and defaults; optional `deprecated: true` integer (`minimum: 1`), validated when present, accepted by `config set artifact.maxBytes <n> --as-user` (`parseLeafValue` + `withLeaf`), ignored at runtime |
| Abolished (2/7) | `EXCHANGE_WORKFLOW_BYTES` (`8,192` B), `EXCHANGE_SUMMARY_BYTES` (`65,536` B), `exchanges.goal` `BETWEEN 1 AND 8192` | `packages/core/src/exchange/exchanges.ts`, `exchange-lifecycle.ts`, `migrations.ts`, Exchange snapshots | Removed live and in Format `7` (non-empty, NUL-free, valid UTF-8 `exchangeText` retained); Schema `19` rebuilds `exchanges` (`>= 1`); Format `5`/`6` retain historical checks when `formatVersion <= 6` |
| Abolished (3/7) | `CHANNEL_NOTE_BYTES` (`8,000` B) | `channel-model.ts`, `channel-validation.ts`, `channel-snapshot.ts` | Removed live and in Format `7` (verbatim `typeof value === "string" && value.isWellFormed()` retained including `""`); Format `3`–`6` retain `<= 8,000` B when `formatVersion <= 6` |
| Abolished (4/7) | `CHANNEL_REF_SCALARS` (`200`) / `CHANNEL_REF_BYTES` (`800` B) | `channel-model.ts`, `channel-validation.ts`, `channel-snapshot.ts` | Removed live and in Format `7` (trimmed non-empty single-line no-control-character UTF-8 retained); Format `3`–`6` retain historical bounds when `formatVersion <= 6` |
| Abolished (5/7) | Memo literal query (`200` scalars / `800` B) | `validateMemoQuery` in `packages/core/src/memo/memos.ts` | Length checks removed inside `validateMemoQuery` (preserving `isWellFormed()` string check); `MEMO_TITLE_SCALARS`/`MEMO_TEXT_BYTES` retained for Memo titles |
| Abolished (6/7) | List `limit` max `200` | Memo `parseMemoListFilter` / OpenAPI, Channel `CHANNEL_LIST_MAX_LIMIT` / HTTP / OpenAPI, Exchange `exchange-store-read.ts` / MCP `exchangePageLimit` | Lifted to any positive safe integer (`1..Number.MAX_SAFE_INTEGER`); defaults (`ui.defaultPageSize` / `CHANNEL_LIST_DEFAULT_LIMIT = 50`) unchanged |
| Abolished (7/7) | `HANDOFF_TIMELINE_LIMIT = 50` fixed clip | `readHandoffTimeline`, CLI `sorage events`, MCP `handoff_events`, HTTP `GET /api/v1/handoffs/{id}/events`, OpenAPI `maxItems: 50` | Kept as default `50`; optional positive safe-integer `--limit` / `limit` with no upper ceiling; `maxItems: 50` and `"up to 50 events"` removed |
| Retained | Identifiers, slugs, handles, single-line titles | Project slugs (`PRJ-003`–`PRJ-005`; `validateProjectSlug` in `packages/core/src/project/project-commands.ts:122-130` enforces non-empty letters/digits of any script with single hyphen separators and **no** 64-character upper cap — noting the discrepancy with dossier §3.2's `1..64` prose; no new runtime cap is added), `CHANNEL_NAME_*` (`64` / `256` B), `CHANNEL_HANDLE_*` (`64` / `256` B), `CHANNEL_TITLE_*` (`200` / `800` B), `MEMO_TITLE_SCALARS` (`200`) / `MEMO_TEXT_BYTES` (`800` B), `exchangeOperationId` (`<= 256` B) | Retained unchanged |
| Retained | Handoff `title`, `comment`/`review`, `decline`/`no-change` `reason` | `handoff-commands.ts` (`title.trim() !== ""`), `reporting-commands.ts` (`isUtf8ExactText`, non-empty, no NUL), `terminal-commands.ts` / `handoffs.ts` (`reason.trim() !== ""`) | Audited in `TASK-198`: zero residual upper byte/scalar caps exist in `packages/core/src/handoff/`; existing non-empty UTF-8 checks retained unchanged |
| Retained | HTTP heap-protection guards (`NFR-005`, `SHR-012`, `MEM-013`) | `MAX_JSON_BODY_BYTES = 1_048_576` (`1 MiB`, `http-kit.ts`); `MEMO_REQUEST_BYTES = 524_288` (`512 KiB`, `memo-routes.ts`); Memo multipart `textFieldBoundBytes = 524_288` (`meta`), `preambleBoundBytes = 65_536`, `headerBoundBytes = 65_536`, `framingBoundBytes = 65_536` (`memo-multipart.ts`) | Retained strictly to prevent daemon heap exhaustion before parsing |
| Retained | M14 correlation references (`CTX-002`, `CTX-003`) | `16` refs per record, `256` UTF-8 B per ref, `4,096` raw UTF-8 B `AQUARIUM_CONTEXT` / header | Retained unchanged |
| Retained | Chunk windows, previews, config knobs, and OS/security bounds | `EXCHANGE_READ_BYTES = 65_536` (`material-read` per-call chunk); Exchange external descriptor (`2,048` B, `validateExchangeExternal`); Exchange wait cursor/token (`512` chars, `exchange-wait.ts`); `MEMO_PREVIEW_BYTES = 512`; `ui.defaultPageSize` (`10..200`); `logging.rotation.maxBytes` (`10_485_760` default) & `maxFiles` (`5`); advisory `gitBackup.largeArtifactWarningBytes` (`26_214_400` default); `ARTIFACT_SERVING_CHUNK_BYTES` (`1 MiB`); `32`-byte API token min; `103`-byte macOS `AF_UNIX` `daemon.sock` path limit | Retained unchanged |

### 46.2 HTTP streamed-vs-buffered routes and error-code delta (`76 -> 74`)

Post-`EPIC-027` (`ADR-0043` Path A already deleted `apps/daemon/src/upload.ts`, `POST /api/v1/handoffs/upload`, and multipart `POST /api/v1/handoffs/{id}/revise`), the live daemon body-carrying routes split strictly into:

- **Unbounded streamed file/body routes:** Path-based `local_only` `POST /api/v1/handoffs/import-path` (`{ path }` streams disk file into `staging/` with no `artifact.maxBytes` cap; JSON envelope stays under `MAX_JSON_BODY_BYTES = 1 MiB`), `POST /api/v1/handoffs/{id}/revise` (`ReviseByPath` `{ path }` streams with no upper cap; JSON envelope stays under `1 MiB`), and streamed `POST /api/v1/memos` (`MemoAddMultipart`) / `PATCH /api/v1/memos/{id}` (`MemoUpdateMultipart`) where `TASK-200` makes **both** `partMaxBytes` and `totalRawBoundBytes` optional/unbounded in `MultipartEnginePolicy` (`apps/daemon/src/memo-multipart.ts` and `multipart-engine.ts`).
- **Heap-bounded JSON and framing paths:** Generic JSON routes (`MAX_JSON_BODY_BYTES = 1 MiB` returning `422 CONFIG_INVALID`), `MemoAddJson` / `MemoUpdateJson` (`MEMO_REQUEST_BYTES = 512 KiB` returning `413 MEMO_TOO_LARGE` directing callers to streamed `multipart/form-data` or `--body-file`), and Memo multipart `meta` (`512 KiB`) plus preamble/header/framing (`64 KiB`) returning `413 MEMO_TOO_LARGE`.
- **Error-code and manifest delta (`TASK-200`):** Retire `ARTIFACT_TOO_LARGE` and `CHN_TOO_LARGE` from `ERROR_CODES`, `operation-catalog.ts`, `error-renderings.json`, `openapi-v1.json`, and sections 15/16 (`76 -> 74` codes). `GET /aquarium/v1/operations` keeps **`71` operations** (`39` `remote: true`) and `sorage mcp` keeps **`59` tools**. `TASK-201` publishes updated `docs/specs/schemas/openapi-v1.json` and raw `GET /aquarium/v1/operations` SHA-256 digests for Gul `SVC-007` re-pinning.

### 46.3 Three-tier `16 KiB` routing (`SHR-013`), Schema 19 rebuild, and Format 7 backup

- **Three-tier content separation (`TASK-199`):**
  1. *New-write inline threshold (`16,384` UTF-8 bytes = `16 KiB`, `CONTENT_INLINE_ROUTING_THRESHOLD_BYTES`):* Applied to new writes across Handoff, Memo (including lowering `snapshotBodyOf`'s `file` routing floor and `inline` ceiling in `memos.ts` from `65,536` to `16,384`), Channel, and Exchange.
  2. *Historical inline validity (`<= 65,536` UTF-8 bytes, `HISTORICAL_CONTENT_INLINE_MAX_UTF8_BYTES`):* Preserved across SQLite readers, `exchange_working_content` `CHECK (... AND size_bytes <= 65536)`, legacy embedded `StoredMemoReceipt` parsing (`parseStoredMemoReceipt`), Format `2` Memo snapshots, and Format `3`–`7` inline snapshot validators with zero repacking (`SHR-009`).
  3. *Live body validation:* Unbounded on `validateMemoBody`, `parseMemoCreate`, `parseMemoUpdate`, and `parseMemoDetail` (no default `65,536` cap; only string type, no NUL, and `isWellFormed()` UTF-8 checks).
- **Three reader-visible contract shifts on new `16,385..65,536`-byte UTF-8 text writes (`SHR-013`):** (1) Handoff `currentArtifact.storageKey` is non-null (`artifacts/<handoff-id>/<artifact-id>/<stored-name>`) instead of `null`; (2) two-phase `SHR-005` staging and post-commit activation (`ARTIFACT_MATERIALIZING`, `CONTENT_MATERIALIZING`, `CONTENT_ACTIVATED`, and `bodyPending: true` before activation) become reachable above `16,384` B; (3) `channel messages` populates `bodyPath` alongside full `body` once materialized (and `body: null, bodyPath: null, bodyPending: true` while unactivated).
- **SQLite Schema `19` (`19 / m15-unbounded-exchange-goal-v1`):** Registered in `productionMigrationPlan().rebuilds` (not `migrations`) using the `ADR-0030` dedicated non-operational connection (`PRAGMA foreign_keys = OFF` outside transaction, `BEGIN IMMEDIATE`, `migration_v19_assertions`, whole-database `PRAGMA foreign_key_check`, restore/verify `PRAGMA foreign_keys = ON`). Preserves all **eight** v18 `exchanges` columns (`id`, `opening_project_id`, `goal` with `CHECK (length(CAST(goal AS BLOB)) >= 1)`, `criteria_json`, `created_at`, `last_seq`, `work_revision`, `notice_compatibility_at`) and verifies all **nine** dependent foreign-key tables (`exchange_members`, `exchange_creation_outcomes`, `exchange_working_content`, `exchange_materials`, `exchange_requests`, `exchange_messages`, `exchange_operation_outcomes`, `exchange_transitions`, `exchange_cleanup_intents`), leaving `exchange_working_content` `size_bytes <= 65536` untouched. `"exchange"` `SchemaSurface` floor stays `16`; known maximum becomes `19`.
- **Global backup Format `7` (`formatVersion: 7`):** Advanced via `codec-snapshot.ts` / `context-refs-snapshot.ts` / `memo-snapshot.ts` while leaving frozen legacy `SNAPSHOT_FORMAT_VERSION = 1` in `backup-snapshot.ts` untouched. Explicit `formatVersion` threading accepts unbounded Exchange `goal`+`criteria`, `request.condition`+`criteria`, transition decision texts, proposal/final `summary`, and Channel `ref`/`handleNote` only in `formatVersion === 7` while preserving Format `5`/`6` historical byte bounds when `formatVersion <= 6` and keeping `<= 65,536`-byte inline acceptance across Formats `3`–`7`. A pinned Format `6` (`v6`) fixture is captured before export advances; `formatVersion > 7` fails closed pre-import with `VAULT_SCHEMA_UNSUPPORTED` (exit `78`).

### 46.4 Public contract compatibility classification (`SHR-013`) and per-Task summary (`EPIC-030`)

| Surface / change | Classification | Consumer & migration impact |
|---|---|---|
| SQLite Schema `19` (`19 / m15-unbounded-exchange-goal-v1`) and global backup Format `7` (`formatVersion: 7`) | **Breaking** (one-way storage/backup upgrade for older binaries) | Pre-M15 binaries fail closed with `STORAGE_SCHEMA_UNSUPPORTED` / `VAULT_SCHEMA_UNSUPPORTED` (exit `78`). Format `1`–`6` restore readers and `16,385..65,536` B historical inline rows remain intact with zero repacking (`SHR-009`); rollback uses a verified Format `6` backup with a matched prior executable into a separate home. |
| `ERROR_CODES` `76 -> 74` (retiring `ARTIFACT_TOO_LARGE` and `CHN_TOO_LARGE` in `errors.ts`, `operation-catalog.ts`, `error-renderings.json`, `openapi-v1.json`, §§15–16) | **Breaking** (removed symbolic error codes and manifest `errors[]` digest change) | Callers matching `ARTIFACT_TOO_LARGE` or `CHN_TOO_LARGE` or pinning `GET /aquarium/v1/operations` SHA-256 (`SVC-007`, including Gul) must drop those two codes and re-pin the new manifest digest published by `TASK-201`. `GET /aquarium/v1/operations` retains `71` operations (`39` `remote: true`) and `sorage mcp` retains `59` tools. |
| `artifact.maxBytes` omitted from `CONFIGURATION_DEFAULTS`, fresh `sorage config show --json` / `GET /api/v1/config`, `config.schema.json` `artifact.required`, and `openapi-v1.json` `artifact.required` (optional `deprecated: true`, `minimum: 1`) | **Breaking** (required-key removal for closed-schema or mandatory-key consumers; backward-compatible for existing `config.yaml` files) | Existing `config.yaml` files carrying `artifact.maxBytes` remain valid (ignored at runtime) and `sorage config set artifact.maxBytes <n> --as-user` stays supported. Consumers assuming `artifact.maxBytes` is always present in `config show --json` / `GET /api/v1/config` or pinning `openapi-v1.json` SHA-256 must treat it as optional and re-pin. |
| Three reader-visible shifts on **new** `16,385..65,536`-byte UTF-8 text writes (`storageKey != null`, two-phase `SHR-005` activation / `bodyPending`, Channel `bodyPath`) | **Breaking** (behavioral contract shift for readers assuming inline-only text up to `65,536` B) | Readers assuming `currentArtifact.storageKey === null`, single-phase synchronous materialization, or `bodyPath === null` on `16,385..65,536` B new writes must handle file-backed `storageKey`, `ARTIFACT_MATERIALIZING` / `CONTENT_MATERIALIZING` / `bodyPending: true`, and populated `bodyPath`. Pre-upgrade historical inline rows stay inline without repacking. |
| `MEMO_TOO_LARGE` message/recovery narrowed strictly to HTTP buffered JSON (`512 KiB`) and multipart `meta`/framing (`512 KiB` / `64 KiB`); streamed Memo multipart `partMaxBytes` and `totalRawBoundBytes` lifted | **Non-breaking** (relaxes streamed rejections; code, HTTP `413`, and buffered heap guards unchanged) | Clients sending streamed multipart or CLI/MCP bodies are no longer rejected on body size; buffered JSON clients still receive `413 MEMO_TOO_LARGE` directing them to streamed `multipart/form-data` or `--body-file`. |
| Lifting `limit` `200` upper ceilings on Memo/Channel/Exchange list, messages, history, and wait surfaces, plus removing `EXCHANGE_WORKFLOW_BYTES`, `EXCHANGE_SUMMARY_BYTES`, `CHANNEL_NOTE_BYTES`, `CHANNEL_REF_*`, and `validateMemoQuery` length caps | **Non-breaking** (strictly widens accepted inputs while keeping defaults and positive safe-integer validation) | Existing callers stay valid; OpenAPI `limit` schema changes (`maximum: 200` removed) contribute to the updated `openapi-v1.json` digest (`SVC-007`). |
| Adding optional positive safe-integer `--limit` / `limit` (default `50`, no upper ceiling) on CLI `sorage events`, MCP `handoff_events`, and HTTP `GET /api/v1/handoffs/{id}/events` (removing `listContinuation.maxItems: 50`) | **Non-breaking** (additive optional parameter; omitted `limit` keeps default `50`) | Existing callers omitting `limit` observe the same default `50` events; callers needing more pass `--limit` / `limit` explicitly. |

| Task | Class | Summary |
|---|---|---|
| `TASK-198` | Contract (doc-only) | Adopts `ADR-0046`, dated earlier-ADR amendments, §46 numeric-bound table and three-tier routing contract, 23 requirement amendments, Gate M15 (`EPIC-030` scope), SoT `0.18.0`, and `TASK-198`–`TASK-201` traceability (`intentional no-note` for `CHANGELOG.md`) |
| `TASK-199` | Contract | Schema `19` `exchanges` rebuild, `16 KiB` write routing vs `65,536` B historical inline, Format `7` backup export (+ pinned `v6` fixture), optional deprecated `artifact.maxBytes`, core/adapter cap abolition, and `readHandoffTimeline` `limit` |
| `TASK-200` | Contract | Streamed HTTP Memo multipart (`partMaxBytes` + `totalRawBoundBytes` lifted), `76 -> 74` error cutover, lifted CLI/MCP/HTTP/OpenAPI `limit` ceilings, optional `events` `limit`, `openapi-v1.json` / `02-config-show.json` / `mcp-tools.json` updates, and five-skill sync (three byte-identical `exchange-loop.md` copies) |
| `TASK-201` | Standard | Isolated Schema `18 -> 19` / zero-repack / Format `7` / forward-refusal / Format `6` rollback drills, `20 KiB` reader-visible E2E, full `make test`, qualification record, `docs/ops/README.md`, `CHANGELOG.md`, and Gul `SVC-007` SHA-256 digests (`SORAGE_VERSION` stays `0.1.6`) |
