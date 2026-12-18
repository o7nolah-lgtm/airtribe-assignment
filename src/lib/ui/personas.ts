// "Who do you want to chat as?": the seeded people, one line each, so a
// tester can try an enrolled learner or a returning visitor without knowing
// their numbers. Plus a brand-new visitor with a fresh number.

import { PROGRAMS, type SeedContact } from "@/db/seed-data";

export type Persona = { phone: string; name: string | null; group: "enrolled" | "visitor"; line: string };

const programName = (slug: string) => PROGRAMS.find((p) => p.slug === slug)?.name ?? slug;
const and = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);

export function personas(contacts: SeedContact[]): Persona[] {
  return contacts.map((c) => {
    const name = c.name ?? null;
    if (c.enrollments?.length) {
      return { phone: c.phone, name, group: "enrolled", line: `Enrolled in ${and(c.enrollments.map((e) => programName(e.program)))}` };
    }
    let line: string;
    if (c.notInterested) line = "Said don't contact me";
    else if (c.lead) line = `Already a lead for ${programName(c.lead)}`;
    else if (c.interestedProgram) line = `Asked about ${programName(c.interestedProgram)}, ${name ? "didn't finish" : "no name given"}`;
    else line = "Gave some details, no program yet";
    return { phone: c.phone, name, group: "visitor", line };
  });
}

// A number no seeded contact has (they use +91 99900 xxxxx), so a new visitor
// is a new contact. Six random digits: a clash with an earlier new visitor
// is about one in a million per pair.
export function newVisitorPhone(random: () => number = Math.random): string {
  const digits = String(Math.floor(random() * 1_000_000)).padStart(6, "0");
  return `+919992${digits}`;
}
