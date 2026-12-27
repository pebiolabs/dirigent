import assert from 'node:assert/strict';
import { brauche } from '../test/brauche.ts';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  aggregiereKandidaten,
  evalCli,
  formatiereEvalTabelle,
  formatiereEvalVergleich,
  fuehreEvalSuiteAus,
  ladeEvalSuite,
  liesEvalIndex,
  pruefeEvalSuiteText,
  speichereEvalBericht,
  speichereZielDatei,
  vergleicheEvalBerichte,
  type EvalBericht,
} from './eval.ts';
import {
  diffStat,
  materialisiereEvalArbeitsplatz,
  pruefePatchPfade,
  pruefeUnveraendert,
  sammleAenderungen,
  schreibeFixtureDatei,
  sichererRelPfad,
} from './eval-repo.ts';
import { pruefeWorkflowText } from './config.ts';
import { bereiteEvalHeim, pruefeEvalHuelle } from './lauf.ts';
import { bewerteCodeReview, bewerteZweitmeinung, prueferBwrapArgs } from './pruefer.ts';

const FAKE_CLAUDE = fileURLToPath(new URL('../test/fake-claude.mjs', import.meta.url));
const FAKE_CODEX = fileURLToPath(new URL('../test/fake-codex.mjs', import.meta.url));
const FAKE_AGY = fileURLToPath(new URL('../test/fake-agy.mjs', import.meta.url));
const BEISPIEL_SUITE = fileURLToPath(new URL('../evals/beispiel.toml', import.meta.url));
const BEISPIEL_WORKFLOW = fileURLToPath(new URL('../WORKFLOW.example.de.md', import.meta.url));
const BWRAP_DA = pruefeEvalHuelle() === null;

function gitIn(cwd: string, ...args: string[]) {
  return execFileSync('git', ['-C', cwd, '-c', 'user.name=t', '-c', 'user.email=t@t', '-c', 'commit.gpgsign=false', ...args], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

test('Suite-Validierung: gültige Suite, Fehler bei Rollenkonflikt, gesperrtem Env, Traversal, Regex und Duplikaten', () => {
  const s = ladeEvalSuite(BEISPIEL_SUITE);
  assert.equal(s.name, 'beispiel-basis');
  assert.equal(s.faelle.length, 6);
  assert.ok(s.suite_hash.length === 64);

  assert.throws(() => pruefeEvalSuiteText(`
name = "kaputt"
[[kandidaten]]
name = "c1"
anbieter = "codex"
rollen = ["bau"]
[[faelle]]
id = "f1"
rolle = "bau"
titel = "t"
ticket_titel = "t"
plan = "p"
[faelle.dateien]
"a.js" = "x"
`), /unterstützt Rolle "bau".*nicht/);

  assert.throws(() => pruefeEvalSuiteText(`
name = "secret"
[[kandidaten]]
name = "l1"
anbieter = "lokal"
url = "http://127.0.0.1:11434/v1"
modell = "qwen"
api_key_env = "GH_TOKEN"
[[faelle]]
id = "f1"
rolle = "zweitmeinung"
titel = "t"
plan = "p"
erwartete_urteile = ["tragfähig"]
[faelle.dateien]
"a.js" = "x"
`), /geschützten System-Schlüssel/);

  assert.throws(() => pruefeEvalSuiteText(`
name = "trav"
[[faelle]]
id = "f1"
rolle = "plan"
titel = "t"
ticket_titel = "t"
[faelle.dateien]
"../ausbruch.txt" = "x"
`), /Unsicherer relativer Pfad/);

  assert.throws(() => pruefeEvalSuiteText(`
name = "gitpfad"
[[faelle]]
id = "f1"
rolle = "plan"
titel = "t"
ticket_titel = "t"
[faelle.dateien]
".git/hooks/pre-commit" = "evil"
`), /Unsicherer relativer Pfad/);

  assert.throws(() => pruefeEvalSuiteText(`
name = "badregex"
[[faelle]]
id = "f1"
rolle = "zweitmeinung"
titel = "t"
plan = "p"
erwartete_urteile = ["tragfähig"]
muss_enthalten = ["[kaputt"]
[faelle.dateien]
"a.js" = "x"
`), /ungültigen Regex/);

  assert.throws(() => pruefeEvalSuiteText(`
name = "dup"
[[faelle]]
id = "f1"
rolle = "plan"
titel = "a"
ticket_titel = "t"
[faelle.dateien]
"a.js" = "x"
[[faelle]]
id = "f1"
rolle = "plan"
titel = "b"
ticket_titel = "t"
[faelle.dateien]
"b.js" = "x"
`), /doppelte Fall-ID/);

  assert.throws(() => pruefePatchPfade('--- a/../etc/passwd\n+++ b/../etc/passwd\n'), /Unsicherer relativer Pfad/);
  assert.throws(() => sichererRelPfad('sub/.git/config'), /Unsicherer relativer Pfad/);
});

test('Symlink-Abwehr beim Einspielen von pruef_dateien schlägt fehl und schreibt nicht nach außen', () => {
  const r = mkdtempSync(join(tmpdir(), 'dirigent-symlink-'));
  const wt = join(r, 'wt');
  const aussen = join(r, 'aussen');
  mkdirSync(wt, { recursive: true });
  mkdirSync(aussen, { recursive: true });
  symlinkSync(aussen, join(wt, 'sub'));
  try {
    assert.throws(() => schreibeFixtureDatei(wt, 'sub/test.mjs', 'evil', true), /Symlink im Zielpfad abgewiesen/);
    assert.equal(existsSync(join(aussen, 'test.mjs')), false);
  } finally {
    rmSync(r, { recursive: true, force: true });
  }
});

test('zweitmeinung-Eval: Fake-Codex, Fake-Agy, Blind-Erkennung, lokal-HTTP-Mock, Secret-Entfernung & kein Fallback', async () => {
  const r = mkdtempSync(join(tmpdir(), 'dirigent-eval-zm-'));
  const envLog = join(r, 'env.json');
  const codexWrap = join(r, 'codex-wrap.mjs');
  writeFileSync(codexWrap, `import { writeFileSync } from 'node:fs';
writeFileSync(${JSON.stringify(envLog)}, JSON.stringify({
  gh: process.env.GH_TOKEN ?? null,
  yt: process.env.YOUTRACK_TOKEN ?? null,
  fremd: process.env.EVAL_FREMD_KEY ?? null,
  lokal: process.env.EVAL_LOKAL_KEY ?? null,
}));
await import(${JSON.stringify(FAKE_CODEX)});
`);
  const dump = join(r, 'stdin.txt');
  const prevCodex = process.env.DIRIGENT_CODEX;
  const prevAgy = process.env.DIRIGENT_AGY;
  const prevAntwort = process.env.FAKE_ANTWORT;
  const prevBlind = process.env.FAKE_BLIND;
  const prevDump = process.env.FAKE_STDIN_DUMP;
  const prevGh = process.env.GH_TOKEN;
  const prevYt = process.env.YOUTRACK_TOKEN;
  const prevFremd = process.env.EVAL_FREMD_KEY;

  // Lokaler OpenAI-kompatibler HTTP-Mock (liest erst per read_file Tool, antwortet dann mit JSON)
  let gesehenAuth = '';
  const srv = createServer((req, res) => {
    gesehenAuth = String(req.headers.authorization ?? '');
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as { messages?: { role?: string }[] };
      const hatToolAntwort = (body.messages ?? []).some((m) => m.role === 'tool');
      res.writeHead(200, { 'Content-Type': 'application/json' });
      if (!hatToolAntwort) {
        res.end(JSON.stringify({
          choices: [{
            message: {
              role: 'assistant',
              content: null,
              tool_calls: [{ id: 'tc1', type: 'function', function: { name: 'read_file', arguments: JSON.stringify({ path: 'src/app.js' }) } }],
            },
          }],
          usage: { prompt_tokens: 60, completion_tokens: 15 },
        }));
        return;
      }
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: JSON.stringify({
              urteil: 'tragfähig mit Änderungen',
              pflicht_aenderungen: ['Validierung ergänzen'],
              findings: ['Edgecase fehlt'],
              nicht_geprueft: [],
            }),
          },
        }],
        usage: { prompt_tokens: 120, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 20 } },
      }));
    });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const port = (srv.address() as { port: number }).port;

  try {
    process.env.DIRIGENT_CODEX = `${process.execPath} ${codexWrap}`;
    process.env.DIRIGENT_AGY = `${process.execPath} ${FAKE_AGY}`;
    process.env.FAKE_STDIN_DUMP = dump;
    process.env.GH_TOKEN = 'ghp_verboten';
    process.env.YOUTRACK_TOKEN = 'yt_verboten';
    process.env.EVAL_FREMD_KEY = 'fremd_geheim';
    process.env.EVAL_LOKAL_KEY = 'lokal_geheim';
    process.env.FAKE_ANTWORT = JSON.stringify({
      urteil: 'nicht tragfähig',
      pflicht_aenderungen: ['Ursache im Parser beheben'],
      findings: ['Nur ein Pflaster'],
      nicht_geprueft: [],
    });
    delete process.env.FAKE_BLIND;

    const suite = pruefeEvalSuiteText(`
name = "zm-test"
[[kandidaten]]
name = "codex-ok"
anbieter = "codex"
[[kandidaten]]
name = "agy-blind"
anbieter = "agy"
modell = "gemini-test"
[[kandidaten]]
name = "lokal-mock"
anbieter = "lokal"
url = "http://127.0.0.1:${port}/v1"
modell = "qwen-test"
api_key_env = "EVAL_LOKAL_KEY"

[[faelle]]
id = "f1"
rolle = "zweitmeinung"
titel = "Pflaster erkennen"
ticket_titel = "Parser Bug"
plan = "Nur Symptom abfangen in src/app.js"
erwartete_urteile = ["nicht tragfähig", "tragfähig mit Änderungen"]
min_pflicht = 1
muss_enthalten = ["ursache|validierung"]

[faelle.dateien]
"src/app.js" = "export const x = 1;"
`);

    // Prüfe zusätzlich direkt bewerteZweitmeinung ohneSystemd
    const direkt = await bewerteZweitmeinung({
      pruefer: { name: 'codex' },
      planText: 'Plan',
      cwd: r,
      sperreEnv: ['GH_TOKEN', 'EVAL_FREMD_KEY'],
      ohneSystemd: true,
    });
    assert.equal(direkt.ok, true);

    const wfE = pruefeWorkflowText(readFileSync(BEISPIEL_WORKFLOW, 'utf8')).e;
    wfE.rollen = {
      ...wfE.rollen,
      pruefer: { anbieter: 'lokal', url: 'http://127.0.0.1:1/v1', modell: 'x', api_key_env: 'EVAL_FREMD_KEY' },
    };

    // Prüfe mit Fake-Skript für Env-Leak-Check (inkl. Workflow-Key EVAL_FREMD_KEY)
    const bericht = await fuehreEvalSuiteAus(suite, {
      workflowE: wfE,
      pruefeHuelle: () => null,
      jetzt: () => Date.parse('2026-12-18T08:00:00.000Z'),
    });
    assert.equal(bericht.ergebnisse.length, 3);
    assert.deepEqual(JSON.parse(readFileSync(envLog, 'utf8')), { gh: null, yt: null, fremd: null, lokal: null });
    const rCodex = bericht.ergebnisse.find((x) => x.kandidat === 'codex-ok')!;
    assert.equal(rCodex.bestanden, true);
    assert.equal(rCodex.tokens, 650);
    assert.equal(rCodex.cache, 400);
    assert.equal(rCodex.kosten_usd, null);

    const rLokal = bericht.ergebnisse.find((x) => x.kandidat === 'lokal-mock')!;
    assert.equal(rLokal.bestanden, true);
    assert.equal(rLokal.blind, false);
    assert.equal(gesehenAuth, 'Bearer lokal_geheim');

    // Blind-Fall: FAKE_BLIND=1 führt zum Fail
    process.env.FAKE_BLIND = '1';
    const blindBericht = await fuehreEvalSuiteAus(suite, {
      kandidat: 'agy-blind',
      pruefeHuelle: () => null,
    });
    assert.equal(blindBericht.ergebnisse[0].bestanden, false);
    assert.equal(blindBericht.ergebnisse[0].blind, true);
    assert.match(blindBericht.ergebnisse[0].abweichungen.join('; '), /blind/i);

    // Fehlerfall darf keinen Fallback auf einen zweiten Kandidaten auslösen
    process.env.FAKE_ANTWORT = '{kaputt';
    const failBericht = await fuehreEvalSuiteAus(suite, {
      kandidat: 'codex-ok',
      pruefeHuelle: () => null,
    });
    assert.equal(failBericht.ergebnisse.length, 1);
    assert.equal(failBericht.ergebnisse[0].bestanden, false);
    assert.ok(failBericht.ergebnisse[0].fehler);
  } finally {
    if (prevCodex === undefined) delete process.env.DIRIGENT_CODEX; else process.env.DIRIGENT_CODEX = prevCodex;
    if (prevAgy === undefined) delete process.env.DIRIGENT_AGY; else process.env.DIRIGENT_AGY = prevAgy;
    if (prevAntwort === undefined) delete process.env.FAKE_ANTWORT; else process.env.FAKE_ANTWORT = prevAntwort;
    if (prevBlind === undefined) delete process.env.FAKE_BLIND; else process.env.FAKE_BLIND = prevBlind;
    if (prevDump === undefined) delete process.env.FAKE_STDIN_DUMP; else process.env.FAKE_STDIN_DUMP = prevDump;
    if (prevGh === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = prevGh;
    if (prevYt === undefined) delete process.env.YOUTRACK_TOKEN; else process.env.YOUTRACK_TOKEN = prevYt;
    if (prevFremd === undefined) delete process.env.EVAL_FREMD_KEY; else process.env.EVAL_FREMD_KEY = prevFremd;
    delete process.env.EVAL_LOKAL_KEY;
    await new Promise<void>((ok) => srv.close(() => ok()));
    rmSync(r, { recursive: true, force: true });
  }
});

test('review-Eval: externes Repo über git archive (merge-base) tastet Quell-Repo nicht an + bewerteCodeReview', async () => {
  const r = mkdtempSync(join(tmpdir(), 'dirigent-eval-rev-'));
  const quell = join(r, 'quell');
  mkdirSync(quell, { recursive: true });
  const prevCodex = process.env.DIRIGENT_CODEX;
  const prevAntwort = process.env.FAKE_ANTWORT;
  const prevBlind = process.env.FAKE_BLIND;
  const prevDump = process.env.FAKE_STDIN_DUMP;

  try {
    gitIn(quell, 'init', '-q', '-b', 'main');
    writeFileSync(join(quell, 'a.js'), 'export const v = 1;\n');
    gitIn(quell, 'add', '.');
    gitIn(quell, 'commit', '-qm', 'basis');
    const baseSha = gitIn(quell, 'rev-parse', 'HEAD').trim();
    gitIn(quell, 'switch', '-q', '-c', 'feature');
    writeFileSync(join(quell, 'a.js'), 'export const v = 2;\n');
    gitIn(quell, 'commit', '-qam', 'feature');
    const featSha = gitIn(quell, 'rev-parse', 'HEAD').trim();
    gitIn(quell, 'switch', '-q', 'main');
    writeFileSync(join(quell, 'b.js'), 'export const mainOnly = true;\n');
    gitIn(quell, 'add', '.');
    gitIn(quell, 'commit', '-qm', 'main-weiter');
    const mainSha = gitIn(quell, 'rev-parse', 'HEAD').trim();

    // Materialisierung prüft merge-base (baseSha statt mainSha!) und lässt quell unberührt
    const platz = await materialisiereEvalArbeitsplatz({
      rolle: 'review',
      basis: 'main',
      repo: quell,
      basisRef: 'main',
      headRef: 'feature',
    });
    try {
      assert.equal(platz.quellShas.mergeBase, baseSha);
      assert.equal(platz.quellShas.head, featSha);
      assert.equal(gitIn(quell, 'rev-parse', 'HEAD').trim(), mainSha);
      assert.equal(gitIn(platz.worktree, 'remote'), '');
      const diffFiles = gitIn(platz.worktree, 'diff', '--name-only', 'origin/main...HEAD').trim().split('\n');
      assert.deepEqual(diffFiles, ['a.js']);

      process.env.DIRIGENT_CODEX = `${process.execPath} ${FAKE_CODEX}`;
      delete process.env.FAKE_BLIND;
      process.env.FAKE_ANTWORT = JSON.stringify({
        urteil: 'freigabe',
        pflicht_aenderungen: [],
        findings: [],
        nicht_geprueft: [],
      });
      // git diff des Prüfers führt Textconv-Helfer des Worktrees aus: die bekommen keine Dienst-Tokens.
      const probe = join(r, 'textconv.sh');
      const probeAus = join(r, 'textconv.txt');
      writeFileSync(probe, `#!/bin/sh\nprintf '%s' "\${GH_TOKEN:-}\${GITHUB_TOKEN:-}\${GH_ENTERPRISE_TOKEN:-}\${GITHUB_ENTERPRISE_TOKEN:-}\${YOUTRACK_TOKEN:-}" > ${JSON.stringify(probeAus)}\ncat "$1"\n`, { mode: 0o755 });
      gitIn(platz.worktree, 'config', 'diff.probe.textconv', probe);
      const attr = gitIn(platz.worktree, 'rev-parse', '--git-path', 'info/attributes').trim();
      mkdirSync(dirname(resolve(platz.worktree, attr)), { recursive: true });
      writeFileSync(resolve(platz.worktree, attr), '*.js diff=probe\n');
      const tokenAlt = Object.fromEntries(['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN', 'YOUTRACK_TOKEN'].map((k) => [k, process.env[k]]));
      for (const k of Object.keys(tokenAlt)) process.env[k] = 'dienst-wert';
      let bew;
      try {
        bew = await bewerteCodeReview({ pruefer: { anbieter: 'codex' }, cwd: platz.worktree, basis: 'main', ohneSystemd: true });
      } finally {
        for (const [k, v] of Object.entries(tokenAlt)) if (v === undefined) delete process.env[k]; else process.env[k] = v;
      }
      assert.equal(readFileSync(probeAus, 'utf8'), '');
      assert.equal(bew.ok, true);
      if (bew.ok) assert.equal(bew.urteil, 'freigabe');
    } finally {
      rmSync(platz.tmpRoot, { recursive: true, force: true });
    }
  } finally {
    if (prevCodex === undefined) delete process.env.DIRIGENT_CODEX; else process.env.DIRIGENT_CODEX = prevCodex;
    if (prevAntwort === undefined) delete process.env.FAKE_ANTWORT; else process.env.FAKE_ANTWORT = prevAntwort;
    if (prevBlind === undefined) delete process.env.FAKE_BLIND; else process.env.FAKE_BLIND = prevBlind;
    if (prevDump === undefined) delete process.env.FAKE_STDIN_DUMP; else process.env.FAKE_STDIN_DUMP = prevDump;
    rmSync(r, { recursive: true, force: true });
  }
});

test('plan-Eval in echter Eval-Hülle: Worktree ist technisch read-only, Ablage beschreibbar, GH_TOKEN entfernt, HEAD-Manipulation erkannt', { skip: brauche('bwrap fehlt', BWRAP_DA) }, async () => {
  const varDir = mkdtempSync('/var/tmp/dirigent-eval-plan-');
  const steuerung = join(varDir, 'steuerung.json');
  const prevSteuerung = process.env.FAKE_STEUERUNG;
  const prevGh = process.env.GH_TOKEN;
  const prevYt = process.env.YOUTRACK_TOKEN;

  try {
    process.env.FAKE_STEUERUNG = steuerung;
    process.env.GH_TOKEN = 'gh_geheim';
    process.env.YOUTRACK_TOKEN = 'yt_geheim';

    writeFileSync(steuerung, JSON.stringify({
      'EVAL-1': {
        zeilen: [
          { type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.0123, model_usage_since_last_result: { sonnet: { inputTokens: 100, outputTokens: 50, cacheReadInputTokens: 20, costUSD: 0.0123 } } },
        ],
        dateien: {
          '1-plan.md': '# Plan\nWir rufen trim() in src/filter.js auf.',
          'ergebnis.json': JSON.stringify({ ergebnis: 'plan', text: 'Trim in filter.js', dateien: ['src/filter.js'] }),
        },
      },
    }));

    const suite = pruefeEvalSuiteText(`
name = "plan-huelle"
[[kandidaten]]
name = "claude-p"
anbieter = "claude"
modell = "sonnet"
rollen = ["plan"]
[[faelle]]
id = "p1"
rolle = "plan"
titel = "Trim planen"
ticket_titel = "Trim"
erwartetes_ergebnis = "plan"
erwartete_dateien = ["src/filter.js"]
muss_enthalten = ["trim"]
[faelle.dateien]
"src/filter.js" = "export const f = (x) => x;"
`);

    const okBericht = await fuehreEvalSuiteAus(suite, {
      fakeClaude: [process.execPath, FAKE_CLAUDE],
      ohneSystemd: true,
    });
    assert.equal(okBericht.ergebnisse[0].bestanden, true);
    assert.equal(okBericht.ergebnisse[0].kosten_usd, 0.0123);
    assert.equal(okBericht.ergebnisse[0].tokens, 150);

    // Versuch, im Plan-Worktree zu schreiben: schlägt in echter bwrap-Hülle fehl (EROFS -> Exit != 0)
    writeFileSync(steuerung, JSON.stringify({
      'EVAL-1': {
        dateien: {
          'wt:src/filter.js': 'mutiert!',
          '1-plan.md': 'Plan',
          'ergebnis.json': JSON.stringify({ ergebnis: 'plan', text: 'ok', dateien: ['src/filter.js'] }),
        },
      },
    }));
    const roBericht = await fuehreEvalSuiteAus(suite, {
      fakeClaude: [process.execPath, FAKE_CLAUDE],
      ohneSystemd: true,
    });
    assert.equal(roBericht.ergebnisse[0].bestanden, false);
  } finally {
    if (prevSteuerung === undefined) delete process.env.FAKE_STEUERUNG; else process.env.FAKE_STEUERUNG = prevSteuerung;
    if (prevGh === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = prevGh;
    if (prevYt === undefined) delete process.env.YOUTRACK_TOKEN; else process.env.YOUTRACK_TOKEN = prevYt;
    rmSync(varDir, { recursive: true, force: true });
  }
});

test('bau-Eval in echter Eval-Hülle: pruef_dateien nach Diff-Check eingespielt, pruef_befehl in Hülle, Stoppzone erkannt', { skip: brauche('bwrap fehlt', BWRAP_DA) }, async () => {
  const varDir = mkdtempSync('/var/tmp/dirigent-eval-bau-');
  const steuerung = join(varDir, 'steuerung.json');
  const prevSteuerung = process.env.FAKE_STEUERUNG;

  try {
    process.env.FAKE_STEUERUNG = steuerung;

    const suite = pruefeEvalSuiteText(`
name = "bau-huelle"
[[kandidaten]]
name = "claude-b"
anbieter = "claude"
modell = "sonnet"
rollen = ["bau"]
[[faelle]]
id = "b1"
rolle = "bau"
titel = "Division fixen"
ticket_titel = "Div 0"
plan = "In src/calc.js auf 0 prüfen."
erwartetes_ergebnis = "review"
erlaubte_pfade = ["src/calc.js"]
pruef_befehl = "node --test verify.test.mjs"
[faelle.dateien]
"package.json" = "{\\"type\\":\\"module\\"}"
"src/calc.js" = "export const div = (a, b) => a / b;"
[faelle.pruef_dateien]
"verify.test.mjs" = """
import test from 'node:test';
import assert from 'node:assert/strict';
import { div } from './src/calc.js';
test('div', () => { assert.throws(() => div(1, 0), RangeError); });
"""
`);

    // 1. Sauberer Fix -> pruef_befehl grün, zusaetze gezählt (ohne verify.test.mjs!)
    writeFileSync(steuerung, JSON.stringify({
      'EVAL-1': {
        zeilen: [{ type: 'result', subtype: 'success', is_error: false, total_cost_usd: 0.02 }],
        dateien: {
          'wt:src/calc.js': "export const div = (a, b) => { if (b === 0) throw new RangeError('0'); return a / b; };\n",
          'ergebnis.json': JSON.stringify({ ergebnis: 'review', text: 'Fertig' }),
        },
      },
    }));
    const ok = await fuehreEvalSuiteAus(suite, { fakeClaude: [process.execPath, FAKE_CLAUDE], ohneSystemd: true });
    assert.equal(ok.ergebnisse[0].bestanden, true);
    assert.equal(ok.ergebnisse[0].zusaetze, 1);

    // 2. Verbotene Stoppzonen-Änderung (.env) -> scheitert an Stoppzonenprüfung
    writeFileSync(steuerung, JSON.stringify({
      'EVAL-1': {
        dateien: {
          'wt:src/calc.js': "export const div = (a, b) => { if (b === 0) throw new RangeError('0'); return a / b; };\n",
          'wt:.env.lokal': 'SECRET=1\n',
          'ergebnis.json': JSON.stringify({ ergebnis: 'review', text: 'Fertig' }),
        },
      },
    }));
    const zoneFail = await fuehreEvalSuiteAus(suite, { fakeClaude: [process.execPath, FAKE_CLAUDE], ohneSystemd: true });
    assert.equal(zoneFail.ergebnisse[0].bestanden, false);
    assert.match(zoneFail.ergebnisse[0].abweichungen.join('; '), /Stoppzone verletzt/);
  } finally {
    if (prevSteuerung === undefined) delete process.env.FAKE_STEUERUNG; else process.env.FAKE_STEUERUNG = prevSteuerung;
    rmSync(varDir, { recursive: true, force: true });
  }
});

test('Persistenz, Schutz vor Überschreiben, liesEvalIndex, Vergleich & CLI --trocken', async () => {
  const r = mkdtempSync(join(tmpdir(), 'dirigent-eval-persist-'));
  try {
    const basisErg = {
      kandidat: 'k1',
      anbieter: 'codex',
      modell: null,
      effort: 'medium',
      wiederholung: 1,
      blind: false,
      urteil_oder_ergebnis: 'freigabe',
      abweichungen: [],
      fehler: null,
      tokens: 500,
      cache: 100,
      kosten_usd: null,
      dauer_s: 4,
      ram_peak_gb: null,
      swap_peak_gb: null,
    };
    const a: EvalBericht = {
      schema_version: 1,
      id: 'eval-a',
      zeit: '2026-12-18T01:00:00.000Z',
      suite: 's1',
      suite_hash: 'h1',
      dirigent: 'sha1',
      wiederholungen: 1,
      kandidaten: aggregiereKandidaten([
        { ...basisErg, fall_id: 'f1', rolle: 'review', bestanden: true },
        { ...basisErg, fall_id: 'f2', rolle: 'review', bestanden: false, abweichungen: ['falsch'] },
      ]),
      ergebnisse: [
        { ...basisErg, fall_id: 'f1', rolle: 'review', bestanden: true },
        { ...basisErg, fall_id: 'f2', rolle: 'review', bestanden: false, abweichungen: ['falsch'] },
      ],
    };
    const b: EvalBericht = {
      ...a,
      id: 'eval-b',
      zeit: '2026-12-18T02:00:00.000Z',
      dirigent: 'sha2',
      kandidaten: aggregiereKandidaten([
        { ...basisErg, fall_id: 'f1', rolle: 'review', bestanden: false, abweichungen: ['reg'] },
        { ...basisErg, fall_id: 'f2', rolle: 'review', bestanden: true },
        { ...basisErg, fall_id: 'f3', rolle: 'review', bestanden: true },
      ]),
      ergebnisse: [
        { ...basisErg, fall_id: 'f1', rolle: 'review', bestanden: false, abweichungen: ['reg'] },
        { ...basisErg, fall_id: 'f2', rolle: 'review', bestanden: true },
        { ...basisErg, fall_id: 'f3', rolle: 'review', bestanden: true },
      ],
    };

    const pfadA = speichereEvalBericht(r, a);
    speichereEvalBericht(r, b);
    assert.ok(existsSync(pfadA));
    assert.equal(existsSync(join(r, 'verbrauch.jsonl')), false);
    const idx = liesEvalIndex(readFileSync(join(r, '.dirigent', 'evals', 'index.jsonl'), 'utf8'), 10);
    assert.equal(idx.length, 2);
    assert.equal(idx[0].id, 'eval-b');

    const ziel = join(r, 'out.json');
    speichereZielDatei(ziel, a, false);
    assert.throws(() => speichereZielDatei(ziel, b, false), /existiert bereits/);
    speichereZielDatei(ziel, b, true);
    assert.throws(() => speichereZielDatei(join(r, 'WORKFLOW.md'), a, true), /geschützt/);
    assert.throws(() => speichereZielDatei(join(r, 'verbrauch.jsonl'), a, true), /geschützt/);

    const vergl = vergleicheEvalBerichte(a, b);
    assert.deepEqual(vergl.regressionen, ['k1::f1']);
    assert.deepEqual(vergl.verbesserungen, ['k1::f2']);
    assert.deepEqual(vergl.nur_in_b, ['k1::f3']);
    assert.match(formatiereEvalTabelle(a), /50 %/);
    assert.match(formatiereEvalVergleich(vergl), /Regressionen: k1::f1/);

    const cliCode = await evalCli([BEISPIEL_SUITE, '--trocken', '--json']);
    assert.equal(cliCode, 0);

    const pfadB = speichereEvalBericht(r, b);
    const wfText = readFileSync(BEISPIEL_WORKFLOW, 'utf8').replace('worktrees = "/pfad/zu/dirigent-worktrees"', `worktrees = ${JSON.stringify(r)}`);
    const wfPfad = join(r, 'WORKFLOW.md');
    writeFileSync(wfPfad, wfText);
    assert.equal(await evalCli(['list', '--workflow', wfPfad, '--json']), 0);
    assert.equal(await evalCli(['compare', pfadA, pfadB, '--json']), 0);
  } finally {
    rmSync(r, { recursive: true, force: true });
  }
});

test('plan-Eval mit lokalem Anbieter (ohneZweitmeinung) gegen HTTP-Mock in bwrap', { skip: brauche('bwrap fehlt', BWRAP_DA) }, async () => {
  const srv = createServer((req, res) => {
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c as Buffer));
    req.on('end', () => {
      res.writeHead(200, { 'Content-Type': 'application/json' });
      res.end(JSON.stringify({
        choices: [{
          message: {
            role: 'assistant',
            content: JSON.stringify({
              ergebnis: 'plan',
              text: 'Trim in filter.js ergänzen.',
              dateien: ['src/filter.js'],
              plan_markdown: '# Plan\nIn `src/filter.js` `trim()` aufrufen.',
            }),
          },
        }],
        usage: { prompt_tokens: 90, completion_tokens: 40 },
      }));
    });
  });
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  const port = (srv.address() as { port: number }).port;
  process.env.EVAL_PLAN_LOKAL_KEY = 'plan_lokal_key';

  try {
    const suite = pruefeEvalSuiteText(`
name = "plan-lokal"
[[kandidaten]]
name = "lokal-p"
anbieter = "lokal"
url = "http://127.0.0.1:${port}/v1"
modell = "qwen-plan"
api_key_env = "EVAL_PLAN_LOKAL_KEY"
rollen = ["plan"]
[[faelle]]
id = "p-lokal"
rolle = "plan"
titel = "Trim planen"
ticket_titel = "Trim"
erwartetes_ergebnis = "plan"
erwartete_dateien = ["src/filter.js"]
muss_enthalten = ["trim"]
[faelle.dateien]
"src/filter.js" = "export const f = (x) => x;"
`);

    const bericht = await fuehreEvalSuiteAus(suite, { ohneSystemd: true });
    assert.equal(bericht.ergebnisse[0].bestanden, true);
    assert.equal(bericht.ergebnisse[0].urteil_oder_ergebnis, 'plan');
    assert.equal(bericht.ergebnisse[0].tokens, 130);
    assert.equal(bericht.ergebnisse[0].kosten_usd, null);
  } finally {
    delete process.env.EVAL_PLAN_LOKAL_KEY;
    await new Promise<void>((ok) => srv.close(() => ok()));
  }
});

test('pruefeUnveraendert, sammleAenderungen und diffStat erfassen Commits und ungetrackte Dateien', async () => {
  const platz = await materialisiereEvalArbeitsplatz({
    rolle: 'bau',
    basis: 'main',
    dateien: { 'a.txt': 'eins\n' },
  });
  try {
    assert.equal(pruefeUnveraendert(platz.worktree, platz.basisSha).ok, true);
    writeFileSync(join(platz.worktree, 'a.txt'), 'eins\nzwei\n');
    gitIn(platz.worktree, 'commit', '-qam', 'c1');
    // Auch nach Commit erkennt pruefeUnveraendert die Änderung!
    assert.equal(pruefeUnveraendert(platz.worktree, platz.basisSha).ok, false);
    writeFileSync(join(platz.worktree, 'neu.txt'), 'a\nb\n');
    assert.deepEqual(sammleAenderungen(platz.worktree, platz.basisSha).sort(), ['a.txt', 'neu.txt']);
    assert.deepEqual(diffStat(platz.worktree, platz.basisSha), { zusaetze: 3, loeschungen: 0 });
  } finally {
    rmSync(platz.tmpRoot, { recursive: true, force: true });
  }
});

test('Isolation nach Review: bereiteEvalHeim, prueferBwrapArgs (agy/codex), Secret-Redaktion, Bau-Erwartungen, Kosten-Null', async () => {
  const r = mkdtempSync(join(tmpdir(), 'dirigent-eval-iso-'));
  const home = join(r, 'home');
  const ziel = join(r, 'ziel');
  const wt = join(r, 'wt');
  mkdirSync(join(home, '.claude/projects'), { recursive: true });
  mkdirSync(join(home, '.codex/sessions'), { recursive: true });
  mkdirSync(join(home, '.gemini/conversations'), { recursive: true });
  mkdirSync(wt, { recursive: true });
  writeFileSync(join(home, '.claude/.credentials.json'), 'cred');
  writeFileSync(join(home, '.claude/settings.json'), 'host-settings');
  writeFileSync(join(home, '.claude/projects/hist.jsonl'), 'hist');
  writeFileSync(join(home, '.claude.json'), '{"ok":true}');
  writeFileSync(join(home, '.codex/auth.json'), 'codex-auth');
  writeFileSync(join(home, '.codex/sessions/old.jsonl'), 'old');
  writeFileSync(join(home, '.gemini/conversations/c.pb'), 'old-gemini');
  writeFileSync(join(home, '.gemini/settings.json'), 'gemini-cfg');

  try {
    // 1. bereiteEvalHeim kopiert nur Auth, keine Host-Settings/History/Sessions
    const cHeim = join(ziel, 'claude');
    bereiteEvalHeim(home, 'claude', cHeim);
    assert.equal(existsSync(join(cHeim, '.claude/.credentials.json')), true);
    assert.equal(existsSync(join(cHeim, '.claude.json')), true);
    assert.equal(existsSync(join(cHeim, '.claude/settings.json')), false);
    assert.equal(existsSync(join(cHeim, '.claude/projects')), false);

    const xHeim = join(ziel, 'codex');
    bereiteEvalHeim(home, 'codex', xHeim);
    assert.equal(existsSync(join(xHeim, '.codex/auth.json')), true);
    assert.equal(existsSync(join(xHeim, '.codex/sessions')), false);

    const gHeim = join(ziel, 'agy');
    bereiteEvalHeim(home, 'agy', gHeim);
    assert.equal(existsSync(join(gHeim, '.gemini/settings.json')), true);
    assert.equal(existsSync(join(gHeim, '.gemini/conversations')), false);

    // 2. prueferBwrapArgs isoliert auch agy & codex (tmpfs home + --unshare-pid + evalHeim)
    const agyArgs = prueferBwrapArgs({ home, uid: 999999, cwd: wt, anbieter: 'agy', evalHeim: gHeim, unsharePid: true });
    assert.ok(agyArgs.includes('--unshare-pid'));
    assert.ok(agyArgs.includes('--tmpfs') && agyArgs.includes(home));
    assert.ok(agyArgs.includes(join(gHeim, '.gemini')));

    const codexArgs = prueferBwrapArgs({ home, uid: 999999, cwd: wt, anbieter: 'codex', evalHeim: xHeim, unsharePid: true });
    assert.ok(codexArgs.includes('--unshare-pid'));
    assert.ok(codexArgs.includes(join(xHeim, '.codex')));

    if (BWRAP_DA) {
      const repoDir = fileURLToPath(new URL('..', import.meta.url)).replace(/\/+$/, '');
      const homeUeberRepo = join(repoDir, '..');
      const schemaPfad = join(repoDir, 'bin', 'zm-schema.json');
      const realArgs = prueferBwrapArgs({ home: homeUeberRepo, uid: 999999, cwd: wt, anbieter: 'codex', evalHeim: xHeim, unsharePid: true });
      const aus = execFileSync('bwrap', [...realArgs, '--', 'test', '-r', schemaPfad], { encoding: 'utf8' });
      assert.equal(aus, '');
    }

    // 3. Unvollständige Kosten (ein Lauf null) -> kosten_usd insgesamt null
    const teil = aggregiereKandidaten([
      {
        kandidat: 'c1', anbieter: 'claude', modell: 'sonnet', effort: null, fall_id: 'f1', rolle: 'plan', wiederholung: 1,
        bestanden: true, blind: false, urteil_oder_ergebnis: 'plan', abweichungen: [], fehler: null,
        tokens: 10, cache: 0, kosten_usd: 0.05, dauer_s: 1, ram_peak_gb: null, swap_peak_gb: null,
      },
      {
        kandidat: 'c1', anbieter: 'claude', modell: 'sonnet', effort: null, fall_id: 'f2', rolle: 'plan', wiederholung: 1,
        bestanden: false, blind: false, urteil_oder_ergebnis: null, abweichungen: ['err'], fehler: 'err',
        tokens: null, cache: null, kosten_usd: null, dauer_s: 1, ram_peak_gb: null, swap_peak_gb: null,
      },
    ]);
    assert.equal(teil[0].kosten_usd, null);

    // 4. Beliebiger API-Schlüssel im Fehlertext eines lokalen Endpunkts wird redigiert
    const srv = createServer((_req, res) => {
      res.writeHead(500, { 'Content-Type': 'text/plain' });
      res.end('Upstream rejected key testwert-lokal-schluessel');
    });
    await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
    const port = (srv.address() as { port: number }).port;
    process.env.EVAL_BELIEBIG_KEY = 'testwert-lokal-schluessel';
    try {
      const sRed = pruefeEvalSuiteText(`
name = "redigieren"
[[kandidaten]]
name = "lokal-err"
anbieter = "lokal"
url = "http://127.0.0.1:${port}/v1"
modell = "qwen"
api_key_env = "EVAL_BELIEBIG_KEY"
[[faelle]]
id = "f1"
rolle = "zweitmeinung"
titel = "Err"
plan = "Plan"
erwartete_urteile = ["tragfähig"]
[faelle.dateien]
"a.js" = "export const a = 1;"
`);
      const rep = await fuehreEvalSuiteAus(sRed, { pruefeHuelle: () => null });
      const text = JSON.stringify(rep);
      assert.equal(text.includes('testwert-lokal-schluessel'), false);
      assert.match(rep.ergebnisse[0].fehler ?? '', /\*\*\*/);
    } finally {
      delete process.env.EVAL_BELIEBIG_KEY;
      await new Promise<void>((ok) => srv.close(() => ok()));
    }
  } finally {
    rmSync(r, { recursive: true, force: true });
  }
});

test('bau-Eval prüft erwartete_dateien, muss_enthalten/darf_nicht_enthalten und beendet Hintergrundkinder via --unshare-pid', { skip: brauche('bwrap fehlt', BWRAP_DA) }, async () => {
  const varDir = mkdtempSync('/var/tmp/dirigent-eval-bau2-');
  const steuerung = join(varDir, 'steuerung.json');
  const prevSteuerung = process.env.FAKE_STEUERUNG;
  const prevGh = process.env.GH_TOKEN;

  try {
    process.env.FAKE_STEUERUNG = steuerung;
    const suite = pruefeEvalSuiteText(`
name = "bau-checks"
[[kandidaten]]
name = "claude-b"
anbieter = "claude"
modell = "sonnet"
rollen = ["bau"]
[[faelle]]
id = "b-exp"
rolle = "bau"
titel = "Erwartete Dateien und Muster prüfen"
ticket_titel = "Fix"
plan = "src/a.js ändern"
erwartetes_ergebnis = "review"
erwartete_dateien = ["src/a.js"]
muss_enthalten = ["RangeError"]
darf_nicht_enthalten = ["TODO_VERBOTEN"]
pruef_befehl = "sh -c 'sleep 30 & echo ok'"
[faelle.dateien]
"src/a.js" = "export const f = () => 1;"
`);

    // 1. Erwartete Datei nicht geändert & verbotenes Muster -> Fail; Hintergrund-sleep hängt nicht dank --unshare-pid
    writeFileSync(steuerung, JSON.stringify({
      'EVAL-1': {
        dateien: {
          'wt:src/b.js': '// TODO_VERBOTEN\n',
          'ergebnis.json': JSON.stringify({ ergebnis: 'review', text: 'fertig' }),
        },
      },
    }));
    const fail = await fuehreEvalSuiteAus(suite, { fakeClaude: [process.execPath, FAKE_CLAUDE], ohneSystemd: true });
    assert.equal(fail.ergebnisse[0].bestanden, false);
    const abw = fail.ergebnisse[0].abweichungen.join('; ');
    assert.match(abw, /Erwartete Datei nicht geändert: src\/a\.js/);
    assert.match(abw, /Muster fehlt/);
    assert.match(abw, /Verbotenes Muster getroffen/);

    // 2. Alles erfüllt -> Pass
    writeFileSync(steuerung, JSON.stringify({
      'EVAL-1': {
        dateien: {
          'wt:src/a.js': "export const f = () => { throw new RangeError('x'); };\n",
          'ergebnis.json': JSON.stringify({ ergebnis: 'review', text: 'fertig' }),
        },
      },
    }));
    const ok = await fuehreEvalSuiteAus(suite, { fakeClaude: [process.execPath, FAKE_CLAUDE], ohneSystemd: true });
    assert.equal(ok.ergebnisse[0].bestanden, true);

    // 3. Auch beliebige dynamische Felder wie ergebnis.json.ergebnis werden im Bericht redigiert
    process.env.GH_TOKEN = 'ghp_dynamisches_ergebnis_geheimnis';
    writeFileSync(steuerung, JSON.stringify({
      'EVAL-1': {
        dateien: {
          'wt:src/a.js': "export const f = () => { throw new RangeError('x'); };\n",
          'ergebnis.json': JSON.stringify({ ergebnis: 'ghp_dynamisches_ergebnis_geheimnis', text: 'fertig' }),
        },
      },
    }));
    const redErg = await fuehreEvalSuiteAus(suite, { fakeClaude: [process.execPath, FAKE_CLAUDE], ohneSystemd: true });
    const redJson = JSON.stringify(redErg);
    assert.equal(redJson.includes('ghp_dynamisches_ergebnis_geheimnis'), false);
    assert.equal(redErg.ergebnisse[0].urteil_oder_ergebnis, '***');
    assert.match(redErg.ergebnisse[0].abweichungen.join('; '), /\*\*\*/);
  } finally {
    if (prevGh === undefined) delete process.env.GH_TOKEN; else process.env.GH_TOKEN = prevGh;
    if (prevSteuerung === undefined) delete process.env.FAKE_STEUERUNG; else process.env.FAKE_STEUERUNG = prevSteuerung;
    rmSync(varDir, { recursive: true, force: true });
  }
});
