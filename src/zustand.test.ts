import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gueltigeFreigaben, verarbeite } from './dirigent.ts';
import { arbeitsPhase, liesZustand, neuerPlan, neuerZustand, phasenDauerMs, schreibeZustand, uebergang, ZustandFehler } from './zustand.ts';
import { planJa } from '../test/freigaben.ts';

const k = (text: string, erstellt: number, autor = 'freigeber') => ({ text, erstellt, autor });
const frage = (text: string, erstellt: number) => k(`[dirigent] Frage: ${text}`, erstellt, 'dirigent');
const lies = (z: ReturnType<typeof neuerZustand>, ks: ReturnType<typeof k>[]) => verarbeite(z, ks, ['freigeber'], ['dirigent']);

test('Übergänge: feste Tabelle, verboten wirft, blocked kehrt nur in die Phase davor (oder ihre Nachfolger) zurück', () => {
  const z = neuerZustand();
  assert.throws(() => uebergang(z, 'bau', 'x'), ZustandFehler);
  assert.throws(() => uebergang(z, 'merge', 'x'), /neu → merge nicht erlaubt/);
  for (const p of ['plan', 'freigabe', 'blocked'] as const) uebergang(z, p, 'x');
  assert.equal(arbeitsPhase(z), 'freigabe');
  assert.throws(() => uebergang(z, 'review', 'x'), ZustandFehler); // Merge-Weg nur über bau
  uebergang(z, 'bau', 'freigegeben');
  assert.throws(() => uebergang(z, 'merge', 'x'), ZustandFehler); // Merge nur aus review
  assert.throws(() => uebergang(z, 'plan', 'x'), ZustandFehler); // ein Bau gibt keinen neuen Plan ab
  uebergang(z, 'review', 'pr');
  uebergang(z, 'merge', 'gemergt');
  uebergang(z, 'fertig', 'staging');
  assert.throws(() => uebergang(z, 'blocked', 'x'), ZustandFehler);
  assert.equal(uebergang(z, 'fertig', 'x'), false); // gleiche Phase: nichts
  assert.deepEqual(z.verlauf.map((v) => v.nach), ['plan', 'freigabe', 'blocked', 'bau', 'review', 'merge', 'fertig']);
});

test('Datensatz: atomar geschrieben; kaputt, fremde Version oder unvollständig → fail-closed', () => {
  const d = mkdtempSync(join(tmpdir(), 'zustand-'));
  const f = join(d, 'zustand.json');
  assert.equal(liesZustand(f), undefined);
  schreibeZustand(f, neuerZustand());
  assert.deepEqual(readdirSync(d), ['zustand.json']);
  assert.equal(liesZustand(f)?.phase, 'neu');
  for (const [inhalt, fehler] of [['{', /kein gültiges JSON/], ['{"version":2}', /Version 2 unbekannt/], ['{"version":1,"phase":"irgendwas"}', /unvollständig/]] as const) {
    writeFileSync(f, inhalt);
    assert.throws(() => liesZustand(f), fehler);
  }
});

test('Freigaben an Planversion gebunden: neuer Plan (anderer Hash) → Plan-Freigabe und Bereichs-Freigaben verfallen, Vorab bleibt', () => {
  const z = neuerZustand();
  const ks = [k('FREIGABE: jobs', 1)];
  uebergang(z, 'plan', 'x');
  lies(z, ks);
  ks.push(frage('Darf ich auth ändern?', 2), k('FREIGABE: auth', 3));
  lies(z, ks);
  neuerPlan(z, { hash: 'h1', dateien: ['a'], zweit: '2-zweitmeinung.md' });
  uebergang(z, 'freigabe', 'x');
  assert.deepEqual(gueltigeFreigaben(z, ''), ['jobs', 'auth']);
  ks.push(frage('Plan zur Freigabe: P', 4), k('ok', 5));
  lies(z, ks);
  assert.deepEqual(z.plan_freigabe, { login: 'freigeber', kommentar: '5', plan: 1 });
  // Derselbe Kommentar wird nicht zweimal ausgewertet.
  lies(z, ks);
  assert.equal(z.freigaben.length, 2);
  // Neuplanung mit anderem Text: Version 2, Freigaben für Version 1 weg; nur jobs (vor der ersten Frage) bleibt.
  uebergang(z, 'plan', 'Änderung');
  neuerPlan(z, { hash: 'h2', dateien: ['a'], zweit: '2-zweitmeinung-2.md' });
  uebergang(z, 'freigabe', 'x');
  assert.equal(z.plan?.n, 2);
  assert.equal(z.plan_freigabe, undefined);
  assert.deepEqual(gueltigeFreigaben(z, 'FREIGABE: db'), ['db', 'jobs']);
  // Das alte „ok“ gilt nicht für die neue Frage; erst ein Ja danach.
  ks.push(frage('Plan zur Freigabe: P2', 6));
  lies(z, ks);
  assert.equal(z.plan_freigabe, undefined);
  ks.push(k('passt', 7));
  lies(z, ks);
  assert.equal(JSON.parse(JSON.stringify(z)).plan_freigabe.plan, 2); // frisch gelesen: TypeScript hält das Feld nach der Prüfung oben für leer
});

test('„OK, ändere X“ und die Aktions-Präfixe der Freigabe-App sind nie eine Plan-Freigabe', () => {
  const q = frage('Plan zur Freigabe: P', 1);
  for (const t of ['OK, ändere X', 'ok, change the name', 'Änderung: ok', 'Antwort: ok', 'ok aber anders']) {
    assert.equal(planJa([q, k(t, 2)], ['freigeber'], ['dirigent']), false, t);
  }
  assert.equal(planJa([q, k('Ok, mach', 2)], ['freigeber'], ['dirigent']), true);
});

test('„Änderung:“ und „Antwort:“ öffnen nie einen Bereich, auch mit Zeichen davor; ohne Präfix gilt die FREIGABE-Zeile', () => {
  const bereiche = (text: string) => {
    const z = neuerZustand();
    lies(z, [frage('Darf ich auth ändern?', 1), k(text, 2)]);
    return z.freigaben.map((f) => f.bereich);
  };
  for (const t of ['Änderung: x', 'Antwort: x', '\nÄnderung: x', '  Änderung: x', '\ufeffÄnderung: x', '„Änderung: x', '**Änderung:** x', '**Änderung**: x', '```\nÄnderung: x', '```text\nÄnderung: x', '\n> ~~~ md\r\n> Antwort: x', '> Änderung: x', '`Änderung`: x', '```Änderung: x```', '\u200bÄnderung: x', 'änderung : x', 'A\u0308nderung: x']) {
    for (const wort of ['FREIGABE', 'APPROVAL']) assert.deepEqual(bereiche(`${t}\n${wort}: auth`), [], JSON.stringify(t));
  }
  for (const t of ['FREIGABE: auth', 'ok\nFREIGABE: auth', '\nfreigabe : auth', 'Die Änderung: passt\nFREIGABE: auth', 'FREIGABE: auth\nÄnderung: x', 'Änderungen gelesen\nAPPROVAL: auth', '```text\nFREIGABE: auth\n```']) {
    assert.deepEqual(bereiche(t), ['auth'], JSON.stringify(t));
  }
  // Lange Zeichenfolgen dürfen den Dienst nicht aufhalten.
  const start = Date.now();
  for (const t of ['`', ' ', ':', '```\n', '> ~~~ x\n']) bereiche(t.repeat(50_000));
  assert.ok(Date.now() - start < 2000);
});

test('phasenDauerMs: leer, mehrere Phasen inkl. blocked/Rückkehr, monotone Klammerung', () => {
  const z = neuerZustand();
  assert.deepEqual(phasenDauerMs(z, 1000), {});
  uebergang(z, 'plan', 'start', 1000);
  uebergang(z, 'freigabe', 'plan ok', 5000);
  uebergang(z, 'blocked', 'frage', 7000);
  uebergang(z, 'plan', 'ändern', 10_000);
  uebergang(z, 'freigabe', 'plan2 ok', 9000); // rückwärts liegender Zeitstempel wird auf 0 geklammert
  uebergang(z, 'bau', 'freigegeben', 11_000);
  assert.deepEqual(phasenDauerMs(z, 15_000), {
    plan: 4000, // (5000 - 1000) + max(0, 9000 - 10000)
    freigabe: 4000, // (7000 - 5000) + (11000 - 9000)
    blocked: 3000,
    bau: 4000,
  });
});
