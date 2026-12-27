import { legeAuszug } from './auszug.ts';
import { bereinigeGeheimnisse } from './bereinige.ts';
import { befehl, liesSicher, sammler, schreibeAtomar } from './prozess.ts';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, renameSync, rmSync, statfsSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_BEREICH, basisZweig, pruefungMin, ticketMuster, type Einstellungen, type RolleKonfig } from './config.ts';
import { huelle, nodeCache, scopeArgs } from './lauf.ts';
import { aktuellerHash, ALS_A, alsA, bereich, codeVon, entferneExport, helfer, klonA, nodeVon, scopeWegA, spiegele } from './als-benutzer.ts';
import * as klon from './klon.ts';
import { pruefeReviewJson, type ReviewBewertung, type ReviewDaten } from './pruefer.ts';
import type { Pruefliste } from './stoppzonen.ts';
import { HART, importiere, liesUebernahme, uebernommen } from './uebernahme.ts';
import { arbeitsbaum } from './hook.ts';
import { erwirbAtomareDateiSperre, istLockLebendig } from './update-bootstrap.ts';
import { instanzVon, liesStand, merkeUrl, offeneStopps, ohneUrl, starteTestDb, stoppeTestDb, testDbTickets } from './testdb.ts';
import { TEXTE } from './texte.ts';
import { ZustandFehler } from './zustand.ts';

const git = (cwd: string, ...args: string[]) => befehl('git', args, cwd);

// Nur als_benutzer: geänderte Dateien des Tickets (klon.ts geaendert). holen: erst den Spiegel aus dem (eben geholten) Dienst-Repo nachziehen,
// dann holt A daraus.
export async function geaendertA(e: Einstellungen, ticket: string, basis: string, holen: boolean, weg = ALS_A): Promise<string[]> {
  if (holen) await aktualisiereSpiegel(e);
  return klon.geaendert(e, ticket, basis, holen, weg);
}

// Argumente für `git worktree add` eines fehlenden Worktrees (ohne als_benutzer): lokaler Zweig agent/<T>, sonst neu ab der Basis.
// "streng" bindet .git/config nur lesend in jede laufende Hülle. Ersetzt git die Datei (rename), ist sie dort wieder beschreibbar, und eine
// Hülle, die gerade entsteht, scheitert. Darum schreibt der Dienst sie dann nicht: kein Upstream hier, kein `branch -D` in raeumeAb.
export async function worktreeStart(e: Einstellungen, ticket: string, worktree: string, da: (ref: string) => Promise<boolean>): Promise<string[]> {
  const zweig = `agent/${ticket}`;
  return await da(`refs/heads/${zweig}`) ? [worktree, zweig] : [...(e.isolation === 'streng' ? ['--no-track'] : []), '-b', zweig, worktree, `origin/${basisZweig(e)}`];
}
// Zweig und Startzweig für einen neuen Klon (als_benutzer, klon.ts anlegen): der zuletzt übernommene Zweig laut uebernahme.json (agent/<T> oder
// ein Folgezweig agent/<T>-<n>); ohne Eintrag (offener PR aus der Zeit vor der Übergabe) der neueste veröffentlichte, Folgezweige entstehen
// fortlaufend, also die höchste Nummer. Ist er veröffentlicht (Dienst-Repo, holePrZweige lief eben, also auch im Spiegel), geht es von dort
// weiter, sonst neu ab der Basis.
export async function klonStart(e: Einstellungen, ticket: string): Promise<[zweig: string, start: string]> {
  const muster = klon.zweigMuster(ticket);
  const nr = (z: string) => Number(/-(\d+)$/.exec(z.slice(`agent/${ticket}`.length))?.[1] ?? 0);
  const veroeffentlicht = (await git(e.repo, 'for-each-ref', '--format=%(refname:lstrip=3)', `refs/remotes/origin/agent/${ticket}`, `refs/remotes/origin/agent/${ticket}-*`))
    .split('\n').filter((z) => muster.test(z)).sort((x, y) => nr(y) - nr(x));
  const zweig = liesUebernahme(pfade(e, ticket).zustand).filter((x) => x.stand !== 'vorbereitet' && muster.test(x.zweig)).at(-1)?.zweig ?? veroeffentlicht[0];
  return zweig && veroeffentlicht.includes(zweig) ? [zweig, zweig] : [`agent/${ticket}`, basisZweig(e)];
}

// Vor dem Spiegeln (nur als_benutzer): die Zweige agent/<T> und agent/<T>-<n> des Tickets gezielt von origin ins Dienst-Repo holen (auch
// Zweige, die nicht der Dienst gepusht hat, etwa aus der Zeit vor der Übergabe), auf origin gelöschte als Remote-Zweig entfernen.
export async function holePrZweige(e: Einstellungen, ticket: string) {
  const muster = new RegExp(`^refs/heads/(agent/${ticket}(?:-\\d+)?)$`);
  const da = (await git(e.repo, 'ls-remote', 'origin', `refs/heads/agent/${ticket}`, `refs/heads/agent/${ticket}-*`)).split('\n')
    .map((z) => muster.exec(z.split('\t')[1] ?? '')?.[1]).filter((x): x is string => !!x);
  if (da.length) await git(e.repo, '-c', 'core.hooksPath=/dev/null', 'fetch', '-q', '--no-tags', 'origin', ...da.map((z) => `+refs/heads/${z}:refs/remotes/origin/${z}`));
  const lokal = (await git(e.repo, 'for-each-ref', '--format=%(refname)', `refs/remotes/origin/agent/${ticket}`, `refs/remotes/origin/agent/${ticket}-*`)).split('\n').filter(Boolean);
  for (const r of lokal) if (!da.includes(r.slice('refs/remotes/origin/'.length))) await git(e.repo, 'update-ref', '-d', r);
}

// Spiegel für A (bereich().spiegel: bare, Dienst-eigen, für A nur lesbar; A hat keinen GitHub-Zugang): der Basis-Zweig und die vom Dienst
// veröffentlichten agent/-Zweige (refs/remotes/origin/agent/* im Dienst-Repo entstehen durch seine Pushes), damit Nacharbeit auch ohne A's
// lokalen Zweig geht. Gefüllt nur aus dem eigenen Repo, ohne Remote-URL und Zugangsdaten in seiner config, ohne Hooks. --shared=0644: Dateien
// für A lesbar, unabhängig von der umask des Dienstes. Vor jedem git-Zugriff: Vertrauensprüfung (pruefeSpiegel). Nur bei als_benutzer.
// ponytail: zwei gleichzeitige Aufrufe können am Ref-Lock scheitern; der Aufrufer versucht es im nächsten Takt erneut.
export async function aktualisiereSpiegel(e: Einstellungen) {
  const s = bereich(e).spiegel;
  const basis = basisZweig(e);
  await pruefeSpiegel(s);
  if (!existsSync(join(s, 'HEAD'))) {
    if (!existsSync(s)) { mkdirSync(s, { mode: 0o755 }); chmodSync(s, 0o755); }
    await pruefeSpiegel(s);
    await git(s, 'init', '-q', '--bare', '--shared=0644', '-b', basis);
  }
  await git(s, '-c', 'core.hooksPath=/dev/null', 'fetch', '-q', '--no-tags', '--no-write-fetch-head', '--prune', e.repo,
    `+refs/remotes/origin/${basis}:refs/heads/${basis}`, '+refs/remotes/origin/agent/*:refs/heads/agent/*');
}

// Vertrauensgrenze des Spiegels (git des Dienstes liest dessen config): der Spiegel, seine config und hooks gehören dem Dienst, alle Vorfahren
// bis / dem Dienst oder root; nirgends ein Symlink, Schreibrecht für Gruppe oder andere (Vorfahren mit Sticky-Bit wie /tmp erlaubt: dort kann
// niemand einen fremden Eintrag tauschen) oder eine ACL (ls -ld zeigt „+“; wie sicher_besessen in setup-benutzer.sh). Fehlt der Spiegel, nur
// die Vorfahren. Wirft mit Grund.
export async function pruefeSpiegel(s: string, sprache: 'de' | 'en' = 'de') {
  const ich = process.getuid?.();
  const pruefe = async (p: string, eigen: boolean) => {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) return false;
    const en = sprache === 'en';
    const grund = st.isSymbolicLink() ? (en ? 'symlink' : 'Symlink') : st.uid !== ich && (eigen || st.uid !== 0) ? `${en ? 'owner' : 'Besitzer'} ${st.uid}`
      : (st.mode & 0o022) && !(st.isDirectory() && !eigen && st.mode & 0o1000) ? `${en ? 'mode' : 'Modus'} ${(st.mode & 0o7777).toString(8)}`
      : (await befehl('ls', ['-ld', '--', p], '/')).charAt(10) === '+' ? 'ACL' : '';
    if (grund) throw new Error(sprache === 'en' ? `mirror ${s} not trustworthy: ${p} (${grund})` : `Spiegel ${s} nicht vertrauenswürdig: ${p} (${grund})`);
    return true;
  };
  for (let p = dirname(s); ; p = dirname(p)) { await pruefe(p, false); if (p === '/') break; }
  if (await pruefe(s, true)) for (const f of ['config', 'hooks']) await pruefe(join(s, f), true);
}

// Zugriff des Dienstes auf Ablage und Worktree einer Session: ohne als_benutzer direkt wie bisher (liesSicher: kein Symlink, keine FIFO),
// bei als_benutzer nur über den Helfer als A. da = Eintrag ohne Symlink-Auflösung (lstat), mtime in ms.
export type AblageEintrag = { name: string; typ: 'datei' | 'ordner' | 'link' | 'anderes'; mtime: number };
export type AblageZugriff = {
  lies(f: string, max: number): Promise<string>;
  liste(d: string): Promise<AblageEintrag[]>;
  da(f: string): Promise<AblageEintrag | undefined>;
  loesche(f: string): Promise<void>;
  benenne(von: string, nach: string): Promise<void>;
};
export function ablageZugriff(e: Einstellungen, weg = ALS_A): AblageZugriff {
  if (e.als_benutzer) {
    const liste = async (d: string) => (await helfer<{ eintraege: AblageEintrag[] }>(e, 'liste', [d], undefined, weg)).eintraege;
    return {
      lies: async (f, max) => Buffer.from((await helfer<{ inhalt: string }>(e, 'lies', [f, String(max)], undefined, weg)).inhalt, 'base64').toString('utf8'),
      liste,
      da: async (f) => (await liste(dirname(f))).find((x) => x.name === basename(f)),
      loesche: async (f) => { await helfer(e, 'loesche', [f], undefined, weg); },
      benenne: async (von, nach) => { await helfer(e, 'verschiebe', [von, nach], undefined, weg); },
    };
  }
  const eintrag = (d: string, name: string): AblageEintrag | undefined => {
    const st = lstatSync(join(d, name), { throwIfNoEntry: false });
    return st && { name, typ: st.isFile() ? 'datei' : st.isDirectory() ? 'ordner' : st.isSymbolicLink() ? 'link' : 'anderes', mtime: st.mtimeMs };
  };
  return {
    lies: async (f, max) => liesSicher(f, max).toString('utf8'),
    liste: async (d) => (existsSync(d) ? readdirSync(d).flatMap((n) => eintrag(d, n) ?? []) : []),
    da: async (f) => eintrag(dirname(f), basename(f)),
    // Nur Dateien wie bisher (ein Ordner dieses Namens wirft weiter); force schluckt nur ENOENT (Datei schon weg).
    loesche: async (f) => rmSync(f, { force: true }),
    benenne: async (von, nach) => renameSync(von, nach),
  };
}

// zustand: Dienst-Zustand je Ticket (Plan, Zähler „laeufe“, verarbeitete Ergebnisse, Hook-Konfiguration, Marker, Auftrag).
// Liegt unter <worktrees>/.dirigent, das die Hülle verdeckt; die Session schreibt nur in Worktree und Ablage.
// Bei als_benutzer liegen Worktree und Ablage in A's Bereich (agent/worktrees); der Zustand bleibt beim Dienst.
export function pfade(e: Einstellungen, ticket: string) {
  if (!ticketMuster(e.tracker.projekt).test(ticket)) throw new Error(`ungültige Ticket-ID: ${ticket}`);
  const zustand = join(e.worktrees, '.dirigent', ticket);
  const wt = e.als_benutzer ? agentWorktrees(e) : e.worktrees;
  return { zustand, worktree: join(wt, ticket), ablage: join(wt, `${ticket}.ablage`) };
}
export const agentWorktrees = (e: Einstellungen) => join(bereich(e).agent, 'worktrees');
// export/<T>/: Kopie der Zustandsdateien, die die Session als A lesen muss (A sieht den Dienst-Zustand nicht).
export function exportVon(e: Einstellungen, ticket: string) {
  pfade(e, ticket); // prüft die Ticket-ID
  return join(bereich(e).export, ticket);
}
// Auszug des geprüften Commits für das Code-Review, nur solange es läuft: neben export/<T>/ (dort räumt spiegleZustand Unbekanntes weg),
// ohne als_benutzer neben dem Dienst-Zustand.
export const auszugVon = (e: Einstellungen, ticket: string) => `${e.als_benutzer ? exportVon(e, ticket) : pfade(e, ticket).zustand}.auszug`;
const EXPORT = /^(?:settings\.json|ticket\.kontext|pruefer\.json|review-daten\.json|ci-fehler\.log|pruefung-fehler\.log|[\w-][\w.-]*\.gesendet)$/;
// Nach jedem Schreiben in den Zustand: alle Export-Dateien des Tickets spiegeln, im Zustand fehlende im Export entfernen.
// ponytail: spiegelt jedes Mal den ganzen (kleinen) Satz; reicht, solange je Ticket nur wenige KB an Plänen liegen.
export function spiegleZustand(e: Einstellungen, ticket: string) {
  if (!e.als_benutzer) return;
  const { zustand } = pfade(e, ticket);
  const ex = exportVon(e, ticket);
  const da = existsSync(zustand) ? readdirSync(zustand).filter((n) => EXPORT.test(n) && lstatSync(join(zustand, n)).isFile()) : [];
  for (const n of da) spiegele(e, ticket, n, readFileSync(join(zustand, n)));
  for (const n of existsSync(ex) ? readdirSync(ex) : []) if (!da.includes(n)) rmSync(join(ex, n), { force: true });
}

// Anlagezustand des eigenen Klons (nur als_benutzer): Datei klon im Dienst-Zustand, für die Session unsichtbar. „anlage“ steht vor dem ersten
// Schritt der Anlage (mit Zahl: zweiter und dritter Versuch in Folge), „fertig“ erst nach dem gelungenen Klonen. Anderer Inhalt: Fehler.
const klonDatei = (e: Einstellungen, ticket: string) => join(pfade(e, ticket).zustand, 'klon');
function liesKlon(e: Einstellungen, ticket: string): string | undefined {
  const f = klonDatei(e, ticket);
  if (!existsSync(f)) return undefined;
  const wort = readFileSync(f, 'utf8');
  if (!/^(?:anlage(?: [23])?|fertig)$/.test(wort)) throw new ZustandFehler(`${f}: unbekannter Inhalt ${JSON.stringify(wort.slice(0, 40))}`);
  return wort;
}
// keiner: kein Ordner (auch „fertig“, wenn ihn jemand von außen entfernt hat). anlage: Anlage begonnen, nicht beendet; darin liegt keine Arbeit.
// altbau: Ordner ohne Anlagezustand (Worktree eines früheren dirigent-Stands oder fremd) oder kein Ordner an dieser Stelle: nichts anfassen.
export type KlonStand = 'keiner' | 'anlage' | 'fertig' | 'altbau';
export async function klonStand(e: Einstellungen, ticket: string, weg = ALS_A): Promise<KlonStand> {
  const { worktree } = pfade(e, ticket);
  if (!e.als_benutzer) return existsSync(worktree) ? 'fertig' : 'keiner';
  const wort = liesKlon(e, ticket);
  if (wort?.startsWith('anlage')) return 'anlage';
  const ordner = await ablageZugriff(e, weg).da(worktree);
  if (!ordner) return 'keiner';
  return wort && ordner.typ === 'ordner' ? 'fertig' : 'altbau';
}
export const gibtEs = async (e: Einstellungen, ticket: string, weg = ALS_A) => (await klonStand(e, ticket, weg)) === 'fertig';
const marker = (e: Einstellungen, ticket: string) => join(pfade(e, ticket).zustand, 'aufgebaut');
// Aufbau und Test-DB-Schema (Befehle aus dem veränderbaren Worktree): bei isolation = "streng" in derselben Hülle wie die Session,
// bei "docker-sperre" wie bisher außerhalb (keine Sicherheitsgrenze, docs/referenz.de.md „Test-Datenbank“). Die Test-DB selbst startet testdb.ts.
// Mit NODE_COMPILE_CACHE im Dienst davor `env` mit dem Ort in der Ablage (nodeCache); nicht über befehl(…zusatz): das änderte die Fehlertexte.
const shell = (e: Einstellungen, ticket: string, cmd: string): [string, string[]] => {
  const cache = Object.entries(nodeCache(pfade(e, ticket).ablage)).map(([k, v]) => `${k}=${v}`);
  const [b, a]: [string, string[]] = cache.length ? ['env', [...cache, 'sh', '-c', cmd]] : ['sh', ['-c', cmd]];
  return e.isolation === 'streng' ? huelle(e, ticket, b, a) : [b, a];
};
// Wie befehl(…shell…) mit Namen. Bei als_benutzer als A in der Hülle und in einem eigenen Scope von A: Rückgabe die ganze Ausgabe
// (stdout und stderr, höchstens 16 MB), nur Fehlertexte gekürzt; Abbruch (Frist) über systemctl --user stop des Scopes, weil der Dienst
// A's Prozesse nicht beenden darf. geheim: zusätzliche Umgebung (TEST_DATABASE_URL), als A nur über stdin (agent-start.ts), nie in argv.
export async function inHuelle(e: Einstellungen, ticket: string, cmd: string, timeout: number, name: string, geheim?: Record<string, string>, weg = ALS_A): Promise<string> {
  const { worktree } = pfade(e, ticket);
  if (!e.als_benutzer) return befehl(...shell(e, ticket, cmd), worktree, timeout, name, geheim);
  const hash = aktuellerHash(e);
  const scope = `dirigent-${ticket}-${name.replace(/\W/g, '').toLowerCase()}-${Date.now()}-${hash}`;
  const [b, a] = huelle(e, ticket, 'sh', ['-c', `exec 2>&1\n${cmd}`], hash);
  try {
    return (await weg.lauf(alsA(e, 'systemd-run', scopeArgs(scope, b, a), { cwd: worktree, hash, geheim }), undefined, timeout)).toString('utf8');
  } catch (err) {
    await weg.stoppe(e, scope).catch(() => {});
    // Mit geheim: URLs aus der GANZEN Ausgabe entfernen, erst dann kürzen. Die stderr von laufAlsA (in der Meldung, dort schon gekürzt)
    // stammt nur von sudo, systemd-run und agent-start: der Befehl selbst schreibt wegen `exec 2>&1` alles nach stdout (aus).
    const roh = (err as { aus?: string }).aus;
    const aus = (geheim && roh ? ohneUrl(roh) : roh)?.trim().slice(-500);
    throw new Error(aus ? `${name} gescheitert: ${aus}` : geheim ? ohneUrl((err as Error).message) : (err as Error).message);
  }
}
// Prüfung des Projekts vor der Übernahme (WORKFLOW.md pruefung, nur als_benutzer; Aufrufer: dirigent.ts pruefe): der Befehl des Betreibers im
// Klon, als A in der Hülle der Session und einem eigenen Scope. Er ruft in aller Regel Skripte auf, die die Session geändert hat: Exit 0 ist
// ein Qualitätsnachweis, kein Schutz vor der Session. --unshare-pid mit --die-with-parent wie klonHuelle: mit dem Befehl enden auch seine
// Hintergrundprozesse, sonst hielten sie Ausgabe und Scope offen.
// Anders als inHuelle: Rückgabe statt Fehler mit dem Ende der Ausgabe, darin die Test-DB-Adresse ersetzt. code: Exit, 'frist' oder 'signal'
// (der Aufruf selbst wurde von außen beendet, etwa beim Stoppen des Dienstes; das sagt nichts über das Projekt). PruefungFehler (Halt) nur,
// wenn der Befehl gar nicht anlief oder sein Scope nach einem Abbruch nicht sicher weg ist.
export class PruefungFehler extends Error {}
const AUSGABE_MAX = 65_536, AUSGABE_ZEILEN = 200;
export async function fuehrePruefungAus(e: Einstellungen, ticket: string, url?: string, weg = ALS_A): Promise<{ code: number | 'frist' | 'signal'; ausgabe: string }> {
  const T = TEXTE[e.sprache];
  const hash = aktuellerHash(e);
  const scope = `dirigent-${ticket}-pruefung-${Date.now()}-${hash}`;
  // Die Leerzeile meldet, dass die Shell in der Hülle läuft: ein Fehler davor stammt von sudo, systemd-run oder bwrap, nicht vom Projekt.
  const [b, a] = huelle(e, ticket, 'sh', ['-c', `exec 2>&1\necho\n${e.pruefung}`], hash);
  const geheim = url ? { TEST_DATABASE_URL: url, DIRIGENT_TICKET: ticket, DIRIGENT_INSTANZ: liesStand(e, ticket)?.instanz ?? instanzVon(e) } : undefined;
  const ende = sammler(AUSGABE_MAX);
  let n = 0;
  let code: number | 'frist' | 'signal' = 0;
  try {
    await weg.lauf(alsA(e, 'systemd-run', scopeArgs(scope, b, ['--unshare-pid', '--die-with-parent', ...a]), { cwd: pfade(e, ticket).worktree, hash, geheim }),
      undefined, pruefungMin(e) * 60_000, (t) => { n += t.length; ende.add(t); });
  } catch (err) {
    const f = err as Error & { code?: unknown; frist?: boolean };
    if (typeof f.code !== 'number') {
      await weg.stoppe(e, scope).catch(() => {});
      if (!(await scopeWegA(e, scope, weg))) throw new PruefungFehler(T.pruefungScope(scope));
    }
    if (f.frist) code = 'frist';
    else if (f.code === null) code = 'signal';
    else if (typeof f.code === 'number' && n) code = f.code;
    else throw new PruefungFehler(T.pruefungStart(f.message));
  }
  // Erst ersetzen, dann kürzen. Der Sammler verwirft ein angeschnittenes Wort ganz; ist vorn etwas weggefallen, geht der Rest der Zeile mit.
  let text = bereinigeGeheimnisse(ende.text, { bekannt: url ? adressTeile(url) : [] });
  if (n > AUSGABE_MAX) text = text.slice(text.indexOf('\n') + 1);
  return { code, ausgabe: text.trim().split('\n').slice(-AUSGABE_ZEILEN).join('\n') };
}
// Adresse und Passwort (auch dekodiert) einer Test-DB, jedes Passwort unabhängig von der Länge: ein gewöhnliches Wort als Passwort macht die
// Ausgabe schwer lesbar, darum nennt das Beispiel in docs/referenz.de.md ein eigenes.
function adressTeile(url: string): string[] {
  let p = '';
  try { p = new URL(url).password; } catch {}
  let klar = p;
  try { klar = decodeURIComponent(p); } catch {}
  return [url, ...[p, klar].filter(Boolean)];
}
// Code-Review eines PR-Stands (dirigent.ts geprueft), ein Weg für beide Betriebsarten: Der Prüfer bekommt den Inhalt genau dieses Commits aus dem
// Dienst-Repo, nichts aus dem Ordner der Session: Dateiliste und Diff als review-daten.json, die Dateien als Auszug (auszug.ts), der auch sein
// Arbeitsordner ist; er ruft selbst kein git auf. Urteil nur über stdout (review --json). Die Antwort muss genau diesen Kopf und diese Basis
// nennen, sonst wirft es (Ausfall beim Aufrufer).
// Mit als_benutzer als A in einem eigenen kurzen Scope von A, ohne unsere Hülle davor (die Hülle des Anbieters baut pruefer.ts als A selbst, mit
// A's HOME); sonst als Kindprozess des Dienstes. Anbieter-Schlüssel nur über geheim bzw. die Umgebung. DIRIGENT_CODEX/AGY/CLAUDE und
// DIRIGENT_OHNE_SYSTEMD des Dienstes gelten in beiden Fällen.
// Grenze mit als_benutzer (bewusst, nicht v0.3): Das Review läuft als derselbe Benutzer wie die Session. A kann seine eigenen Prüfer-Werkzeuge und
// Logins (~/.local/bin, ~/.codex, ~/.gemini, ~/.claude) verändern und so ein Freigabe-Urteil erfinden. Der Head-SHA-Abgleich bestätigt nur die
// Aktualität. Vier-Augen-Schutz bräuchte einen zweiten Prüfer-Benutzer.
// g: Kopf, Merge-Basis und geänderte Pfade; listen: getroffene Prüflisten, ihre Dateien stehen in Liste und Diff zuerst (Vorrang in pruefer.ts kuerzeDiff).
export async function codeReview(e: Einstellungen, ticket: string, pruefer: RolleKonfig, g: { sha: string; basis: string; pfade: string[]; listen?: Pruefliste[] }, weg = ALS_A): Promise<ReviewBewertung> {
  const { zustand } = pfade(e, ticket);
  const auszug = auszugVon(e, ticket);
  const datei = join(zustand, REVIEW_DATEN);
  const zuerst = new Set((g.listen ?? []).flatMap((l) => l.pfade));
  const rest = g.pfade.filter((p) => !zuerst.has(p));
  // Ohne externe Diff-Programme und textconv: der Prüfer soll die Änderung sehen, nicht deren Ausgabe. Pfade wörtlich, nie als Muster.
  const diff = (nur: Iterable<string>) => befehl('git', ['--literal-pathspecs', 'diff', '--no-color', '--no-ext-diff', '--no-textconv', '--no-renames', g.basis, g.sha, '--', ...nur], e.repo, 60_000, undefined, HART);
  let aus: string;
  try {
    const daten: ReviewDaten = {
      head: g.sha, basis: g.basis, dateien: [...zuerst, ...rest],
      diff: zuerst.size ? await diff(zuerst) + (rest.length ? await diff(rest) : '') : await diff([]),
      vorn: zuerst.size,
      ausgelassen: await legeAuszug(e.repo, g.sha, auszug, TEXTE[e.sprache]),
      ...(g.listen ? { listen: g.listen.map(({ bereich, text }) => ({ bereich, text })) } : {}),
      // Als A verdeckt das leere HOME der Hülle die Ticket-Ordner schon, und den Dienst-Zustand kann A nicht lesen.
      ...(e.als_benutzer ? {} : { worktrees: e.worktrees }),
    };
    mkdirSync(zustand, { recursive: true });
    try {
      schreibeAtomar(datei, JSON.stringify(daten));
      spiegleZustand(e, ticket);
      const env = { DIRIGENT_CODE_PRUEFER: JSON.stringify(pruefer), DIRIGENT_EIGENER_KLON: '1', DIRIGENT_REVIEW_DATEN: e.als_benutzer ? join(exportVon(e, ticket), REVIEW_DATEN) : datei };
      const k = pruefer.api_key_env;
      const geheim = k && process.env[k] ? { [k]: process.env[k]! } : undefined;
      aus = e.als_benutzer ? await reviewAlsA(e, ticket, auszug, env, geheim, weg)
        : await befehl(process.execPath, [fileURLToPath(new URL('./pruefer.ts', import.meta.url)), 'review', '--json'], auszug, REVIEW_FRIST, undefined, { ...env, ...geheim });
    } finally {
      rmSync(datei, { force: true });
      spiegleZustand(e, ticket);
    }
  } finally { rmSync(auszug, { recursive: true, force: true }); } // auch wenn schon Vorbereitung oder Spiegeln scheitern
  const bew = pruefeReviewJson(aus.trim().split('\n').at(-1) ?? '', pruefer);
  if (!bew) throw new Error('Code-Review: Antwort kein gültiges Review-JSON');
  if (bew.basisSha !== g.basis) throw new Error(`Code-Review: Basis ${bew.basisSha} statt der festgelegten ${g.basis}`);
  if (bew.headSha !== g.sha) throw new Error(`Code-Review: Kopf ${bew.headSha} statt ${g.sha}`);
  return bew;
}
// ponytail: feste Frist 20 min (ein Review-Versuch, höchstens 15 min nach reviewFristS, plus Start); eine Einstellung erst, wenn ein Prüfer länger braucht.
const REVIEW_FRIST = 20 * 60_000;
async function reviewAlsA(e: Einstellungen, ticket: string, auszug: string, basisEnv: Record<string, string>, geheim: Record<string, string> | undefined, weg: typeof ALS_A) {
  const hash = aktuellerHash(e);
  const scope = `dirigent-${ticket}-review-${Date.now()}-${hash}`; // am Namen hängen stoppe-scopes und der Schutz der Code-Ablage (raeumeCodeAuf)
  const env: Record<string, string> = { ...basisEnv, DIRIGENT_PRUEFER_HEIM: bereich(e).agent };
  for (const k of ['DIRIGENT_CODEX', 'DIRIGENT_AGY', 'DIRIGENT_CLAUDE', 'DIRIGENT_OHNE_SYSTEMD']) if (process.env[k]) env[k] = process.env[k]!;
  const aufruf = alsA(e, 'systemd-run', scopeArgs(scope, nodeVon(e), [join(codeVon(e, hash), 'src', 'pruefer.ts'), 'review', '--json']), { env, geheim, cwd: auszug, hash });
  try { return (await weg.lauf(aufruf, 1024 * 1024, REVIEW_FRIST)).toString('utf8'); } catch (err) {
    await weg.stoppe(e, scope).catch(() => {});
    throw err;
  }
}
const REVIEW_DATEN = 'review-daten.json';
// Der Worktree gehört der Session: Lockfile nur als reguläre Datei (kein Symlink, kein FIFO), höchstens LOCK_MAX Bytes; sonst Fehler, kein Aufbau.
const LOCK_MAX = 64_000_000;
// Stufe 2: alle Lockdateien zählen. Nur pnpm-lock.yaml (oder keine) ergibt dieselbe Prüfsumme wie zuvor: bestehende Marker bauen nicht neu auf.
const LOCKS = ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock'];
const lockStandAus = ([pnpm, ...rest]: string[]) => [pnpm, ...rest.flatMap((h, i) => (h === '-' ? [] : [`${LOCKS[i + 1]}:${h}`]))].join(' ');
export const lockStand = (wt: string) => lockStandAus(LOCKS.map((n) => { const f = join(wt, n); return existsSync(f) ? createHash('sha256').update(liesSicher(f, LOCK_MAX)).digest('hex') : '-'; }));
const lockStandA = async (e: Einstellungen, wt: string, weg = ALS_A) => lockStandAus(await Promise.all(LOCKS.map(async (n) => (await helfer<{ hash: string }>(e, 'hash', [join(wt, n), String(LOCK_MAX)], undefined, weg)).hash)));

// Vor Aufbau und Test-DB-Schema eines Bau-Laufs: einen Zweig, der nur hinter origin/<basis> liegt, per Fast-Forward vorziehen. Sonst laufen
// Aufbau und Schema auf dem Stand der (womöglich alten) Planung, die Session merged danach main herein und testet anderen Code als die DB kennt.
// Nur bei sauberem Arbeitsbaum (kein offener Merge, keine Änderung, nichts Ungetracktes), ohne Autostash, ohne ignorierte Dateien zu
// überschreiben, ohne Hooks (siehe worktree add). Eigene, divergierte Commits oder jeder Fehler: nichts tun, die Session merged selbst.
// ponytail: still; ein gescheitertes Vorziehen ändert nichts gegenüber vorher. Bei als_benutzer dasselbe in der Hülle (klon.ts ziehVor).
async function ziehVor(e: Einstellungen, wt: string) {
  try {
    if (arbeitsbaum(wt).length) return;
    await git(wt, '-c', 'core.hooksPath=/dev/null', 'merge', '--ff-only', '--no-autostash', '--no-overwrite-ignore', '-q', `origin/${basisZweig(e)}`);
  } catch {}
}

// Der Aufbau-Befehl selbst ist gescheitert (nicht fetch, Klon oder Worktree), der dritte Klon in Folge auch, oder ein Ordner alter Bauart liegt
// im Weg: ein neuer Versuch im nächsten Takt hilft nicht.
export class AufbauFehler extends Error {}

// Eigener Klon des Tickets (nur als_benutzer), aus dem eben nachgezogenen Spiegel. Eine abgebrochene Anlage wird verworfen und neu begonnen.
async function legeKlonAn(e: Einstellungen, ticket: string, weg = ALS_A) {
  const { worktree, zustand } = pfade(e, ticket);
  const stand = await klonStand(e, ticket, weg);
  if (stand === 'fertig') return false;
  if (stand === 'altbau') throw new AufbauFehler(TEXTE[e.sprache].altbau);
  const wort = liesKlon(e, ticket);
  if (wort === 'fertig') console.log(`[${ticket}] Ticket-Ordner fehlt (von außen entfernt), wird neu angelegt`);
  // Versuch 1 bis 3 in Folge; nach dem Halt beginnt „Ready“ wieder bei 1.
  const nr = wort?.startsWith('anlage') ? (Number(wort.slice(7) || 1) % 3) + 1 : 1;
  const [zweig, start] = await klonStart(e, ticket);
  mkdirSync(zustand, { recursive: true });
  schreibeAtomar(klonDatei(e, ticket), nr === 1 ? 'anlage' : `anlage ${nr}`);
  rmSync(marker(e, ticket), { force: true }); // neuer Ordner: noch nichts aufgebaut
  try {
    await helfer(e, 'loesche', [worktree], undefined, weg);
    await helfer(e, 'mkdir', [worktree], undefined, weg);
    await klon.anlegen(e, ticket, zweig, start, weg);
  } catch (err) { throw nr === 3 ? new AufbauFehler((err as Error).message) : err; }
  schreibeAtomar(klonDatei(e, ticket), 'fertig');
  return true;
}

// Aufbau erst vor dem Bauen, damit ein wartender Plan keine node_modules belegt. Der Marker merkt sich die Prüfsumme
// der Lockdateien (Zeile 2, lockStand); hat ein `git merge origin/main` der Session den Lockfile seitdem geändert, läuft der
// Aufbau vor dem nächsten Bau-Lauf erneut. Alte Marker ohne Prüfsumme bauen einmal neu auf.
// Die Test-DB (Einstellung testdb) läuft vor JEDEM Bau-Lauf, auch mit Marker: idempotent, setzt die DB zurück und
// zieht einen fehlenden Container nach. Die Session selbst darf kein docker; sie bekommt nur die URL.
export async function richteEin(e: Einstellungen, ticket: string, aufbau: boolean, weg = ALS_A): Promise<Record<string, string>> {
  const { worktree, ablage } = pfade(e, ticket);
  // Das Dienst-Repo holt der Dienst weiter selbst (Stoppzonen lesen origin/<basis>); bei als_benutzer zieht er daraus den Spiegel nach,
  // aus dem A den Klon des Tickets anlegt oder nachholt.
  await git(e.repo, 'fetch', '-q', 'origin', basisZweig(e));
  if (e.als_benutzer) {
    await holePrZweige(e, ticket);
    await aktualisiereSpiegel(e);
    await klonA(e, weg);
    // Bestehender Klon: origin/<basis> nachholen; vor einem Bau macht das ziehVor.
    if (!(await legeKlonAn(e, ticket, weg)) && !aufbau) await klon.hole(e, ticket, basisZweig(e), weg);
  } else if (!existsSync(worktree)) {
    const da = async (ref: string) => { try { await git(e.repo, 'rev-parse', '--verify', '-q', ref); return true; } catch { return false; } };
    // Hooks aus: core.hooksPath kann relativ in den Worktree zeigen (z. B. .husky), post-checkout liefe sonst außerhalb der Hülle.
    await git(e.repo, '-c', 'core.hooksPath=/dev/null', 'worktree', 'add', '-q', ...(await worktreeStart(e, ticket, worktree, da)));
  }
  if (e.als_benutzer) await helfer(e, 'mkdir', [ablage], undefined, weg);
  else mkdirSync(ablage, { recursive: true });
  mkdirSync(pfade(e, ticket).zustand, { recursive: true });
  if (!aufbau) return {};
  if (e.als_benutzer) await klon.ziehVor(e, ticket, basisZweig(e), weg);
  else await ziehVor(e, worktree);
  // Leeres aufbau (nur neue Konfigurationen ohne Lockdatei): kein Aufbau, keine Lock-Prüfsumme, kein Marker; ziehVor und Test-DB laufen weiter.
  if (!e.aufbau.trim()) console.log(`[${ticket}] kein aufbau konfiguriert`);
  else {
    const stand = e.als_benutzer ? await lockStandA(e, worktree, weg) : lockStand(worktree);
    const alt = existsSync(marker(e, ticket)) ? (readFileSync(marker(e, ticket), 'utf8').split('\n')[1] ?? '') : undefined;
    if (alt !== stand) {
      try { await inHuelle(e, ticket, e.aufbau, 20 * 60_000, 'Aufbau', undefined, weg); } catch (err) { throw new AufbauFehler((err as Error).message); }
      if (alt !== undefined) console.log(`[${ticket}] Abhängigkeiten neu installiert: Lockfile geändert`);
      writeFileSync(marker(e, ticket), `${new Date().toISOString()}\n${stand}\n`);
    }
  }
  if (!e.testdb) return {};
  // Zwei Stufen (docs/referenz.de.md „Test-Datenbank“): testdb startet der Dienst aus dem archivierten Basis-Stand (testdb.ts), testdb_schema lädt das
  // Schema des Tickets wie der Aufbau in der Hülle (als A) mit TEST_DATABASE_URL. Kein Wurf: ein DB-Fehler hält Tickets ohne DB-Tests nicht an,
  // die Session bekommt nur den Grund; nach einem Schemafehler nie die URL (sonst liefen Tests gegen eine leere DB scheinbar grün).
  // DIRIGENT_INSTANZ (Kennung, mit der die DB gestartet wurde; nur [0-9a-f]) geht wie DIRIGENT_TICKET an testdb_schema und an die Session:
  // die Gegenseite prüft damit Port und Identität.
  let fehler: string;
  let instanz = instanzVon(e);
  try {
    const url = await starteTestDb(e, ticket);
    instanz = liesStand(e, ticket)?.instanz ?? instanz;
    if (e.testdb_schema) await inHuelle(e, ticket, e.testdb_schema, 20 * 60_000, 'Test-DB-Schema', { TEST_DATABASE_URL: url, DIRIGENT_TICKET: ticket, DIRIGENT_INSTANZ: instanz }, weg);
    if (e.pruefung) merkeUrl(e, ticket, url); // für die Prüfung vor der Übernahme; ohne den Schlüssel kein Schreibzugriff
    return { TEST_DATABASE_URL: url, DIRIGENT_INSTANZ: instanz };
  } catch (err) { fehler = (err as Error).message; }
  fehler = ohneUrl(fehler).replace(/\s+/g, ' ').trim().slice(0, 300);
  console.error(`[${ticket}] ${fehler}`);
  return { DIRIGENT_TESTDB_FEHLER: fehler, DIRIGENT_INSTANZ: instanz };
}

// Fehler nur loggen: ein hängender Container darf Aufräumen und Entschlacken nicht blockieren. Der DB-Stand bleibt dann liegen und ist
// als „stopp-offen“ markiert (testdb.ts); wiederholeTestDbStopps versucht es in jedem Takt erneut.
async function testDbAb(e: Einstellungen, ticket: string) {
  try {
    await stoppeTestDb(e, ticket);
  } catch (err) { console.error(`[${ticket}] ${ohneUrl((err as Error).message)}`); }
}
// Je Takt (dirigent.ts testDbStopps, in jedem tick): gescheiterte Stopps wiederholen, sobald für das Ticket keine Session läuft, unabhängig vom Ticketstatus.
// Ohne offene Stopps (immer ohne testdb) wird laeuft nie gefragt: kein Scope-Abruf, nichts geändert.
export async function wiederholeTestDbStopps(e: Einstellungen, laeuft: (ticket: string) => boolean | Promise<boolean>) {
  for (const t of offeneStopps(e)) {
    try { if (await laeuft(t)) continue; } catch (err) { console.error(`[${t}] Test-DB ab: ${(err as Error).message}`); continue; }
    await testDbAb(e, t);
  }
}

// Node-Zwischenspeicher des Tickets (nodeCache) löschen, immer als erster Schritt: scheitert danach etwas, ist er trotzdem weg. Ein Fehler
// hier steht nur im Log. Nur wenn der Dienst umleitet (NODE_COMPILE_CACHE gesetzt), nie als A.
// Die Ablage muss ein echter Ordner sein, sonst träfe das Löschen über einen Link ein fremdes Ziel (ein Link an der Stelle von .node-cache
// selbst ist harmlos: rmSync entfernt nur ihn). Bei isolation = "streng" ist die Ablage ein Einhängepunkt der Hülle und nicht austauschbar;
// bei "docker-sperre" hat die Session dieselben Rechte wie der Dienst und könnte das Ziel selbst löschen, ein Wettlauf gewinnt ihr nichts.
// ponytail: ein angehaltenes Ticket behält den Ordner, bis es weiterläuft oder fertig ist.
function nodeCacheWeg(e: Einstellungen, ticket: string) {
  const { ablage } = pfade(e, ticket);
  const ort = nodeCache(ablage).NODE_COMPILE_CACHE;
  if (e.als_benutzer || !ort) return;
  try {
    const st = lstatSync(ablage, { throwIfNoEntry: false });
    if (!st) return;
    if (!st.isDirectory()) throw new Error('Ablage ist kein echter Ordner');
    rmSync(ort, { recursive: true, force: true });
  } catch (err) {
    console.error(`[${ticket}] Node-Zwischenspeicher nicht gelöscht: ${(err as Error).message}`);
  }
}

export async function entschlacke(e: Einstellungen, ticket: string, frei = freiGb(platzOrt(e)), weg = ALS_A) {
  nodeCacheWeg(e, ticket);
  await testDbAb(e, ticket);
  if (frei >= (e.min_frei_gb ?? Infinity) + 6) return;
  if (e.als_benutzer) await klon.entschlacke(e, ticket, weg);
  else await git(pfade(e, ticket).worktree, 'clean', '-fdXq');
  rmSync(marker(e, ticket), { force: true });
}

// Commits eines Zweigs, die auf keinem Remote-Zweig liegen (weder origin/main noch der gepushte Zweig): vor dem Löschen
// als Tag rettung/<ticket>-<YYYYMMDD-HHMM> sichern. Nicht „nicht in origin/main“: nach einem Squash-Merge träfe das jeden Zweig.
// Scheitert das Tag, wirft rette und der Zweig bleibt stehen.
// Nur ohne als_benutzer (mit: retteKlon). gesichert: Commits, die schon nachweislich veröffentlicht sind; ist der Kopf genau so einer, kein Tag.
export async function rette(e: Einstellungen, zweig: string, jetzt = new Date(), gesichert: string[] = []) {
  if (gesichert.length && gesichert.includes((await git(e.repo, 'rev-parse', '--verify', `${zweig}^{commit}`)).trim())) return null;
  if (!(await git(e.repo, 'rev-list', '-n', '1', zweig, '--not', '--remotes')).trim()) return null;
  const z = jetzt.toLocaleString('sv-SE', { timeZone: e.zeitzone }).replace(/\D/g, '');
  const tag = `rettung/${zweig.replace(/^agent\//, '')}-${z.slice(0, 8)}-${z.slice(8, 12)}`;
  await git(e.repo, 'tag', tag, zweig);
  console.log(`[${zweig}] ungepushte Commits gesichert: Tag ${tag}`);
  return tag;
}

// Nicht übernommene Arbeit im Klon des Tickets sichern (nur als_benutzer), bevor er gelöscht wird: offene Änderungen committen, dann jeden
// Zweig des Tickets mit Commits, die auf keinem Remote-Zweig liegen und deren Kopf der Dienst nicht nachweislich übernommen hat
// (uebernahme.json), als Bundle nach refs/dirigent/rettung/<zweig ohne agent/>-<sha> im Dienst-Repo. Der Name hängt am Inhalt: eine
// Wiederholung schreibt denselben Ref. Scheitert etwas, wirft es und der Ordner bleibt stehen.
async function retteKlon(e: Einstellungen, ticket: string, weg = ALS_A) {
  const { zustand } = pfade(e, ticket);
  const { zweig } = await klon.stand(e, ticket, weg);
  if (!klon.zweigMuster(ticket).test(zweig)) throw new Error(`kein Agent-Zweig für dieses Ticket: ${zweig}`);
  await klon.rettungscommit(e, ticket, weg);
  const gesichert = uebernommen(zustand);
  const offen = (await klon.zweige(e, ticket, weg)).filter((z) => z.offen && !gesichert.includes(z.sha));
  if (!offen.length) return;
  // Basis des Dienst-Repos auch im Klon bekannt machen, damit das Bundle klein bleibt; scheitert das, hilft das vollständige Bundle unten.
  const basis = (await git(e.repo, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${basisZweig(e)}^{commit}`)).trim();
  try { await aktualisiereSpiegel(e); await klon.hole(e, ticket, basisZweig(e), weg); } catch (err) { console.error(`[${ticket}] Rettung: ${(err as Error).message}`); }
  for (const z of offen) {
    const ref = `refs/dirigent/rettung/${z.zweig.replace(/^agent\//, '')}-${z.sha}`;
    const hole = (von: string) => importiere({
      zustand, git: (args, env) => befehl('git', args, e.repo, 5 * 60_000, undefined, env), bundle: (b) => klon.bundle(e, ticket, b, z.zweig, weg),
    }, von, z.sha, ref, `refs/heads/${z.zweig}`);
    await hole(basis).catch(() => hole(''));
    console.log(`[${z.zweig}] ungepushte Commits gesichert: ${ref}`);
  }
}

// Aufräumen mit als_benutzer. Vor dem Löschen steht „anlage“ im Anlagezustand: bricht es mittendrin ab, ist der Rest des Ordners wertlos
// (alles gerettet) und der nächste Versuch löscht nur noch. Der Zustand geht zuletzt, an ihm hängt die Wiederholung (eigeneTickets).
async function raeumeKlonAb(e: Einstellungen, ticket: string, weg = ALS_A) {
  const { worktree, ablage, zustand } = pfade(e, ticket);
  const stand = await klonStand(e, ticket, weg);
  if (stand === 'altbau') throw new Error(TEXTE[e.sprache].altbau);
  if (stand === 'keiner' && !liesKlon(e, ticket)) return await testDbAb(e, ticket);
  if (stand === 'fertig') await retteKlon(e, ticket, weg);
  await testDbAb(e, ticket);
  schreibeAtomar(klonDatei(e, ticket), 'anlage');
  await helfer(e, 'loesche', [worktree], undefined, weg);
  await helfer(e, 'loesche', [ablage], undefined, weg);
  await git(e.repo, 'update-ref', '-d', `refs/dirigent/eingang/${ticket}`).catch(() => {});
  entferneExport(e, ticket);
  rmSync(zustand, { recursive: true, force: true });
}

export async function raeumeAb(e: Einstellungen, ticket: string, laeuft: () => boolean | Promise<boolean>, weg = ALS_A) {
  const { worktree, ablage, zustand } = pfade(e, ticket);
  try {
    if (await laeuft()) throw new Error('Session läuft noch');
    rmSync(auszugVon(e, ticket), { recursive: true, force: true }); // Rest eines abgebrochenen Reviews, vor jedem Rücksprung
    if (e.als_benutzer) return await raeumeKlonAb(e, ticket, weg);
    nodeCacheWeg(e, ticket); // vor dem Rücksprung: auch eine Ablage ohne Worktree
    if (!existsSync(worktree)) return await testDbAb(e, ticket);
    const zweige = (await git(e.repo, 'branch', '--list', '--format=%(refname:short)', `agent/${ticket}*`))
      .split('\n').filter((b) => new RegExp(`^agent/${ticket}(-\\d+)?$`).test(b));
    const zweig = (await git(worktree, 'branch', '--show-current')).trim();
    if (!zweige.includes(zweig)) throw new Error(`kein Agent-Zweig für dieses Ticket: ${zweig}`);
    const status = () => git(worktree, 'status', '--porcelain', '--untracked-files=all', '--ignore-submodules=none');
    if (await status()) {
      if (await git(worktree, 'ls-files', '-u')) throw new Error('ungelöste Konflikte');
      await git(worktree, 'add', '-A');
      await git(worktree, 'commit', '--no-verify', '-m', `Rettung vor dem Aufräumen [${ticket}]`);
      if (await status()) throw new Error('Arbeitsbaum nach Rettungscommit nicht sauber');
    }
    // Auch alle Nachbesserungszweige sichern, bevor der erste Löschschritt läuft.
    for (const b of zweige) await rette(e, b);
    await testDbAb(e, ticket);
    await git(e.repo, 'worktree', 'remove', worktree);
    if (e.isolation === 'streng') {
      // Wie `branch -D`, ohne .git/config zu ersetzen (siehe worktreeStart); update-ref prüft selbst nicht, ob ein Zweig noch ausgecheckt ist.
      const belegt = (await git(e.repo, 'for-each-ref', '--format=%(worktreepath)', ...zweige.map((b) => `refs/heads/${b}`))).trim();
      if (belegt) throw new Error(`Zweig noch ausgecheckt: ${belegt.split('\n').filter(Boolean).join(', ')}`);
      for (const b of zweige) await git(e.repo, 'update-ref', '-d', `refs/heads/${b}`);
    } else await git(e.repo, 'branch', '-D', ...zweige);
    rmSync(zustand, { recursive: true, force: true });
    rmSync(ablage, { recursive: true, force: true });
  } catch (err) {
    console.error(`[${ticket}] Aufräumen abgebrochen: ${(err as Error).message}`);
  }
}

export function freiGb(pfad: string): number {
  const s = statfsSync(pfad);
  return (s.bavail * s.bsize) / 1e9;
}

// Plattenplatz: bei als_benutzer auf dem Agenten-Bereich (dort liegen Worktrees und Ablagen; agent/ selbst darf der Dienst nicht betreten).
export const platzOrt = (e: Einstellungen) => (e.als_benutzer ? e.agent_bereich ?? AGENT_BEREICH : e.worktrees);

// Tickets mit Worktree und Tickets, deren Test-DB noch nicht gestoppt ist (Wiederholung des Stopps auch ohne Worktree). Bei als_benutzer auch
// Tickets mit Anlagezustand, aber ohne Ordner (abgebrochene Anlage, abgebrochenes Aufräumen).
export async function eigeneTickets(e: Einstellungen, weg = ALS_A): Promise<string[]> {
  const muster = ticketMuster(e.tracker.projekt);
  let wt: string[];
  if (e.als_benutzer) {
    const { eintraege } = await helfer<{ eintraege: { name: string; typ: string }[] }>(e, 'liste', [agentWorktrees(e)], undefined, weg);
    const dienst = join(e.worktrees, '.dirigent');
    wt = [...eintraege.filter((d) => d.typ === 'ordner' && muster.test(d.name)).map((d) => d.name),
      ...(existsSync(dienst) ? readdirSync(dienst).filter((n) => muster.test(n) && existsSync(klonDatei(e, n))) : [])];
  } else if (!existsSync(e.worktrees)) wt = [];
  else wt = readdirSync(e.worktrees, { withFileTypes: true }).filter((d) => d.isDirectory() && muster.test(d.name)).map((d) => d.name);
  return [...new Set([...wt, ...testDbTickets(e)])];
}

export function liesZustandLock(worktrees: string): { pid: number; token: string | null; startTicks: string | null; instanz: string | null; lebt: boolean } | null {
  const pfad = join(worktrees, '.dirigent', 'dirigent.lock');
  if (!existsSync(pfad)) return null;
  try {
    const roh = readFileSync(pfad, 'utf8');
    const stand = istLockLebendig(roh);
    const d = JSON.parse(roh) as { token?: unknown; startTicks?: unknown; instanz?: unknown };
    return {
      pid: stand.pid ?? 0,
      token: typeof d?.token === 'string' ? d.token : null,
      startTicks: typeof d?.startTicks === 'string' ? d.startTicks : null,
      instanz: typeof d?.instanz === 'string' ? d.instanz : null,
      lebt: stand.lebt,
    };
  } catch {
    return null;
  }
}

// Einzelinstanz-Sperre am Zustandsverzeichnis: atomar über tmp + linkSync (nie leerer Lock), Übernahme über inhaltsgehashte reclaim-Kette + PID/startTicks-Prüfung.
export function sperreZustand(worktrees: string, instanz?: string): () => void {
  return erwirbAtomareDateiSperre({
    dir: join(worktrees, '.dirigent'),
    dateiName: 'dirigent.lock',
    aktivMeldung: (pid) => `dirigent läuft bereits für dieses worktrees-Verzeichnis${pid ? ` (PID ${pid})` : ''}`,
    startendMeldung: 'dirigent startet gerade bereits für dieses worktrees-Verzeichnis',
    instanz,
  });
}
