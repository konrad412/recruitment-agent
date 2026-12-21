"use strict";

const $ = (id) => document.getElementById(id);
const loginView = $("login-view");
const chatView = $("chat-view");
const messages = $("messages");
const input = $("input");
const sendBtn = $("send");
let conversationId = null;
let busy = false;

const ERRORS = {
  invalid_token: "Nieprawidłowy lub wygasły kod dostępu.",
  too_many_attempts: "Zbyt wiele prób logowania. Spróbuj ponownie za 15 minut.",
  unauthorized: "Sesja wygasła. Zaloguj się ponownie.",
  rate_limited: "Za dużo pytań naraz. Odczekaj chwilę.",
  daily_limit: "Wyczerpano dzienny limit dla tego kodu dostępu.",
  budget_exhausted: "Wyczerpano dzienny budżet kosztów agenta. Spróbuj później.",
  agent_disabled: "Agent jest chwilowo wyłączony.",
  model_unavailable: "Model językowy jest chwilowo niedostępny. Spróbuj ponownie.",
  conversation_not_found: "Rozmowa wygasła. Zaczynam nową.",
  invalid_message: "Wiadomość musi mieć od 1 do 1000 znaków.",
};

async function api(path, body) {
  const res = await fetch(path, {
    method: body === undefined ? "GET" : "POST",
    headers: body === undefined ? {} : { "content-type": "application/json" },
    body: body === undefined ? undefined : JSON.stringify(body),
    credentials: "same-origin",
  });
  let data = null;
  try { data = await res.json(); } catch { /* pusta odpowiedź */ }
  return { res, data };
}

function show(view) {
  loginView.hidden = view !== "login";
  chatView.hidden = view !== "chat";
  $("logout").hidden = view !== "chat";
  if (view === "chat") {
    input.focus();
    refreshUsage();
  } else $("token").focus();
}

async function refreshUsage() {
  try {
    const { res, data } = await api("/api/usage");
    if (!res.ok) return;
    const left = Math.max(0, data.requests_per_day_limit - data.requests_today);
    const until = new Date(data.token_expires_at).toLocaleDateString("pl-PL");
    $("usage").textContent = `Dziś pozostało ${left}/${data.requests_per_day_limit} pytań · dostęp do ${until}`;
  } catch { /* pasek informacyjny jest opcjonalny */ }
}

function addMessage(role, text) {
  const el = document.createElement("div");
  el.className = `msg ${role}`;
  el.textContent = text; // zawsze tekst, nigdy HTML
  messages.appendChild(el);
  messages.scrollTop = messages.scrollHeight;
  return el;
}

async function init() {
  const { data } = await api("/auth/session");
  show(data && data.authenticated ? "chat" : "login");
}

$("login-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const err = $("login-error");
  err.textContent = "";
  const token = $("token").value.trim();
  const { res, data } = await api("/auth/login", { token });
  if (res.ok) {
    $("token").value = "";
    show("chat");
  } else {
    err.textContent = ERRORS[data?.error?.code] || "Nie udało się zalogować.";
  }
});

$("logout").addEventListener("click", async () => {
  await api("/auth/logout", {});
  conversationId = null;
  show("login");
});

$("new-chat").addEventListener("click", () => {
  conversationId = null;
  messages.querySelectorAll(".msg:not(.intro)").forEach((n) => n.remove());
  $("suggestions").hidden = false;
  input.focus();
});

input.addEventListener("input", () => {
  $("counter").textContent = `${input.value.length} / 1000`;
});

input.addEventListener("keydown", (e) => {
  if (e.key === "Enter" && !e.shiftKey) {
    e.preventDefault();
    $("chat-form").requestSubmit();
  }
});

$("suggestions").addEventListener("click", (e) => {
  if (e.target instanceof HTMLButtonElement) {
    input.value = e.target.textContent;
    $("chat-form").requestSubmit();
  }
});

$("chat-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const text = input.value.trim();
  if (!text || busy) return;
  busy = true;
  sendBtn.disabled = true;
  $("suggestions").hidden = true;
  addMessage("user", text);
  input.value = "";
  $("counter").textContent = "0 / 1000";
  const pending = addMessage("agent pending", "");
  pending.setAttribute("aria-label", "Agent pisze");
  for (let i = 0; i < 3; i++) pending.appendChild(document.createElement("span")).className = "dot";

  try {
    let { res, data } = await api("/api/chat", { message: text, conversation_id: conversationId });
    if (res.status === 404 && data?.error?.code === "conversation_not_found") {
      conversationId = null;
      ({ res, data } = await api("/api/chat", { message: text }));
    }
    pending.remove();
    if (res.ok) {
      conversationId = data.conversation_id;
      addMessage("agent", data.answer);
    } else if (res.status === 401) {
      addMessage("system", ERRORS.unauthorized);
      setTimeout(() => show("login"), 1200);
    } else {
      addMessage("system", ERRORS[data?.error?.code] || "Coś poszło nie tak. Spróbuj ponownie.");
    }
  } catch {
    pending.remove();
    addMessage("system", "Brak połączenia z serwerem.");
  } finally {
    refreshUsage();
    busy = false;
    sendBtn.disabled = false;
    input.focus();
  }
});

init();
