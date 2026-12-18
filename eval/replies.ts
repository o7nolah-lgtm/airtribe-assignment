// Reply scores for the eval (pure). Each turn's extraction goes through the
// real decide() and the real draft, then the real reply writer (in run.ts).
// Scored apart from extraction: a wrong extraction still makes a reply, and
// what we measure here is whether the reworded reply passes the checks.
//
// The eval has no database, so each turn's state comes from the case:
// - details we have: the turn's `known` (as for extraction);
// - enrolled: support cases (ticket, vague, refund, course, or open
//   tickets) are enrolled in one program the case never names; everyone
//   else is not enrolled. The cases don't say, so this is a stand-in;
// - no leads, no refusals; the flow follows the bot's last question;
// - a new ticket gets a made-up id (TKT-9001, …).

import { decide } from "../src/lib/decide/decide";
import type { ContactState, ConversationState, Understanding } from "../src/lib/decide/types";
import { PROGRAMS as SEED_PROGRAMS } from "../src/db/seed-data";
import type { ExtractionInput } from "../src/lib/llm/extraction-prompt";
import type { ReplyLog } from "../src/lib/llm/reply";

// reply-v4 and later write replies from a brief, not by rewording the draft, so there
// is no "not much longer than the draft" check any more. The ratio columns
// stay as a reference: how long replies run against the template.
const MAX_LENGTH_RATIO = 1.6;
const LENGTH_SLACK = 40;
import { draftReply, fillSlots, type ProgramInfo, type ReplyInput } from "../src/lib/llm/templates";
import { EVAL_PROGRAMS, type EvalCase, type Lang } from "./cases";

export const EVAL_PROGRAM_INFO: ProgramInfo[] = EVAL_PROGRAMS.map((p) => ({
  ...p,
  description: SEED_PROGRAMS.find((s) => s.slug === p.slug)?.description ?? p.name,
}));

const SUPPORT_TAGS = new Set(["ticket", "vague", "refund", "course"]);
const CONVERSATION_ID = "eval";

export function enrolledIn(c: EvalCase): string | null {
  if (!c.tickets?.length && !c.tags.some((t) => SUPPORT_TAGS.has(t))) return null;
  const named = new Set(c.turns.map((t) => t.expect.fields?.program).filter((p) => typeof p === "string"));
  return EVAL_PROGRAMS.find((p) => !named.has(p.id))?.id ?? null;
}

// decide() on the state the case describes, and the reply input for it.
export function replyInputFor(c: EvalCase, input: ExtractionInput, understanding: Understanding): ReplyInput {
  const enrolled = enrolledIn(c);
  const q = input.pendingQuestion;
  const contact: ContactState = {
    id: "eval-contact",
    phone: "+919800000001",
    name: input.known.name,
    email: input.known.email,
    yearsExperience: input.known.yearsExperience,
    jobRole: input.known.jobRole,
    interestedProgramId: input.known.programId,
    notInterested: false,
    enrollments: enrolled ? [{ programId: enrolled, cohort: null }] : [],
    leads: [],
    openTickets: c.tickets ?? [],
    pendingNudge: q?.kind === "nudge" ? { id: "eval-nudge", conversationId: CONVERSATION_ID } : null,
  };
  const conversation: ConversationState = {
    id: CONVERSATION_ID,
    activeFlow: !q ? "none" : q.kind === "fields" || q.kind === "confirm" ? "lead" : q.kind === "nudge" ? "none" : "ticket",
    pendingQuestion: q,
    focusLeadId: null,
    refusals: {},
  };
  const decision = decide({ contact, conversation, programs: EVAL_PROGRAM_INFO, understanding });
  const created = decision.actions.filter((a) => a.type === "CREATE_TICKET");
  return {
    decision,
    programs: EVAL_PROGRAM_INFO,
    leads: [],
    tickets: (c.tickets ?? []).map((t) => ({ id: t.id, publicId: t.publicId, summary: t.summary })),
    createdTicketIds: created.map((_, i) => `TKT-${9001 + i}`),
    previousQuestion: q,
    recent: input.recentChat,
    about: { jobRole: input.known.jobRole, yearsExperience: input.known.yearsExperience, programId: input.known.programId, enrolledIn: enrolled ? [enrolled] : [] },
  };
}

// ─── One reply ────────────────────────────────────────────────────────────────

export type ReplyRecord = {
  model: string;
  caseId: string;
  turn: number;
  lang: Lang;
  holdout: boolean;
  user: string;
  language: string; //           what the writer was told
  actions: string[];
  draft: string; //              with {{slots}}, as the writer saw it
  template: string; //           the draft, filled: the fallback
  proposed: string | null; //    what the writer returned, slots unfilled; null if the call failed
  sent: string; //               what the user would get
  // check: the writer answered but its reply failed a check. call: the call
  // itself failed (timeout, bad output, …). null: the reworded reply was used.
  fellBack: "check" | "call" | null;
  reason: string | null;
  draftChars: number;
  proposedChars: number | null;
  limitChars: number; //         the length check's limit for this draft
  latencyMs: number | null;
  cost: number | null;
  tokensOut: number | null;
  // Wall time of the extraction and the reply call, and of the whole turn
  // (their sum): how long the user waits. Null when not measured.
  extractionMs: number | null;
  replyMs: number | null;
  turnMs: number | null;
};

export function replyRecord(
  base: Pick<ReplyRecord, "model" | "caseId" | "turn" | "lang" | "holdout" | "user" | "language">,
  input: ReplyInput,
  result: { text: string; log: ReplyLog },
  times: { extractionMs: number; replyMs: number } | null = null,
): ReplyRecord {
  const draft = draftReply(input);
  const proposed = proposedReply(result.log.raw);
  const fellBack = result.log.fallback === null ? null : proposed === null ? "call" : "check";
  const draftChars = draft.text.trim().length;
  return {
    ...base,
    actions: input.decision.actions.map((a) => a.type),
    draft: draft.text,
    template: fillSlots(draft.text, draft.slots),
    proposed,
    sent: result.text,
    fellBack,
    reason: result.log.fallback,
    draftChars,
    proposedChars: proposed === null ? null : proposed.trim().length,
    limitChars: Math.floor(draftChars * MAX_LENGTH_RATIO + LENGTH_SLACK),
    latencyMs: result.log.latencyMs,
    cost: result.log.cost,
    tokensOut: result.log.tokensOut,
    extractionMs: times?.extractionMs ?? null,
    replyMs: times?.replyMs ?? null,
    turnMs: times ? times.extractionMs + times.replyMs : null,
  };
}

// The writer's reply from its raw JSON, or null if there is none.
export function proposedReply(raw: string | null): string | null {
  if (!raw) return null;
  try {
    const v = JSON.parse(raw) as { reply?: unknown };
    return typeof v.reply === "string" ? v.reply : null;
  } catch {
    return null;
  }
}

// ─── Summary and report ───────────────────────────────────────────────────────

// "placeholder {{ticket_1}} appears 0 times" and "… {{echo}} …" are one reason.
export const reasonGroup = (reason: string) => reason.replace(/\{\{[a-z0-9_]+\}\}/g, "{{…}}");

// The ratio a reply needs to pass the length check: (chars − slack) / draft.
export const neededRatio = (r: ReplyRecord) => (r.proposedChars === null || r.draftChars === 0 ? null : (r.proposedChars - LENGTH_SLACK) / r.draftChars);
const lengthRatio = (r: ReplyRecord) => (r.proposedChars === null || r.draftChars === 0 ? null : r.proposedChars / r.draftChars);

export type ReplyLangSummary = {
  replies: number;
  check: number; //  fell back: a check failed
  call: number; //   fell back: the call failed
  reasons: Map<string, number>;
  ratio: { p50: number | null; p90: number | null; max: number | null }; // reply / draft, every reply the writer returned
  maxNeeded: number | null; // the smallest ratio that lets every reply here pass the length check
};

export function summarizeReplies(records: ReplyRecord[]): Map<string, Map<string, ReplyLangSummary>> {
  const out = new Map<string, Map<string, ReplyLangSummary>>();
  for (const r of records) {
    const byLang = out.get(r.model) ?? new Map<string, ReplyLangSummary>();
    out.set(r.model, byLang);
    const s = byLang.get(r.lang) ?? { replies: 0, check: 0, call: 0, reasons: new Map(), ratio: { p50: null, p90: null, max: null }, maxNeeded: null };
    byLang.set(r.lang, s);
    s.replies += 1;
    if (r.fellBack) s[r.fellBack] += 1;
    if (r.reason) s.reasons.set(reasonGroup(r.reason), (s.reasons.get(reasonGroup(r.reason)) ?? 0) + 1);
  }
  for (const [model, byLang] of out) {
    for (const [lang, s] of byLang) {
      const mine = records.filter((r) => r.model === model && r.lang === lang);
      const ratios = mine.map(lengthRatio).filter((x): x is number => x !== null).sort((a, b) => a - b);
      s.ratio = { p50: pick(ratios, 50), p90: pick(ratios, 90), max: ratios.at(-1) ?? null };
      const needed = mine.map(neededRatio).filter((x): x is number => x !== null);
      s.maxNeeded = needed.length ? Math.max(...needed) : null;
    }
  }
  return out;
}

const pick = (sorted: number[], p: number) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1)]! : null);
const x2 = (n: number | null) => (n === null ? "-" : `${n.toFixed(2)}×`);
const LANG_ORDER: Lang[] = ["English", "Hinglish", "Hindi", "Tamil", "Marathi"];

export function formatReplyReport(records: ReplyRecord[]): string {
  const out: string[] = [];
  const table = (head: string[], rows: string[][]) => {
    out.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`);
    for (const r of rows) out.push(`| ${r.join(" | ")} |`);
    out.push("");
  };
  const summary = summarizeReplies(records);
  out.push(
    "## Replies (scored apart from extraction)",
    "",
    `Every turn's extraction goes through decide(), the draft and the reply writer. "Check" means the writer answered but the reply failed a check, so the template was sent. "Call" means the call itself failed. Length columns are for reference only (no longer a check): reply vs template, with the old limit of draft × ${MAX_LENGTH_RATIO} + ${LENGTH_SLACK} characters. "Needed" is the smallest ratio that would let every reply in that row fit under it.`,
    "",
  );
  for (const [model, byLang] of summary) {
    out.push(`### ${model}`, "");
    const langs = LANG_ORDER.filter((l) => byLang.has(l));
    table(["language", "replies", "fell back: check", "fell back: call", "reply/draft p50", "p90", "max", "needed"], langs.map((l) => {
      const s = byLang.get(l)!;
      const share = (n: number) => `${n} (${s.replies ? Math.round((100 * n) / s.replies) : 0}%)`;
      return [l, String(s.replies), share(s.check), share(s.call), x2(s.ratio.p50), x2(s.ratio.p90), x2(s.ratio.max), x2(s.maxNeeded)];
    }));
    const reasons = [...new Set(langs.flatMap((l) => [...byLang.get(l)!.reasons.keys()]))].sort();
    if (reasons.length) table(["reason", ...langs], reasons.map((why) => [why, ...langs.map((l) => String(byLang.get(l)!.reasons.get(why) ?? 0))]));
  }

  const failed = records.filter((r) => r.fellBack === "check");
  out.push(`## Every failed reply check (${failed.length})`, "");
  for (const r of failed) {
    out.push(
      `- **${r.model}** · ${r.caseId}#${r.turn + 1} · ${r.lang} · ${r.reason} · reply ${r.proposedChars} chars, draft ${r.draftChars} (${x2(lengthRatio(r))}, limit ${r.limitChars})`,
      `  > user: ${oneLine(r.user)}`,
      `  > draft: ${oneLine(r.draft)}`,
      `  > reply: ${oneLine(r.proposed ?? "")}`,
    );
  }
  const calls = records.filter((r) => r.fellBack === "call");
  if (calls.length) {
    out.push("", `## Reply calls that failed (${calls.length})`, "");
    for (const r of calls) out.push(`- **${r.model}** · ${r.caseId}#${r.turn + 1} · ${r.lang} · ${r.reason}`);
  }
  return out.join("\n");
}

// How long a user waits for a whole turn: extraction plus reply, per model.
// Pacing waits and 429 retries aren't counted (the app has neither).
export function formatTurnTimes(records: ReplyRecord[], models: string[]): string {
  const sec = (ms: number | null) => (ms === null ? "-" : `${(ms / 1000).toFixed(1)} s`);
  const stats = (xs: (number | null)[]) => {
    const s = xs.filter((x): x is number => x !== null).sort((a, b) => a - b);
    return { p50: pick(s, 50), p90: pick(s, 90), max: s.at(-1) ?? null };
  };
  const out = [
    "## Full turn: extraction + reply (wall time)",
    "",
    "| model | turns | extraction p50 / p90 | reply p50 / p90 | **full turn p50** | p90 | slowest |",
    "|---|---|---|---|---|---|---|",
  ];
  for (const m of models) {
    const mine = records.filter((r) => r.model === m && r.turnMs !== null);
    if (!mine.length) continue;
    const e = stats(mine.map((r) => r.extractionMs));
    const r = stats(mine.map((x) => x.replyMs));
    const t = stats(mine.map((x) => x.turnMs));
    out.push(`| ${m} | ${mine.length} | ${sec(e.p50)} / ${sec(e.p90)} | ${sec(r.p50)} / ${sec(r.p90)} | **${sec(t.p50)}** | ${sec(t.p90)} | ${sec(t.max)} |`);
  }
  out.push("", "Reply output tokens per language (max; the cap is the reply call's maxTokens):", "");
  out.push("| model | " + LANG_ORDER.join(" | ") + " |", "|---|" + LANG_ORDER.map(() => "---").join("|") + "|");
  for (const m of models) {
    const mine = records.filter((r) => r.model === m);
    if (!mine.length) continue;
    out.push(`| ${m} | ${LANG_ORDER.map((l) => {
      const toks = mine.filter((r) => r.lang === l && r.tokensOut !== null).map((r) => r.tokensOut!);
      return toks.length ? String(Math.max(...toks)) : "-";
    }).join(" | ")} |`);
  }
  return out.join("\n");
}

// Every reply, for reading.
export function formatReplies(records: ReplyRecord[]): string {
  const out = ["# Every reply", "", "Grouped by model, then case. `sent` is what the user would get.", ""];
  for (const r of records) {
    const status = r.fellBack === null ? "reworded" : `template (${r.fellBack}: ${r.reason})`;
    out.push(
      `## ${r.model} · ${r.caseId}#${r.turn + 1} · ${r.lang}${r.holdout ? " · holdout" : ""}`,
      "",
      `- **status:** ${status}`,
      `- **actions:** ${r.actions.join(", ") || "none"}`,
      `- **length:** draft ${r.draftChars}, reply ${r.proposedChars ?? "-"} (limit ${r.limitChars})`,
      "",
      "**user**", "", quote(r.user), "",
      "**draft**", "", quote(r.draft), "",
      ...(r.proposed !== null && r.fellBack === "check" ? ["**writer's reply (refused)**", "", quote(r.proposed), ""] : []),
      "**sent**", "", quote(r.sent), "",
    );
  }
  return out.join("\n");
}

const oneLine = (s: string) => s.replace(/\s*\n\s*/g, " ⏎ ");
const quote = (s: string) => s.split("\n").map((l) => `> ${l}`).join("\n");
