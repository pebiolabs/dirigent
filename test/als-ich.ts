// Tests des Wegs „als A“ ohne zweiten Benutzer: dieselbe Befehlszeile, die alsA baut, als der eigene Benutzer. Nur sudo und systemd-run fallen
// weg; env -i, Hülle (bwrap), Helfer und git laufen echt. Dazu eine Wegwerf-Welt: origin, Dienst-Repo, Spiegel, A's Bereich. Sie liegt unter
// /var/tmp, weil die Hülle /tmp verdeckt.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { appendFileSync, chmodSync, existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { dirname, join } from 'node:path';
import type { TestContext } from 'node:test';
import { fileURLToPath } from 'node:url';
import { bereich, laufAlsABytes, nodeVon, systemProgramm, type AlsAAufruf, type AWeg } from '../src/als-benutzer.ts';
import { aktualisiereSpiegel } from '../src/arbeitsplatz.ts';
import { pruefeWorkflowText, type Einstellungen } from '../src/config.ts';
import { WORKFLOW } from './konfig.ts';

export const HASH = '0123456789abcdef';
// /run/user/<uid von A> verdeckt die Hülle immer; hier gilt der eigene, und ohne ihn (CI ohne Benutzer-Sitzung) entfällt das tmpfs.
const meinRunUser = `/run/user/${process.getuid?.()}`;
const mitMeinemRunUser = (args: string[]) => args.flatMap((x, i) => (/^\/run\/user\/\d+$/.test(x) ? (existsSync(meinRunUser) ? [meinRunUser] : [])
  : x === '--tmpfs' && /^\/run\/user\/\d+$/.test(args[i + 1] ?? '') && !existsSync(meinRunUser) ? [] : [x]));
export const alsIch: AWeg = {
  lauf: (a, max, timeout, sammle) => {
    const i = a.args.indexOf('/usr/bin/env');
    const j = a.args.indexOf(systemProgramm('systemd-run'));
    assert.ok(a.args[0] === '-n' && i > 0);
    // Rechteprobe (dienst-repo.ts): der eigene Benutzer könnte das Dienst-Repo beschreiben, A nicht.
    if (a.args.at(-3) === '/usr/bin/test' && a.args.at(-2) === '-w') return Promise.reject(Object.assign(new Error('nicht beschreibbar'), { code: 1, fehler: '' }));
    const args = j < 0 ? a.args.slice(i + 1) : [...a.args.slice(i + 1, j), ...a.args.slice(a.args.includes('--', j) ? a.args.indexOf('--', j) + 1 : -1)];
    return laufAlsABytes({ ...a, befehl: '/usr/bin/env', args: mitMeinemRunUser(args) } as unknown as AlsAAufruf, max, timeout, sammle);
  },
  stoppe: async () => '',
};

export const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-C', cwd, ...args], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'],
  env: { PATH: process.env.PATH, GIT_CONFIG_NOSYSTEM: '1', GIT_CONFIG_GLOBAL: '/dev/null', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' } });
export const commit = (wt: string, datei: string, inhalt: string | Buffer = `${datei}\n`) => {
  writeFileSync(join(wt, datei), inhalt);
  git(wt, 'add', '-A');
  git(wt, 'commit', '-q', '-m', datei);
  return git(wt, 'rev-parse', 'HEAD').trim();
};

export const einstellungen = (w: string, nutzer: string) => ({
  ...pruefeWorkflowText(WORKFLOW).e, isolation: 'streng', als_benutzer: nutzer, agent_bereich: join(w, 'bereich'), worktrees: join(w, 'wt'), repo: join(w, 'repo'),
}) as Einstellungen;
// origin (bare) und Dienst-Repo mit origin/main; gibt die Basis-SHA zurück.
export function dienstRepo(e: Einstellungen) {
  mkdirSync(e.repo, { recursive: true });
  git(e.repo, 'init', '-q', '-b', 'main');
  git(e.repo, 'init', '-q', '--bare', '-b', 'main', join(dirname(e.repo), 'origin.git'));
  git(e.repo, 'remote', 'add', 'origin', join(dirname(e.repo), 'origin.git'));
  writeFileSync(join(e.repo, '.gitignore'), '*.log\n');
  writeFileSync(join(e.repo, 'datei.txt'), 'eins\n');
  writeFileSync(join(e.repo, 'alt name.txt'), 'bleibt gleich\n'.repeat(20));
  git(e.repo, 'add', '-A');
  return basisWeiter(e, 'start');
}
// Ein Commit mehr auf main, gepusht: origin und origin/main im Dienst-Repo stehen darauf, der Spiegel noch nicht.
export function basisWeiter(e: Einstellungen, name: string) {
  appendFileSync(join(e.repo, 'basis.txt'), `${name}\n`);
  git(e.repo, 'add', '-A');
  git(e.repo, 'commit', '-q', '-m', name);
  git(e.repo, 'push', '-q', 'origin', 'HEAD:main');
  return git(e.repo, 'rev-parse', 'HEAD').trim();
}
export async function welt(t: TestContext) {
  const w = mkdtempSync('/var/tmp/dirigent-klon-');
  t.after(() => rmSync(w, { recursive: true, force: true }));
  chmodSync(w, 0o755);
  const e = { ...einstellungen(w, userInfo().username), testdb: undefined, testdb_ab: undefined, aufbau: 'echo aufbau >> "$PWD.ablage/aufbau"' } as Einstellungen;
  const { agent, code } = bereich(e);
  for (const d of [agent, join(code, HASH), dirname(nodeVon(e))]) mkdirSync(d, { recursive: true });
  chmodSync(e.agent_bereich!, 0o755); // unabhängig von der umask (pruefeSpiegel)
  symlinkSync(HASH, join(code, 'aktuell'));
  symlinkSync(fileURLToPath(new URL('../src', import.meta.url)), join(code, HASH, 'src'));
  symlinkSync(process.execPath, nodeVon(e));
  writeFileSync(join(agent, '.gitconfig'), '[user]\n\tname = sitzung\n\temail = sitzung@example.invalid\n');
  const basis = dienstRepo(e);
  await aktualisiereSpiegel(e);
  return { w, e, agent, basis };
}
