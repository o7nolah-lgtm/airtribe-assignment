import { describe, expect, it } from "vitest";
import type { Action } from "../decide/types";
import { createdNotices, type NoticeDecision } from "./toasts";

const lead = { type: "CREATE_LEAD", lead: { programId: "p-pm" }, reactivateLeadId: null } as unknown as Action;
const ticket = (issueIndex: number) => ({ type: "CREATE_TICKET", issueIndex }) as unknown as Action;
const update = { type: "UPDATE_TICKET", ticketId: "t1", details: "more" } as unknown as Action;
const d = (id: string, actions: Action[], over: Partial<NoticeDecision> = {}): NoticeDecision => ({ id, actions, outcome: "applied", tickets: [], ...over });
const name = (id: string) => (id === "p-pm" ? "Product Management" : "an unknown program");

describe("createdNotices", () => {
  it("says nothing for decisions already seen", () => {
    expect(createdNotices(new Set(["a"]), [d("a", [lead])], name)).toEqual([]);
  });

  it("names the program of a new lead", () => {
    expect(createdNotices(new Set(), [d("a", [lead])], name)).toEqual([{ id: "a:0", text: "Lead created · Product Management" }]);
  });

  it("gives each new ticket its id, and one decision can create two", () => {
    const x = d("b", [ticket(0), ticket(1)], { tickets: [{ issueIndex: 0, publicId: "TKT-1007" }, { issueIndex: 1, publicId: "TKT-1008" }] });
    expect(createdNotices(new Set(), [x], name).map((n) => n.text)).toEqual(["Ticket TKT-1007 created", "Ticket TKT-1008 created"]);
  });

  it("never shows a ticket id the decision didn't save", () => {
    expect(createdNotices(new Set(), [d("c", [ticket(0)])], name).map((n) => n.text)).toEqual(["Ticket created"]);
  });

  it("only committed changes: a failed or unchanged decision creates nothing", () => {
    expect(createdNotices(new Set(), [d("e", [lead], { outcome: "failed" }), d("f", [lead], { outcome: "no_change" })], name)).toEqual([]);
  });

  it("an update is not a creation", () => {
    expect(createdNotices(new Set(), [d("g", [update])], name)).toEqual([]);
  });
});
