# SOT Governance

## 1. Purpose

This document defines how the Sorage Source of Truth is interpreted, changed, and used during development.

## 2. Normative language

The terms `MUST`, `MUST NOT`, `SHOULD`, `SHOULD NOT`, and `MAY` are normative.

- `MUST` and `MUST NOT` define release-blocking requirements.
- `SHOULD` and `SHOULD NOT` define expected behavior. A deviation requires a recorded rationale.
- `MAY` defines an optional implementation choice that must not alter required behavior.

## 3. Authority order

When requirements conflict, use this order:

1. [../specs/required-specification.md](../specs/required-specification.md)
2. Accepted decisions in [../architecture-decision-records/README.md](../architecture-decision-records/README.md)
3. [../architecture/README.md](../architecture/README.md)
4. [../specs/interfaces-and-operations.md](../specs/interfaces-and-operations.md)
5. [../specs/security-reliability.md](../specs/security-reliability.md)
6. [../specs/project-memos.md](../specs/project-memos.md), for the detailed Memo domain and its explicit M7 extensions
7. [../specs/testing-and-acceptance.md](../specs/testing-and-acceptance.md)
8. [../specs/traceability.md](../specs/traceability.md)
9. [../roadmap/README.md](../roadmap/README.md)
10. [../implementation-tips/README.md](../implementation-tips/README.md)
11. Examples, schemas, and comments

[../product/README.md](../product/README.md) and [../todo/future-work.md](../todo/future-work.md) are non-normative context rather than levels of this order: they record intent and deliberate exclusions, they may be cited as rationale, and they never override a normative document or settle a conflict.

Where two normative documents describe the same surface, the higher level owns it and the lower level points at it; the `doctor` check catalog, for example, is normative only in [../specs/interfaces-and-operations.md](../specs/interfaces-and-operations.md).

The Memo contract owns detailed Memo lifecycle, CLI/HTTP data, pending-attempt handling, and format-2 Memo shard/digest rules. Shared authentication, security, envelopes, and transaction guarantees remain with their higher-ranked owners. Those owners explicitly scope the unchanged Handoff replay rules and format-1 backup representation; Memo specificity alone is not permission to override them. Keep this order synchronized with the documentation index and root agent guidance.

A conflict MUST stop the active Task, and the team MUST update the Source of Truth or record an architecture decision before continuing.

## 4. Material change control

A change is material when it affects any of the following:

- Domain terminology
- State transitions
- Identity resolution rules, including bindings, worktree resolution, and actor provenance
- Persistence format
- CLI command contract
- HTTP API contract
- File or Vault layout
- Configuration schema
- Security boundary
- Backup semantics
- Deletion semantics
- Milestone assignment of a requirement
- Multi-machine compatibility
- MVP scope
- Sorage naming or runtime identifiers
- The ecosystem boundary, meaning repository placement or the rule that ecosystem tools are never source dependencies

A material change MUST record:

1. Problem statement
2. Proposed decision
3. Alternatives considered, with the reason each was rejected
4. Compatibility impact
5. Migration impact
6. Required Source of Truth edits
7. New or amended architecture decision
8. Roadmap impact

Item 3 is not optional prose: every decision in [../architecture-decision-records/README.md](../architecture-decision-records/README.md) carries an `Alternatives considered` section, and a new decision without one is incomplete.

No implementation-only shortcut may become product behavior without this process.

## 5. Roadmap identifier governance

- Every Epic MUST have one globally unique identifier in the form `EPIC-NNN`.
- Every Task MUST have one globally unique identifier in the form `TASK-NNN`.
- Both forms use a zero-padded three-digit numeric component beginning at `001`.
- Task numbering is global across the roadmap and MUST NOT restart inside each Epic.
- Identifiers become immutable once committed to this repository, and an immutable identifier MUST NOT be reused, even when its item is completed, blocked, deferred, cancelled, or replaced (GEN-012).
- Before the first commit the roadmap is not yet published, so renumbering is permitted; v0.4.0 used that window to renumber the roadmap, and the window closes with the first commit.
- A renamed or rescheduled item retains its original identifier.
- Dependencies, reviews, commits, reports, and status updates MUST use complete canonical identifiers.
- Local shorthand or a title without an identifier is not an authoritative reference.

## 6. Task statuses

| Status | Meaning |
|---|---|
| `Planned` | Defined but not started |
| `In Progress` | The one Task currently being implemented |
| `In Review` | Implementation is complete and under review by a separate session |
| `Completed` | The acceptance gate passed and documentation is current |
| `Blocked` | Work cannot proceed; blocker and next action are documented |
| `Deferred` | Deliberately moved outside the current delivery scope |

These six words are the complete vocabulary, they are case-sensitive, and they MUST NOT be paraphrased, because the Aquarium roadmap commit gate matches them literally when it classifies this repository and reconciles lifecycle state.

## 7. Active slot rule

Delivery is sequential with one review overlap.

- At most one Task may be `In Progress`, and at most one other Task may be `In Review`.
- The Task in `In Review` MUST reach `Completed`, `Blocked`, or `Deferred` before a third Task leaves `Planned`.
- A Task may move from `Blocked` back to `In Progress` only when no other Task is `In Progress`.
- A blocked Task does not prevent a dependency-safe Task from starting, but the blocker, its owner, and its dependency impact MUST be recorded on the blocked Task.
- Epic status is advanced by the Aquarium epic handler rather than derived silently from its Tasks.
- The active pointer section of [../roadmap/README.md](../roadmap/README.md) holds `Active Epic`, `Active Task`, `In Review Task`, and `Next eligible Task`; no other file in this repository records delivery status, and a second status location is a governance defect rather than redundancy.

## 8. Task start checklist

Before changing a Task to `In Progress`, the implementer MUST:

- Confirm every dependency is `Completed` or explicitly waived by an accepted decision.
- Read the linked requirements and the decisions they cite.
- Declare the affected implementation areas using the current repository layout in [../architecture/README.md](../architecture/README.md), including the daemon-served Web assets rather than treating the placeholder Web package as their runtime owner.
- Declare the milestone the Task belongs to, one of `M1`, `M2`, `M3`, `M4`, `M5`, `M6`, `M7`, `M8`, `M9`, `M10`, `M11`, `M12`, `M13`, `M14`, or `M15`.
- Verify that no requirement the Task cites carries a later milestone than the Task itself, because a requirement whose every citing Task lands after its own release gate cannot be satisfied at that gate; `scripts/sot-check` fails on exactly that condition.
- Declare the Task class, one of Chore, Standard, or Contract, as defined in section 9.
- Confirm the `Design Gate impact` cell, which is `Not required` for every Task in this repository because no Design Gate registry is enrolled, and record that reason rather than leaving the cell empty.
- Record the exact acceptance gate as an observable command with its expected exit code or state.
- Confirm the Task can be completed without starting another Task.

## 9. Definition of Done by Task class

Every Task declares one class, and the class fixes what `Completed` requires.

### 9.1 Chore

A Chore is a Task whose deliverable text starts with `Chore:`; it is closed when the change exists, one test covers it or a recorded reason states why a test does not apply, and no conflict with a higher-authority document remains.

### 9.2 Standard

A Standard Task is closed when all of the following hold, with the runtime-test execution exception for the bounded documentation-only TASK-135 candidate defined in [section 18](#18-pre-release-simplification-registration-boundary):

- The required implementation exists and satisfies every requirement the Task cites.
- Applicable unit and integration evidence passes under section 18.1, either freshly run for the affected candidate or reused with its unchanged inputs and limits recorded.
- Relevant error paths are verified, not only the success path.
- Documentation and examples affected by the change are updated in the same change.
- The Task row in [../roadmap/README.md](../roadmap/README.md) and the active pointer are updated.
- No higher-authority conflict remains.
- The Reviewer confirms the acceptance gate.

### 9.3 Contract

A Contract Task is any Task that touches the `protocol` DTOs, the CLI JSON contract, an HTTP DTO, `../specs/schemas/config.schema.json`, or a database migration; it requires everything in 9.2 plus:

- The snapshot diff of the changed contract is reviewed and explicitly classified as breaking or non-breaking.
- The migration impact is recorded, including the upgrade fixture when the database schema changed.

## 10. Reviewer and review rules

The Reviewer is a separate AI session with no write access to the implementation diff. A standalone Task uses the `task-review` phase of `$aquarium:task-handler`; a member Task in an explicitly invoked `$aquarium:epic-handler` workflow uses that handler's approved delegated review route against the exact Task candidate; and a member Task or integrated validation in an explicitly invoked `$aquarium:epic-squad` workflow uses Squad's read-only independent assessment panel (Task Evaluator, independent non-authoring Task Operators, and Epic Evaluator with no write access to the implementation diff) against the exact candidate, plus any separately selected technical review route. The verdict and criterion assessments are recorded in the Task implementation report, the Epic handler's Goal evidence and commit handoff, or the Epic Squad Goal/Validation composition and commit handoff, respectively. A review waiver does not satisfy the Reviewer requirement for a Standard or Contract Task.

The implementing session MUST NOT review its own work, and an unreviewed Standard or Contract Task MUST NOT reach `Completed`.

A review MUST verify every applicable criterion and the changed behavior, callers and relevant failure paths. The checklist below applies to affected boundaries; it is not a requirement to audit every unrelated subsystem for each change. Reuse applicable unchanged review evidence and assess the material delta under section 18.1.

For an affected boundary, verify:

- Behavioral compliance with the cited requirements, not only code style
- Transactional integrity: synchronous transaction callbacks, no asynchronous suspension, and no filesystem I/O inside a transaction; the protection comes from actual typed transaction paths, behavior tests and review, not a literal `UnitOfWork.run` scanner
- Intent-log invariants: intents committed with the domain change, executed afterwards, cleared in a second transaction, drained idempotently at process start, and never fabricating a missing file
- Failure recovery at the enumerated crash points
- Identity and provenance correctness, including binding resolution, git common-directory folding, `--as`, `--as-user`, and the downgrade guard
- CLI JSON stability and the documented exit codes
- For daemon work, the Host allowlist check before routing, the session token exchange, the response security headers, and the absence of cookies
- Path and file safety
- Concurrency behavior, including Row Version compare-and-set and idempotency replay ordering
- No unapproved scope expansion
- No hidden historical Artifact retention outside documented Git behavior

## 11. Commits and the Source of Truth check

- Every commit is created through `$aquarium:task-commit` once a roadmap file is tracked in this repository, because the Aquarium gate then classifies the whole repository as a roadmap repository and blocks direct shell commits.
- No session commits, amends, or pushes without an explicit instruction from the user for that exact action.
- A commit carries either one exact Task relationship with an approved lifecycle edit, or an explicit statement that it is unrelated to every active Task.
- `scripts/sot-check` checks prose wrapping, relative-link target paths, identifier and dependency consistency, requirement citations and milestone coverage, and the traceability reverse index against the roadmap. It recognizes Task, requirement and reverse-index rows by the identifier in their first cell and reports a malformed or duplicate row, an invalid Task status, a malformed dependency, requirement or citing-task cell, an invalid requirement range, and an unsupported milestone value explicitly instead of skipping that row. It does not check heading fragments, validate the configuration example against its JSON Schema, or compare CLI/API behavior with the error table. Those product contracts need their applicable contract tests and semantic review. Run the checker locally for affected documentation; this repository uses no hosted CI. Sections 13 to 17 preserve earlier registration and verification history; section 18.1 governs current verification scope without rewriting those completed outcomes.
- `make test` remains the complete code verification gate. Before a Task enters `In Review`, its applicable focused gate and evidence-reuse conditions in section 18.1 MUST be satisfied. The final integrated candidate MUST pass the complete gate; TASK-138 owns this result for EPIC-020.

## 12. Release change freeze

Each milestone has its own release gate, and the freeze applies from the moment a milestone enters its release candidate until that gate passes. `M1` through `M5` are closed; post-MVP freezes apply per later milestone, beginning with `M4`. `M6` is governed by ADR-0026, and ADR-0027 adds the separate successor `M7` gate. Current delivery and eligibility remain solely in the roadmap; registering M7 does not close M6.

- Schema changes require an accepted architecture decision.
- CLI or API breaking changes require an accepted architecture decision.
- Configuration changes require migration tests.
- New features are deferred to the next milestone unless they resolve a release blocker for the milestone being frozen.
- A change that would move a requirement between milestones is a material change under section 4.

## 13. M8 document-only registration boundary

ADR-0028 and ADR-0029 adopt shared M8 and SOT version 0.9.0 for EPIC-014 and EPIC-015, with intended product release v0.1.3. The [roadmap](../roadmap/README.md) alone records lifecycle and eligibility. This registration adopted documents and did not implement preflight, change the executable, rewrite the shipped skill, or authorize publication. TASK-096 adds M8 checker support, behavioral fixtures, and this status cleanup before product implementation. The checker now recognizes milestones M1 through M10 and still rejects invalid milestones, missing requirement coverage, forward dependencies, reverse-index mismatches, unresolved links, and bad identifiers.

This boundary waives neither make test nor later Contract review. No existing accepted milestone is reopened and no new Task is completed by writing its design.

## 14. M9 registration and adoption boundary

M9 registered the ordered work for [EPIC-016](../roadmap/README.md#epic-016-agent-communication-channels-and-shared-content-storage), a temporary execution dossier and Proposed ADR-0030; registration authorized planning records and minimal M9 checker support only. TASK-105 then completed the adoption step: it accepted [ADR-0030](../architecture-decision-records/README.md#adr-0030-agent-communication-channels-and-shared-content-storage-in-m9) with its revision record, adopted SHR-001 to SHR-014 and CHN-001 to CHN-011 in required-specification section 21, amended the conflicting earlier rows in place, settled interface section 38, populated every EPIC-016 Requirements cell and traceability row including AJ-27 to AJ-29 and the M9 gate, and extended the `artifact.maxBytes` schema description to all three domains.

Adoption remains design authority, not delivery: it implements no Channel, no shared store, no migration, no product release assignment, and no installation or publication. The roadmap alone records lifecycle and eligibility; TASK-106 may start only after TASK-105 reaches a terminal state, and later implementation retains independent review, Contract classification, and the full verification gate. Uncited behavior stays unimplemented, and no adopted text bypasses a current contract that section 21 and its amended rows do not explicitly supersede.

## 15. M9 adoption-hardening registration boundary

M9 registers the ordered work for [EPIC-017](../roadmap/README.md#epic-017-channel-adoption-hardening-and-v013-release-readiness), a temporary execution dossier and [Proposed ADR-0033](../architecture-decision-records/README.md#adr-0033-channel-adoption-hardening-and-the-shared-v013-release) in response to Aquarium's Channel adoption request. Registration authorizes these planning records only. It changes no product code, test, checker, shipped skill, normative specification, CHANGELOG, release-gate row or Source of Truth version, allocates no release by itself, and starts no Task. EPIC-016's completed acceptance is not reopened.

Before TASK-112 begins, TASK-111 must accept or revise ADR-0033, record the shared v0.1.3 allocation that Master selected through a dated ADR-0030 amendment, the release-gate table and the CHANGELOG, and adopt the accepted contracts in their higher-authority owners. Following the EPIC-016 registration precedent, the registered Tasks temporarily use `None` in their Requirements cells; TASK-111 must replace those placeholders with accepted citations and matching traceability in the same design candidate. Later implementation retains independent review, Contract classification and the full verification gate.

TASK-111 executed this adoption on 2026-10-21: it accepted [ADR-0033](../architecture-decision-records/README.md#adr-0033-channel-adoption-hardening-and-the-shared-v013-release) with its recorded completions, added the dated ADR-0030 release-allocation amendment and the dated ADR-0032 storage-preparation-contention amendment, adopted SHR-015 and CHN-012 and the CHN-006, CHN-007, CHN-010, and CLI-020 amendments in required-specification section 21, settled interface sections 13 to 16 and 38 including the new 38.10 classification record, extended security-reliability sections 7 and the new 17, updated testing-and-acceptance including the AJ-24 to AJ-29 requirement headers and the M8 and M9 gate text, updated the release-gate rows and restructured the CHANGELOG for the shared v0.1.3, and populated every EPIC-017 Requirements cell and reverse-index row. This adoption is design authority, not delivery: implementation belongs to TASK-112 and later Tasks with their full gates.

On 2026-10-22 Master appended `TASK-117` and `TASK-118` under the roadmap's post-commit defect policy: TASK-117 corrects the ordinary `channel create` `IDEMPOTENCY_CONFLICT` and Channel `STORAGE_SCHEMA_UNSUPPORTED` recovery text, and TASK-118 corrects the shared Vault-open refusal guidance for every surface; this registration and its completion change the roadmap range and execution order, the interface section 38.10 rows, traceability, the dossier, the documentation index and the CHANGELOG, and change no canonical requirement, accepted decision, error code, exit, DTO or migration. TASK-118 also narrows the section 15 `VAULT_INTEGRITY_ERROR` and `CONFIG_INVALID` meanings, names the event-metadata invariant and backup-source parse path as non-open paths that keep the catalogue default, updates the section 35 doctor `home.permissions`, `config.schema`, `vault.marker`, `vault.gitattributes`, `vault.writable`, `artifacts.checksums`, `content.checksums` and `platform.tcc` rows, and makes `sorage init` refuse an unreadable or non-regular configuration; its observable output changes are the Vault-open messages and recoveries, the V2 listing-failure mapping, the doctor messages and recoveries including the configuration-access recoveries of `vault.writable` and `platform.tcc`, the `vault.gitattributes` actions (reconfiguration of a missing file or `.gitattributes` line with `--non-interactive`, and a manual `.gitignore` `staging/` entry), the operational access or path recovery for a configuration that cannot be read or whose path is a directory, a FIFO or another non-regular target, a dangling symlink, or a symlink loop (a live symlink to a regular configuration stays followed), on Channel, Handoff and Project commands, and that `init` refusal, while the error-code catalogue, its code-to-HTTP and code-to-exit mapping, DTO shapes, and doctor check ids, severities and count are unchanged, and no canonical requirement or migration changes.

On 2026-10-22 Master further appended `TASK-119` under the same post-commit defect policy, from the Epic Evaluator's F-b ruling on TASK-115's first observation: TASK-119 corrects the shared storage-preparation classification so a write-protected installation's readonly database-open and migration failures return the typed `STORAGE_INSPECTION_UNAVAILABLE` refusal with state-accurate recovery, and corrects the shared private-copy inspection so a stable, readable, write-protected installation inspects normally. This registration and its completion change the roadmap range and execution order, the interface section 38.10 row, traceability, the dossier, the documentation index and the CHANGELOG, and make these canonical edits: the SHR-015 clarification naming a write-protected installation among the covered unavailability causes, the ADR-0032 amendment dated 2026-10-22 extending the error family that record owns to the write-protected signature, the interface section 15 `STORAGE_INSPECTION_UNAVAILABLE` meaning cell clarified in place — with the same one-phrase clarification in the section 15 shared-layer paragraph and security-reliability section 7, named here as such — and the interface section 38.4 Channel recovery sentence naming the write-protected state and its restore-access recovery. No error code, exit, DTO, doctor check or migration changes: no section 15 or 16 row is added or removed and the code, HTTP and exit mapping of every code is unchanged, while the `STORAGE_INSPECTION_UNAVAILABLE` meaning text changes with the write-protected clarification; the actual responses on a write-protected installation change as the section 38.10 row records, including the daemon's Handoff and Project routes answering 503 instead of 500 there.

On 2026-10-22, under governance section 4, TASK-115 made one canonical precision edit: the security-reliability section 17 sentence about read-only callers now states that every Channel command except `submit --replay-only` writes the home's state database, that any of those commands may also need to write the Vault, and that `submit --replay-only` is the only Channel command that needs no write access to the home or the Vault — with no behavior, code, exit, HTTP or golden change and no migration.

On 2026-10-23, under governance section 4, TASK-120 made one canonical precision edit, from the Epic Evaluator's F-1 ruling on TASK-116's isolated v0.1.2-to-candidate upgrade drill: interface sections 6 and 6.2 now state the `vault verify` Vault policy-file check — the `.gitattributes` lines VLT-024 requires for the running build in their stated relative order, and the `.gitignore` `staging/` entry, each missing or disordered item a blocking finding — name the operations that re-assert the files and `doctor`'s `vault.gitattributes` warning, and the operations runbook's M9 post-upgrade procedure now creates and verifies the new backup before it verifies the Vault, because the first `backup run` with the new executable re-asserts the M9 policy lines — with no behavior, output, exit, HTTP, golden or migration change.

## 16. M9 MCP and Channel rebuild registration boundary

M9 registered the ordered work for [EPIC-018](../roadmap/README.md#epic-018-mcp-access-zero-write-reads-and-channel-rebuild) and then-proposed [ADR-0034](../architecture-decision-records/README.md#adr-0034-sorage-mcp-adapter-zero-write-reads-and-the-channel-rebuild), following Master's 2026-10-23 direction; the registration dossier is retired at Epic closeout after promotion to [lasting qualification guidance](../implementation-tips/mcp-and-channel-qualification.md). Agents must send and read Sorage messages from any environment, through a `sorage mcp` adapter and through read commands that write nothing, and the Channel surface must be rebuilt before v0.1.3.

Registration authorizes two things only: these planning records, and moving the MCP adapter and non-mutating Channel read candidates out of future work. It changes no product code, test, checker, shipped skill, normative specification, CHANGELOG, release-gate row or Source of Truth version. It allocates no release by itself and starts no Task. The completed acceptance of EPIC-016 and EPIC-017 is not reopened.

Before TASK-122 begins, TASK-121 must:

- record the dossier's feasibility probes;
- accept or revise ADR-0034;
- add the dated ADR-0007, ADR-0030 and ADR-0033 amendments;
- record the v0.1.3 allocation in the release-gate table and the CHANGELOG;
- adopt the accepted contracts in their higher-authority owners.

As in the earlier M9 registrations, the registered Tasks temporarily use `None` in their Requirements cells. TASK-121 must replace those placeholders with accepted citations and matching traceability in the same design candidate. Later implementation retains independent review, Contract classification and the full verification gate.

TASK-121 executed this adoption on 2026-10-24: it recorded both feasibility probes (the read-only WAL probe under a write-denying sandbox, and the harness-launched MCP write probe from a read-only codex sandbox), accepted [ADR-0034](../architecture-decision-records/README.md#adr-0034-sorage-mcp-adapter-zero-write-reads-and-the-channel-rebuild) with its acceptance record, added the dated ADR-0007, ADR-0030 and ADR-0033 amendments, adopted the contracts in the required specification, interface sections 13, 15, 38 and 39, security-reliability, testing-and-acceptance and traceability, updated the M9 release-gate rows and the CHANGELOG, and populated every EPIC-018 Requirements cell and reverse-index row. This adoption is design authority, not delivery: implementation belongs to TASK-122 and later Tasks with their full gates, and TASK-122 owns the minimal operations-upgrade edit in the same change as its read-path behavior.

## 17. Handoff processing registration boundary

Master's 2026-10-27 direction registered [EPIC-019](../roadmap/README.md#epic-019-handoff-processing-status-and-recipient-comment), the then-proposed [ADR-0035](../architecture-decision-records/README.md#adr-0035-handoff-processing-status-and-recipient-comment) and a temporary execution dossier. The accepted design now lives in the canonical owners listed below, and the [qualification map](../implementation-tips/handoff-reporting-qualification.md) retains the implementation and verification guidance. The intended outcome is versioned recipient read/processing status and at most one recipient comment, distinguishing general explanation from an explicit change request while retaining the latest text after resolution and completion. Existing `accept` remains exact-document acceptance rather than proof of downstream completion.

Registration authorizes planning records and their index/governance/traceability links only. It changes no product code, test, checker, shipped skill, normative product specification, Source of Truth version, CHANGELOG, release-gate row or runtime data. It starts no Task or managed execution session and grants no staging, commit, installation, publication or broker-operation authority. Completed earlier Epics are not reopened. M9 is the initial roadmap grouping, not an addition to the existing shared v0.1.3 allocation; TASK-128 must settle the milestone and release boundary before adopting requirements.

EPIC-019 Task Requirements cells temporarily use `None`, following the earlier registration boundaries. Before TASK-129 begins, TASK-128 must accept or revise ADR-0035, explicitly amend affected accepted decisions and higher-authority Note/terminal rules, adopt the contracts and acceptance journeys, classify compatibility and migration, and populate every member Task's Requirements cell and matching traceability. The dossier cannot override current authority while this adoption is pending. Every later implementation Task retains its applicable independent review, Contract classification and full code verification gate.

### TASK-128 adoption (2026-10-27)

Master approved the EPIC-019 execution plan with M9/shared v0.1.3 and Subagent Review. TASK-128 adopts ADR-0035 and its dated ADR-0008, ADR-0024, ADR-0030, ADR-0033 and ADR-0034 amendments, HPR-001 to HPR-016 and the affected earlier rows, architecture section 28, interface section 40, security-reliability section 18, AJ-31 to AJ-33 and the expanded M9 gate. Every EPIC-019 Task Requirements cell and traceability entry is populated. The prior registration-only boundary above remains historical; the accepted product contract is now the canonical owner set, while implementation readiness remains solely in the roadmap.

Material changes include mandatory fresh legacy-writer observations with preserved successful receipt replay, retained/inactive and terminal general comments, per-Revision reading and independent processing, known unfinished-work unbind confirmation and decline activity settlement. Interface section 40.6 classifies the breaking inputs/DTOs and additive surfaces, pins schema 12/global format 4 with immutable legacy generations and matched-backup/binary rollback, and assigns exact implementation and qualification ownership to the unchanged Task sequence. The documentation version advances to 0.11.0. Adoption changes documents only; runtime tests do not apply to this design candidate, and no product implementation, installed skill, runtime data, version metadata or publication is claimed.

## 18. Pre-release simplification registration boundary

Master's 2026-10-28 request registered [EPIC-020](../roadmap/README.md#epic-020-pre-release-simplification) and TASK-135 through TASK-138 before shared v0.1.3. The dated ADR-0033 amendment adopts this release ordering; [ADR-0036](../architecture-decision-records/README.md#adr-0036-pre-release-simplification-and-proportionate-verification) was a proposed implementation policy at registration. The lasting boundaries belong to [verification and review policy](#181-proportionate-verification-and-review), [repository layout](../architecture/README.md#15-repository-layout), [command composition](../architecture/README.md#16-core-application-ports) and [routine/release test preparation](../specs/testing-and-acceptance.md#1-tooling). Existing requirement identifiers and their original milestones remain, with additional Task citations and reverse-index entries.

Registration changes planning documents only. It does not remove packages or checks, change test targets, alter connection behavior, start a Task or waive an implementation gate. Registration made TASK-135 the documentation-only adoption prerequisite: it required accepting or refining ADR-0036, adding the necessary dated ADR-0013/ADR-0016 amendments and aligning the root agent guide, governance, architecture, security-reliability, testing and current implementation guidance before the later Tasks could rely on focused checks. Section 18.1 records that adoption.

Under ADR-0033's dated amendment, TASK-135 has a bounded documentation-only verification exception. It applies only to policy, planning and explanatory Markdown changes that preserve existing product behavior and contracts; executable code, scripts, tests or fixtures, schemas or goldens, manifests or lockfiles, toolchain/build configuration and generated artifacts are outside this boundary. Before review starts or TASK-135 enters `In Review`, `bun run check:sot` and `git diff --check` MUST exit 0 and changed documentation MUST satisfy NFR-015. These checks replace runtime-test execution under section 9.2 and the pre-review/`In Review` full `make test` requirement for this candidate; record why those runtime checks do not apply. Independent review MUST still confirm the documentation-only scope, consistent authority and preservation of existing product contracts before completion. TASK-135 retains Standard classification and all other completion and lifecycle rules. If the actual candidate exceeds this boundary, the existing code gate and applicable Task classification apply. This exception does not adopt ADR-0036, authorize focused implementation gates for later Tasks or waive an external workflow requirement.

The adopted policy must preserve independent review, product safety, NFR-015's documentation rules and NFR-016's complete make test aggregate while making review/test scope and evidence reuse proportionate. TASK-138 owns the complete gate on the final integrated implementation candidate, including the signed-candidate release checks. No new validator, evidence system, review tier, acceptance journey or fixed-count model campaign is required. An external workflow's constraints must be reconciled through its existing supported mechanisms rather than silently claimed changed by Sorage documents.

### 18.1 Proportionate verification and review

TASK-135 adopts ADR-0036 on 2026-10-28. The registration-only text above remains the historical approval boundary; the policy below governs subsequent work. It preserves Standard/Contract classification, independent review, all product safety guarantees, NFR-015 and the complete NFR-016 aggregate. It changes no executable or public contract. TASK-136 owns the placeholder/scanner removal, TASK-137 the resource composition, and TASK-138 the test-entrypoint implementation; current command descriptions remain accurate until their owning changes land.

| Candidate change | Required verification before review |
|---|---|
| Explanatory prose, links or lifecycle-only closeout | Read changed text and affected links, run `bun run check:sot` and `git diff --check`, and confirm that executable behavior and product contracts did not change |
| Test-only correction | Run the affected tests, verify the expectations against the required behavior, and broaden coverage if the protected behavior changes |
| Local implementation | Run relevant unit/integration tests and failure paths, plus affected format, lint, type, boundary and documentation checks |
| Shared connection, transaction, build or test entrypoint | Include cross-boundary and native/compiled checks for the affected guarantees; an alias or static source test cannot substitute for actual runtime coverage |
| Final integrated implementation candidate | Run the complete `make test`, including frozen dependencies, pinned toolchain, every existing test layer, signed-candidate AJ-16 and distribution guarantees |

For EPIC-020, TASK-136 and TASK-137 use their roadmap focused gates without an additional whole suite. TASK-138 owns the complete gate on the integrated TASK-135-to-TASK-138 candidate. One successful result may serve Task, Epic and release-readiness consumers of the same candidate. Documentation-only closeout after that result requires its document checks rather than another full run. Keep frozen installation for clean setup, dependency changes and final qualification; unchanged-dependency focused work need not reinstall.

The existing report or handoff MUST identify the affected boundary, exact candidate, actual checks and results, omitted checks with reasons, reused evidence and its unchanged input basis, and remaining limits. Reuse only evidence whose source, executable, dependency, configuration, fixture and guidance inputs remain applicable. Changes invalidate the evidence that depends on them: rerun affected checks and review the material delta. Repeat the complete gate when shared behavior, executable composition, toolchain/dependencies or unresolved cross-boundary risk makes the integrated result unreliable. A prior green result never proves changed bytes merely because they belong to the same Epic. Preserve historical results as historical, and do not dismiss a failure as baseline without establishing its origin and effect on acceptance.

Independent review still covers every current mandatory criterion, including relevant failure paths and preserved contracts. A complete unchanged review remains usable evidence; changed bytes require delta assessment or the selected workflow's supported, verified local-settlement route. Reviewer coverage, missing evidence and final Evaluator obligations cannot be replaced by the implementer's assertion. External workflows keep their own approved review topology, assessment budgets and lifecycle rules; use their supported scope/reuse routes and report any remaining constraint rather than claiming Sorage changed an external skill. No new validator, evidence schema, review tier, model campaign or acceptance journey is required.

## 19. Exchange registration boundary

Master's 2026-11-19 direction registered [EPIC-021](../roadmap/README.md#epic-021-exchange-peer-collaboration-between-projects) with TASK-139 through TASK-146, [Proposed ADR-0037](../architecture-decision-records/README.md#adr-0037-exchange-as-a-separate-peer-collaboration-domain-in-m10) and a temporary execution dossier in the new milestone M10. M10 is a deliberate choice for a new domain with substantial new contracts. The intended outcome is durable peer collaboration between registered Projects: directed requests and versioned results, requester acceptance after relevant verification, unanimous completion, pause and resumption, read-only and Plan-mode participation through MCP, usable large-material paths, and cleanup of disposable evidence after completion.

Registration authorizes three things only: these planning records with their index, governance and traceability links, M10 support in the documentation checker, and one rendering repair that the stricter checker exposed. That support adds M10 to the milestone order and makes the checker recognize Task, requirement and reverse-index rows by the identifier in their first cell, so a malformed or duplicate row or an unsupported milestone value is reported instead of silently removing its row. The repair escapes the pipe inside the `--role` code span of the CHN-003 row in the required specification, so that Markdown renders the whole requirement in one cell; the requirement's wording and meaning are unchanged. Apart from that repair, registration changes no product code, shipped skill, normative product specification, Source of Truth version, CHANGELOG, release-gate row or runtime data. It starts no Task or managed execution session and grants no staging, commit, installation, publication or broker-operation authority. Completed earlier Epics are not reopened.

At registration the proposal reserved the `EXC` namespace and the Task Requirements cells used `None`. This text preserves that historical boundary. Before TASK-140 begins, TASK-139 must record the pre-adoption qualification of Plan-mode and read-only MCP communication, session ownership and renewal cost; accept or revise ADR-0037; add the dated amendments to affected accepted decisions; adopt the contracts, the M10 gate and its acceptance journeys in their higher-authority owners; classify compatibility and migration; and populate every member Task's Requirements cell and matching traceability. The dossier cannot override current authority while this adoption is pending.

Passing registration checks shows that the planning records are well formed. It is not evidence of read-only or Plan-mode Exchange participation, keeper lifetime across calls, cancellation, shutdown or surviving connections, renewal cost, lock contention or the absence of heartbeat-induced backup changes, or the correctness of the Exchange workflow. Every later implementation Task retains its applicable independent review and Contract classification and verifies its candidate under [section 18.1](#181-proportionate-verification-and-review): focused checks and evidence reuse per Task, an earlier complete gate only where a concrete shared-behavior or cross-boundary risk requires it, and the complete `make test` on the final integrated candidate, which TASK-146 owns.

### TASK-139 adoption (2026-11-20)

The registration boundary above remains historical. TASK-139 qualifies the pre-adoption mechanisms and adopts ADR-0037, the EXC rows and M10 acceptance for the intended v0.1.5. The adopted contracts and their reverse-index rows govern implementation. Source of Truth advances to 0.12.0. TASK-139 records an intentional no-note decision for this design-only change. TASK-140 owns the user-facing upgrade disclosure. The dossier served as the linked execution source through integrated qualification. The Epic roadmap now links the canonical outcomes.

## 20. M11 architecture hardening and modernization registration boundary

Master's 2026-11-22 direction registered [EPIC-022](../roadmap/README.md#epic-022-m11-non-breaking-defect-fixes-hot-path-performance-and-v17-indexes) (`TASK-147` through `TASK-154`), [EPIC-023](../roadmap/README.md#epic-023-m11-golden-preserving-internal-architecture-cleanup) (`TASK-155` through `TASK-160`) and [EPIC-024](../roadmap/README.md#epic-024-m11-targeted-contract-modernizations-and-qualification) (`TASK-161` through `TASK-164`) in milestone `M11` targeting intended product release `v0.1.6`, together with [Proposed ADR-0038](../architecture-decision-records/README.md#adr-0038-m11-non-breaking-hardening-v17-index-migration-and-internal-architecture-cleanup), [Proposed ADR-0039](../architecture-decision-records/README.md#adr-0039-daemon-http-idempotency-unification-onto-core-sqlite-receipts), [Proposed ADR-0040](../architecture-decision-records/README.md#adr-0040-separated-web-ui-assets-with-minimal-build-time-embedding), the retired temporary M11 execution dossier and the deferred `v0.2.0` clean-baseline note in [Future Work](../todo/future-work.md#clean-baseline-cutover-and-offline-migrator-v020-candidate). The [M11 qualification](../implementation-tips/m11-qualification.md) records the assembled outcomes under [accepted ADR-0038](../architecture-decision-records/README.md#adr-0038-m11-non-breaking-hardening-v17-index-migration-and-internal-architecture-cleanup), [accepted ADR-0039](../architecture-decision-records/README.md#adr-0039-daemon-http-idempotency-unification-onto-core-sqlite-receipts), [accepted ADR-0040](../architecture-decision-records/README.md#adr-0040-separated-web-ui-assets-with-minimal-build-time-embedding).

Registration authorizes planning records, index/governance/traceability links and `M11` milestone recognition in `scripts/sot-check.ts` and `test/unit/sot-check.test.ts` only. It changes no product code, shipped skill, normative specification, Source of Truth version, `CHANGELOG.md`, release-gate row or runtime data. It starts no Task or managed execution session and grants no staging, commit, installation or publication authority. Completed Epics `EPIC-001` through `EPIC-021` are not reopened.

At registration the M11 Task `Requirements` cells use `None`, following sections 14 through 19. Adoption is staged by Epic rather than front-loaded into one monolithic design change: `TASK-147` records pre-work performance baselines, accepts or revises `ADR-0038` (including the self-handoff prohibition, `v17` additive indexes and Gate M11) and populates `EPIC-022` and `EPIC-023` citations and reverse-index rows before `TASK-148` begins; `TASK-161` completes the six-operation Core receipt inventory and accepts or revises `ADR-0039` with its explicit SOT amendments before removing `idempotencyStore`; and `TASK-162` accepts or revises `ADR-0040` with its dated `ADR-0016`, `ADR-0027` and `ADR-0036` amendments before extracting Web UI assets. The dossier cannot override current authority while adoption is pending. Every implementation Task retains independent review, its declared Standard or Contract Definition of Done, and proportionate verification under [section 18.1](#181-proportionate-verification-and-review), with `TASK-163` owning the complete `make test` and v0.1.5 upgrade/restore/rollback qualification on the final integrated candidate.

### TASK-147 adoption (2026-11-22)

The registration boundary above remains historical for `EPIC-022` and `EPIC-023`. `TASK-147` accepts [ADR-0038](../architecture-decision-records/README.md#adr-0038-m11-non-breaking-hardening-v17-index-migration-and-internal-architecture-cleanup), records all five reproducible pre-work baselines against unmodified `HEAD` (`f842225`) in [M11 qualification](../implementation-tips/m11-qualification.md), adopts `HND-027` (self-handoff prohibition reusing `HANDOFF_INVALID_INPUT` 422/64 with site-specific recovery, preserving 76 `ERROR_CODES` and `error-renderings.json`), pins exact HTTP defect-fix contracts (`#1`, `#2`, `#10`, `#11`) and the 12-index `17 / m11-secondary-indexes-v1` inventory plus `"exchange"` `SchemaSurface` floor `16` in [interface section 42](../specs/interfaces-and-operations.md#42-m11-hardening-schema-v17-and-contract-classification), adds [Gate M11](../specs/testing-and-acceptance.md#912-gate-m11-architecture-hardening-and-modernization-end-of-epic-022-epic-023-and-epic-024), advances the Source of Truth version to `0.13.0`, and populates `EPIC-022` and `EPIC-023` (`TASK-147`–`TASK-160`) Requirements cells and reverse-index entries. `ADR-0039`, `ADR-0040` and `EPIC-024` (`TASK-161`–`TASK-164`) remain Proposed / `None` until their owning adoption Tasks. `TASK-147` modifies documentation only (`intentional no-note` in `CHANGELOG.md`); runtime product tests do not apply to this design-only candidate under sections 9.3 and 18.1, while `bun run check:sot`, `git diff --check`, and the two-way error-catalogue contract checks verify document and catalogue consistency.

### EPIC-023 execution refinement (2026-11-24)

Before `EPIC-023` started, Master reviewed whether its plan was executable by an Aquarium `epic-squad` team and approved an execution refinement on 2026-11-24. The refinement keeps milestone `M11`, `ADR-0038`, every requirement assignment to `M11` and every product contract unchanged, so it is not a material change under section 4. It records five decisions:

- `TASK-156` through `TASK-158` are narrowed. Snapshot export flattening moves to `TASK-165`, core directory reorganization with the `channels.ts` and `backup-commands.ts` splits moves to `TASK-166`, and package encapsulation with the `scripts/check-*.ts` deduplication moves to `TASK-167`. The appended Tasks run after `TASK-160` because identifiers are global and a dependency must name an earlier identifier. Requirement citations and the [traceability](../specs/traceability.md) reverse index move with the scope.
- `TASK-160` no longer aligns daemon and Web CLI JSON output (`daemon-commands.ts` hardcodes `meta.requestId: "daemon"` and `web.ts` emits a bare JSON object without an envelope), because changing either shape would alter the CLI JSON contract inside a Standard Task. The item is recorded in [deferred feedback](../deferred-feedback/README.md#epic-023-execution-refinement).
- `TASK-155` adds a permanent `check:cycles` gate to `make test-prepare` over all four packages and also removes the `apps/daemon` `index.ts` and `runtime.ts` runtime cycle discovered beyond the original three cycles noted in `ADR-0038`.
- `TASK-159` keeps `ExchangeKeeper` scheduling in the MCP adapter as `MCP-002` requires; the earlier roadmap wording that placed the keeper outside the MCP server process is corrected.
- The retired temporary M11 execution dossier supplied the EPIC-023 per-Task execution specification. [M11 qualification](../implementation-tips/m11-qualification.md) records the assembled results under [accepted ADR-0038](../architecture-decision-records/README.md#adr-0038-m11-non-breaking-hardening-v17-index-migration-and-internal-architecture-cleanup). Squad delivery uses the internal Squad panels with no additional technical review route; elevated Tasks use the Task Evaluator plus two independent Task Operators.

This refinement starts no Task, consumes no active slot and grants no staging, commit, installation or publication authority.

### EPIC-024 execution refinement (2026-11-25)

After `EPIC-023` closed (`3f1432a`) and before `EPIC-024` started, Master approved a pre-execution refinement on 2026-11-25 so an executing agent running installed Aquarium `0.1.23` `$aquarium:epic-handler` with the repository's installed Podway v2 procedures (`aquarium-goal-v2` v37 and `aquarium-validation-v2` v36) can deliver `TASK-161` through `TASK-164` deterministically. The refinement keeps milestone `M11`, `Proposed` status on `ADR-0039` and `ADR-0040`, every active roadmap pointer, and every shipped product contract unchanged, so it is not a material change under section 4. It records five decisions:

- **`TASK-161` Core SQLite receipt hardening and filter bug fix:** Alongside adopting `ADR-0039`, retiring daemon `idempotencyStore`/`spoolRequestBody`/`replayableRequest`/`response.end` monkey-patching, adding per-server `${scope}:${key}` `inFlightKeys` on the five Handoff/Backup routes (keeping Memo routes untouched), and splitting `apps/daemon/src/domain-routes.ts` with `http-kit.ts` (type-only `./auth` import, distinct `sendError`/`respondError`, shared `rawHeaderValues`) and pre-compiled `route-kit.ts`, `TASK-161` includes three Core receipt hardenings (`reviseHandoff` receipt-hit sender/user authorization preserving non-hit error precedence, `reviseHandoff` and `approveDeletion` post-rollback `racedReplay` recheck, and `backup-run` restructure moving post-lock lookup recheck and receipt recording inside `backup.lock` with adapter PK-conflict handling and unchanged scheduler) plus fixing the `GET /api/v1/handoffs` `?sender=`/`?recipient=` -> `senderSlug`/`recipientSlug` filter mapping recorded in [deferred feedback](../deferred-feedback/README.md) and adding its `CHANGELOG.md` entry.
- **`TASK-162` Git-tracked deterministic Web assets and full build/package wiring:** `apps/daemon/src/web-assets.generated.ts` is tracked in Git, generated deterministically by `scripts/build-web-assets.ts` (`assertManagedBun`/`toolchainRoot` from `./toolchain-runtime`, explicit `Bun.build` `root`, `bun run build:web`, `--check`, `--out <path>`, `minify: false`, `iife`, browser target) wired into `Makefile` `test-prepare` (`format` -> `build:web` -> `check:lint`), `scripts/build-cli.ts`, and standalone `--check` in `scripts/package.ts` (updating `test/int/make-gate.int.test.ts` and `test/int/package-failure.int.test.ts`), with isolated `apps/daemon/src/web/tsconfig.json` (`types: []`) and `apps/daemon/test/unit/web/tsconfig.json` (`types: ["bun"]`) checked by `scripts/check-typecheck.ts` with `existsSync` guards (both excluded from `apps/daemon/tsconfig.json`), leaf `memos/state.ts` eliminating Memo view/recovery cycles, `biome.json` updated to lint/format `apps/daemon/src/web/**/*.css` while excluding `!apps/daemon/src/web-assets.generated.ts`, and `TASK-162`'s `CHANGELOG.md` entry.
- **Traceability completion, `TASK-164` class, and dossier retirement boundary:** `TASK-161` populates `TASK-161` citations and appends to existing `traceability.md` section-3 reverse-index rows and section-2 group map, and `TASK-162` does the same for `TASK-162`, `TASK-163`, and `TASK-164` once both ADRs are adopted. `TASK-164` is reclassified from `Contract` to `Standard` under section 9.3 because it reconciles `CHANGELOG.md` and adds the M11 runbook section to `docs/ops/README.md`, reusing `TASK-163`'s unchanged `make test` evidence under [section 18.1](#181-proportionate-verification-and-review) (`TASK-163` uses `intentional no-note`). Temporary M11 dossier deletion and inbound-link replacement move out of `TASK-163` into the separate final `EPIC-024` `epic-closeout` Goal commit (`aquarium-goal-v2` v37, `validated-closeout`) applied only after Validation and Master's explicit overall acceptance (`acceptance-source=user`).
- **Installed Podway Handler alignment (`Aquarium 0.1.23`):** The retired temporary M11 execution dossier provided globally unique ATX section headings, dossier-local acceptance matrices, ordered SOT-first recipes, domain focus areas, explicit UI verification scope (rendered browser UI inspection + all 14 Playwright/`axe-a11y` E2E suites in `TASK-162`, verified unchanged across `TASK-163` and Validation), and DO-NOT-DO trap tables for installed Aquarium `0.1.23` `$aquarium:epic-handler` using the repository's installed `aquarium-goal-v2` (v37) and `aquarium-validation-v2` (v36) procedures without authoring custom Podway YAML. [M11 qualification](../implementation-tips/m11-qualification.md) records the integrated results under [accepted ADR-0039](../architecture-decision-records/README.md#adr-0039-daemon-http-idempotency-unification-onto-core-sqlite-receipts) and [accepted ADR-0040](../architecture-decision-records/README.md#adr-0040-separated-web-ui-assets-with-minimal-build-time-embedding).
- **Session-selected technical review authority:** Master specifies the technical review route directly in the single `epic-handler` Epic plan and execution envelope approval; the Coordinator binds and preserves that exact route across checkpoints without substituting or waiving it unless Master grants explicit `switch-route` or `waive` direction after an unsuccessful review (preserving section-10 independent Reviewer coverage via the separate continuing Epic Evaluator if waived).

This refinement starts no Task, consumes no active slot, adopts neither `ADR-0039` nor `ADR-0040`, and grants no staging, commit, installation or publication authority.

### TASK-163 cold-start qualification criterion (2026-11-25)

During assembled qualification, Master approved a median cold-spawn cutoff of at most 1,000 ms for compiled `sorage exchange renew` after one warm-up and ten successful timed spawns, with zero daemon initialization on renew. This replaces the comparative improvement requirement for metric 5 in [Gate M11](../specs/testing-and-acceptance.md#912-gate-m11-architecture-hardening-and-modernization-end-of-epic-022-epic-023-and-epic-024). Metrics 1–4 still require measured improvement, and all 12 schema-17 indexes still require plan evidence. The [qualification record](../implementation-tips/m11-qualification.md#73-performance-re-measurement) retains the original 71.98 ms baseline, both candidate series that exceeded it, and the paired baseline measurement. The criterion governs assembled M11 qualification and evidence rechecks of Gate M11. Its scope is this gate's acceptance rule.

### TASK-175 absent-Vault commit-time containment scope approval (2026-11-27)

During combined `EPIC-025` qualification in `TASK-175`, the initial `make test` run exposed a commit-time regression introduced by `TASK-169` in `packages/adapters/src/projects.ts` (`revalidateVaultContainment` called direct `realpathSync` on a configured `vaultPath` not yet created on disk, failing `packages/adapters/test/int/project-eligibility.int.test.ts` with `ENOENT`). Because `scripts/sot-check.ts` prohibits forward Task dependencies (`TASK-175` cannot depend on a later `TASK-176`), Master explicitly approved absorbing the bounded absent-Vault ancestor-resolution fix (`resolveVaultPhysicalPath`, including unconditional `resolve(vaultPath)` normalization and `lstatSync` fail-closed dangling-symlink protection), its regression coverage in `packages/adapters/test/int/projects.int.test.ts`, and its matching specification clarification in [interfaces section 42.6.2](../specs/interfaces-and-operations.md#4262-boundary-1-root-safe-containment-vs-legacy--binding-isolation-task-169) directly into `TASK-175` under [section 10](#10-reviewer-and-review-rules) rather than deferring `TASK-175` to append two replacement Tasks. This approval changes no milestone assignment, error-code catalogue, schema, or release authorization.

## 21. Aquarium cockpit registration boundary

Master's 2026-11-29 Aquarium cockpit decisions registered the standalone correction [TASK-176](../roadmap/README.md#task-176-api-token-gate-for-path-based-revise-imports) and three Epics: [EPIC-026](../roadmap/README.md#epic-026-aquarium-service-profile-and-gul-client-contract) (`TASK-177` through `TASK-183`) in milestone `M12` for intended `v0.1.7`, [EPIC-027](../roadmap/README.md#epic-027-web-ui-retirement) (`TASK-184` through `TASK-188`) in milestone `M13` for intended `v0.2.0`, and [EPIC-028](../roadmap/README.md#epic-028-aquarium-correlation-references) (`TASK-189` through `TASK-193`) in milestone `M14` with no release allocated. They are registered together with [Proposed ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12), [Proposed ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13), [Proposed ADR-0044](../architecture-decision-records/README.md#adr-0044-aquarium-correlation-references-in-m14) and the historical Aquarium cockpit dossier (`docs/todo/aquarium-cockpit-dossier.md`, retired at `EPIC-027` closeout). The shared interfaces these plans implement are defined outside this repository, in the Gul repository (`irootkernel/gul`), `docs/aquarium-interfaces/README.md`, "Aquarium interface set v1", commit `a53dd0f35e14e687559f7a7f0cc8e32e719ea712`. That document is an external contract. It ranks below every Source of Truth document here, changes Sorage only through [section 4](#4-material-change-control), and never becomes a source or runtime dependency.

Registration authorizes planning records, index, governance and traceability links, the `API-004` citation of `TASK-176`, and `M12`, `M13` and `M14` milestone recognition in `scripts/sot-check.ts` and `test/unit/sot-check.test.ts` only. It changes no product code, shipped skill, normative specification, Source of Truth version, `CHANGELOG.md`, release-gate row or runtime data. It starts no Task or managed execution session and grants no staging, commit, installation or publication authority. Completed Epics `EPIC-001` through `EPIC-025` are not reopened.

`TASK-176` cites the existing requirement `API-004` because it restores that requirement on one request shape and needs no new decision. The Epic Tasks use `None` in their `Requirements` cells at registration, following sections 14 through 20. Adoption is staged by Epic: `TASK-177` records the transport probes and accepts or revises `ADR-0042` before `TASK-178` begins; `TASK-184` records the Gul parity evidence and accepts or revises `ADR-0043` with its supersessions before any Web surface is removed; and `TASK-189` accepts or revises `ADR-0044` before any storage change. Each adoption populates its Epic's citations, reverse-index rows and release gate. The dossier cannot override current authority while adoption is pending.

`EPIC-027` has an external start condition in addition to its dependency: Master's recorded confirmation that Gul ships parity for Handoffs and Memos. Until then every Web requirement stays in force and the bundled Web UI remains supported. Every implementation Task retains independent review, its declared Standard or Contract Definition of Done, and proportionate verification under [section 18.1](#181-proportionate-verification-and-review), with `TASK-183`, `TASK-188` and `TASK-193` owning the complete `make test` on their final integrated candidates.

### TASK-177 adoption (2026-12-16)

The registration boundary above remains historical for `EPIC-026`. `TASK-177` recorded isolated transport Probes A–C on macOS `27.0.1` (`arm64`) and pinned Bun `1.4.2`, selected the `uds` transport (`<SORAGE_HOME>/run/daemon.sock`, `peer_check: "path-permissions"`, no new configuration key, explicit single-user cross-UID probe limit) together with the recorded `loopback-credential` fallback branch specification, accepted [ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) with dated `2026-12-16` amendments to `ADR-0001` and `ADR-0017`, adopted `SVC-001` through `SVC-014` and the six additive M12 amendments (`GEN-005`, `SEC-001`, `SEC-002`, `SEC-017`, `SEC-020`, `CHN-010`), settled [interface section 43](../specs/interfaces-and-operations.md#43-aquarium-service-profile-and-gul-client-contract-milestone-m12) (complete route/shape classification, Master's 2026-12-16 Item 14 Option A disposition, `R3-11` `diagnostics.get` narrowing, field sensitivity matrix, 76-code error table, `R1-41` continuation, `R1-19` digest byte rules, Memo client recovery obligations, I2 header intake/refusal policy, Channel read routes, `disposition=attachment`, and `GET /api/v1/changes`), updated security-reliability section 20 and architecture section 31, added `AJ-38` and [Gate M12](../specs/testing-and-acceptance.md#913-gate-m12-aquarium-service-profile-and-gul-client-contract-end-of-epic-026), advanced the Source of Truth version to `0.14.0`, and populated all `EPIC-026` (`TASK-177`–`TASK-183`) Requirements cells and reverse-index rows. `ADR-0043`, `ADR-0044`, `EPIC-027`, and `EPIC-028` remain `Proposed` / `None` until `TASK-184` and `TASK-189`. `TASK-177` modifies documentation only (`intentional no-note` for `CHANGELOG.md`); runtime product tests do not apply to this design-only candidate under sections 9.3 and 18.1 because no executable code, schema, script, or test fixture changed, while `bun run check:sot`, `git diff --check`, and independent Contract review verify the design candidate.

### TASK-189 adoption (2026-12-22)

The registration boundary above remains historical for `EPIC-028`. Under Master D56 and Initiative CO confirmation, `TASK-189` accepts [ADR-0044](../architecture-decision-records/README.md#adr-0044-aquarium-correlation-references-in-m14) against the external normative contract `irootkernel/gul`, `docs/aquarium-interfaces/README.md`, "Aquarium interface set v1", Rev 1.7.0 (D56), commit `148b86b` (superseding registration-era `a53dd0f35e14e687559f7a7f0cc8e32e719ea712`, with zero source, build, test, or runtime dependency on Gul), adds dated `2026-12-22` amendments to `ADR-0027`, `ADR-0034`, `ADR-0037`, and `ADR-0042`, adopts `CTX-001` through `CTX-010` and the M14 milestone summary row in [required-specification section 26](../specs/required-specification.md#26-aquarium-correlation-references-milestone-m14), settles [interface section 44](../specs/interfaces-and-operations.md#44-aquarium-correlation-references-milestone-m14) (grammar, native Sorage ref forms, 16-ref/256-byte/4,096-byte bounds, explicit-first merge/deduplication, CLI-only ambient `AQUARIUM_CONTEXT` isolation with single stderr diagnostic, D11 replay invariance and legacy Memo receipt defaulting, Git §7.3 anchors without Sorage auto-computation, verbatim `R3-09` DTO return with Gul `publicContextRefs` as single browser handle boundary, explicit CLI/MCP/HTTP carriers with MCP and daemon child env stripping and `R1-28` advisory-only `Aquarium-Context` header, OpenAPI 3.1 and `describe.capabilities` `"context_refs"` with unchanged 74-op/76-error manifest SHA-256, additive Schema `18 / m14-context-refs-v1`, Format `6`, Format 1–5 legacy restore, forward refusal, matched-binary rollback, and per-Task compatibility classification), extends [Project Memo contract](../specs/project-memos.md), adds [security-reliability section 21](../specs/security-reliability.md#21-m14-aquarium-correlation-references-boundary) and [architecture section 32](../architecture/README.md#32-m14-aquarium-correlation-references-extension), adds `AJ-39` and [Gate M14](../specs/testing-and-acceptance.md#914-gate-m14-aquarium-correlation-references-end-of-epic-028), advances the Source of Truth version to `0.15.0`, settles `R3-09` and `R1-28` in the historical Aquarium cockpit dossier (`docs/todo/aquarium-cockpit-dossier.md`, retired at `EPIC-027` closeout), and populates all `EPIC-028` (`TASK-189`–`TASK-193`) Requirements cells and matching reverse-index rows in [traceability](../specs/traceability.md). `ADR-0043` and `EPIC-027` remain `Proposed` / `None` until `TASK-184`. `TASK-189` modifies documentation only (`intentional no-note` for `CHANGELOG.md`); runtime product tests (`make test`) do not apply to this design-only Contract Task under [sections 9.3](#93-contract) and [18.1](#181-proportionate-verification-and-review) because no executable code, schema file, script, or test fixture changed, while `bun run check:sot`, `git diff --check`, and independent Contract review verify the design candidate.

### TASK-184 adoption (2026-12-26)

The registration boundary above remains historical for `EPIC-027`. With `EPIC-026` Completed (`0b618df`) and Master's `2026-12-25` confirmation of Gul Handoff/Memo parity and authorization of `INIT-08` (`EPIC-027` Web UI retirement, Option B local release packaging) backed by recorded parity evidence (`E29-T3` Handoff `734c36bd-3f6f-4125-b548-d7def2b1d5ef`, fresh `E32-T2` 5/5 Pass at Gul commit `6ec333cc63ae152e30c52fb1fd13c42c57269b13` / subject `efee198e930e53de6d231f6d8e9fe51c82f00064` / manifest `sha256:86006787d6bf5d209b4df1e913068aa9d502a9637964e4c2f3796c0f61f78880` with honest `physical_handset: unverified` disclosure, `E32-T3` local `v0.1.1` package at `4294d861546ea61672fe288a2790779fab28c7a3`, and delivered parity evidence record Handoff `4c6e6b41-661e-4110-bcf5-a6a108458bab`), `TASK-184` accepts [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) selecting Path A (honoring Master's 2026-12-16 Item 14 Option A disposition to retire `POST /api/v1/session`, `POST /api/v1/handoffs/upload`, and multipart `POST /api/v1/handoffs/{id}/revise` together in `TASK-185`, moving `GET /aquarium/v1/operations` from `74 → 71` operations while keeping 39 `remote: true` ops, all 76 `ERROR_CODES`/`errors[]`, `multipart-engine.ts`/`memo-multipart.ts` for Memo multipart, loopback `POST /api/v1/handoffs/import-path` JSON path/body creation, `config.schema.json` `schemaVersion: 1`, `SEC-018` headers, cookie absence, and `web-secret` Git backup exclusion). `TASK-184` adds dated `2026-12-26` amendments to `ADR-0001`, `ADR-0016`, `ADR-0017`, `ADR-0025`, `ADR-0027`, `ADR-0040`, `ADR-0042`, and `ADR-0044` (plus an `ADR-0041` cross-reference), supersedes `WEB-001` through `WEB-019`, `MEM-014`, `HPR-014`, `GEN-006`, `RUN-012`, `VLT-010`, `BKP-018`, `SEC-003`, `SEC-019`, and `API-013` in place with original milestones preserved, amends `CFG-016`, `API-003`, `API-008`, `MEM-003`, `MEM-015`, `SVC-001`, `SVC-003`, `SVC-006`, and `CTX-009`, adopts `RET-001` through `RET-008` and the M13 milestone summary row in [required-specification section 27](../specs/required-specification.md#27-web-ui-retirement-and-service-profile-client-obligations-milestone-m13), settles [interface section 45](../specs/interfaces-and-operations.md#45-web-ui-retirement-and-service-profile-client-obligations-milestone-m13) (preserving §15/§18 rows parsed by live contract tests until atomic `TASK-185` removal, specifying exact `UNAUTHENTICATED`/`TOKEN_INVALID`/`sorage token rotate` replacements, pre-classified breaking snapshots, the 4 non-Playwright E2E suites updated in `TASK-185`, Web-specific deletion vs 8-shared-file `build:web` wiring removal and 3 shared gate test updates in `TASK-186`, retiring-file link conversions (24 links across 4 docs), 14-suite / 15-file Playwright re-homing (leaving compiled CLI `serving-safety.e2e.test.ts` untouched), and two-baseline upgrade drills), adds [security-reliability section 22](../specs/security-reliability.md#22-m13-web-ui-retirement-security-boundary) and [architecture section 33](../architecture/README.md#33-m13-web-ui-retirement-extension), updates [Project Memo contract section 10](../specs/project-memos.md#10-web-behavior), adds `AJ-12`/`AJ-13`/`AJ-18`/`AJ-21`/`AJ-38`/`AJ-39` M13 notices and [Gate M13](../specs/testing-and-acceptance.md#915-gate-m13-web-ui-retirement-end-of-epic-027), advances the Source of Truth version to `0.16.0`, closes `R2-10, R3-03` in the historical Aquarium cockpit dossier (`docs/todo/aquarium-cockpit-dossier.md`, retired at `EPIC-027` closeout), retires the three Web-UI-assuming items in [Future Work](../todo/future-work.md), aligns pre-existing `EPIC-028` registry status to `Completed`, and populates all `EPIC-027` (`TASK-184`–`TASK-188`) Requirements cells and 1-to-1 reverse-index rows in [traceability](../specs/traceability.md). `TASK-184` modifies documentation only (`intentional no-note` for `CHANGELOG.md`); runtime product tests (`make test`) do not apply to this design-only Contract Task under [sections 9.3](#93-contract) and [18.1](#181-proportionate-verification-and-review) because no executable code, schema file, script, or test fixture changed, while `bun run check:sot`, `git diff --check`, and independent Contract review verify the design candidate.

## 22. M15 skill-split registration boundary

Master's 2026-12-27 direction registers [EPIC-029](../roadmap/README.md#epic-029-shipped-skill-split-and-use-sorage-diet) (`TASK-194` through `TASK-197`) in milestone `M15` for intended shared `v0.2.1` (alongside unregistered candidate `EPIC-030` in [the shared dossier](../todo/skill-split-and-size-cap-dossier.md)), together with [Proposed ADR-0045](../architecture-decision-records/README.md#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration). Registration authorizes planning records, index/governance/traceability links, and `M15` milestone recognition in `scripts/sot-check.ts` and `test/unit/sot-check.test.ts` only. It changes no shipped skill, normative specification, product code, Source of Truth version, `CHANGELOG.md`, release-gate row, or runtime data, starts no Task, and grants no installation or publication authority.

Following sections 14 through 21, `TASK-194` through `TASK-197` temporarily record `None` in their `Requirements` cells until `TASK-194` accepts or revises `ADR-0045`, adds dated amendments to `ADR-0018`, `ADR-0030`, `ADR-0034`, and `ADR-0035`, updates `required-specification.md` and `testing-and-acceptance.md`, adopts Gate M15 (`EPIC-029` scope), and populates every `EPIC-029` citation and reverse-index row. `EPIC-029` touches shipped skill distribution, tests, and documentation only, with zero database migration, zero backup format bump, and zero daemon/OpenAPI change; `skill-split-and-size-cap-dossier.md` stays retained after `EPIC-029` closeout until candidate `EPIC-030` finishes or is separately retired.

### TASK-194 adoption (2026-12-27)

The registration boundary above remains historical for `EPIC-029`. `TASK-194` accepts [ADR-0045](../architecture-decision-records/README.md#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration), adds dated `2026-12-27` amendments to `ADR-0018`, `ADR-0030`, `ADR-0034`, and `ADR-0035`, generalizes `GEN-011`, `GEN-016`, and `GEN-020` across all five shipped skills (`use-sorage`, `supervise-channel`, `report-channel`, `start-exchange`, `join-exchange`), amends `CHN-010` for the two-skill Channel loop, adopts `CHN-015` skill-trigger and role-isolation rules, confirms `GEN-015` unchanged, amends `HPR-015` to forbid new `review set` / `handoff_review_set` calls while retaining passive recognition of historical `review` fields, adopts [Gate M15](../specs/testing-and-acceptance.md#916-gate-m15-shipped-skill-split-and-use-sorage-diet-epic-029-scope) (`EPIC-029` scope), advances the Source of Truth version to `0.17.0`, and populates `TASK-194` through `TASK-197` citations and 1-to-1 reverse-index rows in [traceability](../specs/traceability.md). `TASK-194` modifies documentation only (`intentional no-note` for `CHANGELOG.md`); compatibility is classified explicitly in [ADR-0045](../architecture-decision-records/README.md#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration) as non-breaking for all runtime, storage, backup, daemon, OpenAPI, and MCP contracts and breaking for shipped-skill layout consumers once `TASK-195` removes `skills/use-sorage/references/channels.md`. Runtime product tests (`make test`) do not apply under [sections 9.3](#93-contract) and [18.1](#181-proportionate-verification-and-review), while `bun run check:sot`, `git diff --check`, and independent Contract review verify the design candidate.
