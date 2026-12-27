// GitHub-Tracker (src/tracker-github.ts) mit nachgebautem gh: Konfiguration, lokales Protokoll, Spiegel, Start/Modus/Abbruch,
// Repo-Bindung, doctor-Zeile und Verdrahtung in main.ts. Nur mktemp-Ordner, kein echtes gh, kein Netz.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pruefeWorkflowText, type GithubTrackerKonfig } from './config.ts';
import { doctor } from './doctor.ts';
import { bearbeiteTickets } from './tracker-datei.ts';
import { githubOrdner, githubTracker, lokalKonfig, pruefeRepoBindung, type Gh } from './tracker-github.ts';
import { WORKFLOW } from '../test/konfig.ts';

const STATUS = { bereit: 'Ready', laeuft: 'In Progress', review: 'In Review', blockiert: 'Blocked', fertig: 'Done', abgebrochen: 'Canceled' };
const TRACKER = `typ = "github"\nrepo = "Beispiel/Repo"\nbot_logins = ["dirigent"]\n${Object.entries(STATUS).map(([k, v]) => `${k} = "${v}"`).join('\n')}`;
const ghWorkflow = (wt: string, tracker = TRACKER) => WORKFLOW
  .replace(/^\[tracker\]\n[\s\S]*?(?=^\[zweitmeinung\])/m, `[tracker]\n${tracker}\n`)
  .replace(/^freigabe_logins = .*$/m, 'freigabe_logins = ["dashboard"]')
  .replace(/^freigebbare_workflows = .*\n/m, '').replace('isolation = "docker-sperre"', 'isolation = "streng"\nals_benutzer = "nobody"')
  .replace(/^worktrees = .*$/m, `worktrees = ${JSON.stringify(wt)}`);

test('Konfig github: gültig, Vorgabe GH, Repo kanonisch klein; Pflichten und feste Logins', () => {
  const e = pruefeWorkflowText(ghWorkflow('/tmp/wt')).e;
  assert.equal(e.tracker.typ, 'github');
  assert.equal(e.tracker.typ === 'github' && e.tracker.repo, 'beispiel/repo');
  assert.equal(e.tracker.projekt, 'GH');
  assert.equal(pruefeWorkflowText(ghWorkflow('/tmp/wt', `${TRACKER}\nprojekt = "ISS"`)).e.tracker.projekt, 'ISS');
  const nein = (wf: string, muster: RegExp) => assert.throws(() => pruefeWorkflowText(wf), muster);
  nein(ghWorkflow('/tmp/wt', TRACKER.replace(/^repo = .*$/m, '')), /tracker\.repo fehlt oder ist ungültig, Beispiel: \[tracker\] repo = "besitzer\/name"/);
  for (const r of ['beispiel/..', 'beispiel/.', '-x/repo', 'beispiel', 'a/b/c', 'bei spiel/repo']) nein(ghWorkflow('/tmp/wt', TRACKER.replace('Beispiel/Repo', r)), /tracker\.repo/);
  nein(ghWorkflow('/tmp/wt', TRACKER.replace('bot_logins = ["dirigent"]', 'bot_logins = ["bot"]')), /bot_logins muss bei typ = "github" genau \["dirigent"\]/);
  nein(ghWorkflow('/tmp/wt').replace('freigabe_logins = ["dashboard"]', 'freigabe_logins = ["mensch"]'), /freigabe_logins muss bei tracker\.typ = "github" genau \["dashboard"\]/);
  nein(ghWorkflow('/tmp/wt').replace('isolation = "streng"\nals_benutzer = "nobody"', 'isolation = "streng"'), /tracker\.typ = "github" braucht session_benutzer/);
  nein(ghWorkflow('/tmp/wt', `${TRACKER}\nurl = "https://x.example"`), /tracker\.url gibt es bei typ = "github" nicht/);
  nein(ghWorkflow('/tmp/wt', TRACKER.replace('fertig = "Done"', 'fertig = "Ready"')), /sechs Status-Namen müssen verschieden sein/);
  nein(ghWorkflow('/tmp/wt', TRACKER.replace(/^review = .*$/m, '')), /tracker\.review fehlt/);
  nein(ghWorkflow('/tmp/wt', TRACKER.replace('typ = "github"', 'typ = "jira"')), /tracker\.typ .*"youtrack" \(oder "github"\)/);
});

type Aufruf = string[];
const STAND = '2026-01-02T03:04:05Z'; // updated_at der nachgebauten Issues
// Nachgebautes gh: antwort(args) liefert JSON (Objekt/Array) oder wirft.
function anlage(antwort: (a: string[]) => unknown = () => ({})) {
  const wt = mkdtempSync(join(tmpdir(), 'dirigent-gh-'));
  const k: GithubTrackerKonfig = { typ: 'github', repo: 'beispiel/repo', projekt: 'GH', bot_logins: ['dirigent'], ...STATUS };
  const aufrufe: Aufruf[] = [];
  const warnungen: string[] = [];
  const gh: Gh = async (a) => { aufrufe.push(a); return JSON.stringify(antwort(a) ?? {}); };
  const echt = githubTracker(k, wt, { gh, warn: (s) => warnungen.push(s) });
  // starte ohne Angabe: der angezeigte Stand passt.
  const tr = { ...echt, starte: (n: number, modus: 'plan' | 'auto', stand: unknown = STAND) => echt.starte(n, modus, stand) };
  return { wt, k, aufrufe, warnungen, tr, echt, lk: lokalKonfig(k, wt) };
}
const issue = (n: number, extra: object = {}) => ({ number: n, title: `Issue ${n}`, body: `Text ${n}`, state: 'open', updated_at: STAND, user: { login: 'chefin' }, author_association: 'OWNER', repository_url: 'https://api.github.com/repos/Beispiel/Repo', ...extra });
// Standard-Antworten: jedes Issue offen, ohne Vorgänger (blocked_by: eine Seite).
const standard = (blocker: Record<number, object[]> = {}) => (a: string[]) => {
  const pfad = a.find((x) => x.startsWith('repos/')) ?? '';
  const m = /issues\/(\d+)(\/dependencies\/blocked_by)?/.exec(pfad);
  if (m?.[2]) return blocker[Number(m[1])] ?? [];
  if (m) return issue(Number(m[1]));
  return {};
};
const fehlerStatus = (status: number, muster: RegExp) => (err: unknown) => (err as { status?: number }).status === status && muster.test((err as Error).message);

test('GitHub-Tracker: vor dem Start leer, Start hält Titel/Beschreibung fest, Kandidaten aus der lokalen Liste, reporter immer leer, link', async () => {
  const { wt, k, aufrufe, tr, lk } = anlage(standard());
  try {
    assert.deepEqual(await tr.kandidaten(), []);
    assert.deepEqual(await tr.wartende(), []);
    assert.deepEqual(await tr.staende(['GH-1']), []);
    assert.equal(aufrufe.length, 0); // im Takt kein GitHub-Aufruf
    assert.deepEqual(await tr.starte(1, 'plan'), { id: 'GH-1' });
    assert.deepEqual(aufrufe, [['api', 'repos/beispiel/repo/issues/1'], ['api', 'repos/beispiel/repo/issues/1/dependencies/blocked_by?per_page=100']]);
    assert.equal(readFileSync(join(githubOrdner(wt), 'repo'), 'utf8'), 'beispiel/repo\n');
    // Eintrag mit reporter von Hand: der Tracker liefert trotzdem ''.
    bearbeiteTickets(lk, (l) => ({ liste: l.map((t) => ({ ...t, reporter: 'jemand' })), ergebnis: null }));
    const [t] = await tr.kandidaten();
    assert.deepEqual([t.id, t.titel, t.beschreibung, t.reporter, t.auto, t.status, t.vorgaenger], ['GH-1', 'Issue 1', 'Text 1', '', false, 'Ready', []]);
    assert.equal((await tr.staende(['GH-1']))[0].reporter, '');
    assert.equal(tr.link('GH-1'), 'https://github.com/beispiel/repo/issues/1');
    assert.throws(() => tr.link('XY-1'), /ungültige Ticket-ID/);
    assert.equal(aufrufe.length, 2);
    assert.equal(await tr.phaseFeldDa(), false);
    assert.equal(k.repo, 'beispiel/repo');
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('GitHub-Tracker: kommentiere lokal + Spiegel; Spiegel-Fehler wirft nicht und landet in letzterSpiegelFehler; fertig schließt das Issue', async () => {
  let kaputt = false;
  const { wt, aufrufe, warnungen, tr } = anlage((a) => {
    if (kaputt && a.includes('-X')) throw new Error(`HTTP 502 ${'x'.repeat(500)}`);
    return standard()(a);
  });
  try {
    await tr.starte(5, 'auto');
    aufrufe.length = 0;
    await tr.kommentiere('GH-5', 'Hallo');
    assert.deepEqual(aufrufe, [['api', '-X', 'POST', 'repos/beispiel/repo/issues/5/comments', '-f', 'body=Hallo']]);
    // Text mit Optionen, @datei, Umbrüchen und Shell-Zeichen bleibt ein einziger Wert (execFile, kein Shell; -f liest kein @).
    const boese = '-f x=1\n@/etc/passwd $(id) `id`; --paginate';
    aufrufe.length = 0;
    await tr.kommentiere('GH-5', boese);
    assert.deepEqual(aufrufe, [['api', '-X', 'POST', 'repos/beispiel/repo/issues/5/comments', '-f', `body=${boese}`]]);
    aufrufe.length = 0;
    // Langer Text: gekürzt mit Hinweis, lokal vollständig.
    await tr.kommentiere('GH-5', 'ä'.repeat(70_000));
    const body = aufrufe[0][5];
    assert.ok(body.length < 61_000 && Buffer.byteLength(body) < 130_000 && body.endsWith('lokalen Protokoll von dirigent)'));
    assert.equal((await tr.kommentare('GH-5'))[2].text.length, 70_000);
    await tr.setzeStatus('GH-5', 'In Review');
    assert.equal(aufrufe.length, 1); // nur „fertig“ spiegelt einen Status
    await tr.setzeStatus('GH-5', 'Done');
    assert.deepEqual(aufrufe[1], ['api', '-X', 'PATCH', 'repos/beispiel/repo/issues/5', '-f', 'state=closed', '-f', 'state_reason=completed']);
    assert.equal(tr.letzterSpiegelFehler(), null);
    kaputt = true;
    await tr.kommentiere('GH-5', 'trotzdem');
    await tr.setzeStatus('GH-5', 'Done');
    const f = tr.letzterSpiegelFehler()!;
    assert.match(f.aktion, /schließen GH-5/);
    assert.ok(f.text.length <= 300 && f.zeit > 0);
    assert.equal(warnungen.length, 2);
    assert.deepEqual((await tr.kommentare('GH-5')).map((c) => c.text).at(-1), 'trotzdem');
    assert.equal((await tr.staende(['GH-5']))[0].status, 'Done');
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('GitHub-Tracker: neue() ohne Pull Requests und ohne Gestartete; mehr bei 100', async () => {
  let liste: object[] = [issue(1), issue(2, { pull_request: {} }), issue(3)];
  const { wt, aufrufe, tr } = anlage((a) => (a[1] === 'repos/beispiel/repo/issues?state=open&per_page=100' ? liste : standard()(a)));
  try {
    await tr.starte(3, 'plan');
    assert.deepEqual(await tr.neue(), { issues: [{ n: 1, id: 'GH-1', titel: 'Issue 1', url: 'https://github.com/beispiel/repo/issues/1',
      updated_at: STAND, autor: 'chefin', author_association: 'OWNER', fremd: false, text: 'Text 1', gekuerzt: false }], mehr: false });
    assert.deepEqual(aufrufe.at(-1), ['api', 'repos/beispiel/repo/issues?state=open&per_page=100']);
    liste = Array.from({ length: 100 }, (_, i) => issue(i + 10));
    assert.equal((await tr.neue()).mehr, true);
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('GitHub-Tracker starte: Doppelstart (auch parallel) 409, ungestarteter offener Vorgänger 409, geschlossener fällt weg, Abruffehler schreibt nichts', async () => {
  let blockedByKaputt = false;
  const blocker: Record<number, object[]> = {
    2: [issue(1, { state: 'closed' })],
    3: [issue(4)],
    5: [issue(4), issue(1, { state: 'closed' })],
    6: [issue(9, { repository_url: 'https://api.github.com/repos/anders/repo', html_url: 'https://github.com/anders/repo/issues/9' })],
  };
  const { wt, tr, lk } = anlage((a) => {
    if (blockedByKaputt && a.some((x) => x.includes('blocked_by'))) throw new Error('HTTP 500');
    if (a[1] === 'repos/beispiel/repo/issues/7') return issue(7, { pull_request: {} });
    if (a[1] === 'repos/beispiel/repo/issues/8') return issue(8, { state: 'closed' });
    if (a[1] === 'repos/beispiel/repo/issues/10') return issue(10, { body: null });
    return standard(blocker)(a);
  });
  const liste = () => JSON.parse(readFileSync(lk.datei, 'utf8'));
  try {
    // Abruffehler vor jeder Sperre: 502, weder tickets.json noch Repo-Bindung entstehen.
    blockedByKaputt = true;
    await assert.rejects(tr.starte(1, 'plan'), fehlerStatus(502, /GitHub: HTTP 500/));
    assert.equal(existsSync(lk.datei), false);
    assert.equal(existsSync(join(githubOrdner(wt), 'repo')), false);
    blockedByKaputt = false;
    // Parallel: genau einer gewinnt.
    const r = await Promise.allSettled([tr.starte(1, 'plan'), tr.starte(1, 'auto')]);
    assert.deepEqual(r.map((x) => x.status).sort(), ['fulfilled', 'rejected']);
    assert.ok(fehlerStatus(409, /GH-1 ist schon gestartet/)((r.find((x) => x.status === 'rejected') as PromiseRejectedResult).reason));
    await assert.rejects(tr.starte(1, 'plan'), fehlerStatus(409, /schon gestartet/));
    // Geschlossener Vorgänger fällt weg.
    await tr.starte(2, 'auto');
    assert.deepEqual(liste().find((t: { id: string }) => t.id === 'GH-2').vorgaenger, []);
    // Offener, ungestarteter Vorgänger: 409, nichts geschrieben.
    const vorher = readFileSync(lk.datei, 'utf8');
    await assert.rejects(tr.starte(3, 'plan'), fehlerStatus(409, /erst GH-4 starten/));
    assert.equal(readFileSync(lk.datei, 'utf8'), vorher);
    // Vorgänger gestartet: gespeichert, im Kern mit lokalem Status sichtbar.
    await tr.starte(4, 'plan');
    await tr.starte(3, 'plan');
    await tr.starte(5, 'plan');
    assert.deepEqual(liste().find((t: { id: string }) => t.id === 'GH-5').vorgaenger, ['GH-4']);
    assert.deepEqual((await tr.staende(['GH-3']))[0].vorgaenger, [{ id: 'GH-4', status: 'Ready' }]);
    await assert.rejects(tr.starte(6, 'plan'), fehlerStatus(409, /anderen Repo.*anders\/repo\/issues\/9/));
    await assert.rejects(tr.starte(7, 'plan'), fehlerStatus(409, /Pull Request/));
    await assert.rejects(tr.starte(8, 'plan'), fehlerStatus(409, /nicht offen/));
    await assert.rejects(tr.starte(0, 'plan'), fehlerStatus(400, /ungültig/));
    await assert.rejects(tr.starte(11, 'x' as 'plan'), fehlerStatus(400, /ungültig/));
    await tr.starte(10, 'auto');
    assert.equal((await tr.staende(['GH-10']))[0].beschreibung, '');
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('GitHub-Tracker: Repo-Bindung; Repo-Wechsel im selben worktrees-Verzeichnis wird abgewiesen', async () => {
  const { wt, k, tr } = anlage(standard());
  try {
    pruefeRepoBindung(k, wt); // ohne Datei: ok
    await tr.starte(1, 'plan');
    pruefeRepoBindung(k, wt);
    const anders = { ...k, repo: 'anders/repo' };
    assert.throws(() => pruefeRepoBindung(anders, wt), /Repo-Wechsel braucht ein neues worktrees-Verzeichnis \(gebunden an beispiel\/repo, konfiguriert anders\/repo\)/);
    const tr2 = githubTracker(anders, wt, { gh: async (a) => JSON.stringify(standard()(a)) });
    await assert.rejects(tr2.starte(2, 'plan', STAND), /Repo-Wechsel/);
    assert.throws(() => tr2.modus('GH-1', 'auto', 'plan'), /Repo-Wechsel/);
    assert.throws(() => tr2.brichAb('GH-1', 'Ready'), /Repo-Wechsel/);
    // Symlink statt Datei wird abgewiesen.
    const wt2 = mkdtempSync(join(tmpdir(), 'dirigent-gh-'));
    mkdirSync(githubOrdner(wt2), { recursive: true });
    writeFileSync(join(wt2, 'ziel'), 'beispiel/repo\n');
    symlinkSync(join(wt2, 'ziel'), join(githubOrdner(wt2), 'repo'));
    assert.throws(() => pruefeRepoBindung(k, wt2), /Symlink abgewiesen/);
    rmSync(wt2, { recursive: true, force: true });
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('GitHub-Tracker modus/brichAb: nur mit passendem Erwartungswert, sonst 409', async () => {
  const { wt, tr } = anlage(standard());
  try {
    await tr.starte(1, 'plan');
    assert.throws(() => tr.modus('GH-1', 'auto', 'auto'), fehlerStatus(409, /nicht \(mehr\) „auto“/));
    assert.throws(() => tr.modus('GH-9', 'auto', 'plan'), fehlerStatus(409, /GH-9/));
    tr.modus('GH-1', 'auto', 'plan');
    assert.equal((await tr.kandidaten())[0].auto, true);
    assert.throws(() => tr.brichAb('GH-1', 'Blocked'), fehlerStatus(409, /steht auf „Ready“, erwartet „Blocked“/));
    assert.throws(() => tr.brichAb('GH-9', 'Ready'), fehlerStatus(409, /nicht gestartet/));
    tr.brichAb('GH-1', 'Ready');
    assert.equal((await tr.staende(['GH-1']))[0].status, 'Canceled');
    assert.throws(() => tr.brichAb('GH-1', 'Canceled'), fehlerStatus(409, /Abbruch nicht möglich/));
    await tr.setzeStatus('GH-1', 'Done');
    assert.throws(() => tr.brichAb('GH-1', 'Done'), fehlerStatus(409, /Abbruch nicht möglich/));
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('doctor bei github: Repo-Zeile über pruefe(), kein YOUTRACK_TOKEN verlangt, ✗ bei Repo-Wechsel, fehlenden Issues oder ohne Schreibrecht', async () => {
  const wt = mkdtempSync(join(tmpdir(), 'dirigent-gh-doctor-'));
  const wf = join(wt, 'WORKFLOW.md');
  writeFileSync(wf, ghWorkflow(join(wt, 'worktrees')));
  let repo: object = { has_issues: true, permissions: { push: true } };
  const aufrufe: string[][] = [];
  const gh: Gh = async (a) => { aufrufe.push(a); return a[0] === 'auth' ? '' : JSON.stringify(repo); };
  // lesen: origin; als A die Helfer-Liste von gh auth setup-git (git config --null --get-all …).
  // Einzig die Probe „HOME des Dienstes für A offen“ scheitert (HOME ist zu).
  const o = { ausfuehren: (_b: string, a: string[]) => { if (a.includes('test -x "$1" || test -r "$1"')) throw new Error('zu'); }, lesen: (_b: string, a: string[]) => (a.includes('--null') ? '\0!/usr/bin/gh auth git-credential\0' : 'git@github.com:beispiel/repo.git'), env: {}, node: '24.0.0', gh, hostRamGb: () => 64 };
  try {
    const gut = await doctor(wf, o);
    const s = gut.zeilen.join('\n');
    assert.equal(gut.ok, true, s);
    assert.match(s, /✓ GitHub-Repo erreichbar, Issues an, Schreibrecht: beispiel\/repo/);
    assert.doesNotMatch(s, /YOUTRACK_TOKEN|YouTrack/);
    assert.deepEqual(aufrufe, [['auth', 'status'], ['api', 'repos/beispiel/repo']]);
    repo = { has_issues: false, permissions: { push: true } };
    assert.match((await doctor(wf, o)).zeilen.join('\n'), /✗ GitHub-Repo.*Issues sind ausgeschaltet/);
    repo = { has_issues: true, permissions: { push: false } };
    assert.match((await doctor(wf, o)).zeilen.join('\n'), /✗ GitHub-Repo.*kein Schreibrecht\. Nötig .*Issues .*Pull requests .*Contents .*Actions/);
    repo = { has_issues: true, permissions: { push: true } };
    mkdirSync(githubOrdner(join(wt, 'worktrees')), { recursive: true });
    writeFileSync(join(githubOrdner(join(wt, 'worktrees')), 'repo'), 'anders/repo\n');
    const wechsel = await doctor(wf, o);
    assert.equal(wechsel.ok, false);
    assert.match(wechsel.zeilen.join('\n'), /✗ GitHub-Repo.*Repo-Wechsel braucht ein neues worktrees-Verzeichnis/);
    const selbst = await doctor(wf, { ...o, selbstpruefung: true });
    assert.match(selbst.zeilen.join('\n'), /– GitHub-Repo erreichbar, Issues an, Schreibrecht: übersprungen/);
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('Verdrahtung: tracker-github.ts nur per dynamischem Import bei typ = "github"; YouTrack-Start lädt es nicht; Boot-Pfad ohne node_modules', () => {
  const quelle = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  const main = quelle('./main.ts');
  assert.match(main, /const ghModul = tracker\?\.typ === 'github' \? await import\('\.\/tracker-github\.ts'\) : null;/);
  assert.equal(main.match(/tracker-github/g)?.length, 1);
  // Reihenfolge: der GitHub-Import steht nach der letzten Update-Recovery.
  assert.ok(main.indexOf("await import('./tracker-github.ts')") > main.lastIndexOf('stelleUnterbrocheneTransaktionWiederHer('), 'Import vor der Recovery');
  assert.match(main, /const vielleichtGithub = \(\(\) => \{ try \{ return \/github\/i\.test\(readFileSync\(workflow, 'utf8'\)\); \}/);
  // Kein Modul außer den Tests importiert tracker-github.ts zur Laufzeit statisch (Typ-Importe zählen nicht).
  const src = fileURLToPath(new URL('.', import.meta.url));
  for (const f of readdirSync(src).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))) {
    assert.doesNotMatch(quelle(`./${f}`), /^import (?!type)[^;]* from '\.\/tracker-github\.ts'/m, f);
  }
  // Freigabe-Aktionen bei datei oder github; bei github derselbe Tracker wie im Kern (ytGithub), kein zweites githubTracker-Objekt.
  assert.match(main, /const aktionen = start\.tracker\.typ === 'datei' \|\| ytGithub\s*\?/);
  assert.equal(main.match(/githubTracker\(/g)?.length, 1);
  assert.match(main, /\{ tracker: ytGithub, lokal: ghModul\.lokalKonfig\(tracker, start\.worktrees\) \}/);
  // Laufzeit-Importe von tracker-github.ts: nur node:*, prozess.ts (nur node:*, für ohneToken) und tracker-datei.ts (Typ-Importe zählen nicht).
  assert.deepEqual([...quelle('./tracker-github.ts').matchAll(/^import (?!type)[^;]* from '([^']+)'/gm)].map((m) => m[1]).filter((m) => !m.startsWith('node:')), ['./prozess.ts', './tracker-datei.ts']);
  // YOUTRACK_TOKEN: bei YouTrack weiter Pflicht (früh am Text und genau nach ladeWorkflow), bei GitHub nicht.
  assert.match(main, /if \(!demoArgs && !vielleichtGithub && !process\.env\.YOUTRACK_TOKEN\) stirb\(OHNE_YT_TOKEN\);/);
  assert.match(main, /if \(tracker\?\.typ === 'youtrack' && !process\.env\.YOUTRACK_TOKEN\) stirb\(OHNE_YT_TOKEN\);/);
});

// Echter Importtest in einem eigenen Prozess (hier im Testprozess ist tracker-github.ts schon geladen): Ein Lade-Haken zählt jede aufgelöste
// Datei. Laden der Module des YouTrack-Betriebs (ohne main.ts, das startet den Dienst) zieht tracker-github.ts nicht nach.
test('Importgraph: doctor, status, dirigent, freigabe-aktion, youtrack, config laden tracker-github.ts nicht', () => {
  const code = `
    import { registerHooks } from 'node:module';
    const geladen = [];
    registerHooks({ resolve(s, c, n) { const r = n(s, c); geladen.push(r.url); return r; } });
    for (const m of ['doctor', 'status', 'dirigent', 'freigabe-aktion', 'youtrack', 'config']) await import(new URL('./' + m + '.ts', ${JSON.stringify(import.meta.url)}).href);
    console.log(JSON.stringify({ n: geladen.length, gh: geladen.filter((u) => u.endsWith('/tracker-github.ts')) }));`;
  const aus = JSON.parse(execFileSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', timeout: 60_000 }).trim().split('\n').pop()!);
  assert.ok(aus.n > 10, 'Haken hat nichts gesehen');
  assert.deepEqual(aus.gh, []);
});

test('GitHub-Tracker: volle Seite Vorgänger → 502, nie eine abgeschnittene Liste; nur gh-Optionen, die gh 2.45 (Ubuntu 24.04) kennt', async () => {
  const { wt, aufrufe, tr } = anlage(standard({ 1: Array.from({ length: 100 }, (_, i) => issue(i + 2, { state: 'closed' })) }));
  try {
    await assert.rejects(tr.starte(1, 'plan'), fehlerStatus(502, /unerwartete Antwort/));
    assert.ok(aufrufe.length > 0 && !aufrufe.flat().includes('--slurp'));
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('GitHub-Tracker neue(): Autor, Stand und Textanfang; vertraut nur OWNER/MEMBER, alles andere und Fehlendes fremd', async () => {
  const rollen = ['OWNER', 'MEMBER', 'COLLABORATOR', 'CONTRIBUTOR', 'NONE', 'owner', undefined, null];
  const { wt, tr } = anlage(() => [...rollen.map((r, i) => issue(i + 1, { author_association: r })),
    issue(20, { body: `${'😀'.repeat(299)}ab` }), issue(21, { body: 'x'.repeat(300) }), issue(22, { body: null, user: null, updated_at: undefined })]);
  try {
    const { issues } = await tr.neue();
    assert.deepEqual(issues.slice(0, rollen.length).map((i) => i.fremd), [false, false, true, true, true, true, true, true]);
    const [lang, genau, leer] = issues.slice(rollen.length);
    assert.deepEqual([lang.text, lang.gekuerzt], [`${'😀'.repeat(299)}a`, true]);
    assert.deepEqual([genau.text.length, genau.gekuerzt], [300, false]);
    assert.deepEqual([leer.text, leer.gekuerzt, leer.autor, leer.updated_at], ['', false, '', '']);
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('GitHub-Tracker starte: nur mit dem angezeigten Stand; fehlend, ungültig oder abweichend → 409, nichts gespeichert; gespeichert wird der gelesene Stand', async () => {
  let extra: object = {};
  const { wt, aufrufe, tr, echt, lk } = anlage((a) => (a[1] === 'repos/beispiel/repo/issues/1' ? issue(1, extra) : standard()(a)));
  const nein = fehlerStatus(409, /^Issue wurde seit der Anzeige geändert, bitte neu ansehen$/);
  try {
    for (const falsch of [undefined, null, '', 'gestern', 5, `${STAND}\n`, STAND.slice(0, 10)]) await assert.rejects(echt.starte(1, 'plan', falsch), nein, String(falsch));
    assert.equal(aufrufe.length, 0); // ohne gültigen Stand kein Abruf
    await assert.rejects(tr.starte(1, 'plan', '2026-01-02T03:04:04Z'), nein);
    extra = { updated_at: '2026-01-02T03:05:00Z', body: 'neu' };
    await assert.rejects(tr.starte(1, 'plan', STAND), nein);
    extra = { updated_at: undefined };
    await assert.rejects(tr.starte(1, 'plan', STAND), nein);
    assert.equal(existsSync(lk.datei), false);
    assert.equal(existsSync(join(githubOrdner(wt), 'repo')), false);
    extra = { updated_at: '2026-01-02T03:05:00Z', body: 'neu' };
    assert.deepEqual(await tr.starte(1, 'plan', '2026-01-02T03:05:00Z'), { id: 'GH-1' });
    assert.equal((await tr.staende(['GH-1']))[0].beschreibung, 'neu');
  } finally { rmSync(wt, { recursive: true, force: true }); }
});

test('GitHub-Tracker: Folgeticket anlegen (Issue, nicht gestartet) und suchen (eigenes Login, Kennung als letzte Zeile, keine PRs)', async () => {
  let antwort: () => unknown = () => ({ number: 12 });
  const { wt, aufrufe, tr } = anlage((a) => (a[1] === 'user' ? { login: 'chefin' } : antwort()));
  try {
    assert.equal(await tr.legeFolgeAn('GH-1', '@datei', '-f x\n#1'), 'GH-12');
    await tr.verknuepfe('GH-1', 'GH-12');
    assert.deepEqual(aufrufe, [['api', '-X', 'POST', 'repos/beispiel/repo/issues', '-f', 'title=@datei', '-f', 'body=-f x\n#1']]);
    assert.deepEqual(await tr.staende(['GH-12']), []);
    const da = [issue(20, { body: 'kenn: 1', user: { login: 'fremd' } }), issue(21, { body: 'kenn: 1', pull_request: {} }), issue(22, { body: 'kenn: 1\nmehr' }), issue(23, { body: null }), issue(24, { body: 'x\r\nkenn: 1\n' })];
    antwort = () => da;
    aufrufe.length = 0;
    assert.equal(await tr.sucheFolge('kenn: 1'), 'GH-24');
    assert.deepEqual(aufrufe, [['api', 'user'], ['api', 'repos/beispiel/repo/issues?state=all&creator=chefin&sort=created&direction=desc&per_page=100']]);
    assert.equal(await tr.sucheFolge('kenn: 2'), undefined);
    antwort = () => ({});
    await assert.rejects(tr.sucheFolge('kenn: 1'), /Liste erwartet/);
    // Nur die eigene 4xx-Meldung von gh heißt „sicher nicht angelegt“, nicht ein gleicher Text im Titel des abgebrochenen Aufrufs.
    for (const [text, sicher] of [
      ['gh api -X POST: gh: Validation Failed (HTTP 422)', true], ['gh api -X POST: gh: Resource not accessible (HTTP 403)\nmehr', true], ['gh api -X POST: gh: Bad Gateway (HTTP 502)', false],
      ['gh api -X POST: Command failed: gh api -X POST repos/x/issues -f title=gh: x (HTTP 422)', false], ['gh api -X POST: error connecting to api.github.com', false],
    ] as const) {
      antwort = () => { throw new Error(text); };
      await assert.rejects(tr.legeFolgeAn('GH-1', 't', 'x'), (err: any) => err.nichtAngelegt === sicher, text);
    }
    antwort = () => ({});
    await assert.rejects(tr.legeFolgeAn('GH-1', 't', 'x'), (err: any) => !err.nichtAngelegt);
  } finally { rmSync(wt, { recursive: true, force: true }); }
});
