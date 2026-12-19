// "Lead: 2 of 6 details" for the decision panel, from what the contact has
// now. Phone always counts: it comes from the contact, never asked for.

import { describeExperience } from "../llm/format";

export type ContactView = {
  id: string;
  name: string | null;
  phone: string;
  email: string | null;
  yearsExperience: number | null;
  jobRole: string | null;
  interestedProgram: { id: string; name: string } | null;
  notInterested: boolean;
  enrollments: { programId: string; programName: string; cohort: string | null }[];
  leads: { programId: string; programName: string; status: "active" | "withdrawn" }[];
};

export type ProgressField = "name" | "email" | "phone" | "program" | "experience" | "jobRole";
export type ProgressItem = { field: ProgressField; label: string; value: string | null };

export type LeadProgress = {
  items: ProgressItem[];
  have: number;
  total: number;
  // An active lead already exists for the program they're interested in.
  leadCreated: boolean;
};

export function leadProgress(c: ContactView): LeadProgress {
  const years = c.yearsExperience === null ? null : c.yearsExperience === 0 ? "0 years" : describeExperience(c.yearsExperience);
  const items: ProgressItem[] = [
    { field: "name", label: "Name", value: c.name },
    { field: "email", label: "Email", value: c.email },
    { field: "phone", label: "Phone", value: c.phone },
    { field: "program", label: "Program", value: c.interestedProgram?.name ?? null },
    { field: "experience", label: "Experience", value: years },
    { field: "jobRole", label: "Role", value: c.jobRole },
  ];
  const leadCreated = c.interestedProgram !== null && c.leads.some((l) => l.status === "active" && l.programId === c.interestedProgram!.id);
  return { items, have: items.filter((i) => i.value !== null).length, total: items.length, leadCreated };
}

// What the chat header says about who this is: "Visitor", or one
// "Enrolled · Program · Cohort" per enrollment; plus "Not interested" if
// they opted out (that only stops nudges, so it shows alongside).
export type StandingTag = { kind: "visitor" | "enrolled" | "not_interested"; text: string };

export function standing(c: ContactView): StandingTag[] {
  const tags: StandingTag[] = c.enrollments.length
    ? c.enrollments.map((e) => ({ kind: "enrolled", text: ["Enrolled", e.programName, e.cohort].filter(Boolean).join(" · ") }))
    : [{ kind: "visitor", text: "Visitor" }];
  if (c.notInterested) tags.push({ kind: "not_interested", text: "Not interested" });
  return tags;
}

// Details that arrived or changed between two reads of the contact, for the
// tick that shows a detail was just saved. A detail that went away (rare: a
// lead was withdrawn) is not fresh.
export function freshFields(prev: ContactView, next: ContactView): ProgressField[] {
  const before = new Map(leadProgress(prev).items.map((i) => [i.field, i.value]));
  return leadProgress(next)
    .items.filter((i) => i.value !== null && i.value !== before.get(i.field))
    .map((i) => i.field);
}
