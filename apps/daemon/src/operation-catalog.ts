import { type AppError, appError, ERROR_CODES, type ErrorCode, err, errorSpec, ok, type Result } from "@sorage/core";

/**
 * Single-source route and request-shape catalog for the `/api/v1` daemon surface
 * (ADR-0042, SVC-005, SVC-006, interfaces-and-operations §43.3–§43.4).
 *
 * One declarative catalog drives:
 * 1. Daemon router metadata (`localOnly`, `cliTokenOnly`, `idempotencyScope`),
 * 2. `GET /aquarium/v1/operations` (projected strictly onto closed Interface Set v1 §5.1/§5.2 keys),
 * 3. Deterministic OpenAPI 3.1 generation (`docs/specs/schemas/openapi-v1.json`) and its SHA-256 digest.
 */

export const API_V1_BASE = "/api/v1" as const;

export type OperationClass = "read" | "read_with_effect" | "action" | "destructive" | "admin_config" | "local_only";
export type OperationActor = "user" | "project" | "either";
export type OperationIdempotency = "none" | "natural" | "key-optional" | "key-required" | "key-replay-only";
export type OperationEffect = "first-fetch" | "read-receipt" | "active-probe" | "network" | "provider-network";
export type OperationBodyMode = "json" | "stream" | "none";
export type HttpMethod = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
export type IdempotencyScope = "send" | "revise" | "deletion-approve" | "backup-run";
export type RouteGroup =
  | "skeleton"
  | "config"
  | "auth"
  | "project"
  | "handoff-read"
  | "handoff-mutation"
  | "ops"
  | "memo"
  | "channel-read"
  | "cli-only";

export interface OperationPrecondition {
  readonly in: "body" | "header" | "query";
  readonly name: string;
}

export interface OperationShape {
  readonly content_type: "application/json" | "multipart/form-data";
  readonly variant: string;
}

/** Closed Interface Set v1 §5.1/§5.2 manifest entry (R1-34: zero extra policy keys). */
export interface ManifestOperationEntry {
  readonly id: string;
  readonly operation?: string;
  readonly method?: HttpMethod;
  readonly path?: string;
  readonly shape?: OperationShape;
  readonly class: OperationClass;
  readonly remote: boolean;
  readonly actor?: OperationActor;
  readonly idempotency?: OperationIdempotency;
  readonly preconditions?: readonly OperationPrecondition[];
  readonly effects?: readonly OperationEffect[];
  readonly body?: OperationBodyMode;
  readonly response?: OperationBodyMode;
  readonly request_headers?: readonly string[];
  readonly response_headers?: readonly string[];
}

export type ErrorActionClass =
  | "retry"
  | "refresh"
  | "reconcile"
  | "fix_request"
  | "denied"
  | "target_missing"
  | "unavailable"
  | "incompatible"
  | "operator_repair";

export interface ManifestErrorEntry {
  readonly code: ErrorCode;
  readonly http_status: number;
  readonly action_class: ErrorActionClass;
  readonly retryable: boolean;
}

export interface OperationManifestDocument {
  readonly schema: "aquarium.operation-manifest/v1";
  readonly tool: "sorage";
  readonly api: typeof API_V1_BASE;
  readonly operations: readonly ManifestOperationEntry[];
  readonly errors: readonly ManifestErrorEntry[];
}

export interface DescribeApiEntry {
  readonly base: typeof API_V1_BASE;
  readonly contract: "openapi-3.1";
  readonly digest: string;
  readonly envelope: "sorage.envelope/v1";
}

export interface DescribeEventEntry {
  readonly mode: "poll";
  readonly scope: "tool";
  readonly operation: string;
  readonly marker: string;
}

export interface DescribeDocument {
  readonly schema: "aquarium.describe/v1";
  readonly tool: "sorage";
  readonly tool_version: string;
  readonly instance_id: string;
  readonly peer_check: "path-permissions";
  readonly api: readonly DescribeApiEntry[];
  readonly manifest: "/aquarium/v1/operations";
  readonly events: readonly DescribeEventEntry[];
  readonly required_headers: readonly string[];
  readonly capabilities: readonly string[];
  readonly content_origins: readonly string[];
}

export interface CatalogOperationDefinition extends ManifestOperationEntry {
  readonly routeGroup: RouteGroup;
  readonly summary: string;
  readonly tag: string;
  readonly cliTokenOnly?: boolean;
  readonly idempotencyScope?: IdempotencyScope;
  /** True when the HTTP route enforces covered zero-write read semantics (suppressing `logs/sorage.log`). */
  readonly zeroWrite?: boolean;
}

const PRE_ROW_VERSION: readonly OperationPrecondition[] = [{ in: "body", name: "expectedRowVersion" }];
const PRE_REVISION_AND_ROW_VERSION: readonly OperationPrecondition[] = [
  { in: "body", name: "expectedRevision" },
  { in: "body", name: "expectedRowVersion" },
];
const PRE_TARGET_REVISION_AND_ROW_VERSION: readonly OperationPrecondition[] = [
  { in: "body", name: "targetRevision" },
  { in: "body", name: "expectedRowVersion" },
];
const PRE_CONFIG_UPDATE: readonly OperationPrecondition[] = [
  { in: "header", name: "If-Match" },
  { in: "body", name: "expectedRevision" },
];
const IDEMPOTENCY_KEY_HEADER: readonly string[] = ["Idempotency-Key"];
const MEMO_IDEMPOTENCY_HEADERS: readonly string[] = ["Idempotency-Key", "Idempotency-Mode"];

/**
 * Normative route and request-shape catalog for EPIC-026 (all `/api/v1` routes,
 * including TASK-181 read-only zero-write Channel routes and TASK-182 zero-write
 * `GET /api/v1/changes`, plus route-less CLI-only `backup.restore`).
 */
export const OPERATION_CATALOG: readonly CatalogOperationDefinition[] = [
  // ---- Runtime & skeleton ---------------------------------------------------
  {
    id: "runtime.identity",
    method: "GET",
    path: "/health",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "skeleton",
    tag: "Runtime",
    summary: "Return installation identity and running daemon version.",
  },
  {
    id: "runtime.readiness",
    method: "GET",
    path: "/readiness",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "skeleton",
    tag: "Runtime",
    summary: "Return daemon readiness status.",
  },
  {
    id: "runtime.version",
    method: "GET",
    path: "/version",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "skeleton",
    tag: "Runtime",
    summary: "Return daemon binary name and version.",
  },
  {
    id: "runtime.status",
    method: "GET",
    path: "/runtime/status",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "config",
    tag: "Runtime",
    summary: "Return running daemon start time, bind address, and pending restart fields.",
  },
  {
    id: "runtime.changes",
    method: "GET",
    path: "/changes",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "ops",
    tag: "Runtime",
    summary: "Read deterministic zero-write per-domain change markers for polling clients.",
    zeroWrite: true,
  },
  {
    id: "runtime.reload",
    method: "POST",
    path: "/runtime/reload",
    class: "admin_config",
    remote: false,
    actor: "user",
    idempotency: "natural",
    body: "none",
    response: "json",
    routeGroup: "config",
    tag: "Runtime",
    summary: "Reload reloadable configuration settings from disk.",
  },
  {
    id: "runtime.restart",
    method: "POST",
    path: "/runtime/restart",
    class: "admin_config",
    remote: false,
    actor: "user",
    idempotency: "none",
    body: "none",
    response: "json",
    routeGroup: "config",
    tag: "Runtime",
    summary: "Initiate graceful daemon drain and restart.",
  },
  {
    id: "diagnostics.get",
    method: "GET",
    path: "/diagnostics",
    class: "local_only",
    remote: false,
    effects: ["active-probe"],
    body: "none",
    response: "json",
    routeGroup: "ops",
    tag: "Operations",
    summary: "Run local installation doctor checks (active probe; Mac-local only).",
  },
  {
    id: "session.exchange",
    method: "POST",
    path: "/session",
    class: "local_only",
    remote: false,
    body: "json",
    response: "json",
    routeGroup: "auth",
    tag: "Auth",
    summary: "Exchange one-time loopback Web secret for a browser session bearer token.",
  },
  {
    id: "token.rotate",
    method: "POST",
    path: "/token/rotate",
    class: "local_only",
    remote: false,
    body: "none",
    response: "json",
    routeGroup: "auth",
    tag: "Auth",
    summary: "Rotate the Installation API token and invalidate browser sessions.",
    cliTokenOnly: true,
  },

  // ---- Configuration --------------------------------------------------------
  {
    id: "config.get",
    method: "GET",
    path: "/config",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    response_headers: ["ETag"],
    routeGroup: "config",
    tag: "Configuration",
    summary: "Read current configuration snapshot, revision, and content-hash ETag.",
  },
  {
    id: "config.update",
    method: "PUT",
    path: "/config",
    class: "admin_config",
    remote: false,
    actor: "user",
    idempotency: "none",
    preconditions: PRE_CONFIG_UPDATE,
    body: "json",
    response: "json",
    request_headers: ["If-Match"],
    response_headers: ["ETag"],
    routeGroup: "config",
    tag: "Configuration",
    summary: "Update one typed configuration leaf fenced by If-Match ETag.",
  },
  {
    id: "config.validate",
    method: "POST",
    path: "/config/validate",
    class: "read",
    remote: false,
    body: "none",
    response: "json",
    routeGroup: "ops",
    tag: "Configuration",
    summary: "Validate the on-disk configuration file without mutating state.",
  },

  // ---- Vault & Backup -------------------------------------------------------
  {
    id: "vault.status",
    method: "GET",
    path: "/vault/status",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "ops",
    tag: "Vault",
    summary: "Read Vault marker, counts, sizes, and layout status.",
  },
  {
    id: "vault.verify",
    method: "POST",
    path: "/vault/verify",
    class: "read_with_effect",
    remote: false,
    idempotency: "natural",
    effects: ["active-probe"],
    body: "none",
    response: "json",
    routeGroup: "ops",
    tag: "Vault",
    summary: "Verify Vault layout and Artifact/content checksums.",
  },
  {
    id: "vault.move",
    method: "POST",
    path: "/vault/move",
    class: "local_only",
    remote: false,
    body: "json",
    response: "json",
    routeGroup: "ops",
    tag: "Vault",
    summary: "Relocate the Vault to a new local path.",
  },
  {
    id: "backup.status",
    method: "GET",
    path: "/backup/status",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "ops",
    tag: "Backup",
    summary: "Read backup schedule, run summaries, and repository size via side-effect-free read path.",
    zeroWrite: true,
  },
  {
    id: "backup.run",
    method: "POST",
    path: "/backup/run",
    class: "admin_config",
    remote: false,
    actor: "user",
    idempotency: "key-optional",
    effects: ["network"],
    body: "none",
    response: "json",
    request_headers: IDEMPOTENCY_KEY_HEADER,
    routeGroup: "ops",
    tag: "Backup",
    summary: "Run an immediate snapshot export, Git commit, and optional push.",
    idempotencyScope: "backup-run",
  },
  {
    id: "backup.verify",
    method: "POST",
    path: "/backup/verify",
    class: "read_with_effect",
    remote: false,
    idempotency: "natural",
    effects: ["active-probe"],
    body: "none",
    response: "json",
    routeGroup: "ops",
    tag: "Backup",
    summary: "Verify the current backup repository and snapshot integrity.",
  },
  {
    id: "backup.enable",
    method: "POST",
    path: "/backup/enable",
    class: "admin_config",
    remote: false,
    actor: "user",
    idempotency: "natural",
    body: "json",
    response: "json",
    routeGroup: "ops",
    tag: "Backup",
    summary: "Enable scheduled Git backups.",
  },
  {
    id: "backup.disable",
    method: "POST",
    path: "/backup/disable",
    class: "admin_config",
    remote: false,
    actor: "user",
    idempotency: "natural",
    body: "json",
    response: "json",
    routeGroup: "ops",
    tag: "Backup",
    summary: "Disable scheduled Git backups.",
  },
  {
    id: "backup.enable_push",
    method: "POST",
    path: "/backup/enable-push",
    class: "admin_config",
    remote: false,
    actor: "user",
    idempotency: "natural",
    body: "json",
    response: "json",
    routeGroup: "ops",
    tag: "Backup",
    summary: "Enable pushing backup commits to a configured remote and branch.",
  },
  {
    id: "backup.disable_push",
    method: "POST",
    path: "/backup/disable-push",
    class: "admin_config",
    remote: false,
    actor: "user",
    idempotency: "natural",
    body: "json",
    response: "json",
    routeGroup: "ops",
    tag: "Backup",
    summary: "Disable pushing backup commits to a remote.",
  },
  {
    id: "backup.restore",
    class: "local_only",
    remote: false,
    routeGroup: "cli-only",
    tag: "Backup",
    summary: "CLI-only backup restore (`sorage backup restore`); has no HTTP route.",
  },

  // ---- Projects -------------------------------------------------------------
  {
    id: "project.list",
    method: "GET",
    path: "/projects",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "project",
    tag: "Projects",
    summary: "List registered Projects (legacy unbounded bare array).",
  },
  {
    id: "project.get",
    method: "GET",
    path: "/projects/{id}",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "project",
    tag: "Projects",
    summary: "Read one registered Project and its bindings.",
  },
  {
    id: "project.create",
    method: "POST",
    path: "/projects",
    class: "local_only",
    remote: false,
    body: "json",
    response: "json",
    routeGroup: "project",
    tag: "Projects",
    summary: "Register a new Project with an initial local directory binding.",
  },
  {
    id: "project.rename",
    method: "PATCH",
    path: "/projects/{id}",
    class: "admin_config",
    remote: false,
    actor: "either",
    idempotency: "natural",
    body: "json",
    response: "json",
    routeGroup: "project",
    tag: "Projects",
    summary: "Rename a Project's display name while preserving its immutable slug.",
  },
  {
    id: "project.archive",
    method: "POST",
    path: "/projects/{id}/archive",
    class: "admin_config",
    remote: false,
    actor: "user",
    idempotency: "natural",
    body: "none",
    response: "json",
    routeGroup: "project",
    tag: "Projects",
    summary: "Archive a Project.",
  },
  {
    id: "project.unarchive",
    method: "POST",
    path: "/projects/{id}/unarchive",
    class: "admin_config",
    remote: false,
    actor: "user",
    idempotency: "natural",
    body: "none",
    response: "json",
    routeGroup: "project",
    tag: "Projects",
    summary: "Restore an archived Project to active status.",
  },
  {
    id: "project.bind",
    method: "POST",
    path: "/projects/{id}/bindings",
    class: "local_only",
    remote: false,
    body: "json",
    response: "json",
    routeGroup: "project",
    tag: "Projects",
    summary: "Add a local workspace directory binding to a Project.",
  },
  {
    id: "project.unbind",
    method: "DELETE",
    path: "/projects/{id}/bindings/{bindingId}",
    class: "local_only",
    remote: false,
    body: "json",
    response: "json",
    routeGroup: "project",
    tag: "Projects",
    summary: "Remove a local workspace directory binding from a Project.",
  },
  {
    id: "project.resolve",
    method: "POST",
    path: "/projects/resolve",
    class: "local_only",
    remote: false,
    body: "json",
    response: "json",
    routeGroup: "project",
    tag: "Projects",
    summary: "Resolve a local workspace path or slug to an acting Project or workspace.",
  },

  // ---- Handoff reads --------------------------------------------------------
  {
    id: "handoff.list",
    method: "GET",
    path: "/handoffs",
    class: "read",
    remote: true,
    actor: "either",
    body: "none",
    response: "json",
    routeGroup: "handoff-read",
    tag: "Handoffs",
    summary: "List inbox or outbox Handoffs using keyset cursor pagination.",
  },
  {
    id: "handoff.get",
    method: "GET",
    path: "/handoffs/{id}",
    class: "read",
    remote: true,
    actor: "either",
    body: "none",
    response: "json",
    routeGroup: "handoff-read",
    tag: "Handoffs",
    summary: "Read metadata and current status for one Handoff.",
  },
  {
    id: "handoff.artifact",
    method: "GET",
    path: "/handoffs/{id}/artifact",
    class: "read",
    remote: true,
    actor: "either",
    body: "none",
    response: "json",
    routeGroup: "handoff-read",
    tag: "Handoffs",
    summary: "Read current Artifact metadata for one Handoff.",
  },
  {
    id: "handoff.content",
    method: "GET",
    path: "/handoffs/{id}/artifact/content",
    class: "read_with_effect",
    remote: true,
    actor: "either",
    idempotency: "none",
    effects: ["first-fetch", "read-receipt"],
    body: "none",
    response: "stream",
    request_headers: ["Range", "If-Range"],
    response_headers: ["ETag", "Content-Range", "Accept-Ranges", "Content-Disposition"],
    routeGroup: "handoff-read",
    tag: "Handoffs",
    summary: "Stream current Artifact bytes and record first-fetch / read receipt.",
  },
  {
    id: "handoff.comment.get",
    method: "GET",
    path: "/handoffs/{id}/comment",
    class: "read",
    remote: true,
    actor: "either",
    body: "none",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Read the current recipient comment for a Handoff.",
  },
  {
    id: "handoff.review_note.get",
    method: "GET",
    path: "/handoffs/{id}/review-note",
    class: "read",
    remote: true,
    actor: "either",
    body: "none",
    response: "json",
    routeGroup: "handoff-read",
    tag: "Handoffs",
    summary: "Read the active Review Note for a Handoff.",
  },
  {
    id: "handoff.events",
    method: "GET",
    path: "/handoffs/{id}/events",
    class: "read",
    remote: true,
    actor: "either",
    body: "none",
    response: "json",
    routeGroup: "handoff-read",
    tag: "Handoffs",
    summary: "Read the bounded recent metadata timeline (up to 50 events) for a Handoff.",
  },

  // ---- Handoff creation & mutations -----------------------------------------
  {
    id: "handoff.import_path",
    method: "POST",
    path: "/handoffs/import-path",
    class: "local_only",
    remote: false,
    actor: "either",
    idempotency: "key-optional",
    body: "json",
    response: "json",
    request_headers: IDEMPOTENCY_KEY_HEADER,
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Create one or more Handoffs from a local file path or inline text (CLI token only).",
    cliTokenOnly: true,
    idempotencyScope: "send",
  },
  {
    id: "handoff.upload",
    method: "POST",
    path: "/handoffs/upload",
    class: "local_only",
    remote: false,
    actor: "user",
    idempotency: "key-optional",
    body: "stream",
    response: "json",
    request_headers: IDEMPOTENCY_KEY_HEADER,
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Create one or more Handoffs via multipart upload (loopback browser session only; Item 14 Option A).",
    idempotencyScope: "send",
  },
  {
    id: "handoff.artifact.reveal",
    method: "POST",
    path: "/handoffs/{id}/artifact/reveal",
    class: "local_only",
    remote: false,
    body: "none",
    response: "json",
    routeGroup: "handoff-read",
    tag: "Handoffs",
    summary: "Resolve a readable local path to a Handoff's current Artifact without recording a fetch.",
  },
  {
    id: "handoff.comment.set",
    method: "PUT",
    path: "/handoffs/{id}/comment",
    class: "action",
    remote: false,
    actor: "either",
    idempotency: "none",
    preconditions: PRE_REVISION_AND_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Set or update the recipient comment on a Handoff.",
  },
  {
    id: "handoff.processing.start",
    method: "POST",
    path: "/handoffs/{id}/processing/start",
    class: "action",
    remote: false,
    actor: "either",
    idempotency: "none",
    preconditions: PRE_REVISION_AND_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Mark recipient processing of a Handoff as in_progress.",
  },
  {
    id: "handoff.processing.complete",
    method: "POST",
    path: "/handoffs/{id}/processing/complete",
    class: "action",
    remote: false,
    actor: "either",
    idempotency: "none",
    preconditions: PRE_REVISION_AND_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Mark recipient processing of a Handoff as completed.",
  },
  {
    id: "handoff.review_note.set",
    method: "PUT",
    path: "/handoffs/{id}/review-note",
    class: "action",
    remote: false,
    actor: "either",
    idempotency: "none",
    preconditions: PRE_TARGET_REVISION_AND_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Set or update a Review Note requesting changes on a Handoff.",
  },
  {
    id: "handoff.review_note.withdraw",
    method: "POST",
    path: "/handoffs/{id}/review-note/withdraw",
    class: "action",
    remote: false,
    actor: "project",
    idempotency: "none",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Withdraw the current Review Note as the recipient Project.",
  },
  {
    id: "handoff.review_note.remove",
    method: "DELETE",
    path: "/handoffs/{id}/review-note",
    class: "destructive",
    remote: true,
    actor: "user",
    idempotency: "none",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Administratively remove the current Review Note as the local User.",
  },
  {
    id: "handoff.revise.upload",
    operation: "handoff.revise",
    method: "POST",
    path: "/handoffs/{id}/revise",
    shape: { content_type: "multipart/form-data", variant: "ReviseUpload" },
    class: "local_only",
    remote: false,
    actor: "either",
    idempotency: "key-optional",
    preconditions: PRE_ROW_VERSION,
    body: "stream",
    response: "json",
    request_headers: IDEMPOTENCY_KEY_HEADER,
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Revise a Handoff by streaming a multipart file upload.",
    idempotencyScope: "revise",
  },
  {
    id: "handoff.revise.path",
    operation: "handoff.revise",
    method: "POST",
    path: "/handoffs/{id}/revise",
    shape: { content_type: "application/json", variant: "ReviseByPath" },
    class: "local_only",
    remote: false,
    actor: "either",
    idempotency: "key-optional",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    request_headers: IDEMPOTENCY_KEY_HEADER,
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Revise a Handoff from a local filesystem path (CLI token only).",
    idempotencyScope: "revise",
  },
  {
    id: "handoff.revise.no_change",
    operation: "handoff.revise",
    method: "POST",
    path: "/handoffs/{id}/revise",
    shape: { content_type: "application/json", variant: "ReviseNoChange" },
    class: "action",
    remote: false,
    actor: "either",
    idempotency: "key-optional",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    request_headers: IDEMPOTENCY_KEY_HEADER,
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Resolve a Review Note without changing Artifact bytes.",
    idempotencyScope: "revise",
  },
  {
    id: "handoff.accept",
    method: "POST",
    path: "/handoffs/{id}/accept",
    class: "action",
    remote: true,
    actor: "either",
    idempotency: "none",
    preconditions: PRE_REVISION_AND_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Accept a Handoff at its observed Revision and Row Version.",
  },
  {
    id: "handoff.decline",
    method: "POST",
    path: "/handoffs/{id}/decline",
    class: "action",
    remote: true,
    actor: "either",
    idempotency: "none",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Decline a Handoff with a required reason.",
  },
  {
    id: "handoff.withdraw",
    method: "POST",
    path: "/handoffs/{id}/withdraw",
    class: "action",
    remote: false,
    actor: "either",
    idempotency: "none",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Withdraw an unfetched Handoff as sender or User.",
  },
  {
    id: "handoff.pin",
    method: "POST",
    path: "/handoffs/{id}/pin",
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "none",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Pin a Handoff.",
  },
  {
    id: "handoff.unpin",
    method: "POST",
    path: "/handoffs/{id}/unpin",
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "none",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Unpin a Handoff.",
  },
  {
    id: "handoff.archive",
    method: "POST",
    path: "/handoffs/{id}/archive",
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "none",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Archive a terminal Handoff.",
  },
  {
    id: "handoff.unarchive",
    method: "POST",
    path: "/handoffs/{id}/unarchive",
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "none",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Unarchive an archived Handoff.",
  },
  {
    id: "handoff.deletion_request",
    method: "POST",
    path: "/handoffs/{id}/deletion-request",
    class: "action",
    remote: true,
    actor: "either",
    idempotency: "none",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Request deletion of a terminal Handoff.",
  },
  {
    id: "handoff.deletion_approve",
    method: "POST",
    path: "/handoffs/{id}/deletion-approve",
    class: "destructive",
    remote: true,
    actor: "user",
    idempotency: "key-optional",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    request_headers: IDEMPOTENCY_KEY_HEADER,
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Approve deletion of a Handoff and remove its Artifact bytes.",
    idempotencyScope: "deletion-approve",
  },
  {
    id: "handoff.deletion_reject",
    method: "POST",
    path: "/handoffs/{id}/deletion-reject",
    class: "destructive",
    remote: true,
    actor: "user",
    idempotency: "none",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    routeGroup: "handoff-mutation",
    tag: "Handoffs",
    summary: "Reject a pending deletion request for a Handoff.",
  },

  // ---- Project Memos --------------------------------------------------------
  {
    id: "memo.list",
    method: "GET",
    path: "/memos",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "memo",
    tag: "Memos",
    summary: "List Project Memos with explicit scope, literal search, and keyset cursor pagination.",
  },
  {
    id: "memo.get",
    method: "GET",
    path: "/memos/{id}",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "memo",
    tag: "Memos",
    summary: "Read full metadata and body for one Project Memo.",
  },
  {
    id: "memo.add",
    operation: "memo.add",
    method: "POST",
    path: "/memos",
    shape: { content_type: "application/json", variant: "MemoAddJson" },
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "key-replay-only",
    body: "json",
    response: "json",
    request_headers: MEMO_IDEMPOTENCY_HEADERS,
    routeGroup: "memo",
    tag: "Memos",
    summary: "Create a Project Memo from a JSON request body.",
  },
  {
    id: "memo.add.multipart",
    operation: "memo.add",
    method: "POST",
    path: "/memos",
    shape: { content_type: "multipart/form-data", variant: "MemoAddMultipart" },
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "key-replay-only",
    body: "stream",
    response: "json",
    request_headers: MEMO_IDEMPOTENCY_HEADERS,
    routeGroup: "memo",
    tag: "Memos",
    summary: "Create a Project Memo with a streamed multipart body part.",
  },
  {
    id: "memo.update",
    operation: "memo.update",
    method: "PATCH",
    path: "/memos/{id}",
    shape: { content_type: "application/json", variant: "MemoUpdateJson" },
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "key-replay-only",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    request_headers: MEMO_IDEMPOTENCY_HEADERS,
    routeGroup: "memo",
    tag: "Memos",
    summary: "Update an open Project Memo from a JSON request body.",
  },
  {
    id: "memo.update.multipart",
    operation: "memo.update",
    method: "PATCH",
    path: "/memos/{id}",
    shape: { content_type: "multipart/form-data", variant: "MemoUpdateMultipart" },
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "key-replay-only",
    preconditions: PRE_ROW_VERSION,
    body: "stream",
    response: "json",
    request_headers: MEMO_IDEMPOTENCY_HEADERS,
    routeGroup: "memo",
    tag: "Memos",
    summary: "Update an open Project Memo with a streamed multipart body part.",
  },
  {
    id: "memo.done",
    method: "POST",
    path: "/memos/{id}/done",
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "key-replay-only",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    request_headers: MEMO_IDEMPOTENCY_HEADERS,
    routeGroup: "memo",
    tag: "Memos",
    summary: "Mark a Project Memo done.",
  },
  {
    id: "memo.dismiss",
    method: "POST",
    path: "/memos/{id}/dismiss",
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "key-replay-only",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    request_headers: MEMO_IDEMPOTENCY_HEADERS,
    routeGroup: "memo",
    tag: "Memos",
    summary: "Dismiss a Project Memo.",
  },
  {
    id: "memo.reopen",
    method: "POST",
    path: "/memos/{id}/reopen",
    class: "action",
    remote: true,
    actor: "user",
    idempotency: "key-replay-only",
    preconditions: PRE_ROW_VERSION,
    body: "json",
    response: "json",
    request_headers: MEMO_IDEMPOTENCY_HEADERS,
    routeGroup: "memo",
    tag: "Memos",
    summary: "Reopen a closed Project Memo.",
  },

  // ---- Channels (read-only, zero-write) -------------------------------------
  {
    id: "channel.list",
    method: "GET",
    path: "/channels",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "channel-read",
    tag: "Channels",
    summary: "List Channels with state filtering and opaque keyset cursor pagination (zero-write).",
    zeroWrite: true,
  },
  {
    id: "channel.get",
    method: "GET",
    path: "/channels/{channel}",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "channel-read",
    tag: "Channels",
    summary: "Read one Channel with its complete participant roster and message counts (zero-write).",
    zeroWrite: true,
  },
  {
    id: "channel.messages",
    method: "GET",
    path: "/channels/{channel}/messages",
    class: "read",
    remote: true,
    body: "none",
    response: "json",
    routeGroup: "channel-read",
    tag: "Channels",
    summary: "List Channel messages with complete untrusted bodies and sequence continuation (zero-write).",
    zeroWrite: true,
  },
] as const;

export interface CatalogHttpRoute {
  readonly method: HttpMethod;
  readonly apiPath: string;
  readonly fullPath: string;
  readonly operationId: string;
  readonly routeGroup: RouteGroup;
  readonly localOnly: boolean;
  readonly cliTokenOnly: boolean;
  readonly passiveReadAllowed: boolean;
  readonly zeroWrite: boolean;
  readonly actorQueryOnly: boolean;
  readonly idempotencyScope?: IdempotencyScope;
  readonly entries: readonly CatalogOperationDefinition[];
}

function buildCatalogHttpRoutes(): readonly CatalogHttpRoute[] {
  const byKey = new Map<string, CatalogOperationDefinition[]>();
  for (const entry of OPERATION_CATALOG) {
    if (entry.method === undefined || entry.path === undefined) continue;
    const key = `${entry.method} ${entry.path}`;
    const list = byKey.get(key);
    if (list === undefined) byKey.set(key, [entry]);
    else list.push(entry);
  }
  const routes: CatalogHttpRoute[] = [];
  for (const entries of byKey.values()) {
    const first = entries[0];
    if (first === undefined || first.method === undefined || first.path === undefined) continue;
    const operationId = entries.length === 1 ? first.id : (first.operation ?? first.id);
    const idempotencyScope = entries.find((entry) => entry.idempotencyScope !== undefined)?.idempotencyScope;
    const passiveReadAllowed = first.method === "GET" && entries.every((entry) => entry.class === "read");
    const zeroWrite = entries.every((entry) => entry.zeroWrite === true);
    // Bodyless routes whose actor comes strictly from query params (`as`/`asUser`):
    // checked synchronously in the request pipeline before handler dispatch or storage lookup.
    const actorQueryOnly =
      entries.every((entry) => entry.body === "none") &&
      (entries.some((entry) => entry.actor !== undefined) || operationId === "handoff.artifact.reveal");
    routes.push({
      method: first.method,
      apiPath: first.path,
      fullPath: `${API_V1_BASE}${first.path}`,
      operationId,
      routeGroup: first.routeGroup,
      localOnly: entries.every((entry) => entry.class === "local_only"),
      cliTokenOnly: entries.every((entry) => entry.cliTokenOnly === true),
      passiveReadAllowed,
      zeroWrite,
      actorQueryOnly,
      ...(idempotencyScope !== undefined ? { idempotencyScope } : {}),
      entries,
    });
  }
  return routes;
}

/** Deduplicated HTTP routes derived directly from `OPERATION_CATALOG`. */
export const CATALOG_HTTP_ROUTES: readonly CatalogHttpRoute[] = buildCatalogHttpRoutes();

const ROUTE_INDEX = new Map<string, CatalogHttpRoute>(
  CATALOG_HTTP_ROUTES.map((route) => [`${route.method} ${route.fullPath}`, route]),
);

/**
 * Resolves router-level metadata (`operationId`, `localOnly`, `cliTokenOnly`,
 * `passiveReadAllowed`, `zeroWrite`, `actorQueryOnly`, `idempotencyScope`)
 * from the single declarative catalog for one `/api/v1` route. Throws immediately if
 * a production route is missing from `OPERATION_CATALOG`.
 */
export function catalogRouteFlags(
  method: HttpMethod,
  fullPath: string,
): {
  operationId: string;
  localOnly?: boolean;
  cliTokenOnly?: boolean;
  passiveReadAllowed?: boolean;
  zeroWrite?: boolean;
  actorQueryOnly?: boolean;
  idempotencyScope?: IdempotencyScope;
} {
  const entry = ROUTE_INDEX.get(`${method} ${fullPath}`);
  if (entry === undefined) {
    throw new Error(`Route ${method} ${fullPath} is missing from OPERATION_CATALOG`);
  }
  return {
    operationId: entry.operationId,
    ...(entry.localOnly ? { localOnly: true } : {}),
    ...(entry.cliTokenOnly ? { cliTokenOnly: true } : {}),
    ...(entry.passiveReadAllowed ? { passiveReadAllowed: true } : {}),
    ...(entry.zeroWrite ? { zeroWrite: true } : {}),
    ...(entry.actorQueryOnly ? { actorQueryOnly: true } : {}),
    ...(entry.idempotencyScope !== undefined ? { idempotencyScope: entry.idempotencyScope } : {}),
  };
}

/**
 * Static per-code classification for all 76 symbolic error codes of `ERROR_CODES`
 * (ADR-0042, SVC-008, API-011, interfaces-and-operations §43.6).
 *
 * Typed strictly as `Record<ErrorCode, ...>` so TypeScript enforces exhaustive 1:1
 * coverage against `ERROR_CODES`, while `http_status` is derived directly from
 * `errorSpec(code).httpStatus`.
 */
const ERROR_CLASSIFICATION: Readonly<
  Record<ErrorCode, { readonly action_class: ErrorActionClass; readonly retryable: boolean }>
> = {
  // retry (4 safe unchanged transient retries)
  ARTIFACT_MATERIALIZING: { action_class: "retry", retryable: true },
  SERVICE_PAUSED: { action_class: "retry", retryable: true },
  BACKUP_IN_PROGRESS: { action_class: "retry", retryable: true },
  STORAGE_INSPECTION_UNAVAILABLE: { action_class: "retry", retryable: true },

  // refresh (20 state/version/cursor conflicts; never retryable)
  CONFIG_CONFLICT: { action_class: "refresh", retryable: false },
  PROJECT_ARCHIVED: { action_class: "refresh", retryable: false },
  PROJECT_UNBOUND: { action_class: "refresh", retryable: false },
  PROJECT_SLUG_CONFLICT: { action_class: "refresh", retryable: false },
  BINDING_DUPLICATE: { action_class: "refresh", retryable: false },
  PROCESSING_STATE_CONFLICT: { action_class: "refresh", retryable: false },
  ROW_VERSION_CONFLICT: { action_class: "refresh", retryable: false },
  REVISION_CONFLICT: { action_class: "refresh", retryable: false },
  REVIEW_NOTE_PRESENT: { action_class: "refresh", retryable: false },
  NO_REVIEW_NOTE: { action_class: "refresh", retryable: false },
  HANDOFF_TERMINAL: { action_class: "refresh", retryable: false },
  HANDOFF_NOT_TERMINAL: { action_class: "refresh", retryable: false },
  HANDOFF_ALREADY_FETCHED: { action_class: "refresh", retryable: false },
  HANDOFF_ARCHIVE_INVALID: { action_class: "refresh", retryable: false },
  HANDOFF_NOT_ARCHIVED: { action_class: "refresh", retryable: false },
  DELETION_ALREADY_REQUESTED: { action_class: "refresh", retryable: false },
  CURSOR_INVALID: { action_class: "refresh", retryable: false },
  MEMO_NOT_OPEN: { action_class: "refresh", retryable: false },
  CHN_CLOSED: { action_class: "refresh", retryable: false },
  EXCHANGE_CLAIM_CONFLICT: { action_class: "refresh", retryable: false },

  // reconcile (4 unknown-outcome / post-commit recovery codes; never blind-retryable)
  CONTENT_MATERIALIZING: { action_class: "reconcile", retryable: false },
  MEMO_REPLAY_UNAVAILABLE: { action_class: "reconcile", retryable: false },
  HANDOFF_REPLAY_UNAVAILABLE: { action_class: "reconcile", retryable: false },
  EXCHANGE_REPLAY_UNAVAILABLE: { action_class: "reconcile", retryable: false },

  // fix_request (18 caller/input/request validation failures)
  CONFIG_INVALID: { action_class: "fix_request", retryable: false },
  UNREGISTERED_RECIPIENT: { action_class: "fix_request", retryable: false },
  AMBIGUOUS_PROJECT: { action_class: "fix_request", retryable: false },
  SENDER_IDENTITY_DOWNGRADE: { action_class: "fix_request", retryable: false },
  VAULT_CONTAINMENT: { action_class: "fix_request", retryable: false },
  HANDOFF_INVALID_INPUT: { action_class: "fix_request", retryable: false },
  CONFIRMATION_REQUIRED: { action_class: "fix_request", retryable: false },
  METHOD_NOT_ALLOWED: { action_class: "fix_request", retryable: false },
  NO_CONTENT_CHANGE: { action_class: "fix_request", retryable: false },
  NO_CHANGE_LIMIT: { action_class: "fix_request", retryable: false },
  PINNED_DELETE_CONFIRMATION: { action_class: "fix_request", retryable: false },
  IDEMPOTENCY_CONFLICT: { action_class: "fix_request", retryable: false },
  ARTIFACT_TOO_LARGE: { action_class: "fix_request", retryable: false },
  MEMO_INVALID_INPUT: { action_class: "fix_request", retryable: false },
  MEMO_TOO_LARGE: { action_class: "fix_request", retryable: false },
  CHN_INVALID_INPUT: { action_class: "fix_request", retryable: false },
  CHN_TOO_LARGE: { action_class: "fix_request", retryable: false },
  EXCHANGE_INVALID_INPUT: { action_class: "fix_request", retryable: false },

  // denied (6 auth/host/actor/workspace refusals)
  FORBIDDEN_ACTOR: { action_class: "denied", retryable: false },
  USER_CONTEXT_REQUIRED: { action_class: "denied", retryable: false },
  HOST_NOT_ALLOWED: { action_class: "denied", retryable: false },
  UNAUTHENTICATED: { action_class: "denied", retryable: false },
  TOKEN_INVALID: { action_class: "denied", retryable: false },
  SOURCE_OUTSIDE_WORKSPACE: { action_class: "denied", retryable: false },

  // target_missing (8 missing/tombstoned entity codes)
  PROJECT_NOT_FOUND: { action_class: "target_missing", retryable: false },
  HANDOFF_NOT_FOUND: { action_class: "target_missing", retryable: false },
  NOT_FOUND: { action_class: "target_missing", retryable: false },
  HANDOFF_DELETED: { action_class: "target_missing", retryable: false },
  MEMO_NOT_FOUND: { action_class: "target_missing", retryable: false },
  CHN_NOT_FOUND: { action_class: "target_missing", retryable: false },
  CHN_MESSAGE_NOT_FOUND: { action_class: "target_missing", retryable: false },
  CHN_PARTICIPANT_NOT_FOUND: { action_class: "target_missing", retryable: false },

  // unavailable (3 service/material unavailability codes)
  NOT_INITIALIZED: { action_class: "unavailable", retryable: false },
  DAEMON_UNAVAILABLE: { action_class: "unavailable", retryable: false },
  EXCHANGE_MATERIAL_UNAVAILABLE: { action_class: "unavailable", retryable: false },

  // incompatible (2 unsupported schema version codes)
  VAULT_SCHEMA_UNSUPPORTED: { action_class: "incompatible", retryable: false },
  STORAGE_SCHEMA_UNSUPPORTED: { action_class: "incompatible", retryable: false },

  // operator_repair (11 integrity/environment/operator intervention codes)
  ARTIFACT_CORRUPTED: { action_class: "operator_repair", retryable: false },
  CONTENT_CORRUPTED: { action_class: "operator_repair", retryable: false },
  VAULT_INTEGRITY_ERROR: { action_class: "operator_repair", retryable: false },
  PORT_IN_USE: { action_class: "operator_repair", retryable: false },
  GIT_BACKUP_CONFLICT: { action_class: "operator_repair", retryable: false },
  GIT_AUTH_REQUIRED: { action_class: "operator_repair", retryable: false },
  RESTORE_TARGET_NOT_EMPTY: { action_class: "operator_repair", retryable: false },
  MEMO_FILE_READ_FAILED: { action_class: "operator_repair", retryable: false },
  STORAGE_INTEGRITY_ERROR: { action_class: "operator_repair", retryable: false },
  STORAGE_MIGRATION_REQUIRED: { action_class: "operator_repair", retryable: false },
  INTERNAL_ERROR: { action_class: "operator_repair", retryable: false },
};

/** Static 76-code error table derived from `ERROR_CODES`, `errorSpec`, and §43.6. */
export const ERROR_CATALOG: readonly ManifestErrorEntry[] = ERROR_CODES.map((code) => ({
  code,
  http_status: errorSpec(code).httpStatus,
  action_class: ERROR_CLASSIFICATION[code].action_class,
  retryable: ERROR_CLASSIFICATION[code].retryable,
}));

/** Projects one catalog entry strictly onto the closed Interface Set v1 §5.1/§5.2 keys (R1-34). */
function toManifestEntry(entry: CatalogOperationDefinition): ManifestOperationEntry {
  const projected: Record<string, unknown> = { id: entry.id };
  if (entry.operation !== undefined) projected.operation = entry.operation;
  if (entry.method !== undefined) projected.method = entry.method;
  if (entry.path !== undefined) projected.path = entry.path;
  if (entry.shape !== undefined) {
    projected.shape = {
      content_type: entry.shape.content_type,
      variant: entry.shape.variant,
    };
  }
  projected.class = entry.class;
  projected.remote = entry.remote;
  if (entry.actor !== undefined) projected.actor = entry.actor;
  if (entry.idempotency !== undefined) projected.idempotency = entry.idempotency;
  if (entry.preconditions !== undefined) {
    projected.preconditions = entry.preconditions.map((pre) => ({ in: pre.in, name: pre.name }));
  }
  if (entry.effects !== undefined) projected.effects = [...entry.effects];
  if (entry.body !== undefined) projected.body = entry.body;
  if (entry.response !== undefined) projected.response = entry.response;
  if (entry.request_headers !== undefined) projected.request_headers = [...entry.request_headers];
  if (entry.response_headers !== undefined) projected.response_headers = [...entry.response_headers];
  return projected as unknown as ManifestOperationEntry;
}

/**
 * Builds the raw `aquarium.operation-manifest/v1` document for `GET /aquarium/v1/operations`.
 * Contains ONLY the closed Interface Set v1 §5.1/§5.2 keys (no `digest`, no `sensitivity`).
 * `errors` publishes all 76 symbolic error codes with `code`, `http_status`, `action_class`,
 * and `retryable` (SVC-008, API-011, §43.6).
 */
export function buildOperationManifest(): OperationManifestDocument {
  return {
    schema: "aquarium.operation-manifest/v1",
    tool: "sorage",
    api: API_V1_BASE,
    operations: OPERATION_CATALOG.map(toManifestEntry),
    errors: ERROR_CATALOG.map((entry) => ({
      code: entry.code,
      http_status: entry.http_status,
      action_class: entry.action_class,
      retryable: entry.retryable,
    })),
  };
}

/** Extracts the lowercase media type before any `;` parameter, or `""` when absent/empty. */
export function parseMediaType(header: string | undefined): string {
  if (header === undefined) return "";
  const semi = header.indexOf(";");
  return (semi === -1 ? header : header.slice(0, semi)).trim().toLowerCase();
}

export type ParsedContentType =
  | { readonly kind: "absent" }
  | { readonly kind: "json"; readonly mediaType: "application/json" }
  | { readonly kind: "multipart"; readonly mediaType: "multipart/form-data" }
  | { readonly kind: "unsupported"; readonly raw: string };

/**
 * Classifies raw `Content-Type` header occurrence(s) for multi-shape routes (SVC-006).
 * Strictly distinguishes an omitted header (`absent`) from an explicitly present empty,
 * malformed (e.g. `; charset=utf-8`), duplicate, or unsupported media type (`unsupported`).
 */
export function classifyContentType(rawValues: readonly string[]): ParsedContentType {
  if (rawValues.length === 0) return { kind: "absent" };
  if (rawValues.length > 1) return { kind: "unsupported", raw: rawValues.join(", ") };
  const raw = rawValues[0] ?? "";
  const mediaType = parseMediaType(raw);
  if (mediaType === "application/json") return { kind: "json", mediaType };
  if (mediaType === "multipart/form-data") return { kind: "multipart", mediaType };
  return { kind: "unsupported", raw };
}

export type ReviseJsonVariant =
  | { readonly variant: "ReviseByPath"; readonly path: string; readonly allowExternalSource: boolean }
  | { readonly variant: "ReviseNoChange"; readonly reason: string };

/**
 * Strict mutually-exclusive shape classifier for JSON `POST /api/v1/handoffs/{id}/revise`
 * (SVC-006, §43.3):
 * - `ReviseByPath`: requires nonempty string `path`, allows optional boolean
 *   `allowExternalSource`, forbids `noChange` and `reason`.
 * - `ReviseNoChange`: requires literal `noChange: true` and nonempty string `reason`,
 *   forbids `path` and `allowExternalSource`.
 * Any body matching 0 shapes or indicating >1 shape fails closed with `422 CONFIG_INVALID`
 * before any effect.
 */
export function classifyReviseJsonBody(body: Record<string, unknown>): Result<ReviseJsonVariant, AppError> {
  const hasPathField = Object.hasOwn(body, "path");
  const hasAllowExternalField = Object.hasOwn(body, "allowExternalSource");
  const hasNoChangeField = Object.hasOwn(body, "noChange");
  const hasReasonField = Object.hasOwn(body, "reason");

  const indicatesByPath = hasPathField || hasAllowExternalField;
  const indicatesNoChange = hasNoChangeField || hasReasonField;

  if (indicatesByPath && indicatesNoChange) {
    return err(
      appError(
        "CONFIG_INVALID",
        "the revise request matches more than one declared shape (ReviseByPath and ReviseNoChange)",
        { matchedShapes: ["ReviseByPath", "ReviseNoChange"] },
      ),
    );
  }

  const matchesByPath =
    hasPathField &&
    typeof body.path === "string" &&
    body.path.trim() !== "" &&
    (!hasAllowExternalField || typeof body.allowExternalSource === "boolean") &&
    !indicatesNoChange;

  const matchesNoChange =
    body.noChange === true &&
    hasReasonField &&
    typeof body.reason === "string" &&
    body.reason.trim() !== "" &&
    !indicatesByPath;

  if (matchesByPath) {
    return ok({
      variant: "ReviseByPath",
      path: body.path as string,
      allowExternalSource: body.allowExternalSource === true,
    });
  }
  if (matchesNoChange) {
    return ok({
      variant: "ReviseNoChange",
      reason: body.reason as string,
    });
  }

  return err(
    appError(
      "CONFIG_INVALID",
      "the revise request matches no declared shape; supply ReviseByPath ({path, allowExternalSource?}) or ReviseNoChange ({noChange: true, reason})",
      { matchedShapes: [] },
    ),
  );
}
