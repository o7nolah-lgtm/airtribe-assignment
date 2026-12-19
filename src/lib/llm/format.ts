// How saved values are written out to the user (echo, recap) and to the LLMs.

import type { LeadField, ProgramRef } from "../validation/types";

// Saved with two decimals, so rounding to whole months gives back the months
// they said: 0.25 → 3, 0.33 → 4, 1.17 → 1 year 2 months.
export function describeExperience(years: number): string {
  if (years === 0) return "no work experience yet";
  const total = Math.round(years * 12);
  // Not a whole number of months ("3.4 years"): said as they gave it.
  if (Math.abs(years * 12 - total) > 0.1) return `${years} years`;
  const y = Math.floor(total / 12);
  const m = total % 12;
  const part = (n: number, unit: string) => `${n} ${unit}${n === 1 ? "" : "s"}`;
  if (y === 0) return part(m, "month");
  return m === 0 ? part(y, "year") : `${part(y, "year")} ${part(m, "month")}`;
}

export const FIELD_LABELS: Record<LeadField, string> = {
  name: "Name",
  email: "Email",
  experience: "Experience",
  jobRole: "Current role",
  program: "Program",
};

export function formatValue(field: LeadField, value: unknown, programs: ProgramRef[]): string {
  if (field === "experience" && typeof value === "number") return describeExperience(value);
  if (field === "program") return programs.find((p) => p.id === value)?.name ?? String(value);
  return String(value);
}
