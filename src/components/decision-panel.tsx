"use client";

import type { ReactNode } from "react";
import type { Decision } from "@/lib/client/api";
import { modelLabel } from "@/lib/client/key-store";
import { ruleName } from "@/lib/decide/rule-names";
import { userMessage, type LlmErrorKind } from "@/lib/llm/errors";
import type { ReplyLog } from "@/lib/llm/reply";
import { leadProgress, type ContactView, type ProgressField } from "@/lib/ui/lead-progress";
import { FIELD_WORDS, REASON_WORDS, summarize } from "@/lib/ui/summary";
import type { AcceptedDetails } from "@/lib/validation/extraction";
import type { LeadField } from "@/lib/validation/types";
import { cx, Skeleton, Status, time } from "./ui";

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
  contact: ContactView | null;
  programs: Map<string, string>;
  loading: boolean;
  error: string | null;
}) {
  const { subject, contact, programs, loading, error } = props;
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
        <p className="text-md text-text-2">{placeholder(subject)}</p>
      )}
      {contact && <LeadChecklist contact={contact} changed={decision ? changedFields(decision) : new Set()} created={!!decision?.actions?.some((a) => a.type === "CREATE_LEAD")} />}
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
  return <div className="flex flex-col gap-5 p-4">{children}</div>;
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
      <p className="text-md font-medium text-text [text-wrap:pretty]">{text}</p>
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

// ─── Why: intent → rule → action, one row ─────────────────────────────────────

function Why({ d }: { d: Decision }) {
  const actions = (d.actions ?? []).map((a) => a.type);
  if (d.intents.length === 0 && d.rulesFired.length === 0 && actions.length === 0) return null;
  return (
    <div className="flex gap-3 border-y border-line py-2.5 text-xs">
      <span className="w-10 shrink-0 text-text-3">Why</span>
      <p className="min-w-0 leading-5 text-text-2">
        <span className="whitespace-nowrap font-mono text-2xs text-text">{d.intents.join(", ") || "no intent"}</span>
        {d.rulesFired.map((r, i) => (
          <span key={r}>
            {i === 0 ? <Arrow /> : ", "}
            <span className="whitespace-nowrap">
              <span className="font-mono text-2xs text-text">{r}</span> {ruleName(r)}
            </span>
          </span>
        ))}
        {actions.length > 0 && (
          <>
            <Arrow />
            {actions.map((a, i) => (
              <span key={`${a}-${i}`} className="whitespace-nowrap font-mono text-2xs text-text-3">
                {a}
                {i < actions.length - 1 ? ", " : ""}
              </span>
            ))}
          </>
        )}
      </p>
    </div>
  );
}

const Arrow = () => (
  <span aria-label="then" className="px-1.5 text-text-3">
    →
  </span>
);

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
  if (rows.length === 0) return <p className="text-xs text-text-3">No details in this message.</p>;
  return (
    <section aria-label="Details in this message">
      <h3 className="mb-2 text-xs text-text-3">Details in this message</h3>
      <ul className="flex flex-col">
        {rows.map((r) => (
          <li key={r.key} className="flex flex-col gap-0.5 border-t border-line py-2 first:border-t-0 first:pt-0">
            <span className="flex items-center justify-between gap-3 text-xs">
              <span className="text-text-3">{FIELD_WORDS[r.field]}</span>
              <Status tone={r.status === "saved" ? "ok" : r.status === "repeated" ? "warn" : "bad"}>
                {r.status === "saved" ? "saved" : r.status === "repeated" ? "repeated back" : `rejected: ${r.note}`}
              </Status>
            </span>
            <span className="break-words text-sm text-text">{r.value}</span>
            {r.note && r.status !== "rejected" && <span className="text-2xs text-text-3">{r.note}</span>}
          </li>
        ))}
      </ul>
    </section>
  );
}

function show(field: LeadField, v: unknown, programName: (id: string) => string): string {
  if (field === "program" && typeof v === "string") return programName(v);
  if (field === "experience" && typeof v === "number") return `${v} ${v === 1 ? "year" : "years"}`;
  return typeof v === "string" ? v : JSON.stringify(v);
}

// ─── Lead checklist: small, with this message's changes marked ────────────────

const FIELD_OF: Record<LeadField, ProgressField> = { name: "name", email: "email", experience: "experience", jobRole: "jobRole", program: "program" };

function changedFields(d: Decision): Set<ProgressField> {
  const accepted = d.extracted?.accepted ?? {};
  return new Set(ACCEPTED.filter(([k]) => accepted[k] !== undefined).map(([, f]) => FIELD_OF[f]));
}

function LeadChecklist({ contact, changed, created }: { contact: ContactView; changed: Set<ProgressField>; created: boolean }) {
  const p = leadProgress(contact);
  return (
    <section aria-label="Lead details" className="flex flex-col gap-2 border border-line px-3 py-2.5">
      <div className="flex items-center justify-between gap-2 text-xs">
        <span className="text-text-2">
          Lead: <span className="text-text">{p.have} of {p.total}</span> details <span className="text-text-3">now</span>
        </span>
        {p.leadCreated && <Status tone="ok">{created ? "created on this message" : "lead created"}</Status>}
      </div>
      <ul className="grid grid-cols-3 gap-1">
        {p.items.map((i) => {
          const isNew = changed.has(i.field);
          return (
            <li
              key={i.field}
              title={i.value ?? "missing"}
              className={cx(
                "flex h-6 min-w-0 items-center gap-1 truncate border px-1.5 text-2xs",
                isNew ? "border-lavender bg-lavender text-black" : i.value ? "border-line text-text-2" : "border-dashed border-line text-text-3",
              )}
            >
              <span aria-hidden>{i.value ? "✓" : "–"}</span>
              {i.label}
              <span className="sr-only">{i.value ? `: ${i.value}` : ": missing"}{isNew ? ", changed on this message" : ""}</span>
            </li>
          );
        })}
      </ul>
      {changed.size > 0 && (
        <p className="flex items-center gap-1.5 text-2xs text-text-3">
          <span aria-hidden className="size-2 bg-lavender" />
          changed on this message
        </p>
      )}
    </section>
  );
}

// ─── Call, failed tries, raw output: collapsed ────────────────────────────────

function Fold({ title, children }: { title: string; children: ReactNode }) {
  return (
    <details className="group border-t border-line pt-2.5">
      <summary className="flex cursor-pointer list-none items-center justify-between text-xs text-text-3 hover:text-text-2">
        {title}
        <span aria-hidden className="font-mono group-open:rotate-90">›</span>
      </summary>
      <div className="mt-2.5 flex flex-col gap-1.5">{children}</div>
    </details>
  );
}

function Row({ k, children }: { k: string; children: ReactNode }) {
  return (
    <div className="grid grid-cols-[84px_1fr] gap-3 text-xs">
      <span className="text-text-3">{k}</span>
      <span className="min-w-0 break-words font-mono text-2xs leading-4 text-text-2">{children}</span>
    </div>
  );
}

function Collapsed({ d, attempts }: { d: Decision; attempts: Decision[] }) {
  const reply = d.replyLog as ReplyLog | null;
  const secs = (ms: number) => `${(ms / 1000).toFixed(1)} s`;
  return (
    <div className="flex flex-col gap-2.5">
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
        <pre className="max-h-80 overflow-auto whitespace-pre-wrap break-words border border-line bg-bg p-2 font-mono text-2xs text-text-2">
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
