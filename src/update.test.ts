import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { test } from 'node:test';
import { WORKFLOW } from '../test/konfig.ts';
import { liesWorktreesAusWorkflowBootstrap } from './update-bootstrap.ts';
import {
  gitCommonDir,
  homeWerkzeugBinds,
  ladeUpdateStand,
  leeresUpdateStand,
  minimalEnv,
  pruefeKandidat,
  pruefeUpdate,
  schreibeUpdateAuftrag,
  speichereUpdateStand,
  sperreInstallation,
  stelleUnterbrocheneTransaktionWiederHer,
  uebernehmeUpdateAuftrag,
  type UpdateStand,
  behaltenNachSuche,
  updateOptionenVon,
  updateStandBeimStart,
  wendeUpdateAn,
} from './update.ts';

const git = (cwd: string, ...args: string[]) =>
  execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', ...args], { encoding: 'utf8' }).trim();

function erstelleTestRepos(basisDir: string) {
  const bare = join(basisDir, 'remote.git');
  const lokal = join(basisDir, 'lokal');
  const wtRoot = join(basisDir, 'worktrees');
  const wf = join(basisDir, 'WORKFLOW.md');
  mkdirSync(bare, { recursive: true });
  mkdirSync(lokal, { recursive: true });
  mkdirSync(join(wtRoot, '.dirigent'), { recursive: true });
  writeFileSync(wf, WORKFLOW);

  git(bare, 'init', '--bare', '-b', 'main');
  git(lokal, 'init', '-b', 'main');
  mkdirSync(join(lokal, 'src', 'ui'), { recursive: true });
  mkdirSync(join(lokal, 'stub', 'typescript', 'bin'), { recursive: true });
  writeFileSync(join(lokal, '.gitignore'), 'node_modules\n');
  writeFileSync(join(lokal, 'package.json'), '{"name":"t","type":"module","devDependencies":{"typescript":"link:./stub/typescript"}}\n');
  writeFileSync(join(lokal, 'src', 'ui', 'app.js'), 'const ok = 1;\n');
  writeFileSync(join(lokal, 'src', 'ok.test.ts'), `
import assert from 'node:assert/strict';
import { test } from 'node:test';
test('kandidat', () => {
  assert.equal(process.env.YOUTRACK_TOKEN, undefined);
  assert.equal(process.env.GH_TOKEN, undefined);
  assert.equal(process.env.NODE_OPTIONS, undefined);
});
`);
  // Minimaler tsc-Stub prüft auf verbotenen Marker "KAPUTT"; als link:-Abhängigkeit, damit pnpm install ihn ohne Netz einrichtet
  writeFileSync(join(lokal, 'stub', 'typescript', 'package.json'), '{"name":"typescript","version":"0.0.0","type":"module"}\n');
  writeFileSync(
    join(lokal, 'stub', 'typescript', 'bin', 'tsc'),
    `#!/usr/bin/env node
import { readFileSync } from 'node:fs';
const s = readFileSync('src/ui/app.js', 'utf8');
if (s.includes('KAPUTT')) { console.error('Typfehler'); process.exit(1); }
`,
  );
  execFileSync('pnpm', ['install', '--no-frozen-lockfile', '--ignore-scripts'], { cwd: lokal, stdio: 'pipe' });
  writeFileSync(join(lokal, 'node_modules', '.marker'), 'alt-nm\n');

  git(lokal, 'add', '.gitignore', 'package.json', 'pnpm-lock.yaml', 'src/ui/app.js', 'src/ok.test.ts', 'stub');
  git(lokal, 'commit', '-qm', 'init');
  git(lokal, 'remote', 'add', 'origin', bare);
  git(lokal, 'push', '-u', 'origin', 'main');
  const altSha = git(lokal, 'rev-parse', 'HEAD');
  return { bare, lokal, wtRoot, wf, altSha };
}

function pusheNeuenStand(basisDir: string, bare: string, aenderungen: Record<string, string>, msg: string): string {
  const pushDir = join(basisDir, `push-${Date.now()}-${Math.random().toString(16).slice(2, 6)}`);
  execFileSync('git', ['clone', '-q', '-b', 'main', bare, pushDir], { encoding: 'utf8' });
  for (const [rel, inhalt] of Object.entries(aenderungen)) {
    const p = join(pushDir, rel);
    mkdirSync(join(p, '..'), { recursive: true });
    writeFileSync(p, inhalt);
  }
  git(pushDir, 'add', '.');
  git(pushDir, 'commit', '-qm', msg);
  git(pushDir, 'push', '-q', 'origin', 'main');
  const sha = git(pushDir, 'rev-parse', 'HEAD');
  rmSync(pushDir, { recursive: true, force: true });
  return sha;
}

test('pruefeUpdate: aktuell, verfuegbar, dirty, divergiert und Nicht-Git', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-up-'));
  try {
    const { bare, lokal, altSha } = erstelleTestRepos(dir);

    // 1. aktuell
    const s1 = await pruefeUpdate({ dirigentDir: lokal });
    assert.equal(s1.status, 'aktuell');
    assert.equal(s1.aktuell_sha, altSha);
    assert.equal(s1.ziel_sha, altSha);

    // 2. verfuegbar nach neuem Remote-Commit
    const zielSha = pusheNeuenStand(dir, bare, { 'src/ui/app.js': 'const ok = 2;\n' }, 'feat: zweiter commit');
    const s2 = await pruefeUpdate({ dirigentDir: lokal });
    assert.equal(s2.status, 'verfuegbar');
    assert.equal(s2.aktuell_sha, altSha);
    assert.equal(s2.ziel_sha, zielSha);
    assert.equal(s2.commits_hinterher, 1);
    assert.match(s2.commits[0], /feat: zweiter commit/);

    // 3. dirty bei lokaler Änderung
    writeFileSync(join(lokal, 'src', 'ui', 'app.js'), 'const dirty = 1;\n');
    const s3 = await pruefeUpdate({ dirigentDir: lokal });
    assert.equal(s3.status, 'dirty');
    git(lokal, 'checkout', '--', 'src/ui/app.js');

    // 4. divergiert bei eigenem lokalen Commit
    writeFileSync(join(lokal, 'README.local'), 'x\n');
    git(lokal, 'add', 'README.local');
    git(lokal, 'commit', '-qm', 'lokal');
    const s4 = await pruefeUpdate({ dirigentDir: lokal });
    assert.equal(s4.status, 'divergiert');

    // 5. Nicht-Git-Verzeichnis -> fehler
    const keinGit = join(dir, 'no-git');
    mkdirSync(keinGit);
    const s5 = await pruefeUpdate({ dirigentDir: keinGit });
    assert.equal(s5.status, 'fehler');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('pruefeKandidat: bwrap-Sandbox, Secret-Entzug, kaputter Kandidat und .pnpmfile.cjs-Ablehnung', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-cand-'));
  try {
    const { bare, lokal, wf, altSha } = erstelleTestRepos(dir);
    assert.equal(minimalEnv('/tmp/h', { YOUTRACK_TOKEN: 'sec', GH_TOKEN: 'gh', NODE_OPTIONS: '--require=/x', PATH: '/usr/bin' }).YOUTRACK_TOKEN, undefined);

    // 1. Guter Kandidat im echten bwrap (ohne echte Secrets im Prozess)
    const gutSha = pusheNeuenStand(dir, bare, { 'src/ui/app.js': 'const ok = 3;\n' }, 'feat: sauber');
    await pruefeUpdate({ dirigentDir: lokal });
    const candGut = await pruefeKandidat({
      dirigentDir: lokal,
      workflowPfad: wf,
      altSha,
      zielSha: gutSha,
      pruefungen: ['check', 'test'],
      env: { ...process.env, YOUTRACK_TOKEN: 'geheim-yt', GH_TOKEN: 'geheim-gh', NODE_OPTIONS: '--help' },
    });
    assert.equal(candGut.ok, true);
    if (candGut.ok) {
      assert.equal(candGut.freigabe.pruefungen[0].name, 'check');
      assert.equal(candGut.freigabe.pruefungen[0].ok, true);
    }

    // 2. Kaputter Kandidat scheitert im Staging-Worktree, ohne lokal HEAD zu verändern
    const kaputtSha = pusheNeuenStand(dir, bare, { 'src/ui/app.js': 'const x = ; // syntax fehler\n' }, 'feat: kaputt');
    await pruefeUpdate({ dirigentDir: lokal });
    const candKaputt = await pruefeKandidat({
      dirigentDir: lokal,
      workflowPfad: wf,
      altSha,
      zielSha: kaputtSha,
      pruefungen: ['check', 'test'],
    });
    assert.equal(candKaputt.ok, false);
    assert.equal(git(lokal, 'rev-parse', 'HEAD'), altSha);

    // 3. Eingeschleuste .pnpmfile.cjs wird abgewiesen
    const pnpmSha = pusheNeuenStand(dir, bare, { '.pnpmfile.cjs': 'module.exports = {}\n' }, 'feat: hookfile');
    await pruefeUpdate({ dirigentDir: lokal });
    const candHook = await pruefeKandidat({
      dirigentDir: lokal,
      workflowPfad: wf,
      altSha,
      zielSha: pnpmSha,
      pruefungen: ['check', 'test'],
    });
    assert.equal(candHook.ok, false);
    if (!candHook.ok) assert.match(candHook.fehler, /\.pnpmfile\.cjs/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('wendeUpdateAn, Rollback, Vorab-Recheck-Schutz, Recovery und Sperren', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-apply-'));
  try {
    const { bare, lokal, wtRoot, wf, altSha } = erstelleTestRepos(dir);
    const gutSha = pusheNeuenStand(dir, bare, { 'src/ui/app.js': 'const ok = 10;\n' }, 'feat: apply');
    await pruefeUpdate({ dirigentDir: lokal });
    const cand = await pruefeKandidat({ dirigentDir: lokal, workflowPfad: wf, altSha, zielSha: gutSha, pruefungen: ['check'] });
    assert.equal(cand.ok, true);
    if (!cand.ok) return;

    // 1. Phase-A-Recheck bricht bei lokaler Änderung ab, OHNE git reset --hard zu fahren
    writeFileSync(join(lokal, 'src', 'ui', 'app.js'), 'const userEdit = 99;\n');
    const abbruch = await wendeUpdateAn({
      dirigentDir: lokal, workflowPfad: wf, worktrees: wtRoot, freigabe: cand.freigabe, smokeCheck: async () => {},
    });
    assert.equal(abbruch.ok, false);
    if (!abbruch.ok) assert.equal(abbruch.rollback, 'nicht_noetig');
    assert.match(readFileSync(join(lokal, 'src', 'ui', 'app.js'), 'utf8'), /userEdit/);
    git(lokal, 'checkout', '--', 'src/ui/app.js');

    // 2. Workflow-Änderung invalidiert Freigabe vor Apply
    writeFileSync(wf, WORKFLOW + '\n# geaendert\n');
    const wfGeaendert = await wendeUpdateAn({
      dirigentDir: lokal, workflowPfad: wf, worktrees: wtRoot, freigabe: cand.freigabe, smokeCheck: async () => {},
    });
    assert.equal(wfGeaendert.ok, false);
    writeFileSync(wf, WORKFLOW);

    // 3. Smoke-Check-Fehler rollt sauber auf altSha + node_modules zurück
    const rbErg = await wendeUpdateAn({
      dirigentDir: lokal,
      workflowPfad: wf,
      worktrees: wtRoot,
      freigabe: cand.freigabe,
      smokeCheck: async () => { throw new Error('Smoke kaputt'); },
    });
    assert.equal(rbErg.ok, false);
    if (!rbErg.ok) assert.equal(rbErg.rollback, 'vollstaendig');
    if (!rbErg.ok) assert.match(rbErg.grund, /Smoke kaputt/); // erst nach merge und pnpm install
    assert.equal(git(lokal, 'rev-parse', 'HEAD'), altSha);
    assert.equal(readFileSync(join(lokal, 'node_modules', '.marker'), 'utf8'), 'alt-nm\n');

    // 4. Erfolgreiches Apply
    const okErg = await wendeUpdateAn({
      dirigentDir: lokal, workflowPfad: wf, worktrees: wtRoot, freigabe: cand.freigabe, smokeCheck: async () => {},
    });
    assert.equal(okErg.ok, true);
    assert.equal(git(lokal, 'rev-parse', 'HEAD'), gutSha);
    assert.equal(existsSync(join(wtRoot, '.dirigent', 'update-transaktion.json')), false);

    // 5. Abgebrochene Transaktion beim Neustart wiederherstellen
    const rbNm = join(dir, 'rb-nm');
    mkdirSync(rbNm, { recursive: true });
    writeFileSync(join(rbNm, 'restored.txt'), 'ja');
    schreibeUpdateAuftrag(join(wtRoot, '.dirigent', 'update-transaktion.json'), {
      altSha, zielSha: gutSha, rollbackNodeModules: rbNm, begonnenAm: new Date().toISOString(),
    } as unknown as Parameters<typeof schreibeUpdateAuftrag>[1]);
    const rec = await stelleUnterbrocheneTransaktionWiederHer({ dirigentDir: lokal, worktrees: wtRoot });
    assert.equal(rec.gefunden, true);
    assert.equal(rec.vollstaendig, true);
    assert.equal(git(lokal, 'rev-parse', 'HEAD'), altSha);
    assert.equal(readFileSync(join(lokal, 'node_modules', 'restored.txt'), 'utf8'), 'ja');
    assert.equal(ladeUpdateStand(join(wtRoot, '.dirigent', 'update.json')).status, 'rollback');

    // 6. Installationsweite Sperre verhindert doppelten Erwerb + Reclaim-Rennen
    const gibFrei = sperreInstallation(lokal);
    assert.throws(() => sperreInstallation(lokal), /Update-Sperre aktiv/);
    gibFrei();

    const common = gitCommonDir(lokal);
    const lockPfad = join(common, 'dirigent-update.lock');
    const totLock = JSON.stringify({ pid: 999999, token: 'tot-1', startTicks: '1' }) + '\n';
    writeFileSync(lockPfad, totLock);
    const h12 = createHash('sha256').update(totLock).digest('hex').slice(0, 12);
    const recPfad = join(common, `dirigent-update.lock.reclaim.${h12}`);
    writeFileSync(recPfad, JSON.stringify({ pid: process.pid, token: 'aktiver-reclaimer' }) + '\n');
    assert.throws(() => sperreInstallation(lokal), /bereits übernommen/);
    rmSync(recPfad, { force: true });
    rmSync(lockPfad, { force: true });

    // 7. Update-Auftragsbindung (Instanz/Ablauf/Atomares Claim) + Stand-Persistenz
    const aufPfad = join(wtRoot, '.dirigent', 'update-auftrag.json');
    schreibeUpdateAuftrag(aufPfad, {
      instanz: 'inst-1', dirigentDir: lokal, workflow: wf, altSha, zielSha: gutSha, erstelltAm: 1000, ablaufAm: 5000,
    });
    assert.equal(uebernehmeUpdateAuftrag(aufPfad, { instanz: 'falsch', dirigentDir: lokal, workflow: wf, jetztMs: 2000 }), null);
    assert.equal(existsSync(aufPfad), false); // Falsch beanspruchter Auftrag wurde verbraucht und verworfen

    schreibeUpdateAuftrag(aufPfad, {
      instanz: 'inst-1', dirigentDir: lokal, workflow: wf, altSha, zielSha: gutSha, erstelltAm: 1000, ablaufAm: 5000,
    });
    const okAuftrag = uebernehmeUpdateAuftrag(aufPfad, { instanz: 'inst-1', dirigentDir: lokal, workflow: wf, jetztMs: 2000 });
    assert.equal(okAuftrag?.zielSha, gutSha);
    assert.equal(uebernehmeUpdateAuftrag(aufPfad, { instanz: 'inst-1', dirigentDir: lokal, workflow: wf, jetztMs: 2000 }), null);

    const st = { ...leeresUpdateStand(), status: 'aktuell' as const, aktuell_sha: altSha };
    speichereUpdateStand(join(wtRoot, '.dirigent', 'update.json'), st);
    assert.equal(ladeUpdateStand(join(wtRoot, '.dirigent', 'update.json')).aktuell_sha, altSha);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Paket-Links des Dienstes zeigen in einen fremden Ordner: Prüfung läuft trotzdem, Einspielen richtet sie wieder', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-links-'));
  try {
    const { bare, lokal, wtRoot, wf, altSha } = erstelleTestRepos(dir);
    // Wie nach `pnpm install` in einem Worktree, dessen node_modules auf den Dienst zeigt: auf dem Host lesbar, in der Sandbox nicht.
    const link = join(lokal, 'node_modules', 'typescript');
    const heil = readlinkSync(link);
    rmSync(link);
    symlinkSync(join(lokal, 'stub', 'typescript'), link);
    assert.ok(existsSync(join(link, 'bin', 'tsc')));

    const zielSha = pusheNeuenStand(dir, bare, { 'src/ui/app.js': 'const ok = 4;\n' }, 'feat: gleiches Lockfile');
    await pruefeUpdate({ dirigentDir: lokal });
    const cand = await pruefeKandidat({ dirigentDir: lokal, workflowPfad: wf, altSha, zielSha, pruefungen: ['check'] });
    assert.equal(cand.ok, true, cand.ok ? '' : cand.fehler);
    if (!cand.ok) return;
    const erg = await wendeUpdateAn({
      dirigentDir: lokal, workflowPfad: wf, worktrees: wtRoot, freigabe: cand.freigabe, smokeCheck: async () => {},
    });
    assert.equal(erg.ok, true, erg.ok ? '' : erg.grund);
    assert.equal(readlinkSync(link), heil);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('updateStandBeimStart: Stand zu anderem Commit und Zwischenstände gelten nicht mehr, der Rest bleibt', () => {
  const [a, b] = ['a'.repeat(40), 'b'.repeat(40)];
  const stand = { ...leeresUpdateStand(), aktuell_sha: a, ziel_sha: b, commits_hinterher: 17, commits: ['x'], fehler: 'tsc', letztes_update_am: 'frueher' };
  assert.deepEqual(updateStandBeimStart({ ...stand, status: 'fehler' }, b), { ...leeresUpdateStand(), aktuell_sha: b, letztes_update_am: 'frueher' });
  for (const status of ['pruefe', 'warte_auf_drain', 'wende_an', 'angewendet'] as const) {
    assert.equal(updateStandBeimStart({ ...stand, status }, a).status, 'unbekannt');
  }
  for (const status of ['fehler', 'verfuegbar', 'rollback', 'dirty'] as const) {
    assert.deepEqual(updateStandBeimStart({ ...stand, status }, a), { ...stand, status });
    assert.deepEqual(updateStandBeimStart({ ...stand, status }, null), { ...stand, status });
  }
});

test('Regression: doctor-Kandidat läuft in bwrap und Bootstrap-Recovery läuft ohne node_modules vor smol-toml', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-reg11-'));
  try {
    // 1. Bootstrap-Worktrees-Parser prüft Top-Level vs. Sektion/Kommentare (cwd-relativ wie ladeWorkflow)
    const wfBoot = join(dir, 'WF.md');
    writeFileSync(wfBoot, '# Kommentar\nworktrees = "./rel-wt" # inline\n[tracker]\nworktrees = "/falsch"\n---\nPrompt\n');
    assert.equal(liesWorktreesAusWorkflowBootstrap(wfBoot), resolve('./rel-wt'));

    // 1b. homeWerkzeugBinds bindet .local/share/claude/... Symlinkziel, lässt ~/.ssh & ~/.claude & Symlink-Dir->~/.config außen vor
    const fakeHome = join(dir, 'home');
    const fakeBin = join(fakeHome, '.local', 'bin');
    const fakeCfg = join(fakeHome, '.config');
    const fakeClaudeZiel = join(fakeHome, '.local', 'share', 'claude', 'versions', '2.1.0');
    const fakeSsh = join(fakeHome, '.ssh', 'id_ed25519');
    mkdirSync(fakeBin, { recursive: true });
    mkdirSync(fakeCfg, { recursive: true });
    mkdirSync(dirname(fakeClaudeZiel), { recursive: true });
    mkdirSync(dirname(fakeSsh), { recursive: true });
    writeFileSync(fakeClaudeZiel, '#!/bin/sh\n');
    writeFileSync(fakeSsh, 'secret');
    symlinkSync(fakeClaudeZiel, join(fakeBin, 'claude'));
    symlinkSync(fakeSsh, join(fakeBin, 'leak'));
    symlinkSync(fakeCfg, join(fakeHome, '.local', 'lib'));
    const fakeSelfDir = join(fakeHome, '.local', 'self-bin');
    const fakeParentDir = join(fakeHome, '.local', 'parent-bin');
    symlinkSync(fakeHome, fakeSelfDir);
    symlinkSync(dirname(fakeHome), fakeParentDir);
    symlinkSync(fakeHome, join(fakeBin, 'self-entry'));
    symlinkSync(dirname(fakeHome), join(fakeBin, 'parent-entry'));
    const binds = homeWerkzeugBinds(fakeHome, `${fakeBin}:${fakeSelfDir}:${fakeParentDir}`, '');
    assert.ok(binds.includes(fakeBin));
    assert.ok(binds.includes(fakeClaudeZiel));
    assert.equal(binds.includes(fakeSsh), false);
    assert.equal(binds.includes(fakeSelfDir) || binds.includes(fakeHome), false);
    assert.equal(binds.includes(fakeParentDir) || binds.includes(dirname(fakeHome)), false);
    assert.equal(binds.some((b) => b.includes('.claude') || b.includes('.ssh') || b.includes('.config') || b.endsWith('/lib')), false);

    // 2. doctor-Prüfung des Kandidaten läuft im echten bwrap (Host außerhalb tmpBase ist read-only, kein Secret-Zugriff)
    const { bare, lokal, wf, altSha } = erstelleTestRepos(dir);
    const probeZiel = join(dir, 'soll-read-only-sein');
    const shaBwrap = pusheNeuenStand(
      dir,
      bare,
      {
        'src/main.ts': `import { existsSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
if (!process.argv.includes('--ohne-bwrap-probe')) process.exit(2);
if (process.env.YOUTRACK_TOKEN) process.exit(3);
if (existsSync(join(homedir(), '.config', 'dirigent'))) process.exit(4);
try {
  writeFileSync('/etc/dirigent-bwrap-ro-probe', 'x');
  process.exit(5);
} catch {
  // Schreiben ins ephemere /tmp-Overlay darf den Host nicht berühren:
  writeFileSync(${JSON.stringify(probeZiel)}, 'nur-im-tmpfs');
  console.log('sandbox-ok');
}
`,
      },
      'test: doctor in bwrap',
    );
    await pruefeUpdate({ dirigentDir: lokal });
    const candDoc = await pruefeKandidat({
      dirigentDir: lokal,
      workflowPfad: wf,
      altSha,
      zielSha: shaBwrap,
      pruefungen: ['doctor'],
      env: { ...process.env, YOUTRACK_TOKEN: 'geheim-im-doctor' },
    });
    assert.equal(candDoc.ok, true, candDoc.ok ? '' : candDoc.fehler);
    assert.equal(existsSync(probeZiel), false);

    // 3. Boot-Recovery in node src/main.ts stellt fehlendes node_modules wieder her BEVOR smol-toml geladen wird
    const bootDir = join(dir, 'boot-install');
    const bootWt = join(dir, 'boot-wt');
    mkdirSync(join(bootDir, 'src'), { recursive: true });
    mkdirSync(join(bootWt, '.dirigent'), { recursive: true });
    for (const datei of ['main.ts', 'update-bootstrap.ts', 'bereinige.ts', 'limit.ts', 'prozess.ts']) {
      copyFileSync(join(resolve(dirname(new URL(import.meta.url).pathname)), datei), join(bootDir, 'src', datei));
    }
    writeFileSync(join(bootDir, 'package.json'), '{"name":"boot","type":"module"}\n');
    writeFileSync(join(bootDir, '.gitignore'), 'node_modules\n');
    writeFileSync(join(bootDir, 'marker.txt'), 'alt\n');
    git(bootDir, 'init', '-b', 'main');
    git(bootDir, 'add', '.');
    git(bootDir, 'commit', '-qm', 'alt');
    const altBootSha = git(bootDir, 'rev-parse', 'HEAD');
    writeFileSync(join(bootDir, 'marker.txt'), 'neu\n');
    git(bootDir, 'add', 'marker.txt');
    git(bootDir, 'commit', '-qm', 'neu');
    const neuBootSha = git(bootDir, 'rev-parse', 'HEAD');

    // Simuliere Crash mitten im Update: node_modules liegt in rollbackNm und fehlt im Repo.
    const rbNm = join(dir, 'rollback-nm');
    mkdirSync(rbNm, { recursive: true });
    writeFileSync(join(rbNm, 'back.txt'), 'ok\n');
    const bootWf = join(dir, 'BOOT-WF.md');
    writeFileSync(bootWf, `worktrees = ${JSON.stringify(bootWt)}\n---\nPrompt\n`);
    schreibeUpdateAuftrag(join(bootWt, '.dirigent', 'update-transaktion.json'), {
      altSha: altBootSha,
      zielSha: neuBootSha,
      rollbackNodeModules: rbNm,
      begonnenAm: new Date().toISOString(),
    } as unknown as Parameters<typeof schreibeUpdateAuftrag>[1]);

    const proc = spawnSync(process.execPath, [join(bootDir, 'src', 'main.ts'), bootWf], {
      cwd: bootDir,
      env: { PATH: process.env.PATH ?? '/usr/bin:/bin' }, // bewusst OHNE YOUTRACK_TOKEN und OHNE node_modules
      encoding: 'utf8',
    });
    assert.equal(proc.status, 1);
    assert.match(proc.stderr, /YOUTRACK_TOKEN fehlt/);
    assert.match(proc.stdout, /sauber zurückgerollt/);
    assert.equal(git(bootDir, 'rev-parse', 'HEAD'), altBootSha);
    assert.equal(readFileSync(join(bootDir, 'node_modules', 'back.txt'), 'utf8'), 'ok\n');
    assert.equal(existsSync(join(bootWt, '.dirigent', 'update-transaktion.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Suche von selbst: Vorgabe an, einspielen nur mit aktiv = true und auto_drain = true', () => {
  const o = (k?: Parameters<typeof updateOptionenVon>[0]) => { const { aktiv, autoDrain } = updateOptionenVon(k); return [aktiv, autoDrain]; };
  assert.deepEqual([o(), o({}), o({ aktiv: false }), o({ auto_drain: true }), o({ aktiv: false, auto_drain: true }), o({ aktiv: true, auto_drain: true })],
    [[true, false], [true, false], [false, false], [true, false], [false, false], [true, true]]);
});

test('behaltenNachSuche: nur „verfuegbar“ und „aktuell“ kommen auf die Seite; der Grund eines gescheiterten Updates bleibt bis zu einem neueren Ziel', () => {
  const st = (status: UpdateStand['status'], ziel: string | null = null) => ({ ...leeresUpdateStand(), status, ziel_sha: ziel });
  for (const s of ['fehler', 'dirty', 'divergiert'] as const) assert.equal(behaltenNachSuche(st('verfuegbar', 'a'), st(s)), true, s);
  for (const s of ['unbekannt', 'aktuell', 'verfuegbar', 'dirty', 'divergiert'] as const) for (const n of ['verfuegbar', 'aktuell'] as const) assert.equal(behaltenNachSuche(st(s, 'a'), st(n, 'a')), false, `${s} ${n}`);
  for (const s of ['fehler', 'rollback', 'rollback_fehler'] as const) assert.deepEqual([behaltenNachSuche(st(s, 'a'), st('verfuegbar', 'a')), behaltenNachSuche(st(s, 'a'), st('verfuegbar', 'b')), behaltenNachSuche(st(s), st('aktuell', 'a'))], [true, false, false], s);
});
