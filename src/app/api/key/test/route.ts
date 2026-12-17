import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// Two short OpenRouter calls, 10 s each at most.
export const maxDuration = 30;

// POST with x-openrouter-key and x-openrouter-model → { ok, steps, error? }.
export const POST = makeRoutes(productionDeps).testKey;
