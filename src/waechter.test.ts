import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WORKFLOW } from '../test/konfig.ts';
import { erzeugeWorkflow } from './init.ts';
import { TEXTE, V } from './texte.ts';
import { waechterCli, waechterText } from './waechter.ts';

const MAIN = fileURLToPath(new URL('./main.ts', import.meta.url));
const GEHEIM = '\n[benachrichtigung]\nwebhook_url = "https://ntfy.example.com/geheim-thema"\nwebhook_token_env = "MEIN_WEBHOOK_TOKEN"\n---\n';
// Beide Tracker mit Webhook, YouTrack auch mit api_key_env (geht nur ohne Claude als Planer): Nichts davon darf in den Text.
const YT = (sp: string) => WORKFLOW.replace('sprache = "de"', `sprache = "${sp}"`)
  .replace('{ name = "codex" }', '{ name = "lokal", modell = "m", url = "http://127.0.0.1:1234/v1", api_key_env = "MEIN_API_KEY" }').replace('\n---\n', `\n[rollen.planer]\nanbieter = "codex"\nmodell = "planmodell"${GEHEIM}`);
const GH = (sp: string) => erzeugeWorkflow(readFileSync(new URL(`../WORKFLOW.example.${sp}.md`, import.meta.url), 'utf8'), {
  repo: '/srv/beispiel/repo', basis_zweig: 'main', worktrees: '/srv/beispiel/wt', aufbau: 'npm ci', tracker_url: '', projekt: '',
  login: 'dashboard', isolation: 'streng', zeitzone: 'Europe/Paris', port: 9000, github_repo: 'o/r', als_benutzer: 'sitzung-x',
}).inhalt.replace(/\n---\n/, GEHEIM);

function lauf(t: { after: (f: () => void) => void }, inhalt: string) {
  const d = mkdtempSync(join(tmpdir(), 'dirigent-waechter-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  const pfad = join(d, 'W.md');
  writeFileSync(pfad, inhalt);
  const aus: string[] = [];
  const fehler: string[] = [];
  const code = waechterCli([pfad], { standardWorkflow: '/gibt/es/nicht.md', aus: (s) => aus.push(s), fehler: (s) => fehler.push(s) });
  assert.equal(code, 0, fehler.join('\n'));
  assert.equal(readFileSync(pfad, 'utf8'), inhalt, 'nur Ausgabe');
  return { text: aus.join(''), fehler };
}

for (const sp of ['de', 'en'] as const) {
  test(`waechter ${sp}: je Tracker ausgefüllt, ohne Platzhalter, Geheimnisse, Logins und Pfade; Verbot zuerst; nur lesende Befehle`, (t) => {
    const gh = lauf(t, GH(sp));
    const yt = lauf(t, YT(sp));
    assert.match(gh.text, /repos\/o\/r\/issues\?state=open/);
    assert.match(gh.text, /agent\/GH-12/);
    assert.doesNotMatch(gh.text, /YouTrack/i);
    assert.match(yt.text, /PROJ[\s\S]*State[\s\S]*Blocked[\s\S]*Ready[\s\S]*In Progress[\s\S]*In Review/);
    assert.doesNotMatch(yt.text, /gh api/);
    assert.match(yt.text, sp === 'de' ? /von verschiedenen Konten, kann einer gefälscht sein/ : /from different accounts, one may be fake/);
    assert.match(yt.fehler[0], /freigabe_logins/); // erste Zeile auf stderr, nur bei YouTrack
    assert.doesNotMatch(gh.fehler.join('\n'), /freigabe_logins/);
    for (const { text } of [gh, yt]) {
      assert.doesNotMatch(text, /\{\{|\}\}|<!--|undefined/);
      assert.doesNotMatch(text, /geheim|MEIN_|TOKEN|https?:|127\.0\.0\.1|localhost|\/srv|\/pfad|freigeber|sitzung-x|beispiel\.youtrack|8741|9000/i);
      assert.ok(text.split('\n').length <= 85, 'kurz');
      // In beiden Sprachen „Änderung:“: Nur dieses Präfix nimmt verarbeite (dirigent.ts) ganz von den Freigaben aus.
      assert.match(text, sp === 'de' ? /beginnt wörtlich mit `Änderung:`.* nie eine Zeile, die mit `FREIGABE`/ : /starts literally with `Änderung:`.* never contains a line that starts with `APPROVAL`/);
      assert.match(text.split('\n').find((l) => l.startsWith('1. '))!, sp === 'de' ? /^1\. Du schreibst nichts, änderst nichts und gibst nichts frei/ : /^1\. You write nothing, change nothing and approve nothing/);
      // Woran er Fragen und Halte erkennt, muss zu dem passen, was dirigent schreibt (beide Sprachen).
      for (const x of Object.values(TEXTE)) for (const wort of [x.frage, x.angehalten]) assert.ok(text.includes(`\`${V} ${wort}:\``), wort);
      // Jeder Befehl (eigene Zeile oder in Backticks): gh nur als GET auf repos/, git nur log.
      const befehle = [...text.matchAll(/(?:^|`)((?:gh|git|curl)\b[^\n`]*)/gm)].map((m) => m[1]);
      assert.ok(befehle.length > 0);
      for (const b of befehle) assert.match(b, /^(gh api "repos\/o\/r\/[^"\s]+"( --paginate)?|git log)$/);
    }
  });
}

test('waechter: Demo-Tracker und falscher Aufruf abgelehnt; Zweig in main.ts gibt nur den Text auf stdout', (t) => {
  assert.throws(() => waechterText({ sprache: 'de', tracker: { typ: 'datei' } as never }), /nur für GitHub und YouTrack/);
  const fehler: string[] = [];
  const o = { standardWorkflow: '/gibt/es/nicht.md', aus: () => assert.fail('keine Ausgabe'), fehler: (s: string) => fehler.push(s) };
  for (const args of [['--neu'], ['a', 'b'], []]) assert.equal(waechterCli(args, o), 1);
  assert.deepEqual(fehler.slice(0, 2), Array(2).fill('Aufruf: dirigent waechter [WORKFLOW.md]'));
  assert.match(fehler[2], /^waechter: /);
  const d = mkdtempSync(join(tmpdir(), 'dirigent-waechter-'));
  t.after(() => rmSync(d, { recursive: true, force: true }));
  writeFileSync(join(d, 'W.md'), GH('de'));
  const r = spawnSync(process.execPath, [MAIN, 'waechter', join(d, 'W.md')], { env: { PATH: process.env.PATH, HOME: d }, encoding: 'utf8', timeout: 30_000 });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /^# Wächter für dirigent\n/);
  assert.match(r.stderr, /claude\.ai\/code\/routines/);
});
