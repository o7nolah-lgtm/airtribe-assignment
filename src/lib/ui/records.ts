// Small pure helpers for the leads and contacts screens.

// Where a row goes: its chat, or nowhere (a seeded lead has no chat).
export const chatHref = (conversationId: string | null): string | null => (conversationId ? `/?c=${conversationId}` : null);

// The program line on a contact row: what they're enrolled in, else what
// they asked about.
export function contactProgramLine(c: { enrollments: { programName: string }[]; interestedProgram: { name: string } | null }): string {
  if (c.enrollments.length > 0) return `Enrolled in ${c.enrollments.map((e) => e.programName).join(", ")}`;
  return c.interestedProgram?.name ?? "No program yet";
}
