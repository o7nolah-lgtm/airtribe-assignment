// The eval: runs every case against the chosen models and writes a report.
// Each turn is one extraction call and one reply call, scored apart.
// Real calls, real money: guarded by a budget (default $1).
//
// Nothing is called unless --run is given: without it the script prints the
// plan and the worst-case cost, and stops (no key needed).
//
//   npm run eval                              the plan only
//   npm run eval -- --run                     all models, Jev on and off for the default
//   npm run eval -- --run --models=default    one model (default, backup, free or an id)
//   npm run eval -- --run --set=holdout       only the holdout cases (tuning, holdout, all)
//   npm run eval -- --run --budget=0.5 --no-jev --no-replies --only=hi-teen
//
// The key comes from OPENROUTER_API_KEY in .env.local. It is never printed:
// everything this script writes goes through redact().

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { CALLS, MODELS, PROMPT_VERSIONS, verifierConfig } from "../src/lib/llm/config";
import { userMessage } from "../src/lib/llm/errors";
import { EXTRACTION_SYSTEM_PROMPT, buildExtractionUserMessage } from "../src/lib/llm/extraction-prompt";
import { OpenRouterExtractor, type ExtractRequest } from "../src/lib/llm/extractor";
import { checkKey } from "../src/lib/llm/openrouter";
import { redact } from "../src/lib/llm/redact";
import { REPLY_SYSTEM_PROMPT, writeReply } from "../src/lib/llm/reply";
import { draftReply } from "../src/lib/llm/templates";
import { applyVerifier, JevVerifier, type ValueVerifier, type VerifierReport } from "../src/lib/llm/verifier";
import { CASES, type EvalCase } from "./cases";
import { formatReplies, formatReplyReport, replyInputFor, replyRecord, type ReplyRecord } from "./replies";
import { Budget, formatReport, inSet, percentile, scoreTurn, summarize, type CaseSet, type TurnResult } from "./score";
import { turnInputs } from "./turns";

// Jev's price isn't listed; assume this per call and check /key usage too.
const JEV_WORST_CASE = 0.002;
// The draft isn't known before the extraction runs. Planned at this size;
// each reply call is checked again with its real draft.
const PLANNED_DRAFT_BYTES = 2_000;
// Worst cases count UTF-8 bytes as tokens: a token is at least one byte, so
// this holds for Tamil and Devanagari too (one per character didn't).
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

// ─── Setup ────────────────────────────────────────────────────────────────────

if (existsSync(".env.local")) process.loadEnvFile(".env.local");
const KEY = process.env.OPENROUTER_API_KEY ?? "";
const print = (s: string) => console.log(redact(s, KEY));

const args = new Map(process.argv.slice(2).map((a) => {
  const [k, v] = a.replace(/^--/, "").split("=");
  return [k!, v ?? "true"] as const;
}));
const BUDGET = Number(args.get("budget") ?? 1);
const SET = (args.get("set") ?? "all") as CaseSet;
const WITH_JEV = !args.has("no-jev");
const ONLY = args.get("only");
const PLAN_ONLY = !args.has("run");
const WITH_REPLIES = !args.has("no-replies");
const MODEL_IDS = (args.get("models") ?? "default,backup,free").split(",").map((m) => MODELS.find((x) => x.tier === m || x.id === m)?.id ?? m);

type Price = { prompt: number; completion: number };
type Job = { c: EvalCase; turn: number; request: ExtractRequest };

async function main() {
  if (!KEY && !PLAN_ONLY) {
    print("OPENROUTER_API_KEY is not set in .env.local. Nothing was run.");
    process.exit(1);
  }
  const cases = CASES.filter((c) => inSet(c, SET) && (!ONLY || c.id === ONLY));
  const prices = await loadPrices(MODEL_IDS);

  const jobs = (model: string): Job[] => cases.flatMap((c) => turnInputs(c).map((input, turn) => ({
    c, turn,
    request: { ...input, key: KEY, model, messageText: c.turns[turn]!.user, allOpenTickets: c.tickets ?? [] },
  })));
  const worstCase = (j: Job) => {
    const p = prices.get(j.request.model)!;
    const promptBytes = bytes(EXTRACTION_SYSTEM_PROMPT) + bytes(buildExtractionUserMessage(j.request));
    return promptBytes * p.prompt + CALLS.extraction.maxTokens * p.completion;
  };
  // The reply call: system prompt, language, user message and draft, plus tags.
  const replyWorstCase = (model: string, user: string, draftBytes: number) => {
    const p = prices.get(model)!;
    return (bytes(REPLY_SYSTEM_PROMPT) + bytes(user) + draftBytes + 200) * p.prompt + CALLS.reply.maxTokens * p.completion;
  };
  const plannedFor = (m: string) => ({
    extraction: jobs(m).reduce((s, j) => s + worstCase(j), 0),
    replies: WITH_REPLIES ? jobs(m).reduce((s, j) => s + replyWorstCase(m, j.request.messageText, PLANNED_DRAFT_BYTES), 0) : 0,
  });

  const turnCount = jobs(MODEL_IDS[0]!).length;
  const perModel = MODEL_IDS.map((m) => ({ m, ...plannedFor(m) }));
  const plannedJev = WITH_JEV ? turnCount * JEV_WORST_CASE : 0;
  const plannedWorst = perModel.reduce((s, x) => s + x.extraction + x.replies, 0) + plannedJev;
  print(`${cases.length} cases, ${turnCount} turns, models: ${MODEL_IDS.join(", ")}${WITH_JEV ? ", Jev on the default" : ""}${WITH_REPLIES ? ", replies on" : ""}.`);
  print(`Worst case for the whole run: $${plannedWorst.toFixed(3)} (budget $${BUDGET}).`);
  for (const x of perModel) print(`  ${x.m}: extraction $${x.extraction.toFixed(3)}, replies $${x.replies.toFixed(3)}`);
  if (WITH_JEV) print(`  Jev: $${plannedJev.toFixed(3)}`);
  if (plannedWorst > BUDGET) {
    print("That could go over the budget. Nothing was run.");
    process.exit(1);
  }
  if (PLAN_ONLY) {
    print("Plan only: nothing was called. Add --run to run it.");
    return;
  }

  const keyStart = await checkKey(KEY);
  print(`Key OK. Credit left: ${keyStart.limitRemaining === null ? "no limit set" : `$${keyStart.limitRemaining.toFixed(2)}`}.`);

  const budget = new Budget(BUDGET);
  const keyUsage = async () => {
    const now = await checkKey(KEY);
    if (now.usage !== null && keyStart.usage !== null) budget.spent = Math.max(budget.spent, now.usage - keyStart.usage);
  };

  const results: TurnResult[] = [];
  const records: unknown[] = [];
  const replies: ReplyRecord[] = [];
  let repliesSkipped = 0;
  const verifierReports: { job: Job; report: VerifierReport; cost: number | null }[] = [];
  let stopped: string | null = null;

  for (const model of MODEL_IDS) {
    if (stopped) break;
    const isDefault = model === MODELS[0].id;
    const free = prices.get(model)!.prompt === 0;
    print(`\n${model}${isDefault && WITH_JEV ? " (Jev recorded)" : ""}`);
    let line = "";
    await pool(jobs(model), free ? 1 : 4, async (job, i) => {
      if (stopped) return;
      const worst = worstCase(job);
      if (!budget.canSpend(worst)) {
        stopped = `budget: $${budget.spent.toFixed(4)} spent, next call could cost $${worst.toFixed(4)}`;
        return;
      }
      const recorder = isDefault && WITH_JEV ? new RecordingVerifier(budget) : null;
      const extractor = new OpenRouterExtractor(recorder ?? undefined);
      const started = performance.now();
      const outcome = await extractor.extract(job.request);
      const wallMs = Math.round(performance.now() - started);
      budget.record(outcome.log.cost, worst);

      if (outcome.kind === "key_error") {
        stopped = `key error on ${model}: ${userMessage(outcome.error.kind).title}`;
        return;
      }
      const turn = job.c.turns[job.turn]!;
      const scored = scoreTurn(turn.expect, outcome.kind === "understood"
        ? { ok: true, understanding: outcome.understanding, language: outcome.language }
        : { ok: false, error: outcome.log.error ?? { kind: "upstream", message: "?" } }, { user: turn.user, tickets: job.c.tickets ?? [] });
      const result: TurnResult = {
        model, variant: "off", caseId: job.c.id, turn: job.turn, lang: job.c.lang, holdout: Boolean(job.c.holdout), tags: job.c.tags,
        user: turn.user, ...scored, error: outcome.log.error, latencyMs: wallMs, cost: outcome.log.cost,
        language: outcome.kind === "understood" ? outcome.language : null,
        understanding: outcome.kind === "understood" ? outcome.understanding : null,
      };
      results.push(result);
      records.push({ ...result, raw: outcome.log.raw, servedModel: outcome.log.model, tokensIn: outcome.log.tokensIn, tokensOut: outcome.log.tokensOut });
      if (recorder?.report) verifierReports.push({ job, report: recorder.report, cost: recorder.cost });

      // The reply, as the pipeline would write it for this extraction.
      if (WITH_REPLIES) {
        const input = replyInputFor(job.c, job.request, outcome.understanding);
        const replyWorst = replyWorstCase(model, turn.user, bytes(draftReply(input).text));
        if (!budget.canSpend(replyWorst)) {
          repliesSkipped += 1;
        } else {
          if (free) await sleep(3_000);
          const language = outcome.kind === "understood" ? outcome.language : "the language of the user's message";
          const reply = await writeReply({ key: KEY, model, language, userMessage: turn.user, input });
          budget.record(reply.log.cost, replyWorst);
          replies.push(replyRecord({ model, caseId: job.c.id, turn: job.turn, lang: job.c.lang, holdout: Boolean(job.c.holdout), user: turn.user, language }, input, reply));
        }
      }

      line += result.ok ? "." : result.error ? "!" : "x";
      if (line.length === 60 || i === turnCount - 1) {
        print(line);
        line = "";
      }
      if (recorder && verifierReports.length % 10 === 0) await keyUsage();
      if (free) await sleep(3_000); // stay under the free tier's per-minute limit
    });
    if (line) print(line);
    await keyUsage();
  }

  // Jev on: the same default-model extractions, with the verifier's rejections applied.
  const jevResults: TurnResult[] = [];
  for (const r of results.filter((x) => x.model === MODELS[0].id)) {
    const v = verifierReports.find((x) => x.job.c.id === r.caseId && x.job.turn === r.turn);
    if (!r.understanding || !v) {
      jevResults.push({ ...r, variant: "jev" });
      continue;
    }
    const understanding = { ...r.understanding, details: applyVerifier(r.understanding.details, v.report) };
    const c = CASES.find((x) => x.id === r.caseId)!;
    const turn = c.turns[r.turn]!;
    const scored = scoreTurn(turn.expect, { ok: true, understanding, language: r.language ?? "" }, { user: turn.user, tickets: c.tickets ?? [] });
    jevResults.push({ ...r, ...scored, variant: "jev", understanding, cost: (r.cost ?? 0) + (v.cost ?? 0), latencyMs: (r.latencyMs ?? 0) + (v.report.latencyMs ?? 0) });
  }

  await sleep(3_000);
  const keyEnd = await checkKey(KEY);
  const order = (a: TurnResult, b: TurnResult) => a.caseId.localeCompare(b.caseId) || a.turn - b.turn;
  const summaries = MODEL_IDS.filter((m) => results.some((r) => r.model === m)).map((m) => summarize(m, results.filter((r) => r.model === m).sort(order)));
  if (WITH_JEV && jevResults.length) summaries.splice(1, 0, summarize(`${MODELS[0].id} + Jev`, jevResults.sort(order)));

  const notes = [
    `Cases: ${cases.length} (${cases.filter((c) => c.holdout).length} holdout), turns per model: ${turnCount}. Prompt: ${PROMPT_VERSIONS.extraction}.`,
    "Speed is wall time per extraction call, failures included. For '+ Jev' it adds the verifier's time.",
    `Spend reported by OpenRouter per call: $${results.reduce((s, r) => s + (r.cost ?? 0), 0).toFixed(4)} extraction` +
      (WITH_JEV ? `, $${verifierReports.reduce((s, v) => s + (v.cost ?? 0), 0).toFixed(4)} Jev (${verifierReports.filter((v) => v.cost === null && v.report.scores.length).length} Jev calls reported no cost)` : "") + ".",
    keyEnd.usage !== null && keyStart.usage !== null
      ? `Key usage went up by $${(keyEnd.usage - keyStart.usage).toFixed(4)} during the run (may lag a little; includes anything else using this key).`
      : "Key usage not reported by OpenRouter.",
    ...jevNotes(verifierReports, results, jevResults),
    ...(WITH_REPLIES
      ? [`Replies: ${replies.length} written, spend reported $${replies.reduce((s, r) => s + (r.cost ?? 0), 0).toFixed(4)}` +
          (repliesSkipped ? `; ${repliesSkipped} skipped to stay in the budget` : "") + ". Every reply is in replies.md."]
      : []),
    stopped ? `STOPPED EARLY: ${stopped}` : "Ran to the end.",
  ];

  const mistakes = [...results, ...jevResults.filter((j) => !j.ok && results.find((r) => r.model === j.model && r.caseId === j.caseId && r.turn === j.turn)?.ok)]
    .filter((r) => !r.ok)
    .sort((a, b) => a.model.localeCompare(b.model) || a.variant.localeCompare(b.variant) || order(a, b));
  replies.sort((a, b) => a.model.localeCompare(b.model) || a.caseId.localeCompare(b.caseId) || a.turn - b.turn);
  const report = formatReport(summaries, mistakes, notes) + (WITH_REPLIES ? `\n\n${formatReplyReport(replies)}` : "");

  const dir = `eval/results/${new Date().toISOString().replace(/[:.]/g, "-")}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/report.md`, redact(report, KEY));
  if (WITH_REPLIES) writeFileSync(`${dir}/replies.md`, redact(formatReplies(replies), KEY));
  writeFileSync(`${dir}/results.json`, redact(JSON.stringify({ records, replies, jev: verifierReports.map((v) => ({ caseId: v.job.c.id, turn: v.job.turn, report: v.report, cost: v.cost })) }, null, 2), KEY));
  print(`\n${report}\n\nWritten to ${dir}/`);
}

// ─── Jev, recorded but not applied ────────────────────────────────────────────

// Runs the real verifier, keeps its report, and hands the extractor an
// "off" report, so one extraction gives both the Jev-off and Jev-on results.
class RecordingVerifier implements ValueVerifier {
  report: VerifierReport | null = null;
  cost: number | null = null;
  constructor(private readonly budget: Budget) {}

  async verify(input: Parameters<ValueVerifier["verify"]>[0]): Promise<VerifierReport> {
    const off: VerifierReport = { enabled: false, skipped: "eval: applied separately", scores: [] };
    if (input.values.length === 0) {
      this.report = { enabled: true, skipped: "nothing to check", scores: [] };
      return off;
    }
    if (!this.budget.canSpend(JEV_WORST_CASE)) {
      this.report = { enabled: true, skipped: "eval budget", scores: [] };
      return off;
    }
    const metered = async (url: string, init: RequestInit) => {
      const res = await fetch(url, init);
      try {
        const body = (await res.clone().json()) as { usage?: { cost?: number }; cost?: number };
        this.cost = body.usage?.cost ?? body.cost ?? null;
      } catch {
        this.cost = null;
      }
      return res;
    };
    this.report = await new JevVerifier(verifierConfig({ JEV_VERIFIER: "on" }), metered).verify(input);
    this.budget.record(this.cost, JEV_WORST_CASE);
    return off;
  }
}

function jevNotes(reports: { job: Job; report: VerifierReport }[], results: TurnResult[], jevResults: TurnResult[]): string[] {
  if (reports.length === 0) return [];
  const checked = reports.filter((r) => r.report.scores.length > 0);
  const skipped = new Map<string, number>();
  for (const r of reports) if (r.report.skipped && r.report.skipped !== "nothing to check") skipped.set(r.report.skipped, (skipped.get(r.report.skipped) ?? 0) + 1);
  const latencies = checked.map((r) => r.report.latencyMs ?? 0);
  const out = [
    `Jev: ${checked.length} calls with values to check, ${checked.reduce((s, r) => s + r.report.scores.length, 0)} values; ` +
      `p50 ${percentile(latencies, 50) ?? "-"} ms, p90 ${percentile(latencies, 90) ?? "-"} ms; ` +
      `skipped: ${skipped.size ? [...skipped].map(([k, n]) => `${n} ${k}`).join(", ") : "none"}.`,
  ];
  for (const r of checked) {
    for (const s of r.report.scores.filter((x) => x.rejected)) {
      const off = results.find((x) => x.model === MODELS[0].id && x.caseId === r.job.c.id && x.turn === r.job.turn);
      const on = jevResults.find((x) => x.caseId === r.job.c.id && x.turn === r.job.turn);
      const before = off?.checks.find((c) => c.part === `field:${s.field}`);
      const after = on?.checks.find((c) => c.part === `field:${s.field}`);
      const verdict = before?.ok && !after?.ok ? "a RIGHT value lost" : !before?.ok && after?.ok ? "a wrong value caught" : "no change to the score";
      out.push(`Jev rejected ${s.field} = ${JSON.stringify(s.value)} (p ${s.score.toFixed(2)}) in ${r.job.c.id}#${r.job.turn + 1}: ${verdict}. Message: ${JSON.stringify(r.job.c.turns[r.job.turn]!.user)}`);
    }
  }
  return out;
}

// ─── Plumbing ─────────────────────────────────────────────────────────────────

async function loadPrices(ids: string[]): Promise<Map<string, Price>> {
  const res = await fetch("https://openrouter.ai/api/v1/models");
  if (!res.ok) throw new Error(`Couldn't load model prices: HTTP ${res.status}`);
  const { data } = (await res.json()) as { data: { id: string; pricing: { prompt: string; completion: string } }[] };
  const prices = new Map<string, Price>();
  for (const id of ids) {
    const m = data.find((x) => x.id === id);
    if (!m) throw new Error(`Model not found on OpenRouter: ${id}`);
    prices.set(id, { prompt: Number(m.pricing.prompt), completion: Number(m.pricing.completion) });
  }
  return prices;
}

async function pool<T>(items: T[], size: number, fn: (item: T, index: number) => Promise<void>) {
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      await fn(items[i]!, i);
    }
  };
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, worker));
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

main().catch((err: unknown) => {
  console.error(redact(err instanceof Error ? `${err.message}\n${err.stack ?? ""}` : String(err), KEY));
  process.exit(1);
});
