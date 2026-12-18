import { describe, expect, it } from "vitest";
import { chatHref, contactProgramLine } from "./records";

describe("chatHref", () => {
  it("links to the chat, or to nothing when there's no chat", () => {
    expect(chatHref("c-1")).toBe("/?c=c-1");
    expect(chatHref(null)).toBeNull();
  });
});

describe("contactProgramLine", () => {
  it("shows the enrolled program first, then the one they asked about", () => {
    expect(contactProgramLine({ enrollments: [{ programName: "Data Analytics" }], interestedProgram: null })).toBe("Enrolled in Data Analytics");
    expect(contactProgramLine({ enrollments: [{ programName: "Backend Engineering" }, { programName: "Data Science" }], interestedProgram: null })).toBe(
      "Enrolled in Backend Engineering, Data Science",
    );
    expect(contactProgramLine({ enrollments: [], interestedProgram: { name: "Product Management" } })).toBe("Product Management");
    expect(contactProgramLine({ enrollments: [], interestedProgram: null })).toBe("No program yet");
  });
});
