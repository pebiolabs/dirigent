import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { liesSchluessel, schluesselBeimStart, schluesselLinkCli, schluesselPfad, stelleSchluesselSicher } from './schluessel.ts';
import { httpHandler } from './status.ts';
import { WORKFLOW } from '../test/konfig.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const tmp = () => mkdtempSync(join(tmpdir(), 'dirigent-schluessel-'));
const FORM = /^[0-9a-f]{64}$/;
const wfIn = (dir: string, wt: string) => {
  const p = join(dir, 'WORKFLOW.md');
  writeFileSync(p, WORKFLOW.replace('worktrees = "/pfad/zu/worktrees"', `worktrees = ${JSON.stringify(wt)}`));
  return p;
};

test('Anlage: 64 hex + Zeilenende, 0600, Ordner 0700, keine Reste; vorhandener Schlüssel bleibt', () => {
  const dir = tmp();
  try {
    const p = schluesselPfad(join(dir, 'wt'));
    const s = stelleSchluesselSicher(p);
    assert.match(s, FORM);
    assert.equal(readFileSync(p, 'utf8'), `${s}\n`);
    assert.equal(statSync(p).mode & 0o777, 0o600);
    assert.equal(statSync(join(dir, 'wt', '.dirigent')).mode & 0o777, 0o700);
    assert.deepEqual(readdirSync(join(dir, 'wt', '.dirigent')), ['schluessel']);
    assert.equal(stelleSchluesselSicher(p), s);
    assert.equal(liesSchluessel(p), s);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Symlink, Ordner oder kaputter Inhalt am Ziel: nicht gelesen, nicht überschrieben (Fehler ohne Schlüssel)', () => {
  const dir = tmp();
  try {
    const p = schluesselPfad(join(dir, 'wt'));
    mkdirSync(join(dir, 'wt', '.dirigent'), { recursive: true });
    const fremd = join(dir, 'fremd');
    writeFileSync(fremd, `${'f'.repeat(64)}\n`);
    symlinkSync(fremd, p);
    assert.equal(liesSchluessel(p), undefined);
    assert.throws(() => stelleSchluesselSicher(p), /keine reguläre Datei/);
    assert.equal(readFileSync(fremd, 'utf8'), `${'f'.repeat(64)}\n`);
    rmSync(p);
    writeFileSync(p, 'kein schluessel\n', { mode: 0o600 });
    assert.equal(liesSchluessel(p), undefined);
    assert.throws(() => stelleSchluesselSicher(p), /keine reguläre Datei/);
    rmSync(p);
    mkdirSync(p);
    assert.equal(liesSchluessel(p), undefined);
    assert.throws(() => stelleSchluesselSicher(p));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('--neu ersetzt (rename, 0600); der Handler liest frisch und nimmt nur noch den neuen', async () => {
  const dir = tmp();
  try {
    const p = schluesselPfad(join(dir, 'wt'));
    const alt = stelleSchluesselSicher(p);
    const host = '127.0.0.1:8741';
    const h = httpHandler({ html: () => 'ok', json: () => ({}), erlaubteHosts: new Set([host]), csrfToken: 't', schluessel: () => liesSchluessel(p), einstellungenLesen: () => ({}) });
    const rufe = async (k: string) => {
      let status = 0;
      await h({ method: 'GET', url: '/api/einstellungen', headers: { host, 'x-dirigent-token': 't', 'x-dirigent-schluessel': k } }, { writeHead(c) { status = c; return { end() {} }; } });
      return status;
    };
    assert.equal(await rufe(alt), 200);
    const neu = stelleSchluesselSicher(p, true);
    assert.notEqual(neu, alt);
    assert.equal(statSync(p).mode & 0o777, 0o600);
    assert.equal(await rufe(alt), 403);
    assert.equal(await rufe(neu), 200);
    assert.deepEqual(readdirSync(join(dir, 'wt', '.dirigent')), ['schluessel']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('CLI über main.ts: genau eine Link-Zeile (auch ohne YOUTRACK_TOKEN), --neu ersetzt; Fehler nur auf stderr, Exit 1', () => {
  const dir = tmp();
  try {
    const wt = join(dir, 'wt');
    const wf = wfIn(dir, wt);
    const env = { PATH: process.env.PATH ?? '/usr/bin:/bin', HOME: dir };
    const lauf = (...a: string[]) => spawnSync(process.execPath, [MAIN, 'schluessel-link', ...a], { env, encoding: 'utf8', timeout: 30_000 });
    const r1 = lauf(wf);
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(r1.stderr, '');
    const s1 = readFileSync(schluesselPfad(wt), 'utf8').trim();
    assert.equal(r1.stdout, `http://127.0.0.1:8741/#k=${s1}\n`);
    assert.equal(lauf(wf).stdout, r1.stdout);
    const r2 = lauf(wf, '--neu');
    assert.equal(r2.status, 0, r2.stderr);
    const s2 = readFileSync(schluesselPfad(wt), 'utf8').trim();
    assert.notEqual(s2, s1);
    assert.equal(r2.stdout, `http://127.0.0.1:8741/#k=${s2}\n`);
    for (const falsch of [[join(dir, 'fehlt.md')], [wf, '--alles'], [wf, wf]]) {
      const r = lauf(...falsch);
      assert.equal(r.status, 1, falsch.join(' '));
      assert.equal(r.stdout, '');
      assert.equal(r.stderr.includes(s2), false);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Rechte: ein vorhandener Schlüssel mit Rechten für Gruppe oder andere gilt nicht (API gesperrt, Warnung); --neu ersetzt ihn mit 0600', () => {
  const dir = tmp();
  try {
    const wt = join(dir, 'wt');
    const p = schluesselPfad(wt);
    const s = stelleSchluesselSicher(p);
    for (const modus of [0o644, 0o640, 0o606]) {
      chmodSync(p, modus);
      assert.equal(liesSchluessel(p), undefined, modus.toString(8));
      assert.throws(() => stelleSchluesselSicher(p), /Rechten 0600/);
      const logs: string[] = [];
      assert.equal(schluesselBeimStart(wt, (x) => logs.push(x))(), undefined);
      assert.equal(logs.length, 1);
      assert.equal(logs[0].includes(s), false);
      assert.equal(readFileSync(p, 'utf8'), `${s}\n`); // nicht still ersetzt
    }
    const s2 = stelleSchluesselSicher(p, true);
    assert.notEqual(s2, s);
    assert.equal(statSync(p).mode & 0o777, 0o600);
    assert.equal(liesSchluessel(p), s2);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

// Baustein-Test (Hilfsfunktion + Handler); der echte Dienststart mit unbrauchbarem Schlüssel steht in demo.test.ts.
test('Dienststart: Anlage scheitert (Ordner nicht beschreibbar) → Warnung ohne Schlüssel, /, /stand.json 200, /api/* 403', { skip: process.getuid?.() === 0 && 'als root greift chmod nicht' }, async () => {
  const dir = tmp();
  const wt = join(dir, 'wt');
  mkdirSync(wt);
  chmodSync(wt, 0o500);
  try {
    const logs: string[] = [];
    const lies = schluesselBeimStart(wt, (s) => logs.push(s));
    assert.equal(logs.length, 1);
    assert.match(logs[0], /^Warnung: Schlüssel der Status-Seite nicht nutzbar/);
    assert.equal(lies(), undefined);
    const host = '127.0.0.1:8741';
    const h = httpHandler({ html: () => 'seite', json: () => ({ schema_version: 1 }), erlaubteHosts: new Set([host]), csrfToken: 't', schluessel: lies, einstellungenLesen: () => ({}), modelleLesen: async () => ({}) });
    const rufe = async (url: string, headers: Record<string, string> = {}) => {
      let status = 0;
      let body = '';
      await h({ method: 'GET', url, headers: { host, ...headers } }, { writeHead(c) { status = c; return { end(b) { body = b ?? ''; } }; } });
      return { status, body };
    };
    assert.equal((await rufe('/')).status, 200);
    assert.equal((await rufe('/stand.json')).status, 200);
    for (const url of ['/api/einstellungen', '/api/modelle']) {
      const r = await rufe(url, { 'x-dirigent-token': 't', 'x-dirigent-schluessel': 'a'.repeat(64) });
      assert.equal(r.status, 403, url);
      assert.equal(JSON.parse(r.body).code, 'schluessel');
    }
  } finally {
    chmodSync(wt, 0o700);
    rmSync(dir, { recursive: true, force: true });
  }
});

test('schluesselLinkCli im Prozess: ohne WORKFLOW-Argument gilt der Standardpfad', () => {
  const dir = tmp();
  try {
    const wf = wfIn(dir, join(dir, 'wt'));
    const aus: string[] = [];
    assert.equal(schluesselLinkCli([], { standardWorkflow: wf, aus: (s) => aus.push(s), fehler: () => assert.fail() }), 0);
    assert.equal(aus.length, 1);
    assert.match(aus[0], /^http:\/\/127\.0\.0\.1:8741\/#k=[0-9a-f]{64}$/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
