# Plan: Airtribe chat bot

Approved plan. `CLAUDE.md` holds the working rules and `ASSIGNMENT.md` the
brief; this file holds the design decisions and build order.

## 1. Database schema

| Table | Key columns | Constraints / notes |
|---|---|---|
| `programs` | id, slug, name, description, active | `UNIQUE(slug)`. `description` is a short generic text the bot may quote. No fees or dates. |
| `contacts` | id, phone (E.164), name, email, job_role, years_experience (numeric(3,1)), interested_program_id, not_interested_at, created_at, updated_at | `UNIQUE(phone)`. Partial lead details live here so later conversations and nudges reuse them. Created with `INSERT … ON CONFLICT (phone) DO UPDATE … RETURNING`. Phone normalised with libphonenumber, default region IN. |
| `enrollments` | contact_id, program_id, cohort | `UNIQUE(contact_id, program_id)`. "Enrolled" means a row exists. |
| `conversations` | id, contact_id, origin (`inbound`/`nudge`), active_flow (`none`/`lead`/`ticket`), pending_question jsonb, focus_lead_id, lease_token, lease_until, created_at, last_message_at | `focus_lead_id` is the lead being discussed, used for corrections. Lease: §3. |
| `messages` | id (bigint identity), conversation_id, role (`user`/`bot`), body, client_message_id, status, decision_id (bot replies only), created_at | `UNIQUE(conversation_id, client_message_id)`. Ordered by `id`, not a per-conversation seq. User status: `pending`/`processed`/`failed`. Bot status: `template`/`final`. |
| `bot_decisions` | id, conversation_id, intents, extracted jsonb, rejected jsonb (field, value, reason), actions jsonb, rules_fired, outcome (`applied`/`no_change`/`failed`), model, prompt_version, latency_ms, tokens_in/out, raw_output, error, extraction_fallback, reply_fallback, created_at | One row per turn, **every** turn, including fallbacks, key errors and turns that save nothing. |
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
| 3 | Program unclear or not in the list | `ASK_PROGRAM` with the options | Nothing |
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
| 24 | Any inbound message from a contact with a pending nudge, in **another** conversation | Close the nudge; handle the message normally. Only an explicit stop (21) opts out. | Nudge `other` |
| 25 | Fees, dates, discounts | `DEFER_TO_TEAM`, continue the flow | Nothing |
| 26 | Off-topic, greeting | `STEER` | Nothing |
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
- Code inserts ticket IDs and the lead recap into replies. The LLM writes
  only the wording around them.

## 3. Extraction

The rules in `CLAUDE.md` apply, plus:
- **Batched turns:** the quote check runs against the combined text. The LLM
  is told the order, and later values win. Cap: 5 messages or 4000 characters.
- **Confirmation exception:** `source: "confirmation"` is allowed only when
  `pending_question` asked to confirm that exact field and value.
- **`claims_paid`** is a separate boolean. The category stays the real problem
  ("I paid but can't see recordings" is Recording).
- **`program_change`:** `correction` or `additional`.
- **Ticket match:** `new`, `same_as:<id>` or `unsure`, one per issue.
- **Experience** has one decimal: "1.5 years" → 1.5, "6 months" → 0.5,
  "fresher" → 0. The validator rounds to one decimal. A range ("3–4 saal")
  stores the lower number, noted in the decision.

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
    TX: lock conversation, check lease_token = $t (fence)
        lock contact FOR UPDATE                   (order: conversation → contact)
        re-read state, decide(), write changes
        insert decision + decision_messages
        mark the loaded message IDs processed
        insert bot reply using the template text
    LLM rewords the reply, update the row          (template stays if this fails)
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
- **Polling backstop:** the poll endpoint starts processing when it sees
  pending messages and a free or expired lease. It uses the poller's key.
- **Timeouts:** extraction 20s + reply 10s, which is well under the lease.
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
| 2 | Field validators and quote check | Table-driven unit tests (Hinglish, "riya at gmail dot com", filler, ranges) |
| 3 | `decide()` | One test per row of §2, plus precedence and combined cases |
| 4 | LLM layer: OpenRouter client, extractor prompt, reply writer, templates, classifier interface | Mocked fetch for each error type and malformed output |
| 5 | **Eval script** (25 messages) | You run it with your key; I report intent and extraction accuracy |
| 6 | Message pipeline (§4) | Integration tests with a fake classifier that adds delays. **R1 stress test is written first and shown failing against the old single-statement release** (polling disabled), then fixed. Also: crash after commit still leaves a reply; an expired lease can't commit; one lead from two conversations; failed then new message processed in order; reply to a nudge from another chat closes it as `other`; parallel nudges create one |
| 7 | **Stop:** design proposal from `design/` | You review |
| 8 | Chat screen, decision panel, BYOK popup, no-key state | Playwright smoke test, **stop for review** |
| 9 | **Deploy** to Vercel and Neon (with your accounts) | All flows on the live link |
| 10 | Leads, tickets, contacts/admin screens | Playwright smoke test |
| 11 | Nudges: `canNudge()`, send, reply handling | Unit and integration tests |
| 12 | README final, live re-test | Manual run of all flows |

Runtime: Node 24 (`.nvmrc`, `engines: 24.x`).

Dependencies approved: next, react, drizzle-orm, drizzle-kit, pg, zod,
libphonenumber-js, tailwindcss, shadcn/ui (and its Radix packages), vitest,
tsx, eslint with eslint-config-next, Playwright (pre-installed).

`ASSIGNMENT.md` stays local (gitignored). Only `CLAUDE.md` is committed.
