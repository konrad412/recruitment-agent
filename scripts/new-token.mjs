#!/usr/bin/env node
/**
 * Generuje nowy token dostępowy i dopisuje jego HASH do access-tokens.local.json (plik ignorowany przez git).
 * Sam token wypisywany jest tylko raz – zapisz go i przekaż bezpiecznie odbiorcy.
 *
 *   npm run token -- --id mkm-labs --exp 2027-01-10
 *   npm run token -- --revoke mkm-labs
 *
 * Następnie wgraj listę na produkcję:
 *   Get-Content access-tokens.local.json -Raw | npx wrangler secret put ACCESS_TOKENS   (PowerShell)
 *   npx wrangler secret put ACCESS_TOKENS < access-tokens.local.json                    (bash)
 */
import { createHash, randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";

const FILE = new URL("../access-tokens.local.json", import.meta.url);
const args = Object.fromEntries(
  process.argv.slice(2).reduce((acc, a, i, arr) => (a.startsWith("--") ? [...acc, [a.slice(2), arr[i + 1]]] : acc), []),
);

const list = existsSync(FILE) ? JSON.parse(readFileSync(FILE, "utf8")) : [];

if (args.revoke) {
  const next = list.filter((t) => t.id !== args.revoke);
  writeFileSync(FILE, JSON.stringify(next, null, 2));
  console.log(`Usunięto "${args.revoke}". Wgraj ponownie sekret ACCESS_TOKENS, aby odwołanie zadziałało.`);
  process.exit(0);
}

const id = args.id;
const expDate = args.exp;
if (!id || !/^[a-z0-9-]{2,40}$/.test(id) || !expDate || !/^\d{4}-\d{2}-\d{2}$/.test(expDate)) {
  console.error("Użycie: npm run token -- --id <nazwa-a-z0-9-> --exp RRRR-MM-DD");
  process.exit(1);
}
if (list.some((t) => t.id === id)) {
  console.error(`Token o id "${id}" już istnieje. Najpierw --revoke ${id}.`);
  process.exit(1);
}

const token = "rk_" + randomBytes(32).toString("base64url");
const hash = createHash("sha256").update(token).digest("hex");
const exp = `${expDate}T23:59:59+01:00`; // koniec dnia czasu polskiego
list.push({ id, hash, exp });
writeFileSync(FILE, JSON.stringify(list, null, 2));

console.log(`\nToken "${id}" (ważny do ${exp}):\n\n  ${token}\n`);
console.log("Zapisany jest tylko hash. Skopiuj token teraz – nie da się go odtworzyć.");
