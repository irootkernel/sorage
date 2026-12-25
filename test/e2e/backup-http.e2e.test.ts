import { randomUUID } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { cliJson, jsonOf, sendHttp, startIsolatedDaemon } from "./daemon-http-helpers";
import { runCleanups, sorage, storageProof } from "./helpers";

/**
 * Backup HTTP E2E (re-homed from `backup-web.e2e.test.ts` and `#6b` deduplication
 * from `web-ui-defects.e2e.test.ts` in M13 EPIC-027 TASK-187 under ADR-0043):
 * verifies zero-write `GET /api/v1/backup/status` over loopback and UDS, local-only
 * vs remote push status, separated snapshot/commit/push run phases, run identity
 * deduplication across `lastAttempt`/`lastSuccess`/`lastCommit`, `POST /backup/run`,
 * `POST /backup/verify`, schedule/push toggles, failure reporting, and UDS
 * `local_only` mutation refusals (RET-003, RET-007, BKP-019, SVC-005).
 */
interface BackupRunRow {
  id: string;
  triggeredBy: string;
  outcome: string;
  snapshotOutcome: string;
  commitOutcome: string;
  commitSha: string | null;
  pushOutcome: string;
}

interface BackupStatusDto {
  lastAttempt: BackupRunRow | null;
  lastSuccess: BackupRunRow | null;
  lastCommit: BackupRunRow | null;
  lastPush: BackupRunRow | null;
  lastFailure: BackupRunRow | null;
  nextDueAt: string | null;
  schedule: { enabled: boolean; at: string; timezone: string; catchUpAfterMissedRun: boolean };
  repositorySizeBytes: number | null;
}

let env: Awaited<ReturnType<typeof startIsolatedDaemon>>;

beforeAll(async () => {
  env = await startIsolatedDaemon("bkphttp-", { initializeGit: true });
  const work = join(env.home, "work");
  mkdirSync(work, { recursive: true });
  writeFileSync(join(work, "brief.md"), "# The backup HTTP brief\n", "utf8");
  cliJson(["project", "add", "--name", "App", "--dir", work], { home: env.home, cwd: work });
  cliJson(
    [
      "send",
      "--as-user",
      "--allow-external-source",
      "--to",
      "app",
      "--title",
      "The backup HTTP brief",
      "--file",
      join(work, "brief.md"),
    ],
    { home: env.home, cwd: work },
  );
  cliJson(["backup", "run"], { home: env.home });
});

afterAll(() => runCleanups());

describe("HTTP backup status, run, verify, schedule/push toggles, and UDS boundary", () => {
  it("reads zero-write backup status with local-only state, separated phases, and deduplicated run identity", async () => {
    const beforeState = storageProof(join(env.home, "state"));
    const beforeVault = storageProof(join(env.home, "vault"));

    const loopbackStatus = await sendHttp(env.loopback, "/api/v1/backup/status", { bearer: env.token });
    expect(loopbackStatus.status, loopbackStatus.body).toBe(200);
    const status = jsonOf<{ ok: true; data: BackupStatusDto }>(loopbackStatus).data;
    expect(status.lastAttempt).not.toBeNull();
    expect(status.lastSuccess).not.toBeNull();
    expect(status.lastCommit).not.toBeNull();
    expect(status.lastPush).toBeNull();
    expect(status.lastFailure).toBeNull();
    expect(status.lastAttempt?.triggeredBy).toBe("manual");
    expect(status.lastAttempt?.outcome).toBe("success");
    expect(status.lastAttempt?.snapshotOutcome).toBe("success");
    expect(status.lastAttempt?.commitOutcome).toBe("committed");
    expect(status.lastAttempt?.commitSha).toBeTruthy();
    expect(status.lastAttempt?.pushOutcome).toBe("disabled");
    // #6b deduplication invariant: single successful manual commit shares one run.id across all three pointers.
    expect(status.lastAttempt?.id).toBe(status.lastSuccess?.id);
    expect(status.lastSuccess?.id).toBe(status.lastCommit?.id);

    // UDS client context is permitted to read backup status (remote: true) with identical payload and zero writes.
    const udsStatus = await sendHttp(env.uds, "/api/v1/backup/status");
    expect(udsStatus.status, udsStatus.body).toBe(200);
    expect(jsonOf<{ data: BackupStatusDto }>(udsStatus).data).toEqual(status);

    expect(storageProof(join(env.home, "state"))).toEqual(beforeState);
    expect(storageProof(join(env.home, "vault"))).toEqual(beforeVault);
  });

  it("drives backup run, verify, enable/disable, enable-push/disable-push, failure tracking, and UDS local_only refusals", async () => {
    // Verify over loopback HTTP reports no blocking findings.
    const verifyRes = await sendHttp(env.loopback, "/api/v1/backup/verify", {
      method: "POST",
      bearer: env.token,
    });
    expect(verifyRes.status, verifyRes.body).toBe(200);
    expect(jsonOf(verifyRes)).toMatchObject({ ok: true, data: { blocking: false } });

    // Triggering POST /api/v1/backup/run with an Idempotency-Key succeeds and replays cleanly.
    const runKey = randomUUID();
    const run1 = await sendHttp(env.loopback, "/api/v1/backup/run", {
      method: "POST",
      bearer: env.token,
      headers: { "idempotency-key": runKey },
    });
    expect(run1.status, run1.body).toBe(200);
    const run2 = await sendHttp(env.loopback, "/api/v1/backup/run", {
      method: "POST",
      bearer: env.token,
      headers: { "idempotency-key": runKey },
    });
    expect(run2.status, run2.body).toBe(200);
    const run1Data = jsonOf<{ data: { runId: string; replayed: boolean; outcome: string } }>(run1).data;
    const run2Data = jsonOf<{ data: { runId: string; replayed: boolean; outcome: string } }>(run2).data;
    expect(run1Data.replayed).toBe(false);
    expect(run2Data).toEqual({ ...run1Data, replayed: true });

    // Schedule enable/disable require asUser=true.
    const missingUser = await sendHttp(env.loopback, "/api/v1/backup/enable", {
      method: "POST",
      bearer: env.token,
      body: { dailyAt: "03:30", timezone: "UTC" },
    });
    expect(missingUser.status).toBe(403);
    expect(jsonOf(missingUser)).toMatchObject({ ok: false, error: { code: "USER_CONTEXT_REQUIRED" } });

    const enabled = await sendHttp(env.loopback, "/api/v1/backup/enable", {
      method: "POST",
      bearer: env.token,
      body: { asUser: true, dailyAt: "03:30", timezone: "UTC" },
    });
    expect(enabled.status, enabled.body).toBe(200);
    const statusEnabled = jsonOf<{ data: BackupStatusDto }>(
      await sendHttp(env.loopback, "/api/v1/backup/status", { bearer: env.token }),
    ).data;
    expect(statusEnabled.schedule).toMatchObject({ enabled: true, at: "03:30", timezone: "UTC" });
    expect(statusEnabled.nextDueAt).not.toBeNull();

    const disabled = await sendHttp(env.loopback, "/api/v1/backup/disable", {
      method: "POST",
      bearer: env.token,
      body: { asUser: true },
    });
    expect(disabled.status, disabled.body).toBe(200);
    expect(
      jsonOf<{ data: BackupStatusDto }>(await sendHttp(env.loopback, "/api/v1/backup/status", { bearer: env.token }))
        .data.schedule.enabled,
    ).toBe(false);

    // Enable push to a nonexistent remote, trigger a real push failure, and inspect lastFailure vs preserved lastSuccess.
    const beforeFailure = jsonOf<{ data: BackupStatusDto }>(
      await sendHttp(env.loopback, "/api/v1/backup/status", { bearer: env.token }),
    ).data;
    expect(beforeFailure.lastSuccess).not.toBeNull();

    const enablePush = await sendHttp(env.loopback, "/api/v1/backup/enable-push", {
      method: "POST",
      bearer: env.token,
      body: { asUser: true, remote: "missing-remote", branch: "main" },
    });
    expect(enablePush.status, enablePush.body).toBe(200);

    const failedCliRun = sorage(["backup", "run", "--json"], { home: env.home });
    expect(failedCliRun.status).toBe(75);

    const afterFailure = jsonOf<{ data: BackupStatusDto }>(
      await sendHttp(env.loopback, "/api/v1/backup/status", { bearer: env.token }),
    ).data;
    expect(afterFailure.lastFailure).not.toBeNull();
    expect(afterFailure.lastFailure?.outcome).toBe("failure");
    expect(afterFailure.lastAttempt?.id).toBe(afterFailure.lastFailure?.id);
    expect(afterFailure.lastSuccess).not.toBeNull();
    expect(afterFailure.lastSuccess?.id).toBe(beforeFailure.lastSuccess?.id);
    expect(afterFailure.lastSuccess?.id).not.toBe(afterFailure.lastFailure?.id);

    const disablePush = await sendHttp(env.loopback, "/api/v1/backup/disable-push", {
      method: "POST",
      bearer: env.token,
      body: { asUser: true },
    });
    expect(disablePush.status, disablePush.body).toBe(200);

    // Verify service-profile manifest classification: backup.status is remote: true,
    // local backup mutations are remote: false, and backup.restore is local_only CLI-only (BKP-021, SVC-005).
    const opsRes = await sendHttp(env.uds, "/aquarium/v1/operations");
    expect(opsRes.status).toBe(200);
    const ops = jsonOf<{ operations: Array<{ id: string; class: string; remote: boolean; path?: string }> }>(
      opsRes,
    ).operations;
    const byId = new Map(ops.map((op) => [op.id, op]));
    expect(byId.get("backup.status")).toMatchObject({ class: "read", remote: true });
    for (const opId of [
      "backup.run",
      "backup.verify",
      "backup.enable",
      "backup.disable",
      "backup.enable_push",
      "backup.disable_push",
    ]) {
      expect(byId.get(opId), opId).toMatchObject({ remote: false });
    }
    expect(byId.get("backup.restore")).toMatchObject({ class: "local_only", remote: false });
    expect(byId.get("backup.restore")?.path).toBeUndefined();

    // Restore is strictly CLI-only and has no HTTP route on loopback or UDS (BKP-021).
    const restoreLoopback = await sendHttp(env.loopback, "/api/v1/backup/restore", {
      method: "POST",
      bearer: env.token,
      body: { asUser: true },
    });
    expect(restoreLoopback.status).toBe(404);
    const restoreUds = await sendHttp(env.uds, "/api/v1/backup/restore", {
      method: "POST",
      body: { asUser: true },
    });
    expect(restoreUds.status).toBe(404);

    // Local UDS client context may invoke local-only-free admin backup.run cleanly.
    const udsRun = await sendHttp(env.uds, "/api/v1/backup/run", {
      method: "POST",
      headers: { "idempotency-key": randomUUID() },
    });
    expect(udsRun.status, udsRun.body).toBe(200);
  });
});
