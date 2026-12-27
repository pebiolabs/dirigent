// Lebenszyklus des eigenen Klons je Ticket (als_benutzer): Anlagezustand, richteEin, Übergabe, raeumeAb mit Rettung, Aufrufer im Dienst,
// Code-Review ohne git im Prüfer. Echtes git, echtes bwrap, echter Helfer, ohne zweiten Benutzer (test/als-ich.ts). Am Ende der Vergleich
// ohne als_benutzer: dieselben git-Befehle und bwrap-Argumente wie vor dem Umbau.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alsIch, basisWeiter, commit, git, HASH, welt } from '../test/als-ich.ts';
import { brauche } from '../test/brauche.ts';
import { WORKFLOW } from '../test/konfig.ts';
import { bereich, nodeVon, type AWeg } from './als-benutzer.ts';
import { AufbauFehler, auszugVon, codeReview, eigeneTickets, entschlacke, exportVon, klonStand, pfade, raeumeAb, richteEin } from './arbeitsplatz.ts';
import type { Einstellungen } from './config.ts';
import { dirigent, type Tracker } from './dirigent.ts';
import * as klon from './klon.ts';
import { huelle } from './lauf.ts';
import { befehl } from './prozess.ts';
import { prueferBwrapArgs } from './pruefer.ts';
import { TEXTE } from './texte.ts';
import { nimmEntgegen, uebernimm } from './uebernahme.ts';
import type { Kommentar, Ticket } from './youtrack.ts';
import { ZustandFehler } from './zustand.ts';

const bwrapDa = (() => { try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const mitBwrap = { skip: brauche('bwrap fehlt', bwrapDa) };
const T = 'PROJ-1';
const nie = () => false;

// Name eines Aufrufs als A: „git<op>“ (klon.ts), Helfer-Befehl, „aufbau“ oder „config“.
const opVon = (args: string[]) => /^--unit=dirigent-PROJ-\d+-([a-z]+)-/.exec(args.find((x) => x.startsWith('--unit=')) ?? '')?.[1]
  ?? (args.findIndex((x) => x.endsWith('agent-helfer.ts')) >= 0 ? args[args.findIndex((x) => x.endsWith('agent-helfer.ts')) + 1] : args.includes('config') ? 'config' : '?');
// Weg mit Mitschnitt; stoere: wirft vor oder (danach) nach dem Ausführen, wie ein Abbruch an dieser Stelle.
function mitschnitt(stoere: (op: string, n: number) => 'vor' | 'nach' | undefined = () => undefined) {
  const ops: string[] = [];
  const weg: AWeg = {
    lauf: async (a, max, frist, sammle) => {
      const op = opVon(a.args);
      const wann = stoere(op, ops.push(op) - 1);
      if (wann === 'vor') throw new Error(`gestört: ${op}`);
      const aus = await alsIch.lauf(a, max, frist, sammle);
      if (wann === 'nach') throw new Error(`gestört nach: ${op}`);
      return aus;
    },
    stoppe: alsIch.stoppe,
  };
  return { ops, weg };
}
const setzeKlon = (e: Einstellungen, wort?: string) => {
  const z = pfade(e, T).zustand;
  mkdirSync(z, { recursive: true });
  if (wort !== undefined) writeFileSync(join(z, 'klon'), wort);
};
const klonWort = (e: Einstellungen) => { const f = join(pfade(e, T).zustand, 'klon'); return existsSync(f) ? readFileSync(f, 'utf8') : undefined; };
const still = (t: TestContext) => {
  const zeilen: string[] = [];
  for (const m of ['log', 'error'] as const) t.mock.method(console, m, (...x: unknown[]) => { zeilen.push(x.join(' ')); });
  return zeilen;
};
const rettungen = (e: Einstellungen) => git(e.repo, 'for-each-ref', '--format=%(refname)', 'refs/dirigent/rettung').split('\n').filter(Boolean);

// Tabelle „Datei klon × Ordner“ (Nachtrag 2), je Zeile Stand und Handlung beim Einrichten.
for (const [name, wort, ordner, stand, neu] of [
  ['fehlt, kein Ordner', undefined, false, 'keiner', true],
  ['anlage, kein Ordner', 'anlage', false, 'anlage', true],
  ['anlage, Ordner da (abgebrochen)', 'anlage 2', true, 'anlage', true],
  ['fertig, Ordner da', 'fertig', true, 'fertig', false],
  ['fertig, kein Ordner (von außen entfernt)', 'fertig', false, 'keiner', true],
  ['fehlt, Ordner da', undefined, true, 'altbau', false],
] as const) {
  test(`Anlagezustand ${name}: ${stand}`, mitBwrap, async (t) => {
    const { e, basis } = await welt(t);
    const zeilen = still(t);
    const { worktree, zustand } = pfade(e, T);
    setzeKlon(e, wort);
    writeFileSync(join(zustand, 'laeufe'), 'start 1\nende ok 1 1\n'); // frühere Läufe spielen keine Rolle
    writeFileSync(join(zustand, 'aufgebaut'), 'x\nalt\n');
    if (ordner) { mkdirSync(worktree, { recursive: true }); git(worktree, 'init', '-q', '-b', `agent/${T}`); commit(worktree, 'liegt.txt'); }
    assert.equal(await klonStand(e, T, alsIch), stand);
    const m = mitschnitt();
    if (stand === 'altbau') {
      await assert.rejects(richteEin(e, T, false, m.weg), (err: Error) => err instanceof AufbauFehler && err.message === TEXTE.de.altbau);
      assert.deepEqual([klonWort(e), existsSync(join(worktree, 'liegt.txt'))], [undefined, true]);
      assert.ok(!m.ops.some((x) => ['loesche', 'mkdir', 'gitanlegen'].includes(x)), m.ops.join());
      return;
    }
    if (stand === 'fertig') git(worktree, 'remote', 'add', 'origin', `file://${bereich(e).spiegel}`);
    assert.deepEqual(await richteEin(e, T, false, m.weg), {});
    assert.equal(klonWort(e), 'fertig');
    assert.equal(m.ops.includes('gitanlegen'), neu);
    assert.equal(existsSync(join(worktree, 'liegt.txt')), stand === 'fertig');
    assert.equal(existsSync(join(zustand, 'aufgebaut')), !neu, 'neuer Ordner: nichts aufgebaut');
    if (neu) assert.deepEqual(await klon.stand(e, T, alsIch), { zweig: `agent/${T}`, head: basis, imMerge: false, status: [] });
    else assert.equal(git(worktree, 'rev-parse', 'refs/remotes/origin/main').trim(), basis, 'bestehender Klon: Basis nachgeholt');
    assert.equal(zeilen.some((z) => z.includes('von außen entfernt')), wort === 'fertig' && !ordner);
    // Ein zweiter Aufruf legt nichts neu an.
    const m2 = mitschnitt();
    await richteEin(e, T, false, m2.weg);
    assert.ok(!m2.ops.includes('gitanlegen') && !m2.ops.includes('loesche'), m2.ops.join());
  });
}

test('Anlagezustand: leerer oder unbekannter Inhalt ist ein Fehler, nichts wird angefasst; Eintrag, der kein Ordner ist → altbau', mitBwrap, async (t) => {
  const { e } = await welt(t);
  const { worktree } = pfade(e, T);
  for (const kaputt of ['', 'fertig\n', 'anlage 4', 'anlage 1', 'Fertig', 'x'.repeat(100)]) {
    setzeKlon(e, kaputt);
    for (const f of [() => klonStand(e, T, alsIch), () => richteEin(e, T, false, alsIch)]) await assert.rejects(f, (err: Error) => err instanceof ZustandFehler && /klon: unbekannter Inhalt/.test(err.message), kaputt);
    assert.equal(klonWort(e), kaputt);
  }
  setzeKlon(e, 'fertig');
  mkdirSync(dirname(worktree), { recursive: true });
  symlinkSync('/etc', worktree);
  assert.equal(await klonStand(e, T, alsIch), 'altbau');
});

test('Anlage scheitert: Zähler, dritter Versuch in Folge ist endgültig, danach beginnt sie von vorn; Fehler vor der Anlage zählen nicht', mitBwrap, async (t) => {
  const { e } = await welt(t);
  const kaputt = mitschnitt((op) => (op === 'gitanlegen' ? 'vor' : undefined)).weg;
  for (const wort of ['anlage', 'anlage 2', 'anlage 3']) {
    await assert.rejects(richteEin(e, T, false, kaputt), (err: Error) => /gestört: gitanlegen/.test(err.message) && (err instanceof AufbauFehler) === (wort === 'anlage 3'), wort);
    assert.equal(klonWort(e), wort);
    await assert.rejects(richteEin({ ...e, repo: join(e.repo, 'fehlt') }, T, false, kaputt));
    assert.equal(klonWort(e), wort, 'Fetch-Fehler zählt nicht');
  }
  await assert.rejects(richteEin(e, T, false, kaputt), (err: Error) => !(err instanceof AufbauFehler));
  assert.equal(klonWort(e), 'anlage');
  await richteEin(e, T, false, alsIch);
  assert.equal(klonWort(e), 'fertig');
});

// Übergabe wie dirigent.ts uebergabe, ohne GitHub.
const uebergib = async (e: Einstellungen, basis: string) => {
  const { zweig, head, status } = await klon.stand(e, T, alsIch);
  const o = {
    ticket: T, basisZweig: 'main', zustand: pfade(e, T).zustand, repo: e.repo, basis, a: { zweig, head, offen: status },
    git: (args: string[], env?: Record<string, string>) => befehl('git', args, e.repo, 60_000, undefined, env), bundle: (b: string) => klon.bundle(e, T, b, 'HEAD', alsIch),
    zonen: async () => undefined, titel: 't', text: 't',
  };
  const g = await nimmEntgegen(o, TEXTE.de);
  return 'halt' in g ? g : uebernimm(o, g, TEXTE.de);
};

test('Lebenszyklus: anlegen → bauen → übernehmen → Nacharbeit vom veröffentlichten Zweig → abräumen mit Rettung', mitBwrap, async (t) => {
  const { e, agent, basis } = await welt(t);
  const zeilen = still(t);
  const { worktree, ablage, zustand } = pfade(e, T);
  await richteEin(e, T, true, alsIch);
  assert.equal(readFileSync(join(ablage, 'aufbau'), 'utf8'), 'aufbau\n');
  assert.deepEqual(readdirSync(agent).sort(), ['.gitconfig', 'worktrees'], 'kein gemeinsamer Klon');
  assert.ok(readFileSync(join(agent, '.gitconfig'), 'utf8').includes(`directory = ${bereich(e).spiegel}`));
  // Vor dem nächsten Bau zieht der Klon auf die neue Basis vor.
  const basis2 = basisWeiter(e, 'zwei');
  await richteEin(e, T, true, alsIch);
  assert.equal((await klon.stand(e, T, alsIch)).head, basis2);

  const eins = commit(worktree, 'eins.txt');
  assert.deepEqual(await uebergib(e, basis2), { sha: eins });
  assert.equal(git(join(dirname(e.repo), 'origin.git'), 'rev-parse', `agent/${T}`).trim(), eins);
  // Ordner verloren: weiter beim veröffentlichten Zweig aus dem Spiegel.
  rmSync(worktree, { recursive: true });
  await richteEin(e, T, false, alsIch);
  assert.deepEqual(await klon.stand(e, T, alsIch), { zweig: `agent/${T}`, head: eins, imMerge: false, status: [] });

  // Nacharbeit: noch ein übernommener Stand, dann ein Folgezweig mit Commit und offener Änderung, beides nie übernommen.
  const zwei = commit(worktree, 'zwei.txt');
  assert.deepEqual(await uebergib(e, basis2), { sha: zwei });
  git(worktree, 'switch', '-q', '-c', `agent/${T}-2`, 'origin/main');
  commit(worktree, 'folge.txt');
  writeFileSync(join(worktree, 'offen.txt'), 'offen\n');
  writeFileSync(join(worktree, 'x.log'), 'ignoriert\n');
  mkdirSync(exportVon(e, T), { recursive: true });
  basisWeiter(e, 'drei'); // origin/main im Dienst-Repo ist dem Klon voraus
  assert.deepEqual(await eigeneTickets(e, alsIch), [T]);
  await raeumeAb(e, T, nie, alsIch);

  const [ref, sonst] = rettungen(e);
  assert.equal(sonst, undefined, 'der übernommene Zweig braucht keine Rettung');
  const sha = git(e.repo, 'rev-parse', ref).trim();
  assert.equal(ref, `refs/dirigent/rettung/${T}-2-${sha}`);
  assert.equal(git(e.repo, 'show', `${sha}:offen.txt`), 'offen\n');
  assert.deepEqual(git(e.repo, 'log', '--format=%s', `${basis2}..${sha}`).trim().split('\n'), [`Rettung vor dem Aufräumen [${T}]`, 'folge.txt']);
  for (const p of [worktree, ablage, zustand, exportVon(e, T)]) assert.equal(existsSync(p), false, p);
  assert.throws(() => git(e.repo, 'rev-parse', '-q', '--verify', `refs/dirigent/eingang/${T}`));
  assert.equal(git(e.repo, 'tag').trim(), '');
  assert.deepEqual(await eigeneTickets(e, alsIch), []);
  assert.ok(!zeilen.some((z) => z.includes('abgebrochen')), zeilen.join('\n'));
  assert.notEqual(basis, basis2);
});

test('Rettung scheitert → Ordner bleibt, Meldung; die Wiederholung schreibt denselben Ref; ohne Voraussetzungen hilft das vollständige Bundle', mitBwrap, async (t) => {
  const { e } = await welt(t);
  const zeilen = still(t);
  const { worktree, zustand } = pfade(e, T);
  await richteEin(e, T, false, alsIch);
  const sha = commit(worktree, 'arbeit.txt');
  const m = mitschnitt((op) => (op === 'gitbundle' ? 'vor' : undefined));
  await raeumeAb(e, T, nie, m.weg);
  assert.equal(m.ops.filter((x) => x === 'gitbundle').length, 2, 'einmal mit Basis, einmal vollständig');
  assert.deepEqual([existsSync(join(worktree, 'arbeit.txt')), klonWort(e), rettungen(e)], [true, 'fertig', []]);
  assert.ok(zeilen.some((z) => /Aufräumen abgebrochen: .*gestört: gitbundle/.test(z)), zeilen.join('\n'));
  // Rettung gelungen, dann Abbruch beim Löschen: nur noch löschen, der Ref bleibt.
  const m2 = mitschnitt((op) => (op === 'loesche' ? 'vor' : undefined));
  await raeumeAb(e, T, nie, m2.weg);
  assert.deepEqual([existsSync(worktree), klonWort(e), rettungen(e)], [true, 'anlage', [`refs/dirigent/rettung/${T}-${sha}`]]);
  // Derselbe Stand noch einmal gerettet: derselbe Ref.
  writeFileSync(join(zustand, 'klon'), 'fertig');
  // Der Klon kennt die neuere Basis des Dienstes nicht (hole gestört): Bundle ab Basis scheitert, das vollständige trägt.
  basisWeiter(e, 'neuer');
  const m3 = mitschnitt((op) => (op === 'githole' ? 'vor' : undefined));
  await raeumeAb(e, T, nie, m3.weg);
  assert.equal(m3.ops.filter((x) => x === 'gitbundle').length, 2);
  assert.deepEqual(rettungen(e), [`refs/dirigent/rettung/${T}-${sha}`]);
  assert.equal(git(e.repo, 'show', `${sha}:arbeit.txt`), 'arbeit.txt\n');
  assert.equal(existsSync(worktree) || existsSync(zustand), false);
});

test('raeumeAb: fremder Zweig oder ungelöste Konflikte → nichts gelöscht; laufende Session → nichts', mitBwrap, async (t) => {
  const { e } = await welt(t);
  const zeilen = still(t);
  const { worktree } = pfade(e, T);
  await richteEin(e, T, false, alsIch);
  await raeumeAb(e, T, () => true, alsIch);
  git(worktree, 'switch', '-q', '-c', 'seite');
  commit(worktree, 'datei.txt', 'seite\n');
  await raeumeAb(e, T, nie, alsIch);
  git(worktree, 'switch', '-q', `agent/${T}`);
  commit(worktree, 'datei.txt', 'agent\n');
  assert.throws(() => git(worktree, 'merge', '-q', 'seite'));
  await raeumeAb(e, T, nie, alsIch);
  assert.deepEqual([existsSync(worktree), klonWort(e), rettungen(e)], [true, 'fertig', []]);
  for (const grund of ['Session läuft noch', 'kein Agent-Zweig für dieses Ticket: seite', 'ungelöste Konflikte']) assert.ok(zeilen.some((z) => z.includes(`abgebrochen: ${grund}`)), grund);
});

// raeumeAb je Stand. „keiner“ ohne Anlagezustand wie bisher (nur Test-DB, Zustand bleibt).
for (const [name, wort, ordner, weg] of [
  ['anlage mit Ordner: nur löschen, keine Rettung', 'anlage', true, true], ['anlage ohne Ordner', 'anlage 3', false, true],
  ['fertig ohne Ordner (Abbruch nach dem Löschen)', 'fertig', false, true], ['altbau: nichts löschen', undefined, true, false], ['keiner', undefined, false, false],
] as const) {
  test(`raeumeAb ${name}`, mitBwrap, async (t) => {
    const { e } = await welt(t);
    const zeilen = still(t);
    const { worktree, ablage, zustand } = pfade(e, T);
    setzeKlon(e, wort);
    for (const d of [ablage, exportVon(e, T), join(auszugVon(e, T), 'rest'), ...(ordner ? [join(worktree, 'halb')] : [])]) mkdirSync(d, { recursive: true });
    assert.deepEqual(await eigeneTickets(e, alsIch), wort || ordner ? [T] : []);
    const m = mitschnitt();
    await raeumeAb(e, T, nie, m.weg);
    assert.deepEqual([ablage, zustand, exportVon(e, T)].map((p) => existsSync(p)), [!weg, !weg, !weg]);
    assert.equal(existsSync(worktree), ordner && !weg);
    assert.equal(existsSync(auszugVon(e, T)), false, 'Rest eines abgebrochenen Reviews immer weg');
    assert.ok(!m.ops.some((x) => x.startsWith('git')), m.ops.join());
    assert.equal(zeilen.some((z) => z.includes(TEXTE.de.altbau)), ordner && !weg);
  });
}

// Abbruch an jeder einzelnen Stelle, an der etwas als A läuft (AWeg), davor und danach; der nächste Versuch läuft durch und nichts geht
// verloren. Nicht abgedeckt: ein Prozessende zwischen zwei Schritten des Dienstes selbst (Zustände davon: „raeumeAb …“ oben).
test('Abbruch an jedem Aufruf als A während der Anlage: der nächste Versuch legt an', mitBwrap, async (t) => {
  const { e, basis } = await welt(t);
  still(t);
  const { worktree, ablage, zustand } = pfade(e, T);
  let stellen = 0;
  for (const wann of ['vor', 'nach'] as const) {
    for (let k = 0; ; k++) {
      for (const p of [worktree, ablage, zustand]) rmSync(p, { recursive: true, force: true });
      const m = mitschnitt((_, n) => (n === k ? wann : undefined));
      const fehler = await richteEin(e, T, false, m.weg).then(() => undefined, (err: Error) => err);
      if (m.ops.length <= k) { assert.equal(fehler, undefined); break; }
      stellen++;
      await richteEin(e, T, false, alsIch);
      assert.deepEqual([klonWort(e), existsSync(ablage)], ['fertig', true], `${wann} ${m.ops[k]}`);
      assert.deepEqual(await klon.stand(e, T, alsIch), { zweig: `agent/${T}`, head: basis, imMerge: false, status: [] }, `${wann} ${m.ops[k]}`);
    }
  }
  assert.ok(stellen >= 10, String(stellen));
});

test('Abbruch an jedem Aufruf als A während Rettung und Löschen: nichts verloren, der nächste Versuch räumt fertig ab', mitBwrap, async (t) => {
  const { e } = await welt(t);
  still(t);
  const { worktree, ablage, zustand } = pfade(e, T);
  let stellen = 0;
  for (const wann of ['vor', 'nach'] as const) {
    for (let k = 0; ; k++) {
      for (const r of rettungen(e)) git(e.repo, 'update-ref', '-d', r);
      await richteEin(e, T, false, alsIch);
      const sha = commit(worktree, 'arbeit.txt');
      writeFileSync(join(worktree, 'offen.txt'), 'offen\n');
      const m = mitschnitt((_, n) => (n === k ? wann : undefined));
      await raeumeAb(e, T, nie, m.weg);
      const gerettet = () => rettungen(e).some((r) => git(e.repo, 'show', `${r}:offen.txt`) === 'offen\n' && git(e.repo, 'rev-parse', `${r}~1`).trim() === sha);
      const name = `${wann} ${m.ops[k]}`;
      assert.ok(gerettet() || (klonWort(e) === 'fertig' && existsSync(join(worktree, 'offen.txt'))), `${name}: Arbeit weder im Klon noch gerettet`);
      if (existsSync(zustand)) assert.deepEqual(await eigeneTickets(e, alsIch), [T], `${name}: für die Wiederholung gelistet`);
      await raeumeAb(e, T, nie, alsIch);
      assert.ok(gerettet(), name);
      assert.equal(rettungen(e).length, 1, name);
      for (const p of [worktree, ablage, zustand, exportVon(e, T)]) assert.equal(existsSync(p), false, `${name}: ${p}`);
      if (m.ops.length <= k) break;
      stellen++;
    }
  }
  assert.ok(stellen >= 14, String(stellen));
});

// Aufrufer im Dienst (zweite Tabelle in Nachtrag 2).
// als_benutzer = nobody: der eigene Name ist in WORKFLOW.md nicht erlaubt; ausgeführt wird auch hier alles als der eigene Benutzer (alsIch).
async function dienst(t: TestContext, start: Record<string, string>, stoere?: Parameters<typeof mitschnitt>[0], o: { workflow?: (s: string) => string; gh?: (a: string[]) => string | undefined } = {}) {
  const { w, e } = await welt(t);
  const zeilen = still(t);
  const workflow = join(w, 'WORKFLOW.md');
  writeFileSync(workflow, (o.workflow ?? ((s: string) => s))(WORKFLOW).replace(/^(?:freigebbare_workflows|testdb|testdb_ab|stoppzonen_datei) = .*\n/gm, '').replace(/^min_ram(_bau)?_gb = .*$/gm, (z) => `${z.split(' = ')[0]} = 1`)
    .replace(/^min_frei_gb = .*$/m, 'min_frei_gb = 0.01').replace(/^repo = .*$/m, `repo = "${e.repo}"`).replace(/^worktrees = .*$/m, `worktrees = "${e.worktrees}"`)
    .replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "nobody"\nagent_bereich = "${e.agent_bereich}"`));
  const tickets: Record<string, { status: string; kommentare: Kommentar[] }> = Object.fromEntries(Object.entries(start).map(([id, status]) => [id, { status, kommentare: [] }]));
  const log: string[] = [];
  const als = (id: string): Ticket => ({ id, titel: id, beschreibung: 'B', reporter: 'freigeber', status: tickets[id].status, hatTag: true, auto: true, erstellt: 0, vorgaenger: [] });
  const mit = (...s: string[]) => Object.keys(tickets).filter((id) => s.includes(tickets[id].status)).map(als);
  const yt: Tracker = {
    kandidaten: async () => mit('Ready', 'In Progress'), wartende: async () => mit('Blocked', 'In Review'), staende: async (ids) => ids.filter((id) => tickets[id]).map(als),
    setzeStatus: async (id, s) => { tickets[id].status = s; log.push(`${id} ${s}`); },
    kommentiere: async (id, text) => { tickets[id].kommentare.push({ text, erstellt: 1, autor: 'dirigent' }); }, kommentare: async (id) => [...tickets[id].kommentare],
  };
  const gh: string[] = [];
  // Nach der Anlage gehört das Ticket jemand anderem: der Dienst startet dann keine Session (die liefe über das echte sudo).
  const m = mitschnitt((op, n) => { if (op === 'gitanlegen') for (const x of Object.values(tickets)) if (x.status === 'In Progress') x.status = 'Backlog'; return stoere?.(op, n); });
  const d = dirigent({ yt, workflow, claude: ['/bin/false'], gh: (a) => { gh.push(a.join(' ')); return o.gh?.(a) ?? (a[1] === 'list' ? '[]' : '{"state":"MERGED"}'); }, ghPauseMs: 0, scopes: () => [], ramGb: () => 99, wegA: m.weg });
  const lege = (id: string, wort: string | undefined, ordner: boolean) => {
    const p = pfade(e, id);
    mkdirSync(p.zustand, { recursive: true });
    if (wort) writeFileSync(join(p.zustand, 'klon'), wort);
    if (ordner) mkdirSync(p.worktree, { recursive: true });
  };
  return { e, d, tickets, log, gh, ops: m.ops, zeilen, lege, texte: (id: string) => tickets[id].kommentare.map((k) => k.text) };
}

test('Dienst, „In Progress“: keiner → nichts; anlage → Wiederaufnahme; altbau → genau ein Halt; kaputte Datei → Halt', mitBwrap, async (t) => {
  await t.test('keiner', async (t) => {
    const x = await dienst(t, { [T]: 'In Progress' });
    x.lege(T, 'fertig', false);
    await x.d.tick();
    assert.deepEqual([x.log, x.texte(T), x.ops.includes('gitanlegen')], [[], [], false], x.zeilen.join('\n'));
  });
  await t.test('anlage', async (t) => {
    const x = await dienst(t, { [T]: 'In Progress' });
    x.lege(T, 'anlage', true);
    await x.d.tick();
    assert.deepEqual([x.log, x.texte(T), await klonStand(x.e, T, alsIch)], [[], [], 'fertig'], x.zeilen.join('\n'));
  });
  await t.test('altbau', async (t) => {
    const x = await dienst(t, { [T]: 'In Progress', 'PROJ-2': 'Ready' });
    x.lege(T, undefined, true);
    x.lege('PROJ-2', undefined, true);
    await x.d.tick();
    await x.d.tick();
    assert.deepEqual(x.log.sort(), [`${T} Blocked`, 'PROJ-2 Blocked']);
    for (const id of [T, 'PROJ-2']) {
      assert.equal(x.texte(id).length, 1);
      assert.ok(x.texte(id)[0].includes(TEXTE.de.altbau), x.texte(id)[0]);
      assert.ok(existsSync(pfade(x.e, id).worktree));
    }
    assert.ok(!x.ops.some((o) => ['loesche', 'mkdir'].includes(o)), x.ops.join());
  });
  await t.test('kaputt', async (t) => {
    const x = await dienst(t, { [T]: 'In Progress' });
    x.lege(T, 'halb', true);
    await x.d.tick();
    assert.deepEqual(x.log, [`${T} Blocked`]);
    assert.match(x.texte(T)[0], /Ticket-Datensatz nicht verwendbar: .*klon: unbekannter Inhalt "halb"/);
  });
});

test('Dienst, „Ready“: drei gescheiterte Anlagen in Folge → Halt mit dem Fehlertext, vorher kein Kommentar', mitBwrap, async (t) => {
  const x = await dienst(t, { [T]: 'Ready' }, (op) => (op === 'gitanlegen' ? 'vor' : undefined));
  for (const n of [1, 2]) { await x.d.tick(); assert.deepEqual([x.log, x.texte(T)], [[], []], `Versuch ${n}: ${x.zeilen.join('\n')}`); }
  await x.d.tick();
  assert.deepEqual(x.log, [`${T} Blocked`]);
  assert.match(x.texte(T)[0], /Vorbereitung gescheitert, keine Session gestartet: .*gestört: gitanlegen/);
});

test('Dienst, „Ready“ nach einem Merge-Halt: Merge nachholen nur mit fertigem Klon', mitBwrap, async (t) => {
  for (const [wort, ordner, ruft] of [['fertig', true, true], ['fertig', false, false], ['anlage', true, false]] as const) {
    const x = await dienst(t, { [T]: 'Ready' }, (op) => (op === 'gitanlegen' ? 'vor' : undefined));
    x.lege(T, wort, ordner);
    x.tickets[T].kommentare.push({ text: `[dirigent] Angehalten: ${TEXTE.de.autoMergeNicht}: x`, erstellt: 1, autor: 'dirigent' });
    await x.d.tick();
    assert.equal(x.gh.some((z) => z.startsWith('pr list')), ruft, `${wort} ${ordner}: ${x.gh.join('; ')} ${x.zeilen.join('\n')}`);
  }
});

test('Dienst, Bausperre (max_bau 2): Dateien und Review-Tickets nur aus fertigen Klonen', mitBwrap, async (t) => {
  for (const [wort, ordner, liest] of [['fertig', true, true], ['anlage', true, false], ['fertig', false, false]] as const) {
    const x = await dienst(t, { [T]: 'Ready', 'PROJ-2': 'In Review' }, (op) => (op === 'gitanlegen' || op === 'githole' || op === 'gitgeaendert' ? 'vor' : undefined));
    x.lege(T, wort, ordner);
    x.lege('PROJ-2', wort, ordner);
    writeFileSync(join(pfade(x.e, T).zustand, 'zustand.json'), JSON.stringify({ version: 1, phase: 'bau', freigaben: [], laeufe: 0, verlauf: [], plan: { n: 1, hash: 'h', dateien: ['a.txt'], zweit: '2-zweitmeinung.md' } }));
    await x.d.tick();
    assert.equal(x.ops.includes('gitgeaendert'), liest, `dateienVon ${wort} ${ordner}: ${x.ops.join()} ${x.zeilen.join('\n')}`);
    if (!liest) assert.equal(x.gh.some((z) => z.startsWith('pr list')), false, `Review-Ticket übersprungen: ${x.gh.join('; ')}`);
    // Review-Ticket allein (eigene Dateien nur aus dem Plan): sein PR zählt nur mit fertigem Klon.
    rmSync(pfade(x.e, T).worktree, { recursive: true, force: true });
    writeFileSync(join(pfade(x.e, T).zustand, 'klon'), 'fertig');
    x.tickets['PROJ-2'].status = 'In Review'; // die Wache des ersten Takts hielt es ohne PR an
    x.gh.length = 0;
    await x.d.tick();
    assert.equal(x.gh.some((z) => z.startsWith('pr list')), liest, `Review-Ticket ${wort} ${ordner}: ${x.gh.join("; ")}`);
  }
});

test('Dienst, Wache „In Review“: fertig → PR gesucht; anlage und keiner übersprungen; altbau einmal protokolliert, kein Statuswechsel', mitBwrap, async (t) => {
  const x = await dienst(t, { [T]: 'In Review', 'PROJ-2': 'In Review', 'PROJ-3': 'In Review' });
  x.lege(T, undefined, true);
  x.lege('PROJ-2', 'anlage', true);
  x.lege('PROJ-3', 'fertig', false);
  for (let i = 0; i < 9; i++) await x.d.tick(); // Wache in Takt 0, 4 und 8
  assert.deepEqual([x.log, x.gh, x.texte(T)], [[], [], []]);
  assert.deepEqual(x.zeilen.filter((z) => z.includes(TEXTE.de.altbau)), [`[${T}] ${TEXTE.de.altbau}`]);
  const y = await dienst(t, { [T]: 'In Review' });
  y.lege(T, 'fertig', true);
  await y.d.tick();
  assert.ok(y.gh.some((z) => z.startsWith('pr list')), y.zeilen.join('\n'));
});

// Code-Review als A: Diff und Auszug macht der Dienst in seinem Repo; der Prüfer-Prozess (ohne unsere Hülle) ruft selbst kein git auf.
// Ein git-Ersatz steht im PATH von A vorn und schreibt mit; in der Hülle kann er das Protokoll nicht beschreiben, außerhalb schon.
test('Code-Review: Prüfer bekommt die Daten als Datei und ruft kein git auf; ohne die Datei Exit 1', mitBwrap, async (t) => {
  const { w, e } = await welt(t);
  const { worktree } = pfade(e, T);
  await richteEin(e, T, false, alsIch);
  const basis = git(e.repo, 'rev-parse', 'HEAD').trim();
  symlinkSync('/etc/hostname', join(worktree, 'link'));
  const head = commit(worktree, 'neu.txt', 'inhalt\n');
  git(e.repo, 'fetch', '-q', worktree, 'HEAD');
  const stand = { sha: head, basis, pfade: ['link', 'neu.txt'] };
  const auszug = auszugVon(e, T);
  // pruefer.ts startet nur über seinen echten Pfad: Kopie statt Link.
  const code = join(bereich(e).code, HASH);
  rmSync(join(code, 'src'));
  const wurzel = fileURLToPath(new URL('..', import.meta.url));
  cpSync(join(wurzel, 'src'), join(code, 'src'), { recursive: true });
  symlinkSync(join(wurzel, 'node_modules'), join(code, 'node_modules'));
  const log = join(w, 'git.log');
  writeFileSync(join(dirname(nodeVon(e)), 'git'), `#!/bin/sh\necho "$*" 2>/dev/null >> '${log}'\nexec /usr/bin/git "$@"\n`, { mode: 0o755 });
  const ersatz = join(w, 'codex.mjs');
  writeFileSync(ersatz, [
    "import { readdirSync, readFileSync, writeFileSync } from 'node:fs';", 'const a = process.argv.slice(2);', "const p = readFileSync(0, 'utf8');",
    "writeFileSync(a[a.indexOf('-o') + 1], JSON.stringify({ urteil: 'freigabe', pflicht_aenderungen: [], findings: [`diff=${p.includes('+inhalt')}`, `datei=${p.includes('neu.txt')}`, `link=${p.includes(': Symlink → ')}`, process.cwd(), readdirSync('.').sort().join(), `git=${a.includes('--skip-git-repo-check')}`], nicht_geprueft: [] }));",
    "console.log(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', exit_code: 0 } }));",
  ].join('\n'));
  const alt = { c: process.env.DIRIGENT_CODEX, s: process.env.DIRIGENT_OHNE_SYSTEMD };
  process.env.DIRIGENT_CODEX = `${nodeVon(e)} ${ersatz}`;
  process.env.DIRIGENT_OHNE_SYSTEMD = '1';
  try {
    const bew = await codeReview(e, T, { anbieter: 'codex' }, stand, alsIch);
    assert.ok(bew.ok, JSON.stringify(bew));
    assert.deepEqual([bew.urteil, bew.headSha, bew.basisSha, bew.findings], ['freigabe', head, basis, ['diff=true', 'datei=true', 'link=true', auszug, '.gitignore,alt name.txt,basis.txt,datei.txt,neu.txt', 'git=true']]);
    assert.equal(existsSync(auszug), false, 'Auszug nach dem Review weg');
  } finally {
    for (const [k, v] of [['DIRIGENT_CODEX', alt.c], ['DIRIGENT_OHNE_SYSTEMD', alt.s]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  assert.equal(existsSync(log), false, existsSync(log) ? readFileSync(log, 'utf8') : '');
  const env = { PATH: `${dirname(nodeVon(e))}:/usr/bin:/bin`, HOME: w, DIRIGENT_CODE_PRUEFER: '{"anbieter":"codex"}' };
  const ohne = spawnSync(process.execPath, [join(code, 'src/pruefer.ts'), 'review', '--json'], { cwd: worktree, encoding: 'utf8', env });
  assert.deepEqual([ohne.status, ohne.stderr.trim(), existsSync(log)], [1, 'DIRIGENT_REVIEW_DATEN fehlt', false]);
  // Gegenprobe: das Protokoll greift.
  spawnSync('git', ['rev-parse', 'HEAD'], { cwd: worktree, env });
  assert.match(readFileSync(log, 'utf8'), /rev-parse HEAD/);
});

test('Prüfer-Hülle: im eigenen Klon folgt sie keinem .git-Verweis der Session, sonst wie bisher', (t) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-pruefer-git-')));
  t.after(() => { delete process.env.DIRIGENT_EIGENER_KLON; rmSync(d, { recursive: true }); });
  for (const p of ['wt', 'geheim', 'haupt']) mkdirSync(join(d, p));
  writeFileSync(join(d, 'wt/.git'), `gitdir: ${join(d, 'geheim')}\n`);
  writeFileSync(join(d, 'geheim/commondir'), '../haupt\n');
  const args = () => prueferBwrapArgs({ home: join(d, 'home'), uid: undefined, cwd: join(d, 'wt'), anbieter: 'codex', heim: join(d, 'heim') });
  assert.ok(args().includes(join(d, 'geheim')) && args().includes(join(d, 'haupt')));
  process.env.DIRIGENT_EIGENER_KLON = '1';
  assert.ok(!args().includes(join(d, 'geheim')) && !args().includes(join(d, 'haupt')) && args().includes(join(d, 'wt')));
});

test('huelle mit als_benutzer: kein gemeinsames Git-Verzeichnis, .git liegt im beschreibbaren Ticket-Ordner', async (t) => {
  const { e, agent } = await welt(t);
  const [, a] = huelle(e, T, 'sh', ['-c', 'true'], HASH);
  assert.deepEqual(a.filter((x) => /\.git(\/|$)/.test(x) || x === join(agent, 'repo')), []);
  const { worktree, ablage } = pfade(e, T);
  const i = a.indexOf('--');
  assert.deepEqual(a.slice(i - 9, i), ['--bind-try', worktree, worktree, '--bind-try', ablage, ablage, '--ro-bind-try', exportVon(e, T), exportVon(e, T)]);
});

// Betrieb ohne als_benutzer: Befehle und Argumente wie vor dem Umbau (die Listen unten stammen aus dem Stand davor).
test('ohne als_benutzer: git-Befehle von richteEin, entschlacke, raeumeAb und bwrap-Argumente unverändert', async (t) => {
  const w = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-ohne-a-')));
  const pfad = process.env.PATH;
  t.after(() => { process.env.PATH = pfad; rmSync(w, { recursive: true, force: true }); });
  still(t);
  const e = { repo: join(w, 'repo'), worktrees: join(w, 'wt'), aufbau: 'true', isolation: 'streng', zeitzone: 'Europe/Berlin', tracker: { projekt: 'PROJ' }, modell: 'opus', modell_bau: 'opus', zweitmeinung: { pruefer: [] } } as unknown as Einstellungen;
  mkdirSync(e.repo);
  git(e.repo, 'init', '-q', '-b', 'main');
  for (const [k, v] of [['user.name', 't'], ['user.email', 't@example.invalid']]) git(e.repo, 'config', k, v);
  git(e.repo, 'remote', 'add', 'origin', e.repo);
  commit(e.repo, 'a.txt');
  mkdirSync(join(w, 'bin'));
  const echt = execFileSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).trim();
  writeFileSync(join(w, 'bin/git'), `#!/bin/sh\nprintf '%s|%s\\n' "$PWD" "$*" >> '${w}/log'\nexec '${echt}' "$@"\n`, { mode: 0o755 });
  process.env.PATH = `${join(w, 'bin')}:${pfad}`;
  const { worktree, ablage, zustand } = pfade(e, T);
  // Aufbau ohne Hülle: hier zählt nur, was git bekommt (die Hülle steht darunter).
  const frei = { ...e, isolation: 'docker-sperre' } as Einstellungen;
  await richteEin(frei, T, true);
  const [, a] = huelle(e, T, 'claude', ['-p']);
  await entschlacke(frei, T);
  writeFileSync(join(worktree, 'offen.txt'), 'x');
  await raeumeAb(frei, T, nie);
  const befehle = readFileSync(join(w, 'log'), 'utf8').trim().split('\n').map((z) => z.replaceAll(w, 'W').replace(/rettung\/PROJ-1-\d{8}-\d{4}/, 'rettung/X'));
  const status = 'W/wt/PROJ-1|status --porcelain --untracked-files=all --ignore-submodules=none';
  assert.deepEqual(befehle, [
    'W/repo|fetch -q origin main', 'W/repo|rev-parse --verify -q refs/heads/agent/PROJ-1',
    'W/repo|-c core.hooksPath=/dev/null worktree add -q -b agent/PROJ-1 W/wt/PROJ-1 origin/main',
    `${process.cwd()}|-C W/wt/PROJ-1 status --porcelain -z --no-renames --untracked-files=all`.replaceAll(w, 'W'), `${process.cwd()}|-C W/wt/PROJ-1 rev-parse -q --verify MERGE_HEAD`,
    'W/wt/PROJ-1|-c core.hooksPath=/dev/null merge --ff-only --no-autostash --no-overwrite-ignore -q origin/main',
    'W/wt/PROJ-1|clean -fdXq',
    'W/repo|branch --list --format=%(refname:short) agent/PROJ-1*', 'W/wt/PROJ-1|branch --show-current', status, 'W/wt/PROJ-1|ls-files -u', 'W/wt/PROJ-1|add -A',
    'W/wt/PROJ-1|commit --no-verify -m Rettung vor dem Aufräumen [PROJ-1]', status,
    'W/repo|rev-list -n 1 agent/PROJ-1 --not --remotes', 'W/repo|tag rettung/X agent/PROJ-1', 'W/repo|worktree remove W/wt/PROJ-1', 'W/repo|branch -D agent/PROJ-1',
  ]);
  assert.equal(existsSync(worktree) || existsSync(ablage) || existsSync(zustand), false);

  // Hülle: das gemeinsame .git beschreibbar, config und hooks darin nur lesbar, in derselben Reihenfolge.
  const gd = join(e.repo, '.git');
  const j = a.indexOf('--tmpfs', a.indexOf(homedir()) + 1);
  assert.deepEqual(a.slice(j - 3, j + 2), ['--bind', gd, gd, '--tmpfs', e.worktrees]);
  assert.deepEqual(a.slice(j + 2), ['--bind', worktree, worktree, '--bind', ablage, ablage, '--ro-bind', join(gd, 'config'), join(gd, 'config'),
    '--ro-bind', join(gd, 'hooks'), join(gd, 'hooks'), '--ro-bind', zustand, zustand, '--', 'claude', '-p']);
  assert.ok(!a.some((x) => x.endsWith('-try')));
});

test('Dienst mit eigenem Session-Benutzer, [staging] workflow und umgebung: Nacharbeit mit Log-Auszug im Export bzw. ohne Log; die Session committet nur', mitBwrap, async (t) => {
  for (const ziel of ['workflow = "deploy.yml"', 'umgebung = "Production"']) {
    const zeit = new Date().toISOString();
    let kopf = '';
    const url = 'https://github.com/x/repo/pull/9';
    const x = await dienst(t, { [T]: 'In Review' }, undefined, {
      workflow: (s) => s.replace(/^build_workflow = [^]*?gate_schritt = .*$/m, ziel),
      gh: (a) => {
        if (a[0] === 'pr') return JSON.stringify({ state: 'MERGED', mergedAt: zeit, mergeCommit: { oid: kopf } });
        if (a[1] === 'rerun') throw new Error('nicht erlaubt');
        if (a.includes('--log-failed')) return 'Zeile 1\nBuild kaputt\n';
        if (a[1] === 'view') return JSON.stringify({ jobs: [{ conclusion: 'failure', steps: [{ conclusion: 'failure' }] }] });
        if (a.includes('graphql')) return JSON.stringify({ data: { repository: { deployments: { nodes: [{ databaseId: 1, commitOid: kopf, createdAt: zeit, latestStatus: { state: 'FAILURE', createdAt: zeit, logUrl: 'https://x.vercel.app', environmentUrl: null } }] } } } });
        return JSON.stringify([{ databaseId: 7, headSha: kopf, event: 'push', status: 'completed', conclusion: 'failure', startedAt: zeit, updatedAt: zeit, url: 'https://x/actions/runs/7' }]);
      },
    });
    kopf = git(x.e.repo, 'rev-parse', 'origin/main').trim();
    x.lege(T, 'fertig', true);
    const { zustand } = pfade(x.e, T);
    writeFileSync(join(zustand, 'zustand.json'), JSON.stringify({ version: 1, phase: 'review', freigaben: [], laeufe: 1, verlauf: [], pr: url, plan: { n: 1, hash: 'h', dateien: [], zweit: '2-zweitmeinung.md' } }));
    // Workflow: erst der (hier gescheiterte) Neustart, im nächsten Wache-Durchlauf die Nacharbeit.
    for (let i = 0; i < 5 && x.tickets[T].status === 'In Review'; i++) await x.d.tick();
    assert.equal(x.tickets[T].status, 'In Progress', `${ziel}: ${x.texte(T).join('\n')} ${x.zeilen.join('\n')}`);
    const auftrag = readFileSync(join(zustand, 'auftrag'), 'utf8');
    assert.match(auftrag, /committe und melde `ergebnis = "review"`; dirigent pusht den Zweig und öffnet den PR/);
    assert.doesNotMatch(auftrag, /gh run view/);
    if (ziel.startsWith('workflow')) {
      assert.match(auftrag, /Log-Auszug in \S+\/ci-fehler\.log\./);
      assert.match(readFileSync(/Log-Auszug in (\S+ci-fehler\.log)/.exec(auftrag)![1], 'utf8'), /^deploy\.yml: failure https:\/\/x\/actions\/runs\/7\n\n## Lauf 7\nZeile 1\nBuild kaputt/);
    } else assert.match(auftrag, /Das Log dieses Dienstes kann dirigent nicht lesen/);
  }
});
