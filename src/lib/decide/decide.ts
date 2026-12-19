// decide(): every business decision for one turn (PLAN.md §2).
//
// Pure: no database, no LLM, no clock. It reads what we know (contact,
// conversation, programs) and what the LLM understood (already validated in
// step 2), and returns what to do: actions, the changes to save, the next
// question and the values to repeat back. Row numbers refer to the table in
// PLAN.md §2 and are logged in `rules`.

import { validateEmail, validateExperience, validateJobRole, validateName, validatePhone } from "../validation/fields";
import type { LeadField, PendingIssue, PendingQuestion, ProgramRef } from "../validation/types";
import { suggestProgram } from "./suggest";
import type {
  Action,
  CompleteLead,
  ContactState,
  DecideInput,
  Decision,
  FocusLead,
  Issue,
  Intent,
  LeadRow,
  Refusals,
  PersonDetails,
  TicketRow,
  Understanding,
} from "./types";

type Said = Extract<Understanding, { ok: true }>;

// ═══ The rules, in order ══════════════════════════════════════════════════════

export function decide(input: DecideInput): Decision {
  // 1. Extraction failed: stop here. Stay in the current flow, change nothing.
  if (!input.understanding.ok) return stayPut(input);

  // 26b. "Off-topic" that names one of our programs is a program question.
  const reading = programMeansInterest(input.understanding);
  // 31a. Engaging with the program we suggested means that program.
  const suggestion = takeSuggestion(dropNoisyConfirmations(reading.said, input), input);
  // 2b. A plain "no" while we wait on details refuses those details, not
  // the program: row 2a then says why once, and stops asking after a second no.
  const { said, refused } = noMeansRefusal(suggestion.said, input);
  const turn = startTurn(input, said);
  if (reading.reread) turn.rules.push("26b");
  if (suggestion.taken) turn.rules.push("31a");
  if (refused) turn.rules.push("2b");

  // 2. Opt-out, and replies to a nudge. An opt-out doesn't stop the rest.
  handleOptOutAndNudge(turn);

  // 21. An opt-out ends the turn: nothing is asked, the pending question is
  // cleared. A problem in the same message still gets its ticket, filed
  // without a clarifying question.
  if (turn.contact.optOut) {
    turn.noQuestions = true;
    handleTickets(turn);
    turn.question = null;
    return finish(turn);
  }

  // 36. They said bye, and nothing else to act on: close, ask nothing. A
  // problem we were asking about is still filed, so it isn't lost.
  if (turn.actions.length === 0 && goodbyeOnly(said)) {
    turn.noQuestions = true;
    if (input.conversation.pendingQuestion?.kind === "clarify" || input.conversation.pendingQuestion?.kind === "which_ticket") handleTickets(turn);
    if (turn.actions.length === 0) add(turn, "36", { type: "GREET", done: true });
    turn.question = null;
    return finish(turn);
  }

  // 33. A plain "no" outside a nudge: respect it. Stop asking, keep what
  // they shared, and don't mark them as not interested for good.
  if (turn.actions.length === 0 && respectNo(turn)) {
    // "No" to "which ticket is this about?": what they told us is kept.
    if (input.conversation.pendingQuestion?.kind === "which_ticket") {
      turn.noQuestions = true;
      handleTickets(turn);
      if (turn.actions.length > 0) return finish(turn);
    }
    add(turn, "33", { type: "RESPECT_NO" });
    return finish(turn);
  }

  // 29. Someone mentions an emergency: care first. Nothing is asked this
  // turn; a question we were waiting on stays for later.
  const emergency = said.intents.includes("emergency");
  if (emergency) add(turn, "29", { type: "EMERGENCY" });

  // 26a. Off-topic while we wait on a question: steer back and change
  // nothing. The first time, don't repeat the question (the reply brings the
  // talk back its own way); the next time, ask it again. (A clarifying
  // question is the exception: the vague issue is filed below, because we
  // only ever ask one.)
  const waiting = input.conversation.pendingQuestion;
  if (turn.actions.length === 0 && waiting && waiting.kind !== "clarify" && offTopicOnly(said)) {
    // Ticket questions and nudges are asked again straight away; an offer
    // of a call isn't pressed.
    const reask = waiting.kind === "fields" || waiting.kind === "confirm" ? skippedBefore(waiting) >= 1 : waiting.kind !== "offer";
    add(turn, "26a", { type: "STEER", reask });
    turn.question = skippedOnce(waiting);
    return finish(turn);
  }

  // 3. Ticket actions and lead actions. One message can need both.
  handleTickets(turn);
  if (emergency) {
    if (waiting && waiting.kind !== "clarify" && turn.question === null) turn.question = skippedOnce(waiting);
  } else if (turn.leadFlowActive) {
    handleLead(turn); // 4. "already enrolled" beats a new lead, inside
  }
  // 5. In a chat with no lead in focus (a new chat), a detail saved on the
  // contact reaches their leads too, even if the model didn't call it a
  // correction. With a lead in focus, only that one is updated (above).
  if (turn.focusLead === null) syncLeads(turn);

  // 5. Fees, dates, discounts, and a learner's own course: the team answers.
  if (said.intents.includes("pricing")) add(turn, "25", { type: "DEFER_TO_TEAM", topic: "pricing" });
  if (said.intents.includes("course_question")) handleCourseQuestion(turn);

  // 6. Nothing to do and nothing off-topic (a hello, "ok", "thanks", "bye"):
  // reply in kind. Off-topic: steer back. An emergency reply already says
  // what we can help with.
  const inKind = turn.actions.length === 0 && !said.intents.includes("off_topic");
  if (inKind) add(turn, "28", wrappingUp(turn) ? { type: "GREET", done: true } : { type: "GREET" });
  else if (!emergency && (said.intents.includes("off_topic") || turn.actions.length === 0)) add(turn, "26", { type: "STEER", reask: false });

  return finish(turn);
}

const skippedBefore = (q: PendingQuestion) => (q.kind === "fields" || q.kind === "confirm" ? (q.skipped ?? 0) : 0);
// The same question, marked as skipped once more (only fields and confirm
// questions carry the count).
const skippedOnce = (q: PendingQuestion): PendingQuestion =>
  q.kind === "fields" || q.kind === "confirm" ? { ...q, skipped: skippedBefore(q) + 1 } : q;

// Row 33: a "no" with nothing else in it, and no nudge it could answer.
function respectNo(turn: Turn): boolean {
  const { said, input } = turn;
  return (
    said.intents.includes("decline") &&
    input.contact.pendingNudge === null &&
    input.conversation.pendingQuestion?.kind !== "clarify" && // row 14: the problem they reported is still filed
    !said.intents.some((i) => (LEAD_INTENTS as readonly string[]).includes(i) || i === "exploring") &&
    said.issues.length === 0 &&
    said.refusedFields.length === 0 && // a "no" to one detail is row 2a
    said.wrongFields.length === 0 && // "no, that email is wrong" is a correction (rows 3b, 3c)
    Object.keys(said.details.accepted).length === 0
  );
}

// Row 36: "bye", perhaps with "thanks", "ok" or "no", and nothing to act on.
function goodbyeOnly(said: Said): boolean {
  return (
    said.intents.includes("goodbye") &&
    said.intents.every((i) => i === "goodbye" || i === "greeting" || i === "agreement" || i === "decline") &&
    said.issues.length === 0 &&
    said.wrongFields.length === 0 &&
    said.refusedFields.length === 0 &&
    Object.keys(said.details.accepted).length === 0
  );
}

// Row 28: a hello, "ok" or "thanks" once the work in this chat is done (a
// lead we're discussing, or a ticket raised here) and nothing is pending:
// close warmly instead of starting over. Read from the saved state.
function wrappingUp(turn: Turn): boolean {
  if (turn.said.intents.includes("about_me")) return false; // a question about themselves gets an answer
  return turn.input.conversation.pendingQuestion === null && (turn.focusLead !== null || turn.ticketsHere.length > 0);
}

// Off-topic, perhaps with a greeting, and nothing else: no details, no issue,
// no correction or refusal.
function offTopicOnly(said: Said): boolean {
  const d = said.details;
  return (
    said.intents.includes("off_topic") &&
    said.intents.every((i) => i === "off_topic" || i === "greeting") &&
    Object.keys(d.accepted).length === 0 &&
    d.rejected.length === 0 &&
    said.issues.length === 0 &&
    said.wrongFields.length === 0 &&
    said.refusedFields.length === 0 &&
    said.programChange === null
  );
}

// Row 26b: the model called it off-topic but it names one of our programs and
// reports no problem ("is PM good for a fresher?"): treat it as a program
// question. Code reads the extracted program, never the raw text.
function programMeansInterest(said: Said): { said: Said; reread: boolean } {
  if (!said.intents.includes("off_topic") || !said.details.accepted.programId || said.issues.length > 0) return { said, reread: false };
  const intents = [...said.intents.filter((i) => i !== "off_topic"), "program_question" as const];
  return { said: { ...said, intents: [...new Set(intents)] }, reread: true };
}

// A "yes" the model read as confirming a detail we never asked to confirm
// ("ok" to our offer of a call) is rejected in step 2 as bad_confirmation.
// If we already have that detail, the rejection is noise: it mustn't make us
// ask for it again. (It stays in the decision log.)
function dropNoisyConfirmations(said: Said, input: DecideInput): Said {
  const c = input.contact;
  const have: Record<LeadField, boolean> = {
    name: c.name !== null,
    email: c.email !== null,
    experience: c.yearsExperience !== null,
    jobRole: c.jobRole !== null,
    program: c.interestedProgramId !== null || turnHasProgram(input),
  };
  const rejected = said.details.rejected.filter((r) => !(r.reason === "bad_confirmation" && have[r.field]));
  return rejected.length === said.details.rejected.length ? said : { ...said, details: { ...said.details, rejected } };
}

const turnHasProgram = (input: DecideInput) => {
  const q = input.conversation.pendingQuestion;
  return q?.kind === "offer";
};

// Row 31a: we suggested a program ("Product Management could fit, want to
// hear more?") and they engage ("sure, tell me", "what would I learn?")
// without naming another or saying no. That's the program. Code reads the
// pending question and the intents, never the raw text.
function takeSuggestion(said: Said, input: DecideInput): { said: Said; taken: boolean } {
  const q = input.conversation.pendingQuestion;
  if (q?.kind !== "confirm" || q.field !== "program" || said.details.accepted.programId) return { said, taken: false };
  const engaged = said.intents.some((i) => i === "agreement" || i === "lead_interest" || i === "program_question" || i === "exploring");
  if (!engaged || said.intents.includes("decline") || said.issues.length > 0) return { said, taken: false };
  const program = input.programs.find((p) => p.active && p.name === q.value);
  if (!program) return { said, taken: false };
  return { said: { ...said, details: { ...said.details, accepted: { ...said.details.accepted, programId: program.id } } }, taken: true };
}

// Row 2b: we asked for details and they said a plain "no" (nothing given,
// no issue). That refuses what we asked for; it isn't a "no" to the program.
// Code reads the pending question and the intents, never the raw text.
function noMeansRefusal(said: Said, input: DecideInput): { said: Said; refused: boolean } {
  const q = input.conversation.pendingQuestion;
  if (q?.kind !== "fields" || !said.intents.includes("decline") || input.contact.pendingNudge !== null) return { said, refused: false };
  // With no program in the chat there's nothing else a bare "no" could keep:
  // they aren't interested (row 33).
  const program = input.contact.interestedProgramId ?? said.details.accepted.programId ?? input.contact.leads.find((l) => l.status === "active")?.programId;
  if (!program && said.refusedFields.length === 0 && said.wrongFields.length === 0) return { said, refused: false };
  const intents = said.intents.filter((i) => i !== "decline");
  // They named what they refuse, or what's wrong: the "no" adds nothing.
  if (said.refusedFields.length > 0 || said.wrongFields.length > 0) return { said: { ...said, intents }, refused: false };
  if (Object.keys(said.details.accepted).length > 0 || said.issues.length > 0) return { said, refused: false };
  return { said: { ...said, intents, refusedFields: [...q.fields] }, refused: true };
}

// Row 34 counts a skip only when they gave us nothing for our question and
// nothing of their own: an off-topic line, a greeting, "later". An "ok" (no
// intent, or interest) is a yes; a question of their own gets answered; a
// detail, a refusal or a correction is an answer. None of those is a skip.
const ENGAGED: readonly Intent[] = ["about_me", "agreement", "lead_interest", "program_question", "pricing", "course_question", "exploring", "support_issue", "ticket_status"];
function skippedOurQuestion(said: Said): boolean {
  if (said.intents.length === 0 || said.intents.some((i) => ENGAGED.includes(i))) return false;
  const d = said.details;
  return Object.keys(d.accepted).length === 0 && d.rejected.length === 0 && said.refusedFields.length === 0 && said.wrongFields.length === 0;
}

// ═══ The turn being decided ═══════════════════════════════════════════════════

type Turn = {
  input: DecideInput;
  said: Said;
  // Derived once, at the start:
  activeLeads: LeadRow[]; //       withdrawn leads are invisible to every rule
  focusLead: LeadRow | null; //    the lead being discussed, if it's still active
  ticketsHere: TicketRow[]; //     open tickets in this conversation
  leadSignal: boolean; //          this turn is clearly about a lead
  ticketSignal: boolean; //        this turn is clearly about a ticket
  leadFlowActive: boolean;
  // Built up by the rules:
  rules: string[];
  actions: Action[];
  contact: Decision["contact"];
  nudge: Decision["nudge"];
  question: PendingQuestion | null; // what we ask at the end of the reply
  refusals: Refusals;
  focus: FocusLead;
  ticketsCreated: number;
  noQuestions?: boolean; // after an opt-out: file, never ask
};

const LEAD_INTENTS = ["lead_interest", "program_question"] as const;

function startTurn(input: DecideInput, said: Said): Turn {
  const { contact, conversation } = input;
  const activeLeads = contact.leads.filter((l) => l.status === "active");
  const focusLead = activeLeads.find((l) => l.id === conversation.focusLeadId) ?? null;
  const givesPersonDetails = Object.keys(personDetails(said.details.accepted)).length > 0;

  const leadSignal =
    said.intents.some((i) => (LEAD_INTENTS as readonly string[]).includes(i) || i === "exploring") ||
    said.programChange !== null ||
    said.wrongFields.length > 0 ||
    said.refusedFields.length > 0 ||
    (Object.keys(conversation.refusals) as LeadField[]).some((f) => hasValue(said.details.accepted, f)) || // shared it after all
    (focusLead !== null && givesPersonDetails) || // a correction to the lead we just made
    (said.intents.includes("agreement") && (conversation.pendingQuestion?.kind === "offer" || conversation.pendingQuestion?.kind === "nudge")); // yes to a call or a nudge
  const ticketSignal = said.issues.length > 0 || said.intents.includes("ticket_status");

  return {
    input,
    said,
    activeLeads,
    focusLead,
    ticketsHere: contact.openTickets.filter((t) => t.conversationId === conversation.id),
    leadSignal,
    ticketSignal,
    // Switch flows only when the new intent is clear: a lead flow carries on
    // through details, "ok", pricing and off-topic, but not through an issue.
    leadFlowActive: leadSignal || (conversation.activeFlow === "lead" && !ticketSignal),
    rules: [],
    actions: [],
    contact: {
      set: personDetails(said.details.accepted),
      clear: [],
      interestedProgramId: activeProgram(input.programs, said.details.accepted.programId)?.id ?? null,
      optOut: false,
    },
    nudge: null,
    question: null,
    refusals: { ...conversation.refusals },
    focus: { leadId: focusLead?.id ?? null },
    ticketsCreated: 0,
  };
}

function add(turn: Turn, rule: string, action?: Action) {
  turn.rules.push(rule);
  if (action) turn.actions.push(action);
}

// ═══ 1. Extraction failed ═════════════════════════════════════════════════════

function stayPut({ conversation }: DecideInput): Decision {
  return {
    rules: ["1"],
    actions: [{ type: "FALLBACK_STAY" }],
    contact: { set: {}, clear: [], interestedProgramId: null, optOut: false },
    nudge: null,
    conversation: {
      activeFlow: conversation.activeFlow,
      pendingQuestion: conversation.pendingQuestion,
      focus: { leadId: conversation.focusLeadId },
      refusals: conversation.refusals,
    },
    echo: [],
  };
}

// ═══ 2. Opt-out and nudges (rows 21–24) ═══════════════════════════════════════

function handleOptOutAndNudge(turn: Turn) {
  const { intents } = turn.said;
  const { pendingNudge } = turn.input.contact;
  const optOut = intents.includes("opt_out");

  // Row 21: an explicit "stop", any time, in any conversation.
  if (optOut) {
    add(turn, "21", { type: "OPT_OUT" });
    turn.contact.optOut = true;
  }
  if (!pendingNudge) return; // a plain "no" means nothing without a nudge

  const close = (outcome: NonNullable<Decision["nudge"]>["outcome"]) => {
    turn.nudge = { id: pendingNudge.id, outcome };
  };

  if (optOut) return close("declined");

  // Row 24: they wrote in another conversation. Close the nudge, carry on.
  if (pendingNudge.conversationId !== turn.input.conversation.id) {
    add(turn, "24");
    return close("other");
  }

  // Replies in the nudge's own conversation. Interest wins over a "no":
  // "not PM, but tell me about DA" is interest.
  if (turn.said.intents.some((i) => i === "agreement" || (LEAD_INTENTS as readonly string[]).includes(i))) {
    add(turn, "23a");
    return close("interested");
  }
  if (intents.includes("decline")) {
    add(turn, "22", { type: "DECLINE_NUDGE" });
    turn.contact.optOut = true;
    return close("declined");
  }
  if (intents.includes("later")) {
    add(turn, "23", { type: "ACK_LATER" });
    return close("later");
  }
  add(turn, "24");
  close("other");
}

// ═══ 3. Tickets (rows 13–20, 27) ══════════════════════════════════════════════

function handleTickets(turn: Turn) {
  const pending = turn.input.conversation.pendingQuestion;
  // A ticket question we asked last turn still stands, unless the user
  // clearly moved on to a lead. Then it's dropped (the question is cleared).
  const movedOn = turn.leadSignal && !turn.ticketSignal;
  let issues = turn.said.issues.slice(0, 2); // at most two issues per message

  if (pending?.kind === "clarify" && !movedOn) {
    // Row 14: one clarifying question only. File it now, with both messages.
    fileTicket(turn, clarified(pending.issue, issues[0]));
    issues = issues.slice(1);
  } else if (pending?.kind === "clarify" && isLearner(turn.input.contact)) {
    // They moved on before answering. A learner's issue is still filed (as
    // Other) so it isn't lost; the new topic is handled in the same reply.
    fileTicket(turn, clarified(pending.issue, undefined));
  } else if (pending?.kind === "which_ticket" && !movedOn) {
    answerWhichTicket(turn, pending, issues[0]);
    issues = issues.slice(1);
  }

  for (const issue of issues) handleIssue(turn, issue);

  if (turn.ticketsCreated === 2) add(turn, "18");

  // Row 27: a question about tickets they already have.
  if (turn.said.intents.includes("ticket_status")) {
    add(turn, "27", { type: "TICKET_STATUS", ticketIds: turn.input.contact.openTickets.map((t) => t.id) });
  }
}

function handleIssue(turn: Turn, issue: Issue) {
  // Is this an open ticket? The LLM suggests, code checks (rows 15–17).
  const { match } = issue;
  if (match.kind === "same_as") {
    if (turn.ticketsHere.some((t) => t.id === match.ticketId)) {
      return add(turn, "15", { type: "UPDATE_TICKET", ticketId: match.ticketId, details: issue.details });
    }
    add(turn, "16"); // not in this conversation: ignore the suggestion, treat as new
  }
  if (match.kind === "unsure") {
    if (turn.ticketsHere.length === 1) {
      return add(turn, "17", { type: "UPDATE_TICKET", ticketId: turn.ticketsHere[0]!.id, details: issue.details });
    }
    if (turn.ticketsHere.length > 1 && !turn.noQuestions) {
      const ticketIds = turn.ticketsHere.map((t) => t.id);
      if (turn.actions.some((a) => a.type === "ASK_WHICH_TICKET")) return;
      add(turn, "17", { type: "ASK_WHICH_TICKET", ticketIds });
      turn.question = { kind: "which_ticket", ticketIds, details: issue.details };
      return;
    }
  }

  // A new issue. Too vague to file: ask one question first (row 13).
  if (issue.vague && turn.question === null && !turn.noQuestions) {
    const pendingIssue = toPendingIssue(issue);
    add(turn, "13", { type: "ASK_CLARIFY", issue: pendingIssue });
    turn.question = { kind: "clarify", issue: pendingIssue };
    return;
  }
  fileTicket(turn, issue.vague ? { ...toPendingIssue(issue), category: "other" } : toPendingIssue(issue));
}

// Rows 14, 19, 20: who gets a ticket. Enrollment comes from the contact
// record, never from what the user says.
function fileTicket(turn: Turn, issue: PendingIssue) {
  const { enrollments } = turn.input.contact;
  const enrolled = enrollments.length > 0;
  const mayHavePaid = issue.category === "login" || issue.category === "payment" || issue.claimsPaid;

  if (!enrolled && !mayHavePaid) {
    // Row 20: no enrollment for this number, nothing suggesting they paid.
    if (!turn.actions.some((a) => a.type === "NOT_ENROLLED")) add(turn, "20", { type: "NOT_ENROLLED" });
    return;
  }

  // One enrollment, or the one the user named. Otherwise unknown.
  const enrollment =
    enrollments.length === 1 ? enrollments[0] : enrollments.find((e) => e.programId === issue.programId);

  add(turn, enrolled ? "14" : "19", {
    type: "CREATE_TICKET",
    issueIndex: turn.ticketsCreated++,
    category: issue.category, // the real problem, even when they say they paid
    summary: issue.summary,
    details: issue.details,
    verified: enrolled, //       row 19: not enrolled → unverified
    claimsPaid: issue.claimsPaid,
    programId: enrollment?.programId ?? null,
    cohort: enrollment?.cohort ?? null,
  });
}

// The vague issue we asked about, completed by the answer (if any).
function clarified(asked: PendingIssue, answer: Issue | undefined): PendingIssue {
  const specific = answer && !answer.vague ? answer : null;
  return {
    category: specific?.category ?? "other",
    summary: specific?.summary ?? asked.summary,
    details: joinDetails(asked.details, answer?.details),
    claimsPaid: asked.claimsPaid || (answer?.claimsPaid ?? false),
    programId: answer?.programId ?? asked.programId,
  };
}

// Row 17, second half: we asked which ticket; the answer should name one.
function answerWhichTicket(turn: Turn, pending: Extract<PendingQuestion, { kind: "which_ticket" }>, answer: Issue | undefined) {
  const picked = answer?.match.kind === "same_as" ? answer.match.ticketId : null;
  if (picked && pending.ticketIds.includes(picked) && turn.ticketsHere.some((t) => t.id === picked)) {
    add(turn, "17", { type: "UPDATE_TICKET", ticketId: picked, details: joinDetails(pending.details, answer?.details) });
    return;
  }
  if (turn.noQuestions) {
    // They won't say which, and we don't ask again: keep the details on the
    // newest of them. The reply names the ticket, so they can correct us.
    const newest = turn.ticketsHere.filter((t) => pending.ticketIds.includes(t.id)).sort((a, b) => a.publicId.localeCompare(b.publicId, "en", { numeric: true })).at(-1);
    if (newest) add(turn, "17", { type: "UPDATE_TICKET", ticketId: newest.id, details: joinDetails(pending.details, answer?.details) });
    return;
  }
  add(turn, "17", { type: "ASK_WHICH_TICKET", ticketIds: pending.ticketIds });
  // (handleIssue won't add a second one: see below.)
  turn.question = pending;
}

const toPendingIssue = (i: Issue): PendingIssue => ({
  category: i.category,
  summary: i.summary,
  details: i.details,
  claimsPaid: i.claimsPaid,
  programId: i.programId,
});

const joinDetails = (...parts: (string | undefined)[]) => parts.filter((p) => p && p.trim()).join("\n");

// Row 25a: "when's my next session?" Only the team knows; for someone with no
// enrollment, say we can't find one (as row 20).
function handleCourseQuestion(turn: Turn) {
  if (isLearner(turn.input.contact)) return add(turn, "25a", { type: "DEFER_TO_TEAM", topic: "course" });
  add(turn, "25a");
  if (!turn.actions.some((a) => a.type === "NOT_ENROLLED")) turn.actions.push({ type: "NOT_ENROLLED" });
}

// ═══ 3. Leads (rows 2–12) ═════════════════════════════════════════════════════

function handleLead(turn: Turn) {
  const { said, input, focusLead } = turn;
  const { accepted, rejected } = said.details;

  // Rows 3b / 3c: "that's wrong". With a new value it's replaced like any
  // correction; without one, the field is cleared and asked again.
  for (const field of said.wrongFields) {
    if (hasValue(accepted, field)) {
      add(turn, "3b");
    } else {
      add(turn, "3c");
      turn.contact.clear.push(field);
    }
  }

  // Row 2a: "I won't share my email". Counted per conversation. A value given
  // later wipes the count: they changed their mind, so carry on.
  for (const field of said.refusedFields) {
    if (!hasValue(accepted, field)) turn.refusals[field] = (turn.refusals[field] ?? 0) + 1;
  }
  for (const field of ORDER) if (hasValue(accepted, field)) delete turn.refusals[field];
  if (said.refusedFields.length > 0) add(turn, "2a");

  // Row 3: they named a program we can't match. Ask, whatever else we know.
  const programRejected = rejected.find((r) => r.field === "program");
  if (programRejected) return askProgram(turn, programRejected.candidates);

  // Which program are we talking about? Named now, else the lead being
  // discussed, else the one they showed interest in before.
  const programId = turn.contact.clear.includes("program")
    ? null
    : (activeProgram(input.programs, accepted.programId) ??
        activeProgram(input.programs, focusLead?.programId) ??
        activeProgram(input.programs, input.contact.interestedProgramId))?.id ?? null;

  if (!programId) {
    if (said.intents.includes("program_question")) return askProgram(turn); // "what courses do you have?"
    // Rows 30, 31: no program yet. If we know their work, suggest the one
    // that fits; if they're unsure and we don't, ask about their work.
    const suggestion = noSelling(turn) || fieldsToAskAgain(turn).length > 0 ? null : suggestProgram(known(turn).jobRole, input.programs, input.contact.enrollments.map((e) => e.programId));
    if (suggestion) return suggest(turn, suggestion);
    if (said.intents.includes("exploring") && !noSelling(turn)) {
      // We know their work and have nothing to suggest for it: don't ask
      // about it again, ask which of the programs they don't have yet.
      const open = input.programs.filter((p) => p.active && !isEnrolled(input.contact, p.id));
      if (known(turn).jobRole && open.length > 0) {
        add(turn, "30a");
        return askProgram(turn, open.map((p) => p.slug));
      }
      add(turn, "30", { type: "EXPLORE" });
      return setQuestion(turn, { kind: "fields", fields: ["jobRole"] });
    }
    return askMissing(turn, null);
  }

  // Rows 10 / 11: "I meant DA, not PM", about the lead we already made.
  if (said.programChange === "correction" && focusLead && focusLead.programId !== programId) {
    return correctProgram(turn, focusLead, programId);
  }
  if (said.programChange === "additional") add(turn, "12"); // a second lead, via rows 2 / 4

  // Row 7, and precedence 4: already enrolled beats creating a lead.
  if (isEnrolled(input.contact, programId)) {
    return add(turn, "7", { type: "ALREADY_ENROLLED", programId });
  }

  // Row 9: "tell me about X" (or "is it worth it?" about the program we're
  // discussing), then carry on with the lead.
  if (said.intents.includes("program_question") || said.intents.includes("exploring")) add(turn, "9", { type: "PROGRAM_INFO", programId });
  if (input.contact.enrollments.length > 0) add(turn, "8"); // enrolled learner, another program

  const existing = turn.activeLeads.find((l) => l.programId === programId);
  if (existing) return leadExists(turn, existing);

  // Row 4: create the lead only when code confirms all six are valid.
  const lead = completeLead(known(turn), programId, input);
  if (lead) {
    const withdrawn = input.contact.leads.find((l) => l.programId === programId && l.status === "withdrawn");
    add(turn, "4", { type: "CREATE_LEAD", lead, reactivateLeadId: withdrawn?.id ?? null });
    turn.focus = withdrawn ? { leadId: withdrawn.id } : { newLead: true };
    return;
  }
  askMissing(turn, programId);
}

// Rows 5 / 6: there's already a lead for this program.
function leadExists(turn: Turn, lead: LeadRow) {
  turn.focus = { leadId: lead.id };
  const changes = changedDetails(personDetails(turn.said.details.accepted), lead);
  if (Object.keys(changes).length > 0) add(turn, "5", { type: "UPDATE_LEAD", leadId: lead.id, changes });

  const reAsk = fieldsToAskAgain(turn);
  if (reAsk.length > 0) return ask(turn, reAsk);
  if (Object.keys(changes).length === 0) add(turn, "6", { type: "ALREADY_LEAD", leadId: lead.id });
}

// Row 5 for the active leads the lead flow didn't already touch.
function syncLeads(turn: Turn) {
  const touched = new Set(
    turn.actions.flatMap((a) =>
      a.type === "UPDATE_LEAD" || a.type === "MOVE_LEAD" ? [a.leadId] : a.type === "MERGE_INTO_EXISTING" ? [a.fromLeadId, a.intoLeadId] : [],
    ),
  );
  for (const lead of turn.activeLeads) {
    if (touched.has(lead.id)) continue;
    const changes = changedDetails(turn.contact.set, lead);
    if (Object.keys(changes).length > 0) add(turn, "5", { type: "UPDATE_LEAD", leadId: lead.id, changes });
  }
}

// Rows 10 / 11: move the focus lead to the program they meant.
function correctProgram(turn: Turn, focusLead: LeadRow, programId: string) {
  const { contact } = turn.input;
  if (isEnrolled(contact, programId)) return add(turn, "7", { type: "ALREADY_ENROLLED", programId });

  const existing = turn.activeLeads.find((l) => l.programId === programId);
  if (existing) {
    // Row 11: withdraw the focus lead; bring newer details to the existing one.
    add(turn, "11", {
      type: "MERGE_INTO_EXISTING",
      fromLeadId: focusLead.id,
      intoLeadId: existing.id,
      changes: changedDetails(personDetails(known(turn)), existing),
    });
    turn.focus = { leadId: existing.id };
    return;
  }

  // Row 10. A withdrawn lead for that program doesn't count as existing, but
  // its row is reused, because the unique key still covers it.
  const withdrawn = contact.leads.find((l) => l.programId === programId && l.status === "withdrawn");
  add(turn, "10", {
    type: "MOVE_LEAD",
    leadId: focusLead.id,
    toProgramId: programId,
    reactivateLeadId: withdrawn?.id ?? null,
    changes: changedDetails(personDetails(turn.said.details.accepted), focusLead),
  });
  turn.focus = { leadId: withdrawn?.id ?? focusLead.id };
}

// Row 3.
function askProgram(turn: Turn, candidateSlugs?: string[]) {
  const active = turn.input.programs.filter((p) => p.active);
  const options = candidateSlugs ? active.filter((p) => candidateSlugs.includes(p.slug)) : active;
  add(turn, "3", { type: "ASK_PROGRAM", options: options.map((p) => p.id) });
  setQuestion(turn, { kind: "fields", fields: ["program"] });
}

// Row 31: suggest one program, and ask if it sounds right. A "yes" confirms it.
// The same suggestion, not taken up: once more (another way), then let it go.
function suggest(turn: Turn, programId: string) {
  const name = turn.input.programs.find((p) => p.id === programId)!.name;
  const before = turn.input.conversation.pendingQuestion;
  const again = before?.kind === "confirm" && before.field === "program" && before.value === name;
  if (again && skippedBefore(before) >= 1) return add(turn, "34");
  add(turn, "31", { type: "SUGGEST_PROGRAM", programId });
  setQuestion(turn, again ? skippedOnce(before) : { kind: "confirm", field: "program", value: name });
}

// Row 35: a learner in a support chat isn't sold to. Lead questions only if
// they clearly ask to join.
function noSelling(turn: Turn): boolean {
  const support =
    turn.ticketSignal ||
    turn.ticketsHere.length > 0 ||
    turn.question?.kind === "clarify" ||
    turn.question?.kind === "which_ticket" ||
    turn.actions.some((a) => a.type === "CREATE_TICKET" || a.type === "UPDATE_TICKET");
  return support && !turn.said.intents.includes("lead_interest");
}

// Row 32: interest shown, so contact details may be asked for: they said
// they want to join (or said yes to our offer), we already asked for them,
// or there's a lead we're discussing.
function interestShown(turn: Turn): boolean {
  const q = turn.input.conversation.pendingQuestion;
  const accepted = turn.said.details.accepted;
  return (
    turn.said.intents.includes("lead_interest") ||
    (q?.kind === "offer" && turn.said.intents.includes("agreement")) ||
    (q?.kind === "nudge" && turn.said.intents.some((i) => i === "agreement" || i === "lead_interest")) ||
    accepted.name !== undefined || //  giving contact details is interest
    accepted.email !== undefined ||
    (q?.kind === "fields" && q.fields.some((f) => CONTACT_FIELDS.includes(f))) ||
    turn.focusLead !== null
  );
}

// Row 2: ask for one or two missing details. A detail that was just rejected,
// cleared or refused once is asked again first, on its own; otherwise the
// next group in order: program, then role and experience, then name and
// email. A detail refused twice is never asked for again (2a).
function askMissing(turn: Turn, programId: string | null) {
  const missing = missingFields(known(turn), programId, turn.input.programs);
  const refusedTwice = missing.filter((f) => (turn.refusals[f] ?? 0) >= 2);
  const askable = missing.filter((f) => !refusedTwice.includes(f));

  if (noSelling(turn)) {
    if (askable.length > 0) add(turn, "35");
    return;
  }

  const reAsk = fieldsToAskAgain(turn).filter((f) => !refusedTwice.includes(f));
  const next = ASK_GROUPS.map((g) => g.filter((f) => askable.includes(f))).find((g) => g.length > 0) ?? [];
  if (reAsk.length > 0) ask(turn, reAsk);
  else if (next.length > 0 && next.every((f) => CONTACT_FIELDS.includes(f)) && !interestShown(turn)) {
    // Row 32: everything but contact details. Ask if they'd like a call
    // first, once: an offer they skip isn't made again straight away (34).
    const before = turn.input.conversation.pendingQuestion;
    if (programId && before?.kind === "offer" && before.programId === programId) add(turn, "34");
    else if (programId) {
      add(turn, "32", { type: "OFFER_CALL", programId });
      setQuestion(turn, { kind: "offer", programId });
    }
  } else if (next.length > 0) ask(turn, next);

  // Nothing left to ask but what they refused: keep what we have, stop asking.
  const refusedNow = refusedTwice.filter((f) => turn.said.refusedFields.includes(f));
  if (refusedNow.length > 0 || (refusedTwice.length > 0 && askable.length === 0)) {
    add(turn, "2a", { type: "STOP_ASKING", fields: refusedTwice });
  }
}

function ask(turn: Turn, wanted: LeadField[]) {
  // After a bare "ok", ask for one thing only.
  const agreed = onlyAgreed(turn.said);
  const fields = agreed ? wanted.slice(0, 1) : wanted;
  const rejected = turn.said.details.rejected.filter((r) => fields.includes(r.field));
  const explain = fields.filter((f) => turn.refusals[f] === 1 && turn.said.refusedFields.includes(f));
  // Row 34: the same question as last time, and they gave none of it (no
  // rejected value, no refusal): they skipped it. Ask it another way.
  const before = turn.input.conversation.pendingQuestion;
  const same = before?.kind === "fields" && before.fields.length === fields.length && fields.every((f) => before.fields.includes(f));
  const angle = same && rejected.length === 0 && explain.length === 0 && skippedOurQuestion(turn.said);
  // Skipped twice: stop asking. The flow ends; they can pick it up any time.
  if (angle && skippedBefore(before) >= 1) return add(turn, "34", { type: "STOP_ASKING", fields });
  add(turn, "2", { type: "ASK_MISSING", fields, rejected, explain, angle, ...(agreed ? { agreed } : {}) });
  if (angle) turn.rules.push("34");
  setQuestion(turn, angle && before ? skippedOnce(before) : { kind: "fields", fields });
}

function onlyAgreed(said: Said): true | undefined {
  const bare = said.intents.includes("agreement") && said.details.rejected.length === 0 && said.refusedFields.length === 0;
  return bare && Object.keys(said.details.accepted).length === 0 ? true : undefined;
}

// A ticket question (clarify, which ticket) goes first: one question per reply.
function setQuestion(turn: Turn, question: PendingQuestion) {
  if (turn.question === null) turn.question = question;
}

function fieldsToAskAgain(turn: Turn): LeadField[] {
  const fields = [...turn.said.details.rejected.map((r) => r.field), ...turn.contact.clear, ...turn.said.refusedFields];
  return ORDER.filter((f) => fields.includes(f)).slice(0, 2);
}

// ═══ Lead details: what we know, what's missing, what's complete ══════════════

// The order details are asked in: what they want, then about them, then how
// to reach them (contact details last, once they've shown interest).
const ORDER: LeadField[] = ["program", "jobRole", "experience", "name", "email"];
const ASK_GROUPS: LeadField[][] = [["program"], ["jobRole", "experience"], ["name", "email"]];
const CONTACT_FIELDS: LeadField[] = ["name", "email"];

type Known = PersonDetails;

// The contact's details, with this turn's values on top (later corrections
// replace earlier values) and cleared fields removed.
function known(turn: Turn): Known {
  const c = turn.input.contact;
  const k: Known = {
    name: c.name ?? undefined,
    email: c.email ?? undefined,
    yearsExperience: c.yearsExperience ?? undefined,
    jobRole: c.jobRole ?? undefined,
    ...turn.contact.set,
  };
  for (const field of turn.contact.clear) if (field !== "program") delete k[FIELD_KEY[field]];
  return k;
}

const FIELD_KEY = { name: "name", email: "email", experience: "yearsExperience", jobRole: "jobRole" } as const;

// Each field is checked again here with the step 2 validators, so a bad value
// from anywhere (an old contact row, a buggy caller) counts as missing.
const CHECKS = {
  name: (k: Known, programs: ProgramRef[]) => k.name !== undefined && validateName(k.name, programs).ok,
  email: (k: Known) => k.email !== undefined && validateEmail(k.email).ok,
  experience: (k: Known) =>
    typeof k.yearsExperience === "number" && validateExperience({ years: k.yearsExperience }).ok,
  jobRole: (k: Known) => k.jobRole !== undefined && validateJobRole(k.jobRole).ok,
};

function missingFields(k: Known, programId: string | null, programs: ProgramRef[]): LeadField[] {
  return ORDER.filter((field) => (field === "program" ? !activeProgram(programs, programId) : !CHECKS[field](k, programs)));
}

// The only place a CompleteLead is built. Null unless all six are valid.
function completeLead(k: Known, programId: string, { contact, programs }: DecideInput): CompleteLead | null {
  if (missingFields(k, programId, programs).length > 0) return null;
  const phone = validatePhone(contact.phone); // from the contact, never asked for
  if (!phone.ok) return null;
  return {
    programId,
    name: k.name!,
    email: k.email!,
    phone: phone.value,
    yearsExperience: k.yearsExperience!,
    jobRole: k.jobRole!,
  };
}

// ═══ Small helpers ════════════════════════════════════════════════════════════

function personDetails(d: PersonDetails & { programId?: string }): PersonDetails {
  const out: PersonDetails = {};
  if (d.name !== undefined) out.name = d.name;
  if (d.email !== undefined) out.email = d.email;
  if (d.yearsExperience !== undefined) out.yearsExperience = d.yearsExperience;
  if (d.jobRole !== undefined) out.jobRole = d.jobRole;
  return out;
}

// The details that differ from what the lead has.
function changedDetails(details: PersonDetails, lead: LeadRow): PersonDetails {
  const out: PersonDetails = {};
  if (details.name !== undefined && details.name !== lead.name) out.name = details.name;
  if (details.email !== undefined && details.email !== lead.email) out.email = details.email;
  if (details.yearsExperience !== undefined && details.yearsExperience !== lead.yearsExperience) {
    out.yearsExperience = details.yearsExperience;
  }
  if (details.jobRole !== undefined && details.jobRole !== lead.jobRole) out.jobRole = details.jobRole;
  return out;
}

function hasValue(accepted: Said["details"]["accepted"], field: LeadField): boolean {
  const key = field === "program" ? "programId" : FIELD_KEY[field];
  return accepted[key] !== undefined;
}

function activeProgram(programs: ProgramRef[], id: string | null | undefined): ProgramRef | null {
  return programs.find((p) => p.id === id && p.active) ?? null;
}

const isEnrolled = (contact: ContactState, programId: string) => contact.enrollments.some((e) => e.programId === programId);
const isLearner = (contact: ContactState) => contact.enrollments.length > 0;

// ═══ Finish: the question, the flow and the echo ══════════════════════════════

function finish(turn: Turn): Decision {
  const question = turn.question;
  // The flow follows the question we end on. No question: no flow.
  const activeFlow =
    question === null || question.kind === "nudge"
      ? "none"
      : question.kind === "fields" || question.kind === "confirm" || question.kind === "offer"
        ? "lead"
        : "ticket";

  // Row 3a: repeat back the unverified values saved this turn. The lead recap
  // lists every value, so nothing is echoed when a lead was just created.
  const recapShown = turn.actions.some((a) => a.type === "CREATE_LEAD");
  const echo = recapShown ? [] : turn.said.details.unverified.map((u) => ({ field: u.field, value: u.value }));
  if (echo.length > 0) turn.rules.push("3a");

  return {
    rules: turn.rules,
    actions: turn.actions,
    contact: turn.contact,
    nudge: turn.nudge,
    conversation: { activeFlow, pendingQuestion: question, focus: turn.focus, refusals: turn.refusals },
    echo,
  };
}
