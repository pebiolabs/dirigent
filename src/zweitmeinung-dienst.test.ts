import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Einstellungen } from './config.ts';
import { planMarke } from './pruefer.ts';
import { ANFRAGE, ANTWORT, neuesterPlan, planSchluessel, zweitmeinungFuerSession, zweitmeinungWaechter, type ZmErgebnis, type ZmIo, type ZmKind } from './zweitmeinung-dienst.ts';

// Wächter mit nachgebautem Prüfer-Start: jeder Start liefert ein Kind, das der Test beendet oder abbricht.
function bau(fristMs = 60_000) {
  const z = { anfrage: null as string | null, plan: 'p1', antworten: [] as string[], starts: [] as { ende(r: ZmErgebnis): void; gestoppt: boolean }[], t: 0 };
  const io: ZmIo = {
    liesAnfrage: async () => z.anfrage,
    planHash: async () => z.plan,
    schreibeAntwort: async (t) => { z.antworten.push(t); },
    start(): ZmKind {
      let ok!: (r: ZmErgebnis) => void;
      const ende = new Promise<ZmErgebnis>((r) => { ok = r; });
      const k = { ende: (r: ZmErgebnis) => ok(r), gestoppt: false };
      z.starts.push(k);
      return { ende, stoppe: () => { k.gestoppt = true; } };
    },
  };
  const w = zweitmeinungWaechter({ sitzung: 'S', io, fristMs, jetzt: () => z.t });
  const warte = () => new Promise((r) => setImmediate(r));
  return { z, w, warte };
}

test('Anfrage startet genau einen Prüfer, Wiederholung derselben Planversion startet keinen zweiten', async () => {
  const { z, w, warte } = bau();
  await w.takt();
  assert.equal(z.starts.length, 0); // keine Anfrage
  z.anfrage = 'k1';
  await w.takt();
  await w.takt();
  assert.equal(z.starts.length, 1);
  z.starts[0].ende({ code: 0, meldung: 'ok' });
  await warte();
  assert.deepEqual(z.antworten, ['k1\n0\nok\n']);
  await w.takt(); // Datei liegt noch: Antwort steht schon
  assert.equal(z.antworten.length, 1);
  z.anfrage = 'k2'; // Wiederholung mit neuer Kennung, gleicher Plan: vorhandene Antwort, kein neuer Lauf
  await w.takt();
  assert.equal(z.starts.length, 1);
  assert.deepEqual(z.antworten.at(-1), 'k2\n0\nok\n');
});

test('neue Planversion verwirft den laufenden Lauf und startet neu; die alte Antwort wird nie geschrieben', async () => {
  const { z, w, warte } = bau();
  z.anfrage = 'k1';
  await w.takt();
  z.plan = 'p2';
  z.anfrage = 'k2';
  await w.takt();
  assert.equal(z.starts.length, 2);
  assert.equal(z.starts[0].gestoppt, true);
  z.starts[0].ende({ code: 0, meldung: 'alt' });
  await warte();
  assert.deepEqual(z.antworten, []);
  z.starts[1].ende({ code: 1, meldung: 'CODEX FEHLT: x' });
  await warte();
  assert.deepEqual(z.antworten, ['k2\n1\nCODEX FEHLT: x\n']);
});

test('Neustart: eine neue Instanz bedient die liegende Anfrage', async () => {
  const a = bau();
  a.z.anfrage = 'k1';
  await a.w.takt();
  a.w.stopp(); // Dienst weg
  assert.equal(a.z.starts[0].gestoppt, true);
  a.z.starts[0].ende({ code: 0, meldung: 'spät' });
  await a.warte();
  assert.deepEqual(a.z.antworten, []);
  const b = bau();
  b.z.anfrage = 'k1';
  await b.w.takt();
  assert.equal(b.z.starts.length, 1);
});

test('Frist: Lauf wird beendet, Antwort ist CODEX FEHLT; nach stopp() ist der Wächter still', async () => {
  const { z, w, warte } = bau(1000);
  z.anfrage = 'k1';
  await w.takt();
  z.t = 1500;
  await w.takt();
  assert.equal(z.starts[0].gestoppt, true);
  assert.match(z.antworten[0], /^k1\n1\nCODEX FEHLT: Frist/);
  z.starts[0].ende({ code: 0, meldung: 'zu spät' });
  await warte();
  assert.equal(z.antworten.length, 1);
  w.stopp();
  z.anfrage = 'k9';
  z.plan = 'p9';
  await w.takt();
  assert.equal(z.starts.length, 1);
});

test('mehrere Kennungen im selben Lauf werden alle beantwortet', async () => {
  const { z, w, warte } = bau();
  z.anfrage = 'a';
  await w.takt();
  z.anfrage = 'b';
  await w.takt();
  assert.equal(z.starts.length, 1);
  z.starts[0].ende({ code: 0, meldung: '' });
  await warte();
  assert.deepEqual(z.antworten, ['a\n0\n\n', 'b\n0\n\n']);
});

test('neuesterPlan: höchste Nummer, Ablage vor Dienst-Zustand bei Gleichstand', () => {
  assert.equal(neuesterPlan([], []), null);
  assert.deepEqual(neuesterPlan(['1-plan.md', '1-plan-2.md'], ['1-plan-3.md.gesendet']), { n: 3, quelle: 'spuren', name: '1-plan-3.md.gesendet' });
  assert.equal(neuesterPlan(['1-plan-2.md'], ['1-plan-2.md.gesendet'])?.quelle, 'ablage');
});

// Echte Dateien: Anfrage nur als reguläre Datei bis 256 Byte mit gültiger Kennung; nichts anderes aus der Anfrage wird übernommen.
function dateien(codex?: string) {
  const w = mkdtempSync(join(tmpdir(), 'zmd-'));
  const e = { worktrees: w, tracker: { projekt: 'PROJ' } } as unknown as Einstellungen;
  const ablage = join(w, 'PROJ-1.ablage');
  mkdirSync(ablage, { recursive: true });
  mkdirSync(join(w, 'PROJ-1'));
  writeFileSync(join(ablage, '1-plan.md'), 'Plan');
  const fake = fileURLToPath(new URL('../test/fake-codex.mjs', import.meta.url));
  const gut = JSON.stringify({ urteil: 'tragfähig mit Änderungen', pflicht_aenderungen: [], findings: [], nicht_geprueft: [] });
  const alt = { c: process.env.DIRIGENT_CODEX, a: process.env.FAKE_ANTWORT, p: process.env.DIRIGENT_PRUEFER };
  process.env.DIRIGENT_CODEX = codex ?? `${process.execPath} ${fake}`;
  process.env.FAKE_ANTWORT = gut;
  process.env.DIRIGENT_PRUEFER = 'codex';
  const wd = zweitmeinungFuerSession({ e, ticket: 'PROJ-1', env: { DIRIGENT_PRUEFER: 'codex' }, sperreEnv: [], sitzung: 'S', fristS: 30 });
  const ende = () => { wd.stopp(); rmSync(w, { recursive: true, force: true }); for (const [k, v] of [['DIRIGENT_CODEX', alt.c], ['FAKE_ANTWORT', alt.a], ['DIRIGENT_PRUEFER', alt.p]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v; };
  return { w, ablage, wd, ende };
}
const warteAuf = async (f: () => boolean, ms = 20_000) => { const t = Date.now(); while (!f() && Date.now() - t < ms) await new Promise((r) => setTimeout(r, 50)); };

test('Dateien: ungültige Anfragen (Symlink, übergroß, falsche Kennung, Ordner) starten nichts', async () => {
  const { ablage, wd, ende } = dateien();
  try {
    const anfrage = join(ablage, ANFRAGE);
    writeFileSync(join(ablage, 'ziel'), 'k1');
    symlinkSync(join(ablage, 'ziel'), anfrage);
    await wd.takt();
    assert.equal(wd.laeuft(), false);
    rmSync(anfrage);
    writeFileSync(anfrage, 'k'.repeat(300));
    await wd.takt();
    assert.equal(wd.laeuft(), false);
    writeFileSync(anfrage, 'k1; rm -rf /\n');
    await wd.takt();
    assert.equal(wd.laeuft(), false);
    rmSync(anfrage);
    mkdirSync(anfrage);
    await wd.takt();
    assert.equal(wd.laeuft(), false);
  } finally { ende(); }
});

test('Dateien: gültige Anfrage startet den Prüfer aus dem Dienst-Zustand und schreibt Kennung, Exit 0 und die Zweitmeinung-Datei', async () => {
  const { ablage, wd, ende } = dateien();
  try {
    writeFileSync(join(ablage, ANFRAGE), 'k-1\n');
    await wd.takt();
    await warteAuf(() => { try { return readFileSync(join(ablage, ANTWORT), 'utf8').startsWith('k-1\n0\n'); } catch { return false; } });
    assert.match(readFileSync(join(ablage, ANTWORT), 'utf8'), /^k-1\n0\n/);
    assert.match(readFileSync(join(ablage, '2-zweitmeinung.md'), 'utf8'), /^Quelle: Codex/);
  } finally { ende(); }
});

test('Dateien: Prüfer fällt aus: Exit 1, und die Antwort nennt die Marke des Plans für die Ersatz-Zweitmeinung', async () => {
  const { ablage, wd, ende } = dateien('false');
  try {
    writeFileSync(join(ablage, ANFRAGE), 'k-3\n');
    await wd.takt();
    await warteAuf(() => { try { return readFileSync(join(ablage, ANTWORT), 'utf8').startsWith('k-3\n1\n'); } catch { return false; } });
    const zeilen = readFileSync(join(ablage, ANTWORT), 'utf8').trim().split('\n');
    assert.match(zeilen[2], /^CODEX FEHLT: /);
    assert.equal(zeilen.at(-1), planMarke('Plan'));
  } finally { ende(); }
});

test('Dateien: der Dienst setzt DIRIGENT_PRUEFER_HEIM für den Prüfer (aus seiner eigenen Umgebung bzw. dem Standard)', async () => {
  const { w, ablage, wd, ende } = dateien();
  const alt = { h: process.env.FAKE_HEIM_DUMP, p: process.env.DIRIGENT_PRUEFER_HEIM };
  try {
    process.env.FAKE_HEIM_DUMP = join(w, 'heim.txt');
    process.env.DIRIGENT_PRUEFER_HEIM = '/dienst/heim'; // Umgebung des Dienstes
    writeFileSync(join(ablage, ANFRAGE), 'k-2\n');
    await wd.takt();
    await warteAuf(() => { try { return readFileSync(join(ablage, ANTWORT), 'utf8').startsWith('k-2\n0\n'); } catch { return false; } });
    assert.equal(readFileSync(join(w, 'heim.txt'), 'utf8'), '/dienst/heim');
  } finally {
    for (const [k, v] of [['FAKE_HEIM_DUMP', alt.h], ['DIRIGENT_PRUEFER_HEIM', alt.p]] as const) if (v === undefined) delete process.env[k]; else process.env[k] = v;
    ende();
  }
});

// Die Skript-Schale: schreibt nur die Anfrage (Kennung), wartet auf die Antwort mit derselben Kennung, sonst Exit 1 nach der Frist.
const SKRIPT = fileURLToPath(new URL('../bin/zweitmeinung.sh', import.meta.url));
test('Skript: ohne Dienst nach der Frist Exit 1 mit CODEX FEHLT und aufgeräumter Anfrage', () => {
  const ablage = mkdtempSync(join(tmpdir(), 'zms-'));
  try {
    const r = spawnSync('bash', [SKRIPT, ablage], { encoding: 'utf8', env: { ...process.env, DIRIGENT_PRUEFER_BUDGET_S: '-58' }, timeout: 30_000 });
    assert.equal(r.status, 1);
    assert.match(r.stdout, /^CODEX FEHLT: keine Antwort des Dienstes nach 2 s/);
    assert.throws(() => readFileSync(join(ablage, ANFRAGE)));
  } finally { rmSync(ablage, { recursive: true, force: true }); }
});

test('Skript: Antwort mit gleicher Kennung beendet es mit dem Exit-Code der Antwort; fremde Kennung wird ignoriert', async () => {
  const { spawn } = await import('node:child_process');
  for (const [code, erwartet] of [['0', 0], ['1', 1]] as const) {
    const ablage = mkdtempSync(join(tmpdir(), 'zms-'));
    try {
      const k = spawn('bash', [SKRIPT, ablage], { env: { ...process.env, DIRIGENT_PRUEFER_BUDGET_S: '60' } });
      let aus = '';
      k.stdout.on('data', (d) => { aus += d; });
      const ende = new Promise<number | null>((ok) => k.on('close', ok));
      await warteAuf(() => { try { readFileSync(join(ablage, ANFRAGE)); return true; } catch { return false; } }, 5000);
      const kennung = readFileSync(join(ablage, ANFRAGE), 'utf8').trim();
      writeFileSync(join(ablage, ANTWORT), `fremd\n${code}\nfalsch\n`);
      await new Promise((r) => setTimeout(r, 1500));
      assert.equal(aus, '');
      writeFileSync(join(ablage, ANTWORT), `${kennung}\n${code}\nMeldung ${code}\n`);
      assert.equal(await ende, erwartet);
      assert.equal(aus.trim(), `Meldung ${code}`);
    } finally { rmSync(ablage, { recursive: true, force: true }); }
  }
});

test('Planwechsel kurz vor Kindende ohne Zwischentakt: alte Antwort wird verworfen, der nächste Takt startet zur neuen Version', async () => {
  const { z, w, warte } = bau();
  z.anfrage = 'k1';
  await w.takt();
  z.plan = 'p2'; // kein takt() dazwischen
  z.starts[0].ende({ code: 0, meldung: 'alt' });
  await warte();
  await warte();
  assert.deepEqual(z.antworten, []);
  assert.equal(w.laeuft(), false);
  await w.takt();
  assert.equal(z.starts.length, 2);
  z.starts[1].ende({ code: 0, meldung: 'neu' });
  await warte();
  await warte();
  assert.deepEqual(z.antworten, ['k1\n0\nneu\n']);
});

test('planSchluessel: Archivieren ändert nichts, anderer Inhalt oder andere Nummer schon', () => {
  assert.equal(planSchluessel(1, 'Plan\n'), planSchluessel(1, 'Plan'));
  assert.notEqual(planSchluessel(1, 'Plan'), planSchluessel(1, 'Plan geändert'));
  assert.notEqual(planSchluessel(1, 'Plan'), planSchluessel(2, 'Plan'));
  assert.deepEqual(neuesterPlan([], ['1-plan.md.gesendet'])?.n, neuesterPlan(['1-plan.md'], [])?.n);
});
