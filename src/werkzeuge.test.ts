import { test } from 'node:test';
import assert from 'node:assert/strict';
import { werkzeugVersionen } from './doctor.ts';
import { pruefeWorkflowText } from './config.ts';
import { bewerte, WERKZEUGE } from './werkzeuge.ts';
import { WORKFLOW } from '../test/konfig.ts';

test('bewerte: echte Ausgabeformen je Werkzeug; gleich und älter ok, neuer neutral, unter dem Minimum zu_alt, ohne Version unbekannt', () => {
  for (const [w, aus] of Object.entries({ claude: '2.1.358 (Claude Code)', codex: 'codex-cli 0.180.0', agy: '1.6.7\n', gh: 'gh version 2.101.0 (2026-09-15)\nhttps://github.com/cli/cli/releases/tag/v2.101.0', git: 'git version 2.53.0', bwrap: 'bubblewrap 0.11.1' })) {
    assert.deepEqual(bewerte(w, aus), { name: w, version: WERKZEUGE[w].geprueft, geprueft: WERKZEUGE[w].geprueft, stand: 'ok' });
  }
  for (const [w, v, stand] of [['claude', '2.1.294', 'zu_alt'], ['claude', '2.0.999', 'zu_alt'], ['claude', '1.9.400', 'zu_alt'], ['claude', '2.1.295', 'ok'], ['claude', '2.2.0', 'neuer'], ['claude', '3.0.0', 'neuer'],
    ['git', '2.17.9', 'zu_alt'], ['git', '2.18.0', 'ok'], ['git', '2.100', 'neuer'], ['gh', '2.45.0', 'ok'], ['gh', '2.101.0.1', 'neuer'], ['agy', 'unbekannt', 'unbekannt'], ['agy', '', 'unbekannt']] as const) assert.equal(bewerte(w, v).stand, stand, `${w} ${v}`);
});

test('werkzeugVersionen: nur genutzte Werkzeuge, je Installation (Dienst bzw. Session-Benutzer) einmal; Fehler → unbekannt, nie ein Abbruch', async () => {
  const gefragt: string[] = [];
  const von = { dienst: async (w: string) => { gefragt.push(w); if (w === 'gh') throw new Error('hängt'); return '9.9'; }, a: async (w: string) => { gefragt.push(`A:${w}`); if (w === 'codex') throw new Error('Exit 1'); return '9.9'; } };
  const { e } = pruefeWorkflowText(WORKFLOW);
  const ohne = await werkzeugVersionen(e, von);
  assert.deepEqual(gefragt, ['claude', 'codex', 'agy', 'gh', 'git', 'bwrap']);
  assert.deepEqual(ohne.find((x) => x.name === 'gh'), { name: 'gh', version: null, geprueft: WERKZEUGE.gh.geprueft, stand: 'unbekannt' });
  assert.ok(ohne.every((x) => x.session_benutzer === undefined));
  gefragt.length = 0;
  const mit = await werkzeugVersionen({ ...e, als_benutzer: 'nobody' }, von);
  assert.deepEqual(gefragt.sort(), ['A:agy', 'A:claude', 'A:codex', 'A:git', 'bwrap', 'gh', 'git']);
  assert.deepEqual(mit.filter((x) => x.session_benutzer).map((x) => [x.name, x.stand]), [['claude', 'neuer'], ['codex', 'unbekannt'], ['agy', 'neuer'], ['git', 'neuer']]);
});

test('werkzeugVersionen: echte Abfrage (git)', async () => {
  const { e } = pruefeWorkflowText(WORKFLOW);
  const git = (await werkzeugVersionen(e)).find((x) => x.name === 'git')!;
  assert.match(git.version ?? '', /^2\.\d+/);
});
