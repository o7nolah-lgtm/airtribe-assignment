// "Test & save" in the key popup: is the key valid (GET /key), and does the
// chosen model answer one tiny structured-output call? The key comes in the
// header like every chat request and is used for this request only.

import { MODELS } from "../llm/config";
import { LlmError, userMessage } from "../llm/errors";
import { checkKey, testModel } from "../llm/openrouter";
import { readLlmSettings } from "../llm/settings";
import type { ApiDeps } from "./deps";
import { json, llmSettingsError } from "./http";

export async function testKey(req: Request, deps: ApiDeps): Promise<Response> {
  const llm = readLlmSettings(req.headers);
  if (!llm.ok) throw llmSettingsError(llm.error);
  const { key, model } = llm.settings;
  const steps = { key: false, model: false };
  try {
    const info = await checkKey(key, deps.fetch);
    steps.key = true;
    await testModel(key, model, deps.fetch);
    steps.model = true;
    return json({
      ok: true,
      steps,
      model: { id: model, label: MODELS.find((m) => m.id === model)!.label },
      limitRemaining: info.limitRemaining,
    });
  } catch (err) {
    if (!(err instanceof LlmError)) throw err;
    // 200 with ok: false: the check ran and has an answer for the popup.
    return json({ ok: false, steps, error: { kind: err.kind, ui: userMessage(err.kind, model) } });
  }
}
