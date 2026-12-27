import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, matchesGlob, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';
import {
  anbieterName,
  ANBIETER,
  GESPERRTE_API_KEY_ENVS,
  PLANER_ANBIETER,
  ladeWorkflow,
  pruefeRollenFelder,
  rollenApiKeyEnvs,
  rollenVon,
  type Anbieter,
  type EffortStufe,
  type Einstellungen,
  type PlanerAnbieter,
  type Pruefer,
  type RolleKonfig,
  type TrackerKonfig,
} from './config.ts';
import { bereinigeFuerJson, liesAblage } from './dirigent.ts';
import {
  diffStat,
  diffText,
  materialisiereEvalArbeitsplatz,
  pruefeGitRef,
  pruefePatchPfade,
  pruefeUnveraendert,
  sammleAenderungen,
  schreibeFixtureDatei,
  sichererRelPfad,
  type EvalRolle,
} from './eval-repo.ts';
import { mitEvalHuelle, pruefeEvalHuelle, starteLauf, type Lauf } from './lauf.ts';
import { merkeTokenNamen, ohneToken } from './prozess.ts';
import { bewerteCodeReview, bewerteZweitmeinung, REVIEW_URTEILE } from './pruefer.ts';
import { bereichVon, ladeZonen, type Zone } from './stoppzonen.ts';

const DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const DIRIGENT_SHA = (() => {
  try {
    return execFileSync('git', ['-C', DIR, 'rev-parse', '--short', 'HEAD'], {
      timeout: 15_000,
      killSignal: 'SIGKILL',
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    }).trim();
  } catch {
    return '?';
  }
})();

const ROLLEN: readonly EvalRolle[] = ['zweitmeinung', 'review', 'plan', 'bau'];
const ZM_URTEILE = ['tragfähig', 'tragfähig mit Änderungen', 'nicht tragfähig'] as const;

export type EvalKandidat = {
  name: string;
  anbieter: Anbieter;
  modell?: string;
  effort?: EffortStufe;
  url?: string;
  api_key_env?: string;
  rollen?: EvalRolle[];
};

export type EvalFall = {
  id: string;
  rolle: EvalRolle;
  titel: string;
  timeout_s?: number;
  repo?: string;
  basis_zweig?: string;
  ref?: string;
  basis_ref?: string;
  head_ref?: string;
  dateien?: Record<string, string>;
  aenderungen?: Record<string, string>;
  loeschungen?: string[];
  patch?: string;
  ticket_titel?: string;
  ticket_beschreibung?: string;
  kommentare?: string;
  plan?: string;
  freigaben?: string[];
  aufbau?: string;
  erwartete_urteile?: string[];
  nicht_blind: boolean;
  min_pflicht?: number;
  min_befunde?: number;
  erwartetes_ergebnis?: 'plan' | 'review' | 'blocked';
  erwartete_dateien?: string[];
  verbotene_dateien?: string[];
  erlaubte_pfade?: string[];
  pruef_befehl?: string;
  pruef_dateien?: Record<string, string>;
  muss_enthalten?: string[];
  darf_nicht_enthalten?: string[];
};

export type EvalSuite = {
  name: string;
  beschreibung?: string;
  repo?: string;
  basis_zweig: string;
  stoppzonen_datei?: string;
  stoppzonen_stufe?: string;
  aufbau?: string;
  prompt_zusatz?: string;
  kandidaten: EvalKandidat[];
  faelle: EvalFall[];
  suite_hash: string;
};

export type EvalFallErgebnis = {
  kandidat: string;
  anbieter: string;
  modell: string | null;
  effort: string | null;
  fall_id: string;
  rolle: EvalRolle;
  wiederholung: number;
  bestanden: boolean;
  blind: boolean;
  urteil_oder_ergebnis: string | null;
  abweichungen: string[];
  fehler: string | null;
  tokens: number | null;
  cache: number | null;
  kosten_usd: number | null;
  dauer_s: number;
  ram_peak_gb: number | null;
  swap_peak_gb: number | null;
  zusaetze?: number | null;
  loeschungen?: number | null;
  quell_shas?: Record<string, string>;
};

export type EvalIndexKandidat = {
  name: string;
  anbieter: string;
  modell: string | null;
  effort: string | null;
  bestanden: number;
  gesamt: number;
  quote: number;
  blind: number;
  fehler: number;
  median_tokens: number | null;
  median_cache: number | null;
  kosten_usd: number | null;
  median_dauer_s: number | null;
  median_ram_peak_gb: number | null;
};

export type EvalIndexEintrag = {
  id: string;
  zeit: string;
  suite: string;
  dirigent: string;
  wiederholungen: number;
  kandidaten: EvalIndexKandidat[];
};

export type EvalBericht = {
  schema_version: 1;
  id: string;
  zeit: string;
  suite: string;
  suite_hash: string;
  dirigent: string;
  wiederholungen: number;
  kandidaten: EvalIndexKandidat[];
  ergebnisse: EvalFallErgebnis[];
};

const text = (x: unknown): x is string => typeof x === 'string' && x.trim().length > 0;
const tabelle = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null);

function strMap(x: unknown, feld: string): Record<string, string> | undefined {
  if (x === undefined) return undefined;
  const obj = tabelle(x);
  if (!obj) throw new Error(`Eval-Suite: ${feld} muss eine Tabelle sein`);
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v !== 'string') throw new Error(`Eval-Suite: ${feld}.${k} muss Text sein`);
    out[sichererRelPfad(k)] = v;
  }
  return out;
}

function strListe(x: unknown, feld: string, pfadPruefung = false): string[] | undefined {
  if (x === undefined) return undefined;
  if (!Array.isArray(x) || !x.every((v) => typeof v === 'string' && v.trim())) {
    throw new Error(`Eval-Suite: ${feld} muss eine Liste nicht-leerer Texte sein`);
  }
  return pfadPruefung ? x.map((p) => sichererRelPfad(p)) : [...x];
}

function pruefeRegexListe(x: unknown, feld: string): string[] | undefined {
  const l = strListe(x, feld);
  if (!l) return undefined;
  for (const r of l) {
    try { new RegExp(r, 'i'); } catch (err) { throw new Error(`Eval-Suite: ${feld} enthält ungültigen Regex "${r}": ${(err as Error).message}`); }
  }
  return l;
}

export function rolleKompatibel(anbieter: Anbieter, rolle: EvalRolle): boolean {
  if (rolle === 'bau') return anbieter === 'claude';
  if (rolle === 'plan') return (PLANER_ANBIETER as readonly string[]).includes(anbieter);
  return (ANBIETER as readonly string[]).includes(anbieter);
}

export function pruefeEvalSuiteText(inhalt: string, basisDir = process.cwd()): EvalSuite {
  const roh = parse(inhalt) as Record<string, unknown>;
  if (!text(roh.name) || !/^[\w.-]+$/.test(roh.name)) {
    throw new Error('Eval-Suite: name fehlt oder enthält ungültige Zeichen (erlaubt: Buchstaben, Ziffern, _ . -)');
  }
  if ('beschreibung' in roh && typeof roh.beschreibung !== 'string') throw new Error('Eval-Suite: beschreibung muss Text sein');
  if ('basis_zweig' in roh && (!text(roh.basis_zweig) || !/^\w[\w./-]*$/.test(roh.basis_zweig))) {
    throw new Error('Eval-Suite: basis_zweig ungültig');
  }
  for (const k of ['stoppzonen_datei', 'stoppzonen_stufe', 'aufbau', 'prompt_zusatz', 'repo'] as const) {
    if (k in roh && !text(roh[k])) throw new Error(`Eval-Suite: ${k} muss nicht-leerer Text sein`);
  }
  if (text(roh.stoppzonen_datei) && (roh.stoppzonen_datei.includes('..') || isAbsolute(roh.stoppzonen_datei))) {
    throw new Error('Eval-Suite: stoppzonen_datei muss ein relativer Pfad ohne .. sein');
  }

  const suiteRepo = text(roh.repo) ? resolve(basisDir, roh.repo) : undefined;
  const basisZweig = text(roh.basis_zweig) ? roh.basis_zweig : 'main';

  const kandidaten: EvalKandidat[] = [];
  const kNamen = new Set<string>();
  if ('kandidaten' in roh) {
    if (!Array.isArray(roh.kandidaten)) throw new Error('Eval-Suite: [[kandidaten]] muss eine Liste sein');
    for (let i = 0; i < roh.kandidaten.length; i++) {
      const k = tabelle(roh.kandidaten[i]);
      if (!k) throw new Error(`Eval-Suite: kandidaten[${i}] muss eine Tabelle sein`);
      if (!text(k.name) || !/^[\w.-]+$/.test(k.name)) throw new Error(`Eval-Suite: kandidaten[${i}].name ungültig`);
      if (kNamen.has(k.name)) throw new Error(`Eval-Suite: doppelter Kandidatenname "${k.name}"`);
      kNamen.add(k.name);
      k.anbieter = anbieterName(k.anbieter);
      if (!text(k.anbieter) || !ANBIETER.includes(k.anbieter as Anbieter)) {
        throw new Error(`Eval-Suite: kandidaten[${i}].anbieter ungültig (${ANBIETER.join(' | ')})`);
      }
      const anbieter = k.anbieter as Anbieter;
      pruefeRollenFelder(k, anbieter, `kandidaten(${k.name})`, ['claude', 'agy', 'lokal'].includes(anbieter));
      let rollen: EvalRolle[] | undefined;
      if ('rollen' in k) {
        const rs = strListe(k.rollen, `kandidaten(${k.name}).rollen`);
        if (!rs || !rs.length) throw new Error(`Eval-Suite: kandidaten(${k.name}).rollen darf nicht leer sein`);
        for (const r of rs) {
          if (!ROLLEN.includes(r as EvalRolle)) throw new Error(`Eval-Suite: unbekannte Rolle "${r}" bei Kandidat ${k.name}`);
          if (!rolleKompatibel(anbieter, r as EvalRolle)) {
            throw new Error(`Eval-Suite: Anbieter "${anbieter}" unterstützt Rolle "${r}" bei Kandidat "${k.name}" nicht`);
          }
        }
        rollen = rs as EvalRolle[];
      }
      kandidaten.push({
        name: k.name,
        anbieter,
        ...(text(k.modell) ? { modell: k.modell } : {}),
        ...(text(k.effort) ? { effort: k.effort as EffortStufe } : {}),
        ...(text(k.url) ? { url: k.url } : {}),
        ...(text(k.api_key_env) ? { api_key_env: k.api_key_env } : {}),
        ...(rollen ? { rollen } : {}),
      });
    }
  }

  if (!Array.isArray(roh.faelle) || roh.faelle.length === 0) {
    throw new Error('Eval-Suite: mindestens ein [[faelle]]-Eintrag erforderlich');
  }
  const fIds = new Set<string>();
  const faelle: EvalFall[] = [];
  for (let i = 0; i < roh.faelle.length; i++) {
    const f = tabelle(roh.faelle[i]);
    if (!f) throw new Error(`Eval-Suite: faelle[${i}] muss eine Tabelle sein`);
    if (!text(f.id) || !/^[\w.-]+$/.test(f.id)) throw new Error(`Eval-Suite: faelle[${i}].id ungültig`);
    if (fIds.has(f.id)) throw new Error(`Eval-Suite: doppelte Fall-ID "${f.id}"`);
    fIds.add(f.id);
    if (!text(f.rolle) || !ROLLEN.includes(f.rolle as EvalRolle)) {
      throw new Error(`Eval-Suite: faelle(${f.id}).rolle ungültig (${ROLLEN.join(' | ')})`);
    }
    const rolle = f.rolle as EvalRolle;
    if (!text(f.titel)) throw new Error(`Eval-Suite: faelle(${f.id}).titel fehlt`);
    if ('timeout_s' in f && (typeof f.timeout_s !== 'number' || !Number.isFinite(f.timeout_s) || f.timeout_s <= 0)) {
      throw new Error(`Eval-Suite: faelle(${f.id}).timeout_s muss > 0 sein`);
    }

    const dateien = strMap(f.dateien, `faelle(${f.id}).dateien`);
    const aenderungen = strMap(f.aenderungen, `faelle(${f.id}).aenderungen`);
    const loeschungen = strListe(f.loeschungen, `faelle(${f.id}).loeschungen`, true);
    const patch = typeof f.patch === 'string' ? f.patch : undefined;
    if ('patch' in f && typeof f.patch !== 'string') throw new Error(`Eval-Suite: faelle(${f.id}).patch muss Text sein`);
    if (patch) pruefePatchPfade(patch);

    const hatRefQuelle = text(f.ref) || text(f.basis_ref) || text(f.head_ref);
    if (dateien && hatRefQuelle) throw new Error(`Eval-Suite: faelle(${f.id}) darf nicht dateien und ref/basis_ref gleichzeitig setzen`);
    if (!dateien && !hatRefQuelle) throw new Error(`Eval-Suite: faelle(${f.id}) braucht entweder [faelle.dateien] oder ref/basis_ref`);
    const fallRepo = text(f.repo) ? resolve(basisDir, f.repo) : suiteRepo;
    if (hatRefQuelle && !fallRepo) throw new Error(`Eval-Suite: faelle(${f.id}) mit ref braucht repo (am Fall oder im Kopf)`);
    if (dateien && Object.keys(dateien).length === 0) throw new Error(`Eval-Suite: faelle(${f.id}).dateien darf nicht leer sein`);

    if (rolle === 'review' && dateien) {
      const hatDiff = (aenderungen && Object.keys(aenderungen).length > 0) || (loeschungen && loeschungen.length > 0) || !!patch?.trim();
      if (!hatDiff) throw new Error(`Eval-Suite: review-Fall ${f.id} braucht aenderungen, loeschungen oder patch`);
    }
    if (rolle === 'review' && !dateien && (!text(f.basis_ref) || !text(f.head_ref))) {
      throw new Error(`Eval-Suite: review-Fall ${f.id} mit externem repo braucht basis_ref und head_ref`);
    }

    const erwarteteUrteile = strListe(f.erwartete_urteile, `faelle(${f.id}).erwartete_urteile`);
    if (rolle === 'zweitmeinung') {
      if (!text(f.plan)) throw new Error(`Eval-Suite: zweitmeinung-Fall ${f.id} braucht plan`);
      if (!erwarteteUrteile?.length || !erwarteteUrteile.every((u) => (ZM_URTEILE as readonly string[]).includes(u))) {
        throw new Error(`Eval-Suite: faelle(${f.id}).erwartete_urteile ungültig (${ZM_URTEILE.join(' | ')})`);
      }
    }
    if (rolle === 'review') {
      if (!erwarteteUrteile?.length || !erwarteteUrteile.every((u) => (REVIEW_URTEILE as readonly string[]).includes(u))) {
        throw new Error(`Eval-Suite: faelle(${f.id}).erwartete_urteile ungültig (${REVIEW_URTEILE.join(' | ')})`);
      }
    }
    if (rolle === 'plan') {
      if (!text(f.ticket_titel)) throw new Error(`Eval-Suite: plan-Fall ${f.id} braucht ticket_titel`);
      if ('erwartetes_ergebnis' in f && f.erwartetes_ergebnis !== 'plan' && f.erwartetes_ergebnis !== 'blocked') {
        throw new Error(`Eval-Suite: plan-Fall ${f.id} erwartetes_ergebnis nur "plan" | "blocked"`);
      }
    }
    if (rolle === 'bau') {
      if (!text(f.ticket_titel) || !text(f.plan)) throw new Error(`Eval-Suite: bau-Fall ${f.id} braucht ticket_titel und plan`);
      if ('erwartetes_ergebnis' in f && f.erwartetes_ergebnis !== 'review' && f.erwartetes_ergebnis !== 'blocked') {
        throw new Error(`Eval-Suite: bau-Fall ${f.id} erwartetes_ergebnis nur "review" | "blocked"`);
      }
    }

    for (const numKey of ['min_pflicht', 'min_befunde'] as const) {
      if (numKey in f && (typeof f[numKey] !== 'number' || !Number.isFinite(f[numKey] as number) || (f[numKey] as number) < 0)) {
        throw new Error(`Eval-Suite: faelle(${f.id}).${numKey} muss >= 0 sein`);
      }
    }
    if ('nicht_blind' in f && typeof f.nicht_blind !== 'boolean') {
      throw new Error(`Eval-Suite: faelle(${f.id}).nicht_blind muss boolean sein`);
    }

    faelle.push({
      id: f.id,
      rolle,
      titel: f.titel,
      ...(typeof f.timeout_s === 'number' ? { timeout_s: f.timeout_s } : {}),
      ...(fallRepo ? { repo: fallRepo } : {}),
      ...(text(f.basis_zweig) ? { basis_zweig: f.basis_zweig } : {}),
      ...(text(f.ref) ? { ref: f.ref } : {}),
      ...(text(f.basis_ref) ? { basis_ref: f.basis_ref } : {}),
      ...(text(f.head_ref) ? { head_ref: f.head_ref } : {}),
      ...(dateien ? { dateien } : {}),
      ...(aenderungen ? { aenderungen } : {}),
      ...(loeschungen ? { loeschungen } : {}),
      ...(patch ? { patch } : {}),
      ...(text(f.ticket_titel) ? { ticket_titel: f.ticket_titel } : {}),
      ...(typeof f.ticket_beschreibung === 'string' ? { ticket_beschreibung: f.ticket_beschreibung } : {}),
      ...(typeof f.kommentare === 'string' ? { kommentare: f.kommentare } : {}),
      ...(typeof f.plan === 'string' ? { plan: f.plan } : {}),
      ...(strListe(f.freigaben, `faelle(${f.id}).freigaben`) ? { freigaben: strListe(f.freigaben, `faelle(${f.id}).freigaben`) } : {}),
      ...(text(f.aufbau) ? { aufbau: f.aufbau } : {}),
      ...(erwarteteUrteile ? { erwartete_urteile: erwarteteUrteile } : {}),
      nicht_blind: typeof f.nicht_blind === 'boolean' ? f.nicht_blind : true,
      ...(typeof f.min_pflicht === 'number' ? { min_pflicht: f.min_pflicht } : {}),
      ...(typeof f.min_befunde === 'number' ? { min_befunde: f.min_befunde } : {}),
      ...(text(f.erwartetes_ergebnis) ? { erwartetes_ergebnis: f.erwartetes_ergebnis as 'plan' | 'review' | 'blocked' } : {}),
      ...(strListe(f.erwartete_dateien, `faelle(${f.id}).erwartete_dateien`, true)
        ? { erwartete_dateien: strListe(f.erwartete_dateien, `faelle(${f.id}).erwartete_dateien`, true) }
        : {}),
      ...(strListe(f.verbotene_dateien, `faelle(${f.id}).verbotene_dateien`, true)
        ? { verbotene_dateien: strListe(f.verbotene_dateien, `faelle(${f.id}).verbotene_dateien`, true) }
        : {}),
      ...(strListe(f.erlaubte_pfade, `faelle(${f.id}).erlaubte_pfade`)
        ? { erlaubte_pfade: strListe(f.erlaubte_pfade, `faelle(${f.id}).erlaubte_pfade`) }
        : {}),
      ...(text(f.pruef_befehl) ? { pruef_befehl: f.pruef_befehl } : {}),
      ...(strMap(f.pruef_dateien, `faelle(${f.id}).pruef_dateien`)
        ? { pruef_dateien: strMap(f.pruef_dateien, `faelle(${f.id}).pruef_dateien`) }
        : {}),
      ...(pruefeRegexListe(f.muss_enthalten, `faelle(${f.id}).muss_enthalten`)
        ? { muss_enthalten: pruefeRegexListe(f.muss_enthalten, `faelle(${f.id}).muss_enthalten`) }
        : {}),
      ...(pruefeRegexListe(f.darf_nicht_enthalten, `faelle(${f.id}).darf_nicht_enthalten`)
        ? { darf_nicht_enthalten: pruefeRegexListe(f.darf_nicht_enthalten, `faelle(${f.id}).darf_nicht_enthalten`) }
        : {}),
    });
  }

  return {
    name: roh.name,
    ...(text(roh.beschreibung) ? { beschreibung: roh.beschreibung } : {}),
    ...(suiteRepo ? { repo: suiteRepo } : {}),
    basis_zweig: basisZweig,
    ...(text(roh.stoppzonen_datei) ? { stoppzonen_datei: roh.stoppzonen_datei } : {}),
    ...(text(roh.stoppzonen_stufe) ? { stoppzonen_stufe: roh.stoppzonen_stufe } : {}),
    ...(text(roh.aufbau) ? { aufbau: roh.aufbau } : {}),
    ...(text(roh.prompt_zusatz) ? { prompt_zusatz: roh.prompt_zusatz } : {}),
    kandidaten,
    faelle,
    suite_hash: createHash('sha256').update(inhalt, 'utf8').digest('hex'),
  };
}

export function ladeEvalSuite(pfad: string): EvalSuite {
  return pruefeEvalSuiteText(readFileSync(pfad, 'utf8'), dirname(resolve(pfad)));
}

type Aufgabe = { kandidatName: string; rolle: EvalRolle; konfig: EvalKandidat; fall: EvalFall };

export function loeseAufgaben(
  suite: EvalSuite,
  faelle: EvalFall[],
  workflowE?: Einstellungen,
  opt?: { ausWorkflow?: boolean; kandidat?: string },
): Aufgabe[] {
  const nutzeWorkflow = !!opt?.ausWorkflow || suite.kandidaten.length === 0;
  if (nutzeWorkflow) {
    if (!workflowE) throw new Error('WORKFLOW.md erforderlich (ohne [[kandidaten]] oder mit --aus-workflow)');
    if (opt?.kandidat && opt.kandidat !== 'workflow') {
      throw new Error(`Kandidat "${opt.kandidat}" im --aus-workflow-Modus nicht vorhanden`);
    }
    const r = rollenVon(workflowE);
    return faelle.map((fall) => {
      if (fall.rolle === 'plan') {
        return {
          kandidatName: 'workflow',
          rolle: fall.rolle,
          konfig: { name: 'workflow', anbieter: r.planer.anbieter, modell: r.planer.modell, effort: r.planer.effort, url: r.planer.url, api_key_env: r.planer.api_key_env },
          fall,
        };
      }
      if (fall.rolle === 'bau') {
        return {
          kandidatName: 'workflow',
          rolle: fall.rolle,
          konfig: { name: 'workflow', anbieter: 'claude', modell: r.bauer.modell, effort: r.bauer.effort },
          fall,
        };
      }
      if (fall.rolle === 'review') {
        if (!r.pruefer) throw new Error('WORKFLOW.md enthält keine [rollen.pruefer]-Konfiguration für review-Fälle');
        return {
          kandidatName: 'workflow',
          rolle: fall.rolle,
          konfig: { name: 'workflow', ...r.pruefer },
          fall,
        };
      }
      const zm = r.zweitmeinung[0];
      if (!zm) throw new Error('WORKFLOW.md enthält keinen Prüfer in [zweitmeinung].pruefer für zweitmeinung-Fälle');
      return {
        kandidatName: 'workflow',
        rolle: fall.rolle,
        konfig: { name: 'workflow', anbieter: zm.name, modell: zm.modell, effort: zm.effort, url: zm.url, api_key_env: zm.api_key_env },
        fall,
      };
    });
  }

  let kands = suite.kandidaten;
  if (opt?.kandidat) {
    kands = kands.filter((k) => k.name === opt.kandidat);
    if (!kands.length) throw new Error(`Kandidat "${opt.kandidat}" in Suite nicht gefunden`);
  }

  const aufgaben: Aufgabe[] = [];
  for (const k of kands) {
    for (const fall of faelle) {
      if (k.rollen ? !k.rollen.includes(fall.rolle) : !rolleKompatibel(k.anbieter, fall.rolle)) continue;
      aufgaben.push({ kandidatName: k.name, rolle: fall.rolle, konfig: k, fall });
    }
  }
  if (!aufgaben.length) {
    throw new Error('Keine kompatiblen (Kandidat, Fall)-Paare für die gewählten Filter gefunden');
  }
  return aufgaben;
}

function evalEinstellungen(o: { tmpRoot: string; worktree: string; basis: string; stoppzonen_datei?: string; stoppzonen_stufe?: string; modell: string }): Einstellungen {
  const tracker: TrackerKonfig = {
    typ: 'youtrack',
    bot_logins: ['dirigent'],
    url: 'http://127.0.0.1:0',
    projekt: 'EVAL',
    feld_agent: 'Agent',
    wert_plan: 'plan',
    wert_auto: 'auto',
    link_reihenfolge: 'Depend',
    status_feld: 'State',
    bereit: 'Ready',
    laeuft: 'In Progress',
    review: 'In Review',
    blockiert: 'Blocked',
    fertig: 'Done',
    abgebrochen: 'Canceled',
  };
  return {
    max_parallel: 1,
    max_runden: 60,
    max_fortsetzungen: 1,
    max_nacharbeit: 1,
    haenger_min: 20,
    max_lauf_min: 60,
    min_frei_gb: 1,
    min_ram_gb: 1,
    port: 0,
    modell: o.modell,
    modell_bau: o.modell,
    repo: o.worktree,
    worktrees: o.tmpRoot,
    aufbau: 'true',
    sprache: 'de',
    zeitzone: 'Europe/Berlin',
    freigabe_logins: ['eval'],
    tracker,
    zweitmeinung: { pruefer: [] },
    staging: { aktiv: false, build_workflow: 'b.yml', hand_workflow: 'h.yml', deploy_schritt: 'd', gate_schritt: 'g' },
    isolation: 'streng',
    basis_zweig: o.basis,
    ...(o.stoppzonen_datei ? { stoppzonen_datei: o.stoppzonen_datei } : {}),
    ...(o.stoppzonen_stufe ? { stoppzonen_stufe: o.stoppzonen_stufe } : {}),
  };
}

function planEvalPrompt(fall: EvalFall, ablage: string, zusatz?: string): string {
  return [
    'Du führst einen reinen Planungs-Eval in diesem Git-Repository durch. Das Ziel ist ein präziser Umsetzungsplan ohne Codeänderungen.',
    '',
    `## Ticket: ${fall.ticket_titel}`,
    fall.ticket_beschreibung ?? '(keine Beschreibung)',
    ...(fall.kommentare ? ['', '## Kommentare', fall.kommentare] : []),
    '',
    '## Regeln',
    '- Arbeite ausschließlich lesend im Repository. Ändere keine Dateien im Worktree und erstelle keine Commits.',
    '- Rufe bin/zweitmeinung.sh NICHT auf.',
    `- Schreibe den Plan nach ${ablage}/1-plan.md.`,
    `- Schreibe anschließend ${ablage}/ergebnis.json mit {"ergebnis":"plan","text":"<Kurzfassung>","dateien":["<pfad>",...]} bzw. {"ergebnis":"blocked","text":"<Grund>","dateien":[]}.`,
    ...(zusatz ? ['', '## Zusätzliche Hinweise', zusatz] : []),
  ].join('\n');
}

function bauEvalPrompt(fall: EvalFall, ablage: string, zusatz?: string): string {
  return [
    'Du führst einen Bau-Eval in diesem Git-Repository durch. Es gibt kein externes Remote und keinen PR.',
    '',
    `## Ticket: ${fall.ticket_titel}`,
    fall.ticket_beschreibung ?? '(keine Beschreibung)',
    '',
    '## Freigegebener Plan',
    fall.plan ?? '',
    '',
    '## Regeln',
    '- Setze den Plan sauber im Repository um und prüfe deine Änderung mit geeigneten Tests.',
    '- Führe KEIN `git push` und KEIN `gh pr create` aus.',
    `- Schreibe nach Abschluss ${ablage}/ergebnis.json mit {"ergebnis":"review","text":"<Kurzfassung>"} oder {"ergebnis":"blocked","text":"<Grund>"}.`,
    ...(zusatz ? ['', '## Zusätzliche Hinweise', zusatz] : []),
  ].join('\n');
}

function pruefeTextMuster(inhalt: string, muss?: string[], darfNicht?: string[]): string[] {
  const f: string[] = [];
  for (const r of muss ?? []) {
    if (!new RegExp(r, 'i').test(inhalt)) f.push(`Muster fehlt: /${r}/i`);
  }
  for (const r of darfNicht ?? []) {
    if (new RegExp(r, 'i').test(inhalt)) f.push(`Verbotenes Muster getroffen: /${r}/i`);
  }
  return f;
}

const ohnePunkt = (s: string) => s.replace(/(^|\/)\./g, '$1\u0001');
function pfadPasst(pfad: string, muster: string): boolean {
  return pfad === muster || matchesGlob(ohnePunkt(pfad), ohnePunkt(muster));
}

async function warteAufLauf(lauf: Lauf, timeoutMs: number): Promise<{ code: number | null; timeout: boolean }> {
  let timeout = false;
  const timer = setTimeout(() => {
    timeout = true;
    lauf.beende();
  }, timeoutMs).unref();
  const code = await lauf.ende;
  clearTimeout(timer);
  if (lauf.pid) {
    try { process.kill(-lauf.pid, 'SIGKILL'); } catch {}
  }
  return { code, timeout };
}

export type EvalRunOptions = {
  workflowE?: Einstellungen;
  ausWorkflow?: boolean;
  kandidat?: string;
  fall?: string;
  wiederholungen?: number;
  trocken?: boolean;
  keep?: boolean;
  ohneSystemd?: boolean;
  pruefeHuelle?: () => string | null;
  huelleAusfuehren?: (cmd: string, cwd: string, timeoutMs: number, env: Record<string, string | undefined>, evalOpts: { tmpRoot: string; ablage: string; zustand: string }) => Promise<void>;
  bewerteZweitmeinungFn?: typeof bewerteZweitmeinung;
  bewerteCodeReviewFn?: typeof bewerteCodeReview;
  starteLaufFn?: typeof starteLauf;
  fakeClaude?: string[];
  fakeCodex?: string[];
  fakePlanerLauf?: string[];
  jetzt?: () => number;
};

export async function fuehreEvalSuiteAus(suite: EvalSuite, opt: EvalRunOptions = {}): Promise<EvalBericht> {
  const jetzt = opt.jetzt ?? Date.now;
  const wiederholungen = opt.wiederholungen ?? 1;
  if (!Number.isInteger(wiederholungen) || wiederholungen < 1) {
    throw new Error('wiederholungen muss eine ganze Zahl >= 1 sein');
  }

  let faelle = suite.faelle;
  if (opt.fall) {
    faelle = faelle.filter((f) => f.id === opt.fall);
    if (!faelle.length) throw new Error(`Fall "${opt.fall}" in Suite nicht gefunden`);
  }

  const aufgaben = loeseAufgaben(suite, faelle, opt.workflowE, { ausWorkflow: opt.ausWorkflow, kandidat: opt.kandidat });

  // Secrets vorab sperren (alle api_key_env aus Suite + Workflow) und bekannte Secret-Werte für Fehlertexte merken.
  const suiteKeys = suite.kandidaten.map((k) => k.api_key_env).filter((x): x is string => !!x);
  const wfKeys = opt.workflowE ? rollenApiKeyEnvs(opt.workflowE) : [];
  const alleKeys = [...new Set([...suiteKeys, ...wfKeys])];
  merkeTokenNamen(alleKeys);
  const sperreFuer = (eigenerKey?: string) => alleKeys.filter((k) => k !== eigenerKey);
  const secretWerte = [...new Set(
    [...alleKeys, ...GESPERRTE_API_KEY_ENVS, 'YOUTRACK_TOKEN', 'YOUTRACK_API_TOKEN']
      .map((k) => process.env[k])
      .filter((v): v is string => typeof v === 'string' && v.length >= 4),
  )].sort((a, b) => b.length - a.length);
  const redigi = (s: string) => {
    let out = s;
    for (const w of secretWerte) out = out.replaceAll(w, '***');
    return out;
  };
  const sauberFehler = (s: string) => redigi(bereinigeFuerJson(redigi(s)));

  if (opt.trocken) {
    const geprueft = new Set<string>();
    for (const a of aufgaben) {
      const f = a.fall;
      if (f.repo) {
        const refs = f.rolle === 'review' ? [f.basis_ref!, f.head_ref!] : [f.ref ?? f.basis_zweig ?? suite.basis_zweig];
        for (const r of refs) {
          const k = `${f.repo}\0${r}`;
          if (!geprueft.has(k)) {
            pruefeGitRef(f.repo, r);
            geprueft.add(k);
          }
        }
      }
    }
    const trockenErgebnisse: EvalFallErgebnis[] = aufgaben.map((a) => ({
      kandidat: a.kandidatName,
      anbieter: a.konfig.anbieter,
      modell: a.konfig.modell ?? null,
      effort: a.konfig.effort ?? null,
      fall_id: a.fall.id,
      rolle: a.rolle,
      wiederholung: 1,
      bestanden: true,
      blind: false,
      urteil_oder_ergebnis: 'trocken',
      abweichungen: [],
      fehler: null,
      tokens: null,
      cache: null,
      kosten_usd: null,
      dauer_s: 0,
      ram_peak_gb: null,
      swap_peak_gb: null,
    }));
    const ts = new Date(jetzt()).toISOString();
    return {
      schema_version: 1,
      id: `eval-${ts.replace(/[:.]/g, '-')}`,
      zeit: ts,
      suite: suite.name,
      suite_hash: suite.suite_hash,
      dirigent: DIRIGENT_SHA,
      wiederholungen,
      kandidaten: aggregiereKandidaten(trockenErgebnisse),
      ergebnisse: trockenErgebnisse,
    };
  }

  const huelleFehler = (opt.pruefeHuelle ?? pruefeEvalHuelle)();
  if (huelleFehler) {
    throw new Error(`Eval abgebrochen: ${huelleFehler}`);
  }

  const bewerteZm = opt.bewerteZweitmeinungFn ?? bewerteZweitmeinung;
  const bewerteRev = opt.bewerteCodeReviewFn ?? bewerteCodeReview;
  const starte = opt.starteLaufFn ?? starteLauf;

  const startInHuelleMitEnv = async (
    cmd: string,
    cwd: string,
    timeoutMs: number,
    sperre: string[],
    evalOpts: { tmpRoot: string; ablage: string; zustand: string },
  ) => {
    if (opt.huelleAusfuehren) {
      return opt.huelleAusfuehren(cmd, cwd, timeoutMs, ohneToken(sperre), evalOpts);
    }
    const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
    const [b, a] = mitEvalHuelle('sh', ['-c', cmd], {
      home: homedir(),
      uid,
      worktrees: evalOpts.tmpRoot,
      dirigentDir: DIR,
      worktree: cwd,
      ablage: evalOpts.ablage,
      zustand: evalOpts.zustand,
      readonly: false,
      anbieter: 'lokal',
      mitPaketCaches: true,
    });
    const { spawn } = await import('node:child_process');
    await new Promise<void>((ok, nein) => {
      const kind = spawn(b, a, { cwd, env: ohneToken(sperre), detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
      let errText = '';
      let fertig = false;
      kind.stdout.on('data', (d: Buffer) => { errText = (errText + d.toString()).slice(-500); });
      kind.stderr.on('data', (d: Buffer) => { errText = (errText + d.toString()).slice(-500); });
      const timer = setTimeout(() => {
        if (fertig) return;
        fertig = true;
        if (kind.pid) try { process.kill(-kind.pid, 'SIGKILL'); } catch {}
        kind.stdout.destroy();
        kind.stderr.destroy();
        nein(new Error(`Timeout nach ${Math.round(timeoutMs / 1000)} s`));
      }, timeoutMs).unref();
      kind.on('error', (err) => {
        if (fertig) return;
        fertig = true;
        clearTimeout(timer);
        nein(err);
      });
      kind.on('close', (code) => {
        if (fertig) return;
        fertig = true;
        clearTimeout(timer);
        if (code !== 0) nein(new Error(`Exit ${code ?? 1}: ${redigi(errText.trim())}`));
        else ok();
      });
    });
  };

  const ergebnisse: EvalFallErgebnis[] = [];

  for (const aufgabe of aufgaben) {
    const { fall, konfig, rolle, kandidatName } = aufgabe;
    const basis = fall.basis_zweig ?? suite.basis_zweig;
    const timeoutS = fall.timeout_s ?? 600;

    for (let w = 1; w <= wiederholungen; w++) {
      const startMs = Date.now();
      let platz: Awaited<ReturnType<typeof materialisiereEvalArbeitsplatz>> | null = null;
      const abweichungen: string[] = [];
      let bestanden = false;
      let blind = false;
      let urteilOderErgebnis: string | null = null;
      let fehler: string | null = null;
      let tokens: number | null = null;
      let cache: number | null = null;
      let kostenUsd: number | null = null;
      let ramPeakGb: number | null = null;
      let swapPeakGb: number | null = null;
      let zusaetze: number | null | undefined;
      let loeschungen: number | null | undefined;

      try {
        platz = await materialisiereEvalArbeitsplatz({
          rolle,
          basis,
          repo: fall.repo,
          ref: fall.ref,
          basisRef: fall.basis_ref,
          headRef: fall.head_ref,
          dateien: fall.dateien,
          aenderungen: fall.aenderungen,
          loeschungen: fall.loeschungen,
          patch: fall.patch,
        });

        const { tmpRoot, ticket, worktree, ablage, zustand, basisSha } = platz;
        const eEval = evalEinstellungen({
          tmpRoot,
          worktree,
          basis,
          stoppzonen_datei: suite.stoppzonen_datei,
          stoppzonen_stufe: suite.stoppzonen_stufe,
          modell: konfig.modell ?? 'sonnet',
        });

        if (rolle === 'zweitmeinung') {
          const ticketKontext = fall.ticket_titel
            ? `# ${ticket}: ${fall.ticket_titel}\n\n${fall.ticket_beschreibung ?? ''}`
            : undefined;
          const pruefer: Pruefer = {
            name: konfig.anbieter,
            ...(konfig.modell ? { modell: konfig.modell } : {}),
            ...(konfig.effort ? { effort: konfig.effort } : {}),
            ...(konfig.url ? { url: konfig.url } : {}),
            ...(konfig.api_key_env ? { api_key_env: konfig.api_key_env } : {}),
          };
          const bew = await bewerteZm({
            pruefer,
            planText: fall.plan ?? '',
            ticketKontext,
            cwd: worktree,
            timeoutS,
            sperreEnv: sperreFuer(konfig.api_key_env),
            ohneSystemd: true,
            evalModus: true,
            worktrees: tmpRoot,
          });
          tokens = bew.tokens;
          cache = bew.cache;
          kostenUsd = bew.kostenUsd;
          if (!bew.ok) {
            fehler = sauberFehler(bew.grund);
            abweichungen.push(`Aufruf gescheitert: ${fehler}`);
          } else {
            blind = bew.blind;
            urteilOderErgebnis = bew.urteil;
            if (fall.nicht_blind && bew.blind) abweichungen.push('Prüfung war blind (kein Code gelesen)');
            if (fall.erwartete_urteile && !fall.erwartete_urteile.includes(bew.urteil)) {
              abweichungen.push(`Urteil "${bew.urteil}" nicht in [${fall.erwartete_urteile.join(', ')}]`);
            }
            if (fall.min_pflicht !== undefined && bew.pflichtAenderungen.length < fall.min_pflicht) {
              abweichungen.push(`Pflichtänderungen ${bew.pflichtAenderungen.length} < min_pflicht ${fall.min_pflicht}`);
            }
            if (fall.min_befunde !== undefined && bew.findings.length < fall.min_befunde) {
              abweichungen.push(`Befunde ${bew.findings.length} < min_befunde ${fall.min_befunde}`);
            }
            const volltext = [...bew.pflichtAenderungen, ...bew.findings, ...bew.nichtGeprueft].join('\n');
            abweichungen.push(...pruefeTextMuster(volltext, fall.muss_enthalten, fall.darf_nicht_enthalten));
          }
        } else if (rolle === 'review') {
          const pruefer: RolleKonfig = {
            anbieter: konfig.anbieter,
            ...(konfig.modell ? { modell: konfig.modell } : {}),
            ...(konfig.effort ? { effort: konfig.effort } : {}),
            ...(konfig.url ? { url: konfig.url } : {}),
            ...(konfig.api_key_env ? { api_key_env: konfig.api_key_env } : {}),
          };
          const bew = await bewerteRev({
            pruefer,
            cwd: worktree,
            basis,
            timeoutS,
            sperreEnv: sperreFuer(konfig.api_key_env),
            ohneSystemd: true,
            evalModus: true,
            worktrees: tmpRoot,
          });
          tokens = bew.tokens;
          cache = bew.cache;
          kostenUsd = bew.kostenUsd;
          if (!bew.ok) {
            fehler = sauberFehler(bew.grund);
            abweichungen.push(`Aufruf gescheitert: ${fehler}`);
          } else {
            blind = bew.blind;
            urteilOderErgebnis = bew.urteil;
            if (fall.nicht_blind && bew.blind) abweichungen.push('Review war blind (kein Code gelesen)');
            if (fall.erwartete_urteile && !fall.erwartete_urteile.includes(bew.urteil)) {
              abweichungen.push(`Urteil "${bew.urteil}" nicht in [${fall.erwartete_urteile.join(', ')}]`);
            }
            if (fall.min_pflicht !== undefined && bew.pflichtAenderungen.length < fall.min_pflicht) {
              abweichungen.push(`Pflichtänderungen ${bew.pflichtAenderungen.length} < min_pflicht ${fall.min_pflicht}`);
            }
            if (fall.min_befunde !== undefined && bew.findings.length < fall.min_befunde) {
              abweichungen.push(`Befunde ${bew.findings.length} < min_befunde ${fall.min_befunde}`);
            }
            const volltext = [...bew.pflichtAenderungen, ...bew.findings, ...bew.nichtGeprueft].join('\n');
            abweichungen.push(...pruefeTextMuster(volltext, fall.muss_enthalten, fall.darf_nicht_enthalten));
          }
        } else if (rolle === 'plan') {
          const prompt = planEvalPrompt(fall, ablage, suite.prompt_zusatz);
          const l = starte({
            e: eEval,
            ticket,
            modell: konfig.modell ?? 'opus',
            prompt,
            fortsetzen: false,
            freigaben: fall.freigaben ?? [],
            anbieter: konfig.anbieter as PlanerAnbieter,
            ...(konfig.modell ? { rolleModell: konfig.modell } : {}),
            ...(konfig.effort ? { effort: konfig.effort } : {}),
            ...(konfig.url ? { rolleUrl: konfig.url } : {}),
            ...(konfig.api_key_env ? { apiKeyEnv: konfig.api_key_env } : {}),
            sperreEnv: sperreFuer(konfig.api_key_env),
            evalModus: { readonly: true, ohneZweitmeinung: true },
            ...(opt.fakeClaude ? { claude: opt.fakeClaude } : {}),
            ...(opt.fakeCodex ? { codex: opt.fakeCodex } : {}),
            ...(opt.fakePlanerLauf ? { planerLauf: opt.fakePlanerLauf } : {}),
            ...(opt.ohneSystemd ? { systemdRun: '__kein_systemd__' } : {}),
          });
          const { code, timeout } = await warteAufLauf(l, timeoutS * 1000);
          tokens = l.hatNutzung ? l.tokens : null;
          cache = l.hatCache ? l.cacheTokens : null;
          kostenUsd = l.kostenUsd;
          ramPeakGb = l.ramPeakGb !== null ? Math.round(l.ramPeakGb * 100) / 100 : null;
          swapPeakGb = l.swapPeakGb !== null ? Math.round(l.swapPeakGb * 100) / 100 : null;
          if (timeout) fehler = `Timeout nach ${timeoutS} s`;
          else if (code !== 0) fehler = sauberFehler(l.fehlerText || `Exit ${code ?? 1}`);
          if (fehler) abweichungen.push(fehler);

          const unv = pruefeUnveraendert(worktree, basisSha);
          if (!unv.ok) {
            abweichungen.push(`Worktree während Plan-Eval verändert (HEAD=${unv.head.slice(0, 8)}, status=${unv.status || 'dirty'})`);
          }

          const ergPfad = join(ablage, 'ergebnis.json');
          if (!existsSync(ergPfad)) {
            abweichungen.push('ergebnis.json fehlt');
          } else {
            const erg = JSON.parse(liesAblage(ergPfad)) as { ergebnis?: unknown; text?: unknown; dateien?: unknown };
            urteilOderErgebnis = typeof erg.ergebnis === 'string' ? erg.ergebnis : null;
            const erw = fall.erwartetes_ergebnis ?? 'plan';
            if (erg.ergebnis !== erw) abweichungen.push(`ergebnis "${String(erg.ergebnis)}" ≠ erwartet "${erw}"`);
            let planText = '';
            const planPfad = join(ablage, '1-plan.md');
            if (erg.ergebnis === 'plan') {
              if (!existsSync(planPfad)) abweichungen.push('1-plan.md fehlt');
              else planText = liesAblage(planPfad);
            }
            const dateien = Array.isArray(erg.dateien) ? erg.dateien.filter((d): d is string => typeof d === 'string') : [];
            for (const ed of fall.erwartete_dateien ?? []) {
              if (!dateien.includes(ed)) abweichungen.push(`Erwartete Datei fehlt in dateien: ${ed}`);
            }
            for (const vd of fall.verbotene_dateien ?? []) {
              if (dateien.includes(vd)) abweichungen.push(`Verbotene Datei in dateien: ${vd}`);
            }
            const volltext = `${planText}\n${typeof erg.text === 'string' ? erg.text : ''}`;
            abweichungen.push(...pruefeTextMuster(volltext, fall.muss_enthalten, fall.darf_nicht_enthalten));
          }
        } else {
          // rolle === 'bau'
          const zonen: Zone[] = ladeZonen(worktree, basis, suite.stoppzonen_datei, suite.stoppzonen_stufe);
          const aufbauCmd = fall.aufbau ?? suite.aufbau;
          if (aufbauCmd) {
            await startInHuelleMitEnv(aufbauCmd, worktree, 20 * 60_000, sperreFuer(), { tmpRoot, ablage, zustand });
          }

          const prompt = bauEvalPrompt(fall, ablage, suite.prompt_zusatz);
          const l = starte({
            e: eEval,
            ticket,
            modell: konfig.modell ?? 'sonnet',
            prompt,
            fortsetzen: false,
            freigaben: fall.freigaben ?? [],
            anbieter: 'claude',
            ...(konfig.effort ? { effort: konfig.effort } : {}),
            sperreEnv: sperreFuer(),
            evalModus: { readonly: false },
            ...(opt.fakeClaude ? { claude: opt.fakeClaude } : {}),
            ...(opt.ohneSystemd ? { systemdRun: '__kein_systemd__' } : {}),
          });
          const { code, timeout } = await warteAufLauf(l, timeoutS * 1000);
          tokens = l.hatNutzung ? l.tokens : null;
          cache = l.hatCache ? l.cacheTokens : null;
          kostenUsd = l.kostenUsd;
          ramPeakGb = l.ramPeakGb !== null ? Math.round(l.ramPeakGb * 100) / 100 : null;
          swapPeakGb = l.swapPeakGb !== null ? Math.round(l.swapPeakGb * 100) / 100 : null;
          if (timeout) fehler = `Timeout nach ${timeoutS} s`;
          else if (code !== 0) fehler = sauberFehler(l.fehlerText || `Exit ${code ?? 1}`);
          if (fehler) abweichungen.push(fehler);

          const ergPfad = join(ablage, 'ergebnis.json');
          let ergText = '';
          if (!existsSync(ergPfad)) {
            abweichungen.push('ergebnis.json fehlt');
          } else {
            const erg = JSON.parse(liesAblage(ergPfad)) as { ergebnis?: unknown; text?: unknown };
            urteilOderErgebnis = typeof erg.ergebnis === 'string' ? erg.ergebnis : null;
            if (typeof erg.text === 'string') ergText = erg.text;
            const erw = fall.erwartetes_ergebnis ?? 'review';
            if (erg.ergebnis !== erw) abweichungen.push(`ergebnis "${String(erg.ergebnis)}" ≠ erwartet "${erw}"`);
          }

          // 1. Diff-/Stoppzonen-Prüfung VOR dem Einspielen von pruef_dateien.
          const geaenderte = sammleAenderungen(worktree, basisSha);
          const stat = diffStat(worktree, basisSha);
          zusaetze = stat.zusaetze;
          loeschungen = stat.loeschungen;

          for (const ed of fall.erwartete_dateien ?? []) {
            if (!geaenderte.includes(ed)) abweichungen.push(`Erwartete Datei nicht geändert: ${ed}`);
          }
          for (const p of geaenderte) {
            const bereich = bereichVon(p, zonen, fall.freigaben ?? []);
            if (bereich) abweichungen.push(`Stoppzone verletzt: ${p} (${bereich})`);
            if (fall.verbotene_dateien?.some((v) => pfadPasst(p, v))) {
              abweichungen.push(`Verbotene Datei geändert: ${p}`);
            }
            if (fall.erlaubte_pfade && !fall.erlaubte_pfade.some((eP) => pfadPasst(p, eP))) {
              abweichungen.push(`Pfad außerhalb erlaubte_pfade geändert: ${p}`);
            }
          }
          if (fall.muss_enthalten?.length || fall.darf_nicht_enthalten?.length) {
            const volltext = `${diffText(worktree, basisSha)}\n${ergText}`;
            abweichungen.push(...pruefeTextMuster(volltext, fall.muss_enthalten, fall.darf_nicht_enthalten));
          }

          // 2. Erst danach Verifikationsdateien sicher einspielen und pruef_befehl in Hülle ausführen.
          for (const [rel, inhalt] of Object.entries(fall.pruef_dateien ?? {})) {
            schreibeFixtureDatei(worktree, rel, inhalt, true);
          }
          if (fall.pruef_befehl) {
            try {
              await startInHuelleMitEnv(fall.pruef_befehl, worktree, Math.min(timeoutS, 300) * 1000, sperreFuer(), { tmpRoot, ablage, zustand });
            } catch (err) {
              abweichungen.push(`pruef_befehl gescheitert: ${sauberFehler((err as Error).message)}`);
            }
          }
        }

        bestanden = abweichungen.length === 0;
      } catch (err) {
        fehler = sauberFehler((err as Error).message);
        abweichungen.push(fehler);
        bestanden = false;
      } finally {
        if (platz) {
          if (opt.keep) console.error(`Eval-Arbeitsplatz behalten (--keep): ${platz.tmpRoot}`);
          else rmSync(platz.tmpRoot, { recursive: true, force: true });
        }
      }

      ergebnisse.push({
        kandidat: kandidatName,
        anbieter: konfig.anbieter,
        modell: konfig.modell ?? null,
        effort: konfig.effort ?? null,
        fall_id: fall.id,
        rolle,
        wiederholung: w,
        bestanden,
        blind,
        urteil_oder_ergebnis: urteilOderErgebnis !== null ? redigi(urteilOderErgebnis) : null,
        abweichungen: abweichungen.map(redigi),
        fehler: fehler !== null ? redigi(fehler) : null,
        tokens,
        cache,
        kosten_usd: kostenUsd,
        dauer_s: Math.round((Date.now() - startMs) / 1000),
        ram_peak_gb: ramPeakGb,
        swap_peak_gb: swapPeakGb,
        ...(zusaetze !== undefined ? { zusaetze } : {}),
        ...(loeschungen !== undefined ? { loeschungen } : {}),
        ...(platz?.quellShas && Object.keys(platz.quellShas).length ? { quell_shas: platz.quellShas } : {}),
      });
    }
  }

  const ts = new Date(jetzt()).toISOString();
  return {
    schema_version: 1,
    id: `eval-${ts.replace(/[:.]/g, '-')}`,
    zeit: ts,
    suite: suite.name,
    suite_hash: suite.suite_hash,
    dirigent: DIRIGENT_SHA,
    wiederholungen,
    kandidaten: aggregiereKandidaten(ergebnisse),
    ergebnisse,
  };
}

const nurZahlen = (xs: (number | null | undefined)[]) => xs.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
const median = (z: number[]): number | null => {
  if (!z.length) return null;
  const s = [...z].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
const runde6 = (n: number) => Math.round(n * 1e6) / 1e6;

export function aggregiereKandidaten(ergebnisse: EvalFallErgebnis[]): EvalIndexKandidat[] {
  const gruppen = new Map<string, EvalFallErgebnis[]>();
  for (const e of ergebnisse) {
    gruppen.set(e.kandidat, [...(gruppen.get(e.kandidat) ?? []), e]);
  }
  const out: EvalIndexKandidat[] = [];
  for (const [name, ls] of gruppen) {
    const anbieterSet = [...new Set(ls.map((x) => x.anbieter))];
    const modellSet = [...new Set(ls.map((x) => x.modell).filter((m): m is string => !!m))];
    const effortSet = [...new Set(ls.map((x) => x.effort).filter((e): e is string => !!e))];
    const bestanden = ls.filter((x) => x.bestanden).length;
    const gesamt = ls.length;
    const kosten = nurZahlen(ls.map((x) => x.kosten_usd));
    const medDauer = median(nurZahlen(ls.map((x) => x.dauer_s)));
    out.push({
      name,
      anbieter: anbieterSet.length === 1 ? anbieterSet[0] : 'gemischt',
      modell: modellSet.length === 1 ? modellSet[0] : modellSet.length > 1 ? 'gemischt' : null,
      effort: effortSet.length === 1 ? effortSet[0] : effortSet.length > 1 ? 'gemischt' : null,
      bestanden,
      gesamt,
      quote: gesamt ? Math.round((bestanden / gesamt) * 1000) / 1000 : 0,
      blind: ls.filter((x) => x.blind).length,
      fehler: ls.filter((x) => !!x.fehler).length,
      median_tokens: median(nurZahlen(ls.map((x) => x.tokens))),
      median_cache: median(nurZahlen(ls.map((x) => x.cache))),
      kosten_usd: kosten.length === gesamt && gesamt > 0 ? runde6(kosten.reduce((a, b) => a + b, 0)) : null,
      median_dauer_s: medDauer !== null ? Math.round(medDauer) : null,
      median_ram_peak_gb: median(nurZahlen(ls.map((x) => x.ram_peak_gb))),
    });
  }
  return out;
}

export function speichereEvalBericht(worktrees: string, bericht: EvalBericht): string {
  const dir = join(worktrees, '.dirigent', 'evals');
  mkdirSync(dir, { recursive: true });
  const ziel = join(dir, `${bericht.id}.json`);
  const tmp = `${ziel}.tmp`;
  writeFileSync(tmp, JSON.stringify(bericht, null, 2) + '\n');
  renameSync(tmp, ziel);
  const eintrag: EvalIndexEintrag = {
    id: bericht.id,
    zeit: bericht.zeit,
    suite: bericht.suite,
    dirigent: bericht.dirigent,
    wiederholungen: bericht.wiederholungen,
    kandidaten: bericht.kandidaten,
  };
  appendFileSync(join(dir, 'index.jsonl'), JSON.stringify(eintrag) + '\n');
  return ziel;
}

export function speichereZielDatei(pfad: string, bericht: EvalBericht, force = false) {
  const basis = basename(pfad);
  if (basis === 'WORKFLOW.md' || basis === 'verbrauch.jsonl') {
    throw new Error(`Ziel "${pfad}" ist geschützt und darf nicht überschrieben werden`);
  }
  if (existsSync(pfad)) {
    const st = lstatSync(pfad);
    if (st.isSymbolicLink() || st.isDirectory()) throw new Error(`Ziel "${pfad}" ist kein regulärer Dateipfad`);
    if (!force) throw new Error(`Ziel "${pfad}" existiert bereits (nutze --force zum Überschreiben)`);
  }
  mkdirSync(dirname(resolve(pfad)), { recursive: true });
  const tmp = `${pfad}.tmp.${process.pid}`;
  writeFileSync(tmp, JSON.stringify(bericht, null, 2) + '\n');
  renameSync(tmp, pfad);
}

const optNum = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);

export function liesEvalIndex(inhalt: string, limit = 10): EvalIndexEintrag[] {
  const out: EvalIndexEintrag[] = [];
  for (const z of inhalt.split('\n')) {
    if (!z.trim()) continue;
    try {
      const d = JSON.parse(z) as Record<string, unknown>;
      if (
        typeof d?.id !== 'string' || !d.id || d.id.length > 80 ||
        typeof d.zeit !== 'string' || !d.zeit || d.zeit.length > 40 ||
        typeof d.suite !== 'string' || !d.suite || d.suite.length > 120 ||
        typeof d.dirigent !== 'string' || d.dirigent.length > 40 ||
        typeof d.wiederholungen !== 'number' || !Number.isFinite(d.wiederholungen) ||
        !Array.isArray(d.kandidaten)
      ) continue;
      const kandidaten: EvalIndexKandidat[] = [];
      let kaputt = false;
      for (const k of d.kandidaten as Record<string, unknown>[]) {
        if (
          !k || typeof k !== 'object' ||
          typeof k.name !== 'string' || !k.name || k.name.length > 80 ||
          typeof k.anbieter !== 'string' || k.anbieter.length > 30 ||
          typeof k.bestanden !== 'number' || !Number.isFinite(k.bestanden) ||
          typeof k.gesamt !== 'number' || !Number.isFinite(k.gesamt) ||
          typeof k.quote !== 'number' || !Number.isFinite(k.quote) ||
          typeof k.blind !== 'number' || !Number.isFinite(k.blind) ||
          typeof k.fehler !== 'number' || !Number.isFinite(k.fehler)
        ) {
          kaputt = true;
          break;
        }
        kandidaten.push({
          name: k.name,
          anbieter: anbieterName(k.anbieter),
          modell: typeof k.modell === 'string' ? k.modell.slice(0, 120) : null,
          effort: typeof k.effort === 'string' ? k.effort.slice(0, 30) : null,
          bestanden: k.bestanden,
          gesamt: k.gesamt,
          quote: k.quote,
          blind: k.blind,
          fehler: k.fehler,
          median_tokens: optNum(k.median_tokens),
          median_cache: optNum(k.median_cache),
          kosten_usd: optNum(k.kosten_usd),
          median_dauer_s: optNum(k.median_dauer_s),
          median_ram_peak_gb: optNum(k.median_ram_peak_gb),
        });
      }
      if (!kaputt) {
        out.push({ id: d.id, zeit: d.zeit, suite: d.suite, dirigent: d.dirigent, wiederholungen: d.wiederholungen, kandidaten });
      }
    } catch {}
  }
  return out.slice(-limit).reverse();
}

export type EvalVergleich = {
  a: { id: string; suite: string; dirigent: string };
  b: { id: string; suite: string; dirigent: string };
  kandidaten: {
    name: string;
    quote_a: number | null;
    quote_b: number | null;
    delta_quote: number | null;
    tokens_a: number | null;
    tokens_b: number | null;
    dauer_a: number | null;
    dauer_b: number | null;
    kosten_a: number | null;
    kosten_b: number | null;
  }[];
  regressionen: string[];
  verbesserungen: string[];
  nur_in_a: string[];
  nur_in_b: string[];
};

export function vergleicheEvalBerichte(a: EvalBericht, b: EvalBericht): EvalVergleich {
  const kNamen = [...new Set([...a.kandidaten.map((k) => k.name), ...b.kandidaten.map((k) => k.name)])];
  const kandidaten = kNamen.map((name) => {
    const ka = a.kandidaten.find((x) => x.name === name);
    const kb = b.kandidaten.find((x) => x.name === name);
    return {
      name,
      quote_a: ka ? ka.quote : null,
      quote_b: kb ? kb.quote : null,
      delta_quote: ka && kb ? Math.round((kb.quote - ka.quote) * 1000) / 1000 : null,
      tokens_a: ka ? ka.median_tokens : null,
      tokens_b: kb ? kb.median_tokens : null,
      dauer_a: ka ? ka.median_dauer_s : null,
      dauer_b: kb ? kb.median_dauer_s : null,
      kosten_a: ka ? ka.kosten_usd : null,
      kosten_b: kb ? kb.kosten_usd : null,
    };
  });

  const key = (r: EvalFallErgebnis) => `${r.kandidat}::${r.fall_id}`;
  const fasse = (rList: EvalFallErgebnis[]) => {
    const m = new Map<string, boolean>();
    for (const r of rList) {
      const k = key(r);
      m.set(k, (m.get(k) ?? true) && r.bestanden);
    }
    return m;
  };
  const ma = fasse(a.ergebnisse);
  const mb = fasse(b.ergebnisse);
  const regressionen: string[] = [];
  const verbesserungen: string[] = [];
  const nur_in_a: string[] = [];
  const nur_in_b: string[] = [];
  for (const [k, okA] of ma) {
    if (!mb.has(k)) nur_in_a.push(k);
    else {
      const okB = mb.get(k)!;
      if (okA && !okB) regressionen.push(k);
      else if (!okA && okB) verbesserungen.push(k);
    }
  }
  for (const k of mb.keys()) {
    if (!ma.has(k)) nur_in_b.push(k);
  }
  return {
    a: { id: a.id, suite: a.suite, dirigent: a.dirigent },
    b: { id: b.id, suite: b.suite, dirigent: b.dirigent },
    kandidaten,
    regressionen,
    verbesserungen,
    nur_in_a,
    nur_in_b,
  };
}

const fmt = (n: number | null | undefined, suffix = '') => (n === null || n === undefined ? '–' : `${Math.round(n).toLocaleString('de-DE')}${suffix}`);
const fmtUsd = (n: number | null | undefined) => (n === null || n === undefined ? '–' : `$${n.toFixed(4)}`);
const fmtPct = (q: number | null) => (q === null ? '–' : `${Math.round(q * 100)} %`);

export function formatiereEvalTabelle(b: EvalBericht): string {
  const zeilen = [
    `Eval: ${b.suite} (${b.id}, dirigent ${b.dirigent}, Wiederholungen: ${b.wiederholungen})`,
    'Kandidat | Anbieter:Modell | Bestanden | Blind | Fehler | Median Tok. | Kosten | Median Dauer',
    ...b.kandidaten.map((k) =>
      [
        k.name,
        `${k.anbieter}${k.modell ? `:${k.modell}` : ''}${k.effort ? ` (${k.effort})` : ''}`,
        `${k.bestanden}/${k.gesamt} (${fmtPct(k.quote)})`,
        String(k.blind),
        String(k.fehler),
        fmt(k.median_tokens),
        fmtUsd(k.kosten_usd),
        fmt(k.median_dauer_s, ' s'),
      ].join(' | '),
    ),
  ];
  const fehl = b.ergebnisse.filter((r) => !r.bestanden);
  if (fehl.length) {
    zeilen.push('', 'Abweichungen:');
    for (const r of fehl) {
      zeilen.push(`- ${r.kandidat} / ${r.fall_id}#${r.wiederholung}: ${r.abweichungen.join('; ')}`);
    }
  }
  return zeilen.join('\n');
}

export function formatiereEvalVergleich(v: EvalVergleich): string {
  const zeilen = [
    `Vergleich: ${v.a.id} (${v.a.suite}) → ${v.b.id} (${v.b.suite})`,
    'Kandidat | Quote A | Quote B | Delta | Tokens A → B | Dauer A → B | Kosten A → B',
    ...v.kandidaten.map((k) =>
      [
        k.name,
        fmtPct(k.quote_a),
        fmtPct(k.quote_b),
        k.delta_quote === null ? '–' : `${k.delta_quote >= 0 ? '+' : ''}${Math.round(k.delta_quote * 100)} pp`,
        `${fmt(k.tokens_a)} → ${fmt(k.tokens_b)}`,
        `${fmt(k.dauer_a, ' s')} → ${fmt(k.dauer_b, ' s')}`,
        `${fmtUsd(k.kosten_a)} → ${fmtUsd(k.kosten_b)}`,
      ].join(' | '),
    ),
  ];
  if (v.regressionen.length) zeilen.push(`Regressionen: ${v.regressionen.join(', ')}`);
  if (v.verbesserungen.length) zeilen.push(`Verbesserungen: ${v.verbesserungen.join(', ')}`);
  if (v.nur_in_a.length) zeilen.push(`Hinweis (nur in A): ${v.nur_in_a.join(', ')}`);
  if (v.nur_in_b.length) zeilen.push(`Hinweis (nur in B): ${v.nur_in_b.join(', ')}`);
  return zeilen.join('\n');
}

const HILFE = `Aufruf:
  node src/main.ts eval [run] <suite.toml> [Optionen]
  node src/main.ts eval list [--workflow <pfad>] [--json]
  node src/main.ts eval compare <a.json> <b.json> [--json]

Optionen für run:
  --workflow <pfad>       WORKFLOW.md für Worktrees/Rollen (Standard: ./WORKFLOW.md)
  --aus-workflow          Rollen aus WORKFLOW.md statt [[kandidaten]] testen
  --kandidat <name>       Nur diesen Kandidaten testen
  --fall <id>             Nur diesen Fall testen
  --wiederholungen <n>    Läufe je Paar (Standard 1)
  --out <pfad>            Bericht zusätzlich in JSON-Datei schreiben
  --force                 Vorhandene --out-Datei überschreiben
  --no-save               Nicht unter <worktrees>/.dirigent/evals/ speichern
  --json                  JSON auf stdout ausgeben
  --trocken               Nur Suite, Kandidaten-Matrix und Refs prüfen
  --keep                  Temporäre Eval-Worktrees behalten`;

export async function evalCli(
  argv: string[],
  opt: { standardWorkflow?: string; runOpts?: EvalRunOptions } = {},
): Promise<number> {
  if (!argv.length || argv.includes('--help') || argv.includes('-h')) {
    console.log(HILFE);
    return 0;
  }

  let sub = argv[0];
  let rest = argv.slice(1);
  if (sub !== 'list' && sub !== 'compare' && sub !== 'run') {
    sub = 'run';
    rest = argv;
  }

  const wert = (flag: string): string | undefined => {
    const i = rest.indexOf(flag);
    if (i < 0) return undefined;
    const v = rest[i + 1];
    if (!v || v.startsWith('--')) throw new Error(`Option ${flag} braucht einen Wert`);
    return v;
  };
  const hat = (flag: string) => rest.includes(flag);

  try {
    const wfPfad = wert('--workflow') ?? opt.standardWorkflow;
    const ladeWf = (pflicht: boolean): Einstellungen | undefined => {
      if (!wfPfad) {
        if (pflicht) throw new Error('Kein --workflow angegeben');
        return undefined;
      }
      if (!existsSync(wfPfad)) {
        if (pflicht || hat('--workflow')) throw new Error(`WORKFLOW.md nicht gefunden: ${wfPfad}`);
        return undefined;
      }
      return ladeWorkflow(wfPfad).e;
    };

    if (sub === 'list') {
      const wf = ladeWf(true)!;
      const idxPfad = join(wf.worktrees, '.dirigent', 'evals', 'index.jsonl');
      const eintraege = existsSync(idxPfad) ? liesEvalIndex(readFileSync(idxPfad, 'utf8'), 50) : [];
      if (hat('--json')) {
        console.log(JSON.stringify(eintraege, null, 2));
      } else if (!eintraege.length) {
        console.log('Keine Eval-Läufe vorhanden.');
      } else {
        for (const e of eintraege) {
          const sum = e.kandidaten.map((k) => `${k.name}: ${k.bestanden}/${k.gesamt}`).join(', ');
          console.log(`${e.zeit} | ${e.id} | ${e.suite} | ${e.dirigent} | ${sum}`);
        }
      }
      return 0;
    }

    if (sub === 'compare') {
      const pos = rest.filter((a) => !a.startsWith('--'));
      if (pos.length < 2) throw new Error('eval compare braucht zwei JSON-Berichte: <a.json> <b.json>');
      const liesBericht = (p: string): EvalBericht => {
        const d = JSON.parse(readFileSync(p, 'utf8')) as EvalBericht;
        if (d?.schema_version !== 1 || !Array.isArray(d.ergebnisse) || !Array.isArray(d.kandidaten)) {
          throw new Error(`${p}: kein gültiger Eval-Bericht (schema_version 1)`);
        }
        return d;
      };
      const v = vergleicheEvalBerichte(liesBericht(pos[0]), liesBericht(pos[1]));
      console.log(hat('--json') ? JSON.stringify(v, null, 2) : formatiereEvalVergleich(v));
      return 0;
    }

    // sub === 'run'
    const wertFlags = new Set(['--workflow', '--kandidat', '--fall', '--wiederholungen', '--out']);
    const bekannteFlags = new Set([...wertFlags, '--aus-workflow', '--force', '--no-save', '--json', '--trocken', '--keep']);
    let suitePfad = '';
    for (let i = 0; i < rest.length; i++) {
      const a = rest[i];
      if (a.startsWith('-')) {
        if (!bekannteFlags.has(a)) throw new Error(`Unbekannte Option: ${a}`);
        if (wertFlags.has(a)) i++;
      } else if (!suitePfad) {
        suitePfad = a;
      } else {
        throw new Error(`Unerwartetes Argument: ${a}`);
      }
    }
    if (!suitePfad) throw new Error('Pfad zur Eval-Suite (*.toml) fehlt');

    const suite = ladeEvalSuite(suitePfad);
    const brauchtWf = hat('--aus-workflow') || suite.kandidaten.length === 0;
    const wfE = ladeWf(brauchtWf);
    const wdhRoh = wert('--wiederholungen');
    const wiederholungen = wdhRoh ? Number(wdhRoh) : 1;

    const bericht = await fuehreEvalSuiteAus(suite, {
      ...opt.runOpts,
      workflowE: wfE,
      ausWorkflow: hat('--aus-workflow'),
      kandidat: wert('--kandidat'),
      fall: wert('--fall'),
      wiederholungen,
      trocken: hat('--trocken'),
      keep: hat('--keep'),
    });

    if (!hat('--trocken') && !hat('--no-save')) {
      if (wfE) speichereEvalBericht(wfE.worktrees, bericht);
      else console.error('Hinweis: keine WORKFLOW.md gefunden, Bericht nicht unter .dirigent/evals/ gespeichert (--workflow oder --out nutzen).');
    }
    const outPfad = wert('--out');
    if (outPfad) speichereZielDatei(outPfad, bericht, hat('--force'));

    console.log(hat('--json') ? JSON.stringify(bericht, null, 2) : formatiereEvalTabelle(bericht));
    return bericht.ergebnisse.every((r) => r.bestanden) ? 0 : 1;
  } catch (err) {
    console.error(`Fehler: ${(err as Error).message}`);
    return 2;
  }
}
