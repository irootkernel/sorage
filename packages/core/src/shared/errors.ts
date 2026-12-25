/**
 * The typed error model and the symbolic error catalogue from section 15 and 16 of
 * interfaces-and-operations.md. The symbolic code is the primary machine contract;
 * HTTP status and exit code are derived mappings, never independent decisions.
 */
export const ERROR_CODES = [
  "NOT_INITIALIZED",
  "CONFIG_INVALID",
  "CONFIG_CONFLICT",
  "DAEMON_UNAVAILABLE",
  "PROJECT_NOT_FOUND",
  "PROJECT_ARCHIVED",
  "PROJECT_UNBOUND",
  "PROJECT_SLUG_CONFLICT",
  "BINDING_DUPLICATE",
  "UNREGISTERED_RECIPIENT",
  "AMBIGUOUS_PROJECT",
  "SENDER_IDENTITY_DOWNGRADE",
  "VAULT_CONTAINMENT",
  "HANDOFF_NOT_FOUND",
  "HANDOFF_INVALID_INPUT",
  "PROCESSING_STATE_CONFLICT",
  "FORBIDDEN_ACTOR",
  "USER_CONTEXT_REQUIRED",
  "CONFIRMATION_REQUIRED",
  "HOST_NOT_ALLOWED",
  "NOT_FOUND",
  "METHOD_NOT_ALLOWED",
  "UNAUTHENTICATED",
  "TOKEN_INVALID",
  "ROW_VERSION_CONFLICT",
  "REVISION_CONFLICT",
  "REVIEW_NOTE_PRESENT",
  "NO_REVIEW_NOTE",
  "NO_CONTENT_CHANGE",
  "NO_CHANGE_LIMIT",
  "HANDOFF_TERMINAL",
  "HANDOFF_NOT_TERMINAL",
  "HANDOFF_DELETED",
  "HANDOFF_ALREADY_FETCHED",
  "HANDOFF_ARCHIVE_INVALID",
  "HANDOFF_NOT_ARCHIVED",
  "DELETION_ALREADY_REQUESTED",
  "PINNED_DELETE_CONFIRMATION",
  "IDEMPOTENCY_CONFLICT",
  "CURSOR_INVALID",
  "ARTIFACT_TOO_LARGE",
  "ARTIFACT_MATERIALIZING",
  "ARTIFACT_CORRUPTED",
  "CONTENT_MATERIALIZING",
  "CONTENT_CORRUPTED",
  "SOURCE_OUTSIDE_WORKSPACE",
  "VAULT_INTEGRITY_ERROR",
  "VAULT_SCHEMA_UNSUPPORTED",
  "SERVICE_PAUSED",
  "PORT_IN_USE",
  "BACKUP_IN_PROGRESS",
  "GIT_BACKUP_CONFLICT",
  "GIT_AUTH_REQUIRED",
  "RESTORE_TARGET_NOT_EMPTY",
  "MEMO_FILE_READ_FAILED",
  "MEMO_NOT_FOUND",
  "MEMO_INVALID_INPUT",
  "MEMO_TOO_LARGE",
  "MEMO_NOT_OPEN",
  "MEMO_REPLAY_UNAVAILABLE",
  "HANDOFF_REPLAY_UNAVAILABLE",
  "STORAGE_SCHEMA_UNSUPPORTED",
  "STORAGE_INTEGRITY_ERROR",
  "STORAGE_INSPECTION_UNAVAILABLE",
  "CHN_NOT_FOUND",
  "CHN_MESSAGE_NOT_FOUND",
  "CHN_PARTICIPANT_NOT_FOUND",
  "CHN_INVALID_INPUT",
  "CHN_TOO_LARGE",
  "CHN_CLOSED",
  "EXCHANGE_INVALID_INPUT",
  "EXCHANGE_CLAIM_CONFLICT",
  "EXCHANGE_REPLAY_UNAVAILABLE",
  "EXCHANGE_MATERIAL_UNAVAILABLE",
  "INTERNAL_ERROR",
  "STORAGE_MIGRATION_REQUIRED",
] as const;

export type ErrorCode = (typeof ERROR_CODES)[number];

export interface AppError {
  code: ErrorCode;
  message: string;
  details?: Record<string, unknown>;
  cause?: unknown;
  /** Context-specific guidance; omitted callers retain the catalogue default. */
  recovery?: { suggestedCommand: string };
}

export interface ErrorSpec {
  code: ErrorCode;
  httpStatus: number;
  exitCode: number;
  recovery?: { suggestedCommand: string } | undefined;
}

/** Exit-code categories from section 16 of interfaces-and-operations.md. */
export const EXIT_USAGE = 2;
export const EXIT_INTERNAL = 1;

/**
 * The two listing failures a wait retries until its deadline (CLI-020,
 * CHN-007, CHN-012): expected storage contention on the read path and a
 * read-side record whose content is still materializing. Everything else —
 * corruption, missing state, bad cursors, configuration, internal errors —
 * fails the wait immediately.
 */
export function isRetryableWaitListingFailure(error: AppError): boolean {
  return error.code === "STORAGE_INSPECTION_UNAVAILABLE" || error.code === "CONTENT_MATERIALIZING";
}

const RECOVERY: Partial<Record<ErrorCode, string>> = {
  HANDOFF_REPLAY_UNAVAILABLE:
    "The original outcome is unknown; retain the original key, input, Installation and sender context without executing again",
  STORAGE_SCHEMA_UNSUPPORTED:
    "Retain the original send material and use a Sorage version supporting this storage layout",
  STORAGE_INTEGRITY_ERROR: "Retain the original send material and diagnose storage integrity before further inspection",
  STORAGE_INSPECTION_UNAVAILABLE:
    "Retain the original send material and inspect again only when a coherent read is available",
  MEMO_FILE_READ_FAILED: "Check the selected Memo body file path and read permissions",
  NOT_INITIALIZED: "sorage init",
  CONFIG_INVALID: "sorage config validate",
  CONFIG_CONFLICT: "Reload the configuration and retry",
  DAEMON_UNAVAILABLE: "sorage daemon start",
  PROJECT_NOT_FOUND: "sorage project list",
  PROJECT_ARCHIVED: "sorage project unarchive <project>",
  PROJECT_UNBOUND: "sorage project bind <project> --dir <path>",
  PROJECT_SLUG_CONFLICT: "sorage project show <project>",
  BINDING_DUPLICATE: "sorage project resolve --path <path>",
  UNREGISTERED_RECIPIENT: "sorage project add",
  AMBIGUOUS_PROJECT: "Pass --as <project-slug>, or remove the aliased binding",
  SENDER_IDENTITY_DOWNGRADE: "Bind the directory, or pass --allow-unregistered",
  VAULT_CONTAINMENT: "Choose a directory outside the Vault, or move the Vault with sorage vault move",
  HANDOFF_NOT_FOUND: "Verify the UUID with sorage inbox or sorage outbox",
  FORBIDDEN_ACTOR: "Run from the correct directory, or use --as or --as-user",
  USER_CONTEXT_REQUIRED: "Re-run with --as-user",
  CONFIRMATION_REQUIRED: "Re-run with --confirm",
  HOST_NOT_ALLOWED: "Reach the daemon as 127.0.0.1, localhost, or [::1] on the configured port",
  NOT_FOUND: "Check the endpoint path against the API catalog of interfaces-and-operations.md",
  METHOD_NOT_ALLOWED: "Use the documented method for this endpoint",
  UNAUTHENTICATED:
    "Present the Installation API token from state/api-token in Authorization: Bearer, or connect over run/daemon.sock",
  TOKEN_INVALID:
    "Re-read the Installation API token from state/api-token, or rotate it with sorage token rotate --as-user",
  ROW_VERSION_CONFLICT: "Re-read the Handoff and retry with the new Row Version",
  REVISION_CONFLICT: "Re-read the current Revision",
  HANDOFF_INVALID_INPUT:
    "Retain the proposal and supply positive observed Revision/Row Version values and valid comment text.",
  PROCESSING_STATE_CONFLICT: "Inspect current processing evidence; do not restart or repeat a completed transition.",
  REVIEW_NOTE_PRESENT: "Resolve the Note: sorage revise <handoff-id> --file <path>, or review withdraw / review remove",
  NO_REVIEW_NOTE: "Use revise --file <path>",
  NO_CONTENT_CHANGE: "Change the document, or resolve the Note with revise --no-change --reason",
  NO_CHANGE_LIMIT: "The next resolution MUST change content",
  HANDOFF_TERMINAL: "Create a superseding Handoff: sorage send --supersedes <handoff-id>",
  HANDOFF_NOT_TERMINAL: "Reach a terminal state first with accept, decline, or withdraw",
  HANDOFF_DELETED: "Use get or a listing with --include-deleted",
  HANDOFF_ALREADY_FETCHED: "Ask the recipient to decline, or supersede the Handoff",
  HANDOFF_ARCHIVE_INVALID: "Reach a terminal state first",
  HANDOFF_NOT_ARCHIVED: "Nothing to do; archivedAt is already null",
  DELETION_ALREADY_REQUESTED: "Wait for the User decision, or sorage delete reject <id> --as-user first",
  PINNED_DELETE_CONFIRMATION: "Re-run with --confirm-pinned <id>",
  IDEMPOTENCY_CONFLICT: "Use a new key, or replay the identical request",
  CURSOR_INVALID: "Restart the listing without --cursor",
  ARTIFACT_TOO_LARGE: "Reduce the file, or raise the limit deliberately",
  ARTIFACT_MATERIALIZING: "Retry; the next process start drains the intent",
  ARTIFACT_CORRUPTED: "sorage vault verify, then restore from backup",
  CONTENT_MATERIALIZING: "Retry; the next process start drains the intent",
  CONTENT_CORRUPTED: "sorage vault verify, then restore from backup",
  SOURCE_OUTSIDE_WORKSPACE: "Re-run with --allow-external-source",
  VAULT_INTEGRITY_ERROR: "sorage vault verify",
  VAULT_SCHEMA_UNSUPPORTED: "Upgrade Sorage; Sorage never downgrades a Vault",
  SERVICE_PAUSED: "Wait for that operation to finish, then retry",
  PORT_IN_USE: "Stop the other listener, or change server.port and restart",
  BACKUP_IN_PROGRESS: "Wait for the running backup to finish, then retry",
  GIT_BACKUP_CONFLICT: "Resolve the repository state manually",
  GIT_AUTH_REQUIRED: "Configure the credential helper or SSH key, then retry",
  RESTORE_TARGET_NOT_EMPTY: "Restore into a fresh installation",
  MEMO_NOT_FOUND: "Check the Memo UUID and optional Project assertion",
  MEMO_INVALID_INPUT: "Check Memo fields, Unicode, scope, and expected Row Version",
  MEMO_TOO_LARGE: "Reduce the Memo body or encoded request size",
  MEMO_NOT_OPEN: "Reopen the Memo explicitly before editing or changing its closing decision",
  MEMO_REPLAY_UNAVAILABLE: "The original outcome is unknown; do not automatically execute or replace the key",
  CHN_NOT_FOUND: "Verify the Channel name or UUID with sorage channel list",
  CHN_MESSAGE_NOT_FOUND: "Verify the sequence number with sorage channel messages <channel> --all",
  CHN_PARTICIPANT_NOT_FOUND:
    "Verify the handle with sorage channel show <channel>; a removed handle is re-added with sorage channel add",
  CHN_INVALID_INPUT: "Check the Channel name, handles, message kind, --to rule and bounds",
  CHN_TOO_LARGE: "Reduce the Channel body or encoded request size",
  CHN_CLOSED: "Reopen is not offered; use or create another Channel explicitly",
  EXCHANGE_INVALID_INPUT: "Check the Exchange operands and recorded limits",
  EXCHANGE_CLAIM_CONFLICT: "Inspect the current claim and use exchange join with the required authority",
  EXCHANGE_REPLAY_UNAVAILABLE:
    "Inspect Exchange recovery. Preserve the original operation ID and do not execute automatically",
  EXCHANGE_MATERIAL_UNAVAILABLE: "Ask the owning Project to restore access or share the material again",
  INTERNAL_ERROR:
    "Inspect meta.requestId in logs/sorage.log under the selected Sorage home (SORAGE_HOME, otherwise ~/.sorage). If no log was written, retain the request id and this output for diagnosis",
  STORAGE_MIGRATION_REQUIRED:
    "Run sorage backup run once (it opens and migrates the database and changes no Handoff, Memo or Channel data) or perform an intended MCP communication call such as memo_add or channel_post, then retry the read identically",
};

const HTTP_STATUS: Record<ErrorCode, number> = {
  HANDOFF_REPLAY_UNAVAILABLE: 409,
  STORAGE_SCHEMA_UNSUPPORTED: 422,
  STORAGE_INTEGRITY_ERROR: 409,
  STORAGE_INSPECTION_UNAVAILABLE: 503,
  MEMO_FILE_READ_FAILED: 500,
  NOT_INITIALIZED: 503,
  CONFIG_INVALID: 422,
  CONFIG_CONFLICT: 409,
  DAEMON_UNAVAILABLE: 503,
  PROJECT_NOT_FOUND: 404,
  PROJECT_ARCHIVED: 409,
  PROJECT_UNBOUND: 409,
  PROJECT_SLUG_CONFLICT: 409,
  BINDING_DUPLICATE: 409,
  UNREGISTERED_RECIPIENT: 422,
  AMBIGUOUS_PROJECT: 409,
  SENDER_IDENTITY_DOWNGRADE: 409,
  VAULT_CONTAINMENT: 422,
  HANDOFF_NOT_FOUND: 404,
  FORBIDDEN_ACTOR: 403,
  USER_CONTEXT_REQUIRED: 403,
  CONFIRMATION_REQUIRED: 422,
  HOST_NOT_ALLOWED: 421,
  NOT_FOUND: 404,
  METHOD_NOT_ALLOWED: 405,
  UNAUTHENTICATED: 401,
  TOKEN_INVALID: 401,
  ROW_VERSION_CONFLICT: 409,
  REVISION_CONFLICT: 409,
  HANDOFF_INVALID_INPUT: 422,
  PROCESSING_STATE_CONFLICT: 409,
  REVIEW_NOTE_PRESENT: 409,
  NO_REVIEW_NOTE: 409,
  NO_CONTENT_CHANGE: 422,
  NO_CHANGE_LIMIT: 409,
  HANDOFF_TERMINAL: 409,
  HANDOFF_NOT_TERMINAL: 409,
  HANDOFF_DELETED: 409,
  HANDOFF_ALREADY_FETCHED: 409,
  HANDOFF_ARCHIVE_INVALID: 409,
  HANDOFF_NOT_ARCHIVED: 409,
  DELETION_ALREADY_REQUESTED: 409,
  PINNED_DELETE_CONFIRMATION: 422,
  IDEMPOTENCY_CONFLICT: 409,
  CURSOR_INVALID: 422,
  ARTIFACT_TOO_LARGE: 413,
  ARTIFACT_MATERIALIZING: 409,
  ARTIFACT_CORRUPTED: 409,
  CONTENT_MATERIALIZING: 409,
  CONTENT_CORRUPTED: 409,
  SOURCE_OUTSIDE_WORKSPACE: 403,
  VAULT_INTEGRITY_ERROR: 409,
  VAULT_SCHEMA_UNSUPPORTED: 409,
  SERVICE_PAUSED: 423,
  PORT_IN_USE: 409,
  BACKUP_IN_PROGRESS: 409,
  GIT_BACKUP_CONFLICT: 409,
  GIT_AUTH_REQUIRED: 409,
  RESTORE_TARGET_NOT_EMPTY: 409,
  MEMO_NOT_FOUND: 404,
  MEMO_INVALID_INPUT: 422,
  MEMO_TOO_LARGE: 413,
  MEMO_NOT_OPEN: 409,
  MEMO_REPLAY_UNAVAILABLE: 409,
  CHN_NOT_FOUND: 404,
  CHN_MESSAGE_NOT_FOUND: 404,
  CHN_PARTICIPANT_NOT_FOUND: 404,
  CHN_INVALID_INPUT: 422,
  CHN_TOO_LARGE: 413,
  CHN_CLOSED: 409,
  EXCHANGE_INVALID_INPUT: 422,
  EXCHANGE_CLAIM_CONFLICT: 409,
  EXCHANGE_REPLAY_UNAVAILABLE: 409,
  EXCHANGE_MATERIAL_UNAVAILABLE: 409,
  INTERNAL_ERROR: 500,
  STORAGE_MIGRATION_REQUIRED: 422,
};

const EXIT_CODE: Record<ErrorCode, number> = {
  HANDOFF_REPLAY_UNAVAILABLE: 75,
  STORAGE_SCHEMA_UNSUPPORTED: 78,
  STORAGE_INTEGRITY_ERROR: 73,
  STORAGE_INSPECTION_UNAVAILABLE: 75,
  MEMO_FILE_READ_FAILED: 73,
  MEMO_NOT_FOUND: 66,
  MEMO_INVALID_INPUT: 64,
  MEMO_TOO_LARGE: 65,
  MEMO_NOT_OPEN: 65,
  MEMO_REPLAY_UNAVAILABLE: 75,
  CHN_NOT_FOUND: 66,
  CHN_MESSAGE_NOT_FOUND: 66,
  CHN_PARTICIPANT_NOT_FOUND: 66,
  CHN_INVALID_INPUT: 64,
  CHN_TOO_LARGE: 65,
  CHN_CLOSED: 65,
  EXCHANGE_INVALID_INPUT: 64,
  EXCHANGE_CLAIM_CONFLICT: 75,
  EXCHANGE_REPLAY_UNAVAILABLE: 75,
  EXCHANGE_MATERIAL_UNAVAILABLE: 66,
  INTERNAL_ERROR: 1,
  STORAGE_MIGRATION_REQUIRED: 78,
  AMBIGUOUS_PROJECT: 64,
  VAULT_CONTAINMENT: 64,
  CONFIRMATION_REQUIRED: 64,
  PINNED_DELETE_CONFIRMATION: 64,
  CURSOR_INVALID: 64,
  PROJECT_ARCHIVED: 65,
  PROJECT_UNBOUND: 65,
  PROJECT_SLUG_CONFLICT: 65,
  BINDING_DUPLICATE: 65,
  UNREGISTERED_RECIPIENT: 65,
  SENDER_IDENTITY_DOWNGRADE: 65,
  NO_REVIEW_NOTE: 65,
  NO_CONTENT_CHANGE: 65,
  NO_CHANGE_LIMIT: 65,
  HANDOFF_TERMINAL: 65,
  HANDOFF_NOT_TERMINAL: 65,
  HANDOFF_DELETED: 65,
  HANDOFF_ALREADY_FETCHED: 65,
  HANDOFF_ARCHIVE_INVALID: 65,
  HANDOFF_NOT_ARCHIVED: 65,
  ARTIFACT_TOO_LARGE: 65,
  CONTENT_CORRUPTED: 73,
  PROJECT_NOT_FOUND: 66,
  HANDOFF_NOT_FOUND: 66,
  DAEMON_UNAVAILABLE: 69,
  VAULT_INTEGRITY_ERROR: 73,
  ARTIFACT_CORRUPTED: 73,
  CONFIG_CONFLICT: 75,
  ROW_VERSION_CONFLICT: 75,
  REVISION_CONFLICT: 75,
  HANDOFF_INVALID_INPUT: 64,
  PROCESSING_STATE_CONFLICT: 75,
  REVIEW_NOTE_PRESENT: 75,
  IDEMPOTENCY_CONFLICT: 75,
  DELETION_ALREADY_REQUESTED: 75,
  ARTIFACT_MATERIALIZING: 75,
  CONTENT_MATERIALIZING: 75,
  SERVICE_PAUSED: 75,
  PORT_IN_USE: 75,
  GIT_BACKUP_CONFLICT: 75,
  BACKUP_IN_PROGRESS: 75,
  RESTORE_TARGET_NOT_EMPTY: 75,
  FORBIDDEN_ACTOR: 77,
  USER_CONTEXT_REQUIRED: 77,
  HOST_NOT_ALLOWED: 77,
  NOT_FOUND: 64,
  METHOD_NOT_ALLOWED: 64,
  UNAUTHENTICATED: 77,
  TOKEN_INVALID: 77,
  SOURCE_OUTSIDE_WORKSPACE: 77,
  GIT_AUTH_REQUIRED: 77,
  NOT_INITIALIZED: 78,
  CONFIG_INVALID: 78,
  VAULT_SCHEMA_UNSUPPORTED: 78,
};

/** The full published specification for one symbolic error code. */
export function errorSpec(code: ErrorCode): ErrorSpec {
  const recovery = RECOVERY[code];
  return {
    code,
    httpStatus: HTTP_STATUS[code],
    exitCode: EXIT_CODE[code],
    recovery: recovery === undefined ? undefined : { suggestedCommand: recovery },
  };
}

/** Constructs a typed application error. */
export function appError(
  code: ErrorCode,
  message: string,
  details?: Record<string, unknown>,
  cause?: unknown,
): AppError {
  return details === undefined && cause === undefined
    ? { code, message }
    : { code, message, ...(details !== undefined ? { details } : {}), ...(cause !== undefined ? { cause } : {}) };
}

export type Result<T, E = AppError> = { ok: true; value: T } | { ok: false; error: E };

export function ok<T>(value: T): Result<T, never> {
  return { ok: true, value };
}

export function err<E>(error: E): Result<never, E> {
  return { ok: false, error };
}
