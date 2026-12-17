import { describe, expect, it } from "vitest";
import { asciiDigits } from "./text";

describe("asciiDigits", () => {
  it("turns decimal digits in any script into ASCII, and leaves the rest alone", () => {
    expect(asciiDigits("५ वर्षे, ௩ வருடம், ٧, ৪.৫ and 12")).toBe("5 वर्षे, 3 வருடம், 7, 4.5 and 12");
  });
});
