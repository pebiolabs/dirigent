import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync, mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { brauche } from '../test/brauche.ts';
import { hatProgramm } from './pruefer.ts';

// init im echten Pseudo-Terminal (script aus util-linux). Die übrigen Tests ersetzen `fragen` und sehen Fehler am Terminal nicht: Zwei
// readline auf stdin brachen den Installer nach der Klon-Frage ab.
const DIR = fileURLToPath(new URL('..', import.meta.url));
const FRAGEN: [string, string][] = [['Tracker: ', 'github'], ['GitHub-Repo der Issues', 'o/r'], ['Ordner für den Klon', ''], ['Klonen? ', 'j'], ['Basiszweig', ''], ['Ordner für Worktrees', ''],
  ['Befehl für Abhängigkeiten', ''], ['Port der Status-Seite', ''], ['Auswahl (1-4)', ''], ['Eigener Linux-Benutzer', ''], ['Prüfbefehl vor jeder Übernahme', '']];

// strgC: Text, bei dessen Erscheinen Strg+C statt einer Antwort kommt.
async function imTerminal(strgC?: string) {
  const heim = mkdtempSync(join(tmpdir(), 'dirigent-terminal-'));
  const ziel = join(heim, 'WORKFLOW.md');
  const probe = join(heim, 'probe.ts');
  writeFileSync(probe, `import { execFileSync } from 'node:child_process';
import { mkdirSync } from 'node:fs';
const { initCli } = await import(${JSON.stringify(join(DIR, 'src/init.ts'))});
const { echtFragen } = await import(${JSON.stringify(join(DIR, 'src/installieren.ts'))});
const code = await initCli([${JSON.stringify(ziel)}, '--sprache', 'de'], {
  dirigentDir: ${JSON.stringify(DIR)}, standardZiel: '', ausInstaller: true, home: ${JSON.stringify(heim)}, cwd: '/', portFrei: async () => 'frei', repos: () => [], host: () => ({ hostRamGb: 64, kerne: 8 }),
  github: async () => { console.log('PRUEFE'); await new Promise((r) => setTimeout(r, ${strgC === 'PRUEFE' ? 20_000 : 10})); return 'main'; },
  klone: async (_r: string, p: string) => {
    try { await echtFragen('Klonen? [J/n] '); } catch { return false; }
    mkdirSync(p, { recursive: true }); execFileSync('git', ['-C', p, 'init', '-q']); return true;
  },
});
console.log('ENDE ' + code);
process.exit(code);
`);
  const kind = spawn('script', ['-qec', `'${process.execPath}' '${probe}'`, '/dev/null'], { stdio: ['pipe', 'pipe', 'ignore'], env: { ...process.env, TERM: 'dumb' } });
  const offen = [...FRAGEN];
  let aus = '', ab = 0;
  kind.stdout.setEncoding('utf8').on('data', (d: string) => {
    aus += d;
    if (strgC && aus.indexOf(strgC, ab) >= 0) { ab = aus.length; kind.stdin.write('\x03'); return; }
    if (offen.length && aus.indexOf(offen[0][0], ab) >= 0) { ab = aus.length; kind.stdin.write(`${offen.shift()![1]}\r`); }
  });
  const frist = setTimeout(() => kind.kill('SIGKILL'), 15_000);
  const code = await new Promise<number | null>((ok) => kind.on('close', ok));
  clearTimeout(frist);
  return { aus, code, offen: offen.length, geschrieben: existsSync(ziel) };
}
const skip = brauche('script (util-linux) fehlt', hatProgramm('script'));

test('init im Terminal: nach der Klon-Frage geht der Dialog weiter bis zur WORKFLOW.md', { skip }, async () => {
  const r = await imTerminal();
  assert.deepEqual([r.code, r.offen, r.geschrieben], [0, 0, true], r.aus);
  assert.doesNotMatch(r.aus, /unsettled/);
});
for (const wo of ['Basiszweig', 'Klonen? ', 'PRUEFE']) test(`init im Terminal: Strg+C bei „${wo.trim()}“ endet sofort, nichts geschrieben`, { skip }, async () => {
  const r = await imTerminal(wo);
  assert.equal(r.geschrieben, false, r.aus);
  assert.ok(r.code !== 0 && r.code !== null, `${r.code}\n${r.aus}`); // null: erst die Frist hat beendet
});
