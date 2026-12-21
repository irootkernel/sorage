import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createNodeAsyncGitClient, createNodeGitClient } from "../../src/git-client";
import { createNodeLaunchAgentPorts } from "../../src/launchagent-ports";

/**
 * TASK-192 adapter child-environment stripping unit suite (CTX-008, §44.7):
 * proves `git-client` (sync & async) and `launchagent-ports` always strip
 * `AQUARIUM_CONTEXT` from spawned child environments.
 */

const REF_AMBIENT = "aq:podway:run:adapter-ambient-must-strip";
const dirs: string[] = [];
const savedAmbient = process.env.AQUARIUM_CONTEXT;

afterEach(() => {
  if (savedAmbient === undefined) delete process.env.AQUARIUM_CONTEXT;
  else process.env.AQUARIUM_CONTEXT = savedAmbient;
  while (dirs.length > 0) {
    const dir = dirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("TASK-192 adapter child env AQUARIUM_CONTEXT stripping", () => {
  it("strips AQUARIUM_CONTEXT from sync Git, async Git, and LaunchAgent child processes", async () => {
    const probeDir = mkdtempSync(join(tmpdir(), "sorage-adapter-strip-"));
    dirs.push(probeDir);
    const fakeLaunchctl = join(probeDir, "fake-launchctl.sh");
    writeFileSync(
      fakeLaunchctl,
      '#!/bin/sh\nif env | grep -q "^AQUARIUM_CONTEXT="; then echo "LEAKED" >&2; exit 9; fi\nexit 0\n',
    );
    chmodSync(fakeLaunchctl, 0o755);

    const fakeEnvDir = join(probeDir, "work");
    mkdirSync(fakeEnvDir, { recursive: true });

    process.env.AQUARIUM_CONTEXT = JSON.stringify({ v: 1, refs: [REF_AMBIENT] });

    const laPorts = createNodeLaunchAgentPorts({ launchctlBin: fakeLaunchctl });
    expect(laPorts.isLoaded(501)).toBe(true);

    const checkArgs = ["-c", "alias.envcheck=!sh -c '! env | grep -q \"^AQUARIUM_CONTEXT=\"'", "envcheck"];
    const syncGit = createNodeGitClient().run({ cwd: fakeEnvDir, args: checkArgs });
    expect(syncGit.ok).toBe(true);
    if (syncGit.ok) expect(syncGit.value.exitCode, syncGit.value.stderr).toBe(0);

    const asyncGit = await createNodeAsyncGitClient().run({ cwd: fakeEnvDir, args: checkArgs });
    expect(asyncGit.ok).toBe(true);
    if (asyncGit.ok) expect(asyncGit.value.exitCode, asyncGit.value.stderr).toBe(0);
  });
});
