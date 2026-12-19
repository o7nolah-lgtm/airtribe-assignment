// "Who do you want to chat as?": people from the database, and new visitors
// on the next free demo number (the seeded people's range). Plus what the
// decision panel reads for a support chat: its tickets, and which details
// were refused.

import { eq } from "drizzle-orm";
import { Client } from "pg";
import { describe, expect, it } from "vitest";
import { contacts, conversations, enrollments, leads } from "@/db/schema";
import { setupTestDb } from "../helpers";
import { testDbUrl } from "../test-db-url";
import { FakeExtractor, understood } from "../pipeline/fakes";
import { world } from "../pipeline/setup";
import { apiFor, fakeKey, message, read } from "./client";

const db = setupTestDb();
const KEY = fakeKey();

const charged = new FakeExtractor((req) =>
  understood(req, {
    intents: ["support_issue"],
    issues: [{ category: "payment", summary: "Charged twice", details: req.messageText, vague: false, claims_paid: true, program: null, match: "new", ticket: null }],
  }),
);

describe("POST /api/conversations { newVisitor: true }", () => {
  it("gives each new visitor the next free demo number", async () => {
    await db.insert(contacts).values([{ phone: "+919990000015" }, { phone: "+919990000003" }]);
    const api = apiFor(db, charged);
    const [a, b] = await Promise.all([read(api.open({ newVisitor: true })), read(api.open({ newVisitor: true }))]);
    expect([a.status, b.status]).toEqual([201, 201]);
    const phones = [a.body!.contact.phone, b.body!.contact.phone].sort();
    expect(phones).toEqual(["+919990000016", "+919990000017"]);
    expect(a.body!.contact.id).not.toBe(b.body!.contact.id);
  });

  // Forced, not hoped for: a lock that lets reads through but holds writes
  // makes both clicks read the same free number and try to insert the
  // same new one. Only then is the lock released.
  it("two clicks at the same moment get two numbers and two contacts", async () => {
    await db.insert(contacts).values({ phone: "+919990000015" });
    const api = apiFor(db, charged);
    const locker = new Client({ connectionString: testDbUrl() });
    await locker.connect();
    try {
      await locker.query("BEGIN; LOCK TABLE contacts IN SHARE MODE");
      const clicks = [read(api.open({ newVisitor: true })), read(api.open({ newVisitor: true }))] as const;
      await waitForBlockedInserts(locker, 2);
      await locker.query("COMMIT");
      const [a, b] = await Promise.all(clicks);

      expect([a.status, b.status]).toEqual([201, 201]);
      expect([a.body!.contact.phone, b.body!.contact.phone].sort()).toEqual(["+919990000016", "+919990000017"]);
      expect(a.body!.contact.id).not.toBe(b.body!.contact.id);
      expect(await db.$count(contacts)).toBe(3);
      for (const r of [a, b]) {
        const [conv] = await db.select().from(conversations).where(eq(conversations.id, r.body!.conversation.id));
        expect(conv!.contactId).toBe(r.body!.contact.id);
      }
    } finally {
      await locker.end();
    }
  });

  it("a number typed near the top of the range doesn't use the rest up", async () => {
    await db.insert(contacts).values({ phone: "+919990000015" });
    const api = apiFor(db, charged);
    expect((await read(api.open({ phone: "+919990099999" }))).status).toBe(201);
    const a = await read(api.open({ newVisitor: true }));
    const b = await read(api.open({ newVisitor: true }));
    expect([a.status, b.status]).toEqual([201, 201]);
    expect([a.body!.contact.phone, b.body!.contact.phone]).toEqual(["+919990000016", "+919990000017"]);
  });

  it("takes a phone or newVisitor, not both and not neither", async () => {
    const api = apiFor(db, charged);
    expect((await read(api.open({ phone: "98765 43210", newVisitor: true }))).status).toBe(400);
    expect((await read(api.open({}))).status).toBe(400);
  });
});

describe("GET /api/contacts", () => {
  it("lists people from the database with what the picker says about them", async () => {
    const { pm, da } = await world(db);
    const [learner, visitor, quiet] = await db
      .insert(contacts)
      .values([
        { phone: "+919990000001", name: "Kavya Iyer" },
        { phone: "+919990000011", name: "Riya Sharma", interestedProgramId: da.id },
        { phone: "+919990000014", name: "Sana Qureshi", notInterestedAt: new Date() },
      ])
      .returning();
    await db.insert(enrollments).values({ contactId: learner!.id, programId: pm.id, cohort: "Cohort 8" });
    const [conv] = await db.insert(conversations).values({ contactId: visitor!.id }).returning();
    await db.insert(leads).values({
      contactId: visitor!.id, conversationId: conv!.id, programId: pm.id, fullName: "Riya Sharma", email: "riya@example.com",
      phone: visitor!.phone, yearsExperience: 2, jobRole: "Analyst",
    });

    const r = await read(apiFor(db, charged).contacts());
    expect(r.status).toBe(200);
    const byPhone = Object.fromEntries((r.body!.contacts as { phone: string }[]).map((c) => [c.phone, c]));
    expect(byPhone["+919990000001"]).toMatchObject({ name: "Kavya Iyer", enrollments: [{ programName: "Product Management", cohort: "Cohort 8" }] });
    expect(byPhone["+919990000011"]).toMatchObject({ interestedProgram: { name: "Data Analytics" }, leads: [{ programName: "Product Management", status: "active" }] });
    expect(byPhone[quiet!.phone]).toMatchObject({ notInterested: true });
  });

  it("a bad limit is a clear 400", async () => {
    expect((await read(apiFor(db, charged).contacts("?limit=0"))).status).toBe(400);
  });
});

describe("GET /api/conversations/:id for the decision panel", () => {
  it("includes this chat's tickets and which details were refused", async () => {
    const { conv } = await world(db);
    const api = apiFor(db, charged);
    await api.send(conv.id, message("I was double charged"), { key: KEY });
    await db.update(conversations).set({ refusals: { email: 1 } }).where(eq(conversations.id, conv.id));

    const r = await read(api.poll(conv.id));
    expect(r.body!.conversation.refusals).toEqual({ email: 1 });
    expect(r.body!.tickets).toEqual([
      expect.objectContaining({ publicId: expect.stringMatching(/^TKT-\d+$/), category: "payment", status: "open", summary: "Charged twice", verified: false }),
    ]);
  });
});

// Waits until `count` inserts into contacts are queued behind the lock, so
// both clicks have already read the same free number. The observer is inside
// the lock's transaction, which keeps one pg_stat_activity snapshot unless
// it is cleared.
async function waitForBlockedInserts(observer: Client, count: number, timeoutMs = 3000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    await observer.query("SELECT pg_stat_clear_snapshot()");
    const { rows } = await observer.query<{ n: string }>(
      `SELECT count(*) AS n FROM pg_stat_activity
        WHERE wait_event_type = 'Lock' AND query ILIKE 'insert into "contacts"%'`,
    );
    if (Number(rows[0]!.n) >= count) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`fewer than ${count} inserts ever waited on the lock`);
}
