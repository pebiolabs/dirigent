// Werkzeuge, mit denen dieses Release getestet ist (werkzeuge.json): geprueft = Version im Test, minimum nur mit belegtem Grund.
import { readFileSync } from 'node:fs';

export const WERKZEUGE: Record<string, { geprueft: string; minimum?: string; grund?: string }> =
  JSON.parse(readFileSync(new URL('../werkzeuge.json', import.meta.url), 'utf8'));

// neueste: nur claude, codex, agy (werkzeug-update.ts), null = nicht bekannt.
// neuer: neuer als getestet (neutral). unbekannt: Abfrage gescheitert oder keine Version in der Ausgabe.
export type WerkzeugStand = { name: string; version: string | null; geprueft: string; stand: 'ok' | 'neuer' | 'zu_alt' | 'unbekannt'; session_benutzer?: boolean; neueste?: string | null };

export const kleiner = (a: string, b: string) => {
  const [x, y] = [a, b].map((v) => v.split('.').map(Number));
  const i = Array.from({ length: Math.max(x.length, y.length) }, (_, k) => k).find((k) => (x[k] ?? 0) !== (y[k] ?? 0));
  return i !== undefined && (x[i] ?? 0) < (y[i] ?? 0);
};
// ausgabe: stdout von `<name> --version`; gelesen wird die erste Versionsnummer der ersten Zeile.
export function bewerte(name: string, ausgabe: string): WerkzeugStand {
  const { geprueft, minimum } = WERKZEUGE[name];
  const version = /\d+\.\d+(?:\.\d+)*/.exec(ausgabe.trim().split('\n')[0])?.[0] ?? null;
  const stand = !version ? 'unbekannt' : minimum && kleiner(version, minimum) ? 'zu_alt' : kleiner(geprueft, version) ? 'neuer' : 'ok';
  return { name, version, geprueft, stand };
}
