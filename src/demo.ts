// `node src/main.ts demo [--ordner X] [--port N] [--trocken] [--sprache de|en]` und `node src/main.ts demo ok <TICKET> [--ordner X]`:
// Demo-Instanz ohne YouTrack und GitHub (Stufe 12, Commit 5b). main.ts bestimmt nur den Ordner, überspringt für die Demo
// die Update-Recovery (die Demo wendet nie ein Update an) und lädt dann dieses Modul.
// Anlage im Demo-Ordner: origin.git (lokales Bare-Repo, das einzige origin), repo/ (kleines Beispiel-Projekt), tickets.json
// (DEMO-1 plan, DEMO-2 auto), WORKFLOW.md (tracker.typ = "datei"), wt/ (Worktrees und Zustand), tickets/ (Ereignisse, legt der
// Datei-Tracker an) und zuletzt die Kennzeichen-Datei .dirigent-demo. Ein nicht leerer Ordner wird nur mit Kennzeichen und
// passenden Pfaden weiterverwendet; sonst Abbruch, ohne etwas zu ändern oder zu löschen.
import { execFileSync } from 'node:child_process';
import { lstatSync, mkdirSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { pruefeWorkflowText } from './config.ts';
import { gibPlanFrei } from './tracker-datei.ts';

type Sprache = 'de' | 'en';
export const KENNZEICHEN = '.dirigent-demo';
export const STANDARD_PORT = 8742;

// git ohne Nutzer- und System-Konfiguration (keine Hooks, kein insteadOf, keine Signatur), Name/Mail fest.
const git = (cwd: string, ...a: string[]) => execFileSync('git', [
  '-c', 'user.name=dirigent-demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...a,
], { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, GIT_CONFIG_GLOBAL: '/dev/null', GIT_CONFIG_NOSYSTEM: '1' } }).trim();

const pfadeIn = (ordner: string) => ({
  bare: join(ordner, 'origin.git'), repo: join(ordner, 'repo'), wt: join(ordner, 'wt'),
  tickets: join(ordner, 'tickets.json'), workflow: join(ordner, 'WORKFLOW.md'), kennzeichen: join(ordner, KENNZEICHEN),
});

// Echter Pfad auch für (noch) nicht vorhandene Ordner: realpath des nächsten vorhandenen Vorfahren plus Rest.
function echt(p: string): string {
  const rest: string[] = [];
  for (let a = p; ; a = dirname(a)) {
    try { return join(realpathSync(a), ...rest); } catch { if (dirname(a) === a) return p; rest.unshift(basename(a)); }
  }
}
const innerhalb = (basis: string, p: string) => { const r = relative(basis, p); return r === '' || (r !== '..' && !r.startsWith(`..${sep}`) && !isAbsolute(r)); };

// Beispiel-Projekt je Sprache: Modul mit einer Funktion und ihr Test.
const beispiel = (datei: string, plus: string) => ({
  [`${datei}.mjs`]: `export function ${plus}(a, b) {\n  return a + b;\n}\n`,
  [`${datei}.test.mjs`]: `import { test } from 'node:test';\nimport assert from 'node:assert/strict';\nimport { ${plus} } from './${datei}.mjs';\n\ntest('${plus}', () => {\n  assert.equal(${plus}(2, 3), 5);\n});\n`,
});
const TEXT = {
  de: {
    dateien: beispiel('rechner', 'addiere'),
    readme: '# Beispiel-Projekt der dirigent-Demo\n\nEin kleiner Rechner (`rechner.mjs`) mit Test (`node --test`).\n',
    tickets: [
      { id: 'DEMO-1', agent: 'plan', titel: 'Funktion subtrahiere ergänzen (mit Test)', beschreibung: 'In `rechner.mjs` fehlt `subtrahiere(a, b)`. Bitte ergänzen und in `rechner.test.mjs` testen.' },
      { id: 'DEMO-2', agent: 'auto', titel: 'README: Abschnitt Benutzung', beschreibung: 'Die README.md braucht einen kurzen Abschnitt „Benutzung“: wie man den Rechner importiert und die Tests startet.' },
    ],
    hinweis: (o: { ordner: string; port: number; portWf: number; trocken: boolean }) => [
      `Demo${o.trocken ? ' (Trockenlauf, ohne Modell)' : ''}: Status-Seite http://127.0.0.1:${o.port}/, Ordner ${o.ordner}`,
      `Freigaben im Dashboard brauchen den Schlüssel: node src/main.ts schluessel-link ${JSON.stringify(join(o.ordner, 'WORKFLOW.md'))} ausführen und den Link öffnen${o.port === o.portWf ? '' : ` (im Link Port ${o.portWf} durch ${o.port} ersetzen)`}.`,
      `Plan von DEMO-1 freigeben, sobald es auf „Blocked“ steht: im Dashboard oder mit node src/main.ts demo ok DEMO-1 --ordner ${JSON.stringify(o.ordner)}`,
      'Beenden mit Strg+C. Aufräumen: den Ordner löschen.',
    ].join('\n'),
  },
  en: {
    dateien: beispiel('calculator', 'add'),
    readme: '# Example project of the dirigent demo\n\nA small calculator (`calculator.mjs`) with a test (`node --test`).\n',
    tickets: [
      { id: 'DEMO-1', agent: 'plan', titel: 'Add a subtract function (with test)', beschreibung: '`calculator.mjs` lacks `subtract(a, b)`. Please add it and test it in `calculator.test.mjs`.' },
      { id: 'DEMO-2', agent: 'auto', titel: 'README: usage section', beschreibung: 'README.md needs a short “Usage” section: how to import the calculator and run the tests.' },
    ],
    hinweis: (o: { ordner: string; port: number; portWf: number; trocken: boolean }) => [
      `Demo${o.trocken ? ' (dry run, no model)' : ''}: status page http://127.0.0.1:${o.port}/, folder ${o.ordner}`,
      `Approvals in the dashboard need the key: run node src/main.ts schluessel-link ${JSON.stringify(join(o.ordner, 'WORKFLOW.md'))} and open the link${o.port === o.portWf ? '' : ` (replace port ${o.portWf} with ${o.port} in the link)`}.`,
      `Approve the plan of DEMO-1 once it is “Blocked”: in the dashboard or with node src/main.ts demo ok DEMO-1 --ordner ${JSON.stringify(o.ordner)}`,
      'Stop with Ctrl+C. Clean up: delete the folder.',
    ].join('\n'),
  },
};

// Demo-Prompt: wie die Vorlage, aber ohne bin/zweitmeinung.sh, ohne gh und ohne PR; Ende ist „In Review“ mit Zweig auf dem lokalen origin.
// Die Zeilen „Urteil: …“ bleiben auch auf Englisch deutsch, dirigent liest sie so.
const PROMPT: Record<Sprache, string> = {
  de: `Du bearbeitest das Demo-Ticket **{{ticket}}** selbstständig in diesem Git-Worktree (Zweig \`agent/{{ticket}}\`). Es ist eine Demo: kleines Beispiel-Projekt, origin ist ein lokales Repo, es gibt kein GitHub. Dein einziger Weg nach außen ist der Ablage-Ordner \`{{ablage}}\`: dirigent postet dort liegende Dateien als Kommentare und setzt den Status.

## Ticket

**{{titel}}**

{{beschreibung}}

Bisherige Kommentare:

{{kommentare}}

## Regeln

- Kleinster Diff, der das Ticket löst. Tests laufen mit \`node --test\`.
- Kein \`gh\`, kein Merge, kein Push auf \`main\`. Gepusht wird nur mit \`git push -u origin agent/{{ticket}}\`.
- Dateien in der Ablage schreibst du in einem Zug, jede genau einmal.

## Ablauf

1. **Plan:** Lies Ticket und Code. Schreibe \`{{ablage}}/1-plan.md\` (betroffene Dateien, Test, Fertig-Kriterium).
2. **Zweitmeinung:** Führe \`@SKRIPT@ "$DIRIGENT_ABLAGE"\` aus. Exit 1 ist hier normal (die Demo hat keinen externen Prüfer): Lass einen Subagenten den Plan kritisch prüfen. Seine Antwort kommt nach \`{{ablage}}/2-zweitmeinung.md\`, erste Zeile \`Urteil: tragfähig\`, \`Urteil: tragfähig mit Änderungen\` oder \`Urteil: nicht tragfähig\`, letzte Zeile die \`plan-sha256\`-Zeile aus der Ausgabe des Skripts, unverändert.
3. **Plan abgeben:** \`{{ablage}}/ergebnis.json\` mit \`{"ergebnis":"plan","text":"…","dateien":["…"]}\`, dann aufhören.
4. **Bauen** (in der Fortsetzung): umsetzen, \`node --test\` ausführen, committen mit \`[{{ticket}}]\` in der ersten Zeile, \`git push -u origin agent/{{ticket}}\`.
5. **Review:** Lass einen Subagenten den Diff prüfen. Seine Antwort kommt nach \`{{ablage}}/4-review.md\`, erste Zeile \`Urteil: freigabe\` oder \`Urteil: nachbessern\`. Bei „nachbessern“: nachbessern, testen, committen, pushen.
6. **Abschluss:** \`{{ablage}}/5-zusammenfassung.md\`, dann \`{{ablage}}/ergebnis.json\` mit \`{"ergebnis":"review","text":"…"}\` (ohne PR).

Blockiert: \`{{ablage}}/ergebnis.json\` mit \`{"ergebnis":"blocked","text":"<Frage>"}\`.

===FORTSETZUNG===
Du setzt die Arbeit am Demo-Ticket **{{ticket}}** fort; Regeln und Ablauf von vorhin gelten, die Ablage ist \`{{ablage}}\`. Sieh nach, was schon da ist, und mach beim ersten offenen Schritt weiter.

**{{phase}}**

## Ticket-Beschreibung (aktuell)

{{beschreibung}}

## Auftrag von dirigent

{{auftrag}}

Neue Kommentare:

{{kommentare}}

Freigegebene Bereiche: {{freigaben}}
`,
  en: `You work on the demo issue **{{ticket}}** on your own in this git worktree (branch \`agent/{{ticket}}\`). This is a demo: a small example project, origin is a local repo, there is no GitHub. Your only way out is the drop folder \`{{ablage}}\`: dirigent posts the files there as comments and sets the state.

## Ticket

**{{titel}}**

{{beschreibung}}

Comments so far:

{{kommentare}}

## Rules

- Smallest diff that solves the issue. Tests run with \`node --test\`.
- No \`gh\`, no merge, no push to \`main\`. Push only with \`git push -u origin agent/{{ticket}}\`.
- Write each file in the drop folder in one go, exactly once.

## Steps

1. **Plan:** read issue and code. Write \`{{ablage}}/1-plan.md\` (files to change, test, done criterion).
2. **Second opinion:** run \`@SKRIPT@ "$DIRIGENT_ABLAGE"\`. Exit 1 is normal here (the demo has no external reviewer): have a subagent review the plan critically. Its answer goes to \`{{ablage}}/2-zweitmeinung.md\`, first line \`Urteil: tragfähig\`, \`Urteil: tragfähig mit Änderungen\` or \`Urteil: nicht tragfähig\`, last line the \`plan-sha256\` line from the script's output, unchanged.
3. **Hand in the plan:** \`{{ablage}}/ergebnis.json\` with \`{"ergebnis":"plan","text":"…","dateien":["…"]}\`, then stop.
4. **Build** (in the continuation): implement, run \`node --test\`, commit with \`[{{ticket}}]\` in the first line, \`git push -u origin agent/{{ticket}}\`.
5. **Review:** have a subagent review the diff. Its answer goes to \`{{ablage}}/4-review.md\`, first line \`Urteil: freigabe\` or \`Urteil: nachbessern\`. On “nachbessern”: fix, test, commit, push.
6. **Finish:** \`{{ablage}}/5-zusammenfassung.md\`, then \`{{ablage}}/ergebnis.json\` with \`{"ergebnis":"review","text":"…"}\` (no PR).

Blocked: \`{{ablage}}/ergebnis.json\` with \`{"ergebnis":"blocked","text":"<question>"}\`.

===FORTSETZUNG===
You continue the work on the demo issue **{{ticket}}**; rules and steps from before apply, the drop folder is \`{{ablage}}\`. Check what is already there and continue at the first open step.

**{{phase}}**

## Ticket description (current)

{{beschreibung}}

## Task from dirigent

{{auftrag}}

New comments:

{{kommentare}}

Approved areas: {{freigaben}}
`,
};

// Demo-WORKFLOW: konservativ (läuft neben dem echten Dienst), Staging, Benachrichtigung und Update aus. Pfade als TOML-Strings über
// JSON.stringify (jede JSON-Zeichenkette ist ein gültiger TOML-Basic-String, auch mit Anführungszeichen, Backslash, Steuerzeichen).
// Die Zweitmeinung holt die Session wie in einer echten WORKFLOW über bin/zweitmeinung.sh: Nur dessen Ausgabe enthält die Zeile plan-sha256,
// ohne die dirigent den Plan nicht annimmt.
export function demoWorkflowText(ordner: string, port: number, sprache: Sprache, dirigentDir: string): string {
  const p = pfadeIn(ordner);
  const s = JSON.stringify;
  const kopf = [
    '# Demo-Konfiguration, erzeugt von `node src/main.ts demo`. repo, worktrees und tracker.datei müssen im Demo-Ordner bleiben.',
    'max_parallel = 2', 'max_bau = 1', 'max_runden = 40', 'max_fortsetzungen = 2', 'max_nacharbeit = 1',
    'haenger_min = 10', 'max_lauf_min = 30', 'min_frei_gb = 1', 'min_ram_gb = 1', `port = ${port}`,
    'modell = "sonnet"', 'modell_bau = "sonnet"',
    `repo = ${s(p.repo)}`, 'basis_zweig = "main"', `worktrees = ${s(p.wt)}`, 'aufbau = "true"',
    `sprache = "${sprache}"`, `zeitzone = ${s(Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC')}`,
    'isolation = "streng"', `isolation_pfade = [${s(p.bare)}]`, 'freigabe_logins = ["demo"]',
    '', '[tracker]', 'typ = "datei"', `datei = ${s(p.tickets)}`, 'projekt = "DEMO"', 'bot_logins = ["dirigent"]',
    'bereit = "Ready"', 'laeuft = "In Progress"', 'review = "In Review"', 'blockiert = "Blocked"', 'fertig = "Done"', 'abgebrochen = "Canceled"',
    '', '[zweitmeinung]', 'pruefer = []',
    '', '[staging]', 'aktiv = false',
    '', '[benachrichtigung]', 'desktop = false',
    '', '[update]', 'aktiv = false',
  ];
  const skript = `'${join(dirigentDir, 'bin', 'zweitmeinung.sh').replaceAll("'", "'\\''")}'`;
  return `---\n${kopf.join('\n')}\n---\n${PROMPT[sprache].replace('@SKRIPT@', () => skript)}`;
}

function anlegen(ordner: string, port: number, sprache: Sprache, dirigentDir: string) {
  const p = pfadeIn(ordner);
  const wf = demoWorkflowText(ordner, port, sprache, dirigentDir);
  pruefeWorkflowText(wf); // vor dem ersten Schreiben
  mkdirSync(p.repo, { recursive: true });
  git(ordner, 'init', '-q', '--bare', '-b', 'main', p.bare);
  git(p.repo, 'init', '-q', '-b', 'main');
  writeFileSync(join(p.repo, 'README.md'), TEXT[sprache].readme);
  for (const [datei, inhalt] of Object.entries(TEXT[sprache].dateien)) writeFileSync(join(p.repo, datei), inhalt);
  git(p.repo, 'add', '.');
  git(p.repo, 'commit', '-q', '--no-verify', '-m', 'Beispiel-Projekt');
  git(p.repo, 'remote', 'add', 'origin', p.bare);
  git(p.repo, 'push', '-q', '--no-verify', 'origin', 'main');
  writeFileSync(p.tickets, `${JSON.stringify(TEXT[sprache].tickets, null, 2)}\n`);
  writeFileSync(p.workflow, wf);
  writeFileSync(p.kennzeichen, '{"demo":1}\n'); // zuletzt: erst jetzt gilt der Ordner als Demo-Anlage
}

// Weiterverwenden nur mit Kennzeichen, WORKFLOW-Pfaden im Ordner und origin (fetch und push) = origin.git im Ordner.
function pruefeAnlage(ordner: string) {
  const p = pfadeIn(ordner);
  const nein = (grund: string): never => { throw new Error(`${ordner}: ${grund}; nichts geändert. Anderen Ordner mit --ordner wählen.`); };
  if (!lstatSync(p.kennzeichen, { throwIfNoEntry: false })?.isFile()) nein(`nicht leer und keine Demo-Anlage (${KENNZEICHEN} fehlt)`);
  if (!lstatSync(p.workflow, { throwIfNoEntry: false })?.isFile()) nein('WORKFLOW.md fehlt oder ist keine Datei');
  const k = pruefeWorkflowText(readFileSync(p.workflow, 'utf8'));
  const t = k.e.tracker;
  const gleich = (a: string, b: string) => echt(a) === echt(b);
  if (!gleich(k.e.repo, p.repo) || !gleich(k.e.worktrees, p.wt) || t.typ !== 'datei' || !gleich(t.datei, p.tickets)) {
    nein('WORKFLOW.md zeigt mit repo, worktrees oder tracker.datei aus dem Demo-Ordner heraus (oder tracker.typ ist nicht "datei")');
  }
  // Nur die strenge Hülle verdeckt tickets/ und wt/.dirigent vor der Session; sonst könnte sie Antworten und Freigaben selbst schreiben.
  if (k.e.isolation !== 'streng') nein('isolation ist nicht "streng"');
  // Kein Symlink an den Stellen, an denen Dienst und Sessions schreiben (Symlinks in übergeordneten Ordnern bleiben erlaubt).
  const ls = (pfad: string) => lstatSync(pfad, { throwIfNoEntry: false });
  if (!ls(p.bare)?.isDirectory()) nein('origin.git fehlt oder ist ein Symlink');
  if (!ls(p.repo)?.isDirectory() || !ls(join(p.repo, '.git'))?.isDirectory()) nein('repo fehlt, ist ein Symlink oder hat kein eigenes .git-Verzeichnis');
  if (!ls(p.tickets)?.isFile()) nein('tickets.json fehlt oder ist ein Symlink');
  if (ls(p.wt) && !ls(p.wt)!.isDirectory()) nein('wt ist kein Ordner (oder ein Symlink)');
  // origin so lesen, wie der Dienst später git aufruft (mit der Nutzer-Konfiguration): ein insteadOf, das origin umleitet, fällt hier auf.
  for (const art of [[], ['--push']]) {
    const urls = execFileSync('git', ['remote', 'get-url', '--all', ...art, 'origin'], { cwd: p.repo, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim().split('\n');
    const url = urls[0];
    if (urls.length !== 1 || !isAbsolute(url) || !gleich(url, p.bare)) nein(`origin des Demo-Repos zeigt nicht auf ${p.bare}`);
  }
  return k;
}

// Ordner anlegen (fehlt oder leer) bzw. als Demo-Anlage prüfen; liefert den Pfad der Demo-WORKFLOW und bei --trocken den claude-Ersatz.
export function demoVorbereiten(o: { ordner: string; dirigentDir: string; port?: number; sprache?: Sprache; trocken?: boolean }) {
  if (!isAbsolute(o.ordner)) throw new Error(`--ordner muss ein absoluter Pfad sein: ${o.ordner}`);
  if (innerhalb(echt(o.dirigentDir), echt(o.ordner))) throw new Error(`--ordner ${o.ordner} liegt im dirigent-Ordner; bitte einen Ordner außerhalb wählen.`);
  const st = lstatSync(o.ordner, { throwIfNoEntry: false });
  if (st && !st.isDirectory()) throw new Error(`${o.ordner} ist kein Ordner (oder ein Symlink); nichts geändert.`);
  const p = pfadeIn(o.ordner);
  const neu = !st || readdirSync(o.ordner).length === 0;
  if (neu) {
    // Auch die frische Anlage prüfen: der Dienst ruft git später mit der Nutzer-Konfiguration auf (insteadOf).
    try { anlegen(o.ordner, o.port ?? STANDARD_PORT, o.sprache ?? 'de', o.dirigentDir); pruefeAnlage(o.ordner); } catch (err) {
      // Nur Eigenes entfernen: der Ordner fehlte oder war leer.
      if (!st) rmSync(o.ordner, { recursive: true, force: true });
      else for (const n of readdirSync(o.ordner)) rmSync(join(o.ordner, n), { recursive: true, force: true });
      throw err;
    }
  } else pruefeAnlage(o.ordner); // ändert nichts: --port gilt beim Weiterverwenden nur für diesen Start (main.ts)
  const claude = o.trocken ? [process.execPath, fileURLToPath(new URL('../bin/demo-claude.mjs', import.meta.url))] : undefined;
  return { workflow: p.workflow, neu, claude };
}

// ponytail: Fehlermeldungen und Aufruf nur deutsch wie der übrige Start in main.ts; nur der Start-Hinweis folgt der Demo-Sprache.
// ponytail: kein Schutz, falls der echte Dienst während der Demo ein Update auf das gemeinsame dirigent-Verzeichnis anwendet (docs/referenz.de.md „Ausprobieren ohne YouTrack/GitHub“).
const AUFRUF = 'Aufruf: node src/main.ts demo [--ordner X] [--port N] [--trocken] [--sprache de|en]\n       node src/main.ts demo ok <TICKET> [--ordner X]';

// Zahl = Exit-Code (Hilfe, Fehler, `demo ok`); sonst startet main.ts den Dienst mit dieser WORKFLOW.
export async function demoCli(args: string[], o: { ordner: string; dirigentDir: string }): Promise<number | { workflow: string; claude?: string[]; port: number; hinweis: string }> {
  let a;
  try {
    a = parseArgs({ args, allowPositionals: true, options: { ordner: { type: 'string' }, port: { type: 'string' }, trocken: { type: 'boolean' }, sprache: { type: 'string' } } });
  } catch (err) { console.error(`${(err as Error).message}\n${AUFRUF}`); return 2; }
  const [befehl, ticket, ...rest] = a.positionals;
  const v = a.values;
  try {
    if (befehl === 'ok') {
      if (!ticket || rest.length || v.port !== undefined || v.trocken || v.sprache !== undefined) { console.error(AUFRUF); return 2; }
      const k = pruefeAnlage(o.ordner);
      console.log(`${ticket}: ${gibPlanFrei(k.e, ticket)}`);
      return 0;
    }
    if (befehl !== undefined) { console.error(AUFRUF); return 2; }
    const port = v.port === undefined ? undefined : /^\d{1,5}$/.test(v.port) && +v.port >= 1 && +v.port <= 65535 ? +v.port : null;
    if (port === null) throw new Error(`--port: ganze Zahl von 1 bis 65535 erwartet, nicht ${v.port}`);
    if (v.sprache !== undefined && v.sprache !== 'de' && v.sprache !== 'en') throw new Error('--sprache: nur „de“ oder „en“');
    const r = demoVorbereiten({ ordner: o.ordner, dirigentDir: o.dirigentDir, port, sprache: v.sprache as Sprache | undefined, trocken: v.trocken });
    const e = pruefeWorkflowText(readFileSync(r.workflow, 'utf8')).e;
    const wirksam = port ?? e.port;
    return { workflow: r.workflow, claude: r.claude, port: wirksam, hinweis: TEXT[e.sprache].hinweis({ ordner: o.ordner, port: wirksam, portWf: e.port, trocken: !!v.trocken }) };
  } catch (err) {
    console.error(`demo: ${(err as Error).message}`);
    return 1;
  }
}
