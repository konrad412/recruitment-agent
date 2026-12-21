/**
 * Minimalny serwer MCP (transport Streamable HTTP, odpowiedzi application/json, bezstanowy).
 * Endpoint: POST /mcp, autoryzacja: Authorization: Bearer <token>.
 */
import type { Principal } from "./auth";
import { chat, MAX_MESSAGE_CHARS } from "./chat";
import { json } from "./http";
import { OVERVIEW } from "./profile";

const SUPPORTED_VERSIONS = ["2025-11-25", "2025-06-18", "2025-03-26", "2024-11-05"];

const TOOLS = [
  {
    name: "ask_candidate_agent",
    title: "Zapytaj agenta rekrutacyjnego Konrada",
    description:
      "Ask a question about candidate Konrad Milewski (CV, experience, projects, skills, limitations). Answers only from the candidate's data and says so when it doesn't know. Polish or English. Pass conversation_id from a previous result to continue a conversation (kept for 24h).",
    inputSchema: {
      type: "object",
      properties: {
        question: { type: "string", minLength: 1, maxLength: MAX_MESSAGE_CHARS, description: "Question about the candidate." },
        conversation_id: { type: "string", description: "Optional id returned by a previous call, to keep context." },
      },
      required: ["question"],
      additionalProperties: false,
    },
    outputSchema: {
      type: "object",
      properties: { answer: { type: "string" }, conversation_id: { type: "string" } },
      required: ["answer", "conversation_id"],
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
  {
    name: "get_candidate_overview",
    title: "Podsumowanie kandydata",
    description: "Static structured summary of the candidate (no LLM call, no cost).",
    inputSchema: { type: "object", properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
  },
];

type Rpc = { jsonrpc?: string; id?: string | number | null; method?: string; params?: Record<string, unknown> };

const rpcResult = (id: Rpc["id"], result: unknown) => json({ jsonrpc: "2.0", id, result });
const rpcError = (id: Rpc["id"], code: number, message: string, status = 200) =>
  json({ jsonrpc: "2.0", id: id ?? null, error: { code, message } }, status);

export async function handleMcp(req: Request, env: Env, principal: Principal, body: unknown): Promise<Response> {
  if (Array.isArray(body)) return rpcError(null, -32600, "Batch requests are not supported", 400);
  const msg = body as Rpc;
  if (!msg || typeof msg !== "object" || msg.jsonrpc !== "2.0" || typeof msg.method !== "string") {
    return rpcError(null, -32600, "Invalid JSON-RPC request", 400);
  }
  // Notyfikacje i odpowiedzi klienta (bez id) – potwierdzamy 202 bez treści.
  if (msg.id === undefined) return new Response(null, { status: 202 });

  const { id, method } = msg;
  const params = msg.params ?? {};

  switch (method) {
    case "initialize": {
      const requested = String(params.protocolVersion ?? "");
      return rpcResult(id, {
        protocolVersion: SUPPORTED_VERSIONS.includes(requested) ? requested : SUPPORTED_VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: "konrad-recruitment-agent", title: "Agent rekrutacyjny Konrada Milewskiego", version: "1.0.0" },
        instructions:
          "Recruitment agent representing candidate Konrad Milewski. Use ask_candidate_agent for questions; get_candidate_overview for a free structured summary.",
      });
    }
    case "ping":
      return rpcResult(id, {});
    case "tools/list":
      return rpcResult(id, { tools: TOOLS });
    case "tools/call": {
      const name = params.name;
      const args = (params.arguments ?? {}) as Record<string, unknown>;
      if (name === "get_candidate_overview") {
        return rpcResult(id, {
          content: [{ type: "text", text: JSON.stringify(OVERVIEW, null, 2) }],
          structuredContent: OVERVIEW,
        });
      }
      if (name === "ask_candidate_agent") {
        const r = await chat(env, principal, args.question, args.conversation_id);
        if (!r.ok) {
          return rpcResult(id, { content: [{ type: "text", text: `${r.code}: ${r.message}` }], isError: true });
        }
        const out = { answer: r.answer, conversation_id: r.conversation_id };
        return rpcResult(id, { content: [{ type: "text", text: r.answer }], structuredContent: out });
      }
      return rpcError(id, -32602, `Unknown tool: ${String(name)}`);
    }
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}
