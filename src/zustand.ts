// Datensatz je Ticket: <worktrees>/.dirigent/<ticket>/zustand.json, die eine Quelle der Wahrheit für Phase, Plan und Freigaben.
// Kommentare und Ablage-Dateien sind nur Eingaben: der Dienst wertet sie einmal aus und schreibt das Ergebnis hierher.
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import type { RolleKonfig } from './config.ts';

export const VERSION = 1;
export const PHASEN = ['neu', 'plan', 'freigabe', 'auto', 'bau', 'review', 'merge', 'fertig', 'blocked', 'abgebrochen'] as const;
export type Phase = typeof PHASEN[number];
// plan = Planversion n, an die die Freigabe gebunden ist; 'vorab' = vor der ersten Frage gegeben, gilt für jede Version.
export type Freigabe = { bereich: string; login: string; kommentar: string; zeit: number; plan: number | 'vorab' };
// Ergebnis des Code-Prüfers zu einem PR-Stand. schluessel: Hash aus Kopf, Merge-Basis und getroffenen Prüflisten; beauftragt: die Nacharbeit
// dazu ging an die Session. Nur dieser Eintrag entscheidet über den Merge, nie ein Kommentar.
// Bei „ausfall“: pruefer = wer ausfiel, weiter = der nächste Prüfer übernimmt. Ältere Datensätze haben beides nicht (= nicht weiterreichen).
export type Pruefung = { schluessel: string; kopf: string; plan: number; zeit: number; urteil: 'freigabe' | 'nachbessern' | 'stopp' | 'ausfall'; text: string; beauftragt?: boolean; pruefer?: Pick<RolleKonfig, 'anbieter' | 'modell' | 'url'>; weiter?: boolean };
// Schritt, der nach dem Merge noch fehlt (Feld „inbetriebnahme“ in ergebnis.json); wer ist freier Text, etwa „mensch“ oder „chat“.
export type Schritt = { was: string; wer: string; beleg: string };
export type Zustand = {
  version: number;
  phase: Phase;
  plan?: { n: number; hash: string; dateien: string[]; zweit: string };
  freigaben: Freigabe[];
  plan_freigabe?: { login: string; kommentar: string; plan: number };
  laeufe: number; // Zahl der Starts; die Zeilen selbst stehen in der Datei „laeufe“ daneben
  pr?: string;
  pruefungen?: Pruefung[]; // nur zur aktuellen Planversion
  // Offene Inbetriebnahme laut letztem „review“ ([] = nichts offen). Fehlt das Feld: noch nie abgegeben, oder Ticket eines älteren Stands.
  inbetriebnahme?: Schritt[];
  // Folgeticket dazu; hash = Liste, für die es angelegt ist.
  folgeticket?: { id: string; hash: string; verknuepft?: boolean };
  // Steht vor jedem Anlegen hier. seit = letzter Versuch mit unklarem Ausgang; fehlt es, ist sicher nichts angelegt.
  folge_absicht?: { kennung: string; hash: string; seit?: number };
  // seit = erster Fehlschlag im laufenden Fenster; gemeldet = der eine Kommentar dazu steht im Ticket.
  folge_fehler?: { seit?: number; gemeldet?: boolean };
  claude_sitzung?: boolean;
  verarbeitete_kommentare?: { anzahl: number; zeit: number; id?: string };
  verlauf: { von: Phase; nach: Phase; grund: string; zeit: number }[];
};

// Erlaubte Übergänge. blocked kehrt nur in die Phase davor zurück oder in eine, die von dort erlaubt ist.
const ERLAUBT: Record<Phase, Phase[]> = {
  neu: ['plan'],
  plan: ['freigabe', 'auto'],
  freigabe: ['plan', 'bau'],
  auto: ['plan', 'bau'],
  bau: ['review'],
  // → plan nur für Altbestand ohne Plan (Nachwunsch nach dem PR): ein Bau braucht danach wieder Plan und Freigabe.
  review: ['bau', 'merge', 'plan'],
  merge: ['bau', 'fertig', 'plan'],
  fertig: ['bau'],
  blocked: [],
  abgebrochen: [],
};
const AKTIV: Phase[] = ['neu', 'plan', 'freigabe', 'auto', 'bau', 'review', 'merge'];

export class ZustandFehler extends Error {}

export const neuerZustand = (): Zustand => ({ version: VERSION, phase: 'neu', freigaben: [], laeufe: 0, verlauf: [] });

// Feld „inbetriebnahme“ aus ergebnis.json (schreibt die Session); undefined = fehlt oder ungültig.
export function schritteAus(x: unknown): Schritt[] | undefined {
  const text = (v: unknown): v is string => typeof v === 'string' && !!v.trim() && v.length <= 500 && !/[\p{Cc}\p{Zl}\p{Zp}]/u.test(v);
  if (!Array.isArray(x) || x.length > 20 || !x.every((s) => text(s?.was) && text(s?.wer) && text(s?.beleg))) return undefined;
  return x.map((s) => ({ was: s.was.trim(), wer: s.wer.trim(), beleg: s.beleg.trim() }));
}

// Phase ohne blocked: wo das Ticket fachlich steht.
export const arbeitsPhase = (z: Zustand): Phase => (z.phase === 'blocked' ? z.verlauf.findLast((v) => v.nach === 'blocked')?.von ?? 'neu' : z.phase);
// Phasen mit freigegebenem Bau: eine Session dort baut.
export const imBau = (p: Phase) => ['bau', 'review', 'merge', 'fertig'].includes(p);

// Aufenthaltsdauer je Phase in ms bis `bis` (inkl. Wartezeit zwischen Übergängen).
export function phasenDauerMs(z: Zustand, bis: number): Record<string, number> {
  const dauer: Record<string, number> = {};
  for (let i = 0; i < z.verlauf.length; i++) {
    const { nach, zeit } = z.verlauf[i];
    dauer[nach] = (dauer[nach] ?? 0) + Math.max(0, (z.verlauf[i + 1]?.zeit ?? bis) - zeit);
  }
  return dauer;
}

export function erlaubt(von: Phase, nach: Phase, vor: Phase): boolean {
  if (von === nach) return true;
  if (nach === 'blocked' || nach === 'abgebrochen') return AKTIV.includes(von) || (von === 'blocked' && nach === 'abgebrochen');
  if (von === 'blocked') return nach === vor || ERLAUBT[vor].includes(nach);
  return ERLAUBT[von].includes(nach);
}

// Einziger Weg, die Phase zu ändern. Gleiche Phase: nichts. Verboten: wirft (fail-closed beim Aufrufer).
export function uebergang(z: Zustand, nach: Phase, grund: string, zeit = Date.now()): boolean {
  if (z.phase === nach) return false;
  if (!erlaubt(z.phase, nach, arbeitsPhase(z))) throw new ZustandFehler(`Übergang ${z.phase} → ${nach} nicht erlaubt (${grund})`);
  z.verlauf.push({ von: z.phase, nach, grund, zeit });
  z.phase = nach;
  return true;
}

// Jeder abgegebene Plan stellt die Plan-Frage neu: die Plan-Freigabe verfällt immer (wie bisher: nur Antworten auf die jüngste Frage).
// Neuer Plantext oder neue Dateiliste: Version n+1, an ältere Versionen gebundene Bereichs-Freigaben verfallen.
export function neuerPlan(z: Zustand, p: { hash: string; dateien: string[]; zweit: string }) {
  delete z.plan_freigabe;
  if (z.plan?.hash === p.hash) {
    // Unveränderter Plan: Version bleibt; während der Planung gegebene Freigaben (an n+1 gebunden) gelten für ihn.
    const n = z.plan.n;
    z.plan = { ...z.plan, dateien: p.dateien, zweit: p.zweit };
    z.freigaben = z.freigaben.map((f) => (f.plan === n + 1 ? { ...f, plan: n } : f));
    return;
  }
  const n = (z.plan?.n ?? 0) + 1;
  z.plan = { n, ...p };
  z.freigaben = z.freigaben.filter((f) => f.plan === 'vorab' || f.plan >= n);
}

// Version, an die eine jetzt gegebene Freigabe gebunden wird: während der Planung der kommende Plan, sonst der aktuelle.
export const bindung = (z: Zustand) => (['neu', 'plan'].includes(arbeitsPhase(z)) ? (z.plan?.n ?? 0) + 1 : z.plan?.n ?? 0);

export function liesZustand(datei: string): Zustand | undefined {
  if (!existsSync(datei)) return undefined;
  let z: Zustand;
  try { z = JSON.parse(readFileSync(datei, 'utf8')); } catch (err) { throw new ZustandFehler(`${datei}: kein gültiges JSON (${(err as Error).message})`); }
  if (z?.version !== VERSION) throw new ZustandFehler(`${datei}: Version ${JSON.stringify(z?.version)} unbekannt (erwartet ${VERSION})`);
  if (!PHASEN.includes(z.phase) || !Array.isArray(z.freigaben) || !Array.isArray(z.verlauf) || typeof z.laeufe !== 'number') throw new ZustandFehler(`${datei}: Datensatz unvollständig`);
  return z;
}

export function schreibeZustand(datei: string, z: Zustand) {
  writeFileSync(datei + '.tmp', JSON.stringify(z, null, 1) + '\n');
  renameSync(datei + '.tmp', datei);
}
