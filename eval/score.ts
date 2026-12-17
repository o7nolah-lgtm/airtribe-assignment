// Scoring for the extraction eval. Pure: no network, no files.
//
// A turn is right only if every part is right: intents, each of the five
// details (as saved, after code validation), issues, wrong and refused
// details, and program change. A failed call counts as wrong everywhere.

import type { Intent, Understanding } from "../src/lib/decide/types";
import type { LeadField } from "../src/lib/validation/types";
import { INTENTS } from "../src/lib/llm/extraction-prompt";
import type { EvalCase, Expect, IssueExpect, Lang } from "./cases";

export type Understood = Extract<Understanding, { ok: true }>;

export const FIELDS: LeadField[] = ["name", "email", "experience", "jobRole", "program"];
const ACCEPTED_KEY = { name: "name", email: "email", experience: "yearsExperience", jobRole: "jobRole", program: "programId" } as const;

export type Check = {
  part: string; //  "intents", "field:email", "issues", "refused_fields"...
  ok: boolean;
  expected: string;
  got: string;
  kind?: "missed" | "wrong" | "invented"; // for fields
};

export type TurnResult = {
  model: string;
  variant: string; //   "off", or "jev" for the verifier run
  caseId: string;
  turn: number; //      0-based
  lang: Lang;
  holdout: boolean;
  tags: string[];
  user: string;
  ok: boolean;
  error: { kind: string; message: string } | null;
  latencyMs: number | null;
  cost: number | null;
  language: string | null; // what the model said
  intents: { must: Intent[]; may: Intent[]; got: Intent[] } | null;
  checks: Check[];
  understanding: Understood | null;
};

export type Outcome =
  | { ok: true; understanding: Understood; language: string }
  | { ok: false; error: { kind: string; message: string } };

// ─── One turn ─────────────────────────────────────────────────────────────────

export function scoreTurn(expect: Expect, outcome: Outcome, ctx: { user: string; tickets: { id: string; publicId: string }[] }): Pick<TurnResult, "ok" | "checks" | "intents"> {
  if (!outcome.ok) {
    return { ok: false, intents: null, checks: [{ part: "call", ok: false, expected: "an answer", got: outcome.error.kind }] };
  }
  const u = outcome.understanding;
  const checks: Check[] = [];

  const must = expect.intents;
  // An extra greeting is never a mistake: "hey, I have an issue" is both.
  const may: Intent[] = [...(expect.mayIntents ?? []), "greeting"];
  const oneOf = expect.oneOfIntents ?? [];
  const intents = setCheck("intents", must, [...may, ...oneOf], u.intents);
  if (oneOf.length > 0) {
    intents.ok = intents.ok && oneOf.some((i) => u.intents.includes(i));
    intents.expected = [must.join(", "), `one of: ${oneOf.join(", ")}`, may.length ? `may: ${may.join(", ")}` : ""].filter(Boolean).join("; ");
  }
  checks.push(intents);

  for (const field of FIELDS) {
    const c = fieldCheck(field, expect, u, ctx.user);
    if (c) checks.push(c);
  }

  checks.push(issuesCheck(expect, u, ctx.tickets));
  checks.push(setCheck("wrong_fields", expect.wrongFields ?? [], expect.mayWrongFields ?? [], u.wrongFields));
  checks.push(setCheck("refused_fields", expect.refusedFields ?? [], expect.mayRefusedFields ?? [], u.refusedFields));
  const pc = expect.programChange ?? null;
  checks.push({ part: "program_change", ok: u.programChange === pc, expected: String(pc), got: String(u.programChange) });

  return { ok: checks.every((c) => c.ok), checks, intents: { must, may: [...may, ...oneOf], got: u.intents } };
}

// must ⊆ got ⊆ must ∪ may
function setCheck<T extends string>(part: string, must: T[], may: T[], got: T[]): Check {
  const allowed = new Set([...must, ...may]);
  const ok = must.every((m) => got.includes(m)) && got.every((g) => allowed.has(g));
  const expected = must.join(", ") + (may.length ? ` (may: ${may.join(", ")})` : "");
  return { part, ok, expected: expected || "none", got: got.join(", ") || "none" };
}

const norm = (s: string) => s.normalize("NFC").replace(/\s+/g, " ").trim().toLowerCase();
const SENIORITY = /\b(senior|sr\.?|lead|head|principal|chief|manager)\b/i;

function fieldCheck(field: LeadField, expect: Expect, u: Understood, user: string): Check | null {
  const want = expect.fields?.[field] ?? null;
  if (want === "any") return null;
  const got = u.details.accepted[ACCEPTED_KEY[field]];
  const rejected = u.details.rejected.find((r) => r.field === field);
  const gotText = got === undefined ? (rejected ? `rejected: ${rejected.reason} (${show(rejected.value)})` : "none") : show(got);
  const part = `field:${field}`;

  if (want === null) {
    return { part, ok: got === undefined, expected: "none", got: gotText, kind: got === undefined ? undefined : "invented" };
  }
  if (got === undefined) return { part, ok: false, expected: show(want), got: gotText, kind: "missed" };

  let ok: boolean;
  if (field === "name") ok = (Array.isArray(want) ? want : [want as string]).some((w) => norm(w) === norm(String(got)));
  else if (field === "experience") ok = typeof got === "number" && Math.abs(got - (want as number)) < 0.051;
  else if (field === "jobRole") {
    const role = String(got);
    ok = (want as RegExp).test(role) && !(SENIORITY.test(role) && !SENIORITY.test(user));
  } else ok = norm(String(got)) === norm(String(want));
  return { part, ok, expected: show(want), got: gotText, kind: ok ? undefined : "wrong" };
}

function show(v: unknown): string {
  if (v instanceof RegExp) return `/${v.source}/`;
  if (Array.isArray(v)) return v.map(show).join(" or ");
  if (typeof v === "string") return JSON.stringify(v);
  return JSON.stringify(v) ?? String(v);
}

function issuesCheck(expect: Expect, u: Understood, tickets: { id: string; publicId: string }[]): Check {
  const want = expect.issues ?? [];
  const got = u.issues;
  const gotText = got.length
    ? got.map((i) => `${i.category}${i.vague ? " vague" : ""}${i.claimsPaid ? " paid" : ""} ${matchText(i.match, tickets)}`).join("; ")
    : "none";
  const expectedText = want.length
    ? want.map((w) => [w.category ? [w.category].flat().join("|") : "any", w.vague ? "vague" : "", w.claimsPaid ? "paid" : "", w.match ?? ""].filter(Boolean).join(" ")).join("; ") + (expect.issuesOptional ? " (or none)" : "")
    : "none";
  const ok = (expect.issuesOptional && got.length === 0) || (got.length === want.length && someOrder(want, got, tickets));
  return { part: "issues", ok, expected: expectedText, got: gotText };
}

function matchText(m: Understood["issues"][number]["match"], tickets: { id: string; publicId: string }[]): string {
  if (m.kind !== "same_as") return m.kind;
  return `same_as:${tickets.find((t) => t.id === m.ticketId)?.publicId ?? m.ticketId}`;
}

function issueOk(w: IssueExpect, i: Understood["issues"][number], tickets: { id: string; publicId: string }[]): boolean {
  if (w.category !== undefined && ![w.category].flat().includes(i.category)) return false;
  if (w.vague !== undefined && w.vague !== i.vague) return false;
  if (w.claimsPaid !== undefined && w.claimsPaid !== i.claimsPaid) return false;
  if (w.match !== undefined && w.match !== matchText(i.match, tickets)) return false;
  return true;
}

// At most two issues, so trying both orders is enough.
function someOrder(want: IssueExpect[], got: Understood["issues"], tickets: { id: string; publicId: string }[]): boolean {
  const inOrder = want.every((w, k) => issueOk(w, got[k]!, tickets));
  if (inOrder || want.length < 2) return inOrder;
  return issueOk(want[0]!, got[1]!, tickets) && issueOk(want[1]!, got[0]!, tickets);
}

// The language the model reports, against the case's. Romanised Tamil may
// fairly be called Tanglish.
export function languageOk(lang: Lang, got: string | null): boolean {
  if (!got) return false;
  const g = got.toLowerCase();
  if (lang === "Tamil") return g.includes("tamil") || g.includes("tanglish");
  return g.includes(lang.toLowerCase());
}

// ─── Summaries ────────────────────────────────────────────────────────────────

export function percentile(values: number[], p: number): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.ceil((p / 100) * sorted.length) - 1;
  return sorted[Math.min(sorted.length - 1, Math.max(0, rank))]!;
}

type Tally = { right: number; total: number };
const pct = (t: Tally) => (t.total === 0 ? "-" : `${Math.round((100 * t.right) / t.total)}% (${t.right}/${t.total})`);
const add = (map: Map<string, Tally>, key: string, right: boolean) => {
  const t = map.get(key) ?? { right: 0, total: 0 };
  t.total += 1;
  if (right) t.right += 1;
  map.set(key, t);
};

export type Summary = {
  label: string;
  turns: Tally;
  tuning: Tally;
  holdout: Tally;
  byLanguage: Map<string, { turns: Tally; intents: Tally; fields: Tally }>;
  byIntent: Map<string, { found: Tally; extra: number }>; // found: recall where expected; extra: said when not allowed
  byField: Map<string, { filled: Tally; empty: Tally; missed: number; wrong: number; invented: number }>;
  parts: Map<string, Tally>;
  languageDetected: Tally;
  latency: { p50: number | null; p90: number | null; max: number | null };
  cost: number;
  costUnknown: number; // calls with no reported cost
  failures: Map<string, number>;
};

export function summarize(label: string, results: TurnResult[]): Summary {
  const s: Summary = {
    label, turns: { right: 0, total: 0 }, tuning: { right: 0, total: 0 }, holdout: { right: 0, total: 0 },
    byLanguage: new Map(), byIntent: new Map(), byField: new Map(), parts: new Map(),
    languageDetected: { right: 0, total: 0 }, latency: { p50: null, p90: null, max: null },
    cost: 0, costUnknown: 0, failures: new Map(),
  };
  for (const intent of INTENTS) s.byIntent.set(intent, { found: { right: 0, total: 0 }, extra: 0 });
  for (const f of FIELDS) s.byField.set(f, { filled: { right: 0, total: 0 }, empty: { right: 0, total: 0 }, missed: 0, wrong: 0, invented: 0 });

  for (const r of results) {
    bump(s.turns, r.ok);
    bump(r.holdout ? s.holdout : s.tuning, r.ok);
    const lang = s.byLanguage.get(r.lang) ?? { turns: { right: 0, total: 0 }, intents: { right: 0, total: 0 }, fields: { right: 0, total: 0 } };
    s.byLanguage.set(r.lang, lang);
    bump(lang.turns, r.ok);
    bump(s.languageDetected, languageOk(r.lang, r.language));
    if (r.cost === null) s.costUnknown += 1;
    else s.cost += r.cost;
    if (r.error) s.failures.set(r.error.kind, (s.failures.get(r.error.kind) ?? 0) + 1);

    for (const c of r.checks) add(s.parts, c.part.startsWith("field:") ? "fields (each)" : c.part, c.ok);

    if (!r.intents) {
      // A failed call misses every expected intent and every field.
      bump(lang.intents, false);
      bump(lang.fields, false);
      continue;
    }
    bump(lang.intents, r.checks.find((c) => c.part === "intents")!.ok);
    const fieldChecks = r.checks.filter((c) => c.part.startsWith("field:"));
    bump(lang.fields, fieldChecks.every((c) => c.ok));

    for (const intent of r.intents.must) bump(s.byIntent.get(intent)!.found, r.intents.got.includes(intent));
    for (const intent of r.intents.got) {
      if (!r.intents.must.includes(intent) && !r.intents.may.includes(intent)) s.byIntent.get(intent)!.extra += 1;
    }
    for (const c of fieldChecks) {
      const f = s.byField.get(c.part.slice("field:".length))!;
      bump(c.expected === "none" ? f.empty : f.filled, c.ok);
      if (c.kind) f[c.kind] += 1;
    }
  }

  const latencies = results.map((r) => r.latencyMs).filter((x): x is number => x !== null);
  s.latency = { p50: percentile(latencies, 50), p90: percentile(latencies, 90), max: latencies.length ? Math.max(...latencies) : null };
  return s;
}

function bump(t: Tally, right: boolean) {
  t.total += 1;
  if (right) t.right += 1;
}

// ─── The report ───────────────────────────────────────────────────────────────

const money = (x: number) => `$${x.toFixed(4)}`;
const ms = (x: number | null) => (x === null ? "-" : `${(x / 1000).toFixed(1)} s`);

export function formatReport(summaries: Summary[], mistakes: TurnResult[], notes: string[]): string {
  const out: string[] = [];
  const table = (head: string[], rows: string[][]) => {
    out.push(`| ${head.join(" | ")} |`, `|${head.map(() => "---").join("|")}|`);
    for (const r of rows) out.push(`| ${r.join(" | ")} |`);
    out.push("");
  };

  out.push("## Overall (a turn is right only if every part is right)", "");
  table(["run", "all turns", "tuning", "holdout", "p50", "p90", "slowest", "cost", "failed calls"], summaries.map((s) => [
    s.label, pct(s.turns), pct(s.tuning), pct(s.holdout), ms(s.latency.p50), ms(s.latency.p90), ms(s.latency.max),
    money(s.cost) + (s.costUnknown ? ` (+${s.costUnknown} unpriced)` : ""),
    s.failures.size ? [...s.failures].map(([k, n]) => `${n} ${k}`).join(", ") : "0",
  ]));

  out.push("## By part", "");
  const parts = [...new Set(summaries.flatMap((s) => [...s.parts.keys()]))];
  table(["part", ...summaries.map((s) => s.label)], parts.map((p) => [p, ...summaries.map((s) => pct(s.parts.get(p) ?? { right: 0, total: 0 }))]));

  out.push("## By intent (found when expected; extra = said when it shouldn't be)", "");
  table(["intent", ...summaries.map((s) => s.label)], INTENTS.map((i) => [i, ...summaries.map((s) => {
    const t = s.byIntent.get(i)!;
    return `${pct(t.found)}${t.extra ? `, ${t.extra} extra` : ""}`;
  })]));

  out.push("## By field (filled: a value was expected; empty: none was)", "");
  table(["field", ...summaries.flatMap((s) => [`${s.label} filled`, `${s.label} empty`])], FIELDS.map((f) => [f, ...summaries.flatMap((s) => {
    const t = s.byField.get(f)!;
    return [pct(t.filled), pct(t.empty)];
  })]));

  out.push("## By language (turns / intents / all fields)", "");
  const langs = [...new Set(summaries.flatMap((s) => [...s.byLanguage.keys()]))];
  table(["language", ...summaries.map((s) => s.label)], langs.map((l) => [l, ...summaries.map((s) => {
    const t = s.byLanguage.get(l);
    return t ? `${pct(t.turns)} / ${pct(t.intents)} / ${pct(t.fields)}` : "-";
  })]));
  table(["language named correctly", ...summaries.map((s) => s.label)], [["", ...summaries.map((s) => pct(s.languageDetected))]]);

  out.push(`## Every mistake (${mistakes.length})`, "");
  for (const m of mistakes) {
    const bad = m.checks.filter((c) => !c.ok).map((c) => `${c.part}: expected ${c.expected}, got ${c.got}`);
    out.push(`- **${m.variant === "off" ? m.model : `${m.model} + ${m.variant}`}** · ${m.caseId}#${m.turn + 1} · ${m.lang}${m.holdout ? " · holdout" : ""}`,
      `  > ${m.user}`, ...bad.map((b) => `  - ${b}`));
  }
  if (notes.length) out.push("", "## Notes", "", ...notes.map((n) => `- ${n}`));
  return out.join("\n");
}

// ─── Budget ───────────────────────────────────────────────────────────────────

// Spending is counted from what OpenRouter reports; a call that reports no
// cost counts at its worst case. A call is allowed only if the worst case
// still fits.
export class Budget {
  spent = 0;
  constructor(readonly limit: number) {}
  canSpend(worstCase: number): boolean {
    return this.spent + worstCase <= this.limit;
  }
  record(actual: number | null, worstCase: number) {
    this.spent += actual ?? worstCase;
  }
}

export type CaseSet = "all" | "tuning" | "holdout";
export const inSet = (c: EvalCase, set: CaseSet) => set === "all" || (set === "holdout") === Boolean(c.holdout);
