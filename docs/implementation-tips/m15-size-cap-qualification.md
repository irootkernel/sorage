# M15 Size-Cap Abolition and `16 KiB` Write Routing Qualification Record

This qualification record documents the `TASK-201` isolated Schema `18 -> 19` upgrade and zero-repack drill, Format `7` export/verify/restore proof, forward refusals, matched-binary Format `6` rollback, `20 KiB` reader-visible and lifted-cap E2E coverage, and Gul `SVC-007` SHA-256 contract pins for `EPIC-030` ([ADR-0046](../architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15)). Operational steps live in [docs/ops/README.md](../ops/README.md#m15-size-cap-abolition-and-16-kib-write-routing-schema-19-and-format-7-epic-030).

## 1. Qualified executable identities and Gul `SVC-007` contract pins

All drills ran on Apple Silicon macOS (`darwin-arm64`) against isolated temporary `SORAGE_HOME` directories under `/tmp/sorage-epic030-drill-work` using managed Bun `1.4.2` and Node `26.7.0`. `SORAGE_VERSION` remains `0.1.6` in source until separately authorized release allocation.

| Artifact | Role | Revision / source | SHA-256 |
|---|---|---|---|
| `sorage-base` | Pre-`EPIC-030` baseline (Schema `18`, Format `6`) | `1d9f04cff511a1c7959a28b2a1afd5bd58381237` (detached temp worktree) | `7082de82f7fd8eb8b51e6308a548f9b5eeaf76a1b5464b8792cf6bdb89c733d3` |
| `dist/sorage` (`build:cli`) | `EPIC-030` candidate (Schema `19`, Format `7`) | `ff3077e8a87a2440dc74dc0f8c5d6c5f9cd84577` (test/docs-only `TASK-201` delta) | `f00f33b3835ba041881f67daf19d2c9b6225512ace05f2dd86661bd8446660b9` |
| [openapi-v1.json](../specs/schemas/openapi-v1.json) | Gul `SVC-007` OpenAPI 3.1 contract | Tracked schema (`describe.api[0].digest`) | `ffa79fec279c332984ed80ca3f408ecabccfe9f0bee5067725ec970b1c4a5a6a` |
| `GET /aquarium/v1/operations` | Gul `SVC-007` operation manifest (raw bytes) | 71 operations, 39 `remote: true`, 74 `errors[]` | `38292a68da635cafb1afef1d2f94f41726ad598b9e4962012638ac7abc59dae4` |

## 2. Isolated Schema `18 -> 19`, zero-repack, Format `7`, refusal, and rollback drill

Seeded `home-upgrade/` with baseline `sorage-base` containing registered Projects `alpha` and `beta`, inline `30,000`-byte UTF-8 Handoff (`storageKey: null`), Memo, and Channel bodies (all inside `16,385..65,536` UTF-8 bytes), and one Exchange (`goal: "Baseline Schema 18 goal"`). Exported and verified a baseline Format `6` backup (`counts: {"artifacts":1,"channels":1,"events":9,"exchanges":1,"handoffs":1,"memos":1,"projects":2}`) and cloned an immutable copy (`backup-f6/`).

| Step | Binary | Command / check | Exit | Key observed result |
|---|---|---|---|---|
| 1. Baseline seed & backup | `sorage-base` | `backup run` / `backup verify` | `0` / `0` | `formatVersion: 6`; 3 `content_records` rows at `30000` B with `inline_text IS NOT NULL`, `storage_key: null`; `schema_migrations` max `18` |
| 2. Pre-upgrade preflight | `dist/sorage` | `preflight --json` | `78` | `status: "upgrade_required"`, `db.schema: blocking` |
| 3. In-place upgrade & export | `dist/sorage` | `backup run --as-user --json`, then `preflight --json` | `0` / `0` | `status: "compatible"`; `schema_migrations` adds `19 / m15-unbounded-exchange-goal-v1`; `formatVersion: 7` |
| 4. Zero-repack SQL proof | `bun:sqlite` (read-only) | Inspect `content_records`, `exchanges`, `PRAGMA foreign_key_check` | `0` | All three `30,000`-byte rows remain `inline_text IS NOT NULL`, `storage_key: null` with identical SHA-256 digests (`17ead072...`, `10281cc2...`, `26d05a89...`); `exchanges` CHECK no longer caps `8192`; `foreign_key_check: []`; baseline `goal` preserved |
| 5. Format `7` verify & restore | `dist/sorage` | `backup verify`, `vault verify`, restore into `home-restored/`, `vault verify` | `0` | Byte-exact `30,000`-byte Handoff/Memo/Channel bodies restored inline (`storage_key: null`) |
| 6. Forward refusal (Schema `19`) | `sorage-base` | `preflight --json` / `project list --json` on `home-upgrade/` | `78` / `78` | `status: "unsupported"` / `error.code: "STORAGE_SCHEMA_UNSUPPORTED"` |
| 7. Forward refusal (Format `7`) | `sorage-base` | `backup restore --from home-upgrade/vault --dry-run --as-user --json` | `78` | `error.code: "VAULT_SCHEMA_UNSUPPORTED"` |
| 8. Matched-binary rollback | `sorage-base` | Restore `backup-f6/` into `home-rollback/` (`--dry-run`, `--confirm`, `vault verify`) | `0` | Byte-exact `30,000`-byte Handoff/Memo/Channel bodies and baseline Exchange `goal` restored |

## 3. E2E coverage and honest limits

- **Updated legacy E2E suites:** [aj18-http-compose-body.e2e.test.ts](../../test/e2e/aj18-http-compose-body.e2e.test.ts) (deprecated `artifact.maxBytes` no longer refuses with `ARTIFACT_TOO_LARGE`), [aj23-memo-backup.e2e.test.ts](../../test/e2e/aj23-memo-backup.e2e.test.ts) (`formatVersion: 7`), [aj27-memo-large-bodies.e2e.test.ts](../../test/e2e/aj27-memo-large-bodies.e2e.test.ts) (deprecated `artifact.maxBytes` non-enforcement on multipart writes and replays while keeping `413 MEMO_TOO_LARGE` on `>512 KiB` buffered JSON), [aj38-aquarium-service-profile.e2e.test.ts](../../test/e2e/aj38-aquarium-service-profile.e2e.test.ts) (`74` `errors[]`), [aj39-correlation-refs.e2e.test.ts](../../test/e2e/aj39-correlation-refs.e2e.test.ts) (`74` `errors[]` and `formatVersion: 7`), and [handoff-shared-content.e2e.test.ts](../../test/e2e/handoff-shared-content.e2e.test.ts) (`16,383`/`16,384`/`16,385` routing boundary).
- **New `EPIC-030` E2E suite:** [m15-size-cap-abolition.e2e.test.ts](../../test/e2e/m15-size-cap-abolition.e2e.test.ts) covers `20 KiB` reader-visible routing across Handoff, Memo (including literal `--query` across file-backed body), Channel (`bodyPath` alongside `body`), and Exchange (`state/` working files read via `material-read`); `2 MiB` streamed CLI Handoff/Memo imports and HTTP `MemoAddMultipart`/`MemoUpdateMultipart` alongside `413 MEMO_TOO_LARGE` on `>512 KiB` buffered JSON; and lifted `>8,192` B Exchange `goal`, `>65,536` B `propose --summary`, `>800` B Channel `--ref`, `>8,000` B `ack --note`, `>800` B Memo `--query`, `205` list limits across Memo/Channel/Exchange, and `60` `events` rows across CLI, HTTP, and compiled MCP (`handoff_events`, `exchange_history`).
- **Honest limits:** The single full `make test` gate passed (`exit 0`, `0` failures, `254,938 ms`) on the `TASK-201` candidate, including `cli-channels.int.test.ts` updated for lifted `--limit` values above `200`, `channel-read-routes.unit.test.ts`, and `cli-shell.test.ts`. Temporary drill directories and the detached baseline worktree were removed after execution, and the developer's real `~/.sorage` was untouched. `SORAGE_VERSION` remains `0.1.6`; no installation, push, tag, notarization, Developer ID signing, OS crash/power-loss qualification, or GitHub Release publication is claimed.
