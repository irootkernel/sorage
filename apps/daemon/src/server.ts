import { randomUUID } from "node:crypto";
import type { IncomingMessage, Server, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { type AppError, appError, type IdGenerator, newRequestId, successEnvelope } from "@sorage/core";
import {
  type AquariumClientContext,
  parseAquariumHeaders,
  validateActorContradiction,
  validatePassiveRead,
} from "./aquarium-headers";
import { bearerValue, type AuthenticatedContext, type SessionService } from "./auth";
import { catalogRouteFlags, classifyContentType, classifyReviseJsonBody } from "./operation-catalog";
import { serviceProfileRoutes } from "./service-profile-routes";
import { WEB_APP_JS, WEB_CSS, WEB_INDEX_HTML } from "./web-assets.generated";
import { compileRoutes, type RouteEntryInternal } from "./route-kit";
import {
  localOnlyClientError,
  pathImportCliOnlyError,
  rawHeaderValues,
  readJsonBody,
  responseErrorCodeOf,
  sendError,
  sendJson,
  sendRaw,
  type DaemonRequestContext,
} from "./http-kit";

/**
 * The daemon HTTP skeleton of TASK-042: loopback-only bind, the `Host` allowlist of
 * SEC-017 checked before routing, the mandatory security headers of SEC-018 on every
 * response, request identifiers, the error middleware that renders API-006 bodies, and
 * the health, readiness, and version endpoints of section 18.1.
 */

/** The bind addresses the daemon accepts; a name such as `localhost` is refused (SEC-001). */
const LOOPBACK_BIND_ADDRESSES = new Set(["127.0.0.1", "::1"]);

/** The `Host` header names the allowlist keeps alongside the bind enum (SEC-017). */
const ALLOWED_HOST_NAMES = new Set(["127.0.0.1", "localhost", "::1"]);

export interface DaemonEndpoints {
  /** The Installation the daemon serves; health returns it so a stale `daemon.json` is detectable. */
  installationId: string;
  /** The build version of the running daemon binary. */
  version: string;
}

export interface ReadinessReport {
  ready: boolean;
}

export type DaemonRouteHandler = (
  request: IncomingMessage,
  response: ServerResponse,
  context: DaemonRequestContext,
) => Promise<void> | void;

interface RouteEntry {
  method: string;
  path: string;
  operationId?: string;
  passiveReadAllowed?: boolean;
  zeroWrite?: boolean;
  actorQueryOnly?: boolean;
  handler: DaemonRouteHandler;
}

/** Structured audit log record emitted for ordinary (non-zero-write) daemon HTTP requests (SVC-009). */
export interface DaemonHttpLogRecord {
  readonly requestId: string;
  readonly pid: number;
  readonly transport: DaemonTransport;
  readonly method: string;
  readonly path: string;
  readonly operation?: string;
  readonly status: number;
  readonly durationMs: number;
  readonly errorCode?: string;
  readonly clientContext?: AquariumClientContext;
}

export type DaemonRequestLogger = (record: DaemonHttpLogRecord) => void;

/** Listener transport boundary: loopback TCP (default) or owner-only local UDS. */
export type DaemonTransport = "loopback" | "uds";

export interface DaemonServerOptions {
  /** The configured bind address; only the loopback literals are accepted on loopback TCP. */
  host: string;
  /** The configured port; part of the loopback `Host` allowlist. */
  port: number;
  /**
   * Listener transport boundary: `"loopback"` (default) enforces port-bound `Host`,
   * bearer auth (`api-token`/`session`), and Web shell routes; `"uds"` enforces
   * portless `Host: localhost`, assigns `"client"` strictly from transport, omits
   * Web shell routes, and refuses all `local_only` operations (SEC-002, SEC-017, SVC-003).
   */
  transport?: DaemonTransport | undefined;
  /** Optional shared in-flight idempotency key set across dual listeners. */
  inFlightKeys?: Set<string> | undefined;
  endpoints: DaemonEndpoints;
  /** Supplies readiness; defaults to always ready until later milestones add real checks. */
  readiness?: () => ReadinessReport | Promise<ReadinessReport>;
  /** Request identifier generation; tests inject a deterministic generator. */
  idGenerator?: IdGenerator;
  /**
   * The bearer authentication layer of section 17.1. When absent, only the public
   * meta endpoints answer; every protected route requires it from TASK-043 on.
   */
  auth?: SessionService;
  /** Rotates the Installation API token for `POST /api/v1/token/rotate`. */
  tokenRotate?: () => { ok: true; value: { rotated: true } } | { ok: false; error: AppError };
  /** True while the daemon drains: new mutations are refused with SERVICE_PAUSED (SEC-015). */
  isDraining?: () => boolean;
  /** In-flight bookkeeping the graceful drain waits on. */
  onRequestStart?: () => void;
  onRequestEnd?: () => void;
  /**
   * The configuration surface of TASK-045 (CFG-016, CFG-019, RUN-008, API-005): the
   * daemon is the only writer of `config.yaml` while it runs, so every read, write,
   * and reload goes through these ports instead of the file.
   */
  config?: DaemonConfigService;
  /** Called after a successful runtime/restart response; the runtime drains and exits. */
  onRestartRequest?: () => void;
  /** The `/api/v1` domain routes of TASK-046, supplied by the daemon runtime. */
  domainRoutes?: RouteEntryInternal[];
  /** Structured request logger for ordinary (non-zero-write) HTTP requests (SVC-009). */
  requestLogger?: DaemonRequestLogger | undefined;
}

export interface DaemonConfigSnapshot {
  config: Record<string, unknown>;
  /** The canonical YAML text, for the read-only file view the settings page renders. */
  yaml: string;
  /** The SHA-256 content hash the `If-Match` of a write must carry (CFG-019). */
  etag: string;
  configRevision: number;
  configFile: string;
}

export interface DaemonConfigService {
  /** The current snapshot with its content-hash ETag, or null before initialization. */
  get(): { ok: true; value: DaemonConfigSnapshot } | { ok: false; error: AppError };
  /**
   * Applies one typed leaf change fenced on the supplied ETag; a stale ETag fails
   * with `CONFIG_CONFLICT` exactly like the CLI's revision fence does.
   */
  set(input: {
    key: string;
    rawValue: string;
    etag: string;
    expectedRevision?: number | undefined;
  }):
    | { ok: true; value: { key: string; value?: unknown; configRevision: number; etag: string } }
    | { ok: false; error: AppError };
  /** Re-reads and re-validates the file, applying every reloadable field. */
  reload(): { ok: true; value: { applied: string[]; restartRequired: string[] } } | { ok: false; error: AppError };
  /** The runtime view of the running configuration versus the file. */
  status():
    | { ok: true; value: { startedAt: string; host: string; port: number; restartRequired: string[] } }
    | { ok: false; error: AppError };
}

/** True only for the loopback literals; a name is never a valid bind address (SEC-001). */
export function isLoopbackBindAddress(host: string): boolean {
  return LOOPBACK_BIND_ADDRESSES.has(host);
}

/**
 * Decides whether a `Host` header value is inside the allowlist
 * `{127.0.0.1:<port>, localhost:<port>, [::1]:<port>}` (SEC-017). The value must carry
 * the configured port; `::1` is bracketed in a `Host` header.
 */
export function isHostAllowed(hostHeader: string | undefined, port: number): boolean {
  if (hostHeader === undefined || hostHeader === "") return false;
  let name = hostHeader.trim().toLowerCase();
  if (name.startsWith("[")) {
    const close = name.indexOf("]");
    if (close === -1) return false;
    const hostPort = name.slice(close + 1);
    if (hostPort !== `:${port}`) return false;
    name = name.slice(1, close);
  } else {
    const colon = name.lastIndexOf(":");
    if (colon === -1) return false;
    if (Number(name.slice(colon + 1)) !== port) return false;
    name = name.slice(0, colon);
  }
  return ALLOWED_HOST_NAMES.has(name);
}

/**
 * Decides whether a `Host` header value is valid on the portless Unix domain socket
 * listener (SEC-017, SVC-003): exact portless `localhost` matched case-insensitively,
 * with no port, no surrounding whitespace, and no IP literal.
 */
export function isUdsHostAllowed(hostHeader: string | undefined): boolean {
  if (hostHeader === undefined) return false;
  return hostHeader.toLowerCase() === "localhost";
}

/** The health, readiness, and version endpoints of section 18.1. */
export function daemonRoutes(options: {
  endpoints: DaemonEndpoints;
  readiness: () => ReadinessReport | Promise<ReadinessReport>;
}): RouteEntry[] {
  const { endpoints, readiness } = options;
  return [
    {
      method: "GET",
      path: "/api/v1/health",
      ...catalogRouteFlags("GET", "/api/v1/health"),
      handler: (_request, response, context) => {
        sendJson(
          response,
          200,
          context.requestId,
          successEnvelope(
            {
              installationId: endpoints.installationId,
              version: endpoints.version,
            },
            context.requestId,
          ),
        );
      },
    },
    {
      method: "GET",
      path: "/api/v1/readiness",
      ...catalogRouteFlags("GET", "/api/v1/readiness"),
      handler: async (_request, response, context) => {
        const report = await readiness();
        sendJson(response, report.ready ? 200 : 503, context.requestId, successEnvelope(report, context.requestId));
      },
    },
    {
      method: "GET",
      path: "/api/v1/version",
      ...catalogRouteFlags("GET", "/api/v1/version"),
      handler: (_request, response, context) => {
        sendJson(
          response,
          200,
          context.requestId,
          successEnvelope(
            {
              daemon: "sorage-daemon",
              version: endpoints.version,
            },
            context.requestId,
          ),
        );
      },
    },
  ];
}

/**
 * The TASK-045 configuration and runtime routes plus the pre-SPA static shell: the
 * settings page is plain HTML with an external script so the daemon's own CSP holds,
 * and direct navigation without a session renders the run-`sorage web` refusal that
 * SEC-019 requires. TASK-048 replaces these assets with the real SPA.
 */
export function configRoutes(options: {
  config?: DaemonConfigService | undefined;
  onRestartRequest?: (() => void) | undefined;
  includeWebShell?: boolean | undefined;
}): RouteEntry[] {
  const { config } = options;
  const includeWebShell = options.includeWebShell ?? true;
  const webShellRoutes: RouteEntry[] = includeWebShell
    ? [
        {
          method: "GET",
          path: "/",
          passiveReadAllowed: true,
          handler: (_request, response, context) => {
            sendRaw(response, 200, context.requestId, "text/html; charset=utf-8", WEB_INDEX_HTML);
          },
        },
        {
          method: "GET",
          path: "/assets/app.css",
          passiveReadAllowed: true,
          handler: (_request, response, context) => {
            sendRaw(response, 200, context.requestId, "text/css; charset=utf-8", WEB_CSS);
          },
        },
        {
          method: "GET",
          path: "/assets/app.js",
          passiveReadAllowed: true,
          handler: (_request, response, context) => {
            sendRaw(response, 200, context.requestId, "text/javascript; charset=utf-8", WEB_APP_JS);
          },
        },
      ]
    : [];
  return [
    ...webShellRoutes,
    {
      method: "GET",
      path: "/api/v1/config",
      ...catalogRouteFlags("GET", "/api/v1/config"),
      handler: (_request, response, context) => {
        if (config === undefined) return sendError(response, context.requestId, notReady("GET /api/v1/config"));
        const snapshot = config.get();
        if (!snapshot.ok) return sendError(response, context.requestId, snapshot.error);
        response.setHeader("ETag", snapshot.value.etag);
        sendJson(response, 200, context.requestId, successEnvelope(snapshot.value, context.requestId));
      },
    },
    {
      method: "PUT",
      path: "/api/v1/config",
      ...catalogRouteFlags("PUT", "/api/v1/config"),
      handler: async (request, response, context) => {
        if (config === undefined) return sendError(response, context.requestId, notReady("PUT /api/v1/config"));
        const queryContradiction = validateActorContradiction(context.clientContext, context.as, context.asUser);
        if (!queryContradiction.ok) return sendError(response, context.requestId, queryContradiction.error);
        const etag = request.headers["if-match"];
        if (typeof etag !== "string" || etag === "") {
          return sendError(
            response,
            context.requestId,
            appError(
              "CONFIG_INVALID",
              "PUT /api/v1/config requires the If-Match content hash of the configuration being changed",
              { header: "If-Match" },
            ),
          );
        }
        const body = await readJsonBody(request);
        const bodyContradiction = validateActorContradiction(
          context.clientContext,
          context.as ?? (typeof body.as === "string" ? body.as : undefined),
          context.asUser === true || body.asUser === true,
        );
        if (!bodyContradiction.ok) return sendError(response, context.requestId, bodyContradiction.error);
        const key = typeof body.key === "string" ? body.key : "";
        const rawValue = typeof body.value === "string" ? body.value : "";
        if (key === "") {
          return sendError(
            response,
            context.requestId,
            appError("CONFIG_INVALID", "the configuration change must name exactly one key", { key: body.key ?? null }),
          );
        }
        const expectedRevision = body.expectedRevision;
        if (
          expectedRevision !== undefined &&
          (typeof expectedRevision !== "number" || !Number.isSafeInteger(expectedRevision) || expectedRevision < 0)
        ) {
          return sendError(
            response,
            context.requestId,
            appError("CONFIG_INVALID", "expectedRevision must be a non-negative safe integer", {
              expectedRevision: expectedRevision ?? null,
            }),
          );
        }
        const changed = config.set({
          key,
          rawValue,
          etag,
          ...(expectedRevision !== undefined ? { expectedRevision } : {}),
        });
        if (!changed.ok) return sendError(response, context.requestId, changed.error);
        response.setHeader("ETag", changed.value.etag);
        sendJson(response, 200, context.requestId, successEnvelope(changed.value, context.requestId));
      },
    },
    {
      method: "POST",
      path: "/api/v1/runtime/reload",
      ...catalogRouteFlags("POST", "/api/v1/runtime/reload"),
      handler: (_request, response, context) => {
        if (config === undefined)
          return sendError(response, context.requestId, notReady("POST /api/v1/runtime/reload"));
        const reloaded = config.reload();
        if (!reloaded.ok) return sendError(response, context.requestId, reloaded.error);
        sendJson(response, 200, context.requestId, successEnvelope(reloaded.value, context.requestId));
      },
    },
    {
      method: "GET",
      path: "/api/v1/runtime/status",
      ...catalogRouteFlags("GET", "/api/v1/runtime/status"),
      handler: (_request, response, context) => {
        if (config === undefined) return sendError(response, context.requestId, notReady("GET /api/v1/runtime/status"));
        const status = config.status();
        if (!status.ok) return sendError(response, context.requestId, status.error);
        sendJson(response, 200, context.requestId, successEnvelope(status.value, context.requestId));
      },
    },
    {
      method: "POST",
      path: "/api/v1/runtime/restart",
      ...catalogRouteFlags("POST", "/api/v1/runtime/restart"),
      handler: (_request, response, context) => {
        sendJson(response, 200, context.requestId, successEnvelope({ restarting: true }, context.requestId));
        // The response is flushed by sendJson before the drain begins.
        options.onRestartRequest?.();
      },
    },
  ];
}

function notReady(path: string): AppError {
  return appError("NOT_FOUND", `no endpoint at ${path}`, { path });
}

/**
 * Extracts the raw request-target pathname before `?` or `#` without collapsing
 * dot segments (`.`, `..`, `%2E`, `%2E%2E`) or decoding percent-escapes.
 */
export function rawPathnameOf(rawUrl: string | undefined): string {
  const input = rawUrl ?? "/";
  const queryIndex = input.indexOf("?");
  const hashIndex = input.indexOf("#");
  let end = input.length;
  if (queryIndex !== -1 && queryIndex < end) end = queryIndex;
  if (hashIndex !== -1 && hashIndex < end) end = hashIndex;
  const pathPart = input.slice(0, end);
  if (/^[a-zA-Z][a-zA-Z0-9+.-]*:\/\//.test(pathPart)) {
    const schemeEnd = pathPart.indexOf("://") + 3;
    const slash = pathPart.indexOf("/", schemeEnd);
    return slash === -1 ? "/" : pathPart.slice(slash);
  }
  return pathPart === "" ? "/" : pathPart;
}

/**
 * Preserves raw undecoded path segments on Channel and static-asset prefixes so
 * encoded dot Channel names (`%2E`, `%2E%2E`) never collapse into sibling routes
 * (e.g. `/api/v1/channels/%2E/messages` -> `/api/v1/channels/messages`) and raw
 * dot-segments under `/assets/` cannot traverse to other routes.
 */
function effectivePathnameOf(rawPathname: string, normalizedPathname: string): string {
  if (
    rawPathname === "/api/v1/channels" ||
    rawPathname.startsWith("/api/v1/channels/") ||
    rawPathname.startsWith("/assets/")
  ) {
    return rawPathname;
  }
  return normalizedPathname;
}

export type DaemonRequestHandler = (request: IncomingMessage, response: ServerResponse) => Promise<void>;

/**
 * The paths the section 18.1 catalog exposes without a bearer token: the three meta
 * endpoints a daemon-discovery probe needs before any credential exists in context,
 * plus the static shell whose data loads only through the authenticated API.
 */
const LOOPBACK_PUBLIC_PATHS = new Set([
  "/api/v1/health",
  "/api/v1/readiness",
  "/api/v1/version",
  "/",
  "/assets/app.css",
  "/assets/app.js",
]);

/** On UDS, bundled Web shell routes stay loopback-only until EPIC-027 (§43.3). */
const UDS_PUBLIC_PATHS = new Set(["/api/v1/health", "/api/v1/readiness", "/api/v1/version"]);

/** Live catalog-derived metadata for auth control routes handled directly in `server.ts`. */
export const SERVER_AUTH_ROUTE_METADATA = Object.freeze({
  session: Object.freeze({
    method: "POST" as const,
    pattern: "/api/v1/session" as const,
    ...catalogRouteFlags("POST", "/api/v1/session"),
  }),
  tokenRotate: Object.freeze({
    method: "POST" as const,
    pattern: "/api/v1/token/rotate" as const,
    ...catalogRouteFlags("POST", "/api/v1/token/rotate"),
  }),
});

/**
 * Builds the full request pipeline: request identifier, `Host` allowlist before routing
 * and before authentication (SEC-017), bearer or transport-bound authentication (SEC-002,
 * SEC-019, SEC-020, SVC-003), route dispatch, and the error middleware that renders an
 * API-006 body for every failure.
 */
export function createDaemonRequestHandler(options: DaemonServerOptions): DaemonRequestHandler {
  const transport: DaemonTransport = options.transport ?? "loopback";
  const isUds = transport === "uds";
  const publicPaths = isUds ? UDS_PUBLIC_PATHS : LOOPBACK_PUBLIC_PATHS;
  const routes: RouteEntry[] = [
    ...daemonRoutes({
      endpoints: options.endpoints,
      readiness: options.readiness ?? (() => ({ ready: true })),
    }),
    ...configRoutes({
      config: options.config,
      onRestartRequest: options.onRestartRequest,
      includeWebShell: !isUds,
    }),
    ...serviceProfileRoutes({
      endpoints: options.endpoints,
    }),
  ];
  const domainRoutes = compileRoutes(options.domainRoutes ?? []);
  const inFlightKeys = options.inFlightKeys ?? new Set<string>();
  const sessionRoute = SERVER_AUTH_ROUTE_METADATA.session;
  const rotateRoute = SERVER_AUTH_ROUTE_METADATA.tokenRotate;
  const sessionPath = sessionRoute.pattern;
  const rotatePath = rotateRoute.pattern;
  const paths = new Set([...routes.map((route) => route.path), sessionPath, rotatePath]);

  return async (request, response) => {
    const requestId = newRequestId(options.idGenerator ?? idGenerator);
    const startedAt = Date.now();
    const method = request.method ?? "GET";
    let requestPathname = "/";
    let logOperation: string | undefined;
    let logZeroWrite = false;
    let logClientContext: AquariumClientContext | undefined;
    let shouldLog = false;
    options.onRequestStart?.();
    response.once("close", () => options.onRequestEnd?.());
    try {
      // A draining daemon refuses new mutations before storage shutdown, while the
      // requests already in flight finish normally (SEC-015).
      if (options.isDraining?.() === true && method !== "GET" && method !== "HEAD") {
        sendError(
          response,
          requestId,
          appError("SERVICE_PAUSED", "the daemon is draining and refuses new mutations before it stops"),
        );
        return;
      }
      // Host validation runs before routing and before authentication (SEC-017), so a
      // DNS-rebinding or misdirected request is turned away before any handler or auth check.
      const hostAllowed = isUds
        ? rawHeaderValues(request, "host").length <= 1 && isUdsHostAllowed(request.headers.host)
        : isHostAllowed(request.headers.host, options.port);
      if (!hostAllowed) {
        sendError(
          response,
          requestId,
          isUds
            ? {
                ...appError(
                  "HOST_NOT_ALLOWED",
                  `the Host header ${JSON.stringify(request.headers.host ?? "")} must be portless localhost on the Unix domain socket`,
                  { host: request.headers.host ?? null },
                ),
                recovery: {
                  suggestedCommand: "Send Host: localhost (without a port) when connecting over the Unix domain socket",
                },
              }
            : appError(
                "HOST_NOT_ALLOWED",
                `the Host header ${JSON.stringify(request.headers.host ?? "")} is outside the allowlist`,
                { host: request.headers.host ?? null },
              ),
        );
        return;
      }
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const rawPathname = rawPathnameOf(request.url);
      const effectivePathname = effectivePathnameOf(rawPathname, url.pathname);
      requestPathname = effectivePathname;
      const isPublicPath = publicPaths.has(effectivePathname);
      const route = routes.find((entry) => entry.path === effectivePathname && entry.method === method);

      // The public meta endpoints answer without a credential; their method rule is
      // still enforced, so a wrong verb on a public path is a 405, not a 401.
      if (isPublicPath) {
        if (route !== undefined) {
          logOperation = route.operationId;
          logZeroWrite = route.zeroWrite === true;
          shouldLog = true;
          const parsedI2 = parseAquariumHeaders(request);
          if (!parsedI2.ok) {
            sendError(response, requestId, parsedI2.error);
            return;
          }
          logClientContext = parsedI2.value;
          const passiveCheck = validatePassiveRead(logClientContext, method, route.passiveReadAllowed === true);
          if (!passiveCheck.ok) {
            sendError(response, requestId, passiveCheck.error);
            return;
          }
          await route.handler(request, response, {
            requestId,
            ...(isUds ? { auth: { kind: "client" } } : {}),
            ...(logClientContext !== undefined ? { clientContext: logClientContext } : {}),
          });
          return;
        }
        sendError(
          response,
          requestId,
          appError("METHOD_NOT_ALLOWED", `${method} is not accepted by ${effectivePathname}`, {
            path: effectivePathname,
            allow: routes
              .filter((entry) => entry.path === effectivePathname)
              .map((entry) => entry.method)
              .join(", "),
          }),
        );
        return;
      }

      // The session exchange is the only endpoint that takes the one-time fragment
      // secret instead of a bearer token (SEC-019); on UDS it is local_only and
      // refused before reading any body or touching one-time secrets (SVC-003).
      if (effectivePathname === sessionPath) {
        if (method !== "POST") {
          sendError(
            response,
            requestId,
            appError("METHOD_NOT_ALLOWED", `${method} is not accepted by ${sessionPath}`, {
              path: sessionPath,
              allow: "POST",
            }),
          );
          return;
        }
        if (sessionRoute.localOnly === true && isUds) {
          sendError(response, requestId, localOnlyClientError());
          return;
        }
        logOperation = sessionRoute.operationId;
        shouldLog = true;
        const parsedI2 = parseAquariumHeaders(request);
        if (!parsedI2.ok) {
          sendError(response, requestId, parsedI2.error);
          return;
        }
        logClientContext = parsedI2.value;
        const passiveCheck = validatePassiveRead(logClientContext, method, false);
        if (!passiveCheck.ok) {
          sendError(response, requestId, passiveCheck.error);
          return;
        }
        if (options.auth === undefined) {
          sendError(response, requestId, appError("NOT_FOUND", `no endpoint at ${sessionPath}`, { path: sessionPath }));
          return;
        }
        const body = await readJsonBody(request, {
          maxBytes: 8192,
          code: "UNAUTHENTICATED",
          message: "the session exchange body is too large",
          invalidMessage: "the session exchange body must be a valid JSON object",
        });
        const secret = typeof body.secret === "string" ? body.secret : "";
        const exchange = options.auth.exchange(secret);
        if (!exchange.ok) {
          sendError(response, requestId, exchange.error);
          return;
        }
        sendJson(response, 200, requestId, successEnvelope({ token: exchange.token, tokenType: "session" }, requestId));
        return;
      }

      // Authentication precedes routing for every other path (section 17.2):
      // on UDS, the transport strictly assigns the bearer-free `client` context
      // (a stray Authorization header never elevates it); on loopback, bearer auth
      // validates against the Installation API token and live browser sessions.
      let authContext: AuthenticatedContext;
      if (isUds) {
        authContext = { kind: "client" };
      } else {
        const presented = bearerValue(request.headers.authorization);
        if (presented === null) {
          sendError(
            response,
            requestId,
            appError("UNAUTHENTICATED", "no Authorization header was presented", { path: effectivePathname }),
          );
          return;
        }
        if (options.auth === undefined) {
          sendError(
            response,
            requestId,
            appError("NOT_FOUND", `no endpoint at ${effectivePathname}`, { path: effectivePathname }),
          );
          return;
        }
        const auth = options.auth.authenticate(presented);
        if (!auth.ok) {
          sendError(response, requestId, auth.error);
          return;
        }
        authContext = auth.context;
      }

      if (effectivePathname === rotatePath) {
        if (method !== "POST") {
          sendError(
            response,
            requestId,
            appError("METHOD_NOT_ALLOWED", `${method} is not accepted by ${rotatePath}`, {
              path: rotatePath,
              allow: "POST",
            }),
          );
          return;
        }
        if (rotateRoute.localOnly === true && authContext.kind === "client") {
          sendError(response, requestId, localOnlyClientError());
          return;
        }
        if (rotateRoute.cliTokenOnly === true && authContext.kind !== "api-token") {
          sendError(
            response,
            requestId,
            appError("TOKEN_INVALID", "token rotation is a CLI operation and requires the Installation API token"),
          );
          return;
        }
        logOperation = rotateRoute.operationId;
        shouldLog = true;
        const parsedI2 = parseAquariumHeaders(request);
        if (!parsedI2.ok) {
          sendError(response, requestId, parsedI2.error);
          return;
        }
        logClientContext = parsedI2.value;
        const passiveCheck = validatePassiveRead(logClientContext, method, false);
        if (!passiveCheck.ok) {
          sendError(response, requestId, passiveCheck.error);
          return;
        }
        if (options.tokenRotate === undefined) {
          sendError(response, requestId, appError("NOT_FOUND", `no endpoint at ${rotatePath}`, { path: rotatePath }));
          return;
        }
        const rotated = options.tokenRotate();
        if (!rotated.ok) {
          sendError(response, requestId, rotated.error);
          return;
        }
        options.auth?.invalidate?.();
        sendJson(response, 200, requestId, successEnvelope({ rotated: true }, requestId));
        return;
      }

      const matched = domainRoutes.match(method, effectivePathname);
      if (matched !== null) {
        logOperation = matched.route.operationId;
        logZeroWrite = matched.route.zeroWrite === true;
        shouldLog = true;
        if (matched.route.localOnly === true && authContext.kind === "client") {
          sendError(response, requestId, localOnlyClientError());
          return;
        }
        if (matched.route.cliTokenOnly === true && authContext.kind !== "api-token") {
          sendError(response, requestId, pathImportCliOnlyError());
          return;
        }
        // Advisory I2 header intake & D9 contradiction refusal before any domain effect,
        // storage lookup, or UDS `inFlightKeys` reservation (SVC-009, SVC-010, §43.8),
        // while preserving `403 FORBIDDEN_ACTOR` precedence for UDS `local_only` shapes
        // (`ReviseUpload`, `ReviseByPath`) on mixed-class `POST /api/v1/handoffs/{id}/revise`.
        const parsedI2 = parseAquariumHeaders(request);
        if (parsedI2.ok) logClientContext = parsedI2.value;
        const queryAs = url.searchParams.get("as") ?? undefined;
        const queryAsUser = url.searchParams.get("asUser") === "true";

        let parsedJsonBody: Record<string, unknown> | undefined;
        if (matched.route.idempotencyScope === "revise" && authContext.kind === "client") {
          const contentType = classifyContentType(rawHeaderValues(request, "content-type"));
          if (contentType.kind === "multipart") {
            sendError(response, requestId, localOnlyClientError());
            return;
          }
          if (contentType.kind === "json" || contentType.kind === "absent") {
            parsedJsonBody = await readJsonBody(request);
            if (Object.hasOwn(parsedJsonBody, "path") || Object.hasOwn(parsedJsonBody, "allowExternalSource")) {
              sendError(response, requestId, localOnlyClientError());
              return;
            }
          }
          if (!parsedI2.ok) {
            sendError(response, requestId, parsedI2.error);
            return;
          }
          const passiveCheck = validatePassiveRead(logClientContext, method, matched.route.passiveReadAllowed === true);
          if (!passiveCheck.ok) {
            sendError(response, requestId, passiveCheck.error);
            return;
          }
          if (contentType.kind === "unsupported") {
            sendError(
              response,
              requestId,
              appError(
                "CONFIG_INVALID",
                "POST /api/v1/handoffs/{id}/revise requires Content-Type application/json or multipart/form-data",
                { contentType: contentType.raw },
              ),
            );
            return;
          }
          const classified = classifyReviseJsonBody(parsedJsonBody as Record<string, unknown>);
          if (!classified.ok) {
            sendError(response, requestId, classified.error);
            return;
          }
          const reviseActorCheck = validateActorContradiction(
            logClientContext,
            queryAs ?? (typeof parsedJsonBody?.as === "string" ? parsedJsonBody.as : undefined),
            queryAsUser || parsedJsonBody?.asUser === true,
          );
          if (!reviseActorCheck.ok) {
            sendError(response, requestId, reviseActorCheck.error);
            return;
          }
        } else {
          if (!parsedI2.ok) {
            sendError(response, requestId, parsedI2.error);
            return;
          }
          const passiveCheck = validatePassiveRead(logClientContext, method, matched.route.passiveReadAllowed === true);
          if (!passiveCheck.ok) {
            sendError(response, requestId, passiveCheck.error);
            return;
          }
          if (matched.route.actorQueryOnly === true) {
            const actorCheck = validateActorContradiction(logClientContext, queryAs, queryAsUser);
            if (!actorCheck.ok) {
              sendError(response, requestId, actorCheck.error);
              return;
            }
          }
          // Synchronous Content-Type check before key reservation on loopback `revise` (SVC-006).
          // Loopback keyed requests reserve `inFlightKeys` BEFORE awaiting body ingestion so
          // overlapping slow/partial keyed requests serialize cleanly with 409.
          if (matched.route.idempotencyScope === "revise") {
            const contentType = classifyContentType(rawHeaderValues(request, "content-type"));
            if (contentType.kind === "unsupported") {
              sendError(
                response,
                requestId,
                appError(
                  "CONFIG_INVALID",
                  "POST /api/v1/handoffs/{id}/revise requires Content-Type application/json or multipart/form-data",
                  { contentType: contentType.raw },
                ),
              );
              return;
            }
          }
          // On UDS `client` with `Aquarium-Actor: user`, pre-parse `deletion-approve` JSON
          // and refuse D9 `Aquarium-Actor` contradictions BEFORE checking or reserving
          // `inFlightKeys` (SVC-010, §43.8). Ordinary UDS `deletion-approve` requests without
          // `Aquarium-Actor: user` reserve `inFlightKeys` before awaiting body ingestion.
          if (
            matched.route.idempotencyScope === "deletion-approve" &&
            authContext.kind === "client" &&
            logClientContext?.actor === "user"
          ) {
            parsedJsonBody = await readJsonBody(request);
            const deletionActorCheck = validateActorContradiction(
              logClientContext,
              queryAs ?? (typeof parsedJsonBody.as === "string" ? parsedJsonBody.as : undefined),
              queryAsUser || parsedJsonBody.asUser === true,
            );
            if (!deletionActorCheck.ok) {
              sendError(response, requestId, deletionActorCheck.error);
              return;
            }
          }
        }
        let idempotencyKey: string | undefined;
        let flightKey: string | undefined;
        if (matched.route.idempotencyScope !== undefined) {
          const headers = rawHeaderValues(request, "idempotency-key");
          idempotencyKey = headers[0]?.trim();
          if (headers.length > 1 || idempotencyKey === "") {
            sendError(
              response,
              requestId,
              appError("CONFIG_INVALID", "supply exactly one nonempty Idempotency-Key header"),
            );
            return;
          }
          if (idempotencyKey !== undefined) {
            flightKey = `${matched.route.idempotencyScope}:${idempotencyKey}`;
            if (inFlightKeys.has(flightKey)) {
              sendError(
                response,
                requestId,
                appError(
                  "IDEMPOTENCY_CONFLICT",
                  "the same Idempotency-Key is still in flight; retry after it completes",
                ),
              );
              return;
            }
            inFlightKeys.add(flightKey);
          }
        }
        try {
          await matched.route.handler(request, response, {
            requestId,
            auth: authContext,
            params: matched.params,
            as: queryAs,
            asUser: queryAsUser,
            idempotencyKey,
            parsedJsonBody,
            ...(logClientContext !== undefined ? { clientContext: logClientContext } : {}),
          });
        } finally {
          if (flightKey !== undefined) inFlightKeys.delete(flightKey);
        }
        return;
      }
      const domainAllowed = domainRoutes.allowedMethods(effectivePathname);
      if (domainAllowed.length > 0) {
        sendError(
          response,
          requestId,
          appError("METHOD_NOT_ALLOWED", `${method} is not accepted by ${effectivePathname}`, {
            path: effectivePathname,
            allow: domainAllowed.join(", "),
          }),
        );
        return;
      }

      if (route !== undefined) {
        logOperation = route.operationId;
        logZeroWrite = route.zeroWrite === true;
        shouldLog = true;
        const parsedI2 = parseAquariumHeaders(request);
        if (!parsedI2.ok) {
          sendError(response, requestId, parsedI2.error);
          return;
        }
        logClientContext = parsedI2.value;
        const passiveCheck = validatePassiveRead(logClientContext, method, route.passiveReadAllowed === true);
        if (!passiveCheck.ok) {
          sendError(response, requestId, passiveCheck.error);
          return;
        }
        const queryAs = url.searchParams.get("as") ?? undefined;
        const queryAsUser = url.searchParams.get("asUser") === "true";
        if (route.actorQueryOnly === true) {
          const actorCheck = validateActorContradiction(logClientContext, queryAs, queryAsUser);
          if (!actorCheck.ok) {
            sendError(response, requestId, actorCheck.error);
            return;
          }
        }
        await route.handler(request, response, {
          requestId,
          auth: authContext,
          as: queryAs,
          asUser: queryAsUser,
          ...(logClientContext !== undefined ? { clientContext: logClientContext } : {}),
        });
        return;
      }
      if (paths.has(effectivePathname)) {
        const allowed = routes
          .filter((entry) => entry.path === effectivePathname)
          .map((entry) => entry.method)
          .concat(effectivePathname === sessionPath ? ["POST"] : []);
        sendError(
          response,
          requestId,
          appError("METHOD_NOT_ALLOWED", `${method} is not accepted by ${effectivePathname}`, {
            path: effectivePathname,
            allow: allowed.join(", "),
          }),
        );
        return;
      }
      sendError(
        response,
        requestId,
        appError("NOT_FOUND", `no endpoint at ${effectivePathname}`, { path: effectivePathname }),
      );
    } catch (cause) {
      const error: AppError = isAppError(cause)
        ? cause
        : appError("INTERNAL_ERROR", "the daemon failed while handling the request", { cause: String(cause) });
      sendError(response, requestId, error);
    } finally {
      if (shouldLog && !logZeroWrite && options.requestLogger !== undefined) {
        try {
          const errorCode = responseErrorCodeOf(response);
          options.requestLogger({
            requestId,
            pid: process.pid,
            transport,
            method,
            path: requestPathname,
            ...(logOperation !== undefined ? { operation: logOperation } : {}),
            status: response.statusCode,
            durationMs: Math.max(0, Date.now() - startedAt),
            ...(errorCode !== undefined ? { errorCode } : {}),
            ...(logClientContext !== undefined ? { clientContext: logClientContext } : {}),
          });
        } catch {
          // Structured audit logging failures never alter an HTTP response.
        }
      }
    }
  };
}

function isAppError(value: unknown): value is AppError {
  return typeof value === "object" && value !== null && "code" in value && "message" in value;
}

const idGenerator: IdGenerator = { next: () => randomUUID() };

/**
 * Creates the daemon `http.Server` bound to the configured loopback address. A
 * non-loopback bind address fails here at startup, before the socket exists (SEC-001).
 */
export function createDaemonServer(options: DaemonServerOptions): Server {
  const transport: DaemonTransport = options.transport ?? "loopback";
  if (transport === "loopback" && !isLoopbackBindAddress(options.host)) {
    throw appError(
      "CONFIG_INVALID",
      `server.host must be the loopback literal 127.0.0.1 or ::1, never a name such as localhost; got ${JSON.stringify(options.host)}`,
      { field: "server.host", host: options.host },
    );
  }
  const handler = createDaemonRequestHandler(options);
  const onRequest = (request: IncomingMessage, response: ServerResponse) => {
    void handler(request, response);
  };
  // On UDS, disable Node's bare-400 missing-Host rejection so raw HTTP/1.1
  // requests omitting Host reach our Host gate and receive 421 HOST_NOT_ALLOWED
  // with SEC-018 security headers (SEC-017, SEC-018, SVC-003).
  return transport === "uds" ? createServer({ requireHostHeader: false }, onRequest) : createServer(onRequest);
}
