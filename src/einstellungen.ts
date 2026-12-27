// Sicheres Lesen und verlustfreies Schreiben der Rollen- und Kapazitäts-Einstellungen im TOML-Kopf von WORKFLOW.md.
import { createHash, randomBytes } from 'node:crypto';
import { chmodSync, lstatSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { setImmediate as durchlass } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { parse } from 'smol-toml';
import {
  anbieterName,
  AGENT_BEREICH,
  basisZweig,
  EFFORT_JE_ANBIETER,
  GESPERRTE_API_KEY_ENVS,
  pruefeWorkflowText,
  rollenApiKeyEnvs,
  rollenVon,
  STAGING,
  type Anbieter,
  type EffortStufe,
  type PlanerAnbieter,
} from './config.ts';
import { bauPeakAusHistorie, liesHost, schlageKapazitaetVor } from './kapazitaet.ts';
import { nachMergeAus, nachMergeVon } from './staging.ts';
import { befehl } from './prozess.ts';
import { bereichVon, ladeZonen, pruefeBereiche, STUFE, type Bereiche } from './stoppzonen.ts';

export class EinstellungenFehler extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.status = status;
  }
}

export type RolleEingabe = {
  anbieter: Anbieter;
  modell?: string;
  effort?: EffortStufe | null;
  url?: string;
  api_key_env?: string;
};

export type RollenEingabe = {
  planer: {
    anbieter: PlanerAnbieter;
    modell?: string;
    effort?: EffortStufe | null;
    url?: string;
    api_key_env?: string;
  };
  bauer: {
    modell: string;
    effort?: EffortStufe | null;
  };
  pruefer: RolleEingabe | null;
  zweitmeinung: {
    name: Anbieter;
    modell?: string;
    effort?: EffortStufe | null;
    url?: string;
    api_key_env?: string;
  }[];
};

const LOKAL_KEY_MUSTER = /^(?:DIRIGENT_LOKAL_|OLLAMA_|LLM_)[A-Z0-9_]+$/;
const ENV_NAME_MUSTER = /^[A-Z_][A-Z0-9_]*$/;

const sha256 = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

const bereinigeText = (v: unknown, feld: string): string => {
  if (typeof v !== 'string') throw new EinstellungenFehler(`${feld} muss Text sein`, 400);
  if (/[\x00-\x1f\x7f]/.test(v)) throw new EinstellungenFehler(`${feld} enthält unzulässige Steuerzeichen`, 400);
  return v.trim();
};

const optText = (v: unknown, feld: string): string | undefined => {
  if (v === undefined || v === null) return undefined;
  const s = bereinigeText(v, feld);
  return s || undefined;
};

const tomlString = (s: string) => `"${s.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;

function pruefeApiKeyName(name: string | undefined, feld: string, bestand: Set<string>) {
  if (!name) return;
  if (!ENV_NAME_MUSTER.test(name)) {
    throw new EinstellungenFehler(`${feld}.api_key_env ist kein gültiger Variablenname`, 400);
  }
  if (GESPERRTE_API_KEY_ENVS.has(name)) {
    throw new EinstellungenFehler(`${feld}.api_key_env darf keinen geschützten System-Schlüssel (${name}) nutzen`, 403);
  }
  if (!bestand.has(name) && !LOKAL_KEY_MUSTER.test(name)) {
    throw new EinstellungenFehler(`${feld}.api_key_env muss mit DIRIGENT_LOKAL_, OLLAMA_ oder LLM_ beginnen (oder bereits in WORKFLOW.md stehen)`, 403);
  }
}

function normiereEingabe(roh: unknown, bestand: Set<string>): RollenEingabe {
  if (!roh || typeof roh !== 'object' || Array.isArray(roh)) {
    throw new EinstellungenFehler('Erwartet JSON-Objekt für rollen', 400);
  }
  const r = roh as Record<string, unknown>;

  const p = r.planer as Record<string, unknown> | undefined;
  if (!p || typeof p !== 'object' || Array.isArray(p)) throw new EinstellungenFehler('planer fehlt', 400);
  const pAnbieter = bereinigeText(p.anbieter, 'planer.anbieter') as PlanerAnbieter;
  if (!['claude', 'codex', 'lokal'].includes(pAnbieter)) throw new EinstellungenFehler('planer.anbieter ungültig', 400);
  const pModell = optText(p.modell, 'planer.modell');
  const pEffort = optText(p.effort, 'planer.effort') as EffortStufe | undefined;
  const pUrl = optText(p.url, 'planer.url');
  const pKey = optText(p.api_key_env, 'planer.api_key_env');
  pruefeApiKeyName(pKey, 'planer', bestand);

  const b = r.bauer as Record<string, unknown> | undefined;
  if (!b || typeof b !== 'object' || Array.isArray(b)) throw new EinstellungenFehler('bauer fehlt', 400);
  if ('anbieter' in b && b.anbieter !== undefined && b.anbieter !== 'claude') {
    throw new EinstellungenFehler('bauer unterstützt in v0.3 nur anbieter = "claude"', 400);
  }
  const bModell = bereinigeText(b.modell, 'bauer.modell');
  if (!bModell) throw new EinstellungenFehler('bauer.modell darf nicht leer sein', 400);
  const bEffort = optText(b.effort, 'bauer.effort') as EffortStufe | undefined;

  let pruefer: RolleEingabe | null = null;
  if (r.pruefer !== undefined && r.pruefer !== null) {
    const pr = r.pruefer as Record<string, unknown>;
    if (typeof pr !== 'object' || Array.isArray(pr)) throw new EinstellungenFehler('pruefer ungültig', 400);
    const prAnbieter = anbieterName(bereinigeText(pr.anbieter, 'pruefer.anbieter')) as Anbieter;
    if (!['claude', 'codex', 'agy', 'lokal'].includes(prAnbieter)) throw new EinstellungenFehler('pruefer.anbieter ungültig', 400);
    const prModell = optText(pr.modell, 'pruefer.modell');
    const prEffort = optText(pr.effort, 'pruefer.effort') as EffortStufe | undefined;
    const prUrl = optText(pr.url, 'pruefer.url');
    const prKey = optText(pr.api_key_env, 'pruefer.api_key_env');
    pruefeApiKeyName(prKey, 'pruefer', bestand);
    pruefer = {
      anbieter: prAnbieter,
      ...(prModell ? { modell: prModell } : {}),
      ...(prEffort ? { effort: prEffort } : {}),
      ...(prUrl ? { url: prUrl } : {}),
      ...(prKey ? { api_key_env: prKey } : {}),
    };
  }

  if (!Array.isArray(r.zweitmeinung)) throw new EinstellungenFehler('zweitmeinung muss eine Liste sein', 400);
  const zweitmeinung = r.zweitmeinung.map((item, idx) => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new EinstellungenFehler(`zweitmeinung[${idx}] ungültig`, 400);
    const z = item as Record<string, unknown>;
    const name = anbieterName(bereinigeText(z.name, `zweitmeinung[${idx}].name`)) as Anbieter;
    if (!['claude', 'codex', 'agy', 'lokal'].includes(name)) throw new EinstellungenFehler(`zweitmeinung[${idx}].name ungültig`, 400);
    const modell = optText(z.modell, `zweitmeinung[${idx}].modell`);
    const effort = optText(z.effort, `zweitmeinung[${idx}].effort`) as EffortStufe | undefined;
    const url = optText(z.url, `zweitmeinung[${idx}].url`);
    const apiKeyEnv = optText(z.api_key_env, `zweitmeinung[${idx}].api_key_env`);
    pruefeApiKeyName(apiKeyEnv, `zweitmeinung[${idx}]`, bestand);
    return {
      name,
      ...(modell ? { modell } : {}),
      ...(effort ? { effort } : {}),
      ...(url ? { url } : {}),
      ...(apiKeyEnv ? { api_key_env: apiKeyEnv } : {}),
    };
  });

  return {
    planer: {
      anbieter: pAnbieter,
      ...(pModell ? { modell: pModell } : {}),
      ...(pEffort ? { effort: pEffort } : {}),
      ...(pUrl ? { url: pUrl } : {}),
      ...(pKey ? { api_key_env: pKey } : {}),
    },
    bauer: { modell: bModell, ...(bEffort ? { effort: bEffort } : {}) },
    pruefer,
    zweitmeinung,
  };
}

function kommentarFrei(zeile: string): string {
  let quote: '"' | "'" | null = null;
  let esc = false;
  for (let i = 0; i < zeile.length; i++) {
    const c = zeile[i];
    if (esc) { esc = false; continue; }
    if (quote === '"' && c === '\\') { esc = true; continue; }
    if (quote) { if (c === quote) quote = null; continue; }
    if (c === '"' || c === "'") { quote = c; continue; }
    if (c === '#') return zeile.slice(0, i);
  }
  return zeile;
}

type Sektion = { name: string; start: number; ende: number };

function scanneSektionen(zeilen: string[]): Sektion[] {
  const sektionen: Sektion[] = [];
  let inTriple: '"""' | "'''" | null = null;
  for (let i = 0; i < zeilen.length; i++) {
    const z = zeilen[i];
    if (inTriple) {
      if (z.includes(inTriple)) inTriple = null;
      continue;
    }
    const ohneKomm = kommentarFrei(z);
    // Erkenne mehrzeilige String-Starts (""" oder ''') auf der Zeile
    for (const tri of ['"""', "'''"] as const) {
      let idx = 0;
      let count = 0;
      while ((idx = ohneKomm.indexOf(tri, idx)) >= 0) { count++; idx += 3; }
      if (count % 2 === 1) { inTriple = tri; break; }
    }
    if (inTriple) continue;
    const tr = ohneKomm.trim();
    if (/^\[\[/.test(tr)) {
      const m = /^\[\[([^\]]+)\]\]$/.exec(tr);
      if (m) {
        if (sektionen.length) sektionen.at(-1)!.ende = i;
        sektionen.push({ name: `[[${m[1].trim()}]]`, start: i, ende: zeilen.length });
      }
      continue;
    }
    const m = /^\[([^\]]+)\]$/.exec(tr);
    if (m) {
      if (sektionen.length) sektionen.at(-1)!.ende = i;
      sektionen.push({ name: m[1].trim(), start: i, ende: zeilen.length });
    }
  }
  return sektionen;
}

function zaehleKlammern(text: string, state: { quote: '"' | "'" | null; esc: boolean; tiefe: number }) {
  for (let i = 0; i < text.length; i++) {
    const c = text[i];
    if (state.esc) { state.esc = false; continue; }
    if (state.quote === '"' && c === '\\') { state.esc = true; continue; }
    if (state.quote) { if (c === state.quote) state.quote = null; continue; }
    if (c === '"' || c === "'") { state.quote = c; continue; }
    if (c === '#') break;
    if (c === '[') state.tiefe++;
    else if (c === ']') state.tiefe--;
  }
}

function ersetzeSchluessel(zeilen: string[], von: number, bis: number, schluessel: string, ersatz: string | null): boolean {
  const re = new RegExp(`^\\s*${schluessel}\\s*=(.*)$`);
  for (let i = von; i < bis; i++) {
    const roh = zeilen[i];
    if (roh.trimStart().startsWith('#')) continue;
    const m = re.exec(roh);
    if (!m) continue;
    const state = { quote: null as '"' | "'" | null, esc: false, tiefe: 0 };
    zaehleKlammern(m[1], state);
    let ende = i;
    while (state.tiefe > 0 && ende + 1 < bis) {
      ende++;
      zaehleKlammern(zeilen[ende], state);
    }
    if (state.tiefe > 0) {
      throw new EinstellungenFehler(`Mehrzeiliger Wert für ${schluessel} in WORKFLOW.md nicht geschlossen`, 400);
    }
    if (ersatz === null) {
      zeilen.splice(i, ende - i + 1);
    } else {
      const freiEnde = kommentarFrei(zeilen[ende]);
      const kommRest = zeilen[ende].slice(freiEnde.length);
      const spaceDavor = kommRest ? (/[ \t]*$/.exec(freiEnde)?.[0] ?? '') : '';
      zeilen.splice(i, ende - i + 1, `${ersatz}${spaceDavor}${kommRest}`);
    }
    return true;
  }
  return false;
}

// Für `dirigent init`: ersetzt den Wert eines VORHANDENEN Schlüssels im Wurzelbereich (sektion null) oder in [sektion].
// Inline-Kommentar und auskommentierte Zeilen bleiben; Texte werden als TOML-String serialisiert (Steuerzeichen prüft der Aufrufer).
// einfuegenNach: fehlt der Schlüssel (in der Vorlage nur auskommentiert), neue Zeile direkt nach der einzeiligen Zeile dieses Schlüssels.
export function setzeKopfWert(kopf: string, sektion: string | null, schluessel: string, wert: string | number | string[], einfuegenNach?: string): string {
  const zeilen = kopf.split('\n');
  const seks = scanneSektionen(zeilen);
  const sek = sektion === null ? { start: -1, ende: seks[0]?.start ?? zeilen.length } : seks.find((s) => s.name === sektion);
  if (!sek) throw new Error(`Vorlage: Sektion [${sektion}] fehlt`);
  const toml = typeof wert === 'number' ? String(wert) : Array.isArray(wert) ? `[${wert.map(tomlString).join(', ')}]` : tomlString(wert);
  if (!ersetzeSchluessel(zeilen, sek.start + 1, sek.ende, schluessel, `${schluessel} = ${toml}`)) {
    const i = einfuegenNach === undefined ? -1 : zeilen.findIndex((z, n) => n > sek.start && n < sek.ende && new RegExp(`^\\s*${einfuegenNach}\\s*=`).test(z));
    if (i < 0) throw new Error(`Vorlage: ${sektion ? `${sektion}.` : ''}${schluessel} fehlt`);
    zeilen.splice(i + 1, 0, `${schluessel} = ${toml}`);
  }
  return zeilen.join('\n');
}

export function serialisiereInline(obj: Record<string, string | undefined>): string {
  const paare = Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => `${k} = ${tomlString(v!)}`);
  return `{ ${paare.join(', ')} }`;
}

function patcheSektion(zeilen: string[], sekName: string, paare: [string, string | undefined][]) {
  const sek = scanneSektionen(zeilen).find((s) => s.name === sekName);
  if (!sek) {
    if (zeilen.length && zeilen.at(-1) !== '') zeilen.push('');
    zeilen.push(`[${sekName}]`);
    for (const [k, v] of paare) {
      if (v !== undefined) zeilen.push(`${k} = ${tomlString(v)}`);
    }
    return;
  }
  const fehlend: string[] = [];
  for (const [k, v] of paare) {
    const cur = scanneSektionen(zeilen).find((s) => s.name === sekName)!;
    const ersatz = v !== undefined ? `${k} = ${tomlString(v)}` : null;
    if (!ersetzeSchluessel(zeilen, cur.start + 1, cur.ende, k, ersatz) && v !== undefined) {
      fehlend.push(`${k} = ${tomlString(v)}`);
    }
  }
  if (fehlend.length) {
    const cur = scanneSektionen(zeilen).find((s) => s.name === sekName)!;
    let pos = cur.ende;
    while (pos > cur.start + 1 && zeilen[pos - 1].trim() === '') pos--;
    zeilen.splice(pos, 0, ...fehlend);
  }
}

function restKopfOhneRollen(kopfToml: string): Record<string, unknown> {
  const parsed = parse(kopfToml) as Record<string, unknown>;
  delete parsed.modell;
  delete parsed.modell_bau;
  delete parsed.effort;
  delete parsed.effort_bau;
  delete parsed.rollen;
  if (parsed.zweitmeinung && typeof parsed.zweitmeinung === 'object' && !Array.isArray(parsed.zweitmeinung)) {
    const zm = { ...(parsed.zweitmeinung as Record<string, unknown>) };
    delete zm.pruefer;
    parsed.zweitmeinung = zm;
  }
  return parsed;
}

export function aktualisiereWorkflowText(altInhalt: string, eingabeRoh: unknown, bestand: Set<string>): string {
  const fm = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(altInhalt);
  if (!fm) throw new EinstellungenFehler('WORKFLOW.md: Kopf zwischen zwei Zeilen „---“ fehlt', 400);
  const altKopf = fm[1];
  const altRumpf = fm[2];

  const eingabe = normiereEingabe(eingabeRoh, bestand);
  const zeilen = altKopf.split('\n');
  const sektionen = scanneSektionen(zeilen);

  if (sektionen.some((s) => s.name === '[[zweitmeinung.pruefer]]')) {
    throw new EinstellungenFehler('Array-of-Tables [[zweitmeinung.pruefer]] wird vom Editor nicht unterstützt', 400);
  }
  if (sektionen.some((s) => /^["']rollen/i.test(s.name))) {
    throw new EinstellungenFehler('Quotierte [rollen]-Sektionen werden vom Editor nicht unterstützt', 400);
  }
  if (sektionen.some((s) => s.name === 'rollen')) {
    throw new EinstellungenFehler('Inline-Sektion [rollen] wird vom Editor nicht unterstützt; nutze [rollen.planer]/[rollen.bauer]', 400);
  }
  const zmSeks = sektionen.filter((s) => s.name === 'zweitmeinung');
  if (zmSeks.length !== 1) {
    throw new EinstellungenFehler('Genau eine [zweitmeinung]-Sektion erforderlich', 400);
  }

  // 1. [zweitmeinung].pruefer aktualisieren (Inline-Kommentar außerhalb der Liste bleibt erhalten)
  const zm = zmSeks[0];
  const zmItems = eingabe.zweitmeinung.map((p) => serialisiereInline({
    name: p.name,
    modell: p.modell,
    effort: p.effort ?? undefined,
    url: p.url,
    api_key_env: p.api_key_env,
  }));
  const prueferZeile = `pruefer = [${zmItems.join(', ')}]`;
  if (!ersetzeSchluessel(zeilen, zm.start + 1, zm.ende, 'pruefer', prueferZeile)) {
    zeilen.splice(zm.start + 1, 0, prueferZeile);
  }

  // 2. Top-Level Fallbacks synchron halten (gesetzte UND gelöschte Werte), inkl. Inline-Kommentaren
  const rootBis = () => scanneSektionen(zeilen)[0]?.start ?? zeilen.length;
  ersetzeSchluessel(zeilen, 0, rootBis(), 'modell_bau', `modell_bau = ${tomlString(eingabe.bauer.modell)}`);
  ersetzeSchluessel(
    zeilen,
    0,
    rootBis(),
    'effort_bau',
    eingabe.bauer.effort ? `effort_bau = ${tomlString(eingabe.bauer.effort)}` : null,
  );
  if (eingabe.planer.anbieter === 'claude') {
    if (eingabe.planer.modell) {
      ersetzeSchluessel(zeilen, 0, rootBis(), 'modell', `modell = ${tomlString(eingabe.planer.modell)}`);
    }
    ersetzeSchluessel(
      zeilen,
      0,
      rootBis(),
      'effort',
      eingabe.planer.effort ? `effort = ${tomlString(eingabe.planer.effort)}` : null,
    );
  }

  // 3. [rollen.*] gezielt in-place patchen (erhält Kommentare und Reihenfolge) bzw. ergänzen/entfernen
  patcheSektion(zeilen, 'rollen.planer', [
    ['anbieter', eingabe.planer.anbieter],
    ['modell', eingabe.planer.modell],
    ['effort', eingabe.planer.effort ?? undefined],
    ['url', eingabe.planer.url],
    ['api_key_env', eingabe.planer.api_key_env],
  ]);
  patcheSektion(zeilen, 'rollen.bauer', [
    ['modell', eingabe.bauer.modell],
    ['effort', eingabe.bauer.effort ?? undefined],
  ]);
  if (eingabe.pruefer) {
    patcheSektion(zeilen, 'rollen.pruefer', [
      ['anbieter', eingabe.pruefer.anbieter],
      ['modell', eingabe.pruefer.modell],
      ['effort', eingabe.pruefer.effort ?? undefined],
      ['url', eingabe.pruefer.url],
      ['api_key_env', eingabe.pruefer.api_key_env],
    ]);
  } else {
    const prSek = scanneSektionen(zeilen).find((s) => s.name === 'rollen.pruefer');
    if (prSek) {
      zeilen.splice(prSek.start, prSek.ende - prSek.start);
      while (zeilen.length && zeilen.at(-1) === '') zeilen.pop();
    }
  }

  const neuKopf = zeilen.join('\n');
  const neuInhalt = `---\n${neuKopf}\n---\n${altRumpf}`;

  // Sicherheits- und Invariantenprüfung
  const neuFm = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(neuInhalt);
  if (!neuFm || neuFm[2] !== altRumpf) {
    throw new EinstellungenFehler('Prompt-Rumpf wurde unerwartet verändert', 400);
  }
  try {
    pruefeWorkflowText(neuInhalt);
  } catch (err) {
    throw new EinstellungenFehler((err as Error).message, 400);
  }
  if (!isDeepStrictEqual(restKopfOhneRollen(altKopf), restKopfOhneRollen(neuKopf))) {
    throw new EinstellungenFehler('Unerwartete Änderung außerhalb der Rollen-Konfiguration abgelehnt', 400);
  }
  return neuInhalt;
}

// Kapazität: genau diese sechs Schlüssel im Wurzelbereich des Kopfs, sonst nichts.
type HostInfo = { ram_gb: number; kerne: number };
const hostStandard = (): HostInfo => {
  const h = liesHost();
  return { ram_gb: h.hostRamGb, kerne: h.kerne };
};
const eineStelle = (x: number) => Math.round(x * 10) / 10;
export const KAPAZITAET_SCHLUESSEL = ['max_parallel', 'max_bau', 'min_ram_gb', 'min_ram_bau_gb', 'ram_high_bau_gb', 'min_frei_gb'] as const;
type KapazitaetSchluessel = (typeof KAPAZITAET_SCHLUESSEL)[number];
export type KapazitaetEingabe = Partial<Record<KapazitaetSchluessel, number>>;
const GANZZAHLIG = new Set<string>(['max_parallel', 'max_bau']);

function normiereKapazitaet(roh: unknown): KapazitaetEingabe {
  if (!roh || typeof roh !== 'object' || Array.isArray(roh)) throw new EinstellungenFehler('Erwartet JSON-Objekt für kapazitaet', 400);
  const aus: KapazitaetEingabe = {};
  for (const [k, v] of Object.entries(roh)) {
    if (!(KAPAZITAET_SCHLUESSEL as readonly string[]).includes(k)) throw new EinstellungenFehler(`kapazitaet.${k.slice(0, 40)} ist unbekannt`, 400);
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new EinstellungenFehler(`kapazitaet.${k} muss eine Zahl größer als 0 sein`, 400);
    if (GANZZAHLIG.has(k) && !Number.isSafeInteger(v)) throw new EinstellungenFehler(`kapazitaet.${k} muss ganzzahlig sein`, 400);
    aus[k as KapazitaetSchluessel] = v;
  }
  if (!Object.keys(aus).length) throw new EinstellungenFehler('kapazitaet enthält keinen Wert', 400);
  return aus;
}

function kopfOhneKapazitaet(kopfToml: string): Record<string, unknown> {
  const parsed = parse(kopfToml) as Record<string, unknown>;
  for (const k of KAPAZITAET_SCHLUESSEL) delete parsed[k];
  return parsed;
}

// Ersetzt nur die übergebenen Kapazitäts-Schlüssel im Wurzelbereich (Inline-Kommentare bleiben); fehlende werden
// hinter dem letzten Wurzel-Wert vor der ersten Sektion ergänzt. Unabhängig von der Rollen-Form der Datei.
export function aktualisiereKapazitaetText(altInhalt: string, eingabeRoh: unknown, hostRamGb?: number): string {
  const fm = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(altInhalt);
  if (!fm) throw new EinstellungenFehler('WORKFLOW.md: Kopf zwischen zwei Zeilen „---“ fehlt', 400);
  const [, altKopf, altRumpf] = fm;
  const eingabe = normiereKapazitaet(eingabeRoh);
  // Eine RAM-Schwelle über dem Host-RAM hieße: nichts startet je bzw. die weiche Grenze greift nie. Nur prüfbar, wenn der Host lesbar ist.
  if (hostRamGb !== undefined) {
    for (const k of ['min_ram_gb', 'min_ram_bau_gb', 'ram_high_bau_gb'] as const) {
      if (eingabe[k] !== undefined && eingabe[k] > hostRamGb) throw new EinstellungenFehler(`kapazitaet.${k} (${eingabe[k]} GB) ist größer als der RAM des Rechners (${eineStelle(hostRamGb)} GB)`, 400);
    }
  }
  const zeilen = altKopf.split('\n');
  const rootBis = () => scanneSektionen(zeilen)[0]?.start ?? zeilen.length;

  const fehlend: string[] = [];
  for (const k of KAPAZITAET_SCHLUESSEL) {
    const v = eingabe[k];
    if (v === undefined) continue;
    if (!ersetzeSchluessel(zeilen, 0, rootBis(), k, `${k} = ${String(v)}`)) fehlend.push(`${k} = ${String(v)}`);
  }
  if (fehlend.length) {
    // Kommentare und Leerzeilen direkt über der ersten Sektion gehören zu ihr; davor einfügen.
    let pos = rootBis();
    while (pos > 0 && (zeilen[pos - 1].trim() === '' || zeilen[pos - 1].trimStart().startsWith('#'))) pos--;
    zeilen.splice(pos, 0, ...fehlend);
  }
  const neuKopf = zeilen.join('\n');
  const neuInhalt = `---\n${neuKopf}\n---\n${altRumpf}`;

  // Invariante dieser Operation: Rumpf bytegleich, Kopf bis auf die sechs Schlüssel deep-equal, gesetzte Werte wie übergeben.
  const neuFm = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(neuInhalt);
  if (!neuFm || neuFm[1] !== neuKopf || neuFm[2] !== altRumpf) throw new EinstellungenFehler('Prompt-Rumpf wurde unerwartet verändert', 400);
  let e;
  try {
    ({ e } = pruefeWorkflowText(neuInhalt));
  } catch (err) {
    throw new EinstellungenFehler((err as Error).message, 400);
  }
  if (!isDeepStrictEqual(kopfOhneKapazitaet(altKopf), kopfOhneKapazitaet(neuKopf))) {
    throw new EinstellungenFehler('Unerwartete Änderung außerhalb der Kapazitäts-Einstellungen abgelehnt', 400);
  }
  const alt = parse(altKopf) as Record<string, unknown>;
  const neu = e as unknown as Record<string, unknown>;
  for (const k of KAPAZITAET_SCHLUESSEL) {
    if (neu[k] !== (eingabe[k] ?? alt[k])) throw new EinstellungenFehler(`Kapazität: ${k} wurde nicht wie erwartet geschrieben`, 400);
  }
  if ((e.max_bau ?? 1) > e.max_parallel) throw new EinstellungenFehler('max_bau darf nicht größer als max_parallel sein', 400);
  return neuInhalt;
}

// merge: nur dieser Schlüssel im Wurzelbereich (Inline-Kommentar bleibt); neu hinter basis_zweig, sonst vor der ersten Sektion.
// "github", "dirigent" oder "selbst"; "github" schreibt die Zeile ausdrücklich (gleich wie fehlend).
export function aktualisiereMergeText(altInhalt: string, wert: unknown): string {
  const fm = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(altInhalt);
  if (!fm) throw new EinstellungenFehler('WORKFLOW.md: Kopf zwischen zwei Zeilen „---“ fehlt', 400);
  if (wert !== 'github' && wert !== 'dirigent' && wert !== 'selbst') throw new EinstellungenFehler('merge muss "github", "dirigent" oder "selbst" sein', 400);
  const [, altKopf, altRumpf] = fm;
  const zeilen = altKopf.split('\n');
  const rootBis = scanneSektionen(zeilen)[0]?.start ?? zeilen.length;
  const zeile = `merge = ${tomlString(wert)}`;
  if (!ersetzeSchluessel(zeilen, 0, rootBis, 'merge', zeile)) {
    let pos = zeilen.findIndex((z, i) => i < rootBis && /^\s*basis_zweig\s*=/.test(z)) + 1;
    if (!pos) {
      pos = rootBis;
      while (pos > 0 && (zeilen[pos - 1].trim() === '' || zeilen[pos - 1].trimStart().startsWith('#'))) pos--;
    }
    zeilen.splice(pos, 0, zeile);
  }
  const neuKopf = zeilen.join('\n');
  const neuInhalt = `---\n${neuKopf}\n---\n${altRumpf}`;
  let e;
  try {
    ({ e } = pruefeWorkflowText(neuInhalt));
  } catch (err) {
    throw new EinstellungenFehler((err as Error).message, 400);
  }
  const ohne = (k: string) => { const p = parse(k) as Record<string, unknown>; delete p.merge; return p; };
  if (e.merge !== wert || !isDeepStrictEqual(ohne(altKopf), ohne(neuKopf))) throw new EinstellungenFehler('Unerwartete Änderung außerhalb von merge abgelehnt', 400);
  return neuInhalt;
}

// nach_merge (fertig, workflow:<datei>, umgebung:<name>): nur aktiv, workflow und umgebung in [staging]; Kommentare bleiben. Stehen dort die vier
// Namen der alten Bauform (auch bei aktiv = false), wird nichts geändert: das ist eine eigene Einstellung des Betreibers.
export function aktualisiereNachMergeText(altInhalt: string, wert: unknown): string {
  const fm = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(altInhalt);
  if (!fm) throw new EinstellungenFehler('WORKFLOW.md: Kopf zwischen zwei Zeilen „---“ fehlt', 400);
  const ziel = nachMergeAus(wert);
  if (ziel === undefined) throw new EinstellungenFehler('nach_merge muss "fertig", "workflow:<datei>.yml" oder "umgebung:<name>" sein', 400);
  const [, altKopf, altRumpf] = fm;
  const alt = parse(altKopf) as Record<string, unknown>;
  const staging = (alt.staging ?? {}) as Record<string, unknown>;
  if (STAGING.some((k) => k in staging)) throw new EinstellungenFehler('[staging] nutzt die eigene Bauform mit build_workflow und hand_workflow; nur in WORKFLOW.md ändern', 400);
  const zeilen = altKopf.split('\n');
  const sektion = () => scanneSektionen(zeilen).filter((s) => s.name === 'staging');
  if (sektion().length !== 1) throw new EinstellungenFehler('Genau eine [staging]-Sektion erforderlich', 400);
  const setze = (k: string, zeile: string | null) => { const [s] = sektion(); return ersetzeSchluessel(zeilen, s.start + 1, s.ende, k, zeile); };
  if (!setze('aktiv', `aktiv = ${ziel !== null}`)) throw new EinstellungenFehler('staging.aktiv fehlt', 400);
  for (const k of ['workflow', 'umgebung'] as const) {
    const v = ziel && k in ziel ? (ziel as Record<string, string>)[k] : undefined;
    if (!setze(k, v === undefined ? null : `${k} = ${tomlString(v)}`) && v !== undefined) {
      const [s] = sektion();
      zeilen.splice(zeilen.findIndex((z, i) => i > s.start && /^\s*aktiv\s*=/.test(z)) + 1, 0, `${k} = ${tomlString(v)}`);
    }
  }
  const neuKopf = zeilen.join('\n');
  const neuInhalt = `---\n${neuKopf}\n---\n${altRumpf}`;
  try {
    pruefeWorkflowText(neuInhalt);
  } catch (err) {
    throw new EinstellungenFehler((err as Error).message, 400);
  }
  const { workflow: _w, umgebung: _u, ...rest } = staging;
  const schlicht = (x: unknown) => JSON.parse(JSON.stringify(x)); // smol-toml liefert Objekte ohne Prototyp
  if (!isDeepStrictEqual(schlicht(parse(neuKopf)), schlicht({ ...alt, staging: { ...rest, aktiv: ziel !== null, ...ziel } }))) throw new EinstellungenFehler('Unerwartete Änderung außerhalb von [staging] abgelehnt', 400);
  return neuInhalt;
}

// stoppzonen: die ganze Tabelle [stoppzonen]. Unveränderte Einträge bleiben Zeichen für Zeichen, Kommentare auch; eine leere Tabelle lässt die
// Überschrift stehen (gilt wie keine). Neu kommt die Sektion ans Ende des Kopfs.
export function aktualisiereStoppzonenText(altInhalt: string, wert: unknown): string {
  const fm = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(altInhalt);
  if (!fm) throw new EinstellungenFehler('WORKFLOW.md: Kopf zwischen zwei Zeilen „---“ fehlt', 400);
  const [, altKopf, altRumpf] = fm;
  let neu: Bereiche;
  try { neu = Object.assign(Object.create(null), pruefeBereiche(wert)); } catch (err) { throw new EinstellungenFehler(`Geschützte Bereiche: ${(err as Error).message}`, 400); }
  const { stoppzonen, ...rest } = parse(altKopf) as Record<string, unknown>;
  const alt = (stoppzonen ?? Object.create(null)) as Bereiche;
  const zeilen = altKopf.split('\n');
  const sektion = () => scanneSektionen(zeilen).find((s) => s.name === 'stoppzonen');
  if (!sektion() && Object.keys(neu).length) zeilen.push('', '[stoppzonen]');
  for (const k of new Set([...Object.keys(alt), ...Object.keys(neu)])) {
    if (isDeepStrictEqual(alt[k], neu[k])) continue;
    const s = sektion();
    if (!s) break; // Tabelle in anderer Schreibweise: die Prüfung unten lehnt ab
    const zeile = neu[k] ? `${k} = [${neu[k].map(tomlString).join(', ')}]` : null;
    // Der Name steht in TOML auch in Anführungszeichen; k besteht nur aus a-z, 0-9 und „-“.
    if (ersetzeSchluessel(zeilen, s.start + 1, s.ende, `["']?${k}["']?`, zeile) || !zeile) continue;
    let pos = s.ende;
    while (pos > s.start + 1 && (zeilen[pos - 1].trim() === '' || zeilen[pos - 1].trimStart().startsWith('#'))) pos--;
    zeilen.splice(pos, 0, zeile);
  }
  const neuKopf = zeilen.join('\n');
  const neuInhalt = `---\n${neuKopf}\n---\n${altRumpf}`;
  let danach: Record<string, unknown>;
  try {
    pruefeWorkflowText(neuInhalt); // lehnt auch ab: ohne session_benutzer, neben stoppzonen_datei
    danach = parse(neuKopf) as Record<string, unknown>;
  } catch (err) {
    throw new EinstellungenFehler((err as Error).message, 400);
  }
  const schlicht = (x: unknown) => JSON.parse(JSON.stringify(x)); // smol-toml liefert Objekte ohne Prototyp
  const { stoppzonen: istNeu, ...restNeu } = danach;
  if (!isDeepStrictEqual(schlicht([istNeu ?? {}, restNeu]), schlicht([neu, rest]))) throw new EinstellungenFehler('Unerwartete Änderung außerhalb von [stoppzonen] abgelehnt', 400);
  return neuInhalt;
}

// Vorschläge für die Status-Seite: Name (DE, EN) und Muster. Bewusst kurz; alles andere legt der Nutzer selbst an.
const VORSCHLAEGE: { de: string; en: string; muster: string[] }[] = [
  { de: 'datenbank', en: 'database', muster: ['**/migrations/**', '**/*.sql', '**/schema.prisma'] },
  { de: 'anmeldung', en: 'login', muster: ['**/auth/**', '**/login/**'] },
  { de: 'zahlung', en: 'payment', muster: ['**/payment/**', '**/payments/**', '**/billing/**', '**/stripe/**'] },
  { de: 'infrastruktur', en: 'infrastructure', muster: ['**/Dockerfile*', '**/docker-compose*', '**/*.tf', '**/nginx/**'] },
];
// Für GET /api/bereiche: Treffer auf origin/<basis_zweig>, verglichen wie beim Sperren (bereichVon). Dateinamen sind fremde Daten.
export async function liesBereiche(pfad: string) {
  const { e } = pruefeWorkflowText(readFileSync(pfad, 'utf8'));
  const dateien = (await befehl('git', ['ls-tree', '-r', '--name-only', '-z', `origin/${basisZweig(e)}`], e.repo, 15_000)).split('\0').filter(Boolean);
  // ponytail: Vergleich im Dienst selbst, nach je 5000 Dateien kommt anderes dran; ein Worker erst, wenn das je zu lange dauert.
  const treffer = async (muster: string[]) => {
    const t: string[] = [];
    for (let i = 0; i < dateien.length; i += 5000) {
      t.push(...dateien.slice(i, i + 5000).filter((p) => bereichVon(p, [{ bereich: 'x', muster, fest: false }], [])));
      await durchlass();
    }
    return t;
  };
  const gespeichert: Record<string, number> = {};
  for (const [bereich, muster] of Object.entries(e.stoppzonen ?? {})) gespeichert[bereich] = (await treffer(muster)).length;
  const vorschlaege: { bereich: string; muster: string[]; treffer: number; beispiele: string[] }[] = [];
  for (const v of VORSCHLAEGE) {
    const t = await treffer(v.muster);
    if (t.length) vorschlaege.push({ bereich: v[e.sprache], muster: v.muster, treffer: t.length, beispiele: t.slice(0, 3) });
  }
  return { gespeichert, vorschlaege };
}

// Quellen injizierbar, damit Tests weder den echten Host noch das echte verbrauch.jsonl lesen.
export type KapazitaetQuellen = { host?: () => HostInfo; historie?: (worktrees: string) => string[] };
const historieStandard = (worktrees: string): string[] => {
  try {
    return readFileSync(join(worktrees, 'verbrauch.jsonl'), 'utf8').split('\n');
  } catch {
    return []; // fehlende oder unlesbare Datei = keine Historie
  }
};

export function liesEinstellungen(pfad: string, env: NodeJS.ProcessEnv = process.env, quellen: KapazitaetQuellen = {}) {
  const inhalt = readFileSync(pfad, 'utf8');
  const { e } = pruefeWorkflowText(inhalt);
  let host: HostInfo | null = null;
  try {
    const h = (quellen.host ?? hostStandard)();
    host = { ram_gb: eineStelle(h.ram_gb), kerne: h.kerne };
  } catch {
    host = null; // Host-Fehler dürfen das Lesen der Einstellungen nicht verhindern
  }
  let historie: { p90_gb: number; anzahl: number } | null = null;
  try {
    const p = bauPeakAusHistorie((quellen.historie ?? historieStandard)(e.worktrees));
    historie = p ? { p90_gb: eineStelle(p.p90Gb), anzahl: p.anzahl } : null;
  } catch {
    historie = null;
  }
  const kapazitaet = {
    max_parallel: e.max_parallel,
    max_bau: e.max_bau ?? null,
    min_ram_gb: e.min_ram_gb,
    min_ram_bau_gb: e.min_ram_bau_gb ?? null,
    ram_high_bau_gb: e.ram_high_bau_gb ?? null,
    min_frei_gb: e.min_frei_gb,
  };
  const rollen = rollenVon(e);
  const apiKeyGesetzt: Record<string, boolean> = {};
  for (const name of rollenApiKeyEnvs(e)) {
    apiKeyGesetzt[name] = !!env[name];
  }
  return {
    revision: sha256(inhalt),
    rollen,
    api_key_gesetzt: apiKeyGesetzt,
    effort_optionen: EFFORT_JE_ANBIETER,
    kapazitaet,
    host,
    historie,
    // Nur zur Anzeige: Änderung nur in WORKFLOW.md und mit Neustart (speichereEinstellungen weist sie ab).
    als_benutzer: e.als_benutzer ?? null,
    agent_bereich: e.als_benutzer ? e.agent_bereich ?? AGENT_BEREICH : null,
    merge: e.merge ?? 'github', // Schlüssel fehlt = "github"
    nach_merge: nachMergeVon(e), // 'alt' = Bauform mit den vier Namen
    nach_merge_fest: STAGING.some((k) => k in e.staging), // nur Anzeige, nicht änderbar
    // Nur Anzeige: Name der Datei mit eigenen Bereichen (ihr Inhalt steht im Ziel-Repo) und die eingebauten Bereiche (ohne Datei liest ladeZonen nichts).
    stoppzonen_datei: e.stoppzonen_datei ?? null,
    stoppzonen_stufe: e.stoppzonen_stufe ?? STUFE,
    stoppzonen: e.stoppzonen ?? null, // änderbar nur mit als_benutzer
    zonen: ladeZonen('', ''),
  };
}

// Vorschlag ohne Schreiben für POST /api/kapazitaet/vorschlag. Body: { bau_peak_gb, grundlast_gb? }.
export function kapazitaetsVorschlag(body: unknown, host: () => HostInfo = hostStandard) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new EinstellungenFehler('Erwartet JSON-Objekt mit bau_peak_gb', 400);
  const b = body as Record<string, unknown>;
  for (const k of Object.keys(b)) if (k !== 'bau_peak_gb' && k !== 'grundlast_gb') throw new EinstellungenFehler(`${k.slice(0, 40)} ist unbekannt`, 400);
  if (typeof b.bau_peak_gb !== 'number') throw new EinstellungenFehler('bau_peak_gb muss eine Zahl sein', 400);
  if (b.grundlast_gb !== undefined && typeof b.grundlast_gb !== 'number') throw new EinstellungenFehler('grundlast_gb muss eine Zahl sein', 400);
  let h: HostInfo;
  try {
    h = host();
  } catch (err) {
    throw new EinstellungenFehler(`Host nicht lesbar: ${(err as Error).message}`, 500);
  }
  try {
    const { begruendung, ...vorschlag } = schlageKapazitaetVor({ hostRamGb: h.ram_gb, kerne: h.kerne, bauPeakGb: b.bau_peak_gb, grundlastGb: b.grundlast_gb as number | undefined });
    return { vorschlag, begruendung, host: { ram_gb: eineStelle(h.ram_gb), kerne: h.kerne } };
  } catch (err) {
    throw new EinstellungenFehler((err as Error).message, 400);
  }
}

export function speichereEinstellungen(
  pfad: string,
  daten: unknown,
  env: NodeJS.ProcessEnv = process.env,
  quellen: KapazitaetQuellen = {},
) {
  const st = lstatSync(pfad);
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new EinstellungenFehler('WORKFLOW.md ist kein reguläres Dokument (Symlink abgewiesen)', 400);
  }
  if (!daten || typeof daten !== 'object' || Array.isArray(daten)) {
    throw new EinstellungenFehler('Erwartet JSON-Objekt mit revision und rollen oder kapazitaet', 400);
  }
  const d = daten as Record<string, unknown>;
  if ('session_benutzer' in d || 'als_benutzer' in d || 'agent_bereich' in d) {
    throw new EinstellungenFehler('session_benutzer und agent_bereich nur in WORKFLOW.md ändern (danach Neustart)', 400);
  }
  if (typeof d.revision !== 'string' || !d.revision) {
    throw new EinstellungenFehler('revision fehlt', 400);
  }
  // Je Anfrage genau eine Operation; jede hat ihre eigene Invariante.
  const mitRollen = d.rollen !== undefined;
  if ([d.rollen, d.kapazitaet, d.merge, d.nach_merge, d.stoppzonen].filter((x) => x !== undefined).length !== 1) {
    throw new EinstellungenFehler('Genau eines von rollen, kapazitaet, merge, nach_merge oder stoppzonen erwartet', 400);
  }

  const altInhalt = readFileSync(pfad, 'utf8');
  const aktRevision = sha256(altInhalt);
  if (d.revision !== aktRevision) {
    throw new EinstellungenFehler('WORKFLOW.md wurde zwischenzeitlich geändert — bitte neu laden', 409);
  }

  const neuInhalt = mitRollen
    ? aktualisiereWorkflowText(altInhalt, d.rollen, new Set(rollenApiKeyEnvs(pruefeWorkflowText(altInhalt).e)))
    : d.merge !== undefined ? aktualisiereMergeText(altInhalt, d.merge)
    : d.nach_merge !== undefined ? aktualisiereNachMergeText(altInhalt, d.nach_merge)
    : d.stoppzonen !== undefined ? aktualisiereStoppzonenText(altInhalt, d.stoppzonen)
    : aktualisiereKapazitaetText(altInhalt, d.kapazitaet, (() => { try { return (quellen.host ?? hostStandard)().ram_gb; } catch { return undefined; } })());

  const tmp = join(dirname(pfad), `.WORKFLOW.md.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmp, neuInhalt, { flag: 'wx', mode: 0o600 });
    chmodSync(tmp, st.mode & 0o777);
    renameSync(tmp, pfad);
  } finally {
    try { rmSync(tmp, { force: true }); } catch {}
  }

  return liesEinstellungen(pfad, env, quellen);
}
