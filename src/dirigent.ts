import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { setTimeout as schlafe } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { fileURLToPath } from 'node:url';
import { ablageZugriff, aktualisiereSpiegel, AufbauFehler, codeReview, entschlacke, eigeneTickets, exportVon, freiGb, fuehrePruefungAus, geaendertA, gibtEs, klonStand, pfade, platzOrt, PruefungFehler, raeumeAb, richteEin, spiegleZustand, wiederholeTestDbStopps } from './arbeitsplatz.ts';
import { scopeProbeA, scopeSperre, scopesA, type AWeg } from './als-benutzer.ts';
import { repoWaechter } from './dienst-repo.ts';
import { einrichtungOffen } from './einrichtung.ts';
import * as klon from './klon.ts';
import { liesStand } from './testdb.ts';
import { kopfUebernommen, liesUebernahme, nimmEntgegen, uebernimm, type Entgegengenommen } from './uebernahme.ts';
import { bekannteSecretWerte, bereinigeBenachrichtigung, erstelleBenachrichtiger, PRUEFER_VORSATZ, type BlockedArt, type DesktopFn } from './benachrichtigung.ts';
import { AuszugFehler } from './auszug.ts';
import { bereinigeGeheimnisse, bereinigeKommentar } from './bereinige.ts';
import { befehl, liesSicher, merkeTokenNamen, schreibeAtomar } from './prozess.ts';
import { basisZweig, gesperrteWorkflowEnvs, ladeWorkflow, pruefungMin, rollenVon, ticketMuster, type RolleKonfig, type Einstellungen } from './config.ts';
import { gleicherPruefer, planMarke, prueferHinweise, prueferKetten, prueferName, reviewMarkdown, reviewStatistik, type ReviewBewertung } from './pruefer.ts';
import { arbeitsbaum, geaendert } from './hook.ts';
import { scopeProzesse, starteLauf, type Lauf, type LimitInfo } from './lauf.ts';
import { bewerteLimitBremse, frischeFenster, fuegeFensterEin, ladeLimitDatei, schwellenVon, speichereLimitDatei, vereineFensterMit, type LimitBremseStand } from './limit.ts';
import { deploymentArgs, deploymentEintraege, gruenerEintrag, laufArgs, laufEintraege, type Eintrag as Deploy } from './staging.ts';
import type { UpdateStand } from './update.ts';
import type { WerkzeugDrain } from './werkzeug-update.ts';
import { bereichVon, festerBereich, ladeZonen as zonenVon, moeglicheBereiche, prueflisten, zonenAus, NIE_FREIGEBBAR, type Pruefliste, type Zone } from './stoppzonen.ts';
import { TEXTE, V, istFrage, istHalt, istWarten, type Texte } from './texte.ts';
import type { Kommentar, Ticket, Vorgaenger } from './youtrack.ts';
import { zweitmeinungFuerSession } from './zweitmeinung-dienst.ts';
import { arbeitsPhase, bindung, imBau, liesZustand, neuerPlan, neuerZustand, PHASEN, phasenDauerMs, schreibeZustand, schritteAus, uebergang, ZustandFehler, type Phase, type Zustand } from './zustand.ts';
import { createHash, randomBytes } from 'node:crypto';

type Folge = 'sucheFolge' | 'legeFolgeAn' | 'verknuepfe'; // fehlen beim Datei-Tracker: der erreicht „Done“ nie
type YouTrack = ReturnType<typeof import('./youtrack.ts').youtrack>;
export type Tracker = Omit<YouTrack, 'link' | 'pruefe' | 'phaseFeldDa' | 'ich' | 'setzePhase' | Folge> & Partial<Pick<YouTrack, Folge>>;
type Eintrag = { lauf: Lauf; titel: string; bau: boolean; nacharbeit: boolean; grund?: string; endeGeschrieben?: boolean };

const PR_FELDER = 'state,autoMergeRequest,isDraft,url,baseRefName,headRefName,isCrossRepository,headRepository,headRepositoryOwner,headRefOid,changedFiles';
type PrStand = {
  state: string; autoMergeRequest?: unknown; isDraft: boolean; url: string; baseRefName: string;
  headRepository?: { name: string }; headRepositoryOwner?: { login: string };
  headRefName: string; isCrossRepository: boolean; headRefOid: string; changedFiles: number;
};
type Check = { name: string; workflowName?: string; status?: string; conclusion?: string; startedAt?: string; completedAt?: string; detailsUrl?: string };
// Zweitmeinung zum neuesten Plan wie bin/zweitmeinung.sh: 1-plan.md → 2-zweitmeinung.md, 1-plan-<n>.md → 2-zweitmeinung-<n>.md.
// Ungesendete Pläne aus der Ablage, gesendete (*.gesendet) nur aus dem Dienst-Zustand: dort kann die Session nichts ablegen.
// ablage: Dateinamen der Ablage (ablageZugriff().liste), spuren: Ordner im Dienst-Zustand.
function zweitmeinungZu(ablage: string[], spuren: string) {
  const nr = (namen: string[], re: RegExp) => namen.flatMap((f) => { const m = re.exec(f); return m ? [Number(m[1] ?? 1)] : []; });
  const n = Math.max(1, ...nr(ablage, /^1-plan(?:-(\d+))?\.md$/), ...nr(existsSync(spuren) ? readdirSync(spuren) : [], /^1-plan(?:-(\d+))?\.md\.gesendet$/));
  return n > 1 ? `2-zweitmeinung-${n}.md` : '2-zweitmeinung.md';
}
const dateiliste = (ds: unknown): ds is string[] => Array.isArray(ds) && ds.length > 0 && ds.every((d) => typeof d === 'string' && d.trim());
// Gepostete Ablage-Datei; liegt seit Stufe 4 im Dienst-Zustand des Tickets (zustand), nicht mehr in der Ablage.
const gesendet = (spuren: string, name: string) => {
  const f = join(spuren, name + '.gesendet');
  return existsSync(f) ? readFileSync(f, 'utf8').trim() : '';
};
// So lange darf ein verwaister Scope ein Ticket still sperren, dann hält dirigent es mit Kommentar an.
// ponytail: fest, keine Einstellung; erst wenn jemand eine andere Frist braucht.
const WAISE_MIN = 30;
// Nach einem Anlageversuch mit unklarem Ausgang so lange nur suchen, dann neu anlegen (folgeticket).
const FOLGE_WARTE_MS = 10 * 60_000;
const ROT = ['FAILURE', 'TIMED_OUT', 'CANCELLED', 'ACTION_REQUIRED'];
// Für die neuen Merge-Modi, gleiche Regeln wie in wachePr: je Check zählt nur der neueste (nach startedAt, laufende zuletzt);
// grün = mindestens ein SUCCESS, sonst nur SUCCESS/NEUTRAL/SKIPPED.
const checkStand = (checks: Check[]) => {
  const beginn = (c: Check) => (c.status && c.status !== 'COMPLETED' ? Infinity : Date.parse(c.startedAt ?? '') || 0);
  const neueste = [...new Map([...checks].sort((a, b) => beginn(a) - beginn(b)).map((c) => [`${c.workflowName}/${c.name}`, c])).values()];
  return {
    neueste,
    rote: neueste.filter((c) => ROT.includes(c.conclusion ?? '')),
    offen: checks.some((c) => c.status && c.status !== 'COMPLETED'),
    gruen: neueste.some((c) => c.conclusion === 'SUCCESS') && neueste.every((c) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion ?? '')),
  };
};
// So lange darf ein PR grün und mergebar stehen, bevor dirigent statt GitHubs Auto-Merge selbst mergt.
const MERGE_NACH_MS = 10 * 60_000;
// Text eines Code-Prüfers im Datensatz, im Kommentar und im Auftrag, in Zeichen.
const PRUEFTEXT_MAX = 20_000;
// Aus der Ablage (schreibt die Session) liest der Dienst nur reguläre Dateien, keine Symlinks, höchstens ABLAGE_MAX Bytes.
const ABLAGE_MAX = 1_000_000;
export const liesAblage = (f: string) => liesSicher(f, ABLAGE_MAX).toString('utf8');
const PR_URL = /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/[1-9]\d*$/;
const meldung = (err: unknown) => (err as Error)?.message ?? String(err);

// Entfernt Befehlsargumente, stderr, Tracker-Antworttexte, Credentials und Query-Strings für sichere JSON-Ausgabe (/stand.json).
export function bereinigeFuerJson(text: string): string {
  const erste = text.split('\n')[0].trim();
  const kuerzeKern = (k: string): string | null => {
    const gitExit = /^git\s(?:[^\n]*?\s)?gescheitert\s+\(Exit\s+(\d+)\):/i.exec(k);
    if (gitExit) return `git gescheitert (Exit ${gitExit[1]})`;
    const progExit = /^(\S+)\s+gescheitert\s+\(Exit\s+(\d+)\):/i.exec(k);
    if (progExit) return `${progExit[1]} gescheitert (Exit ${progExit[2]})`;
    const gitTimeout = /^git(?:\s[^\n]*?)?:\s*(Timeout nach [^\n]+|Ausgabe zu groß$)/i.exec(k);
    if (gitTimeout) return `git: ${gitTimeout[1]}`;
    const ytHttp = /^(?:YouTrack\s+)?(GET|POST|PUT|DELETE|PATCH)\s+(\S+)\s+(?:→|->)\s+(\d{3}):/i.exec(k);
    if (ytHttp) return `Tracker ${ytHttp[1].toUpperCase()} ${ytHttp[2]} HTTP ${ytHttp[3]}`;
    return null;
  };

  let erg = kuerzeKern(erste);
  if (erg === null) {
    const m = /^([^:\n/]+):\s+(.+)$/.exec(erste);
    if (m) {
      const gekuerzt = kuerzeKern(m[2]);
      erg = gekuerzt ? `${m[1]}: ${gekuerzt}` : erste;
    } else {
      erg = erste;
    }
  }

  return bereinigeGeheimnisse(erg, { query: 'alle' }).slice(0, 160);
}
// Modelltext in einer Frage: jede Zeile zitiert („> “), damit er nie wie eine Dienst-Zeile (Stoppzonen, feste Zonen, Hinweise) aussieht.
// Die Dienst-Zeilen hängen unzitiert dahinter.
export const zitiere = (text: string) => text.replace(/\r\n?/g, '\n').split('\n').map((l) => `> ${l}`).join('\n');
const ohneZitat = (text: string) => text.split('\n').filter((l) => !l.startsWith('>')).join('\n');
const liste = (ks: Kommentar[], keine: string) => (ks.length ? ks.map((k) => `[${k.autor || '?'}] ${k.text}`).join('\n\n---\n\n') : keine);

// Freigabe-Logins (WORKFLOW.md freigabe_logins): nur deren Kommentare (und Beschreibungen von Tickets, die sie angelegt haben) zählen als Freigabe.
const botKommentar = (k: Kommentar, bots: string[]) => !!k.autor && bots.includes(k.autor) && k.text.startsWith(V);
const vonFreigabe = (k: Kommentar, logins: string[]) => !k.text.startsWith(V) && !!k.autor && logins.includes(k.autor);
export const beschreibungVon = (t: Ticket | undefined, logins: string[]) => (t?.reporter && logins.includes(t.reporter) ? t.beschreibung : '');
// Nur am Zeilenanfang: „Annahme: FREIGABE: auth“ in einem zitierten Plan ist keine Freigabe.
// Groß/klein egal, Leerzeichen vor dem Doppelpunkt erlaubt: „Freigabe : jobs“; englisch gilt auch „APPROVAL: jobs“.
// Einzug nur innerhalb der Zeile: ^\s* liefe über Leerzeilen hinweg und brauchte bei vielen davon quadratisch lange.
const bereicheAus = (text: string) => [...text.matchAll(/^[^\S\n\r\u2028\u2029]*(?:FREIGABE|APPROVAL)[ \t]*:(.*)$/gim)].flatMap((m) => m[1].split(',').map((b) => b.trim().toLowerCase()));

// „Änderung: …“ oder „Antwort: …“ in der ersten Textzeile: öffnet nie einen Bereich, auch nicht mit einer FREIGABE-Zeile darin. Beim Einfügen
// von Hand kommt leicht etwas dazu (Leerzeile, Zitat, Fettschrift, Codeblock mit Sprache): Verglichen werden nur Buchstaben, Ziffern und „:“.
const istAktion = (text: string) => {
  for (const zeile of text.normalize('NFC').split(/[\n\r\u2028\u2029]/)) {
    const kern = zeile.replace(/[^\p{L}\d:]/gu, '').replace(/^:+/, '');
    if (/^(Änderung|Antwort):/i.test(kern)) return true;
    if (kern && !/^[^\p{L}\d]*(```|~~~)/u.test(zeile)) return false; // Anfang eines Codeblocks („```text“) zählt nicht als Text
  }
  return false;
};

// Kurzes, vorbehaltloses Ja in der ersten Zeile (deutsch oder englisch). Nie Zustimmung: ein Änderungswunsch („OK, ändere X“);
// die Aktions-Präfixe der Freigabe-App („Änderung:“, „Antwort:“) beginnen ohnehin nicht mit einem Ja-Wort.
const istJa = (text: string) => {
  const zeile = text.trim().split('\n')[0].trim();
  return /^(ok|okay|go|ja|passt|freigegeben|yes|approved|lgtm)(?![\p{L}\d])/iu.test(zeile) && zeile.split(/\s+/).length <= 4
    && !/nicht|aber|kein|änder|\?|\b(not|but|no|change\w*)\b/i.test(zeile);
};

// Sagt der Kommentar mehr als ein bloßes Ja-Wort und FREIGABE-Zeilen, kann eine Auflage darin stehen (holeMergeNach). Strenger als istJa:
// „Ok, zuerst X mergen“ ist eine.
const mitAuflage = (text: string) => !!text.replace(/^[^\S\n\r\u2028\u2029]*(?:FREIGABE|APPROVAL)[ \t]*:.*$/gim, '')
  .replace(/^[^\S\n\r\u2028\u2029]*(?:ok|okay|go|ja|passt|freigegeben|yes|approved|lgtm)[.!]*[ \t]*$/gim, '').trim();

// Ereignis-Auswertung (Stufe 4): nur Kommentare seit dem letzten Lauf; jede Freigabe wird mit der Planversion gespeichert, für die sie
// gegeben wurde (siehe bindung). Vorab (Entscheid 05.12.2026): FREIGABE-Zeilen in der Beschreibung (nur vom Betreiber angelegt, siehe
// beschreibungVon) und in seinen Kommentaren vor der ersten Frage gelten für jeden Bereich. Feste Bereiche öffnet keine Zeile.
// bereiche: die Bereiche, die der Dienst aus dem gebundenen Plan und den Zonen berechnet hat (moeglicheBereiche). Eine Zeile öffnet nur, was
// dort steht, nie, was der Fragetext nennt (den schreibt das Modell). Ohne bereiche (Tests): nur die nicht zitierten Zeilen der Frage.
// imBauFrei: Bereiche, die eine Antwort auf einen Halt aus dem Bau zusätzlich öffnet, auch ohne Treffer in der Plan-Liste (die
// Datei kam erst nach dem Plan dazu). Nie als Antwort auf eine Plan-Frage: dort zählt nur, was der Dienst selbst berechnet hat.
export function verarbeite(z: Zustand, ks: Kommentar[], logins: string[], bots: string[], bereiche?: readonly string[], imBauFrei: readonly string[] = []) {
  const v = z.verarbeitete_kommentare;
  let ab = 0;
  if (v) {
    const k = ks[v.anzahl - 1];
    // Gelöschte Kommentare verschieben die Zählung: dann ab dem Zeitpunkt des zuletzt verarbeiteten.
    ab = k && k.erstellt === v.zeit && (k.id ?? '') === (v.id ?? '') ? v.anzahl : ks.findLastIndex((x) => x.erstellt <= v.zeit) + 1;
  }
  const fragen = ks.flatMap((k, i) => (botKommentar(k, bots) && istFrage(k.text) ? [i] : []));
  const planFragen = fragen.filter((i) => istFrage(ks[i].text, true));
  const halte = ks.flatMap((k, i) => (botKommentar(k, bots) && (istFrage(k.text) || istHalt(k.text, () => '')) ? [i] : []));
  const n = bindung(z);
  for (let i = ab; i < ks.length; i++) {
    const k = ks[i];
    if (!vonFreigabe(k, logins)) continue;
    const id = k.id ?? String(k.erstellt);
    const f = fragen.findLast((j) => j < i);
    if (!istAktion(k.text)) {
      const frage = f === undefined ? '' : ohneZitat(ks[f].text).toLowerCase();
      const planAntwort = planFragen.includes(halte.findLast((j) => j < i) ?? -1);
      const genannt = (b: string) => f === undefined || (!planAntwort && imBauFrei.includes(b)) || (bereiche ? bereiche.includes(b) : new RegExp(`(^|[^\\w-])${b}([^\\w-]|$)`).test(frage));
      for (const b of bereicheAus(k.text).filter((b) => /^[\w-]+$/.test(b) && !NIE_FREIGEBBAR.includes(b) && genannt(b))) {
        z.freigaben.push({ bereich: b, login: k.autor!, kommentar: id, zeit: k.erstellt, plan: f === undefined ? 'vorab' : n });
      }
    }
    // Nur Antworten auf die jüngste Plan-Frage zählen; die letzte entscheidet.
    const pf = planFragen.findLast((j) => j < i);
    if (pf !== undefined && pf === planFragen.at(-1) && z.plan) {
      if (istJa(k.text)) z.plan_freigabe = { login: k.autor!, kommentar: id, plan: z.plan.n };
      else delete z.plan_freigabe;
    }
  }
  const letzte = ks.at(-1);
  z.verarbeitete_kommentare = { anzahl: ks.length, zeit: letzte?.erstellt ?? 0, ...(letzte?.id ? { id: letzte.id } : {}) };
}

// Gültig: Beschreibung (live gelesen), Vorab-Freigaben aus Kommentaren und die an die aktuelle Planversion gebundenen.
export const gueltigeFreigaben = (z: Zustand, beschreibung: string) => [...new Set([
  ...bereicheAus(beschreibung).filter((b) => /^[\w-]+$/.test(b)),
  ...z.freigaben.filter((f) => f.plan === 'vorab').map((f) => f.bereich),
  ...z.freigaben.filter((f) => f.plan === bindung(z)).map((f) => f.bereich),
])].filter((b) => !NIE_FREIGEBBAR.includes(b));

// Zeilen „ende <grund> <tokens> <cache>“ der Datei „laeufe“; ältere Zeilen ohne Cache-Spalte zählen 0.
export const summeLaeufe = (zeilen: string[]): [number, number] => {
  const spalte = (i: number) => zeilen.filter((z) => z.startsWith('ende ')).reduce((s, z) => s + (Number(z.split(' ')[i]) || 0), 0);
  return [spalte(2), spalte(3)];
};

// RAM-/Swap-Spitze eines Laufs auf 0,01 GB; null = ohne Scope nicht gemessen.
const gb = (n: number | null) => (n === null ? null : Math.round(n * 100) / 100);

// Scopes laufender Sessions (dirigent-<ticket>-<ms>.scope), auch verwaiste aus einem früheren Prozess; bei unbekanntem Stand nichts löschen.
const scopesAusSystemd = async (praefix = 'dirigent-', stand = 'active') => {
  try {
    return (await befehl('systemctl', ['--user', 'list-units', '--type=scope', `--state=${stand}`, '--plain', '--no-legend', `${praefix}*`], process.cwd(), 10_000))
      .split('\n').map((z) => z.trim().split(/\s+/)[0]).filter(Boolean);
  } catch { return null; }
};

// Alles, worin noch ein Prozess von dirigent leben kann, auch beim Beginnen und Beenden (werkzeug-update.ts). Mit Session-Benutzer auch die eigenen:
// Ältere Sessions oder eine Anmeldung können dort noch laufen. null = unbekannt.
export async function belegteScopes(e: Pick<Einstellungen, 'als_benutzer' | 'agent_bereich'>): Promise<string[] | null> {
  const stand = 'active,activating,deactivating';
  const [eigene, seine] = await Promise.all([scopesAusSystemd('dirigent-', stand), e.als_benutzer ? scopesA(e, 'dirigent-', stand) : []]);
  return eigene && seine && [...eigene, ...seine];
}

// Stand des laufenden dirigent, einmal beim Laden; steht in jeder Zeile von verbrauch.jsonl.
const SHA = (() => { try { return execFileSync('git', ['-C', dirname(fileURLToPath(import.meta.url)), 'rev-parse', '--short', 'HEAD'], { timeout: 15_000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim(); } catch { return '?'; } })();

export function dirigent(o: { yt: Tracker; workflow: string; initial?: ReturnType<typeof ladeWorkflow>; claude?: string[]; codex?: string[]; planerLauf?: string[]; codeReview?: typeof codeReview; jetzt?: () => number; gh?: (args: string[]) => string | Promise<string>; git?: (args: string[]) => string | Promise<string>; ramGb?: () => number; ghPauseMs?: number; scopes?: () => string[] | null | Promise<string[] | null>; alsFehler?: string; phaseGeaendert?: (ticket: string, phase: Phase) => void | Promise<void>; holen?: typeof fetch; desktopBenachrichtigung?: DesktopFn; link?: (id: string) => string; updateStand?: () => UpdateStand | null; werkzeugDrain?: () => WerkzeugDrain | null; wegA?: AWeg }) {
  const jetzt = o.jetzt ?? Date.now;
  // Bei als_benutzer laufen alle Sessions als A: nur dessen Scopes zählen.
  const scopes = o.scopes ?? (() => (e().als_benutzer ? scopesA(e(), scopePraefix()) : scopesAusSystemd(scopePraefix())));
  const gh = o.gh ?? ((args: string[]) => befehl('gh', args, e().repo));
  const git = o.git ?? ((args: string[]) => befehl('git', args, e().repo));
  // MemAvailable in kB; ohne Zeile 0, dann startet nichts.
  const ramGb = o.ramGb ?? (() => Number(/^MemAvailable:\s+(\d+)/m.exec(readFileSync('/proc/meminfo', 'utf8'))?.[1] ?? 0) * 1024 / 1e9);
  const laeufe = new Map<string, Eintrag>();
  let pauseBis = 0;
  let pauseQuelle: 'cli_reset' | 'fallback' | null = null;
  let letztesLimit: LimitInfo | null = null;
  let limitFenster = new Map<string, LimitInfo>();
  // Abo-Limit überlebt einen Neustart: sonst startet der neue Prozess sofort Sessions, die am Limit gleich wieder enden.
  const pauseDatei = () => join(e().worktrees, 'pause-bis');
  const limitDatei = () => join(e().worktrees, '.dirigent', 'limit.json');
  const blockedDatei = () => join(e().worktrees, '.dirigent', 'blocked-meldungen.json');
  const speichereLimit = () => {
    try {
      speichereLimitDatei(limitDatei(), { pauseQuelle, letztesLimit, fenster: limitFenster });
    } catch {}
  };
  const merkeLimit = (lauf: Pick<Lauf, 'limitInfo' | 'limitFenster'> | null | undefined) => {
    if (!lauf) return;
    const sw = wf ? schwellenVon(wf.e.limit) : undefined;
    const vorher = JSON.stringify([...limitFenster.entries()]);
    const vorherLetztes = letztesLimit?.beobachtetAm ?? -1;
    if (lauf.limitFenster) {
      for (const info of lauf.limitFenster.values()) {
        fuegeFensterEin(limitFenster, info, sw);
        if (!letztesLimit || info.beobachtetAm > letztesLimit.beobachtetAm) letztesLimit = info;
      }
    }
    if (lauf.limitInfo) {
      fuegeFensterEin(limitFenster, lauf.limitInfo, sw);
      if (!letztesLimit || lauf.limitInfo.beobachtetAm > letztesLimit.beobachtetAm) letztesLimit = lauf.limitInfo;
    }
    if (JSON.stringify([...limitFenster.entries()]) !== vorher || (letztesLimit?.beobachtetAm ?? -1) !== vorherLetztes) {
      speichereLimit();
    }
  };
  const aktuellesLimitFenster = () => {
    const sw = wf ? schwellenVon(wf.e.limit) : undefined;
    const laufListe = [...laeufe.values()].flatMap((x) => [
      ...(x.lauf.limitFenster ? x.lauf.limitFenster.values() : []),
      ...(x.lauf.limitInfo ? [x.lauf.limitInfo] : []),
    ]);
    return vereineFensterMit(sw, limitFenster, laufListe);
  };
  const aktuelleBremse = (jetztMs = jetzt()): LimitBremseStand =>
    bewerteLimitBremse(aktuellesLimitFenster(), wf?.e.limit, wf?.e.max_parallel ?? 1, jetztMs);
  const limitGrundText = (info: LimitInfo | null) => {
    if (!info) return 'Limit';
    const teile = [info.limitTyp ?? info.status];
    if (info.auslastung !== null) teile.push(`${Math.round(info.auslastung * 100)} %`);
    else if (!info.status.startsWith('allowed') || info.status === 'allowed_warning') teile.push(info.status);
    return teile.join(' ');
  };
  const claudeLimitSperre = (anbieter: string): string | undefined => {
    if (anbieter !== 'claude') return undefined;
    const bremse = aktuelleBremse();
    if (bremse.stufe === 'stopp') return T().limitBremseStopp(limitGrundText(bremse.ausloeser), bremse.bis);
    if (bremse.stufe === 'drossel') {
      const aktivClaude = [...laeufe.values()].filter((x) => !x.lauf.beendet && x.lauf.anbieter === 'claude').length;
      if (aktivClaude >= bremse.maxParallelEffektiv) {
        return T().limitBremseDrossel(bremse.maxParallelEffektiv, limitGrundText(bremse.ausloeser));
      }
    }
    return undefined;
  };
  const benachrichtiger = erstelleBenachrichtiger({
    dateiPfad: blockedDatei,
    holen: o.holen,
    desktopFn: o.desktopBenachrichtigung,
  });
  const ticketLink = (id: string) => { const tr = e().tracker; return o.link?.(id) ?? (tr.typ === 'youtrack' ? `${tr.url.replace(/\/+$/, '')}/issue/${id}` : `#${id}`); };
  // Jeder Kommentar des Dienstes an den Tracker geht durch diese eine Bereinigung (Modelltext, Fehlermeldungen, Ablage-Dateien können
  // Geheimnisse tragen). Wer einen schon geposteten Text vergleicht, vergleicht mit sauber(text).
  const sauber = (text: string) => bereinigeKommentar(text, bekannteSecretWerte(process.env, [e().benachrichtigung?.webhook_url]));
  const kommentiere = (id: string, text: string) => o.yt.kommentiere(id, sauber(text));
  const gestartetAm = jetzt();
  let letzterTickAm: number | null = null;
  let trackerZuletztOkAm: number | null = null;
  // Sanfter Neustart (SIGUSR2): keine neuen Starts, laufende Sessions laufen fertig; Update-Drain und Werkzeug-Update getrennt verfolgt.
  let drainManuell = false;
  let drainUpdate = false;
  let drainWerkzeug = false;
  const istDrain = () => drainManuell || drainUpdate || drainWerkzeug;
  const drainMeldung = () => {
    const up = o.updateStand?.(), w = o.werkzeugDrain?.();
    if (drainUpdate && up?.ziel_sha) return T().updateDrain(up.ziel_sha.slice(0, 8));
    if (drainWerkzeug && w) return T().werkzeugDrain(w.programme, w.art);
    return istDrain() ? T().drain(laeufe.size) : '';
  };
  let imTick = false;
  let wf = o.initial;
  let wfFehler = '';
  let platz = '';
  let bauRamKnapp = ''; // Bau in diesem Takt wegen min_ram_bau_gb abgewiesen: dann startet bis zum nächsten keiner mehr
  function pruefeUndLadeWf(): boolean {
    try {
      const neu = ladeWorkflow(o.workflow);
      const anders = (['tracker', 'repo', 'worktrees', 'isolation', 'als_benutzer', 'agent_bereich'] as const).filter((k) => wf && !isDeepStrictEqual(wf.e[k], neu.e[k]));
      if (anders.length) throw new Error(`Neustart nötig: ${anders.join(', ')} geändert`.replace('als_benutzer', 'session_benutzer'));
      wf = neu;
      wfFehler = '';
      return true;
    } catch (err) {
      if (wfFehler !== meldung(err)) console.error(meldung(err));
      wfFehler = meldung(err);
      return false;
    }
  }
  // Jüngster Zeitpunkt dieser Zeilen in „laeufe“. „bereit <ms>“ schreibt niemand mehr, alte Zeilen zählen weiter für die Frist.
  const letzteZeit = (t: string, ...arten: string[]) => Math.max(0, ...zeilen(t).filter((z) => arten.some((a) => z.startsWith(`${a} `))).map((z) => Number(z.split(' ')[1]) || 0));
  // Vorübergehende GitHub-Fehler (5xx, Netz) bis zu dreimal versuchen; alles andere sofort weiterreichen.
  const ghNochmal = async (args: string[]) => {
    for (let i = 1; ; i++) {
      try { return await gh(args); } catch (err) {
        if (i >= 3 || !/\b5\d\d\b|timeout|timed out|ECONNRESET|ETIMEDOUT|EAI_AGAIN|connection reset|error connecting/i.test(meldung(err))) throw err;
        await schlafe((o.ghPauseMs ?? 5_000) * i);
      }
    }
  };
  // Auch bei einem Takt mit langem Aufbau keinen zweiten Auftrag an denselben PR geben.
  const angefordert = new Set<string>();
  const neugestartet = new Map<string, string>(); // Ticket → Commit, dessen rote Jobs schon einmal neu gestartet wurden
  let fehler = '';
  let zonenFehler = '';
  let ticks = 0;
  let wartend: Ticket[] = [];
  const vorgaengerGemeldet = new Map<string, { text: string; seit: number }>();
  // Laufender oder fertiger, noch nicht übernommener Code-Prüfer (geprueft), höchstens einer. fertig setzt der Lauf, übernommen wird es am
  // Anfang der Wache (uebernimmPruefung): außerhalb des Takts schreibt niemand Zustand. Ein Dienst-Ende verwirft ihn.
  let pruefLauf: { t: string; schluessel: string; kopf: string; plan: number; pruefer: RolleKonfig; eigen?: boolean; fertig?: ReviewBewertung } | undefined;
  const wirdGeprueft = (t: string) => pruefLauf?.t === t && !pruefLauf.fertig;
  const bauWartet = new Map<string, string>(); // Ticket → Grund, warum sein Bau gerade nicht startet; je Tick neu
  // Ticket → Scope, der es sperrt, und seit wann. ponytail: nur im Speicher, nach einem Neustart beginnen die 30 Minuten neu.
  const waisen = new Map<string, { scope: string; seit: number }>();
  const repoSperre = repoWaechter(undefined, jetzt);
  const altbauGemeldet = new Set<string>(); // Ticket in Review mit Ordner alter Bauart: einmal je Prozess protokolliert

  const e = () => wf!.e;
  const s = () => e().tracker;
  // ponytail: Datei-Tracker (nur Demo) = Betrieb ohne GitHub: kein PR, kein Merge, keine Wache; das Ticket endet nach dem Bau „In Review“
  // mit gepushtem Zweig. Ein eigener PR-/Merge-Ersatz kommt erst, wenn typ = "datei" außerhalb der Demo gebraucht wird.
  const ohneGithub = () => s().typ === 'datei';
  // merge = "selbst" | "dirigent" (eigener, schmaler Pfad); undefined = "github" oder Schlüssel fehlt: Auto-Merge über GitHub wie bisher; ohne GitHub nie.
  const modus = () => { const m = e().merge; return ohneGithub() || !m || m === 'github' ? undefined : m; };
  // Eigene Scope-Namen der Demo (mit Unterstrich): Das Stoppen von dirigent-*.scope durch den echten Dienst trifft sie nicht.
  const scopePraefix = () => (ohneGithub() ? 'dirigent_demo-' : 'dirigent-');
  // Vor der ersten gültigen WORKFLOW.md (nur Status-Seite) deutsch.
  const T = (): Texte => TEXTE[wf?.e.sprache ?? 'de'];
  const aktiv = (t?: Ticket) => t?.status === s().laeuft && t.hatTag;
  const vomBot = (k: Kommentar) => botKommentar(k, s().bot_logins);
  const letzterStand = (ks: Kommentar[]) => ks.findLastIndex((k) => vomBot(k) && !istWarten(k.text));
  const beschreibung = (t?: Ticket) => beschreibungVon(t, e().freigabe_logins);
  const ablage = (t: string) => pfade(e(), t).ablage;
  const zustand = (t: string) => pfade(e(), t).zustand;
  // Ablage und Worktree der Session: bei als_benutzer nur über den Helfer bzw. git als A in der Hülle (klon.ts), sonst direkt wie bisher.
  const zugriff = () => ablageZugriff(e(), o.wegA);
  const namen = async (d: string) => (await zugriff().liste(d)).map((x) => x.name);
  const protokoll = (t: string, err: unknown) => {
    fehler = `${t}: ${meldung(err)}`;
    console.error(`[${t}] ${meldung(err)}`);
  };

  const datei = (t: string) => join(zustand(t), 'zustand.json');
  // Hash über Plantext (gesendeter 1-plan*.md zur Zweitmeinung) und Dateiliste: anderer Hash = neue Planversion.
  const planHash = (t: string, zweit: string, dateien: string[]) =>
    createHash('sha256').update(gesendet(zustand(t), zweit.replace('2-zweitmeinung', '1-plan')) + '\n' + JSON.stringify(dateien)).digest('hex');
  // Datensatz des Tickets. Fehlt er, einmalig aus laeufe, verarbeitetem Ergebnis und Tracker-Status bestimmen, nie mit Plan (also nie ein
  // Bau); die Kommentare wertet danach verarbeite von vorn aus.
  function datensatz(t: string, st?: Ticket): Zustand {
    const da = liesZustand(datei(t));
    if (da) return da;
    const z = neuerZustand();
    const lz = zeilen(t);
    const letzte = (...arten: string[]) => lz.findLastIndex((x) => arten.some((a) => x.startsWith(`${a} `)));
    // Gestartet oder „In Progress“: in der Planung.
    let phase: Phase = letzte('start') >= 0 || st?.status === s().laeuft ? 'plan' : 'neu';
    // In Review, oder angehalten nach dem Weg dorthin: PR offen (review) bzw. gemergt und Staging offen (merge).
    if (st?.status === s().review || (st?.status === s().blockiert && letzte('review-start', 'bereit', 'merge') > letzte('start'))) {
      phase = letzte('merge') > letzte('start') ? 'merge' : 'review';
    }
    let verarbeitet: { ergebnis?: string; pr?: string } = {};
    try { verarbeitet = JSON.parse(readFileSync(join(zustand(t), 'ergebnis.verarbeitet'), 'utf8')); } catch {}
    // Zuletzt verarbeitet „review“ und keine Session läuft: PR gemeldet, auch wenn danach der Merge-Schritt hielt.
    if (verarbeitet.ergebnis === 'review' && st && st.status !== s().laeuft && phase !== 'merge') phase = 'review';
    z.laeufe = zaehler(t);
    if (typeof verarbeitet.pr === 'string' && PR_URL.test(verarbeitet.pr)) z.pr = verarbeitet.pr;
    if (phase !== 'neu') z.verlauf.push({ von: 'neu', nach: phase, grund: 'eingelesen', zeit: jetzt() });
    z.phase = phase;
    mkdirSync(zustand(t), { recursive: true });
    schreibeZustand(datei(t), z);
    return z;
  }
  // Jede Änderung: lesen, ändern, atomar schreiben. Hier dockt die Board-Spiegelung an (phaseGeaendert).
  function aendere<R>(t: string, f: (z: Zustand) => R, st?: Ticket): R {
    const z = datensatz(t, st);
    const vorher = z.phase;
    const r = f(z);
    schreibeZustand(datei(t), z);
    if (z.phase !== vorher && o.phaseGeaendert) {
      try { void Promise.resolve(o.phaseGeaendert(t, z.phase)).catch((err) => protokoll(t, err)); } catch (err) { protokoll(t, err); }
    }
    return r;
  }
  const phaseNach = (t: string, nach: Phase, grund: string, st?: Ticket) => aendere(t, (z) => uebergang(z, nach, grund, jetzt()), st);
  // Kommentare seit dem letzten Mal auswerten, dann die jetzt gültigen Bereichs-Freigaben.
  // Eine FREIGABE-Zeile zählt nur für Bereiche, die der Dienst selbst aus dem gebundenen Plan und den Zonen berechnet (nicht aus dem Fragetext);
  // als Antwort auf einen Halt aus dem Bau für jede konfigurierte Zone.
  const freigaben = (t: string, ks: Kommentar[], beschreibung: string, zonen: Zone[]) =>
    aendere(t, (z) => {
      const wt = pfade(e(), t).worktree;
      verarbeite(z, ks, e().freigabe_logins, s().bot_logins, moeglicheBereiche((z.plan?.dateien ?? []).map((p) => relative(wt, resolve(wt, p))), zonen),
        imBau(arbeitsPhase(z)) ? zonen.map((x) => x.bereich) : []);
      return gueltigeFreigaben(z, beschreibung);
    });

  const zeilen = (t: string) => (existsSync(join(zustand(t), 'laeufe')) ? readFileSync(join(zustand(t), 'laeufe'), 'utf8').split('\n') : []);
  const zaehler = (t: string) => zeilen(t).filter((z) => z.startsWith('start ')).length;
  const hatClaudeSitzung = (t: string, z: Zustand) => z.claude_sitzung ?? zaehler(t) > 0;
  // Nacharbeits-Starts („start … nacharbeit“) zählen gegen max_nacharbeit; alte Ablagen ohne Markierung zählen wie bisher als Versuch.
  // Ein Nacharbeits-Lauf, den eine Abo-Limit-Pause beendet hat („ende limit“), zählt nicht mit (wie bei regulären Läufen).
  const nacharbeiten = (t: string) => {
    const z = zeilen(t);
    const limit = (i: number) => z.slice(i + 1).find((x) => x.startsWith('ende ') || x.startsWith('start '))?.startsWith('ende limit ') ?? false;
    return z.filter((x, i) => x.startsWith('start ') && x.endsWith(' nacharbeit') && !limit(i)).length;
  };
  // Für max_fortsetzungen: eine Abo-Limit-Pause („ende limit“) und Nacharbeit zählen nicht als Versuch. zaehler bleibt monoton (Fortsetzung, Zweigname).
  const versuche = (t: string) => Math.max(0, zaehler(t) - nacharbeiten(t) - zeilen(t).filter((z) => z.startsWith('ende limit ')).length);
  // Die stille Fortsetzung eines Nacharbeits-Laufs ist selbst Nacharbeit (Entscheid 12.12.2026): erkennbar am letzten Start.
  const letzterNacharbeit = (t: string) => zeilen(t).findLast((z) => z.startsWith('start '))?.endsWith(' nacharbeit') ?? false;
  // Halt-Text, wenn die Grenze der laufenden Art erreicht ist (Nacharbeit: max_nacharbeit, sonst max_fortsetzungen), sonst ''.
  const grenze = (t: string, na = letzterNacharbeit(t)) =>
    na
      ? nacharbeiten(t) >= e().max_nacharbeit ? T().grenzeNacharbeit(nacharbeiten(t), e().max_nacharbeit) : ''
      : versuche(t) >= e().max_fortsetzungen + 1 ? T().grenzeLaeufe(versuche(t), e().max_fortsetzungen) : '';
  const tokenText = (t: string) => T().tokenBisher(...summeLaeufe(zeilen(t)));
  const schreibeZeile = (t: string, z: string) => {
    mkdirSync(zustand(t), { recursive: true });
    appendFileSync(join(zustand(t), 'laeufe'), z + '\n');
  };
  // Dauerhafter Verlauf neben den Ablagen: überlebt das Aufräumen von Worktree und Ablage.
  const verbrauchDatei = () => join(e().worktrees, 'verbrauch.jsonl');
  const verbrauchText = () => (wf && existsSync(verbrauchDatei()) ? readFileSync(verbrauchDatei(), 'utf8') : '');
  const evalIndexDatei = () => join(e().worktrees, '.dirigent', 'evals', 'index.jsonl');
  let evalCache: { pfad: string; mtimeMs: number; size: number; inhalt: string } | null = null;
  const verbuche = (z: object) => appendFileSync(verbrauchDatei(), JSON.stringify({ zeit: new Date(jetzt()).toISOString(), ...z }) + '\n');
  const vollstaendigkeitVon = (l: Lauf): 'vollstaendig' | 'teilweise' | 'keine' => (l.nutzungVollstaendig ? 'vollstaendig' : l.hatNutzung ? 'teilweise' : 'keine');
  const schreibeEnde = (ein: Eintrag, grund: string) => {
    const l = ein.lauf;
    const wallMs = Math.max(0, jetzt() - l.start);
    const dauerS = Math.round(wallMs / 1000);
    schreibeZeile(l.ticket, `ende ${grund} ${l.tokens} ${l.cacheTokens}`);
    verbuche({
      ticket: l.ticket, phase: ein.bau ? 'bau' : 'plan', grund,
      tokens: l.hatNutzung ? l.tokens : null, cache: l.hatCache ? l.cacheTokens : null, dirigent: SHA,
      ram_peak_gb: gb(l.ramPeakGb), swap_peak_gb: gb(l.swapPeakGb),
      dauer_s: dauerS, wall_ms: wallMs, cli_dauer_ms: l.cliDauerMs, cli_api_dauer_ms: l.cliApiDauerMs,
      anbieter: l.anbieter, modell: l.modell, effort: l.effort, kosten_usd: l.kostenUsd,
      ...(l.kostenJeModell ? { kosten_je_modell: l.kostenJeModell } : {}), // volle Modell-IDs; `modell` ist nur der Alias
      vollstaendigkeit: vollstaendigkeitVon(l), nacharbeit: ein.nacharbeit,
      ...(l.limitInfo ? { limit: l.limitInfo } : {}),
    });
  };
  const doneVerbuchung = (t: string, titel: string, pr: string, zusaetze?: number, loeschungen?: number) => {
    let phasenMs: Record<string, number> | null = null;
    try {
      const z = liesZustand(datei(t));
      if (z) phasenMs = phasenDauerMs(z, jetzt());
    } catch {}
    // Titel für die Auswertung: das Ticket ist danach nicht mehr geladen. Gleiche Bereinigung wie bei den Benachrichtigungen.
    verbuche({ typ: 'done', ticket: t, titel: bereinigeBenachrichtigung(titel, bekannteSecretWerte(process.env, [e().benachrichtigung?.webhook_url])), pr, zusaetze, loeschungen, phasen_ms: phasenMs });
  };

  // PR eines Tickets: aus dem verarbeiteten Ergebnis, sonst über den Zweig agent/<t> bzw. agent/<t>-<n>; der neueste zählt.
  async function findePr(t: string) {
    if (ohneGithub()) return undefined;
    const gemerkt = liesZustand(datei(t))?.pr;
    if (gemerkt) return gemerkt;
    const verarbeitet = join(zustand(t), 'ergebnis.verarbeitet');
    const pr = existsSync(verarbeitet) ? JSON.parse(readFileSync(verarbeitet, 'utf8')).pr : undefined;
    // Der Link stammt aus dem ergebnis.json der Session: nur eine PR-URL geht an gh (kein Optionsargument).
    if (typeof pr === 'string' && PR_URL.test(pr)) return pr;
    // ponytail: nur die letzten 100 PRs des Repos; reicht, solange ein Ticket nicht hinter 100 neueren PRs liegt.
    // Fork-PRs (isCrossRepository) mit gleichem Zweignamen sind nie PRs des Tickets.
    const prs = JSON.parse(await gh(['pr', 'list', '--state', 'all', '--limit', '100', '--json', 'number,url,headRefName,isCrossRepository'])) as { number: number; url: string; headRefName: string; isCrossRepository?: boolean }[];
    return prs.filter((p) => p.isCrossRepository !== true && new RegExp(`^agent/${t}(-\\d+)?$`).test(p.headRefName)).sort((a, b) => b.number - a.number)[0]?.url;
  }

  async function frisch(st: Ticket, status = st.status) {
    const [neu] = await o.yt.staende([st.id]);
    return neu?.id === st.id && neu.status === status && neu.hatTag && neu.auto === st.auto ? neu : undefined;
  }

  // Kommentar zuerst, danach erneut prüfen, bevor der Status überschrieben wird.
  async function wechsle(st: Ticket, status: string, text?: string, vorher?: () => void) {
    if (text) {
      if (!await frisch(st)) return false;
      await kommentiere(st.id, text);
    }
    if (!await frisch(st)) return false;
    vorher?.();
    await o.yt.setzeStatus(st.id, status);
    return true;
  }

  // Hat das Ticket einen Datensatz, steht der Halt dort als blocked (mit der Phase davor im Verlauf). Ein kaputter Datensatz hält trotzdem.
  // modell: Text aus der Session; im Kommentar zeilenweise zitiert, die Dienst-Zeilen (text, dienst) stehen unzitiert davor/dahinter.
  async function halte(st: Ticket, art: BlockedArt, text: string, modell?: string, dienst = '') {
    const klar = modell === undefined ? text : `${text}${text ? ' ' : ''}${modell}${dienst}`;
    const kommentar = modell === undefined ? text : `${text}\n${zitiere(modell)}${dienst}`;
    if (!await wechsle(st, s().blockiert, `${V} ${T()[art]}: ${kommentar}\n\n${tokenText(st.id)}`)) return;
    let phase = 'blocked';
    if (existsSync(datei(st.id))) {
      try {
        phaseNach(st.id, 'blocked', art);
        phase = liesZustand(datei(st.id))?.phase ?? 'blocked';
      } catch (err) { console.error(`[${st.id}] ${meldung(err)}`); }
    }
    try {
      benachrichtiger.meldeBlocked({
        ticket: st.id,
        titel: st.titel,
        art,
        grund: klar,
        url: ticketLink(st.id),
        phase,
        zeit: new Date(jetzt()).toISOString(),
        konfig: e().benachrichtigung,
        sprache: e().sprache,
      });
    } catch {}
  }

  async function poste(t: string, nurAlte: boolean) {
    const a = ablage(t);
    const z = zugriff();
    // Nur nummerierte Markdown-Dateien (1-plan.md, 2-zweitmeinung-2.md, 5-zusammenfassung.md).
    const neu = (await z.liste(a)).filter((x) => /^\d+-[\w.-]+\.md$/.test(x.name) && (!nurAlte || jetzt() - x.mtime > 60_000)).map((x) => x.name).sort();
    if (!neu.length) return;
    const da = (await o.yt.kommentare(t)).filter(vomBot).map((k) => k.text);
    for (const f of neu) {
      let text: string;
      try { text = await z.lies(join(a, f), ABLAGE_MAX); } catch (err) {
        // Beiseite legen statt jeden Takt erneut scheitern; der Halt kommt über das fehlende Ergebnis.
        console.error(`[${t}] ${meldung(err)}`);
        await z.benenne(join(a, f), join(a, `${f}.abgelehnt`));
        continue;
      }
      await sende(t, f, text, da);
      await z.loesche(join(a, f));
    }
  }
  // Posten (falls noch nicht da), dann Text in den Dienst-Zustand (für die Session nur lesbar, bei als_benutzer über den Export).
  async function sende(t: string, f: string, text: string, da: string[]) {
    const kopf = `${V} ${f}\n\n`;
    if (!da.some((k) => k.startsWith(kopf))) await kommentiere(t, kopf + text);
    mkdirSync(zustand(t), { recursive: true });
    writeFileSync(join(zustand(t), `${f}.gesendet`), text);
    spiegleZustand(e(), t);
  }

  // Prüfung des Projekts vor der Übergabe (pruefung, nur als_benutzer): dort pusht der Dienst, die Push-Hooks des Repos laufen nie.
  // Läuft im Klon der Session: eine Qualitätshilfe, kein Nachweis. Rückgabe: der geprüfte Kopf (der Aufrufer vergleicht ihn mit dem
  // importierten), oder unter welchem Namen ergebnis.json abzulegen ist (Nacharbeit, Halt).
  // Zeile „pruefung-ok <Kopf> <Befehl>“ in laeufe: dieser Stand hat mit diesem Befehl bestanden, eine Wiederholung überspringt ihn.
  // Hält den Takt bis zu pruefung_min an (docs/referenz.de.md „Prüfung vor der Übernahme“).
  async function pruefe(st: Ticket): Promise<{ sha: string } | { ablegen: 'ergebnis.verarbeitet' | 'ergebnis.kaputt' }> {
    const t = st.id;
    const halt = async (text: string) => { await halte(st, 'angehalten', text); return { ablegen: 'ergebnis.kaputt' as const }; };
    const { head, status } = await klon.stand(e(), t, o.wegA);
    if (status.length) return halt(T().uebergabe(T().uebergabeOffen(status.slice(0, 5).join(', ')))); // derselbe Halt wie bei der Entgegennahme
    const marke = `pruefung-ok ${head} ${createHash('sha256').update(e().pruefung!).digest('hex').slice(0, 12)}`;
    if (zeilen(t).includes(marke)) return { sha: head };
    const url = e().testdb ? liesStand(e(), t)?.url : undefined;
    if (e().testdb && !url) return halt(T().pruefungOhneDb);
    console.log(`[${t}] Prüfung vor der Übernahme (höchstens ${pruefungMin(e())} min)`);
    let r: Awaited<ReturnType<typeof fuehrePruefungAus>>;
    try { r = await fuehrePruefungAus(e(), t, url, o.wegA); } catch (err) {
      if (err instanceof PruefungFehler) return halt(err.message);
      throw err;
    }
    // Von außen beendet (meist das Stoppen des Dienstes): keine Aussage über das Projekt, einmal je Stand neu versuchen; ergebnis.json bleibt liegen.
    const abbruch = `pruefung-abbruch ${head}`;
    if (r.code === 'signal' && !zeilen(t).includes(abbruch)) { schreibeZeile(t, abbruch); throw new Error('Prüfung vor der Übernahme abgebrochen, wird wiederholt'); }
    let grund = r.code === 'frist' ? T().pruefungFrist(pruefungMin(e())) : r.code === 'signal' ? T().pruefungSignal : r.code ? T().pruefungExit(r.code) : '';
    let geaendert: string[] = [];
    if (!grund) {
      const danach = await klon.stand(e(), t, o.wegA);
      if (danach.head === head && !danach.status.length) { schreibeZeile(t, marke); return { sha: head }; }
      grund = T().pruefungVeraendert;
      geaendert = ['', `HEAD ${head} → ${danach.head}`, ...danach.status.slice(0, 50)]; // Namen wählt die Session: nur ins Log, nie in den Kommentar
    }
    mkdirSync(zustand(t), { recursive: true });
    writeFileSync(join(zustand(t), 'pruefung-fehler.log'), bereinigeGeheimnisse([`$ ${e().pruefung}`, `(${grund})`, '', r.ausgabe, ...geaendert, ''].join('\n'), { bekannt: bekannteSecretWerte(process.env, [e().benachrichtigung?.webhook_url]) }));
    spiegleZustand(e(), t);
    // Reihenfolge Grenze → Auftrag → Kommentar und Status (nacharbeit) → Ablage (Aufrufer): Nach einem Abbruch dazwischen liegt der Auftrag schon,
    // die nächste Auswertung legt nur noch ab. nacharbeit prüft dieselbe Grenze und schreibt denselben Auftrag noch einmal.
    const auftrag = T().pruefungAuftrag(grund, join(exportVon(e(), t), 'pruefung-fehler.log'));
    if (nacharbeiten(t) < e().max_nacharbeit) schreibeAtomar(join(zustand(t), 'auftrag'), auftrag);
    await nacharbeit(st, auftrag);
    return { ablegen: 'ergebnis.verarbeitet' };
  }
  const auftragLiegt = (t: string, kopf: (x: Texte) => string) => { const f = join(zustand(t), 'auftrag'); return existsSync(f) && Object.values(TEXTE).some((x) => readFileSync(f, 'utf8').startsWith(kopf(x))); };

  // Feld „inbetriebnahme“ eines „review“: gültig → gespeichert (ersetzt die alte Liste ganz); fehlt es, gilt die Liste eines früheren Laufs weiter.
  // Ein ungültiges Feld löscht auch die alte Liste, sonst gingen neue Schritte still verloren. Ohne Liste bekommt die Session je Planversion einmal den Auftrag, ergebnis.json neu zu schreiben; danach Halt. false = nicht weiter,
  // ergebnis.json nur ablegen. Reihenfolge Auftrag → Zeile → nacharbeit (Vorbild pruefe): Nach einem Abbruch dazwischen liegt der Auftrag schon.
  // Die Zeile „inbetriebnahme-gefragt <plan>“ steht auch bei erreichter Grenze: schliesseAb hielte das Ticket sonst für Altbestand.
  async function inbetriebnahmeDa(st: Ticket, feld: unknown): Promise<boolean> {
    const t = st.id;
    const neu = schritteAus(feld);
    if (feld !== undefined) aendere(t, (z) => { if (neu) z.inbetriebnahme = neu; else delete z.inbetriebnahme; });
    const z = datensatz(t, st);
    if (z.inbetriebnahme) return true;
    const zeile = `inbetriebnahme-gefragt ${z.plan?.n ?? 0}`;
    const gefragt = zeilen(t).includes(zeile);
    const liegt = auftragLiegt(t, (x) => x.inbetriebKopf);
    if (gefragt && !liegt) { await halte(st, 'angehalten', T().inbetriebFehlt(s())); return false; }
    const auftrag = T().inbetriebAuftrag(!e().als_benutzer);
    if (!liegt && nacharbeiten(t) < e().max_nacharbeit) schreibeAtomar(join(zustand(t), 'auftrag'), auftrag);
    if (!gefragt) schreibeZeile(t, zeile);
    if (!liegt) await nacharbeit(st, auftrag);
    return false;
  }

  // als_benutzer: Übergabe an den Dienst (uebernahme.ts). entgegennahme: Zweig, Kopf und Arbeitsbaum liest der Dienst als A, das Bundle erzeugt A
  // gegen die festgelegte Basis-SHA (festeBasis), Stoppzonen aus derselben Basis. uebergabe: Push und PR genau dieses Stands. Ohne GitHub
  // (Datei-Tracker der Demo) nur der Push, kein PR.
  // stand: aus welchem Ticket-Stand die Freigaben der Beschreibung gelten; vor dem Push frisch vom Tracker, eine entzogene Freigabe zählt nicht mehr.
  // Nicht lesbar oder inzwischen geändert (Status, Tag): Fehler, kein Push; der nächste Takt wertet neu aus (ergebnis.json liegt noch).
  const uebergabeOpts = (st: Ticket, stand: () => Promise<Ticket | undefined>) => ({
    ticket: st.id, basisZweig: basisZweig(e()), zustand: zustand(st.id), repo: e().repo,
    git: (args: string[], env?: Record<string, string>) => befehl('git', args, e().repo, 5 * 60_000, undefined, env),
    zonen: async (liste: string[], basis: string) => {
      const jetzig = await stand();
      if (!jetzig) throw new Error('Ticket vor dem Push geändert, Übergabe wird neu ausgewertet');
      const [treffer] = await stoppzonenTreffer(st.id, beschreibung(jetzig), liste, undefined, basis);
      return treffer ? T().reviewMitZone(treffer[0], treffer[1]) : undefined;
    },
  });
  async function entgegennahme(st: Ticket, basis: string) {
    const { zweig, head, status } = await klon.stand(e(), st.id, o.wegA);
    return nimmEntgegen({ ...uebergabeOpts(st, async () => st), basis, a: { zweig, head, offen: status }, bundle: (b) => klon.bundle(e(), st.id, b, 'HEAD', o.wegA) }, T());
  }
  const uebergabe = (st: Ticket, g: Entgegengenommen, text: string) => uebernimm({
    ...uebergabeOpts(st, () => frisch(st)), gh: ohneGithub() ? undefined : async (args) => gh(args),
    titel: bereinigeGeheimnisse(`${st.titel} [${st.id}]`), text: bereinigeGeheimnisse(text),
  }, g, T());
  // N-B: Basis-SHA vor dem Import einmal festlegen (origin/<basis> des Dienstes, frisch geholt) und A's Klon über den Spiegel auf denselben
  // Stand bringen; Bundle, Voraussetzungen und Stoppzonen nutzen dann dieselbe Basis.
  // Wiederaufnahme: gibt es für A's aktuellen Zweig und Kopf schon einen Übergabe-Eintrag, gilt dessen gespeicherte Basis (die Übergabe
  // bleibt konsistent, auch wenn origin weiterzog).
  async function festeBasis(t: string) {
    await git(['fetch', '-q', 'origin', basisZweig(e())]);
    const { zweig, head } = await klon.stand(e(), t, o.wegA);
    const gespeichert = liesUebernahme(zustand(t)).filter((x) => x.zweig === zweig && x.sha === head).at(-1)?.basis;
    const basis = gespeichert ?? (await git(['--no-replace-objects', 'rev-parse', '--verify', '-q', `refs/remotes/origin/${basisZweig(e())}^{commit}`])).trim();
    await aktualisiereSpiegel(e());
    await klon.hole(e(), t, basisZweig(e()), o.wegA);
    return basis;
  }

  // Ohne stoppzonen_datei die festen Zonen und die Tabelle [stoppzonen] aus WORKFLOW.md (zonenVon liest dann nichts, ref ist egal).
  // ref: Stand, aus dem die Zonen gelesen werden (Standard origin/<basis>); die Übergabe bei als_benutzer gibt die gebundene Basis-SHA und
  // liest dann ohne Ersatz-Objekte (--no-replace-objects).
  const ladeZonen = async (ref?: string) => {
    const d = e().stoppzonen_datei;
    return d ? zonenAus(await git([...(ref ? ['--no-replace-objects'] : []), 'show', `${ref ?? `origin/${basisZweig(e())}`}:${d}`]), d, e().stoppzonen_stufe) : zonenVon(e().repo, basisZweig(e()), undefined, undefined, e().stoppzonen);
  };

  // Absolute Pfade aus dem Plan werden relativ zum Worktree.
  // Je Treffer [pfad, bereich, fest]; fest = keine FREIGABE-Zeile öffnet ihn.
  // Freigaben aus dem Datensatz (nach Auswertung neuer Kommentare).
  async function stoppzonenTreffer(t: string, beschreibung: string, liste: string[], ks?: Kommentar[], ref?: string) {
    const wt = pfade(e(), t).worktree;
    const zonen = await ladeZonen(ref);
    const fg = freigaben(t, ks ?? await o.yt.kommentare(t), beschreibung, zonen);
    return liste.map((p) => relative(wt, resolve(wt, p))).flatMap((p): [string, string, boolean][] => {
      const b = bereichVon(p, zonen, fg);
      return b ? [[p, b, festerBereich(p, zonen) !== null]] : [];
    });
  }

  // Der PR-Link kommt aus der Session. Maßgeblich ist origin des konfigurierten Repos.
  // gruen: nur in den neuen Modi; die Head-SHA, die die Wache in diesem Tick aus statusCheckRollup grün gesehen hat. Ohne gruen merged
  // dort nichts (Review-Abschluss, holeMergeNach): PR und Stoppzonen prüfen, dann „In Review“.
  async function mergeSchritt(st: Ticket, pr?: string, stand?: PrStand, selbst = false, gruen?: string) {
    const t = st.id;
    const stopp = async (text: string) => {
      await halte(st, 'angehalten', text);
      return 'halt';
    };
    // Merge (auch Auto-Merge einschalten) nur aus der Phase review und mit gespeichertem Plan; sonst fail-closed beim Aufrufer.
    const z = datensatz(t, st);
    if (z.phase !== 'review') throw new ZustandFehler(`Merge nur aus review, Phase ist ${z.phase}`);
    if (!z.plan) throw new ZustandFehler('Merge nur mit gespeichertem Plan');
    if (typeof pr !== 'string' || !PR_URL.test(pr)) {
      // Neues Ergebnis ohne gültigen Link: den alten Link vergessen, sonst holte „Ready“ den Merge des früheren PR nach (findePr sucht dann den neuesten).
      if (z.pr) aendere(t, (x) => { delete x.pr; });
      return stopp(`${T().autoMergeNicht}: ${T().ohnePrLink(pr)}`);
    }
    try {
      let p: PrStand = stand ?? JSON.parse(await ghNochmal(['pr', 'view', pr, '--json', PR_FELDER]));
      const origin = (await git(['remote', 'get-url', 'origin'])).trim();
      const repo = /^(?:https:\/\/|ssh:\/\/git@|git@)github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(origin)?.[1];
      const nr = pr.split('/').at(-1);
      const head = `${p.headRepositoryOwner?.login}/${p.headRepository?.name}`;
      if (!repo || pr !== p.url || pr.toLowerCase() !== `https://github.com/${repo}/pull/${nr}`.toLowerCase()
        || p.baseRefName !== basisZweig(e()) || p.isCrossRepository !== false || head.toLowerCase() !== repo.toLowerCase()) {
        return stopp(T().fremderPr(pr, head, p.baseRefName, basisZweig(e())));
      }
      if (!new RegExp(`^agent/${t}(-\\d+)?$`).test(p.headRefName)) return stopp(T().fremderZweig(pr, p.headRefName));
      // Geprüften PR sofort merken, vor jedem weiteren Halt: findePr fände sonst beim Folgezweig agent/<T>-<n> den alten, gemergten PR.
      if (z.pr !== pr) aendere(t, (x) => { x.pr = pr; });
      if (p.state !== 'OPEN' && st.status === s().bereit) return 'zu';
      if (p.state === 'CLOSED') return stopp(T().geschlossen);
      if (!['OPEN', 'MERGED'].includes(p.state) || !/^[0-9a-f]{40}$/.test(p.headRefOid)) return stopp(T().prUnklar(pr));
      // als_benutzer: gemergt wird nur der vom Dienst übernommene und geprüfte Stand (uebernahme.json), auch bei späteren Wachen.
      // Direkt nach dem Push kann GitHub kurz noch den alten Kopf melden: dann bis zu dreimal neu lesen.
      const kopfOk = () => kopfUebernommen(zustand(t), p.headRefName, p.headRefOid);
      for (let i = 0; e().als_benutzer && p.state === 'OPEN' && !stand && !kopfOk() && i < 3; i++) {
        await schlafe((o.ghPauseMs ?? 5_000) * (i + 1));
        p = JSON.parse(await ghNochmal(['pr', 'view', pr, '--json', PR_FELDER]));
      }
      if (e().als_benutzer && p.state === 'OPEN' && (!kopfOk() || p.baseRefName !== basisZweig(e()) || !/^[0-9a-f]{40}$/.test(p.headRefOid))) return stopp(T().uebergabeKopf(pr, p.headRefOid));

      // Eine JSON-Zeile je Datei, damit auch Zeilenumbrüche im Namen erhalten bleiben.
      const roh = await gh(['api', '--hostname', 'github.com', '--paginate', `repos/${repo}/pulls/${nr}/files?per_page=100`, '--jq', '.[] | [.status,.filename,.previous_filename] | @json']);
      const dateien = roh.split('\n').filter(Boolean).map(z => JSON.parse(z) as [string, string, string | null]);
      if (dateien.length >= 3000 && selbst) return stopp(T().zuVieleDateien(pr, dateien.length));
      if (!dateien.length || dateien.length >= 3000 || dateien.length !== p.changedFiles
        || dateien.some(d => !Array.isArray(d) || d.length !== 3 || !d[0] || !d[1] || typeof d[1] !== 'string'
          || (d[0] === 'renamed' && !d[2]) || (d[2] != null && typeof d[2] !== 'string'))
        || new Set(dateien.map(d => d[1])).size !== dateien.length) return stopp(T().prUnklar(pr));
      const pfadListe = dateien.flatMap(([, neu, alt]) => alt ? [neu, alt] : [neu]);
      if (!stand) await git(['fetch', '-q', 'origin', basisZweig(e())]);
      // Nicht bei als_benutzer: dort ist der PR-Kopf der übernommene Commit (kopfOk oben), A's Klon belegt nichts mehr.
      if (st.status === s().laeuft && !e().als_benutzer) {
        const wt = pfade(e(), t).worktree;
        const diff = await git(['-C', wt, 'diff', '--name-only', '--no-renames', '-z', `origin/${basisZweig(e())}...HEAD`]);
        pfadListe.push(...diff.split('\0').filter(Boolean), ...arbeitsbaum(wt));
      }
      const ks = await o.yt.kommentare(t);
      const aktuell = await frisch(st);
      if (!aktuell) return 'fremd';
      const [treffer] = await stoppzonenTreffer(t, beschreibung(aktuell), pfadListe, ks);
      if (treffer) {
        const [pfad, bereich] = treffer;
        return stopp(selbst ? T().gruenMitZone(pr, pfad, bereich) : st.status === s().laeuft
          ? T().reviewMitZone(pfad, bereich) : T().mergeNichtNachgeholt(pfad, bereich));
      }
      if (p.state === 'OPEN') {
        const vorMerge = await frisch(st);
        if (!vorMerge || beschreibung(vorMerge) !== beschreibung(aktuell)) return 'fremd';
        if (p.isDraft) return stopp(`${T().autoMergeNicht}: ${T().draftPr(pr, s())}`);
        if (modus()) {
          // Einziger Merge der neuen Modi: genau die grün gesehene SHA, nie --auto, nicht solange Auto-Merge noch ausgeschaltet wird.
          if (modus() === 'dirigent' && gruen && gruen === p.headRefOid && !p.autoMergeRequest && !ausListe().some((x) => x.pr === pr)) {
            await gh(['pr', 'merge', pr, '--squash', '--match-head-commit', gruen]);
            angefordert.add(pr);
          }
        } else if (selbst || !p.autoMergeRequest) {
          // Mutationen nie blind wiederholen. Die nächste Wache prüft wieder von vorn.
          await gh(['pr', 'merge', pr, '--squash', ...(selbst ? [] : ['--auto']), '--match-head-commit', p.headRefOid]);
          angefordert.add(pr);
        }
      }
      return 'ok';
    } catch (err) {
      // Neue Modi: neuer Kopf zwischen Prüfung und Merge → kein Halt, der nächste Tick prüft die neue SHA.
      if (modus() && gruen && /head.*(?:match|changed|modified)|sha.*(?:match|changed)/i.test(meldung(err))) return 'warten';
      if (stand && !(err instanceof SyntaxError) && !/head.*(?:match|changed|modified)|sha.*(?:match|changed)/i.test(meldung(err))) throw err;
      return stopp(`${T().autoMergeNicht}: ${meldung(err)}`);
    }
  }

  // Ergebnis der Session in den Dienst-Zustand: eigene Datei mit dem schon gelesenen Inhalt (atomar), dann aus der Ablage löschen.
  // Kein renameSync der Quelle: ein Symlink oder eine Datei der Session (Besitz, Hardlink) wanderte sonst in den Zustand.
  // Absturz zwischen Archiv und Löschen: werteAusInnen erkennt das liegengebliebene ergebnis.json (bereitsVerarbeitet).
  const legeAb = async (t: string, quelle: string, name: string, inhalt: string) => {
    schreibeAtomar(join(zustand(t), name), inhalt);
    await zugriff().loesche(quelle);
  };
  // Gleicher Inhalt wie ergebnis.verarbeitet und nicht neuer als das Archiv: schon verarbeitet, nur noch löschen.
  // Die mtime trennt das vom gleichlautenden neuen Ergebnis eines späteren Laufs (bei als_benutzer die mtime aus der Liste des Helfers:
  // dieselbe Uhr, derselbe Vergleich wie bisher).
  const bereitsVerarbeitet = async (t: string, datei: string) => {
    const archiv = join(zustand(t), 'ergebnis.verarbeitet');
    try {
      const d = await zugriff().da(datei);
      return !!d && d.mtime <= lstatSync(archiv).mtimeMs && (await zugriff().lies(datei, ABLAGE_MAX)) === readFileSync(archiv, 'utf8');
    } catch { return false; }
  };

  // Fehlt die Zweitmeinung zum neuesten Plan, bekommt die Session je Plan-Nummer einmal den Auftrag, sie nachzuholen. true = kein Halt.
  // Datei „zm-auftrag“ = Lauf steht noch aus, Zeile „zm-auftrag <n>“ in „laeufe“ = für Plan n schon versucht. Erst die Datei, dann die Zeile:
  // nach einem Absturz dazwischen läuft die nächste Auswertung einfach noch einmal. Eigene Datei statt „auftrag“, sonst zählte der Lauf als Nacharbeit.
  // Bewusst einfach: nur für Claude als Planer mit Sitzung (nur die Fortsetzungs-Vorlage trägt {{auftrag}}); zweitVeraltet bleibt ein Halt.
  const holeZweitNach = (t: string, st: Ticket, zweit: string) => {
    const planDatei = zweit.replace('2-zweitmeinung', '1-plan');
    if (!gesendet(zustand(t), planDatei) || rollenVon(e()).planer.anbieter !== 'claude' || !hatClaudeSitzung(t, datensatz(t, st))) return false;
    const auftrag = join(zustand(t), 'zm-auftrag');
    const zeile = `zm-auftrag ${/-(\d+)\.md$/.exec(zweit)?.[1] ?? 1}`;
    if (zeilen(t).includes(zeile)) return existsSync(auftrag);
    schreibeAtomar(auftrag, T().zweitAuftrag(planDatei));
    schreibeZeile(t, zeile);
    return true;
  };

  // Fehler im Datensatz (kaputt, fremde Version, verbotener Übergang): Ticket hält mit Klartext, kein Start, kein Merge.
  // Ein liegendes ergebnis.json wird beiseitegelegt, sonst scheiterte jeder Tick daran.
  async function zustandHalt(t: string, err: unknown, status: string[]) {
    if (!(err instanceof ZustandFehler)) throw err;
    console.error(`[${t}] ${err.message}`);
    const erg = join(ablage(t), 'ergebnis.json');
    if (await zugriff().da(erg)) {
      let roh = '';
      try { roh = await zugriff().lies(erg, ABLAGE_MAX); } catch {}
      await legeAb(t, erg, 'ergebnis.kaputt', roh);
    }
    const [st] = await o.yt.staende([t]);
    if (st?.id === t && st.hatTag && status.includes(st.status)) await halte(st, 'angehalten', T().zustandFehler(err.message));
  }

  async function werteAus(t: string, x: { bau?: boolean; grund?: string; code?: number | null; lauf?: Lauf }) {
    try { await werteAusInnen(t, x); } catch (err) { await zustandHalt(t, err, [s().laeuft]); }
  }

  async function verbucheAblageStatistik(t: string, a: string) {
    // Statistik der Zweitmeinung: in der Hülle ist verbrauch.jsonl nur lesbar, also verbucht dirigent sie hier.
    const statDatei = '.zm-statistik.jsonl';
    if (!(await namen(a)).includes(statDatei)) return;
    const pfad = join(a, statDatei);
    let roh = '';
    try { roh = await zugriff().lies(pfad, ABLAGE_MAX); } catch (err) { console.error(`[${t}] ${meldung(err)}`); }
    for (const z of roh.split('\n')) { try { if (z.trim()) verbuche({ ...JSON.parse(z), ticket: t, typ: 'zweitmeinung' }); } catch {} }
    await zugriff().loesche(pfad);
  }

  async function werteAusInnen(t: string, x: { bau?: boolean; grund?: string; code?: number | null; lauf?: Lauf }) {
    const a = ablage(t);
    await verbucheAblageStatistik(t, a);
    const [st] = await o.yt.staende([t]);
    if (st?.id !== t || !aktiv(st)) return;
    await poste(t, false);
    const datei = join(a, 'ergebnis.json');
    let erg: { ergebnis?: string; text?: string; pr?: string; dateien?: string[]; inbetriebnahme?: unknown } | null = null;
    let kaputt = '';
    let roh = '';
    const weg = (name: string) => legeAb(t, datei, name, roh);
    if (await bereitsVerarbeitet(t, datei)) await zugriff().loesche(datei);
    if (await zugriff().da(datei)) {
      try {
        erg = JSON.parse(roh = await zugriff().lies(datei, ABLAGE_MAX));
        if (!erg?.ergebnis || !['review', 'blocked', 'plan'].includes(erg.ergebnis)) throw new Error(`unbekanntes ergebnis ${JSON.stringify(erg?.ergebnis)}`);
        if (erg.ergebnis === 'plan' && !dateiliste(erg.dateien)) throw new Error('plan ohne Liste „dateien“');
      } catch (err) {
        kaputt = T().kaputt(meldung(err));
        erg = null;
        // Beiseite legen, sonst wertet jeder Tick dieselbe Datei aus und startet nie.
        await weg('ergebnis.kaputt');
      }
    }
    const zweit = zweitmeinungZu(await namen(a), zustand(t));
    const bauPhase = imBau(arbeitsPhase(datensatz(t, st)));
    const bau = x.bau ?? bauPhase;
    if ((erg?.ergebnis === 'review' && !bau) || (erg?.ergebnis === 'plan' && bau)) {
      await halte(st, 'angehalten', bau ? T().planImBau : T().reviewOhneBau);
      return weg('ergebnis.kaputt');
    }
    const meinung = gesendet(zustand(t), zweit);
    if ((erg?.ergebnis === 'review' || erg?.ergebnis === 'plan') && !meinung) {
      // Nachgeholt wird im nächsten Takt: Ticket bleibt „In Progress“, ergebnis.json wird unten wie sonst verarbeitet.
      if (erg.ergebnis !== 'plan' || !holeZweitNach(t, st, zweit)) await halte(st, 'angehalten', T().zweitFehlt(erg.ergebnis, zweit));
    } else if (erg?.ergebnis === 'plan' && !gesendet(zustand(t), zweit.replace('2-zweitmeinung', '1-plan'))) {
      await halte(st, 'angehalten', T().planFehlt);
    } else if (erg?.ergebnis === 'plan'
      && !meinung.includes(planMarke(gesendet(zustand(t), zweit.replace('2-zweitmeinung', '1-plan'))))) {
      // Die Zweitmeinung trägt den Hash des geprüften Plans (pruefer.ts); ein danach geänderter Plan gilt nicht als geprüft.
      await halte(st, 'angehalten', T().zweitVeraltet);
    } else if (erg?.ergebnis === 'plan') {
      // Stoppzonen im Plan halten auch agent-auto an; die Bereichsnamen im Text machen FREIGABE-Zeilen gültig.
      const treffer = await stoppzonenTreffer(t, beschreibung(st), erg.dateien!);
      const nenne = (l: typeof treffer) => l.map(([p, b]) => T().zone(p, b)).join(', ');
      const frei = treffer.filter(([, , f]) => !f);
      const fest = treffer.filter(([, , f]) => f);
      // Feste Zonen nie mit FREIGABE anbieten: die Zeile öffnet sie nicht, die Session liefe in die Sperre.
      const zusatz = (frei.length ? T().stoppzonenImPlan(nenne(frei)) : '')
        + (fest.length ? T().festeZonenImPlan(nenne(fest)) : '')
        // Blinde Zweitmeinung zählt nicht als Prüfung: immer nennen, auch agent-auto hält dafür an.
        + (/^Urteil: blind\b/m.test(meinung) ? T().zweitBlind : '');
      // Ohne Freigabe-Pflicht bleibt das Ticket „In Progress“, der nächste Tick setzt mit der Bau-Phase fort.
      const phase = zusatz || !st?.auto ? 'freigabe' : 'auto';
      // Erst den Plan speichern (neue Version bei anderem Hash), dann fragen: Antworten danach gehören zu dieser Version.
      aendere(t, (z) => {
        neuerPlan(z, { hash: planHash(t, zweit, erg!.dateien!), dateien: erg!.dateien!, zweit });
        uebergang(z, phase, 'Plan abgegeben', jetzt());
      });
      if (phase === 'freigabe') await halte(st, 'frage', `${T().planZurFreigabe}:`, erg.text ?? T().ohneText, zusatz);
    } else if (erg?.ergebnis === 'review' && e().als_benutzer && auftragLiegt(t, (x) => x.pruefungKopf)) {
      // Abbruch nach einer nicht bestandenen Prüfung: der Auftrag liegt schon, ergebnis.json wird unten nur abgelegt; der nächste Start nimmt ihn mit.
    } else if (erg?.ergebnis === 'review' && !ohneGithub() && !await inbetriebnahmeDa(st, erg.inbetriebnahme)) {
      // Vor Import, Push und Merge-Schritt: nachgefragt oder angehalten, ergebnis.json wird unten nur abgelegt.
    } else if (erg?.ergebnis === 'review') {
      // als_benutzer: zuerst importieren (samt Stoppzonen); der Push nimmt danach nur noch diesen Commit aus dem Dienst-Repo.
      let g: Entgegengenommen | undefined;
      if (e().als_benutzer) {
        const r = await entgegennahme(st, await festeBasis(t));
        if ('halt' in r) {
          await halte(st, 'angehalten', r.halt);
          return weg('ergebnis.kaputt');
        }
        g = r;
        if (e().pruefung) {
          const p = await pruefe(st);
          if ('ablegen' in p) return weg(p.ablegen);
          if (p.sha !== g.sha) { // auch bei übersprungenem Befehl (pruefung-ok)
            await halte(st, 'angehalten', T().pruefungStand(p.sha, g.sha));
            return weg('ergebnis.kaputt');
          }
        }
      }
      // als_benutzer: die Session pusht nicht; der Dienst pusht den importierten Commit und öffnet den PR (uebernahme.ts).
      // Ohne als_benutzer bleibt alles wie bisher (PR-Link aus ergebnis.json).
      let pr = erg.pr;
      if (g) {
        const r = await uebergabe(st, g, gesendet(zustand(t), '5-zusammenfassung.md') || erg.text || T().ohneText);
        if ('halt' in r) {
          await halte(st, 'angehalten', r.halt);
          await weg('ergebnis.kaputt');
          return;
        }
        pr = r.pr;
        // Den vom Dienst erzeugten PR schon hier merken, nicht erst in mergeSchritt: scheitert dort das Lesen des PR (GitHub-5xx), findet
        // findePr sonst beim Folgezweig agent/<T>-<n> den alten, schon gemergten PR.
        if (pr) aendere(t, (z) => { z.pr = pr; });
      }
      phaseNach(t, 'review', 'PR gemeldet');
      // Ohne GitHub kein Merge-Schritt: „In Review“ mit dem gepushten Zweig; ergebnis.json wird unten wie sonst verarbeitet.
      if (ohneGithub()) {
        const zweig = g ? g.zweig : (await git(['-C', pfade(e(), t).worktree, 'branch', '--show-current'])).trim();
        schreibeZeile(t, `review-start ${jetzt()}`);
        if (await wechsle(st, s().review, `${V} ${T().bauFertigOhnePr(erg.text ?? '', zweig)}\n\n${tokenText(t)}`)) await entschlacke(e(), t, undefined, o.wegA);
      }
      const merge = ohneGithub() ? 'ohne' : await mergeSchritt(st, pr);
      if (merge === 'fremd') return;
      if (merge === 'ok') {
        schreibeZeile(t, `review-start ${jetzt()}`);
        const m = modus();
        if (await wechsle(st, s().review, `${V} ${m ? T().prWartet(m, pr!, erg.text ?? '') : T().prOffen(erg.text ?? '', pr)}\n\n${tokenText(t)}`)) await entschlacke(e(), t, undefined, o.wegA);
      }
    } else if (erg?.ergebnis === 'blocked') {
      await halte(st, 'frage', '', erg.text ?? T().ohneText);
    } else if (x.grund === 'haenger') {
      await halte(st, 'angehalten', `${T().haenger(e().haenger_min)}${kaputt}`);
    } else if (x.grund === 'zeit') {
      // Einmal je Ticket still fortsetzen wie bei der Rundengrenze (Entscheid 05.12.2026); die Zeilen „ende zeit“ in „laeufe“ überleben Neustarts.
      if (zeilen(t).filter((z) => z.startsWith('ende zeit ')).length >= 2) await halte(st, 'angehalten', `${T().laufzeit(e().max_lauf_min)}${kaputt}`);
    } else if (x.lauf?.limitBis && x.lauf.anbieter === 'claude') {
      const neuQuelle = x.lauf.limitResetBekannt ? 'cli_reset' : 'fallback';
      if (x.lauf.limitBis >= pauseBis || !pauseQuelle) pauseQuelle = neuQuelle;
      pauseBis = Math.max(pauseBis, x.lauf.limitBis);
      merkeLimit(x.lauf);
      writeFileSync(pauseDatei(), String(pauseBis));
      speichereLimit();
    } else if (x.code !== undefined && x.code !== 0 && !x.lauf?.maxRunden) {
      await halte(st, 'angehalten', `${T().exit(String(x.code), x.lauf?.fehlerText ?? '')}${kaputt}`);
    } else if (grenze(t)) {
      await halte(st, 'angehalten', `${grenze(t)}${kaputt}`);
    }
    if (erg) await weg('ergebnis.verarbeitet');
  }

  // Halt am Merge-Schritt, der Betreiber stellt auf „Ready“: den Schritt selbst nachholen statt einer Session, die nicht mergen darf.
  // Hat er seit dem Halt etwas dazugeschrieben, geht es an die Session: Sonst würde der PR gemergt, ohne dass jemand seine Auflage liest.
  // „wartet auf …“ zählt nicht als Halt (wie in starte): Davor kann die Auflage stehen, und ohne Auflage braucht es danach keine Session.
  async function holeMergeNach(st: Ticket) {
    const t = st.id;
    const ks = await o.yt.kommentare(t);
    const i = letzterStand(ks);
    const letzte = ks[i]?.text ?? '';
    if (!istHalt(letzte, (x) => x.autoMergeNicht) && !istHalt(letzte, (x) => x.reviewHalt)) return false;
    if (ks.slice(i + 1).some((k) => vonFreigabe(k, e().freigabe_logins) && mitAuflage(k.text))) return false;
    const pr = await findePr(t);
    if (!pr) return false;
    // Zurück nach review (verbotener Übergang, etwa aus der Planung: fail-closed).
    phaseNach(t, 'review', 'Merge-Schritt nachholen', st);
    const ergebnis = await mergeSchritt(st, pr);
    if (ergebnis === 'zu') return false;
    if (ergebnis === 'ok') {
      schreibeZeile(t, `review-start ${jetzt()}`);
      const m = modus();
      await wechsle(st, s().review, `${V} ${m ? T().prWartet(m, pr) : T().mergeNachgeholt(pr)}\n\n${tokenText(t)}`);
    }
    return true;
  }

  // „Ready“ nach einem Halt der Staging-Wache oder wegen des Folgetickets, PR schon gemergt: keine Session, die Staging-Wache übernimmt.
  // Nur nach genau diesen Halts; sonst (Nachwunsch des Betreibers, Rückfrage der Nacharbeit) läuft eine normale Session.
  async function schonGemergt(st: Ticket) {
    const t = st.id;
    // Auch nach dem Review-Halt: hat der Betreiber den PR inzwischen selbst gemergt, braucht es keine Session.
    const ks = await o.yt.kommentare(t);
    const letzte = ks[letzterStand(ks)]?.text ?? '';
    if (!istHalt(letzte, (x) => x.stagingHalt) && !istHalt(letzte, (x) => x.reviewHalt) && !istHalt(letzte, (x) => x.folgeHalt) && !(neuesZiel() && istHalt(letzte, (x) => x.wacheFehlerHalt))) return false;
    const pr = await findePr(t);
    if (!pr || JSON.parse(await ghNochmal(['pr', 'view', pr, '--json', 'state'])).state !== 'MERGED') return false;
    await wechsle(st, s().review, `${V} ${T().schonGemergt(pr, s())}\n\n${tokenText(t)}`);
    return true;
  }

  // Dateien eines Tickets: Liste „dateien“ aus dem Plan plus Diff und Arbeitsbaum im Worktree.
  async function dateienVon(t: string): Promise<string[]> {
    // Ohne Datensatz (noch nie gestartet) oder in der Planung: keine Liste.
    const z = liesZustand(datei(t));
    const plan = z && !['neu', 'plan'].includes(arbeitsPhase(z)) ? z.plan?.dateien ?? [] : [];
    const wt = pfade(e(), t).worktree;
    const lokal = !(await gibtEs(e(), t, o.wegA)) ? [] : e().als_benutzer ? await geaendertA(e(), t, basisZweig(e()), false, o.wegA) : geaendert(wt, false, basisZweig(e()));
    return [...new Set([...plan, ...lokal])];
  }

  // Ein Platz wird erst frei, wenn schritt2 das Ende verbucht hat: Endet eine Session mitten in schritt3, bekäme ihn sonst das nächste „Ready“
  // vor den schon geprüften angefangenen Tickets. Scheitert danach die Auswertung, bleibt der Platz trotzdem frei.
  const belegt = (x: { endeGeschrieben?: boolean }) => !x.endeGeschrieben;

  // Grund, warum der Bau von t jetzt nicht starten darf; „wartet auf …“ bekommt einen Kommentar.
  // ponytail: nur exakt gleiche Pfade zählen; ein Lockfile oder Barrel, das beide indirekt berühren, sieht die Prüfung nicht.
  async function bauSperre(t: string): Promise<string | undefined> {
    const andere = [...laeufe.values()].filter((x) => x.bau && belegt(x)).map((x) => x.lauf.ticket);
    const max = e().max_bau ?? 1;
    if (andere.length >= max) return T().bauMax(max);
    if (max === 1) return;
    if (bauRamKnapp) return bauRamKnapp;
    const minRam = e().min_ram_bau_gb ?? 20;
    const ram = ramGb();
    if (andere.length && ram < minRam) return bauRamKnapp = T().bauRam(ram.toFixed(1), minRam);
    const eigene = await dateienVon(t);
    if (!eigene.length) return andere.length ? T().ohneDateien(andere[0]) : undefined;
    const mig = e().migrations_pfad;
    const gemeinsam = (fremde: string[]) => [
      ...eigene.filter((p) => fremde.includes(p)),
      ...(mig && eigene.some((p) => p.startsWith(mig)) && fremde.some((p) => p.startsWith(mig)) ? [`${mig.replace(/\/?$/, '/')}*`] : []),
    ];
    for (const x of andere) {
      const g = gemeinsam(await dateienVon(x));
      if (g.length) return T().gemeinsam(x, g.join(', '));
    }
    // Frisch gelesen: der Stand aus schritt5 ist einen Tick alt und nach einem Neustart leer.
    for (const st of await o.yt.wartende()) {
      if (st.status !== s().review || st.id === t || !(await gibtEs(e(), st.id, o.wegA))) continue;
      const pr = await findePr(st.id);
      if (!pr) continue;
      const p = JSON.parse(await ghNochmal(['pr', 'view', pr, '--json', 'state,files'])) as { state: string; files?: { path: string }[] };
      const g = p.state === 'OPEN' ? gemeinsam((p.files ?? []).map((f) => f.path)) : [];
      if (g.length) return T().gemeinsam(st.id, g.join(', '));
    }
  }

  // Nachrücker: Ein Ticket auf „Ready“ startet erst, wenn alle Tickets, von denen es abhängt (YouTrack-Verknüpfung „depends on“), „Done“ sind.
  // So kann eine ganze Kette auf einmal auf „Ready“ stehen. Was nie von selbst fertig wird (Vorgänger abgebrochen, im Backlog, Kreis),
  // geht mit Begründung auf „Blocked“ statt still zu warten.
  function vorgaengerSperre(t: Ticket, alle: Ticket[]): { halt?: string; warte?: Vorgaenger[] } {
    const offen = (x: Ticket) => (x.vorgaenger ?? []).filter((v) => v.status !== s().fertig);
    const off = offen(t);
    if (!off.length) return {};
    const tot = off.find((v) => ![s().bereit, s().laeuft, s().review, s().blockiert].includes(v.status));
    if (tot) return { halt: T().vorgaengerTot(tot.id, tot.status, s()) };
    const von = new Map(alle.map((x) => [x.id, offen(x).map((v) => v.id)]));
    const kreis = (id: string, weg: string[]): string[] | undefined => {
      for (const v of von.get(id) ?? []) {
        if (v === t.id) return [...weg, v];
        const k = weg.includes(v) ? undefined : kreis(v, [...weg, v]);
        if (k) return k;
      }
    };
    const k = kreis(t.id, [t.id]);
    if (k) return { halt: T().kreis(k.join(' → '), s()) };
    return { warte: off };
  }

  // Bau frei: Phase auto mit agent-auto, oder Phase freigabe mit Plan-Freigabe genau dieser Planversion; dazu keine offene Stoppzone.
  async function bauFreigegeben(t: Ticket, ks: Kommentar[]) {
    const offen = (await stoppzonenTreffer(t.id, beschreibung(t), datensatz(t.id).plan?.dateien ?? [], ks)).length;
    const z = datensatz(t.id);
    const phase = arbeitsPhase(z);
    return !offen && !!z.plan && (phase === 'auto' ? t.auto : phase === 'freigabe' && z.plan_freigabe?.plan === z.plan.n);
  }

  async function starte(t: Ticket, alle: Ticket[] = [t]) {
    try { await starteInnen(t, alle); } catch (err) { await zustandHalt(t.id, err, [s().bereit, s().laeuft]); }
  }

  async function starteInnen(t: Ticket, alle: Ticket[]) {
    if (![s().bereit, s().laeuft].includes(t.status)) return;
    const kandidat = await frisch(t);
    if (!kandidat) return;
    t = kandidat;
    const ip = t.status === s().laeuft;
    if (!ip) {
      const sp = vorgaengerSperre(t, alle);
      if (sp.halt) return halte(t, 'angehalten', sp.halt);
      if (sp.warte) {
        bauWartet.set(t.id, T().wartetVorgaenger(sp.warte.map((v) => `${v.id} (${v.status})`).join(', ')));
        // Ohne Status im Kommentar: sonst käme bei jedem Statuswechsel des Vorgängers ein neuer.
        const text = `${V} ${T().wartetVorgaenger(sp.warte.map((v) => v.id).join(', '))}`;
        let meldung = vorgaengerGemeldet.get(t.id);
        if (meldung?.text !== text) {
          const letzte = (await o.yt.kommentare(t.id)).findLast(vomBot);
          if (letzte?.text !== sauber(text)) await kommentiere(t.id, text);
          // Der Bot-Kommentar liefert die Startzeit auch nach einem Neustart.
          meldung = { text, seit: letzte?.text === sauber(text) ? letzte.erstellt : jetzt() };
          vorgaengerGemeldet.set(t.id, meldung);
        }
        const max = e().vorgaenger_max_min ?? 1440;
        if (jetzt() - meldung.seit >= max * 60_000) {
          vorgaengerGemeldet.delete(t.id);
          await halte(t, 'angehalten', T().vorgaengerZeit(max, sp.warte.map(v => v.id).join(', ')));
        }
        return;
      }
    }
    vorgaengerGemeldet.delete(t.id);
    const platzStand = await klonStand(e(), t.id, o.wegA);
    if (ip && platzStand === 'keiner') return;
    if (platzStand === 'altbau') return halte(t, 'angehalten', T().altbau);
    const a = ablage(t.id);
    // Datensatz erst, sobald das Ticket Dienst-Zustand hat (sonst entsteht er mit dem ersten Start); fehlt er, wird er hier bestimmt.
    const z = existsSync(zustand(t.id)) ? datensatz(t.id, t) : neuerZustand();
    if (!ip && platzStand === 'fertig' && ((await holeMergeNach(t)) || (await schonGemergt(t)))) return;
    if (await zugriff().da(join(a, 'ergebnis.json'))) {
      if (ip) return werteAus(t.id, {});
      await zugriff().loesche(join(a, 'ergebnis.json'));
    }
    if (platz) return; // in diesem Takt schon ein Ticket an RAM oder Speicherplatz abgewiesen
    const frei = freiGb(platzOrt(e()));
    if (frei < e().min_frei_gb) {
      platz = T().platz(frei.toFixed(1), e().min_frei_gb);
      return;
    }
    const ram = ramGb();
    if (ram < e().min_ram_gb) {
      platz = T().ram(ram.toFixed(1), e().min_ram_gb);
      return;
    }
    const n = zaehler(t.id);
    // Nacharbeit: Auftrag liegt, oder stille Fortsetzung (In Progress) eines Nacharbeits-Laufs; prüft gegen max_nacharbeit statt max_fortsetzungen.
    // Ein wartender „zm-auftrag“ (holeZweitNach) macht den Lauf regulär, auch wenn der letzte Lauf Nacharbeit war.
    const na = existsSync(join(zustand(t.id), 'auftrag')) || (ip && letzterNacharbeit(t.id) && !existsSync(join(zustand(t.id), 'zm-auftrag')));
    if (ip && grenze(t.id, na)) return halte(t, 'angehalten', grenze(t.id, na));
    const ks = await o.yt.kommentare(t.id);
    // Bau nur aus einer Bau-Phase oder nach Freigabe des gespeicherten, geprüften Plans; ein früherer Start reicht auch bei auto nie.
    const phase = arbeitsPhase(z);
    const plan = z.plan;
    // Ohne Plan in review/merge (Datensatz fehlte): neu planen.
    const bau = (imBau(phase) && !!plan) || (['freigabe', 'auto'].includes(phase) && !!plan
      && plan.zweit === zweitmeinungZu(await namen(a), zustand(t.id)) && !!gesendet(zustand(t.id), plan.zweit) && await bauFreigegeben(t, ks));
    const rollen = rollenVon(e());
    const rolle = bau ? rollen.bauer : rollen.planer;
    const limitSperreVor = claudeLimitSperre(rolle.anbieter);
    if (limitSperreVor) {
      bauWartet.set(t.id, limitSperreVor);
      return;
    }
    // Nicht-Claude-Planer legen keine Claude-Session an: Bauer startet nach fremdem Planer frisch ohne --continue.
    const fortsetzen = rolle.anbieter === 'claude' && hatClaudeSitzung(t.id, z);
    // Höchstens max_bau Bau-Phasen (RAM je Bau ungemessen, siehe ram_peak_gb); zurück ohne Status-Wechsel, der nächste Tick versucht es wieder.
    const sperre = bau ? await bauSperre(t.id) : undefined;
    if (sperre) {
      bauWartet.set(t.id, sperre);
      const text = `${V} ${sperre}`;
      if (sperre.startsWith(T().wartetAuf) && ks.findLast(vomBot)?.text !== sauber(text)) await kommentiere(t.id, text);
      return;
    }
    let env: Record<string, string>;
    try {
      env = await richteEin(e(), t.id, bau, o.wegA);
    } catch (err) {
      // Aus „Ready“ hält nur der gescheiterte Aufbau-Befehl (oder der dritte Klon in Folge); bei fetch, Klon oder Netz versucht es der nächste Takt wieder.
      if (ip || err instanceof AufbauFehler) return halte(t, 'angehalten', T().ohneStart + meldung(err));
      throw err;
    }
    // Während richteEin() können laufende Sessions neue Limit-Ereignisse gemeldet haben.
    const limitSperreNach = claudeLimitSperre(rolle.anbieter);
    if (limitSperreNach) {
      bauWartet.set(t.id, limitSperreNach);
      return;
    }
    if (istDrain() || (!ip && !await wechsle(t, s().laeuft))) return;
    const aktuell = await frisch(t, s().laeuft);
    if (!aktuell || istDrain()) return;
    t = aktuell;
    const fg = freigaben(t.id, ks, beschreibung(t), await ladeZonen());
    // Ticket-Kontext + eingefrorene Prüfer-Listen im Dienst-Zustand: Hot-Reload während des Laufs ändert laufende Prüfer nicht mehr.
    writeFileSync(join(zustand(t.id), 'ticket.kontext'), T().kontext(t.id, t.titel, t.beschreibung, liste(ks.filter((k) => !vomBot(k)), T().keine)));
    const prueferDatei = join(zustand(t.id), 'pruefer.json');
    writeFileSync(prueferDatei, JSON.stringify(rollen.zweitmeinung));
    spiegleZustand(e(), t.id);
    // Die Session liest diese Dateien: bei als_benutzer aus dem Export (A sieht den Dienst-Zustand nicht).
    const fuerSession = e().als_benutzer ? exportVon(e(), t.id) : zustand(t.id);
    // „wartet auf …“ und der Halt vor dem Start (ohneStart) zählen nicht als Stand: Kommentare davor gehören noch in den Prompt.
    const letzte = letzterStand(ks);
    const auftrag = join(zustand(t.id), 'auftrag');
    const zmAuftrag = join(zustand(t.id), 'zm-auftrag');
    const inhalt = (f: string) => (existsSync(f) ? readFileSync(f, 'utf8').trim() : '');
    // „auftrag“ geht vor; „zm-auftrag“ (holeZweitNach) bleibt dann für den nächsten Plan-Start ohne „auftrag“ liegen. Nie in einen Bau: Der Text sagt „Nicht bauen“.
    const mitZmAuftrag = !bau && !inhalt(auftrag) && !!inhalt(zmAuftrag);
    let auftragText = inhalt(auftrag) || (mitZmAuftrag ? inhalt(zmAuftrag) : '') || T().keiner;
    if (bau && !fortsetzen && plan) {
      const planDateiName = plan.zweit.replace('2-zweitmeinung', '1-plan');
      const planText = gesendet(zustand(t.id), planDateiName);
      const zweitText = gesendet(zustand(t.id), plan.zweit);
      const teile = [auftragText === T().keiner ? '' : auftragText];
      if (planText) teile.push(`## Freigegebener Plan (${planDateiName})\n${planText}`);
      if (zweitText) teile.push(`## Zweitmeinung (${plan.zweit})\n${zweitText}`);
      const zusammen = teile.filter(Boolean).join('\n\n');
      if (zusammen) auftragText = zusammen;
    }
    const v = {
      auftrag: auftragText,
      ticket: t.id, titel: t.titel, beschreibung: t.beschreibung, ablage: a, freigaben: fg.join(', ') || T().keine,
      kommentare: liste((fortsetzen ? ks.slice(letzte + 1) : ks).filter((k) => !vomBot(k)), T().keine),
      phase: bau ? T().phaseBau : T().phasePlan,
    };
    const modell = bau ? rollen.bauer.modell : (rollen.planer.modell ?? rollen.planer.anbieter);
    // Schlägt --effort und effortLevel aus den Settings; ohne Schlüssel bleibt es bei deren Wert.
    const effort = rolle.effort;
    if (rolle.anbieter === 'claude' && effort) env = { ...env, CLAUDE_CODE_EFFORT_LEVEL: effort };
    const alleEnvs = gesperrteWorkflowEnvs(e());
    merkeTokenNamen(alleEnvs);
    const zweitmeinungEnvs = rolle.anbieter !== 'claude'
      ? rollen.zweitmeinung.map((p) => p.api_key_env).filter((k): k is string => !!k)
      : undefined;
    // Für bin/zweitmeinung.sh (Prüfer-Kette, Planer ≠ Prüfer) und den Hook (freigebbare Workflows).
    env = {
      ...env,
      DIRIGENT_PLAN_ANBIETER: rollen.planer.anbieter,
      DIRIGENT_PLAN_MODELL: rollen.planer.modell ?? '',
      DIRIGENT_PLAN_URL: rollen.planer.url ?? '',
      DIRIGENT_WORKFLOWS: (e().freigebbare_workflows ?? []).join(','),
      DIRIGENT_SPUREN: fuerSession,
      DIRIGENT_KONTEXT: join(fuerSession, 'ticket.kontext'),
      DIRIGENT_PRUEFER_DATEI: join(fuerSession, 'pruefer.json'),
      DIRIGENT_PRUEFER: rollen.zweitmeinung.map((p) => (p.modell ? `${p.name}:${p.modell}` : p.name)).join(' '),
      // Nur bei als_benutzer: A sieht zustand.json nicht (nur den Export); der Trockenlauf der Demo (bin/demo-claude.mjs) braucht die Phase.
      // DIRIGENT_OHNE_PUSH: die Session committet nur, Push und PR übernimmt der Dienst (Hook sperrt git push und gh mit Anweisung).
      ...(e().als_benutzer ? { DIRIGENT_PHASE: bau ? 'bau' : 'plan', DIRIGENT_OHNE_PUSH: '1' } : {}),
    };
    // Zweitmeinung: Die Session legt nur eine Anfrage in die Ablage (bin/zweitmeinung.sh); der Dienst startet den Prüfer aus seinem Zustand
    // (zweitmeinung-dienst.ts). Für jede Session: Claude ruft bin/zweitmeinung.sh, Codex/lokal als Planer über planer-lauf.ts dasselbe Skript.
    const zmKeys = rollen.zweitmeinung.map((p) => p.api_key_env).filter((k): k is string => !!k);
    const zweitmeinung = zweitmeinungFuerSession({
      e: e(), ticket: t.id, env, sitzung: `${t.id}-${jetzt()}`,
      sperreEnv: alleEnvs.filter((k) => !zmKeys.includes(k)),
      geheim: Object.fromEntries(zmKeys.flatMap((k) => (process.env[k] !== undefined ? [[k, process.env[k]!]] : []))),
    });
    const limitSperreSpawn = claudeLimitSperre(rolle.anbieter);
    if (limitSperreSpawn) {
      bauWartet.set(t.id, limitSperreSpawn);
      return;
    }
    // Ein neuer Planlauf macht den alten Plan unbaubar (Phase plan), bis ein neuer abgegeben und freigegeben ist.
    aendere(t.id, (x) => {
      uebergang(x, bau ? 'bau' : 'plan', bau ? 'Bau-Lauf' : 'Plan-Lauf', jetzt());
      x.laeufe += 1;
      if (rolle.anbieter === 'claude') x.claude_sitzung = true;
      else if (x.claude_sitzung === undefined) x.claude_sitzung = false;
    }, t);
    schreibeZeile(t.id, `start ${new Date(jetzt()).toISOString()}${na ? ' nacharbeit' : ''}`);
    console.log(`[${t.id}] Start Lauf ${n + 1}, ${bau ? 'Bau-Phase' : 'Plan-Phase'}, ${rolle.anbieter}:${modell}${effort ? `, effort ${effort}` : ''}`);
    const lauf = starteLauf({
      e: e(),
      ticket: t.id,
      modell,
      prompt: fortsetzen ? wf!.fortsetzung(v) : wf!.prompt(v),
      fortsetzen,
      freigaben: fg,
      anbieter: rolle.anbieter,
      rolleModell: rolle.modell,
      effort,
      rolleUrl: rolle.anbieter === 'lokal' ? rolle.url : undefined,
      apiKeyEnv: rolle.anbieter === 'lokal' ? rolle.api_key_env : undefined,
      zweitmeinungEnvs,
      sperreEnv: alleEnvs,
      claude: o.claude,
      codex: o.codex,
      planerLauf: o.planerLauf,
      env,
      ramHighGb: bau ? e().ram_high_bau_gb : undefined,
      scopePraefix: scopePraefix(),
      zweitmeinung,
    });
    rmSync(auftrag, { force: true });
    if (mitZmAuftrag) rmSync(zmAuftrag, { force: true });
    const ein: Eintrag = { lauf, titel: t.titel, bau, nacharbeit: na };
    laeufe.set(t.id, ein);
    benachrichtiger.entferne(t.id);
    // Ein anderer Aufbau kann länger dauern als die Restlaufzeit dieser Session.
    const uhr = setInterval(() => {
      const grund = zeitgrenze(lauf);
      if (grund && !ein.grund && !lauf.beendet) {
        ein.grund = grund;
        lauf.beende();
      }
    }, 1000).unref();
    void lauf.ende.then(() => clearInterval(uhr));
  }

  function zeitgrenze(l: Lauf) {
    if (jetzt() - l.letzteAktivitaet > e().haenger_min * 60_000) return 'haenger';
    if (jetzt() - l.start > e().max_lauf_min * 60_000) return 'zeit';
  }

  async function beendeUndWarte(ein: Eintrag, grund: string) {
    ein.grund = grund;
    ein.lauf.beende();
    await ein.lauf.ende;
  }

  async function schritt1() {
    const offen = [...laeufe.values()].filter((x) => !x.lauf.beendet);
    if (!offen.length) return;
    // YouTrack weg: ohne Stände kein „fremd“, Hänger- und Laufzeit-Grenze greifen trotzdem.
    let st: Map<string, Ticket> | null = null;
    try { st = new Map((await o.yt.staende(offen.map((x) => x.lauf.ticket))).map((t) => [t.id, t])); } catch (err) { protokoll('staende', err); }
    for (const ein of offen) {
      const t = ein.lauf.ticket;
      merkeLimit(ein.lauf);
      try {
        if (st && !aktiv(st.get(t))) {
          // Der Betreiber hat übernommen: beenden, nichts nach YouTrack schreiben.
          await beendeUndWarte(ein, 'fremd');
          schreibeEnde(ein, 'fremd');
          laeufe.delete(t);
        } else {
          const grund = zeitgrenze(ein.lauf);
          if (grund && !ein.grund) await beendeUndWarte(ein, grund);
          else if (st && !ein.grund) await poste(t, true);
        }
      } catch (err) { protokoll(t, err); }
    }
  }

  async function schritt2() {
    for (const [t, ein] of laeufe) {
      if (!ein.lauf.beendet) continue;
      merkeLimit(ein.lauf);
      try {
        const code = await ein.lauf.ende;
        if (!ein.endeGeschrieben) {
          const l = ein.lauf;
          const grund = ein.grund ?? (l.limitBis ? 'limit' : l.maxRunden ? 'runden' : code === 0 ? 'ok' : `exit${code}`);
          schreibeEnde(ein, grund);
          console.log(`[${t}] Ende: ${grund}, ${l.tokens} Token, ${l.cacheTokens} Cache gelesen`);
          ein.endeGeschrieben = true;
        }
        // Erst nach erfolgreicher Auswertung vergessen, sonst ginge ein Grund wie „haenger“ bei einem YouTrack-Fehler verloren.
        await werteAus(t, { bau: ein.bau, grund: ein.grund, code, lauf: ein.lauf });
        laeufe.delete(t);
      } catch (err) { protokoll(t, err); }
    }
  }

  // dirigent beendet eine Waise nicht: eine Session aus einem früheren Prozess kann noch arbeiten.
  // ponytail: genau ein Kommentar nur, wenn der Statuswechsel gelingt (wechsle kommentiert zuerst); sonst folgt im nächsten Takt noch einer.
  async function beobachteWaise(t: Ticket, scope: string) {
    bauWartet.set(t.id, T().waise(scope));
    const w = waisen.get(t.id);
    if (w?.scope !== scope) waisen.set(t.id, { scope, seit: jetzt() });
    else if (jetzt() - w.seit >= WAISE_MIN * 60_000) await halte(t, 'angehalten', T().waiseHalt(scope, WAISE_MIN, await scopeProzesse(e(), scope), s()));
  }

  async function schritt3() {
    platz = '';
    bauRamKnapp = '';
    zonenFehler = '';
    bauWartet.clear();
    if (istDrain()) return;
    // als_benutzer: ohne Code-Ablage für A (beim Start angelegt) keine Sessions; der Grund steht im Journal und auf der Status-Seite.
    if (o.alsFehler) { platz = T().alsFehler(o.alsFehler); return; }
    // als_benutzer: Befehl einrichtung fehlt noch oder wurde geändert → keine Sessions; der Dienst führt ihn nie selbst aus.
    if (einrichtungOffen(e())) { platz = T().einrichtung; return; }
    // als_benutzer, fail-closed: ohne vertrauenswürdiges Dienst-Repo keine neuen Sessions (dienst-repo.ts; Ergebnis gemerkt, nicht je Takt).
    const unsicher = await repoSperre(e(), e().sprache, false, o.wegA);
    if (unsicher) { platz = T().dienstRepo(unsicher); return; }
    try { await ladeZonen(); } catch (err) { zonenFehler = T().zonenFehler(meldung(err)); return; }
    mkdirSync(join(e().worktrees, '.dirigent'), { recursive: true });
    const alle = await o.yt.kandidaten();
    trackerZuletztOkAm = jetzt();
    const sc = alle.length ? await scopes() : [];
    // als_benutzer, fail-closed: Scopes von A unbekannt oder systemd-run als A nicht nutzbar → keine neuen Sessions.
    const grund = alle.length ? await scopeSperre(e(), sc, (x) => scopeProbeA(x, o.wegA)) : null;
    if (grund) { platz = T().ohneScopeA(grund); return; }
    const repoGrund = alle.length ? await repoSperre(e(), e().sprache, true, o.wegA) : null;
    if (repoGrund) { platz = T().dienstRepo(repoGrund); return; }
    const aktiveScopes = sc ?? [];
    // Bei unbekanntem Stand (null) laufen die Uhren weiter.
    if (sc) for (const [id, w] of waisen) if (!sc.includes(w.scope)) waisen.delete(id);
    let voll = false;
    // Angefangene Tickets zuerst (Nacharbeit, Fortsetzung): sonst wartet ein fast fertiges hinter allen älteren auf „Ready“. sort ist stabil.
    // ponytail: ohne Fairness; Abbrüche am Limit zählen nicht gegen max_fortsetzungen, treffen aber alle Tickets gleich.
    const angefangen = (t: Ticket) => Number(t.status === s().laeuft);
    for (const t of [...alle].sort((a, b) => angefangen(b) - angefangen(a))) {
      if (laeufe.has(t.id) || !t.hatTag) continue;
      // Vor der Waisen-Suche: der eigene Prüfer-Scope (als_benutzer) ist keine Waise.
      if (wirdGeprueft(t.id)) { bauWartet.set(t.id, T().prPruefungWartet); continue; }
      // Verwaiste Session eines früheren dirigent-Prozesses (Scopes überleben die Dienst-cgroup): kein zweiter Start daneben.
      const waise = aktiveScopes.find((u) => u.startsWith(`${scopePraefix()}${t.id}-`));
      if (waise) {
        try { await beobachteWaise(t, waise); } catch (err) { protokoll(t.id, err); }
        continue;
      }
      // Erst nach den Waisen: die meldet dirigent auch bei voller Auslastung und in einer Limit-Pause. Einmal voll, startet in diesem Takt nichts mehr.
      voll ||= [...laeufe.values()].filter(belegt).length >= e().max_parallel || pauseBis > jetzt();
      if (voll) continue;
      try { await starte(t, alle); } catch (err) { protokoll(t.id, err); }
    }
  }

  // Jeden Takt: gescheiterte Test-DB-Stopps wiederholen, sobald keine Session des Tickets läuft (unabhängig vom Status). Ohne offenen
  // Stopp (immer ohne testdb) ruft das weder laeuft noch scopes() auf.
  async function testDbStopps() {
    await wiederholeTestDbStopps(e(), async (t) => {
      if (laeufe.has(t)) return true;
      const aktiv = await scopes();
      if (!aktiv) throw new Error('laufende Scopes nicht prüfbar');
      return aktiv.some((u) => u.startsWith(`${scopePraefix()}${t}-`));
    });
  }

  async function schritt4() {
    const frei = (await eigeneTickets(e(), o.wegA)).filter((t) => !laeufe.has(t) && !wirdGeprueft(t));
    for (const st of await o.yt.staende(frei)) {
      if (st.status !== s().fertig && st.status !== s().abgebrochen) continue;
      await raeumeAb(e(), st.id, async () => {
        if (laeufe.has(st.id)) return true;
        const aktiv = await scopes();
        if (!aktiv) throw new Error('laufende Scopes nicht prüfbar');
        return aktiv.some((u) => u.startsWith(`${scopePraefix()}${st.id}-`));
      }, o.wegA);
    }
  }

  async function schritt5() {
    wartend = [];
    const neu = await o.yt.wartende();
    wartend = neu;
    trackerZuletztOkAm = jetzt();
    const blockiertIds = new Set(neu.filter((t) => t.status === s().blockiert).map((t) => t.id));
    const fehlende = benachrichtiger.alleTickets().filter((id) => !blockiertIds.has(id) && !id.startsWith(PRUEFER_VORSATZ));
    if (fehlende.length) {
      try {
        for (const st of await o.yt.staende(fehlende)) {
          if (st?.id && (st.status !== s().blockiert || !st.hatTag)) benachrichtiger.entferne(st.id);
        }
      } catch {}
    }
  }

  // Der Start-Schritt setzt die Session fort, weil der Plan in der Bau-Phase ist.
  // Der PR bleibt Ready mit Auto-Merge: rote Checks oder der Konflikt halten den Merge, die Session pusht einmal am Ende.
  // vorher: läuft nach der letzten Prüfung des Tickets und vor dem Statuswechsel, nicht am Limit und nicht bei verändertem Ticket.
  async function nacharbeit(st: Ticket, auftrag: string, vorher?: () => void) {
    const t = st.id;
    const satz = auftrag.split(/(?<=\.)\s/)[0];
    if (nacharbeiten(t) >= e().max_nacharbeit) return halte(st, 'angehalten', T().nacharbeitMax(e().max_nacharbeit, satz));
    return wechsle(st, s().laeuft, `${V} ${T().nacharbeit(satz)}`, () => (mkdirSync(zustand(t), { recursive: true }), writeFileSync(join(zustand(t), 'auftrag'), auftrag), vorher?.()));
  }

  // Lief im Lauf von staging.build_workflow der Schritt staging.deploy_schritt grün? Ein abgeschlossener Lauf ändert sich nicht mehr, daher gemerkt.
  const deployGelaufen = new Map<number, boolean>();
  // nurOhneGate (Hand-Dispatch von staging.hand_workflow): mit Eingabe-SHA deployt der Lauf genau diese, nicht seine headSha;
  // die Eingabe steht nicht in der Lauf-Liste, darum zählt so ein Lauf nicht (Schritt staging.gate_schritt läuft nur mit Eingabe).
  async function deployLief(id: number, nurOhneGate = false) {
    if (!deployGelaufen.has(id)) {
      const jobs = JSON.parse(await gh(['run', 'view', String(id), '--json', 'jobs'])).jobs as { steps?: { name: string; conclusion: string }[] }[];
      const steps = jobs.flatMap((j) => j.steps ?? []);
      const { deploy_schritt: deploy, gate_schritt: gate } = e().staging;
      deployGelaufen.set(id, steps.some((s) => s.name === deploy && s.conclusion === 'success') && !(nurOhneGate && steps.some((s) => s.name === gate && s.conclusion === 'success')));
    }
    return deployGelaufen.get(id)!;
  }
  // Abbruch statt Build-Fehler (Runner weg, kein Log): ein Job oder Schritt ohne Ergebnis oder abgebrochen.
  const abgebrochen = async (id: number | string) => (JSON.parse(await gh(['run', 'view', String(id), '--json', 'jobs'])).jobs as { conclusion?: string; steps?: { conclusion?: string }[] }[])
    .some((j) => !j.conclusion || j.conclusion === 'cancelled' || j.steps?.some((s) => !s.conclusion));

  type BuildRun = { databaseId: number; headSha: string; status: string; conclusion: string; url: string };
  const LAUF_FELDER = ['--limit', '20', '--json', 'databaseId,headSha,status,conclusion,url'];
  const handRuns = async () => JSON.parse(await gh(['run', 'list', '--workflow', e().staging.hand_workflow, '--event', 'workflow_dispatch', '--branch', basisZweig(e()), ...LAUF_FELDER])) as BuildRun[];
  const buildRuns = async () => JSON.parse(await gh(['run', 'list', '--workflow', e().staging.build_workflow, '--event', 'workflow_run', ...LAUF_FELDER])) as BuildRun[];

  // Bauformen [staging] workflow und umgebung (src/staging.ts); die vier Namen laufen unverändert über buildRuns, handRuns und deployLief.
  const neuesZiel = () => { const x = e().staging; return x.aktiv && (x.workflow ?? x.umgebung) !== undefined; };
  // Nein heißt nur Exit 1 (kein Vorfahre) oder 128 (Commit hier unbekannt); alles andere (etwa Timeout) ist ein Fehler und wird später wiederholt.
  const istVorfahre = async (a: string, b: string) => {
    try { await git(['merge-base', '--is-ancestor', a, b]); return true; } catch (err) {
      if (/\(Exit (1|128)\)/.test(meldung(err))) return false;
      throw err;
    }
  };
  // Aktuelle Läufe bzw. Deployments, je Wache-Durchlauf einmal gelesen. Umgebung: nur Commits auf dem Basiszweig, Previews fremder Zweige fallen weg.
  async function holeDeploys(): Promise<Deploy[]> {
    const { workflow, umgebung } = e().staging;
    if (workflow !== undefined) return laufEintraege(await gh(laufArgs(workflow, basisZweig(e()))));
    const alle = deploymentEintraege(await gh(deploymentArgs(umgebung!)));
    const da = new Set<string>();
    for (const h of new Set(alle.map((x) => x.sha))) if (await istVorfahre(h, `origin/${basisZweig(e())}`)) da.add(h);
    return alle.filter((x) => da.has(x.sha));
  }

  // Nur als_benutzer (die Session hat kein gh): Kopfzeilen und je Lauf die letzten 120 Zeilen von `gh run view --log-failed` in
  // zustand/<T>/ci-fehler.log, bereinigt (bereinigeGeheimnisse), gespiegelt in den Export. Ein nicht lesbares Log steht als Zeile darin.
  async function schreibeCiLog(t: string, kopf: string[], runs: string[]) {
    const teile = [...kopf];
    for (const r of runs) {
      let log: string;
      try { log = (await gh(['run', 'view', r, '--log-failed'])).trim().split('\n').slice(-120).join('\n'); } catch (err) { log = `(Log nicht lesbar: ${meldung(err).split('\n')[0]})`; }
      teile.push(`## Lauf ${r}`, log, '');
    }
    mkdirSync(zustand(t), { recursive: true });
    writeFileSync(join(zustand(t), 'ci-fehler.log'), bereinigeGeheimnisse(teile.join('\n'), { bekannt: bekannteSecretWerte(process.env, [e().benachrichtigung?.webhook_url]) }));
    spiegleZustand(e(), t);
  }

  // Rote CI auf dem offenen PR → Nacharbeit mit Log-Auszug (alle Modi gleich).
  async function ciRotNacharbeit(st: Ticket, pr: string, rote: Check[], runs: string[]) {
    const t = st.id;
    const rot = rote.map((c) => c.name);
    // als_benutzer: die Session hat kein gh. Der Dienst legt Check-Übersicht und Log-Auszüge aller roten Läufe bereinigt in ci-fehler.log.
    if (e().als_benutzer) {
      await schreibeCiLog(t, [...rote.map((c) => `${c.workflowName ?? ''}/${c.name}: ${c.conclusion} ${c.detailsUrl ?? ''}`), ''], runs);
      return nacharbeit(st, T().ciRotA(pr, rot.join(', '), join(exportVon(e(), t), 'ci-fehler.log')));
    }
    let auszug = '';
    if (runs[0]) {
      try {
        const logText = await gh(['run', 'view', runs[0], '--log-failed']);
        if (logText && logText.trim()) {
          const gekürzt = logText.trim().split('\n').slice(-120).join('\n');
          // Im Dienst-Zustand (für die Session nur lesbar), nicht in der Ablage: dort könnte ein Symlink der Session das Ziel umlenken.
          const log = join(zustand(t), 'ci-fehler.log');
          mkdirSync(zustand(t), { recursive: true });
          writeFileSync(log, gekürzt);
          spiegleZustand(e(), t);
          auszug = T().auszug(e().als_benutzer ? join(exportVon(e(), t), 'ci-fehler.log') : log);
        }
      } catch {}
    }
    return nacharbeit(st, T().ciRot(pr, rot.join(', '), auszug));
  }

  // Code-Prüfer ([rollen.pruefer]), letzte Prüfung vor dem Merge: true = der PR-Stand sha darf weiter. Ohne die Rolle sofort true, vor jedem git-,
  // gh- oder Tracker-Aufruf. Entschieden wird nur nach dem Datensatz (pruefungen): Schlüssel = Kopf, Merge-Basis und getroffene Prüflisten.
  // Fehlt ein Ergebnis, startet hier der Lauf (startePruefung), der Takt wartet nicht darauf. seit: letzter Weg nach „In Review“.
  // Folgen eines Befunds in fester Reihenfolge Kommentar → Auftrag → Statuswechsel; nach einem Abbruch dazwischen holt die nächste Wache den Rest nach.
  // Fällt der Anbieter des Prüfers aus (etwa Kontingent leer), übernimmt der nächste der Kette (prueferKetten), der zu diesem Schlüssel noch offen
  // ist; ist claude gerade gesperrt, der nächste freie. Alles andere (blind, ungültig, Auszug) versucht derselbe Prüfer ein zweites Mal, dann Halt:
  // Der Inhalt des PR soll sich keinen anderen Prüfer aussuchen können. Ohne Ersatz gibt es auch nach einem Ausfall einen zweiten Versuch.
  async function geprueft(st: Ticket, pr: string, sha: string, seit: number): Promise<boolean> {
    const rollen = rollenVon(e());
    if (!rollen.pruefer) return true;
    const kette = prueferKetten(rollen).code;
    const t = st.id;
    try { await git(['cat-file', '-e', `${sha}^{commit}`]); } catch { await git(['fetch', '-q', 'origin', sha]); }
    const ref = `origin/${basisZweig(e())}`;
    const basis = (await git(['--no-replace-objects', 'merge-base', ref, sha])).trim();
    const dateien = (await git(['--no-replace-objects', 'diff', '--name-only', '--no-renames', '-z', basis, sha])).split('\0').filter(Boolean);
    const d = e().stoppzonen_datei;
    const toml = d && await git(['show', `${ref}:${d}`]);
    let listen: Pruefliste[] | null = null; // null: allgemeine Prüfung jedes PRs
    try { if (d && toml) listen = prueflisten(toml, d, dateien); } catch (err) {
      await halte(st, 'angehalten', `${T().autoMergeNicht}: ${T().prPruefungListe(meldung(err), s())}`);
      return false;
    }
    if (listen && !listen.length) return true;
    const schluessel = createHash('sha256').update(JSON.stringify([sha, basis, listen?.map((l) => [l.bereich, l.text])])).digest('hex');
    const z = datensatz(t, st);
    const plan = z.plan?.n ?? 0;
    const bisher = (z.pruefungen ?? []).filter((x) => x.plan === plan);
    const p = bisher.findLast((x) => x.schluessel === schluessel && x.urteil !== 'ausfall');
    if (!p) {
      const ausfaelle = bisher.filter((x) => x.urteil === 'ausfall' && x.schluessel === schluessel && x.zeit >= seit);
      const von = (k: RolleKonfig) => ausfaelle.filter((x) => (x.pruefer ? gleicherPruefer(x.pruefer, k) : k === kette[0])); // ältere Datensätze nennen ihn nicht
      const amEnde = kette.some((k) => von(k).filter((x) => !x.weiter).length >= 2);
      const offen = kette.filter((k) => (kette.length === 1 ? von(k).length < 2 : !von(k).some((x) => x.weiter)));
      // Pause oder Stopp der Bremse: der nächste. Bei der Drossel wird nur ein Platz knapp, da wartet der PR wie bisher auf claude.
      const claudeAus = pauseBis > jetzt() || aktuelleBremse().stufe === 'stopp';
      const pruefer = offen.find((k) => k.anbieter !== 'claude' || !claudeAus);
      if (amEnde || !offen.length) await halte(st, 'angehalten', `${T().autoMergeNicht}: ${T().prPruefungAusfall([...new Set(ausfaelle.map((x) => x.text))].join('; '), s())}`);
      else if (pruefer && !pruefLauf && !istDrain() && !claudeLimitSperre(pruefer.anbieter)) {
        startePruefung({ t, schluessel, kopf: sha, plan, pruefer }, { sha, basis, pfade: dateien, ...(listen ? { listen } : {}) });
      }
      return false;
    }
    const kommentar = `6-pruefung-${schluessel.slice(0, 12)}.md`;
    if (!existsSync(join(zustand(t), `${kommentar}.gesendet`))) await sende(t, kommentar, p.text, (await o.yt.kommentare(t)).filter(vomBot).map((k) => k.text));
    // Eine Runde je Planversion: Ging schon ein „nachbessern“ zu einem anderen Kopf an die Session, bleibt dieser Befund nur als Kommentar stehen.
    if (p.urteil === 'freigabe' || (p.urteil === 'nachbessern' && bisher.some((x) => x.urteil === 'nachbessern' && x.beauftragt && x.kopf !== sha))) return true;
    const auftrag = T().prPruefungAuftrag(pr, p.text, !!e().als_benutzer);
    schreibeAtomar(join(zustand(t), 'auftrag'), auftrag);
    if (p.urteil === 'stopp') await halte(st, 'angehalten', T().prPruefungStopp(pr, kommentar, s()));
    else await nacharbeit(st, auftrag, () => aendere(t, (x) => { for (const y of x.pruefungen ?? []) if (y.schluessel === schluessel && y.urteil === 'nachbessern') y.beauftragt = true; }));
    return false;
  }
  function startePruefung(l: NonNullable<typeof pruefLauf>, g: Parameters<typeof codeReview>[3]) {
    pruefLauf = l;
    const start = jetzt();
    const { anbieter, modell } = l.pruefer;
    console.log(`[${l.t}] Code-Prüfer: ${l.kopf.slice(0, 9)}, ${anbieter}${modell ? `:${modell}` : ''}`);
    void (async () => (o.codeReview ?? codeReview)(e(), l.t, l.pruefer, g, o.wegA))().catch((err): ReviewBewertung => {
      console.error(`[${l.t}] ${meldung(err)}`);
      l.eigen = err instanceof AuszugFehler; // liegt am Commit, nicht am Anbieter: der Grund steht dann ohne dessen Namen da
      const grund = (err instanceof AuszugFehler ? T().auszugHalt(err.message) : meldung(err)).slice(0, 300);
      return { ok: false, quelle: anbieter, grund, dauerS: Math.round((jetzt() - start) / 1000), tokens: null, cache: null, kostenUsd: null, basisSha: g.basis, headSha: g.sha };
    }).then((bew) => { l.fertig = bew; });
  }
  // Nur, wenn der Datensatz noch da ist und zur selben Planversion gehört. Folgen (Kommentar, Status, Merge) zieht erst geprueft.
  function uebernimmPruefung() {
    const l = pruefLauf;
    if (!l?.fertig) return;
    pruefLauf = undefined;
    const bew = l.fertig;
    verbuche({ ...reviewStatistik(l.pruefer, bew), ticket: l.t, typ: 'review' });
    const z = liesZustand(datei(l.t));
    if (!z || (z.plan?.n ?? 0) !== l.plan) return;
    const [urteil, text] = !bew.ok || bew.blind ? ['ausfall', `${l.eigen ? '' : `${prueferName(l.pruefer)}: `}${(bew.ok ? T().prPruefungBlind : bew.grund).slice(0, 300)}`] as const : [bew.urteil, reviewMarkdown(l.pruefer, bew)] as const;
    const neu = { schluessel: l.schluessel, kopf: l.kopf, plan: l.plan, zeit: jetzt(), urteil, text: text.slice(0, PRUEFTEXT_MAX),
      ...(urteil === 'ausfall' ? { pruefer: { anbieter: l.pruefer.anbieter, modell: l.pruefer.modell, url: l.pruefer.url }, weiter: !bew.ok && bew.ausgefallen === true } : {}) };
    aendere(l.t, (x) => { x.pruefungen = [...(x.pruefungen ?? []).filter((y) => y.plan === l.plan), neu]; });
  }

  // Fällt der eingestellte Prüfer aus, steht das im Dashboard und geht einmal je Ausfall über [benachrichtigung] hinaus: Der Eintrag in
  // blocked-meldungen.json (übersteht einen Neustart) bleibt, solange der Hinweis steht. ponytail: ein gescheiterter Versand wird nicht wiederholt.
  function prueferStand() {
    if (!wf) return [];
    const bremse = aktuelleBremse();
    const claudeBis = pauseBis > jetzt() ? pauseBis : bremse.stufe === 'stopp' ? bremse.bis ?? 0 : null;
    return prueferHinweise(rollenVon(e()), verbrauchText(), jetzt(), claudeBis);
  }
  function meldePrueferAusfall() {
    const da = new Set<string>();
    for (const h of prueferStand()) {
      const id = `${PRUEFER_VORSATZ}${h.anbieter}:${h.modell ?? ''}`;
      if (da.has(id)) continue; // derselbe Prüfer für PRs und Pläne: eine Meldung
      da.add(id);
      if (benachrichtiger.eintragVon(id)) continue;
      benachrichtiger.meldeBlocked({
        ticket: id, art: 'pruefer', titel: T().prueferAusfall(prueferName(h), h.limit), grund: T().prueferErsatz(h.rolle, h.ersatz && prueferName(h.ersatz)),
        url: '', phase: '', zeit: new Date(jetzt()).toISOString(), konfig: e().benachrichtigung, sprache: e().sprache,
      });
    }
    for (const id of benachrichtiger.alleTickets()) if (id.startsWith(PRUEFER_VORSATZ) && !da.has(id)) benachrichtiger.entferne(id);
  }

  // Neue Modi, offener PR. Reihenfolge: Frist (nur dirigent) → Draft/Konflikt/Rot wie bisher (auch bei selbst) → dirigent merged genau
  // die grüne SHA dieses Ticks, selbst wartet ohne Frist. Alles hängt an der Head-SHA dieses Ticks. Mit [rollen.pruefer] davor geprueft.
  async function wacheOffen(st: Ticket, pr: string, p: PrStand & { mergeable?: string; statusCheckRollup?: Check[] }, letzterSchritt: number, m: 'selbst' | 'dirigent') {
    const t = st.id;
    const sha = p.headRefOid;
    const checks = p.statusCheckRollup ?? [];
    const { neueste, rote, offen, gruen } = checkStand(checks);
    const rot = rote.map((c) => c.name);
    const max = e().staging_max_min ?? 180;
    if (m === 'dirigent' && jetzt() - (letzterSchritt || jetzt()) > max * 60_000) {
      const laufend = [...new Set(checks.filter((c) => c.status && c.status !== 'COMPLETED').map((c) => c.name))];
      const befund = laufend.length ? T().befundLaufend(laufend.join(', ')) : rot.length ? T().befundRot(rot.join(', ')) : !neueste.length ? T().befundKeine : T().befundMerge(p.mergeable, !!p.autoMergeRequest);
      return halte(st, 'angehalten', T().reviewHaltText(pr, max, befund, s()));
    }
    if (angefordert.has(pr)) return;
    if (p.isDraft) return halte(st, 'angehalten', `${T().autoMergeNicht}: ${T().draftPr(pr, s())}`);
    if (p.mergeable === 'CONFLICTING') return nacharbeit(st, (e().als_benutzer ? T().konfliktA : T().konflikt)(pr, basisZweig(e())));
    if (rot.length) {
      if (offen) return;
      const runs = [...new Set(rote.map((c) => /\/actions\/runs\/(\d+)/.exec(c.detailsUrl ?? '')?.[1]).filter(Boolean))] as string[];
      // Einmal je SHA selbst neu starten, gemerkt in „laeufe“ (überlebt einen Neustart des Dienstes).
      if (runs.length && !zeilen(t).includes(`ci-neustart ${sha}`)) {
        try {
          for (const r of runs) await gh(['run', 'rerun', r, '--failed']);
          schreibeZeile(t, `ci-neustart ${sha}`);
          console.log(`[${t}] CI rot (${rot.join(', ')}): Jobs einmal neu gestartet`);
          return;
        } catch (err) { console.error(`[${t}] Neustart der CI: ${meldung(err)}`); }
      }
      if (rote.every((c) => c.conclusion === 'CANCELLED')) return halte(st, 'angehalten', T().ciAbgebrochen(pr, rot.join(', ')));
      return ciRotNacharbeit(st, pr, rote, runs);
    }
    if (m === 'selbst') {
      // Ohne jeden Check (keine CI) erst 2 min nach dem Weg nach „In Review“: so lange können sich welche melden.
      const bereit = neueste.length ? gruen : !!letzterSchritt && jetzt() - letzterSchritt >= 120_000;
      if (!offen && bereit && p.mergeable === 'MERGEABLE') await geprueft(st, pr, sha, letzterSchritt);
      return;
    }
    if (!neueste.length) {
      // Wartebeginn je SHA in „laeufe“; „Ready“ nach dem Halt (neues review-start) gibt ein neues Fenster.
      const z = zeilen(t).find((x) => x.startsWith(`checks-seit ${sha} `));
      if (!z) return schreibeZeile(t, `checks-seit ${sha} ${jetzt()}`);
      if (jetzt() - Math.max(Number(z.split(' ')[2]) || 0, letzterSchritt) >= MERGE_NACH_MS) return halte(st, 'angehalten', T().keineChecks(pr, s()));
      return;
    }
    if (!offen && gruen && p.mergeable === 'MERGEABLE' && await geprueft(st, pr, sha, letzterSchritt)) return mergeSchritt(st, pr, p, true, sha);
  }

  // Moduswechsel (nur neue Modi): <worktrees>/.dirigent/merge-modus = { modus, aus: [{ ticket, pr }] }. Bei neuem (oder erstem) Modus kommen
  // alle Tickets mit PR, die nicht fertig oder abgebrochen sind, auf die Liste „Auto-Merge ausschalten“. Je Takt, unabhängig vom Ticketstatus:
  // offen mit Auto-Merge → ausschalten; gemergt, geschlossen oder ohne Auto-Merge → weg. Kein Merge für PRs auf der Liste (mergeSchritt).
  type ModusDatei = { modus?: string; aus: { ticket: string; pr: string }[] };
  const modusDatei = () => join(e().worktrees, '.dirigent', 'merge-modus');
  const liesModus = (): ModusDatei => {
    try {
      const d = JSON.parse(readFileSync(modusDatei(), 'utf8'));
      return { modus: d.modus, aus: Array.isArray(d.aus) ? d.aus.filter((x: { pr?: unknown }) => typeof x?.pr === 'string' && PR_URL.test(x.pr)) : [] };
    } catch { return { aus: [] }; }
  };
  const ausListe = () => (modus() ? liesModus().aus : []);
  const modusHinweis = () => { const a = wf ? ausListe() : []; return a.length ? T().mergeModusAus(a.map((x) => x.ticket).join(', ')) : ''; };
  const pruefHinweis = () => (pruefLauf && !pruefLauf.fertig ? T().prPruefungLaeuft(pruefLauf.t) : '');
  async function autoMergeAus() {
    const m = modus();
    // Ohne Schlüssel kein gemerkter Modus: ein späteres Setzen zählt dann wieder als Wechsel.
    if (!m) return rmSync(modusDatei(), { force: true });
    let d = liesModus();
    if (d.modus !== m) {
      const dir = join(e().worktrees, '.dirigent');
      const muster = ticketMuster(s().projekt);
      const aus = (existsSync(dir) ? readdirSync(dir) : []).filter((n) => muster.test(n)).flatMap((ticket) => {
        try {
          const z = liesZustand(datei(ticket));
          return z?.pr && PR_URL.test(z.pr) && z.phase !== 'fertig' && z.phase !== 'abgebrochen' ? [{ ticket, pr: z.pr }] : [];
        } catch { return []; }
      });
      d = { modus: m, aus };
      mkdirSync(dir, { recursive: true });
      schreibeAtomar(modusDatei(), JSON.stringify(d));
    }
    const rest: ModusDatei['aus'] = [];
    for (const x of d.aus) {
      try {
        const p = JSON.parse(await gh(['pr', 'view', x.pr, '--json', 'state,autoMergeRequest']));
        if (p.state !== 'OPEN' || !p.autoMergeRequest) continue;
        await gh(['pr', 'merge', x.pr, '--disable-auto']);
      } catch (err) { console.error(`[${x.ticket}] Auto-Merge ausschalten: ${meldung(err)}`); }
      rest.push(x);
    }
    if (rest.length !== d.aus.length) schreibeAtomar(modusDatei(), JSON.stringify({ ...d, aus: rest }));
  }

  // Folgeticket zur Liste: gemerkt, gefunden oder neu angelegt, und verknüpft. Rückgabe: seine ID; jeder Fehler wirft.
  // Vor dem Anlegen steht die Absicht mit zufälliger Kennung im Datensatz; das Ticket trägt sie als letzte Zeile. Weil sie erst hier entsteht,
  // kann kein Session-Text sie vorher kennen. Ausgang unklar (Zeitablauf, 5xx, Absturz): erst suchen, frühestens nach FOLGE_WARTE_MS erneut anlegen.
  // ponytail: Findet die Suche ein angelegtes Ticket länger nicht, entsteht je Versuch ein sichtbares Doppel; das ist besser als ein Ticket, das nie fertig wird.
  async function folgeticket(st: Ticket, pr: string, schritte: NonNullable<Zustand['inbetriebnahme']>): Promise<string> {
    const t = st.id;
    const { sucheFolge, legeFolgeAn, verknuepfe } = o.yt;
    if (!sucheFolge || !legeFolgeAn || !verknuepfe) throw new Error('Tracker kann keine Tickets anlegen');
    const hash = createHash('sha256').update(JSON.stringify(schritte)).digest('hex');
    const zeile = (kennung: string) => `dirigent-inbetriebnahme: ${kennung}`;
    const merke = (id: string, h: string) => aendere(t, (z) => { z.folgeticket = { id, hash: h }; delete z.folge_absicht; });
    const offen = datensatz(t).folge_absicht;
    if (offen?.seit !== undefined) {
      const id = await sucheFolge(zeile(offen.kennung));
      if (id) merke(id, offen.hash);
      else if (jetzt() - offen.seit < FOLGE_WARTE_MS) throw new Error(T().folgeUnklar);
    }
    const alt = datensatz(t).folgeticket;
    if (alt?.hash !== hash) {
      const kennung = offen?.hash === hash ? offen.kennung : randomBytes(16).toString('hex');
      const verweis = (id: string) => (s().typ === 'github' ? `#${id.split('-').at(-1)}` : id);
      // Session-Text zitiert (nie eine FREIGABE-Zeile am Zeilenanfang), „@“ mit Leerzeichen der Breite null: benachrichtigt niemanden.
      const fremd = (text: string) => sauber(text).replaceAll('@', '@\u200b');
      const text = schritte.map((x) => zitiere(fremd(T().folgeSchritt(x.was, x.wer, x.beleg)))).join('\n\n');
      aendere(t, (z) => { z.folge_absicht = { kennung, hash, seit: jetzt() }; });
      try {
        merke(await legeFolgeAn(t, fremd(T().folgeTitel(st.titel)).slice(0, 250), `${T().folgeText(verweis(t), pr, text, alt && verweis(alt.id))}\n\n${zeile(kennung)}`), hash);
      } catch (err) {
        if ((err as { nichtAngelegt?: boolean }).nichtAngelegt) aendere(t, (z) => { delete z.folge_absicht?.seit; });
        else if (datensatz(t).folge_absicht) aendere(t, (z) => { z.folge_absicht!.seit = jetzt(); }); // die Frist zählt ab dem Ende des Versuchs
        throw err;
      }
    }
    const { id, verknuepft } = datensatz(t).folgeticket!;
    if (!verknuepft) {
      await verknuepfe(t, id);
      aendere(t, (z) => { z.folgeticket!.verknuepft = true; });
    }
    return id;
  }

  // Einziger Weg nach „Done“ (ohne Staging nach dem Merge, sonst mit grünem Staging bzw. Deploy). Leere Liste: kein zusätzlicher Aufruf. Offene Schritte: erst
  // das Folgeticket, dann „Done“ mit Verweis. Scheitert es, bleibt das Ticket „In Review“, jede Wache versucht es neu; nach staging_max_min Halt.
  async function schliesseAb(st: Ticket, pr: string, text: string, grund: string, p: { additions?: number; deletions?: number }) {
    const t = st.id;
    const { inbetriebnahme: schritte } = datensatz(t, st);
    let zusatz = '';
    if (!schritte) {
      // Kein „review“ kommt ohne gespeicherte Liste durch. Fehlt sie, stammt das Ticket von einem älteren Stand, oder ein Mensch hat es nach der
      // erfolglosen Rückfrage selbst auf „In Review“ gestellt.
      if (zeilen(t).some((x) => x.startsWith('inbetriebnahme-gefragt '))) return halte(st, 'angehalten', T().inbetriebFehlt(s()));
      zusatz = `\n${T().inbetriebUnbekannt}`;
    } else if (schritte.length) {
      try {
        if (!await frisch(st)) return;
        const id = await folgeticket(st, pr, schritte);
        zusatz = `\n${T().inbetriebOffen(id, ticketLink(id))}`;
      } catch (err) {
        if (err instanceof ZustandFehler) throw err;
        protokoll(t, err);
        const warum = meldung(err).split('\n')[0].slice(0, 300).replaceAll('@', '@\u200b');
        const { seit, gemeldet } = aendere(t, (z) => (z.folge_fehler = { ...z.folge_fehler, seit: z.folge_fehler?.seit ?? jetzt() }));
        const max = e().staging_max_min ?? 180;
        // Ein Fehler hier (Tracker ganz weg) darf nicht in den Fehlerweg der Wache: Nach deren Halt startete „Ready“ eine Session.
        try {
          if (jetzt() - seit > max * 60_000) {
            await halte(st, 'angehalten', T().folgeHaltText(max, warum, s()));
            aendere(t, (z) => { delete z.folge_fehler?.seit; }); // „Ready“ oder „In Review“ danach: neues Fenster
          } else if (!gemeldet && await frisch(st)) {
            await kommentiere(t, `${V} ${T().folgeFehler(warum, s())}`);
            aendere(t, (z) => { z.folge_fehler!.gemeldet = true; });
          }
        } catch (fehler) { protokoll(t, fehler); }
        return;
      }
      aendere(t, (z) => { delete z.folge_fehler?.seit; });
    }
    if (!await wechsle(st, s().fertig, `${V} ${text}${zusatz}\n\n${tokenText(t)}`)) return;
    phaseNach(t, 'fertig', grund);
    doneVerbuchung(t, st.titel, pr, p.additions, p.deletions);
  }

  async function wachePr(st: Ticket, pr: string, letzterSchritt: number, holeBuildRuns: typeof buildRuns, holeHandRuns: typeof handRuns, deploys: typeof holeDeploys) {
    const t = st.id;
    const p = JSON.parse(await gh(['pr', 'view', pr, '--json', PR_FELDER + ',mergeable,mergedAt,mergeCommit,statusCheckRollup,additions,deletions']));
    if (p.state === 'CLOSED') return halte(st, 'angehalten', T().geschlossen);
    // Neue Modi: eigener Pfad für den offenen PR; geschlossen und gemergt (Staging) laufen wie bisher.
    if (p.state === 'OPEN' && modus()) return wacheOffen(st, pr, p, letzterSchritt, modus()!);
    if (p.state === 'OPEN') {
      // Das Rollup führt jeden Lauf auf der SHA, auch von concurrency abgebrochene; je Check zählt nur der neueste.
      // Nach startedAt, nicht nach Lauf-ID: ein Rerun behält die alte ID. Laufende/wartende gelten als neuester Stand.
      const beginn = (c: Check) => (c.status && c.status !== 'COMPLETED' ? Infinity : Date.parse(c.startedAt ?? '') || 0);
      const checks: Check[] = p.statusCheckRollup ?? [];
      const neueste = [...new Map([...checks].sort((a, b) => beginn(a) - beginn(b)).map((c) => [`${c.workflowName}/${c.name}`, c])).values()];
      const rote = neueste.filter((c) => ROT.includes(c.conclusion ?? ''));
      const rot = rote.map((c) => c.name);
      const offen = checks.some((c) => c.status && c.status !== 'COMPLETED');
      // Kein Warten ohne Ende, vor allen Wartepfaden (auch „rot, aber Jobs laufen noch“): offen ohne Merge länger als staging_max_min
      // seit dem letzten Weg nach „In Review“ → Blocked mit Befund. „Ready“ holt nur den Merge-Schritt nach (holeMergeNach), neues Fenster.
      const seit = letzterSchritt || jetzt();
      const max = e().staging_max_min ?? 180;
      if (jetzt() - seit > max * 60_000) {
        const laufend = [...new Set(checks.filter((c) => c.status && c.status !== 'COMPLETED').map((c) => c.name))];
        const befund = laufend.length ? T().befundLaufend(laufend.join(', ')) : rot.length ? T().befundRot(rot.join(', ')) : !neueste.length ? T().befundKeine : T().befundMerge(p.mergeable, !!p.autoMergeRequest);
        return halte(st, 'angehalten', T().reviewHaltText(pr, max, befund, s()));
      }
      if (angefordert.has(pr)) return;
      // Die Session öffnet PRs nie als Draft: anhalten, bevor Konflikt oder rote Checks eine Nacharbeit oder einen CI-Neustart auslösen.
      if (p.isDraft) return halte(st, 'angehalten', `${T().autoMergeNicht}: ${T().draftPr(pr, s())}`);
      if (p.mergeable === 'CONFLICTING') return nacharbeit(st, (e().als_benutzer ? T().konfliktA : T().konflikt)(pr, basisZweig(e())));
      const runs = [...new Set(rote.map((c) => /\/actions\/runs\/(\d+)/.exec(c.detailsUrl ?? '')?.[1]).filter(Boolean))] as string[];
      if (rot.length) {
        // Solange Jobs laufen, lässt GitHub keinen Neustart zu; eine Session könnte dann auch nichts tun.
        if (checks.some((c) => c.status && c.status !== 'COMPLETED')) return;
        // Erst einmal selbst neu starten (Runner-Störung kostet so keine Session); bleibt derselbe Commit rot, repariert die Session.
        if (runs.length && neugestartet.get(t) !== p.headRefOid) {
          try {
            for (const r of runs) await gh(['run', 'rerun', r, '--failed']);
            neugestartet.set(t, p.headRefOid);
            console.log(`[${t}] CI rot (${rot.join(', ')}): Jobs einmal neu gestartet`);
            return;
          } catch (err) { console.error(`[${t}] Neustart der CI: ${meldung(err)}`); }
        }
        // Einen Abbruch kann die Session nicht beheben: keine Nacharbeit, der Betreiber sieht nach.
        if (rote.every((c) => c.conclusion === 'CANCELLED')) return halte(st, 'angehalten', T().ciAbgebrochen(pr, rot.join(', ')));
      }
      if (rot.length) return ciRotNacharbeit(st, pr, rote, runs);
      // Im selben Tick kann GitHub den gerade angeforderten Auto-Merge noch als aus melden.
      // Zwei Minuten seit dem Weg nach „In Review“ warten, PRs ohne Eintrag sofort nachholen.
      if (!p.autoMergeRequest && (!letzterSchritt || jetzt() - letzterSchritt >= 120_000)) return mergeSchritt(st, pr, p);
      // GitHubs Auto-Merge feuert nicht immer (PR #2341/#2357: grün, clean, Auto-Merge an, 12–34 h kein Merge, alle Nachrücker standen).
      // Darum: alle Checks fertig, mindestens einer SUCCESS, keiner anders als SUCCESS/NEUTRAL/SKIPPED, seit 10 min nichts Neues
      // → selbst mergen, nur genau den geprüften Commit und nur ohne nicht freigegebene Stoppzone im PR (ein späterer Push liefe sonst ungeprüft durch).
      // Die Pflicht-Checks erzwingt GitHub zusätzlich (enforce_admins an, Stand 06.12.2026).
      const fertig = Math.max(0, ...neueste.map((c) => Date.parse(c.completedAt ?? '') || 0));
      const gruen = neueste.some((c) => c.conclusion === 'SUCCESS') && neueste.every((c) => ['SUCCESS', 'NEUTRAL', 'SKIPPED'].includes(c.conclusion ?? ''));
      if (p.autoMergeRequest && !offen && gruen && fertig && p.mergeable === 'MERGEABLE' && jetzt() - fertig >= MERGE_NACH_MS) {
        return mergeSchritt(st, pr, p, true);
      }
      return;
    }
    if (p.state !== 'MERGED') throw new Error(T().prUnklar(pr));
    phaseNach(t, 'merge', 'PR gemergt');
    // Trotz „stopp“ von Hand gemergt: der liegengebliebene Auftrag des Code-Prüfers ist erledigt (nur seiner, erkennbar am Anfang).
    const auftrag = join(zustand(t), 'auftrag');
    if (existsSync(auftrag) && Object.values(TEXTE).some((x) => readFileSync(auftrag, 'utf8').startsWith(x.prPruefungKopf))) rmSync(auftrag, { force: true });
    // Ohne Staging-Wache (staging.aktiv = false) ist „gemergt“ fertig.
    if (!e().staging.aktiv) return schliesseAb(st, pr, T().gemergt(pr), 'gemergt', p);
    const sha = p.mergeCommit?.oid;
    const seit = Date.parse(p.mergedAt);
    // Der Staging-Deploy ist ein Job im Lauf von staging.build_workflow (Schritt staging.deploy_schritt).
    // Nur workflow_run: ein manueller Dispatch baut, deployt aber nicht. Neueste zuerst; je Wache-Durchlauf höchstens einmal abgefragt.
    if (!sha || !Number.isFinite(seit)) throw new Error(T().prUnklar(pr));
    if (letzteZeit(t, 'merge') < seit) schreibeZeile(t, `merge ${seit}`);
    if (neuesZiel()) return wacheDeploy(st, pr, p, sha, seit, await deploys());
    const runs = await holeBuildRuns();
    const nachfahre = async (h: string) => {
      if (h === sha) return true;
      try { await git(['merge-base', '--is-ancestor', sha, h]); return true; } catch { return false; }
    };
    async function erster(liste: BuildRun[], passt: (r: BuildRun) => Promise<boolean>) {
      for (const r of liste) if (await passt(r)) return r;
    }
    // Echter Staging-Stand statt Lauf-Ergebnis: ein grüner Lauf kann das SHA-Gate getroffen haben (neuerer Merge auf main) und nichts deployt.
    // Lief der Schritt staging.deploy_schritt grün, war headSha main-HEAD und liegt auf Staging; der neueste solche Lauf ist der Staging-Stand.
    // ponytail: hängt am Schrittnamen staging.deploy_schritt; heißt er anders, wird nie grün und die Wache hält nach staging_max_min an.
    const staging = await erster(runs, async r => r.conclusion === 'success' && await deployLief(r.databaseId));
    // Sonst ein grüner Hand-Dispatch von staging.hand_workflow auf main ohne Eingabe-SHA; er deployt main-HEAD, also mindestens seine headSha.
    // ponytail: Deploys per Skript direkt auf dem Server sieht die Wache weiter nicht (dafür bräuchte sie SSH wie deploy-verify.sh).
    const gruen = staging && await nachfahre(staging.headSha) ? staging
      : await erster(await holeHandRuns(), async r => r.conclusion === 'success' && await nachfahre(r.headSha) && await deployLief(r.databaseId, true));
    const eigenRot = runs.find((r) => r.headSha === sha && r.conclusion === 'failure');
    // Ein noch laufender Lauf auf einem Nachfahren (auch der eigene, neu gestartete) kann den Merge gleich deployen.
    const laeuft = () => erster(runs, async r => r.status !== 'completed' && await nachfahre(r.headSha));
    if (gruen) {
      await schliesseAb(st, pr, T().stagingGruen(gruen.url), 'auf Staging', p);
    } else if (eigenRot) {
      // Rot zählt nur auf dem eigenen Merge-Commit: ein roter späterer Lauf kann von einem anderen Ticket kommen.
      if (await laeuft() && jetzt() - seit <= 2 * (e().staging_max_min ?? 180) * 60_000) return;
      // Gedächtnis je Lauf-ID in der Datei „laeufe“: überlebt Neustarts des Dienstes und zählt nicht als Start.
      const id = eigenRot.databaseId;
      const gemerkt = (art: string) => zeilen(t).includes(`${art} ${id}`);
      // Erst einmal selbst neu starten: ein Runner-Abbruch kostet so keine Session.
      if (!gemerkt('staging-neustart')) {
        try {
          await gh(['run', 'rerun', String(id), '--failed']);
          schreibeZeile(t, `staging-neustart ${id}`);
          console.log(`[${t}] Staging rot (${eigenRot.url}): Lauf einmal neu gestartet`);
          return;
        } catch (err) { console.error(`[${t}] Neustart des Staging-Laufs: ${meldung(err)}`); }
      }
      // Je Lauf höchstens eine Nacharbeit; einen Abbruch kann die Session nicht beheben.
      if (gemerkt('staging-nacharbeit') || await abgebrochen(id)) return halte(st, 'angehalten', T().stagingRot(eigenRot.url, s()));
      const zweig = `agent/${t}-${zaehler(t)}`;
      if (e().als_benutzer) await schreibeCiLog(t, [`${e().staging.build_workflow}: failure ${eigenRot.url}`, ''], [String(id)]);
      const auftrag = e().als_benutzer
        ? T().stagingNacharbeitA(pr, eigenRot.url, join(exportVon(e(), t), 'ci-fehler.log'), zweig, basisZweig(e()))
        : T().stagingNacharbeit(pr, eigenRot.url, eigenRot.url.split('/').pop() ?? '', zweig, basisZweig(e()));
      if (await nacharbeit(st, auftrag)) {
        schreibeZeile(t, `staging-nacharbeit ${id}`);
      }
    // Ohne roten eigenen Lauf weiter warten (Staging-Deploys stauen sich bei vielen Merges); Halt erst nach staging_max_min.
    // Ein laufender Lauf verlängert die Frist, aber höchstens auf das Doppelte: eine Kette ständig neuer Läufe hält sonst ohne Ende fest.
    } else if (jetzt() - seit > (e().staging_max_min ?? 180) * 60_000 && (!await laeuft() || jetzt() - seit > 2 * (e().staging_max_min ?? 180) * 60_000)) {
      const letzter = await erster(runs, async r => ['failure', 'cancelled', 'skipped'].includes(r.conclusion) || (r.conclusion === 'success' && !await deployLief(r.databaseId)));
      const stand = staging ? `${staging.headSha.slice(0, 9)} (${staging.url})` : T().standUnbekannt(e().staging.build_workflow);
      const zuletzt = letzter ? `${letzter.conclusion === 'success' ? T().uebersprungen : letzter.conclusion}: ${letzter.url}` : T().keinLauf;
      await halte(st, 'angehalten', T().stagingZeit(e().staging_max_min ?? 180, sha.slice(0, 9), stand, zuletzt, s()));
    }
  }

  // Gemergt, Bauform workflow oder umgebung. Nur die Grün-Regel führt zu „Done“; Rot, Frist und Unklares führen zu Nacharbeit oder „Blocked“.
  async function wacheDeploy(st: Ticket, pr: string, p: { additions?: number; deletions?: number }, sha: string, gemergtAm: number, liste: Deploy[]) {
    const t = st.id;
    const { workflow, umgebung } = e().staging;
    const ziel = workflow !== undefined ? T().zielWorkflow(workflow) : T().zielUmgebung(umgebung!);
    const b = basisZweig(e());
    // Alle Commits auf dem Basiszweig, die den Merge enthalten.
    const nach = new Set([sha, ...(await git(['rev-list', '--ancestry-path', `${sha}..origin/${b}`])).split('\n').filter(Boolean)]);
    const eigene = liste.filter((x) => x.sha === sha && !x.dispatch);
    if (eigene.some((x) => x.actions) || liste.find((x) => x.ergebnis === 'gruen')?.actions) return halte(st, 'angehalten', T().deployActions(umgebung!, s()));
    const gruen = gruenerEintrag(liste, (h) => nach.has(h));
    if (gruen) return schliesseAb(st, pr, T().deployGruen(ziel, gruen.url), 'Deploy grün', p);
    // Ein laufender Deploy auf dem Merge oder einem Nachfahren verlängert die Frist höchstens auf das Doppelte. Nach einem Halt beginnt sie neu (wache).
    const wartet = jetzt() - Math.max(gemergtAm, letzteZeit(t, 'staging-frist'));
    const max = e().staging_max_min ?? 180;
    const laeuft = liste.some((x) => x.ende === null && nach.has(x.sha));
    // Rot zählt nur auf dem eigenen Merge-Commit, dort der jüngste Stand. Merker je Merge-Commit: ein Neustart, eine Nacharbeit. Beide stehen vor
    // der Aktion in „laeufe“: ein Absturz oder eine verlorene Antwort danach wiederholt sie nicht.
    const rot = !laeuft && eigene[0]?.ergebnis === 'rot' ? eigene[0] : undefined;
    if (rot) {
      const gemerkt = (art: string) => zeilen(t).includes(`${art} ${sha}`);
      if (workflow !== undefined && !gemerkt('staging-neustart')) {
        schreibeZeile(t, `staging-neustart ${sha}`);
        // Scheitert der Aufruf, entscheidet der nächste Durchlauf am echten Stand: läuft er doch, warten; sonst Nacharbeit.
        try {
          await gh(['run', 'rerun', rot.id, '--failed']);
          console.log(`[${t}] Deploy rot (${rot.url}): Lauf einmal neu gestartet`);
        } catch (err) { console.error(`[${t}] Neustart des Deploy-Laufs: ${meldung(err)}`); }
        return;
      }
      const a = !!e().als_benutzer;
      const log = workflow === undefined ? T().deployOhneLog : a ? T().deployLogDatei(join(exportVon(e(), t), 'ci-fehler.log')) : T().deployLog(rot.id);
      const auftrag = T().deployNacharbeit(pr, ziel, rot.url, log, `agent/${t}-${zaehler(t)}`, b, a);
      // Merker steht und genau dieser Auftrag liegt noch: der Statuswechsel kam nicht an, also noch einmal geben. Jeder Sessionstart löscht die Datei
      // und zählt den Zweig weiter; ein fremder oder schon verbrauchter Auftrag passt darum nie.
      const liegt = join(zustand(t), 'auftrag');
      const begonnen = gemerkt('staging-nacharbeit');
      const grund = begonnen && !(existsSync(liegt) && readFileSync(liegt, 'utf8') === auftrag) ? T().deployRotSchon
        : workflow !== undefined && await abgebrochen(rot.id) ? T().deployRotAbbruch
          : nacharbeiten(t) >= e().max_nacharbeit ? T().deployRotMax(e().max_nacharbeit) : '';
      if (grund) return halte(st, 'angehalten', T().deployRot(ziel, rot.url, grund, s()));
      if (a && workflow !== undefined) await schreibeCiLog(t, [`${workflow}: failure ${rot.url}`, ''], [rot.id]);
      await nacharbeit(st, auftrag, () => { if (!begonnen) schreibeZeile(t, `staging-nacharbeit ${sha}`); });
      return;
    }
    if (wartet > max * 60_000 && (!laeuft || wartet > 2 * max * 60_000)) {
      const x = liste.find((y) => nach.has(y.sha));
      await halte(st, 'angehalten', T().deployZeit(max, sha.slice(0, 9), ziel, x ? `${x.stand} ${x.url}`.trim() : '', s()));
    }
  }

  async function wache() {
    let fetch: Promise<string> | undefined;
    let build: ReturnType<typeof buildRuns> | undefined;
    let hand: ReturnType<typeof handRuns> | undefined;
    let deploys: ReturnType<typeof holeDeploys> | undefined;
    try { uebernimmPruefung(); } catch (err) { protokoll('Code-Prüfer', err); }
    for (const st of wartend) {
      const t = st.id;
      if (st.status !== s().review || !st.hatTag) continue;
      try {
        const platzStand = await klonStand(e(), t, o.wegA);
        if (platzStand === 'altbau' && !altbauGemeldet.has(t)) { altbauGemeldet.add(t); console.error(`[${t}] ${T().altbau}`); }
        if (platzStand !== 'fertig' || !await frisch(st)) continue;
        // Zurück nach einem Halt: neues Wartefenster für den Deploy, einmal je Wiederaufnahme (danach ist die Phase nicht mehr blocked).
        if (neuesZiel() && liesZustand(datei(t))?.phase === 'blocked') schreibeZeile(t, `staging-frist ${jetzt()}`);
        // „In Review“ heißt Phase review oder merge (auch nach einem Halt, den der Betreiber zurück auf „In Review“ stellt).
        aendere(t, (z) => { if (z.phase !== 'review' && z.phase !== 'merge') uebergang(z, arbeitsPhase(z) === 'merge' ? 'merge' : 'review', 'In Review', jetzt()); }, st);
        const letzterSchritt = letzteZeit(t, 'bereit', 'review-start');
        if (!letzterSchritt) schreibeZeile(t, `review-start ${jetzt()}`);
        await (fetch ??= Promise.resolve(git(['fetch', '-q', 'origin', basisZweig(e())])));
        const pr = await findePr(t);
        if (pr) await wachePr(st, pr, letzterSchritt, () => build ??= buildRuns(), () => hand ??= handRuns(), () => deploys ??= holeDeploys());
        else await halte(st, 'angehalten', T().ohnePr(t, s()));
      } catch (err) {
        if (err instanceof ZustandFehler) { await zustandHalt(t, err, [s().review]); continue; }
        protokoll(t, err);
        const max = e().staging_max_min ?? 180;
        try {
          // merge = "selbst": für den offenen PR keine Frist, erst nach dem Merge (Staging). Ein Merge vor dem letzten bereit/review-start
          // gehört zu einem früheren PR (Staging-Nacharbeit) und zählt nicht.
          const gemergt = letzteZeit(t, 'merge');
          const ab = modus() === 'selbst' ? (gemergt > letzteZeit(t, 'bereit', 'review-start') ? gemergt : 0) : letzteZeit(t, 'bereit', 'review-start', 'merge');
          const seit = ab && neuesZiel() ? Math.max(ab, letzteZeit(t, 'staging-frist')) : ab;
          if (seit && jetzt() - seit > max * 60_000) await halte(st, 'angehalten', T().wacheFehler(max, meldung(err)));
        } catch (fehler) { protokoll(t, fehler); }
      }
    }
  }

  return {
    async tick() {
      if (imTick) return;
      imTick = true;
      try {
        fehler = '';
        const gueltig = pruefeUndLadeWf();
        if (!wf) return;
        angefordert.clear();
        const n = ticks++;
        if (n === 0 && existsSync(pauseDatei())) pauseBis = Number(readFileSync(pauseDatei(), 'utf8')) || 0;
        if (n === 0 && existsSync(limitDatei())) {
          const geladen = ladeLimitDatei(limitDatei());
          if (geladen.pauseQuelle) pauseQuelle = geladen.pauseQuelle;
          if (geladen.letztesLimit) letztesLimit = geladen.letztesLimit;
          if (geladen.fenster.size) limitFenster = geladen.fenster;
        }
        const schritte = [schritt1, schritt2, ...(gueltig ? [schritt3] : []), schritt5, testDbStopps, ...(ohneGithub() ? [] : [autoMergeAus]), ...(n % 4 === 0 && !ohneGithub() ? [wache] : []), ...(n % 20 === 0 ? [schritt4] : []), meldePrueferAusfall];
        for (const s of schritte) {
          try { await s(); } catch (err) { protokoll(s.name, err); }
        }
        letzterTickAm = jetzt();
      } finally {
        imTick = false;
      }
    },

    ladeKonfigNach() {
      if (imTick) return false;
      return pruefeUndLadeWf();
    },

    stand() {
      // Phase aus dem Datensatz; ohne Datensatz „läuft“, kaputt „?“.
      const phase = (t: string) => { try { return liesZustand(datei(t))?.phase ?? T().phaseLaeuft; } catch { return '?'; } };
      return {
        laeufe: [...laeufe.values()]
          .map(({ lauf: l, titel, endeGeschrieben }) => {
            // Ticket-Summe: frühere Läufe aus „laeufe“ plus dieser, solange sein Ende dort noch nicht steht.
            const [tokens, cache] = summeLaeufe(zeilen(l.ticket));
            const jetzig = endeGeschrieben ? [0, 0] : [l.tokens, l.cacheTokens];
            return { ticket: l.ticket, titel, phase: phase(l.ticket), seit: l.start, letzteAktivitaet: l.letzteAktivitaet, letztesWerkzeug: l.letztesWerkzeug, tokens: tokens + jetzig[0], cacheTokens: cache + jetzig[1], ramPeakGb: gb(l.ramPeakGb), swapPeakGb: gb(l.swapPeakGb) };
          })
          .sort((x, y) => y.seit - x.seit),
        wartend: wartend.map((t) => ({ ticket: t.id, titel: t.titel, status: t.status })).sort((x, y) => Number(y.status === wf?.e.tracker.blockiert) - Number(x.status === wf?.e.tracker.blockiert)),
        meldungen: [
          drainMeldung(),
          pauseBis > jetzt() ? T().pause(pauseBis) : '',
          wfFehler ? T().wfUngueltig(wfFehler) : '',
          platz,
          zonenFehler,
          modusHinweis(),
          pruefHinweis(),
          ...[...bauWartet].map(([t, grund]) => `${t}: ${grund}`),
          fehler ? T().letzterFehler(fehler) : '',
        ].filter(Boolean),
      };
    },

    standDetail() {
      const bremse = aktuelleBremse();
      const pausiert = pauseBis > jetzt();
      const up = o.updateStand?.() ?? null;
      const updateHinweis = up?.status === 'rollback' && up.fehler
        ? T().updateRollback(up.fehler)
        : up?.status === 'rollback_fehler' && up.fehler
          ? T().updateFehler(up.fehler)
          : '';
      const startBlocker = [
        drainMeldung(),
        pausiert ? T().pause(pauseBis) : '',
        !pausiert && bremse.stufe === 'stopp' ? T().limitBremseStopp(limitGrundText(bremse.ausloeser), bremse.bis) : '',
        wfFehler ? T().wfUngueltig(bereinigeFuerJson(wfFehler)) : '',
        platz,
        zonenFehler ? bereinigeFuerJson(zonenFehler) : '',
      ].filter(Boolean);
      // Zurückgehaltene Tickets (bauWartet) stehen nur in zurueckgehalten (eigener Abschnitt der Oberfläche), nicht hier: sonst doppelt und
      // als Fehler-Banner. stand() nennt sie weiter in seinen Meldungen.
      const meldungen = [
        ...startBlocker,
        updateHinweis,
        modusHinweis(),
        pruefHinweis(),
        fehler ? T().letzterFehler(bereinigeFuerJson(fehler)) : '',
      ].filter(Boolean);
      const aktive = [...laeufe.values()].filter((x) => !x.lauf.beendet);
      let ramFreiGb: number | null = null;
      try { const r = ramGb(); if (Number.isFinite(r)) ramFreiGb = Math.round(r * 100) / 100; } catch {}
      let platzFreiGb: number | null = null;
      try { if (wf) { const f = freiGb(platzOrt(e())); if (Number.isFinite(f)) platzFreiGb = Math.round(f * 100) / 100; } } catch {}
      const liveLimit = [...laeufe.values()]
        .map((x) => x.lauf.limitInfo)
        .filter((x): x is LimitInfo => !!x)
        .sort((a, b) => b.beobachtetAm - a.beobachtetAm)[0] ?? null;
      const aktLimit = liveLimit && (!letztesLimit || liveLimit.beobachtetAm >= letztesLimit.beobachtetAm) ? liveLimit : letztesLimit;
      const verfallMin = wf ? schwellenVon(wf.e.limit).verfallMin : 60;
      const aktiveFenster = frischeFenster(aktuellesLimitFenster(), jetzt(), verfallMin);
      // Schritt der Leiste: wo das Ticket fachlich steht, auch wenn es blockiert ist. Den Verlauf prüft das Lesen nicht: ein beschädigter
      // Eintrag ergibt hier null und verdeckt die übrigen Werte des Datensatzes nicht.
      const schrittVon = (z: Zustand): Phase | null => { try { const p = arbeitsPhase(z); return PHASEN.includes(p) ? p : null; } catch { return null; } };
      // Dauer je Phase bis jetzt, ebenso für sich gefangen: ein beschädigter Verlauf ergibt null.
      const phasenVon = (z: Zustand): Record<string, number> | null => {
        try {
          return Object.fromEntries(Object.entries(phasenDauerMs(z, jetzt())).filter(([p, ms]) => PHASEN.includes(p as Phase) && Number.isFinite(ms)));
        } catch { return null; }
      };
      const ticketInfo = (t: string) => {
        try {
          const z = liesZustand(datei(t));
          if (!z) return { phase: null as string | null, schritt: null, phasenMs: null, phaseSeit: null as number | null, planVersion: null as number | null, pr: null as string | null };
          return {
            phase: z.phase,
            schritt: schrittVon(z),
            phasenMs: phasenVon(z),
            phaseSeit: z.verlauf.at(-1)?.zeit ?? null,
            planVersion: z.plan?.n ?? null,
            pr: z.pr ?? null,
          };
        } catch {
          return { phase: '?' as string | null, schritt: null, phasenMs: null, phaseSeit: null, planVersion: null, pr: null };
        }
      };
      return {
        version: SHA,
        gestartetAm,
        letzterTickAm,
        trackerZuletztOkAm,
        drain: istDrain(),
        konfigGueltig: !wfFehler,
        trackerTyp: wf?.e.tracker.typ ?? 'youtrack',
        stagingAktiv: wf?.e.staging.aktiv ?? false,
        update: up,
        rollen: wf ? (() => {
          const r = rollenVon(e());
          return {
            planer: { anbieter: r.planer.anbieter, modell: r.planer.modell ?? null, effort: r.planer.effort ?? null, url: r.planer.url ?? null },
            bauer: { anbieter: r.bauer.anbieter, modell: r.bauer.modell, effort: r.bauer.effort ?? null },
            pruefer: r.pruefer ? { anbieter: r.pruefer.anbieter, modell: r.pruefer.modell ?? null, effort: r.pruefer.effort ?? null, url: r.pruefer.url ?? null } : null,
            zweitmeinung: r.zweitmeinung.map((p) => ({ anbieter: p.name, modell: p.modell ?? null, effort: p.effort ?? null, url: p.url ?? null })),
          };
        })() : null,
        startBlocker,
        meldungen,
        prueferHinweise: prueferStand(),
        kapazitaet: {
          laeufeAktiv: aktive.length,
          maxParallel: wf?.e.max_parallel ?? null,
          bauAktiv: aktive.filter((x) => x.bau).length,
          maxBau: wf ? (e().max_bau ?? 1) : null,
          ramFreiGb,
          minRamGb: wf?.e.min_ram_gb ?? null,
          minRamBauGb: wf ? (e().min_ram_bau_gb ?? 20) : null,
          platzFreiGb,
          minFreiGb: wf?.e.min_frei_gb ?? null,
        },
        limit: {
          pausiert,
          pauseBis: pausiert ? pauseBis : null,
          pauseQuelle: pausiert ? pauseQuelle : null,
          letztesEreignis: aktLimit,
          bremse,
          fenster: aktiveFenster,
        },
        laeufe: (() => {
          const gemesseneTickets = new Set<string>();
          const gemesseneCacheTickets = new Set<string>();
          if (wf && existsSync(verbrauchDatei())) {
            for (const line of readFileSync(verbrauchDatei(), 'utf8').split('\n')) {
              try {
                if (!line.trim()) continue;
                const r = JSON.parse(line) as { ticket?: string; typ?: string; vollstaendigkeit?: string; tokens?: unknown; cache?: unknown };
                if (!r.typ && r.ticket && r.vollstaendigkeit !== 'keine') {
                  if (typeof r.tokens === 'number' && Number.isFinite(r.tokens)) gemesseneTickets.add(r.ticket);
                  if (typeof r.cache === 'number' && Number.isFinite(r.cache)) gemesseneCacheTickets.add(r.ticket);
                }
              } catch {}
            }
          }
          return [...laeufe.values()]
            .map(({ lauf: l, titel, bau, nacharbeit, endeGeschrieben }) => {
              const [tokens, cache] = summeLaeufe(zeilen(l.ticket));
              const jetzigTokens = endeGeschrieben ? 0 : l.tokens;
              const jetzigCache = endeGeschrieben ? 0 : (l.hatCache ? l.cacheTokens : 0);
              const hatVorlauf = tokens > 0 || cache > 0 || gemesseneTickets.has(l.ticket);
              const hatCacheVorlauf = cache > 0 || gemesseneCacheTickets.has(l.ticket);
              const info = ticketInfo(l.ticket);
              return {
                ticket: l.ticket,
                titel,
                phase: info.phase ?? T().phaseLaeuft,
                schritt: info.schritt,
                phasenMs: info.phasenMs,
                // Was noch nicht in verbrauch.jsonl steht; null, sobald das Ende dort verbucht ist (sonst zählten die Kosten doppelt).
                offenerLauf: endeGeschrieben ? null : { vollstaendigkeit: vollstaendigkeitVon(l), kostenJeModell: l.kostenJeModell },
                bau,
                nacharbeit,
                anbieter: l.anbieter,
                modell: l.modell,
                effort: l.effort,
                seit: l.start,
                letzteAktivitaet: l.letzteAktivitaet,
                letztesWerkzeug: l.letztesWerkzeug,
                taetigkeit: l.taetigkeit,
                tokensLauf: l.hatNutzung ? l.tokens : null,
                cacheLauf: l.hatCache ? l.cacheTokens : null,
                kostenUsdLauf: l.kostenUsd,
                tokensTicket: hatVorlauf || l.hatNutzung ? tokens + jetzigTokens : null,
                cacheTicket: hatCacheVorlauf || l.hatCache ? cache + jetzigCache : null,
                ramPeakGb: gb(l.ramPeakGb),
                swapPeakGb: gb(l.swapPeakGb),
                planVersion: info.planVersion,
                pr: info.pr,
              };
            })
            .sort((x, y) => y.seit - x.seit);
        })(),
        wartend: wartend
          .map((t) => {
            const info = ticketInfo(t.id);
            const blockiertEintrag = wf && t.status === wf.e.tracker.blockiert ? benachrichtiger.eintragVon(t.id) : null;
            return {
              ticket: t.id,
              titel: t.titel,
              status: t.status,
              phase: info.phase === '?' ? null : info.phase,
              schritt: info.schritt,
              phasenMs: info.phasenMs,
              phaseSeit: info.phaseSeit,
              planVersion: info.planVersion,
              pr: info.pr,
              mergeSelbst: !!wf && info.schritt === 'review' && modus() === 'selbst',
              blockiertArt: blockiertEintrag?.art ?? null,
              blockiertGrund: blockiertEintrag?.grund_kurz ?? null,
              blockiertAm: blockiertEintrag?.zeit ?? null,
            };
          })
          .sort((x, y) => Number(y.status === wf?.e.tracker.blockiert) - Number(x.status === wf?.e.tracker.blockiert)),
        zurueckgehalten: [...bauWartet].map(([ticket, grund]) => ({ ticket, grund })),
      };
    },

    // ponytail: Datei bei jedem Seitenaufruf ganz gelesen (alle 15 s); ab einigen MB nur das Ende lesen oder je Tag verdichten.
    verbrauch: verbrauchText,
    evals: () => {
      if (!wf) return '';
      const p = evalIndexDatei();
      try {
        const st = statSync(p);
        if (evalCache && evalCache.pfad === p && evalCache.mtimeMs === st.mtimeMs && evalCache.size === st.size) return evalCache.inhalt;
        const inhalt = readFileSync(p, 'utf8');
        evalCache = { pfad: p, mtimeMs: st.mtimeMs, size: st.size, inhalt };
        return inhalt;
      } catch {
        evalCache = null;
        return '';
      }
    },

    aktuelleKonfig: () => wf?.e ?? null,
    drain(grund: 'manuell' | 'update' | 'werkzeug' = 'manuell') {
      if (grund === 'update') drainUpdate = true;
      else if (grund === 'werkzeug') drainWerkzeug = true;
      else drainManuell = true;
    },
    hebeUpdateDrainAuf() { drainUpdate = false; },
    hebeWerkzeugDrainAuf() { drainWerkzeug = false; },
    drainGrund: (): 'manuell' | 'update' | 'werkzeug' | null => (drainUpdate ? 'update' : drainWerkzeug ? 'werkzeug' : drainManuell ? 'manuell' : null),
    // Erst wenn auch ausgewertet: ein beendeter, aber nicht ausgewerteter Lauf hängt noch in laeufe.
    // Auch eine laufende PR-Prüfung erst fertig werden lassen und übernehmen, sonst wäre sie umsonst und liefe nach dem Neustart noch einmal.
    entleert: () => istDrain() && laeufe.size === 0 && !pruefLauf,

    warteAufBenachrichtigungen: () => benachrichtiger.warteAufAlle(),

    async beendeAlle() {
      await Promise.all([...laeufe.values()].map(async (ein) => {
        await beendeUndWarte(ein, 'dienst');
        if (!ein.endeGeschrieben) schreibeEnde(ein, 'dienst');
      }));
      await benachrichtiger.warteAufAlle();
    },
  };
}
