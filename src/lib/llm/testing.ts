// A fake fetch for tests: queued answers, every request recorded. No network.

import type { FetchLike } from "./openrouter";

// Shaped like a real key, but fake.
// Built at runtime so secret scanners don't mistake it for a real key.
export const FAKE_KEY = ["sk", "or", "v1", "0123456789abcdef".repeat(4)].join("-");

export type FakeAnswer =
  | { status: number; body: unknown } // body: object (sent as JSON) or raw string
  | { throws: Error }
  | { hang: true }; //                   never answers; rejects when aborted

export type Recorded = { url: string; method: string; headers: Record<string, string>; body: unknown };

export function fakeFetch(...answers: FakeAnswer[]): FetchLike & { calls: Recorded[] } {
  const calls: Recorded[] = [];
  const fn = (async (url: string, init: RequestInit) => {
    calls.push({
      url,
      method: init.method ?? "GET",
      headers: { ...(init.headers as Record<string, string>) },
      body: typeof init.body === "string" ? JSON.parse(init.body) : undefined,
    });
    const answer = answers.shift() ?? { status: 500, body: { error: { code: 500, message: "no fake answer left" } } };
    if ("throws" in answer) throw answer.throws;
    if ("hang" in answer) {
      return new Promise<Response>((_, reject) => {
        init.signal?.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")));
      });
    }
    const text = typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body);
    return new Response(text, { status: answer.status, headers: { "Content-Type": "application/json" } });
  }) as FetchLike & { calls: Recorded[] };
  fn.calls = calls;
  return fn;
}

// A successful chat completion whose message is `content` (an object is JSON-encoded).
export function completion(content: unknown, over: { finish_reason?: string; model?: string } = {}) {
  return {
    status: 200,
    body: {
      model: over.model ?? "anthropic/claude-haiku-5.5",
      choices: [
        {
          finish_reason: over.finish_reason ?? "stop",
          message: { role: "assistant", content: typeof content === "string" ? content : JSON.stringify(content) },
        },
      ],
      usage: { prompt_tokens: 1200, completion_tokens: 150, cost: 0.000675 },
    },
  };
}
