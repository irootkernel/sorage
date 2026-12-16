import { describe, expect, it } from "vitest";
import {
  AQUARIUM_CONTEXT_MAX_BYTES,
  AQUARIUM_CONTEXT_MAX_REFS,
  AQUARIUM_CONTEXT_REF_MAX_BYTES,
  AQUARIUM_HEADER_NAMES,
  parseAquariumRawHeaders,
  validateActorContradiction,
  validatePassiveRead,
} from "../../src/aquarium-headers";

describe("parseAquariumRawHeaders (SVC-009, SVC-010, §43.8)", () => {
  it("returns undefined when no recognized Aquarium-* header is present", () => {
    expect(parseAquariumRawHeaders([])).toEqual({ ok: true, value: undefined });
    expect(parseAquariumRawHeaders(["Host", "localhost", "Aquarium-Unknown", "ignored"])).toEqual({
      ok: true,
      value: undefined,
    });
  });

  it("accepts all 11 valid I2 headers with exact bounds and trimmed visible ASCII", () => {
    const rawHeaders = [
      "Aquarium-Client",
      "  gul/0.1.0+build.1  ",
      "Aquarium-Actor",
      "user",
      "Aquarium-Actor-Via",
      "gul-cockpit",
      "Aquarium-Principal-Ref",
      "local:0123456789abcdef",
      "Aquarium-Request-Id",
      "req_0123456789abcdef",
      "Aquarium-Origin",
      "remote",
      "Aquarium-Shell-Origin",
      "https://gul.example.com:8443",
      "Aquarium-Auth-Strength",
      "step-up",
      "Aquarium-Step-Up-At",
      "2026-12-17T07:38:55Z",
      "Aquarium-Passive-Read",
      "1",
      "Aquarium-Context",
      "aq:sorage:handoff:abc-123, aq:gul:session:def_456.1",
    ];
    expect(AQUARIUM_HEADER_NAMES).toHaveLength(11);
    const parsed = parseAquariumRawHeaders(rawHeaders);
    expect(parsed).toEqual({
      ok: true,
      value: {
        client: "gul/0.1.0+build.1",
        actor: "user",
        actorVia: "gul-cockpit",
        principalRef: "local:0123456789abcdef",
        requestId: "req_0123456789abcdef",
        origin: "remote",
        shellOrigin: "https://gul.example.com:8443",
        authStrength: "step-up",
        stepUpAt: "2026-12-17T07:38:55Z",
        passiveRead: true,
        context: ["aq:sorage:handoff:abc-123", "aq:gul:session:def_456.1"],
      },
    });
  });

  it("accepts exact min/max boundaries for every bounded header", () => {
    const maxClient = `${"a"}${"b".repeat(31)}/${"1"}${"z".repeat(63)}`;
    const maxActorVia = `a${"0".repeat(31)}`;
    const maxPrincipal = `a${"b".repeat(31)}:${"x".repeat(128)}`;
    const maxReqId = "A".repeat(64);
    const maxHost = `http://${"a".repeat(253)}:65535`;
    const maxSingleRef = `aq:${"a".repeat(32)}:${"b".repeat(32)}:${"c".repeat(187)}`;
    expect(Buffer.byteLength(maxSingleRef, "utf8")).toBe(AQUARIUM_CONTEXT_REF_MAX_BYTES);

    const sixteenRefs = Array.from({ length: AQUARIUM_CONTEXT_MAX_REFS }, (_, i) => `aq:sorage:handoff:item-${i}`).join(
      ", ",
    );
    expect(
      parseAquariumRawHeaders([
        "aquarium-client",
        maxClient,
        "aquarium-actor-via",
        maxActorVia,
        "aquarium-principal-ref",
        maxPrincipal,
        "aquarium-request-id",
        maxReqId,
        "aquarium-origin",
        "local",
        "aquarium-shell-origin",
        maxHost,
        "aquarium-auth-strength",
        "session",
        "aquarium-context",
        sixteenRefs,
      ]).ok,
    ).toBe(true);

    // Leap year and low-year (0000-0099) UTC instants accepted without JS 1900-year remapping (B5).
    for (const validUtc of [
      "2024-02-29T23:59:59Z",
      "0000-02-29T00:00:00Z",
      "0001-01-01T00:00:00Z",
      "0096-02-29T00:00:00Z",
      "0099-01-01T00:00:00Z",
    ]) {
      expect(
        parseAquariumRawHeaders(["Aquarium-Auth-Strength", "step-up", "Aquarium-Step-Up-At", validUtc]).ok,
        validUtc,
      ).toBe(true);
    }

    // Exact §43.8 Aquarium-Shell-Origin 1-5 digit port grammar (B5).
    for (const validOrigin of ["https://gul.local:0", "https://gul.local:99999", "http://localhost:80"]) {
      expect(parseAquariumRawHeaders(["Aquarium-Shell-Origin", validOrigin]).ok, validOrigin).toBe(true);
    }

    // Exact 256-byte single ref and exact 4096-byte raw Aquarium-Context accepted.
    expect(parseAquariumRawHeaders(["Aquarium-Context", maxSingleRef]).ok).toBe(true);
    const ref255 = `aq:${"a".repeat(32)}:${"b".repeat(32)}:${"c".repeat(186)}`;
    expect(Buffer.byteLength(ref255, "utf8")).toBe(255);
    const refsExact4096 = `${Array.from({ length: 16 }, () => ref255).join(",")} `;
    expect(Buffer.byteLength(refsExact4096, "utf8")).toBe(AQUARIUM_CONTEXT_MAX_BYTES);
    expect(parseAquariumRawHeaders(["Aquarium-Context", refsExact4096]).ok).toBe(true);
  });

  it("refuses duplicate occurrences of any of the 11 headers with CONFIG_INVALID without leaking values", () => {
    const sentinel = "gul-secret-sentinel/1.0";
    for (const header of AQUARIUM_HEADER_NAMES) {
      const value =
        header === "Aquarium-Actor"
          ? "user"
          : header === "Aquarium-Origin"
            ? "local"
            : header === "Aquarium-Auth-Strength"
              ? "session"
              : header === "Aquarium-Passive-Read"
                ? "1"
                : header === "Aquarium-Client"
                  ? sentinel
                  : "aq:sorage:handoff:abc";
      const result = parseAquariumRawHeaders([header, value, header.toLowerCase(), value]);
      expect(result.ok, header).toBe(false);
      if (!result.ok) {
        expect(result.error.code).toBe("CONFIG_INVALID");
        expect(result.error.details).toEqual({ header, reason: "duplicate" });
        expect(JSON.stringify(result.error)).not.toContain(sentinel);
      }
    }
  });

  it("refuses empty, non-ASCII, control characters, and grammar/bound violations without echoing values", () => {
    const cases: Array<[string, string[]]> = [
      ["empty", ["Aquarium-Client", ""]],
      ["whitespace-only", ["Aquarium-Actor", "   "]],
      ["htab control char", ["Aquarium-Actor", "user\t"]],
      ["nul control char", ["Aquarium-Client", "gul/1.0\x00"]],
      ["del char", ["Aquarium-Actor-Via", "gul\x7f"]],
      ["non-ascii", ["Aquarium-Actor-Via", "gul-한글"]],
      ["client uppercase name", ["Aquarium-Client", "Gul/1.0"]],
      ["client missing version", ["Aquarium-Client", "gul"]],
      ["client name > 32", ["Aquarium-Client", `${"a".repeat(33)}/1.0`]],
      ["client version > 64", ["Aquarium-Client", `gul/${"1".repeat(65)}`]],
      ["actor not user", ["Aquarium-Actor", "project"]],
      ["actor uppercase", ["Aquarium-Actor", "User"]],
      ["actor-via > 32", ["Aquarium-Actor-Via", "a".repeat(33)]],
      ["principal-ref short id", ["Aquarium-Principal-Ref", "local:short15chars123"]],
      ["principal-ref id > 128", ["Aquarium-Principal-Ref", `local:${"a".repeat(129)}`]],
      ["request-id < 16", ["Aquarium-Request-Id", "short-15-chars!"]],
      ["request-id > 64", ["Aquarium-Request-Id", "a".repeat(65)]],
      ["origin invalid", ["Aquarium-Origin", "lan"]],
      ["shell-origin trailing slash", ["Aquarium-Shell-Origin", "https://gul.local/"]],
      ["shell-origin with path", ["Aquarium-Shell-Origin", "https://gul.local/app"]],
      ["shell-origin empty port", ["Aquarium-Shell-Origin", "https://gul.local:"]],
      ["shell-origin port > 5 digits", ["Aquarium-Shell-Origin", "https://gul.local:123456"]],
      ["shell-origin host > 253", ["Aquarium-Shell-Origin", `https://${"a".repeat(254)}`]],
      ["auth-strength invalid", ["Aquarium-Auth-Strength", "password"]],
      ["step-up-at without auth-strength", ["Aquarium-Step-Up-At", "2026-12-17T07:38:55Z"]],
      [
        "step-up-at paired with session",
        ["Aquarium-Auth-Strength", "session", "Aquarium-Step-Up-At", "2026-12-17T07:38:55Z"],
      ],
      [
        "step-up-at non-leap Feb 29",
        ["Aquarium-Auth-Strength", "step-up", "Aquarium-Step-Up-At", "2026-02-29T00:00:00Z"],
      ],
      [
        "step-up-at low-year non-leap Feb 29",
        ["Aquarium-Auth-Strength", "step-up", "Aquarium-Step-Up-At", "0099-02-29T00:00:00Z"],
      ],
      [
        "step-up-at fractional seconds",
        ["Aquarium-Auth-Strength", "step-up", "Aquarium-Step-Up-At", "2026-12-17T07:38:55.000Z"],
      ],
      ["passive-read 0", ["Aquarium-Passive-Read", "0"]],
      ["passive-read true", ["Aquarium-Passive-Read", "true"]],
      ["context 17 refs", ["Aquarium-Context", Array.from({ length: 17 }, (_, i) => `aq:a:b:id-${i}`).join(",")]],
      ["context double space after comma", ["Aquarium-Context", "aq:a:b:1,  aq:a:b:2"]],
      ["context space before comma", ["Aquarium-Context", "aq:a:b:1 ,aq:a:b:2"]],
      ["context trailing comma", ["Aquarium-Context", "aq:a:b:1,"]],
      ["context ref > 256 bytes", ["Aquarium-Context", `aq:${"a".repeat(32)}:${"b".repeat(32)}:${"c".repeat(188)}`]],
      [
        "context raw > 4096 bytes",
        [
          "Aquarium-Context",
          Array.from({ length: 16 }, () => `aq:${"a".repeat(32)}:${"b".repeat(32)}:${"c".repeat(187)}`).join(", "),
        ],
      ],
    ];

    for (const [label, headers] of cases) {
      const result = parseAquariumRawHeaders(headers);
      expect(result.ok, label).toBe(false);
      if (!result.ok) {
        expect(result.error.code, label).toBe("CONFIG_INVALID");
        // Verify raw header values are never echoed in error message or details.
        const serialized = JSON.stringify(result.error);
        for (let i = 1; i < headers.length; i += 2) {
          const val = headers[i] ?? "";
          if (val.length >= 6) expect(serialized, `${label} leaked value`).not.toContain(val);
        }
      }
    }
    expect(AQUARIUM_CONTEXT_MAX_BYTES).toBe(4096);
  });
});

describe("D9 contradiction validators (SVC-010, §43.8)", () => {
  it("validates Aquarium-Passive-Read: 1 strictly on GET/HEAD of class read", () => {
    expect(validatePassiveRead(undefined, "POST", false).ok).toBe(true);
    expect(validatePassiveRead({ passiveRead: true }, "GET", true).ok).toBe(true);
    expect(validatePassiveRead({ passiveRead: true }, "HEAD", true).ok).toBe(true);

    for (const [method, allowed] of [
      ["GET", false],
      ["HEAD", false],
      ["POST", true],
      ["POST", false],
      ["PUT", false],
      ["PATCH", false],
      ["DELETE", false],
    ] as const) {
      const res = validatePassiveRead({ passiveRead: true }, method, allowed);
      expect(res.ok, `${method} allowed=${allowed}`).toBe(false);
      if (!res.ok) {
        expect(res.error.code).toBe("CONFIG_INVALID");
        expect(res.error.details).toEqual({
          header: "Aquarium-Passive-Read",
          reason: "passive_read_contradiction",
        });
      }
    }
  });

  it("validates Aquarium-Actor: user against explicit as/asUser parameters", () => {
    expect(validateActorContradiction(undefined, "alpha", false).ok).toBe(true);
    expect(validateActorContradiction({ actor: "user" }, undefined, false).ok).toBe(true);
    expect(validateActorContradiction({ actor: "user" }, undefined, true).ok).toBe(true);
    expect(validateActorContradiction({ actor: "user" }, "alpha", true).ok).toBe(true);

    const refused = validateActorContradiction({ actor: "user" }, "alpha", false);
    expect(refused.ok).toBe(false);
    if (!refused.ok) {
      expect(refused.error.code).toBe("CONFIG_INVALID");
      expect(refused.error.details).toEqual({
        header: "Aquarium-Actor",
        reason: "actor_contradiction",
      });
      expect(JSON.stringify(refused.error)).not.toContain("alpha");
    }
  });
});
