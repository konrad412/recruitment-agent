# Agent rekrutacyjny Konrada Milewskiego

Agent AI, który reprezentuje kandydata w rekrutacji i odpowiada na pytania o jego CV, doświadczenie, projekty,
kompetencje i ograniczenia. Działa w przeglądarce (czat) oraz programowo przez **REST API** i **MCP**.

## Architektura

```
Przeglądarka ──(cookie sesji)──┐
REST klient ──(Bearer token)───┼──► Cloudflare Worker (TypeScript)
Agent MCP ───(Bearer token)────┘      │  auth · walidacja · CSRF/Origin · nagłówki bezpieczeństwa
                                      ├─► Durable Object "Guard" (SQLite): rate limit, budżet tokenów, historia rozmów (24 h)
                                      ├─► Gemini API (lista modeli z fallbackiem; bez narzędzi, temperature 0.2)
                                      └─► Workers AI (Llama 3.3 70B), zapas, gdy Gemini jest niedostępne lub poza limitem
Statyczny frontend (HTML/CSS/JS, bez frameworka) serwowany z Workers Static Assets.
```

| Plik | Rola |
| --- | --- |
| `src/index.ts` | Routing, uwierzytelnianie, obsługa błędów |
| `src/auth.ts` | Tokeny (tylko hashe SHA-256, data ważności, odwoływanie) i sesje HMAC |
| `src/chat.ts` | Logika rozmowy: walidacja, limity, wywołanie modelu, filtr odpowiedzi |
| `src/prompt.ts` | System prompt, izolacja wiadomości rozmówcy, heurystyki prompt injection |
| `src/guard.ts` | Durable Object: liczniki, budżety kosztów, historia rozmów |
| `src/mcp.ts` | Serwer MCP (Streamable HTTP, JSON, bezstanowy) |
| `src/profile.ts` | Ładuje profil kandydata z `src/profile.local.ts` (poza repo); format w `src/profile.example.ts` |
| `scripts/eval.mjs` | Testy end-to-end (autoryzacja, rzetelność, prompt injection) |

## Bezpieczeństwo

- **Autoryzacja:** indywidualne tokeny `rk_…` z datą ważności; w konfiguracji tylko ich hashe. Przeglądarka dostaje
  ciasteczko `HttpOnly; Secure; SameSite=Strict` podpisane HMAC. Odwołanie tokenu unieważnia też jego sesje.
- **Nadużycia i koszty:** limity na token (zapytania/min, zapytania/dzień, tokeny LLM/dzień), globalny dzienny i
  całkowity budżet tokenów (po przekroczeniu agent odmawia), limit prób logowania na IP, limit długości wiadomości,
  body i odpowiedzi. Klucz Gemini pochodzi z osobnego projektu na darmowym tierze (bez podpiętych płatności), a zapasowy model działa w darmowym przydziale Workers AI, więc koszt LLM wynosi 0 zł. Wyłącznik awaryjny `AGENT_ENABLED`.
- **Prompt injection:** model nie ma narzędzi ani dostępu do danych poza profilem kandydata, więc wstrzyknięte
  polecenie nie może wywołać akcji. Wiadomości są izolowane w znacznikach i traktowane jako dane; podejrzane
  wiadomości dostają dodatkowe ostrzeżenie systemowe. Historia rozmowy jest trzymana po stronie serwera, więc nie da
  się podrobić wcześniejszych odpowiedzi agenta. Odpowiedzi przechodzą filtr wycieku instrukcji (canary).
- **Brak panelu administracyjnego w sieci:** zarządzanie tokenami i limitami odbywa się wyłącznie przez sekrety i
  konfigurację Cloudflare (`wrangler`).
- **Web:** ścisłe CSP (bez inline JS), `X-Frame-Options: DENY`, ochrona CSRF (Origin + SameSite), treść renderowana
  wyłącznie jako tekst (brak XSS).
- **Minimalizacja danych:** profil nie zawiera telefonu, prywatnego e-maila ani danych osób trzecich. Prawdziwy profil
  jest oddzielony od kodu i nie trafia do repozytorium (`src/profile.local.ts` w `.gitignore`).

## Rzetelność

Agent odpowiada wyłącznie na podstawie profilu kandydata, a gdy informacji brakuje, mówi to wprost. Profil zawiera
też jawną listę tematów, których nie obejmuje (np. oczekiwania finansowe), żeby model nie próbował zgadywać.

## Uruchomienie

```bash
npm install
cp src/profile.example.ts src/profile.local.ts   # uzupełnij profil kandydata
cp .dev.vars.example .dev.vars        # uzupełnij GEMINI_API_KEY, SESSION_SECRET, ACCESS_TOKENS
npm run token -- --id moj-test --exp 2027-01-10
npm run dev
BASE_URL=http://localhost:8787 TOKEN=rk_... npm run eval
```

Wdrożenie:

```bash
npx wrangler secret put GEMINI_API_KEY
npx wrangler secret put SESSION_SECRET
npx wrangler secret put ACCESS_TOKENS < access-tokens.local.json
npm run deploy
```

Dokumentacja API dla integratorów: `/docs.html`, specyfikacja: `/openapi.json`.
