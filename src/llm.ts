export interface Turn {
  role: "user" | "model";
  text: string;
}

export interface LlmResult {
  text: string;
  totalTokens: number;
  blocked: boolean;
}

export class LlmError extends Error {
  constructor(message: string, readonly status: number) {
    super(message);
  }
}

const MAX_OUTPUT_TOKENS = 1024; // limit kosztu pojedynczej odpowiedzi

/** Statusy, przy których warto spróbować kolejnego modelu (limit, przeciążenie, brak modelu, brak środków). */
const TRY_NEXT = new Set([402, 404, 429, 500, 502, 503, 504]);
/** Modele, które zwróciły limit/przeciążenie, pomijamy przez chwilę (pamięć izolatu, best effort). */
const cooldown = new Map<string, number>();
const COOLDOWN_MS = 10 * 60_000;

/**
 * Kolejność: modele Gemini z listy GEMINI_MODEL (po przecinku), a gdy wszystkie zawiodą,
 * zapasowy model Cloudflare Workers AI (WORKERS_AI_MODEL) – działa bez klucza zewnętrznego.
 */
export async function generate(env: Env, system: string, contents: Turn[]): Promise<LlmResult> {
  const models = env.GEMINI_MODEL.split(",").map((m) => m.trim()).filter(Boolean);
  if (models.some((m) => !/^[a-z0-9.\-]+$/i.test(m))) throw new LlmError("invalid model config", 500);

  let last: LlmError = new LlmError("no model available", 502);
  const now = Date.now();
  const available = models.filter((m) => (cooldown.get(m) ?? 0) < now);

  for (const model of env.GEMINI_API_KEY ? available : []) {
    const thinking = !!env.GEMINI_THINKING_LEVEL && model.startsWith("gemini-3");
    try {
      return await generateWith(env, model, system, contents, thinking);
    } catch (e) {
      if (e instanceof LlmError && e.status === 400 && thinking) {
        try {
          return await generateWith(env, model, system, contents, false); // model bez obsługi thinkingLevel
        } catch (e2) {
          last = e2 instanceof LlmError ? e2 : new LlmError("model request failed", 502);
        }
      } else {
        last = e instanceof LlmError ? e : new LlmError("model request failed", 504); // timeout / sieć
      }
      if (last.status === 429 || last.status === 402) cooldown.set(model, Date.now() + COOLDOWN_MS);
      if (!TRY_NEXT.has(last.status)) break; // np. 401/403 – zły klucz, kolejne modele Gemini nic nie dadzą
    }
  }

  if (env.AI && env.WORKERS_AI_MODEL) {
    try {
      return await generateWorkersAi(env, system, contents);
    } catch (e) {
      console.error("workers_ai_error", e instanceof Error ? e.message : e);
    }
  }
  throw last;
}

async function generateWorkersAi(env: Env, system: string, contents: Turn[]): Promise<LlmResult> {
  const messages = [
    { role: "system", content: system },
    ...contents.map((t) => ({ role: t.role === "model" ? "assistant" : "user", content: t.text })),
  ];
  const out = (await env.AI.run(env.WORKERS_AI_MODEL as keyof AiModels, {
    messages,
    max_tokens: MAX_OUTPUT_TOKENS,
    temperature: 0.2,
  } as never)) as { response?: string; usage?: { total_tokens?: number } };
  const text = (out.response ?? "").trim();
  return { text, totalTokens: out.usage?.total_tokens ?? 0, blocked: !text };
}

async function generateWith(
  env: Env,
  model: string,
  system: string,
  contents: Turn[],
  withThinking: boolean,
): Promise<LlmResult> {
  const generationConfig: Record<string, unknown> = {
    temperature: 0.2,
    maxOutputTokens: MAX_OUTPUT_TOKENS,
  };
  if (withThinking) {
    generationConfig.thinkingConfig = { thinkingLevel: env.GEMINI_THINKING_LEVEL };
  }

  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent`,
    {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-goog-api-key": env.GEMINI_API_KEY,
      },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: system }] },
        contents: contents.map((t) => ({ role: t.role, parts: [{ text: t.text }] })),
        generationConfig,
      }),
      signal: AbortSignal.timeout(20_000),
    },
  );

  if (!res.ok) {
    // Nie zwracamy treści błędu providera do klienta (może zawierać szczegóły konfiguracji).
    const detail = await res.text().catch(() => "");
    console.error("gemini_error", model, res.status, detail.slice(0, 500));
    throw new LlmError("upstream model error", res.status);
  }

  const data = (await res.json()) as GeminiResponse;
  const totalTokens = data.usageMetadata?.totalTokenCount ?? 0;
  const cand = data.candidates?.[0];
  const text = (cand?.content?.parts ?? [])
    .filter((p) => !p.thought && typeof p.text === "string")
    .map((p) => p.text)
    .join("")
    .trim();

  const blocked = !text || !!data.promptFeedback?.blockReason || cand?.finishReason === "SAFETY";
  return { text, totalTokens, blocked };
}

interface GeminiResponse {
  candidates?: {
    content?: { parts?: { text?: string; thought?: boolean }[] };
    finishReason?: string;
  }[];
  promptFeedback?: { blockReason?: string };
  usageMetadata?: { totalTokenCount?: number };
}
