import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { erzeugeWorkflow } from './init.ts';
import { installierenCli, zustandAusShow, type InstallierenDeps } from './installieren.ts';

// Alles unter mktemp: eigenes HOME, eigener dirigent-Ordner mit Kopie der Unit-Vorlage. Kein echter systemctl-, pnpm- oder init-Aufruf.
const VORLAGE = fileURLToPath(new URL('../dirigent.service.example', import.meta.url));
const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const NODE = '/opt/node/bin/node';
const YT_WORKFLOW = fileURLToPath(new URL('../test/init-youtrack.de.md', import.meta.url));
const WERKZEUGE: Record<string, string> = {
  git: '/usr/bin/git', pnpm: '/opt/pnpm/pnpm', claude: '/opt/werkzeuge/claude', gh: '/opt/werkzeuge/gh', bwrap: '/usr/bin/bwrap', 'systemd-run': '/usr/bin/systemd-run',
  setfacl: '/usr/bin/setfacl', getfacl: '/usr/bin/getfacl', curl: '/usr/bin/curl',
};

function anlage(o: { name?: string; ohneModule?: boolean; workflow?: string } = {}) {
  const basis = mkdtempSync(join(tmpdir(), 'dirigent-inst-'));
  const home = join(basis, 'home');
  const dir = join(basis, o.name ?? 'dirigent');
  mkdirSync(home);
  mkdirSync(dir);
  copyFileSync(VORLAGE, join(dir, 'dirigent.service.example'));
  if (!o.ohneModule) mkdirSync(join(dir, 'node_modules'));
  if (o.workflow !== undefined) writeFileSync(join(dir, 'WORKFLOW.md'), o.workflow);
  return {
    basis, home, dir,
    wrapper: join(home, '.local', 'bin', 'dirigent'), unit: join(home, '.config', 'systemd', 'user', 'dirigent.service'), token: join(home, '.config', 'dirigent', 'env'),
  };
}
type Anlage = ReturnType<typeof anlage>;

async function lauf(a: Anlage, args: string[] = [], deps: Partial<InstallierenDeps> = {}) {
  const zeilen: string[] = [];
  const aufrufe: string[] = [];
  const code = await installierenCli(args, {
    dirigentDir: a.dir, home: a.home, execPath: NODE, nodeVersion: '22.18.0', uid: process.getuid!(), gid: process.getgid!(), istTty: true,
    env: { PATH: '/usr/bin:/bin', LANG: 'de_DE.UTF-8' },
    finde: (n) => WERKZEUGE[n],
    ausfuehren: (b, x) => { aufrufe.push([b, ...x].join(' ')); },
    // Schreibt wie init eine gültige WORKFLOW.md (feste YouTrack-Erwartung), damit der Abschluss je Tracker greift.
    init: async (x) => { aufrufe.push(['init', ...x].join(' ')); copyFileSync(YT_WORKFLOW, join(a.dir, 'WORKFLOW.md')); return 0; },
    doctor: async () => { aufrufe.push('doctor'); return { ok: false, zeilen: ['✗ YOUTRACK_TOKEN: fehlt'] }; },
    ausgabe: (s) => zeilen.push(s),
    // Nie das echte systemctl oder Terminal: Aufruf ohne Injektion lässt den Test scheitern.
    dienstZustand: () => { throw new Error('dienstZustand nicht injiziert'); },
    // Sprachfrage (nur ohne --sprache und ohne sprache in WORKFLOW.md): Enter = Vorgabe aus LANG; jede andere Frage muss injiziert sein.
    fragen: async (f) => { if (/^Sprache \/ Language/.test(f)) return ''; throw new Error(`fragen nicht injiziert: ${f}`); },
    interaktiv: async (b, x) => { throw new Error(`interaktiv nicht injiziert: ${[b, ...x].join(' ')}`); },
    gh: { angemeldet: () => true, helfer: () => true },
    pruefeZiel: () => undefined,
    legeCode: () => { aufrufe.push('legeCodeAb'); return undefined; },
    linger: () => true,
    sysctl: () => null,
    bwrapProfil: () => false,
    osRelease: () => 'ID=ubuntu\nID_LIKE=debian\n',
    angebot: async () => { throw new Error('angebot nicht injiziert'); },
    ...deps,
  });
  return { code, aus: zeilen.join('\n'), aufrufe };
}
const inhalt = (p: string) => readFileSync(p, 'utf8');
// Exit-Code mit Pflicht-Erwartung: geführt (Terminal, ohne --antworten) und doctor rot → 1 mit „Weiter mit … Schritt 5“ (Codex Runde 1);
// anzeigen (kein Terminal oder --antworten) oder doctor grün → 0.
const durch = (r: { code: number; aus: string }, erwartet: 0 | 1) => {
  assert.equal(r.code, erwartet, r.aus);
  if (erwartet === 1) assert.match(r.aus, /\((setzt bei Schritt|resumes at step) 5( fort)?\)$/);
};
const modus = (p: string) => statSync(p).mode & 0o777;
const leer = (home: string) => readdirSync(home).length === 0;
const RELOAD = 'systemctl --user daemon-reload';

test('installieren: frisches HOME → Befehl, Unit, Token-Datei mit Modi, echter Ordner und node, daemon-reload, dann init', async () => {
  const a = anlage();
  const r = await lauf(a);
  durch(r, 1);
  assert.equal(modus(a.wrapper), 0o755);
  assert.equal(modus(a.unit), 0o644);
  assert.equal(modus(a.token), 0o600);
  assert.equal(modus(join(a.home, '.config', 'dirigent')), 0o700);
  // Neutral: nur ein Kommentar (bei GitHub braucht es keinen Token; der Tracker steht erst nach init fest).
  assert.match(inhalt(a.token), /^# YOUTRACK_TOKEN=…  nur bei \[tracker\] typ = "youtrack" nötig/);
  assert.doesNotMatch(inhalt(a.token), /^[^#]/m);
  assert.equal(inhalt(a.wrapper).split('\n')[2], `exec '${NODE}' '${a.dir}/src/main.ts' "$@"`);
  const u = inhalt(a.unit).split('\n');
  assert.ok(u.includes(`WorkingDirectory=${a.dir}`));
  assert.ok(u.includes(`ExecStart="${NODE}" src/main.ts`));
  // Bisheriger direkter Stop der Dienst-Scopes unverändert zuerst, stoppe-scopes (Scopes von als_benutzer) dahinter.
  assert.deepEqual(u.filter((z) => z.startsWith('ExecStopPost=')), ['ExecStopPost=-/usr/bin/systemctl --user stop dirigent-*.scope', `ExecStopPost=-"${NODE}" src/main.ts stoppe-scopes`]);
  // Ordner der gefundenen Werkzeuge in fester Reihenfolge (node, pnpm, claude, gh, git, bwrap, …), ohne Doppelte, dann die Vorlage.
  assert.ok(u.includes(`Environment="PATH=/opt/node/bin:/opt/pnpm:/opt/werkzeuge:/usr/bin:${a.home}/.local/bin:/usr/local/bin:/bin"`));
  assert.doesNotMatch(inhalt(a.unit), /%h\/dirigent/);
  // Alles andere bleibt wie in der Vorlage (erste ExecStopPost-Zeile, EnvironmentFile, Restart …).
  const ohne = (z: string[]) => z.filter((x) => !/^(#|WorkingDirectory=|ExecStart=|ExecStopPost=.*stoppe-scopes$|Environment=)/.test(x));
  assert.deepEqual(ohne(u), ohne(inhalt(VORLAGE).split('\n')));
  assert.deepEqual(r.aufrufe, ['systemctl --user show-environment', RELOAD, 'init --sprache de', 'doctor']); // doctor genau einmal (Schritt 5)
  assert.match(r.aus, /Ziel-Projekt/);
  assert.match(r.aus, /noch nicht bereit/);
  assert.match(r.aus, /\( set -a; \. ~\/\.config\/dirigent\/env; set \+a; '.*\/\.local\/bin\/dirigent' doctor \)/);
  assert.match(r.aus, /Prüfer-Anmeldung \(einmal.*'.*\/\.local\/bin\/dirigent' pruefer-login codex/); // ohne als_benutzer, Prüfer codex konfiguriert
  assert.match(r.aus, /Erst wenn doctor grün ist/);
  assert.match(r.aus, /liegt nicht in deinem PATH/);
  assert.ok(r.aus.indexOf('Prüfen mit') < r.aus.indexOf('enable --now dirigent')); // Start erst nach der Prüfung genannt
});

test('installieren: zweiter Lauf ändert nichts und meldet „schon vorhanden“', async () => {
  const a = anlage({ workflow: 'bleibt\n' });
  durch(await lauf(a), 1);
  const vorher = [a.wrapper, a.unit, a.token].map((p) => [inhalt(p), statSync(p).mtimeMs]);
  const r = await lauf(a);
  durch(r, 1);
  assert.deepEqual([a.wrapper, a.unit, a.token].map((p) => [inhalt(p), statSync(p).mtimeMs]), vorher);
  assert.equal(r.aus.match(/✓ .*schon vorhanden\)/g)?.length, 3); // erledigt = ✓
  assert.deepEqual(r.aufrufe, ['systemctl --user show-environment', RELOAD, 'doctor']); // kein init; Reload wird wiederholt (holt einen gescheiterten nach)
  assert.equal(inhalt(join(a.dir, 'WORKFLOW.md')), 'bleibt\n');
});

test('installieren: vorhandene Token-Datei bleibt bytegleich (auch mit --force), Inhalt nie in der Ausgabe; Typ und Rechte gemeldet', async () => {
  const a = anlage({ workflow: 'x\n' });
  mkdirSync(join(a.home, '.config', 'dirigent'), { recursive: true, mode: 0o700 });
  writeFileSync(a.token, 'YOUTRACK_TOKEN=platzhalter-inhalt\n', { mode: 0o600 });
  const mtime = statSync(a.token).mtimeMs;
  for (const args of [[], ['--force']]) {
    const r = await lauf(a, args);
    durch(r, 1);
    assert.equal(inhalt(a.token), 'YOUTRACK_TOKEN=platzhalter-inhalt\n');
    assert.equal(statSync(a.token).mtimeMs, mtime);
    assert.doesNotMatch(r.aus, /platzhalter-inhalt/);
  }
  chmodSync(a.token, 0o644);
  const r = await lauf(a);
  assert.match(r.aus, /für andere lesbar: chmod 600/);
  assert.equal(modus(a.token), 0o644);
  const b = anlage({ workflow: 'x\n' });
  mkdirSync(join(b.home, '.config', 'dirigent'), { recursive: true });
  symlinkSync(join(b.basis, 'irgendwo'), b.token);
  const rb = await lauf(b);
  durch(rb, 1);
  assert.match(rb.aus, /keine reguläre Datei; bitte prüfen/);
});

test('installieren: abweichender Stand (anderes Node) bleibt ohne --force, --force ersetzt Befehl und Unit', async () => {
  const a = anlage({ workflow: 'x\n' });
  await lauf(a);
  const vorher = [inhalt(a.wrapper), inhalt(a.unit)];
  const neu = { execPath: '/opt/node-neu/bin/node' };
  const r1 = await lauf(a, [], neu);
  durch(r1, 1);
  assert.deepEqual([inhalt(a.wrapper), inhalt(a.unit)], vorher);
  assert.equal(r1.aus.match(/weicht ab \(--force ersetzt\)/g)?.length, 2);
  assert.ok(!r1.aufrufe.includes(RELOAD));
  const r2 = await lauf(a, ['--force'], neu);
  durch(r2, 1);
  assert.match(inhalt(a.wrapper), /exec '\/opt\/node-neu\/bin\/node' /);
  assert.ok(inhalt(a.unit).includes('ExecStart="/opt/node-neu/bin/node" src/main.ts'));
  assert.match(inhalt(a.unit), /PATH=\/opt\/node-neu\/bin:/);
  assert.equal(modus(a.wrapper), 0o755);
  assert.equal(modus(a.unit), 0o644);
  assert.equal(r2.aus.match(/\(ersetzt\)/g)?.length, 2);
  assert.ok(r2.aufrufe.includes(RELOAD));
});

test('installieren: Symlink am Ziel → Exit 1, auch mit --force, nichts geschrieben', async () => {
  for (const args of [[], ['--force']]) {
    const a = anlage({ workflow: 'x\n' });
    mkdirSync(join(a.home, '.config', 'systemd', 'user'), { recursive: true });
    symlinkSync(join(a.basis, 'ziel'), a.unit);
    const r = await lauf(a, args);
    assert.equal(r.code, 1, r.aus);
    assert.match(r.aus, /keine reguläre Datei/);
    assert.deepEqual(readdirSync(a.home, { recursive: true }).sort(), ['.config', '.config/systemd', '.config/systemd/user', '.config/systemd/user/dirigent.service']);
    assert.deepEqual(r.aufrufe, ['systemctl --user show-environment']);
  }
});

test('installieren: fehlendes pnpm, zu altes Node, Benutzer-systemd nicht erreichbar → Exit 1, alle Voraussetzungen gelistet, nichts geschrieben', async () => {
  const faelle: [Partial<InstallierenDeps>, RegExp][] = [
    [{ finde: (n) => (n === 'pnpm' ? undefined : WERKZEUGE[n]) }, /✗ Werkzeug pnpm: fehlt/],
    [{ nodeVersion: '22.17.9' }, /✗ Node: 22\.17\.9/],
    [{ ausfuehren: (b, x) => { if (x.includes('show-environment')) throw new Error('kein Bus'); } }, /✗ Benutzer-systemd \(systemctl --user\): nicht erreichbar/],
  ];
  for (const [deps, muster] of faelle) {
    const a = anlage({ ohneModule: true });
    const r = await lauf(a, [], deps);
    assert.equal(r.code, 1, r.aus);
    assert.match(r.aus, muster);
    for (const w of ['Node', 'Werkzeug git', 'Werkzeug pnpm', 'Benutzer-systemd', 'Werkzeug claude', 'Werkzeug gh', 'Werkzeug bwrap', 'Werkzeug systemd-run']) assert.match(r.aus, new RegExp(w));
    assert.match(r.aus, /Nichts geschrieben/);
    assert.ok(leer(a.home));
    assert.deepEqual(readdirSync(a.dir).sort(), ['dirigent.service.example']); // kein pnpm install
    assert.ok(!r.aufrufe.some((x) => x.startsWith('pnpm') || x === RELOAD || x.startsWith('init')));
  }
});

// Stufe 3 (N1/N3/N4/K8): gh, bwrap, setfacl/getfacl, curl und systemd-run sind jetzt hart; ein Block nennt die Befehle (nur fehlende Pakete).
// claude des Dienst-Benutzers bleibt Hinweis (mit als_benutzer laufen Sessions und Prüfer als A).
test('installieren Schritt 1: fehlende Pakete hart mit apt-Befehl (nur die fehlenden), nvm und npm für Node/pnpm; claude nur Hinweis', async () => {
  const a = anlage({ ohneModule: true });
  const r = await lauf(a, [], { finde: (n) => (['git', 'claude', 'setfacl'].includes(n) ? undefined : WERKZEUGE[n]) });
  assert.equal(r.code, 1, r.aus);
  for (const w of ['git', 'setfacl']) assert.match(r.aus, new RegExp(`✗ Werkzeug ${w}: fehlt`));
  assert.match(r.aus, /– Werkzeug claude: fehlt \(kein Problem: Schritt 4 installiert claude/);
  assert.match(r.aus, /\n {2}sudo apt update && sudo apt install git acl\n/);
  assert.match(r.aus, /Nichts geschrieben\.\nWeiter mit: node src\/main\.ts installieren --sprache de \(setzt bei Schritt 1 fort\)/);
  assert.ok(leer(a.home));
  const n = await lauf(anlage({ ohneModule: true }), [], { nodeVersion: '20.11.0', finde: (x) => (x === 'pnpm' ? undefined : WERKZEUGE[x]), osRelease: () => 'ID=fedora\n' });
  assert.match(n.aus, /nvm-sh\/nvm\/v\d+\.\d+\.\d+\/install\.sh \| bash\n {4}nvm install 24/);
  assert.match(n.aus, /pnpm: npm install -g --allow-scripts=pnpm pnpm/);
  assert.doesNotMatch(n.aus, /corepack|^ {2}sudo apt/m); // Fedora: kein apt-Befehl für Pakete
  const k = await lauf(anlage({ workflow: 'x\n' }), [], { finde: (x) => (x === 'claude' ? undefined : WERKZEUGE[x]) });
  durch(k, 1);
  assert.match(k.aus, /– Werkzeug claude: fehlt/);
});

test('installieren: ohne node_modules erst pnpm install --frozen-lockfile im dirigent-Ordner, danach init; Scheitern → Exit 1 vor dem Schreiben', async () => {
  const a = anlage({ ohneModule: true });
  const cwds: (string | undefined)[] = [];
  const aufrufe: string[] = [];
  const r = await lauf(a, [], {
    ausfuehren: (b, x, cwd) => { aufrufe.push([b, ...x].join(' ')); cwds.push(cwd); },
    init: async () => { aufrufe.push('init'); return 0; },
  });
  durch(r, 1);
  assert.deepEqual(aufrufe, ['systemctl --user show-environment', 'pnpm install --frozen-lockfile', RELOAD, 'init']);
  assert.equal(cwds[1], a.dir);

  const b = anlage({ ohneModule: true });
  const rb = await lauf(b, [], { ausfuehren: (x) => { if (x === 'pnpm') throw new Error('Netz'); } });
  assert.equal(rb.code, 1, rb.aus);
  assert.match(rb.aus, /pnpm install --frozen-lockfile ist gescheitert/);
  assert.ok(leer(b.home));
});

test('installieren: gescheiterter daemon-reload → Exit 1; der nächste Lauf holt ihn nach', async () => {
  const a = anlage({ workflow: 'x\n' });
  const r1 = await lauf(a, [], { ausfuehren: (b, x) => { if (x.includes('daemon-reload')) throw new Error('Bus weg'); } });
  assert.equal(r1.code, 1, r1.aus);
  assert.match(r1.aus, /daemon-reload ist gescheitert/);
  const r2 = await lauf(a);
  durch(r2, 1);
  assert.ok(r2.aufrufe.includes(RELOAD));
});

test('installieren: unbekannter Schlüssel oder falscher Typ in --antworten → Exit 1, nichts ins HOME geschrieben', async () => {
  for (const json of ['{"unbekannt": "x"}', '{"repo": true}', '{"als_benutzer": "a", "session_benutzer": "b"}']) {
    const a = anlage();
    const datei = join(a.basis, 'antworten.json');
    writeFileSync(datei, json);
    const r = await lauf(a, ['--antworten', datei], { istTty: false });
    assert.equal(r.code, 1, r.aus);
    assert.match(r.aus, /--antworten: ungültig .*\((unbekannt|repo|session_benutzer ≠ als_benutzer)\)/);
    assert.ok(leer(a.home));
    assert.ok(!r.aufrufe.some((x) => x === RELOAD || x.startsWith('init')));
  }
});

test('installieren: init scheitert → Exit 1 mit Hinweis', async () => {
  const a = anlage();
  const r = await lauf(a, ['--sprache', 'en'], { init: async () => 1 });
  assert.equal(r.code, 1);
  assert.match(r.aus, /Step 3 not finished/);
});

test('installieren: Leerzeichen im dirigent-Ordner und im node-Pfad: Befehl und Unit korrekt gequotet, Befehl läuft', async () => {
  const a = anlage({ name: 'mein dirigent' });
  const nodeOrdner = join(a.basis, 'node bin');
  mkdirSync(nodeOrdner);
  const node = join(nodeOrdner, 'node');
  writeFileSync(node, '#!/bin/sh\nprintf \'%s\\n\' "$@"\n', { mode: 0o755 }); // Ersatz-node: gibt seine Argumente aus
  const r = await lauf(a, [], { execPath: node });
  durch(r, 1);
  assert.equal(execFileSync(a.wrapper, ['a b', '$HOME'], { encoding: 'utf8' }), `${a.dir}/src/main.ts\na b\n$HOME\n`);
  const u = inhalt(a.unit).split('\n');
  assert.ok(u.includes(`WorkingDirectory=${a.dir}`));
  assert.ok(u.includes(`ExecStart="${node}" src/main.ts`));
  assert.ok(u.some((z) => z.startsWith(`Environment="PATH=${nodeOrdner}:`) && z.endsWith('"')));
});

test('installieren: unzulässige Zeichen in dirigent-Ordner, node-Pfad oder HOME → Exit 1 mit Grund, nichts geschrieben', async () => {
  for (const [o, deps, muster] of [
    [{ name: 'dirigent$x' }, {}, /dirigent-Ordner enthält unzulässige Zeichen/],
    [{ name: 'dirigent"x' }, {}, /dirigent-Ordner enthält unzulässige Zeichen/],
    [{}, { execPath: '/opt/node%h/bin/node' }, /node-Pfad enthält unzulässige Zeichen/],
    [{}, { execPath: 'node' }, /node-Pfad enthält unzulässige Zeichen/],
  ] as [Parameters<typeof anlage>[0], Partial<InstallierenDeps>, RegExp][]) {
    const a = anlage(o);
    const r = await lauf(a, [], deps);
    assert.equal(r.code, 1, r.aus);
    assert.match(r.aus, muster);
    assert.ok(leer(a.home));
  }
  const a = anlage();
  const home = join(a.basis, 'home\\x');
  mkdirSync(home);
  const r = await lauf({ ...a, home }, []);
  assert.equal(r.code, 1);
  assert.match(r.aus, /HOME enthält unzulässige Zeichen/);
  assert.ok(leer(home));
});

test('installieren: Unit oder Befehl einer anderen Installation → ⚠ mit beiden Pfaden, ohne --force nichts an Befehl und Unit; mit --force Umzug beim nächsten Start', async () => {
  const fremdeUnit = inhalt(VORLAGE).replace(/^WorkingDirectory=.*$/m, 'WorkingDirectory=%h/anderswo/dirigent');
  for (const art of ['unit', 'wrapper'] as const) {
    const a = anlage({ workflow: 'x\n' });
    const ziel = art === 'unit' ? a.unit : a.wrapper;
    const fremd = art === 'unit' ? fremdeUnit : `#!/bin/sh\nexec '${NODE}' '/anderswo/dirigent/src/main.ts' "$@"\n`;
    const fremderOrdner = art === 'unit' ? `${a.home}/anderswo/dirigent` : '/anderswo/dirigent';
    mkdirSync(join(ziel, '..'), { recursive: true });
    writeFileSync(ziel, fremd);
    const r = await lauf(a);
    durch(r, 1);
    assert.ok(r.aus.includes(`⚠ ${art === 'unit' ? 'systemd-Unit' : 'Befehl'} gehört zu einer Installation in ${fremderOrdner}, nicht in ${a.dir}.`), r.aus);
    assert.match(r.aus, /Ohne --force bleiben Befehl und Unit unverändert/);
    assert.equal(inhalt(ziel), fremd);
    assert.equal(existsSync(art === 'unit' ? a.wrapper : a.unit), false); // der andere (fehlende) wird auch nicht angelegt
    assert.ok(!r.aufrufe.includes(RELOAD));
    assert.match(inhalt(a.token), /^# YOUTRACK_TOKEN=/); // Token-Datei entsteht trotzdem
    const rf = await lauf(a, ['--force']);
    durch(rf, 1);
    assert.match(rf.aus, /zieht erst beim nächsten Start um/);
    assert.ok(inhalt(a.unit).includes(`WorkingDirectory=${a.dir}\n`));
    assert.ok(inhalt(a.wrapper).includes(`'${a.dir}/src/main.ts'`));
    assert.ok(rf.aufrufe.includes(RELOAD));
    assert.ok(!rf.aufrufe.some((x) => /restart|stop|enable|start/.test(x)));
  }
});

test('installieren: unsichere Zielordner (für alle schreibbar, Symlink, fremder Besitzer) → Exit 1, nichts geschrieben', async () => {
  const a = anlage({ workflow: 'x\n' });
  mkdirSync(join(a.home, '.local', 'bin'), { recursive: true });
  chmodSync(join(a.home, '.local', 'bin'), 0o777);
  const r = await lauf(a);
  assert.equal(r.code, 1, r.aus);
  assert.match(r.aus, /\.local\/bin ist für alle schreibbar/);
  assert.deepEqual(readdirSync(join(a.home, '.local', 'bin')), []);
  assert.equal(existsSync(join(a.home, '.config')), false);

  const b = anlage({ workflow: 'x\n' });
  mkdirSync(join(b.home, '.config'));
  mkdirSync(join(b.basis, 'woanders'));
  symlinkSync(join(b.basis, 'woanders'), join(b.home, '.config', 'dirigent'));
  const rb = await lauf(b);
  assert.equal(rb.code, 1, rb.aus);
  assert.match(rb.aus, /\.config\/dirigent ist ein Symlink/);
  assert.deepEqual(readdirSync(join(b.basis, 'woanders')), []);
  assert.equal(existsSync(b.wrapper), false);

  // Gruppen-Schreibrecht: für die eigene Hauptgruppe erlaubt (umask 002), für eine andere Gruppe nicht; vorhandene Dateien ebenso.
  const g = anlage({ workflow: 'x\n' });
  mkdirSync(join(g.home, '.local', 'bin'), { recursive: true });
  chmodSync(join(g.home, '.local', 'bin'), 0o775);
  const rg = await lauf(g, [], { gid: process.getgid!() + 1 });
  assert.equal(rg.code, 1, rg.aus);
  assert.match(rg.aus, /\.local\/bin ist für eine andere Gruppe als deine eigene schreibbar/);
  assert.equal(existsSync(join(g.home, '.config')), false);
  durch(await lauf(g), 1);
  chmodSync(g.wrapper, 0o757);
  const rw = await lauf(g);
  assert.equal(rw.code, 1, rw.aus);
  assert.match(rw.aus, /\.local\/bin\/dirigent ist für alle schreibbar/);
  chmodSync(g.wrapper, 0o775);
  durch(await lauf(g), 1);
  chmodSync(join(g.home, '.local', 'bin'), 0o755); // damit die Datei den Befund auslöst, nicht der Ordner
  const rf = await lauf(g, [], { gid: process.getgid!() + 1 });
  assert.equal(rf.code, 1, rf.aus);
  assert.match(rf.aus, /\.local\/bin\/dirigent ist für eine andere Gruppe als deine eigene schreibbar/);

  const c = anlage({ workflow: 'x\n' });
  const rc = await lauf(c, [], { uid: process.getuid!() + 1 });
  durch(rc, 1); // fehlende Ordner sind kein Befund
  const rc2 = await lauf(c, [], { uid: process.getuid!() + 1 });
  assert.equal(rc2.code, 1);
  assert.match(rc2.aus, /gehört einem anderen Benutzer/);
});

test('installieren: Optionen vor jedem Schreiben geprüft; --sprache und --antworten gehen an init', async () => {
  const a = anlage();
  for (const [args, deps, muster] of [
    [['--ohne-init'], {}, /Aufruf: node src\/main\.ts installieren/],
    [['positional'], {}, /Aufruf/],
    [['--sprache', 'fr'], {}, /nur „de“ oder „en“/],
    [['--antworten', join(a.basis, 'fehlt.json')], {}, /--antworten: ungültig/],
    [[], { istTty: false }, /kein Terminal/],
  ] as [string[], Partial<InstallierenDeps>, RegExp][]) {
    const r = await lauf(a, args, deps);
    assert.equal(r.code, 1, `${args}\n${r.aus}`);
    assert.match(r.aus, muster);
    assert.match(r.aus, /Nichts geschrieben/);
    assert.deepEqual(r.aufrufe, []);
    assert.ok(leer(a.home));
  }
  const datei = join(a.basis, 'antworten.json');
  writeFileSync(datei, '{"repo": "/irgendwo"}');
  const r = await lauf(a, ['--sprache', 'en', '--antworten', datei], { istTty: false });
  durch(r, 0);
  assert.ok(r.aufrufe.includes(`init --sprache en --antworten ${datei}`));
  assert.match(r.aus, /Set up, not ready yet/);
});

test('installieren: Zweig in main.ts, Boot ohne Schreiben bei falscher Option', () => {
  const home = mkdtempSync(join(tmpdir(), 'dirigent-inst-main-'));
  const r = spawnSync(process.execPath, [MAIN, 'installieren', '--gibt-es-nicht'], { encoding: 'utf8', env: { ...process.env, HOME: home, LANG: 'de_DE.UTF-8' } });
  assert.equal(r.status, 1, r.stderr);
  assert.match(r.stdout, /Aufruf: node src\/main\.ts installieren/);
  assert.ok(leer(home));
});

// GitHub Schritt 4: Abschluss je Tracker aus der WORKFLOW.md; Session-Benutzer geführt (Terminal) oder nur angezeigt. Der Assistent ist nachgebaut.
const ghWorkflow = (sp: 'de' | 'en' = 'de') => erzeugeWorkflow(readFileSync(fileURLToPath(new URL(`../WORKFLOW.example.${sp}.md`, import.meta.url)), 'utf8'), {
  repo: '/srv/beispiel/repo', basis_zweig: 'main', worktrees: '/srv/beispiel/wt', aufbau: 'npm ci', tracker_url: '', projekt: '',
  login: 'dashboard', isolation: 'streng', zeitzone: 'Europe/Paris', port: 9000, github_repo: 'o/r', als_benutzer: 'agent',
}).inhalt;

test('installieren github: mit Terminal geführt, Code-Ablage vor doctor, doctor genau einmal; ohne Token-Zeilen; Abbruch/offen → Stopp bei Schritt 4', async () => {
  const a = anlage({ workflow: ghWorkflow() });
  const modi: string[] = [];
  const r = await lauf(a, [], { agent: async (e, m, sp) => { modi.push(`${e.als_benutzer}:${m}:${sp}`); return 'fertig'; } });
  durch(r, 1);
  assert.deepEqual(modi, ['agent:fuehren:de']);
  assert.deepEqual(r.aufrufe, ['systemctl --user show-environment', RELOAD, 'legeCodeAb', 'doctor']); // legeCodeAb vor doctor, doctor einmal
  assert.match(r.aus, /✓ Code-Ablage für den Session-Benutzer/);
  assert.match(r.aus, /Status-Seite: http:\/\/127\.0\.0\.1:9000\/ \(Knöpfe und Einstellungen freischalten: '.*dirigent' schluessel-link/);
  assert.equal(r.aus.match(/Gilt gerade: .*„Wo es anhält“/g)?.length, 1);
  assert.equal(r.aus.match(/^Wächter \(optional\): '.*dirigent' waechter gibt /gm)?.length, 1);
  assert.doesNotMatch(r.aus, /YOUTRACK_TOKEN=… ergänzen|setup-youtrack|set -a|Nächste Schritte/);
  for (const ergebnis of ['abbruch', 'offen'] as const) {
    const ab = await lauf(a, [], { agent: async () => ergebnis });
    assert.equal(ab.code, 1, ergebnis);
    assert.match(ab.aus, /Weiter mit: '.*\/\.local\/bin\/dirigent' installieren \(setzt bei Schritt 4 fort\)$/);
    assert.deepEqual(ab.aufrufe.filter((x) => x === 'doctor' || x === 'legeCodeAb'), []); // Schritt 5 kommt nicht
  }
});

test('installieren github Schritt 5: Code-Ablage mit Grund (z. B. code/ gruppenschreibbar) → trotz grünem doctor nicht bereit, keine Startfrage', async () => {
  const a = anlage({ workflow: ghWorkflow() });
  const r = await lauf(a, [], { agent: async () => 'fertig', legeCode: () => 'code/ unsicher', doctor: async () => ({ ok: true, zeilen: ['✓ alles'] }) });
  durch(r, 1);
  assert.match(r.aus, /✗ code\/ unsicher/);
  assert.match(r.aus, /noch nicht bereit/);
  assert.doesNotMatch(r.aus, /Dienst jetzt starten/);
});

test('installieren Schritt 5: einrichtung nach der Code-Ablage und vor doctor, nur mit Ja; Nein oder ohne Terminal nur angezeigt; ohne Befehl nichts', async () => {
  const a = anlage({ workflow: ghWorkflow().replace(/^session_benutzer = .*$/m, (z) => `${z}\neinrichtung = "werkzeug holen"`) });
  const mit = async (antwort: string, ergebnis: string | null, deps: Partial<InstallierenDeps> = {}) => {
    const folge: string[] = [];
    const r = await lauf(a, [], { agent: async () => 'fertig', legeCode: () => { folge.push('code'); return undefined; }, fragen: async () => antwort,
      einrichtung: async (e, sp) => { folge.push(`${e.einrichtung}:${sp}`); return ergebnis; }, doctor: async () => { folge.push('doctor'); return { ok: false, zeilen: [] }; }, ...deps });
    return { folge, aus: r.aus };
  };
  const ja = await mit('j', null);
  assert.deepEqual(ja.folge, ['code', 'werkzeug holen:de', 'doctor']);
  assert.match(ja.aus, /→ Befehl einrichtung[^]*\$ werkzeug holen[^]*✓ Befehl einrichtung/);
  assert.match((await mit('j', 'GRUND')).aus, /✗ GRUND/);
  const nein = await mit('', null);
  assert.deepEqual(nein.folge, ['code', 'doctor']);
  assert.match(nein.aus, /\$ werkzeug holen/);
  assert.deepEqual((await mit('j', null, { istTty: false })).folge, ['code', 'doctor']);
  assert.deepEqual((await mit('j', null, { legeCode: () => 'unsicher' })).folge, ['doctor']);
  const ohne = anlage({ workflow: ghWorkflow() });
  assert.doesNotMatch((await lauf(ohne, [], { agent: async () => 'fertig', einrichtung: async () => { throw new Error('darf nicht laufen'); } })).aus, /einrichtung/);
});

test('installieren github: ohne Terminal oder mit --antworten nur anzeigen (kein zweiter doctor); YouTrack ruft den Assistenten nie', async () => {
  const a = anlage({ workflow: ghWorkflow('en') });
  const modi: string[] = [];
  const agent = async (_e: unknown, m: string) => { modi.push(m); return 'offen' as const; };
  const r = await lauf(a, ['--sprache', 'en'], { istTty: false, agent });
  durch(r, 0); // anzeigen: offener Schritt 4 stoppt nicht
  assert.match(r.aus, /Step 4\/5 · Session user[\s\S]*Step 5\/5 · Check and start[\s\S]*Status page: http/);
  const datei = join(a.basis, 'antworten.json');
  writeFileSync(datei, '{}');
  await lauf(a, ['--antworten', datei], { agent });
  assert.deepEqual(modi, ['anzeigen', 'anzeigen']);
  const y = anlage();
  const ry = await lauf(y, [], { agent: async () => { throw new Error('darf nicht laufen'); } });
  durch(ry, 1);
  assert.match(ry.aus, /YOUTRACK_TOKEN=… ergänzen/);
});

test('installieren: ungültige WORKFLOW.md → deren Fehler statt einer (YouTrack-)Anleitung', async () => {
  const a = anlage({ workflow: 'kaputt\n' });
  const r = await lauf(a, [], { agent: async () => { throw new Error('darf nicht laufen'); } });
  durch(r, 1);
  assert.match(r.aus, /✗ WORKFLOW\.md ungültig: .*Korrigieren \(oder mit init neu schreiben\), dann erneut installieren\./);
  assert.doesNotMatch(r.aus, /Nächste Schritte|YOUTRACK_TOKEN=…/);
});

// Startfrage am Ende: bereit (doctor grün), Terminal, keine Antwort-Datei, gültige Konfiguration, eigene Unit, Zustand genau inactive.
const GRUEN = async () => ({ ok: true, zeilen: ['✓ alles'] });
const ENABLE = 'systemctl --user enable --now dirigent';
async function startLauf(o: { zustand?: string; antwort?: string; enableFehler?: boolean; a?: Anlage; args?: string[]; deps?: Partial<InstallierenDeps> } = {}) {
  const a = o.a ?? anlage({ workflow: inhalt(YT_WORKFLOW) });
  const fragen: string[] = [];
  const zustaende: string[] = [];
  const aufrufe: string[] = [];
  const r = await lauf(a, o.args ?? [], {
    doctor: GRUEN,
    dienstZustand: () => { zustaende.push('is-active'); return o.zustand ?? 'inactive'; },
    fragen: async (f) => { if (/^Sprache \/ Language/.test(f)) return ''; fragen.push(f); return o.antwort ?? ''; },
    ausfuehren: (b, x) => { const z = [b, ...x].join(' '); aufrufe.push(z); if (o.enableFehler && z === ENABLE) throw new Error('kaputt'); },
    ...o.deps,
  });
  return { ...r, fragen, zustaende, aufrufe };
}

test('installieren Startfrage: alle Bedingungen erfüllt, „j“ → enable --now, Status-URL, Start-Zeile entfällt', async () => {
  const r = await startLauf({ antwort: 'j' });
  durch(r, 0);
  assert.equal(r.fragen.length, 1);
  assert.match(r.fragen[0], /Dienst jetzt starten .*\[j\/N\]/);
  assert.ok(r.aufrufe.includes(ENABLE));
  assert.match(r.aus, /✓ Dienst gestartet\. Status-Seite: http:\/\/127\.0\.0\.1:9000\//);
  assert.doesNotMatch(r.aus, /Erst wenn doctor grün ist|Dienst starten: systemctl|Noch offen/);
  assert.match(r.aus, /\nStatus-Seite: http:\/\/127\.0\.0\.1:9000\/ \(Knöpfe und Einstellungen freischalten/);
});

test('installieren Startfrage: „n“, leer oder Strg+C → kein enable, Start-Zeile bleibt', async () => {
  for (const antwort of ['n', '', 'vielleicht']) {
    const r = await startLauf({ antwort });
    durch(r, 0);
    assert.equal(r.fragen.length, 1);
    assert.ok(!r.aufrufe.includes(ENABLE));
    assert.match(r.aus, /Noch offen:\n {2}Dienst starten: systemctl --user enable --now dirigent/); // K9: Startzeile bei „N“
  }
  const ab = await startLauf({ deps: { fragen: async () => { throw new DOMException('abgebrochen', 'AbortError'); } } });
  durch(ab, 0);
  assert.ok(!ab.aufrufe.includes(ENABLE));
});

test('installieren Startfrage: Zustand active/activating/deactivating/failed/unbekannt → keine Frage, kein enable, nur Hinweis', async () => {
  for (const zustand of ['active', 'activating', 'deactivating', 'failed', 'reloading', '']) {
    const r = await startLauf({ zustand, antwort: 'j' });
    durch(r, 0);
    assert.deepEqual(r.fragen, []);
    assert.ok(!r.aufrufe.includes(ENABLE));
    assert.match(r.aus, new RegExp(`– Dienst-Zustand: ${zustand || 'unbekannt'} \\(keine Startfrage`));
  }
});

test('installieren Startfrage: doctor nicht grün, kein Terminal, Antwort-Datei, ungültige Konfiguration → weder is-active noch Frage', async () => {
  const datei = join(mkdtempSync(join(tmpdir(), 'dirigent-inst-a-')), 'antworten.json');
  writeFileSync(datei, '{}');
  for (const o of [
    { deps: { doctor: async () => ({ ok: false, zeilen: ['✗ x'] }) }, erwartet: 1 as const }, // geführt, doctor rot
    { deps: { istTty: false }, erwartet: 0 as const }, // anzeigen
    { args: ['--antworten', datei], erwartet: 0 as const }, // anzeigen
    { a: anlage({ workflow: 'kaputt\n' }), erwartet: 0 as const }, // geführt, doctor grün (startLauf), Konfiguration ungültig
  ]) {
    const r = await startLauf({ antwort: 'j', ...o });
    durch(r, o.erwartet);
    assert.deepEqual(r.zustaende, []);
    assert.deepEqual(r.fragen, []);
    assert.ok(!r.aufrufe.includes(ENABLE));
  }
});

test('installieren Startfrage: fremde oder abweichende Unit ohne --force → keine Frage; mit --force ersetzt → Frage', async () => {
  const fremd = anlage({ workflow: inhalt(YT_WORKFLOW) });
  mkdirSync(join(fremd.unit, '..'), { recursive: true });
  writeFileSync(fremd.unit, inhalt(VORLAGE).replace(/^WorkingDirectory=.*$/m, 'WorkingDirectory=%h/anderswo/dirigent'));
  const rf = await startLauf({ a: fremd, antwort: 'j' });
  assert.deepEqual([rf.zustaende, rf.fragen], [[], []]);
  assert.ok(!rf.aufrufe.includes(ENABLE));
  const ab = anlage({ workflow: inhalt(YT_WORKFLOW) });
  durch(await startLauf({ a: ab, antwort: 'n' }), 0);
  writeFileSync(ab.unit, `${inhalt(ab.unit)}# geändert\n`);
  const ra = await startLauf({ a: ab, antwort: 'j' });
  assert.deepEqual([ra.zustaende, ra.fragen], [[], []]);
  const rz = await startLauf({ a: ab, antwort: 'j', args: ['--force'] });
  assert.equal(rz.fragen.length, 1);
  assert.ok(rz.aufrufe.includes(ENABLE));
});

test('installieren Startfrage: enable --now scheitert → Exit 1 mit „Installation abgeschlossen, Dienststart gescheitert“, Start-Zeile bleibt', async () => {
  const r = await startLauf({ antwort: 'j', enableFehler: true });
  assert.equal(r.code, 1, r.aus);
  assert.match(r.aus, /✗ Installation abgeschlossen, Dienststart gescheitert/);
  assert.match(r.aus, /Dienst starten: systemctl --user enable --now dirigent/);
  const en = await startLauf({ antwort: 'y', enableFehler: true, args: ['--sprache', 'en'] });
  assert.equal(en.code, 1);
  assert.match(en.fragen[0], /\[y\/N\]/);
  assert.match(en.aus, /Installation complete, starting the service failed/);
});

test('installieren: Startfrage nur für die eigene Unit ohne Drop-ins (systemctl show)', () => {
  const u = '/h/.config/systemd/user/dirigent.service';
  assert.equal(zustandAusShow(`ActiveState=inactive\nFragmentPath=${u}\nDropInPaths=\n`, u), 'inactive');
  assert.equal(zustandAusShow(`ActiveState=active\nFragmentPath=${u}\nDropInPaths=\n`, u), 'active');
  assert.equal(zustandAusShow(`ActiveState=inactive\nFragmentPath=${u}\nDropInPaths=/h/.config/systemd/user/dirigent.service.d/x.conf\n`, u).startsWith('abweichend'), true);
  assert.equal(zustandAusShow('ActiveState=inactive\nFragmentPath=/etc/systemd/user/dirigent.service\nDropInPaths=\n', u).startsWith('abweichend'), true);
  assert.equal(zustandAusShow('', u).startsWith('abweichend'), true);
});

// ── Stufe 3: Installer in genau fünf Schritten ──
test('installieren: fünf Köpfe in Reihenfolge; Sprache einmal gewählt und an init, Assistent und doctor durchgereicht (de/en)', async () => {
  for (const sp of ['de', 'en'] as const) {
    const a = anlage();
    const gesehen: string[] = [];
    const fragen: string[] = [];
    const r = await lauf(a, [], {
      env: { PATH: '/usr/bin:/bin', LANG: 'C' },
      fragen: async (f) => { fragen.push(f); if (/^Sprache \/ Language \[de\/en\] \[en\]: $/.test(f)) return sp; throw new Error(f); },
      init: async (x) => { gesehen.push(`init ${x.join(' ')}`); writeFileSync(join(a.dir, 'WORKFLOW.md'), ghWorkflow(sp)); return 0; },
      doctor: async (_p, s) => { gesehen.push(`doctor ${s}`); return { ok: false, zeilen: [] }; },
      agent: async (_e, m, s) => { gesehen.push(`agent ${m} ${s}`); return 'fertig'; },
    });
    durch(r, 1);
    assert.equal(fragen.length, 1, 'genau eine Sprachfrage, sonst keine Frage');
    assert.deepEqual(gesehen, [`init --sprache ${sp}`, `agent fuehren ${sp}`, `doctor ${sp}`]);
    const koepfe = [...r.aus.matchAll(/^(Schritt|Step) (\d)\/5 · /gm)].map((m) => `${m[1]} ${m[2]}`);
    assert.deepEqual(koepfe, [1, 2, 3, 4, 5].map((n) => `${sp === 'de' ? 'Schritt' : 'Step'} ${n}`));
    // Eigene Zeilen nur in der gewählten Sprache (fremde Programme wie gh bleiben, wie sie sind).
    assert.doesNotMatch(r.aus, sp === 'de' ? /Step \d|Status page|Still open|Set up|Requirements|Target project/ : /Schritt \d|Status-Seite|Noch offen|Eingerichtet|Voraussetzungen|Ziel-Projekt/);
  }
});

test('installieren: Sprachfrage vor pnpm install; installieren.ts lädt oben nur node:* (frischer Clone ohne node_modules)', async () => {
  const folge: string[] = [];
  const r = await lauf(anlage({ ohneModule: true }), [], {
    fragen: async (f) => { folge.push(`frage ${f}`); return 'en'; },
    ausfuehren: (b, x) => { folge.push([b, ...x].join(' ')); },
    init: async () => 1,
  });
  assert.equal(r.code, 1, r.aus); // init (nachgebaut) scheitert; hier zählt nur die Reihenfolge
  assert.ok(folge[0].startsWith('frage Sprache / Language'), folge.join('\n'));
  assert.ok(folge.indexOf('pnpm install --frozen-lockfile') > 0);
  const quelle = readFileSync(fileURLToPath(new URL('./installieren.ts', import.meta.url)), 'utf8');
  const werte = [...quelle.matchAll(/^import (?!type )[^\n]* from '([^']+)';$/gm)].map((m) => m[1]);
  assert.ok(werte.length > 0 && werte.every((m) => m.startsWith('node:')), werte.join(', '));
});

test('installieren Schritt 2: gh-Login geführt (Text zu ~/.gitconfig vor [j/N]), danach setup-git; Nein → Stopp bei Schritt 2; anzeigen nur Befehle', async () => {
  const a = anlage({ workflow: inhalt(YT_WORKFLOW) });
  let angemeldet = false;
  let helfer = false;
  const ia: string[] = [];
  const fragen: string[] = [];
  const r = await lauf(a, [], {
    gh: { angemeldet: () => angemeldet, helfer: () => helfer },
    fragen: async (f) => { fragen.push(f); return 'j'; },
    interaktiv: async (b, x) => { const z = [b, ...x].join(' '); ia.push(z); if (z.startsWith('gh auth login')) angemeldet = true; if (z === 'gh auth setup-git') helfer = true; return true; },
  });
  durch(r, 1);
  assert.deepEqual(ia, ['gh auth login --git-protocol https --web', 'gh auth setup-git']);
  assert.ok(r.aus.indexOf('~/.gitconfig') < r.aus.indexOf('✓ gh angemeldet'), r.aus);
  assert.match(r.aus, /github\.com\/login\/device/);
  assert.deepEqual(fragen.slice(0, 1), ['Ausführen? [j/N] ']);
  assert.match(r.aus, /✓ gh auth setup-git \(credential helper in ~\/\.gitconfig\)/);
  angemeldet = false; helfer = false;
  const nein = await lauf(a, [], { gh: { angemeldet: () => false, helfer: () => false }, fragen: async () => 'n' });
  assert.equal(nein.code, 1);
  assert.match(nein.aus, /✗ gh-Login fehlt \(Abbruch oder Nein\)\nWeiter mit: '.*' installieren \(setzt bei Schritt 2 fort\)$/);
  assert.ok(!nein.aufrufe.includes('doctor'));
  const datei = join(a.basis, 'antworten.json');
  writeFileSync(datei, '{}');
  const an = await lauf(a, ['--antworten', datei], { gh: { angemeldet: () => false, helfer: () => false } });
  durch(an, 0);
  assert.match(an.aus, /\$ gh auth login --git-protocol https --web\n {4}\$ gh auth setup-git/);
  assert.ok(an.aufrufe.includes('doctor'));
});

// C1 (v2/v4): Login da, nur der Helfer fehlt → geführt ohne Frage nachholen; scheitert setup-git → Stopp; --antworten → kein Aufruf, nur Befehl.
test('installieren Schritt 2: Helfer fehlt → setup-git ohne Frage; Scheitern stoppt; --antworten ruft nichts auf', async () => {
  const a = anlage({ workflow: inhalt(YT_WORKFLOW) });
  const ia: string[] = [];
  let helfer = false;
  const r = await lauf(a, [], { gh: { angemeldet: () => true, helfer: () => helfer }, interaktiv: async (b, x) => { ia.push([b, ...x].join(' ')); helfer = true; return true; } });
  durch(r, 1);
  assert.deepEqual(ia, ['gh auth setup-git']);
  const kaputt = await lauf(a, [], { gh: { angemeldet: () => true, helfer: () => false }, interaktiv: async () => false });
  assert.equal(kaputt.code, 1);
  assert.match(kaputt.aus, /✗ gh auth setup-git ist gescheitert\nWeiter mit: .*\(setzt bei Schritt 2 fort\)/);
  const datei = join(a.basis, 'antworten.json');
  writeFileSync(datei, '{}');
  const an = await lauf(a, ['--antworten', datei], { gh: { angemeldet: () => true, helfer: () => false } }); // interaktiv wirft, wenn gerufen
  durch(an, 0);
  assert.match(an.aus, /→ gh auth setup-git \(credential helper in ~\/\.gitconfig\)\n {4}\$ gh auth setup-git/);
});

test('installieren Schritt 3: fortsetzen (WORKFLOW da → ✓, kein init); fehlender Klon geführt per gh repo clone, Nein → Stopp; YouTrack nur Hinweis', async () => {
  const a = anlage({ workflow: ghWorkflow() });
  const ok = await lauf(a, [], { agent: async () => 'fertig' });
  assert.match(ok.aus, /✓ Ziel-Projekt \/srv\/beispiel\/repo/);
  assert.ok(!ok.aufrufe.some((x) => x.startsWith('init')));
  let geklont = false;
  const ia: string[] = [];
  const fragen: string[] = [];
  const kl = await lauf(a, [], {
    agent: async () => 'fertig',
    pruefeZiel: () => (geklont ? undefined : { grund: 'Ziel-Projekt fehlt', klonen: ['repo', 'clone', 'o/r', '/srv/beispiel/repo'] }),
    fragen: async (f) => { fragen.push(f); return ''; },
    interaktiv: async (b, x) => { ia.push([b, ...x].join(' ')); geklont = true; return true; },
  });
  durch(kl, 1);
  assert.deepEqual(fragen, ['Ausführen? [J/n] ']);
  assert.deepEqual(ia, ['gh repo clone o/r /srv/beispiel/repo']);
  assert.match(kl.aus, /✓ Ziel-Projekt \/srv\/beispiel\/repo/);
  const nein = await lauf(a, [], { pruefeZiel: () => ({ grund: 'Ziel-Projekt fehlt', klonen: ['repo', 'clone', 'o/r', '/srv/beispiel/repo'] }), fragen: async () => 'n' });
  assert.equal(nein.code, 1);
  assert.match(nein.aus, /✗ Ziel-Projekt \/srv\/beispiel\/repo: Ziel-Projekt fehlt\n {4}\$ gh repo clone o\/r \/srv\/beispiel\/repo\nWeiter mit: .*\(setzt bei Schritt 3 fort\)$/);
  const yt = anlage({ workflow: inhalt(YT_WORKFLOW) });
  const hinweis = { grund: 'Ziel-Projekt fehlt', hinweis: 'git clone <url> /srv/beispiel/repo' };
  const y = await lauf(yt, [], { pruefeZiel: () => hinweis });
  assert.equal(y.code, 1, y.aus);
  assert.match(y.aus, /\$ git clone <url> \/srv\/beispiel\/repo\nWeiter mit:/);
  const datei = join(yt.basis, 'antworten.json');
  writeFileSync(datei, '{}');
  const ya = await lauf(yt, ['--antworten', datei], { pruefeZiel: () => hinweis });
  durch(ya, 0); // anzeigen: kein Stopp
  assert.ok(ya.aufrufe.includes('doctor'));
});

test('installieren Schritt 5: Linger angeboten und gesetzt, gescheitert (sudo-Befehl), „n“ und anzeigen überspringen; ssh -L nur über SSH', async () => {
  const a = anlage({ workflow: inhalt(YT_WORKFLOW) });
  const gesetzt = await lauf(a, [], { linger: () => false, fragen: async () => '' });
  assert.ok(gesetzt.aufrufe.includes('loginctl enable-linger'));
  assert.match(gesetzt.aus, /✓ Linger des Dienst-Benutzers/);
  const kaputt = await lauf(a, [], { linger: () => false, fragen: async () => 'j', ausfuehren: (b) => { if (b === 'loginctl') throw new Error('polkit'); } });
  durch(kaputt, 1);
  assert.match(kaputt.aus, /– loginctl enable-linger ist gescheitert; mit sudo: sudo loginctl enable-linger \S+/);
  const nein = await lauf(a, [], { linger: () => false, fragen: async () => 'n' });
  assert.ok(!nein.aufrufe.includes('loginctl enable-linger'));
  assert.match(nein.aus, /– Linger aus/);
  const ssh = await lauf(a, [], { env: { PATH: '/usr/bin:/bin', LANG: 'de_DE.UTF-8', SSH_CONNECTION: '10.0.0.2 5000 10.0.0.1 22' } });
  assert.match(ssh.aus, /ssh -L 9000:127\.0\.0\.1:9000 <server>/);
  assert.doesNotMatch(gesetzt.aus, /ssh -L/);
});

test('installieren: YouTrack mit --antworten läuft ohne jede Frage durch (Exit 0)', async () => {
  const a = anlage();
  const datei = join(a.basis, 'antworten.json');
  writeFileSync(datei, '{"tracker": "youtrack"}');
  const fragen: string[] = [];
  const r = await lauf(a, ['--antworten', datei], { fragen: async (f) => { fragen.push(f); return ''; }, linger: () => false });
  durch(r, 0);
  assert.deepEqual(fragen, []);
  assert.match(r.aus, /Schritt 5\/5[\s\S]*Noch offen:\n {2}Token eintragen/);
});

// Stufe 6: Session-Benutzer ist nur Vorgabe für neue WORKFLOW.md; eine vorhandene ohne als_benutzer bleibt bytegleich, auch mit --force und Antwort-Datei.
test('installieren: --antworten nimmt den früheren Namen als_benutzer; HOME-Hinweis bei beiden Namen in WORKFLOW.md', async () => {
  for (const name of ['als_benutzer', 'session_benutzer']) {
    const a = anlage({ workflow: ghWorkflow().replace(/^session_benutzer = /m, `${name} = `) });
    chmodSync(a.home, 0o755);
    const datei = join(a.basis, 'antworten.json');
    writeFileSync(datei, `{"${name}": "agent"}`);
    const r = await lauf(a, ['--antworten', datei]);
    assert.doesNotMatch(r.aus, /--antworten: ungültig/);
    assert.match(r.aus, /HOME .* ist für andere lesbar/);
  }
});
test('installieren: vorhandene WORKFLOW.md ohne als_benutzer bleibt bytegleich, init läuft nicht', async () => {
  const text = inhalt(YT_WORKFLOW);
  assert.doesNotMatch(text, /^(?:session|als)_benutzer/m);
  const a = anlage({ workflow: text });
  const datei = join(a.basis, 'antworten.json');
  writeFileSync(datei, '{"tracker": "youtrack"}');
  for (const args of [[], ['--force'], ['--antworten', datei], ['--force', '--antworten', datei]]) {
    const r = await lauf(a, args);
    assert.ok(!r.aufrufe.some((x) => x.startsWith('init')));
    assert.match(r.aus, /– nicht verwendet \(WORKFLOW\.md ohne session_benutzer/);
    assert.equal(inhalt(join(a.dir, 'WORKFLOW.md')), text);
  }
});

// Codex Runde 1: init bricht ab (etwa Klon abgelehnt) → Stopp bei Schritt 3, der nächste Lauf fragt Schritt 3 neu (WORKFLOW.md fehlt weiter).
test('installieren: init bricht ab → Weiter mit … Schritt 3; erneuter Aufruf ruft init wieder', async () => {
  const a = anlage();
  let n = 0;
  const init = async () => (n++ === 0 ? 1 : (copyFileSync(YT_WORKFLOW, join(a.dir, 'WORKFLOW.md')), 0));
  const r1 = await lauf(a, [], { init });
  assert.equal(r1.code, 1);
  assert.match(r1.aus, /✗ Schritt 3 nicht abgeschlossen; Befehl, Unit und Token-Datei bleiben\.\nWeiter mit: .*\(setzt bei Schritt 3 fort\)$/);
  const r2 = await lauf(a, [], { init, doctor: async () => ({ ok: true, zeilen: [] }), dienstZustand: () => 'active' });
  assert.equal(n, 2);
  durch(r2, 0);
});

// Codex Runde 1 (mittel): roter doctor stoppt im geführten Modus mit „Weiter mit … Schritt 5“ (Exit 1); anzeigen bleibt Exit 0.
test('installieren Schritt 5: doctor rot → geführt Exit 1 mit Fortsetzen-Hinweis, anzeigen Exit 0', async () => {
  const a = anlage({ workflow: inhalt(YT_WORKFLOW) });
  const f = await lauf(a);
  assert.equal(f.code, 1, f.aus);
  assert.match(f.aus, /Status-Seite: http[\s\S]*\nWeiter mit: .*\(setzt bei Schritt 5 fort\)$/);
  const datei = join(a.basis, 'antworten.json');
  writeFileSync(datei, '{}');
  const an = await lauf(a, ['--antworten', datei]);
  assert.equal(an.code, 0, an.aus);
  assert.doesNotMatch(an.aus, /Weiter mit/);
});

// Codex Runde 1 (niedrig, K10): nur konfigurierte Anbieter werden abgefragt.
test('installieren Schritt 5: Modelle nur für konfigurierte Anbieter abgefragt', async () => {
  const gefragt: string[][] = [];
  await lauf(anlage({ workflow: inhalt(YT_WORKFLOW) }), [], { angebot: async (_e, nur) => { gefragt.push(nur); throw new Error('egal'); } });
  assert.deepEqual(gefragt, [['codex']]);
});

// Befunde aus dem Durchlauf auf einem frischen Ubuntu: Sprache merken, PATH-Hinweis früh, AppArmor mit vollständigen Befehlen.
test('installieren: „Weiter mit“ nennt die Sprache, bis WORKFLOW.md sie trägt', async () => {
  const fehlt = { finde: (n: string) => (n === 'gh' ? undefined : WERKZEUGE[n]) };
  const de = await lauf(anlage({}), ['--sprache', 'de'], fehlt);
  assert.match(de.aus, /Weiter mit: node src\/main\.ts installieren --sprache de \(setzt/);
  const en = await lauf(anlage({}), ['--sprache', 'en'], fehlt);
  assert.match(en.aus, /Continue with: node src\/main\.ts installieren --sprache en \(resumes/);
  const da = await lauf(anlage({ workflow: 'sprache = "de"\n' }), [], fehlt);
  assert.match(da.aus, /Weiter mit: node src\/main\.ts installieren \(setzt/);
});

test('installieren: PATH-Hinweis genau einmal, schon in Schritt 1 nach dem Anlegen des Befehls', async () => {
  const a = anlage({ workflow: 'x\n' });
  for (const r of [await lauf(a), await lauf(a)]) { // auch beim Fortsetzen
    assert.equal(r.aus.match(/liegt nicht in deinem PATH/g)?.length, 1);
    assert.ok(r.aus.indexOf('liegt nicht in deinem PATH') < r.aus.indexOf('Schritt 2/5'));
  }
});

test('installieren: AppArmor-Hinweis nur bei sysctl 1 und fehlendem Profil, mit vollständigen Befehlen, nie als Abbruch', async () => {
  const mit = (sysctl: string | null, profil: boolean, args: string[] = []) => lauf(anlage({ workflow: 'x\n' }), args, { sysctl: () => sysctl, bwrapProfil: () => profil });
  const datei = join(mkdtempSync(join(tmpdir(), 'inst-aa-')), 'a.json');
  writeFileSync(datei, '{}');
  const r = await mit('1', false, ['--antworten', datei]);
  assert.match(r.aus, /– AppArmor .*apt install apparmor-profiles && sudo cp \/usr\/share\/apparmor\/extra-profiles\/bwrap-userns-restrict \/etc\/apparmor\.d\/ && sudo apparmor_parser -r/);
  assert.match(r.aus, /Schritt 5\/5/);
  assert.match((await mit('1', false, ['--sprache', 'en', '--antworten', datei])).aus, /– AppArmor blocks .*apt install apparmor-profiles && sudo cp/);
  for (const [s, p] of [['1', true], ['0', false], [null, false]] as const) assert.doesNotMatch((await mit(s, p)).aus, /AppArmor/);
});

test('installieren geführt: AppArmor-Profil nach Rückfrage in Schritt 1 einrichten; Nein, Fehler und andere Distribution halten nicht an', async () => {
  const BEFEHLE = ['sudo apt update', 'sudo apt install apparmor-profiles', 'sudo cp /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/', 'sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict'];
  const mit = async (antwort: string, scheitert = '', os = 'ID=ubuntu\n') => {
    const rufe: string[] = [];
    let profil = false;
    const r = await lauf(anlage({ workflow: 'x\n' }), ['--sprache', 'de'], {
      sysctl: () => '1', bwrapProfil: () => profil, osRelease: () => os, fragen: async () => antwort,
      interaktiv: async (b, x) => { const c = [b, ...x].join(' '); rufe.push(c); if (scheitert && c.includes(scheitert)) return false; if (c.includes(' cp ')) profil = true; return true; },
    });
    assert.match(r.aus, /Schritt 2\/5/);
    return { rufe, aus: r.aus.slice(0, r.aus.indexOf('Schritt 2/5')) };
  };
  const ja = await mit('j');
  assert.deepEqual(ja.rufe, BEFEHLE);
  for (const b of BEFEHLE) assert.ok(ja.aus.includes(`    $ ${b}`), b); // vorher gezeigt
  assert.match(ja.aus, /✓ AppArmor-Profil für bwrap/);
  for (const r of [await mit(''), await mit('j', 'apt install')]) assert.match(r.aus, /⚠ AppArmor-Profil für bwrap fehlt weiter/);
  assert.deepEqual((await mit('')).rufe, []);
  assert.deepEqual((await mit('j', 'apt install')).rufe, BEFEHLE.slice(0, 2));
  const fedora = await mit('j', '', 'ID=fedora\n');
  assert.deepEqual(fedora.rufe, []);
  assert.match(fedora.aus, /– AppArmor sperrt/);
});

test('installieren: fehlt noch ein Paket, stehen die AppArmor-Befehle im Block „Installieren“, nicht als Hinweis darüber', async () => {
  const r = await lauf(anlage({ workflow: 'x\n' }), [], { sysctl: () => '1', bwrapProfil: () => false, finde: (n: string) => (n === 'gh' ? undefined : WERKZEUGE[n]) });
  assert.match(r.aus, /Installieren, dann erneut aufrufen:[\s\S]*AppArmor-Profil für bwrap [^\n]*\n    sudo apt update && sudo apt install apparmor-profiles && sudo cp/);
  assert.doesNotMatch(r.aus, /– AppArmor/);
});

// Stufe 6: ohne Terminal kann niemand sudo bedienen; der Abschluss nennt den offenen Session-Benutzer samt Befehl.
test('installieren --antworten: Session-Benutzer noch offen → Abschluss nennt den sudo-Befehl; eingerichtet → keine Zeile', async () => {
  for (const stand of ['offen', 'fertig'] as const) {
    const a = anlage({ workflow: ghWorkflow() });
    const datei = join(a.basis, 'antworten.json');
    writeFileSync(datei, '{}');
    const r = await lauf(a, ['--antworten', datei], { agent: async () => stand });
    durch(r, 0);
    assert.equal(/Noch offen:\n {2}Session-Benutzer agent einrichten: .*sudo bin\/setup-benutzer\.sh agent\)/.test(r.aus), stand === 'offen', r.aus);
  }
});

// Startsymbol: nur mit grafischer Sitzung, nach den Regeln der Unit, und nie ein Grund zum Abbruch.
const STARTER = (a: Anlage) => ({ starter: join(a.home, '.local', 'share', 'applications', 'dirigent.desktop'), bild: join(a.home, '.local', 'share', 'icons', 'hicolor', 'scalable', 'apps', 'dirigent.svg') });
test('installieren Startsymbol: mit Bildschirm angelegt, zweiter Lauf ändert nichts; ohne Bildschirm übersprungen', async () => {
  const a = anlage({ workflow: 'x\n' });
  const { starter, bild } = STARTER(a);
  const ohne = await lauf(a);
  durch(ohne, 1);
  assert.match(ohne.aus, /– Startsymbol: übersprungen, keine grafische Sitzung/);
  assert.equal(existsSync(join(a.home, '.local', 'share')), false);
  const mit = { bildschirm: () => true };
  durch(await lauf(a, [], mit), 1);
  assert.deepEqual([modus(starter), modus(bild)], [0o644, 0o644]);
  assert.equal(inhalt(bild), inhalt(fileURLToPath(new URL('./ui/symbol.svg', import.meta.url))));
  assert.match(inhalt(starter), /^# Erzeugt von .*\n\[Desktop Entry\]\nType=Application\nName=dirigent\n/);
  const z = inhalt(starter).split('\n');
  assert.ok(z.includes(`Exec="${a.wrapper}" oeffnen`) && z.includes(`Icon=${bild}`) && z.includes('Terminal=false'));
  assert.doesNotMatch(inhalt(starter), /#k=|http/); // kein Schlüssel, keine Adresse
  const vorher = [starter, bild].map((p) => statSync(p).mtimeMs);
  const r = await lauf(a, [], mit);
  assert.match(r.aus, /✓ Startsymbol: .*schon vorhanden\)/);
  assert.deepEqual([starter, bild].map((p) => statSync(p).mtimeMs), vorher);
});

test('installieren Startsymbol: fremde Datei bleibt ohne --force; Symlink auch mit --force; fremde Installation legt keines an; nie ein Abbruch', async () => {
  const mit = { bildschirm: () => true };
  const a = anlage({ workflow: 'x\n' });
  const { starter } = STARTER(a);
  mkdirSync(join(starter, '..'), { recursive: true });
  writeFileSync(starter, '[Desktop Entry]\nName=anderes\n');
  const r = await lauf(a, [], mit);
  durch(r, 1);
  assert.match(r.aus, /– Startsymbol: .*weicht ab \(--force ersetzt\)/);
  assert.equal(inhalt(starter), '[Desktop Entry]\nName=anderes\n');
  durch(await lauf(a, ['--force'], mit), 1);
  assert.match(inhalt(starter), /^Name=dirigent$/m);

  const b = anlage({ workflow: 'x\n' });
  mkdirSync(join(STARTER(b).starter, '..'), { recursive: true });
  symlinkSync(join(b.basis, 'ziel'), STARTER(b).starter);
  const rb = await lauf(b, ['--force'], mit);
  durch(rb, 1);
  assert.match(rb.aus, /⚠ Startsymbol nicht angelegt: .*dirigent\.desktop ist keine reguläre Datei/);
  assert.equal(existsSync(join(b.basis, 'ziel')), false);
  assert.ok(existsSync(b.unit));

  const c = anlage({ workflow: 'x\n' });
  mkdirSync(join(c.wrapper, '..'), { recursive: true });
  writeFileSync(c.wrapper, `#!/bin/sh\nexec '${NODE}' '/anderswo/dirigent/src/main.ts' "$@"\n`);
  durch(await lauf(c, [], mit), 1);
  assert.equal(existsSync(STARTER(c).starter), false);
});
