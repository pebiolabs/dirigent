import { lstatSync, readFileSync, readdirSync, realpathSync } from 'node:fs';
import { isAbsolute, join, relative, resolve } from 'node:path';

const MAX_DATEI_BYTES = 64 * 1024;
const MAX_GESAMT_BYTES = 256 * 1024;
const MAX_KONTEXT_BYTES = 128 * 1024;
const MAX_ANTWORT_BYTES = 4 * 1024 * 1024;
const MAX_LISTE = 200;
const MAX_TREFFER = 100;

export class LokalFehler extends Error {
  tokens: number | null;
  cache: number | null;
  ausgefallen = false; // Server nicht erreichbar, Zeitlimit, Zugang oder Kontingent: liegt nicht am Inhalt (pruefer.ts VersuchErgebnis)
  constructor(message: string, usage?: { tokens?: number | null; cache?: number | null }) {
    super(message);
    this.tokens = usage?.tokens ?? null;
    this.cache = usage?.cache ?? null;
  }
}

const ausfall = (text: string) => Object.assign(new LokalFehler(text), { ausgefallen: true });

// Pfad-Jail im Worktree: prüft kanonisch über realpathSync (kein Ausbruch via ../ oder Symlink), sperrt .git und .env*.
export function sichererPfad(worktreeReal: string, relativ: string, nurDatei: boolean): string {
  if (!relativ || relativ.includes('\0') || isAbsolute(relativ)) {
    throw new LokalFehler(`Ungültiger Pfad: ${relativ}`);
  }
  const kandidat = resolve(worktreeReal, relativ);
  let real: string;
  try {
    real = realpathSync(kandidat);
  } catch {
    throw new LokalFehler(`Pfad nicht gefunden: ${relativ}`);
  }
  const rel = relative(worktreeReal, real).replace(/\\/g, '/');
  if (rel.startsWith('..') || isAbsolute(rel)) {
    throw new LokalFehler(`Pfad außerhalb des Worktrees: ${relativ}`);
  }
  const segmente = rel ? rel.split('/') : [];
  if (segmente.includes('.git') || segmente.some((s) => s.startsWith('.env') && s !== '.env.example')) {
    throw new LokalFehler(`Geschützter Pfad gesperrt: ${relativ}`);
  }
  const st = lstatSync(real);
  if (nurDatei && !st.isFile()) throw new LokalFehler(`Keine reguläre Datei: ${relativ}`);
  if (!nurDatei && !st.isDirectory() && !st.isFile()) throw new LokalFehler(`Ungültiger Dateityp: ${relativ}`);
  return real;
}

function sammleDateien(worktreeReal: string, startRel: string, limit: number): string[] {
  const startReal = sichererPfad(worktreeReal, startRel || '.', false);
  const stStart = lstatSync(startReal);
  if (stStart.isFile()) return [relative(worktreeReal, startReal).replace(/\\/g, '/')];
  const ergebnis: string[] = [];
  const stapel = [startReal];
  while (stapel.length && ergebnis.length < limit) {
    const dir = stapel.pop()!;
    let eintraege;
    try { eintraege = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name)); } catch { continue; }
    for (const d of eintraege) {
      if (d.name === '.git' || d.name === 'node_modules') continue;
      if (d.name.startsWith('.env') && d.name !== '.env.example') continue;
      const voll = join(dir, d.name);
      let real: string;
      try { real = realpathSync(voll); } catch { continue; }
      const rel = relative(worktreeReal, real).replace(/\\/g, '/');
      if (!rel || rel.startsWith('..') || isAbsolute(rel)) continue;
      const segs = rel.split('/');
      if (segs.includes('.git') || segs.some((s) => s.startsWith('.env') && s !== '.env.example')) continue;
      let st;
      try { st = lstatSync(real); } catch { continue; }
      if (st.isDirectory()) stapel.push(real);
      else if (st.isFile()) {
        ergebnis.push(rel);
        if (ergebnis.length >= limit) break;
      }
    }
  }
  return ergebnis;
}

function grepDateien(worktreeReal: string, pattern: string, dirRel?: string): string {
  if (!pattern) throw new LokalFehler('Leeres Suchmuster');
  let re: RegExp;
  try { re = new RegExp(pattern, 'i'); } catch {
    re = new RegExp(pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
  }
  const dateien = sammleDateien(worktreeReal, dirRel || '.', 1000);
  const treffer: string[] = [];
  for (const rel of dateien) {
    if (treffer.length >= MAX_TREFFER) break;
    let real: string;
    try { real = sichererPfad(worktreeReal, rel, true); } catch { continue; }
    const st = lstatSync(real);
    if (st.size > 256 * 1024) continue;
    let buf: Buffer;
    try { buf = readFileSync(real); } catch { continue; }
    if (buf.subarray(0, 512).includes(0)) continue;
    const zeilen = buf.toString('utf8').split('\n');
    for (let i = 0; i < zeilen.length && treffer.length < MAX_TREFFER; i++) {
      if (re.test(zeilen[i])) treffer.push(`${rel}:${i + 1}: ${zeilen[i].slice(0, 200)}`);
    }
  }
  return treffer.length ? treffer.join('\n') : '(keine Treffer)';
}

const TOOLS = [
  {
    type: 'function',
    function: {
      name: 'list_files',
      description: 'Listet Dateien im aktuellen Repository-Worktree auf (nur lesend).',
      parameters: { type: 'object', properties: { dir: { type: 'string' }, max: { type: 'number' } } },
    },
  },
  {
    type: 'function',
    function: {
      name: 'read_file',
      description: 'Liest eine Textdatei im aktuellen Repository-Worktree (nur lesend).',
      parameters: {
        type: 'object',
        properties: { path: { type: 'string' }, start_line: { type: 'number' }, end_line: { type: 'number' } },
        required: ['path'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'grep_files',
      description: 'Sucht nach einem Muster in Textdateien des Worktrees (nur lesend).',
      parameters: { type: 'object', properties: { pattern: { type: 'string' }, dir: { type: 'string' } }, required: ['pattern'] },
    },
  },
];

function parseJsonAusText(text: string): Record<string, unknown> {
  const bereinigt = text.trim().replace(/^```(?:json)?\s*\n?/i, '').replace(/\n?```\s*$/i, '').trim();
  const daten = JSON.parse(bereinigt);
  if (!daten || typeof daten !== 'object' || Array.isArray(daten)) throw new LokalFehler('Antwort ist kein JSON-Objekt');
  return daten as Record<string, unknown>;
}

async function liesAntwortText(res: Response): Promise<string> {
  const text = await res.text();
  if (Buffer.byteLength(text, 'utf8') > MAX_ANTWORT_BYTES) {
    throw new LokalFehler(`Antwort überschreitet ${MAX_ANTWORT_BYTES} Bytes`);
  }
  return text;
}

export async function pruefeLokalEndpunkt(
  url: string,
  apiKeyEnv?: string,
  env: Record<string, string | undefined> = process.env,
  fetchFn: typeof fetch = fetch,
): Promise<{ ok: boolean; fehler?: string }> {
  let key: string | undefined;
  if (apiKeyEnv) {
    key = env[apiKeyEnv];
    if (!key) return { ok: false, fehler: `${apiKeyEnv} fehlt in der Umgebung` };
  }
  try {
    const res = await fetchFn(`${url.replace(/\/+$/, '')}/models`, {
      method: 'GET',
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
      redirect: 'error',
      signal: AbortSignal.timeout(5_000),
    });
    if (!res.ok) return { ok: false, fehler: `HTTP ${res.status}` };
    return { ok: true };
  } catch (err) {
    return { ok: false, fehler: (err as Error).message.split('\n')[0] };
  }
}

export type LokalErgebnis = {
  json: Record<string, unknown>;
  sah: boolean;
  geleseneDateien: number;
  tokens: number | null;
  cache: number | null;
  dauerS: number;
};

export async function lokalAufgabe(o: {
  worktree: string;
  url: string;
  modell: string;
  effort?: string;
  apiKeyEnv?: string;
  systemPrompt: string;
  userPrompt: string;
  kontextDateien?: string[];
  schema?: Record<string, unknown>;
  timeoutMs?: number;
  maxRunden?: number;
  env?: Record<string, string | undefined>;
  fetchFn?: typeof fetch;
  onTool?: (name: string) => void;
}): Promise<LokalErgebnis> {
  const start = Date.now();
  const env = o.env ?? process.env;
  const fetchFn = o.fetchFn ?? fetch;
  const maxRunden = o.maxRunden ?? 12;
  const timeoutMs = o.timeoutMs ?? 240_000;
  let apiKey: string | undefined;
  if (o.apiKeyEnv) {
    apiKey = env[o.apiKeyEnv];
    if (!apiKey) throw ausfall(`Umgebungsvariable ${o.apiKeyEnv} für lokales Modell fehlt`);
  }

  const worktreeReal = realpathSync(o.worktree);
  const endpoint = `${o.url.replace(/\/+$/, '')}/chat/completions`;
  const headers: Record<string, string> = { 'Content-Type': 'application/json', ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}) };

  let sumTokens = 0;
  let sumCache = 0;
  let hatTokens = false;
  let hatCache = false;
  let geleseneDateien = 0;
  let gesamtBytes = 0;

  const bucheUsage = (u: any) => {
    if (typeof u?.prompt_tokens === 'number' && Number.isFinite(u.prompt_tokens) && typeof u?.completion_tokens === 'number' && Number.isFinite(u.completion_tokens)) {
      hatTokens = true;
      const cached = typeof u?.prompt_tokens_details?.cached_tokens === 'number' && Number.isFinite(u.prompt_tokens_details.cached_tokens) ? u.prompt_tokens_details.cached_tokens : 0;
      sumTokens += Math.max(0, u.prompt_tokens - cached) + u.completion_tokens;
      if (typeof u?.prompt_tokens_details?.cached_tokens === 'number' && Number.isFinite(u.prompt_tokens_details.cached_tokens)) {
        hatCache = true;
        sumCache += u.prompt_tokens_details.cached_tokens;
      }
    }
  };

  const rufe = async (messages: unknown[], mitTools: boolean, mitSchema: boolean) => {
    const rest = Math.max(5_000, timeoutMs - (Date.now() - start));
    const body: Record<string, unknown> = {
      model: o.modell,
      messages,
      ...(o.effort ? { reasoning_effort: o.effort } : {}),
      ...(mitTools ? { tools: TOOLS } : {}),
      ...(mitSchema && o.schema ? { response_format: { type: 'json_schema', json_schema: { name: 'antwort', strict: true, schema: o.schema } } } : {}),
    };
    const res = await fetchFn(endpoint, { method: 'POST', headers, body: JSON.stringify(body), redirect: 'error', signal: AbortSignal.timeout(rest) })
      .catch((err) => { throw ausfall((err as Error)?.message ?? String(err)); });
    const raw = await liesAntwortText(res);
    if (!res.ok) {
      const err = new LokalFehler(`HTTP ${res.status}: ${raw.slice(0, 300)}`) as LokalFehler & { status: number };
      err.status = res.status;
      err.ausgefallen = res.status >= 500 || [401, 402, 403, 404, 408, 429].includes(res.status); // 400, 413 und 422 kann der Prompt auslösen
      throw err;
    }
    const parsed = JSON.parse(raw) as { choices?: { message?: any }[]; usage?: any };
    bucheUsage(parsed.usage);
    const msg = parsed.choices?.[0]?.message;
    if (!msg) throw new LokalFehler('Leere Antwort vom lokalen Modell');
    return msg;
  };

  const fuehreToolAus = (name: string, argsRoh: unknown): string => {
    let args: Record<string, unknown> = {};
    if (typeof argsRoh === 'string') {
      try { args = JSON.parse(argsRoh || '{}'); } catch { return 'Fehler: ungültige Tool-Argumente'; }
    } else if (argsRoh && typeof argsRoh === 'object') {
      args = argsRoh as Record<string, unknown>;
    }
    o.onTool?.(name);
    if (name === 'list_files') {
      const max = typeof args.max === 'number' && Number.isFinite(args.max) ? Math.min(MAX_LISTE, Math.max(1, Math.floor(args.max))) : MAX_LISTE;
      return sammleDateien(worktreeReal, typeof args.dir === 'string' ? args.dir : '.', max).join('\n') || '(leer)';
    }
    if (name === 'read_file') {
      if (typeof args.path !== 'string') return 'Fehler: path fehlt';
      if (gesamtBytes >= MAX_GESAMT_BYTES) return 'Fehler: Lesebudget erreicht';
      const real = sichererPfad(worktreeReal, args.path, true);
      const buf = readFileSync(real);
      let text = buf.toString('utf8');
      if (typeof args.start_line === 'number' || typeof args.end_line === 'number') {
        const zeilen = text.split('\n');
        const von = Math.max(1, Math.floor(Number(args.start_line ?? 1)));
        const bis = Math.min(zeilen.length, Math.floor(Number(args.end_line ?? zeilen.length)));
        text = zeilen.slice(von - 1, bis).join('\n');
      }
      const restBudget = Math.min(MAX_DATEI_BYTES, MAX_GESAMT_BYTES - gesamtBytes);
      if (Buffer.byteLength(text, 'utf8') > restBudget) {
        text = Buffer.from(text, 'utf8').subarray(0, restBudget).toString('utf8') + '\n[… gekürzt]';
      }
      gesamtBytes += Buffer.byteLength(text, 'utf8');
      geleseneDateien += 1;
      return text;
    }
    if (name === 'grep_files') {
      if (typeof args.pattern !== 'string') return 'Fehler: pattern fehlt';
      return grepDateien(worktreeReal, args.pattern, typeof args.dir === 'string' ? args.dir : '.');
    }
    return `Fehler: unbekanntes Werkzeug ${name}`;
  };

  const messages: unknown[] = [
    { role: 'system', content: o.systemPrompt },
    { role: 'user', content: o.userPrompt },
  ];

  let mitTools = true;
  let mitSchema = !!o.schema;
  try {
    for (let runde = 0; runde < maxRunden; runde++) {
      if (Date.now() - start >= timeoutMs) throw ausfall(`Timeout nach ${Math.round(timeoutMs / 1000)} s`);
      let msg: any;
      try {
        msg = await rufe(messages, mitTools, mitSchema);
      } catch (err) {
        const status = (err as { status?: number }).status;
        if (status === 400 && runde === 0 && mitTools) {
          // Fallback für Server/Modelle ohne Tool-Calling: relevante Dateien sicher einlesen und mitgeben.
          mitTools = false;
          const ausschnitte: string[] = [];
          let kBytes = 0;
          for (const rel of o.kontextDateien ?? []) {
            if (kBytes >= MAX_KONTEXT_BYTES) break;
            try {
              const real = sichererPfad(worktreeReal, rel, true);
              let inhalt = readFileSync(real, 'utf8');
              const max = Math.min(MAX_DATEI_BYTES, MAX_KONTEXT_BYTES - kBytes);
              if (Buffer.byteLength(inhalt, 'utf8') > max) inhalt = Buffer.from(inhalt, 'utf8').subarray(0, max).toString('utf8') + '\n[… gekürzt]';
              kBytes += Buffer.byteLength(inhalt, 'utf8');
              geleseneDateien += 1;
              ausschnitte.push(`### ${rel}\n\`\`\`\n${inhalt}\n\`\`\``);
            } catch {}
          }
          if (ausschnitte.length) {
            messages[1] = { role: 'user', content: `${o.userPrompt}\n\n## Gelesene Projektdateien\n\n${ausschnitte.join('\n\n')}` };
          }
          try {
            msg = await rufe(messages, false, mitSchema);
          } catch (err2) {
            if ((err2 as { status?: number }).status === 400 && mitSchema) {
              mitSchema = false;
              msg = await rufe(messages, false, false);
            } else {
              throw err2;
            }
          }
        } else if (status === 400 && runde === 0 && mitSchema) {
          mitSchema = false;
          msg = await rufe(messages, mitTools, false);
        } else {
          throw err;
        }
      }

      messages.push(msg);
      const calls = Array.isArray(msg.tool_calls) ? msg.tool_calls : [];
      if (!calls.length) {
        const json = parseJsonAusText(String(msg.content ?? ''));
        return {
          json,
          sah: geleseneDateien > 0,
          geleseneDateien,
          tokens: hatTokens ? sumTokens : null,
          cache: hatCache ? sumCache : null,
          dauerS: Math.round((Date.now() - start) / 1000),
        };
      }
      for (const call of calls) {
        const id = String(call.id ?? '');
        const name = String(call.function?.name ?? '');
        let inhalt: string;
        try { inhalt = fuehreToolAus(name, call.function?.arguments); } catch (err) { inhalt = `Fehler: ${(err as Error).message}`; }
        messages.push({ role: 'tool', tool_call_id: id, content: inhalt });
      }
    }
    throw new LokalFehler(`Maximale Tool-Runden (${maxRunden}) ohne Abschluss erreicht`);
  } catch (err) {
    throw Object.assign(new LokalFehler((err as Error)?.message ?? String(err), {
      tokens: hatTokens ? sumTokens : null,
      cache: hatCache ? sumCache : null,
    }), { ausgefallen: (err as LokalFehler)?.ausgefallen === true || (err as Error)?.name === 'TimeoutError' });
  }
}
