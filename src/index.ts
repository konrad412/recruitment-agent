import { bearer, clearSessionCookie, createSession, verifyAccessToken, verifySession, type Principal } from "./auth";
import { chat, guardStub, limitsFromEnv } from "./chat";
import { apiError, clientIp, HttpError, isSameOrigin, json, readJson, withSecurityHeaders } from "./http";
import { handleMcp } from "./mcp";
import { agentCard, handleA2a } from "./a2a";
import { OVERVIEW } from "./profile";

export { Guard } from "./guard";

/**
 * Uwierzytelnia żądanie: Bearer token (API/MCP) albo ciasteczko sesji (przeglądarka).
 * Dla ciasteczka dodatkowo wymagany Origin z tej samej domeny (CSRF) przy metodach zmieniających stan.
 */
async function authenticate(req: Request, env: Env): Promise<Principal> {
  const token = bearer(req);
  if (token) {
    const p = await verifyAccessToken(env, token);
    if (!p) throw new HttpError(401, "unauthorized", "Invalid or expired access token");
    return p;
  }
  const p = await verifySession(env, req.headers.get("cookie"));
  if (!p) throw new HttpError(401, "unauthorized", "Missing or invalid credentials. Use 'Authorization: Bearer <token>'.");
  if (req.method !== "GET" && !isSameOrigin(req)) throw new HttpError(403, "forbidden", "Cross-origin request rejected");
  return p;
}

async function route(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url);
  const path = url.pathname.replace(/\/+$/, "") || "/";
  const m = req.method;

  if (path === "/api/health") {
    if (m !== "GET") return apiError(405, "method_not_allowed", "Use GET", { allow: "GET" });
    return json({ status: "ok" });
  }

  if (path === "/auth/login") {
    if (m !== "POST") return apiError(405, "method_not_allowed", "Use POST", { allow: "POST" });
    if (!isSameOrigin(req)) return apiError(403, "forbidden", "Cross-origin request rejected");
    const guard = guardStub(env);
    const ip = clientIp(req);
    const allowed = await guard.loginAllowed(ip, Number(env.LIMIT_LOGIN_PER_15MIN_PER_IP) || 10);
    if (!allowed) return apiError(429, "too_many_attempts", "Too many failed login attempts. Try again in 15 minutes.", { "retry-after": "900" });
    const body = (await readJson(req)) as { token?: unknown };
    const p = typeof body?.token === "string" ? await verifyAccessToken(env, body.token.trim()) : null;
    if (!p) {
      await guard.loginFailed(ip);
      return apiError(401, "invalid_token", "Invalid or expired access code");
    }
    const s = await createSession(env, p);
    return json({ ok: true, expires_at: new Date(s.exp).toISOString() }, 200, { "set-cookie": s.cookie });
  }

  if (path === "/auth/logout") {
    if (m !== "POST") return apiError(405, "method_not_allowed", "Use POST", { allow: "POST" });
    if (!isSameOrigin(req)) return apiError(403, "forbidden", "Cross-origin request rejected");
    return json({ ok: true }, 200, { "set-cookie": clearSessionCookie() });
  }

  if (path === "/auth/session") {
    if (m !== "GET") return apiError(405, "method_not_allowed", "Use GET", { allow: "GET" });
    const p = await verifySession(env, req.headers.get("cookie"));
    return json(p ? { authenticated: true, expires_at: new Date(p.exp).toISOString() } : { authenticated: false });
  }

  if (path === "/api/chat") {
    if (m !== "POST") return apiError(405, "method_not_allowed", "Use POST", { allow: "POST" });
    const p = await authenticate(req, env);
    const body = (await readJson(req)) as { message?: unknown; conversation_id?: unknown } | null;
    if (!body || typeof body !== "object") return apiError(400, "invalid_body", "Body must be a JSON object");
    const r = await chat(env, p, body.message, body.conversation_id);
    if (!r.ok) {
      return apiError(r.status, r.code, r.message, r.retryAfter ? { "retry-after": String(r.retryAfter) } : {});
    }
    return json({ conversation_id: r.conversation_id, answer: r.answer });
  }

  if (path === "/api/profile") {
    if (m !== "GET") return apiError(405, "method_not_allowed", "Use GET", { allow: "GET" });
    await authenticate(req, env);
    return json(OVERVIEW);
  }

  if (path === "/api/usage") {
    if (m !== "GET") return apiError(405, "method_not_allowed", "Use GET", { allow: "GET" });
    const p = await authenticate(req, env);
    const usage = await guardStub(env).usage(p.id, limitsFromEnv(env));
    return json({ token_id: p.id, token_expires_at: new Date(p.exp).toISOString(), ...usage });
  }

  if (path === "/.well-known/agent-card.json" || path === "/.well-known/agent.json") {
    if (m !== "GET") return apiError(405, "method_not_allowed", "Use GET", { allow: "GET" });
    return json(agentCard(url.origin), 200, { "cache-control": "public, max-age=300" });
  }

  if (path === "/a2a") {
    if (m !== "POST") return apiError(405, "method_not_allowed", "Use POST (A2A JSON-RPC)", { allow: "POST" });
    if (req.headers.get("origin") && !isSameOrigin(req)) return apiError(403, "forbidden", "Origin not allowed");
    const token = bearer(req);
    const p = token ? await verifyAccessToken(env, token) : null;
    if (!p) {
      return apiError(401, "unauthorized", "Use 'Authorization: Bearer <token>'", { "www-authenticate": 'Bearer realm="a2a"' });
    }
    return handleA2a(env, p, await readJson(req));
  }

  if (path === "/mcp") {
    if (m !== "POST") {
      // Brak strumienia SSE po stronie serwera (tryb bezstanowy).
      return apiError(405, "method_not_allowed", "Use POST (Streamable HTTP, JSON responses)", { allow: "POST" });
    }
    // Ochrona przed DNS rebinding: jeśli jest Origin, musi być nasz.
    if (req.headers.get("origin") && !isSameOrigin(req)) return apiError(403, "forbidden", "Origin not allowed");
    const token = bearer(req);
    const p = token ? await verifyAccessToken(env, token) : null;
    if (!p) {
      return apiError(401, "unauthorized", "Use 'Authorization: Bearer <token>'", {
        "www-authenticate": 'Bearer realm="mcp"',
      });
    }
    return handleMcp(req, env, p, await readJson(req));
  }

  if (path === "/api" || path.startsWith("/api/") || path.startsWith("/auth/") || path.startsWith("/mcp/")) {
    return apiError(404, "not_found", "Not found");
  }
  // Pozostałe ścieżki: statyczny frontend (nagłówki bezpieczeństwa z public/_headers).
  if (m !== "GET" && m !== "HEAD") return apiError(405, "method_not_allowed", "Use GET", { allow: "GET, HEAD" });
  return env.ASSETS.fetch(req);
}

export default {
  async fetch(req: Request, env: Env): Promise<Response> {
    const url = new URL(req.url);
    if (url.protocol === "http:" && url.hostname !== "localhost" && url.hostname !== "127.0.0.1") {
      url.protocol = "https:";
      return Response.redirect(url.toString(), 301);
    }
    let res: Response;
    try {
      res = await route(req, env);
    } catch (e) {
      if (e instanceof HttpError) {
        res = apiError(e.status, e.code, e.message, e.status === 401 ? { "www-authenticate": "Bearer" } : {});
      } else {
        console.error("unhandled", e instanceof Error ? e.stack : e);
        res = apiError(500, "internal_error", "Internal error");
      }
    }
    return withSecurityHeaders(res);
  },
} satisfies ExportedHandler<Env>;
