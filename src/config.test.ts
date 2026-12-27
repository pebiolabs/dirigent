import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { basisZweig, ladeWorkflow, pruefeWorkflowText, rollenApiKeyEnvs, rollenVon, ticketMuster } from './config.ts';
import { befehl } from './prozess.ts';
import { WORKFLOW } from '../test/konfig.ts';

// Alle Tests hier nutzen die Fixture, nie eine WORKFLOW.md des Rechners.
const datei = join(mkdtempSync(join(tmpdir(), 'dirigent-config-')), 'WORKFLOW.md');
const mit = (text: string) => (writeFileSync(datei, text), () => ladeWorkflow(datei));

test('Fehler: fehlender Schlüssel, falscher Typ, unbekannter Platzhalter, ohne Trenner', () => {
  const echt = WORKFLOW;
  assert.throws(mit(echt.replace(/^max_runden = .*$/m, '')), /max_runden fehlt/);
  assert.throws(mit(echt.replace(/^port = .*$/m, 'port = "8741"')), /port fehlt oder ist keine Zahl/);
  assert.throws(mit(echt.replace('{{titel}}', '{{titl}}')), /unbekannter Platzhalter \{\{titl\}\}/);
  assert.throws(mit(echt.replace('===FORTSETZUNG===', '')), /FORTSETZUNG/);
  assert.throws(mit('kein Kopf'), /Kopf/);
  assert.equal(mit(echt.replace('{{beschreibung}}', '{{ablage}}'))().prompt({}).includes('{{'), false);
});

test('effort, effort_bau, kompakt_fenster, ram_high_bau_gb: ohne Schlüssel leer, falscher Typ abgelehnt', () => {
  const echt = WORKFLOW;
  const ohne = mit(echt.replace(/^(effort|effort_bau|kompakt_fenster|ram_high_bau_gb) = .*$/gm, ''))().e;
  assert.equal(ohne.effort, undefined);
  assert.equal(ohne.effort_bau, undefined);
  assert.equal(ohne.kompakt_fenster, undefined);
  assert.equal(ohne.ram_high_bau_gb, undefined);
  assert.throws(mit(echt.replace(/^kompakt_fenster = .*$/m, 'kompakt_fenster = "400000"')), /kompakt_fenster ist keine Zahl/);
  assert.throws(mit(echt.replace(/^ram_high_bau_gb = .*$/m, 'ram_high_bau_gb = 0')), /ram_high_bau_gb muss größer als 0 sein/);
  assert.throws(mit(echt.replace(/^effort = .*$/m, 'effort = ""')), /effort ist kein Text/);
});

// Kern-Regel: ohne testdb_schema lädt die Konfiguration wie bisher (testdb/testdb_ab unverändert, testdb_schema undefined).
test('testdb_schema: optional, nur mit testdb, Text', () => {
  const echt = WORKFLOW;
  const ohne = mit(echt)().e;
  assert.deepEqual([ohne.testdb, ohne.testdb_ab, ohne.testdb_schema], ['npm run db:up', 'npm run db:down', undefined]);
  assert.equal(mit(echt.replace(/^testdb_ab = .*$/m, '$&\ntestdb_schema = "npm run db:schema"'))().e.testdb_schema, 'npm run db:schema');
  assert.throws(mit(echt.replace(/^testdb = .*$/m, 'testdb_schema = "npm run db:schema"')), /testdb_schema braucht testdb/);
  assert.throws(mit(echt.replace(/^testdb_ab = .*$/m, '$&\ntestdb_schema = ""')), /testdb_schema ist kein Text/);
  // testdb ohne testdb_ab: Konfigurationsfehler (sonst bliebe ein Container ohne Stoppweg); ohne beide wie bisher erlaubt.
  assert.throws(mit(echt.replace(/^testdb_ab = .*$/m, '')), /testdb braucht testdb_ab/);
  assert.equal(mit(echt.replace(/^testdb(_ab)? = .*$/gm, ''))().e.testdb, undefined);
});

test('mcp: kaputtes JSON wird abgelehnt', () => {
  const echt = WORKFLOW;
  assert.throws(mit(echt.replace(/^mcp = .*$/m, "mcp = 'kein json'")), /mcp ist kein JSON mit mcpServers/);
  assert.throws(mit(echt.replace(/^mcp = .*$/m, "mcp = '{}'")), /mcp ist kein JSON mit mcpServers/);
});

test('Pflichtschlüssel fehlt: Fehler nennt Schlüssel und Beispiel', () => {
  const echt = WORKFLOW;
  assert.throws(mit(echt.replace(/^projekt = .*$/m, '')), /tracker\.projekt fehlt oder ist ungültig, Beispiel: \[tracker\] projekt = /);
  assert.throws(mit(echt.replace(/^sprache = .*$/m, '')), /sprache fehlt oder ist ungültig, Beispiel: sprache = "de"/);
  assert.throws(mit(echt.replace(/^sprache = .*$/m, 'sprache = "fr"')), /sprache fehlt oder ist ungültig/);
  assert.throws(mit(echt.replace(/^zeitzone = .*$/m, 'zeitzone = "Mond/Krater"')), /zeitzone fehlt oder ist ungültig/);
  assert.throws(mit(echt.replace(/^freigabe_logins = .*$/m, 'freigabe_logins = []')), /freigabe_logins fehlt/);
  assert.throws(mit(echt.replace(/^typ = .*$/m, 'typ = "jira"')), /tracker\.typ .*"youtrack" \(oder "github"\)/);
  assert.throws(mit(echt.replace(/^aktiv = .*$/m, '')), /staging\.aktiv fehlt/);
  assert.throws(mit(echt.replace(/^deploy_schritt = .*$/m, '')), /staging\.deploy_schritt fehlt/);
  // Ohne Staging-Wache sind ihre Namen nicht nötig.
  const ohne = echt.replace(/^aktiv = .*$/m, 'aktiv = false').replace(/^(build_workflow|hand_workflow|deploy_schritt|gate_schritt) = .*$/gm, '');
  assert.equal(mit(ohne)().e.staging.aktiv, false);
  assert.throws(mit(echt.replace(/^pruefer = .*$/m, 'pruefer = [{ name = "agy" }]')), /zweitmeinung\.pruefer .*agy braucht modell/);
});

test('Alter Anbietername carbon ergibt dieselben Einstellungen wie agy (Zweitmeinung und Code-Prüfer)', () => {
  const neu = WORKFLOW.replace(/^---\n/, '---\nmerge = "selbst"\n').replace(/^\[zweitmeinung\]$/m, '[rollen.pruefer]\nanbieter = "agy"\nmodell = "gemini-helium-high"\n\n[zweitmeinung]');
  const alt = neu.replace('anbieter = "agy"', 'anbieter = "carbon"').replace('name = "agy"', 'name = "carbon"');
  assert.equal(alt.match(/"carbon"/g)?.length, 2);
  const e = mit(alt)().e;
  assert.deepEqual(e, mit(neu)().e);
  assert.equal(e.rollen?.pruefer?.anbieter, 'agy');
  assert.deepEqual(e.zweitmeinung.pruefer.map((p) => p.name), ['codex', 'agy']);
});

test('Planer ≠ Prüfer: Prüfer mit dem Plan-Modell ist ein Ladefehler', () => {
  const echt = WORKFLOW;
  assert.throws(mit(echt.replace(/^pruefer = .*$/m, 'pruefer = [{ name = "codex", modell = "opus" }]')), /Prüfer codex nutzt das Plan-Modell opus/);
  assert.equal(mit(echt.replace(/^pruefer = .*$/m, 'pruefer = []'))().e.zweitmeinung.pruefer.length, 0);
});

test('Ticket-Muster aus dem Projekt-Kürzel', () => {
  const m = ticketMuster('PROJ');
  for (const id of ['PROJ-1', 'PROJ-1412']) assert.ok(m.test(id), id);
  for (const id of ['PROJ-', 'PROJ-1x', 'xPROJ-1', 'XYZ-1', 'PROJ-1.ablage', 'PROJ-1, x']) assert.ok(!m.test(id), id);
  assert.ok(ticketMuster('PROJ').test('PROJ-7'));
  assert.ok(!ticketMuster('A.B').test('AxB-7'));
});

test('Beispiel-Konfigurationen de und en laden, ohne persönliche Projekte, Pfade und Logins', () => {
  for (const s of ['de', 'en'] as const) {
    const datei = fileURLToPath(new URL(`../WORKFLOW.example.${s}.md`, import.meta.url));
    const w = ladeWorkflow(datei);
    assert.equal(w.e.sprache, s);
    // Begriffe zerlegt, damit die Begriffs-Suche von bin/export.sh diese Prüfung selbst nicht trifft.
    assert.doesNotMatch(readFileSync(datei, 'utf8'), new RegExp(['myjob' + 'hub', 'pe' + 'bio', 'oli' + 'ver', 'Tr' + 'ack-\\d', `'ad` + `min'`, `"ad` + `min"`].join('|'), 'i'));
    assert.match(w.prompt({ ticket: 'PROJ-1', ablage: '/a' }), /PROJ-1/);
  }
});

test('Grenzen sind positiv und endlich, Zähler und Port ganzzahlig, Bot-Logins Pflicht', () => {
  const echt = WORKFLOW;
  for (const k of ['max_parallel', 'max_bau', 'max_runden', 'max_fortsetzungen', 'max_nacharbeit', 'kompakt_fenster', 'port',
    'haenger_min', 'max_lauf_min', 'vorgaenger_max_min', 'staging_max_min', 'min_frei_gb', 'min_ram_gb', 'min_ram_bau_gb', 'ram_high_bau_gb', 'bot_logins']) {
    const feld = new RegExp(`^${k} = .*$`, 'm');
    const falsch = k === 'bot_logins' ? ['[]', '[" "]', '[1]', '"bot"'] : ['0', '-1', 'nan', 'inf'];
    if (k === 'port') falsch.push('65536');
    if (!k.endsWith('_min') && !k.endsWith('_gb')) falsch.push('1.5');
    for (const n of falsch) assert.throws(mit(echt.replace(feld, `${k} = ${n}`)), new RegExp(k));
  }
  assert.throws(mit(echt.replace(/^bot_logins = .*$/m, '')), /tracker.bot_logins/);
  assert.equal(mit(echt.replace(/^port = .*$/m, 'port = 65535'))().e.port, 65535);
});

test('isolation: Pflicht, nur "docker-sperre" oder "streng"; isolation_pfade nur absolut', () => {
  const echt = WORKFLOW;
  assert.throws(mit(echt.replace(/^isolation = .*$/m, '')), /isolation fehlt oder ist ungültig, Beispiel: isolation = "streng"/);
  assert.throws(mit(echt.replace(/^isolation = .*$/m, 'isolation = "locker"')), /isolation fehlt oder ist ungültig/);
  assert.equal(mit(echt.replace(/^isolation = .*$/m, 'isolation = "streng"\nisolation_pfade = ["/opt/x"]'))().e.isolation_pfade?.[0], '/opt/x');
  assert.throws(mit(echt.replace(/^isolation = .*$/m, 'isolation = "streng"\nisolation_pfade = ["relativ"]')), /isolation_pfade fehlt oder ist ungültig/);
  for (const b of ['de', 'en']) assert.match(readFileSync(new URL(`../WORKFLOW.example.${b}.md`, import.meta.url), 'utf8'), /^isolation = "streng"/m);
});

test('status_hosts, basis_zweig, stoppzonen_datei, migrations_pfad: optional, ohne Schlüssel Standard, Unsinn abgelehnt', () => {
  const ohne = mit(WORKFLOW.replace(/^(status_hosts|basis_zweig|stoppzonen_datei|migrations_pfad) = .*$/gm, ''))().e;
  for (const k of ['status_hosts', 'basis_zweig', 'stoppzonen_datei', 'migrations_pfad'] as const) assert.equal(ohne[k], undefined, k);
  assert.equal(basisZweig(ohne), 'main');
  const mitWerten = mit(WORKFLOW.replace(/^status_hosts = .*$/m, 'status_hosts = ["192.0.2.1", "tailscale"]').replace(/^basis_zweig = .*$/m, 'basis_zweig = "release/2"'))().e;
  assert.deepEqual(mitWerten.status_hosts, ['192.0.2.1', 'tailscale']);
  assert.equal(basisZweig(mitWerten), 'release/2');
  for (const [k, falsch] of [['status_hosts', '"tailscale"'], ['status_hosts', '["a b"]'], ['status_hosts', '[""]'], ['basis_zweig', '""'], ['basis_zweig', '"-x"'], ['basis_zweig', '"a b"'],
    ['stoppzonen_datei', '"/etc/x.toml"'], ['stoppzonen_datei', '"../x.toml"'], ['stoppzonen_datei', '1'], ['migrations_pfad', '"db/../x"'], ['migrations_pfad', '""']]) {
    assert.throws(mit(WORKFLOW.replace(new RegExp(`^${k} = .*$`, 'm'), `${k} = ${falsch}`)), new RegExp(`${k} fehlt oder ist ungültig`), `${k} = ${falsch}`);
  }
});

test('Rollen-Konfiguration: Fallback ohne [rollen], gültige Anbieter/Effort/URL, Fehler bei ungültigen Kombinationen', () => {
  const basis = mit(WORKFLOW)().e;
  const rBasis = rollenVon(basis);
  assert.deepEqual(rBasis.planer, { anbieter: 'claude', modell: 'opus', effort: 'high' });
  assert.deepEqual(rBasis.bauer, { anbieter: 'claude', modell: 'sonnet', effort: 'medium' });
  assert.equal(rBasis.pruefer, undefined);
  assert.deepEqual(rollenApiKeyEnvs(basis), []);

  // Erweiterte Rollen mit lokalem Planer, Claude-Bauer, lokalem Prüfer und Claude/Lokal-Zweitmeinung
  const mitKopf = (extra: string, base = WORKFLOW) => base.replace('\n---\n', `\n${extra}\n---\n`);
  const mitRollen = mit(
    mitKopf(
      `[rollen.planer]\nanbieter = "codex"\nmodell = "gpt-5"\neffort = "xhigh"\n[rollen.bauer]\nanbieter = "claude"\nmodell = "sonnet"\neffort = "max"\n[rollen.pruefer]\nanbieter = "lokal"\nmodell = "llama3.3"\neffort = "low"\nurl = "https://llm.example.org/v1"\napi_key_env = "LOKAL_REVIEW_KEY"`,
      WORKFLOW.replace(/^---\n/, '---\nmerge = "dirigent"\n').replace(/^pruefer = .*$/m, 'pruefer = [{ name = "claude", modell = "sonnet", effort = "high" }, { name = "lokal", modell = "qwen3-coder", effort = "medium", url = "http://127.0.0.1:11434/v1/", api_key_env = "OLLAMA_KEY" }]'),
    ),
  )().e;
  const rNeu = rollenVon(mitRollen);
  assert.deepEqual(rNeu.planer, { anbieter: 'codex', modell: 'gpt-5', effort: 'xhigh' });
  assert.deepEqual(rNeu.bauer, { anbieter: 'claude', modell: 'sonnet', effort: 'max' });
  assert.deepEqual(rNeu.pruefer, { anbieter: 'lokal', modell: 'llama3.3', effort: 'low', url: 'https://llm.example.org/v1', api_key_env: 'LOKAL_REVIEW_KEY' });
  assert.equal(rNeu.zweitmeinung[1].url, 'http://127.0.0.1:11434/v1');
  assert.deepEqual(rollenApiKeyEnvs(mitRollen), ['LOKAL_REVIEW_KEY', 'OLLAMA_KEY']);

  // Planer = Zweitmeinung (identisches Tupel, auch bei codex ohne Modell oder identischem lokal)
  assert.throws(
    mit(mitKopf('[rollen.planer]\nanbieter = "codex"', WORKFLOW.replace(/^pruefer = .*$/m, 'pruefer = [{ name = "codex" }]'))),
    /identisch zum Planer/,
  );
  assert.throws(
    mit(mitKopf('[rollen.planer]\nanbieter = "lokal"\nmodell = "m1"\nurl = "http://127.0.0.1:11434/v1/"', WORKFLOW.replace(/^pruefer = .*$/m, 'pruefer = [{ name = "lokal", modell = "m1", url = "http://127.0.0.1:11434/v1" }]'))),
    /nutzt das Plan-Modell/,
  );
  // Gleicher Anbieter, anderes Modell ist erlaubt (z. B. claude:opus vs claude:sonnet)
  assert.equal(
    mit(WORKFLOW.replace(/^pruefer = .*$/m, 'pruefer = [{ name = "claude", modell = "sonnet", effort = "low" }]'))().e.zweitmeinung.pruefer[0].name,
    'claude',
  );

  // Effort-Validierung je Anbieter
  assert.throws(mit(mitKopf('[rollen.planer]\nanbieter = "lokal"\nmodell = "m"\nurl = "http://127.0.0.1:11434/v1"\neffort = "max"')), /effort "max" für lokal ungültig/);
  assert.throws(mit(WORKFLOW.replace(/^pruefer = .*$/m, 'pruefer = [{ name = "agy", modell = "g", effort = "high" }]')), /nicht unterstützt/);
  // codex: max gültig (alle sichtbaren Modelle melden es); ultra bewusst nicht
  assert.equal(mit(mitKopf('[rollen.planer]\nanbieter = "codex"\nmodell = "gpt-x"\neffort = "max"'))().e.rollen?.planer?.effort, 'max');
  assert.throws(mit(mitKopf('[rollen.planer]\nanbieter = "codex"\nmodell = "gpt-x"\neffort = "ultra"')), /effort "ultra" für codex ungültig/);
  assert.throws(mit(mitKopf('[rollen.bauer]\nanbieter = "codex"')), /v0\.3 nur anbieter = "claude"/);
  assert.throws(mit(mitKopf('[rollen.zweitmeinung]\npruefer = []')), /nicht unterstützt/);

  // URL- & api_key_env-Sicherheit
  assert.throws(mit(mitKopf('[rollen.pruefer]\nanbieter = "lokal"\nmodell = "m"\nurl = "ftp://127.0.0.1:11434/v1"')), /http:\/\/ oder https:\/\//);
  assert.throws(mit(mitKopf('[rollen.pruefer]\nanbieter = "lokal"\nmodell = "m"\nurl = "http://user:pw@127.0.0.1:11434/v1"')), /Zugangsdaten/);
  assert.throws(mit(mitKopf('[rollen.pruefer]\nanbieter = "lokal"\nmodell = "m"\nurl = "http://remote.example.org/v1"\napi_key_env = "KEY"')), /https:\/\/ Pflicht/);
  assert.throws(mit(mitKopf('[rollen.pruefer]\nanbieter = "lokal"\nmodell = "m"\nurl = "http://127.0.0.1:11434/v1"\napi_key_env = "sk-geheim"')), /Umgebungsvariablen-Name/);
  // claude-Planer + lokal-Zweitmeinung mit api_key_env abgelehnt (Secret-Schutz)
  assert.throws(
    mit(WORKFLOW.replace(/^pruefer = .*$/m, 'pruefer = [{ name = "lokal", modell = "m", url = "https://llm.example.org/v1", api_key_env = "ZM_SECRET" }]')),
    /claude-Planer/,
  );
});

test('Code-Prüfer: nur mit merge = "dirigent" oder "selbst" und nicht mit dem Modell des Bauers (DE/EN)', () => {
  const wf = (merge: string, rolle: string, sprache = 'de') => mit(WORKFLOW.replace(/^---\n/, `---\n${merge}\n`).replace('sprache = "de"', `sprache = "${sprache}"`).replace('\n---\n', `\n${rolle}\n---\n`));
  const codex = '[rollen.pruefer]\nanbieter = "codex"';
  for (const m of ['', 'merge = "github"']) {
    assert.throws(wf(m, codex), /\[rollen\.pruefer\] braucht merge = "dirigent" oder merge = "selbst"/, m);
    assert.throws(wf(m, codex, 'en'), /\[rollen\.pruefer\] needs merge = "dirigent" or merge = "selbst"/, m);
    assert.equal(wf(m, '')().e.rollen, undefined, 'ohne die Rolle wie bisher');
  }
  for (const m of ['dirigent', 'selbst']) assert.equal(wf(`merge = "${m}"`, codex)().e.rollen?.pruefer?.anbieter, 'codex');
  const claude = (modell: string) => `[rollen.pruefer]\nanbieter = "claude"\nmodell = "${modell}"`;
  assert.throws(wf('merge = "selbst"', claude('sonnet')), /nutzt das Modell des Bauers \(sonnet\)/); // modell_bau
  assert.throws(wf('merge = "selbst"', `[rollen.bauer]\nmodell = "haiku"\n${claude('haiku')}`, 'en'), /uses the builder's model haiku/);
  wf('merge = "selbst"', `[rollen.bauer]\nmodell = "haiku"\n${claude('sonnet')}`)();
});

test('merkeTokenNamen: ohneToken entfernt auch registrierte api_key_env in befehl()', async () => {
  const wf = WORKFLOW.replace('\n---\n', '\n[rollen.planer]\nanbieter = "lokal"\nmodell = "m"\nurl = "http://127.0.0.1:11434/v1"\napi_key_env = "PROZESS_SECRET_TEST"\n---\n');
  mit(wf)();
  process.env.PROZESS_SECRET_TEST = 'darf-nicht-durch';
  try {
    const out = await befehl('sh', ['-c', 'echo "${PROZESS_SECRET_TEST:-NONE}"'], tmpdir());
    assert.equal(out.trim(), 'NONE');
  } finally {
    delete process.env.PROZESS_SECRET_TEST;
  }
});

test('GESPERRTE_API_KEY_ENVS und pruefeWorkflowText ohne Seiteneffekte', async () => {
  assert.throws(
    mit(WORKFLOW.replace('\n---\n', '\n[rollen.pruefer]\nanbieter = "lokal"\nmodell = "m"\nurl = "http://127.0.0.1:11434/v1"\napi_key_env = "YOUTRACK_TOKEN"\n---\n')),
    /geschützten System-Schlüssel/,
  );
  for (const k of ['GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN']) {
    assert.throws(mit(WORKFLOW.replace('\n---\n', `\n[rollen.pruefer]\nanbieter = "lokal"\nmodell = "m"\nurl = "http://127.0.0.1:11434/v1"\napi_key_env = "${k}"\n---\n`)), /geschützten System-Schlüssel/, k);
  }
  // pruefeWorkflowText registriert keinen Token-Namen als Seiteneffekt
  const wfText = WORKFLOW.replace(/^---\n/, '---\nmerge = "selbst"\n').replace('\n---\n', '\n[rollen.pruefer]\nanbieter = "lokal"\nmodell = "m"\nurl = "http://127.0.0.1:11434/v1"\napi_key_env = "UNREGISTRIERTER_TEST_KEY"\n---\n');
  pruefeWorkflowText(wfText);
  process.env.UNREGISTRIERTER_TEST_KEY = 'bleibt-vor-erst';
  try {
    const out = await befehl('sh', ['-c', 'echo "${UNREGISTRIERTER_TEST_KEY:-NONE}"'], tmpdir());
    assert.equal(out.trim(), 'bleibt-vor-erst');
  } finally {
    delete process.env.UNREGISTRIERTER_TEST_KEY;
  }
});

test('Stufe 10: [limit] und [benachrichtigung] Validierung, HTTPS-Pflicht und Token-Kollision', () => {
  const mitBloecken = WORKFLOW.replace(
    '\n---\n',
    `\n[limit]\naktiv = true\ndrossel_ab = 0.75\ndrossel_parallel = 1\nstopp_ab = 0.90\nwarnung_bremst = true\nverfall_min = 45\n\n[benachrichtigung]\nwebhook_url = "https://ntfy.example.com/dirigent"\nwebhook_format = "ntfy"\nwebhook_token_env = "DIRIGENT_WEBHOOK_TOK"\ndesktop = false\nmit_grund = true\n---\n`,
  );
  const { e } = pruefeWorkflowText(mitBloecken);
  assert.equal(e.limit?.drossel_ab, 0.75);
  assert.equal(e.limit?.stopp_ab, 0.90);
  assert.equal(e.benachrichtigung?.webhook_format, 'ntfy');
  assert.equal(e.benachrichtigung?.webhook_token_env, 'DIRIGENT_WEBHOOK_TOK');

  // Unbekannte Schlüssel und ungültige Schwellen werden abgewiesen
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[limit]\ndrossel = 0.8\n---\n')), /unbekannter Schlüssel limit\.drossel/);
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[limit]\ndrossel_ab = 0.9\nstopp_ab = 0.9\n---\n')), /kleiner als limit\.stopp_ab/);
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[limit]\ndrossel_parallel = 0\n---\n')), /limit\.drossel_parallel/);

  // Nicht-Loopback ohne HTTPS, Credentials in URL und unbekanntes Format werden abgewiesen
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[benachrichtigung]\nwebhook_url = "http://hook.example.com/x"\n---\n')), /https:\/\/|erfordert https/);
  assert.doesNotThrow(mit(WORKFLOW.replace('\n---\n', '\n[benachrichtigung]\nwebhook_url = "http://127.0.0.1:8080/hook"\n---\n')));
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[benachrichtigung]\nwebhook_url = "https://user:pass@hook.example.com/x"\n---\n')), /Zugangsdaten/);
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[benachrichtigung]\nwebhook_format = "teams"\n---\n')), /webhook_format/);
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[benachrichtigung]\nwebhook_token_env = "YOUTRACK_TOKEN"\n---\n')), /System-Schlüssel/);

  // Kollision von webhook_token_env mit Rollen-api_key_env wird abgewiesen
  const kollision = WORKFLOW.replace(
    '[staging]',
    '[rollen.planer]\nanbieter = "lokal"\nmodell = "qwen"\nurl = "http://127.0.0.1:11434/v1"\napi_key_env = "SHARED_TEST_ENV"\n\n[benachrichtigung]\nwebhook_url = "https://hook.example.com/a"\nwebhook_token_env = "SHARED_TEST_ENV"\n\n[staging]',
  );
  assert.throws(mit(kollision), /kollidiert mit einer Rollen-api_key_env/);
});

test('Stufe 11: [update] Validierung, Verbot führender Bindestriche und Branch-Prüfung', () => {
  const gut = WORKFLOW.replace(
    '\n---\n',
    '\n[update]\naktiv = true\nremote = "upstream"\nzweig = "release/v1"\npruef_intervall_min = 15\nauto_drain = true\nselbstpruefung = ["check", "doctor", "test"]\n---\n',
  );
  const { e } = pruefeWorkflowText(gut);
  assert.equal(e.update?.aktiv, true);
  assert.equal(e.update?.remote, 'upstream');
  assert.equal(e.update?.zweig, 'release/v1');
  assert.equal(e.update?.pruef_intervall_min, 15);
  assert.deepEqual(e.update?.selbstpruefung, ['check', 'doctor', 'test']);

  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[update]\nremote = "-evil"\n---\n')), /update\.remote/);
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[update]\nzweig = "main..x"\n---\n')), /update\.zweig/);
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[update]\npruef_intervall_min = 2\n---\n')), /update\.pruef_intervall_min/);
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[update]\nselbstpruefung = ["check", "check"]\n---\n')), /update\.selbstpruefung/);
  assert.throws(mit(WORKFLOW.replace('\n---\n', '\n[update]\nfoo = 1\n---\n')), /unbekannter Schlüssel update\.foo/);
});

// Stufe 3 (N8/C4/K7): aufbau darf fehlen oder leer sein (= kein Aufbau, normalisiert zu ""); bestehende Konfigurationen mit aufbau unverändert.
test('Konfig: aufbau fehlend → "", leer erlaubt, gesetzt unverändert, kein Text → Fehler', () => {
  assert.equal(pruefeWorkflowText(WORKFLOW).e.aufbau, 'npm ci');
  assert.equal(pruefeWorkflowText(WORKFLOW.replace(/^aufbau = .*\n/m, '')).e.aufbau, '');
  assert.equal(pruefeWorkflowText(WORKFLOW.replace(/^aufbau = .*$/m, 'aufbau = ""')).e.aufbau, '');
  assert.equal(pruefeWorkflowText(WORKFLOW.replace(/^aufbau = .*$/m, "aufbau = '''\npnpm i\npnpm build'''")).e.aufbau, 'pnpm i\npnpm build');
  assert.throws(() => pruefeWorkflowText(WORKFLOW.replace(/^aufbau = .*$/m, 'aufbau = 3')), /aufbau fehlt oder ist kein Text/);
  assert.throws(() => pruefeWorkflowText(WORKFLOW.replace(/^repo = .*$/m, 'repo = ""')), /repo fehlt oder ist kein Text/);
});

test('merge: ohne Schlüssel undefined (gilt als "github"), "github" | "dirigent" | "selbst", sonst klare Meldung', () => {
  const echt = WORKFLOW;
  assert.equal(mit(echt)().e.merge, undefined);
  for (const m of ['github', 'dirigent', 'selbst']) assert.equal(mit(echt.replace(/^---\n/, `---\nmerge = "${m}"\n`))().e.merge, m);
  for (const x of ['"auto"', '""', 'true']) {
    assert.throws(mit(echt.replace(/^---\n/, `---\nmerge = ${x}\n`)), /merge fehlt oder ist ungültig, Beispiel: merge = "dirigent" \(oder "selbst" oder "github"; ohne Schlüssel "github"\)/);
  }
});

test('staging: genau eine Bauform (workflow, umgebung oder die vier Namen); Mischung, nichts oder ungültige Werte → Fehler mit Abhilfe (de/en)', () => {
  const block = /^aktiv = true\nbuild_workflow = [^]*?gate_schritt = .*$/m;
  const lade = (s: string, sprache = 'de') => mit(WORKFLOW.replace(block, s).replace('sprache = "de"', `sprache = "${sprache}"`));
  assert.equal(lade('aktiv = true\nworkflow = "deploy-app.yaml"')().e.staging.workflow, 'deploy-app.yaml');
  assert.equal(lade('aktiv = true\numgebung = "Production – ui"')().e.staging.umgebung, 'Production – ui');
  assert.equal(lade('aktiv = false\nworkflow = "x"')().e.staging.aktiv, false);
  const alt = block.exec(WORKFLOW)![0];
  for (const s of ['aktiv = true', 'aktiv = true\nworkflow = "a.yml"\numgebung = "P"', `${alt}\nworkflow = "a.yml"`, 'aktiv = true\numgebung = "P"\ngate_schritt = "g"']) {
    assert.throws(lade(s), /\[staging\] aktiv = true braucht genau ein Ziel: workflow = "deploy\.yml" .* oder umgebung = "Production" .*aktiv = false/, s);
    assert.throws(lade(s, 'en'), /\[staging\] aktiv = true needs exactly one target/, s);
  }
  for (const w of ['-x.yml', '../a.yml', 'a b.yml', 'deploy', '']) assert.throws(lade(`aktiv = true\nworkflow = "${w}"`), /staging\.workflow fehlt oder ist ungültig, Beispiel: \[staging\] workflow = "deploy\.yml"/, w);
  for (const u of ['', ' ', 'a\\nb', 'a\\u001bb', 'x'.repeat(256)]) assert.throws(lade(`aktiv = true\numgebung = "${u}"`), /staging\.umgebung fehlt oder ist ungültig/, u);
  assert.throws(lade('aktiv = true\numgebung = 5'), /staging\.umgebung/);
});

// [stoppzonen]: eigene Bereiche in WORKFLOW.md statt in stoppzonen_datei.
const TABELLE = 'datenbank = ["db/**", "**/*.sql"]\nanmeldung = ["src/auth/**"]';
const mitTabelle = (tabelle = TABELLE) => WORKFLOW.replace(/^stoppzonen_datei = .*\n/m, '').replace(/^freigebbare_workflows = .*\n/m, '').replace(/^isolation = .*$/m, 'isolation = "streng"\nsession_benutzer = "nobody"').replace('\n[staging]\n', `\n[stoppzonen]\n${tabelle}\n[staging]\n`);

test('[stoppzonen]: Namen, Muster, nicht neben stoppzonen_datei, nur mit session_benutzer; ohne Tabelle unverändert', () => {
  assert.deepEqual({ ...pruefeWorkflowText(mitTabelle()).e.stoppzonen }, { datenbank: ['db/**', '**/*.sql'], anmeldung: ['src/auth/**'] });
  assert.deepEqual({ ...pruefeWorkflowText(mitTabelle('')).e.stoppzonen }, {}); // leer = nur die festen Bereiche
  assert.equal(pruefeWorkflowText(WORKFLOW).e.stoppzonen, undefined);
  const nein = (text: string, muster: RegExp) => assert.throws(() => pruefeWorkflowText(text), muster, text.match(/\[stoppzonen\]\n.*/)?.[0]);
  nein(mitTabelle().replace('isolation = "streng"', 'isolation = "streng"\nstoppzonen_datei = "ops/x.toml"'), /entweder \[stoppzonen\] oder stoppzonen_datei/);
  const ohneA = mitTabelle().replace(/^session_benutzer = .*\n/m, '');
  nein(ohneA, /\[stoppzonen\] gilt nur zusammen mit session_benutzer/);
  nein(ohneA.replace('sprache = "de"', 'sprache = "en"'), /\[stoppzonen\] only works together with session_benutzer/);
  nein(mitTabelle().replace('isolation = "streng"', 'isolation = "docker-sperre"'), /session_benutzer geht nur mit isolation = "streng"/);
  nein(WORKFLOW.replace(/^stoppzonen_datei = .*$/m, 'stoppzonen = ["db/**"]').replace(/^freigebbare_workflows = .*\n/m, '').replace(/^isolation = .*$/m, 'isolation = "streng"\nsession_benutzer = "nobody"'), /\[stoppzonen\] ist keine Tabelle/);
  for (const name of ['Datenbank', '1x', 'a_b', '"a,b"', '"ä"']) nein(mitTabelle(`${name} = ["db/**"]`), /\[stoppzonen\] Name .* ungültig/);
  for (const name of ['env', 'dirigent-fest', 'deploy-workflow', 'ci', 'merge-deploy']) nein(mitTabelle(`${name} = ["db/**"]`), /ist vergeben/);
  for (const wert of ['[]', '"db/**"', '1']) nein(mitTabelle(`db = ${wert}`), /db: keine Muster/);
  // Jedes davon träfe nie einen Pfad (oder zeigt aus dem Repo): abweisen statt still ungeschützt.
  for (const m of ['""', '" db/**"', '"/db/**"', '"db/"', '"./db/**"', '"db/../x"', '".."', '"!db/**"', '"db\\u0007/**"', '3']) nein(mitTabelle(`db = ["ok/**", ${m}]`), /db: Muster .* ungültig .*Beispiel: datenbank/);
});
