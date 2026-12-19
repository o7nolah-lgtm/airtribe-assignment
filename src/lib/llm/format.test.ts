// Experience is said back as the user gave it: every month count survives
// being validated, saved and read back.

import { describe, expect, it } from "vitest";
import { validateExperience } from "../validation/fields";
import { describeExperience } from "./format";

const saved = (years: number, months: number) => {
  const r = validateExperience({ years, months });
  if (!r.ok) throw new Error("rejected");
  return r.value;
};

describe("describeExperience", () => {
  it.each([1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11])("%i months reads back exactly", (m) => {
    expect(describeExperience(saved(0, m))).toBe(m === 1 ? "1 month" : `${m} months`);
  });

  it.each([
    [1, 0, "1 year"],
    [3, 0, "3 years"],
    [1, 2, "1 year 2 months"],
    [2, 6, "2 years 6 months"],
    [3.4, 0, "3.4 years"],
    [2.7, 0, "2.7 years"],
    [2.5, 0, "2 years 6 months"],
    [0, 0, "no work experience yet"],
    [50, 0, "50 years"],
  ])("%d years %d months reads back as %s", (y, m, text) => {
    expect(describeExperience(saved(y, m))).toBe(text);
  });
});
