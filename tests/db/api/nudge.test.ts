import { describe, expect, it } from "vitest";
import { contacts, nudges } from "@/db/schema";
import { setupTestDb } from "../helpers";
import { FakeExtractor, understood } from "../pipeline/fakes";
import { world } from "../pipeline/setup";
import { apiFor, read } from "./client";

const db = setupTestDb();
const api = () => apiFor(db, new FakeExtractor((req) => understood(req)));

describe("POST /api/contacts/:id/nudge", () => {
  it("sends once: a second send while unanswered is refused", async () => {
    const { contact } = await world(db);
    const [a, b] = await Promise.all([read(api().nudge(contact.id)), read(api().nudge(contact.id))]);
    expect([a.status, b.status].sort()).toEqual([201, 409]);
    expect(await db.$count(nudges)).toBe(1);
  });

  it("refuses someone who opted out, on the server", async () => {
    const [c] = await db.insert(contacts).values({ phone: "+919990000014", notInterestedAt: new Date() }).returning();
    const r = await read(api().nudge(c!.id));
    expect(r.status).toBe(409);
    expect(r.body!.error.code).toBe("opted_out");
    expect(await db.$count(nudges)).toBe(0);
  });
});
