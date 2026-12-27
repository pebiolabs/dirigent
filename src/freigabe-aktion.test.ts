// Freigabe-Aktionen der Status-Seite am Datei-Tracker (src/freigabe-aktion.ts): Bindung, erlaubte Arten aus dem Dienst-Zustand,
// Kommentar und Status in einem Schreibvorgang, Routen hinter der Schlüssel-Sperre, YouTrack ohne Routen und ohne Import;
// GitHub über lokalKonfig mit Start/Modus/Abbruch (nachgebautes gh).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, request as httpRequest } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pfade } from './arbeitsplatz.ts';
import { ladeWorkflow, pruefeWorkflowText, type DateiTrackerKonfig, type Einstellungen, type GithubTrackerKonfig } from './config.ts';
import { demoVorbereiten } from './demo.ts';
import { freigabenVon, planJa } from '../test/freigaben.ts';
import { freigabeAktionen } from './freigabe-aktion.ts';
import { httpHandler } from './status.ts';
import { TEXTE, V } from './texte.ts';
import { dateiTracker } from './tracker-datei.ts';
import { githubTracker, lokalKonfig, type Gh } from './tracker-github.ts';
import { neuerPlan, neuerZustand, schreibeZustand, uebergang } from './zustand.ts';
import { WORKFLOW } from '../test/konfig.ts';

const DIRIGENT_DIR = fileURLToPath(new URL('..', import.meta.url));
const T = TEXTE.de;

function anlage() {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-fa-'));
  const e = ladeWorkflow(demoVorbereiten({ ordner: join(dir, 'demo'), dirigentDir: DIRIGENT_DIR }).workflow).e;
  const k = e.tracker as DateiTrackerKonfig;
  const tr = dateiTracker(k);
  const fa = freigabeAktionen(() => e);
  const zeilen = (id: string) => readFileSync(join(dirname(k.datei), 'tickets', `${id}.jsonl`), 'utf8').trim().split('\n').length;
  return { dir, e, k, tr, fa, zeilen };
}

// Wie der Kern: erst den Plan speichern (Phase freigabe), dann fragen und auf „blockiert“ setzen.
type Mit = { e: Einstellungen; k: { blockiert: string }; tr: { kommentiere(id: string, t: string): Promise<void>; setzeStatus(id: string, s: string): Promise<void> } };
async function frage(a: Mit, id: string, text: string, dateien?: string[], phase: 'freigabe' | 'bau' = 'freigabe') {
  if (dateien) {
    const p = pfade(a.e, id);
    mkdirSync(p.zustand, { recursive: true });
    writeFileSync(join(p.zustand, '1-plan.md.gesendet'), 'PLANTEXT');
    const z = neuerZustand();
    uebergang(z, 'plan', 't');
    neuerPlan(z, { hash: `h-${dateien.join()}`, dateien, zweit: '2-zweitmeinung.md' });
    uebergang(z, 'freigabe', 't');
    if (phase === 'bau') uebergang(z, 'bau', 't');
    uebergang(z, 'blocked', 'frage');
    schreibeZustand(join(p.zustand, 'zustand.json'), z);
  }
  await a.tr.kommentiere(id, `${V} ${T.frage}: ${text}`);
  await a.tr.setzeStatus(id, a.k.blockiert);
}
const planFrage = (zusatz = '') => `${T.planZurFreigabe}: P${zusatz}`;
const fehler = (status: number) => (err: unknown) => (err as { status?: number }).status === status;
const offen = async (a: { fa: { offen(): Promise<unknown> } }) => ((await a.fa.offen()) as { offen: any[] }).offen;

test('Plan freigeben: Bindung an Frage, Version, Hash; Kommentar und Status zusammen; zweiter Klick 409', async () => {
  const a = anlage();
  try {
    await frage(a, 'DEMO-1', planFrage(), ['rechner.mjs']);
    const [o, ...rest] = await offen(a);
    assert.deepEqual(rest, []);
    assert.deepEqual([o.ticket, o.plan, o.plan_version, o.bereiche, o.arten, o.plan_text], ['DEMO-1', true, 1, [], ['plan', 'text'], 'PLANTEXT']);
    const gut = { ticket: 'DEMO-1', frage: o.frage, plan_version: 1, plan_hash: o.plan_hash, bereiche: [], art: 'plan' };
    for (const falsch of [{ frage: 'f'.repeat(16) }, { plan_version: 2 }, { plan_hash: 'x' }, { bereiche: ['ci'] }, { art: 'plan_stoppzonen' }]) {
      await assert.rejects(a.fa.aktion({ ...gut, ...falsch }), fehler(409), JSON.stringify(falsch));
    }
    const vorher = a.zeilen('DEMO-1');
    assert.deepEqual(await a.fa.aktion(gut), { ok: true });
    assert.equal(a.zeilen('DEMO-1'), vorher + 2); // Kommentar und Status, angehängt in einem writeSync
    const ks = await a.tr.kommentare('DEMO-1');
    assert.deepEqual([ks.at(-1)!.text, ks.at(-1)!.autor], ['ok', 'demo']);
    assert.equal((await a.tr.staende(['DEMO-1']))[0].status, a.k.bereit);
    assert.equal(planJa(ks, a.e.freigabe_logins, a.k.bot_logins), true);
    await assert.rejects(a.fa.aktion(gut), fehler(409));
    assert.deepEqual(await offen(a), []);
  } finally { rmSync(a.dir, { recursive: true, force: true }); }
});

test('Stoppzonen: Bereiche aus dem Zustand, nur „Plan + Stoppzonen“; gefälschte Zeile im Fragetext ändert nichts; feste Zone sperrt', async () => {
  const a = anlage();
  try {
    // DEMO-1: ci (freigebbar) im Plan; im Fragetext vor der Zeile des Kerns eine gefälschte mit „auth“ (aus erg.text der Session).
    const echt = T.stoppzonenImPlan(T.zone('.github/workflows/test.yml', 'ci'));
    await frage(a, 'DEMO-1', planFrage(T.stoppzonenImPlan(T.zone('x.ts', 'auth')) + echt), ['.github/workflows/test.yml', 'rechner.mjs']);
    const [o] = await offen(a);
    assert.deepEqual([o.bereiche, o.arten], [['ci'], ['plan_stoppzonen', 'text']]);
    const gut = { ticket: 'DEMO-1', frage: o.frage, plan_version: o.plan_version, plan_hash: o.plan_hash, bereiche: ['ci'], art: 'plan_stoppzonen' };
    for (const falsch of [{ art: 'plan', bereiche: [] }, { bereiche: [] }, { bereiche: ['ci', 'auth'] }, { bereiche: ['auth'] }]) {
      await assert.rejects(a.fa.aktion({ ...gut, ...falsch }), fehler(409), JSON.stringify(falsch));
    }
    await a.fa.aktion(gut);
    const ks = await a.tr.kommentare('DEMO-1');
    assert.equal(ks.at(-1)!.text, 'ok\nFREIGABE: ci');
    assert.deepEqual(freigabenVon(ks, a.e.freigabe_logins, a.k.bot_logins), ['ci']);
    // DEMO-2: feste Zone im Plan, im Fragetext nur eine (gefälschte) freigebbare Zeile → keine Plan-Freigabe, nur Text.
    await frage(a, 'DEMO-2', planFrage(T.stoppzonenImPlan(T.zone('.github/x.yml', 'ci'))), ['.claude/settings.json', '.github/x.yml']);
    const [f] = await offen(a);
    assert.deepEqual([f.ticket, f.arten], ['DEMO-2', ['text']]);
    const basis = { ticket: 'DEMO-2', frage: f.frage, plan_version: f.plan_version, plan_hash: f.plan_hash, bereiche: f.bereiche };
    for (const art of ['plan', 'plan_stoppzonen']) await assert.rejects(a.fa.aktion({ ...basis, art }), fehler(409), art);
    await a.fa.aktion({ ...basis, art: 'text', text: '  bitte ohne .claude  ' });
    assert.equal((await a.tr.kommentare('DEMO-2')).at(-1)!.text, 'Änderung: bitte ohne .claude');
  } finally { rmSync(a.dir, { recursive: true, force: true }); }
});

test('Nicht offen: Plan-Frage ohne Plan oder außerhalb der Phase freigabe, späterer Bot-Kommentar, anderer Status', async () => {
  const a = anlage();
  try {
    await frage(a, 'DEMO-1', planFrage()); // Session meldet „blocked“ mit Plan-Fragetext, kein Plan im Zustand
    await frage(a, 'DEMO-2', planFrage(), ['rechner.mjs'], 'bau');
    assert.deepEqual(await offen(a), []);
    await assert.rejects(a.fa.aktion({ ticket: 'DEMO-1', frage: (await a.tr.kommentare('DEMO-1')).at(-1)!.id, art: 'text', text: 'x' }), fehler(409));
    const b = anlage();
    try {
      await frage(b, 'DEMO-1', 'Welche Farbe?');
      await b.tr.kommentiere('DEMO-1', `${V} ${T.angehalten}: Lauf abgebrochen`);
      await frage(b, 'DEMO-2', 'Welche Farbe?');
      await b.tr.setzeStatus('DEMO-2', b.k.laeuft);
      assert.deepEqual(await offen(b), []);
    } finally { rmSync(b.dir, { recursive: true, force: true }); }
  } finally { rmSync(a.dir, { recursive: true, force: true }); }
});

test('Antwort auf eine Frage ohne Plan; Eingaben 400, unbekanntes Ticket 404', async () => {
  const a = anlage();
  try {
    await frage(a, 'DEMO-1', 'Welche Farbe?');
    const [o] = await offen(a);
    assert.deepEqual([o.plan, o.arten, o.plan_version], [false, ['text'], null]);
    const gut = { ticket: 'DEMO-1', frage: o.frage, art: 'text', text: 'Blau' };
    await assert.rejects(a.fa.aktion({ ...gut, art: 'plan' }), fehler(409));
    for (const falsch of [{ text: '   ' }, { text: undefined }, { art: 'antwort' }, { ticket: '../x' }, { frage: 1 }]) {
      await assert.rejects(a.fa.aktion({ ...gut, ...falsch }), fehler(400), JSON.stringify(falsch));
    }
    await assert.rejects(a.fa.aktion(null), fehler(400));
    await assert.rejects(a.fa.aktion({ ...gut, ticket: 'DEMO-9' }), fehler(404));
    await a.fa.aktion(gut);
    assert.equal((await a.tr.kommentare('DEMO-1')).at(-1)!.text, 'Antwort: Blau');
    assert.equal((await a.tr.staende(['DEMO-1']))[0].status, a.k.bereit);
  } finally { rmSync(a.dir, { recursive: true, force: true }); }
});

test('Routen: hinter Token und Schlüssel (403), Fehler 409 durchgereicht, 500 ohne Pfad; ohne Handler (YouTrack) 404', async () => {
  const a = anlage();
  const S = 'a'.repeat(64);
  const erlaubteHosts = new Set<string>();
  const aktionen = {
    offen: a.fa.offen, aktion: async (b: unknown) => ((b as { kaputt?: boolean }).kaputt ? Promise.reject(new Error(`/geheim/pfad: kaputt`)) : a.fa.aktion(b)),
    ticket: async (b: unknown) => ({ echo: b }),
  };
  const mit = httpHandler({ html: () => 'ok', json: () => ({}), erlaubteHosts, csrfToken: 't', schluessel: () => S, ...aktionen });
  const ohne = httpHandler({ html: () => 'ok', json: () => ({}), erlaubteHosts, csrfToken: 't', schluessel: () => S });
  const srv = createServer((req, res) => void mit(req, res));
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  erlaubteHosts.add(`127.0.0.1:${port}`);
  const h = { Host: `127.0.0.1:${port}`, Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'same-origin', 'X-Dirigent-Token': 't', 'X-Dirigent-Schluessel': S, 'Content-Type': 'application/json' };
  const rufe = (method: string, path: string, headers: Record<string, string>, body = '') => new Promise<{ status: number; body: string }>((ok, nein) => {
    // agent: false: je Anfrage eine eigene Verbindung. Mit dem Keep-alive-Agenten kann eine vom Server eben geschlossene
    // Verbindung wiederverwendet werden (ECONNRESET „socket hang up“, auf dem CI-Runner mit Node 22.18 beobachtet).
    const r = httpRequest({ host: '127.0.0.1', port, method, path, headers, agent: false }, (res) => {
      const teile: Buffer[] = [];
      res.on('data', (c) => teile.push(c as Buffer));
      res.on('end', () => ok({ status: res.statusCode ?? 0, body: Buffer.concat(teile).toString('utf8') }));
    });
    r.on('error', nein);
    r.end(body);
  });
  try {
    await frage(a, 'DEMO-1', 'Welche Farbe?');
    const { 'X-Dirigent-Schluessel': _s, ...ohneS } = h;
    for (const [m, p] of [['GET', '/api/offen'], ['POST', '/api/aktion'], ['POST', '/api/ticket']]) {
      const r = await rufe(m, p, ohneS, '{}');
      assert.equal(r.status, 403, p);
      assert.equal(JSON.parse(r.body).code, 'schluessel');
    }
    const { 'X-Dirigent-Token': _t, ...ohneT } = h;
    assert.equal((await rufe('POST', '/api/ticket', ohneT, '{}')).status, 403);
    assert.deepEqual(JSON.parse((await rufe('POST', '/api/ticket', h, '{"aktion":"start"}')).body), { echo: { aktion: 'start' } });
    const o = JSON.parse((await rufe('GET', '/api/offen', h)).body).offen[0];
    const body = { ticket: 'DEMO-1', frage: o.frage, art: 'text', text: 'Blau' };
    assert.equal((await rufe('POST', '/api/aktion', h, JSON.stringify({ ...body, frage: 'x' }))).status, 409);
    const fehl = await rufe('POST', '/api/aktion', h, JSON.stringify({ kaputt: true }));
    assert.deepEqual([fehl.status, JSON.parse(fehl.body).fehler], [500, 'Aktion fehlgeschlagen']);
    assert.equal((await rufe('POST', '/api/aktion', h, 'kaputt')).status, 400);
    assert.equal((await rufe('POST', '/api/aktion', h, JSON.stringify(body))).status, 200);
    assert.equal((await rufe('POST', '/api/aktion', h, JSON.stringify(body))).status, 409);
    // Ohne Handler (YouTrack, lesende status_hosts): 404 vor jeder Prüfung.
    for (const [method, url] of [['GET', '/api/offen'], ['POST', '/api/aktion'], ['POST', '/api/ticket']]) {
      let status = 0;
      await ohne({ method, url, headers: { host: h.Host, 'x-dirigent-token': 't', 'x-dirigent-schluessel': S } }, { writeHead(c) { status = c; return { end() {} }; } });
      assert.equal(status, 404, url);
    }
  } finally {
    await new Promise<void>((r) => srv.close(() => r()));
    rmSync(a.dir, { recursive: true, force: true });
  }
});

test('Verdrahtung: nur bei tracker.typ = "datei" oder "github" per dynamischem Import; YouTrack-Pfad lädt weder Modul noch Datei-Tracker', () => {
  const quelle = (f: string) => readFileSync(new URL(f, import.meta.url), 'utf8');
  const main = quelle('./main.ts');
  assert.match(main, /const aktionen = start\.tracker\.typ === 'datei' \|\| ytGithub\s*\? \(await import\('\.\/freigabe-aktion\.ts'\)\)/);
  // ytGithub gibt es nur bei typ = "github" (bei youtrack null): dann bleibt aktionen {} und alle Aktions-Routen 404.
  assert.match(main, /const ytGithub = ghModul && tracker\?\.typ === 'github' \? /);
  assert.equal(main.match(/freigabe-aktion/g)?.length, 1);
  for (const f of ['./main.ts', './status.ts']) assert.doesNotMatch(quelle(f), /from '\.\/(freigabe-aktion|tracker-datei)\.ts'/, f);
  // tracker-datei.ts bleibt bei node:* und texte.ts (Typ-Importe zählen nicht).
  assert.deepEqual([...quelle('./tracker-datei.ts').matchAll(/^import (?!type)[^;]* from '([^']+)'/gm)].map((m) => m[1]).filter((m) => !m.startsWith('node:')), ['./texte.ts']);
});

// GitHub: dieselben Aktionen auf dem lokalen Protokoll (lokalKonfig), dazu neu/gestartet/spiegel_fehler und ticket(). Nachgebautes gh.
const GH_TRACKER = 'typ = "github"\nrepo = "Beispiel/Repo"\nbot_logins = ["dirigent"]\nbereit = "Ready"\nlaeuft = "In Progress"\nreview = "In Review"\nblockiert = "Blocked"\nfertig = "Done"\nabgebrochen = "Canceled"';
const STAND = '2026-01-02T03:04:05Z';
function ghAnlage() {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-fa-gh-'));
  const e = pruefeWorkflowText(WORKFLOW
    .replace(/^\[tracker\]\n[\s\S]*?(?=^\[zweitmeinung\])/m, `[tracker]\n${GH_TRACKER}\n`)
    .replace(/^freigabe_logins = .*$/m, 'freigabe_logins = ["dashboard"]')
    .replace(/^stoppzonen_datei = .*\n/m, '')
    .replace(/^freigebbare_workflows = .*\n/m, '').replace('isolation = "docker-sperre"', 'isolation = "streng"\nals_benutzer = "nobody"')
    .replace(/^worktrees = .*$/m, `worktrees = ${JSON.stringify(dir)}`)).e;
  const g = { issues: [] as object[], stand: STAND, kaputt: '' as '' | 'liste' | 'issue' | 'spiegel', abrufe: 0 };
  const issue = (n: number) => ({ number: n, title: `Issue ${n}`, body: `Text ${n}`, state: 'open', updated_at: g.stand, user: { login: 'gast' }, author_association: 'NONE', repository_url: 'https://api.github.com/repos/beispiel/repo' });
  const gh: Gh = async (a) => {
    const pfad = a.find((x) => x.startsWith('repos/')) ?? '';
    const liste = pfad.includes('?state=open');
    if (liste) g.abrufe++; // auch gescheiterte Abrufe zählen
    if ((g.kaputt === 'spiegel' && a.includes('-X')) || (g.kaputt === 'liste' && liste) || (g.kaputt === 'issue' && /issues\/\d+$/.test(pfad))) {
      throw new Error('gh api: HTTP 502 /geheim/pfad');
    }
    if (liste) return JSON.stringify(g.issues);
    if (pfad.includes('/blocked_by')) return '[]';
    const m = /issues\/(\d+)$/.exec(pfad);
    return JSON.stringify(m ? issue(Number(m[1])) : {});
  };
  const k = e.tracker as GithubTrackerKonfig;
  const lk = lokalKonfig(k, dir);
  const tr = githubTracker(k, dir, { gh });
  const fa = freigabeAktionen(() => e, { tracker: tr, lokal: lk });
  return { dir, e, k: lk, tr, fa, g, issue };
}

test('GitHub: offen mit neu/gestartet/spiegel_fehler; Start/Modus/Abbruch mit 400/409/502; Plan-Freigabe auf dem lokalen Protokoll', async () => {
  const a = ghAnlage();
  const b = anlage();
  try {
    assert.equal('ticket' in b.fa, false); // Datei-Tracker: kein Start/Modus/Abbruch
    a.g.issues = [a.issue(1), a.issue(2)];
    const url = (n: number) => `https://github.com/beispiel/repo/issues/${n}`;
    assert.deepEqual(await a.fa.offen(), {
      offen: [], neu: { issues: [1, 2].map((n) => ({ n, id: `GH-${n}`, titel: `Issue ${n}`, url: url(n),
        updated_at: STAND, autor: 'gast', author_association: 'NONE', fremd: true, text: `Text ${n}`, gekuerzt: false })), mehr: false },
      neu_fehler: false, gestartet: [], spiegel_fehler: null,
    });
    await a.fa.offen();
    assert.equal(a.g.abrufe, 1); // „Neu in GitHub“ höchstens alle 60 s, nach einem Start sofort neu (unten)
    const t = a.fa.ticket!;
    for (const falsch of [null, {}, { aktion: 'start', issue: '1', modus: 'plan' }, { aktion: 'start', issue: 0, modus: 'plan' }, { aktion: 'start', issue: 1, modus: 'x' },
      { aktion: 'modus', ticket: 'GH-1', modus: 'auto' }, { aktion: 'abbruch', ticket: 'GH-1' }, { aktion: 'loesche', ticket: 'GH-1' }]) {
      await assert.rejects(t(falsch), fehler(400), JSON.stringify(falsch));
    }
    a.g.kaputt = 'issue';
    await assert.rejects(t({ aktion: 'start', issue: 1, modus: 'plan', updated_at: STAND }), (err) => fehler(502)(err) && !/geheim/.test((err as Error).message));
    a.g.kaputt = '';
    assert.deepEqual(await t({ aktion: 'start', issue: 1, modus: 'plan', updated_at: STAND }), { ok: true, id: 'GH-1' });
    await assert.rejects(t({ aktion: 'start', issue: 1, modus: 'plan', updated_at: STAND }), fehler(409));
    // GitHub-Liste nicht abrufbar: offen und gestartet kommen trotzdem, neu_fehler ohne gh-Ausgabe.
    a.g.kaputt = 'liste';
    const o = (await a.fa.offen()) as any;
    assert.equal(o.neu, null);
    assert.equal(o.neu_fehler, true); // nur ein Merker, den Text übersetzt die Oberfläche
    const abrufe = a.g.abrufe;
    await a.fa.offen();
    assert.equal(a.g.abrufe, abrufe); // auch ein Fehler gilt 60 s
    assert.deepEqual(o.gestartet, [{ ticket: 'GH-1', titel: 'Issue 1', status: 'Ready', modus: 'plan', url: url(1), final: false, zurueck: [] }]);
    a.g.kaputt = '';
    await assert.rejects(t({ aktion: 'modus', ticket: 'GH-1', modus: 'auto', erwartet: 'auto' }), fehler(409));
    assert.deepEqual(await t({ aktion: 'modus', ticket: 'GH-1', modus: 'auto', erwartet: 'plan' }), { ok: true });
    assert.equal(((await a.fa.offen()) as any).gestartet[0].modus, 'auto');
    // Plan-Freigabe wie beim Datei-Tracker, geschrieben ins lokale Protokoll mit dem Dashboard-Login.
    await frage(a, 'GH-1', planFrage(), ['rechner.mjs']);
    const [f] = await offen(a);
    assert.deepEqual([f.ticket, f.arten, f.plan_text], ['GH-1', ['plan', 'text'], 'PLANTEXT']);
    assert.deepEqual(await a.fa.aktion({ ticket: 'GH-1', frage: f.frage, plan_version: f.plan_version, plan_hash: f.plan_hash, bereiche: [], art: 'plan' }), { ok: true });
    const ks = await a.tr.kommentare('GH-1');
    assert.deepEqual([ks.at(-1)!.text, ks.at(-1)!.autor], ['ok', 'dashboard']);
    assert.equal(planJa(ks, a.e.freigabe_logins, a.k.bot_logins), true);
    await assert.rejects(a.fa.aktion({ ticket: 'GH-9', frage: f.frage, art: 'text', text: 'x' }), fehler(404));
    // Spiegel-Fehler des Kerns (derselbe Tracker) erscheint in offen.
    a.g.kaputt = 'spiegel';
    await a.tr.kommentiere('GH-1', 'x');
    const sf = ((await a.fa.offen()) as any).spiegel_fehler;
    assert.match(sf.aktion, /Kommentar GH-1/);
    assert.deepEqual(Object.keys(sf).sort(), ['aktion', 'zeit']); // kein gh-Text in der Antwort
    a.g.kaputt = '';
    // Abbruch nur mit dem aktuellen Status (nach der Freigabe „Ready“), danach final.
    await assert.rejects(t({ aktion: 'abbruch', ticket: 'GH-1', erwartet_status: 'Blocked' }), fehler(409));
    await assert.rejects(t({ aktion: 'abbruch', ticket: 'GH-9', erwartet_status: 'Ready' }), fehler(409));
    assert.deepEqual(await t({ aktion: 'abbruch', ticket: 'GH-1', erwartet_status: 'Ready' }), { ok: true });
    const [g1] = ((await a.fa.offen()) as any).gestartet;
    assert.deepEqual([g1.status, g1.final], ['Canceled', true]);
    await assert.rejects(t({ aktion: 'abbruch', ticket: 'GH-1', erwartet_status: 'Canceled' }), fehler(409));
  } finally {
    rmSync(a.dir, { recursive: true, force: true });
    rmSync(b.dir, { recursive: true, force: true });
  }
});

test('GitHub: „Zurück auf Ready/In Review“ nur bei Blocked + letztem Bot-Kommentar „Angehalten“; Review nur mit PR im Dienst-Zustand', async () => {
  const a = ghAnlage();
  try {
    a.g.issues = [a.issue(1)];
    const t = a.fa.ticket!;
    await t({ aktion: 'start', issue: 1, modus: 'plan', updated_at: STAND });
    const zu = async (ziel: string) => t({ aktion: 'zurueck', ticket: 'GH-1', ziel });
    const ziele = async () => ((await a.fa.offen()) as any).gestartet[0].zurueck;
    for (const falsch of [{ aktion: 'zurueck', ticket: 'GH-1' }, { aktion: 'zurueck', ticket: 'GH-1', ziel: 'laeuft' }, { aktion: 'zurueck', ziel: 'bereit' }]) {
      await assert.rejects(t(falsch), fehler(400), JSON.stringify(falsch));
    }
    // Falscher Status (Ready): nichts erlaubt.
    await assert.rejects(zu('bereit'), fehler(409));
    // Blocked, aber letzter Bot-Kommentar ist eine Frage: nicht erlaubt.
    await a.tr.kommentiere('GH-1', `${V} ${T.frage}: F`);
    await a.tr.setzeStatus('GH-1', a.k.blockiert);
    assert.deepEqual(await ziele(), []);
    await assert.rejects(zu('bereit'), fehler(409));
    // „Angehalten“ ohne PR: nur Ready, Review abgelehnt.
    await a.tr.kommentiere('GH-1', `${V} ${T.angehalten}: Grund`);
    assert.deepEqual(await ziele(), ['bereit']);
    await assert.rejects(zu('review'), fehler(409));
    assert.equal(((await a.fa.offen()) as any).gestartet[0].status, 'Blocked');
    // Mit PR im Dienst-Zustand (zustand.json, Feld pr): auch Review.
    const p = pfade(a.e, 'GH-1');
    mkdirSync(p.zustand, { recursive: true });
    const z = neuerZustand();
    z.pr = 'https://github.com/beispiel/repo/pull/3';
    // PR, aber Halt aus der Freigabe-Phase: der Kern erlaubt blocked → review dort nicht, also nur Ready.
    z.phase = 'blocked';
    z.verlauf = [{ von: 'freigabe', nach: 'blocked', grund: 'x', zeit: 1 }];
    schreibeZustand(join(p.zustand, 'zustand.json'), z);
    assert.deepEqual(await ziele(), ['bereit']);
    await assert.rejects(zu('review'), fehler(409));
    // PR und Halt aus review: auch Review.
    z.verlauf = [{ von: 'review', nach: 'blocked', grund: 'x', zeit: 2 }];
    schreibeZustand(join(p.zustand, 'zustand.json'), z);
    assert.deepEqual(await ziele(), ['bereit', 'review']);
    assert.deepEqual(await zu('review'), { ok: true });
    assert.equal(((await a.fa.offen()) as any).gestartet[0].status, 'In Review');
    await assert.rejects(zu('review'), fehler(409)); // schon nicht mehr Blocked
    // Zurück auf Ready; abgebrochene Tickets werden nie neu gestartet; unbekanntes Ticket 409.
    await a.tr.setzeStatus('GH-1', a.k.blockiert);
    await a.tr.kommentiere('GH-1', `${V} ${TEXTE.en.angehalten}: reason`); // englischer Halt zählt ebenso
    assert.deepEqual(await ziele(), ['bereit', 'review']);
    assert.deepEqual(await zu('bereit'), { ok: true });
    assert.equal(((await a.fa.offen()) as any).gestartet[0].status, 'Ready');
    await t({ aktion: 'abbruch', ticket: 'GH-1', erwartet_status: 'Ready' });
    await assert.rejects(zu('bereit'), fehler(409));
    await assert.rejects(t({ aktion: 'zurueck', ticket: 'GH-9', ziel: 'bereit' }), fehler(409));
  } finally {
    rmSync(a.dir, { recursive: true, force: true });
  }
});

test('Datei-Tracker (Demo): keine Rückkehr-Aktion (ticket() nur bei GitHub); gestartet-Liste fehlt', async () => {
  const b = anlage();
  try {
    assert.equal('ticket' in b.fa, false);
    assert.equal('gestartet' in ((await b.fa.offen()) as object), false);
  } finally { rmSync(b.dir, { recursive: true, force: true }); }
});

test('GitHub: Start ohne oder mit veraltetem updated_at → 409 mit klarer Meldung (de/en), nichts gestartet, Liste danach sofort neu', async () => {
  const a = ghAnlage();
  try {
    a.g.issues = [a.issue(1)];
    const t = a.fa.ticket!;
    await a.fa.offen();
    a.g.stand = '2026-01-02T03:09:00Z';
    a.g.issues = [a.issue(1)];
    const start = (extra: object) => t({ aktion: 'start', issue: 1, modus: 'auto', ...extra });
    const nein = (muster: RegExp) => (err: unknown) => fehler(409)(err) && muster.test((err as Error).message);
    await assert.rejects(start({}), nein(/^Issue wurde seit der Anzeige geändert, bitte neu ansehen\.$/));
    await assert.rejects(start({ updated_at: 7 }), nein(/bitte neu ansehen/));
    a.e.sprache = 'en';
    await assert.rejects(start({ updated_at: STAND }), nein(/^The issue has changed since it was shown, please look at it again\.$/));
    const o = (await a.fa.offen()) as any; // nicht 60 s lang der alte Stand
    assert.deepEqual([a.g.abrufe, o.neu.issues[0].updated_at, o.gestartet], [2, a.g.stand, []]);
    assert.deepEqual(await start({ updated_at: o.neu.issues[0].updated_at }), { ok: true, id: 'GH-1' });
  } finally { rmSync(a.dir, { recursive: true, force: true }); }
});

test('Oberfläche: beide Start-Knöpfe schicken den angezeigten Stand; Autor, Markierung und Text nur über el() (Textknoten), kein innerHTML', () => {
  const app = readFileSync(new URL('./ui/app.js', import.meta.url), 'utf8');
  assert.equal(app.match(/aktion: 'start', issue: i\.n, modus: '(plan|auto)', updated_at: i\.updated_at \}/g)?.length, 2);
  assert.match(app, /i\.fremd \? el\('span', \{ class: 'pill warn' \}, G\.fremd\)/);
  assert.match(app, /el\('p', \{ class: 'muted' \}, i\.text, /);
  assert.doesNotMatch(app, /innerHTML|insertAdjacentHTML/);
});

test('[stoppzonen]: eigene Bereiche aus WORKFLOW.md stehen zur Freigabe wie die aus der Datei', async () => {
  const a = anlage();
  try {
    a.e.stoppzonen = { datenbank: ['db/**'] };
    await frage(a, 'DEMO-1', planFrage(), ['db/1.sql', 'rechner.mjs']);
    const [o] = await offen(a);
    assert.deepEqual([o.bereiche, o.arten], [['datenbank'], ['plan_stoppzonen', 'text']]);
  } finally { rmSync(a.dir, { recursive: true, force: true }); }
});
