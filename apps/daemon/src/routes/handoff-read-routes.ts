import { createNodeVaultCommandPorts } from "@sorage/adapters/src/vault-command-ports";
import {
  type AppError,
  type ArtifactReadHandle,
  appError,
  err,
  getHandoff,
  listInbox,
  listOutbox,
  ok,
  prepareHandoffFetch,
  readHandoffTimeline,
  readReviewNote,
  type Result,
} from "@sorage/core";
import { rawHeaderValues, respond, respondError, SECURITY_HEADERS } from "../http-kit";
import type { RouteContext } from "./context";
import { catalogRouteFlags, type HttpMethod } from "../operation-catalog";
import type { RouteEntryInternal } from "../route-kit";
import type { ServerResponse } from "node:http";

export function createHandoffReadRoutes(context: RouteContext): RouteEntryInternal[] {
  const {
    databaseOptions,
    withPorts,
    createNodeHandoffReadPorts,
    withHandoffRead,
    daemonCompletionWarning,
    actorInputOf,
    contextActor,
  } = context;
  const routes: RouteEntryInternal[] = [];
  const add = (entry: Omit<RouteEntryInternal, "method"> & { method: HttpMethod }) =>
    routes.push({ ...catalogRouteFlags(entry.method, entry.pattern), ...entry });

  // ---- Handoff reads -------------------------------------------------------
  add({
    method: "GET",
    pattern: "/api/v1/handoffs",
    handler: async (request, response, context) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const actor = actorInputOf(url.searchParams, {}, context.clientContext);
      if (!actor.ok) return void respond(response, context, actor);
      const query = {
        limit: url.searchParams.has("limit") ? Number(url.searchParams.get("limit")) : 50,
        ...(url.searchParams.has("cursor") ? { cursor: url.searchParams.get("cursor") ?? undefined } : {}),
        filters: {
          ...(url.searchParams.has("state") ? { state: url.searchParams.get("state") ?? undefined } : {}),
          ...(url.searchParams.has("sender") ? { senderSlug: url.searchParams.get("sender") ?? undefined } : {}),
          ...(url.searchParams.has("recipient")
            ? { recipientSlug: url.searchParams.get("recipient") ?? undefined }
            : {}),
          ...(url.searchParams.has("updatedSince")
            ? { updatedSince: url.searchParams.get("updatedSince") ?? undefined }
            : {}),
          ...(url.searchParams.has("updatedUntil")
            ? { updatedUntil: url.searchParams.get("updatedUntil") ?? undefined }
            : {}),
          includeArchived: url.searchParams.get("includeArchived") === "true",
          includeDeleted: url.searchParams.get("includeDeleted") === "true",
        },
      };
      const result = withHandoffRead((ports) =>
        url.searchParams.get("box") === "outbox"
          ? listOutbox(ports, actor.value, query, false)
          : listInbox(ports, actor.value, query),
      );
      return void respond(response, context, result);
    },
  });
  add({
    method: "GET",
    pattern: "/api/v1/handoffs/{id}",
    handler: async (_request, response, context) => {
      const actor = contextActor(context);
      if (!actor.ok) return void respond(response, context, actor);
      const result = withHandoffRead((ports) => getHandoff(ports, actor.value, context.params?.id ?? ""));
      return void respond(response, context, result);
    },
  });
  add({
    method: "GET",
    pattern: "/api/v1/handoffs/{id}/review-note",
    handler: async (_request, response, context) => {
      const actor = contextActor(context);
      if (!actor.ok) return void respond(response, context, actor);
      // Participant-gated like the detail itself; null means no current Note.
      const result = withHandoffRead((ports) => readReviewNote(ports, actor.value, context.params?.id ?? ""));
      return void respond(response, context, result);
    },
  });
  add({
    method: "GET",
    pattern: "/api/v1/handoffs/{id}/events",
    handler: async (request, response, context) => {
      const url = new URL(request.url ?? "/", "http://127.0.0.1");
      const rawLimits = url.searchParams.getAll("limit");
      let limit: number | undefined;
      if (rawLimits.length > 1) {
        return void respondError(
          response,
          context,
          appError("HANDOFF_INVALID_INPUT", "Timeline limit must be specified at most once", {
            parameter: "limit",
          }),
        );
      }
      if (rawLimits.length === 1) {
        const raw = rawLimits[0] ?? "";
        const parsed = /^[0-9]+$/.test(raw) ? Number(raw) : Number.NaN;
        if (!Number.isSafeInteger(parsed) || parsed < 1) {
          return void respondError(
            response,
            context,
            appError("HANDOFF_INVALID_INPUT", "Timeline limit must be a positive safe integer", {
              parameter: "limit",
              limit: raw,
            }),
          );
        }
        limit = parsed;
      }
      const actor = contextActor(context);
      if (!actor.ok) return void respond(response, context, actor);
      // The metadata timeline, never Artifact bytes; a tombstone keeps its
      // timeline, because the events of a deleted Handoff remain readable (LIFE-018).
      const result = withHandoffRead((ports) =>
        readHandoffTimeline(ports, actor.value, context.params?.id ?? "", limit),
      );
      return void respond(response, context, result);
    },
  });
  add({
    method: "GET",
    pattern: "/api/v1/handoffs/{id}/artifact",
    handler: async (_request, response, context) => {
      const actor = contextActor(context);
      if (!actor.ok) return void respond(response, context, actor);
      const result = withHandoffRead((ports) => getHandoff(ports, actor.value, context.params?.id ?? ""));
      if (!result.ok) return void respondError(response, context, result.error);
      return void respond(response, context, { ok: true, value: { artifact: result.value.currentArtifact ?? null } });
    },
  });
  add({
    method: "GET",
    pattern: "/api/v1/handoffs/{id}/artifact/content",
    handler: async (request, response, context) => {
      // Validate raw ?disposition query parameter before actor/storage/Vault
      // lookup, drainAtStart, opening Artifact bytes, or settling reads
      // (SVC-012, §43.9). Host (421), Auth (401), and I2 (422) already ran in server.ts.
      const disposition = parseArtifactContentDisposition(request.url ?? "/");
      if (!disposition.ok) return void respondError(response, context, disposition.error);
      const actor = contextActor(context);
      if (!actor.ok) return void respondError(response, context, actor.error);
      // The daemon runs the RUN-002 drain obligation before serving bytes, so a
      // Handoff this daemon just created materializes instead of 409ing.
      createNodeVaultCommandPorts(databaseOptions).drainAtStart();
      const readPorts = createNodeHandoffReadPorts();
      let handle: ArtifactReadHandle | undefined;
      try {
        const prepared = prepareHandoffFetch(readPorts, actor.value, (context.params?.id ?? "") as string, {
          kind: "body",
        });
        if (!prepared.ok) return void respondError(response, context, prepared.error);
        if (prepared.value.kind !== "body") {
          prepared.value.close();
          return void respondError(
            response,
            context,
            appError("INTERNAL_ERROR", "the prepared fetch carried no opened body"),
          );
        }
        // The safely opened descriptor is the one authority for size and bytes:
        // no reconstructed vault path is statSynced or reopened after this guard
        // (VLT-020, section 11.3).
        handle = prepared.value.body;
        const size = handle.sizeBytes;
        const etag = `"${prepared.value.artifact.sha256}"`;
        const originalName = prepared.value.artifact.originalName;
        // Precompute the basename-only printable-ASCII Content-Disposition filename
        // before admission or any header write so setHeader can never throw
        // ERR_INVALID_CHAR or leak directory segments (B1, SVC-012, §43.9).
        const safeFilename = headerSafeFilename(originalName);
        // Both admitted content and 416 retain the representation headers.
        // Delay setting them on other paths so settlement errors remain JSON.
        const setContentHeaders = (): void => {
          for (const [name, value] of Object.entries(SECURITY_HEADERS)) response.setHeader(name, value);
          response.setHeader("X-Request-Id", context.requestId);
          response.setHeader("ETag", etag);
          response.setHeader("Accept-Ranges", "bytes");
          // Section 11.2: .md and .txt serve as inline UTF-8 text for preview; every
          // other extension serves as an octet-stream attachment under its original name.
          // Section 43.9 (SVC-012): ?disposition=attachment forces attachment download
          // for every extension while preserving Content-Type and all other headers.
          if (/\.(md|txt)$/i.test(originalName)) {
            response.setHeader("Content-Type", "text/plain; charset=utf-8");
            if (disposition.value === "attachment") {
              response.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
            }
          } else {
            response.setHeader("Content-Type", "application/octet-stream");
            response.setHeader("Content-Disposition", `attachment; filename="${safeFilename}"`);
          }
        };
        // Honor RFC 9110 §13.1.5 If-Range: only evaluate Range when If-Range is
        // absent or matches the current strong ETag; otherwise ignore Range and
        // serve the complete 200 OK representation (B3, §43.3).
        const range = ifRangeMatchesEtag(rawHeaderValues(request, "if-range"), etag)
          ? request.headers.range
          : undefined;
        const match = range !== undefined ? /^bytes=(\d*)-(\d*)$/.exec(range.trim()) : null;
        let start = 0;
        let end = size - 1;
        let admitted = false;
        if (match !== null && !(match[1] === "" && match[2] === "")) {
          let rangeStart: number;
          let rangeEnd: number;
          if (match[1] === "") {
            // A suffix range serves the final N bytes (section 18.4, RFC 9110); a
            // suffix covering the whole file serves it all, and bytes=-0 is
            // unsatisfiable, like any range on an empty file.
            const suffix = Number(match[2]);
            rangeStart = suffix <= 0 ? Number.NaN : Math.max(0, size - suffix);
            rangeEnd = size - 1;
          } else {
            rangeStart = Number(match[1]);
            rangeEnd = match[2] === "" ? size - 1 : Number(match[2]);
          }
          if (Number.isNaN(rangeStart) || Number.isNaN(rangeEnd) || rangeStart > rangeEnd || rangeEnd >= size) {
            // Range admission precedes settlement (HND-012): an unsatisfiable
            // range records no first fetch and closes the opened descriptor
            // before the early response.
            handle.close();
            setContentHeaders();
            response.statusCode = 416;
            response.setHeader("Content-Range", `bytes */${size}`);
            response.end();
            return;
          }
          start = rangeStart;
          end = rangeEnd;
          admitted = true;
        }
        // A response that already stopped is not an admitted fetch (HND-012):
        // it settles nothing, and the opened descriptor is simply released.
        if (response.destroyed || response.writableEnded) {
          handle.close();
          return;
        }
        // Preserve the historical first-fetch protection and fail-fast write
        // fences before streaming, independently of successful current reading.
        const settled = prepared.value.admitFirstFetch();
        if (!settled.ok) {
          handle.close();
          return void respondError(response, context, settled.error);
        }
        setContentHeaders();
        response.statusCode = admitted ? 206 : 200;
        if (admitted) response.setHeader("Content-Range", `bytes ${start}-${end}/${size}`);
        response.setHeader("Content-Length", String(end - start + 1));
        const streamed = await streamArtifactBody(handle, response, start, end);
        if (streamed.closeFailure !== null) {
          daemonCompletionWarning(`Artifact serving cleanup failed: ${String(streamed.closeFailure.error)}`);
        }
        if (streamed.delivered) {
          const read = prepared.value.settleFirstFetch();
          if (!read.ok)
            daemonCompletionWarning(
              `Artifact delivered; current-Revision reading settlement failed (${read.error.code}): ${read.error.message}`,
            );
        }
      } catch (error) {
        // Contain every close or streaming failure and terminate the exchange
        // visibly: while the response can still carry an error it answers with
        // one, otherwise the truncated connection is the failure.
        if (!response.headersSent && !response.writableEnded) {
          respondError(response, context, appError("INTERNAL_ERROR", `serving the Artifact failed: ${String(error)}`));
        } else if (!response.writableEnded) {
          response.destroy();
        } else {
          daemonCompletionWarning(`Artifact response completed; serving or read settlement failed: ${String(error)}`);
        }
      } finally {
        // Every exit disposes the acquired descriptor: the streaming helper
        // and the early admission paths may already have closed it — the
        // single-attempt ownership makes this idempotent — and a backstop
        // disposal failure must never reject the handler or touch a response
        // it no longer owns.
        try {
          handle?.close();
        } catch {
          // Ownership was consumed; a failed backstop close stays contained.
        }
        readPorts.close();
      }
    },
  });
  add({
    method: "POST",
    pattern: "/api/v1/handoffs/{id}/artifact/reveal",
    handler: async (_request, response, context) => {
      const actor = contextActor(context);
      if (!actor.ok) return void respondError(response, context, actor.error);
      // Reveal prepares the same authorized safe local path a fetch would, but
      // never settles a first fetch: only the CLI fetch command and an admitted
      // content response record one (HND-012, section 11.3).
      const prepared = withPorts(createNodeHandoffReadPorts(), (ports) =>
        prepareHandoffFetch(ports, actor.value, (context.params?.id ?? "") as string, { kind: "local-path" }),
      );
      if (!prepared.ok) return void respondError(response, context, prepared.error);
      if (prepared.value.kind !== "local-path") {
        prepared.value.close();
        return void respondError(
          response,
          context,
          appError("INTERNAL_ERROR", "the prepared fetch carried no local path"),
        );
      }
      return void respond(response, context, { ok: true, value: { localPath: prepared.value.localPath } });
    },
  });

  return routes;
}

/** The largest chunk one bounded serving read copies (NFR-005 bounded buffers). */
const ARTIFACT_SERVING_CHUNK_BYTES = 1024 * 1024;

/**
 * Streams one safely opened Artifact body to the response (section 18.4): the
 * loop reads bounded chunks from the SAME opened descriptor the route
 * validated, applies backpressure by waiting for drain, stops on client
 * close, error, or abort, and closes the descriptor exactly once on end,
 * failure, or cancellation. A read that returns no bytes before the admitted
 * end, or a response that stops early, terminates visibly — the truncated
 * connection is the failure — instead of spinning or silently claiming the
 * promised Content-Length. No whole body is buffered and no pathname is
 * reopened after the guard. A descriptor close failure is returned separately
 * after the response terminates, preserving the independently observed delivery
 * result. Delivery requires the response's finish event, not merely queued
 * writes or an end call; premature close/error does not establish delivery.
 */
export async function streamArtifactBody(
  handle: ArtifactReadHandle,
  response: ServerResponse,
  start: number,
  end: number,
): Promise<{ delivered: boolean; closeFailure: { error: unknown } | null }> {
  let position = start;
  let complete = false;
  const closeHandle = (): void => {
    handle.close();
  };
  // A response that fails or closes mid-stream must not crash the daemon on a
  // late write error; the loop notices the stopped response and terminates.
  let responseFailed = false;
  response.on("error", () => {
    responseFailed = true;
  });
  const waitDrain = (): Promise<"drain" | "stopped"> => {
    // A response that already stopped may never emit another close or drain,
    // so the wait answers immediately instead of retaining the handle on a
    // pending promise.
    if (response.destroyed || response.writableEnded) return Promise.resolve("stopped");
    return new Promise((resolve) => {
      const onDrain = (): void => {
        cleanup();
        resolve("drain");
      };
      const onClose = (): void => {
        cleanup();
        resolve("stopped");
      };
      const onError = (): void => {
        cleanup();
        resolve("stopped");
      };
      const cleanup = (): void => {
        response.removeListener("drain", onDrain);
        response.removeListener("close", onClose);
        response.removeListener("error", onError);
      };
      response.once("drain", onDrain);
      response.once("close", onClose);
      response.once("error", onError);
    });
  };
  let closeFailure: unknown;
  let closeFailureRecorded = false;
  let delivered = false;
  try {
    while (position <= end) {
      if (response.destroyed || response.writableEnded) break;
      const read = handle.read(position, Math.min(ARTIFACT_SERVING_CHUNK_BYTES, end - position + 1));
      if (!read.ok) break;
      // Zero bytes before the admitted end must terminate visibly, never loop.
      if (read.value.byteLength === 0) break;
      position += read.value.byteLength;
      const writable = response.write(read.value);
      if (!writable && position <= end) {
        if ((await waitDrain()) === "stopped") break;
      }
    }
    complete = position > end;
  } catch {
    // A synchronous write failure on a stopped response terminates the stream;
    // the finally block closes the descriptor and destroys the response.
  } finally {
    try {
      closeHandle();
    } catch (error) {
      closeFailure = error;
      closeFailureRecorded = true;
    }
    if (complete && !response.destroyed && !response.writableEnded && !responseFailed) {
      delivered = await new Promise<boolean>((resolve) => {
        const cleanup = () => {
          response.removeListener("finish", onFinish);
          response.removeListener("close", onClose);
          response.removeListener("error", onError);
        };
        const finish = (success: boolean) => {
          cleanup();
          resolve(success);
        };
        const onFinish = () => finish(!responseFailed);
        const onClose = () => finish(false);
        const onError = () => finish(false);
        response.once("finish", onFinish);
        response.once("close", onClose);
        response.once("error", onError);
        try {
          response.end();
        } catch {
          response.destroy();
          finish(false);
        }
      });
    } else if (!response.writableEnded) {
      // The admitted bytes were not fully served; destroy the response so the
      // client sees the truncation instead of a silent short body.
      response.destroy();
    }
  }
  // Cleanup cannot erase a proven finish or manufacture one after failure.
  // The caller reports the diagnostic without rewriting a completed response.
  return { delivered, closeFailure: closeFailureRecorded ? { error: closeFailure } : null };
}

/** Rejects a missing or non-numeric expectation honestly instead of letting NaN silently fail every comparison. */

/**
 * Produces a basename-only, printable-ASCII filename safe to quote inside an
 * HTTP `Content-Disposition: attachment; filename="..."` header (SVC-012, §43.9):
 * - Strips any POSIX (`/`) or Windows (`\`) directory prefix so path segments
 *   never leak into the `remote_safe` header.
 * - Replaces control bytes (`< 0x20`, `0x7F`), non-ASCII (`> 0x7E`), `"`, and `\`
 *   with `_` so `response.setHeader(...)` never throws `ERR_INVALID_CHAR`.
 * - Trims outer spaces and falls back to `"artifact"` when empty or dot-only.
 */
export function headerSafeFilename(name: string): string {
  const lastSeparator = Math.max(name.lastIndexOf("/"), name.lastIndexOf("\\"));
  const base = lastSeparator === -1 ? name : name.slice(lastSeparator + 1);
  let safe = "";
  for (const ch of base) {
    const code = ch.codePointAt(0) ?? 0;
    if (code < 0x20 || code > 0x7e || ch === '"' || ch === "\\") {
      safe += "_";
    } else {
      safe += ch;
    }
  }
  const trimmed = safe.trim();
  if (trimmed === "" || trimmed === "." || trimmed === "..") {
    return "artifact";
  }
  return trimmed;
}

/**
 * Evaluates RFC 9110 §13.1.5 `If-Range` against the current strong Artifact ETag.
 * Absent `If-Range` permits `Range` processing; when present, `Range` is honored
 * only on a single exact strong entity-tag match (weak `W/...`, stale ETags,
 * HTTP-dates, or duplicate headers fail `If-Range` and fall back to full `200 OK`).
 */
export function ifRangeMatchesEtag(rawValues: readonly string[], etag: string): boolean {
  if (rawValues.length === 0) return true;
  if (rawValues.length > 1) return false;
  const value = (rawValues[0] ?? "").trim();
  if (value.startsWith("W/")) return false;
  return value === etag;
}

export type ArtifactContentDisposition = "attachment" | undefined;

function rawQueryStringOf(input: string | URL): string {
  const raw = typeof input === "string" ? input : input.search;
  const queryIndex = raw.indexOf("?");
  if (queryIndex === -1) return "";
  const hashIndex = raw.indexOf("#", queryIndex + 1);
  return hashIndex === -1 ? raw.slice(queryIndex + 1) : raw.slice(queryIndex + 1, hashIndex);
}

function strictDecodeQueryToken(raw: string): Result<string, AppError> {
  const withSpaces = raw.replaceAll("+", " ");
  try {
    return ok(decodeURIComponent(withSpaces));
  } catch (error) {
    if (error instanceof URIError) {
      return err(
        appError("CONFIG_INVALID", "Query string contains malformed percent-encoding or invalid UTF-8", {
          parameter: "disposition",
        }),
      );
    }
    throw error;
  }
}

/**
 * Strictly validates the optional `disposition` query parameter on
 * `GET /api/v1/handoffs/{id}/artifact/content` (SVC-012, §43.9):
 * - Omitted `disposition` returns `ok(undefined)` (preserving default behavior).
 * - Exact lowercase `disposition=attachment` (appearing at most once) returns `ok("attachment")`.
 * - Any other value (empty, `inline`, uppercase/whitespace, duplicate, missing `=`,
 *   or malformed percent-encoding / invalid UTF-8) fails with `422 CONFIG_INVALID`.
 */
export function parseArtifactContentDisposition(input: string | URL): Result<ArtifactContentDisposition, AppError> {
  const rawQuery = rawQueryStringOf(input);
  if (rawQuery === "") return ok(undefined);
  let seen = false;
  let disposition: ArtifactContentDisposition;
  for (const pair of rawQuery.split("&")) {
    if (pair === "") continue;
    const eq = pair.indexOf("=");
    const hasEquals = eq !== -1;
    const rawKey = hasEquals ? pair.slice(0, eq) : pair;
    const rawValue = hasEquals ? pair.slice(eq + 1) : "";
    const decodedKey = strictDecodeQueryToken(rawKey);
    if (!decodedKey.ok) return decodedKey;
    if (decodedKey.value !== "disposition") continue;
    if (seen) {
      return err(
        appError("CONFIG_INVALID", "Duplicate query parameter: disposition", {
          parameter: "disposition",
        }),
      );
    }
    seen = true;
    const decodedValue = strictDecodeQueryToken(rawValue);
    if (!decodedValue.ok) return decodedValue;
    if (!hasEquals || decodedValue.value !== "attachment") {
      return err(
        appError("CONFIG_INVALID", "The disposition query parameter accepts only 'attachment'", {
          parameter: "disposition",
        }),
      );
    }
    disposition = "attachment";
  }
  return ok(disposition);
}
