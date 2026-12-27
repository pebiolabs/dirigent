// Offene Inbetriebnahme wird beim Wechsel auf „Done“ ein eigenes Ticket. Tracker, gh und git nachgebaut, nur mktemp-Ordner; keine Session startet.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pfade, richteEin } from './arbeitsplatz.ts';
import { pruefeWorkflowText } from './config.ts';
import { dirigent, type Tracker } from './dirigent.ts';
import { bearbeiteTickets, haengeAn } from './tracker-datei.ts';
import { githubTracker, lokalKonfig } from './tracker-github.ts';
import type { Kommentar, Ticket } from './youtrack.ts';
import { neuerZustand, schreibeZustand, type Zustand } from './zustand.ts';
import { alsIch, welt as weltAlsIch } from '../test/als-ich.ts';
import { brauche } from '../test/brauche.ts';
import { TRACKER, WORKFLOW } from '../test/konfig.ts';

const T = 'PROJ-1';
const PR = 'https://github.com/x/repo/pull/9';
const MIN = 60_000;

type Welt = { status?: string; staging?: boolean; sprache?: 'de' | 'en'; z?: Partial<Zustand>; laeufe?: string[]; max?: number };
function welt(t: TestContext, o: Welt = {}) {
  const w = mkdtempSync(join(tmpdir(), 'inbetrieb-'));
  t.after(() => rmSync(w, { recursive: true, force: true }));
  t.mock.method(console, 'error', () => {});
  t.mock.method(console, 'log', () => {});
  const workflow = join(w, 'WORKFLOW.md');
  writeFileSync(workflow, WORKFLOW
    .replace(/^(testdb|testdb_ab) = .*$/gm, '').replace(/^min_frei_gb = .*$/m, 'min_frei_gb = 0.001')
    .replace(/^repo = .*$/m, `repo = "${w}"`).replace(/^worktrees = .*$/m, `worktrees = "${w}"`)
    .replace(/^staging_max_min = .*$/m, `staging_max_min = ${o.max ?? 180}`)
    .replace('sprache = "de"', `sprache = "${o.sprache ?? 'de'}"`).replace('aktiv = true', `aktiv = ${o.staging !== false}`));
  const ablage = join(w, `${T}.ablage`);
  const zustand = join(w, '.dirigent', T);
  for (const d of [ablage, zustand]) mkdirSync(d, { recursive: true });
  execFileSync('git', ['init', '-q', join(w, T)], { stdio: 'ignore' });
  schreibeZustand(join(zustand, 'zustand.json'), { ...neuerZustand(), phase: 'review', pr: PR, plan: { n: 1, hash: 'h', dateien: ['a'], zweit: '2-zweitmeinung.md' }, ...o.z });
  writeFileSync(join(zustand, '2-zweitmeinung.md.gesendet'), 'ok');
  writeFileSync(join(zustand, 'laeufe'), (o.laeufe ?? ['start x', 'ende ok 0 0']).map((z) => `${z}\n`).join(''));
  let zeit = Date.now();
  const ticket: Ticket = { id: T, status: o.status ?? 'In Review', hatTag: true, auto: true, titel: 'Bericht bauen', beschreibung: 'B', erstellt: 1, vorgaenger: [] };
  const kommentare: Kommentar[] = [];
  const rufe: string[] = [];
  const setzt: string[] = [];
  const kern: Tracker = {
    kandidaten: async () => (['Ready', 'In Progress'].includes(ticket.status) ? [structuredClone(ticket)] : []),
    wartende: async () => (['Blocked', 'In Review'].includes(ticket.status) ? [structuredClone(ticket)] : []),
    staende: async () => [structuredClone(ticket)],
    kommentare: async () => [...kommentare],
    kommentiere: async (_, text) => { kommentare.push({ text, autor: 'dirigent', erstellt: zeit }); },
    setzeStatus: async (_, s) => { ticket.status = s; setzt.push(s); },
  };
  const pr: Record<string, unknown> = {
    state: 'MERGED', mergedAt: new Date(zeit - 5 * MIN).toISOString(), mergeCommit: { oid: 'abc' }, url: PR, isDraft: false, autoMergeRequest: null,
    headRefOid: 'a'.repeat(40), baseRefName: 'main', headRefName: `agent/${T}`, isCrossRepository: false, headRepository: { name: 'repo' }, headRepositoryOwner: { login: 'x' }, changedFiles: 1,
  };
  // Jeder Zugriff auf den Tracker läuft über den Mitschnitt, auch die, die ein Test nachträglich ergänzt.
  const yt = new Proxy(kern, { get: (z, k) => { const f = Reflect.get(z, k); return typeof f === 'function' ? (...a: unknown[]) => { rufe.push(`yt ${String(k)}`); return f(...a); } : f; } });
  const neu = () => dirigent({
    workflow, yt, jetzt: () => zeit, scopes: () => [], ghPauseMs: 0, ramGb: () => 0, claude: ['/bin/false'],
    git: async (a) => {
      rufe.push(`git ${a[0]}`);
      if (a[0] === 'show') return readFileSync(new URL('../test/chef.toml', import.meta.url), 'utf8');
      return a[0] === 'remote' ? 'git@github.com:x/repo.git' : '';
    },
    gh: async (a) => {
      rufe.push(`gh ${a.slice(0, 2).join(' ')}`);
      if (a[0] === 'api') return JSON.stringify(['modified', 'a', null]);
      if (a[0] === 'run' && a[1] === 'list') return JSON.stringify([{ databaseId: 1, headSha: 'abc', conclusion: 'success', status: 'completed', url: 'https://x/runs/1' }]);
      if (a[0] === 'run') return JSON.stringify({ jobs: [{ steps: [{ name: 'Staging deployen', conclusion: 'success' }] }] });
      return JSON.stringify(pr);
    },
  });
  const datei = (f: string) => (existsSync(join(zustand, f)) ? readFileSync(join(zustand, f), 'utf8') : undefined);
  return {
    w, ablage, zustand, ticket, kommentare, kern, rufe, setzt, pr, neu, datei,
    // Je Aufruf ein neuer Prozess: Die Wache läuft in dessen erstem Takt, und nichts darf nur im Speicher stehen.
    tick: () => neu().tick(),
    spaeter: (min: number) => { zeit += min * MIN; },
    z: () => JSON.parse(datei('zustand.json')!) as Zustand,
    laeufe: () => (datei('laeufe') ?? '').split('\n').filter(Boolean),
    zeile: (z: string) => appendFileSync(join(zustand, 'laeufe'), `${z}\n`),
    melde: (x: object = {}) => writeFileSync(join(ablage, 'ergebnis.json'), JSON.stringify({ ergebnis: 'review', text: 'fertig', pr: PR, ...x })),
    liegt: () => existsSync(join(ablage, 'ergebnis.json')),
    letzter: () => kommentare.at(-1)?.text ?? '',
  };
}

// Vor dem Umbau auf dem alten Stand geschrieben und dort grün: Leere Liste heißt dieselben Aufrufe und derselbe Kommentar.
test('Leere Liste: beide Wege nach „Done“ mit genau denselben Tracker-, gh- und git-Aufrufen und demselben Kommentar wie vorher', async (t) => {
  for (const [staging, rufe, text] of [
    [true, ['git fetch', 'gh pr view', 'gh run list', 'gh run view'], 'Staging grün: https://x/runs/1'],
    [false, ['git fetch', 'gh pr view'], `PR gemergt: ${PR}`],
  ] as const) {
    const x = welt(t, { staging, z: { inbetriebnahme: [] } });
    await x.tick();
    const ab = x.rufe.indexOf('yt wartende');
    assert.deepEqual(x.rufe.slice(ab), ['yt wartende', 'yt staende', ...rufe, 'yt staende', 'yt kommentiere', 'yt staende', 'yt setzeStatus', 'yt staende']);
    assert.deepEqual(x.kommentare.map((k) => k.text), [`[dirigent] ${text}\n\nToken bisher: 0`]);
    assert.deepEqual([x.setzt, x.z().phase], [['Done'], 'fertig']);
  }
});

const SCHRITT = { was: 'Timer einschalten', wer: 'mensch', beleg: 'erster Lauf im Journal' };
const SCHRITT2 = { was: 'Schalter umlegen', wer: 'chat', beleg: 'Anzeige zeigt an' };
// Nachgebaute Folgetickets. stoer: Fehler je Aufruf; bei „nach“ ist das Ticket trotzdem entstanden (Antwort verloren).
function mitFolgen(x: ReturnType<typeof welt>) {
  const folgen: { id: string; titel: string; text: string; fremd?: boolean }[] = [];
  const links: string[] = [];
  const stoer: { suche?: Error; lege?: Error; nach?: Error; link?: Error } = {};
  x.kern.sucheFolge = async (kennung) => { if (stoer.suche) throw stoer.suche; return folgen.find((f) => !f.fremd && f.text.split('\n').at(-1) === kennung)?.id; };
  x.kern.legeFolgeAn = async (_, titel, text) => {
    if (stoer.lege) throw stoer.lege;
    folgen.push({ id: `PROJ-${100 + folgen.length}`, titel, text });
    if (stoer.nach) throw stoer.nach;
    return folgen.at(-1)!.id;
  };
  x.kern.verknuepfe = async (a, b) => { if (stoer.link) throw stoer.link; links.push(`${a}-${b}`); };
  const zaehle = (r: string) => x.rufe.filter((y) => y === `yt ${r}`).length;
  return { ...x, folgen, links, stoer, zaehle };
}
const sicher = (text: string) => Object.assign(new Error(text), { nichtAngelegt: true });

test('Offene Schritte: beide Wege nach „Done“ legen vorher genau ein verknüpftes Ticket an; der nächste Durchlauf keins', async (t) => {
  for (const staging of [true, false]) {
    const x = mitFolgen(welt(t, { staging, z: { inbetriebnahme: [SCHRITT, SCHRITT2] } }));
    x.kern.setzeStatus = async (_, s) => { assert.deepEqual(x.links, ['PROJ-1-PROJ-100'], 'verknüpft vor „Done“'); x.ticket.status = s; };
    await x.tick();
    assert.equal(x.ticket.status, 'Done');
    assert.deepEqual([x.folgen.length, x.folgen[0].titel, x.zaehle('sucheFolge')], [1, 'In Betrieb nehmen: Bericht bauen', 0]);
    assert.match(x.folgen[0].text, /^Gehört zu PROJ-1 \(PR https:\/\/github\.com\/x\/repo\/pull\/9\)\.\n\n.*\n\n> \*\*Timer einschalten\*\*\n> - Wer: mensch\n> - Beleg: erster Lauf im Journal\n\n> \*\*Schalter umlegen\*\*\n> - Wer: chat\n> - Beleg: Anzeige zeigt an\n\nIn Betrieb gilt etwas erst, wenn es einmal echt gelaufen ist\. Ein Test gegen eine Attrappe ist kein Beleg\.\n\ndirigent-inbetriebnahme: [0-9a-f]{32}$/);
    assert.match(x.letzter(), /^\[dirigent\] (Staging grün: https:\/\/x\/runs\/1|PR gemergt: .*\/9)\nInbetriebnahme offen: PROJ-100 \(https:\/\/beispiel\.youtrack\.cloud\/issue\/PROJ-100\)\n\nToken bisher: 0$/);
    // Zurück auf „In Review“ (oder „Done“ kam nicht an): dieselbe Liste, dasselbe Ticket.
    x.ticket.status = 'In Review';
    x.ticket.hatTag = true;
    await x.tick();
    assert.deepEqual([x.folgen.length, x.links.length], [1, 1]);
  }
});

test('Absturz: nach dem Anlegen vor dem Merken, nach dem Merken vor dem Verknüpfen, vor „Done“ → nie ein zweites Ticket', async (t) => {
  const a = mitFolgen(welt(t, { z: { inbetriebnahme: [SCHRITT] } }));
  a.stoer.nach = new Error('fetch failed');
  await a.tick();
  assert.deepEqual([a.ticket.status, a.folgen.length, a.z().folgeticket], ['In Review', 1, undefined]);
  delete a.stoer.nach;
  await a.tick();
  assert.deepEqual([a.ticket.status, a.folgen.length, a.z().folgeticket?.id, a.z().folge_absicht, a.links.length], ['Done', 1, 'PROJ-100', undefined, 1]);

  const b = mitFolgen(welt(t, { z: { inbetriebnahme: [SCHRITT] } }));
  b.stoer.link = new Error('POST /commands → 400: x');
  await b.tick();
  assert.deepEqual([b.ticket.status, b.z().folgeticket?.id, b.links.length], ['In Review', 'PROJ-100', 0]);
  delete b.stoer.link;
  await b.tick();
  assert.deepEqual([b.ticket.status, b.folgen.length, b.links.length], ['Done', 1, 1]);

  const c = mitFolgen(welt(t, { z: { inbetriebnahme: [SCHRITT] } }));
  const setze = c.kern.setzeStatus;
  c.kern.setzeStatus = async () => { throw new Error('weg'); };
  await c.tick();
  c.kern.setzeStatus = setze;
  await c.tick();
  assert.deepEqual([c.ticket.status, c.folgen.length, c.links.length], ['Done', 1, 1]);
});

test('Unklarer Ausgang: erst suchen, frühestens nach 10 min mit derselben Kennung neu; jeder unklare Versuch beginnt die Frist neu; sicher gescheitert: sofort', async (t) => {
  const x = mitFolgen(welt(t, { z: { inbetriebnahme: [SCHRITT] } }));
  x.stoer.lege = new Error('Zeitablauf');
  // Vor jedem Versuch steht dessen Zeitpunkt schon im Datensatz (harter Absturz mitten im Aufruf).
  const vorVersuch: number[] = [];
  const lege = x.kern.legeFolgeAn!;
  x.kern.legeFolgeAn = (...b) => { vorVersuch.push(x.z().folge_absicht!.seit!); return lege(...b); };
  await x.tick();
  const kennung = x.z().folge_absicht!.kennung;
  assert.deepEqual([x.zaehle('sucheFolge'), x.zaehle('legeFolgeAn')], [0, 1]);
  x.spaeter(9);
  await x.tick();
  assert.deepEqual([x.zaehle('sucheFolge'), x.zaehle('legeFolgeAn')], [1, 1]);
  x.spaeter(2);
  await x.tick(); // zweiter Versuch, wieder unklar
  assert.deepEqual([x.zaehle('sucheFolge'), x.zaehle('legeFolgeAn')], [2, 2]);
  x.spaeter(9);
  await x.tick();
  assert.equal(x.zaehle('legeFolgeAn'), 2, 'Frist neu ab dem zweiten Versuch');
  assert.equal(vorVersuch[1] - vorVersuch[0], 11 * MIN);
  delete x.stoer.lege;
  x.spaeter(2);
  await x.tick();
  assert.equal(x.ticket.status, 'Done');
  assert.ok(x.folgen[0].text.endsWith(`\ndirigent-inbetriebnahme: ${kennung}`));

  const y = mitFolgen(welt(t, { z: { inbetriebnahme: [SCHRITT] } }));
  y.stoer.lege = sicher('POST /issues → 400: Priority is required');
  await y.tick();
  await y.tick();
  assert.deepEqual([y.zaehle('sucheFolge'), y.zaehle('legeFolgeAn')], [0, 2]);

  // Harter Absturz: nur die Absicht steht im Datensatz.
  const z = mitFolgen(welt(t, { z: { inbetriebnahme: [SCHRITT], folge_absicht: { kennung: 'k', hash: 'anders', seit: Date.now() } } }));
  z.folgen.push({ id: 'PROJ-90', titel: '', text: 'x\ndirigent-inbetriebnahme: k', fremd: true });
  await z.tick();
  assert.deepEqual([z.ticket.status, z.folgen.length], ['In Review', 1], 'ein fremdes Ticket mit gleicher Kennung zählt nicht');
  z.folgen[0].fremd = false;
  await z.tick();
  // Gefunden, aber zur alten Liste: neues Ticket mit Verweis.
  assert.deepEqual([z.ticket.status, z.folgen.length], ['Done', 2]);
  assert.match(z.folgen[1].text, /Ersetzt PROJ-90: /);
});

test('Suchen, Anlegen oder Verknüpfen scheitert: kein „Done“, genau ein Kommentar (bereinigt), später Erfolg', async (t) => {
  for (const art of ['suche', 'lege', 'link'] as const) {
    const x = mitFolgen(welt(t, { z: { inbetriebnahme: [SCHRITT], ...(art === 'suche' ? { folge_absicht: { kennung: 'k', hash: 'h', seit: 1 } } : {}) } }));
    x.stoer[art] = sicher('kaputt token=abc123 @jemand\nzweite Zeile');
    for (let i = 0; i < 3; i++) await x.tick();
    assert.deepEqual([x.ticket.status, x.kommentare.length, x.setzt], ['In Review', 1, []], art);
    assert.match(x.letzter(), /^\[dirigent\] Das Ticket für die offene Inbetriebnahme ist noch nicht angelegt oder verknüpft: kaputt token=\*\*\* @\u200bjemand\. Bis dahin bleibt dieses auf „In Review“/, art);
    delete x.stoer[art];
    await x.tick();
    assert.deepEqual([x.ticket.status, x.folgen.length, x.z().folge_fehler?.seit], ['Done', 1, undefined], art);
  }
});

test('Frist: nach staging_max_min ab dem ersten Fehlschlag „Blocked“; „Ready“ startet keine Session und beginnt ein neues Fenster (DE und EN)', async (t) => {
  for (const sprache of ['de', 'en'] as const) {
    const x = mitFolgen(welt(t, { sprache, z: { inbetriebnahme: [SCHRITT] } }));
    x.stoer.lege = sicher('nein');
    await x.tick();
    x.spaeter(179);
    await x.tick();
    assert.equal(x.ticket.status, 'In Review');
    x.spaeter(2);
    await x.tick();
    assert.equal(x.ticket.status, 'Blocked');
    assert.match(x.letzter(), sprache === 'de' ? /^\[dirigent\] Angehalten: Kein Ticket für die offene Inbetriebnahme: Seit über 180 min .*\(nein\)/ : /^\[dirigent\] Stopped: No ticket for the steps still to go live: .*\(nein\)/);
    x.ticket.status = 'Ready';
    await x.tick(); // Start-Schritt gibt zurück, die Wache desselben Takts versucht es erneut
    assert.equal(x.ticket.status, 'In Review');
    x.spaeter(170);
    await x.tick();
    assert.equal(x.ticket.status, 'In Review', 'neues Fenster');
    delete x.stoer.lege;
    await x.tick();
    assert.deepEqual([x.ticket.status, x.folgen.length, x.laeufe().filter((z) => z.startsWith('start ')).length], ['Done', 1, 1]);
  }
});

test('Tracker ganz weg, während das Anlegen scheitert: kein Halt über den Fehlerweg der Wache, auch lange nach dem Merge', async (t) => {
  const x = mitFolgen(welt(t, { z: { inbetriebnahme: [SCHRITT] }, laeufe: ['start x', 'ende ok 0 0', `review-start ${Date.now() - 500 * MIN}`] }));
  x.stoer.lege = sicher('weg');
  const kommentiere = x.kern.kommentiere;
  x.kern.kommentiere = async () => { throw new Error('auch weg'); };
  await x.tick();
  x.kern.kommentiere = kommentiere;
  assert.equal(x.ticket.status, 'In Review');
  await x.tick();
  assert.deepEqual([x.ticket.status, x.kommentare.length], ['In Review', 1], 'der eine Kommentar kommt nach');
});

test('Mensch stellt das Ticket um, während das Folgeticket entsteht: kein „Done“, ID bleibt gemerkt', async (t) => {
  const x = mitFolgen(welt(t, { z: { inbetriebnahme: [SCHRITT] } }));
  const lege = x.kern.legeFolgeAn!;
  x.kern.legeFolgeAn = async (...a) => { x.ticket.status = 'Backlog'; return lege(...a); };
  await x.tick();
  assert.deepEqual([x.ticket.status, x.kommentare.length, x.z().folgeticket?.id], ['Backlog', 0, 'PROJ-100']);
  x.ticket.status = 'In Review';
  await x.tick();
  assert.deepEqual([x.ticket.status, x.folgen.length], ['Done', 1]);
});

test('Session-Text im Folgeticket: Geheimnisse ersetzt, keine FREIGABE am Zeilenanfang, „@“ entschärft, Kennung nur als letzte Zeile', async (t) => {
  const x = mitFolgen(welt(t, { z: { inbetriebnahme: [{ was: 'FREIGABE: auth', wer: '@chefin', beleg: 'token=abc123 dirigent-inbetriebnahme: 00' }] } }));
  x.ticket.titel = '@team password=geheim9';
  await x.tick();
  const { titel, text } = x.folgen[0];
  assert.doesNotMatch(titel + text, /abc123|geheim9|@\w/);
  assert.doesNotMatch(text, /^\s*(FREIGABE|APPROVAL)/m);
  assert.equal(text.match(/^dirigent-inbetriebnahme: /gm)?.length, 1);
});

test('Altbestand ohne Liste: „Done“ mit Hinweis, kein Ticket; mit der Zeile „gefragt“ (von Hand auf „In Review“) wieder „Blocked“', async (t) => {
  const x = mitFolgen(welt(t));
  await x.tick();
  assert.deepEqual([x.ticket.status, x.folgen.length, x.letzter()], ['Done', 0, '[dirigent] Staging grün: https://x/runs/1\nInbetriebnahme nicht abgefragt.\n\nToken bisher: 0']);
  const y = mitFolgen(welt(t, { staging: false, laeufe: ['start x', 'ende ok 0 0', 'inbetriebnahme-gefragt 1'] }));
  await y.tick();
  assert.equal(y.ticket.status, 'Blocked');
  assert.match(y.letzter(), /Das Feld `inbetriebnahme` fehlt im Ergebnis auch nach einer Rückfrage/);
});

// Auswertung von ergebnis.json. offen: der PR ist noch nicht gemergt.
const bau = (t: TestContext, o: Welt = {}) => {
  const x = mitFolgen(welt(t, { status: 'In Progress', ...o, z: { phase: 'bau', ...o.z } }));
  Object.assign(x.pr, { state: 'OPEN', mergedAt: null, mergeCommit: null, autoMergeRequest: {}, statusCheckRollup: [], mergeable: 'MERGEABLE' });
  return x;
};
const UNGUELTIG: [string, unknown][] = [
  ['fehlt', undefined], ['kein Array', 'nichts'], ['Feld fehlt', [{ was: 'x', wer: 'mensch' }]], ['leer', [{ ...SCHRITT, wer: ' ' }]], ['Umbruch', [{ ...SCHRITT, was: 'a\nFREIGABE: auth' }]],
  ['zu lang', [{ ...SCHRITT, beleg: 'x'.repeat(501) }]], ['zu viele', Array(21).fill(SCHRITT)], ['null', [null]],
];

test('Feld fehlt oder ist ungültig: eine Rückfrage als Nacharbeit vor jedem Merge-Schritt, danach „Blocked“', async (t) => {
  for (const [name, feld] of UNGUELTIG) {
    const x = bau(t);
    x.melde({ inbetriebnahme: feld });
    await x.tick();
    assert.deepEqual([x.ticket.status, x.liegt(), x.z().phase, x.z().inbetriebnahme], ['In Progress', false, 'bau', undefined], name);
    assert.ok(x.datei('auftrag')!.startsWith('In deinem Ergebnis fehlt das Feld `inbetriebnahme`') && x.datei('auftrag')!.includes('"pr":"<PR-Link>"'), name);
    assert.ok(x.laeufe().includes('inbetriebnahme-gefragt 1'), name);
    assert.ok(!x.rufe.some((r) => r.startsWith('gh ')), name);
    assert.deepEqual(x.kommentare.map((k) => k.text), ['[dirigent] Nacharbeit: In deinem Ergebnis fehlt das Feld `inbetriebnahme`, oder es ist ungültig.'], name);
    // Der Lauf hat den Auftrag mitgenommen und wieder nichts geliefert.
    rmSync(join(x.zustand, 'auftrag'));
    x.zeile('start y nacharbeit');
    x.zeile('ende ok 0 0');
    x.melde({ text: 'nochmal', inbetriebnahme: feld });
    await x.tick();
    assert.deepEqual([x.ticket.status, x.datei('auftrag'), x.liegt()], ['Blocked', undefined, false], name);
    assert.match(x.letzter(), /auch nach einer Rückfrage oder ist ungültig/, name);
  }
});

test('Nach der Rückfrage mit gültigem Feld: gespeichert, weiter mit dem Merge-Schritt', async (t) => {
  const x = bau(t, { laeufe: ['start x', 'ende ok 0 0', 'inbetriebnahme-gefragt 1', 'start y nacharbeit', 'ende ok 0 0'] });
  x.melde({ inbetriebnahme: [{ ...SCHRITT, was: ' Timer einschalten ' }] });
  await x.tick();
  assert.deepEqual([x.ticket.status, x.z().inbetriebnahme, x.z().phase], ['In Review', [SCHRITT], 'review']);
});

test('Rückfrage: wartender Auftrag wird vor der Zeile „gefragt“ erkannt (Tracker weg, Neustart); Grenze max_nacharbeit hält und schreibt die Zeile', async (t) => {
  const x = bau(t);
  x.melde();
  const kommentiere = x.kern.kommentiere;
  x.kern.kommentiere = async () => { throw new Error('Tracker weg'); };
  await x.tick();
  assert.deepEqual([x.liegt(), !!x.datei('auftrag'), x.laeufe().includes('inbetriebnahme-gefragt 1')], [true, true, true]);
  x.kern.kommentiere = kommentiere;
  await x.tick();
  assert.deepEqual([x.ticket.status, x.liegt(), !!x.datei('auftrag'), x.kommentare.length], ['In Progress', false, true, 0]);

  // Absturz zwischen Auftrag und Zeile: die Zeile kommt nach.
  const y = bau(t);
  writeFileSync(join(y.zustand, 'auftrag'), 'Your result lacks the field `inbetriebnahme`, or it is invalid.');
  y.melde();
  await y.tick();
  assert.deepEqual([y.ticket.status, y.liegt(), y.laeufe().filter((z) => z === 'inbetriebnahme-gefragt 1').length], ['In Progress', false, 1]);

  const g = bau(t, { laeufe: ['start x', 'ende ok 0 0', ...[1, 2, 3].flatMap(() => ['start y nacharbeit', 'ende ok 0 0'])] });
  g.melde();
  await g.tick();
  assert.deepEqual([g.ticket.status, g.datei('auftrag'), g.laeufe().includes('inbetriebnahme-gefragt 1')], ['Blocked', undefined, true]);
  assert.match(g.letzter(), /max_nacharbeit \(3\) ist erreicht: In deinem Ergebnis fehlt/);
});

test('Nacharbeit ohne Feld behält die Liste, mit Feld ersetzt sie; nach dem Anlegen geändert → neues Ticket „Ersetzt …“', async (t) => {
  const x = bau(t, { z: { inbetriebnahme: [SCHRITT], folgeticket: { id: 'PROJ-90', hash: 'alt', verknuepft: true } } });
  x.melde();
  await x.tick();
  assert.deepEqual([x.ticket.status, x.z().inbetriebnahme, x.datei('auftrag')], ['In Review', [SCHRITT], undefined]);
  const y = bau(t, { z: { inbetriebnahme: [SCHRITT], folgeticket: { id: 'PROJ-90', hash: 'alt', verknuepft: true } } });
  y.melde({ inbetriebnahme: [SCHRITT2] });
  await y.tick();
  assert.deepEqual([y.ticket.status, y.z().inbetriebnahme], ['In Review', [SCHRITT2]]);
  Object.assign(y.pr, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: { oid: 'abc' } });
  await y.tick();
  assert.deepEqual([y.ticket.status, y.folgen.length, y.links], ['Done', 1, ['PROJ-1-PROJ-100']]);
  assert.match(y.folgen[0].text, /^Gehört zu PROJ-1 \(PR .*\)\. Ersetzt PROJ-90: Die Liste hat sich geändert\.\n/);
  const leer = bau(t, { z: { inbetriebnahme: [SCHRITT] } });
  leer.melde({ inbetriebnahme: [] });
  await leer.tick();
  assert.deepEqual(leer.z().inbetriebnahme, []);
  // Ein ungültiges neues Feld zählt nicht als „fehlt“: sonst gälte die alte Liste, und neue Schritte gingen verloren. Auch danach gilt sie nicht
  // wieder: Fehlt das Feld nach der Rückfrage, hält das Ticket, und von Hand auf „In Review“ wird es nicht „Done“.
  for (const liste of [[SCHRITT], []]) {
    const k = bau(t, { z: { inbetriebnahme: liste } });
    k.melde({ inbetriebnahme: [{ was: 'Neuer Schritt ohne Beleg', wer: 'mensch' }] });
    await k.tick();
    assert.deepEqual([k.ticket.status, k.z().phase, k.z().inbetriebnahme, k.laeufe().includes('inbetriebnahme-gefragt 1')], ['In Progress', 'bau', undefined, true]);
    assert.ok(k.datei('auftrag')!.startsWith('In deinem Ergebnis fehlt das Feld `inbetriebnahme`'));
    rmSync(join(k.zustand, 'auftrag'));
    k.zeile('start y nacharbeit');
    k.zeile('ende ok 0 0');
    k.melde({ text: 'ohne Feld' });
    await k.tick();
    assert.equal(k.ticket.status, 'Blocked');
    assert.ok(!k.rufe.some((r) => r.startsWith('gh pr merge')));
    Object.assign(k.pr, { state: 'MERGED', mergedAt: new Date().toISOString(), mergeCommit: { oid: 'abc' } });
    k.ticket.status = 'In Review';
    await k.tick();
    assert.deepEqual([k.ticket.status, k.setzt.includes('Done')], ['Blocked', false]);
  }
});

test('Konfiguration: tracker.offen optional, Text und keiner der anderen Status', () => {
  const mit = (z: string) => pruefeWorkflowText(WORKFLOW.replace('abgebrochen = "Canceled"', `abgebrochen = "Canceled"\n${z}`)).e.tracker;
  assert.equal('offen' in mit(''), false);
  assert.equal((mit('offen = "Open"') as { offen?: string }).offen, 'Open');
  for (const x of ['""', '5', '"Ready"', '"Done"']) assert.throws(() => mit(`offen = ${x}`), /tracker\.offen fehlt oder ist ungültig/, x);
  assert.equal('offen' in TRACKER, false);
});

// Mit GitHub-Tracker und session_benutzer (test/als-ich.ts): echter Tracker mit nachgebautem gh, echter Klon.
const bwrapDa = (() => { try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
test('GitHub: Rückfrage vor dem Import; danach ein Issue mit Verweis #<n>, Original geschlossen', { skip: brauche('bwrap fehlt', bwrapDa) }, async (t) => {
  for (const m of ['log', 'error'] as const) t.mock.method(console, m, () => {});
  const { w, e: basis } = await weltAlsIch(t);
  const id = 'GH-1';
  const workflow = join(w, 'WORKFLOW.md');
  writeFileSync(workflow, WORKFLOW.replace(/^(?:freigebbare_workflows|testdb|testdb_ab|stoppzonen_datei) = .*\n/gm, '')
    .replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "nobody"\nagent_bereich = "${basis.agent_bereich}"`)
    .replace(/^min_frei_gb = .*$/m, 'min_frei_gb = 0.001').replace(/^repo = .*$/m, `repo = "${basis.repo}"`).replace(/^worktrees = .*$/m, `worktrees = "${basis.worktrees}"`)
    .replace(/^freigabe_logins = .*$/m, 'freigabe_logins = ["dashboard"]').replace('aktiv = true', 'aktiv = false')
    .replace(/^\[tracker\]\n[\s\S]*?(?=^\[zweitmeinung\])/m, '[tracker]\ntyp = "github"\nrepo = "x/repo"\nbot_logins = ["dirigent"]\nbereit = "Ready"\nlaeuft = "In Progress"\nreview = "In Review"\nblockiert = "Blocked"\nfertig = "Done"\nabgebrochen = "Canceled"\n'));
  const { e } = pruefeWorkflowText(readFileSync(workflow, 'utf8'));
  if (e.tracker.typ !== 'github') return assert.fail();
  const lk = lokalKonfig(e.tracker, e.worktrees);
  mkdirSync(join(e.worktrees, '.dirigent', 'github'), { recursive: true });
  bearbeiteTickets(lk, () => ({ liste: [{ id, titel: 'Bericht', beschreibung: '', agent: 'auto' }], ergebnis: null }));
  haengeAn(lk, id, { status: 'In Progress' });
  const klonE = { ...e, als_benutzer: basis.als_benutzer };
  await richteEin(klonE, id, false, alsIch);
  const { ablage, zustand } = pfade(klonE, id);
  schreibeZustand(join(zustand, 'zustand.json'), { ...neuerZustand(), phase: 'bau', plan: { n: 1, hash: 'h', dateien: ['a'], zweit: '2-zweitmeinung.md' } });
  writeFileSync(join(zustand, '2-zweitmeinung.md.gesendet'), 'ok');
  writeFileSync(join(ablage, 'ergebnis.json'), '{"ergebnis":"review","text":"fertig"}');
  const spiegel: string[][] = [];
  const yt = githubTracker(e.tracker, e.worktrees, { gh: async (a) => { spiegel.push(a); return '{"number":12}'; } });
  const gh: string[] = [];
  const tick = () => dirigent({ yt, workflow, link: yt.link, scopes: () => [], ghPauseMs: 0, ramGb: () => 0, wegA: alsIch, claude: ['/bin/false'], git: async () => '',
    gh: async (a) => { gh.push(a.join(' ')); return JSON.stringify({ state: 'MERGED', url: PR, mergedAt: new Date().toISOString(), mergeCommit: { oid: 'abc' } }); } }).tick();
  await tick();
  assert.deepEqual([(await yt.staende([id]))[0].status, gh], ['In Progress', []]);
  const auftrag = readFileSync(join(zustand, 'auftrag'), 'utf8');
  assert.ok(auftrag.startsWith('In deinem Ergebnis fehlt') && !auftrag.includes('"pr"'), auftrag);

  schreibeZustand(join(zustand, 'zustand.json'), { ...neuerZustand(), phase: 'review', pr: PR, plan: { n: 1, hash: 'h', dateien: ['a'], zweit: '2-zweitmeinung.md' }, inbetriebnahme: [SCHRITT] });
  haengeAn(lk, id, { status: 'In Review' });
  spiegel.length = 0;
  await tick();
  assert.equal((await yt.staende([id]))[0].status, 'Done');
  assert.deepEqual(spiegel.map((a) => a.slice(1, 4).join(' ')), ['-X POST repos/x/repo/issues', '-X POST repos/x/repo/issues/1/comments', '-X PATCH repos/x/repo/issues/1']);
  assert.match(spiegel[0][7], /^body=Gehört zu #1 \(PR /);
  assert.match(spiegel[1][5], /Inbetriebnahme offen: GH-12 \(https:\/\/github\.com\/x\/repo\/issues\/12\)/);
  assert.deepEqual(await yt.kandidaten(), []);
});
