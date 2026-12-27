// Freigaben und Plan-Ja aus einer Kommentarliste über den echten Weg des Dienstes (verarbeite, gueltigeFreigaben), Plan Version 1 liegt vor.
import { gueltigeFreigaben, verarbeite } from '../src/dirigent.ts';
import type { Kommentar } from '../src/youtrack.ts';
import { neuerZustand } from '../src/zustand.ts';

function ausgewertet(ks: Kommentar[], logins: string[], bots: string[]) {
  const z = neuerZustand();
  z.phase = 'freigabe';
  z.plan = { n: 1, hash: 'h', dateien: ['a'], zweit: '2-zweitmeinung.md' };
  verarbeite(z, ks, logins, bots);
  return z;
}
export const freigabenVon = (ks: Kommentar[], logins: string[], bots: string[], beschreibung = '') => gueltigeFreigaben(ausgewertet(ks, logins, bots), beschreibung);
export const planJa = (ks: Kommentar[], logins: string[], bots: string[]) => ausgewertet(ks, logins, bots).plan_freigabe?.plan === 1;
