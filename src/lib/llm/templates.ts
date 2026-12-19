// Template replies, written by code from the decision.
//
// The draft says everything that must be said, with {{slots}} where values
// and ids go. Code fills the slots, so a ticket id or an email in a reply is
// always the real one. The template is the fallback reply, and also the
// draft the reply writer rewords.

import type { Action, Decision } from "../decide/types";
import type { LeadField, PendingQuestion, ProgramRef } from "../validation/types";
import { FIELD_LABELS, describeExperience, formatValue } from "./format";

export type ProgramInfo = ProgramRef & { description: string; audience?: string | null; curriculum?: string | null; format?: string | null };

export type ReplyInput = {
  decision: Decision;
  programs: ProgramInfo[];
  leads: { id: string; programId: string }[]; // the contact's leads, any status
  tickets: { id: string; publicId: string; summary: string }[]; // every ticket the actions mention
  createdTicketIds: string[]; // public id per CREATE_TICKET, by issueIndex, after the commit
  previousQuestion: PendingQuestion | null; // repeated by FALLBACK_STAY
  // The chat before this turn, oldest first (at most 6): context for the
  // writer, and replies not to repeat.
  recent?: { role: "user" | "bot"; text: string }[];
  // What the person has told us (after this turn), so the writer can use it.
  // From an earlier conversation with them, oldest first: only when this
  // chat is new.
  earlier?: { role: "user" | "bot"; text: string }[];
  about?: {
    name?: string | null;
    hasEmail?: boolean;
    leadIn?: string[]; //      programs they're already a lead for
    openTickets?: string[]; // summaries of their open tickets
 jobRole?: string | null; yearsExperience?: number | null; programId?: string | null; enrolledIn?: string[] };
};

// ─── Words ────────────────────────────────────────────────────────────────────

const ASK_FOR: Record<LeadField, string> = {
  name: "your full name",
  program: "which program you're interested in",
  email: "your email",
  experience: "how many years of work experience you have",
  jobRole: "your current role (or if you're studying)",
};

// One thing, short, after an "ok".
const ONE_QUESTION: Record<LeadField, string> = {
  name: "what's your full name?",
  program: "which program are you interested in?",
  email: "what's your email?",
  experience: "how many years of work experience do you have?",
  jobRole: "what's your current role?",
};

const WHY: Record<LeadField, string> = {
  name: "We need your full name so the team knows who they're speaking to.",
  program: "We need the program so the right team can reach you.",
  email: "We need your email so the team can send you the program details.",
  experience: "Your experience helps the team suggest the right cohort.",
  jobRole: "Your current role helps the team suggest the right cohort.",
};

const joinAnd = (xs: string[]) => (xs.length <= 1 ? (xs[0] ?? "") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);

// ─── The draft ────────────────────────────────────────────────────────────────

// `says`: what must be said; `asks`: the question to end on. `text` is the
// fallback reply: statements in order (with the template's own small talk,
// "Sorry to hear that", "No rush", which the writer doesn't get: it reacts
// in its own words), then the question. `variant` picks another wording of
// the same lines, so fallbacks don't repeat themselves.
export type Draft = { text: string; slots: Record<string, string>; says: string[]; asks: string[] };

// What we can help with, said when steering back or greeting.
export const SCOPE = "I can help with our programs, or with a problem in a course you're enrolled in.";

export function draftReply(input: ReplyInput, variant = 0): Draft {
  const slots: Record<string, string> = {};
  const says: string[] = [];
  const asks: string[] = [];
  const lines: string[] = []; // says and small talk, in order
  const say = (...xs: string[]) => {
    says.push(...xs);
    lines.push(...xs);
  };
  const tone = (...xs: string[]) => lines.push(...xs);
  const pick = (xs: string[]) => xs[variant % xs.length]!;
  const { decision, programs } = input;
  const programName = (id: string | null | undefined) => programs.find((p) => p.id === id)?.name ?? "that program";
  const leadProgram = (leadId: string) => programName(input.leads.find((l) => l.id === leadId)?.programId);
  let ticketSlots = 0;
  const ticketSlot = (publicId: string | undefined) => {
    const name = `ticket_${++ticketSlots}`;
    slots[name] = publicId ?? "your ticket";
    return `{{${name}}}`;
  };
  const ticketList = (ids: string[]) => {
    slots.ticket_list = ids
      .map((id) => input.tickets.find((t) => t.id === id))
      .filter((t) => t !== undefined)
      .map((t) => `${t.publicId}: ${t.summary}`)
      .join("\n");
    return "{{ticket_list}}";
  };
  const askFields = (fields: LeadField[], reasonGiven = false) => {
    const what = joinAnd(fields.map((f) => ASK_FOR[f]));
    // Contact details are asked last, with the reason. "Contact", not "call":
    // nobody calls an email.
    const why = !reasonGiven && fields.some((f) => f === "name" || f === "email") ? ", so the team can contact you" : "";
    return pick([`Could you share ${what}${why}?`, `Can you tell me ${what}${why}?`, `Could you also share ${what}${why}?`]);
  };

  // Row 3a: repeat back the unverified values first.
  if (decision.echo.length > 0) {
    slots.echo = decision.echo.map((e) => formatValue(e.field, e.value, programs)).join(", ");
    say("Got it: {{echo}}.");
  }

  for (const a of decision.actions) {
    switch (a.type) {
      case "FALLBACK_STAY":
        tone(pick(["Sorry, I didn't catch that.", "Sorry, I missed that.", "Hmm, I didn't quite get that."]));
        asks.push(...repeatQuestion(input.previousQuestion, ticketList, programName, pick));
        break;
      case "ASK_MISSING": {
        for (const r of a.rejected) say(`That ${lower(FIELD_LABELS[r.field])} doesn't look right.`);
        for (const f of a.explain) say(WHY[f]);
        if (a.angle) {
          tone(pick(["No rush.", "No pressure.", "Whenever you're ready."]));
          say(...a.fields.slice(0, 1).map((f) => WHY[f]));
        }
        asks.push(a.agreed ? `Great, ${ONE_QUESTION[a.fields[0]!]}` : askFields(a.fields, a.angle || a.explain.length > 0));
        break;
      }
      case "STOP_ASKING":
        say(
          `No problem, I won't ask for ${joinAnd(a.fields.map((f) => ASK_FOR[f]))} again, and I've kept what you shared.`,
          "If you'd like the team to reach out, just send it here any time.",
        );
        break;
      case "ASK_PROGRAM":
        asks.push(`Which program are you interested in: ${joinAnd(a.options.map((id) => programName(id)))}?`);
        break;
      case "CREATE_LEAD":
        slots.recap = recap(a.lead, programs);
        say(pick(["Thanks, here's what I have:\n{{recap}}\nThe team will reach out to you soon.", "Thanks, I've got everything:\n{{recap}}\nThe team will reach out to you soon."]));
        break;
      case "UPDATE_LEAD": {
        // Two leads can get the same change: say it once.
        const text = `I've updated your ${joinAnd(Object.keys(a.changes).map((k) => lower(changeLabel(k))))}.`;
        if (!lines.includes(text)) say(text);
        break;
      }
      case "ALREADY_LEAD":
        say(`You're already on the list for ${leadProgram(a.leadId)}. The team will reach out to you.`);
        break;
      case "ALREADY_ENROLLED":
        say(`You're already enrolled in ${programName(a.programId)}. If something isn't working, tell me and I'll raise it with the team.`);
        break;
      case "PROGRAM_INFO": {
        const p = programs.find((x) => x.id === a.programId);
        if (p) say(`${p.name}: ${p.description}`);
        break;
      }
      case "MOVE_LEAD":
        say(`Done, I've changed your program to ${programName(a.toProgramId)}.`);
        break;
      case "MERGE_INTO_EXISTING":
        say(`You're already on the list for ${leadProgram(a.intoLeadId)}, so I've kept that one and removed ${leadProgram(a.fromLeadId)}.`);
        break;
      case "ASK_CLARIFY":
        tone(pick(["Sorry to hear that.", "That sounds frustrating.", "Sorry about that."]));
        asks.push(pick(["Could you tell me a bit more about what's going wrong?", "What exactly happens when you try?", "Can you tell me a little more about the problem?"]));
        break;
      case "CREATE_TICKET": {
        const slot = ticketSlot(input.createdTicketIds[a.issueIndex]);
        say(`I've raised ticket ${slot} for this: ${a.summary}.`);
        say(
          a.verified
            ? pick(["The team will get back to you.", "The support team will get back to you on it."])
            : "I couldn't find an enrollment for this number, so the team will check that first and get back to you.",
        );
        break;
      }
      case "UPDATE_TICKET":
        say(`I've added this to ticket ${ticketSlot(input.tickets.find((t) => t.id === a.ticketId)?.publicId)}.`);
        break;
      case "ASK_WHICH_TICKET":
        asks.push(`Which ticket is this about?\n${ticketList(a.ticketIds)}`);
        break;
      case "NOT_ENROLLED":
        say("I can't find an enrollment for this number. If you're interested in one of our programs, I can help with that.");
        break;
      case "OPT_OUT":
        say("Okay, we won't contact you again. You can still message us here any time.");
        break;
      case "DECLINE_NUDGE":
        say("Okay, we won't contact you again.");
        break;
      case "ACK_LATER":
        say("No problem. Message us here whenever you're ready.");
        break;
      case "DEFER_TO_TEAM":
        say(
          a.topic === "pricing"
            ? pick(["The team will confirm fees, dates and any offers with you.", "Fees, dates and offers are something the team will confirm with you."])
            : "The team will help you with that and get back to you.",
        );
        break;
      case "STEER": {
        say(pick([SCOPE, "That's outside what I can help with here. I can help with our programs, or with a problem in a course you're enrolled in.", "I can't help with that one, but I can help with our programs, or with a problem in a course you're enrolled in."]));
        const waiting = decision.conversation.pendingQuestion;
        // Row 26a: then the question we were waiting on, if it's time.
        if (a.reask) asks.push(...repeatQuestion(waiting, ticketList, programName, pick));
        else if (!waiting) asks.push(pick(["Is there a program you're curious about?", "What can I help you with?", "Anything I can help you with there?"]));
        break;
      }
      case "TICKET_STATUS":
        say(
          a.ticketIds.length === 0
            ? "You have no open tickets right now."
            : `Your open tickets:\n${ticketList(a.ticketIds)}\nThe team is working on them.`,
        );
        break;
      case "GREET": {
        if (a.done) {
          tone(pick(["Glad I could help.", "You're all set.", "Happy to help."]));
          say("If anything else comes up, just message here.");
          break;
        }
        const { first, courses } = greeting(input);
        const who = first ?? "there";
        tone(pick([`Hi ${who}.`, first ? `Hello ${first}.` : "Hello.", `Hey ${who}, good to see you.`]));
        if (courses.length > 0) {
          // A learner: their course, not our programs.
          const course = joinAnd(courses);
          asks.push(pick([`How's your ${course} course going?`, `How are things going with ${course}?`, `How's ${course} going so far?`]));
        } else {
          say(SCOPE);
          asks.push(pick(["What brings you here?", "What can I help you with?", "What would you like to know?"]));
        }
        break;
      }
      case "EMERGENCY":
        tone(pick(["I'm sorry, that sounds serious.", "I'm really sorry you're dealing with this.", "That sounds frightening, I'm sorry."]));
        say(
          "Please contact your local emergency services right away.",
          "Here I can only help with Airtribe's programs and courses, and I'm here for that whenever you need.",
        );
        break;
      case "EXPLORE":
        tone(pick(["No pressure, happy to help you figure it out.", "Fair enough, let's work it out together.", "No rush at all."]));
        asks.push(pick(["What do you do at the moment, and what would you like to move towards?", "What's your current work, and where would you like to get to?", "What do you do right now?"]));
        break;
      case "SUGGEST_PROGRAM":
        say(`From what you've told me, ${programName(a.programId)} could be a good fit.`);
        asks.push(pick(["Would you like to hear more about it?", "Does that sound like what you're after?", "Want me to tell you a bit about it?"]));
        break;
      case "OFFER_CALL":
        asks.push(pick([`Would you like someone from the team to call you about ${programName(a.programId)}?`, `Shall I have the team give you a call about ${programName(a.programId)}?`]));
        break;
      case "RESPECT_NO":
        tone(pick(["No problem at all.", "That's completely fine.", "Sure, no worries."]));
        say("If you change your mind, just message here.");
        break;
    }
  }
  return { text: [...lines, ...asks].join(" ").replace(/ ?\n ?/g, "\n"), slots, says, asks };
}

// Who we're greeting: their first name if we know it, and the programs
// they're enrolled in, by name.
export function greeting(input: ReplyInput): { first: string | null; courses: string[] } {
  const about = input.about ?? {};
  const first = about.name?.trim().split(/\s+/)[0] || null;
  const courses = (about.enrolledIn ?? []).map((id) => input.programs.find((p) => p.id === id)?.name).filter((n): n is string => !!n);
  return { first, courses };
}

function repeatQuestion(
  q: PendingQuestion | null,
  ticketList: (ids: string[]) => string,
  programName: (id: string) => string,
  pick: (xs: string[]) => string,
): string[] {
  if (!q) return [pick(["Could you say that again?", "Could you put that another way?"])];
  switch (q.kind) {
    case "fields":
      return [pick([`Could you share ${joinAnd(q.fields.map((f) => ASK_FOR[f]))}?`, `Can you tell me ${joinAnd(q.fields.map((f) => ASK_FOR[f]))}?`])];
    case "confirm":
      if (q.field === "program") return [`Would you like to hear more about ${q.value}?`];
      return [`Is your ${lower(FIELD_LABELS[q.field])} ${q.field === "experience" && typeof q.value === "number" ? describeExperience(q.value) : q.value}?`];
    case "clarify":
      return ["Could you tell me a bit more about what's going wrong?"];
    case "which_ticket":
      return [`Which ticket is this about?\n${ticketList(q.ticketIds)}`];
    case "nudge":
      return ["Are you still interested?"];
    case "offer":
      return [`Would you like someone from the team to call you about ${programName(q.programId)}?`];
  }
}

function recap(lead: Extract<Action, { type: "CREATE_LEAD" }>["lead"], programs: ProgramRef[]): string {
  return [
    `${FIELD_LABELS.name}: ${lead.name}`,
    `${FIELD_LABELS.email}: ${lead.email}`,
    `Phone: ${lead.phone}`,
    `${FIELD_LABELS.program}: ${formatValue("program", lead.programId, programs)}`,
    `${FIELD_LABELS.experience}: ${describeExperience(lead.yearsExperience)}`,
    `${FIELD_LABELS.jobRole}: ${lead.jobRole}`,
  ].join("\n");
}

const changeLabel = (key: string) =>
  key === "yearsExperience" ? FIELD_LABELS.experience : key === "jobRole" ? FIELD_LABELS.jobRole : FIELD_LABELS[key as "name" | "email"];

// ─── Slots ────────────────────────────────────────────────────────────────────

// The lead summary and the ticket list stand on their own lines, whatever
// the writer put around them.
const BLOCK = /[ \t]*\n?[ \t]*\{\{(recap|ticket_list)\}\}[ \t]*\n?[ \t]*/g;
export const blockLines = (text: string) => text.replace(BLOCK, "\n{{$1}}\n").replace(/\n{3,}/g, "\n\n").trim();

export const SLOT = /\{\{([a-z0-9_]+)\}\}/g;

export function fillSlots(text: string, slots: Record<string, string>): string {
  return text.replace(SLOT, (whole, name: string) => slots[name] ?? whole);
}

// The fallback reply: the draft with its slots filled, in the first wording
// (from a starting point that moves along the chat) that isn't a near-repeat
// of a recent bot reply.
export const TEMPLATE_VARIANTS = 3;

export function templateReply(input: ReplyInput): string {
  const recentBot = (input.recent ?? []).filter((m) => m.role === "bot").map((m) => m.text);
  const start = recentBot.length;
  let first: string | null = null;
  for (let i = 0; i < TEMPLATE_VARIANTS; i++) {
    const d = draftReply(input, (start + i) % TEMPLATE_VARIANTS);
    const text = fillSlots(d.text, d.slots);
    first ??= text;
    if (!recentBot.some((r) => nearRepeat(text, r))) return text;
  }
  return first!;
}

// The question we were waiting on, in words, for the writer's context.
export function pendingQuestionText(input: ReplyInput): string | null {
  const q = input.decision.conversation.pendingQuestion;
  if (!q || q.kind === "nudge") return null;
  const name = (id: string) => input.programs.find((p) => p.id === id)?.name ?? "that program";
  return repeatQuestion(q, () => "(their open tickets)", name, (xs) => xs[0]!).join(" ");
}

// ─── Near-repeats ─────────────────────────────────────────────────────────────

const words = (s: string) => s.toLowerCase().normalize("NFKC").match(/[\p{L}\p{M}\p{N}']+/gu) ?? [];
const bigrams = (ws: string[]) => new Set(ws.length < 2 ? ws : ws.slice(1).map((w, i) => `${ws[i]} ${w}`));

// How alike two replies are: the share of word pairs they have in common
// (0 to 1). Ignores case, punctuation and spacing.
export function similarity(a: string, b: string): number {
  const A = bigrams(words(a));
  const B = bigrams(words(b));
  if (A.size === 0 || B.size === 0) return A.size === B.size ? 1 : 0;
  let common = 0;
  for (const x of A) if (B.has(x)) common++;
  return common / (A.size + B.size - common);
}

export const NEAR_REPEAT = 0.6;
export const nearRepeat = (a: string, b: string) => similarity(a, b) >= NEAR_REPEAT;
