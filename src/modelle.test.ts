import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lauf, modellAngebot as echtesModellAngebot, type LaufFn } from './modelle.ts';

// Nie das echte Prüfer-Heim des Rechners: Die Anmeldeprüfung startet nur, wenn dort ein Anmelde-Ordner liegt.
const KEIN_HEIM = '/gibt/es/nicht';
const modellAngebot: typeof echtesModellAngebot = (deps = {}) => echtesModellAngebot({ ...deps, env: { PATH: process.env.PATH, DIRIGENT_PRUEFER_HEIM: KEIN_HEIM, ...deps.env } });

type E = Parameters<ReturnType<typeof modellAngebot>['angebot']>[0];
const basis = (extra: Partial<E> = {}): E => ({ modell: 'opus', modell_bau: 'sonnet', zweitmeinung: { pruefer: [{ name: 'codex' }] }, ...extra });
const CODEX = JSON.stringify({ models: [
  { slug: 'gpt-a', visibility: 'list' }, { slug: 'gpt-b', visibility: 'list' }, { slug: 'intern', visibility: 'hide' },
  { slug: 'böse name', visibility: 'list' }, { slug: 42, visibility: 'list' },
] });
// Wie agy models: "<id>\t<Anzeigename>"; Zeilen ohne Tab und ungültige IDs fallen weg.
const AGY = 'gemini-a\tGemini A (High)\ngemini-b\tGemini B\nböse id\tX\nHinweis ohne Tab\ngemini-a\tDoppelt\n';
const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));
// Prozess weg oder nur noch Zombie (getötet, vom Elternprozess noch nicht abgeholt); wartet bis zu 3 s.
const istWeg = async (pid: number) => {
  for (let i = 0; i < 60; i++) {
    let zustand = '';
    try { zustand = readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)?.[0] ?? ''; } catch { return true; }
    if (zustand === 'Z') return true;
    await warte(50);
  }
  return false;
};
// PID aus der Datei, sobald das Kind sie geschrieben hat (bis zu 3 s).
const pidAus = async (datei: string) => {
  for (let i = 0; i < 60; i++) {
    const n = existsSync(datei) ? Number(readFileSync(datei, 'utf8')) : 0;
    if (n > 0) return n;
    await warte(50);
  }
  throw new Error('PID-Datei nicht geschrieben');
};

test('modelle: claude feste Aliasse, codex nur visibility list mit gültigen Namen, agy IDs aus Tab-Zeilen; Umgebung ohne Token', async () => {
  let env: Record<string, string | undefined> = {};
  const aufrufe: string[] = [];
  const fake: LaufFn = async (p, a, o) => { aufrufe.push([p, ...a].join(' ')); env = o.env; return p === 'agy' ? AGY : CODEX; };
  process.env.YOUTRACK_TOKEN ??= 'test-wert';
  const a = await modellAngebot({ lauf: fake }).angebot(basis({ rollen: { planer: { anbieter: 'lokal', modell: 'q', url: 'http://127.0.0.1:1/v1', api_key_env: 'LLM_TEST_KEY' } } }));
  assert.deepEqual(aufrufe.sort(), ['agy models', 'codex debug models']);
  assert.equal(env.YOUTRACK_TOKEN, undefined);
  assert.equal('LLM_TEST_KEY' in env, false);
  assert.deepEqual(a.claude, { modelle: ['opus', 'sonnet', 'haiku', 'fable'], hinweis: 'feste_aliasse' });
  assert.deepEqual(a.codex, { modelle: ['gpt-a', 'gpt-b'] });
  assert.deepEqual(a.agy, { modelle: ['gemini-a', 'gemini-b'] });
  assert.deepEqual(a.lokal, { 'http://127.0.0.1:1/v1': { modelle: [], fehler: 'nicht_verbunden' } }); // Key-Variable fehlt → kein Abruf
});

test('modelle: kaputtes JSON → fehler; fehlendes Programm → nicht_verbunden; nie roher Text', async () => {
  const a = await modellAngebot({ lauf: async () => 'Please sign in kaputt {' }).angebot(basis());
  assert.deepEqual(a.codex, { modelle: [], fehler: 'fehler' });
  assert.deepEqual(a.agy, { modelle: [] }); // keine Tab-Zeile → leere Liste, nie roher Text
  const b = await modellAngebot({ lauf: (_p, a, o) => lauf('dirigent-gibt-es-nicht-xyz', a, o) }).angebot(basis());
  assert.deepEqual(b.codex, { modelle: [], fehler: 'nicht_verbunden' });
  assert.deepEqual(b.agy, { modelle: [], fehler: 'nicht_verbunden' });
});

test('lauf: Kind ignoriert SIGTERM und hat einen Nachkommen → zeitlimit, ganze Gruppe beendet', async () => {
  const datei = join(mkdtempSync(join(tmpdir(), 'dirigent-modelle-')), 'pid');
  const start = Date.now();
  await assert.rejects(
    lauf('sh', ['-c', `trap "" TERM; sleep 30 & echo $! > ${datei}; wait`], { env: process.env, fristMs: 300, signal: new AbortController().signal }),
    (err: Error & { art?: string }) => err.art === 'zeitlimit',
  );
  assert.ok(Date.now() - start < 3_000);
  assert.equal(await istWeg(await pidAus(datei)), true, 'Nachkomme lebt noch');
});

test('lauf: auch nach Exit 0 wird die Gruppe beendet (Nachkomme mit geschlossenen Pipes)', async () => {
  const aus = await lauf('sh', ['-c', 'sleep 30 >/dev/null 2>&1 & echo $!'], { env: process.env, fristMs: 5_000, signal: new AbortController().signal });
  assert.equal(await istWeg(Number(aus)), true, 'Nachkomme lebt noch');
});

test('lauf: Ausgabe über der Byte-Grenze → fehler; Exit ≠ 0 → fehler', async () => {
  const s = new AbortController().signal;
  await assert.rejects(lauf('head', ['-c', '5000000', '/dev/zero'], { env: process.env, fristMs: 5_000, signal: s }), (err: Error & { art?: string }) => err.art === 'fehler');
  await assert.rejects(lauf('sh', ['-c', 'echo geheim; exit 3'], { env: process.env, fristMs: 5_000, signal: s }), (err: Error & { art?: string }) => err.art === 'fehler' && !err.message.includes('geheim'));
  assert.equal(await lauf('sh', ['-c', 'printf ok'], { env: process.env, fristMs: 5_000, signal: s }), 'ok');
  // codex debug models liefert rund 0,9 MB: 1 MB muss durchgehen.
  assert.equal((await lauf('head', ['-c', '1000000', '/dev/zero'], { env: process.env, fristMs: 5_000, signal: s })).length, 1_000_000);
});

test('modelle: brichAb() während einer Abfrage beendet den Kindprozess; danach startet keine neue Abfrage', async () => {
  const datei = join(mkdtempSync(join(tmpdir(), 'dirigent-modelle-')), 'pid');
  let aufrufe = 0;
  const m = modellAngebot({ lauf: (p, _a, o) => { if (p === 'agy') return Promise.resolve(AGY); aufrufe++; return lauf('sh', ['-c', `trap "" TERM; sleep 30 & echo $! > ${datei}; wait`], o); } });
  const laufend = m.angebot(basis());
  const pid = await pidAus(datei);
  const start = Date.now();
  m.brichAb();
  const a = await laufend;
  assert.ok(Date.now() - start < 1_000);
  assert.deepEqual(a.codex, { modelle: [], fehler: 'fehler' });
  assert.equal(await istWeg(pid), true);
  assert.deepEqual((await m.angebot(basis())).codex, { modelle: [], fehler: 'fehler' });
  assert.equal(aufrufe, 1);
});

test('modelle: Cache 60 s, Fehler nur 10 s, laufende Abfrage geteilt', async () => {
  let jetzt = 1_000_000;
  let aufrufe = 0;
  let antwort = CODEX;
  let freigabe = () => {};
  const m = modellAngebot({ jetzt: () => jetzt, lauf: (p) => { if (p === 'agy') return Promise.resolve(AGY); aufrufe++; return new Promise((ok) => { freigabe = () => ok(antwort); }); } });
  const [p1, p2] = [m.angebot(basis()), m.angebot(basis())];
  await warte(10);
  freigabe();
  await Promise.all([p1, p2]);
  assert.equal(aufrufe, 1, 'geteilte laufende Abfrage');
  jetzt += 59_000;
  await m.angebot(basis());
  assert.equal(aufrufe, 1, 'aus dem Cache');
  jetzt += 2_000;
  antwort = 'kaputt';
  const neu = m.angebot(basis());
  await warte(10);
  freigabe();
  assert.equal((await neu).codex.fehler, 'fehler');
  assert.equal(aufrufe, 2, 'nach 60 s neu');
  jetzt += 9_000;
  await m.angebot(basis());
  assert.equal(aufrufe, 2, 'Fehler 10 s gemerkt');
  jetzt += 2_000;
  antwort = CODEX;
  const wieder = m.angebot(basis());
  await warte(10);
  freigabe();
  assert.deepEqual((await wieder).codex.modelle, ['gpt-a', 'gpt-b']);
  assert.equal(aufrufe, 3);
});

// Kleiner lokaler Endpunkt: /ok, /langsam, /gross, /umleitung, /zu, jeweils mit /models dahinter.
async function endpunkt() {
  const auth: (string | undefined)[] = [];
  const server: Server = createServer((req, res) => {
    auth.push(req.headers.authorization);
    const pfad = req.url ?? '';
    if (pfad === '/ok/models') return void res.end(JSON.stringify({ data: [{ id: 'qwen3' }, { id: 'x-test-key-wert-y' }, { id: '<script>' }, { id: 'qwen3' }] }));
    if (pfad === '/langsam/models') { res.write('{"data":['); return; } // Körper kommt nie zu Ende
    if (pfad === '/gross/models') return void res.end(`{"data":[{"id":"${'a'.repeat(300_000)}"}]}`);
    if (pfad === '/umleitung/models') return void res.writeHead(302, { Location: '/ok/models' }).end();
    if (pfad === '/zu/models') return void res.writeHead(401).end('falscher Schlüssel test-key-wert');
    res.writeHead(500).end();
  });
  await new Promise<void>((ok) => server.listen(0, '127.0.0.1', ok));
  const port = (server.address() as { port: number }).port;
  return { auth, url: (p: string) => `http://127.0.0.1:${port}/${p}`, zu: () => { server.closeAllConnections(); server.close(); } };
}
const lokalRolle = (url: string, api_key_env?: string) => ({ rollen: { planer: { anbieter: 'lokal' as const, modell: 'q', url, ...(api_key_env ? { api_key_env } : {}) } } });
const ohneCodex: LaufFn = async () => '{"models":[]}';

test('modelle lokal: data[].id mit Bearer-Key, Namensmuster, Key nie in der Ausgabe; Fehlerfälle als feste Kategorien', async () => {
  const s = await endpunkt();
  try {
    const env = { LLM_TEST_KEY: 'test-key-wert' };
    const neu = () => modellAngebot({ lauf: ohneCodex, env, fristMs: 300 });
    const ok = await neu().angebot(basis(lokalRolle(s.url('ok'), 'LLM_TEST_KEY')));
    assert.deepEqual(ok.lokal, { [s.url('ok')]: { modelle: ['qwen3'] } });
    assert.equal(s.auth.at(-1), 'Bearer test-key-wert');
    assert.doesNotMatch(JSON.stringify(ok), /test-key-wert/);
    const art = async (p: string, key?: string) => (await neu().angebot(basis(lokalRolle(s.url(p), key)))).lokal[s.url(p)];
    assert.deepEqual(await art('langsam'), { modelle: [], fehler: 'zeitlimit' });
    assert.deepEqual(await art('gross'), { modelle: [], fehler: 'fehler' });
    assert.deepEqual(await art('umleitung'), { modelle: [], fehler: 'fehler' });
    assert.deepEqual(await art('zu', 'LLM_TEST_KEY'), { modelle: [], fehler: 'nicht_verbunden' });
    assert.deepEqual(await art('ok', 'LLM_FEHLT_KEY'), { modelle: [], fehler: 'nicht_verbunden' });
    const frei = createServer();
    await new Promise<void>((ok) => frei.listen(0, '127.0.0.1', ok));
    const totUrl = `http://127.0.0.1:${(frei.address() as { port: number }).port}/v1`;
    await new Promise<void>((ok) => frei.close(() => ok()));
    const tot = await neu().angebot(basis(lokalRolle(totUrl)));
    assert.deepEqual(tot.lokal[totUrl], { modelle: [], fehler: 'nicht_verbunden' });
  } finally {
    s.zu();
  }
});

test('modelle lokal: Cache getrennt nach URL und Key-Variable; Ziele nur aus der WORKFLOW (Planer, Prüfer, Zweitmeinung)', async () => {
  const s = await endpunkt();
  try {
    const m = modellAngebot({ lauf: ohneCodex, env: { LLM_A_KEY: 'wert-a', LLM_B_KEY: 'wert-b' } });
    await m.angebot(basis(lokalRolle(s.url('ok'), 'LLM_A_KEY')));
    await m.angebot(basis(lokalRolle(s.url('ok'), 'LLM_A_KEY')));
    assert.equal(s.auth.length, 1, 'aus dem Cache');
    await m.angebot(basis(lokalRolle(s.url('ok'), 'LLM_B_KEY')));
    assert.deepEqual(s.auth, ['Bearer wert-a', 'Bearer wert-b'], 'Wechsel der Key-Variable fragt neu');
    const alle = await modellAngebot({ lauf: ohneCodex }).angebot(basis({
      zweitmeinung: { pruefer: [{ name: 'lokal', url: `${s.url('ok')}/`, modell: 'q' }] },
      rollen: { pruefer: { anbieter: 'lokal', url: s.url('gross'), modell: 'q' } },
    }));
    assert.deepEqual(Object.keys(alle.lokal).sort(), [s.url('gross'), s.url('ok')]); // normUrl: ohne Schrägstrich am Ende
  } finally {
    s.zu();
  }
});

test('modelle: mehr laufende Abfragen als Cache-Plätze bleiben geteilt (keine zweite Abfrage je Quelle)', async () => {
  let abrufe = 0;
  const offen: (() => void)[] = [];
  const langsam = (() => { abrufe++; return new Promise<Response>((ok) => { offen.push(() => ok(new Response('{"data":[{"id":"m"}]}'))); }); }) as typeof fetch;
  const m = modellAngebot({ lauf: ohneCodex, fetch: langsam });
  const e = basis({ zweitmeinung: { pruefer: Array.from({ length: 10 }, (_, i) => ({ name: 'lokal' as const, url: `http://127.0.0.1:1/q${i}`, modell: 'q' })) } });
  const [p1, p2] = [m.angebot(e), m.angebot(e)];
  await warte(10);
  assert.equal(abrufe, 10, 'zweite Anfrage teilt die laufenden Abfragen');
  for (const f of offen) f();
  const [a1, a2] = await Promise.all([p1, p2]);
  assert.equal(Object.keys(a1.lokal).length, 10);
  assert.deepEqual(a1, a2);
});

// Stufe 3 (K10): der Installer fragt nur konfigurierte Anbieter ab; ohne Filter (Status-Seite) bleibt alles wie bisher.
test('modelle: Filter nur=[lokal] startet weder codex noch agy, ruft nur den lokalen Endpunkt; ohne Filter alle', async () => {
  const aufrufe: string[] = [];
  const geholt: string[] = [];
  const fake: LaufFn = async (p) => { aufrufe.push(p); return p === 'agy' ? AGY : CODEX; };
  const holen = (async (url: string) => { geholt.push(String(url)); return new Response(JSON.stringify({ data: [{ id: 'qwen' }] }), { status: 200 }); }) as unknown as typeof fetch;
  const e = basis({ zweitmeinung: { pruefer: [{ name: 'lokal', url: 'http://127.0.0.1:1/v1', modell: 'q' }] } } as Partial<E>);
  const a = await modellAngebot({ lauf: fake, fetch: holen }).angebot(e, ['lokal']);
  assert.deepEqual(aufrufe, []);
  assert.equal(geholt.length, 1);
  assert.deepEqual(a.codex, { modelle: [], fehler: 'nicht_verbunden' });
  assert.deepEqual(a.agy, { modelle: [], fehler: 'nicht_verbunden' });
  assert.deepEqual(Object.keys(a.lokal), ['http://127.0.0.1:1/v1']);
  await modellAngebot({ lauf: fake, fetch: holen }).angebot(e);
  assert.deepEqual(aufrufe.sort(), ['agy', 'codex']);
  assert.equal(geholt.length, 2);
});

// Zustand je Prüfer-Anbieter für die Seite „Verbindungen“.
const zustaende = async (m: ReturnType<typeof modellAngebot>) => ({ claude: await m.prueferZustand('claude', basis()), codex: await m.prueferZustand('codex', basis()), agy: await m.prueferZustand('agy', basis()) });
const programme = (namen: string[]) => {
  const ord = mkdtempSync(join(tmpdir(), 'dirigent-pruefer-'));
  for (const n of namen) { writeFileSync(join(ord, n), '#!/bin/sh\n'); chmodSync(join(ord, n), 0o755); }
  return ord;
};
test('prüfer-zustand ohne als_benutzer: ohne Anmelde-Ordner startet nichts und entsteht nichts; installiert nach PATH', async () => {
  const heim = join(mkdtempSync(join(tmpdir(), 'dirigent-heim-')), 'pruefer');
  const aufrufe: string[] = [];
  const m = modellAngebot({ env: { PATH: programme(['claude', 'agy']), DIRIGENT_PRUEFER_HEIM: heim }, lauf: async (p) => { aufrufe.push(p); return p === 'agy' ? AGY : CODEX; } });
  assert.deepEqual(await zustaende(m), { claude: 'nicht_angemeldet', codex: 'nicht_installiert', agy: 'nicht_angemeldet' });
  assert.deepEqual(aufrufe, []);
  assert.equal(existsSync(heim), false);
});

test('prüfer-zustand ohne als_benutzer: Statusbefehl in der Prüfer-Hülle; nur das feste Wort zählt, sonst unbekannt', async () => {
  const heim = mkdtempSync(join(tmpdir(), 'dirigent-heim-'));
  for (const o of ['.claude', '.codex', '.gemini']) mkdirSync(join(heim, o));
  const antwort: Record<string, () => string> = { claude: () => 'bereit\n', codex: () => 'geheimer Fehlertext', agy: () => { throw new Error('bwrap: geheim'); } };
  const gesehen: string[][] = [];
  const m = modellAngebot({ env: { DIRIGENT_PRUEFER_HEIM: heim }, lauf: async (p, a) => {
    if (p !== 'bwrap') return p === 'agy' ? AGY : CODEX;
    gesehen.push(a);
    return antwort[/^command -v (\w+)/.exec(a.at(-1)!)![1]]();
  } });
  const r = await zustaende(m);
  assert.deepEqual(r, { claude: 'bereit', codex: 'unbekannt', agy: 'unbekannt' });
  assert.doesNotMatch(JSON.stringify(r), /geheim/);
  assert.equal(gesehen.length, 3);
  for (const a of gesehen) assert.ok(a.includes('--clearenv') && a.includes(heim) && a.at(-3) === 'sh');
});

test('prüfer-zustand: das Skript selbst – fehlt, Exit 0, Exit 1, anderer Exit; Ausgabe des Programms nie auf stdout', async () => {
  const heim = mkdtempSync(join(tmpdir(), 'dirigent-heim-'));
  mkdirSync(join(heim, '.claude'));
  const mit = async (rumpf?: string) => {
    const ord = programme([]);
    if (rumpf) { writeFileSync(join(ord, 'claude'), `#!/bin/sh\necho geheim; echo geheim >&2\n${rumpf}\n`); chmodSync(join(ord, 'claude'), 0o755); }
    // Ohne bwrap (fehlt auf manchen CI-Rechnern): dasselbe sh -c mit dem Ersatzprogramm im PATH.
    const m = modellAngebot({ env: { DIRIGENT_PRUEFER_HEIM: heim }, lauf: async (p, a, o) => (p === 'bwrap' ? lauf('/bin/sh', a.slice(-2), { ...o, env: { PATH: ord } }) : '') });
    return m.prueferZustand('claude', basis());
  };
  assert.equal(await mit(), 'nicht_installiert');
  assert.equal(await mit('exit 0'), 'bereit');
  assert.equal(await mit('exit 1'), 'nicht_angemeldet');
  assert.equal(await mit('exit 7'), 'unbekannt');
});

test('prüfer-zustand: immer frisch, nie aus dem 10-Sekunden-Speicher', async () => {
  const heim = mkdtempSync(join(tmpdir(), 'dirigent-heim-'));
  mkdirSync(join(heim, '.claude'));
  let antwort = 'nicht_angemeldet\n';
  const m = modellAngebot({ env: { DIRIGENT_PRUEFER_HEIM: heim }, lauf: async () => antwort });
  assert.equal(await m.prueferZustand('claude', basis()), 'nicht_angemeldet');
  antwort = 'bereit\n';
  assert.equal(await m.prueferZustand('claude', basis()), 'bereit');
});
