// The eval: runs every case against the chosen models and writes a report.
// Each turn is one extraction call and one reply call, scored apart.
// Real calls, real money: guarded by a budget (default $1).
//
// Nothing is called unless --run is given: without it the script prints the
// plan and the worst-case cost, and stops (no key needed).
//
//   npm run eval                              the plan only
//   npm run eval -- --run                     all models
//   npm run eval -- --run --models=default    one model (default, backup, free or an id)
//   npm run eval -- --run --set=holdout       only the holdout cases (tuning, holdout, all)
//   npm run eval -- --run --budget=0.5 --no-replies --only=hi-teen
//
// Pacing: models with a per-minute limit (GPT-6 Luna on a new account: 20
// a minute; free models) run one call at a time, at most 17 calls a minute.
// A 429 is retried after 15, 30 and 60 s; if it still fails, that model
// stops and the next one runs. Any other key error stops the whole run.
//
// The key comes from OPENROUTER_API_KEY in .env.local. It is never printed:
// everything this script writes goes through redact().

import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { CALLS, MODELS, PROMPT_VERSIONS } from "../src/lib/llm/config";
import { userMessage } from "../src/lib/llm/errors";
import { EXTRACTION_SYSTEM_PROMPT, buildExtractionUserMessage } from "../src/lib/llm/extraction-prompt";
import { OpenRouterExtractor, type ExtractOutcome, type ExtractRequest } from "../src/lib/llm/extractor";
import { checkKey } from "../src/lib/llm/openrouter";
import { redact } from "../src/lib/llm/redact";
import { REPLY_SYSTEM_PROMPT, writeReply } from "../src/lib/llm/reply";
import { draftReply } from "../src/lib/llm/templates";
import { CASES, type EvalCase } from "./cases";
import { formatReplies, formatReplyReport, formatTurnTimes, replyInputFor, replyRecord, type ReplyRecord } from "./replies";
import { Budget, formatReport, inSet, scoreTurn, summarize, type CaseSet, type TurnResult } from "./score";
import { turnInputs } from "./turns";

// The draft isn't known before the extraction runs. Planned at this size;
// each reply call is checked again with its real draft.
const PLANNED_DRAFT_BYTES = 2_000;
// Worst cases count UTF-8 bytes as tokens: a token is at least one byte, so
// this holds for Tamil and Devanagari too (one per character didn't).
const bytes = (s: string) => Buffer.byteLength(s, "utf8");

// Per-minute limits. Paced models get one call at a time, this far apart.
const PACED: Record<string, true> = { "openai/gpt-6-luna": true };
const PACED_GAP_MS = 3_600; // ≤ 17 calls a minute, under the 20 limit
const RETRY_WAITS_MS = [15_000, 30_000, 60_000];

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
const ONLY = args.get("only");
const PLAN_ONLY = !args.has("run");
const WITH_REPLIES = !args.has("no-replies");
const MODEL_IDS = (args.get("models") ?? "default,backup,free").split(",").map((m) => MODELS.find((x) => x.tier === m || x.id === m)?.id ?? m);

type Price = { prompt: number; completion: number };
type Job = { c: EvalCase; turn: number; request: ExtractRequest };

// One call at a time, at least PACED_GAP_MS between starts.
class Pacer {
  private last = 0;
  private chain: Promise<unknown> = Promise.resolve();
  constructor(private readonly gapMs: number) {}
  run<T>(fn: () => Promise<T>): Promise<T> {
    const next = this.chain.then(async () => {
      const wait = this.last + this.gapMs - Date.now();
      if (wait > 0) await sleep(wait);
      this.last = Date.now();
      return fn();
    });
    this.chain = next.catch(() => {});
    return next;
  }
}

async function main() {
  if (!KEY && !PLAN_ONLY) {
    print("OPENROUTER_API_KEY is not set in .env.local. Nothing was run.");
    process.exit(1);
  }
  const cases = CASES.filter((c) => inSet(c, SET) && (!ONLY || c.id === ONLY));
  const prices = await loadPrices(MODEL_IDS);
  const paced = (model: string) => PACED[model] === true || prices.get(model)!.prompt === 0;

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
  const plannedWorst = perModel.reduce((s, x) => s + x.extraction + x.replies, 0);
  print(`${cases.length} cases, ${turnCount} turns, models: ${MODEL_IDS.join(", ")}${WITH_REPLIES ? ", replies on" : ""}.`);
  print(`Worst case for the whole run: $${plannedWorst.toFixed(3)} (budget $${BUDGET}).`);
  for (const x of perModel) print(`  ${x.m}: extraction $${x.extraction.toFixed(3)}, replies $${x.replies.toFixed(3)}${paced(x.m) ? " (paced: one call at a time)" : ""}`);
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
  const modelNotes: string[] = [];
  let repliesSkipped = 0;
  let stopped: string | null = null; // the whole run
  const extractor = new OpenRouterExtractor();

  for (const model of MODEL_IDS) {
    if (stopped) break;
    const pacer = paced(model) ? new Pacer(PACED_GAP_MS) : null;
    const call = <T>(fn: () => Promise<T>) => (pacer ? pacer.run(fn) : fn());
    let modelStopped: string | null = null;
    let retries = 0;
    print(`\n${model}${pacer ? " (paced)" : ""}`);
    let line = "";

    // Retries a 429 with backoff; anything else comes back as it is.
    async function withRetry<T>(fn: () => Promise<T>, isRateLimited: (r: T) => boolean): Promise<T> {
      let r = await call(fn);
      for (const wait of RETRY_WAITS_MS) {
        if (!isRateLimited(r)) return r;
        retries += 1;
        await sleep(wait);
        r = await call(fn);
      }
      return r;
    }

    await pool(jobs(model), pacer ? 1 : 4, async (job, i) => {
      if (stopped || modelStopped) return;
      const worst = worstCase(job);
      if (!budget.canSpend(worst)) {
        stopped = `budget: $${budget.spent.toFixed(4)} spent, next call could cost $${worst.toFixed(4)}`;
        return;
      }
      let extractionMs = 0;
      const outcome = await withRetry(async (): Promise<ExtractOutcome> => {
        const started = performance.now();
        const o = await extractor.extract(job.request);
        extractionMs = Math.round(performance.now() - started);
        budget.record(o.log.cost, worst);
        return o;
      }, (o) => o.kind === "key_error" && o.error.kind === "rate_limited");

      if (outcome.kind === "key_error") {
        const why = `${userMessage(outcome.error.kind).title} (${outcome.error.message})`;
        if (outcome.error.kind === "rate_limited" || outcome.error.kind === "no_model_access") modelStopped = why;
        else stopped = `key error on ${model}: ${why}`;
        return;
      }
      const turn = job.c.turns[job.turn]!;
      const scored = scoreTurn(turn.expect, outcome.kind === "understood"
        ? { ok: true, understanding: outcome.understanding, language: outcome.language }
        : { ok: false, error: outcome.log.error ?? { kind: "upstream", message: "?" } }, { user: turn.user, tickets: job.c.tickets ?? [] });
      const result: TurnResult = {
        model, variant: "off", caseId: job.c.id, turn: job.turn, lang: job.c.lang, holdout: Boolean(job.c.holdout), tags: job.c.tags,
        user: turn.user, ...scored, error: outcome.log.error, latencyMs: extractionMs, cost: outcome.log.cost,
        language: outcome.kind === "understood" ? outcome.language : null,
        understanding: outcome.kind === "understood" ? outcome.understanding : null,
      };
      results.push(result);
      records.push({ ...result, raw: outcome.log.raw, servedModel: outcome.log.servedModel, tokensIn: outcome.log.tokensIn, tokensOut: outcome.log.tokensOut });

      // The reply, as the pipeline would write it for this extraction.
      if (WITH_REPLIES) {
        const input = replyInputFor(job.c, job.request, outcome.understanding);
        const replyWorst = replyWorstCase(model, turn.user, bytes(draftReply(input).text));
        if (!budget.canSpend(replyWorst)) {
          repliesSkipped += 1;
        } else {
          const language = outcome.kind === "understood" ? outcome.language : "the language of the user's message";
          let replyMs = 0;
          const reply = await withRetry(async () => {
            const started = performance.now();
            const r = await writeReply({ key: KEY, model, language, userMessage: turn.user, input });
            replyMs = Math.round(performance.now() - started);
            budget.record(r.log.cost, replyWorst);
            return r;
          }, (r) => r.log.fallback?.startsWith("rate_limited") ?? false);
          replies.push(replyRecord({ model, caseId: job.c.id, turn: job.turn, lang: job.c.lang, holdout: Boolean(job.c.holdout), user: turn.user, language }, input, reply, { extractionMs, replyMs }));
        }
      }

      line += result.ok ? "." : result.error ? "!" : "x";
      if (line.length === 60 || i === turnCount - 1) {
        print(line);
        line = "";
      }
    });
    if (line) print(line);
    if (modelStopped) print(`${model} stopped: ${modelStopped}`);
    modelNotes.push(`${model}: ${results.filter((r) => r.model === model).length}/${turnCount} turns${pacer ? ", paced" : ""}, ${retries} retries after 429` + (modelStopped ? `. STOPPED: ${modelStopped}` : "."));
    await keyUsage();
  }

  await sleep(3_000);
  const keyEnd = await checkKey(KEY);
  const order = (a: TurnResult, b: TurnResult) => a.caseId.localeCompare(b.caseId) || a.turn - b.turn;
  const summaries = MODEL_IDS.filter((m) => results.some((r) => r.model === m)).map((m) => summarize(m, results.filter((r) => r.model === m).sort(order)));

  const notes = [
    `Cases: ${cases.length} (${cases.filter((c) => c.holdout).length} holdout), turns per model: ${turnCount}. Prompts: ${PROMPT_VERSIONS.extraction}, ${PROMPT_VERSIONS.reply}.`,
    "Speed is wall time per extraction call (the successful attempt), failures included; pacing waits are not counted.",
    ...modelNotes,
    `Spend reported by OpenRouter per call: $${results.reduce((s, r) => s + (r.cost ?? 0), 0).toFixed(4)} extraction.`,
    keyEnd.usage !== null && keyStart.usage !== null
      ? `Key usage went up by $${(keyEnd.usage - keyStart.usage).toFixed(4)} during the run (may lag a little; includes anything else using this key).`
      : "Key usage not reported by OpenRouter.",
    ...(WITH_REPLIES
      ? [`Replies: ${replies.length} written, spend reported $${replies.reduce((s, r) => s + (r.cost ?? 0), 0).toFixed(4)}` +
          (repliesSkipped ? `; ${repliesSkipped} skipped to stay in the budget` : "") + ". Every reply is in replies.md."]
      : []),
    stopped ? `STOPPED EARLY: ${stopped}` : "Ran to the end.",
  ];

  const mistakes = results.filter((r) => !r.ok).sort((a, b) => a.model.localeCompare(b.model) || order(a, b));
  replies.sort((a, b) => a.model.localeCompare(b.model) || a.caseId.localeCompare(b.caseId) || a.turn - b.turn);
  const report = formatReport(summaries, mistakes, notes) +
    (WITH_REPLIES ? `\n\n${formatTurnTimes(replies, MODEL_IDS)}\n\n${formatReplyReport(replies)}` : "");

  const dir = `eval/results/${new Date().toISOString().replace(/[:.]/g, "-")}`;
  mkdirSync(dir, { recursive: true });
  writeFileSync(`${dir}/report.md`, redact(report, KEY));
  if (WITH_REPLIES) writeFileSync(`${dir}/replies.md`, redact(formatReplies(replies), KEY));
  writeFileSync(`${dir}/results.json`, redact(JSON.stringify({ records, replies }, null, 2), KEY));
  print(`\n${report}\n\nWritten to ${dir}/`);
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
