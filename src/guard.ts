import { DurableObject } from "cloudflare:workers";
import type { Turn } from "./llm";

/**
 * Jedna instancja ("global") Durable Object z SQLite. Daje silnie spójne liczniki:
 *  - rate limit na token (minuta / doba) i na IP przy logowaniu,
 *  - budżet tokenów LLM: na token / doba, globalnie / doba, globalnie łącznie (twardy limit kosztów),
 *  - historia rozmów trzymana po stronie serwera (klient nie może podrobić wcześniejszych odpowiedzi agenta).
 * Rozmowy są kasowane po 24 h.
 */

export interface Limits {
  reqPerMin: number;
  reqPerDay: number;
  tokensPerDayPerToken: number;
  tokensPerDayGlobal: number;
  tokensTotalGlobal: number;
}

export type BeginResult =
  | { ok: true; history: Turn[] }
  | { ok: false; code: "rate_limited" | "daily_limit" | "budget_exhausted" | "conversation_not_found"; retryAfter?: number };

const MIN = 60_000;
const DAY = 86_400_000;
const CONVERSATION_TTL = DAY;
const MAX_STORED_TURNS = 20;
const CONTEXT_TURNS = 10;

export class Guard extends DurableObject<Env> {
  private sql: SqlStorage;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    this.sql = ctx.storage.sql;
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS counters (k TEXT PRIMARY KEY, n INTEGER NOT NULL, expires INTEGER NOT NULL);
      CREATE TABLE IF NOT EXISTS conversations (id TEXT PRIMARY KEY, owner TEXT NOT NULL, turns TEXT NOT NULL, updated INTEGER NOT NULL);
    `);
  }

  private read(k: string, now: number): number {
    const row = this.sql.exec<{ n: number }>("SELECT n FROM counters WHERE k = ? AND expires > ?", k, now).toArray()[0];
    return row?.n ?? 0;
  }

  private add(k: string, delta: number, expires: number, now: number): void {
    this.sql.exec(
      `INSERT INTO counters (k, n, expires) VALUES (?, ?, ?)
       ON CONFLICT(k) DO UPDATE SET
         n = CASE WHEN counters.expires > ? THEN counters.n + excluded.n ELSE excluded.n END,
         expires = CASE WHEN counters.expires > ? THEN counters.expires ELSE excluded.expires END`,
      k, delta, expires, now, now,
    );
  }

  private keys(tokenId: string, now: number) {
    const minute = Math.floor(now / MIN);
    const day = new Date(now).toISOString().slice(0, 10);
    return {
      rpm: `rpm:${tokenId}:${minute}`,
      rpd: `rpd:${tokenId}:${day}`,
      tpd: `tpd:${tokenId}:${day}`,
      gpd: `gpd:${day}`,
      gtotal: "gtotal",
      minuteEnd: (minute + 1) * MIN,
      dayEnd: (Math.floor(now / DAY) + 1) * DAY,
    };
  }

  /** Limit NIEUDANYCH prób logowania z jednego IP (ochrona przed zgadywaniem tokenów). */
  async loginAllowed(ip: string, limitPer15Min: number): Promise<boolean> {
    const now = Date.now();
    return this.read(`login:${ip}:${Math.floor(now / (15 * MIN))}`, now) < limitPer15Min;
  }

  async loginFailed(ip: string): Promise<void> {
    const now = Date.now();
    const win = Math.floor(now / (15 * MIN));
    this.add(`login:${ip}:${win}`, 1, (win + 1) * 15 * MIN, now);
  }

  async begin(tokenId: string, conversationId: string, isNew: boolean, limits: Limits): Promise<BeginResult> {
    const now = Date.now();
    this.cleanup(now);
    const k = this.keys(tokenId, now);

    if (this.read(k.gtotal, now) >= limits.tokensTotalGlobal || this.read(k.gpd, now) >= limits.tokensPerDayGlobal) {
      return { ok: false, code: "budget_exhausted", retryAfter: Math.ceil((k.dayEnd - now) / 1000) };
    }
    if (this.read(k.tpd, now) >= limits.tokensPerDayPerToken || this.read(k.rpd, now) >= limits.reqPerDay) {
      return { ok: false, code: "daily_limit", retryAfter: Math.ceil((k.dayEnd - now) / 1000) };
    }
    if (this.read(k.rpm, now) >= limits.reqPerMin) {
      return { ok: false, code: "rate_limited", retryAfter: Math.ceil((k.minuteEnd - now) / 1000) };
    }

    let history: Turn[] = [];
    if (!isNew) {
      const row = this.sql
        .exec<{ owner: string; turns: string }>("SELECT owner, turns FROM conversations WHERE id = ?", conversationId)
        .toArray()[0];
      // Rozmowa innego tokenu traktowana jak nieistniejąca (bez ujawniania, że istnieje).
      if (!row || row.owner !== tokenId) return { ok: false, code: "conversation_not_found" };
      history = (JSON.parse(row.turns) as Turn[]).slice(-CONTEXT_TURNS);
    }

    this.add(k.rpm, 1, k.minuteEnd + MIN, now);
    this.add(k.rpd, 1, k.dayEnd + DAY, now);
    return { ok: true, history };
  }

  async finish(tokenId: string, conversationId: string, userText: string, answer: string, tokens: number): Promise<void> {
    const now = Date.now();
    const k = this.keys(tokenId, now);
    this.add(k.tpd, tokens, k.dayEnd + DAY, now);
    this.add(k.gpd, tokens, k.dayEnd + DAY, now);
    this.add(k.gtotal, tokens, Number.MAX_SAFE_INTEGER, now);

    const row = this.sql
      .exec<{ turns: string }>("SELECT turns FROM conversations WHERE id = ? AND owner = ?", conversationId, tokenId)
      .toArray()[0];
    const turns: Turn[] = row ? JSON.parse(row.turns) : [];
    turns.push({ role: "user", text: userText }, { role: "model", text: answer });
    this.sql.exec(
      `INSERT INTO conversations (id, owner, turns, updated) VALUES (?, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET turns = excluded.turns, updated = excluded.updated`,
      conversationId, tokenId, JSON.stringify(turns.slice(-MAX_STORED_TURNS)), now,
    );
  }

  async usage(tokenId: string, limits: Limits) {
    const now = Date.now();
    const k = this.keys(tokenId, now);
    return {
      requests_today: this.read(k.rpd, now),
      requests_per_day_limit: limits.reqPerDay,
      requests_per_minute_limit: limits.reqPerMin,
      tokens_today: this.read(k.tpd, now),
      tokens_per_day_limit: limits.tokensPerDayPerToken,
      global_budget_exhausted:
        this.read(k.gtotal, now) >= limits.tokensTotalGlobal || this.read(k.gpd, now) >= limits.tokensPerDayGlobal,
      resets_at: new Date(k.dayEnd).toISOString(),
    };
  }

  private cleanup(now: number): void {
    this.sql.exec("DELETE FROM counters WHERE expires <= ?", now);
    this.sql.exec("DELETE FROM conversations WHERE updated <= ?", now - CONVERSATION_TTL);
  }
}
