// Kapazitäts-Vorschlag (Bauplätze, RAM-Schwellen) aus Host und Speicherbedarf eines Builds.
// Alle Größen in dezimalen GB (Bytes / 1e9) wie src/lauf.ts. Der Vorschlag ist ein Startwert;
// Schutz zur Laufzeit bleibt die Prüfung von MemAvailable vor jedem Start (min_ram_gb, min_ram_bau_gb).
import { readFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';

const PLAN_PEAK_GB = 1.5; // typischer Spitzenbedarf einer Plan-Session ohne Build (Annahme, nicht gemessen)
const GRUNDLAST_MIN_GB = 4; // Grundlast mindestens (System, Desktop, dirigent selbst) …
const GRUNDLAST_ANTEIL = 0.2; // … sonst 20 % des Host-RAM …
const GRUNDLAST_MAX_ANTEIL = 0.5; // … aber nie mehr als die Hälfte, damit kleine Hosts nicht ausgeschlossen sind
const MIN_NUTZBAR_GB = 1; // darunter gibt es keinen sinnvollen Vorschlag
const PLAN_PLAETZE = 2; // Plätze für Plan-/Review-Sessions neben den Bauplätzen; ihr RAM wird vor den Bauplätzen reserviert
const KERNE_JE_BAU = 2; // Faustregel CPU (Annahme, nicht gemessen)
const PUFFER_WEITERER_BAU_GB = 1; // Zuschlag für jeden weiteren Bau, weil der laufende noch wächst
const ABSTAND_LEERLAUF_GB = 1; // Startschwellen bleiben so weit unter dem nutzbaren RAM

export type Kapazitaet = { max_parallel: number; max_bau: number; min_ram_gb: number; min_ram_bau_gb: number; ram_high_bau_gb: number };

const pruefe = (name: string, x: number | undefined, nullErlaubt = false) => {
  if (x === undefined) return;
  if (typeof x !== 'number' || !Number.isFinite(x) || (nullErlaubt ? x < 0 : x <= 0)) {
    throw new Error(`Kapazität: ${name} muss eine Zahl ${nullErlaubt ? '≥ 0' : '> 0'} sein, ist ${String(x)}`);
  }
};
// Echte Aufrundung auf ganze GB; nur Gleitkomma-Rauschen (8.0000000001) bleibt bei 8.
const aufGanzeGb = (x: number) => Math.max(1, Math.ceil(x - 1e-9));
const eineStelle = (x: number) => Math.round(x * 10) / 10;

export function schlageKapazitaetVor(o: { hostRamGb: number; kerne: number; bauPeakGb: number; planPeakGb?: number; grundlastGb?: number }): Kapazitaet & { begruendung: string[] } {
  pruefe('hostRamGb', o.hostRamGb);
  pruefe('kerne', o.kerne);
  pruefe('bauPeakGb', o.bauPeakGb);
  pruefe('planPeakGb', o.planPeakGb);
  pruefe('grundlastGb', o.grundlastGb, true);
  const kerne = Math.floor(o.kerne);
  if (kerne < 1) throw new Error(`Kapazität: kerne muss mindestens 1 sein, ist ${o.kerne}`);
  const planPeak = o.planPeakGb ?? PLAN_PEAK_GB;
  const grundlast = o.grundlastGb ?? Math.min(Math.max(GRUNDLAST_MIN_GB, GRUNDLAST_ANTEIL * o.hostRamGb), GRUNDLAST_MAX_ANTEIL * o.hostRamGb);
  const nutzbar = o.hostRamGb - grundlast;
  if (nutzbar < MIN_NUTZBAR_GB) throw new Error(`Kapazität: nur ${eineStelle(nutzbar)} GB nutzbar (Host ${eineStelle(o.hostRamGb)} GB − Grundlast ${eineStelle(grundlast)} GB), mindestens ${MIN_NUTZBAR_GB} GB nötig`);
  const b: string[] = [];
  b.push(`Nutzbar ${eineStelle(nutzbar)} GB = Host ${eineStelle(o.hostRamGb)} GB − Grundlast ${eineStelle(grundlast)} GB${o.grundlastGb === undefined ? ` (Standard: max(${GRUNDLAST_MIN_GB} GB, ${GRUNDLAST_ANTEIL * 100} % Host), höchstens ${GRUNDLAST_MAX_ANTEIL * 100} %)` : ''}.`);

  // Erst RAM für die Plan-Plätze zurücklegen, der Rest geht an Bauplätze.
  const nachRam = Math.max(1, Math.floor((nutzbar - PLAN_PLAETZE * planPeak) / o.bauPeakGb));
  const nachCpu = Math.max(1, Math.floor(kerne / KERNE_JE_BAU));
  const max_bau = Math.min(nachRam, nachCpu);
  b.push(`Bauplätze nach RAM: ${nachRam} ((nutzbar − ${PLAN_PLAETZE} Plan-Plätze je ${planPeak} GB) / Bau-Peak ${eineStelle(o.bauPeakGb)} GB, abgerundet, mind. 1).`);
  b.push(`Bauplätze nach CPU: ${nachCpu} (${kerne} Kerne / ${KERNE_JE_BAU} Kerne je Bau; Faustregel, nicht gemessen).`);
  b.push(`max_bau ${max_bau}: das Kleinere, begrenzt durch ${nachCpu < nachRam ? 'CPU' : nachRam < nachCpu ? 'RAM' : 'RAM und CPU gleich'}.`);

  const rest = Math.max(0, nutzbar - max_bau * o.bauPeakGb);
  const plan = Math.min(PLAN_PLAETZE, Math.floor(rest / planPeak));
  const max_parallel = Math.max(1, Math.min(max_bau + plan, kerne));
  b.push(`max_parallel ${max_parallel}: Bauplätze + ${plan} Plan-Plätze (höchstens ${PLAN_PLAETZE}, je ${planPeak} GB aus dem Rest ${eineStelle(rest)} GB), nie mehr als ${kerne} Kerne.`);

  const ram_high_bau_gb = aufGanzeGb(o.bauPeakGb);
  b.push(`ram_high_bau_gb ${ram_high_bau_gb}: Bau-Peak auf ganze GB aufgerundet (weiche Grenze je Bau).`);
  // Startschwellen sind freie RAM-Mengen vor einem Start, keine Reservierung: Platz für einen Bau bis zur weichen Grenze plus eine Plan-Session.
  const startRoh = ram_high_bau_gb + Math.ceil(planPeak);
  const weitererRoh = startRoh + PUFFER_WEITERER_BAU_GB;
  // Deckel: Schwellen liegen unter dem nutzbaren RAM, sonst startet nie etwas. nutzbar ≥ 1, also Deckel ≥ 0,5.
  const deckel = nutzbar >= 2 ? Math.floor(nutzbar) - ABSTAND_LEERLAUF_GB : eineStelle(nutzbar / 2);
  const min_ram_gb = Math.min(startRoh, deckel);
  const min_ram_bau_gb = Math.min(weitererRoh, deckel);
  b.push(`min_ram_gb ${min_ram_gb}: ram_high_bau_gb + Plan-Peak aufgerundet (${startRoh})${min_ram_gb < startRoh ? `, gedeckelt auf ${deckel} GB, damit der Host nicht dauerhaft blockiert` : ''}.`);
  b.push(`min_ram_bau_gb ${min_ram_bau_gb}: min_ram_gb + ${PUFFER_WEITERER_BAU_GB} GB Puffer, weil der laufende Bau noch wächst (${weitererRoh})${min_ram_bau_gb < weitererRoh ? `, gedeckelt auf ${deckel} GB` : ''}.`);
  b.push('min_frei_gb wird nicht berechnet (Plattenplatz, bleibt beim bestehenden Wert).');
  return { max_parallel, max_bau, min_ram_gb, min_ram_bau_gb, ram_high_bau_gb, begruendung: b };
}

// p90 der Bau-Spitzen aus verbrauch.jsonl (Nearest-Rank: aufsteigend sortiert, Wert an Rang ceil(0,9·n)).
// Nur phase "bau" mit Zahl > 0 in ram_peak_gb; null, fehlend und kaputte Zeilen zählen nicht (nie als 0).
// Unter 3 Werten kein Ergebnis: ein einzelner Lauf ist kein p90.
export function bauPeakAusHistorie(zeilen: string[]): { p90Gb: number; anzahl: number } | null {
  const werte: number[] = [];
  for (const z of zeilen) {
    let j: unknown;
    try { j = JSON.parse(z); } catch { continue; }
    if (!j || typeof j !== 'object') continue;
    const { phase, ram_peak_gb: r } = j as { phase?: unknown; ram_peak_gb?: unknown };
    if (phase === 'bau' && typeof r === 'number' && Number.isFinite(r) && r > 0) werte.push(r);
  }
  if (werte.length < 3) return null;
  werte.sort((a, b) => a - b);
  return { p90Gb: werte[Math.ceil(0.9 * werte.length) - 1], anzahl: werte.length };
}

// Host aus /proc/meminfo (kB × 1024 / 1e9) und os.availableParallelism(); Inhalt injizierbar für Tests.
export function liesHost(meminfo?: string, kerne = availableParallelism()) {
  const text = meminfo ?? readFileSync('/proc/meminfo', 'utf8');
  const kb = (name: string) => {
    const m = new RegExp(`^${name}:\\s+(\\d+)`, 'm').exec(text);
    if (!m) throw new Error(`/proc/meminfo: ${name} fehlt`);
    return Number(m[1]) * 1024 / 1e9;
  };
  return { hostRamGb: kb('MemTotal'), kerne, verfuegbarGb: kb('MemAvailable') };
}
