import { describe, expect, it } from "vitest";
import {
  decodeChannelPathSegment,
  parseChannelListQuery,
  parseChannelMessagesQuery,
  parseChannelShowQuery,
} from "../../src/routes/channel-read-routes";

function urlOf(pathAndQuery: string): URL {
  return new URL(pathAndQuery, "http://127.0.0.1");
}

describe("parseChannelListQuery (SVC-011, §43.9)", () => {
  it("accepts valid optional state, limit, and cursor parameters", () => {
    expect(parseChannelListQuery(urlOf("/api/v1/channels"))).toEqual({ ok: true, value: {} });
    expect(parseChannelListQuery(urlOf("/api/v1/channels?state=open&limit=1&cursor=abc.def"))).toEqual({
      ok: true,
      value: { state: "open", limit: 1, cursor: "abc.def" },
    });
    expect(parseChannelListQuery(urlOf("/api/v1/channels?state=closed&limit=200"))).toEqual({
      ok: true,
      value: { state: "closed", limit: 200 },
    });
    expect(parseChannelListQuery(urlOf("/api/v1/channels?state=open&limit=201"))).toEqual({
      ok: true,
      value: { state: "open", limit: 201 },
    });
    expect(parseChannelListQuery(urlOf("/api/v1/channels?state=all&cursor="))).toEqual({
      ok: true,
      value: { state: "all", cursor: "" },
    });
  });

  it("refuses unknown, duplicate, invalid-state, and out-of-range/non-integer limit keys with CHN_INVALID_INPUT", () => {
    for (const bad of [
      "/api/v1/channels?unknown=1",
      "/api/v1/channels?as=proj",
      "/api/v1/channels?asUser=true",
      "/api/v1/channels?state=open&state=closed",
      "/api/v1/channels?limit=10&limit=20",
      "/api/v1/channels?cursor=a&cursor=b",
      "/api/v1/channels?state=",
      "/api/v1/channels?state=OPEN",
      "/api/v1/channels?state=active",
      "/api/v1/channels?limit=",
      "/api/v1/channels?limit=0",
      "/api/v1/channels?limit=-1",
      "/api/v1/channels?limit=1.5",
      "/api/v1/channels?limit=1e2",
      "/api/v1/channels?limit=+10",
      "/api/v1/channels?limit=abc",
      "/api/v1/channels?limit=9007199254740992",
    ]) {
      const parsed = parseChannelListQuery(urlOf(bad));
      expect(parsed.ok, bad).toBe(false);
      if (!parsed.ok) expect(parsed.error.code, bad).toBe("CHN_INVALID_INPUT");
    }
  });
});

describe("parseChannelShowQuery (SVC-011, §43.9)", () => {
  it("accepts empty query and refuses any query parameter with CHN_INVALID_INPUT", () => {
    expect(parseChannelShowQuery(urlOf("/api/v1/channels/main-chan"))).toEqual({ ok: true, value: undefined });
    for (const bad of [
      "/api/v1/channels/main-chan?state=open",
      "/api/v1/channels/main-chan?asUser=true",
      "/api/v1/channels/main-chan?foo=",
    ]) {
      const parsed = parseChannelShowQuery(urlOf(bad));
      expect(parsed.ok, bad).toBe(false);
      if (!parsed.ok) expect(parsed.error.code, bad).toBe("CHN_INVALID_INPUT");
    }
  });
});

describe("decodeChannelPathSegment (B1)", () => {
  it("decodes dot segments, slashes, Unicode, and literal percent once without double-decoding", () => {
    expect(decodeChannelPathSegment("%2E")).toEqual({ ok: true, value: "." });
    expect(decodeChannelPathSegment("%2e%2e")).toEqual({ ok: true, value: ".." });
    expect(decodeChannelPathSegment("%252E")).toEqual({ ok: true, value: "%2E" });
    expect(decodeChannelPathSegment("team%2Fsub")).toEqual({ ok: true, value: "team/sub" });
    expect(decodeChannelPathSegment("%ED%8C%80")).toEqual({ ok: true, value: "팀" });
    expect(decodeChannelPathSegment("%EF%BF%BD")).toEqual({ ok: true, value: "\uFFFD" });
  });

  it("refuses malformed percent-encoding and invalid UTF-8 with CHN_INVALID_INPUT", () => {
    for (const bad of ["%ZZ", "%FF", "%80", "%C0%AF", "%E0%A4", "%ED%A0%80", "abc%", "abc%2"]) {
      const res = decodeChannelPathSegment(bad);
      expect(res.ok, bad).toBe(false);
      if (!res.ok) expect(res.error.code, bad).toBe("CHN_INVALID_INPUT");
    }
  });
});

describe("parseChannelMessagesQuery (SVC-011, §43.9, B2)", () => {
  it("accepts valid all, after, from, kind, and limit parameters including strict UTF-8 U+FFFD and %25", () => {
    expect(parseChannelMessagesQuery(urlOf("/api/v1/channels/c/messages"))).toEqual({ ok: true, value: {} });
    expect(
      parseChannelMessagesQuery(
        urlOf("/api/v1/channels/c/messages?all=true&after=0&from=worker-1&kind=report&limit=200"),
      ),
    ).toEqual({
      ok: true,
      value: { all: true, after: 0, from: "worker-1", kind: "report", limit: 200 },
    });
    expect(parseChannelMessagesQuery(urlOf("/api/v1/channels/c/messages?limit=201"))).toEqual({
      ok: true,
      value: { limit: 201 },
    });
    expect(
      parseChannelMessagesQuery(urlOf("/api/v1/channels/c/messages?all=false&kind=relay_request&limit=1")),
    ).toEqual({
      ok: true,
      value: { all: false, kind: "relay_request", limit: 1 },
    });
    // Valid encoded U+FFFD (`%EF%BF%BD`), literal `%` (`%25`), `+` -> space, `%2B` -> `+`, and UTF-8 BOM.
    expect(parseChannelMessagesQuery("/api/v1/channels/c/messages?from=%EF%BF%BD")).toEqual({
      ok: true,
      value: { from: "\uFFFD" },
    });
    expect(parseChannelMessagesQuery("/api/v1/channels/c/messages?from=a%25b+c%2Bd")).toEqual({
      ok: true,
      value: { from: "a%b c+d" },
    });
    expect(parseChannelMessagesQuery("/api/v1/channels/c/messages?from=%EF%BB%BFw1")).toEqual({
      ok: true,
      value: { from: "\uFEFFw1" },
    });
  });

  it("refuses malformed percent-encoding and invalid UTF-8 query tokens with CHN_INVALID_INPUT (B2)", () => {
    for (const bad of [
      "/api/v1/channels/c/messages?from=%FF",
      "/api/v1/channels/c/messages?from=%80",
      "/api/v1/channels/c/messages?from=%C0%AF",
      "/api/v1/channels/c/messages?from=%E0%A4",
      "/api/v1/channels/c/messages?from=%ED%A0%80",
      "/api/v1/channels/c/messages?from=%ZZ",
      "/api/v1/channels/c/messages?from=abc%",
      "/api/v1/channels/c/messages?from=abc%2",
      "/api/v1/channels/c/messages?%FF=1",
      "/api/v1/channels/c/messages?from=w1&%66rom=w2",
    ]) {
      const parsed = parseChannelMessagesQuery(bad);
      expect(parsed.ok, bad).toBe(false);
      if (!parsed.ok) expect(parsed.error.code, bad).toBe("CHN_INVALID_INPUT");
    }
    const badList = parseChannelListQuery("/api/v1/channels?state=%FF");
    expect(badList.ok).toBe(false);
    if (!badList.ok) expect(badList.error.code).toBe("CHN_INVALID_INPUT");
    const badShow = parseChannelShowQuery("/api/v1/channels/c?%FF=1");
    expect(badShow.ok).toBe(false);
    if (!badShow.ok) expect(badShow.error.code).toBe("CHN_INVALID_INPUT");
  });

  it("refuses unknown, duplicate, malformed, and out-of-range parameters with CHN_INVALID_INPUT", () => {
    for (const bad of [
      "/api/v1/channels/c/messages?wait=true",
      "/api/v1/channels/c/messages?timeout=10",
      "/api/v1/channels/c/messages?interval=2",
      "/api/v1/channels/c/messages?cursor=abc",
      "/api/v1/channels/c/messages?to=w2",
      "/api/v1/channels/c/messages?ref=TASK-1",
      "/api/v1/channels/c/messages?unhandled=true",
      "/api/v1/channels/c/messages?as=proj",
      "/api/v1/channels/c/messages?all=true&all=false",
      "/api/v1/channels/c/messages?after=1&after=2",
      "/api/v1/channels/c/messages?from=w1&from=w2",
      "/api/v1/channels/c/messages?kind=report&kind=question",
      "/api/v1/channels/c/messages?limit=5&limit=10",
      "/api/v1/channels/c/messages?all=",
      "/api/v1/channels/c/messages?all=1",
      "/api/v1/channels/c/messages?all=TRUE",
      "/api/v1/channels/c/messages?after=",
      "/api/v1/channels/c/messages?after=-1",
      "/api/v1/channels/c/messages?after=+1",
      "/api/v1/channels/c/messages?after=1.5",
      "/api/v1/channels/c/messages?after=1e2",
      "/api/v1/channels/c/messages?after=abc",
      "/api/v1/channels/c/messages?after=9007199254740992",
      "/api/v1/channels/c/messages?kind=",
      "/api/v1/channels/c/messages?kind=note",
      "/api/v1/channels/c/messages?limit=",
      "/api/v1/channels/c/messages?limit=0",
      "/api/v1/channels/c/messages?limit=-5",
      "/api/v1/channels/c/messages?limit=2.5",
      "/api/v1/channels/c/messages?limit=+2",
      "/api/v1/channels/c/messages?limit=9007199254740992",
    ]) {
      const parsed = parseChannelMessagesQuery(urlOf(bad));
      expect(parsed.ok, bad).toBe(false);
      if (!parsed.ok) expect(parsed.error.code, bad).toBe("CHN_INVALID_INPUT");
    }
  });
});
