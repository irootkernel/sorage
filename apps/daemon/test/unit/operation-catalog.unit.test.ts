import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { ERROR_CODES, errorSpec } from "@sorage/core";
import { describe, expect, it } from "vitest";
import {
  buildOperationManifest,
  catalogRouteFlags,
  classifyContentType,
  classifyReviseJsonBody,
  ERROR_CATALOG,
  parseMediaType,
} from "../../src/operation-catalog";
import { buildOpenApiV1Json, OPENAPI_V1_DIGEST } from "../../src/openapi-v1";

const repoRoot = fileURLToPath(new URL("../../../..", import.meta.url));
const toolchainSh = join(repoRoot, "scripts/toolchain.sh");
const trackedOpenApiPath = join(repoRoot, "docs/specs/schemas/openapi-v1.json");

describe("parseMediaType and classifyContentType (B3)", () => {
  it("extracts lowercase media type without parameters", () => {
    expect(parseMediaType(undefined)).toBe("");
    expect(parseMediaType("")).toBe("");
    expect(parseMediaType("Application/JSON; charset=utf-8")).toBe("application/json");
    expect(parseMediaType("  Multipart/Form-Data; boundary=abc  ")).toBe("multipart/form-data");
    expect(parseMediaType("text/plain")).toBe("text/plain");
  });

  it("distinguishes absent Content-Type from explicit empty, malformed, duplicate, or unsupported values", () => {
    expect(classifyContentType([])).toEqual({ kind: "absent" });
    expect(classifyContentType(["application/json"])).toEqual({ kind: "json", mediaType: "application/json" });
    expect(classifyContentType(["Application/JSON; charset=utf-8"])).toEqual({
      kind: "json",
      mediaType: "application/json",
    });
    expect(classifyContentType(["  Multipart/Form-Data; boundary=b  "])).toEqual({
      kind: "multipart",
      mediaType: "multipart/form-data",
    });
    for (const bad of [[""], ["   "], ["; charset=utf-8"], ["text/plain"], ["application/json", "application/json"]]) {
      expect(classifyContentType(bad).kind, JSON.stringify(bad)).toBe("unsupported");
    }
  });
});

describe("classifyReviseJsonBody (SVC-006)", () => {
  it("classifies valid ReviseByPath and ReviseNoChange shapes", () => {
    expect(classifyReviseJsonBody({ path: "/tmp/doc.md" })).toEqual({
      ok: true,
      value: { variant: "ReviseByPath", path: "/tmp/doc.md", allowExternalSource: false },
    });
    expect(classifyReviseJsonBody({ path: "/tmp/doc.md", allowExternalSource: true })).toEqual({
      ok: true,
      value: { variant: "ReviseByPath", path: "/tmp/doc.md", allowExternalSource: true },
    });
    expect(classifyReviseJsonBody({ noChange: true, reason: "Clarified in review" })).toEqual({
      ok: true,
      value: { variant: "ReviseNoChange", reason: "Clarified in review" },
    });
  });

  it("refuses 0-match bodies with CONFIG_INVALID", () => {
    for (const body of [
      {},
      { expectedRowVersion: 2, as: "sender" },
      { path: "" },
      { path: "   " },
      { path: 123 },
      { path: "/tmp/a.md", allowExternalSource: "yes" },
      { allowExternalSource: true },
      { noChange: false, reason: "x" },
      { noChange: true },
      { noChange: true, reason: "" },
      { noChange: true, reason: "   " },
      { noChange: true, reason: 42 },
      { reason: "missing noChange" },
    ]) {
      const result = classifyReviseJsonBody(body);
      expect(result.ok, JSON.stringify(body)).toBe(false);
      if (!result.ok) expect(result.error.code).toBe("CONFIG_INVALID");
    }
  });

  it("refuses >1-shape mixed bodies with CONFIG_INVALID", () => {
    for (const body of [
      { path: "/tmp/a.md", noChange: true, reason: "both" },
      { path: "/tmp/a.md", noChange: false },
      { path: "/tmp/a.md", reason: "mixed" },
      { noChange: true, reason: "mixed", allowExternalSource: true },
      { noChange: true, reason: "mixed", allowExternalSource: false },
    ]) {
      const result = classifyReviseJsonBody(body);
      expect(result.ok, JSON.stringify(body)).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("CONFIG_INVALID");
        expect(result.error.details).toEqual({ matchedShapes: ["ReviseByPath", "ReviseNoChange"] });
      }
    }
  });
});

describe("catalogRouteFlags and build-openapi --check drift gate", () => {
  it("throws when asked for a route absent from OPERATION_CATALOG", () => {
    expect(() => catalogRouteFlags("GET", "/api/v1/does-not-exist")).toThrow(/missing from OPERATION_CATALOG/);
  });

  it("produces deterministic OpenAPI bytes and fails --check without mutating stale files", () => {
    const dir = mkdtempSync(join(tmpdir(), "sorage-openapi-check-"));
    try {
      const stale = join(dir, "openapi-v1.json");
      writeFileSync(stale, '{"stale":true}\n', "utf8");
      const failed = spawnSync(
        "/bin/sh",
        [toolchainSh, "bun", "run", "build:openapi", "--", "--check", "--out", stale],
        {
          cwd: repoRoot,
          encoding: "utf8",
        },
      );
      expect(failed.status).not.toBe(0);
      // Read-only --check must never overwrite the target file.
      expect(readFileSync(stale, "utf8")).toBe('{"stale":true}\n');

      const generated = spawnSync("/bin/sh", [toolchainSh, "bun", "run", "build:openapi", "--", "--out", stale], {
        cwd: repoRoot,
        encoding: "utf8",
      });
      expect(generated.status, generated.stderr).toBe(0);
      expect(readFileSync(stale, "utf8")).toBe(buildOpenApiV1Json());
      expect(readFileSync(stale)).toEqual(readFileSync(trackedOpenApiPath));

      const passed = spawnSync(
        "/bin/sh",
        [toolchainSh, "bun", "run", "build:openapi", "--", "--check", "--out", stale],
        {
          cwd: repoRoot,
          encoding: "utf8",
        },
      );
      expect(passed.status, passed.stderr).toBe(0);
      expect(OPENAPI_V1_DIGEST).toMatch(/^sha256:[0-9a-f]{64}$/);
      expect(buildOperationManifest().errors).toHaveLength(ERROR_CODES.length);
      expect(ERROR_CATALOG).toHaveLength(76);
      for (const entry of ERROR_CATALOG) {
        expect(entry.http_status).toBe(errorSpec(entry.code).httpStatus);
      }
      expect(catalogRouteFlags("GET", "/api/v1/backup/status")).toMatchObject({
        operationId: "backup.status",
        passiveReadAllowed: true,
        zeroWrite: true,
      });
      for (const [path, operationId] of [
        ["/api/v1/changes", "runtime.changes"],
        ["/api/v1/channels", "channel.list"],
        ["/api/v1/channels/{channel}", "channel.get"],
        ["/api/v1/channels/{channel}/messages", "channel.messages"],
      ] as const) {
        const flags = catalogRouteFlags("GET", path);
        expect(flags, path).toEqual({
          operationId,
          passiveReadAllowed: true,
          zeroWrite: true,
        });
      }
      expect(catalogRouteFlags("GET", "/api/v1/handoffs/{id}/artifact/content").passiveReadAllowed).toBeUndefined();
      expect(catalogRouteFlags("GET", "/api/v1/diagnostics").passiveReadAllowed).toBeUndefined();
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
