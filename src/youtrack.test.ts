import { test } from 'node:test';
import assert from 'node:assert/strict';
import { youtrack } from './youtrack.ts';
import { TRACKER } from '../test/konfig.ts';

process.env.YOUTRACK_TOKEN = 'geheim-123';

function fake(antworten: { status?: number; body: unknown }[]) {
  const aufrufe: { url: string; init: RequestInit }[] = [];
  const holen = (async (url: string, init: RequestInit) => {
    aufrufe.push({ url, init });
    const a = antworten.shift() ?? { body: [] };
    return new Response(typeof a.body === 'string' ? a.body : JSON.stringify(a.body), { status: a.status ?? 200 });
  }) as unknown as typeof fetch;
  return { holen, aufrufe };
}

const roh = (id: string, created: number, status: string, agent: string | null = 'plan') => ({
  idReadable: id, summary: `T ${id}`, description: null, created,
  customFields: [{ name: 'State', value: { name: status } }, { name: 'Priority', value: null }, { name: 'Agent', value: agent === null ? null : { name: agent } }],
});

test('kandidaten: Abfrage, Felder, älteste zuerst', async () => {
  const f = fake([{ body: [roh('PROJ-2', 200, 'In Progress'), roh('PROJ-1', 100, 'Ready', null), roh('PROJ-3', 300, 'Ready', 'auto')] }]);
  const t = await youtrack(TRACKER, f.holen).kandidaten();
  const url = new URL(f.aufrufe[0].url);
  assert.equal(url.pathname, '/api/issues');
  assert.equal(url.searchParams.get('query'), 'project: PROJ and (Agent: plan or Agent: auto) and State: Ready, {In Progress} sort by: created asc');
  assert.match(f.aufrufe[0].url, /&\$top=50$/);
  assert.equal((f.aufrufe[0].init.headers as Record<string, string>).Authorization, 'Bearer geheim-123');
  assert.deepEqual(t, [
    { id: 'PROJ-1', titel: 'T PROJ-1', beschreibung: '', reporter: '', status: 'Ready', hatTag: false, auto: false, erstellt: 100, vorgaenger: [] },
    { id: 'PROJ-2', titel: 'T PROJ-2', beschreibung: '', reporter: '', status: 'In Progress', hatTag: true, auto: false, erstellt: 200, vorgaenger: [] },
    { id: 'PROJ-3', titel: 'T PROJ-3', beschreibung: '', reporter: '', status: 'Ready', hatTag: true, auto: true, erstellt: 300, vorgaenger: [] },
  ]);
});

test('Feld Agent: plan und auto zählen, leer und fremder Wert nicht; Tags spielen keine Rolle', async () => {
  const f = fake([{ body: [roh('PROJ-1', 1, 'Ready', 'plan'), roh('PROJ-2', 2, 'Ready', 'auto'), roh('PROJ-3', 3, 'Ready', 'quatsch'), roh('PROJ-4', 4, 'Ready', null), { ...roh('PROJ-5', 5, 'Ready', null), tags: [{ name: 'agent-auto' }] }] }]);
  const t = await youtrack(TRACKER, f.holen).kandidaten();
  assert.deepEqual(t.map((x) => [x.id, x.hatTag, x.auto]), [
    ['PROJ-1', true, false], ['PROJ-2', true, true], ['PROJ-3', false, false], ['PROJ-4', false, false], ['PROJ-5', false, false],
  ]);
  assert.doesNotMatch(f.aufrufe[0].url, /tag/);
});

test('wartende: Blocked und In Review mit Feld Agent', async () => {
  const f = fake([{ body: [] }]);
  await youtrack(TRACKER, f.holen).wartende();
  assert.deepEqual(f.aufrufe.map(a => new URL(a.url).searchParams.get('query')), [
    'project: PROJ and (Agent: plan or Agent: auto) and State: Blocked sort by: created asc',
    'project: PROJ and (Agent: plan or Agent: auto) and State: {In Review} sort by: created asc',
  ]);
  assert.match(f.aufrufe[0].url, /&\$top=50$/);
});

test('staende: leere Liste ohne Request, sonst issue id', async () => {
  const f = fake([{ body: [] }]);
  const y = youtrack(TRACKER, f.holen);
  assert.deepEqual(await y.staende([]), []);
  assert.equal(f.aufrufe.length, 0);
  await y.staende(['PROJ-5', 'PROJ-7']);
  assert.equal(new URL(f.aufrufe[0].url).searchParams.get('query'), 'issue id: PROJ-5, PROJ-7');
  assert.ok(f.aufrufe[0].init.signal);
  await assert.rejects(y.staende(['PROJ-1, x']), /ungültige/);
});

test('staende: bei 400 wegen gelöschtem Ticket einzeln abfragen, andere Fehler weiterwerfen', async () => {
  const f = fake([
    { status: 400, body: 'Bad Request batch' },
    { body: [roh('PROJ-5', 10, 'Done')] },
    { status: 404, body: 'Not found' },
  ]);
  const y = youtrack(TRACKER, f.holen);
  const t = await y.staende(['PROJ-5', 'PROJ-999']);
  assert.deepEqual(t.map(x => x.id), ['PROJ-5']);
});

test('staende: bei 500 Fehler im Batch wird dieser direkt weitergeworfen', async () => {
  const f = fake([
    { status: 500, body: 'Internal Server Error' },
  ]);
  const y = youtrack(TRACKER, f.holen);
  await assert.rejects(y.staende(['PROJ-5', 'PROJ-999']), /→ 500:/);
});

test('Fehler nennt Methode, Pfad ohne Query, Status, gekürzte Antwort, nie den Token', async () => {
  const f = fake([{ status: 400, body: 'x'.repeat(500) }]);
  const fehler = await youtrack(TRACKER, f.holen).kandidaten().catch((e: Error) => e);
  assert.ok(fehler instanceof Error);
  assert.equal(fehler.message, `GET /issues → 400: ${'x'.repeat(200)}`);
  assert.ok(!fehler.message.includes('geheim'));
});

test('setzeStatus und kommentiere senden den gemessenen Body; lange Texte gekürzt', async () => {
  const f = fake([{ body: {} }, { body: {} }]);
  const y = youtrack(TRACKER, f.holen);
  await y.setzeStatus('PROJ-3', 'In Review');
  assert.equal(f.aufrufe[0].init.method, 'POST');
  assert.deepEqual(JSON.parse(f.aufrufe[0].init.body as string), { customFields: [{ name: 'State', $type: 'StateIssueCustomField', value: { name: 'In Review' } }] });
  await y.kommentiere('PROJ-3', 'a'.repeat(40_000));
  assert.match(f.aufrufe[1].url, /\/issues\/PROJ-3\/comments\?fields=id$/);
  const text = JSON.parse(f.aufrufe[1].init.body as string).text as string;
  assert.ok(text.length <= 30_000);
  assert.match(text, /\[gekürzt, Original 40000 Zeichen\]$/);
});

test('kommentare: älteste zuerst', async () => {
  const f = fake([{ body: [{ text: 'b', created: 2, author: { login: 'dirigent' } }, { text: 'a', created: 1, author: { login: 'freigeber' } }] }]);
  assert.deepEqual(await youtrack(TRACKER, f.holen).kommentare('PROJ-3'), [{ text: 'a', erstellt: 1, autor: 'freigeber' }, { text: 'b', erstellt: 2, autor: 'dirigent' }]);
  assert.match(f.aufrufe[0].url, /fields=text,created,author\(login\)/);
});

test('reporter: Login des Erstellers, Feld wird abgefragt', async () => {
  const f = fake([{ body: [{ ...roh('PROJ-1', 1, 'Ready'), reporter: { login: 'freigeber' } }] }]);
  const [t] = await youtrack(TRACKER, f.holen).kandidaten();
  assert.equal(t.reporter, 'freigeber');
  assert.match(decodeURIComponent(f.aufrufe[0].url), /reporter\(login\)/);
});

test('vorgaenger: nur Verknüpfung Depend in Richtung INWARD, mit Status; Felder fragen links ab', async () => {
  const st = (s: string) => [{ name: 'State', value: { name: s } }];
  const f = fake([{ body: [{ ...roh('PROJ-4', 1, 'Ready'), links: [
    { direction: 'INWARD', linkType: { name: 'Depend' }, issues: [{ idReadable: 'PROJ-1', customFields: st('In Progress') }, { idReadable: 'PROJ-2', customFields: st('Done') }] },
    { direction: 'OUTWARD', linkType: { name: 'Depend' }, issues: [{ idReadable: 'PROJ-9', customFields: st('Backlog') }] },
    { direction: 'BOTH', linkType: { name: 'Relates' }, issues: [{ idReadable: 'PROJ-8', customFields: st('Ready') }] },
    { direction: 'INWARD', linkType: { name: 'Subtask' }, issues: [{ idReadable: 'PROJ-7' }] },
    { direction: 'INWARD', linkType: { name: 'Depend' }, issues: [{ idReadable: 'PROJ-3' }] },
  ] }] }]);
  const [t] = await youtrack(TRACKER, f.holen).kandidaten();
  assert.deepEqual(t.vorgaenger, [{ id: 'PROJ-1', status: 'In Progress' }, { id: 'PROJ-2', status: 'Done' }, { id: 'PROJ-3', status: '' }]);
  assert.match(decodeURIComponent(f.aufrufe[0].url), /links\(direction,linkType\(name\),issues\(idReadable,customFields\(name,value\(name\)\)\)\)/);
});

test('alle Seiten auch bei kürzerer Servergrenze, getrennte Wartelisten und letzte Freigabe', async () => {
  const holen: typeof fetch = async input => {
    const p = new URL(String(input)).searchParams;
    const q = p.get('query') ?? '';
    const n = Number(p.get('$skip'));
    const review = q.includes('{In Review}');
    const liste = Array.from({ length: review ? 1 : 121 }, (_, i) =>
      q ? roh(review ? 'PROJ-999' : `PROJ-${i}`, i, review ? 'In Review' : 'Blocked')
        : { created: i, text: i === 120 ? 'FREIGABE: ci' : 'alt', author: { login: 'freigeber' } });
    return Response.json(liste.slice(n, n + 40));
  };
  const yt = youtrack(TRACKER, holen);
  assert.equal((await yt.kandidaten()).length, 121);
  const w = await yt.wartende();
  assert.equal(w.length, 122);
  assert.equal(w.find(t => t.id === 'PROJ-999')?.status, 'In Review');
  assert.equal((await yt.kommentare('PROJ-1')).at(-1)?.text, 'FREIGABE: ci');
});

test('Fehler auf Folgeseite verwirft auch die erste Seite', async () => {
  const f = fake([{ body: [{ created: 1 }] }, { status: 500, body: 'Fehler' }]);
  await assert.rejects(youtrack(TRACKER, f.holen).kommentare('PROJ-1'), /500/);
});

test('wiederholte Seite bei ignoriertem $skip bricht ab', async () => {
  const seite = { body: [{ id: '1-1', text: 'a', created: 1 }] };
  const f = fake([seite, seite]);
  await assert.rejects(youtrack(TRACKER, f.holen).kommentare('PROJ-1'), /wiederholter Eintrag/);
});

test('Phase-Feld (Stufe 4 E): an einem Ticket gelesen, nur mit allen Phasenwerten da; Fehler/leer = nicht da; setzePhase sendet Enum-Wert', async () => {
  const PH = ['neu', 'plan', 'freigabe', 'auto', 'bau', 'review', 'merge', 'fertig', 'blocked', 'abgebrochen'];
  const mit = (name: string, werte: string[]) => ({ body: [{ id: '1-1', customFields: [{ name: 'State' }, { name, projectCustomField: { bundle: { values: werte.map((n) => ({ name: n })) } } }] }] });
  const f = fake([mit('Phase', PH), mit('Agent', ['plan', 'auto']), mit('Phase', PH.slice(1)), { body: [] }, { status: 400, body: 'x' }, { body: {} }]);
  const yt = youtrack(TRACKER, f.holen);
  assert.equal(await yt.phaseFeldDa(), true);
  assert.equal(new URL(f.aufrufe[0].url).searchParams.get('query'), 'project: PROJ');
  assert.match(new URL(f.aufrufe[0].url).searchParams.get('fields')!, /customFields\(name,projectCustomField\(bundle\(values\(name\)\)\)\)/);
  assert.equal(await yt.phaseFeldDa(), false); // Feld fehlt (Suche mit unbekanntem Feld lieferte live 200)
  assert.equal(await yt.phaseFeldDa(), false); // Wert fehlt
  assert.equal(await yt.phaseFeldDa(), false); // Projekt ohne Ticket
  assert.equal(await yt.phaseFeldDa(), false); // Fehler
  await yt.setzePhase('PROJ-7', 'review');
  assert.equal(new URL(f.aufrufe[5].url).pathname, '/api/issues/PROJ-7');
  assert.equal(f.aufrufe[5].init.method, 'POST');
  assert.deepEqual(JSON.parse(String(f.aufrufe[5].init.body)), { customFields: [{ name: 'Phase', $type: 'SingleEnumIssueCustomField', value: { name: 'review' } }] });
  const aus = fake([]);
  assert.equal(await youtrack({ ...TRACKER, phase_feld: '' }, aus.holen).phaseFeldDa(), false);
  assert.equal(aus.aufrufe.length, 0);
});

// Folgeticket für die Inbetriebnahme. original: Antwort auf das Lesen des Original-Tickets.
const pflicht = (name: string, $type: string, value: unknown, canBeEmpty = false) => ({ name, $type, value, projectCustomField: { canBeEmpty } });
const original = (extra: object = {}) => ({ body: {
  project: { id: '0-7' }, visibility: { $type: 'UnlimitedVisibility' },
  customFields: [
    pflicht('State', 'StateIssueCustomField', { name: 'In Review' }), pflicht('Agent', 'SingleEnumIssueCustomField', { name: 'auto' }, true),
    pflicht('Priority', 'SingleEnumIssueCustomField', { name: 'Major', $type: 'EnumBundleElement' }), pflicht('Area', 'MultiOwnedIssueCustomField', [{ name: 'Web', id: '1' }]),
    pflicht('Assignee', 'SingleUserIssueCustomField', { login: 'chefin', name: 'Chefin' }), pflicht('Punkte', 'SimpleIssueCustomField', 3), pflicht('Phase', 'SingleEnumIssueCustomField', { name: 'merge' }, true),
  ], ...extra } });

test('legeFolgeAn: Backlog, Agent leer, nur Pflichtfelder des Originals mit Typ und Wert; tracker.offen ändert den Status', async () => {
  for (const offen of [undefined, 'Open']) {
    const f = fake([original(), { body: { idReadable: 'PROJ-12' } }]);
    assert.equal(await youtrack({ ...TRACKER, ...(offen ? { offen } : {}) }, f.holen).legeFolgeAn('PROJ-3', 'Titel', 'Text'), 'PROJ-12');
    assert.match(f.aufrufe[0].url, /\/api\/issues\/PROJ-3\?fields=project\(id\),visibility\(/);
    assert.match(f.aufrufe[1].url, /\/api\/issues\?fields=idReadable$/);
    assert.equal(f.aufrufe[1].init.method, 'POST');
    assert.deepEqual(JSON.parse(String(f.aufrufe[1].init.body)), {
      project: { id: '0-7' }, summary: 'Titel', description: 'Text',
      customFields: [
        { name: 'State', $type: 'StateIssueCustomField', value: { name: offen ?? 'Backlog' } },
        { name: 'Agent', $type: 'SingleEnumIssueCustomField', value: null },
        { name: 'Priority', $type: 'SingleEnumIssueCustomField', value: { name: 'Major' } },
        { name: 'Area', $type: 'MultiOwnedIssueCustomField', value: [{ name: 'Web' }] },
        { name: 'Assignee', $type: 'SingleUserIssueCustomField', value: { login: 'chefin' } },
        { name: 'Punkte', $type: 'SimpleIssueCustomField', value: 3 },
      ],
    });
  }
});

test('legeFolgeAn: eingeschränkte Sichtbarkeit wandert im selben Aufruf mit; nicht lesbar → nichts angelegt', async () => {
  const f = fake([original({ visibility: { $type: 'LimitedVisibility', permittedGroups: [{ id: '3-1', $type: 'UserGroup' }], permittedUsers: [{ id: '1-2' }] } }), { body: { idReadable: 'PROJ-12' } }]);
  await youtrack(TRACKER, f.holen).legeFolgeAn('PROJ-3', 'T', 'x');
  assert.deepEqual(JSON.parse(String(f.aufrufe[1].init.body)).visibility, { $type: 'LimitedVisibility', permittedGroups: [{ id: '3-1' }], permittedUsers: [{ id: '1-2' }] });
  for (const v of [undefined, null, { $type: 'LimitedVisibility' }, { $type: 'LimitedVisibility', permittedGroups: [], permittedUsers: [] }]) {
    const g = fake([original({ visibility: v })]);
    await assert.rejects(youtrack(TRACKER, g.holen).legeFolgeAn('PROJ-3', 'T', 'x'), (err: any) => err.nichtAngelegt === true && /Sichtbarkeit von PROJ-3 nicht lesbar/.test(err.message));
    assert.equal(g.aufrufe.length, 1);
  }
});

test('legeFolgeAn: Pflichtfeld leer oder unbekannter Typ → Fehler mit Feldname; 4xx sicher nicht angelegt, 5xx, Netz und kaputte Antwort unklar', async () => {
  for (const [feld, muster] of [
    [pflicht('Kunde', 'SingleEnumIssueCustomField', null), /„Kunde“ von PROJ-3 ist leer/], [pflicht('Tags', 'MultiEnumIssueCustomField', []), /„Tags“ von PROJ-3 ist leer/],
    [pflicht('Aufwand', 'PeriodIssueCustomField', { minutes: 5 }), /„Aufwand“ von PROJ-3 hat den nicht unterstützten Typ PeriodIssueCustomField/],
  ] as const) {
    const f = fake([original({ customFields: [feld] })]);
    await assert.rejects(youtrack(TRACKER, f.holen).legeFolgeAn('PROJ-3', 'T', 'x'), (err: any) => err.nichtAngelegt === true && muster.test(err.message));
    assert.equal(f.aufrufe.length, 1);
  }
  for (const [antwort, sicher] of [[{ status: 400, body: 'Priority is required' }, true], [{ status: 403, body: '' }, true], [{ status: 502, body: '' }, false], [{ body: 'kein JSON' }, false], [{ body: {} }, false]] as const) {
    await assert.rejects(youtrack(TRACKER, fake([original(), antwort]).holen).legeFolgeAn('PROJ-3', 'T', 'x'), (err: any) => err.nichtAngelegt === sicher, JSON.stringify(antwort));
  }
  await assert.rejects(youtrack(TRACKER, fake([{ status: 500, body: '' }]).holen).legeFolgeAn('PROJ-3', 'T', 'x'), (err: any) => err.nichtAngelegt === true);
  let n = 0;
  const holen = (async () => { if (n++) throw new TypeError('fetch failed'); return Response.json(original().body); }) as unknown as typeof fetch;
  await assert.rejects(youtrack(TRACKER, holen).legeFolgeAn('PROJ-3', 'T', 'x'), (err: any) => err.nichtAngelegt === false);
});

test('sucheFolge: nur eigenes Konto, Kennung exakt als letzte Zeile; verknuepfe: „Relates“, Wiederholung ohne Schreibzugriff', async () => {
  const t = (id: string, description: string | null, login = 'dirigent') => ({ idReadable: id, description, reporter: { login } });
  const liste = [t('PROJ-20', 'x\nkenn: 1', 'fremd'), t('PROJ-21', 'kenn: 1\nnoch was'), t('PROJ-22', '> kenn: 1'), t('PROJ-23', null), t('PROJ-24', 'x\r\n\r\nkenn: 1\n')];
  const f = fake([{ body: { login: 'dirigent' } }, { body: liste }, { body: [] }, { body: { login: 'dirigent' } }, { body: [] }, { body: {} }]);
  const y = youtrack(TRACKER, f.holen);
  assert.equal(await y.sucheFolge('kenn: 1'), 'PROJ-24');
  assert.equal(new URL(f.aufrufe[1].url).searchParams.get('query'), 'project: PROJ and reporter: me sort by: created desc');
  assert.equal(await y.sucheFolge('kenn: 1'), undefined);
  await assert.rejects(y.sucheFolge('kenn: 1'), /eigenes Konto nicht lesbar/);

  const g = fake([{ body: { links: [{ linkType: { name: 'Depend' }, issues: [{ idReadable: 'PROJ-3' }] }, { linkType: { name: 'Relates' }, issues: [] }] } }, { body: {} }, { body: { links: [{ linkType: { name: 'Relates' }, issues: [{ idReadable: 'PROJ-3' }] }] } }]);
  const z = youtrack(TRACKER, g.holen);
  await z.verknuepfe('PROJ-3', 'PROJ-12');
  assert.match(g.aufrufe[1].url, /\/api\/commands\?fields=id$/);
  assert.deepEqual(JSON.parse(String(g.aufrufe[1].init.body)), { query: 'relates to PROJ-3', issues: [{ idReadable: 'PROJ-12' }] });
  await z.verknuepfe('PROJ-3', 'PROJ-12');
  assert.equal(g.aufrufe.length, 3);
});
