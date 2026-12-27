import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bereichVon, ladeZonen, LISTE_MAX, prueflisten, zonenAus } from './stoppzonen.ts';

const CHEF = readFileSync(fileURLToPath(new URL('../test/chef.toml', import.meta.url)), 'utf8');
const zonen = zonenAus(CHEF, 'ops/chef.toml');

test('Pfade aus der chef.toml-Fixture', () => {
  const fall = (pfad: string, frei: string[], erwartet: string | null) => assert.equal(bereichVon(pfad, zonen, frei), erwartet, pfad);
  fall('apps/web/src/lib/stores/consent.svelte.ts', [], 'dsgvo');
  fall('apps/web/src/lib/stores/consent.svelte.ts', ['dsgvo'], null);
  fall('apps/web/src/routes/(public)/produkte/checkout/+page.svelte', [], 'zahlung');
  fall('apps/api/.env.local', [], 'env');
  fall('apps/api/.env.local', ['env'], 'env');
  fall('apps/api/.env.example', [], 'env');
  fall('apps/api/.env.example', ['zahlung'], 'env');
  fall('apps/api/.env.example', ['env'], null);
  fall('.env.example', ['env'], null);
  fall('apps/api/.env.example.local', ['env'], 'env');
  fall('apps/api/.env', ['env'], 'env');
  fall('.github/workflows/deploy-prod.yml', [], 'deploy-workflow');
  fall('.github/workflows/deploy-prod.yml', ['prod', 'ci', 'dirigent-fest', 'deploy-workflow'], 'deploy-workflow');
  fall('.github/workflows/deploy-staging.yml', ['prod', 'ci'], 'deploy-workflow');
  fall('.github/workflows/x.yml', [], 'ci');
  fall('.github/workflows/x.yml', ['ci'], null);
  fall('.github/workflows/x.yml', ['dirigent-fest'], 'ci');
  // .yaml genauso wie .yml: Deploy fest gesperrt (auch mit allen Freigaben), andere Workflows mit FREIGABE: ci.
  const alle = [...zonen.map((z) => z.bereich), 'deploy-workflow'];
  for (const datei of ['deploy-prod.yaml', 'deploy-staging.yaml', 'deploy-prod.yml']) {
    fall(`.github/workflows/${datei}`, [], 'deploy-workflow');
    fall(`.github/workflows/${datei}`, alle, 'deploy-workflow');
  }
  fall('.github/workflows/x.yaml', [], 'ci');
  fall('.github/workflows/x.yaml', ['ci'], null);
  fall('.claude/settings.json', ['ci', 'dirigent-fest'], 'dirigent-fest');
  fall('ops/chef.toml', ['ci', 'dirigent-fest'], 'dirigent-fest');
  fall('infra/x.yml', [], 'prod');
  fall('infra/x.yml', ['prod'], null);
  fall('infra/x.yml', ['ci'], 'prod');
  fall('docker-compose.prod.yml', ['prod'], null);
  fall('apps/web/src/hooks.server.ts', [], null);
  fall('packages/db/src/schema/users.ts', [], 'db');
  fall('packages/db/.versteckt/x.sql', [], 'db');
  fall('.env', [], 'env');
  fall('ops/chef.toml', [], 'dirigent-fest');
});

test('nur Stufe mensch (oder stoppzonen_stufe), Fehler ohne Muster oder ohne Bereich dieser Stufe', () => {
  assert.deepEqual(zonenAus('[regeln]\na = "auto"\nb = "mensch"\n[bereiche]\na = ["x/**"]\nb = ["y/**"]', 'z.toml').map((z) => z.bereich), ['env', 'dirigent-fest', 'deploy-workflow', 'ci', 'b']);
  assert.throws(() => zonenAus('[regeln]\na = "auto"\n[bereiche]\na = ["x/**"]', 'z.toml'), /z\.toml: kein Bereich/);
  assert.throws(() => zonenAus('[regeln]\nb = "mensch"\n[bereiche]', 'z.toml'), /keine Muster/);
  assert.deepEqual(zonenAus('[regeln]\na = "mensch"\nb = "chefin"\n[bereiche]\na = ["x/**"]\nb = ["y/**"]', 'z.toml', 'chefin').map((z) => z.bereich).at(-1), 'b');
});

test('prueflisten: getroffene Listen mit ihren Pfaden, unabhängig von der Stufe; ohne Tabelle null; Fehler mit Grund', () => {
  const mit = (l: string) => `${CHEF}\n[prueflisten]\n${l}`;
  assert.equal(prueflisten(CHEF, 'z.toml', ['packages/db/a.sql']), null);
  assert.deepEqual(prueflisten(mit(''), 'z.toml', ['packages/db/a.sql']), []);
  const zwei = mit('db = "Down-Migration?"\nui = "Kontrast?"'); // ui hat Stufe auto, ist also keine Stoppzone
  assert.deepEqual(prueflisten(zwei, 'z.toml', ['a.ts', 'packages/db/.x/a.sql', 'packages/db/b.sql']), [{ bereich: 'db', text: 'Down-Migration?', pfade: ['packages/db/.x/a.sql', 'packages/db/b.sql'] }]);
  assert.deepEqual(prueflisten(zwei, 'z.toml', ['apps/web/static/x.css', 'packages/db/b.sql'])!.map((l) => l.bereich), ['db', 'ui']);
  assert.deepEqual(prueflisten(zwei, 'z.toml', ['README.md']), []);
  // Fehler zählen auch, wenn der PR den Bereich nicht berührt.
  for (const [l, grund] of [['db = ""', /z\.toml: \[prueflisten\] db: Text fehlt/], ['db = 5', /Text fehlt/], ['gibtsnicht = "x"', /gibtsnicht: keine Muster/], ['constructor = "x"', /keine Muster/],
    [`db = "${'ä'.repeat(LISTE_MAX / 2 + 1)}"`, /länger als 4096 Bytes/]] as const) assert.throws(() => prueflisten(mit(l), 'z.toml', []), grund, l.slice(0, 40));
  assert.throws(() => prueflisten('prueflisten = "x"', 'z.toml', []), /ist keine Tabelle/);
  assert.equal(prueflisten(mit(`db = "${'x'.repeat(LISTE_MAX)}"`), 'z.toml', ['packages/db/a'])?.length, 1);
});

test('ladeZonen wirft ohne Repo', () => {
  assert.throws(() => ladeZonen(mkdtempSync(join(tmpdir(), 'dirigent-')), 'main', 'ops/chef.toml'));
});

test('stoppzonen_datei: aus origin/<basis_zweig>, Datei selbst fest; ohne Schlüssel nur feste Zonen, auch ohne Repo', () => {
  const nurFest = ladeZonen(mkdtempSync(join(tmpdir(), 'dirigent-')), 'main');
  assert.deepEqual(nurFest.map((z) => z.bereich), ['env', 'dirigent-fest', 'deploy-workflow', 'ci']);
  assert.equal(bereichVon('ops/chef.toml', nurFest, []), null);
  assert.equal(bereichVon('.claude/x', nurFest, []), 'dirigent-fest');
  const repo = mkdtempSync(join(tmpdir(), 'dirigent-'));
  const git = (...a: string[]) => execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@t', ...a], { stdio: 'pipe' });
  mkdirSync(join(repo, 'regeln'));
  writeFileSync(join(repo, 'regeln/zonen.toml'), CHEF);
  git('init', '-q', '-b', 'entwicklung');
  git('remote', 'add', 'origin', repo);
  git('add', '.');
  git('commit', '-qm', 'x');
  git('fetch', '-q', 'origin');
  const z = ladeZonen(repo, 'entwicklung', 'regeln/zonen.toml');
  assert.equal(bereichVon('regeln/zonen.toml', z, ['dirigent-fest']), 'dirigent-fest');
  assert.equal(bereichVon('ops/chef.toml', z, []), null);
  assert.equal(bereichVon('packages/db/src/schema/u.ts', z, []), 'db');
  assert.throws(() => ladeZonen(repo, 'main', 'regeln/zonen.toml'));
  assert.throws(() => ladeZonen(repo, 'entwicklung', 'fehlt.toml'));
});

test('Tabelle [stoppzonen]: feste Bereiche plus eigene; ohne Tabelle dieselben Zonen wie zuvor', () => {
  const fest = ladeZonen('/gibt-es-nicht', 'main');
  assert.deepEqual(fest.map((z) => z.bereich), ['env', 'dirigent-fest', 'deploy-workflow', 'ci']);
  assert.deepEqual(ladeZonen('/gibt-es-nicht', 'main', undefined, undefined, {}), fest);
  const mit = ladeZonen('/gibt-es-nicht', 'main', undefined, undefined, { datenbank: ['db/**', '**/*.sql'], alles: ['**'] });
  assert.deepEqual(mit, [...fest, { bereich: 'datenbank', muster: ['db/**', '**/*.sql'], fest: false }, { bereich: 'alles', muster: ['**'], fest: false }]);
  assert.equal(bereichVon('db/a.sql', mit, []), 'datenbank');
  assert.equal(bereichVon('db/a.sql', mit, ['datenbank']), 'alles');
  assert.equal(bereichVon('.claude/x', mit, ['datenbank', 'alles', 'dirigent-fest']), 'dirigent-fest'); // eigene Bereiche öffnen nie einen festen
});
