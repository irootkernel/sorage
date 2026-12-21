import { createHash } from "node:crypto";
import { CONTEXT_REF_PATTERN, MAX_CONTEXT_REF_BYTES, MAX_CONTEXT_REFS } from "@sorage/core";
import { API_V1_BASE, CATALOG_HTTP_ROUTES, type CatalogHttpRoute, type DescribeDocument } from "./operation-catalog";

/**
 * Deterministic OpenAPI 3.1 document builder for Sorage `/api/v1` (ADR-0042,
 * SVC-004, SVC-005, SVC-006, SVC-007, interfaces-and-operations §43.4–§43.7).
 *
 * Every `/api/v1` path and operation is derived directly from `CATALOG_HTTP_ROUTES`
 * so the daemon router, `GET /aquarium/v1/operations`, and the tracked
 * `docs/specs/schemas/openapi-v1.json` share one source of truth.
 */

export type FieldSensitivity = "remote_safe" | "remote_untrusted_text" | "mac_only";

type JsonObject = Record<string, unknown>;

function prop(schema: JsonObject, sensitivity: FieldSensitivity): JsonObject {
  return { ...schema, "x-aquarium-sensitivity": sensitivity };
}

function envelopeSchema(dataSchema: JsonObject, extra?: JsonObject): JsonObject {
  return {
    type: "object",
    required: ["ok", "data", "meta"],
    additionalProperties: false,
    properties: {
      ok: { const: true, "x-aquarium-sensitivity": "remote_safe" },
      data: dataSchema,
      meta: { $ref: "#/components/schemas/EnvelopeMeta" },
    },
    ...(extra ?? {}),
  };
}

function jsonResponse(description: string, schema: JsonObject, headers?: JsonObject): JsonObject {
  return {
    description,
    ...(headers !== undefined ? { headers } : {}),
    content: {
      "application/json": { schema },
    },
  };
}

function pathParam(name: string, description: string): JsonObject {
  return {
    name,
    in: "path",
    required: true,
    description,
    schema: { type: "string", minLength: 1 },
  };
}

function queryParam(name: string, description: string, schema: JsonObject, required = false): JsonObject {
  return {
    name,
    in: "query",
    required,
    description,
    schema,
  };
}

function headerParam(name: string, description: string, schema: JsonObject, required = false): JsonObject {
  return {
    name,
    in: "header",
    required,
    description,
    schema,
  };
}

const ACTOR_QUERY_PARAMS: readonly JsonObject[] = [
  queryParam("as", "Acting registered Project slug (mirrors CLI --as).", { type: "string" }),
  queryParam("asUser", "Assert the local User actor context (mirrors CLI --as-user).", { type: "boolean" }),
];

const IDEMPOTENCY_KEY_PARAM = headerParam(
  "Idempotency-Key",
  "Optional idempotency key (lowercase canonical UUID recommended).",
  { type: "string", minLength: 1 },
);

/** Canonical lowercase hyphenated UUID pattern matching `isCanonicalUuid` / `isMemoUuid`. */
const CANONICAL_UUID_PATTERN = "^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$";

const CONTEXT_REF_STRING_SCHEMA: JsonObject = {
  type: "string",
  maxLength: MAX_CONTEXT_REF_BYTES,
  pattern: CONTEXT_REF_PATTERN.source,
};

const CONTEXT_REFS_REQUEST_SCHEMA: JsonObject = {
  type: "array",
  maxItems: MAX_CONTEXT_REFS,
  items: CONTEXT_REF_STRING_SCHEMA,
  description:
    "Optional explicit Aquarium correlation references (at most 16 pre-dedup, each <=256 UTF-8 bytes matching CTX-001; empty array allowed).",
};

const CONTEXT_REFS_RESPONSE_SCHEMA: JsonObject = prop(
  {
    type: "array",
    maxItems: MAX_CONTEXT_REFS,
    items: CONTEXT_REF_STRING_SCHEMA,
    description:
      "Persisted Aquarium correlation references returned verbatim (R3-09: Sorage never filters foreign handle prefixes; Gul publicContextRefs is the single browser handle boundary).",
  },
  "remote_safe",
);

const MEMO_IDEMPOTENCY_PARAMS: readonly JsonObject[] = [
  headerParam(
    "Idempotency-Key",
    "Canonical lowercase UUID idempotency key (required when Idempotency-Mode is replay-only).",
    { type: "string", format: "uuid", pattern: CANONICAL_UUID_PATTERN },
  ),
  headerParam(
    "Idempotency-Mode",
    "Execution mode for key-replay-only Memo mutations: omit or 'execute' to execute; 'replay-only' to recover an unknown outcome without executing.",
    { type: "string", enum: ["execute", "replay-only"] },
  ),
];

const ETAG_RESPONSE_HEADER: JsonObject = {
  ETag: {
    description: "SHA-256 content-hash ETag (`sha256:<hex>` for configuration, quoted hex for Artifact bytes).",
    schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" },
  },
};

function buildComponentSchemas(): JsonObject {
  const backupRunRowRef = { $ref: "#/components/schemas/BackupRunRow" };
  const nullableBackupRunRow = { anyOf: [backupRunRowRef, { type: "null" }] };

  return {
    EnvelopeMeta: {
      type: "object",
      required: ["requestId"],
      additionalProperties: false,
      properties: {
        requestId: prop({ type: "string" }, "mac_only"),
      },
    },
    ErrorEnvelope: {
      type: "object",
      required: ["ok", "error", "meta"],
      additionalProperties: false,
      properties: {
        ok: { const: false, "x-aquarium-sensitivity": "remote_safe" },
        error: {
          type: "object",
          required: ["code", "message"],
          properties: {
            code: prop({ type: "string" }, "remote_safe"),
            message: prop({ type: "string" }, "mac_only"),
            details: prop({ type: ["object", "null"] }, "mac_only"),
            recovery: prop({ type: ["object", "null"] }, "mac_only"),
          },
        },
        meta: { $ref: "#/components/schemas/EnvelopeMeta" },
      },
    },

    // ---- Runtime & Skeleton -------------------------------------------------
    RuntimeIdentityData: {
      type: "object",
      required: ["installationId", "version"],
      additionalProperties: false,
      properties: {
        installationId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        version: prop({ type: "string" }, "remote_safe"),
      },
    },
    RuntimeReadinessData: {
      type: "object",
      required: ["ready"],
      additionalProperties: false,
      properties: {
        ready: prop({ type: "boolean" }, "remote_safe"),
      },
    },
    RuntimeVersionData: {
      type: "object",
      required: ["daemon", "version"],
      additionalProperties: false,
      properties: {
        daemon: prop({ type: "string" }, "remote_safe"),
        version: prop({ type: "string" }, "remote_safe"),
      },
    },
    RuntimeStatusData: {
      type: "object",
      required: ["startedAt", "host", "port", "restartRequired"],
      additionalProperties: false,
      properties: {
        startedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        host: prop({ type: "string" }, "mac_only"),
        port: prop({ type: "integer" }, "mac_only"),
        restartRequired: prop({ type: "array", items: { type: "string" } }, "remote_safe"),
      },
    },
    RuntimeChangesData: {
      type: "object",
      required: ["epoch", "marker", "domains"],
      additionalProperties: false,
      properties: {
        epoch: prop({ type: "string", format: "uuid" }, "remote_safe"),
        marker: prop({ type: "string", pattern: "^[0-9a-f]{64}$" }, "remote_safe"),
        domains: prop(
          {
            type: "object",
            required: ["handoffs", "memos", "channels"],
            additionalProperties: false,
            properties: {
              handoffs: prop({ type: "string", pattern: "^[0-9a-f]{64}$" }, "remote_safe"),
              memos: prop({ type: "string", pattern: "^[0-9a-f]{64}$" }, "remote_safe"),
              channels: prop({ type: "string", pattern: "^[0-9a-f]{64}$" }, "remote_safe"),
            },
          },
          "remote_safe",
        ),
      },
    },
    RuntimeReloadData: {
      type: "object",
      required: ["applied", "restartRequired"],
      properties: {
        applied: { type: "array", items: { type: "string" } },
        restartRequired: { type: "array", items: { type: "string" } },
      },
    },
    RuntimeRestartData: {
      type: "object",
      required: ["restarting"],
      properties: {
        restarting: { const: true },
      },
    },

    // ---- Auth ---------------------------------------------------------------
    SessionExchangeRequest: {
      type: "object",
      required: ["secret"],
      properties: {
        secret: { type: "string", minLength: 1 },
      },
    },
    SessionExchangeData: {
      type: "object",
      required: ["token", "tokenType"],
      properties: {
        token: { type: "string" },
        tokenType: { const: "session" },
      },
    },
    TokenRotateData: {
      type: "object",
      required: ["rotated"],
      properties: {
        rotated: { const: true },
      },
    },

    // ---- Configuration ------------------------------------------------------
    ConfigurationObject: {
      type: "object",
      required: [
        "schemaVersion",
        "configRevision",
        "installationId",
        "vault",
        "server",
        "handoff",
        "artifact",
        "gitBackup",
        "ui",
        "logging",
        "gc",
      ],
      properties: {
        schemaVersion: prop({ type: "integer", const: 1 }, "remote_safe"),
        configRevision: prop({ type: "integer", minimum: 0 }, "remote_safe"),
        installationId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        vault: {
          type: "object",
          required: ["path", "importMode"],
          properties: {
            path: prop({ type: "string" }, "mac_only"),
            importMode: prop({ const: "copy" }, "remote_safe"),
          },
        },
        server: {
          type: "object",
          required: ["host", "port", "autoStart", "openBrowserOnStart"],
          properties: {
            host: prop({ type: "string", enum: ["127.0.0.1", "::1"] }, "mac_only"),
            port: prop({ type: "integer" }, "mac_only"),
            autoStart: prop({ type: "boolean" }, "remote_safe"),
            openBrowserOnStart: prop({ type: "boolean" }, "remote_safe"),
          },
        },
        handoff: prop(
          {
            type: "object",
            required: ["allowUnregisteredSenders", "requireRegisteredRecipient", "inboxMarker"],
            properties: {
              allowUnregisteredSenders: prop({ type: "boolean" }, "remote_safe"),
              requireRegisteredRecipient: prop({ const: true }, "remote_safe"),
              inboxMarker: prop({ type: "boolean" }, "remote_safe"),
            },
          },
          "remote_safe",
        ),
        artifact: prop(
          {
            type: "object",
            required: ["maxBytes", "externalSourcePolicy", "verifyChecksumOnFetch"],
            properties: {
              maxBytes: prop({ type: "integer" }, "remote_safe"),
              externalSourcePolicy: prop(
                { type: "string", enum: ["workspace_only", "workspace_or_explicit"] },
                "remote_safe",
              ),
              verifyChecksumOnFetch: prop({ type: "boolean" }, "remote_safe"),
            },
          },
          "remote_safe",
        ),
        gitBackup: {
          type: "object",
          required: ["enabled", "schedule", "commit", "push", "largeArtifactWarningBytes", "snapshot"],
          properties: {
            enabled: prop({ type: "boolean" }, "remote_safe"),
            schedule: prop(
              {
                type: "object",
                required: ["type", "at", "timezone", "catchUpAfterMissedRun"],
                properties: {
                  type: prop({ const: "daily" }, "remote_safe"),
                  at: prop({ type: "string" }, "remote_safe"),
                  timezone: prop({ type: "string" }, "remote_safe"),
                  catchUpAfterMissedRun: prop({ type: "boolean" }, "remote_safe"),
                },
              },
              "remote_safe",
            ),
            commit: {
              type: "object",
              required: ["messageTemplate"],
              properties: {
                messageTemplate: prop({ type: "string" }, "remote_untrusted_text"),
              },
            },
            push: {
              type: "object",
              required: ["enabled", "remote", "branch"],
              properties: {
                enabled: prop({ type: "boolean" }, "remote_safe"),
                remote: prop({ type: "string" }, "mac_only"),
                branch: prop({ type: "string" }, "remote_safe"),
              },
            },
            largeArtifactWarningBytes: prop({ type: "integer" }, "remote_safe"),
            snapshot: prop(
              {
                type: "object",
                required: ["redactWorkspacePaths"],
                properties: {
                  redactWorkspacePaths: prop({ type: "boolean" }, "remote_safe"),
                },
              },
              "remote_safe",
            ),
          },
        },
        ui: prop(
          {
            type: "object",
            required: ["defaultPageSize", "showArchivedByDefault", "timezone"],
            properties: {
              defaultPageSize: prop({ type: "integer" }, "remote_safe"),
              showArchivedByDefault: prop({ type: "boolean" }, "remote_safe"),
              timezone: prop({ type: ["string", "null"] }, "remote_safe"),
            },
          },
          "remote_safe",
        ),
        logging: prop(
          {
            type: "object",
            required: ["level", "includeFullPaths", "rotation"],
            properties: {
              level: prop({ type: "string", enum: ["debug", "info", "warn", "error"] }, "remote_safe"),
              includeFullPaths: prop({ type: "boolean" }, "remote_safe"),
              rotation: prop(
                {
                  type: "object",
                  required: ["maxBytes", "maxFiles"],
                  properties: {
                    maxBytes: prop({ type: "integer" }, "remote_safe"),
                    maxFiles: prop({ type: "integer" }, "remote_safe"),
                  },
                },
                "remote_safe",
              ),
            },
          },
          "remote_safe",
        ),
        gc: prop(
          {
            type: "object",
            required: ["graceHours"],
            properties: {
              graceHours: prop({ type: "integer" }, "remote_safe"),
            },
          },
          "remote_safe",
        ),
      },
    },
    ConfigSnapshotData: {
      type: "object",
      required: ["config", "yaml", "etag", "configRevision", "configFile"],
      additionalProperties: false,
      properties: {
        config: { $ref: "#/components/schemas/ConfigurationObject" },
        yaml: prop({ type: "string" }, "mac_only"),
        etag: prop({ type: "string" }, "remote_safe"),
        configRevision: prop({ type: "integer", minimum: 0 }, "remote_safe"),
        configFile: prop({ type: "string" }, "mac_only"),
      },
    },
    ConfigUpdateRequest: {
      type: "object",
      required: ["key", "value"],
      properties: {
        key: { type: "string", minLength: 1 },
        value: { type: "string" },
        expectedRevision: { type: "integer", minimum: 0 },
      },
    },
    ConfigUpdateData: {
      type: "object",
      required: ["key", "configRevision", "etag"],
      properties: {
        key: { type: "string" },
        value: {},
        configRevision: { type: "integer", minimum: 0 },
        etag: { type: "string" },
      },
    },
    ConfigValidateData: {
      type: "object",
      required: ["valid", "path"],
      properties: {
        valid: { const: true },
        path: prop({ type: "string" }, "mac_only"),
      },
    },

    // ---- Vault & Backup -----------------------------------------------------
    VaultMarker: {
      type: "object",
      required: ["type", "schemaVersion", "installationId", "createdAt"],
      additionalProperties: false,
      properties: {
        type: prop({ const: "sorage-vault" }, "remote_safe"),
        schemaVersion: prop({ type: "integer" }, "remote_safe"),
        installationId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
      },
    },
    VaultStatusData: {
      type: "object",
      required: ["path", "marker", "layoutProblems", "counts", "sizes"],
      additionalProperties: false,
      properties: {
        path: prop({ type: "string" }, "mac_only"),
        marker: { $ref: "#/components/schemas/VaultMarker" },
        layoutProblems: prop({ type: "array", items: { type: "string" } }, "mac_only"),
        counts: {
          type: "object",
          required: ["artifacts", "stagedFiles", "pendingIntents"],
          additionalProperties: false,
          properties: {
            artifacts: prop({ type: "integer", minimum: 0 }, "remote_safe"),
            stagedFiles: prop({ type: "integer", minimum: 0 }, "remote_safe"),
            pendingIntents: prop({ type: "integer", minimum: 0 }, "remote_safe"),
          },
        },
        sizes: {
          type: "object",
          required: ["artifactsBytes", "stagingBytes"],
          additionalProperties: false,
          properties: {
            artifactsBytes: prop({ type: "integer", minimum: 0 }, "remote_safe"),
            stagingBytes: prop({ type: "integer", minimum: 0 }, "remote_safe"),
          },
        },
      },
    },
    VaultVerifyData: {
      type: "object",
      required: ["findings", "checked"],
      properties: {
        findings: prop({ type: "array", items: { type: "string" } }, "mac_only"),
        checked: {
          type: "object",
          required: ["artifacts", "recordedArtifacts", "stagedFiles", "contentRecords"],
          properties: {
            artifacts: { type: "integer" },
            recordedArtifacts: { type: "integer" },
            stagedFiles: { type: "integer" },
            contentRecords: { type: "integer" },
          },
        },
      },
    },
    VaultMoveRequest: {
      type: "object",
      required: ["to", "asUser"],
      properties: {
        to: { type: "string", minLength: 1 },
        asUser: { const: true },
      },
    },
    BackupRunRow: {
      type: "object",
      required: [
        "id",
        "triggeredBy",
        "startedAt",
        "finishedAt",
        "outcome",
        "snapshotOutcome",
        "commitOutcome",
        "pushOutcome",
        "commitSha",
        "failureCode",
        "failureMessage",
      ],
      additionalProperties: false,
      properties: {
        id: prop({ type: "string" }, "remote_safe"),
        triggeredBy: prop({ type: "string", enum: ["manual", "scheduled", "catch-up"] }, "remote_safe"),
        startedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        finishedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
        outcome: prop({ type: "string", enum: ["success", "no-change", "failure"] }, "remote_safe"),
        snapshotOutcome: prop({ type: "string", enum: ["success", "skipped", "failure"] }, "remote_safe"),
        commitOutcome: prop({ type: "string", enum: ["committed", "no-change", "skipped", "failure"] }, "remote_safe"),
        pushOutcome: prop({ type: "string", enum: ["pushed", "skipped", "failure", "disabled"] }, "remote_safe"),
        commitSha: prop({ type: ["string", "null"] }, "remote_safe"),
        failureCode: prop({ type: ["string", "null"] }, "remote_safe"),
        failureMessage: prop({ type: ["string", "null"] }, "mac_only"),
      },
    },
    BackupStatusData: {
      type: "object",
      required: [
        "lastAttempt",
        "lastSuccess",
        "lastCommit",
        "lastPush",
        "lastFailure",
        "nextDueAt",
        "schedule",
        "repositorySizeBytes",
      ],
      additionalProperties: false,
      properties: {
        lastAttempt: nullableBackupRunRow,
        lastSuccess: nullableBackupRunRow,
        lastCommit: nullableBackupRunRow,
        lastPush: nullableBackupRunRow,
        lastFailure: nullableBackupRunRow,
        nextDueAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
        schedule: prop(
          {
            type: "object",
            required: ["enabled", "at", "timezone", "catchUpAfterMissedRun"],
            additionalProperties: false,
            properties: {
              enabled: prop({ type: "boolean" }, "remote_safe"),
              at: prop({ type: "string" }, "remote_safe"),
              timezone: prop({ type: "string" }, "remote_safe"),
              catchUpAfterMissedRun: prop({ type: "boolean" }, "remote_safe"),
            },
          },
          "remote_safe",
        ),
        repositorySizeBytes: prop({ type: ["integer", "null"], minimum: 0 }, "remote_safe"),
      },
    },
    BackupConfigEnableRequest: {
      type: "object",
      required: ["asUser"],
      properties: {
        asUser: { const: true },
        dailyAt: { type: "string" },
        timezone: { type: "string" },
      },
    },
    BackupConfigEnablePushRequest: {
      type: "object",
      required: ["asUser"],
      properties: {
        asUser: { const: true },
        remote: { type: "string" },
        branch: { type: "string" },
      },
    },
    BackupConfigUserActionRequest: {
      type: "object",
      required: ["asUser"],
      properties: {
        asUser: { const: true },
      },
    },

    // ---- Projects -----------------------------------------------------------
    Project: {
      type: "object",
      required: ["id", "slug", "displayName", "description", "status", "createdAt", "updatedAt"],
      additionalProperties: false,
      properties: {
        id: prop({ type: "string", format: "uuid" }, "remote_safe"),
        slug: prop({ type: "string" }, "remote_safe"),
        displayName: prop({ type: "string" }, "remote_untrusted_text"),
        description: prop({ type: ["string", "null"] }, "remote_untrusted_text"),
        status: prop({ type: "string", enum: ["active", "archived"] }, "remote_safe"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        updatedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
      },
    },
    ProjectBinding: {
      type: "object",
      required: ["id", "projectId", "installationId", "directory", "bindingKind", "createdAt", "updatedAt"],
      additionalProperties: false,
      properties: {
        id: prop({ type: "string", format: "uuid" }, "remote_safe"),
        projectId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        installationId: prop({ type: "string", format: "uuid" }, "mac_only"),
        directory: prop({ type: "string" }, "mac_only"),
        bindingKind: prop({ type: "string", enum: ["git_repository", "directory"] }, "remote_safe"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        updatedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
      },
    },
    ListedProject: {
      type: "object",
      required: ["project", "bindingCount", "unbound"],
      additionalProperties: false,
      properties: {
        project: { $ref: "#/components/schemas/Project" },
        bindingCount: prop({ type: "integer", minimum: 0 }, "remote_safe"),
        unbound: prop({ type: "boolean" }, "remote_safe"),
      },
    },
    ProjectDetailData: {
      type: "object",
      required: ["project", "bindings"],
      additionalProperties: false,
      properties: {
        project: { $ref: "#/components/schemas/Project" },
        bindings: { type: "array", items: { $ref: "#/components/schemas/ProjectBinding" } },
      },
    },
    ProjectCreateRequest: {
      type: "object",
      required: ["name", "dir"],
      properties: {
        name: { type: "string", minLength: 1 },
        slug: { type: "string" },
        dir: { type: "string", minLength: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    ProjectRenameRequest: {
      type: "object",
      properties: {
        name: { type: "string" },
        displayName: { type: "string" },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    ProjectBindRequest: {
      type: "object",
      required: ["dir"],
      properties: {
        dir: { type: "string", minLength: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    ProjectUnbindRequest: {
      type: "object",
      properties: {
        dir: { type: "string" },
        confirm: { type: "boolean" },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    ProjectResolveRequest: {
      type: "object",
      properties: {
        path: { type: "string" },
        as: { type: "string" },
      },
    },

    // ---- Handoffs -----------------------------------------------------------
    HandoffArtifactSummary: {
      type: "object",
      required: ["id", "storageKey", "originalName", "mimeType", "sizeBytes", "sha256", "materialized"],
      additionalProperties: false,
      properties: {
        id: prop({ type: "string" }, "remote_safe"),
        storageKey: prop({ type: ["string", "null"] }, "mac_only"),
        originalName: prop({ type: "string" }, "remote_untrusted_text"),
        mimeType: prop({ type: "string" }, "remote_safe"),
        sizeBytes: prop({ type: "integer", minimum: 0 }, "remote_safe"),
        sha256: prop({ type: "string" }, "remote_safe"),
        materialized: prop({ type: "boolean" }, "remote_safe"),
      },
    },
    HandoffReadEvidence: {
      type: "object",
      required: ["revision", "status", "readAt"],
      additionalProperties: false,
      properties: {
        revision: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        status: prop({ type: "string", enum: ["unrecorded", "unconfirmed", "read"] }, "remote_safe"),
        readAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
      },
    },
    HandoffProcessingEvidence: {
      type: "object",
      required: ["revision", "status", "startedAt", "completedAt"],
      additionalProperties: false,
      properties: {
        revision: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        status: prop(
          { type: "string", enum: ["unrecorded", "not_started", "in_progress", "completed"] },
          "remote_safe",
        ),
        startedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
        completedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
      },
    },
    RecipientCommentMetadata: {
      type: "object",
      required: [
        "handoffId",
        "purpose",
        "active",
        "authorKind",
        "authorProjectId",
        "targetRevision",
        "createdAt",
        "updatedAt",
      ],
      additionalProperties: false,
      properties: {
        handoffId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        purpose: prop({ type: "string", enum: ["general", "change_request"] }, "remote_safe"),
        active: prop({ type: "boolean" }, "remote_safe"),
        authorKind: prop({ type: "string", enum: ["registered_project", "user"] }, "remote_safe"),
        authorProjectId: prop({ type: ["string", "null"], format: "uuid" }, "remote_safe"),
        targetRevision: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        updatedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
      },
    },
    RecipientComment: {
      type: "object",
      required: [
        "handoffId",
        "purpose",
        "active",
        "authorKind",
        "authorProjectId",
        "targetRevision",
        "body",
        "createdAt",
        "updatedAt",
      ],
      additionalProperties: false,
      properties: {
        handoffId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        purpose: prop({ type: "string", enum: ["general", "change_request"] }, "remote_safe"),
        active: prop({ type: "boolean" }, "remote_safe"),
        authorKind: prop({ type: "string", enum: ["registered_project", "user"] }, "remote_safe"),
        authorProjectId: prop({ type: ["string", "null"], format: "uuid" }, "remote_safe"),
        targetRevision: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        body: prop({ type: "string" }, "remote_untrusted_text"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        updatedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
      },
    },
    ReviewNoteView: {
      type: "object",
      required: ["handoffId", "authorKind", "authorProjectId", "targetRevision", "body", "createdAt", "updatedAt"],
      additionalProperties: false,
      properties: {
        handoffId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        authorKind: prop({ type: "string", enum: ["registered_project", "user"] }, "remote_safe"),
        authorProjectId: prop({ type: ["string", "null"], format: "uuid" }, "remote_safe"),
        targetRevision: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        body: prop({ type: "string" }, "remote_untrusted_text"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        updatedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
      },
    },
    HandoffView: {
      type: "object",
      required: [
        "id",
        "dispatchGroupId",
        "supersedesHandoffId",
        "title",
        "senderKind",
        "senderProjectId",
        "senderProjectSlug",
        "senderWorkspaceKey",
        "senderPathSnapshot",
        "recipientProjectId",
        "recipientProjectSlug",
        "revision",
        "rowVersion",
        "reviewState",
        "nextActors",
        "read",
        "processing",
        "comment",
        "firstFetchedAt",
        "reviewEngagedAt",
        "pinned",
        "archivedAt",
        "deletedAt",
        "currentArtifact",
        "createdAt",
        "updatedAt",
        "pendingDeletionRequest",
        "hasReviewNote",
        "consecutiveNoChangeResolutions",
        "context_refs",
      ],
      additionalProperties: false,
      properties: {
        id: prop({ type: "string", format: "uuid" }, "remote_safe"),
        dispatchGroupId: prop({ type: ["string", "null"], format: "uuid" }, "remote_safe"),
        supersedesHandoffId: prop({ type: ["string", "null"], format: "uuid" }, "remote_safe"),
        title: prop({ type: "string" }, "remote_untrusted_text"),
        senderKind: prop(
          { type: "string", enum: ["registered_project", "unregistered_workspace", "user"] },
          "remote_safe",
        ),
        senderProjectId: prop({ type: ["string", "null"], format: "uuid" }, "remote_safe"),
        senderProjectSlug: prop({ type: ["string", "null"] }, "remote_safe"),
        senderWorkspaceKey: prop({ type: ["string", "null"] }, "mac_only"),
        senderPathSnapshot: prop({ type: ["string", "null"] }, "mac_only"),
        recipientProjectId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        recipientProjectSlug: prop({ type: "string" }, "remote_safe"),
        revision: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        rowVersion: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        reviewState: prop(
          { type: "string", enum: ["awaiting_recipient", "changes_requested", "accepted", "declined", "withdrawn"] },
          "remote_safe",
        ),
        nextActors: prop(
          {
            type: "object",
            required: ["reviewNextActor", "administrativeNextActor"],
            additionalProperties: false,
            properties: {
              reviewNextActor: prop({ type: ["string", "null"], enum: ["recipient", "sender", null] }, "remote_safe"),
              administrativeNextActor: prop({ type: ["string", "null"], enum: ["user", null] }, "remote_safe"),
            },
          },
          "remote_safe",
        ),
        read: { $ref: "#/components/schemas/HandoffReadEvidence" },
        processing: { $ref: "#/components/schemas/HandoffProcessingEvidence" },
        comment: { anyOf: [{ $ref: "#/components/schemas/RecipientCommentMetadata" }, { type: "null" }] },
        firstFetchedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
        reviewEngagedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
        pinned: prop({ type: "boolean" }, "remote_safe"),
        archivedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
        deletedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
        currentArtifact: { anyOf: [{ $ref: "#/components/schemas/HandoffArtifactSummary" }, { type: "null" }] },
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        updatedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        pendingDeletionRequest: prop({ type: "boolean" }, "remote_safe"),
        hasReviewNote: prop({ type: "boolean" }, "remote_safe"),
        consecutiveNoChangeResolutions: prop({ type: "integer", minimum: 0 }, "remote_safe"),
        context_refs: CONTEXT_REFS_RESPONSE_SCHEMA,
      },
    },
    ListedHandoffsData: {
      type: "object",
      required: ["handoffs", "nextCursor"],
      additionalProperties: false,
      properties: {
        handoffs: { type: "array", items: { $ref: "#/components/schemas/HandoffView" } },
        nextCursor: prop({ type: ["string", "null"] }, "remote_safe"),
      },
    },
    HandoffArtifactData: {
      type: "object",
      required: ["artifact"],
      additionalProperties: false,
      properties: {
        artifact: { anyOf: [{ $ref: "#/components/schemas/HandoffArtifactSummary" }, { type: "null" }] },
      },
    },
    HandoffEventView: {
      type: "object",
      required: ["id", "eventType", "actorKind", "actorId", "rowVersion", "createdAt"],
      additionalProperties: false,
      properties: {
        id: prop({ type: "string" }, "remote_safe"),
        eventType: prop({ type: "string" }, "remote_safe"),
        actorKind: prop(
          { type: "string", enum: ["registered_project", "unregistered_workspace", "user", "system"] },
          "remote_safe",
        ),
        actorId: prop({ type: ["string", "null"] }, "remote_safe"),
        rowVersion: prop({ type: ["integer", "null"] }, "remote_safe"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
      },
    },

    // ---- Handoff multi-shape revise variants (SVC-006) ----------------------
    ReviseUpload: {
      type: "object",
      description:
        "Multipart file upload revision (`handoff.revise.upload`). Mutually exclusive with ReviseByPath and ReviseNoChange.",
      required: ["file"],
      properties: {
        file: { type: "string", format: "binary" },
        as: { type: "string" },
        asUser: { type: "string", enum: ["true", "false"] },
        expectedRowVersion: { type: "string" },
      },
      not: {
        anyOf: [
          { required: ["path"] },
          { required: ["allowExternalSource"] },
          { required: ["noChange"] },
          { required: ["reason"] },
        ],
      },
    },
    ReviseByPath: {
      type: "object",
      description:
        "Local filesystem path revision (`handoff.revise.path`, CLI token only). Requires `path` and forbids `noChange` and `reason`.",
      required: ["path"],
      properties: {
        path: { type: "string", minLength: 1 },
        allowExternalSource: { type: "boolean" },
        expectedRowVersion: { type: "integer", minimum: 1 },
        idempotencyKey: { type: "string" },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
      not: {
        anyOf: [{ required: ["noChange"] }, { required: ["reason"] }],
      },
    },
    ReviseNoChange: {
      type: "object",
      description:
        "No-change review resolution (`handoff.revise.no_change`). Requires literal `noChange: true` and nonempty `reason`; forbids `path` and `allowExternalSource`.",
      required: ["noChange", "reason"],
      properties: {
        noChange: { const: true },
        reason: { type: "string", minLength: 1 },
        expectedRowVersion: { type: "integer", minimum: 1 },
        idempotencyKey: { type: "string" },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
      not: {
        anyOf: [{ required: ["path"] }, { required: ["allowExternalSource"] }],
      },
    },
    ReviseOutcomeData: {
      type: "object",
      required: ["handoffId", "revision", "rowVersion", "reviewState", "storageKey", "replayed"],
      properties: {
        handoffId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        revision: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        rowVersion: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        reviewState: prop({ type: "string" }, "remote_safe"),
        storageKey: prop({ type: ["string", "null"] }, "mac_only"),
        replayed: prop({ type: "boolean" }, "remote_safe"),
      },
    },
    HandoffImportPathRequest: {
      type: "object",
      required: ["to", "title"],
      properties: {
        to: { anyOf: [{ type: "string" }, { type: "array", items: { type: "string" } }] },
        title: { type: "string" },
        path: { type: "string" },
        body: { type: "string" },
        supersedes: { type: "string" },
        senderPath: { type: "string" },
        allowExternalSource: { type: "boolean" },
        allowUnregistered: { type: "boolean" },
        idempotencyKey: { type: "string" },
        as: { type: "string" },
        asUser: { type: "boolean" },
        context_refs: CONTEXT_REFS_REQUEST_SCHEMA,
      },
    },
    HandoffUploadRequest: {
      type: "object",
      properties: {
        file: { type: "string", format: "binary" },
        body: { type: "string" },
        to: { type: "string" },
        title: { type: "string" },
        context_refs: {
          type: "string",
          description:
            "Optional JSON-encoded array of at most 16 Aquarium correlation references (each <=256 UTF-8 bytes matching CTX-001; must appear at most once).",
        },
      },
    },
    HandoffCommentSetRequest: {
      type: "object",
      required: ["text", "expectedRevision", "expectedRowVersion"],
      additionalProperties: false,
      properties: {
        text: { type: "string", minLength: 1 },
        purpose: { type: "string", enum: ["general", "change_request"] },
        expectedRevision: { type: "integer", minimum: 1 },
        expectedRowVersion: { type: "integer", minimum: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    HandoffProcessingRequest: {
      type: "object",
      required: ["expectedRevision", "expectedRowVersion"],
      additionalProperties: false,
      properties: {
        comment: { type: "string" },
        expectedRevision: { type: "integer", minimum: 1 },
        expectedRowVersion: { type: "integer", minimum: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    ReviewNoteSetRequest: {
      type: "object",
      required: ["text", "targetRevision", "expectedRowVersion"],
      properties: {
        text: { type: "string", minLength: 1 },
        targetRevision: { type: "integer", minimum: 1 },
        expectedRowVersion: { type: "integer", minimum: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    ReviewNoteWithdrawRequest: {
      type: "object",
      required: ["expectedRowVersion"],
      properties: {
        expectedRowVersion: { type: "integer", minimum: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    ReviewNoteRemoveRequest: {
      type: "object",
      required: ["confirm", "expectedRowVersion"],
      properties: {
        confirm: { type: "boolean" },
        expectedRowVersion: { type: "integer", minimum: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    HandoffAcceptRequest: {
      type: "object",
      required: ["expectedRevision", "expectedRowVersion"],
      properties: {
        expectedRevision: { type: "integer", minimum: 1 },
        expectedRowVersion: { type: "integer", minimum: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    HandoffDeclineRequest: {
      type: "object",
      required: ["reason", "expectedRowVersion"],
      properties: {
        reason: { type: "string", minLength: 1 },
        expectedRowVersion: { type: "integer", minimum: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    HandoffRowVersionRequest: {
      type: "object",
      properties: {
        expectedRowVersion: { type: "integer", minimum: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    HandoffDeletionApproveRequest: {
      type: "object",
      required: ["confirm"],
      properties: {
        confirm: { type: "boolean" },
        confirmPinned: { type: "string" },
        expectedRowVersion: { type: "integer", minimum: 1 },
        idempotencyKey: { type: "string" },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },
    HandoffDeletionRejectRequest: {
      type: "object",
      properties: {
        reason: { type: "string" },
        expectedRowVersion: { type: "integer", minimum: 1 },
        as: { type: "string" },
        asUser: { type: "boolean" },
      },
    },

    // ---- Project Memos ------------------------------------------------------
    MemoUser: {
      type: "object",
      required: ["kind", "id"],
      additionalProperties: false,
      properties: {
        kind: prop({ const: "user" }, "remote_safe"),
        id: prop({ type: "null" }, "remote_safe"),
      },
    },
    MemoSummary: {
      type: "object",
      required: [
        "id",
        "projectId",
        "title",
        "state",
        "rowVersion",
        "createdAt",
        "updatedAt",
        "closedAt",
        "projectSlug",
        "projectDisplayName",
        "projectStatus",
        "bodyPreview",
        "bodyPreviewTruncated",
        "context_refs",
      ],
      additionalProperties: false,
      properties: {
        id: prop({ type: "string", format: "uuid" }, "remote_safe"),
        projectId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        title: prop({ type: "string" }, "remote_untrusted_text"),
        state: prop({ type: "string", enum: ["open", "done", "dismissed"] }, "remote_safe"),
        rowVersion: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        updatedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        closedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
        projectSlug: prop({ type: "string" }, "remote_safe"),
        projectDisplayName: prop({ type: "string" }, "remote_untrusted_text"),
        projectStatus: prop({ type: "string", enum: ["active", "archived"] }, "remote_safe"),
        bodyPreview: prop({ type: "string" }, "remote_untrusted_text"),
        bodyPreviewTruncated: prop({ type: "boolean" }, "remote_safe"),
        context_refs: CONTEXT_REFS_RESPONSE_SCHEMA,
      },
    },
    MemoPageData: {
      type: "object",
      required: ["items", "nextCursor"],
      additionalProperties: false,
      properties: {
        items: { type: "array", items: { $ref: "#/components/schemas/MemoSummary" } },
        nextCursor: prop({ type: ["string", "null"] }, "remote_safe"),
      },
    },
    MemoDetail: {
      type: "object",
      required: [
        "id",
        "projectId",
        "title",
        "body",
        "state",
        "rowVersion",
        "createdAt",
        "updatedAt",
        "createdBy",
        "updatedBy",
        "closedAt",
        "closedBy",
        "context_refs",
      ],
      additionalProperties: false,
      properties: {
        id: prop({ type: "string", format: "uuid" }, "remote_safe"),
        projectId: prop({ type: "string", format: "uuid" }, "remote_safe"),
        title: prop({ type: "string" }, "remote_untrusted_text"),
        body: prop({ type: "string" }, "remote_untrusted_text"),
        state: prop({ type: "string", enum: ["open", "done", "dismissed"] }, "remote_safe"),
        rowVersion: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        updatedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        createdBy: prop({ $ref: "#/components/schemas/MemoUser" }, "remote_safe"),
        updatedBy: prop({ $ref: "#/components/schemas/MemoUser" }, "remote_safe"),
        closedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
        closedBy: prop({ anyOf: [{ $ref: "#/components/schemas/MemoUser" }, { type: "null" }] }, "remote_safe"),
        context_refs: CONTEXT_REFS_RESPONSE_SCHEMA,
      },
    },
    MemoReceiptData: {
      type: "object",
      required: ["memo", "changed", "replayed"],
      additionalProperties: false,
      properties: {
        memo: { $ref: "#/components/schemas/MemoDetail" },
        changed: prop({ type: "boolean" }, "remote_safe"),
        replayed: prop({ type: "boolean" }, "remote_safe"),
      },
    },
    MemoAddJson: {
      type: "object",
      description: "JSON Memo creation (`memo.add`).",
      required: ["projectId", "title"],
      additionalProperties: false,
      properties: {
        projectId: { type: "string", format: "uuid", pattern: CANONICAL_UUID_PATTERN },
        title: { type: "string", minLength: 1 },
        body: { type: "string" },
        context_refs: CONTEXT_REFS_REQUEST_SCHEMA,
      },
    },
    MemoAddMultipart: {
      type: "object",
      description:
        "Multipart Memo creation (`memo.add.multipart`): closed JSON `meta` part (without `body`) plus optional `body` text part.",
      required: ["meta"],
      additionalProperties: false,
      properties: {
        meta: {
          type: "object",
          required: ["projectId", "title"],
          additionalProperties: false,
          properties: {
            projectId: { type: "string", format: "uuid", pattern: CANONICAL_UUID_PATTERN },
            title: { type: "string", minLength: 1 },
            context_refs: CONTEXT_REFS_REQUEST_SCHEMA,
          },
        },
        body: { type: "string" },
      },
    },
    MemoUpdateJson: {
      type: "object",
      description:
        "JSON Memo update (`memo.update`). Requires `expectedRowVersion` and at least one of `title` or `body`.",
      required: ["expectedRowVersion"],
      additionalProperties: false,
      anyOf: [{ required: ["title"] }, { required: ["body"] }],
      properties: {
        expectedRowVersion: { type: "integer", minimum: 1 },
        projectId: { type: "string", format: "uuid", pattern: CANONICAL_UUID_PATTERN },
        title: { type: "string", minLength: 1 },
        body: { type: "string" },
      },
    },
    MemoUpdateMultipart: {
      type: "object",
      description:
        "Multipart Memo update (`memo.update.multipart`): closed JSON `meta` part (without `body`) plus optional `body` text part; requires at least `meta.title` or `body`.",
      required: ["meta"],
      additionalProperties: false,
      anyOf: [{ properties: { meta: { required: ["title"] } } }, { required: ["body"] }],
      properties: {
        meta: {
          type: "object",
          required: ["expectedRowVersion"],
          additionalProperties: false,
          properties: {
            expectedRowVersion: { type: "integer", minimum: 1 },
            projectId: { type: "string", format: "uuid", pattern: CANONICAL_UUID_PATTERN },
            title: { type: "string", minLength: 1 },
          },
        },
        body: { type: "string" },
      },
    },
    MemoStateRequest: {
      type: "object",
      required: ["expectedRowVersion"],
      additionalProperties: false,
      properties: {
        expectedRowVersion: { type: "integer", minimum: 1 },
        projectId: { type: "string", format: "uuid", pattern: CANONICAL_UUID_PATTERN },
      },
    },

    // ---- Channels (read-only, zero-write; TASK-181, SVC-011) ----------------
    ChannelSummary: {
      type: "object",
      required: ["id", "name", "title", "state", "main", "createdAt", "closedAt"],
      additionalProperties: false,
      properties: {
        id: prop({ type: "string", format: "uuid" }, "remote_safe"),
        name: prop({ type: "string" }, "remote_untrusted_text"),
        title: prop({ type: ["string", "null"] }, "remote_untrusted_text"),
        state: prop({ type: "string", enum: ["open", "closed"] }, "remote_safe"),
        main: prop({ type: "string" }, "remote_untrusted_text"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        closedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
      },
    },
    ChannelListData: {
      type: "object",
      required: ["items", "nextCursor"],
      additionalProperties: false,
      properties: {
        items: { type: "array", items: { $ref: "#/components/schemas/ChannelSummary" } },
        nextCursor: prop({ type: ["string", "null"] }, "remote_safe"),
      },
    },
    ChannelParticipantView: {
      type: "object",
      required: ["handle", "role", "addedAt", "removedAt"],
      additionalProperties: false,
      properties: {
        handle: prop({ type: "string" }, "remote_untrusted_text"),
        role: prop({ type: "string", enum: ["main", "worker", "judge"] }, "remote_safe"),
        addedAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        removedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
      },
    },
    ChannelView: {
      type: "object",
      required: [
        "id",
        "name",
        "title",
        "state",
        "main",
        "participantCount",
        "messageCount",
        "unhandledCount",
        "participants",
        "createdAt",
        "closedAt",
      ],
      additionalProperties: false,
      properties: {
        id: prop({ type: "string", format: "uuid" }, "remote_safe"),
        name: prop({ type: "string" }, "remote_untrusted_text"),
        title: prop({ type: ["string", "null"] }, "remote_untrusted_text"),
        state: prop({ type: "string", enum: ["open", "closed"] }, "remote_safe"),
        main: prop({ type: "string" }, "remote_untrusted_text"),
        participantCount: prop({ type: "integer", minimum: 0 }, "remote_safe"),
        messageCount: prop({ type: "integer", minimum: 0 }, "remote_safe"),
        unhandledCount: prop({ type: "integer", minimum: 0 }, "remote_safe"),
        participants: { type: "array", items: { $ref: "#/components/schemas/ChannelParticipantView" } },
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
        closedAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
      },
    },
    ChannelDetailData: {
      type: "object",
      required: ["channel"],
      additionalProperties: false,
      properties: {
        channel: { $ref: "#/components/schemas/ChannelView" },
      },
    },
    ChannelMessageView: {
      type: "object",
      required: [
        "seq",
        "kind",
        "from",
        "to",
        "ref",
        "body",
        "bodyPath",
        "bodyPending",
        "handled",
        "handledAt",
        "handleNote",
        "createdAt",
      ],
      additionalProperties: false,
      properties: {
        seq: prop({ type: "integer", minimum: 1 }, "remote_safe"),
        kind: prop({ type: "string", enum: ["report", "question", "relay_request"] }, "remote_safe"),
        from: prop({ type: "string" }, "remote_untrusted_text"),
        to: prop({ type: ["string", "null"] }, "remote_untrusted_text"),
        ref: prop({ type: ["string", "null"] }, "remote_untrusted_text"),
        body: prop({ type: ["string", "null"] }, "remote_untrusted_text"),
        bodyPath: prop({ type: ["string", "null"] }, "mac_only"),
        bodyPending: prop({ type: "boolean" }, "remote_safe"),
        handled: prop({ type: "boolean" }, "remote_safe"),
        handledAt: prop({ type: ["string", "null"], format: "date-time" }, "remote_safe"),
        handleNote: prop({ type: ["string", "null"] }, "remote_untrusted_text"),
        createdAt: prop({ type: "string", format: "date-time" }, "remote_safe"),
      },
    },
    ChannelMessagesData: {
      type: "object",
      required: ["items"],
      additionalProperties: false,
      properties: {
        items: { type: "array", items: { $ref: "#/components/schemas/ChannelMessageView" } },
      },
    },
  };
}

interface OperationSpecDetails {
  readonly parameters?: readonly JsonObject[];
  readonly requestBody?: JsonObject;
  readonly responses: JsonObject;
  readonly listContinuation?: JsonObject;
}

function operationDetailsFor(route: CatalogHttpRoute): OperationSpecDetails {
  const defaultError = jsonResponse("Sorage error envelope (`sorage.envelope/v1`).", {
    $ref: "#/components/schemas/ErrorEnvelope",
  });
  const genericOk = jsonResponse("Success response (`sorage.envelope/v1`).", envelopeSchema({ type: "object" }));
  const idParam = pathParam("id", "Resource identifier (UUID or Project slug where supported).");
  const channelParam = pathParam("channel", "URL-encoded Channel name or UUID (CHN-002).");

  switch (route.operationId) {
    case "runtime.identity":
      return {
        responses: {
          "200": jsonResponse(
            "Installation identity and daemon version.",
            envelopeSchema({ $ref: "#/components/schemas/RuntimeIdentityData" }),
          ),
          default: defaultError,
        },
      };
    case "runtime.readiness":
      return {
        responses: {
          "200": jsonResponse(
            "Daemon is ready.",
            envelopeSchema({ $ref: "#/components/schemas/RuntimeReadinessData" }),
          ),
          "503": jsonResponse(
            "Daemon is not ready.",
            envelopeSchema({ $ref: "#/components/schemas/RuntimeReadinessData" }),
          ),
          default: defaultError,
        },
      };
    case "runtime.version":
      return {
        responses: {
          "200": jsonResponse(
            "Daemon binary name and version.",
            envelopeSchema({ $ref: "#/components/schemas/RuntimeVersionData" }),
          ),
          default: defaultError,
        },
      };
    case "runtime.status":
      return {
        responses: {
          "200": jsonResponse(
            "Running daemon status.",
            envelopeSchema({ $ref: "#/components/schemas/RuntimeStatusData" }),
          ),
          default: defaultError,
        },
      };
    case "runtime.changes":
      return {
        responses: {
          "200": jsonResponse(
            "Deterministic zero-write per-domain change markers.",
            envelopeSchema({ $ref: "#/components/schemas/RuntimeChangesData" }),
          ),
          default: defaultError,
        },
      };
    case "runtime.reload":
      return {
        responses: {
          "200": jsonResponse(
            "Reloaded configuration keys.",
            envelopeSchema({ $ref: "#/components/schemas/RuntimeReloadData" }),
          ),
          default: defaultError,
        },
      };
    case "runtime.restart":
      return {
        responses: {
          "200": jsonResponse(
            "Graceful drain and restart initiated.",
            envelopeSchema({ $ref: "#/components/schemas/RuntimeRestartData" }),
          ),
          default: defaultError,
        },
      };
    case "diagnostics.get":
      return {
        responses: { "200": genericOk, default: defaultError },
      };
    case "session.exchange":
      return {
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/SessionExchangeRequest" } } },
        },
        responses: {
          "200": jsonResponse(
            "Issued browser session token.",
            envelopeSchema({ $ref: "#/components/schemas/SessionExchangeData" }),
          ),
          default: defaultError,
        },
      };
    case "token.rotate":
      return {
        responses: {
          "200": jsonResponse(
            "Installation API token rotated.",
            envelopeSchema({ $ref: "#/components/schemas/TokenRotateData" }),
          ),
          default: defaultError,
        },
      };
    case "config.get":
      return {
        responses: {
          "200": jsonResponse(
            "Current configuration snapshot.",
            envelopeSchema({ $ref: "#/components/schemas/ConfigSnapshotData" }),
            ETAG_RESPONSE_HEADER,
          ),
          default: defaultError,
        },
      };
    case "config.update":
      return {
        parameters: [headerParam("If-Match", "Observed configuration ETag (CFG-019).", { type: "string" }, true)],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ConfigUpdateRequest" } } },
        },
        responses: {
          "200": jsonResponse(
            "Configuration leaf updated.",
            envelopeSchema({ $ref: "#/components/schemas/ConfigUpdateData" }),
            ETAG_RESPONSE_HEADER,
          ),
          default: defaultError,
        },
      };
    case "config.validate":
      return {
        responses: {
          "200": jsonResponse(
            "Configuration file is valid.",
            envelopeSchema({ $ref: "#/components/schemas/ConfigValidateData" }),
          ),
          default: defaultError,
        },
      };
    case "vault.status":
      return {
        responses: {
          "200": jsonResponse("Vault status report.", envelopeSchema({ $ref: "#/components/schemas/VaultStatusData" })),
          default: defaultError,
        },
      };
    case "vault.verify":
      return {
        responses: {
          "200": jsonResponse(
            "Vault verification report.",
            envelopeSchema({ $ref: "#/components/schemas/VaultVerifyData" }),
          ),
          default: defaultError,
        },
      };
    case "vault.move":
      return {
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/VaultMoveRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "backup.status":
      return {
        responses: {
          "200": jsonResponse(
            "Side-effect-free backup status report.",
            envelopeSchema({ $ref: "#/components/schemas/BackupStatusData" }),
          ),
          default: defaultError,
        },
      };
    case "backup.run":
      return {
        parameters: [IDEMPOTENCY_KEY_PARAM],
        responses: { "200": genericOk, default: defaultError },
      };
    case "backup.verify":
      return {
        responses: { "200": genericOk, default: defaultError },
      };
    case "backup.enable":
      return {
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/BackupConfigEnableRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "backup.enable_push":
      return {
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/BackupConfigEnablePushRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "backup.disable":
    case "backup.disable_push":
      return {
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/BackupConfigUserActionRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "project.list":
      return {
        listContinuation: {
          itemPath: "data",
          paging: "none",
          deprecatedUnbounded: true,
        },
        responses: {
          "200": jsonResponse(
            "Registered Projects (bare array under `data`, legacy unbounded default).",
            envelopeSchema({ type: "array", items: { $ref: "#/components/schemas/ListedProject" } }),
          ),
          default: defaultError,
        },
      };
    case "project.get":
      return {
        parameters: [idParam],
        responses: {
          "200": jsonResponse(
            "Project details and bindings.",
            envelopeSchema({ $ref: "#/components/schemas/ProjectDetailData" }),
          ),
          default: defaultError,
        },
      };
    case "project.create":
      return {
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ProjectCreateRequest" } } },
        },
        responses: { "201": genericOk, default: defaultError },
      };
    case "project.rename":
      return {
        parameters: [idParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ProjectRenameRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "project.archive":
    case "project.unarchive":
      return {
        parameters: [idParam],
        responses: { "200": genericOk, default: defaultError },
      };
    case "project.bind":
      return {
        parameters: [idParam],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ProjectBindRequest" } } },
        },
        responses: { "201": genericOk, default: defaultError },
      };
    case "project.unbind":
      return {
        parameters: [
          idParam,
          pathParam("bindingId", "Binding identifier."),
          queryParam("dir", "Optional directory path override.", { type: "string" }),
          queryParam("confirm", "Confirm unbinding when open Handoffs exist.", { type: "boolean" }),
        ],
        requestBody: {
          required: false,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ProjectUnbindRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "project.resolve":
      return {
        parameters: [
          queryParam("path", "Local filesystem path to resolve.", { type: "string" }),
          queryParam("as", "Project slug to resolve.", { type: "string" }),
        ],
        requestBody: {
          required: false,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ProjectResolveRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.list":
      return {
        listContinuation: {
          itemPath: "data.handoffs",
          cursorParam: "cursor",
          limitParam: "limit",
          nextCursorPath: "data.nextCursor",
          distinctFrom: ["updatedSince", "updatedUntil"],
        },
        parameters: [
          ...ACTOR_QUERY_PARAMS,
          queryParam("box", "Listing box selector (`inbox` default or `outbox`).", {
            type: "string",
            enum: ["inbox", "outbox"],
          }),
          queryParam("limit", "Maximum items per page.", { type: "integer", minimum: 1, default: 50 }),
          queryParam("cursor", "Opaque filter-bound keyset continuation cursor.", { type: "string" }),
          queryParam("state", "Filter by review state.", { type: "string" }),
          queryParam("sender", "Filter by sender Project slug.", { type: "string" }),
          queryParam("recipient", "Filter by recipient Project slug.", { type: "string" }),
          queryParam("updatedSince", "Inclusive lower bound on updatedAt (ISO-8601 UTC instant).", {
            type: "string",
            format: "date-time",
          }),
          queryParam("updatedUntil", "Inclusive upper bound on updatedAt (ISO-8601 UTC instant).", {
            type: "string",
            format: "date-time",
          }),
          queryParam("includeArchived", "Include archived Handoffs when true.", { type: "boolean" }),
          queryParam("includeDeleted", "Include tombstone Handoffs when true.", { type: "boolean" }),
        ],
        responses: {
          "200": jsonResponse(
            "Paged Handoff list.",
            envelopeSchema({ $ref: "#/components/schemas/ListedHandoffsData" }),
          ),
          default: defaultError,
        },
      };
    case "handoff.get":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        responses: {
          "200": jsonResponse("Handoff view.", envelopeSchema({ $ref: "#/components/schemas/HandoffView" })),
          default: defaultError,
        },
      };
    case "handoff.artifact":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        responses: {
          "200": jsonResponse(
            "Current Artifact summary.",
            envelopeSchema({ $ref: "#/components/schemas/HandoffArtifactData" }),
          ),
          default: defaultError,
        },
      };
    case "handoff.content":
      return {
        parameters: [
          idParam,
          ...ACTOR_QUERY_PARAMS,
          queryParam(
            "disposition",
            "Optional attachment download override (`attachment` forces Content-Disposition: attachment for every file type including .md and .txt; any other value fails with 422 CONFIG_INVALID).",
            { type: "string", enum: ["attachment"] },
          ),
          headerParam("Range", "Optional RFC 9110 byte range request.", { type: "string" }),
          headerParam("If-Range", "Optional conditional range validator.", { type: "string" }),
        ],
        responses: {
          "200": {
            description: "Full Artifact bytes (untrusted content; triggers first-fetch / read receipt).",
            headers: {
              ETag: { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
              "Accept-Ranges": { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
              "Content-Length": { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
              "Content-Type": { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
              "Content-Disposition": { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
            },
            content: {
              "text/plain": { schema: { type: "string", "x-aquarium-sensitivity": "remote_untrusted_text" } },
              "application/octet-stream": {
                schema: { type: "string", format: "binary", "x-aquarium-sensitivity": "remote_untrusted_text" },
              },
            },
          },
          "206": {
            description: "Partial Artifact byte range (untrusted content).",
            headers: {
              ETag: { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
              "Accept-Ranges": { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
              "Content-Range": { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
              "Content-Length": { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
              "Content-Type": { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
              "Content-Disposition": { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
            },
            content: {
              "text/plain": { schema: { type: "string", "x-aquarium-sensitivity": "remote_untrusted_text" } },
              "application/octet-stream": {
                schema: { type: "string", format: "binary", "x-aquarium-sensitivity": "remote_untrusted_text" },
              },
            },
          },
          "416": {
            description: "Unsatisfiable byte range; records no first fetch.",
            headers: {
              "Content-Range": { schema: { type: "string", "x-aquarium-sensitivity": "remote_safe" } },
            },
          },
          default: defaultError,
        },
      };
    case "handoff.comment.get":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        responses: {
          "200": jsonResponse(
            "Current recipient comment or null.",
            envelopeSchema({ anyOf: [{ $ref: "#/components/schemas/RecipientComment" }, { type: "null" }] }),
          ),
          default: defaultError,
        },
      };
    case "handoff.review_note.get":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        responses: {
          "200": jsonResponse(
            "Current Review Note or null.",
            envelopeSchema({ anyOf: [{ $ref: "#/components/schemas/ReviewNoteView" }, { type: "null" }] }),
          ),
          default: defaultError,
        },
      };
    case "handoff.events":
      return {
        listContinuation: {
          itemPath: "data",
          paging: "none",
          maxItems: 50,
        },
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        responses: {
          "200": jsonResponse(
            "Bounded recent metadata timeline (up to 50 events, bare array under `data`).",
            envelopeSchema({ type: "array", items: { $ref: "#/components/schemas/HandoffEventView" } }),
          ),
          default: defaultError,
        },
      };
    case "handoff.import_path":
      return {
        parameters: [...ACTOR_QUERY_PARAMS, IDEMPOTENCY_KEY_PARAM],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/HandoffImportPathRequest" } } },
        },
        responses: { "201": genericOk, default: defaultError },
      };
    case "handoff.upload":
      return {
        parameters: [IDEMPOTENCY_KEY_PARAM],
        requestBody: {
          required: true,
          content: { "multipart/form-data": { schema: { $ref: "#/components/schemas/HandoffUploadRequest" } } },
        },
        responses: { "201": genericOk, default: defaultError },
      };
    case "handoff.artifact.reveal":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.comment.set":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/HandoffCommentSetRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.processing.start":
    case "handoff.processing.complete":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/HandoffProcessingRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.review_note.set":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ReviewNoteSetRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.review_note.withdraw":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ReviewNoteWithdrawRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.review_note.remove":
      return {
        parameters: [
          idParam,
          ...ACTOR_QUERY_PARAMS,
          queryParam("confirm", "Confirm administrative Review Note removal.", { type: "boolean" }),
        ],
        requestBody: {
          required: false,
          content: { "application/json": { schema: { $ref: "#/components/schemas/ReviewNoteRemoveRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.revise":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS, IDEMPOTENCY_KEY_PARAM],
        requestBody: {
          required: true,
          description:
            "Exactly one of three mutually exclusive shapes: `ReviseUpload` (multipart/form-data), `ReviseByPath` (application/json), or `ReviseNoChange` (application/json). Requests matching 0 or >1 shapes fail with 422 CONFIG_INVALID before any effect.",
          content: {
            "multipart/form-data": { schema: { $ref: "#/components/schemas/ReviseUpload" } },
            "application/json": {
              schema: {
                oneOf: [{ $ref: "#/components/schemas/ReviseByPath" }, { $ref: "#/components/schemas/ReviseNoChange" }],
              },
            },
          },
        },
        responses: {
          "200": jsonResponse("Revision outcome.", envelopeSchema({ $ref: "#/components/schemas/ReviseOutcomeData" })),
          default: defaultError,
        },
      };
    case "handoff.accept":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/HandoffAcceptRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.decline":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/HandoffDeclineRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.withdraw":
    case "handoff.pin":
    case "handoff.unpin":
    case "handoff.archive":
    case "handoff.unarchive":
    case "handoff.deletion_request":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        requestBody: {
          required: false,
          content: { "application/json": { schema: { $ref: "#/components/schemas/HandoffRowVersionRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.deletion_approve":
      return {
        parameters: [
          idParam,
          ...ACTOR_QUERY_PARAMS,
          queryParam("confirm", "Confirm deletion approval.", { type: "boolean" }),
          IDEMPOTENCY_KEY_PARAM,
        ],
        requestBody: {
          required: false,
          content: { "application/json": { schema: { $ref: "#/components/schemas/HandoffDeletionApproveRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "handoff.deletion_reject":
      return {
        parameters: [idParam, ...ACTOR_QUERY_PARAMS],
        requestBody: {
          required: false,
          content: { "application/json": { schema: { $ref: "#/components/schemas/HandoffDeletionRejectRequest" } } },
        },
        responses: { "200": genericOk, default: defaultError },
      };
    case "memo.list":
      return {
        listContinuation: {
          itemPath: "data.items",
          cursorParam: "cursor",
          limitParam: "limit",
          nextCursorPath: "data.nextCursor",
        },
        parameters: [
          queryParam("projectId", "Project UUID scope (mutually exclusive with allProjects=true).", {
            type: "string",
            format: "uuid",
            pattern: CANONICAL_UUID_PATTERN,
          }),
          queryParam("allProjects", "Set to true for all-project Memo scope (mutually exclusive with projectId).", {
            type: "boolean",
          }),
          queryParam("state", "Memo state filter (`open` default, `done`, `dismissed`, or `all`).", {
            type: "string",
            enum: ["open", "done", "dismissed", "all"],
          }),
          queryParam("query", "Bounded literal case-sensitive substring query.", { type: "string" }),
          queryParam("limit", "Page size (1..200).", { type: "integer", minimum: 1, maximum: 200 }),
          queryParam("cursor", "Opaque scope- and filter-bound continuation cursor.", { type: "string" }),
        ],
        responses: {
          "200": jsonResponse("Paged Memo summaries.", envelopeSchema({ $ref: "#/components/schemas/MemoPageData" })),
          default: defaultError,
        },
      };
    case "memo.get":
      return {
        parameters: [
          idParam,
          queryParam("projectId", "Optional expected Project UUID scope.", {
            type: "string",
            format: "uuid",
            pattern: CANONICAL_UUID_PATTERN,
          }),
        ],
        responses: {
          "200": jsonResponse("Full Memo detail.", envelopeSchema({ $ref: "#/components/schemas/MemoDetail" })),
          default: defaultError,
        },
      };
    case "memo.add":
      return {
        parameters: MEMO_IDEMPOTENCY_PARAMS,
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/MemoAddJson" } },
            "multipart/form-data": { schema: { $ref: "#/components/schemas/MemoAddMultipart" } },
          },
        },
        responses: {
          "200": jsonResponse("Memo create receipt.", envelopeSchema({ $ref: "#/components/schemas/MemoReceiptData" })),
          default: defaultError,
        },
      };
    case "memo.update":
      return {
        parameters: [idParam, ...MEMO_IDEMPOTENCY_PARAMS],
        requestBody: {
          required: true,
          content: {
            "application/json": { schema: { $ref: "#/components/schemas/MemoUpdateJson" } },
            "multipart/form-data": { schema: { $ref: "#/components/schemas/MemoUpdateMultipart" } },
          },
        },
        responses: {
          "200": jsonResponse("Memo update receipt.", envelopeSchema({ $ref: "#/components/schemas/MemoReceiptData" })),
          default: defaultError,
        },
      };
    case "memo.done":
    case "memo.dismiss":
    case "memo.reopen":
      return {
        parameters: [idParam, ...MEMO_IDEMPOTENCY_PARAMS],
        requestBody: {
          required: true,
          content: { "application/json": { schema: { $ref: "#/components/schemas/MemoStateRequest" } } },
        },
        responses: {
          "200": jsonResponse(
            "Memo state transition receipt.",
            envelopeSchema({ $ref: "#/components/schemas/MemoReceiptData" }),
          ),
          default: defaultError,
        },
      };
    case "channel.list":
      return {
        listContinuation: {
          itemPath: "data.items",
          cursorParam: "cursor",
          limitParam: "limit",
          nextCursorPath: "data.nextCursor",
        },
        parameters: [
          queryParam("state", "Channel lifecycle state filter (`open`, `closed`, or `all` default).", {
            type: "string",
            enum: ["open", "closed", "all"],
            default: "all",
          }),
          queryParam("limit", "Page size (1..200; default 50).", {
            type: "integer",
            minimum: 1,
            maximum: 200,
            default: 50,
          }),
          queryParam("cursor", "Opaque state-bound keyset continuation cursor.", { type: "string" }),
        ],
        responses: {
          "200": jsonResponse(
            "Paged Channel summaries (zero-write).",
            envelopeSchema({ $ref: "#/components/schemas/ChannelListData" }),
          ),
          default: defaultError,
        },
      };
    case "channel.get":
      return {
        parameters: [channelParam],
        responses: {
          "200": jsonResponse(
            "Channel detail with complete participant roster and counts (zero-write).",
            envelopeSchema({ $ref: "#/components/schemas/ChannelDetailData" }),
          ),
          default: defaultError,
        },
      };
    case "channel.messages":
      return {
        listContinuation: {
          itemPath: "data.items",
          afterParam: "after",
          limitParam: "limit",
          sequenceField: "seq",
        },
        parameters: [
          channelParam,
          queryParam("all", "Include handled messages when true (default false: unhandled oldest first).", {
            type: "boolean",
            default: false,
          }),
          queryParam(
            "after",
            "Restrict results to messages with sequence number strictly greater than this non-negative safe integer (0..9007199254740991).",
            { type: "integer", minimum: 0, maximum: Number.MAX_SAFE_INTEGER },
          ),
          queryParam(
            "from",
            "Filter by active sending participant handle (1 to 64 Unicode scalar values, at most 256 UTF-8 bytes, control-free, CHN-002; validated against the Channel roster).",
            {
              type: "string",
              minLength: 1,
              maxLength: 64,
            },
          ),
          queryParam("kind", "Filter by message kind.", {
            type: "string",
            enum: ["report", "question", "relay_request"],
          }),
          queryParam("limit", "Page size (1..200; defaults to configured ui.defaultPageSize, factory default 50).", {
            type: "integer",
            minimum: 1,
            maximum: 200,
          }),
        ],
        responses: {
          "200": jsonResponse(
            "Complete-content Channel message listing (zero-write).",
            envelopeSchema({ $ref: "#/components/schemas/ChannelMessagesData" }),
          ),
          default: defaultError,
        },
      };
    default:
      throw new Error(`No OpenAPI specification defined for operationId "${route.operationId}"`);
  }
}

/** Builds the deterministic OpenAPI 3.1.0 JSON object for `/api/v1`. */
export function buildOpenApiV1Document(): JsonObject {
  const paths: Record<string, JsonObject> = {};
  for (const route of CATALOG_HTTP_ROUTES) {
    const methodKey = route.method.toLowerCase();
    const details = operationDetailsFor(route);
    const first = route.entries[0];
    const operation: JsonObject = {
      operationId: route.operationId,
      summary:
        route.entries.length === 1
          ? (first?.summary ?? route.operationId)
          : `${route.operationId} (${route.entries.map((entry) => entry.shape?.variant ?? entry.id).join(" | ")})`,
      tags: [first?.tag ?? "General"],
      ...(details.parameters !== undefined && details.parameters.length > 0 ? { parameters: details.parameters } : {}),
      ...(details.requestBody !== undefined ? { requestBody: details.requestBody } : {}),
      ...(details.listContinuation !== undefined ? { "x-aquarium-list-continuation": details.listContinuation } : {}),
      responses: details.responses,
    };
    const pathItem = paths[route.apiPath] ?? {};
    pathItem[methodKey] = operation;
    paths[route.apiPath] = pathItem;
  }

  return {
    openapi: "3.1.0",
    info: {
      title: "Sorage Local HTTP API",
      version: "1.0.0",
      description:
        "Machine-readable OpenAPI 3.1 contract for Sorage /api/v1 under Aquarium Interface Set v1 (ADR-0042, SVC-004 through SVC-007).",
    },
    servers: [{ url: API_V1_BASE }],
    "x-aquarium-contract": {
      envelope: "sorage.envelope/v1",
      idempotency: {
        "key-replay-only": {
          idempotencyKeyHeader: "Idempotency-Key",
          modeHeader: "Idempotency-Mode",
          executeModes: ["omitted", "execute"],
          recoveryMode: "replay-only",
          replayFlagPath: "data.replayed",
          missErrorCode: "MEMO_REPLAY_UNAVAILABLE",
          missHttpStatus: 409,
          memoClientObligations: [
            "Persist retry material locally before dispatching the first Memo write.",
            "Block further Memo writes in the client scope while one Memo attempt has an unknown outcome until settled or explicitly abandoned.",
            "Issue all unknown-outcome Memo recovery calls exclusively with Idempotency-Mode: replay-only and the original Idempotency-Key and normalized payload.",
            "Preserve user-entered proposed text on ROW_VERSION_CONFLICT, REVISION_CONFLICT, or PROCESSING_STATE_CONFLICT.",
            "Render all received Handoff, Memo, Comment, Review Note, and Channel text as untrusted escaped content with no raw HTML or auto-fetched remote images.",
          ],
        },
      },
      listContinuation: {
        "handoff.list": {
          itemPath: "data.handoffs",
          cursorParam: "cursor",
          limitParam: "limit",
          nextCursorPath: "data.nextCursor",
          distinctFrom: ["updatedSince", "updatedUntil"],
        },
        "memo.list": {
          itemPath: "data.items",
          cursorParam: "cursor",
          limitParam: "limit",
          nextCursorPath: "data.nextCursor",
        },
        "channel.list": {
          itemPath: "data.items",
          cursorParam: "cursor",
          limitParam: "limit",
          nextCursorPath: "data.nextCursor",
        },
        "channel.messages": {
          itemPath: "data.items",
          afterParam: "after",
          limitParam: "limit",
          sequenceField: "seq",
        },
        "handoff.events": {
          itemPath: "data",
          paging: "none",
          maxItems: 50,
        },
        "project.list": {
          itemPath: "data",
          paging: "none",
          deprecatedUnbounded: true,
        },
      },
    },
    paths,
    components: {
      schemas: buildComponentSchemas(),
    },
  };
}

/** Deterministic UTF-8 JSON bytes (2-space indented + trailing LF) matching `docs/specs/schemas/openapi-v1.json`. */
export function buildOpenApiV1Json(): string {
  return `${JSON.stringify(buildOpenApiV1Document(), null, 2)}\n`;
}

/**
 * Exact `sha256:<64-lowercase-hex>` digest of the tracked single-file OpenAPI 3.1
 * document bytes (`docs/specs/schemas/openapi-v1.json`), verified by `build:openapi -- --check`.
 */
export const OPENAPI_V1_DIGEST = `sha256:${createHash("sha256").update(Buffer.from(buildOpenApiV1Json(), "utf8")).digest("hex")}`;

/**
 * Builds the raw `aquarium.describe/v1` document for `GET /aquarium/v1/describe`
 * (ADR-0042, SVC-004, §43.4).
 */
export function buildDescribeDocument(endpoints: { installationId: string; version: string }): DescribeDocument {
  return {
    schema: "aquarium.describe/v1",
    tool: "sorage",
    tool_version: endpoints.version,
    instance_id: endpoints.installationId,
    peer_check: "path-permissions",
    api: [
      {
        base: API_V1_BASE,
        contract: "openapi-3.1",
        digest: OPENAPI_V1_DIGEST,
        envelope: "sorage.envelope/v1",
      },
    ],
    manifest: "/aquarium/v1/operations",
    events: [
      {
        mode: "poll",
        scope: "tool",
        operation: "runtime.changes",
        marker: "data.marker",
      },
    ],
    required_headers: [],
    capabilities: ["handoffs", "memos", "channels.read", "context_refs"],
    content_origins: [],
  };
}
