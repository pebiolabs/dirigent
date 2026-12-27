import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brauche } from '../test/brauche.ts';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { eigeneTickets, entschlacke, freiGb, gibtEs, pfade, raeumeAb as abr, richteEin, sperreZustand, wiederholeTestDbStopps } from './arbeitsplatz.ts';
import type { Einstellungen } from './config.ts';
import { befehl, ohneUrl, sammler } from './prozess.ts';
import { instanzVon, liesStand, offeneStopps, starteTestDb, stoppeTestDb } from './testdb.ts';
import { TRACKER } from '../test/konfig.ts';

const raeumeAb = (e: Einstellungen, ticket: string) => abr(e, ticket, () => false);
const w = mkdtempSync(join(tmpdir(), 'dirigent-ap-'));
const repo = join(w, 'repo');
const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
mkdirSync(repo);
git('init', '-q', '-b', 'main');
git('remote', 'add', 'origin', repo);
git('config', 'user.name', 'test');
git('config', 'user.email', 'test@example.org');
writeFileSync(join(repo, '.gitignore'), 'gebaut/\n');
git('add', '.');
git('commit', '-qm', 'x');
git('fetch', '-q', 'origin');

const e = { repo, worktrees: join(w, 'wt'), aufbau: 'mkdir -p gebaut && echo aufbau >> ../aufbau.log', tracker: TRACKER, zeitzone: 'Europe/Berlin' } as Einstellungen;

test('richteEin idempotent, entschlacke, Branch bleibt, raeumeAb', async () => {
  const { worktree, ablage } = pfade(e, 'PROJ-1');
  assert.equal(await gibtEs(e, 'PROJ-1'), false);
  await richteEin(e, 'PROJ-1', true);
  await richteEin(e, 'PROJ-1', true);
  assert.equal(execFileSync('grep', ['-c', 'aufbau', join(e.worktrees, 'aufbau.log')], { encoding: 'utf8' }).trim(), '1');
  assert.equal(git('-C', worktree, 'branch', '--show-current').trim(), 'agent/PROJ-1');
  assert.ok(existsSync(join(pfade(e, 'PROJ-1').zustand, 'aufgebaut')));

  await entschlacke(e, 'PROJ-1');
  assert.equal(existsSync(join(worktree, 'gebaut')), false);
  assert.equal(existsSync(join(pfade(e, 'PROJ-1').zustand, 'aufgebaut')), false);

  git('worktree', 'remove', '--force', worktree);
  await richteEin(e, 'PROJ-1', true);
  assert.equal(git('-C', worktree, 'branch', '--show-current').trim(), 'agent/PROJ-1');
  mkdirSync(join(e.worktrees, 'fremd'));
  assert.deepEqual(await eigeneTickets(e), ['PROJ-1']);

  git('branch', 'agent/PROJ-1-2');
  git('branch', 'agent/PROJ-1-x');
  await raeumeAb(e, 'PROJ-1');
  await raeumeAb(e, 'PROJ-1');
  assert.equal(existsSync(worktree) || existsSync(ablage), false);
  assert.equal(git('branch', '--list', 'agent/PROJ-1*', '--format=%(refname:short)').trim(), 'agent/PROJ-1-x');
});

test('streng: Anlegen und Aufräumen ersetzen .git/config nicht (in laufenden Hüllen nur lesend eingehängt)', async (t) => {
  const s: Einstellungen = { ...e, isolation: 'streng' };
  const config = join(repo, '.git/config');
  const stand = () => `${statSync(config).ino} ${readFileSync(config, 'utf8')}`;
  const vorher = stand();
  await richteEin(s, 'PROJ-60', false);
  assert.equal(stand(), vorher);
  assert.equal(git('rev-parse', 'agent/PROJ-60'), git('rev-parse', 'origin/main'));
  // Ein Folgezweig, der anderswo ausgecheckt ist, bleibt stehen, samt Zustand (wie bei branch -D).
  const fremd = join(w, 'fremd-60');
  git('worktree', 'add', '-q', '-b', 'agent/PROJ-60-2', fremd, 'main');
  const log = t.mock.method(console, 'error', () => {});
  await raeumeAb(s, 'PROJ-60');
  assert.match(log.mock.calls.at(-1)!.arguments[0], /Zweig noch ausgecheckt/);
  assert.ok(existsSync(pfade(s, 'PROJ-60').zustand));
  assert.match(git('branch', '--list', 'agent/PROJ-60*'), /PROJ-60\n[\s\S]*PROJ-60-2/);
  git('worktree', 'remove', '--force', fremd);
  git('branch', '-D', 'agent/PROJ-60', 'agent/PROJ-60-2');
  await richteEin(s, 'PROJ-61', false);
  git('branch', '--no-track', 'agent/PROJ-61-2', 'main');
  const mitte = stand();
  await raeumeAb(s, 'PROJ-61');
  assert.equal(stand(), mitte);
  assert.equal(git('branch', '--list', 'agent/PROJ-61*'), '');
  assert.equal(existsSync(pfade(s, 'PROJ-61').worktree), false);
});

test('Aufbau-Fehler wirft mit dem Ende der Ausgabe; ungültige Tickets; freiGb', async () => {
  await assert.rejects(richteEin({ ...e, aufbau: 'echo kaputt-xyz >&2; exit 3' }, 'PROJ-2', true), /Exit 3.*kaputt-xyz/s);
  assert.equal(existsSync(join(pfade(e, 'PROJ-2').zustand, 'aufgebaut')), false);
  await richteEin({ ...e, aufbau: 'exit 3' }, 'PROJ-3', false);
  assert.ok(await gibtEs(e, 'PROJ-3'));
  assert.equal(existsSync(join(pfade(e, 'PROJ-3').zustand, 'aufgebaut')), false);
  assert.throws(() => pfade(e, '../x'), /ungültige Ticket-ID/);
  assert.ok(freiGb(w) > 0);
});

test('Test-DB: vor jedem Bau-Lauf (auch mit Marker), nicht in der Plan-Phase, URL zurück; ab beim Entschlacken, danach nichts mehr zu stoppen', async () => {
  const log = join(w, 'db.log');
  const url = 'postgres://jobmanagement:test@localhost:5999/jobmanagement_test';
  const mitDb = { ...e, testdb: `echo up >> ${log}; echo "> laerm"; echo "export TEST_DATABASE_URL=${url}"`, testdb_ab: `echo ab >> ${log}` };
  const zeilen = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  assert.deepEqual(await richteEin(mitDb, 'PROJ-5', false), {});
  assert.deepEqual(zeilen(), []);
  assert.deepEqual(await richteEin(mitDb, 'PROJ-5', true), { TEST_DATABASE_URL: url, DIRIGENT_INSTANZ: instanzVon(e) });
  assert.deepEqual(await richteEin(mitDb, 'PROJ-5', true), { TEST_DATABASE_URL: url, DIRIGENT_INSTANZ: instanzVon(e) });
  assert.deepEqual(zeilen(), ['up', 'ab', 'up']); // vor jedem Start erst die gespeicherte Instanz stoppen
  await entschlacke(mitDb, 'PROJ-5');
  await raeumeAb(mitDb, 'PROJ-5'); // DB schon gestoppt (Stand weg): kein zweites „ab“
  await raeumeAb(mitDb, 'PROJ-5');
  assert.deepEqual(zeilen(), ['up', 'ab', 'up', 'ab']);
  // Test-DB-Fehler halten nicht an: kein Wurf, die Session bekommt den Grund (einzeilig, höchstens 300 Zeichen).
  assert.deepEqual(await richteEin({ ...mitDb, testdb: 'echo nichts' }, 'PROJ-6', true),
    { DIRIGENT_TESTDB_FEHLER: 'Test-DB: 0 Zeilen „export TEST_DATABASE_URL=…“ auf stdout, erwartet genau eine', DIRIGENT_INSTANZ: instanzVon(e) });
  const kaputt = await richteEin({ ...mitDb, testdb: `printf 'Error\\n  unauthorized\\n' >&2; printf '%0400d' 0 >&2; exit 1` }, 'PROJ-6', true);
  assert.deepEqual(Object.keys(kaputt), ['DIRIGENT_TESTDB_FEHLER', 'DIRIGENT_INSTANZ']);
  assert.match(kaputt.DIRIGENT_TESTDB_FEHLER, /^Test-DB gescheitert \(Exit 1\): Error unauthorized 0/);
  assert.equal(kaputt.DIRIGENT_TESTDB_FEHLER.length, 300);
  assert.doesNotMatch(kaputt.DIRIGENT_TESTDB_FEHLER, /\n/);
  // Der einmalige Aufbau wirft weiter.
  await assert.rejects(richteEin({ ...mitDb, aufbau: 'exit 4' }, 'PROJ-7', true), /Aufbau gescheitert \(Exit 4\)/);
  await raeumeAb(mitDb, 'PROJ-7');
  // Auch nach Fehlstart (ohne URL) stoppt das Aufräumen mit dem gespeicherten Stand.
  await raeumeAb(mitDb, 'PROJ-6');
  assert.equal(await gibtEs(e, 'PROJ-6'), false);
  // „ab“ vor dem zweiten Fehlstart und beim Aufräumen.
  assert.deepEqual(zeilen(), ['up', 'ab', 'up', 'ab', 'ab', 'ab']);
  assert.equal(liesStand(e, 'PROJ-6'), undefined);
});

test('Lockfile geändert: Aufbau erneut, Stand im Marker; unverändert nichts; Fehler wirft und Stand bleibt alt', async () => {
  const log = join(e.worktrees, 'lock.log');
  const mitLog = { ...e, aufbau: 'echo aufbau >> ../lock.log' };
  const zahl = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n').length : 0);
  const { worktree } = pfade(e, 'PROJ-8');
  const stand = () => readFileSync(join(pfade(e, 'PROJ-8').zustand, 'aufgebaut'), 'utf8').split('\n')[1];
  await richteEin(mitLog, 'PROJ-8', false);
  writeFileSync(join(worktree, 'pnpm-lock.yaml'), 'a\n');
  await richteEin(mitLog, 'PROJ-8', true);
  await richteEin(mitLog, 'PROJ-8', true);
  assert.equal(zahl(), 1);
  const standA = stand();
  assert.match(standA, /^[0-9a-f]{64}$/);

  writeFileSync(join(worktree, 'pnpm-lock.yaml'), 'b\n'); // wie nach `git merge origin/main` in der Session
  await richteEin(mitLog, 'PROJ-8', true);
  assert.equal(zahl(), 2);
  const standB = stand();
  assert.notEqual(standB, standA);
  await richteEin(mitLog, 'PROJ-8', true);
  assert.equal(zahl(), 2);

  writeFileSync(join(worktree, 'pnpm-lock.yaml'), 'c\n');
  await assert.rejects(richteEin({ ...e, aufbau: 'echo lock-kaputt >&2; exit 5' }, 'PROJ-8', true), /Aufbau gescheitert \(Exit 5\).*lock-kaputt/s);
  assert.equal(stand(), standB);
  await richteEin(mitLog, 'PROJ-8', true);
  assert.equal(zahl(), 3);
  await raeumeAb(e, 'PROJ-8');
});

test('entschlacke mit min_frei_gb: stoppt Test-DB immer, räumt gebaut/aufgebaut nur bei Platzmangel', async () => {
  const log = join(e.worktrees, 'db-entschlacke.log');
  const mitDb = { ...e, testdb: 'echo export TEST_DATABASE_URL=pg://x', testdb_ab: `echo ab >> ${log}` };
  const zeilen = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);

  await richteEin(mitDb, 'PROJ-100', true);
  const { worktree } = pfade(mitDb, 'PROJ-100');
  assert.ok(existsSync(join(worktree, 'gebaut')));
  assert.ok(existsSync(join(pfade(e, 'PROJ-100').zustand, 'aufgebaut')));

  await entschlacke({ ...mitDb, min_frei_gb: 5 }, 'PROJ-100', 15);
  assert.equal(existsSync(join(worktree, 'gebaut')), true);
  assert.ok(existsSync(join(pfade(e, 'PROJ-100').zustand, 'aufgebaut')));
  assert.deepEqual(zeilen(), ['ab']);

  await richteEin(mitDb, 'PROJ-100', true); // nächster Bau-Lauf: DB wieder hoch
  await entschlacke({ ...mitDb, min_frei_gb: 5 }, 'PROJ-100', 10);
  assert.equal(existsSync(join(worktree, 'gebaut')), false);
  assert.equal(existsSync(join(pfade(e, 'PROJ-100').zustand, 'aufgebaut')), false);
  assert.deepEqual(zeilen(), ['ab', 'ab']);

  await raeumeAb(mitDb, 'PROJ-100');
});

test('raeumeAb: Rettungs-Tag nur bei Commits, die auf keinem Remote-Zweig liegen', async () => {
  const tags = () => git('tag', '--list', 'rettung/PROJ-4?-*').trim().split('\n').filter(Boolean);
  const commit = async (t: string) => {
    await richteEin(e, t, false);
    const wt = pfade(e, t).worktree;
    writeFileSync(join(wt, `${t}.txt`), t);
    git('-C', wt, 'add', '.');
    git('-C', wt, 'commit', '-qm', t);
    return git('-C', wt, 'rev-parse', 'HEAD').trim();
  };
  // Ohne eigene Commits: kein Tag.
  await richteEin(e, 'PROJ-40', false);
  await raeumeAb(e, 'PROJ-40');
  assert.deepEqual(tags(), []);
  // Gepusht (Remote-Zweig origin/agent/PROJ-41 vorhanden): kein Tag.
  await commit('PROJ-41');
  git('fetch', '-q', 'origin', 'agent/PROJ-41:refs/remotes/origin/agent/PROJ-41');
  await raeumeAb(e, 'PROJ-41');
  assert.deepEqual(tags(), []);
  // Ungepusht, auch auf einem Nachbesserungs-Zweig: Tag auf genau diesen Commit, Zweig danach gelöscht.
  const sha = await commit('PROJ-42');
  git('branch', 'agent/PROJ-42-3', 'agent/PROJ-42');
  await raeumeAb(e, 'PROJ-42');
  const t = tags();
  assert.equal(t.length, 2, t.join(','));
  assert.ok(t.some((x) => /^rettung\/PROJ-42-\d{8}-\d{4}$/.test(x)), t.join(','));
  assert.ok(t.some((x) => /^rettung\/PROJ-42-3-\d{8}-\d{4}$/.test(x)), t.join(','));
  for (const x of t) assert.equal(git('rev-parse', `${x}^{commit}`).trim(), sha);
  assert.equal(git('branch', '--list', 'agent/PROJ-42*').trim(), '');
});

test('Aufräumen sichert Änderungen und neue Dateien auf dem aktuellen Agent-Zweig vor dem Löschen', async () => {
  const id = 'PROJ-501';
  const { worktree, ablage, zustand } = pfade(e, id);
  await richteEin(e, id, true);
  git('-C', worktree, 'switch', '-qc', 'agent/PROJ-501-2');
  writeFileSync(join(zustand, 'zustand.json'), '{}');
  writeFileSync(join(worktree, '.gitignore'), 'gebaut/\nneu/\n');
  writeFileSync(join(worktree, 'neu.txt'), 'neu');
  const hook = join(repo, '.git/hooks/pre-commit');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  try {
    await raeumeAb(e, id);
  } finally { rmSync(hook); }
  const tag = git('tag', '--list', 'rettung/PROJ-501-2-*').trim();
  assert.ok(tag);
  assert.equal(git('show', tag + ':neu.txt'), 'neu');
  assert.equal(git('show', tag + ':.gitignore'), 'gebaut/\nneu/\n');
  assert.equal(git('branch', '--list', 'agent/PROJ-501*'), '');
  assert.ok(![worktree, ablage, zustand].some(existsSync));
});

test('Session, Scope-Fehler, Commit- oder Tag-Fehler: nichts löschen, Grund loggen', async (t) => {
  const id = 'PROJ-502';
  const { worktree, ablage } = pfade(e, id);
  await richteEin(e, id, false);
  writeFileSync(join(worktree, 'neu.txt'), 'neu');
  const log = t.mock.method(console, 'error', () => {});
  const bleibt = (grund: RegExp) => {
    assert.match(log.mock.calls.at(-1)!.arguments[0], grund);
    assert.ok(existsSync(ablage));
    assert.equal(readFileSync(join(worktree, 'neu.txt'), 'utf8'), 'neu');
    assert.ok(git('branch', '--list', 'agent/PROJ-502'));
  };
  await abr(e, id, () => true);
  bleibt(/Session läuft/);
  await abr(e, id, () => { throw new Error('Scopes unbekannt'); });
  bleibt(/Scopes unbekannt/);
  assert.match(git('-C', worktree, 'status', '--porcelain'), /^\?\?/);
  const hook = join(repo, '.git/hooks/prepare-commit-msg');
  writeFileSync(hook, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
  try { await raeumeAb(e, id); } finally { rmSync(hook); }
  bleibt(/commit --no-verify/);
  const sperre = join(repo, '.git/hooks/reference-transaction');
  writeFileSync(sperre, '#!/bin/sh\nif grep -q refs/tags/rettung/; then exit 1; fi\n', { mode: 0o755 });
  try { await raeumeAb(e, id); } finally { rmSync(sperre); }
  bleibt(/tag rettung/);
  assert.equal(git('show', 'agent/PROJ-502:neu.txt'), 'neu');
});

test('Aufbau erhält weder Installations- noch Diensttoken', async () => {
  const alt = process.env;
  process.env = { ...alt, YOUTRACK_TOKEN: 'dienst', YOUTRACK_API_TOKEN: 'installation', GH_TOKEN: 'gh', GITHUB_TOKEN: 'gh', GH_ENTERPRISE_TOKEN: 'gh', GITHUB_ENTERPRISE_TOKEN: 'gh' };
  try {
    await richteEin({ ...e, aufbau: 'test -z "$YOUTRACK_TOKEN$YOUTRACK_API_TOKEN$GH_TOKEN$GITHUB_TOKEN$GH_ENTERPRISE_TOKEN$GITHUB_ENTERPRISE_TOKEN"' }, 'PROJ-503', true);
  } finally { process.env = alt; }
});

test('sperreZustand: blockiert zweite Instanz bei lebender PID, übernimmt verwaisten/PID-reused Lock, löscht nie fremden Lock', () => {
  const wt = mkdtempSync(join(tmpdir(), 'dirigent-lock-'));
  const lockPfad = join(wt, '.dirigent', 'dirigent.lock');
  const gibFrei = sperreZustand(wt);
  const daten1 = JSON.parse(readFileSync(lockPfad, 'utf8'));
  assert.equal(daten1.pid, process.pid);
  assert.equal(typeof daten1.token, 'string');
  assert.throws(() => sperreZustand(wt), /dirigent läuft bereits.*PID/);
  gibFrei();
  gibFrei(); // idempotent
  assert.equal(existsSync(lockPfad), false);

  // Verwaiste Lock-Datei (tote PID) wird übernommen; älterer gibFrei löscht neuen Lock nicht!
  mkdirSync(join(wt, '.dirigent'), { recursive: true });
  writeFileSync(lockPfad, '999999\n');
  const gibFrei2 = sperreZustand(wt);
  const daten2 = JSON.parse(readFileSync(lockPfad, 'utf8'));
  assert.equal(daten2.pid, process.pid);
  assert.notEqual(daten2.token, daten1.token);
  gibFrei(); // altes Token darf neuen Lock nicht entfernen
  assert.equal(existsSync(lockPfad), true);

  // PID-Wiederverwendung (lebende eigene PID, aber andere startTicks) wird als verwaist erkannt
  writeFileSync(lockPfad, JSON.stringify({ pid: process.pid, token: 'fremd', startTicks: '0' }) + '\n');
  const gibFrei3 = sperreZustand(wt);
  const daten3 = JSON.parse(readFileSync(lockPfad, 'utf8'));
  assert.equal(daten3.pid, process.pid);
  assert.notEqual(daten3.token, 'fremd');
  gibFrei2();
  assert.equal(existsSync(lockPfad), true);
  gibFrei3();
  assert.equal(existsSync(lockPfad), false);

  // Verwaiste reclaim-Datei (tote PID) wird übernommen, lebende reclaim-Datei blockiert
  writeFileSync(lockPfad, '999999\n');
  const reclaimPfad = join(wt, '.dirigent', `dirigent.lock.reclaim.${createHash('sha256').update('999999\n').digest('hex').slice(0, 12)}`);
  writeFileSync(reclaimPfad, JSON.stringify({ pid: process.pid, token: 'live-rec', startTicks: null }) + '\n');
  assert.throws(() => sperreZustand(wt), /dirigent startet gerade bereits/);
  writeFileSync(reclaimPfad, '999998\n');
  const gibFrei4 = sperreZustand(wt);
  assert.equal(existsSync(reclaimPfad), false);
  gibFrei4();
  rmSync(wt, { recursive: true });
});

// Eigenes Wegwerf-Repo je Test-DB-Test: origin = das Repo selbst, Commits auf main + fetch = neuer Basis-Stand.
function dbRepo(dateien: Record<string, string>) {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-tdb-'));
  const r = join(d, 'repo');
  const g = (...a: string[]) => execFileSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  mkdirSync(r);
  g('init', '-q', '-b', 'main');
  g('remote', 'add', 'origin', r);
  const commit = (f: Record<string, string>) => {
    for (const [n, inhalt] of Object.entries(f)) writeFileSync(join(r, n), inhalt);
    g('add', '.');
    g('commit', '-qm', 'x');
    g('fetch', '-q', 'origin');
    return g('rev-parse', 'HEAD').trim();
  };
  const c1 = commit(dateien);
  const x = { repo: r, worktrees: join(d, 'wt'), aufbau: 'true', tracker: TRACKER, zeitzone: 'Europe/Berlin' } as Einstellungen;
  return { d, x, g, commit, c1 };
}

test('Test-DB als Dienst: Start aus dem archivierten Basis-Stand (Worktree-Änderung wirkt nicht), Umgebung exakt Positivliste, privater Ordner', async () => {
  const { d, x, c1, commit } = dbRepo({ 'db.sh': '' });
  const envLog = join(d, 'env.log');
  const c2 = commit({ 'db.sh': `env > ${envLog}\necho "export TEST_DATABASE_URL=pg://basis-$DIRIGENT_TICKET"\n` });
  const mitDb = { ...x, testdb: 'sh db.sh', testdb_ab: 'true' };
  const alt = process.env;
  process.env = { ...alt, TEST_DB_PORT: '1', COMPOSE_PROJECT_NAME: 'fremd', DOCKER_HOST: 'tcp://x', GH_TOKEN: 'gh', DIRIGENT_WORKTREE: 'w' };
  try {
    assert.deepEqual(await richteEin(mitDb, 'PROJ-1', true), { TEST_DATABASE_URL: 'pg://basis-PROJ-1', DIRIGENT_INSTANZ: instanzVon(x) });
    // Die Session ändert db.sh im Worktree: der nächste Start nimmt trotzdem den Stand aus origin/main.
    writeFileSync(join(pfade(x, 'PROJ-1').worktree, 'db.sh'), 'echo "export TEST_DATABASE_URL=pg://worktree"\n');
    assert.deepEqual(await richteEin(mitDb, 'PROJ-1', true), { TEST_DATABASE_URL: 'pg://basis-PROJ-1', DIRIGENT_INSTANZ: instanzVon(x) });
  } finally { process.env = alt; }
  const env = Object.fromEntries(readFileSync(envLog, 'utf8').trim().split('\n').map((z) => [z.slice(0, z.indexOf('=')), z.slice(z.indexOf('=') + 1)]));
  for (const k of ['PWD', 'OLDPWD', 'SHLVL', '_']) delete env[k]; // setzt die Shell selbst
  assert.deepEqual(Object.keys(env).sort(), ['DIRIGENT_INSTANZ', 'DIRIGENT_TICKET', 'HOME', 'LANG', 'PATH']);
  assert.equal(env.DIRIGENT_TICKET, 'PROJ-1');
  assert.match(env.DIRIGENT_INSTANZ, /^[0-9a-f]{12}$/);
  assert.equal(env.DIRIGENT_INSTANZ, instanzVon(x));
  const s = liesStand(x, 'PROJ-1')!;
  assert.equal(s.commit, c2);
  assert.notEqual(s.commit, c1);
  assert.equal(s.kopie, join(x.worktrees, '.dirigent', 'testdb', 'PROJ-1', `kopie-${s.commit}`));
  for (const p of [join(x.worktrees, '.dirigent', 'testdb'), join(x.worktrees, '.dirigent', 'testdb', 'PROJ-1')]) assert.equal(lstatSync(p).mode & 0o777, 0o700);
  await raeumeAb(mitDb, 'PROJ-1');
  assert.equal(liesStand(x, 'PROJ-1'), undefined);
  rmSync(d, { recursive: true });
});

test('Test-DB: nur stdout, genau eine Exportzeile; URL nie im Fehlertext', async () => {
  const { d, x } = dbRepo({ 'a.txt': 'a' });
  const mit = (testdb: string) => ({ ...x, testdb, testdb_ab: 'true' });
  await assert.rejects(starteTestDb(mit('echo "export TEST_DATABASE_URL=pg://a"; echo "export TEST_DATABASE_URL=pg://b"'), 'PROJ-2'), /2 Zeilen .*genau eine/);
  // Eine Exportzeile auf stderr zählt nicht.
  await assert.rejects(starteTestDb(mit('echo "export TEST_DATABASE_URL=pg://stderr" >&2'), 'PROJ-2'), (err: Error) => /0 Zeilen/.test(err.message) && !err.message.includes('pg://'));
  assert.equal(await starteTestDb(mit('echo "export TEST_DATABASE_URL=pg://x" >&2; echo laerm; echo "export TEST_DATABASE_URL=pg://ok"'), 'PROJ-2'), 'pg://ok');
  const r = await richteEin(mit('echo "postgres://nutzer:geheimwert@127.0.0.1:5999/db" >&2; exit 2'), 'PROJ-2', true);
  assert.deepEqual(Object.keys(r), ['DIRIGENT_TESTDB_FEHLER', 'DIRIGENT_INSTANZ']);
  assert.match(r.DIRIGENT_TESTDB_FEHLER, /^Test-DB gescheitert \(Exit 2\): <URL>/);
  assert.doesNotMatch(r.DIRIGENT_TESTDB_FEHLER, /geheimwert/);
  await raeumeAb(x, 'PROJ-2');
  rmSync(d, { recursive: true });
});

test('Test-DB: Basiswechsel stoppt zuerst die alte Instanz mit ihrem gespeicherten Stand; Stopp ohne Worktree; Stopp-Fehler behält den Stand', async () => {
  const { d, x, c1, commit } = dbRepo({ 'v.txt': 'eins' });
  const log = join(d, 'db.log');
  const ok = join(d, 'ok');
  const zeilen = () => (existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : []);
  // ab liest v.txt aus SEINER Kopie: so zeigt das Log, mit welchem Stand gestoppt wurde.
  const mitDb = { ...x, testdb: `echo "up $(cat v.txt)" >> ${log}; echo export TEST_DATABASE_URL=pg://x`, testdb_ab: `test -f ${ok} && echo "ab $(cat v.txt)" >> ${log}` };
  writeFileSync(ok, '');
  await starteTestDb(mitDb, 'PROJ-3');
  assert.equal(liesStand(x, 'PROJ-3')!.commit, c1);
  const c2 = commit({ 'v.txt': 'zwei' });
  // Auch eine geänderte Einstellung testdb_ab gilt erst für die neue Instanz; die alte stoppt mit dem gespeicherten Befehl.
  await starteTestDb({ ...mitDb, testdb_ab: `echo "neu $(cat v.txt)" >> ${log}` }, 'PROJ-3');
  assert.deepEqual(zeilen(), ['up eins', 'ab eins', 'up zwei']);
  assert.equal(liesStand(x, 'PROJ-3')!.commit, c2);
  await stoppeTestDb(x, 'PROJ-3');
  assert.deepEqual(zeilen(), ['up eins', 'ab eins', 'up zwei', 'neu zwei']);

  // Stopp scheitert: Stand bleibt, eigeneTickets meldet das Ticket auch ohne Worktree, das nächste Aufräumen wiederholt den Stopp.
  rmSync(ok);
  assert.deepEqual(await richteEin(mitDb, 'PROJ-4', true), { TEST_DATABASE_URL: 'pg://x', DIRIGENT_INSTANZ: instanzVon(x) });
  await raeumeAb(mitDb, 'PROJ-4');
  assert.equal(await gibtEs(x, 'PROJ-4'), false, 'übriges Aufräumen läuft trotz Stopp-Fehler durch');
  assert.ok(liesStand(x, 'PROJ-4'));
  assert.deepEqual(await eigeneTickets(x), ['PROJ-4']);
  // Basiswechsel bei gescheitertem Stopp: keine zweite Instanz daneben.
  commit({ 'v.txt': 'drei' });
  await assert.rejects(starteTestDb(mitDb, 'PROJ-4'), /Test-DB ab gescheitert/);
  assert.equal(liesStand(x, 'PROJ-4')!.commit, c2);
  assert.deepEqual(offeneStopps(x), ['PROJ-4']);
  writeFileSync(ok, '');
  // Wiederholung je Takt (unabhängig vom Ticketstatus): nicht, solange eine Session läuft; danach ja, auch ohne Worktree.
  const gefragt: string[] = [];
  await wiederholeTestDbStopps(x, (t) => { gefragt.push(t); return true; });
  assert.ok(liesStand(x, 'PROJ-4'));
  await wiederholeTestDbStopps(x, () => false);
  assert.deepEqual(gefragt, ['PROJ-4']);
  assert.equal(liesStand(x, 'PROJ-4'), undefined);
  assert.deepEqual(offeneStopps(x), []);
  assert.deepEqual(await eigeneTickets(x), []);
  assert.deepEqual(zeilen().slice(-1), ['ab zwei']);
  rmSync(d, { recursive: true });
});

test('testdb_schema: läuft im Worktree mit TEST_DATABASE_URL in der Umgebung; Schemafehler → keine URL an die Session, URL nicht im Fehler', async () => {
  const { d, x } = dbRepo({ 'a.txt': 'a' });
  const url = 'postgres://t:geheimwert@127.0.0.1:5999/t';
  const mitDb = { ...x, testdb: `echo export TEST_DATABASE_URL=${url}`, testdb_ab: 'true', testdb_schema: 'printf "%s\\n" "$TEST_DATABASE_URL" "$PWD" "$DIRIGENT_TICKET" "$DIRIGENT_INSTANZ" > schema.out' };
  assert.deepEqual(await richteEin(mitDb, 'PROJ-5', true), { TEST_DATABASE_URL: url, DIRIGENT_INSTANZ: instanzVon(x) });
  const { worktree } = pfade(x, 'PROJ-5');
  // DIRIGENT_INSTANZ: dieselbe Kennung wie beim Start (Gegenseite validiert streng [a-z0-9]).
  assert.deepEqual(readFileSync(join(worktree, 'schema.out'), 'utf8').trim().split('\n'), [url, worktree, 'PROJ-5', liesStand(x, 'PROJ-5')!.instanz]);
  assert.match(instanzVon(x), /^[a-z0-9]+$/);
  const r = await richteEin({ ...mitDb, testdb_schema: 'echo "$TEST_DATABASE_URL"; echo migration kaputt >&2; exit 3' }, 'PROJ-5', true);
  assert.deepEqual(Object.keys(r), ['DIRIGENT_TESTDB_FEHLER', 'DIRIGENT_INSTANZ']);
  assert.match(r.DIRIGENT_TESTDB_FEHLER, /^Test-DB-Schema gescheitert \(Exit 3\): .*migration kaputt/);
  assert.doesNotMatch(r.DIRIGENT_TESTDB_FEHLER, /geheimwert/);
  await raeumeAb(mitDb, 'PROJ-5');
  rmSync(d, { recursive: true });
});

const bwrapDa = (() => { try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
// docker-sperre: testdb_schema läuft wie aufbau ohne Hülle und sieht alles (keine Sicherheitsgrenze, docs/referenz.de.md „Test-Datenbank“); nur die URL wird geprüft.
test('testdb_schema in echtem bwrap (streng): URL kommt an, der private Test-DB-Ordner des Dienstes ist unsichtbar; docker-sperre: URL kommt an', { skip: brauche('bwrap fehlt', bwrapDa) }, async () => {
  for (const isolation of ['streng', 'docker-sperre'] as const) {
    const { d, x } = dbRepo({ 'a.txt': 'a' });
    const geheimOrt = join(x.worktrees, '.dirigent', 'testdb');
    const mitDb = {
      ...x, isolation, modell: 'opus', modell_bau: 'sonnet', zweitmeinung: { pruefer: [] },
      testdb: 'echo export TEST_DATABASE_URL=pg://huelle', testdb_ab: 'true',
      testdb_schema: `printf %s "$TEST_DATABASE_URL" > schema.out; ls ${geheimOrt} >/dev/null 2>&1 && echo SICHTBAR >> schema.out; true`,
    } as Einstellungen;
    assert.deepEqual(await richteEin(mitDb, 'PROJ-6', true), { TEST_DATABASE_URL: 'pg://huelle', DIRIGENT_INSTANZ: instanzVon(x) }, isolation);
    assert.ok(existsSync(geheimOrt));
    assert.equal(readFileSync(join(pfade(x, 'PROJ-6').worktree, 'schema.out'), 'utf8'), isolation === 'streng' ? 'pg://huelle' : 'pg://huelleSICHTBAR\n', isolation);
    await raeumeAb(mitDb, 'PROJ-6');
    rmSync(d, { recursive: true });
  }
});

// Nachgebauter Containervertrag (Gegenseite im Zielrepo): Start bricht ab, wenn die Instanz (Kennung + Ticket) schon läuft; Stopp entfernt sie.
const vertrag = (s: string, log: string) => ({
  testdb: `f="${s}/$DIRIGENT_INSTANZ-$DIRIGENT_TICKET"; if [ -e "$f" ]; then echo "läuft schon" >&2; exit 1; fi; touch "$f"; echo "up $DIRIGENT_TICKET" >> ${log}; echo "export TEST_DATABASE_URL=pg://$DIRIGENT_TICKET"`,
  testdb_ab: `rm "${s}/$DIRIGENT_INSTANZ-$DIRIGENT_TICKET"; echo "ab $DIRIGENT_TICKET" >> ${log}`,
});

test('Containervertrag: Start bricht bei bestehender Instanz ab → zweiter Bau-Lauf geht, weil vorher gestoppt wird; zwei Tickets parallel getrennt', async () => {
  const { d, x } = dbRepo({ 'a.txt': 'a' });
  const s = join(d, 'instanzen');
  mkdirSync(s);
  const log = join(d, 'db.log');
  const zeilen = () => readFileSync(log, 'utf8').trim().split('\n');
  const mitDb = { ...x, ...vertrag(s, log) };
  assert.equal(await starteTestDb(mitDb, 'PROJ-10'), 'pg://PROJ-10');
  assert.equal(await starteTestDb(mitDb, 'PROJ-10'), 'pg://PROJ-10');
  assert.deepEqual(zeilen(), ['up PROJ-10', 'ab PROJ-10', 'up PROJ-10']);
  // Parallel: eigene Kopie, eigene Identität, getrennter Stopp.
  const [a, b] = await Promise.all([starteTestDb(mitDb, 'PROJ-11'), starteTestDb(mitDb, 'PROJ-12')]);
  assert.deepEqual([a, b], ['pg://PROJ-11', 'pg://PROJ-12']);
  assert.notEqual(liesStand(x, 'PROJ-11')!.kopie, liesStand(x, 'PROJ-12')!.kopie);
  await stoppeTestDb(x, 'PROJ-11');
  assert.ok(liesStand(x, 'PROJ-12') && !liesStand(x, 'PROJ-11'));
  assert.deepEqual(readdirSync(s).sort(), [`${instanzVon(x)}-PROJ-10`, `${instanzVon(x)}-PROJ-12`]);
  await Promise.all(['PROJ-10', 'PROJ-12'].map((t) => stoppeTestDb(x, t)));
  assert.deepEqual(readdirSync(s), []);
  rmSync(d, { recursive: true });
});

test('Start-Timeout ohne URL: Stand bleibt, der nächste Start stoppt erst; „Neustart“: ein frischer Prozess stoppt mit dem Stand von der Platte', async () => {
  const { d, x } = dbRepo({ 'a.txt': 'a' });
  const s = join(d, 'instanzen');
  mkdirSync(s);
  const log = join(d, 'db.log');
  const v = vertrag(s, log);
  // Start legt die Instanz an und hängt dann: Timeout, keine URL.
  await assert.rejects(starteTestDb({ ...x, ...v, testdb: `touch "${s}/$DIRIGENT_INSTANZ-$DIRIGENT_TICKET"; sleep 5` }, 'PROJ-20', 300), /Timeout/);
  assert.ok(liesStand(x, 'PROJ-20'));
  assert.equal(await starteTestDb({ ...x, ...v }, 'PROJ-20'), 'pg://PROJ-20');
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['ab PROJ-20', 'up PROJ-20']);
  // Frischer node-Prozess (wie nach einem Dienstneustart) kennt nur die Platte.
  const modul = new URL('./testdb.ts', import.meta.url).pathname;
  execFileSync(process.execPath, ['--input-type=module', '-e', `const m = await import(${JSON.stringify(modul)}); await m.stoppeTestDb(JSON.parse(process.argv[1]), 'PROJ-20');`, JSON.stringify({ ...x, testdb: undefined, testdb_ab: undefined })]);
  assert.equal(liesStand(x, 'PROJ-20'), undefined);
  assert.deepEqual(readdirSync(s), []);
  rmSync(d, { recursive: true });
});

test('Altstand ohne Stoppbefehl wird nie still gelöscht; ohne offene Stopps fragt die Wiederholung nichts ab (Betrieb ohne testdb unverändert)', async () => {
  const { d, x } = dbRepo({ 'a.txt': 'a' });
  let gefragt = 0;
  await wiederholeTestDbStopps(x, () => { gefragt++; return false; });
  assert.equal(gefragt, 0);
  assert.equal(existsSync(join(x.worktrees, '.dirigent', 'testdb')), false);
  await starteTestDb({ ...x, testdb: 'echo export TEST_DATABASE_URL=pg://x', testdb_ab: 'true' }, 'PROJ-30');
  const f = join(x.worktrees, '.dirigent', 'testdb', 'PROJ-30', 'stand.json');
  const { ab: _, ...ohneAb } = JSON.parse(readFileSync(f, 'utf8'));
  writeFileSync(f, JSON.stringify(ohneAb));
  await assert.rejects(stoppeTestDb(x, 'PROJ-30'), /Stand ohne Stoppbefehl/);
  assert.ok(liesStand(x, 'PROJ-30'));
  assert.deepEqual(offeneStopps(x), ['PROJ-30']);
  await assert.rejects(starteTestDb({ ...x, testdb: 'true' }, 'PROJ-30'), /testdb und testdb_ab/);
  rmSync(d, { recursive: true });
});

test('URLs vor jeder Kürzung entfernt: lange URL am Anfang des abgeschnittenen Puffers, über Chunks verteilt; Start und Schemafehler-Weg', async () => {
  const lang = `postgres://${'u'.repeat(600)}:geheimwert@db.intern:5432/x`;
  // sammler: ein vorne angeschnittenes Wort fällt ganz weg, auch wenn es im nächsten Chunk weitergeht (Beispiel aus der Prüfung).
  const s1 = sammler(100);
  s1.add(`a ${lang}`);
  assert.equal(s1.text, '');
  const s2 = sammler();
  s2.add('postgres://' + 'u'.repeat(70000));
  s2.add(':GEHEIM@db.intern/x\nweiter');
  assert.equal(s2.text, '\nweiter');
  assert.equal(ohneUrl(s2.text), '\nweiter');
  // Lange Wörter ohne URL: Die Laufzeit wächst nur linear (vorher 36 s für diese Länge); hinter einem langen Wort bleibt die Adresse weg.
  const t0 = performance.now();
  assert.equal(ohneUrl('a'.repeat(262_144)).length, 262_144);
  assert.ok(performance.now() - t0 < 5_000);
  assert.equal(ohneUrl('x postgres://u:geheim@h:5432/db y'), 'x <URL> y');
  for (const schema of [`${'a'.repeat(500)}postgres`, `a${'1'.repeat(32)}`, '1']) assert.doesNotMatch(ohneUrl(`${schema}://u:geheim@h/db`), /geheim|:\/\//, schema);
  const s3 = sammler(100);
  s3.add('x');
  s3.add(' y');
  assert.equal(s3.text, 'x y');
  const kein = (m: string) => !/geheimwert|db\.intern/.test(m);
  const { d, x } = dbRepo({ 'a.txt': 'a' });
  const laut = `printf '%s\\n' '${lang}' >&2; exit 1`;
  const geteilt = `printf 'Fehler postgres://u' >&2; sleep 0.2; printf ':geheimwert@db.intern/x' >&2; exit 1`;
  // Überlauf des Puffers (über 64 KB ohne Leerraum) und Fortsetzung im nächsten Chunk.
  const ueberlauf = `printf 'postgres://%s' "$(head -c 70000 /dev/zero | tr '\\0' u)" >&2; sleep 0.3; printf ':geheimwert@db.intern/x\\n' >&2; exit 1`;
  for (const testdb of [laut, geteilt, ueberlauf]) await assert.rejects(starteTestDb({ ...x, testdb, testdb_ab: 'true' }, 'PROJ-40'), (err: Error) => kein(err.message));
  // Schemafehler-Weg ohne als_benutzer: befehl mit Geheimnis-Umgebung (inHuelle → befehl(…, zusatz)).
  for (const cmd of [laut, geteilt, ueberlauf]) await assert.rejects(befehl('sh', ['-c', cmd], d, 10_000, 'Test-DB-Schema', { TEST_DATABASE_URL: 'x' }), (err: Error) => kein(err.message) && /Exit 1/.test(err.message));
  const r = await richteEin({ ...x, testdb: 'echo export TEST_DATABASE_URL=pg://x', testdb_ab: 'true', testdb_schema: laut }, 'PROJ-40', true);
  assert.ok(kein(r.DIRIGENT_TESTDB_FEHLER), r.DIRIGENT_TESTDB_FEHLER);
  await raeumeAb({ ...x, testdb_ab: 'true' }, 'PROJ-40');
  rmSync(d, { recursive: true });
});

// Opt-in mit echtem Docker (DIRIGENT_PROBE_DOCKER=1; Image über DIRIGENT_PROBE_DOCKER_IMAGE, Standard postgres:17-alpine): Compose-Beispiel
// aus docs/referenz.de.md, Container-Präfix dirigent_messung. Start → Schema → zweiter Bau-Lauf → Stopp, dazu zwei Tickets parallel.
// ponytail: das Schema lädt hier psql aus demselben Image über `docker run` (ohne als_benutzer und Hülle darf das der Test); im Betrieb
// läuft testdb_schema als Session-Benutzer ohne Docker mit einem psql-Client.
test('Opt-in-Probe Docker: Start → Schema → zweiter Lauf → Stopp; zwei Tickets parallel', { skip: process.env.DIRIGENT_PROBE_DOCKER !== '1' && 'DIRIGENT_PROBE_DOCKER nicht gesetzt' }, async () => {
  const bild = process.env.DIRIGENT_PROBE_DOCKER_IMAGE || 'postgres:17-alpine';
  const p = 'p="dirigent_messung_${DIRIGENT_INSTANZ}_$(printf %s "$DIRIGENT_TICKET" | tr \'A-Z\' \'a-z\' | tr -c \'a-z0-9\' \'_\')"';
  const { d, x } = dbRepo({
    'docker-compose.test.yml': `services:\n  db:\n    image: ${bild}\n    environment: { POSTGRES_USER: test, POSTGRES_PASSWORD: test, POSTGRES_DB: test }\n    ports: ["127.0.0.1::5432"]\n    tmpfs: [/var/lib/postgresql/data]\n    healthcheck: { test: ["CMD", "pg_isready", "-U", "test"], interval: 1s, retries: 30 }\n`,
    // Vertrag der Gegenseite: läuft die Instanz schon, Abbruch statt Übernahme.
    'start.sh': `set -eu\n${p}\nif [ -n "$(docker compose -p "$p" -f docker-compose.test.yml ps -q)" ]; then echo "Instanz läuft schon" >&2; exit 1; fi\ndocker compose -p "$p" -f docker-compose.test.yml up -d --wait >&2\nport=$(docker compose -p "$p" -f docker-compose.test.yml port db 5432 | sed 's/.*://')\necho "export TEST_DATABASE_URL=postgres://test:test@127.0.0.1:$port/test"\n`,
    'stop.sh': `set -eu\n${p}\ndocker compose -p "$p" -f docker-compose.test.yml down -v >&2\n`,
  });
  const namen = () => execFileSync('docker', ['ps', '-a', '--filter', 'name=dirigent_messung', '--format', '{{.Names}}'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).sort();
  const mitDb = { ...x, testdb: 'sh start.sh', testdb_ab: 'sh stop.sh', testdb_schema: `docker run --rm --network host ${bild} psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -qc 'create table t(x int); insert into t values (42)'` };
  const psql = (url: string, sql: string) => execFileSync('docker', ['run', '--rm', '--network', 'host', bild, 'psql', url, '-tAc', sql], { encoding: 'utf8' }).trim();
  try {
    const r1 = await richteEin(mitDb, 'PROJ-50', true);
    assert.ok(r1.TEST_DATABASE_URL, JSON.stringify(r1));
    assert.equal(psql(r1.TEST_DATABASE_URL, 'select x from t'), '42');
    // Zweiter Bau-Lauf: Start-Skript würde bei laufender Instanz abbrechen; der Dienst stoppt vorher → frische, leere DB, Schema neu.
    const r2 = await richteEin(mitDb, 'PROJ-50', true);
    assert.ok(r2.TEST_DATABASE_URL, JSON.stringify(r2));
    assert.equal(psql(r2.TEST_DATABASE_URL, 'select count(*) from t'), '1');
    const [a, b] = await Promise.all(['PROJ-51', 'PROJ-52'].map((t) => starteTestDb(mitDb, t)));
    assert.notEqual(a, b);
    const i = instanzVon(x);
    assert.deepEqual(namen(), [`dirigent_messung_${i}_proj_50-db-1`, `dirigent_messung_${i}_proj_51-db-1`, `dirigent_messung_${i}_proj_52-db-1`]);
    console.log(`# Probe Docker: ${namen().join(', ')}; URLs ${[r2.TEST_DATABASE_URL, a, b].map((u) => u.replace(/:test@/, ':***@')).join(', ')}`);
    await stoppeTestDb(x, 'PROJ-51');
    assert.deepEqual(namen(), [`dirigent_messung_${i}_proj_50-db-1`, `dirigent_messung_${i}_proj_52-db-1`]);
  } finally {
    for (const t of ['PROJ-50', 'PROJ-51', 'PROJ-52']) await stoppeTestDb(x, t).catch((err) => console.error(err));
    await raeumeAb(x, 'PROJ-50');
  }
  assert.deepEqual(namen(), []);
  rmSync(d, { recursive: true });
});

test('Bau-Lauf zieht einen sauberen Zweig ohne eigene Commits auf origin/main vor (Aufbau sieht den neuen Stand); Plan-Phase, schmutziger Baum, eigene Commits: unverändert; keine Hooks', async () => {
  const hooks = join(w, 'hooks');
  mkdirSync(hooks, { recursive: true });
  for (const h of ['post-checkout', 'post-merge']) writeFileSync(join(hooks, h), `#!/bin/sh\necho ${h} >> ${join(w, 'hook.log')}\n`, { mode: 0o755 });
  const x = { ...e, worktrees: join(w, 'wt-vor'), aufbau: 'cat neu.txt 2>/dev/null >> ../aufbau.log; echo . >> ../aufbau.log' } as Einstellungen;
  const kopf = (t: string) => git('-C', pfade(x, t).worktree, 'rev-parse', 'HEAD').trim();
  git('config', 'core.hooksPath', hooks);
  try {
    for (const t of ['PROJ-30', 'PROJ-31', 'PROJ-32']) await richteEin(x, t, false);
    writeFileSync(join(pfade(x, 'PROJ-31').worktree, 'session.txt'), 'ungetrackt');
    const wt32 = pfade(x, 'PROJ-32').worktree;
    writeFileSync(join(wt32, 'eigen.txt'), 'eigen');
    git('-C', wt32, 'add', '.');
    git('-C', wt32, 'commit', '-qm', 'eigen');
    const eigen = kopf('PROJ-32');
    const alt = kopf('PROJ-30');

    writeFileSync(join(repo, 'neu.txt'), 'stand-neu\n');
    git('add', 'neu.txt');
    git('commit', '-qm', 'neu auf main');
    const neu = git('rev-parse', 'HEAD').trim();

    await richteEin(x, 'PROJ-30', false);
    assert.equal(kopf('PROJ-30'), alt, 'Plan-Phase zieht nicht vor');
    await richteEin(x, 'PROJ-30', true);
    assert.equal(kopf('PROJ-30'), neu);
    assert.match(readFileSync(join(x.worktrees, 'aufbau.log'), 'utf8'), /stand-neu/, 'Aufbau läuft auf dem vorgezogenen Stand');

    await richteEin(x, 'PROJ-31', true);
    assert.equal(kopf('PROJ-31'), alt, 'schmutziger Baum bleibt');
    assert.equal(readFileSync(join(pfade(x, 'PROJ-31').worktree, 'session.txt'), 'utf8'), 'ungetrackt');

    await richteEin(x, 'PROJ-32', true);
    assert.equal(kopf('PROJ-32'), eigen, 'eigene Commits bleiben, kein Merge');

    assert.equal(existsSync(join(w, 'hook.log')), false, 'weder post-checkout noch post-merge');
  } finally {
    git('config', '--unset', 'core.hooksPath');
  }
});

// Stufe 3 (N8/C4): leeres aufbau (neue Konfigurationen ohne Lockdatei) → kein Aufbau, keine Lock-Prüfsumme, kein Marker; Test-DB läuft weiter.
// Bestehende Konfigurationen mit aufbau bauen wie vorher (Marker-Wiederverwendung oben in „richteEin idempotent“ und „Lockfile geändert“).
test('richteEin mit leerem aufbau: kein Aufbau und kein Marker, Test-DB und testdb_schema laufen weiter', async () => {
  const log = join(w, 'leer-db.log');
  const url = 'pg://leer';
  const leer = { ...e, aufbau: '', testdb: `echo up >> ${log}; echo "export TEST_DATABASE_URL=${url}"`, testdb_ab: `echo ab >> ${log}`, testdb_schema: `echo schema >> ${log}` };
  const zeilen: string[] = [];
  const alt = console.log;
  console.log = (s: string) => { zeilen.push(String(s)); };
  try {
    assert.deepEqual(await richteEin(leer, 'PROJ-60', true), { TEST_DATABASE_URL: url, DIRIGENT_INSTANZ: instanzVon(e) });
  } finally { console.log = alt; }
  assert.equal(existsSync(join(pfade(e, 'PROJ-60').zustand, 'aufgebaut')), false);
  assert.ok(zeilen.includes('[PROJ-60] kein aufbau konfiguriert'), zeilen.join('\n'));
  assert.deepEqual(readFileSync(log, 'utf8').trim().split('\n'), ['up', 'schema']);
  await raeumeAb(leer, 'PROJ-60');
});
