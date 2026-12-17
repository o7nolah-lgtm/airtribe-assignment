import { describe, expect, it } from "vitest";
import { matchProgram } from "./programs";
import type { ProgramRef } from "./types";

const P = (slug: string, name: string, active = true): ProgramRef => ({ id: `id-${slug}`, slug, name, active });
const PROGRAMS: ProgramRef[] = [
  P("product-management", "Product Management"),
  P("data-analytics", "Data Analytics"),
  P("data-science", "Data Science"),
  P("backend-engineering", "Backend Engineering"),
  P("frontend-engineering", "Frontend Engineering"),
];

const slugOf = (input: string, programs = PROGRAMS) => {
  const m = matchProgram(input, programs);
  return m.kind === "matched" ? m.program.slug : m.kind;
};

describe("matchProgram", () => {
  it.each([
    ["Product Management", "product-management"],
    ["product management", "product-management"],
    ["pm", "product-management"],
    ["PM course", "product-management"],
    ["product", "product-management"],
    ["the PM program", "product-management"],
    ["product-management", "product-management"],
    ["Data Analytics", "data-analytics"],
    ["DA", "data-analytics"],
    ["analytics", "data-analytics"],
    ["data science", "data-science"],
    ["DS", "data-science"],
    ["ML", "data-science"],
    ["backend", "backend-engineering"],
    ["back-end", "backend-engineering"],
    ["BE", "backend-engineering"],
    ["frontend", "frontend-engineering"],
    ["react course", "frontend-engineering"],
  ])("matches %j to %s", (input, slug) => {
    expect(slugOf(input)).toBe(slug);
  });

  it.each([
    ["data course", ["data-analytics", "data-science"]],
    ["data", ["data-analytics", "data-science"]],
    ["engineering", ["backend-engineering", "frontend-engineering"]],
  ])("finds %j ambiguous", (input, slugs) => {
    const m = matchProgram(input, PROGRAMS);
    expect(m.kind).toBe("ambiguous");
    if (m.kind === "ambiguous") expect(m.candidates.map((c) => c.slug).sort()).toEqual(slugs);
  });

  it.each(["MBA", "UPSC", "", "course"])("does not know %j", (input) => {
    expect(slugOf(input)).toBe("unknown");
  });

  it("ignores inactive programs", () => {
    const programs = PROGRAMS.map((p) => (p.slug === "data-science" ? { ...p, active: false } : p));
    expect(slugOf("data science", programs)).toBe("unknown");
    // With Data Science inactive, "data" is no longer ambiguous.
    expect(slugOf("data", programs)).toBe("data-analytics");
  });

  it("ignores aliases for programs that don't exist in the list", () => {
    const onlyPm = PROGRAMS.filter((p) => p.slug === "product-management");
    expect(slugOf("backend", onlyPm)).toBe("unknown");
  });
});
