// Demo-Befehl (Stufe 12, Commit 5b): Anlage, Weiterverwenden, Abbrüche, CLI-Prüfungen, Boot-Reihenfolge und Smoke über src/main.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brauche } from '../test/brauche.ts';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as warte } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { pruefeWorkflowText } from './config.ts';
import { demoCli, demoVorbereiten, demoWorkflowText, KENNZEICHEN, STANDARD_PORT } from './demo.ts';
import { schreibeUpdateAuftrag } from './update.ts';

const DIRIGENT_DIR = fileURLToPath(new URL('..', import.meta.url));
const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const bwrapDa = (() => { try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, encoding: 'utf8' }).trim();
const tmp = (name: string) => mkdtempSync(join(tmpdir(), `dirigent-demo-${name}-`));
const leise = async <R>(f: () => Promise<R>) => {
  const [l, e] = [console.log, console.error];
  const aus: string[] = [];
  console.log = console.error = (...x: unknown[]) => { aus.push(x.join(' ')); };
  try { return { r: await f(), aus: aus.join('\n') }; } finally { [console.log, console.error] = [l, e]; }
};

test('Anlage: Struktur, WORKFLOW gültig, origin nur das lokale Bare-Repo, Pfad mit Sonderzeichen, de und en', () => {
  const dir = tmp('anlage');
  try {
    for (const sprache of ['de', 'en'] as const) {
      const ordner = join(dir, `demo "${sprache}" ä \\ x`);
      const r = demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR, sprache });
      assert.equal(r.neu, true);
      assert.equal(r.claude, undefined);
      assert.deepEqual(readdirSync(ordner).sort(), [KENNZEICHEN, 'WORKFLOW.md', 'origin.git', 'repo', 'tickets.json']);
      const { e, prompt } = pruefeWorkflowText(readFileSync(r.workflow, 'utf8'));
      assert.equal(e.repo, join(ordner, 'repo'));
      assert.equal(e.worktrees, join(ordner, 'wt'));
      assert.equal(e.tracker.typ === 'datei' && e.tracker.datei, join(ordner, 'tickets.json'));
      assert.equal(e.tracker.projekt, 'DEMO');
      assert.deepEqual([e.port, e.sprache, e.isolation, e.max_parallel, e.max_bau, e.aufbau], [STANDARD_PORT, sprache, 'streng', 2, 1, 'true']);
      assert.deepEqual(e.isolation_pfade, [join(ordner, 'origin.git')]);
      assert.deepEqual(e.freigabe_logins, ['demo']);
      assert.deepEqual(e.zweitmeinung.pruefer, []);
      assert.equal(e.staging?.aktiv ?? false, false);
      assert.equal(e.update?.aktiv ?? false, false);
      assert.equal(e.benachrichtigung?.webhook_url, undefined);
      const text = readFileSync(r.workflow, 'utf8');
      assert.doesNotMatch(text, /gh pr|"pr"|@SKRIPT@/);
      assert.match(text, sprache === 'de' ? /## Ablauf/ : /## Steps/);
      assert.ok(prompt);
      const repo = join(ordner, 'repo');
      assert.equal(git(repo, 'remote', 'get-url', 'origin'), join(ordner, 'origin.git'));
      assert.equal(git(repo, 'remote'), 'origin');
      assert.equal(git(join(ordner, 'origin.git'), 'rev-parse', 'main'), git(repo, 'rev-parse', 'HEAD'));
      execFileSync(process.execPath, ['--test'], { cwd: repo, stdio: 'ignore' });
      const tickets = JSON.parse(readFileSync(join(ordner, 'tickets.json'), 'utf8'));
      assert.deepEqual(tickets.map((t: { id: string; agent: string }) => `${t.id} ${t.agent}`), ['DEMO-1 plan', 'DEMO-2 auto']);
    }
    // --trocken liefert den claude-Ersatz; --port beim Weiterverwenden ändert die WORKFLOW nicht (gilt nur für den Start).
    const ordner = join(dir, 'demo "de" ä \\ x');
    const r = demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR, trocken: true, port: 8799 });
    assert.equal(r.neu, false);
    assert.match(r.claude![1], /bin\/demo-claude\.mjs$/);
    assert.equal(pruefeWorkflowText(readFileSync(r.workflow, 'utf8')).e.port, STANDARD_PORT);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Weiterverwenden nur als Demo-Anlage: fremder Ordner, fehlendes Kennzeichen, fremdes origin, Pfade außerhalb → Abbruch ohne Änderung', () => {
  const dir = tmp('fremd');
  const stand = (o: string) => JSON.stringify(readdirSync(o, { recursive: true }).map(String).sort());
  try {
    // Fremder, nicht leerer Ordner.
    const fremd = join(dir, 'fremd');
    mkdirSync(fremd);
    writeFileSync(join(fremd, 'wichtig.txt'), 'bleibt');
    assert.throws(() => demoVorbereiten({ ordner: fremd, dirigentDir: DIRIGENT_DIR }), /keine Demo-Anlage .*nichts geändert/);
    assert.deepEqual(readdirSync(fremd), ['wichtig.txt']);
    assert.equal(readFileSync(join(fremd, 'wichtig.txt'), 'utf8'), 'bleibt');
    // Anlage, dann Weiterverwenden ändert nichts.
    const ordner = join(dir, 'demo');
    demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR });
    const wf = readFileSync(join(ordner, 'WORKFLOW.md'), 'utf8');
    const vorher = stand(ordner);
    assert.equal(demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR, port: STANDARD_PORT }).neu, false);
    assert.equal(readFileSync(join(ordner, 'WORKFLOW.md'), 'utf8'), wf);
    assert.equal(stand(ordner), vorher);
    // origin umgebogen (fetch oder push) → Abbruch.
    const repo = join(ordner, 'repo');
    git(repo, 'remote', 'set-url', '--push', 'origin', join(dir, 'anderswo.git'));
    assert.throws(() => demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR }), /origin des Demo-Repos zeigt nicht/);
    git(repo, 'remote', 'set-url', '--push', 'origin', join(ordner, 'origin.git'));
    git(repo, 'remote', 'set-url', 'origin', 'https://example.invalid/x.git');
    assert.throws(() => demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR }), /origin des Demo-Repos zeigt nicht/);
    git(repo, 'remote', 'set-url', 'origin', join(ordner, 'origin.git'));
    // Zweite Push-URL nach außen neben der lokalen → Abbruch (git pusht an alle).
    git(repo, 'remote', 'set-url', '--add', '--push', 'origin', join(ordner, 'origin.git'));
    git(repo, 'remote', 'set-url', '--add', '--push', 'origin', join(dir, 'anderswo.git'));
    assert.throws(() => demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR }), /origin des Demo-Repos zeigt nicht/);
    git(repo, 'config', '--unset-all', 'remote.origin.pushurl');
    // Nutzer-Konfiguration leitet origin um (insteadOf) → Abbruch: geprüft wird mit denselben Einstellungen wie im Betrieb.
    const gc = join(dir, 'gitconfig');
    writeFileSync(gc, `[url "https://example.invalid/"]\n\tinsteadOf = ${ordner}/\n`);
    const vorherGc = process.env.GIT_CONFIG_GLOBAL;
    process.env.GIT_CONFIG_GLOBAL = gc;
    try {
      assert.throws(() => demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR }), /origin des Demo-Repos zeigt nicht/);
      // Dasselbe bei einer Erst-Anlage: Abbruch, und die halbe Anlage ist wieder weg.
      const frisch = join(dir, 'frisch');
      writeFileSync(gc, `[url "https://example.invalid/"]\n\tinsteadOf = ${frisch}/\n`);
      assert.throws(() => demoVorbereiten({ ordner: frisch, dirigentDir: DIRIGENT_DIR }), /origin des Demo-Repos zeigt nicht/);
      assert.equal(existsSync(frisch), false);
    } finally {
      if (vorherGc === undefined) delete process.env.GIT_CONFIG_GLOBAL; else process.env.GIT_CONFIG_GLOBAL = vorherGc;
    }
    // wt bzw. tickets.json als Symlink nach außen → Abbruch, das Ziel bleibt unberührt.
    symlinkSync(fremd, join(ordner, 'wt'));
    assert.throws(() => demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR }), /wt ist kein Ordner/);
    rmSync(join(ordner, 'wt'));
    renameSync(join(ordner, 'tickets.json'), join(dir, 'tickets-echt.json'));
    symlinkSync(join(dir, 'tickets-echt.json'), join(ordner, 'tickets.json'));
    assert.throws(() => demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR }), /tickets\.json fehlt oder ist ein Symlink/);
    rmSync(join(ordner, 'tickets.json'));
    renameSync(join(dir, 'tickets-echt.json'), join(ordner, 'tickets.json'));
    assert.deepEqual(readdirSync(fremd), ['wichtig.txt']);
    assert.equal(demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR }).neu, false);
    // repo in der WORKFLOW zeigt hinaus → Abbruch; Datei bleibt.
    writeFileSync(join(ordner, 'WORKFLOW.md'), wf.replace(JSON.stringify(repo), JSON.stringify(fremd)));
    assert.throws(() => demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR }), /aus dem Demo-Ordner heraus/);
    // Andere Hülle als „streng“ → Abbruch (dort lägen tickets/ und wt/.dirigent für die Session offen).
    writeFileSync(join(ordner, 'WORKFLOW.md'), wf.replace('isolation = "streng"', 'isolation = "docker-sperre"'));
    assert.throws(() => demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR }), /isolation ist nicht "streng"/);
    writeFileSync(join(ordner, 'WORKFLOW.md'), wf);
    // Ohne Kennzeichen → Abbruch.
    rmSync(join(ordner, KENNZEICHEN));
    assert.throws(() => demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR }), /keine Demo-Anlage/);
    // --ordner im dirigent-Ordner → Abbruch, nichts angelegt.
    const innen = join(dir, 'dg', 'demo');
    mkdirSync(join(dir, 'dg'));
    assert.throws(() => demoVorbereiten({ ordner: innen, dirigentDir: join(dir, 'dg') }), /liegt im dirigent-Ordner/);
    assert.equal(existsSync(innen), false);
    assert.throws(() => demoVorbereiten({ ordner: join(DIRIGENT_DIR, 'x-demo'), dirigentDir: DIRIGENT_DIR }), /liegt im dirigent-Ordner/);
    // Eine Datei statt Ordner → Abbruch.
    assert.throws(() => demoVorbereiten({ ordner: join(fremd, 'wichtig.txt'), dirigentDir: DIRIGENT_DIR }), /kein Ordner/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI: Port, Sprache und Aufruf geprüft; `demo ok` nur bei offener Plan-Freigabe', async () => {
  const dir = tmp('cli');
  try {
    const ordner = join(dir, 'demo');
    const cli = (...a: string[]) => leise(() => demoCli(a, { ordner, dirigentDir: DIRIGENT_DIR }));
    for (const p of ['0', '65536', 'abc', '80.5', '']) assert.equal((await cli('--port', p)).r, 1, p);
    assert.match((await cli('--port', '0')).aus, /--port: ganze Zahl/);
    assert.equal((await cli('--sprache', 'fr')).r, 1);
    assert.equal((await cli('--unbekannt')).r, 2);
    assert.equal((await cli('weg')).r, 2);
    assert.equal((await cli('ok')).r, 2);
    assert.equal(existsSync(ordner), false, 'bei Fehlern nichts angelegt');
    const { r } = await cli('--port', '8798', '--sprache', 'en', '--trocken');
    assert.equal(typeof r === 'object' && r.workflow, join(ordner, 'WORKFLOW.md'));
    assert.match(typeof r === 'object' ? r.hinweis : '', /status page http:\/\/127\.0\.0\.1:8798\/.*\nApprovals .*schluessel-link ".*\/demo\/WORKFLOW\.md" and open the link\.\n.*demo ok DEMO-1/);
    // Weiterverwenden mit anderem --port: der Link aus schluessel-link trägt den Port der WORKFLOW, der Hinweis sagt das.
    const r2 = (await cli('--port', '8797')).r;
    assert.match(typeof r2 === 'object' ? r2.hinweis : '', /replace port 8798 with 8797 in the link/);
    // DEMO-1 wartet noch nicht auf eine Freigabe: Exit 1, nichts geschrieben.
    const ok = await cli('ok', 'DEMO-1');
    assert.equal(ok.r, 1);
    assert.match(ok.aus, /wartet nicht auf eine Plan-Freigabe/);
    assert.equal(existsSync(join(ordner, 'tickets', 'DEMO-1.jsonl')), false);
    assert.match((await cli('ok', 'DEMO-9')).aus, /steht nicht in/);
    // Wiederverwenden: `demo` mit einem fremden Ordner bricht ab.
    assert.equal((await leise(() => demoCli([], { ordner: DIRIGENT_DIR, dirigentDir: DIRIGENT_DIR }))).r, 1);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('demoWorkflowText geht für beide Sprachen durch pruefeWorkflowText', () => {
  for (const s of ['de', 'en'] as const) {
    const wf = demoWorkflowText('/x/y', 1234, s, "/a b/d'x");
    assert.equal(pruefeWorkflowText(wf).e.port, 1234);
    // Ohne den Aufruf fehlt der Zweitmeinung die Zeile plan-sha256, und jedes Ticket der Demo mit Modell hält an.
    assert.ok(wf.includes("`'/a b/d'\\''x/bin/zweitmeinung.sh' \"$DIRIGENT_ABLAGE\"`"), wf);
    assert.match(wf, /plan-sha256/);
  }
});

// Die Demo fasst das (mit dem echten Dienst geteilte) dirigent-Verzeichnis nie an, im Verhalten belegt: eine Installation nur mit
// main.ts und den Boot-Modulen (kein demo.ts, kein node_modules) und einer unterbrochenen Update-Transaktion im Demo-Ordner.
// `demo` und `demo ok` rollen NICHT zurück (HEAD, node_modules und Transaktionsdatei bleiben) und scheitern am fehlenden demo.ts.
test('Demo-Start und `demo ok` überspringen die Update-Recovery: kein Rollback des dirigent-Verzeichnisses', () => {
  const dir = tmp('boot');
  try {
    const g = (cwd: string, ...a: string[]) => git(cwd, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a);
    const boot = join(dir, 'install');
    mkdirSync(join(boot, 'src'), { recursive: true });
    for (const f of ['main.ts', 'update-bootstrap.ts', 'bereinige.ts', 'limit.ts', 'prozess.ts']) copyFileSync(fileURLToPath(new URL(`./${f}`, import.meta.url)), join(boot, 'src', f));
    writeFileSync(join(boot, 'package.json'), '{"name":"boot","type":"module"}\n');
    writeFileSync(join(boot, '.gitignore'), 'node_modules\n');
    for (const befehl of [[], ['ok', 'DEMO-1']]) {
      writeFileSync(join(boot, 'marker.txt'), 'alt\n');
      if (!existsSync(join(boot, '.git'))) g(boot, 'init', '-q', '-b', 'main');
      g(boot, 'add', '.');
      g(boot, 'commit', '-qm', 'alt', '--allow-empty');
      const alt = g(boot, 'rev-parse', 'HEAD');
      writeFileSync(join(boot, 'marker.txt'), `neu ${befehl.length}\n`);
      g(boot, 'commit', '-qam', 'neu');
      const ordner = join(dir, `demo ${befehl.length}`);
      const wt = join(ordner, 'wt');
      mkdirSync(join(wt, '.dirigent'), { recursive: true });
      writeFileSync(join(ordner, 'WORKFLOW.md'), `worktrees = ${JSON.stringify(wt)}\n---\nPrompt\n`);
      const rb = join(dir, `rb ${befehl.length}`);
      mkdirSync(rb);
      writeFileSync(join(rb, 'back.txt'), 'ok\n');
      rmSync(join(boot, 'node_modules'), { recursive: true, force: true });
      const neu = g(boot, 'rev-parse', 'HEAD');
      schreibeUpdateAuftrag(join(wt, '.dirigent', 'update-transaktion.json'), {
        altSha: alt, zielSha: neu, rollbackNodeModules: rb, begonnenAm: new Date().toISOString(),
      } as unknown as Parameters<typeof schreibeUpdateAuftrag>[1]);
      const r = spawnSync(process.execPath, [join(boot, 'src', 'main.ts'), 'demo', ...befehl, '--ordner', ordner], {
        cwd: boot, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir }, encoding: 'utf8', timeout: 30_000,
      });
      assert.notEqual(r.status, 0, r.stdout);
      assert.doesNotMatch(r.stdout, /zurückgerollt/, befehl.join(' '));
      assert.match(r.stderr, /demo\.ts/);
      assert.doesNotMatch(r.stderr, /YOUTRACK_TOKEN/);
      assert.equal(g(boot, 'rev-parse', 'HEAD'), neu);
      assert.equal(existsSync(join(boot, 'node_modules')), false);
      assert.equal(existsSync(join(wt, '.dirigent', 'update-transaktion.json')), true);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

const freierPort = () => new Promise<number>((ok, nein) => {
  const s = createServer().once('error', nein).listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); });
});

// Smoke über src/main.ts mit echtem Takt (5 s), echter Hülle und dem Trockenlauf-Skript; ohne YOUTRACK_TOKEN. Freier Port vom System
// (Ephemeral-Bereich, nie 8741), eigener Ordner: stört weder den echten Dienst noch parallel laufende Tests.
// Der ganze Ablauf bis „In Review“ läuft im Prozess in demo-kern.test.ts; über die CLI mit 5-s-Takt ist er ein Handschritt (docs/referenz.de.md „Ausprobieren ohne YouTrack/GitHub“).
test('Smoke: `demo --trocken` über main.ts: Status-Seite, kein Update-Weg, Sperre gegen zweiten Start, SIGUSR2 nur Drain → Exit 0', { skip: brauche('bwrap fehlt', bwrapDa), timeout: 90_000 }, async () => {
  const dir = tmp('smoke');
  const ordner = join(dir, 'demo');
  const port = await freierPort();
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'YOUTRACK_TOKEN'));
  const kind = spawn(process.execPath, [MAIN, 'demo', '--trocken', '--ordner', ordner, '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let aus = '';
  kind.stdout.on('data', (b) => { aus += b; });
  kind.stderr.on('data', (b) => { aus += b; });
  const ende = new Promise<number | null>((ok) => kind.once('exit', (c) => ok(c)));
  const stand = async () => { try { return await (await fetch(`http://127.0.0.1:${port}/stand.json`)).json(); } catch { return null; } };
  const bis = async (f: (s: Awaited<ReturnType<typeof stand>>) => boolean) => {
    for (let i = 0; i < 160; i++) { const s = await stand(); if (f(s)) return s; await warte(250); }
    assert.fail(`nicht erreicht; Ausgabe:\n${aus}`);
  };
  try {
    const s0 = await bis((s) => s !== null);
    assert.equal(s0.dirigent.demo, true);
    assert.equal(s0.dirigent.tracker_typ, 'datei');
    for (const weg of ['pruefen', 'starten']) assert.equal((await fetch(`http://127.0.0.1:${port}/api/update/${weg}`, { method: 'POST' })).status, 404, weg);
    // Zweiter Start auf denselben Ordner, während der erste läuft: Sperrfehler.
    const zweit = spawnSync(process.execPath, [MAIN, 'demo', '--trocken', '--ordner', ordner, '--port', String(port)], { env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(zweit.status, 1);
    assert.match(zweit.stderr, /läuft bereits/);
    // Zweiter Start mit anderem --port scheitert genauso und ändert die WORKFLOW der laufenden Demo nicht.
    const wf = readFileSync(join(ordner, 'WORKFLOW.md'), 'utf8');
    const dritt = spawnSync(process.execPath, [MAIN, 'demo', '--trocken', '--ordner', ordner, '--port', String(await freierPort())], { env, encoding: 'utf8', timeout: 30_000 });
    assert.equal(dritt.status, 1);
    assert.equal(readFileSync(join(ordner, 'WORKFLOW.md'), 'utf8'), wf);
    // SIGUSR2 ist in der Demo nur Drain: ein liegender Update-Auftrag wird nicht angenommen und bleibt unberührt.
    const auftrag = join(ordner, 'wt', '.dirigent', 'update-auftrag.json');
    writeFileSync(auftrag, '{"zielSha":"0000000000000000000000000000000000000000"}\n');
    kind.kill('SIGUSR2');
    assert.equal(await ende, 0, aus);
    assert.doesNotMatch(aus, /Update-Auftrag|Selbstprüfung/);
    assert.equal(readFileSync(auftrag, 'utf8'), '{"zielSha":"0000000000000000000000000000000000000000"}\n');
    assert.match(aus, /demo ok DEMO-1/);
  } finally {
    if (kind.exitCode === null) { kind.kill('SIGKILL'); await ende; }
    rmSync(dir, { recursive: true, force: true });
  }
});

// Echter Dienststart (Demo-Instanz über main.ts) mit unbrauchbarem Schlüssel: am Ziel liegt ein Ordner, das Zustandsverzeichnis bleibt
// beschreibbar. Der Start darf daran nie scheitern; gesperrt bleibt nur /api/.
test('Start mit unbrauchbarem Schlüssel: Dienst läuft, / und /stand.json 200, /api/ 403 mit code schluessel, Warnung im Log', { skip: brauche('bwrap fehlt', bwrapDa), timeout: 90_000 }, async () => {
  const dir = tmp('schluessel');
  const ordner = join(dir, 'demo');
  const port = await freierPort();
  demoVorbereiten({ ordner, dirigentDir: DIRIGENT_DIR, port, trocken: true });
  mkdirSync(join(ordner, 'wt', '.dirigent', 'schluessel'), { recursive: true });
  const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => k !== 'YOUTRACK_TOKEN'));
  const kind = spawn(process.execPath, [MAIN, 'demo', '--trocken', '--ordner', ordner, '--port', String(port)], { env, stdio: ['ignore', 'pipe', 'pipe'] });
  let aus = '';
  kind.stdout.on('data', (b) => { aus += b; });
  kind.stderr.on('data', (b) => { aus += b; });
  const ende = new Promise<number | null>((ok) => kind.once('exit', (c) => ok(c)));
  const basis = `http://127.0.0.1:${port}`;
  try {
    let seite: Response | undefined;
    for (let i = 0; i < 160 && !seite; i++) { try { seite = await fetch(`${basis}/`); } catch { await warte(250); } }
    assert.ok(seite, `Status-Seite nicht erreicht; Ausgabe:\n${aus}`);
    assert.equal(seite.status, 200);
    const token = /name="dirigent-token" content="([^"]+)"/.exec(await seite.text())?.[1] ?? '';
    assert.ok(token);
    assert.equal((await fetch(`${basis}/stand.json`)).status, 200);
    for (const weg of ['/api/einstellungen', '/api/modelle']) {
      const r = await fetch(`${basis}${weg}`, { headers: { 'X-Dirigent-Token': token, 'X-Dirigent-Schluessel': 'a'.repeat(64) } });
      assert.equal(r.status, 403, weg);
      assert.equal((await r.json()).code, 'schluessel', weg);
    }
    assert.match(aus, /Warnung: Schlüssel der Status-Seite nicht nutzbar/);
    kind.kill('SIGUSR2');
    assert.equal(await ende, 0, aus);
  } finally {
    if (kind.exitCode === null) { kind.kill('SIGKILL'); await ende; }
    rmSync(dir, { recursive: true, force: true });
  }
});
