// Merkmal „Anbieter ausgefallen“, Ketten und Hinweis (pruefer.ts). Der Ablauf im Dienst steht in dirigent.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { rollenVon } from './config.ts';
import { bewerteCodeReview, extrahiereDateien, prueferHinweise, prueferKetten, pruefeReviewJson } from './pruefer.ts';

type Rollen = ReturnType<typeof rollenVon>;
const rollen = (r: Partial<Rollen> = {}): Rollen => ({
  planer: { anbieter: 'claude', modell: 'opus' }, bauer: { anbieter: 'claude', modell: 'sonnet' }, pruefer: { anbieter: 'codex' },
  zweitmeinung: [{ name: 'codex' }, { name: 'agy', modell: 'g' }], ...r,
});
const H = 3_600_000;
const jetzt = Date.parse('2026-12-26T16:00:00Z');
const zeile = (vorH: number, x: object) => JSON.stringify({ zeit: new Date(jetzt - vorH * H).toISOString(), ticket: 'PROJ-1', typ: 'review', ...x });
const aus = (vorH: number, anbieter: string, grund = 'Exit 1 usage limit reached', modell?: string) => zeile(vorH, { quelle: 'ausfall', anbieter, modell, grund, ausgefallen: true });
const hinweise = (zeilen: string[], r = rollen(), claudeBis: number | null = null) => prueferHinweise(r, zeilen.join('\n'), jetzt, claudeBis);
const kurz = (l: ReturnType<typeof hinweise>) => l.map((h) => [h.rolle, h.anbieter, h.limit, h.ersatz?.anbieter ?? null]);

test('extrahiereDateien: gleiche Treffer wie die Suche in einem Schritt, Laufzeit linear', () => {
  const alt = (t: string) => [...new Set(t.match(/[A-Za-z0-9_./-]+\.[A-Za-z0-9]+/g) ?? [])].slice(0, 12);
  for (const t of ['src/a.ts und `b/c.test.ts`, .env ..x a. a.b/c-d a.b.c/d_e.', '- README.md\n- ./x/y.z-w (v1.2.3)', 'ohne', '']) assert.deepEqual(extrahiereDateien(t), alt(t), t);
  const t0 = performance.now();
  assert.deepEqual(extrahiereDateien('a'.repeat(1_000_000)), []);
  assert.ok(performance.now() - t0 < 2_000);
});

test('Ketten: ohne Doppelte (codex/agy ohne modell = gleicher Anbieter), Code nie mit dem Modell des Bauers', () => {
  const zweitmeinung: Rollen['zweitmeinung'] = [{ name: 'claude', modell: 'opus' }, { name: 'codex', modell: 'x' }, { name: 'claude', modell: 'sonnet' }, { name: 'lokal', modell: 'q', url: 'http://a/v1', api_key_env: 'K' }, { name: 'lokal', modell: 'q', url: 'http://b/v1' }];
  const k = prueferKetten(rollen({ zweitmeinung }));
  assert.deepEqual(k.code, [{ anbieter: 'codex' }, { anbieter: 'claude', modell: 'opus' }, { anbieter: 'lokal', modell: 'q', url: 'http://a/v1', api_key_env: 'K' }, { anbieter: 'lokal', modell: 'q', url: 'http://b/v1' }]);
  assert.deepEqual(k.plan.map((p) => `${p.anbieter}:${p.modell}`), ['claude:opus', 'codex:x', 'claude:sonnet', 'lokal:q', 'lokal:q']);
  assert.deepEqual(prueferKetten(rollen({ pruefer: undefined })).code, []);
  assert.equal(prueferKetten(rollen({ pruefer: { anbieter: 'codex', modell: 'y' }, zweitmeinung })).code.length, 5, 'zwei verschiedene codex-Modelle sind zwei Prüfer');
});

test('Hinweis: erscheint beim Ausfall, rot ohne Ersatz, weg bei Erfolg (auch blind oder aus einer Zweitmeinung), Umstellung und nach 24 h', () => {
  assert.deepEqual(hinweise([]), []);
  assert.deepEqual(kurz(hinweise([aus(1, 'codex')])), [['code', 'codex', true, 'agy'], ['plan', 'codex', true, 'agy']]);
  assert.deepEqual(kurz(hinweise([aus(1, 'codex', 'Timeout nach 300 s')]))[0], ['code', 'codex', false, 'agy']);
  assert.deepEqual(kurz(hinweise([aus(2, 'codex'), aus(1, 'agy', 'RESOURCE_EXHAUSTED', 'g')])).map((x) => x[3]), [null, null]);
  assert.deepEqual(hinweise([aus(2, 'codex'), zeile(1, { quelle: 'codex', urteil: 'freigabe', blind: true })]), []);
  assert.deepEqual(hinweise([aus(2, 'codex'), zeile(1, { typ: 'zweitmeinung', quelle: 'codex', urteil: 'tragfähig' })]), []);
  assert.equal(hinweise([aus(2, 'codex'), zeile(1, { quelle: 'agy', modell: 'g', urteil: 'freigabe' })]).length, 2, 'der Erfolg des Ersatzes beendet ihn nicht');
  assert.deepEqual(kurz(hinweise([aus(1, 'codex')], rollen({ pruefer: { anbieter: 'agy', modell: 'g' } }))), [['plan', 'codex', true, 'agy']]);
  assert.deepEqual(hinweise([zeile(0.1, { quelle: 'codex', urteil: 'freigabe' }), aus(0.5, 'codex')]), [], 'später verbucht, aber älter als der Erfolg');
  assert.equal(hinweise([aus(23.9, 'codex')]).length, 2);
  assert.deepEqual(hinweise([aus(24, 'codex')]), []);
  // Ungültige Antwort, alte Zeilen ohne Merkmal, Zeiten in der Zukunft und Kaputtes zählen nicht.
  assert.deepEqual(hinweise([zeile(1, { quelle: 'ausfall', anbieter: 'codex', grund: 'usage limit' }), aus(-5, 'codex'), 'kaputt "typ":"review"', zeile(1, { typ: 'zweitmeinung', quelle: 'ausfall', ausgefallen: [null, 5] })]), []);
});

test('Hinweis: Zweitmeinung nennt je Zeile alle Ausgefallenen; claude-Sperre gilt nur beim Code-Prüfer', () => {
  const zm = zeile(1, { typ: 'zweitmeinung', quelle: 'agy', modell: 'g', urteil: 'tragfähig', ausgefallen: [{ anbieter: 'codex', grund: 'usage limit' }] });
  assert.deepEqual(kurz(hinweise([zm])), [['code', 'codex', true, 'agy'], ['plan', 'codex', true, 'agy']]);
  const r = rollen({ pruefer: { anbieter: 'claude', modell: 'fable' }, zweitmeinung: [{ name: 'claude', modell: 'fable' }] });
  assert.deepEqual(hinweise([], r, jetzt + H), [{ rolle: 'code', anbieter: 'claude', modell: 'fable', limit: true, bis: '2026-12-26T17:00:00.000Z', wieder: null, ersatz: null }]);
  assert.deepEqual([hinweise([], r, 0)[0].bis, hinweise([], r)], [null, []]);
});

test('Rückkehrzeit: Dauer ab dem Ausfall als Zeitpunkt, Uhrzeit in der Zeitzone dieses Rechners (fremde Zone im Wortlaut), Vergangenes und Unklares fehlen; sonst kein Rohtext', () => {
  const zeit = (grund: string, vorH = 1) => { const [h] = hinweise([aus(vorH, 'codex', grund)]); return [h.bis, h.wieder]; };
  assert.deepEqual(zeit("You've hit your usage limit. Try again in 3 hours 12 minutes."), ['2026-12-26T18:12:00.000Z', null]);
  assert.deepEqual(zeit('RESOURCE_EXHAUSTED · Resets in 1h30m5s.'), ['2026-12-26T16:30:05.000Z', null]);
  assert.deepEqual(zeit('rate limit, try again in 20s'), [null, null]);
  // Uhrzeit: das nächste Mal nach dem Ausfall. um() baut sie in der Zeitzone, in der der Test läuft.
  const um = (ms: number, art: 'ampm' | '24') => { const d = new Date(ms); const [h, m] = [d.getHours(), String(d.getMinutes()).padStart(2, '0')]; return art === '24' ? `${h}:${m}` : `${h % 12 || 12}:${m} ${h < 12 ? 'AM' : 'PM'}`; };
  const zone = Intl.DateTimeFormat().resolvedOptions().timeZone;
  for (const std of [2, 9, 20]) for (const art of ['ampm', '24'] as const) {
    const ziel = jetzt + std * H;
    assert.deepEqual(zeit(`usage limit, try again at ${um(ziel, art)}.`), [new Date(ziel).toISOString(), null], `${std} ${art}`);
    assert.deepEqual(zeit(`You've hit your limit · resets ${um(ziel, art)} (${zone})`), [new Date(ziel).toISOString(), null]);
  }
  assert.deepEqual(zeit(`usage limit, try again at ${um(jetzt - 0.5 * H, 'ampm')}.`), [null, null], 'schon vorbei');
  assert.deepEqual(zeit("You've hit your limit · resets 7pm (Pacific/Chatham)"), [null, '7pm (Pacific/Chatham)']);
  assert.deepEqual(zeit("You've hit your limit · resets 7pm (America/Port-au-Prince)"), [null, '7pm (America/Port-au-Prince)']);
  assert.deepEqual(zeit('usage limit, try again at 27:80.'), [null, '27:80']);
  assert.deepEqual(zeit('usage limit, try again later'), [null, null]);
  assert.deepEqual(zeit('Exit 1 You’ve hit your usage limit. Upgrade to Pro (https://example.com/pro), visit https://example.com/usage to purchase more credits or try again at 7:02 PM.')[1], null);
  for (const fremd of ['try again with a smaller prompt of 1000 tokens', 'usage limit, try again or see request id 9f3ab2c1d4', 'limit reached, resets 12 apples']) assert.deepEqual(zeit(fremd), [null, null], fremd);
  assert.ok(!JSON.stringify(hinweise([aus(1, 'codex', 'usage limit <b>roh</b> token=abcdefgh')])).includes('roh'));
});

test('Merkmal ausgefallen: Exit ungleich 0 und nicht startbar ja; ungültige Antwort und zu viel Ausgabe nein; review --json prüft das Feld', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'pruefer-ersatz-'));
  const daten = { head: 'a'.repeat(40), basis: 'b'.repeat(40), dateien: ['a.ts'], diff: 'x' };
  const alt = process.env.DIRIGENT_CODEX;
  const mit = async (befehl: string) => {
    process.env.DIRIGENT_CODEX = befehl;
    const b = await bewerteCodeReview({ pruefer: { anbieter: 'codex' }, cwd: dir, daten });
    assert.equal(b.ok, false);
    const zurueck = pruefeReviewJson(JSON.stringify(b), { anbieter: 'codex' });
    return [!b.ok && b.ausgefallen, zurueck && !zurueck.ok && zurueck.ausgefallen];
  };
  const skript = (name: string, text: string) => { writeFileSync(join(dir, name), text); return `${process.execPath} ${join(dir, name)}`; };
  try {
    assert.deepEqual(await mit('false'), [true, true]);
    assert.deepEqual(await mit(join(dir, 'gibt-es-nicht')), [true, true]);
    assert.deepEqual(await mit(skript('ungueltig.mjs', "import { writeFileSync } from 'node:fs'; writeFileSync(process.argv[process.argv.indexOf('-o') + 1], '{}');")), [undefined, undefined]);
    assert.deepEqual(await mit(skript('viel.mjs', "process.stdout.write('x'.repeat(9 * 1024 * 1024));")), [undefined, undefined]);
  } finally {
    if (alt === undefined) delete process.env.DIRIGENT_CODEX; else process.env.DIRIGENT_CODEX = alt;
    rmSync(dir, { recursive: true, force: true });
  }
  const roh = { ok: false, quelle: 'codex', grund: 'g', headSha: daten.head, basisSha: daten.basis };
  const lies = (x: object) => pruefeReviewJson(JSON.stringify({ ...roh, ...x }), { anbieter: 'codex' });
  assert.equal(lies({ ausgefallen: 'ja' }), null);
  assert.ok(!('ausgefallen' in lies({})!) && !('ausgefallen' in lies({ ausgefallen: false })!));
});
