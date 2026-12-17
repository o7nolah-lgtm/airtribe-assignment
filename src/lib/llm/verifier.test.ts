import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { UnverifiedDetail, ValidationResult } from "../validation/extraction";
import type { ProgramRef } from "../validation/types";
import type { VerifierConfig } from "./config";
import { FAKE_KEY, fakeFetch, type FakeAnswer } from "./testing";
import { applyVerifier, disabledVerifier, JevVerifier, type VerifierReport } from "./verifier";

const ON: VerifierConfig = { enabled: true, model: "typesafe/jev-1.14", url: "https://openrouter.ai/api/alpha/decisions", threshold: 0.1, timeoutMs: 2_000 };
const PM: ProgramRef = { id: "p-pm", slug: "product-management", name: "Product Management", active: true };

const VALUES: UnverifiedDetail[] = [
  { field: "email", value: "riya@example.com", quote: "riya at example dot com" },
  { field: "experience", value: 6, quote: "chhe mahine" },
  { field: "program", value: PM.id, quote: "PM wala course" },
];
const input = { key: FAKE_KEY, message: "riya at example dot com, chhe mahine, PM wala course", values: VALUES, programs: [PM] };

const scores = (...ps: number[]) => ({ status: 200, body: { answers: Object.fromEntries(ps.map((p, i) => [`v${i}`, { noul: p }])) } });

// Validation result with all three values saved as unverified, plus a verified name.
const result = (): ValidationResult => ({
  accepted: { name: "Riya Sharma", email: "riya@example.com", yearsExperience: 6, programId: PM.id },
  unverified: VALUES,
  flags: [],
  rejected: [],
});

describe("JevVerifier", () => {
  it("off: no call", async () => {
    const fetch = fakeFetch();
    const r = await new JevVerifier({ ...ON, enabled: false }, fetch).verify(input);
    expect(r).toMatchObject({ enabled: false, skipped: "off", scores: [] });
    expect(fetch.calls).toHaveLength(0);
    expect(await disabledVerifier.verify(input)).toMatchObject({ enabled: false, skipped: "off" });
  });

  it("nothing unverified: no call", async () => {
    const fetch = fakeFetch();
    const r = await new JevVerifier(ON, fetch).verify({ ...input, values: [] });
    expect(r.skipped).toBe("nothing to check");
    expect(fetch.calls).toHaveLength(0);
  });

  it("one call per turn, one question per unverified value", async () => {
    const fetch = fakeFetch(scores(0.9, 0.02, 0.5));
    const r = await new JevVerifier(ON, fetch).verify(input);
    expect(fetch.calls).toHaveLength(1);
    const body = fetch.calls[0]!.body as { model: string; state: Record<string, unknown>; questions: Record<string, unknown> };
    expect(fetch.calls[0]!.url).toBe(ON.url);
    expect(body.model).toBe("typesafe/jev-1.14");
    expect(Object.keys(body.questions)).toEqual(["v0", "v1", "v2"]);
    expect(body.state).toMatchObject({
      user_message: input.message,
      v0: { detail: "email address", extracted_value: "riya@example.com" },
      v1: { detail: "total work experience", extracted_value: "6 years" },
      v2: { detail: "program of interest", extracted_value: "Product Management" },
    });
    expect(r.scores).toEqual([
      { field: "email", value: "riya@example.com", score: 0.9, rejected: false },
      { field: "experience", value: 6, score: 0.02, rejected: true },
      { field: "program", value: PM.id, score: 0.5, rejected: false },
    ]);
    expect(r.latencyMs).toBeGreaterThanOrEqual(0);
  });

  it("the threshold: below 0.1 is rejected, exactly 0.1 is not", async () => {
    const r = await new JevVerifier(ON, fakeFetch(scores(0.0999, 0.1, 0.1001))).verify(input);
    expect(r.scores.map((s) => s.rejected)).toEqual([true, false, false]);
  });

  it("uses the same key, in the header only", async () => {
    const fetch = fakeFetch(scores(0.9, 0.9, 0.9));
    await new JevVerifier(ON, fetch).verify(input);
    expect(fetch.calls[0]!.headers.Authorization).toBe(`Bearer ${FAKE_KEY}`);
    expect(JSON.stringify(fetch.calls[0]!.body)).not.toContain(FAKE_KEY);
  });

  describe("failures are invisible: values stay unverified, the turn carries on", () => {
    beforeEach(() => vi.spyOn(console, "warn").mockImplementation(() => {}));
    afterEach(() => vi.restoreAllMocks());

    it.each([
      ["timeout", { hang: true }, "timeout"],
      ["no credits", { status: 402, body: { error: { code: 402 } } }, "no_credits (402)"],
      ["rate limit", { status: 429, body: {} }, "rate_limited (429)"],
      ["server error", { status: 503, body: {} }, "upstream (503)"],
      ["not JSON", { status: 200, body: "<html>oops</html>" }, "bad answer"],
      ["a score missing", scores(0.9, 0.9), "bad answer"],
      ["a score that isn't a number", { status: 200, body: { answers: { v0: { noul: "high" } } } }, "bad answer"],
      ["network", { throws: new TypeError("fetch failed") }, "network: fetch failed"],
    ] as [string, FakeAnswer, string][])("%s", async (_case, answer, skipped) => {
      const r = await new JevVerifier({ ...ON, timeoutMs: 30 }, fakeFetch(answer)).verify(input);
      expect(r.skipped).toBe(skipped);
      expect(r.scores).toEqual([]);
      expect(applyVerifier(result(), r)).toEqual(result());
    });

    it("the key isn't in the skip reason or the logs", async () => {
      const warned = vi.spyOn(console, "warn");
      const r = await new JevVerifier(ON, fakeFetch({ throws: new Error(`refused for Bearer ${FAKE_KEY}`) })).verify(input);
      expect(JSON.stringify(r) + JSON.stringify(warned.mock.calls)).not.toContain(FAKE_KEY);
    });
  });
});

describe("applyVerifier", () => {
  const report = (...ps: number[]): VerifierReport => ({
    enabled: true,
    scores: VALUES.slice(0, ps.length).map((v, i) => ({ field: v.field, value: v.value, score: ps[i]!, rejected: ps[i]! < 0.1 })),
  });

  it("below 0.1: not saved, rejected, asked again", () => {
    const r = applyVerifier(result(), report(0.5, 0.05, 0.3));
    expect(r.accepted).toEqual({ name: "Riya Sharma", email: "riya@example.com", programId: PM.id });
    expect(r.unverified.map((u) => u.field)).toEqual(["email", "program"]);
    expect(r.rejected).toEqual([{ field: "experience", value: 6, reason: "verifier_rejected" }]);
  });

  it("0.1 and above: stays unverified (saved and echoed)", () => {
    expect(applyVerifier(result(), report(0.1, 0.11, 0.99))).toEqual(result());
  });

  it("never adds or changes a value, and never touches a verified one", () => {
    const sneaky: VerifierReport = {
      enabled: true,
      scores: [
        { field: "name", value: "Someone Else", score: 0.01, rejected: true }, // name was verified
        { field: "email", value: "other@example.com", score: 0.99, rejected: false },
      ],
    };
    expect(applyVerifier(result(), sneaky)).toEqual(result());
  });
});
