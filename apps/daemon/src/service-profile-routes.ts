import type { IncomingMessage, ServerResponse } from "node:http";
import { type DaemonRequestContext, sendJson } from "./http-kit";
import { buildDescribeDocument } from "./openapi-v1";
import { buildOperationManifest } from "./operation-catalog";

/**
 * Aquarium Interface Set v1 discovery and operation-manifest routes
 * (ADR-0042, SVC-004, SVC-005, §43.4):
 * - `GET /aquarium/v1/describe` returns the raw `aquarium.describe/v1` document.
 * - `GET /aquarium/v1/operations` returns the raw closed-schema `aquarium.operation-manifest/v1` document.
 *
 * Neither response is wrapped in `sorage.envelope/v1`. Both are pure, zero-write
 * reads carrying `SEC-018` headers and no cookies.
 */

export interface ServiceProfileRouteEntry {
  method: string;
  path: string;
  operationId: string;
  passiveReadAllowed: boolean;
  zeroWrite: boolean;
  handler: (request: IncomingMessage, response: ServerResponse, context: DaemonRequestContext) => Promise<void> | void;
}

const OPERATION_MANIFEST = buildOperationManifest();

export function serviceProfileRoutes(options: {
  endpoints: { installationId: string; version: string };
}): ServiceProfileRouteEntry[] {
  const describeDocument = buildDescribeDocument(options.endpoints);
  return [
    {
      method: "GET",
      path: "/aquarium/v1/describe",
      operationId: "aquarium.describe",
      passiveReadAllowed: true,
      zeroWrite: true,
      handler: (_request, response, context) => {
        sendJson(response, 200, context.requestId, describeDocument);
      },
    },
    {
      method: "GET",
      path: "/aquarium/v1/operations",
      operationId: "aquarium.operations",
      passiveReadAllowed: true,
      zeroWrite: true,
      handler: (_request, response, context) => {
        sendJson(response, 200, context.requestId, OPERATION_MANIFEST);
      },
    },
  ];
}
