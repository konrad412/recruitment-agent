/**
 * Minimalna implementacja protokołu A2A (Agent2Agent, JSON-RPC over HTTP):
 *  - GET  /.well-known/agent-card.json – publiczna karta agenta (bez danych kandydata poza nazwą i rolą),
 *  - POST /a2a – metoda message/send (odpowiedź synchroniczna jako Message), autoryzacja Bearer.
 * contextId A2A = conversation_id agenta (kontekst rozmowy po stronie serwera, 24 h).
 */
import type { Principal } from "./auth";
import { chat } from "./chat";
import { json } from "./http";

export function agentCard(origin: string) {
  return {
    protocolVersion: "0.3.0",
    name: "Agent rekrutacyjny Konrada Milewskiego",
    description:
      "Recruitment agent representing candidate Konrad Milewski (Forward Deployed Engineer). Answers questions about his CV, experience, projects, skills and limitations, only from the candidate's data; says so when it doesn't know. Polish or English.",
    url: `${origin}/a2a`,
    preferredTransport: "JSONRPC",
    version: "1.0.0",
    documentationUrl: `${origin}/docs.html`,
    capabilities: { streaming: false, pushNotifications: false, stateTransitionHistory: false },
    defaultInputModes: ["text/plain"],
    defaultOutputModes: ["text/plain"],
    securitySchemes: { bearer: { type: "http", scheme: "bearer", description: "Individual, expiring access token (rk_...)" } },
    security: [{ bearer: [] }],
    skills: [
      {
        id: "candidate-qa",
        name: "Pytania o kandydata",
        description: "Answers recruiter questions about the candidate: experience, skills, projects, availability, limitations.",
        tags: ["recruitment", "cv", "candidate"],
        examples: ["Jakie doświadczenie komercyjne ma Konrad?", "What are Konrad's main technical skills?"],
      },
    ],
  };
}

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const rpcResult = (id: Rpc["id"], result: unknown) => json({ jsonrpc: "2.0", id, result });
const rpcError = (id: Rpc["id"], code: number, message: string, status = 200) =>
  json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status);

export async function handleA2a(env: Env, principal: Principal, body: unknown): Promise<Response> {
  const msg = body as Rpc;
  if (!msg || typeof msg !== "object" || Array.isArray(msg) || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return rpcError(null, -32600, "Invalid JSON-RPC request", 400);
  }
  const { id, method } = msg;

  if (method === "tasks/get" || method === "tasks/cancel") {
    return rpcError(id, -32001, "Task not found (this agent answers synchronously with messages)");
  }
  if (method !== "message/send") return rpcError(id, -32601, `Method not found: ${method}`);

  const message = (msg.params?.message ?? {}) as {
    role?: string;
    parts?: { kind?: string; text?: string }[];
    contextId?: string;
  };
  const text = (message.parts ?? [])
    .filter((p) => p?.kind === "text" && typeof p.text === "string")
    .map((p) => p.text)
    .join("\n");
  if (!text) return rpcError(id, -32602, "message.parts must contain at least one text part");

  // Nieznany contextId (np. nadany przez klienta) = nowa rozmowa.
  const ctx = typeof message.contextId === "string" && /^c_[a-f0-9]{24}$/.test(message.contextId) ? message.contextId : undefined;
  let r = await chat(env, principal, text, ctx);
  if (!r.ok && r.code === "conversation_not_found") r = await chat(env, principal, text, undefined);
  if (!r.ok) return rpcError(id, -32603, `${r.code}: ${r.message}`);

  return rpcResult(id, {
    kind: "message",
    role: "agent",
    messageId: crypto.randomUUID(),
    contextId: r.conversation_id,
    parts: [{ kind: "text", text: r.answer }],
  });
}
