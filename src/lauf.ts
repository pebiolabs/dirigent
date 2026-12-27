import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as warte } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { befehl as rufe, ohneToken } from './prozess.ts';
import { exportVon, pfade } from './arbeitsplatz.ts';
import { aktuellerHash, alsA, bereich, cgroupA, codeVon, nodeVon, pruefeCgroup, spiegele, stoppeScopeA, systemProgramm, teileEnv, uidVon } from './als-benutzer.ts';
import { basisZweig, rollenVon, ticketMuster, type Einstellungen, type PlanerAnbieter } from './config.ts';
import { bereinigeLimitInfo, fuegeFensterEin } from './limit.ts';
import { taetigkeitVon, type Taetigkeit } from './taetigkeit.ts';

export type LimitInfo = {
  status: string;
  limitTyp: string | null;
  resetsAtMs: number | null; // NUR gesetzt, wenn die CLI resetsAt numerisch geliefert hat — NIE Fallback!
  auslastung: number | null; // NUR gesetzt, wenn die CLI utilization numerisch geliefert hat — NIE geschätzt!
  beobachtetAm: number;
};

export type Lauf = {
  ticket: string; pid: number; start: number; letzteAktivitaet: number; letztesWerkzeug: string; taetigkeit: Taetigkeit | null; tokens: number; cacheTokens: number;
  anbieter: PlanerAnbieter; modell: string; effort: string | null; sessionId: string | null;
  kostenUsd: number | null; kostenJeModell: Record<string, number> | null; cliDauerMs: number | null; cliApiDauerMs: number | null;
  hatNutzung: boolean; hatCache: boolean; nutzungVollstaendig: boolean;
  limitInfo: LimitInfo | null; limitFenster: Map<string, LimitInfo>; limitResetBekannt: boolean;
  limitBis: number | null; fehlerText: string; maxRunden: boolean; ende: Promise<number | null>; beendet: boolean; beende(): void;
  scope: string | null; ramPeakGb: number | null; swapPeakGb: number | null; // null: ohne Scope nicht gemessen
};

// Spitzen einer cgroup (Verzeichnis unter /sys/fs/cgroup) in GB; der Höchstwert bleibt, auch wenn die cgroup schon weg ist.
export function miss(cg: string, l: Pick<Lauf, 'ramPeakGb' | 'swapPeakGb'>) {
  const lies = (f: string) => { try { return Number(readFileSync(join(cg, f), 'utf8')) / 1e9; } catch { return null; } };
  const ram = lies('memory.peak');
  const swap = lies('memory.swap.peak');
  if (ram !== null) l.ramPeakGb = Math.max(l.ramPeakGb ?? 0, ram);
  if (swap !== null) l.swapPeakGb = Math.max(l.swapPeakGb ?? 0, swap);
}

// cgroup-Verzeichnis eines Prozesses, sobald er in der Scope-Unit steht (vorher null).
function scopeCgroup(pid: number | undefined, scope: string) {
  try {
    const pfad = readFileSync(`/proc/${pid}/cgroup`, 'utf8').trim().split('::')[1] ?? '';
    return pfad.endsWith(`/${scope}.scope`) ? `/sys/fs/cgroup${pfad}` : null;
  } catch { return null; }
}

// Prozesse direkt in einer cgroup als „name (pid)“, höchstens 10. Den Namen wählt der Prozess selbst: nur harmlose Zeichen bleiben.
export function prozesseIn(cg: string): string[] {
  try {
    return readFileSync(join(cg, 'cgroup.procs'), 'utf8').split('\n').filter((p) => /^\d+$/.test(p)).slice(0, 10).map((pid) => {
      let name = '?';
      try { name = readFileSync(`/proc/${pid}/comm`, 'utf8').trim().replace(/[^\w.+-]/g, '_'); } catch {}
      return `${name} (${pid})`;
    });
  } catch { return []; }
}

// Prozesse eines Scopes (mit oder ohne Endung .scope), auch aus einem früheren dirigent-Prozess; nicht lesbar = leere Liste.
export async function scopeProzesse(e: Einstellungen, scope: string): Promise<string[]> {
  const name = scope.replace(/\.scope$/, '');
  try {
    const cg = e.als_benutzer
      ? await cgroupA(e, name)
      : pruefeCgroup((await rufe('systemctl', ['--user', 'show', '-p', 'ControlGroup', '--value', '--', `${name}.scope`], process.cwd(), 10_000)).trim(), process.getuid!(), name);
    return cg ? prozesseIn(cg) : [];
  } catch { return []; }
}

// Nach dem Ende einer Session ihren Scope stoppen: Was sie im Hintergrund gestartet hat (eigene Sitzung, Daemon), hielte ihn sonst am Leben
// und sperrte das Ticket. Nur ein Scope, in dem unser Kind nachweislich stand oder der leer ist (Aufruf unten), und nur sein voller Name, nie ein Präfix:
// ein später Stopp trifft keinen Folgelauf desselben Tickets.
// Wirft nie und dauert höchstens 10 s; was dann noch läuft, beendet systemd nach seiner Frist oder schritt3 meldet es als Waise.
const STOPP_FRIST_MS = 10_000;
async function raeumeScope(ticket: string, scope: string, stoppe: () => Promise<unknown>) {
  let uhr: NodeJS.Timeout | undefined;
  try {
    await Promise.race([stoppe(), new Promise((_, nein) => { uhr = setTimeout(() => nein(new Error(`Timeout nach ${STOPP_FRIST_MS} ms`)), STOPP_FRIST_MS); })]);
  } catch (err) {
    // Exit 5 = Unit nicht geladen: der Normalfall, ein leerer Scope ist schon weg.
    if (!/\(Exit 5\)/.test((err as Error).message)) console.error(`[${ticket}] Stop ${scope}: ${(err as Error).message}`);
  } finally { clearTimeout(uhr); }
}

// Aktiv ohne einen einzigen Prozess? Stirbt das Kind, während systemd den Scope gerade anlegt, meldet niemand das Leerwerden und der Scope bliebe
// für immer aktiv (gemessen: rund 5 von 100 sofort beendeten Läufen). Ein leerer Scope gehört niemandem mehr: ihn zu stoppen trifft auch bei
// Namensgleichheit keinen fremden Lauf. Fehler oder Frist (2 s) = nein.
// ponytail: eine Abfrage ohne Nachfassen; in 1200 sofort beendeten Läufen kam sie nie zu früh.
async function istLeererScope(scope: string, systemctl: string) {
  try {
    const stand = (await rufe(systemctl, ['--user', 'show', '-p', 'ActiveState', '-p', 'TasksCurrent', '--', `${scope}.scope`], process.cwd(), 2_000)).split('\n');
    return stand.includes('ActiveState=active') && stand.includes('TasksCurrent=0');
  } catch { return false; }
}

// Probe: null = systemd-run --user --scope nutzbar, sonst der Grund (erste Zeile der Fehlermeldung).
function scopeProbe(befehl = 'systemd-run'): string | null {
  try {
    execFileSync(befehl, ['--user', '--scope', '--quiet', '--collect', 'true'], { stdio: 'ignore', timeout: 10_000, killSignal: 'SIGKILL' });
    return null;
  } catch (err) {
    return (err as Error).message.split('\n')[0];
  }
}

// Je Start geprüft: fehlt systemd-run oder erreicht es den User-Manager nicht, startet die Session wie bisher ohne Scope.
let gewarnt = false;
function scopeGeht(befehl: string) {
  const grund = scopeProbe(befehl);
  if (grund === null) return true;
  if (!gewarnt) console.error(`Warnung: ${befehl} nicht nutzbar (${grund}), Sessions starten ohne Scope und ohne RAM-Messung`);
  gewarnt = true;
  return false;
}

const DIRIGENT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));

// Docker-Sperre: Die Session läuft in bwrap mit eigenem Mount-Namespace, darin liegt /dev/null über dem Docker-Socket
// (/var/run ist ein Symlink auf /run). Sonst bleibt alles gleich: ganzes Dateisystem, Netz, PIDs, Prozessgruppe.
// Fehlt der Socket, gibt es nichts zu sperren; das --bind fällt weg, weil bwrap sonst am fehlenden Ziel scheitert.
// bwrap reicht keine Signale weiter; beendet wird wie bisher über die Prozessgruppe (beende()) bzw. den Scope (ExecStopPost).
// Bewusst ohne --die-with-parent: gemessen 07.12.2026 (bwrap 0.11.1) beendet es nur bwrap, nicht den Befehl darin.
export const DOCKER_SOCK = '/run/docker.sock';
// ssh in der Hülle: bwrap bildet nur die eigene uid ab, root-Dateien erscheinen als 65534. ssh lehnt dann die eingebundenen
// Dateien unter /etc/ssh/ssh_config.d ab („Bad owner or permissions“) und git fetch/push über SSH scheitert. Ein leeres tmpfs
// darüber gehört dem Benutzer; dort liegt nur der systemd-ssh-proxy für lokale Maschinen, den keine Session braucht.
export const SSH_CONF_D = '/etc/ssh/ssh_config.d';
export type Isolation = { dirigentDir?: string; worktrees?: string; ticket?: string; zustand?: string };
export function mitDockerSperre(befehl: string, args: string[], sockDa = existsSync(DOCKER_SOCK), sshDa = existsSync(SSH_CONF_D), iso?: Isolation): [string, string[]] {
  const extra: string[] = [];
  if (iso?.dirigentDir && existsSync(iso.dirigentDir)) {
    extra.push('--ro-bind', iso.dirigentDir, iso.dirigentDir);
  }
  if (iso?.worktrees && iso?.ticket && existsSync(iso.worktrees)) {
    // Phasen und geprüfte Pläne gehören dem Dienst.
    const intern = join(iso.worktrees, '.dirigent');
    if (existsSync(intern)) extra.push('--tmpfs', intern);
    // Eigener Dienst-Zustand nur lesbar: claude liest dort die Hook-Konfiguration (settings.json).
    if (iso.zustand && existsSync(iso.zustand)) extra.push('--ro-bind', iso.zustand, iso.zustand);
    // Projekt-Kürzel aus der eigenen Ticket-ID (PROJ-12 → PROJ).
    const muster = ticketMuster(iso.ticket.replace(/-\d+$/, ''));
    try {
      const entries = readdirSync(iso.worktrees, { withFileTypes: true });
      for (const d of entries) {
        if (d.isDirectory() && muster.test(d.name.replace(/\.ablage$/, '')) && d.name !== iso.ticket && d.name !== `${iso.ticket}.ablage`) {
          extra.push('--tmpfs', join(iso.worktrees, d.name));
        }
      }
    } catch {}
    for (const f of ['verbrauch.jsonl', 'pause-bis']) {
      const p = join(iso.worktrees, f);
      if (existsSync(p)) {
        extra.push('--ro-bind', p, p);
      }
    }
  }
  return ['bwrap', ['--dev-bind', '/', '/', ...(sockDa ? ['--bind', '/dev/null', DOCKER_SOCK] : []), ...(sshDa ? ['--tmpfs', SSH_CONF_D] : []), ...extra, '--', befehl, ...args]];
}

// isolation = "streng": System nur lesend (--ro-bind / /), /tmp und HOME leere tmpfs, der worktrees-Ordner ebenso. Darin nur lesend
// die Werkzeuge (HOME_LESEN, dirigent selbst, eigener Dienst-Zustand), beschreibbar Login-/Cache-Ordner (HOME_SCHREIBEN), frei
// (Zweitmeinungs-Logins, isolation_pfade), das gemeinsame .git des Repos (ohne config und hooks: die liefen sonst bei git-Aufrufen
// des Dienstes außerhalb der Hülle), eigener Worktree und eigene Ablage. Alles andere in HOME (~/.ssh, ~/.config/dirigent, …) fehlt.
// Docker-Socket wie bei der Docker-Sperre überdeckt, ebenso /run/user/<uid> (D-Bus des Benutzers, systemd-run --user): die Zweitmeinung
// startet nicht mehr die Session, sondern der Dienst (bin/zweitmeinung.sh schreibt nur eine Anfrage in die Ablage, zweitmeinung-dienst.ts).
// ponytail: feste Ordnerlisten für claude/gh/pnpm/npm/nvm; andere Werkzeuge über isolation_pfade.
export const HOME_LESEN = ['.local', '.nvm', '.gitconfig', '.config/git', '.npmrc'];
export const HOME_SCHREIBEN = ['.claude', '.claude.json', '.cache', '.npm', '.local/share/pnpm', '.config/gh'];
// bwrap hängt in der Reihenfolge der Argumente ein. Darum gehört dieses tmpfs über worktrees HINTER alle Binds, die worktrees
// enthalten können (z. B. ~/.local, wenn worktrees darunter liegt; sonst wären Dienst-Zustand, Schlüssel und fremde Tickets
// wieder sichtbar). Binds, deren Ziel unter (oder auf) worktrees liegt, werden danach in derselben Art erneut eingehängt
// (frei/isolation_pfade, dirigentDir, gemeinsames .git, Git-Metadaten des Prüfers). binds: nur Tripel [art, quelle, ziel].
// ungeprueft (als_benutzer): worktrees liegt in A's Bereich, den der Dienst nicht prüfen kann; fehlt der Ordner, scheitert bwrap (kein Start).
// ponytail: einen Symlink an seiner Stelle kann nur A selbst anlegen, und alles darunter gehört ohnehin A.
export function verdeckeWorktrees(worktrees: string | undefined, binds: string[], ungeprueft = false): string[] {
  if (!worktrees || (!ungeprueft && !existsSync(worktrees))) return [];
  // Über einen Symlink verdeckte das tmpfs nur den Link, der echte Ordner bliebe über --ro-bind / / lesbar. Lieber abweisen als
  // halb verdecken. ponytail: gilt auch für ein verlinktes HOME darüber; Abhilfe ist der echte Pfad in WORKFLOW.md (worktrees).
  const w = resolve(worktrees);
  if (!ungeprueft && realpathSync(w) !== w) throw new Error(`worktrees ${worktrees} führt über einen Symlink (echt: ${realpathSync(w)}); für die Hülle den echten Pfad in WORKFLOW.md eintragen`);
  // ponytail: Ziele werden lexikalisch verglichen. Ein Bind über einen Symlink außerhalb von worktrees, dessen echtes Ziel darunter liegt,
  // wird nicht erneut eingehängt und fehlt danach (nur Funktion, kein Leck). Abhilfe: echten Pfad in isolation_pfade eintragen.
  const darunter: string[] = [];
  for (let i = 0; i + 2 < binds.length; i += 3) {
    const ziel = resolve(binds[i + 2]);
    if (ziel === w || ziel.startsWith(w + sep)) darunter.push(binds[i], binds[i + 1], binds[i + 2]);
  }
  return ['--tmpfs', w, ...darunter];
}

// gitDir: gemeinsames Git-Verzeichnis der Worktrees; fehlt bei als_benutzer (der Ticket-Ordner ist ein eigener Klon mit eigenem .git).
// try (als_benutzer): A's Pfade kann der Dienst nicht prüfen; bwrap bindet sie mit --bind-try/--ro-bind-try nur, wenn A sie sieht.
// schreiben: beschreibbare Ordner in HOME (Standard HOME_SCHREIBEN); als A ohne .config/gh (A hat keinen GitHub-Zugang, alte Logins bleiben unsichtbar).
export type Streng = { home: string; worktrees: string; dirigentDir: string; gitDir?: string; frei: string[]; worktree?: string; ablage?: string; zustand?: string; try?: boolean; uid?: number; schreiben?: string[] };
export function mitStrengerHuelle(befehl: string, args: string[], s: Streng, sockDa = existsSync(DOCKER_SOCK), sshDa = existsSync(SSH_CONF_D)): [string, string[]] {
  const bind = (art: string) => (p?: string) => (!p ? [] : s.try ? [`${art}-try`, p, p] : existsSync(p) ? [art, p, p] : []);
  const imHome = (l: string[]) => l.map((p) => join(s.home, p));
  const binds = [
    ...[...imHome(HOME_LESEN), s.dirigentDir].flatMap(bind('--ro-bind')),
    ...[...imHome(s.schreiben ?? HOME_SCHREIBEN), ...s.frei, s.gitDir].flatMap(bind('--bind')),
  ];
  // D-Bus des Benutzers verdeckt (die Session startet nichts außerhalb der Hülle). Als A ungeprüft (try): der Ordner gehört A und fehlt nur,
  // wenn dessen User-Manager fehlt, dann scheitert ohnehin der Scope.
  const runUser = s.uid !== undefined && (s.try || existsSync(`/run/user/${s.uid}`)) ? ['--tmpfs', `/run/user/${s.uid}`] : [];
  return ['bwrap', [
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
    ...(sockDa ? ['--bind', '/dev/null', DOCKER_SOCK] : []), ...(sshDa ? ['--tmpfs', SSH_CONF_D] : []), ...runUser,
    '--tmpfs', s.home, ...binds, ...verdeckeWorktrees(s.worktrees, binds, s.try),
    ...[s.worktree, s.ablage].flatMap(bind('--bind')),
    ...[s.gitDir && join(s.gitDir, 'config'), s.gitDir && join(s.gitDir, 'hooks'), s.zustand].flatMap(bind('--ro-bind')),
    '--', befehl, ...args,
  ]];
}

// Hülle nach WORKFLOW.md (isolation); ohne ticket für den Selbsttest beim Start. hash: Code-Stand der Session (nur als_benutzer).
export function huelle(e: Einstellungen, ticket: string | undefined, befehl: string, args: string[], hash?: string): [string, string[]] {
  const p = ticket ? pfade(e, ticket) : undefined;
  if (e.isolation !== 'streng') return mitDockerSperre(befehl, args, undefined, undefined, p ? { dirigentDir: DIRIGENT_DIR, worktrees: e.worktrees, ticket, zustand: p.zustand } : undefined);
  const r = rollenVon(e);
  const anbieter = new Set<string>([r.planer.anbieter, r.bauer.anbieter, ...(r.pruefer ? [r.pruefer.anbieter] : []), ...r.zweitmeinung.map((x) => x.name)]);
  // Die Session bzw. ein Prüfer (bin/zweitmeinung.sh) braucht die Logins der konfigurierten Anbieter.
  const freiIn = (home: string) => [...(anbieter.has('codex') ? ['.codex'] : []), ...(anbieter.has('agy') ? ['.gemini'] : [])].map((d) => join(home, d));
  // Als A: HOME = agent/, Worktrees unter agent/worktrees, dirigent aus code/<hash>, .git im Ticket-Ordner selbst
  // (eigener Klon; kein Prozess außerhalb der Hülle führt darauf git aus), Zustand nur als Export.
  if (e.als_benutzer) {
    const { agent } = bereich(e);
    const [b, a] = mitStrengerHuelle(befehl, args, {
      home: agent, worktrees: join(agent, 'worktrees'), dirigentDir: codeVon(e, hash), frei: [...freiIn(agent), ...(e.isolation_pfade ?? [])],
      worktree: p?.worktree, ablage: p?.ablage, zustand: ticket ? exportVon(e, ticket) : undefined, try: true, uid: uidVon(e.als_benutzer),
      schreiben: HOME_SCHREIBEN.filter((d) => d !== '.config/gh'),
    });
    return [systemProgramm(b), a]; // als A absolut aus den Systemordnern (A's ~/.local/bin kann bwrap nicht überlagern)
  }
  const frei = freiIn(homedir());
  return mitStrengerHuelle(befehl, args, {
    home: homedir(), worktrees: e.worktrees, dirigentDir: DIRIGENT_DIR, gitDir: join(e.repo, '.git'), frei: [...frei, ...(e.isolation_pfade ?? [])],
    worktree: p?.worktree, ablage: p?.ablage, zustand: p?.zustand, uid: typeof process.getuid === 'function' ? process.getuid() : undefined,
  });
}

export type EvalHuelleOpts = {
  home: string;
  uid?: number;
  worktrees: string;
  dirigentDir: string;
  worktree: string;
  ablage: string;
  zustand: string;
  readonly: boolean;
  anbieter: string;
  mitPaketCaches?: boolean;
  evalHeim?: string;
};

const GEMINI_SKIP = new Set(['conversations', 'brain', 'scratch', 'crashes', 'cache', 'log', 'cli.log', 'history.jsonl']);

// Erzeugt ein frisches, pro Eval-Lauf isoliertes Anbieter-Verzeichnis (nur Auth-Dateien, keine Session-/History-Reste).
export function bereiteEvalHeim(home: string, anbieter: string, zielHeim: string) {
  mkdirSync(zielHeim, { recursive: true });
  const kopiereWennDa = (rel: string) => {
    const src = join(home, rel);
    const dst = join(zielHeim, rel);
    if (!existsSync(src)) return;
    mkdirSync(dirname(dst), { recursive: true });
    cpSync(src, dst, { recursive: true });
  };
  if (anbieter === 'claude') {
    mkdirSync(join(zielHeim, '.claude'), { recursive: true });
    for (const rel of ['.claude/.credentials.json', '.claude/policy-limits.json', '.claude/policy-limits.json.signature.json', '.claude/policy-limits.json.stamp.json', '.claude.json']) {
      kopiereWennDa(rel);
    }
    if (!existsSync(join(zielHeim, '.claude.json'))) writeFileSync(join(zielHeim, '.claude.json'), '{}\n');
  } else if (anbieter === 'codex') {
    mkdirSync(join(zielHeim, '.codex'), { recursive: true });
    for (const rel of ['.codex/auth.json', '.codex/config.toml']) {
      kopiereWennDa(rel);
    }
  } else if (anbieter === 'agy') {
    const src = join(home, '.gemini');
    const dst = join(zielHeim, '.gemini');
    mkdirSync(dst, { recursive: true });
    if (existsSync(src)) {
      cpSync(src, dst, {
        recursive: true,
        filter: (p) => {
          const name = p.split('/').at(-1) ?? '';
          return !GEMINI_SKIP.has(name) && !name.startsWith('conversation_summaries.db');
        },
      });
    }
  }
}

// Strenge Eval-Hülle: immer bwrap mit --unshare-pid, ohne ~/.config/gh, ohne isolation_pfade, mit /run/user/<uid> tmpfs.
// Bei plan (readonly = true) ist der gesamte Worktree inkl. .git nur lesend; nur ablage bleibt beschreibbar.
export function mitEvalHuelle(
  befehl: string,
  args: string[],
  o: EvalHuelleOpts,
  sockDa = existsSync(DOCKER_SOCK),
  sshDa = existsSync(SSH_CONF_D),
): [string, string[]] {
  const bind = (art: string) => (p?: string) => (p && existsSync(p) ? [art, p, p] : []);
  const imHome = (l: string[]) => l.map((p) => join(o.home, p));
  const anbieterPfade: string[] = [];
  if (o.anbieter === 'claude') anbieterPfade.push('.claude', '.claude.json');
  else if (o.anbieter === 'codex') anbieterPfade.push('.codex');
  else if (o.anbieter === 'agy') anbieterPfade.push('.gemini');
  const anbieterBinds = anbieterPfade.flatMap((rel) => {
    const src = join(o.evalHeim ?? o.home, rel);
    return existsSync(src) ? ['--bind', src, join(o.home, rel)] : [];
  });
  const cachePfade = o.mitPaketCaches ? ['.cache', '.npm', '.local/share/pnpm'] : [];
  const runUser = o.uid !== undefined ? `/run/user/${o.uid}` : '';
  const gitDir = join(o.worktree, '.git');
  const binds = [
    ...[...imHome(HOME_LESEN), o.dirigentDir, o.zustand].flatMap(bind('--ro-bind')),
    ...anbieterBinds,
    ...imHome(cachePfade).flatMap(bind('--bind')),
  ];
  return ['bwrap', [
    '--unshare-pid', '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
    ...(sockDa ? ['--bind', '/dev/null', DOCKER_SOCK] : []),
    ...(sshDa ? ['--tmpfs', SSH_CONF_D] : []),
    ...(runUser && existsSync(runUser) ? ['--tmpfs', runUser] : []),
    '--tmpfs', o.home, ...binds, ...verdeckeWorktrees(o.worktrees, binds),
    ...(o.readonly
      ? [...bind('--ro-bind')(o.worktree), ...bind('--bind')(o.ablage)]
      : [
          ...bind('--bind')(o.worktree),
          ...bind('--bind')(o.ablage),
          ...[join(gitDir, 'config'), join(gitDir, 'hooks')].flatMap(bind('--ro-bind')),
        ]),
    '--', befehl, ...args,
  ]];
}

// Fail-closed-Probe für Evals: prüft, ob bwrap mit Eval-Hülle funktioniert und DOCKER_SOCK gesperrt ist.
export function pruefeEvalHuelle(
  fuehreAus = (b: string, a: string[]) => { execFileSync(b, a, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10_000, killSignal: 'SIGKILL', env: ohneToken() }); },
  home = homedir(),
  uid = typeof process.getuid === 'function' ? process.getuid() : undefined,
): string | null {
  const [b, a] = mitEvalHuelle('sh', ['-c', `test ! -S ${DOCKER_SOCK}`], {
    home,
    uid,
    worktrees: '/nonexistent-eval-wt',
    dirigentDir: DIRIGENT_DIR,
    worktree: '/nonexistent-eval-repo',
    ablage: '/nonexistent-eval-ablage',
    zustand: '/nonexistent-eval-zustand',
    readonly: true,
    anbieter: 'lokal',
  });
  try {
    fuehreAus(b, a);
    return null;
  } catch (err) {
    return `Eval-Hülle (bwrap) wirkt nicht: \`${[b, ...a].join(' ')}\` scheitert (${(err as Error).message.split('\n')[0]}).`;
  }
}

// Selbsttest beim Start: in der Hülle darf DOCKER_SOCK kein Socket sein. null = gesperrt, sonst der Grund.
// Bei als_benutzer läuft die Hülle als A (wie die Sessions), aus / und mit leerer Umgebung für sudo.
export function pruefeDockerSperre(fuehreAus = (b: string, a: string[]) => { execFileSync(b, a, { stdio: ['ignore', 'ignore', 'pipe'], timeout: 10_000, killSignal: 'SIGKILL', ...(b === '/usr/bin/sudo' ? { cwd: '/', env: {} } : { env: ohneToken() }) }); }, e?: Einstellungen): string | null {
  const test = ['-c', `test ! -S ${DOCKER_SOCK}`];
  let [b, a] = e ? huelle(e, undefined, 'sh', test) : mitDockerSperre('sh', test);
  if (e?.als_benutzer) ({ befehl: b, args: a } = alsA(e, b, a));
  try {
    fuehreAus(b, a);
    return null;
  } catch (err) {
    return `Docker-Sperre wirkt nicht, keine Sessions: \`${[b, ...a].join(' ')}\` scheitert (${(err as Error).message.split('\n')[0]}). bwrap installiert und unprivilegierte User-Namespaces erlaubt?`;
  }
}

const HOOK = fileURLToPath(new URL('./hook.ts', import.meta.url));
// Alles, was hook.ts aus der Umgebung liest. Steht vollständig unter env in --settings, inaktive leer: ein Eintrag dort schlägt denselben Namen
// aus Projekt-, lokalen und Benutzer-Einstellungen, ein fehlender nicht (gemessen 22.12.2026 mit Claude Code 2.1.354). Test: Abgleich mit hook.ts.
export const HOOK_ENV = ['DIRIGENT_TICKET', 'DIRIGENT_WORKTREE', 'DIRIGENT_ABLAGE', 'DIRIGENT_FREIGABE', 'DIRIGENT_BASIS', 'DIRIGENT_STOPPZONEN',
  'DIRIGENT_STUFE', 'DIRIGENT_BEREICHE', 'DIRIGENT_WORKFLOWS', 'DIRIGENT_OHNE_PUSH', 'DIRIGENT_EVAL', 'DIRIGENT_EVAL_READONLY'] as const;
// Über der Summe der Git-Fristen eines Hook-Aufrufs (7 × 15 s: Zonen 1, Arbeitsbaum 2, Push-Prüfung 4), damit der Hook selbst mit klarer Meldung
// sperrt, bevor Claude ihn abbricht. Gemessen 22.12.2026 nur lokal (erzeugtes Repo, origin auf derselben Platte, ohne Netz): p95 höchstens 66 ms.
// Wie lange git fetch über das Netz braucht, ist nicht gemessen; dafür gilt seine Frist von 15 s. Ohne Angabe wären es 600 s.
export const HOOK_FRIST_S = 120;
const PLANER_LAUF = fileURLToPath(new URL('./planer-lauf.ts', import.meta.url));
type Nutzung = Record<string, { inputTokens?: number; outputTokens?: number; cacheCreationInputTokens?: number; cacheReadInputTokens?: number; costUSD?: number }>;
// Cache-Lesungen zählen nicht: Sie wiederholen den Kontext je Runde und wären ein Vielfaches der übrigen Token.
const summe = (n: Nutzung = {}) => Object.values(n).reduce((s, m) => s + (m.inputTokens ?? 0) + (m.outputTokens ?? 0) + (m.cacheCreationInputTokens ?? 0), 0);
// Darum getrennt gezählt: zeigt, wie groß der Kontext je Runde ist (Wirkung von kompakt_fenster).
const cacheSumme = (n: Nutzung = {}) => Object.values(n).reduce((s, m) => s + (m.cacheReadInputTokens ?? 0), 0);

export function scopeArgs(scope: string, huelle: string, huellenArgs: string[], ramHighGb?: number): string[] {
  const grenze = ramHighGb && ramHighGb > 0 ? ['-p', `MemoryHigh=${Math.round(ramHighGb * 1e9)}`] : [];
  return ['--user', '--scope', '--quiet', '--collect', `--unit=${scope}`, ...grenze, '--', huelle, ...huellenArgs];
}

// Zwischenspeicher von Node für übersetzte Dateien (NODE_COMPILE_CACHE). Node bildet den Schlüssel aus dem vollen Pfad: an einem zentralen Ort
// bliebe der Anteil jedes entfernten Worktrees liegen. Prozesse, die Code des Tickets ausführen, schreiben darum in die Ablage (in beiden Hüllen
// beschreibbar, außerhalb von git); entschlacke und raeumeAb löschen den Ordner. Nur wenn der Dienst die Variable selbst hat, sonst leer.
// Als A (als_benutzer) nicht: A erbt sie nicht. Prozesse, die der Dienst selbst startet (Zweitmeinung), behalten seinen Ort. Dirigents eigener
// Planer-Worker (planer-lauf.ts) bekommt dagegen den Ticket-Ort; gewollt, er läuft im Kontext der Session. Ebenso Eval-Sessions; der Aufbau
// von Evals (eval.ts) schreibt weiter an den Ort des Dienstes.
export const nodeCache = (ablage: string): Record<string, string> => (process.env.NODE_COMPILE_CACHE ? { NODE_COMPILE_CACHE: join(ablage, '.node-cache') } : {});

export function starteLauf(o: { e: Einstellungen; ticket: string; modell: string; prompt: string; fortsetzen: boolean; freigaben: string[]; anbieter?: PlanerAnbieter; rolleModell?: string; effort?: string; rolleUrl?: string; apiKeyEnv?: string; zweitmeinungEnvs?: string[]; sperreEnv?: string[]; claude?: string[]; codex?: string[]; planerLauf?: string[]; env?: Record<string, string>; systemdRun?: string; systemctl?: string; ramHighGb?: number; scopePraefix?: string; evalModus?: { readonly?: boolean; ohneZweitmeinung?: boolean }; zweitmeinung?: { takt(): void; stopp(): void } }): Lauf {
  const { worktree, ablage, zustand } = pfade(o.e, o.ticket);
  mkdirSync(zustand, { recursive: true });
  // als_benutzer: Session als A, festgelegt auf den Code-Stand beim Start (code/<hash>); Hook, Planer und Hülle nehmen diesen Stand.
  if (o.e.als_benutzer && o.evalModus) throw new Error('Evals laufen nicht mit session_benutzer');
  const hash = o.e.als_benutzer ? aktuellerHash(o.e) : undefined;
  const code = hash && codeVon(o.e, hash);
  const anbieter: PlanerAnbieter = o.anbieter ?? 'claude';
  const effort = o.effort ?? o.env?.CLAUDE_CODE_EFFORT_LEVEL ?? null;
  // EINE Umgebung für beides: Prozessumgebung des Laufs und env in --settings (HOOK_ENV). Nur Claude hat den Hook, nur dort die neutralen Werte.
  const webhookEnv = o.e.benachrichtigung?.webhook_token_env;
  const zusatz: Record<string, string> = {
    ...(anbieter === 'claude' ? Object.fromEntries(HOOK_ENV.map((k) => [k, ''])) : {}),
    // Wer prüft, steht in WORKFLOW.md: Ein advisorModel aus den persönlichen Einstellungen des Betreibers hinge sonst an jeder Session.
    // Schaltet nur dieses Werkzeug ab; Subagenten mit demselben Modell (Ersatz-Zweitmeinung) laufen weiter (gemessen mit 2.1.355).
    ...(anbieter === 'claude' ? { CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1' } : {}),
    ...(anbieter === 'claude' && o.e.kompakt_fenster ? { CLAUDE_CODE_AUTO_COMPACT_WINDOW: String(o.e.kompakt_fenster) } : {}),
    ...o.env,
    ...(anbieter === 'claude' && o.effort && !o.env?.CLAUDE_CODE_EFFORT_LEVEL ? { CLAUDE_CODE_EFFORT_LEVEL: o.effort } : {}),
    ...(o.evalModus ? { DIRIGENT_EVAL: '1', ...(o.evalModus.readonly ? { DIRIGENT_EVAL_READONLY: '1' } : {}) } : {}),
    DIRIGENT_TICKET: o.ticket, DIRIGENT_WORKTREE: worktree, DIRIGENT_ABLAGE: ablage, DIRIGENT_FREIGABE: o.freigaben.join(','),
    DIRIGENT_BASIS: basisZweig(o.e), DIRIGENT_STOPPZONEN: o.e.stoppzonen_datei ?? '', DIRIGENT_STUFE: o.e.stoppzonen_stufe ?? '',
    DIRIGENT_BEREICHE: JSON.stringify(o.e.stoppzonen ?? {}),
  };
  if (webhookEnv) delete zusatz[webhookEnv];
  let befehl: string;
  let args: string[];
  let stdinText: string;
  if (anbieter === 'claude') {
    let settings = join(zustand, 'settings.json');
    // onFailure block: fehlt der Hook, stürzt er ab oder läuft die Frist ab, sperrt Claude den Aufruf (ab 2.1.295; ältere ignorieren den Schlüssel).
    const hook = { type: 'command', timeout: HOOK_FRIST_S, onFailure: 'block', command: code ? `${JSON.stringify(nodeVon(o.e))} ${JSON.stringify(join(code, 'src', 'hook.ts'))}` : `${JSON.stringify(process.execPath)} ${JSON.stringify(HOOK)}` };
    // disableAllHooks ausdrücklich false: --settings steht über Projekt-, lokalen und Benutzer-Einstellungen, aber nur für Schlüssel, die es
    // selbst setzt. Ohne diese Zeile schaltet die Session den Hook mit .claude/settings.local.json ab, auch mitten im Lauf (gemessen 22.12.2026
    // mit Claude Code 2.1.354).
    const inhalt = JSON.stringify({ disableAllHooks: false, env: Object.fromEntries(HOOK_ENV.map((k) => [k, zusatz[k] ?? ''])), hooks: { PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash', hooks: [hook] }] } });
    writeFileSync(settings, inhalt);
    if (code) {
      spiegele(o.e, o.ticket, 'settings.json', inhalt);
      settings = join(exportVon(o.e, o.ticket), 'settings.json');
    }
    const [b, ...vorne] = o.claude ?? ['claude'];
    befehl = b;
    args = [
      ...vorne, '-p', '--output-format', 'stream-json', '--verbose', '--model', o.modell, '--max-turns', String(o.e.max_runden),
      '--permission-mode', 'auto', '--strict-mcp-config', '--add-dir', ablage, '--settings', settings,
      // Abschottung bleibt: nur die in WORKFLOW.md genannten MCP-Server, nichts aus Projekt, Benutzer oder claude.ai.
      ...(!o.evalModus && o.e.mcp ? ['--mcp-config', o.e.mcp] : []), ...(o.fortsetzen ? ['--continue'] : []),
    ];
    stdinText = o.prompt;
  } else {
    const [b, ...vorne] = o.planerLauf ?? (code ? [nodeVon(o.e), join(code, 'src', 'planer-lauf.ts')] : [process.execPath, PLANER_LAUF]);
    befehl = b;
    args = vorne;
    stdinText = JSON.stringify({
      anbieter,
      prompt: o.prompt,
      ...(o.rolleModell ? { modell: o.rolleModell } : {}),
      ...(effort ? { effort } : {}),
      ...(o.rolleUrl ? { url: o.rolleUrl } : {}),
      ...(o.apiKeyEnv ? { apiKeyEnv: o.apiKeyEnv } : {}),
      worktree,
      ablage,
      ticket: o.ticket,
      maxRunden: o.e.max_runden,
      ...(o.evalModus?.ohneZweitmeinung ? { ohneZweitmeinung: true } : {}),
      ...(o.codex ? { codex: o.codex } : {}),
    });
  }
  // Eigene Scope-Unit je Session zum Messen (und optional mit weicher MemoryHigh-Bremse in der Bau-Phase). systemd-run ersetzt
  // sich per exec durch bwrap, bwrap startet claude/planer-lauf als Kind in derselben Prozessgruppe: beende() trifft beide wie ohne Scope.
  // Reihenfolge: systemd-run … -- bwrap … -- claude|planer-lauf …
  const systemdRun = o.systemdRun ?? 'systemd-run';
  // Als A immer mit Scope (fail-closed: scheitert systemd-run, startet keine Session); der Name endet auf den Code-Hash.
  const scope = hash || scopeGeht(systemdRun) ? `${o.scopePraefix ?? 'dirigent-'}${o.ticket.replace(/[^\w.-]/g, '_')}-${Date.now()}${hash ? `-${hash}` : ''}` : null;
  const uid = typeof process.getuid === 'function' ? process.getuid() : undefined;
  let evalHeim: string | undefined;
  if (o.evalModus) {
    evalHeim = join(zustand, 'eval-heim');
    bereiteEvalHeim(homedir(), anbieter, evalHeim);
  }
  const [b, huellenArgs] = o.evalModus
    ? mitEvalHuelle(befehl, args, {
        home: homedir(),
        uid,
        worktrees: o.e.worktrees,
        dirigentDir: DIRIGENT_DIR,
        worktree,
        ablage,
        zustand,
        readonly: !!o.evalModus.readonly,
        anbieter,
        mitPaketCaches: !o.evalModus.readonly,
        evalHeim,
      })
    : huelle(o.e, o.ticket, befehl, args, hash);
  // Nur dirigent's eigener Planer-Worker (codex/lokal) bekommt die ausdrücklich für ihn bzw. seine Zweitmeinung nötigen Env-Keys;
  // eine claude-Session erhält keinen einzigen Rollen-API-Key.
  const workerKeys: Record<string, string> = {};
  if (anbieter !== 'claude') {
    for (const k of [o.apiKeyEnv, ...(o.zweitmeinungEnvs ?? [])]) {
      if (k && process.env[k] !== undefined) workerKeys[k] = process.env[k]!;
    }
  }
  const sperreEnv = [
    ...(o.sperreEnv ?? []),
    ...(webhookEnv ? [webhookEnv] : []),
  ];
  const kindEnv: Record<string, string | undefined> = { ...ohneToken(sperreEnv), ...nodeCache(ablage), ...workerKeys, ...zusatz };
  if (webhookEnv) delete kindEnv[webhookEnv];
  // Als A: nichts aus der Umgebung des Dienstes; DIRIGENT_*/CLAUDE_CODE_* über env (argv), Schlüssel und TEST_DATABASE_URL nur über stdin.
  const aufrufA = hash && scope ? (() => {
    const { env, geheim } = teileEnv(zusatz);
    Object.assign(geheim, workerKeys);
    return alsA(o.e, systemdRun, scopeArgs(scope, b, huellenArgs, o.ramHighGb), { env, geheim: Object.keys(geheim).length ? geheim : undefined, stdin: stdinText, cwd: worktree, hash });
  })() : null;
  const kind = aufrufA
    ? spawn(aufrufA.befehl, aufrufA.args, { cwd: aufrufA.cwd, detached: true, stdio: ['pipe', 'pipe', 'pipe'], env: {} })
    : spawn(scope ? systemdRun : b, scope ? scopeArgs(scope, b, huellenArgs, o.ramHighGb) : huellenArgs, {
      cwd: worktree, detached: true, stdio: ['pipe', 'pipe', 'pipe'],
      env: kindEnv,
    });
  kind.stdin.on('error', () => {});
  kind.stdin.end(aufrufA ? aufrufA.stdin ?? '' : stdinText);

  let stderr = '';
  let fehlerText = '';
  const ende = new Promise<number | null>((ok) => {
    kind.on('error', (err) => { fehlerText = err.message; ok(null); });
    kind.on('exit', async (code) => {
      // Letzte Messung, solange der Scope noch steht (z. B. Hintergrundprozesse); sonst bleibt der Wert des letzten Takts.
      messe();
      // Letzte Zeilen noch lesen; ein Hintergrundprozess kann stdout aber offen halten, daher die Frist.
      if (!kind.stdout.readableEnded) await Promise.race([once(kind.stdout, 'end'), warte(2000)]);
      kind.stdout.destroy();
      kind.stderr.destroy();
      ok(code);
    });
  }).then(async (code) => {
    clearInterval(takt);
    clearInterval(frueh);
    o.zweitmeinung?.stopp(); // Session vorbei: laufende Zweitmeinung beenden, Anfragen verfallen
    l.fehlerText = [fehlerText, stderr.trim()].filter(Boolean).join('\n');
    // Vor „beendet“: Auswertung und nächster Start kommen erst nach dem Stopp-Versuch. Jedes Ende (von selbst, beende(), Startfehler) geht hier durch.
    // Der Name allein beweist nichts: Zwei Prozesse können ihn in derselben Millisekunde wählen, dann scheitert systemd-run hier und der Scope
    // gehört dem anderen. Darum nur mit cg (unser Kind stand darin) oder wenn er leer ist. Bewusste Grenze: als A bleibt es beim Namen (endet auf den Code-Hash),
    // wie beende() ihn schon stoppt. ponytail: stand das Kind in keiner Messung im Scope (unter 50 ms) und lebt darin noch etwas, bleibt er stehen; dann greift schritt3.
    const systemctl = o.systemctl ?? 'systemctl';
    if (scope && (aufrufA || cg || await istLeererScope(scope, systemctl))) {
      await raeumeScope(o.ticket, scope, () => (aufrufA
        ? stoppeScopeA(o.e, scope)
        : rufe(systemctl, ['--user', 'stop', '--', `${scope}.scope`], process.cwd(), STOPP_FRIST_MS)));
    }
    l.beendet = true;
    return code;
  });

  const jetzt = Date.now();
  const l: Lauf = {
    ticket: o.ticket, pid: kind.pid ?? 0, start: jetzt, letzteAktivitaet: jetzt, letztesWerkzeug: '', taetigkeit: null, tokens: 0, cacheTokens: 0,
    anbieter, modell: o.modell, effort, sessionId: null,
    kostenUsd: null, kostenJeModell: null, cliDauerMs: null, cliApiDauerMs: null,
    hatNutzung: false, hatCache: false, nutzungVollstaendig: false,
    limitInfo: null, limitFenster: new Map(), limitResetBekannt: false,
    limitBis: null, fehlerText: '', maxRunden: false, ende, beendet: false, scope, ramPeakGb: null, swapPeakGb: null,
    beende() {
      if (!kind.pid) return;
      // Als A: der Dienst darf A's Prozesse nicht beenden, A's User-Manager stoppt den ganzen Scope (SIGTERM, nach seiner Frist SIGKILL).
      // ponytail: ein Stop vor dem Anlegen des Scopes scheitert; darum nach 10 s noch einmal, solange der Lauf nicht beendet ist.
      if (aufrufA && scope) {
        const stop = () => { if (!l.beendet) void stoppeScopeA(o.e, scope).catch((err) => console.error(`[${o.ticket}] Stop ${scope}: ${(err as Error).message}`)); };
        stop();
        setTimeout(stop, 10_000).unref();
        return;
      }
      const toete = (s: NodeJS.Signals) => { try { process.kill(-kind.pid!, s); } catch {} };
      toete('SIGTERM');
      setTimeout(() => toete('SIGKILL'), 10_000).unref();
    },
  };

  // cgroup erst übernehmen, wenn das Kind in seinem Scope steht (vor dem exec von systemd-run liegt es noch in der Dienst-cgroup).
  // Jede Sekunde: memory.peak hält die Spitze selbst, verloren ist höchstens die letzte Sekunde vor dem Ende des Scopes.
  // Als A: /proc/<pid>/cgroup von sudo zeigt nicht auf den Scope; den Pfad fragt der Dienst bei A's User-Manager ab (geprüft in cgroupA),
  // höchstens 60 Versuche, danach bleibt die Messung leer.
  let cg = '';
  let versuche = 0;
  let sucht = false;
  const messe = () => {
    if (!scope) return;
    if (!cg && aufrufA) {
      if (!sucht && versuche++ < 60) {
        sucht = true;
        void cgroupA(o.e, scope).then((p) => { if (p) { cg = p; miss(cg, l); } }).finally(() => { sucht = false; });
      }
      return;
    }
    if (!cg) cg = scopeCgroup(kind.pid, scope) ?? '';
    if (cg) miss(cg, l);
  };
  // Anfangs alle 50 ms (höchstens 1 s), bis das Kind im Scope steht: Sonst sähe der Sekunden-Takt kurze Sessions nie, und ihr Scope bliebe ungestoppt.
  let frueheVersuche = 0;
  const frueh = scope && !aufrufA ? setInterval(() => { messe(); if (cg || ++frueheVersuche >= 20) clearInterval(frueh); }, 50).unref() : undefined;
  const takt = setInterval(() => { messe(); o.zweitmeinung?.takt(); }, 1_000).unref(); // derselbe Sekunden-Takt bedient auch die Zweitmeinung (zweitmeinung-dienst.ts)

  // Live-Zähler: usage je Message-ID (dieselbe Message kommt in mehreren Ereignissen); beim result ersetzt der exakte Zuwachs den Live-Anteil.
  // Gemessen 06.12.2026: Subagenten-Nachrichten kommen nicht im Strom, ihr Verbrauch erscheint erst im result.
  let basis = 0;
  let basisCache = 0;
  let resultMitNutzung = 0;
  let resultOhneNutzung = 0;
  let letztesLimitMs = 0;
  const live = new Map<string, [number, number]>();
  const stelle = () => {
    l.tokens = basis + [...live.values()].reduce((s, [t]) => s + t, 0);
    l.cacheTokens = basisCache + [...live.values()].reduce((s, [, c]) => s + c, 0);
  };
  const aktualisiereVollstaendig = () => {
    l.nutzungVollstaendig = resultMitNutzung > 0 && resultOhneNutzung === 0 && live.size === 0;
  };
  kind.stderr.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-500); });
  createInterface({ input: kind.stdout }).on('line', (zeile) => {
    let ev: any;
    try { ev = JSON.parse(zeile); } catch { return; }
    l.letzteAktivitaet = Date.now();
    if (typeof ev?.session_id === 'string' && ev.session_id) l.sessionId = ev.session_id;
    if (ev?.type === 'assistant') {
      for (const c of ev.message?.content ?? []) {
        // Nur der Werkzeugname und ein Wert aus der festen Liste (taetigkeit.ts): Befehlsargumente können Pfade oder Geheimnisse tragen
        // und stünden sonst auf der Status-Seite.
        if (c?.type === 'tool_use') {
          l.taetigkeit = taetigkeitVon(c.name, c.input);
          l.letztesWerkzeug = String(c.name);
        }
      }
      const u = ev.message?.usage;
      if (u && ev.message.id) {
        l.hatNutzung = true;
        if (typeof u.cache_read_input_tokens === 'number') l.hatCache = true;
        live.set(String(ev.message.id), [(u.input_tokens ?? 0) + (u.output_tokens ?? 0) + (u.cache_creation_input_tokens ?? 0), u.cache_read_input_tokens ?? 0]);
        stelle();
        aktualisiereVollstaendig();
      }
    } else if (ev?.type === 'result') {
      // Gemessen: modelUsage summiert über --continue hinweg; model_usage_since_last_result ist der Zuwachs samt Subagenten.
      // Melden sich Hintergrund-Subagenten, kommen mehrere results; ohne neuen Verbrauch ist das Feld dann leer. Leer heißt Zuwachs null,
      // nur ein fehlendes Feld heißt „nicht gemessen“ (total_cost_usd ist kumuliert und zählte sonst je result noch einmal).
      const zuwachs = ev.model_usage_since_last_result && typeof ev.model_usage_since_last_result === 'object' ? ev.model_usage_since_last_result as Nutzung : null;
      const leer = !!zuwachs && !Object.keys(zuwachs).length;
      if (zuwachs && !leer) {
        resultMitNutzung += 1;
        l.hatNutzung = true;
        if (Object.values(zuwachs).some((m) => typeof m?.cacheReadInputTokens === 'number')) {
          l.hatCache = true;
        }
        basis += summe(zuwachs);
        basisCache += cacheSumme(zuwachs);
        live.clear();
        stelle();
      } else if (!leer) {
        resultOhneNutzung += 1;
      }
      aktualisiereVollstaendig();
      const modellKosten = Object.entries(zuwachs ?? {}).flatMap(([modell, m]): [string, number][] => (typeof m?.costUSD === 'number' && Number.isFinite(m.costUSD) ? [[modell, m.costUSD]] : []));
      for (const [modell, c] of modellKosten) {
        l.kostenUsd = (l.kostenUsd ?? 0) + c;
        l.kostenJeModell = { ...l.kostenJeModell, [modell]: (l.kostenJeModell?.[modell] ?? 0) + c };
      }
      if (!modellKosten.length && !leer && typeof ev.total_cost_usd === 'number' && Number.isFinite(ev.total_cost_usd)) l.kostenUsd = (l.kostenUsd ?? 0) + ev.total_cost_usd;
      if (typeof ev.duration_ms === 'number' && Number.isFinite(ev.duration_ms)) l.cliDauerMs = (l.cliDauerMs ?? 0) + ev.duration_ms;
      if (typeof ev.duration_api_ms === 'number' && Number.isFinite(ev.duration_api_ms)) l.cliApiDauerMs = (l.cliApiDauerMs ?? 0) + ev.duration_api_ms;
      if (ev.subtype === 'error_max_turns') l.maxRunden = true;
      else if (ev.is_error) fehlerText = String(ev.result ?? ev.errors ?? ev.subtype).slice(-500);
    } else if (ev?.type === 'rate_limit_event') {
      const info = ev.rate_limit_info ?? {};
      if (typeof info.status === 'string') {
        const resetsAtMs = typeof info.resetsAt === 'number' && Number.isFinite(info.resetsAt) ? info.resetsAt * 1000 : null;
        const rawTyp = info.rateLimitType ?? info.rate_limit_type;
        const beobachtetAm = Math.max(Date.now(), letztesLimitMs + 1);
        letztesLimitMs = beobachtetAm;
        const sauber = bereinigeLimitInfo({
          status: info.status,
          limitTyp: typeof rawTyp === 'string' ? rawTyp : null,
          resetsAtMs,
          auslastung: typeof info.utilization === 'number' && Number.isFinite(info.utilization) ? info.utilization : null,
          beobachtetAm,
        });
        if (sauber) {
          l.limitInfo = sauber;
          fuegeFensterEin(l.limitFenster, sauber);
          // Nur „allowed“ ist gemessen; jeder andere Status gilt als erreichtes Limit.
          if (!sauber.status.startsWith('allowed')) {
            l.limitBis = sauber.resetsAtMs ?? Date.now() + 60 * 60_000;
            l.limitResetBekannt = sauber.resetsAtMs !== null;
          }
        }
      }
    }
  });
  return l;
}
