import { describe, expect, it } from "vitest";
import { freshFields, leadProgress, standing, type ContactView } from "./lead-progress";

const PM = { id: "p-pm", name: "Product Management" };
const base: ContactView = {
  id: "c1",
  name: null,
  phone: "+919990000099",
  email: null,
  yearsExperience: null,
  jobRole: null,
  interestedProgram: null,
  notInterested: false,
  enrollments: [],
  leads: [],
};

describe("leadProgress", () => {
  it("a new visitor has only the phone", () => {
    const p = leadProgress(base);
    expect(p).toMatchObject({ have: 1, total: 6, leadCreated: false });
    expect(p.items.map((i) => i.label)).toEqual(["Name", "Email", "Phone", "Program", "Experience", "Role"]);
  });

  it("counts a fresher's 0 years as a detail we have", () => {
    const p = leadProgress({ ...base, name: "Kavya Iyer", interestedProgram: PM, yearsExperience: 0 });
    expect(p.have).toBe(4);
    expect(p.items.find((i) => i.label === "Experience")!.value).toBe("0 years");
  });

  it("knows when the lead for that program exists, and ignores a withdrawn one", () => {
    const full = { ...base, name: "Kavya Iyer", email: "kavya@example.com", yearsExperience: 1, jobRole: "Analyst", interestedProgram: PM };
    expect(leadProgress({ ...full, leads: [{ programId: PM.id, programName: PM.name, status: "active" }] })).toMatchObject({ have: 6, leadCreated: true });
    expect(leadProgress({ ...full, leads: [{ programId: PM.id, programName: PM.name, status: "withdrawn" }] }).leadCreated).toBe(false);
    expect(leadProgress(full).items.find((i) => i.label === "Experience")!.value).toBe("1 year");
    expect(leadProgress({ ...full, yearsExperience: 0.25 }).items.find((i) => i.label === "Experience")!.value).toBe("3 months");
  });
});

describe("standing", () => {
  it("visitor, enrolled with program and cohort, and not interested", () => {
    expect(standing(base)).toEqual([{ kind: "visitor", text: "Visitor" }]);
    expect(standing({ ...base, notInterested: true })).toEqual([
      { kind: "visitor", text: "Visitor" },
      { kind: "not_interested", text: "Not interested" },
    ]);
    expect(standing({ ...base, enrollments: [{ programId: "x", programName: "Data Analytics", cohort: "Cohort 12" }, { programId: "y", programName: "Data Science", cohort: null }] })).toEqual([
      { kind: "enrolled", text: "Enrolled · Data Analytics · Cohort 12" },
      { kind: "enrolled", text: "Enrolled · Data Science" },
    ]);
  });
});

describe("freshFields", () => {
  it("lists details that arrived or changed, not ones that stayed or went away", () => {
    const before = { ...base, name: "Kavya Iyer", jobRole: "Analyst" };
    const after = { ...before, email: "kavya@example.com", interestedProgram: PM, yearsExperience: 0, jobRole: null };
    expect(freshFields(before, after)).toEqual(["email", "program", "experience"]);
  });

  it("a corrected value is fresh", () => {
    expect(freshFields({ ...base, name: "Kavya" }, { ...base, name: "Kavya Iyer" })).toEqual(["name"]);
  });

  it("the same values in a new object are not fresh", () => {
    expect(freshFields({ ...base, name: "Kavya Iyer" }, { ...base, name: "Kavya Iyer" })).toEqual([]);
  });
});
