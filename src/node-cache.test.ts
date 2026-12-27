// Node legt übersetzte Dateien nach vollem Pfad ab: der Zwischenspeicher gehört in die Ablage des Tickets, sonst überlebt er den Worktree.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { after, beforeEach, test } from 'node:test';
import { brauche } from '../test/brauche.ts';
import { TRACKER } from '../test/konfig.ts';
import { entschlacke, inHuelle, pfade, raeumeAb, richteEin } from './arbeitsplatz.ts';
import type { Einstellungen } from './config.ts';
import { starteLauf } from './lauf.ts';
import { huellenEnv } from './pruefer.ts';
import { ohneToken } from './prozess.ts';
import { ANFRAGE, ANTWORT, zweitmeinungFuerSession } from './zweitmeinung-dienst.ts';

const w = mkdtempSync(join(tmpdir(), 'dirigent-ncc-'));
const zentral = join(w, 'zentral');
const vorher = process.env.NODE_COMPILE_CACHE;
const aus = process.env.NODE_DISABLE_COMPILE_CACHE;
delete process.env.NODE_DISABLE_COMPILE_CACHE;
beforeEach(() => { process.env.NODE_COMPILE_CACHE = zentral; });
after(() => {
  if (vorher === undefined) delete process.env.NODE_COMPILE_CACHE; else process.env.NODE_COMPILE_CACHE = vorher;
  if (aus !== undefined) process.env.NODE_DISABLE_COMPILE_CACHE = aus;
  rmSync(w, { recursive: true, force: true });
});
const repo = join(w, 'repo');
const git = (...a: string[]) => execFileSync('git', ['-C', repo, ...a], { encoding: 'utf8' });
mkdirSync(repo);
git('init', '-q', '-b', 'main');
git('config', 'user.name', 'test');
git('config', 'user.email', 'test@example.org');
git('remote', 'add', 'origin', repo);
writeFileSync(join(repo, 'm.mjs'), 'export const x = 1;\n');
git('add', '.');
git('commit', '-qm', 'x');

const e = { repo, worktrees: join(w, 'wt'), aufbau: '', max_runden: 1, zeitzone: 'Europe/Berlin', isolation: 'docker-sperre', tracker: TRACKER } as unknown as Einstellungen;
const ort = (t: string) => join(pfade(e, t).ablage, '.node-cache');
const schreib = (t: string, datei: string) => `printf %s "$NODE_COMPILE_CACHE" > ${JSON.stringify(join(pfade(e, t).ablage, datei))}`;
const lies = (t: string, datei: string) => readFileSync(join(pfade(e, t).ablage, datei), 'utf8');
// Ohne Scope (systemdRun fehlt): kein Kontakt zu echten Scopes.
const session = (t: string, claude: string[], env?: Record<string, string>) =>
  starteLauf({ e, ticket: t, modell: 'x', prompt: '', fortsetzen: false, freigaben: [], claude, env, systemdRun: '/gibt/es/nicht' }).ende;
function bwrapOk() { try { execFileSync('bwrap', ['--ro-bind', '/', '/', 'true'], { stdio: 'ignore' }); return true; } catch { return false; } }
const fuelle = (t: string) => { mkdirSync(join(ort(t), 'v1'), { recursive: true }); writeFileSync(join(ort(t), 'v1', 'x'), 'x'); };
// Umgebung ohne das, was sh/env je Aufruf selbst setzen.
const umgebung = (roh: string) => Object.fromEntries(roh.split('\0').filter(Boolean).map((z) => [z.slice(0, z.indexOf('=')), z.slice(z.indexOf('=') + 1)]).filter(([k]) => !['PWD', 'OLDPWD', 'SHLVL', '_'].includes(k)));

test('echter Node-Lauf der Session und des Aufbaus schreibt in die Ablage, nicht an den zentralen Ort', async () => {
  await richteEin({ ...e, aufbau: `${JSON.stringify(process.execPath)} m.mjs` }, 'PROJ-1', true);
  const dateien = () => (readdirSync(ort('PROJ-1'), { recursive: true, withFileTypes: true })).filter((d) => d.isFile()).length;
  assert.equal(dateien(), 1);
  rmSync(ort('PROJ-1'), { recursive: true });
  assert.equal(await session('PROJ-1', [process.execPath, 'm.mjs']), 0);
  assert.equal(dateien(), 1);
  assert.equal(existsSync(zentral), false);
});

test('Aufbau, testdb_schema und Session bekommen denselben Ort; Fehlertexte wie bisher', async () => {
  const mitDb = { ...e, aufbau: schreib('PROJ-2', 'aufbau'), testdb: 'echo "export TEST_DATABASE_URL=postgres://t:geheim@localhost:5999/t"', testdb_ab: 'true', testdb_schema: schreib('PROJ-2', 'schema') };
  assert.equal((await richteEin(mitDb, 'PROJ-2', true)).DIRIGENT_TESTDB_FEHLER, undefined);
  await session('PROJ-2', ['sh', '-c', schreib('PROJ-2', 'session')]);
  for (const d of ['aufbau', 'schema', 'session']) assert.equal(lies('PROJ-2', d), ort('PROJ-2'), d);
  await assert.rejects(inHuelle(e, 'PROJ-2', 'echo https://registry.example.org/x >&2; exit 3', 20_000, 'Aufbau'), /^Error: Aufbau gescheitert \(Exit 3\): https:\/\/registry\.example\.org\/x/);
});

test('isolation = "streng": der Aufbau schreibt in der Hülle in die Ablage', { skip: brauche('bwrap startet hier nicht', bwrapOk()) }, async () => {
  await richteEin(e, 'PROJ-10', false);
  await inHuelle({ ...e, isolation: 'streng' }, 'PROJ-10', `${schreib('PROJ-10', 'streng')}; ${JSON.stringify(process.execPath)} m.mjs`, 20_000, 'Aufbau');
  assert.equal(lies('PROJ-10', 'streng'), ort('PROJ-10'));
  assert.equal(existsSync(ort('PROJ-10')), true);
});

// Nur Namen abweichender Variablen: Werte der echten Umgebung gehören nicht in Testausgaben.
const abweichend = (a: Record<string, string>, b: Record<string, string>) => [...new Set([...Object.keys(a), ...Object.keys(b)])].filter((k) => a[k] !== b[k]).sort();
const dump = (n: string) => {
  const f = (x: string) => JSON.stringify(join(pfade(e, 'PROJ-3').ablage, x));
  return `cat /proc/$$/cmdline > ${f(`${n}.argv`)}; env -0 > ${f(n)}`;
};
const erhebe = async (n: string) => {
  await richteEin(e, 'PROJ-3', false);
  await inHuelle(e, 'PROJ-3', dump(`${n}-a`), 20_000, 'Aufbau');
  await session('PROJ-3', ['sh', '-c', dump(`${n}-s`)], { ZUSATZ: '1' });
  return { aufbau: umgebung(lies('PROJ-3', `${n}-a`)), session: umgebung(lies('PROJ-3', `${n}-s`)) };
};

test('ohne NODE_COMPILE_CACHE im Dienst: Aufruf und Umgebung unverändert', async () => {
  delete process.env.NODE_COMPILE_CACHE;
  const ohne = await erhebe('ohne');
  const basis = JSON.parse(JSON.stringify(ohneToken())) as Record<string, string>;
  for (const k of ['PWD', 'OLDPWD', 'SHLVL', '_']) delete basis[k];
  const { worktree, ablage } = pfade(e, 'PROJ-3');
  assert.equal(lies('PROJ-3', 'ohne-a.argv'), ['sh', '-c', dump('ohne-a'), ''].join('\0'));
  assert.deepEqual(abweichend(ohne.aufbau, basis), []);
  assert.deepEqual(abweichend(ohne.session, {
    ...basis, ZUSATZ: '1', DIRIGENT_TICKET: 'PROJ-3', DIRIGENT_WORKTREE: worktree, DIRIGENT_ABLAGE: ablage, DIRIGENT_FREIGABE: '',
    DIRIGENT_BASIS: 'main', DIRIGENT_STOPPZONEN: '', DIRIGENT_STUFE: '', DIRIGENT_BEREICHE: '{}',
    // Feste neutrale Werte für den Hook (lauf.ts HOOK_ENV): die Session kann sie nicht über ihre Einstellungen setzen.
    DIRIGENT_WORKFLOWS: '', DIRIGENT_OHNE_PUSH: '', DIRIGENT_EVAL: '', DIRIGENT_EVAL_READONLY: '',
    CLAUDE_CODE_DISABLE_ADVISOR_TOOL: '1',
  }), []);
});

test('mit NODE_COMPILE_CACHE im Dienst ändert sich nur diese Variable', async () => {
  delete process.env.NODE_COMPILE_CACHE;
  const ohne = await erhebe('ohne2');
  process.env.NODE_COMPILE_CACHE = zentral;
  const mit = await erhebe('mit');
  for (const x of ['aufbau', 'session'] as const) {
    assert.deepEqual(abweichend(mit[x], ohne[x]), ['NODE_COMPILE_CACHE'], x);
    assert.equal(mit[x].NODE_COMPILE_CACHE, ort('PROJ-3'), x);
  }
});

test('entschlacke löscht den Ordner immer (auch bei viel freiem Platz und vor einem scheiternden Schritt)', async () => {
  await richteEin(e, 'PROJ-4', false);
  fuelle('PROJ-4');
  writeFileSync(join(pfade(e, 'PROJ-4').ablage, '1-plan.md'), 'Plan');
  await entschlacke({ ...e, min_frei_gb: 1 }, 'PROJ-4', 1000);
  assert.equal(existsSync(ort('PROJ-4')), false);
  assert.equal(lies('PROJ-4', '1-plan.md'), 'Plan');
  fuelle('PROJ-5'); // kein Worktree: git clean scheitert
  await assert.rejects(entschlacke(e, 'PROJ-5', 0));
  assert.equal(existsSync(ort('PROJ-5')), false);
});

test('ohne NODE_COMPILE_CACHE im Dienst löscht entschlacke nichts in der Ablage', async () => {
  delete process.env.NODE_COMPILE_CACHE;
  await richteEin(e, 'PROJ-11', false);
  fuelle('PROJ-11');
  await entschlacke(e, 'PROJ-11', 0);
  assert.equal(existsSync(join(ort('PROJ-11'), 'v1', 'x')), true);
});

test('Ablage ist ein Link: der .node-cache im Ziel bleibt, der Grund steht im Log', async (t) => {
  await richteEin(e, 'PROJ-12', false);
  const { ablage } = pfade(e, 'PROJ-12');
  const fremd = join(w, 'fremd');
  mkdirSync(join(fremd, '.node-cache'), { recursive: true });
  rmSync(ablage, { recursive: true });
  symlinkSync(fremd, ablage);
  const log = t.mock.method(console, 'error', () => {});
  await entschlacke(e, 'PROJ-12', 0);
  await raeumeAb(e, 'PROJ-12', () => false);
  assert.equal(existsSync(join(fremd, '.node-cache')), true);
  assert.deepEqual(log.mock.calls.map((c) => c.arguments[0]), Array(2).fill('[PROJ-12] Node-Zwischenspeicher nicht gelöscht: Ablage ist kein echter Ordner'));
});

test('raeumeAb löscht den Ordner ohne Worktree und vor einem scheiternden Schritt, nie bei laufender Session; ein Löschfehler hält nichts an', async () => {
  fuelle('PROJ-6');
  await raeumeAb(e, 'PROJ-6', () => true);
  assert.equal(existsSync(ort('PROJ-6')), true);
  await raeumeAb(e, 'PROJ-6', () => false);
  assert.equal(existsSync(ort('PROJ-6')), false);
  // Falscher Zweig: raeumeAb bricht ab, Worktree und Ablage bleiben, der Zwischenspeicher ist weg.
  await richteEin(e, 'PROJ-7', false);
  const { worktree, ablage } = pfade(e, 'PROJ-7');
  git('-C', worktree, 'checkout', '-q', '-b', 'anders');
  fuelle('PROJ-7');
  await raeumeAb(e, 'PROJ-7', () => false);
  assert.deepEqual([existsSync(worktree), existsSync(ablage), existsSync(ort('PROJ-7'))], [true, true, false]);
  // Nicht löschbar (Ordner ohne Schreibrecht): entschlacke läuft weiter und räumt den Worktree. Als root greift das Recht nicht.
  if (process.getuid?.() === 0) return;
  await richteEin(e, 'PROJ-8', false);
  fuelle('PROJ-8');
  chmodSync(join(ort('PROJ-8'), 'v1'), 0o500);
  try { await entschlacke(e, 'PROJ-8', 0); assert.equal(existsSync(ort('PROJ-8')), true); } finally { chmodSync(join(ort('PROJ-8'), 'v1'), 0o700); }
});

test('Zweitmeinungsprozess behält den Ort des Dienstes, die Prüfer-Hülle bekommt die Variable nicht', async () => {
  await richteEin(e, 'PROJ-9', false);
  const { ablage, zustand } = pfade(e, 'PROJ-9');
  writeFileSync(join(ablage, '1-plan.md'), '# Plan\n');
  writeFileSync(join(ablage, ANFRAGE), 'k-1\n');
  mkdirSync(zustand, { recursive: true });
  // Der Prüferprozess ist Node mit dirigents eigenem Code: sein Zwischenspeicher zeigt, welchen Ort er bekommen hat.
  const wd = zweitmeinungFuerSession({ e, ticket: 'PROJ-9', env: { DIRIGENT_PRUEFER: 'gibt-es-nicht' }, sperreEnv: [], sitzung: 'S', fristS: 30 });
  await wd.takt();
  for (let i = 0; i < 200 && !existsSync(join(ablage, ANTWORT)); i++) await new Promise((ok) => setTimeout(ok, 100));
  wd.stopp();
  assert.equal(existsSync(join(ablage, ANTWORT)), true);
  assert.equal(existsSync(zentral), true);
  assert.equal(existsSync(ort('PROJ-9')), false);
  assert.equal(huellenEnv(homedir(), 'claude').includes('NODE_COMPILE_CACHE'), false);
});
