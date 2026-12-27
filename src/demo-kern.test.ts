// Kern der Demo (Stufe 12, Commit 5a): Datei-Tracker in der Konfiguration, Normalstart weist ihn ab, Dienst ohne GitHub endet „In Review“.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brauche } from '../test/brauche.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as warte } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { pfade } from './arbeitsplatz.ts';
import { ladeWorkflow, pruefeWorkflowText } from './config.ts';
import { demoVorbereiten } from './demo.ts';
import { dirigent } from './dirigent.ts';
import { freigabeAktionen } from './freigabe-aktion.ts';
import { TEXTE, V } from './texte.ts';
import { dateiTracker, gibPlanFrei } from './tracker-datei.ts';
import { WORKFLOW } from '../test/konfig.ts';

const bwrapDa = (() => { try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const DEMO_CLAUDE = [process.execPath, fileURLToPath(new URL('../bin/demo-claude.mjs', import.meta.url))];
const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const STATUS = 'bereit = "Ready"\nlaeuft = "In Progress"\nreview = "In Review"\nblockiert = "Blocked"\nfertig = "Done"\nabgebrochen = "Canceled"';

const kopf = (o: { repo: string; worktrees: string; tickets: string; isolation: string; pfade?: string[]; tracker?: string }) => `---
max_parallel = 2
max_bau = 1
max_runden = 5
max_fortsetzungen = 2
max_nacharbeit = 1
haenger_min = 5
max_lauf_min = 10
min_frei_gb = 0.01
min_ram_gb = 0.1
port = 1
modell = "trocken-plan"
modell_bau = "trocken-bau"
repo = ${JSON.stringify(o.repo)}
worktrees = ${JSON.stringify(o.worktrees)}
aufbau = "true"
sprache = "de"
zeitzone = "Europe/Berlin"
freigabe_logins = ["mensch"]
isolation = "${o.isolation}"
isolation_pfade = ${JSON.stringify(o.pfade ?? [])}
[tracker]
${o.tracker ?? `typ = "datei"\ndatei = ${JSON.stringify(o.tickets)}\nbot_logins = ["dirigent"]\nprojekt = "DEMO"\n${STATUS}`}
[zweitmeinung]
pruefer = []
[staging]
aktiv = false
---
P {{ticket}} {{titel}} {{phase}}
===FORTSETZUNG===
F {{ticket}} {{auftrag}} {{phase}}
`;
const pfad = { repo: '/r', worktrees: '/w', tickets: '/t/tickets.json', isolation: 'streng' };

test('Konfiguration: tracker.typ = "datei" gültig, Pflichtfelder und fremde Schlüssel geprüft, YouTrack unverändert', () => {
  const tr = pruefeWorkflowText(kopf(pfad)).e.tracker;
  assert.equal(tr.typ, 'datei');
  assert.equal(tr.typ === 'datei' && tr.datei, '/t/tickets.json');
  const mit = (tracker: string) => () => pruefeWorkflowText(kopf({ ...pfad, tracker }));
  const basis = `typ = "datei"\nbot_logins = ["dirigent"]\nprojekt = "DEMO"\n${STATUS}`;
  assert.throws(mit(basis), /tracker\.datei fehlt/);
  assert.throws(mit(`${basis}\ndatei = "rel/tickets.json"`), /tracker\.datei fehlt oder ist ungültig/);
  assert.throws(mit(`${basis}\ndatei = "/t/tickets.json"\nurl = "https://beispiel.example"`), /tracker\.url gibt es bei typ = "datei" nicht/);
  assert.throws(mit(`${basis}\ndatei = "/t/tickets.json"\nphase_feld = "Phase"`), /tracker\.phase_feld gibt es/);
  assert.throws(mit(`${basis.replace('fertig = "Done"', 'fertig = "Ready"')}\ndatei = "/t/tickets.json"`), /verschieden/);
  assert.throws(mit(`${basis.replace('bot_logins = ["dirigent"]\n', '')}\ndatei = "/t/tickets.json"`), /bot_logins/);
  assert.throws(mit(`${basis.replace('projekt = "DEMO"', 'projekt = "../x"')}\ndatei = "/t/tickets.json"`), /tracker\.projekt/);
  assert.throws(mit(basis.replace('typ = "datei"', 'typ = "anders"')), /tracker\.typ/);
  // YouTrack wie bisher: Beispiel-Konfiguration gültig, ohne datei-Schlüssel; mit datei-Schlüsseln fehlen die YouTrack-Felder weiter.
  assert.equal(pruefeWorkflowText(WORKFLOW).e.tracker.typ, 'youtrack');
  assert.throws(mit(`typ = "youtrack"\ndatei = "/t/tickets.json"\nbot_logins = ["dirigent"]\nprojekt = "DEMO"\n${STATUS}`), /tracker\.url fehlt/);
});

test('Normalstart: WORKFLOW mit tracker.typ = "datei" wird mit klarer Meldung abgewiesen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-dk-start-'));
  try {
    const wf = join(dir, 'WORKFLOW.md');
    writeFileSync(wf, kopf({ ...pfad, repo: dir, worktrees: join(dir, 'wt'), tickets: join(dir, 'tickets.json') }));
    // Ein gesetzter (wertloser) Token, damit die Prüfung bis zur Konfiguration kommt; ohne Token bleibt es bei „YOUTRACK_TOKEN fehlt“.
    const r = spawnSync(process.execPath, [MAIN, wf], { env: { PATH: process.env.PATH, YOUTRACK_TOKEN: 'wertlos' }, encoding: 'utf8', timeout: 30_000 });
    assert.equal(r.status, 1, r.stderr);
    assert.match(r.stderr, /tracker\.typ = "datei" gibt es nur für die Demo/);
    assert.equal(existsSync(join(dir, 'wt', '.dirigent', 'dirigent.lock')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Kleines Beispiel-Repo mit lokalem Bare-origin, tickets.json und WORKFLOW.md in einem frischen Ordner.
// Für die Fehler- und Sonderfälle (andere Isolation, eigene Tickets) baut der Test selbst; der Ende-zu-Ende-Test nimmt die Demo-Anlage.
function anlage(isolation: 'streng' | 'docker-sperre', tickets: object[]) {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-dk-'));
  const bare = join(dir, 'origin.git');
  const repo = join(dir, 'repo');
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd: repo, encoding: 'utf8' }).trim();
  execFileSync('git', ['init', '-q', '--bare', '-b', 'main', bare]);
  mkdirSync(repo);
  git('init', '-q', '-b', 'main');
  writeFileSync(join(repo, 'README.md'), '# Beispiel\n');
  git('add', '.');
  git('commit', '-qm', 'Anfang');
  git('remote', 'add', 'origin', bare);
  git('push', '-q', 'origin', 'main');
  const ticketsDatei = join(dir, 'tickets.json');
  writeFileSync(ticketsDatei, JSON.stringify(tickets));
  const workflow = join(dir, 'WORKFLOW.md');
  writeFileSync(workflow, kopf({ repo, worktrees: join(dir, 'wt'), tickets: ticketsDatei, isolation, pfade: [bare] }));
  return umgebung(dir, workflow);
}

// Die Demo-Anlage aus src/demo.ts (wie `node src/main.ts demo --trocken`), in einem frischen Ordner.
function demoAnlage() {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-dk-demo-'));
  const r = demoVorbereiten({ ordner: join(dir, 'demo'), dirigentDir: fileURLToPath(new URL('..', import.meta.url)), trocken: true });
  assert.deepEqual(r.claude, DEMO_CLAUDE);
  return umgebung(dir, r.workflow);
}

function umgebung(dir: string, workflow: string) {
  const e = ladeWorkflow(workflow).e;
  const bare = e.isolation_pfade![0];
  if (e.tracker.typ !== 'datei') throw new Error('Datei-Tracker erwartet');
  const tr = dateiTracker(e.tracker);
  const ghAufrufe: string[] = [];
  const gh = (args: string[]): string => { ghAufrufe.push(args.join(' ')); throw new Error('gh im Betrieb ohne GitHub'); };
  const status = async (id: string) => (await tr.staende([id]))[0]?.status;
  const starts = (id: string) => {
    const f = join(pfade(e, id).zustand, 'laeufe');
    return existsSync(f) ? readFileSync(f, 'utf8').split('\n').filter((z) => z.startsWith('start ')).length : 0;
  };
  const zweige = () => execFileSync('git', ['--git-dir', bare, 'branch', '--list', '--format=%(refname:short)'], { encoding: 'utf8' }).trim().split('\n');
  return { dir, bare, repo: e.repo, workflow, e, tr, gh, ghAufrufe, status, starts, zweige };
}

async function tickeBis(d: ReturnType<typeof dirigent>, fertig: () => Promise<boolean>) {
  for (let i = 0; i < 400; i++) {
    await d.tick();
    if (await fertig()) return;
    await warte(25);
  }
  assert.fail(`nicht erreicht; ${JSON.stringify(d.stand())}`);
}

test('Ohne GitHub: review ohne PR endet „In Review“ mit Kommentar und Phase review, kein gh, eigene Scope-Namen', { skip: brauche('bwrap fehlt', bwrapDa) }, async () => {
  const a = anlage('docker-sperre', [{ id: 'DEMO-2', titel: 'README ergänzen', agent: 'auto' }]);
  try {
    // Eine verwaiste Demo-Session (dirigent_demo-…) hält den Start an …
    const gesperrt = dirigent({ yt: a.tr, workflow: a.workflow, claude: DEMO_CLAUDE, gh: a.gh, scopes: () => ['dirigent_demo-DEMO-2-1'] });
    await gesperrt.tick();
    assert.equal(a.starts('DEMO-2'), 0);
    assert.equal(await a.status('DEMO-2'), 'Ready');
    // … eine Session des echten Dienstes (dirigent-…) gehört nicht zur Demo.
    const d = dirigent({ yt: a.tr, workflow: a.workflow, claude: DEMO_CLAUDE, gh: a.gh, scopes: () => ['dirigent-DEMO-2-1'] });
    await tickeBis(d, async () => (await a.status('DEMO-2')) === 'In Review');
    const ks = await a.tr.kommentare('DEMO-2');
    assert.ok(ks.at(-1)!.text.startsWith(`${V} ${TEXTE.de.bauFertigOhnePr('', 'agent/DEMO-2').split(':')[0]}:`), ks.at(-1)!.text);
    assert.match(ks.at(-1)!.text, /Zweig agent\/DEMO-2 liegt auf origin/);
    const zs = pfade(a.e, 'DEMO-2').zustand;
    assert.equal(JSON.parse(readFileSync(join(zs, 'zustand.json'), 'utf8')).phase, 'review');
    assert.equal(JSON.parse(readFileSync(join(zs, 'ergebnis.verarbeitet'), 'utf8')).ergebnis, 'review');
    assert.equal(existsSync(join(pfade(a.e, 'DEMO-2').ablage, 'ergebnis.json')), false);
    for (let i = 0; i < 6; i++) await d.tick(); // Takte 0 und 4 hätten die Wache
    assert.equal(await a.status('DEMO-2'), 'In Review');
    assert.deepEqual(a.ghAufrufe, []);
    // Aufräumen (schritt4, Takt 0 einer neuen Instanz) nach „Done“: eine laufende Demo-Session hält es an, eine des echten Dienstes nicht.
    const wt = pfade(a.e, 'DEMO-2').worktree;
    await a.tr.setzeStatus('DEMO-2', 'Done');
    await dirigent({ yt: a.tr, workflow: a.workflow, claude: DEMO_CLAUDE, gh: a.gh, scopes: () => ['dirigent_demo-DEMO-2-1'] }).tick();
    assert.ok(existsSync(wt));
    await dirigent({ yt: a.tr, workflow: a.workflow, claude: DEMO_CLAUDE, gh: a.gh, scopes: () => ['dirigent-DEMO-2-1'] }).tick();
    assert.equal(existsSync(wt), false);
    assert.ok(a.zweige().includes('agent/DEMO-2'), 'Zweig bleibt auf origin');
    assert.deepEqual(a.ghAufrufe, []);
  } finally { rmSync(a.dir, { recursive: true, force: true }); }
});

// Ende zu Ende im Prozess: echter Dienst-Code, echter starteLauf in der strengen Hülle, echtes git gegen ein lokales Bare-origin.
test('Ende zu Ende ohne GitHub: auto bis „In Review“, plan mit Freigabe bis „In Review“, danach und nach Neustart ruhig', { skip: brauche('bwrap fehlt', bwrapDa) }, async () => {
  const a = demoAnlage(); // DEMO-1 plan, DEMO-2 auto; isolation streng, origin = lokales Bare-Repo
  try {
    const neu = () => dirigent({ yt: a.tr, workflow: a.workflow, claude: DEMO_CLAUDE, gh: a.gh });
    const d = neu();
    await tickeBis(d, async () => (await a.status('DEMO-2')) === 'In Review' && (await a.status('DEMO-1')) === 'Blocked');
    const frage = (await a.tr.kommentare('DEMO-1')).filter((k) => k.autor === 'dirigent').at(-1)!.text;
    assert.ok(frage.startsWith(`${V} ${TEXTE.de.frage}: ${TEXTE.de.planZurFreigabe}`), frage);
    // Freigabe über das Dashboard (wie `demo ok`, siehe den Test mit max_bau = 2): offene Frage mit Plan, dann „Plan freigeben“.
    const fa = freigabeAktionen(() => a.e);
    const [o, ...mehr] = (await fa.offen()).offen;
    assert.deepEqual([mehr, o.ticket, o.arten, o.bereiche], [[], 'DEMO-1', ['plan', 'text'], []]);
    assert.ok('plan_text' in o && o.plan_text, 'gesendeter Plan liegt bei');
    await fa.aktion({ ticket: 'DEMO-1', frage: o.frage, plan_version: o.plan_version, plan_hash: o.plan_hash, bereiche: o.bereiche, art: 'plan' });
    await tickeBis(d, async () => (await a.status('DEMO-1')) === 'In Review');
    assert.deepEqual(a.zweige().sort(), ['agent/DEMO-1', 'agent/DEMO-2', 'main']);
    const verbrauch = readFileSync(join(a.e.worktrees, 'verbrauch.jsonl'), 'utf8').trim().split('\n').map((z) => JSON.parse(z));
    assert.deepEqual(verbrauch.map((z) => `${z.ticket} ${z.phase} ${z.grund}`).sort(), ['DEMO-1 bau ok', 'DEMO-1 plan ok', 'DEMO-2 bau ok', 'DEMO-2 plan ok']);
    assert.ok(verbrauch.every((z) => z.tokens === 0 && z.vollstaendigkeit === 'vollstaendig'));
    const vorher = [a.starts('DEMO-1'), a.starts('DEMO-2')];
    assert.deepEqual(vorher, [2, 2]);
    // Mehrere Takte und eine neue Instanz auf demselben Ordner: alles bleibt, wie es ist.
    for (let i = 0; i < 5; i++) await d.tick();
    const d2 = neu();
    for (let i = 0; i < 9; i++) { await d2.tick(); await warte(25); }
    for (const id of ['DEMO-1', 'DEMO-2']) {
      assert.equal(await a.status(id), 'In Review');
      assert.ok(existsSync(join(pfade(a.e, id).worktree, `demo-${id}.md`)));
    }
    assert.deepEqual([a.starts('DEMO-1'), a.starts('DEMO-2')], vorher);
    assert.deepEqual(d2.stand().laeufe, []);
    assert.deepEqual(a.ghAufrufe, []);
  } finally { rmSync(a.dir, { recursive: true, force: true }); }
});

// Tracker, der genau einmal scheitert: beim Status „In Review“ oder beim Kommentar „Bau fertig, ohne PR“.
type DT = ReturnType<typeof dateiTracker>;
function einmalFehler(tr: DT, art: 'status' | 'kommentar') {
  const f = { geworfen: false };
  const wirf = () => { f.geworfen = true; throw new Error('Tracker nicht erreichbar'); };
  return Object.assign(f, { tr: {
    ...tr,
    setzeStatus: async (id: string, s: string) => (art === 'status' && s === 'In Review' && !f.geworfen ? wirf() : tr.setzeStatus(id, s)),
    kommentiere: async (id: string, text: string) => (art === 'kommentar' && text.includes('Bau fertig, ohne PR') && !f.geworfen ? wirf() : tr.kommentiere(id, text)),
  } });
}
const fertigKommentare = async (a: ReturnType<typeof anlage>) => (await a.tr.kommentare('DEMO-2')).filter((c) => c.text.includes('Bau fertig, ohne PR')).length;
const reviewStarts = (a: ReturnType<typeof anlage>) => readFileSync(join(pfade(a.e, 'DEMO-2').zustand, 'laeufe'), 'utf8').split('\n').filter((z) => z.startsWith('review-start ')).length;

for (const [art, neustart, kommentare] of [['status', false, 2], ['kommentar', false, 1], ['status', true, 2]] as const) {
  test(`Ohne GitHub, Fehler beim ${art === 'status' ? 'Statuswechsel' : 'Kommentar'}${neustart ? ' und neue Instanz dazwischen' : ''}: Schritt wird wiederholt, endet „In Review“`, { skip: brauche('bwrap fehlt', bwrapDa) }, async () => {
    const a = anlage('docker-sperre', [{ id: 'DEMO-2', titel: 'README ergänzen', agent: 'auto' }]);
    try {
      const f = einmalFehler(a.tr, art);
      const d = dirigent({ yt: f.tr, workflow: a.workflow, claude: DEMO_CLAUDE, gh: a.gh, scopes: () => [] });
      await tickeBis(d, async () => f.geworfen);
      const zs = pfade(a.e, 'DEMO-2').zustand;
      // Nach dem Fehler: Phase review gesetzt, Tracker noch „In Progress“, ergebnis.json liegt noch (wiederholbar).
      assert.equal(JSON.parse(readFileSync(join(zs, 'zustand.json'), 'utf8')).phase, 'review');
      assert.equal(await a.status('DEMO-2'), 'In Progress');
      assert.ok(existsSync(join(pfade(a.e, 'DEMO-2').ablage, 'ergebnis.json')));
      const weiter = neustart ? dirigent({ yt: a.tr, workflow: a.workflow, claude: DEMO_CLAUDE, gh: a.gh, scopes: () => [] }) : d;
      await tickeBis(weiter, async () => (await a.status('DEMO-2')) === 'In Review');
      assert.ok(existsSync(join(zs, 'ergebnis.verarbeitet')));
      assert.equal(existsSync(join(pfade(a.e, 'DEMO-2').ablage, 'ergebnis.json')), false);
      // Doppelt wie im PR-Pfad des Bestands: der Kommentar steht schon vor dem gescheiterten Statuswechsel, die Wiederholung schreibt ihn erneut.
      assert.equal(await fertigKommentare(a), kommentare);
      assert.equal(reviewStarts(a), 2);
      assert.equal(a.starts('DEMO-2'), 2); // keine weitere Session
      assert.deepEqual(a.ghAufrufe, []);
    } finally { rmSync(a.dir, { recursive: true, force: true }); }
  });
}

test('Ohne GitHub mit max_bau = 2: die Bausperre prüft wartende Tickets ohne gh', { skip: brauche('bwrap fehlt', bwrapDa) }, async () => {
  const a = anlage('docker-sperre', [
    { id: 'DEMO-1', titel: 'Funktion ergänzen', reporter: 'mensch', agent: 'plan' },
    { id: 'DEMO-2', titel: 'README ergänzen', agent: 'auto' },
  ]);
  try {
    writeFileSync(a.workflow, readFileSync(a.workflow, 'utf8').replace('max_bau = 1', 'max_bau = 2'));
    const d = dirigent({ yt: a.tr, workflow: a.workflow, claude: DEMO_CLAUDE, gh: a.gh, scopes: () => [] });
    await tickeBis(d, async () => (await a.status('DEMO-2')) === 'In Review' && (await a.status('DEMO-1')) === 'Blocked');
    gibPlanFrei(a.e, 'DEMO-1');
    // Bau von DEMO-1 mit max_bau 2: bauSperre geht die wartenden Tickets durch (DEMO-2 „In Review“), findePr fragt kein gh.
    await tickeBis(d, async () => (await a.status('DEMO-1')) === 'In Review');
    assert.deepEqual(a.ghAufrufe, []);
  } finally { rmSync(a.dir, { recursive: true, force: true }); }
});

test('demo-claude: unzulässige Umgebung endet mit Exit 1, ohne etwas zu schreiben', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-dk-dc-'));
  try {
    const lauf = (env: Record<string, string>) => spawnSync(DEMO_CLAUDE[0], [DEMO_CLAUDE[1]], { env: { PATH: process.env.PATH ?? '', ...env }, input: '', encoding: 'utf8' });
    const gut = { DIRIGENT_TICKET: 'DEMO-1', DIRIGENT_ABLAGE: dir, DIRIGENT_SPUREN: dir, DIRIGENT_WORKTREE: dir };
    for (const [env, grund] of [
      [{ ...gut, DIRIGENT_TICKET: '../x-1' }, /keine Ticket-ID/],
      [{ ...gut, DIRIGENT_TICKET: 'DEMO-1/../a' }, /keine Ticket-ID/],
      [{ ...gut, DIRIGENT_ABLAGE: 'relativ' }, /absolute Pfade/],
      [{ ...gut, DIRIGENT_WORKTREE: join(dir, 'fehlt') }, /kein Verzeichnis/],
    ] as const) {
      const r = lauf(env);
      assert.equal(r.status, 1, r.stderr);
      assert.match(r.stderr, grund);
    }
    assert.deepEqual(readdirSync(dir), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Stufe 1 (als_benutzer, DIRIGENT_OHNE_PUSH=1): der Trockenlauf committet nur, Push macht dirigent (Bundle-Übergabe); ohne Schalter Push wie bisher.
test('demo-claude Bau: mit DIRIGENT_OHNE_PUSH=1 Commit ohne Push, sonst Push auf origin', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-dk-push-'));
  try {
    const g = (cwd: string, ...a: string[]) => { const r = spawnSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
    const bare = join(dir, 'origin.git');
    g(dir, 'init', '-q', '--bare', '-b', 'main', bare);
    for (const [name, ohne] of [['a', true], ['b', false]] as const) {
      const wt = join(dir, name);
      const ab = join(dir, `${name}.ablage`);
      mkdirSync(ab);
      g(dir, 'clone', '-q', bare, wt);
      g(wt, 'commit', '-q', '--allow-empty', '-m', 'start');
      g(wt, 'switch', '-q', '-c', `agent/DEMO-${name === 'a' ? 1 : 2}`);
      const r = spawnSync(DEMO_CLAUDE[0], [DEMO_CLAUDE[1]], { env: { PATH: process.env.PATH ?? '', HOME: dir, DIRIGENT_TICKET: name === 'a' ? 'DEMO-1' : 'DEMO-2', DIRIGENT_ABLAGE: ab, DIRIGENT_SPUREN: ab, DIRIGENT_WORKTREE: wt, DIRIGENT_PHASE: 'bau', ...(ohne ? { DIRIGENT_OHNE_PUSH: '1' } : {}) }, input: '', encoding: 'utf8' });
      assert.equal(r.status, 0, r.stderr);
      const zweig = `refs/heads/agent/DEMO-${name === 'a' ? 1 : 2}`;
      assert.equal(spawnSync('git', ['-C', bare, 'rev-parse', '-q', '--verify', zweig]).status, ohne ? 1 : 0, name);
      assert.match(readFileSync(join(ab, '5-zusammenfassung.md'), 'utf8'), ohne ? /committet, dirigent pusht/ : /liegt auf origin/);
      assert.equal(JSON.parse(readFileSync(join(ab, 'ergebnis.json'), 'utf8')).ergebnis, 'review');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// als_benutzer: die Session sieht zustand.json nicht (DIRIGENT_SPUREN ist der Export), die Phase kommt dann aus DIRIGENT_PHASE.
// Liegt zustand.json da (ohne als_benutzer), gilt sie wie bisher, DIRIGENT_PHASE bleibt unbeachtet.
test('demo-claude: Phase aus zustand.json, ohne die Datei aus DIRIGENT_PHASE (als_benutzer)', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-dk-phase-'));
  try {
    const lauf = (env: Record<string, string>) => spawnSync(DEMO_CLAUDE[0], [DEMO_CLAUDE[1]], { env: { PATH: process.env.PATH ?? '', DIRIGENT_TICKET: 'DEMO-1', DIRIGENT_ABLAGE: dir, DIRIGENT_SPUREN: dir, DIRIGENT_WORKTREE: dir, ...env }, input: '', encoding: 'utf8' });
    const ohne = lauf({});
    assert.equal(ohne.status, 1);
    assert.match(ohne.stderr, /unerwartete Phase undefined/);
    const r = lauf({ DIRIGENT_PHASE: 'plan' });
    assert.equal(r.status, 0, r.stderr);
    assert.equal(JSON.parse(readFileSync(join(dir, 'ergebnis.json'), 'utf8')).ergebnis, 'plan');
    rmSync(join(dir, 'ergebnis.json'));
    writeFileSync(join(dir, 'zustand.json'), '{"phase":"review"}');
    const z = lauf({ DIRIGENT_PHASE: 'plan' });
    assert.equal(z.status, 1);
    assert.match(z.stderr, /unerwartete Phase review/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
