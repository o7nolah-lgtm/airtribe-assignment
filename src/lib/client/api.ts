"use client";

// Typed calls to our API from the browser. Every call returns a result,
// never throws: a network failure is { ok: false, network: true }.

import type { LlmErrorKind } from "@/lib/llm/errors";
import type { NudgeBlock } from "@/lib/nudge/nudge";
import type { ContactView } from "@/lib/ui/lead-progress";
import type { DecisionRecord } from "@/lib/ui/summary";

export type Ui = { title: string; body: string; offerFreeModel: boolean };

export type ServerMessage = {
  id: number;
  role: "user" | "bot";
  body: string;
  status: "pending" | "processed" | "failed" | "template" | "final";
  clientMessageId: string | null;
  decisionId: string | null;
  createdAt: string;
  error?: { kind: LlmErrorKind; ui: Ui };
};

export type Poll = {
  conversation: { id: string; contactId: string; origin: "inbound" | "nudge"; activeFlow: "none" | "lead" | "ticket" };
  contact: ContactView;
  processing: boolean;
  pending: boolean;
  messages: ServerMessage[];
};

export type Decision = DecisionRecord & {
  conversationId: string;
  model: string | null;
  servedModel: string | null;
  promptVersion: string | null;
  latencyMs: number | null;
  tokensIn: number | null;
  tokensOut: number | null;
  rawOutput: string | null;
  replyLog: Record<string, unknown> | null;
  createdAt: string;
  messages: { messageId: number; handled: boolean }[];
  replyMessageId: number | null;
  tickets: { issueIndex: number; publicId: string }[];
};

export type Decisions = { decisions: Decision[]; programs: { id: string; name: string }[] };

export type ConversationItem = {
  id: string;
  origin: "inbound" | "nudge";
  lastMessageAt: string;
  contact: { id: string; name: string | null; phone: string };
  lastMessage: { body: string; role: "user" | "bot"; failed: boolean } | null; // null: opened, nothing sent yet
};

export type LeadItem = {
  id: string; status: "active" | "withdrawn"; fullName: string; email: string; phone: string;
  yearsExperience: number; jobRole: string; programName: string; conversationId: string | null; createdAt: string;
};

export type TicketItem = {
  id: string; publicId: string; status: "open" | "resolved"; category: "login" | "payment" | "recording" | "other";
  summary: string; verified: boolean; contactName: string | null; phone: string; conversationId: string; createdAt: string;
};

export type ContactItem = {
  id: string; name: string | null; phone: string; interestedProgram: { id: string; name: string } | null;
  enrollments: { programName: string; cohort: string | null }[];
  nudge: { ok: true } | { ok: false; reason: NudgeBlock };
};

export type ApiError = { code: string; message: string; ui?: Ui };

export type Result<T> = { ok: true; status: number; data: T } | { ok: false; status: number; network: boolean; error: ApiError };

const NETWORK: ApiError = { code: "network", message: "Couldn't reach the server. Check your connection and retry." };

async function call<T>(url: string, init: RequestInit = {}): Promise<Result<T>> {
  let res: Response;
  try {
    res = await fetch(url, { ...init, cache: "no-store", headers: { "content-type": "application/json", ...(init.headers as Record<string, string>) } });
  } catch {
    return { ok: false, status: 0, network: true, error: NETWORK };
  }
  let body: unknown = null;
  try {
    body = await res.json();
  } catch {
    // A proxy error page or an empty body.
  }
  if (res.ok) return { ok: true, status: res.status, data: body as T };
  const error = (body as { error?: ApiError } | null)?.error ?? { code: "http", message: `The server answered ${res.status}. Try again.` };
  return { ok: false, status: res.status, network: false, error };
}

export const api = {
  contacts: (limit: number) => call<{ contacts: ContactItem[] }>(`/api/contacts?limit=${limit}`),
  nudge: (contactId: string) => call<{ conversationId: string }>(`/api/contacts/${contactId}/nudge`, { method: "POST" }),
  leads: (limit: number) => call<{ leads: LeadItem[] }>(`/api/leads?limit=${limit}`),
  tickets: (limit: number) => call<{ tickets: TicketItem[] }>(`/api/tickets?limit=${limit}`),
  list: (include: string | null) =>
    call<{ conversations: ConversationItem[] }>(`/api/conversations?limit=100${include ? `&include=${encodeURIComponent(include)}` : ""}`),
  // A phone, or a new visitor: the server picks the next free demo number.
  open: (who: { phone: string } | { newVisitor: true }) =>
    call<{ conversation: { id: string }; contact: { id: string; phone: string; name: string | null } }>("/api/conversations", { method: "POST", body: JSON.stringify(who) }),
  poll: (id: string, headers: Record<string, string>) => call<Poll>(`/api/conversations/${id}`, { headers }),
  decisions: (id: string) => call<Decisions>(`/api/conversations/${id}/decisions`),
  send: (id: string, body: { clientMessageId: string; body: string }, headers: Record<string, string>) =>
    call<
      | { messageId: number; status: "done"; reply: { id: number; body: string } | null }
      | { messageId: number; status: "queued" }
      | { messageId: number; status: "failed"; error: { kind: LlmErrorKind; ui: Ui } }
    >(`/api/conversations/${id}/messages`, { method: "POST", body: JSON.stringify(body), headers }),
  testKey: (headers: Record<string, string>) =>
    call<
      | { ok: true; steps: { key: boolean; model: boolean }; model: { id: string; label: string }; limitRemaining: number | null }
      | { ok: false; steps: { key: boolean; model: boolean }; error: { kind: LlmErrorKind; ui: Ui } }
    >("/api/key/test", { method: "POST", headers }),
};
