/**
 * PRZYKŁADOWY profil fikcyjnej osoby – pokazuje format. Skopiuj do src/profile.local.ts i uzupełnij.
 *
 * Zasady (minimalizacja danych):
 *  - tylko informacje potrzebne do rekrutacji; bez telefonu, adresu, daty urodzenia, zdjęcia,
 *  - bez danych osób trzecich (np. nazwisk przełożonych, właścicieli firm jednoosobowych),
 *  - sekcja "Czego NIE ma w danych" pomaga modelowi przyznać, że czegoś nie wie, zamiast zgadywać.
 */
export const PROFILE = `
# Kandydat: Jan Przykładowy
Rola, o którą się ubiega: Forward Deployed Engineer.
Lokalizacja: Warszawa.
Profile publiczne: github.com/przyklad

## Doświadczenie zawodowe
### Junior Developer, Przykładowa Firma Sp. z o.o., 01.2025 – obecnie
- Rozwój aplikacji webowych w TypeScript i Node.js.

## Umiejętności techniczne
- TypeScript, Node.js, SQL, Git.

## Wykształcenie
- Informatyka, studia inżynierskie, 10.2024 – obecnie.

## Języki
- Polski: ojczysty. Angielski: B2.

## Dostępność i warunki
- Wymiar pracy, forma pracy, oczekiwania finansowe: uzupełnij albo wpisz "do ustalenia na rozmowie".

## Czego NIE ma w danych (agent ma mówić, że nie wie)
Forma umowy, termin rozpoczęcia, doświadczenie z technologiami spoza listy powyżej, hobby i życie prywatne.
`.trim();

export const OVERVIEW = {
  name: "Jan Przykładowy",
  applying_for: "Forward Deployed Engineer",
  headline: "Junior Developer",
  location: "Warszawa",
  core_skills: ["TypeScript", "Node.js", "SQL", "Git"],
  languages: { polish: "ojczysty", english: "B2" },
  links: ["https://github.com/przyklad"],
  note: "Szczegółowe pytania zadawaj przez ask_candidate_agent / POST /api/chat.",
} as const;
