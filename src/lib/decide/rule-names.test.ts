import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { RULE_NAMES, ruleName } from "./rule-names";

describe("rule names", () => {
  it("every rule decide() can log has a name", () => {
    const src = readFileSync(new URL("./decide.ts", import.meta.url), "utf8");
    const ids = new Set([
      ...[...src.matchAll(/add\(turn, "([0-9]+[a-z]?)"/g)].map((m) => m[1]!),
      ...[...src.matchAll(/rules\.push\("([0-9]+[a-z]?)"\)/g)].map((m) => m[1]!),
      ...[...src.matchAll(/rules: \["([0-9]+[a-z]?)"\]/g)].map((m) => m[1]!),
      // Rules picked at run time rather than written as a literal.
      ...[...src.matchAll(/\? "([0-9]+[a-z]?)" : "([0-9]+[a-z]?)"/g)].flatMap((m) => [m[1]!, m[2]!]),
    ]);
    expect(ids.size).toBeGreaterThan(25);
    for (const id of ids) expect(RULE_NAMES[id], `rule ${id}`).toBeDefined();
  });

  it("an unknown rule still shows something", () => {
    expect(ruleName("9")).toBe("Program info");
    expect(ruleName("99")).toBe("Unnamed rule");
  });
});
