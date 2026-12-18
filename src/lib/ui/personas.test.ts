import { describe, expect, it } from "vitest";
import type { SeedContact } from "@/db/seed-data";
import { CONTACTS } from "@/db/seed-data";
import { newVisitorPhone, personas } from "./personas";

const c = (over: Partial<SeedContact>): SeedContact => ({ phone: "+919990000099", ...over }) as SeedContact;

describe("personas", () => {
  it("describes each kind of person in one line", () => {
    const list = personas([
      c({ name: "Vikram Rao", enrollments: [{ program: "backend-engineering", cohort: "Cohort 5" }, { program: "data-science", cohort: "Cohort 3" }] }),
      c({ name: "Riya Sharma", interestedProgram: "data-analytics" }),
      c({ email: "priya.n@example.com", interestedProgram: "product-management" }),
      c({ name: "Rohan Das", jobRole: "Final-year student" }),
      c({ name: "Sana Qureshi", interestedProgram: "backend-engineering", notInterested: true }),
      c({ name: "Imran Sheikh", interestedProgram: "product-management", lead: "product-management" }),
    ]);
    expect(list.map((p) => [p.group, p.name, p.line])).toEqual([
      ["enrolled", "Vikram Rao", "Enrolled in Backend Engineering and Data Science"],
      ["visitor", "Riya Sharma", "Asked about Data Analytics, didn't finish"],
      ["visitor", null, "Asked about Product Management, no name given"],
      ["visitor", "Rohan Das", "Gave some details, no program yet"],
      ["visitor", "Sana Qureshi", "Said don't contact me"],
      ["visitor", "Imran Sheikh", "Already a lead for Product Management"],
    ]);
  });

  it("covers every seeded contact", () => {
    expect(personas(CONTACTS)).toHaveLength(CONTACTS.length);
  });
});

describe("newVisitorPhone", () => {
  it("is a 10-digit Indian mobile number outside the seeded range", () => {
    const phone = newVisitorPhone(() => 0.123456);
    expect(phone).toMatch(/^\+919992\d{6}$/);
    expect(CONTACTS.some((x) => x.phone === phone)).toBe(false);
  });
});
