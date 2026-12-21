/**
 * Dane kandydata są oddzielone od kodu:
 *  - src/profile.local.ts – prawdziwy profil (ignorowany przez git, trafia do Workera tylko przy wdrożeniu),
 *  - src/profile.example.ts – przykładowy profil fikcyjnej osoby, pokazujący format.
 *
 * Aby uruchomić projekt u siebie: cp src/profile.example.ts src/profile.local.ts
 */
export { PROFILE, OVERVIEW } from "./profile.local";
