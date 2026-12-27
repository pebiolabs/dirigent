// Fake für `codex exec`: schreibt den Inhalt von FAKE_ANTWORT in die Datei hinter -o.
// Ereignisstrom auf stdout wie `--json`: ein gelungener Befehl (Code gelesen), mit FAKE_BLIND ein gescheiterter.
import { appendFileSync, readFileSync, writeFileSync, fsyncSync } from 'node:fs';
import * as fs from 'node:fs';
const a = process.argv.slice(2);
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, 'aufruf\n');
if (process.env.FAKE_HEIM_DUMP) writeFileSync(process.env.FAKE_HEIM_DUMP, process.env.DIRIGENT_PRUEFER_HEIM ?? '-');
if (process.env.FAKE_STDIN_DUMP) {
  try {
    const input = fs.readFileSync(0, 'utf8');
    writeFileSync(process.env.FAKE_STDIN_DUMP, input);
  } catch (e) {}
}
writeFileSync(a[a.indexOf('-o') + 1], process.env.FAKE_ANTWORT ?? '');
const blind = !!process.env.FAKE_BLIND;
console.log(JSON.stringify({ type: 'item.completed', item: { type: 'command_execution', status: blind ? 'failed' : 'completed', exit_code: blind ? 1 : 0 } }));
console.log(JSON.stringify({ type: 'turn.completed', usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50 } }));
