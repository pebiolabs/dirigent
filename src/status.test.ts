import { test } from 'node:test';
import assert from 'node:assert/strict';
import { randomBytes } from 'node:crypto';
import { createServer, request as httpRequest } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { kapazitaetsVorschlag, liesEinstellungen, speichereEinstellungen } from './einstellungen.ts';
import { APP_CSS, APP_JS, APP_SYMBOL, OBERFLAECHE_CSP, oberflaecheHtml } from './oberflaeche.ts';
import { httpHandler, standJson, stufenAus, UpdateKonfliktFehler, type StandDetail } from './status.ts';
import { TAETIGKEITEN } from './taetigkeit.ts';
import { TEXTE } from './texte.ts';
import { ANZEIGE, WORKFLOW } from '../test/konfig.ts';

// Schlüssel der Schreib-API (src/schluessel.ts), zur Laufzeit erzeugt.
const SCHLUESSEL = randomBytes(32).toString('hex');
const FALSCH = randomBytes(32).toString('hex');
const leer: StandDetail = {
  version: 'abc', gestartetAm: 0, letzterTickAm: 0, trackerZuletztOkAm: 0,
  drain: false, konfigGueltig: true, trackerTyp: 'youtrack', rollen: null, startBlocker: [], meldungen: [],
  kapazitaet: { laeufeAktiv: 0, maxParallel: 2, bauAktiv: 0, maxBau: 1, ramFreiGb: 10, minRamGb: 5, minRamBauGb: 10, platzFreiGb: 20, minFreiGb: 5 },
  limit: { pausiert: false, pauseBis: null, pauseQuelle: null, letztesEreignis: null },
  laeufe: [], wartend: [], zurueckgehalten: [],
};
const auswertung = (verbrauch: string, jetzt: number) => standJson(leer, jetzt, ANZEIGE, verbrauch).auswertung;

test('RAM-/Swap-Spitze je Ticket: live und frühere Läufe, höchster Wert; ohne Messung null', () => {
  const lauf: StandDetail['laeufe'][number] = {
    ticket: 'PROJ-1', titel: 'T', phase: 'bau', bau: true, nacharbeit: false, anbieter: 'claude', modell: 'sonnet', effort: null,
    seit: 0, letzteAktivitaet: 90_000, letztesWerkzeug: 'Bash', tokensLauf: 1, cacheLauf: 1, kostenUsdLauf: null,
    tokensTicket: 1, cacheTicket: 1, ramPeakGb: 1.5, swapPeakGb: null, planVersion: null, pr: null,
  };
  const spitzen = (verbrauch: string) => { const [l] = standJson({ ...leer, laeufe: [lauf] }, 180_000, ANZEIGE, verbrauch).laeufe; return [l.ram_peak_gb, l.swap_peak_gb]; };
  const frueher = [JSON.stringify({ zeit: '2026-12-06T09:00:00Z', ticket: 'PROJ-1', tokens: 1, ram_peak_gb: 3.25, swap_peak_gb: 0.4 }), JSON.stringify({ zeit: '2026-12-06T09:00:00Z', ticket: 'PROJ-1', tokens: 1, ram_peak_gb: null })].join('\n');
  assert.deepEqual(spitzen(frueher), [3.25, 0.4]);
  assert.deepEqual(spitzen(''), [1.5, null]);
});

// 06.12.2026 12:00 Berlin; Tage 30.11. … 06.12.
const jetzt = Date.parse('2026-12-06T11:00:00Z');
const z = (zeit: string, ticket: string, tokens: number, grund = 'ok', dirigent = 'aaa', cache = 0) => ({ zeit, ticket, phase: 'bau', grund, tokens, cache, dirigent });
const verlauf = [
  z('2026-12-04T10:00:00Z', 'PROJ-1', 300_000),
  z('2026-12-05T10:00:00Z', 'PROJ-1', 300_000, 'ok', 'aaa', 5e6), // PROJ-1 zählt am 05.12. mit 600.000
  z('2026-12-05T11:00:00Z', 'PROJ-2', 200_000),
  z('2026-12-05T23:30:00Z', 'PROJ-3', 2_000_000, 'ok', 'bbb'), // 06.12. 00:30 Berlin, neuer Stand
  z('2026-12-01T09:00:00Z', 'PROJ-4', 10, 'exit1', '?'),
  { zeit: '2026-12-05T12:00:00Z', ticket: 'PROJ-1', typ: 'done' as const, pr: 'https://x/pr/1', zusaetze: 50, loeschungen: 10 },
  { zeit: '2026-12-06T08:00:00Z', ticket: 'PROJ-9', typ: 'done' as const, pr: 'https://x/pr/9' },
];

const verlaufText = verlauf.map((v) => JSON.stringify(v)).join('\n') + '\nkaputt\n'; // kaputte Zeile wird übergangen

test('Tageswerte: Berliner Tag, Ticket-Summe am letzten Lauf, Median, rot-Regel, SHA-Wechsel', () => {
  const t = auswertung(verlaufText, jetzt).tage_7;
  assert.deepEqual(t.map((x) => x.tag), ['2026-11-30', '2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05', '2026-12-06']);
  const [, d1, , , d4, d5, d6] = t;
  assert.deepEqual([d4.tickets, d5.tickets, d5.median_tokens, d5.median_cache, d5.median_laeufe, d5.rot], [0, 2, 400_000, 2.5e6, 1.5, false]);
  assert.deepEqual([d6.tickets, d6.median_tokens, d6.probleme, d6.rot, d6.shas], [1, 2_000_000, 0, true, ['bbb']]); // Median über 1 Mio.
  assert.deepEqual([d1.median_tokens, d1.probleme, d1.rot, d1.shas], [10, 1, true, []]); // exit1 ist ein Problem-Ende, „?“ kein Stand
});

test('Tagessummen: aus den Läufen des Tages in der Zeitzone; ungemessen null, gemessen null 0; fertig je Ticket einmal', () => {
  const l = (zeit: string, ticket: string, rest: object) => JSON.stringify({ zeit, ticket, ...rest });
  const text = [
    l('2026-12-05T10:00:00Z', 'PROJ-1', { tokens: 100, kosten_usd: 9 }), // ohne Aufteilung je Modell: zählt als Lauf, nicht als Kosten
    l('2026-12-05T22:59:00Z', 'PROJ-1', { tokens: 20, kosten_usd: 0.5, kosten_je_modell: { a: 0.5 }, vollstaendigkeit: 'vollstaendig' }), // 23:59 Berlin
    l('2026-12-05T23:01:00Z', 'PROJ-1', { tokens: 3, kosten_usd: 0, kosten_je_modell: { a: 0 }, vollstaendigkeit: 'vollstaendig' }), // 06.12. 00:01 Berlin, dasselbe Ticket
    l('2026-12-05T23:02:00Z', 'PROJ-2', { tokens: 7, vollstaendigkeit: 'keine' }),
    l('2026-12-04T09:00:00Z', 'PROJ-3', { tokens: null, kosten_usd: null }),
    l('2026-12-05T23:05:00Z', 'PROJ-1', { typ: 'done' }), l('2026-12-06T09:00:00Z', 'PROJ-1', { typ: 'done' }), l('2026-12-06T09:00:00Z', 'PROJ-4', { typ: 'done' }),
    l('2026-12-06T09:00:00Z', 'PROJ-1', { typ: 'zweitmeinung', tokens: 1000 }),
  ].join('\n');
  const t = auswertung(text, jetzt).tage_7.slice(-4).map((x) => [x.fertig, x.laeufe, x.tokens_summe, x.kosten_usd, x.kosten_laeufe]);
  assert.deepEqual(t, [[0, 0, null, null, 0], [0, 1, null, null, 0], [0, 2, 120, 0.5, 1], [2, 2, 3, 0, 1]]);
  // Die alten Felder zählen weiter wie bisher: das Ticket mit seiner ganzen Historie am letzten Tag.
  assert.deepEqual(auswertung(text, jetzt).tage_7.slice(-2).map((x) => [x.tickets, x.median_tokens, x.median_laeufe]), [[0, null, null], [2, 123, 2]]);
});

const zeile = (zeit: string, ticket: string, rest: object) => JSON.stringify({ zeit, ticket, ...rest });
const belegt = (usd: number, rest: object = {}) => ({ phase: 'bau', tokens: 100, kosten_usd: usd, kosten_je_modell: { a: usd }, vollstaendigkeit: 'vollstaendig', ...rest });

test('stufenAus: Phasen je Stufe, fehlende Stufe 0, ohne gemessene Phase null; fertig, abgebrochen und Unbekanntes zählen nicht', () => {
  assert.deepEqual(stufenAus({ neu: 1000, plan: 2000, blocked: 3000, freigabe: 1000, auto: 1000, bau: 7000, review: 8000, merge: 9000, fertig: 99_000, abgebrochen: 99_000, fremd: 99_000 }),
    { plan: 3, wartet: 5, bau: 7, review: 8, merge: 9 });
  assert.deepEqual(stufenAus({ plan: 2000 }), { plan: 2, wartet: 0, bau: 0, review: 0, merge: 0 });
  for (const leer of [null, undefined, {}, { fertig: 5 }, { plan: 'x' }, { plan: Infinity }]) assert.equal(stufenAus(leer), null);
});

test('Mediane 7 Tage: letzter Abschluss je Ticket, Tagesgrenze, fehlende Dauer, Läufe nur bis zum Abschluss; leer = null', () => {
  const text = [
    zeile('2026-11-30T09:00:00Z', 'PROJ-1', belegt(1)), zeile('2026-11-30T10:00:00Z', 'PROJ-1', { typ: 'done', phasen_ms: { plan: 1000 } }),
    zeile('2026-12-05T10:00:00Z', 'PROJ-1', belegt(2)), zeile('2026-12-05T11:00:00Z', 'PROJ-1', { typ: 'done', titel: 'T1', phasen_ms: { plan: 10_000, blocked: 50_000, bau: 20_000, fertig: 9e6 } }),
    zeile('2026-12-05T12:00:00Z', 'PROJ-1', belegt(50)), // nach dem Abschluss wieder geöffnet: gehört nicht zu ihm
    zeile('2026-11-29T23:30:00Z', 'PROJ-2', { typ: 'done', phasen_ms: { plan: 30_000, bau: 40_000 } }), // 30.11. 00:30 Berlin: noch im Fenster
    zeile('2026-11-29T22:30:00Z', 'PROJ-3', { typ: 'done', phasen_ms: { plan: 9e6 } }), // 29.11. Berlin: davor
    zeile('2026-12-06T09:00:00Z', 'PROJ-4', { typ: 'done' }), // ohne Dauer, ohne Läufe
    zeile('2026-12-01T09:00:00Z', 'PROJ-5', { typ: 'done', phasen_ms: { plan: 1000 } }), zeile('2026-12-07T09:00:00Z', 'PROJ-5', { typ: 'done', phasen_ms: { plan: 1000 } }), // letzter Abschluss außerhalb
  ].join('\n');
  assert.deepEqual(auswertung(text, jetzt).stufen_7t, {
    fertig: 3, tickets: 2, median_s: { plan: 20, wartet: 25, bau: 30, review: 0, merge: 0 },
    gesamt_median_s: 75, // aus 80 s und 70 s
    tokens_median: 200, kosten_median_usd: 3, kosten_tickets: 1,
  });
  const f = auswertung(text, jetzt).zuletzt_fertig.find((x) => x.titel === 'T1')!;
  assert.deepEqual([f.bilanz.laeufe, f.bilanz.kosten_usd, f.bilanz.kosten_sicher, f.kosten_usd, f.erfasste_laeufe], [2, 3, true, 53, 3]); // alte Felder rechnen wie bisher
  assert.deepEqual(auswertung('', jetzt).stufen_7t, { fertig: 0, tickets: 0, median_s: null, gesamt_median_s: null, tokens_median: null, kosten_median_usd: null, kosten_tickets: 0 });
});

test('Kosten: sicher nur, wenn jeder Lauf belegt ist; gemischte, fehlende und teilweise erfasste Läufe machen die Summe ungenau', () => {
  const kosten = (...laeufe: object[]) => {
    const { bilanz: b } = auswertung([...laeufe.map((l) => zeile('2026-12-06T08:00:00Z', 'PROJ-1', l)), zeile('2026-12-06T09:00:00Z', 'PROJ-1', { typ: 'done' })].join('\n'), jetzt).zuletzt_fertig[0];
    return [b.kosten_usd, b.kosten_sicher, b.kosten_laeufe, b.laeufe];
  };
  assert.deepEqual(kosten(belegt(1), belegt(2.00005, { kosten_je_modell: { a: 1, b: 1 } })), [3.00005, true, 2, 2]); // Rundung innerhalb der Grenze
  assert.deepEqual(kosten(belegt(4, { kosten_je_modell: { a: 1 } })), [4, false, 0, 1]); // Rückfallbetrag eingerechnet
  assert.deepEqual(kosten(belegt(1), { phase: 'bau', kosten_usd: 7, vollstaendigkeit: 'vollstaendig' }), [8, false, 1, 2]); // alte Zeile
  assert.deepEqual(kosten(belegt(1), { phase: 'plan', kosten_usd: null }), [1, false, 1, 2]);
  assert.deepEqual(kosten(belegt(1, { vollstaendigkeit: 'teilweise' })), [1, false, 0, 1]);
  assert.deepEqual(kosten(belegt(0)), [0, true, 1, 1]);
  assert.deepEqual(kosten({ phase: 'bau', kosten_usd: null }), [null, false, 0, 1]);
  assert.deepEqual(kosten(), [null, false, 0, 0]);
});

test('Laufendes Ticket: verbuchte Läufe plus der offene, der verbuchte zählt nicht doppelt; ohne Betrag als offen markiert', () => {
  const lauf = (offenerLauf: StandDetail['laeufe'][number]['offenerLauf'], kostenUsdLauf: number | null): StandDetail['laeufe'][number] => ({
    ticket: 'PROJ-1', titel: 'T', phase: 'bau', bau: true, nacharbeit: false, anbieter: 'claude', modell: 'sonnet', effort: null, seit: 0, letzteAktivitaet: 0, letztesWerkzeug: '',
    tokensLauf: 5, cacheLauf: 1, kostenUsdLauf, tokensTicket: 1, cacheTicket: 1, ramPeakGb: 1.5, swapPeakGb: null, planVersion: 1, pr: null, phasenMs: { plan: 4000, bau: 6000 }, offenerLauf,
  });
  const text = zeile('2026-12-06T08:00:00Z', 'PROJ-1', belegt(2, { phase: 'plan' }));
  const b = (l: StandDetail['laeufe'][number]) => standJson({ ...leer, laeufe: [l] }, jetzt, ANZEIGE, text).laeufe[0];
  const kurz = ({ bilanz: x }: ReturnType<typeof b>) => [x.laeufe, x.tokens, x.kosten_usd, x.kosten_sicher, x.kosten_offen];
  assert.deepEqual(kurz(b(lauf({ vollstaendigkeit: 'vollstaendig', kostenJeModell: { a: 3 } }, 3))), [2, 105, 5, true, false]);
  assert.deepEqual(kurz(b(lauf({ vollstaendigkeit: 'teilweise', kostenJeModell: { a: 3 } }, 3))), [2, 105, 5, false, false]);
  assert.deepEqual(kurz(b(lauf({ vollstaendigkeit: 'teilweise', kostenJeModell: null }, null))), [2, 105, 2, true, true]);
  assert.deepEqual(kurz(b(lauf(null, 3))), [1, 100, 2, true, false]); // Ende schon verbucht
  assert.deepEqual(b(lauf(null, null)).stufen_s, { plan: 4, wartet: 0, bau: 6, review: 0, merge: 0 });
  const w: StandDetail['wartend'][number] = { ticket: 'PROJ-1', titel: 'T', status: 'Blocked', phase: 'blocked', phaseSeit: 0, planVersion: 1, pr: null, phasenMs: null };
  const [x] = standJson({ ...leer, wartend: [w] }, jetzt, ANZEIGE, text).wartend;
  assert.deepEqual([x.stufen_s, x.bilanz.kosten_usd], [null, 2]);
});

test('Tageswerte: ein Formatierer je Abruf, kaputte Zeit trifft keinen Tag, Zeitzone gilt sofort', (t) => {
  let gebaut = 0;
  const Echt = Intl.DateTimeFormat;
  t.mock.method(Date.prototype, 'toLocaleDateString', () => { throw new Error('baut je Aufruf einen Formatierer'); });
  t.mock.method(Intl, 'DateTimeFormat', function (...a: ConstructorParameters<typeof Echt>) { gebaut++; return new Echt(...a); } as unknown as typeof Echt);
  const nacht = Date.parse('2026-12-06T23:30:00Z');
  const text = [
    ...Array.from({ length: 50 }, (_, i) => z('2026-12-06T23:10:00Z', `PROJ-${i}`, 10, 'ok', 'aaa')),
    z('kaputt', 'PROJ-99', 10, 'exit1', 'bbb'),
  ].map((v) => JSON.stringify(v)).join('\n');
  const heute = (zeitzone: string) => standJson(leer, nacht, { ...ANZEIGE, zeitzone }, text).auswertung.tage_7.at(-1)!;
  const kurz = (x: ReturnType<typeof heute>) => [x.tag, x.tickets, x.probleme, x.shas];
  assert.deepEqual(kurz(heute('Europe/Berlin')), ['2026-12-07', 50, 0, []]);
  assert.equal(gebaut, 1);
  assert.deepEqual(kurz(heute('UTC')), ['2026-12-06', 50, 0, []]);
  assert.equal(gebaut, 2);
});

test('Zuletzt fertig: neueste zuerst, Tokens je geänderte Zeile', () => {
  assert.deepEqual(auswertung(verlaufText, jetzt).zuletzt_fertig.map((f) => [f.ticket, f.tokens, f.cache, f.erfasste_laeufe, f.zusaetze, f.loeschungen, f.tokens_je_zeile, f.ram_peak_gb, f.swap_peak_gb]), [
    ['PROJ-9', null, null, 0, null, null, null, null, null],
    ['PROJ-1', 600_000, 5e6, 2, 50, 10, 10_000, null, null],
  ]);
});

test('Zweitmeinungen: 7 Tage je Quelle, blinde Urteile und Ausfälle zählen nicht als Urteil, Läufe bleiben unberührt', () => {
  const jetzt = Date.parse('2026-12-11T12:00:00Z');
  const z = (tage: number, rest: object) => JSON.stringify({ zeit: new Date(jetzt - tage * 86_400_000).toISOString(), ticket: 'PROJ-1', typ: 'zweitmeinung', ...rest });
  const text = [
    z(1, { quelle: 'codex', urteil: 'tragfähig', blind: false, pflicht: 0, befunde: 2, tokens: 100, cache: 10, dauer_s: 60 }),
    z(2, { quelle: 'codex', urteil: 'tragfähig mit Änderungen', blind: false, pflicht: 3, befunde: 0, tokens: 300, cache: 30, dauer_s: 120 }),
    z(2, { quelle: 'codex', urteil: 'tragfähig', blind: true, pflicht: 0, befunde: 0, tokens: 200, cache: 20, dauer_s: 90 }),
    z(2, { quelle: 'agy', codex_grund: 'Exit 1', urteil: 'nicht tragfähig', blind: false, pflicht: 2, befunde: 4, tokens: 500, cache: 50, dauer_s: 80 }),
    z(3, { quelle: 'ausfall', grund: 'Codex: Timeout nach 600 s; agy: keine Zeit mehr nach Codex', tokens: 0, cache: 0, dauer_s: 600 }),
    z(8, { quelle: 'codex', urteil: 'nicht tragfähig', blind: false, pflicht: 9, befunde: 9, tokens: 9, cache: 9, dauer_s: 9 }),
  ].join('\n');
  const out = auswertung(text, jetzt);
  assert.deepEqual(out.zweitmeinung_7t, {
    ausfall: 1,
    quellen: [
      { quelle: 'codex', anzahl: 3, blind: 1, tragfaehig: 1, mit_aenderungen: 1, nicht_tragfaehig: 0, pflicht_je_plan: 1.5, befunde_je_plan: 1, median_tokens: 200, median_cache: 20, median_dauer_s: 90 },
      { quelle: 'agy', anzahl: 1, blind: 0, tragfaehig: 0, mit_aenderungen: 0, nicht_tragfaehig: 1, pflicht_je_plan: 2, befunde_je_plan: 4, median_tokens: 500, median_cache: 50, median_dauer_s: 80 },
    ],
  });
  assert.equal(out.tage_7.reduce((s, t) => s + t.tickets, 0), 0);
});

test('Zweitmeinungen: alte Zeilen mit carbon zählen unter agy', () => {
  const jetzt = Date.parse('2026-12-11T12:00:00Z');
  const z = (quelle: string) => JSON.stringify({ zeit: new Date(jetzt - 86_400_000).toISOString(), ticket: 'PROJ-1', typ: 'zweitmeinung', quelle, urteil: 'tragfähig', blind: false, pflicht: 0, befunde: 0 });
  const { quellen } = auswertung([z('carbon'), z('agy'), 'kaputt'].join('\n'), jetzt).zweitmeinung_7t;
  assert.deepEqual(quellen.map((q) => [q.quelle, q.anzahl]), [['agy', 2]]);
});

test('Werkzeug-Versionen: unverändert unter dirigent.werkzeuge; die Oberfläche kennt jeden Stand in beiden Sprachen, nur über el()', () => {
  const w = [{ name: 'git', version: '2.53.0', geprueft: '2.53.0', stand: 'ok' as const }];
  assert.deepEqual(standJson(leer, 0, ANZEIGE, '', '', w).dirigent.werkzeuge, w);
  assert.equal(APP_JS.match(/werkzeuge: \{ titel: '[^']+', getestet: '[^']+', session: '[^']+', unbekannt: '[^']+', zu_alt: '[^']+', neu: '[^']+' \}/g)?.length, 2);
  assert.doesNotMatch(APP_JS, /innerHTML|insertAdjacentHTML/);
});

// Einzelne Teile der Oberfläche ohne Browser: der Quelltext-Abschnitt wird als Funktion ausgeführt.
const ausApp = <T>(von: string, bis: string, wert: string): T => {
  const a = APP_JS.indexOf(von);
  const b = APP_JS.indexOf(bis, a);
  assert.ok(a > 0 && b > a, von);
  return new Function(`${APP_JS.slice(a, b)}; return ${wert};`)() as T;
};

test('Oberfläche: gleiche Texte in DE und EN, jede Tätigkeit hat einen Satz', () => {
  const s = ausApp<Record<'de' | 'en', any>>('  const STRINGS = {', '  const T = STRINGS', 'STRINGS');
  const form = (x: any): unknown => (Array.isArray(x) ? x.length : x && typeof x === 'object' ? Object.fromEntries(Object.keys(x).sort().map((k) => [k, form(x[k])])) : typeof x);
  assert.deepEqual(form(s.de), form(s.en));
  for (const l of ['de', 'en'] as const) assert.deepEqual(Object.keys(s[l].taetigkeit).sort(), [...TAETIGKEITEN].sort());
});

test('Oberfläche „Wo es anhält“: Merge-Karten nur dort, Hinweis auf der Übersicht nur ohne jedes Ticket, nichts davon in /stand.json', () => {
  const abschnitt = (von: string, bis: string) => APP_JS.slice(APP_JS.indexOf(von), APP_JS.indexOf(bis, APP_JS.indexOf(von)));
  assert.match(abschnitt('  function renderAnhalten(', '  function renderMerge('), /haltKarte\('plan'.*renderBereiche\(\), renderMerge\(\), renderNachMerge\(\)/);
  assert.doesNotMatch(abschnitt('  function renderDienstEinstellungen(', '  // Karte eines Haltepunkts'), /renderMerge|renderNachMerge/);
  const noch = ausApp<(s: unknown) => boolean>('  const nochKeinTicket =', '  function renderUebersicht(', 'nochKeinTicket');
  const s = (x: object = {}, a: object = {}) => ({ laeufe: [], wartend: [], zurueckgehalten: [], ...x, auswertung: { zuletzt_fertig: [], tage_7: [{ tickets: 0 }], ...a } });
  assert.deepEqual([s(), s({ laeufe: [1] }), s({ wartend: [1] }), s({ zurueckgehalten: [1] }), s({}, { zuletzt_fertig: [1] }), s({}, { tage_7: [{ tickets: 1 }] })].map(noch), [true, false, false, false, false, false]);
  assert.doesNotMatch(JSON.stringify(standJson(leer, 0, ANZEIGE)), /stoppzonen|zonen|muster|nach_merge/);
});

test('Oberfläche „Nach dem Merge“: Vorschlag nur bei „fertig“ und gefundenem Ziel, Speichern erst mit dem Klick; alte Bauform nur Anzeige', () => {
  const code = `${APP_JS.slice(APP_JS.indexOf('  function haltKarte('), APP_JS.indexOf('  function renderBereiche('))}${APP_JS.slice(APP_JS.indexOf('  function renderNachMerge('), APP_JS.indexOf('  async function ladeDeployZiele('))}; return renderNachMerge();`;
  const T = ausApp<Record<'de' | 'en', any>>('  const STRINGS = {', '  const T = STRINGS', 'STRINGS').de;
  const gespeichert: unknown[] = [];
  const el = (tag: string, attrs: any, ...kinder: any[]) => ({ tag, attrs, kinder: kinder.flat(9).filter((k) => k !== null && k !== undefined) });
  const karte = (einstellungenDaten: object, deployZiele: unknown) => new Function('T', 'el', 'einstellungenDaten', 'deployZiele', 'nachEntwurf', 'mergeSpeichert', 'speichereWahl', code)(
    T, el, einstellungenDaten, deployZiele, 'fertig', false, (w: unknown) => void gespeichert.push(w));
  const knoepfe = (k: any): any[] => (k?.tag === 'button' ? [k] : (k?.kinder ?? []).flatMap(knoepfe));
  const warten = (k: any) => knoepfe(k).find((b) => b.kinder[0] === T.nach.warten);
  const z = { workflows: ['deploy.yml'], umgebungen: [], vorschlag: 'workflow:deploy.yml' };
  const knopf = warten(karte({ nach_merge: 'fertig' }, z));
  assert.deepEqual(gespeichert, []);
  knopf.attrs.onclick();
  assert.deepEqual(gespeichert, [{ nach_merge: 'workflow:deploy.yml' }]);
  for (const [d, ziele] of [[{ nach_merge: 'fertig' }, { ...z, vorschlag: null }], [{ nach_merge: 'workflow:x.yml' }, z], [{ nach_merge: 'fertig' }, 'laedt'], [{ nach_merge: 'fertig' }, 'fehler'], [{ nach_merge: 'fertig' }, null]] as const) assert.equal(warten(karte(d, ziele)), undefined);
  assert.deepEqual(knoepfe(karte({ nach_merge: 'fertig', nach_merge_fest: true }, z)), []);
});

test('Oberfläche „Geschützte Bereiche“: bearbeiten nur mit session_benutzer und ohne Datei; Vorschlag und Entfernen erst mit „Speichern“ wirksam, 0 Treffer und wegfallender Schutz als Warnung', () => {
  const code = APP_JS.slice(APP_JS.indexOf('  function haltKarte('), APP_JS.indexOf('  const zeigeBereiche ='));
  const T = ausApp<Record<'de' | 'en', any>>('  const STRINGS = {', '  const T = STRINGS', 'STRINGS').de;
  const el = (tag: string, attrs: any, ...kinder: any[]) => ({ tag, attrs: attrs ?? {}, kinder: kinder.flat(9).filter((k) => k !== null && k !== undefined), textContent: '', hidden: false });
  const alle = (k: any): any[] => (k && typeof k === 'object' ? [k, ...k.kinder.flatMap(alle)] : []);
  const text = (k: any): string => (typeof k === 'object' ? (k.hidden ? '' : k.textContent + k.kinder.map(text).join(' ')) : String(k));
  const seite = (daten: object, info: unknown) => {
    const gespeichert: any[] = [];
    const f = new Function('T', 'el', 'einstellungenDaten', 'bereicheInfo', 'speichereWahl', 'speicherMeldungen', `let bereicheEntwurf = null, meldungBeiBereichen = false, mergeSpeichert = false, einstellungenMeldung = '', einstellungenFehler = ''; const zeigeBereiche = () => {}, render = () => {}; ${code}; return { baue: renderBereiche, fehler: () => einstellungenFehler };`)(
      T, el, { zonen: [], stoppzonen_datei: null, stoppzonen_stufe: 'mensch', stoppzonen: null, als_benutzer: 'a', ...daten }, info, (w: unknown) => void gespeichert.push(w), () => []);
    const knopf = (name: string, nr = 0) => alle(f.baue()).filter((k) => k.tag === 'button' && k.kinder[0] === name)[nr];
    return { ...f, gespeichert, knopf, text: () => text(f.baue()), felder: () => alle(f.baue()).filter((k) => ['input', 'textarea'].includes(k.tag)) };
  };
  const A = T.anhalten;
  const info = { gespeichert: { alt: 0, gut: 2 }, vorschlaege: [{ bereich: 'datenbank', muster: ['**/*.sql', 'db/**'], treffer: 3, beispiele: ['<b>.sql'] }] };
  const x = seite({ stoppzonen: { alt: ['alt/**'], gut: ['gut/**'] } }, info);
  assert.ok([A.keinTreffer, A.treffer(2), A.gefunden('datenbank', 3, ['<b>.sql'])].every((t) => x.text().includes(t)), x.text());
  x.knopf(A.uebernehmen).attrs.onclick();
  assert.equal(x.knopf(A.uebernehmen), undefined);
  x.knopf(A.entfernen).attrs.onclick();
  assert.ok(x.text().includes(A.ohneSchutz(['alt'])));
  assert.deepEqual(x.gespeichert, []);
  x.knopf(A.neu).attrs.onclick(); // leere Zeile zählt nicht
  x.knopf(A.speichern).attrs.onclick();
  assert.deepEqual(x.gespeichert, [{ stoppzonen: { gut: ['gut/**'], datenbank: ['**/*.sql', 'db/**'] } }]);
  const [name, muster] = x.felder().slice(-2);
  name.attrs.oninput({ target: { value: ' Gut ' } }); muster.attrs.oninput({ target: { value: ' a/** \n\nb/**' } });
  x.knopf(A.speichern).attrs.onclick();
  assert.deepEqual([x.gespeichert.length, x.fehler()], [1, A.doppelt('gut')]);
  name.attrs.oninput({ target: { value: 'Neu' } });
  x.knopf(A.speichern).attrs.onclick();
  assert.deepEqual(x.gespeichert[1].stoppzonen.neu, ['a/**', 'b/**']);
  for (const [d, satz] of [[{ als_benutzer: null }, A.ohneBenutzer], [{ stoppzonen_datei: 'ops/x.toml' }, A.datei('ops/x.toml')]] as const) {
    const y = seite(d, info);
    assert.ok(y.text().includes(satz));
    assert.deepEqual([y.felder().length, y.knopf(A.speichern)], [0, undefined]);
  }
});

test('Oberfläche: eine offene Frage, die der Stand noch nicht kennt, bekommt trotzdem ihre Karte; bekannte stehen nur einmal da', () => {
  const wartende = ausApp<(s: unknown, offen: unknown[]) => any[]>('  function wartende(', '  function renderHeader(', 'wartende');
  const s = { wartend: [{ ticket: 'PROJ-1', art: 'blockiert', url: 'u' }, { ticket: 'PROJ-2', art: 'review' }] };
  const frage = (ticket: string, plan: boolean) => ({ ticket, titel: 't', plan, plan_version: plan ? 1 : null, text: 'x'.repeat(300) });
  const w = wartende(s, [frage('PROJ-1', true), frage('PROJ-2', true), frage('PROJ-3', false)]);
  assert.deepEqual(w.map((x) => [x.ticket, x.url, x.schritt, x.blockiert_grund?.length]), [['PROJ-1', 'u', undefined, undefined], ['PROJ-2', null, 'freigabe', 240], ['PROJ-3', null, null, 240]]);
  assert.deepEqual(wartende(null, []), []);
});

test('Oberfläche: Aufteilung der Wartenden nennt nur vorhandene Arten (0, 3, 4, 10)', () => {
  const s = ausApp<Record<'de' | 'en', any>>('  const STRINGS = {', '  const T = STRINGS', 'STRINGS');
  const a = APP_JS.indexOf('  function wartetArt(w)');
  const auf = new Function('T', `${APP_JS.slice(a, APP_JS.indexOf('  function karteWartet', a))}; return aufteilung;`)(s.de) as (l: object[]) => string;
  const plan = { blockiert_art: 'frage', schritt: 'freigabe' };
  const frage = { blockiert_art: 'frage', schritt: 'bau' };
  const halt = { blockiert_art: 'angehalten' };
  assert.deepEqual([[], [plan, frage, halt], [plan, plan, plan, {}], [...Array(6).fill(plan), ...Array(3).fill(frage), halt]].map(auf),
    ['', '1 Plan prüfen · 1 Frage · 1 angehalten', '3 Pläne prüfen · 1 blockiert', '6 Pläne prüfen · 3 Fragen · 1 angehalten']);
});

test('Darstellung: ohne Auswahl und ohne localStorage hell, auch wenn das System dunkel ist; Auswahl wird gemerkt', () => {
  const a = APP_JS.indexOf("  const DARSTELLUNG_LS");
  const code = `${APP_JS.slice(a, APP_JS.indexOf('  const STRINGS = {', a))}; return waehleDarstellung;`;
  const starte = (speicher: object, systemDunkel: boolean) => {
    let theme = '';
    const waehle = new Function('window', 'document', 'localStorage', code)({ matchMedia: () => ({ matches: systemDunkel, addEventListener() {} }) },
      { documentElement: { setAttribute: (_: string, wert: string) => { theme = wert; } } }, speicher) as (w: string) => void;
    return { waehle, theme: () => theme };
  };
  const wirft = { getItem() { throw new Error('gesperrt'); }, setItem() { throw new Error('gesperrt'); } };
  const ohne = starte(wirft, true);
  assert.equal(ohne.theme(), 'light');
  ohne.waehle('dunkel');
  assert.equal(ohne.theme(), 'dark');
  const m = new Map<string, string>();
  const speicher = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  starte(speicher, true).waehle('system');
  assert.equal(starte(speicher, true).theme(), 'dark');
  assert.equal(starte(speicher, false).theme(), 'light');
  assert.doesNotMatch(APP_CSS, /prefers-color-scheme/);
});

test('Oberfläche: „warten direkt darauf“ zählt ganze Ticket-Nummern; Gründe werden in beiden Sprachen erkannt', () => {
  const [wartenAuf, grundArt] = ausApp<[(id: string, z: { grund: string }[]) => number, (g: string) => string]>('  const wartenAuf =', '  // Schritte eines Tickets.', '[wartenAuf, grundArt]');
  const z = ['wartet auf Vorgänger PROJ-15 (Ready)', 'wartet auf Vorgänger PROJ-2 (Ready), PROJ-1 (Blocked)', 'waiting for PROJ-1 (shared file: a.ts)', 'XPROJ-1', 'PROJ-1-b'].map((grund) => ({ grund }));
  assert.deepEqual(['PROJ-1', 'PROJ-15', 'PROJ-3'].map((id) => wartenAuf(id, z)), [2, 1, 0]);
  for (const t of [TEXTE.de, TEXTE.en]) {
    assert.deepEqual([t.bauMax(1), t.bauRam('9', 11), t.wartetVorgaenger('PROJ-1 (Ready)'), t.gemeinsam('PROJ-1', 'a.ts'), t.ohneDateien('PROJ-1'), 'x'].map(grundArt),
      ['bauplatz', 'ram', 'ticket', 'datei', 'datei', 'sonst']);
  }
});

test('standJson: Schema v1, echte Messdaten, null statt 0 für fehlende Werte, Legacy-Zeilen', () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z');
  const detail: StandDetail = {
    version: 'abc1234',
    gestartetAm: t0 - 3600_000,
    letzterTickAm: t0 - 15_000,
    trackerZuletztOkAm: t0 - 15_000,
    drain: false,
    konfigGueltig: true,
    trackerTyp: 'youtrack',
    rollen: {
      planer: { anbieter: 'claude', modell: 'opus', effort: 'high', url: null },
      bauer: { anbieter: 'claude', modell: 'sonnet', effort: 'medium' },
      pruefer: { anbieter: 'lokal', modell: 'qwen3', effort: 'medium', url: 'http://127.0.0.1:11434/v1' },
      zweitmeinung: [{ anbieter: 'codex', modell: null, effort: null, url: null }],
    },
    startBlocker: [],
    meldungen: ['PROJ-2: Bau wartet: max_bau (1) erreicht'],
    kapazitaet: {
      laeufeAktiv: 1, maxParallel: 4, bauAktiv: 1, maxBau: 2,
      ramFreiGb: 18.5, minRamGb: 10, minRamBauGb: 11, platzFreiGb: 42.1, minFreiGb: 5,
    },
    limit: {
      pausiert: false,
      pauseBis: null,
      pauseQuelle: null,
      letztesEreignis: {
        status: 'allowed_warning',
        limitTyp: 'five_hour',
        resetsAtMs: t0 + 1800_000,
        auslastung: 0.88,
        beobachtetAm: t0 - 5000,
      },
    },
    laeufe: [{
      ticket: 'PROJ-10', titel: 'Laufend', phase: 'bau', bau: true, nacharbeit: false,
      anbieter: 'claude', modell: 'sonnet', effort: 'medium', seit: t0 - 120_000, letzteAktivitaet: t0 - 10_000,
      letztesWerkzeug: 'Edit', tokensLauf: 500, cacheLauf: 2000, kostenUsdLauf: 0.1234567,
      tokensTicket: 1500, cacheTicket: 5000, ramPeakGb: 1.2, swapPeakGb: null,
      planVersion: 2, pr: null,
    }],
    wartend: [
      { ticket: 'PROJ-11', titel: 'Frage', status: 'Blocked', phase: 'blocked', phaseSeit: t0 - 60_000, planVersion: 1, pr: null },
      { ticket: 'PROJ-12', titel: 'PR offen', status: 'In Review', phase: 'review', phaseSeit: t0 - 300_000, planVersion: 1, pr: 'https://github.com/x/r/pull/12', mergeSelbst: true },
      { ticket: 'PROJ-13', titel: 'Ohne Datensatz', status: 'Blocked', phase: null, phaseSeit: null, planVersion: null, pr: null },
    ],
    zurueckgehalten: [{ ticket: 'PROJ-2', grund: 'Bau wartet: max_bau (1) erreicht' }],
  };

  const verbrauch = [
    // Komplettes Ticket PROJ-100: Plan + Bau + Zweitmeinung mit Fehlversuch + Done mit phasen_ms
    JSON.stringify({ zeit: '2026-12-10T09:00:00Z', ticket: 'PROJ-100', phase: 'plan', grund: 'ok', tokens: 1000, cache: 5000, dauer_s: 45, kosten_usd: 0.04, vollstaendigkeit: 'vollstaendig', ram_peak_gb: 0.8 }),
    JSON.stringify({ zeit: '2026-12-10T10:00:00Z', ticket: 'PROJ-100', phase: 'bau', grund: 'ok', tokens: 3000, cache: 15000, dauer_s: 120, kosten_usd: 0.12, vollstaendigkeit: 'vollstaendig', ram_peak_gb: 2.4, swap_peak_gb: 0.1 }),
    JSON.stringify({ zeit: '2026-12-10T09:05:00Z', ticket: 'PROJ-100', typ: 'zweitmeinung', quelle: 'agy', urteil: 'tragfähig', blind: false, pflicht: 0, befunde: 1, dauer_s: 30, tokens: 400, cache: 200, fehlversuch_tokens: 150, fehlversuch_cache: 50 }),
    JSON.stringify({ zeit: '2026-12-10T10:30:00Z', ticket: 'PROJ-100', typ: 'done', pr: 'https://github.com/x/r/pull/100', zusaetze: 80, loeschungen: 20, phasen_ms: { plan: 60_000, freigabe: 300_000, bau: 180_000 } }),
    // Legacy-Ticket PROJ-99 ohne Kosten, ohne phasen_ms, ohne vollstaendigkeit
    JSON.stringify({ zeit: '2026-12-09T10:00:00Z', ticket: 'PROJ-99', phase: 'bau', grund: 'ok', tokens: 2000, cache: 1000 }),
    JSON.stringify({ zeit: '2026-12-09T12:00:00Z', ticket: 'PROJ-99', typ: 'done', pr: 'https://github.com/x/r/pull/99', zusaetze: 10, loeschungen: 10 }),
    // Done-Ticket PROJ-98 ganz ohne erfasste Läufe
    JSON.stringify({ zeit: '2026-12-08T12:00:00Z', ticket: 'PROJ-98', typ: 'done', pr: 'https://github.com/x/r/pull/98' }),
    // Zweitmeinung Ausfall ohne Tokens (null) + nur blinder Codex-Aufruf + Review (lokal)
    JSON.stringify({ zeit: '2026-12-10T11:00:00Z', ticket: 'PROJ-101', typ: 'zweitmeinung', quelle: 'ausfall', grund: 'Exit 1', tokens: null, cache: null, dauer_s: 2 }),
    JSON.stringify({ zeit: '2026-12-10T11:05:00Z', ticket: 'PROJ-101', typ: 'zweitmeinung', quelle: 'codex', urteil: 'tragfähig', blind: true, pflicht: 0, befunde: 0, tokens: 200, cache: 50, dauer_s: 15 }),
    JSON.stringify({ zeit: '2026-12-10T11:10:00Z', ticket: 'PROJ-101', typ: 'zweitmeinung', quelle: 'lokal', urteil: 'tragfähig mit Änderungen', blind: false, pflicht: 1, befunde: 2, tokens: 120, cache: 0, dauer_s: 8 }),
    JSON.stringify({ zeit: '2026-12-10T11:15:00Z', ticket: 'PROJ-101', typ: 'review', quelle: 'claude', urteil: 'freigabe', blind: false, pflicht: 0, befunde: 1, tokens: 450, cache: 90, dauer_s: 18 }),
    JSON.stringify({ zeit: '2026-12-10T11:20:00Z', ticket: 'PROJ-101', typ: 'review', quelle: 'ausfall', grund: 'Timeout', tokens: null, cache: null, dauer_s: 5 }),
  ].join('\n');

  const out = standJson(detail, t0, ANZEIGE, verbrauch);
  assert.equal(out.dirigent.werkzeuge, null); // Abfrage beim Dienststart noch nicht fertig
  assert.equal(out.schema_version, 1);
  assert.equal(out.dirigent.version, 'abc1234');
  assert.equal(out.dirigent.release, JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  assert.equal(out.dirigent.tracker_typ, 'youtrack');
  assert.deepEqual(out.wartend.map((w) => w.merge_selbst), [false, true, false]);
  assert.deepEqual([out.dirigent.staging_aktiv, out.laeufe[0].schritt, out.laeufe[0].taetigkeit, out.wartend[0].schritt], [false, null, null, null]);
  assert.deepEqual(out.dirigent.meldungen, detail.meldungen);
  assert.equal(out.dirigent.rollen?.pruefer?.anbieter, 'lokal');
  assert.equal(out.laeufe[0].anbieter, 'claude');
  assert.equal(out.kapazitaet.ram_frei_gb, 18.5);
  assert.equal(out.limit.pausiert, false);
  assert.equal(out.limit.pause_quelle, null);
  assert.equal(out.limit.letztes_ereignis?.auslastung, 0.88);
  assert.equal(out.laeufe[0].kosten_usd_lauf, 0.123457);
  assert.equal(out.laeufe[0].laufzeit_s, 120);
  assert.deepEqual(out.wartend.map((w) => w.art), ['blockiert', 'review', 'blockiert']);
  assert.equal(out.wartend[2].phase, null);
  assert.deepEqual(out.zurueckgehalten, [{ ticket: 'PROJ-2', grund: 'Bau wartet: max_bau (1) erreicht' }]);

  // Tage ohne Tickets haben null statt 0 für Mediane
  const leererTag = out.auswertung.tage_7.find((t) => t.tickets === 0)!;
  assert.equal(leererTag.median_tokens, null);
  assert.equal(leererTag.median_cache, null);
  assert.equal(leererTag.median_laeufe, null);

  // Zuletzt fertig: neueste zuerst (PROJ-98, PROJ-99, PROJ-100)
  const [f98, f99, f100] = out.auswertung.zuletzt_fertig;
  assert.equal(f98.ticket, 'PROJ-98');
  assert.equal(f98.vollstaendigkeit, 'unbekannt');
  assert.equal(f98.tokens, null);
  assert.equal(f98.kosten_usd, null);
  assert.equal(f98.dauer_laeufe_s, null);

  assert.equal(f99.ticket, 'PROJ-99');
  assert.equal(f99.vollstaendigkeit, 'teilweise');
  assert.equal(f99.tokens, 2000);
  assert.equal(f99.kosten_usd, null);
  assert.equal(f99.dauer_je_phase_s, null);

  assert.equal(f100.ticket, 'PROJ-100');
  assert.equal(f100.vollstaendigkeit, 'vollstaendig');
  assert.equal(f100.tokens, 4000);
  assert.equal(f100.cache, 20000);
  assert.equal(f100.kosten_usd, 0.16);
  assert.equal(f100.kosten_erfasst_laeufe, 2);
  assert.equal(f100.dauer_laeufe_s, 165);
  assert.deepEqual(f100.laufzeit_je_phase_s, { plan: 45, bau: 120 });
  assert.deepEqual(f100.dauer_je_phase_s, { plan: 60, freigabe: 300, bau: 180 });
  assert.equal(f100.zweitmeinung_aufrufe, 1);
  assert.equal(f100.zweitmeinung_tokens, 550);
  assert.equal(f100.zweitmeinung_cache, 250);
  assert.equal(f100.tokens_je_zeile, 40);

  // Zweitmeinung 7 Tage: nur blinder Codex-Aufruf liefert null für Pflicht/Befunde je Plan; dynamische Quellen (inkl. lokal) + review_7t
  const codex7 = out.auswertung.zweitmeinung_7t.quellen.find((q) => q.quelle === 'codex')!;
  assert.equal(codex7.pflicht_je_plan, null);
  assert.equal(codex7.befunde_je_plan, null);
  assert.equal(out.auswertung.zweitmeinung_7t.ausfall, 1);
  const lokal7 = out.auswertung.zweitmeinung_7t.quellen.find((q) => q.quelle === 'lokal')!;
  assert.equal(lokal7.mit_aenderungen, 1);
  assert.equal(lokal7.median_tokens, 120);
  assert.equal(out.auswertung.review_7t.ausfall, 1);
  assert.equal(out.auswertung.review_7t.quellen[0].quelle, 'claude');
  assert.equal(out.auswertung.review_7t.quellen[0].freigabe, 1);
  assert.equal(out.auswertung.review_7t.quellen[0].befunde_je_review, 1);
});

test('httpHandler: GET / und GET /stand.json liefern 200 mit no-store, andere Pfade/Methoden 404', () => {
  const handler = httpHandler({ html: () => '<h1>ok</h1>', json: () => ({ schema_version: 1 }) });
  const rufe = (method: string, url: string) => {
    let status = 0;
    let headers: Record<string, string> | undefined;
    let body = '';
    handler({ method, url }, {
      writeHead(code, h) {
        status = code;
        headers = h;
        return { end(b = '') { body = b; } };
      },
    });
    return { status, headers, body };
  };

  assert.deepEqual(rufe('GET', '/'), {
    status: 200,
    headers: { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' },
    body: '<h1>ok</h1>',
  });
  assert.deepEqual(rufe('GET', '/stand.json'), {
    status: 200,
    headers: { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' },
    body: '{"schema_version":1}',
  });
  assert.equal(rufe('POST', '/stand.json').status, 404);
  assert.equal(rufe('GET', '/anderes').status, 404);
});

test('standJson tage_7: Tag mit ausschließlich ungemessenen Läufen liefert null für Mediane statt 0', () => {
  const t0 = Date.parse('2026-12-10T12:00:00Z');
  const detail: StandDetail = {
    version: 'abc', gestartetAm: t0, letzterTickAm: t0, trackerZuletztOkAm: t0,
    drain: false, konfigGueltig: true, trackerTyp: 'youtrack', rollen: null, startBlocker: [], meldungen: [],
    kapazitaet: { laeufeAktiv: 0, maxParallel: 2, bauAktiv: 0, maxBau: 1, ramFreiGb: 10, minRamGb: 5, minRamBauGb: 10, platzFreiGb: 20, minFreiGb: 5 },
    limit: { pausiert: false, pauseBis: null, pauseQuelle: null, letztesEreignis: null },
    laeufe: [], wartend: [], zurueckgehalten: [],
  };
  const verbrauch = [
    JSON.stringify({ zeit: '2026-12-10T09:00:00Z', ticket: 'PROJ-1', phase: 'plan', grund: 'exit1', tokens: null, cache: null, vollstaendigkeit: 'keine' }),
  ].join('\n');
  const out = standJson(detail, t0, ANZEIGE, verbrauch);
  assert.equal(out.dirigent.werkzeuge, null); // Abfrage beim Dienststart noch nicht fertig
  const heute = out.auswertung.tage_7.find((t) => t.tag === '2026-12-10')!;
  assert.equal(heute.tickets, 1);
  assert.equal(heute.median_tokens, null);
  assert.equal(heute.median_cache, null);
  assert.equal(heute.median_laeufe, 1);
  assert.equal(heute.probleme, 1);
});

test('oberflaecheHtml: kein Inline-Skript, escaped CSRF-Token, lesend ohne Token', () => {
  const htmlSchreib = oberflaecheHtml({ sprache: 'de', csrfToken: 'tok"<b>&', schreibbar: true });
  assert.match(htmlSchreib, /content="tok&#34;&#60;b&#62;&#38;"/);
  assert.match(htmlSchreib, /<meta name="dirigent-schreibbar" content="1">/);
  assert.match(htmlSchreib, /<script defer src="\/app\.js"><\/script>/);
  assert.doesNotMatch(htmlSchreib, /<script>[^<]+<\/script>/);
  const htmlLesend = oberflaecheHtml({ sprache: 'en', csrfToken: 'geheim', schreibbar: false });
  assert.match(htmlLesend, /<html lang="en">/);
  assert.match(htmlLesend, /<meta name="dirigent-token" content="">/);
  assert.match(htmlLesend, /<meta name="dirigent-schreibbar" content="0">/);
  assert.equal(htmlLesend.includes('geheim'), false);
});

test('httpHandler Stufe 8: DNS-Rebinding, CSP, Origin/Token/Limit/Konflikt bei /api/einstellungen', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-http-'));
  const wf = join(dir, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW);
  const token = 'test-csrf-token-123456';
  let port = 0;
  const erlaubt = new Set<string>();
  const handler = httpHandler({
    html: () => oberflaecheHtml({ sprache: 'de', csrfToken: token, schreibbar: true }),
    json: () => ({ schema_version: 1 }),
    css: APP_CSS,
    js: APP_JS,
    symbol: APP_SYMBOL,
    csp: OBERFLAECHE_CSP,
    erlaubteHosts: erlaubt,
    csrfToken: token,
    schluessel: () => SCHLUESSEL,
    einstellungenLesen: () => liesEinstellungen(wf),
    einstellungenSpeichern: (body) => speichereEinstellungen(wf, body),
  });
  const srv = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  port = (srv.address() as { port: number }).port;
  erlaubt.add(`127.0.0.1:${port}`);
  erlaubt.add(`localhost:${port}`);

  const rawReq = (opts: { method: string; path: string; headers?: Record<string, string>; body?: string }) =>
    new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: string }>((resolve, reject) => {
      const r = httpRequest({ host: '127.0.0.1', port, method: opts.method, path: opts.path, headers: opts.headers, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c as Buffer));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }));
      });
      r.on('error', reject);
      if (opts.body !== undefined) r.write(opts.body);
      r.end();
    });

  try {
    // 1. DNS-Rebinding via fremden Host-Header wird auf / und /stand.json abgewiesen
    const rebind1 = await rawReq({ method: 'GET', path: '/', headers: { Host: `evil.example:${port}` } });
    assert.equal(rebind1.status, 403);
    const rebind2 = await rawReq({ method: 'GET', path: '/stand.json', headers: { Host: `evil.example:${port}` } });
    assert.equal(rebind2.status, 403);

    // 2. HTML + statische Assets mit CSP & nosniff
    const htmlRes = await rawReq({ method: 'GET', path: '/', headers: { Host: `127.0.0.1:${port}` } });
    assert.equal(htmlRes.status, 200);
    assert.equal(htmlRes.headers['content-security-policy'], OBERFLAECHE_CSP);
    assert.equal(htmlRes.headers['x-content-type-options'], 'nosniff');
    const jsRes = await rawReq({ method: 'GET', path: '/app.js', headers: { Host: `127.0.0.1:${port}` } });
    assert.equal(jsRes.status, 200);
    assert.match(String(jsRes.headers['content-type']), /application\/javascript/);
    assert.equal(jsRes.headers['x-content-type-options'], 'nosniff');
    assert.match(htmlRes.body, /<link rel="icon" type="image\/svg\+xml" href="\/symbol\.svg">/);
    const bild = await rawReq({ method: 'GET', path: '/symbol.svg', headers: { Host: `127.0.0.1:${port}` } });
    assert.deepEqual([bild.status, bild.headers['content-type'], bild.body], [200, 'image/svg+xml; charset=utf-8', APP_SYMBOL]);
    assert.match(APP_SYMBOL, /^<svg xmlns="http:\/\/www\.w3\.org\/2000\/svg" viewBox=[\s\S]*<\/svg>\n$/);

    // 3. GET /api/einstellungen ohne Token -> 403, mit Token -> 200
    const unauth = await rawReq({ method: 'GET', path: '/api/einstellungen', headers: { Host: `127.0.0.1:${port}` } });
    assert.equal(unauth.status, 403);
    const okGet = await rawReq({ method: 'GET', path: '/api/einstellungen', headers: { Host: `127.0.0.1:${port}`, 'X-Dirigent-Token': token, 'X-Dirigent-Schluessel': SCHLUESSEL } });
    assert.equal(okGet.status, 200);
    for (const k of [{}, { 'X-Dirigent-Schluessel': FALSCH }] as Record<string, string>[]) {
      const ohneS = await rawReq({ method: 'GET', path: '/api/einstellungen', headers: { Host: `127.0.0.1:${port}`, 'X-Dirigent-Token': token, ...k } });
      assert.equal(ohneS.status, 403);
      assert.equal(JSON.parse(ohneS.body).code, 'schluessel');
    }
    const daten = JSON.parse(okGet.body);

    const payload = JSON.stringify({
      revision: daten.revision,
      rollen: { ...daten.rollen, bauer: { modell: 'opus', effort: 'high' } },
    });
    const postHeaders = {
      Host: `127.0.0.1:${port}`,
      Origin: `http://127.0.0.1:${port}`,
      'Sec-Fetch-Site': 'same-origin',
      'X-Dirigent-Token': token,
      'X-Dirigent-Schluessel': SCHLUESSEL,
      'Content-Type': 'application/json',
    };
    const { 'X-Dirigent-Schluessel': _s, ...postOhneS } = postHeaders;
    for (const h of [postOhneS, { ...postHeaders, 'X-Dirigent-Schluessel': FALSCH }]) {
      const r = await rawReq({ method: 'POST', path: '/api/einstellungen', headers: h, body: payload });
      assert.equal(r.status, 403);
      assert.equal(JSON.parse(r.body).code, 'schluessel');
    }

    // 4. Origin null, cross-origin, cross-site, falscher Content-Type, > 64 KB
    assert.equal((await rawReq({ method: 'POST', path: '/api/einstellungen', headers: { ...postHeaders, Origin: 'null' }, body: payload })).status, 403);
    assert.equal((await rawReq({ method: 'POST', path: '/api/einstellungen', headers: { ...postHeaders, Origin: 'http://evil.example' }, body: payload })).status, 403);
    assert.equal((await rawReq({ method: 'POST', path: '/api/einstellungen', headers: { ...postHeaders, 'Sec-Fetch-Site': 'cross-site' }, body: payload })).status, 403);
    assert.equal((await rawReq({ method: 'POST', path: '/api/einstellungen', headers: { ...postHeaders, 'Content-Type': 'text/plain' }, body: payload })).status, 415);
    assert.equal((await rawReq({ method: 'POST', path: '/api/einstellungen', headers: { ...postHeaders, 'Content-Type': 'application/jsonp' }, body: payload })).status, 415);
    assert.equal((await rawReq({ method: 'POST', path: '/api/einstellungen', headers: postHeaders, body: JSON.stringify({ big: 'x'.repeat(70_000) }) })).status, 413);

    // 5. Zwei parallele POSTs mit derselben Revision: einer gewinnt (200), der zweite bekommt 409
    const [p1, p2] = await Promise.all([
      rawReq({ method: 'POST', path: '/api/einstellungen', headers: postHeaders, body: payload }),
      rawReq({ method: 'POST', path: '/api/einstellungen', headers: postHeaders, body: payload }),
    ]);
    assert.deepEqual([p1.status, p2.status].sort(), [200, 409]);

    // 6. Lesender Handler (status_hosts) sperrt /api/einstellungen komplett
    const ro = httpHandler({ html: () => 'ok', json: () => ({}), erlaubteHosts: new Set([`192.0.2.1:${port}`]) });
    let roStatus = 0;
    ro({ method: 'GET', url: '/api/einstellungen', headers: { host: `192.0.2.1:${port}` } }, { writeHead(c) { roStatus = c; return { end() {} }; } });
    assert.equal(roStatus, 403);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
    rmSync(dir, { recursive: true, force: true });
  }
});

test('standJson Stufe 9: auswertung.evals liefert letzte 10 gültige Läufe neueste zuerst ohne Schätzwerte', () => {
  const evalZeilen = [
    '{kaputt json',
    ...Array.from({ length: 12 }, (_, i) =>
      JSON.stringify({
        id: `eval-${i + 1}`,
        zeit: `2026-12-18T00:${String(i).padStart(2, '0')}:00.000Z`,
        suite: `suite-${i + 1}`,
        dirigent: 'abc1234',
        wiederholungen: 1,
        kandidaten: [
          {
            name: 'codex-m',
            anbieter: 'codex',
            modell: null,
            effort: 'medium',
            bestanden: i % 2,
            gesamt: 1,
            quote: i % 2,
            blind: 0,
            fehler: 0,
            median_tokens: i === 11 ? null : 1000 + i,
            median_cache: null,
            kosten_usd: null,
            median_dauer_s: 5,
            median_ram_peak_gb: null,
          },
        ],
      }),
    ),
  ].join('\n');

  const t0 = Date.parse('2026-12-18T01:00:00.000Z');
  const detail: StandDetail = {
    version: 'abc1234',
    gestartetAm: t0 - 1000,
    letzterTickAm: t0,
    trackerZuletztOkAm: t0,
    drain: false,
    konfigGueltig: true,
    trackerTyp: 'youtrack',
    rollen: null,
    startBlocker: [],
    meldungen: [],
    kapazitaet: { laeufeAktiv: 0, maxParallel: 2, bauAktiv: 0, maxBau: 1, ramFreiGb: 16, minRamGb: 8, minRamBauGb: 10, platzFreiGb: 40, minFreiGb: 5 },
    limit: { pausiert: false, pauseBis: null, pauseQuelle: null, letztesEreignis: null },
    laeufe: [],
    wartend: [],
    zurueckgehalten: [],
  };
  const out = standJson(detail, t0, ANZEIGE, '', evalZeilen);
  assert.equal(out.auswertung.evals.length, 10);
  assert.equal(out.auswertung.evals[0].id, 'eval-12');
  assert.equal(out.auswertung.evals[9].id, 'eval-3');
  assert.equal(out.auswertung.evals[0].kandidaten[0].median_tokens, null);
  assert.equal(out.auswertung.evals[0].kandidaten[0].kosten_usd, null);
});

test('Stufe 10: standJson projiziert limit.bremse, limit.fenster und wartend[*].blockiert_* ohne Secrets', () => {
  const t0 = Date.parse('2026-12-18T10:00:00.000Z');
  const f1 = { status: 'allowed_warning', limitTyp: 'five_hour', resetsAtMs: t0 + 1_800_000, auslastung: 0.85, beobachtetAm: t0 - 10_000 };
  const detail: StandDetail = {
    version: 'abc1234',
    gestartetAm: t0 - 5000,
    letzterTickAm: t0,
    trackerZuletztOkAm: t0,
    drain: false,
    konfigGueltig: true,
    trackerTyp: 'youtrack',
    rollen: null,
    startBlocker: [],
    meldungen: [],
    kapazitaet: { laeufeAktiv: 1, maxParallel: 2, bauAktiv: 0, maxBau: 1, ramFreiGb: 16, minRamGb: 8, minRamBauGb: 10, platzFreiGb: 40, minFreiGb: 5 },
    limit: {
      pausiert: false,
      pauseBis: null,
      pauseQuelle: null,
      letztesEreignis: f1,
      bremse: {
        aktiv: true,
        stufe: 'drossel',
        maxParallelEffektiv: 1,
        bis: t0 + 1_800_000,
        ausloeser: f1,
        schwellen: { drosselAb: 0.8, drosselParallel: 1, stoppAb: 0.92, warnungBremst: true, verfallMin: 60 },
      },
      fenster: [f1],
    },
    laeufe: [],
    wartend: [
      {
        ticket: 'PROJ-77',
        titel: 'Frage offen',
        status: 'Blocked',
        phase: 'blocked',
        phaseSeit: t0 - 30_000,
        planVersion: 1,
        pr: null,
        blockiertArt: 'frage',
        blockiertGrund: 'Plan zur Freigabe: Auth prüfen',
        blockiertAm: '2026-12-18T09:59:30.000Z',
      },
    ],
    zurueckgehalten: [],
  };
  const out = standJson(detail, t0, ANZEIGE);
  assert.equal(out.limit.bremse?.stufe, 'drossel');
  assert.equal(out.limit.bremse?.max_parallel_effektiv, 1);
  assert.equal(out.limit.fenster.length, 1);
  assert.equal(out.limit.fenster[0]?.limit_typ, 'five_hour');
  assert.equal(out.wartend[0].blockiert_art, 'frage');
  assert.equal(out.wartend[0].blockiert_grund, 'Plan zur Freigabe: Auth prüfen');
  assert.equal(out.wartend[0].blockiert_am, '2026-12-18T09:59:30.000Z');
  assert.equal(JSON.stringify(out).includes('webhook_url'), false);
});

test('Stufe 11: /stand.json projiziert dirigent.update und /api/update/* fordert Loopback + CSRF + Origin', async () => {
  const token = 'test-csrf-update-123';
  const erlaubteHosts = new Set<string>();
  let port = 0;
  let pruefAufrufe = 0;
  const fakeStand = {
    status: 'verfuegbar',
    aktuell_sha: 'a'.repeat(40),
    ziel_sha: 'b'.repeat(40),
    commits_hinterher: 2,
    commits: ['bbbbbbb feat: neu'],
    geprueft_am: '2026-12-18T10:00:00.000Z',
    letztes_update_am: null,
    pruefungen: [],
    fehler: null,
  };
  const handler = httpHandler({
    html: () => 'ok',
    json: () => ({ schema_version: 1, dirigent: { update: fakeStand } }),
    erlaubteHosts,
    csrfToken: token,
    schluessel: () => SCHLUESSEL,
    updatePruefen: () => { pruefAufrufe++; return { update: fakeStand }; },
    updateStarten: () => ({ update: { ...fakeStand, status: 'pruefe' } }),
  });
  const srv = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  port = (srv.address() as { port: number }).port;
  erlaubteHosts.add(`127.0.0.1:${port}`);
  try {
    const post = (path: string, headers: Record<string, string>) =>
      new Promise<{ status: number; body: string }>((resolve, reject) => {
        const r = httpRequest({ host: '127.0.0.1', port, method: 'POST', path, headers, agent: false }, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c) => chunks.push(c as Buffer));
          res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
        });
        r.on('error', reject);
        r.write('{}');
        r.end();
      });

    // Ohne CSRF-Token abgelehnt
    const ohneTok = await post('/api/update/pruefen', { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' });
    assert.equal(ohneTok.status, 403);
    assert.equal(pruefAufrufe, 0);

    // Token + Origin, aber ohne oder mit falschem Schlüssel: 403 code "schluessel", Handler nicht aufgerufen
    for (const weg of ['/api/update/pruefen', '/api/update/starten']) {
      for (const k of [{}, { 'X-Dirigent-Schluessel': FALSCH }] as Record<string, string>[]) {
        const r = await post(weg, { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'X-Dirigent-Token': token, 'Content-Type': 'application/json', ...k });
        assert.equal(r.status, 403);
        assert.equal(JSON.parse(r.body).code, 'schluessel');
      }
    }
    assert.equal(pruefAufrufe, 0);

    // Mit CSRF-Token + Origin -> 200 bzw. 202
    const okPruef = await post('/api/update/pruefen', {
      Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'X-Dirigent-Token': token, 'X-Dirigent-Schluessel': SCHLUESSEL, 'Content-Type': 'application/json',
    });
    assert.equal(okPruef.status, 200);
    assert.equal(pruefAufrufe, 1);

    const okStart = await post('/api/update/starten', {
      Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'X-Dirigent-Token': token, 'X-Dirigent-Schluessel': SCHLUESSEL, 'Content-Type': 'application/json',
    });
    assert.equal(okStart.status, 202);
    assert.equal(JSON.parse(okStart.body).update.status, 'pruefe');

    let aktiv = false;
    let reserviert = false;
    const hParallel = httpHandler({
      html: () => 'ok',
      json: () => ({}),
      erlaubteHosts,
      csrfToken: token,
      schluessel: () => SCHLUESSEL,
      updateStarten: async () => {
        if (reserviert || aktiv) throw new UpdateKonfliktFehler('Update-Prüfung oder Drain läuft bereits', 409);
        reserviert = true;
        await new Promise((r) => setTimeout(r, 25));
        aktiv = true;
        reserviert = false;
        return { update: { ...fakeStand, status: 'pruefe' } };
      },
    });
    const srvPar = createServer((req, res) => void hParallel(req, res));
    await new Promise<void>((r) => srvPar.listen(0, '127.0.0.1', r));
    const portPar = (srvPar.address() as { port: number }).port;
    erlaubteHosts.add(`127.0.0.1:${portPar}`);
    try {
      const postPar = () =>
        new Promise<number>((resolve, reject) => {
          const r = httpRequest({
            host: '127.0.0.1', port: portPar, method: 'POST', path: '/api/update/starten', agent: false,
            headers: { Host: `127.0.0.1:${portPar}`, Origin: `http://127.0.0.1:${portPar}`, 'X-Dirigent-Token': token, 'X-Dirigent-Schluessel': SCHLUESSEL, 'Content-Type': 'application/json' },
          }, (res) => {
            res.resume();
            res.on('end', () => resolve(res.statusCode ?? 0));
          });
          r.on('error', reject);
          r.write('{}');
          r.end();
        });
      const codes = await Promise.all([postPar(), postPar()]);
      assert.deepEqual(codes.sort(), [202, 409]);
    } finally {
      await new Promise<void>((r) => srvPar.close(() => r()));
    }

    // Nicht-Loopback-Remote wird direkt abgewiesen, selbst mit gültigen Headern
    let statusRemote = 0;
    await handler(
      {
        method: 'POST',
        url: '/api/update/pruefen',
        socket: { remoteAddress: '10.0.0.5' },
        headers: { host: `127.0.0.1:${port}`, origin: `http://127.0.0.1:${port}`, 'x-dirigent-token': token, 'content-type': 'application/json' },
      },
      { writeHead(code) { statusRemote = code; return { end() {} }; } },
    );
    assert.equal(statusRemote, 403);

    // Lesender Handler ohne Update-Callbacks liefert 404
    const readOnly = httpHandler({ html: () => 'ok', json: () => ({}), erlaubteHosts });
    let roStatus = 0;
    readOnly(
      { method: 'POST', url: '/api/update/pruefen', headers: { host: `127.0.0.1:${port}` } },
      { writeHead(code) { roStatus = code; return { end() {} }; } },
    );
    assert.equal(roStatus, 404);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test('Stufe 12: POST /api/kapazitaet/vorschlag nur mit Loopback, CSRF und Origin; ungültiger Body 400; lesend 404', async () => {
  const token = 'test-csrf-token-123456';
  const erlaubteHosts = new Set<string>();
  const handler = httpHandler({
    html: () => 'ok',
    json: () => ({}),
    erlaubteHosts,
    csrfToken: token,
    schluessel: () => SCHLUESSEL,
    kapazitaetVorschlag: (body) => kapazitaetsVorschlag(body, () => ({ ram_gb: 64, kerne: 16 })),
  });
  const srv = createServer((req, res) => void handler(req, res));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  erlaubteHosts.add(`127.0.0.1:${port}`);
  const post = (headers: Record<string, string>, body: string) =>
    new Promise<{ status: number; body: string }>((resolve, reject) => {
      const r = httpRequest({ host: '127.0.0.1', port, method: 'POST', path: '/api/kapazitaet/vorschlag', headers, agent: false }, (res) => {
        const chunks: Buffer[] = [];
        res.on('data', (c) => chunks.push(c as Buffer));
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: Buffer.concat(chunks).toString('utf8') }));
      });
      r.on('error', reject);
      r.write(body);
      r.end();
    });
  const h = { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin', 'X-Dirigent-Token': token, 'X-Dirigent-Schluessel': SCHLUESSEL, 'Content-Type': 'application/json' };
  try {
    const { 'X-Dirigent-Token': _, ...ohneToken } = h;
    assert.equal((await post(ohneToken, '{"bau_peak_gb":2}')).status, 403);
    const { 'X-Dirigent-Schluessel': _s, ...ohneS } = h;
    for (const k of [ohneS, { ...h, 'X-Dirigent-Schluessel': FALSCH }]) {
      const r = await post(k, '{"bau_peak_gb":2}');
      assert.equal(r.status, 403);
      assert.equal(JSON.parse(r.body).code, 'schluessel');
    }
    assert.equal((await post({ ...h, Origin: 'http://evil.example' }, '{"bau_peak_gb":2}')).status, 403);

    const ok = await post(h, '{"bau_peak_gb":2}');
    assert.equal(ok.status, 200);
    const daten = JSON.parse(ok.body);
    assert.deepEqual(daten.host, { ram_gb: 64, kerne: 16 });
    assert.ok(daten.vorschlag.max_bau > 2);
    assert.ok(Array.isArray(daten.begruendung) && daten.begruendung.length > 0);

    assert.equal((await post(h, '{"bau_peak_gb":-1}')).status, 400);
    assert.equal((await post(h, '{"bau_peak_gb":2,"x":1}')).status, 400);
    assert.equal((await post(h, 'kaputt')).status, 400);

    // Lesender Handler (status_hosts) kennt den Endpunkt nicht
    const ro = httpHandler({ html: () => 'ok', json: () => ({}), erlaubteHosts });
    let roStatus = 0;
    ro({ method: 'POST', url: '/api/kapazitaet/vorschlag', headers: { host: `127.0.0.1:${port}` } }, { writeHead(c) { roStatus = c; return { end() {} }; } });
    assert.equal(roStatus, 404);
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test('Stufe 12: GET /api/modelle: ohne Handler 404 (vor dem Token), ohne Token 403, falscher Host 403, abgelehnter Handler 500 fest, no-store', async () => {
  const token = 'test-csrf-token-123456';
  const host = '127.0.0.1:8741';
  const rufe = async (h: ReturnType<typeof httpHandler>, headers: Record<string, string>) => {
    let status = 0;
    let kopf: Record<string, string> = {};
    let body = '';
    await h({ method: 'GET', url: '/api/modelle', headers }, { writeHead(c, k) { status = c; kopf = k ?? {}; return { end(b) { body = b ?? ''; } }; } });
    return { status, kopf, body };
  };
  const angebot = { claude: { modelle: ['opus'], hinweis: 'feste_aliasse' }, codex: { modelle: [] }, agy: { modelle: ['g-a'] }, lokal: {} };
  const mit = httpHandler({ html: () => 'ok', json: () => ({}), erlaubteHosts: new Set([host]), csrfToken: token, schluessel: () => SCHLUESSEL, modelleLesen: async () => angebot });
  const ohne = httpHandler({ html: () => 'ok', json: () => ({}), erlaubteHosts: new Set([host]), csrfToken: token });
  const kaputt = httpHandler({ html: () => 'ok', json: () => ({}), erlaubteHosts: new Set([host]), csrfToken: token, schluessel: () => SCHLUESSEL, modelleLesen: async () => { throw new Error('codex: roher Text mit geheim'); } });

  assert.equal((await rufe(ohne, { host })).status, 404);
  assert.equal((await rufe(mit, { host })).status, 403);
  assert.equal((await rufe(mit, { host: 'evil.example:8741', 'x-dirigent-token': token })).status, 403);
  for (const k of [{}, { 'x-dirigent-schluessel': FALSCH }] as Record<string, string>[]) {
    const r = await rufe(mit, { host, 'x-dirigent-token': token, ...k });
    assert.equal(r.status, 403);
    assert.equal(JSON.parse(r.body).code, 'schluessel');
  }
  const ok = await rufe(mit, { host, 'x-dirigent-token': token, 'x-dirigent-schluessel': SCHLUESSEL });
  assert.equal(ok.status, 200);
  assert.equal(ok.kopf['Cache-Control'], 'no-store');
  assert.deepEqual(JSON.parse(ok.body), angebot);
  const f = await rufe(kaputt, { host, 'x-dirigent-token': token, 'x-dirigent-schluessel': SCHLUESSEL });
  assert.equal(f.status, 500);
  assert.deepEqual(JSON.parse(f.body), { fehler: 'Angebot nicht lesbar' });
});

test('Schlüssel: erst Loopback/Token/Origin, dann Schlüssel; frisch je Anfrage; ohne Option gesperrt; / und /stand.json frei und ohne Schlüssel', async () => {
  const token = 'test-csrf-token-123456';
  const host = '127.0.0.1:8741';
  let aktuell: string | undefined = SCHLUESSEL;
  const o = { html: () => oberflaecheHtml({ sprache: 'de', csrfToken: token, schreibbar: true }), json: () => ({ schema_version: 1 }), erlaubteHosts: new Set([host]), csrfToken: token, einstellungenLesen: () => ({ ok: 1 }), einstellungenSpeichern: () => ({ ok: 1 }) };
  const mit = httpHandler({ ...o, schluessel: () => aktuell });
  const ohneOption = httpHandler(o);
  const rufe = async (h: ReturnType<typeof httpHandler>, method: string, url: string, headers: Record<string, string>, remote = '127.0.0.1') => {
    let status = 0;
    let body = '';
    await h({ method, url, headers, socket: { remoteAddress: remote } }, { writeHead(c) { status = c; return { end(b) { body = b ?? ''; } }; } });
    return { status, body, json: () => JSON.parse(body) };
  };
  const post = { host, origin: `http://${host}`, 'x-dirigent-token': token, 'content-type': 'application/json' };
  // Reihenfolge: ohne Schlüssel greifen zuerst die bisherigen Prüfungen (ohne code)
  assert.deepEqual((await rufe(mit, 'POST', '/api/einstellungen', post, '10.0.0.5')).json(), { fehler: 'Schreibzugriff nur über Loopback erlaubt' });
  assert.deepEqual((await rufe(mit, 'POST', '/api/einstellungen', { ...post, 'x-dirigent-token': 'falsch' })).json(), { fehler: 'Nicht autorisiert' });
  assert.deepEqual((await rufe(mit, 'POST', '/api/einstellungen', { ...post, origin: 'http://evil.example' })).json(), { fehler: 'Ungültige Origin' });
  assert.deepEqual((await rufe(mit, 'GET', '/api/einstellungen', { host })).json(), { fehler: 'Nicht autorisiert' });
  const s403 = await rufe(mit, 'GET', '/api/einstellungen', { host, 'x-dirigent-token': token });
  assert.equal(s403.status, 403);
  assert.equal(s403.json().code, 'schluessel');
  assert.equal(s403.body.includes(SCHLUESSEL), false);
  assert.equal((await rufe(mit, 'GET', '/api/einstellungen', { host, 'x-dirigent-token': token, 'x-dirigent-schluessel': SCHLUESSEL })).status, 200);
  // Frisch je Anfrage: ein neuer Schlüssel gilt sofort, der alte nicht mehr; keiner da → gesperrt
  aktuell = FALSCH;
  assert.equal((await rufe(mit, 'GET', '/api/einstellungen', { host, 'x-dirigent-token': token, 'x-dirigent-schluessel': SCHLUESSEL })).status, 403);
  assert.equal((await rufe(mit, 'GET', '/api/einstellungen', { host, 'x-dirigent-token': token, 'x-dirigent-schluessel': FALSCH })).status, 200);
  aktuell = undefined;
  assert.equal((await rufe(mit, 'POST', '/api/einstellungen', { ...post, 'x-dirigent-schluessel': '' })).json().code, 'schluessel');
  // Ohne Option: auch mit irgendeinem Schlüssel gesperrt
  assert.equal((await rufe(ohneOption, 'GET', '/api/einstellungen', { host, 'x-dirigent-token': token, 'x-dirigent-schluessel': SCHLUESSEL })).json().code, 'schluessel');
  // Lesen bleibt frei, Seite und Schnappschuss enthalten den Schlüssel nicht
  aktuell = SCHLUESSEL;
  for (const url of ['/', '/stand.json']) {
    const r = await rufe(mit, 'GET', url, { host });
    assert.equal(r.status, 200);
    assert.equal(r.body.includes(SCHLUESSEL), false);
  }
  // status_hosts (lesend, ohne Option und ohne Handler) wie bisher: /api/einstellungen 403 ohne code, Update 404
  const ro = httpHandler({ html: () => 'ok', json: () => ({}), erlaubteHosts: new Set(['192.0.2.1:8741']) });
  assert.deepEqual((await rufe(ro, 'GET', '/api/einstellungen', { host: '192.0.2.1:8741' })).json(), { fehler: 'Nicht autorisiert' });
  assert.equal((await rufe(ro, 'POST', '/api/update/pruefen', { host: '192.0.2.1:8741' })).status, 404);
});

for (const [url, name, fehler] of [['/api/deploy-ziele', 'deployZieleLesen', 'Deploy-Ziele nicht lesbar'], ['/api/bereiche', 'bereicheLesen', 'Bereiche nicht lesbar']] as const) test(`GET ${url}: nur mit CSRF-Token und Schlüssel, ohne Handler 404; Fehler → 500 mit festem Text, nie eine leere Liste`, async () => {
  let aufrufe = 0;
  let kaputt = false;
  const ziele = { workflows: ['deploy.yml'], umgebungen: [{ name: '<b>', actions: false }] };
  const abruf = async (headers: Record<string, string>, lesen?: () => Promise<unknown>) => {
    let status = 0, body = '';
    const h = httpHandler({ html: () => '', json: () => ({}), csrfToken: 't'.repeat(8), schluessel: () => SCHLUESSEL, [name]: lesen });
    await h({ method: 'GET', url, headers }, { writeHead: (c) => { status = c; return { end: (b) => { body = b ?? ''; } }; } });
    return [status, body && JSON.parse(body)];
  };
  const lies = async () => { aufrufe++; if (kaputt) throw new Error('gh: /home/x geheim'); return ziele; };
  const token = { 'x-dirigent-token': 't'.repeat(8) };
  assert.equal((await abruf({}, lies))[0], 403);
  assert.equal((await abruf(token, lies))[0], 403);
  assert.equal((await abruf({ 'x-dirigent-schluessel': SCHLUESSEL }, lies))[0], 403);
  assert.equal(aufrufe, 0);
  const alles = { ...token, 'x-dirigent-schluessel': SCHLUESSEL };
  assert.deepEqual(await abruf(alles, lies), [200, ziele]);
  kaputt = true;
  assert.deepEqual(await abruf(alles, lies), [500, { fehler }]);
  assert.equal((await abruf(alles))[0], 404);
});
