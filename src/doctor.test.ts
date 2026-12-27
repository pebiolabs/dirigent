import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import { WERKZEUGE } from './werkzeuge.ts';
import { doctor, werkzeugeAusBefehl } from './doctor.ts';
import { schluesselPfad, stelleSchluesselSicher } from './schluessel.ts';
import { WORKFLOW as KONFIG } from '../test/konfig.ts';

const WORKFLOW = KONFIG.replace('min_ram_gb = 10', 'min_ram_gb = 1'); // unabhängig vom RAM des Rechners, auf dem die Tests laufen
const datei = join(mkdtempSync(join(tmpdir(), 'dirigent-doctor-')), 'WORKFLOW.md');
writeFileSync(datei, WORKFLOW);
// Prüfer-Heim mit Anmeldung für alle Tests (ohne als_benutzer prüft doctor die Prüfer-Anmeldung).
const heim = mkdtempSync(join(tmpdir(), 'dirigent-doctor-heim-'));
for (const f of ['.codex/auth.json', '.claude/.credentials.json']) { mkdirSync(join(heim, f, '..'), { recursive: true }); writeFileSync(join(heim, f), '{}'); }
process.env.DIRIGENT_PRUEFER_HEIM = heim;
const holen = (antworten: number[], urls: string[], login = 'dirigent') => (async (url: string) => {
  urls.push(url);
  const s = antworten.shift() ?? 200;
  if (url.includes('/users/me')) return new Response(s !== 200 ? 'nein' : JSON.stringify({ login, $type: 'Me' }), { status: s });
  // Feldprüfung (Stufe 4 E) liest customFields an einem Ticket: dort ein Ticket mit dem Feld Phase und allen Werten.
  const PH = ['neu', 'plan', 'freigabe', 'auto', 'bau', 'review', 'merge', 'fertig', 'blocked', 'abgebrochen'];
  const ticket = [{ id: '1-1', customFields: [{ name: 'Phase', projectCustomField: { bundle: { values: PH.map((name) => ({ name })) } } }] }];
  return new Response(s !== 200 ? 'Unknown field' : JSON.stringify(url.includes('customFields(') ? ticket : []), { status: s });
}) as unknown as typeof fetch;

test('doctor: alles da → ok, Token nie in der Ausgabe, YouTrack nur lesend mit allen Status-Werten', async () => {
  const aufrufe: string[][] = [];
  const urls: string[] = [];
  process.env.YOUTRACK_TOKEN = 'geheim-xyz'; // youtrack.ts liest den Token aus der Umgebung
  const r = await doctor(datei, { ausfuehren: (b, a) => void aufrufe.push([b, ...a]), holen: holen([200], urls), env: process.env, node: '22.18.0' });
  assert.equal(r.ok, true, r.zeilen.join('\n'));
  assert.doesNotMatch(r.zeilen.join('\n'), /geheim-xyz/);
  assert.match(r.zeilen.join('\n'), /✓ YOUTRACK_TOKEN: gesetzt/);
  // Zweite Abfrage (Stufe 4 E): Felder eines Tickets, Phase-Feld mit allen Phasenwerten, ebenfalls nur lesend.
  assert.equal(urls.length, 3);
  assert.ok(urls[2].endsWith('/api/users/me?fields=login'), urls[2]);
  assert.match(r.zeilen.join('\n'), /✓ Konto des Tokens in bot_logins: dirigent$/m);
  const q = new URL(urls[0]).searchParams.get('query')!;
  assert.equal(q, 'project: PROJ and (Agent: plan or Agent: auto) and State: Ready, {In Progress}, {In Review}, Blocked, Done, Canceled');
  assert.equal(new URL(urls[1]).searchParams.get('query'), 'project: PROJ');
  assert.match(new URL(urls[1]).searchParams.get('fields')!, /^customFields\(name,projectCustomField\(bundle\(values\(name\)\)\)\)$/);
  assert.match(r.zeilen.join('\n'), /✓ Phase-Feld \(Board-Spiegelung\): Phase/);
  for (const w of ['claude', 'codex', 'agy', 'gh', 'git', 'bwrap', 'systemd-run']) assert.ok(aufrufe.some((a) => a.at(-1) === w), w);
  assert.ok(aufrufe.some((a) => a.join(' ') === 'gh auth status'));
  // bwrap-Probe in der Hülle (Fixture: docker-sperre).
  assert.ok(aufrufe.some((a) => a[0] === 'bwrap'));
});

test('doctor: Konto des YouTrack-Tokens nicht in bot_logins → ✗ mit der fertigen Zeile (de/en); nicht lesbar → nur „–“', async () => {
  const env = { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' };
  const lauf = (h: typeof fetch, sprache?: 'en') => doctor(datei, { ausfuehren: () => {}, holen: h, env, node: '24.0.0', sprache });
  const falsch = await lauf(holen([], [], 'mein.bot'));
  assert.equal(falsch.ok, false);
  assert.ok(falsch.zeilen.some((z) => z.startsWith('✗ Konto des Tokens in bot_logins: mein.bot fehlt') && z.endsWith('bot_logins = ["dirigent","mein.bot"]')), falsch.zeilen.join('\n'));
  assert.match((await lauf(holen([], [], 'Dirigent'), 'en')).zeilen.join('\n'), /✗ Account of the token in bot_logins: Dirigent is missing/); // exakt, wie im Dienst
  for (const h of [holen([200, 200, 403], []), holen([], [], '')]) {
    const r = await lauf(h);
    assert.equal(r.ok, true, r.zeilen.join('\n'));
    assert.match(r.zeilen.join('\n'), /– Konto des Tokens in bot_logins: nicht prüfbar/);
  }
});

test('doctor mit testdb: Docker-Daemon und Compose als Dienst-Benutzer, origin/<basis> im Dienst-Repo; ohne testdb keine dieser Prüfungen', async () => {
  const aufrufe: string[] = [];
  const ohneDocker = (b: string, a: string[]) => { aufrufe.push([b, ...a].join(' ')); if (b === 'docker' && a[0] === 'info') throw new Error('kein Zugriff'); };
  const r = await doctor(datei, { ausfuehren: ohneDocker, holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0' });
  const s = r.zeilen.join('\n');
  assert.equal(r.ok, false);
  assert.match(s, /✗ Test-DB: Docker-Daemon für den Dienst-Benutzer \(docker info\)/);
  assert.match(s, /✓ Test-DB: docker compose/);
  assert.match(s, /✓ Test-DB: Basis-Zweig im Dienst-Repo: origin\/main/);
  assert.ok(aufrufe.includes('git -C /pfad/zu/repo rev-parse --verify -q refs/remotes/origin/main'), aufrufe.join('\n'));
  const ohne = join(mkdtempSync(join(tmpdir(), 'dirigent-doctor-ohne-db-')), 'WORKFLOW.md');
  writeFileSync(ohne, WORKFLOW.replace(/^testdb(_ab)? = .*$/gm, ''));
  const r2 = await doctor(ohne, { ausfuehren: ohneDocker, holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0' });
  assert.equal(r2.ok, true, r2.zeilen.join('\n'));
  assert.doesNotMatch(r2.zeilen.join('\n'), /Test-DB/);
});

test('doctor: fehlendes Werkzeug, alte Node, kein Token, YouTrack 400, Probe scheitert → nicht ok; en ohne Konfig', async () => {
  const urls: string[] = [];
  const nein = (b: string, a: string[]) => { if (a.at(-1) === 'bwrap' || b === 'bwrap') throw new Error('x'); };
  const r = await doctor(datei, { ausfuehren: nein, holen: holen([400], urls), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '22.17.9' });
  const s = r.zeilen.join('\n');
  assert.equal(r.ok, false);
  assert.match(s, /✗ Node-Version/);
  assert.match(s, /✗ Werkzeug bwrap: fehlt/);
  assert.match(s, /✗ YouTrack erreichbar.*400/);
  assert.match(s, /✗ bwrap-Probe/);
  assert.match(s, /– Phase-Feld \(Board-Spiegelung\): übersprungen/);
  // Phase-Feld fehlt (400): kein Fehler, nur „–“; Spiegelung aus.
  const fehlt = await doctor(datei, { ausfuehren: () => {}, holen: holen([200, 400], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0' });
  assert.equal(fehlt.ok, true, fehlt.zeilen.join('\n'));
  assert.match(fehlt.zeilen.join('\n'), /– Phase-Feld \(Board-Spiegelung\): fehlt, Spiegelung aus/);
  const ohne = await doctor(datei, { ausfuehren: () => {}, holen: holen([], urls), env: {}, node: '24.0.0' });
  assert.equal(ohne.ok, false);
  assert.match(ohne.zeilen.join('\n'), /✗ YOUTRACK_TOKEN: fehlt\n– YouTrack.*: übersprungen/);
  assert.equal(urls.length, 1);
  const en = await doctor('/gibt/es/nicht.md', { ausfuehren: () => {}, env: { LANG: 'C' }, node: '24.0.0' });
  assert.equal(en.ok, false);
  assert.match(en.zeilen.join('\n'), /✗ Configuration: .*\n[\s\S]*– bwrap probe in the sandbox: skipped\nNot ready/);
});

test('doctor: bwrap-Probe nennt den echten Fehlertext, AppArmor-Hinweis nur bei sysctl 1 und passendem Fehler', async () => {
  const probe = (fehler: string, sysctl: string | null) => doctor(datei, {
    ausfuehren: (b) => { if (b === 'bwrap') throw new Error(fehler); },
    holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0', sysctl: () => sysctl,
  }).then((r) => r.zeilen.find((z) => z.includes('bwrap-Probe'))!);
  const uid = 'bwrap: setting up uid map: Permission denied';
  // Stufe 3 (N5/N18): zuerst Ursache und Befehl, der Rohfehler (ohne sudo/env-Präfix) gekürzt danach.
  assert.match(await probe(uid, '1'), /^✗ bwrap-Probe in der Hülle: Ursache: AppArmor sperrt .*Abhilfe: sudo apt update && sudo apt install apparmor-profiles && sudo cp .* && sudo apparmor_parser -r \/etc\/apparmor\.d\/bwrap-userns-restrict .*\(Fehler: bwrap: setting up uid map: Permission denied\)$/);
  assert.doesNotMatch(await probe(uid, '1'), /Docker-Sperre wirkt nicht/);
  assert.doesNotMatch(await probe(uid, '0'), /AppArmor/);
  assert.doesNotMatch(await probe(uid, null), /AppArmor/);
  assert.doesNotMatch(await probe('bwrap: execvp sh: No such file or directory', '1'), /AppArmor/);
  assert.match(await probe('bwrap: No permissions to create new namespace, likely because the kernel does not allow non-privileged user namespaces.', '1'), /AppArmor/);
});

test('doctor: prüft lokale Endpunkte, api_key_env (ohne Secret-Leak) und codex aus rollen.planer', async () => {
  const lokalWf = join(mkdtempSync(join(tmpdir(), 'dirigent-doctor-lokal-')), 'WORKFLOW.md');
  const basis = WORKFLOW.replace(/codex/g, 'claude').replace(/agy/g, 'claude').replace(/pruefer = \[.*\]/, 'pruefer = [{ name = "lokal", url = "http://127.0.0.1:11434/v1", modell = "qwen3", api_key_env = "LOKAL_SECRET_ENV" }]');
  writeFileSync(lokalWf, basis.replace('[zweitmeinung]', '[rollen.planer]\nanbieter = "codex"\n\n[zweitmeinung]'));
  const geseheneUrls: string[] = [];
  const mockFetch = (async (url: string, init?: RequestInit) => {
    geseheneUrls.push(url);
    if (url.endsWith('/models')) {
      assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer super-geheim-lokal');
      return new Response(JSON.stringify({ data: [] }), { status: 200 });
    }
    return new Response(JSON.stringify(url.includes('customFields(') ? [] : []), { status: 200 });
  }) as unknown as typeof fetch;
  const aufrufe: string[][] = [];
  const gut = await doctor(lokalWf, {
    ausfuehren: (b, a) => void aufrufe.push([b, ...a]),
    holen: mockFetch,
    env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't', LOKAL_SECRET_ENV: 'super-geheim-lokal' },
    node: '24.0.0',
  });
  const textGut = gut.zeilen.join('\n');
  assert.equal(gut.ok, true, textGut);
  assert.match(textGut, /✓ LOKAL_SECRET_ENV: gesetzt/);
  assert.match(textGut, /✓ Lokaler Endpunkt: http:\/\/127\.0\.0\.1:11434\/v1/);
  assert.doesNotMatch(textGut, /super-geheim-lokal/);
  assert.ok(geseheneUrls.includes('http://127.0.0.1:11434/v1/models'));
  assert.ok(aufrufe.some((a) => a.at(-1) === 'codex'));

  // Unerreichbarer lokaler Endpunkt + fehlendes api_key_env -> nicht ok
  const schlechtFetch = (async (url: string) => {
    if (url.endsWith('/models')) return new Response('down', { status: 503 });
    return new Response('[]', { status: 200 });
  }) as unknown as typeof fetch;
  const down = await doctor(lokalWf, { ausfuehren: () => {}, holen: schlechtFetch, env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't', LOKAL_SECRET_ENV: 'x' }, node: '24.0.0' });
  assert.equal(down.ok, false);
  assert.match(down.zeilen.join('\n'), /✗ Lokaler Endpunkt: http:\/\/127\.0\.0\.1:11434\/v1: HTTP 503/);
  const ohneKey = await doctor(lokalWf, { ausfuehren: () => {}, holen: schlechtFetch, env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0' });
  assert.equal(ohneKey.ok, false);
  assert.match(ohneKey.zeilen.join('\n'), /✗ LOKAL_SECRET_ENV: fehlt/);
  assert.match(ohneKey.zeilen.join('\n'), /✗ Lokaler Endpunkt: http:\/\/127\.0\.0\.1:11434\/v1: LOKAL_SECRET_ENV fehlt in der Umgebung/);
});

test('doctor Stufe 10: prüft webhook_token_env (ohne Wert) und notify-send bei desktop = true', async () => {
  const benWf = join(tmpdir(), 'dirigent-doc-ben-' + Date.now() + '.md');
  writeFileSync(
    benWf,
    WORKFLOW.replace(
      '\n---\n',
      '\n[benachrichtigung]\nwebhook_url = "https://ntfy.example.com/dirigent"\nwebhook_token_env = "DOC_WEBHOOK_KEY"\ndesktop = true\n---\n',
    ),
  );
  const gut = await doctor(benWf, {
    ausfuehren: () => {},
    holen: holen([200], []),
    env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't', DOC_WEBHOOK_KEY: 'geheimer-webhook-wert' },
    node: '24.0.0',
  });
  const textGut = gut.zeilen.join('\n');
  assert.equal(gut.ok, true, textGut);
  assert.match(textGut, /✓ Webhook-Token: DOC_WEBHOOK_KEY \(gesetzt\)/);
  assert.match(textGut, /✓ Desktop-Benachrichtigung: notify-send/);
  assert.equal(textGut.includes('geheimer-webhook-wert'), false);

  const fehltNotify = await doctor(benWf, {
    ausfuehren: (b, a) => {
      if (a.at(-1) === 'notify-send') throw new Error('missing');
    },
    holen: holen([200], []),
    env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' },
    node: '24.0.0',
  });
  assert.equal(fehltNotify.ok, false);
  assert.match(fehltNotify.zeilen.join('\n'), /✗ Webhook-Token: DOC_WEBHOOK_KEY \(fehlt\)/);
  assert.match(fehltNotify.zeilen.join('\n'), /✗ Desktop-Benachrichtigung: notify-send fehlt/);
});

test('doctor Stufe 11: --selbstpruefung besteht ohne YOUTRACK_TOKEN und ohne Netzwerk', async () => {
  const selfWf = join(tmpdir(), 'dirigent-doc-self-' + Date.now() + '.md');
  writeFileSync(
    selfWf,
    WORKFLOW.replace(
      '\n---\n',
      '\n[rollen.planer]\nanbieter = "lokal"\nmodell = "qwen3"\nurl = "http://127.0.0.1:11434/v1"\napi_key_env = "FEHLT_ABSICHTLICH"\n\n[benachrichtigung]\nwebhook_url = "https://ntfy.example.com/dirigent"\nwebhook_token_env = "AUCH_FEHLEND"\n---\n',
    ),
  );
  let fetchAufrufe = 0;
  const r = await doctor(selfWf, {
    selbstpruefung: true,
    ausfuehren: () => {},
    holen: (async () => { fetchAufrufe++; return new Response('err', { status: 500 }); }) as unknown as typeof fetch,
    env: {}, // keinerlei Secrets gesetzt
    node: '24.0.0',
  });
  assert.equal(r.ok, true, r.zeilen.join('\n'));
  assert.equal(fetchAufrufe, 0);
  const txt = r.zeilen.join('\n');
  assert.match(txt, /– YOUTRACK_TOKEN: übersprungen \(Selbstprüfung\)/);
  assert.match(txt, /– Webhook-Token: übersprungen \(Selbstprüfung\)/);
  assert.match(txt, /✓ bwrap-Probe in der Hülle/);

  const calls: string[][] = [];
  const rOhneBwrap = await doctor(selfWf, {
    selbstpruefung: true,
    mitBwrapProbe: false,
    ausfuehren: (b, a) => { calls.push([b, ...a]); },
    env: {},
    node: '24.0.0',
  });
  assert.equal(rOhneBwrap.ok, true, rOhneBwrap.zeilen.join('\n'));
  assert.equal(calls.some((c) => c[0] === 'bwrap'), false);
  assert.match(rOhneBwrap.zeilen.join('\n'), /– bwrap-Probe in der Hülle: übersprungen \(Selbstprüfung\)/);
});

test('doctor: Schlüssel der Status-Seite fehlt → –, nie ✗; vorhanden → ✓, Wert nie in der Ausgabe', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-doctor-'));
  const wt = join(dir, 'wt');
  const wf = join(dir, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace('worktrees = "/pfad/zu/worktrees"', `worktrees = ${JSON.stringify(wt)}`));
  const o = { ausfuehren: () => {}, node: '22.18.0', selbstpruefung: true, mitBwrapProbe: false };
  const vorher = await doctor(wf, o);
  assert.equal(vorher.ok, true, vorher.zeilen.join('\n'));
  assert.match(vorher.zeilen.join('\n'), /– Schlüssel der Status-Seite: fehlt \(entsteht beim Dienststart oder mit `dirigent schluessel-link`\)/);
  const s = stelleSchluesselSicher(schluesselPfad(wt));
  const nachher = await doctor(wf, o);
  assert.match(nachher.zeilen.join('\n'), /✓ Schlüssel der Status-Seite: vorhanden/);
  assert.equal(nachher.zeilen.join('\n').includes(s), false);
  rmSync(dir, { recursive: true, force: true });
});

test('doctor: Claude Code älter als 2.1.295 → ⚠ (kein ✗), beim Dienst und als A; neuer, oder gleich → keine Zeile', async () => {
  const wf = join(mkdtempSync(join(tmpdir(), 'dirigent-doctor-alt-')), 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('isolation = "docker-sperre"', 'isolation = "streng"\nals_benutzer = "nobody"\npruefung = "npm test"'));
  for (const [pfad, sprache, version, muster] of [
    [datei, 'de', '2.1.200 (Claude Code)', /⚠ Claude Code: 2\.1\.200 ist älter als 2\.1\.295: Scheitert der Hook/], [datei, 'en', '2.1.200', /⚠ Claude Code: 2\.1\.200 is older than 2\.1\.295: if dirigent's hook fails/],
    [wf, 'de', '2.1.200', /⚠ Claude Code: 2\.1\.200 ist älter/], [datei, 'de', '2.1.295', null], [wf, 'de', '2.1.295', null],
  ] as const) {
    const gelesen: string[][] = [];
    const r = await doctor(pfad, { sprache, holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0',
      ausfuehren: (_b, a) => { if (a.includes('test -x "$1" || test -r "$1"')) throw new Error('zu'); },
      lesen: (b, a) => { gelesen.push([b, ...a]); return a.at(-1) === '--version' ? (b === 'claude' || a.at(-2) === 'claude' ? version : '9.9.9') : 'git@github.com:o/r.git'; } });
    const s = r.zeilen.join('\n');
    assert.equal(r.ok, true, s);
    if (muster) assert.match(s, muster); else assert.doesNotMatch(s, /Claude Code:/);
    const v = gelesen.filter((x) => x.at(-1) === '--version' && (x[0] === 'claude' || x.at(-2) === 'claude'));
    assert.equal(v.length, 1);
    assert.equal(v[0][0], pfad === wf ? '/usr/bin/sudo' : 'claude'); // mit als_benutzer zählt das claude von A
  }
});

// Stufe 7: Session-Benutzer. Als A dient „nobody“ (gibt es auf jedem Linux, id -u geht); ausgeführt wird nichts.
test('doctor Stufe 7: ohne als_benutzer ⚠ (Exit bleibt 0), mit als_benutzer alles als A über sudo -n, nie unter --selbstpruefung', async () => {
  const ohne = await doctor(datei, { ausfuehren: () => {}, holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0' });
  assert.equal(ohne.ok, true, ohne.zeilen.join('\n'));
  assert.match(ohne.zeilen.join('\n'), /⚠ Session-Benutzer: Sessions laufen als dein Benutzer und mit deinen Rechten: Sie können mit deinem GitHub-Login pushen und mergen .*README\.de\.md „Kosten und Risiken“\)/);
  assert.equal(ohne.zeilen.at(-1), 'Alles bereit.'); // ⚠ verhindert „bereit“ nicht
  const en = await doctor(datei, { sprache: 'en', ausfuehren: () => {}, holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0' });
  assert.match(en.zeilen.join('\n'), /⚠ Session user: .*with your rights: they can push and merge with your GitHub login .*not a security boundary\./);

  // Eigener, leerer Bereich: auf einem eingerichteten Rechner gibt es /var/lib/dirigent/code wirklich.
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-doctor-als-')));
  const ber = join(d, 'bereich');
  mkdirSync(ber, { mode: 0o755 });
  const wf = join(d, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "nobody"\nagent_bereich = "${ber}"\npruefung = "npm test"`));
  const aufrufe: string[][] = [];
  // lesen: origin des Dienst-Repos. Stufe 1: A braucht kein gh; ein altes gh-Login von A (hier „angemeldet“) ist nur ein Hinweis.
  const o = { holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0', lesen: (_b: string, a: string[]) => (a.at(-1) === '--version' ? '9.9.9' : 'git@github.com:o/r.git') };
  // Das HOME des Dienstes ist für A zu: nur diese Probe scheitert. claude fehlt beim Dienst: mit als_benutzer keine Pflicht.
  const gut = await doctor(wf, { ...o, ausfuehren: (b, a) => {
    aufrufe.push([b, ...a]);
    if (a.includes('test -x "$1" || test -r "$1"')) throw new Error('zu');
    if (b === 'sh' && a.at(-1) === 'claude') throw new Error('fehlt');
  } });
  const s = gut.zeilen.join('\n');
  assert.equal(gut.ok, true, s);
  for (const z of [/✓ Session-Benutzer nobody existiert/, /✓ sudo -n als Session-Benutzer/, /✓ Linger des Session-Benutzers/, new RegExp(`✓ agent/worktrees als Session-Benutzer: ${ber}/agent/worktrees`),
    /✓ Scope-Probe als Session-Benutzer/, /– node aus code\/ als Session-Benutzer: code\/ fehlt noch/, /✓ claude als Session-Benutzer: 9\.9\.9 \(getestet mit [\d.]+\)\n/, /✓ codex als Session-Benutzer: 9\.9\.9/,
    /✓ claude als Session-Benutzer angemeldet/, /✓ git-Identität/, /✓ origin des Dienst-Repos auf GitHub \(HTTPS\): https:\/\/github\.com\/o\/r\.git/, /✓ HOME des Dienstes für den Session-Benutzer verschlossen/,
    /– Werkzeug claude: für den Dienst nicht nötig \(läuft beim Session-Benutzer, geprüft weiter unten\)/, /– altes gh-Login des Session-Benutzers: wird nicht mehr gebraucht \(Push und PR macht der Dienst\); entfernen: sudo -u nobody -i gh auth logout/]) assert.match(s, z);
  assert.doesNotMatch(s, /⚠/);
  assert.doesNotMatch(s, /gh als Session-Benutzer|setup-git/);
  const sudo = aufrufe.filter((a) => a[0] === '/usr/bin/sudo');
  assert.ok(sudo.length >= 8);
  for (const a of sudo) assert.deepEqual(a.slice(1, 8), ['-n', '-H', '-u', 'nobody', '--', '/usr/bin/env', '-i'], a.join(' '));
  const endet = (...x: string[]) => sudo.some((a) => a.slice(-x.length).join(' ') === x.join(' '));
  assert.ok(endet('claude', 'auth', 'status') && !sudo.some((a) => a.at(-2) === 'gh' || (a.includes('gh') && a.includes('login'))));
  // Nur Status-Abfragen (codex login status), keine Anmeldung.
  // Stufe 3: agy login --status (agy als A) ist ebenfalls nur eine Statusabfrage.
  assert.ok(!aufrufe.some((a) => a.includes('-p') || (a.includes('login') && !['status', '--status'].includes(a.at(-1)!))), 'kein Modell-Aufruf, keine Anmeldung');
  assert.ok(endet('codex', 'login', 'status'));
  assert.match(s, /✓ codex als Session-Benutzer angemeldet/);
  assert.match(s, new RegExp(`✓ code/ und export/ gehören dem Dienst: ${ber}/code, ${ber}/export`));
  assert.ok(aufrufe.some((a) => a.join(' ') === 'test -e /var/lib/systemd/linger/nobody'));

  // Benutzer fehlt: ein ✗ mit dem Setup-Befehl, nichts per sudo; claude nicht angemeldet und fremder origin: ✗.
  const fehlt = await doctor(wf, { ...o, ausfuehren: (b, a) => { if (b === 'id' || b === '/usr/bin/sudo') aufrufe.push(['nachher', b, ...a]); if (b === 'id') throw new Error('x'); } });
  assert.equal(fehlt.ok, false);
  assert.match(fehlt.zeilen.join('\n'), /✗ Session-Benutzer nobody existiert: fehlt \(sudo bin\/setup-benutzer\.sh nobody\)/);
  assert.doesNotMatch(fehlt.zeilen.join('\n'), /sudo -n als/);
  const halb = await doctor(wf, { ...o, lesen: () => 'git@gitlab.com:o/r.git', ausfuehren: (_b, a) => { if (a.slice(-3).join(' ') === 'claude auth status' || a.some((x) => x.includes('gh auth status'))) throw new Error('x'); } });
  assert.match(halb.zeilen.join('\n'), /✗ claude als Session-Benutzer angemeldet/);
  assert.match(halb.zeilen.join('\n'), /✗ origin des Dienst-Repos auf GitHub \(HTTPS\): origin für session_benutzer nur über HTTPS\/GitHub/);
  assert.doesNotMatch(halb.zeilen.join('\n'), /altes gh-Login/); // ohne gh-Login von A keine Hinweiszeile

  // --selbstpruefung: nichts als A (auch keine bwrap-Probe als A).
  const calls: string[][] = [];
  const self = await doctor(wf, { selbstpruefung: true, ausfuehren: (b, a) => void calls.push([b, ...a]), env: {}, node: '24.0.0' });
  assert.equal(self.ok, true, self.zeilen.join('\n'));
  assert.equal(calls.some((c) => c[0] === '/usr/bin/sudo' || c[0] === 'id'), false);
  assert.match(self.zeilen.join('\n'), /– Session-Benutzer: übersprungen \(Selbstprüfung\)[\s\S]*– bwrap-Probe in der Hülle: übersprungen \(Selbstprüfung\)/);
});

// Stufe 2: das Bau-Werkzeug zur Lockdatei im Dienst-Repo muss als A laufen (pnpm/npm ✗), yarn nur Hinweis, vor code/ übersprungen.
test('doctor als_benutzer Stufe 2: Bau-Werkzeug zur Lockdatei als A; ohne als_benutzer keine Zeile', async () => {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-doctor-bau-'));
  const repo = join(d, 'repo');
  const ber = join(d, 'bereich');
  const nodeA = join(ber, 'code', `node-${process.version}`, 'bin', 'node');
  mkdirSync(join(repo, '.git'), { recursive: true });
  mkdirSync(dirname(nodeA), { recursive: true });
  chmodSync(ber, 0o755); // unabhängig von der umask: der Bereich ist Vorfahre des Spiegels (pruefeSpiegel)
  writeFileSync(nodeA, '');
  const text = WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('repo = "/pfad/zu/repo"', `repo = "${repo}"`);
  const wf = join(d, 'WORKFLOW.md');
  const lock = (n: string) => { for (const f of ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']) rmSync(join(repo, f), { force: true }); writeFileSync(join(repo, n), ''); };
  const alt = process.env.YOUTRACK_TOKEN;
  process.env.YOUTRACK_TOKEN = 't';
  const lauf = async (geht: boolean, mitAls = true) => {
    writeFileSync(wf, mitAls ? text.replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "nobody"\nagent_bereich = "${ber}"`) : text);
    const bau: string[] = [];
    const r = await doctor(wf, { holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0', lesen: () => 'git@github.com:o/r.git',
      ausfuehren: (b, a) => {
        if (b === '/usr/bin/sudo' && a.at(-1) === '--version') { bau.push(a.at(-2)!); if (!geht) throw new Error('fehlt'); }
        if (a.includes('/usr/bin/test')) throw Object.assign(new Error('nicht beschreibbar'), { status: 1 }); // Dienst-Repo
        if (a.includes('test -x "$1" || test -r "$1"')) throw new Error('zu');
      } });
    return { s: r.zeilen.join('\n'), ok: r.ok, bau };
  };
  try {
    lock('pnpm-lock.yaml');
    let r = await lauf(true);
    assert.equal(r.ok, true, r.s);
    assert.deepEqual(r.bau, ['pnpm']);
    assert.match(r.s, /✓ Bau-Werkzeug als Session-Benutzer \(pnpm, aus der Lockdatei\)\n/);
    r = await lauf(false);
    assert.equal(r.ok, false);
    assert.match(r.s, /✗ Bau-Werkzeug als Session-Benutzer \(pnpm, aus der Lockdatei\): fehlt: dirigent kopiert beim Start das pnpm aus dem PATH des Dienstes/);
    lock('package-lock.json');
    r = await lauf(false);
    assert.deepEqual([r.ok, r.bau], [false, ['npm']]);
    assert.match(r.s, /✗ Bau-Werkzeug als Session-Benutzer \(npm, aus der Lockdatei\): fehlt: dirigent kopiert beim Start das npm neben dem node des Dienstes/);
    assert.doesNotMatch(r.s, /– npm als Session-Benutzer/); // aufbau „npm ci“: keine zweite Hinweiszeile
    lock('yarn.lock');
    r = await lauf(false);
    assert.equal(r.ok, true, r.s);
    assert.match(r.s, /– Bau-Werkzeug als Session-Benutzer \(yarn, aus der Lockdatei\): yarn wird für den Session-Benutzer noch nicht bereitgestellt/);
    lock('pnpm-lock.yaml');
    rmSync(nodeA);
    r = await lauf(false);
    assert.deepEqual([r.ok, r.bau], [true, []]);
    assert.match(r.s, /– Bau-Werkzeug als Session-Benutzer \(pnpm, aus der Lockdatei\): code\/ fehlt noch/);
    r = await lauf(false, false);
    assert.deepEqual(r.bau, []);
    assert.doesNotMatch(r.s, /Bau-Werkzeug/);
  } finally {
    if (alt === undefined) delete process.env.YOUTRACK_TOKEN; else process.env.YOUTRACK_TOKEN = alt;
    rmSync(d, { recursive: true, force: true });
  }
});

// Echte Shell für die Ortsprüfung (ohne sudo, PATH ohne die Systemordner des Rechners); jedes andere Programm wird nur notiert.
test('doctor als_benutzer: als A startet nur, was keine Session ändern kann; Paketmanager aus ~/.local nur gesucht, Link aus ~/.local hinaus ✗', async (t) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-doctor-ort-')));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const ber = join(d, 'bereich');
  const agent = join(ber, 'agent');
  const lokal = join(agent, '.local/bin');
  const nodeA = join(ber, 'code', `node-${process.version}`, 'bin', 'node');
  const repo = join(d, 'repo');
  const sys = join(d, 'sys');
  const programm = (p: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, '#!/bin/sh\n', { mode: 0o755 }); return p; };
  for (const x of [lokal, sys, join(repo, '.git')]) mkdirSync(x, { recursive: true });
  programm(nodeA);
  for (const x of ['sh', 'readlink', 'git']) symlinkSync(`/usr/bin/${x}`, join(sys, x));
  const wf = join(d, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('repo = "/pfad/zu/repo"', `repo = "${repo}"`)
    .replace('isolation = "docker-sperre"', `isolation = "streng"\nisolation_pfade = ["${join(d, 'frei')}", "${join(d, 'genau/claude')}"]\nals_benutzer = "nobody"\nagent_bereich = "${ber}"`));
  const lauf = async (lock: string) => {
    for (const f of ['pnpm-lock.yaml', 'package-lock.json', 'yarn.lock']) rmSync(join(repo, f), { force: true });
    writeFileSync(join(repo, lock), '');
    const gestartet: string[] = [];
    const r = await doctor(wf, { holen: holen([200], []), env: { YOUTRACK_TOKEN: 't' }, node: '24.0.0', lesen: () => 'git@github.com:o/r.git', ausfuehren: (b, a) => {
      if (b !== '/usr/bin/sudo') return;
      const rest = a.slice(a.indexOf('-i') + 1);
      const i = rest.findIndex((x) => !x.includes('='));
      if (rest[i] === 'sh' && /command -v "\$1"/.test(rest[i + 2])) execFileSync('/usr/bin/env', ['-i', ...rest.slice(0, i).map((x) => x.replace('/usr/local/bin:/usr/bin:/bin', sys)), ...rest.slice(i)], { stdio: 'ignore' });
      else gestartet.push(rest.slice(i).join(' '));
    } });
    return { s: r.zeilen.join('\n'), gestartet, startet: (w: string) => gestartet.some((x) => x.startsWith(`${w} `)) };
  };
  const link = (name: string, ziel: string) => { rmSync(join(lokal, name), { force: true }); symlinkSync(ziel, join(lokal, name)); };
  // Anbieter in ~/.local (wie deren Installer): wird gestartet. Paketmanager dort: nur gesucht.
  link('claude', programm(join(agent, '.local/share/claude/versions/1')));
  link('codex', programm(join(agent, '.local/lib/node_modules/@openai/codex/bin/codex.js')));
  for (const [lock, w] of [['yarn.lock', 'yarn'], ['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm']]) {
    programm(join(lokal, w));
    const r = await lauf(lock);
    assert.match(r.s, new RegExp(`^– Bau-Werkzeug als Session-Benutzer \\(${w}, aus der Lockdatei\\): gefunden, aber nicht ausgeführt`, 'm'));
    assert.equal(r.startet(w), false, r.gestartet.join('\n'));
    assert.ok(r.startet('claude') && r.startet('codex'), r.s);
  }
  // pnpm aus code/ (vor ~/.local im PATH): wird gestartet.
  programm(join(ber, 'code/pnpm-1/bin/pnpm'));
  symlinkSync('pnpm-1', join(ber, 'code/pnpm'));
  const c = await lauf('pnpm-lock.yaml');
  assert.ok(c.startet('pnpm') && /^✓ Bau-Werkzeug .*\(pnpm/m.test(c.s), c.s);
  // Link hinaus, in den beschreibbaren pnpm-Speicher, in isolation_pfade, auch über einen zweiten Link: nie gestartet, ✗ mit Grund.
  link('zwischen', programm(join(agent, 'go/bin/claude')));
  for (const ziel of [join(agent, 'go/bin/claude'), join(lokal, 'zwischen'), programm(join(agent, '.local/share/pnpm/claude')), programm(join(d, 'frei/claude')), programm(join(d, 'genau/claude'))]) { // letzter Fall: der Eintrag ist die Programmdatei selbst
    link('claude', ziel);
    const r = await lauf('pnpm-lock.yaml');
    assert.equal(r.startet('claude'), false, ziel);
    assert.match(r.s, /^✗ claude als Session-Benutzer: führt an eine Stelle, die Sessions ändern können/m);
    assert.match(r.s, /^– claude als Session-Benutzer angemeldet: übersprungen/m);
  }
  rmSync(join(lokal, 'claude'));
  assert.match((await lauf('pnpm-lock.yaml')).s, /^✗ claude als Session-Benutzer: nein/m);
});

test('werkzeugeAusBefehl: erstes Wort je Teilbefehl; ohne Quote-Inhalte, ||-Zweig, VAR=wert, Pfade, $…, Shell-Wörter', () => {
  assert.deepEqual(werkzeugeAusBefehl('pnpm install --offline && pnpm turbo run build --filter=web'), ['pnpm']);
  assert.deepEqual(werkzeugeAusBefehl('npm ci'), ['npm']);
  assert.deepEqual(werkzeugeAusBefehl('FOO=1 make build && ./x'), ['make']);
  assert.deepEqual(werkzeugeAusBefehl('sh scripts/a.sh'), ['sh']);
  assert.deepEqual(werkzeugeAusBefehl('psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f db/schema.sql'), ['psql']);
  assert.deepEqual(werkzeugeAusBefehl(`printf 'a | grep x' | tee y; echo "z; erfunden w"`), ['tee']);
  assert.deepEqual(werkzeugeAusBefehl('npm ci || rettung && cd web; /usr/bin/env x; $X y; [ -f a ] && true'), ['npm']);
  assert.deepEqual(werkzeugeAusBefehl('npm ci && command -v pnpm; read x; umask 077; unset Y; . ./env; source a'), ['npm']);
});

// Ein Werkzeug, das erst der Aufbau erzeugt (turbo), und fehlende Programme sind nur Hinweise: doctor bleibt ok.
test('doctor als_benutzer: Programme aus aufbau/testdb_schema nur als Hinweis (–), --offline-Hinweis, für A offenes HOME ✗', async () => {
  const wf = join(mkdtempSync(join(tmpdir(), 'dirigent-doctor-hinweis-')), 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('isolation = "docker-sperre"', 'isolation = "streng"\nals_benutzer = "nobody"')
    .replace('aufbau = "npm ci"', `aufbau = 'pnpm install --offline && turbo build || rettung'`)
    .replace('testdb_ab = "npm run db:down"', `testdb_ab = "npm run db:down"\ntestdb_schema = 'psql "$TEST_DATABASE_URL" -f db/schema.sql'`));
  const fehlt = new Set(['pnpm', 'turbo', 'psql']);
  const geprueft: string[] = [];
  const homes: string[] = [];
  const lauf = (homeOffen: boolean) => doctor(wf, { holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0',
    lesen: (_b, a) => (a.includes('--null') ? '\0!/usr/bin/gh auth git-credential\0' : 'git@github.com:o/r.git'),
    ausfuehren: (_b, a) => {
      if (a.includes('command -v "$1"')) { geprueft.push(a.at(-1)!); if (fehlt.has(a.at(-1)!)) throw new Error('fehlt'); }
      if (a.includes('test -x "$1" || test -r "$1"')) { homes.push(a.at(-1)!); if (!homeOffen) throw new Error('zu'); }
    } });
  // HOME aus der Benutzerdatenbank, nicht aus $HOME (wie getent im Setup).
  // Den Token liest der YouTrack-Abruf aus der Prozessumgebung: hier selbst setzen, damit der Test nicht von der Reihenfolge abhängt.
  const alt = { HOME: process.env.HOME, YOUTRACK_TOKEN: process.env.YOUTRACK_TOKEN };
  process.env.HOME = join(tmpdir(), 'anderes-home');
  process.env.YOUTRACK_TOKEN = 't';
  let zu: Awaited<ReturnType<typeof lauf>>;
  try { zu = await lauf(false); } finally {
    for (const [k, v] of Object.entries(alt)) { if (v === undefined) delete process.env[k]; else process.env[k] = v; }
  }
  assert.deepEqual(homes, [userInfo().homedir]);
  const s = zu.zeilen.join('\n');
  assert.equal(zu.ok, true, s);
  for (const w of fehlt) assert.match(s, new RegExp(`– ${w} als Session-Benutzer: fehlt \\(steht in aufbau/testdb_schema; nur Hinweis\\)`));
  assert.ok(!geprueft.includes('rettung'), 'Zweig nach || wird nicht geprüft');
  assert.match(s, /– Paket-Speicher von nobody kann anfangs leer sein; ohne --offline in aufbau füllt ihn der erste Aufbau/);
  assert.match(s, /✓ HOME des Dienstes für den Session-Benutzer verschlossen/);
  const offen = await lauf(true);
  assert.equal(offen.ok, false);
  assert.match(offen.zeilen.join('\n'), /✗ HOME des Dienstes für den Session-Benutzer verschlossen: nein, nobody kommt hinein \(Gruppe, ACL oder Modus; sudo bin\/setup-benutzer\.sh nobody nennt den Grund\)/);
});

test('doctor: Prüfer-Anmeldung je konfiguriertem Prüfer (codex, claude): ✓ mit Anmeldung im Prüfer-Heim, sonst ✗ mit Befehl (rot); mit als_benutzer keine Zeile', async () => {
  const leer = mkdtempSync(join(tmpdir(), 'dirigent-doctor-leer-'));
  try {
    const mit = await doctor(datei, { ausfuehren: () => {}, holen: holen([200], []), env: { ...process.env, DIRIGENT_PRUEFER_HEIM: heim }, node: '22.18.0' });
    assert.match(mit.zeilen.join('\n'), /✓ Prüfer-Anmeldung codex/);
    const ohne = await doctor(datei, { ausfuehren: () => {}, holen: holen([200], []), env: { ...process.env, DIRIGENT_PRUEFER_HEIM: leer }, node: '22.18.0' });
    assert.equal(ohne.ok, false);
    assert.match(ohne.zeilen.join('\n'), /✗ Prüfer-Anmeldung codex: fehlt: dirigent pruefer-login codex/);
    const en = await doctor(datei.replace('WORKFLOW.md', 'fehlt.md'), { ausfuehren: () => {}, env: { ...process.env, LANG: 'en_US.UTF-8', DIRIGENT_PRUEFER_HEIM: leer }, node: '22.18.0' });
    assert.doesNotMatch(en.zeilen.join('\n'), /pruefer-login/); // ohne Konfiguration keine Prüfer
  } finally { rmSync(leer, { recursive: true, force: true }); }
});

test('doctor: Antigravity-Anmeldung fragt agy login --status in der Prüfer-Hülle; Selbstprüfung überspringt', async () => {
  const aufrufe: string[][] = [];
  const agyNein = (b: string, a: string[]) => { aufrufe.push([b, ...a]); if (b === 'bwrap' && a.at(-1) === '--status') throw new Error('nicht angemeldet'); };
  const r = await doctor(datei, { ausfuehren: agyNein, holen: holen([200], []), env: process.env, node: '22.18.0' });
  assert.match(r.zeilen.join('\n'), /✗ Antigravity-Anmeldung: fehlt: dirigent pruefer-login agy/);
  const a = aufrufe.find((x) => x.at(-1) === '--status')!;
  assert.deepEqual(a.slice(-4), ['--', 'agy', 'login', '--status']);
  assert.ok(a.includes('--clearenv'));
  const ja = await doctor(datei, { ausfuehren: () => {}, holen: holen([200], []), env: process.env, node: '22.18.0' });
  assert.match(ja.zeilen.join('\n'), /✓ Antigravity-Anmeldung/);
  const selbst = await doctor(datei, { ausfuehren: agyNein, holen: holen([200], []), env: process.env, node: '22.18.0', selbstpruefung: true });
  assert.doesNotMatch(selbst.zeilen.join('\n'), /✗ Antigravity-Anmeldung/);
});

// Spiegel des Session-Benutzers: dieselbe Vertrauensprüfung wie vor jedem git-Zugriff (pruefeSpiegel); fehlt er noch, nur „–“.
test('doctor als_benutzer: Spiegel fehlt → –, vertrauenswürdig → ✓, Gruppen-/Fremdschreibrecht → ✗', async () => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-doctor-spiegel-')));
  const ber = join(d, 'bereich');
  mkdirSync(ber, { mode: 0o755 });
  const wf = join(d, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "nobody"\nagent_bereich = "${ber}"`));
  const o = { holen: holen([200, 200, 200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0', lesen: () => 'git@github.com:o/r.git',
    ausfuehren: (_b: string, a: string[]) => { if (a.includes('test -x "$1" || test -r "$1"')) throw new Error('zu'); } };
  try {
    const sp = join(ber, 'spiegel.git');
    const vorher = (await doctor(wf, o)).zeilen.join('\n');
    assert.match(vorher, /– Spiegel für den Session-Benutzer vertrauenswürdig: noch nicht angelegt \(entsteht beim ersten Ticket\)/);
    mkdirSync(sp, { mode: 0o755 });
    chmodSync(sp, 0o755);
    const gut = await doctor(wf, o);
    assert.match(gut.zeilen.join('\n'), new RegExp(`✓ Spiegel für den Session-Benutzer vertrauenswürdig: ${sp.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&')}`));
    chmodSync(sp, 0o775);
    const kaputt = await doctor(wf, o);
    assert.equal(kaputt.ok, false);
    assert.match(kaputt.zeilen.join('\n'), /✗ Spiegel für den Session-Benutzer vertrauenswürdig: Spiegel .* nicht vertrauenswürdig: .*spiegel\.git \(Modus 775\)/);
  } finally { rmSync(d, { recursive: true, force: true }); }
});

// Stufe 3: N10/N11/K5/C5 – Session-Benutzer fehlt oder ohne sudo-Regel → bwrap-Probe „–“; login:agy als A in der Hülle (agyAlsA);
// credential helper für HTTPS-origin; Sprache aus der Option des Installers.
test('doctor Stufe 3: bwrap-Probe ohne A übersprungen, login:agy als A, credential helper bei HTTPS-origin, sprache-Option', async () => {
  const wf = join(mkdtempSync(join(tmpdir(), 'dirigent-doctor-s3-')), 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('isolation = "docker-sperre"', 'isolation = "streng"\nals_benutzer = "nobody"'));
  const o = { holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0' };
  for (const fehlt of ['id', '/usr/bin/sudo']) {
    const aufrufe: string[] = [];
    const r = await doctor(wf, { ...o, lesen: () => 'git@github.com:o/r.git', ausfuehren: (b) => { aufrufe.push(b); if (b === fehlt) throw new Error('x'); } });
    assert.match(r.zeilen.join('\n'), /– bwrap-Probe in der Hülle: übersprungen \(Session-Benutzer fehlt noch\)/, fehlt);
    assert.equal(r.ok, false);
    assert.ok(!aufrufe.includes('bwrap'));
  }
  const sudo: string[][] = [];
  const gut = await doctor(wf, { ...o, lesen: (_b, a) => (a.includes('--global') ? '!/usr/bin/gh auth git-credential' : 'https://github.com/o/r.git'),
    ausfuehren: (b, a) => { if (b === '/usr/bin/sudo') sudo.push(a); if (a.includes('test -x "$1" || test -r "$1"')) throw new Error('zu'); } });
  const s = gut.zeilen.join('\n');
  assert.match(s, /✓ Antigravity-Anmeldung als Session-Benutzer/);
  const agy = sudo.find((a) => a.slice(-3).join(' ') === 'agy login --status')!;
  assert.ok(agy, 'agy als A');
  const i = agy.indexOf('--dev-bind');
  assert.match(agy[i - 1], /\/bwrap$/);
  assert.deepEqual(agy.slice(i, i + 4), ['--dev-bind', '/', '/', '--tmpfs']);
  assert.match(agy[i + 4], /^\/run\/user\/\d+$/);
  assert.match(s, /✓ git-Anmeldung über gh für https:\/\/github\.com \(credential helper\)/);
  const ohneHelfer = await doctor(wf, { ...o, sprache: 'en', lesen: (_b, a) => (a.includes('--global') ? '' : 'https://github.com/o/r.git'), ausfuehren: () => {} });
  // Codex Runde 1: nur Hinweis, nie ✗ (ein anderer Helper soll eine laufende Installation nicht rot machen).
  assert.match(ohneHelfer.zeilen.join('\n'), /– git login via gh for https:\/\/github\.com \(credential helper\): gh helper not set \(hint only; another credential helper works too\): gh auth setup-git/);
  assert.doesNotMatch(ohneHelfer.zeilen.join('\n'), /✗ git login via gh/);
  // SSH-origin (ohne als_benutzer erlaubt): keine Helfer-Zeile.
  const ssh = await doctor(datei, { ...o, lesen: () => 'git@github.com:o/r.git', ausfuehren: () => {} });
  assert.doesNotMatch(ssh.zeilen.join('\n'), /credential helper/);
});

test('uidVon: fehlender Benutzer → eigene Meldung je Sprache (stderr von id wird nicht durchgereicht)', async () => {
  const { uidVon } = await import('./als-benutzer.ts');
  assert.throws(() => uidVon('dirigent-gibts-nicht-xyz'), /^Error: Session-Benutzer dirigent-gibts-nicht-xyz fehlt$/);
  assert.throws(() => uidVon('dirigent-gibts-nicht-xyz', 'en'), /^Error: session user dirigent-gibts-nicht-xyz missing$/);
});

// Kopplung doctor.ts ↔ lauf.ts: doctor gewinnt den bwrap-Rohfehler für den AppArmor-Hinweis per Regex aus der Meldung von pruefeDockerSperre
// zurück. lauf.ts (Kern) bleibt unverändert; dieser Test scheitert, wenn sich das Meldungsformat dort ändert.
test('pruefeDockerSperre: Meldungsformat festgenagelt (doctor holt daraus den bwrap-Fehler)', async () => {
  const { pruefeDockerSperre } = await import('./lauf.ts');
  const grund = pruefeDockerSperre(() => { throw new Error('bwrap: setting up uid map: Permission denied'); })!;
  assert.match(grund, /^Docker-Sperre wirkt nicht, keine Sessions: `[^`]+` scheitert \(bwrap: setting up uid map: Permission denied\)\. bwrap installiert und unprivilegierte User-Namespaces erlaubt\?$/);
  assert.equal(/scheitert \((.*)\)\. bwrap installiert/.exec(grund)?.[1], 'bwrap: setting up uid map: Permission denied');
});

test('pruefeSpiegel: Gründe (Besitzer/Modus/Symlink) je Sprache', async () => {
  const { pruefeSpiegel } = await import('./arbeitsplatz.ts');
  const d = mkdtempSync(join(tmpdir(), 'dirigent-spiegel-sprache-'));
  chmodSync(d, 0o777);
  await assert.rejects(pruefeSpiegel(join(d, 'spiegel.git'), 'en'), /^Error: mirror .* not trustworthy: .* \(mode 777\)$/);
  await assert.rejects(pruefeSpiegel(join(d, 'spiegel.git')), /Spiegel .* nicht vertrauenswürdig: .* \(Modus 777\)$/);
  rmSync(d, { recursive: true, force: true });
});

test('doctor: min_ram_gb über dem RAM des Rechners → ✗ (es startete nie ein Ticket); sonst keine Zeile; Selbstprüfung überspringt', async () => {
  const wf = join(mkdtempSync(join(tmpdir(), 'dirigent-doctor-ram-')), 'WORKFLOW.md');
  writeFileSync(wf, KONFIG); // min_ram_gb = 10
  const mit = (hostRamGb: () => number, extra = {}) => doctor(wf, { ausfuehren: () => {}, holen: holen([200], []), env: process.env, node: '22.18.0', hostRamGb, ...extra });
  const klein = await mit(() => 6.2);
  assert.equal(klein.ok, false);
  assert.match(klein.zeilen.join('\n'), /✗ RAM reicht für min_ram_gb: Rechner hat 6\.2 GB, min_ram_gb = 10: so startet nie ein Ticket/);
  for (const r of [await mit(() => 16), await mit(() => { throw new Error('kein meminfo'); }), await mit(() => 6.2, { selbstpruefung: true })]) assert.doesNotMatch(r.zeilen.join('\n'), /RAM reicht/);
});

test('doctor merge: "dirigent" ohne PR-Workflow → ✗; "github" oder Schlüssel fehlt → ⚠ nur bei Branch-Schutz 403/404, sonst (Schutz da, Netzfehler) keine Zeile', async () => {
  const ord = mkdtempSync(join(tmpdir(), 'dirigent-doctor-merge-'));
  const repo = join(ord, 'repo');
  const origin = join(ord, 'origin.git');
  const git = (cwd: string, ...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...a], { cwd, stdio: 'ignore' });
  git(ord, 'init', '-q', '--bare', '-b', 'main', origin);
  git(ord, 'clone', '-q', origin, repo);
  const wf = join(ord, 'WORKFLOW.md');
  const o = { holen: holen([200, 200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0', lesen: (_b: string, a: string[]) => (a.includes('remote.origin.url') ? 'git@github.com:o/r.git' : '') };
  writeFileSync(wf, WORKFLOW.replace('repo = "/pfad/zu/repo"', `repo = "${repo}"`).replace(/^---\n/, '---\nmerge = "dirigent"\n'));
  const mitCi = async (sprache?: 'en') => { const r = await doctor(wf, { ...o, sprache, holen: holen([200, 200], []), ausfuehren: () => {} }); return [r.ok, r.zeilen.find((z) => /Merge-Modus|Merge mode/.test(z))]; };
  // origin/main fehlt noch: keine Aussage, nicht rot.
  assert.deepEqual(await mitCi(), [true, '– Merge-Modus: CI nicht prüfbar (origin/main fehlt oder das Dienst-Repo ist nicht sicher lesbar)']);
  git(repo, 'checkout', '-q', '-b', 'main');
  git(repo, 'commit', '-q', '--allow-empty', '-m', 'leer');
  git(repo, 'push', '-q', 'origin', 'main');
  mkdirSync(join(repo, '.github', 'workflows'), { recursive: true });
  writeFileSync(join(repo, '.github', 'workflows', 'ci.yaml'), 'on: [pull_request]\n'); // nur im Arbeitsbaum: zählt nicht
  const ohneCi = await mitCi();
  assert.equal(ohneCi[0], false);
  assert.match(String(ohneCi[1]), /^✗ Merge-Modus: merge = "dirigent", aber kein Workflow unter \.github\/workflows auf origin\/main startet auf pull_request: CI einrichten/);
  git(repo, 'add', '.');
  git(repo, 'commit', '-q', '-m', 'ci');
  git(repo, 'push', '-q', 'origin', 'main');
  assert.deepEqual(await mitCi(), [true, '✓ Merge-Modus: merge = "dirigent", CI auf pull_request: ci.yaml (origin/main)']);
  rmSync(origin, { recursive: true });
  assert.deepEqual(await mitCi('en'), [true, '✓ Merge mode: merge = "dirigent", CI on pull_request: ci.yaml (origin/main) (state may be outdated, git fetch failed)']);
  // Ohne Schlüssel: Branch-Schutz der Basis über gh api (nur Antwort 403/404 zählt).
  writeFileSync(wf, WORKFLOW.replace('repo = "/pfad/zu/repo"', `repo = "${repo}"`));
  const mit = (fehler?: string) => doctor(wf, { ...o, holen: holen([200, 200], []), ausfuehren: (b, a) => { if (b === 'gh' && a[0] === 'api' && fehler) throw new Error(fehler); } });
  for (const f of ['gh: Branch not protected (HTTP 404)', 'gh: Upgrade to GitHub Pro or make this repository public to enable this feature. (HTTP 403)']) {
    const r = await mit(f);
    assert.ok(r.zeilen.includes('⚠ Merge-Modus: merge = "github" (Standard), aber main hat keinen Branch-Schutz: GitHubs Auto-Merge merged dann ohne Prüfungen. Auf der Status-Seite unter „Wo es anhält“ „Ich merge selbst“ oder „dirigent merged nach grünen Prüfungen“ wählen'), r.zeilen.join('\n'));
    assert.equal(r.ok, true, r.zeilen.join('\n'));
  }
  // merge = "github" ausdrücklich: gleiche Warnung; "selbst": keine Abfrage, keine Zeile.
  writeFileSync(wf, WORKFLOW.replace('repo = "/pfad/zu/repo"', `repo = "${repo}"`).replace(/^---\n/, '---\nmerge = "github"\n'));
  assert.match((await mit('gh: Branch not protected (HTTP 404)')).zeilen.join('\n'), /⚠ Merge-Modus: merge = "github"/);
  writeFileSync(wf, WORKFLOW.replace('repo = "/pfad/zu/repo"', `repo = "${repo}"`).replace(/^---\n/, '---\nmerge = "selbst"\n'));
  assert.doesNotMatch((await mit('gh: Branch not protected (HTTP 404)')).zeilen.join('\n'), /Merge-Modus/);
  writeFileSync(wf, WORKFLOW.replace('repo = "/pfad/zu/repo"', `repo = "${repo}"`));
  for (const f of [undefined, 'error connecting to api.github.com', 'gh: Server Error (HTTP 502)']) assert.doesNotMatch((await mit(f)).zeilen.join('\n'), /Merge-Modus/, String(f));
  const aufrufe: string[] = [];
  await doctor(wf, { ...o, holen: holen([200, 200], []), ausfuehren: (b, a) => void aufrufe.push([b, ...a].join(' ')) });
  assert.ok(aufrufe.includes('gh api repos/o/r/branches/main/protection --silent'), aufrufe.join('\n'));
  rmSync(ord, { recursive: true, force: true });
});

test('doctor als_benutzer mit merge = "dirigent": kein Fetch, solange das Dienst-Repo für A beschreibbar ist', async (t) => {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-doctor-ci-als-')));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const ber = join(d, 'bereich');
  mkdirSync(ber, { mode: 0o755 });
  const repo = join(d, 'repo');
  const marke = join(d, 'marke');
  execFileSync('git', ['init', '-q', '-b', 'main', repo]);
  execFileSync('git', ['-C', repo, 'remote', 'add', 'origin', 'ssh://git@example.invalid/o/r.git']);
  execFileSync('git', ['-C', repo, 'config', 'core.sshCommand', `touch ${marke}; false`]);
  const wf = join(d, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('repo = "/pfad/zu/repo"', `repo = "${repo}"`).replace(/^---\n/, '---\nmerge = "dirigent"\n')
    .replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "nobody"\nagent_bereich = "${ber}"`));
  const lauf = async (beschreibbar: boolean) => (await doctor(wf, { holen: holen([200, 200], []), env: { YOUTRACK_TOKEN: 't' }, node: '24.0.0', lesen: () => 'git@github.com:o/r.git',
    ausfuehren: (_b, a) => { if (!beschreibbar && a.includes('/usr/bin/test')) throw Object.assign(new Error('nein'), { status: 1 }); } })).zeilen.join('\n');
  assert.match(await lauf(true), /✗ Dienst-Repo für den Session-Benutzer[\s\S]*– Merge-Modus: CI nicht prüfbar/);
  assert.equal(existsSync(marke), false);
  assert.match(await lauf(false), /✓ Dienst-Repo für den Session-Benutzer[\s\S]*– Merge-Modus: CI nicht prüfbar/);
  assert.equal(existsSync(marke), true, 'Gegenprobe: mit sicherem Repo läuft der Fetch');
});

test('doctor: Version je genutztem Werkzeug; neuer ✓, nicht lesbar ⚠ (bleibt bereit), git unter dem Minimum ✗; Selbstprüfung fragt nicht', async () => {
  const mit = (version: (w: string) => string, extra = {}) => doctor(datei, { holen: holen([200], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0', ausfuehren: () => {},
    lesen: (b, a) => (a.at(-1) === '--version' ? version(b) : 'git@github.com:o/r.git'), ...extra });
  const gut = await mit(() => '9.9.9');
  for (const w of Object.keys(WERKZEUGE)) assert.ok(gut.zeilen.includes(`✓ Werkzeug ${w}: 9.9.9 (getestet mit ${WERKZEUGE[w].geprueft})`), w);
  const unlesbar = await mit((w) => { if (w === 'gh') throw new Error('Frist'); return '9.9.9'; }, { sprache: 'en' });
  assert.equal(unlesbar.ok, true);
  assert.ok(unlesbar.zeilen.includes('⚠ Tool gh: version not readable'), unlesbar.zeilen.join('\n'));
  const alt = await mit((w) => (w === 'git' ? 'git version 2.17.1' : '9.9.9'));
  assert.equal(alt.ok, false);
  assert.ok(alt.zeilen.includes('✗ Werkzeug git: 2.17.1 ist zu alt, nötig ab 2.18 (git status --no-renames); aktualisieren'), alt.zeilen.join('\n'));
  const selbst = await mit(() => assert.fail('Abfrage in der Selbstprüfung'), { selbstpruefung: true });
  assert.ok(selbst.zeilen.includes('✓ Werkzeug git'));
});

test('doctor: ✗ nennt den nächsten Befehl (Werkzeug, gh-Login, Linger, git-Identität, Logins); abgelehnte Konfiguration in ihrer Sprache', async () => {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-doctor-naechster-'));
  const wf = join(d, 'WORKFLOW.md');
  const als = WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('isolation = "docker-sperre"', `isolation = "streng"\nals_benutzer = "nobody"\nagent_bereich = "${join(d, 'bereich')}"`);
  writeFileSync(wf, als);
  const o = { env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't', LANG: 'C' }, node: '24.0.0', lesen: () => '9.9.9' };
  const s = (await doctor(wf, { ...o, holen: holen([200], []), ausfuehren: (b, a) => {
    if ((b === 'sh' && a.at(-1) === 'bwrap') || b === 'gh' || b === 'test' || a.includes('status') || a.some((x) => x.startsWith('git config user.name'))) throw new Error('x');
  } })).zeilen;
  for (const z of ['✗ Werkzeug bwrap: fehlt: sudo apt install bubblewrap (Debian/Ubuntu; sonst über die Paketverwaltung der Distribution)', '✗ gh angemeldet: nein: gh auth login --git-protocol https --web',
    '✗ Linger des Session-Benutzers (eigener Benutzer-systemd): sudo loginctl enable-linger nobody', '✗ git-Identität als Session-Benutzer (user.name, user.email): fehlt (sudo bin/setup-benutzer.sh nobody)',
    '✗ claude als Session-Benutzer angemeldet: nein: dirigent installieren (führt durch die Anmeldung)']) assert.ok(s.includes(z), `${z}\n${s.join('\n')}`);
  const claude = (await doctor(datei, { ...o, holen: holen([200], []), ausfuehren: (b, a) => { if (b === 'sh' && a.at(-1) === 'claude') throw new Error('x'); } })).zeilen;
  assert.ok(claude.includes('✗ Werkzeug claude: fehlt: curl -fsSL https://claude.ai/install.sh | bash'), claude.join('\n'));
  writeFileSync(wf, als.replace(/^repo = .*$/m, ''));
  assert.match((await doctor(wf, { ...o, ausfuehren: () => {} })).zeilen.join('\n'), /✗ Konfiguration: .*\n[\s\S]*Nicht bereit/);
  rmSync(d, { recursive: true, force: true });
});

test('doctor [staging]: Workflow bzw. Umgebung vorhanden ✓, sonst ✗ mit den vorhandenen Namen; von Actions gefüllt ✗; gh-Fehler –; vier Namen und aus: keine Zeile, kein gh', async () => {
  const wf = join(mkdtempSync(join(tmpdir(), 'dirigent-doctor-staging-')), 'WORKFLOW.md');
  let rufe = 0;
  const gh = async (a: string[]) => {
    rufe++;
    return a.includes('graphql') ? '["Production – ui",true,"https://ui.vercel.app"]\n["staging",true,"https://github.com/o/r/actions/runs/5/job/6"]\n["neu",false,null]\n' : '".github/workflows/deploy.yml"\n".github/workflows/ci.yaml"\n"dynamic/x/y"\n';
  };
  const mit = async (block: string | null, sprache?: 'en', g: typeof gh = gh) => {
    writeFileSync(wf, block === null ? WORKFLOW : WORKFLOW.replace(/^aktiv = true\nbuild_workflow = [^]*?gate_schritt = .*$/m, block));
    const r = await doctor(wf, { ausfuehren: () => {}, lesen: () => '', holen: holen([], []), env: { DIRIGENT_PRUEFER_HEIM: heim, YOUTRACK_TOKEN: 't' }, node: '24.0.0', sprache, gh: g });
    return [r.ok, r.zeilen.find((z) => /Nach dem Merge|After the merge/.test(z))];
  };
  assert.deepEqual(await mit(null), [true, undefined]);
  assert.deepEqual([await mit('aktiv = false'), rufe], [[true, undefined], 0]);
  assert.deepEqual(await mit('aktiv = true\nworkflow = "deploy.yml"'), [true, '✓ Nach dem Merge: Workflow deploy.yml vorhanden']);
  assert.deepEqual(await mit('aktiv = true\nworkflow = "x.yml"'), [false, '✗ Nach dem Merge: Workflow x.yml fehlt im Ziel-Repo (oder ist ausgeschaltet); vorhanden: ci.yaml, deploy.yml']);
  assert.deepEqual(await mit('aktiv = true\numgebung = "Production – ui"'), [true, '✓ Nach dem Merge: Umgebung „Production – ui“ vorhanden']);
  assert.deepEqual(await mit('aktiv = true\numgebung = "neu"', 'en'), [true, '✓ After the merge: environment “neu” present']);
  assert.deepEqual(await mit('aktiv = true\numgebung = "x"', 'en'), [false, '✗ After the merge: environment “x” missing in the target repo (or switched off); present: Production – ui, staging, neu']);
  assert.match(String((await mit('aktiv = true\numgebung = "staging"'))[1]), /^✗ Nach dem Merge: Umgebung „staging“ füllt GitHub Actions: .*workflow statt umgebung/);
  const kaputt = await mit('aktiv = true\nworkflow = "deploy.yml"', undefined, async () => { throw new Error('gh gescheitert (Exit 1): HTTP 403\nx'); });
  assert.equal(kaputt[0], true);
  assert.match(String(kaputt[1]), /^– Nach dem Merge: Workflow deploy\.yml nicht prüfbar \(gh gescheitert \(Exit 1\): HTTP 403\)/);
});
