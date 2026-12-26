# Project Memo reference

This reference is required for explicitly requested Project Memo work inside the copied `use-sorage` directory. Shared explicit-request, recovery-hint, untrusted-data, MCP-envelope, managed-storage, correlation-reference, and uncertain-outcome rules live in [../SKILL.md](../SKILL.md); runtime `tools/list` schemas and offline `sorage memo <command> --help` are authoritative for exact parameters and flags.

Project Memos are local reminders attached to one Project, separate from Handoffs (no sender, recipient, Artifact, or Handoff acceptance). States are `open`, `done`, and `dismissed`. CLI, MCP, and HTTP mutations record User provenance—including actions performed by an AI on the user's behalf—so User provenance is not proof that a human authored or approved the text. Sorage stores the reminder; it never executes the described work or certifies another tool's state.

## Explicit Memo reads and writes

- **Reads:** `memo_list` (`sorage memo list --project <slug-or-id> --json`, `open` by default) and `memo_show` (`sorage memo show <memo-id> --json`) write nothing and never trigger inbox/outbox discovery. Use `state: "all"` (`--state all`) or `allProjects: true` (`--all-projects`) only when requested. If an omitted list Project fails to resolve or is ambiguous, report it and ask rather than broadening scope.
- **Writes:** `memo_add` creates a reminder with a UUID `idempotencyKey`, `title`, optional `body` or in-workspace UTF-8 `bodyFile` (omitting both gives an empty body), and optional M14 `context_refs`. Read the current Memo before `memo_update`, supplying only requested fields, a fresh UUID key, and the observed `expectedRowVersion`. Preserve accepted body text and line endings. Closed content must be explicitly reopened via `memo_reopen` before editing. Archived Projects permit reads and existing-Memo cleanup, not new Memos or state-changing reopens.

## Requested Memo work and closing

When the user explicitly asks to perform a Memo's work and mark it done (`MEM-020`), read and retain the current Memo and `rowVersion`, carry out only the authorized work, and apply that work's own verification requirements. After verifying completion, reread the Memo: if its version or content changed, or completion is blocked, failed, or incomplete, leave it `open` and report why rather than substituting a newer version to close changed instructions. Otherwise call `memo_done` (`sorage memo done <id> --expected-row-version <n> --idempotency-key <uuid> --json`) with the checked version and a fresh UUID key; on conflict, reread and report without automatic overwrite or repeated work.

An explicit request to close, dismiss, or reopen authorizes `memo_done`, `memo_dismiss`, or `memo_reopen` with the observed `expectedRowVersion` and a fresh UUID key. Never auto-close because a turn ends, a commit succeeds, or another tool reports completion; closing a Memo does not update roadmap, Podway, or Git state.

## Uncertain Memo writes

Follow the retention and replay-only rules in [../SKILL.md](../SKILL.md). Unlike legacy Handoff keys, Memo idempotency keys must be UUIDs. After ambiguity, repeat only the original mutation and exact inputs with `replayOnly: true` (`--replay-only --idempotency-key <original-uuid>`), keeping the original `expectedRowVersion` for `update`/`done`/`dismiss`/`reopen`. Receipt retention is 24 hours, judged by the server at lookup. `MEMO_REPLAY_UNAVAILABLE` (exit 75) and `IDEMPOTENCY_CONFLICT` both leave the outcome unknown; backup restore preserves Installation identity but excludes receipts. Replay-only never executes the recovered mutation itself (the native process may still run startup recovery and logging, which are not evidence about the original outcome).

## Persistence and limits

Memos persist locally across restarts and are not synchronized between machines. The database stores the current body and metadata events, not full body revision history. Backups contain current text, earlier Git commits may retain previous bodies, and free-text secrets or paths are not redacted. `done` and `dismissed` are not erasure, and there is no Memo purge.
