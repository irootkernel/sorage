import { schemaAdmissionOf } from "@sorage/adapters/src/daemon-command-ports";
import { type AppError, appError, ERROR_CODES } from "@sorage/core";
import { serveDaemon } from "@sorage/daemon";
import { defaultPorts, renderAppError } from "./cli-output";

const KNOWN_ERROR_CODES: ReadonlySet<string> = new Set(ERROR_CODES);

function isKnownAppError(value: unknown): value is AppError {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as { code?: unknown; message?: unknown };
  return (
    typeof candidate.code === "string" && KNOWN_ERROR_CODES.has(candidate.code) && typeof candidate.message === "string"
  );
}

/**
 * Foreground entry for `sorage daemon serve`: the sole CLI module importing
 * `@sorage/daemon`, reached only through `main.ts`'s dynamic import branch so
 * non-serve CLI commands never evaluate daemon code.
 */
export function runDaemonServe(argv: string[]): number {
  // CTX-008 / Gul §7.4: the long-lived daemon never reads or propagates AQUARIUM_CONTEXT.
  delete process.env.AQUARIUM_CONTEXT;
  const json = argv.includes("--json");
  Promise.resolve()
    .then(() =>
      serveDaemon({
        armSignals: (drain) => {
          process.on("SIGTERM", drain);
          process.on("SIGINT", drain);
        },
      }),
    )
    .then(() => {
      process.stdout.write(`sorage daemon serving\n`);
    })
    .catch((error: unknown) => {
      const admission = schemaAdmissionOf(error);
      if (admission !== null) {
        process.exitCode = renderAppError(admission, defaultPorts, json);
        return;
      }
      if (isKnownAppError(error)) {
        process.exitCode = renderAppError(error, defaultPorts, json);
        return;
      }
      const message = error instanceof Error ? error.message : String(error);
      process.exitCode = renderAppError(
        appError("CONFIG_INVALID", `the daemon could not start: ${message}`),
        defaultPorts,
        json,
      );
    });
  // The daemon owns the process until it stops; the serve promise keeps it alive.
  return -1;
}
