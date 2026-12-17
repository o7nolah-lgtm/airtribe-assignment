import { fold } from "./text";
import type { ProgramMatch, ProgramRef } from "./types";

// Extra names people use for each program, keyed by slug. The program's own
// name and slug always match too. Aliases for programs not in the list (or
// inactive) are ignored.
const ALIASES: Record<string, string[]> = {
  "product-management": ["pm", "product", "product manager", "product management"],
  "data-analytics": ["da", "analytics", "data analyst", "data analysis", "business analytics"],
  "data-science": ["ds", "ml", "machine learning", "data scientist"],
  "backend-engineering": ["backend", "back end", "be", "backend developer", "backend development", "nodejs", "node"],
  "frontend-engineering": ["frontend", "front end", "fe", "react", "frontend developer", "frontend development"],
};

// Words that point at more than one program: the bot must ask which.
const AMBIGUOUS: Record<string, string[]> = {
  data: ["data-analytics", "data-science"],
  engineering: ["backend-engineering", "frontend-engineering"],
  "software engineering": ["backend-engineering", "frontend-engineering"],
  "software development": ["backend-engineering", "frontend-engineering"],
  "web development": ["backend-engineering", "frontend-engineering"],
  development: ["backend-engineering", "frontend-engineering"],
  developer: ["backend-engineering", "frontend-engineering"],
  coding: ["backend-engineering", "frontend-engineering"],
};

// Words that don't change which program is meant.
const NOISE = new Set([
  "the", "a", "an", "course", "courses", "program", "programs", "programme", "track", "bootcamp",
  "in", "of", "for", "about", "class", "classes", "cohort", "wala", "vala",
]);

function programKey(input: string): string {
  return fold(input)
    .replace(/[-_/]+/gu, " ")
    .replace(/[\p{P}\p{S}]+/gu, "")
    .split(" ")
    .filter((w) => w && !NOISE.has(w))
    .join(" ");
}

function keysFor(p: ProgramRef): Set<string> {
  return new Set([programKey(p.name), programKey(p.slug), ...(ALIASES[p.slug] ?? []).map(programKey)]);
}

export function matchProgram(input: string, programs: ProgramRef[]): ProgramMatch {
  const key = programKey(input);
  if (!key) return { kind: "unknown" };
  const active = programs.filter((p) => p.active);

  const direct = active.filter((p) => keysFor(p).has(key));
  if (direct.length === 1) return { kind: "matched", program: direct[0]! };
  if (direct.length > 1) return { kind: "ambiguous", candidates: direct };

  const candidates = active.filter((p) => AMBIGUOUS[key]?.includes(p.slug));
  if (candidates.length === 1) return { kind: "matched", program: candidates[0]! };
  if (candidates.length > 1) return { kind: "ambiguous", candidates };
  return { kind: "unknown" };
}

// True if the text is a program's own name or slug (not an alias): used to
// stop "Data Analytics" being saved as someone's name.
export function isProgramName(input: string, programs: ProgramRef[]): boolean {
  const key = programKey(input);
  return programs.some((p) => programKey(p.name) === key || programKey(p.slug) === key);
}
