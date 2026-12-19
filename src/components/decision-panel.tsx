"use client";

import { useState, type ReactNode } from "react";
import { describeExperience } from "@/lib/llm/format";
import type { Decision } from "@/lib/client/api";
import { modelLabel } from "@/lib/client/key-store";
import { ruleName } from "@/lib/decide/rule-names";
import { userMessage, type LlmErrorKind } from "@/lib/llm/errors";
import type { ReplyLog } from "@/lib/llm/reply";
import { freshFields, leadProgress, type ContactView, type ProgressField } from "@/lib/ui/lead-progress";
import { fieldState, supportTickets, type FieldState, type SupportTicket } from "@/lib/ui/panel";
import { FIELD_WORDS, REASON_WORDS, summarize } from "@/lib/ui/summary";
import type { AcceptedDetails } from "@/lib/validation/extraction";
import type { LeadField } from "@/lib/validation/types";
import { CopyButton, cx, Skeleton, Status, Tag, time } from "./ui";

// What the panel is showing: a decision, or why there isn't one.
export type PanelSubject =
  | { kind: "decision"; decision: Decision; attempts: Decision[]; role: "user" | "bot" }
  | { kind: "waiting" } //          sent, the bot is on it
  | { kind: "not_sent"; reason: string } // never reached the server
  | { kind: "no_decision"; reason: string } // e.g. a nudge, written from a template
  | { kind: "none" }; //             an empty chat

const ACCEPTED: [keyof AcceptedDetails, LeadField][] = [
  ["name", "name"],
  ["email", "email"],
  ["yearsExperience", "experience"],
  ["jobRole", "jobRole"],
  ["programId", "program"],
];

const errorKind = (error: string | null): LlmErrorKind | null => (error ? (error.split(":")[0] as LlmErrorKind) : null);

export function DecisionPanel(props: {
  subject: PanelSubject;
  history: Decision[]; // every decision in this chat
  contact: ContactView | null;
  programs: Map<string, string>;
  loading: boolean;
  error: string | null;
}) {
  const { subject, history, contact, programs, loading, error } = props;
  const tickets = supportTickets(history);
  const programName = (id: string) => programs.get(id) ?? "an unknown program";

  if (error) {
    return (
      <Body>
        <p className="text-sm text-text">Couldn&apos;t load the decisions.</p>
        <p className="text-xs text-text-2">{error}</p>
      </Body>
    );
  }
  if (loading) {
    return (
      <Body>
        <Skeleton className="h-4 w-11/12" />
        <Skeleton className="h-4 w-2/3" />
        <Skeleton className="mt-3 h-20 w-full" />
      </Body>
    );
  }

  const decision = subject.kind === "decision" ? subject.decision : null;
  return (
    <Body>
      {decision && subject.kind === "decision" ? (
        <>
          <Headline d={decision} role={subject.role} attempts={subject.attempts.length} programName={programName} />
          <Why d={decision} />
          <DetailsList d={decision} programName={programName} />
        </>
      ) : (
        <p className="text-md leading-6 text-text-2">{placeholder(subject)}</p>
      )}
      {tickets && <TicketCard tickets={tickets} />}
      {!tickets && contact && <LeadChecklist contact={contact} stateOf={(f) => fieldState(f, history)} changed={decision ? changedFields(decision) : new Set()} created={!!decision?.actions?.some((a) => a.type === "CREATE_LEAD")} />}
      {decision && subject.kind === "decision" && <Collapsed d={decision} attempts={subject.attempts} />}
    </Body>
  );
}

function placeholder(s: PanelSubject): string {
  switch (s.kind) {
    case "none":
      return "No messages yet. Each message's decision shows here.";
    case "waiting":
      return "Waiting for the bot. The decision shows here when it's saved.";
    case "not_sent":
      return `Not sent: ${s.reason}.`;
    case "no_decision":
      return s.reason;
    case "decision":
      return "";
  }
}

function Body({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-7 px-5 pb-6 pt-1">{children}</div>;
}

// A group of rows under a small grey label. No lines or boxes: space
// separates the groups.
function Section({ title, label, aside, children }: { title: ReactNode; label?: string; aside?: ReactNode; children: ReactNode }) {
  return (
    <section aria-label={label ?? (typeof title === "string" ? title : undefined)} className="flex flex-col gap-2.5">
      <div className="flex items-center justify-between gap-3">
        <h3 className="text-xs text-text-3">{title}</h3>
        {aside}
      </div>
      {children}
    </section>
  );
}

// Label on the left, value on the right, as in a contact card.
function Field({ k, children, mono }: { k: string; children: ReactNode; mono?: boolean }) {
  return (
    <div className="grid grid-cols-[92px_1fr] items-baseline gap-3">
      <span className="text-xs text-text-3">{k}</span>
      <span className={cx("min-w-0 break-words", mono ? "font-mono text-2xs leading-4 text-text-2" : "text-sm text-text")}>{children}</span>
    </div>
  );
}

// ─── The sentence: the main thing ─────────────────────────────────────────────

function Headline({ d, role, attempts, programName }: { d: Decision; role: "user" | "bot"; attempts: number; programName: (id: string) => string }) {
  const kind = errorKind(d.error);
  const text = summarize(d, {
    programName,
    ticketId: (i) => d.tickets.find((t) => t.issueIndex === i)?.publicId ?? null,
    failureTitle: d.outcome === "failed" && kind ? userMessage(kind).title : undefined,
  });
  return (
    <div className="flex flex-col gap-2">
      <p className="text-md font-medium leading-6 text-text [text-wrap:pretty]">{text}</p>
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-2xs text-text-3">
        <span className="font-mono">{time(d.createdAt)}</span>
        <span aria-hidden>·</span>
        <span>{role === "bot" ? "this reply" : "this message"}</span>
        <span aria-hidden>·</span>
        <Status tone={d.outcome === "failed" ? "bad" : d.outcome === "applied" ? "ok" : "none"}>
          {d.outcome === "applied" ? "saved changes" : d.outcome === "failed" ? "failed" : "nothing changed"}
        </Status>
        {attempts > 0 && (
          <>
            <span aria-hidden>·</span>
            <span>
              {attempts} failed {attempts === 1 ? "try" : "tries"} before
            </span>
          </>
        )}
      </p>
    </div>
  );
}

// ─── Why: intent, rules, action ───────────────────────────────────────────────

function Why({ d }: { d: Decision }) {
  const actions = (d.actions ?? []).map((a) => a.type);
  if (d.intents.length === 0 && d.rulesFired.length === 0 && actions.length === 0) return null;
  return (
    <Section title="Why">
      <div className="flex flex-col gap-2">
        <Field k="Intent" mono>
          {d.intents.join(", ") || "no intent"}
        </Field>
        {d.rulesFired.length > 0 && (
          <Field k={d.rulesFired.length === 1 ? "Rule" : "Rules"}>
            <span className="flex flex-col gap-1">
              {d.rulesFired.map((r) => (
                <span key={r} className="text-xs text-text-2">
                  <span className="font-mono text-2xs text-text">{r}</span> {ruleName(r)}
                </span>
              ))}
            </span>
          </Field>
        )}
        {actions.length > 0 && (
          <Field k={actions.length === 1 ? "Action" : "Actions"} mono>
            {actions.join(", ")}
          </Field>
        )}
        {d.tickets.map((t) => (
          <Field key={t.publicId} k="Ticket">
            <span className="flex items-center gap-1.5">
              <span className="font-mono text-xs text-text">{t.publicId}</span>
              <CopyButton text={t.publicId} label={`Copy ticket id ${t.publicId}`} />
            </span>
          </Field>
        ))}
      </div>
    </Section>
  );
}

// ─── Details: one list, each with its status ──────────────────────────────────

type DetailRow = { key: string; field: LeadField; value: string; status: "saved" | "repeated" | "rejected"; note: string | null };

function detailRows(d: Decision, programName: (id: string) => string): DetailRow[] {
  const accepted = d.extracted?.accepted ?? {};
  const unverified = d.extracted?.unverified ?? [];
  const repeatedBack = d.rulesFired.includes("3a");
  const rows: DetailRow[] = [];
  for (const [k, f] of ACCEPTED) {
    if (accepted[k] === undefined) continue;
    const u = unverified.find((x) => x.field === f);
    rows.push({
      key: `a-${f}`,
      field: f,
      value: show(f, accepted[k], programName),
      status: u ? "repeated" : "saved",
      // Unverified values go in the recap when the lead is created, else they're repeated back.
      note: u ? `from “${u.quote}”${repeatedBack ? "" : " · repeated in the recap"}` : null,
    });
  }
  (d.rejected ?? []).forEach((r, i) =>
    rows.push({ key: `r-${i}`, field: r.field, value: show(r.field, r.value, programName), status: "rejected", note: REASON_WORDS[r.reason] }),
  );
  return rows;
}

function DetailsList({ d, programName }: { d: Decision; programName: (id: string) => string }) {
  if (d.outcome === "failed") return null; // nothing was read: the sentence says so
  const rows = detailRows(d, programName);
  return (
    <Section title="Details in this message">
      {rows.length === 0 ? (
        <p className="text-sm text-text-3">None.</p>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((r) => (
            <li key={r.key} className="grid grid-cols-[92px_1fr] items-baseline gap-3">
              <span className="text-xs text-text-3">{FIELD_WORDS[r.field]}</span>
              <span className="flex min-w-0 flex-col gap-1">
                <span className="break-words text-sm text-text">{r.value}</span>
                <Status tone={r.status === "saved" ? "ok" : r.status === "repeated" ? "warn" : "bad"}>
                  {r.status === "saved" ? "saved" : r.status === "repeated" ? "repeated back" : `rejected: ${r.note}`}
                </Status>
                {r.note && r.status !== "rejected" && <span className="text-2xs text-text-3">{r.note}</span>}
              </span>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

function show(field: LeadField, v: unknown, programName: (id: string) => string): string {
  if (field === "program" && typeof v === "string") return programName(v);
  if (field === "experience" && typeof v === "number") return describeExperience(v);
  return typeof v === "string" ? v : JSON.stringify(v);
}

// ─── Lead checklist: small, with this message's changes marked ────────────────

const FIELD_OF: Record<LeadField, ProgressField> = { name: "name", email: "email", experience: "experience", jobRole: "jobRole", program: "program" };

function changedFields(d: Decision): Set<ProgressField> {
  const accepted = d.extracted?.accepted ?? {};
  return new Set(ACCEPTED.filter(([k]) => accepted[k] !== undefined).map(([, f]) => FIELD_OF[f]));
}

type Fresh = { fields: Set<ProgressField>; count: boolean; created: boolean };
const NOTHING_FRESH: Fresh = { fields: new Set(), count: false, created: false };

function LeadChecklist(props: { contact: ContactView; stateOf: (f: LeadField) => FieldState; changed: Set<ProgressField>; created: boolean }) {
  const { contact, stateOf, changed, created } = props;
  const p = leadProgress(contact);
  // What arrived since the last poll, so a detail visibly ticks off when it's
  // saved. Opening a chat or picking another message animates nothing.
  const [seen, setSeen] = useState(contact);
  const [fresh, setFresh] = useState<Fresh>(NOTHING_FRESH);
  if (seen !== contact) {
    setSeen(contact);
    const before = leadProgress(seen);
    setFresh(
      seen.id === contact.id
        ? { fields: new Set(freshFields(seen, contact)), count: before.have !== p.have, created: p.leadCreated && !before.leadCreated }
        : NOTHING_FRESH,
    );
  }
  return (
    <Section
      label={`Lead, ${p.have} of ${p.total} details`}
      title={
        <>
          Lead ·{" "}
          <span key={p.have} className={fresh.count ? "motion-count" : undefined}>
            {p.have}
          </span>{" "}
          of {p.total}
        </>
      }
      aside={
        p.leadCreated && (
          <span className={fresh.created ? "motion-in" : undefined}>
            <Status tone="ok">{created ? "created on this message" : "lead created"}</Status>
          </span>
        )
      }
    >
      <ul className="flex flex-col gap-2">
        {p.items.map((i) => {
          const isNew = changed.has(i.field);
          const justSaved = fresh.fields.has(i.field);
          return (
            <li key={i.field} className="grid grid-cols-[92px_1fr] items-baseline gap-3">
              <span className="text-xs text-text-3">{i.label}</span>
              <span className="flex min-w-0 items-baseline gap-1.5">
                {i.value ? (
                  <>
                    <Tick key={`t-${i.value}`} className={justSaved ? "motion-tick" : undefined} />
                    <span
                      key={`v-${i.value}`}
                      className={cx("truncate text-sm text-text", i.field === "phone" && "font-mono text-xs", justSaved && "motion-in")}
                      title={i.value}
                    >
                      {i.value}
                    </span>
                  </>
                ) : (
                  <span className="pl-[18px] text-sm text-text-3">{i.field === "phone" ? "not asked yet" : stateOf(i.field)}</span>
                )}
                {isNew && <span className="shrink-0 text-2xs text-lavender">new on this message</span>}
              </span>
            </li>
          );
        })}
      </ul>
    </Section>
  );
}

const Tick = ({ className }: { className?: string }) => (
  <svg width="12" height="12" viewBox="0 0 12 12" fill="none" aria-hidden className={cx("shrink-0 self-center text-text-3", className)}>
    <path d="M2 6.25 4.75 9 10 3.25" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" strokeLinejoin="round" />
  </svg>
);

// A support-only chat: its tickets, not the lead checklist.
function TicketCard({ tickets }: { tickets: SupportTicket[] }) {
  return (
    <Section title={tickets.length > 1 ? "Tickets" : "Ticket"}>
      {tickets.length === 0 ? (
        <p className="text-sm text-text-3">No ticket raised in this chat yet.</p>
      ) : (
        <ul className="flex flex-col gap-2">
          {tickets.map((t, i) => (
            <li key={t.publicId ?? i} className="flex flex-col gap-1.5 rounded-lg bg-fill p-3">
              <span className="flex items-center gap-1.5">
                <span className="font-mono text-xs text-text">{t.publicId}</span>
                <Tag className="bg-raised capitalize">{t.category}</Tag>
              </span>
              <span className="break-words text-sm text-text">{t.summary}</span>
              <Status tone={t.verified ? "ok" : "warn"}>{t.verified ? "Verified learner" : "Unverified"}</Status>
            </li>
          ))}
        </ul>
      )}
    </Section>
  );
}

// ─── Call, failed tries, raw output: collapsed ────────────────────────────────

function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group">
      <summary className="-mx-2 flex cursor-pointer list-none items-center justify-between rounded-md px-2 py-1.5 text-xs text-text-3 hover:bg-fill hover:text-text-2">
        {title}
        <span aria-hidden className="font-mono group-open:rotate-90">›</span>
      </summary>
      <div className="mb-2 mt-2 flex flex-col gap-1.5">{children}</div>
    </details>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <Field k={k} mono>
      {children}
    </Field>
  );
}

function Collapsed({ d, attempts }: { d: Decision; attempts: Decision[] }) {
  const reply = d.replyLog as ReplyLog | null;
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  return (
    <div className="-mt-3 flex flex-col">
      <Fold title="Call">
        <Row k="Model">
          {d.model ? modelLabel(d.model) : "none"}
          {d.servedModel && d.servedModel !== d.model && ` (served ${d.servedModel})`}
        </Row>
        <Row k="Prompts">{[d.promptVersion, reply?.promptVersion].filter(Boolean).join(" · ") || "none"}</Row>
        <Row k="Latency">
          {[d.latencyMs !== null && `${secs(d.latencyMs)} read`, reply?.latencyMs != null && `${secs(reply.latencyMs)} reply`].filter(Boolean).join(" · ") || "none"}
        </Row>
        <Row k="Tokens">
          {d.tokensIn ?? 0} in · {d.tokensOut ?? 0} out
          {reply?.tokensIn != null && ` · reply ${reply.tokensIn} in · ${reply.tokensOut ?? 0} out`}
        </Row>
        <Row k="Fallback">
          {[d.extractionFallback && "extraction", d.replyFallback && `reply template${reply?.fallback ? ` (${reply.fallback})` : ""}`].filter(Boolean).join(", ") || "none"}
        </Row>
        {d.error && <Row k="Error">{d.error}</Row>}
      </Fold>
      {attempts.length > 0 && (
        <Fold title={`Failed tries (${attempts.length})`}>
          {attempts.map((a) => (
            <Row key={a.id} k={time(a.createdAt)}>
              {a.error ?? "failed"}
            </Row>
          ))}
        </Fold>
      )}
      <Fold title="Raw output">
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words rounded-md bg-bg p-3 font-mono text-2xs text-text-2">
          {d.rawOutput ? pretty(d.rawOutput) : "none"}
        </pre>
      </Fold>
    </div>
  );
}

function pretty(raw: string) {
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}
