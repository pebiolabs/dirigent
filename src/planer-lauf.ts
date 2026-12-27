// Eigenständiger Planer-Lauf für nicht-Claude-Anbieter (codex, lokal), gestartet durch starteLauf.
// Schreibt 1-plan[-n].md, ruft fuehreZweitmeinungAus auf, schreibt ergebnis.json und emittiert stream-json auf stdout.
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import type { Pruefer } from './config.ts';
import { lokalAufgabe, LokalFehler } from './lokal.ts';
import { ohneToken } from './prozess.ts';
// bin/zweitmeinung.sh neben src/ (auch in der Code-Kopie von A unter code/<hash>/)
const ZWEITMEINUNG_SH = join(dirname(dirname(fileURLToPath(import.meta.url))), 'bin', 'zweitmeinung.sh');

type Eingabe = {
  anbieter: 'codex' | 'lokal';
  prompt: string;
  modell?: string;
  effort?: string;
  url?: string;
  apiKeyEnv?: string;
  worktree: string;
  ablage: string;
  ticket: string;
  maxRunden?: number;
  codex?: string[];
  ohneZweitmeinung?: boolean;
};

const DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const PLAN_SCHEMA_PFAD = join(DIR, 'bin/plan-schema.json');

const emit = (ev: Record<string, unknown>) => {
  process.stdout.write(JSON.stringify(ev) + '\n');
};
const emitTool = (name: string) => emit({ type: 'assistant', message: { content: [{ type: 'tool_use', name }] } });

function emitResult(opts: {
  isError: boolean;
  text?: string;
  modell: string;
  tokens: number | null;
  cache: number | null;
  dauerMs: number;
}) {
  const hatUsage = opts.tokens !== null;
  const usageBlock = hatUsage
    ? {
        model_usage_since_last_result: {
          [opts.modell]: {
            inputTokens: opts.tokens,
            outputTokens: 0,
            cacheCreationInputTokens: 0,
            ...(opts.cache !== null ? { cacheReadInputTokens: opts.cache } : {}),
          },
        },
      }
    : {};
  emit({
    type: 'result',
    subtype: opts.isError ? 'error_during_execution' : 'success',
    is_error: opts.isError,
    ...(opts.isError && opts.text ? { result: opts.text } : {}),
    duration_ms: opts.dauerMs,
    ...usageBlock,
  });
}

function naechstePlanDatei(ablage: string, spuren: string): string {
  let maxN = 0;
  const scan = (ordner: string, re: RegExp) => {
    if (!existsSync(ordner)) return;
    for (const f of readdirSync(ordner)) {
      const m = re.exec(f);
      if (m) maxN = Math.max(maxN, Number(m[1] ?? 1));
    }
  };
  scan(ablage, /^1-plan(?:-(\d+))?\.md$/);
  scan(spuren, /^1-plan(?:-(\d+))?\.md\.gesendet$/);
  const n = maxN + 1;
  return join(ablage, n > 1 ? `1-plan-${n}.md` : '1-plan.md');
}

function prueferApiKeyEnvs(): Set<string> {
  const datei = process.env.DIRIGENT_PRUEFER_DATEI;
  if (!datei || !existsSync(datei)) return new Set();
  try {
    const liste = JSON.parse(readFileSync(datei, 'utf8')) as Pruefer[];
    return new Set(liste.map((p) => p.api_key_env).filter((k): k is string => !!k));
  } catch {
    return new Set();
  }
}

function splitBefehl(wert: string): string[] {
  return wert.trim().split(/\s+/).filter(Boolean);
}

async function runCodexPlaner(
  eingabe: Eingabe,
  prompt: string,
  sperreEnv: string[],
): Promise<{ json: Record<string, unknown>; tokens: number | null; cache: number | null }> {
  const tmp = mkdtempSync(join(tmpdir(), 'dirigent-planer-'));
  const antwortPfad = join(tmp, 'antwort.json');
  const codexArgs = [
    'exec',
    ...(eingabe.modell ? ['-m', eingabe.modell] : []),
    ...(eingabe.effort ? ['-c', `model_reasoning_effort=${eingabe.effort}`] : []),
    '-s', 'read-only', '--output-schema', PLAN_SCHEMA_PFAD, '--json', '-o', antwortPfad, '-',
  ];
  const override = eingabe.codex ?? (process.env.DIRIGENT_CODEX ? splitBefehl(process.env.DIRIGENT_CODEX) : null);
  const prog = override ? override[0] : 'codex';
  const fullArgs = override ? [...override.slice(1), ...codexArgs] : codexArgs;

  const child = spawn(prog, fullArgs, {
    cwd: eingabe.worktree,
    stdio: ['pipe', 'pipe', 'pipe'],
    env: ohneToken(sperreEnv),
  });
  const onSig = () => {
    try { child.kill('SIGTERM'); } catch {}
    setTimeout(() => { try { child.kill('SIGKILL'); } catch {} }, 5_000).unref();
  };
  process.on('SIGTERM', onSig);
  process.on('SIGINT', onSig);

  child.stdin.on('error', () => {});
  child.stdin.end(prompt);

  let tokens = 0;
  let cache = 0;
  let hatTokens = false;
  let hatCache = false;
  let errMsg = '';
  let stderr = '';
  child.stderr.on('data', (d: Buffer) => { stderr = (stderr + d.toString()).slice(-1000); });
  createInterface({ input: child.stdout }).on('line', (zeile) => {
    let ev: any;
    try { ev = JSON.parse(zeile); } catch { return; }
    if (ev?.type === 'item.completed' || ev?.type === 'item.started') {
      const name = String(ev.item?.type ?? 'codex');
      emitTool(name);
    } else if (ev?.type === 'turn.completed' && ev.usage) {
      const u = ev.usage;
      if (typeof u.input_tokens === 'number' && typeof u.output_tokens === 'number') {
        hatTokens = true;
        tokens += u.input_tokens - (typeof u.cached_input_tokens === 'number' ? u.cached_input_tokens : 0) + u.output_tokens;
      }
      if (typeof u.cached_input_tokens === 'number') {
        hatCache = true;
        cache += u.cached_input_tokens;
      }
    } else if (ev?.type === 'error' || ev?.type === 'turn.failed') {
      errMsg = String(ev.message ?? ev.error?.message ?? zeile);
    }
  });

  const code = await new Promise<number | null>((resolve) => {
    child.on('error', (err) => { errMsg = err.message; resolve(null); });
    child.on('exit', (c) => resolve(c));
  });
  process.off('SIGTERM', onSig);
  process.off('SIGINT', onSig);

  try {
    if (code !== 0) {
      throw new Error(`Codex Exit ${code ?? 1}: ${errMsg || stderr.trim()}`.trim());
    }
    if (!existsSync(antwortPfad)) {
      throw new Error('Codex lieferte keine Antwortdatei');
    }
    const json = JSON.parse(readFileSync(antwortPfad, 'utf8')) as Record<string, unknown>;
    return { json, tokens: hatTokens ? tokens : null, cache: hatCache ? cache : null };
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

async function main() {
  const startMs = Date.now();
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) chunks.push(chunk as Buffer);
  const eingabe = JSON.parse(Buffer.concat(chunks).toString('utf8')) as Eingabe;
  const modellName = eingabe.modell ?? eingabe.anbieter;

  let tokens: number | null = null;
  let cache: number | null = null;
  try {
    const planHinweis = [
      'WICHTIG FÜR DIE PLANUNG:',
      '- Arbeite ausschließlich lesend im Repository.',
      '- Rufe bin/zweitmeinung.sh NICHT selbst auf und schreibe keine Dateien in die Ablage — der Dienst übernimmt beides automatisch nach deiner Antwort.',
      '- Antworte exakt im geforderten JSON-Schema:',
      '  - ergebnis: "plan" (Plan fertig) oder "blocked" (Rückfrage / Blocker)',
      '  - text: kurze Zusammenfassung bzw. Frage an den Benutzer',
      '  - dateien: Liste der voraussichtlich zu ändernden Dateipfade (bei "blocked": [])',
      '  - plan_markdown: vollständiger Umsetzungsplan in Markdown (bei "blocked": "")',
    ].join('\n');

    const prueferEnvs = prueferApiKeyEnvs();
    let json: Record<string, unknown>;
    if (eingabe.anbieter === 'codex') {
      const sperre = [...new Set([...prueferEnvs, ...(eingabe.apiKeyEnv ? [eingabe.apiKeyEnv] : [])])];
      const erg = await runCodexPlaner(eingabe, `${eingabe.prompt}\n\n${planHinweis}`, sperre);
      json = erg.json;
      tokens = erg.tokens;
      cache = erg.cache;
    } else {
      if (!eingabe.url || !eingabe.modell) throw new Error('lokal-Planer ohne url oder modell');
      const schema = JSON.parse(readFileSync(PLAN_SCHEMA_PFAD, 'utf8')) as Record<string, unknown>;
      const erg = await lokalAufgabe({
        worktree: eingabe.worktree,
        url: eingabe.url,
        modell: eingabe.modell,
        effort: eingabe.effort,
        apiKeyEnv: eingabe.apiKeyEnv,
        systemPrompt: `Du bist technischer Planer für ein Software-Ticket. Nutze die Read-Only-Werkzeuge, um den betroffenen Code zu prüfen, und antworte exakt im geforderten JSON-Schema.\n${planHinweis}`,
        userPrompt: eingabe.prompt,
        schema,
        maxRunden: eingabe.maxRunden ?? 20,
        onTool: (name) => emitTool(name),
      });
      json = erg.json;
      tokens = erg.tokens;
      cache = erg.cache;
    }

    const ergebnis = json.ergebnis;
    const text = typeof json.text === 'string' ? json.text : '';
    const dateien = json.dateien;
    const planMd = typeof json.plan_markdown === 'string' ? json.plan_markdown : '';

    if (ergebnis !== 'plan' && ergebnis !== 'blocked') {
      throw new Error(`ungültiges ergebnis ${JSON.stringify(ergebnis)}`);
    }

    if (ergebnis === 'blocked') {
      writeFileSync(join(eingabe.ablage, 'ergebnis.json'), JSON.stringify({ ergebnis: 'blocked', text }, null, 2));
      emitResult({ isError: false, modell: modellName, tokens, cache, dauerMs: Date.now() - startMs });
      process.exit(0);
    }

    if (!planMd.trim()) throw new Error('plan ohne plan_markdown');
    if (!Array.isArray(dateien) || !dateien.length || dateien.some((d) => typeof d !== 'string' || !d.trim())) {
      throw new Error('plan ohne gültige Liste „dateien“');
    }

    const spuren = process.env.DIRIGENT_SPUREN || eingabe.ablage;
    const planDatei = naechstePlanDatei(eingabe.ablage, spuren);
    writeFileSync(planDatei, planMd);

    if (eingabe.ohneZweitmeinung) {
      writeFileSync(join(eingabe.ablage, 'ergebnis.json'), JSON.stringify({ ergebnis: 'plan', text, dateien }, null, 2));
      emitResult({ isError: false, modell: modellName, tokens, cache, dauerMs: Date.now() - startMs });
      process.exit(0);
    }

    // Vor Zweitmeinung eigenes Planer-Secret entfernen, falls kein Prüfer genau diese Variable braucht.
    if (eingabe.apiKeyEnv && !prueferEnvs.has(eingabe.apiKeyEnv)) {
      delete process.env[eingabe.apiKeyEnv];
    }

    emitTool('zweitmeinung');
    const takt = setInterval(() => emitTool('zweitmeinung'), 30_000).unref();
    let zmCode: number;
    try {
      // Wie die Claude-Session: nur die Anfrage über bin/zweitmeinung.sh, den Prüfer startet der Dienst (in der Hülle kein D-Bus).
      zmCode = await new Promise<number>((ok) => {
        const k = spawn(ZWEITMEINUNG_SH, [eingabe.ablage], { cwd: eingabe.worktree, stdio: ['ignore', 'ignore', 'inherit'] });
        k.on('error', () => ok(1));
        k.on('close', (c) => ok(c ?? 1));
      });
    } finally {
      clearInterval(takt);
    }
    if (zmCode !== 0) {
      emitResult({
        isError: true,
        text: `Zweitmeinung gescheitert (Exit ${zmCode})`,
        modell: modellName,
        tokens,
        cache,
        dauerMs: Date.now() - startMs,
      });
      process.exit(zmCode);
    }

    writeFileSync(join(eingabe.ablage, 'ergebnis.json'), JSON.stringify({ ergebnis: 'plan', text, dateien }, null, 2));
    emitResult({ isError: false, modell: modellName, tokens, cache, dauerMs: Date.now() - startMs });
    process.exit(0);
  } catch (err) {
    if (err instanceof LokalFehler) {
      if (err.tokens !== null) tokens = err.tokens;
      if (err.cache !== null) cache = err.cache;
    }
    const msg = (err as Error)?.message ?? String(err);
    process.stderr.write(msg + '\n');
    emitResult({ isError: true, text: msg, modell: modellName, tokens, cache, dauerMs: Date.now() - startMs });
    process.exit(1);
  }
}

void main();
