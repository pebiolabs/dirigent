import { test } from 'node:test';
import assert from 'node:assert/strict';
import { brauche } from '../test/brauche.ts';
import { spawnSync } from 'node:child_process';
import { lstatSync, mkdtempSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir, userInfo } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { agentEinrichten, echtInteraktiv, legeCodeSicherAb, type AgentDeps } from './agent-einrichten.ts';
import { pruefeWorkflowText } from './config.ts';
import type { Pruefung } from './doctor.ts';
import { erzeugeWorkflow } from './init.ts';

// Nichts wird echt ausgeführt: Prüfstand, Befehle (sudo, gh, claude, git) und Fragen sind nachgebaut.
const DIR = fileURLToPath(new URL('..', import.meta.url));
const einst = (sp: 'de' | 'en' = 'de', extra = '') => {
  const v = readFileSync(join(DIR, `WORKFLOW.example.${sp}.md`), 'utf8');
  const { inhalt } = erzeugeWorkflow(v, {
    repo: '/srv/beispiel/repo', basis_zweig: 'main', worktrees: '/srv/beispiel/wt', aufbau: 'npm ci', tracker_url: '', projekt: '',
    login: 'dashboard', isolation: 'streng', zeitzone: 'Europe/Paris', port: 9000, github_repo: 'o/r', als_benutzer: 'agent',
  });
  return pruefeWorkflowText(extra ? inhalt.replace('session_benutzer = "agent"', `session_benutzer = "agent"\n${extra}`) : inhalt).e;
};

const IDS = ['benutzer', 'sudo', 'linger', 'worktrees', 'bereich', 'home', 'werkzeug:claude', 'werkzeug:codex', 'werkzeug:agy', 'werkzeug:git',
  'login:claude', 'login:codex', 'login:agy', 'git', 'scope', 'klon'];
// Nachbau des Prüfstands: wie doctor endet die Liste, wenn Benutzer oder sudo fehlen.
function welt(fehlt: string[] = [], o: { antworten?: string[]; scheitert?: string; bleibt?: string; codeGrund?: string } = {}) {
  const offen = new Set(fehlt);
  const aufrufe: string[] = [];
  const fragen: string[] = [];
  const zeilen: string[] = [];
  const antworten = [...(o.antworten ?? [])];
  const pruefen = (): Pruefung[] => {
    const r: Pruefung[] = [];
    for (const id of IDS) {
      r.push({ id, gut: !offen.has(id), was: id, detail: '' });
      if ((id === 'benutzer' || id === 'sudo') && offen.has(id)) break;
    }
    return r;
  };
  // Welche Prüfung ein Befehl erledigt (der Nachbau „führt aus“, indem er sie auf gut setzt).
  const wirkung = (cmd: string): string[] => {
    if (cmd.includes('setup-benutzer.sh')) return ['benutzer', 'sudo', 'linger', 'worktrees', 'bereich', 'home', 'git'];
    if (cmd.endsWith('claude auth login')) return ['login:claude'];
    if (/codex login( --device-auth)?$/.test(cmd)) return ['login:codex'];
    if (cmd.endsWith('login --no-browser')) return ['login:agy'];
    if (cmd.includes('claude.ai/install.sh')) return ['werkzeug:claude'];
    if (cmd.includes('@openai/codex')) return ['werkzeug:codex'];
    if (cmd.includes('antigravity.google')) return ['werkzeug:agy'];
    return [];
  };
  const deps = (e = einst()): AgentDeps => ({
    e, sprache: e.sprache, dirigentDir: '/opt/dirigent', pruefen, env: { DISPLAY: ':0' },
    // Befehle als A nachgebaut (echt: als-benutzer.ts alsA, sudo -n + env -i); ausgeführt wird nichts.
    alsA: (c) => ['als-agent', c], agyA: (c) => ['agy-als-agent', c],
    legeCode: () => { aufrufe.push('legeCode'); return o.codeGrund; },
    interaktiv: async (b, a) => {
      const cmd = [b, ...a].join(' ');
      aufrufe.push(cmd);
      if (o.scheitert && cmd.includes(o.scheitert)) return false;
      for (const id of wirkung(cmd)) if (id !== o.bleibt) offen.delete(id);
      return true;
    },
    fragen: async (f) => {
      fragen.push(f);
      const x = antworten.shift();
      if (x === undefined) throw new Error('keine Antwort vorbereitet');
      if (x === '^C') throw new DOMException('abgebrochen', 'AbortError');
      return x;
    },
    ausgabe: (s) => zeilen.push(s),
  });
  return { deps, aufrufe, fragen, aus: () => zeilen.join('\n'), offen };
}

const SETUP = 'sudo /opt/dirigent/bin/setup-benutzer.sh agent --gefuehrt --sprache de';
// Stufe 1 (Übergabe per Bundle): A hat keinen GitHub-Zugang. Stufe 3: der gh-Login des Dienstes ist Schritt 2 des Installers, nicht mehr hier.
test('agent-einrichten: alles offen → Setup (--gefuehrt), Code-Ablage, Logins als A über alsA; Reihenfolge fest; kein gh', async () => {
  const w = welt(['benutzer', 'login:claude', 'login:codex', 'git'], { antworten: ['j', 'j', 'j'] });
  assert.equal(await agentEinrichten(w.deps(), 'fuehren'), 'fertig', w.aus());
  assert.deepEqual(w.aufrufe, [SETUP, 'legeCode', 'als-agent claude auth login', 'als-agent codex login']);
  assert.equal(w.fragen.filter((f) => f === 'Ausführen? [j/N] ').length, 3);
  assert.equal(w.fragen.length, 3, 'keine Frage nach Name, E-Mail oder gh');
  const s = w.aus();
  assert.match(s, /agent hat keinen GitHub-Zugang/);
  assert.match(s, /✓ Code-Ablage für den Session-Benutzer/);
  assert.match(s, /Die angezeigte Adresse im eigenen Browser öffnen und den Code hier einfügen/);
  assert.doesNotMatch(s, /gh auth|git config --global|Fortsetzen: erneut/);
  assert.match(s, /✓ Session-Benutzer agent eingerichtet/);
  // Nur die git-Identität fehlt (ältere Installation): der Setup-Schritt ist offen und legt sie an.
  const g = welt(['git'], { antworten: ['j'] });
  assert.equal(await agentEinrichten(g.deps(), 'fuehren'), 'fertig', g.aus());
  assert.deepEqual(g.aufrufe, [SETUP, 'legeCode']);
});

test('agent-einrichten: Teilinstallation (Benutzer da, Linger fehlt) bietet das Setup-Skript erneut an; eigener agent_bereich geht mit', async () => {
  const w = welt(['linger'], { antworten: ['j'] });
  assert.equal(await agentEinrichten(w.deps(einst('de', 'agent_bereich = "/srv/agent-bereich"')), 'fuehren'), 'fertig', w.aus());
  assert.deepEqual(w.aufrufe, ['sudo /opt/dirigent/bin/setup-benutzer.sh agent --bereich /srv/agent-bereich --gefuehrt --sprache de', 'legeCode']);
});

// C3: Code-Ablage bei jedem Lauf, sobald das Setup steht (idempotent), auch wenn sonst nichts offen ist; ein Grund (K3) stoppt.
test('agent-einrichten: Erledigtes übersprungen, Code-Ablage trotzdem einmal; Grund der Ablage stoppt', async () => {
  const w = welt();
  assert.equal(await agentEinrichten(w.deps(), 'fuehren'), 'fertig');
  assert.deepEqual(w.aufrufe, ['legeCode']);
  assert.deepEqual(w.fragen, []);
  const g = welt(['login:claude'], { codeGrund: '/var/lib/dirigent/code ist ein Symlink' });
  assert.equal(await agentEinrichten(g.deps(), 'fuehren'), 'abbruch');
  assert.deepEqual(g.aufrufe, ['legeCode']);
  assert.match(g.aus(), /✗ \/var\/lib\/dirigent\/code ist ein Symlink$/);
  // Ohne Benutzer (Setup offen, abgelehnt) keine Ablage.
  const n = welt(['benutzer'], { antworten: ['n'] });
  assert.equal(await agentEinrichten(n.deps(), 'fuehren'), 'abbruch');
  assert.deepEqual(n.aufrufe, []);
});

test('agent-einrichten: Nein (Enter), Strg+C, Fehler oder weiter offene Prüfung stoppen alles Weitere', async () => {
  for (const antwort of ['', 'n', '^C']) {
    const w = welt(['benutzer', 'login:claude'], { antworten: [antwort] });
    assert.equal(await agentEinrichten(w.deps(), 'fuehren'), 'abbruch', antwort);
    assert.deepEqual(w.aufrufe, [], antwort);
    assert.match(w.aus(), /✗ Abgebrochen\.$/);
  }
  const f = welt(['benutzer', 'login:claude'], { antworten: ['j', 'j'], scheitert: 'setup-benutzer.sh' });
  assert.equal(await agentEinrichten(f.deps(), 'fuehren'), 'abbruch');
  assert.deepEqual(f.aufrufe, [SETUP]); // claude-Login kommt nicht mehr
  assert.match(f.aus(), /Befehl gescheitert oder abgebrochen/);
  const b = welt(['login:claude', 'login:codex'], { antworten: ['j', 'j'], bleibt: 'login:claude' });
  assert.equal(await agentEinrichten(b.deps(), 'fuehren'), 'abbruch');
  assert.deepEqual(b.aufrufe, ['legeCode', 'als-agent claude auth login']);
  assert.match(b.aus(), /Prüfung danach weiter offen: claude als agent anmelden/);
});

// N14/N2/N20: fehlende Werkzeuge für A werden installiert statt nur genannt (claude per Installer als A, codex mit dem npm aus code/), immer als A.
test('agent-einrichten: claude/codex fehlen → Installation als A nach [j/N] (PATH-Hinweis), danach Login; agy ebenso', async () => {
  const w = welt(['werkzeug:claude', 'werkzeug:codex', 'login:claude'], { antworten: ['j', 'j', 'j'] });
  assert.equal(await agentEinrichten(w.deps(), 'fuehren'), 'fertig', w.aus());
  assert.deepEqual(w.aufrufe, ['legeCode', 'als-agent sh -c curl -q -fsSL https://claude.ai/install.sh | bash',
    'als-agent sh -c npm install -g --prefix "$HOME/.local" @openai/codex', 'als-agent claude auth login']);
  assert.match(w.aus(), /PATH-Hinweis des Claude-Installers ignorieren/);
  assert.match(w.aus(), /npm kommt aus der Code-Ablage/);
  const agy = welt(['werkzeug:agy'], { antworten: ['j'] });
  assert.equal(await agentEinrichten(agy.deps(), 'fuehren'), 'fertig');
  assert.deepEqual(agy.aufrufe, ['legeCode', 'als-agent sh -c curl -q -fsSL https://antigravity.google/cli/install.sh | bash']);
});

test('agent-einrichten: Codex-Anmeldung über SSH oder ohne Bildschirm mit Gerätecode, sonst im Browser dieses Rechners; Hinweis passt dazu', async () => {
  for (const [env, fern] of [[{ DISPLAY: ':0' }, false], [{ WAYLAND_DISPLAY: 'wayland-0' }, false], [{ DISPLAY: ':0', SSH_CONNECTION: '1 2 3 4' }, true], [{}, true]] as const) {
    const w = welt(['login:codex'], { antworten: ['j'] });
    assert.equal(await agentEinrichten({ ...w.deps(), env }, 'fuehren'), 'fertig', w.aus());
    assert.deepEqual(w.aufrufe, ['legeCode', `als-agent codex login${fern ? ' --device-auth' : ''}`]);
    assert.match(w.aus(), fern ? /dort den angezeigten Code eingeben/ : /auf diesem Rechner öffnen/);
    assert.doesNotMatch(w.aus(), /den Code hier einfügen/);
  }
});

// N19/K1/C5: agy als A in der Hülle mit verdecktem /run/user (agyAlsA), vorher ~/.gemini 0700 als A.
test('agent-einrichten: Antigravity-Anmeldung als A (mkdir ~/.gemini, dann agy in der Hülle)', async () => {
  const w = welt(['login:agy'], { antworten: ['j'] });
  assert.equal(await agentEinrichten(w.deps(), 'fuehren'), 'fertig', w.aus());
  assert.deepEqual(w.aufrufe, ['legeCode', 'als-agent sh -c mkdir -p -m 0700 "$HOME/.gemini"', 'agy-als-agent login --no-browser']);
  assert.match(w.aus(), /→ Antigravity-Anmeldung als agent/);
  assert.match(w.aus(), /verdecktem \/run\/user/);
  assert.doesNotMatch(w.aus(), /agy-Anmeldung/i);
  // Angezeigter Befehl (auch im Modus anzeigen) mit derselben Hülle wie agyAlsA, sonst speicherte ein abgetippter Befehl im Schlüsselbund.
  const z = welt(['login:agy']);
  await agentEinrichten(z.deps(), 'anzeigen');
  assert.match(z.aus(), /sudo -u agent -i -- sh -c 'bwrap --dev-bind \/ \/ --tmpfs "\/run\/user\/\$\(id -u\)" -- agy login --no-browser'/);
});

test('agent-einrichten anzeigen (ohne Terminal/--antworten): nur offene Schritte mit Befehlen, keine Frage, kein Befehl, keine Ablage; beide Sprachen', async () => {
  const w = welt(['benutzer']);
  assert.equal(await agentEinrichten(w.deps(), 'anzeigen'), 'offen');
  assert.deepEqual(w.aufrufe, []);
  assert.deepEqual(w.fragen, []);
  assert.match(w.aus(), /Offene Schritte[\s\S]*\$ sudo \/opt\/dirigent\/bin\/setup-benutzer\.sh agent --gefuehrt --sprache de/);
  assert.match(w.aus(), /Weitere Prüfungen erst, wenn Benutzer und sudo-Regel stehen/);
  const en = welt(['git', 'login:claude']);
  assert.equal(await agentEinrichten(en.deps(einst('en')), 'anzeigen'), 'offen');
  const s = en.aus();
  assert.match(s, /agent has no GitHub access/);
  assert.match(s, /\$ sudo \/opt\/dirigent\/bin\/setup-benutzer\.sh agent --gefuehrt --sprache en[\s\S]*→ log in claude as agent[\s\S]*\$ sudo -u agent -i -- claude auth login/);
  assert.doesNotMatch(s, /gh auth|git config --global|Further checks only once/);
  assert.equal(await agentEinrichten(welt().deps(), 'anzeigen'), 'fertig');
});

// setup-benutzer.sh: die Prüfung „HOME des Dienstes für andere lesbar/durchquerbar“ steht vor jeder Änderung; --trocken meldet nur.
// Geprüft gegen das echte HOME des aufrufenden Benutzers (ohne root, nur --trocken: nichts wird geändert).
test('setup-benutzer.sh --trocken: HOME-Prüfung vor dem ersten Schritt, nur Meldung', () => {
  const r = spawnSync('bash', [join(DIR, 'bin', 'setup-benutzer.sh'), 'dirigent-probe-gibtsnicht', '--trocken'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const home = userInfo().homedir;
  const offen = (statSync(home).mode & 0o005) !== 0;
  const i = r.stdout.indexOf(`⚠ ${home} ist für andere lesbar oder durchquerbar`);
  if (offen) {
    assert.ok(i >= 0, r.stdout);
    assert.match(r.stdout, /zuerst: chmod 0750 .* \(ohne --trocken Abbruch\)/);
    assert.ok(i < r.stdout.indexOf('→ '), 'Prüfung vor jedem Schritt');
  } else assert.equal(i, -1, r.stdout);
  assert.match(r.stdout, /`dirigent installieren` führt durch 1 und 2/);
  assert.match(r.stdout, /keinen GitHub-Zugang/);
  assert.doesNotMatch(r.stdout, /gh auth/);
  assert.match(r.stdout, /→ Ordner \/var\/lib\/dirigent\/spiegel\.git anlegen|✓ \/var\/lib\/dirigent\/spiegel\.git/);
  assert.match(r.stdout, /→ git-Identität von dirigent-probe-gibtsnicht: dirigent-probe-gibtsnicht <dirigent-probe-gibtsnicht@dirigent\.invalid>/);
  // Offenes HOME sicher nachstellen: der System-Benutzer sync hat auf Debian/Ubuntu/Fedora ein für alle durchquerbares HOME (/bin bzw. /sbin).
  const sync = spawnSync('getent', ['passwd', 'sync'], { encoding: 'utf8' }).stdout.split(':')[5];
  if (sync && (statSync(sync, { throwIfNoEntry: false })?.mode ?? 0) & 0o005) {
    const s = spawnSync('bash', [join(DIR, 'bin', 'setup-benutzer.sh'), 'dirigent-probe-gibtsnicht', '--dienst', 'sync', '--trocken'], { encoding: 'utf8' });
    assert.equal(s.status, 0, s.stderr);
    const j = s.stdout.indexOf(`⚠ ${sync} ist für andere lesbar oder durchquerbar`);
    assert.ok(j >= 0 && j < s.stdout.indexOf('→ '), s.stdout);
  }
});

test('agent-einrichten: rote Prüfungen ohne eigenen Schritt (scope, klon) → angezeigt und offen, nie „eingerichtet“; auch im Anzeigemodus', async () => {
  const w = welt(['scope', 'klon']);
  assert.equal(await agentEinrichten(w.deps(), 'fuehren'), 'offen');
  assert.deepEqual(w.aufrufe, ['legeCode']);
  assert.match(w.aus(), /Noch rot \(ohne eigenen Schritt[^\n]*\n  ✗ scope\n  ✗ klon/);
  assert.doesNotMatch(w.aus(), /eingerichtet/);
  const z = welt(['scope', 'git']);
  assert.equal(await agentEinrichten(z.deps(), 'anzeigen'), 'offen');
  assert.match(z.aus(), /setup-benutzer\.sh agent[\s\S]*Noch rot[^\n]*\n  ✗ scope$/);
  // Erst alle Schritte, dann die roten ohne Schritt: nach dem Setup-Schritt bleibt scope → offen.
  const g = welt(['git', 'scope'], { antworten: ['j'] });
  assert.equal(await agentEinrichten(g.deps(), 'fuehren'), 'offen');
  assert.deepEqual(g.aufrufe, [SETUP, 'legeCode']);
});

// Echtes SIGINT an diesen Prozess, während ein echtes Kind läuft, das danach mit Exit 0 endet: trotzdem Abbruch, kein weiterer Befehl.
test('agent-einrichten: Strg+C während eines Befehls gilt als Abbruch, auch bei Exit 0 des Kindes', async () => {
  const w = welt(['benutzer', 'login:claude'], { antworten: ['j', 'j'] });
  const echt: string[] = [];
  const deps = { ...w.deps(), interaktiv: (b: string, a: string[]) => {
    echt.push([b, ...a].join(' '));
    setTimeout(() => process.kill(process.pid, 'SIGINT'), 100);
    return echtInteraktiv('sh', ['-c', 'sleep 0.5; exit 0']);
  } };
  const vorher = process.listenerCount('SIGINT');
  assert.equal(await agentEinrichten(deps, 'fuehren'), 'abbruch');
  assert.equal(process.listenerCount('SIGINT'), vorher); // Merker wieder entfernt
  assert.deepEqual(echt, [SETUP]); // der claude-Login kommt nicht mehr
  assert.match(w.aus(), /✗ Abgebrochen\.$/);
});

// SIGINT, während eine Frage offen ist, die nie beantwortet wird: Abbruch sofort, kein Befehl, Merker wieder entfernt.
test('agent-einrichten: SIGINT während einer offenen Frage bricht ab', async () => {
  const w = welt(['benutzer']);
  // process.emit statt process.kill: process.kill stellt asynchron zu; ohne weitere aktive Handles ist die Ereignisschleife
  // dann schon leer (auf CI-Runnern beobachtet). Geprüft wird ohnehin der Listener.
  const deps = { ...w.deps(), fragen: () => { setTimeout(() => process.emit('SIGINT'), 50); return new Promise<string>(() => {}); } };
  const vorher = process.listenerCount('SIGINT');
  assert.equal(await agentEinrichten(deps, 'fuehren'), 'abbruch');
  assert.equal(process.listenerCount('SIGINT'), vorher);
  assert.deepEqual(w.aufrufe, []);
  assert.match(w.aus(), /✗ Abgebrochen\.$/);
});

test('agent-einrichten: Hinweise (Programme aus aufbau, --offline) stoppen nie, allgemeiner Installationssatz; am Ende Plugins/MCP-Hinweis', async () => {
  const w = welt(['git'], { antworten: ['j'] });
  const d = w.deps();
  const basis = d.pruefen!;
  const hinweise: Pruefung[] = [{ id: 'hinweis-werkzeug:pnpm', gut: null, was: 'pnpm als Session-Benutzer', detail: 'fehlt (aus aufbau)' },
    { id: 'offline', gut: null, was: 'Paket-Speicher von agent kann anfangs leer sein', detail: '' }];
  assert.equal(await agentEinrichten({ ...d, pruefen: () => [...basis(), ...hinweise] }, 'fuehren'), 'fertig', w.aus());
  assert.deepEqual(w.aufrufe, [SETUP, 'legeCode']);
  const s = w.aus();
  assert.match(s, /Hinweise \(kein Stopp[^\n]*\n  – pnpm als Session-Benutzer: fehlt \(aus aufbau\); als agent so installieren, dass es in ~\/\.local\/bin liegt[^\n]*nicht mit sudo -u agent -i/);
  assert.match(s, /\n  – Paket-Speicher von agent kann anfangs leer sein\n/);
  assert.match(s, /✓ Session-Benutzer agent eingerichtet\.\nHinweis: Plugins und MCP-Server aus deinem ~\/\.claude hat agent nicht/);
  // Für A offenes HOME: Setup-Skript als Schritt (es nennt den Grund und bricht ab).
  const h = welt(['home']);
  assert.equal(await agentEinrichten(h.deps(), 'anzeigen'), 'offen');
  assert.match(h.aus(), /\$ sudo \/opt\/dirigent\/bin\/setup-benutzer\.sh agent/);
});

// acl_funde aus bin/setup-benutzer.sh gegen echte ACLs auf einem Temp-Ordner (mit Leerzeichen, für das Quoting); übersprungen ohne setfacl/ACL.
test('setup-benutzer.sh acl_funde: benannter Eintrag → stopp mit setfacl -x, maskiert → nichts, nur default → Hinweis, ohne getfacl/Lesefehler → stopp', (t) => {
  const d = mkdtempSync(join(tmpdir(), 'dirigent acl-'));
  const bin = mkdtempSync(join(tmpdir(), 'dirigent-acl-bin-'));
  try {
    const acl = (...a: string[]) => spawnSync('setfacl', [...a, d]).status === 0;
    const ohne = brauche('setfacl oder ACL im Dateisystem fehlt', acl('-m', 'u:65000:--x,g:65001:r-x'));
    if (ohne) { t.skip(ohne); return; }
    const funde = (pfad = process.env.PATH ?? '') => {
      const r = spawnSync('/bin/bash', ['-c', 'source "$0"; acl_funde "$1"', join(DIR, 'bin', 'setup-benutzer.sh'), d], { encoding: 'utf8', env: { ...process.env, PATH: pfad } });
      assert.equal(r.status, 0, r.stderr);
      return r.stdout;
    };
    const q = d.replace(' ', '\\ ');
    const benannt = funde();
    assert.ok(benannt.includes(`stopp setfacl -x u:65000 ${q}  (user:65000:--x, wirksam --x)`), benannt);
    assert.ok(benannt.includes(`stopp setfacl -x g:65001 ${q}`), benannt);
    acl('-m', 'm::---');
    assert.equal(funde(), '', 'durch die Maske unwirksam');
    // Ohne getfacl (PATH nur mit ls): ACL über das + von ls -ld erkannt.
    symlinkSync(spawnSync('sh', ['-c', 'command -v ls'], { encoding: 'utf8' }).stdout.trim(), join(bin, 'ls'));
    assert.match(funde(bin), /^stopp .* hat eine ACL, getfacl zum Prüfen fehlt: sudo apt install acl\n$/);
    acl('-b');
    assert.equal(funde(bin), '', 'ohne ACL kein Befund');
    acl('-m', 'd:u:65002:r-x');
    const vererbt = funde();
    assert.match(vererbt, /^hinweis vererbte ACL default:user:65002:r-x .*: setfacl -x d:u:65002 /);
    assert.doesNotMatch(vererbt, /^stopp/m);
    writeFileSync(join(bin, 'getfacl'), '#!/bin/sh\necho kaputt >&2\nexit 1\n', { mode: 0o755 });
    assert.match(funde(bin), /^stopp ACL von .* nicht lesbar: kaputt\n$/);
  } finally { rmSync(d, { recursive: true, force: true }); rmSync(bin, { recursive: true, force: true }); }
});

// Zustandsdatensatz aus bin/setup-benutzer.sh (Nachweis „von diesem Skript angelegt“): die Funktionen per source, als normaler Benutzer.
// Besitzer ist hier die eigene UID (im Betrieb root); ein Datensatz eines anderen Besitzers gilt als gefälscht.
test('setup-benutzer.sh Zustandsdatensatz: passt nur mit Besitzer, 0700/0600, ohne Symlink, mit gleichen Feldern samt UID; „angelegt-wird“ = unklar', () => {
  const basis = mkdtempSync(join(tmpdir(), 'dirigent-zustand-'));
  try {
    const sh = (befehl: string, ...a: string[]) => spawnSync('/bin/bash', ['-c', `source "$0"; ${befehl}`, join(DIR, 'bin', 'setup-benutzer.sh'), ...a], { encoding: 'utf8' });
    const ich = String(process.getuid!());
    const ordner = join(basis, 'dirigent-setup');
    const datei = join(ordner, 'agent');
    const felder = ['agent', 'dienst', '/var/lib/dirigent/agent', '/var/lib/dirigent'];
    const schreibe = (status: string, uid = '') => {
      const r = sh('zustand_schreiben "$1" "$(zustand_text "$2" "$3" "$4" "$5" "$6" "$7")"', datei, status, ...felder, uid);
      assert.equal(r.status, 0, r.stderr);
    };
    const pruefe = (besitzer = ich, uid = '1234', pfad = datei, f = felder) => sh('zustand_pruefen "$@"', pfad, besitzer, ...f, uid);
    assert.equal(sh('mkdir -m 0700 "$1"', ordner).status, 0);
    assert.match(pruefe().stdout, /kein Zustandsdatensatz/);
    // Vor useradd: „angelegt-wird“ → 2 (unklarer Zwischenstand), nie „passt“.
    schreibe('angelegt-wird');
    assert.equal(statSync(datei).mode & 0o777, 0o600);
    assert.equal(pruefe().status, 2);
    // Bestätigt mit UID: passt nur bei gleicher UID und gleichen Feldern.
    schreibe('angelegt', '1234');
    assert.equal(pruefe().status, 0, pruefe().stdout);
    assert.equal(pruefe(ich, '').status, 1, 'ohne UID nie passend');
    assert.match(pruefe(ich, '999').stdout, /passt nicht/);
    for (const i of [0, 1, 2, 3]) assert.equal(pruefe(ich, '1234', datei, felder.map((f, j) => (j === i ? `${f}x` : f))).status, 1, `Feld ${i}`);
    // Gefälscht: anderer Besitzer als erwartet (im Betrieb: nicht root).
    assert.match(pruefe('0').stdout, /unsicher/);
    // Modus: Datei oder Ordner für andere offen → unsicher.
    sh('chmod 0644 "$1"', datei);
    assert.match(pruefe().stdout, /unsicher/);
    sh('chmod 0600 "$1"; chmod 0755 "$2"', datei, ordner);
    assert.match(pruefe().stdout, /unsicher/);
    sh('chmod 0700 "$1"', ordner);
    assert.equal(pruefe().status, 0);
    // Symlinks: Datei als Link, Ordner als Link → unsicher.
    const link = join(ordner, 'link');
    symlinkSync(datei, link);
    assert.match(pruefe(ich, '1234', link).stdout, /unsicher/);
    const ordnerLink = join(basis, 'ordner-link');
    symlinkSync(ordner, ordnerLink);
    assert.match(pruefe(ich, '1234', join(ordnerLink, 'agent')).stdout, /unsicher/);
    // Vorfahren-Prüfung: ein für andere beschreibbarer Vorfahre (hier /tmp mit 1777) wird genannt; / allein ist sicher.
    assert.equal(sh('unsicherer_vorfahre "$1"', '/var/lib/dirigent-setup').stdout, '');
    assert.equal(sh('unsicherer_vorfahre "$1"', join('/tmp', `dirigent-fehlt-${process.pid}`, 'y')).stdout.trim(), statSync('/tmp').mode & 0o002 ? '/tmp' : '');
  } finally { rmSync(basis, { recursive: true, force: true }); }
});

// --trocken (ohne root): der Datensatz steht VOR useradd, die Bestätigung danach; nichts wird geschrieben.
test('setup-benutzer.sh --trocken: Zustandsdatensatz vor useradd, Bestätigung danach', () => {
  const r = spawnSync('bash', [join(DIR, 'bin', 'setup-benutzer.sh'), 'dirigent-probe-gibtsnicht', '--trocken'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const vor = r.stdout.indexOf('→ Zustandsdatensatz /var/lib/dirigent-setup/dirigent-probe-gibtsnicht (root, 0600): angelegt-wird');
  const add = r.stdout.indexOf('→ Benutzer dirigent-probe-gibtsnicht anlegen');
  const nach = r.stdout.indexOf('→ Zustandsdatensatz /var/lib/dirigent-setup/dirigent-probe-gibtsnicht: angelegt, mit UID');
  assert.ok(vor >= 0 && vor < add && add < nach, r.stdout);
});

// N13/N16/K4: --gefuehrt ersetzt die Schlussliste durch eine Ergebniszeile; Sprache als Option (sudo verwirft die Umgebung).
test('setup-benutzer.sh --gefuehrt --trocken: keine Schlussliste, eine Ergebniszeile (de/en); Meldungen in der gewählten Sprache', () => {
  const lauf = (...a: string[]) => spawnSync('bash', [join(DIR, 'bin', 'setup-benutzer.sh'), 'dirigent-probe-gibtsnicht', '--trocken', '--gefuehrt', ...a], { encoding: 'utf8' });
  const de = lauf();
  assert.equal(de.status, 0, de.stderr);
  assert.match(de.stdout, /\(Trockenlauf\) Benutzer dirigent-probe-gibtsnicht würde eingerichtet\.\n$/);
  assert.doesNotMatch(de.stdout, /Fertig\.|führt durch 1 und 2|Branch-Schutz/);
  const en = lauf('--sprache', 'en');
  assert.equal(en.status, 0, en.stderr);
  assert.match(en.stdout, /^\(dry run: nothing is changed\)/);
  assert.match(en.stdout, /→ create user dirigent-probe-gibtsnicht \(HOME/);
  assert.match(en.stdout, /\(dry run\) user dirigent-probe-gibtsnicht would be set up\.\n$/);
  assert.doesNotMatch(en.stdout, /Benutzer|Ordner|anlegen|Trockenlauf/);
  assert.equal(lauf('--sprache', 'fr').status, 2);
});

// C9: Downloader und Logins laufen nur als A über alsA: sudo -n, env -i mit Positivliste (keine Tokens des Dienstes), aus /, PATH beginnt
// mit node/npm der Code-Ablage. Echte alsA, nichts wird ausgeführt (A = root nur für uidVon; der Aufruf wird bloß aufgezeichnet).
test('agent-einrichten Sicherheit: Installation als A über echte alsA – bereinigte Umgebung, npm aus code/, TERM nur auf Wunsch', async () => {
  const vorher = { ...process.env };
  Object.assign(process.env, { YOUTRACK_TOKEN: 'yt-geheim', GH_TOKEN: 'gh-geheim', TERM: 'xterm-256color' });
  try {
    const e = { ...einst(), als_benutzer: 'root' };
    const w = welt(['werkzeug:codex'], { antworten: ['j'] });
    const ia: string[][] = [];
    const d = { ...w.deps(e), alsA: undefined, interaktiv: async (b: string, a: string[]) => { ia.push([b, ...a]); return true; } };
    await agentEinrichten(d, 'fuehren');
    const [b, ...a] = ia[0];
    assert.equal(b, '/usr/bin/sudo');
    assert.deepEqual(a.slice(0, 7), ['-n', '-H', '-u', 'root', '--', '/usr/bin/env', '-i']);
    assert.ok(a.includes('TERM=xterm-256color'));
    const pfad = a.find((x) => x.startsWith('PATH='))!;
    assert.match(pfad, /^PATH=\/var\/lib\/dirigent\/code\/node-v[\d.]+\/bin:/);
    assert.doesNotMatch(a.join(' '), /yt-geheim|gh-geheim|YOUTRACK|GH_TOKEN|SSH_AUTH_SOCK/);
    assert.deepEqual(a.slice(-3), ['sh', '-c', 'npm install -g --prefix "$HOME/.local" @openai/codex']);
  } finally {
    for (const k of Object.keys(process.env)) if (!(k in vorher)) delete process.env[k];
    Object.assign(process.env, vorher);
  }
});

// K3: Code-Ablage nur in einen echten, dem Dienst gehörenden Ordner ohne Schreibrecht für Gruppe/andere; fehlt er, still überspringen.
test('legeCodeSicherAb: fehlt → null, Symlink oder gruppenschreibbar → Grund ohne Aufruf, sonst legeCodeAb', async () => {
  const { chmodSync, mkdirSync } = await import('node:fs');
  const basis = mkdtempSync(join(tmpdir(), 'dirigent-code-'));
  try {
    const e = { ...einst(), agent_bereich: basis };
    const gerufen: string[] = [];
    const lege = (() => { gerufen.push('lege'); return {}; }) as never;
    assert.equal(legeCodeSicherAb(e, 'de', lege), null);
    symlinkSync(tmpdir(), join(basis, 'code'));
    assert.match(String(legeCodeSicherAb(e, 'de', lege)), /code ist ein Symlink/);
    rmSync(join(basis, 'code'));
    mkdirSync(join(basis, 'code'));
    chmodSync(join(basis, 'code'), 0o775);
    assert.match(String(legeCodeSicherAb(e, 'en', lege)), /writable by group\/others/);
    assert.deepEqual(gerufen, []);
    chmodSync(join(basis, 'code'), 0o755);
    assert.equal(legeCodeSicherAb(e, 'de', lege), undefined);
    assert.deepEqual(gerufen, ['lege']);
    assert.match(String(legeCodeSicherAb(e, 'de', (() => { throw new Error('kaputt'); }) as never)), /Code-Ablage gescheitert: kaputt/);
  } finally { rmSync(basis, { recursive: true, force: true }); }
});

// Ohne root: der Regel-Teil des echten Skripts (KOPF … regel_ist_unsere und INHALT … fi) mit einer Regeldatei im Temp-Ordner; id, stat und
// visudo als Shell-Funktionen nachgebaut (sonst gälte die Datei nicht als root/0440).
test('setup-benutzer.sh: sudoers-Regel mit !use_pty; eigene Regeldatei mit anderem Inhalt wird ersetzt, danach erledigt; fremde Datei und Symlink bleiben', () => {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-sudoers-'));
  try {
    const regel = join(d, 'regel');
    const kopf = '# dirigent (bin/setup-benutzer.sh): dienst startet Befehle nur als agent.\ndienst ALL=(agent:agent) NOPASSWD: ALL\n';
    const neu = `${kopf}Defaults>agent !use_pty\n`;
    writeFileSync(regel, kopf); // eigene Kopfzeile, aber ohne die Defaults-Zeile: abweichender Inhalt
    const lauf = () => spawnSync('/bin/bash', ['-c', `source "$0"; set -euo pipefail
      A=agent DIENST=dienst TROCKEN=0
      id() { echo 0; }; stat() { echo 'root 440'; }; visudo() { :; }; erledigt() { echo "✓ $*"; }; nein() { echo "✗ $*" >&2; exit 1; }; t() { echo "$1"; }
      eval "$(sed -n '/^KOPF=/,/^ZUSTAND_DIR=/p' "$0")"; REGEL="$1"
      regel_ist_unsere && echo UNSERE
      eval "$(sed -n '/^INHALT=/,/^fi$/p' "$0" | sed "s#/etc/sudoers.d/#$2/#")"`,
    join(DIR, 'bin', 'setup-benutzer.sh'), regel, d], { encoding: 'utf8' });
    const erst = lauf();
    assert.equal(erst.status, 0, erst.stderr);
    assert.match(erst.stdout, /^UNSERE\n→ sudoers-Regel /);
    assert.equal(readFileSync(regel, 'utf8'), neu);
    const zweit = lauf();
    assert.equal(zweit.status, 0, zweit.stderr);
    assert.match(zweit.stdout, /^UNSERE\n✓ sudoers-Regel /);
    // Fremde Datei am Regelpfad (andere Kopfzeile) und ein Symlink: Abbruch, Datei unverändert.
    const fremd = 'jemand ALL=(ALL) ALL\n';
    rmSync(regel); // die eingesetzte Regel ist 0440
    writeFileSync(regel, fremd);
    const dritt = lauf();
    assert.equal(dritt.status, 1, dritt.stdout);
    assert.match(dritt.stderr, /keine Regel dieses Skripts/);
    assert.doesNotMatch(dritt.stdout, /UNSERE/);
    assert.equal(readFileSync(regel, 'utf8'), fremd);
    rmSync(regel);
    const ziel = join(d, 'ziel');
    writeFileSync(ziel, fremd);
    symlinkSync(ziel, regel);
    const viert = lauf();
    assert.equal(viert.status, 1, viert.stdout);
    assert.equal(readFileSync(ziel, 'utf8'), fremd);
    assert.ok(lstatSync(regel).isSymbolicLink());
  } finally { rmSync(d, { recursive: true, force: true }); }
});
