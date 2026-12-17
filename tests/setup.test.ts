import { describe, expect, it } from "vitest";
import { APP_NAME } from "@/lib/app";

// Step 0 check: the runner works and the "@/" alias resolves.
// Real tests start in step 1.
describe("test setup", () => {
  it("resolves the @/ alias", () => {
    expect(APP_NAME).toBe("Airtribe Chat");
  });
});
