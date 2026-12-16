# Aquarium Cockpit Dossier

This dossier holds the approved scope and execution guidance for [TASK-176](../roadmap/README.md#task-176-api-token-gate-for-path-based-revise-imports), [EPIC-026](../roadmap/README.md#epic-026-aquarium-service-profile-and-gul-client-contract), [EPIC-027](../roadmap/README.md#epic-027-web-ui-retirement) and [EPIC-028](../roadmap/README.md#epic-028-aquarium-correlation-references). The [roadmap](../roadmap/README.md) owns lifecycle and dependencies. [Accepted ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) (adopted by `TASK-177` on 2026-12-16), [proposed ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and [proposed ADR-0044](../architecture-decision-records/README.md#adr-0044-aquarium-correlation-references-in-m14) record the designs. For `EPIC-026`, the accepted canonical owners ([required-specification section 25](../specs/required-specification.md#25-aquarium-service-profile-and-gul-client-contract-milestone-m12) and [interface section 43](../specs/interfaces-and-operations.md#43-aquarium-service-profile-and-gul-client-contract-milestone-m12)) now govern implementation; nothing here overrides current specifications or accepted decisions for `EPIC-027` and `EPIC-028` while their adoptions remain pending. Retire each part of this dossier when its Epic closes, after moving lasting guidance to the canonical owners.

## Origin of the scope

The scope comes from Master's Aquarium cockpit decisions of 2026-11-28 and 2026-11-29. They are recorded, with their D numbers, in Appendix A of the shared specification: the Gul repository (`irootkernel/gul`), `docs/aquarium-interfaces/README.md`, "Aquarium interface set v1", commit `a53dd0f35e14e687559f7a7f0cc8e32e719ea712`. Section 10 of that document carries Sorage's first-release remote scope. The Gul coordinator relayed the Sorage-specific scope on 2026-11-29 with authority for plan registration only: no implementation, release, push or installation.

That document is the normative text of the shared interfaces. It is an external contract that Sorage implements for a declared client. It is never a source or runtime dependency, and Sorage stays buildable, testable and releasable without Gul. A later revision of it changes Sorage only through this repository's own material change process.

## Direction in brief

Gul becomes the single human frontend of the Aquarium tools. It authenticates the user, routes user actions to the tool that owns them and aggregates read-only observations. Each tool keeps its data, domain rules, background maintenance and domain authorization. Gul reaches a tool as a same-user local peer and routes only operations that the tool declares and the approved scope allows. It never manages a tool's processes: it never spawns, signals, kills or supervises them and uses no LaunchAgent, and it shows a missing, stopped or incompatible tool as unavailable. Forwarding an approved administrative request that a running tool carries out through its own API is not process management.

## Decisions that shape this plan

| Decision | Effect on Sorage |
|---|---|
| D6, shared specification | Cite the document above by repository, path, version and commit. |
| D7, native envelopes | `/api/v1` keeps its envelope. The describe document declares it and Gul maps it. |
| D8, errors | A static per-code table of HTTP status, action class and retryability in the manifest. Gul never forwards `message`, `details` or `recovery` remotely. |
| D9, client-context headers | Advisory. Sorage validates and records them in the daemon structured log for audit (suppressed on zero-write covered reads to preserve `RDR-001`). Absent headers mean a local caller. Gul alone enforces origin and step-up. Sorage refuses before effect (`422 CONFIG_INVALID`) both D9 contradictions (`Aquarium-Passive-Read` on `read_with_effect` or non-`GET`/`HEAD`, and `Aquarium-Actor` contradicting the explicit actor) and malformed, oversized, non-ASCII, duplicate, or unpaired I2 headers (`SVC-010`, [interface §43.8](../specs/interfaces-and-operations.md#438-advisory-i2-client-context-header-intake-and-refusal-policy)). |
| D10 and D25, reference merge | Explicit references first, then ambient, de-duplicated with the first occurrence kept. A malformed explicit reference, or more than 16 explicit references, fails before any effect. An unparseable `AQUARIUM_CONTEXT`, or one whose `v` is not `1`, is ignored as a whole. Each invalid ambient reference and each ambient reference beyond the sixteenth slot is dropped individually. Every ambient case reports exactly one diagnostic and the command proceeds. Bounds are 16 references per record, 256 bytes per reference and 4,096 bytes for the serialized variable. |
| D11, references and identity | References never enter an idempotency key, a deduplication digest, a content or source identity digest, or a model prompt. On replay the first recorded value wins. |
| D12, project reference | `aq:git:repo:<sha256>` over the canonical absolute path of the Git common directory, optional `aq:git:worktree:<sha256>` over the canonical worktree root. Raw paths are never references. |
| D13, ambient context | Only short-lived CLI invocations read `AQUARIUM_CONTEXT`. MCP servers and daemons never do, and a server that spawns CLI children strips it. MCP-started work carries references only through explicit inputs. |
| D14, instances | Gul registers one Sorage instance, by explicit socket and pinned identity. |
| D15, UI retirement | The additive service profile comes first. Retirement is a separate later Epic gated on Gul parity. |
| D16, remote scope | Sorage exposes the remote set it proposed. Destructive operations need Gul step-up. The approved set is fixed by decision: a manifest entry describes it and never widens it. |
| D17, registration form | Epics are registered as Planned with their gate named. Proposed decisions are recorded at registration because this repository's precedent does so. |
| D33, tool-performed administration | Gul may forward a user-confirmed, stepped-up, Mac-local `admin_config` request that Sorage carries out through its own API, including runtime reload and restart. Gul never starts, signals or supervises the daemon, and a stopped daemon stays unavailable. |

## Approved answers

1. **Retirement timing.** Retire the Web UI in a separate Epic after Gul ships Handoffs and Memos.
2. **Transport and credential.** A Unix socket confined by path permissions, no bearer token, connections treated as the `client` context. Add a peer-credential check only if the probe proves it. The fallback is loopback with a dedicated owner-only client token. Reusing the Installation API token is rejected.
3. **Envelope.** Keep `/api/v1` with a declared native envelope and a manifest error table.
4. **Remote set.** See the table below. Comment, processing and review writes are not remote.
5. **Provenance.** `asUser=true` plus the client-context headers in the daemon's structured log. No stored "via Gul" marker.
6. **Passive preview.** None. The Artifact body is `read_with_effect` only.
7. **Daemon stopped.** Sorage is unavailable to Gul. No CLI JSON fallback contract.
8. **Revise defect.** A standalone correction, `TASK-176`.
9. **Channels and Exchange.** Channel reads only.
10. **Correlation references.** A later Epic.
11. **Release allocation.** `TASK-176` and EPIC-026 for v0.1.7, EPIC-027 for v0.2.0, EPIC-028 unallocated.

### Approved operation classes

| Class | Operations |
|---|---|
| `read`, remote | Handoff list, detail, Artifact metadata, comment, Review Note and events; Memo list and detail; Project list and detail; configuration, runtime status, diagnostics, backup status and Vault status; the Channel reads; health, readiness and version. |
| `read_with_effect`, remote | Artifact content, with the effects `first-fetch` and `read-receipt`. |
| `action`, remote | Accept, decline, pin, unpin, archive, unarchive, deletion request, and Memo create, update, done, dismiss and reopen. |
| `destructive`, remote with Gul step-up | Deletion approval, deletion rejection and Review Note removal. |
| `admin_config`, Mac-local with Gul step-up, never remote | Configuration change, backup enable, disable and push toggles, runtime reload and restart. |
| `local_only`, never routed | `import-path`, the JSON `path` revise shape, Artifact reveal, Vault move, token rotation, Project creation and binding, and restore, which has no route. |
| Not remote | Comment set, processing start and complete, Review Note set and withdraw. |

`TASK-177` assigns a class to every remaining operation and request shape, including upload, multipart and no-change revise, sender withdraw, backup run and verify, Vault verify and the other Project mutations. An operation outside the approved rows is not remote until a later decision says so. Marking an entry `remote` in the manifest is not that decision: the manifest may be narrower than the approved set and never wider, and `TASK-179` checks the generated manifest against the adopted set.

Runtime reload and restart are requests to a running daemon, which re-reads its configuration or performs its own controlled restart (interface section 5). Under D33 Gul may forward them only as a user-confirmed, stepped-up request on the Mac. They give Gul no way to start a stopped daemon, and Gul never uses them to repair availability.

## Verified baseline

These facts were checked against source at revision `244d347d` on 2026-11-29 by reading, without running a daemon. Recheck them before relying on them.

- The daemon is a `node:http` server under the pinned Bun and listens on loopback only (`apps/daemon/src/server.ts`, `apps/daemon/src/runtime.ts`). No peer-credential call exists in the repository.
- Authentication knows two kinds, `api-token` and `session` (`apps/daemon/src/auth.ts`). They differ on token rotation and on the one route marked `cliTokenOnly`, `import-path` (`apps/daemon/src/routes/handoff-mutation-routes.ts`).
- The shipped CLI calls the daemon only for health and configuration, so the bundled Web UI is the only consumer of the domain routes. Their contract is golden-tested under `apps/daemon/test/contract/`; no OpenAPI document exists.
- Domain routes require an explicit actor, `as=<project-slug>` or `asUser=true` (`apps/daemon/src/routes/context.ts`).
- The Artifact content route admits the first fetch before streaming and settles current-Revision reading after delivery, for the recipient Project and for the User (`apps/daemon/src/routes/handoff-read-routes.ts`, `packages/core/src/handoff/handoff-read.ts`). A sender read and an unsatisfiable range record nothing.
- The content route already sends an attachment disposition for everything except `.md` and `.txt`, which are inline `text/plain`, and supports `ETag` and ranges.
- The revise route tells its three request shapes apart by content type and then by body fields: multipart is the upload, a JSON body with a string `path` is the path import, and a JSON body with `noChange: true` is the no-change resolution. Nothing refuses a JSON body that carries both fields or neither (`apps/daemon/src/routes/handoff-mutation-routes.ts`).
- Keyed receipts exist for send, upload, revise, deletion approval, backup run and the Memo mutations only (interface section 17.3). Accept, decline, comment, processing, review and retention writes are guarded by observed versions and have no receipt.
- The error body carries `code`, `message`, `details` and `recovery`; the last three can echo input and local paths. Exit class 75 mixes states a later identical call may clear with conflicts that must not be retried unchanged, so retryability needs a per-code decision.
- Channels and Exchange have no HTTP route; CHN-010 forbids Channel routes. The daemon has no server-sent events. The Handoff list accepts inclusive `updatedSince`; Memos page by creation time.
- The Sorage MCP server runs a CLI child per call, so a child would inherit an ambient variable from a long-lived server unless it is stripped.
- The browser application is `apps/daemon/src/web`, built by `scripts/build-web-assets.ts` into `apps/daemon/src/web-assets.generated.ts`. The Web E2E suites and the journeys AJ-12, AJ-18 and AJ-21 exercise it.

## Task execution

Run product verification with the managed toolchain and isolated temporary `SORAGE_HOME` installations. Complete each design-adoption Task before changing product code in its Epic. At each implementation checkpoint retain the exact candidate, focused command results, failure-path evidence and independent review under [governance section 18.1](../governance/README.md#181-proportionate-verification-and-review).

### TASK-176 — Gate path-based revise imports to the API token

`POST /api/v1/handoffs/{handoffId}/revise` accepts three request shapes. The route as a whole cannot be API-token-only, because browser sessions use the multipart and no-change shapes. The JSON shape that names a local `path` is a path-based import and falls under API-004, but nothing restricts it to the API token, and it forwards a caller-supplied `allowExternalSource`. Refuse that shape for every other caller before the source is read, with the refusal `import-path` already returns. Add the missing regression: a session-token JSON `path` revise, with and without the override, leaves the Handoff unchanged. Keep the API-token path, external-source and replay behavior, and the session multipart and no-change behavior. State the per-shape rule in interface section 18.5. This Task is independent of the Epics and needs its own authorization to start.

### EPIC-026 — Service profile and Gul client contract

- **TASK-177, probes and adoption.** Probe three things on the pinned runtime and macOS and record the commands and results: listening on a Unix socket through `node:http`; refusal of a connection by another user through an owner-only directory and socket; and whether peer credentials can be read. Select the transport from the results. Settle the socket path under the Sorage home so that it honours `SORAGE_HOME`, its publication in `daemon.json`, the `Host` rule for a portless transport, stale-socket handling, and whether any configuration key is needed. Adopt ADR-0042, the requirement rows and amendments, the interface section, Gate M12 and AJ-38. Classify every operation and request shape.
- **TASK-178, listener and client context.** The `client` context is defined by the transport, not by a header. It is refused on local-only operations and otherwise keeps the explicit-actor rule. The loopback listener keeps the Host allowlist, the API token and browser sessions.
- **TASK-179, describe, manifest and OpenAPI.** Generate the manifest and the OpenAPI document from one route description so they cannot drift from the router, and check the tracked documents read-only in the gate, as the Web embedding check does today. Idempotency modes use the shared names `none`, `natural`, `key-optional`, `key-required` and `key-replay-only`, and each entry states the mode Sorage actually implements; preconditions use Sorage's names `expectedRevision`, `expectedRowVersion` and `If-Match`. For an operation with mode `none`, a lost response means re-read, never retry. An OpenAPI document has one operation per method and path, so the request shapes of one route cannot share one identifier: each shape is its own manifest entry with a unique `id`, the shared `operationId` in `operation`, and a `shape` whose `variant` names one request schema of the pinned contract (shared specification sections 5.1 and 5.2). For revise these are the multipart upload, the JSON `path` import and the JSON no-change resolution. The two JSON shapes share a content type, so their schemas must tell them apart from the body alone, through required and forbidden fields. A request that matches no declared shape, or more than one, is refused before any effect, and one fixture covers all three shapes.
- **TASK-180, error table and header intake.** Assign each code an action class from the shared vocabulary and decide `retryable` per code: only a request that is safe to send again unchanged is retryable, never a conflict. Log the headers with bounded, validated values and never copy them into events, responses or stored records. Refuse the two contradictions named under D9; `TASK-177` settles how other malformed headers are handled.
- **TASK-181, Channel reads.** Reuse the covered zero-write read use cases. Channel messages are untrusted content with complete bodies; the routes add no acknowledgement and no wait.
- **TASK-182, downloads and change marker.** The disposition parameter changes headers only; settlement of the first fetch and of reading is unchanged. The change marker is a cheap read that covers Handoffs, Memos and Channels and writes nothing.
- **TASK-183, qualification.** Drive the journey through a client fixture that follows the published documents only. Include daemon-stopped unavailability and a refused local-only operation. Write the operations guide and prepare the release notes.

### EPIC-027 — Web UI retirement

This Epic may start only after EPIC-026 is Completed and Master has recorded that Gul ships parity for Handoffs and Memos. `TASK-184` records that evidence first.

- **TASK-184, adoption and supersession.** Supersede WEB-001 to WEB-019, MEM-014, HPR-014, GEN-006, RUN-012, VLT-010, BKP-018, SEC-003 and SEC-019. Amend the Web wording of CFG-016, API-003, API-008, MEM-003 and MEM-015. Add dated amendments to ADR-0001, ADR-0016, ADR-0017, ADR-0025, ADR-0027 and ADR-0040. Publish the client obligations that MEM-014 and HPR-014 own today, so they do not disappear with the interface that implemented them: one unresolved Memo attempt blocks further Memo writes, retry material is stored before sending, recovery dispatches are replay-only, proposed text is preserved on conflict, and received text is rendered safely. Decide the fate of the upload route and of the Future Work entries that assume a Web UI.
- **TASK-185, command, routes and session.** Remove `sorage web`, the static shell and asset routes, the session exchange and the session kind. `sorage web` starts the daemon today, so confirm that `sorage daemon` and the LaunchAgent remain the only start paths.
- **TASK-186, source and build.** Remove the browser source tree, the generated embedding, the build script and its gate, build and package steps.
- **TASK-187, journeys.** Re-home AJ-12, AJ-18, AJ-21 and the Web E2E suites to HTTP-level journeys and record a coverage map for every retired browser assertion.
- **TASK-188, qualification.** Qualify the v0.2.0 candidate, including an upgrade with a running LaunchAgent, and deliver the breaking release notes and the README, operations and skill guidance.

### EPIC-028 — Correlation references

- **TASK-189, adoption.** Adopt ADR-0044 and the rules of decisions D10 through D13. Settle the native kinds, which CLI commands and MCP tools accept references, where the single ambient diagnostic appears in human and JSON output, the storage shape, the backup format and the rollback procedure. Decide whether Sorage computes the project reference for its records; if it does, the first implementing Task verifies the shared computation on a case-insensitive volume and through a symlinked parent.
- **TASK-190, storage.** Schema 18 and the new backup format, with every earlier restore reader preserved and the receipt, digest and identity inputs unchanged.
- **TASK-191, DTO and CLI.** `context_refs` in reads, a repeatable `--context-ref`, and the ambient variable read only by short-lived CLI invocations.
- **TASK-192, MCP and daemon.** Explicit inputs on the record-creating MCP tools, context intake on `client` requests, and removal of the ambient variable from every CLI child the MCP server spawns.
- **TASK-193, qualification.** Upgrade, restore and rollback drills and the operations and skill guidance.

## Review items for first Tasks

An independent review of the registered plans and the shared specification ran on 2026-11-29, and Master decided (D31) to apply it by amending each registration. The corrections that could be made at registration are already in this dossier, the roadmap and the proposed decisions. The rows below are real gaps that the owning Task settles before it closes its design; each cites the review finding by ID. Unless a row is marked closed, nothing in it is decided yet, and a row with an open Master question waits for Master's answer.

| Review ID | Item | Owning Task | Open Master question |
|---|---|---|---|
| R2-10, R3-03 | Settled for `TASK-177` (`ADR-0042`, [interface §43.3](../specs/interfaces-and-operations.md#433-complete-operation-and-request-shape-classification)): on 2026-12-16 Master decided Option A — Handoff compose and upload (`WEB-007`, `WEB-008`, `WEB-019`) do not move to Gul (`handoff.upload` and `handoff.revise.upload` are `local_only`, `remote: false`) and retire with the Web UI in `EPIC-027` under CLI/MCP/agent (`sorage send` / `handoff_send`). `TASK-184` retains the final parity record and upload-route retirement in `EPIC-027`. | Settled by `TASK-177`; `TASK-184` for `EPIC-027` retirement | Closed (Option A, 2026-12-16) |
| R3-09, R1-32 | Design settled by `TASK-177` (`ADR-0042`, [interface §43.5](../specs/interfaces-and-operations.md#435-field-sensitivity-classification-r3-09-r1-32)): complete per-field remote sensitivity table adopted covering nested Project `bindings[]`, `senderPathSnapshot`, `senderWorkspaceKey`, `currentArtifact.storageKey`, Channel `bodyPath`, `vault/status.path`, `configFile`/`yaml`, backup `failureMessage`, and native error bodies. | Design settled by `TASK-177`; published by `TASK-179` (extended by `TASK-181`/`TASK-182`) | None |
| R3-09 | References returned in `context_refs` can come from another tool and may carry a handle that must stay on the Mac. Classify returned foreign references by sensitivity instead of treating every identifier as safe. | `TASK-189` | None |
| R3-11 | Settled by `TASK-177` (`ADR-0042`, [interface §43.3](../specs/interfaces-and-operations.md#433-complete-operation-and-request-shape-classification)): `GET /api/v1/diagnostics` (`diagnostics.get`) is narrowed inside D16 to `class: "local_only"`, `remote: false`, `effects: ["active-probe"]`, keeping child-process/port-probe doctor execution out of polling, prefetch, and the UDS `client` transport while preserving loopback API-token and Web Diagnostics access until `EPIC-027`. | Closed (`TASK-177`) | None |
| R3-13, R1-10, R2-12 | Design settled by `TASK-177` (`ADR-0042`, [interface §43.1–§43.2](../specs/interfaces-and-operations.md#431-transport-feasibility-probes-and-selection-record)): Probes A–C on macOS `27.0.1` and pinned Bun `1.4.2` selected `uds` (`<SORAGE_HOME>/run/daemon.sock`, `peer_check: "path-permissions"`) with an explicit acceptance contract for both `uds` (including pre-`daemon.lock` `0700` `run/` validation and pre-existing `0755` refusal/recovery) and the recorded `loopback-credential` fallback branch (`state/client-token` issuance, `0600` storage, local acquisition, independent revocation, loopback `Host` checks, refusal of both `local_only` and `admin_config` operations, and API-token separation). | Design settled by `TASK-177`; implemented by `TASK-178`, qualified by `TASK-183` | None |
| R1-14, R2-20 | Design settled by `TASK-177` (`ADR-0042`, [interface §43.7](../specs/interfaces-and-operations.md#437-idempotency-wire-recipe-and-memo-client-recovery-obligations-r1-14-r2-20)): declared the `Idempotency-Mode: replay-only` wire recipe (omission executes; missing/expired receipt returns `409 MEMO_REPLAY_UNAVAILABLE` and stays unresolved) and published the Memo client recovery obligations (`MEM-014`/`HPR-014`) in the M12 service profile ahead of `EPIC-027`. | Design settled by `TASK-177`; published in manifest by `TASK-179` | None |
| R1-41 | Design settled by `TASK-177` ([interface §43.3](../specs/interfaces-and-operations.md#433-complete-operation-and-request-shape-classification)): named exact item array paths and continuation per paged list (`handoff.list` `data.handoffs`/`nextCursor`, `memo.list` `data.items`/`nextCursor`, `channel.list` `data.items`/`nextCursor`, `channel.messages` `data.items`/`after`), distinct from `updatedSince`, `GET /api/v1/changes`, existing unpaged `project.list` (bare array `data`), and bounded unpaged `handoff.events` (bare array `data`, max 50). | Design settled by `TASK-177`; published by `TASK-179` (`TASK-181`/`TASK-182`) | None |
| R1-19 | Design settled by `TASK-177` ([interface §43.4](../specs/interfaces-and-operations.md#434-describe-operation-manifest-openapi-31-and-digest-byte-rules-r1-19)): `describe.api[0].digest` pins exact committed single-file OpenAPI 3.1 JSON bytes (`sha256:<hex>`, carrying OpenAPI sensitivity extensions); `GET /aquarium/v1/operations` emits ONLY closed Interface Set v1 §5.1/§5.2 keys (no `digest` or `sensitivity` fields inside manifest JSON, preserving `R1-34`) and Gul pins the raw manifest response bytes externally via SHA-256. | Design settled by `TASK-177`; implemented by `TASK-179`/`TASK-180` | None |
| R1-28 | Context intake on `client` requests can arrive in the `Aquarium-Context` header or in an explicit request field. Settle which carrier Sorage accepts, their precedence, and whether header context is stored on the record or logged only. | `TASK-189`, implemented by `TASK-192` | None |
| R3-04 | The review questioned recording Proposed decisions at registration. The coordinator ruled that this repository's precedent allows it while they stay marked Proposed, so no change is made: ADR-0042, ADR-0043 and ADR-0044 settle nothing until `TASK-177`, `TASK-184` and `TASK-189` accept or revise them. | Closed | None |
