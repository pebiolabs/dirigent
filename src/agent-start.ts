// Läuft als Session-Benutzer A (src/als-benutzer.ts alsA mit geheim): erste stdin-Zeile = JSON {NAME: wert}, die Werte kommen in die
// Umgebung des Befehls (nie in argv). Der Rest von stdin bleibt für den Befehl. Exit-Code und Signale wie beim Befehl. Nur node:*-Importe.
import { spawn } from 'node:child_process';
import { readSync } from 'node:fs';

const MAX = 64 * 1024;
const stirb = (s: string): never => { process.stderr.write(`agent-start: ${s}\n`); process.exit(125); };

// Byteweise bis zum Zeilenende, damit nichts vom stdin des Befehls verloren geht.
const bytes: number[] = [];
const b = Buffer.alloc(1);
for (;;) {
  let r: number;
  try { r = readSync(0, b, 0, 1, null); } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'EAGAIN') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); continue; }
    throw err;
  }
  if (r === 0 || b[0] === 0x0a) break;
  bytes.push(b[0]);
  if (bytes.length > MAX) stirb(`Geheimnis-Zeile größer als ${MAX} Bytes`);
}
let geheim: unknown;
try { geheim = JSON.parse(Buffer.from(bytes).toString('utf8')); } catch { stirb('erste stdin-Zeile ist kein JSON'); }
if (!geheim || typeof geheim !== 'object' || Array.isArray(geheim)) stirb('erste stdin-Zeile ist kein Objekt');
const env = { ...process.env };
for (const [k, v] of Object.entries(geheim as Record<string, unknown>)) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || typeof v !== 'string') stirb(`ungültiger Eintrag ${k}`);
  env[k] = v as string;
}
const [befehl, ...args] = process.argv.slice(2);
if (!befehl) stirb('Befehl fehlt');
const kind = spawn(befehl, args, { stdio: 'inherit', env });
const signale = ['SIGTERM', 'SIGINT', 'SIGHUP', 'SIGQUIT', 'SIGUSR2'] as const;
for (const s of signale) process.on(s, () => { kind.kill(s); });
kind.on('error', (err) => stirb(err.message));
kind.on('exit', (code, signal) => {
  if (signal) {
    for (const s of signale) process.removeAllListeners(s);
    process.kill(process.pid, signal);
  }
  process.exit(code ?? 1);
});
