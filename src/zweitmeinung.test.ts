import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawn, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { claudePrueferBwrapArgs, stderrGrund, parseClaudeStream } from './pruefer.ts';

// Die Skript-Schale (bin/zweitmeinung.sh) wartet auf den Dienst (zweitmeinung-dienst.test.ts); hier läuft der Prüfer selbst, den der Dienst startet.
const skript = process.execPath;
const PRUEFER = [fileURLToPath(new URL('./pruefer.ts', import.meta.url)), 'zweitmeinung'];
const fake = `${process.execPath} ${fileURLToPath(new URL('../test/fake-codex.mjs', import.meta.url))}`;
const gut = JSON.stringify({ urteil: 'tragfähig mit Änderungen', pflicht_aenderungen: ['A'], findings: [], nicht_geprueft: ['B'] });

const fakeAgy = `${process.execPath} ${fileURLToPath(new URL('../test/fake-agy.mjs', import.meta.url))}`;

// agy ist ohne Angabe „false“: kein Test ruft das echte Antigravity-CLI.
function lauf(codex: string, antwort = '', agy = 'false', extra: Record<string, string> = {}) {
  const ablage = mkdtempSync(join(tmpdir(), 'zm-'));
  writeFileSync(join(ablage, '1-plan.md'), 'Plan');
  const log = join(ablage, 'log');
  const env = { ...process.env, DIRIGENT_PRUEFER: 'codex agy:gemini-4-carbon-medium', DIRIGENT_CODEX: codex, DIRIGENT_AGY: agy, FAKE_ANTWORT: antwort, FAKE_LOG: log, ...extra };
  const r = spawnSync(skript, [...PRUEFER, ablage], { encoding: 'utf8', env });
  return { r, datei: join(ablage, '2-zweitmeinung.md'), log, ablage, env };
}

test('Codex scheitert: CODEX FEHLT, keine Datei', () => {
  const { r, datei } = lauf('false');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^CODEX FEHLT: /);
  assert.equal(existsSync(datei), false);
});

test('gültige Antwort: Datei mit Quelle und Listen', () => {
  const { r, datei } = lauf(fake, gut);
  assert.equal(r.status, 0, r.stdout);
  const t = readFileSync(datei, 'utf8');
  assert.ok(t.startsWith('Quelle: Codex\n\nUrteil: tragfähig mit Änderungen'));
  assert.match(t, /## Pflichtänderungen\n- A/);
  assert.match(t, /## Befunde\nkeine/);
});

test('kein Befehl mit Exit 0: Urteil blind, Codex-Urteil nur als Zusatz', () => {
  process.env.FAKE_BLIND = '1';
  try {
    const { r, datei } = lauf(fake, gut);
    assert.equal(r.status, 0, r.stdout);
    assert.match(readFileSync(datei, 'utf8'), /^Quelle: Codex\n\nUrteil: blind \(kein Code-Zugriff; Codex meinte ohne Code: tragfähig mit Änderungen\)/);
  } finally {
    delete process.env.FAKE_BLIND;
  }
});

test('ungültiges JSON: Exit 1, keine Datei', () => {
  const { r, datei } = lauf(fake, '{kaputt');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^CODEX FEHLT: /);
  assert.equal(existsSync(datei), false);
});

test('.ticket.kontext in ablage wird in Codex stdin Prompt übergeben', () => {
  const ablage = mkdtempSync(join(tmpdir(), 'zm-kontext-'));
  writeFileSync(join(ablage, '1-plan.md'), 'Plan');
  writeFileSync(join(ablage, '.ticket.kontext'), '# PROJ-42: Wichtiger Kontext');
  const dump = join(ablage, 'stdin.txt');
  const env = { ...process.env, DIRIGENT_PRUEFER: 'codex agy:gemini-4-carbon-medium', DIRIGENT_CODEX: fake, DIRIGENT_AGY: 'false', FAKE_ANTWORT: gut, FAKE_STDIN_DUMP: dump };
  const r = spawnSync(skript, [...PRUEFER, ablage], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stdout);
  const prompt = readFileSync(dump, 'utf8');
  assert.match(prompt, /# PROJ-42: Wichtiger Kontext/);
});

test('zweiter Aufruf ruft Codex nicht noch einmal', () => {
  const a = lauf(fake, gut);
  assert.equal(readFileSync(a.log, 'utf8'), 'aufruf\n');
  const r = spawnSync(skript, [...PRUEFER, a.ablage], { encoding: 'utf8', env: a.env });
  assert.equal(r.status, 0);
  assert.equal(readFileSync(a.log, 'utf8'), 'aufruf\n');
});

test('geänderter Inhalt derselben Plandatei: alte Zweitmeinung gilt nicht, Codex läuft erneut (Marke plan-sha256)', () => {
  const a = lauf(fake, gut);
  assert.match(readFileSync(join(a.ablage, '2-zweitmeinung.md'), 'utf8'), /<!-- plan-sha256: [0-9a-f]{64} -->/);
  writeFileSync(join(a.ablage, '1-plan.md'), 'Plan geändert');
  const r = spawnSync(skript, [...PRUEFER, a.ablage], { encoding: 'utf8', env: a.env });
  assert.equal(r.status, 0, r.stdout);
  assert.equal(readFileSync(a.log, 'utf8'), 'aufruf\naufruf\n');
});

test('neuer Plan 1-plan-2 (auch schon gesendet): eigene Zweitmeinung 2-zweitmeinung-2.md, je Plan nur einmal', () => {
  const a = lauf(fake, gut);
  renameSync(join(a.ablage, '1-plan.md'), join(a.ablage, '1-plan.md.gesendet'));
  renameSync(join(a.ablage, '2-zweitmeinung.md'), join(a.ablage, '2-zweitmeinung.md.gesendet'));
  writeFileSync(join(a.ablage, '1-plan-2.md.gesendet'), 'Plan zwei');
  const r = spawnSync(skript, [...PRUEFER, a.ablage], { encoding: 'utf8', env: a.env });
  assert.equal(r.status, 0, r.stdout);
  assert.ok(existsSync(join(a.ablage, '2-zweitmeinung-2.md')));
  assert.equal(readFileSync(a.log, 'utf8'), 'aufruf\naufruf\n');
  const nochmal = spawnSync(skript, [...PRUEFER, a.ablage], { encoding: 'utf8', env: a.env });
  assert.match(nochmal.stdout, /Plan 2 liegt schon vor/);
  assert.equal(readFileSync(a.log, 'utf8'), 'aufruf\naufruf\n');
});

test('Statistik: je Aufruf eine Zeile in .zm-statistik.jsonl, auch beim Ausfall', () => {
  const zeile = (ablage: string) => JSON.parse(readFileSync(join(ablage, '.zm-statistik.jsonl'), 'utf8').trim());
  const ok = zeile(lauf(fake, gut).ablage);
  assert.deepEqual({ ...ok, zeit: 0, dauer_s: 0 }, { zeit: 0, plan: 1, quelle: 'codex', urteil: 'tragfähig mit Änderungen', blind: false, pflicht: 1, befunde: 0, nicht_geprueft: 1, dauer_s: 0, tokens: 650, cache: 400 });
  const aus = zeile(lauf('false').ablage);
  assert.equal(aus.quelle, 'ausfall');
  assert.match(aus.grund, /^Codex: Exit 1.*; agy: Exit 1/);
  assert.deepEqual(aus.ausgefallen.map((x: { anbieter: string; modell?: string }) => [x.anbieter, x.modell]), [['codex', undefined], ['agy', 'gemini-4-carbon-medium']]);
});

test('Codex fällt aus: agy prüft, Quelle und Grund stehen in Datei und Statistik', () => {
  const { r, datei, ablage, log } = lauf('false', gut, fakeAgy);
  assert.equal(r.status, 0, r.stdout);
  assert.match(readFileSync(datei, 'utf8'), /^Quelle: agy \(Codex fiel aus: Exit 1[^)]*\)\n\nUrteil: tragfähig mit Änderungen\n/);
  assert.equal(readFileSync(log, 'utf8'), 'agy\n');
  const z = JSON.parse(readFileSync(join(ablage, '.zm-statistik.jsonl'), 'utf8').trim());
  assert.deepEqual({ quelle: z.quelle, urteil: z.urteil, blind: z.blind, tokens: z.tokens, cache: z.cache }, { quelle: 'agy', urteil: 'tragfähig mit Änderungen', blind: false, tokens: 2300, cache: 5000 });
  assert.match(z.codex_grund, /^Exit 1/);
  assert.deepEqual(z.ausgefallen.map((x: { anbieter: string }) => x.anbieter), ['codex']);
});

test('agy ohne Lese-Schritt: Urteil blind', () => {
  process.env.FAKE_BLIND = '1';
  try {
    const { r, datei } = lauf('false', gut, fakeAgy);
    assert.equal(r.status, 0, r.stdout);
    assert.match(readFileSync(datei, 'utf8'), /\n\nUrteil: blind \(kein Code-Zugriff; agy meinte ohne Code: tragfähig mit Änderungen\)/);
  } finally {
    delete process.env.FAKE_BLIND;
  }
});

test('Codex liefert Ungültiges, agy auch: Exit 1, keine Datei', () => {
  const { r, datei } = lauf(fake, '{kaputt', fakeAgy);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /^CODEX FEHLT: ungültige Antwort.*; agy: Exit 0 Status ERROR/);
  assert.equal(existsSync(datei), false);
});

// N22: statt nur „Exit 3 Status ERROR“ der Grund aus stderr (AGY_ERROR-JSON: Werte ohne Kennung, Reset-Zeit bleibt), eine Zeile, begrenzt.
test('agy scheitert mit AGY_ERROR: Grund aus stderr im Ausfall', () => {
  const fehler = JSON.stringify({ short_error: 'RESOURCE_EXHAUSTED: Quota exceeded. Resets in 4h12m', code: 429, retryable: true, error_id: 'kennung-xyz' });
  const { r } = lauf('false', '', fakeAgy, { FAKE_AGY_STDERR: `[agy] lade Modell\nAGY_ERROR: ${fehler}\n[agy] beendet` });
  assert.equal(r.status, 1);
  assert.match(r.stdout, /agy: Exit 3 Status ERROR: RESOURCE_EXHAUSTED: Quota exceeded\. Resets in 4h12m · code=429 · retryable=true/);
  assert.doesNotMatch(r.stdout, /kennung-xyz/);
});

test('stderrGrund: agy/codex/claude-Fehlerzeilen, Rückfall letzte Zeile, Maskierung, eine Zeile mit höchstens 300 Zeichen', () => {
  assert.equal(stderrGrund('info\nAGY_ERROR: RESOURCE_EXHAUSTED Resets in 2h\nbye'), 'RESOURCE_EXHAUSTED Resets in 2h');
  assert.equal(stderrGrund('Reading prompt\nERROR: You\'ve hit your usage limit. Try again at 3:05 PM.\n'), 'ERROR: You\'ve hit your usage limit. Try again at 3:05 PM.');
  assert.equal(stderrGrund('start\nInvalid API key · Please run /login\nfertig'), 'Invalid API key · Please run /login');
  // Codex-Runde 1: Bearer mit Punkten, key=wert, Geheimnisfelder im AGY-JSON.
  assert.equal(stderrGrund('error: Bearer abc.def.ghi rejected'), 'error: Bearer *** rejected');
  assert.equal(stderrGrund('auth failed password=demo-pass'), 'auth failed password=***');
  const j = stderrGrund('AGY_ERROR: {"status":"UNAUTHENTICATED","password":"klartext1","authorization":"x y","credentials":{"user":"u2"}}');
  assert.ok(!/klartext1|x y|u2/.test(j) && j.includes('UNAUTHENTICATED'), j);
  assert.equal(stderrGrund('irgendwas\nletzte Zeile'), 'letzte Zeile');
  assert.equal(stderrGrund(''), '');
  // Schlüsselähnliche Werte (zur Laufzeit gebaut, kein Literal) werden maskiert, Felder mit key/token/id fallen aus dem JSON.
  const schluessel = `sk-${'q'.repeat(40)}`;
  const lang = 'Z9'.repeat(20);
  assert.equal(stderrGrund(`Error: 401 Unauthorized (Bearer ${schluessel}) ref ${lang}`), 'Error: 401 Unauthorized (Bearer *** ref ***');
  assert.equal(stderrGrund(`AGY_ERROR: ${JSON.stringify({ status: 'UNAUTHENTICATED', api_key: 'geheim', token: 'geheim' })}`), 'UNAUTHENTICATED');
  const g = stderrGrund(`AGY_ERROR: ${'wort '.repeat(200)}\tmit\nZeilen`);
  assert.ok(g.length <= 300 && !/\n|\t/.test(g), g);
});

test('Planer = Prüfer: Prüfer mit dem Plan-Modell wird übersprungen, die Kette läuft weiter', () => {
  const { r, datei, ablage, log } = lauf(fake, gut, fakeAgy, { DIRIGENT_PRUEFER: 'agy:m codex', DIRIGENT_PLAN_MODELL: 'm' });
  assert.equal(r.status, 0, r.stdout);
  assert.ok(readFileSync(datei, 'utf8').startsWith('Quelle: Codex\n'));
  assert.equal(readFileSync(log, 'utf8'), 'aufruf\n');
  assert.match(JSON.parse(readFileSync(join(ablage, '.zm-statistik.jsonl'), 'utf8').trim()).codex_grund, /^Planer = Prüfer \(m\), übersprungen$/);
});

test('Kette aus DIRIGENT_PRUEFER: nur agy, ohne Kette Exit 1', () => {
  const nur = lauf(fake, gut, fakeAgy, { DIRIGENT_PRUEFER: 'agy:x' });
  assert.equal(nur.r.status, 0, nur.r.stdout);
  assert.ok(readFileSync(nur.datei, 'utf8').startsWith('Quelle: agy\n'));
  assert.equal(readFileSync(nur.log, 'utf8'), 'agy\n');
  // Alter Anbietername aus Umgebung oder pruefer.json eines älteren Laufs.
  const alt = lauf(fake, gut, fakeAgy, { DIRIGENT_PRUEFER: 'carbon:x' });
  assert.ok(readFileSync(alt.datei, 'utf8').startsWith('Quelle: agy\n'));
  const leer = lauf(fake, gut, fakeAgy, { DIRIGENT_PRUEFER: '' });
  assert.equal(leer.r.status, 1);
  assert.match(leer.r.stdout, /^CODEX FEHLT: keine Prüfer/);
});

test('Stufe 4 F: mit DIRIGENT_SPUREN/DIRIGENT_KONTEXT zählen nur Spuren und Kontext im Dienst-Zustand, Fälschungen in der Ablage nicht', () => {
  const ablage = mkdtempSync(join(tmpdir(), 'zm-spuren-'));
  const spuren = mkdtempSync(join(tmpdir(), 'zm-zustand-'));
  writeFileSync(join(ablage, '1-plan.md'), 'Plan');
  // Gefälscht: „schon geprüft“ und ein anderer Kontext.
  writeFileSync(join(ablage, '2-zweitmeinung.md.gesendet'), 'Urteil: tragfähig');
  writeFileSync(join(ablage, '.ticket.kontext'), '# PROJ-42: gefälscht');
  writeFileSync(join(spuren, 'ticket.kontext'), '# PROJ-42: echt');
  const dump = join(ablage, 'stdin.txt');
  const env = { ...process.env, DIRIGENT_PRUEFER: 'codex', DIRIGENT_CODEX: fake, DIRIGENT_AGY: 'false', FAKE_ANTWORT: gut, FAKE_STDIN_DUMP: dump, DIRIGENT_SPUREN: spuren, DIRIGENT_KONTEXT: join(spuren, 'ticket.kontext') };
  const r = spawnSync(skript, [...PRUEFER, ablage], { encoding: 'utf8', env });
  assert.equal(r.status, 0, r.stdout);
  assert.ok(existsSync(join(ablage, '2-zweitmeinung.md')));
  const prompt = readFileSync(dump, 'utf8');
  assert.match(prompt, /# PROJ-42: echt/);
  assert.doesNotMatch(prompt, /gefälscht/);
  // Plan 2 gilt erst, wenn dirigent ihn gesendet hat (Spur im Dienst-Zustand).
  writeFileSync(join(spuren, '1-plan-2.md.gesendet'), 'Plan zwei');
  const zwei = spawnSync(skript, [...PRUEFER, ablage], { encoding: 'utf8', env });
  assert.equal(zwei.status, 0, zwei.stdout);
  assert.ok(existsSync(join(ablage, '2-zweitmeinung-2.md')));
});

test('Messdaten: Ausfall ohne Usage liefert null; Ausfall nach Usage und Fallback nach Fehlversuch verbuchen tatsächliche Tokens', () => {
  const zeile = (ablage: string) => JSON.parse(readFileSync(join(ablage, '.zm-statistik.jsonl'), 'utf8').trim());

  // 1. Sofortiger Ausfall ohne Usage-Events -> null statt 0
  const ohneUsage = zeile(lauf('false').ablage);
  assert.equal(ohneUsage.quelle, 'ausfall');
  assert.equal(ohneUsage.tokens, null);
  assert.equal(ohneUsage.cache, null);

  // 2. Codex lieferte Usage (650/400), Antwort war ungültig, agy fehlt -> Ausfall verbucht 650/400
  const nachCodex = zeile(lauf(fake, '{kaputt', 'false').ablage);
  assert.equal(nachCodex.quelle, 'ausfall');
  assert.equal(nachCodex.tokens, 650);
  assert.equal(nachCodex.cache, 400);

  // 3. Codex verbraucht 650/400 und scheitert, agy übernimmt erfolgreich (2300/5000) -> fehlversuch_tokens/cache erfasst
  const ablage = mkdtempSync(join(tmpdir(), 'zm-fehlversuch-'));
  writeFileSync(join(ablage, '1-plan.md'), 'Plan');
  const codexKaputt = join(ablage, 'codex-kaputt.mjs');
  writeFileSync(codexKaputt, 'console.log(JSON.stringify({type:"turn.completed",usage:{input_tokens:1000,cached_input_tokens:400,output_tokens:50}}));process.exit(1);\n');
  const r = spawnSync(skript, [...PRUEFER, ablage], {
    encoding: 'utf8',
    env: { ...process.env, DIRIGENT_PRUEFER: 'codex agy:gemini-4-carbon-medium', DIRIGENT_CODEX: `${process.execPath} ${codexKaputt}`, DIRIGENT_AGY: fakeAgy, FAKE_ANTWORT: gut },
  });
  assert.equal(r.status, 0, r.stdout);
  const stat = zeile(ablage);
  assert.equal(stat.quelle, 'agy');
  assert.equal(stat.tokens, 2300);
  assert.equal(stat.cache, 5000);
  assert.equal(stat.fehlversuch_tokens, 650);
  assert.equal(stat.fehlversuch_cache, 400);

  // 4. Erfolgreicher Prüfer ohne Usage-Event im Strom -> null/null statt 0/0
  const ablageOhneUsage = mkdtempSync(join(tmpdir(), 'zm-ohne-usage-'));
  writeFileSync(join(ablageOhneUsage, '1-plan.md'), 'Plan');
  const codexOhneUsage = join(ablageOhneUsage, 'codex-ohne-usage.mjs');
  writeFileSync(codexOhneUsage, `import { writeFileSync } from 'node:fs'; const a = process.argv.slice(2); writeFileSync(a[a.indexOf('-o') + 1], process.env.FAKE_ANTWORT ?? '');\n`);
  const r4 = spawnSync(skript, [...PRUEFER, ablageOhneUsage], {
    encoding: 'utf8',
    env: { ...process.env, DIRIGENT_PRUEFER: 'codex', DIRIGENT_CODEX: `${process.execPath} ${codexOhneUsage}`, FAKE_ANTWORT: gut },
  });
  assert.equal(r4.status, 0, r4.stdout);
  const stat4 = zeile(ablageOhneUsage);
  assert.equal(stat4.quelle, 'codex');
  assert.equal(stat4.tokens, null);
  assert.equal(stat4.cache, null);

  // 5. Zwei Versuche derselben Quelle (codex:a scheitert mit 650/400, codex:b gelingt mit 650/400) -> Fehlversuch nicht überschrieben!
  const ablageWdh = mkdtempSync(join(tmpdir(), 'zm-wdh-'));
  writeFileSync(join(ablageWdh, '1-plan.md'), 'Plan');
  const codexWdh = join(ablageWdh, 'codex-wdh.mjs');
  writeFileSync(
    codexWdh,
    `import { writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
const m = a[a.indexOf('-m') + 1];
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50 } }));
if (m === 'a') process.exit(1);
writeFileSync(a[a.indexOf('-o') + 1], process.env.FAKE_ANTWORT ?? '');
`,
  );
  const r5 = spawnSync(skript, [...PRUEFER, ablageWdh], {
    encoding: 'utf8',
    env: { ...process.env, DIRIGENT_PRUEFER: 'codex:a codex:b', DIRIGENT_CODEX: `${process.execPath} ${codexWdh}`, FAKE_ANTWORT: gut },
  });
  assert.equal(r5.status, 0, r5.stdout);
  const stat5 = zeile(ablageWdh);
  assert.equal(stat5.quelle, 'codex');
  assert.equal(stat5.tokens, 650);
  assert.equal(stat5.cache, 400);
  assert.equal(stat5.fehlversuch_tokens, 650);
  assert.equal(stat5.fehlversuch_cache, 400);
});

test('Stufe 6: claude-Prüfer (Hülle + Fake), lokal-Prüfer (Mock-HTTP), codex effort, pruefer.json und review --json', async () => {
  // 1. claudePrueferBwrapArgs schottet Docker, /run/user und fremdes HOME ab
  const home = mkdtempSync(join(tmpdir(), 'zm-home-'));
  mkdirSync(join(home, '.claude'));
  const bArgs = claudePrueferBwrapArgs(home, 999999, '/tmp/wt');
  assert.ok(bArgs.includes('--ro-bind') && bArgs.includes('/'));
  assert.ok(bArgs.includes('--tmpfs') && bArgs.includes(home));
  assert.ok(!bArgs.includes(join(home, '.claude'))); // der echte Ordner wird nie gebunden (nur aus dem Prüfer-Heim)

  // 2. Fake-Claude als Zweitmeinung über DIRIGENT_PRUEFER_DATEI + codex mit effort
  const ablage = mkdtempSync(join(tmpdir(), 'zm-s6-'));
  writeFileSync(join(ablage, '1-plan.md'), 'Plan mit src/a.ts');
  const prueferDatei = join(ablage, 'pruefer.json');
  const claudeFake = join(ablage, 'fake-claude-zm.mjs');
  const argsLog = join(ablage, 'claude-args.json');
  writeFileSync(claudeFake, `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify({ args: process.argv.slice(2), effort: process.env.CLAUDE_CODE_EFFORT_LEVEL }));
console.log(JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Read', input: { file_path: 'src/a.ts' } }] } }));
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: false, structured_output: ${gut}, model_usage_since_last_result: { sonnet: { inputTokens: 100, outputTokens: 25, cacheReadInputTokens: 500 } } }));
`);
  writeFileSync(prueferDatei, JSON.stringify([{ name: 'claude', modell: 'sonnet', effort: 'high' }]));
  const rClaude = spawnSync(skript, [...PRUEFER, ablage], {
    encoding: 'utf8',
    env: { ...process.env, DIRIGENT_PRUEFER_DATEI: prueferDatei, DIRIGENT_CLAUDE: `${process.execPath} ${claudeFake}` },
  });
  assert.equal(rClaude.status, 0, rClaude.stdout + rClaude.stderr);
  assert.match(readFileSync(join(ablage, '2-zweitmeinung.md'), 'utf8'), /^Quelle: Claude\n\nUrteil: tragfähig mit Änderungen\n/);
  const cArgs = JSON.parse(readFileSync(argsLog, 'utf8'));
  assert.equal(cArgs.effort, 'high');
  assert.ok(cArgs.args.includes('--permission-mode') && cArgs.args.includes('plan'));
  const statClaude = JSON.parse(readFileSync(join(ablage, '.zm-statistik.jsonl'), 'utf8').trim());
  assert.deepEqual({ quelle: statClaude.quelle, modell: statClaude.modell, effort: statClaude.effort, tokens: statClaude.tokens, cache: statClaude.cache },
    { quelle: 'claude', modell: 'sonnet', effort: 'high', tokens: 125, cache: 500 });

  // 3. codex mit effort übergibt -c model_reasoning_effort=...
  const ablageCodex = mkdtempSync(join(tmpdir(), 'zm-codex-eff-'));
  writeFileSync(join(ablageCodex, '1-plan.md'), 'Plan');
  const codexPfad = join(ablageCodex, 'pruefer.json');
  const codexFake = join(ablageCodex, 'codex-eff.mjs');
  const codexArgs = join(ablageCodex, 'codex-args.json');
  writeFileSync(codexFake, `import { writeFileSync } from 'node:fs';
const a = process.argv.slice(2);
writeFileSync(${JSON.stringify(codexArgs)}, JSON.stringify(a));
writeFileSync(a[a.indexOf('-o') + 1], process.env.FAKE_ANTWORT ?? '');
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', exit_code: 0 } }));
`);
  writeFileSync(codexPfad, JSON.stringify([{ name: 'codex', modell: 'gpt-5', effort: 'xhigh' }]));
  const rCodex = spawnSync(skript, [...PRUEFER, ablageCodex], {
    encoding: 'utf8',
    env: { ...process.env, DIRIGENT_PRUEFER_DATEI: codexPfad, DIRIGENT_CODEX: `${process.execPath} ${codexFake}`, FAKE_ANTWORT: gut },
  });
  assert.equal(rCodex.status, 0, rCodex.stdout);
  assert.ok(JSON.parse(readFileSync(codexArgs, 'utf8')).includes('model_reasoning_effort=xhigh'));

  // 4. lokal-Prüfer (Zweitmeinung im echten Git-Repo, Code-Review mit Daten des Dienstes)
  const repo = mkdtempSync(join(tmpdir(), 'zm-repo-'));
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { encoding: 'utf8' });
  git('init', '-q', '-b', 'main');
  git('remote', 'add', 'origin', repo);
  writeFileSync(join(repo, 'app.ts'), 'export const v = 1;\n');
  git('add', '.');
  git('commit', '-qm', 'init');
  git('fetch', '-q', 'origin');
  git('switch', '-qc', 'agent/PROJ-1');
  writeFileSync(join(repo, 'app.ts'), 'export const v = 2;\n');
  git('commit', '-am', 'feat');

  let runde = 0;
  const srv = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw);
      runde += 1;
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (body.model === 'null-json') {
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: 'null' } }], usage: { prompt_tokens: 40, completion_tokens: 5 } }));
      } else if (runde === 1) {
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', tool_calls: [{ id: 't1', type: 'function', function: { name: 'read_file', arguments: '{"path":"app.ts"}' } }] } }], usage: { prompt_tokens: 50, completion_tokens: 10 } }));
      } else {
        const istReview = body.messages.some((m: any) => String(m.content).includes('Code-Prüfer'));
        const out = istReview
          ? { urteil: 'freigabe', pflicht_aenderungen: [], findings: ['Sauber'], nicht_geprueft: [] }
          : { urteil: 'tragfähig', pflicht_aenderungen: [], findings: [], nicht_geprueft: [] };
        res.end(JSON.stringify({ choices: [{ message: { role: 'assistant', content: JSON.stringify(out) } }], usage: { prompt_tokens: 80, completion_tokens: 20 } }));
      }
    });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const srvUrl = `http://127.0.0.1:${(srv.address() as { port: number }).port}/v1`;

  try {
    const spawnAsync = (cmd: string, args: string[], opts: { cwd: string; env: Record<string, string | undefined> }) =>
      new Promise<{ status: number | null; stdout: string; stderr: string }>((ok) => {
        const k = spawn(cmd, args, { cwd: opts.cwd, env: opts.env, stdio: ['ignore', 'pipe', 'pipe'] });
        let stdout = '', stderr = '';
        k.stdout.on('data', (d) => { stdout += d.toString(); });
        k.stderr.on('data', (d) => { stderr += d.toString(); });
        k.on('close', (status) => ok({ status, stdout, stderr }));
      });

    const ablageLokal = join(repo, '.ablage-test');
    mkdirSync(ablageLokal);
    writeFileSync(join(ablageLokal, '1-plan.md'), 'Plan für app.ts');
    const lp = join(ablageLokal, 'pruefer.json');
    writeFileSync(lp, JSON.stringify([{ name: 'lokal', modell: 'qwen', effort: 'medium', url: srvUrl }]));
    const rLok = await spawnAsync(skript, [...PRUEFER, ablageLokal], { cwd: repo, env: { ...process.env, DIRIGENT_PRUEFER_DATEI: lp } });
    assert.equal(rLok.status, 0, rLok.stdout + rLok.stderr);
    assert.match(readFileSync(join(ablageLokal, '2-zweitmeinung.md'), 'utf8'), /^Quelle: Lokal\n\nUrteil: tragfähig\n/);

    // Code-Review: `pruefer.ts review --json` mit den Daten des Dienstes; Ausfälle melden den vorhandenen Verbrauch.
    const prueferTs = fileURLToPath(new URL('./pruefer.ts', import.meta.url));
    const [head, basis] = ['HEAD', 'origin/main'].map((r) => git('rev-parse', r).trim());
    const daten = join(ablageLokal, 'review-daten.json');
    writeFileSync(daten, JSON.stringify({ head, basis, dateien: ['app.ts'], diff: git('diff', basis, head) }));
    const review = async (p: object) => {
      runde = 0;
      const r = await spawnAsync(process.execPath, [prueferTs, 'review', '--json'], { cwd: repo, env: { ...process.env, DIRIGENT_CODE_PRUEFER: JSON.stringify({ anbieter: 'lokal', ...p }), DIRIGENT_REVIEW_DATEN: daten } });
      assert.equal(r.status, 0, r.stderr);
      return JSON.parse(r.stdout.trim().split('\n').at(-1)!);
    };
    const gutes = await review({ modell: 'qwen', effort: 'low', url: srvUrl });
    assert.deepEqual([gutes.ok, gutes.urteil, gutes.blind, gutes.tokens, gutes.headSha, gutes.basisSha], [true, 'freigabe', false, 160, head, basis]);
    const weg = await review({ modell: 'qwen', url: 'http://127.0.0.1:1/v1' });
    assert.deepEqual([weg.ok, weg.ausgefallen, weg.quelle, weg.tokens, weg.cache], [false, true, 'lokal', null, null]);
    const leer = await review({ modell: 'null-json', url: srvUrl });
    assert.deepEqual([leer.ok, leer.ausgefallen, leer.tokens, leer.cache], [false, undefined, 45, null]);

    // claudePrueferBwrapArgs bindet Worktree und .git-common-dir nach --tmpfs home, wenn sie unter $HOME liegen
    const homeBase = mkdtempSync(join(tmpdir(), 'zm-home-'));
    try {
      const fakeRepo = join(homeBase, 'repo');
      const fakeWt = join(homeBase, 'wt', 'T-1');
      mkdirSync(fakeRepo, { recursive: true });
      execFileSync('git', ['-C', fakeRepo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'init', '-q', '-b', 'main']);
      writeFileSync(join(fakeRepo, 'f.txt'), 'hi\n');
      execFileSync('git', ['-C', fakeRepo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'add', '.']);
      execFileSync('git', ['-C', fakeRepo, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-qm', 'init']);
      execFileSync('git', ['-C', fakeRepo, 'worktree', 'add', '-q', '-b', 'agent/T-1', fakeWt]);
      const args = claudePrueferBwrapArgs(homeBase, process.getuid?.(), fakeWt);
      const tmpIdx = args.findIndex((x, i) => x === '--tmpfs' && args[i + 1] === homeBase);
      const wtIdx = args.findIndex((x, i) => x === '--ro-bind' && args[i + 1] === fakeWt);
      const gitIdx = args.findIndex((x, i) => x === '--ro-bind' && args[i + 1] === join(fakeRepo, '.git'));
      assert.ok(tmpIdx >= 0 && wtIdx > tmpIdx && gitIdx > tmpIdx, args.join(' '));
      const bwrapOk = (() => { try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
      if (bwrapOk) {
        const out = execFileSync('bwrap', [...args, '--', 'git', 'rev-parse', '--abbrev-ref', 'HEAD'], { encoding: 'utf8' });
        assert.equal(out.trim(), 'agent/T-1');
      }
    } finally {
      rmSync(homeBase, { recursive: true, force: true });
    }
  } finally {
    await new Promise<void>((ok) => srv.close(() => ok()));
    for (const d of [home, ablage, ablageCodex, repo]) rmSync(d, { recursive: true, force: true });
  }
});

test('Claude als Prüfer: weitere results mit leerem Zuwachs zählen total_cost_usd nicht noch einmal', () => {
  const r = (mu?: object) => JSON.stringify({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.4, model_usage_since_last_result: mu });
  const kosten = (...z: string[]) => parseClaudeStream(z.join('\n')).usage.kostenUsd;
  assert.equal(kosten(r({ m: { inputTokens: 1, costUSD: 0.4 } }), r({}), r({})), 0.4);
  assert.equal(kosten(r({ m: { inputTokens: 1 } })), 0.4); // ohne costUSD weiter Rückfall
  assert.equal(kosten(r()), 0.4);
});
