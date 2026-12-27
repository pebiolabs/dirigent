// Auszug eines Commits für das Code-Review: byte-genau, ohne Filter und Attribute, ohne Links; präparierte Bäume und Grenzen. Echtes git.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { AuszugFehler, GRENZEN, legeAuszug, leseBaum } from './auszug.ts';
import { TEXTE } from './texte.ts';

const T = TEXTE.de;
function welt(t: TestContext) {
  const d = realpathSync(mkdtempSync(join(tmpdir(), 'dirigent-auszug-')));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const repo = join(d, 'repo');
  const roh = (args: string[], input?: string | Buffer) => {
    const r = spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { input });
    assert.equal(r.status, 0, `git ${args.join(' ')}: ${r.stderr}`);
    return r.stdout;
  };
  const g = (...args: string[]) => roh(args).toString().trim();
  mkdirSync(repo);
  g('init', '-q', '-b', 'main');
  const datei = (n: string, inhalt: string | Buffer) => { mkdirSync(dirname(join(repo, n)), { recursive: true }); writeFileSync(join(repo, n), inhalt); };
  const blob = () => roh(['hash-object', '-w', '--stdin'], 'x\n').toString().trim();
  const baum = (...e: [string, string | Buffer, string][]) => roh(['hash-object', '-t', 'tree', '-w', '--literally', '--stdin'],
    Buffer.concat(e.flatMap(([modus, name, id]) => [Buffer.from(`${modus} `), Buffer.from(name), Buffer.from([0]), Buffer.from(id, 'hex')]))).toString().trim();
  return { d, repo, g, roh, datei, blob, baum, ziel: join(d, 'export', 'PROJ-1.auszug') };
}

test('Auszug: Bytes wie im Commit, kein Filter läuft, Rechte unabhängig von der umask; Symlinks und Submodule nur genannt; Rest vorher weg', async (t) => {
  const w = welt(t);
  w.datei('basis.txt', 'ok\n');
  w.g('add', '-A');
  w.g('commit', '-q', '-m', 'basis');
  const basis = w.g('rev-parse', 'HEAD');
  w.datei('.gitattributes', '*.txt filter=x\n*.bat text eol=crlf\nutf.csv text working-tree-encoding=UTF-16\ngeheim.md export-ignore -diff\n');
  const utf = Buffer.from('\ufeffa;b\n', 'utf16le');
  for (const [n, i] of [['a.txt', 'inhalt\n'], ['neu.bat', 'echo\n'], ['utf.csv', utf], ['geheim.md', 'da\n'], ['leer', ''], ['bin/tief/lauf.sh', '#!/bin/sh\n']] as const) w.datei(n, i);
  w.datei('gross.bin', Buffer.alloc(300_000, 7));
  chmodSync(join(w.repo, 'bin/tief/lauf.sh'), 0o755);
  symlinkSync('/etc/hostname', join(w.repo, 'link'));
  w.g('add', '-A');
  w.g('update-index', '--add', '--cacheinfo', `160000,${basis},sub`);
  w.g('commit', '-q', '-m', 'x');
  const sha = w.g('rev-parse', 'HEAD');
  // Ausführbarer Filter in der Konfiguration des Dienst-Repos; Gegenprobe: ein Checkout ruft ihn auf.
  const marke = join(w.d, 'FILTER');
  writeFileSync(join(w.d, 'filter.sh'), `#!/bin/sh\necho lief >> '${marke}'\necho GEFILTERT\n`, { mode: 0o755 });
  for (const k of ['smudge', 'clean']) w.g('config', `filter.x.${k}`, join(w.d, 'filter.sh'));
  mkdirSync(join(w.ziel, 'rest'), { recursive: true });
  const alt = process.umask(0o077);
  let ausgelassen: string[];
  try { ausgelassen = await legeAuszug(w.repo, sha, w.ziel, T); } finally { process.umask(alt); }
  assert.equal(existsSync(marke), false, 'Filter lief');
  assert.deepEqual(readdirSync(w.ziel).sort(), ['.gitattributes', 'a.txt', 'basis.txt', 'bin', 'geheim.md', 'gross.bin', 'leer', 'neu.bat', 'utf.csv']);
  for (const n of ['a.txt', 'neu.bat', 'utf.csv', 'geheim.md', 'leer', 'gross.bin', 'bin/tief/lauf.sh']) assert.ok(readFileSync(join(w.ziel, n)).equals(w.roh(['cat-file', 'blob', `${sha}:${n}`])), n);
  assert.deepEqual(['', 'bin', 'bin/tief', 'a.txt', 'bin/tief/lauf.sh'].map((n) => (statSync(join(w.ziel, n)).mode & 0o777).toString(8)), ['755', '755', '755', '644', '755']);
  assert.deepEqual(ausgelassen, [`"sub": Submodule ${basis}`, '"link": Symlink → "/etc/hostname"']);
  w.g('checkout', '-q', '-f', sha, '--', 'a.txt');
  rmSync(join(w.repo, 'a.txt'));
  w.g('checkout', '-q', '--', 'a.txt');
  assert.ok(existsSync(marke), 'Gegenprobe: beim Checkout läuft der Filter');
});

test('Auszug: ersetzte Objekte im Dienst-Repo zählen nicht', async (t) => {
  const w = welt(t);
  w.datei('a.txt', 'echt\n');
  w.g('add', '-A');
  w.g('commit', '-q', '-m', 'a');
  const sha = w.g('rev-parse', 'HEAD');
  w.g('replace', w.g('rev-parse', 'HEAD:a.txt'), w.blob());
  await legeAuszug(w.repo, sha, w.ziel, T);
  assert.equal(readFileSync(join(w.ziel, 'a.txt'), 'utf8'), 'echt\n');
});

test('Auszug: unzulässige Pfade und doppelte Namen → Fehler, nichts bleibt liegen; gültige Sonderfälle gehen', async (t) => {
  const w = welt(t);
  const x = w.blob();
  const unter = w.baum(['100644', 'x', x]);
  const faelle: [string, string, RegExp][] = [
    ['..', w.baum(['40000', '..', unter]), /unzulässiger Pfad "\.\.\/x"/],
    ['.', w.baum(['40000', '.', unter]), /unzulässiger Pfad/],
    ['.GIT', w.baum(['40000', '.GIT', unter]), /unzulässiger Pfad "\.GIT\/x"/],
    ['absolut', w.baum(['100644', join(w.d, 'aussen'), x]), /unzulässiger Pfad/],
    ['Datei und Ordner', w.baum(['100644', 'a', x], ['40000', 'a', unter]), /Name doppelt vergeben: "a\/x"/],
    ['doppelt', w.baum(['100644', 'a', x], ['100644', 'a', x]), /Name doppelt vergeben: "a"/],
  ];
  for (const [name, sha, muster] of faelle) {
    await assert.rejects(legeAuszug(w.repo, sha, w.ziel, T), (err: Error) => err instanceof AuszugFehler && muster.test(err.message) && !err.message.includes(w.ziel), name);
    assert.deepEqual([existsSync(w.ziel), existsSync(join(w.d, 'aussen'))], [false, false], name);
  }
  assert.deepEqual(await legeAuszug(w.repo, w.baum(['100644', 'README', x], ['100644', Buffer.from([0x66, 0xff]), x], ['100644', 'readme', x]), w.ziel, T), []);
  assert.equal(readdirSync(w.ziel).length, 3);
  // Links über der Anzeigegrenze: nur gezählt.
  const viele = await legeAuszug(w.repo, w.baum(...Array.from({ length: 103 }, (_, i): [string, string, string] => ['120000', `l${String(i).padStart(3, '0')}`, x])), w.ziel, T);
  assert.deepEqual([viele.length, viele.at(-1)], [101, '… +3']);
});

test('Auszug: Grenzen für Anzahl, Summe, Datei und Zeit; unbekannter Commit; kaputte Liste', async (t) => {
  const w = welt(t);
  for (const n of ['a', 'b', 'c']) w.datei(n, 'x'.repeat(1000));
  w.g('add', '-A');
  w.g('commit', '-q', '-m', 'x');
  const sha = w.g('rev-parse', 'HEAD');
  for (const [x, text] of [[{ dateien: 2 }, T.auszugAnzahl(2)], [{ summe: 2_000 }, T.auszugSumme(0.002)], [{ datei: 999 }, T.auszugDatei('"a"', 0.000999)], [{ ms: 1 }, T.auszugZeit(0.001)]] as const) {
    await assert.rejects(legeAuszug(w.repo, sha, w.ziel, T, { ...GRENZEN, ...x }), (err: Error) => err instanceof AuszugFehler && err.message === text, text);
    assert.equal(existsSync(w.ziel), false, text);
  }
  assert.deepEqual(await legeAuszug(w.repo, sha, w.ziel, T, { ...GRENZEN, dateien: 3, summe: 3_000, datei: 1_000 }), []);
  await assert.rejects(legeAuszug(w.repo, '0'.repeat(40), w.ziel, T), AuszugFehler);
  assert.equal(existsSync(w.ziel), false);
  for (const roh of ['müll', '100644 blob abc 3\ta\0', `100644 blob ${'a'.repeat(40)} 3\ta`]) assert.throws(() => leseBaum(Buffer.from(roh), T), AuszugFehler);
});

// Ersatz-git vorn im PATH: ls-tree läuft echt, cat-file spielt den genannten Fall. gestartet: Datei entsteht, sobald cat-file anläuft.
function mitErsatz(t: TestContext, d: string, catFile: string, nachBaum = '') {
  const echt = spawnSync('sh', ['-c', 'command -v git'], { encoding: 'utf8' }).stdout.trim();
  mkdirSync(join(d, 'bin'), { recursive: true });
  writeFileSync(join(d, 'bin/git'), `#!/bin/sh\necht='${echt}'\nif [ "$1" = cat-file ]; then echo $$ > '${d}/gestartet'\n${catFile}\nelse "$echt" "$@"; r=$?\n${nachBaum}\nexit $r; fi\n`, { mode: 0o755 });
  const alt = process.env.PATH;
  process.env.PATH = `${join(d, 'bin')}:${alt}`;
  t.after(() => { process.env.PATH = alt; });
  return { gestartet: join(d, 'gestartet') };
}
const lebt = (datei: string) => { try { process.kill(Number(readFileSync(datei, 'utf8')), 0); return true; } catch { return false; } };

test('Auszug: Antwort von cat-file wird vollständig geprüft (missing, verkürzt, Schlusszeichen, Überhang, Exit); Gegenprobe echt', async (t) => {
  for (const [name, catFile, geht] of [
    ['echt', 'exec "$echt" "$@"', true],
    ['missing', 'while read id; do echo "$id missing"; done', false],
    ['nichts', 'cat >/dev/null', false],
    ['verkürzt', 'read id; printf "%s blob 5\\nech" "$id"; cat >/dev/null', false],
    ['ohne Schlusszeichen', 'read id; printf "%s blob 5\\necht\\n" "$id"; cat >/dev/null', false],
    ['falsches Schlusszeichen', 'read id; printf "%s blob 5\\necht\\nX" "$id"; cat >/dev/null', false],
    ['anderes Objekt', 'read id; printf "%040d blob 5\\necht\\n\\n" 0; cat >/dev/null', false],
    ['Überhang', '"$echt" "$@"; echo mehr', false],
    ['Exit 3', '"$echt" "$@"; exit 3', false],
  ] as [string, string, boolean][]) {
    await t.test(name, async (t) => {
      const w = welt(t);
      w.datei('a.txt', 'echt\n');
      w.g('add', '-A');
      w.g('commit', '-q', '-m', 'x');
      const sha = w.g('rev-parse', 'HEAD');
      mitErsatz(t, w.d, catFile);
      if (geht) assert.deepEqual(await legeAuszug(w.repo, sha, w.ziel, T), []);
      else await assert.rejects(legeAuszug(w.repo, sha, w.ziel, T), (err: Error) => err instanceof AuszugFehler && err.message === 'cat-file');
      assert.equal(existsSync(w.ziel), geht);
    });
  }
});

test('Auszug: Zeitgrenze während der Symlinks, nach dem letzten Objekt und vor cat-file → Fehler, Ziel weg, kein Kind bleibt', async (t) => {
  const bereite = (t: TestContext) => {
    const w = welt(t);
    w.datei('a.txt', 'echt\n');
    symlinkSync('ziel', join(w.repo, 'link'));
    w.g('add', '-A');
    w.g('commit', '-q', '-m', 'x');
    return { ...w, sha: w.g('rev-parse', 'HEAD'), link: w.g('rev-parse', 'HEAD:link') };
  };
  const zeit = (err: Error) => err instanceof AuszugFehler && err.message === T.auszugZeit(0.7);
  const grenzen = { ...GRENZEN, ms: 700 };
  await t.test('während der Symlinks', async (t) => {
    const w = bereite(t);
    const x = mitErsatz(t, w.d, `while read id; do [ "$id" = ${w.link} ] && exec sleep 20; echo "$id" | "$echt" cat-file --batch; done`);
    const start = Date.now();
    await assert.rejects(legeAuszug(w.repo, w.sha, w.ziel, T, grenzen), zeit);
    assert.ok(Date.now() - start < 5_000);
    await new Promise((ok) => setTimeout(ok, 100));
    assert.deepEqual([existsSync(w.ziel), existsSync(x.gestartet), lebt(x.gestartet)], [false, true, false]);
  });
  await t.test('nach dem letzten Objekt, cat-file endet nicht', async (t) => {
    const w = bereite(t);
    const x = mitErsatz(t, w.d, '"$echt" "$@"; exec sleep 20');
    await assert.rejects(legeAuszug(w.repo, w.sha, w.ziel, T, grenzen), zeit);
    await new Promise((ok) => setTimeout(ok, 100));
    assert.deepEqual([existsSync(w.ziel), lebt(x.gestartet)], [false, false]);
  });
  await t.test('schon vor cat-file abgelaufen', async (t) => {
    const w = bereite(t);
    const x = mitErsatz(t, w.d, 'exec "$echt" "$@"', `: > '${w.d}/baum'`);
    const echt = Date.now;
    t.mock.method(Date, 'now', () => echt() + (existsSync(join(w.d, 'baum')) ? 60_000 : 0)); // die Zeit springt, sobald ls-tree fertig ist
    await assert.rejects(legeAuszug(w.repo, w.sha, w.ziel, T, grenzen), zeit);
    assert.deepEqual([existsSync(join(w.d, 'baum')), existsSync(x.gestartet), existsSync(w.ziel)], [true, false, false]);
  });
});
