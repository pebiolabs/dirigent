import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parse } from 'smol-toml';
import { pruefeWorkflowText } from './config.ts';
import { mergeVorschlag } from './doctor.ts';
import { erzeugeWorkflow, initCli, pruefeZielProjekt, schreibeWorkflow, SCHRITT5_ALS, type InitDeps, type Werte } from './init.ts';
import type { Angebot } from './modelle.ts';

const DIR = fileURLToPath(new URL('..', import.meta.url));
const FM = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/;
const vorlage = (sp: 'de' | 'en') => readFileSync(join(DIR, `WORKFLOW.example.${sp}.md`), 'utf8');
const teile = (inhalt: string) => { const m = FM.exec(inhalt)!; return { kopf: m[1], rumpf: m[2], toml: parse(m[1]) as Record<string, any> }; };
process.env.GIT_ALLOW_PROTOCOL = 'file'; // der Dialog holt origin/<basis>: hier nie aus dem Netz
const git = (cwd: string, ...a: string[]) => execFileSync('git', a, { cwd, stdio: 'ignore' });

// Commit mit diesen Dateien; ref: nur dorthin schreiben (Arbeitsbaum und Zweig bleiben leer).
function legeRef(repo: string, ref: string, dateien: Record<string, string>) {
  const env = { ...process.env, GIT_INDEX_FILE: join(mkdtempSync(join(tmpdir(), 'dirigent-index-')), 'index'), GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@example.invalid', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@example.invalid' };
  const g = (args: string[], input?: string) => execFileSync('git', args, { cwd: repo, env, input, encoding: 'utf8', stdio: ['pipe', 'pipe', 'ignore'] }).trim();
  g(['read-tree', '--empty']);
  for (const [n, t] of Object.entries(dateien)) g(['update-index', '--add', '--cacheinfo', `100644,${g(['hash-object', '-w', '--stdin'], t)},${n}`]);
  g(['update-ref', ref, g(['commit-tree', '-m', 'x', g(['write-tree'])])]);
}

// Wegwerf-Repo mit GitHub-origin (nie abgerufen), optional mit Lockfile.
function testRepo(lock?: string) {
  const basis = mkdtempSync(join(tmpdir(), 'dirigent-init-'));
  const repo = join(basis, 'repo');
  mkdirSync(repo);
  git(repo, 'init', '-q');
  git(repo, 'remote', 'add', 'origin', 'https://github.com/beispiel/repo.git');
  if (lock) writeFileSync(join(repo, lock), '');
  return { basis, repo };
}

const werte = (repo: string, extra: Partial<Werte> = {}): Werte => ({
  repo, basis_zweig: 'main', worktrees: `${repo}-worktrees`, aufbau: 'pnpm install --frozen-lockfile', tracker_url: 'https://tracker.example.com',
  projekt: 'ABC', login: 'tester', isolation: 'docker-sperre', zeitzone: 'Europe/Paris', port: 9000, ...extra,
});
const HOST = () => ({ hostRamGb: 64, kerne: 16 });
const ANGEBOT: Angebot = {
  claude: { modelle: ['opus', 'sonnet', 'haiku'], hinweis: 'feste_aliasse' },
  codex: { modelle: ['m-a', 'm-b'] },
  agy: { modelle: ['g-a'] },
  lokal: { 'http://127.0.0.1:11434/v1': { modelle: [], fehler: 'zeitlimit' } },
};

// initCli mit Antwort-Datei, injiziertem Host und doctor; gibt Exit-Code, Ausgabe und Ziel zurück.
async function lauf(antworten: Record<string, unknown>, o: { args?: string[]; ziel?: string; deps?: Partial<InitDeps> } = {}) {
  const ord = mkdtempSync(join(tmpdir(), 'dirigent-init-ziel-'));
  const ziel = o.ziel ?? join(ord, 'WORKFLOW.md');
  const datei = join(ord, 'antworten.json');
  writeFileSync(datei, JSON.stringify(antworten));
  const zeilen: string[] = [];
  const code = await initCli([ziel, '--sprache', 'de', '--antworten', datei, ...(o.args ?? [])], {
    dirigentDir: DIR, standardZiel: join(ord, 'nie.md'), host: HOST, env: { LANG: 'de_DE.UTF-8', USER: 'tester' },
    hat: () => true, doctor: async () => ({ ok: true, zeilen: ['✓ alles'] }), angebot: async () => ANGEBOT, ausgabe: (s) => zeilen.push(s), ...o.deps,
  });
  return { code, aus: zeilen.join('\n'), ziel };
}

for (const sp of ['de', 'en'] as const) {
  test(`init ${sp}: Werte im Kopf, Kommentare erhalten, Rumpf bytegleich bei main, Inhalt gültig`, () => {
    const { repo } = testRepo();
    const { inhalt } = erzeugeWorkflow(vorlage(sp), werte(repo));
    const { e } = pruefeWorkflowText(inhalt);
    assert.equal(e.repo, repo);
    assert.equal(e.worktrees, `${repo}-worktrees`);
    assert.equal(e.aufbau, 'pnpm install --frozen-lockfile');
    assert.equal(e.basis_zweig, 'main');
    assert.equal(e.isolation, 'docker-sperre');
    assert.equal(e.zeitzone, 'Europe/Paris');
    assert.equal(e.port, 9000);
    assert.deepEqual(e.freigabe_logins, ['tester']);
    assert.equal(e.tracker.url, 'https://tracker.example.com');
    assert.equal(e.tracker.projekt, 'ABC');
    const alt = teile(vorlage(sp));
    const neu = teile(inhalt);
    assert.equal(neu.rumpf, alt.rumpf);
    // Zeile für Zeile: Kommentarzeilen identisch (auskommentierte Optionen bleiben aus), Inline-Kommentare identisch.
    const a = alt.kopf.split('\n');
    const n = neu.kopf.split('\n');
    assert.equal(n.length, a.length);
    const komm = (z: string) => (z.trimStart().startsWith('#') ? z : (/\s#\s.*$/.exec(z)?.[0] ?? ''));
    for (let i = 0; i < a.length; i++) assert.equal(komm(n[i]), komm(a[i]), `Zeile ${i + 1}`);
    assert.deepEqual(Object.keys(neu.toml).sort(), Object.keys(alt.toml).sort());
  });

  test(`init ${sp}: Basiszweig develop auch im Rumpf, sonst Rumpf unverändert`, () => {
    const { repo } = testRepo();
    const { inhalt } = erzeugeWorkflow(vorlage(sp), werte(repo, { basis_zweig: 'develop' }));
    const alt = teile(vorlage(sp));
    const neu = teile(inhalt);
    assert.equal(pruefeWorkflowText(inhalt).e.basis_zweig, 'develop');
    assert.match(alt.rumpf, /\bmain\b/); // Vorlage nennt main fest …
    assert.doesNotMatch(neu.rumpf, /\bmain\b/); // … das Ergebnis nicht mehr
    assert.match(neu.rumpf, /`origin\/develop`/);
    assert.match(neu.rumpf, /--base develop`/);
    assert.equal(neu.rumpf.replace(/develop/g, 'main'), alt.rumpf);
  });
}

test('init: Einschleus-Versuche werden escaped oder abgewiesen, keine zusätzlichen Schlüssel', async () => {
  const { repo } = testRepo();
  const altKeys = JSON.stringify(Object.keys(teile(vorlage('de')).toml).sort());
  for (const boese of ['a"b', 'x\\"]\n[evil]', '] # [tracker]', 'wert" # kommentar', '"""\nmehr = 1\n"""', 'a\\', "'''"]) {
    const enthaeltSteuer = /[\x00-\x1f]/.test(boese);
    const r = await lauf({ repo, login: boese, aufbau: `echo ${boese}`, als_benutzer: '-' });
    if (enthaeltSteuer) {
      assert.equal(r.code, 1, boese);
      assert.match(r.aus, /Steuerzeichen/);
      assert.equal(existsSync(r.ziel), false);
      continue;
    }
    assert.equal(r.code, 0, `${boese}\n${r.aus}`);
    const { toml } = teile(readFileSync(r.ziel, 'utf8'));
    assert.deepEqual(toml.freigabe_logins, [boese]);
    assert.equal(toml.aufbau, `echo ${boese}`);
    assert.equal(JSON.stringify(Object.keys(toml).sort()), altKeys);
    assert.deepEqual(Object.keys(toml.tracker).sort(), Object.keys(teile(vorlage('de')).toml.tracker).sort());
  }
});

test('init: ungültige Antworten → Exit 1, nichts geschrieben', async () => {
  const { repo } = testRepo();
  for (const [a, muster] of [
    [{ repo, port: 0 }, /port/], [{ repo, port: '70000' }, /port/], [{ repo, port: 1.5 }, /port/], [{ repo, isolation: 'aus' }, /isolation/],
    [{ repo, sprache: 'fr' }, /sprache|de/], [{ repo, unbekannt: 1 }, /unbekannt/], [{ repo, projekt: 'A-B' }, /projekt/],
    [{ repo, basis_zweig: 'a..b' }, /basis_zweig/], [{ repo, worktrees: join(repo, 'wt') }, /worktrees/], [{ repo, tracker_url: 'ftp://x' }, /tracker_url/],
    [{ repo, zeitzone: 'Mond/Basis' }, /zeitzone/], [{ repo, bau_peak_gb: '-3' }, /bau_peak_gb/], [{ repo, login: ['x'] }, /login/],
    [{ repo: join(repo, 'fehlt') }, /repo/],
  ] as [Record<string, unknown>, RegExp][]) {
    const r = await lauf(a, { args: a.sprache ? ['--sprache', String(a.sprache)] : [] });
    assert.equal(r.code, 1, JSON.stringify(a));
    assert.match(r.aus, muster);
    assert.equal(existsSync(r.ziel), false);
  }
});

test('init: Repo ohne Git oder ohne origin → Exit 1', async () => {
  const ohneGit = mkdtempSync(join(tmpdir(), 'dirigent-init-leer-'));
  assert.match((await lauf({ repo: ohneGit })).aus, /kein Git-Repo/);
  const ohneOrigin = join(ohneGit, 'r');
  mkdirSync(ohneOrigin);
  git(ohneOrigin, 'init', '-q');
  const r = await lauf({ repo: ohneOrigin });
  assert.equal(r.code, 1);
  assert.match(r.aus, /origin/);
});

test('init: bestehendes Ziel ohne --force bleibt bytegleich; mit --force ersetzt, Modus bleibt; Symlink abgewiesen', async () => {
  const { repo, basis } = testRepo();
  const ziel = join(basis, 'WORKFLOW.md');
  writeFileSync(ziel, 'alt\n');
  chmodSync(ziel, 0o640);
  const r1 = await lauf({ repo }, { ziel });
  assert.equal(r1.code, 1);
  assert.match(r1.aus, /existiert bereits/);
  assert.equal(readFileSync(ziel, 'utf8'), 'alt\n');

  const r2 = await lauf({ repo }, { ziel, args: ['--force'] });
  assert.equal(r2.code, 0, r2.aus);
  assert.equal(pruefeWorkflowText(readFileSync(ziel, 'utf8')).e.repo, repo);
  assert.equal(statSync(ziel).mode & 0o777, 0o640);

  const link = join(basis, 'link.md');
  symlinkSync(ziel, link);
  const r3 = await lauf({ repo }, { ziel: link, args: ['--force'] });
  assert.equal(r3.code, 1);
  assert.match(r3.aus, /keine reguläre Datei/);
});

test('init: Kapazität aus bau_peak_gb und Host; ohne Angabe Vorlagenwerte; Rechenfehler → Vorlagenwerte + Meldung', async () => {
  const { repo } = testRepo();
  const { schlageKapazitaetVor } = await import('./kapazitaet.ts');
  const soll = schlageKapazitaetVor({ ...HOST(), bauPeakGb: 2 });
  const r = await lauf({ repo, bau_peak_gb: '2' });
  assert.equal(r.code, 0, r.aus);
  assert.equal(statSync(r.ziel).mode & 0o777, 0o600);
  const e = pruefeWorkflowText(readFileSync(r.ziel, 'utf8')).e;
  for (const k of ['max_parallel', 'max_bau', 'min_ram_gb', 'min_ram_bau_gb', 'ram_high_bau_gb'] as const) assert.equal(e[k], soll[k], k);
  assert.match(r.aus, /Kapazität \(Vorschlag/);

  const vk = teile(vorlage('de')).toml;
  const ohne = pruefeWorkflowText(readFileSync((await lauf({ repo })).ziel, 'utf8')).e;
  assert.equal(ohne.max_parallel, vk.max_parallel);
  assert.equal(ohne.max_bau, vk.max_bau);
  assert.equal(ohne.min_ram_gb, vk.min_ram_gb);
  assert.equal(ohne.ram_high_bau_gb, undefined);

  const klein = await lauf({ repo, bau_peak_gb: 4 }, { deps: { host: () => ({ hostRamGb: 1.5, kerne: 2 }) } });
  assert.equal(klein.code, 0, klein.aus);
  assert.match(klein.aus, /Kapazität nicht berechnet .*nutzbar/);
  const ek = pruefeWorkflowText(readFileSync(klein.ziel, 'utf8')).e;
  assert.equal(ek.max_parallel, vk.max_parallel);
  assert.equal(ek.min_ram_bau_gb, undefined);
});

// Stufe 3 (N12/N16, C6 neu): im Installer-Modus keine eigenen Abschlusszeilen; das macht Schritt 5 des Installers.
test('init ausInstaller: nur „Geschrieben“, kein doctor, keine Modelle, keine Kapazität, kein alsFehlt, keine nächsten Schritte', async () => {
  const { repo } = testRepo();
  const gerufen: string[] = [];
  const mit = await lauf({ ...werte(repo), isolation: 'streng', als_benutzer: 'dirigent-gibtsnicht', bau_peak_gb: 2 });
  const ohne = await lauf({ ...werte(repo), isolation: 'streng', als_benutzer: 'dirigent-gibtsnicht', bau_peak_gb: 2 }, { deps: {
    ausInstaller: true, portFrei: async () => 'frei',
    doctor: async () => { gerufen.push('doctor'); return { ok: true, zeilen: [] }; }, angebot: async () => { gerufen.push('angebot'); return ANGEBOT; },
  } });
  assert.equal(ohne.code, 0, ohne.aus);
  assert.match(mit.aus, /Nächste Schritte:/);
  assert.match(mit.aus, /gibt es noch nicht/);
  assert.equal(ohne.aus, `Geschrieben: ${ohne.ziel}`);
  assert.deepEqual(gerufen, []);
  assert.equal(pruefeWorkflowText(readFileSync(ohne.ziel, 'utf8')).e.als_benutzer, 'dirigent-gibtsnicht'); // vollständige WORKFLOW.md
});

test('init: kein TTY ohne --antworten → Fehler mit Hinweis, nichts geschrieben', async () => {
  const ord = mkdtempSync(join(tmpdir(), 'dirigent-init-tty-'));
  const zeilen: string[] = [];
  const code = await initCli([join(ord, 'W.md'), '--sprache', 'de'], { dirigentDir: DIR, standardZiel: '', istTty: false, ausgabe: (s) => zeilen.push(s), env: {} });
  assert.equal(code, 1);
  assert.match(zeilen.join('\n'), /--antworten/);
  assert.equal(existsSync(join(ord, 'W.md')), false);
});

test('init: doctor nicht ok → Datei geschrieben, Exit 0, klarer Hinweis, kein Token-Wert in der Ausgabe', async () => {
  const { repo } = testRepo();
  const wert = 'nicht-ausgeben-123';
  const r = await lauf({ repo }, { deps: {
    env: { LANG: 'de_DE.UTF-8', USER: 'tester', YOUTRACK_TOKEN: wert },
    doctor: async () => ({ ok: false, zeilen: ['✗ YOUTRACK_TOKEN: fehlt', 'Nicht bereit: siehe ✗.'] }),
  } });
  assert.equal(r.code, 0);
  assert.ok(existsSync(r.ziel));
  assert.match(r.aus, /Datei geschrieben, es fehlt noch: siehe ✗/);
  assert.match(r.aus, /~\/\.config\/dirigent\/env/);
  assert.match(r.aus, /setup-youtrack\.sh/);
  assert.doesNotMatch(r.aus, new RegExp(wert));
  assert.doesNotMatch(readFileSync(r.ziel, 'utf8'), new RegExp(wert));
});

test('init Dialog: Vorschläge aus Repo (origin/HEAD, Lockfile), Enter übernimmt, Fehler fragt erneut; Strg+C schreibt nichts', async () => {
  const { repo, basis } = testRepo('yarn.lock');
  git(repo, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/develop');
  const fragenGesehen: string[] = [];
  const eingaben = ['', 'youtrack', '/gibt/es/nicht', '', '', '', '', '', '', '', '', '', 'abc', '', '']; // Stufe 3: Tracker vor Repo
  const zeilen: string[] = [];
  const ziel = join(basis, 'WORKFLOW.md');
  const deps: InitDeps = {
    dirigentDir: DIR, standardZiel: '', cwd: repo, host: HOST, env: { USER: 'tester' }, ausgabe: (s) => zeilen.push(s),
    doctor: async () => ({ ok: true, zeilen: [] }),
    angebot: async () => ANGEBOT,
    fragen: async (f) => { fragenGesehen.push(f); return eingaben.shift() ?? ''; },
  };
  assert.equal(await initCli([ziel, '--sprache', 'de'], deps), 0, zeilen.join('\n'));
  const alle = fragenGesehen.join('\n');
  assert.match(alle, new RegExp(`Pfad zum Git-Repo \\[${repo}\\]`));
  assert.match(alle, /Tracker: [^\n]*\(github = GitHub Issues, youtrack\): /); // ohne Vorgabe
  assert.match(alle, /Basiszweig \[develop\]/);
  assert.match(alle, /\(aufbau\) \[yarn install --frozen-lockfile\]/);
  assert.match(zeilen.join('\n'), /✗ Ordner existiert nicht/);
  assert.match(zeilen.join('\n'), /✗ ganze Zahl/); // Port „abc“ → erneut gefragt
  const e = pruefeWorkflowText(readFileSync(ziel, 'utf8')).e;
  assert.equal(e.basis_zweig, 'develop');
  assert.equal(e.worktrees, `${repo}-worktrees`);
  assert.equal(e.aufbau, 'yarn install --frozen-lockfile');
  assert.deepEqual(e.freigabe_logins, ['tester']);

  const ziel2 = join(basis, 'W2.md');
  const abbruch = await initCli([ziel2, '--sprache', 'en'], { ...deps, fragen: async () => { throw new DOMException('abgebrochen', 'AbortError'); } });
  assert.equal(abbruch, 1);
  assert.equal(existsSync(ziel2), false);
});

test('init: Platzhalter-Pfad zu bin/zweitmeinung.sh im Rumpf wird durch den dirigent-Ordner ersetzt (de und en)', () => {
  const { basis, repo } = testRepo();
  for (const sp of ['de', 'en'] as const) {
    const v = vorlage(sp);
    assert.match(teile(v).rumpf, /\/(?:pfad\/zu|path\/to)\/dirigent\/bin\/zweitmeinung\.sh/); // die Vorlage nennt den Platzhalter wirklich
    const { inhalt } = erzeugeWorkflow(v, werte(repo), undefined, '/opt/werkzeug/dirigent');
    const rumpf = teile(inhalt).rumpf;
    assert.ok(rumpf.includes('`/opt/werkzeug/dirigent/bin/zweitmeinung.sh {{ablage}}`'), sp);
    assert.doesNotMatch(rumpf, /\/(?:pfad\/zu|path\/to)\/dirigent\//);
    // sonst bytegleich: zurückersetzt ist der Rumpf wieder der der Vorlage
    assert.equal(rumpf.replaceAll('/opt/werkzeug/dirigent/bin/', sp === 'de' ? '/pfad/zu/dirigent/bin/' : '/path/to/dirigent/bin/'), teile(v).rumpf);
    assert.throws(() => erzeugeWorkflow(v, werte(repo), undefined, '/opt/a`b'), /unzulässige Zeichen/);
    // Leerzeichen, $() und ' im Pfad: als ein Shell-Argument in einfachen Anführungszeichen, nichts davon wird ausführbar
    const boese = teile(erzeugeWorkflow(v, werte(repo), undefined, "/opt/mein ordner/$(id)/it's").inhalt).rumpf;
    assert.ok(boese.includes("`'/opt/mein ordner/$(id)/it'\\''s/bin/zweitmeinung.sh' {{ablage}}`"), sp);
  }
  void basis;
});

test('init: schreibeWorkflow ohne force legt exklusiv und vollständig an, überschreibt nie (auch keinen Symlink), hinterlässt keine temporäre Datei', () => {
  const ord = mkdtempSync(join(tmpdir(), 'dirigent-init-schreib-'));
  const ziel = join(ord, 'WORKFLOW.md');
  schreibeWorkflow(ziel, 'neu\n', false);
  assert.equal(readFileSync(ziel, 'utf8'), 'neu\n');
  assert.equal(statSync(ziel).mode & 0o777, 0o600);
  assert.throws(() => schreibeWorkflow(ziel, 'anders\n', false), /existiert bereits/);
  assert.equal(readFileSync(ziel, 'utf8'), 'neu\n');
  const fremd = join(ord, 'fremd.md');
  writeFileSync(fremd, 'fremd\n');
  const verweis = join(ord, 'verweis.md');
  symlinkSync(fremd, verweis);
  assert.throws(() => schreibeWorkflow(verweis, 'anders\n', false), /existiert bereits/);
  assert.equal(readFileSync(fremd, 'utf8'), 'fremd\n');
  assert.deepEqual(readdirSync(ord).sort(), ['WORKFLOW.md', 'fremd.md', 'verweis.md']);
});

test('init: Modelle je Anbieter als unverbindliche Zeilen (de/en); Abfragefehler ändert den Exit-Code nicht', async () => {
  const { repo } = testRepo();
  const r = await lauf({ repo });
  assert.equal(r.code, 0, r.aus);
  assert.match(r.aus, /Modelle je Anbieter \(unverbindlich; Auswahl später in den Einstellungen/);
  assert.match(r.aus, /claude: 3 Modelle \(feste Aliasse, Verbindung ungeprüft\)/);
  assert.match(r.aus, /codex: 2 Modelle/);
  assert.match(r.aus, /agy: 1 Modelle/);
  assert.match(r.aus, /lokal http:\/\/127\.0\.0\.1:11434\/v1: Zeitlimit/);
  const en = await lauf({ repo, sprache: 'en' }, { args: ['--sprache', 'en'] });
  assert.match(en.aus, /Models per provider .*status page settings/);
  let gesehen: unknown;
  const kaputt = await lauf({ repo }, { deps: { angebot: async (e) => { gesehen = e; throw new Error('roher CLI-Text geheim'); } } });
  assert.equal(kaputt.code, 0, kaputt.aus);
  assert.equal((gesehen as { repo?: string }).repo, repo); // bekommt die geprüfte, geschriebene WORKFLOW
  assert.match(kaputt.aus, /Modelle je Anbieter nicht abfragbar/);
  assert.doesNotMatch(kaputt.aus, /roher CLI-Text/);
});

test('init: alte Antwort-Datei ohne pruefer: [] ohne codex im PATH, mit codex die Kette der Vorlage', async () => {
  const { repo } = testRepo();
  const ohne = await lauf({ repo }, { deps: { hat: () => false } });
  assert.equal(ohne.code, 0, ohne.aus);
  assert.deepEqual(pruefeWorkflowText(readFileSync(ohne.ziel, 'utf8')).e.zweitmeinung.pruefer, []);
  const mit = await lauf({ repo });
  assert.deepEqual(pruefeWorkflowText(readFileSync(mit.ziel, 'utf8')).e.zweitmeinung.pruefer.map((p) => p.name), ['codex']);
});

test('init: als_benutzer – „-“ und leer ohne Benutzer mit Warnsatz, gesetzt als Zeile nach isolation, ungültig oder ohne „streng“ abgewiesen, fehlender Benutzer nur Hinweis', async () => {
  const { repo } = testRepo();
  for (const [als_benutzer, isolation] of [['-', 'streng'], ['', 'streng'], ['-', 'docker-sperre']]) {
    const leer = await lauf({ repo, isolation, als_benutzer });
    assert.equal(leer.code, 0, leer.aus);
    const { e } = pruefeWorkflowText(readFileSync(leer.ziel, 'utf8'));
    assert.deepEqual([e.als_benutzer, e.isolation], [undefined, isolation]);
    assert.doesNotMatch(leer.aus, /setup-benutzer/);
    assert.match(leer.aus, /^⚠ Ohne eigenen Session-Benutzer arbeitet die Session mit deinen Rechten: .* mit Branch-Schutz\.$/m);
  }
  const mit = await lauf({ repo, isolation: 'streng', als_benutzer: 'dirigent-gibtsnicht' });
  assert.equal(mit.code, 0, mit.aus);
  const inhalt = readFileSync(mit.ziel, 'utf8');
  assert.match(inhalt, /^isolation = "streng" .*\nsession_benutzer = "dirigent-gibtsnicht"\n# isolation_pfade/m);
  assert.equal(pruefeWorkflowText(inhalt).e.als_benutzer, 'dirigent-gibtsnicht');
  assert.match(mit.aus, /Benutzer dirigent-gibtsnicht gibt es noch nicht\. Anlegen mit: sudo bin\/setup-benutzer\.sh dirigent-gibtsnicht/);
  const da = await lauf({ repo, isolation: 'streng', als_benutzer: 'nobody' });
  assert.equal(da.code, 0, da.aus);
  assert.doesNotMatch(da.aus, /gibt es noch nicht|⚠|setup-benutzer/);
  for (const [a, muster] of [[{ als_benutzer: 'Agent' }, /session_benutzer: kein gültiger Linux-Benutzername/], [{ als_benutzer: 'agent', isolation: 'docker-sperre' }, /session_benutzer: nur mit Isolation/]] as const) {
    const r = await lauf({ repo, isolation: 'streng', ...a });
    assert.equal(r.code, 1, JSON.stringify(a));
    assert.match(r.aus, muster);
    assert.equal(existsSync(r.ziel), false);
  }
  for (const sp of ['de', 'en'] as const) assert.equal(pruefeWorkflowText(erzeugeWorkflow(vorlage(sp), werte(repo, { isolation: 'streng', als_benutzer: 'agent' })).inhalt).e.als_benutzer, 'agent');
});

test('init Antwort-Datei: früherer Name als_benutzer gibt dieselbe WORKFLOW.md, geschrieben wird nur session_benutzer; beide verschieden → Fehler', async () => {
  const { repo } = testRepo();
  const basis = { repo, isolation: 'streng', pruefung: 'npm test' };
  const datei = async (a: Record<string, unknown>) => { const r = await lauf({ ...basis, ...a }); assert.equal(r.code, 0, r.aus); return readFileSync(r.ziel, 'utf8'); };
  const neu = await datei({ session_benutzer: 'agent' });
  assert.match(neu, /^session_benutzer = "agent"\npruefung = "npm test"$/m);
  assert.doesNotMatch(neu, /als_benutzer/);
  assert.equal(await datei({ als_benutzer: 'agent' }), neu);
  assert.equal(await datei({ als_benutzer: 'agent', session_benutzer: 'agent' }), neu);
  const beide = await lauf({ ...basis, als_benutzer: 'agent', session_benutzer: '-' });
  assert.equal(beide.code, 1);
  assert.match(beide.aus, /session_benutzer und als_benutzer .* verschieden/);
  assert.equal(existsSync(beide.ziel), false);
});

// GitHub Schritt 4: feste Erwartung aus d795d20 (test/init-youtrack.<sp>.md, erzeugt mit dem alten Code). Einzig erlaubte Unterschiede:
// der neue GitHub-Block (Marker „# >>> “ … „# <<< “), der Kommentar der Zeile typ = "youtrack" (nannte „nur YouTrack“) und die
// eingerückten Kommentar-Fortsetzungen unter # als_benutzer (Stufe 1: Session-Benutzer ohne GitHub-Zugang).
// Stufe 3: Kommentar der Zeile aufbau nennt „leer = kein Aufbau“ (K7).
const ohneNeues = (s: string) => s.replace(/^# >>> [\s\S]*?^# <<< .*\n/m, '').replace(/^typ = "youtrack".*$/m, 'typ = "youtrack"').replace(/^# {30,}# .*\n/gm, '').replace(/^(aufbau = "[^"]*").*$/m, '$1');
const YT_WERTE: Werte = {
  repo: '/srv/beispiel/repo', basis_zweig: 'main', worktrees: '/srv/beispiel/repo-worktrees', aufbau: 'pnpm install --frozen-lockfile',
  tracker_url: 'https://tracker.example.com', projekt: 'ABC', login: 'tester', isolation: 'streng', zeitzone: 'Europe/Paris', port: 9000,
};
for (const sp of ['de', 'en'] as const) {
  test(`init ${sp}: YouTrack-Ausgabe bytegleich zur festen Erwartung aus d795d20 (bis auf GitHub-Block und typ-Kommentar)`, () => {
    const alt = readFileSync(join(DIR, 'test', `init-youtrack.${sp}.md`), 'utf8');
    const neu = erzeugeWorkflow(vorlage(sp), YT_WERTE, undefined, '/opt/dirigent').inhalt;
    assert.equal(neu.match(/^# >>> /gm)?.length, 1);
    assert.equal(neu.match(/^# <<< /gm)?.length, 1);
    assert.notEqual(neu, alt); // der Block ist wirklich da
    assert.equal(ohneNeues(neu), ohneNeues(alt));
    assert.equal(pruefeWorkflowText(neu).e.tracker.typ, 'youtrack');
  });

  test(`init ${sp}: GitHub-Block ersetzt [tracker], Ergebnis gültig, keine YouTrack-Schlüssel`, () => {
    const { inhalt } = erzeugeWorkflow(vorlage(sp), { ...YT_WERTE, login: 'dashboard', github_repo: 'Beispiel/Repo', als_benutzer: 'agent' });
    const { e } = pruefeWorkflowText(inhalt);
    assert.equal(e.tracker.typ, 'github');
    assert.equal(e.tracker.typ === 'github' && e.tracker.repo, 'beispiel/repo');
    assert.deepEqual(e.freigabe_logins, ['dashboard']);
    assert.equal(e.als_benutzer, 'agent');
    const tr = teile(inhalt).toml.tracker as Record<string, unknown>;
    for (const k of ['url', 'feld_agent', 'wert_plan', 'status_feld', 'phase_feld', 'link_reihenfolge']) assert.equal(k in tr, false, k);
    assert.doesNotMatch(inhalt, /^# (>>>|<<<) /m);
    assert.equal(inhalt.match(/^\[tracker\]$/gm)?.length, 1);
    // N1: mit als_benutzer (Pflicht bei GitHub) ruft die Session als A zweitmeinung.sh ohne Pfad auf (liegt in code/<hash>/bin im PATH);
    // sonst bleibt der Rumpf bytegleich zur Vorlage, auch mit dirigentDir.
    // Stufe 1: mit als_benutzer zusätzlich Schritt 5 ohne Push und PR (der Dienst übernimmt per Bundle).
    const vr = teile(vorlage(sp)).rumpf;
    assert.equal(teile(inhalt).rumpf, vr.replace(/\/(?:pfad\/zu|path\/to)\/dirigent\/bin\/zweitmeinung\.sh/, 'zweitmeinung.sh').replace(/^5\. \*\*PR:\*\* .*$/m, SCHRITT5_ALS[sp]));
    assert.doesNotMatch(teile(inhalt).rumpf, /git push -u|gh pr create|"pr":/);
    // Feld und Regel zur Inbetriebnahme mit und ohne als_benutzer.
    for (const r of [teile(inhalt).rumpf, teile(erzeugeWorkflow(vorlage(sp), YT_WERTE).inhalt).rumpf]) {
      assert.match(r, /^5\. .*"ergebnis":"review".*"inbetriebnahme":\[…\]/m);
      assert.match(r, sp === 'de' ? /gelten erst nach einem echten Lauf als in Betrieb; ein Test gegen eine Attrappe ist kein Beleg/ : /counts as in operation only after a real run; a test against a mock is no proof/);
    }
    assert.match(teile(inhalt).rumpf, sp === 'de' ? /Push und PR übernimmt dirigent; `git push` und `gh` sind gesperrt/ : /dirigent pushes and opens the PR; `git push` and `gh` are blocked/);
    assert.match(teile(erzeugeWorkflow(vorlage(sp), YT_WERTE).inhalt).rumpf, /^5\. \*\*PR:\*\* `git push -u origin agent\/\{\{ticket\}\}`, `gh pr create --base main`/m); // ohne als_benutzer wie bisher
    assert.throws(() => erzeugeWorkflow(vorlage(sp).replace(/^5\. \*\*PR:\*\* .*$/m, '5. anders'), { ...YT_WERTE, login: 'dashboard', github_repo: 'o/r', als_benutzer: 'agent' }), /Schritt 5/);
    assert.equal(teile(erzeugeWorkflow(vorlage(sp), { ...YT_WERTE, login: 'dashboard', github_repo: 'Beispiel/Repo', als_benutzer: 'agent' }, undefined, '/opt/dirigent').inhalt).rumpf.includes('`zweitmeinung.sh {{ablage}}`'), true);
    assert.equal(teile(erzeugeWorkflow(vorlage(sp), YT_WERTE, undefined, '/opt/dirigent').inhalt).rumpf.includes('`/opt/dirigent/bin/zweitmeinung.sh {{ablage}}`'), true); // YouTrack ohne als_benutzer wie bisher
  });

  test(`init ${sp}: N4 Prüfer-Kette leer oder wie in der Vorlage (codex)`, () => {
    const mit = pruefeWorkflowText(erzeugeWorkflow(vorlage(sp), YT_WERTE, undefined, undefined, undefined).inhalt).e;
    const ohne = erzeugeWorkflow(vorlage(sp), YT_WERTE, undefined, undefined, []).inhalt;
    assert.deepEqual(mit.zweitmeinung.pruefer.map((p) => p.name), ['codex']);
    assert.deepEqual(pruefeWorkflowText(ohne).e.zweitmeinung.pruefer, []);
    assert.throws(() => erzeugeWorkflow(vorlage(sp).replace('pruefer = [{ name = "codex" }]', 'pruefer = []'), YT_WERTE, undefined, undefined, []), /pruefer/);
  });
}

test('init: GitHub-Block fehlend, doppelt oder nicht auskommentiert → harter Fehler', () => {
  const gh = (v: string) => erzeugeWorkflow(v, { ...YT_WERTE, login: 'dashboard', github_repo: 'o/r', als_benutzer: 'agent' });
  const v = vorlage('de');
  assert.throws(() => gh(v.replace(/^# >>> .*\n/m, '')), /GitHub-Block/);
  assert.throws(() => gh(v.replace(/^# <<< .*\n/m, '')), /GitHub-Block/);
  const block = /^# >>> [\s\S]*?^# <<< .*\n/m.exec(v)![0];
  assert.throws(() => gh(v.replace(block, block + block)), /GitHub-Block/);
  assert.throws(() => gh(v.replace('# laeuft = "In Progress"', 'laeuft = "In Progress"')), /nicht auskommentierte Zeile/);
});

test('init Antwort-Datei github: Repo-Vorschlag aus origin, als_benutzer Pflicht (Vorschlag dirigent-agent), streng, Freigabe im Dashboard', async () => {
  const { repo } = testRepo();
  git(repo, 'remote', 'set-url', 'origin', 'git@github.com:Beispiel/Ziel.git');
  const r = await lauf({ repo, tracker: 'github', tracker_url: 'wird-ignoriert', isolation: 'docker-sperre' });
  assert.equal(r.code, 0, r.aus);
  const { e } = pruefeWorkflowText(readFileSync(r.ziel, 'utf8'));
  assert.equal(e.tracker.typ === 'github' && e.tracker.repo, 'beispiel/ziel');
  assert.equal(e.isolation, 'streng');
  assert.equal(e.als_benutzer, 'dirigent-agent');
  assert.deepEqual(e.freigabe_logins, ['dashboard']);
  assert.match(r.aus, /node src\/main\.ts installieren: führt durch Session-Benutzer/);
  assert.doesNotMatch(r.aus, /YOUTRACK_TOKEN|setup-youtrack/);
  for (const als_benutzer of ['', '-']) {
    const ohne = await lauf({ repo, tracker: 'github', als_benutzer });
    assert.equal(ohne.code, 1);
    assert.match(ohne.aus, /session_benutzer: bei tracker github Pflicht/);
  }
  const falsch = await lauf({ repo, tracker: 'github', github_repo: 'nur-ein-teil' });
  assert.equal(falsch.code, 1);
  assert.match(falsch.aus, /github_repo: nur besitzer\/name/);
  const tr = await lauf({ repo, tracker: 'jira' });
  assert.match(tr.aus, /tracker: nur „youtrack“ oder „github“/);
  // Ohne GitHub-origin kein Vorschlag: dann muss github_repo gesetzt sein.
  git(repo, 'remote', 'set-url', 'origin', 'https://anderswo.example/o/r.git');
  assert.equal((await lauf({ repo, tracker: 'github' })).code, 1);
  assert.equal((await lauf({ repo, tracker: 'github', github_repo: 'o/r' })).code, 0);
});

// YouTrack im Dialog: zweistufig (J/n, dann Name mit Vorgabe dirigent-agent); ein Nein zeigt den Warnsatz und will bestätigt sein.
async function dialog(antwort: (frage: string) => string, sprache: 'de' | 'en' = 'de', host: InitDeps['host'] = HOST, origin?: string) {
  const { repo, basis } = testRepo();
  if (origin) git(repo, 'remote', 'set-url', 'origin', origin);
  const ziel = join(basis, 'WORKFLOW.md');
  const gesehen: string[] = [];
  const zeilen: string[] = [];
  const code = await initCli([ziel, '--sprache', sprache], {
    dirigentDir: DIR, standardZiel: '', cwd: repo, host, env: { USER: 'tester' }, ausgabe: (s) => zeilen.push(s),
    doctor: async () => ({ ok: true, zeilen: [] }), angebot: async () => ANGEBOT,
    fragen: async (f) => { gesehen.push(f); return antwort(f) || (/^Tracker/.test(f) ? 'youtrack' : ''); },
  });
  const e = code === 0 ? pruefeWorkflowText(readFileSync(ziel, 'utf8')).e : undefined;
  return { code, gesehen, e, aus: zeilen.join('\n') };
}

test('init Dialog YouTrack streng: „eigener Benutzer?“ J (Enter) → Name mit Vorgabe dirigent-agent; n → Warnsatz und Bestätigung; ungültig fragt erneut', async () => {
  const ja = await dialog((f) => (/^Isolation/.test(f) ? 'streng' : ''));
  assert.equal(ja.code, 0, ja.aus);
  assert.ok(ja.gesehen.includes('Sessions unter eigenem Linux-Benutzer laufen lassen? (empfohlen) [J/n]: '));
  assert.ok(ja.gesehen.some((f) => /^Name des Session-Benutzers .*\[dirigent-agent\]: $/.test(f)), ja.gesehen.join('\n'));
  assert.equal(ja.e?.als_benutzer, 'dirigent-agent');

  const name = await dialog((f) => (/^Isolation/.test(f) ? 'streng' : /^Name des/.test(f) ? 'agent-x' : ''));
  assert.equal(name.e?.als_benutzer, 'agent-x');

  let n = 0;
  const nein = await dialog((f) => (/^Isolation/.test(f) ? 'streng' : /\[J\/n\]/.test(f) ? (n++ === 0 ? 'vielleicht' : 'n') : /^Trotzdem ohne/.test(f) ? 'j' : ''));
  assert.equal(nein.code, 0, nein.aus);
  assert.match(nein.aus, /✗ nur j oder n/);
  assert.equal(nein.e?.als_benutzer, undefined);
  assert.ok(!nein.gesehen.some((f) => /^Name des/.test(f)));
  assert.match(nein.aus, /⚠ Ohne eigenen Session-Benutzer arbeitet die Session mit deinen Rechten: Sie kann mit deinem GitHub-Login pushen und mergen/);

  // Nicht bestätigt (Enter = nein): zurück zur ersten Frage, dort gilt wieder die Vorgabe. „-“ ist im Dialog kein Name.
  let m = 0, k = 0;
  const doch = await dialog((f) => (/^Isolation/.test(f) ? 'streng' : /\[J\/n\]/.test(f) ? (m++ === 0 ? 'n' : '') : /^Name des/.test(f) ? (k++ === 0 ? '-' : '') : ''));
  assert.equal(doch.e?.als_benutzer, 'dirigent-agent');
  assert.equal(doch.gesehen.filter((f) => /^Trotzdem ohne/.test(f)).length, 1);
  assert.match(doch.aus, /✗ kein gültiger Linux-Benutzername/);

  const en = await dialog((f) => (/^Isolation/.test(f) ? 'streng' : ''), 'en');
  assert.ok(en.gesehen.includes('Run sessions as their own Linux user? (recommended) [Y/n]: '));
  assert.equal(en.e?.als_benutzer, 'dirigent-agent');
  const enNein = await dialog((f) => (/^Isolation/.test(f) ? 'streng' : /\[Y\/n\]/.test(f) ? 'n' : f === 'Set up without a session user of its own anyway? [y/N]: ' ? 'y' : ''), 'en');
  assert.equal(enNein.e?.als_benutzer, undefined);
  assert.match(enNein.aus, /⚠ Without a session user of its own the session works with your rights: it can push and merge with your GitHub login/);
});

test('init Dialog YouTrack docker-sperre: eigener Benutzer auch dort Vorgabe (setzt streng, sagt es); bestätigtes Nein lässt docker-sperre stehen', async () => {
  const ja = await dialog((f) => (/^Isolation/.test(f) ? 'docker-sperre' : ''));
  assert.equal(ja.code, 0, ja.aus);
  assert.ok(ja.gesehen.some((f) => /setzt isolation = "streng" statt "docker-sperre"\) \[J\/n\]/.test(f)), ja.gesehen.join('\n'));
  assert.deepEqual([ja.e?.als_benutzer, ja.e?.isolation], ['dirigent-agent', 'streng']);
  const nein = await dialog((f) => (/^Isolation/.test(f) ? 'docker-sperre' : /\[J\/n\]/.test(f) ? 'n' : /^Trotzdem ohne/.test(f) ? 'j' : ''));
  assert.deepEqual([nein.e?.als_benutzer, nein.e?.isolation], [undefined, 'docker-sperre']);
  assert.match(nein.aus, /⚠ Ohne eigenen Session-Benutzer/);
});

test('init Antwort-Datei YouTrack ohne als_benutzer → Vorgabe dirigent-agent mit streng, sudo-Befehl genannt; docker-sperre → Abbruch mit beiden Auswegen', async () => {
  const { repo } = testRepo();
  const r = await lauf({ repo });
  assert.equal(r.code, 0, r.aus);
  const { e } = pruefeWorkflowText(readFileSync(r.ziel, 'utf8'));
  assert.deepEqual([e.als_benutzer, e.isolation, e.tracker.typ], ['dirigent-agent', 'streng', 'youtrack']);
  assert.doesNotMatch(r.aus, /⚠/);
  let da = true;
  try { execFileSync('id', ['-u', 'dirigent-agent'], { stdio: 'ignore' }); } catch { da = false; }
  if (!da) assert.match(r.aus, /Nächste Schritte:[\s\S]*sudo bin\/setup-benutzer\.sh dirigent-agent\n {2}4\. node src\/main\.ts doctor/);

  for (const [args, muster] of [[[], /isolation = "docker-sperre" geht nicht .*session_benutzer = "-"/], [['--sprache', 'en'], /isolation = "docker-sperre" does not work .*session_benutzer = "-"/]] as [string[], RegExp][]) {
    const x = await lauf({ repo, isolation: 'docker-sperre' }, { args });
    assert.equal(x.code, 1);
    assert.match(x.aus, muster);
    assert.equal(existsSync(x.ziel), false);
  }
});

// origin außerhalb von GitHub: der Dienst könnte den Stand der Session nicht übergeben (dieselbe Erkennung wie doctor).
test('init YouTrack, origin nicht auf GitHub: Antwort-Datei ohne als_benutzer → Abbruch mit beiden Auswegen, mit „-“ geschrieben; Dialog ohne Frage, mit Grund und Warnsatz', async () => {
  const { repo } = testRepo();
  for (const url of ['git@gitlab.com:o/r.git', 'https://nutzer:geheim@github.com/o/r.git']) {
    git(repo, 'remote', 'set-url', 'origin', url);
    for (const [args, muster] of [[[], /✗ origin zeigt nicht auf GitHub\..*origin auf GitHub.*session_benutzer = "-"/], [['--sprache', 'en'], /✗ origin does not point to GitHub\..*origin on GitHub.*session_benutzer = "-"/]] as [string[], RegExp][]) {
      const r = await lauf({ repo }, { args });
      assert.equal(r.code, 1, r.aus);
      assert.match(r.aus, muster);
      assert.doesNotMatch(r.aus, /geheim/);
      assert.equal(existsSync(r.ziel), false);
    }
    const ohne = await lauf({ repo, als_benutzer: '-' });
    assert.equal(ohne.code, 0, ohne.aus);
    assert.equal(pruefeWorkflowText(readFileSync(ohne.ziel, 'utf8')).e.als_benutzer, undefined);
  }
  for (const [sp, grund] of [['de', /⚠ origin zeigt nicht auf GitHub\..*Darum wird ohne eigenen Session-Benutzer eingerichtet\. Ohne eigenen Session-Benutzer arbeitet die Session mit deinen Rechten/],
    ['en', /⚠ origin does not point to GitHub\..*sets up without a session user of its own\. Without a session user of its own the session works with your rights/]] as const) {
    const d = await dialog(() => '', sp, HOST, 'git@gitlab.com:o/r.git');
    assert.equal(d.code, 0, d.aus);
    assert.match(d.aus, grund);
    assert.ok(!d.gesehen.some((f) => /\[J\/n\]|\[Y\/n\]|Trotzdem ohne|anyway|Session-Benutzers|session user/.test(f)), d.gesehen.join('\n'));
    assert.deepEqual([d.e?.als_benutzer, d.e?.isolation], [undefined, 'streng']);
  }
});

test('init Antwort-Datei ohne als_benutzer, Vorlage mit Codex-Planer oder freigebbare_workflows → Abbruch mit beiden Auswegen; mit „-“ geschrieben', async () => {
  const { repo } = testRepo();
  for (const [neu, grund] of [
    ['[rollen.planer]\nanbieter = "codex"\n\n[tracker]\n', /\[rollen\.planer\] anbieter = "codex" geht mit session_benutzer noch nicht.*nimm "claude" oder "lokal"/],
    ['freigebbare_workflows = ["scan.yml"]\n\n[tracker]\n', /freigebbare_workflows geht nicht mit session_benutzer.*Schlüssel entfernen oder leer lassen/],
  ] as const) {
    const dir = mkdtempSync(join(tmpdir(), 'dirigent-init-vorlage-'));
    writeFileSync(join(dir, 'WORKFLOW.example.de.md'), vorlage('de').replace('\n[tracker]\n', () => `\n${neu}`));
    const r = await lauf({ repo, pruefer: 'claude' }, { deps: { dirigentDir: dir } });
    assert.equal(r.code, 1, r.aus);
    assert.match(r.aus, grund);
    assert.match(r.aus, /mit session_benutzer = "-" ausdrücklich ohne ihn einrichten/);
    assert.equal(existsSync(r.ziel), false);
    const ohne = await lauf({ repo, pruefer: 'claude', als_benutzer: '-' }, { deps: { dirigentDir: dir } });
    assert.equal(ohne.code, 0, ohne.aus);
  }
});

// ── Stufe 3: Schritt 3 des Installers (init im Installer-Modus) ──
// Dialog im Installer-Modus mit GitHub: Reihenfolge tracker → besitzer/name → Rechte → Klon-Ordner (~/<name>) → Basis (default_branch) → …;
// Zeitzone und bau_peak_gb ohne Frage, Name des Session-Benutzers und Prüfbefehl als letzte Fragen.
async function installerDialog(o: { antwort?: (f: string) => string; github?: InitDeps['github']; portFrei?: InitDeps['portFrei']; home?: string; klone?: InitDeps['klone']; repos?: InitDeps['repos'] } = {}) {
  const basis = mkdtempSync(join(tmpdir(), 'dirigent-init-inst-'));
  const home = o.home ?? join(basis, 'home');
  mkdirSync(home, { recursive: true });
  const ziel = join(basis, 'WORKFLOW.md');
  const gesehen: string[] = [];
  const zeilen: string[] = [];
  const geklont: string[] = [];
  const code = await initCli([ziel, '--sprache', 'de'], {
    dirigentDir: DIR, standardZiel: '', cwd: basis, host: HOST, env: { USER: 'tester' }, ausgabe: (s) => zeilen.push(s), home,
    ausInstaller: true, github: o.github ?? (async () => 'develop'), repos: o.repos ?? (() => []), portFrei: o.portFrei ?? (async () => 'frei'),
    klone: o.klone ?? (async (r, p) => { geklont.push(`${r} ${p}`); return true; }),
    fragen: async (f) => { gesehen.push(f); return o.antwort?.(f) || (/^Tracker/.test(f) ? 'github' : /^GitHub-Repo/.test(f) ? 'Beispiel/Ziel' : ''); },
  });
  const e = code === 0 ? pruefeWorkflowText(readFileSync(ziel, 'utf8')).e : undefined;
  return { code, gesehen, e, aus: zeilen.join('\n'), home, basis, geklont };
}

test('init ausInstaller github: Repos des Kontos als Liste, Nummer oder besitzer/name; ohne Schreibrecht erneut mit Liste; Abfrage gescheitert = nur Eingabe', async () => {
  const repos = () => Array.from({ length: 25 }, (_, i) => `Beispiel/r${i + 1}`);
  const wahl = (...a: string[]) => (f: string) => (/^GitHub-Repo/.test(f) ? a.shift()! : '');
  const r = await installerDialog({ repos, antwort: wahl('2') });
  assert.equal(r.e?.repo, join(r.home, 'r2'), r.aus);
  assert.match(r.aus, /zuletzt bearbeitete zuerst:\n   1\) Beispiel\/r1\n   2\) Beispiel\/r2\n/);
  assert.match(r.aus, /20\) Beispiel\/r20/);
  assert.doesNotMatch(r.aus, /r21/);
  assert.ok(r.gesehen.some((f) => f.startsWith('GitHub-Repo der Issues (Nummer aus der Liste oder besitzer/name)')));
  assert.equal((await installerDialog({ repos, antwort: wahl('0', '21', 'Beispiel/r24') })).e?.repo?.endsWith('/r24'), true);
  const nein = await installerDialog({ repos, antwort: wahl('1', '3'), github: async (x) => { if (x === 'Beispiel/r1') throw new Error('Issues aus'); return 'main'; } });
  assert.deepEqual(nein.geklont, [`Beispiel/r3 ${join(nein.home, 'r3')}`]);
  const ohne = await installerDialog({ repos: () => { throw new Error('kein Netz'); } });
  assert.equal(ohne.code, 0, ohne.aus);
  assert.ok(ohne.gesehen.some((f) => f.startsWith('GitHub-Repo der Issues (besitzer/name)')));
  assert.doesNotMatch(ohne.aus, /zuletzt bearbeitete/);
});

test('init ausInstaller github: Fragenreihenfolge, Rechte geprüft, Klon angeboten (~/<name>), Basis aus default_branch, Name und Prüfbefehl zuletzt', async () => {
  const r = await installerDialog();
  assert.equal(r.code, 0, r.aus);
  const kurz = r.gesehen.map((f) => f.split(' (')[0].split(' [')[0]);
  assert.deepEqual(kurz, ['Tracker: Woher kommen die Tickets?', 'GitHub-Repo der Issues', 'Ordner für den Klon des Ziel-Repos', 'Basiszweig', 'Ordner für Worktrees', 'Befehl für Abhängigkeiten', 'Port der Status-Seite', 'Auswahl', 'Eigener Linux-Benutzer für die Sessions', 'Prüfbefehl vor jeder Übernahme']);
  assert.ok(r.gesehen.some((f) => f.includes(`[~/Ziel]`)), r.gesehen.join('\n'));
  assert.ok(r.gesehen.some((f) => /^Basiszweig \[develop\]/.test(f)));
  assert.match(r.aus, /✓ Beispiel\/Ziel: erreichbar, Issues an, Schreibrecht \(nötig sind Issues, Pull requests, Contents und Actions/);
  assert.deepEqual(r.geklont, [`Beispiel/Ziel ${join(r.home, 'Ziel')}`]);
  assert.equal(r.e?.repo, join(r.home, 'Ziel'));
  assert.equal(r.e?.worktrees, join(r.home, 'Ziel-worktrees'));
  assert.equal(r.e?.aufbau, ''); // ohne Lockdatei (N8): kein geratenes npm ci
  assert.equal(r.e?.basis_zweig, 'develop');
  assert.equal(r.e?.zeitzone, Intl.DateTimeFormat().resolvedOptions().timeZone);
  assert.equal(r.e?.als_benutzer, 'dirigent-agent');
});

test('init ausInstaller github: fehlende Rechte → Hinweis und neue Frage; vorhandener Klon mit anderem origin → erneut gefragt; passender Klon ohne Klonen', async () => {
  let n = 0;
  const rechte = await installerDialog({ github: async () => { if (n++ === 0) throw Object.assign(new Error('x'), { keinPush: true }); return 'main'; } });
  assert.equal(rechte.code, 0, rechte.aus);
  assert.match(rechte.aus, /✗ Beispiel\/Ziel: der gh-Login hat kein Schreibrecht/);
  assert.equal(rechte.gesehen.filter((f) => f.startsWith('GitHub-Repo')).length, 2);
  const { basis, repo } = testRepo('pnpm-lock.yaml');
  git(repo, 'remote', 'set-url', 'origin', 'https://github.com/Fremd/Repo.git');
  const passend = join(basis, 'passend');
  mkdirSync(passend);
  git(passend, 'init', '-q');
  git(passend, 'remote', 'add', 'origin', 'git@github.com:beispiel/ziel.git');
  writeFileSync(join(passend, 'pnpm-lock.yaml'), '');
  let pfadFragen = 0;
  const r = await installerDialog({ antwort: (f) => (/^Tracker/.test(f) ? 'github' : /^GitHub-Repo/.test(f) ? 'Beispiel/Ziel' : /^Ordner für den Klon/.test(f) ? (pfadFragen++ === 0 ? repo : passend) : '') });
  assert.equal(r.code, 0, r.aus);
  assert.match(r.aus, /✗ .*repo ist ein Git-Repo mit anderem origin \(erwartet github\.com\/Beispiel\/Ziel\); anderen Pfad wählen/);
  assert.deepEqual(r.geklont, []);
  assert.equal(r.e?.repo, passend);
  assert.equal(r.e?.aufbau, 'pnpm install --frozen-lockfile');
});

// C7: nur EADDRINUSE sucht weiter (bis 65535), andere Fehler → Vorgabe mit Hinweis; auch ein eingegebener Port wird geprüft.
test('init ausInstaller: Port-Kollision → nächster freier als Vorgabe; eingegebener belegter Port fragt erneut; Probefehler → Vorgabe', async () => {
  const belegt = new Set([8741, 8742, 9100]);
  let portFragen = 0;
  const r = await installerDialog({
    portFrei: async (p) => (belegt.has(p) ? 'belegt' : 'frei'),
    antwort: (f) => (/^Tracker/.test(f) ? 'github' : /^GitHub-Repo/.test(f) ? 'Beispiel/Ziel' : /^Port/.test(f) ? (portFragen++ === 0 ? '9100' : '') : ''),
  });
  assert.equal(r.code, 0, r.aus);
  assert.ok(r.gesehen.some((f) => f === 'Port der Status-Seite [8743]: '), r.gesehen.join('\n'));
  assert.match(r.aus, /✗ Port 9100 ist belegt/);
  assert.equal(r.e?.port, 8743);
  const fehler = await installerDialog({ portFrei: async () => 'fehler' });
  assert.match(fehler.aus, /– Port 8741 nicht prüfbar; Vorgabe ohne Suche/);
  assert.equal(fehler.e?.port, 8741);
});

// K6: --antworten {repo, tracker: github} ohne github_repo bleibt kompatibel; fehlender Klon und fehlende Rechte brechen nicht ab.
test('init ausInstaller --antworten: kein Klon-Aufruf (nur Befehl), Rechte nur als Hinweis, ~/ gegen HOME aufgelöst', async () => {
  const basis = mkdtempSync(join(tmpdir(), 'dirigent-init-instant-'));
  const home = join(basis, 'h');
  mkdirSync(home);
  const r = await lauf({ tracker: 'github', github_repo: 'o/r', repo: '~/ziel', worktrees: '~/wt', aufbau: '' }, { deps: {
    ausInstaller: true, home, portFrei: async () => 'frei', github: async () => { throw new Error('gh nicht angemeldet'); },
    klone: async () => { throw new Error('darf nicht klonen'); },
  } });
  assert.equal(r.code, 0, r.aus);
  assert.match(r.aus, /– gh nicht angemeldet/);
  assert.match(r.aus, new RegExp(`– Klon fehlt noch: gh repo clone o/r ${join(home, 'ziel')}`));
  const e = pruefeWorkflowText(readFileSync(r.ziel, 'utf8')).e;
  assert.equal(e.repo, join(home, 'ziel'));
  assert.equal(e.worktrees, join(home, 'wt'));
  assert.equal(e.aufbau, ''); // ausdrücklich leer bleibt gültig
  // Ohne aufbau in der Antwort-Datei und ohne Klon: nicht still "" schreiben, sondern abbrechen.
  const ohne = await lauf({ tracker: 'github', github_repo: 'o/r', repo: '~/ziel' }, { deps: { ausInstaller: true, home, portFrei: async () => 'frei', github: async () => 'main' } });
  assert.equal(ohne.code, 1, ohne.aus);
  assert.match(ohne.aus, /✗ aufbau nicht ableitbar, Klon fehlt: klonen oder aufbau in --antworten angeben\nNichts geschrieben\./);
  assert.equal(existsSync(ohne.ziel), false);
});

// Codex Runde 1 (hoch): Klon abgelehnt oder gescheitert → init bricht vor weiteren Fragen und vor dem Schreiben ab; erneuter Aufruf fragt neu.
test('init ausInstaller github: Klon abgelehnt/gescheitert → Abbruch ohne Schreiben und ohne weitere Fragen; Wiederaufruf mit Klon geht durch', async () => {
  const nein = await installerDialog({ klone: async () => false });
  assert.equal(nein.code, 1, nein.aus);
  assert.match(nein.aus, /✗ Ohne Klon kann der Aufbau nicht aus der Lockdatei bestimmt werden; erneut dirigent installieren\nNichts geschrieben\./);
  assert.equal(existsSync(join(nein.basis, 'WORKFLOW.md')), false);
  assert.ok(!nein.gesehen.some((f) => /^Basiszweig|^Befehl für Abhängigkeiten|^Port/.test(f)), nein.gesehen.join('\n'));
  const wieder = await installerDialog({ home: nein.home, klone: async (_r, pfad) => { mkdirSync(pfad, { recursive: true }); writeFileSync(join(pfad, 'package-lock.json'), ''); return true; } });
  assert.equal(wieder.code, 0, wieder.aus);
  assert.equal(wieder.e?.aufbau, 'npm ci'); // nach dem Klon aus der Lockdatei
});

// N7: der Vorschlag für das Ziel-Repo ist nie der dirigent-Ordner selbst (init aus dem dirigent-Ordner gestartet).
test('init: Repo-Vorschlag nie der dirigent-Ordner; aufbau ohne Lockdatei leer', async () => {
  const { repo } = testRepo();
  writeFileSync(join(repo, 'WORKFLOW.example.de.md'), vorlage('de')); // dieses Repo spielt den dirigent-Ordner
  const ord = mkdtempSync(join(tmpdir(), 'dirigent-init-selbst-'));
  const gesehen: string[] = [];
  await initCli([join(ord, 'W.md'), '--sprache', 'de'], {
    dirigentDir: repo, standardZiel: '', cwd: repo, host: HOST, env: { USER: 't' }, ausgabe: () => {},
    fragen: async (f) => { gesehen.push(f); if (gesehen.length > 1) throw new DOMException('ende', 'AbortError'); return 'youtrack'; },
  });
  assert.equal(gesehen[1], 'Pfad zum Git-Repo: ', gesehen.join('\n')); // keine Vorgabe
  const r = await lauf({ repo: testRepo().repo });
  assert.equal(pruefeWorkflowText(readFileSync(r.ziel, 'utf8')).e.aufbau, '');
});

// C2/v4: Projektprüfung des Installers gegen echte Git-Repos (lokales Bare-origin; GitHub-Fälle ohne Netz bis zur origin-Prüfung).
test('pruefeZielProjekt: fehlt/leer (GitHub: gh repo clone, YouTrack: Hinweis), kein Git, anderer origin, abgebrochen, leeres Remote, Basis fehlt, ok', () => {
  const basis = mkdtempSync(join(tmpdir(), 'dirigent-ziel-'));
  const yt = (repo: string, extra: object = {}) => ({ repo, basis_zweig: 'main', tracker: { typ: 'youtrack' }, ...extra }) as unknown as Parameters<typeof pruefeZielProjekt>[0];
  const gh = (repo: string) => ({ repo, basis_zweig: 'main', tracker: { typ: 'github', repo: 'o/r' }, als_benutzer: 'agent' }) as unknown as Parameters<typeof pruefeZielProjekt>[0];
  const fehlt = join(basis, 'fehlt');
  assert.deepEqual(pruefeZielProjekt(gh(fehlt), 'de'), { grund: `Ziel-Projekt fehlt unter ${fehlt}`, klonen: ['repo', 'clone', 'o/r', fehlt] });
  mkdirSync(join(basis, 'leer'));
  assert.equal(pruefeZielProjekt(yt(join(basis, 'leer')), 'de')?.hinweis, `git clone <url> ${join(basis, 'leer')}`);
  writeFileSync(join(basis, 'datei'), 'x');
  mkdirSync(join(basis, 'nichtgit'));
  writeFileSync(join(basis, 'nichtgit', 'x'), '');
  assert.match(pruefeZielProjekt(yt(join(basis, 'nichtgit')), 'de')!.grund, /kein Git-Repo, Ordner prüfen oder anderen Pfad wählen/);
  const fremd = join(basis, 'fremd');
  mkdirSync(fremd);
  git(fremd, 'init', '-q');
  git(fremd, 'remote', 'add', 'origin', 'https://github.com/anders/repo.git');
  assert.match(pruefeZielProjekt(gh(fremd), 'en')!.grund, /different origin \(expected github\.com\/o\/r\)/);
  // YouTrack ohne als_benutzer: beliebiger Git-Server (hier ein lokales Bare-Repo) ist erlaubt.
  git(basis, 'init', '-q', '--bare', 'leer.git');
  const leerKlon = join(basis, 'leerklon');
  mkdirSync(leerKlon);
  git(leerKlon, 'init', '-q');
  git(leerKlon, 'remote', 'add', 'origin', join(basis, 'leer.git'));
  assert.match(pruefeZielProjekt(yt(leerKlon), 'de')!.grund, /Repo braucht mindestens einen Commit auf dem Basiszweig/);
  const quelle = join(basis, 'quelle');
  mkdirSync(quelle);
  git(quelle, 'init', '-q', '-b', 'main');
  git(quelle, '-c', 'user.name=t', '-c', 'user.email=t@t', 'commit', '-q', '--allow-empty', '-m', 'eins');
  git(basis, 'clone', '-q', '--bare', quelle, 'voll.git');
  const halb = join(basis, 'halb');
  mkdirSync(halb);
  git(halb, 'init', '-q');
  git(halb, 'remote', 'add', 'origin', join(basis, 'voll.git'));
  assert.match(pruefeZielProjekt(yt(halb), 'de')!.grund, /Klon abgebrochen \(kein HEAD\); Ordner entfernen, dann erneut/);
  git(basis, 'clone', '-q', join(basis, 'voll.git'), 'gut');
  assert.equal(pruefeZielProjekt(yt(join(basis, 'gut')), 'de'), undefined);
  assert.deepEqual(pruefeZielProjekt(yt(join(basis, 'gut'), { basis_zweig: 'develop' }), 'de'), { grund: 'Basiszweig origin/develop fehlt lokal', hinweis: `git -C ${join(basis, 'gut')} fetch origin develop` });
  // YouTrack mit als_benutzer: origin muss auf GitHub zeigen.
  assert.match(pruefeZielProjekt(yt(join(basis, 'gut'), { als_benutzer: 'agent' }), 'de')!.grund, /origin für session_benutzer nur über HTTPS\/GitHub/);
  rmSync(basis, { recursive: true, force: true });
});

// Auswahl „Wer prüft die Pläne?“ (Schritt 3 des Installers).
const kette = (e?: { zweitmeinung: { pruefer: object[] } }) => e?.zweitmeinung.pruefer.map((x) => ({ ...x })); // smol-toml: Objekte ohne Prototyp
test('init Dialog: „Wer prüft die Pläne?“ Enter = Claude mit sonnet, ohne Nachfrage; Zeichen für gefundene Programme (de/en)', async () => {
  const de = await dialog(() => '');
  assert.equal(de.code, 0, de.aus);
  assert.deepEqual(kette(de.e), [{ name: 'claude', modell: 'sonnet' }]);
  assert.match(de.aus, /Wer prüft die Pläne\?[^\n]*\n  1  Claude [^\n]*\(sonnet\); kein weiteres Programm nötig\n  2  Codex \(auf diesem Rechner (nicht )?gefunden\)/);
  assert.ok(de.gesehen.includes('Auswahl (1-4) [1]: '));
  assert.ok(!de.gesehen.some((f) => /^Modell des Prüfers/.test(f)));
  const en = await dialog(() => '', 'en');
  assert.match(en.aus, /Who reviews the plans\?/);
  assert.deepEqual(kette(en.e), [{ name: 'claude', modell: 'sonnet' }]);
});

test('init Dialog: codex, agy und lokal; ungültige Wahl, Planer-Modell und kaputte Adresse fragen erneut', async () => {
  const wahl = (w: string, rest: Record<string, string[]> = {}) => dialog((f) => (/^Auswahl/.test(f) ? w : (Object.entries(rest).find(([k]) => f.startsWith(k))?.[1].shift() ?? '')));
  assert.deepEqual(kette((await wahl('2')).e), [{ name: 'codex' }]);
  for (const w of ['agy', 'carbon']) assert.deepEqual(kette((await wahl(w)).e), [{ name: 'agy', modell: 'gemini-4-carbon-medium' }]); // carbon: alter Name
  const lokal = await wahl('4', { 'Adresse des lokalen': ['ftp://x', 'http://127.0.0.1:1234/v1'], 'Modell des Prüfers': ['', 'opus', 'qwen"3'] });
  assert.deepEqual(kette(lokal.e), [{ name: 'lokal', modell: 'qwen"3', url: 'http://127.0.0.1:1234/v1' }]);
  assert.match(lokal.aus, /✗ keine http/);
  assert.match(lokal.aus, /✗ darf nicht leer sein/);
  assert.match(lokal.aus, /✗ opus ist das Modell des Planers/);
  const folge = ['5', 'toString', '1'];
  const falsch = await dialog((f) => (/^Auswahl/.test(f) ? folge.shift()! : ''));
  assert.equal(falsch.aus.match(/✗ nur 1 bis 4/g)?.length, 2);
});

test('init --antworten: pruefer, pruefer_modell, pruefer_url; Fehler bricht ab, nichts geschrieben', async () => {
  const { repo } = testRepo();
  const mit = async (a: Record<string, unknown>) => { const r = await lauf({ repo, ...a }); return r.code === 0 ? kette(pruefeWorkflowText(readFileSync(r.ziel, 'utf8')).e) : r.aus; };
  assert.deepEqual(await mit({ pruefer: 'claude' }), [{ name: 'claude', modell: 'sonnet' }]);
  assert.deepEqual(await mit({ pruefer: 1, pruefer_modell: 'fable' }), [{ name: 'claude', modell: 'fable' }]);
  assert.deepEqual(await mit({ pruefer: 'codex', pruefer_modell: 'gpt-x' }), [{ name: 'codex', modell: 'gpt-x' }]);
  assert.deepEqual(await mit({ pruefer: 'lokal', pruefer_modell: 'qwen' }), [{ name: 'lokal', modell: 'qwen', url: 'http://127.0.0.1:11434/v1' }]);
  assert.match(String(await mit({ pruefer: 'cursor' })), /pruefer: nur 1 bis 4/);
  assert.match(String(await mit({ pruefer: 'claude', pruefer_modell: 'opus' })), /pruefer_modell: opus ist das Modell des Planers/);
  assert.match(String(await mit({ pruefer: 'lokal' })), /pruefer_modell: darf nicht leer sein/);
  const gh = await lauf({ repo, tracker: 'github', github_repo: 'o/r', pruefer: 'claude' });
  assert.deepEqual(kette(pruefeWorkflowText(readFileSync(gh.ziel, 'utf8')).e), [{ name: 'claude', modell: 'sonnet' }]);
});

test('init Dialog: wenig RAM senkt die Startschwelle sichtbar, sonst bleibt die Vorlage; Antwort-Datei unverändert', async () => {
  const bei = async (hostRamGb: number) => { const r = await dialog(() => '', 'de', () => ({ hostRamGb, kerne: 4 })); return { ...r, k: [r.e?.min_ram_gb, r.e?.max_parallel, r.e?.max_bau, r.e?.ram_high_bau_gb] }; };
  const klein = await bei(6.2);
  assert.deepEqual(klein.k, [2, 1, 1, undefined]);
  assert.match(klein.aus, /Rechner hat 6\.2 GB RAM: min_ram_gb = 2 statt 8, max_parallel = 1/);
  assert.deepEqual((await bei(8)).k, [3, 1, 1, undefined]);
  assert.equal((await bei(12.9)).k[0], 7);
  const gross = await bei(13);
  assert.deepEqual(gross.k, [8, 2, 1, undefined]);
  assert.doesNotMatch(gross.aus, /GB RAM/);
  const winzig = await bei(1.5); // kein Vorschlag möglich: Vorlagenwert, Hinweis; doctor meldet es rot
  assert.equal(winzig.k[0], 8);
  assert.match(winzig.aus, /Kapazität nicht berechnet/);
  const { repo } = testRepo();
  const alt = await lauf({ repo }, { deps: { host: () => ({ hostRamGb: 6.2, kerne: 4 }) } });
  assert.equal(pruefeWorkflowText(readFileSync(alt.ziel, 'utf8')).e.min_ram_gb, 8);
});

test('init ausInstaller: Fehler der Kapazitätsrechnung bleibt sichtbar', async () => {
  const { repo } = testRepo();
  const r = await lauf({ repo, bau_peak_gb: 4 }, { deps: { ausInstaller: true, portFrei: async () => 'frei', host: () => ({ hostRamGb: 1.5, kerne: 2 }) } });
  assert.equal(r.code, 0, r.aus);
  assert.match(r.aus, /Kapazität nicht berechnet .*nutzbar/);
});

// Echtes git mit lokalem origin: gelesen wird origin/<basis>, nie der Arbeitsbaum.
test('mergeVorschlag: pull_request-Workflow (.yml/.yaml) auf origin/<basis> → 2, nur Deploy oder kein Ordner → 1; Klon oder origin/<basis> fehlt → keine Aussage', async () => {
  const WF = '.github/workflows/';
  const mit = async (dateien: Record<string, string>) => {
    const { repo, basis } = testRepo();
    const origin = join(basis, 'origin.git');
    git(basis, 'init', '-q', '--bare', origin);
    git(repo, 'remote', 'set-url', 'origin', origin);
    legeRef(origin, 'refs/heads/main', dateien);
    return mergeVorschlag(repo, 'main');
  };
  assert.deepEqual(await mit({ [`${WF}ci.yml`]: 'on:\n  pull_request:\n    branches: [main]\n' }), { wahl: '2', datei: 'ci.yml' });
  assert.deepEqual(await mit({ [`${WF}test.yaml`]: 'on: [push, pull_request]\n' }), { wahl: '2', datei: 'test.yaml' });
  assert.deepEqual(await mit({ [`${WF}a.yml`]: 'on: pull_request_target\n' }), { wahl: '2', datei: 'a.yml' });
  assert.deepEqual(await mit({ [`${WF}deploy.yml`]: 'on:\n  push:\n    branches: [main]\njobs:\n  d:\n    if: github.event_name == \'pull_request\'\n', [`${WF}x.yml`]: '# on: pull_request\non: workflow_dispatch\n', [`${WF}n.txt`]: 'on: pull_request' }), { wahl: '1' });
  assert.deepEqual(await mit({ 'README.md': 'x' }), { wahl: '1' }); // kein .github/workflows
  const { basis, repo } = testRepo();
  assert.deepEqual(await mergeVorschlag(join(basis, 'fehlt'), 'main'), { wahl: '' });
  mkdirSync(join(basis, 'leer'));
  assert.deepEqual(await mergeVorschlag(join(basis, 'leer'), 'main'), { wahl: '' });
  assert.deepEqual(await mergeVorschlag(repo, 'main'), { wahl: '' }); // origin nicht erreichbar, nie geholt
});

test('mergeVorschlag: Fetch holt den neuen Stand ohne Hooks; scheitert er, gilt das vorhandene origin/<basis> als veraltet; der Arbeitsbaum zählt nie', async () => {
  const { repo, basis } = testRepo();
  const origin = join(basis, 'origin.git');
  git(basis, 'init', '-q', '--bare', origin);
  git(repo, 'remote', 'set-url', 'origin', origin);
  const marke = join(basis, 'marke');
  writeFileSync(join(repo, '.git/hooks/reference-transaction'), `#!/bin/sh\ntouch ${marke}\n`, { mode: 0o755 });
  mkdirSync(join(repo, '.github/workflows'), { recursive: true });
  writeFileSync(join(repo, '.github/workflows/lokal.yml'), 'on: pull_request\n');
  legeRef(origin, 'refs/heads/main', { a: '1' });
  assert.deepEqual(await mergeVorschlag(repo, 'main'), { wahl: '1' });
  legeRef(origin, 'refs/heads/main', { '.github/workflows/ci.yml': 'on: pull_request\n' });
  // Der laufende Dienst hält gerade die Sperre auf origin/main: doctor braucht sie nicht, fasst die Ref nicht an und lässt keine eigene zurück.
  mkdirSync(join(repo, '.git/refs/remotes/origin'), { recursive: true });
  const sperre = join(repo, '.git/refs/remotes/origin/main.lock');
  writeFileSync(sperre, '');
  assert.deepEqual(await mergeVorschlag(repo, 'main'), { wahl: '2', datei: 'ci.yml' });
  assert.equal(execFileSync('git', ['-C', repo, 'for-each-ref', 'refs/remotes', 'refs/dirigent'], { encoding: 'utf8' }), '');
  assert.equal(existsSync(marke), false);
  rmSync(sperre);
  git(repo, 'fetch', '-q', 'origin', '+refs/heads/main:refs/remotes/origin/main'); // wie der Dienst
  rmSync(origin, { recursive: true });
  assert.deepEqual(await mergeVorschlag(repo, 'main'), { wahl: '2', datei: 'ci.yml', veraltet: true });
  // Frist: ein origin, das nie antwortet, hält doctor nicht auf.
  git(repo, 'remote', 'set-url', 'origin', 'ext::sleep 60');
  process.env.GIT_ALLOW_PROTOCOL = 'file:ext';
  const t0 = Date.now();
  try { assert.deepEqual(await mergeVorschlag(repo, 'main', 500), { wahl: '2', datei: 'ci.yml', veraltet: true }); } finally { process.env.GIT_ALLOW_PROTOCOL = 'file'; }
  assert.ok(Date.now() - t0 >= 400 && Date.now() - t0 < 10_000, String(Date.now() - t0));
});

test('init merge: Antwort-Datei mit merge setzt die eine Zeile nach basis_zweig; der Dialog fragt weder Merge noch Deploy und nennt die Seite dafür', async () => {
  const { repo } = testRepo();
  for (const [a, m] of [['1', 'selbst'], ['dirigent', 'dirigent'], ['3', 'github']] as const) {
    const r = await lauf({ repo, merge: a });
    assert.equal(r.code, 0, r.aus);
    const text = readFileSync(r.ziel, 'utf8');
    assert.equal(pruefeWorkflowText(text).e.merge, m);
    assert.match(text, new RegExp(`^basis_zweig = .*\\nmerge = "${m}" +# wer merged`, 'm'));
    assert.equal(text.match(/^#? ?merge = /gm)?.length, 1);
  }
  assert.match((await lauf({ repo, merge: '4' })).aus, /merge: nur 1, 2 oder 3/);
  for (const [sprache, satz] of [['de', /Gilt gerade: Fertige PRs mergst du selbst; ein Ticket ist fertig mit dem Merge\. .*„Wo es anhält“/], ['en', /In effect now: you merge finished PRs yourself; a ticket is done with the merge\. .*“Where it stops”/]] as const) {
    const d = await dialog(() => '', sprache);
    assert.ok(!d.gesehen.some((f) => /^(Was passiert|What happens)|merge/i.test(f)), d.gesehen.join('\n'));
    assert.match(d.aus, satz);
    assert.deepEqual([d.e?.merge, d.e?.staging.aktiv], ['selbst', false]);
  }
});

// Eine bestehende Konfiguration ohne den Schlüssel bleibt "github": config.test.ts „merge: ohne Schlüssel undefined (gilt als "github") …“
// und einstellungen.test.ts „merge: ohne Schlüssel null; … Standard "github" …“.
test('init merge: neue Installation ohne Merge-Antwort (Antwort-Datei) → selbst steht in WORKFLOW.md, auch bei gefundener CI, DE und EN', async () => {
  const { repo } = testRepo();
  legeRef(repo, 'refs/remotes/origin/main', { '.github/workflows/ci.yml': 'on: pull_request\n' });
  for (const sprache of ['de', 'en']) {
    const r = await lauf({ repo, sprache });
    assert.equal(r.code, 0, r.aus);
    const text = readFileSync(r.ziel, 'utf8');
    assert.match(text, /^merge = "selbst" +#/m);
    assert.equal(pruefeWorkflowText(text).e.merge, 'selbst');
  }
});

test('init --antworten: ohne nach_merge bleibt aktiv = false; mit nach_merge gilt das Ziel; ungültig → nichts geschrieben; genannt wird, was wirkt', async () => {
  const { repo } = testRepo();
  const mit = async (a: Record<string, unknown>) => { const r = await lauf({ repo, ...a }); return { ...r, st: r.code ? undefined : pruefeWorkflowText(readFileSync(r.ziel, 'utf8')).e.staging }; };
  const ohne = await mit({});
  assert.deepEqual([ohne.st?.aktiv, ohne.st?.workflow], [false, undefined]);
  assert.match(ohne.aus, /Gilt gerade: Fertige PRs mergst du selbst; ein Ticket ist fertig mit dem Merge\./);
  assert.match((await mit({ merge: 'dirigent' })).aus, /Gilt gerade: dirigent merged fertige PRs nach grünen Prüfungen; ein Ticket ist fertig mit dem Merge\./);
  assert.match((await mit({ merge: '3', nach_merge: 'workflow:x.yml' })).aus, /Gilt gerade: GitHub merged fertige PRs automatisch; ein Ticket ist fertig mit dem grünen Deploy\./);
  assert.equal((await mit({ nach_merge: 'workflow:x.yml' })).st?.workflow, 'x.yml');
  assert.equal((await mit({ nach_merge: 'umgebung:Production' })).st?.umgebung, 'Production');
  assert.equal((await mit({ nach_merge: 'fertig' })).st?.aktiv, false);
  for (const x of ['deploy.yml', 'workflow:x', '2', '']) {
    const r = await mit({ nach_merge: x });
    assert.deepEqual([r.code, existsSync(r.ziel)], [1, false], x);
    assert.match(r.aus, /nach_merge: nur fertig, workflow:<datei>\.yml oder umgebung:<name>/);
  }
});
