// Fake für `agy --print … --output-format stream-json`: ein Lese-Schritt (mit FAKE_BLIND keiner) und das Ergebnis aus FAKE_ANTWORT.
// FAKE_AGY_STDERR: diese Zeilen auf stderr und Exit 3 (wie agy bei einem Modell-/API-Fehler).
import { appendFileSync } from 'node:fs';
if (process.env.FAKE_LOG) appendFileSync(process.env.FAKE_LOG, 'agy\n');
let so;
try { so = JSON.parse(process.env.FAKE_ANTWORT ?? ''); } catch {}
if (!process.env.FAKE_BLIND) console.log(JSON.stringify({ event: 'step_update', step_update: { step_type: 'tool', state: 'DONE', tool_name: 'read_file' } }));
console.log(JSON.stringify({ event: 'result', result: { status: so ? 'SUCCESS' : 'ERROR', structured_output: so, usage: { input_tokens: 2000, output_tokens: 300, cache_read_tokens: 5000 } } }));
if (process.env.FAKE_AGY_STDERR) { process.stderr.write(`${process.env.FAKE_AGY_STDERR}\n`); process.exitCode = 3; }
