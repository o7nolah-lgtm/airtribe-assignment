import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// Room for one turn: extraction 20 s + verifier 2 s + reply 10 s (PLAN.md §4).
export const maxDuration = 60;

// GET ?after=<message id> → the conversation's messages and its state.
export const GET = makeRoutes(productionDeps).poll;
