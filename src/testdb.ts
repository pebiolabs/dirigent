// Test-DB als Dienst (WORKFLOW.md testdb/testdb_ab, docs/referenz.de.md „Test-Datenbank“). Docker hat Host-Rechte, darum läuft der Start nie aus dem
// Worktree der Session: der Dienst löst origin/<basis_zweig> nach dem Fetch auf einen Commit auf, packt diesen Stand mit `git archive`
// frisch in einen eigenen Ordner und führt testdb dort als Dienst-Benutzer aus, ohne Hülle, mit fester Umgebung (UMGEBUNG unten).
// Der Stand (Commit, Kopie, Identität, Stoppbefehl) bleibt je Ticket bis zum erfolgreichen Stopp liegen, unabhängig vom Worktree.
// Ort: <worktrees>/.dirigent/testdb/<ticket>/ (0700). .dirigent verdecken beide Hüllen (docker-sperre: tmpfs, streng: worktrees als tmpfs);
// eingebunden wird nur der eigene Ticket-Zustand .dirigent/<ticket>, nie dieser Ordner; bei als_benutzer gehört er einem anderen Benutzer.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, existsSync, lstatSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { basisZweig, ticketMuster, type Einstellungen } from './config.ts';
import { befehl, ohneUrl, sammler, schreibeAtomar } from './prozess.ts';

type E = Pick<Einstellungen, 'repo' | 'worktrees' | 'basis_zweig' | 'tracker' | 'testdb' | 'testdb_ab'>;
export type TestDbStand = { commit: string; kopie: string; instanz: string; ab?: string; url?: string }; // url: nur mit pruefung (merkeUrl)

const FRIST = 120_000;
const STDOUT_MAX = 1024 * 1024;
const wurzel = (e: E) => join(e.worktrees, '.dirigent', 'testdb');
function ordner(e: E, ticket: string) {
  if (!ticketMuster(e.tracker.projekt).test(ticket)) throw new Error(`ungültige Ticket-ID: ${ticket}`);
  return join(wurzel(e), ticket);
}
const standDatei = (e: E, ticket: string) => join(ordner(e, ticket), 'stand.json');

// Stabile Kennung dieser Installation für Compose-Projekt und Container (zwei dirigent-Installationen desselben Repos kollidieren nicht).
// Es gibt kein vorhandenes stabiles Muster (die Instanz-ID in main.ts ist je Prozess zufällig); darum: Hash des worktrees-Pfads.
// ponytail: lexikalisch aufgelöst (resolve, kein realpath); wer worktrees verlegt, bekommt eine neue Kennung, laufende DBs stoppen mit der gespeicherten.
export const instanzVon = (e: Pick<Einstellungen, 'worktrees'>) => createHash('sha256').update(resolve(e.worktrees)).digest('hex').slice(0, 12);

// Echte Positivliste: nichts aus der Dienst-Umgebung außer PATH (Werkzeugpfade des Dienstes) und LANG; HOME des Dienst-Benutzers.
// Keine TEST_DB_*, COMPOSE_*, DOCKER_*, NODE_OPTIONS, Tokens oder Sitzungswerte.
export const umgebung = (ticket: string, instanz: string): Record<string, string> => ({
  PATH: process.env.PATH || '/usr/local/bin:/usr/bin:/bin', HOME: homedir(), LANG: process.env.LANG || 'C.UTF-8',
  DIRIGENT_TICKET: ticket, DIRIGENT_INSTANZ: instanz,
});

// URLs (mit Passwort) nie in Fehlertexte oder Logs: ohneUrl/sammler aus prozess.ts (dort auch für den Schemafehler-Weg).
export { ohneUrl } from './prozess.ts';

// Eigener Prozessaufruf statt befehl(): feste Umgebung, stdout getrennt (begrenzt) zurück. stderr nur im Fehlertext: erst begrenzt gesammelt
// (sammler verwirft angeschnittene Wörter, auch über Chunks), dann URLs entfernt, erst danach auf 500 Zeichen gekürzt.
function lauf(cmd: string, cwd: string, env: Record<string, string>, timeout: number, name: string): Promise<string> {
  const kind = spawn('/bin/sh', ['-c', cmd], { cwd, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let aus = '';
  const fehler = sammler();
  return new Promise((ok, nein) => {
    const abbrechen = (grund: string) => {
      if (kind.pid) try { process.kill(-kind.pid, 'SIGKILL'); } catch {}
      kind.stdout.destroy();
      kind.stderr.destroy();
      nein(new Error(`${name}: ${grund}`));
    };
    const frist = setTimeout(() => abbrechen(`Timeout nach ${timeout} ms`), timeout);
    kind.stdout.setEncoding('utf8').on('data', (t: string) => { if ((aus += t).length > STDOUT_MAX) abbrechen('Ausgabe zu groß'); });
    kind.stderr.setEncoding('utf8').on('data', (t: string) => fehler.add(t));
    kind.on('error', (err) => { clearTimeout(frist); nein(new Error(`${name}: ${err.message}`)); });
    kind.on('close', (code) => {
      clearTimeout(frist);
      if (code !== 0) nein(new Error(`${name} gescheitert (Exit ${code}): ${ohneUrl(fehler.text).slice(-500)}`));
      else ok(aus);
    });
  });
}

// Privater Ordner des Dienstes: echtes Verzeichnis des eigenen Benutzers (kein Symlink), Rechte 0700.
function privat(d: string) {
  mkdirSync(d, { recursive: true, mode: 0o700 });
  const st = lstatSync(d);
  if (!st.isDirectory() || st.uid !== process.getuid?.()) throw new Error(`Test-DB: ${d} ist kein eigenes Verzeichnis`);
  chmodSync(d, 0o700);
}

export function liesStand(e: E, ticket: string): TestDbStand | undefined {
  const f = standDatei(e, ticket);
  if (!existsSync(f)) return undefined;
  const s = JSON.parse(readFileSync(f, 'utf8')) as TestDbStand;
  if (!/^[0-9a-f]{40,64}$/.test(s?.commit ?? '') || typeof s.kopie !== 'string' || typeof s.instanz !== 'string') throw new Error(`Test-DB: ${f} ungültig`);
  return s;
}

// Nur mit pruefung: Adresse der laufenden DB für die Prüfung vor der Übernahme (dirigent.ts pruefe), geschrieben von richteEin erst nach
// erfolgreichem Schema. Sie verschwindet mit dem Stand (Stopp, nächster Start). Datei 0600 im Ordner 0700, in beiden Hüllen verdeckt.
export function merkeUrl(e: E, ticket: string, url: string) {
  schreibeAtomar(standDatei(e, ticket), JSON.stringify({ ...liesStand(e, ticket), url }) + '\n');
}

// Tickets mit gespeichertem DB-Stand (auch ohne Worktree).
export function testDbTickets(e: E): string[] {
  const muster = ticketMuster(e.tracker.projekt);
  return existsSync(wurzel(e)) ? readdirSync(wurzel(e)).filter((n) => muster.test(n)) : [];
}
// Tickets, deren Stopp gescheitert ist (Marker „stopp-offen“ neben dem Stand): der Dienst wiederholt ihn in jedem Takt, sobald für das
// Ticket keine Session läuft, unabhängig vom Ticketstatus und über Neustarts hinweg (liegt auf der Platte). Ohne testdb: leer, kein Aufwand.
export const offeneStopps = (e: E) => testDbTickets(e).filter((t) => existsSync(join(ordner(e, t), 'stopp-offen')));

// Startet die Test-DB des Tickets und gibt die URL zurück. Erwartet genau eine Zeile `export TEST_DATABASE_URL=…` auf stdout (kein eval).
// Vor JEDEM Start wird eine gespeicherte Instanz mit ihrem eigenen Stand (Kopie, Stoppbefehl, Kennung) gestoppt; scheitert das, gibt es
// keinen Start. Danach immer frisch archivieren (keine Wiederverwendung der Kopie). So darf das Start-Skript bei einer bestehenden Instanz
// abbrechen, und jeder Bau-Lauf beginnt mit einer leeren DB. Der Stand wird vor dem Start gespeichert: auch nach Timeout oder ohne URL
// stoppt der nächste Start bzw. das Aufräumen, was schon läuft.
export async function starteTestDb(e: E, ticket: string, timeout = FRIST): Promise<string> {
  if (!e.testdb || !e.testdb_ab) throw new Error('Test-DB: testdb und testdb_ab müssen gesetzt sein');
  const dir = ordner(e, ticket);
  const basis = basisZweig(e);
  let commit: string;
  try { commit = (await befehl('git', ['-C', e.repo, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${basis}^{commit}`], e.repo)).trim(); }
  catch { throw new Error(`Test-DB: origin/${basis} im Dienst-Repo nicht abrufbar`); }
  await stoppeTestDb(e, ticket, timeout);
  privat(wurzel(e));
  // Reste ohne Stand (Absturz beim Auspacken, vor jedem Start) werden verworfen, nie weiterverwendet.
  rmSync(dir, { recursive: true, force: true });
  privat(dir);
  const kopie = join(dir, `kopie-${commit}`);
  const tar = join(dir, 'archiv.tar');
  mkdirSync(kopie, { mode: 0o700 });
  await befehl('git', ['-C', e.repo, 'archive', '--format=tar', '-o', tar, commit], e.repo);
  try { await befehl('tar', ['-xf', tar, '-C', kopie], dir); } finally { rmSync(tar, { force: true }); }
  const s: TestDbStand = { commit, kopie, instanz: instanzVon(e), ab: e.testdb_ab };
  schreibeAtomar(standDatei(e, ticket), JSON.stringify(s) + '\n');
  const aus = await lauf(e.testdb, kopie, umgebung(ticket, s.instanz), timeout, 'Test-DB');
  const urls = [...aus.matchAll(/^export TEST_DATABASE_URL=(\S+)$/gm)].map((m) => m[1]);
  if (urls.length !== 1) throw new Error(`Test-DB: ${urls.length} Zeilen „export TEST_DATABASE_URL=…“ auf stdout, erwartet genau eine`);
  return urls[0];
}

// Stoppt mit dem gespeicherten Stand (Kopie, Stoppbefehl, Kennung), auch ohne Worktree. Erst nach Erfolg verschwindet der Stand. Ein Fehler
// markiert „stopp-offen“ (Wiederholung, offeneStopps) und wirft. Ein Stand ohne Stoppbefehl (Altstand) wird nie still gelöscht: Fehler.
export async function stoppeTestDb(e: E, ticket: string, timeout = FRIST) {
  const s = liesStand(e, ticket);
  if (!s) return;
  try {
    if (!s.ab) throw new Error(`Test-DB: Stand ohne Stoppbefehl (${ordner(e, ticket)}); DB von Hand stoppen, dann den Ordner löschen`);
    await lauf(s.ab, s.kopie, umgebung(ticket, s.instanz), timeout, 'Test-DB ab');
  } catch (err) {
    writeFileSync(join(ordner(e, ticket), 'stopp-offen'), new Date().toISOString() + '\n', { mode: 0o600 });
    throw err;
  }
  rmSync(ordner(e, ticket), { recursive: true, force: true });
}
