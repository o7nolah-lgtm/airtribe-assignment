import { productionDeps } from "@/lib/api/deps";
import { makeRoutes } from "@/lib/api/routes";

// GET ?limit=&offset= → people, most recently active first, for the picker.
export const GET = makeRoutes(productionDeps).contacts;
