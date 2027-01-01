// Seite „Verbindungen“ mit nachgebauten Programmen (sh-Skripte im PATH), Wegwerf-HOME und Wegwerf-Prüfer-Heim. Nie echte Anmeldungen.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { alsA } from './als-benutzer.ts';
import { anmeldungen, leseAusgabe, type AnmeldungDeps } from './anmeldung.ts';
import { pruefeWorkflowText, type Einstellungen } from './config.ts';
import { modellAngebot } from './modelle.ts';
import { httpHandler, type AktionFehler } from './status.ts';
import { hatBildschirm, terminalAufruf } from './terminal.ts';
import { anmeldenCli } from './anmelden-cli.ts';
import { WORKFLOW } from '../test/konfig.ts';

const D = mkdtempSync(join(tmpdir(), 'dirigent-anmeldung-'));
const HEIM = join(D, 'pruefer');
const HAUS = join(D, 'home');
after(() => rmSync(D, { recursive: true, force: true }));
for (const o of ['bin', 'home']) mkdirSync(join(D, o));
Object.assign(process.env, { PATH: `${join(D, 'bin')}:${process.env.PATH}`, HOME: HAUS, DIRIGENT_PRUEFER_HEIM: HEIM, DISPLAY: ':9', XDG_CURRENT_DESKTOP: 'KDE' });
delete process.env.CLAUDE_CONFIG_DIR;

const programm = (name: string, rumpf: string) => {
  writeFileSync(join(D, 'bin', name), `#!/bin/sh\nD='${D}'\necho "${name} $*" >> "$D/argv"\n${rumpf}\n`);
  chmodSync(join(D, 'bin', name), 0o755);
};
// Status: Exit 0 mit Zugangsdatei, sonst 1; Datei „abgelaufen“ = Zugangsdatei da, Status scheitert trotzdem.
const status = (datei: string) => `[ -e "${datei}" ] && [ ! -e "$D/abgelaufen" ]; exit $?`;
const claudeLogin = `echo "$BROWSER|$DISPLAY|$XDG_CURRENT_DESKTOP" > "$D/umgebung"
sleep 60 & echo $! > "$D/enkel"
printf 'Opening browser\\nVisit:\\n\\033[94mhttps://cla'; sleep 0.1; printf 'ude.ai/oauth/authorize?code=true&state=abc\\033[0m\\nPaste code here if prompted > '
read -r code
if [ "$code" = 'gut#zwei' ]; then mkdir -p "$HOME/.claude"; echo x > "$HOME/.claude/.credentials.json"; exit 0; fi
echo "Couldn't log in: $code"; echo "$code" >&2; exit 1`;
const claude = (login = claudeLogin) => programm('claude', `[ "$2" = status ] && { ${status('$HOME/.claude/.credentials.json')}; }\n${login}`);
claude();
programm('codex', `[ "$2" = status ] && { ${status('${CODEX_HOME:-$HOME/.codex}/auth.json')}; }
echo 'WARNING: proceeding' >&2
printf '\\n1. Open this link\\n   https://auth.openai.com/codex/device\\n\\n2. Enter this one-time code (expires in 15 minutes)\\n   \\033[1mABCD-12'; sleep 0.1; printf '34F\\033[0m\\n\\nContinue only if you started this\\n'
i=0; while [ ! -e "$D/bestaetigt" ] && [ $i -lt 100 ]; do sleep 0.1; i=$((i+1)); done
echo x > "$CODEX_HOME/auth.json"`);
programm('agy', `[ "$2" = --status ] && { ${status('$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified')}; }
printf 'Open this URL:\\n\\n  https://accounts.google.com/o/oauth2/auth?client_id=x\\n\\nPaste the authorization code:\\n'
read -r code; mkdir -p "$HOME/.gemini/antigravity-cli"; echo x > "$HOME/.gemini/antigravity-cli/antigravity-oauth-token-unified"`);
programm('gh', `case "$1 $2" in
'auth status') [ -e "$HOME/gh-token" ] && exit 0; exit 1;;
'auth token') [ -e "$HOME/gh-token" ] && exit 0; exit 1;;
'config get') [ -e "$HOME/gh-konto" ] && exit 0; exit 1;;
'auth setup-git') [ ! -e "$D/helfer-kaputt" ]; exit $?;;
esac
printf '! First copy your one-time code: WXYZ-9876\\nOpen this URL to continue in your web browser: https://github.com/login/device\\n' >&2
sleep 0.2; echo x > "$HOME/gh-token"`);
// Prüfer-Hülle ohne echtes bwrap (fehlt auf manchen CI-Rechnern): alles nach dem ersten „--“, HOME ist das Prüfer-Heim.
programm('bwrap', 'while [ "$1" != -- ]; do shift; done; shift; HOME="$DIRIGENT_PRUEFER_HEIM" exec "$@"');

const E = pruefeWorkflowText(WORKFLOW).e;
const warte = (ms: number) => new Promise((r) => setTimeout(r, ms));
const bis = async <T>(f: () => T | Promise<T>, was: string): Promise<NonNullable<T>> => {
  for (let i = 0; i < 200; i++) { const w = await f(); if (w) return w; await warte(50); }
  throw new Error(`nicht eingetreten: ${was}`);
};
// Prozess weg oder nur noch Zombie.
const istWeg = (pid: number) => bis(() => { try { return readFileSync(`/proc/${pid}/stat`, 'utf8').split(') ').at(-1)?.[0] === 'Z'; } catch { return true; } }, `Prozess ${pid} beendet`);
const enkel = () => bis(() => (existsSync(join(D, 'enkel')) ? Number(readFileSync(join(D, 'enkel'), 'utf8')) : 0), 'Enkelprozess');
const leere = () => { for (const p of [HEIM, HAUS, ...['enkel', 'argv', 'abgelaufen', 'bestaetigt', 'helfer-kaputt', 'umgebung'].map((n) => join(D, n))]) rmSync(p, { recursive: true, force: true }); mkdirSync(HAUS); };
const neu = (o: Partial<AnmeldungDeps> = {}, e: Einstellungen = E) => {
  leere();
  const v = anmeldungen({ konfig: () => e, workflow: '/w/WORKFLOW.md', laufFenster: async () => '', modelle: modellAngebot({ fetch: (async () => { throw new Error('kein Netz'); }) as typeof fetch }), ...o });
  const phase = (...p: string[]) => bis(async () => { const a = (await v.lesen()).anmeldung; return a && p.includes(a.phase) ? a : null; }, p.join('/'));
  const zustaende = async () => Object.fromEntries((await v.lesen()).ziele.map((z) => [z.ziel, z.zustand]));
  return { ...v, phase, zustaende };
};
const mitStatus = (s: number) => (err: Error) => (err as AktionFehler).status === s;

test('leseAusgabe: nur die erwartete Seite, vollständig und ohne Farbcodes; jede andere Adresse bricht ab', () => {
  const claudeUrl = 'https://claude.ai/oauth/authorize?code=true&state=x';
  assert.deepEqual(leseAusgabe('claude', 'Opening browser'), { code: undefined });
  assert.deepEqual(leseAusgabe('claude', claudeUrl), { code: undefined }, 'ohne Leerraum danach noch nicht vollständig');
  for (const roh of [`${claudeUrl}\n`, `\x1b[1;94m${claudeUrl}\x1b[0m\r\n`, `\x1b]8;;${claudeUrl}\x07${claudeUrl}\x1b]8;;\x07 \n`]) assert.equal(leseAusgabe('claude-bau', roh).adresse, claudeUrl, JSON.stringify(roh));
  for (const falsch of ['http://claude.ai/oauth/authorize', 'https://claude.ai.evil.example/oauth/authorize', 'https://claude.ai@evil.example/oauth/authorize', 'https://x:y@claude.ai/oauth/authorize',
    'https://claude.ai:444/oauth/authorize', 'https://claude.ai/oauth/authorize/../../login', 'https://claude.ai/login', 'https://github.com/login/device', 'http://localhost:1455/']) {
    assert.equal(leseAusgabe('claude', `${falsch}\n${claudeUrl}\n`).adresse, null, falsch);
  }
  assert.equal(leseAusgabe('agy', 'https://accounts.google.com/o/oauth2/auth?x=1\n').adresse, 'https://accounts.google.com/o/oauth2/auth?x=1');
  assert.equal(leseAusgabe('agy', 'https://accounts.google.com/signin\n').adresse, null);
  assert.deepEqual(leseAusgabe('github', '! First copy your one-time code: WXYZ-9876\nOpen: https://github.com/login/device\n'), { adresse: 'https://github.com/login/device', code: 'WXYZ-9876' });
  assert.equal(leseAusgabe('codex', 'Enter this one-time code\n   ABCD-1234').code, undefined, 'Code noch nicht vollständig');
  assert.equal(leseAusgabe('codex', 'Enter this one-time code\n   ABCD-1234F\n').code, 'ABCD-1234F');
});

test('claude (Prüfer): Adresse in Stücken, Code auf stdin, danach verbunden; zweite Anmeldung 409; Umgebung ohne Bildschirm', async () => {
  const v = neu();
  assert.deepEqual(await v.zustaende(), { github: 'offen', 'claude-bau': 'offen', claude: 'offen', codex: 'offen', agy: 'offen' });
  const [erste, zweite] = await Promise.allSettled([v.starten({ ziel: 'claude' }), v.starten({ ziel: 'codex' })]);
  assert.equal(erste.status, 'fulfilled');
  assert.ok(zweite.status === 'rejected' && mitStatus(409)(zweite.reason));
  const a = await v.phase('wartet');
  assert.deepEqual([a.ziel, a.adresse, a.code, a.eingabe], ['claude', 'https://claude.ai/oauth/authorize?code=true&state=abc', undefined, true]);
  assert.ok(Date.parse(a.bis) > Date.now() + 14 * 60_000);
  await assert.rejects(v.code({ id: 'falsch', code: 'gut#zwei' }), mitStatus(409));
  for (const c of ['', 'a\nb', 'ä', 'x'.repeat(4097), 5, undefined]) await assert.rejects(v.code({ id: a.id, code: c }), mitStatus(400), String(c).slice(0, 9));
  const gesendet = await v.code({ id: a.id, code: 'gut#zwei' });
  assert.equal(gesendet.anmeldung.phase, 'prueft');
  await assert.rejects(v.code({ id: a.id, code: 'gut#zwei' }), mitStatus(409)); // nur einmal
  assert.equal((await v.phase('fertig', 'fehler')).phase, 'fertig');
  assert.ok(existsSync(join(HEIM, '.claude/.credentials.json')) && !existsSync(join(HAUS, '.claude')), 'im Prüfer-Heim, nicht im HOME des Dienstes');
  assert.equal(readFileSync(join(D, 'umgebung'), 'utf8'), '/bin/true||\n');
  assert.equal(await istWeg(await enkel()), true);
  const z = await v.zustaende();
  assert.deepEqual([z.claude, z['claude-bau']], ['bereit', 'offen']);
  await assert.rejects(v.starten({ ziel: 'claude' }), mitStatus(409)); // schon angemeldet
});

test('Anmeldung und Werkzeug-Update schließen sich aus: gesperrt startet nichts, laeuft() meldet eine offene Anmeldung', async () => {
  let gesperrt = true;
  const v = neu({ gesperrt: () => gesperrt });
  await assert.rejects(v.starten({ ziel: 'claude' }), mitStatus(409));
  await assert.rejects(v.terminal({ ziel: 'claude' }), mitStatus(409));
  assert.ok(!v.laeuft() && !existsSync(join(D, 'enkel')));
  gesperrt = false;
  await v.starten({ ziel: 'claude' });
  const a = await v.phase('wartet');
  assert.equal(v.laeuft(), true);
  await v.abbrechen({ id: a.id });
  assert.equal(v.laeuft(), false);
});

test('falscher Code: abgelehnt, der Code steht in keiner Antwort, keinem Log und nicht in argv', async () => {
  const v = neu();
  const GEHEIM = 'nie-zeigen#4711';
  const gesehen: string[] = [];
  const [log, err] = [console.log, console.error];
  console.log = console.error = (...x: unknown[]) => { gesehen.push(x.join(' ')); };
  try {
    gesehen.push(JSON.stringify(await v.starten({ ziel: 'claude-bau' })));
    const a = await v.phase('wartet');
    gesehen.push(JSON.stringify(await v.code({ id: a.id, code: GEHEIM })));
    const ende = await v.phase('fertig', 'fehler');
    assert.deepEqual([ende.phase, ende.fehler, ende.adresse], ['fehler', 'abgelehnt', undefined]);
    gesehen.push(JSON.stringify(await v.lesen()));
  } finally { console.log = log; console.error = err; }
  gesehen.push(readFileSync(join(D, 'argv'), 'utf8'));
  assert.doesNotMatch(gesehen.join('\n'), /nie-zeigen|4711/);
});

test('falsche Adresse, zu viel Ausgabe, Ende ohne Adresse: Fehler als feste Kategorie, Prozess beendet', async () => {
  try {
    for (const [rumpf, was] of [
      ["echo 'Visit https://evil.example/oauth/authorize '; sleep 60", 'fremder Host'],
      ['head -c 70000 /dev/zero | tr "\\0" x; sleep 60', 'über 64 KB'],
      ['echo geheimer Fehlertext; exit 3', 'Exit ohne Adresse'],
    ]) {
      claude(`echo $$ > "$D/enkel"\n${rumpf}`);
      const v = neu();
      await v.starten({ ziel: 'claude' });
      const a = await v.phase('fertig', 'fehler');
      assert.deepEqual([a.phase, a.fehler, a.adresse], ['fehler', 'fehler', undefined], was);
      assert.doesNotMatch(JSON.stringify(await v.lesen()), /geheim|evil/);
      assert.equal(await istWeg(await enkel()), true, was);
    }
  } finally { claude(); }
});

test('Abbruch, Frist und Ende des Dienstes beenden auch Enkelprozesse', async () => {
  const v = neu();
  await v.starten({ ziel: 'claude' });
  const a = await v.phase('wartet');
  await assert.rejects(v.abbrechen({ id: 'x' }), mitStatus(409));
  const pid = await enkel();
  assert.deepEqual([(await v.abbrechen({ id: a.id })).anmeldung.fehler, (await v.lesen()).anmeldung?.fehler], ['abgebrochen', 'abgebrochen']);
  assert.equal(await istWeg(pid), true);
  assert.equal((await v.zustaende()).claude, 'offen'); // danach geht es von vorn

  const kurz = neu({ fristMs: 600 });
  await kurz.starten({ ziel: 'claude' });
  const pid2 = await enkel();
  assert.equal((await kurz.phase('fehler')).fehler, 'zeitlimit');
  assert.equal(await istWeg(pid2), true);

  const dienst = neu();
  await dienst.starten({ ziel: 'claude' });
  const pid3 = await enkel();
  dienst.brichAb();
  assert.equal(await istWeg(pid3), true);
  await assert.rejects(dienst.starten({ ziel: 'claude' }), mitStatus(409));
});

test('Tor: Zugangsdatei da, Status scheitert → nicht prüfbar, 409, nichts gestartet; unbekanntes Ziel 400', async () => {
  const v = neu();
  writeFileSync(join(D, 'abgelaufen'), '');
  for (const f of [join(HEIM, '.claude/.credentials.json'), join(HEIM, '.codex/auth.json'), join(HEIM, '.gemini/antigravity-cli/antigravity-oauth-token'), join(HAUS, '.claude/.credentials.json'), join(HAUS, 'gh-konto')]) {
    mkdirSync(dirname(f), { recursive: true });
    writeFileSync(f, 'x');
  }
  // gh-konto: Schlüsselbund verschlossen, gh kennt das Konto, nennt aber kein Token.
  assert.deepEqual(new Set(Object.values(await v.zustaende())), new Set(['nicht_pruefbar']));
  for (const ziel of ['github', 'claude-bau', 'claude', 'codex', 'agy']) await assert.rejects(v.starten({ ziel }), mitStatus(409), ziel);
  for (const ziel of ['', 'sh', '__proto__', undefined]) await assert.rejects(v.starten({ ziel }), mitStatus(400), String(ziel));
  assert.doesNotMatch(readFileSync(join(D, 'argv'), 'utf8'), /auth login|--device-auth|--no-browser/);
  // Ordner nicht lesbar: nicht feststellbar, also auch kein Knopf (root sieht alles).
  if (process.getuid?.() !== 0) {
    leere();
    mkdirSync(join(HEIM, '.claude'), { recursive: true });
    chmodSync(join(HEIM, '.claude'), 0);
    try { await assert.rejects(v.starten({ ziel: 'claude' }), mitStatus(409)); } finally { chmodSync(join(HEIM, '.claude'), 0o700); }
  }
});

test('github und codex: Gerätecode, ohne stdin (Code-Route 409); github mit setup-git; agy in der Prüfer-Hülle', async () => {
  const v = neu();
  await v.starten({ ziel: 'codex' });
  const c = await v.phase('wartet');
  assert.deepEqual([c.adresse, c.code, c.eingabe], ['https://auth.openai.com/codex/device', 'ABCD-1234F', false]);
  await assert.rejects(v.code({ id: c.id, code: 'x' }), mitStatus(409));
  writeFileSync(join(D, 'bestaetigt'), '');
  const fertig = await v.phase('fertig', 'fehler');
  assert.deepEqual([fertig.phase, fertig.code], ['fertig', undefined]);
  assert.ok(existsSync(join(HEIM, '.codex/auth.json')));

  await v.starten({ ziel: 'github' });
  assert.deepEqual([(await v.phase('fertig', 'fehler')).phase, (await v.zustaende()).github], ['fertig', 'bereit']);
  const argv = readFileSync(join(D, 'argv'), 'utf8');
  assert.match(argv, /^gh auth login --hostname github\.com --git-protocol https --web --skip-ssh-key --scopes workflow$/m);
  assert.match(argv, /^gh auth setup-git$/m);
  assert.match(argv, /^codex login --device-auth$/m);

  await v.starten({ ziel: 'agy' });
  const a = await v.phase('wartet');
  await v.code({ id: a.id, code: 'x' });
  assert.equal((await v.phase('fertig', 'fehler')).phase, 'fertig');
  assert.match(readFileSync(join(D, 'argv'), 'utf8'), /^bwrap .*--clearenv.* -- agy login --no-browser$/m);

  const w = neu();
  writeFileSync(join(D, 'helfer-kaputt'), '');
  await w.starten({ ziel: 'github' });
  assert.deepEqual([(await w.phase('fertig', 'fehler')).hinweis], ['setup_git']);
});

test('mit session_benutzer: Scope dirigent-anmeldung-… mit RuntimeMaxSec über alsA, BROWSER über env; Abbruch stoppt den Scope', async () => {
  const eA = { ...E, isolation: 'streng', als_benutzer: userInfo().username, agent_bereich: join(D, 'bereich') } as Einstellungen;
  const gestoppt: string[] = [];
  const gestartet: string[][] = [];
  let namen: string[] = [];
  const listen: string[] = [];
  const v = neu({
    modelle: { ...modellAngebot(), prueferZustand: async () => 'nicht_angemeldet', angebot: async () => ({ lokal: {} }) as never },
    // Dieselbe Befehlszeile, nur ohne sudo und systemd-run.
    alsA: (e, b, args, o) => { const a = alsA(e, b, args, o); gestartet.push(a.args); return { ...a, befehl: '/usr/bin/env', args: [`HOME=${HAUS}`, `PATH=${process.env.PATH}`, ...args.slice(args.indexOf('--') + 1)] } as never; },
    stoppeA: async (_e, s) => { gestoppt.push(s); return ''; },
    weg: { lauf: async (a) => { listen.push(a.args.at(-1)!); return Buffer.from(JSON.stringify({ eintraege: namen.map((name) => ({ name })) })); }, stoppe: async () => '' },
  }, eA);
  assert.deepEqual(await v.zustaende(), { github: 'offen', claude: 'offen', codex: 'offen', agy: 'offen' });
  assert.deepEqual(listen.sort(), ['.claude', '.codex', '.gemini/antigravity-cli'].map((o) => join(D, 'bereich/agent', o)));
  await assert.rejects(v.starten({ ziel: 'claude-bau' }), mitStatus(400));
  for (const [ziel, ende] of [['claude', ['claude', 'auth', 'login']], ['codex', ['codex', 'login', '--device-auth']], ['agy', ['agy', 'login', '--no-browser']]] as const) {
    await v.starten({ ziel });
    const a = gestartet.pop()!;
    const einheit = a.find((x) => x.startsWith('--unit='))!.slice(7);
    assert.match(einheit, new RegExp(`^dirigent-anmeldung-${ziel}-\\d+$`));
    assert.ok(a.includes('RuntimeMaxSec=900') && a.indexOf('RuntimeMaxSec=900') < a.lastIndexOf('/usr/bin/env'), a.join(' '));
    assert.equal(a[a.lastIndexOf('/usr/bin/env') + 1], 'BROWSER=/bin/true');
    assert.deepEqual(a.slice(-3), ende);
    const id = (await v.lesen()).anmeldung!.id;
    await v.abbrechen({ id });
    assert.deepEqual(gestoppt.splice(0), [einheit]);
  }
  namen = ['.credentials.json', 'auth.json', 'antigravity-oauth-token-unified'];
  for (const ziel of ['claude', 'codex', 'agy']) await assert.rejects(v.starten({ ziel }), mitStatus(409), ziel);
});

test('Routen: ohne Schlüssel 403, lesende Adresse 404, mit Schlüssel der ganze Weg; Zustände nur auf Anfrage und 10 s gemerkt', async () => {
  const v = neu();
  const SCHLUESSEL = 'a'.repeat(64), TOKEN = 'b'.repeat(64);
  const seite = { html: () => '', json: () => ({}) };
  const erlaubt = new Set<string>();
  const srv = createServer(httpHandler({ ...seite, erlaubteHosts: erlaubt, csrfToken: TOKEN, schluessel: () => SCHLUESSEL,
    verbindungenLesen: v.lesen, anmeldungStarten: v.starten, anmeldungCode: v.code, anmeldungAbbrechen: v.abbrechen, anmeldungTerminal: v.terminal }));
  const lesend = createServer(httpHandler({ ...seite, csp: 'x' }));
  for (const s of [srv, lesend]) await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const url = (s: typeof srv) => `http://127.0.0.1:${(s.address() as { port: number }).port}`;
  erlaubt.add(url(srv).slice(7));
  const rufe = async (methode: string, pfad: string, body?: unknown, kopf: Record<string, string> = { 'x-dirigent-schluessel': SCHLUESSEL }, s = srv) => {
    const r = await fetch(url(s) + pfad, { method: methode, headers: { origin: url(s), 'content-type': 'application/json', 'x-dirigent-token': TOKEN, ...kopf }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, text: await r.text() };
  };
  const ROUTEN = [['GET', '/api/verbindungen'], ['POST', '/api/verbindungen/start'], ['POST', '/api/verbindungen/code'], ['POST', '/api/verbindungen/abbruch'], ['POST', '/api/verbindungen/terminal']];
  try {
    for (const [m, p] of ROUTEN) {
      const b = m === 'POST' ? { ziel: 'claude' } : undefined;
      assert.equal((await rufe(m, p, b, {})).status, 403, p);
      assert.equal((await rufe(m, p, b, { 'x-dirigent-schluessel': 'c'.repeat(64) })).status, 403, p);
      assert.equal((await rufe(m, p, b, undefined, lesend)).status, 404, p);
    }
    assert.equal(existsSync(join(D, 'argv')), false, 'ohne Schlüssel startet nichts');
    assert.equal((await rufe('GET', '/api/verbindungen')).status, 200);
    const aufrufe = () => readFileSync(join(D, 'argv'), 'utf8').split('\n').length;
    const n = aufrufe();
    await rufe('GET', '/api/verbindungen');
    assert.equal(aufrufe(), n);
    const start = await rufe('POST', '/api/verbindungen/start', { ziel: 'claude' });
    assert.equal(start.status, 200);
    const { id } = JSON.parse(start.text).anmeldung;
    assert.equal((await rufe('POST', '/api/verbindungen/start', { ziel: 'codex' })).status, 409);
    await v.phase('wartet');
    const schlecht = await rufe('POST', '/api/verbindungen/code', { id, code: 'nie-zeigen\n' });
    assert.equal(schlecht.status, 400);
    assert.doesNotMatch(schlecht.text, /nie-zeigen/);
    assert.doesNotMatch((await rufe('POST', '/api/verbindungen/code', { id, code: 'gut#zwei' })).text, /gut#zwei/);
    assert.equal((await v.phase('fertig', 'fehler')).phase, 'fertig');
    assert.equal((await rufe('POST', '/api/verbindungen/abbruch', { id })).status, 409);
  } finally { v.brichAb(); for (const s of [srv, lesend]) { s.closeAllConnections(); s.close(); } }
});

test('Terminal: je Programm die eigene Aufrufform in fester Reihenfolge; Bildschirm nur mit Socket', () => {
  const ord = mkdtempSync(join(D, 'term-'));
  const FORM: [string, string[]][] = [['xterm', ['-e']], ['alacritty', ['-e']], ['kitty', []], ['ptyxis', ['--new-window', '--']], ['gnome-terminal', ['--']], ['konsole', ['-e']], ['x-terminal-emulator', ['-e']], ['xdg-terminal-exec', []]];
  assert.equal(terminalAufruf(['b'], ord), null);
  // Rückwärts angelegt: Jedes weitere geht den bisherigen vor.
  for (const [name, form] of FORM) {
    writeFileSync(join(ord, name), '');
    assert.deepEqual(terminalAufruf(['node', 'x y'], `rel:${ord}`), [join(ord, name), ...form, 'node', 'x y']);
  }
  const da = (...p: string[]) => (x: string) => p.includes(x);
  assert.equal(hatBildschirm('XDG_RUNTIME_DIR=/run/user/9\nWAYLAND_DISPLAY=wayland-0\n', da('/run/user/9/wayland-0')), true);
  assert.equal(hatBildschirm('DISPLAY=:1.0\n', da('/tmp/.X11-unix/X1')), true);
  for (const u of ['', 'PATH=/bin\n', 'DISPLAY=:1\n', 'DISPLAY=rechner:10.0\n', 'WAYLAND_DISPLAY=wayland-0\n']) assert.equal(hatBildschirm(u, da('/tmp/.X11-unix/X10')), false, u);
});

test('Terminal-Knopf: fester Befehl ohne Text aus der Anfrage, unbekanntes Ziel 400, Doppelklick 409, ohne Bildschirm kein Knopf', async () => {
  const ord = mkdtempSync(join(D, 'term-'));
  writeFileSync(join(ord, 'konsole'), '');
  writeFileSync(join(ord, 'wayland-0'), '');
  const pfad = process.env.PATH;
  process.env.PATH = `${ord}:${join(D, 'bin')}:/nirgends`;
  try {
    const rufe: string[][] = [];
    let umgebung = `WAYLAND_DISPLAY=${ord}/wayland-0\n`;
    let scheitert = false;
    const v = neu({ modelle: { ...modellAngebot(), prueferZustand: async () => 'unbekannt', angebot: async () => ({ lokal: {} }) as never },
      laufFenster: async (p, a) => { rufe.push([p, ...a]); if (p === 'systemctl') return umgebung; if (scheitert) throw new Error('Unit existiert'); return ''; } });
    assert.equal((await v.lesen()).terminal, true);
    for (const ziel of ['x', 'claude; id', '$(id)', '__proto__', undefined]) await assert.rejects(v.terminal({ ziel }), mitStatus(400), String(ziel));
    rufe.length = 0;
    const [a, b] = await Promise.allSettled([v.terminal({ ziel: 'claude', befehl: 'boese', workflow: '/boese' }), v.terminal({ ziel: 'claude' })]);
    assert.equal(a.status, 'fulfilled');
    assert.ok(b.status === 'rejected' && mitStatus(409)(b.reason));
    const fenster = rufe.filter((x) => x[0] === 'systemd-run');
    assert.equal(fenster.length, 1);
    assert.doesNotMatch(JSON.stringify(rufe), /boese/);
    assert.ok(fenster[0].includes('--unit=dirigent-anmelden-claude') && fenster[0].includes(`PATH=${process.env.PATH}`) && fenster[0].includes(`DIRIGENT_PRUEFER_HEIM=${HEIM}`));
    const i = fenster[0].indexOf(join(ord, 'konsole'));
    assert.deepEqual([fenster[0][i + 1], fenster[0][i + 2], ...fenster[0].slice(i + 4)], ['-e', process.execPath, 'anmelden', 'claude', '/w/WORKFLOW.md', '--fenster']);
    assert.match(fenster[0][i + 3], /\/src\/main\.ts$/);
    // Gescheitert (Fenster noch offen): 409, aber keine Sperre; ein anderes Ziel geht.
    scheitert = true;
    await assert.rejects(v.terminal({ ziel: 'codex' }), mitStatus(409));
    scheitert = false;
    await v.terminal({ ziel: 'codex' });
    // Abgemeldet: kein Knopf, und die Route öffnet nichts.
    umgebung = '';
    rufe.length = 0;
    assert.equal((await v.lesen()).terminal, false);
    await assert.rejects(v.terminal({ ziel: 'agy' }), mitStatus(409));
    assert.equal(rufe.filter((x) => x[0] === 'systemd-run').length, 0);
  } finally { process.env.PATH = pfad; }
});

test('dirigent anmelden: erst Erklärung, dann [j/N]; „n“, Enter und Strg+D führen nichts aus; Befehle je Ziel; --fenster wartet auf Enter', async () => {
  leere();
  const eA = { ...E, isolation: 'streng', als_benutzer: userInfo().username, agent_bereich: join(D, 'bereich') } as Einstellungen;
  const lauf = async (args: string[], antwort: string | null, o: { e?: Einstellungen; konto?: boolean; gut?: boolean; env?: NodeJS.ProcessEnv } = {}) => {
    const aus: string[] = [], rufe: string[] = [], fragen: string[] = [];
    const [log, err] = [console.log, console.error];
    console.log = console.error = (x: string) => { aus.push(x); };
    try {
      const code = await anmeldenCli(args, {
        standardWorkflow: '/w/WORKFLOW.md', env: o.env ?? { DISPLAY: ':0' }, konfig: () => o.e ?? E, ghKonto: () => o.konto ?? true,
        fragen: async (t) => { fragen.push(t); if (antwort === null) throw new Error('Strg+D'); return antwort; },
        interaktiv: async (b, a) => { rufe.push([b, ...a].join(' ')); return o.gut ?? true; }, pruefer: (z) => { rufe.push(`pruefer-login ${z}`); return 0; },
      });
      return { code, aus: aus.join('\n'), rufe, fragen };
    } finally { console.log = log; console.error = err; }
  };
  for (const antwort of ['n', '', 'jein', null]) {
    const r = await lauf(['github'], antwort);
    assert.deepEqual([r.code, r.rufe, r.fragen.length], [0, [], 1], String(antwort));
    assert.match(r.aus, /ersetzt[\s\S]*Netz[\s\S]*Nichts geändert/);
  }
  assert.deepEqual((await lauf(['github'], 'j')).rufe, ['gh auth refresh -h github.com']);
  assert.deepEqual((await lauf(['github'], 'j', { konto: false })).rufe, ['gh auth login --git-protocol https --web', 'gh auth setup-git']);
  assert.deepEqual((await lauf(['claude-bau'], 'ja')).rufe, ['claude auth login']);
  for (const z of ['claude', 'codex', 'agy']) assert.deepEqual((await lauf([z], 'j')).rufe, [`pruefer-login ${z}`]);
  const f = await lauf(['codex', '--fenster'], 'n');
  assert.equal(f.fragen.length, 2);
  assert.match(f.fragen[1], /Enter/);
  assert.equal((await lauf(['claude-bau'], 'j', { gut: false })).code, 1);
  // Session-Benutzer: über alsA; agy in der Hülle mit verdecktem /run/user.
  for (const [z, muster] of [['claude', / claude auth login$/], ['codex', / codex login$/], ['agy', / --tmpfs \/run\/user\/\d+ -- agy login --no-browser$/]] as const) {
    if (z === 'agy' && !existsSync('/usr/bin/bwrap')) continue;
    const r = await lauf([z], 'j', { e: eA });
    assert.match(r.rufe.at(-1)!, muster);
    assert.ok(r.rufe.every((x) => x.startsWith('/usr/bin/sudo -n -H -u ')));
  }
  assert.match((await lauf(['codex'], 'j', { e: eA, env: { SSH_CONNECTION: '1 2 3 4' } })).rufe.at(-1)!, / codex login --device-auth$/);
  for (const args of [[], ['x'], ['claude', 'a', 'b']]) { const r = await lauf(args, 'j'); assert.deepEqual([r.code, r.rufe], [1, []]); assert.match(r.aus, /^Aufruf: dirigent anmelden/); }
  assert.match((await lauf(['claude-bau'], 'j', { e: eA })).aus, /^Aufruf/);
});
