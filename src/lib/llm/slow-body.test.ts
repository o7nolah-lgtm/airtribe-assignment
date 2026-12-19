// The time limit covers the body too, not only the headers.

import { describe, expect, it } from "vitest";
import { z } from "zod";
import { callStructured, type FetchLike } from "./openrouter";

describe("a server that sends headers at once and the body late", () => {
  it("times out at the limit", async () => {
    const slow = (async (_url: unknown, init?: RequestInit) =>
      new Response(
        new ReadableStream({
          start(c) {
            const t = setTimeout(() => c.close(), 2_000);
            init?.signal?.addEventListener("abort", () => { clearTimeout(t); c.error(new DOMException("aborted", "AbortError")); });
          },
        }),
        { status: 200 },
      )) as FetchLike;
    const started = Date.now();
    await expect(
      callStructured({ key: "k", model: "anthropic/claude-haiku-5.5", messages: [{ role: "user", content: "x" }], schemaName: "s", schema: z.object({ ok: z.boolean() }), maxTokens: 10, timeoutMs: 50, fetch: slow }),
    ).rejects.toMatchObject({ kind: "timeout" });
    expect(Date.now() - started).toBeLessThan(1_000);
  });
});
