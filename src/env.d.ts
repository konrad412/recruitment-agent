interface Env {
  ASSETS: Fetcher;
  AI: Ai;
  WORKERS_AI_MODEL: string;
  GUARD: DurableObjectNamespace<import("./guard").Guard>;

  // sekrety (wrangler secret put)
  GEMINI_API_KEY: string;
  SESSION_SECRET: string;
  ACCESS_TOKENS: string;

  // jawna konfiguracja (wrangler.jsonc -> vars)
  GEMINI_MODEL: string;
  GEMINI_THINKING_LEVEL?: string;
  AGENT_ENABLED: string;
  LIMIT_REQ_PER_MIN: string;
  LIMIT_REQ_PER_DAY: string;
  LIMIT_TOKENS_PER_DAY_PER_TOKEN: string;
  LIMIT_TOKENS_PER_DAY_GLOBAL: string;
  LIMIT_TOKENS_TOTAL_GLOBAL: string;
  LIMIT_LOGIN_PER_15MIN_PER_IP: string;
}
