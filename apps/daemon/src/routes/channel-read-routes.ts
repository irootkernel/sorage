import {
  channelStorageError,
  createNodeChannelPorts,
  type NodeChannelPorts,
} from "@sorage/adapters/src/channel-command-ports";
import { type CoveredReadStorage, openCoveredReadStorage } from "@sorage/adapters/src/read-storage";
import {
  type AppError,
  appError,
  CHANNEL_LIST_MAX_LIMIT,
  channelError,
  err,
  listChannelMessages,
  listChannelsPage,
  ok,
  type Result,
  showChannel,
} from "@sorage/core";
import { respond } from "../http-kit";
import { catalogRouteFlags, type HttpMethod } from "../operation-catalog";
import type { RouteEntryInternal } from "../route-kit";

/**
 * Zero-write read-only Channel HTTP routes (TASK-181, SVC-011, amended CHN-010,
 * CHN-011, CHN-013, RDR-001, RDR-002, interfaces-and-operations §43.9):
 * - `GET /api/v1/channels`
 * - `GET /api/v1/channels/{channel}`
 * - `GET /api/v1/channels/{channel}/messages`
 *
 * Every route opens storage exclusively through `openCoveredReadStorage({ surface: "channel",
 * vaultAdmission: true })` (matching CLI `channel list`/`show`/`messages` verbatim), performs
 * no working-directory Project resolution, invokes no startup recovery or migration, and
 * carries `zeroWrite: true` from `OPERATION_CATALOG` so `logs/sorage.log` writes are suppressed
 * on both healthy reads and refusals. No Channel write, wait, or acknowledgement routes exist.
 */

const CHANNEL_LIST_ALLOWED_KEYS = new Set(["state", "limit", "cursor"]);
const CHANNEL_MESSAGES_ALLOWED_KEYS = new Set(["all", "after", "from", "kind", "limit"]);
const STRICT_NON_NEGATIVE_INT = /^[0-9]+$/;

export interface ParsedChannelListQuery {
  readonly state?: string;
  readonly limit?: number;
  readonly cursor?: string;
}

export interface ParsedChannelMessagesQuery {
  readonly all?: boolean;
  readonly after?: number;
  readonly from?: string;
  readonly kind?: string;
  readonly limit?: number;
}

function invalidQuery(message: string, details?: Record<string, unknown>): Result<never, AppError> {
  return err(appError("CHN_INVALID_INPUT", message, details));
}

function parseStrictNonNegativeInt(raw: string, name: string, message: string): Result<number, AppError> {
  if (!STRICT_NON_NEGATIVE_INT.test(raw)) return invalidQuery(message, { parameter: name });
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < 0) return invalidQuery(message, { parameter: name });
  return ok(value);
}

/**
 * Decodes one raw `{channel}` path segment strictly once (no dot-segment collapse,
 * no double decoding, no lossy UTF-8 replacement). Refuses malformed percent-escapes
 * or invalid UTF-8 byte sequences with `422 CHN_INVALID_INPUT`.
 */
export function decodeChannelPathSegment(rawSegment: string): Result<string, AppError> {
  try {
    return ok(decodeURIComponent(rawSegment));
  } catch (error) {
    if (error instanceof URIError) {
      return invalidQuery("Channel path segment contains malformed percent-encoding or invalid UTF-8", {
        parameter: "channel",
      });
    }
    throw error;
  }
}

function rawQueryStringOf(input: string | URL): string {
  const raw = typeof input === "string" ? input : input.search;
  const queryIndex = raw.indexOf("?");
  if (queryIndex === -1) return "";
  const hashIndex = raw.indexOf("#", queryIndex + 1);
  return hashIndex === -1 ? raw.slice(queryIndex + 1) : raw.slice(queryIndex + 1, hashIndex);
}

/**
 * Decodes one raw `application/x-www-form-urlencoded` query token with strict UTF-8
 * validation: converts `+` to space before decoding, refuses malformed percent-escapes
 * (`%`, `%2`, `%ZZ`) and invalid UTF-8 byte sequences (`%FF`, `%C0%AF`, `%E0%A4`,
 * `%ED%A0%80`) with `422 CHN_INVALID_INPUT` instead of substituting `U+FFFD`, while
 * preserving valid encoded Unicode including `%EF%BF%BD` (`U+FFFD`) and `%25` (`%`).
 */
function strictDecodeQueryToken(raw: string): Result<string, AppError> {
  const withSpaces = raw.replaceAll("+", " ");
  try {
    return ok(decodeURIComponent(withSpaces));
  } catch (error) {
    if (error instanceof URIError) {
      return invalidQuery("Query string contains malformed percent-encoding or invalid UTF-8");
    }
    throw error;
  }
}

function parseStrictRawQuery(
  input: string | URL,
  allowedKeys: ReadonlySet<string>,
  routeLabel: string,
): Result<Map<string, string>, AppError> {
  const rawQuery = rawQueryStringOf(input);
  const parsed = new Map<string, string>();
  if (rawQuery === "") return ok(parsed);
  for (const pair of rawQuery.split("&")) {
    if (pair === "") continue;
    const eq = pair.indexOf("=");
    const rawKey = eq === -1 ? pair : pair.slice(0, eq);
    const rawValue = eq === -1 ? "" : pair.slice(eq + 1);
    const decodedKey = strictDecodeQueryToken(rawKey);
    if (!decodedKey.ok) return decodedKey;
    const name = decodedKey.value;
    if (!allowedKeys.has(name)) {
      return invalidQuery(`Unknown query parameter for ${routeLabel}: ${name}`, { parameter: name });
    }
    if (parsed.has(name)) {
      return invalidQuery(`Duplicate query parameter for ${routeLabel}: ${name}`, { parameter: name });
    }
    const decodedValue = strictDecodeQueryToken(rawValue);
    if (!decodedValue.ok) return decodedValue;
    parsed.set(name, decodedValue.value);
  }
  return ok(parsed);
}

/** Strict query parser for `GET /api/v1/channels` (§43.9). */
export function parseChannelListQuery(input: string | URL): Result<ParsedChannelListQuery, AppError> {
  const params = parseStrictRawQuery(input, CHANNEL_LIST_ALLOWED_KEYS, "GET /api/v1/channels");
  if (!params.ok) return params;
  const state = params.value.get("state");
  if (state !== undefined && state !== "open" && state !== "closed" && state !== "all") {
    return invalidQuery("Channel list accepts state open, closed or all", { parameter: "state" });
  }
  let limit: number | undefined;
  const rawLimit = params.value.get("limit");
  if (rawLimit !== undefined) {
    const parsed = parseStrictNonNegativeInt(
      rawLimit,
      "limit",
      "The limit parameter must be an integer between 1 and 200",
    );
    if (!parsed.ok) return parsed;
    if (parsed.value < 1 || parsed.value > CHANNEL_LIST_MAX_LIMIT) {
      return invalidQuery(`The limit parameter must be an integer between 1 and ${String(CHANNEL_LIST_MAX_LIMIT)}`, {
        parameter: "limit",
      });
    }
    limit = parsed.value;
  }
  const cursor = params.value.get("cursor");
  return ok({
    ...(state !== undefined ? { state } : {}),
    ...(limit !== undefined ? { limit } : {}),
    ...(cursor !== undefined ? { cursor } : {}),
  });
}

const EMPTY_ALLOWED_KEYS = new Set<string>();

/** Strict query parser for `GET /api/v1/channels/{channel}` (§43.9): no query parameters are permitted. */
export function parseChannelShowQuery(input: string | URL): Result<void, AppError> {
  const params = parseStrictRawQuery(input, EMPTY_ALLOWED_KEYS, "GET /api/v1/channels/{channel}");
  if (!params.ok) return params;
  return ok(undefined);
}

/** Strict query parser for `GET /api/v1/channels/{channel}/messages` (§43.9). */
export function parseChannelMessagesQuery(input: string | URL): Result<ParsedChannelMessagesQuery, AppError> {
  const params = parseStrictRawQuery(input, CHANNEL_MESSAGES_ALLOWED_KEYS, "GET /api/v1/channels/{channel}/messages");
  if (!params.ok) return params;
  let all: boolean | undefined;
  const rawAll = params.value.get("all");
  if (rawAll !== undefined) {
    if (rawAll === "true") all = true;
    else if (rawAll === "false") all = false;
    else return invalidQuery("The all parameter accepts true or false", { parameter: "all" });
  }
  let after: number | undefined;
  const rawAfter = params.value.get("after");
  if (rawAfter !== undefined) {
    const parsed = parseStrictNonNegativeInt(
      rawAfter,
      "after",
      "The after parameter must be a non-negative safe integer sequence number",
    );
    if (!parsed.ok) return parsed;
    after = parsed.value;
  }
  const from = params.value.get("from");
  const kind = params.value.get("kind");
  if (kind !== undefined && kind !== "report" && kind !== "question" && kind !== "relay_request") {
    return invalidQuery("The kind filter accepts report, question or relay_request", { parameter: "kind" });
  }
  let limit: number | undefined;
  const rawLimit = params.value.get("limit");
  if (rawLimit !== undefined) {
    const parsed = parseStrictNonNegativeInt(
      rawLimit,
      "limit",
      "The limit parameter must be an integer between 1 and 200",
    );
    if (!parsed.ok) return parsed;
    if (parsed.value < 1 || parsed.value > CHANNEL_LIST_MAX_LIMIT) {
      return invalidQuery(`The limit parameter must be an integer between 1 and ${String(CHANNEL_LIST_MAX_LIMIT)}`, {
        parameter: "limit",
      });
    }
    limit = parsed.value;
  }
  return ok({
    ...(all !== undefined ? { all } : {}),
    ...(after !== undefined ? { after } : {}),
    ...(from !== undefined ? { from } : {}),
    ...(kind !== undefined ? { kind } : {}),
    ...(limit !== undefined ? { limit } : {}),
  });
}

function withChannelCoveredRead<T>(read: (ports: NodeChannelPorts) => Result<T, AppError>): Result<T, AppError> {
  let storage: Result<CoveredReadStorage, AppError>;
  try {
    storage = openCoveredReadStorage({ surface: "channel", vaultAdmission: true });
  } catch (error) {
    storage = err(channelError(channelStorageError(error)));
  }
  if (!storage.ok) return storage;
  let ports: NodeChannelPorts | undefined;
  try {
    ports = createNodeChannelPorts({ database: storage.value.db });
    const result = read(ports);
    return result.ok ? result : err(channelError(result.error));
  } catch (error) {
    return err(channelError(channelStorageError(error)));
  } finally {
    try {
      ports?.close();
    } catch {
      // The storage close below owns the injected read-only connection.
    }
    storage.value.close();
  }
}

export function createChannelReadRoutes(): RouteEntryInternal[] {
  const routes: RouteEntryInternal[] = [];
  const add = (entry: Omit<RouteEntryInternal, "method"> & { method: HttpMethod }) =>
    routes.push({ ...catalogRouteFlags(entry.method, entry.pattern), ...entry });

  add({
    method: "GET",
    pattern: "/api/v1/channels",
    handler: (request, response, context) => {
      const query = parseChannelListQuery(request.url ?? "/");
      if (!query.ok) return void respond(response, context, query);
      const result = withChannelCoveredRead((ports) => listChannelsPage(ports, query.value));
      return void respond(response, context, result);
    },
  });

  add({
    method: "GET",
    pattern: "/api/v1/channels/{channel}",
    rawPathParams: true,
    handler: (request, response, context) => {
      const channelRef = decodeChannelPathSegment(context.params?.channel ?? "");
      if (!channelRef.ok) return void respond(response, context, channelRef);
      const query = parseChannelShowQuery(request.url ?? "/");
      if (!query.ok) return void respond(response, context, query);
      const result = withChannelCoveredRead((ports) => showChannel(ports, { channelRef: channelRef.value }));
      return void respond(response, context, result);
    },
  });

  add({
    method: "GET",
    pattern: "/api/v1/channels/{channel}/messages",
    rawPathParams: true,
    handler: (request, response, context) => {
      const channelRef = decodeChannelPathSegment(context.params?.channel ?? "");
      if (!channelRef.ok) return void respond(response, context, channelRef);
      const query = parseChannelMessagesQuery(request.url ?? "/");
      if (!query.ok) return void respond(response, context, query);
      const result = withChannelCoveredRead((ports) =>
        listChannelMessages(ports, {
          channelRef: channelRef.value,
          ...(query.value.all !== undefined ? { all: query.value.all } : {}),
          ...(query.value.after !== undefined ? { after: query.value.after } : {}),
          ...(query.value.from !== undefined ? { from: query.value.from } : {}),
          ...(query.value.kind !== undefined ? { kind: query.value.kind } : {}),
          ...(query.value.limit !== undefined ? { limit: query.value.limit } : {}),
        }),
      );
      return void respond(response, context, result);
    },
  });

  return routes;
}
