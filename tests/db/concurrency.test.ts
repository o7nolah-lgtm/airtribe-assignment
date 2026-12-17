import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type { Client } from "pg";
import { describe, expect, it } from "vitest";
import { contacts, decisionMessages, leads, nudges } from "@/db/schema";
import {
  fakePhone,
  makeBotMessage,
  makeContact,
  makeConversation,
  makeDecision,
  makeProgram,
  makeUserMessage,
  setupTestDb,
} from "./helpers";
import { race } from "./race";

// Each case forces a real overlap (see race.ts): the second write is shown to
// be blocked by the first before the first finishes. Then:
//   commit   → the second write must see the first and not duplicate it
//   rollback → the second write must succeed, so nothing is lost

const db = setupTestDb();

describe("two chats opened at once for a new phone", () => {
  const upsert = (phone: string) => async (c: Client) =>
    (
      await c.query<{ id: string }>(
        `INSERT INTO contacts (phone) VALUES ($1)
         ON CONFLICT (phone) DO UPDATE SET phone = excluded.phone
         RETURNING id`,
        [phone],
      )
    ).rows[0]!.id;

  it("first commits: both get the same contact", async () => {
    const phone = fakePhone();
    const r = await race(upsert(phone), "commit");
    expect(r.b).toEqual({ ok: true, value: r.a });
    expect(await db.$count(contacts, eq(contacts.phone, phone))).toBe(1);
  });

  it("first rolls back: the second still creates the contact", async () => {
    const phone = fakePhone();
    const r = await race(upsert(phone), "rollback");
    expect(r.b.ok).toBe(true);
    expect(await db.$count(contacts, eq(contacts.phone, phone))).toBe(1);
  });
});

describe("two lead inserts at once for the same contact and program", () => {
  async function setup() {
    const program = await makeProgram(db);
    const contact = await makeContact(db);
    const insert = async (c: Client) =>
      (
        await c.query<{ id: string }>(
          `INSERT INTO leads (contact_id, program_id, full_name, email, phone, years_experience, job_role)
           VALUES ($1, $2, 'Test Person', 'test.person@example.com', $3, 2, 'Engineer at Testco')
           ON CONFLICT (contact_id, program_id) DO NOTHING
           RETURNING id`,
          [contact.id, program.id, contact.phone],
        )
      ).rowCount;
    return { contact, insert };
  }

  it("first commits: the second inserts nothing and can tell it lost", async () => {
    const { contact, insert } = await setup();
    const r = await race(insert, "commit");
    expect(r.a).toBe(1);
    // rowCount 0 is the signal for the pipeline to re-run decide() (PLAN.md §4).
    expect(r.b).toEqual({ ok: true, value: 0 });
    expect(await db.$count(leads, eq(leads.contactId, contact.id))).toBe(1);
  });

  it("first rolls back: the second creates the lead", async () => {
    const { contact, insert } = await setup();
    const r = await race(insert, "rollback");
    expect(r.b).toEqual({ ok: true, value: 1 });
    expect(await db.$count(leads, eq(leads.contactId, contact.id))).toBe(1);
  });
});

describe("two nudges sent at once to the same contact", () => {
  async function setup() {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    const msg = await makeBotMessage(db, conv.id);
    const send = async (c: Client) =>
      (
        await c.query(
          `INSERT INTO nudges (id, contact_id, conversation_id, message_id) VALUES ($1, $2, $3, $4)`,
          [randomUUID(), contact.id, conv.id, msg.id],
        )
      ).rowCount;
    return { contact, send };
  }

  it("first commits: the second is rejected by the one-pending-nudge index", async () => {
    const { contact, send } = await setup();
    const r = await race(send, "commit");
    expect(r.b.ok).toBe(false);
    if (!r.b.ok) {
      expect(r.b.error.code).toBe("23505");
      expect(r.b.error.constraint).toBe("nudges_one_pending_per_contact");
    }
    expect(await db.$count(nudges, eq(nudges.contactId, contact.id))).toBe(1);
  });

  it("first rolls back: the second nudge goes through", async () => {
    const { contact, send } = await setup();
    const r = await race(send, "rollback");
    expect(r.b).toEqual({ ok: true, value: 1 });
    expect(await db.$count(nudges, eq(nudges.contactId, contact.id))).toBe(1);
  });
});

describe("the same message handled by two turns at once", () => {
  it("the second turn cannot claim the message, so it can't create anything twice", async () => {
    const contact = await makeContact(db);
    const conv = await makeConversation(db, contact.id);
    const msg = await makeUserMessage(db, conv.id);
    const [d1, d2] = [await makeDecision(db, conv.id), await makeDecision(db, conv.id)];
    const decisions = [d1.id, d2.id];
    let turn = 0;
    const link = async (c: Client) =>
      (
        await c.query(`INSERT INTO decision_messages (decision_id, message_id, handled) VALUES ($1, $2, true)`, [
          decisions[turn++],
          msg.id,
        ])
      ).rowCount;

    const r = await race(link, "commit");
    expect(r.b.ok).toBe(false);
    if (!r.b.ok) expect(r.b.error.constraint).toBe("decision_messages_one_handled_per_message");
    expect(await db.$count(decisionMessages, eq(decisionMessages.messageId, msg.id))).toBe(1);
  });
});
