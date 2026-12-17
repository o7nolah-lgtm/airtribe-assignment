import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// GET ?status=active|withdrawn&limit=&offset=
export const GET = makeRoutes(productionDeps).leads;
