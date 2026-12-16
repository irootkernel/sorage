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

export type {
  DaemonConfigService,
  DaemonConfigSnapshot,
  DaemonEndpoints,
  DaemonRequestHandler,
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
} from "./server";
export {
  CONTENT_SECURITY_POLICY,
  localOnlyClientError,
  SECURITY_HEADERS,
  type DaemonRequestContext,
} from "./http-kit";
