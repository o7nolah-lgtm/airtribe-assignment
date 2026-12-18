import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// REQUEST_SECONDS in src/lib/pipeline/timing.ts (a test checks they match).
export const maxDuration = 120;

// POST { clientMessageId, body } with x-openrouter-key (and optionally
// x-openrouter-model). The key is used for this request only.
export const POST = makeRoutes(productionDeps).send;
