// Bootstrapping für Crash-Recovery und atomare Sperren — strikt OHNE externe npm-Abhängigkeiten (nur node:*),
// damit eine abgebrochene Update-Transaktion beim Start auch ohne node_modules wiederhergestellt wird.
import { createHash, randomUUID } from 'node:crypto';
import { execFileSync, spawn } from 'node:child_process';
import { existsSync, linkSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { bereinigeGeheimnisse } from './bereinige.ts';
import { liesSichereJsonDatei, schreibeSichereJsonDatei } from './limit.ts';
import { ohneToken } from './prozess.ts';

export type UpdateStatus =
  | 'unbekannt'
  | 'aktuell'
  | 'verfuegbar'
  | 'pruefe'
  | 'warte_auf_drain'
  | 'wende_an'
  | 'angewendet'
  | 'fehler'
  | 'rollback'
  | 'rollback_fehler'
  | 'dirty'
  | 'divergiert';

export type PruefErgebnis = {
  name: string;
  ok: boolean;
  dauer_ms: number;
  fehler?: string;
};

export type UpdateStand = {
  status: UpdateStatus;
  aktuell_sha: string | null;
  ziel_sha: string | null;
  commits_hinterher: number;
  commits: string[];
  geprueft_am: string | null;
  letztes_update_am: string | null;
  pruefungen: PruefErgebnis[];
  fehler: string | null;
};

export type UpdateTransaktion = {
  altSha: string;
  zielSha: string;
  rollbackNodeModules: string | null;
  begonnenAm: string;
};

export const SHA_RE = /^[0-9a-f]{40}$/;
export const GIT_SICHER_ARGS = [
  '-c', 'core.hooksPath=/dev/null',
  '-c', 'core.fsmonitor=false',
  '-c', 'filter.lfs.smudge=',
  '-c', 'filter.lfs.clean=',
];

export function bereinigeUpdateFehler(err: unknown): string {
  const raw = err instanceof Error ? err.message : String(err);
  return bereinigeGeheimnisse(raw, { query: 'url' })
    .replace(/[\r\n\x00-\x1f\x7f]+/g, ' ')
    .trim()
    .slice(0, 220);
}

export function leeresUpdateStand(): UpdateStand {
  return {
    status: 'unbekannt',
    aktuell_sha: null,
    ziel_sha: null,
    commits_hinterher: 0,
    commits: [],
    geprueft_am: null,
    letztes_update_am: null,
    pruefungen: [],
    fehler: null,
  };
}

export function ladeUpdateStand(pfad: string): UpdateStand {
  const def = leeresUpdateStand();
  try {
    const roh = liesSichereJsonDatei(pfad, 256 * 1024);
    if (!roh || typeof roh !== 'object' || Array.isArray(roh)) return def;
    const d = roh as Record<string, unknown>;
    const gueltigeStati = new Set<UpdateStatus>([
      'unbekannt', 'aktuell', 'verfuegbar', 'pruefe', 'warte_auf_drain', 'wende_an',
      'angewendet', 'fehler', 'rollback', 'rollback_fehler', 'dirty', 'divergiert',
    ]);
    return {
      status: typeof d.status === 'string' && gueltigeStati.has(d.status as UpdateStatus) ? (d.status as UpdateStatus) : 'unbekannt',
      aktuell_sha: typeof d.aktuell_sha === 'string' && SHA_RE.test(d.aktuell_sha) ? d.aktuell_sha : null,
      ziel_sha: typeof d.ziel_sha === 'string' && SHA_RE.test(d.ziel_sha) ? d.ziel_sha : null,
      commits_hinterher: typeof d.commits_hinterher === 'number' && Number.isInteger(d.commits_hinterher) ? d.commits_hinterher : 0,
      commits: Array.isArray(d.commits) ? d.commits.filter((c): c is string => typeof c === 'string').slice(0, 10) : [],
      geprueft_am: typeof d.geprueft_am === 'string' ? d.geprueft_am : null,
      letztes_update_am: typeof d.letztes_update_am === 'string' ? d.letztes_update_am : null,
      pruefungen: Array.isArray(d.pruefungen)
        ? d.pruefungen.filter((p): p is PruefErgebnis => !!p && typeof p === 'object' && typeof (p as PruefErgebnis).name === 'string' && typeof (p as PruefErgebnis).ok === 'boolean')
        : [],
      fehler: typeof d.fehler === 'string' ? d.fehler.slice(0, 220) : null,
    };
  } catch {
    return def;
  }
}

export function speichereUpdateStand(pfad: string, stand: UpdateStand): void {
  schreibeSichereJsonDatei(pfad, stand);
}

export async function fuehreAus(
  programm: string,
  args: string[],
  o: { cwd: string; env: Record<string, string | undefined>; timeout: number },
): Promise<{ code: number | null; stdout: string; stderr: string; timeout?: boolean }> {
  const kind = spawn(programm, args, {
    cwd: o.cwd,
    env: o.env,
    detached: true,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  let timedOut = false;
  return new Promise((resolveDone, rejectDone) => {
    const abbrechen = () => {
      timedOut = true;
      if (kind.pid) try { process.kill(-kind.pid, 'SIGKILL'); } catch {}
      kind.stdout.destroy();
      kind.stderr.destroy();
    };
    const frist = setTimeout(abbrechen, o.timeout).unref();
    kind.stdout.setEncoding('utf8').on('data', (t: string) => {
      if (stdout.length < 4 * 1024 * 1024) stdout += t;
    });
    kind.stderr.setEncoding('utf8').on('data', (t: string) => {
      stderr = (stderr + t).slice(-4096);
    });
    kind.on('error', (err) => {
      clearTimeout(frist);
      rejectDone(err);
    });
    kind.on('close', (code) => {
      clearTimeout(frist);
      resolveDone({ code, stdout, stderr, ...(timedOut ? { timeout: true } : {}) });
    });
  });
}

export async function gitRoh(dir: string, args: string[], timeout = 30_000) {
  return fuehreAus('git', [...GIT_SICHER_ARGS, ...args], { cwd: dir, env: ohneToken(), timeout });
}

export async function gitOk(dir: string, args: string[], timeout = 30_000): Promise<string> {
  const r = await gitRoh(dir, args, timeout);
  if (r.timeout) throw new Error(`git Timeout nach ${timeout} ms`);
  if (r.code !== 0) {
    throw new Error(`git ${args[0] ?? ''} gescheitert (Exit ${r.code}): ${r.stderr.trim() || r.stdout.trim()}`);
  }
  return r.stdout;
}

export function gitCommonDir(dirigentDir: string): string {
  const roh = execFileSync('git', [...GIT_SICHER_ARGS, '-C', dirigentDir, 'rev-parse', '--git-common-dir'], {
    encoding: 'utf8',
    timeout: 10_000,
    killSignal: 'SIGKILL',
    stdio: ['ignore', 'pipe', 'pipe'],
  }).trim();
  return resolve(dirigentDir, roh);
}

function procStartTicks(pid: number): string | null {
  try {
    const roh = readFileSync(`/proc/${pid}/stat`, 'utf8');
    const ende = roh.lastIndexOf(')');
    if (ende < 0) return null;
    return roh.slice(ende + 1).trim().split(/\s+/)[19] || null;
  } catch {
    return null;
  }
}

export function istLockLebendig(inhalt: string): { lebt: boolean; pid: number | null } {
  let pid: number | null = null;
  let startTicks: string | null = null;
  try {
    const d = JSON.parse(inhalt) as { pid?: unknown; startTicks?: unknown };
    if (typeof d?.pid === 'number') pid = d.pid;
    if (typeof d?.startTicks === 'string') startTicks = d.startTicks;
  } catch {
    const n = Number(inhalt.trim());
    if (Number.isInteger(n) && n > 0) pid = n;
  }
  if (!pid || !Number.isInteger(pid) || pid <= 0) return { lebt: false, pid: null };
  try {
    process.kill(pid, 0);
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EPERM') return { lebt: true, pid };
    return { lebt: false, pid };
  }
  if (startTicks !== null) {
    const aktuell = procStartTicks(pid);
    if (aktuell !== null && aktuell !== startTicks) return { lebt: false, pid };
  }
  return { lebt: true, pid };
}

// Atomare Lock-Akquisition + Übernahme verwaister Locks über inhaltsgehashte reclaim-Kette.
export function erwirbAtomareDateiSperre(o: {
  dir: string;
  dateiName: string;
  aktivMeldung: (pid: number | null) => string;
  startendMeldung: string;
  instanz?: string;
  mode?: number;
}): () => void {
  mkdirSync(o.dir, { recursive: true });
  const pfad = join(o.dir, o.dateiName);
  const hash12 = (s: string) => createHash('sha256').update(s).digest('hex').slice(0, 12);
  const token = randomUUID();
  const inhalt = JSON.stringify({
    pid: process.pid,
    token,
    startTicks: procStartTicks(process.pid),
    ...(o.instanz ? { instanz: o.instanz } : {}),
  }) + '\n';
  const tmp = join(o.dir, `${o.dateiName}.${process.pid}.${token}.tmp`);
  const reclaimTmp = join(o.dir, `${o.dateiName}.reclaim.${process.pid}.${token}.tmp`);
  writeFileSync(tmp, inhalt, o.mode ? { mode: o.mode } : undefined);
  try {
    try {
      linkSync(tmp, pfad);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err;
      let altRoh: string | null = null;
      try {
        altRoh = readFileSync(pfad, 'utf8');
      } catch (readErr) {
        if ((readErr as NodeJS.ErrnoException).code === 'ENOENT') {
          linkSync(tmp, pfad);
        } else {
          throw readErr;
        }
      }
      if (altRoh !== null) {
        const stand = istLockLebendig(altRoh);
        if (stand.lebt) throw new Error(o.aktivMeldung(stand.pid));
        writeFileSync(reclaimTmp, inhalt, o.mode ? { mode: o.mode } : undefined);
        const toteReclaims: { pfad: string; roh: string }[] = [];
        let eigenerReclaim = '';
        try {
          let ziel = altRoh;
          for (let versuch = 0; versuch < 8; versuch++) {
            const recPfad = join(o.dir, `${o.dateiName}.reclaim.${hash12(ziel)}`);
            try {
              linkSync(reclaimTmp, recPfad);
              eigenerReclaim = recPfad;
              break;
            } catch (recErr) {
              if ((recErr as NodeJS.ErrnoException).code !== 'EEXIST') throw recErr;
              let recRoh = '';
              try { recRoh = readFileSync(recPfad, 'utf8'); } catch {}
              if (!recRoh || istLockLebendig(recRoh).lebt) {
                throw new Error(o.startendMeldung);
              }
              toteReclaims.push({ pfad: recPfad, roh: recRoh });
              ziel = recRoh;
            }
          }
          if (!eigenerReclaim) throw new Error(o.startendMeldung);
          let aktuell: string | null = null;
          try { aktuell = readFileSync(pfad, 'utf8'); } catch {}
          if (aktuell !== null && (aktuell !== altRoh || istLockLebendig(aktuell).lebt)) {
            throw new Error(o.aktivMeldung(aktuell ? istLockLebendig(aktuell).pid : null));
          }
          rmSync(pfad, { force: true });
          linkSync(tmp, pfad);
        } finally {
          for (const t of toteReclaims) {
            try { if (readFileSync(t.pfad, 'utf8') === t.roh) rmSync(t.pfad, { force: true }); } catch {}
          }
          if (eigenerReclaim) {
            try {
              const d = JSON.parse(readFileSync(eigenerReclaim, 'utf8')) as { token?: unknown };
              if (d?.token === token) rmSync(eigenerReclaim, { force: true });
            } catch {}
          }
          rmSync(reclaimTmp, { force: true });
        }
      }
    }
  } finally {
    rmSync(tmp, { force: true });
  }
  return () => {
    try {
      const d = JSON.parse(readFileSync(pfad, 'utf8')) as { token?: unknown };
      if (d?.token === token) rmSync(pfad, { force: true });
    } catch {}
  };
}

// Installationsweite Sperre im .git common-dir verhindert parallele Updates zweier Dienste/CLIs.
export function sperreInstallation(dirigentDir: string): () => void {
  const common = gitCommonDir(dirigentDir);
  return erwirbAtomareDateiSperre({
    dir: common,
    dateiName: 'dirigent-update.lock',
    aktivMeldung: (pid) => `Update-Sperre aktiv (PID ${pid})`,
    startendMeldung: 'Update-Sperre wird bereits übernommen',
    mode: 0o600,
  });
}

// Liest `worktrees` aus WORKFLOW.md ohne smol-toml, damit Crash-Recovery ohne node_modules greift.
export function liesWorktreesAusWorkflowBootstrap(workflowPfad: string): string | null {
  try {
    const roh = readFileSync(workflowPfad, 'utf8');
    const ende = roh.search(/\r?\n---\r?\n/);
    const kopf = ende >= 0 ? roh.slice(0, ende) : roh;
    for (const zeile of kopf.split(/\r?\n/)) {
      const sauber = zeile.trim();
      if (!sauber || sauber.startsWith('#')) continue;
      if (sauber.startsWith('[')) break; // Top-Level-Bereich endet vor der ersten TOML-Tabelle.
      const dq = /^worktrees\s*=\s*"([^"\\]*(?:\\.[^"\\]*)*)"(?:\s*#.*)?$/.exec(sauber);
      if (dq) {
        const entpackt = dq[1].replace(/\\(.)/g, (_, c: string) => (c === 'n' ? '\n' : c === 't' ? '\t' : c));
        return entpackt ? resolve(entpackt) : null;
      }
      const sq = /^worktrees\s*=\s*'([^']*)'(?:\s*#.*)?$/.exec(sauber);
      if (sq) return sq[1] ? resolve(sq[1]) : null;
    }
    return null;
  } catch {
    return null;
  }
}

export async function fuehreRollbackAus(o: {
  dirigentDir: string;
  transaktionPfad: string;
  transaktion: UpdateTransaktion;
}): Promise<{ vollstaendig: boolean; fehler?: string }> {
  try {
    await gitOk(o.dirigentDir, ['reset', '--hard', o.transaktion.altSha], 30_000);
    const head = (await gitOk(o.dirigentDir, ['rev-parse', '--verify', 'HEAD^{commit}'])).trim();
    if (head !== o.transaktion.altSha) {
      throw new Error(`Rollback-HEAD ${head.slice(0, 8)} != ${o.transaktion.altSha.slice(0, 8)}`);
    }
    if (o.transaktion.rollbackNodeModules && existsSync(o.transaktion.rollbackNodeModules)) {
      const zielNm = join(o.dirigentDir, 'node_modules');
      rmSync(zielNm, { recursive: true, force: true });
      renameSync(o.transaktion.rollbackNodeModules, zielNm);
    }
    rmSync(o.transaktionPfad, { force: true });
    return { vollstaendig: true };
  } catch (err) {
    return { vollstaendig: false, fehler: bereinigeUpdateFehler(err) };
  }
}

export async function stelleUnterbrocheneTransaktionWiederHer(o: {
  dirigentDir: string;
  worktrees: string;
}): Promise<{ gefunden: boolean; vollstaendig: boolean; fehler?: string }> {
  const txPfad = join(o.worktrees, '.dirigent', 'update-transaktion.json');
  const standPfad = join(o.worktrees, '.dirigent', 'update.json');
  let tx: UpdateTransaktion | null = null;
  try {
    const roh = liesSichereJsonDatei(txPfad, 64 * 1024);
    if (!roh) return { gefunden: false, vollstaendig: true };
    const d = roh as Record<string, unknown>;
    if (typeof d.altSha !== 'string' || !SHA_RE.test(d.altSha) || typeof d.zielSha !== 'string' || !SHA_RE.test(d.zielSha)) {
      throw new Error('Ungültige update-transaktion.json');
    }
    tx = {
      altSha: d.altSha,
      zielSha: d.zielSha,
      rollbackNodeModules: typeof d.rollbackNodeModules === 'string' ? d.rollbackNodeModules : null,
      begonnenAm: typeof d.begonnenAm === 'string' ? d.begonnenAm : new Date().toISOString(),
    };
  } catch (err) {
    return { gefunden: true, vollstaendig: false, fehler: bereinigeUpdateFehler(err) };
  }

  let gibFrei: (() => void) | undefined;
  try {
    gibFrei = sperreInstallation(o.dirigentDir);
    const rb = await fuehreRollbackAus({ dirigentDir: o.dirigentDir, transaktionPfad: txPfad, transaktion: tx });
    const stand = ladeUpdateStand(standPfad);
    stand.aktuell_sha = rb.vollstaendig ? tx.altSha : stand.aktuell_sha;
    stand.status = rb.vollstaendig ? 'rollback' : 'rollback_fehler';
    stand.fehler = rb.vollstaendig ? 'Unterbrochenes Update beim Start zurückgerollt' : (rb.fehler ?? 'Rollback gescheitert');
    speichereUpdateStand(standPfad, stand);
    return { gefunden: true, ...rb };
  } catch (err) {
    return { gefunden: true, vollstaendig: false, fehler: bereinigeUpdateFehler(err) };
  } finally {
    gibFrei?.();
  }
}
