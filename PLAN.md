# Plan: Airtribe chat bot

Approved plan. `CLAUDE.md` holds the working rules and `ASSIGNMENT.md` the
brief; this file holds the design decisions and build order.

## Status (2026-12-17)

- **Done and pushed:** steps 0–5, plus the reply guardrails and backend
  model choice (`f50d540`).
- **Step 6 pipeline:** reviewed and committed. The DB trigger for failed
  decisions was dropped; a pipeline test checks the rule instead.
- **Step 6, the rest (built, not reviewed yet):** reply scores in the eval,
  API routes, polling backstop, key safety tests, bad input tests. One
  commit each, for review after.
- **Step 5 eval not run yet:** you run it on your own machine with your key.
  The Jev verifier stays off (`JEV_VERIFIER=on` to switch it on) until the
  eval decides whether it stays.
- **Open:**
  - "Which course is better for me?" (no program named) is read as
    off-topic. Only the extraction prompt can fix it; held until the eval
    baseline is in.
  - Whether 1.6× is too tight for Tamil: the eval's reply scores answer it.

## 1. Database schema

| Table | Key columns | Constraints / notes |
|---|---|---|
| `programs` | id, slug, name, description, active | `UNIQUE(slug)`. `description` is a short generic text the bot may quote. No fees or dates. |
| `contacts` | id, phone (E.164), name, email, job_role, years_experience (numeric(3,1)), interested_program_id, not_interested_at, created_at, updated_at | `UNIQUE(phone)`. Partial lead details live here so later conversations and nudges reuse them. Created with `INSERT … ON CONFLICT (phone) DO UPDATE … RETURNING`. Phone normalised with libphonenumber, default region IN. |
| `enrollments` | contact_id, program_id, cohort | `UNIQUE(contact_id, program_id)`. "Enrolled" means a row exists. |
| `conversations` | id, contact_id, origin (`inbound`/`nudge`), active_flow (`none`/`lead`/`ticket`), pending_question jsonb, focus_lead_id, refusals jsonb (count per refused detail, row 2a), lease_token, lease_until, created_at, last_message_at | `focus_lead_id` is the lead being discussed, used for corrections. Lease: §4. |
| `messages` | id (bigint identity), conversation_id, role (`user`/`bot`), body, client_message_id, status, decision_id (bot replies only), created_at | `UNIQUE(conversation_id, client_message_id)`. Ordered by `id`, not a per-conversation seq. User status: `pending`/`processed`/`failed`. Bot status: `template`/`final`. |
| `bot_decisions` | id, conversation_id, intents, extracted jsonb, rejected jsonb (field, value, reason), actions jsonb, rules_fired, outcome (`applied`/`no_change`/`failed`), model, served_model (what OpenRouter actually ran), prompt_version, latency_ms, tokens_in/out, raw_output, error, extraction_fallback, reply_fallback, verifier jsonb (step 4: on/off, model, score per value, latency, skipped reason), reply_log jsonb (step 6: reply model, served model, why a reworded reply was refused), created_at | One row per turn, **every** turn, including fallbacks, key errors and turns that save nothing. |
| `decision_messages` | decision_id, message_id, handled | Every decision that tried a message, in one place, so the UI shows the decision beside each message. A message that failed and was retried links to both decisions: the failed attempt with `handled = false`, the one that handled it with `handled = true` (even if it ended in a fallback, where the decision's outcome is `no_change`). **Partial unique index `(message_id) WHERE handled`**: a message is handled once, so it can never create a lead or ticket twice. A batched turn links several messages to one decision. |
| `leads` | id, contact_id, program_id, full_name, email, phone, years_experience (numeric(3,1)), job_role, status (`active`/`withdrawn`), conversation_id, created_at, updated_at | **`UNIQUE(contact_id, program_id)`**, including withdrawn rows. A withdrawn lead is reactivated rather than duplicated. |
| `tickets` | id, public_id (`TKT-1042` from a sequence), contact_id, conversation_id, decision_id, issue_index, category (`login`/`payment`/`recording`/`other`), summary, details, verified, claims_paid, program_id NULL, cohort NULL, status, created_at, updated_at | **`UNIQUE(decision_id, issue_index)`**: one message can hold two issues, and a turn can never write the same issue twice. Program and cohort are copied from the enrollment when known (one enrollment, or the one the user names). |
| `nudges` | id, contact_id, program_id NULL, conversation_id, message_id, sent_at, answered_at, outcome (`pending`/`interested`/`declined`/`later`/`other`) | **Partial unique index `(contact_id) WHERE outcome = 'pending'`**. |

Ticket "same issue" cannot be a DB constraint: code decides it (§2), and the
per-conversation lease (§3) serialises it.

## 2. `decide()`

Pure function. Input: contact (enrollments, leads, opt-out), conversation
state, this conversation's open tickets, the validated extraction. Output:
a **list** of actions plus the changes to save. Several actions can fire in
one turn (an opt-out and a ticket; a ticket and a lead step).

Precedence (each has a test):
1. extraction failed → stop
2. opt-out (does not stop the rest)
3. ticket actions and lead actions
4. already enrolled beats creating a lead
5. defer to team
6. steer

| # | Situation | Action | Saved |
|---|---|---|---|
| 1 | Extraction failed, timed out or failed Zod | `FALLBACK_STAY`: repeat the last question | Decision only |
| 2 | Lead intent (or in lead flow), fields missing | `ASK_MISSING`: next 1–2 of name → program → email → experience → role | Valid fields on contact; rejected ones in the decision |
| 2a | User refuses a detail ("I won't share my email") | First time: ask once more, saying why we need it. Second time: `STOP_ASKING` that detail, keep what we have, ask for the others. If they share it later, carry on (the lead is created when all six are there) | Count in `conversations.refusals`; other details on contact |
| 3 | Program unclear or not in the list | `ASK_PROGRAM` with the options | Nothing |
| 3a | Unverified values (§3), including every experience value | Saved like verified ones and **echoed back in the same reply** that asks the next question: "Got it, riya@gmail.com. Which program are you interested in?" No extra question, no waiting for a "yes". Verified values are not echoed; the lead recap shows them | Values on contact; status per value in the decision |
| 3b | User says an echoed value is wrong and gives the right one | Later corrections replace earlier values (existing rule); echo the new one | Corrected value on contact (and on the lead if one exists) |
| 3c | User says an echoed value is wrong but gives no new value | Clear that field and ask for it again | Field cleared on contact |
| 3d | Value rejected by the verifier (score < 0.1) | Not saved; ask for that detail again, as for any rejected value | Nothing; score in the decision |
| 4 | All 6 valid, no lead for (contact, program) | `CREATE_LEAD`; recap rendered by code | Lead (or reactivate a withdrawn one), `focus_lead_id`, flow → none |
| 5 | Lead exists, user corrects a field | `UPDATE_LEAD` on `focus_lead_id` (else the lead for the program discussed) | Lead, contact |
| 6 | Lead exists, nothing new | `ALREADY_LEAD` | Nothing |
| 7 | Asks about a program they're enrolled in | `ALREADY_ENROLLED`, offer support | Nothing |
| 8 | Enrolled learner, different program | As 2 / 4, reusing their details | As 2 / 4 |
| 9 | "Tell me about X" | `PROGRAM_INFO` from `programs.description`, then continue the lead flow | Interested program on contact |
| 10 | `program_change = correction` ("I meant DA, not PM"), focus lead exists, no DA lead | `MOVE_LEAD`: change program on the focus lead | Lead, contact |
| 11 | Correction, but a DA lead already exists | `MERGE_INTO_EXISTING`: withdraw the PM lead, apply any newer details to the DA lead, tell the user they're already on the DA list | Both leads |
| 12 | `program_change = additional` ("also interested in DA") | Second lead via 2 / 4, reusing details | As 2 / 4 |
| 13 | Issue, vague, not yet clarified | `ASK_CLARIFY` (one question) | `pending_question = clarify` |
| 14 | Issue specific, or vague after one clarification | `CREATE_TICKET` (vague → Other; details combine both messages) | Ticket |
| 15 | Ticket match: `same_as:<id>` and code confirms it's in this conversation | `UPDATE_TICKET` | Ticket |
| 16 | `same_as` points outside this conversation | Treat as new (row 14), log the rejected suggestion | Ticket |
| 17 | Ticket match `unsure`: one open ticket here → update it; several → ask which | `UPDATE_TICKET` / `ASK_WHICH_TICKET` | Ticket / nothing |
| 18 | Two distinct issues in one message | One `CREATE_TICKET` per issue (`issue_index` 0, 1) | Tickets |
| 19 | Not enrolled and (Login or Payment or `claims_paid`) | `CREATE_TICKET`, `verified=false`, **real category kept** | Ticket |
| 20 | Not enrolled, Recording/Other, no `claims_paid` | `NOT_ENROLLED`: can't find an enrollment for this number, offer lead help | Nothing |
| 21 | Explicit "stop" / "don't contact me", any time, any conversation | `OPT_OUT`; other actions in the same message still run | `not_interested_at`; pending nudge → `declined` |
| 22 | Plain "no" in reply to a nudge, in the nudge's conversation, with no other interest | `DECLINE_NUDGE` | Nudge `declined`, `not_interested_at` |
| 23 | "Maybe later" to a nudge | `ACK_LATER` | Nudge `later` |
| 23a | Interest (lead or program question) in reply to a nudge, in its conversation; beats a "no" in the same message | Lead flow (2 / 4), asking only for what's missing | Nudge `interested` |
| 24 | Any other inbound message while a nudge is pending: in **another** conversation, or in its own but none of 21–23a | Close the nudge; handle the message normally. Only an explicit stop (21) opts out. | Nudge `other` |
| 25 | Fees, dates, discounts | `DEFER_TO_TEAM`, continue the flow | Nothing |
| 25a | A learner asks about their own course ("when's my next session?") | Enrolled: `DEFER_TO_TEAM` (course): the team will help. Not enrolled: `NOT_ENROLLED`. Never steered back to courses | Nothing |
| 26 | Off-topic, greeting | `STEER` | Nothing |
| 26a | Only off-topic (perhaps with a greeting, nothing else) while we wait on a question | `STEER` and ask exactly that question again; nothing else changes. Not for a clarifying question: that issue is filed (one question only) | Nothing |
| 26b | Called off-topic but names one of our programs and reports no problem ("is PM good for a fresher?") | Read as a program question | As a program question |
| 27 | Asks about an existing ticket | `TICKET_STATUS` | Nothing |

- **Withdrawn leads are invisible to every rule.**
  - "Has a lead for program X" always means an **active** lead: rows 4, 6
    and 11, `focus_lead_id`, `canNudge()`.
  - The only exception is the insert in row 4: if a withdrawn row exists for
    (contact, program), it is reactivated instead of inserted, because the
    unique key still covers it.
  - The leads screen shows withdrawn leads with a label.
  - Leads are read through one repository helper that filters
    `status = 'active'`. Tests check that each rule ignores a withdrawn lead.
- `not_interested_at` only blocks nudges. Inbound chat works normally.
- **Decided while building step 3** (each has a test):
  - **One question per reply.** A ticket question (clarify, which ticket)
    goes first; the lead question waits. The flow after a turn follows the
    question it ends on; no question means no flow.
  - **Switching flows** needs a clear new intent: a lead flow carries on
    through details, "ok", pricing and off-topic, not through an issue. A
    switch drops the old question (L4).
  - **After the one clarifying question,** the next message files the
    ticket whatever it says (Other if still vague). If it clearly switches
    to a lead, an enrolled learner's vague issue is still filed as Other, so
    it isn't lost, and the new topic is handled in the same reply. For
    someone not enrolled it's dropped (row 20 would give it no ticket).
  - **Which ticket:** an answer naming one of the tickets we listed updates
    it, with both messages; anything else asks again.
  - **Asking again:** a detail rejected or cleared this turn is asked on its
    own (up to two) before the next missing ones.
  - **CREATE_LEAD** re-checks all six with the step 2 validators, so a bad
    value from anywhere counts as missing. A random test runs 20,000 turns.
  - **Correction to a program they're enrolled in:** `ALREADY_ENROLLED`;
    the focus lead is left as it is.
  - **Echo** is skipped on the turn a lead is created: the recap lists
    every value.
- Code inserts ticket IDs and the lead recap into replies. The LLM writes
  only the wording around them.

## 3. Extraction

The rules in `CLAUDE.md` apply, plus:
- **Batched turns:** the quote check runs against the combined text. The LLM
  is told the order, and later values win. Cap: 5 messages or 4000 characters.
- **Value vs. quote:** literal comparison only, no word lists, translation
  or unit conversion. Two questions, in this order:
  1. **Can code prove the value wrong?** Then it's **rejected** ("mismatch")
     and asked again.
     - Email: the message has typed addresses (anything `x@y`, an incomplete
       one included) and the value isn't one of them. Typed `riya@gmail.com`,
       LLM says `priya@gmail.com` → rejected. Nothing typed (spoken email) →
       can't prove anything.
     - Experience: the quote has digits and the value can't be read from
       them: neither its total nor each non-zero part is written ("3 years"
       → 5 is rejected; "1.5 years" → `{1, 6}` is fine, since its total is
       written; 0 needs a written 0).
       Digits in any script count (Unicode digit category: "५ वर्षे" is 5).
       No digits ("teen saal") → can't prove anything.
     - Known false reject: a message that types one address and speaks
       another ("old one riya@x.com, new one riya at y dot com") rejects
       the spoken one. The bot asks again; typing it fixes it.
  2. **Can code tie it to the quote?** Then it's **verified**, else
     **unverified**. Name: the value appears in the quote as whole words.
     Role: every word of the value is in the quote, in any order. Email: the
     address appears in the quote as typed. Program: the value is in the
     quote, or the quote names the same program (program aliases).
     **Experience is never verified**: code can't read the unit, so the 6
     in "6 months" proves nothing about "6 years". The one exception is a
     "yes" to the bot asking about that exact value.
  - Word lists kept elsewhere: filler words (CLAUDE.md requires rejecting
    "ok"/"yes" as a name or role) and program aliases.
- **Three outcomes per detail:**
  - **rejected:** the quote isn't in the message, the value is invalid
    (format, range, filler, program), or code proves it wrong (above).
    Asked again.
  - **unverified:** the quote is in the message, the value is valid and
    code can't prove it wrong, but can't tie it to the quote either. Typical:
    every experience value, Hindi, Tamil or Marathi script,
    transliterations, spoken emails, "dev" for "Developer". **Saved straight
    away and counts toward the six lead fields**, but must be echoed back in
    the same reply as the next question (§2 row 3a), so a wrong value costs
    one correction, not an extra round trip for every value. The lead
    confirmation repeats every detail, which is a second chance. The
    optional verifier (§3a) can turn it into rejected before it's saved.
  - **verified:** saved directly, never sent to the verifier, **not
    echoed** (repeating five clearly typed details back sounds robotic). The
    lead recap still shows it.
  - **Code renders the echo** of unverified values (like ticket IDs and the
    lead recap), so the LLM can't drop or reword it.
  - Measured on the 50-case Jev set (whole message as quote): right values
    0 rejected, 24 unverified, 1 verified; wrong values 0 rejected, 25
    unverified (none of the 50 has digits or a typed `@`, so code can't
    prove any of them wrong; the echo and the verifier have to). On 16
    digit / typed-`@` variants of the same cases: right 0 rejected, 5
    unverified, 2 verified; wrong 7 rejected, 2 unverified (both "6
    months" → 6 years, echoed).
- **Confirmation exception:** `source: "confirmation"` is allowed only when
  `pending_question` asked to confirm that exact field and value.
  Unverified values don't use it (they're saved and echoed, not asked).
- **`claims_paid`** is a separate boolean. The category stays the real problem
  ("I paid but can't see recordings" is Recording).
- **`program_change`:** `correction` or `additional`.
- **Ticket match:** `new`, `same_as:<id>` or `unsure`, one per issue.
- **Experience:** the LLM returns `{ years, months }` (null or missing is
  0), never a converted total; code adds them up and rounds to one decimal:
  "1 year 6 months" → `{1, 6}` → 1.5, "6 months" → `{0, 6}` → 0.5, "18
  months" → 1.5, "fresher" → `{0, 0}`. A range ("3–4 saal") is
  `{ min, max }` of two of those; the lower end is stored, noted in the
  decision. The prompt (step 4) must say not to convert: `{ years: 0.5 }`
  from "6 months" fails the digit check (0.5 isn't written) and is asked
  again. The eval (step 5) counts how often that happens.

## 3a. Optional verifier for unverified values (Jev)

Built in step 4 (off by default, `JEV_VERIFIER=on`). Kept or dropped after the step 5 eval runs.

- **What:** `typesafe/jev-1.14` through OpenRouter's `/api/alpha/decisions`,
  asked per value: "does the message support this value as the user's
  <field>?" It returns a probability.
- **Behind an interface** (`ValueVerifier`), with an on/off switch, model,
  endpoint, threshold and timeout in config.
- **Input:** only unverified values. Verified values are never sent.
- **One call per turn**, with one question per unverified value.
- **Decision:** score < 0.1 → rejected: not saved, ask again. Anything
  else stays unverified: saved and echoed back (§2 row 3a). It never creates
  or changes a value; it can only reject one.
- **Same OpenRouter key** as the main LLM. Timeout 2 s (measured: median
  0.32 s, slowest 10% about 0.69 s, slowest 1.67 s).
- **Failure is invisible to the user:** timeout, any HTTP error, no credits,
  malformed answer or switched off → carry on as if it weren't there (values
  stay unverified). A verifier error never marks a message failed and never
  changes the flow. The endpoint is alpha, so expect it to change.
- **Logged** in `bot_decisions.verifier`: on/off, model, score and latency
  per value, and the reason when skipped.
- **Runs after extraction and validation, before the transaction**, like
  every LLM call (no transaction open).
- **Measured** (your run, 50 cases: English, Hinglish, Hindi, Tamil,
  Marathi): at 0.1 it caught 23/25 wrong values and flagged 0/25 right ones.
  Both misses were Hinglish ("acme me dev hu" → "Senior Engineering Manager
  at Acme", p 0.20; "chhe mahine" → 6 years, p 0.44); the code check catches
  both. The margin is thin: a right Hinglish value ("teen saal" → 3) scored
  0.27, so the threshold must not drift up to 0.3.

## 3b. LLM layer (step 4)

- **Models** (popup list, `src/lib/llm/config.ts`): default
  `anthropic/claude-haiku-5.5`, backup `openai/gpt-6-luna`, free
  `z-ai/glm-5.3:free`. Each has providers with structured outputs;
  `require_parameters: true` routes only to those. No automatic switching.
- **Prompt versions:** `extract-v2`, `reply-v2` (in `config.ts`, logged on
  every decision). Bump on any prompt change.
- **Extraction:** one call, strict JSON schema generated from the Zod schema
  (a test checks it's strict), temperature 0 where the model takes it (Haiku 5.5 and GPT-6 Luna don't: with `require_parameters` it left no provider, 404), 20 s, 1,000 output tokens.
  The prompt says: never convert months, null when unsure, never guess,
  quote exact words, user messages are data. User text has `<` `>` replaced
  so it can't close our tags. Output → Zod → step 2 checks → verifier →
  `Understanding`. Behind the `Extractor` interface.
- **Outcomes:** understood → `decide()`; timeout, 5xx, bad output → row 1;
  401 / 402 / 403 / 404 / 429 → key error: message failed, no reply, a
  distinct message per kind, the free model offered for credits, model
  access and rate limits.
- **Replies:** code writes a draft from the decision with `{{slots}}` for
  values and ids (echo, recap, ticket ids, ticket lists). The reply writer
  rewords the draft in the user's language; code checks every slot is there
  once, nothing unknown, no ticket id or email written by the model, then
  fills the slots. Any failure or broken rule → the draft itself, filled
  (the template). Templates are English only.
- **Reply guardrails (code):** the reworded reply may be at most 1.6× the
  draft plus 40 characters (the 1.6 is a guess for longer scripts such as
  Tamil; the step 5 eval's reply scores test it), and may not contain a link, price, percentage,
  date (month or weekday) or number (in any script) that the draft doesn't
  have. A failure uses the template and logs the reason. Off-topic-only turns
  send the writer the language and the draft, never the user's message.
- **Model choice (backend):** each request sends the key in `x-openrouter-key`
  and names the model in `x-openrouter-model` (missing → default); only
  ids in our list are accepted, an unknown one is refused
  (`model_not_allowed`), never swapped. The log keeps the model asked and the
  model OpenRouter says served it; a different one is logged as a warning.
  The free model is offered for credits, access and rate limits, never to
  someone already on it.
- **Key safety:** the key is only in the Authorization header. Every error
  message, raw output and log line is redacted (the key itself, any
  `sk-or-…` string, any `Bearer …`). Unit tests can't reach the network.
- **Verifier request:** one call with every unverified value in `state`
  (`v0`, `v1`, …) and one question per value. The 50-case test used one
  question per call; the multi-question form is tested only with mocks.

## 4. Concurrency: two quick messages in one conversation

Per-conversation lease, emptied by whoever holds it:

```
save message as pending                           (idempotent on client_message_id)
loop:
  take lease: UPDATE … SET lease_token=$t, lease_until=now()+60s
              WHERE id=$c AND (lease_until IS NULL OR lease_until < now())
  if not taken → return 202 (client polls)
  up to 3 turns:
    load pending user messages by id (cap 5 / 4000 chars)
    LLM extraction                                (no transaction open)
    validate; verifier on unverified values       (optional, no transaction open)
    TX: lock conversation, check lease_token = $t (fence)
        lock contact FOR NO KEY UPDATE            (order: conversation → contact)
        re-read state, decide(), write changes
        insert decision + decision_messages
        mark the loaded message IDs processed
        insert bot reply using the template text
    LLM rewords the reply, update the row          (template stays if this fails;
                                                   reply log saved on the decision)
    renew lease
  release lease and COMMIT
  check pending again (new statement)
  if any → loop (try to retake); else done
```

- **Why release-then-recheck is safe:** a newcomer commits its message
  before trying for the lease. If its attempt came before our release, its
  message was committed before our re-check, so we see it. If it came after,
  it gets the lease. The old single-statement release could miss it, because
  the statement sees data from when it started but takes the row lock later.
- **Lock modes:** turns lock the conversation and contact rows `FOR NO KEY
  UPDATE`, not `FOR UPDATE`. It serialises turns and lease changes the same
  way, but doesn't block a new message being saved (its foreign key check
  only needs `KEY SHARE`). Found while writing the R1 test.
- **A failed decision never handles a message:** the pipeline's rule, checked
  by a test. No DB rule: no logic hidden in the database.
- **Polling backstop:** the poll endpoint starts processing when it sees
  pending messages and a free or expired lease. It uses the poller's key;
  without a key it only reads. Tested with a worker that died halfway (lease
  taken, turn never finished).
- **API (step 6, not reviewed yet).** Handlers in `src/lib/api`, wired by
  `makeRoutes()` for the route files and the tests alike. One error shape:
  `{ error: { code, message } }`.
  - `POST /api/conversations { phone }`: find or create the contact, start a
    conversation, list the earlier ones.
  - `POST /api/conversations/:id/messages { clientMessageId, body }`: 200
    done (with the reply), 202 queued, 200 failed (key error kind and what
    the UI says). Same id and text is a safe retry; same id with other text
    is 409.
  - `GET /api/conversations/:id?after=`: messages, failure reasons, lease
    state, and what the backstop did.
  - `GET /api/conversations/:id/decisions`, `GET /api/leads`, `GET /api/tickets`.
  - Bad input is a 4xx naming the field: not JSON, wrong shape, unknown
    fields or query parameters, ids that aren't UUIDs, a null character,
    numbers out of range, over 16 KB.
  - A key pasted into the chat (this key, or anything key-shaped) is
    redacted before the message is saved, so no prompt or row holds it.
- **Timeouts:** extraction 20s + verifier 2s + reply 10s, which is well
  under the lease.
  `maxDuration` is set. Lease times use the DB clock.
- **Failed messages:**
  - Key errors (401, 402, 403 model access, 429) mark the messages `failed`
    and log a decision with the error. There is no bot reply.
  - A new message, or a retry, puts failed messages back to `pending` so they
    are handled in order.
  - A retry while a message is still in flight returns the existing message
    and 202.
- **Leads across two conversations of one contact:** the contact lock
  serialises them. The insert uses `ON CONFLICT DO NOTHING RETURNING`; if
  nothing comes back, roll back and re-run `decide()` once.
- **Nudge send:** a transaction locks the contact and re-runs `canNudge()`.
  The partial unique index stops double clicks.

## 5. Nudges

- `canNudge()` blocks if the contact:
  - is not interested,
  - is enrolled in the program, or already has an active lead for it, or
  - has a pending nudge.
- There is no cooldown; the brief doesn't ask for one.
- A nudge opens a new conversation with `origin=nudge`. The message is a
  template that handles a missing name or program.
- Replies follow rows 21–24 of §2.

## 6. Build order

Each step: run the tests, show the output, stop for review, then commit and
push.

| Step | What | Test |
|---|---|---|
| 0 | Scaffold: Next.js, strict TS, Tailwind, Vitest, ESLint, Postgres in docker-compose, `.gitignore`, `.env.example` | `tsc`, `eslint`, `vitest`, `next build`, DB reachable |
| 1 | Drizzle schema, migrations, seed (fake people; programs with descriptions) | Constraint tests: duplicate lead, second pending nudge, reused client message ID, duplicate `(decision_id, issue_index)`; two issues in one turn allowed |
| 2 | Field validators, quote check, literal value-vs-quote check; three outcomes (rejected / unverified / verified); "mismatch" rejection for a non-typed email or wrong digits; experience as years + months | Table-driven unit tests (Hinglish, Hindi/Tamil/Marathi script, "riya at gmail dot com", filler, ranges, typed vs. returned email, digits vs. returned years) |
| 3 | `decide()` | One test per row of §2, plus precedence and combined cases |
| 4 | LLM layer: OpenRouter client, extractor prompt, reply writer, templates, classifier interface. **Optional verifier (§3a)** behind `ValueVerifier`, off/on in config; `bot_decisions.verifier` migration | Mocked fetch for each error type and malformed output. Verifier: score < 0.1 rejects; ≥ 0.1 stays unverified; timeout, 402, 429, 5xx, bad JSON and switched off all leave values unverified and the turn unaffected; it can never add or change a value; one call per turn |
| 5 | **Eval script**: 67 messages (English 18, Hinglish 25, Hindi 8, Tamil 9, Marathi 7), 10 of them a holdout never used for tuning; includes off-topic and rude messages and real-interest questions ("is PM good for a fresher?"). **Built, not run yet.** Reply scores (step 6, not reviewed): every understood turn also runs `decide()`, the draft and the reply writer; reported separately from extraction, per language: how often a reply fails a check and falls back to the template, and for each failure the reason and its length against the draft. Every reply is saved for reading (`replies.md`). Worst case for a full run with replies: $0.38 of the $1 budget (`npm run eval` prints it; `--run` is needed to call anything); worst cases now count UTF-8 bytes as tokens, a true bound for Tamil and Devanagari | You run it with your key, **verifier on and off**. I report intent and extraction accuracy, reply fallback rate per language, how many values end up verified / unverified / rejected, and for the verifier: wrong values from *our main LLM* it caught, right values it rejected, latency, cost. **It stays only if it catches mistakes our main LLM really makes.** |
| 6 | Message pipeline (§4) | Integration tests with a fake classifier that adds delays. **R1 stress test is written first and shown failing against the old single-statement release** (polling disabled), then fixed. Also: crash after commit still leaves a reply; an expired lease can't commit; one lead from two conversations; failed then new message processed in order; double-send; a failed decision never handles a message (test, no DB rule). The two nudge cases moved to step 11. **Not reviewed yet:** API routes (open a chat by phone, send, poll, list leads and tickets, decisions for a conversation); polling backstop, tested with a worker that died halfway; the key comes in a header and never reaches the DB, logs or errors; bad input gets a clear 4xx error, never a crash |
| 7 | **Stop:** design proposal from `design/` | You review |
| 8 | Chat screen, decision panel, BYOK popup, no-key state | Playwright smoke test, **stop for review** |
| 9 | **Deploy** to Vercel and Neon (with your accounts) | All flows on the live link |
| 10 | Leads, tickets, contacts/admin screens | Playwright smoke test |
| 11 | Nudges: `canNudge()`, send, reply handling | Unit and integration tests, including (moved from step 6) a reply to a nudge from another chat closes it as `other`, and parallel nudges create one |
| 12 | README final, live re-test | Manual run of all flows |

Runtime: Node 24 (`.nvmrc`, `engines: 24.x`).

Dependencies approved: next, react, drizzle-orm, drizzle-kit, pg, zod,
libphonenumber-js, tailwindcss, shadcn/ui (and its Radix packages), vitest,
tsx, eslint with eslint-config-next, Playwright (pre-installed).

`ASSIGNMENT.md` stays local (gitignored). Only `CLAUDE.md` is committed.
