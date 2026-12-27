import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { ladeWorkflow } from './config.ts';
import { browserAufruf, oeffnenCli, type OeffnenDeps } from './oeffnen.ts';
import { schluesselPfad, stelleSchluesselSicher } from './schluessel.ts';

const WF = fileURLToPath(new URL('../test/init-youtrack.de.md', import.meta.url));
const ADRESSE = `http://127.0.0.1:${ladeWorkflow(WF).e.port}/`;

async function lauf(args: string[] = [], deps: Partial<OeffnenDeps> = {}) {
  const gestartet: string[][] = [];
  const gemeldet: string[] = [];
  const code = await oeffnenCli(args, {
    standardWorkflow: WF, env: { PATH: '/nonexistent', LANG: 'de_DE.UTF-8' }, antwortet: async () => true, standardbrowser: () => 'firefox.desktop',
    bildschirm: () => true, starte: async (a) => { gestartet.push(a); }, melde: (s) => gemeldet.push(s), ...deps,
  });
  return { code, gestartet, gemeldet };
}

test('browserAufruf: Chromium-Browser als Fenster (--app), auch Snap; alles andere und fehlende Programme über xdg-open', () => {
  const alle = (n: string) => `/bin/${n}`;
  assert.deepEqual(browserAufruf('brave-browser.desktop', ADRESSE, alle), ['/bin/brave-browser', `--app=${ADRESSE}`]);
  assert.deepEqual(browserAufruf('google-chrome.desktop', ADRESSE, (n) => (n === 'google-chrome-stable' ? alle(n) : undefined)), ['/bin/google-chrome-stable', `--app=${ADRESSE}`]);
  assert.deepEqual(browserAufruf('chromium_chromium.desktop', ADRESSE, () => '/snap/bin/chromium'), ['/snap/bin/chromium', `--app=${ADRESSE}`]);
  for (const b of ['firefox.desktop', 'com.brave.Browser.desktop', '', 'constructor', '__proto__']) assert.deepEqual(browserAufruf(b, ADRESSE, alle), ['xdg-open', ADRESSE], b);
  assert.deepEqual(browserAufruf('vivaldi-stable.desktop', ADRESSE, () => undefined), ['xdg-open', ADRESSE]);
});

test('oeffnen: öffnet genau die nackte Adresse, der Schlüssel steht nie in den Argumenten', async (t) => {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-oeffnen-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const wf = join(d, 'WORKFLOW.md');
  const { e, roh } = { ...ladeWorkflow(WF), roh: (await import('node:fs')).readFileSync(WF, 'utf8') };
  writeFileSync(wf, roh.replaceAll(e.worktrees, join(d, 'wt')));
  const s = stelleSchluesselSicher(schluesselPfad(ladeWorkflow(wf).e.worktrees));
  assert.ok(schluesselPfad(ladeWorkflow(wf).e.worktrees).startsWith(d));
  const r = await lauf([wf]);
  assert.deepEqual([r.code, r.gestartet, r.gemeldet], [0, [['xdg-open', ADRESSE]], []]);
  assert.ok(!JSON.stringify(r).includes(s));
});

test('oeffnen: Dienst aus → Meldung mit dem Startbefehl, kein Browser und kein Start; ohne Bildschirm und ohne Browser steht die Adresse da', async () => {
  const aus = await lauf([], { antwortet: async () => false });
  assert.deepEqual([aus.code, aus.gestartet], [1, []]);
  assert.match(aus.gemeldet.join(), /antwortet kein dirigent\. Starten: systemctl --user start dirigent$/);
  const ohne = await lauf([], { bildschirm: () => false });
  assert.deepEqual([ohne.code, ohne.gestartet], [1, []]);
  assert.ok(ohne.gemeldet.join().includes(ADRESSE));
  const kaputt = await lauf([], { starte: async () => { throw new Error('ENOENT'); } });
  assert.equal(kaputt.code, 1);
  assert.ok(kaputt.gemeldet.join().includes(ADRESSE));
  for (const args of [['a', 'b'], ['--x']]) assert.match((await lauf(args)).gemeldet.join(), /^Aufruf: dirigent oeffnen/);
  assert.equal((await lauf(['/nonexistent/WORKFLOW.md'])).code, 1);
});

test('oeffnen: nur ein dirigent unter der Adresse zählt; fehlt das Programm wirklich, Exit 1', async (t) => {
  let antwort = '{"etwas":"anderes"}';
  const srv = createServer((_q, r) => void r.end(antwort));
  await new Promise<void>((ok) => srv.listen(0, '127.0.0.1', ok));
  t.after(() => srv.close());
  const d = mkdtempSync(join(tmpdir(), 'dirigent-oeffnen-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const wf = join(d, 'WORKFLOW.md');
  const port = (srv.address() as AddressInfo).port;
  writeFileSync(wf, (await import('node:fs')).readFileSync(WF, 'utf8').replace(/^port\s*=.*$/m, `port = ${port}`));
  assert.equal(ladeWorkflow(wf).e.port, port);
  assert.match((await lauf([wf], { antwortet: undefined })).gemeldet.join(), /antwortet kein dirigent/);
  antwort = '{"dirigent":{}}';
  assert.equal((await lauf([wf], { antwortet: undefined })).code, 0);
});
