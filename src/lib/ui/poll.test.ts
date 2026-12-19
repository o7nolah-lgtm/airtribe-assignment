// When the chat polls again. A failed poll always schedules another, every
// 3 s, until one works ("Reconnecting" must not be a dead end).

import { describe, expect, it } from "vitest";
import { pollDelay, POLL_MS, RECONNECT_MS } from "./poll";

describe("pollDelay", () => {
  it("polls quickly while the bot is working", () => {
    expect(pollDelay({ busy: true, failures: 0 })).toBe(POLL_MS);
  });

  it("stops when there's nothing to wait for", () => {
    expect(pollDelay({ busy: false, failures: 0 })).toBeNull();
  });

  it("stops for a chat that doesn't exist", () => {
    expect(pollDelay({ busy: false, failures: 1, gone: true })).toBeNull();
  });

  it("after a failed poll, tries again every 3 s, busy or not", () => {
    expect(RECONNECT_MS).toBe(3_000);
    for (const failures of [1, 2, 10]) {
      expect(pollDelay({ busy: true, failures })).toBe(RECONNECT_MS);
      expect(pollDelay({ busy: false, failures })).toBe(RECONNECT_MS);
    }
  });
});
