import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brauche } from '../test/brauche.ts';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bereinigeGeheimnisse, bereinigeKommentar } from './bereinige.ts';
import { mitStrengerHuelle } from './lauf.ts';
import { huellenEnv, prueferBwrapArgs, prueferHeim } from './pruefer.ts';
import { prueferLoginCli } from './pruefer-login.ts';
import { moeglicheBereiche, zonenAus } from './stoppzonen.ts';

const bwrapDa = (() => { try { execFileSync('bwrap', ['--version']); return true; } catch { return false; } })();
const zonen = zonenAus(readFileSync(fileURLToPath(new URL('../test/chef.toml', import.meta.url)), 'utf8'), 'ops/chef.toml');

test('brauche: lokal Skip-Grund, im zuständigen CI-Job Fehler, erfüllt → kein Skip', () => {
  const vorher = { ci: process.env.DIRIGENT_CI, int: process.env.DIRIGENT_CI_INTEGRATION };
  try {
    delete process.env.DIRIGENT_CI; delete process.env.DIRIGENT_CI_INTEGRATION;
    assert.equal(brauche('x fehlt', true), false);
    assert.equal(brauche('x fehlt', false), 'x fehlt');
    assert.equal(brauche('y fehlt', false, 'integration'), 'y fehlt');
    process.env.DIRIGENT_CI = '1';
    assert.throws(() => brauche('x fehlt', false), /Voraussetzung fehlt im CI \(ci\): x fehlt/);
    assert.equal(brauche('y fehlt', false, 'integration'), 'y fehlt');
    delete process.env.DIRIGENT_CI; process.env.DIRIGENT_CI_INTEGRATION = '1';
    assert.throws(() => brauche('x fehlt', false), /\(ci\)/);
    assert.throws(() => brauche('y fehlt', false, 'integration'), /\(integration\)/);
  } finally {
    for (const [k, v] of [['DIRIGENT_CI', vorher.ci], ['DIRIGENT_CI_INTEGRATION', vorher.int]] as const) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
});

// Hülle: der D-Bus-Ordner des Benutzers ist leer (die Session startet nichts außerhalb der Hülle).
test('mitStrengerHuelle: --tmpfs /run/user/<uid> (als A ungeprüft, sonst nur wenn der Ordner existiert)', () => {
  const s = { home: '/h', worktrees: '/w', dirigentDir: '/d', gitDir: '/g', frei: [], worktree: '/w/T-1', ablage: '/w/T-1.ablage', zustand: '/w/.dirigent/T-1' };
  const tmpfs = (a: string[]) => a.flatMap((x, i) => (x === '--tmpfs' ? [a[i + 1]] : []));
  assert.ok(tmpfs(mitStrengerHuelle('true', [], { ...s, uid: 4242, try: true }, false, false)[1]).includes('/run/user/4242'));
  assert.ok(!tmpfs(mitStrengerHuelle('true', [], { ...s, uid: 4242 }, false, false)[1]).includes('/run/user/4242')); // Ordner fehlt, nicht try
  assert.ok(!tmpfs(mitStrengerHuelle('true', [], s, false, false)[1]).some((x) => x.startsWith('/run/user/')));
});

test('mitStrengerHuelle in echtem bwrap: /run/user/<uid> ist leer', { skip: brauche('bwrap fehlt', bwrapDa) }, () => {
  const uid = process.getuid!();
  const r = mkdtempSync(join(tmpdir(), 'hrt-'));
  try {
    for (const d of ['home', 'wt/T-1', 'wt/T-1.ablage', 'wt/.dirigent/T-1', 'repo/.git']) mkdirSync(join(r, d), { recursive: true });
    const [b, a] = mitStrengerHuelle('sh', ['-c', `ls -A /run/user/${uid} | wc -l`], {
      home: join(r, 'home'), worktrees: join(r, 'wt'), dirigentDir: join(r, 'repo'), gitDir: join(r, 'repo/.git'), frei: [],
      worktree: join(r, 'wt/T-1'), ablage: join(r, 'wt/T-1.ablage'), zustand: join(r, 'wt/.dirigent/T-1'), uid, try: true,
    });
    assert.equal(execFileSync(b, a, { encoding: 'utf8' }).trim(), '0');
  } finally { rmSync(r, { recursive: true, force: true }); }
});

test('huellenEnv: --clearenv und je Variable ein --setenv; Tokens und fremde Variablen kommen nie hinein', () => {
  const quelle = { PATH: '/p', LANG: 'de_DE', TERM: 'xterm', GITHUB_TOKEN: 'ghp_geheim', YOUTRACK_TOKEN: 'perm:geheim', ANTHROPIC_API_KEY: 'sk-geheim', CLAUDE_CODE_EFFORT_LEVEL: 'high' };
  const args = huellenEnv('/h', 'codex', quelle);
  assert.equal(args[0], '--clearenv');
  const setz = Object.fromEntries(args.flatMap((x, i) => (x === '--setenv' ? [[args[i + 1], args[i + 2]]] : [])));
  assert.deepEqual(setz, { PATH: '/p', HOME: '/h', LANG: 'de_DE', TERM: 'xterm' });
  assert.ok(!args.join(' ').includes('geheim'));
  assert.equal(Object.fromEntries(huellenEnv('/h', 'claude', quelle).flatMap((x, i, a) => (x === '--setenv' ? [[a[i + 1], a[i + 2]]] : [])) as [string, string][]).CLAUDE_CODE_EFFORT_LEVEL, 'high');
});

// Prüfer-Heim: die Anmelde-Pfade kommen beschreibbar aus dem Heim; die echten Ordner im HOME werden nie eingebunden (HOME ist tmpfs).
test('prueferBwrapArgs: Bind aus dem Prüfer-Heim auf <home>/<name>, echte Ordner nie gebunden, nur vorhandene, clearenv vorn', () => {
  const home = mkdtempSync(join(tmpdir(), 'hrt-home-'));
  const heim = mkdtempSync(join(tmpdir(), 'hrt-heim-'));
  try {
    for (const d of ['.codex', '.claude', '.gemini']) mkdirSync(join(home, d), { recursive: true }); // echte Ordner des Benutzers
    for (const d of ['.codex', '.claude']) mkdirSync(join(heim, d), { recursive: true });
    mkdirSync(join(home, 'wt/T-1'), { recursive: true });
    writeFileSync(join(heim, '.claude.json'), '{}');
    const bind = (art: string, a: string[]) => a.flatMap((x, i) => (x === art && a[i + 2].startsWith(`${home}/.`) ? [[a[i + 1], a[i + 2]]] : []));
    const cwd = join(home, 'wt/T-1');
    const args = (anbieter: 'codex' | 'claude' | 'agy') => prueferBwrapArgs({ home, uid: undefined, cwd, anbieter, heim, env: { PATH: '/p' } });
    const codex = args('codex');
    assert.equal(codex[0], '--clearenv');
    assert.deepEqual(bind('--bind', codex), [[join(heim, '.codex'), join(home, '.codex')]]);
    assert.deepEqual(bind('--bind', args('claude')), [[join(heim, '.claude'), join(home, '.claude')], [join(heim, '.claude.json'), join(home, '.claude.json')]]);
    assert.deepEqual(bind('--bind', args('agy')), []); // .gemini fehlt im Heim; der echte Ordner bleibt draußen
    for (const a of [codex, args('claude'), args('agy')]) {
      assert.equal(bind('--ro-bind', a).filter(([q]) => q.startsWith(join(home, '.codex')) || q.startsWith(join(home, '.claude')) || q.startsWith(join(home, '.gemini'))).length, 0);
      assert.ok(!a.includes(join(home, '.claude.json')) || a.indexOf(join(home, '.claude.json')) === a.indexOf(join(heim, '.claude.json')) + 1);
    }
  } finally { rmSync(home, { recursive: true, force: true }); rmSync(heim, { recursive: true, force: true }); }
});

test('prueferBwrapArgs: Heim aus DIRIGENT_PRUEFER_HEIM bzw. Standard unter ~/.local/state/dirigent/pruefer', () => {
  assert.equal(prueferHeim({ DIRIGENT_PRUEFER_HEIM: '/x/heim' }), '/x/heim');
  assert.equal(prueferHeim({}), join(homedir(), '.local/state/dirigent/pruefer'));
});

test('prueferBwrapArgs in echtem bwrap: Umbenennen auf <heim>/.codex/auth.json landet im Heim, der echte HOME-Ordner bleibt unberührt', { skip: brauche('bwrap fehlt', bwrapDa) }, () => {
  const home = mkdtempSync(join(tmpdir(), 'hrt-home-'));
  const heim = mkdtempSync(join(tmpdir(), 'hrt-heim-'));
  try {
    mkdirSync(join(home, '.codex'), { recursive: true });
    writeFileSync(join(home, '.codex/auth.json'), 'echt');
    writeFileSync(join(home, '.codex/config.toml'), 'echt');
    mkdirSync(join(heim, '.codex'), { recursive: true });
    writeFileSync(join(heim, '.codex/auth.json'), 'b');
    mkdirSync(join(home, 'wt/T-1'), { recursive: true });
    const args = prueferBwrapArgs({ home, uid: undefined, cwd: join(home, 'wt/T-1'), anbieter: 'codex', heim });
    const c = `${home}/.codex`;
    execFileSync('bwrap', [...args, '--', 'sh', '-c', `echo z > ${c}/auth.tmp && mv ${c}/auth.tmp ${c}/auth.json; echo neu > ${c}/config.toml`], { encoding: 'utf8' });
    assert.equal(readFileSync(join(heim, '.codex/auth.json'), 'utf8').trim(), 'z'); // Erneuerung bleibt im Heim
    assert.equal(readFileSync(join(heim, '.codex/config.toml'), 'utf8').trim(), 'neu');
    assert.equal(readFileSync(join(home, '.codex/auth.json'), 'utf8'), 'echt'); // echter Ordner unberührt
    assert.equal(readFileSync(join(home, '.codex/config.toml'), 'utf8'), 'echt');
    assert.deepEqual(readdirSync(join(home, '.codex')).sort(), ['auth.json', 'config.toml']);
  } finally { rmSync(home, { recursive: true, force: true }); rmSync(heim, { recursive: true, force: true }); }
});

// `dirigent pruefer-login`: nachgebautes codex/claude im PATH; richtiges HOME, Heim 0700.
test('pruefer-login: codex login mit CODEX_HOME=<heim>/.codex (HOME unverändert), claude auth login mit HOME=<heim>, Heim 0700; unbekannter Name → Aufruf', () => {
  const d = mkdtempSync(join(tmpdir(), 'hrt-login-'));
  try {
    mkdirSync(join(d, 'bin'));
    for (const n of ['codex', 'claude']) {
      writeFileSync(join(d, 'bin', n), `#!/bin/sh\necho "$0 $* HOME=$HOME CODEX_HOME=$CODEX_HOME" >> '${d}/log'\n`);
      chmodSync(join(d, 'bin', n), 0o755);
    }
    const heim = join(d, 'heim');
    const env = { PATH: `${join(d, 'bin')}:${process.env.PATH}`, LANG: 'de_DE.UTF-8', DIRIGENT_PRUEFER_HEIM: heim, HOME: '/echtes/home', CODEX_HOME: '/fremd/codex', DISPLAY: ':0' };
    const still = (f: () => number) => { const l = console.log, e = console.error; console.log = () => {}; console.error = () => {}; try { return f(); } finally { console.log = l; console.error = e; } };
    assert.equal(still(() => prueferLoginCli(['codex'], env)), 0);
    assert.equal(still(() => prueferLoginCli(['claude'], env)), 0);
    assert.equal(statSync(heim).mode & 0o777, 0o700);
    const log = readFileSync(join(d, 'log'), 'utf8').trim().split('\n');
    // codex: HOME bleibt (Standardbrowser des Desktops), Anmeldung über CODEX_HOME im Heim; claude: HOME im Heim.
    assert.match(log[0], /codex login HOME=\/echtes\/home CODEX_HOME=.*\/heim\/\.codex$/);
    assert.equal(statSync(join(heim, '.codex')).mode & 0o777, 0o700);
    // Ein schon gesetztes CODEX_HOME wird für codex überschrieben (oben), bei claude nur durchgereicht.
    assert.match(log[1], /claude auth login HOME=.*\/heim CODEX_HOME=\/fremd\/codex$/);
    assert.equal(still(() => prueferLoginCli(['agy'], env)), 1);
    assert.equal(still(() => prueferLoginCli([], env)), 1);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// agy fände den echten Schlüsselbund über /run/user/<uid>/bus; Anmeldung darum in der Prüfer-Hülle (verdeckt /run/user).
test('pruefer-login agy: bwrap <Prüfer-Hülle agy> -- agy login --no-browser, <heim>/.gemini auf ~/.gemini, /run/user verdeckt', () => {
  const d = mkdtempSync(join(tmpdir(), 'hrt-login-agy-'));
  try {
    mkdirSync(join(d, 'bin'));
    writeFileSync(join(d, 'bin', 'bwrap'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${d}/args'\n`);
    chmodSync(join(d, 'bin', 'bwrap'), 0o755);
    const heim = join(d, 'heim');
    const env = { PATH: `${join(d, 'bin')}:${process.env.PATH}`, LANG: 'de_DE.UTF-8', DIRIGENT_PRUEFER_HEIM: heim, HOME: '/echtes/home' };
    const l = console.log; console.log = () => {};
    const args = (name: string) => { assert.equal(prueferLoginCli([name], env), 0); return readFileSync(join(d, 'args'), 'utf8').trim().split('\n'); };
    let a: string[];
    try { a = args('agy'); assert.deepEqual(args('carbon'), a); } finally { console.log = l; } // carbon: alter Name
    assert.deepEqual(a.slice(-4), ['--', 'agy', 'login', '--no-browser']);
    assert.ok(a.join(' ').includes(`--bind ${heim}/.gemini /echtes/home/.gemini`), a.join(' '));
    assert.ok(a.join(' ').includes('--tmpfs /echtes/home'));
    assert.equal(a[0], '--clearenv');
    const uid = process.getuid?.();
    if (uid !== undefined && existsSync(`/run/user/${uid}`)) assert.ok(a.join(' ').includes(`--tmpfs /run/user/${uid}`));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// codex läuft im Betrieb in bwrap mit -s danger-full-access (eigene Sandbox bräuchte verschachtelte User-Namespaces) und ohne Rückfragen.
test('Prüfer codex im Betrieb: bwrap <Hülle> -- codex exec -s danger-full-access -c approval_policy="never"; Token nicht in der Umgebung', () => {
  const d = mkdtempSync(join(tmpdir(), 'hrt-bw-'));
  try {
    const log = join(d, 'log');
    mkdirSync(join(d, 'bin'));
    writeFileSync(join(d, 'bin/bwrap'), `#!/bin/sh\nprintf '%s\\n' "$@" > '${log}'\nenv > '${log}.env'\nexit 1\n`);
    chmodSync(join(d, 'bin/bwrap'), 0o755);
    const ablage = join(d, 'ablage');
    mkdirSync(ablage);
    writeFileSync(join(ablage, '1-plan.md'), 'Plan');
    const env = { ...process.env, PATH: `${join(d, 'bin')}:${process.env.PATH}`, DIRIGENT_PRUEFER: 'codex', DIRIGENT_OHNE_SYSTEMD: '1', GITHUB_TOKEN: 'ghp_geheim' };
    delete (env as Record<string, string | undefined>).DIRIGENT_CODEX;
    spawnSync(process.execPath, [fileURLToPath(new URL('./pruefer.ts', import.meta.url)), 'zweitmeinung', ablage], { cwd: d, env, encoding: 'utf8', timeout: 60_000 });
    const a = readFileSync(log, 'utf8').split('\n');
    const i = a.indexOf('--');
    assert.deepEqual(a.slice(i + 1, i + 3), ['codex', 'exec']);
    assert.ok(a.includes('danger-full-access') && !a.includes('read-only') && a.includes('approval_policy="never"'));
    assert.ok(!a.includes('--skip-git-repo-check'), 'nur im Auszug des Reviews mit als_benutzer');
    assert.ok(a.includes('--clearenv') && a.includes('--setenv'));
    assert.ok(!readFileSync(`${log}.env`, 'utf8').includes('ghp_geheim'));
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// Bereinigung: eine Stelle für Muster und Formatierung.
test('bereinigeKommentar: Tokens, URL-Geheimnisse und JSON-Felder fallen weg, Zeilen und Zitate bleiben', () => {
  const t = bereinigeKommentar('> Plan\n> curl -H "Authorization: Bearer abc123" https://x.example/a?token=1&b=2\nperm:xyz ghp_ABCdef sk-ant-1 {"password":"pw"} https://u:pw@h.example/p', ['GEHEIMWERT']);
  assert.ok(!/abc123|token=1|xyz|ghp_ABC|sk-ant|"pw"|u:pw|GEHEIMWERT/.test(t), t);
  assert.ok(t.startsWith('> Plan\n> curl'));
  assert.equal(bereinigeKommentar('mit GEHEIMWERT drin', ['GEHEIMWERT']), 'mit *** drin');
  assert.equal(bereinigeGeheimnisse('https://x.example/a?b=1 und /p?q', { query: 'alle' }), 'https://x.example/a und /p');
  assert.equal(bereinigeGeheimnisse('HTTPS://x.example/a?b=1?c (http://y/z) /p?q', { query: 'url' }), 'HTTPS://x.example/a (http://y/z) /p?q');
  const t0 = performance.now(); // Laufzeit linear (vorher quadratisch)
  bereinigeKommentar('https://'.repeat(100_000));
  assert.ok(performance.now() - t0 < 2_000);
});

test('Boot-Regel: bereinige.ts und update-bootstrap.ts importieren nur node:* (und die node-only Module, die update-bootstrap schon vorher brauchte)', () => {
  for (const f of ['bereinige.ts', 'update-bootstrap.ts']) {
    const q = readFileSync(new URL(`./${f}`, import.meta.url), 'utf8');
    for (const m of q.matchAll(/^import[^'"\n]*['"]([^'"]+)['"]/gm)) assert.match(m[1], /^(node:|\.\/(bereinige|limit|prozess)\.ts$)/, `${f}: ${m[1]}`);
  }
  assert.match(readFileSync(new URL('./update-bootstrap.ts', import.meta.url), 'utf8'), /bereinige/);
});

// S3: Bereiche kommen aus den Dateien des Plans und den Zonen, nie aus Text.
test('moeglicheBereiche: alle Bereiche der Plan-Dateien inklusive fester Zonen, leer ohne Zonen-Treffer', () => {
  assert.deepEqual(moeglicheBereiche(['README.md'], zonen), []);
  assert.deepEqual(moeglicheBereiche(['apps/web/src/lib/stores/consent.svelte.ts'], zonen), ['dsgvo']);
  assert.ok(moeglicheBereiche(['apps/api/.env.local', 'README.md'], zonen).includes('env'));
  assert.deepEqual(moeglicheBereiche([], zonen), []);
});
