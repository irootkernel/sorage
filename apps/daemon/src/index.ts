import { SORAGE_VERSION } from "@sorage/core";

/** Kept as a daemon-facing alias while the product version has one source. */
export const DAEMON_VERSION = SORAGE_VERSION;

export type {
  AuthenticatedContext,
  AuthenticatedKind,
  AuthResult,
  SessionService,
  SessionServiceOptions,
} from "./auth";
export { bearerValue, createSessionService } from "./auth";
export {
  inspectPreExistingSocket,
  serveDaemon,
  validateRunDirectory,
  validateSocketPathLength,
  type RunningDaemon,
  type ServeDaemonOptions,
  type SocketStatLike,
} from "./runtime";

export {
  AQUARIUM_CONTEXT_MAX_BYTES,
  AQUARIUM_CONTEXT_MAX_REFS,
  AQUARIUM_CONTEXT_REF_MAX_BYTES,
  AQUARIUM_HEADER_NAMES,
  parseAquariumHeaders,
  parseAquariumRawHeaders,
  validateActorContradiction,
  validatePassiveRead,
  type AquariumClientContext,
  type AquariumHeaderName,
} from "./aquarium-headers";
export type {
  DaemonConfigService,
  DaemonConfigSnapshot,
  DaemonEndpoints,
  DaemonHttpLogRecord,
  DaemonRequestHandler,
  DaemonRequestLogger,
  DaemonRouteHandler,
  DaemonServerOptions,
  DaemonTransport,
  ReadinessReport,
} from "./server";
export {
  createDaemonRequestHandler,
  createDaemonServer,
  daemonRoutes,
  isHostAllowed,
  isLoopbackBindAddress,
  isUdsHostAllowed,
  SERVER_AUTH_ROUTE_METADATA,
} from "./server";
export {
  CONTENT_SECURITY_POLICY,
  localOnlyClientError,
  SECURITY_HEADERS,
  type DaemonRequestContext,
} from "./http-kit";
export {
  API_V1_BASE,
  buildOperationManifest,
  CATALOG_HTTP_ROUTES,
  catalogRouteFlags,
  classifyContentType,
  classifyReviseJsonBody,
  ERROR_CATALOG,
  OPERATION_CATALOG,
  parseMediaType,
  type CatalogHttpRoute,
  type CatalogOperationDefinition,
  type DescribeDocument,
  type ErrorActionClass,
  type ManifestErrorEntry,
  type ManifestOperationEntry,
  type OperationManifestDocument,
  type ParsedContentType,
  type ReviseJsonVariant,
} from "./operation-catalog";
export { buildDescribeDocument, buildOpenApiV1Document, buildOpenApiV1Json, OPENAPI_V1_DIGEST } from "./openapi-v1";
export { serviceProfileRoutes, type ServiceProfileRouteEntry } from "./service-profile-routes";
