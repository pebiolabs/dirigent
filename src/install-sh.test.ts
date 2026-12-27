// bin/install.sh mit nachgebauten Programmen: Der PATH enthält nur den Ordner der Attrappen und Verweise auf harmlose Systemprogramme.
// Kein echtes apt, sudo, npm oder nvm; HOME und Ziel unter mktemp. Das Terminal kommt von `script` (Pseudo-Terminal), das Skript wie bei
// `curl … | bash` aus einer Pipe.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SKRIPT = fileURLToPath(new URL('../bin/install.sh', import.meta.url));
const SYSTEM = ['bash', 'cat', 'chmod', 'dirname', 'git', 'id', 'mkdir', 'mv', 'rm', 'stat', 'uname'];
const system = (n: string) => execFileSync('/bin/sh', ['-c', `command -v ${n}`], { encoding: 'utf8' }).trim();

// ohne: Programme, die fehlen. alt: das Node im PATH ist zu alt.
function anlage(t: { after: (f: () => void) => void }, o: { ohne?: string[]; alt?: boolean } = {}) {
  const basis = mkdtempSync(join(tmpdir(), 'dirigent-install-sh-'));
  t.after(() => rmSync(basis, { recursive: true, force: true }));
  const [bin, home, quelle] = ['bin', 'home', 'quelle'].map((n) => join(basis, n));
  mkdirSync(bin);
  mkdirSync(home, { mode: 0o755 });
  chmodSync(home, 0o755);
  for (const n of SYSTEM) if (!o.ohne?.includes(n)) symlinkSync(system(n), join(bin, n));
  const attrappe = (n: string, rumpf = '') => { if (!o.ohne?.includes(n)) writeFileSync(join(bin, n), `#!/bin/bash\necho "${n} $*" >> "$LOG"\n${rumpf}\n`, { mode: 0o755 }); };
  const node = (alt: boolean) => `[ "$1" = -v ] && echo v24.0.0; [ "$1" = -e ] && exit ${alt ? 1 : 0}; exit \${NODE_RC:-0}`;
  for (const n of ['systemctl', 'gh', 'bwrap', 'setfacl', 'pnpm']) attrappe(n);
  attrappe('node', node(!!o.alt));
  attrappe('npm', `[ "$1" = prefix ] && echo "\${NPM_PREFIX:-$HOME/npm}"; [ "$1" = install ] && ln -s /bin/true ${bin}/pnpm; exit 0`.replace('ln -s', `${system('ln')} -s`));
  attrappe('sudo', '"$@"');
  // Statt des Installers von nvm: ein nvm.sh, das mit set -eu sofort scheitern würde.
  writeFileSync(join(basis, 'nvm-neu'), `nvm() { echo "nvm $*" >> "$LOG"; cat > ${bin}/node <<'E'\n#!/bin/bash\necho "node $*" >> "$LOG"\n${node(false)}\nE\nchmod 755 ${bin}/node; }\n: $GIBT_ES_NICHT\nfalse\n`);
  // Der Vorrat, aus dem das nachgebaute apt install die fehlenden Programme holt.
  const lager = join(basis, 'lager');
  mkdirSync(lager);
  symlinkSync(system('git'), join(lager, 'git'));
  for (const [n, rumpf] of [['gh', ''], ['bubblewrap', ''], ['acl', ''], ['libatomic1', 'echo libatomic.so.1'], ['curl', `echo 'cat ${basis}/nvm-neu > "$NVM_DIR/nvm.sh"'`]]) {
    writeFileSync(join(lager, n), `#!/bin/bash\n${n === 'curl' ? 'echo "curl $*" >> "$LOG"\n' : ''}${rumpf}\n`, { mode: 0o755 });
  }
  const programm: Record<string, string> = { bubblewrap: 'bwrap', acl: 'setfacl', libatomic1: 'ldconfig' };
  const hole = (paket: string) => `${paket}) ${system('mv')} ${lager}/${paket} ${bin}/${programm[paket] ?? paket} ;;`;
  attrappe('apt', `[ "$1" = install ] || exit 0; for p in "$@"; do case $p in ${['git', 'curl', 'gh', 'bubblewrap', 'acl', 'libatomic1'].map(hole).join(' ')} esac; done`);
  if (!o.ohne?.includes('curl')) symlinkSync(join(lager, 'curl'), join(bin, 'curl'));
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', '-C', quelle, ...a], { stdio: 'pipe' });
  mkdirSync(join(quelle, 'src'), { recursive: true });
  writeFileSync(join(quelle, 'src', 'main.ts'), '');
  git('init', '-q', '-b', 'main');
  git('add', '.');
  git('commit', '-q', '-m', 'x');
  const log = join(basis, 'log');
  writeFileSync(log, '');
  const env = { PATH: bin, HOME: home, LOG: log, LANG: 'de_DE.UTF-8', DIRIGENT_QUELLE: quelle, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' };
  return {
    basis, bin, home, quelle, ziel: join(home, 'dirigent'),
    log: () => readFileSync(log, 'utf8').split('\n').filter((z) => z && !/^(systemctl|ldconfig|node -[ev]|npm prefix)/.test(z)),
    lauf: (antworten = '', mehr: Record<string, string> = {}, skript = SKRIPT) => {
      const r = spawnSync(system('script'), ['-qec', `${system('cat')} ${skript} | ${system('bash')}`, '/dev/null'], { input: antworten, env: { ...env, ...mehr, SHELL: '/bin/sh' }, cwd: basis, encoding: 'utf8', timeout: 60_000 });
      return { code: r.status, aus: r.stdout.replaceAll('\r', '') };
    },
    ohneTerminal: () => spawnSync(system('setsid'), ['-w', system('bash')], { input: readFileSync(SKRIPT), env, cwd: basis, encoding: 'utf8', timeout: 60_000 }),
  };
}

test('install.sh: alles da → nur die Frage zum HOME, normaler Klon, Installer im Zielordner; zweiter Aufruf klont nicht neu', (t) => {
  const a = anlage(t);
  const r = a.lauf('j\n');
  assert.equal(r.code, 0, r.aus);
  assert.deepEqual(a.log(), ['node src/main.ts installieren']);
  assert.equal(statSync(a.home).mode & 0o777, 0o750);
  assert.match(r.aus, /Sessions laufen als eigener Linux-Benutzer[\s\S]*\$ chmod 0750 ~\nAusführen\? \[j\/N\]/); // Grund und Befehl vor der Frage
  assert.equal(execFileSync('git', ['-C', a.ziel, 'rev-parse', '--abbrev-ref', '--is-shallow-repository', 'HEAD'], { encoding: 'utf8' }).trim(), 'false\nmain');
  assert.deepEqual(readdirSync(a.home), ['dirigent']); // kein Rest von dirigent.neu.<pid>
  writeFileSync(join(a.ziel, 'WORKFLOW.md'), 'bleibt');
  const zwei = a.lauf('', { NODE_RC: '1' });
  assert.equal(zwei.code, 1, zwei.aus); // Exit-Code des Installers
  assert.match(zwei.aus, /ist schon da und bleibt, wie es ist/);
  assert.match(zwei.aus, /Noch nicht fertig\. Starte dieses Skript noch einmal.* in einem neuen Terminal auf: cd .*dirigent && node src\/main\.ts installieren/);
  assert.doesNotMatch(zwei.aus, /Ausführen\?/);
  assert.equal(readFileSync(join(a.ziel, 'WORKFLOW.md'), 'utf8'), 'bleibt');
});

test('install.sh: nichts da → Pakete, nvm mit Node 24 und pnpm, je nach Ja; nvm läuft ohne set -eu', (t) => {
  const a = anlage(t, { ohne: ['git', 'curl', 'gh', 'bwrap', 'setfacl', 'pnpm'], alt: true });
  const r = a.lauf('j\nj\nj\nn\n');
  assert.equal(r.code, 0, r.aus);
  const log = a.log();
  assert.equal(log[0], 'sudo apt update');
  assert.equal(log[1], 'apt update');
  assert.match(log[2], /^sudo apt install git curl gh bubblewrap acl( libatomic1)?$/);
  assert.match(log[4], /^curl -fsSL https:\/\/raw\.githubusercontent\.com\/nvm-sh\/nvm\/v[\d.]+\/install\.sh$/);
  assert.deepEqual(log.slice(5), ['nvm install 24', 'npm install -g --allow-scripts=pnpm pnpm', 'node src/main.ts installieren']);
  assert.equal(statSync(a.home).mode & 0o777, 0o755); // Nein zum HOME: bleibt, geht aber weiter
  assert.match(r.aus, /Öffne für weitere Befehle ein neues Terminal/);
  // Zweiter Aufruf aus demselben alten Terminal: nichts mehr zu tun außer der offenen HOME-Frage.
  const zwei = a.lauf('n\n');
  assert.equal(zwei.code, 0, zwei.aus);
  assert.deepEqual(a.log().slice(log.length), ['node src/main.ts installieren']);
});

test('install.sh: Nein, Enter oder Strg+D → Exit 1, nichts ausgeführt und kein Ordner; der Befehl steht da', (t) => {
  for (const antwort of ['n\n', '\n', '']) {
    const a = anlage(t, { ohne: ['gh', 'bwrap'] });
    const r = a.lauf(antwort);
    assert.equal(r.code, 1, r.aus);
    assert.match(r.aus, /\$ sudo apt update && sudo apt install gh bubblewrap\n/);
    assert.deepEqual([a.log(), readdirSync(a.home)], [[], []]);
  }
  const p = anlage(t, { ohne: ['pnpm'] });
  assert.equal(p.lauf('n\n').code, 1);
  assert.deepEqual([p.log(), readdirSync(p.home)], [[], []]);
});

test('install.sh: ohne apt nur die Paketnamen; Node reicht, aber npm-Ordner nicht beschreibbar und pnpm fehlt → nvm-Weg', (t) => {
  const a = anlage(t, { ohne: ['apt', 'gh', 'setfacl'] });
  const r = a.lauf();
  assert.equal(r.code, 1, r.aus);
  assert.match(r.aus, /Paketverwaltung deiner Distribution \(Namen wie bei Debian\): gh acl\./);
  assert.deepEqual(a.log(), []);
  const b = anlage(t, { ohne: ['pnpm'] });
  const rb = b.lauf('n\n', { NPM_PREFIX: '/proc/1' });
  assert.equal(rb.code, 1, rb.aus);
  assert.match(rb.aus, /Das hier geht über nvm[\s\S]*\$ curl -o- https:\/\/raw\.githubusercontent\.com\/nvm-sh[^\n]*\n {4}\$ nvm install 24/);
});

test('install.sh: kein Terminal → nur Anzeige, Exit 1, nichts angefasst', (t) => {
  const a = anlage(t);
  const r = a.ohneTerminal();
  assert.equal(r.status, 1, r.stdout + r.stderr);
  assert.match(r.stdout, /^Kein Terminal: Es wird nichts geändert\.[\s\S]*main\/bin\/install\.sh \| bash\n$/);
  assert.deepEqual([a.log(), readdirSync(a.home)], [[], []]);
});

test('install.sh: fremder Ordner, fremder Klon, Symlink oder Datei am Ziel → Abbruch vor jeder Installation, nichts überschrieben', (t) => {
  for (const art of ['ordner', 'leer', 'klon', 'symlink', 'datei']) {
    const a = anlage(t, { ohne: ['gh'] });
    if (art === 'datei') writeFileSync(a.ziel, 'x');
    else if (art === 'symlink') symlinkSync(a.quelle, a.ziel);
    else mkdirSync(join(a.ziel, art === 'leer' ? '' : 'src'), { recursive: true });
    if (art === 'klon') {
      writeFileSync(join(a.ziel, 'src', 'main.ts'), 'eigenes');
      execFileSync('git', ['-C', a.ziel, 'init', '-q']);
      execFileSync('git', ['-C', a.ziel, 'remote', 'add', 'origin', 'https://github.com/example/anderes.git']);
    }
    const vorher = art === 'datei' ? 'x' : readdirSync(a.ziel, { recursive: true }).join();
    const r = a.lauf();
    assert.equal(r.code, 1, `${art}: ${r.aus}`);
    assert.match(r.aus, /gibt es schon, und es ist kein Klon von .*nichts überschrieben/);
    assert.deepEqual(a.log(), [], art);
    assert.equal(art === 'datei' ? readFileSync(a.ziel, 'utf8') : readdirSync(a.ziel, { recursive: true }).join(), vorher);
  }
});

test('install.sh: dirigent ist schon anderswo eingerichtet → Abbruch vor jeder Installation, kein zweiter Klon', (t) => {
  const a = anlage(t, { ohne: ['gh'] });
  mkdirSync(join(a.home, '.local', 'bin'), { recursive: true });
  writeFileSync(join(a.home, '.local', 'bin', 'dirigent'), '');
  const r = a.lauf();
  assert.equal(r.code, 1, r.aus);
  assert.match(r.aus, /schon eingerichtet.*dirigent update/);
  assert.deepEqual([a.log(), existsSync(a.ziel)], [[], false]);
});

test('install.sh: gescheiterter Klon hinterlässt weder Zielordner noch Rest', (t) => {
  const a = anlage(t);
  const r = a.lauf('j\n', { DIRIGENT_QUELLE: join(a.basis, 'gibt-es-nicht') });
  assert.equal(r.code, 1, r.aus);
  assert.match(r.aus, /Klon ist gescheitert/);
  assert.deepEqual([a.log(), readdirSync(a.home)], [[], []]);
});

test('install.sh: abgeschnittenes Skript führt nichts aus, egal an welcher Zeile oder mitten in der letzten', (t) => {
  const a = anlage(t);
  const ganz = readFileSync(SKRIPT, 'utf8');
  const ende = ganz.trimEnd().length;
  const zeilen = [...ganz.matchAll(/\n/g)].map((m) => m.index).filter((i) => i < ende);
  // Jede zehnte Zeile und jede Stelle im Aufruf `haupt "$@"` bis vor das letzte Zeichen; „haupt“ allein ist schon der ganze Aufruf.
  const letzte = ganz.lastIndexOf('haupt "$@"');
  const stellen = [...zeilen.filter((_, i) => i % 10 === 0), letzte, letzte + 3, letzte + 4, letzte + 7];
  const kurz = join(a.basis, 'kurz.sh');
  for (const n of stellen) {
    writeFileSync(kurz, ganz.slice(0, n));
    const r = a.lauf('', {}, kurz);
    assert.deepEqual([a.log(), readdirSync(a.home)], [[], []], `Schnitt bei ${n}: ${r.aus}`);
    assert.doesNotMatch(r.aus, /1\/4/);
  }
  assert.ok(!existsSync(a.ziel));
});
