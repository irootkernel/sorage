import type { HandoffView, MemoDetail, MemoPage, MemoReceipt } from "@sorage/core";
import { afterEach, describe, expect, it } from "vitest";
import { cliData } from "../../../cli/test/fixtures/memo-cli";
import { memoHttpFixture, value } from "../fixtures/memo-http";

/**
 * TASK-191 HTTP read-DTO integration suite (CTX-007, R3-09, interface §44.6):
 * verifies that `/api/v1/handoffs*` and `/api/v1/memos*` return stored
 * `context_refs: string[]` verbatim (`[]` default, exact stored order, foreign
 * handles including `aq:haepari:lock-request:...` never filtered inside Sorage).
 */

const REF_FOREIGN_LOCK = "aq:haepari:lock-request:req-http-1";
const REF_GIT_REPO = "aq:git:repo:def1d916fe498a7319bc673ab7ab69b8e31e6404cdaa56222bd5ea613a920ac4";
const REF_PODWAY = "aq:podway:run:http-run-9";

const fixtures: Awaited<ReturnType<typeof memoHttpFixture>>[] = [];
afterEach(async () => {
  for (const f of fixtures.splice(0).reverse()) await f.cleanup();
});

describe("TASK-191 HTTP read DTOs return verbatim context_refs", () => {
  it("returns default [] and populated foreign context_refs on Handoff and Memo list/detail HTTP routes", async () => {
    const f = await memoHttpFixture();
    fixtures.push(f);

    // Create default and correlated Handoffs via CLI.
    const defaultHandoffId = cliData<{ handoffs: Array<{ handoffId: string }> }>(
      f.run(["send", "--as", "memo", "--to", "other", "--title", "HTTP default handoff", "--body", "plain", "--json"]),
    ).handoffs[0]?.handoffId as string;

    const correlatedHandoffId = cliData<{ handoffs: Array<{ handoffId: string }> }>(
      f.run([
        "send",
        "--as",
        "memo",
        "--to",
        "other",
        "--title",
        "HTTP correlated handoff",
        "--body",
        "with refs",
        "--context-ref",
        REF_FOREIGN_LOCK,
        "--context-ref",
        REF_GIT_REPO,
        "--json",
      ]),
    ).handoffs[0]?.handoffId as string;

    // GET /api/v1/handoffs/{id}
    const defaultGet = await f.call<HandoffView>(`/api/v1/handoffs/${defaultHandoffId}?asUser=true`);
    expect(defaultGet.status).toBe(200);
    expect(value(defaultGet).context_refs).toEqual([]);

    const correlatedGet = await f.call<HandoffView>(`/api/v1/handoffs/${correlatedHandoffId}?asUser=true`);
    expect(correlatedGet.status).toBe(200);
    expect(value(correlatedGet).context_refs).toEqual([REF_FOREIGN_LOCK, REF_GIT_REPO]);

    // GET /api/v1/handoffs (inbox & outbox)
    const inbox = await f.call<{ handoffs: HandoffView[] }>("/api/v1/handoffs?box=inbox&as=other");
    expect(inbox.status).toBe(200);
    expect(value(inbox).handoffs.find((h) => h.id === defaultHandoffId)?.context_refs).toEqual([]);
    expect(value(inbox).handoffs.find((h) => h.id === correlatedHandoffId)?.context_refs).toEqual([
      REF_FOREIGN_LOCK,
      REF_GIT_REPO,
    ]);

    const outbox = await f.call<{ handoffs: HandoffView[] }>("/api/v1/handoffs?box=outbox&as=memo");
    expect(outbox.status).toBe(200);
    expect(value(outbox).handoffs.find((h) => h.id === correlatedHandoffId)?.context_refs).toEqual([
      REF_FOREIGN_LOCK,
      REF_GIT_REPO,
    ]);

    // Create default Memo via HTTP POST and correlated Memo via CLI --context-ref.
    const defaultMemoRes = await f.call<MemoReceipt>("/api/v1/memos", {
      method: "POST",
      body: { projectId: f.projectId, title: "HTTP default memo", body: "plain" },
    });
    expect(defaultMemoRes.status).toBe(200);
    const defaultMemoId = value(defaultMemoRes).memo.id;
    expect(value(defaultMemoRes).memo.context_refs).toEqual([]);

    const correlatedMemoId = cliData<MemoReceipt>(
      f.run([
        "memo",
        "add",
        "--project",
        "memo",
        "--title",
        "HTTP correlated memo",
        "--body",
        "with refs",
        "--context-ref",
        REF_FOREIGN_LOCK,
        "--context-ref",
        REF_PODWAY,
        "--json",
      ]),
    ).memo.id;

    // GET /api/v1/memos/{id}
    const memoShow = await f.call<MemoDetail>(`/api/v1/memos/${correlatedMemoId}`);
    expect(memoShow.status).toBe(200);
    expect(value(memoShow).context_refs).toEqual([REF_FOREIGN_LOCK, REF_PODWAY]);

    // GET /api/v1/memos (MemoSummary items)
    const memoList = await f.call<MemoPage>(`/api/v1/memos?projectId=${f.projectId}`);
    expect(memoList.status).toBe(200);
    expect(value(memoList).items.find((item) => item.id === defaultMemoId)?.context_refs).toEqual([]);
    expect(value(memoList).items.find((item) => item.id === correlatedMemoId)?.context_refs).toEqual([
      REF_FOREIGN_LOCK,
      REF_PODWAY,
    ]);

    // PATCH /api/v1/memos/{id} preserves context_refs on MemoDetail.
    const memoUpdated = await f.call<MemoReceipt>(`/api/v1/memos/${correlatedMemoId}`, {
      method: "PATCH",
      body: { expectedRowVersion: 1, title: "HTTP correlated memo v2" },
    });
    expect(memoUpdated.status).toBe(200);
    expect(value(memoUpdated).memo.context_refs).toEqual([REF_FOREIGN_LOCK, REF_PODWAY]);
  });
});
