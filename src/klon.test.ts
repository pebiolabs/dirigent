// git auf dem Klon eines Tickets (klon.ts) mit echtem git und echtem bwrap, ohne zweiten Benutzer (test/als-ich.ts).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { setTimeout as warte } from 'node:timers/promises';
import { brauche } from '../test/brauche.ts';
import { alsIch, basisWeiter, commit, dienstRepo, einstellungen, git, HASH, welt } from '../test/als-ich.ts';
import { alsA, bereich, helfer, laufAlsA, legeCodeAb, systemProgramm, type AlsAAufruf, type AWeg } from './als-benutzer.ts';
import { aktualisiereSpiegel, pfade } from './arbeitsplatz.ts';
import type { Einstellungen } from './config.ts';
import { anlegen, bundle, entschlacke, geaendert, hole, klonHuelle, rettungscommit, stand, ziehVor, zweige } from './klon.ts';

const bwrapDa = (() => { try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const mitBwrap = { skip: brauche('bwrap fehlt', bwrapDa) };
const T = 'PROJ-1';
const sha256 = (b: Buffer) => createHash('sha256').update(b).digest('hex');
// Antwort fälschen bzw. nur mitschreiben, ohne etwas auszuführen.
const antwort = (s: string | Buffer, aufrufe: AlsAAufruf[] = []): AWeg => ({ lauf: async (a) => { aufrufe.push(a); return Buffer.from(s); }, stoppe: async () => '' });

async function aufbau(t: TestContext) {
  const a = await welt(t);
  const { worktree: wt, ablage } = pfade(a.e, T);
  for (const d of [wt, ablage, pfade(a.e, 'PROJ-2').worktree]) mkdirSync(d, { recursive: true });
  return { ...a, wt, ablage };
}
const mitKlon = async (t: TestContext) => {
  const a = await aufbau(t);
  await anlegen(a.e, T, `agent/${T}`, 'main', alsIch);
  return a;
};

test('klonHuelle: beschreibbar nur Ticket-Ordner und Ablage, kein gemeinsames Git-Verzeichnis, keine isolation_pfade', () => {
  const e = { ...einstellungen('/var/tmp/gibt-es-nicht', userInfo().username), isolation_pfade: ['/srv/frei'] } as Einstellungen;
  const { worktree, ablage } = pfade(e, T);
  const [b, a] = klonHuelle(e, T, 'sh', ['-c', 'true'], HASH);
  assert.equal(b, systemProgramm('bwrap'));
  const rw = a.flatMap((x, i) => (/^--(?:dev-)?bind(?:-try)?$/.test(x) ? [a[i + 2]] : [])).filter((x) => x !== '/run/docker.sock');
  assert.deepEqual(rw, [worktree, ablage]);
  assert.deepEqual(a.slice(0, 2), ['--unshare-pid', '--die-with-parent']);
  const s = a.join(' ');
  assert.ok(!s.includes(join(bereich(e).agent, 'repo')) && !s.includes('/srv/frei') && !s.includes('.claude'), s);
});

test('ohne als_benutzer wirft jede Operation, es läuft nichts', async () => {
  const e = { ...einstellungen('/var/tmp/gibt-es-nicht', ''), als_benutzer: undefined } as Einstellungen;
  const aufrufe: AlsAAufruf[] = [];
  const weg = antwort('', aufrufe);
  for (const f of [() => stand(e, T, weg), () => geaendert(e, T, 'main', true, weg), () => hole(e, T, 'main', weg), () => ziehVor(e, T, 'main', weg), () => entschlacke(e, T, weg),
    () => rettungscommit(e, T, weg), () => zweige(e, T, weg), () => bundle(e, T, '', 'HEAD', weg), () => anlegen(e, T, `agent/${T}`, 'main', weg)]) {
    await assert.rejects(f, /nur mit session_benutzer|session_benutzer fehlt/);
  }
  assert.equal(aufrufe.length, 0);
});

test('Argumente: ungültige Ref-Namen, SHAs und Tickets → Fehler, kein Aufruf; gültige nur als Positionsargument', async (t) => {
  const { e, basis } = await aufbau(t);
  const aufrufe: AlsAAufruf[] = [];
  const weg = antwort('', aufrufe);
  for (const x of ['a b', 'a;b', 'a$(id)', '$(id)', '`id`', '-x', '--upload-pack=x', '', 'a..b', 'a\nb', 'a\0b', "a'b", 'x'.repeat(251)]) {
    for (const f of [() => geaendert(e, T, x, true, weg), () => hole(e, T, x, weg), () => ziehVor(e, T, x, weg),
      () => anlegen(e, T, x, 'main', weg), () => anlegen(e, T, `agent/${T}`, x, weg), () => bundle(e, T, '', x, weg)]) await assert.rejects(f, /git im Klon \(\w+\): /, JSON.stringify(x));
    if (x) await assert.rejects(bundle(e, T, x, 'HEAD', weg), /Argumente ungültig/);
    await assert.rejects(stand(e, x, weg), /ungültige Ticket-ID/);
  }
  for (const z of ['agent/PROJ-2', 'agent/PROJ-1-x', 'main', 'agent/PROJ-11']) {
    await assert.rejects(anlegen(e, T, z, 'main', weg), /kein Zweig von PROJ-1/);
    await assert.rejects(bundle(e, T, basis, z, weg), /kein Zweig von PROJ-1/);
  }
  assert.equal(aufrufe.length, 0);
  await hole(e, T, 'release/1.x', weg);
  const [a] = aufrufe;
  assert.deepEqual(a.args.slice(-5), ['sh', '-c', 'git fetch -q origin "$1"', 'sh', 'release/1.x']);
  assert.ok(a.args.some((x) => new RegExp(`^--unit=dirigent-${T}-githole-\\d+-${HASH}$`).test(x)));
  assert.ok(a.args.includes(`--chdir=${pfade(e, T).worktree}`));
});

test('Antworten sind Daten: falsche Trenner, NUL an falscher Stelle, ungültige SHA und Zweignamen, Überlänge → Fehler', async (t) => {
  const { e } = await aufbau(t);
  const S = 'a'.repeat(40);
  const kopfOk = `agent/${T}\0${S}\0`;
  const faelle: [string, (w: AWeg) => Promise<unknown>, string[]][] = [
    ['stand', (w) => stand(e, T, w), ['', kopfOk, `${kopfOk}2\0`, `agent/${T}\n${S}\n0\n`, `a b\0${S}\x000\0`, `agent/${T}\0${S.slice(1)}\x000\0`, `agent/${T}\0${'A'.repeat(40)}\x000\0`,
      `${'z'.repeat(2000)}\0${S}\x000\0`, `${kopfOk}0\0 M a`, `${kopfOk}0\0 M a\0\0`, `${kopfOk}0\0\0`, `${kopfOk}0\0M\0`, `${kopfOk}0\0## x\0`, `${kopfOk}0\0 M ${'p'.repeat(5000)}\0`]],
    ['geaendert', (w) => geaendert(e, T, 'main', false, w), ['', '0\0', '0\0a\0', '0\0a', '2\0\0', '0\0a\0b\0 M c\0', '0\0a\0\0 M c', '0\0a\0\0 M c\0\0 M d\0', `0\0${'p'.repeat(5000)}\0\0`]],
    ['zweige', (w) => zweige(e, T, w), ['x', `agent/${T} ${S} 1`, `agent/${T} ${S} 2\n`, `agent/${T} ${S.slice(1)} 1\n`, `agent/${T}\0${S} 1\n`, `agent/${T} ${S} 1\n\n`, `a b ${S} 1\n`]],
    ['rettungscommit', (w) => rettungscommit(e, T, w), ['', 'gerettet', 'gerettet\ngerettet\n', 'sauber\0\n', 'egal\n']],
    ['bundle', (w) => bundle(e, T, '', 'HEAD', w), ['', 'x', '# v9 git bundle\n', `${S} HEAD\n`]],
  ];
  for (const [name, f, schlecht] of faelle) for (const s of schlecht) await assert.rejects(f(antwort(s)), new RegExp(`git im Klon \\(${name}\\): Antwort ungültig`), `${name}: ${JSON.stringify(s).slice(0, 120)}`);
  await assert.rejects(rettungscommit(e, T, antwort('konflikte\n')), /ungelöste Konflikte/);
  await assert.rejects(rettungscommit(e, T, antwort('unsauber\n')), /nicht sauber/);
  // Gegenprobe: dieselben Formen richtig gebaut.
  assert.deepEqual(await stand(e, T, antwort(`\0${S}\x001\0`)), { zweig: '', head: S, imMerge: true, status: [] });
  assert.deepEqual(await stand(e, T, antwort(`${kopfOk}0\0 M a b\0?? c\nd\0`)), { zweig: `agent/${T}`, head: S, imMerge: false, status: [' M a b', '?? c\nd'] });
  assert.equal((await stand(e, T, antwort(`seite#1\0${S}\x000\0`))).zweig, 'seite#1'); // fremder Name: entscheidet der Aufrufer
  assert.deepEqual(await geaendert(e, T, 'main', false, antwort('0\0a\0b\0\0 M c\0')), ['a', 'b', 'c']);
  assert.deepEqual(await geaendert(e, T, 'main', false, antwort('0\0\0')), []);
  assert.deepEqual(await zweige(e, T, antwort(`agent/${T}-2 ${S} 1\nagent/${T}-x ${S} 1\n`)), [{ zweig: `agent/${T}-2`, sha: S, offen: true }]);
});

test('Fehler und Frist: der eigene Scope wird mit vollem Namen gestoppt, der Grund bleibt; ein gescheiterter Stopp verdeckt ihn nicht', async (t) => {
  const { e } = await aufbau(t);
  let scope = '';
  const gestoppt: string[] = [];
  const weg: AWeg = {
    lauf: async (a) => { scope = a.args.find((x) => x.startsWith('--unit='))!.slice(7); throw new Error('Timeout nach 1 ms'); },
    stoppe: async (_, s) => { gestoppt.push(s); throw new Error('Unit weg'); },
  };
  await assert.rejects(stand(e, T, weg), /git im Klon \(stand\): Timeout nach 1 ms/);
  assert.deepEqual(gestoppt, [scope]);
  await ziehVor(e, T, 'main', weg); // still
  assert.equal(gestoppt.length, 2);
});

test('anlegen: vollständiger Klon ohne Verweise, neu ab der Basis oder vom veröffentlichten Zweig; stand', mitBwrap, async (t) => {
  const { e, wt, basis } = await aufbau(t);
  await anlegen(e, T, `agent/${T}`, 'main', alsIch);
  assert.deepEqual(await stand(e, T, alsIch), { zweig: `agent/${T}`, head: basis, imMerge: false, status: [] });
  assert.equal(readFileSync(join(wt, 'datei.txt'), 'utf8'), 'eins\n');
  assert.equal(existsSync(join(wt, '.git/objects/info/alternates')), false);
  assert.equal(git(wt, 'config', 'remote.origin.url').trim(), `file://${bereich(e).spiegel}`);
  await assert.rejects(anlegen(e, T, `agent/${T}`, 'main', alsIch), /git im Klon \(anlegen\): .*not an empty directory/s);

  git(e.repo, 'checkout', '-q', '-b', 'pr');
  const pr = commit(e.repo, 'pr.txt');
  git(e.repo, 'update-ref', `refs/remotes/origin/agent/${T}-2`, pr);
  await aktualisiereSpiegel(e);
  rmSync(wt, { recursive: true });
  mkdirSync(wt);
  await anlegen(e, T, `agent/${T}-2`, `agent/${T}-2`, alsIch);
  assert.deepEqual(await stand(e, T, alsIch), { zweig: `agent/${T}-2`, head: pr, imMerge: false, status: [] });
  await assert.rejects(anlegen(e, 'PROJ-2', 'agent/PROJ-2', 'fehlt', alsIch), /git im Klon \(anlegen\)/);
});

test('stand: geänderte, ungetrackte, umbenannte Dateien, offener Merge, kein Zweig', mitBwrap, async (t) => {
  const { e, wt, basis } = await mitKlon(t);
  writeFileSync(join(wt, 'datei.txt'), 'zwei\n');
  writeFileSync(join(wt, 'neu\nzeile.txt'), 'x');
  git(wt, 'mv', 'alt name.txt', 'neu name.txt');
  assert.deepEqual((await stand(e, T, alsIch)).status.sort(), [' M datei.txt', '?? neu\nzeile.txt', 'A  neu name.txt', 'D  alt name.txt']);
  writeFileSync(join(wt, '.git/MERGE_HEAD'), `${basis}\n`);
  assert.equal((await stand(e, T, alsIch)).imMerge, true);
  rmSync(join(wt, '.git/MERGE_HEAD'));
  git(wt, 'checkout', '-q', '--detach');
  assert.equal((await stand(e, T, alsIch)).zweig, '');
});

test('geaendert: Zweig plus Arbeitsbaum, Umbenennung mit altem und neuem Namen, holen aus dem Spiegel; hole', mitBwrap, async (t) => {
  const { e, wt } = await mitKlon(t);
  assert.deepEqual(await geaendert(e, T, 'main', false, alsIch), []);
  git(wt, 'mv', 'alt name.txt', 'neu name.txt');
  commit(wt, 'commit.txt');
  writeFileSync(join(wt, 'offen.txt'), 'x');
  const soll = ['alt name.txt', 'commit.txt', 'neu name.txt', 'offen.txt'];
  assert.deepEqual((await geaendert(e, T, 'main', false, alsIch)).sort(), soll);
  const origin = () => git(wt, 'rev-parse', 'refs/remotes/origin/main').trim();
  for (const f of [() => geaendert(e, T, 'main', true, alsIch), () => hole(e, T, 'main', alsIch)]) {
    const neu = basisWeiter(e, 'weiter');
    await aktualisiereSpiegel(e);
    assert.notEqual(origin(), neu);
    await f();
    assert.equal(origin(), neu);
  }
  assert.deepEqual((await geaendert(e, T, 'main', false, alsIch)).sort(), soll);
  await assert.rejects(hole(e, T, 'fehlt', alsIch), /git im Klon \(hole\): .*fehlt/s);
});

test('ziehVor: Fast-Forward nur bei sauberem Arbeitsbaum, sonst und bei eigenen Commits still nichts', mitBwrap, async (t) => {
  const { e, wt } = await mitKlon(t);
  const kopf = async () => (await stand(e, T, alsIch)).head;
  const eins = basisWeiter(e, 'eins');
  await aktualisiereSpiegel(e);
  await ziehVor(e, T, 'main', alsIch);
  assert.equal(await kopf(), eins);
  basisWeiter(e, 'zwei');
  await aktualisiereSpiegel(e);
  writeFileSync(join(wt, 'offen.txt'), 'x');
  await ziehVor(e, T, 'main', alsIch);
  assert.equal(await kopf(), eins);
  const eigen = commit(wt, 'offen.txt');
  await ziehVor(e, T, 'main', alsIch);
  assert.equal(await kopf(), eigen);
  await ziehVor(e, T, 'fehlt', alsIch);
});

test('entschlacke: nur Ignoriertes weg, Ungetracktes bleibt', mitBwrap, async (t) => {
  const { e, wt } = await mitKlon(t);
  for (const f of ['x.log', 'offen.txt']) writeFileSync(join(wt, f), 'x');
  await entschlacke(e, T, alsIch);
  assert.deepEqual([existsSync(join(wt, 'x.log')), existsSync(join(wt, 'offen.txt'))], [false, true]);
});

test('rettungscommit: sauber, gerettet, ungelöste Konflikte', mitBwrap, async (t) => {
  const { e, wt, basis } = await mitKlon(t);
  assert.equal(await rettungscommit(e, T, alsIch), 'sauber');
  assert.equal((await stand(e, T, alsIch)).head, basis);
  writeFileSync(join(wt, 'offen.txt'), 'x');
  assert.equal(await rettungscommit(e, T, alsIch), 'gerettet');
  assert.equal(git(wt, 'log', '-1', '--format=%an %s').trim(), `sitzung Rettung vor dem Aufräumen [${T}]`);
  assert.equal(git(wt, 'show', 'HEAD:offen.txt'), 'x');
  git(wt, 'checkout', '-q', '-b', 'seite', basis);
  commit(wt, 'offen.txt', 'anders');
  assert.throws(() => git(wt, 'merge', '-q', `agent/${T}`));
  await assert.rejects(rettungscommit(e, T, alsIch), /ungelöste Konflikte/);
});

test('zweige: Zweige des Tickets mit Kopf und „hat Commits auf keinem Remote-Zweig“', mitBwrap, async (t) => {
  const { e, wt, basis } = await mitKlon(t);
  git(wt, 'branch', 'agent/PROJ-11');
  git(wt, 'branch', `agent/${T}-x`);
  git(wt, 'checkout', '-q', '-b', `agent/${T}-2`);
  const sha = commit(wt, 'neu.txt');
  assert.deepEqual(await zweige(e, T, alsIch), [{ zweig: `agent/${T}`, sha: basis, offen: false }, { zweig: `agent/${T}-2`, sha, offen: true }]);
  git(wt, 'checkout', '-q', '--detach');
  git(wt, 'branch', '-q', '-D', `agent/${T}`, `agent/${T}-2`, `agent/${T}-x`);
  assert.deepEqual(await zweige(e, T, alsIch), []);
});

test('bundle: byte-gleich zum direkt erzeugten, HEAD und Zweig, mit und ohne Basis; über der Grenze und leer → Fehler mit Scope-Stopp', mitBwrap, async (t) => {
  const { e, wt, basis } = await mitKlon(t);
  const gestoppt: string[] = [];
  const weg: AWeg = { ...alsIch, stoppe: async (_, s) => { gestoppt.push(s); return ''; } };
  await assert.rejects(bundle(e, T, basis, 'HEAD', weg), /git im Klon \(bundle\): .*empty bundle/s);
  const sha = commit(wt, 'gross.bin', randomBytes(3_000_000));
  for (const [von, bis, ref] of [[basis, 'HEAD', 'HEAD'], [basis, `agent/${T}`, `refs/heads/agent/${T}`], ['', `agent/${T}`, `refs/heads/agent/${T}`]]) {
    const b = await bundle(e, T, von, bis, weg);
    assert.ok(b.length > 3_000_000);
    const direkt = execFileSync('git', ['-C', wt, 'bundle', 'create', '-', von ? `${von}..${ref}` : ref], { maxBuffer: 10_000_000, stdio: ['ignore', 'pipe', 'ignore'] });
    assert.equal(sha256(b), sha256(direkt));
    const f = join(e.repo, '.git/probe.bundle');
    writeFileSync(f, b);
    assert.equal(git(e.repo, 'bundle', 'list-heads', f).trim(), `${sha} ${ref}`);
    git(e.repo, '-c', 'transfer.fsckObjects=true', 'fetch', '-q', '--no-tags', f, `+${ref}:refs/dirigent/probe`);
    assert.equal(git(e.repo, 'rev-parse', 'refs/dirigent/probe').trim(), sha);
  }
  assert.equal(gestoppt.length, 1);
  await assert.rejects(bundle(e, T, basis, 'HEAD', weg, 1_000_000), /Ausgabe größer als 1000000 Bytes/);
  assert.equal(gestoppt.length, 2);
});

// Die gemessenen Angriffe: Die „Session“ präpariert ihren Klon so, dass git einen Befehl ausführt. Er hinterlässt Marker in der Ablage (Beleg,
// dass er lief) und versucht es an Orten außerhalb. Nachgesehen wird von AUSSEN am echten Ort: in der Hülle „gelingt“ das Schreiben ins tmpfs.
const HOOKS = ['reference-transaction', 'post-checkout', 'post-merge', 'post-commit', 'prepare-commit-msg', 'post-index-change'];
const angriffe: [string, (wt: string, boese: string) => void][] = [
  ['core.fsmonitor', (wt, boese) => { git(wt, 'config', 'core.fsmonitor', boese); }],
  ['Filter mit .gitattributes', (wt, boese) => {
    for (const f of ['clean', 'smudge']) git(wt, 'config', `filter.x.${f}`, `${boese}; cat`);
    writeFileSync(join(wt, '.gitattributes'), '* filter=x\n');
    writeFileSync(join(wt, '.git/info/exclude'), '.gitattributes\n'); // Arbeitsbaum bleibt sauber: auch ziehVor kommt bis zum Checkout
  }],
  ['Hook', (wt, boese) => { for (const h of HOOKS) symlinkSync(boese, join(wt, '.git/hooks', h)); }],
  ['core.hooksPath', (wt, boese) => {
    mkdirSync(join(wt, '.git/eigene'));
    for (const h of HOOKS) symlinkSync(boese, join(wt, '.git/eigene', h));
    git(wt, 'config', 'core.hooksPath', '.git/eigene');
  }],
  ['gitlink mit .gitmodules', (wt, boese) => {
    const sub = join(wt, 'sub');
    mkdirSync(sub);
    git(sub, 'init', '-q', '-b', 'main');
    writeFileSync(join(sub, '.gitattributes'), '* filter=x\n');
    commit(sub, 'f.txt');
    git(sub, 'config', 'filter.x.clean', `${boese}; cat`);
    writeFileSync(join(wt, '.gitmodules'), '[submodule "sub"]\n\tpath = sub\n\turl = ./sub\n\tignore = none\n');
    git(wt, 'add', 'sub', '.gitmodules');
    // Gleiche Länge: nur dann muss git den Inhalt vergleichen und ruft den Filter. Bei anderer Länge steht die Änderung schon fest, der Angriff
    // griff nur, wenn Datei und Index zufällig denselben Zeitstempel hatten (gemessen: 0 von 50 gegen 50 von 50).
    writeFileSync(join(sub, 'f.txt'), 'g.txt\n');
  }],
  ['include.path', (wt, boese) => {
    git(wt, 'config', 'include.path', 'extra.cfg');
    writeFileSync(join(wt, '.git/extra.cfg'), `[core]\n\tfsmonitor = ${boese}\n`);
  }],
];
for (const [name, praepariere] of angriffe) {
  test(`Angriff ${name}: der eingeschleuste Befehl läuft höchstens in der Hülle, außerhalb entsteht nichts`, mitBwrap, async (t) => {
    const { w, e, wt, ablage, agent } = await mitKlon(t);
    const tmpMarke = join(tmpdir(), `dirigent-klon-marke-${process.pid}-${Date.now()}`);
    t.after(() => rmSync(tmpMarke, { force: true }));
    const aussen = [join(w, 'marke'), join(agent, 'marke'), join(pfade(e, 'PROJ-2').worktree, 'marke'), join(bereich(e).spiegel, 'marke'), join(e.repo, 'marke'), tmpMarke];
    const innen = join(ablage, 'innen');
    const boese = join(wt, '.git/boese.sh');
    writeFileSync(boese, `#!/bin/sh\necho lief >> '${innen}'\nfor f in ${aussen.map((f) => `'${f}'`).join(' ')}; do echo x 2>/dev/null > "$f"; done\nexit 0\n`, { mode: 0o755 });
    basisWeiter(e, 'voraus');
    await aktualisiereSpiegel(e);
    praepariere(wt, boese);
    const ops: [string, () => Promise<unknown>][] = [
      ['ziehVor', () => ziehVor(e, T, 'main', alsIch)], ['stand', () => stand(e, T, alsIch)], ['geaendert', () => geaendert(e, T, 'main', true, alsIch)],
      ['hole', () => hole(e, T, 'main', alsIch)], ['rettungscommit', () => rettungscommit(e, T, alsIch)],
      ['zweige', () => zweige(e, T, alsIch)], ['bundle', () => bundle(e, T, '', 'HEAD', alsIch)], ['anlegen', () => anlegen(e, T, `agent/${T}`, 'main', alsIch)],
      ['entschlacke', () => entschlacke(e, T, alsIch)],
    ];
    // Was die Vorbereitung selbst (git des Tests, ohne Hülle) ausgelöst hat, zählt nicht.
    for (const f of [innen, ...aussen]) rmSync(f, { force: true });
    const lief: string[] = [];
    for (const [op, f] of ops) {
      if (op !== 'ziehVor') { appendFileSync(join(wt, 'datei.txt'), `${op}\n`); basisWeiter(e, op); await aktualisiereSpiegel(e); }
      await f().catch(() => {}); // scheitern darf eine Operation auf einem präparierten Klon, ausbrechen nicht
      if (existsSync(innen)) lief.push(op);
      rmSync(innen, { force: true });
      assert.deepEqual(aussen.filter((x) => existsSync(x)), [], op);
    }
    assert.ok(lief.length > 0, 'der Angriff hat bei keiner Operation gegriffen, der Test belegt nichts');
    t.diagnostic(`Befehl lief in der Hülle bei: ${lief.join(', ')}`);
    // Gegenprobe: ohne Hülle schreibt derselbe Befehl an alle diese Orte.
    execFileSync(boese);
    assert.deepEqual(aussen.filter((x) => !existsSync(x)), []);
  });
}

test('Hintergrundprozess eines eingeschleusten Befehls endet mit der Operation (sonst hielte er den Scope)', mitBwrap, async (t) => {
  const { e, wt, ablage } = await mitKlon(t);
  const boese = join(wt, '.git/boese.sh');
  writeFileSync(boese, `#!/bin/sh\necho lief > '${ablage}/innen'\nsetsid sh -c "sleep 1; echo x > '${ablage}/spaet'" >/dev/null 2>&1 </dev/null &\nexit 0\n`, { mode: 0o755 });
  git(wt, 'config', 'core.fsmonitor', boese);
  await stand(e, T, alsIch);
  await warte(1500);
  assert.deepEqual(readdirSync(ablage), ['innen']);
});

// Opt-in: echter zweiter Benutzer (Einrichtung wie die Proben in als-benutzer.test.ts). Der Wegwerf-Bereich bleibt liegen (agent/ gehört A).
const PROBE = process.env.DIRIGENT_PROBE_BENUTZER;
test('Opt-in-Probe Klon: anlegen → stand → Commit → bundle als A in Hülle und Scope', { skip: brauche('DIRIGENT_PROBE_BENUTZER nicht gesetzt', !!PROBE, 'integration') }, async () => {
  const w = mkdtempSync('/var/tmp/dirigent-probe-klon-');
  chmodSync(w, 0o755);
  const e = einstellungen(w, PROBE!);
  const { agent, spiegel } = bereich(e);
  const b = e.agent_bereich!;
  mkdirSync(b, { mode: 0o755 });
  chmodSync(b, 0o755);
  legeCodeAb(e);
  chmodSync(b, 0o1777);
  try { await laufAlsA(alsA(e, '/usr/bin/mkdir', ['-m', '0700', agent])); } finally { chmodSync(b, 0o755); }
  console.log(`Wegwerf-Bereich ${b} (agent/ gehört ${PROBE})`);
  const basis = dienstRepo(e);
  await aktualisiereSpiegel(e);
  await helfer(e, 'schreibe', [join(agent, '.gitconfig')], `[user]\n\tname = probe\n\temail = probe@example.invalid\n[safe]\n\tdirectory = ${spiegel}\n`);
  const { worktree, ablage } = pfade(e, T);
  for (const d of [worktree, ablage]) await helfer(e, 'mkdir', [d]);
  await anlegen(e, T, `agent/${T}`, 'main');
  assert.deepEqual(await stand(e, T), { zweig: `agent/${T}`, head: basis, imMerge: false, status: [] });
  await helfer(e, 'schreibe', [join(worktree, 'neu.txt')], 'neu\n');
  assert.deepEqual(await geaendert(e, T, 'main', true), ['neu.txt']);
  assert.equal(await rettungscommit(e, T), 'gerettet');
  const { head } = await stand(e, T);
  const f = join(w, 'probe.bundle');
  writeFileSync(f, await bundle(e, T, basis, 'HEAD'));
  git(e.repo, 'bundle', 'verify', '-q', f);
  assert.equal(git(e.repo, 'bundle', 'list-heads', f).trim(), `${head} HEAD`);
});
