// How saved values are written out to the user (echo, recap) and to the LLMs.

import type { LeadField, ProgramRef } from "../validation/types";

export function describeExperience(years: number): string {
  if (years === 0) return "no work experience yet";
  if (years < 1) return `${Math.round(years * 12)} months`;
  if (years === 1) return "1 year";
  return `${years} years`;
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
