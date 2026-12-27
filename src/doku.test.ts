// Doku-Verweise: jeder Verweis der Form <Datei> „Abschnitt“ (auch mit "…") in Code, Skripten und Vorlagen nennt eine vorhandene Überschrift,
// und jeder relative Link samt Anker in den Markdown-Dateien zeigt auf Vorhandenes.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { NVM_VERSION } from './installieren.ts';

const WURZEL = dirname(dirname(fileURLToPath(import.meta.url)));
const lies = (p: string) => readFileSync(join(WURZEL, p), 'utf8');
const ueberschriften = (p: string) => [...lies(p).replace(/^\s*```[\s\S]*?^\s*```/gm, '').matchAll(/^#{1,6} (.+)$/gm)].map((m) => m[1].trim());
// Anker wie auf GitHub. ponytail: doppelte Überschriften (-1, -2) kennt das nicht; es gibt keine.
const anker = (t: string) => t.toLowerCase().replace(/[^\p{L}\p{N}\s_-]/gu, '').replace(/\s/g, '-');
const dateien = [
  ...readdirSync(WURZEL).filter((f) => f.endsWith('.md') && f !== 'WORKFLOW.md'), // WORKFLOW.md: eigene Konfiguration des Betreibers
  ...['src', 'bin', 'test', 'docs', 'plugin', '.github', 'youtrack-workflow'].flatMap((d) =>
    readdirSync(join(WURZEL, d), { recursive: true, withFileTypes: true }).filter((x) => x.isFile() && /\.(ts|js|mjs|sh|py|md|json|ya?ml)$/.test(x.name)).map((x) => join(x.parentPath, x.name).slice(WURZEL.length + 1))),
].filter((f) => f !== 'src/doku.test.ts');

test('Verweise auf Abschnitte der Doku nennen vorhandene Überschriften', () => {
  let n = 0;
  for (const f of dateien) {
    // \\ weg: Muster in Tests schreiben „README\.de\.md“.
    for (const [ganz, ziel, abschnitt] of lies(f).replaceAll('\\', '').matchAll(/(README(?:\.de)?\.md|docs\/referenz\.de\.md|README) [„"]([^“"\n]+)[“"]/g)) {
      n++;
      assert.notEqual(ziel, 'README', `${f}: „${ganz}“ ohne Datei (README.md, README.de.md oder docs/referenz.de.md)`);
      assert.ok(ueberschriften(ziel).includes(abschnitt), `${f}: ${ganz} gibt es nicht`);
    }
  }
  assert.ok(n > 20, `nur ${n} Verweise gefunden`);
});

test('relative Links und Anker in den Markdown-Dateien zeigen auf Vorhandenes', () => {
  for (const f of dateien.filter((x) => x.endsWith('.md') && !x.startsWith('test/'))) {
    for (const [, ziel] of lies(f).matchAll(/\]\(([^)\s]+)\)/g)) {
      if (/^[a-z]+:/i.test(ziel)) continue;
      const [pfad, a] = ziel.split('#');
      const p = pfad ? resolve(WURZEL, dirname(f), pfad) : join(WURZEL, f);
      assert.ok(existsSync(p), `${f}: ${ziel} fehlt`);
      if (a) assert.ok(ueberschriften(p.slice(WURZEL.length + 1)).map(anker).includes(decodeURIComponent(a)), `${f}: Anker ${ziel} fehlt`);
    }
  }
});

test('README.md, README.de.md und bin/install.sh nennen dieselbe nvm-Version wie der Installer', () => {
  for (const f of ['README.md', 'README.de.md', 'bin/install.sh']) {
    const versionen = [...lies(f).matchAll(/nvm-sh\/nvm\/(v[\d.]+)\/|^ *local nvm_version=(v\S+)/gm)].map((m) => m[1] ?? m[2]);
    assert.deepEqual([...new Set(versionen)], [NVM_VERSION], f);
  }
});
