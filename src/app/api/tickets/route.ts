import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// GET ?status=open|resolved&limit=&offset=
export const GET = makeRoutes(productionDeps).tickets;
