import { cpSync, existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, describe, expect, it } from "vitest";

/** Structural packaging, link, frontmatter, error-code, and worked-example schema checks across all five shipped skills. */
const skillsRoot = fileURLToPath(new URL("../../skills", import.meta.url));
const checkout = resolve(skillsRoot, "..");
const skillNames = ["use-sorage", "supervise-channel", "report-channel", "start-exchange", "join-exchange"] as const;
const root = mkdtempSync(join(tmpdir(), "sorage-standalone-skills-"));
const copies = new Map<string, string>();
for (const name of skillNames) {
  const dest = join(root, name);
  cpSync(join(skillsRoot, name), dest, { recursive: true });
  copies.set(name, dest);
}
afterAll(() => rmSync(root, { recursive: true, force: true }));

interface JsonSchema {
  type?: "object" | "array" | "string" | "integer" | "boolean";
  const?: unknown;
  enum?: unknown[];
  minimum?: number;
  maximum?: number;
  minItems?: number;
  required?: string[];
  properties?: Record<string, JsonSchema>;
  items?: JsonSchema;
  additionalProperties?: boolean;
  oneOf?: JsonSchema[];
  anyOf?: JsonSchema[];
  allOf?: JsonSchema[];
  not?: JsonSchema;
  if?: JsonSchema;
  then?: JsonSchema;
}

interface PublishedTool {
  name: string;
  inputSchema: JsonSchema;
}

function schemaErrors(schema: JsonSchema, value: unknown, path: string): string[] {
  const errors: string[] = [];
  if (schema.type === "object" && (typeof value !== "object" || value === null || Array.isArray(value))) {
    return [`${path}: expected object`];
  }
  if (schema.type === "array" && !Array.isArray(value)) return [`${path}: expected array`];
  if (schema.type === "string" && typeof value !== "string") return [`${path}: expected string`];
  if (schema.type === "boolean" && typeof value !== "boolean") return [`${path}: expected boolean`];
  if (schema.type === "integer" && (typeof value !== "number" || !Number.isInteger(value))) {
    return [`${path}: expected integer`];
  }
  if (Object.hasOwn(schema, "const") && value !== schema.const)
    errors.push(`${path}: expected const ${JSON.stringify(schema.const)}`);
  if (schema.enum !== undefined && !schema.enum.includes(value))
    errors.push(`${path}: expected one of ${JSON.stringify(schema.enum)}`);
  if (typeof value === "number") {
    if (schema.minimum !== undefined && value < schema.minimum)
      errors.push(`${path}: ${value} < minimum ${schema.minimum}`);
    if (schema.maximum !== undefined && value > schema.maximum)
      errors.push(`${path}: ${value} > maximum ${schema.maximum}`);
  }
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems)
      errors.push(`${path}: length < minItems ${schema.minItems}`);
    if (schema.items !== undefined) {
      for (let index = 0; index < value.length; index++) {
        errors.push(...schemaErrors(schema.items as JsonSchema, value[index], `${path}[${index}]`));
      }
    }
  }
  if (typeof value === "object" && value !== null && !Array.isArray(value)) {
    const record = value as Record<string, unknown>;
    for (const key of schema.required ?? []) {
      if (!Object.hasOwn(record, key)) errors.push(`${path}: missing required property '${key}'`);
    }
    if (schema.additionalProperties === false && schema.properties !== undefined) {
      for (const key of Object.keys(record)) {
        if (!Object.hasOwn(schema.properties, key)) errors.push(`${path}: unknown property '${key}'`);
      }
    }
    if (schema.properties !== undefined) {
      for (const [key, propSchema] of Object.entries(schema.properties)) {
        if (Object.hasOwn(record, key)) errors.push(...schemaErrors(propSchema, record[key], `${path}.${key}`));
      }
    }
  }
  if (schema.oneOf !== undefined) {
    const matches = schema.oneOf.filter((branch) => schemaErrors(branch, value, path).length === 0).length;
    if (matches !== 1) errors.push(`${path}: expected exactly one oneOf branch to match (matched ${matches})`);
  }
  if (schema.anyOf !== undefined && !schema.anyOf.some((branch) => schemaErrors(branch, value, path).length === 0)) {
    errors.push(`${path}: expected at least one anyOf branch to match`);
  }
  if (schema.allOf !== undefined) {
    for (const branch of schema.allOf) errors.push(...schemaErrors(branch, value, path));
  }
  if (schema.not !== undefined && schemaErrors(schema.not, value, path).length === 0) {
    errors.push(`${path}: matched forbidden 'not' schema`);
  }
  if (schema.if !== undefined && schema.then !== undefined && schemaErrors(schema.if, value, path).length === 0) {
    errors.push(...schemaErrors(schema.then, value, path));
  }
  return errors;
}

const allPublishedTools = (
  JSON.parse(readFileSync(join(checkout, "apps/cli/test/contract/golden/mcp-tools.json"), "utf8")) as {
    toolsResult: { tools: PublishedTool[] };
  }
).toolsResult.tools;
const publishedToolsByName = new Map(allPublishedTools.map((tool) => [tool.name, tool]));
const errorCodes = new Set(
  (
    JSON.parse(readFileSync(join(checkout, "apps/cli/test/contract/golden/error-renderings.json"), "utf8")) as {
      code: string;
    }[]
  ).map(({ code }) => code),
);
const errorNamespaces = new Set([...errorCodes].map((code) => code.split("_")[0]));

function collectMarkdownFiles(dir: string, rootDir = dir): string[] {
  const files: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const path = join(dir, entry.name);
    expect(entry.isSymbolicLink(), path).toBe(false);
    if (entry.isDirectory()) {
      files.push(...collectMarkdownFiles(path, rootDir));
    } else if (entry.name.endsWith(".md")) {
      files.push(path);
    }
  }
  return files;
}

function assertStandaloneLinks(rootDir: string) {
  const files = collectMarkdownFiles(rootDir);
  for (const path of files) {
    for (const match of readFileSync(path, "utf8").matchAll(/\]\(([^)\s]+)\)/g)) {
      const target = match[1] as string;
      if (/^https:\/\//.test(target)) {
        const url = new URL(target);
        expect(url.host, target).toBe("github.com");
        const prefix = "/irootkernel/sorage/blob/main/";
        expect(url.pathname.startsWith(prefix), target).toBe(true);
        expect(existsSync(resolve(checkout, url.pathname.slice(prefix.length))), target).toBe(true);
        continue;
      }
      if (target.startsWith("#")) continue;
      expect(isAbsolute(target), target).toBe(false);
      const resolved = resolve(dirname(path), decodeURIComponent(target.split("#")[0] as string));
      expect(relative(rootDir, resolved).startsWith(".."), target).toBe(false);
      expect(existsSync(resolved), target).toBe(true);
    }
  }
}

function assertFrontmatter(body: string, expectedName: string) {
  expect(body.startsWith("---\n"), expectedName).toBe(true);
  const frontmatterEnd = body.indexOf("\n---\n", 4);
  expect(frontmatterEnd, `${expectedName} SKILL.md frontmatter must have a closing --- delimiter`).toBeGreaterThan(0);
  const frontmatter = body.slice(0, frontmatterEnd);
  expect(frontmatter, expectedName).toContain(`name: ${expectedName}`);
  expect(frontmatter, expectedName).toMatch(/description: \S/);
}

function assertErrorVocabulary(files: Map<string, string>) {
  const checked = [...files.values()].flatMap((body) =>
    [...body.matchAll(/`([A-Z][A-Z0-9]*(?:_[A-Z0-9]+)+)`/g)]
      .map((match) => match[1] as string)
      .filter((code) => errorNamespaces.has(code.split("_")[0])),
  );
  expect(checked.length, "the error vocabulary must not be empty").toBeGreaterThan(0);
  for (const code of checked) expect(errorCodes.has(code), code).toBe(true);
}

function extractJsonToolCalls(body: string): { tool: string; arguments: Record<string, unknown> }[] {
  return [...body.matchAll(/```json\n([\s\S]*?)\n```/g)].map(
    ([, json]) => JSON.parse(json as string) as { tool: string; arguments: Record<string, unknown> },
  );
}

function assertToolCallsMatchSchemas(calls: { tool: string; arguments: Record<string, unknown> }[]) {
  expect(calls.length).toBeGreaterThan(0);
  for (const call of calls) {
    const schema = publishedToolsByName.get(call.tool)?.inputSchema;
    expect(schema, call.tool).toBeDefined();
    expect(schemaErrors(schema as JsonSchema, call.arguments, call.tool), call.tool).toEqual([]);
    expect(call.arguments.cwd, call.tool).toMatch(/^\//);
  }
}

function assertNoMcpSchemaTables(files: Map<string, string>) {
  for (const [file, body] of files) {
    expect(body, file).not.toMatch(/^\| Tool \| Required properties \| Other properties \|/m);
    expect(body, file).not.toMatch(/^\| `(?:handoff|memo|project|channel)_[a-z_]+` \| [^|]+ \| [^|]+ \|/m);
  }
}

describe("all five shipped standalone skills", () => {
  it("copies all five skill directories outside the checkout with no symlinks, valid frontmatter, and self-contained links", () => {
    expect(readdirSync(root).sort()).toEqual([...skillNames].sort());
    for (const name of skillNames) {
      const copy = copies.get(name) as string;
      expect(relative(checkout, copy).startsWith(".."), name).toBe(true);
      const skillPath = join(copy, "SKILL.md");
      expect(existsSync(skillPath), name).toBe(true);
      const body = readFileSync(skillPath, "utf8");
      expect(body).toEqual(readFileSync(join(skillsRoot, name, "SKILL.md"), "utf8"));
      assertFrontmatter(body, name);
      assertStandaloneLinks(copy);
    }
  });

  it("enforces the expected directory layout for each shipped skill", () => {
    const useSorage = copies.get("use-sorage") as string;
    const useSorageEntry = readFileSync(join(useSorage, "SKILL.md"), "utf8");
    expect(readdirSync(join(useSorage, "references")).sort()).toEqual(["handoffs.md", "project-memos.md"]);
    expect(existsSync(join(useSorage, "references", "channels.md"))).toBe(false);
    for (const ref of ["handoffs.md", "project-memos.md"]) {
      const body = readFileSync(join(useSorage, "references", ref), "utf8");
      expect(body.startsWith("# "), ref).toBe(true);
      expect(
        body.split("\n").filter((line) => line.startsWith("# ")),
        ref,
      ).toHaveLength(1);
      expect(useSorageEntry, ref).toContain(`](references/${ref})`);
      expect(body, ref).toContain("](../SKILL.md)");
    }

    const reportChannel = copies.get("report-channel") as string;
    expect(readdirSync(reportChannel)).toEqual(["SKILL.md"]);
    expect(existsSync(join(reportChannel, "references"))).toBe(false);

    const superviseChannel = copies.get("supervise-channel") as string;
    expect(readdirSync(superviseChannel)).toEqual(["SKILL.md"]);

    for (const exchange of ["start-exchange", "join-exchange"]) {
      const copy = copies.get(exchange) as string;
      expect(existsSync(join(copy, "references", "exchange-loop.md")), exchange).toBe(true);
      expect(readFileSync(join(copy, "SKILL.md"), "utf8"), exchange).toContain("](references/exchange-loop.md)");
    }
  });

  it("keeps no four-column MCP schema tables and cites only published error codes across use-sorage, supervise-channel, and report-channel", () => {
    const useSorage = copies.get("use-sorage") as string;
    const files = new Map<string, string>([
      ["use-sorage/SKILL.md", readFileSync(join(useSorage, "SKILL.md"), "utf8")],
      ["use-sorage/references/handoffs.md", readFileSync(join(useSorage, "references/handoffs.md"), "utf8")],
      ["use-sorage/references/project-memos.md", readFileSync(join(useSorage, "references/project-memos.md"), "utf8")],
      ["supervise-channel/SKILL.md", readFileSync(join(copies.get("supervise-channel") as string, "SKILL.md"), "utf8")],
      ["report-channel/SKILL.md", readFileSync(join(copies.get("report-channel") as string, "SKILL.md"), "utf8")],
    ]);
    assertNoMcpSchemaTables(files);
    assertErrorVocabulary(files);
  });

  it("validates every worked JSON MCP call example against mcp-tools.json and role isolation", () => {
    const handoffCalls = extractJsonToolCalls(
      readFileSync(join(copies.get("use-sorage") as string, "references/handoffs.md"), "utf8"),
    );
    assertToolCallsMatchSchemas(handoffCalls);
    expect(handoffCalls.map(({ tool }) => tool)).toEqual([
      "handoff_get",
      "handoff_fetch",
      "handoff_processing_start",
      "handoff_comment_set",
      "handoff_processing_complete",
      "handoff_get",
      "handoff_comment_show",
    ]);

    const superviseCalls = extractJsonToolCalls(
      readFileSync(join(copies.get("supervise-channel") as string, "SKILL.md"), "utf8"),
    );
    assertToolCallsMatchSchemas(superviseCalls);
    expect(superviseCalls.map(({ tool }) => tool)).toEqual([
      "channel_create",
      "channel_add",
      "channel_messages",
      "channel_ack",
    ]);
    expect(superviseCalls.map(({ tool }) => tool)).not.toContain("channel_post");

    const reportCalls = extractJsonToolCalls(
      readFileSync(join(copies.get("report-channel") as string, "SKILL.md"), "utf8"),
    );
    assertToolCallsMatchSchemas(reportCalls);
    expect(reportCalls.map(({ tool }) => tool)).toEqual(["channel_post"]);
  });

  it("rejects invalid types, enums, ranges, and exclusive source violations against published inputSchemas", () => {
    const commentSet = publishedToolsByName.get("handoff_comment_set")?.inputSchema as JsonSchema;
    expect(
      schemaErrors(
        commentSet,
        { handoffId: "h", expectedRevision: "1", expectedRowVersion: 1, text: "ok" },
        "handoff_comment_set",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      schemaErrors(
        commentSet,
        { handoffId: "h", expectedRevision: 1, expectedRowVersion: 1, text: "ok", purpose: "invalid" },
        "handoff_comment_set",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      schemaErrors(
        commentSet,
        { handoffId: "h", expectedRevision: 1, expectedRowVersion: 1, text: "ok", file: "a.md" },
        "handoff_comment_set",
      ).length,
    ).toBeGreaterThan(0);
    expect(
      schemaErrors(
        commentSet,
        { handoffId: "h", expectedRevision: 0, expectedRowVersion: 1, text: "ok" },
        "handoff_comment_set",
      ).length,
    ).toBeGreaterThan(0);
  });
});
