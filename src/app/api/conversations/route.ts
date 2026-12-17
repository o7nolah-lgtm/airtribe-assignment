import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// POST { phone } → a new conversation for that contact (created if new).
export const POST = makeRoutes(productionDeps).openChat;

// GET ?limit= → conversations with messages, most recent first.
export const GET = makeRoutes(productionDeps).list;
