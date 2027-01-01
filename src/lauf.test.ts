import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brauche } from '../test/brauche.ts';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { homedir, tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as warte } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import type { Einstellungen } from './config.ts';
import { TRACKER } from '../test/konfig.ts';
import { DOCKER_SOCK, HOOK_ENV, HOOK_FRIST_S, huelle, miss, mitDockerSperre, mitStrengerHuelle, prozesseIn, pruefeDockerSperre, scopeArgs, scopeProzesse, starteLauf } from './lauf.ts';
import { pfade } from './arbeitsplatz.ts';
import { zweitmeinungFuerSession } from './zweitmeinung-dienst.ts';
import { prueferBwrapArgs } from './pruefer.ts';

const w = mkdtempSync(join(tmpdir(), 'dirigent-lauf-'));
const e = { worktrees: w, max_runden: 3, tracker: TRACKER } as Einstellungen;
const ablage = join(w, 'PROJ-1.ablage');
mkdirSync(join(w, 'PROJ-1'));
mkdirSync(ablage);
const steuerung = join(w, 'steuerung.json');
process.env.FAKE_STEUERUNG = steuerung;
process.env.YOUTRACK_TOKEN = 'geheim';
process.env.YOUTRACK_API_TOKEN = 'installation';
const claude = [process.execPath, fileURLToPath(new URL('../test/fake-claude.mjs', import.meta.url))];
const lauf = (s: object, fortsetzen = false) => {
  writeFileSync(steuerung, JSON.stringify({ 'PROJ-1': s }));
  return starteLauf({ e, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen, freigaben: ['dsgvo', 'auth'], claude, env: { TEST_DATABASE_URL: 'postgres://t@localhost:5999/jobmanagement_test', DIRIGENT_TESTDB_FEHLER: 'x', DIRIGENT_INSTANZ: 'abc123' } });
};
const nutzung = (o: number) => ({ m: { inputTokens: 1, outputTokens: o, cacheCreationInputTokens: 10, cacheReadInputTokens: 99999 } });

test('Strom: Werkzeug, zwei result-Ereignisse, Token-Zuwachs, Rundengrenze, Umgebung', async () => {
  const l = lauf({
    zeilen: [
      'kein json',
      { type: 'assistant', message: { content: [{ type: 'tool_use', name: 'Bash', input: { command: 'x'.repeat(100) } }] } },
      { type: 'result', subtype: 'success', is_error: false, model_usage_since_last_result: nutzung(100) },
    ],
    pause: 300,
    zeilen2: [{ type: 'result', subtype: 'error_max_turns', is_error: true, model_usage_since_last_result: nutzung(5) }],
    exit: 1,
  }, true);
  await warte(150);
  assert.equal(l.beendet, false);
  assert.equal(await l.ende, 1);
  assert.equal(l.beendet, true);
  assert.equal(l.letztesWerkzeug, 'Bash'); // nur der Name, keine Befehlsargumente auf der Status-Seite
  assert.equal(l.tokens, 111 + 16);
  assert.equal(l.cacheTokens, 2 * 99999);
  assert.equal(l.maxRunden, true);
  const aufruf = JSON.parse(readFileSync(join(ablage, 'fake-aufrufe.jsonl'), 'utf8').trim().split('\n').at(-1)!);
  assert.deepEqual(aufruf.args.slice(0, 15), ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'haiku', '--max-turns', '3', '--permission-mode', 'auto', '--strict-mcp-config', '--add-dir', ablage, '--settings', join(pfade(e, 'PROJ-1').zustand, 'settings.json')]);
  assert.equal(aufruf.args.at(-1), '--continue');
  assert.equal(aufruf.args.includes('--mcp-config'), false);
  assert.equal(aufruf.stdin, 'Hallo');
  assert.equal(aufruf.freigabe, 'dsgvo,auth');
  // Ohne Schlüssel: Basis main, keine Stoppzonen-Datei (Hook nimmt nur die festen Zonen).
  assert.equal(aufruf.basis, 'main');
  assert.equal(aufruf.stoppzonen, '');
  assert.equal(aufruf.token, null);
  assert.equal(aufruf.testDb, 'postgres://t@localhost:5999/jobmanagement_test');
  assert.equal(aufruf.testDbFehler, 'x');
  assert.equal(aufruf.instanz, 'abc123'); // DIRIGENT_INSTANZ aus richteEin kommt in der Session an
  assert.equal(aufruf.kompakt, null);
  assert.equal(aufruf.advisorAus, '1'); // kein advisorModel aus persönlichen Einstellungen
  assert.equal(aufruf.cwd, join(w, 'PROJ-1'));
  const settings = JSON.parse(readFileSync(join(pfade(e, 'PROJ-1').zustand, 'settings.json'), 'utf8'));
  assert.match(settings.hooks.PreToolUse[0].hooks[0].command, /src\/hook\.ts"$/);
  // Ausdrücklich false, sonst schaltet eine .claude/settings.local.json der Session den Hook ab (--settings gilt nur für gesetzte Schlüssel).
  assert.equal(settings.disableAllHooks, false);
});

test('Strom: Tätigkeit nur als Listenwert; Befehlstext steht nirgends am Lauf und kaputte Eingaben halten den Strom nicht an', async () => {
  const geheim = `SECRET-${'x9'.repeat(12)}`;
  const nutze = (name: unknown, input?: unknown) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', name, input }] } });
  const l = lauf({
    zeilen: [
      nutze('Bash', null), nutze('Bash', { command: { command: geheim } }), nutze('Unbekannt', geheim), nutze(null, [geheim]), nutze('Bash'),
      nutze('Bash', { command: `TOKEN=${geheim} pnpm test /pfad/${geheim}` }),
      { type: 'assistant', message: { id: 'm1', content: [], usage: { input_tokens: 1, output_tokens: 1 } } },
      { type: 'result', subtype: 'success', is_error: false, model_usage_since_last_result: nutzung(100) },
    ],
  });
  assert.equal(await l.ende, 0);
  assert.deepEqual([l.taetigkeit, l.letztesWerkzeug, l.tokens], ['tests', 'Bash', 111]);
  assert.ok(!JSON.stringify(l).includes(geheim));
});

// Stufe 6: eine Umgebung für Prozess und --settings. Was hook.ts liest, steht dort immer, inaktiv leer: ein fehlender Eintrag ließe sich über
// Projekt-, lokale oder Benutzer-Einstellungen fälschen. Alles andere bleibt, wie es war; andere Anbieter bekommen keine neuen Variablen.
test('Hook-Einstellungen: fester Inhalt, jede in hook.ts gelesene Variable unter env, gleich der Prozessumgebung; Planer anderer Anbieter unverändert', async () => {
  const quelle = readFileSync(new URL('./hook.ts', import.meta.url), 'utf8') + readFileSync(new URL('./stoppzonen.ts', import.meta.url), 'utf8');
  assert.deepEqual([...new Set(quelle.match(/DIRIGENT_[A-Z_]+/g))].sort(), [...HOOK_ENV].sort());
  assert.ok(HOOK_FRIST_S > 7 * 15); // Summe der Git-Fristen eines Aufrufs

  const wt = mkdtempSync(join(tmpdir(), 'dirigent-hookenv-'));
  const ab = join(wt, 'PROJ-1.ablage');
  mkdirSync(join(wt, 'PROJ-1'));
  mkdirSync(ab);
  const skript = join(ab, 'zeige.mjs'); // in der Ablage: auch in der Eval-Hülle sichtbar
  writeFileSync(skript, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(join(ab, 'env.json'))}, JSON.stringify(process.env));`);
  const starte = async (x: Partial<Parameters<typeof starteLauf>[0]>, extra: Partial<Einstellungen> = {}) => {
    const l = starteLauf({ e: { ...e, worktrees: wt, ...extra } as Einstellungen, ticket: 'PROJ-1', modell: 'haiku', prompt: 'x', fortsetzen: false, freigaben: ['auth', 'ci'], claude: [process.execPath, skript], ...x });
    assert.equal(await l.ende, 0, l.fehlerText);
    const env = JSON.parse(readFileSync(join(ab, 'env.json'), 'utf8')) as Record<string, string>;
    return Object.fromEntries(Object.entries(env).filter(([k]) => k.startsWith('DIRIGENT_') && process.env[k] === undefined));
  };
  const einst = () => JSON.parse(readFileSync(join(pfade({ ...e, worktrees: wt } as Einstellungen, 'PROJ-1').zustand, 'settings.json'), 'utf8'));
  const basis = { DIRIGENT_TICKET: 'PROJ-1', DIRIGENT_WORKTREE: join(wt, 'PROJ-1'), DIRIGENT_ABLAGE: ab, DIRIGENT_FREIGABE: 'auth,ci', DIRIGENT_BASIS: 'main', DIRIGENT_STOPPZONEN: '', DIRIGENT_STUFE: '', DIRIGENT_BEREICHE: '{}' };
  const aus = { DIRIGENT_WORKFLOWS: '', DIRIGENT_OHNE_PUSH: '', DIRIGENT_EVAL: '', DIRIGENT_EVAL_READONLY: '' };

  // Betrieb ohne Session-Benutzer: Prozessumgebung wie bisher plus die leeren Schalter, --settings mit denselben Werten.
  const eins = await starte({ env: { DIRIGENT_WORKFLOWS: 'scan.yml', DIRIGENT_SPUREN: '/spuren' } }, { stoppzonen_datei: 'ops/zonen.toml', stoppzonen_stufe: 'chef', basis_zweig: 'dev' });
  const soll = { ...basis, ...aus, DIRIGENT_WORKFLOWS: 'scan.yml', DIRIGENT_BASIS: 'dev', DIRIGENT_STOPPZONEN: 'ops/zonen.toml', DIRIGENT_STUFE: 'chef' };
  assert.deepEqual(eins, { ...soll, DIRIGENT_SPUREN: '/spuren' });
  assert.deepEqual(einst(), {
    disableAllHooks: false, env: soll,
    hooks: { PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash', hooks: [{
      type: 'command', timeout: HOOK_FRIST_S, onFailure: 'block', command: `${JSON.stringify(process.execPath)} ${JSON.stringify(fileURLToPath(new URL('./hook.ts', import.meta.url)))}`,
    }] }] },
  });
  // Jeder Schalter an und aus: immer alle Namen.
  for (const [x, an] of [[{}, {}], [{ env: { DIRIGENT_OHNE_PUSH: '1' } }, { DIRIGENT_OHNE_PUSH: '1' }]] as [Partial<Parameters<typeof starteLauf>[0]>, object][]) {
    await starte(x);
    assert.deepEqual(einst().env, { ...basis, ...aus, ...an });
  }

  // [stoppzonen]: als JSON in Prozess und --settings.
  const tab = await starte({}, { stoppzonen: { datenbank: ['db/**'] } });
  assert.deepEqual([tab.DIRIGENT_BEREICHE, einst().env], ['{"datenbank":["db/**"]}', { ...basis, ...aus, DIRIGENT_BEREICHE: '{"datenbank":["db/**"]}' }]);

  // Evals mit eigenem HOME: die Eval-Hülle kopiert sonst die echten Anmeldungen.
  const home = process.env.HOME;
  process.env.HOME = mkdtempSync(join(tmpdir(), 'dirigent-hookenv-home-'));
  try {
    for (const readonly of [true, false]) {
      await starte({ evalModus: { readonly } });
      assert.deepEqual(einst().env, { ...basis, ...aus, DIRIGENT_EVAL: '1', DIRIGENT_EVAL_READONLY: readonly ? '1' : '' });
    }
  } finally { rmSync(process.env.HOME, { recursive: true, force: true }); process.env.HOME = home; }

  // codex/lokal: kein Hook, keine --settings, Umgebung ohne die neuen leeren Schalter.
  rmSync(join(pfade({ ...e, worktrees: wt } as Einstellungen, 'PROJ-1').zustand, 'settings.json'));
  assert.deepEqual(await starte({ anbieter: 'codex', planerLauf: [process.execPath, skript], env: { DIRIGENT_WORKFLOWS: '' } }), { ...basis, DIRIGENT_WORKFLOWS: '' });
  assert.equal('CLAUDE_CODE_DISABLE_ADVISOR_TOOL' in JSON.parse(readFileSync(join(ab, 'env.json'), 'utf8')), false); // nur für Claude
  assert.throws(einst, /ENOENT/);
  rmSync(wt, { recursive: true, force: true });
});

const result = (o: number) => ({ type: 'result', subtype: 'success', is_error: false, model_usage_since_last_result: { m: { inputTokens: 1, outputTokens: o, cacheCreationInputTokens: 10 } } });
test('Live-Zähler: usage je Message-ID einmal, result ersetzt den Live-Anteil', async () => {
  const msg = (id: string, o: number) => ({ type: 'assistant', message: { id, content: [], usage: { input_tokens: 2, output_tokens: o, cache_creation_input_tokens: 100, cache_read_input_tokens: 1000 } } });
  const l = lauf({ zeilen: [msg('a', 5), msg('a', 7), msg('b', 1)], pause: 300, zeilen2: [result(50), msg('c', 3)], schlaf: 300 });
  for (let i = 0; i < 50 && l.tokens === 0; i++) await warte(20);
  await warte(50);
  assert.equal(l.tokens, 109 + 103); // a zählt einmal mit dem neuesten Stand
  assert.equal(l.cacheTokens, 2000);
  await l.ende;
  assert.equal(l.tokens, 61 + 105); // exakter Zuwachs aus result, danach wieder live
  assert.equal(l.cacheTokens, 1000);
});

test('Fehler-Ergebnis, stderr und Limit', async () => {
  const l = lauf({
    zeilen: [
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', resetsAt: 1 } },
      { type: 'rate_limit_event', rate_limit_info: { status: 'rejected', resetsAt: 1800000000 } },
      { type: 'result', subtype: 'error_during_execution', is_error: true, result: 'API kaputt' },
    ],
    exit: 2,
  });
  assert.equal(await l.ende, 2);
  assert.equal(l.limitBis, 1800000000 * 1000);
  assert.equal(l.limitResetBekannt, true);
  assert.equal(l.fehlerText, 'API kaputt');
});

test('Messdaten: costUSD, duration_ms, duration_api_ms, session_id und modelUsage-Contract', async () => {
  writeFileSync(
    steuerung,
    JSON.stringify({
      'PROJ-1': {
        zeilen: [
          { type: 'system', subtype: 'init', session_id: 'sess-123' },
          {
            type: 'result',
            subtype: 'success',
            is_error: false,
            session_id: 'sess-123',
            duration_ms: 1200,
            duration_api_ms: 900,
            total_cost_usd: 9.99, // ignoriert, weil model_usage_since_last_result costUSD liefert
            modelUsage: { m: { inputTokens: 99999, outputTokens: 99999, costUSD: 5.0 } }, // kumulativ: ignoriert!
            model_usage_since_last_result: { m: { inputTokens: 10, outputTokens: 20, cacheCreationInputTokens: 5, cacheReadInputTokens: 100, costUSD: 0.12 } },
          },
          {
            type: 'result',
            subtype: 'success',
            is_error: false,
            duration_ms: 300,
            duration_api_ms: 200,
            model_usage_since_last_result: { m: { inputTokens: 1, outputTokens: 2, costUSD: 0.03 } },
          },
        ],
      },
    }),
  );
  const l = starteLauf({
    e,
    ticket: 'PROJ-1',
    modell: 'haiku',
    prompt: 'Hallo',
    fortsetzen: false,
    freigaben: [],
    claude,
    env: { CLAUDE_CODE_EFFORT_LEVEL: 'high' },
  });
  assert.equal(await l.ende, 0);
  assert.equal(l.modell, 'haiku');
  assert.equal(l.effort, 'high');
  assert.equal(l.sessionId, 'sess-123');
  assert.equal(l.tokens, 38); // nur Zuwachs, kein kumulatives modelUsage
  assert.equal(l.cacheTokens, 100);
  assert.ok(Math.abs((l.kostenUsd ?? 0) - 0.15) < 1e-9);
  assert.equal(l.cliDauerMs, 1500);
  assert.equal(l.cliApiDauerMs, 1100);
  assert.equal(l.hatNutzung, true);
  assert.equal(l.nutzungVollstaendig, true);
});

test('Messdaten: mehrere results mit leerem Zuwachs (Hintergrund-Subagenten) zählen Kosten und Tokens einmal, je Modell getrennt', async () => {
  const r = (mu: object) => ({ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 7.5, model_usage_since_last_result: mu });
  const l = lauf({
    zeilen: [
      r({ 'modell-a': { inputTokens: 10, outputTokens: 5, costUSD: 2 }, 'modell-b': { inputTokens: 1, outputTokens: 1, costUSD: 0.5 } }),
      r({}), r({}),
      r({ 'modell-a': { inputTokens: 3, outputTokens: 0, costUSD: 1 } }),
    ],
  });
  assert.equal(await l.ende, 0);
  assert.equal(l.kostenUsd, 3.5); // nicht + 2 × 7.5
  assert.deepEqual(l.kostenJeModell, { 'modell-a': 3, 'modell-b': 0.5 });
  assert.equal(l.tokens, 20);
  assert.equal(l.nutzungVollstaendig, true);

  // Fehlen in einem Zuwachs die Modellkosten, zählt der kumulierte Rückfallbetrag mit: Beide Summen gehen auseinander, daran erkennt die
  // Auswertung (kostenSicher in status.ts) den ungenauen Lauf, obwohl die Nutzung vollständig ist.
  const gemischt = lauf({ zeilen: [r({ m: { inputTokens: 1, outputTokens: 1, costUSD: 1 } }), { ...r({ m: { inputTokens: 1, outputTokens: 1 } }), total_cost_usd: 3 }] });
  assert.equal(await gemischt.ende, 0);
  assert.deepEqual([gemischt.kostenUsd, gemischt.kostenJeModell, gemischt.nutzungVollstaendig], [4, { m: 1 }, true]);

  // Offene Live-Tokens bleiben stehen und der Lauf bleibt „teilweise“, wenn danach nur ein leeres result kommt.
  const offen = lauf({ zeilen: [r({ m: { inputTokens: 1, outputTokens: 1, costUSD: 1 } }), { type: 'assistant', message: { id: 'x', content: [], usage: { input_tokens: 4, output_tokens: 2 } } }, r({})] });
  assert.equal(await offen.ende, 0);
  assert.deepEqual([offen.tokens, offen.kostenUsd, offen.nutzungVollstaendig], [8, 1, false]);
});

test('Messdaten: total_cost_usd Fallback vs. fehlende Kosten vs. fehlende Usage', async () => {
  const lFallback = lauf({
    zeilen: [{ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.42, model_usage_since_last_result: nutzung(5) }],
  });
  assert.equal(await lFallback.ende, 0);
  assert.equal(lFallback.kostenUsd, 0.42);
  assert.equal(lFallback.kostenJeModell, null);
  assert.equal(lFallback.nutzungVollstaendig, true);

  const lOhneKosten = lauf({
    zeilen: [{ type: 'result', subtype: 'success', is_error: false, model_usage_since_last_result: nutzung(5) }],
  });
  assert.equal(await lOhneKosten.ende, 0);
  assert.equal(lOhneKosten.kostenUsd, null);

  const lOhneUsage = lauf({
    zeilen: [{ type: 'result', subtype: 'success', is_error: false }],
  });
  assert.equal(await lOhneUsage.ende, 0);
  assert.equal(lOhneUsage.hatNutzung, false);
  assert.equal(lOhneUsage.nutzungVollstaendig, false);
  assert.equal(lOhneUsage.kostenUsd, null);
  assert.equal(lOhneUsage.cliDauerMs, null);

  // Assistant-Live-Tokens bleiben erhalten, wenn danach ein result ohne model_usage_since_last_result kommt
  const lTeilweise = lauf({
    zeilen: [
      { type: 'assistant', message: { id: 'm1', content: [], usage: { input_tokens: 20, output_tokens: 30, cache_read_input_tokens: 500 } } },
      { type: 'result', subtype: 'success', is_error: false },
    ],
  });
  assert.equal(await lTeilweise.ende, 0);
  assert.equal(lTeilweise.tokens, 50);
  assert.equal(lTeilweise.cacheTokens, 500);
  assert.equal(lTeilweise.hatNutzung, true);
  assert.equal(lTeilweise.nutzungVollstaendig, false);

  // Ein zweites result ohne model_usage_since_last_result setzt nutzungVollstaendig wieder auf false
  const lGemischt = lauf({
    zeilen: [
      { type: 'result', subtype: 'success', is_error: false, model_usage_since_last_result: nutzung(5) },
      { type: 'result', subtype: 'success', is_error: false },
    ],
  });
  assert.equal(await lGemischt.ende, 0);
  assert.equal(lGemischt.tokens, 16);
  assert.equal(lGemischt.hatNutzung, true);
  assert.equal(lGemischt.nutzungVollstaendig, false);
});

test('LimitInfo: allowed mit utilization setzt limitInfo ohne limitBis; rejected ohne resetsAt nutzt Fallback', async () => {
  const lAllowed = lauf({
    zeilen: [{ type: 'rate_limit_event', rate_limit_info: { status: 'allowed_warning', rateLimitType: 'five_hour', utilization: 0.85, resetsAt: 1900000000 } }],
  });
  assert.equal(await lAllowed.ende, 0);
  assert.equal(lAllowed.limitBis, null);
  assert.equal(lAllowed.limitResetBekannt, false);
  assert.equal(lAllowed.limitInfo?.status, 'allowed_warning');
  assert.equal(lAllowed.limitInfo?.limitTyp, 'five_hour');
  assert.equal(lAllowed.limitInfo?.auslastung, 0.85);
  assert.equal(lAllowed.limitInfo?.resetsAtMs, 1900000000 * 1000);

  const vor = Date.now();
  const lRejected = lauf({
    zeilen: [{ type: 'rate_limit_event', rate_limit_info: { status: 'rejected', rate_limit_type: 'seven_day' } }],
  });
  assert.equal(await lRejected.ende, 0);
  assert.ok((lRejected.limitBis ?? 0) >= vor + 59 * 60_000);
  assert.equal(lRejected.limitResetBekannt, false);
  assert.equal(lRejected.limitInfo?.status, 'rejected');
  assert.equal(lRejected.limitInfo?.limitTyp, 'seven_day');
  assert.equal(lRejected.limitInfo?.resetsAtMs, null);
  assert.equal(lRejected.limitInfo?.auslastung, null);
});

test('beende() trifft ein Enkelkind', async () => {
  const l = lauf({ enkel: true, schlaf: 30_000 });
  let pid = 0;
  for (let i = 0; i < 50 && !pid; i++) {
    await warte(50);
    try { pid = Number(readFileSync(join(ablage, 'enkel.pid'), 'utf8')); } catch {}
  }
  assert.ok(pid > 0);
  l.beende();
  assert.equal(await l.ende, null);
  let lebt = true;
  for (let i = 0; i < 40 && lebt; i++) {
    await warte(50);
    try { process.kill(pid, 0); } catch { lebt = false; }
  }
  assert.equal(lebt, false);
});

test('mcp aus WORKFLOW.md geht als --mcp-config an die Session, --strict-mcp-config bleibt', async () => {
  const mcp = '{"mcpServers":{"svelte":{"type":"stdio","command":"npx","args":["-y","@sveltejs/mcp"]}}}';
  writeFileSync(steuerung, JSON.stringify({ 'PROJ-1': { zeilen: [{ type: 'result', subtype: 'success', is_error: false }] } }));
  const l = starteLauf({ e: { ...e, mcp, kompakt_fenster: 400000 } as Einstellungen, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen: true, freigaben: [], claude });
  await l.ende;
  const aufruf = JSON.parse(readFileSync(join(ablage, 'fake-aufrufe.jsonl'), 'utf8').trim().split('\n').at(-1)!);
  assert.deepEqual(aufruf.args.slice(-3), ['--mcp-config', mcp, '--continue']);
  assert.equal(aufruf.args.includes('--strict-mcp-config'), true);
  assert.equal(aufruf.kompakt, '400000');
});

test('Messung: Höchstwert bleibt, auch wenn die cgroup sinkt oder verschwunden ist', () => {
  const cg = mkdtempSync(join(tmpdir(), 'dirigent-cg-'));
  const l = { ramPeakGb: null as number | null, swapPeakGb: null as number | null };
  miss(cg, l);
  assert.deepEqual(l, { ramPeakGb: null, swapPeakGb: null }); // ohne Dateien: nicht gemessen
  writeFileSync(join(cg, 'memory.peak'), '2000000000\n');
  writeFileSync(join(cg, 'memory.swap.peak'), '0\n');
  miss(cg, l);
  assert.deepEqual(l, { ramPeakGb: 2, swapPeakGb: 0 });
  writeFileSync(join(cg, 'memory.peak'), '1000000000\n');
  writeFileSync(join(cg, 'memory.swap.peak'), '500000000\n');
  miss(cg, l);
  assert.deepEqual(l, { ramPeakGb: 2, swapPeakGb: 0.5 });
  rmSync(cg, { recursive: true });
  miss(cg, l);
  assert.deepEqual(l, { ramPeakGb: 2, swapPeakGb: 0.5 });
});

test('Fallback: ohne nutzbares systemd-run startet die Session wie bisher, ohne Scope und ohne Messung', async () => {
  writeFileSync(steuerung, JSON.stringify({ 'PROJ-1': { zeilen: [{ type: 'result', subtype: 'success', is_error: false, model_usage_since_last_result: nutzung(1) }] } }));
  const l = starteLauf({ e, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen: false, freigaben: [], claude, systemdRun: '/gibt/es/nicht/systemd-run' });
  assert.equal(await l.ende, 0);
  assert.equal(l.scope, null);
  assert.deepEqual([l.ramPeakGb, l.swapPeakGb, l.tokens], [null, null, 12]);
});

const scopeGeht = (() => { try { execFileSync('systemd-run', ['--user', '--scope', '--quiet', '--collect', 'true'], { stdio: 'ignore' }); return true; } catch { return false; } })();
// Am vollen Namen: „dirigent-PROJ-1-*“ träfe auch Scopes anderer Testprozesse.
const aktiv = (l: { scope: string | null }) => execFileSync('systemctl', ['--user', 'list-units', '--all', '--plain', '--no-legend', `${l.scope}.scope`], { encoding: 'utf8' }).trim();
const scopes = () => execFileSync('systemctl', ['--user', 'list-units', '--all', '--plain', '--no-legend', 'dirigent-PROJ-1-*'], { encoding: 'utf8' }).trim();
test('Scope-Argumente: ohne und mit weicher MemoryHigh-Grenze', () => {
  assert.deepEqual(scopeArgs('dirigent-PROJ-1-9', 'bwrap', ['--', 'claude']), ['--user', '--scope', '--quiet', '--collect', '--unit=dirigent-PROJ-1-9', '--', 'bwrap', '--', 'claude']);
  assert.deepEqual(scopeArgs('dirigent-PROJ-1-9', 'bwrap', ['--', 'claude'], 7), ['--user', '--scope', '--quiet', '--collect', '--unit=dirigent-PROJ-1-9', '-p', 'MemoryHigh=7000000000', '--', 'bwrap', '--', 'claude']);
});

// Ist der Scope weg, räumt der Kern den beendeten Prozess erst kurz danach ab; bis dahin findet kill(pid, 0) ihn noch. Der Enkel schliefe 60 s.
const wegBinnen2s = async (pid: number) => {
  for (let i = 0; i < 40; i++) { try { process.kill(pid, 0); } catch { return true; } await warte(50); }
  return false;
};

test('Scope: 300 MB gemessen, MemoryHigh greift auf der cgroup, Prozessgruppen-Kill beendet Session und Enkel, kein Rest-Scope', { skip: brauche('systemd-run --user nicht nutzbar (XDG_RUNTIME_DIR?)', scopeGeht, 'integration') }, async () => {
  writeFileSync(steuerung, JSON.stringify({ 'PROJ-1': { speicher: 300, enkel: true, schlaf: 5_000 } }));
  const l = starteLauf({ e, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen: false, freigaben: [], claude, ramHighGb: 7 });
  assert.match(l.scope ?? '', /^dirigent-PROJ-1-\d+$/);
  let enkel = 0;
  for (let i = 0; i < 100 && ((l.ramPeakGb ?? 0) < 0.3 || !enkel); i++) {
    await warte(50);
    try { enkel = Number(readFileSync(join(ablage, 'enkel.pid'), 'utf8')); } catch {}
  }
  // Session und Enkel stehen im eigenen Scope, nicht in der cgroup des Aufrufers; memory.high ist gesetzt (~7 GB, seitengerundet).
  const cgPfad = readFileSync(`/proc/${l.pid}/cgroup`, 'utf8').trim().split('::')[1]!;
  for (const pid of [l.pid, enkel]) assert.match(readFileSync(`/proc/${pid}/cgroup`, 'utf8'), new RegExp(`/${l.scope}\\.scope\\n$`));
  const memHigh = Number(readFileSync(`/sys/fs/cgroup${cgPfad}/memory.high`, 'utf8').trim());
  assert.ok(memHigh >= 6_999_000_000 && memHigh <= 7_001_000_000, `memory.high ${memHigh}`);
  assert.ok(l.ramPeakGb! >= 0.3, `memory.peak ${l.ramPeakGb} GB`);
  assert.equal(typeof l.swapPeakGb, 'number');
  const spitze = l.ramPeakGb;
  l.beende();
  assert.equal(await l.ende, null);
  assert.ok(l.ramPeakGb! >= spitze!); // Höchstwert bleibt nach dem Ende
  let rest = scopes();
  for (let i = 0; i < 40 && rest; i++) { await warte(50); rest = scopes(); }
  assert.equal(rest, '');
  assert.ok(await wegBinnen2s(enkel));
  console.log(`# Beweis: Scope ${l.scope}, memory.peak ${l.ramPeakGb} GB, swap.peak ${l.swapPeakGb} GB, nach Kill kein Scope und kein Enkel`);
});

test('Scope: endet die Session (von selbst oder durch beende()), endet auch ein Enkel mit eigener Sitzung, kein Rest-Scope', { skip: brauche('systemd-run --user nicht nutzbar (XDG_RUNTIME_DIR?)', scopeGeht, 'integration') }, async () => {
  for (const abbruch of [false, true]) {
    rmSync(join(ablage, 'enkel.pid'), { force: true });
    writeFileSync(steuerung, JSON.stringify({ 'PROJ-1': { enkel: 'sitzung', schlaf: abbruch ? 30_000 : 300 } }));
    const l = starteLauf({ e, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen: false, freigaben: [], claude });
    let enkel = 0;
    for (let i = 0; i < 100 && !enkel; i++) {
      await warte(50);
      try { enkel = Number(readFileSync(join(ablage, 'enkel.pid'), 'utf8')); } catch {}
    }
    assert.ok(enkel > 0);
    try {
      if (abbruch) assert.ok((await scopeProzesse(e, `${l.scope}.scope`)).includes(`sleep (${enkel})`));
      if (abbruch) l.beende();
      assert.equal(await l.ende, abbruch ? null : 0);
      assert.deepEqual({ rest: aktiv(l), weg: await wegBinnen2s(enkel) }, { rest: '', weg: true });
    } finally { try { process.kill(enkel, 'SIGKILL'); } catch {} }
  }
});

// Der Scope-Name enthält nur Ticket und Millisekunde: Zwei Prozesse können denselben wählen, beim zweiten scheitert dann systemd-run.
test('Scope: gleicher Name, systemd-run des zweiten Laufs scheitert; dessen Ende lässt den fremden Scope in Ruhe', { skip: brauche('systemd-run --user nicht nutzbar (XDG_RUNTIME_DIR?)', scopeGeht, 'integration') }, async (t) => {
  writeFileSync(steuerung, JSON.stringify({ 'PROJ-1': { schlaf: 30_000 } }));
  const ms = Date.now();
  const start = () => {
    const uhr = t.mock.method(Date, 'now', () => ms);
    try { return starteLauf({ e, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen: false, freigaben: [], claude, scopePraefix: `dirigent_test-${process.pid}-` }); } finally { uhr.mock.restore(); }
  };
  const a = start();
  try {
    for (let i = 0; i < 100 && !(await scopeProzesse(e, a.scope!)).length; i++) await warte(20);
    const b = start();
    assert.equal(b.scope, a.scope);
    assert.equal(await b.ende, 1);
    assert.match(b.fehlerText, /already/);
    await warte(300);
    assert.equal(a.beendet, false);
    assert.ok((await scopeProzesse(e, a.scope!)).length > 0, 'Scope von Lauf A beendet');
  } finally { a.beende(); await a.ende; }
});

// Stirbt der Prozess, während systemd den Scope gerade anlegt, kann der Scope leer und aktiv stehen bleiben. Ein Wettlauf, darum viele Versuche.
test('Scope: Lauf sofort nach dem Start beendet, kein leerer aktiver Scope bleibt', { skip: brauche('systemd-run --user nicht nutzbar (XDG_RUNTIME_DIR?)', scopeGeht, 'integration') }, async () => {
  writeFileSync(steuerung, JSON.stringify({ 'PROJ-1': { schlaf: 5_000 } }));
  const praefix = `dirigent_test-${process.pid}-sofort-`;
  const versuche = 200;
  for (let i = 0; i < versuche; i++) {
    const l = starteLauf({ e, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen: false, freigaben: [], claude, scopePraefix: praefix });
    if (i % 10) await warte(i % 10); // 0 bis 9 ms: trifft verschiedene Stellen beim Anlegen des Scopes
    l.beende();
    await l.ende;
  }
  await warte(500);
  const rest = execFileSync('systemctl', ['--user', 'list-units', '--plain', '--no-legend', '--state=active', `${praefix}*`], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).map((z) => z.split(/\s+/)[0]);
  const tasks = rest.map((u) => execFileSync('systemctl', ['--user', 'show', '-p', 'TasksCurrent', '--value', '--', u], { encoding: 'utf8' }).trim());
  for (const u of rest) execFileSync('systemctl', ['--user', 'stop', '--', u]);
  assert.deepEqual(tasks, [], `${rest.length} von ${versuche} Scopes blieben aktiv (TasksCurrent: ${tasks.join(', ')})`);
});

// Ersatz für systemctl: schreibt seine Argumente mit und verhält sich wie rumpf.
const attrappe = (name: string, rumpf: string) => {
  const p = join(w, name);
  writeFileSync(p, `#!/bin/sh\n${rumpf}\n`);
  chmodSync(p, 0o755);
  return p;
};
const mitStopp = async (rumpf: string, systemdRun?: string) => {
  const log = join(w, 'systemctl.log');
  rmSync(log, { force: true });
  writeFileSync(steuerung, JSON.stringify({ 'PROJ-1': { schlaf: 300, exit: 3 } }));
  const meldungen: string[] = [];
  const vorher = console.error;
  console.error = (...a: unknown[]) => { meldungen.push(a.join(' ')); };
  try {
    const l = starteLauf({ e, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen: false, freigaben: [], claude, systemdRun, systemctl: attrappe('systemctl', `echo "$@" >> ${log}\n${rumpf}`), scopePraefix: `dirigent_test-${process.pid}-` });
    const start = Date.now();
    const code = await l.ende;
    return { l, code, ms: Date.now() - start, meldungen: meldungen.filter((m) => m.includes('Stop ')), aufrufe: existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [] };
  } finally { console.error = vorher; }
};

test('Scope-Stopp am Ende: genau der eigene volle Name; Fehler, Frist und „schon weg“ halten ende nicht auf', { skip: brauche('systemd-run --user nicht nutzbar (XDG_RUNTIME_DIR?)', scopeGeht, 'integration') }, async () => {
  const gut = await mitStopp('exit 0');
  assert.deepEqual([gut.code, gut.l.beendet, gut.aufrufe, gut.meldungen], [3, true, [`--user stop -- ${gut.l.scope}.scope`], []]);
  const weg = await mitStopp('echo "Unit x.scope not loaded." >&2; exit 5');
  assert.deepEqual([weg.code, weg.aufrufe.length, weg.meldungen], [3, 1, []]);
  const fehler = await mitStopp('echo kaputt >&2; exit 1');
  assert.deepEqual([fehler.code, fehler.l.beendet, fehler.meldungen.length], [3, true, 1]);
  assert.match(fehler.meldungen[0], /^\[PROJ-1\] Stop dirigent_test-\d+-PROJ-1-\d+: .*kaputt/);
  const haengt = await mitStopp('exec sleep 60');
  assert.deepEqual([haengt.code, haengt.l.beendet, haengt.meldungen.length], [3, true, 1]);
  assert.match(haengt.meldungen[0], /Timeout nach 10000 ms/);
  assert.ok(haengt.ms >= 9_900 && haengt.ms < 20_000, `${haengt.ms} ms`);
});

test('Scope-Stopp am Ende: systemd-run scheitert oder fehlt → kein Stopp, außer der Scope ist aktiv und leer', async () => {
  // Die Probe (ohne --unit) gelingt, der Start der Session scheitert: Es gibt einen Namen, aber keinen eigenen Scope.
  const ohneScope = attrappe('systemd-run', 'case "$*" in *--unit=*) exit 1;; esac');
  for (const [stand, stopps] of [['ActiveState=inactive\\nTasksCurrent=[not set]', 0], ['ActiveState=active\\nTasksCurrent=5', 0], ['ActiveState=active\\nTasksCurrent=0', 1]] as const) {
    const g = await mitStopp(`printf '${stand}\\n'`, ohneScope);
    assert.match(g.l.scope ?? '', /-PROJ-1-\d+$/);
    assert.deepEqual([g.code, g.aufrufe.filter((a) => a.startsWith('--user stop')), g.meldungen], [1, stopps ? [`--user stop -- ${g.l.scope}.scope`] : [], []], stand);
  }
  const kaputt = await mitStopp('exit 1', ohneScope); // Zustand nicht lesbar: nichts tun
  assert.deepEqual([kaputt.code, kaputt.aufrufe.length, kaputt.meldungen], [1, 1, []]);
  const ohne = await mitStopp('exit 0', '/gibt/es/nicht/systemd-run');
  assert.deepEqual([ohne.l.scope, ohne.code, ohne.aufrufe, ohne.meldungen], [null, 3, [], []]);
});

test('Scope: ein verspäteter Stopp trifft den Folgelauf desselben Tickets nicht', { skip: brauche('systemd-run --user nicht nutzbar (XDG_RUNTIME_DIR?)', scopeGeht, 'integration') }, async () => {
  const start = (s: object, systemctl?: string) => {
    writeFileSync(steuerung, JSON.stringify({ 'PROJ-1': s }));
    return starteLauf({ e, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen: false, freigaben: [], claude, systemctl });
  };
  const fertig = join(w, 'spaet-fertig');
  const alt = start({ schlaf: 300 }, attrappe('systemctl-spaet', `sleep 2; systemctl "$@"; echo $? > ${fertig}`));
  await warte(1_000); // Session vorbei, ihr Stopp steht noch aus
  assert.equal(alt.beendet, false);
  const neu = start({ schlaf: 30_000 });
  try {
    await alt.ende;
    assert.ok(existsSync(fertig));
    assert.notEqual(neu.scope, alt.scope);
    assert.ok(aktiv(neu).startsWith(`${neu.scope}.scope`), aktiv(neu));
    assert.equal(neu.beendet, false);
  } finally { neu.beende(); await neu.ende; }
  assert.equal(aktiv(neu), '');
});

test('Prozessliste eines Scopes: höchstens 10, Namen bereinigt, nicht lesbar = leer', async () => {
  const cg = mkdtempSync(join(w, 'procs-'));
  // Node benennt seinen Prozess beim Start selbst um (node-MainThread); erst process.title danach bleibt stehen.
  const kind = spawn(process.execPath, ['-e', "process.title = 'a@b`c'; setTimeout(() => {}, 30000)"], { stdio: 'ignore' });
  try {
    const comm = () => { try { return readFileSync(`/proc/${kind.pid}/comm`, 'utf8').trim(); } catch { return ''; } };
    for (let i = 0; i < 1000 && comm() !== 'a@b`c'; i++) await warte(10);
    writeFileSync(join(cg, 'cgroup.procs'), Array(12).fill(kind.pid).join('\n') + '\n');
    assert.deepEqual(prozesseIn(cg), Array(10).fill(`a_b_c (${kind.pid})`));
  } finally { kind.kill('SIGKILL'); }
  assert.deepEqual(prozesseIn(join(cg, 'fehlt')), []);
  assert.deepEqual(await scopeProzesse(e, 'dirigent_test-gibt-es-nicht-1.scope'), []);
});

const bwrapDa = (() => { try { execFileSync('bwrap', ['--version'], { stdio: 'ignore' }); return true; } catch { return false; } })();
test('Isolation in bwrap: dirigent schreibgeschützt, fremde Worktrees/Ablagen per tmpfs verdeckt, eigene frei', () => {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-d-'));
  const wt = mkdtempSync(join(tmpdir(), 'dirigent-wt-'));
  mkdirSync(join(wt, '.dirigent'));
  mkdirSync(join(wt, 'PROJ-1'));
  mkdirSync(join(wt, 'PROJ-1.ablage'));
  mkdirSync(join(wt, 'PROJ-2'));
  mkdirSync(join(wt, 'PROJ-2.ablage'));
  writeFileSync(join(wt, 'verbrauch.jsonl'), '{}');
  writeFileSync(join(wt, 'steuerung.json'), '{}');

  const [b, a] = mitDockerSperre('claude', ['-p'], false, false, { dirigentDir: d, worktrees: wt, ticket: 'PROJ-1' });
  assert.equal(b, 'bwrap');
  assert.ok(a.includes('--ro-bind'));
  assert.ok(a.includes(d));
  assert.ok(a.includes(join(wt, 'verbrauch.jsonl')));
  assert.ok(a.includes(join(wt, '.dirigent')));
  assert.ok(a.includes(join(wt, 'PROJ-2')));
  assert.ok(a.includes(join(wt, 'PROJ-2.ablage')));
  
  const bArgs = a.join(' ');
  assert.equal(bArgs.includes(`--tmpfs ${join(wt, 'PROJ-1')}`), false);
  assert.equal(bArgs.includes(`--tmpfs ${join(wt, 'PROJ-1.ablage')}`), false);
  assert.equal(bArgs.includes('steuerung.json'), false);

  rmSync(d, { recursive: true });
  rmSync(wt, { recursive: true });
});

test('Docker-Sperre: Argumente mit und ohne Socket', () => {
  assert.deepEqual(mitDockerSperre('claude', ['-p', 'x'], true, false), ['bwrap', ['--dev-bind', '/', '/', '--bind', '/dev/null', '/run/docker.sock', '--', 'claude', '-p', 'x']]);
  assert.deepEqual(mitDockerSperre('claude', ['-p'], false, false), ['bwrap', ['--dev-bind', '/', '/', '--', 'claude', '-p']]);
  assert.deepEqual(mitDockerSperre('claude', ['-p'], false, true), ['bwrap', ['--dev-bind', '/', '/', '--tmpfs', '/etc/ssh/ssh_config.d', '--', 'claude', '-p']]);
});

test('ssh in der Hülle: ssh liest seine Konfiguration ohne „Bad owner“', { skip: brauche('bwrap fehlt', bwrapDa) }, () => {
  const [b, a] = mitDockerSperre('ssh', ['-G', 'github.com']);
  execFileSync(b, a, { stdio: 'ignore' });
});

test('Docker-Sperre: Session startet in bwrap, innerhalb des Scopes oder direkt', async () => {
  writeFileSync(steuerung, JSON.stringify({ 'PROJ-1': { schlaf: 1_000 } }));
  for (const systemdRun of ['/gibt/es/nicht/systemd-run', undefined]) {
    const l = starteLauf({ e, ticket: 'PROJ-1', modell: 'haiku', prompt: 'Hallo', fortsetzen: false, freigaben: [], claude, systemdRun });
    // Solange claude läuft, ist kind.pid der bwrap-Prozess (mit Scope erst nach dem exec von systemd-run, dann als /usr/bin/bwrap).
    let kopf: string[] = [];
    const istBwrap = () => /(^|\/)bwrap$/.test(kopf[0] ?? '');
    for (let i = 0; i < 40 && !istBwrap(); i++) {
      try {
        kopf = readFileSync(`/proc/${l.pid}/cmdline`, 'utf8').split('\0');
      } catch {}
      if (!istBwrap()) await warte(20);
    }
    assert.ok(istBwrap(), kopf[0]);
    assert.equal(await l.ende, 0);
  }
});

test('Docker-Sperre: in der Hülle ist der Docker-Socket kein Socket', { skip: brauche('bwrap fehlt', bwrapDa) || (!existsSync(DOCKER_SOCK) && `${DOCKER_SOCK} fehlt`) }, () => {
  const [b, a] = mitDockerSperre('sh', ['-c', `test ! -S ${DOCKER_SOCK}`]);
  execFileSync(b, a, { stdio: 'ignore' });
  assert.equal(pruefeDockerSperre(), null);
});

test('Docker-Sperre: Selbsttest meldet scheiternden Befehl mit Grund', () => {
  let aufruf: string[] = [];
  const grund = pruefeDockerSperre((b, a) => { aufruf = [b, ...a]; throw new Error('spawnSync bwrap ENOENT'); });
  assert.match(grund ?? '', /Docker-Sperre wirkt nicht.*ENOENT/);
  assert.equal(aufruf[0], 'bwrap');
  assert.deepEqual(aufruf.slice(-3), ['sh', '-c', `test ! -S ${DOCKER_SOCK}`]);
  assert.equal(pruefeDockerSperre(() => {}), null);
});

test('isolation: docker-sperre = bisherige Hülle (+ eigener Zustand nur lesbar), streng ohne --dev-bind', () => {
  const x = { ...e, repo: w, zweitmeinung: { pruefer: [{ name: 'codex' }] } } as Einstellungen;
  const z = pfade(x, 'PROJ-1').zustand;
  mkdirSync(z, { recursive: true });
  const [b1, a1] = huelle({ ...x, isolation: 'docker-sperre' }, 'PROJ-1', 'claude', ['-p']);
  assert.equal(b1, 'bwrap');
  assert.deepEqual(a1.slice(0, 3), ['--dev-bind', '/', '/']);
  assert.ok(a1.join(' ').includes(`--ro-bind ${z} ${z}`));
  assert.deepEqual(huelle({ ...x, isolation: 'docker-sperre' }, undefined, 'sh', ['-c', 'x']), mitDockerSperre('sh', ['-c', 'x']));
  const [, a2] = huelle({ ...x, isolation: 'streng' }, 'PROJ-1', 'claude', ['-p']);
  const s = a2.join(' ');
  assert.ok(!a2.includes('--dev-bind'));
  assert.ok(s.startsWith('--ro-bind / / --dev /dev --proc /proc --tmpfs /tmp'));
  assert.ok(s.includes(`--tmpfs ${w}`) && s.includes(`--bind ${pfade(x, 'PROJ-1').ablage} `) && s.includes(`--ro-bind ${z} ${z} --`));
});

test('isolation streng in echtem bwrap: außerhalb nur lesend, Worktree/Ablage schreibbar, ~/.ssh und fremde Tickets unsichtbar, kein Docker', { skip: brauche('bwrap fehlt', bwrapDa) }, () => {
  const r = mkdtempSync(join(tmpdir(), 'streng-'));
  // /tmp ist in der Hülle ein leeres tmpfs; „außerhalb“ prüft ein beschreibbarer Host-Ordner unter /var/tmp.
  const draussen = mkdtempSync('/var/tmp/streng-');
  const home = join(r, 'home');
  const wts = join(r, 'wt');
  for (const d of ['.ssh', '.claude', '.config/dirigent', 'projekt']) mkdirSync(join(home, d), { recursive: true });
  writeFileSync(join(home, '.ssh/id_test'), 'geheim');
  for (const d of ['T-1', 'T-1.ablage', 'T-2', '.dirigent/T-1']) mkdirSync(join(wts, d), { recursive: true });
  mkdirSync(join(r, 'repo/.git/hooks'), { recursive: true });
  const skript = [
    `touch ${home}/projekt/x 2>/dev/null && echo FEHLER-home`, `touch ${draussen}/x 2>/dev/null && echo FEHLER-system`,
    `touch ${join(wts, '.dirigent/T-1/x')} 2>/dev/null && echo FEHLER-zustand`, `touch ${join(r, 'repo/.git/hooks/x')} 2>/dev/null && echo FEHLER-hooks`,
    `touch ${join(wts, 'T-1/ok')} ${join(wts, 'T-1.ablage/ok')} ${join(r, 'repo/.git/ok')} ${home}/.claude/ok && echo SCHREIBEN-OK`,
    `ls ${home}/.ssh 2>/dev/null && echo FEHLER-ssh`, `ls ${home}/.config/dirigent 2>/dev/null && echo FEHLER-config`, `ls ${join(wts, 'T-2')} 2>/dev/null && echo FEHLER-fremd`,
    `test ! -S ${DOCKER_SOCK} && echo DOCKER-GESPERRT`, 'true',
  ].join('; ');
  const [b, a] = mitStrengerHuelle('sh', ['-c', skript], {
    home, worktrees: wts, dirigentDir: join(r, 'repo'), gitDir: join(r, 'repo/.git'), frei: [],
    worktree: join(wts, 'T-1'), ablage: join(wts, 'T-1.ablage'), zustand: join(wts, '.dirigent/T-1'),
  });
  const aus = execFileSync(b, a, { encoding: 'utf8' });
  console.log(`# Probe streng: ${aus.trim().replace(/\n/g, ' | ')}`);
  assert.equal(aus, 'SCHREIBEN-OK\nDOCKER-GESPERRT\n');
  assert.ok(existsSync(join(wts, 'T-1/ok')) && existsSync(join(home, '.claude/ok')) && !existsSync(join(home, 'projekt/x')) && !existsSync(join(draussen, 'x')));
  rmSync(r, { recursive: true });
  rmSync(draussen, { recursive: true });
});

// worktrees unter ~/.local (Demo-Vorgabe), Repo und ein frei-Pfad unter worktrees: Schlüssel und fremde Tickets bleiben verdeckt,
// das gemeinsame .git und der frei-Pfad bleiben erreichbar.
function verschachtelt() {
  const r = mkdtempSync(join(tmpdir(), 'huelle-local-'));
  const home = join(r, 'home');
  const wts = join(home, '.local/state/demo/wt');
  const repo = join(wts, 'repo');
  for (const d of ['T-1.ablage', 'T-2', '.dirigent/T-1', 'frei', 'repo']) mkdirSync(join(wts, d), { recursive: true });
  writeFileSync(join(wts, '.dirigent/schluessel'), 'geheim');
  writeFileSync(join(wts, 'frei/datei'), 'x');
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...a], { stdio: 'ignore' });
  git('init', '-q');
  git('commit', '-q', '--allow-empty', '-m', 'x');
  git('worktree', 'add', '-q', join(wts, 'T-1'));
  const pruefe = [
    `cat ${join(wts, '.dirigent/schluessel')} 2>/dev/null && echo FEHLER-schluessel`, `ls ${join(wts, 'T-2')} 2>/dev/null && echo FEHLER-fremd`,
    `git -C ${join(wts, 'T-1')} log -1 >/dev/null && echo GIT-OK`, `cat ${join(wts, 'frei/datei')} >/dev/null && echo FREI-OK`,
  ];
  return { r, home, wts, repo, pruefe };
}

test('isolation streng in echtem bwrap: worktrees unter ~/.local bleibt verdeckt, .git und frei darunter erreichbar', { skip: brauche('bwrap fehlt', bwrapDa) }, () => {
  const { r, home, wts, repo, pruefe } = verschachtelt();
  const skript = [...pruefe, `git -C ${join(wts, 'T-1')} status >/dev/null && echo STATUS-OK`, `touch ${join(wts, 'T-1/ok')} && echo SCHREIBEN-OK`, 'true'].join('; ');
  const [b, a] = mitStrengerHuelle('sh', ['-c', skript], {
    home, worktrees: wts, dirigentDir: join(r, 'dirigent'), gitDir: join(repo, '.git'), frei: [join(wts, 'frei')],
    worktree: join(wts, 'T-1'), ablage: join(wts, 'T-1.ablage'), zustand: join(wts, '.dirigent/T-1'),
  });
  assert.equal(execFileSync(b, a, { encoding: 'utf8' }), 'GIT-OK\nFREI-OK\nSTATUS-OK\nSCHREIBEN-OK\n');
  rmSync(r, { recursive: true });
});

test('Prüfer-Hülle in echtem bwrap: worktrees unter ~/.local verdeckt, eigener Worktree und Git-Metadaten lesbar', { skip: brauche('bwrap fehlt', bwrapDa) }, () => {
  const { r, home, wts, pruefe } = verschachtelt();
  const args = prueferBwrapArgs({ home, uid: undefined, cwd: join(wts, 'T-1'), anbieter: 'codex', extraBind: [join(wts, 'frei')], worktrees: wts });
  assert.equal(execFileSync('bwrap', [...args, '--', 'sh', '-c', [...pruefe, 'true'].join('; ')], { encoding: 'utf8' }), 'GIT-OK\nFREI-OK\n');
  rmSync(r, { recursive: true });
});

test('Hüllen: worktrees über einen Symlink wird abgewiesen (sonst bliebe der echte Ordner lesbar)', () => {
  const { r, home, wts, repo } = verschachtelt();
  const link = join(r, 'wt-link');
  symlinkSync(wts, link);
  const s = {
    home, worktrees: link, dirigentDir: join(r, 'dirigent'), gitDir: join(repo, '.git'), frei: [],
    worktree: join(link, 'T-1'), ablage: join(link, 'T-1.ablage'), zustand: join(link, '.dirigent/T-1'),
  };
  assert.throws(() => mitStrengerHuelle('true', [], s), /über einen Symlink/);
  assert.throws(() => prueferBwrapArgs({ home, uid: undefined, cwd: join(wts, 'T-1'), anbieter: 'codex', worktrees: link }), /über einen Symlink/);
  rmSync(r, { recursive: true });
});

test('Stufe 6: huelle bindet .codex/.gemini auch aus rollen.planer und rollen.pruefer', () => {
  const x = {
    ...e,
    repo: w,
    isolation: 'streng',
    zweitmeinung: { pruefer: [{ name: 'claude', modell: 'opus' }] },
    rollen: {
      planer: { anbieter: 'codex', modell: 'gpt-5' },
      pruefer: { anbieter: 'agy', modell: 'gemini-4' },
    },
  } as Einstellungen;
  const [, a] = huelle(x, 'PROJ-1', 'claude', ['-p']);
  const joined = a.join(' ');
  const codexDir = join(homedir(), '.codex');
  const geminiDir = join(homedir(), '.gemini');
  if (existsSync(codexDir)) assert.ok(joined.includes(codexDir));
  if (existsSync(geminiDir)) assert.ok(joined.includes(geminiDir));
});

test('Stufe 6: starteLauf mit anbieter=lokal (HTTP Mock, Usage vs. null) und sperreEnv', async () => {
  const t = 'PROJ-6001';
  const wt = join(w, t);
  const ab = join(w, `${t}.ablage`);
  const zp = pfade(e, t).zustand;
  mkdirSync(wt, { recursive: true });
  mkdirSync(ab, { recursive: true });
  mkdirSync(zp, { recursive: true });
  writeFileSync(join(wt, 'README.md'), '# Test\n');
  const prueferFile = join(zp, 'pruefer.json');
  writeFileSync(prueferFile, JSON.stringify([{ name: 'codex' }]));

  let mode: 'withUsage' | 'noUsage' = 'withUsage';
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      assert.equal(req.headers.authorization, 'Bearer plan-geheim');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            content: JSON.stringify({
              ergebnis: 'plan',
              text: 'Plan fertig',
              dateien: ['README.md'],
              plan_markdown: '# Plan\n\n- `README.md` anpassen\n',
            }),
          },
        }],
        ...(mode === 'withUsage' ? { usage: { prompt_tokens: 120, completion_tokens: 30 } } : {}),
      }));
    });
  });
  await new Promise<void>((r) => srv.listen(0, '127.0.0.1', r));
  const port = (srv.address() as { port: number }).port;
  const fakeCodex = fileURLToPath(new URL('../test/fake-codex.mjs', import.meta.url));
  const fakeZmAntwort = JSON.stringify({ urteil: 'tragfähig', pflicht_aenderungen: [], findings: [], nicht_geprueft: [] });

  // Die Session legt nur eine Anfrage ab; den Prüfer startet der echte Dienst-Wächter (wie dirigent.ts), hier mit dem nachgebauten Codex.
  const lokalEnv = {
    DIRIGENT_OHNE_SYSTEMD: '1',
    DIRIGENT_SPUREN: zp,
    DIRIGENT_PRUEFER_DATEI: prueferFile,
    DIRIGENT_PLAN_ANBIETER: 'lokal',
    DIRIGENT_PLAN_MODELL: 'qwen-test',
    DIRIGENT_PLAN_URL: `http://127.0.0.1:${port}/v1`,
  };
  const wache = (env: Record<string, string>) => zweitmeinungFuerSession({ e, ticket: t, env, sperreEnv: [], sitzung: `${t}-${Date.now()}` });
  process.env.DIRIGENT_CODEX = `${process.execPath} ${fakeCodex}`;
  process.env.FAKE_ANTWORT = fakeZmAntwort;

  try {
    process.env.ST6_LOKAL_KEY = 'plan-geheim';
    const l1 = starteLauf({
      e,
      ticket: t,
      modell: 'qwen-test',
      rolleModell: 'qwen-test',
      anbieter: 'lokal',
      effort: 'medium',
      rolleUrl: `http://127.0.0.1:${port}/v1`,
      apiKeyEnv: 'ST6_LOKAL_KEY',
      prompt: 'Bitte planen',
      fortsetzen: false,
      freigaben: [],
      systemdRun: '/gibt/es/nicht/systemd-run',
      env: lokalEnv,
      zweitmeinung: wache(lokalEnv),
    });
    assert.equal(await l1.ende, 0);
    assert.equal(l1.anbieter, 'lokal');
    assert.equal(l1.modell, 'qwen-test');
    assert.equal(l1.effort, 'medium');
    assert.equal(l1.hatNutzung, true);
    assert.equal(l1.hatCache, false);
    assert.equal(l1.tokens, 150);
    assert.ok(existsSync(join(ab, '1-plan.md')));
    assert.ok(existsSync(join(ab, '2-zweitmeinung.md')));
    const erg = JSON.parse(readFileSync(join(ab, 'ergebnis.json'), 'utf8'));
    assert.equal(erg.ergebnis, 'plan');
    assert.deepEqual(erg.dateien, ['README.md']);

    // Ohne usage vom lokalen Endpoint bleibt hatNutzung = false (nie 0 vortäuschen)
    mode = 'noUsage';
    rmSync(join(ab, '1-plan.md'), { force: true });
    rmSync(join(ab, '2-zweitmeinung.md'), { force: true });
    rmSync(join(ab, 'ergebnis.json'), { force: true });
    const l2 = starteLauf({
      e,
      ticket: t,
      modell: 'qwen-test',
      rolleModell: 'qwen-test',
      anbieter: 'lokal',
      rolleUrl: `http://127.0.0.1:${port}/v1`,
      apiKeyEnv: 'ST6_LOKAL_KEY',
      prompt: 'Bitte planen',
      fortsetzen: false,
      freigaben: [],
      systemdRun: '/gibt/es/nicht/systemd-run',
      env: lokalEnv,
      zweitmeinung: wache(lokalEnv),
    });
    assert.equal(await l2.ende, 0);
    assert.equal(l2.hatNutzung, false);
    assert.equal(l2.tokens, 0);

    // sperreEnv entfernt API-Keys vor Claude-Subprozessen
    const envProbe = join(w, 'env-probe.mjs');
    const probeOut = join(w, 'env-probe.txt');
    // gh-Tokens und YouTrack-Token des Dienstes erreichen die Session auch ohne Eval-Modus und ohne sperreEnv-Angabe nie.
    const GESPERRT = ['ST6_LOKAL_KEY', 'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'YOUTRACK_TOKEN'];
    for (const k of GESPERRT.slice(1)) process.env[k] = 'dienst-wert';
    writeFileSync(envProbe, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(probeOut)}, ${JSON.stringify(GESPERRT)}.map((k) => process.env[k] ?? 'NONE').join(','));`);
    const l3 = starteLauf({
      e,
      ticket: t,
      modell: 'sonnet',
      prompt: 'Probe',
      fortsetzen: false,
      freigaben: [],
      sperreEnv: ['ST6_LOKAL_KEY'],
      claude: [process.execPath, envProbe],
      systemdRun: '/gibt/es/nicht/systemd-run',
    });
    await l3.ende;
    for (const k of GESPERRT.slice(1)) delete process.env[k];
    assert.equal(readFileSync(probeOut, 'utf8'), GESPERRT.map(() => 'NONE').join(','));

    // webhook_token_env bleibt auch bei lokal/codex-Rollen vor dem Kindprozess gesperrt
    process.env.WEBHOOK_SPERRE_ENV = 'testwert-webhook-secret';
    const whProbe = join(w, 'wh-probe.mjs');
    const whOut = join(w, 'wh-probe.txt');
    writeFileSync(whProbe, `import { writeFileSync } from 'node:fs'; writeFileSync(${JSON.stringify(whOut)}, String(process.env.WEBHOOK_SPERRE_ENV ?? 'NONE'));`);
    const l4 = starteLauf({
      e: { ...e, benachrichtigung: { webhook_token_env: 'WEBHOOK_SPERRE_ENV' } } as Einstellungen,
      ticket: t,
      modell: 'sonnet',
      prompt: 'Probe',
      fortsetzen: false,
      freigaben: [],
      claude: [process.execPath, whProbe],
      systemdRun: '/gibt/es/nicht/systemd-run',
    });
    await l4.ende;
    assert.equal(readFileSync(whOut, 'utf8'), 'NONE');
  } finally {
    delete process.env.DIRIGENT_CODEX;
    delete process.env.FAKE_ANTWORT;
    delete process.env.WEBHOOK_SPERRE_ENV;
    delete process.env.ST6_LOKAL_KEY;
    for (const k of ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'YOUTRACK_TOKEN']) delete process.env[k];
    await new Promise<void>((r) => srv.close(() => r()));
  }
});

test('Stufe 10: limitFenster erfasst Multi-Window-Bursts in derselben Millisekunde', async () => {
  const l = lauf({
    zeilen: [
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'five_hour', utilization: 0.83, resetsAt: 1900000100 } },
      { type: 'rate_limit_event', rate_limit_info: { status: 'allowed', rateLimitType: 'seven_day', utilization: 0.41, resetsAt: 1900090000 } },
    ],
  });
  assert.equal(await l.ende, 0);
  assert.equal(l.limitFenster.size, 2);
  assert.equal(l.limitFenster.get('five_hour')?.auslastung, 0.83);
  assert.equal(l.limitFenster.get('seven_day')?.auslastung, 0.41);
  assert.ok(l.limitFenster.get('seven_day')!.beobachtetAm > l.limitFenster.get('five_hour')!.beobachtetAm);
});
