# Sorage documentation

The repository root [README](../README.md) introduces Sorage to users. The root [CHANGELOG](../CHANGELOG.md) records concise shipped outcomes and the planned next stable release. This directory is for maintainers and contributors. It contains the implementation contracts, architecture, decisions, development guidance, operations, and delivery state.

## Documentation profile

- **Profile:** `single-scope`
- **Delivery scope:** Sorage
- **Canonical roadmap:** [roadmap/README.md](roadmap/README.md)
- **Language:** English for the root README, changelog, and all Markdown under `docs/`
- **Source of Truth version:** `0.18.0`

## Role ownership

| Role | Canonical owner | Responsibility |
|---|---|---|
| Specifications | [specs/README.md](specs/README.md) | Required behavior, interfaces, security, acceptance, traceability, schemas, and examples |
| Architecture | [architecture/README.md](architecture/README.md) | Current components, boundaries, state, storage, and data flow |
| Architecture decision records | [architecture-decision-records/README.md](architecture-decision-records/README.md) | Accepted and superseded decisions with rationale |
| Implementation tips | [implementation-tips/README.md](implementation-tips/README.md) | Non-normative engineering and release guidance |
| Operations | [ops/README.md](ops/README.md) | Local macOS installation, daemon, diagnosis, backup, recovery, and escalation |
| Roadmap | [roadmap/README.md](roadmap/README.md) | Epic and Task identity, dependencies, ordering, status, and active pointers |
| TODO | [todo/README.md](todo/README.md) | Future candidates and temporary dossiers for registered or adopted Epics |
| Deferred feedback | [deferred-feedback/README.md](deferred-feedback/README.md) | Small actionable findings intentionally postponed |

[governance/README.md](governance/README.md) defines SOT change control and Task completion. [product/README.md](product/README.md) provides non-normative product context. The changelog is a public release-notes document. It is not a Source of Truth role and does not record roadmap status.

## Project Memo design entrypoints

The M7 [Project Memo contract](specs/project-memos.md) defines the independent reminder domain. Its required outcomes are [MEM-001 to MEM-024](specs/required-specification.md#18-project-memos), its material decision is [ADR-0027](architecture-decision-records/README.md#adr-0027-project-memos-as-a-separate-domain-in-m7), and its ordered execution plan is [EPIC-013](roadmap/README.md#epic-013-project-memos). These documents specify required behavior; the roadmap alone determines implementation readiness. The M7 design registration did not allocate a product release or complete any existing work.

## M8 design entrypoints

The [required specification](specs/required-specification.md#19-installation-preflight-milestone-m8) defines PFL-001 through PFL-008, SND-001 through SND-006 and GEN-016 through GEN-020. The [preflight contract](specs/interfaces-and-operations.md#36-installation-preflight-milestone-m8) and [send recovery and agent policy contract](specs/interfaces-and-operations.md#37-send-replay-only-and-agent-policy-milestone-m8) detail their interfaces. ADR-0028 and ADR-0029 record their accepted design. [The roadmap](roadmap/README.md#epic-014-non-mutating-installation-preflight) allocates EPIC-014 and EPIC-015 to shared M8, with AJ-24 through AJ-26 and intended product release v0.1.3.

This adoption changes documents only. It does not implement commands, rewrite the shipped skill, change the executable version, start a Task, or authorize installation or publication. TASK-096 owns support for M8 and scoped checker-status documentation cleanup. The Source of Truth checker now recognizes milestones M1 through M15 and citations of PFL-001 through PFL-008, SND-001 through SND-006, and GEN-016 through GEN-020. It still rejects invalid milestones, missing requirement coverage, forward dependencies, reverse-index mismatches, unresolved links, and bad identifiers. Completed M7 outcomes and past skill evidence remain preserved.

## M9 design entrypoints

[EPIC-016](roadmap/README.md#epic-016-agent-communication-channels-and-shared-content-storage) delivers agent communication channels and shared SQLite/Vault content storage. Its lasting design and delivery boundaries belong to the canonical owners below. TASK-105 accepted [ADR-0030](architecture-decision-records/README.md#adr-0030-agent-communication-channels-and-shared-content-storage-in-m9) and adopted the normative M9 requirements: SHR-001 to SHR-014 and CHN-001 to CHN-011 in [the required specification](specs/required-specification.md#21-agent-communication-channels-and-shared-content-storage-milestone-m9), with their interfaces in [section 38](specs/interfaces-and-operations.md#38-shared-content-and-agent-communication-channels-milestone-m9). TASK-111 adopted SHR-015 and CHN-012 and amended CHN-006, CHN-007, CHN-010 and CLI-020 under EPIC-017. Every EPIC-016 Requirements cell and traceability row is populated; the [shared-content qualification map](implementation-tips/m9-shared-content-qualification.md), [Channel qualification map](implementation-tips/m9-channels-qualification.md), [independent consumer observations](implementation-tips/use-sorage-acceptance.md#m9-independent-observations-2026-10-20), [EPIC-017 skill re-observations](implementation-tips/use-sorage-acceptance.md#epic-017-independent-observations-2026-10-23), and [upgrade and rollback procedure](ops/README.md#m9-shared-content-upgrade-and-rollback) retain the implementation guidance and its qualification limits. The roadmap alone records delivery status.

The TASK-105 adoption was design only; implementation and qualification belong to its subsequent owning Tasks, and the same holds for TASK-111's EPIC-017 adoption. M9 ships with M8 and EPIC-017 in the one shared v0.1.3 release Master allocated on 2026-10-21 under [ADR-0033](architecture-decision-records/README.md#adr-0033-channel-adoption-hardening-and-the-shared-v013-release), whose publication is separately authorized. The checker's dynamic requirement parsing recognizes the SHR and CHN identifiers without further checker changes, and dependency, requirement-coverage and reverse-index guards keep operating unchanged.

[EPIC-017](roadmap/README.md#epic-017-channel-adoption-hardening-and-v013-release-readiness) registers release-blocking Channel adoption corrections and the readiness of a shared v0.1.3 release, motivated by Aquarium's 2026-10-20 Channel adoption request. Its lasting design and delivery boundaries belong to the canonical owners: [ADR-0033](architecture-decision-records/README.md#adr-0033-channel-adoption-hardening-and-the-shared-v013-release), the [EPIC-017 public contract classification](specs/interfaces-and-operations.md#3810-epic-017-public-contract-classification), the Task contract records of [the EPIC-017 roadmap section](roadmap/README.md#epic-017-channel-adoption-hardening-and-v013-release-readiness), [shared-content and candidate qualification](implementation-tips/m9-shared-content-qualification.md), [Channel concurrency qualification](implementation-tips/m9-channel-concurrency-qualification.md), the [EPIC-017 independent observations](implementation-tips/use-sorage-acceptance.md#epic-017-independent-observations-2026-10-23), and [upgrade and rollback operations](ops/README.md#m9-shared-content-upgrade-and-rollback). The roadmap's post-commit defect policy appended TASK-120 on 2026-10-23 from the Epic Evaluator's F-1 ruling on TASK-116's isolated v0.1.2-to-candidate upgrade drill; it corrects the M9 post-upgrade procedure order and the interface's Vault policy-check precision with no behavior, output or migration change. TASK-111 accepted [ADR-0033](architecture-decision-records/README.md#adr-0033-channel-adoption-hardening-and-the-shared-v013-release) on 2026-10-21 and adopted its contracts into the canonical owners above, including the new SHR-015 and CHN-012 rows, the [EPIC-017 public contract classification](specs/interfaces-and-operations.md#3810-epic-017-public-contract-classification), and the shared v0.1.3 allocation; the roadmap alone records delivery status.

[EPIC-018](roadmap/README.md#epic-018-mcp-access-zero-write-reads-and-channel-rebuild) registers release-blocking work from Master's 2026-10-23 direction, which has two parts:

- Agents send and read Handoffs, Project Memos and Channel messages from any environment, including a fully read-only sandbox, through a `sorage mcp` adapter and read commands that write nothing.
- The Channel surface is rebuilt before the shared v0.1.3 release.

Its canonical outcomes belong to the specification and qualification owners below. TASK-121 accepted [ADR-0034](architecture-decision-records/README.md#adr-0034-sorage-mcp-adapter-zero-write-reads-and-the-channel-rebuild) on 2026-10-24 after recording both feasibility probes, added the dated ADR-0007, ADR-0030 and ADR-0033 amendments, and adopted the contracts into their canonical owners: RDR-001 to RDR-005 and MCP-001 to MCP-006 in [the required specification](specs/required-specification.md#22-mcp-access-and-zero-write-reads-milestone-m9) beside the rewritten CHN-001 to CHN-014, the rebuilt [interface section 38](specs/interfaces-and-operations.md#38-shared-content-and-agent-communication-channels-milestone-m9) with its 38.11 classification and catalogue target, the new [interface section 39](specs/interfaces-and-operations.md#39-mcp-adapter-milestone-m9), the replaced [security-reliability section 17](specs/security-reliability.md#17-m9-messaging-trust-boundary-and-writable-storage), the rewritten AJ-28 and AJ-29 with the new AJ-30, and the extended M9 release-gate rows. The [MCP-first skill qualification guidance](implementation-tips/use-sorage-acceptance.md#mcp-first-skill-qualification) separates copied-resource integrity from actual independent walkthrough evidence and its actor-specific limits. The [assembled MCP and rebuilt Channel qualification map](implementation-tips/mcp-and-channel-qualification.md) records the current journey coverage, native old-binary upgrade/restore/rollback, read-only Codex observations, package binding and limits. The roadmap alone records delivery status.

## Handoff processing design entrypoints

[EPIC-019](roadmap/README.md#epic-019-handoff-processing-status-and-recipient-comment) registers Master's 2026-10-27 direction for per-Revision reading and actual processing status, with one sender document and at most one recipient comment. General explanation and explicit change requests share that comment slot; the latest text remains after resolution and completion, and document acceptance remains separate from work completion. [Accepted ADR-0035](architecture-decision-records/README.md#adr-0035-handoff-processing-status-and-recipient-comment) records the material change and alternatives, and the [qualification map](implementation-tips/handoff-reporting-qualification.md) records the implemented flows, reproducible checks and qualification limits. Canonical specifications own the agreed behavior; the roadmap owns Task relationships and lifecycle.

TASK-128 adopts HPR-001 to HPR-016 and the earlier-rule amendments under [governance section 17](governance/README.md#17-handoff-processing-registration-boundary), with exact contracts in [interface section 40](specs/interfaces-and-operations.md#40-handoff-processing-and-recipient-comment-milestone-m9), architecture section 28, security-reliability section 18 and AJ-31 to AJ-33. Master selected M9/shared v0.1.3, extending the existing gate through EPIC-019. The accepted contract appends schema 12/format 4, preserves legacy unknown evidence and successful receipt replay, and classifies mandatory fresh-writer observations as breaking inputs. Adoption changes no product implementation, installed skill or runtime data; the roadmap alone records lifecycle and readiness.

The [Handoff reporting qualification map](implementation-tips/handoff-reporting-qualification.md) describes core/CLI delivery settlement, daemon-served Web reporting and conflicts, and assembled CLI/MCP/HTTP/Web/skill evidence, native schema-7/schema-11 upgrade to schema 12, format-4/legacy restore and matched-binary rollback with explicit reuse and platform limits. It is implementation guidance rather than a second delivery-status record.

## Pre-release simplification entrypoints

[EPIC-020](roadmap/README.md#epic-020-pre-release-simplification) covers the 2026-10-28 pre-v0.1.3 simplification. [Accepted ADR-0036](architecture-decision-records/README.md#adr-0036-pre-release-simplification-and-proportionate-verification) records the design and alternatives; lasting outcomes belong to [verification and review policy](governance/README.md#181-proportionate-verification-and-review), the [repository layout](architecture/README.md#15-repository-layout), [command composition](architecture/README.md#16-core-application-ports), [test entrypoints](specs/testing-and-acceptance.md#1-tooling) and [writer observations and replay](specs/interfaces-and-operations.md#403-caller-observation-replay-and-input-validation). The dated ADR-0033 amendment includes the cleanup in shared M9/v0.1.3 without changing a runtime contract.

The unused Web package and obsolete literal transaction scanner are removed without changing the daemon-served assets, real dependency guards or synchronous transaction guarantees. Handoff factories share one owned or borrowed operational connection while preserving read-only admission and caller lifetimes. Standalone integration and ordinary compiled E2E build their current executable; release qualification packages the candidate separately. The full gate packages once and reuses that signed candidate across integration, contract, ordinary E2E and AJ-16 without an intervening build. The canonical owners above define current behavior; installation and publication remain separately authorized, and the roadmap alone records lifecycle and eligibility.

## Exchange contract entrypoints

[EPIC-021](roadmap/README.md#epic-021-exchange-peer-collaboration-between-projects) adopts Master's 2026-11-19 direction for Exchange: durable peer collaboration between registered Projects with directed requests, versioned results, requester acceptance, unanimous completion, pause and resumption, and cleanup of disposable evidence. [ADR-0037](architecture-decision-records/README.md#adr-0037-exchange-as-a-separate-peer-collaboration-domain-in-m10) records the adopted design, [pre-adoption qualification](implementation-tips/exchange-qualification.md) and compatibility decisions. The [Exchange requirements](specs/required-specification.md#24-exchange-peer-collaboration-milestone-m10), [interfaces](specs/interfaces-and-operations.md#41-exchange-peer-collaboration-milestone-m10) and [Gate M10](specs/testing-and-acceptance.md#911-gate-m10-exchange-peer-collaboration-end-of-epic-021) hold the lasting contract and acceptance scope.

The [TASK-139 adoption](governance/README.md#task-139-adoption-2026-11-20) defines EXC-001 to EXC-022, [interface section 41](specs/interfaces-and-operations.md#41-exchange-peer-collaboration-milestone-m10), and [Gate M10](specs/testing-and-acceptance.md#911-gate-m10-exchange-peer-collaboration-end-of-epic-021) with AJ-34 through AJ-37 for intended v0.1.5. This adoption does not implement the product or distribute either skill. The roadmap records lifecycle and eligibility.

## M11 architecture hardening and modernization entrypoints

[EPIC-022](roadmap/README.md#epic-022-m11-non-breaking-defect-fixes-hot-path-performance-and-v17-indexes), [EPIC-023](roadmap/README.md#epic-023-m11-golden-preserving-internal-architecture-cleanup) and [EPIC-024](roadmap/README.md#epic-024-m11-targeted-contract-modernizations-and-qualification) deliver Master's 2026-11-22 architecture hardening and refactoring program in milestone M11 for intended `v0.1.6`. [TASK-147 adoption](governance/README.md#task-147-adoption-2026-11-22) accepts [ADR-0038](architecture-decision-records/README.md#adr-0038-m11-non-breaking-hardening-v17-index-migration-and-internal-architecture-cleanup), records pre-work baselines in [M11 qualification](implementation-tips/m11-qualification.md), adopts `HND-027`, [interface section 42](specs/interfaces-and-operations.md#42-m11-hardening-schema-v17-and-contract-classification) and [Gate M11](specs/testing-and-acceptance.md#912-gate-m11-architecture-hardening-and-modernization-end-of-epic-022-epic-023-and-epic-024), and populates `EPIC-022` and `EPIC-023` citations and traceability. `TASK-161` adopts [accepted ADR-0039](architecture-decision-records/README.md#adr-0039-daemon-http-idempotency-unification-onto-core-sqlite-receipts) for HTTP replay. `TASK-162` adopts [accepted ADR-0040](architecture-decision-records/README.md#adr-0040-separated-web-ui-assets-with-minimal-build-time-embedding) for Web asset extraction. The [M11 operations guide](ops/README.md#m11-schema-v17-upgrade-and-rollback) explains upgrade and rollback. The roadmap alone records lifecycle and eligibility.

[EPIC-025](roadmap/README.md#epic-025-m11-release-hardening-and-regression-coverage) adds seven follow-ups to the `v0.1.6` scope. `TASK-168` adopts [accepted ADR-0041](architecture-decision-records/README.md#adr-0041-m11-release-hardening-and-regression-coverage) and settles the three design boundaries in [interface section 42.6](specs/interfaces-and-operations.md#426-m11-adr-0041-public-contract-classification-and-design-boundaries); [M11 qualification §8](implementation-tips/m11-qualification.md#8-combined-epic-025-v016-release-hardening-qualification-task-175), [M11 operations](ops/README.md#web-and-daemon-cli-json-cutover-and-legacy-root-binding-recovery-adr-0041), and [Closed findings](deferred-feedback/README.md#closed-findings) record the delivered outcomes and combined candidate qualification.

## Aquarium cockpit entrypoints

Master's 2026-11-29 Aquarium cockpit decisions make Gul the single human frontend of the Aquarium tools and register Sorage's part of that plan. [TASK-176](roadmap/README.md#task-176-api-token-gate-for-path-based-revise-imports) is a standalone correction that restored API-004 on the revise route. [EPIC-026](roadmap/README.md#epic-026-aquarium-service-profile-and-gul-client-contract) adds the service profile and Gul client contract in milestone M12 under [accepted ADR-0042](architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) (adopted by `TASK-177` with `SVC-001` through `SVC-014`, [interface section 43](specs/interfaces-and-operations.md#43-aquarium-service-profile-and-gul-client-contract-milestone-m12), [Gate M12](specs/testing-and-acceptance.md#913-gate-m12-aquarium-service-profile-and-gul-client-contract-end-of-epic-026), and `AJ-38`). [EPIC-027](roadmap/README.md#epic-027-web-ui-retirement) retires the bundled Web UI in milestone M13 under [accepted ADR-0043](architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) (adopted by `TASK-184` after recording Gul Handoff and Memo parity evidence, with `RET-001` through `RET-008`, [interface section 45](specs/interfaces-and-operations.md#45-web-ui-retirement-and-service-profile-client-obligations-milestone-m13), and [Gate M13](specs/testing-and-acceptance.md#915-gate-m13-web-ui-retirement-end-of-epic-027)). [EPIC-028](roadmap/README.md#epic-028-aquarium-correlation-references) adds bounded Aquarium correlation references in milestone M14 under [accepted ADR-0044](architecture-decision-records/README.md#adr-0044-aquarium-correlation-references-in-m14) (adopted by `TASK-189` under Master D56 with `CTX-001` through `CTX-010`, [interface section 44](specs/interfaces-and-operations.md#44-aquarium-correlation-references-milestone-m14), [Gate M14](specs/testing-and-acceptance.md#914-gate-m14-aquarium-correlation-references-end-of-epic-028), and `AJ-39`). The temporary Aquarium cockpit dossier (`docs/todo/aquarium-cockpit-dossier.md`) was retired at `EPIC-027` closeout after all lasting outcomes moved to their canonical owners, and [governance section 21](governance/README.md#21-aquarium-cockpit-registration-boundary) records the registration, `TASK-177`, `TASK-189`, and `TASK-184` adoption boundaries. All three Aquarium cockpit Epics now have completed canonical specifications and accepted decisions; the roadmap alone records lifecycle and eligibility.

## M15 skill-split registration entrypoint

Master's 2026-12-27 registration adds [EPIC-029](roadmap/README.md#epic-029-shipped-skill-split-and-use-sorage-diet) (`TASK-194` through `TASK-197`) in milestone `M15` under [accepted ADR-0045](architecture-decision-records/README.md#adr-0045-five-skill-role-isolated-taxonomy-schema-duplication-retirement-and-architect-project-collaboration) (adopted by `TASK-194` with `CHN-015`, five-skill `GEN-011`/`GEN-016`/`GEN-020` scope, `CHN-010` and `HPR-015` amendments, and [Gate M15](specs/testing-and-acceptance.md#916-gate-m15-shipped-skill-split-and-use-sorage-diet-epic-029-scope)), the retired M15 execution dossier (`docs/todo/skill-split-and-size-cap-dossier.md`), and [governance section 22](governance/README.md#22-m15-skill-split-registration-boundary). The roadmap alone records lifecycle and eligibility.

## M15 size-cap abolition and `16 KiB` routing registration entrypoint

Master's 2026-12-27 registration adds [EPIC-030](roadmap/README.md#epic-030-closed-size-cap-abolition-and-16-kib-inline-write-routing) (`TASK-198` through `TASK-201`) in milestone `M15` under [accepted ADR-0046](architecture-decision-records/README.md#adr-0046-closed-seven-cap-abolition-16-kib-inline-write-routing-sqlite-schema-19-and-backup-format-7-in-m15) (adopted by `TASK-198` with [interface section 46](specs/interfaces-and-operations.md#46-closed-size-cap-abolition-16-kib-routing-schema-19-and-format-7-milestone-m15), 23 requirement amendments, [Gate M15 EPIC-030 extension](specs/testing-and-acceptance.md#size-cap-abolition-and-16-kib-routing-extension-under-epic-030), and Source of Truth `0.18.0`), the retired `EPIC-030` execution dossier (`docs/todo/skill-split-and-size-cap-dossier.md`), and [governance section 23](governance/README.md#23-m15-size-cap-abolition-and-16-kib-routing-registration-boundary). The roadmap alone records lifecycle and eligibility.

## Source of Truth precedence

When documents conflict, apply this order:

1. [specs/required-specification.md](specs/required-specification.md)
2. Accepted decisions in [architecture-decision-records/README.md](architecture-decision-records/README.md)
3. [architecture/README.md](architecture/README.md)
4. [specs/interfaces-and-operations.md](specs/interfaces-and-operations.md)
5. [specs/security-reliability.md](specs/security-reliability.md)
6. [specs/project-memos.md](specs/project-memos.md), for the detailed Memo domain and its explicit M7 extensions
7. [specs/testing-and-acceptance.md](specs/testing-and-acceptance.md)
8. [specs/traceability.md](specs/traceability.md)
9. [roadmap/README.md](roadmap/README.md)
10. [implementation-tips/README.md](implementation-tips/README.md)
11. Examples and schemas under [specs/examples/](specs/examples/) and [specs/schemas/](specs/schemas/)

The product charter and future-work catalog provide context but cannot settle a conflict. An implementation cannot silently override a higher-authority document.

The Memo contract owns its detailed lifecycle, CLI/HTTP data, Web pending-attempt gate, and format-2 Memo shard/digest rules. Higher-ranked documents retain common authentication, security, envelopes, and transaction safety and explicitly distinguish Memo extensions from legacy Handoff and format-1 behavior. A Memo-specific document does not implicitly weaken a shared rule. Keep this order aligned with governance and root agent guidance.

## Roadmap identity and dossier lifecycle

The roadmap namespace is `docs/roadmap/README.md`. Epic IDs use `EPIC-NNN`, while Task IDs follow one global, increasing `TASK-NNN` sequence. Once committed, an identifier cannot change or be reused.

Only the roadmap records lifecycle state. The dossier for a registered or adopted Epic that has not closed lives under `todo/`, appears under the registered or adopted dossier heading of the TODO index, and is linked from the Epic through `Detailed SOT`. When the Epic closes, move lasting information to its canonical owner, remove the dossier and its index entry, and replace `Detailed SOT` with repository-relative `Canonical Outcomes` links.

## Verification

Use the [project toolchain guide](implementation-tips/toolchains.md) for exact runtime selection, setup, commands and explicit upgrades.

Run focused checks for the changed boundary before review under [governance section 18.1](governance/README.md#181-proportionate-verification-and-review). Reuse evidence only while its inputs remain applicable. The commands below include the complete gate, which is required on the final integrated candidate; TASK-138 owns it for EPIC-020. TASK-135 uses its bounded documentation-only gate:

```sh
bun run check:sot
git diff --check
```

For the final integrated implementation candidate, also run:

```sh
make test
```

`scripts/sot-check.ts` checks prose wrapping, relative-link target paths, roadmap identifiers, dependency order, requirement citations/milestones and the traceability reverse index, and reports unsupported milestone values in Task, requirement and reverse-index rows. It checks neither heading fragments nor configuration-schema/example compatibility nor CLI/API agreement with the error table; those need their applicable contract tests and semantic review. The Aquarium documentation inspector checks structure during setup and does not replace those checks.
