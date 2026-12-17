import { expect, it } from "vitest";

it("a real fetch in a unit test fails", async () => {
  await expect(fetch("https://openrouter.ai/api/v1/key")).rejects.toThrow("Real network call in a unit test");
});
