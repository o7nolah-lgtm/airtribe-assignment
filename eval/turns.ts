// Builds each turn's extraction input from the case alone (pure).
// Details "we have" come from earlier turns' expected values, so a model's
// mistake in turn 1 doesn't change what turn 2 is asked.

import type { ExtractionInput } from "../src/lib/llm/extraction-prompt";
import { EVAL_PROGRAMS, type EvalCase, type Known } from "./cases";

const EMPTY: Known = { name: null, email: null, yearsExperience: null, jobRole: null, programId: null };

export function turnInputs(c: EvalCase): ExtractionInput[] {
  const chat: ExtractionInput["recentChat"] = [];
  let known: Known = { ...EMPTY };
  return c.turns.map((t) => {
    if (t.bot) chat.push({ role: "bot", text: t.bot.text });
    known = { ...known, ...t.known };
    const input: ExtractionInput = {
      newMessages: [t.user],
      recentChat: [...chat], // ends with the bot's last line, if any
      pendingQuestion: t.bot?.question ?? null,
      known: { ...known },
      programs: EVAL_PROGRAMS.map((p) => ({ ...p })),
      openTicketsHere: c.tickets ?? [],
    };
    chat.push({ role: "user", text: t.user });
    known = { ...known, ...learned(t.expect.fields) };
    return input;
  });
}

function learned(f: EvalCase["turns"][number]["expect"]["fields"]): Partial<Known> {
  const out: Partial<Known> = {};
  if (!f) return out;
  if (typeof f.name === "string" && f.name !== "any") out.name = f.name;
  if (Array.isArray(f.name)) out.name = f.name[0] ?? null;
  if (typeof f.email === "string" && f.email !== "any") out.email = f.email;
  if (typeof f.experience === "number") out.yearsExperience = f.experience;
  if (typeof f.program === "string" && f.program !== "any") out.programId = f.program;
  return out;
}
