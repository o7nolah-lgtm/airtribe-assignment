// Calls the API the way the route files do (makeRoutes), with a test
// database and a fake model. Requests and responses are real Fetch objects.

import { randomBytes, randomUUID } from "node:crypto";
import type { Db } from "@/db/client";
import type { ApiDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";
import type { Extractor } from "@/lib/llm/extractor";
import { fakeWriteReply } from "../pipeline/fakes";

// A fresh fake key per test file: long and unique, so finding it anywhere
// it shouldn't be is meaningful.
export const fakeKey = () => `sk-or-v1-${randomBytes(32).toString("hex")}`;

export function apiFor(db: Db, extractor: Extractor, over: Partial<ApiDeps> = {}) {
  const deps: ApiDeps = { db, extractor, writeReply: fakeWriteReply, ...over };
  const routes = makeRoutes(() => deps);
  const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
  const url = (path: string) => `http://localhost${path}`;
  const headers = (key: string | null, model?: string, extra: Record<string, string> = {}) => ({
    "content-type": "application/json",
    ...(key === null ? {} : { "x-openrouter-key": key }),
    ...(model ? { "x-openrouter-model": model } : {}),
    ...extra,
  });
  type Opts = { key?: string | null; model?: string; raw?: string; headers?: Record<string, string> };

  return {
    deps,
    open: (body: unknown, o: Opts = {}) =>
      routes.openChat(new Request(url("/api/conversations"), { method: "POST", headers: headers(o.key ?? null, o.model, o.headers), body: o.raw ?? JSON.stringify(body) })),
    send: (id: string, body: unknown, o: Opts & { key: string | null }) =>
      routes.send(new Request(url(`/api/conversations/${id}/messages`), { method: "POST", headers: headers(o.key, o.model, o.headers), body: o.raw ?? JSON.stringify(body) }), ctx(id)),
    poll: (id: string, query = "", o: Opts = {}) =>
      routes.poll(new Request(url(`/api/conversations/${id}${query}`), { headers: headers(o.key ?? null, o.model, o.headers) }), ctx(id)),
    list: (query = "") => routes.list(new Request(url(`/api/conversations${query}`))),
    testKey: (o: Opts & { key: string | null }) =>
      routes.testKey(new Request(url("/api/key/test"), { method: "POST", headers: headers(o.key, o.model, o.headers) })),
    decisions: (id: string) => routes.decisions(new Request(url(`/api/conversations/${id}/decisions`)), ctx(id)),
    leads: (query = "") => routes.leads(new Request(url(`/api/leads${query}`))),
    tickets: (query = "") => routes.tickets(new Request(url(`/api/tickets${query}`))),
    nudge: (id: string) => routes.nudge(new Request(url(`/api/contacts/${id}/nudge`), { method: "POST" }), ctx(id)),
    contacts: (query = "") => routes.contacts(new Request(url(`/api/contacts${query}`))),
  };
}

export const message = (body: string, clientMessageId: string = randomUUID()) => ({ clientMessageId, body });

// Status and parsed body together, for one expect().
export async function read(res: Response | Promise<Response>) {
  const r = await res;
  const text = await r.text();
  return { status: r.status, body: text ? (JSON.parse(text) as Record<string, any>) : null, text }; // eslint-disable-line @typescript-eslint/no-explicit-any
}
