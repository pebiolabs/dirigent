import assert from 'node:assert/strict';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { test } from 'node:test';
import {
  MAX_DATE_MS,
  MAX_FENSTER,
  bereinigeLimitInfo,
  bewerteLimitBremse,
  frischeFenster,
  fuegeFensterEin,
  ladeLimitDatei,
  liesSichereJsonDatei,
  schreibeSichereJsonDatei,
  schwellenVon,
  speichereLimitDatei,
  vereineFenster,
  vereineFensterMit,
} from './limit.ts';
import type { LimitInfo } from './lauf.ts';

test('bereinigeLimitInfo: verwirft NaN, Overflow, negative Werte und Prototype-Keys', () => {
  assert.equal(bereinigeLimitInfo(null), null);
  assert.equal(bereinigeLimitInfo({ status: '', beobachtetAm: 1000 }), null);
  assert.equal(bereinigeLimitInfo({ status: 'allowed', beobachtetAm: NaN }), null);
  assert.equal(bereinigeLimitInfo({ status: 'allowed', beobachtetAm: MAX_DATE_MS + 1 }), null);
  assert.equal(bereinigeLimitInfo({ status: 'allowed', beobachtetAm: 1000, resetsAtMs: -1 }), null);
  assert.equal(bereinigeLimitInfo({ status: 'allowed', beobachtetAm: 1000, resetsAtMs: MAX_DATE_MS + 10 }), null);
  assert.equal(bereinigeLimitInfo({ status: 'allowed', beobachtetAm: 1000, auslastung: -0.1 }), null);
  assert.equal(bereinigeLimitInfo({ status: 'allowed', beobachtetAm: 1000, auslastung: Infinity }), null);

  const proto = bereinigeLimitInfo({ status: 'allowed', limitTyp: '__proto__', beobachtetAm: 1000, auslastung: 0.5 });
  assert.ok(proto);
  assert.equal(proto.limitTyp, null);

  const sauber = bereinigeLimitInfo({
    status: 'allowed_warning',
    limitTyp: 'five_hour',
    resetsAtMs: 5_000_000,
    auslastung: 0.85,
    beobachtetAm: 1000,
  });
  assert.deepEqual(sauber, {
    status: 'allowed_warning',
    limitTyp: 'five_hour',
    resetsAtMs: 5_000_000,
    auslastung: 0.85,
    beobachtetAm: 1000,
  });
});

test('fuegeFensterEin & vereineFenster: Multi-Window, Gleichstand, Begrenzung auf MAX_FENSTER', () => {
  const m = new Map<string, LimitInfo>();
  fuegeFensterEin(m, { status: 'allowed', limitTyp: 'five_hour', resetsAtMs: 5000, auslastung: 0.5, beobachtetAm: 1000 });
  fuegeFensterEin(m, { status: 'allowed', limitTyp: 'seven_day', resetsAtMs: 9000, auslastung: 0.9, beobachtetAm: 1000 });
  assert.equal(m.size, 2);
  // Gleichstand auf demselben Fenster: strengerer gewinnt
  fuegeFensterEin(m, { status: 'allowed_warning', limitTyp: 'five_hour', resetsAtMs: 5000, auslastung: 0.82, beobachtetAm: 1000 });
  assert.equal(m.get('five_hour')?.auslastung, 0.82);
  // Älterer Wert überschreibt neueren nicht
  fuegeFensterEin(m, { status: 'allowed', limitTyp: 'five_hour', resetsAtMs: 4000, auslastung: 0.1, beobachtetAm: 900 });
  assert.equal(m.get('five_hour')?.auslastung, 0.82);

  // Begrenzung auf MAX_FENSTER: verdrängt ältesten Eintrag
  const viele = new Map<string, LimitInfo>();
  for (let i = 0; i < MAX_FENSTER + 5; i++) {
    fuegeFensterEin(viele, { status: 'allowed', limitTyp: `win_${i}`, resetsAtMs: null, auslastung: 0.1, beobachtetAm: 100 + i });
  }
  assert.equal(viele.size, MAX_FENSTER);
  assert.equal(viele.has('win_0'), false);
  assert.equal(viele.has(`win_${MAX_FENSTER + 4}`), true);

  const vereint = vereineFenster(m, [{ status: 'rejected', limitTyp: 'seven_day', resetsAtMs: 9500, auslastung: null, beobachtetAm: 1000 }]);
  assert.equal(vereint.get('seven_day')?.status, 'rejected');
  assert.equal(vereint.get('five_hour')?.auslastung, 0.82);

  // Gleichstand darf einen Stopp (allowed/0.96) oder niedrigere benutzerdefinierte Stoppschwelle (allowed/0.6 bei stopp_ab=0.5) nicht durch allowed_warning abschwächen
  const strenger = vereineFenster([
    { status: 'allowed', limitTyp: 'five_hour', resetsAtMs: 5000, auslastung: 0.96, beobachtetAm: 1000 },
    { status: 'allowed_warning', limitTyp: 'five_hour', resetsAtMs: 5000, auslastung: 0.81, beobachtetAm: 1000 },
  ]);
  assert.equal(bewerteLimitBremse(strenger, undefined, 4, 1001).stufe, 'stopp');

  const niedrigeSchwelle = { drossel_ab: 0.4, stopp_ab: 0.5, warnung_bremst: true };
  const sFenster = vereineFensterMit(schwellenVon(niedrigeSchwelle), [
    { status: 'allowed', limitTyp: 'five_hour', resetsAtMs: 5000, auslastung: 0.6, beobachtetAm: 1000 },
    { status: 'allowed_warning', limitTyp: 'five_hour', resetsAtMs: 5000, auslastung: 0.1, beobachtetAm: 1000 },
  ]);
  assert.equal(bewerteLimitBremse(sFenster, niedrigeSchwelle, 4, 1001).stufe, 'stopp');
});

test('bewerteLimitBremse: Drossel, Stopp, Verfall ohne resetsAtMs, Reset-Ablauf und aktiv=false', () => {
  const t0 = 1_000_000;
  const fenster = vereineFenster([
    { status: 'allowed', limitTyp: 'five_hour', resetsAtMs: t0 + 300_000, auslastung: 0.84, beobachtetAm: t0 },
    { status: 'allowed', limitTyp: 'seven_day', resetsAtMs: t0 + 900_000, auslastung: 0.30, beobachtetAm: t0 },
  ]);

  const drossel = bewerteLimitBremse(fenster, undefined, 4, t0 + 10_000);
  assert.equal(drossel.stufe, 'drossel');
  assert.equal(drossel.maxParallelEffektiv, 1);
  assert.equal(drossel.bis, t0 + 300_000);
  assert.equal(drossel.ausloeser?.limitTyp, 'five_hour');

  // Reset abgelaufen -> Bremse hebt automatisch auf
  const nachReset = bewerteLimitBremse(fenster, undefined, 4, t0 + 300_000);
  assert.equal(nachReset.stufe, 'aus');
  assert.equal(nachReset.maxParallelEffektiv, 4);
  assert.equal(nachReset.bis, null);

  // Zweites Fenster löst Stopp aus -> bis nimmt spätestes Ende unter Stopp-Fenstern
  const stoppFenster = vereineFenster([
    { status: 'allowed_warning', limitTyp: 'five_hour', resetsAtMs: t0 + 100_000, auslastung: 0.95, beobachtetAm: t0 },
    { status: 'rejected', limitTyp: 'seven_day', resetsAtMs: t0 + 500_000, auslastung: 1.0, beobachtetAm: t0 },
  ]);
  const stopp = bewerteLimitBremse(stoppFenster, undefined, 4, t0);
  assert.equal(stopp.stufe, 'stopp');
  assert.equal(stopp.maxParallelEffektiv, 0);
  assert.equal(stopp.bis, t0 + 500_000);
  assert.equal(stopp.ausloeser?.limitTyp, 'seven_day');

  // deaktiviert -> keine Bremse
  const aus = bewerteLimitBremse(stoppFenster, { aktiv: false }, 4, t0);
  assert.equal(aus.aktiv, false);
  assert.equal(aus.stufe, 'aus');
  assert.equal(aus.maxParallelEffektiv, 4);

  // allowed_warning ohne Nutzung greift mit warnung_bremst=true, aber nicht mit warnung_bremst=false
  const warnung = vereineFenster([
    { status: 'allowed_warning', limitTyp: 'five_hour', resetsAtMs: null, auslastung: null, beobachtetAm: t0 },
  ]);
  assert.equal(bewerteLimitBremse(warnung, { warnung_bremst: true, verfall_min: 10 }, 3, t0 + 5 * 60_000).stufe, 'drossel');
  assert.equal(bewerteLimitBremse(warnung, { warnung_bremst: false, verfall_min: 10 }, 3, t0 + 5 * 60_000).stufe, 'aus');
  // Verfall abgelaufen (10 min) -> aus
  assert.equal(bewerteLimitBremse(warnung, { warnung_bremst: true, verfall_min: 10 }, 3, t0 + 10 * 60_000).stufe, 'aus');
  assert.equal(frischeFenster(warnung, t0 + 10 * 60_000, 10).length, 0);
});

test('ladeLimitDatei & speichereLimitDatei: Migration alter limit.json, Atomarität und Symlink-Schutz', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-limit-'));
  try {
    const pfad = join(dir, '.dirigent', 'limit.json');
    mkdirSync(dirnameSafe(pfad), { recursive: true });
    // Altes Format ohne fenster
    writeFileSync(pfad, JSON.stringify({
      pauseQuelle: 'fallback',
      letztesLimit: { status: 'allowed_warning', limitTyp: 'five_hour', resetsAtMs: 2_000_000, auslastung: 0.85, beobachtetAm: 1_000_000 },
    }));
    const geladen = ladeLimitDatei(pfad);
    assert.equal(geladen.pauseQuelle, 'fallback');
    assert.equal(geladen.fenster.get('five_hour')?.auslastung, 0.85);

    // Speichern erzeugt keine .tmp-Leichen und setzt 0600
    fuegeFensterEin(geladen.fenster, { status: 'allowed', limitTyp: 'seven_day', resetsAtMs: 5_000_000, auslastung: 0.25, beobachtetAm: 1_000_500 });
    speichereLimitDatei(pfad, geladen);
    assert.equal(lstatSync(pfad).mode & 0o777, 0o600);
    const nochmal = ladeLimitDatei(pfad);
    assert.equal(nochmal.fenster.size, 2);

    // Symlink als Ziel wird beim Lesen und Schreiben abgewiesen
    const ziel = join(dir, 'echt.json');
    writeFileSync(ziel, '{"pauseQuelle":"cli_reset"}');
    const sym = join(dir, '.dirigent', 'sym.json');
    symlinkSync(ziel, sym);
    assert.throws(() => liesSichereJsonDatei(sym), /Symlink/);
    assert.throws(() => schreibeSichereJsonDatei(sym, { test: 1 }), /Symlink/);
    assert.equal(readFileSync(ziel, 'utf8'), '{"pauseQuelle":"cli_reset"}');

    // Symlink-Elternverzeichnis wird abgewiesen
    const linkDir = join(dir, 'linkdir');
    symlinkSync(join(dir, '.dirigent'), linkDir);
    assert.throws(() => schreibeSichereJsonDatei(join(linkDir, 'x.json'), { x: 1 }), /unsicheres Verzeichnis/);
    assert.equal(existsSync(join(dir, '.dirigent', 'x.json')), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

function dirnameSafe(p: string) {
  return p.slice(0, p.lastIndexOf('/'));
}
