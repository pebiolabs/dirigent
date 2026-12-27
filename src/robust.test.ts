import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dirigent, type Tracker } from './dirigent.ts';
import { befehl } from './prozess.ts';
import type { Ticket, Kommentar } from './youtrack.ts';
import { neuerZustand, schreibeZustand } from './zustand.ts';
import { WORKFLOW } from '../test/konfig.ts';

const id = 'PROJ-17';
const url = 'https://github.com/projekt/app/pull/42';
const sha = 'b'.repeat(40);
const merge = ['pr', 'merge', url, '--squash'];
const auto = [...merge, '--auto', '--match-head-commit', sha];

function fall(ctx: TestContext, status = 'In Review') {
  const w = mkdtempSync(join(tmpdir(), 'robust-'));
  ctx.after(() => rmSync(w, { recursive: true, force: true }));
  const workflow = join(w, 'WORKFLOW.md');
  writeFileSync(workflow, WORKFLOW
    .replace(/^(testdb|testdb_ab) = .*$/gm, '').replace(/^aufbau = .*$/m, 'aufbau = "true"')
    .replace(/^min_frei_gb = .*$/m, 'min_frei_gb = 0.001').replace(/^min_ram_gb = .*$/m, 'min_ram_gb = 0.001')
    .replace(/^max_bau = .*$/m, 'max_bau = 1')
    .replace(/^repo = .*$/m, `repo = "${w}"`).replace(/^worktrees = .*$/m, `worktrees = "${w}"`)
    .replace(/^vorgaenger_max_min = .*$/m, 'vorgaenger_max_min = 60'));
  const ticket: Ticket = { id, status, hatTag: true, auto: false, titel: '', beschreibung: '', erstellt: 1, vorgaenger: [] };
  const ablage = join(w, id + '.ablage');
  mkdirSync(ablage);
  const zustand = join(w, '.dirigent', id);
  mkdirSync(zustand, { recursive: true });
  execFileSync('git', ['init', '-q', join(w, id)], { stdio: ['ignore', 'pipe', 'pipe'] });
  schreibeZustand(join(zustand, 'zustand.json'), { ...neuerZustand(), phase: status === 'In Progress' ? 'bau' : 'review', plan: { n: 1, hash: 'h', dateien: ['a'], zweit: '2-zweitmeinung.md' } });
  writeFileSync(join(zustand, '2-zweitmeinung.md.gesendet'), 'ok');
  writeFileSync(status === 'In Progress' ? join(ablage, 'ergebnis.json') : join(zustand, 'ergebnis.verarbeitet'), JSON.stringify({ ergebnis: 'review', pr: url, inbetriebnahme: [] }));
  const kommentare: Kommentar[] = [];
  let zeit = Date.now();
  const yt: Tracker = {
    kandidaten: async () => ['Ready', 'In Progress'].includes(ticket.status) ? [structuredClone(ticket)] : [],
    wartende: async () => ticket.status === 'In Review' ? [structuredClone(ticket)] : [],
    staende: async () => [structuredClone(ticket)],
    kommentare: async () => [...kommentare],
    kommentiere: async (_, text) => { kommentare.push({ text, autor: 'dirigent', erstellt: zeit }); },
    setzeStatus: async (_, status) => { ticket.status = status; },
  };
  if (status === 'Ready') kommentare.push({ text: '[dirigent] Angehalten: Auto-Merge nicht einschaltbar: x', autor: 'dirigent', erstellt: zeit });
  const pr: Record<string, unknown> = {
    state: 'OPEN', url, isDraft: false, autoMergeRequest: null, headRefOid: sha, baseRefName: 'main', headRefName: 'agent/PROJ-17-2',
    isCrossRepository: false, headRepository: { name: 'app' }, headRepositoryOwner: { login: 'projekt' }, changedFiles: 1,
  };
  const dateien = [['modified', 'a', null]];
  const aufrufe: string[][] = [];
  const optionen = {
    workflow, yt, jetzt: () => zeit, scopes: () => [], ghPauseMs: 0,
    git: async ([cmd]: string[]) => {
      if (cmd === 'show') return readFileSync(new URL('../test/chef.toml', import.meta.url), 'utf8');
      if (cmd === 'remote') return 'git@github.com:projekt/app.git';
      return '';
    },
    gh: async (args: string[]) => {
      aufrufe.push(args);
      if (args[0] === 'api') return dateien.map(d => JSON.stringify(d)).join('\n');
      return JSON.stringify(pr);
    },
  };
  const neu = () => dirigent(optionen);
  return { w, ablage, ticket, yt, kommentare, pr, dateien, aufrufe, optionen, neu, spaeter: (min: number) => zeit += min * 60_000,
    merges: () => aufrufe.filter(a => a[1] === 'merge' || a[1] === 'ready') };
}

for (const status of ['In Progress', 'Ready', 'In Review']) {
  test(`${status}: geprüfter Auto-Merge genau einmal, Wache auch im selben Tick und nach Neustart`, async ctx => {
    const f = fall(ctx, status);
    await f.neu().tick();
    assert.equal(f.ticket.status, 'In Review');
    assert.deepEqual(f.merges(), [auto]);
    assert.deepEqual(f.aufrufe.find(a => a[0] === 'api'), ['api', '--hostname', 'github.com', '--paginate', 'repos/projekt/app/pulls/42/files?per_page=100', '--jq', '.[] | [.status,.filename,.previous_filename] | @json']);
    await f.neu().tick();
    assert.deepEqual(f.merges(), [auto]);
    f.spaeter(3);
    await f.neu().tick();
    assert.deepEqual(f.merges(), [auto, auto]);
  });

  test(`${status}: alter Pfad bei Umbenennung auf Seite zwei gesperrt`, async ctx => {
    const f = fall(ctx, status);
    for (let i = 1; i < 100; i++) f.dateien.push(['added', 'a' + i, null]);
    f.dateien.push(['renamed', 'neu\nname', 'ops/chef.toml']);
    f.pr.changedFiles = 101;
    await f.neu().tick();
    assert.deepEqual(f.merges(), []);
    assert.equal(f.ticket.status, 'Blocked');
    assert.match(f.kommentare.at(-1)!.text, /ops\/chef.toml/);
  });
}

test('Repository, Ziel, Fork, Zweig, SHA oder Dateiliste falsch → Halt vor Merge', async ctx => {
  for (const abweichung of [
    { url: url.replace('projekt', 'fremd') }, { baseRefName: 'dev' }, { isCrossRepository: true },
    { headRepositoryOwner: { login: 'fork' } }, { headRepository: null }, { headRefName: 'agent/PROJ-170' },
    { headRefOid: '' }, { changedFiles: 2 },
  ]) {
    const f = fall(ctx);
    Object.assign(f.pr, abweichung);
    await f.neu().tick();
    assert.deepEqual(f.merges(), []);
    assert.equal(f.ticket.status, 'Blocked', JSON.stringify(abweichung));
  }
});

test('Ersatz-Merge prüft beide Pfade und Freigabe und bindet sich an die SHA', async ctx => {
  for (const erlaubt of [false, true]) {
    const f = fall(ctx);
    Object.assign(f.pr, { autoMergeRequest: {}, mergeable: 'MERGEABLE',
      statusCheckRollup: [{ status: 'COMPLETED', conclusion: 'SUCCESS', completedAt: new Date(Date.now() - 700_000).toISOString() }] });
    f.dateien[0] = ['renamed', '.github/neu', 'alt'];
    if (erlaubt) f.kommentare.push({ autor: 'freigeber', text: 'FREIGABE: ci', erstellt: 1 });
    await f.neu().tick();
    assert.deepEqual(f.merges(), erlaubt ? [[...merge, '--match-head-commit', sha]] : []);
    assert.equal(f.ticket.status, erlaubt ? 'In Review' : 'Blocked');
  }
});

test('Übernahme während der Dateiabfrage verhindert Merge und Statuswechsel', async ctx => {
  for (const status of ['In Progress', 'In Review', 'Ready']) {
    const f = fall(ctx, status);
    const gh = f.optionen.gh;
    f.optionen.gh = async args => {
      if (args[0] === 'api') f.ticket.hatTag = false;
      return gh(args);
    };
    await f.neu().tick();
    assert.deepEqual(f.merges(), []);
    assert.equal(f.ticket.status, status);
    assert.equal(f.kommentare.length, status === 'Ready' ? 1 : 0);
  }
});

test('Mensch verschiebt beim Halt-Kommentar → kein Statuswechsel', async ctx => {
  const f = fall(ctx);
  f.pr.state = 'CLOSED';
  f.yt.kommentiere = async () => { f.ticket.status = 'Backlog'; };
  await f.neu().tick();
  assert.equal(f.ticket.status, 'Backlog');
});

test('schritt5 scheitert → Wache verwirft den alten Stand', async ctx => {
  const f = fall(ctx);
  f.pr.autoMergeRequest = {};
  const d = f.neu();
  await d.tick();
  f.yt.wartende = async () => { throw new Error('YouTrack weg'); };
  f.spaeter(200);
  for (let i = 0; i < 4; i++) await d.tick();
  assert.equal(f.aufrufe.length, 1);
  assert.deepEqual(d.stand().wartend, []);
  assert.equal(f.ticket.status, 'In Review');
});

test('Fehler bei fetch, PR oder Staging halten die Frist auch über Neustart nicht auf', async ctx => {
  for (const fehler of ['fetch', 'pr', 'run']) {
    const f = fall(ctx);
    Object.assign(f.pr, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: { oid: sha } });
    const kaputt = (fn: typeof f.optionen.gh) => async (args: string[]) => {
      if (args[0] === fehler) throw new Error('HTTP 503');
      return fn(args);
    };
    f.optionen.gh = kaputt(f.optionen.gh);
    f.optionen.git = kaputt(f.optionen.git);
    await f.neu().tick();
    assert.equal(f.ticket.status, 'In Review');
    f.spaeter(181);
    await f.neu().tick();
    assert.equal(f.ticket.status, 'Blocked');
    assert.match(f.kommentare.at(-1)!.text, /Wache.*180 min.*503/);
  }
});

test('Vorgängerfrist ab Wartekommentar überlebt Neustart, Ready beginnt neu', async ctx => {
  const f = fall(ctx, 'Ready');
  f.ticket.vorgaenger = [{ id: 'PROJ-8', status: 'Blocked' }];
  await f.neu().tick();
  f.spaeter(61);
  await f.neu().tick();
  assert.equal(f.ticket.status, 'Blocked');
  assert.match(f.kommentare.at(-1)!.text, /60 min.*PROJ-8/);
  f.ticket.status = 'Ready';
  await f.neu().tick();
  assert.equal(f.ticket.status, 'Ready');
});

test('Timeout beendet auch ignorierende Shell-Kinder mit offenen Pipes', { timeout: 3000 }, async () => {
  await assert.rejects(befehl('sh', ['-c', "trap '' TERM; sleep 20 & wait"], process.cwd(), 80, 'Aufbau'), /Aufbau: Timeout/);
  assert.equal(await befehl('git', ['--version'], process.cwd()).then(x => x.startsWith('git version')), true);
});

test('Übernahme nach Aufbau und direkt vor Start, auch bei Fortsetzung', async ctx => {
  for (const zeitpunkt of ['Aufbau', 'Statuswechsel', 'Fortsetzung']) {
    const f = fall(ctx, zeitpunkt === 'Fortsetzung' ? 'In Progress' : 'Ready');
    f.kommentare.length = 0;
    rmSync(join(f.ablage, 'ergebnis.json'), { force: true });
    // Lokales fetch-Ziel ohne Commit, der Worktree ist bereits vorhanden.
    const git = (...args: string[]) => befehl('git', args, f.w);
    await git('init', '-q');
    await git('remote', 'add', 'origin', '.');
    await git('update-ref', 'refs/tags/main', (await git('write-tree')).trim());
    const aufgebaut = () => existsSync(join(f.w, '.dirigent', id, 'aufgebaut'));
    const staende = f.yt.staende;
    f.yt.staende = async ids => {
      if (aufgebaut() && zeitpunkt !== 'Statuswechsel') f.ticket.status = 'Backlog';
      return staende(ids);
    };
    f.yt.setzeStatus = async (_, status) => {
      f.ticket.status = status;
      f.ticket.hatTag = false;
    };
    const d = f.neu();
    await d.tick();
    assert.ok(aufgebaut(), d.stand().meldungen.join('\n'));
    assert.equal(f.ticket.status, zeitpunkt === 'Statuswechsel' ? 'In Progress' : 'Backlog');
    assert.deepEqual(d.stand().laeufe, []);
    assert.ok(!existsSync(join(f.w, '.dirigent', id, 'laeufe')));
  }
});

test('auch im langen ersten Takt genau ein Merge-Auftrag', async ctx => {
  const f = fall(ctx, 'In Progress');
  const wartende = f.yt.wartende;
  f.yt.wartende = async () => { f.spaeter(3); return wartende(); };
  await f.neu().tick();
  assert.deepEqual(f.merges(), [auto]);
});

test('GitHub meldet geänderten Head → Halt ohne erneuten Merge-Versuch', async ctx => {
  const f = fall(ctx);
  const gh = f.optionen.gh;
  f.optionen.gh = async args => {
    const antwort = await gh(args);
    if (args[1] === 'merge') throw new Error('Head branch was modified');
    return antwort;
  };
  await f.neu().tick();
  assert.deepEqual(f.merges(), [auto]);
  assert.equal(f.ticket.status, 'Blocked');
  assert.match(f.kommentare.at(-1)!.text, /Head branch was modified/);
});

test('Hilfsprogramme begrenzen externe Aufrufe', () => {
  const lies = (name: string) => readFileSync(new URL('../bin/' + name, import.meta.url), 'utf8');
  assert.match(lies('dirigent-tray.py'), /subprocess.run.*timeout=10/);
  assert.match(lies('dirigent-tray.py'), /"timeout".*"xdg-open"/);
  assert.match(lies('setup-youtrack.sh'), /timeout -k 5 300 npx/);
  assert.match(lies('zweitmeinung.sh'), /\.zweitmeinung-anfrage/);
  assert.match(readFileSync(new URL('./pruefer.ts', import.meta.url), 'utf8'), /timeout: timeoutS \* 1000, killSignal: 'SIGKILL'/);
});

// Nur die Funktion port() aus dem Tray-Skript, ohne PyQt6 zu laden.
test('Tray-Skript liest den Port aus der WORKFLOW.md', { skip: (() => { try { execFileSync('python3', ['-c', 'import tomllib']); return false; } catch { return 'python3 ≥ 3.11 fehlt'; } })() }, (ctx) => {
  const w = mkdtempSync(join(tmpdir(), 'tray-'));
  ctx.after(() => rmSync(w, { recursive: true, force: true }));
  const wf = join(w, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace(/^port = .*$/m, 'port = 9123'));
  const code = 'import ast, sys, tomllib\nfrom pathlib import Path\nm = ast.parse(open(sys.argv[1]).read())\n'
    + 'exec(compile(ast.Module([n for n in m.body if isinstance(n, ast.FunctionDef) and n.name == "port"], []), "tray", "exec"))\nprint(port(Path(sys.argv[2])))';
  assert.equal(execFileSync('python3', ['-c', code, new URL('../bin/dirigent-tray.py', import.meta.url).pathname, wf], { encoding: 'utf8' }).trim(), '9123');
  assert.doesNotMatch(readFileSync(new URL('../bin/dirigent-tray.py', import.meta.url), 'utf8'), /8741/);
});

test('Übernahme bei Nacharbeit hinterlässt keinen Auftrag und überschreibt keinen Status', async ctx => {
  const f = fall(ctx);
  f.pr.mergeable = 'CONFLICTING';
  f.yt.kommentiere = async () => { f.ticket.status = 'Backlog'; };
  await f.neu().tick();
  assert.equal(f.ticket.status, 'Backlog');
  assert.ok(!existsSync(join(f.w, '.dirigent', id, 'auftrag')));
});

test('GitHub-Grenze und fehlender alter Pfad einer Umbenennung blockieren den Auftrag', async ctx => {
  for (const n of [1, 3000]) {
    const f = fall(ctx);
    if (n === 1) f.dateien[0] = ['renamed', 'a', null];
    else for (let i = 1; i < n; i++) f.dateien.push(['added', 'a' + i, null]);
    f.pr.changedFiles = n;
    await f.neu().tick();
    assert.equal(f.ticket.status, 'Blocked');
    assert.deepEqual(f.merges(), []);
  }
});
