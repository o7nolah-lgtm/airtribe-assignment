# Airtribe chat bot

A chat bot that turns visitors into leads and learners' problems into support
tickets. Brief: `ASSIGNMENT.md`. Design and build order: `PLAN.md`.

**Live:** https://airtribe-assignment-five.vercel.app

## Try it in 2 minutes

1. Open the live link. Click **Add key**, paste an OpenRouter key, pick a
   model, **Test & save**. The key stays in your browser tab only.
2. **New chat → A new visitor.** Type "hi, I want to move into product
   management", then answer as you like: Hinglish, typos, several details at
   once ("3 saal support mein, riya at gmail dot com"). Watch the **Decision**
   panel: intent, the rule that fired, each detail saved, repeated back or
   rejected, and the lead checklist (asked / declined / not asked yet).
   Once all six details are in, the lead appears under **Leads**.
3. **New chat → Arjun Mehta** (enrolled). Type "can't see last week's
   recording". You get a ticket id; the panel shows a ticket card, and the
   ticket is under **Tickets**.
4. **Contacts → Send nudge** on Riya Sharma. Reply "yes": the bot asks only
   for what's missing. Sana Qureshi opted out, so she can't be nudged.

## Key decisions

- **The LLM reads and words; code decides.** Every business rule is in one
  pure `decide()` function (`src/lib/decide/decide.ts`), one test per row of
  the table in `PLAN.md` §2.
- **Extracted values are checked against the user's own words.** Code checks
  the quoted words are in the message and can reject a value they contradict
  (a typed email, written digits). Values code can't confirm (Hindi script,
  "teen saal", a spoken email) are saved and repeated back so the user can
  correct them.
- **Every turn is logged** in `bot_decisions` and shown beside the message.
- **No duplicates under concurrency.** A per-conversation lease, client
  message ids and Postgres unique keys: one lead per contact and program, one
  pending nudge per contact, a message handled once.
- **Bring your own key.** No key on the server; without one, chat is off but
  leads, tickets and past chats still open.
- **Replies are checked before sending.** No invented ticket ids, fees,
  dates, links or job promises; a reply that fails goes back to the writer
  once, then a template is used.
- **Program facts come from airtribe.live only.** Three programs have no page
  there, so the bot says the team will share their details.

## Known limits

- **Fallback replies are English.** If the reply writer fails twice, the
  template is English even in a Hinglish chat (see below).
- **Nudges are basic:** sent by hand from the Contacts screen, simulated in
  the app, no scheduling or follow-ups.
- **The "asked twice" check** in code reads English and Hinglish wording
  only; other languages rely on the prompt.
- **The eval hasn't been rerun** on the latest prompts (`extract-v5`,
  `reply-v8`), and its cases predate the `exploring`, `emergency`,
  `agreement` and `about_me` intents.
- **No browser test** of the screens is committed (Playwright would be a new
  dependency).

## How I used AI

I built this with Claude Code. I worked out the rules first with Claude
(`CLAUDE.md`: what the bot must and must never do, the stack, the design
rules), and had Claude Code propose a plan (`PLAN.md`), which I reviewed
before any code. Work went in small steps: Claude wrote the tests and code
for one step, ran them, and I reviewed the output before the next. Every bug
I found in a live chat came back as a fix with a test for it. I picked the
design references and judged the screens myself. Claude also built the eval
that measured the three models and led to dropping a second verifier model
that didn't help.

I also used a second Claude session as a reviewer: it ran the tests on real
Postgres and tried the live site in a browser. That caught bugs the unit
tests missed, like the bot asking for an email right after someone opted
out.

## Local setup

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
`src/db/schema.ts`), `npm run db:reset` (wipe the local database, then
migrate and seed) and `npm run db:reset-demo` (delete all chats, leads,
tickets and contacts and seed again, after you confirm the database name;
add `-- --neon` for the Neon database).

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

## Deploy (Vercel + Neon)

The app runs on Vercel with a Neon Postgres database added through Vercel's
Neon integration. No OpenRouter key goes on the server: each user enters
their own in the app, it stays in their browser tab (`sessionStorage`) and
goes to the API in a header on each request. Don't set
`OPENROUTER_API_KEY` in Vercel; nothing in the app reads it.

**Database variables.** The Neon integration adds these to the Vercel
project (Production and Preview by default):

| Variable | What it is | Used by |
|---|---|---|
| `DATABASE_URL` | Pooled connection (PgBouncer, host has `-pooler`) | The app, on every request |
| `DATABASE_URL_UNPOOLED` | Direct connection | Migrations and the seed (`npm run db:deploy`) |

It also adds `PGHOST`, `PGUSER`, `POSTGRES_*` and similar; the app doesn't use
them. Leave the integration's custom prefix empty, so the names are exactly
these. The pooled connection runs in transaction mode, which is all the app
needs (`src/db/client.ts` says why). Migrations need the direct one.

**Time limits.** Sending a message and the poll that picks up leftover
messages run turns, so their routes set `maxDuration = 120` (Hobby allows up
to 300). A turn takes at most 50 s: extraction (20 s), two reply attempts
(10 s each), and 10 s for the database. A request starts another turn only
if a worst-case one still fits; anything left stays pending, and the chat's
next poll picks it up. A conversation's lease lasts 150 s, longer than any
request, so a running function never loses it. If a function dies, the
lease runs out and the next poll carries on. All of these numbers are set
in `src/lib/pipeline/timing.ts`, and a test checks that they agree.

**Steps**

1. In Vercel, import this GitHub repository as a new project. The framework
   (Next.js) and Node 24 (`engines` in `package.json`) are picked up. Add no
   environment variables.
2. In the project, open Storage, create a Neon database (Marketplace) and
   connect it to this project for Production and Preview. Keep the custom
   prefix empty. This sets `DATABASE_URL` and `DATABASE_URL_UNPOOLED`.
3. Put the same database in the same region as the functions (Project
   Settings → Functions → Region), so each query doesn't cross the world.
4. Migrate and seed, from your machine. The integration marks the variables
   Sensitive, so they can't be pulled down; copy the direct string from the
   Neon console instead (Connect, with connection pooling off: no `-pooler`
   in the host). Put it in `.env.neon.local`, which git ignores:

   ```
   DATABASE_URL_UNPOOLED=...
   ```

   Then:

   ```bash
   npm run db:deploy
   ```

   This applies the migrations in `drizzle/` and adds the 5 programs and the
   8 demo contacts (with their enrollments and one lead). It adds no
   conversations or messages, and none of your local chats: it never reads
   your local database. It prints only the host and database name, refuses
   a pooled host, and is safe to run again. Run it again after any new
   migration, before that deploy goes live. Delete `.env.neon.local` when
   you're done if you don't want the string on disk.
5. Redeploy (Deployments → the latest → Redeploy) so the build picks up the
   new variables, then open the site. Chat is disabled until a key is
   entered: open the key popup, paste an OpenRouter key, pick a model, Test
   & save.

**Preview deployments.** If you turn on the integration's preview branching,
each preview gets its own copy of the database, branched from the main one,
so it has the schema and the demo contacts. Without it, previews share the
production database.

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
