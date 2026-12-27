import { test } from 'node:test';
import assert from 'node:assert/strict';
import { TAETIGKEITEN, taetigkeitVon } from './taetigkeit.ts';

test('Bash: Befehl → Tätigkeit, der aussagekräftigste Teilbefehl zählt', () => {
  for (const [befehl, soll] of [
    ['pnpm test', 'tests'], ['cd app && pnpm --filter web run test:unit 2>&1 | tail -20', 'tests'], ['CI=1 timeout 300 npx vitest run', 'tests'],
    ["node --test 'src/**/*.test.ts'", 'tests'], ['git status; go test ./...', 'tests'], ['pnpm turbo run test', 'tests'],
    ['pnpm check', 'pruefung'], ['npx tsc --noEmit', 'pruefung'], ['pnpm -C app lint', 'pruefung'],
    ['npm run build', 'bauen'], ['docker compose build', 'bauen'], ['pnpm install --frozen-lockfile', 'installieren'], ['npm ci', 'installieren'],
    ['git commit -m "pnpm test ist grün"', 'git'], ['git log | head', 'git'], ['gh pr view 1', 'github'], ['psql -c "select 1"', 'datenbank'],
    ['cat > a.txt <<EOF\npnpm test\nEOF', 'schreibt'], ['rg foo | head', 'sucht'], ['sed -n 1,5p a.ts', 'liest'], ['curl -s http://localhost/', 'web'],
    ['test -f a.txt', 'befehl'], ['./skript.sh', 'befehl'], ['', 'befehl'],
  ] as const) assert.equal(taetigkeitVon('Bash', { command: befehl }), soll, befehl);
});

test('andere Werkzeuge, unbekannte Namen und kaputte Eingaben: immer ein Listenwert, nie ein Wurf, nie Text aus der Eingabe', () => {
  assert.deepEqual(['Read', 'Grep', 'Edit', 'WebFetch', 'Agent', 'mcp__x__y', 'toString', '__proto__'].map((n) => taetigkeitVon(n, {})),
    ['liest', 'sucht', 'schreibt', 'web', 'subagent', 'werkzeug', 'werkzeug', 'werkzeug']);
  const geheim = `gh${'p'}_${'a1'.repeat(18)}`; // erst zur Laufzeit zusammengesetzt
  const wirft = { get command() { throw new Error(geheim); } };
  for (const name of ['Bash', 'Read', geheim, null, undefined, 7, {}, []]) {
    for (const input of [null, undefined, 7, 'x', [], {}, { command: null }, { command: { command: geheim } }, { command: `TOKEN=${geheim} ./x ${geheim}` }, { command: 'a '.repeat(1e6) }, wirft]) {
      assert.ok(TAETIGKEITEN.includes(taetigkeitVon(name, input)));
    }
  }
});
