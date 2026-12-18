import { describe, expect, it } from "vitest";
import type { Action } from "../decide/types";
import { fieldState, supportTickets, type PanelDecision } from "./panel";

const d = (actions: Action[], over: Partial<PanelDecision> = {}): PanelDecision => ({ intents: [], rulesFired: [], actions, tickets: [], ...over });
const ask = (fields: ("name" | "email")[], explain: ("name" | "email")[] = []): Action => ({ type: "ASK_MISSING", fields, rejected: [], explain, angle: false });
const ticket: Action = { type: "CREATE_TICKET", issueIndex: 0, category: "login", summary: "Can't log in", details: "", verified: true, claimsPaid: false, programId: null, cohort: null };

describe("a missing lead detail", () => {
  it("is not asked yet, asked, or declined", () => {
    expect(fieldState("email", [])).toBe("not asked yet");
    expect(fieldState("email", [d([ask(["name", "email"])])])).toBe("asked");
    expect(fieldState("email", [d([ask(["email"], ["email"])])])).toBe("declined");
    expect(fieldState("email", [d([{ type: "STOP_ASKING", fields: ["email"] }], { rulesFired: ["2a"] })])).toBe("declined");
  });

  it("skipped twice is still only asked", () => {
    expect(fieldState("name", [d([ask(["name"])]), d([{ type: "STOP_ASKING", fields: ["name"] }], { rulesFired: ["34"] })])).toBe("asked");
  });

  it("the program and role questions count", () => {
    expect(fieldState("program", [d([{ type: "ASK_PROGRAM", options: [] }])])).toBe("asked");
    expect(fieldState("jobRole", [d([{ type: "EXPLORE" }])])).toBe("asked");
  });
});

describe("a support-only chat", () => {
  it("lists its tickets instead of the lead checklist", () => {
    const rows = supportTickets([d([ticket], { intents: ["support_issue"], tickets: [{ issueIndex: 0, publicId: "TKT-1001" }] })]);
    expect(rows).toEqual([{ publicId: "TKT-1001", category: "login", summary: "Can't log in", verified: true }]);
  });

  it("is still support while the one clarifying question is open", () => {
    expect(supportTickets([d([{ type: "ASK_CLARIFY", issue: { category: "other", summary: "Problem", details: "", claimsPaid: false, programId: null } }], { intents: ["support_issue"] })])).toEqual([]);
  });

  it("is not support-only once there's lead interest, or with no issue at all", () => {
    expect(supportTickets([d([ticket]), d([], { intents: ["lead_interest"] })])).toBeNull();
    expect(supportTickets([d([{ type: "GREET" }], { intents: ["greeting"] })])).toBeNull();
    expect(supportTickets([])).toBeNull();
  });
});
