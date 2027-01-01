// Seite „Verbindungen“: Zustand der Anmeldungen und Anmelden per Klick. Eine Instanz je Dienst, höchstens eine laufende Anmeldung.
// Feste Ziele, feste Befehle als Argument-Array. Ein Klick meldet nur an, wo nachweislich keine Anmeldung liegt; eine bestehende ersetzt er nie.
// Aus der Ausgabe des Programms gehen nur Adresse und Gerätecode hinaus, und nur an die geschützte Route. Ein eingefügter Code geht allein
// auf stdin des Programms: nie in argv, Log, Fehlertext, Antwort oder /stand.json.
import { spawn, type ChildProcess } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import type { Readable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import { agyHuelle, ALS_A, alsA, bereich, helfer, stoppeScopeA } from './als-benutzer.ts';
import { gesperrteWorkflowEnvs, type Einstellungen } from './config.ts';
import { scopeArgs } from './lauf.ts';
import { lauf, statusSkript, zustandAus, type modellAngebot, type PrueferName } from './modelle.ts';
import { ohneToken } from './prozess.ts';
import { prueferAnmeldung } from './pruefer-login.ts';
import { prueferHeim } from './pruefer.ts';
import { AktionFehler } from './status.ts';
import { oeffneTerminal, terminalDa } from './terminal.ts';

const ZIELE = ['github', 'claude-bau', 'claude', 'codex', 'agy'] as const;
export type Ziel = (typeof ZIELE)[number];
// offen: nachweislich keine Anmeldung, nur dann gibt es den Knopf. nicht_pruefbar: Anmeldung liegt da (etwa abgelaufen) oder Abfrage gescheitert.
export type ZielZustand = 'bereit' | 'offen' | 'nicht_installiert' | 'nicht_pruefbar';
export type AnmeldungFehler = 'abgelehnt' | 'zeitlimit' | 'abgebrochen' | 'fehler';
export type Anmeldung = {
  id: string; ziel: Ziel; phase: 'startet' | 'wartet' | 'prueft' | 'fertig' | 'fehler';
  bis: string; eingabe: boolean; adresse?: string; code?: string; fehler?: AnmeldungFehler; hinweis?: 'setup_git';
};
type Laufend = { sicht: Anmeldung; e: Einstellungen; kind?: ChildProcess; scope?: string; frist?: NodeJS.Timeout; gesendet?: boolean };

const FRIST_MS = 15 * 60_000;
const STATUS_FRIST_MS = 10_000;
const MERKE_MS = 10_000;
const FENSTER_SPERRE_MS = 10_000;
const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const MAX_ZEICHEN = 64 * 1024;

// Mit Session-Benutzer plant, baut und prüft dessen eine Claude-Anmeldung; ohne ihn sind es zwei (HOME des Dienstes, Prüfer-Heim).
export const zieleVon = (e: Einstellungen) => ZIELE.filter((z) => !(e.als_benutzer && z === 'claude-bau'));
const mitEingabe = (z: Ziel) => z !== 'github' && z !== 'codex';

// Anmeldeseite je Programm: nur https, genau dieser Host (ohne Port und Zugangsdaten) und dieser Pfad.
const SEITE: Record<PrueferName | 'github', [host: string, pfad: RegExp]> = {
  github: ['https://github.com', /^\/login\/device$/],
  claude: ['https://claude.ai', /^\/oauth\/authorize$/],
  codex: ['https://auth.openai.com', /^\/codex\/device$/],
  agy: ['https://accounts.google.com', /^\/o\/oauth2\//],
};
// Gerätecode: gh auf der Zeile „one-time code“, codex auf einer eigenen Zeile; erst vollständig, wenn danach Leerraum steht.
const GERAETECODE: Partial<Record<Ziel, RegExp>> = {
  github: /one-time code\b[^\n]*?\b([A-Z0-9]{4}-[A-Z0-9]{4})(?=\s)/,
  codex: /^[ \t]*([A-Z0-9]{4}-[A-Z0-9]{4,5})[ \t]*\r?\n/m,
};
// Farb- und Link-Folgen des Terminals.
const ANSI = /\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-9;?]*[ -/]*[@-~]/g;
// Die erste Adresse der Ausgabe muss die erwartete sein; jede andere bricht ab (null). undefined = noch keine vollständige Adresse.
export function leseAusgabe(ziel: Ziel, roh: string): { adresse?: string | null; code?: string } {
  const text = roh.replace(ANSI, '');
  const code = GERAETECODE[ziel]?.exec(text)?.[1];
  const m = /https?:\/\/\S+(?=\s)/i.exec(text);
  if (!m) return { code };
  const [host, pfad] = SEITE[ziel === 'claude-bau' ? 'claude' : ziel];
  try {
    const u = new URL(m[0]);
    if (u.origin === host && !u.username && !u.password && pfad.test(u.pathname)) return { adresse: u.href, code };
  } catch {}
  return { adresse: null, code };
}

// Wo die Programme ihre Anmeldung ablegen (am 26.12. an claude 2.1.355, codex 0.178.0 und agy 1.6.4 gemessen): Ordner im jeweiligen HOME, Dateiname.
const ABLAGE: Record<PrueferName, [ordner: string, datei: RegExp]> = {
  claude: ['.claude', /^\.credentials\.json$/],
  codex: ['.codex', /^auth\.json$/],
  agy: ['.gemini/antigravity-cli', /^antigravity-oauth-token/],
};

// Ohne Bildschirm und mit totem BROWSER öffnet das Programm nicht zusätzlich selbst einen Browser.
const anmeldeUmgebung = (env: NodeJS.ProcessEnv): NodeJS.ProcessEnv => {
  const neu: NodeJS.ProcessEnv = { ...env, BROWSER: '/bin/true' };
  for (const k of ['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_CURRENT_DESKTOP', 'KDE_FULL_SESSION', 'DESKTOP_SESSION']) delete neu[k];
  return neu;
};

export type AnmeldungDeps = {
  konfig: () => Einstellungen; // frisch geladene, geprüfte WORKFLOW
  workflow: string; // ihr Pfad, für den Befehl im Terminalfenster
  modelle: Pick<ReturnType<typeof modellAngebot>, 'angebot' | 'prueferZustand'>;
  gesperrt?: () => boolean; // Werkzeug-Update offen: Es ersetzt das Programm und startet den Dienst neu
  fristMs?: number;
  alsA?: typeof alsA;
  weg?: typeof ALS_A;
  stoppeA?: typeof stoppeScopeA;
  laufFenster?: typeof lauf; // systemctl/systemd-run für das Terminalfenster
};

export function anmeldungen(deps: AnmeldungDeps) {
  const d = { fristMs: FRIST_MS, alsA, weg: ALS_A, stoppeA: stoppeScopeA, laufFenster: lauf, ...deps };
  const ac = new AbortController();
  let laufend: Laufend | null = null;
  let letzte: Anmeldung | null = null;
  const fenster = new Map<Ziel, number>(); // je Ziel bis wann ein weiterer Klick nichts öffnet
  // Zustände 10 s gemerkt, während einer Anmeldung bis zu ihrem Ende: Die Seite fragt dann alle 2 s nach, das startet keine Programme.
  let gemerkt: { bis: number; wert: ReturnType<typeof sammle> } | null = null;

  const dienstEnv = (e: Einstellungen) => ohneToken(gesperrteWorkflowEnvs(e)) as NodeJS.ProcessEnv;
  const frage = (e: Einstellungen, skript: string) =>
    lauf('sh', ['-c', skript], { env: dienstEnv(e), fristMs: STATUS_FRIST_MS, signal: ac.signal }).catch(() => '');

  const fensterWeg = (e: Einstellungen) => ({ lauf: d.laufFenster, env: dienstEnv(e), signal: ac.signal });

  // Nur wahr, wenn sicher keine Anmeldung da ist. Ohne Netz und ohne eine Zugangsdatei zu lesen.
  async function ohneAnmeldung(ziel: Ziel, e: Einstellungen): Promise<boolean> {
    // gh nennt bei verschlossenem Schlüsselbund kein Token, kennt das Konto aber noch: Beides muss fehlen (jeweils genau Exit 1).
    if (ziel === 'github') return (await frage(e, 'gh auth token -h github.com >/dev/null 2>&1; a=$?; gh config get -h github.com user >/dev/null 2>&1; echo "$a $?"')).trim() === '1 1';
    const [ordner, datei] = ABLAGE[ziel === 'claude-bau' ? 'claude' : ziel];
    try {
      const namen = e.als_benutzer
        ? (await helfer<{ eintraege: { name: string }[] }>(e, 'liste', [join(bereich(e).agent, ordner)], undefined, d.weg)).eintraege.map((x) => x.name)
        : readdirSync(ziel === 'claude-bau' ? process.env.CLAUDE_CONFIG_DIR || join(homedir(), ordner) : join(prueferHeim(), ordner));
      return !namen.some((n) => datei.test(n));
    } catch (err) { return (err as NodeJS.ErrnoException).code === 'ENOENT'; }
  }

  const gemeldet = async (ziel: Ziel, e: Einstellungen) => (ziel === 'github' ? zustandAus(await frage(e, statusSkript('gh', 'auth status --hostname github.com')))
    : ziel === 'claude-bau' ? zustandAus(await frage(e, statusSkript('claude', 'auth status')))
      : d.modelle.prueferZustand(ziel, e));
  // Alle Anmeldungen eines Programms, immer frisch: vor und nach seinem Update (werkzeug-update.ts).
  const jeProgramm = (name: PrueferName, e: Einstellungen) => Promise.all(zieleVon(e).filter((z) => z === name || z === `${name}-bau`).map((z) => gemeldet(z, e)));

  async function zustand(ziel: Ziel, e: Einstellungen): Promise<ZielZustand> {
    const z = await gemeldet(ziel, e);
    if (z === 'bereit' || z === 'nicht_installiert') return z;
    return z === 'nicht_angemeldet' && await ohneAnmeldung(ziel, e) ? 'offen' : 'nicht_pruefbar';
  }

  async function sammle(e: Einstellungen) {
    const [ziele, angebot, terminal] = await Promise.all([
      Promise.all(zieleVon(e).map(async (ziel) => ({ ziel, zustand: await zustand(ziel, e) }))),
      d.modelle.angebot(e, ['lokal']),
      terminalDa(fensterWeg(e)),
    ]);
    return { als_benutzer: e.als_benutzer ?? null, ziele, lokal: angebot.lokal, terminal };
  }

  async function lesen() {
    if (!gemerkt || (!laufend && gemerkt.bis <= Date.now())) gemerkt = { bis: Date.now() + MERKE_MS, wert: sammle(d.konfig()) };
    const wert = await gemerkt.wert;
    return { ...wert, anmeldung: laufend?.sicht ?? letzte };
  }

  function aufruf(ziel: Ziel, e: Einstellungen, scope: string): { befehl: string[]; env: NodeJS.ProcessEnv } {
    const env = anmeldeUmgebung(dienstEnv(e));
    // Derselbe Befehl wie im Installer, dazu Host und kein SSH-Schlüssel, damit gh nichts fragt. Das Recht workflow (Push von Dateien unter
    // .github/workflows) fordert gh nur bei der Frage im Terminal von selbst an, ohne Terminal fehlte es (gh 2.101 gemessen).
    if (ziel === 'github') return { befehl: ['gh', 'auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', '--skip-ssh-key', '--scopes', 'workflow'], env };
    if (ziel === 'claude-bau') return { befehl: ['claude', 'auth', 'login'], env };
    if (!e.als_benutzer) {
      const p = prueferAnmeldung(ziel, env);
      return { befehl: ziel === 'codex' ? ['codex', 'login', '--device-auth'] : p.befehl, env: p.env };
    }
    // Als Session-Benutzer in einem eigenen Scope: Der Dienst darf dessen Prozesse nicht selbst beenden. RuntimeMaxSec beendet ihn auch, wenn
    // der Stop ihn verfehlt; den Namen trifft stoppe-scopes.ts. BROWSER geht nur über env, alsA nimmt die Variable nicht an.
    const programm = {
      claude: () => ['claude', 'auth', 'login'],
      codex: () => ['codex', 'login', '--device-auth'],
      agy: () => ['sh', '-c', 'mkdir -p -m 0700 "$HOME/.gemini" && exec "$@"', 'sh', ...agyHuelle(e), 'agy', 'login', '--no-browser'],
    }[ziel]();
    const args = scopeArgs(scope, '/usr/bin/env', ['BROWSER=/bin/true', ...programm]);
    args.splice(args.indexOf('--'), 0, '-p', `RuntimeMaxSec=${FRIST_MS / 1000}`);
    const a = d.alsA(e, 'systemd-run', args, { cwd: '/' });
    return { befehl: [a.befehl, ...a.args], env: {} };
  }

  // Ganze Prozessgruppe und den Scope des Session-Benutzers beenden; danach zeigt die Seite weder Adresse noch Code.
  function beende(a: Laufend) {
    clearTimeout(a.frist);
    const kind = a.kind;
    a.kind = undefined;
    delete a.sicht.adresse;
    delete a.sicht.code;
    if (!kind) return;
    if (kind.pid) try { process.kill(-kind.pid, 'SIGKILL'); } catch {}
    for (const s of [kind.stdin, kind.stdout, kind.stderr]) s?.destroy();
    const { scope } = a;
    if (scope) void Promise.resolve().then(() => d.stoppeA(a.e, scope)).catch(() => {}); // auch ein sofortiger Wurf darf den Dienst nicht beenden
  }
  function schluss(a: Laufend, erg: Pick<Anmeldung, 'phase' | 'fehler' | 'hinweis'>) {
    if (laufend !== a) return;
    beende(a);
    laufend = null;
    gemerkt = null;
    letzte = Object.assign(a.sicht, erg);
  }

  // Programm von selbst zu Ende: Über den Erfolg entscheidet allein die frische Statusabfrage, der Exit-Code nur über die Art des Fehlers.
  async function programmEnde(a: Laufend, code: number | null) {
    if (laufend !== a || !a.kind) return;
    const seiteGezeigt = a.sicht.phase !== 'startet';
    beende(a);
    a.sicht.phase = 'prueft';
    let hinweis: 'setup_git' | undefined;
    if (a.sicht.ziel === 'github' && code === 0) {
      await lauf('gh', ['auth', 'setup-git'], { env: dienstEnv(a.e), fristMs: STATUS_FRIST_MS, signal: ac.signal }).catch(() => { hinweis = 'setup_git'; });
    }
    const z = await zustand(a.sicht.ziel, a.e).catch(() => 'nicht_pruefbar');
    schluss(a, z === 'bereit' ? { phase: 'fertig', hinweis } : { phase: 'fehler', fehler: seiteGezeigt && code !== 0 ? 'abgelehnt' : 'fehler' });
  }

  function starteProgramm(a: Laufend) {
    const { ziel, eingabe } = a.sicht;
    const scope = `dirigent-anmeldung-${ziel}-${Date.now()}`;
    const { befehl: [programm, ...args], env } = aufruf(ziel, a.e, scope);
    if (a.e.als_benutzer && ziel !== 'github') a.scope = scope;
    const kind = spawn(programm, args, { cwd: '/', env, detached: true, stdio: [eingabe ? 'pipe' : 'ignore', 'pipe', 'pipe'] });
    a.kind = kind;
    a.frist = setTimeout(() => schluss(a, { phase: 'fehler', fehler: 'zeitlimit' }), d.fristMs);
    kind.stdin?.on('error', () => {}); // Programm schon zu Ende (EPIPE)
    kind.on('error', () => schluss(a, { phase: 'fehler', fehler: 'fehler' }));
    kind.on('exit', (code) => void programmEnde(a, code));
    // Je Strom ein eigener Puffer, sonst zerschnitte stderr eine Zeile auf stdout. Ist alles gelesen, wird der Rest nur noch verworfen.
    let zeichen = 0;
    const lies = (strom: Readable) => {
      let text = '';
      strom.setEncoding('utf8').on('data', (t: string) => {
        if (laufend !== a || a.sicht.phase !== 'startet') { text = ''; return; }
        text += t;
        const fund = leseAusgabe(ziel, text);
        if ((zeichen += t.length) > MAX_ZEICHEN || fund.adresse === null) return schluss(a, { phase: 'fehler', fehler: 'fehler' });
        if (fund.adresse) a.sicht.adresse = fund.adresse;
        if (fund.code) a.sicht.code = fund.code;
        if (a.sicht.adresse && (a.sicht.code || !GERAETECODE[ziel])) a.sicht.phase = 'wartet';
      });
    };
    lies(kind.stdout!);
    lies(kind.stderr!);
  }

  const feld = (body: unknown, name: string) => (body && typeof body === 'object' ? (body as Record<string, unknown>)[name] : undefined);
  const laufendeVon = (body: unknown): Laufend => {
    if (!laufend || feld(body, 'id') !== laufend.sicht.id) throw new AktionFehler('Diese Anmeldung läuft nicht mehr', 409);
    return laufend;
  };

  async function starten(body: unknown) {
    const e = d.konfig();
    const ziel = zieleVon(e).find((z) => z === feld(body, 'ziel'));
    if (!ziel) throw new AktionFehler('Unbekanntes Ziel', 400);
    if (laufend || ac.signal.aborted || d.gesperrt?.()) throw new AktionFehler('Es läuft schon eine Anmeldung oder ein Update', 409);
    // Sofort belegt, noch vor der Abfrage: Ein zweiter Klick startet nichts.
    const a: Laufend = { e, sicht: { id: randomBytes(16).toString('hex'), ziel, phase: 'startet', bis: new Date(Date.now() + d.fristMs).toISOString(), eingabe: mitEingabe(ziel) } };
    laufend = a;
    try {
      // ponytail: Wer sich danach noch im Terminal anmeldet, während diese Anmeldung offen ist, dessen Anmeldung ersetzt das Programm.
      if (await zustand(ziel, e) !== 'offen') throw new AktionFehler('Hier liegt schon eine Anmeldung, oder ihr Zustand ist nicht prüfbar', 409);
      if (laufend !== a) throw new AktionFehler('Anmeldung abgebrochen', 409); // Abbruch oder Dienst-Ende während der Abfrage
      starteProgramm(a);
    } catch (err) {
      if (laufend === a) laufend = null;
      gemerkt = null;
      throw err;
    }
    return { anmeldung: a.sicht };
  }

  async function code(body: unknown) {
    const a = laufendeVon(body);
    const wert = feld(body, 'code');
    if (!a.sicht.eingabe || a.sicht.phase !== 'wartet' || a.gesendet || !a.kind?.stdin) throw new AktionFehler('Diese Anmeldung erwartet keinen Code', 409);
    if (typeof wert !== 'string' || !/^[\x20-\x7e]{1,4096}$/.test(wert)) throw new AktionFehler('Code ungültig', 400);
    a.gesendet = true;
    a.sicht.phase = 'prueft';
    delete a.sicht.adresse;
    a.kind.stdin.write(`${wert}\n`); // stdin bleibt offen: Ein Ende der Eingabe werten die Programme als Abbruch
    return { anmeldung: a.sicht };
  }

  async function abbrechen(body: unknown) {
    const a = laufendeVon(body);
    schluss(a, { phase: 'fehler', fehler: 'abgebrochen' });
    return { anmeldung: a.sicht };
  }

  // Öffnet nur das Fenster (`dirigent anmelden`, anmelden-cli.ts): keine Ausgabe, kein Warten auf das Ende. Aus der Anfrage kommt allein die
  // Wahl eines festen Ziels.
  async function terminal(body: unknown) {
    const e = d.konfig();
    const ziel = zieleVon(e).find((z) => z === feld(body, 'ziel'));
    if (!ziel) throw new AktionFehler('Unbekanntes Ziel', 400);
    if ((fenster.get(ziel) ?? 0) > Date.now() || laufend?.sicht.ziel === ziel || d.gesperrt?.()) throw new AktionFehler('Dafür ist schon ein Fenster, eine Anmeldung oder ein Update offen', 409);
    fenster.set(ziel, Date.now() + FENSTER_SPERRE_MS);
    try {
      if (!(await terminalDa(fensterWeg(e)))) throw new Error('keine grafische Sitzung');
      await oeffneTerminal(`dirigent-anmelden-${ziel}`, [process.execPath, MAIN, 'anmelden', ziel, resolve(d.workflow), '--fenster'], fensterWeg(e));
    } catch {
      fenster.delete(ziel);
      throw new AktionFehler('Fenster lässt sich nicht öffnen oder ist schon offen', 409);
    }
    gemerkt = null; // danach zeigt „Neu prüfen“ den neuen Zustand
    return { geoeffnet: ziel };
  }

  // Ende des Dienstes: synchron, wie modellAngebot().brichAb().
  function brichAb() {
    ac.abort();
    if (laufend) beende(laufend);
    laufend = null;
  }

  return { lesen, starten, code, abbrechen, terminal, jeProgramm, laeuft: () => !!laufend, brichAb };
}
