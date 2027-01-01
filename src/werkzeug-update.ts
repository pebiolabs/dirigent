// KI-Programme (claude, codex, agy) auf Klick aktualisieren und zurücknehmen: suchen, warten, bis keine Session läuft (Drain in dirigent.ts),
// sichern, einspielen, prüfen, sonst zurück. Danach endet der Dienst wie nach einem dirigent-Update, und systemd startet ihn neu.
// Dateien fasst nur werkzeug-helfer.ts an, als Besitzer der Programme. Aus der Anfrage kommen ein fester Name und eine Version, die der Dienst
// selbst gefunden oder gesichert hat. In der Zustandsdatei steht immer nur das eine Programm, das gerade geändert wird, samt seiner Sicherung.
import { closeSync, existsSync, fsyncSync, openSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alsA, bereich, codeVon, laufAlsA, nodeVon } from './als-benutzer.ts';
import { bereinigeGeheimnisse } from './bereinige.ts';
import type { Einstellungen } from './config.ts';
import { festAufruf } from './doctor.ts';
import { scopeArgs } from './lauf.ts';
import { liesSichereJsonDatei, schreibeSichereJsonDatei } from './limit.ts';
import { befehl, ohneUrl } from './prozess.ts';
import { AktionFehler } from './status.ts';
import type { FehlerCode, Fund, Ort, Schritt, Sicherung, WerkzeugName } from './werkzeug-helfer.ts';
import { bewerte, kleiner, type WerkzeugStand } from './werkzeuge.ts';

const NAMEN: readonly string[] = ['claude', 'codex', 'agy'] satisfies WerkzeugName[];
const VERSION = /^\d+\.\d+\.\d+$/;
const SUCHE_MS = 24 * 60 * 60_000;
const SUCHE_FEHLER_MS = 60 * 60_000;
const HOL_FRIST_MS = 10_000;
const MERKE_MS = 60_000;
const MAX_HINWEISE = 20_000;
const MAX_ANTWORT = 8 * 1024 * 1024;
const MAX_CODEX_RELEASES = 10;
// Über den Fristen im Helfer (Kopie, Installer, Probe zusammen).
const SCHRITT_FRIST_MS = 30 * 60_000;
const HELFER = fileURLToPath(new URL('./werkzeug-helfer.ts', import.meta.url));

// Gründe für die Oberfläche (Texte in app.js); Ausgaben der Programme stehen nur im Journal.
type Grund = FehlerCode | 'platz' | 'minimum' | 'anmeldung' | 'unterbrochen';
const ARTEN = ['aktualisiert', 'zurueck', 'fehler', 'zurueckgerollt'] as const;
type Ergebnis = { art: (typeof ARTEN)[number]; am: string; alt: string | null; neu: string; grund?: Grund };
type Programm = { name: WerkzeugName; version: string; ort?: Ort };
type Auftrag = { programme: Programm[]; phase: 'prueft' | 'wartet' | 'laeuft'; grund: 'sessions' | 'scopes' | 'scopes_unbekannt'; aktuell: WerkzeugName | null };
// offen: gerade in Änderung. Steht es beim Start noch da, ist der letzte Lauf mittendrin abgebrochen.
type Stand = { schema: 1; offen: { sicherung: Sicherung; neu: string } | null; vorige: Partial<Record<WerkzeugName, Sicherung>>; ergebnisse: Partial<Record<WerkzeugName, Ergebnis>> };
// wartet: es laufen noch Scopes, jeder Takt prüft neu. fehlt: die Wiederherstellung ist gescheitert, erst „Erneut versuchen“ prüft neu.
// unlesbar: Die Zustandsdatei ist beschädigt. Ob ein Programm halb eingespielt ist, weiß dann niemand, also startet auch nichts.
type Stoerung = null | 'wartet' | 'laeuft' | 'fehlt' | 'unlesbar';

export class HelferFehler extends Error {
  code: Grund;
  constructor(code: Grund, text: string) { super(text); this.code = code; }
}
export type HelferRuf = <T>(e: Einstellungen, schritt: Schritt, daten: Record<string, unknown>) => Promise<T>;
// Helfer als Session-Benutzer. Was Dateien ändert, läuft in einem eigenen Scope: Der Dienst darf dessen Prozesse nicht beenden, und stirbt er
// mittendrin, arbeitet der Installer weiter (gemessen in der VM). Die Wiederherstellung wartet wie bei Sessions, bis kein Scope mehr da ist.
export function helferAlsA(e: Einstellungen, schritt: Schritt, args: string[], als = alsA) {
  const ruf = [nodeVon(e), join(codeVon(e), 'src', 'werkzeug-helfer.ts'), ...args] as const;
  if (schritt === 'finde' || schritt === 'changelog') return als(e, ruf[0], ruf.slice(1));
  const scope = scopeArgs(`dirigent-werkzeug-${schritt}-${Date.now()}`, ruf[0], ruf.slice(1));
  scope.splice(scope.indexOf('--'), 0, '-p', `RuntimeMaxSec=${SCHRITT_FRIST_MS / 1000}`);
  return als(e, 'systemd-run', scope);
}
const echterHelfer: HelferRuf = async <T>(e: Einstellungen, schritt: Schritt, daten: Record<string, unknown>) => {
  const args = [schritt, JSON.stringify(daten)];
  let aus: string;
  if (e.als_benutzer) {
    // Was hier über den PATH gefunden wird, zuerst nach dem Ort prüfen wie in doctor; die übrigen Schritte nennen einen schon geprüften.
    if (schritt === 'finde' || schritt === 'changelog') {
      await laufAlsA(festAufruf(e, String(daten.name), join(bereich(e).agent, '.local')), 4096, 10_000).catch((err) => { throw new HelferFehler('art', (err as Error).message); });
    }
    aus = await laufAlsA(helferAlsA(e, schritt, args), undefined, SCHRITT_FRIST_MS);
  } else {
    const env = { HOME: homedir(), PATH: process.env.PATH ?? '', LANG: process.env.LANG || 'C.UTF-8', ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {}) };
    aus = await befehl('/usr/bin/env', ['-i', ...Object.entries(env).map(([k, v]) => `${k}=${v}`), process.execPath, HELFER, ...args], '/', SCHRITT_FRIST_MS);
  }
  const r = JSON.parse(aus) as T & { fehler?: string; code?: Grund };
  if (r.fehler !== undefined) throw new HelferFehler(r.code ?? 'fehler', r.fehler);
  return r;
};

// Abschnitte zwischen der installierten (ausschließlich) und der neuen Version (einschließlich). kopf: Zeile, die einen Abschnitt beginnt.
export function abschnitte(text: string, kopf: RegExp, alt: string, neu: string): string {
  let drin = false;
  return text.split('\n').filter((z) => {
    const v = kopf.exec(z)?.[1];
    if (v) drin = kleiner(alt, v) && !kleiner(neu, v);
    return drin;
  }).join('\n').trim();
}

export type WerkzeugUpdateDeps = {
  konfig: () => Einstellungen;
  datei: string; // Zustandsdatei
  werkzeuge: () => WerkzeugStand[] | null; // beim Dienststart gelesene Versionen
  andereLaeuft: () => boolean; // dirigent-Update oder Anmeldung läuft
  drain: () => void;
  hebeDrainAuf: () => void;
  anmeldung: (name: WerkzeugName, e: Einstellungen) => Promise<string[]>; // Zustand je Anmeldung dieses Programms
  scopes: (e: Einstellungen) => Promise<string[] | null>; // laufende Scopes von dirigent, null = unbekannt
  log: (s: string) => void;
  helfer?: HelferRuf;
  hole?: typeof fetch;
  jetzt?: () => number;
  pauseMs?: number; // zwischen zwei Scope-Abfragen vor dem Rückweg
};

export function werkzeugUpdate(deps: WerkzeugUpdateDeps) {
  const d = { helfer: echterHelfer, hole: fetch, jetzt: Date.now, pauseMs: 1000, ...deps };
  const melde = (s: string) => d.log(`Werkzeug-Update: ${bereinigeGeheimnisse(ohneUrl(s)).replace(/\s*\n\s*/g, ' | ')}`);
  const leer = (): Stand => ({ schema: 1, offen: null, vorige: {}, ergebnisse: {} });
  const objekt = (x: unknown) => !!x && typeof x === 'object' && !Array.isArray(x);
  const gesichert = (s: Sicherung | undefined) => NAMEN.includes(s?.ort?.name ?? '') && VERSION.test(s!.version) && typeof s!.ordner === 'string' && Array.isArray(s!.reste);
  // Fehlt die Datei, gab es noch kein Update. null = beschädigt; sie bleibt dann unverändert liegen.
  const liesStand = (): Stand | null => {
    try {
      const r = liesSichereJsonDatei(d.datei) as Stand | null;
      if (r === null && !existsSync(d.datei)) return leer();
      if (!objekt(r) || r!.schema !== 1 || !objekt(r!.vorige) || !objekt(r!.ergebnisse) || !Object.values(r!.vorige).every(gesichert) || !Object.values(r!.ergebnisse).every((x) => ARTEN.includes(x?.art))
        || !(r!.offen === null || (objekt(r!.offen) && gesichert(r!.offen!.sicherung) && typeof r!.offen!.neu === 'string'))) throw new Error('unbekanntes Format');
      return r;
    } catch (err) { melde(`Zustand ${d.datei} nicht lesbar: ${(err as Error).message}`); return null; }
  };
  const gelesen = liesStand();
  let stand = gelesen ?? leer();
  let unlesbar = !gelesen;
  let auftrag: Auftrag | null = null;
  let stoerung: Stoerung = null;
  const neueste = new Map<WerkzeugName, string>();
  let naechsteSuche = 0;
  let funde: { bis: number; wert: Promise<Map<WerkzeugName, Fund | Grund>> } | null = null;
  const hinweise = new Map<string, string>();

  const speichere = () => {
    schreibeSichereJsonDatei(d.datei, stand);
    for (const p of [d.datei, dirname(d.datei)]) { // der Ordner hält das Umbenennen fest
      const fd = openSync(p, 'r');
      try { fsyncSync(fd); } finally { closeSync(fd); }
    }
  };
  const merke = (name: WerkzeugName, art: Ergebnis['art'], alt: string | null, neu: string, grund?: Grund) => {
    stand.ergebnisse[name] = { art, am: new Date(d.jetzt()).toISOString(), alt, neu, ...(grund ? { grund } : {}) };
  };
  const grundVon = (err: unknown): Grund => (err instanceof HelferFehler ? err.code : 'fehler');
  const genutzt = () => (d.werkzeuge() ?? []).filter((w) => NAMEN.includes(w.name)) as (WerkzeugStand & { name: WerkzeugName })[];
  const installiert = (name: WerkzeugName) => genutzt().find((w) => w.name === name)?.version ?? null;
  const pruefePlatz = (e: Einstellungen, f: Fund) => {
    if (f.frei < f.groesse + e.min_frei_gb * 1e9) throw new HelferFehler('platz', `${f.ort.name}: ${f.frei} Bytes frei, ${f.groesse} für die Sicherung und ${e.min_frei_gb} GB Reserve nötig`);
  };

  // --- Suchen ---
  async function holeText(url: string): Promise<string> {
    const r = await d.hole(url, { redirect: 'error', signal: AbortSignal.timeout(HOL_FRIST_MS) });
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    let text = '';
    const dekoder = new TextDecoder();
    for await (const t of r.body!) if ((text += dekoder.decode(t as Uint8Array, { stream: true })).length > MAX_ANTWORT) throw new Error('Antwort zu groß');
    return text;
  }
  const agyAenderungen = async () => (await d.helfer<{ text: string }>(d.konfig(), 'changelog', { name: 'agy' })).text;
  const QUELLE: Record<WerkzeugName, () => Promise<string>> = {
    claude: async () => (await holeText('https://downloads.claude.ai/claude-code-releases/latest')).trim(),
    codex: async () => String(JSON.parse(await holeText('https://registry.npmjs.org/@openai/codex/latest')).version),
    agy: async () => (await agyAenderungen()).trim().split('\n')[0].trim().replace(/:$/, ''),
  };
  // Nach dem Start und dann täglich (nach einem Fehler stündlich); hält nichts auf und stoppt nie etwas.
  async function suche() {
    const namen = genutzt().map((w) => w.name);
    if (!namen.length || d.jetzt() < naechsteSuche) return;
    naechsteSuche = d.jetzt() + SUCHE_MS;
    await Promise.all(namen.map(async (name) => {
      try {
        const v = await QUELLE[name]();
        if (!VERSION.test(v)) throw new Error('keine Version in der Antwort');
        neueste.set(name, v);
      } catch (err) {
        neueste.delete(name);
        naechsteSuche = d.jetzt() + SUCHE_FEHLER_MS;
        melde(`neueste Version von ${name} nicht prüfbar: ${(err as Error).message}`);
      }
    }));
  }
  const nameAus = (body: unknown) => {
    const name = body && typeof body === 'object' ? (body as Record<string, unknown>).name : undefined;
    return genutzt().find((w) => w.name === name)?.name;
  };
  // Versionshinweise sind fremder Text: gehen nur als Text an die Oberfläche, nie an ein Modell.
  async function neues(body: unknown) {
    const name = nameAus(body);
    const neu = name && neueste.get(name), alt = name && installiert(name);
    if (!name || !neu || !alt) throw new AktionFehler('Unbekanntes Programm oder keine neue Version bekannt', 400);
    const key = `${name} ${alt} ${neu}`;
    if (!hinweise.has(key)) {
      try {
        hinweise.set(key, (name === 'claude' ? abschnitte(await holeText('https://raw.githubusercontent.com/anthropics/claude-code/main/CHANGELOG.md'), /^## (\d+\.\d+\.\d+)\s*$/, alt, neu)
          : name === 'agy' ? abschnitte(await agyAenderungen(), /^(\d+\.\d+\.\d+):\s*$/, alt, neu) : await codexHinweise(alt, neu)).slice(0, MAX_HINWEISE));
      } catch (err) {
        melde(`Änderungen von ${name} nicht lesbar: ${(err as Error).message}`);
        throw new AktionFehler('Änderungen nicht lesbar', 502);
      }
    }
    return { name, text: hinweise.get(key) };
  }
  // ponytail: Die Release-Liste auf GitHub ist 20 MB groß, darum je Nebenversion nur x.y.0 und die neue selbst; dazwischenliegende
  // Fehlerkorrekturen (x.y.1) fehlen.
  async function codexHinweise(alt: string, neu: string) {
    const [haupt, von] = alt.split('.').map(Number), [, bis] = neu.split('.').map(Number);
    const reihe = neu.startsWith(`${haupt}.`) ? Array.from({ length: Math.min(bis - von, MAX_CODEX_RELEASES) }, (_, i) => `${haupt}.${bis - i}.0`) : [];
    const teile = await Promise.all([...new Set([neu, ...reihe])].map(async (v) => {
      try { return `${v}\n\n${String(JSON.parse(await holeText(`https://api.github.com/repos/openai/codex/releases/tags/rust-v${v}`)).body ?? '').trim()}`; }
      catch (err) { if (v === neu) throw err; return ''; }
    }));
    return teile.filter(Boolean).join('\n\n');
  }

  // --- Anzeigen ---
  const finde = async (e: Einstellungen, name: WerkzeugName): Promise<Fund | Grund> => {
    try { return await d.helfer<Fund>(e, 'finde', { name }); } catch (err) { melde(`${name}: ${(err as Error).message}`); return grundVon(err); }
  };
  async function lesen() {
    const e = d.konfig();
    if (!funde || funde.bis <= d.jetzt()) {
      const namen = genutzt().map((w) => w.name);
      funde = { bis: namen.length ? d.jetzt() + MERKE_MS : 0, wert: Promise.all(namen.map(async (n) => [n, await finde(e, n)] as const)).then((x) => new Map(x)) };
    }
    const orte = await funde.wert;
    const vorweg = e.als_benutzer ? `sudo -u ${e.als_benutzer} -i -- ` : '';
    return {
      programme: genutzt().map((w) => {
        const f = orte.get(w.name) ?? 'fehler', neu = neueste.get(w.name) ?? null, alt = stand.vorige[w.name]?.version ?? null;
        const hindernis: Grund | null = typeof f === 'string' ? f : f.frei < f.groesse + e.min_frei_gb * 1e9 ? 'platz' : null;
        return {
          name: w.name, version: w.version, geprueft: w.geprueft, neueste: neu, neuer: !!neu && !!w.version && kleiner(w.version, neu),
          vorige: alt !== w.version ? alt : null, ergebnis: stand.ergebnisse[w.name] ?? null, hindernis,
          befehl: vorweg + { claude: `claude install ${neu ?? 'latest'}`, codex: `npm install -g ${typeof f === 'string' || !f.ort.praefix ? '' : `--prefix ${f.ort.praefix} `}@openai/codex@${neu ?? 'latest'}`, agy: 'agy update' }[w.name],
        };
      }),
      auftrag: auftrag && { programme: auftrag.programme.map((p) => p.name), phase: auftrag.phase, grund: auftrag.grund, aktuell: auftrag.aktuell },
      stoerung: stoerung && (stand.offen || unlesbar) && { art: stoerung, name: stand.offen?.sicherung.ort.name ?? null },
    };
  }

  // --- Auslösen ---
  // Ein Auftrag, eine feste Liste. Belegt wird synchron vor dem ersten await; das dirigent-Update fragt belegt() ebenso.
  async function aktualisieren(body: unknown) {
    const roh = body && typeof body === 'object' ? (body as Record<string, unknown>).programme : undefined;
    if (!Array.isArray(roh) || !roh.length || roh.length > NAMEN.length) throw new AktionFehler('Liste der Programme fehlt', 400);
    const programme: Programm[] = roh.map((x) => {
      const name = nameAus(x), version = (x as { version?: unknown } | null)?.version;
      if (!name || typeof version !== 'string') throw new AktionFehler('Unbekanntes Programm', 400);
      const da = installiert(name);
      if (version === da || (version !== stand.vorige[name]?.version && !(version === neueste.get(name) && da && kleiner(da, version)))) throw new AktionFehler('Diese Version steht nicht mehr zur Wahl', 409);
      return { name, version };
    });
    if (new Set(programme.map((p) => p.name)).size !== programme.length) throw new AktionFehler('Programm doppelt', 400);
    if (belegt() || d.andereLaeuft()) throw new AktionFehler('Es läuft schon ein Update oder eine Anmeldung', 409);
    const a: Auftrag = { programme, phase: 'prueft', grund: 'sessions', aktuell: null };
    auftrag = a;
    try {
      const e = d.konfig();
      for (const p of programme) {
        const f = await d.helfer<Fund>(e, 'finde', { name: p.name });
        pruefePlatz(e, f);
        p.ort = f.ort;
      }
      if (auftrag !== a) throw new AktionFehler('Abgebrochen', 409);
    } catch (err) {
      if (auftrag === a) auftrag = null;
      funde = null;
      if (err instanceof AktionFehler) throw err;
      melde((err as Error).message);
      throw new AktionFehler(grundVon(err) === 'platz' ? 'Zu wenig Platz für die Sicherung' : 'Programm lässt sich hier nicht aktualisieren', 409);
    }
    a.phase = 'wartet';
    d.drain();
    melde(`Auftrag ${programme.map((p) => `${p.name} ${p.version}`).join(', ')}, wartet auf laufende Sessions`);
    return { ok: true };
  }
  // ponytail: Ein wartender Auftrag steht nur im Speicher; endet der Dienst vorher, ist er weg und es wurde nichts geändert.
  async function abbrechen() {
    if (!auftrag || auftrag.phase === 'laeuft') throw new AktionFehler('Abbrechen geht nur, solange gewartet wird', 409);
    auftrag = null;
    d.hebeDrainAuf();
    melde('Auftrag abgebrochen');
    return { ok: true };
  }
  async function erneut() {
    if (stoerung !== 'fehlt' && stoerung !== 'unlesbar') throw new AktionFehler('Es gibt nichts zu wiederholen', 409);
    stoerung = 'wartet'; // der nächste Takt prüft
    return { ok: true };
  }

  // --- Einspielen (aus dem Haupttakt, sobald der Dienst leer ist) ---
  async function ruhe(e: Einstellungen): Promise<Auftrag['grund'] | null> {
    const sc = await d.scopes(e);
    return sc === null ? 'scopes_unbekannt' : sc.length ? 'scopes' : null;
  }
  // true: Der Dienst soll sich für den Neustart beenden. false: kein Auftrag, oder es läuft noch ein Scope.
  async function einspielen(weiter: () => boolean): Promise<boolean> {
    const e = d.konfig();
    const a = auftrag;
    if (a?.phase !== 'wartet') return false;
    const grund = await ruhe(e);
    if (auftrag !== a) return false; // während der Abfrage abgebrochen, auch wenn schon ein neuer Auftrag da ist
    if (grund) { a.grund = grund; return false; }
    a.phase = 'laeuft';
    for (const p of a.programme) {
      if (!weiter()) break;
      a.aktuell = p.name;
      if (!await eines(e, p)) break; // die fertigen bleiben neu, der Rest wird nicht angefasst
    }
    return true;
  }

  async function eines(e: Einstellungen, p: Programm): Promise<boolean> {
    const { name, version } = p;
    const vorige = stand.vorige[name];
    const altes = version === vorige?.version ? vorige : null; // Zurück aus der Sicherung
    const behalte = vorige ? [vorige.ordner] : [];
    let sicherung: Sicherung, vorher: string[];
    try {
      pruefePlatz(e, await d.helfer<Fund>(e, 'finde', { name }));
      vorher = await d.anmeldung(name, e);
      sicherung = await d.helfer<Sicherung>(e, 'sichere', { ort: p.ort, behalte });
      stand.offen = { sicherung, neu: version };
      speichere();
    } catch (err) {
      // Bis hier ist am Programm nichts geändert.
      stand.offen = null;
      melde(`${name} nicht angefasst: ${(err as Error).message}`);
      merke(name, 'fehler', installiert(name), version, grundVon(err));
      try { speichere(); } catch (e2) { melde((e2 as Error).message); }
      return false;
    }
    const offen = stand.offen!;
    melde(`${name} ${sicherung.version} gesichert, ${altes ? 'stelle' : 'spiele'} ${version} ${altes ? 'wieder her' : 'ein'}`);
    try {
      const r = altes ? await d.helfer<{ ausgabe?: string }>(e, 'zurueck', { sicherung: altes }) : await d.helfer<{ ausgabe?: string }>(e, 'spiele', { ort: p.ort, version });
      if (r.ausgabe) melde(`${name}: ${r.ausgabe}`);
      const g = await d.helfer<{ version: string }>(e, 'pruefe', { ort: p.ort, probe: !altes && name === 'claude' });
      if (name === 'agy' && !altes ? !kleiner(sicherung.version, g.version) : g.version !== version) throw new HelferFehler('version', `${name}: ${g.version} statt ${version}`);
      if (!altes && bewerte(name, g.version).stand === 'zu_alt') throw new HelferFehler('minimum', `${name} ${g.version} ist zu alt`);
      if (await schlechter(e, name, vorher)) throw new HelferFehler('anmeldung', `${name}: Anmeldung gilt danach nicht mehr`);
      stand.offen = null;
      // Nach „Zurück“ bleibt keine Sicherung: Die neuere Version kommt jederzeit wieder aus dem Netz.
      if (altes) delete stand.vorige[name]; else stand.vorige[name] = sicherung;
      merke(name, altes ? 'zurueck' : 'aktualisiert', sicherung.version, g.version);
      speichere();
      melde(`${name} ${sicherung.version} → ${g.version} fertig geprüft`);
    } catch (err) {
      melde(`${name} gescheitert, zurück auf ${sicherung.version}: ${(err as Error).message}`);
      stand.offen = offen;
      if (vorige) stand.vorige[name] = vorige; else delete stand.vorige[name];
      // Lief der Schritt in seine Frist, kann sein Scope noch arbeiten. Ist er nicht gleich weg, bleibt das Programm offen: Der Dienst endet, und
      // der nächste Start stellt es her, sobald kein Scope mehr da ist.
      for (let i = 0; i < 10 && await ruhe(e); i++) await new Promise((ok) => setTimeout(ok, d.pauseMs));
      if (await ruhe(e)) melde(`${name}: Es läuft noch ein Scope, den Rückweg übernimmt der nächste Start`);
      else await rolleZurueck(e, grundVon(err));
      return false;
    }
    await d.helfer(e, 'raeume', { ort: p.ort, behalte: altes ? [] : [sicherung.ordner], reste: sicherung.reste }).catch((err) => melde(`${name}: Aufräumen: ${(err as Error).message}`));
    return true;
  }
  // „bereit“ vorher und danach nicht mehr; ein zweiter Versuch, damit eine einzelne Frist kein gutes Update zurücknimmt.
  async function schlechter(e: Einstellungen, name: WerkzeugName, vorher: string[]) {
    for (let i = 0; i < 2; i++) {
      const danach = await d.anmeldung(name, e);
      if (!vorher.some((z, k) => z === 'bereit' && danach[k] !== 'bereit')) return false;
    }
    return true;
  }
  // Spielt die Sicherung des offenen Programms zurück und prüft genau ihre Version. Scheitert das, bleibt es offen; der nächste Start versucht es wieder.
  async function rolleZurueck(e: Einstellungen, grund: Grund): Promise<boolean> {
    const offen = stand.offen!;
    const { sicherung: s, neu } = offen, { name } = s.ort;
    try {
      await d.helfer(e, 'zurueck', { sicherung: s });
      const g = await d.helfer<{ version: string }>(e, 'pruefe', { ort: s.ort, probe: false });
      if (g.version !== s.version) throw new HelferFehler('version', `${g.version} statt ${s.version}`);
      stand.offen = null;
      merke(name, 'zurueckgerollt', s.version, neu, grund);
      speichere();
    } catch (err) {
      stand.offen = offen;
      melde(`${name}: Rückweg gescheitert: ${(err as Error).message}`);
      return false;
    }
    melde(`${name} wieder auf ${s.version}`);
    await d.helfer(e, 'raeume', { ort: s.ort, behalte: stand.vorige[name] ? [stand.vorige[name].ordner] : [], reste: s.reste }).catch((err) => melde(`${name}: Aufräumen: ${(err as Error).message}`));
    return true;
  }

  const gestoert = () => unlesbar || (!!stand.offen && !auftrag);
  // Beim Start vor dem ersten Takt und danach je Takt, solange etwas offen ist. Der Drain hält neue Sessions auf; die Seite bleibt erreichbar.
  async function stelleWiederHer() {
    if (!gestoert() || stoerung === 'fehlt' || stoerung === 'unlesbar') return;
    d.drain();
    if (unlesbar) {
      const neu = liesStand();
      if (!neu) { stoerung = 'unlesbar'; return; }
      stand = neu;
      unlesbar = false;
      if (!stand.offen) { stoerung = null; funde = null; d.hebeDrainAuf(); return; }
    }
    const e = d.konfig();
    if (await ruhe(e)) { stoerung = 'wartet'; return; }
    stoerung = 'laeuft';
    if (await rolleZurueck(e, 'unterbrochen')) {
      stoerung = null;
      funde = null;
      d.hebeDrainAuf();
    } else stoerung = 'fehlt';
  }

  // stoerung gilt bis nach dem Aufräumen: Erst dann hebt die Wiederherstellung den Drain auf, den sonst schon ein neuer Auftrag bräuchte.
  const belegt = () => !!auftrag || !!stand.offen || unlesbar || stoerung !== null;
  return {
    suche, neues, lesen, aktualisieren, abbrechen, erneut, einspielen, stelleWiederHer, belegt,
    hatAuftrag: () => !!auftrag, // auch in Vorbereitung: Ein manueller Drain beendet den Dienst erst danach
    gestoert,
    neueste: (name: string) => neueste.get(name as WerkzeugName) ?? null,
    // Für Startblocker und Meldung in dirigent.ts.
    drainStand: () => (auftrag ? { programme: auftrag.programme.map((p) => p.name).join(', '), art: auftrag.phase === 'laeuft' ? 'laeuft' as const : auftrag.grund }
      : unlesbar ? { programme: '', art: 'unlesbar' as const }
      : stand.offen ? { programme: stand.offen.sicherung.ort.name, art: stoerung === 'fehlt' ? 'fehlt' as const : 'zurueck' as const } : null),
  };
}
export type WerkzeugDrain = NonNullable<ReturnType<ReturnType<typeof werkzeugUpdate>['drainStand']>>;
