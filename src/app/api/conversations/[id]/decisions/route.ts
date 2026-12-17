import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// GET → every decision in the conversation, for the decision panel.
export const GET = makeRoutes(productionDeps).decisions;
