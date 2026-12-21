# TODO

This directory stores future epic-sized candidates and temporary dossiers for registered or adopted Epics that have not closed. Only [the roadmap](../roadmap/README.md) records lifecycle status.

## Future candidates

- [Future Work](future-work.md) records non-normative ideas that have not been adopted into the roadmap.
- [Consultation, size-cap abolition, and skill split dossier](consultation-and-skill-split-dossier.md) records the candidate scope, verified Gemini sandbox spike, `Aquarium First Impact` / `Gul` alignment guardrails, and proposed four-Epic decomposition (`EPIC-029` through `EPIC-032`) for the shipped skill split (`supervise-channel`, `report-channel`, focused `use-sorage`), artificial size-cap abolition with a `16 KiB` inline write-routing threshold, first-argument `--home <path>`, and the Project-scoped `Consultation` domain (`ask-architect`, `advise-project`, `sorage mcp --profile consult`), scheduled for roadmap registration and sequential execution after `Gul INIT-08` completes ([EPIC-028](../roadmap/README.md#epic-028-aquarium-correlation-references) and [EPIC-027](../roadmap/README.md#epic-027-web-ui-retirement)).

When a registered or adopted Epic closes, move lasting information to its role owner. Then remove the dossier and its index entry, and replace the roadmap's `Detailed SOT` link with `Canonical Outcomes` links.

## Registered Epic dossiers

- [Aquarium cockpit dossier](aquarium-cockpit-dossier.md) holds the approved scope, verified baseline and per-Task execution guidance for [TASK-176](../roadmap/README.md#task-176-api-token-gate-for-path-based-revise-imports), [EPIC-026](../roadmap/README.md#epic-026-aquarium-service-profile-and-gul-client-contract), [EPIC-027](../roadmap/README.md#epic-027-web-ui-retirement) and [EPIC-028](../roadmap/README.md#epic-028-aquarium-correlation-references). `EPIC-026` is adopted under [accepted ADR-0042](../architecture-decision-records/README.md#adr-0042-aquarium-service-profile-and-gul-client-contract-in-m12) and `EPIC-028` is adopted under [accepted ADR-0044](../architecture-decision-records/README.md#adr-0044-aquarium-correlation-references-in-m14), while `EPIC-027` awaits adoption under [proposed ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13); the roadmap alone owns delivery status.

## Adopted design references

M8 installation preflight and Handoff recovery/agent policy are adopted in [the canonical roadmap](../roadmap/README.md#epic-014-non-mutating-installation-preflight), with their design in [the specification owners](../specs/README.md#m8-contract-entrypoints). They are not future-work candidates and do not need a duplicate lifecycle list here.
