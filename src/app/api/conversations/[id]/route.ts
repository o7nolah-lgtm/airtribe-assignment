import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// REQUEST_SECONDS in src/lib/pipeline/timing.ts (a test checks they match).
export const maxDuration = 120;

// GET ?after=<message id> → the conversation's messages and its state.
export const GET = makeRoutes(productionDeps).poll;
