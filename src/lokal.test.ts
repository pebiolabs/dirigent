import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { lokalAufgabe, LokalFehler, pruefeLokalEndpunkt, sichererPfad } from './lokal.ts';

function mitMockServer(handler: (url: string, body: any, headers: Record<string, string | string[] | undefined>) => { status?: number; headers?: Record<string, string>; body: unknown }) {
  const server = createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const parsed = raw ? JSON.parse(raw) : undefined;
      const r = handler(req.url ?? '/', parsed, req.headers);
      res.writeHead(r.status ?? 200, { 'Content-Type': 'application/json', ...(r.headers ?? {}) });
      res.end(typeof r.body === 'string' ? r.body : JSON.stringify(r.body));
    });
  });
  return new Promise<{ url: string; close: () => Promise<void> }>((ok) => {
    server.listen(0, '127.0.0.1', () => {
      const a = server.address() as { port: number };
      ok({ url: `http://127.0.0.1:${a.port}/v1`, close: () => new Promise<void>((done) => server.close(() => done())) });
    });
  });
}

test('sichererPfad: erlaubt Worktree-Dateien, sperrt ../, Symlinks nach draußen, .git und .env', () => {
  const w = mkdtempSync(join(tmpdir(), 'dirigent-jail-'));
  const wt = join(w, 'wt');
  const draussen = join(w, 'geheim.txt');
  mkdirSync(join(wt, '.git'), { recursive: true });
  mkdirSync(join(wt, 'src'), { recursive: true });
  writeFileSync(draussen, 'top-secret');
  writeFileSync(join(wt, 'src/a.ts'), 'export const a = 1;');
  writeFileSync(join(wt, '.git/config'), 'git-secret');
  writeFileSync(join(wt, '.env'), 'SECRET=1');
  writeFileSync(join(wt, '.env.example'), 'SECRET=');
  symlinkSync(draussen, join(wt, 'src/ausbruch.ts'));

  const wtReal = realpathSync(wt);
  assert.equal(sichererPfad(wtReal, 'src/a.ts', true), realpathSync(join(wt, 'src/a.ts')));
  assert.equal(sichererPfad(wtReal, '.env.example', true), realpathSync(join(wt, '.env.example')));
  for (const boese of ['../geheim.txt', '/etc/passwd', 'src/ausbruch.ts', '.git/config', '.env']) {
    assert.throws(() => sichererPfad(wtReal, boese, true), LokalFehler, boese);
  }
  rmSync(w, { recursive: true, force: true });
});

test('lokalAufgabe: Tool-Loop (list_files -> read_file -> grep_files), echte Usage, sah = true', async () => {
  const wt = mkdtempSync(join(tmpdir(), 'dirigent-lokal-'));
  mkdirSync(join(wt, 'src'), { recursive: true });
  writeFileSync(join(wt, 'src/app.ts'), 'export const hallo = "welt";\n');
  const toolsGesehen: string[] = [];
  let runde = 0;
  const srv = await mitMockServer((url, body, headers) => {
    assert.equal(url, '/v1/chat/completions');
    assert.equal(headers.authorization, 'Bearer geheim-key');
    assert.equal(body.reasoning_effort, 'high');
    runde += 1;
    if (runde === 1) {
      return { body: { choices: [{ message: { role: 'assistant', tool_calls: [{ id: '1', type: 'function', function: { name: 'list_files', arguments: '{}' } }] } }], usage: { prompt_tokens: 100, completion_tokens: 20, prompt_tokens_details: { cached_tokens: 40 } } } };
    }
    if (runde === 2) {
      return { body: { choices: [{ message: { role: 'assistant', tool_calls: [{ id: '2', type: 'function', function: { name: 'read_file', arguments: '{"path":"src/app.ts"}' } }] } }], usage: { prompt_tokens: 150, completion_tokens: 10 } } };
    }
    return {
      body: {
        choices: [{ message: { role: 'assistant', content: JSON.stringify({ urteil: 'tragfähig', pflicht_aenderungen: [], findings: [], nicht_geprueft: [] }) } }],
        usage: { prompt_tokens: 200, completion_tokens: 30, prompt_tokens_details: { cached_tokens: 100 } },
      },
    };
  });

  try {
    const erg = await lokalAufgabe({
      worktree: wt, url: srv.url, modell: 'qwen3', effort: 'high', apiKeyEnv: 'TEST_LOKAL_KEY',
      env: { TEST_LOKAL_KEY: 'geheim-key' },
      systemPrompt: 'sys', userPrompt: 'usr',
      onTool: (n) => toolsGesehen.push(n),
    });
    assert.deepEqual(toolsGesehen, ['list_files', 'read_file']);
    assert.equal(erg.sah, true);
    assert.equal(erg.geleseneDateien, 1);
    // Runde 1: (100 - 40) + 20 = 80; Runde 2: 150 + 10 = 160; Runde 3: (200 - 100) + 30 = 130 -> 370; Cache: 40 + 100 = 140
    assert.equal(erg.tokens, 370);
    assert.equal(erg.cache, 140);
    assert.equal(erg.json.urteil, 'tragfähig');
  } finally {
    await srv.close();
    rmSync(wt, { recursive: true, force: true });
  }
});

test('lokalAufgabe: Fallback ohne Tool-Calling + fehlende usage liefert null + Redirect abgewiesen', async () => {
  const wt = mkdtempSync(join(tmpdir(), 'dirigent-lokal-fb-'));
  writeFileSync(join(wt, 'a.ts'), 'const x = 1;\n');
  let aufrufe = 0;
  let erwarteKontext = true;
  const srv = await mitMockServer((url, body) => {
    if (url === '/v1/models') return { body: { data: [] } };
    if (url === '/redir/v1/models') return { status: 302, headers: { location: 'http://127.0.0.1/' }, body: '' };
    aufrufe += 1;
    if (aufrufe === 1) {
      assert.ok(Array.isArray(body.tools));
      return { status: 400, body: { error: { message: 'tools not supported' } } };
    }
    assert.equal(body.tools, undefined);
    if (erwarteKontext) assert.match(body.messages[1].content, /const x = 1/);
    return { body: { choices: [{ message: { role: 'assistant', content: '```json\n{"ok":true}\n```' } }] } };
  });

  try {
    const ok = await pruefeLokalEndpunkt(srv.url);
    assert.equal(ok.ok, true);
    const fehltKey = await pruefeLokalEndpunkt(srv.url, 'FEHLT_KEY', {});
    assert.equal(fehltKey.ok, false);
    const redir = await pruefeLokalEndpunkt(srv.url.replace('/v1', '/redir/v1'));
    assert.equal(redir.ok, false);

    const erg = await lokalAufgabe({
      worktree: wt, url: srv.url, modell: 'llama', systemPrompt: 's', userPrompt: 'u',
      kontextDateien: ['a.ts', '../nicht.ts'],
    });
    assert.equal(erg.sah, true);
    assert.equal(erg.tokens, null);
    assert.equal(erg.cache, null);
    assert.equal(erg.json.ok, true);

    // Ohne existierende Kontextdatei bleibt sah = false
    aufrufe = 0;
    erwarteKontext = false;
    const blind = await lokalAufgabe({ worktree: wt, url: srv.url, modell: 'llama', systemPrompt: 's', userPrompt: 'u' });
    assert.equal(blind.sah, false);
  } finally {
    await srv.close();
    rmSync(wt, { recursive: true, force: true });
  }
});

test('lokalAufgabe: Fehler nach erster Tool-Runde erhält bereits gemessene Tokens', async () => {
  const wt = mkdtempSync(join(tmpdir(), 'dirigent-lokal-err-'));
  writeFileSync(join(wt, 'x.ts'), 'export const a = 1;\n');
  let n = 0;
  const srv = await mitMockServer(() => {
    n += 1;
    if (n === 1) {
      return {
        body: {
          choices: [{ message: { role: 'assistant', tool_calls: [{ id: 't1', type: 'function', function: { name: 'list_files', arguments: '{}' } }] } }],
          usage: { prompt_tokens: 70, completion_tokens: 30 },
        },
      };
    }
    return { status: 500, body: { error: 'boom' } };
  });
  try {
    await assert.rejects(
      lokalAufgabe({ worktree: wt, url: srv.url, modell: 'qwen', systemPrompt: 's', userPrompt: 'u' }),
      (err) => err instanceof LokalFehler && err.tokens === 100 && err.cache === null && err.ausgefallen,
    );
  } finally {
    await srv.close();
    rmSync(wt, { recursive: true, force: true });
  }
});
