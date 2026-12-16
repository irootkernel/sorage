import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { buildOpenApiV1Json } from "../apps/daemon/src/openapi-v1";
import { assertManagedBun, toolchainRoot } from "./toolchain-runtime";

assertManagedBun();

const arguments_ = process.argv.slice(2);
if (arguments_[0] === "--") arguments_.shift();
let check = false;
let outfile = join(toolchainRoot, "docs/specs/schemas/openapi-v1.json");
while (arguments_.length > 0) {
  const argument = arguments_.shift();
  const outputArgument = arguments_[0];
  if (argument === "--check") {
    check = true;
  } else if (argument === "--out" && outputArgument && !outputArgument.startsWith("--")) {
    outfile = resolve(outputArgument);
    arguments_.shift();
  } else {
    throw new Error("usage: bun run build:openapi -- [--check] [--out <path>]");
  }
}

const expected = Buffer.from(buildOpenApiV1Json(), "utf8");
if (check) {
  if (!existsSync(outfile) || !readFileSync(outfile).equals(expected)) {
    console.error(
      `OpenAPI 3.1 contract is missing or stale at ${outfile}. Run bun run build:openapi to regenerate it.`,
    );
    process.exitCode = 1;
  }
} else {
  mkdirSync(dirname(outfile), { recursive: true });
  writeFileSync(outfile, expected);
}
