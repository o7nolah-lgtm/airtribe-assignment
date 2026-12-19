# Airtribe chat bot

A chat bot with its own UI that turns visitors into complete leads and
learners' problems into support tickets, and lets an admin nudge past
visitors who didn't finish.

**Live:** https://airtribe-assignment-five.vercel.app

## Features

- **Lead capture in free chat.** Collects six details (full name, email,
  phone, program, years of experience, current role) in any order, format or
  language mix (Hinglish, typos, "riya at gmail dot com", "fresher"). Phone
  comes from the contact. The bot asks for one or two missing details at a
  time, never re-asks, and creates the lead only when all six are valid.
  Corrections update the lead.
- **Support tickets.** For enrolled learners (checked against the contact
  record), with a summary and a category: Login, Payment, Recording or Other.
  Vague issues get one short follow-up question. More detail on the same
  issue updates the ticket; a different issue opens a new one. Payment or
  login problems from non-enrolled people are filed as unverified.
- **Nudges.** An admin sends a templated nudge to a past contact from the
  Contacts screen (simulated in the app). Replies go through the normal flow;
  "no" marks the contact as not interested for good.
- **Decision panel.** Beside each message: intent, extracted and rejected
  details with reasons, the action, the rule that fired, model, prompt
  version, latency, tokens, raw output, errors and whether a fallback was
  used. Also a lead checklist (asked / declined / not asked yet) and ticket
  cards.
- **Screens.** Chat with a conversation list, Leads, Tickets, Contacts, and
  an API key popup. Loading, empty and error states; works on mobile and by
  keyboard.
- **Bring your own key.** Each user enters an OpenRouter key, checked with
  "Test & save". It stays in the browser tab (`sessionStorage`) and is sent
  in a header; nothing is stored on the server. Without a key, chat is off
  but leads, tickets and past chats still open.

## Tech stack

- **App:** Next.js 16 (App Router), React 19, TypeScript (strict)
- **Database:** Postgres (Neon in production, Docker locally), Drizzle ORM,
  node-postgres
- **Validation:** Zod, libphonenumber-js
- **UI:** Tailwind CSS 4, self-hosted fonts
- **LLM:** OpenRouter, structured outputs (`json_schema`)
- **Tests:** Vitest (unit and DB projects), an eval script (`npm run eval`)
- **Hosting:** Vercel

## How it works

The LLM reads messages and words replies; code makes every business
decision. For each message:

1. The incoming message is saved with a client-generated id, so retries are
   safe.
2. The LLM extracts the intent and details as structured output, quoting the
   words each detail came from.
3. Zod validates the output; code checks each quote is in the message and
   validates each value.
4. A pure `decide()` function (`src/lib/decide/decide.ts`) picks the action.
5. One transaction saves the state change and the decision log
   (`bot_decisions`).
6. The LLM words the reply from the decided action. Code checks it (no
   invented ticket ids, fees, dates or links); if it fails, a template is
   used.
7. The reply is saved and returned.

A per-conversation lease, client message ids and Postgres unique keys (one
lead per contact and program, one pending nudge per contact) prevent
duplicates when messages arrive together. No DB transaction stays open
during an LLM call.

Program facts come from airtribe.live only; for programs without a page
there, the bot says the team will share the details.

## Project layout

- `src/app/`: pages and API routes
- `src/components/`: UI
- `src/lib/decide/`: business rules (`decide()`), no I/O
- `src/lib/llm/`: extraction, reply writing, templates and checks
- `src/lib/pipeline/`: the per-message flow
- `src/lib/nudge/`: `canNudge()` and nudge text
- `src/db/`: schema, client and seed data; migrations in `drizzle/`
- `eval/`: intent and extraction accuracy on realistic chats
- `tests/db/`: tests against real Postgres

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

## Known limits

- Fallback replies are English, even in a Hinglish chat. The decision panel
  shows when a fallback was used.
- Nudges are sent by hand, with no scheduling or follow-ups.
- The code check for a detail asked twice reads English and Hinglish only.
