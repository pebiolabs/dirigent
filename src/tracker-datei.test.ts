import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { DateiTrackerKonfig } from './config.ts';
import { TEXTE, V } from './texte.ts';
import { aendereStatusUnterSperre, bearbeiteTickets, dateiTracker, gibPlanFrei, haengeAn, ticketIds } from './tracker-datei.ts';

const STATUS = { bereit: 'Ready', laeuft: 'In Progress', review: 'In Review', blockiert: 'Blocked', fertig: 'Done', abgebrochen: 'Canceled' };
function anlage(tickets: unknown = [
  { id: 'DEMO-1', titel: 'Eins', beschreibung: 'B1', reporter: 'mensch', agent: 'plan' },
  { id: 'DEMO-2', titel: 'Zwei', agent: 'auto' },
]) {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-td-'));
  const k: DateiTrackerKonfig = { typ: 'datei', datei: join(dir, 'tickets.json'), bot_logins: ['dirigent'], projekt: 'DEMO', ...STATUS };
  writeFileSync(k.datei, JSON.stringify(tickets));
  return { dir, k, tr: dateiTracker(k), jsonl: (id: string) => join(dir, 'tickets', `${id}.jsonl`) };
}

test('Datei-Tracker: Status, Listen, Reihenfolge und Kommentare mit autor, id, erstellt', async () => {
  const { dir, k, tr } = anlage();
  try {
    assert.deepEqual((await tr.kandidaten()).map((t) => [t.id, t.status, t.auto, t.hatTag]), [['DEMO-1', 'Ready', false, true], ['DEMO-2', 'Ready', true, true]]);
    const [t1] = await tr.staende(['DEMO-1']);
    assert.deepEqual([t1.titel, t1.beschreibung, t1.reporter, t1.vorgaenger], ['Eins', 'B1', 'mensch', []]);
    await tr.setzeStatus('DEMO-2', 'Blocked');
    await tr.setzeStatus('DEMO-1', 'In Review');
    assert.deepEqual((await tr.kandidaten()).map((t) => t.id), []);
    assert.deepEqual((await tr.wartende()).map((t) => [t.id, t.status]), [['DEMO-1', 'In Review'], ['DEMO-2', 'Blocked']]);
    assert.deepEqual(await tr.staende(['DEMO-2', 'DEMO-7']).then((l) => l.map((t) => t.id)), ['DEMO-2']);
    await tr.kommentiere('DEMO-1', `${V} eins`);
    haengeAn(k, 'DEMO-1', { autor: 'mensch', text: 'zwei' });
    const ks = await tr.kommentare('DEMO-1');
    assert.deepEqual(ks.map((c) => [c.autor, c.text]), [['dirigent', `${V} eins`], ['mensch', 'zwei']]);
    assert.ok(ks.every((c) => /^[0-9a-f]{16}$/.test(c.id!) && c.erstellt > 0) && ks[1].erstellt >= ks[0].erstellt && ks[0].id !== ks[1].id);
    assert.equal(tr.link('DEMO-1'), '#DEMO-1');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Datei-Tracker: ungültige IDs, Schema, doppelte Tickets, Statuswerte und Symlinks werden abgewiesen', async () => {
  const { dir, k, tr, jsonl } = anlage();
  try {
    for (const id of ['../x', 'DEMO-1/../DEMO-2', 'ANDERS-1', 'DEMO-']) {
      await assert.rejects(tr.staende([id]), /ungültige Ticket-ID/);
      await assert.rejects(tr.kommentare(id), /ungültige Ticket-ID/);
    }
    await assert.rejects(tr.kommentiere('DEMO-9', 'x'), /steht nicht in/);
    await assert.rejects(tr.setzeStatus('DEMO-1', 'Irgendwas'), /ungültiges Ereignis/);
    mkdirSync(join(dir, 'tickets'), { recursive: true });
    writeFileSync(jsonl('DEMO-1'), `${JSON.stringify({ id: 'a'.repeat(16), zeit: 1, status: 'Erfunden' })}\n`);
    await assert.rejects(tr.staende(['DEMO-1']), /Zeile 1 ungültig/);
    writeFileSync(jsonl('DEMO-1'), `${JSON.stringify({ id: 'a'.repeat(16), zeit: 1, status: 'Ready' })}\n${JSON.stringify({ id: 'a'.repeat(16), zeit: 2, status: 'Ready' })}\n`);
    await assert.rejects(tr.staende(['DEMO-1']), /Zeile 2 ungültig/);
    rmSync(jsonl('DEMO-1'));
    for (const kaputt of [{ id: 'DEMO-1', titel: 'x', agent: 'nie' }, { id: '../a', titel: 'x', agent: 'plan' }, { id: 'DEMO-1', titel: '', agent: 'plan' }]) {
      writeFileSync(k.datei, JSON.stringify([kaputt]));
      await assert.rejects(tr.kandidaten(), /ungültig|ungültige Ticket-ID/);
    }
    writeFileSync(k.datei, JSON.stringify([{ id: 'DEMO-1', titel: 'a', agent: 'plan' }, { id: 'DEMO-1', titel: 'b', agent: 'auto' }]));
    await assert.rejects(tr.kandidaten(), /doppelt/);
    writeFileSync(join(dir, 'echt.json'), JSON.stringify([{ id: 'DEMO-1', titel: 'a', agent: 'plan' }]));
    rmSync(k.datei);
    symlinkSync(join(dir, 'echt.json'), k.datei);
    await assert.rejects(tr.kandidaten(), /Symlink/);
    rmSync(k.datei);
    writeFileSync(k.datei, JSON.stringify([{ id: 'DEMO-1', titel: 'a', agent: 'plan' }]));
    writeFileSync(join(dir, 'fremd.jsonl'), '');
    symlinkSync(join(dir, 'fremd.jsonl'), jsonl('DEMO-1'));
    await assert.rejects(tr.kommentiere('DEMO-1', 'x'), /Symlink/);
    await assert.rejects(tr.kommentare('DEMO-1'), /Symlink/);
    assert.equal(readFileSync(join(dir, 'fremd.jsonl'), 'utf8'), '');
    // Ereignis-Ordner als Symlink auf einen fremden Ordner: weder lesen noch schreiben.
    rmSync(join(dir, 'tickets'), { recursive: true });
    mkdirSync(join(dir, 'fremd'));
    symlinkSync(join(dir, 'fremd'), join(dir, 'tickets'));
    await assert.rejects(tr.kommentiere('DEMO-1', 'x'), /kein echtes Verzeichnis/);
    await assert.rejects(tr.kommentare('DEMO-1'), /kein echtes Verzeichnis/);
    assert.deepEqual(readdirSync(join(dir, 'fremd')), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Datei-Tracker: abgebrochene letzte Zeile zählt nicht und verschluckt das nächste Ereignis nicht', async () => {
  const { dir, tr, jsonl } = anlage();
  try {
    await tr.kommentiere('DEMO-1', 'vorher');
    appendFileSync(jsonl('DEMO-1'), '{"id":"0123456789abcdef","zeit":5,"autor":"mensch","te');
    assert.deepEqual((await tr.kommentare('DEMO-1')).map((c) => c.text), ['vorher']);
    await tr.kommentiere('DEMO-1', 'nachher');
    await tr.setzeStatus('DEMO-1', 'Blocked');
    assert.deepEqual((await tr.kommentare('DEMO-1')).map((c) => c.text), ['vorher', 'nachher']);
    assert.equal((await tr.staende(['DEMO-1']))[0].status, 'Blocked');
    // Abgeschnitten, nicht abgeschlossen: in der Datei steht kein Rest der abgebrochenen Zeile.
    assert.equal(readFileSync(jsonl('DEMO-1'), 'utf8').includes('"te\n'), false);
    assert.equal(readFileSync(jsonl('DEMO-1'), 'utf8').trim().split('\n').length, 3);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Datei-Tracker: kaputte Zeile mitten in der Datei ist ein Fehler mit Datei und Zeile', async () => {
  const { dir, tr, jsonl } = anlage();
  try {
    await tr.kommentiere('DEMO-1', 'eins');
    appendFileSync(jsonl('DEMO-1'), '{"id":"0123456789abcdef","zeit":5,"au\n');
    await tr.kommentiere('DEMO-1', 'drei');
    await assert.rejects(tr.kommentare('DEMO-1'), new RegExp(`${jsonl('DEMO-1')}: Zeile 2 ist kein JSON`));
    await assert.rejects(tr.staende(['DEMO-1']), /Zeile 2 ist kein JSON/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Datei-Tracker: mehrere Prozesse hängen gleichzeitig an, nichts geht verloren', async () => {
  const { dir, k, tr } = anlage();
  try {
    const modul = fileURLToPath(new URL('./tracker-datei.ts', import.meta.url));
    const n = 200;
    const code = `import { haengeAn } from ${JSON.stringify(modul)}; const k = JSON.parse(process.argv[1]);
      for (let i = 0; i < ${n}; i++) haengeAn(k, 'DEMO-1', { autor: 'p' + process.argv[2], text: String(i) });`;
    const schreiber = (nr: number) => new Promise<number | null>((ok) => {
      spawn(process.execPath, ['--input-type=module', '-e', code, JSON.stringify(k), String(nr)], { stdio: 'inherit' }).on('exit', ok);
    });
    assert.deepEqual(await Promise.all([1, 2, 3, 4].map(schreiber)), [0, 0, 0, 0]);
    const ks = await tr.kommentare('DEMO-1');
    assert.equal(ks.length, 4 * n);
    assert.equal(new Set(ks.map((c) => c.id)).size, 4 * n);
    for (const p of ['p1', 'p2', 'p3', 'p4']) {
      assert.deepEqual(ks.filter((c) => c.autor === p).map((c) => c.text), Array.from({ length: n }, (_, i) => String(i)));
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Plan-Freigabe über die Datei: nur an einer offenen Plan-Frage, erst Kommentar, dann Status', async () => {
  const { dir, k, tr, jsonl } = anlage();
  const e = { tracker: k, freigabe_logins: ['mensch'] };
  const zeilen = () => readFileSync(jsonl('DEMO-1'), 'utf8').trim().split('\n').map((z) => JSON.parse(z));
  try {
    assert.throws(() => gibPlanFrei(e, 'DEMO-1'), /wartet nicht auf eine Plan-Freigabe/);
    await tr.kommentiere('DEMO-1', `${V} ${TEXTE.de.angehalten}: etwas anderes`);
    await tr.setzeStatus('DEMO-1', 'Blocked');
    assert.throws(() => gibPlanFrei(e, 'DEMO-1'), /wartet nicht auf eine Plan-Freigabe/);
    await tr.kommentiere('DEMO-1', `${V} ${TEXTE.de.frage}: ${TEXTE.de.planZurFreigabe}: Plan A`);
    assert.throws(() => gibPlanFrei({ ...e, freigabe_logins: ['dirigent'] }, 'DEMO-1'), /zugleich Bot-Login/);
    assert.throws(() => gibPlanFrei(e, 'DEMO-9'), /steht nicht in/);
    assert.equal(gibPlanFrei(e, 'DEMO-1'), 'freigegeben');
    assert.deepEqual(zeilen().slice(-2).map((z) => z.text ?? z.status), ['ok', 'Ready']);
    assert.equal(zeilen().at(-2).autor, 'mensch');
    assert.equal((await tr.staende(['DEMO-1']))[0].status, 'Ready');
    // Wiederholung: nichts Neues; weiter im Ablauf (In Progress) ist keine Freigabe mehr offen.
    const n = zeilen().length;
    assert.equal(gibPlanFrei(e, 'DEMO-1'), 'schon freigegeben');
    assert.equal(zeilen().length, n);
    await tr.setzeStatus('DEMO-1', 'In Progress');
    assert.throws(() => gibPlanFrei(e, 'DEMO-1'), /keine Plan-Freigabe offen/);
    assert.throws(() => gibPlanFrei({ tracker: { typ: 'youtrack' } as never, freigabe_logins: ['mensch'] }, 'DEMO-1'), /nur bei tracker.typ/);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Plan-Freigabe: „ok“ steht schon, Status fehlt → Wiederholung schreibt nur den Status', async () => {
  const { dir, k, tr, jsonl } = anlage();
  try {
    await tr.kommentiere('DEMO-1', `${V} ${TEXTE.de.frage}: ${TEXTE.de.planZurFreigabe}: Plan A`);
    await tr.setzeStatus('DEMO-1', 'Blocked');
    haengeAn(k, 'DEMO-1', { autor: 'mensch', text: 'ok' }); // abgebrochener Vorlauf: Kommentar da, Status nicht
    assert.equal(gibPlanFrei({ tracker: k, freigabe_logins: ['mensch'] }, 'DEMO-1'), 'status nachgeholt');
    const zeilen = readFileSync(jsonl('DEMO-1'), 'utf8').trim().split('\n').map((z) => JSON.parse(z));
    assert.equal(zeilen.filter((z) => z.text === 'ok').length, 1);
    assert.deepEqual(zeilen.slice(-2).map((z) => z.text ?? z.status), ['ok', 'Ready']);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Plan-Freigabe: zwei Prozesse geben gleichzeitig frei → genau ein „ok“, Status bereit', async () => {
  const modul = fileURLToPath(new URL('./tracker-datei.ts', import.meta.url));
  for (let runde = 0; runde < 5; runde++) {
    const { dir, k, tr, jsonl } = anlage();
    try {
      await tr.kommentiere('DEMO-1', `${V} ${TEXTE.de.frage}: ${TEXTE.de.planZurFreigabe}: Plan A`);
      await tr.setzeStatus('DEMO-1', 'Blocked');
      const code = `import { gibPlanFrei } from ${JSON.stringify(modul)}; console.log(gibPlanFrei({ tracker: JSON.parse(process.argv[1]), freigabe_logins: ['mensch'] }, 'DEMO-1'));`;
      const lauf = () => new Promise<string>((ok) => {
        const p = spawn(process.execPath, ['--input-type=module', '-e', code, JSON.stringify(k)], { stdio: ['ignore', 'pipe', 'inherit'] });
        let aus = '';
        p.stdout.on('data', (d) => { aus += d; });
        p.on('exit', (c) => ok(`${c} ${aus.trim()}`));
      });
      assert.deepEqual((await Promise.all([lauf(), lauf()])).sort(), ['0 freigegeben', '0 schon freigegeben']);
      const zeilen = readFileSync(jsonl('DEMO-1'), 'utf8').trim().split('\n').map((z) => JSON.parse(z));
      assert.equal(zeilen.filter((z) => z.text === 'ok').length, 1);
      assert.equal((await tr.staende(['DEMO-1']))[0].status, 'Ready');
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});

test('Sperre: eine verwaiste Sperre (älter als 30 s) blockiert nicht, eine frische schon (mit Zeitlimit)', async () => {
  const { dir, k, tr } = anlage();
  try {
    await tr.kommentiere('DEMO-1', 'eins');
    const sperre = join(dir, 'tickets', 'DEMO-1.sperre');
    mkdirSync(sperre);
    assert.throws(() => gibPlanFrei({ tracker: k, freigabe_logins: ['mensch'] }, 'DEMO-1', 50), /gesperrt/);
    const alt = new Date(Date.now() - 60_000);
    utimesSync(sperre, alt, alt);
    await tr.kommentiere('DEMO-1', 'zwei');
    assert.deepEqual((await tr.kommentare('DEMO-1')).map((c) => c.text), ['eins', 'zwei']);
    assert.equal(existsSync(sperre), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Datei-Tracker: Vorgänger mit lokalem Status, unbekannter Vorgänger → Status leer, ungültige vorgaenger-Felder abgewiesen', async () => {
  const { dir, k, tr } = anlage([
    { id: 'DEMO-1', titel: 'Eins', agent: 'plan' },
    { id: 'DEMO-2', titel: 'Zwei', agent: 'auto', vorgaenger: ['DEMO-1', 'DEMO-9'] },
  ]);
  try {
    await tr.setzeStatus('DEMO-1', 'In Review');
    const [t1, t2] = await tr.staende(['DEMO-1', 'DEMO-2']);
    assert.deepEqual(t1.vorgaenger, []);
    assert.deepEqual(t2.vorgaenger, [{ id: 'DEMO-1', status: 'In Review' }, { id: 'DEMO-9', status: '' }]);
    for (const vorgaenger of ['DEMO-1', ['../x'], ['ANDERS-1'], ['DEMO-1', 'DEMO-1'], ['DEMO-2'], [1]]) {
      writeFileSync(k.datei, JSON.stringify([{ id: 'DEMO-2', titel: 'Zwei', agent: 'auto', vorgaenger }]));
      await assert.rejects(tr.kandidaten(), /ungültig/);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('bearbeiteTickets: anlegen aus leer, ändern, Wurf und ungültige Liste lassen die Datei unverändert, Sperre wird frei', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-td-'));
  const k: DateiTrackerKonfig = { typ: 'datei', datei: join(dir, 'gh', 'tickets.json'), bot_logins: ['dirigent'], projekt: 'DEMO', ...STATUS };
  const tr = dateiTracker(k);
  try {
    await assert.rejects(tr.kandidaten(), /ENOENT/); // ohne Datei bleibt das Lesen ein Fehler (Demo)
    assert.equal(bearbeiteTickets(k, (l) => ({ liste: [...l, { id: 'DEMO-1', titel: 'Eins', agent: 'plan' }], ergebnis: l.length })), 0);
    assert.equal(bearbeiteTickets(k, (l) => ({ liste: [...l, { id: 'DEMO-2', titel: 'Zwei', agent: 'auto', vorgaenger: ['DEMO-1'] }], ergebnis: l.length })), 1);
    assert.deepEqual((await tr.kandidaten()).map((t) => [t.id, t.vorgaenger]), [['DEMO-1', []], ['DEMO-2', [{ id: 'DEMO-1', status: 'Ready' }]]]);
    bearbeiteTickets(k, (l) => ({ liste: l.map((t) => (t.id === 'DEMO-1' ? { ...t, agent: 'auto' as const } : t)), ergebnis: null }));
    assert.equal((await tr.staende(['DEMO-1']))[0].auto, true);
    const vorher = readFileSync(k.datei, 'utf8');
    assert.throws(() => bearbeiteTickets(k, () => { throw new Error('absichtlich'); }), /absichtlich/);
    assert.throws(() => bearbeiteTickets(k, (l) => ({ liste: [...l, { id: 'DEMO-1', titel: 'doppelt', agent: 'plan' }], ergebnis: 0 })), /doppelt/);
    assert.throws(() => bearbeiteTickets(k, (l) => ({ liste: [...l, { id: 'DEMO-3', titel: 'x', agent: 'plan', vorgaenger: ['DEMO-3'] }], ergebnis: 0 })), /vorgaenger ungültig/);
    assert.equal(readFileSync(k.datei, 'utf8'), vorher);
    assert.equal(existsSync(join(dir, 'gh', 'tickets', 'tickets.sperre')), false);
    assert.deepEqual(readdirSync(join(dir, 'gh')).sort(), ['tickets', 'tickets.json']); // keine temporären Reste
    mkdirSync(join(dir, 'gh', 'tickets', 'tickets.sperre'));
    assert.throws(() => bearbeiteTickets(k, (l) => ({ liste: l, ergebnis: 0 }), 50), /gesperrt/);
    rmSync(join(dir, 'gh', 'tickets', 'tickets.sperre'), { recursive: true });
    // Kaputte Bestandsdatei: f wird nicht gerufen, Datei bleibt, Sperre wird frei.
    writeFileSync(k.datei, '[{"id": "DEMO-1"');
    let gerufen = false;
    assert.throws(() => bearbeiteTickets(k, (l) => { gerufen = true; return { liste: l, ergebnis: 0 }; }), SyntaxError);
    assert.equal(gerufen, false);
    assert.equal(readFileSync(k.datei, 'utf8'), '[{"id": "DEMO-1"');
    assert.equal(existsSync(join(dir, 'gh', 'tickets', 'tickets.sperre')), false);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('Datei-Tracker: Vorgänger fertig und abgebrochen kommen mit ihrem Status beim Kern an', async () => {
  const { dir, tr } = anlage([
    { id: 'DEMO-1', titel: 'Eins', agent: 'plan' },
    { id: 'DEMO-2', titel: 'Zwei', agent: 'plan' },
    { id: 'DEMO-3', titel: 'Drei', agent: 'auto', vorgaenger: ['DEMO-1', 'DEMO-2'] },
  ]);
  try {
    await tr.setzeStatus('DEMO-1', 'Done');
    await tr.setzeStatus('DEMO-2', 'Canceled');
    assert.deepEqual((await tr.staende(['DEMO-3']))[0].vorgaenger, [{ id: 'DEMO-1', status: 'Done' }, { id: 'DEMO-2', status: 'Canceled' }]);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('aendereStatusUnterSperre: f sieht den aktuellen Status, wirft → nichts geschrieben; ticketIds ohne tickets.json leer', async () => {
  const { dir, k, tr, jsonl } = anlage();
  try {
    const gesehen: string[] = [];
    aendereStatusUnterSperre(k, 'DEMO-1', (s) => (gesehen.push(s), 'Blocked'));
    assert.deepEqual(gesehen, ['Ready']);
    assert.equal((await tr.staende(['DEMO-1']))[0].status, 'Blocked');
    const vorher = readFileSync(jsonl('DEMO-1'), 'utf8');
    assert.throws(() => aendereStatusUnterSperre(k, 'DEMO-1', () => { throw new Error('abweichend'); }), /abweichend/);
    assert.throws(() => aendereStatusUnterSperre(k, 'DEMO-1', () => 'Unsinn'), /ungültiges Ereignis/);
    assert.equal(readFileSync(jsonl('DEMO-1'), 'utf8'), vorher);
    assert.deepEqual(ticketIds(k), ['DEMO-1', 'DEMO-2']);
    assert.deepEqual(ticketIds({ ...k, datei: join(dir, 'fehlt', 'tickets.json') }), []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
