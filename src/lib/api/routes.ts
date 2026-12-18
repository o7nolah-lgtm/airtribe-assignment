// Every route, wired to its dependencies. The route files under src/app/api
// use productionDeps; tests pass their own, so they run exactly this code.

import { listConversations, listDecisions, openChat, pollConversation, sendMessage } from "./conversations";
import type { ApiDeps } from "./deps";
import { handle } from "./http";
import { testKey } from "./key";
import { listContacts, listLeads, listTickets } from "./lists";
import { sendNudge } from "./nudge";

export type IdContext = { params: Promise<{ id: string }> };

export function makeRoutes(deps: () => ApiDeps) {
  return {
    openChat: (req: Request) => handle("POST /api/conversations", req, () => openChat(req, deps())),
    list: (req: Request) => handle("GET /api/conversations", req, () => listConversations(req, deps())),
    testKey: (req: Request) => handle("POST /api/key/test", req, () => testKey(req, deps())),
    poll: (req: Request, ctx: IdContext) =>
      handle("GET /api/conversations/[id]", req, async () => pollConversation(req, (await ctx.params).id, deps())),
    send: (req: Request, ctx: IdContext) =>
      handle("POST /api/conversations/[id]/messages", req, async () => sendMessage(req, (await ctx.params).id, deps())),
    decisions: (req: Request, ctx: IdContext) =>
      handle("GET /api/conversations/[id]/decisions", req, async () => listDecisions(req, (await ctx.params).id, deps())),
    leads: (req: Request) => handle("GET /api/leads", req, () => listLeads(req, deps())),
    tickets: (req: Request) => handle("GET /api/tickets", req, () => listTickets(req, deps())),
    nudge: (req: Request, ctx: IdContext) =>
      handle("POST /api/contacts/[id]/nudge", req, async () => sendNudge((await ctx.params).id, deps())),
    contacts: (req: Request) => handle("GET /api/contacts", req, () => listContacts(req, deps())),
  };
}
