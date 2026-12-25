import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { request as httpRequest } from "node:http";
import { type AddressInfo, createServer as createNetServer } from "node:net";
import { join } from "node:path";
import { expect } from "vitest";
import { registerCleanup, sorage } from "./helpers";

export interface HttpResponse {
  status: number;
  headers: Record<string, string | string[] | undefined>;
  body: string;
  rawBytes: Buffer;
}

export interface DaemonRecord {
  pid: number;
  host: string;
  port: number;
  socketPath: string;
  startedAt: string;
  version: string;
  installationId: string;
}

export type HttpTarget = { socketPath: string } | { host: string; port: number };

/** Creates a short temp home whose `run/daemon.sock` always fits within the 103-byte Unix socket limit. */
export function shortTempHome(prefix = "sre2e-"): string {
  const base = existsSync("/private/tmp") ? "/private/tmp" : "/tmp";
  const dir = mkdtempSync(join(base, prefix));
  registerCleanup(() => rmSync(dir, { recursive: true, force: true }));
  const sockPath = join(dir, "run", "daemon.sock");
  expect(Buffer.byteLength(sockPath, "utf8")).toBeLessThanOrEqual(103);
  return dir;
}

export function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const probe = createNetServer();
    probe.listen(0, "127.0.0.1", () => {
      const port = (probe.address() as AddressInfo).port;
      probe.close(() => resolve(port));
    });
    probe.on("error", reject);
  });
}

export function apiTokenOf(home: string): string {
  return readFileSync(join(home, "state", "api-token"), "utf8").trim();
}

export function daemonRecordOf(home: string): DaemonRecord {
  return JSON.parse(readFileSync(join(home, "run", "daemon.json"), "utf8")) as DaemonRecord;
}

export function sendHttp(
  target: HttpTarget,
  path: string,
  init: {
    method?: string | undefined;
    host?: string | null | undefined;
    bearer?: string | undefined;
    body?: unknown;
    rawBody?: Buffer | string | undefined;
    contentType?: string | undefined;
    headers?: Record<string, string | string[]> | undefined;
  } = {},
): Promise<HttpResponse> {
  const payload =
    init.rawBody !== undefined ? init.rawBody : init.body !== undefined ? JSON.stringify(init.body) : undefined;
  const headers: Record<string, string | string[]> = {};
  if (init.host !== null) {
    headers.host = init.host ?? ("socketPath" in target ? "localhost" : `127.0.0.1:${target.port}`);
  }
  if (init.bearer !== undefined) headers.authorization = `Bearer ${init.bearer}`;
  if (init.contentType !== undefined) headers["content-type"] = init.contentType;
  else if (init.body !== undefined) headers["content-type"] = "application/json";
  if (payload !== undefined) headers["content-length"] = String(Buffer.byteLength(payload));
  if (init.headers !== undefined) {
    for (const [key, value] of Object.entries(init.headers)) {
      headers[key] = value;
    }
  }
  return new Promise((resolve, reject) => {
    const outgoing = httpRequest(
      {
        ...target,
        path,
        method: init.method ?? "GET",
        headers,
        agent: false,
      },
      (response) => {
        const chunks: Buffer[] = [];
        response.on("data", (chunk: Buffer) => chunks.push(chunk));
        response.on("end", () => {
          const rawBytes = Buffer.concat(chunks);
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body: rawBytes.toString("utf8"),
            rawBytes,
          });
        });
      },
    );
    outgoing.on("error", reject);
    if (payload !== undefined) outgoing.write(payload);
    outgoing.end();
  });
}

export function jsonOf<T = Record<string, unknown>>(response: HttpResponse): T {
  return JSON.parse(response.body) as T;
}

/** Builds a raw RFC 7578 multipart/form-data payload for Memo create/update routes (interface section 38.2). */
export function buildMemoMultipart(
  meta: Record<string, unknown>,
  body?: string | Buffer,
): { contentType: string; payload: Buffer } {
  const boundary = `----sorage-memo-${randomUUID()}`;
  const chunks: Buffer[] = [];
  chunks.push(
    Buffer.from(
      `--${boundary}\r\nContent-Disposition: form-data; name="meta"\r\nContent-Type: application/json; charset=utf-8\r\n\r\n`,
      "utf8",
    ),
  );
  chunks.push(Buffer.from(JSON.stringify(meta), "utf8"));
  chunks.push(Buffer.from("\r\n", "utf8"));
  if (body !== undefined) {
    chunks.push(
      Buffer.from(
        `--${boundary}\r\nContent-Disposition: form-data; name="body"\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n`,
        "utf8",
      ),
    );
    chunks.push(typeof body === "string" ? Buffer.from(body, "utf8") : body);
    chunks.push(Buffer.from("\r\n", "utf8"));
  }
  chunks.push(Buffer.from(`--${boundary}--\r\n`, "utf8"));
  return {
    contentType: `multipart/form-data; boundary=${boundary}`,
    payload: Buffer.concat(chunks),
  };
}

export function cliJson<T = Record<string, unknown>>(
  args: string[],
  options: { home: string; cwd?: string | undefined; env?: Record<string, string> | undefined },
): T {
  const run = sorage([...args, "--json"], options);
  expect(run.status, `${args.join(" ")}: ${run.stderr}`).toBe(0);
  return (JSON.parse(run.stdout) as { data: T }).data;
}

export async function startIsolatedDaemon(
  prefix: string,
  options: { initializeGit?: boolean | undefined } = {},
): Promise<{
  home: string;
  port: number;
  socketPath: string;
  token: string;
  installationId: string;
  loopback: { host: string; port: number };
  uds: { socketPath: string };
}> {
  const home = shortTempHome(prefix);
  const port = await freePort();
  const initArgs = ["init", "--vault", join(home, "vault"), "--non-interactive"];
  if (options.initializeGit) initArgs.push("--initialize-git");
  cliJson(initArgs, { home });
  cliJson(["config", "set", "server.port", String(port), "--as-user"], { home });
  cliJson(["daemon", "start"], { home });
  registerCleanup(() => {
    sorage(["daemon", "stop", "--json"], { home });
  });
  const record = daemonRecordOf(home);
  return {
    home,
    port,
    socketPath: record.socketPath,
    token: apiTokenOf(home),
    installationId: record.installationId,
    loopback: { host: "127.0.0.1", port },
    uds: { socketPath: record.socketPath },
  };
}
