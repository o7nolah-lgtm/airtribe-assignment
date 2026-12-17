// Unit tests never touch the network: every OpenRouter call is a fake fetch
// passed in by the test. A real call fails loudly instead of silently
// spending someone's credits.
import { beforeAll } from "vitest";

beforeAll(() => {
  globalThis.fetch = (async (input: unknown) => {
    throw new Error(`Real network call in a unit test: ${String(input)}`);
  }) as typeof fetch;
});
