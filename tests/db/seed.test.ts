import { eq } from "drizzle-orm";
import { describe, expect, it } from "vitest";
import { contacts, enrollments, leads, programs } from "@/db/schema";
import { seed } from "@/db/seed";
import { CONTACTS, PROGRAMS } from "@/db/seed-data";
import { setupTestDb } from "./helpers";

const db = setupTestDb();

async function counts() {
  const [p, c, e, l] = await Promise.all([
    db.$count(programs),
    db.$count(contacts),
    db.$count(enrollments),
    db.$count(leads),
  ]);
  return { programs: p, contacts: c, enrollments: e, leads: l };
}

async function contactByPhone(phone: string) {
  const [row] = await db.select().from(contacts).where(eq(contacts.phone, phone));
  return row!;
}

describe("seed", () => {
  it("loads programs, contacts, enrollments and leads", async () => {
    await seed(db);
    expect(await counts()).toEqual({ programs: 5, contacts: CONTACTS.length, enrollments: 4, leads: 1 });
  });

  it("is idempotent: running it twice changes nothing", async () => {
    await seed(db);
    const first = await counts();
    await seed(db);
    expect(await counts()).toEqual(first);
  });

  it("does not overwrite details collected in chat when re-run", async () => {
    await seed(db);
    const riya = await contactByPhone("+919990000011");
    await db.update(contacts).set({ email: "riya.s@example.com" }).where(eq(contacts.id, riya.id));
    await seed(db);
    expect((await contactByPhone("+919990000011")).email).toBe("riya.s@example.com");
  });

  it("every program has a description and none mention fees or dates", async () => {
    for (const p of PROGRAMS) {
      expect(p.description.length).toBeGreaterThan(50);
      expect(p.description).not.toMatch(/₹|rs\.?\s?\d|\$|\d+\s*(weeks?|months?)|fee|discount|20\d\d/i);
    }
  });

  it("has enrolled learners, including one in two programs", async () => {
    await seed(db);
    const vikram = await contactByPhone("+919990000003");
    const rows = await db.select().from(enrollments).where(eq(enrollments.contactId, vikram.id));
    expect(rows.map((r) => r.cohort).sort()).toEqual(["Cohort 3", "Cohort 5"]);
  });

  it("has past visitors in the states the nudge flow needs", async () => {
    await seed(db);
    const [da] = await db.select().from(programs).where(eq(programs.slug, "data-analytics"));
    const riya = await contactByPhone("+919990000011");
    expect(riya.name).toBe("Riya Sharma");
    expect(riya.interestedProgramId).toBe(da!.id);
    expect(riya.email).toBeNull();

    expect((await contactByPhone("+919990000012")).name).toBeNull(); // nameless
    expect((await contactByPhone("+919990000014")).notInterestedAt).not.toBeNull(); // opted out

    const imran = await contactByPhone("+919990000015");
    const imranLeads = await db.select().from(leads).where(eq(leads.contactId, imran.id));
    expect(imranLeads).toHaveLength(1);
    expect(imranLeads[0]!.status).toBe("active");
  });
});
