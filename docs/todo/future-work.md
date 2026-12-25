# Future Work

None of these items are part of the MVP unless promoted through the material change control in [../governance/README.md](../governance/README.md).

This document is non-normative context: it records what was deliberately excluded and why, and it never overrides a normative document or settles a conflict.

## Aquarium handler integration

A handler inside the Aquarium repository that wraps Sorage is out of scope and is not merely unbuilt: that shape was explicitly rejected in Aquarium, recorded in its commit `56c297e` as a rejected alternative, and building it would require changing a repository Sorage must not change (GEN-011).

Interoperability in the MVP ships instead as the `use-sorage` skill at `skills/use-sorage/SKILL.md` in this repository (ADR-0018).

Should that position ever change, the integration must call the public `sorage` CLI or the local API, preserve Sorage actor and concurrency rules, and return every generated Handoff UUID; it must never create a second database, state machine, or Artifact workflow.

## Podway artifact attachment automation

The Podway `ExternalReference` artifact slot is the named seam today, and a session records a Handoff UUID there by hand.

A later automation could attach the reference at `send` time and resolve its current review state when the Podway session is inspected, which requires an agreed reference format and a stable resolution command, and still no source dependency in either direction.

## Notifications

The MVP closes discovery with the `use-sorage` policy, `inbox --wait`, and the optional `handoff.inboxMarker` file, and nothing beyond those is in scope.

Possible later adapters:

- Local desktop notification
- Webhook
- Email
- Chat integration

Notifications derive from events and never become a source of truth.

## Browser-only administrative actions

**Disposition (M13, [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13), `TASK-184`):** Retired from Sorage and moved to Gul. Sorage retires its bundled Web UI in M13; destructive remote operations (`handoff.deletion_approve`, `handoff.deletion_reject`, `handoff.review_note.remove`) are governed by Gul's interactive step-up confirmation (D16) while the CLI retains `--as-user --confirm` (and `--confirm-pinned <id>`) under the same-OS-user honesty clause (`SEC-013`, `SEC-021`).

Milestone M2 originally exposed User-admin actions through both the CLI and the bundled Web UI. An option considered then was restricting deletion approval and Review Note removal to the browser so they required a human at a screen; the honesty clause applied either way because any process able to read the API token or run the CLI as this operating-system user can assert User context (SEC-013, SEC-021).

## Web YAML editor

**Disposition (M13, [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13), `TASK-184`):** Retired (obsolete). Sorage no longer ships a bundled Web UI (`WEB-012`–`WEB-014` superseded). Comment-preserving YAML editing remains on CLI (`sorage config edit --as-user` and `sorage config set --as-user`); any future graphical configuration interface belongs to Gul over `GET /api/v1/config` and Mac-local `admin_config` `PUT /api/v1/config` (`If-Match`).

## Web Vault relocation screen

**Disposition (M13, [ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13), `TASK-184`):** Retired (obsolete; `WEB-016` superseded). Sorage no longer ships a bundled Web UI; Vault relocation remains on CLI and loopback `local_only` HTTP (`sorage vault move --to <path> --as-user`, `CFG-014`, and loopback `POST /api/v1/vault/move`, which stays `local_only` / `remote: false` and refused on UDS `client` context under `ADR-0042`).

## Artifact bundles

A future Handoff may carry a primary document plus attachments, which requires an explicit Artifact Bundle model and must not be simulated by a hidden directory copy.

## Native content history

Possible:

- Historical Artifacts
- Diff
- Revision restore
- Review Note history

Sorage retains only the current Artifact and a Revision counter, so a Revision replaced between two Git backups is not preserved anywhere (ADR-0003); removing that limit changes storage, deletion, and backup semantics and requires an accepted decision plus a migration.

## Deduplication

Fan-out stores independent copies, one per recipient, so each Handoff owns its bytes outright.

Content-addressed deduplication could reduce Vault size later while preserving independent logical ownership, at the cost of making deletion a reference-count problem.

## Search

Possible:

- Metadata full-text search
- Markdown content indexing
- Semantic search

Indexes must be rebuildable and non-authoritative.

## Additional backup providers

Possible:

- Encrypted backup
- Object storage
- Managed Git provider
- Snapshot archive

Any provider must keep the deterministic snapshot format and the checksum verification that `sorage backup restore` depends on.

## Policy controls

Possible:

- Retention periods
- Automatic archive
- Automatic deletion request
- Per-Project Artifact limits
- Sensitive-data labels
- Approval policies

Automatic deletion must never bypass User approval without an explicit Source of Truth change.

## Linux support

- XDG configuration and data directories
- systemd user service
- Linux file-manager reveal adapter
- Distribution packaging
- Filesystem behavior tests

Domain and protocol behavior should remain unchanged; the platform work sits behind `PlatformService` and the filesystem adapter.

## Multi-machine server mode

Expected concepts:

```text
User Account
Organization or Workspace
Machine
Installation
Project
Project Binding per Machine
Remote Artifact Store
Download Cache
Authentication and Authorization
TLS
Audit Retention
```

Remote mode must not expose server filesystem paths, and `fetch` either materializes locally or downloads a stream.

The seam that keeps this reachable is the CLI transport adapter: commands call a use-case interface, and satisfying it with an HTTP client instead of an in-process call is an adapter choice.

## Clean-baseline cutover and offline migrator (v0.2.0 candidate)

Sorage currently carries incremental SQLite migrations (`v1` through `v17`), legacy backup snapshot readers (Formats 1 through 5) and legacy `artifacts/` Vault storage paths alongside the shared `content/` layout. During the M11 (`v0.1.6`) architecture review, cutting runtime backward compatibility with v0.1.5 in favor of a single clean schema, a single snapshot format and a dedicated offline live-home migration tool was evaluated and deliberately deferred.

The M11 work delivers the major performance and structure wins without breaking compatibility (`migrator` early-exit, `v17` additive indexes, async daemon ticks and single-pass export while retaining legacy restore readers). Reopen a clean-baseline cutover as an independent `v0.2.0` ADR only if post-`v0.1.6` measurements demonstrate that legacy readers impose a real ongoing maintenance or runtime burden. If reopened later:

- Preserve `ADR-0031` legacy short Artifact IDs rather than rewriting historical identifiers across events, receipts, pending intents, files and backups.
- Finalize the target schema and Vault layout before building the offline migrator.
- Ship an explicit operations runbook and end-to-end verification for two-step recovery of historical Format 1–5 Git backups through the matched prior binary plus migrator.
