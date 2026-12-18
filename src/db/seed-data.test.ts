// The bot may quote program descriptions, and must never state fees, dates
// or durations (the team confirms those). Keep them out of the seed text.

import { describe, expect, it } from "vitest";
import { PROGRAMS } from "./seed-data";

const FORBIDDEN: [string, RegExp][] = [
  ["a duration", /\b\d+(\.\d+)?\s*-?\s*(day|week|month|year|hour)s?\b|\b(one|two|three|four|five|six|seven|eight|nine|ten|twelve)[\s-](day|week|month|year)s?\b/i],
  ["a fee or price", /₹|\$|€|£|\brs\.?\s*\d|\binr\b|\bfees?\b|\bprice|\bcost|\bdiscount|\bemi\b|\bscholarship|\brefund/i],
  // Month names whole or as the usual abbreviations ("may" is left out: it's a common word).
  ["a date", /\b(january|february|march|april|june|july|august|september|october|november|december|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)\b|\b20\d\d\b|\b\d{1,2}(st|nd|rd|th)\b|\b(starts?|batch|deadline|enrol\w* by)\b/i],
  ["a policy", /\b(guarantee\w*|placement\w*|certificat\w*|policy)\b/i],
];

describe("program facts (who it's for, what you learn, how it runs)", () => {
  const texts = PROGRAMS.flatMap((p) => ([["audience", p.audience], ["curriculum", p.curriculum], ["format", p.format]] as const).map(([k, t]) => [`${p.name} ${k}`, k, t] as const));
  it.each(texts)("%s: no fees, dates, policies or job promises (durations only in format)", (_name, kind, text) => {
    if (text === null) return;
    for (const [what, re] of FORBIDDEN) {
      if (what === "a duration" && kind === "format") continue; // "about 16 weeks", "10 to 12 hours a week"
      expect(text, what).not.toMatch(re);
    }
    expect(text).not.toMatch(/(job|salary|hike|package|lpa|hired|hiring)/i);
  });

  it("only the programs with a page on airtribe.live have facts", () => {
    const withFacts = PROGRAMS.filter((p) => p.curriculum && p.format).map((p) => p.slug);
    expect(withFacts).toEqual(["product-management", "backend-engineering"]);
    for (const p of PROGRAMS.filter((x) => !withFacts.includes(x.slug))) expect([p.audience, p.curriculum, p.format]).toEqual([null, null, null]);
  });
});

describe("program descriptions", () => {
  it.each(PROGRAMS.map((p) => [p.name, p.description]))("%s has no durations, fees, dates or policies", (_name, text) => {
    for (const [what, re] of FORBIDDEN) expect(text, what).not.toMatch(re);
  });

  it("the check catches what it should", () => {
    const hit = (s: string) => FORBIDDEN.some(([, re]) => re.test(s));
    expect(hit("PM is a 6-month program")).toBe(true);
    expect(hit("a six-month program")).toBe(true);
    expect(hit("Fees are ₹50,000")).toBe(true);
    expect(hit("Next batch starts 5th March")).toBe(true);
    expect(hit("Placement guarantee")).toBe(true);
    expect(hit(PROGRAMS[0]!.description)).toBe(false);
  });
});
