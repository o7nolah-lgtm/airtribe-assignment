import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// Room for one turn: extraction 20 s + verifier 2 s + reply 10 s (PLAN.md §4).
export const maxDuration = 60;

// POST { clientMessageId, body } with x-openrouter-key (and optionally
// x-openrouter-model). The key is used for this request only.
export const POST = makeRoutes(productionDeps).send;
