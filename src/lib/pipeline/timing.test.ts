import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { CALLS } from "../llm/config";
import { LEASE_SECONDS, REQUEST_SECONDS, roomForAnotherTurn, TURN_WORST_SECONDS } from "./timing";

// The routes that run turns: sending a message, and the poll backstop.
const TURN_ROUTES = ["src/app/api/conversations/[id]/messages/route.ts", "src/app/api/conversations/[id]/route.ts"];

describe("turn, request and lease times", () => {
  it("a worst-case turn is extraction plus two reply attempts, with room for the database", () => {
    expect(TURN_WORST_SECONDS).toBeGreaterThan((CALLS.extraction.timeoutMs + 2 * CALLS.reply.timeoutMs) / 1000);
  });

  it("a request fits at least one worst-case turn, within Vercel Hobby's 300 s", () => {
    expect(REQUEST_SECONDS).toBeGreaterThanOrEqual(TURN_WORST_SECONDS);
    expect(REQUEST_SECONDS).toBeLessThanOrEqual(300);
  });

  it("the lease outlasts a request, so a running function never loses it", () => {
    expect(LEASE_SECONDS).toBeGreaterThan(REQUEST_SECONDS);
  });

  it.each(TURN_ROUTES)("%s sets maxDuration to REQUEST_SECONDS", (file) => {
    const m = readFileSync(file, "utf8").match(/export const maxDuration = (\d+);/);
    expect(Number(m?.[1])).toBe(REQUEST_SECONDS);
  });

  it("starts another turn only if a worst-case one still fits", () => {
    const start = 1_000_000;
    const fits = (REQUEST_SECONDS - TURN_WORST_SECONDS) * 1000;
    expect(roomForAnotherTurn(start, start + fits)).toBe(true);
    expect(roomForAnotherTurn(start, start + fits + 1)).toBe(false);
  });
});
