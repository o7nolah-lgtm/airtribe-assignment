import { describe, expect, it } from "vitest";
import type { Decision } from "../decide/types";
import { buildBrief } from "./reply";
import { draftReply, SCOPE, templateReply, type ProgramInfo, type ReplyInput } from "./templates";

const DA: ProgramInfo = { id: "p-da", slug: "data-analytics", name: "Data Analytics", active: true, description: "x" };
const greet: Decision = {
  rules: ["28"], actions: [{ type: "GREET" }], contact: { set: {}, clear: [], interestedProgramId: null, optOut: false }, nudge: null,
  conversation: { activeFlow: "none", pendingQuestion: null, focus: { leadId: null }, refusals: {} }, echo: [],
};
const input = (about: ReplyInput["about"]): ReplyInput => ({ decision: greet, programs: [DA], leads: [], tickets: [], createdTicketIds: [], previousQuestion: null, about });

describe("a hello from someone we know", () => {
  it("an enrolled learner: first name and their course, not our programs", () => {
    const i = input({ name: "Arjun Mehta", enrolledIn: [DA.id] });
    expect(templateReply(i)).toBe("Hi Arjun. How's your Data Analytics course going?");
    for (const v of [0, 1, 2]) {
      const t = draftReply(i, v).text;
      expect(t).toContain("Arjun");
      expect(t).toContain("Data Analytics");
      expect(t).not.toContain(SCOPE);
    }
    const goal = buildBrief(i).goals.join(" ");
    expect(goal).toMatch(/first name, Arjun/);
    expect(goal).toMatch(/how their Data Analytics course is going/);
    expect(goal).toMatch(/Don't list our programs/);
  });

  it("a known visitor: first name, then what we help with", () => {
    const i = input({ name: "Riya Sharma" });
    expect(templateReply(i)).toBe(`Hi Riya. ${SCOPE} What brings you here?`);
    expect(buildBrief(i).goals.join(" ")).toMatch(/first name, Riya/);
  });

  it("someone new: no name", () => {
    expect(templateReply(input({}))).toBe(`Hi there. ${SCOPE} What brings you here?`);
    expect(buildBrief(input({})).goals.join(" ")).not.toMatch(/first name/);
  });
});
