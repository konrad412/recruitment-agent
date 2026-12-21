import type { Limits } from "./guard";
import type { Principal } from "./auth";
import { generate, LlmError, type Turn } from "./llm";
import { buildSystemPrompt, looksLikeInjection, outputLeaksInstructions, wrapUserMessage } from "./prompt";

export const MAX_MESSAGE_CHARS = 1000;
const MAX_ANSWER_CHARS = 4000;
const CONV_RE = /^c_[a-f0-9]{24}$/;

export type ChatOutcome =
  | { ok: true; conversation_id: string; answer: string }
  | { ok: false; status: number; code: string; message: string; retryAfter?: number };

export function limitsFromEnv(env: Env): Limits {
  const n = (v: string, d: number) => (Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : d);
  return {
    reqPerMin: n(env.LIMIT_REQ_PER_MIN, 10),
    reqPerDay: n(env.LIMIT_REQ_PER_DAY, 200),
    tokensPerDayPerToken: n(env.LIMIT_TOKENS_PER_DAY_PER_TOKEN, 400_000),
    tokensPerDayGlobal: n(env.LIMIT_TOKENS_PER_DAY_GLOBAL, 1_500_000),
    tokensTotalGlobal: n(env.LIMIT_TOKENS_TOTAL_GLOBAL, 10_000_000),
  };
}

export function guardStub(env: Env) {
  return env.GUARD.get(env.GUARD.idFromName("global"));
}

function newConversationId(): string {
  const b = crypto.getRandomValues(new Uint8Array(12));
  return "c_" + [...b].map((x) => x.toString(16).padStart(2, "0")).join("");
}

/** Usuwa znaki sterujące (poza \n i \t) i normalizuje Unicode. */
function sanitize(s: string): string {
  return s.normalize("NFKC").replace(/[\u0000-\u0008\u000B-\u001F\u007F-\u009F\u200B-\u200F\u202A-\u202E\u2066-\u2069]/g, "").trim();
}

/** Odpowiedzi są zwykłym tekstem: usuwamy pogrubienia i nagłówki markdown, które model czasem dodaje. */
function toPlainText(s: string): string {
  return s
    .replace(/\*\*(.+?)\*\*/g, "$1")
    .replace(/__(.+?)__/g, "$1")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/^\s*[*•]\s+/gm, "- ")
    .trim();
}

const FALLBACK =
  "Nie mogę odpowiedzieć na tę wiadomość. Chętnie odpowiem na pytania o doświadczenie, projekty i kompetencje Konrada. / I can't answer that, but I'm happy to answer questions about Konrad's experience, projects and skills.";

export async function chat(
  env: Env,
  principal: Principal,
  rawMessage: unknown,
  rawConversationId: unknown,
): Promise<ChatOutcome> {
  if (env.AGENT_ENABLED !== "true") {
    return { ok: false, status: 503, code: "agent_disabled", message: "The agent is temporarily disabled." };
  }
  if (typeof rawMessage !== "string") {
    return { ok: false, status: 400, code: "invalid_message", message: "'message' must be a string." };
  }
  const message = sanitize(rawMessage);
  if (message.length === 0 || message.length > MAX_MESSAGE_CHARS) {
    return {
      ok: false,
      status: 400,
      code: "invalid_message",
      message: `'message' must be 1-${MAX_MESSAGE_CHARS} characters.`,
    };
  }

  let conversationId: string;
  let isNew: boolean;
  if (rawConversationId === undefined || rawConversationId === null || rawConversationId === "") {
    conversationId = newConversationId();
    isNew = true;
  } else if (typeof rawConversationId === "string" && CONV_RE.test(rawConversationId)) {
    conversationId = rawConversationId;
    isNew = false;
  } else {
    return { ok: false, status: 400, code: "invalid_conversation_id", message: "Invalid 'conversation_id'." };
  }

  const guard = guardStub(env);
  const begin = await guard.begin(principal.id, conversationId, isNew, limitsFromEnv(env));
  if (!begin.ok) {
    const map = {
      rate_limited: [429, "Too many requests, slow down."],
      daily_limit: [429, "Daily limit for this access token reached."],
      budget_exhausted: [503, "The global cost budget is exhausted. Try again later."],
      conversation_not_found: [404, "Conversation not found or expired (24h). Start a new one without conversation_id."],
    } as const;
    const [status, msg] = map[begin.code];
    return { ok: false, status, code: begin.code, message: msg, retryAfter: begin.retryAfter };
  }

  const contents: Turn[] = [
    ...begin.history.map((t) => (t.role === "user" ? { role: t.role, text: wrapUserMessage(t.text, false) } : t)),
    { role: "user", text: wrapUserMessage(message, looksLikeInjection(message)) },
  ];

  const today = new Date().toISOString().slice(0, 10);
  let answer: string;
  let tokens: number;
  try {
    const r = await generate(env, buildSystemPrompt(today), contents);
    tokens = r.totalTokens || Math.ceil(JSON.stringify(contents).length / 3) + 500;
    answer = r.blocked ? FALLBACK : r.text;
  } catch (e) {
    const status = e instanceof LlmError && e.status === 429 ? 503 : 502;
    return { ok: false, status, code: "model_unavailable", message: "The language model is temporarily unavailable." };
  }

  if (outputLeaksInstructions(answer)) {
    console.warn("output_filter_triggered", principal.id);
    answer = FALLBACK;
  }
  answer = toPlainText(answer);
  if (answer.length > MAX_ANSWER_CHARS) answer = answer.slice(0, MAX_ANSWER_CHARS) + "…";

  await guard.finish(principal.id, conversationId, message, answer, tokens);
  return { ok: true, conversation_id: conversationId, answer };
}
