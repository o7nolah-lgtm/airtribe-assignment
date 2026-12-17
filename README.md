# Airtribe chat bot

A chat bot that turns visitors into leads and learners' problems into support
tickets. Brief: `ASSIGNMENT.md`. Design and build order: `PLAN.md`.

Work in progress. Full setup instructions come with the final step.

## Local setup (so far)

Needs Node 24 (see `.nvmrc`; `nvm use` picks it up) and Docker.

```bash
npm install
cp .env.example .env.local   # then fill in values
npm run db:up                # Postgres on localhost:54329
npm run db:migrate           # apply migrations in drizzle/
npm run db:seed              # programs + fake contacts (safe to re-run)
npm test                     # unit + DB tests (DB tests use airtribe_test)
npm run typecheck
npm run lint
npm run build
```

Local connection strings:

```
DATABASE_URL=postgres://airtribe:airtribe@localhost:54329/airtribe
TEST_DATABASE_URL=postgres://airtribe:airtribe@localhost:54329/airtribe_test
```

Other database scripts: `npm run db:generate` (new migration after editing
`src/db/schema.ts`) and `npm run db:reset` (wipe the local database, then
migrate and seed).

### Seeded contacts (all fictional)

| Phone | Who | State |
|---|---|---|
| +919990000001 | Arjun Mehta | Enrolled: Data Analytics, Cohort 12 |
| +919990000002 | Neha Kapoor | Enrolled: Product Management, Cohort 8 |
| +919990000003 | Vikram Rao | Enrolled: Backend Eng (Cohort 5) and Data Science (Cohort 3) |
| +919990000011 | Riya Sharma | Past visitor, interested in Data Analytics, no email |
| +919990000012 | (no name) | Past visitor, interested in PM, has email |
| +919990000013 | Rohan Das | Past visitor, student, no program yet |
| +919990000014 | Sana Qureshi | Opted out: can never be nudged |
| +919990000015 | Imran Sheikh | Already has a complete PM lead |

## Decisions from the eval

### The Jev verifier: tried, measured, dropped

Code can't tie every extracted value to the user's words (Hindi script,
spoken emails, "teen saal"). Those values are saved and echoed back so the
user can correct them. We also tried a second model,
`typesafe/jev-1.14` (OpenRouter's `/api/alpha/decisions`), asked per value:
"does the message support this value?" A score below 0.1 rejected the value.

The rule, set before measuring: **it stays only if it catches mistakes our
main model really makes.**

| Test | What it caught | What it got wrong | Speed |
|---|---|---|---|
| 50 hand-made cases, half with a deliberately wrong value | 23 of 25 wrong values | 0 of 25 right values flagged | median 0.32 s |
| The eval: 67 real turns, Claude Haiku 5.5 extracting | **0** mistakes (Haiku made none it could catch) | **1 right value rejected**: "teen" → 3 years, p 0.04 | p50 0.32 s, p90 0.36 s |

On made-up mistakes it looked good. On the mistakes our main model actually
makes, it caught nothing and cost a right answer, so it was removed (code,
config and the `bot_decisions.verifier` column, migration 0004). The echo of
unverified values stays: that is what catches a wrong value now.

## Known limitations

- **Fallback replies are English only.** The LLM writes each reply in the
  user's language. If that call fails, or its reply breaks a check (a missing
  placeholder, an invented ticket ID), the bot sends a fixed English template
  instead (`src/lib/llm/templates.ts`). The bot decision panel shows when this
  happened.
