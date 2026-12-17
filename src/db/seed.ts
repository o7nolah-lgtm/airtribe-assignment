import { inArray, sql } from "drizzle-orm";
import type { Db } from "./client";
import { contacts, enrollments, leads, programs } from "./schema";
import { CONTACTS, PROGRAMS } from "./seed-data";

// Idempotent: safe to run again. Programs are upserted (descriptions can be
// edited here). Existing contacts are left alone so re-seeding never wipes
// details collected in chat; use `npm run db:reset` for a clean slate.
export async function seed(db: Db) {
  return db.transaction(async (tx) => {
    await tx
      .insert(programs)
      .values(PROGRAMS)
      .onConflictDoUpdate({
        target: programs.slug,
        set: {
          name: sql`excluded.name`,
          description: sql`excluded.description`,
          audience: sql`excluded.audience`,
          curriculum: sql`excluded.curriculum`,
          format: sql`excluded.format`,
        },
      });

    const programRows = await tx.select().from(programs);
    const programId = (slug: string) => {
      const row = programRows.find((p) => p.slug === slug);
      if (!row) throw new Error(`seed: unknown program ${slug}`);
      return row.id;
    };

    await tx
      .insert(contacts)
      .values(
        CONTACTS.map((c) => ({
          phone: c.phone,
          name: c.name ?? null,
          email: c.email ?? null,
          jobRole: c.jobRole ?? null,
          yearsExperience: c.yearsExperience ?? null,
          interestedProgramId: c.interestedProgram ? programId(c.interestedProgram) : null,
          notInterestedAt: c.notInterested ? new Date() : null,
        })),
      )
      .onConflictDoNothing({ target: contacts.phone });

    const contactRows = await tx
      .select()
      .from(contacts)
      .where(
        inArray(
          contacts.phone,
          CONTACTS.map((c) => c.phone),
        ),
      );
    const contactByPhone = new Map(contactRows.map((c) => [c.phone, c]));

    const enrollmentValues = CONTACTS.flatMap((c) =>
      (c.enrollments ?? []).map((e) => ({
        contactId: contactByPhone.get(c.phone)!.id,
        programId: programId(e.program),
        cohort: e.cohort,
      })),
    );
    if (enrollmentValues.length) {
      await tx.insert(enrollments).values(enrollmentValues).onConflictDoNothing();
    }

    const leadValues = CONTACTS.filter((c) => c.lead).map((c) => {
      const row = contactByPhone.get(c.phone)!;
      if (!c.name || !c.email || !c.jobRole || c.yearsExperience === undefined) {
        throw new Error(`seed: lead for ${c.phone} is missing a required field`);
      }
      return {
        contactId: row.id,
        programId: programId(c.lead!),
        fullName: c.name,
        email: c.email,
        phone: c.phone,
        yearsExperience: c.yearsExperience,
        jobRole: c.jobRole,
      };
    });
    if (leadValues.length) {
      await tx.insert(leads).values(leadValues).onConflictDoNothing();
    }

    return {
      programs: programRows.length,
      contacts: contactRows.length,
      enrollments: enrollmentValues.length,
      leads: leadValues.length,
    };
  });
}
