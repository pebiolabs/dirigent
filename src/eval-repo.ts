import { execFileSync, spawn } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { arbeitsbaum } from './hook.ts';
import { ohneToken } from './prozess.ts';

export type EvalRolle = 'zweitmeinung' | 'review' | 'plan' | 'bau';

export function sichererRelPfad(rel: string): string {
  if (!rel || typeof rel !== 'string' || rel.includes('\0') || rel.includes('\\') || isAbsolute(rel)) {
    throw new Error(`Ungültiger relativer Pfad: ${String(rel)}`);
  }
  const teile = rel.split('/');
  if (teile.some((t) => !t || t === '.' || t === '..' || t === '.git')) {
    throw new Error(`Unsicherer relativer Pfad abgewiesen: ${rel}`);
  }
  return teile.join('/');
}

export function pruefeOhneSymlink(basisDir: string, rel: string): string {
  const norm = sichererRelPfad(rel);
  const basisReal = realpathSync(basisDir);
  let cur = basisReal;
  const segmente = norm.split('/');
  for (let i = 0; i < segmente.length; i++) {
    cur = join(cur, segmente[i]);
    const st = lstatSync(cur, { throwIfNoEntry: false });
    if (!st) continue;
    if (st.isSymbolicLink()) {
      throw new Error(`Symlink im Zielpfad abgewiesen: ${rel}`);
    }
    if (i < segmente.length - 1 && !st.isDirectory()) {
      throw new Error(`Kein Verzeichnis im Zielpfad: ${rel}`);
    }
    if (i === segmente.length - 1 && !st.isFile()) {
      throw new Error(`Keine reguläre Datei im Zielpfad: ${rel}`);
    }
  }
  const ziel = resolve(basisReal, norm);
  const relBack = relative(basisReal, ziel);
  if (!relBack || relBack === '..' || relBack.startsWith('..' + sep) || isAbsolute(relBack)) {
    throw new Error(`Zielpfad außerhalb des Basisordners: ${rel}`);
  }
  return ziel;
}

export function schreibeFixtureDatei(basisDir: string, rel: string, inhalt: string, pruefeSymlinks = false) {
  const norm = sichererRelPfad(rel);
  const ziel = pruefeSymlinks ? pruefeOhneSymlink(basisDir, norm) : join(basisDir, norm);
  mkdirSync(dirname(ziel), { recursive: true });
  if (pruefeSymlinks) pruefeOhneSymlink(basisDir, norm);
  writeFileSync(ziel, inhalt);
}

export function pruefePatchPfade(patchText: string) {
  for (const zeile of patchText.split('\n')) {
    const diffMatch = /^diff --git a\/(.+?) b\/(.+)$/.exec(zeile);
    if (diffMatch) {
      sichererRelPfad(diffMatch[1]);
      sichererRelPfad(diffMatch[2]);
      continue;
    }
    const headerMatch = /^(?:---|\+\+\+) (.+)$/.exec(zeile);
    if (headerMatch) {
      const p = headerMatch[1].split('\t')[0].trim();
      if (p === '/dev/null') continue;
      if (!p.startsWith('a/') && !p.startsWith('b/')) {
        throw new Error(`Ungültiger Patch-Pfad: ${p}`);
      }
      sichererRelPfad(p.slice(2));
      continue;
    }
    const renameMatch = /^(?:rename|copy) (?:from|to) (.+)$/.exec(zeile);
    if (renameMatch) {
      sichererRelPfad(renameMatch[1].trim());
    }
  }
}

function gitSync(cwd: string, ...args: string[]): string {
  return execFileSync('git', ['-C', cwd, ...args], {
    encoding: 'utf8',
    env: ohneToken(),
    timeout: 30_000,
    killSignal: 'SIGKILL',
    maxBuffer: 16 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

export function pruefeGitRef(repo: string, ref: string): string {
  return gitSync(repo, 'rev-parse', '--verify', `${ref}^{commit}`).trim();
}

async function entpackeArchiv(repo: string, sha: string, ziel: string): Promise<void> {
  await new Promise<void>((ok, nein) => {
    const g = spawn('git', ['-C', repo, 'archive', '--format=tar', sha], { env: ohneToken(), stdio: ['ignore', 'pipe', 'pipe'] });
    const t = spawn('tar', ['-xf', '-', '-C', ziel], { env: ohneToken(), stdio: ['pipe', 'ignore', 'pipe'] });
    let gErr = '';
    let tErr = '';
    g.stderr.on('data', (d: Buffer) => { gErr = (gErr + d.toString()).slice(-500); });
    t.stderr.on('data', (d: Buffer) => { tErr = (tErr + d.toString()).slice(-500); });
    g.stdout.pipe(t.stdin);
    let gCode: number | null = null;
    let tCode: number | null = null;
    let fertig = false;
    const pruefe = () => {
      if (fertig || gCode === null || tCode === null) return;
      fertig = true;
      if (gCode !== 0) return nein(new Error(`git archive gescheitert (Exit ${gCode}): ${gErr.trim()}`));
      if (tCode !== 0) return nein(new Error(`tar gescheitert (Exit ${tCode}): ${tErr.trim()}`));
      ok();
    };
    g.on('error', (err) => { if (!fertig) { fertig = true; nein(err); } });
    t.on('error', (err) => { if (!fertig) { fertig = true; nein(err); } });
    g.on('exit', (c) => { gCode = c ?? 1; pruefe(); });
    t.on('exit', (c) => { tCode = c ?? 1; pruefe(); });
  });
}

export type MaterialisierterPlatz = {
  tmpRoot: string;
  ticket: string;
  worktree: string;
  ablage: string;
  zustand: string;
  basis: string;
  basisSha: string;
  headSha: string;
  quellShas: { ref?: string; basis?: string; head?: string; mergeBase?: string };
};

export async function materialisiereEvalArbeitsplatz(opt: {
  rolle: EvalRolle;
  basis: string;
  repo?: string;
  ref?: string;
  basisRef?: string;
  headRef?: string;
  dateien?: Record<string, string>;
  aenderungen?: Record<string, string>;
  loeschungen?: string[];
  patch?: string;
}): Promise<MaterialisierterPlatz> {
  const tmpRoot = mkdtempSync(join(tmpdir(), 'dirigent-eval-'));
  const ticket = 'EVAL-1';
  const worktree = join(tmpRoot, ticket);
  const ablage = join(tmpRoot, `${ticket}.ablage`);
  const zustand = join(tmpRoot, '.dirigent', ticket);
  mkdirSync(worktree, { recursive: true });
  mkdirSync(ablage, { recursive: true });
  mkdirSync(zustand, { recursive: true });

  try {
    gitSync(worktree, 'init', '-q', '-b', opt.basis);
    gitSync(worktree, 'config', 'user.name', 'dirigent-eval');
    gitSync(worktree, 'config', 'user.email', 'eval@dirigent.local');
    gitSync(worktree, 'config', 'commit.gpgsign', 'false');

    const quellShas: MaterialisierterPlatz['quellShas'] = {};

    if (opt.dateien) {
      for (const [rel, inhalt] of Object.entries(opt.dateien)) {
        schreibeFixtureDatei(worktree, rel, inhalt, false);
      }
      gitSync(worktree, 'add', '-Af');
      gitSync(worktree, 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'eval basis');
      const basisSha = gitSync(worktree, 'rev-parse', 'HEAD').trim();
      gitSync(worktree, 'update-ref', `refs/remotes/origin/${opt.basis}`, basisSha);
      gitSync(worktree, 'switch', '-q', '-c', `agent/${ticket}`);

      if (opt.rolle === 'review') {
        for (const [rel, inhalt] of Object.entries(opt.aenderungen ?? {})) {
          schreibeFixtureDatei(worktree, rel, inhalt, false);
        }
        for (const rel of opt.loeschungen ?? []) {
          rmSync(join(worktree, sichererRelPfad(rel)), { force: true });
        }
        if (opt.patch) {
          pruefePatchPfade(opt.patch);
          execFileSync('git', ['-C', worktree, 'apply', '--whitespace=nowarn', '-'], {
            input: opt.patch,
            env: ohneToken(),
            encoding: 'utf8',
            timeout: 30_000,
            killSignal: 'SIGKILL',
          });
        }
        gitSync(worktree, 'add', '-Af');
        gitSync(worktree, 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'eval aenderung');
      }
      const headSha = gitSync(worktree, 'rev-parse', 'HEAD').trim();
      return { tmpRoot, ticket, worktree, ablage, zustand, basis: opt.basis, basisSha, headSha, quellShas };
    }

    if (!opt.repo) throw new Error('Eval-Fall ohne dateien braucht repo');

    if (opt.rolle === 'review') {
      if (!opt.basisRef || !opt.headRef) throw new Error('review-Fall mit externem repo braucht basis_ref und head_ref');
      const rawBasisSha = pruefeGitRef(opt.repo, opt.basisRef);
      const rawHeadSha = pruefeGitRef(opt.repo, opt.headRef);
      let mergeBaseSha = '';
      try { mergeBaseSha = gitSync(opt.repo, 'merge-base', rawBasisSha, rawHeadSha).trim(); } catch {}
      const basisQuellSha = mergeBaseSha || rawBasisSha;
      quellShas.basis = rawBasisSha;
      quellShas.head = rawHeadSha;
      if (mergeBaseSha) quellShas.mergeBase = mergeBaseSha;

      await entpackeArchiv(opt.repo, basisQuellSha, worktree);
      gitSync(worktree, 'add', '-Af');
      gitSync(worktree, 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'eval basis');
      const basisSha = gitSync(worktree, 'rev-parse', 'HEAD').trim();
      gitSync(worktree, 'update-ref', `refs/remotes/origin/${opt.basis}`, basisSha);
      gitSync(worktree, 'switch', '-q', '-c', `agent/${ticket}`);
      gitSync(worktree, 'rm', '-rfq', '--ignore-unmatch', '.');
      await entpackeArchiv(opt.repo, rawHeadSha, worktree);
      gitSync(worktree, 'add', '-Af');
      gitSync(worktree, 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'eval head');
      const headSha = gitSync(worktree, 'rev-parse', 'HEAD').trim();
      return { tmpRoot, ticket, worktree, ablage, zustand, basis: opt.basis, basisSha, headSha, quellShas };
    }

    const ref = opt.ref ?? opt.basis;
    const refSha = pruefeGitRef(opt.repo, ref);
    quellShas.ref = refSha;
    await entpackeArchiv(opt.repo, refSha, worktree);
    gitSync(worktree, 'add', '-Af');
    gitSync(worktree, 'commit', '-q', '--no-verify', '--allow-empty', '-m', 'eval basis');
    const basisSha = gitSync(worktree, 'rev-parse', 'HEAD').trim();
    gitSync(worktree, 'update-ref', `refs/remotes/origin/${opt.basis}`, basisSha);
    gitSync(worktree, 'switch', '-q', '-c', `agent/${ticket}`);
    return { tmpRoot, ticket, worktree, ablage, zustand, basis: opt.basis, basisSha, headSha: basisSha, quellShas };
  } catch (err) {
    rmSync(tmpRoot, { recursive: true, force: true });
    throw err;
  }
}

export function pruefeUnveraendert(worktree: string, basisSha: string) {
  const head = gitSync(worktree, 'rev-parse', 'HEAD').trim();
  const status = gitSync(worktree, 'status', '--porcelain', '--untracked-files=all').trim();
  return { ok: head === basisSha && status === '', head, status };
}

export function sammleAenderungen(worktree: string, basisSha: string): string[] {
  const committed = gitSync(worktree, 'diff', '--name-only', '--no-renames', '-z', `${basisSha}..HEAD`).split('\0').filter(Boolean);
  const lokal = arbeitsbaum(worktree);
  return [...new Set([...committed, ...lokal])];
}

export function diffStat(worktree: string, basisSha: string): { zusaetze: number; loeschungen: number } {
  let zusaetze = 0;
  let loeschungen = 0;
  const numstat = gitSync(worktree, 'diff', '--numstat', '-z', basisSha).split('\0').filter(Boolean);
  for (const z of numstat) {
    const [a, l] = z.split('\t');
    const na = Number(a);
    const nl = Number(l);
    if (Number.isFinite(na)) zusaetze += na;
    if (Number.isFinite(nl)) loeschungen += nl;
  }
  const ungetrackt = gitSync(worktree, 'ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean);
  for (const rel of ungetrackt) {
    try {
      const p = join(worktree, rel);
      const st = lstatSync(p);
      if (!st.isFile() || st.size > 1_000_000) continue;
      const inhalt = readFileSync(p, 'utf8');
      if (inhalt.length > 0) {
        zusaetze += inhalt.endsWith('\n') ? inhalt.split('\n').length - 1 : inhalt.split('\n').length;
      }
    } catch {}
  }
  return { zusaetze, loeschungen };
}

export function diffText(worktree: string, basisSha: string): string {
  const teile: string[] = [];
  const diff = gitSync(worktree, 'diff', basisSha);
  if (diff) teile.push(diff);
  const ungetrackt = gitSync(worktree, 'ls-files', '--others', '--exclude-standard', '-z').split('\0').filter(Boolean);
  for (const rel of ungetrackt) {
    try {
      const p = join(worktree, rel);
      const st = lstatSync(p);
      if (!st.isFile() || st.size > 256 * 1024) continue;
      teile.push(`+++ ${rel}\n${readFileSync(p, 'utf8')}`);
    } catch {}
  }
  return teile.join('\n').slice(0, 512 * 1024);
}
