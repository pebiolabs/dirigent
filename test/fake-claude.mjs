// Fake für `claude -p`: Verhalten je Ticket aus der JSON-Datei in FAKE_STEUERUNG.
// { "<ticket>": { laeufe?: [<Steuerung je Lauf>] } | { zeilen?: (object|string)[], pause?: ms, zeilen2?: [...], dateien?: { "<name>" | "wt:<pfad>": inhalt }, speicher?: mb, enkel?: true | 'sitzung' (eigene Sitzung wie setsid), schlaf?: ms, exit?: n } }
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { dirname, join } from 'node:path';

const ticket = process.env.DIRIGENT_TICKET;
const ablage = process.env.DIRIGENT_ABLAGE;
const alle = JSON.parse(readFileSync(process.env.FAKE_STEUERUNG, 'utf8'))[ticket] ?? {};
const protokoll = join(ablage, 'fake-aufrufe.jsonl');
const bisher = existsSync(protokoll) ? readFileSync(protokoll, 'utf8') : '';
const s = alle.laeufe ? alle.laeufe[bisher ? bisher.trim().split('\n').length : 0] ?? {} : alle;
const stdin = readFileSync(0, 'utf8');
// Per rename: Tests warten auf die Datei und lesen sie sofort; mit append sahen sie sie manchmal noch leer.
writeFileSync(protokoll + '.tmp', bisher + JSON.stringify({
  args: process.argv.slice(2), freigabe: process.env.DIRIGENT_FREIGABE ?? null, basis: process.env.DIRIGENT_BASIS ?? null, stoppzonen: process.env.DIRIGENT_STOPPZONEN ?? null, token: process.env.YOUTRACK_TOKEN ?? process.env.YOUTRACK_API_TOKEN ?? null, testDb: process.env.TEST_DATABASE_URL ?? null, testDbFehler: process.env.DIRIGENT_TESTDB_FEHLER ?? null, instanz: process.env.DIRIGENT_INSTANZ ?? null,
  effort: process.env.CLAUDE_CODE_EFFORT_LEVEL ?? null, advisorAus: process.env.CLAUDE_CODE_DISABLE_ADVISOR_TOOL ?? null, kompakt: process.env.CLAUDE_CODE_AUTO_COMPACT_WINDOW ?? null, cwd: process.cwd(), stdin, spuren: process.env.DIRIGENT_SPUREN ?? null, kontext: process.env.DIRIGENT_KONTEXT ?? null,
}) + '\n');
renameSync(protokoll + '.tmp', protokoll);
const schlafe = (ms) => new Promise((r) => setTimeout(r, ms));
const gib = (zeilen = []) => { for (const z of zeilen) process.stdout.write((typeof z === 'string' ? z : JSON.stringify(z)) + '\n'); };

gib(s.zeilen);
if (s.pause) await schlafe(s.pause);
gib(s.zeilen2);
for (const [name, inhalt] of Object.entries(s.dateien ?? {})) {
  const p = name.startsWith('wt:') ? join(process.cwd(), name.slice(3)) : join(ablage, name);
  mkdirSync(dirname(p), { recursive: true });
  let text = inhalt.replaceAll('$TICKET', ticket).replaceAll('$NR', ticket.split('-').at(-1));
  // Zweitmeinung trägt wie im echten Ablauf die Marke des Plans (pruefer.ts); ohne Plan oder bei leerem Inhalt unverändert.
  const zm = name.match(/^2-zweitmeinung(-\d+)?\.md$/);
  const planName = zm && `1-plan${zm[1] ?? ''}.md`;
  const planDatei = zm && join(ablage, planName);
  if (zm && text && !text.includes('plan-sha256') && (planName in (s.dateien ?? {}) || existsSync(planDatei))) {
    const planText = (s.dateien?.[planName] ?? readFileSync(planDatei, 'utf8')).replaceAll('$TICKET', ticket).replaceAll('$NR', ticket.split('-').at(-1));
    text += `\n<!-- plan-sha256: ${createHash('sha256').update(planText.trim()).digest('hex')} -->\n`;
  }
  writeFileSync(p, text);
}
// speicher: so viele MB belegen (gefüllt, also wirklich im RAM) und bis zum Ende halten.
if (s.speicher) globalThis.ballast = Buffer.alloc(s.speicher * 1e6, 1);
if (s.enkel) writeFileSync(join(ablage, 'enkel.pid'), String(spawn('sleep', ['60'], { stdio: 'ignore', detached: s.enkel === 'sitzung' }).pid));
if (s.schlaf) await schlafe(s.schlaf);
process.exit(s.exit ?? 0);
