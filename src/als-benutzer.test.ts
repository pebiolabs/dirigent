import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brauche } from '../test/brauche.ts';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, readlinkSync, readdirSync, realpathSync, renameSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as warte } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { pruefeWorkflowText, type Einstellungen } from './config.ts';
import { alsA, bereich, entferneExport, gitA, gitAAufruf, helfer, httpsUrl, laufAlsA, laufAlsABytes, legeCodeAb, nodeProbe, nodeVon, pnpmDesDienstes, pruefeCgroup, raeumeCodeAuf, scopeSperre, scopesA, spiegele, spiegelUrl, stoppeScopeA, systemProgramm, teileEnv } from './als-benutzer.ts';
import { alsBenutzerAusKopf, stoppeScopesCli } from './stoppe-scopes.ts';
import { ablageZugriff, agentWorktrees, eigeneTickets, entschlacke, exportVon, geaendertA, gibtEs, klonStand, inHuelle, pfade, raeumeAb, richteEin, spiegleZustand } from './arbeitsplatz.ts';
import { createHash } from 'node:crypto';
import { huelle, pruefeDockerSperre, scopeArgs, starteLauf } from './lauf.ts';
import { merkeTokenNamen } from './prozess.ts';
import { WORKFLOW } from '../test/konfig.ts';
import { auszugVon, codeReview } from './arbeitsplatz.ts';
import * as klon from './klon.ts';
import { pruefeReviewJson, reviewMarkdown, reviewStatistik } from './pruefer.ts';
import { modellAngebot } from './modelle.ts';

// Ohne freigebbare_workflows der Test-Konfig: mit als_benutzer abgewiesen (Stufe 1, der Session-Benutzer hat keinen GitHub-Zugang).
const mitAls = (zeilen: string, isolation = 'streng') => WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('isolation = "docker-sperre"', `isolation = "${isolation}"\n${zeilen}`);
const pruefe = (zeilen: string, isolation?: string) => () => pruefeWorkflowText(mitAls(zeilen, isolation));

test('session_benutzer: alter und neuer Name ergeben dieselben Einstellungen, beide gleich ok, verschieden → Fehler (DE/EN), ohne Schlüssel unverändert', () => {
  const rest = '\nagent_bereich = "/srv/dirigent"\npruefung = "npm test"';
  const alt = pruefe(`als_benutzer = "agent"${rest}`)().e;
  assert.equal(alt.als_benutzer, 'agent');
  assert.deepEqual(pruefe(`session_benutzer = "agent"${rest}`)().e, alt);
  assert.deepEqual(pruefe(`session_benutzer = "agent"\nals_benutzer = "agent"${rest}`)().e, alt);
  const beide = mitAls('als_benutzer = "agent"\nsession_benutzer = "anderer"');
  assert.throws(() => pruefeWorkflowText(beide), /session_benutzer und als_benutzer .* verschieden/);
  assert.throws(() => pruefeWorkflowText(beide.replace('sprache = "de"', 'sprache = "en"')), /session_benutzer and als_benutzer .* differ/);
  // Die Prüfungen gelten auch für den neuen Namen.
  assert.throws(pruefe('session_benutzer = ""'), /session_benutzer fehlt oder ist ungültig/);
  assert.throws(pruefe('session_benutzer = "root"'), /darf nicht root/);
  assert.throws(pruefe('session_benutzer = "agent"', 'docker-sperre'), /nur mit isolation = "streng"/);
  const ohne = pruefeWorkflowText(WORKFLOW).e;
  assert.ok(!('als_benutzer' in ohne) && !('session_benutzer' in ohne));
});

test('als_benutzer: ohne Schlüssel unverändert, sonst alle Ablehnungen; gültige Werte kommen an (Sperre aufgehoben)', () => {
  assert.equal(pruefeWorkflowText(WORKFLOW).e.als_benutzer, undefined);
  assert.equal(pruefeWorkflowText(mitAls('', 'docker-sperre')).e.isolation, 'docker-sperre');
  for (const n of ['Agent', '-agent', '1agent', 'a'.repeat(33), 'a b', '']) assert.throws(pruefe(`als_benutzer = "${n}"`), /session_benutzer fehlt oder ist ungültig/, n);
  assert.throws(pruefe('als_benutzer = 5'), /session_benutzer fehlt oder ist ungültig/);
  for (const n of ['root', 'all', userInfo().username]) assert.throws(pruefe(`als_benutzer = "${n}"`), /darf nicht/, n);
  assert.throws(pruefe('als_benutzer = "agent"', 'docker-sperre'), /nur mit isolation = "streng"/);
  assert.throws(pruefe('agent_bereich = "/var/lib/dirigent"'), /nur zusammen mit session_benutzer/);
  for (const b of ['relativ', '/', '/var/lib/../x', '/var/lib/dirigent/', '//var/x']) assert.throws(pruefe(`als_benutzer = "agent"\nagent_bereich = "${b}"`), /agent_bereich fehlt oder ist ungültig/, b);
  for (const b of ['/pfad/zu/worktrees', '/pfad/zu/worktrees/x', '/pfad', '/pfad/zu/repo/a', homedir(), join(homedir(), 'x')]) {
    assert.throws(pruefe(`als_benutzer = "agent"\nagent_bereich = "${b}"`), /überlappt/, b);
  }
  const tmp = mkdtempSync(join(tmpdir(), 'dirigent-als-'));
  symlinkSync(tmp, `${tmp}-link`);
  assert.throws(pruefe(`als_benutzer = "agent"\nagent_bereich = "${tmp}-link"`), /Symlink/);
  // Bereich existiert noch nicht, ein Elternordner ist ein Symlink: abgewiesen; ebenso ein Symlink ohne Ziel.
  assert.throws(pruefe(`als_benutzer = "agent"\nagent_bereich = "${tmp}-link/neu/bereich"`), /Symlink/);
  symlinkSync(join(tmp, 'fehlt'), join(tmp, 'kaputt'));
  assert.throws(pruefe(`als_benutzer = "agent"\nagent_bereich = "${tmp}/kaputt/bereich"`), /Symlink ohne Ziel/);
  // Überlappung über den echten Pfad: worktrees über einen Symlink, der in den Bereich zeigt.
  mkdirSync(join(tmp, 'bereich/wt'), { recursive: true });
  symlinkSync(join(tmp, 'bereich/wt'), join(tmp, 'wt-link'));
  assert.throws(() => pruefeWorkflowText(mitAls(`als_benutzer = "agent"\nagent_bereich = "${tmp}/bereich"`).replace('worktrees = "/pfad/zu/worktrees"', `worktrees = "${tmp}/wt-link"`)), /überlappt mit worktrees/);
  assert.equal(pruefe(`als_benutzer = "agent"\nagent_bereich = "${tmp}/bereich"`)().e.agent_bereich, `${tmp}/bereich`);
  rmSync(`${tmp}-link`);
  rmSync(tmp, { recursive: true });
  // Gültig (Sperre aus S1–S4 aufgehoben): Benutzer und Bereich kommen unverändert in den Einstellungen an, ohne Bereich die Vorgabe beim Lesen.
  const ok = pruefe('als_benutzer = "agent"')().e;
  assert.deepEqual([ok.als_benutzer, ok.agent_bereich, bereich(ok).agent], ['agent', undefined, '/var/lib/dirigent/agent']);
  assert.equal(pruefe('als_benutzer = "agent"\nagent_bereich = "/srv/dirigent"')().e.agent_bereich, '/srv/dirigent');
  // Stufe 1: freigebbare_workflows braucht gh in der Session, die als A keinen GitHub-Zugang hat: abgewiesen (DE/EN); leer oder ohne als_benutzer wie bisher.
  assert.throws(pruefe('als_benutzer = "agent"\nfreigebbare_workflows = ["scan.yml"]'), /freigebbare_workflows geht nicht mit session_benutzer \(der Session-Benutzer hat keinen GitHub-Zugang\)/);
  assert.throws(() => pruefeWorkflowText(mitAls('als_benutzer = "agent"\nfreigebbare_workflows = ["scan.yml"]').replace('sprache = "de"', 'sprache = "en"')), /freigebbare_workflows does not work with session_benutzer/);
  assert.equal(pruefe('als_benutzer = "agent"\nfreigebbare_workflows = []')().e.als_benutzer, 'agent');
  assert.deepEqual(pruefe('freigebbare_workflows = ["scan.yml"]')().e.freigebbare_workflows, ['scan.yml']);
});

// Als A dient hier der eigene Benutzer (id -u geht); ausgeführt wird nichts.
const ich = userInfo().username;
const E = (b: string) => ({ als_benutzer: ich, agent_bereich: b, tracker: { projekt: 'PROJ' } }) as unknown as Einstellungen;

test('alsA: sudo + env -i mit Positivliste, verbotene Variablen abgewiesen, Geheimnis nur über stdin', () => {
  const e = E('/srv/d');
  const a = alsA(e, '/usr/bin/id', ['-u'], { env: { DIRIGENT_X: '1' }, cwd: '/srv/d/agent' });
  const uid = process.getuid!();
  assert.equal(a.befehl, '/usr/bin/sudo');
  assert.equal(a.cwd, '/');
  assert.deepEqual(a.args, [
    '-n', '-H', '-u', ich, '--', '/usr/bin/env', '-i', '--chdir=/srv/d/agent',
    'HOME=/srv/d/agent', `USER=${ich}`, `LOGNAME=${ich}`,
    `PATH=/srv/d/code/node-${process.version}/bin:/srv/d/code/aktuell/bin:/srv/d/code/pnpm/bin:/usr/local/bin:/usr/bin:/bin:/srv/d/agent/.local/bin`,
    `LANG=${process.env.LANG || 'C.UTF-8'}`, `XDG_RUNTIME_DIR=/run/user/${uid}`, `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${uid}/bus`,
    'DIRIGENT_X=1', '/usr/bin/id', '-u',
  ]);
  assert.equal(a.stdin, undefined);
  merkeTokenNamen(['ROLLEN_SCHLUESSEL_TEST']);
  for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'YOUTRACK_TOKEN', 'YOUTRACK_X', 'SSH_AUTH_SOCK', 'DIRIGENT_WEBHOOK_TOKEN', 'DIRIGENT_LOKAL_KEY', 'ROLLEN_SCHLUESSEL_TEST', 'HOME', 'PATH', 'A-B',
    'NODE_OPTIONS', 'LD_PRELOAD', 'LD_LIBRARY_PATH', 'AWS_SECRET_ACCESS_KEY', 'ANTHROPIC_API_KEY', 'BELIEBIG', 'dirigent_klein', 'DIRIGENT_']) {
    assert.throws(() => alsA(e, 'x', [], { env: { [k]: 'v' } }), /nicht erlaubt/, k);
  }
  assert.deepEqual(alsA(e, 'x', [], { env: { CLAUDE_CODE_EFFORT_LEVEL: 'high', DIRIGENT_SPUREN: '/e' } }).args.slice(-3), ['CLAUDE_CODE_EFFORT_LEVEL=high', 'DIRIGENT_SPUREN=/e', 'x']);
  for (const k of ['GH_TOKEN', 'YOUTRACK_TOKEN', 'SSH_AUTH_SOCK', 'HOME', 'NODE_OPTIONS', 'LD_PRELOAD', 'BASH_ENV']) assert.throws(() => alsA(e, 'x', [], { geheim: { [k]: 'v' } }), /nicht erlaubt/, k);
  for (const b of ['A=B', '-x', '']) assert.throws(() => alsA(e, b, []), /ungültig/, b);
  const g = alsA(e, '/usr/bin/claude', ['-p'], { geheim: { DIRIGENT_LOKAL_KEY: 'sehr-geheim', ROLLEN_SCHLUESSEL_TEST: 'auch' }, stdin: 'prompt' });
  assert.ok(!g.args.join(' ').includes('geheim') && !g.args.join(' ').includes('auch'));
  assert.deepEqual(g.args.slice(-4), [nodeVon(e), '/srv/d/code/aktuell/src/agent-start.ts', '/usr/bin/claude', '-p']);
  assert.equal(String(g.stdin), '{"DIRIGENT_LOKAL_KEY":"sehr-geheim","ROLLEN_SCHLUESSEL_TEST":"auch"}\nprompt');
  assert.throws(() => alsA({ agent_bereich: '/srv/d' }, 'x', []), /session_benutzer fehlt/);
  assert.deepEqual(bereich({}), { agent: '/var/lib/dirigent/agent', code: '/var/lib/dirigent/code', export: '/var/lib/dirigent/export', spiegel: '/var/lib/dirigent/spiegel.git' });
});

// Helfer direkt als eigener Benutzer mit HOME = Wurzel: prüft die Pfadgrenze ohne sudo.
const HELFER = fileURLToPath(new URL('./agent-helfer.ts', import.meta.url));
const rufe = (home: string, args: string[], stdin = '') => {
  const r = spawnSync(process.execPath, [HELFER, ...args], { env: { HOME: home }, input: stdin, encoding: 'utf8' });
  return { code: r.status, json: JSON.parse(r.stdout) as Record<string, unknown> };
};

test('agent-helfer: nur unter HOME, kein Symlink nach außen, kein .., Grenzen', () => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-helfer-')));
  const agent = join(t, 'agent');
  mkdirSync(agent);
  writeFileSync(join(t, 'draussen'), 'geheim');
  symlinkSync(join(t, 'draussen'), join(agent, 'link'));
  symlinkSync(t, join(agent, 'ordnerlink'));
  assert.deepEqual(rufe(agent, ['mkdir', join(agent, 'a/b')]), { code: 0, json: { ok: true } });
  assert.deepEqual(rufe(agent, ['schreibe', join(agent, 'a/b/f')], 'hallo'), { code: 0, json: { ok: true } });
  assert.equal(Buffer.from(String(rufe(agent, ['lies', join(agent, 'a/b/f'), '100']).json.inhalt), 'base64').toString(), 'hallo');
  assert.match(String(rufe(agent, ['hash', join(agent, 'a/b/f'), '100']).json.hash), /^[0-9a-f]{64}$/);
  assert.equal(rufe(agent, ['hash', join(agent, 'fehlt'), '100']).json.hash, '-');
  assert.deepEqual(rufe(agent, ['liste', join(agent, 'a/b')]).json, { eintraege: [{ name: 'f', typ: 'datei', mtime: lstatSync(join(agent, 'a/b/f')).mtimeMs }] });
  assert.deepEqual(rufe(agent, ['liste', join(agent, 'fehlt/auch')]).json, { eintraege: [] });
  assert.match(String(rufe(agent, ['lies', join(agent, 'a/b/f'), '3']).json.fehler), /größer als 3/);
  // hash bis 64 MB (Lockfile), lies weiter höchstens 32 MiB.
  assert.match(String(rufe(agent, ['hash', join(agent, 'a/b/f'), '64000000']).json.hash), /^[0-9a-f]{64}$/);
  assert.match(String(rufe(agent, ['lies', join(agent, 'a/b/f'), '64000000']).json.fehler), /Grenze/);
  // verschiebe: beide Pfade unter HOME, ein Link wird selbst umbenannt.
  assert.deepEqual(rufe(agent, ['verschiebe', join(agent, 'a/b/f'), join(agent, 'a/b/g')]).json, { ok: true });
  assert.deepEqual(rufe(agent, ['verschiebe', join(agent, 'a/b/g'), join(agent, 'a/b/f')]).json, { ok: true });
  assert.match(String(rufe(agent, ['verschiebe', join(agent, 'a/b/f'), join(t, 'raus')]).json.fehler), /außerhalb/);
  assert.match(String(rufe(agent, ['verschiebe', join(agent, 'a/b/f')]).json.fehler), /Ziel fehlt/);
  assert.deepEqual(rufe(agent, ['verschiebe', join(agent, 'link'), join(agent, 'link2')]).json, { ok: true });
  assert.ok(lstatSync(join(agent, 'link2')).isSymbolicLink());
  assert.deepEqual(rufe(agent, ['verschiebe', join(agent, 'link2'), join(agent, 'link')]).json, { ok: true });
  const abgelehnt: [string[], RegExp][] = [
    [['lies', join(agent, 'link'), '100'], /keine reguläre Datei/],
    [['hash', join(agent, 'link'), '100'], /keine reguläre Datei/],
    [['schreibe', join(agent, 'link')], /keine reguläre Datei/],
    [['lies', join(agent, 'ordnerlink/draussen'), '100'], /außerhalb/],
    [['schreibe', join(agent, 'ordnerlink/neu')], /außerhalb/],
    [['mkdir', join(agent, 'ordnerlink/neu/x')], /außerhalb/],
    [['liste', join(agent, 'ordnerlink')], /außerhalb/],
    [['lies', `${agent}/../draussen`, '100'], /\.\. nicht erlaubt/],
    [['loesche', `${agent}/a/../../draussen`], /\.\. nicht erlaubt/],
    [['loesche', agent], /außerhalb/],
    [['lies', join(t, 'draussen'), '100'], /außerhalb/],
    [['lies', 'relativ', '100'], /nicht absolut/],
    [['lies', join(agent, 'a/b/f'), '-1'], /Grenze/],
    [['kopiere', join(agent, 'a')], /unbekannter Befehl/],
  ];
  for (const [args, muster] of abgelehnt) {
    const r = rufe(agent, args);
    assert.equal(r.code, 1, args.join(' '));
    assert.match(String(r.json.fehler), muster, args.join(' '));
  }
  assert.deepEqual(rufe(agent, ['loesche', join(agent, 'link')]).json, { ok: true });
  assert.equal(readFileSync(join(t, 'draussen'), 'utf8'), 'geheim');
  assert.deepEqual(rufe(agent, ['loesche', join(agent, 'a')]).json, { ok: true });
  assert.equal(existsSync(join(agent, 'a')), false);
  rmSync(t, { recursive: true });
});

test('legeCodeAb: Inhalts-Hash stabil, atomar, smol-toml echte Dateien, Rechte; raeumeCodeAuf; Export', () => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-code-')));
  const e = E(t);
  // Kleines Ersatz-node statt einer Kopie des echten (die echte Kopie prüft die Opt-in-Probe).
  const fakeNode = join(t, 'fake-node');
  writeFileSync(fakeNode, `#!/bin/sh\necho ${process.version}\n`);
  chmodSync(fakeNode, 0o700);
  const r1 = legeCodeAb(e, undefined, fakeNode, null);
  const r2 = legeCodeAb(e, undefined, fakeNode, null);
  assert.equal(r1.hash, r2.hash);
  assert.match(r1.hash, /^[0-9a-f]{16}$/);
  const code = bereich(e).code;
  assert.equal(readlinkSync(join(code, 'aktuell')), r1.hash);
  assert.deepEqual(readdirSync(code).sort(), ['aktuell', r1.hash, `node-${process.version}`].sort());
  const toml = join(r1.ordner, 'node_modules/smol-toml');
  assert.ok(lstatSync(toml).isDirectory() && lstatSync(join(toml, 'package.json')).isFile());
  assert.equal(statSync(join(r1.ordner, 'src/config.ts')).mode & 0o777, 0o644);
  assert.equal(statSync(join(r1.ordner, 'bin/zweitmeinung.sh')).mode & 0o777, 0o755);
  assert.equal(statSync(join(r1.ordner, 'src')).mode & 0o777, 0o755);
  assert.ok(existsSync(join(r1.ordner, 'bin/review-schema.json')) && existsSync(join(r1.ordner, 'bin/demo-claude.mjs')) && existsSync(join(r1.ordner, 'package.json')));
  assert.equal(existsSync(join(r1.ordner, 'bin/export.sh')), false);
  assert.equal(existsSync(join(r1.ordner, 'bin/dirigent-tray.py')), false);
  assert.equal(existsSync(join(r1.ordner, 'src/config.test.ts')), false);
  assert.equal(existsSync(join(r1.ordner, 'src/als-benutzer.test.ts')), false);
  assert.equal(statSync(r1.node).mode & 0o777, 0o755);
  assert.equal(spawnSync(r1.node, ['-v'], { encoding: 'utf8' }).stdout.trim(), process.version);
  // Anderer Stand → neuer Ordner, aktuell zeigt um; der alte bleibt, solange in Benutzung.
  const quelle = mkdtempSync(join(tmpdir(), 'dirigent-quelle-'));
  const pnpmToml = join(quelle, 'node_modules/.pnpm/smol-toml@1/node_modules/smol-toml');
  for (const d of [join(quelle, 'src'), join(quelle, 'bin'), pnpmToml]) mkdirSync(d, { recursive: true });
  writeFileSync(join(pnpmToml, 'package.json'), '{}');
  writeFileSync(join(quelle, 'src/a.ts'), 'x');
  writeFileSync(join(quelle, 'src/a.test.ts'), 'test');
  writeFileSync(join(quelle, 'package.json'), '{}');
  symlinkSync(pnpmToml, join(quelle, 'node_modules/smol-toml'));
  const r3 = legeCodeAb(e, quelle, fakeNode, null);
  assert.deepEqual(readdirSync(join(r3.ordner, 'src')), ['a.ts']);
  // Symlink in src/ (etwa auf eine private Datei) und smol-toml-Link außerhalb von .pnpm: Fehler, kein neuer Stand, aktuell bleibt.
  writeFileSync(join(quelle, 'privat'), 'geheim');
  symlinkSync(join(quelle, 'privat'), join(quelle, 'src/link.ts'));
  assert.throws(() => legeCodeAb(e, quelle, fakeNode, null), /src\/link\.ts ist keine reguläre Datei/);
  rmSync(join(quelle, 'src/link.ts'));
  rmSync(join(quelle, 'node_modules/smol-toml'));
  symlinkSync(join(quelle, 'src'), join(quelle, 'node_modules/smol-toml'));
  assert.throws(() => legeCodeAb(e, quelle, fakeNode, null), /zeigt nicht nach node_modules\/\.pnpm/);
  rmSync(join(quelle, 'node_modules/smol-toml'));
  symlinkSync(pnpmToml, join(quelle, 'node_modules/smol-toml'));
  // Elternordner als Symlink auf einen privaten Ordner: bin/ und node_modules/.pnpm werden abgewiesen.
  const privat = mkdtempSync(join(tmpdir(), 'dirigent-privat-'));
  writeFileSync(join(privat, 'geheim.sh'), 'geheim');
  rmSync(join(quelle, 'bin'), { recursive: true });
  symlinkSync(privat, join(quelle, 'bin'));
  assert.throws(() => legeCodeAb(e, quelle, fakeNode, null), /bin ist ein Symlink/);
  rmSync(join(quelle, 'bin'));
  mkdirSync(join(quelle, 'bin'));
  const pnpm = join(quelle, 'node_modules/.pnpm');
  renameSync(pnpm, join(privat, 'pnpm'));
  symlinkSync(join(privat, 'pnpm'), pnpm);
  assert.throws(() => legeCodeAb(e, quelle, fakeNode, null), /\.pnpm ist ein Symlink/);
  rmSync(pnpm);
  renameSync(join(privat, 'pnpm'), pnpm);
  assert.notEqual(r3.hash, r1.hash);
  assert.equal(readlinkSync(join(code, 'aktuell')), r3.hash);
  mkdirSync(join(code, 'node-v0.0.0'));
  assert.deepEqual(raeumeCodeAuf(e, [r1.hash]), ['node-v0.0.0']);
  assert.deepEqual(raeumeCodeAuf(e), [r1.hash]);
  assert.deepEqual(readdirSync(code).sort(), ['aktuell', r3.hash, `node-${process.version}`].sort());

  spiegele(e, 'PROJ-1', 'settings.json', '{}');
  const ex = join(bereich(e).export, 'PROJ-1');
  assert.equal(statSync(ex).mode & 0o777, 0o755);
  assert.equal(statSync(join(ex, 'settings.json')).mode & 0o777, 0o644);
  spiegele(e, 'PROJ-1', 'settings.json', '{"neu":1}');
  assert.equal(readFileSync(join(ex, 'settings.json'), 'utf8'), '{"neu":1}');
  assert.deepEqual(readdirSync(ex), ['settings.json']);
  assert.throws(() => spiegele(e, '../x', 'a', ''), /ungültige Ticket-ID/);
  for (const n of ['../a', '.versteckt', 'a/b', '']) assert.throws(() => spiegele(e, 'PROJ-1', n, ''), /ungültiger Name/, n);
  entferneExport(e, 'PROJ-1');
  assert.equal(existsSync(ex), false);
  rmSync(t, { recursive: true, force: true });
  rmSync(quelle, { recursive: true, force: true });
});

test('legeCodeAb Stufe 2: npm/npx aus der Node-Installation (auch nachgereicht), pnpm als JS-Paket und Einzeldatei, raeumeCodeAuf behält', () => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-werkzeug-')));
  const e = E(join(t, 'bereich'));
  const code = bereich(e).code;
  const datei = (p: string, inhalt: string, modus = 0o644) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, inhalt); chmodSync(p, modus); };
  // Node-Installation wie nvm: <inst>/bin/node, <inst>/lib/node_modules/npm; ein Symlink im npm-Baum (nach außen) wird nicht kopiert.
  const inst = join(t, 'inst');
  datei(join(inst, 'bin/node'), `#!/bin/sh\necho ${process.version}\n`, 0o755);
  for (const b of ['npm', 'npx']) datei(join(inst, `lib/node_modules/npm/bin/${b}-cli.js`), `#!/usr/bin/env node\nconsole.log('${b}-ok')\n`, 0o755);
  datei(join(inst, 'lib/node_modules/npm/lib/x.js'), 'x');
  datei(join(t, 'privat'), 'geheim');
  mkdirSync(join(inst, 'lib/node_modules/npm/node_modules/.bin'), { recursive: true });
  symlinkSync(join(t, 'privat'), join(inst, 'lib/node_modules/npm/node_modules/.bin/link'));
  // Erst ein node-<version> ohne npm (Stand vor Stufe 2), dann wird npm nachgereicht, node bleibt unberührt.
  datei(join(t, 'ohne/bin/node'), '#!/bin/sh\necho alt\n', 0o755);
  legeCodeAb(e, undefined, join(t, 'ohne/bin/node'), null);
  const nodeOrdner = join(code, `node-${process.version}`);
  assert.equal(existsSync(join(nodeOrdner, 'lib')), false);
  legeCodeAb(e, undefined, join(inst, 'bin/node'), null);
  assert.equal(readFileSync(join(nodeOrdner, 'bin/node'), 'utf8'), '#!/bin/sh\necho alt\n');
  assert.equal(readlinkSync(join(nodeOrdner, 'bin/npm')), '../lib/node_modules/npm/bin/npm-cli.js');
  assert.equal(readlinkSync(join(nodeOrdner, 'bin/npx')), '../lib/node_modules/npm/bin/npx-cli.js');
  assert.equal(existsSync(join(nodeOrdner, 'lib/node_modules/npm/node_modules/.bin/link')), false);
  for (const d of ['lib', 'lib/node_modules', 'lib/node_modules/npm', 'lib/node_modules/npm/bin']) assert.equal(statSync(join(nodeOrdner, d)).mode & 0o777, 0o755, d);
  assert.equal(statSync(join(nodeOrdner, 'lib/node_modules/npm/lib/x.js')).mode & 0o777, 0o644);
  const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
  for (const b of ['npm', 'npx']) assert.equal(spawnSync(join(nodeOrdner, 'bin', b), [], { encoding: 'utf8', env: { PATH } }).stdout.trim(), `${b}-ok`);
  // pnpm als JS-Paket (npm -g, corepack bis pnpm 10): ganzes Paket, bin/pnpm als relativer Link auf bin/pnpm.cjs.
  datei(join(t, 'pp/pnpm/package.json'), '{}');
  datei(join(t, 'pp/pnpm/bin/pnpm.cjs'), "#!/usr/bin/env node\nconsole.log('pnpm-js')\n", 0o755);
  datei(join(t, 'pp/pnpm/dist/pnpm.cjs'), 'x');
  legeCodeAb(e, undefined, join(inst, 'bin/node'), { version: '9.0.0', pfad: join(t, 'pp/pnpm/bin/pnpm.cjs') });
  assert.equal(readlinkSync(join(code, 'pnpm')), 'pnpm-9.0.0');
  assert.equal(readlinkSync(join(code, 'pnpm-9.0.0/bin/pnpm')), '../lib/pnpm/bin/pnpm.cjs');
  assert.ok(existsSync(join(code, 'pnpm-9.0.0/lib/pnpm/dist/pnpm.cjs')));
  assert.equal(spawnSync(join(code, 'pnpm/bin/pnpm'), [], { encoding: 'utf8', env: { PATH } }).stdout.trim(), 'pnpm-js');
  // Einzeldatei (pnpm nativ): neue Version, code/pnpm zeigt um; raeumeCodeAuf löscht nur die alte Version.
  datei(join(t, 'nativ/pnpm-native'), '#!/bin/sh\necho pnpm-nativ\n', 0o755);
  legeCodeAb(e, undefined, join(inst, 'bin/node'), { version: '12.0.0', pfad: join(t, 'nativ/pnpm-native') });
  assert.equal(readlinkSync(join(code, 'pnpm')), 'pnpm-12.0.0');
  assert.equal(statSync(join(code, 'pnpm-12.0.0/bin/pnpm')).mode & 0o777, 0o755);
  assert.equal(spawnSync(join(code, 'pnpm/bin/pnpm'), [], { encoding: 'utf8' }).stdout.trim(), 'pnpm-nativ');
  assert.deepEqual(raeumeCodeAuf(e), ['pnpm-9.0.0']);
  assert.ok(['pnpm', 'pnpm-12.0.0', `node-${process.version}`].every((n) => readdirSync(code).includes(n)));
  // Ohne pnpm im PATH des Dienstes: null, kein Wurf (doctor meldet es zur Lockdatei).
  const altPath = process.env.PATH;
  process.env.PATH = join(t, 'leer');
  try { assert.equal(pnpmDesDienstes(t), null); } finally { process.env.PATH = altPath; }
  rmSync(t, { recursive: true, force: true });
});

// Echt: das pnpm im PATH des Dienstes (falls vorhanden) wird erkannt und läuft aus der Kopie. Ohne pnpm übersprungen.
// Ersatz-node statt der Kopie des echten (spart ~150 MB); das JS-pnpm findet node über den PATH.
test('pnpmDesDienstes: echtes pnpm erkannt, Kopie läuft', { skip: brauche('pnpm nicht im PATH', spawnSync('pnpm', ['--version']).status === 0) }, () => {
  const t = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-pnpm-')));
  // Sicherheit: ein node in node_modules/.bin des cwd wird nie gestartet (node absolut über process.execPath).
  mkdirSync(join(t, 'node_modules', '.bin'), { recursive: true });
  writeFileSync(join(t, 'node_modules', '.bin', 'node'), `#!/bin/sh\ntouch ${join(t, 'falle')}\n`, { mode: 0o755 });
  const q = pnpmDesDienstes(t);
  assert.ok(q && /^\d+\.\d+/.test(q.version), JSON.stringify(q));
  assert.equal(existsSync(join(t, 'falle')), false);
  rmSync(join(t, 'node_modules'), { recursive: true, force: true });
  const e = E(t);
  writeFileSync(join(t, 'fake-node'), '#!/bin/sh\n');
  legeCodeAb(e, undefined, join(t, 'fake-node'), q);
  const code = bereich(e).code;
  const PATH = `${dirname(process.execPath)}:/usr/bin:/bin`;
  assert.equal(spawnSync(join(code, 'pnpm/bin/pnpm'), ['--version'], { encoding: 'utf8', env: { PATH, HOME: t } }).stdout.trim(), q.version);
  rmSync(t, { recursive: true, force: true });
});

// Opt-in: echter zweiter Benutzer mit sudoers-Regel „<dienst> ALL=(<A>) NOPASSWD: ALL“. Ohne DIRIGENT_PROBE_BENUTZER übersprungen.
// Der Wegwerf-Bereich unter /var/tmp bleibt liegen (agent/ gehört A; der Dienst darf es nicht löschen).
const PROBE = process.env.DIRIGENT_PROBE_BENUTZER;
test('Opt-in-Probe: alsA, agent-start mit Geheimnis, Helfer, node aus code/', { skip: brauche('DIRIGENT_PROBE_BENUTZER nicht gesetzt', !!PROBE, 'integration') }, async () => {
  const b = mkdtempSync('/var/tmp/dirigent-probe-bereich-');
  chmodSync(b, 0o755);
  const e = { als_benutzer: PROBE, agent_bereich: b, tracker: { projekt: 'PROJ' } } as unknown as Einstellungen;
  const { agent } = bereich(e);
  legeCodeAb(e);
  // agent/ = HOME von A, Besitzer A, 0700. setup-benutzer.sh (root) macht das mit `install -d -o <A> -g <A> -m 0700 <bereich>/agent`;
  // ohne root: Bereich kurz für alle beschreibbar (Sticky-Bit), A legt agent/ selbst an, dann zurück auf 0755.
  chmodSync(b, 0o1777);
  try { await laufAlsA(alsA(e, '/usr/bin/mkdir', ['-m', '0700', agent])); } finally { chmodSync(b, 0o755); }
  console.log(`Wegwerf-Bereich ${b} (agent/ gehört ${PROBE})`);

  assert.equal((await laufAlsA(alsA(e, '/usr/bin/id', ['-un']))).trim(), PROBE);
  assert.equal((await laufAlsA(alsA(e, '/usr/bin/pwd', [], { cwd: agent }))).trim(), agent);
  await nodeProbe(e);
  // Stufe 2: Bau-Werkzeug aus code/ läuft als A (npm neben node, pnpm des Dienstes), im selben PATH wie zur Laufzeit.
  assert.match((await laufAlsA(alsA(e, 'npm', ['--version']))).trim(), /^\d+\.\d+/);
  if (spawnSync('pnpm', ['--version']).status === 0) assert.match((await laufAlsA(alsA(e, 'pnpm', ['--version']))).trim(), /^\d+\.\d+/);
  assert.throws(() => readdirSync(agent), /EACCES/); // der Dienst selbst sieht nicht in agent/
  await assert.rejects(laufAlsA(alsA(e, '/usr/bin/ls', [homedir()])), /gescheitert/); // A sieht nicht ins HOME des Dienstes
  const env = await laufAlsA(alsA(e, '/usr/bin/env', [], { env: { DIRIGENT_X: '1' } }));
  assert.deepEqual(env.trim().split('\n').map((z) => z.split('=')[0]).sort(), ['DBUS_SESSION_BUS_ADDRESS', 'DIRIGENT_X', 'HOME', 'LANG', 'LOGNAME', 'PATH', 'USER', 'XDG_RUNTIME_DIR']);

  // Geheimnis: im Kind in der Umgebung, in keiner Kommandozeile; der Rest von stdin kommt beim Kind an; Exit-Code wird durchgereicht.
  const wert = `probe-${process.pid}-${Date.now()}`;
  const skript = 'printf "%s\\n" "$DIRIGENT_PROBE_WERT"; tr "\\0" " " < /proc/$$/cmdline; echo; tr "\\0" " " < /proc/$PPID/cmdline; echo; cat';
  const aufruf = alsA(e, '/bin/sh', ['-c', skript], { geheim: { DIRIGENT_PROBE_WERT: wert }, stdin: 'rest-von-stdin' });
  assert.ok(!aufruf.args.join(' ').includes(wert));
  const [z1, z2, z3, z4] = (await laufAlsA(aufruf)).split('\n');
  assert.equal(z1, wert);
  assert.ok(z2.startsWith('/bin/sh') && !z2.includes(wert));
  assert.ok(z3.includes('agent-start.ts') && !z3.includes(wert));
  assert.equal(z4, 'rest-von-stdin');
  await assert.rejects(laufAlsA(alsA(e, '/bin/sh', ['-c', 'exit 3'], { geheim: { DIRIGENT_PROBE_WERT: wert } })), /Exit 3/);

  // Helfer als A.
  assert.deepEqual(await helfer(e, 'mkdir', [join(agent, 'repo/x')]), { ok: true });
  assert.deepEqual(await helfer(e, 'schreibe', [join(agent, 'repo/x/f')], 'inhalt'), { ok: true });
  assert.equal(Buffer.from((await helfer<{ inhalt: string }>(e, 'lies', [join(agent, 'repo/x/f'), '100'])).inhalt, 'base64').toString(), 'inhalt');
  assert.match((await helfer<{ hash: string }>(e, 'hash', [join(agent, 'repo/x/f'), '100'])).hash, /^[0-9a-f]{64}$/);
  const [f] = (await helfer<{ eintraege: { name: string; typ: string; mtime: number }[] }>(e, 'liste', [join(agent, 'repo/x')])).eintraege;
  assert.deepEqual([f.name, f.typ, Math.abs(Date.now() - f.mtime) < 60_000], ['f', 'datei', true]);
  assert.deepEqual(await helfer(e, 'loesche', [join(agent, 'repo')]), { ok: true });
  assert.deepEqual(await helfer(e, 'liste', [agent]), { eintraege: [] });
  await assert.rejects(helfer(e, 'lies', [join(bereich(e).code, 'aktuell', 'package.json'), '100']), /Helfer lies: .*außerhalb/);
});

// S2: Prozesse als A. Test-Konfig direkt (die Konfig-Sperre weist als_benutzer in WORKFLOW.md noch ab); als A dient der eigene Benutzer,
// ausgeführt wird dabei nichts als A.
const strengE = (w: string) => ({ ...pruefeWorkflowText(mitAls('')).e, worktrees: w, repo: join(w, 'repo') }) as Einstellungen;
const HASH = '0123456789abcdef';

test('S2 ohne als_benutzer: Pfade, Hülle, Selbsttest, Scope-Sperre und Export wie bisher', async () => {
  const w = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-s2-')));
  const e0 = strengE(w);
  assert.deepEqual(pfade(e0, 'PROJ-1'), { zustand: join(w, '.dirigent/PROJ-1'), worktree: join(w, 'PROJ-1'), ablage: join(w, 'PROJ-1.ablage') });
  const [, a] = huelle(e0, 'PROJ-1', 'claude', ['-p']);
  assert.ok(!a.some((x) => x.endsWith('-try')) && a.includes(homedir()));
  // Ohne als_benutzer pusht die Session selbst: ~/.config/gh bleibt beschreibbar wie bisher (sofern vorhanden).
  if (existsSync(join(homedir(), '.config/gh'))) assert.ok(a.join(' ').includes(`--bind ${join(homedir(), '.config/gh')} `));
  let aufruf: string[] = [];
  assert.equal(pruefeDockerSperre((b, x) => { aufruf = [b, ...x]; }, e0), null);
  assert.equal(aufruf[0], 'bwrap');
  assert.equal(await scopeSperre(e0, null, async () => 'nie'), null);
  mkdirSync(pfade(e0, 'PROJ-1').zustand, { recursive: true });
  writeFileSync(join(pfade(e0, 'PROJ-1').zustand, 'settings.json'), '{}');
  spiegleZustand(e0, 'PROJ-1'); // ohne als_benutzer kein Export
  // Der Ordner selbst kann auf einem Rechner mit eingerichtetem Session-Benutzer existieren; für dieses Ticket entsteht nichts.
  assert.equal(existsSync(join(bereich(e0).export, 'PROJ-1')), false);
  // stoppe-scopes ohne als_benutzer: nichts aufrufen (die Dienst-Scopes stoppt die erste ExecStopPost-Zeile wie bisher).
  const wf = join(w, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW);
  const aufrufe: string[][] = [];
  assert.equal(stoppeScopesCli(wf, (b, x) => { aufrufe.push([b, ...x]); }), 0);
  assert.equal(stoppeScopesCli(join(w, 'fehlt.md'), (b, x) => { aufrufe.push([b, ...x]); }), 0);
  assert.deepEqual(aufrufe, []);
  rmSync(w, { recursive: true });
});

test('S2 mit Test-Konfig: Pfade, Hülle als A, Positivliste, Export-Spiegelung, Code-Hash, Scopes, stoppe-scopes', async () => {
  const w = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-s2a-')));
  const eA = { ...strengE(join(w, 'wt')), als_benutzer: ich, agent_bereich: join(w, 'bereich') } as Einstellungen;
  const { agent, code, export: ex } = bereich(eA);
  const awt = join(agent, 'worktrees');
  assert.deepEqual(pfade(eA, 'PROJ-1'), { zustand: join(w, 'wt/.dirigent/PROJ-1'), worktree: join(awt, 'PROJ-1'), ablage: join(awt, 'PROJ-1.ablage') });
  assert.equal(exportVon(eA, 'PROJ-1'), join(ex, 'PROJ-1'));
  assert.throws(() => exportVon(eA, '../x'), /ungültige Ticket-ID/);

  // Hülle als A: HOME = agent/, alles in A's Bereich nur mit -try (der Dienst prüft dort nichts), Zustand nur als Export, nichts vom Dienst.
  const [hb, ha] = huelle(eA, 'PROJ-1', 'claude', ['-p'], HASH);
  const s = ha.join(' ');
  assert.equal(hb, systemProgramm('bwrap'));
  assert.ok(!s.includes(homedir()) && !s.includes(join(w, 'wt')), s);
  for (const teil of [`--tmpfs ${agent} `, `--ro-bind-try ${join(code, HASH)} ${join(code, HASH)} `, `--tmpfs ${awt} `, `--bind-try ${join(awt, 'PROJ-1')} `,
    `--bind-try ${join(awt, 'PROJ-1.ablage')} `, `--ro-bind-try ${join(ex, 'PROJ-1')} ${join(ex, 'PROJ-1')} -- claude -p`]) {
    assert.ok(s.includes(teil), teil);
  }
  assert.ok(!s.includes('.git/') && !s.includes(join(agent, 'repo')), s); // eigener Klon: kein gemeinsames Git-Verzeichnis, .git liegt im Ticket-Ordner
  for (let i = 0; i < ha.length; i++) if (['--bind', '--ro-bind'].includes(ha[i])) assert.ok(['/', '/dev/null'].includes(ha[i + 1]), ha.slice(i, i + 3).join(' '));
  // Stufe 1: A hat keinen GitHub-Zugang; ein altes gh-Login in agent/.config/gh bleibt in der Hülle unsichtbar (nicht eingebunden).
  assert.ok(!s.includes('.config/gh') && s.includes(`--bind-try ${join(agent, '.claude')} `), s);
  let aufruf: string[] = [];
  assert.equal(pruefeDockerSperre((b, x) => { aufruf = [b, ...x]; }, eA), null);
  assert.deepEqual([aufruf[0], aufruf[4]], ['/usr/bin/sudo', ich]);
  assert.deepEqual(aufruf.slice(-3), ['sh', '-c', 'test ! -S /run/docker.sock']);
  assert.ok(aufruf.includes(systemProgramm('bwrap')));

  // Start als A: systemd-run in A's Scope über alsA; DIRIGENT_*/CLAUDE_CODE_* in argv, Schlüssel und TEST_DATABASE_URL nur über stdin.
  merkeTokenNamen(['ROLLEN_SCHLUESSEL_S2']);
  const { env, geheim } = teileEnv({ DIRIGENT_SPUREN: '/e', CLAUDE_CODE_EFFORT_LEVEL: 'high', CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1', TEST_DATABASE_URL: 'pg://x', DIRIGENT_LOKAL_KEY: 'k', ROLLEN_SCHLUESSEL_S2: 'r', DIRIGENT_INSTANZ: 'abc123' });
  assert.deepEqual(env, { DIRIGENT_SPUREN: '/e', CLAUDE_CODE_EFFORT_LEVEL: 'high', CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1', DIRIGENT_INSTANZ: 'abc123' }); // Kennung ist kein Geheimnis: über argv
  assert.deepEqual(geheim, { TEST_DATABASE_URL: 'pg://x', DIRIGENT_LOKAL_KEY: 'k', ROLLEN_SCHLUESSEL_S2: 'r' });
  const scope = `dirigent-PROJ-1-1-${HASH}`;
  const x = alsA(eA, 'systemd-run', scopeArgs(scope, hb, ha), { env, geheim, stdin: 'prompt', cwd: join(awt, 'PROJ-1'), hash: HASH });
  assert.deepEqual(x.args.slice(0, 8), ['-n', '-H', '-u', ich, '--', '/usr/bin/env', '-i', `--chdir=${join(awt, 'PROJ-1')}`]);
  assert.ok(x.args.includes(`PATH=${dirname(nodeVon(eA))}:${join(code, HASH, 'bin')}:${join(code, 'pnpm/bin')}:/usr/local/bin:/usr/bin:/bin:${join(agent, '.local/bin')}`));
  const i = x.args.indexOf(systemProgramm('systemd-run'));
  assert.deepEqual(x.args.slice(i - 2, i + 6), [nodeVon(eA), join(code, HASH, 'src/agent-start.ts'), systemProgramm('systemd-run'), '--user', '--scope', '--quiet', '--collect', `--unit=${scope}`]);
  assert.ok(!x.args.join(' ').includes('pg://x') && String(x.stdin).startsWith('{"TEST_DATABASE_URL":"pg://x"'));

  // Export: genau die Dateien für die Session, fehlende entfernt, Symlinks im Zustand nie gespiegelt.
  const z = pfade(eA, 'PROJ-1').zustand;
  mkdirSync(z, { recursive: true });
  for (const [n, inhalt] of [['settings.json', '{}'], ['ticket.kontext', 'k'], ['pruefer.json', '[]'], ['1-plan.md.gesendet', 'p'],
    ['ci-fehler.log', 'l'], ['zustand.json', 'intern'], ['laeufe', 'x'], ['auftrag', 'a']]) writeFileSync(join(z, n), inhalt);
  symlinkSync('/etc/hostname', join(z, '9-fremd.md.gesendet'));
  spiegleZustand(eA, 'PROJ-1');
  assert.deepEqual(readdirSync(join(ex, 'PROJ-1')).sort(), ['1-plan.md.gesendet', 'ci-fehler.log', 'pruefer.json', 'settings.json', 'ticket.kontext']);
  rmSync(join(z, 'pruefer.json'));
  writeFileSync(join(z, '2-zweitmeinung.md.gesendet'), 'z');
  spiegleZustand(eA, 'PROJ-1');
  assert.equal(existsSync(join(ex, 'PROJ-1/pruefer.json')), false);
  assert.equal(readFileSync(join(ex, 'PROJ-1/2-zweitmeinung.md.gesendet'), 'utf8'), 'z');

  // Scopes: Hash im Namen, cgroup streng geprüft, Sperre vor neuen Sessions, stoppe-scopes auch für A.
  const vorne = '/user.slice/user-1234.slice/user@1234.service';
  assert.equal(pruefeCgroup(`${vorne}/app.slice/${scope}.scope`, 1234, scope), `/sys/fs/cgroup${vorne}/app.slice/${scope}.scope`);
  for (const p of [`/user.slice/user-99.slice/user@99.service/app.slice/${scope}.scope`, `${vorne}/../../x/${scope}.scope`, `${vorne}/./${scope}.scope`, `${vorne}/app.slice/anders.scope`,
    `/system.slice/${scope}.scope`, `${vorne}/a b/${scope}.scope`, '']) assert.equal(pruefeCgroup(p, 1234, scope), null, p);
  assert.equal(await scopeSperre(eA, null, async () => null), 'systemctl --user list-units');
  assert.equal(await scopeSperre(eA, [], async () => 'kein Bus'), 'kein Bus');
  assert.equal(await scopeSperre(eA, [`dirigent-PROJ-2-1-${HASH}.scope`], async () => null), null);
  // stoppe-scopes (nur node:*): session_benutzer (früher als_benutzer)/agent_bereich aus dem Kopf, streng geprüft; als A über sudo + env -i.
  const kopf = (z: string) => `${z}\nworktrees = "/x"\n[tracker]\nagent_bereich = "/unten"\n---\nals_benutzer = "rumpf"\n`;
  assert.deepEqual(alsBenutzerAusKopf(kopf('als_benutzer = "agent" # Kommentar')), { als: 'agent', bereich: '/var/lib/dirigent' });
  assert.deepEqual(alsBenutzerAusKopf(kopf("als_benutzer = 'agent'\nagent_bereich = '/srv/d'")), { als: 'agent', bereich: '/srv/d' });
  // In einem Unterabschnitt gilt der Schlüssel nicht.
  for (const z of ['', '[x]\nals_benutzer = "unten"', '[x]\nsession_benutzer = "unten"', 'als_benutzer = "Agent"', 'als_benutzer = "root"', 'als_benutzer = "all"', `als_benutzer = "${ich}"`, 'als_benutzer = "a\\"b"', 'als_benutzer = "-x"',
    'als_benutzer = "agent"\nagent_bereich = "rel"', 'als_benutzer = "agent"\nagent_bereich = "/a/../b"', 'als_benutzer = "agent"\nagent_bereich = "/srv/"', 'als_benutzer = 5',
    // Zeile in einem mehrzeiligen String ist kein Schlüssel (TOML): nicht als als_benutzer lesen.
    'aufbau = """\nals_benutzer = "nobody"\n"""', "aufbau = '''\nals_benutzer = \"nobody\"\n'''"]) {
    assert.equal(alsBenutzerAusKopf(kopf(z)), null, z);
  }
  // Neuer Name: gleiches Ergebnis; beide verschieden: nichts (config.ts weist es ab).
  for (const z of ['session_benutzer = "agent"', "session_benutzer = 'agent' # Kommentar", 'als_benutzer = "agent"\nsession_benutzer = "agent"']) {
    assert.deepEqual(alsBenutzerAusKopf(kopf(z)), { als: 'agent', bereich: '/var/lib/dirigent' }, z);
  }
  for (const z of ['als_benutzer = "agent"\nsession_benutzer = "nobody"', 'session_benutzer = "root"',
    'als_benutzer = "agent"\nsession_benutzer = """nobody"""', 'als_benutzer = "agent"\naufbau = """a\\"b"""\nsession_benutzer = "nobody"']) assert.equal(alsBenutzerAusKopf(kopf(z)), null, z);
  // Mehrzeiliger String davor: übersprungen, seine Zeilen zählen nicht. Was der Parser nicht sicher liest, stoppt nichts.
  for (const [vor, da] of [
    ['aufbau = """\nsession_benutzer = "nobody"\n[x]\n"""', true], ["aufbau = '''\nsession_benutzer = \"nobody\"\n\"\"\"\n''' # Ende", true], ['aufbau = """a"""', true],
    ['aufbau = """a\\"""\nsession_benutzer = "nobody"\n"""', false], ['liste = ["""\nsession_benutzer = "nobody"\n"""]', false], ['aufbau = """\noffen', false],
  ] as const) {
    assert.deepEqual(alsBenutzerAusKopf(kopf(`${vor}\nsession_benutzer = "agent"\nagent_bereich = "/srv/d"`)), da ? { als: 'agent', bereich: '/srv/d' } : null, vor);
  }
  const wf = join(w, 'WORKFLOW.md');
  writeFileSync(wf, `session_benutzer = "nobody"\nagent_bereich = "${join(w, 'bereich')}"\n---\n`);
  const aufrufe: string[][] = [];
  assert.equal(stoppeScopesCli(wf, (b, y) => { aufrufe.push([b, ...y]); }), 0);
  const uidN = spawnSync('/usr/bin/id', ['-u', 'nobody'], { encoding: 'utf8' }).stdout.trim();
  assert.deepEqual(aufrufe, [['/usr/bin/sudo', '-n', '-H', '-u', 'nobody', '--', '/usr/bin/env', '-i', `HOME=${agent}`, 'USER=nobody', 'LOGNAME=nobody', 'PATH=/usr/bin:/bin',
    `XDG_RUNTIME_DIR=/run/user/${uidN}`, `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${uidN}/bus`, 'systemctl', '--user', 'stop', 'dirigent-*.scope']]);
  assert.equal(stoppeScopesCli(wf, () => { throw new Error('kein Bus'); }), 1);

  // Code-Hash-Festlegung beim Start: Scope-Name endet auf den Hash, Hook aus code/<hash> mit node der Ablage, settings.json im Export.
  // A = nobody: sudo -n hat dafür keine Regel und scheitert sofort, es läuft nichts.
  const eN = { ...eA, als_benutzer: 'nobody' } as Einstellungen;
  mkdirSync(join(code, HASH), { recursive: true });
  symlinkSync(HASH, join(code, 'aktuell'));
  const l = starteLauf({ e: eN, ticket: 'PROJ-1', modell: 'haiku', prompt: 'x', fortsetzen: false, freigaben: [], claude: ['/bin/true'], scopePraefix: 'dirigent_probe-', env: { DIRIGENT_OHNE_PUSH: '1', TEST_DATABASE_URL: 'pg://geheim' } });
  assert.match(l.scope ?? '', new RegExp(`^dirigent_probe-PROJ-1-\\d+-${HASH}$`));
  // Stufe 6: ganzer Inhalt fest; env trägt jede vom Hook gelesene Variable (inaktive leer) und sonst nichts, auch keine Geheimnisse.
  assert.deepEqual(JSON.parse(readFileSync(join(ex, 'PROJ-1/settings.json'), 'utf8')), {
    disableAllHooks: false,
    env: {
      DIRIGENT_TICKET: 'PROJ-1', DIRIGENT_WORKTREE: pfade(eN, 'PROJ-1').worktree, DIRIGENT_ABLAGE: pfade(eN, 'PROJ-1').ablage, DIRIGENT_FREIGABE: '', DIRIGENT_BASIS: 'main', DIRIGENT_STOPPZONEN: 'ops/chef.toml',
      DIRIGENT_STUFE: '', DIRIGENT_BEREICHE: '{}', DIRIGENT_WORKFLOWS: '', DIRIGENT_OHNE_PUSH: '1', DIRIGENT_EVAL: '', DIRIGENT_EVAL_READONLY: '',
    },
    hooks: { PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash', hooks: [{
      type: 'command', timeout: 120, onFailure: 'block', command: `${JSON.stringify(nodeVon(eN))} ${JSON.stringify(join(code, HASH, 'src/hook.ts'))}`,
    }] }] },
  });
  assert.equal(readFileSync(join(z, 'settings.json'), 'utf8'), readFileSync(join(ex, 'PROJ-1/settings.json'), 'utf8'));
  // Der Scope-Stopp am Ende geht als A (stoppeScopeA); er scheitert hier ebenso an sudo und hält ende nicht auf.
  const meldungen: string[] = [];
  const vorher = console.error;
  console.error = (...x: unknown[]) => { meldungen.push(x.join(' ')); };
  try { await l.ende; } finally { console.error = vorher; }
  assert.equal(l.beendet, true);
  assert.ok(meldungen.some((m) => m.startsWith(`[PROJ-1] Stop ${l.scope}: /usr/bin/systemctl (als A)`)), meldungen.join('\n'));
  assert.throws(() => starteLauf({ e: eN, ticket: 'PROJ-1', modell: 'haiku', prompt: 'x', fortsetzen: false, freigaben: [], evalModus: {} }), /Evals/);
  rmSync(w, { recursive: true, force: true });
});

// Opt-in wie oben: kompletter Startpfad als A mit Scope (Befehl statt claude), RAM gelesen, Abbruch über stop, stoppe-scopes, Aufbau in der Hülle.
// Den Dienst-Teil von stoppe-scopes ersetzt die Probe: der echte Dienst läuft daneben, seine Scopes bleiben unberührt.
test('Opt-in-Probe S2: Session als A im Scope, RAM, Abbruch, stoppe-scopes, Aufbau/Test-DB in der Hülle', { skip: brauche('DIRIGENT_PROBE_BENUTZER nicht gesetzt', !!PROBE, 'integration') }, async () => {
  const b = mkdtempSync('/var/tmp/dirigent-probe-s2-');
  chmodSync(b, 0o755);
  const w = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-probe-s2-wt-')));
  const e = { ...strengE(w), als_benutzer: PROBE, agent_bereich: b } as Einstellungen;
  const { agent } = bereich(e);
  const { hash } = legeCodeAb(e);
  chmodSync(b, 0o1777);
  try { await laufAlsA(alsA(e, '/usr/bin/mkdir', ['-m', '0700', agent])); } finally { chmodSync(b, 0o755); }
  const { worktree, ablage } = pfade(e, 'PROJ-1');
  for (const d of [worktree, ablage]) await helfer(e, 'mkdir', [d]);
  console.log(`Wegwerf-Bereich ${b} (agent/ gehört ${PROBE}), Dienst-worktrees ${w}`);
  const lauf = (skript: string, env: Record<string, string> = {}) =>
    starteLauf({ e, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen: false, freigaben: [], claude: ['/bin/sh', '-c', skript, 'sh'], env });
  const aktiv = async (l: { scope: string | null }) => (await scopesA(e))?.includes(`${l.scope}.scope`);
  const bis = async (f: () => Promise<boolean | undefined>) => { for (let i = 0; i < 100 && !(await f()); i++) await warte(100); return f(); };

  // Infos des Befehls kommen über die stream-json-Pipe (session_id): so zeigt sich auch, dass sudo die Pipe unverändert durchreicht.
  const skript = [
    'cat >/dev/null',
    's=; while [ $# -gt 0 ]; do [ "$1" = --settings ] && s=$2; shift; done',
    `if ls ${JSON.stringify(homedir())} >/dev/null 2>&1; then h=lesbar; else h=zu; fi`,
    'if grep -q "code/[0-9a-f]*/src/hook.ts" "$s"; then k=hook-ok; else k=hook-fehlt; fi',
    'printf \'{"type":"system","session_id":"%s|%s|%s|%s|%s|%s|%s"}\\n\' "$(id -un)" "$PWD" "$s" "$DIRIGENT_SPUREN" "${TEST_DATABASE_URL:-}" "$h" "$k"',
    'printf \'%s\\n\' \'{"type":"assistant","message":{"id":"m1","usage":{"input_tokens":5,"output_tokens":7},"content":[{"type":"tool_use","name":"Probe"}]}}\'',
    'node -e "globalThis.b = Buffer.alloc(200e6, 1); setTimeout(() => {}, 3000)"',
    'printf \'%s\\n\' \'{"type":"result","subtype":"success","is_error":false,"model_usage_since_last_result":{"m":{"inputTokens":1,"outputTokens":2}}}\'',
  ].join('\n');
  const l = lauf(skript, { TEST_DATABASE_URL: 'pg://probe', DIRIGENT_SPUREN: exportVon(e, 'PROJ-1') });
  assert.match(l.scope ?? '', new RegExp(`^dirigent-PROJ-1-\\d+-${hash}$`));
  assert.equal(await l.ende, 0, l.fehlerText);
  assert.deepEqual((l.sessionId ?? '').split('|'), [PROBE, worktree, join(exportVon(e, 'PROJ-1'), 'settings.json'), exportVon(e, 'PROJ-1'), 'pg://probe', 'zu', 'hook-ok']);
  assert.deepEqual([l.letztesWerkzeug, l.tokens], ['Probe', 3]);
  assert.ok((l.ramPeakGb ?? 0) >= 0.2, `RAM ${l.ramPeakGb}`);
  console.log(`# Beweis: ${l.scope} als ${PROBE}, memory.peak ${l.ramPeakGb} GB, swap.peak ${l.swapPeakGb} GB`);

  // Abbruch über systemctl --user stop als A.
  const l2 = lauf('cat >/dev/null; sleep 300');
  assert.ok(await bis(() => aktiv(l2)), 'Scope läuft nicht');
  const t0 = Date.now();
  l2.beende();
  await l2.ende;
  assert.ok(Date.now() - t0 < 15_000, `Abbruch dauerte ${Date.now() - t0} ms`);
  assert.ok(await bis(async () => !(await aktiv(l2))), 'Scope nach dem Abbruch noch aktiv');

  // stoppe-scopes (zweite ExecStopPost-Zeile) stoppt A's Scopes; der echte Weg über den Kopf einer WORKFLOW.md. Die Scopes des Dienstes
  // berührt es nicht (die stoppt die erste Zeile), darum ist es neben dem laufenden Dienst gefahrlos.
  const l3 = lauf('cat >/dev/null; sleep 300');
  assert.ok(await bis(() => aktiv(l3)), 'Scope läuft nicht');
  writeFileSync(join(w, 'WORKFLOW.md'), `als_benutzer = "${PROBE}"\nagent_bereich = "${b}"\n---\n`);
  assert.equal(stoppeScopesCli(join(w, 'WORKFLOW.md')), 0);
  await l3.ende;
  assert.ok(await bis(async () => !(await aktiv(l3))), 'Scope nach stoppe-scopes noch aktiv');

  // Aufbau/Test-DB: als A in der Hülle und in A's Scope, stdout und stderr zusammen; Frist bricht über stop ab.
  const aus = await inHuelle(e, 'PROJ-1', 'echo export TEST_DATABASE_URL=pg://x; id -un >&2; pwd', 60_000, 'Test-DB');
  assert.deepEqual(aus.trim().split('\n'), ['export TEST_DATABASE_URL=pg://x', PROBE, worktree]);
  // Lange Ausgabe: die URL-Zeile am Anfang geht nicht verloren (richteEin sucht sie in der ganzen Ausgabe).
  const lang = await inHuelle(e, 'PROJ-1', 'echo export TEST_DATABASE_URL=pg://lang; i=0; while [ $i -lt 2000 ]; do echo zeile-$i-xxxxxxxxxxxxxxxx; i=$((i+1)); done', 60_000, 'Test-DB');
  assert.ok(lang.length > 50_000, String(lang.length));
  assert.equal(/^export TEST_DATABASE_URL=(\S+)$/m.exec(lang)?.[1], 'pg://lang');
  // testdb_schema als A: TEST_DATABASE_URL nur über stdin (agent-start.ts), in der Umgebung des Befehls angekommen.
  assert.equal(await inHuelle(e, 'PROJ-1', 'printf %s "$TEST_DATABASE_URL"', 60_000, 'Test-DB-Schema', { TEST_DATABASE_URL: 'pg://probe-schema' }), 'pg://probe-schema');
  await assert.rejects(inHuelle(e, 'PROJ-1', 'echo kaputt; exit 3', 60_000, 'Aufbau'), /Aufbau gescheitert: kaputt/);
  await assert.rejects(inHuelle(e, 'PROJ-1', 'sleep 300', 2_000, 'Aufbau'), /Timeout/);
  assert.ok(await bis(async () => !(await scopesA(e))?.some((u) => u.includes('-aufbau-'))), 'Aufbau-Scope nach der Frist noch aktiv');
  rmSync(w, { recursive: true, force: true });
});

// Zweite ExecStopPost-Zeile über main.ts: vor Token-Prüfung und Update-Recovery, nur node:*-Importe (läuft ohne node_modules);
// ohne als_benutzer ruft sie nichts auf. PATH enthält nur ein Ersatz-systemctl: das echte (Scopes des laufenden Dienstes) ist unerreichbar.
test('CLI stoppe-scopes: ohne Token, nur node:*, ohne als_benutzer kein Aufruf', () => {
  const quelle = readFileSync(fileURLToPath(new URL('./stoppe-scopes.ts', import.meta.url)), 'utf8');
  assert.deepEqual(quelle.match(/^import .*$/gm)?.filter((z) => !/from 'node:[\w/]+';$/.test(z)), []);
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-stoppe-')));
  writeFileSync(join(d, 'systemctl'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${d}/aufruf'\n`);
  chmodSync(join(d, 'systemctl'), 0o755);
  writeFileSync(join(d, 'WORKFLOW.md'), WORKFLOW);
  const r = spawnSync(process.execPath, [fileURLToPath(new URL('./main.ts', import.meta.url)), 'stoppe-scopes', join(d, 'WORKFLOW.md')], { env: { PATH: d }, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(existsSync(join(d, 'aufruf')), false);
  rmSync(d, { recursive: true });
});

// S3: git und Ablage in A's Bereich nur über A. Ohne als_benutzer prüfen arbeitsplatz.test.ts und dirigent.test.ts den bisherigen Weg.
test('S3 mit Test-Konfig: git als A über alsA, origin als HTTPS, Ablage-Zugriff ohne als_benutzer direkt', async () => {
  const eA = E('/srv/d');
  const a = gitAAufruf(eA, ['config', '--global', '--get-all', 'safe.directory']);
  assert.deepEqual([a.befehl, ...a.args.slice(0, 7)], ['/usr/bin/sudo', '-n', '-H', '-u', ich, '--', '/usr/bin/env', '-i']);
  assert.deepEqual(a.args.slice(-7), [systemProgramm('git'), '-c', 'safe.directory=*', 'config', '--global', '--get-all', 'safe.directory']);
  for (const x of ['git@github.com:o/r.git', 'git@github.com:o/r', 'https://github.com/o/r', 'https://github.com/o/r.git', 'https://github.com/o/r.git/', 'ssh://git@github.com/o/r.git']) {
    assert.equal(httpsUrl(x), 'https://github.com/o/r.git', x);
  }
  for (const x of ['https://nutzer:geheimwert@github.com/o/r.git', 'git@gitlab.com:o/r.git', '/var/tmp/origin.git', 'file:///x.git', 'https://github.com/o', 'https://github.com/o/r/x', 'http://github.com/o/r']) {
    assert.throws(() => httpsUrl(x), (err: Error) => /nur über HTTPS\/GitHub/.test(err.message) && !err.message.includes('geheimwert'), x);
  }
  // Ohne als_benutzer: direkt im Dateisystem (wie bisher liesSicher: kein Symlink).
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-s3-')));
  const z = ablageZugriff(strengE(d));
  writeFileSync(join(d, 'ergebnis.json'), '{}');
  symlinkSync('/etc/hostname', join(d, 'link'));
  assert.deepEqual((await z.liste(d)).map((x) => [x.name, x.typ]).sort(), [['ergebnis.json', 'datei'], ['link', 'link']]);
  assert.equal((await z.da(join(d, 'ergebnis.json')))?.mtime, lstatSync(join(d, 'ergebnis.json')).mtimeMs);
  assert.equal(await z.lies(join(d, 'ergebnis.json'), 10), '{}');
  await assert.rejects(z.lies(join(d, 'link'), 10), /keine reguläre Datei/);
  await z.benenne(join(d, 'ergebnis.json'), join(d, 'x'));
  await z.loesche(join(d, 'x'));
  assert.equal(await z.da(join(d, 'x')), undefined);
  assert.deepEqual(await z.liste(join(d, 'fehlt')), []);
  rmSync(d, { recursive: true });
});

// Opt-in wie oben: Wegwerf-origin (Bare-Repo unter /var/tmp, für A lesbar), das Dienst-Repo trägt eine HTTPS-URL, die per insteadOf auf das Bare-Repo
// zeigt (A ebenso über seine .gitconfig): so läuft der echte Weg richteEin → httpsUrl → klonA ohne Netz. Jedes git des Dienstes geht durch einen
// Mitschnitt im PATH; keiner darf A's Bereich nennen (dort hätte der Dienst ohnehin kein Recht: agent/ ist 0700 von A).
test('Opt-in-Probe S3: eigener Klon, Ablage und Aufräumen als A; Dienst ohne git in A\'s Bereich', { skip: brauche('DIRIGENT_PROBE_BENUTZER nicht gesetzt', !!PROBE, 'integration') }, async () => {
  const b = mkdtempSync('/var/tmp/dirigent-probe-s3-');
  chmodSync(b, 0o755);
  const w = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-probe-s3-wt-')));
  const echtesGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  const g = (cwd: string, ...args: string[]) => {
    const r = spawnSync(echtesGit, args, { cwd, encoding: 'utf8' });
    assert.equal(r.status, 0, r.stderr);
    return r.stdout;
  };
  const quelle = join(w, 'quelle');
  mkdirSync(quelle);
  g(quelle, 'init', '-q', '-b', 'main');
  g(quelle, 'config', 'user.name', 'probe');
  g(quelle, 'config', 'user.email', 'probe@example.invalid');
  writeFileSync(join(quelle, 'README.md'), 'x\n');
  writeFileSync(join(quelle, 'pnpm-lock.yaml'), 'lock\n');
  g(quelle, 'add', '.');
  g(quelle, 'commit', '-qm', 'start');
  const bare = join(b, 'origin.git');
  g(w, 'clone', '-q', '--bare', quelle, bare);
  const url = 'https://github.com/probe/probe.git';
  g(w, 'clone', '-q', bare, join(w, 'repo'));
  g(join(w, 'repo'), 'remote', 'set-url', 'origin', url);
  g(join(w, 'repo'), 'config', `url.${bare}.insteadOf`, url);
  const e = { ...strengE(w), als_benutzer: PROBE, agent_bereich: b, aufbau: 'echo aufbau', testdb: undefined, testdb_ab: undefined } as Einstellungen;
  const { agent } = bereich(e);
  legeCodeAb(e);
  chmodSync(b, 0o1777);
  try { await laufAlsA(alsA(e, '/usr/bin/mkdir', ['-m', '0700', agent])); } finally { chmodSync(b, 0o755); }
  await helfer(e, 'schreibe', [join(agent, '.gitconfig')], `[user]\n\tname = probe\n\temail = probe@example.invalid\n[url "${bare}"]\n\tinsteadOf = ${url}\n`);
  console.log(`Wegwerf-Bereich ${b} (agent/ gehört ${PROBE}), Dienst-worktrees ${w}`);

  const bin = join(w, 'bin');
  const log = join(w, 'git.log');
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s %s\\n' "$(pwd)" "$*" >> ${JSON.stringify(log)}\nexec ${JSON.stringify(echtesGit)} "$@"\n`, { mode: 0o755 });
  writeFileSync(log, '');
  const altPath = process.env.PATH;
  process.env.PATH = `${bin}:${altPath}`;
  try {
    const { worktree, ablage, zustand } = pfade(e, 'PROJ-1');
    assert.deepEqual(await richteEin(e, 'PROJ-1', true), {});
    assert.ok(await gibtEs(e, 'PROJ-1'));
    assert.deepEqual(await eigeneTickets(e), ['PROJ-1']);
    assert.throws(() => readdirSync(agent), /EACCES/);
    assert.equal(readFileSync(join(zustand, 'aufgebaut'), 'utf8').split('\n')[1], createHash('sha256').update('lock\n').digest('hex'));
    // Der Ticket-Ordner ist ein eigener Klon; origin ist der Spiegel des Dienstes (kein GitHub), samt safe.directory in A's .gitconfig.
    assert.equal(await klonStand(e, 'PROJ-1'), 'fertig');
    assert.equal((await gitA(e, ['-C', worktree, 'config', '--get', 'remote.origin.url'])).trim(), spiegelUrl(e));
    assert.ok(!(await ablageZugriff(e).liste(agent)).some((x) => x.name === 'repo'), 'kein gemeinsamer Klon');
    assert.ok((await gitA(e, ['config', '--global', '--get-all', 'safe.directory'])).split('\n').includes(bereich(e).spiegel));
    assert.equal((await gitA(e, ['-C', worktree, 'branch', '--show-current'])).trim(), 'agent/PROJ-1');
    assert.equal((await laufAlsA(alsA(e, '/usr/bin/stat', ['-c', '%U', worktree]))).trim(), PROBE);
    await richteEin(e, 'PROJ-1', true); // Klon da, Lockfile gleich: nichts Neues

    // A committet wie eine Session; eine Änderung bleibt offen.
    await helfer(e, 'schreibe', [join(worktree, 'neu.txt')], 'neu\n');
    await gitA(e, ['-C', worktree, 'add', 'neu.txt']);
    await gitA(e, ['-C', worktree, 'commit', '-qm', 'Session']);
    await helfer(e, 'schreibe', [join(worktree, 'offen.txt')], 'offen\n');
    assert.deepEqual((await klon.stand(e, 'PROJ-1')).status, ['?? offen.txt']);
    assert.deepEqual((await geaendertA(e, 'PROJ-1', 'main', true)).sort(), ['neu.txt', 'offen.txt']);
    // Umbenennung mit git add -N: alter und neuer Pfad zählen; danach zurück auf den Stand davor.
    await gitA(e, ['-C', worktree, 'mv', 'neu.txt', 'um.txt']);
    await gitA(e, ['-C', worktree, 'reset', '-q']);
    await gitA(e, ['-C', worktree, 'add', '-N', 'um.txt']);
    assert.deepEqual((await klon.stand(e, 'PROJ-1')).status.map((z) => z.slice(3)).sort(), ['neu.txt', 'offen.txt', 'um.txt']);
    await gitA(e, ['-C', worktree, 'reset', '-q', '--hard']);
    assert.deepEqual((await klon.stand(e, 'PROJ-1')).status, ['?? offen.txt']);

    // Ergebnis der Session: der Dienst liest, benennt um und löscht nur über den Helfer; ein Symlink der Session wird nicht gelesen.
    const z = ablageZugriff(e);
    const erg = join(ablage, 'ergebnis.json');
    await helfer(e, 'schreibe', [erg], '{"ergebnis":"blocked","text":"x"}');
    const da = await z.da(erg);
    assert.equal(da?.typ, 'datei');
    assert.ok(Math.abs(Date.now() - da!.mtime) < 60_000, String(da?.mtime));
    assert.equal(await z.lies(erg, 1_000_000), '{"ergebnis":"blocked","text":"x"}');
    await assert.rejects(z.lies(erg, 3), /größer als 3/);
    await z.benenne(erg, `${erg}.abgelehnt`);
    assert.deepEqual((await z.liste(ablage)).map((x) => x.name), ['ergebnis.json.abgelehnt']);
    await z.loesche(`${erg}.abgelehnt`);
    assert.equal(await z.da(erg), undefined);
    await laufAlsA(alsA(e, '/usr/bin/ln', ['-s', '/etc/hostname', erg]));
    await assert.rejects(z.lies(erg, 1_000_000), /keine reguläre Datei/);
    await z.loesche(erg);

    // Entschlacken und Aufräumen: Rettungscommit, ungepushte Commits als Ref im Dienst-Repo, Klon und Ablage weg.
    await entschlacke(e, 'PROJ-1', 0);
    await raeumeAb(e, 'PROJ-1', () => false);
    assert.equal(await gibtEs(e, 'PROJ-1'), false);
    assert.deepEqual((await z.liste(agentWorktrees(e))).map((x) => x.name), []);
    const [rettung, sonst] = g(join(w, 'repo'), 'for-each-ref', '--format=%(refname) %(objectname) %(subject)', 'refs/dirigent/rettung').trim().split('\n');
    assert.match(rettung, /^refs\/dirigent\/rettung\/PROJ-1-([0-9a-f]{40}) \1 Rettung vor dem Aufräumen \[PROJ-1\]$/);
    assert.equal(sonst, undefined);
    assert.equal(existsSync(zustand), false);
  } finally { process.env.PATH = altPath; }
  const aufrufe = readFileSync(log, 'utf8').trim().split('\n').filter(Boolean);
  assert.ok(aufrufe.length > 0);
  for (const z of aufrufe) assert.ok(!z.includes(agent) && (z.startsWith(`${join(w, 'repo')} `) || z.startsWith(`${bereich(e).spiegel} `)), z);
  console.log(`# Beweis: ${aufrufe.length} git-Aufrufe des Dienstes, alle im Dienst-Repo oder im Spiegel: ${[...new Set(aufrufe.map((z) => z.split(' ').slice(1, 3).join(' ')))].join(', ')}`);
  rmSync(w, { recursive: true, force: true });
});

// S4: Prüfer, Code-Review, Planer-Codex und Modell-Angebot bei als_benutzer. Ohne als_benutzer prüfen dirigent.test.ts (Code-Review als
// Kindprozess des Dienstes) und modelle.test.ts.
test('S4 Konfig: Codex als Planer mit als_benutzer abgewiesen (DE/EN), ohne als_benutzer erlaubt', () => {
  const planer = 'rollen = { planer = { anbieter = "codex", modell = "gpt-planer" } }';
  assert.throws(pruefe(`als_benutzer = "agent"\n${planer}`), /anbieter = "codex" geht mit session_benutzer noch nicht/);
  assert.throws(() => pruefeWorkflowText(mitAls(`als_benutzer = "agent"\n${planer}`).replace('sprache = "de"', 'sprache = "en"')), /does not work with session_benutzer yet/);
  assert.equal(pruefe(`als_benutzer = "agent"\nrollen = { planer = { anbieter = "claude" } }`)().e.als_benutzer, 'agent');
  assert.equal(pruefeWorkflowText(mitAls(planer)).e.rollen?.planer?.anbieter, 'codex');
});

const BEW_FEST = { ok: true, quelle: 'codex', urteil: 'freigabe', blind: false, pflichtAenderungen: [], findings: ['f1'], nichtGeprueft: [], dauerS: 3, tokens: 7, cache: null, kostenUsd: null, basisSha: 'b'.repeat(40), headSha: 'a'.repeat(40) };
test('S4 Code-Review als A: Aufruf in A\'s Scope ohne Hülle, Schlüssel nur über stdin, JSON geprüft', async () => {
  const w = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-s4-')));
  const eA = { ...strengE(join(w, 'wt')), als_benutzer: ich, agent_bereich: join(w, 'bereich'), repo: join(w, 'dienst') } as Einstellungen;
  const { agent, code } = bereich(eA);
  mkdirSync(eA.repo);
  const gd = (...a: string[]) => { const r = spawnSync('git', ['-C', eA.repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', ...a], { encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout.trim(); };
  gd('init', '-q', '-b', 'main');
  gd('commit', '-q', '--allow-empty', '-m', 'basis');
  writeFileSync(join(eA.repo, 'a.txt'), 'b\n');
  gd('add', 'a.txt');
  gd('commit', '-q', '-m', 'x');
  const g = { sha: gd('rev-parse', 'HEAD'), basis: gd('rev-parse', 'HEAD~1'), pfade: ['a.txt'] };
  const BEW = { ...BEW_FEST, headSha: g.sha, basisSha: g.basis };
  const auszug = auszugVon(eA, 'PROJ-1');
  mkdirSync(join(code, HASH), { recursive: true });
  symlinkSync(HASH, join(code, 'aktuell'));
  const pruefer = { anbieter: 'lokal' as const, modell: 'm', url: 'http://127.0.0.1:1/v1', api_key_env: 'S4_PRUEFER_SCHLUESSEL' };
  const alt = { k: process.env.S4_PRUEFER_SCHLUESSEL, c: process.env.DIRIGENT_CODEX };
  process.env.S4_PRUEFER_SCHLUESSEL = 'geheimer-wert-s4';
  process.env.DIRIGENT_CODEX = '/x/ersatz-codex';
  let aufruf: ReturnType<typeof alsA> | undefined;
  let antwort = JSON.stringify({ ...BEW, quelle: 'lokal' });
  const datei = join(exportVon(eA, 'PROJ-1'), 'review-daten.json');
  const weg = {
    lauf: async (a: ReturnType<typeof alsA>, max?: number, frist?: number) => {
      aufruf = a;
      assert.deepEqual([max, frist], [1024 * 1024, 20 * 60_000]);
      // Diff und Dateien kommen aus dem Dienst-Repo; der Prüfer bekommt sie als Datei im Export und als Auszug.
      const { diff, ...rest } = JSON.parse(readFileSync(datei, 'utf8'));
      assert.deepEqual(rest, { head: BEW.headSha, basis: BEW.basisSha, dateien: ['a.txt'], vorn: 0, ausgelassen: [] });
      assert.match(diff, /^diff --git [^]*\n\+b\n$/);
      assert.deepEqual([readdirSync(auszug), readFileSync(join(auszug, 'a.txt'), 'utf8')], [['a.txt'], 'b\n']);
      return Buffer.from(`${antwort}\n`);
    },
    stoppe: async () => '',
  };
  try {
    const bew = await codeReview(eA, 'PROJ-1', pruefer, g, weg);
    assert.deepEqual([existsSync(datei), existsSync(auszug)], [false, false], 'nach dem Review weg');
    assert.deepEqual(bew, { ...BEW, quelle: 'lokal', modell: 'm' });
    const args = aufruf!.args;
    assert.deepEqual(args.slice(0, 8), ['-n', '-H', '-u', ich, '--', '/usr/bin/env', '-i', `--chdir=${auszug}`]);
    assert.ok(args.includes(`DIRIGENT_CODE_PRUEFER=${JSON.stringify(pruefer)}`) && args.includes('DIRIGENT_CODEX=/x/ersatz-codex'));
    assert.ok(args.includes('DIRIGENT_EIGENER_KLON=1') && args.includes(`DIRIGENT_REVIEW_DATEN=${datei}`));
    assert.ok(args.includes(`DIRIGENT_PRUEFER_HEIM=${agent}`)); // Prüfer-Heim von A = A's HOME
    const i = args.indexOf(systemProgramm('systemd-run'));
    assert.deepEqual(args.slice(i - 2, i + 5), [nodeVon(eA), join(code, HASH, 'src/agent-start.ts'), systemProgramm('systemd-run'), '--user', '--scope', '--quiet', '--collect']);
    assert.match(args[i + 5], new RegExp(`^--unit=dirigent-PROJ-1-review-\\d+-${HASH}$`));
    assert.deepEqual(args.slice(i + 6), ['--', nodeVon(eA), join(code, HASH, 'src/pruefer.ts'), 'review', '--json']);
    assert.ok(!args.includes(systemProgramm('bwrap')) && !args.join(' ').includes('geheimer-wert-s4'));
    assert.equal(String(aufruf!.stdin), '{"S4_PRUEFER_SCHLUESSEL":"geheimer-wert-s4"}\n');
    // Ausfall des Prüfers: Bewertung mit grund (Statistik „ausfall“); unbrauchbare Antwort: Fehler.
    antwort = JSON.stringify({ ok: false, quelle: 'lokal', grund: 'Timeout nach 300 s', dauerS: 300, tokens: null, cache: null, kostenUsd: null, basisSha: BEW.basisSha, headSha: BEW.headSha });
    const aus = await codeReview(eA, 'PROJ-1', pruefer, g, weg);
    assert.equal(aus.ok, false);
    assert.deepEqual([reviewStatistik(pruefer, aus).quelle, (reviewStatistik(pruefer, aus) as { grund?: string }).grund], ['ausfall', 'Timeout nach 300 s']);
    antwort = 'kein json';
    await assert.rejects(codeReview(eA, 'PROJ-1', pruefer, g, weg), /kein gültiges Review-JSON/);
    // Der Prüfer muss genau den Kopf und die Basis der Daten nennen.
    antwort = JSON.stringify({ ...BEW, quelle: 'lokal', basisSha: 'c'.repeat(40) });
    await assert.rejects(codeReview(eA, 'PROJ-1', pruefer, g, weg), new RegExp(`Basis c{40} statt der festgelegten ${BEW.basisSha}`));
    antwort = JSON.stringify({ ...BEW, quelle: 'lokal', headSha: 'c'.repeat(40) });
    await assert.rejects(codeReview(eA, 'PROJ-1', pruefer, g, weg), new RegExp(`Kopf c{40} statt ${BEW.headSha}`));
    assert.equal(existsSync(auszug), false);
    // Ein Fehler an jeder Stelle nach dem Anlegen lässt keinen Auszug liegen; gelaufen: der Prüfer selbst wurde gestartet.
    const zustand = pfade(eA, 'PROJ-1').zustand;
    const ex = exportVon(eA, 'PROJ-1');
    const sperre = (p: string) => { rmSync(p, { recursive: true, force: true }); writeFileSync(p, ''); };
    antwort = JSON.stringify({ ...BEW, quelle: 'lokal' });
    for (const [name, vor, imLauf, nach, gelaufen] of [
      ['Aufruf', () => rmSync(join(code, 'aktuell')), () => {}, () => symlinkSync(HASH, join(code, 'aktuell')), false],
      ['Schreiben', () => mkdirSync(join(zustand, 'review-daten.json')), () => {}, () => rmSync(join(zustand, 'review-daten.json'), { recursive: true }), false],
      ['Spiegeln davor', () => sperre(ex), () => {}, () => rmSync(ex), false],
      ['Spiegeln danach', () => { writeFileSync(join(zustand, 'x.md.gesendet'), 'x'); }, () => sperre(ex), () => { rmSync(ex); rmSync(join(zustand, 'x.md.gesendet')); }, true],
      ['Prüfer', () => {}, () => { throw new Error('Prüfer weg'); }, () => {}, true],
    ] as [string, () => void, () => void, () => void, boolean][]) {
      vor();
      let lief = false, da = false;
      const stoere = { ...weg, lauf: async (...x: Parameters<typeof weg.lauf>) => { lief = true; da = existsSync(join(auszug, 'a.txt')); const r = await weg.lauf(...x); imLauf(); return r; } };
      await assert.rejects(codeReview(eA, 'PROJ-1', pruefer, g, stoere), name);
      assert.deepEqual([lief, da, existsSync(auszug)], [gelaufen, gelaufen, false], name);
      nach();
    }
    assert.equal((await codeReview(eA, 'PROJ-1', pruefer, g, weg)).ok, true, 'danach geht es wieder');
  } finally {
    for (const [k, v] of [['S4_PRUEFER_SCHLUESSEL', alt.k], ['DIRIGENT_CODEX', alt.c]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
  }
  // Fremde Antwort Feld für Feld: falscher Anbieter, kaputte SHA, fremde Urteile und Typen werden abgewiesen, Zusatzfelder fallen weg.
  const codex = { anbieter: 'codex' as const };
  for (const kaputt of [{ quelle: 'claude' }, { headSha: 'HEAD' }, { basisSha: 'a'.repeat(39) }, { urteil: 'durchwinken' }, { urteil: 'ausfall' }, { blind: 'nein' }, { findings: [1] },
    { findings: Array(201).fill('x') }, { ok: 'ja' }, { ok: false }]) {
    assert.equal(pruefeReviewJson(JSON.stringify({ ...BEW, ...kaputt }), codex), null, JSON.stringify(kaputt));
  }
  assert.equal((pruefeReviewJson(JSON.stringify({ ...BEW, urteil: 'stopp' }), codex) as { urteil?: string }).urteil, 'stopp');
  // Zähler: negativ, riesig, Bruch oder Text gelten als fehlend (Dauer 0, sonst null), die Bewertung bleibt gültig.
  for (const [zahlen, erwartet] of [
    [{ dauerS: -5, tokens: -1, cache: 2e9, kostenUsd: -0.5 }, [0, null, null, null]],
    [{ dauerS: 86_401, tokens: 1.5, cache: '7', kostenUsd: 1e7 }, [0, null, null, null]],
    [{ dauerS: 86_400, tokens: 1e9, cache: 0, kostenUsd: 0.25 }, [86_400, 1e9, 0, 0.25]],
  ] as const) {
    const b = pruefeReviewJson(JSON.stringify({ ...BEW, ...zahlen }), codex)!;
    assert.deepEqual([b.ok, b.dauerS, b.tokens, b.cache, b.kostenUsd], [true, ...erwartet], JSON.stringify(zahlen));
  }
  assert.equal(pruefeReviewJson('[]', codex), null);
  assert.deepEqual(Object.keys(pruefeReviewJson(JSON.stringify({ ...BEW, boese: 1 }), codex)!).includes('boese'), false);

  const md = reviewMarkdown(codex, pruefeReviewJson(JSON.stringify(BEW), codex) as Extract<ReturnType<typeof pruefeReviewJson>, { ok: true }>);
  assert.match(md, new RegExp(`^Quelle: Codex\nHead-SHA: ${BEW.headSha}\n\nUrteil: freigabe\n`));
  rmSync(w, { recursive: true, force: true });
});

test('S4 Modell-Angebot: bei als_benutzer codex/agy als A aus /, Fehler nur als Kategorie; ohne als_benutzer wie bisher', async () => {
  const eA = { modell: 'opus', modell_bau: 'sonnet', zweitmeinung: { pruefer: [{ name: 'codex' }] }, als_benutzer: ich, agent_bereich: '/srv/d' } as Parameters<ReturnType<typeof modellAngebot>['angebot']>[0];
  const aufrufe: string[][] = [];
  const zustand: string[][] = [];
  const laufA = async (a: ReturnType<typeof alsA>, max?: number, frist?: number) => {
    const i = a.args.indexOf(systemProgramm('systemd-run'));
    assert.deepEqual(a.args.slice(i, i + 5), [systemProgramm('systemd-run'), '--user', '--scope', '--quiet', '--collect']);
    assert.match(a.args[i + 5], /^--unit=dirigent-angebot-(codex|agy|sh|bwrap)-\d+-\d+$/);
    assert.deepEqual(a.args.slice(i + 6, i + 8), ['-p', 'RuntimeMaxSec=30']);
    if (a.args.at(-3) === 'sh') { zustand.push(a.args.slice(i + 9)); return a.args.at(-1)!.includes('claude') ? 'bereit\n' : 'nicht_angemeldet\n'; }
    aufrufe.push([...a.args.slice(7, 8), ...a.args.slice(i + 8), String(max), String(frist)]);
    return a.args.at(-2) === 'debug' ? JSON.stringify({ models: [{ slug: 'gpt-a', visibility: 'list' }] }) : 'gemini-a\tA\n';
  };
  const gestoppt: string[] = [];
  const stoppeA = async (_e: unknown, s: string) => { gestoppt.push(s); return ''; };
  const lauf = async () => { throw new Error('Dienst-Lauf bei als_benutzer'); };
  const mA = modellAngebot({ laufA, lauf, stoppeA });
  const r = await mA.angebot(eA);
  assert.deepEqual([r.codex, r.agy], [{ modelle: ['gpt-a'] }, { modelle: ['gemini-a'] }]);
  // Anmeldung der Prüfer: claude und codex direkt als A, agy in A's Hülle mit verdecktem /run/user.
  assert.deepEqual([await mA.prueferZustand('claude', eA), await mA.prueferZustand('codex', eA), await mA.prueferZustand('agy', eA)], ['bereit', 'nicht_angemeldet', 'nicht_angemeldet']);
  assert.deepEqual(zustand.map((z) => z[0]).sort(), ['sh', 'sh', systemProgramm('bwrap')].sort());
  // Ein hängender Scope-Stop hält die Antwort nicht auf.
  const haengt = modellAngebot({ laufA: async () => { throw new Error('systemd-run (als A): Timeout nach 5000 ms'); }, lauf, stoppeA: () => new Promise<string>(() => {}) });
  assert.deepEqual([(await haengt.angebot(eA)).codex.fehler, await haengt.prueferZustand('claude', eA)], ['zeitlimit', 'unbekannt']);
  const grenzen = [String(4 * 1024 * 1024), '5000'];
  assert.deepEqual(aufrufe.sort(), [['--chdir=/', '--', 'agy', 'models', ...grenzen], ['--chdir=/', '--', 'codex', 'debug', 'models', ...grenzen]]);
  // Auch nach Erfolg wird der Scope aufgeräumt (Hintergrundprozesse von codex/agy).
  assert.deepEqual(gestoppt.map((s) => s.split('-')[2]).sort(), ['agy', 'bwrap', 'codex', 'sh', 'sh']);
  gestoppt.length = 0;
  // Fehler und Frist: Kategorie, und der Scope wird über A's systemctl gestoppt.
  const fehler = (m: string) => modellAngebot({ laufA: async () => { throw new Error(m); }, lauf, stoppeA }).angebot(eA);
  assert.equal((await fehler('systemd-run (als A): Timeout nach 5000 ms')).codex.fehler, 'zeitlimit');
  assert.ok(gestoppt.some((s) => /^dirigent-angebot-codex-/.test(s)) && gestoppt.some((s) => /^dirigent-angebot-agy-/.test(s)), gestoppt.join());
  assert.equal((await fehler('systemd-run (als A) gescheitert (Exit 1): Failed to find executable codex: No such file or directory')).codex.fehler, 'nicht_verbunden');
  assert.equal((await fehler('systemd-run (als A) gescheitert (Exit 1): nicht angemeldet')).agy.fehler, 'fehler');
  // brichAb während der Abfrage: Scope gestoppt.
  gestoppt.splice(0);
  let laeuft!: () => void;
  const gestartet = new Promise<void>((ok) => { laeuft = ok; });
  const m = modellAngebot({ laufA: (a) => { laeuft(); return new Promise((_, nein) => setTimeout(() => nein(new Error(`${a.args.at(-1)} (als A) gescheitert (Exit 1): gestoppt`)), 50)); }, lauf, stoppeA });
  const p = m.angebot(eA);
  await gestartet;
  m.brichAb();
  await p;
  assert.ok(gestoppt.length >= 1 && gestoppt.every((s) => s.startsWith('dirigent-angebot-')), gestoppt.join());
  // Ohne als_benutzer: der Dienst-Lauf, nie alsA.
  const ohne = await modellAngebot({ laufA: async () => { throw new Error('alsA ohne als_benutzer'); }, lauf: async () => 'x\ty\n' }).angebot({ ...eA, als_benutzer: undefined, agent_bereich: undefined });
  assert.deepEqual(ohne.agy, { modelle: ['x'] });
});

// Opt-in wie oben: Review-Pfad Ende-zu-Ende als A. Ersatz-codex in code/ (für A lesbar) gibt ein gültiges Review aus; pruefer.ts review --json
// läuft als A in A's Scope, der Dienst bekommt das Urteil nur über stdout, die Ablage bleibt leer. Kein echter Modell-Aufruf.
test('Opt-in-Probe S4: Code-Review als A über stdout, Ablage unberührt', { skip: brauche('DIRIGENT_PROBE_BENUTZER nicht gesetzt', !!PROBE, 'integration') }, async () => {
  const b = mkdtempSync('/var/tmp/dirigent-probe-s4-');
  chmodSync(b, 0o755);
  const w = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-probe-s4-wt-')));
  const e = { ...strengE(w), als_benutzer: PROBE, agent_bereich: b } as Einstellungen;
  const { agent, code } = bereich(e);
  legeCodeAb(e);
  chmodSync(b, 0o1777);
  try { await laufAlsA(alsA(e, '/usr/bin/mkdir', ['-m', '0700', agent])); } finally { chmodSync(b, 0o755); }
  console.log(`Wegwerf-Bereich ${b} (agent/ gehört ${PROBE}), Dienst-worktrees ${w}`);
  const { worktree, ablage } = pfade(e, 'PROJ-1');
  await helfer(e, 'mkdir', [ablage]);
  const g = (...args: string[]) => gitA(e, ['-C', worktree, '-c', 'user.name=probe', '-c', 'user.email=probe@example.invalid', ...args]);
  await gitA(e, ['init', '-q', '-b', 'agent/PROJ-1', worktree]);
  await helfer(e, 'schreibe', [join(worktree, 'a.txt')], 'a\n');
  await g('add', 'a.txt');
  await g('commit', '-qm', 'basis');
  await g('update-ref', 'refs/remotes/origin/main', 'HEAD');
  await helfer(e, 'schreibe', [join(worktree, 'a.txt')], 'b\n');
  await g('commit', '-qam', 'Session');
  const head = (await g('rev-parse', 'HEAD')).trim();
  const basis = (await g('rev-parse', 'HEAD~1')).trim();

  // Dienst-Repo mit dem importierten Stand (im Betrieb nimmEntgegen).
  const repo = join(w, 'repo');
  mkdirSync(repo);
  assert.equal(spawnSync('git', ['-C', repo, 'init', '-q', '-b', 'main']).status, 0);
  writeFileSync(join(w, 'x.bundle'), await laufAlsABytes(alsA(e, 'git', ['-C', worktree, 'bundle', 'create', '-', 'HEAD'])));
  assert.equal(spawnSync('git', ['-C', repo, 'fetch', '-q', join(w, 'x.bundle'), 'HEAD']).status, 0);

  const ersatz = join(code, 'probe-codex.mjs');
  writeFileSync(ersatz, [
    "import { accessSync, constants, readFileSync, writeFileSync } from 'node:fs';",
    'const a = process.argv.slice(2);',
    "const schreibbar = (p) => { try { accessSync(p, constants.W_OK); return true; } catch { return false; } };",
    "const prompt = readFileSync(0, 'utf8');",
    "writeFileSync(a[a.indexOf('-o') + 1], JSON.stringify({ urteil: 'freigabe', pflicht_aenderungen: [], findings: [`benutzer=${process.env.USER}`, `diff=${prompt.includes('+b')}`, `datei=${readFileSync('a.txt', 'utf8').trim()}`, `schreibbar=${schreibbar('.') || schreibbar('a.txt')}`], nicht_geprueft: [] }));",
    "console.log(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', exit_code: 0 } }));",
  ].join('\n'), { mode: 0o644 });
  const alt = process.env.DIRIGENT_CODEX;
  process.env.DIRIGENT_CODEX = `${nodeVon(e)} ${ersatz}`;
  try {
    const bew = await codeReview({ ...e, repo }, 'PROJ-1', { anbieter: 'codex' }, { sha: head, basis, pfade: ['a.txt'] });
    assert.ok(bew.ok, JSON.stringify(bew));
    assert.deepEqual([bew.urteil, bew.blind, bew.headSha, bew.findings], ['freigabe', false, head, [`benutzer=${PROBE}`, 'diff=true', 'datei=b', 'schreibbar=false']]);
    assert.deepEqual(await ablageZugriff(e).liste(ablage), []);
    assert.ok(!(await scopesA(e))?.some((u) => u.includes('-review-')), 'Review-Scope noch aktiv');
    console.log(`# Beweis: Review als ${PROBE}, Urteil ${bew.urteil}, Head ${head.slice(0, 9)}, Ablage leer`);
  } finally {
    if (alt === undefined) delete process.env.DIRIGENT_CODEX; else process.env.DIRIGENT_CODEX = alt;
  }

  // Modell-Angebot als A: ein hängendes Ersatz-codex in A's PATH (~/.local/bin); nach der Frist und nach brichAb ist der Scope weg.
  const bin = join(agent, '.local', 'bin');
  await helfer(e, 'mkdir', [bin]);
  await helfer(e, 'schreibe', [join(bin, 'codex')], '#!/bin/sh\nexec sleep 300\n');
  await laufAlsA(alsA(e, '/usr/bin/chmod', ['0755', join(bin, 'codex')]));
  const angebotAktiv = async () => (await scopesA(e, 'dirigent-angebot-codex-'))?.length ?? -1;
  const ma = modellAngebot({ fristMs: 2_000 });
  const t0 = Date.now();
  assert.equal((await ma.angebot(e)).codex.fehler, 'zeitlimit');
  assert.ok(Date.now() - t0 < 40_000, `Frist dauerte ${Date.now() - t0} ms`);
  // Der Stopp des Scopes nach der Frist läuft im Hintergrund (modelle.ts, finally): begrenzt warten wie unten nach brichAb.
  for (let i = 0; i < 100 && (await angebotAktiv()) !== 0; i++) await warte(100);
  assert.equal(await angebotAktiv(), 0, 'Angebots-Scope nach der Frist noch aktiv');
  const mb = modellAngebot({ fristMs: 60_000 });
  const p = mb.angebot(e);
  for (let i = 0; i < 100 && (await angebotAktiv()) < 1; i++) await warte(100);
  assert.equal(await angebotAktiv(), 1, 'Angebots-Scope läuft nicht');
  mb.brichAb();
  assert.equal((await p).codex.fehler, 'fehler');
  for (let i = 0; i < 100 && (await angebotAktiv()) !== 0; i++) await warte(100);
  assert.equal(await angebotAktiv(), 0, 'Angebots-Scope nach brichAb noch aktiv');
  console.log(`# Beweis: Angebot als ${PROBE} im Scope, nach Frist (${Date.now() - t0} ms gesamt) und brichAb gestoppt`);
  rmSync(w, { recursive: true, force: true });
});

// Opt-in, S5 Ende-zu-Ende: eine echte Demo-Instanz (node src/main.ts demo --trocken) als eigener Prozess mit als_benutzer = Probe-Benutzer.
// DEMO-1 läuft Plan → Freigabe (wie `demo ok`) → Bau → „In Review“, alles als A. Ohne root: Bereich und agent/ wie in den Proben oben,
// Demo-Ordner unter /var/tmp (für A durchquerbar). origin des Demo-Repos ist eine HTTPS-URL mit insteadOf auf origin.git (nur im Dienst-Repo).
// Stufe 1: A hat keinen Weg zu origin (keine insteadOf-Zeile, kein Schreibrecht): A klont aus dem Spiegel, committet nur (demo-claude mit
// DIRIGENT_OHNE_PUSH=1), der Dienst übernimmt per Bundle und pusht in origin.git; der Datei-Tracker der Demo hat keinen PR-Schritt
// (den zeigt uebernahme.test.ts mit gh-Attrappe). Jedes git des Dienstes geht durch einen Mitschnitt im PATH; keiner nennt A's Bereich.
test('Opt-in-Probe S5: Demo Ende-zu-Ende als A (Plan → Freigabe → Bau → Bundle → Dienst-Push → In Review)', { skip: brauche('DIRIGENT_PROBE_BENUTZER nicht gesetzt', !!PROBE, 'integration'), timeout: 600_000 }, async () => {
  const { createServer } = await import('node:net');
  const { spawn } = await import('node:child_process');
  const { openSync } = await import('node:fs');
  const { demoVorbereiten } = await import('./demo.ts');
  const { dateiTracker, gibPlanFrei } = await import('./tracker-datei.ts');
  const { ladeWorkflow } = await import('./config.ts');
  const b = mkdtempSync('/var/tmp/dirigent-probe-e2e-');
  const ordner = mkdtempSync('/var/tmp/dirigent-probe-demo-');
  for (const d of [b, ordner]) chmodSync(d, 0o755);
  const port = await new Promise<number>((ok) => { const s = createServer().listen(0, '127.0.0.1', () => { const p = (s.address() as { port: number }).port; s.close(() => ok(p)); }); });
  const dir = fileURLToPath(new URL('..', import.meta.url));
  demoVorbereiten({ ordner, dirigentDir: dir, port, trocken: true });
  const wf = join(ordner, 'WORKFLOW.md');
  const bare = join(ordner, 'origin.git');
  const url = 'https://github.com/probe/demo.git';
  const g = (cwd: string, ...args: string[]) => { const r = spawnSync('git', args, { cwd, encoding: 'utf8' }); assert.equal(r.status, 0, r.stderr); return r.stdout; };
  g(join(ordner, 'repo'), 'remote', 'set-url', 'origin', url);
  g(join(ordner, 'repo'), 'config', `url.${bare}.insteadOf`, url);
  assert.equal(spawnSync('chmod', ['-R', 'go-w', bare]).status, 0); // A darf origin nicht beschreiben: der Push kommt vom Dienst
  writeFileSync(wf, readFileSync(wf, 'utf8').replace('isolation = "streng"', `isolation = "streng"\nals_benutzer = "${PROBE}"\nagent_bereich = "${b}"`));
  const e = ladeWorkflow(wf).e;
  const { agent } = bereich(e);
  chmodSync(b, 0o1777);
  try { await laufAlsA(alsA(e, '/usr/bin/mkdir', ['-m', '0700', agent])); } finally { chmodSync(b, 0o755); }
  await laufAlsA(alsA(e, '/usr/bin/mkdir', ['-m', '0700', join(agent, 'worktrees')]));
  await laufAlsA(alsA(e, '/bin/sh', ['-c', 'cat > "$HOME/.gitconfig"'], { stdin: '[user]\n\tname = probe\n\temail = probe@example.invalid\n' }));
  console.log(`Wegwerf-Bereich ${b} (agent/ gehört ${PROBE}), Demo-Ordner ${ordner}, Port ${port}`);

  const bin = join(ordner, 'bin');
  const gitLog = join(ordner, 'git.log');
  const echtesGit = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  mkdirSync(bin);
  writeFileSync(join(bin, 'git'), `#!/bin/sh\nprintf '%s %s\\n' "$(pwd)" "$*" >> ${JSON.stringify(gitLog)}\nexec ${JSON.stringify(echtesGit)} "$@"\n`, { mode: 0o755 });
  writeFileSync(gitLog, '');
  const log = join(ordner, 'dienst.log');
  const fd = openSync(log, 'a');
  const kind = spawn(process.execPath, [fileURLToPath(new URL('./main.ts', import.meta.url)), 'demo', '--trocken', '--port', String(port), '--ordner', ordner],
    { stdio: ['ignore', fd, fd], env: { ...process.env, PATH: `${bin}:${process.env.PATH}` } });
  const tracker = dateiTracker(e.tracker as Parameters<typeof dateiTracker>[0]);
  const status = async () => (await tracker.staende(['DEMO-1']))[0]?.status;
  const seit = `@${Math.floor(Date.now() / 1000) - 1}`;
  const bis = async (ziel: string, ms: number) => {
    for (const ende = Date.now() + ms; Date.now() < ende; await warte(1000)) {
      if (kind.exitCode !== null) break;
      if ((await status()) === ziel) return true;
    }
    return false;
  };
  const rest = () => readFileSync(log, 'utf8').split('\n').slice(-30).join('\n');
  try {
    assert.ok(await bis('Blocked', 240_000), `DEMO-1 nicht auf Blocked (Plan): ${await status()}\n${rest()}`);
    console.log(`DEMO-1: ${gibPlanFrei(e, 'DEMO-1')}`);
    assert.ok(await bis('In Review', 300_000), `DEMO-1 nicht auf In Review: ${await status()}\n${rest()}`);
    const { worktree } = pfade(e, 'DEMO-1');
    const besitzer = (await laufAlsA(alsA(e, '/usr/bin/stat', ['-c', '%U %n', worktree, join(worktree, 'demo-DEMO-1.md'), join(worktree, '.git')]))).trim().split('\n');
    for (const z of besitzer) assert.ok(z.startsWith(`${PROBE} `), z);
    assert.throws(() => readdirSync(agent), /EACCES/);
    assert.equal(g(bare, 'log', '-1', '--format=%an %s', 'refs/heads/agent/DEMO-1').trim(), 'dirigent-demo DEMO-1: Trockenlauf');
    // Stufe 1: A's origin ist der Spiegel; der Stand auf origin ist genau der importierte Eingang im Dienst-Repo, die Übergabe ist vermerkt.
    assert.equal((await gitA(e, ['-C', worktree, 'config', '--get', 'remote.origin.url'])).trim(), spiegelUrl(e));
    const veroeffentlicht = g(bare, 'rev-parse', 'refs/heads/agent/DEMO-1').trim();
    assert.equal(g(join(ordner, 'repo'), 'rev-parse', 'refs/dirigent/eingang/DEMO-1').trim(), veroeffentlicht);
    assert.equal((await gitA(e, ['-C', worktree, 'rev-parse', 'HEAD'])).trim(), veroeffentlicht);
    const uebergabe = JSON.parse(readFileSync(join(pfade(e, 'DEMO-1').zustand, 'uebernahme.json'), 'utf8')) as { sha: string; stand: string; zweig: string }[];
    assert.deepEqual(uebergabe.map((x) => [x.zweig, x.sha, x.stand]), [['agent/DEMO-1', veroeffentlicht, 'fertig']]);
    assert.ok(readFileSync(gitLog, 'utf8').split('\n').some((z) => / push .* [0-9a-f]{40}:refs\/heads\/agent\/DEMO-1$/.test(z)), 'Push durch den Dienst');
    // Ein Trockenlauf dauert Sekunden: die Scopes stehen im Journal von A's Benutzer-systemd (Plan- und Bau-Lauf, Hülle in A's Bereich).
    // systemd ab etwa 256 schreibt „- [systemd-run] /usr/bin/bwrap …“, ältere (Ubuntu 24.04: 255) ohne das Präfix.
    let journal = '';
    let scopes: string[] = [];
    for (let i = 0; i < 10 && scopes.length < 2; i++, await warte(500)) {
      journal = await laufAlsA(alsA(e, 'journalctl', ['--user', '--no-pager', '-o', 'cat', `--since=${seit}`]));
      scopes = [...journal.matchAll(/^Started (dirigent_demo-DEMO-1-\d+-[0-9a-f]{16})\.scope - (?:\[systemd-run\] )?\/usr\/bin\/bwrap (.*)$/gm)]
        .filter((m) => m[2].includes(`${agent}/worktrees/DEMO-1`) && m[2].includes(`${bereich(e).code}/aktuell/bin/demo-claude.mjs`)).map((m) => m[1]);
    }
    assert.equal(scopes.length, 2, `${scopes.length} Scopes; Journalzeilen mit DEMO-1:\n${journal.split('\n').filter((z) => z.includes('DEMO-1') && /Started|scope/.test(z)).slice(0, 6).map((z) => z.slice(0, 400)).join('\n')}\n--- Ende:\n${journal.slice(-800)}`);
    const aufrufe = readFileSync(gitLog, 'utf8').trim().split('\n').filter(Boolean);
    assert.ok(aufrufe.length > 0);
    for (const z of aufrufe) assert.ok(!z.includes(agent), z);
    const kommentare = (await tracker.kommentare('DEMO-1')).map((k) => k.text.split('\n')[0]);
    console.log(`# Beweis: DEMO-1 In Review; Besitzer ${besitzer.join(' | ')}; Zweig agent/DEMO-1 auf origin = Eingang ${veroeffentlicht} (Bundle, Push durch den Dienst)`);
    console.log(`# Beweis: Scopes in ${PROBE}s systemd (Journal): ${scopes.join(', ')}`);
    console.log(`# Beweis: ${aufrufe.length} git-Aufrufe des Dienstes, keiner in ${agent}: ${[...new Set(aufrufe.map((z) => z.split(' ').slice(1, 3).join(' ')))].join(', ')}`);
    console.log(`# Kommentare: ${kommentare.join(' / ')}`);
  } finally {
    kind.kill('SIGTERM');
    for (let i = 0; i < 300 && kind.exitCode === null && kind.signalCode === null; i++) await warte(100);
    if (kind.exitCode === null && kind.signalCode === null) kind.kill('SIGKILL');
    for (const s of (await scopesA(e, 'dirigent')) ?? []) await stoppeScopeA(e, s).catch(() => {});
  }
  assert.deepEqual(await scopesA(e, 'dirigent'), []);
});
