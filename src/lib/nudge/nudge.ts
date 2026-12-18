// Who may be nudged, and what the nudge says. Pure (CLAUDE.md "Nudges").

export type NudgeContact = {
  notInterested: boolean;
  interestedProgramId: string | null; // the program the nudge is about, if known
  enrolledProgramIds: string[];
  activeLeadProgramIds: string[];
  pendingNudge: boolean;
};

export type NudgeBlock = "opted_out" | "enrolled" | "has_lead" | "pending";

export const NUDGE_BLOCK_WORDS: Record<NudgeBlock, string> = {
  opted_out: "Opted out",
  enrolled: "Already enrolled",
  has_lead: "Already a lead",
  pending: "Waiting for a reply",
};

export function canNudge(c: NudgeContact): { ok: true } | { ok: false; reason: NudgeBlock } {
  const no = (reason: NudgeBlock) => ({ ok: false as const, reason });
  if (c.notInterested) return no("opted_out");
  if (c.pendingNudge) return no("pending");
  const program = c.interestedProgramId;
  // With no program to ask about, an enrolled learner isn't someone who
  // didn't finish.
  if (program ? c.enrolledProgramIds.includes(program) : c.enrolledProgramIds.length > 0) return no("enrolled");
  if (program && c.activeLeadProgramIds.includes(program)) return no("has_lead");
  return { ok: true };
}

export function nudgeText(name: string | null, programName: string | null): string {
  const hello = name ? `Hi ${name.trim().split(/\s+/)[0]},` : "Hi,";
  const about = programName ? `you asked about ${programName} earlier` : "you were looking at our programs earlier";
  return `${hello} ${about}. Still interested? Just reply yes or no.`;
}
