// Übergabe per Bundle (Stufe 1, nur als_benutzer): echte git-Repos unter tmp (bare origin, Dienst-Repo, Repo von „A“), gh als Attrappe.
// A ist hier der Testbenutzer selbst; was als A läuft (Kopf lesen, Bundle erzeugen), steht in Rückrufen wie im Dienst (dirigent.ts uebergabe).
// Ende-zu-Ende mit echtem zweiten Benutzer: Probe S5 in als-benutzer.test.ts (CI-Job integration).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { brauche } from '../test/brauche.ts';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { laufAlsA, laufAlsABytes, type AlsAAufruf } from './als-benutzer.ts';
import { aktualisiereSpiegel, holePrZweige, klonStart, rette, worktreeStart } from './arbeitsplatz.ts';
import type { Einstellungen } from './config.ts';
import { befehl } from './prozess.ts';
import { TEXTE } from './texte.ts';
import { DATEI, kopfUebernommen, liesUebernahme, nimmEntgegen, uebernimm as schliesseAb, uebernommen, type UebernahmeOpts } from './uebernahme.ts';

const ID = ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'init.defaultBranch=main'];
const g = (cwd: string, ...a: string[]) => {
  const r = spawnSync('git', [...ID, ...a], { cwd, encoding: 'utf8' });
  assert.equal(r.status, 0, `git ${a.join(' ')}: ${r.stderr}`);
  return r.stdout.trim();
};
const T = TEXTE.de;
// Beide Schritte hintereinander, wie im Dienst ohne Prüfung und Review dazwischen (dirigent.ts).
const uebernimm = async (o: UebernahmeOpts, t: typeof T) => { const r = await nimmEntgegen(o, t); return 'halt' in r ? r : schliesseAb(o, r, t); };
const URL_PR = 'https://github.com/o/r/pull/7';

function welt() {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-uebernahme-')));
  const bare = join(d, 'origin.git');
  g(d, 'init', '-q', '--bare', '-b', 'main', bare);
  const quelle = join(d, 'quelle');
  g(d, 'clone', '-q', bare, quelle);
  writeFileSync(join(quelle, 'README.md'), 'x\n');
  g(quelle, 'add', '.');
  g(quelle, 'commit', '-qm', 'start');
  g(quelle, 'push', '-q', 'origin', 'HEAD:main');
  const dienst = join(d, 'dienst');
  const a = join(d, 'a');
  g(d, 'clone', '-q', bare, dienst);
  g(d, 'clone', '-q', bare, a);
  g(a, 'switch', '-q', '-c', 'agent/PROJ-1');
  const zustand = join(d, 'zustand');
  mkdirSync(zustand);
  const gitLog: string[][] = [];
  const git = (args: string[], env?: Record<string, string>) => { gitLog.push(args); return befehl('git', args, dienst, 60_000, undefined, env); };
  const ghLog: string[][] = [];
  const w = {
    d, bare, quelle, dienst, a, zustand, gitLog, ghLog,
    prs: [] as { number: number; url: string; state: string; baseRefName: string; headRefOid?: string; isCrossRepository?: boolean }[],
    ghFehler: '',
    commit: (datei: string, inhalt: string | Buffer) => { writeFileSync(join(a, datei), inhalt); g(a, 'add', '-A'); g(a, 'commit', '-qm', datei); return g(a, 'rev-parse', 'HEAD'); },
    kopf: () => ({ zweig: g(a, 'branch', '--show-current'), head: g(a, 'rev-parse', 'HEAD'), offen: g(a, 'status', '--porcelain', '--untracked-files=all').split('\n').filter(Boolean) }),
    bundleAus: (...revs: string[]) => spawnSync('git', ['-C', a, 'bundle', 'create', '-', ...revs], { maxBuffer: 1 << 30 }).stdout,
    remote: () => spawnSync('git', ['-C', bare, 'rev-parse', '-q', '--verify', 'refs/heads/agent/PROJ-1'], { encoding: 'utf8' }).stdout.trim(),
    gh: async (args: string[]) => {
      ghLog.push(args);
      if (args[1] === 'list') return JSON.stringify(w.prs);
      if (args[1] === 'create') {
        if (w.ghFehler) throw new Error(w.ghFehler);
        assert.equal(readFileSync(args[args.indexOf('--body-file') + 1], 'utf8'), 'Zusammenfassung');
        w.prs = [{ number: 7, url: URL_PR, state: 'OPEN', baseRefName: 'main' }];
        return `${URL_PR}\n`;
      }
      throw new Error(`gh ${args.join(' ')}`);
    },
    opts: (x: Partial<UebernahmeOpts> = {}): UebernahmeOpts => ({
      ticket: 'PROJ-1', basisZweig: 'main', zustand, repo: dienst, git, gh: w.gh,
      bundle: async (basis: string) => w.bundleAus(`${basis}..HEAD`),
      zonen: async (p: string[]) => (p.some((x) => x.startsWith('.github/')) ? 'Zone ci berührt' : undefined),
      titel: 'Titel [PROJ-1]', text: 'Zusammenfassung', ...x, a: x.a ?? w.kopf(),
    }),
    zaehle: (art: string) => gitLog.filter((x) => x.includes(art)).length,
    weg: () => rmSync(d, { recursive: true, force: true }),
  };
  return w;
}
const halt = (r: object) => ('halt' in r ? (r as { halt: string }).halt : '');

test('Übergabe: Bundle → Import → Push in origin → PR per gh-Attrappe; erneuter Aufruf (Absturz nach PR) ohne Doppel-PR und ohne zweiten Push', async () => {
  const w = welt();
  try {
    const sha = w.commit('neu.txt', 'neu\n');
    assert.deepEqual(await uebernimm(w.opts(), T), { sha, pr: URL_PR });
    assert.equal(w.remote(), sha);
    const create = w.ghLog.filter((x) => x[1] === 'create');
    assert.equal(create.length, 1);
    assert.deepEqual(create[0].slice(0, 8), ['pr', 'create', '--head', 'agent/PROJ-1', '--base', 'main', '--title', 'Titel [PROJ-1]']);
    assert.equal(existsSync(create[0].at(-1)!), false, 'PR-Text-Datei danach weg');
    assert.deepEqual(readdirSync(w.zustand).sort(), [DATEI], 'kein Bundle liegen geblieben');
    assert.equal(statSync(join(w.zustand, DATEI)).isFile(), true);
    const [e] = liesUebernahme(w.zustand);
    assert.deepEqual([e.zweig, e.sha, e.stand, e.pr, e.erwartet], ['agent/PROJ-1', sha, 'fertig', URL_PR, '']);
    assert.equal(e.basis, g(w.dienst, 'rev-parse', 'origin/main'));
    assert.deepEqual(uebernommen(w.zustand), [sha]);
    assert.equal(g(w.dienst, 'rev-parse', 'refs/dirigent/eingang/PROJ-1'), sha);
    // Push nur mit Lease auf „Zweig fehlt“ und ohne Hooks.
    const push = w.gitLog.find((x) => x.includes('push'))!;
    assert.ok(push.includes('--force-with-lease=refs/heads/agent/PROJ-1:') && push.includes('--no-verify') && push.includes('core.hooksPath=/dev/null'), push.join(' '));
    // Alle git-Aufrufe des Dienstes im Dienst-Repo; keiner nennt A's Repo.
    for (const x of w.gitLog) assert.ok(!x.join(' ').includes(w.a), x.join(' '));
    // Absturz nach dem PR (Ergebnis noch nicht verarbeitet): gleicher Stand → derselbe PR, kein Push, kein neuer PR.
    assert.deepEqual(await uebernimm(w.opts(), T), { sha, pr: URL_PR });
    assert.equal(w.zaehle('push'), 1);
    assert.equal(w.ghLog.filter((x) => x[1] === 'create').length, 1);
  } finally { w.weg(); }
});

test('Übergabe: Absturz nach Push, vor dem PR → Wiederaufnahme ohne zweiten Push, genau ein PR', async () => {
  const w = welt();
  try {
    const sha = w.commit('neu.txt', 'neu\n');
    w.ghFehler = 'Netz weg';
    await assert.rejects(uebernimm(w.opts(), T), /Netz weg/);
    assert.equal(w.remote(), sha);
    assert.equal(liesUebernahme(w.zustand)[0].stand, 'gepusht');
    assert.deepEqual(uebernommen(w.zustand), [sha], 'gepusht zählt als übernommen');
    w.ghFehler = '';
    assert.deepEqual(await uebernimm(w.opts(), T), { sha, pr: URL_PR });
    assert.equal(w.zaehle('push'), 1);
    assert.equal(w.ghLog.filter((x) => x[1] === 'create').length, 2, 'ein gescheiterter, ein erfolgreicher Versuch');
    assert.equal(w.prs.length, 1);
  } finally { w.weg(); }
});

test('Übergabe: Nacharbeit mit offenem PR → force-with-lease auf den bekannten Kopf, kein neuer PR', async () => {
  const w = welt();
  try {
    const sha = w.commit('neu.txt', 'neu\n');
    await uebernimm(w.opts(), T);
    // Nacharbeit schreibt die Geschichte um (amend): nur mit Lease auf den vom Dienst veröffentlichten Stand.
    writeFileSync(join(w.a, 'neu.txt'), 'besser\n');
    g(w.a, 'commit', '-qa', '--amend', '-m', 'besser');
    const sha2 = g(w.a, 'rev-parse', 'HEAD');
    assert.deepEqual(await uebernimm(w.opts(), T), { sha: sha2, pr: URL_PR });
    assert.equal(w.remote(), sha2);
    const push = w.gitLog.filter((x) => x.includes('push')).at(-1)!;
    assert.ok(push.includes(`--force-with-lease=refs/heads/agent/PROJ-1:${sha}`), push.join(' '));
    assert.equal(w.ghLog.filter((x) => x[1] === 'create').length, 1);
    assert.deepEqual(uebernommen(w.zustand).sort(), [sha, sha2].sort());
  } finally { w.weg(); }
});

test('Übergabe: fremde Änderung am Remote-Zweig, geschlossener/gemergter PR oder andere Basis → Halt, nichts überschrieben, kein neuer PR', async () => {
  const w = welt();
  try {
    const sha = w.commit('neu.txt', 'neu\n');
    await uebernimm(w.opts(), T);
    // Jemand anderes pusht auf den Zweig.
    g(w.quelle, 'fetch', '-q', 'origin', 'agent/PROJ-1');
    g(w.quelle, 'switch', '-q', '-c', 'fremd', 'FETCH_HEAD');
    writeFileSync(join(w.quelle, 'fremd.txt'), 'f\n');
    g(w.quelle, 'add', '.');
    g(w.quelle, 'commit', '-qm', 'fremd');
    g(w.quelle, 'push', '-q', 'origin', 'HEAD:agent/PROJ-1');
    const fremd = w.remote();
    const sha2 = w.commit('mehr.txt', 'm\n');
    assert.match(halt(await uebernimm(w.opts(), T)), new RegExp(`^Übergabe an dirigent abgebrochen: Zweig agent/PROJ-1 auf origin steht auf ${fremd}`));
    assert.equal(w.remote(), fremd);
    for (const [state, basis] of [['CLOSED', 'main'], ['MERGED', 'main'], ['OPEN', 'anders']]) {
      const v = welt();
      try {
        v.prs = [{ number: 3, url: 'https://github.com/o/r/pull/3', state, baseRefName: basis }];
        const s = v.commit('neu.txt', 'neu\n');
        assert.match(halt(await uebernimm(v.opts(), T)), new RegExp(`PR https://github.com/o/r/pull/3 ist ${state} \\(Ziel ${basis}\\); kein neuer PR`));
        assert.equal(v.remote(), '', state);
        assert.equal(v.ghLog.filter((x) => x[1] === 'create').length, 0);
      } finally { v.weg(); }
    }
  } finally { w.weg(); }
});

test('Übergabe: Kopf ≠ Bundle, keine SHA, falscher Zweig, offene Änderungen → Halt ohne Push', async () => {
  const w = welt();
  try {
    const sha = w.commit('neu.txt', 'neu\n');
    // A committet zwischen dem Lesen des Kopfs und dem Bundle: der Kopf im Bundle passt nicht.
    const kopf = w.kopf();
    w.commit('spaet.txt', 's\n');
    assert.match(halt(await uebernimm(w.opts({ a: kopf }), T)), /Bundle abgelehnt \(erwartet genau einen Ref HEAD auf/);
    assert.match(halt(await uebernimm(w.opts({ a: { ...w.kopf(), head: '../x' } }), T)), /Bundle abgelehnt \(HEAD\)/);
    assert.match(halt(await uebernimm(w.opts({ a: { ...w.kopf(), zweig: 'main' } }), T)), /Zweig main gehört nicht zu diesem Ticket/);
    assert.match(halt(await uebernimm(w.opts({ a: { ...w.kopf(), zweig: 'agent/PROJ-12' } }), T)), /gehört nicht zu diesem Ticket/);
    writeFileSync(join(w.a, 'offen.txt'), 'o\n');
    assert.match(halt(await uebernimm(w.opts(), T)), /nicht committete Änderungen im Worktree \(\?\? offen\.txt\)/);
    assert.equal(w.remote(), '');
    assert.equal(w.zaehle('push'), 0);
    assert.equal(TEXTE.en.uebergabe('x'), 'Hand-over to dirigent aborted: x. No push, no PR.');
  } finally { w.weg(); }
});

test('Übergabe: bösartige Bundles (zwei Refs, falscher Ref-Name, fehlende Basis, Übergröße, kein Bundle) → abgelehnt, kein Eingangsref, kein Push', async () => {
  const w = welt();
  try {
    const basis = g(w.dienst, 'rev-parse', 'origin/main');
    const lokal = w.commit('lokal.txt', 'nur bei A\n'); // nie im Dienst-Repo
    const sha = w.commit('neu.txt', 'neu\n');
    const faelle: [string, () => Promise<Buffer>, RegExp][] = [
      ['zwei Refs', async () => w.bundleAus(`${basis}..HEAD`, 'agent/PROJ-1'), /genau einen Ref HEAD/],
      ['falscher Ref', async () => w.bundleAus(`${basis}..agent/PROJ-1`), /genau einen Ref HEAD/],
      ['fehlende Basis', async () => w.bundleAus(`${lokal}..HEAD`), /Bundle abgelehnt \(git bundle verify/],
      ['kein Bundle', async () => Buffer.from('kein bundle\n'), /Bundle abgelehnt/],
    ];
    for (const [name, bundle, muster] of faelle) {
      assert.match(halt(await uebernimm(w.opts({ bundle }), T)), muster, name);
      assert.equal(spawnSync('git', ['-C', w.dienst, 'rev-parse', '-q', '--verify', 'refs/dirigent/eingang/PROJ-1']).status, 1, name);
      assert.deepEqual(readdirSync(w.zustand), [], `${name}: Bundle-Datei weg, kein Zustand`);
    }
    assert.match(halt(await uebernimm(w.opts({ max: 100 }), T)), /Bundle abgelehnt \(Bundle größer als 100 Bytes\)/);
    assert.equal(w.remote(), '');
    assert.equal(w.zaehle('push'), 0);
  } finally { w.weg(); }
});

test('Übergabe: Stoppzone im Bundle → Halt vor dem Push; Zonen aus der gebundenen Basis-SHA, Diff aus dem importierten Commit', async () => {
  const w = welt();
  try {
    mkdirSync(join(w.a, '.github'));
    const sha = w.commit('.github/ci.yml', 'x\n');
    let gesehen: [string[], string] = [[], ''];
    const zonen = async (p: string[], basis: string) => { gesehen = [p, basis]; return p.includes('.github/ci.yml') ? T.reviewMitZone('.github/ci.yml', 'ci') : undefined; };
    assert.match(halt(await uebernimm(w.opts({ zonen }), T)), /\.github\/ci\.yml ist geändert \(Bereich ci, nicht freigegeben\)/);
    assert.deepEqual(gesehen, [['.github/ci.yml'], g(w.dienst, 'rev-parse', 'origin/main')]);
    assert.equal(w.remote(), '');
    // Umbenennung: beide Pfade zählen (--no-renames).
    g(w.a, 'mv', 'README.md', 'LIESMICH.md');
    g(w.a, ...ID, 'commit', '-qm', 'mv');
    await uebernimm(w.opts({ zonen }), T);
    assert.deepEqual(gesehen[0].sort(), ['.github/ci.yml', 'LIESMICH.md', 'README.md']);
  } finally { w.weg(); }
});

test('Übergabe: gepusht wird die importierte SHA, auch wenn der Eingangs-Ref oder der Klon inzwischen woanders steht; Zone vor dem Push erneut geprüft', async () => {
  const w = welt();
  try {
    const sha = w.commit('neu.txt', 'neu\n');
    const r = await nimmEntgegen(w.opts(), T);
    assert.ok(!('halt' in r));
    assert.deepEqual(r, { zweig: 'agent/PROJ-1', sha, basis: g(w.dienst, 'rev-parse', 'origin/main'), pfade: ['neu.txt'] });
    assert.deepEqual([w.remote(), w.zaehle('push'), w.ghLog.length, existsSync(join(w.zustand, DATEI))], ['', 0, 0, false], 'der Import veröffentlicht und merkt nichts');
    g(w.dienst, 'update-ref', 'refs/dirigent/eingang/PROJ-1', 'origin/main');
    w.commit('spaet.txt', 's\n');
    assert.match(halt(await schliesseAb({ ...w.opts(), zonen: async () => 'Freigabe entfallen' }, r, T)), /Freigabe entfallen/);
    assert.equal(w.zaehle('push'), 0);
    assert.deepEqual(await schliesseAb(w.opts(), r, T), { sha, pr: URL_PR });
    assert.equal(w.remote(), sha);
  } finally { w.weg(); }
});

test('Übergabe: A-Repo mit bösartiger config und Hooks bleibt unausgeführt, Hooks des Dienst-Repos auch; nichts außerhalb des Dienst-Repos', async () => {
  const w = welt();
  try {
    const marke = join(w.d, 'ausgefuehrt');
    const skript = `#!/bin/sh\necho "$0" >> ${JSON.stringify(marke)}\n`;
    for (const repo of [w.a, w.dienst]) {
      for (const h of ['pre-push', 'reference-transaction', 'post-checkout', 'post-merge', 'post-update']) writeFileSync(join(repo, '.git', 'hooks', h), skript, { mode: 0o755 });
    }
    writeFileSync(join(w.d, 'fsmonitor'), `${skript}exit 1\n`, { mode: 0o755 });
    g(w.a, 'config', 'core.fsmonitor', join(w.d, 'fsmonitor'));
    g(w.a, 'config', 'core.hooksPath', join(w.a, '.git', 'hooks'));
    const sha = w.commit('neu.txt', 'neu\n');
    // Was als A in A's Repo läuft (Commit, Kopf lesen, Bundle), darf A's Hooks auslösen; gemessen wird nur der Dienst-Teil.
    const a = w.kopf();
    const bundle = w.bundleAus(`${g(w.dienst, 'rev-parse', 'origin/main')}..HEAD`);
    rmSync(marke, { force: true });
    assert.deepEqual(await uebernimm(w.opts({ a, bundle: async () => bundle }), T), { sha, pr: URL_PR });
    assert.equal(existsSync(marke) ? readFileSync(marke, 'utf8') : '', '', 'kein Hook und kein fsmonitor ausgeführt');
    for (const x of w.gitLog) assert.ok(!x.join(' ').includes(w.a), x.join(' '));
  } finally { w.weg(); }
});

// N-A: laufAlsA dekodiert stdout als UTF-8 und beschädigt Binärdaten; laufAlsABytes reicht sie unverändert durch. Hier ohne sudo (der Aufruf
// ist nachgebaut, laufAlsABytes startet befehl/args wie gegeben), damit es ohne zweiten Benutzer läuft.
test('N-A: Bundle mit Binärdatei über laufAlsABytes unverändert übertragen, verifiziert und importiert (laufAlsA wäre kaputt)', async () => {
  const w = welt();
  try {
    const bin = Buffer.from([...Array(256).keys(), 0xff, 0xfe, 0xc3, 0x28, 0x00, 0x80]);
    const sha = w.commit('bild.bin', bin);
    const gitPfad = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
    const aufruf = (basis: string) => ({ befehl: gitPfad, args: ['-C', w.a, 'bundle', 'create', '-', `${basis}..HEAD`], cwd: '/' }) as unknown as AlsAAufruf;
    const basis = g(w.dienst, 'rev-parse', 'origin/main');
    const echt = await laufAlsABytes(aufruf(basis));
    assert.notDeepEqual(Buffer.from(await laufAlsA(aufruf(basis)), 'utf8'), echt, 'Text-Weg verändert die Bytes');
    assert.deepEqual(await uebernimm(w.opts({ bundle: (b) => laufAlsABytes(aufruf(b)) }), T), { sha, pr: URL_PR });
    assert.deepEqual(spawnSync('git', ['-C', w.dienst, 'cat-file', 'blob', `${sha}:bild.bin`]).stdout, bin);
    assert.deepEqual(spawnSync('git', ['-C', w.bare, 'cat-file', 'blob', `${sha}:bild.bin`]).stdout, bin);
  } finally { w.weg(); }
});

// N-D: gesichert ist nur ein nachweislich übernommener Commit (Kopf des Zweigs == übernommene SHA); weitere lokale Commits werden gerettet.
test('N-D: rette mit übernommenen SHAs – übernommener Stand ohne Tag, zusätzlicher lokaler Commit mit Tag; ohne Nachweis wie bisher', async () => {
  const w = welt();
  try {
    const e = { repo: w.a, zeitzone: 'Europe/Berlin' } as Einstellungen;
    const sha = w.commit('neu.txt', 'neu\n');
    await uebernimm(w.opts(), T);
    const gesichert = uebernommen(w.zustand);
    // A's Remote-Zweige kennen den Push nicht (A pusht nicht): ohne Nachweis gälte der Zweig als ungesichert.
    assert.equal(await rette(e, 'agent/PROJ-1', new Date('2026-12-20T12:00:00Z'), gesichert), null);
    w.commit('danach.txt', 'd\n');
    assert.equal(await rette(e, 'agent/PROJ-1', new Date('2026-12-20T12:00:00Z'), gesichert), 'rettung/PROJ-1-20261220-1300');
    assert.equal(g(w.a, 'rev-parse', 'rettung/PROJ-1-20261220-1300'), g(w.a, 'rev-parse', 'HEAD'));
    // Nur vorbereitet (nicht gepusht) zählt nicht.
    writeFileSync(join(w.zustand, DATEI), JSON.stringify([{ ...liesUebernahme(w.zustand)[0], sha: g(w.a, 'rev-parse', 'HEAD'), stand: 'vorbereitet' }]));
    assert.deepEqual(uebernommen(w.zustand), []);
  } finally { w.weg(); }
});

test('Spiegel: bare, Dienst-eigen, 0755, ohne Remote und Hooks, für andere lesbar; zieht origin/<basis> des Dienst-Repos nach', async () => {
  const w = welt();
  try {
    const e = { repo: w.dienst, agent_bereich: w.d, als_benutzer: 'agent' } as Einstellungen;
    const s = join(w.d, 'spiegel.git');
    await aktualisiereSpiegel(e);
    assert.equal(statSync(s).mode & 0o777, 0o755);
    assert.equal(g(s, 'rev-parse', 'main'), g(w.dienst, 'rev-parse', 'origin/main'));
    assert.equal(g(s, 'rev-parse', '--is-bare-repository'), 'true');
    assert.doesNotMatch(readFileSync(join(s, 'config'), 'utf8'), /\[remote|url\s*=/);
    const dateien = (readdirSync(join(s, 'objects'), { recursive: true }) as string[]).map((n) => join(s, 'objects', n)).filter((f) => statSync(f).isFile());
    assert.ok(dateien.length > 0);
    for (const f of dateien) assert.ok(statSync(f).mode & 0o004, `${f} für andere lesbar`);
    // Neuer Stand auf origin, Dienst holt, Spiegel zieht nach (idempotent, ohne neues init).
    writeFileSync(join(w.quelle, 'b.txt'), 'b\n');
    g(w.quelle, 'add', '.');
    g(w.quelle, 'commit', '-qm', 'b');
    g(w.quelle, 'push', '-q', 'origin', 'HEAD:main');
    g(w.dienst, 'fetch', '-q', 'origin', 'main');
    await aktualisiereSpiegel(e);
    assert.equal(g(s, 'rev-parse', 'main'), g(w.quelle, 'rev-parse', 'HEAD'));
    // Ein Klon aus dem Spiegel (wie der eines Tickets) sieht den Stand unter origin/main.
    g(w.d, 'clone', '-q', '--no-checkout', `file://${s}`, join(w.d, 'klon'));
    assert.equal(g(join(w.d, 'klon'), 'rev-parse', 'origin/main'), g(w.quelle, 'rev-parse', 'HEAD'));
  } finally { w.weg(); }
});

// Diff-Prüfung 1 (Codex): Wiederaufnahme streng gegen den zuletzt gespeicherten Eintrag des Zweigs (N-C).
test('Wiederaufnahme: gelöschter Remote-Zweig, Rücksprung auf einen älteren veröffentlichten Stand, ersetzter PR, anderes Repo → Halt', async () => {
  const geloescht = welt();
  try {
    const sha = geloescht.commit('neu.txt', 'neu\n');
    await uebernimm(geloescht.opts(), T);
    g(geloescht.bare, 'update-ref', '-d', 'refs/heads/agent/PROJ-1');
    geloescht.commit('mehr.txt', 'm\n');
    assert.match(halt(await uebernimm(geloescht.opts(), T)), /Zweig agent\/PROJ-1 auf origin steht auf –, nicht auf einem von dirigent veröffentlichten Stand/);
    assert.equal(geloescht.remote(), '', 'nicht neu angelegt');
  } finally { geloescht.weg(); }
  const zurueck = welt();
  try {
    const sha1 = zurueck.commit('neu.txt', 'neu\n');
    await uebernimm(zurueck.opts(), T);
    const sha2 = zurueck.commit('zwei.txt', '2\n');
    await uebernimm(zurueck.opts(), T);
    g(zurueck.bare, 'update-ref', 'refs/heads/agent/PROJ-1', sha1); // jemand setzt den Zweig auf einen älteren, einst veröffentlichten Stand
    zurueck.commit('drei.txt', '3\n');
    assert.match(halt(await uebernimm(zurueck.opts(), T)), new RegExp(`steht auf ${sha1}, nicht auf einem von dirigent veröffentlichten Stand`));
    assert.equal(zurueck.remote(), sha1);
    // Ersetzter PR: der bekannte PR ist nicht mehr der des Zweigs.
    g(zurueck.bare, 'update-ref', 'refs/heads/agent/PROJ-1', sha2);
    zurueck.prs = [{ number: 9, url: 'https://github.com/o/r/pull/9', state: 'OPEN', baseRefName: 'main', headRefOid: sha2 }];
    assert.match(halt(await uebernimm(zurueck.opts(), T)), /der bekannte PR https:\/\/github\.com\/o\/r\/pull\/7 ist nicht mehr der PR dieses Zweigs/);
    // Anderes Dienst-Repo als bei der letzten Übergabe.
    assert.match(halt(await uebernimm(zurueck.opts({ repo: '/anderes/repo' }), T)), /letzte Übergabe gehört zu einem anderen Repo/);
    assert.equal(zurueck.remote(), sha2);
  } finally { zurueck.weg(); }
  // Vorbereitet, aber nicht gepusht (Absturz vor dem Push): origin steht noch auf dem Stand davor → Push geht weiter.
  const vor = welt();
  try {
    const sha = vor.commit('neu.txt', 'neu\n');
    writeFileSync(join(vor.zustand, DATEI), JSON.stringify([{ repo: vor.dienst, zweig: 'agent/PROJ-1', basis: g(vor.dienst, 'rev-parse', 'origin/main'), sha, erwartet: '', stand: 'vorbereitet' }]));
    assert.deepEqual(await uebernimm(vor.opts(), T), { sha, pr: URL_PR });
    assert.equal(vor.remote(), sha);
  } finally { vor.weg(); }
});

// N-B: die beim Review festgelegte Basis gilt für Bundle und Stoppzonen, bei Wiederaufnahme die gespeicherte, auch wenn origin weiterzog.
test('Basis-Bindung: Basiswechsel zwischen Review und Import; Wiederaufnahme mit der gespeicherten Basis', async () => {
  const w = welt();
  try {
    const alt = g(w.dienst, 'rev-parse', 'origin/main');
    const sha = w.commit('neu.txt', 'neu\n');
    // origin/main zieht nach dem Review weiter, der Dienst holt.
    writeFileSync(join(w.quelle, 'b.txt'), 'b\n');
    g(w.quelle, 'add', '.');
    g(w.quelle, 'commit', '-qm', 'b');
    g(w.quelle, 'push', '-q', 'origin', 'HEAD:main');
    g(w.dienst, 'fetch', '-q', 'origin', 'main');
    const neu = g(w.dienst, 'rev-parse', 'origin/main');
    assert.notEqual(neu, alt);
    const gesehen: string[] = [];
    const bundles: string[] = [];
    const zonen = async (_p: string[], b: string) => { gesehen.push(b); return undefined; };
    const bundle = async (b: string) => { bundles.push(b); return w.bundleAus(`${b}..HEAD`); };
    w.ghFehler = 'Netz weg';
    await assert.rejects(uebernimm(w.opts({ basis: alt, zonen, bundle }), T), /Netz weg/);
    assert.equal(liesUebernahme(w.zustand)[0].basis, alt);
    w.ghFehler = '';
    // Ein neues Review gegen eine andere Basis passt nicht zur begonnenen Übergabe: Halt (dirigent.ts festeBasis nimmt darum die gespeicherte).
    assert.match(halt(await uebernimm(w.opts({ basis: neu, zonen, bundle }), T)), new RegExp(`festgelegt ist die Basis ${neu}, die begonnene Übergabe lief gegen ${alt}`));
    assert.deepEqual(await uebernimm(w.opts({ basis: alt, zonen, bundle }), T), { sha, pr: URL_PR });
    assert.deepEqual([...new Set(gesehen), gesehen.length, ...bundles], [alt, 4, alt, alt], 'Stoppzonen und Bundle immer gegen die festgelegte Basis');
    assert.equal(liesUebernahme(w.zustand)[0].basis, alt);
  } finally { w.weg(); }
});

// Merge-Erwartung: nur der zuletzt übernommene und veröffentlichte Kopf des Zweigs; ein späterer fremder Kopf hält den Merge an (dirigent.ts mergeSchritt).
test('kopfUebernommen: PR-Kopfwechsel nach dem Push → keine Merge-Erwartung erfüllt', async () => {
  const w = welt();
  try {
    const sha = w.commit('neu.txt', 'neu\n');
    assert.equal(kopfUebernommen(w.zustand, 'agent/PROJ-1', sha), false, 'ohne Übergabe nie');
    await uebernimm(w.opts(), T);
    assert.equal(kopfUebernommen(w.zustand, 'agent/PROJ-1', sha), true);
    assert.equal(kopfUebernommen(w.zustand, 'agent/PROJ-1', 'f'.repeat(40)), false, 'fremder Kopf nach dem Push');
    assert.equal(kopfUebernommen(w.zustand, 'agent/PROJ-1-2', sha), false, 'anderer Zweig');
    const sha2 = w.commit('zwei.txt', '2\n');
    await uebernimm(w.opts(), T);
    assert.equal(kopfUebernommen(w.zustand, 'agent/PROJ-1', sha), false, 'älterer übernommener Stand reicht nicht mehr');
    assert.equal(kopfUebernommen(w.zustand, 'agent/PROJ-1', sha2), true);
    assert.equal(TEXTE.en.uebergabeKopf('p', 'x'), 'PR p is at x, not at the state dirigent took over and reviewed. No merge.');
  } finally { w.weg(); }
});

// Übergang: ein offener PR aus der Zeit, als die Session selbst pushte (kein Eintrag in uebernahme.json): sein Kopf ist die Ausgangserwartung.
test('Migration: offener PR ohne Übergabe-Eintrag → dessen Kopf als Lease, Nacharbeit ohne neuen PR; abweichender Kopf → Halt', async () => {
  const w = welt();
  try {
    g(w.quelle, 'switch', '-q', '-c', 'agent/PROJ-1');
    writeFileSync(join(w.quelle, 'alt.txt'), 'alt\n');
    g(w.quelle, 'add', '.');
    g(w.quelle, 'commit', '-qm', 'alte Session');
    g(w.quelle, 'push', '-q', 'origin', 'HEAD:agent/PROJ-1');
    const x = g(w.quelle, 'rev-parse', 'HEAD');
    g(w.a, 'fetch', '-q', 'origin', 'agent/PROJ-1');
    g(w.a, 'reset', '-q', '--hard', 'FETCH_HEAD');
    const sha = w.commit('nacharbeit.txt', 'n\n');
    w.prs = [{ number: 7, url: URL_PR, state: 'OPEN', baseRefName: 'main', headRefOid: 'e'.repeat(40) }];
    assert.match(halt(await uebernimm(w.opts(), T)), new RegExp(`steht auf ${x}`), 'PR-Kopf passt nicht zum Zweig');
    w.prs[0].headRefOid = x;
    assert.deepEqual(await uebernimm(w.opts(), T), { sha, pr: URL_PR });
    assert.equal(w.remote(), sha);
    assert.ok(w.gitLog.filter((y) => y.includes('push')).at(-1)!.includes(`--force-with-lease=refs/heads/agent/PROJ-1:${x}`));
    assert.equal(w.ghLog.filter((y) => y[1] === 'create').length, 0);
    assert.equal(liesUebernahme(w.zustand)[0].erwartet, x);
  } finally { w.weg(); }
});

test('Spiegel: Schreib-ACL, Gruppen-Schreibrecht, Symlink oder unsicherer Vorfahre → kein git-Zugriff des Dienstes', async (t) => {
  const w = welt();
  try {
    const e = { repo: w.dienst, agent_bereich: w.d, als_benutzer: 'agent' } as Einstellungen;
    const s = join(w.d, 'spiegel.git');
    await aktualisiereSpiegel(e);
    chmodSync(s, 0o775);
    await assert.rejects(aktualisiereSpiegel(e), new RegExp(`Spiegel ${s} nicht vertrauenswürdig: ${s} \\(Modus 775\\)`));
    chmodSync(s, 0o755);
    chmodSync(join(s, 'config'), 0o666);
    await assert.rejects(aktualisiereSpiegel(e), /config \(Modus 666\)/);
    chmodSync(join(s, 'config'), 0o644);
    // Vorfahre für andere beschreibbar (ohne Sticky-Bit): auch ein noch fehlender Spiegel wird nicht angelegt.
    const offen = join(w.d, 'offen');
    mkdirSync(offen);
    chmodSync(offen, 0o777);
    await assert.rejects(aktualisiereSpiegel({ ...e, agent_bereich: offen }), new RegExp(`${offen} \\(Modus 777\\)`));
    assert.equal(existsSync(join(offen, 'spiegel.git')), false);
    // Symlink an der Stelle des Spiegels.
    const verlinkt = join(w.d, 'verlinkt');
    mkdirSync(verlinkt, { mode: 0o755 });
    chmodSync(verlinkt, 0o755); // umask-unabhängig
    symlinkSync(s, join(verlinkt, 'spiegel.git'));
    await assert.rejects(aktualisiereSpiegel({ ...e, agent_bereich: verlinkt }), /\(Symlink\)/);
    await aktualisiereSpiegel(e); // wieder in Ordnung
    // ACL: mit Schreibrecht für einen anderen Benutzer (die Maske erscheint als Gruppen-Schreibrecht) und auch ohne (jede ACL zählt).
    const ohne = brauche('setfacl oder ACL im Dateisystem fehlt', spawnSync('setfacl', ['-m', 'u:65000:rwx', s]).status === 0);
    if (ohne) { t.skip(ohne); return; }
    await assert.rejects(aktualisiereSpiegel(e), /nicht vertrauenswürdig: .*spiegel\.git \((ACL|Modus 775)\)/);
    assert.equal(spawnSync('setfacl', ['-b', '-m', 'u:65000:r-x,m::r-x', s]).status, 0);
    assert.equal(statSync(s).mode & 0o777, 0o755);
    await assert.rejects(aktualisiereSpiegel(e), /spiegel\.git \(ACL\)/);
  } finally { w.weg(); }
});

// Punkt 6: vom Dienst veröffentlichte agent/-Zweige stehen im Spiegel, A's Klon findet sie (Nacharbeit ohne lokalen Zweig); gemergte verschwinden.
test('Spiegel: veröffentlichter PR-Zweig für Nacharbeit aus dem Spiegel, Prune nach dem Aufräumen', async () => {
  const w = welt();
  try {
    const sha = w.commit('neu.txt', 'neu\n');
    await uebernimm(w.opts(), T);
    assert.equal(g(w.dienst, 'rev-parse', 'refs/remotes/origin/agent/PROJ-1'), sha, 'Push aktualisiert den Remote-Zweig im Dienst-Repo');
    const e = { repo: w.dienst, agent_bereich: w.d, als_benutzer: 'agent' } as Einstellungen;
    const s = join(w.d, 'spiegel.git');
    await aktualisiereSpiegel(e);
    assert.equal(g(s, 'rev-parse', 'refs/heads/agent/PROJ-1'), sha);
    const klon = join(w.d, 'klon');
    g(w.d, 'clone', '-q', '--no-checkout', `file://${s}`, klon);
    g(klon, 'worktree', 'add', '-q', '-b', 'agent/PROJ-1', join(w.d, 'wt'), 'origin/agent/PROJ-1');
    assert.equal(g(join(w.d, 'wt'), 'rev-parse', 'HEAD'), sha, 'Nacharbeit beginnt beim veröffentlichten Stand');
    g(w.dienst, 'update-ref', '-d', 'refs/remotes/origin/agent/PROJ-1');
    await aktualisiereSpiegel(e);
    assert.equal(spawnSync('git', ['-C', s, 'rev-parse', '-q', '--verify', 'refs/heads/agent/PROJ-1']).status, 1);
    assert.equal(g(s, 'rev-parse', 'main'), g(w.dienst, 'rev-parse', 'origin/main'));
  } finally { w.weg(); }
});

// Diff-Prüfung 2 (Codex): Zweige agent/<T>(-n) auf origin, die das Dienst-Repo nicht kennt (nicht vom Dienst gepusht oder seit dem letzten
// Holen entstanden), holt holePrZweige gezielt; danach stehen sie im Spiegel. Auf origin gelöschte verschwinden, fremde Tickets bleiben unberührt.
test('holePrZweige: unbekannter PR-Zweig und Folgezweig von origin → Dienst-Repo → Spiegel; gelöschte entfernt, andere Tickets unberührt', async () => {
  const w = welt();
  try {
    const push = (zweig: string, datei: string) => {
      g(w.quelle, 'switch', '-q', '-C', zweig, 'main');
      writeFileSync(join(w.quelle, datei), `${datei}\n`);
      g(w.quelle, 'add', '.');
      g(w.quelle, 'commit', '-qm', datei);
      g(w.quelle, 'push', '-q', '-f', 'origin', `HEAD:${zweig}`);
      return g(w.quelle, 'rev-parse', 'HEAD');
    };
    const eins = push('agent/PROJ-1', 'a.txt');
    const folge = push('agent/PROJ-1-2', 'b.txt');
    push('agent/PROJ-12', 'c.txt'); // anderes Ticket, gleicher Anfang
    const e = { repo: w.dienst, agent_bereich: w.d, als_benutzer: 'agent', tracker: { projekt: 'PROJ' } } as unknown as Einstellungen;
    const remote = (r: string) => spawnSync('git', ['-C', w.dienst, 'rev-parse', '-q', '--verify', r], { encoding: 'utf8' }).stdout.trim();
    assert.equal(remote('refs/remotes/origin/agent/PROJ-1'), '', 'vorher unbekannt');
    await holePrZweige(e, 'PROJ-1');
    assert.equal(remote('refs/remotes/origin/agent/PROJ-1'), eins);
    assert.equal(remote('refs/remotes/origin/agent/PROJ-1-2'), folge);
    assert.equal(remote('refs/remotes/origin/agent/PROJ-12'), '', 'anderes Ticket nicht geholt');
    await aktualisiereSpiegel(e);
    const s = join(w.d, 'spiegel.git');
    assert.equal(g(s, 'rev-parse', 'refs/heads/agent/PROJ-1'), eins);
    assert.equal(g(s, 'rev-parse', 'refs/heads/agent/PROJ-1-2'), folge);
    // Extern aktualisiert und gelöscht: neuer Stand geholt, gelöschter Zweig verschwindet aus Dienst-Repo und Spiegel.
    const neu = push('agent/PROJ-1-2', 'd.txt');
    g(w.bare, 'update-ref', '-d', 'refs/heads/agent/PROJ-1');
    await holePrZweige(e, 'PROJ-1');
    await aktualisiereSpiegel(e);
    assert.equal(remote('refs/remotes/origin/agent/PROJ-1'), '');
    assert.equal(g(s, 'rev-parse', 'refs/heads/agent/PROJ-1-2'), neu);
    assert.equal(spawnSync('git', ['-C', s, 'rev-parse', '-q', '--verify', 'refs/heads/agent/PROJ-1']).status, 1);
  } finally { w.weg(); }
});

// Diff-Prüfung 2: Wiederanlegen eines verlorenen Worktrees beginnt beim aktuell zugeordneten Zweig laut uebernahme.json (auch Folgezweig).
test('klonStart: zuletzt übernommener Zweig (Folgezweig), wenn veröffentlicht, sonst Basis; worktreeStart ohne als_benutzer wie bisher', async () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-wtstart-')));
  try {
    const r = join(d, 'repo');
    spawnSync('git', ['init', '-q', '-b', 'main', r]);
    spawnSync('git', ['-C', r, '-c', 'user.name=t', '-c', 'user.email=t@example.com', 'commit', '-q', '--allow-empty', '-m', 'init']);
    const e = { repo: r, worktrees: d, tracker: { projekt: 'PROJ' }, als_benutzer: 'agent', agent_bereich: join(d, 'b') } as unknown as Einstellungen;
    const z = join(d, '.dirigent', 'PROJ-1');
    mkdirSync(z, { recursive: true });
    const vorhanden = new Set<string>();
    const da = async (r: string) => vorhanden.has(r);
    const wt = '/x/wt';
    const veroeffentliche = (zweig: string) => spawnSync('git', ['-C', r, 'update-ref', `refs/remotes/origin/${zweig}`, 'HEAD']);
    // Ohne Eintrag und ohne Zweig: ab der Basis wie bisher.
    assert.deepEqual(await klonStart(e, 'PROJ-1'), ['agent/PROJ-1', 'main']);
    veroeffentliche('agent/PROJ-1');
    assert.deepEqual(await klonStart(e, 'PROJ-1'), ['agent/PROJ-1', 'agent/PROJ-1']);
    // Migration: offener PR auf einem Folgezweig aus der Zeit vor der Übergabe (kein Übernahme-Eintrag): höchster veröffentlichter Zweig
    // im Dienst-Repo, nicht agent/PROJ-1; ein fremdes Ticket (PROJ-12) zählt nicht.
    for (const z of ['agent/PROJ-1-2', 'agent/PROJ-1-10', 'agent/PROJ-12']) veroeffentliche(z);
    assert.deepEqual(await klonStart(e, 'PROJ-1'), ['agent/PROJ-1-10', 'agent/PROJ-1-10']);
    // Staging-Nacharbeit: zuletzt übernommen wurde agent/PROJ-1-2 (geht vor die höchste Nummer).
    const eintrag = { repo: '/r', basis: 'a'.repeat(40), erwartet: '', stand: 'fertig' };
    writeFileSync(join(z, DATEI), JSON.stringify([{ ...eintrag, zweig: 'agent/PROJ-1', sha: 'b'.repeat(40) }, { ...eintrag, zweig: 'agent/PROJ-1-2', sha: 'c'.repeat(40) },
      { ...eintrag, zweig: 'agent/PROJ-1-3', sha: 'd'.repeat(40), stand: 'vorbereitet' }]));
    assert.deepEqual(await klonStart(e, 'PROJ-1'), ['agent/PROJ-1-2', 'agent/PROJ-1-2']);
    // Auf origin gelöscht (holePrZweige entfernt ihn): neu ab der Basis.
    spawnSync('git', ['-C', r, 'update-ref', '-d', 'refs/remotes/origin/agent/PROJ-1-2']);
    assert.deepEqual(await klonStart(e, 'PROJ-1'), ['agent/PROJ-1', 'main']);
    // Ohne als_benutzer: nie aus dem Spiegel und nie aus uebernahme.json.
    const ohne = { ...e, als_benutzer: undefined } as Einstellungen;
    assert.deepEqual(await worktreeStart(ohne, 'PROJ-1', wt, da), ['-b', 'agent/PROJ-1', wt, 'origin/main']);
    vorhanden.add('refs/heads/agent/PROJ-1');
    assert.deepEqual(await worktreeStart(ohne, 'PROJ-1', wt, da), [wt, 'agent/PROJ-1']);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

test('Übergabe: Fork-PR mit gleichem Zweignamen (isCrossRepository) blockiert nicht und gilt nie als PR des Tickets', async () => {
  for (const state of ['OPEN', 'MERGED', 'CLOSED']) {
    const w = welt();
    try {
      w.prs = [{ number: 9, url: 'https://github.com/o/r/pull/9', state, baseRefName: 'main', headRefOid: 'f'.repeat(40), isCrossRepository: true }];
      const sha = w.commit('neu.txt', 'neu\n');
      assert.deepEqual(await uebernimm(w.opts(), T), { sha, pr: URL_PR }, state);
      assert.ok(w.ghLog.find((x) => x[1] === 'list')!.at(-1)!.split(',').includes('isCrossRepository'));
      assert.equal(liesUebernahme(w.zustand).at(-1)!.pr, URL_PR);
    } finally { w.weg(); }
  }
});
