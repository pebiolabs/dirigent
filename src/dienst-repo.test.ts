// Vertrauensprüfung des Dienst-Repos (dienst-repo.ts) und Wächter über den Produktivcode: git als A außerhalb der Hülle nur für A's globale
// Konfiguration. A ist hier „nobody“; die Rechteprobe beantwortet der Test.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { git } from '../test/als-ich.ts';
import { WORKFLOW } from '../test/konfig.ts';
import type { AWeg } from './als-benutzer.ts';
import { pruefeDienstRepo, repoWaechter } from './dienst-repo.ts';
import { dirigent, type Tracker } from './dirigent.ts';
import { doctor } from './doctor.ts';
import { TEXTE } from './texte.ts';

const A = 'nobody';
const T = TEXTE.de;
const nein = () => Object.assign(new Error('test (als A) gescheitert (Exit 1): '), { code: 1, fehler: '' });
// Antwortet auf `test -w <pfad>`: beschreibbar nur für die genannten Pfade.
function probe(beschreibbar: string[] = [], stoerung?: () => Error) {
  const gefragt: string[] = [];
  const weg: AWeg = {
    lauf: async (a) => {
      assert.deepEqual([a.befehl, ...a.args.slice(0, 5)], ['/usr/bin/sudo', '-n', '-H', '-u', A, '--']);
      if (a.args.includes('liste')) return Buffer.from('{"eintraege":[]}'); // Helfer (Aufräumen im ersten Takt)
      assert.deepEqual(a.args.slice(-3, -1), ['/usr/bin/test', '-w']);
      gefragt.push(a.args.at(-1)!);
      if (stoerung) throw stoerung();
      if (beschreibbar.includes(a.args.at(-1)!)) return Buffer.alloc(0);
      throw nein();
    },
    stoppe: async () => '',
  };
  return { gefragt, weg };
}
function repo(t: TestContext) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-dienstrepo-')));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const r = join(d, 'repo');
  mkdirSync(r);
  git(r, 'init', '-q', '-b', 'main');
  return { d, r, e: { repo: r, als_benutzer: A as string | undefined, agent_bereich: join(d, 'bereich'), isolation_pfade: undefined as string[] | undefined } };
}
// Pfad und alle Vorfahren ohne die mit Sticky-Bit (/tmp).
const kette = (p: string): string[] => (p === '/' ? ['/'] : [...kette(dirname(p)), p]).filter((x) => x !== '/tmp');

test('Dienst-Repo in Ordnung: geprüft werden Kette, .git, config und HEAD; ohne als_benutzer kein Aufruf', async (t) => {
  const { r, e } = repo(t);
  const p = probe();
  assert.equal(await pruefeDienstRepo(e, 'de', p.weg), null);
  assert.deepEqual(p.gefragt.sort(), [...kette(r), join(r, '.git'), join(r, '.git/config'), join(r, '.git/HEAD')].sort());
  const ohne = probe();
  assert.equal(await pruefeDienstRepo({ ...e, als_benutzer: undefined }, 'de', ohne.weg), null);
  assert.equal(await repoWaechter()({ ...e, als_benutzer: undefined }, 'de', true, ohne.weg), null);
  assert.equal(ohne.gefragt.length, 0);
});

test('Dienst-Repo: jeder für A beschreibbare Teil (Vorfahr, Repo, .git, config, HEAD) → Grund mit dem Pfad', async (t) => {
  const { d, r, e } = repo(t);
  for (const p of ['/', d, r, join(r, '.git'), join(r, '.git/config'), join(r, '.git/HEAD')]) {
    assert.equal(await pruefeDienstRepo(e, 'de', probe([p]).weg), T.repoBeschreibbar(p, A), p);
  }
  // Sticky-Bit entschuldigt nur einen Ordner über dem Repo, nie das Repo selbst.
  chmodSync(d, 0o1777);
  assert.equal(await pruefeDienstRepo(e, 'de', probe([d]).weg), null);
  chmodSync(r, 0o1777);
  assert.equal(await pruefeDienstRepo(e, 'de', probe([r]).weg), T.repoBeschreibbar(r, A));
});

test('Dienst-Repo: gehört ein Teil dem Session-Benutzer, zählt das als beschreibbar (auch ohne Schreibrecht im Modus)', async (t) => {
  const { e } = repo(t);
  // A = der eigene Benutzer: der erste eigene Teil der Kette ist der Grund, ohne dass die Probe ihn fragt.
  const ich = execFileSync('id', ['-un'], { encoding: 'utf8' }).trim();
  const weg: AWeg = { lauf: async () => { throw nein(); }, stoppe: async () => '' };
  assert.match(await pruefeDienstRepo({ ...e, als_benutzer: ich }, 'de', weg) ?? '', new RegExp(`^${ich} kann /.* beschreiben`));
});

test('Dienst-Repo: Symlink im Pfad, im .git oder im Verweis; Verweis unter isolation_pfade oder agent_bereich → Grund, ohne Probe', async (t) => {
  const { d, r, e } = repo(t);
  const ohneProbe = async (x: typeof e) => { const p = probe(); const g = await pruefeDienstRepo(x, 'de', p.weg); return [g, p.gefragt.filter((y) => y.startsWith(d) && y !== d).length]; };
  symlinkSync(d, join(d, 'link'));
  assert.deepEqual(await ohneProbe({ ...e, repo: join(d, 'link/repo') }), [T.repoSymlink(join(d, 'link')), 0]);
  // Auch ein Symlink, den ein „..“ wieder verlässt, ist Teil des Wegs.
  assert.deepEqual(await ohneProbe({ ...e, repo: `${d}/link/../${d.split('/').at(-1)}/repo` }), [T.repoSymlink(join(d, 'link')), 0]);

  const wt = join(d, 'wt');
  const aussen = join(d, 'aussen/git');
  mkdirSync(join(aussen, 'worktrees/wt'), { recursive: true });
  mkdirSync(wt);
  for (const f of ['config', 'HEAD']) writeFileSync(join(aussen, f), '');
  writeFileSync(join(aussen, 'worktrees/wt/commondir'), '../..\n');
  writeFileSync(join(aussen, 'worktrees/wt/HEAD'), '');
  writeFileSync(join(wt, '.git'), `gitdir: ${join(aussen, 'worktrees/wt')}\n`);
  const x = { ...e, repo: wt };
  const p = probe();
  assert.equal(await pruefeDienstRepo(x, 'de', p.weg), null);
  for (const q of [join(wt, '.git'), join(d, 'aussen'), aussen, join(aussen, 'config'), join(aussen, 'HEAD'), join(aussen, 'worktrees/wt'), join(aussen, 'worktrees/wt/commondir')]) assert.ok(p.gefragt.includes(q), q);
  for (const q of [join(wt, '.git'), join(aussen, 'config'), join(aussen, 'worktrees/wt/commondir')]) assert.equal(await pruefeDienstRepo(x, 'de', probe([q]).weg), T.repoBeschreibbar(q, A));
  assert.equal(await pruefeDienstRepo({ ...x, isolation_pfade: [join(d, 'aussen')] }, 'de', probe().weg), T.repoUnter(join(d, 'aussen'), join(d, 'aussen')));
  assert.equal(await pruefeDienstRepo({ ...x, isolation_pfade: [`${join(d, 'link/aussen')}/`] }, 'de', probe().weg), T.repoUnter(join(d, 'aussen'), join(d, 'aussen')), 'isolation_pfade über einen Symlink');
  assert.equal(await pruefeDienstRepo({ ...x, agent_bereich: join(d, 'aussen') }, 'de', probe().weg), T.repoUnter(join(d, 'aussen'), join(d, 'aussen')));
  // Verweis über einen Symlink; commondir über einen Symlink; config als Symlink; kaputter Verweis; kein Repo.
  writeFileSync(join(wt, '.git'), `gitdir: ../link/aussen/git/worktrees/wt\n`);
  assert.equal(await pruefeDienstRepo(x, 'de', probe().weg), T.repoSymlink(join(d, 'link')));
  writeFileSync(join(wt, '.git'), `gitdir: ../aussen/git/worktrees/wt\n`);
  assert.equal(await pruefeDienstRepo(x, 'de', probe().weg), null, 'relativer Verweis');
  writeFileSync(join(aussen, 'worktrees/wt/commondir'), join(d, 'link/aussen/git'));
  assert.equal(await pruefeDienstRepo(x, 'de', probe().weg), T.repoSymlink(join(d, 'link')));
  writeFileSync(join(wt, '.git'), 'kein verweis\n');
  assert.equal(await pruefeDienstRepo(x, 'de', probe().weg), T.repoFehlt(join(wt, '.git')));
  rmSync(join(r, '.git/config'));
  symlinkSync('/etc/hostname', join(r, '.git/config'));
  assert.equal(await pruefeDienstRepo(e, 'de', probe().weg), T.repoSymlink(join(r, '.git/config')));
  rmSync(join(r, '.git'), { recursive: true });
  assert.equal(await pruefeDienstRepo(e, 'de', probe().weg), T.repoFehlt(join(r, '.git')));
});

test('Dienst-Repo: läuft die Probe nicht (sudo mit Exit 1 und Meldung, anderer Exit, Frist, Benutzer fehlt) → Grund, nie „nicht beschreibbar“', async (t) => {
  const { e } = repo(t);
  for (const err of [Object.assign(new Error('sudo: a password is required'), { code: 1, fehler: 'sudo: a password is required' }), Object.assign(new Error('Exit 2'), { code: 2, fehler: '' }), Object.assign(new Error('Exit 1 mit Leerraum'), { code: 1, fehler: '\n' }), new Error('Timeout nach 10000 ms')]) {
    assert.equal(await pruefeDienstRepo(e, 'de', probe([], () => err).weg), T.repoProbe('/', err.message));
  }
  assert.match(await pruefeDienstRepo({ ...e, als_benutzer: 'gibt-es-nicht-xyz' }, 'en', probe().weg) ?? '', /could not be checked \(session user gibt-es-nicht-xyz missing\)/);
});

test('repoWaechter: geprüft beim ersten Mal, bei geänderter Konfiguration und nach 5 Minuten nur mit anstehendem Start oder nach einem Fehler', async (t) => {
  const { e } = repo(t);
  let uhr = 0, laeufe = 0, grund: string | null = null;
  const w = repoWaechter(async () => { laeufe++; return grund; }, () => uhr);
  for (let i = 0; i < 9; i++) { uhr += 30_000; await w(e, 'de', false); await w(e, 'de', true); } // 9 Takte
  assert.equal(laeufe, 1);
  uhr += 5 * 60_000;
  await w(e, 'de', false);
  assert.equal(laeufe, 1, 'im Leerlauf keine Probe');
  grund = 'x';
  assert.equal(await w(e, 'de', true), 'x');
  assert.equal(await w(e, 'de', false), 'x');
  assert.equal(laeufe, 2);
  grund = null;
  uhr += 5 * 60_000;
  assert.equal(await w(e, 'de', false), null, 'Behebung ohne anstehenden Start bemerkt');
  assert.equal(laeufe, 3);
  await w({ ...e, isolation_pfade: ['/opt/x'] }, 'de', false);
  await w({ ...e, repo: '/anders' }, 'de', false);
  assert.equal(laeufe, 5);
});

test('Dienst: unsicheres Dienst-Repo → kein Start, Grund auf der Status-Seite, kein git darin; in Ordnung → es geht weiter; Texte DE/EN', async (t) => {
  const { d, r, e } = repo(t);
  for (const sprache of ['de', 'en'] as const) {
    const workflow = join(d, `WORKFLOW.${sprache}.md`);
    writeFileSync(workflow, WORKFLOW.replace(/^(?:freigebbare_workflows|testdb|testdb_ab|stoppzonen_datei) = .*\n/gm, '').replace(/^repo = .*$/m, `repo = "${r}"`).replace(/^worktrees = .*$/m, `worktrees = "${join(d, 'wt')}"`)
      .replace('sprache = "de"', `sprache = "${sprache}"`).replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "${A}"\nagent_bereich = "${e.agent_bereich}"`));
    let gefragt = 0;
    const yt = { kandidaten: async () => { gefragt++; return []; }, wartende: async () => [], staende: async () => [] } as unknown as Tracker;
    const gits: string[][] = [];
    const starte = (weg: AWeg) => dirigent({ yt, workflow, gh: () => '[]', git: (a) => { gits.push(a); return ''; }, scopes: () => [], wegA: weg });
    const zu = probe([join(r, '.git')]);
    const x = starte(zu.weg);
    await x.tick();
    const n = zu.gefragt.length;
    await x.tick();
    assert.equal(zu.gefragt.length, n, 'zweiter Takt ohne neue Probe');
    const text = TEXTE[sprache].dienstRepo(TEXTE[sprache].repoBeschreibbar(join(r, '.git'), A));
    assert.match(text, sprache === 'de' ? /^Keine Starts: Das Dienst-Repo .* nobody kann .*\.git beschreiben/ : /^No starts: the service repo .* nobody can write to .*\.git/);
    assert.ok(x.stand().meldungen.includes(text), JSON.stringify(x.stand().meldungen));
    assert.deepEqual([gefragt, gits.length], [0, 0]);
    const y = starte(probe().weg);
    await y.tick();
    assert.equal(gefragt, 1);
    assert.ok(!JSON.stringify(y.stand().meldungen).includes(r));
  }
});

test('doctor: Zeile zum Dienst-Repo ✓ oder ✗ mit dem Pfad; scheitert die Probe, auch ✗; ohne als_benutzer keine Zeile', async (t) => {
  const { d, r, e } = repo(t);
  const wf = join(d, 'WORKFLOW.md');
  const basis = WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace(/^repo = .*$/m, `repo = "${r}"`);
  writeFileSync(wf, basis.replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "${A}"\nagent_bereich = "${e.agent_bereich}"`));
  const zeilen = async (datei: string, antwort: (p: string) => void, sprache?: 'en') => (await doctor(datei, { sprache, holen: async () => new Response('{}', { status: 200 }), env: { YOUTRACK_TOKEN: 't' }, node: '24.0.0', lesen: () => 'git@github.com:o/r.git',
    ausfuehren: (_b, a) => { if (a.at(-3) === '/usr/bin/test' && a.at(-2) === '-w') antwort(a.at(-1)!); } })).zeilen.filter((z) => /Dienst-Repo für den Session|Service repo not/.test(z));
  const kein = () => { throw Object.assign(new Error('Command failed'), { status: 1 }); };
  assert.deepEqual(await zeilen(wf, kein), [`✓ Dienst-Repo für den Session-Benutzer nicht beschreibbar: ${r}`]);
  assert.deepEqual(await zeilen(wf, (p) => { if (p !== join(r, '.git/config')) kein(); }), [`✗ Dienst-Repo für den Session-Benutzer nicht beschreibbar: ${T.repoBeschreibbar(join(r, '.git/config'), A)}`]);
  assert.deepEqual(await zeilen(wf, () => { throw new Error('sudo: Passwort nötig', { cause: Object.assign(new Error('x'), { status: 1 }) }); }, 'en'), ['✗ Service repo not writable for the session user: / could not be checked (sudo: Passwort nötig)']);
  const ohne = join(d, 'OHNE.md');
  writeFileSync(ohne, basis);
  assert.deepEqual(await zeilen(ohne, () => assert.fail('Probe ohne als_benutzer')), []);
});

// Wächter (statisch, über src/*.ts ohne Tests): git als A läuft außerhalb der Hülle nur in klonA auf A's globaler Konfiguration.
const SRC = dirname(fileURLToPath(import.meta.url));
const quellen = () => Object.fromEntries(readdirSync(SRC).filter((n) => n.endsWith('.ts') && !n.endsWith('.test.ts')).map((n) => [n, readFileSync(join(SRC, n), 'utf8')]));
// Zeilen ohne reine Kommentarzeilen, je mit der Deklaration auf oberster Ebene, in der sie stehen.
function zeilenVon(text: string) {
  let in_ = '';
  return text.split('\n').flatMap((z) => {
    in_ = /^(?:export )?(?:async )?(?:function|const|let|class) (\w+)/.exec(z)?.[1] ?? in_;
    return /^\s*\/\//.test(z) ? [] : [{ in_, z }];
  });
}
function waechter(q: Record<string, string>) {
  const treffer = (re: RegExp) => Object.entries(q).flatMap(([n, text]) => zeilenVon(text).flatMap(({ in_, z }) => [...z.matchAll(re)].map((m) => `${n} ${in_}: ${m[0]}`)));
  assert.deepEqual(treffer(/\b(?:gitA(?:Aufruf|Bytes)?|klonVon)\b/g), [
    'als-benutzer.ts gitAAufruf: gitAAufruf', 'als-benutzer.ts gitA: gitA', 'als-benutzer.ts gitA: gitAAufruf', 'als-benutzer.ts klonA: gitA', 'als-benutzer.ts klonA: gitA',
  ]);
  // Direkt über alsA: nur gitAAufruf und die Identitätsprobe von doctor (git config, kein Repo).
  assert.deepEqual(treffer(/\balsA\w*\([^\n]*['"`](?:[\w/]*\/)?git\b/g).map((x) => x.split(':')[0]), ['als-benutzer.ts gitAAufruf', 'doctor.ts pruefeSessionBenutzer']);
  for (const z of zeilenVon(q['als-benutzer.ts']).filter((x) => x.in_ === 'klonA' && /\bgitA\(/.test(x.z))) assert.match(z.z, /gitA\(e, \['config', '--global', '--(?:get-all|add)', 'safe\.directory'/);

  // git des Dienstes auf einem Ticket-Ordner gibt es nur im Zweig ohne als_benutzer.
  const platz = zeilenVon(q['arbeitsplatz.ts']);
  const aufTicket = platz.filter((x) => /\bgit\((?!e\.repo\b|s,|cwd: string)/.test(x.z));
  assert.deepEqual([...new Set(aufTicket.map((x) => x.in_))], ['ziehVor', 'entschlacke', 'raeumeAb']);
  for (const x of aufTicket.filter((y) => y.in_ === 'entschlacke')) assert.match(x.z, /^\s*else await git\(/);
  assert.deepEqual(platz.filter((x) => /(?<!function )(?<!klon\.)\bziehVor\(/.test(x.z)).map((x) => x.z.trim()), ['else await ziehVor(e, worktree);']);
  const ab = platz.filter((x) => x.in_ === 'raeumeAb').map((x) => x.z);
  const raus = ab.findIndex((z) => /^\s*if \(e\.als_benutzer\) return /.test(z));
  assert.ok(raus >= 0 && raus < ab.findIndex((z) => /\bgit\(/.test(z)));
  const dienst = zeilenVon(q['dirigent.ts']).map((x) => x.z);
  const mitC = dienst.flatMap((z, i) => (/\bgit\(\['-C'/.test(z) ? [i] : []));
  assert.equal(mitC.length, 2);
  // g ist der importierte Stand: nur mit als_benutzer gesetzt, und dort immer (ohne Import hält die Auswertung vorher an).
  for (const i of mitC) assert.ok(/\bg \? g\.zweig : \(await git\(/.test(dienst[i]) || (/^\s*const wt = /.test(dienst[i - 1]) && /^\s*if \(.* && !e\(\)\.als_benutzer\) \{$/.test(dienst[i - 2])), dienst[i]);
  const gDa = dienst.findIndex((z) => /^\s*let g: Entgegengenommen \| undefined;$/.test(z));
  assert.ok(gDa > 0 && /^\s*if \(e\(\)\.als_benutzer\) \{$/.test(dienst[gDa + 1]) && dienst.filter((z) => /^\s*g = /.test(z)).length === 1);

  // Prüfer: jedes git hängt an fehlenden Daten des Dienstes (nur Evals), und `review --json` verlangt sie immer.
  const pr = zeilenVon(q['pruefer.ts']).map((x) => x.z);
  const gits = pr.filter((z) => /(?:execFile|spawn)(?:Sync)?\('git'/.test(z));
  assert.equal(gits.length, 4);
  for (const z of gits) assert.match(z, /= opt\.daten\?\.\w+ \?\? execFileSync\('git'/);
  const json = zeilenVon(q['pruefer.ts']).filter((x) => x.in_ === 'fuehreReviewJsonAus').map((x) => x.z);
  assert.ok(json.some((z) => /if \(!datei\) .*return 1;/.test(z)), json.join('\n'));
  const aufrufe = json.filter((z) => /\bbewerteCodeReview\(/.test(z));
  assert.ok(aufrufe.length === 1 && /bewerteCodeReview\(\{[^}]*\bdaten \}\)/.test(aufrufe[0]), json.join('\n'));
}

test('Wächter: git als A außerhalb der Hülle nur in klonA; Dienst und Prüfer ohne git auf Ticket-Ordnern mit als_benutzer', () => {
  const q = quellen();
  waechter(q);
  // Gegenprobe: jede dieser Änderungen macht ihn rot.
  const mit = (n: string, alt: string | RegExp, neu: string) => { const s = q[n].replace(alt, neu); assert.notEqual(s, q[n], `${n}: ${alt}`); return { ...q, [n]: s }; };
  const vorne = (n: string, text: string) => ({ ...q, [n]: `${q[n]}\n${text}\n` });
  for (const [name, x] of Object.entries({
    'neuer gitA-Aufruf': vorne('dirigent.ts', "const x = (e: E, wt: string) => gitA(e, ['-C', wt, 'status']);"),
    'gitA über Namensraum': vorne('main.ts', "ab.gitA(start, ['status']);"),
    'gitABytes zurück': vorne('klon.ts', 'export const gitABytes = 1;'),
    'alsA mit git': vorne('arbeitsplatz.ts', "const y = (e: E) => alsA(e, 'git', ['status']);"),
    'klonA auf einem Repo': mit('als-benutzer.ts', "gitA(e, ['config', '--global', '--add'", "gitA(e, ['config', '--add'"),
    'Dienst-git im Ticket-Ordner': vorne('arbeitsplatz.ts', "async function neu(e: E, wt: string) { await git(wt, 'status'); }"),
    'raeumeAb ohne Abzweig': mit('arbeitsplatz.ts', '    if (e.als_benutzer) return await raeumeKlonAb(e, ticket, weg);\n', ''),
    'dirigent.ts ohne Abzweig': vorne('dirigent.ts', "const z = await git(['-C', wt, 'rev-parse', 'HEAD']);"),
    'Merge-Schritt ohne Abzweig': mit('dirigent.ts', 's().laeuft && !e().als_benutzer', 's().laeuft'),
    'Prüfer mit eigenem git': mit('pruefer.ts', 'opt.daten?.diff ?? ', ''),
  })) assert.throws(() => waechter(x), assert.AssertionError, name);
});
