// A key error ("Out of credits") clears as soon as a message works, without
// saving the key again.

import { describe, expect, it } from "vitest";
import { statusAfterWorking, type KeyStatus } from "./key-store";

describe("statusAfterWorking", () => {
  it("clears a key error once a message works", () => {
    const outOfCredits: KeyStatus = { kind: "error", error: "no_credits", title: "Out of credits" };
    expect(statusAfterWorking(outOfCredits)).toEqual({ kind: "checked" });
  });

  it("leaves a good or missing key as it was", () => {
    const checked: KeyStatus = { kind: "checked" };
    const none: KeyStatus = { kind: "none" };
    expect(statusAfterWorking(checked)).toBe(checked);
    expect(statusAfterWorking(none)).toBe(none);
  });
});
