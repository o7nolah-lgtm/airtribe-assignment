import { randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { botDecisions, contacts, conversations, decisionMessages, leads, messages, nudges, tickets } from "@/db/schema";
import {
  expectViolation,
  fakePhone,
  makeBotMessage,
  makeContact,
  makeConversation,
  makeDecision,
  makeProgram,
  makeUserMessage,
  setupTestDb,
} from "./helpers";

const db = setupTestDb();

function leadValues(contactId: string, programId: string, phone: string) {
  return {
    contactId,
    programId,
    fullName: "Test Person",
    email: "test.person@example.com",
    phone,
    yearsExperience: 2,
    jobRole: "Engineer at Testco",
  };
}

describe("contacts", () => {
  it("rejects a second contact with the same phone", async () => {
    const phone = fakePhone();
    await makeContact(db, { phone });
    await expectViolation(makeContact(db, { phone }), "contacts_phone_unique");
  });

  it("rejects a phone that is not E.164", async () => {
    await expectViolation(makeContact(db, { phone: "09990000001" }), "contacts_phone_e164");
  });

  it("rejects experience outside 0..50", async () => {
    await expectViolation(makeContact(db, { yearsExperience: 51 }), "contacts_years_experience_range");
    await expectViolation(makeContact(db, { yearsExperience: -1 }), "contacts_years_experience_range");
  });
});

describe("leads: one per contact per program", () => {
  it("rejects a second lead for the same contact and program", async () => {
    const program = await makeProgram(db);
    const contact = await makeContact(db);
    await db.insert(leads).values(leadValues(contact.id, program.id, contact.phone));
    await expectViolation(
      db.insert(leads).values(leadValues(contact.id, program.id, contact.phone)),
      "leads_contact_program_uq",
    );
  });

  it("a withdrawn lead still blocks a new row (it must be reactivated instead)", async () => {
    const program = await makeProgram(db);
    const contact = await makeContact(db);
    await db
      .insert(leads)
      .values({ ...leadValues(contact.id, program.id, contact.phone), status: "withdrawn" });
    await expectViolation(
      db.insert(leads).values(leadValues(contact.id, program.id, contact.phone)),
      "leads_contact_program_uq",
    );
  });

  it("allows the same contact to have leads for two programs", async () => {
    const [pm, da] = [await makeProgram(db), await makeProgram(db)];
    const contact = await makeContact(db);
    await db.insert(leads).values(leadValues(contact.id, pm.id, contact.phone));
    await db.insert(leads).values(leadValues(contact.id, da.id, contact.phone));
    const rows = await db.select().from(leads).where(eq(leads.contactId, contact.id));
    expect(rows).toHaveLength(2);
  });

  it("rejects blank required fields and a bad email", async () => {
    const program = await makeProgram(db);
    const contact = await makeContact(db);
    const base = leadValues(contact.id, program.id, contact.phone);
    await expectViolation(db.insert(leads).values({ ...base, fullName: "  " }), "leads_full_name_not_blank");
    await expectViolation(db.insert(leads).values({ ...base, jobRole: "" }), "leads_job_role_not_blank");
    await expectViolation(db.insert(leads).values({ ...base, email: "riya at gmail" }), "leads_email_shape");
  });
});

describe("messages: idempotent client IDs", () => {
  it("rejects a reused client message ID in the same conversation", async () => {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    const clientId = randomUUID();
    await makeUserMessage(db, conv.id, clientId);
    await expectViolation(makeUserMessage(db, conv.id, clientId), "messages_conversation_client_id_uq");
  });

  it("allows the same client ID in a different conversation", async () => {
    const contact = await makeContact(db);
    const [a, b] = [await makeConversation(db, contact.id), await makeConversation(db, contact.id)];
    const clientId = randomUUID();
    await makeUserMessage(db, a.id, clientId);
    await expect(makeUserMessage(db, b.id, clientId)).resolves.toBeDefined();
  });

  it("allows many bot messages without client IDs", async () => {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    await makeBotMessage(db, conv.id);
    await expect(makeBotMessage(db, conv.id)).resolves.toBeDefined();
  });

  it("requires a client ID on user messages", async () => {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    await expectViolation(
      db.insert(messages).values({ conversationId: conv.id, role: "user", body: "hi", status: "pending" }),
      "messages_user_has_client_id",
    );
  });

  it("rejects a status that doesn't fit the role, and empty bodies", async () => {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    await expectViolation(
      db.insert(messages).values({ conversationId: conv.id, role: "bot", body: "x", status: "pending" }),
      "messages_status_matches_role",
    );
    await expectViolation(
      db.insert(messages).values({
        conversationId: conv.id,
        role: "user",
        body: "",
        clientMessageId: randomUUID(),
        status: "pending",
      }),
      "messages_body_not_empty",
    );
  });

  it("orders messages by a global identity, not a per-conversation counter", async () => {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    // Parallel inserts into one conversation must never collide.
    const rows = await Promise.all(Array.from({ length: 10 }, () => makeUserMessage(db, conv.id)));
    expect(new Set(rows.map((r) => r.id)).size).toBe(10);
  });
});

describe("decision_messages: every attempt is linked, one handles the message", () => {
  async function setup() {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    const msg = await makeUserMessage(db, conv.id);
    const decision = (outcome: "applied" | "no_change" | "failed") =>
      db.insert(botDecisions).values({ conversationId: conv.id, outcome }).returning().then((r) => r[0]!);
    return { conv, msg, decision };
  }

  it("links two failed attempts and the retry that handles the message", async () => {
    const { msg, decision } = await setup();
    const [f1, f2, ok] = [await decision("failed"), await decision("failed"), await decision("applied")];
    await db.insert(decisionMessages).values({ decisionId: f1.id, messageId: msg.id, handled: false });
    await db.insert(decisionMessages).values({ decisionId: f2.id, messageId: msg.id, handled: false });
    await db.insert(decisionMessages).values({ decisionId: ok.id, messageId: msg.id, handled: true });

    const links = await db
      .select({ decisionId: decisionMessages.decisionId, handled: decisionMessages.handled })
      .from(decisionMessages)
      .where(eq(decisionMessages.messageId, msg.id));
    expect(links).toHaveLength(3);
    expect(links.filter((l) => l.handled).map((l) => l.decisionId)).toEqual([ok.id]);
  });

  it("a turn that ended in a fallback still counts as the one that handled it", async () => {
    const { msg, decision } = await setup();
    const fallback = await decision("no_change");
    await db.insert(decisionMessages).values({ decisionId: fallback.id, messageId: msg.id, handled: true });
    const other = await decision("applied");
    await expectViolation(
      db.insert(decisionMessages).values({ decisionId: other.id, messageId: msg.id, handled: true }),
      "decision_messages_one_handled_per_message",
    );
  });

  it("rejects a second decision that handles the same message", async () => {
    const { msg, decision } = await setup();
    const [d1, d2] = [await decision("applied"), await decision("applied")];
    await db.insert(decisionMessages).values({ decisionId: d1.id, messageId: msg.id, handled: true });
    await expectViolation(
      db.insert(decisionMessages).values({ decisionId: d2.id, messageId: msg.id, handled: true }),
      "decision_messages_one_handled_per_message",
    );
  });

  it("allows one decision to handle several messages (a batched turn)", async () => {
    const { conv, msg, decision } = await setup();
    const m2 = await makeUserMessage(db, conv.id);
    const d = await decision("applied");
    await db.insert(decisionMessages).values([
      { decisionId: d.id, messageId: msg.id, handled: true },
      { decisionId: d.id, messageId: m2.id, handled: true },
    ]);
    expect(await db.$count(decisionMessages, eq(decisionMessages.decisionId, d.id))).toBe(2);
  });

  it("requires handled to be set explicitly", async () => {
    const { msg, decision } = await setup();
    const d = await decision("applied");
    await expect(
      db.execute(sql`INSERT INTO decision_messages (decision_id, message_id) VALUES (${d.id}, ${msg.id})`),
    ).rejects.toThrow();
  });
});

describe("years of experience: one decimal", () => {
  it("accepts 1.5 and 0.5 and reads them back as numbers", async () => {
    const a = await makeContact(db, { yearsExperience: 1.5 });
    const b = await makeContact(db, { yearsExperience: 0.5 });
    const rows = await db.select({ y: contacts.yearsExperience }).from(contacts).where(eq(contacts.id, a.id));
    expect(rows[0]!.y).toBe(1.5);
    expect(b.yearsExperience).toBe(0.5);
  });

  it("accepts the bounds 0 and 50, rejects 50.1", async () => {
    await expect(makeContact(db, { yearsExperience: 0 })).resolves.toBeDefined();
    await expect(makeContact(db, { yearsExperience: 50 })).resolves.toBeDefined();
    await expectViolation(makeContact(db, { yearsExperience: 50.1 }), "contacts_years_experience_range");
  });

  it("rounds a second decimal (the validator rounds before this)", async () => {
    const c = await makeContact(db, { yearsExperience: 1.55 });
    expect(c.yearsExperience).toBe(1.6);
  });

  it("leads store a decimal too", async () => {
    const program = await makeProgram(db);
    const contact = await makeContact(db);
    const [lead] = await db
      .insert(leads)
      .values({ ...leadValues(contact.id, program.id, contact.phone), yearsExperience: 0.5 })
      .returning();
    expect(lead!.yearsExperience).toBe(0.5);
  });
});

describe("tickets: retries are safe, two issues per message are allowed", () => {
  async function setup() {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    const decision = await makeDecision(db, conv.id);
    const ticket = (issueIndex: number, extra: Partial<typeof tickets.$inferInsert> = {}) =>
      db
        .insert(tickets)
        .values({
          contactId: contact.id,
          conversationId: conv.id,
          decisionId: decision.id,
          issueIndex,
          category: "payment",
          summary: "Payment failed",
          details: "Card was charged, no confirmation",
          verified: true,
          ...extra,
        })
        .returning();
    return { ticket };
  }

  it("allows two issues from the same turn and numbers them TKT-1001, TKT-1002", async () => {
    const { ticket } = await setup();
    const [a] = await ticket(0);
    const [b] = await ticket(1, { category: "recording", summary: "Recording missing" });
    expect([a!.publicId, b!.publicId]).toEqual(["TKT-1001", "TKT-1002"]);
  });

  it("rejects writing the same issue of the same turn twice", async () => {
    const { ticket } = await setup();
    await ticket(0);
    await expectViolation(ticket(0), "tickets_decision_issue_uq");
  });

  it("rejects a cohort without a program", async () => {
    const { ticket } = await setup();
    await expectViolation(ticket(0, { cohort: "Cohort 12" }), "tickets_cohort_needs_program");
  });
});

describe("nudges: at most one unanswered per contact", () => {
  async function setup() {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    const msg = await makeBotMessage(db, conv.id);
    const nudge = (extra: Partial<typeof nudges.$inferInsert> = {}) =>
      db
        .insert(nudges)
        .values({ contactId: contact.id, conversationId: conv.id, messageId: msg.id, ...extra })
        .returning();
    return { contact, nudge };
  }

  it("rejects a second pending nudge", async () => {
    const { nudge } = await setup();
    await nudge();
    await expectViolation(nudge(), "nudges_one_pending_per_contact");
  });

  it("allows a new nudge once the previous one was answered", async () => {
    const { contact, nudge } = await setup();
    await nudge();
    await db
      .update(nudges)
      .set({ outcome: "later", answeredAt: new Date() })
      .where(eq(nudges.contactId, contact.id));
    await expect(nudge()).resolves.toHaveLength(1);
  });

  it("keeps outcome and answered_at consistent", async () => {
    const { nudge } = await setup();
    await expectViolation(nudge({ answeredAt: new Date() }), "nudges_answered_iff_not_pending");
    await expectViolation(nudge({ outcome: "declined" }), "nudges_answered_iff_not_pending");
  });
});

describe("conversations", () => {
  it("lease token and expiry are set together or not at all", async () => {
    const contact = await makeContact(db);
    await expectViolation(
      db.insert(conversations).values({ contactId: contact.id, leaseToken: randomUUID() }),
      "conversations_lease_pair",
    );
  });
});

describe("conversations: refusal counts (row 2a)", () => {
  it("start empty and store a count per detail", async () => {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    const [fresh] = await db.select().from(conversations).where(eq(conversations.id, conv.id));
    expect(fresh!.refusals).toEqual({});

    await db.update(conversations).set({ refusals: { email: 2 } }).where(eq(conversations.id, conv.id));
    const [after] = await db.select().from(conversations).where(eq(conversations.id, conv.id));
    expect(after!.refusals).toEqual({ email: 2 });
  });

  it("can't be null", async () => {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    const err = await db.execute(sql`UPDATE conversations SET refusals = NULL WHERE id = ${conv.id}`).catch((e: unknown) => e);
    expect((err as { cause?: { code?: string } }).cause?.code).toBe("23502"); // not_null_violation
  });
});

describe("bot_decisions: served model and reply log (step 6)", () => {
  it("stores the model OpenRouter served and the reply writer's log", async () => {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    const decision = await makeDecision(db, conv.id);
    expect([decision.servedModel, decision.replyLog]).toEqual([null, null]);
    const replyLog = { model: "z-ai/glm-5.3:free", servedModel: "z-ai/glm-5.3", fallback: "number not in the draft" };
    await db.update(botDecisions).set({ servedModel: "z-ai/glm-5.3", replyLog }).where(eq(botDecisions.id, decision.id));
    const [row] = await db.select().from(botDecisions).where(eq(botDecisions.id, decision.id));
    expect([row!.servedModel, row!.replyLog]).toEqual(["z-ai/glm-5.3", replyLog]);
  });
});

describe("bot_decisions.verifier (step 4)", () => {
  it("stores the verifier report, and is null when it didn't run", async () => {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    const decision = await makeDecision(db, conv.id);
    expect(decision.verifier).toBeNull();

    const report = { enabled: true, model: "typesafe/jev-1.14", latencyMs: 312, scores: [{ field: "email", score: 0.02, rejected: true }] };
    await db.update(botDecisions).set({ verifier: report }).where(eq(botDecisions.id, decision.id));
    const [row] = await db.select().from(botDecisions).where(eq(botDecisions.id, decision.id));
    expect(row!.verifier).toEqual(report);
  });
});
