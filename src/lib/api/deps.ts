// What the API handlers need. Production builds it from the environment;
// tests pass a test database and a fake model.

import { getDb, type Db } from "@/db/client";
import { OpenRouterExtractor, type Extractor } from "../llm/extractor";
import { writeReply } from "../llm/reply";
import { JevVerifier } from "../llm/verifier";
import type { PipelineDeps } from "../pipeline/pipeline";

export type ApiDeps = {
  db: Db;
  extractor: Extractor;
  writeReply: typeof writeReply;
  leaseSeconds?: number;
  hooks?: PipelineDeps["hooks"];
};

// The verifier is off unless JEV_VERIFIER=on (it checks that itself).
export const productionDeps = (): ApiDeps => ({
  db: getDb(),
  extractor: new OpenRouterExtractor(new JevVerifier()),
  writeReply,
});
