import { describe, expect, it } from "vitest";
import { withSsl } from "./client";

describe("withSsl", () => {
  it("asks remote databases for verify-full, replacing any other mode", () => {
    const url = new URL(withSsl("postgres://u:p@ep-x-123.eu-central-1.aws.neon.tech/neondb?sslmode=require&channel_binding=require"));
    expect(url.searchParams.get("sslmode")).toBe("verify-full");
    expect(url.searchParams.get("channel_binding")).toBe("require");
    expect(new URL(withSsl("postgres://u:p@db.example.com/app")).searchParams.get("sslmode")).toBe("verify-full");
  });

  it("leaves local databases alone, without SSL", () => {
    for (const url of ["postgres://airtribe:airtribe@localhost:54329/airtribe_test", "postgres://a:b@127.0.0.1:5432/x", "postgres://a:b@[::1]:5432/x"]) {
      expect(withSsl(url)).toBe(url);
    }
  });
});
