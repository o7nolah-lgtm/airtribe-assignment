// Which one program to suggest to someone unsure (row 31). Pure.
//
// Reads the job role the extractor normalised to plain English, never the
// raw message. Checked in order; the first match wins. Programs they're
// enrolled in are skipped. No match: null, and the bot asks about their goal
// instead of guessing.

import type { ProgramRef } from "../validation/types";

const BY_ROLE: [slug: string, role: RegExp][] = [
  ["frontend-engineering", /\b(front ?-?end|ui developer|web developer|react|angular)\b/i],
  ["data-science", /\b(data scien\w*|machine learning|ml|statistic\w*|ai engineer)\b/i],
  ["backend-engineering", /\b(back ?-?end|software|developer|engineer|programmer|sde|devops|qa|tester|full ?-?stack)\b/i],
  ["product-management", /\b(product|project|support|customer|marketing|marketer|consultant|consulting|sales|business|founder|operations)\b/i],
  ["data-analytics", /\b(analyst|analytics|excel|finance|accountant|accounts|mis|reporting)\b/i],
];

export function suggestProgram(jobRole: string | null | undefined, programs: ProgramRef[], enrolledIn: string[] = []): string | null {
  if (!jobRole) return null;
  for (const [slug, role] of BY_ROLE) {
    if (!role.test(jobRole)) continue;
    const p = programs.find((x) => x.slug === slug && x.active && !enrolledIn.includes(x.id));
    if (!p && programs.some((x) => x.slug === slug && enrolledIn.includes(x.id))) continue; // already theirs: try the next fit
    return p?.id ?? null;
  }
  return null;
}
