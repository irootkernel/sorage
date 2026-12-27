# Requirement Traceability

## 1. Purpose

This document connects every normative requirement in [required-specification.md](required-specification.md) to the Tasks in [../roadmap/README.md](../roadmap/README.md) that implement it and to the evidence that proves it.

It exists so that three questions have mechanical answers: which Tasks a requirement depends on, which requirements a Task is allowed to change, and which requirements are still uncovered.

The roadmap is the source of the mapping; this document is derived from the `Requirements` column of its Task rows, so a change here that is not also a change there is a defect rather than a decision.

Milestone values come from the specification and name the release gate at whose passing the requirement must be fully satisfied, as defined in section 1 of [required-specification.md](required-specification.md).

`scripts/sot-check`, delivered by `TASK-008`, reads section 3 and compares it with the roadmap without writing or regenerating it; maintainers update both owners together. The check fails when the two disagree, when a Task cites an identifier that does not exist, when a requirement that is not `Deferred` has no citing Task, or when every citing Task of a requirement belongs to a later milestone than the requirement itself.

## 2. Requirement group map

| Requirement group | Milestone | Implementing tasks | Acceptance evidence (AJ ids / test layer) |
|---|---|---|---|
| GEN-001 to GEN-015 | M1, M2, M4 | `TASK-005`, `TASK-008`, `TASK-051`, `TASK-080`, `TASK-082`, `TASK-103`, `TASK-125`, `TASK-001` to `TASK-002`, `TASK-039` to `TASK-042`, `TASK-064` to `TASK-065`, `TASK-136`, `TASK-138`, `TASK-160`, `TASK-177`, `TASK-178`, `TASK-184` | AJ-01, AJ-02, AJ-16, AJ-17, AJ-26, AJ-38; the dependency-boundary check in `make test-prepare` and the clean-home run in `make test-int`. TASK-125 extends GEN-014 to the MCP-first skill under EPIC-018. EPIC-020 preserves dependency boundaries and compiled distribution coverage while removing obsolete scaffolding and redundant preparation. See the M10 shared-contract amendments and AJ-34 to AJ-37. M11 `TASK-160` refines `skills/use-sorage/SKILL.md` wording while preserving its 35-tool domain scope. M12 `TASK-177`/`TASK-178` extend `GEN-005` with the UDS listener. M13 `TASK-184` supersedes `GEN-006` under `ADR-0043` (Web UI retired in favor of Gul). |
| INIT-001 to INIT-017 | M1, M3 | `TASK-009`, `TASK-012` to `TASK-014`, `TASK-020`, `TASK-025`, `TASK-043`, `TASK-053`, `TASK-056`, `TASK-059`, `TASK-068` to `TASK-069`, `TASK-073`, `TASK-118`, `TASK-149`, `TASK-154`, `TASK-158` | AJ-01, AJ-02, AJ-16; `make test-int` for idempotent init and `make test-contract` for the milestone-scoped `doctor` catalog snapshot, the shared Vault-open guidance correction in TASK-118, and M11 `SORAGE_HOME` logging isolation (`TASK-149`) and `DoctorContext` caching/decomposition (`TASK-154`, `TASK-158`). |
| CFG-001 to CFG-020 | M1 | `TASK-010` to `TASK-013`, `TASK-015`, `TASK-026`, `TASK-045`, `TASK-061`, `TASK-063`, `TASK-072`, `TASK-147`, `TASK-148`, `TASK-149`, `TASK-156`, `TASK-184` | AJ-01, AJ-13; `make test-unit` for schema defaults and the comment round-trip, `make test-int` for atomic writes and ETag conflict, `make test-contract` for the schema against the example; M11 restores daemon-routed `config set` parity (`TASK-147`, `TASK-148`), fixes `$EDITOR` fallback (`TASK-149`) and moves YAML AST mechanics behind adapter ports (`TASK-156`); M13 `TASK-184` amends `CFG-016` to drop bundled Web UI wording while preserving `config.schema.json` `schemaVersion: 1`. |
| RUN-001 to RUN-014 | M1, M2, M3 | `TASK-009`, `TASK-024`, `TASK-026`, `TASK-036`, `TASK-052`, `TASK-056`, `TASK-059`, `TASK-061`, `TASK-073`, `TASK-121`, `TASK-122`, `TASK-006` to `TASK-007`, `TASK-042` to `TASK-045`, `TASK-068` to `TASK-069`, `TASK-137`, `TASK-149`, `TASK-151`, `TASK-153`, `TASK-156`, `TASK-160`, `TASK-174`, `TASK-178`, `TASK-184`, `TASK-185`, `TASK-188` | AJ-01, AJ-09, AJ-11; `make test-int` for locks, drain, and `SERVICE_PAUSED`, `make test-contract` for health, readiness, and version. EPIC-018 amends RUN-002 and RUN-009 with the zero-write read exceptions in TASK-121, implemented by TASK-122. TASK-137 verifies command-local connection ownership, reuse, startup behavior and the zero-write read boundary. M11 adds owner-checked daemon lock release and isolated logging (`TASK-149`), migrator short-circuiting (`TASK-151`), non-blocking daemon backup/sweep (`TASK-153`), plist port extraction (`TASK-156`) and daemon/web CLI backoff (`TASK-160`). M13 `TASK-184` supersedes `RUN-012` (`sorage web`), while `TASK-185` and `TASK-188` preserve `sorage daemon` (`RUN-006`) and LaunchAgent (`RUN-007`, `RUN-011`) as sole daemon start paths. |
| PRJ-001 to PRJ-024 | M1, M6 | `TASK-015` to `TASK-020`, `TASK-029`, `TASK-050`, `TASK-066`, `TASK-086`, `TASK-158`, `TASK-169` | AJ-03, AJ-05, AJ-19; `make test-int` for worktree folding, binding replacement, and archived sends; M11 `TASK-158` returns binding overlap checks to `core` and moves `openHandoffCount` into a Handoff-owned stats adapter. |
| VLT-001 to VLT-024 | M1, M2 | `TASK-003`, `TASK-012`, `TASK-021` to `TASK-026`, `TASK-029` to `TASK-030`, `TASK-032`, `TASK-034` to `TASK-035`, `TASK-044`, `TASK-046`, `TASK-052`, `TASK-055`, `TASK-063`, `TASK-118`, `TASK-120`, `TASK-149`, `TASK-157`, `TASK-168`, `TASK-169`, `TASK-184` | AJ-08 to AJ-10; `make test-int` for the intent log and the seven crash points, plus `sorage doctor` and `sorage vault verify` for exhaustive checksums, the shared Vault-open guidance correction in TASK-118, the TASK-120 policy-check and re-assertion precision, and M11 `adoptMarker` cleanup (`TASK-149`) and shared atomic-fs/maintenance extraction (`TASK-157`). M13 `TASK-184` supersedes `VLT-010` Web preview streaming while preserving HTTP safe streaming (`API-010`, `SVC-012`). |
| HND-001 to HND-027 | M1, M11 | `TASK-027` to `TASK-030`, `TASK-032` to `TASK-033`, `TASK-035`, `TASK-038` to `TASK-039`, `TASK-080` to `TASK-082`, `TASK-084`, `TASK-086`, `TASK-103`, `TASK-147`, `TASK-149`, `TASK-151`, `TASK-155`, `TASK-158`, `TASK-161`, `TASK-163`, `TASK-164`, `TASK-182`, `TASK-187` | AJ-04, AJ-06, AJ-07, AJ-08, AJ-17, AJ-18, AJ-26; `make test-unit` for the transition table and `make test-contract` for the public representation. M11 adopts `HND-027` (self-handoff prohibition) in `TASK-147`, enforces it with unified role resolution in `TASK-149`, fixes fan-out marker handle leaks in `TASK-151`, and cleans up read/next-actor internals in `TASK-155` and `TASK-158`. M13 `TASK-187` re-homes `AJ-18` body creation onto `POST /api/v1/handoffs/import-path` JSON `body` and CLI `sorage send --body` (`HND-023`). |
| REV-001 to REV-017 | M1 | `TASK-027`, `TASK-031` to `TASK-032`, `TASK-049` | AJ-04, AJ-07, AJ-13; `make test-unit` for the Note rules and `make test-int` for atomic resolution |
| LIFE-001 to LIFE-018 | M1 | `TASK-028`, `TASK-033` to `TASK-034`, `TASK-049`, `TASK-081`, `TASK-148`, `TASK-161` | AJ-04, AJ-07, AJ-10, AJ-17; `make test-int` for terminal immutability, tombstone rejection, retention, and the two-phase deletion; M11 `TASK-148` restores User-admin enforcement on HTTP `archive`, `unarchive` and `deletion-reject` and forwards `reason`. |
| CLI-001 to CLI-025 | M1, M3, M4, M6 | `TASK-013`, `TASK-026`, `TASK-040`, `TASK-055`, `TASK-057`, `TASK-067`, `TASK-086`, `TASK-111`, `TASK-113`, `TASK-116`, `TASK-121`, `TASK-122`, `TASK-123`, `TASK-124`, `TASK-004` to `TASK-005`, `TASK-017` to `TASK-018`, `TASK-029` to `TASK-034`, `TASK-036` to `TASK-037`, `TASK-064` to `TASK-065`, `TASK-080` to `TASK-082`, `TASK-147`, `TASK-148`, `TASK-151`, `TASK-159`, `TASK-160`, `TASK-167`, `TASK-171`, `TASK-174` | AJ-01 to AJ-10, AJ-17, AJ-19; `make test-contract` for golden envelopes, exit-code categories, and cursors; from EPIC-017, TASK-111 amends CLI-020's wait continuation with TASK-113 implementing and TASK-116 qualifying; EPIC-018 adds CLI-012's `revise --body` in TASK-121 and TASK-124 and cites CLI-020 for the rebuilt waits in TASK-122 and TASK-123. M11 restores daemon-routed `config set` User-admin parity (`TASK-147`, `TASK-148`), fixes `inbox --wait` storage lifetimes (`TASK-151`), introduces lazy CLI bootstrap (`TASK-159`), fixes completion (`TASK-160`) and aligns `CLI-018` package exports and allowlists (`TASK-167`). |
| API-001 to API-013 | M2, M5 | `TASK-042`, `TASK-045` to `TASK-048`, `TASK-060`, `TASK-067`, `TASK-070`, `TASK-084`, `TASK-147`, `TASK-148`, `TASK-153`, `TASK-161`, `TASK-163`, `TASK-164`, `TASK-170`, `TASK-176`, `TASK-180`, `TASK-184`, `TASK-185`, `TASK-187` | AJ-11, AJ-12, AJ-13, AJ-18; `make test-contract` for the symbolic-error to HTTP-status matrix and the DTOs; M11 fixes HTTP retention, revise and JSON-parsing defects (`TASK-147`, `TASK-148`). `TASK-153` moved uploads to streaming `push-sink` and skipped replay spooling for unkeyed requests. `TASK-161` removed the replay spool and unified HTTP replay on Core SQLite receipts under [interface section 42.4](interfaces-and-operations.md#424-m11-adr-0039-public-contract-classification). M13 `TASK-184` supersedes `API-013` and amends `API-003` (Memo multipart under `SHR-012`) and `API-008`; `TASK-185` removes `POST /api/v1/handoffs/upload` and multipart `revise` while keeping all 76 `API-011` error codes and Memo multipart; `TASK-187` re-homes HTTP suites. |
| WEB-001 to WEB-019 | M2, M5, Deferred | `TASK-045`, `TASK-047` to `TASK-051`, `TASK-058`, `TASK-060`, `TASK-067`, `TASK-084`, `TASK-136`, `TASK-150`, `TASK-161`, `TASK-162`, `TASK-163`, `TASK-164`, `TASK-170`, `TASK-171`, `TASK-172`, `TASK-173`, `TASK-184` | **Superseded in M13 by [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) (`TASK-184`, `EPIC-027`).** Historical M2/M5/M11 delivery covered AJ-12, AJ-13, AJ-18 under Playwright/axe; M13 retires the bundled Web UI (`RET-001`–`RET-008`), moves the human interface to Gul, and re-homes browser journeys to HTTP-level E2E with a coverage map (`TASK-187`). |
| BKP-001 to BKP-026 | M3 | `TASK-061`, `TASK-065`, `TASK-120`, `TASK-123`, `TASK-052` to `TASK-058`, `TASK-105` to `TASK-110`, `TASK-153`, `TASK-155`, `TASK-156`, `TASK-165`, `TASK-161`, `TASK-173`, `TASK-184` | AJ-14, AJ-15; `make test-int` with the fault-injection Git adapter, plus `sorage backup verify`; M9 event atomicity and ledger recovery in AJ-27/AJ-28; TASK-123 carries the rebuilt Channel records through BKP-023 under EPIC-018. M11 offloads daemon backup runs asynchronously (`TASK-153`), caches timezone formatters (`TASK-155`), moves Git CLI mechanics behind `VaultGitRepository` (`TASK-156`), flattens V5 export onto `SnapshotDomainCodec` behind characterization goldens while preserving Format 1–5 restore readers (`TASK-165`) and splits `backup-commands.ts` (`TASK-166`). M13 `TASK-184` supersedes `BKP-018` Web backup indicator (`BKP-016` and `GET /api/v1/backup/status` remain authoritative). |
| SEC-001 to SEC-021 | M1, M2 | `TASK-011`, `TASK-013`, `TASK-018`, `TASK-035`, `TASK-052`, `TASK-057`, `TASK-063`, `TASK-068`, `TASK-123`, `TASK-006` to `TASK-007`, `TASK-023` to `TASK-025`, `TASK-027` to `TASK-028`, `TASK-040` to `TASK-044`, `TASK-060` to `TASK-061`, `TASK-070` to `TASK-071`, `TASK-105` to `TASK-110`, `TASK-137`, `TASK-153`, `TASK-156`, `TASK-157`, `TASK-162`, `TASK-177`, `TASK-178`, `TASK-180`, `TASK-184`, `TASK-185`, `TASK-187` | AJ-08, AJ-10, AJ-12, AJ-13, AJ-38; the security matrix inside `make test` and the crash-point suite in `make test-int`; M9 event atomicity and ledger recovery in AJ-27/AJ-28; TASK-123 carries the rebuilt Channel events under SEC-012 in EPIC-018; TASK-137 preserves real SQLite transaction, conflict, rollback and event-atomicity behavior through connection reuse. M11 adds streaming artifact sweep and token-rotation session pruning (`TASK-153`) and preserves transaction/exec safety through `core`/adapter cleanup (`TASK-156`, `TASK-157`). M12 adds UDS `client` confinement (`TASK-177`, `TASK-178`, `TASK-180`). M13 `TASK-184` supersedes `SEC-003` and `SEC-019` browser session auth; `TASK-185` and `TASK-187` preserve `SEC-002`, `SEC-017`, `SEC-018`, `SEC-020`, and cookie absence at the HTTP level. |
| NFR-001 to NFR-017 | M1, M3 | `TASK-008`, `TASK-022`, `TASK-027`, `TASK-030`, `TASK-041`, `TASK-047`, `TASK-051`, `TASK-073`, `TASK-080`, `TASK-096`, `TASK-121`, `TASK-122`, `TASK-001` to `TASK-006`, `TASK-014` to `TASK-015`, `TASK-036` to `TASK-037`, `TASK-062` to `TASK-065`, `TASK-083` to `TASK-084`, `TASK-135`, `TASK-136`, `TASK-137`, `TASK-138`, `TASK-147`, `TASK-148`, `TASK-151`, `TASK-152`, `TASK-153`, `TASK-154`, `TASK-155`, `TASK-156`, `TASK-157`, `TASK-158`, `TASK-160`, `TASK-166`, `TASK-167`, `TASK-161`, `TASK-162`, `TASK-163`, `TASK-164`, `TASK-168`, `TASK-170`, `TASK-172`, `TASK-174`, `TASK-175`, `TASK-177`, `TASK-179`, `TASK-183`, `TASK-184` to `TASK-189`, `TASK-191`, `TASK-192`, `TASK-193` | AJ-16; `make test-prepare` for boundaries and the toolchain pin, `make test-contract` for versioned contracts, and the scale run of `TASK-062`; EPIC-018 amends NFR-009 with the read-only inspection exception in TASK-121, implemented by TASK-122; EPIC-020 adopts proportionate verification, removes obsolete checks, preserves migration/read-only boundaries and retains the complete make test and reproducible signed-release gates. M11 records pre-work baselines (`TASK-147`), fixes HTTP/CLI contract defects (`TASK-148`), eliminates migrator lock storms (`TASK-151`), appends v17 indexes (`TASK-152`), optimizes streaming/read I/O (`TASK-153`, `TASK-154`), eliminates runtime cycles with permanent `check:cycles` (`TASK-155`), purifies `core` and restores adapter boundaries (`TASK-156`, `TASK-157`, `TASK-158`), extends `sot-check` to `skills/` (`TASK-160`), reorganizes `core` into bounded directories (`TASK-166`) and enforces package `"exports"` and shared check scripts (`TASK-167`). M13 verifies SOT adoption (`TASK-184`), breaking contract snapshots (`TASK-185`), Web build removal (`TASK-186`), HTTP E2E re-homing (`TASK-187`), and Gate M13 `make test` (`TASK-188`). M14 pins `context_refs` DTO/MCP/OpenAPI contract tests (`TASK-191`, `TASK-192`), SOT checks (`TASK-189`, `TASK-193`), and complete `make test` (`TASK-193`). |
| MEM-001 to MEM-024 | M7 | `TASK-087` to `TASK-094`, `TASK-150`, `TASK-154`, `TASK-161`, `TASK-162`, `TASK-163`, `TASK-184`, `TASK-187` | AJ-20 to AJ-23; pure domain/contract, real SQLite migration and restore, compiled CLI, authenticated daemon, browser (prior to M13), and separately observed skill behavior; M11 debounces Web Memo preview (`TASK-150`) and combines Memo search/preview scan (`TASK-154`). M13 `TASK-184` supersedes `MEM-014` into published client obligations `RET-004`/`RET-005` and amends `MEM-003`/`MEM-015`; `TASK-187` re-homes `AJ-21-B` and `aj27-memo-large-bodies` to HTTP-level Memo recovery (`MEM-007`, `MEM-013`). |
| PFL-001 to PFL-008 | M8 | `TASK-097` to `TASK-100`, `TASK-119`, `TASK-154`, `TASK-158` | Required AJ-24; pure report, real filesystem/DB/WAL inspection, native CLI contracts and source no-write proof; the private-copy write-protection correction and its full-inventory no-write proof in TASK-119; M11 optimizes preflight header/streaming fingerprint I/O (`TASK-154`) and decomposes `preflight.ts` (`TASK-158`). |
| SND-001 to SND-006 | M8 | `TASK-101` to `TASK-102`, `TASK-103` to `TASK-104`, `TASK-119` | Required AJ-25 and AJ-26 for SND-001, SND-004 and SND-005; exact historical receipt lookup, native compiled recovery, expiry/restore/race and no-execution proof; replay-only inspecting a readable write-protected installation in TASK-119 |
| SHR-001 to SHR-015 | M9 | `TASK-105`, `TASK-109`, `TASK-110`, `TASK-111`, `TASK-112`, `TASK-114`, `TASK-116`, `TASK-119`, `TASK-120`, `TASK-121`, `TASK-123`, `TASK-106` to `TASK-108`, `TASK-147`, `TASK-149`, `TASK-151`, `TASK-152`, `TASK-154`, `TASK-157`, `TASK-165`, `TASK-163`, `TASK-164`, `TASK-175`, `TASK-190` | Required AJ-27; design-only adoption in TASK-105, real SQLite/filesystem store, format-3 writer/reader switch, migration and baseline round-trip evidence in TASK-106, domain adoptions in TASK-107 and TASK-108, shared-record usage in TASK-109, assembled qualification in TASK-110; EPIC-017 design adoption of SHR-015 in TASK-111, contention-contract implementation in TASK-112, concurrency qualification in TASK-114, the write-protected-storage classification in TASK-119, and shared-release qualification in TASK-116, and the TASK-120 post-upgrade re-assertion order precision; EPIC-018 amends SHR-005, SHR-009, SHR-012 and SHR-015 in TASK-121, and TASK-123 implements SHR-004, SHR-005, SHR-009 and SHR-012 for the rebuilt Channel storage and listing. See the M10 shared-contract amendments and AJ-34 to AJ-37. M11 amends `SHR-009` in place in `TASK-147` for additive schema `17 / m11-secondary-indexes-v1` and `"exchange"` `SchemaSurface` floor `16` (`TASK-152`), fixes shared inline-limit constants (`TASK-149`), short-circuits no-op migrations (`TASK-151`), switches `removeContentRecordInTx` to point-lookup `EXISTS` (`TASK-154`), and decomposes `content-store.ts`/`intent-log.ts` (`TASK-157`). M14 `TASK-190` appends additive schema `18 / m14-context-refs-v1` and Format 6 snapshot export while preserving Format 1–5 legacy restore readers and forward refusal (`SHR-009`, `SHR-010`). |
| CHN-001 to CHN-014 | M9 | `TASK-105`, `TASK-109`, `TASK-110`, `TASK-111`, `TASK-121`, `TASK-123`, `TASK-125`, `TASK-126`, `TASK-113` to `TASK-119`, `TASK-149`, `TASK-156` | Required AJ-28 and AJ-29; design-only adoption in TASK-105, domain/CLI/backup delivery in TASK-109, assembled qualification and consumer walkthrough in TASK-110; EPIC-017 design adoption of CHN-012 and the CHN-006, CHN-007, and CHN-010 amendments in TASK-111, result-semantics implementation in TASK-113, concurrency qualification in TASK-114, the Channel create and database-schema recovery corrections in TASK-117, the shared Vault-open guidance correction in TASK-118, the write-protected replay-only correction in TASK-119, skill and guidance in TASK-115, and shared-release qualification in TASK-116; EPIC-018's TASK-121 adopts the rebuilt CHN-001 to CHN-014 contract under ADR-0034, TASK-123 rebuilds the domain on it, TASK-125 teaches the five-step loop, and TASK-126 requalifies. M11 passes `CHANNEL_BODY_CAPTURE_CODES` in `stageAccepted` (`TASK-149`), injects `Clock` into `channels.ts` (`TASK-156`) and decomposes `core/channels.ts` (`TASK-166`). |
| RDR-001 to RDR-005 | M9 | `TASK-121`, `TASK-122`, `TASK-126`, `TASK-137`, `TASK-138`, `TASK-151`, `TASK-159` | Required AJ-30; design-only adoption in TASK-121, the shared read primitive, persistent WAL, the storage-state refusals and the sidecars-absent rule implemented by TASK-122, and the sandboxed journey requalified by TASK-126. TASK-137 preserves native zero-write reads during resource reuse; TASK-138 requalifies the integrated candidate without inventing another journey. See the M10 shared-contract amendments and AJ-34 to AJ-37. M11 preserves zero-write reads across per-poll `inbox --wait` storage reuse (`TASK-151`) and lazy CLI bootstrap (`TASK-159`). |
| MCP-001 to MCP-006 | M9 | `TASK-121`, `TASK-124`, `TASK-125`, `TASK-126`, `TASK-159`, `TASK-160`, `TASK-192` | Required AJ-29 and AJ-30; design-only adoption in TASK-121, the STDIO server and 31-tool catalogue implemented by TASK-124, the MCP-first skill observed by TASK-125 (MCP-001, MCP-005), and the assembled journey requalified by TASK-126. See the M10 shared-contract amendments and AJ-34 to AJ-37. M11 preserves `MCP-002` keeper placement and workspace confinement (`TASK-159`) and unifies all 59 tools onto `defineMcpTool()` preserving `MCP-005` golden parity (`TASK-160`). M14 `TASK-192` adds optional `context_refs` to `handoff_send` and `memo_add` (fail-closed `-32602` pre-spawn) and strips `AQUARIUM_CONTEXT` from every spawned CLI child (`MCP-002`, `MCP-005`). |
| HPR-001 to HPR-016 | M9 | `TASK-128` to `TASK-134`, `TASK-137`, `TASK-138`, `TASK-184`, `TASK-187` | Required AJ-31 to AJ-33; design adoption in TASK-128, storage/backup in TASK-129, core/CLI and legacy writers in TASK-130, HTTP/MCP in TASK-131, Web in TASK-132, independent skill observations in TASK-133 and exact-candidate integrated qualification in TASK-134. TASK-137 preserves reading, processing and recipient-comment behavior during connection reuse; TASK-138 qualifies the integrated candidate against those existing contracts. See the M10 shared-contract amendments and AJ-34 to AJ-37. M13 `TASK-184` supersedes `HPR-014` into published client obligation `RET-005`; `TASK-187` re-homes Handoff reporting Web E2E to HTTP (`HPR-013`). |
| GEN-016 to GEN-020 | M8 | `TASK-103` to `TASK-104`, `TASK-136`, `TASK-160` | Required AJ-26; independent frozen-skill decisions and clean installed-resource access. TASK-136 preserves shipped skill-resource links, examples and public tool contracts while relaxing presentation-only assertions. See the M10 shared-contract amendments and AJ-34 to AJ-37. M11 `TASK-160` extends `sot-check` to `skills/` and preserves shipped skill scope. |
| EXC-001 to EXC-022 | M10 | `TASK-139` to `TASK-146`, `TASK-152`, `TASK-154`, `TASK-158`, `TASK-159`, `TASK-165` | AJ-34 through AJ-37; pre-adoption qualification, focused contract checks and the final integrated gate. M11 adds v17 Exchange FK indexes and `"exchange"` `SchemaSurface` floor `16` (`TASK-152`), eliminates Exchange `planRead` $O(S^2/\text{page})$ re-hashing (`TASK-154`), decouples Exchange claim revocation and decomposes `exchange-command-ports.ts` (`TASK-158`), reduces cold `exchange renew` spawn latency via lazy CLI bootstrap (`TASK-159`), and flattens V5 snapshot export (`TASK-165`). |
| SVC-001 to SVC-014 | M12 | `TASK-177` to `TASK-185`, `TASK-188`, `TASK-192` | `AJ-38` and [Gate M12](testing-and-acceptance.md#913-gate-m12-aquarium-service-profile-and-gul-client-contract-end-of-epic-026); design-only adoption and transport probes in `TASK-177`, UDS `client` listener in `TASK-178`, describe/manifest/OpenAPI 3.1 parity in `TASK-179`, 76-code error table and I2 header intake in `TASK-180`, zero-write Channel read routes in `TASK-181`, `disposition=attachment` and zero-write `/api/v1/changes` marker in `TASK-182`, and Gul-shaped client fixture qualification plus `make test` in `TASK-183`. M13 `TASK-184` amends `SVC-001`, `SVC-003`, and `SVC-006` for Web UI retirement, `TASK-185` transitions `GET /aquarium/v1/operations` from 74 to 71 operations (2 JSON `revise` shapes, preserving 39 `remote: true` ops, all 76 `errors[]`, and `client` context), and `TASK-188` qualifies Gate M13. M14 `TASK-192` extends `describe.capabilities` with `"context_refs"` and preserves `SVC-009` advisory-only `Aquarium-Context` header semantics while keeping `GET /aquarium/v1/operations` unchanged. |
| RET-001 to RET-008 | M13 | `TASK-184` to `TASK-188` | [Gate M13](testing-and-acceptance.md#915-gate-m13-web-ui-retirement-end-of-epic-027); design-only parity record, `ADR-0043` adoption, supersessions/amendments, and published client obligations in `TASK-184`; Path A removal of `sorage web`, static shell/asset routes, `POST /api/v1/session`, `POST /api/v1/handoffs/upload`, multipart `revise`, `session` context, `WebSecretPort`, and `createNodeWebSecretStore` (`74 → 71` manifest ops) plus updating the 4 non-Playwright E2E suites in `TASK-185`; deleting Web-specific files (`apps/daemon/src/web/`, `web-assets.generated.ts`, `scripts/build-web-assets.ts`, browser tests/tsconfigs, `web-assets.unit.test.ts`), removing `build:web` wiring from the 8 shared build/gate files, and updating the 3 shared gate tests in `TASK-186`; HTTP-level re-homing of all 14 Playwright Web E2E suites plus `memo-browser-fixture.ts` (15 Playwright files total; leaving compiled CLI `serving-safety.e2e.test.ts` untouched), Playwright/axe removal, `bun.lock` refresh, and reviewed assertion coverage map in `TASK-187`; assembled `make test`, two-baseline upgrade drills (`v0.1.6` + LaunchAgent and pre-retirement `main`), consolidated `CHANGELOG.md` `## v0.2.0 - Unreleased`, and updated `README.md`, `docs/ops/README.md`, and `skills/use-sorage/SKILL.md` in `TASK-188`. |
| CTX-001 to CTX-010 | M14 | `TASK-184`, `TASK-185`, `TASK-189` to `TASK-193` | `AJ-39` and [Gate M14](testing-and-acceptance.md#914-gate-m14-aquarium-correlation-references-end-of-epic-028); design-only D56 adoption in `TASK-189`, Schema 18 (`18 / m14-context-refs-v1`) and Format 6 backup/legacy restore with D11 replay invariance in `TASK-190`, verbatim list/detail DTOs, CLI `--context-ref`, and CLI-only ambient `AQUARIUM_CONTEXT` with single stderr diagnostic in `TASK-191`, MCP explicit `context_refs` + child env stripping, daemon explicit HTTP carriers vs advisory-only `Aquarium-Context` header, OpenAPI 3.1, and `describe.capabilities` `"context_refs"` in `TASK-192`, and assembled `AJ-39` (INIT-07 Scenarios 3 & 7), upgrade/restore/rollback drills, `make test`, operations, and skill updates in `TASK-193`. M13 `TASK-184`/`TASK-185` amend `CTX-009` to retire the `POST /api/v1/handoffs/upload` carrier alongside the Web UI, keeping the three live HTTP carriers (`POST /api/v1/memos` JSON/multipart and `POST /api/v1/handoffs/import-path`). |

`WEB-016` was the sole `Deferred` requirement (Vault relocation within the MVP is `sorage vault move --to <path>`, delivered by `TASK-026`) and is now superseded and retired in milestone M13 by `TASK-184` under [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13).

Acceptance journeys are numbered per milestone: AJ-01 to AJ-10 close the M1 CLI gate, AJ-11 to AJ-13 close the M2 daemon and Web gate, AJ-14 to AJ-16 close the M3 MVP gate, AJ-17 closes the M4 CLI detail-read gate, AJ-18 closes the M5 Web body-compose gate, AJ-19 closes the M6 Project lifecycle gate, AJ-20 to AJ-23 close the M7 Project Memo gate, required AJ-24 to AJ-26 close the shared M8 gate only after both new Epics, and required AJ-27 to AJ-33 close the M9 gate after EPIC-016, EPIC-017, EPIC-018, EPIC-019 and EPIC-020; AJ-34 to AJ-37 close the M10 gate after EPIC-021, AJ-38 closes the M12 gate after EPIC-026, re-homed HTTP-level `AJ-12`, `AJ-13`, `AJ-18`, `AJ-21-B`, and Web E2E suites plus two-baseline upgrade drills close Gate M13 after EPIC-027, and AJ-39 closes the M14 gate after EPIC-028, as recorded in section 6 of [../roadmap/README.md](../roadmap/README.md).

TASK-096 additionally cites NFR-015 for the M8 checker extension. M8 entries above are requirement-to-test obligations, not executed evidence. The checker recognizes milestones through M15 with dynamic requirement parsing and reports an unsupported milestone value in a requirement or reverse-index row instead of skipping it. TASK-105 adopted the M9 SHR and CHN requirements under [the governance adoption boundary](../governance/README.md#14-m9-registration-and-adoption-boundary) and populated every EPIC-016 Requirements cell and reverse-index row; this adoption is normative design, not delivery evidence, and no AJ-27 or later product task is claimed to have run. TASK-111 adopted SHR-015 and CHN-012 and the CHN-006, CHN-007, CHN-010, and CLI-020 amendments under [the EPIC-017 boundary](../governance/README.md#15-m9-adoption-hardening-registration-boundary) on 2026-10-21 and populated every TASK-111 to TASK-116 citation and the matching reverse index above; this too is design adoption, not delivery evidence, and the EPIC-017 implementation Tasks own their own verification. TASK-121 executed the EPIC-018 adoption on 2026-10-24 under [the registration boundary](../governance/README.md#16-m9-mcp-and-channel-rebuild-registration-boundary): it accepted ADR-0034 after recording both feasibility probes, added the dated ADR-0007, ADR-0030 and ADR-0033 amendments, adopted RDR-001 to RDR-005, MCP-001 to MCP-006 and the rewritten CHN-001 to CHN-014 with the amended RUN-002, RUN-009, NFR-009, CLI-012, SHR-005, SHR-009, SHR-012 and SHR-015 rows, and populated every TASK-121 to TASK-126 citation and the matching reverse index; this too is design adoption, not delivery evidence, and the EPIC-018 implementation Tasks own their own verification.

### Handoff processing registration

[EPIC-019](../roadmap/README.md#epic-019-handoff-processing-status-and-recipient-comment) adopts HPR-001 to HPR-016 and the affected earlier-rule amendments under [ADR-0035](../architecture-decision-records/README.md#adr-0035-handoff-processing-status-and-recipient-comment). Every member Task has its requirements below. AJ-31 to AJ-33 and the expanded shared M9/v0.1.3 gate are verification obligations; design adoption supplies no runtime evidence. The canonical roadmap retains Task ownership, and the [qualification map](../implementation-tips/handoff-reporting-qualification.md) links the implemented flows and reproducible checks after retirement of the temporary execution dossier.

### Pre-release simplification registration

[EPIC-020](../roadmap/README.md#epic-020-pre-release-simplification) registers TASK-135 to TASK-138 against existing requirements under [the governance registration boundary](../governance/README.md#18-pre-release-simplification-registration-boundary). It adds no requirement, milestone or acceptance journey. ADR-0033's 2026-10-28 amendment adopts the shared-release scope; [ADR-0036](../architecture-decision-records/README.md#adr-0036-pre-release-simplification-and-proportionate-verification) remains proposed until TASK-135 adopts the detailed policy. The group map and reverse index record obligations, not evidence of implementation or completed tests. TASK-138 owns final qualification of the integrated cleanup candidate, with applicable prior evidence reused under the policy adopted by TASK-135.

### Exchange adoption

TASK-139 binds the initial EXC and affected shared rows to EPIC-021 and the M10 journeys. The GEN, SHR, RDR, MCP and HPR rows include the EPIC-021 scope amendments and link to the dated ADR decisions. The pre-adoption records establish feasibility only. Implementation and verification remain with the task owners.

### M11 architecture hardening and modernization adoption

[EPIC-022](../roadmap/README.md#epic-022-m11-non-breaking-defect-fixes-hot-path-performance-and-v17-indexes), [EPIC-023](../roadmap/README.md#epic-023-m11-golden-preserving-internal-architecture-cleanup), [EPIC-024](../roadmap/README.md#epic-024-m11-targeted-contract-modernizations-and-qualification), and [EPIC-025](../roadmap/README.md#epic-025-m11-release-hardening-and-regression-coverage) execute `TASK-147` through `TASK-175` in milestone `M11` under [accepted ADR-0038](../architecture-decision-records/README.md#adr-0038-m11-non-breaking-hardening-v17-index-migration-and-internal-architecture-cleanup), [accepted ADR-0039](../architecture-decision-records/README.md#adr-0039-daemon-http-idempotency-unification-onto-core-sqlite-receipts), [accepted ADR-0040](../architecture-decision-records/README.md#adr-0040-separated-web-ui-assets-with-minimal-build-time-embedding), [accepted ADR-0041](../architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage), and [governance section 20](../governance/README.md#20-m11-architecture-hardening-and-modernization-registration-boundary). `TASK-147` adopted `ADR-0038`, `HND-027`, schema `17 / m11-secondary-indexes-v1`, Gate M11, and pre-work baselines in [M11 qualification](../implementation-tips/m11-qualification.md), and populated every `EPIC-022` and `EPIC-023` (`TASK-147`–`TASK-160`) Requirements cell and reverse-index row below; the [2026-11-24 EPIC-023 execution refinement](../governance/README.md#epic-023-execution-refinement-2026-11-24) redistributed those citations across `TASK-155`–`TASK-160` and the appended `TASK-165`–`TASK-167`; this adoption is design authority rather than implementation evidence, and `TASK-161` adopts `ADR-0039` and adds its own requirement citations. `TASK-162` adopts `ADR-0040` and records requirement citations for `TASK-162` through `TASK-164`. `TASK-168` adopts `ADR-0041` for `EPIC-025` (`TASK-168`–`TASK-175`). The roadmap owns implementation status.

### Aquarium cockpit registration, M12 adoption, M13 adoption, and M14 adoption

[TASK-176](../roadmap/README.md#task-176-api-token-gate-for-path-based-revise-imports) cites the existing requirement `API-004`, and its reverse-index row below lists it. [EPIC-026](../roadmap/README.md#epic-026-aquarium-service-profile-and-gul-client-contract) (`TASK-177` through `TASK-183`) executed in milestone `M12` under [accepted ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) and [governance section 21](../governance/README.md#21-aquarium-cockpit-registration-boundary): `TASK-177` recorded Probes A–C, adopted `SVC-001` through `SVC-014`, the six M12 amendments (`GEN-005`, `SEC-001`, `SEC-002`, `SEC-017`, `SEC-020`, `CHN-010`), Gate M12, and `AJ-38`, and populated every `EPIC-026` Requirements cell and reverse-index row below. [EPIC-028](../roadmap/README.md#epic-028-aquarium-correlation-references) (`TASK-189` through `TASK-193`) completed in milestone `M14` under [accepted ADR-0044](../architecture-decision-records/README.md#adr-0044-aquarium-correlation-references-in-m14) and [governance section 21](../governance/README.md#task-189-adoption-2026-12-22): `TASK-189` adopted D56 (Rev 1.7.0, commit `148b86b`), `CTX-001` through `CTX-010`, dated `2026-12-22` amendments to `ADR-0027`, `ADR-0034`, `ADR-0037`, and `ADR-0042`, Gate M14, and `AJ-39`, and populated every `EPIC-028` Requirements cell and reverse-index row below. [EPIC-027](../roadmap/README.md#epic-027-web-ui-retirement) (`TASK-184` through `TASK-188`) executes in milestone `M13` under [accepted ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and [governance section 21](../governance/README.md#task-184-adoption-2026-12-26): `TASK-184` recorded Master's `2026-12-25` parity confirmation and `INIT-08` authorization alongside the Gul parity evidence (`E29-T3`, `E32-T2` 5/5 Pass with `physical_handset: unverified`, `E32-T3` local `v0.1.1` package, and delivered parity evidence record Handoff `4c6e6b41-661e-4110-bcf5-a6a108458bab`), adopted Path A retirement (`session.exchange`, `handoff.upload`, `handoff.revise.upload`, manifest `74 → 71`), `RET-001` through `RET-008`, supersessions of `WEB-001`–`WEB-019`, `MEM-014`, `HPR-014`, `GEN-006`, `RUN-012`, `VLT-010`, `BKP-018`, `SEC-003`, `SEC-019`, and `API-013`, amendments to `CFG-016`, `API-003`, `API-008`, `MEM-003`, `MEM-015`, `SVC-001`, `SVC-003`, `SVC-006`, and `CTX-009`, dated `2026-12-26` amendments to `ADR-0001`, `ADR-0016`, `ADR-0017`, `ADR-0025`, `ADR-0027`, `ADR-0040`, `ADR-0042`, and `ADR-0044`, Gate M13, and every `EPIC-027` Requirements cell and reverse-index row below; this adoption is normative design authority rather than implementation evidence.

### M15 skill-split registration

[EPIC-029](../roadmap/README.md#epic-029-shipped-skill-split-and-use-sorage-diet) (`TASK-194` through `TASK-197`) executes in milestone `M15` under [accepted ADR-0045](../architecture-decision-records/README.md#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration) and [governance section 22](../governance/README.md#22-m15-skill-split-registration-boundary). `TASK-194` adopted `ADR-0045`, added `CHN-015`, updated the affected `GEN`, `CHN`, and `HPR` rows, adopted Gate M15 (`EPIC-029` scope), and populated the matching reverse-index entries below; this adoption is normative design authority rather than implementation evidence.

### M15 size-cap abolition and `16 KiB` routing registration

[EPIC-030](../roadmap/README.md#epic-030-closed-size-cap-abolition-and-16-kib-inline-write-routing) (`TASK-198` through `TASK-201`) executes in milestone `M15` under [accepted ADR-0046](../architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) and [governance section 23](../governance/README.md#task-198-adoption-2026-12-27). `TASK-198` adopted `ADR-0046`, [interface section 46](interfaces-and-operations.md#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15), the 23 requirement amendments, [Gate M15 EPIC-030 extension](testing-and-acceptance.md#size-cap-abolition-and-16-kib-routing-extension-under-epic-030), and populated every `TASK-198` through `TASK-201` citation and reverse-index row below; this adoption is normative design authority rather than implementation evidence.

## 3. Reverse index

This section lists every requirement identifier in the specification with the Tasks whose `Requirements` cell cites it, and it is generated from the roadmap rather than maintained by hand.

A requirement cited by several Tasks is normal: one Task usually establishes the behavior and later Tasks extend it into the daemon, the Web UI, or the release gate.

An entry reading `None` for a requirement that is not `Deferred` is a coverage gap and blocks the milestone whose gate the requirement belongs to, and so is a requirement whose citing Tasks all sit in a later milestone than the requirement itself.

| Requirement | Milestone | Tasks |
|---|---|---|
| `GEN-001` | M1 | `TASK-001`, `TASK-005`, `TASK-040`, `TASK-075`, `TASK-077` |
| `GEN-002` | M1 | `TASK-041`, `TASK-064`, `TASK-077`, `TASK-078` |
| `GEN-003` | M1 | `TASK-001` |
| `GEN-004` | M1 | `TASK-041` |
| `GEN-005` | M2 | `TASK-042`, `TASK-177`, `TASK-178` |
| `GEN-006` | M2 | `TASK-042`, `TASK-051`, `TASK-184` |
| `GEN-007` | M1 | `TASK-041` |
| `GEN-008` | M1 | `TASK-041` |
| `GEN-009` | M1 | `TASK-002`, `TASK-136` |
| `GEN-010` | M1 | `TASK-002`, `TASK-041`, `TASK-136`, `TASK-138` |
| `GEN-011` | M1 | `TASK-039`, `TASK-082`, `TASK-139`, `TASK-145`, `TASK-146`, `TASK-160`, `TASK-194`, `TASK-195`, `TASK-196`, `TASK-197`, `TASK-200`, `TASK-201` |
| `GEN-012` | M1 | `TASK-008`, `TASK-065` |
| `GEN-013` | M1 | `TASK-041`, `TASK-051`, `TASK-065` |
| `GEN-014` | M1 | `TASK-039`, `TASK-082`, `TASK-103`, `TASK-125`, `TASK-133`, `TASK-196`, `TASK-197` |
| `GEN-015` | M4 | `TASK-080`, `TASK-082`, `TASK-103`, `TASK-194`, `TASK-196`, `TASK-197` |
| `GEN-016` | M8 | `TASK-103`, `TASK-104`, `TASK-139`, `TASK-145`, `TASK-146`, `TASK-194`, `TASK-195`, `TASK-196`, `TASK-197` |
| `GEN-017` | M8 | `TASK-103`, `TASK-104`, `TASK-196` |
| `GEN-018` | M8 | `TASK-103`, `TASK-104`, `TASK-196` |
| `GEN-019` | M8 | `TASK-103`, `TASK-104`, `TASK-196`, `TASK-197` |
| `GEN-020` | M8 | `TASK-103`, `TASK-104`, `TASK-125`, `TASK-133`, `TASK-136`, `TASK-139`, `TASK-145`, `TASK-146`, `TASK-160`, `TASK-194`, `TASK-195`, `TASK-196`, `TASK-197` |
| `INIT-001` | M1 | `TASK-009` |
| `INIT-002` | M1 | `TASK-009` |
| `INIT-003` | M1 | `TASK-012`, `TASK-043`, `TASK-118` |
| `INIT-004` | M3 | `TASK-059`, `TASK-069` |
| `INIT-005` | M1 | `TASK-012` |
| `INIT-006` | M1 | `TASK-012`, `TASK-073`, `TASK-118` |
| `INIT-007` | M3 | `TASK-053`, `TASK-059` |
| `INIT-008` | M3 | `TASK-056`, `TASK-059` |
| `INIT-009` | M3 | `TASK-059`, `TASK-073` |
| `INIT-010` | M3 | `TASK-059` |
| `INIT-011` | M1 | `TASK-013` |
| `INIT-012` | M1 | `TASK-013` |
| `INIT-013` | M1 | `TASK-012` |
| `INIT-014` | M1 | `TASK-014` |
| `INIT-015` | M1 | `TASK-009`, `TASK-127`, `TASK-149` |
| `INIT-016` | M3 | `TASK-059`, `TASK-069` |
| `INIT-017` | M1 | `TASK-014`, `TASK-020`, `TASK-025`, `TASK-068`, `TASK-118`, `TASK-154`, `TASK-158` |
| `CFG-001` | M1 | `TASK-010`, `TASK-063` |
| `CFG-002` | M1 | `TASK-010`, `TASK-063` |
| `CFG-003` | M1 | `TASK-010`, `TASK-012` |
| `CFG-004` | M1 | `TASK-010` |
| `CFG-005` | M1 | `TASK-010` |
| `CFG-006` | M1 | `TASK-010`, `TASK-198`, `TASK-199`, `TASK-201` |
| `CFG-007` | M1 | `TASK-010` |
| `CFG-008` | M1 | `TASK-010` |
| `CFG-009` | M1 | `TASK-010` |
| `CFG-010` | M1 | `TASK-011` |
| `CFG-011` | M1 | `TASK-011`, `TASK-072` |
| `CFG-012` | M1 | `TASK-011`, `TASK-148` |
| `CFG-013` | M1 | `TASK-013`, `TASK-026` |
| `CFG-014` | M1 | `TASK-026` |
| `CFG-015` | M1 | `TASK-011`, `TASK-061`, `TASK-072` |
| `CFG-016` | M1 | `TASK-013`, `TASK-045`, `TASK-147`, `TASK-148`, `TASK-184` |
| `CFG-017` | M1 | `TASK-015` |
| `CFG-018` | M1 | `TASK-010`, `TASK-149`, `TASK-156` |
| `CFG-019` | M1 | `TASK-011`, `TASK-045`, `TASK-147`, `TASK-148` |
| `CFG-020` | M1 | `TASK-010`, `TASK-198`, `TASK-199`, `TASK-200`, `TASK-201` |
| `RUN-001` | M1 | `TASK-006`, `TASK-009`, `TASK-061`, `TASK-137`, `TASK-151` |
| `RUN-002` | M1 | `TASK-024`, `TASK-056`, `TASK-061`, `TASK-121`, `TASK-122`, `TASK-137`, `TASK-151` |
| `RUN-003` | M1 | `TASK-036`, `TASK-137` |
| `RUN-004` | M1 | `TASK-036` |
| `RUN-005` | M2 | `TASK-042`, `TASK-073`, `TASK-153` |
| `RUN-006` | M2 | `TASK-044`, `TASK-160`, `TASK-174`, `TASK-185` |
| `RUN-007` | M3 | `TASK-059`, `TASK-069`, `TASK-073`, `TASK-074`, `TASK-185`, `TASK-188` |
| `RUN-008` | M2 | `TASK-044`, `TASK-045` |
| `RUN-009` | M1 | `TASK-007`, `TASK-121`, `TASK-122`, `TASK-137`, `TASK-149` |
| `RUN-010` | M1 | `TASK-007` |
| `RUN-011` | M3 | `TASK-059`, `TASK-074`, `TASK-156`, `TASK-188` |
| `RUN-012` | M2 | `TASK-043`, `TASK-160`, `TASK-174`, `TASK-184` |
| `RUN-013` | M2 | `TASK-044`, `TASK-068`, `TASK-149`, `TASK-178` |
| `RUN-014` | M1 | `TASK-026`, `TASK-052` |
| `PRJ-001` | M1 | `TASK-015` |
| `PRJ-002` | M1 | `TASK-015` |
| `PRJ-003` | M1 | `TASK-016` |
| `PRJ-004` | M1 | `TASK-016`, `TASK-020` |
| `PRJ-005` | M1 | `TASK-015` |
| `PRJ-006` | M1 | `TASK-015`, `TASK-018`, `TASK-066`, `TASK-169` |
| `PRJ-007` | M1 | `TASK-018`, `TASK-169` |
| `PRJ-008` | M1 | `TASK-018`, `TASK-169` |
| `PRJ-009` | M1 | `TASK-017` |
| `PRJ-010` | M1 | `TASK-017`, `TASK-169` |
| `PRJ-011` | M1 | `TASK-016` |
| `PRJ-012` | M1 | `TASK-020`, `TASK-029` |
| `PRJ-013` | M1 | `TASK-019` |
| `PRJ-014` | M1 | `TASK-019` |
| `PRJ-015` | M1 | `TASK-019` |
| `PRJ-016` | M1 | `TASK-015`, `TASK-017`, `TASK-050`, `TASK-158`, `TASK-169` |
| `PRJ-017` | M1 | `TASK-018`, `TASK-095` |
| `PRJ-018` | M1 | `TASK-018`, `TASK-066` |
| `PRJ-019` | M1 | `TASK-019`, `TASK-029`, `TASK-095`, `TASK-169` |
| `PRJ-020` | M1 | `TASK-019` |
| `PRJ-021` | M1 | `TASK-017` |
| `PRJ-022` | M1 | `TASK-016`, `TASK-017`, `TASK-020`, `TASK-050`, `TASK-128`, `TASK-130`, `TASK-134`, `TASK-158` |
| `PRJ-023` | M6 | `TASK-086` |
| `PRJ-024` | M6 | `TASK-086` |
| `VLT-001` | M1 | `TASK-012` |
| `VLT-002` | M1 | `TASK-012`, `TASK-021`, `TASK-118`, `TASK-149` |
| `VLT-003` | M1 | `TASK-021`, `TASK-118` |
| `VLT-004` | M1 | `TASK-022` |
| `VLT-005` | M1 | `TASK-022` |
| `VLT-006` | M1 | `TASK-022` |
| `VLT-007` | M1 | `TASK-022`, `TASK-199` |
| `VLT-008` | M1 | `TASK-023` |
| `VLT-009` | M1 | `TASK-030` |
| `VLT-010` | M2 | `TASK-046`, `TASK-184` |
| `VLT-011` | M1 | `TASK-032` |
| `VLT-012` | M1 | `TASK-024`, `TASK-032` |
| `VLT-013` | M1 | `TASK-024` |
| `VLT-014` | M1 | `TASK-024`, `TASK-035` |
| `VLT-015` | M1 | `TASK-023`, `TASK-198`, `TASK-199`, `TASK-201` |
| `VLT-016` | M1 | `TASK-023`, `TASK-095`, `TASK-169` |
| `VLT-017` | M1 | `TASK-023`, `TASK-168`, `TASK-169` |
| `VLT-018` | M1 | `TASK-023` |
| `VLT-019` | M1 | `TASK-021`, `TASK-026`, `TASK-052`, `TASK-063`, `TASK-118`, `TASK-149` |
| `VLT-020` | M1 | `TASK-022` |
| `VLT-021` | M1 | `TASK-024`, `TASK-029`, `TASK-035`, `TASK-157` |
| `VLT-022` | M1 | `TASK-003`, `TASK-024`, `TASK-035`, `TASK-157` |
| `VLT-023` | M1 | `TASK-025`, `TASK-034`, `TASK-044`, `TASK-055` |
| `VLT-024` | M1 | `TASK-012`, `TASK-021`, `TASK-120` |
| `HND-001` | M1 | `TASK-027` |
| `HND-002` | M1 | `TASK-029` |
| `HND-003` | M1 | `TASK-028` |
| `HND-004` | M1 | `TASK-028` |
| `HND-005` | M1 | `TASK-027`, `TASK-147`, `TASK-149` |
| `HND-006` | M1 | `TASK-029` |
| `HND-007` | M1 | `TASK-027` |
| `HND-008` | M1 | `TASK-029`, `TASK-035`, `TASK-147`, `TASK-149` |
| `HND-009` | M1 | `TASK-029` |
| `HND-010` | M1 | `TASK-030` |
| `HND-011` | M1 | `TASK-030` |
| `HND-012` | M1 | `TASK-030`, `TASK-128`, `TASK-130`, `TASK-149`, `TASK-182` |
| `HND-013` | M1 | `TASK-028`, `TASK-158` |
| `HND-014` | M1 | `TASK-028`, `TASK-033`, `TASK-095`, `TASK-128`, `TASK-130` |
| `HND-015` | M1 | `TASK-032`, `TASK-095`, `TASK-161` |
| `HND-016` | M1 | `TASK-028` |
| `HND-017` | M1 | `TASK-028`, `TASK-080`, `TASK-081` |
| `HND-018` | M1 | `TASK-029` |
| `HND-019` | M1 | `TASK-028` |
| `HND-020` | M1 | `TASK-030`, `TASK-080`, `TASK-081`, `TASK-149`, `TASK-155` |
| `HND-021` | M1 | `TASK-033`, `TASK-128`, `TASK-130`, `TASK-149` |
| `HND-022` | M1 | `TASK-033` |
| `HND-023` | M1 | `TASK-029`, `TASK-084`, `TASK-187` |
| `HND-024` | M1 | `TASK-030` |
| `HND-025` | M1 | `TASK-028`, `TASK-081`, `TASK-130` |
| `HND-026` | M1 | `TASK-038`, `TASK-039`, `TASK-082`, `TASK-086`, `TASK-103`, `TASK-151`, `TASK-196` |
| `HND-027` | M11 | `TASK-147`, `TASK-149`, `TASK-163`, `TASK-164` |
| `REV-001` | M1 | `TASK-027`, `TASK-128`, `TASK-130` |
| `REV-002` | M1 | `TASK-031`, `TASK-128`, `TASK-130` |
| `REV-003` | M1 | `TASK-031`, `TASK-128`, `TASK-130` |
| `REV-004` | M1 | `TASK-031`, `TASK-128`, `TASK-130` |
| `REV-005` | M1 | `TASK-031`, `TASK-128`, `TASK-130` |
| `REV-006` | M1 | `TASK-031`, `TASK-128`, `TASK-130` |
| `REV-007` | M1 | `TASK-031`, `TASK-128`, `TASK-130` |
| `REV-008` | M1 | `TASK-032`, `TASK-095`, `TASK-128`, `TASK-130` |
| `REV-009` | M1 | `TASK-032`, `TASK-095`, `TASK-128`, `TASK-130` |
| `REV-010` | M1 | `TASK-032`, `TASK-095`, `TASK-128`, `TASK-130` |
| `REV-011` | M1 | `TASK-032`, `TASK-128`, `TASK-130` |
| `REV-012` | M1 | `TASK-032`, `TASK-128`, `TASK-130` |
| `REV-013` | M1 | `TASK-032`, `TASK-095`, `TASK-128`, `TASK-130` |
| `REV-014` | M1 | `TASK-031`, `TASK-128`, `TASK-130` |
| `REV-015` | M1 | `TASK-031`, `TASK-049`, `TASK-128`, `TASK-130` |
| `REV-016` | M1 | `TASK-031`, `TASK-128`, `TASK-130` |
| `REV-017` | M1 | `TASK-032`, `TASK-128`, `TASK-130` |
| `LIFE-001` | M1 | `TASK-033` |
| `LIFE-002` | M1 | `TASK-033` |
| `LIFE-003` | M1 | `TASK-033`, `TASK-128`, `TASK-130` |
| `LIFE-004` | M1 | `TASK-033` |
| `LIFE-005` | M1 | `TASK-033`, `TASK-128`, `TASK-130` |
| `LIFE-006` | M1 | `TASK-033`, `TASK-128`, `TASK-130` |
| `LIFE-007` | M1 | `TASK-034` |
| `LIFE-008` | M1 | `TASK-034`, `TASK-148` |
| `LIFE-009` | M1 | `TASK-034`, `TASK-148` |
| `LIFE-010` | M1 | `TASK-034` |
| `LIFE-011` | M1 | `TASK-034`, `TASK-049`, `TASK-148` |
| `LIFE-012` | M1 | `TASK-034`, `TASK-049`, `TASK-161` |
| `LIFE-013` | M1 | `TASK-034`, `TASK-128`, `TASK-130` |
| `LIFE-014` | M1 | `TASK-034` |
| `LIFE-015` | M1 | `TASK-034` |
| `LIFE-016` | M1 | `TASK-034`, `TASK-148` |
| `LIFE-017` | M1 | `TASK-028`, `TASK-033`, `TASK-128`, `TASK-130` |
| `LIFE-018` | M1 | `TASK-028`, `TASK-034`, `TASK-081` |
| `CLI-001` | M1 | `TASK-005`, `TASK-036`, `TASK-081`, `TASK-159`, `TASK-174` |
| `CLI-002` | M1 | `TASK-005`, `TASK-036`, `TASK-075`, `TASK-077`, `TASK-081`, `TASK-159`, `TASK-174` |
| `CLI-003` | M1 | `TASK-005`, `TASK-036`, `TASK-159` |
| `CLI-004` | M1 | `TASK-004`, `TASK-037`, `TASK-081` |
| `CLI-005` | M1 | `TASK-005`, `TASK-037` |
| `CLI-006` | M3 | `TASK-055`, `TASK-065` |
| `CLI-007` | M1 | `TASK-029` |
| `CLI-008` | M1 | `TASK-029` |
| `CLI-009` | M1 | `TASK-030`, `TASK-067` |
| `CLI-010` | M1 | `TASK-030` |
| `CLI-011` | M1 | `TASK-031` |
| `CLI-012` | M1 | `TASK-032`, `TASK-121`, `TASK-124` |
| `CLI-013` | M1 | `TASK-033` |
| `CLI-014` | M1 | `TASK-005`, `TASK-013`, `TASK-034` |
| `CLI-015` | M1 | `TASK-040`, `TASK-064`, `TASK-160` |
| `CLI-016` | M1 | `TASK-037`, `TASK-040` |
| `CLI-017` | M1 | `TASK-018`, `TASK-036` |
| `CLI-018` | M1 | `TASK-036`, `TASK-159`, `TASK-167` |
| `CLI-019` | M1 | `TASK-013`, `TASK-017`, `TASK-026`, `TASK-031`, `TASK-034`, `TASK-036`, `TASK-057`, `TASK-147`, `TASK-148` |
| `CLI-020` | M1 | `TASK-018`, `TASK-036`, `TASK-111`, `TASK-113`, `TASK-116`, `TASK-122`, `TASK-123`, `TASK-151` |
| `CLI-021` | M1 | `TASK-029` |
| `CLI-022` | M4 | `TASK-080`, `TASK-081`, `TASK-082` |
| `CLI-023` | M4 | `TASK-080`, `TASK-081`, `TASK-171`, `TASK-198`, `TASK-199`, `TASK-200`, `TASK-201` |
| `CLI-024` | M6 | `TASK-086` |
| `CLI-025` | M6 | `TASK-086` |
| `API-001` | M2 | `TASK-042`, `TASK-161` |
| `API-002` | M2 | `TASK-046`, `TASK-148`, `TASK-161` |
| `API-003` | M2 | `TASK-047`, `TASK-084`, `TASK-148`, `TASK-153`, `TASK-161`, `TASK-184`, `TASK-185`, `TASK-187`, `TASK-198`, `TASK-200`, `TASK-201` |
| `API-004` | M2 | `TASK-046`, `TASK-161`, `TASK-176` |
| `API-005` | M2 | `TASK-045`, `TASK-046`, `TASK-070`, `TASK-084`, `TASK-147`, `TASK-148`, `TASK-153`, `TASK-161`, `TASK-163`, `TASK-164` |
| `API-006` | M2 | `TASK-042`, `TASK-131`, `TASK-148`, `TASK-161` |
| `API-007` | M2 | `TASK-046`, `TASK-048`, `TASK-161` |
| `API-008` | M2 | `TASK-046`, `TASK-067`, `TASK-147`, `TASK-148`, `TASK-161`, `TASK-184` |
| `API-009` | M2 | `TASK-046`, `TASK-060` |
| `API-010` | M2 | `TASK-048`, `TASK-060` |
| `API-011` | M2 | `TASK-046`, `TASK-131`, `TASK-180`, `TASK-185`, `TASK-198`, `TASK-200`, `TASK-201` |
| `API-012` | M2 | `TASK-046`, `TASK-131`, `TASK-161`, `TASK-163`, `TASK-164` |
| `API-013` | M5 | `TASK-084`, `TASK-161`, `TASK-170`, `TASK-184` |
| `WEB-001` | M2 | `TASK-048`, `TASK-136`, `TASK-162`, `TASK-163`, `TASK-164`, `TASK-172`, `TASK-184` |
| `WEB-002` | M2 | `TASK-048`, `TASK-058`, `TASK-079`, `TASK-150`, `TASK-173`, `TASK-184` |
| `WEB-003` | M2 | `TASK-048`, `TASK-067`, `TASK-079`, `TASK-150`, `TASK-161`, `TASK-163`, `TASK-184` |
| `WEB-004` | M2 | `TASK-048`, `TASK-079`, `TASK-132`, `TASK-136`, `TASK-150`, `TASK-171`, `TASK-184` |
| `WEB-005` | M2 | `TASK-048`, `TASK-150`, `TASK-162`, `TASK-184` |
| `WEB-006` | M2 | `TASK-048`, `TASK-060`, `TASK-162`, `TASK-184` |
| `WEB-007` | M2 | `TASK-047`, `TASK-084`, `TASK-184` |
| `WEB-008` | M2 | `TASK-047`, `TASK-084`, `TASK-184` |
| `WEB-009` | M2 | `TASK-050`, `TASK-184` |
| `WEB-010` | M2 | `TASK-050`, `TASK-184` |
| `WEB-011` | M2 | `TASK-049`, `TASK-184` |
| `WEB-012` | M2 | `TASK-045`, `TASK-184` |
| `WEB-013` | M2 | `TASK-045`, `TASK-184` |
| `WEB-014` | M2 | `TASK-045`, `TASK-184` |
| `WEB-015` | M2 | `TASK-045`, `TASK-184` |
| `WEB-016` | Deferred | `TASK-184` |
| `WEB-017` | M2 | `TASK-048`, `TASK-084`, `TASK-184` |
| `WEB-018` | M2 | `TASK-051`, `TASK-079`, `TASK-150`, `TASK-162`, `TASK-173`, `TASK-184` |
| `WEB-019` | M5 | `TASK-084`, `TASK-162`, `TASK-170`, `TASK-173`, `TASK-184` |
| `BKP-001` | M3 | `TASK-053` |
| `BKP-002` | M3 | `TASK-056` |
| `BKP-003` | M3 | `TASK-052`, `TASK-165` |
| `BKP-004` | M3 | `TASK-053` |
| `BKP-005` | M3 | `TASK-052` |
| `BKP-006` | M3 | `TASK-054`, `TASK-061`, `TASK-153`, `TASK-161` |
| `BKP-007` | M3 | `TASK-052` |
| `BKP-008` | M3 | `TASK-052` |
| `BKP-009` | M3 | `TASK-054` |
| `BKP-010` | M3 | `TASK-054` |
| `BKP-011` | M3 | `TASK-057` |
| `BKP-012` | M3 | `TASK-057` |
| `BKP-013` | M3 | `TASK-054` |
| `BKP-014` | M3 | `TASK-057` |
| `BKP-015` | M3 | `TASK-056` |
| `BKP-016` | M3 | `TASK-055` |
| `BKP-017` | M3 | `TASK-055`, `TASK-057`, `TASK-161` |
| `BKP-018` | M3 | `TASK-058`, `TASK-173`, `TASK-184` |
| `BKP-019` | M3 | `TASK-058` |
| `BKP-020` | M3 | `TASK-058`, `TASK-065` |
| `BKP-021` | M3 | `TASK-052`, `TASK-165` |
| `BKP-022` | M3 | `TASK-053`, `TASK-120` |
| `BKP-023` | M3 | `TASK-052`, `TASK-105`, `TASK-106`, `TASK-107`, `TASK-108`, `TASK-109`, `TASK-110`, `TASK-123`, `TASK-129`, `TASK-199` |
| `BKP-024` | M3 | `TASK-052`, `TASK-054`, `TASK-156`, `TASK-165` |
| `BKP-025` | M3 | `TASK-057`, `TASK-153`, `TASK-156` |
| `BKP-026` | M3 | `TASK-056`, `TASK-155` |
| `SEC-001` | M2 | `TASK-042`, `TASK-177`, `TASK-178` |
| `SEC-002` | M2 | `TASK-043`, `TASK-068`, `TASK-177`, `TASK-178`, `TASK-185` |
| `SEC-003` | M2 | `TASK-043`, `TASK-184` |
| `SEC-004` | M1 | `TASK-013`, `TASK-018`, `TASK-057`, `TASK-060`, `TASK-071`, `TASK-156` |
| `SEC-005` | M1 | `TASK-013`, `TASK-018`, `TASK-057`, `TASK-060`, `TASK-071` |
| `SEC-006` | M1 | `TASK-023`, `TASK-060`, `TASK-095` |
| `SEC-007` | M1 | `TASK-023`, `TASK-060` |
| `SEC-008` | M1 | `TASK-006`, `TASK-028`, `TASK-061`, `TASK-137`, `TASK-156`, `TASK-157` |
| `SEC-009` | M1 | `TASK-024`, `TASK-035`, `TASK-061`, `TASK-137`, `TASK-157` |
| `SEC-010` | M1 | `TASK-007`, `TASK-060`, `TASK-180` |
| `SEC-011` | M1 | `TASK-007`, `TASK-052`, `TASK-060` |
| `SEC-012` | M1 | `TASK-027`, `TASK-028`, `TASK-105`, `TASK-106`, `TASK-107`, `TASK-108`, `TASK-109`, `TASK-110`, `TASK-123`, `TASK-137` |
| `SEC-013` | M1 | `TASK-028`, `TASK-041`, `TASK-060` |
| `SEC-014` | M1 | `TASK-025`, `TASK-052`, `TASK-153` |
| `SEC-015` | M2 | `TASK-044`, `TASK-061`, `TASK-178` |
| `SEC-016` | M1 | `TASK-006`, `TASK-011`, `TASK-061`, `TASK-063` |
| `SEC-017` | M2 | `TASK-042`, `TASK-060`, `TASK-071`, `TASK-177`, `TASK-178`, `TASK-185`, `TASK-187` |
| `SEC-018` | M2 | `TASK-042`, `TASK-060`, `TASK-162`, `TASK-185`, `TASK-187` |
| `SEC-019` | M2 | `TASK-043`, `TASK-060`, `TASK-153`, `TASK-162`, `TASK-184` |
| `SEC-020` | M2 | `TASK-043`, `TASK-060`, `TASK-070`, `TASK-153`, `TASK-177`, `TASK-178`, `TASK-185`, `TASK-187` |
| `SEC-021` | M1 | `TASK-028`, `TASK-040`, `TASK-060` |
| `NFR-001` | M1 | `TASK-001`, `TASK-136`, `TASK-138`, `TASK-155`, `TASK-162`, `TASK-186` |
| `NFR-002` | M1 | `TASK-002`, `TASK-136`, `TASK-155`, `TASK-156`, `TASK-157`, `TASK-158`, `TASK-166`, `TASK-186` |
| `NFR-003` | M1 | `TASK-004`, `TASK-005`, `TASK-051`, `TASK-065`, `TASK-073`, `TASK-075`, `TASK-077`, `TASK-078`, `TASK-138`, `TASK-148`, `TASK-168`, `TASK-174`, `TASK-179`, `TASK-185`, `TASK-191`, `TASK-192`, `TASK-199`, `TASK-200` |
| `NFR-004` | M3 | `TASK-062`, `TASK-147`, `TASK-152`, `TASK-154`, `TASK-163` |
| `NFR-005` | M1 | `TASK-022`, `TASK-047`, `TASK-084`, `TASK-148`, `TASK-153`, `TASK-154`, `TASK-161`, `TASK-163`, `TASK-170`, `TASK-199`, `TASK-200` |
| `NFR-006` | M1 | `TASK-004`, `TASK-030`, `TASK-062`, `TASK-155` |
| `NFR-007` | M1 | `TASK-004` |
| `NFR-008` | M1 | `TASK-003`, `TASK-004` |
| `NFR-009` | M1 | `TASK-006`, `TASK-015`, `TASK-027`, `TASK-063`, `TASK-121`, `TASK-122`, `TASK-137`, `TASK-147`, `TASK-151`, `TASK-152`, `TASK-163` |
| `NFR-010` | M1 | `TASK-014`, `TASK-037` |
| `NFR-011` | M1 | `TASK-004`, `TASK-036`, `TASK-174` |
| `NFR-012` | M1 | `TASK-001`, `TASK-041`, `TASK-064`, `TASK-073`, `TASK-077`, `TASK-078`, `TASK-138`, `TASK-172`, `TASK-175`, `TASK-186` |
| `NFR-013` | M1 | `TASK-001`, `TASK-041`, `TASK-064`, `TASK-077`, `TASK-078`, `TASK-135`, `TASK-138`, `TASK-162`, `TASK-172`, `TASK-186` |
| `NFR-014` | M1 | `TASK-002`, `TASK-135`, `TASK-136`, `TASK-138`, `TASK-155`, `TASK-156`, `TASK-158`, `TASK-166`, `TASK-167`, `TASK-162`, `TASK-186` |
| `NFR-015` | M1 | `TASK-008`, `TASK-065`, `TASK-076`, `TASK-080`, `TASK-083`, `TASK-085`, `TASK-096`, `TASK-135`, `TASK-136`, `TASK-138`, `TASK-147`, `TASK-160`, `TASK-166`, `TASK-161`, `TASK-162`, `TASK-163`, `TASK-164`, `TASK-168`, `TASK-175`, `TASK-177`, `TASK-183`, `TASK-184`, `TASK-188`, `TASK-189`, `TASK-193`, `TASK-194`, `TASK-197`, `TASK-198`, `TASK-201` |
| `NFR-016` | M1 | `TASK-001`, `TASK-002`, `TASK-003`, `TASK-074`, `TASK-076`, `TASK-078`, `TASK-135`, `TASK-138`, `TASK-155`, `TASK-167`, `TASK-162`, `TASK-163`, `TASK-168`, `TASK-172`, `TASK-175`, `TASK-183`, `TASK-186`, `TASK-187`, `TASK-188`, `TASK-193`, `TASK-197`, `TASK-201` |
| `NFR-017` | M1 | `TASK-001`, `TASK-064`, `TASK-135`, `TASK-138`, `TASK-162` |
| `MEM-001` | M7 | `TASK-087`, `TASK-094` |
| `MEM-002` | M7 | `TASK-089`, `TASK-090`, `TASK-094` |
| `MEM-003` | M7 | `TASK-089`, `TASK-091`, `TASK-093`, `TASK-094`, `TASK-184` |
| `MEM-004` | M7 | `TASK-087`, `TASK-090`, `TASK-091`, `TASK-094`, `TASK-198`, `TASK-199`, `TASK-201` |
| `MEM-005` | M7 | `TASK-087`, `TASK-089`, `TASK-092`, `TASK-094` |
| `MEM-006` | M7 | `TASK-089`, `TASK-090`, `TASK-091`, `TASK-092`, `TASK-094` |
| `MEM-007` | M7 | `TASK-087`, `TASK-089`, `TASK-090`, `TASK-091`, `TASK-092`, `TASK-094`, `TASK-127`, `TASK-187` |
| `MEM-008` | M7 | `TASK-089`, `TASK-094` |
| `MEM-009` | M7 | `TASK-088`, `TASK-089`, `TASK-094` |
| `MEM-010` | M7 | `TASK-088`, `TASK-089`, `TASK-094` |
| `MEM-011` | M7 | `TASK-089`, `TASK-090`, `TASK-092`, `TASK-094`, `TASK-154`, `TASK-198`, `TASK-199`, `TASK-200`, `TASK-201` |
| `MEM-012` | M7 | `TASK-090`, `TASK-094`, `TASK-127` |
| `MEM-013` | M7 | `TASK-091`, `TASK-094`, `TASK-161`, `TASK-163`, `TASK-187`, `TASK-198`, `TASK-200`, `TASK-201` |
| `MEM-014` | M7 | `TASK-092`, `TASK-094`, `TASK-150`, `TASK-162`, `TASK-163`, `TASK-184` |
| `MEM-015` | M7 | `TASK-087`, `TASK-089`, `TASK-091`, `TASK-092`, `TASK-094`, `TASK-127`, `TASK-150`, `TASK-162`, `TASK-184` |
| `MEM-016` | M7 | `TASK-088`, `TASK-089`, `TASK-090`, `TASK-094` |
| `MEM-017` | M7 | `TASK-088`, `TASK-094` |
| `MEM-018` | M7 | `TASK-088`, `TASK-094` |
| `MEM-019` | M7 | `TASK-088`, `TASK-094` |
| `MEM-020` | M7 | `TASK-093`, `TASK-094`, `TASK-196`, `TASK-197` |
| `MEM-021` | M7 | `TASK-089`, `TASK-093`, `TASK-094` |
| `MEM-022` | M7 | `TASK-087`, `TASK-089`, `TASK-090`, `TASK-091`, `TASK-094` |
| `MEM-023` | M7 | `TASK-088`, `TASK-092`, `TASK-093`, `TASK-094` |
| `MEM-024` | M7 | `TASK-094` |
| `PFL-001` | M8 | `TASK-099`, `TASK-100` |
| `PFL-002` | M8 | `TASK-098`, `TASK-099`, `TASK-100`, `TASK-119`, `TASK-154` |
| `PFL-003` | M8 | `TASK-097`, `TASK-099`, `TASK-100`, `TASK-158` |
| `PFL-004` | M8 | `TASK-098`, `TASK-100` |
| `PFL-005` | M8 | `TASK-097`, `TASK-098`, `TASK-100` |
| `PFL-006` | M8 | `TASK-098`, `TASK-100`, `TASK-119`, `TASK-154` |
| `PFL-007` | M8 | `TASK-097`, `TASK-099`, `TASK-100` |
| `PFL-008` | M8 | `TASK-100` |
| `SND-001` | M8 | `TASK-101`, `TASK-102`, `TASK-103`, `TASK-104` |
| `SND-002` | M8 | `TASK-101`, `TASK-102`, `TASK-104`, `TASK-119`, `TASK-127` |
| `SND-003` | M8 | `TASK-101`, `TASK-102`, `TASK-104` |
| `SND-004` | M8 | `TASK-101`, `TASK-102`, `TASK-103`, `TASK-104` |
| `SND-005` | M8 | `TASK-101`, `TASK-102`, `TASK-103`, `TASK-104` |
| `SND-006` | M8 | `TASK-102`, `TASK-104` |
| `SHR-001` | M9 | `TASK-105`, `TASK-106`, `TASK-107`, `TASK-108`, `TASK-139`, `TASK-140` |
| `SHR-002` | M9 | `TASK-105`, `TASK-106`, `TASK-107`, `TASK-108`, `TASK-110`, `TASK-139`, `TASK-140`, `TASK-141`, `TASK-146`, `TASK-149`, `TASK-198`, `TASK-199`, `TASK-201` |
| `SHR-003` | M9 | `TASK-105`, `TASK-106`, `TASK-107`, `TASK-139`, `TASK-140`, `TASK-141` |
| `SHR-004` | M9 | `TASK-105`, `TASK-106`, `TASK-108`, `TASK-109`, `TASK-123`, `TASK-139`, `TASK-140`, `TASK-141`, `TASK-143`, `TASK-146`, `TASK-154`, `TASK-157` |
| `SHR-005` | M9 | `TASK-105`, `TASK-106`, `TASK-107`, `TASK-108`, `TASK-110`, `TASK-121`, `TASK-123`, `TASK-139`, `TASK-140`, `TASK-141`, `TASK-143`, `TASK-146`, `TASK-157` |
| `SHR-006` | M9 | `TASK-105`, `TASK-106`, `TASK-107` |
| `SHR-007` | M9 | `TASK-105`, `TASK-108`, `TASK-154` |
| `SHR-008` | M9 | `TASK-105`, `TASK-108`, `TASK-109` |
| `SHR-009` | M9 | `TASK-105`, `TASK-106`, `TASK-109`, `TASK-110`, `TASK-121`, `TASK-123`, `TASK-147`, `TASK-151`, `TASK-152`, `TASK-163`, `TASK-164`, `TASK-175`, `TASK-190`, `TASK-198`, `TASK-199`, `TASK-201` |
| `SHR-010` | M9 | `TASK-105`, `TASK-106`, `TASK-107`, `TASK-108`, `TASK-109`, `TASK-110`, `TASK-139`, `TASK-140`, `TASK-141`, `TASK-143`, `TASK-144`, `TASK-146`, `TASK-152`, `TASK-165`, `TASK-163`, `TASK-164`, `TASK-175`, `TASK-190`, `TASK-198`, `TASK-199`, `TASK-201` |
| `SHR-011` | M9 | `TASK-105`, `TASK-106`, `TASK-108`, `TASK-120`, `TASK-139`, `TASK-140`, `TASK-141`, `TASK-143`, `TASK-146` |
| `SHR-012` | M9 | `TASK-105`, `TASK-106`, `TASK-107`, `TASK-108`, `TASK-109`, `TASK-121`, `TASK-123`, `TASK-198`, `TASK-199`, `TASK-200`, `TASK-201` |
| `SHR-013` | M9 | `TASK-105`, `TASK-107`, `TASK-108`, `TASK-110`, `TASK-126`, `TASK-198`, `TASK-199`, `TASK-200`, `TASK-201` |
| `SHR-014` | M9 | `TASK-105`, `TASK-106`, `TASK-107`, `TASK-108`, `TASK-110` |
| `SHR-015` | M9 | `TASK-111`, `TASK-112`, `TASK-114`, `TASK-116`, `TASK-119`, `TASK-121`, `TASK-127` |
| `CHN-001` | M9 | `TASK-105`, `TASK-109`, `TASK-110`, `TASK-121`, `TASK-123`, `TASK-126`, `TASK-156` |
| `CHN-002` | M9 | `TASK-105`, `TASK-109`, `TASK-121`, `TASK-123`, `TASK-126` |
| `CHN-003` | M9 | `TASK-105`, `TASK-109`, `TASK-121`, `TASK-123`, `TASK-126` |
| `CHN-004` | M9 | `TASK-105`, `TASK-109`, `TASK-110`, `TASK-121`, `TASK-123`, `TASK-126`, `TASK-149`, `TASK-198`, `TASK-199`, `TASK-201` |
| `CHN-005` | M9 | `TASK-105`, `TASK-109`, `TASK-110`, `TASK-121`, `TASK-123`, `TASK-126` |
| `CHN-006` | M9 | `TASK-105`, `TASK-109`, `TASK-110`, `TASK-111`, `TASK-113`, `TASK-115`, `TASK-116`, `TASK-117`, `TASK-119`, `TASK-121`, `TASK-123`, `TASK-126`, `TASK-198`, `TASK-199`, `TASK-200`, `TASK-201` |
| `CHN-007` | M9 | `TASK-105`, `TASK-109`, `TASK-110`, `TASK-111`, `TASK-113`, `TASK-116`, `TASK-121`, `TASK-123`, `TASK-126` |
| `CHN-008` | M9 | `TASK-105`, `TASK-109`, `TASK-117`, `TASK-121`, `TASK-123`, `TASK-126` |
| `CHN-009` | M9 | `TASK-105`, `TASK-109`, `TASK-110`, `TASK-121`, `TASK-123`, `TASK-126`, `TASK-199` |
| `CHN-010` | M9 | `TASK-105`, `TASK-109`, `TASK-111`, `TASK-115`, `TASK-116`, `TASK-121`, `TASK-123`, `TASK-125`, `TASK-126`, `TASK-177`, `TASK-181`, `TASK-194`, `TASK-195`, `TASK-197` |
| `CHN-011` | M9 | `TASK-105`, `TASK-109`, `TASK-121`, `TASK-123`, `TASK-125`, `TASK-126`, `TASK-181` |
| `CHN-012` | M9 | `TASK-111`, `TASK-113`, `TASK-114`, `TASK-115`, `TASK-116`, `TASK-117`, `TASK-118`, `TASK-121`, `TASK-123`, `TASK-126` |
| `CHN-013` | M9 | `TASK-121`, `TASK-123`, `TASK-126`, `TASK-181` |
| `CHN-014` | M9 | `TASK-121`, `TASK-123`, `TASK-126` |
| `CHN-015` | M15 | `TASK-194`, `TASK-195`, `TASK-197` |
| `RDR-001` | M9 | `TASK-121`, `TASK-122`, `TASK-126`, `TASK-128`, `TASK-131`, `TASK-134`, `TASK-137`, `TASK-138`, `TASK-139`, `TASK-141`, `TASK-142`, `TASK-143`, `TASK-146`, `TASK-151`, `TASK-159`, `TASK-181`, `TASK-182` |
| `RDR-002` | M9 | `TASK-121`, `TASK-122`, `TASK-126`, `TASK-134`, `TASK-137`, `TASK-139`, `TASK-141`, `TASK-142`, `TASK-143`, `TASK-146`, `TASK-151`, `TASK-181`, `TASK-182` |
| `RDR-003` | M9 | `TASK-121`, `TASK-122`, `TASK-126`, `TASK-134` |
| `RDR-004` | M9 | `TASK-121`, `TASK-122`, `TASK-126`, `TASK-134` |
| `RDR-005` | M9 | `TASK-121`, `TASK-122`, `TASK-126`, `TASK-128`, `TASK-134`, `TASK-137`, `TASK-138` |
| `MCP-001` | M9 | `TASK-121`, `TASK-124`, `TASK-125`, `TASK-126`, `TASK-133`, `TASK-134`, `TASK-139`, `TASK-142`, `TASK-146` |
| `MCP-002` | M9 | `TASK-121`, `TASK-124`, `TASK-126`, `TASK-131`, `TASK-134`, `TASK-139`, `TASK-142`, `TASK-146`, `TASK-159`, `TASK-192` |
| `MCP-003` | M9 | `TASK-121`, `TASK-124`, `TASK-126`, `TASK-131`, `TASK-134`, `TASK-139`, `TASK-142`, `TASK-143`, `TASK-145`, `TASK-146`, `TASK-160` |
| `MCP-004` | M9 | `TASK-121`, `TASK-124`, `TASK-126`, `TASK-131`, `TASK-134`, `TASK-139`, `TASK-142`, `TASK-146`, `TASK-159` |
| `MCP-005` | M9 | `TASK-121`, `TASK-124`, `TASK-125`, `TASK-126`, `TASK-131`, `TASK-133`, `TASK-134`, `TASK-139`, `TASK-142`, `TASK-143`, `TASK-144`, `TASK-146`, `TASK-160`, `TASK-192`, `TASK-200`, `TASK-201` |
| `MCP-006` | M9 | `TASK-121`, `TASK-124`, `TASK-126`, `TASK-131`, `TASK-134`, `TASK-139`, `TASK-142`, `TASK-143`, `TASK-144`, `TASK-146`, `TASK-160` |
| `HPR-001` | M9 | `TASK-128`, `TASK-129`, `TASK-130`, `TASK-132`, `TASK-134` |
| `HPR-002` | M9 | `TASK-128`, `TASK-130`, `TASK-131`, `TASK-134`, `TASK-137`, `TASK-138`, `TASK-182` |
| `HPR-003` | M9 | `TASK-128`, `TASK-129`, `TASK-130`, `TASK-132`, `TASK-134` |
| `HPR-004` | M9 | `TASK-128`, `TASK-130`, `TASK-132`, `TASK-134` |
| `HPR-005` | M9 | `TASK-128`, `TASK-130`, `TASK-131`, `TASK-132`, `TASK-134` |
| `HPR-006` | M9 | `TASK-128`, `TASK-130`, `TASK-132`, `TASK-134` |
| `HPR-007` | M9 | `TASK-128`, `TASK-129`, `TASK-130`, `TASK-132`, `TASK-133`, `TASK-134` |
| `HPR-008` | M9 | `TASK-128`, `TASK-130`, `TASK-131`, `TASK-133`, `TASK-134`, `TASK-137`, `TASK-138` |
| `HPR-009` | M9 | `TASK-128`, `TASK-130`, `TASK-131`, `TASK-133`, `TASK-134` |
| `HPR-010` | M9 | `TASK-128`, `TASK-130`, `TASK-134` |
| `HPR-011` | M9 | `TASK-128`, `TASK-130`, `TASK-132`, `TASK-133`, `TASK-134` |
| `HPR-012` | M9 | `TASK-128`, `TASK-129`, `TASK-134`, `TASK-139`, `TASK-140`, `TASK-146` |
| `HPR-013` | M9 | `TASK-128`, `TASK-130`, `TASK-131`, `TASK-134`, `TASK-137`, `TASK-138`, `TASK-187` |
| `HPR-014` | M9 | `TASK-128`, `TASK-132`, `TASK-134`, `TASK-184` |
| `HPR-015` | M9 | `TASK-128`, `TASK-133`, `TASK-134`, `TASK-194`, `TASK-196`, `TASK-197` |
| `HPR-016` | M9 | `TASK-128`, `TASK-134` |
| `EXC-001` | M10 | `TASK-139`, `TASK-141`, `TASK-145`, `TASK-146` |
| `EXC-002` | M10 | `TASK-139`, `TASK-141`, `TASK-142`, `TASK-143`, `TASK-146` |
| `EXC-003` | M10 | `TASK-139`, `TASK-141`, `TASK-143`, `TASK-146` |
| `EXC-004` | M10 | `TASK-139`, `TASK-141`, `TASK-143`, `TASK-145`, `TASK-146` |
| `EXC-005` | M10 | `TASK-139`, `TASK-140`, `TASK-141`, `TASK-146`, `TASK-154`, `TASK-198`, `TASK-199`, `TASK-201` |
| `EXC-006` | M10 | `TASK-139`, `TASK-140`, `TASK-141`, `TASK-142`, `TASK-146`, `TASK-154` |
| `EXC-007` | M10 | `TASK-139`, `TASK-140`, `TASK-141`, `TASK-143`, `TASK-146` |
| `EXC-008` | M10 | `TASK-139`, `TASK-141`, `TASK-143`, `TASK-146`, `TASK-198`, `TASK-199`, `TASK-201` |
| `EXC-009` | M10 | `TASK-139`, `TASK-140`, `TASK-141`, `TASK-143`, `TASK-144`, `TASK-146`, `TASK-152`, `TASK-165` |
| `EXC-010` | M10 | `TASK-139`, `TASK-140`, `TASK-143`, `TASK-144`, `TASK-146`, `TASK-152` |
| `EXC-011` | M10 | `TASK-139`, `TASK-140`, `TASK-141`, `TASK-143`, `TASK-144`, `TASK-146` |
| `EXC-012` | M10 | `TASK-139`, `TASK-140`, `TASK-141`, `TASK-143`, `TASK-146` |
| `EXC-013` | M10 | `TASK-139`, `TASK-141`, `TASK-142`, `TASK-143`, `TASK-146`, `TASK-154`, `TASK-198`, `TASK-199`, `TASK-200`, `TASK-201` |
| `EXC-014` | M10 | `TASK-139`, `TASK-141`, `TASK-142`, `TASK-143`, `TASK-146`, `TASK-158`, `TASK-159` |
| `EXC-015` | M10 | `TASK-139`, `TASK-140`, `TASK-142`, `TASK-146` |
| `EXC-016` | M10 | `TASK-139`, `TASK-142`, `TASK-143`, `TASK-144`, `TASK-145`, `TASK-146` |
| `EXC-017` | M10 | `TASK-139`, `TASK-143`, `TASK-146` |
| `EXC-018` | M10 | `TASK-139`, `TASK-142`, `TASK-143`, `TASK-146` |
| `EXC-019` | M10 | `TASK-139`, `TASK-143`, `TASK-146` |
| `EXC-020` | M10 | `TASK-139`, `TASK-143`, `TASK-146` |
| `EXC-021` | M10 | `TASK-139`, `TASK-144`, `TASK-146` |
| `EXC-022` | M10 | `TASK-139`, `TASK-145`, `TASK-146` |
| `SVC-001` | M12 | `TASK-177`, `TASK-179`, `TASK-183`, `TASK-184`, `TASK-185` |
| `SVC-002` | M12 | `TASK-177`, `TASK-178`, `TASK-183` |
| `SVC-003` | M12 | `TASK-177`, `TASK-178`, `TASK-183`, `TASK-184`, `TASK-185` |
| `SVC-004` | M12 | `TASK-177`, `TASK-179`, `TASK-183`, `TASK-188`, `TASK-192` |
| `SVC-005` | M12 | `TASK-177`, `TASK-179`, `TASK-183`, `TASK-185`, `TASK-188`, `TASK-198`, `TASK-200`, `TASK-201` |
| `SVC-006` | M12 | `TASK-177`, `TASK-179`, `TASK-183`, `TASK-184`, `TASK-185`, `TASK-198`, `TASK-200` |
| `SVC-007` | M12 | `TASK-177`, `TASK-179`, `TASK-183`, `TASK-200`, `TASK-201` |
| `SVC-008` | M12 | `TASK-177`, `TASK-180`, `TASK-183`, `TASK-185`, `TASK-198`, `TASK-200`, `TASK-201` |
| `SVC-009` | M12 | `TASK-177`, `TASK-180`, `TASK-183`, `TASK-192` |
| `SVC-010` | M12 | `TASK-177`, `TASK-180`, `TASK-183` |
| `SVC-011` | M12 | `TASK-177`, `TASK-181`, `TASK-183`, `TASK-198`, `TASK-200`, `TASK-201` |
| `SVC-012` | M12 | `TASK-177`, `TASK-182`, `TASK-183` |
| `SVC-013` | M12 | `TASK-177`, `TASK-182`, `TASK-183` |
| `SVC-014` | M12 | `TASK-177`, `TASK-183` |
| `CTX-001` | M14 | `TASK-189`, `TASK-190`, `TASK-191`, `TASK-192`, `TASK-193` |
| `CTX-002` | M14 | `TASK-189`, `TASK-190`, `TASK-191`, `TASK-192`, `TASK-193` |
| `CTX-003` | M14 | `TASK-189`, `TASK-191`, `TASK-193` |
| `CTX-004` | M14 | `TASK-189`, `TASK-190`, `TASK-191`, `TASK-192`, `TASK-193` |
| `CTX-005` | M14 | `TASK-189`, `TASK-190`, `TASK-191`, `TASK-193` |
| `CTX-006` | M14 | `TASK-189`, `TASK-190`, `TASK-193` |
| `CTX-007` | M14 | `TASK-189`, `TASK-191`, `TASK-192`, `TASK-193` |
| `CTX-008` | M14 | `TASK-189`, `TASK-191`, `TASK-192`, `TASK-193` |
| `CTX-009` | M14 | `TASK-184`, `TASK-185`, `TASK-189`, `TASK-192`, `TASK-193` |
| `CTX-010` | M14 | `TASK-189`, `TASK-193` |
| `RET-001` | M13 | `TASK-184`, `TASK-188` |
| `RET-002` | M13 | `TASK-185`, `TASK-188` |
| `RET-003` | M13 | `TASK-185`, `TASK-186`, `TASK-188` |
| `RET-004` | M13 | `TASK-184`, `TASK-187`, `TASK-188` |
| `RET-005` | M13 | `TASK-184`, `TASK-187`, `TASK-188` |
| `RET-006` | M13 | `TASK-186`, `TASK-188` |
| `RET-007` | M13 | `TASK-187`, `TASK-188` |
| `RET-008` | M13 | `TASK-188` |

## 4. Task review requirement

Every Task review records the following list, and a review that omits an item is incomplete rather than lenient.

- Canonical Task identifier and its parent Epic identifier.
- Milestone and Task class, one of Chore, Standard, or Contract, as defined in section 9 of [../governance/README.md](../governance/README.md).
- Requirement identifiers implemented, which MUST equal the `Requirements` cell of the Task row in [../roadmap/README.md](../roadmap/README.md).
- Requirement identifiers tested, with the test layer for each, one of `test-unit`, `test-int`, `test-contract`, or `test-e2e`.
- Requirement identifiers deliberately unaffected that a reader might expect this Task to touch, with the reason.
- Architecture decisions changed or newly relied upon, by ADR identifier.
- Contract snapshots changed, meaning protocol DTOs, CLI JSON envelopes, HTTP DTOs, the error table, `schemas/config.schema.json`, or the `doctor` catalog, each classified explicitly as breaking or non-breaking.
- Migration impact, including the schema version reached, whether the captured upgrade fixture still passes, and whether a configuration migration is required.
- Design Gate impact, which is `Not required` for every Task in this repository because no Design Gate registry is enrolled, recorded rather than left empty.
- Remaining known gaps, each either a new Task appended to the Active Epic or an explicit statement that the gap is out of the current milestone's scope.

A Contract Task additionally records the reviewed snapshot diff, and a Task that reports a breaking contract change without an accepted architecture decision MUST NOT reach `Completed`.

## 5. Merge rule

A code change that cannot be mapped to a requirement identifier in [required-specification.md](required-specification.md) or to an approved maintenance Task in [../roadmap/README.md](../roadmap/README.md) MUST NOT merge.

The remedy is to update the Source of Truth or to append a Task, not to merge the change and reconcile the documents afterwards.

This rule is what makes section 3 meaningful: if every merged change carries a requirement, then a requirement with no citing Task is genuinely unimplemented rather than merely undocumented.
