import { test } from 'node:test';
import assert from 'node:assert/strict';
import { deploymentArgs, deploymentEintraege, deployZiele, gruenerEintrag, laufEintraege, nachMergeAus, passendeZiele, zielVorschlag, type Eintrag } from './staging.ts';

// m, m1 enthalten den Merge, a nicht. Zahlen sind Minuten.
const x = (id: string, sha: string, ende: number | null, ergebnis: Eintrag['ergebnis'] = 'gruen', dispatch = false): Eintrag => ({ id, sha, start: (ende ?? 100) - 1, ende, ergebnis, stand: '', dispatch, actions: false, url: '' });
const gruen = (...l: Eintrag[]) => gruenerEintrag(l, (s) => s.startsWith('m'))?.id;

test('Grün-Regel: nur ein erfolgreicher Eintrag mit dem Merge, den nichts stört', () => {
  assert.equal(gruen(), undefined);
  assert.equal(gruen(x('1', 'm', 5)), '1');
  assert.equal(gruen(x('1', 'm1', 5), x('0', 'a', 4)), '1');
  for (const e of ['rot', 'sonst'] as const) assert.equal(gruen(x('1', 'm', 5, e)), undefined, e);
  assert.equal(gruen(x('1', 'm', null)), undefined);
  assert.equal(gruen(x('1', 'm', 5, 'gruen', true)), undefined, 'Hand-Dispatch zählt nicht');
  assert.equal(gruen(x('1', 'a', 5)), undefined);
  // Ohne den Merge und später zu Ende, gleich zu Ende oder offen: stört, egal mit welchem Ergebnis.
  for (const e of ['gruen', 'rot', 'sonst'] as const) for (const ende of [6, 5, null]) assert.equal(gruen(x('1', 'm', 5), x('2', 'a', ende, e)), undefined, `${e} ${ende}`);
  // Hand-Dispatch stört auch auf dem Merge selbst; danach hebt ein neuerer Lauf mit dem Merge die Störung auf.
  assert.equal(gruen(x('1', 'm', 5), x('2', 'm', 6, 'rot', true)), undefined);
  assert.equal(gruen(x('3', 'm1', 7), x('2', 'm', 6, 'rot', true), x('1', 'm', 5)), '3');
  // Neuere Einträge mit dem Merge stören nie, auch rot oder offen.
  assert.equal(gruen(x('3', 'm1', null), x('2', 'm', 6, 'rot'), x('1', 'm', 5)), '1');
});

test('Läufe und Deployments in einer Form: neueste zuerst nach Start, skipped und INACTIVE weg, unlesbare Zeit gilt als offen, nur schlichte https-Links', () => {
  const l = (o: object) => ({ databaseId: 1, headSha: 's', event: 'push', status: 'completed', conclusion: 'success', startedAt: '2026-01-01T10:00:00Z', updatedAt: '2026-01-01T10:05:00Z', url: 'https://github.com/o/r/actions/runs/1', ...o });
  const r = laufEintraege(JSON.stringify([l({}), l({ databaseId: 2, conclusion: 'skipped' }), l({ databaseId: 3, startedAt: '2026-01-01T11:00:00Z', conclusion: 'timed_out', url: 'javascript:x' }), l({ databaseId: 4, startedAt: '', updatedAt: 'x' }), l({ databaseId: 5, status: 'queued', conclusion: '', startedAt: '2026-01-01T12:00:00Z', event: 'workflow_dispatch' })]));
  assert.deepEqual(r.map((e) => [e.id, e.ergebnis, e.ende === null, e.stand, e.dispatch, e.url !== '']), [['5', 'sonst', true, 'queued', true, true], ['3', 'sonst', false, 'timed_out', false, false], ['1', 'gruen', false, 'success', false, true], ['4', 'gruen', true, 'success', false, true]]);
  const d = (databaseId: number, state: string | null, logUrl: string | null = null) => ({ databaseId, commitOid: 's', createdAt: `2026-01-01T10:0${databaseId}:00Z`, latestStatus: state && { state, createdAt: '2026-01-01T11:00:00Z', logUrl, environmentUrl: 'https://e.example.com/a' } });
  const e = deploymentEintraege(JSON.stringify({ data: { repository: { deployments: { nodes: [d(1, 'SUCCESS', 'https://github.com/o/r/actions/runs/5/job/6'), d(2, 'FAILURE'), d(3, 'ERROR', 'https://x.y/`a`'), d(4, 'INACTIVE'), d(5, null), d(6, 'WAITING')] } } } }));
  assert.deepEqual(e.map((y) => [y.id, y.ergebnis, y.ende === null, y.stand, y.actions, y.url]), [['6', 'sonst', true, 'waiting', false, 'https://e.example.com/a'], ['5', 'sonst', true, 'pending', false, ''], ['3', 'rot', false, 'error', false, 'https://e.example.com/a'], ['2', 'rot', false, 'failure', false, 'https://e.example.com/a'], ['1', 'gruen', false, 'success', true, 'https://github.com/o/r/actions/runs/5/job/6']]);
  assert.throws(() => deploymentEintraege('{"data":{"repository":null}}'));
});

test('Ziele: Name der Umgebung nur als GraphQL-Variable; Umgebungen von Actions, mit Steuerzeichen und dynamische Workflows fehlen im Vorschlag; gh-Fehler wirft', async () => {
  const boese = 'x") { evil } #';
  const args = deploymentArgs(boese);
  assert.deepEqual(args.filter((a) => a.includes('evil')), [`umgebung=${boese}`]);
  assert.equal(args[args.indexOf(`umgebung=${boese}`) - 1], '-f');
  const z = await deployZiele(async (a) => (a.includes('graphql') ? '["Production",true,"https://a.vercel.app"]\n["ohne Link",true,null]\n["staging",true,"https://github.com/o/r/actions/runs/1/job/2"]\n["neu",false,null]\n["b\\u001b[31m",true,null]\n'
    : '".github/workflows/Release.yaml"\n".github/workflows/ci.yml"\n".github/workflows/-x.yml"\n"dynamic/pages/deploy.yml"\n'));
  assert.deepEqual(z, { workflows: ['Release.yaml', 'ci.yml'], umgebungen: [{ name: 'Production', actions: false }, { name: 'ohne Link', actions: false }, { name: 'staging', actions: true }, { name: 'neu', actions: null }], vorschlag: null });
  assert.deepEqual(passendeZiele(z), ['workflow:Release.yaml', 'umgebung:Production', 'umgebung:ohne Link']);
  // Vorschlag: genau ein passendes Ziel, Preview zählt nicht.
  const u = (...namen: string[]) => namen.map((name) => ({ name, actions: false }));
  assert.deepEqual([[[], []], [['ci.yml'], []], [['ci.yml', 'deploy.yml'], []], [[], u('Preview', 'Production')], [[], u('Preview')], [['deploy.yml'], u('Production')]].map(([workflows, umgebungen]) => zielVorschlag({ workflows, umgebungen } as Parameters<typeof zielVorschlag>[0])),
    [null, null, 'workflow:deploy.yml', 'umgebung:Production', null, null]);
  await assert.rejects(deployZiele(async (a) => { if (a.includes('graphql')) throw new Error('HTTP 403'); return ''; }), /403/);
  assert.deepEqual([nachMergeAus('fertig'), nachMergeAus('workflow:a.yml'), nachMergeAus('umgebung:a:b'), nachMergeAus('workflow:a'), nachMergeAus(undefined)], [null, { workflow: 'a.yml' }, { umgebung: 'a:b' }, undefined, undefined]);
});
