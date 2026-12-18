import { describe, expect, it } from "vitest";
import { describeTarget } from "../../scripts/deploy-db";

// Fake hosts and passwords only.
describe("db:deploy target", () => {
  it("names the host and database, never the password", () => {
    const t = describeTarget("postgresql://user:not-a-real-password@ep-fake-123.ap-southeast-1.aws.neon.tech/neondb?sslmode=require");
    expect(t).toEqual({ host: "ep-fake-123.ap-southeast-1.aws.neon.tech", database: "neondb", pooled: false });
    expect(JSON.stringify(t)).not.toContain("not-a-real-password");
  });

  it("spots Neon's pooled host, which migrations must not use", () => {
    expect(describeTarget("postgresql://user:pw@ep-fake-123-pooler.ap-southeast-1.aws.neon.tech/neondb").pooled).toBe(true);
  });
});
