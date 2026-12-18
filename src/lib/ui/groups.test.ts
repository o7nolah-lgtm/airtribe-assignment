import { describe, expect, it } from "vitest";
import { groupPlaces, timeBreaks } from "./groups";

const u = (failed = false) => ({ role: "user" as const, failed });
const b = () => ({ role: "bot" as const, failed: false });

describe("groupPlaces", () => {
  it("groups runs from the same sender", () => {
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

describe("timeBreaks", () => {
  const at = (min: number) => new Date(Date.UTC(2026, 11, 18, 10, 0) + min * 60_000).toISOString();

  it("puts a time above the first message", () => {
    expect(timeBreaks([at(0)], [true])).toEqual([true]);
  });

  it("puts one above a group that starts 5 or more minutes after the last message", () => {
    // user, bot 1 min later, user 5 min after that, bot 4 min after that
    expect(timeBreaks([at(0), at(1), at(6), at(10)], [true, true, true, true])).toEqual([true, false, true, false]);
  });

  it("never splits a group, however long the gap inside it", () => {
    expect(timeBreaks([at(0), at(30)], [true, false])).toEqual([true, false]);
  });

  it("puts one above a group on a new day, even after a short gap", () => {
    const late = new Date(2026, 11, 18, 23, 58).toISOString();
    const early = new Date(2026, 11, 19, 0, 1).toISOString();
    expect(timeBreaks([late, early], [true, true])).toEqual([true, true]);
  });

  it("empty is empty", () => {
    expect(timeBreaks([], [])).toEqual([]);
  });
});
