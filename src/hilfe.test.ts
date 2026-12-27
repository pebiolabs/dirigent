import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { cpSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { hilfe } from './hilfe.ts';

const SRC = fileURLToPath(new URL('.', import.meta.url));

// Alle Aufrufe ohne YOUTRACK_TOKEN: Ein Dienststart endet damit immer vor Sperre und Port. „Kein Argument“ läuft auf einer Kopie in einem
// Wegwerf-Ordner, damit nie die WORKFLOW.md dieses Checkouts gilt.
test('main.ts: --help/-h/help → Hilfe, Exit 0; fehlender Pfad → Hilfe mit Pfad, Exit 1; ohne Argument, mit vorhandenem Pfad, demo und schluessel-link wie bisher', (t) => {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-hilfe-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  cpSync(SRC, join(d, 'src'), { recursive: true });
  const lauf = (args: string[], lang = 'de_DE.UTF-8') => spawnSync(process.execPath, [join(d, 'src/main.ts'), ...args], { cwd: d, env: { PATH: process.env.PATH, HOME: d, LANG: lang }, encoding: 'utf8', timeout: 30_000 });
  for (const a of ['--help', '-h', 'help']) {
    const r = lauf([a]);
    assert.deepEqual([r.status, r.stdout, r.stderr], [0, `${hilfe('de')}\n`, ''], a);
  }
  assert.equal(lauf(['--help'], 'C').stdout, `${hilfe('en')}\n`);
  for (const a of [join(d, 'fehlt.md'), 'instalieren', '--gibt-es-nicht']) {
    const r = lauf([a]);
    assert.deepEqual([r.status, r.stdout], [1, '']);
    assert.equal(r.stderr, `Weder ein Befehl noch eine vorhandene Datei: ${a}\n\n${hilfe('de')}\n`);
  }
  assert.match(lauf(['fehlt.md'], 'C').stderr, /^Neither a command nor an existing file: fehlt\.md\n/);

  const start = 'YOUTRACK_TOKEN fehlt in der Umgebung (siehe ~/.config/dirigent/env).\n';
  const wf = join(d, 'eigene.md');
  writeFileSync(wf, '---\n---\n');
  for (const a of [[], [wf], ['eigene.md']]) {
    const r = lauf(a);
    assert.deepEqual([r.status, r.stdout, r.stderr], [1, '', start], a.join(' '));
  }
  // Unterbefehle vor der Pfadprüfung: aus dem Checkout (die Kopie hat kein node_modules).
  const echt = (...args: string[]) => spawnSync(process.execPath, [join(SRC, 'main.ts'), ...args], { cwd: d, env: { PATH: process.env.PATH, HOME: d, LANG: 'de' }, encoding: 'utf8', timeout: 30_000 });
  for (const args of [['demo', 'ok', '--ordner', join(d, 'keine-demo')], ['schluessel-link', join(d, 'fehlt.md')]]) {
    const r = echt(...args);
    assert.notEqual(r.status, 0, r.stdout);
    assert.ok(r.stderr && !r.stderr.includes('Weder ein Befehl') && !r.stderr.includes('YOUTRACK_TOKEN'), r.stderr);
  }
});

test('Hilfe nennt jeden Unterbefehl aus main.ts (de/en) und zuerst dirigent installieren', () => {
  const befehle = [...readFileSync(join(SRC, 'main.ts'), 'utf8').matchAll(/process\.argv\[2\] === '([\w-]+)'/g)].map((m) => m[1]);
  assert.ok(befehle.length >= 10, befehle.join());
  for (const s of ['de', 'en']) for (const b of befehle) assert.match(hilfe(s), new RegExp(`^  ${b}\\b`, 'm'), b);
  assert.match(hilfe('de'), /^Zuerst: dirigent installieren/m);
  assert.match(hilfe('en'), /^First: dirigent installieren/m);
});
