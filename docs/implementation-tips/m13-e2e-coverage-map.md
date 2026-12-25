# M13 Web UI Retirement E2E Assertion Coverage Map

This coverage map fulfills `RET-007` and [interface section 45.5](../specs/interfaces-and-operations.md#455-browser-asset-and-pipeline-removal-retiring-file-links-and-http-level-journey-re-homing) for `TASK-187` under [accepted ADR-0043](../architecture-decision-records/README.md#adr-0043-web-ui-retirement-in-favor-of-the-gul-cockpit-in-m13) and [Gate M13](../specs/testing-and-acceptance.md#915-gate-m13-web-ui-retirement-end-of-epic-027). It accounts for every retired browser test and assertion across all 14 Playwright Web E2E suites plus `memo-browser-fixture.ts` (15 Playwright files total; compiled CLI `test/e2e/serving-safety.e2e.test.ts` is untouched) and classifies each assertion into exactly one disposition: `re-homed` (with exact HTTP/UDS/CLI compiled-daemon E2E file and test case), `obsolete` (citing exact superseded requirement IDs in [required-specification.md](../specs/required-specification.md)), or `client-obligation` (citing `RET-004` or `RET-005` and [section 43.7](../specs/interfaces-and-operations.md#437-idempotency-wire-recipe-and-memo-client-recovery-obligations-r1-14-r2-20) / [section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014)).

## 1. File-level retirement and re-homing inventory

| Retired Playwright file (15 total) | Re-homed HTTP/UDS/CLI E2E target | Shared fixture / notes |
|---|---|---|
| `test/e2e/aj12-web.e2e.test.ts` | [aj12-http.e2e.test.ts](../../test/e2e/aj12-http.e2e.test.ts) | Uses [daemon-http-helpers.ts](../../test/e2e/daemon-http-helpers.ts) |
| `test/e2e/aj13-admin.e2e.test.ts` | [aj13-admin.e2e.test.ts](../../test/e2e/aj13-admin.e2e.test.ts) | Replaced in place with pure loopback HTTP/CLI |
| `test/e2e/aj18-web-compose-body.e2e.test.ts` | [aj18-http-compose-body.e2e.test.ts](../../test/e2e/aj18-http-compose-body.e2e.test.ts) | Covers loopback JSON `body` import, CLI `send --body`, and retired upload refusal |
| `test/e2e/aj21-memo-browser.e2e.test.ts` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) | Server/wire lifecycle, conflicts, archived Project, and replay-only recovery |
| `test/e2e/aj21-memo-recovery.e2e.test.ts` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) | Never-arrived, expiry, daemon restart, and same-Installation restore without receipts |
| `test/e2e/aj21-memo-abandon.e2e.test.ts` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) | Unrelated new-key execute independence re-homed; browser notice/gate mechanics owned by `RET-004` |
| `test/e2e/aj21-memo-failures.e2e.test.ts` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) | Title overflow, archived refusal, invalid-auth recovery re-homed; storage/timeout UI owned by `RET-004` |
| `test/e2e/aj21-memo-drafts.e2e.test.ts` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) | Sequential `add`/`update` execute and `replay-only` wire semantics re-homed; editor draft preservation owned by `RET-004`/`RET-005` |
| `test/e2e/memo-browser-fixture.ts` | [daemon-http-helpers.ts](../../test/e2e/daemon-http-helpers.ts) | Browser launch/sessionStorage harness retired; daemon/SQLite fixture helpers replaced |
| `test/e2e/aj27-memo-large-bodies.e2e.test.ts` | [aj27-memo-large-bodies.e2e.test.ts](../../test/e2e/aj27-memo-large-bodies.e2e.test.ts) | Replaced in place with pure HTTP/UDS JSON + multipart wire journeys |
| `test/e2e/backup-web.e2e.test.ts` | [backup-http.e2e.test.ts](../../test/e2e/backup-http.e2e.test.ts) | Zero-write status, run/verify/toggles, failure reporting, `#6b` deduplication, and manifest boundaries |
| `test/e2e/handoff-reporting-web.e2e.test.ts` | [handoff-reporting-http.e2e.test.ts](../../test/e2e/handoff-reporting-http.e2e.test.ts) | Full `AJ-31`/`AJ-32` reporting, list processing statuses, conflicts, terminal/legacy/older-Revision/tombstone rules |
| `test/e2e/web-projects.e2e.test.ts` | [projects-http.e2e.test.ts](../../test/e2e/projects-http.e2e.test.ts) | Full HTTP Project CRUD, bindings, root containment (`422 VAULT_CONTAINMENT`), and unregistered Workspace sends |
| `test/e2e/web-ui-defects.e2e.test.ts` | [projects-http.e2e.test.ts](../../test/e2e/projects-http.e2e.test.ts), [backup-http.e2e.test.ts](../../test/e2e/backup-http.e2e.test.ts), [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts), [aj13-admin.e2e.test.ts](../../test/e2e/aj13-admin.e2e.test.ts) | Surviving `#5` raw text, `#6a` query/state filters, `#6b` backup deduplication, and `#6c` >200-row pagination re-homed; DOM/viewport/axe checks retired |
| `test/e2e/axe-a11y.e2e.test.ts` | Retired (no HTTP equivalent) | Pure Chromium `axe-core` accessibility audit superseded with `WEB-018` |

## 2. Assertion-by-assertion coverage matrix

### 2.1 `test/e2e/aj12-web.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| `sorage web --json` fragment secret issuance, SPA `POST /api/v1/session` exchange, `sessionStorage` storage, fragment clearing, and secret replay refusal | `obsolete` | Superseded by `RUN-012`, `SEC-003`, `SEC-019`, `WEB-001` (`ADR-0043`); retired-surface refusals (`sorage web` exit 2, `/api/v1/session` 404, `/`, `/assets/*` 404) verified in [aj12-http.e2e.test.ts](../../test/e2e/aj12-http.e2e.test.ts) (`enforces Host allowlist before routing, auth boundaries, SEC-018 headers, cookie absence, retired route refusals, and token rotation`) |
| Direct browser navigation to `/` without session renders `#session-note` refusal | `obsolete` | Superseded by `WEB-001`, `SEC-019`, `RUN-012` (`ADR-0043`); unauthenticated loopback `GET /` 401 and authenticated/UDS 404 verified in [aj12-http.e2e.test.ts](../../test/e2e/aj12-http.e2e.test.ts) |
| Dashboard `.counts` render, URL-addressable `#/inbox?state=...` reload, Compose/Projects/Settings accessible label counts, and detail `dl.meta` DOM rendering | `obsolete` | Superseded by `WEB-002`, `WEB-003`, `WEB-004`, `WEB-007`, `WEB-009`, `WEB-012`, `WEB-018`; underlying `state=awaiting_recipient` filtered listing (against a non-matching row) and detail DTO verified in [aj12-http.e2e.test.ts](../../test/e2e/aj12-http.e2e.test.ts) |
| Mismatched `Host: attacker.example:<port>` returns `421 HOST_NOT_ALLOWED` before routing/auth while allowlisted loopback hosts (`127.0.0.1`, `localhost`, `[::1]`) succeed | `re-homed` | [aj12-http.e2e.test.ts](../../test/e2e/aj12-http.e2e.test.ts) — `enforces Host allowlist before routing, auth boundaries, SEC-018 headers, cookie absence, retired route refusals, and token rotation` (extended to cover UDS portless `Host: localhost` and bad UDS host 421) |
| Missing `Authorization` returns `401 UNAUTHENTICATED`, invalid bearer returns `401 TOKEN_INVALID`, and `sorage token rotate --as-user` invalidates prior token | `re-homed` | [aj12-http.e2e.test.ts](../../test/e2e/aj12-http.e2e.test.ts) — `enforces Host allowlist before routing, auth boundaries, SEC-018 headers, cookie absence, retired route refusals, and token rotation` |
| Every response carries `Content-Security-Policy`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer`, and no `Set-Cookie` | `re-homed` | [aj12-http.e2e.test.ts](../../test/e2e/aj12-http.e2e.test.ts) — `enforces Host allowlist before routing, auth boundaries, SEC-018 headers, cookie absence, retired route refusals, and token rotation` |
| `T130-R1-001` server conflict contract: competing `review set` causes stale `PUT /review-note` (`expectedRowVersion: 1`) to return `409 ROW_VERSION_CONFLICT` with zero DB mutation across retries until deliberate re-read and `expectedRowVersion: 2` | `re-homed` | [aj12-http.e2e.test.ts](../../test/e2e/aj12-http.e2e.test.ts) — `refuses stale observed-version Review Note writes with 409 ROW_VERSION_CONFLICT without mutating state until explicit reconciliation` |
| `T130-R1-001` browser DOM draft/file/confirmation retention on desktop/mobile without automatic `GET` reload or overlay errors | `client-obligation` | `RET-005` ([interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014): conflict draft preservation without silent refresh-and-overwrite) |

### 2.2 `test/e2e/aj13-admin.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Dashboard fixed state/retention count cards, Recent updates heading, and nav links (`Diagnostics`, `Deletion Requests`) | `obsolete` | Superseded by `WEB-002`, `WEB-013`, `WEB-014`; backing listing/tombstone census and `GET /api/v1/diagnostics` verified in [aj13-admin.e2e.test.ts](../../test/e2e/aj13-admin.e2e.test.ts) |
| Browser compose multipart upload fan-out to 3 recipients (`POST /api/v1/handoffs/upload`) | `re-homed` | [aj13-admin.e2e.test.ts](../../test/e2e/aj13-admin.e2e.test.ts) — `drives User-admin fan-out, content serving, review, revise, retention, deletion, diagnostics, config ETag, reload, and token rotation` via authenticated loopback `POST /api/v1/handoffs/import-path` (multipart upload route `API-013`/`WEB-007`/`WEB-008` superseded by `ADR-0043`) |
| Markdown preview escaping markup and unsupported binary non-inline download | `re-homed` | [aj13-admin.e2e.test.ts](../../test/e2e/aj13-admin.e2e.test.ts) (`GET /artifact/content` serves `.md` as raw `text/plain; charset=utf-8` and `.bin` as `application/octet-stream` attachment); interactive client Markdown escaping owned by `RET-005` ([section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014)) |
| User proxy Review Note (`PUT /review-note` records `authorKind: "user"`), comment/timeline read, revise (`ReviseByPath` + `ReviseNoChange`), accept, pin, archive, unarchive | `re-homed` | [aj13-admin.e2e.test.ts](../../test/e2e/aj13-admin.e2e.test.ts) — `drives User-admin fan-out, content serving, review, revise, retention, deletion, diagnostics, config ETag, reload, and token rotation` (multipart `ReviseUpload` retired under `ADR-0043`) |
| Two-phase pinned deletion (`deletion-request`, `deletion-reject`, `deletion-request`, `422 PINNED_DELETE_CONFIRMATION` without `confirmPinned`, then confirmed tombstone) | `re-homed` | [aj13-admin.e2e.test.ts](../../test/e2e/aj13-admin.e2e.test.ts) — `drives User-admin fan-out, content serving, review, revise, retention, deletion, diagnostics, config ETag, reload, and token rotation` |
| Config GET YAML + ETag, PUT `If-Match` saving `handoff.inboxMarker` and `ui.defaultPageSize`, and `409 CONFIG_CONFLICT` after CLI edit; plus runtime status, reload, token rotate, and restart | `re-homed` | [aj13-admin.e2e.test.ts](../../test/e2e/aj13-admin.e2e.test.ts) — `drives User-admin fan-out, content serving, review, revise, retention, deletion, diagnostics, config ETag, reload, and token rotation` |

### 2.3 `test/e2e/aj18-web-compose-body.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Browser Compose form labels, absence of sender picker / `allow-unregistered` controls, and client-side XOR refusal text | `obsolete` | Superseded by `WEB-007`, `WEB-008`, `WEB-019`, `API-013` (`ADR-0043`, Item 14 Option A) |
| Browser Download button failure message (`Download failed (HTTP 401).` when `/artifact/content` returns `401`) | `obsolete` | Superseded by `WEB-005`, `WEB-006` (`ADR-0043`); unauthenticated `/api/v1` `401 UNAUTHENTICATED` enforcement is verified in [aj12-http.e2e.test.ts](../../test/e2e/aj12-http.e2e.test.ts) |
| User body-only Handoff creation (`senderKind: "user"`, `<title-slug>-1.md`, `text/markdown`, `storageKey: null`), multi-recipient body fan-out, file-path creation, and server XOR/empty (`422 CONFIG_INVALID`) and oversized (`413 ARTIFACT_TOO_LARGE`) refusals | `re-homed` | [aj18-http-compose-body.e2e.test.ts](../../test/e2e/aj18-http-compose-body.e2e.test.ts) — `creates User-authored Markdown Handoffs via loopback import-path JSON body, supports fan-out, enforces XOR/empty/cap refusals, and keeps path import` |
| CLI `sorage send --body` HND-023 inline materialization, `POST /artifact/reveal` (`0o444` fetch cache without settling `firstFetchedAt` or `ARTIFACT_FETCHED_FIRST_TIME`), and `GET /artifact/content` download & single fetch settlement | `re-homed` | [aj18-http-compose-body.e2e.test.ts](../../test/e2e/aj18-http-compose-body.e2e.test.ts) — `materializes CLI sorage send --body inline, reveals without settling a fetch, serves raw Markdown safely, and refuses retired upload/UDS import-path` |
| Retired `POST /api/v1/handoffs/upload` returns `401` unauthenticated loopback and `405` authenticated loopback/UDS; UDS `import-path` returns `403 FORBIDDEN_ACTOR` | `re-homed` | [aj18-http-compose-body.e2e.test.ts](../../test/e2e/aj18-http-compose-body.e2e.test.ts) — `materializes CLI sorage send --body inline, reveals without settling a fetch, serves raw Markdown safely, and refuses retired upload/UDS import-path` |
| Browser XSS probe (`<img onerror>`, `javascript:` link, remote image blocked) in rendered Markdown preview | `client-obligation` | `RET-005` ([interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014): safe untrusted rendering with raw HTML disabled, unsafe URL schemes blocked, and no automatic remote-image fetch) |
| Browser 390px/1280px Compose bounding-box containment, scrollWidth fit, and `axe-core` zero-violation checks (`TASK-173`) | `obsolete` | Superseded by `WEB-007`, `WEB-018`, `WEB-019` (`ADR-0043`) |

### 2.4 `test/e2e/aj21-memo-browser.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Memo create/edit/done/reopen/dismiss, state filters (`open` empty after dismiss, `done`, `dismissed`, `all`), `allProjects=true`, cursor pagination, literal search, and Unicode/Korean/emoji/CRLF preservation | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `runs full JSON and multipart Memo CRUD, state filters, pagination, literal search, and Unicode/CRLF preservation over loopback and UDS` |
| Competing CLI update causes stale HTTP `PATCH` `409 ROW_VERSION_CONFLICT` without overwriting winning body; explicit fresh save succeeds; archived Project blocks create (`409 PROJECT_ARCHIVED`, 0 rows created) & reopen while permitting `done` | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `enforces ROW_VERSION_CONFLICT without overwriting competing writes and enforces archived Project Memo rules` |
| Committed Memo `Idempotency-Mode: replay-only` returns `replayed: true` with zero DB/event/receipt mutation while unrelated client writes stay independent | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `enforces Idempotency-Mode: replay-only across daemon restart, never-arrived keys, expiry, conflicts, invalid auth, and unrelated writes` |
| Browser single-active-unresolved-attempt write gate across navigation/reload, double-click idempotency UI guard, and cross-tab independence | `client-obligation` | `RET-004` ([interface section 43.7](../specs/interfaces-and-operations.md#437-idempotency-wire-recipe-and-memo-client-recovery-obligations-r1-14-r2-20) and [section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014)) |
| Browser conflict draft retention and sanitized Markdown rendering without raw HTML execution or automatic remote-image fetch | `client-obligation` | `RET-005` ([interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014)) |
| Browser Korean IME `compositionstart`/`compositionend` DOM guard, absence of Handoff controls in Memo view, and 390px/1280px responsive Web layout checks | `obsolete` | Superseded by `MEM-014`, `WEB-001`, `WEB-018` (`ADR-0043`) |

### 2.5 `test/e2e/aj21-memo-recovery.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Never-arrived key (persistence-before-dispatch crash) returns `409 MEMO_REPLAY_UNAVAILABLE` in `replay-only` mode with zero DB writes | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `enforces Idempotency-Mode: replay-only across daemon restart, never-arrived keys, expiry, conflicts, invalid auth, and unrelated writes` |
| Expired receipt (`expires_at` in past) returns `409 MEMO_REPLAY_UNAVAILABLE` repeatedly with zero DB writes | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `enforces Idempotency-Mode: replay-only across daemon restart, never-arrived keys, expiry, conflicts, invalid auth, and unrelated writes` |
| Same-Installation backup restore without receipts (`containsMemo = false` and `true`) returns `409 MEMO_REPLAY_UNAVAILABLE` with zero DB/event/receipt writes | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `returns MEMO_REPLAY_UNAVAILABLE with zero writes after same-Installation backup restore without receipts (snapshot after create: %s)` |
| Daemon stop/start restart retains durable SQLite receipt and settles `replay-only` with `replayed: true` | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `enforces Idempotency-Mode: replay-only across daemon restart, never-arrived keys, expiry, conflicts, invalid auth, and unrelated writes` |
| Browser tab persisting pending record across reloads and refusing replay dispatch when `installationId` changes | `client-obligation` | `RET-004` ([interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014): Installation-scoped pre-dispatch retry persistence and replay-only recovery) |

### 2.6 `test/e2e/aj21-memo-abandon.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Submitting unrelated Memo B with a distinct `Idempotency-Key` succeeds cleanly without mutating Memo A (verified via `f.show(memoAId)` before/after) | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `enforces Idempotency-Mode: replay-only across daemon restart, never-arrived keys, expiry, conflicts, invalid auth, and unrelated writes` |
| Abandonment cancel/confirm dialog, atomic passive notice persistence without body/input, late-A response isolation from B, failed-abandonment lock retention, and 32-notice explicit removal cap | `client-obligation` | `RET-004` ([interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014): explicit Memo abandonment, bounded passive `outcome=unknown`/`retryDisposition=abandoned` notice without executable payload, and late-response isolation) |
| Mobile 390px notice overflow check and screenshot capture | `obsolete` | Superseded by `MEM-014`, `WEB-018` (`ADR-0043`) |

### 2.7 `test/e2e/aj21-memo-failures.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Title overflow (>200 chars -> `422 MEMO_INVALID_INPUT`) and archived Project refusal (`409 PROJECT_ARCHIVED`) leave DB unchanged (`f.inventory()` equal before/after) | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `enforces ROW_VERSION_CONFLICT without overwriting competing writes and enforces archived Project Memo rules` and `enforces Idempotency-Mode: replay-only across daemon restart, never-arrived keys, expiry, conflicts, invalid auth, and unrelated writes` |
| Invalid bearer token (`401 TOKEN_INVALID`) during `replay-only` recovery leaves receipts and DB untouched | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `enforces Idempotency-Mode: replay-only across daemon restart, never-arrived keys, expiry, conflicts, invalid auth, and unrelated writes` |
| `sessionStorage` read/write/malformed/clear-failure write blocking, incomplete retained-input refusal, malformed 200 envelope retention, and 15s local fetch timeout retention | `client-obligation` | `RET-004` ([interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014): refuse dispatch on local persistence failure, never treat transport/storage errors as non-execution, settle only conclusive original non-execution) |
| Browser loading (`Loading Memos`/`Loading Memo`) and disconnected error banners without stale DOM rows | `obsolete` | Superseded by `MEM-014`, `WEB-001` (`ADR-0043`) |

### 2.8 `test/e2e/aj21-memo-drafts.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Sequential Memo `add` and `PATCH` `update` execute followed by `replay-only` settlement and subsequent fresh `update` bumping `rowVersion` | `re-homed` | [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) — `runs full JSON and multipart Memo CRUD...` and `enforces Idempotency-Mode: replay-only across daemon restart, never-arrived keys, expiry, conflicts, invalid auth, and unrelated writes` |
| Browser form preserving user edits made to title/body while a previously submitted write is in flight or settling via `replay-only` | `client-obligation` | `RET-004` and `RET-005` ([interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014)) |

### 2.9 `test/e2e/memo-browser-fixture.ts`

| Retired helper / fixture | Disposition | Target / authority |
|---|---|---|
| Isolated temp home, free loopback port, compiled daemon start/stop, CLI runner, and SQLite inventory/query helpers | `re-homed` | [daemon-http-helpers.ts](../../test/e2e/daemon-http-helpers.ts) and [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) |
| Chromium browser launch, `sorage web` authentication helper, and `sessionStorage` `sorage-memo-recovery-v1` reader | `obsolete` | Superseded by `MEM-014`, `RUN-012`, `SEC-019`, `WEB-001` (`ADR-0043`) |

### 2.10 `test/e2e/aj27-memo-large-bodies.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Small body uses `application/json`, >512 KiB JSON returns `413 MEMO_TOO_LARGE`, and >512 KiB `multipart/form-data` (`meta` + `body`, no `filename`) creates, updates, and settles `replay-only` over loopback and UDS | `re-homed` | [aj27-memo-large-bodies.e2e.test.ts](../../test/e2e/aj27-memo-large-bodies.e2e.test.ts) — `keeps small JSON creates and persists/replays >512 KiB multipart creates & updates over loopback and UDS` |
| Cross-transport CLI `memo add --body-file --idempotency-key` -> HTTP multipart `replay-only` preserves exact BOM (`\uFEFF`), lone LF, lone CR, CRLF, and no-final-LF >512 KiB bytes with zero DB mutation | `re-homed` | [aj27-memo-large-bodies.e2e.test.ts](../../test/e2e/aj27-memo-large-bodies.e2e.test.ts) — `replays CLI-executed >512 KiB BOM/LF/CR/CRLF/no-final-LF originals over HTTP multipart replay-only with zero mutation` |
| Lowered `artifact.maxBytes` refuses new over-cap creates (`413 MEMO_TOO_LARGE`), keeps historical >512 KiB reads and title-only JSON `PATCH` intact, settles bodyless `replay-only` receipts, and refuses body-bearing over-cap `replay-only` until cap is raised | `re-homed` | [aj27-memo-large-bodies.e2e.test.ts](../../test/e2e/aj27-memo-large-bodies.e2e.test.ts) — `enforces lowered artifact.maxBytes across new writes, historical reads, title-only edits, and bodyless vs body-bearing replays` |
| Malformed multipart (`filename` attribute -> `422 MEMO_INVALID_INPUT`) and unsupported `Content-Type` (`422 CONFIG_INVALID`) leave DB untouched | `re-homed` | [aj27-memo-large-bodies.e2e.test.ts](../../test/e2e/aj27-memo-large-bodies.e2e.test.ts) — `refuses malformed multipart parts, filename attributes, and unsupported Content-Type without DB writes` |
| Real `sessionStorage` `QuotaExceededError` pre-dispatch refusal, settlement-clear quota failure gate retention, unsent copyable recovery material, >512 KiB recovery material surviving unauthenticated reload/re-authentication, and retaining body edits across view navigation and uncertain pending settlement | `client-obligation` | `RET-004` and `RET-005` ([interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014): local retry persistence across reloads/auth cycles, refuse dispatch on persistence failure, and draft preservation) |
| Browser config-endpoint fallback UI status text and conditional `gitBackup.largeArtifactWarningBytes` browser retention banner | `obsolete` | Superseded by `MEM-014`, `WEB-012`, `BKP-018` (`ADR-0043`) |

### 2.11 `test/e2e/backup-web.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| `GET /api/v1/backup/status` zero-write read over loopback and UDS reports local-only state (`lastPush: null`), separated `snapshotOutcome`/`commitOutcome`/`pushOutcome`, `triggeredBy: "manual"`, and identical `run.id` across `lastAttempt`/`lastSuccess`/`lastCommit` | `re-homed` | [backup-http.e2e.test.ts](../../test/e2e/backup-http.e2e.test.ts) — `reads zero-write backup status with local-only state, separated phases, and deduplicated run identity` |
| `POST /backup/run` (idempotent replay), `POST /backup/verify`, `POST /backup/enable`/`disable` (`asUser` guard), `POST /backup/enable-push`/`disable-push`, push failure updating `lastFailure` while preserving prior non-null `lastSuccess`, CLI-only restore (`404` on HTTP), and manifest `remote` vs non-remote flags | `re-homed` | [backup-http.e2e.test.ts](../../test/e2e/backup-http.e2e.test.ts) — `drives backup run, verify, enable/disable, enable-push/disable-push, failure tracking, and UDS local_only refusals` |
| Dashboard `.backup-health` card text, `#/backup` static restore/Git-history warning prose (`prior Git commits may retain earlier content` with no purge button), 390px/1280px `.table-wrap` keyboard scroll region, and `axe-core` audit (`TASK-173`) | `obsolete` | Superseded by `WEB-002`, `WEB-018`, `BKP-018` (`ADR-0043`; CLI deletion Git-history warning remains verified by `apps/cli/test/int/cli-retention.int.test.ts` under `LIFE-015`) |

### 2.12 `test/e2e/handoff-reporting-web.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Initial `read: unconfirmed` / `processing: not_started` / null comment; `GET /artifact/content` confirms Revision 1 reading without bumping `rowVersion`; general comment preserves exact spaces/HTML/Korean; `accept` leaves processing `not_started`; `processing/start` & `processing/complete` (with atomic comment readback via `GET /comment`, list-view `processing.status` checks across `not_started`/`in_progress`/`completed`/`unrecorded`/declined, and direct comment-retaining complete) preserve `acceptedRevision` and survive archive | `re-homed` | [handoff-reporting-http.e2e.test.ts](../../test/e2e/handoff-reporting-http.e2e.test.ts) — `reports reading, processing, and comments independently of acceptance and preserves declined, older-Revision, withdrawn, legacy unrecorded, and tombstone rules` |
| Legacy unrecorded fixture (`read_status='unrecorded'`, `processing_status='unrecorded'`), active `change_request` blocking general replacement, `processing/complete`, `accept`, and `processing/start` with comment (`409 REVIEW_NOTE_PRESENT`), declined/withdrawn terminal reporting rules (with detail/comment readback and `409 HANDOFF_TERMINAL` refusals), older-Revision attribution after revise to R2, and tombstone `409 HANDOFF_DELETED` guard | `re-homed` | [handoff-reporting-http.e2e.test.ts](../../test/e2e/handoff-reporting-http.e2e.test.ts) — `reports reading, processing, and comments independently of acceptance and preserves declined, older-Revision, withdrawn, legacy unrecorded, and tombstone rules` |
| Stale `expectedRowVersion` (`409 ROW_VERSION_CONFLICT`) and stale `expectedRevision` (`409 REVISION_CONFLICT`) on `/comment` and `/processing/complete` leave DB tables unchanged until deliberate reconciliation | `re-homed` | [handoff-reporting-http.e2e.test.ts](../../test/e2e/handoff-reporting-http.e2e.test.ts) — `refuses stale ROW_VERSION_CONFLICT and REVISION_CONFLICT report proposals without mutating DB state until explicit reconciliation` |
| Browser DOM proposal retention on conflict/network abort, newer-comment async view labeling without refreshing draft basis, disabled terminal/active-request buttons, and XSS-safe comment/document rendering | `client-obligation` | `RET-005` ([interface section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014): conflict draft preservation, Handoff reporting & state honesty, safe untrusted rendering) |
| Desktop/mobile screenshots, `axe-core` audit, and viewport scrollWidth checks | `obsolete` | Superseded by `HPR-014`, `WEB-018` (`ADR-0043`) |

### 2.13 `test/e2e/web-projects.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Register Project, bind second directory, unbind directory, rename, archive, unarchive, root containment refusal (`422 VAULT_CONTAINMENT`), and verify parity with `sorage project show` and UDS reads/local-only refusals | `re-homed` | [projects-http.e2e.test.ts](../../test/e2e/projects-http.e2e.test.ts) — `adds, lists, shows, binds, unbinds, renames, archives, unarchives, and enforces root containment identically to the CLI` |
| Unregistered Workspace send records `senderKind: "unregistered_workspace"` and `senderWorkspaceKey`, and post-send `GET /api/v1/projects` confirms it is never registered as a recipient Project | `re-homed` | [projects-http.e2e.test.ts](../../test/e2e/projects-http.e2e.test.ts) — `adds, lists, shows, binds, unbinds, renames, archives, unarchives, and enforces root containment identically to the CLI` |
| Browser Projects table DOM interactions and Unregistered Workspaces UI section text | `obsolete` | Superseded by `WEB-009`, `WEB-010` (`ADR-0043`) |

### 2.14 `test/e2e/web-ui-defects.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| `#5` Raw Markdown containing `<`, `>`, `&`, `<script>` served verbatim without double-escaping (`&lt;`, `&amp;`) or HTML execution | `re-homed` | [aj13-admin.e2e.test.ts](../../test/e2e/aj13-admin.e2e.test.ts) and [aj18-http-compose-body.e2e.test.ts](../../test/e2e/aj18-http-compose-body.e2e.test.ts) (verbatim `text/plain; charset=utf-8` serving); interactive Markdown rendering without double-escaping or XSS owned by `RET-005` ([section 45.4](../specs/interfaces-and-operations.md#454-published-service-profile-client-obligations-replacing-mem-014-and-hpr-014)) |
| `#6a` `sender` and `recipient` slug filters, encoded special characters (`+`, `&`, `?`, `%`) in `sender` and `state` preventing `includeDeleted=true` injection, explicit `state=accepted` filtering, and Memo literal search with `a+b&c?d` | `re-homed` | [projects-http.e2e.test.ts](../../test/e2e/projects-http.e2e.test.ts) (`filters Handoffs by sender/recipient/state with encoded special characters and paginates completely beyond 200 rows`) and [aj21-memo-http.e2e.test.ts](../../test/e2e/aj21-memo-http.e2e.test.ts) (`runs full JSON and multipart Memo CRUD, state filters, pagination, literal search, and Unicode/CRLF preservation over loopback and UDS`) |
| `#6b` Single backup run shares identical `run.id` across `lastAttempt`/`lastSuccess`/`lastCommit` | `re-homed` | [backup-http.e2e.test.ts](../../test/e2e/backup-http.e2e.test.ts) — `reads zero-write backup status with local-only state, separated phases, and deduplicated run identity` |
| `#6c` Multi-page cursor pagination over >200 Handoffs enumerates all 207 unique Handoffs cleanly and discovers older pending deletion requests (`pendingDeletionRequest: true`) and unregistered Workspaces past row #200 | `re-homed` | [projects-http.e2e.test.ts](../../test/e2e/projects-http.e2e.test.ts) — `filters Handoffs by sender/recipient/state with encoded special characters and paginates completely beyond 200 rows` |
| `#6d` Browser debounced Memo preview flushing synchronously on rapid typing + immediate Create | `obsolete` | Superseded by `MEM-014`, `WEB-001` (`ADR-0043`) |
| Desktop/mobile 390px/1280px Dashboard/Compose/Backup overflow containment, `.table-wrap` focus checks, and `axe-core` zero-violation sweep (`TASK-173`) | `obsolete` | Superseded by `WEB-002`, `WEB-007`, `WEB-018`, `BKP-018` (`ADR-0043`) |

### 2.15 `test/e2e/axe-a11y.e2e.test.ts`

| Retired test / assertion | Disposition | Target / authority |
|---|---|---|
| Chromium `axe-core` audit across `#/dashboard`, `#/inbox`, `#/compose`, `#/projects`, `#/settings`, and `#/diagnostics` | `obsolete` | Superseded by `WEB-018` (`ADR-0043`, `RET-007`; `@playwright/test` and `axe-core` removed from `package.json` and `bun.lock`) |
