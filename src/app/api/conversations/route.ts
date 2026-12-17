import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// POST { phone } → a new conversation for that contact (created if new).
export const POST = makeRoutes(productionDeps).openChat;
