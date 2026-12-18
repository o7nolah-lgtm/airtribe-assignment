import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

export const POST = makeRoutes(productionDeps).nudge;
