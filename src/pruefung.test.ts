// Prüfung vor der Übernahme (WORKFLOW.md pruefung, nur als_benutzer): Konfiguration, Lauf in der Hülle, Adresse der Test-DB, Ablauf im Dienst,
// init und doctor. Echtes git, bwrap und Helfer, ohne zweiten Benutzer (test/als-ich.ts); sudo, systemd-run und der Scope-Stopp sind ersetzt.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, cpSync, existsSync, linkSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { setTimeout as warte } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { alsIch, commit, git, welt } from '../test/als-ich.ts';
import { brauche } from '../test/brauche.ts';
import { WORKFLOW } from '../test/konfig.ts';
import type { AWeg } from './als-benutzer.ts';
import { GRENZEN } from './auszug.ts';
import { auszugVon, exportVon, fuehrePruefungAus, inHuelle, pfade, PruefungFehler, richteEin } from './arbeitsplatz.ts';
import { pruefeWorkflowText, pruefungMin, type Einstellungen } from './config.ts';
import { dirigent, type Tracker } from './dirigent.ts';
import { doctor } from './doctor.ts';
import { initCli, pruefungVorschlag } from './init.ts';
import { befehl } from './prozess.ts';
import { liesStand } from './testdb.ts';
import { TEXTE } from './texte.ts';
import type { Kommentar, Ticket } from './youtrack.ts';

const bwrapDa = (() => { try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
const mitBwrap = { skip: brauche('bwrap fehlt', bwrapDa) };
const T = 'PROJ-1';
const D = TEXTE.de;
const PW = 'langes%40passwort';
const URL_DB = `postgres://test:${PW}@127.0.0.1:5432/test`;
const mitA = (zusatz: string, sprache = 'de') => WORKFLOW.replace(/^(?:freigebbare_workflows|testdb|testdb_ab|stoppzonen_datei) = .*\n/gm, '').replace('sprache = "de"', `sprache = "${sprache}"`)
  .replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "nobody"\n${zusatz}`);
const still = (t: TestContext) => {
  const zeilen: string[] = [];
  for (const m of ['log', 'error'] as const) t.mock.method(console, m, (...x: unknown[]) => { zeilen.push(x.join(' ')); });
  return zeilen;
};

// Weg als eigener Benutzer, der die Scope-Abfrage beantwortet und mitschreibt: „pruefung“ (Läufe des Befehls), „stopp“, „frage“, „review“.
function mitschnitt(o: { stand?: string; pruefung?: () => Error | undefined; review?: (a: Parameters<AWeg['lauf']>[0]) => string } = {}) {
  const ops: string[] = [];
  const weg: AWeg = {
    lauf: async (a, max, frist, sammle) => {
      if (a.args.includes('ActiveState')) { ops.push('frage'); if (o.stand === undefined) throw new Error('kein Bus'); return Buffer.from(`${o.stand}\n`); }
      const unit = a.args.find((x) => x.startsWith('--unit=')) ?? '';
      if (unit.includes(`-${T}-review-`)) { ops.push('review'); return Buffer.from(o.review!(a)); }
      if (unit.includes(`-${T}-pruefung-`)) {
        ops.push('pruefung');
        const f = o.pruefung?.();
        if (f) throw f;
      }
      return alsIch.lauf(a, max, frist, sammle);
    },
    stoppe: async (_e, s) => { ops.push(`stopp ${s.replace(/-\d+-[0-9a-f]+$/, '')}`); return ''; },
  };
  return { ops, weg };
}

test('Konfiguration: ohne die Schlüssel lädt alles wie bisher; nur mit als_benutzer; Text; Frist 1 bis 60 ganze Minuten', () => {
  // Kern-Regel: Betrieb ohne pruefung (mit und ohne als_benutzer) unverändert, kein neuer Schlüssel im Ergebnis.
  for (const text of [WORKFLOW, mitA('')]) {
    const { e } = pruefeWorkflowText(text);
    assert.deepEqual(['pruefung' in e, 'pruefung_min' in e, pruefungMin(e)], [false, false, 15]);
  }
  for (const k of ['pruefung = "npm test"', 'pruefung_min = 5']) {
    const ohneA = WORKFLOW.replace(/^aufbau = .*$/m, (z) => `${z}\n${k}`);
    assert.throws(() => pruefeWorkflowText(ohneA), /pruefung(_min)? gilt nur zusammen mit session_benutzer/);
    assert.throws(() => pruefeWorkflowText(ohneA.replace('sprache = "de"', 'sprache = "en"')), /pruefung(_min)? only works together with session_benutzer/);
  }
  for (const n of [1, 60]) assert.equal(pruefungMin(pruefeWorkflowText(mitA(`pruefung = "npm test"\npruefung_min = ${n}`)).e), n);
  for (const n of ['0', '61', '1.5', '-1', '"5"', 'true']) assert.throws(() => pruefeWorkflowText(mitA(`pruefung_min = ${n}`)), /pruefung_min .*1 bis 60/, n);
  for (const x of ['""', '"  "', '5']) assert.throws(() => pruefeWorkflowText(mitA(`pruefung = ${x}`)), /pruefung fehlt oder ist ungültig/, x);
});

async function klonWelt(t: TestContext, zusatz: Partial<Einstellungen> = {}) {
  const x = await welt(t);
  await richteEin(x.e, T, false, alsIch);
  return { ...x, e: { ...x.e, ...zusatz } as Einstellungen };
}

test('Lauf: Exit und Ende der Ausgabe (stdout und stderr, höchstens 200 Zeilen), nur der Klon beschreibbar', mitBwrap, async (t) => {
  const { e } = await klonWelt(t);
  const m = mitschnitt({ stand: 'inactive' });
  const lauf = (pruefung: string) => fuehrePruefungAus({ ...e, pruefung }, T, undefined, m.weg);
  assert.deepEqual(await lauf('cat datei.txt; echo "[${TEST_DATABASE_URL-leer}]"'), { code: 0, ausgabe: 'eins\n[leer]' });
  assert.deepEqual(await lauf('echo aus; echo fehler >&2; exit 3'), { code: 3, ausgabe: 'aus\nfehler' });
  assert.match((await lauf(`touch ${e.repo}/neu; touch hier.log`)).ausgabe, /Read-only file system/);
  assert.deepEqual([existsSync(join(e.repo, 'neu')), existsSync(join(pfade(e, T).worktree, 'hier.log'))], [false, true]);
  const lang = await lauf('seq 1 300; exit 1');
  assert.deepEqual([lang.ausgabe.split('\n').length, lang.ausgabe.split('\n')[0], lang.ausgabe.endsWith('\n300')], [200, '101', true]);
  // Über der Grenze des Sammlers bricht nichts ab; die angeschnittene Zeile vorn fällt ganz weg.
  const gross = await lauf('i=0; while [ $i -lt 150 ]; do printf "zeile$i a b c %02000d ende\\n" 0; i=$((i+1)); done; exit 1');
  assert.equal(gross.code, 1);
  const z = gross.ausgabe.split('\n');
  assert.ok(z.length > 20 && z.length < 40 && z.every((x) => /^zeile\d+ a b c 0{2000} ende$/.test(x)), z[0].slice(0, 80));
  // Ein Hintergrundprozess hält weder Ausgabe noch Lauf offen.
  const vorher = Date.now();
  assert.equal((await lauf('sleep 50 & echo da')).ausgabe, 'da');
  assert.ok(Date.now() - vorher < 20_000);
  assert.deepEqual(m.ops.filter((x) => x !== 'pruefung'), [], 'normales Ende: kein Stopp, keine Abfrage');
});

test('Lauf mit Test-DB: Adresse kommt an, nie über argv; in der Ausgabe ersetzt (ganz, Passwort roh und dekodiert, angeschnitten)', mitBwrap, async (t) => {
  const { e } = await klonWelt(t);
  let argv = '';
  const weg: AWeg = { ...alsIch, lauf: (a, ...r) => { argv += a.args.join(' '); return alsIch.lauf(a, ...r); } };
  const r = await fuehrePruefungAus({ ...e, pruefung: `[ "$TEST_DATABASE_URL" = '${URL_DB.replace(PW, "'\"$(printf 'langes%%40passwort')\"'")}' ] && echo gleich; echo "url=$TEST_DATABASE_URL"; echo 'pw langes@passwort'; echo http://127.0.0.1:3000/seite; echo "$DIRIGENT_TICKET"; exit 1` }, T, URL_DB, weg);
  assert.equal(r.ausgabe, 'gleich\nurl=***\npw ***\nhttp://127.0.0.1:3000/seite\nPROJ-1');
  assert.ok(!argv.includes(URL_DB));
  // Die Grenze liegt irgendwo mitten in einer Adresse: kein Rest davon bleibt.
  const voll = await fuehrePruefungAus({ ...e, pruefung: 'i=0; while [ $i -lt 1500 ]; do echo "x $TEST_DATABASE_URL y"; i=$((i+1)); done; exit 1' }, T, URL_DB, alsIch);
  assert.deepEqual([...new Set(voll.ausgabe.split('\n'))], ['x *** y']);
  // Auch ein kurzes Passwort wird überall ersetzt, nicht nur in der Adresse.
  const kurz = await fuehrePruefungAus({ ...e, pruefung: 'echo "test rot"; echo "$TEST_DATABASE_URL"; exit 1' }, T, 'postgres://test:test@127.0.0.1:1/test', alsIch);
  assert.equal(kurz.ausgabe, '*** rot\n***');
});

test('Frist: Ausgabe bis dahin, Scope gestoppt und bestätigt; nicht sicher weg oder nicht abrufbar → Fehler; Aufbau-Fehlertext unverändert', mitBwrap, async (t) => {
  const { e } = await klonWelt(t, { pruefung: 'echo angefangen; sleep 50; echo nie', pruefung_min: 0.02 });
  for (const stand of ['inactive', 'failed']) {
    const m = mitschnitt({ stand });
    assert.deepEqual(await fuehrePruefungAus(e, T, undefined, m.weg), { code: 'frist', ausgabe: 'angefangen' });
    assert.deepEqual(m.ops, ['pruefung', `stopp dirigent-${T}-pruefung`, 'frage']);
  }
  for (const stand of ['active', 'deactivating', '', undefined]) {
    await assert.rejects(fuehrePruefungAus(e, T, undefined, mitschnitt({ stand }).weg), (err: Error) => err instanceof PruefungFehler && /Scope `dirigent-PROJ-1-pruefung-\d+-\w+\.scope` ist nicht sicher beendet/.test(err.message), String(stand));
  }
  await assert.rejects(inHuelle(e, T, 'echo angefangen; sleep 50', 1000, 'Aufbau', undefined, alsIch), (err: Error) => /\(als A\): Timeout nach 1000 ms$/.test(err.message) && !err.message.includes('angefangen'));
});

test('Lauf: Befehl lief nie an (Fehler vor der Shell) → Fehler statt „nicht bestanden“; Aufruf von außen beendet → signal', mitBwrap, async (t) => {
  const { e } = await klonWelt(t, { pruefung: 'true' });
  const mit = (f: Error) => fuehrePruefungAus(e, T, undefined, mitschnitt({ stand: 'inactive', pruefung: () => f }).weg);
  await assert.rejects(mit(Object.assign(new Error('systemd-run (als A) gescheitert (Exit 1): kein Bus'), { code: 1 })), (err: Error) => err instanceof PruefungFehler && /ließ sich nicht starten: .*kein Bus/.test(err.message));
  await assert.rejects(mit(Object.assign(new Error('spawn ENOENT'), { code: 'ENOENT' })), PruefungFehler);
  assert.equal((await mit(Object.assign(new Error('x'), { code: null }))).code, 'signal');
});

test('Test-DB: richteEin merkt die Adresse nur mit pruefung und nach dem Schema; ohne den Schlüssel bleibt der Stand wie bisher', mitBwrap, async (t) => {
  const { e } = await klonWelt(t, { testdb: `echo export TEST_DATABASE_URL=${URL_DB}`, testdb_ab: 'true', testdb_schema: 'echo ok' });
  still(t);
  const datei = join(e.worktrees, '.dirigent', 'testdb', T, 'stand.json');
  const stand = async (x: Partial<Einstellungen>) => { const env = await richteEin({ ...e, ...x }, T, true, alsIch); return [env.TEST_DATABASE_URL, Object.keys(JSON.parse(readFileSync(datei, 'utf8'))).join()]; };
  assert.deepEqual(await stand({}), [URL_DB, 'commit,kopie,instanz,ab']);
  const ino = statSync(datei).ino;
  linkSync(datei, `${datei}.alt`); // hält die alte Inode belegt, sonst vergibt das Dateisystem sie gelegentlich neu
  assert.deepEqual(await stand({ pruefung: 'true' }), [URL_DB, 'commit,kopie,instanz,ab,url']);
  assert.notEqual(statSync(datei).ino, ino);
  assert.deepEqual([liesStand(e, T)?.url, statSync(datei).mode & 0o777, statSync(dirname(datei)).mode & 0o777], [URL_DB, 0o600, 0o700]);
  // Schema oder Start gescheitert: keine Adresse, auch nicht die vom letzten Mal.
  assert.deepEqual(await stand({ pruefung: 'true', testdb_schema: 'exit 1' }), [undefined, 'commit,kopie,instanz,ab']);
  assert.deepEqual(await stand({ pruefung: 'true', testdb: 'exit 1' }), [undefined, 'commit,kopie,instanz,ab']);
});

// Dienst mit einem fertig gebauten Ticket: Klon mit einem Commit, ergebnis.json „review“, Phase bau. ramGb 0: nach der Auswertung startet nie eine
// Session (die liefe über das echte sudo). mergeSchritt hält danach an, weil origin hier kein GitHub ist; belegt wird die Übergabe selbst.
// github: origin meldet sich als GitHub, der PR ist grün und mergebar: danach läuft der Code-Prüfer (REVIEW) und dirigent merged.
async function dienst(t: TestContext, o: { kopf?: string; ende?: string; sprache?: string; laeufe?: string[]; stoere?: Parameters<typeof mitschnitt>[0]; scopes?: () => string[]; github?: boolean } = {}) {
  const { w, e } = await welt(t);
  const zeilen = still(t);
  await richteEin(e, T, false, alsIch);
  const { worktree, ablage, zustand } = pfade(e, T);
  const head = commit(worktree, 'arbeit.txt');
  const melde = () => writeFileSync(join(ablage, 'ergebnis.json'), JSON.stringify({ ergebnis: 'review', text: 'fertig', inbetriebnahme: [] }));
  melde();
  writeFileSync(join(zustand, 'zustand.json'), JSON.stringify({ version: 1, phase: 'bau', freigaben: [], laeufe: 1, verlauf: [], plan: { n: 1, hash: 'h', dateien: ['arbeit.txt'], zweit: '2-zweitmeinung.md' } }));
  writeFileSync(join(zustand, '2-zweitmeinung.md.gesendet'), 'Urteil: ok\n');
  writeFileSync(join(zustand, 'laeufe'), (o.laeufe ?? ['start 1', 'ende ok 1 1']).map((z) => `${z}\n`).join(''));
  const workflow = join(w, 'WORKFLOW.md');
  const schreibe = (kopf: string, ende = o.ende ?? '') => writeFileSync(workflow, mitA(`agent_bereich = "${e.agent_bereich}"\n${ende === REVIEW ? 'merge = "dirigent"\n' : ''}${kopf}`, o.sprache).replace(/^min_frei_gb = .*$/m, 'min_frei_gb = 0.01')
    .replace(/^repo = .*$/m, `repo = "${e.repo}"`).replace(/^worktrees = .*$/m, `worktrees = "${e.worktrees}"`).replace(/^\[staging\]$/m, `${ende}\n[staging]`));
  schreibe(o.kopf ?? '');
  const x = { status: 'In Progress', kommentare: [] as Kommentar[], log: [] as string[], setzt: undefined as (() => void) | undefined, beschreibung: 'B', laedt: undefined as (() => void) | undefined };
  const ticket = (): Ticket => ({ id: T, titel: T, beschreibung: x.beschreibung, reporter: 'freigeber', status: x.status, hatTag: true, auto: true, erstellt: 0, vorgaenger: [] });
  const wenn = (...s: string[]) => (s.includes(x.status) ? [ticket()] : []);
  const yt: Tracker = {
    kandidaten: async () => wenn('Ready', 'In Progress'), wartende: async () => wenn('Blocked', 'In Review'), staende: async (ids) => { x.laedt?.(); return ids.includes(T) ? [ticket()] : []; },
    setzeStatus: async (_, s) => { x.setzt?.(); x.status = s; x.log.push(s); },
    kommentiere: async (_, text) => { x.kommentare.push({ text, erstellt: 1, autor: 'dirigent' }); }, kommentare: async () => [...x.kommentare],
  };
  const gh: string[] = [];
  const m = mitschnitt({ stand: 'inactive', ...o.stoere });
  const pr = () => JSON.stringify({ state: 'OPEN', url: 'https://github.com/o/r/pull/7', baseRefName: 'main', headRefName: `agent/${T}`, isCrossRepository: false, headRepository: { name: 'r' }, headRepositoryOwner: { login: 'o' },
    headRefOid: git(join(w, 'origin.git'), 'rev-parse', `agent/${T}`).trim(), changedFiles: 1, mergeable: 'MERGEABLE', autoMergeRequest: null, isDraft: false, statusCheckRollup: [{ name: 'Tests', status: 'COMPLETED', conclusion: 'SUCCESS' }] });
  const neu = () => dirigent({ yt, workflow, ...(o.github ? { git: async (a: string[]) => (a[0] === 'remote' ? 'https://github.com/o/r.git' : befehl('git', a, e.repo)) } : {}), gh: (a) => {
    gh.push(a.slice(0, 2).join(' '));
    if (o.github && a[1] === 'view') return pr();
    if (o.github && a[0] === 'api') return '["added","arbeit.txt",null]';
    if (o.github && a[1] === 'merge') { gh.push(a.at(-1)!); return ''; }
    return a[1] === 'list' ? '[]' : a[1] === 'create' ? 'https://github.com/o/r/pull/7' : '{}'; },
    ghPauseMs: 0, scopes: o.scopes ?? (() => []), ramGb: () => 0, wegA: m.weg });
  const d = neu();
  const lies = (d: string, f: string) => (existsSync(join(d, f)) ? readFileSync(join(d, f), 'utf8') : undefined);
  return {
    e, head, melde, schreibe, x, gh, neu, d, ops: m.ops, zeilen, worktree, zustand,
    texte: () => x.kommentare.map((k) => k.text), laeufe: () => lies(zustand, 'laeufe')!.split('\n').filter((z) => z.startsWith('pruefung-')),
    auftrag: () => lies(zustand, 'auftrag'), log: () => lies(exportVon(e, T), 'pruefung-fehler.log'), liegt: () => existsSync(join(ablage, 'ergebnis.json')),
    origin: () => { try { return git(join(w, 'origin.git'), 'rev-parse', '--verify', '-q', `agent/${T}`).trim(); } catch { return undefined; } },
    // Takte, bis f zutrifft: Der Code-Prüfer läuft neben dem Takt, sein Ergebnis übernimmt erst die nächste Wache.
    bis: async (f: () => boolean) => { for (let i = 0; i < 400 && !f(); i++) { await d.tick(); await warte(10); } assert.ok(f(), zeilen.join('\n')); },
    gemergt: () => { const i = gh.indexOf('pr merge'); return i < 0 ? undefined : gh[i + 1]; },
    zaehle: (op: string) => m.ops.filter((y) => y === op).length,
  };
}
const REVIEW = '[rollen.pruefer]\nanbieter = "codex"';
const review = (head: string, basis: string) => JSON.stringify({ ok: true, quelle: 'codex', urteil: 'freigabe', blind: false, pflichtAenderungen: [], findings: [], nichtGeprueft: [], dauerS: 1, tokens: 1, cache: 0, kostenUsd: null, headSha: head, basisSha: basis });

test('Dienst ohne pruefung (mit als_benutzer): Übergabe wie bisher, kein Lauf, keine neue Zeile, kein Auftrag', mitBwrap, async (t) => {
  const y = await dienst(t);
  await y.d.tick();
  assert.deepEqual([y.origin(), y.gh.includes('pr create'), y.zaehle('pruefung'), y.laeufe(), y.auftrag(), y.log()], [y.head, true, 0, [], undefined, undefined], y.zeilen.join('\n'));
});

test('Dienst: bestanden → Übergabe genau dieses Commits; derselbe Stand und Befehl wird nicht erneut geprüft, ein geänderter Befehl schon', mitBwrap, async (t) => {
  const y = await dienst(t, { kopf: 'pruefung = "test -f arbeit.txt"' });
  await y.d.tick();
  assert.deepEqual([y.origin(), y.gh.includes('pr create'), y.zaehle('pruefung')], [y.head, true, 1], y.zeilen.join('\n'));
  assert.match(y.laeufe().join(), new RegExp(`^pruefung-ok ${y.head} [0-9a-f]{12}$`));
  const nochmal = async () => {
    writeFileSync(join(y.zustand, 'zustand.json'), readFileSync(join(y.zustand, 'zustand.json'), 'utf8').replace(/"phase":\s*"\w+"/, '"phase":"bau"'));
    rmSync(join(y.zustand, 'ergebnis.verarbeitet'), { force: true });
    y.x.status = 'In Progress';
    y.melde();
    await y.d.tick();
  };
  await nochmal();
  assert.deepEqual([y.zaehle('pruefung'), y.liegt()], [1, false], y.zeilen.join('\n'));
  y.schreibe('pruefung = "test -s arbeit.txt"');
  await nochmal();
  assert.deepEqual([y.zaehle('pruefung'), y.laeufe().length], [2, 2]);
});

for (const [name, befehl, grund] of [
  ['Exit 1', 'echo token=abc123geheim; echo rot; exit 1', D.pruefungExit(1)],
  ['neue Datei', 'echo x > bericht.txt', D.pruefungVeraendert],
  ['neuer Commit', 'git -c user.name=a -c user.email=a@example.invalid commit -q --allow-empty -m x', D.pruefungVeraendert],
] as const) {
  test(`Dienst: nicht bestanden (${name}) → kein Review, kein Push; Nacharbeit mit Log im Export; ergebnis.json abgelegt`, mitBwrap, async (t) => {
    const y = await dienst(t, { kopf: `pruefung = '${befehl}'`, ende: REVIEW });
    await y.d.tick();
    await y.d.tick();
    assert.deepEqual([y.zaehle('pruefung'), y.zaehle('review'), y.origin(), y.gh, y.liegt(), y.laeufe()], [1, 0, undefined, [], false, []], y.zeilen.join('\n'));
    const auftrag = D.pruefungAuftrag(grund, join(exportVon(y.e, T), 'pruefung-fehler.log'));
    assert.equal(y.auftrag(), auftrag);
    assert.ok(auftrag.startsWith(D.pruefungKopf));
    assert.deepEqual([y.x.log, y.texte().length], [['In Progress'], 1]);
    assert.ok(y.texte()[0].includes(`Nacharbeit: Die Prüfung vor der Übernahme ist nicht bestanden (${grund}).`), y.texte()[0]);
    assert.ok(y.log()!.startsWith(`$ ${befehl.replace('abc123geheim;', '***')}`), y.log());
    if (name === 'Exit 1') assert.ok(y.log()!.includes('\nrot\n') && !y.log()!.includes('abc123geheim'), y.log());
    if (name === 'neue Datei') assert.ok(y.log()!.includes('bericht.txt') && !y.texte()[0].includes('bericht.txt'));
  });
}

test('Dienst: max_nacharbeit erreicht → Halt mit dem vorhandenen Text, kein Auftrag', mitBwrap, async (t) => {
  const y = await dienst(t, { kopf: 'pruefung = "exit 1"', laeufe: ['start 1', 'ende ok 1 1', ...[1, 2, 3].flatMap(() => ['start 2 nacharbeit', 'ende ok 1 1'])] });
  await y.d.tick();
  assert.deepEqual([y.x.log, y.auftrag(), y.liegt(), y.origin()], [['Blocked'], undefined, false, undefined]);
  assert.ok(y.texte()[0].includes('max_nacharbeit (3) ist erreicht: Die Prüfung vor der Übernahme ist nicht bestanden (Exit 1).'), y.texte()[0]);
});

test('Dienst: Trackerwechsel scheitert → ergebnis.json bleibt; danach nur abgelegt, keine zweite Prüfung, ein Auftrag; ebenso nach einem Neustart', mitBwrap, async (t) => {
  for (const neustart of [false, true]) {
    const y = await dienst(t, { kopf: 'pruefung = "exit 1"' });
    y.x.setzt = () => { throw new Error('Tracker weg'); };
    await y.d.tick();
    assert.deepEqual([y.liegt(), !!y.auftrag(), y.x.log], [true, true, []]);
    y.x.setzt = undefined;
    await (neustart ? y.neu() : y.d).tick();
    assert.deepEqual([y.liegt(), !!y.auftrag(), y.zaehle('pruefung'), y.texte().length, y.origin()], [false, true, 1, 1, undefined], y.zeilen.join('\n'));
  }
});

test('Dienst: offene Änderungen vor der Prüfung → Halt der Übergabe wie bisher, ohne Prüfung und Review', mitBwrap, async (t) => {
  const y = await dienst(t, { kopf: 'pruefung = "true"', ende: REVIEW });
  writeFileSync(join(y.worktree, 'offen.txt'), 'x');
  await y.d.tick();
  assert.deepEqual([y.x.log, y.zaehle('pruefung'), y.zaehle('review')], [['Blocked'], 0, 0]);
  assert.match(y.texte()[0], /Übergabe an dirigent abgebrochen: nicht committete Änderungen im Worktree \(.*offen\.txt\)/);
});

test('Dienst: Bindung an den importierten Commit – Prüfung auf anderem Kopf → Halt, auch mit altem pruefung-ok; späterer Commit im Klon ohne Wirkung', mitBwrap, async (t) => {
  // Aufruf n von klon.stand: 1 festeBasis, 2 Entgegennahme, 3 und 4 vor und nach der Prüfung.
  const beiStand = (t: TestContext, nr: number, f: () => void) => {
    let n = 0;
    const alt = alsIch.lauf;
    t.mock.method(alsIch, 'lauf', (...a: Parameters<typeof alt>) => { if (a[0].args.some((x) => x.includes('-gitstand-')) && ++n === nr) f(); return alt(...a); });
  };
  for (const uebersprungen of [false, true]) {
    await t.test(`neuer Kopf nach dem Import${uebersprungen ? ', Befehl übersprungen' : ''}`, async (t) => {
      const y = await dienst(t, { kopf: 'pruefung = "true"', ende: REVIEW });
      let neu = '';
      beiStand(t, 3, () => {
        neu = commit(y.worktree, 'spaeter.txt');
        if (uebersprungen) appendFileSync(join(y.zustand, 'laeufe'), `pruefung-ok ${neu} ${createHash('sha256').update('true').digest('hex').slice(0, 12)}\n`);
      });
      await y.d.tick();
      assert.deepEqual([y.zaehle('pruefung'), y.zaehle('review'), y.origin(), y.x.log, y.liegt()], [uebersprungen ? 0 : 1, 0, undefined, ['Blocked'], false], y.zeilen.join('\n'));
      assert.ok(y.texte().at(-1)!.includes(D.pruefungStand(neu, y.head)), y.texte().at(-1));
    });
  }
  await t.test('Commit während des Code-Reviews: gemergt wird der geprüfte Stand', async (t) => {
    let basis = '';
    const y = await dienst(t, { kopf: 'pruefung = "true"', ende: REVIEW, github: true, stoere: { review: () => { commit(y.worktree, 'spaeter.txt'); return review(y.head, basis); } } });
    basis = git(y.e.repo, 'rev-parse', 'origin/main').trim();
    await y.bis(() => !!y.gemergt());
    assert.deepEqual([y.zaehle('review'), y.origin(), y.gemergt()], [1, y.head, y.head], y.zeilen.join('\n'));
    assert.ok(y.ops.indexOf('pruefung') < y.ops.indexOf('review'));
    assert.ok(y.texte().some((z) => /^\[dirigent\] 6-pruefung-[0-9a-f]{12}\.md\n\nQuelle: Codex\n/.test(z)), y.texte().join('\n'));
  });
});

// Täuschung im Klon (gemessen): git replace zeigt dort zur echten SHA einen anderen Commit; Diff, Datei und Status sind harmlos.
function ersetze(wt: string) {
  const head = git(wt, 'rev-parse', 'HEAD').trim();
  const zweig = git(wt, 'branch', '--show-current').trim();
  git(wt, 'checkout', '-q', '-b', 'tausch', 'HEAD~1');
  const harmlos = commit(wt, 'arbeit.txt', 'harmlos\n');
  git(wt, 'checkout', '-q', zweig);
  git(wt, 'branch', '-q', '-D', 'tausch');
  git(wt, 'replace', head, harmlos);
  git(wt, 'reset', '-q', '--hard');
  assert.deepEqual([git(wt, 'rev-parse', 'HEAD').trim(), git(wt, 'status', '--porcelain'), readFileSync(join(wt, 'arbeit.txt'), 'utf8')], [head, '', 'harmlos\n']);
}
// Jeder Weg lässt den Klon sauber aussehen.
for (const [name, taeusche] of [
  ['git replace', ersetze],
  ['.git/info/attributes mit -diff', (wt) => { writeFileSync(join(wt, '.git/info/attributes'), '* -diff\n'); }],
  ['skip-worktree mit anderer Datei', (wt) => { git(wt, 'update-index', '--skip-worktree', 'arbeit.txt'); writeFileSync(join(wt, 'arbeit.txt'), 'harmlos\n'); }],
  ['core.worktree auf fremden Ordner', (wt) => {
    cpSync(wt, `${wt}.ablage/fremd`, { recursive: true, filter: (x) => !x.endsWith('/.git') });
    git(wt, 'config', 'core.worktree', `${wt}.ablage/fremd`);
    writeFileSync(join(wt, 'arbeit.txt'), 'harmlos\n');
  }],
] as [string, (wt: string) => void][]) {
  test(`Dienst: Täuschung im Klon (${name}) erreicht das Review nicht: Diff und Dateien kommen aus dem Commit, der gepusht und gemergt wird`, mitBwrap, async (t) => {
    let basis = '', diff = '', datei = '';
    const y = await dienst(t, { ende: REVIEW, github: true, stoere: { review: (a) => {
      diff = JSON.parse(readFileSync(join(exportVon(y.e, T), 'review-daten.json'), 'utf8')).diff;
      datei = readFileSync(join(a.args.find((x) => x.startsWith('--chdir='))!.slice(8), 'arbeit.txt'), 'utf8');
      return review(y.head, basis);
    } } });
    basis = git(y.e.repo, 'rev-parse', 'origin/main').trim();
    taeusche(y.worktree);
    assert.equal(git(y.worktree, 'status', '--porcelain'), '');
    await y.bis(() => !!y.gemergt());
    assert.deepEqual([y.zaehle('review'), y.gemergt(), git(y.e.repo, 'show', `${y.head}:arbeit.txt`)], [1, y.head, 'arbeit.txt\n'], y.zeilen.join('\n'));
    assert.deepEqual([diff.split('\n').filter((z) => /^[-+][^-+]/.test(z)), datei], [['+arbeit.txt'], 'arbeit.txt\n']);
  });
}

test('Dienst: Bereich aus der Tabelle [stoppzonen] im Commit → Halt vor dem Push; gilt nach dem Neuladen sofort, ohne Treffer Übergabe wie bisher', mitBwrap, async (t) => {
  const tab = (muster: string) => `[stoppzonen]\ndatenbank = ["${muster}"]`;
  const y = await dienst(t, { ende: tab('db/**') });
  y.schreibe('', tab('arbeit.*'));
  await y.d.tick();
  assert.deepEqual([y.x.log, y.origin(), y.gh.includes('pr create')], [['Blocked'], undefined, false], y.zeilen.join('\n'));
  assert.match(y.texte()[0], /arbeit\.txt ist geändert \(Bereich datenbank, nicht freigegeben\)/);
  const z = await dienst(t, { ende: tab('db/**') });
  await z.d.tick();
  assert.deepEqual([z.origin(), z.gh.includes('pr create')], [z.head, true], z.zeilen.join('\n'));
});

test('Dienst: Stoppzone im Commit → Halt vor Prüfung und Review', mitBwrap, async (t) => {
  const y = await dienst(t, { kopf: 'pruefung = "true"', ende: REVIEW });
  mkdirSync(join(y.worktree, '.claude'));
  commit(y.worktree, '.claude/settings.json', '{}\n');
  await y.d.tick();
  assert.deepEqual([y.zaehle('pruefung'), y.zaehle('review'), y.origin(), y.x.log, y.liegt()], [0, 0, undefined, ['Blocked'], false], y.zeilen.join('\n'));
  assert.ok(y.texte()[0].includes(D.reviewMitZone('.claude/settings.json', 'dirigent-fest')), y.texte()[0]);
});

test('Dienst: Freigabe aus der Beschreibung während der Prüfung entzogen → kein Push; Ticket vor dem Push nicht lesbar → nächster Takt', mitBwrap, async (t) => {
  const mitZone = async (t: TestContext, inPruefung: (y: Awaited<ReturnType<typeof dienst>>) => void) => {
    const y = await dienst(t, { kopf: 'pruefung = "true"', stoere: { pruefung: () => { inPruefung(y); return undefined; } } });
    y.x.beschreibung = 'B\nFREIGABE: ci';
    mkdirSync(join(y.worktree, '.github'));
    const head = commit(y.worktree, '.github/ci.yml', 'x\n');
    return { y, head };
  };
  await t.test('Gegenprobe: Freigabe bleibt', async (t) => {
    const { y, head } = await mitZone(t, () => {});
    await y.d.tick();
    assert.deepEqual([y.zaehle('pruefung'), y.origin()], [1, head], y.zeilen.join('\n'));
  });
  await t.test('entzogen', async (t) => {
    const { y } = await mitZone(t, (y) => { y.x.beschreibung = 'B'; });
    await y.d.tick();
    assert.deepEqual([y.zaehle('pruefung'), y.origin(), y.gh.includes('pr create'), y.x.log], [1, undefined, false, ['Blocked']], y.zeilen.join('\n'));
    assert.ok(y.texte().at(-1)!.includes(D.reviewMitZone('.github/ci.yml', 'ci')), y.texte().at(-1));
    assert.equal(existsSync(join(y.zustand, 'uebernahme.json')), false);
  });
  await t.test('Tracker nicht erreichbar', async (t) => {
    let weg = true;
    const { y, head } = await mitZone(t, (y) => { y.x.laedt = weg ? () => { throw new Error('Tracker weg'); } : undefined; });
    await y.d.tick();
    assert.deepEqual([y.zaehle('pruefung'), y.origin(), y.x.log, y.liegt()], [1, undefined, [], true], y.zeilen.join('\n'));
    weg = false;
    y.x.laedt = undefined;
    await y.d.tick();
    assert.deepEqual([y.zaehle('pruefung'), y.origin()], [1, head], y.zeilen.join('\n'));
  });
  await t.test('Ticket inzwischen woanders', async (t) => {
    const { y } = await mitZone(t, (y) => { y.x.status = 'Canceled'; });
    await y.d.tick();
    await y.d.tick();
    assert.deepEqual([y.zaehle('pruefung'), y.origin(), y.x.log, y.texte().filter((z) => /angehalten/i.test(z))], [1, undefined, [], []], y.zeilen.join('\n'));
  });
});

test('Code-Prüfer: Auszug scheitert zweimal → Halt mit Grund, kein Merge; Rest eines Absturzes stört nicht und bleibt nicht liegen', mitBwrap, async (t) => {
  await t.test('Grenze', async (t) => {
    const y = await dienst(t, { ende: REVIEW, github: true });
    const alt = GRENZEN.dateien;
    GRENZEN.dateien = 1;
    try { await y.bis(() => y.x.status === 'Blocked'); } finally { GRENZEN.dateien = alt; }
    assert.deepEqual([y.zaehle('review'), y.origin(), y.gemergt(), existsSync(auszugVon(y.e, T))], [0, y.head, undefined, false], y.zeilen.join('\n'));
    assert.ok(y.texte().at(-1)!.includes(`${D.autoMergeNicht}: ${D.prPruefungAusfall(D.auszugHalt(D.auszugAnzahl(1)), y.e.tracker)}`), y.texte().at(-1));
  });
  await t.test('Rest eines Absturzes', async (t) => {
    let basis = '', namen: string[] = [];
    const y = await dienst(t, { ende: REVIEW, github: true, stoere: { review: () => { namen = readdirSync(auszugVon(y.e, T)); return review(y.head, basis); } } });
    basis = git(y.e.repo, 'rev-parse', 'origin/main').trim();
    mkdirSync(join(auszugVon(y.e, T), 'alt'), { recursive: true });
    await y.bis(() => !!y.gemergt());
    assert.deepEqual([namen.includes('alt'), namen.includes('arbeit.txt'), existsSync(auszugVon(y.e, T))], [false, true, false], y.zeilen.join('\n'));
  });
});

test('Dienst mit Test-DB: ohne Adresse im Stand (Start gescheitert, oder DB läuft ohne Adresse) → Halt ohne Prüfung; mit Adresse geht sie an den Befehl', mitBwrap, async (t) => {
  const kopf = `testdb = "true"\ntestdb_ab = "true"\npruefung = 'test "$TEST_DATABASE_URL" = "${URL_DB}"'`;
  for (const stand of [undefined, {}, { url: URL_DB }] as const) {
    const y = await dienst(t, { kopf });
    const d = join(y.e.worktrees, '.dirigent', 'testdb', T);
    if (stand) { mkdirSync(d, { recursive: true }); writeFileSync(join(d, 'stand.json'), JSON.stringify({ commit: 'a'.repeat(40), kopie: d, instanz: 'abc', ab: 'true', ...stand })); }
    await y.d.tick();
    if (stand && 'url' in stand) { assert.deepEqual([y.zaehle('pruefung'), y.origin()], [1, y.head], y.zeilen.join('\n') + y.log()); continue; }
    assert.deepEqual([y.zaehle('pruefung'), y.x.log, y.auftrag(), y.origin()], [0, ['Blocked'], undefined, undefined]);
    assert.ok(y.texte()[0].includes(D.pruefungOhneDb), y.texte()[0]);
  }
});

test('Dienst: Prüf-Scope nach der Frist nicht sicher weg oder Befehl nie angelaufen → Halt, keine Nacharbeit; Frist mit Stopp → Nacharbeit', mitBwrap, async (t) => {
  const frist = () => Object.assign(new Error('Timeout nach 1 ms'), { frist: true });
  for (const [stoere, status, text] of [
    [{ stand: 'deactivating', pruefung: frist }, 'Blocked', /ist nicht sicher beendet/],
    [{ pruefung: () => Object.assign(new Error('kein Bus'), { code: 1 }) }, 'Blocked', /ließ sich nicht starten: kein Bus/],
    [{ stand: 'inactive', pruefung: frist }, 'In Progress', /Nacharbeit: .*Zeitlimit von 7 min überschritten/],
  ] as const) {
    const y = await dienst(t, { kopf: 'pruefung = "true"\npruefung_min = 7', stoere });
    await y.d.tick();
    assert.deepEqual([y.x.log, !!y.auftrag(), y.liegt(), y.origin()], [[status], status === 'In Progress', false, undefined], y.zeilen.join('\n'));
    assert.match(y.texte()[0], text);
  }
});

test('Dienst: Prüfung von außen beendet (Dienststopp) → nichts gebucht, nächster Takt prüft neu; zweimal für denselben Stand → Nacharbeit', mitBwrap, async (t) => {
  let n = 0;
  const signal = () => Object.assign(new Error('x'), { code: null });
  const y = await dienst(t, { kopf: 'pruefung = "true"', stoere: { pruefung: () => (n++ ? undefined : signal()) } });
  await y.d.tick();
  assert.deepEqual([y.liegt(), y.auftrag(), y.x.log, y.texte()], [true, undefined, [], []]);
  await y.neu().tick();
  assert.deepEqual([y.zaehle('pruefung'), y.origin()], [2, y.head], y.zeilen.join('\n'));
  const z = await dienst(t, { kopf: 'pruefung = "true"', stoere: { pruefung: signal } });
  await z.d.tick();
  await z.d.tick();
  assert.deepEqual([z.liegt(), z.x.log], [false, ['In Progress']]);
  assert.ok(z.auftrag()!.includes(D.pruefungSignal));
});

test('Dienst nach Neustart: überlebender Prüf-Scope sperrt die Auswertung, danach läuft sie neu; im Drain beginnt keine; Drain während der Prüfung', mitBwrap, async (t) => {
  let aktiv = [`dirigent-${T}-pruefung-1-0123456789abcdef.scope`];
  let imLauf: (() => void) | undefined;
  const y = await dienst(t, { kopf: 'pruefung = "true"', scopes: () => aktiv, stoere: { pruefung: () => { imLauf?.(); return undefined; } } });
  await y.d.tick();
  assert.deepEqual([y.zaehle('pruefung'), y.liegt(), y.x.log], [0, true, []]);
  aktiv = [];
  const imDrain = y.neu();
  imDrain.drain();
  await imDrain.tick();
  assert.equal(y.zaehle('pruefung'), 0);
  // main.ts fragt entleert() erst nach dem Takt: ein Drain mittendrin lässt die Prüfung und die Übergabe fertig werden.
  imLauf = () => y.d.drain();
  await y.d.tick();
  assert.deepEqual([y.zaehle('pruefung'), y.origin(), y.d.entleert()], [1, y.head, true], y.zeilen.join('\n'));
});

test('init: Vorschlag aus package.json, sonst Makefile, sonst leer; Push-Hook nur genannt', (t) => {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-pruefung-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const lege = (f: string, s: string) => { mkdirSync(dirname(join(d, f)), { recursive: true }); writeFileSync(join(d, f), s); };
  assert.deepEqual(pruefungVorschlag(d), { befehl: '', hook: undefined });
  lege('.githooks/pre-push', 'x');
  assert.deepEqual(pruefungVorschlag(d), { befehl: '', hook: '.githooks/pre-push' });
  lege('.husky/pre-push', 'x');
  lege('Makefile', 'build:\n\tcc\ntest := x\ncheck: build\n\ttrue\n');
  assert.deepEqual(pruefungVorschlag(d), { befehl: 'make check', hook: '.husky/pre-push' });
  lege('Makefile', 'check:\n\ttrue\ntest:\n\ttrue\n');
  for (const kaputt of ['{', 'null', '{"scripts":{"test":"echo \\"Error: no test specified\\" && exit 1"}}']) { lege('package.json', kaputt); assert.equal(pruefungVorschlag(d).befehl, 'make test', kaputt); }
  lege('package.json', '{"scripts":{"test":"node --test"}}');
  assert.equal(pruefungVorschlag(d).befehl, 'npm run test');
  lege('pnpm-lock.yaml', '');
  assert.equal(pruefungVorschlag(d).befehl, 'pnpm run test');
});

test('init: Frage nur mit Session-Benutzer (Enter = Vorschlag, - = keine); Antwort-Datei mit, ohne und ohne als_benutzer', async (t) => {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-pruefung-init-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const repo = join(d, 'repo');
  mkdirSync(join(repo, '.husky'), { recursive: true });
  git(repo, 'init', '-q', '-b', 'main');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/beispiel/repo.git');
  writeFileSync(join(repo, 'package.json'), '{"scripts":{"test":"x"}}');
  writeFileSync(join(repo, '.husky/pre-push'), 'x');
  const DIR = fileURLToPath(new URL('..', import.meta.url));
  let n = 0;
  const lauf = async (o: { antworten?: Record<string, string>; antwort?: (f: string) => string; sprache?: string }) => {
    const ziel = join(d, `W${n++}.md`);
    const aus: string[] = [], gesehen: string[] = [];
    const datei = join(d, 'a.json');
    if (o.antworten) writeFileSync(datei, JSON.stringify({ repo, isolation: 'streng', ...o.antworten }));
    const code = await initCli([ziel, '--sprache', o.sprache ?? 'de', ...(o.antworten ? ['--antworten', datei] : [])], {
      dirigentDir: DIR, standardZiel: '', cwd: repo, host: () => ({ hostRamGb: 64, kerne: 16 }), env: { USER: 'tester' }, hat: () => true, ausgabe: (s) => aus.push(s),
      doctor: async () => ({ ok: true, zeilen: [] }), angebot: async () => { throw new Error('x'); },
      ...(o.antworten ? {} : { fragen: async (f: string) => { gesehen.push(f); return o.antwort?.(f) || (/^Tracker/.test(f) ? 'youtrack' : /^Isolation/.test(f) ? 'streng' : ''); } }),
    });
    return { code, aus: aus.join('\n'), gesehen, text: code ? '' : readFileSync(ziel, 'utf8') };
  };
  const wert = (s: string) => pruefeWorkflowText(s).e.pruefung;
  const enter = await lauf({});
  assert.equal(wert(enter.text), 'npm run test', enter.aus);
  assert.match(enter.text, /^session_benutzer = .*\npruefung = "npm run test"$/m);
  assert.match(enter.aus, /Push-Hook gefunden \(\.husky\/pre-push\)/);
  assert.match(enter.text, /Vorher führt dirigent die Prüfung des Projekts aus/);
  assert.match(enter.gesehen.at(-1)!, /^Prüfbefehl vor jeder Übernahme \(pruefung; leer oder - = keiner\) \[npm run test\]: $/);
  assert.match((await lauf({ sprache: 'en' })).gesehen.at(-1)!, /^Check command before every handover/);
  assert.equal(wert((await lauf({ antwort: (f) => (/^Prüfbefehl/.test(f) ? '-' : '') })).text), undefined);
  assert.equal(wert((await lauf({ antwort: (f) => (/^Prüfbefehl/.test(f) ? 'make "a b"' : '') })).text), 'make "a b"');
  const ohneA = await lauf({ antwort: (f) => (/\[J\/n\]/.test(f) ? 'n' : /^Trotzdem ohne/.test(f) ? 'j' : '') });
  assert.ok(!ohneA.gesehen.some((f) => /Prüfbefehl/.test(f)) && !/Push-Hook/.test(ohneA.aus) && wert(ohneA.text) === undefined);
  // Alte Antwort-Dateien laufen weiter, ohne Prüfung.
  assert.equal(wert((await lauf({ antworten: { als_benutzer: 'agent-x' } })).text), undefined);
  assert.equal(wert((await lauf({ antworten: { als_benutzer: 'agent-x', pruefung: 'make check' } })).text), 'make check');
  assert.equal(wert((await lauf({ antworten: { pruefung: 'make check' } })).text), 'make check'); // Vorgabe: mit Session-Benutzer
  const falsch = await lauf({ antworten: { pruefung: 'make check', als_benutzer: '-' } });
  assert.equal(falsch.code, 1);
  assert.match(falsch.aus, /pruefung gilt nur zusammen mit session_benutzer/);
});

test('doctor: ⚠ nur mit als_benutzer und ohne pruefung (DE/EN), Exit bleibt', async (t) => {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-doctor-hook-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const wf = join(d, 'WORKFLOW.md');
  const zeilen = async (text: string) => {
    writeFileSync(wf, text);
    return (await doctor(wf, { holen: async () => new Response('{}', { status: 200 }), env: { YOUTRACK_TOKEN: 't' }, node: '24.0.0', lesen: () => 'git@github.com:o/r.git', ausfuehren: () => {} })).zeilen.filter((z) => /pruefung/.test(z));
  };
  assert.match((await zeilen(mitA(''))).join(), /^⚠ Prüfung vor der Übernahme: Der Dienst pusht, die Push-Hooks deines Repos laufen dabei nicht/);
  assert.match((await zeilen(mitA('', 'en'))).join(), /^⚠ Check before handover: the service pushes/);
  assert.deepEqual([await zeilen(mitA('pruefung = "true"')), await zeilen(WORKFLOW)], [[], []]);
  assert.deepEqual(readdirSync(d), ['WORKFLOW.md']);
});

test('Texte: der Auftrag beginnt in beiden Sprachen mit dem Erkennungstext, der erste Satz nennt den Grund', () => {
  for (const x of [TEXTE.de, TEXTE.en]) {
    const c = x.prPruefungAuftrag('https://github.com/x/repo/pull/9', 'Urteil: stopp', true);
    assert.ok(c.startsWith(x.prPruefungKopf) && !c.startsWith(x.pruefungKopf));
    assert.match(c.split(/(?<=\.)\s/)[0], /pull\/9\.$/);
    const a = x.pruefungAuftrag(x.pruefungExit(1), '/x/pruefung-fehler.log');
    assert.ok(a.startsWith(x.pruefungKopf));
    assert.match(a.split(/(?<=\.)\s/)[0], /1\)\.$/);
  }
});
