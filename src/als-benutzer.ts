// Stufe 7: Sessions als eigener Linux-Benutzer A (WORKFLOW.md als_benutzer). Der Dienst berührt A's Bereich (agent/) nie selbst:
// er startet Befehle als A über alsA (sudo + env -i mit Positivliste) und liest/schreibt dort nur über den Helfer (agent-helfer.ts).
// code/ (Kopie von dirigent und node für A) und export/ (Dateien des Dienstes für A) gehören dem Dienst, A liest sie nur.
// Ohne als_benutzer wird nichts hiervon aufgerufen. ExecStopPost für A's Scopes: stoppe-scopes.ts (nur node:*).
import { execFileSync, spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmodSync, copyFileSync, existsSync, lstatSync, mkdirSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { AGENT_BEREICH, ticketMuster, type Einstellungen } from './config.ts';
import { GH_TOKEN_NAMEN, gesperrteTokenNamen, ohneToken } from './prozess.ts';

type E = Pick<Einstellungen, 'als_benutzer' | 'agent_bereich'>;
const DIRIGENT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

export function bereich(e: E) {
  const b = e.agent_bereich ?? AGENT_BEREICH;
  // spiegel.git: Dienst-eigener Spiegel (bare, 0755) des Basis-Zweigs; A's Klon liest nur von dort (A hat keinen GitHub-Zugang).
  return { agent: join(b, 'agent'), code: join(b, 'code'), export: join(b, 'export'), spiegel: join(b, 'spiegel.git') };
}
const nutzer = (e: E) => {
  if (!e.als_benutzer) throw new Error('session_benutzer fehlt');
  return e.als_benutzer;
};
export const nodeVon = (e: E) => join(bereich(e).code, `node-${process.version}`, 'bin', 'node');
// Code-Stand für A: eine Session wird beim Start auf den Hash festgelegt (code/<hash>), sonst gilt code/aktuell.
export const codeVon = (e: E, hash?: string) => join(bereich(e).code, hash ?? 'aktuell');
const codeAktuell = (e: E) => codeVon(e);
export const aktuellerHash = (e: E) => readlinkSync(codeAktuell(e));

const uids = new Map<string, number>();
// stderr von id wird eingesammelt, nicht ins Terminal durchgereicht; fehlt der Benutzer, eine Meldung in der Sprache des Aufrufers.
export function uidVon(name: string, sprache: 'de' | 'en' = 'de') {
  if (!uids.has(name)) {
    try { uids.set(name, Number(execFileSync('id', ['-u', '--', name], { encoding: 'utf8', timeout: 10_000, stdio: ['ignore', 'pipe', 'pipe'] }).trim())); }
    catch (err) { throw new Error(sprache === 'en' ? `session user ${name} missing` : `Session-Benutzer ${name} fehlt`, { cause: err }); }
  }
  return uids.get(name)!;
}

// Nie an A: Tracker- und GitHub-Tokens des Dienstes, sein ssh-agent. Webhook- und lokale API-Schlüssel sowie die api_key_env der Rollen
// (gesperrteTokenNamen) nie in argv, also nicht über env; Anbieter-Schlüssel gehen nur über geheim (stdin an agent-start.ts).
const NIE = (k: string) => /^YOUTRACK_/.test(k) || [...GH_TOKEN_NAMEN, 'SSH_AUTH_SOCK'].includes(k);
const NICHT_IN_ARGV = (k: string) => NIE(k) || k === 'DIRIGENT_WEBHOOK_TOKEN' || k.startsWith('DIRIGENT_LOKAL_') || gesperrteTokenNamen().includes(k);
const FEST = ['HOME', 'USER', 'LOGNAME', 'PATH', 'LANG', 'XDG_RUNTIME_DIR', 'DBUS_SESSION_BUS_ADDRESS'];
const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;
// Positivliste für env (sichtbar in argv): nur Werte von dirigent selbst und Claude-Code-Schalter; nichts, was Lader oder Laufzeit
// steuert (NODE_OPTIONS, LD_*), keine Anbieter-Schlüssel. Alles andere nur über geheim.
const ENV_ERLAUBT = /^(DIRIGENT|CLAUDE_CODE)_[A-Z0-9_]+$/;

// Systemprogramme startet der Dienst als A nur absolut aus Systemordnern: A's ~/.local/bin (A kann dort schreiben) steht im PATH ganz hinten
// und kann sie nicht überlagern. Fehlt eines, ist das ein klarer Fehler (kein Start), nie ein Treffer aus A's Bereich.
const SYSTEM_ORDNER = ['/usr/bin', '/bin', '/usr/local/bin'];
const SYSTEM_PROGRAMME = ['systemctl', 'systemd-run', 'bwrap', 'git'];
export function systemProgramm(name: string, ordner: readonly string[] = SYSTEM_ORDNER): string {
  const treffer = ordner.map((d) => join(d, name)).find((p) => existsSync(p));
  if (!treffer) throw new Error(`${name} nicht gefunden in ${ordner.join(', ')} (als A nur aus Systemordnern)`);
  return treffer;
}

const pruefeBefehl = (kette: string[]) => {
  if (!kette[0] || kette[0].includes('=') || kette[0].startsWith('-')) throw new Error(`alsA: Befehl ${kette[0]} ungültig`);
  return kette;
};
// terminal: nur für geführte, interaktive Befehle aus `dirigent installieren` (Logins, Installer als A): TERM des Aufrufers geht mit.
export type AlsAOpts = { env?: Record<string, string>; geheim?: Record<string, string>; stdin?: string | Buffer; cwd?: string; hash?: string; terminal?: boolean };
export type AlsAAufruf = { befehl: '/usr/bin/sudo'; args: string[]; stdin?: string | Buffer; cwd: '/' };
// sudo -n -H -u <A> -- /usr/bin/env -i <Positivliste> [--chdir=<cwd>] befehl …; mit geheim läuft der Befehl unter agent-start.ts,
// das die Werte als erste stdin-Zeile (JSON) liest. Der Aufruf selbst startet aus / (A darf das Arbeitsverzeichnis des Dienstes nicht brauchen).
export function alsA(e: E, befehl: string, args: string[], o: AlsAOpts = {}): AlsAAufruf {
  const a = nutzer(e);
  if (SYSTEM_PROGRAMME.includes(befehl)) befehl = systemProgramm(befehl);
  const uid = uidVon(a);
  const { agent } = bereich(e);
  const env: Record<string, string> = {
    HOME: agent, USER: a, LOGNAME: a,
    // node-<version>/bin bringt auch npm/npx mit, code/pnpm/bin das pnpm des Dienstes (legeCodeAb).
    PATH: [dirname(nodeVon(e)), join(codeVon(e, o.hash), 'bin'), join(bereich(e).code, 'pnpm', 'bin'), '/usr/local/bin', '/usr/bin', '/bin', join(agent, '.local', 'bin')].join(':'),
    LANG: process.env.LANG || 'C.UTF-8',
    XDG_RUNTIME_DIR: `/run/user/${uid}`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/${uid}/bus`,
    ...(o.terminal && process.env.TERM && /^[\w.+-]+$/.test(process.env.TERM) ? { TERM: process.env.TERM } : {}),
  };
  for (const [k, v] of Object.entries(o.env ?? {})) {
    if (!ENV_ERLAUBT.test(k) || NICHT_IN_ARGV(k)) throw new Error(`alsA: Variable ${k} nicht erlaubt`);
    env[k] = v;
  }
  // Geheimnisse: Anbieter-Schlüssel, TEST_DATABASE_URL u. ä.; nie Variablen, die Lader oder Shell steuern.
  for (const k of Object.keys(o.geheim ?? {})) if (!NAME.test(k) || FEST.includes(k) || NIE(k) || /^(LD_|NODE_|BASH_ENV$|ENV$)/.test(k)) throw new Error(`alsA: Geheimnis ${k} nicht erlaubt`);
  const kette = o.geheim ? [nodeVon(e), join(codeVon(e, o.hash), 'src', 'agent-start.ts'), befehl, ...args] : [befehl, ...args];
  return {
    befehl: '/usr/bin/sudo',
    // env liest Optionen nur vor der ersten Zuweisung; ein Befehl mit „=“ wäre eine Zuweisung.
    args: ['-n', '-H', '-u', a, '--', '/usr/bin/env', '-i', ...(o.cwd ? [`--chdir=${o.cwd}`] : []), ...Object.entries(env).map(([k, v]) => `${k}=${v}`), ...pruefeBefehl(kette)],
    stdin: o.geheim ? Buffer.concat([Buffer.from(`${JSON.stringify(o.geheim)}\n`), Buffer.from(o.stdin ?? '')]) : o.stdin,
    cwd: '/',
  };
}

// Umgebung eines Aufrufs für alsA aufteilen: was in argv darf (env), alles andere nur als Geheimnis über stdin.
export function teileEnv(alle: Record<string, string>) {
  const env: Record<string, string> = {};
  const geheim: Record<string, string> = {};
  for (const [k, v] of Object.entries(alle)) (ENV_ERLAUBT.test(k) && !NICHT_IN_ARGV(k) ? env : geheim)[k] = v;
  return { env, geheim };
}

// Kurzer Befehl als A: stdout begrenzt (mehr → Fehler), Frist für die ganze Gruppe (sudo reicht SIGKILL an der Gruppe nicht weiter, darum
// detached + Gruppe). Lange Läufe (Sessions) starten in S2 über systemd-run in A's Scope, nicht hierüber.
export async function laufAlsA(a: AlsAAufruf, max = 16 * 1024 * 1024, timeout = 60_000): Promise<string> {
  return (await laufAlsABytes(a, max, timeout)).toString('utf8');
}
// Wie laufAlsA, stdout aber unverändert als Bytes (Bundle der Übergabe); die Fehler-Ausgabe aus bleibt Text.
// sammle (nur die Prüfung vor der Übernahme): stdout geht als Text dorthin statt in die Rückgabe, ohne Größengrenze; so bleibt auch bei Frist
// das bis dahin Gelesene erhalten. Ein Fehler wegen Frist trägt frist.
export async function laufAlsABytes(a: AlsAAufruf, max = 16 * 1024 * 1024, timeout = 60_000, sammle?: (t: string) => void): Promise<Buffer> {
  const kind = spawn(a.befehl, a.args, { cwd: a.cwd, env: {}, detached: true, stdio: ['pipe', 'pipe', 'pipe'] });
  const name = a.args.slice(a.args.indexOf('-i') + 1).find((x) => !x.includes('=') && !x.startsWith('--chdir=')) ?? a.befehl;
  const teile: Buffer[] = [];
  let n = 0, fehler = '';
  return new Promise((ok, nein) => {
    const abbrechen = (grund: string, frist = false) => {
      if (kind.pid) try { process.kill(-kind.pid, 'SIGKILL'); } catch {}
      kind.stdout.destroy();
      kind.stderr.destroy();
      nein(Object.assign(new Error(`${name} (als A): ${grund}`), frist ? { frist } : {}));
    };
    const frist = setTimeout(() => abbrechen(`Timeout nach ${timeout} ms`, true), timeout);
    if (sammle) kind.stdout.setEncoding('utf8').on('data', sammle);
    else kind.stdout.on('data', (b: Buffer) => { n += b.length; if (n > max) abbrechen(`Ausgabe größer als ${max} Bytes`); else teile.push(b); });
    kind.stderr.setEncoding('utf8').on('data', (t: string) => { fehler = (fehler + t).slice(-500); });
    kind.stdin.on('error', () => {}); // EPIPE, wenn der Befehl stdin nicht liest
    kind.stdin.end(a.stdin ?? '');
    kind.on('error', (err) => { clearTimeout(frist); nein(err); });
    kind.on('close', (code) => {
      clearTimeout(frist);
      const aus = Buffer.concat(teile);
      if (code !== 0) nein(Object.assign(new Error(`${name} (als A) gescheitert (Exit ${code}): ${fehler.trim()}`), { aus: aus.toString('utf8'), code, fehler })); // fehler ungekürzt: auch reiner Leerraum auf stderr zählt als „hat etwas gemeldet“
      else ok(aus);
    });
  });
}

// Lesen/Schreiben in A's Bereich nur über den Helfer (läuft als A, Pfade nur unter agent/). Ergebnis JSON, begrenzt.
export const HELFER_MAX = 48 * 1024 * 1024;
export type HelferBefehl = 'lies' | 'liste' | 'schreibe' | 'loesche' | 'mkdir' | 'hash' | 'verschiebe';
export async function helfer<T = Record<string, unknown>>(e: E, befehl: HelferBefehl, args: string[], stdin?: string | Buffer, weg = ALS_A): Promise<T> {
  const aufruf = alsA(e, nodeVon(e), [join(codeAktuell(e), 'src', 'agent-helfer.ts'), befehl, ...args], { stdin });
  let aus: string;
  try { aus = (await weg.lauf(aufruf, HELFER_MAX)).toString('utf8'); } catch (err) {
    const json = (err as { aus?: string }).aus;
    const f = json ? (() => { try { return (JSON.parse(json) as { fehler?: string }).fehler; } catch { return undefined; } })() : undefined;
    throw f ? new Error(`Helfer ${befehl}: ${f}`) : err;
  }
  return JSON.parse(aus) as T;
}

// git als A ohne Hülle: nur für A's globale Konfiguration (klonA). Auf Klonen der Tickets, die eine Session beschreiben kann, läuft git
// ausschließlich in der Hülle (klon.ts).
export const gitAAufruf = (e: E, args: string[]) => alsA(e, 'git', ['-c', 'safe.directory=*', ...args]);
export const gitA = async (e: E, args: string[], weg = ALS_A) => (await weg.lauf(gitAAufruf(e, args))).toString('utf8');
export const spiegelUrl = (e: E) => `file://${bereich(e).spiegel}`;
// GitHub-HTTPS-Form eines origin (Vorschlag des Ziel-Repos in init, Prüfung in doctor). origin mit Zugangsdaten in der URL
// oder einem anderen Host passt nicht; die URL steht nicht in der Meldung (sie könnte ein Token enthalten).
export function httpsUrl(origin: string, sprache: 'de' | 'en' = 'de') {
  const m = /^(?:https:\/\/github\.com\/|git@github\.com:|ssh:\/\/git@github\.com\/)([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i.exec(origin.trim());
  if (!m) throw new Error(sprache === 'en' ? 'origin with session_benutzer only via HTTPS/GitHub (git@github.com:… is converted, other hosts and URLs with credentials are not)'
    : 'origin für session_benutzer nur über HTTPS/GitHub (git@github.com:… wird umgewandelt, andere Hosts und URLs mit Zugangsdaten nicht)');
  return `https://github.com/${m[1]}/${m[2]}.git`;
}
// agy als A: Anmeldung (agent-einrichten) und Statusprüfung (doctor) in bwrap mit verdecktem /run/user/<uid von A>, sonst fände agy
// den Schlüsselbund über den D-Bus und speicherte dort. So landet die Anmeldung als Datei in ~/.gemini von A, genau dort, wo das Review als A
// sie einbindet (pruefer.ts: prueferBwrapArgs mit home = Prüfer-Heim = HOME von A, /run/user/<uid> ebenfalls als tmpfs).
export const agyHuelle = (e: E) => [systemProgramm('bwrap'), '--dev-bind', '/', '/', '--tmpfs', `/run/user/${uidVon(nutzer(e))}`, '--'];
export const agyAlsA = (e: E, args: string[], o: AlsAOpts = {}) => {
  const [bwrap, ...rest] = agyHuelle(e);
  return alsA(e, bwrap, [...rest, 'agy', ...args], o);
};
// Vor dem Klonen (klon.ts anlegen) und jedem fetch: safe.directory für den Spiegel in A's .gitconfig. Er gehört dem Dienst, git als A lehnte
// ihn sonst ab; -c safe.directory auf der Befehlszeile wirkt dort nicht. Fasst kein Repo an.
export async function klonA(e: E, weg = ALS_A) {
  const sicher = (await gitA(e, ['config', '--global', '--get-all', 'safe.directory'], weg).catch(() => '')).split('\n');
  if (!sicher.includes(bereich(e).spiegel)) await gitA(e, ['config', '--global', '--add', 'safe.directory', bereich(e).spiegel], weg);
}

// Dateien von dirigent, die A braucht (Hook, Prüfer, Planer, Skripte), sortiert als [relativ, Quelle]; smol-toml über den Symlink von pnpm aufgelöst.
// Nur reguläre Dateien und Ordner; jeder Symlink ist ein Fehler (fail-closed: ein Link auf eine private Datei käme sonst lesbar für A nach code/).
// Einzige Ausnahme: der pnpm-Link node_modules/smol-toml, dessen Ziel unter node_modules/.pnpm liegen muss. Tests (*.test.ts) bleiben weg.
function codeDateien(quelle: string): [string, string][] {
  const liste: [string, string][] = [];
  const datei = (rel: string, abs: string) => {
    const st = lstatSync(abs);
    if (st.isDirectory()) { for (const n of readdirSync(abs)) if (!n.endsWith('.test.ts')) datei(join(rel, n), join(abs, n)); }
    else if (st.isFile()) liste.push([rel, abs]);
    else throw new Error(`Code-Ablage: ${abs} ist keine reguläre Datei (Symlink?)`);
  };
  // Elternordner verankert: echte Wurzel, darunter bin, node_modules und node_modules/.pnpm als echte Ordner (kein Symlink nach außen).
  const wurzel = realpathSync(quelle);
  for (const rel of ['bin', 'node_modules', join('node_modules', '.pnpm')]) {
    if (realpathSync(join(wurzel, rel)) !== join(wurzel, rel)) throw new Error(`Code-Ablage: ${join(quelle, rel)} ist ein Symlink`);
  }
  datei('src', join(wurzel, 'src'));
  // bin/export.sh nicht: Werkzeug der Entwicklung, enthält die Suchbegriffe des Exports.
  for (const n of readdirSync(join(wurzel, 'bin'))) if (/\.sh$|-schema\.json$|^demo-claude\.mjs$/.test(n) && n !== 'export.sh') datei(join('bin', n), join(wurzel, 'bin', n));
  datei('package.json', join(wurzel, 'package.json'));
  const toml = join(wurzel, 'node_modules', 'smol-toml');
  let tomlEcht = toml;
  if (lstatSync(toml).isSymbolicLink()) {
    tomlEcht = realpathSync(toml);
    if (!tomlEcht.startsWith(join(wurzel, 'node_modules', '.pnpm') + sep)) throw new Error(`Code-Ablage: ${toml} zeigt nicht nach node_modules/.pnpm`);
  }
  datei(join('node_modules', 'smol-toml'), tomlEcht);
  return liste.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
}

// Ordner fertig unter tmp aufbauen, dann per rename an seinen Platz: A sieht nie einen halben Stand.
function legeAtomarAn(ziel: string, fuelle: (tmp: string) => void) {
  if (existsSync(ziel)) return;
  const tmp = `${dirname(ziel)}/.${process.pid}.tmp`;
  rmSync(tmp, { recursive: true, force: true });
  mkdirSync(tmp, { mode: 0o755 });
  chmodSync(tmp, 0o755);
  fuelle(tmp);
  renameSync(tmp, ziel);
}
const kopiere = (von: string, nach: string) => {
  mkdirSync(dirname(nach), { recursive: true });
  copyFileSync(von, nach);
  chmodSync(nach, statSync(von).mode & 0o111 ? 0o755 : 0o644);
};
// Fremder Baum (npm, pnpm): nur reguläre Dateien und Ordner, Ordner 0755. Symlinks bleiben weg (nie einem Link nach außen folgen;
// npm und pnpm brauchen ihre .bin-Links zur Laufzeit nicht).
const kopiereBaum = (von: string, nach: string): void => {
  mkdirSync(nach, { recursive: true });
  chmodSync(nach, 0o755);
  for (const n of readdirSync(von, { withFileTypes: true })) {
    if (n.isDirectory()) kopiereBaum(join(von, n.name), join(nach, n.name));
    else if (n.isFile()) kopiere(join(von, n.name), join(nach, n.name));
  }
};
// Symlink atomar setzen oder umstellen (A sieht nie einen fehlenden Link).
const verlinke = (link: string, ziel: string) => {
  if (existsSync(link) && readlinkSync(link) === ziel) return;
  const tmp = `${link}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  symlinkSync(ziel, tmp);
  renameSync(tmp, link);
};

// Das pnpm, mit dem `pnpm` im PATH des Dienstes läuft (corepack, npm -g, nativ): pnpm selbst nennt Programm und Version
// (npm_execpath, npm_config_user_agent). Ohne Netz (corepack lädt nichts nach); fehlt pnpm oder scheitert das, null.
// Sicherheit: cwd ist ein Dienst-eigener Ordner (code/), nie /tmp – pnpm liest package.json/.npmrc aus cwd und darüber und stellt
// node_modules/.bin vor den PATH; in /tmp könnte A so Code als Dienst-Benutzer starten. node daher auch absolut (process.execPath).
export type PnpmQuelle = { version: string; pfad: string } | null;
export function pnpmDesDienstes(cwd: string): PnpmQuelle {
  try {
    const aus = execFileSync('pnpm', ['exec', process.execPath, '-e', 'console.log(JSON.stringify([process.env.npm_execpath, process.env.npm_config_user_agent]))'],
      { cwd, env: { ...ohneToken(), COREPACK_ENABLE_NETWORK: '0', COREPACK_ENABLE_DOWNLOAD_PROMPT: '0' }, encoding: 'utf8', timeout: 30_000, stdio: ['ignore', 'pipe', 'ignore'] });
    const [pfad, agent] = JSON.parse(aus.trim().split('\n').at(-1) ?? '') as [string?, string?];
    const version = /^pnpm\/([\w.+-]+)/.exec(agent ?? '')?.[1];
    return version && pfad ? { version, pfad: realpathSync(pfad) } : null;
  } catch { return null; }
}
// code/pnpm-<version>/bin/pnpm, code/pnpm → pnpm-<version>. JS-Paket (pnpm.cjs): ganzes Paket nach lib/pnpm, bin/pnpm als relativer Link
// (wie npm -g; der Shebang findet node über den PATH von A). Sonst Einzeldatei (pnpm ab 11 nativ, @pnpm/exe).
// ponytail: gleiche Version = gleicher Ordner, kein Inhalts-Hash (pnpm-Versionen sind unveränderlich).
function legePnpmAb(code: string, p: NonNullable<PnpmQuelle>) {
  const name = `pnpm-${p.version}`;
  legeAtomarAn(join(code, name), (tmp) => {
    mkdirSync(join(tmp, 'bin'), { mode: 0o755 });
    chmodSync(join(tmp, 'bin'), 0o755);
    if (!/\.[cm]?js$/.test(p.pfad)) return kopiere(p.pfad, join(tmp, 'bin', 'pnpm'));
    let wurzel = dirname(p.pfad);
    while (!existsSync(join(wurzel, 'package.json'))) {
      if (wurzel === dirname(wurzel)) throw new Error(`pnpm: kein package.json über ${p.pfad}`);
      wurzel = dirname(wurzel);
    }
    kopiereBaum(wurzel, join(tmp, 'lib', 'pnpm'));
    chmodSync(join(tmp, 'lib'), 0o755);
    symlinkSync(join('..', 'lib', 'pnpm', relative(wurzel, p.pfad)), join(tmp, 'bin', 'pnpm'));
  });
  verlinke(join(code, 'pnpm'), name);
}

// code/<inhalts-hash>/ (gleicher Stand = gleicher Ordner), code/node-<version>/bin/node, code/aktuell → <hash> (atomar ersetzt).
// Bau-Werkzeug für A (Stufe 2): npm/npx derselben Node-Installation in node-<version>/ (lib/node_modules/npm, bin/npm und bin/npx als
// relative Links wie in jeder Node-Installation), pnpm des Dienstes in code/pnpm (legePnpmAb). Nur lokale Kopien, nie Netz. Fehlt npm neben
// node (etwa Debian-node mit npm unter /usr/share) oder pnpm im PATH des Dienstes, fehlt es auch für A; doctor meldet das zur Lockdatei.
// Schreibt als Dienst-Benutzer: code/ gehört dem Dienst, A liest nur (0755/0644).
export function legeCodeAb(e: E, quelle = DIRIGENT_DIR, nodeBin = realpathSync(process.execPath), pnpmQuelle?: PnpmQuelle) {
  const { code } = bereich(e);
  mkdirSync(code, { recursive: true, mode: 0o755 });
  const pnpm = pnpmQuelle === undefined ? pnpmDesDienstes(code) : pnpmQuelle;
  const dateien = codeDateien(quelle);
  const h = createHash('sha256');
  for (const [rel, abs] of dateien) h.update(`${rel}\0${statSync(abs).mode & 0o111 ? 'x' : '-'}\0`).update(readFileSync(abs)).update('\0');
  const hash = h.digest('hex').slice(0, 16);
  legeAtomarAn(join(code, hash), (tmp) => {
    for (const [rel, abs] of dateien) kopiere(abs, join(tmp, rel));
    // mkdir unterliegt der umask: Ordner einmal ausdrücklich auf 0755.
    const ordner = (d: string): void => { chmodSync(d, 0o755); for (const n of readdirSync(d, { withFileTypes: true })) if (n.isDirectory()) ordner(join(d, n.name)); };
    ordner(tmp);
  });
  const nodeOrdner = join(code, `node-${process.version}`);
  legeAtomarAn(nodeOrdner, (tmp) => { mkdirSync(join(tmp, 'bin'), { mode: 0o755 }); chmodSync(join(tmp, 'bin'), 0o755); kopiere(nodeBin, join(tmp, 'bin', 'node')); });
  // npm eigens atomar: auch ein node-<version> von vor Stufe 2 bekommt es nachgereicht, ohne node anzufassen.
  const npm = join(dirname(dirname(nodeBin)), 'lib', 'node_modules', 'npm');
  if (existsSync(join(npm, 'bin', 'npm-cli.js'))) {
    const nm = join(nodeOrdner, 'lib', 'node_modules');
    mkdirSync(nm, { recursive: true });
    for (const d of [join(nodeOrdner, 'lib'), nm]) chmodSync(d, 0o755);
    legeAtomarAn(join(nm, 'npm'), (tmp) => kopiereBaum(npm, tmp));
    for (const b of ['npm', 'npx']) verlinke(join(nodeOrdner, 'bin', b), `../lib/node_modules/npm/bin/${b}-cli.js`);
  }
  if (pnpm) legePnpmAb(code, pnpm);
  verlinke(join(code, 'aktuell'), hash);
  return { hash, ordner: join(code, hash), node: join(nodeOrdner, 'bin', 'node') };
}

// node der Ablage läuft als A und hat die Version des Dienstes.
export async function nodeProbe(e: E) {
  const v = (await laufAlsA(alsA(e, nodeVon(e), ['-v']))).trim();
  if (v !== process.version) throw new Error(`node als ${nutzer(e)}: ${v || 'keine Ausgabe'} statt ${process.version}`);
}

// Alte Stände löschen. inBenutzung: Namen unter code/, die laufende Sessions noch brauchen (S2 koppelt das an leere Scopes).
// Ziele von aktuell und pnpm (steht im PATH von A) und das node dieses Dienstes (mit npm) bleiben immer.
export function raeumeCodeAuf(e: E, inBenutzung: Iterable<string> = []) {
  const { code } = bereich(e);
  if (!existsSync(code)) return [];
  const links = ['aktuell', 'pnpm'].filter((n) => existsSync(join(code, n)));
  const bleibt = new Set(['aktuell', 'pnpm', `node-${process.version}`, ...inBenutzung, ...links.map((n) => readlinkSync(join(code, n)))]);
  const weg = readdirSync(code).filter((n) => !bleibt.has(n));
  for (const n of weg) rmSync(join(code, n), { recursive: true, force: true });
  return weg;
}

// export/<T>/<name>: Dateien des Dienstes für A (settings.json, ticket.kontext, …), atomar, 0644 in 0755-Ordnern.
const exportOrdner = (e: E & Pick<Einstellungen, 'tracker'>, t: string) => {
  if (!ticketMuster(e.tracker.projekt).test(t)) throw new Error(`ungültige Ticket-ID: ${t}`);
  return join(bereich(e).export, t);
};
export function spiegele(e: E & Pick<Einstellungen, 'tracker'>, t: string, name: string, inhalt: string | Buffer) {
  if (!/^[\w-][\w.-]*$/.test(name)) throw new Error(`ungültiger Name im Export: ${name}`);
  const d = exportOrdner(e, t);
  mkdirSync(d, { recursive: true, mode: 0o755 });
  chmodSync(d, 0o755);
  const ziel = join(d, name);
  const tmp = join(d, `.${name}.${process.pid}.tmp`);
  rmSync(tmp, { force: true });
  writeFileSync(tmp, inhalt, { flag: 'wx', mode: 0o644 });
  chmodSync(tmp, 0o644);
  renameSync(tmp, ziel);
}
export const entferneExport = (e: E & Pick<Einstellungen, 'tracker'>, t: string) => rmSync(exportOrdner(e, t), { recursive: true, force: true });

// Scopes von A (Sessions, Aufbau/Test-DB): Liste, Stop, Probe und cgroup nur über A's systemctl/systemd-run.
// Der Scope-Name endet bei als_benutzer auf -<code-hash> (zeigt, auf welchem Stand eine Session läuft). Alte code/-Stände löscht der Dienst
// erst, wenn A gar keinen Scope mehr hat (main.ts). null = Stand unbekannt (dann nichts starten und nichts löschen).
export async function scopesA(e: E, praefix = 'dirigent-', stand = 'active'): Promise<string[] | null> {
  try {
    return (await laufAlsA(alsA(e, 'systemctl', ['--user', 'list-units', '--type=scope', `--state=${stand}`, '--plain', '--no-legend', `${praefix}*`]), undefined, 10_000))
      .split('\n').map((z) => z.trim().split(/\s+/)[0]).filter(Boolean);
  } catch { return null; }
}
// Ohne Endung nähme systemctl eine .service-Unit an.
export const stoppeScopeA = (e: E, scope: string) => laufAlsA(alsA(e, 'systemctl', ['--user', 'stop', '--', scope.endsWith('.scope') ? scope : `${scope}.scope`]), undefined, 30_000);
// true nur, wenn der Scope sicher weg ist: weder active noch deactivating (scopesA listet nur active). Nicht abrufbar = nicht sicher.
export async function scopeWegA(e: E, scope: string, weg = ALS_A): Promise<boolean> {
  try { return ['inactive', 'failed'].includes((await weg.lauf(alsA(e, 'systemctl', ['--user', 'show', '-p', 'ActiveState', '--value', '--', `${scope}.scope`]), 4096, 10_000)).toString('utf8').trim()); } catch { return false; }
}
// Der Weg „als A“ für kurze Befehle (Helfer, git im Klon, Aufbau, Review). Tests ohne zweiten Benutzer reichen einen Ersatz durch
// (test/als-ich.ts); im Betrieb gilt immer die Vorgabe.
export type AWeg = { lauf: typeof laufAlsABytes; stoppe: typeof stoppeScopeA };
export const ALS_A: AWeg = { lauf: laufAlsABytes, stoppe: stoppeScopeA };
// null = systemd-run --user --scope als A nutzbar, sonst der Grund. Bei als_benutzer startet ohne Scope keine Session (fail-closed).
export async function scopeProbeA(e: E, weg = ALS_A): Promise<string | null> {
  try { await weg.lauf(alsA(e, 'systemd-run', ['--user', '--scope', '--quiet', '--collect', 'true']), undefined, 10_000); return null; } catch (err) { return (err as Error).message.split('\n')[0]; }
}
// Vor neuen Sessions (schritt3): bei als_benutzer ein Grund, wenn A's Scopes unbekannt sind (sc = null) oder systemd-run als A scheitert.
// Ohne als_benutzer immer null (dann startet die Session wie bisher, notfalls ohne Scope).
export async function scopeSperre(e: E, sc: string[] | null, probe: (e: E) => Promise<string | null> = scopeProbeA): Promise<string | null> {
  if (!e.als_benutzer) return null;
  return sc === null ? 'systemctl --user list-units' : probe(e);
}
// cgroup eines Scopes von A, streng geprüft: nur unter A's User-Manager, kein . oder .., endet auf dem eigenen Scope.
export function pruefeCgroup(pfad: string, uid: number, scope: string): string | null {
  const ok = pfad.startsWith(`/user.slice/user-${uid}.slice/user@${uid}.service/`) && pfad.endsWith(`/${scope}.scope`)
    && !pfad.split('/').some((t) => t === '.' || t === '..') && !/[\s\0]/.test(pfad);
  return ok ? `/sys/fs/cgroup${pfad}` : null;
}
export async function cgroupA(e: E, scope: string): Promise<string | null> {
  try {
    const pfad = (await laufAlsA(alsA(e, 'systemctl', ['--user', 'show', '-p', 'ControlGroup', '--value', '--', `${scope}.scope`]), 4096, 10_000)).trim();
    return pfad ? pruefeCgroup(pfad, uidVon(nutzer(e)), scope) : null;
  } catch { return null; }
}
