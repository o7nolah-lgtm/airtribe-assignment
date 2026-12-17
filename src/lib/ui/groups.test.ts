import { describe, expect, it } from "vitest";
import { groupPlaces } from "./groups";

const u = (failed = false) => ({ role: "user" as const, failed });
const b = () => ({ role: "bot" as const, failed: false });

describe("groupPlaces", () => {
  it("groups runs from the same sender, one time at the end of each", () => {
    expect(groupPlaces([u(), u(), b(), b(), u()])).toEqual([
      { first: true, last: false },
      { first: false, last: true },
      { first: true, last: false },
      { first: false, last: true },
      { first: true, last: true },
    ]);
  });

  it("a failed message ends its group, and the next one starts a new group", () => {
    expect(groupPlaces([u(), u(true), u()])).toEqual([
      { first: true, last: false },
      { first: false, last: true },
      { first: true, last: true },
    ]);
  });

  it("empty is empty", () => {
    expect(groupPlaces([])).toEqual([]);
  });
});
