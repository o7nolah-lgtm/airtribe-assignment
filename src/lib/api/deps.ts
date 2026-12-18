// What the API handlers need. Production builds it from the environment;
// tests pass a test database and a fake model.

import { getDb, type Db } from "@/db/client";
import { OpenRouterExtractor, type Extractor } from "../llm/extractor";
import { writeReply } from "../llm/reply";
import type { FetchLike } from "../llm/openrouter";
import type { PipelineDeps } from "../pipeline/pipeline";

export type ApiDeps = {
  db: Db;
  extractor: Extractor;
  writeReply: typeof writeReply;
  leaseSeconds?: number;
  requestSeconds?: number;
  hooks?: PipelineDeps["hooks"];
  // Only the key check uses it; tests pass a fake OpenRouter.
  fetch?: FetchLike;
};

export const productionDeps = (): ApiDeps => ({
  db: getDb(),
  extractor: new OpenRouterExtractor(),
  writeReply,
});
