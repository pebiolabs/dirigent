import { createHash, randomBytes } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import {
  chmodSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmSync,
  statSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { liesZustandLock, sperreZustand } from './arbeitsplatz.ts';
import { ladeWorkflow, type UpdateKonfig, type UpdatePruefung } from './config.ts';
import { liesSichereJsonDatei, schreibeSichereJsonDatei } from './limit.ts';
import { ohneToken } from './prozess.ts';
import {
  bereinigeUpdateFehler,
  fuehreAus,
  fuehreRollbackAus,
  GIT_SICHER_ARGS,
  gitCommonDir,
  gitOk,
  gitRoh,
  ladeUpdateStand,
  leeresUpdateStand,
  SHA_RE,
  speichereUpdateStand,
  sperreInstallation,
  stelleUnterbrocheneTransaktionWiederHer,
  type PruefErgebnis,
  type UpdateStand,
  type UpdateStatus,
  type UpdateTransaktion,
} from './update-bootstrap.ts';

export {
  bereinigeUpdateFehler,
  fuehreAus,
  fuehreRollbackAus,
  gitCommonDir,
  ladeUpdateStand,
  leeresUpdateStand,
  speichereUpdateStand,
  sperreInstallation,
  stelleUnterbrocheneTransaktionWiederHer,
  type PruefErgebnis,
  type UpdateStand,
  type UpdateStatus,
  type UpdateTransaktion,
};

export type KandidatFreigabe = {
  altSha: string;
  zielSha: string;
  workflowHash: string;
  depHash: string;
  pruefungen: PruefErgebnis[];
};

export type UpdateAuftrag = {
  instanz: string;
  dirigentDir: string;
  workflow: string;
  altSha: string;
  zielSha: string;
  mitTests?: boolean;
  erstelltAm: number;
  ablaufAm: number;
};

export type UpdateOptionen = {
  aktiv: boolean;
  remote: string;
  zweig: string;
  pruefIntervallMin: number;
  autoDrain: boolean;
  selbstpruefung: UpdatePruefung[];
};

const REMOTE_RE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const ZIEL_REF = 'refs/dirigent-update/ziel';

export function updateOptionenVon(konfig?: UpdateKonfig): UpdateOptionen {
  return {
    aktiv: konfig?.aktiv ?? true, // nur suchen und anzeigen
    remote: konfig?.remote ?? 'origin',
    zweig: konfig?.zweig ?? 'main',
    pruefIntervallMin: konfig?.pruef_intervall_min ?? 60,
    autoDrain: konfig?.aktiv === true && konfig.auto_drain === true, // von selbst einspielen nur, wenn beides ausdrücklich dasteht
    selbstpruefung: konfig?.selbstpruefung ? [...konfig.selbstpruefung] : ['check', 'doctor'],
  };
}

export function minimalEnv(tmpHome: string, env: NodeJS.ProcessEnv = process.env): Record<string, string> {
  const out: Record<string, string> = {
    PATH: env.PATH || '/usr/local/bin:/usr/bin:/bin',
    HOME: tmpHome,
    TMPDIR: tmpHome,
    TMP: tmpHome,
    LANG: env.LANG || 'C.UTF-8',
    PYTHONPYCACHEPREFIX: join(tmpHome, 'pycache'),
  };
  if (env.LC_ALL) out.LC_ALL = env.LC_ALL;
  if (env.TZ) out.TZ = env.TZ;
  if (env.NODE_COMPILE_CACHE) out.NODE_COMPILE_CACHE = env.NODE_COMPILE_CACHE;
  return out;
}

function sha256Text(t: string): string {
  return createHash('sha256').update(t, 'utf8').digest('hex');
}

export function workflowHashVon(pfad: string): string {
  return sha256Text(readFileSync(pfad, 'utf8'));
}

export function manifestHashIn(dir: string): string {
  const teile: string[] = [];
  for (const name of ['package.json', 'pnpm-lock.yaml', 'pnpm-workspace.yaml']) {
    const p = join(dir, name);
    teile.push(existsSync(p) ? `${name}:${sha256Text(readFileSync(p, 'utf8'))}` : `${name}:fehlt`);
  }
  return sha256Text(teile.join('\n'));
}

export function depHashIn(dir: string): string {
  return sha256Text(`${manifestHashIn(dir)}\nnm:${existsSync(join(dir, 'node_modules')) ? '1' : '0'}`);
}

export function pruefeKandidatManifest(dir: string): void {
  for (const verboten of ['.pnpmfile.cjs', 'pnpmfile.cjs']) {
    if (existsSync(join(dir, verboten))) {
      throw new Error(`Kandidat enthält nicht erlaubte Hook-Datei ${verboten}`);
    }
  }
}

// Beim Start: Ein gespeicherter Stand zu einem anderen Commit (von Hand eingespielt) sagt nichts mehr; Zwischenstände sind mit dem Neustart vorbei.
export function updateStandBeimStart(stand: UpdateStand, head: string | null): UpdateStand {
  if (head && stand.aktuell_sha && stand.aktuell_sha !== head) {
    return { ...leeresUpdateStand(), aktuell_sha: head, letztes_update_am: stand.letztes_update_am };
  }
  return ['pruefe', 'warte_auf_drain', 'wende_an', 'angewendet'].includes(stand.status) ? { ...stand, status: 'unbekannt' } : stand;
}

// Die Suche von selbst zeigt nur Brauchbares: Kein Netz, lokale Änderungen oder ein anderer Zweig ergeben keine Meldung auf der Seite, und der
// Grund eines gescheiterten Updates bleibt stehen, bis es ein neueres Ziel gibt. „Update prüfen“ von Hand zeigt dagegen jedes Ergebnis.
export function behaltenNachSuche(alt: UpdateStand, neu: UpdateStand): boolean {
  if (neu.status !== 'verfuegbar' && neu.status !== 'aktuell') return true;
  return ['fehler', 'rollback', 'rollback_fehler'].includes(alt.status) && !!alt.ziel_sha && alt.ziel_sha === neu.ziel_sha;
}

function bwrapVorhanden(): boolean {
  try {
    execFileSync('bwrap', ['--ro-bind', '/', '/', 'true'], { stdio: 'ignore', timeout: 5_000, killSignal: 'SIGKILL' });
    return true;
  } catch {
    return false;
  }
}

export async function pruefeUpdate(o: {
  dirigentDir: string;
  konfig?: UpdateKonfig;
  jetztMs?: number;
}): Promise<UpdateStand> {
  const opt = updateOptionenVon(o.konfig);
  const stand = leeresUpdateStand();
  stand.geprueft_am = new Date(o.jetztMs ?? Date.now()).toISOString();

  if (!REMOTE_RE.test(opt.remote)) {
    stand.status = 'fehler';
    stand.fehler = `Ungültiger Remote-Name: ${opt.remote}`;
    return stand;
  }
  const refCheck = await gitRoh(o.dirigentDir, ['check-ref-format', '--branch', opt.zweig]);
  if (refCheck.code !== 0) {
    stand.status = 'fehler';
    stand.fehler = `Ungültiger Zweigname: ${opt.zweig}`;
    return stand;
  }

  try {
    const inside = (await gitOk(o.dirigentDir, ['rev-parse', '--is-inside-work-tree'])).trim();
    if (inside !== 'true') {
      stand.status = 'fehler';
      stand.fehler = 'Kein Git-Repository';
      return stand;
    }
    const altSha = (await gitOk(o.dirigentDir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    if (!SHA_RE.test(altSha)) throw new Error('HEAD-Commit nicht lesbar');
    stand.aktuell_sha = altSha;

    const sym = await gitRoh(o.dirigentDir, ['symbolic-ref', '--short', 'HEAD']);
    if (sym.code !== 0 || sym.stdout.trim() !== opt.zweig) {
      stand.status = 'divergiert';
      stand.fehler = `Aktiver Zweig ist „${sym.stdout.trim() || 'DETACHED'}“, erwartet „${opt.zweig}“`;
      return stand;
    }

    const dirty = (await gitOk(o.dirigentDir, ['status', '--porcelain'])).trim();
    if (dirty) {
      stand.status = 'dirty';
      stand.fehler = 'Arbeitsbaum enthält lokale Änderungen';
      return stand;
    }

    await gitOk(o.dirigentDir, ['fetch', '--quiet', '--no-tags', '--', opt.remote, `+refs/heads/${opt.zweig}:${ZIEL_REF}`], 30_000);
    const zielSha = (await gitOk(o.dirigentDir, ['rev-parse', '--verify', `${ZIEL_REF}^{commit}`])).trim();
    if (!SHA_RE.test(zielSha)) throw new Error('Ziel-SHA ungültig');
    stand.ziel_sha = zielSha;

    if (altSha === zielSha) {
      stand.status = 'aktuell';
      return stand;
    }

    const ff = await gitRoh(o.dirigentDir, ['merge-base', '--is-ancestor', altSha, zielSha]);
    if (ff.code === 1) {
      stand.status = 'divergiert';
      stand.fehler = 'Kein Fast-Forward möglich (lokaler Stand und Remote weichen ab)';
      return stand;
    }
    if (ff.code !== 0) {
      throw new Error(`merge-base gescheitert (Exit ${ff.code}): ${ff.stderr.trim()}`);
    }

    const anzahlRoh = (await gitOk(o.dirigentDir, ['rev-list', '--count', `${altSha}..${zielSha}`])).trim();
    const commitsRoh = await gitOk(o.dirigentDir, ['log', '--format=%h %s', '-n', '10', `${altSha}..${zielSha}`]);
    stand.status = 'verfuegbar';
    stand.commits_hinterher = Number(anzahlRoh) || 0;
    stand.commits = commitsRoh.split('\n').map((z) => z.trim()).filter(Boolean).slice(0, 10);
    return stand;
  } catch (err) {
    stand.status = 'fehler';
    stand.fehler = bereinigeUpdateFehler(err);
    return stand;
  }
}

const GEHEIME_HOME_PFADE = new Set([
  '.ssh', '.gnupg', '.config', '.claude', '.codex', '.gemini', '.pki', '.aws', '.kube', '.docker',
  '.netrc', '.git-credentials', '.npmrc', '.pypirc',
]);

function homePfadErlaubt(echtesHome: string, ziel: string): boolean {
  if (!echtesHome || !ziel.startsWith(`${echtesHome}/`)) return false;
  const erstesSegment = ziel.slice(echtesHome.length + 1).split('/')[0] ?? '';
  return !!erstesSegment && !GEHEIME_HOME_PFADE.has(erstesSegment);
}

// Stellt unter bwrap Werkzeug-Pfade (PATH im $HOME + aufgelöste Symlink-Ziele wie ~/.local/share/claude/versions/…)
// gezielt read-only bereit, ohne das übrige $HOME (~/.ssh, ~/.claude, ~/.config, …) freizugeben.
export function homeWerkzeugBinds(echtesHome: string, pathEnv: string | undefined, nodePrefix: string): string[] {
  if (!echtesHome) return [];
  const normHome = resolve(echtesHome);
  const realHome = (() => {
    try { return realpathSync(normHome); } catch { return normHome; }
  })();
  const istHomeOderVorfahr = (ziel: string) =>
    ziel === '/' ||
    ziel === realHome ||
    ziel === normHome ||
    realHome.startsWith(`${ziel}/`) ||
    normHome.startsWith(`${ziel}/`);
  const erlaubt = (ziel: string) =>
    !istHomeOderVorfahr(ziel) &&
    (homePfadErlaubt(normHome, ziel) || (ziel.startsWith(`${realHome}/`) && homePfadErlaubt(realHome, ziel)));

  const pfade = new Set<string>();
  const scanDirs = new Set<string>();
  const merke = (p: string) => {
    const abs = resolve(p);
    if (!homePfadErlaubt(normHome, abs) || !existsSync(abs)) return;
    try {
      const real = realpathSync(abs);
      if (istHomeOderVorfahr(real)) return;
      if (real.startsWith(`${realHome}/`) && !homePfadErlaubt(realHome, real)) return;
      if (real.startsWith(`${normHome}/`) && !homePfadErlaubt(normHome, real)) return;
      pfade.add(abs);
      scanDirs.add(abs);
      if (real !== abs && erlaubt(real)) pfade.add(real);
    } catch {}
  };
  if (nodePrefix) merke(nodePrefix);
  merke(join(normHome, '.local', 'bin'));
  merke(join(normHome, '.local', 'lib'));

  const pathDirs = (pathEnv ?? '').split(':').map((p) => p.trim()).filter(Boolean);
  for (const dir of pathDirs) merke(dir);

  for (const dir of scanDirs) {
    let eintraege: string[] = [];
    try {
      eintraege = readdirSync(dir);
    } catch {
      continue;
    }
    for (const name of eintraege) {
      const voll = join(dir, name);
      try {
        if (!lstatSync(voll).isSymbolicLink()) continue;
        const ziel = realpathSync(voll);
        if (istHomeOderVorfahr(ziel)) continue;
        if ((ziel.startsWith(`${realHome}/`) && !homePfadErlaubt(realHome, ziel)) || !existsSync(ziel)) continue;
        if (!erlaubt(ziel)) continue;
        let bereitsEnthalten = false;
        for (const p of pfade) {
          if (ziel === p || ziel.startsWith(`${p}/`)) {
            bereitsEnthalten = true;
            break;
          }
        }
        if (!bereitsEnthalten) pfade.add(ziel);
      } catch {}
    }
  }

  const out: string[] = [];
  for (const p of [...pfade].sort((a, b) => a.length - b.length)) {
    out.push('--ro-bind', p, p);
  }
  return out;
}

export async function pruefeKandidat(o: {
  dirigentDir: string;
  workflowPfad: string;
  altSha: string;
  zielSha: string;
  pruefungen?: UpdatePruefung[];
  mitBwrap?: boolean;
  env?: NodeJS.ProcessEnv;
}): Promise<{ ok: true; freigabe: KandidatFreigabe } | { ok: false; pruefungen: PruefErgebnis[]; fehler: string }> {
  if (!SHA_RE.test(o.altSha) || !SHA_RE.test(o.zielSha)) {
    return { ok: false, pruefungen: [], fehler: 'Ungültige SHA für Kandidaten-Prüfung' };
  }
  const liste = o.pruefungen ?? ['check', 'doctor'];
  const nutzeBwrap = o.mitBwrap ?? true;
  if (nutzeBwrap && !bwrapVorhanden()) {
    return { ok: false, pruefungen: [], fehler: 'bwrap nicht verfügbar — Kandidaten-Prüfung ohne Sandbox abgelehnt' };
  }
  const workflowHash = workflowHashVon(o.workflowPfad);
  const depHash = depHashIn(o.dirigentDir);

  const tmpBase = mkdtempSync(join(tmpdir(), 'dirigent-update-'));
  chmodSync(tmpBase, 0o700);
  const wt = join(tmpBase, 'wt');
  const tmpHome = join(tmpBase, 'home');
  mkdirSync(tmpHome, { recursive: true, mode: 0o700 });
  const env = minimalEnv(tmpHome, o.env);
  const pruefungen: PruefErgebnis[] = [];
  let gemountetWt = false;

  try {
    await gitOk(o.dirigentDir, ['worktree', 'add', '--detach', '--', wt, o.zielSha], 60_000);
    gemountetWt = true;
    pruefeKandidatManifest(wt);

    // Immer frisch, auch bei gleichem Lockfile: Die Links im node_modules des Dienstes können aus der Sandbox heraus ins Leere zeigen.
    const inst = await fuehreAus(
      'pnpm',
      ['install', '--frozen-lockfile', '--ignore-scripts', '--config.ignore-pnpmfile=true'],
      { cwd: wt, env, timeout: 180_000 },
    );
    if (inst.timeout || inst.code !== 0) {
      throw new Error(`pnpm install im Staging-Worktree gescheitert: ${bereinigeUpdateFehler(inst.stderr || inst.stdout)}`);
    }

    const echtesHome = homedir();
    const nodePrefix = resolve(process.execPath, '..', '..');
    const homeBinds = homeWerkzeugBinds(echtesHome, env.PATH, nodePrefix);
    const nm = join(wt, 'node_modules');

    const imSandbox = async (cmd: string, args: string[], timeout: number, mitNetz: boolean) => {
      if (!nutzeBwrap) {
        return fuehreAus(cmd, args, {
          cwd: wt,
          env: { ...env, NODE_PATH: nm },
          timeout,
        });
      }
      const bwrapArgs = [
        '--ro-bind', '/', '/',
        '--dev', '/dev',
        '--proc', '/proc',
        '--tmpfs', '/tmp',
        ...(echtesHome && existsSync(echtesHome) ? ['--tmpfs', echtesHome] : []),
        ...homeBinds,
        '--bind', tmpBase, tmpBase,
        ...(existsSync(o.workflowPfad) ? ['--ro-bind', resolve(o.workflowPfad), resolve(o.workflowPfad)] : []),
        '--unshare-pid',
        ...(mitNetz ? [] : ['--unshare-net']),
        '--die-with-parent',
        '--chdir', wt,
        '--',
        cmd,
        ...args,
      ];
      return fuehreAus('bwrap', bwrapArgs, { cwd: wt, env, timeout });
    };

    const schritt = async (name: string, fn: () => Promise<void>) => {
      const start = Date.now();
      try {
        await fn();
        pruefungen.push({ name, ok: true, dauer_ms: Date.now() - start });
      } catch (err) {
        const fehler = bereinigeUpdateFehler(err);
        pruefungen.push({ name, ok: false, dauer_ms: Date.now() - start, fehler });
        throw err;
      }
    };

    for (const p of liste) {
      if (p === 'check') {
        await schritt('check', async () => {
          const tscBin = join(nm, 'typescript', 'bin', 'tsc');
          if (!existsSync(tscBin)) throw new Error('typescript/bin/tsc fehlt im Staging-Worktree');
          const r1 = await imSandbox(process.execPath, [tscBin, '--noEmit'], 90_000, false);
          if (r1.timeout || r1.code !== 0) throw new Error(`tsc: ${bereinigeUpdateFehler(r1.stderr || r1.stdout)}`);
          if (existsSync(join(wt, 'src', 'ui', 'app.js'))) {
            const r2 = await imSandbox(process.execPath, ['--check', join(wt, 'src', 'ui', 'app.js')], 15_000, false);
            if (r2.timeout || r2.code !== 0) throw new Error(`app.js: ${bereinigeUpdateFehler(r2.stderr || r2.stdout)}`);
          }
          if (existsSync(join(wt, 'bin', 'dirigent-tray.py'))) {
            const py = await fuehreAus('sh', ['-c', 'command -v python3'], { cwd: wt, env, timeout: 5_000 });
            if (py.code === 0) {
              const r3 = await imSandbox('python3', ['-m', 'py_compile', join(wt, 'bin', 'dirigent-tray.py')], 15_000, false);
              if (r3.timeout || r3.code !== 0) throw new Error(`dirigent-tray.py: ${bereinigeUpdateFehler(r3.stderr || r3.stdout)}`);
            }
          }
        });
      } else if (p === 'doctor') {
        await schritt('doctor', async () => {
          // Kandidaten-doctor läuft vollständig in bwrap (--unshare-net, --tmpfs $HOME, --ro-bind / /);
          // die bwrap-Fähigkeit selbst wurde bereits vorab auf dem Host durch pruefeKandidat geprüft.
          const args = [
            join(wt, 'src', 'main.ts'),
            'doctor',
            '--selbstpruefung',
            ...(nutzeBwrap ? ['--ohne-bwrap-probe'] : []),
            resolve(o.workflowPfad),
          ];
          const r = await imSandbox(process.execPath, args, 30_000, false);
          if (r.timeout || r.code !== 0) {
            throw new Error(`doctor: ${bereinigeUpdateFehler(r.stderr || r.stdout)}`);
          }
        });
      } else if (p === 'test') {
        await schritt('test', async () => {
          const r = await imSandbox(process.execPath, ['--test', 'src/**/*.test.ts'], 180_000, true);
          if (r.timeout || r.code !== 0) {
            throw new Error(`test: ${bereinigeUpdateFehler(r.stderr || r.stdout)}`);
          }
        });
      }
    }

    return {
      ok: true,
      freigabe: {
        altSha: o.altSha,
        zielSha: o.zielSha,
        workflowHash,
        depHash,
        pruefungen,
      },
    };
  } catch (err) {
    return { ok: false, pruefungen, fehler: bereinigeUpdateFehler(err) };
  } finally {
    if (gemountetWt) {
      try { await gitRoh(o.dirigentDir, ['worktree', 'remove', '--force', '--', wt], 20_000); } catch {}
    }
    try { rmSync(tmpBase, { recursive: true, force: true }); } catch {}
  }
}

function waehleRollbackNmPfad(dirigentDir: string): string {
  const name = `.node_modules.rollback-${randomBytes(6).toString('hex')}`;
  try {
    const common = gitCommonDir(dirigentDir);
    const nm = join(dirigentDir, 'node_modules');
    if (statSync(common).dev === statSync(nm).dev) {
      return join(common, name);
    }
  } catch {}
  return join(dirigentDir, name);
}

export async function wendeUpdateAn(o: {
  dirigentDir: string;
  workflowPfad: string;
  worktrees: string;
  konfig?: UpdateKonfig;
  freigabe: KandidatFreigabe;
  smokeCheck?: () => Promise<void>;
  jetztMs?: number;
}): Promise<{ ok: true } | { ok: false; rollback: 'nicht_noetig' | 'vollstaendig' | 'unvollstaendig'; grund: string }> {
  const opt = updateOptionenVon(o.konfig);
  const txPfad = join(o.worktrees, '.dirigent', 'update-transaktion.json');
  let gibFrei: (() => void) | undefined;

  try {
    gibFrei = sperreInstallation(o.dirigentDir);
  } catch (err) {
    return { ok: false, rollback: 'nicht_noetig', grund: bereinigeUpdateFehler(err) };
  }

  let tx: UpdateTransaktion | null = null;
  try {
    // Phase A: Vorab-Recheck ohne Mutation — Abbruch hier löst KEIN git reset --hard aus.
    const dirty = (await gitOk(o.dirigentDir, ['status', '--porcelain'])).trim();
    if (dirty) return { ok: false, rollback: 'nicht_noetig', grund: 'Arbeitsbaum wurde zwischenzeitlich geändert' };
    const sym = await gitRoh(o.dirigentDir, ['symbolic-ref', '--short', 'HEAD']);
    if (sym.code !== 0 || sym.stdout.trim() !== opt.zweig) {
      return { ok: false, rollback: 'nicht_noetig', grund: 'Aktiver Zweig hat sich geändert' };
    }
    const headVorher = (await gitOk(o.dirigentDir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    if (headVorher !== o.freigabe.altSha) {
      return { ok: false, rollback: 'nicht_noetig', grund: 'HEAD-Commit hat sich seit der Prüfung geändert' };
    }
    if (workflowHashVon(o.workflowPfad) !== o.freigabe.workflowHash) {
      return { ok: false, rollback: 'nicht_noetig', grund: 'WORKFLOW.md hat sich seit der Prüfung geändert' };
    }
    if (depHashIn(o.dirigentDir) !== o.freigabe.depHash) {
      return { ok: false, rollback: 'nicht_noetig', grund: 'Abhängigkeiten haben sich seit der Prüfung geändert' };
    }
    const ff = await gitRoh(o.dirigentDir, ['merge-base', '--is-ancestor', o.freigabe.altSha, o.freigabe.zielSha]);
    if (ff.code !== 0) {
      return { ok: false, rollback: 'nicht_noetig', grund: 'Kein Fast-Forward mehr möglich' };
    }

    // Phase B: Transaktionales Umschalten + Smoke-Check.
    const nmPfad = join(o.dirigentDir, 'node_modules');
    const rollbackNm = existsSync(nmPfad) ? waehleRollbackNmPfad(o.dirigentDir) : null;
    tx = {
      altSha: o.freigabe.altSha,
      zielSha: o.freigabe.zielSha,
      rollbackNodeModules: rollbackNm,
      begonnenAm: new Date(o.jetztMs ?? Date.now()).toISOString(),
    };
    schreibeSichereJsonDatei(txPfad, tx);
    if (rollbackNm) renameSync(nmPfad, rollbackNm);

    await gitOk(o.dirigentDir, ['merge', '--ff-only', '--', o.freigabe.zielSha], 30_000);
    const headNachher = (await gitOk(o.dirigentDir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    if (headNachher !== o.freigabe.zielSha) {
      throw new Error(`HEAD nach Merge (${headNachher}) stimmt nicht mit Ziel (${o.freigabe.zielSha}) überein`);
    }

    const inst = await fuehreAus(
      'pnpm',
      ['install', '--frozen-lockfile', '--ignore-scripts', '--config.ignore-pnpmfile=true'],
      { cwd: o.dirigentDir, env: { ...ohneToken(), HOME: homedir() }, timeout: 180_000 },
    );
    if (inst.timeout || inst.code !== 0) {
      throw new Error(`pnpm install nach Merge gescheitert: ${bereinigeUpdateFehler(inst.stderr || inst.stdout)}`);
    }

    if (o.smokeCheck) {
      await o.smokeCheck();
    } else {
      const tmpHome = mkdtempSync(join(tmpdir(), 'dirigent-smoke-'));
      chmodSync(tmpHome, 0o700);
      try {
        const smokeEnv = minimalEnv(tmpHome);
        const r = await fuehreAus(
          process.execPath,
          [join(o.dirigentDir, 'src', 'main.ts'), 'doctor', '--selbstpruefung', resolve(o.workflowPfad)],
          { cwd: o.dirigentDir, env: { ...smokeEnv, NODE_PATH: join(o.dirigentDir, 'node_modules') }, timeout: 30_000 },
        );
        if (r.timeout || r.code !== 0) {
          throw new Error(`Smoke-Check nach Update gescheitert: ${bereinigeUpdateFehler(r.stderr || r.stdout)}`);
        }
      } finally {
        try { rmSync(tmpHome, { recursive: true, force: true }); } catch {}
      }
    }

    rmSync(txPfad, { force: true });
    if (rollbackNm) rmSync(rollbackNm, { recursive: true, force: true });
    return { ok: true };
  } catch (err) {
    const grund = bereinigeUpdateFehler(err);
    if (!tx) {
      return { ok: false, rollback: 'nicht_noetig', grund };
    }
    const rb = await fuehreRollbackAus({ dirigentDir: o.dirigentDir, transaktionPfad: txPfad, transaktion: tx });
    return {
      ok: false,
      rollback: rb.vollstaendig ? 'vollstaendig' : 'unvollstaendig',
      grund: rb.vollstaendig ? grund : `${grund} (Rollback: ${rb.fehler ?? 'Fehler'})`,
    };
  } finally {
    gibFrei?.();
  }
}

export function schreibeUpdateAuftrag(pfad: string, auftrag: UpdateAuftrag): void {
  schreibeSichereJsonDatei(pfad, auftrag);
}

export function uebernehmeUpdateAuftrag(
  pfad: string,
  o: { instanz: string; dirigentDir: string; workflow: string; jetztMs?: number },
): UpdateAuftrag | null {
  if (!existsSync(pfad)) return null;
  const st = lstatSync(pfad, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile()) return null;
  const claim = `${pfad}.${process.pid}.${randomBytes(4).toString('hex')}.claim`;
  try {
    renameSync(pfad, claim);
  } catch {
    return null;
  }
  try {
    const roh = liesSichereJsonDatei(claim, 64 * 1024);
    if (!roh || typeof roh !== 'object' || Array.isArray(roh)) return null;
    const d = roh as Record<string, unknown>;
    const jetztMs = o.jetztMs ?? Date.now();
    if (
      typeof d.instanz !== 'string' || d.instanz !== o.instanz ||
      typeof d.dirigentDir !== 'string' || resolve(d.dirigentDir) !== resolve(o.dirigentDir) ||
      typeof d.workflow !== 'string' || resolve(d.workflow) !== resolve(o.workflow) ||
      typeof d.altSha !== 'string' || !SHA_RE.test(d.altSha) ||
      typeof d.zielSha !== 'string' || !SHA_RE.test(d.zielSha) ||
      typeof d.ablaufAm !== 'number' || !Number.isFinite(d.ablaufAm) || jetztMs > d.ablaufAm
    ) {
      return null;
    }
    return {
      instanz: d.instanz,
      dirigentDir: d.dirigentDir,
      workflow: d.workflow,
      altSha: d.altSha,
      zielSha: d.zielSha,
      mitTests: d.mitTests === true,
      erstelltAm: typeof d.erstelltAm === 'number' ? d.erstelltAm : jetztMs,
      ablaufAm: d.ablaufAm,
    };
  } catch {
    return null;
  } finally {
    rmSync(claim, { force: true });
  }
}

export async function updateCli(
  argv: string[],
  o: { standardWorkflow: string; dirigentDir: string },
): Promise<number> {
  let modus: 'apply' | 'pruefen' | 'trocken' | 'drain' = 'apply';
  let mitTests = false;
  let workflowPfad = o.standardWorkflow;

  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pruefen') modus = 'pruefen';
    else if (a === '--trocken') modus = 'trocken';
    else if (a === '--drain') modus = 'drain';
    else if (a === '--mit-tests') mitTests = true;
    else if (a === '--workflow' && argv[i + 1]) workflowPfad = resolve(argv[++i]);
    else if (!a.startsWith('-')) workflowPfad = resolve(a);
    else {
      console.error(`Unbekanntes Argument: ${a}`);
      return 1;
    }
  }

  let wf: ReturnType<typeof ladeWorkflow>;
  try {
    wf = ladeWorkflow(workflowPfad);
  } catch (err) {
    console.error(bereinigeUpdateFehler(err));
    return 1;
  }
  const e = wf.e;
  const opt = updateOptionenVon(e.update);
  const pruefListe: UpdatePruefung[] = mitTests ? [...new Set<UpdatePruefung>([...opt.selbstpruefung, 'test'])] : opt.selbstpruefung;

  const stand = await pruefeUpdate({ dirigentDir: o.dirigentDir, konfig: e.update });
  if (stand.status === 'aktuell') {
    console.log(`dirigent ist aktuell (${stand.aktuell_sha?.slice(0, 8)}).`);
    return 0;
  }
  if (stand.status !== 'verfuegbar' || !stand.aktuell_sha || !stand.ziel_sha) {
    console.error(`Update-Prüfung (${stand.status}): ${stand.fehler ?? 'nicht aktualisierbar'}`);
    return 1;
  }

  console.log(`Update verfügbar: ${stand.aktuell_sha.slice(0, 8)} -> ${stand.ziel_sha.slice(0, 8)} (${stand.commits_hinterher} Commits)`);
  for (const c of stand.commits) console.log(`  - ${c}`);

  if (modus === 'pruefen') return 0;

  if (modus === 'drain') {
    const lock = liesZustandLock(e.worktrees);
    if (!lock?.lebt || !lock.instanz || !lock.pid) {
      console.error('Kein laufender dirigent-Dienst mit Instanz-Sperre gefunden (ohne Dienst direkt aktualisieren).');
      return 1;
    }
    const auftragPfad = join(e.worktrees, '.dirigent', 'update-auftrag.json');
    const jetztMs = Date.now();
    schreibeUpdateAuftrag(auftragPfad, {
      instanz: lock.instanz,
      dirigentDir: o.dirigentDir,
      workflow: workflowPfad,
      altSha: stand.aktuell_sha,
      zielSha: stand.ziel_sha,
      mitTests,
      erstelltAm: jetztMs,
      ablaufAm: jetztMs + 120_000,
    });
    process.kill(lock.pid, 'SIGUSR2');
    console.log(`Update-Drain an laufenden Dienst (PID ${lock.pid}) gesendet.`);
    return 0;
  }

  const cand = await pruefeKandidat({
    dirigentDir: o.dirigentDir,
    workflowPfad,
    altSha: stand.aktuell_sha,
    zielSha: stand.ziel_sha,
    pruefungen: pruefListe,
  });
  for (const p of cand.ok ? cand.freigabe.pruefungen : cand.pruefungen) {
    console.log(`${p.ok ? '✓' : '✗'} ${p.name} (${p.dauer_ms} ms)${p.fehler ? `: ${p.fehler}` : ''}`);
  }
  if (!cand.ok) {
    console.error(`Selbstprüfung fehlgeschlagen: ${cand.fehler}`);
    return 1;
  }
  if (modus === 'trocken') {
    console.log('Trockenlauf bestanden. Keine Änderung am aktiven Verzeichnis.');
    return 0;
  }

  let gibZustandFrei: (() => void) | undefined;
  try {
    gibZustandFrei = sperreZustand(e.worktrees);
  } catch {
    console.error('Dienst läuft noch. Für laufenden Dienst „--drain“ verwenden.');
    return 1;
  }
  try {
    const erg = await wendeUpdateAn({
      dirigentDir: o.dirigentDir,
      workflowPfad,
      worktrees: e.worktrees,
      konfig: e.update,
      freigabe: cand.freigabe,
    });
    if (!erg.ok) {
      console.error(`Update fehlgeschlagen (Rollback: ${erg.rollback}): ${erg.grund}`);
      return 1;
    }
    console.log(`Update angewendet (${cand.freigabe.zielSha.slice(0, 8)}).`);
    return 0;
  } finally {
    gibZustandFrei();
  }
}
