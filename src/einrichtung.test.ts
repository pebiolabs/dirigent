// Werkzeuge für Sessions (als_benutzer): Befehl `einrichtung`, isolation_pfade, unveränderte Session-Hülle. Echtes bwrap, ohne zweiten Benutzer (test/als-ich.ts).
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { alsIch, einstellungen, HASH, welt } from '../test/als-ich.ts';
import { brauche } from '../test/brauche.ts';
import { WORKFLOW } from '../test/konfig.ts';
import { agentEinrichten } from './agent-einrichten.ts';
import { alsA, bereich, systemProgramm, type AlsAAufruf, type AWeg } from './als-benutzer.ts';
import { pfade, sperreZustand } from './arbeitsplatz.ts';
import { pruefeWorkflowText, type Einstellungen } from './config.ts';
import { dirigent, type Tracker } from './dirigent.ts';
import { doctor } from './doctor.ts';
import { einrichtungHuelle, einrichtungOffen, fuehreEinrichtungAus } from './einrichtung.ts';
import { DOCKER_SOCK, HOME_LESEN, huelle, SSH_CONF_D } from './lauf.ts';
import { TEXTE } from './texte.ts';

const bwrapDa = (() => { try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const mitBwrap = { skip: brauche('bwrap fehlt', bwrapDa) };
const T = 'PROJ-1';
const ich = userInfo().username;
const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const mitA = (zusatz: string, sprache = 'de') => WORKFLOW.replace(/^(?:freigebbare_workflows|testdb|testdb_ab|stoppzonen_datei) = .*\n/gm, '').replace('sprache = "de"', `sprache = "${sprache}"`)
  .replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "nobody"\n${zusatz}`);
const keine = async () => [];

async function zuhause(t: TestContext) {
  const x = await welt(t);
  for (const id of [T, 'PROJ-2']) { const p = pfade(x.e, id); mkdirSync(p.worktree, { recursive: true }); mkdirSync(p.ablage); }
  writeFileSync(join(pfade(x.e, 'PROJ-2').worktree, 'fremd'), 'fremd');
  return x;
}

// Fest hingeschriebene Liste (Stand vor dem Schlüssel einrichtung): das HOME der Session als A bleibt flüchtig, nur diese Orte sind dauerhaft.
test('Session als A: alle bwrap-Argumente wie bisher (leeres HOME mit festen Listen, dazu isolation_pfade)', () => {
  const e = { ...einstellungen('/var/tmp/gibt-es-nicht', ich), isolation_pfade: ['/srv/frei'], einrichtung: 'true' } as Einstellungen;
  const { agent, code, export: ex } = bereich(e);
  const { worktree, ablage } = pfade(e, T);
  const versuch = (art: string, ...p: string[]) => p.flatMap((x) => [`${art}-try`, x, x]);
  assert.deepEqual(huelle(e, T, 'claude', ['-p'], HASH), [systemProgramm('bwrap'), [
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
    ...(existsSync(DOCKER_SOCK) ? ['--bind', '/dev/null', DOCKER_SOCK] : []), ...(existsSync(SSH_CONF_D) ? ['--tmpfs', SSH_CONF_D] : []), '--tmpfs', `/run/user/${process.getuid!()}`,
    '--tmpfs', agent, ...versuch('--ro-bind', ...['.local', '.nvm', '.gitconfig', '.config/git', '.npmrc'].map((x) => join(agent, x)), join(code, HASH)),
    ...versuch('--bind', ...['.claude', '.claude.json', '.cache', '.npm', '.local/share/pnpm', '.codex', '.gemini'].map((x) => join(agent, x)), '/srv/frei'),
    '--tmpfs', join(agent, 'worktrees'), ...versuch('--bind', worktree, ablage), ...versuch('--ro-bind', join(ex, T)), '--', 'claude', '-p',
  ]]);
});

// Fest hingeschriebene Liste vom Stand davor: Reihenfolge und Inhalt ohne Session-Benutzer dürfen sich nicht ändern.
test('ohne als_benutzer: alle bwrap-Argumente wie bisher (leeres HOME mit festen Listen)', (t) => {
  const w = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-zuhause-')));
  t.after(() => rmSync(w, { recursive: true, force: true }));
  const e = { ...einstellungen(w, ''), als_benutzer: undefined, agent_bereich: undefined } as Einstellungen;
  const { worktree, ablage, zustand } = pfade(e, T);
  const gd = join(e.repo, '.git');
  for (const d of [worktree, ablage, zustand, join(gd, 'hooks')]) mkdirSync(d, { recursive: true });
  writeFileSync(join(gd, 'config'), '');
  const h = homedir();
  const bind = (art: string, ...p: string[]) => p.filter((x) => existsSync(x)).flatMap((x) => [art, x, x]);
  const run = `/run/user/${process.getuid!()}`;
  assert.deepEqual(huelle(e, T, 'claude', ['-p']), ['bwrap', [
    '--ro-bind', '/', '/', '--dev', '/dev', '--proc', '/proc', '--tmpfs', '/tmp',
    ...(existsSync(DOCKER_SOCK) ? ['--bind', '/dev/null', DOCKER_SOCK] : []), ...(existsSync(SSH_CONF_D) ? ['--tmpfs', SSH_CONF_D] : []), ...(existsSync(run) ? ['--tmpfs', run] : []),
    '--tmpfs', h, ...bind('--ro-bind', ...['.local', '.nvm', '.gitconfig', '.config/git', '.npmrc'].map((x) => join(h, x)), dirname(dirname(MAIN))),
    ...bind('--bind', ...['.claude', '.claude.json', '.cache', '.npm', '.local/share/pnpm', '.config/gh', '.codex', '.gemini'].map((x) => join(h, x)), gd),
    '--tmpfs', e.worktrees, ...bind('--bind', worktree, ablage), ...bind('--ro-bind', join(gd, 'config'), join(gd, 'hooks'), zustand), '--', 'claude', '-p',
  ]]);
});

test('Konfiguration: einrichtung nur mit als_benutzer (DE/EN), leer erlaubt, sonst Text; ohne Schlüssel unverändert', () => {
  assert.equal(pruefeWorkflowText(WORKFLOW).e.einrichtung, undefined);
  assert.throws(() => pruefeWorkflowText(WORKFLOW.replace('sprache = "de"', 'sprache = "de"\neinrichtung = "x"')), /einrichtung gilt nur zusammen mit session_benutzer/);
  assert.throws(() => pruefeWorkflowText(WORKFLOW.replace('sprache = "de"', 'sprache = "en"\neinrichtung = "x"')), /einrichtung only works together with session_benutzer/);
  assert.throws(() => pruefeWorkflowText(mitA('einrichtung = 5')), /einrichtung ist kein Text/);
  assert.equal(pruefeWorkflowText(mitA('einrichtung = "a && b"')).e.einrichtung, 'a && b');
  const leer = pruefeWorkflowText(mitA('einrichtung = ""')).e;
  assert.deepEqual([leer.einrichtung, einrichtungOffen(leer), einrichtungOffen({ worktrees: '/gibt/es/nicht' })], ['', false, false]);
});

test('einrichtung in echtem bwrap: Werkzeug nach .local, Cache über isolation_pfade dauerhaft, sonst flüchtig; Stand erst nach Erfolg', mitBwrap, async (t) => {
  const { e: basis, agent } = await zuhause(t);
  const cache = join(agent, 'werk-cache');
  const e = { ...basis, isolation_pfade: [cache], einrichtung: `mkdir -p ~/.local/bin ~/.local/werk/bin ~/werk-cache && printf '#!/bin/sh\\necho NEU\\n' > ~/.local/werk/bin/neu && chmod +x ~/.local/werk/bin/neu && ln -sfn ../werk/bin/neu ~/.local/bin/neu
    ls ~/worktrees | wc -l > ~/tickets; (echo x > ${basis.repo}/x) 2>/dev/null && touch ~/FEHLER; true` } as Einstellungen;
  const session = async (skript: string) => { const [b, a] = huelle(e, T, 'sh', ['-c', skript], HASH); return (await alsIch.lauf(alsA(e, b, a, { cwd: agent }), undefined, 20_000)).toString('utf8'); };
  assert.equal(einrichtungOffen(e), true);
  assert.equal(await fuehreEinrichtungAus(e, 'de', alsIch, keine), null);
  assert.equal(einrichtungOffen(e), false);
  assert.equal(readFileSync(join(agent, 'tickets'), 'utf8').trim(), '0');
  assert.ok(!existsSync(join(agent, 'FEHLER')) && !existsSync(join(basis.repo, 'x')));
  assert.equal(await session(`neu; (echo x > ~/.local/werk/bin/neu) 2>/dev/null || echo ZU; echo c > ${cache}/x; mkdir -p ~/go ~/.config/systemd/user; echo x > ~/.curlrc; echo x > ~/.config/systemd/user/x.service; ls ~/worktrees`), `NEU\nZU\n${T}\n${T}.ablage\n`);
  assert.equal(await session(`cat ${cache}/x`), 'c\n'); // nächster Lauf
  for (const x of ['go', '.curlrc', '.config']) assert.equal(existsSync(join(agent, x)), false, x);

  assert.equal(einrichtungOffen({ ...e, einrichtung: 'true' }), true); // geändert
  const kaputt = { ...e, einrichtung: 'echo GRUND; false' } as Einstellungen;
  assert.match(await fuehreEinrichtungAus(kaputt, 'de', alsIch, keine) ?? '', /einrichtung gescheitert: [^]*GRUND[^]*startet der Dienst keine Sessions/);
  assert.deepEqual([einrichtungOffen(kaputt), einrichtungOffen(e)], [true, true]); // auch der frühere Stand ist weg
});

test('isolation_pfade mit als_benutzer: Programm- und Konfigurationsorte abgewiesen (DE/EN, mit Ausweg), Cache-Ordner erlaubt; ohne als_benutzer wie bisher', () => {
  const b = '/srv/dirigent';
  const mit = (p: string, sprache = 'de') => () => pruefeWorkflowText(mitA(`agent_bereich = "${b}"\nisolation_pfade = ["/opt/ok", "${p}"]`, sprache)).e.isolation_pfade;
  const nein = (p: string) => assert.throws(mit(p), /isolation_pfade: .* überschneidet sich mit .*Ausweg: .*\/srv\/dirigent\/agent\/go-cache/, p);
  const orte = [...HOME_LESEN, '.config', '.claude', '.claude.json', '.codex', '.gemini', '.ssh', '.gnupg', 'worktrees'].map((x) => `${b}/agent/${x}`).concat(`${b}/code`, `${b}/export`, `${b}/spiegel.git`);
  for (const o of orte) { nein(o); nein(`${o}/darunter`); }
  for (const p of [`${b}/agent`, b, '/srv', '/']) nein(p); // HOME von A und alles darüber
  nein(`${b}/agent/.local/share/pnpm`); // keine Ausnahme unter .local
  for (const p of [`${b}/agent/cache/../.local/bin`, `${b}//agent///.config`, `${b}/agent/.ssh/`, `/opt/../srv/dirigent/agent/`]) nein(p);
  assert.throws(mit(`${b}/agent/.local/x`, 'en'), /overlaps .*Instead: point the tool's cache setting to a folder of its own/);
  // Verzeichnisgrenzen: gleicher Anfang des Namens ist kein Treffer.
  for (const p of [`${b}/agentur`, `${b}/agent/.local2`, `${b}/agent/.config-werk`, `${b}/codex`, `${b}/agent/go-cache`, `${b}/agent/.cargo/registry`, '/srv/dirigent2', '/opt/cache']) assert.deepEqual(mit(p)(), ['/opt/ok', p]);
  // Vorgabe-Bereich gilt auch ohne agent_bereich.
  assert.throws(() => pruefeWorkflowText(mitA('isolation_pfade = ["/var/lib/dirigent/agent/.local"]')), /überschneidet sich mit \/var\/lib\/dirigent\/agent\/\.local/);
  for (const p of ['/', '/var/lib/dirigent/agent/.local', `${homedir()}/.config`, '/a//../b']) {
    assert.deepEqual(pruefeWorkflowText(WORKFLOW.replace('isolation = "docker-sperre"', `isolation = "streng"\nisolation_pfade = ["${p}"]`)).e.isolation_pfade, [p], p);
  }
});

test('einrichtung: gleiche Sperre wie der Dienst in beide Richtungen, aktive oder unbekannte Scopes → Abbruch ohne Lauf, Stand vorher gelöscht', async (t) => {
  const { e: basis } = await welt(t);
  const e = { ...basis, einrichtung: 'true' } as Einstellungen;
  const aufrufe: AlsAAufruf[] = [];
  const gestoppt: string[] = [];
  let imLauf = () => {};
  const weg: AWeg = { lauf: async (a) => { aufrufe.push(a); imLauf(); return Buffer.alloc(0); }, stoppe: async (_e, s) => { gestoppt.push(s); return ''; } };

  const dienst = sperreZustand(e.worktrees, 'dienst');
  assert.match(await fuehreEinrichtungAus(e, 'de', weg, keine) ?? '', /läuft bereits[^]*Dienst erst stoppen/);
  assert.match(await fuehreEinrichtungAus(e, 'en', weg, keine) ?? '', /Stop the service first/);
  dienst();
  assert.match(await fuehreEinrichtungAus(e, 'de', weg, async () => null) ?? '', /nicht abrufbar/);
  assert.match(await fuehreEinrichtungAus(e, 'de', weg, async () => ['dirigent-PROJ-1-1-x.scope']) ?? '', /dirigent-PROJ-1-1-x\.scope/);
  assert.equal(aufrufe.length, 0);

  imLauf = () => {
    assert.equal(einrichtungOffen(e), true, 'Stand vor dem Lauf gelöscht');
    assert.throws(() => sperreZustand(e.worktrees, 'dienst'), /läuft bereits/); // so nimmt main.ts sie beim Dienststart
  };
  for (let i = 0; i < 2; i++) assert.equal(await fuehreEinrichtungAus(e, 'de', weg, keine), null); // zweites Mal: Stand war da
  assert.equal(einrichtungOffen(e), false);
  const unit = aufrufe[0].args.find((x) => x.startsWith('--unit='))!;
  assert.match(unit, /^--unit=dirigent_einrichtung-\d+$/); // nicht dirigent-*: stoppe-scopes trifft sie nicht
  assert.ok(aufrufe[0].args.includes(`--chdir=${bereich(e).agent}`));
  sperreZustand(e.worktrees)(); // Sperre wieder frei

  imLauf = () => { throw new Error('Timeout'); };
  assert.match(await fuehreEinrichtungAus(e, 'de', weg, keine) ?? '', /gescheitert: Timeout/);
  assert.match(gestoppt.at(-1)!, /^dirigent_einrichtung-/);
  imLauf = () => { process.emit('SIGINT'); throw new Error('Exit 143'); };
  assert.match(await fuehreEinrichtungAus(e, 'de', weg, keine) ?? '', /abgebrochen/);
  assert.equal(einrichtungOffen(e), true);
  imLauf = () => { process.emit('SIGINT'); }; // Signal kam, der Befehl endet trotzdem mit Exit 0: nicht als gelaufen speichern
  assert.match(await fuehreEinrichtungAus(e, 'de', weg, keine) ?? '', /abgebrochen/);
  assert.equal(einrichtungOffen(e), true);
  assert.equal(process.listeners('SIGHUP').length, 0);
  const s = einrichtungHuelle(e, 'sh', [])[1];
  assert.deepEqual(s.slice(0, 2), ['--unshare-pid', '--die-with-parent']);
  assert.ok(s.lastIndexOf(bereich(e).agent) > s.lastIndexOf(join(bereich(e).agent, '.npmrc')) && s.at(s.lastIndexOf('--tmpfs') + 1) === join(bereich(e).agent, 'worktrees'));
});

test('doctor: isolation_pfade, die A nicht sieht → ✗ mit Pfad, sonst ✓; ohne Session-Benutzer –; ohne Schlüssel oder ohne als_benutzer keine Zeile', async (t) => {
  const { w, e } = await welt(t);
  const wf = join(w, 'WORKFLOW.md');
  const zeilen = async (text: string, fehlt: string[] = [], id = true) => {
    writeFileSync(wf, text.replace(/^worktrees = .*$/m, `worktrees = "${e.worktrees}"`));
    const geprueft: string[] = [];
    const r = await doctor(wf, { holen: async () => new Response('{}', { status: 200 }), env: { YOUTRACK_TOKEN: 't' }, node: '24.0.0', lesen: () => 'git@github.com:o/r.git', ausfuehren: (b, a) => {
      if (b === 'id' && !id) throw new Error('fehlt');
      if (a.at(-3) === '/usr/bin/test' && a.at(-2) === '-d') { assert.equal(b, '/usr/bin/sudo'); geprueft.push(a.at(-1)!); if (fehlt.includes(a.at(-1)!)) throw new Error('nein'); }
    } });
    return [r.zeilen.filter((z) => /isolation_pfade/.test(z)).join(), geprueft] as const;
  };
  const mit = (sprache = 'de') => mitA(`agent_bereich = "${e.agent_bereich}"\nisolation_pfade = ["/opt/a", "/opt/b"]`, sprache);
  assert.deepEqual(await zeilen(mit()), ['✓ isolation_pfade für den Session-Benutzer vorhanden: /opt/a, /opt/b', ['/opt/a', '/opt/b']]);
  assert.match((await zeilen(mit(), ['/opt/b']))[0], /^✗ isolation_pfade .*: \/opt\/b fehlt oder ist kein Ordner/);
  assert.match((await zeilen(mit('en'), ['/opt/b']))[0], /^✗ isolation_pfade present .*: \/opt\/b missing or not a folder/);
  assert.deepEqual(await zeilen(mit(), [], false), ['– isolation_pfade für den Session-Benutzer vorhanden: übersprungen (Session-Benutzer fehlt noch)', []]);
  assert.deepEqual(await zeilen(mitA('')), ['', []]);
  assert.deepEqual(await zeilen(WORKFLOW.replace('isolation = "docker-sperre"', 'isolation = "streng"\nisolation_pfade = ["/opt/a"]')), ['', []]);
});

test('CLI `einrichtung` über main.ts: ohne Token und ohne Dienststart; ohne Befehl Exit 0, bei gehaltener Sperre Exit 1; Boot-Regel', (t) => {
  const w = mkdtempSync(join(tmpdir(), 'dirigent-einrichtung-'));
  t.after(() => rmSync(w, { recursive: true, force: true }));
  const wf = join(w, 'WORKFLOW.md');
  const lauf = (zusatz: string, ...args: string[]) => {
    writeFileSync(wf, mitA(zusatz).replace(/^worktrees = .*$/m, `worktrees = "${join(w, 'wt')}"`));
    const r = spawnSync(process.execPath, [MAIN, 'einrichtung', wf, ...args], { encoding: 'utf8', env: { PATH: process.env.PATH, HOME: w }, timeout: 30_000 });
    return [r.status, r.stdout + r.stderr] as const;
  };
  assert.deepEqual(lauf(''), [0, 'WORKFLOW.md hat keinen Befehl `einrichtung`; nichts zu tun.\n']);
  assert.equal(lauf('', 'zuviel')[0], 1);
  const frei = sperreZustand(join(w, 'wt'));
  const [code, aus] = lauf('einrichtung = "true"');
  frei();
  assert.equal(code, 1);
  assert.match(aus, /✗ dirigent läuft bereits .*Dienst erst stoppen/);
  const statisch = [...readFileSync(MAIN, 'utf8').matchAll(/^(?:import (?!type )[^;]*?from|import) '([^']+)';/gm)].map((m) => m[1]);
  assert.ok(statisch.includes('./update-bootstrap.ts') && statisch.every((x) => x.startsWith('node:') || x === './update-bootstrap.ts'), statisch.join());
});

test('Dienst: Befehl nicht gelaufen → kein Start, Text in start_blocker (DE/EN); gelaufen oder ohne Befehl → es geht weiter', async (t) => {
  const { w, e } = await welt(t);
  const weg: AWeg = { ...alsIch, lauf: async () => Buffer.alloc(0) };
  for (const sprache of ['de', 'en'] as const) {
    let gefragt = 0;
    const yt = { kandidaten: async () => { gefragt++; return []; }, wartende: async () => [], staende: async () => [] } as unknown as Tracker;
    const workflow = join(w, `WORKFLOW.${sprache}.md`);
    const schreibe = (zusatz: string) => writeFileSync(workflow, mitA(`agent_bereich = "${e.agent_bereich}"\n${zusatz}`, sprache).replace(/^repo = .*$/m, `repo = "${e.repo}"`).replace(/^worktrees = .*$/m, `worktrees = "${e.worktrees}"`));
    const d = dirigent({ yt, workflow, gh: () => '[]', git: () => '', scopes: () => [], wegA: alsIch });
    schreibe(`einrichtung = "echo ${sprache}"`);
    await d.tick();
    assert.ok(d.standDetail().startBlocker.includes(TEXTE[sprache].einrichtung), d.standDetail().startBlocker.join());
    assert.equal(gefragt, 0);
    assert.equal(await fuehreEinrichtungAus({ ...e, einrichtung: `echo ${sprache}` }, sprache, weg, keine), null);
    await d.tick();
    assert.ok(!d.standDetail().startBlocker.includes(TEXTE[sprache].einrichtung));
    assert.equal(gefragt, 1);
    schreibe('');
    await d.tick();
    assert.equal(gefragt, 2);
  }
});

test('doctor: ✗ mit dem nächsten Befehl, nach dem Lauf ✓, ohne Befehl keine Zeile; als A außerhalb der Hülle nur feste Programme', async (t) => {
  const { w, e } = await welt(t);
  const wf = join(w, 'WORKFLOW.md');
  const programme = new Set<string>();
  const zeilen = async (zusatz: string, sprache: 'de' | 'en' = 'de') => {
    writeFileSync(wf, mitA(`agent_bereich = "${e.agent_bereich}"\n${zusatz}`, sprache).replace(/^worktrees = .*$/m, `worktrees = "${e.worktrees}"`).replace(/^aufbau = .*$/m, 'aufbau = "go build ./..."'));
    const r = await doctor(wf, { holen: async () => new Response('{}', { status: 200 }), env: { YOUTRACK_TOKEN: 't' }, node: '24.0.0', lesen: () => 'git@github.com:o/r.git',
      ausfuehren: (b, a) => { if (b === '/usr/bin/sudo') programme.add(a.slice(a.indexOf('-i') + 1).find((x) => !x.includes('='))!); } });
    return r.zeilen.filter((z) => /einrichtung/.test(z));
  };
  const befehl = 'einrichtung = "true"';
  assert.match((await zeilen(befehl)).join(), /^✗ Befehl einrichtung .*: nein .*dirigent einrichtung$/);
  assert.match((await zeilen(befehl, 'en')).join(), /^✗ Command einrichtung .*: no .*dirigent einrichtung$/);
  assert.equal(await fuehreEinrichtungAus({ ...e, einrichtung: 'true' }, 'de', { ...alsIch, lauf: async () => Buffer.alloc(0) }, keine), null);
  assert.deepEqual(await zeilen(befehl), ['✓ Befehl einrichtung für den Session-Benutzer gelaufen']);
  assert.deepEqual(await zeilen(''), []);
  // go aus aufbau wird nur gesucht (sh -c 'command -v'), nie ausgeführt: Links in ~/.local/bin auf beschreibbare Ziele startet doctor so nicht.
  const kurz = (x: string) => x.split('/').at(-1)!;
  assert.deepEqual([...programme].map(kurz).filter((x) => !['true', 'test', 'systemd-run', 'node', 'sh', 'claude', 'codex', 'agy', 'bwrap', 'git'].includes(x)), []);
  // Einrichtungs-Assistent: als A nur sh (Installer), claude und codex.
  const aus: string[] = [];
  const rot = ['werkzeug:claude', 'werkzeug:codex', 'login:claude', 'login:codex', 'login:agy'].map((id) => ({ id, gut: false, was: id, detail: '' }));
  await agentEinrichten({ e: { ...e, als_benutzer: 'nobody' } as Einstellungen, sprache: 'de', dirigentDir: '/d', pruefen: () => rot, ausgabe: (s) => aus.push(s) }, 'anzeigen');
  // Jedes curl darin läuft außerhalb der Hülle: -q zuerst (liest keine curlrc).
  const curls = [...aus.join('\n').matchAll(/\bcurl (\S+)/g)].map((m) => m[1]);
  assert.ok(curls.length > 0 && curls.every((x) => x === '-q'), curls.join());
  assert.deepEqual([...new Set([...aus.join('\n').matchAll(/\$ sudo -u nobody -i -- (\S+)/g)].map((m) => m[1]))].sort(), ['claude', 'codex', 'sh']);
});
