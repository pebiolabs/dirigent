// `node src/main.ts init [ziel] [--sprache de|en] [--antworten datei.json] [--force]`: Einrichtungsassistent für WORKFLOW.md.
// Grundlage ist WORKFLOW.example.<sprache>.md; nur Werte im Kopf und der Basiszweig im Prompt-Rumpf ändern sich.
// Fragt keinen Token/Schlüssel ab und schreibt keinen. Schreibt nie über eine bestehende Datei ohne --force.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, linkSync, lstatSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { parseArgs } from 'node:util';
import { parse } from 'smol-toml';
import { httpsUrl } from './als-benutzer.ts';
import { basisZweig, pruefeWorkflowText, type Einstellungen } from './config.ts';
import { doctor as echterDoctor } from './doctor.ts';
import { echtFragen } from './installieren.ts';
import { aktualisiereKapazitaetText, aktualisiereNachMergeText, serialisiereInline, setzeKopfWert } from './einstellungen.ts';
import { liesHost, schlageKapazitaetVor } from './kapazitaet.ts';
import { ohneToken } from './prozess.ts';
import { modellAngebot, type Angebot, type AngebotEintrag } from './modelle.ts';
import { hatProgramm, type Pruefer } from './pruefer.ts';
import { nachMergeAus } from './staging.ts';

type Sprache = 'de' | 'en';
type Host = { hostRamGb: number; kerne: number };
export type Werte = {
  repo: string; basis_zweig: string; worktrees: string; aufbau: string; tracker_url: string; projekt: string;
  login: string; isolation: 'streng' | 'docker-sperre'; zeitzone: string; port: number; bau_peak_gb?: number; als_benutzer?: string;
  pruefung?: string; // nur mit als_benutzer
  github_repo?: string; // gesetzt = tracker github (tracker_url und projekt bleiben dann ungenutzt)
  nach_merge?: string; // workflow:<datei> oder umgebung:<name>; fehlt oder "fertig" = [staging] aktiv = false
  merge?: 'github' | 'dirigent' | 'selbst'; // fehlt = Zeile der Vorlage ("selbst"); init setzt es immer
};
// Erlaubte Schlüssel der Antwort-Datei (--antworten); nicht genannte nehmen den Vorschlag.
// pruefer_modell und pruefer_url gelten nur zusammen mit pruefer. Fehlt pruefer, gilt die alte Regel: codex im PATH → codex, sonst leere Kette.
// Bei tracker = github werden tracker_url, projekt, login und isolation nicht gefragt (eine Antwort dazu bleibt ungenutzt).
export const ANTWORT_SCHLUESSEL = ['sprache', 'repo', 'tracker', 'github_repo', 'basis_zweig', 'worktrees', 'aufbau', 'tracker_url', 'projekt', 'login', 'isolation', 'zeitzone', 'port', 'bau_peak_gb', 'pruefer', 'pruefer_modell', 'pruefer_url', 'session_benutzer', 'pruefung', 'merge', 'nach_merge'] as const;
type Schluessel = (typeof ANTWORT_SCHLUESSEL)[number];
// Antwort-Datei: als_benutzer ist der frühere Name von session_benutzer und gilt weiter. null = beide genannt, mit verschiedenen Werten.
export function ohneAltenNamen(roh: Record<string, unknown>): Record<string, unknown> | null {
  if (!('als_benutzer' in roh)) return roh;
  const { als_benutzer: alt, ...rest } = roh;
  if ('session_benutzer' in rest && rest.session_benutzer !== alt) return null;
  return { ...rest, session_benutzer: alt };
}
// Vorgabe für Claude als Prüfer: anderes Modell als der Planer der Vorlage (opus), in den Abos enthalten. Nicht fable: Das kostet je nach Abo
// Nutzungsguthaben, und `claude -p` fragt davor nicht nach.
const PRUEFER_CLAUDE = 'sonnet';
// Bau-Peak, der zur Schwelle der Vorlage passt (min_ram_gb 8 = 6 + 2 für eine Plan-Session, siehe kapazitaet.ts). Annahme, nicht gemessen.
const VORLAGE_BAU_PEAK_GB = 6;
const PRUEFER_WAHL: Record<string, Pruefer['name']> = { 1: 'claude', 2: 'codex', 3: 'agy', 4: 'lokal', claude: 'claude', codex: 'codex', agy: 'agy', carbon: 'agy', lokal: 'lokal' };
const FM = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/;

const TEXT = {
  de: {
    f: {
      sprache: 'Sprache (de/en)', repo: 'Pfad zum Git-Repo', basis_zweig: 'Basiszweig', worktrees: 'Ordner für Worktrees (nicht im Repo)',
      aufbau: 'Befehl für Abhängigkeiten (aufbau)', tracker_url: 'YouTrack-URL', projekt: 'Projekt-Kürzel (PROJ in PROJ-12)',
      login: 'Dein Tracker-Login (zählt für Freigaben)', isolation: 'Isolation (streng/docker-sperre)', zeitzone: 'Zeitzone (IANA)',
      port: 'Port der Status-Seite', bau_peak_gb: 'Speicherbedarf eines Builds in GB (leer = Standardwerte der Vorlage)',
      session_benutzer: 'Eigener Linux-Benutzer für die Sessions (- = dein Benutzer; anlegen mit sudo bin/setup-benutzer.sh <name>)',
      pruefung: 'Prüfbefehl vor jeder Übernahme (pruefung; leer oder - = keiner)',
      tracker: 'Tracker: Woher kommen die Tickets? (github = GitHub Issues, youtrack)', github_repo: 'GitHub-Repo der Issues (besitzer/name)',
      pruefer: 'Auswahl (1-4)', pruefer_modell: 'Modell des Prüfers', pruefer_url: 'Adresse des lokalen Modells (OpenAI-kompatibel)',
    } as Record<Schluessel, string>,
    pushHook: (d: string) => `Push-Hook gefunden (${d}): Er läuft nicht, wenn dirigent pusht. Was er prüft, gehört in den Prüfbefehl.`,
    nachMergeWahl: 'nur fertig, workflow:<datei>.yml oder umgebung:<name>', mergeWahl: 'nur 1, 2 oder 3',
    werPrueft: (codex: boolean, agy: boolean, github: boolean) => { const da = (x: boolean) => (x ? 'auf diesem Rechner gefunden' : 'auf diesem Rechner nicht gefunden'); return ['Wer prüft die Pläne? (später änderbar in den Einstellungen der Status-Seite)',
      `  1  Claude mit einem anderen Modell als der Planer (${PRUEFER_CLAUDE}); kein weiteres Programm nötig`, `  2  Codex (${da(codex)})`,
      `  3  agy, die Antigravity-CLI (${da(agy)})`, '  4  lokales Modell (Adresse und Name)',
      ...(github ? [] : ['  Ohne eigenen Session-Benutzer meldest du Claude, Codex oder agy einmal eigens als Prüfer an; den Befehl nennt doctor.'])]; },
    prueferWahl: 'nur 1 bis 4 (oder claude, codex, agy, lokal)', planerModell: (m: string) => `${m} ist das Modell des Planers; der Prüfer braucht ein anderes`,
    agyModell: 'Modell des Prüfers (Namen zeigt `agy models`)',
    alsGithub: 'Eigener Linux-Benutzer für die Sessions (bei GitHub Pflicht; `dirigent installieren` richtet ihn geführt ein)',
    alsJN: 'Sessions unter eigenem Linux-Benutzer laufen lassen? (empfohlen) [J/n]: ', jn: 'nur j oder n',
    alsJNSperre: 'Sessions unter eigenem Linux-Benutzer laufen lassen? (empfohlen; setzt isolation = "streng" statt "docker-sperre") [J/n]: ',
    alsWarnung: 'Ohne eigenen Session-Benutzer arbeitet die Session mit deinen Rechten: Sie kann mit deinem GitHub-Login pushen und mergen und Dateien ändern, die deine Programme später ausführen. Hülle und Hook verhindern Versehen, keinen Angriff. Nutze das nur mit Tickets, die du selbst geschrieben hast, und mit Branch-Schutz.',
    alsOhne: 'Trotzdem ohne eigenen Session-Benutzer einrichten? [j/N]: ',
    alsBeide: 'session_benutzer und als_benutzer (früherer Name) stehen beide in den Antworten und sind verschieden; nur session_benutzer behalten.',
    alsAusweg: 'session_benutzer fehlt in den Antworten, darum gilt die Vorgabe „eigener Session-Benutzer“. Ausweg: das genannte Hindernis beheben (origin auf GitHub, isolation = "streng" usw.) oder mit session_benutzer = "-" ausdrücklich ohne ihn einrichten.',
    alsOrigin: 'origin zeigt nicht auf GitHub. Ein eigener Session-Benutzer braucht das heute: Der Dienst übernimmt den Stand der Session, pusht ihn nach GitHub und öffnet dort den PR.',
    alsOhneFrage: 'Darum wird ohne eigenen Session-Benutzer eingerichtet.',
    alsSperre: 'isolation = "docker-sperre" geht nicht mit einem eigenen Session-Benutzer (nur "streng").',
    alsName2: 'Name des Session-Benutzers (`dirigent installieren` richtet ihn geführt ein)',
    alsPflicht: 'bei tracker github Pflicht (eigener Benutzer für die Sessions)', tracker: 'nur „youtrack“ oder „github“',
    githubRepo: 'nur besitzer/name (Buchstaben, Ziffern, . _ -)', repoWahl: 'Deine GitHub-Repos mit Schreibrecht, zuletzt bearbeitete zuerst:', repoNummer: 'GitHub-Repo der Issues (Nummer aus der Liste oder besitzer/name)',
    alsName: 'kein gültiger Linux-Benutzername (klein, a-z 0-9 _ -)', alsIsolation: 'nur mit Isolation „streng“',
    alsFehlt: (a: string) => `Hinweis: Benutzer ${a} gibt es noch nicht. Anlegen mit: sudo bin/setup-benutzer.sh ${a} (docs/referenz.de.md „Session-Benutzer von Hand einrichten“).`,
    leer: 'darf nicht leer sein', steuer: 'enthält unzulässige Steuerzeichen', sprache: 'nur „de“ oder „en“',
    keinOrdner: 'Ordner existiert nicht', keinGit: 'kein Git-Repo', keinOrigin: 'Git-Repo ohne Remote „origin“',
    zweig: 'kein gültiger Zweigname', imRepo: 'darf nicht im Repo liegen', url: 'keine http(s)-URL (ohne Zugangsdaten)',
    projekt: 'nur Buchstaben, Ziffern und _, Anfang mit Buchstabe', isolation: 'nur „streng“ oder „docker-sperre“',
    zeitzone: 'keine bekannte IANA-Zeitzone', port: 'ganze Zahl von 1 bis 65535', gb: 'Zahl größer als 0 (GB)',
    existiert: (p: string) => `${p} existiert bereits (--force ersetzt die Datei).`,
    keinRegulaer: (p: string) => `${p} ist keine reguläre Datei (Symlink oder Ordner).`,
    keinTty: 'Kein Terminal für Fragen: Antworten mit --antworten datei.json übergeben.',
    unbekannt: (k: string) => `unbekannter Schlüssel in den Antworten: ${k}`, typ: 'Text oder Zahl erwartet',
    keinObjekt: 'Antwort-Datei muss ein JSON-Objekt sein', abbruch: 'Abgebrochen.', nichts: 'Nichts geschrieben.',
    kapazitaet: 'Kapazität (Vorschlag aus Rechner und Speicherbedarf eines Builds):',
    wenigRam: (ram: string, k: { min_ram_gb: number; max_parallel: number }, alt: number) => `Rechner hat ${ram} GB RAM: min_ram_gb = ${k.min_ram_gb} statt ${alt}, max_parallel = ${k.max_parallel}; mit dem Wert der Vorlage startete kaum je ein Ticket (änderbar in den Einstellungen).`,
    kapazitaetFehler: (m: string) => `Kapazität nicht berechnet (${m}); die Werte der Vorlage bleiben.`,
    geschrieben: (p: string) => `Geschrieben: ${p}`, doctor: 'Prüfung (doctor):',
    fehltNoch: 'Datei geschrieben, es fehlt noch: siehe ✗.', bereit: 'Datei geschrieben, alles bereit.',
    naechste: (z: string, github: boolean, als?: string) => github ? ['Nächste Schritte:',
      '  1. node src/main.ts installieren: führt durch Session-Benutzer, GitHub-Anmeldung des Dienstes und die Anmeldungen des Session-Benutzers (README.de.md „Installation in 5 Schritten“).',
      `  2. node src/main.ts doctor ${z}`] : ['Nächste Schritte:',
      '  1. YOUTRACK_TOKEN in ~/.config/dirigent/env eintragen (Zeile YOUTRACK_TOKEN=…, chmod 600). Der Assistent fragt und schreibt keinen Token.',
      `  2. Optional: bin/setup-youtrack.sh ${z}`,
      ...(als ? [`  3. Session-Benutzer anlegen: node src/main.ts installieren führt durch alles, von Hand: sudo bin/setup-benutzer.sh ${als}`] : []), `  ${als ? 4 : 3}. node src/main.ts doctor ${z}`],
    aufruf: 'Aufruf: node src/main.ts init [ziel] [--sprache de|en] [--antworten datei.json] [--force]',
    modelle: 'Modelle je Anbieter (unverbindlich; Auswahl später in den Einstellungen der Status-Seite):',
    eintrag: { modelle: (n: number) => `${n} Modelle`, aliasse: 'feste Aliasse, Verbindung ungeprüft',
      nicht_verbunden: 'nicht verbunden', zeitlimit: 'Zeitlimit', fehler: 'Fehler' },
    modelleFehler: 'Modelle je Anbieter nicht abfragbar; Auswahl später in den Einstellungen der Status-Seite.',
    repoGithub: 'Ordner für den Klon des Ziel-Repos',
    rechte: (r: string) => `${r}: erreichbar, Issues an, Schreibrecht (nötig sind Issues, Pull requests, Contents und Actions, jeweils lesen und schreiben; einzeln prüfen lässt sich das beim gh-Login nicht)`,
    keinPush: (r: string) => `${r}: der gh-Login hat kein Schreibrecht (nötig: Issues, Pull requests, Contents und Actions, jeweils lesen und schreiben)`,
    klonFehlt: (b: string) => `Klon fehlt noch: ${b}`, zielFehlt: (p: string) => `Ziel-Projekt fehlt unter ${p}`,
    andererOrigin: (p: string, r: string) => `${p} ist ein Git-Repo mit anderem origin (erwartet github.com/${r}); anderen Pfad wählen`,
    keinGitPruefen: (p: string) => `${p}: kein Git-Repo, Ordner prüfen oder anderen Pfad wählen`,
    halberKlon: (p: string) => `${p}: Klon abgebrochen (kein HEAD); Ordner entfernen, dann erneut`,
    leeresRepo: (p: string) => `${p}: Repo braucht mindestens einen Commit auf dem Basiszweig`,
    basisFehlt: (z: string) => `Basiszweig origin/${z} fehlt lokal`,
    aufbauOhneKlon: 'Ohne Klon kann der Aufbau nicht aus der Lockdatei bestimmt werden; erneut dirigent installieren',
    aufbauOhneKlonAntworten: 'aufbau nicht ableitbar, Klon fehlt: klonen oder aufbau in --antworten angeben',
    portBelegt: (n: number) => `Port ${n} ist belegt`, portProbe: (n: number) => `Port ${n} nicht prüfbar; Vorgabe ohne Suche`,
  },
  en: {
    f: {
      sprache: 'Language (de/en)', repo: 'Path to the git repo', basis_zweig: 'Base branch', worktrees: 'Folder for worktrees (outside the repo)',
      aufbau: 'Command for dependencies (aufbau)', tracker_url: 'YouTrack URL', projekt: 'Project prefix (PROJ in PROJ-12)',
      login: 'Your tracker login (counts for approvals)', isolation: 'Isolation (streng/docker-sperre)', zeitzone: 'Time zone (IANA)',
      port: 'Status page port', bau_peak_gb: 'Memory needed by one build in GB (empty = template defaults)',
      session_benutzer: 'Own Linux user for the sessions (- = your user; create with sudo bin/setup-benutzer.sh <name>)',
      pruefung: 'Check command before every handover (pruefung; empty or - = none)',
      tracker: 'Tracker: where do the tickets come from? (github = GitHub Issues, youtrack)', github_repo: 'GitHub repo of the issues (owner/name)',
      pruefer: 'Choice (1-4)', pruefer_modell: 'Model of the reviewer', pruefer_url: 'Address of the local model (OpenAI-compatible)',
    } as Record<Schluessel, string>,
    pushHook: (d: string) => `Push hook found (${d}): it does not run when dirigent pushes. Put what it checks into the check command.`,
    nachMergeWahl: 'only fertig, workflow:<file>.yml or umgebung:<name>', mergeWahl: 'only 1, 2 or 3',
    werPrueft: (codex: boolean, agy: boolean, github: boolean) => { const da = (x: boolean) => (x ? 'found on this machine' : 'not found on this machine'); return ['Who reviews the plans? (can be changed later in the status page settings)',
      `  1  Claude with a different model than the planner (${PRUEFER_CLAUDE}); no further program needed`, `  2  Codex (${da(codex)})`,
      `  3  agy, the Antigravity CLI (${da(agy)})`, '  4  local model (address and name)',
      ...(github ? [] : ['  Without a session user of its own, Claude, Codex or agy needs one separate login as reviewer; doctor names the command.'])]; },
    prueferWahl: 'only 1 to 4 (or claude, codex, agy, lokal)', planerModell: (m: string) => `${m} is the planner's model; the reviewer needs a different one`,
    agyModell: 'Model of the reviewer (`agy models` lists the names)',
    alsGithub: 'Own Linux user for the sessions (required with GitHub; `dirigent installieren` guides you through it)',
    alsJN: 'Run sessions as their own Linux user? (recommended) [Y/n]: ', jn: 'only y or n',
    alsJNSperre: 'Run sessions as their own Linux user? (recommended; sets isolation = "streng" instead of "docker-sperre") [Y/n]: ',
    alsWarnung: 'Without a session user of its own the session works with your rights: it can push and merge with your GitHub login and change files that your programs run later. Sandbox and hook prevent mistakes, not an attack. Use this only with tickets you wrote yourself, and with branch protection.',
    alsOhne: 'Set up without a session user of its own anyway? [y/N]: ',
    alsBeide: 'the answers contain both session_benutzer and als_benutzer (its former name) with different values; keep only session_benutzer.',
    alsAusweg: 'session_benutzer is missing in the answers, so the default "session user of its own" applies. Way out: fix the obstacle named (origin on GitHub, isolation = "streng" etc.), or set up without one explicitly with session_benutzer = "-".',
    alsOrigin: 'origin does not point to GitHub. A session user of its own needs that today: the service takes over the state of the session, pushes it to GitHub and opens the pull request there.',
    alsOhneFrage: 'So this sets up without a session user of its own.',
    alsSperre: 'isolation = "docker-sperre" does not work with a session user of its own (only "streng").',
    alsName2: 'Name of the session user (`dirigent installieren` guides you through it)',
    alsPflicht: 'required with tracker github (own user for the sessions)', tracker: 'only "youtrack" or "github"',
    githubRepo: 'owner/name only (letters, digits, . _ -)', repoWahl: 'Your GitHub repos with write access, most recently changed first:', repoNummer: 'GitHub repo of the issues (number from the list or owner/name)',
    alsName: 'not a valid Linux user name (lower case, a-z 0-9 _ -)', alsIsolation: 'only with isolation "streng"',
    alsFehlt: (a: string) => `Note: user ${a} does not exist yet. Create it with: sudo bin/setup-benutzer.sh ${a} (README.md "Installation in 5 steps").`,
    leer: 'must not be empty', steuer: 'contains control characters', sprache: 'only "de" or "en"',
    keinOrdner: 'folder does not exist', keinGit: 'not a git repo', keinOrigin: 'git repo without remote "origin"',
    zweig: 'not a valid branch name', imRepo: 'must not be inside the repo', url: 'not an http(s) URL (without credentials)',
    projekt: 'letters, digits and _ only, starting with a letter', isolation: 'only "streng" or "docker-sperre"',
    zeitzone: 'not a known IANA time zone', port: 'whole number from 1 to 65535', gb: 'number greater than 0 (GB)',
    existiert: (p: string) => `${p} already exists (--force replaces the file).`,
    keinRegulaer: (p: string) => `${p} is not a regular file (symlink or folder).`,
    keinTty: 'No terminal for questions: pass answers with --antworten file.json.',
    unbekannt: (k: string) => `unknown key in answers: ${k}`, typ: 'text or number expected',
    keinObjekt: 'answers file must be a JSON object', abbruch: 'Aborted.', nichts: 'Nothing written.',
    kapazitaet: 'Capacity (suggested from this machine and the memory one build needs):',
    wenigRam: (ram: string, k: { min_ram_gb: number; max_parallel: number }, alt: number) => `This machine has ${ram} GB RAM: min_ram_gb = ${k.min_ram_gb} instead of ${alt}, max_parallel = ${k.max_parallel}; with the template value hardly any ticket would ever start (can be changed in the settings).`,
    kapazitaetFehler: (m: string) => `Capacity not computed (${m}); template values stay.`,
    geschrieben: (p: string) => `Written: ${p}`, doctor: 'Check (doctor):',
    fehltNoch: 'File written, still missing: see ✗.', bereit: 'File written, all set.',
    naechste: (z: string, github: boolean, als?: string) => github ? ['Next steps:',
      '  1. node src/main.ts installieren: guides you through the session user, the service\'s GitHub login and the logins of the session user (README.md "Installation in 5 steps").',
      `  2. node src/main.ts doctor ${z}`] : ['Next steps:',
      '  1. Put YOUTRACK_TOKEN into ~/.config/dirigent/env (line YOUTRACK_TOKEN=…, chmod 600). The wizard neither asks for nor writes a token.',
      `  2. Optional: bin/setup-youtrack.sh ${z}`,
      ...(als ? [`  3. Create the session user: node src/main.ts installieren guides you through everything, by hand: sudo bin/setup-benutzer.sh ${als}`] : []), `  ${als ? 4 : 3}. node src/main.ts doctor ${z}`],
    aufruf: 'Usage: node src/main.ts init [target] [--sprache de|en] [--antworten file.json] [--force]',
    modelle: 'Models per provider (informational; choose later in the status page settings):',
    eintrag: { modelle: (n: number) => `${n} models`, aliasse: 'fixed aliases, connection not checked',
      nicht_verbunden: 'not connected', zeitlimit: 'timed out', fehler: 'error' },
    modelleFehler: 'Models per provider not available; choose later in the status page settings.',
    repoGithub: 'Folder for the clone of the target repo',
    rechte: (r: string) => `${r}: reachable, issues on, write access (needed are Issues, Pull requests, Contents and Actions, each read and write; a gh login cannot check them one by one)`,
    keinPush: (r: string) => `${r}: the gh login has no write access (needed: Issues, Pull requests, Contents and Actions, each read and write)`,
    klonFehlt: (b: string) => `clone still missing: ${b}`, zielFehlt: (p: string) => `target project missing at ${p}`,
    andererOrigin: (p: string, r: string) => `${p} is a git repo with a different origin (expected github.com/${r}); choose another path`,
    keinGitPruefen: (p: string) => `${p}: not a git repo, check the folder or choose another path`,
    halberKlon: (p: string) => `${p}: clone aborted (no HEAD); remove the folder, then try again`,
    leeresRepo: (p: string) => `${p}: the repo needs at least one commit on the base branch`,
    basisFehlt: (z: string) => `base branch origin/${z} missing locally`,
    aufbauOhneKlon: 'without a clone the build setup cannot be derived from the lockfile; run dirigent installieren again',
    aufbauOhneKlonAntworten: 'aufbau cannot be derived, clone missing: clone it or set aufbau in --antworten',
    portBelegt: (n: number) => `port ${n} is in use`, portProbe: (n: number) => `port ${n} cannot be checked; default without search`,
  },
};
type Texte = (typeof TEXT)['de'];

// Die Vorlagen nennen main als Basiszweig an festen Stellen im Rumpf (de und en); nur diese ändern sich, sonst bytegleich.
export function passeRumpfAn(rumpf: string, zweig: string): string {
  if (zweig === 'main') return rumpf;
  return rumpf.replace(/`origin\/main`|--base main`|(?:auf|to) `main`/g, (t) => t.replace('main', () => zweig));
}

// Eine Quelle für den GitHub-Tracker: der auskommentierte Block zwischen „# >>> “ und „# <<< “ der Vorlage ersetzt die
// YouTrack-Tabelle [tracker] davor (ab seiner Zeile „# [tracker]“, Kommentarzeichen weg). Marker fehlend oder doppelt → Fehler.
export function githubBlock(kopf: string): string {
  const z = kopf.split('\n');
  const wo = (f: (l: string) => boolean) => z.flatMap((l, i) => (f(l) ? [i] : []));
  const [a, e, t] = [wo((l) => l.startsWith('# >>> ')), wo((l) => l.startsWith('# <<< ')), wo((l) => l === '[tracker]')];
  const b = a.length === 1 ? z.indexOf('# [tracker]', a[0]) : -1;
  if (a.length !== 1 || e.length !== 1 || t.length !== 1 || !(t[0] < a[0] && a[0] < b && b < e[0])
    || z.slice(t[0] + 1, a[0]).some((l) => l.startsWith('['))) throw new Error('Vorlage: GitHub-Block (Marker „# >>> “ … „# <<< “ nach [tracker]) fehlt oder ist doppelt');
  const block = z.slice(b, e[0]);
  if (!block.every((l) => l.startsWith('# '))) throw new Error('Vorlage: GitHub-Block enthält eine nicht auskommentierte Zeile');
  return [...z.slice(0, t[0]), ...block.map((l) => l.slice(2)), ...z.slice(e[0] + 1)].join('\n');
}

// Schritt 5 des Prompts mit als_benutzer (ersetzt die Zeile „5. **PR:** …“ der Vorlage).
export const SCHRITT5_ALS = {
  de: '5. **Abgabe:** alles committen (Arbeitsbaum sauber), `{{ablage}}/5-zusammenfassung.md` (wird der PR-Text), dann `{{ablage}}/ergebnis.json` mit `{"ergebnis":"review","text":"…","inbetriebnahme":[…]}`; in die Liste gehört alles, was nicht echt gelaufen ist (nächster Absatz). Push und PR übernimmt dirigent; `git push` und `gh` sind gesperrt. Vorher führt dirigent die Prüfung des Projekts aus, falls eine eingerichtet ist; besteht sie nicht, bekommst du einen Auftrag mit dem Pfad zu `pruefung-fehler.log`.',
  en: '5. **Hand in:** commit everything (clean working tree), `{{ablage}}/5-zusammenfassung.md` (becomes the PR text), then `{{ablage}}/ergebnis.json` with `{"ergebnis":"review","text":"…","inbetriebnahme":[…]}`; everything that has not really run belongs in the list (next paragraph). dirigent pushes and opens the PR; `git push` and `gh` are blocked. Before that dirigent runs the project\'s check, if one is set up; if it does not pass, you get a task with the path to `pruefung-fehler.log`.',
};
// Rein: Vorlage + geprüfte Werte → Dateiinhalt. Kapazität nur mit bau_peak_gb; scheitert die Rechnung, bleiben die Vorlagenwerte.
// dirigentDir: ersetzt im Rumpf den Platzhalter-Pfad der Vorlage zu bin/zweitmeinung.sh durch den echten Ordner dieser Installation.
// prueferKette: undefined → Zeile der Vorlage; leer → die Session prüft per Subagent.
// Mit als_benutzer läuft die Session als A: zweitmeinung.sh liegt dort in code/<hash>/bin im PATH, der Pfad des Dienst-Benutzers wäre für A falsch.
export function erzeugeWorkflow(vorlage: string, w: Werte, host?: () => Host, dirigentDir?: string, prueferKette?: Pruefer[]): { inhalt: string; kapazitaet: string[]; kapazitaetFehler?: string } {
  const m = FM.exec(vorlage);
  if (!m) throw new Error('Vorlage: Kopf zwischen zwei Zeilen „---“ fehlt');
  let kopf = m[1];
  const wurzel: [string, string | number | string[]][] = [
    ['repo', w.repo], ['basis_zweig', w.basis_zweig], ['worktrees', w.worktrees], ['aufbau', w.aufbau],
    ['isolation', w.isolation], ['zeitzone', w.zeitzone], ['port', w.port], ['freigabe_logins', [w.login]],
  ];
  for (const [k, v] of wurzel) kopf = setzeKopfWert(kopf, null, k, v);
  if (w.github_repo !== undefined) kopf = setzeKopfWert(githubBlock(kopf), 'tracker', 'repo', w.github_repo);
  else {
    kopf = setzeKopfWert(kopf, 'tracker', 'url', w.tracker_url);
    kopf = setzeKopfWert(kopf, 'tracker', 'projekt', w.projekt);
  }
  // In der Vorlage nur auskommentiert: neue Zeile nach isolation.
  if (w.als_benutzer) kopf = setzeKopfWert(kopf, null, 'session_benutzer', w.als_benutzer, 'isolation');
  if (w.pruefung) kopf = setzeKopfWert(kopf, null, 'pruefung', w.pruefung, w.als_benutzer ? 'session_benutzer' : 'isolation'); // ohne: die Konfig-Prüfung unten weist es ab
  if (w.merge) kopf = setzeKopfWert(kopf, null, 'merge', w.merge, 'basis_zweig');
  if (prueferKette) {
    if (kopf.split('\npruefer = [{ name = "codex" }]\n').length !== 2) throw new Error('Vorlage: Zeile „pruefer = [{ name = "codex" }]“ fehlt oder ist doppelt');
    kopf = kopf.replace('\npruefer = [{ name = "codex" }]\n', () => `\npruefer = [${prueferKette.map((x) => serialisiereInline(x)).join(', ')}]\n`);
  }
  let rumpf = passeRumpfAn(m[2], w.basis_zweig);
  if (w.als_benutzer) {
    rumpf = rumpf.replace(/\/(?:pfad\/zu|path\/to)\/dirigent\/bin\/(zweitmeinung\.sh)/g, '$1');
    // Die Session als A pusht nicht und öffnet keinen PR (kein GitHub-Zugang): Schritt 5 nur committen und abgeben, den Rest macht der Dienst.
    const pr = /^5\. \*\*PR:\*\* `git push[^\n]*$/m;
    if (!pr.test(rumpf)) throw new Error('Vorlage: Schritt 5 („5. **PR:** `git push …“) fehlt');
    rumpf = rumpf.replace(pr, (z) => (/, dann /.test(z) ? SCHRITT5_ALS.de : SCHRITT5_ALS.en));
  } else if (dirigentDir !== undefined) {
    // Der Pfad landet in einem Shell-Befehl im Prompt: Backtick (Markdown-Grenze) und Steuerzeichen abweisen,
    // alles außer schlichten Pfadzeichen in einfache Anführungszeichen setzen (dann bleiben Leerzeichen, $() usw. wirkungslos).
    if (/[\x00-\x1f\x7f`]/.test(dirigentDir)) throw new Error('dirigent-Ordner enthält unzulässige Zeichen');
    const skript = (name: string) => {
      const p = `${dirigentDir}/bin/${name}`;
      return /^[\w@%+=:,./-]+$/.test(p) ? p : `'${p.replaceAll("'", "'\\''")}'`;
    };
    rumpf = rumpf.replace(/\/(?:pfad\/zu|path\/to)\/dirigent\/bin\/([\w.-]+)/g, (_, name: string) => skript(name));
  }
  let inhalt = `---\n${kopf}\n---\n${rumpf}`;
  if (w.nach_merge) inhalt = aktualisiereNachMergeText(inhalt, w.nach_merge);
  let kapazitaet: string[] = [];
  let kapazitaetFehler: string | undefined;
  if (w.bau_peak_gb !== undefined) {
    try {
      if (!host) throw new Error('Rechner nicht lesbar');
      const h = host();
      const { begruendung, ...vorschlag } = schlageKapazitaetVor({ hostRamGb: h.hostRamGb, kerne: h.kerne, bauPeakGb: w.bau_peak_gb });
      inhalt = aktualisiereKapazitaetText(inhalt, vorschlag, h.hostRamGb);
      kapazitaet = begruendung;
    } catch (err) {
      kapazitaetFehler = (err as Error).message;
    }
  }
  pruefeWorkflowText(inhalt);
  return { inhalt, kapazitaet, kapazitaetFehler };
}

type Git = (args: string[]) => string; // gibt stdout zurück, wirft bei Fehler
const echtesGit: Git = (a) => execFileSync('git', a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 }).trim();

// Eingaben streng prüfen: keine Steuerzeichen (dann kann tomlString keine TOML-Struktur öffnen), nur erlaubte Werte.
function text(s: string, t: Texte): string {
  if (/[\x00-\x1f\x7f\u2028\u2029]/.test(s)) throw new Error(t.steuer);
  if (!s) throw new Error(t.leer);
  return s;
}
const istZweig = (z: string) => /^[A-Za-z0-9][\w./-]*$/.test(z) && !z.includes('..') && !z.includes('//') && !/[/.]$/.test(z) && !z.endsWith('.lock');
const liegtIn = (eltern: string, kind: string) => {
  const r = relative(eltern, kind);
  return r === '' || (r.split(sep)[0] !== '..' && !isAbsolute(r));
};

// GitHub-Kurzform besitzer/name aus einem origin (HTTPS oder SSH), sonst Fehler.
const ghKurz = (origin: string) => httpsUrl(origin).slice('https://github.com/'.length, -'.git'.length);

function pruefer(t: Texte, git: Git, home: string) {
  // Führendes ~/ gegen HOME auflösen (Antwort-Dateien und Vorschläge wie ~/<name>).
  const pfad = (s: string) => resolve(text(s, t).replace(/^~(?=\/|$)/, () => home));
  return {
    sprache: (s: string): Sprache => { if (s !== 'de' && s !== 'en') throw new Error(t.sprache); return s; },
    // Installer, GitHub: fehlender oder leerer Ordner → klonen; vorhandener Klon nur mit origin auf genau dieses GitHub-Repo.
    repoInstaller: (s: string, ghRepo: string): { pfad: string; klonen: boolean } => {
      const p = pfad(s);
      const st = lstatSync(p, { throwIfNoEntry: false });
      if (!st || (st.isDirectory() && !readdirSync(p).length)) return { pfad: p, klonen: true };
      let wurzel: string;
      try { if (!st.isDirectory()) throw new Error(); wurzel = git(['-C', p, 'rev-parse', '--show-toplevel']); } catch { throw new Error(t.keinGitPruefen(p)); }
      let kurz = '';
      try { kurz = ghKurz(git(['-C', wurzel, 'remote', 'get-url', 'origin'])); } catch { /* anderer Host oder kein origin */ }
      if (kurz.toLowerCase() !== ghRepo.toLowerCase()) throw new Error(t.andererOrigin(wurzel, ghRepo));
      return { pfad: text(wurzel, t), klonen: false };
    },
    repo: (s: string): string => {
      const p = pfad(s);
      if (!existsSync(p) || !statSync(p).isDirectory()) throw new Error(`${t.keinOrdner}: ${p}`);
      let wurzel: string;
      try { wurzel = git(['-C', p, 'rev-parse', '--show-toplevel']); } catch { throw new Error(`${t.keinGit}: ${p}`); }
      try { git(['-C', wurzel, 'remote', 'get-url', 'origin']); } catch { throw new Error(`${t.keinOrigin}: ${wurzel}`); }
      return text(wurzel, t);
    },
    basis_zweig: (s: string): string => { if (!istZweig(s)) throw new Error(t.zweig); return s; },
    worktrees: (s: string, repo: string): string => {
      const p = pfad(s);
      if (liegtIn(repo, p)) throw new Error(t.imRepo);
      return p;
    },
    aufbau: (s: string): string => (s === '' ? '' : text(s, t)), // leer = kein Aufbau
    pruefung: (s: string): string | undefined => (s === '' || s === '-' ? undefined : text(s, t)),
    tracker_url: (s: string): string => {
      let u: URL;
      try { u = new URL(text(s, t)); } catch { throw new Error(t.url); }
      if ((u.protocol !== 'http:' && u.protocol !== 'https:') || u.username || u.password) throw new Error(t.url);
      return s;
    },
    projekt: (s: string): string => { if (!/^[A-Za-z]\w*$/.test(s)) throw new Error(t.projekt); return s; },
    tracker: (s: string): string => { if (s !== 'youtrack' && s !== 'github') throw new Error(t.tracker); return s; },
    // Wie die Konfig-Prüfung (config.ts, tracker.repo).
    github_repo: (s: string): string => {
      if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(s) || ['.', '..'].includes(s.split('/')[1])) throw new Error(t.githubRepo);
      return s;
    },
    login: (s: string): string => text(s, t),
    merge: (s: string): NonNullable<Werte['merge']> => {
      const m = ({ 1: 'selbst', 2: 'dirigent', 3: 'github', selbst: 'selbst', dirigent: 'dirigent', github: 'github' } as const)[s as '1'];
      if (!m) throw new Error(t.mergeWahl);
      return m;
    },
    pruefer: (s: string): Pruefer['name'] => { const k = s.toLowerCase(); if (!Object.hasOwn(PRUEFER_WAHL, k)) throw new Error(t.prueferWahl); return PRUEFER_WAHL[k]; },
    isolation: (s: string): Werte['isolation'] => { if (s !== 'streng' && s !== 'docker-sperre') throw new Error(t.isolation); return s; },
    zeitzone: (s: string): string => {
      text(s, t);
      try { new Intl.DateTimeFormat('en', { timeZone: s }); } catch { throw new Error(t.zeitzone); }
      return s;
    },
    port: (s: string): number => {
      const n = Number(s);
      if (!/^\d{1,5}$/.test(s) || n < 1 || n > 65535) throw new Error(t.port);
      return n;
    },
    // „-“ (wie bei pruefung) oder leer = kein eigener Benutzer. root, all und der eigene Benutzer weist danach die Konfig-Prüfung ab.
    als_benutzer: (s: string, isolation: Werte['isolation']): string | undefined => {
      if (s === '' || s === '-') return undefined;
      if (!/^[a-z_][a-z0-9_-]{0,31}$/.test(s)) throw new Error(t.alsName);
      if (isolation !== 'streng') throw new Error(t.alsIsolation);
      return s;
    },
    bau_peak_gb: (s: string): number | undefined => {
      if (s === '') return undefined;
      const n = Number(s.replace(',', '.'));
      if (!/^\d+(?:[.,]\d+)?$/.test(s) || !(n > 0)) throw new Error(t.gb);
      return n;
    },
  };
}

// Vorschlag für aufbau nur aus dem Lockfile im Repo; ohne Lockfile leer (= kein Aufbau), nie ein geratenes `npm ci`.
function aufbauVorschlag(repo: string): string {
  const je: [string, string][] = [['pnpm-lock.yaml', 'pnpm install --frozen-lockfile'], ['package-lock.json', 'npm ci'], ['yarn.lock', 'yarn install --frozen-lockfile'], ['bun.lock', 'bun install --frozen-lockfile'], ['bun.lockb', 'bun install --frozen-lockfile']];
  return je.find(([d]) => existsSync(join(repo, d)))?.[1] ?? '';
}

// Vorschlag für pruefung: Skript test aus package.json (nicht der Platzhalter von npm), sonst Makefile-Ziel test oder check, sonst leer. Aus einem
// Push-Hook leitet init nichts ab (Argumente, stdin und die Umgebung des Hook-Werkzeugs fehlten), er wird nur genannt.
export function pruefungVorschlag(repo: string): { befehl: string; hook?: string } {
  const hook = ['.husky/pre-push', '.githooks/pre-push'].find((d) => existsSync(join(repo, d)));
  const lies = (d: string) => { try { return readFileSync(join(repo, d), 'utf8'); } catch { return ''; } };
  let test: unknown;
  try { test = (JSON.parse(lies('package.json')) as { scripts?: { test?: unknown } } | null)?.scripts?.test; } catch { /* kein oder kaputtes package.json */ }
  if (typeof test === 'string' && test && !test.includes('no test specified')) return { befehl: `${/^\w+/.exec(aufbauVorschlag(repo))?.[0] ?? 'npm'} run test`, hook };
  const ziel = ['test', 'check'].find((z) => ['GNUmakefile', 'makefile', 'Makefile'].some((d) => new RegExp(`^${z}\\s*:(?!=)`, 'm').test(lies(d))));
  return { befehl: ziel ? `make ${ziel}` : '', hook };
}

// Ziel-Projekt am konfigurierten Pfad (Installer Schritt 3, bei vorhandener und bei frisch geschriebener WORKFLOW.md): Klon vorhanden,
// origin passt, HEAD vorhanden, Basiszweig auf origin. GitHub-origin und Reparatur per `gh repo clone` nur bei tracker github oder
// als_benutzer (wie doctor); YouTrack ohne als_benutzer erlaubt jeden Git-Server und repariert nichts. Löscht nie etwas.
// undefined = in Ordnung; sonst Grund, dazu gh-Argumente zum Klonen (reparierbar) oder ein Befehl als Hinweis.
export type ZielBefund = { grund: string; klonen?: string[]; hinweis?: string } | undefined;
export function pruefeZielProjekt(e: Pick<Einstellungen, 'repo' | 'tracker' | 'als_benutzer' | 'basis_zweig'>, sprache: Sprache, git: Git = echtesGit): ZielBefund {
  const t = TEXT[sprache];
  const repo = e.repo;
  const ghRepo = e.tracker.typ === 'github' ? e.tracker.repo : undefined;
  const st = lstatSync(repo, { throwIfNoEntry: false });
  if (!st || (st.isDirectory() && !readdirSync(repo).length)) {
    return ghRepo ? { grund: t.zielFehlt(repo), klonen: ['repo', 'clone', ghRepo, repo] } : { grund: t.zielFehlt(repo), hinweis: `git clone <url> ${repo}` };
  }
  try { if (!st.isDirectory()) throw new Error(); git(['-C', repo, 'rev-parse', '--show-toplevel']); } catch { return { grund: t.keinGitPruefen(repo) }; }
  let origin: string;
  try { origin = git(['-C', repo, 'remote', 'get-url', 'origin']); } catch { return { grund: `${t.keinOrigin}: ${repo}` }; }
  if (ghRepo || e.als_benutzer) {
    let kurz: string;
    try { kurz = httpsUrl(origin, sprache).slice('https://github.com/'.length, -'.git'.length); } catch (err) { return { grund: (err as Error).message }; }
    if (ghRepo && kurz.toLowerCase() !== ghRepo.toLowerCase()) return { grund: t.andererOrigin(repo, ghRepo) };
  }
  try { git(['-C', repo, 'rev-parse', '--verify', '-q', 'HEAD']); } catch {
    // Abgebrochener Klon (origin hat Zweige) oder leeres Remote-Repo (0 Commits): beides ✗, nichts wird gelöscht.
    let koepfe = '';
    try { koepfe = git(['-C', repo, 'ls-remote', '--heads', 'origin']); } catch { /* nicht erreichbar: wie abgebrochen */ koepfe = '?'; }
    return { grund: koepfe ? t.halberKlon(repo) : t.leeresRepo(repo) };
  }
  const basis = basisZweig(e as Einstellungen);
  try { git(['-C', repo, 'rev-parse', '--verify', '-q', `refs/remotes/origin/${basis}`]); } catch { return { grund: t.basisFehlt(basis), hinweis: `git -C ${repo} fetch origin ${basis}` }; }
  return undefined;
}

// Ohne force exklusiv anlegen (auch ein gleichzeitig angelegtes Ziel wird nicht überschrieben), Modus 0600.
// Mit force nur eine reguläre Datei ersetzen: temporäre Datei im selben Ordner + rename, Modus der alten Datei bleibt.
export function schreibeWorkflow(ziel: string, inhalt: string, force: boolean, t: Texte = TEXT.de) {
  if (!force) {
    // Erst vollständig in eine temporäre Datei, dann per Hardlink exklusiv veröffentlichen: nie eine halbe WORKFLOW.md,
    // und ein inzwischen angelegtes Ziel (auch ein Symlink) wird nicht überschrieben (link scheitert mit EEXIST).
    const neu = join(dirname(ziel), `.${basename(ziel)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
    try {
      writeFileSync(neu, inhalt, { flag: 'wx', mode: 0o600 });
      linkSync(neu, ziel);
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EEXIST') throw new Error(t.existiert(ziel));
      throw err;
    } finally {
      try { rmSync(neu, { force: true }); } catch { /* Ziel steht schon; ein Rest der temporären Datei ist kein Fehlschlag */ }
    }
    return;
  }
  const st = lstatSync(ziel, { throwIfNoEntry: false });
  if (st && (st.isSymbolicLink() || !st.isFile())) throw new Error(t.keinRegulaer(ziel));
  const tmp = join(dirname(ziel), `.${basename(ziel)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmp, inhalt, { flag: 'wx', mode: 0o600 });
    if (st) chmodSync(tmp, st.mode & 0o777);
    renameSync(tmp, ziel);
  } finally {
    rmSync(tmp, { force: true });
  }
}

export type InitDeps = {
  dirigentDir: string; // Ordner mit WORKFLOW.example.<sprache>.md
  standardZiel: string;
  git?: Git;
  host?: () => Host;
  hat?: (programm: string) => boolean; // Tests: ohne echten PATH; Standard: Programm im PATH
  doctor?: (pfad: string) => Promise<{ ok: boolean; zeilen: string[] }>;
  angebot?: (e: ReturnType<typeof pruefeWorkflowText>['e']) => Promise<Angebot>; // Modelle je Anbieter (Tests: ohne echtes codex)
  fragen?: (text: string) => Promise<string>; // ersetzt den Dialog (Tests); Ablehnung mit AbortError = Strg+C
  istTty?: boolean;
  ausgabe?: (s: string) => void;
  env?: NodeJS.ProcessEnv;
  cwd?: string;
  home?: string; // für ~/ in Pfaden und den Vorschlag ~/<name>
  // Aufruf aus `installieren` (Schritt 3): keine eigenen Abschlusszeilen (Kapazität, doctor, Modelle, bereit, nächste Schritte;
  // das macht Schritt 5). GitHub: Rechteprüfung, Klon-Angebot, Port-Kollision.
  ausInstaller?: boolean;
  github?: (repo: string, sprache: Sprache) => Promise<string>; // Rechteprüfung (tracker-github pruefe), Rückgabe Standard-Zweig
  repos?: () => string[]; // Repos des Kontos zur Auswahl (Installer mit Dialog), neueste zuerst; wirft oder leer = nur Eingabe
  klone?: (ghRepo: string, pfad: string) => Promise<boolean>; // Klon-Angebot des Installers ([J/n], gh repo clone)
  portFrei?: (port: number) => Promise<'frei' | 'belegt' | 'fehler'>;
};

// Rechteprüfung über den GitHub-Adapter (dieselbe Prüfung wie doctor); worktrees braucht pruefe() nicht.
// ponytail: die 20 zuletzt bearbeiteten; wer ein älteres Repo will, tippt besitzer/name.
const REPO_LISTE = 20;
const echteRepos = () => execFileSync('gh', ['api', 'user/repos?sort=pushed&per_page=100', '--jq', '.[] | select(.permissions.push and (.archived | not)) | .full_name'],
  { encoding: 'utf8', timeout: 15_000, stdio: ['ignore', 'pipe', 'ignore'], env: ohneToken() }).split('\n').filter(Boolean);
async function echtesGithub(repo: string, sprache: Sprache): Promise<string> {
  const { githubTracker } = await import('./tracker-github.ts');
  return githubTracker({ typ: 'github', repo } as Parameters<typeof githubTracker>[0], '/nonexistent').pruefe(sprache);
}
// Probe auf 127.0.0.1 wie der Dienst; nur EADDRINUSE heißt belegt. Der Server wird immer geschlossen.
export const echtPortFrei = (port: number) => new Promise<'frei' | 'belegt' | 'fehler'>((ok) => {
  const s = createServer();
  s.once('error', (err: NodeJS.ErrnoException) => ok(err.code === 'EADDRINUSE' ? 'belegt' : 'fehler'));
  s.listen(port, '127.0.0.1', () => s.close(() => ok('frei')));
});

// Echte Abfrage mit Abbruchanbindung: Der Kindprozess läuft in eigener Gruppe; bei SIGTERM/SIGINT während der Abfrage
// wird er mit beendet (die WORKFLOW ist da schon geschrieben), sonst überlebte er init.
// nur: nur diese Anbieter abfragen (Installer: nur konfigurierte). Immer mit Filter: Anmeldungen prüft allein die Status-Seite (modelle.ts).
export async function echtesAngebot(e: Parameters<ReturnType<typeof modellAngebot>['angebot']>[0], nur: Parameters<ReturnType<typeof modellAngebot>['angebot']>[1] = ['codex', 'agy', 'lokal'], deps?: Parameters<typeof modellAngebot>[0]): Promise<Angebot> {
  const m = modellAngebot(deps);
  const ab = () => { m.brichAb(); process.exit(130); };
  process.once('SIGTERM', ab);
  process.once('SIGINT', ab);
  try { return await m.angebot(e, nur); } finally {
    process.off('SIGTERM', ab);
    process.off('SIGINT', ab);
    m.brichAb();
  }
}
// Was nach dem Bau gilt und wo man es ändert (init und Installer fragen es nicht); immer die Werte, die in WORKFLOW.md wirken.
export function anhaltenZeile(e: Pick<Einstellungen, 'merge' | 'staging'>, sprache: Sprache): string {
  const merge = e.merge ?? 'github';
  if (sprache === 'en') return `In effect now: ${{ selbst: 'you merge finished PRs yourself', dirigent: 'dirigent merges finished PRs after green checks', github: 'GitHub merges finished PRs automatically' }[merge]}; a ticket is done ${e.staging.aktiv ? 'once the deploy is green' : 'with the merge'}. Change it on the status page under “Where it stops”.`;
  return `Gilt gerade: ${{ selbst: 'Fertige PRs mergst du selbst', dirigent: 'dirigent merged fertige PRs nach grünen Prüfungen', github: 'GitHub merged fertige PRs automatisch' }[merge]}; ein Ticket ist fertig ${e.staging.aktiv ? 'mit dem grünen Deploy' : 'mit dem Merge'}. Ändern kannst du das auf der Status-Seite unter „Wo es anhält“.`;
}

// Zeilen „Modelle je Anbieter“: nur feste Kategorien, nie roher CLI-Text; nur die genannten Anbieter (Installer: nur konfigurierte) und
// die lokalen Endpunkte aus WORKFLOW.md.
export function modellZeilen(a: Angebot, sprache: Sprache, anbieter: readonly ('claude' | 'codex' | 'agy')[]): string[] {
  const t = TEXT[sprache];
  const z = (w: AngebotEintrag) => (w.fehler ? t.eintrag[w.fehler]
    : `${t.eintrag.modelle(w.modelle.length)}${w.hinweis === 'feste_aliasse' ? ` (${t.eintrag.aliasse})` : ''}`);
  return [t.modelle, ...anbieter.map((k) => `  ${k}: ${z(a[k])}`), ...Object.entries(a.lokal).map(([url, w]) => `  lokal ${url}: ${z(w)}`)];
}

// Rückgabe = Exit-Code: 0 = Datei geschrieben (auch wenn doctor noch Fehlendes meldet), 1 = nichts geschrieben.
export async function initCli(args: string[], d: InitDeps): Promise<number> {
  const env = d.env ?? process.env;
  const aus = d.ausgabe ?? ((s: string) => console.log(s));
  const git = d.git ?? echtesGit;
  const langSprache: Sprache = /^de/i.test(env.LANG ?? '') ? 'de' : 'en';
  let t: Texte = TEXT[langSprache];
  try {
    let o: { values: { sprache?: string; antworten?: string; force?: boolean }; positionals: string[] };
    try {
      o = parseArgs({ args, allowPositionals: true, strict: true, options: { sprache: { type: 'string' }, antworten: { type: 'string' }, force: { type: 'boolean' } } });
      if (o.positionals.length > 1) throw new Error(o.positionals.slice(1).join(' '));
    } catch (err) {
      throw new Error(`${(err as Error).message}\n${t.aufruf}`);
    }
    if (o.values.sprache === 'de' || o.values.sprache === 'en') t = TEXT[o.values.sprache];
    const force = o.values.force === true;
    const ziel = resolve(o.positionals[0] ?? d.standardZiel);
    const st = lstatSync(ziel, { throwIfNoEntry: false });
    if (st && !force) throw new Error(t.existiert(ziel));
    if (st && (st.isSymbolicLink() || !st.isFile())) throw new Error(t.keinRegulaer(ziel));

    let antworten: Partial<Record<Schluessel, string>> | undefined;
    if (o.values.antworten !== undefined) {
      const roh: unknown = JSON.parse(readFileSync(o.values.antworten, 'utf8'));
      if (!roh || typeof roh !== 'object' || Array.isArray(roh)) throw new Error(t.keinObjekt);
      antworten = {};
      const namen = ohneAltenNamen(roh as Record<string, unknown>);
      if (!namen) throw new Error(t.alsBeide);
      for (const [k, v] of Object.entries(namen)) {
        if (!(ANTWORT_SCHLUESSEL as readonly string[]).includes(k)) throw new Error(t.unbekannt(k.slice(0, 40)));
        if (typeof v !== 'string' && !(typeof v === 'number' && Number.isFinite(v))) throw new Error(`${k}: ${t.typ}`);
        antworten[k as Schluessel] = String(v).trim();
      }
    }

    let fragen = d.fragen;
    if (!antworten && !fragen) {
      if (!(d.istTty ?? (process.stdin.isTTY === true))) throw new Error(t.keinTty);
      // Je Frage ein eigenes readline: Zwischen den Fragen stellt der Installer eigene (Klon), und das Schließen eines zweiten readline auf
      // stdin hielte auch ein hier offenes an. Strg+C/Strg+D bricht die offene Frage ab, nichts wird geschrieben.
      fragen = echtFragen;
    }
    // Antwort-Datei: Wert oder Vorschlag, Fehler bricht ab. Dialog: Enter übernimmt den Vorschlag, Fehler fragt erneut.
    // still: im Dialog ohne Frage den Vorschlag nehmen (eine Antwort-Datei gilt weiter).
    const frage = async <T>(k: Schluessel, vorschlag: string, pruefe: (s: string) => T, label = t.f[k], still = false): Promise<T> => {
      if (antworten || still) {
        try { return pruefe(antworten?.[k] ?? vorschlag); } catch (err) { throw new Error(`${k}: ${(err as Error).message}`); }
      }
      for (;;) {
        const s = (await fragen!(`${label}${vorschlag ? ` [${vorschlag}]` : ''}: `)).trim() || vorschlag;
        try { return pruefe(s); } catch (err) { aus(`  ✗ ${(err as Error).message}`); }
      }
    };

    const home = d.home ?? homedir();
    const sprache: Sprache = o.values.sprache !== undefined ? pruefer(t, git, home).sprache(o.values.sprache) : await frage('sprache', langSprache, pruefer(t, git, home).sprache);
    t = TEXT[sprache];
    const p = pruefer(t, git, home);
    const vorlage = readFileSync(join(d.dirigentDir, `WORKFLOW.example.${sprache}.md`), 'utf8');
    const vk = parse(FM.exec(vorlage)?.[1] ?? '') as Record<string, unknown>;
    const vt = (vk.tracker ?? {}) as Record<string, unknown>;
    const s = (x: unknown) => (x === undefined ? '' : String(x));
    const installer = d.ausInstaller === true;

    // Vorschlag für das Ziel-Repo aus dem Arbeitsordner, nie der dirigent-Ordner selbst (dort läge sonst dirigent als eigenes Ziel).
    let repoVorschlag = s(vk.repo);
    try {
      const oben = git(['-C', d.cwd ?? process.cwd(), 'rev-parse', '--show-toplevel']);
      let selbst = resolve(d.dirigentDir);
      try { selbst = realpathSync(selbst); } catch { /* wie angegeben */ }
      repoVorschlag = oben === selbst ? '' : oben;
    } catch { /* Vorlagenwert */ }
    // Im Dialog ohne Vorgabe: Enter führte GitHub-Nutzer sonst in die YouTrack-Fragen. Antwort-Datei ohne tracker: youtrack wie bisher.
    const github = (await frage('tracker', antworten ? 'youtrack' : '', p.tracker)) === 'github';
    // GitHub: zuerst besitzer/name (Vorschlag aus origin des angegebenen bzw. vorgeschlagenen Repos), dann im Installer die Rechte.
    let githubRepo: string | undefined;
    let standardZweig = '';
    if (github) {
      let ghVorschlag = '';
      try { ghVorschlag = ghKurz(git(['-C', p.repo(antworten?.repo ?? repoVorschlag), 'remote', 'get-url', 'origin'])); } catch { /* leer */ }
      let repos: string[] = [];
      if (installer && !antworten) try { repos = (d.repos ?? echteRepos)().slice(0, REPO_LISTE); } catch { /* ohne Liste: tippen */ }
      if (repos.length) aus([t.repoWahl, ...repos.map((r, i) => `  ${String(i + 1).padStart(2)}) ${r}`)].join('\n'));
      const frageRepo = (vorschlag: string) => frage('github_repo', vorschlag, (x) => p.github_repo(repos[Number(x) - 1] ?? x), repos.length ? t.repoNummer : undefined);
      githubRepo = await frageRepo(ghVorschlag);
      while (installer) {
        try {
          standardZweig = await (d.github ?? echtesGithub)(githubRepo, sprache);
          aus(`✓ ${t.rechte(githubRepo)}`);
          break;
        } catch (err) {
          const m = (err as { keinPush?: boolean }).keinPush ? t.keinPush(githubRepo) : (err as Error).message.split('\n')[0];
          if (antworten) { aus(`– ${m}`); break; } // anzeigen: kein Abbruch, doctor prüft es erneut
          aus(`  ✗ ${m}`);
          githubRepo = await frageRepo(githubRepo);
        }
      }
    }
    // Installer bei GitHub: Pfad für den Klon (Vorgabe ~/<name>); fehlt er oder ist der Ordner leer, bietet der Installer `gh repo clone` an
    // (Antwort-Datei bzw. ohne Terminal nur als Befehl). Ein anderer origin oder kein Git-Repo fragt erneut. Gelöscht wird nie etwas.
    let repo: string;
    if (github && installer) {
      const r = await frage('repo', `~/${githubRepo!.split('/')[1]}`, (x) => p.repoInstaller(x, githubRepo!), t.repoGithub);
      repo = r.pfad;
      // Ohne Klon kein Blick in die Lockdatei: aufbau wäre sonst still "" und bliebe es in WORKFLOW.md. Darum abbrechen, bevor weitere
      // Fragen kommen und bevor etwas geschrieben wird; ein ausdrücklich angegebenes aufbau (auch "") in der Antwort-Datei bleibt gültig.
      if (r.klonen) {
        if (antworten || !d.klone) {
          aus(`– ${t.klonFehlt(`gh repo clone ${githubRepo} ${repo}`)}`);
          if (antworten?.aufbau === undefined) throw new Error(t.aufbauOhneKlonAntworten);
        } else if (!(await d.klone(githubRepo!, repo))) throw new Error(t.aufbauOhneKlon);
      }
    } else repo = await frage('repo', repoVorschlag, p.repo);
    let zweigVorschlag = standardZweig || 'main';
    if (!standardZweig) try { zweigVorschlag = git(['-C', repo, 'symbolic-ref', '--short', 'refs/remotes/origin/HEAD']).replace(/^origin\//, '') || 'main'; } catch { /* main */ }
    const basis_zweig = await frage('basis_zweig', zweigVorschlag, p.basis_zweig);
    const worktrees = await frage('worktrees', `${repo}-worktrees`, (x) => p.worktrees(x, repo));
    const aufbau = await frage('aufbau', aufbauVorschlag(repo), p.aufbau);
    // Merge und Deploy fragt der Dialog nicht: Das erklärt und stellt die Status-Seite unter „Wo es anhält“ ein. Bis dahin gilt der vorsichtige Wert,
    // auch für Antwort-Dateien ohne die Schlüssel. (Fehlt merge in einer bestehenden WORKFLOW.md, gilt weiter "github", config.ts.)
    const merge = antworten ? await frage('merge', '1', p.merge) : 'selbst';
    const nach_merge = antworten?.nach_merge === undefined ? 'fertig'
      : await frage('nach_merge', '', (x) => { if (nachMergeAus(x) === undefined) throw new Error(t.nachMergeWahl); return x; });
    // GitHub: kein YouTrack, Freigaben nur im Dashboard, Hülle immer streng (als_benutzer verlangt sie).
    const yt = github ? undefined : {
      tracker_url: await frage('tracker_url', s(vt.url), p.tracker_url),
      projekt: await frage('projekt', s(vt.projekt), p.projekt),
      login: await frage('login', env.USER || s((vk.freigabe_logins as unknown[] | undefined)?.[0]), p.login),
      isolation: await frage('isolation', s(vk.isolation), p.isolation),
    };
    // Zeitzone bei GitHub aus dem System ohne Frage (eine Antwort-Datei gilt weiter).
    const zeitzone = await frage('zeitzone', Intl.DateTimeFormat().resolvedOptions().timeZone || s(vk.zeitzone), p.zeitzone, t.f.zeitzone, github);
    // Port: Vorgabe aus der Vorlage; im Installer der erste freie ab dort (nur EADDRINUSE zählt als belegt, Suche höchstens bis 65535,
    // andere Fehler → Vorgabe ohne Suche), auch ein eingegebener Port wird geprüft. Ohne Installer wie bisher ohne Probe.
    const fragePort = async (start: number): Promise<number> => {
      const frei = d.portFrei ?? echtPortFrei;
      let vorschlag = start;
      if (installer) {
        for (let n = start; n <= 65535; n++) {
          const r = await frei(n);
          if (r === 'frei') { vorschlag = n; break; }
          if (r === 'fehler') { aus(`– ${t.portProbe(n)}`); break; }
        }
      }
      for (;;) {
        const n = await frage('port', String(vorschlag), p.port);
        if (!installer || n === vorschlag || (await frei(n)) !== 'belegt') return n;
        if (antworten) { aus(`– ${t.portBelegt(n)}`); return n; }
        aus(`  ✗ ${t.portBelegt(n)}`);
      }
    };
    const port = await fragePort(Number(vk.port));
    const w: Werte = yt ? { repo, basis_zweig, worktrees, aufbau, ...yt, zeitzone, port }
      : { repo, basis_zweig, worktrees, aufbau, tracker_url: '', projekt: '', login: 'dashboard', isolation: 'streng', github_repo: githubRepo, zeitzone, port };
    w.merge = merge;
    w.nach_merge = nach_merge;
    const peak = await frage('bau_peak_gb', '', p.bau_peak_gb, t.f.bau_peak_gb, github); // GitHub: Vorgabe der Vorlage, keine Frage
    if (peak !== undefined) w.bau_peak_gb = peak;
    // Wer prüft die Pläne? Nachfragen nur, wo die Konfiguration sie verlangt (agy: Modell, lokal: Adresse und Modell).
    const hat = d.hat ?? hatProgramm;
    const waehlePruefer = async (): Promise<Pruefer[] | undefined> => {
      if (antworten && antworten.pruefer === undefined) return hat('codex') ? undefined : []; // alte Antwort-Dateien: wie bisher
      if (!antworten) aus(t.werPrueft(hat('codex'), hat('agy'), github).join('\n'));
      const name = await frage('pruefer', '1', p.pruefer);
      const modell = (x: string) => { if (text(x, t) === vk.modell) throw new Error(t.planerModell(x)); return x; };
      if (name === 'codex') return [{ name, modell: await frage('pruefer_modell', '', (x) => (x ? modell(x) : undefined), undefined, true) }];
      if (name === 'claude') return [{ name, modell: await frage('pruefer_modell', PRUEFER_CLAUDE, modell, undefined, true) }];
      if (name === 'agy') return [{ name, modell: await frage('pruefer_modell', 'gemini-4-carbon-medium', modell, t.agyModell) }];
      return [{ name, url: await frage('pruefer_url', 'http://127.0.0.1:11434/v1', p.tracker_url), modell: await frage('pruefer_modell', '', modell) }];
    };
    const prueferKette = await waehlePruefer();
    // Eigener Session-Benutzer ist die Vorgabe, auch bei YouTrack. Dialog: J/n (Enter = ja, setzt „streng“), dann der Name; ein Nein zeigt den
    // Warnsatz und will bestätigt sein. Antwort-Datei: fehlt der Schlüssel, gilt die Vorgabe; „-“ heißt ohne, mit ⚠. Letzte Frage von Schritt 3.
    const jaNein = async (text: string, vorgabe: boolean) => {
      for (;;) {
        const s = (await fragen!(text)).trim();
        if (!s) return vorgabe;
        if (/^(j|ja|y|yes)$/i.test(s)) return true;
        if (/^(n|nein|no)$/i.test(s)) return false;
        aus(`  ✗ ${t.jn}`);
      }
    };
    const eigenerBenutzer = async () => {
      while (!(await jaNein(w.isolation === 'streng' ? t.alsJN : t.alsJNSperre, true))) {
        aus(`⚠ ${t.alsWarnung}`);
        if (await jaNein(t.alsOhne, false)) return false;
      }
      w.isolation = 'streng';
      return true;
    };
    const alsVorgabe = !github && !!antworten && antworten.session_benutzer === undefined;
    if (alsVorgabe && w.isolation !== 'streng') throw new Error(`${t.alsSperre} ${t.alsAusweg}`);
    // Dieselbe Erkennung wie doctor (Zeile „klon“): remote.origin.url durch httpsUrl. Nicht lesbar: keine Aussage, doctor meldet es.
    const originFremd = (() => {
      let origin: string;
      try { origin = git(['-C', repo, 'config', '--get', 'remote.origin.url']); } catch { return false; }
      try { httpsUrl(origin); return false; } catch { return true; }
    })();
    if (alsVorgabe && originFremd) throw new Error(`${t.alsOrigin} ${t.alsAusweg}`);
    const ohneFrage = !github && !antworten && originFremd;
    if (ohneFrage) aus(`⚠ ${t.alsOrigin} ${t.alsOhneFrage} ${t.alsWarnung}`);
    const als = github
      ? await frage('session_benutzer', 'dirigent-agent', (x) => { const a = p.als_benutzer(x, 'streng'); if (!a) throw new Error(t.alsPflicht); return a; }, t.alsGithub)
      : antworten ? await frage('session_benutzer', 'dirigent-agent', (x) => p.als_benutzer(x, w.isolation))
        : !ohneFrage && await eigenerBenutzer()
          ? await frage('session_benutzer', 'dirigent-agent', (x) => { const a = p.als_benutzer(x, w.isolation); if (!a) throw new Error(t.alsName); return a; }, t.alsName2)
          : undefined;
    if (!als && antworten) aus(`⚠ ${t.alsWarnung}`);
    let alsNeu: string | undefined; // Session-Benutzer, den es noch nicht gibt
    if (als) {
      w.als_benutzer = als;
      // Kein Abbruch: der Benutzer kann nach init angelegt werden (doctor meldet ihn bis dahin mit ✗). Im Installer richtet Schritt 4 ihn ein.
      if (!installer) try { execFileSync('id', ['-u', '--', als], { stdio: 'ignore', timeout: 10_000 }); } catch { alsNeu = als; aus(t.alsFehlt(als)); }
    }
    // Nur mit Session-Benutzer (dort pusht der Dienst). Antwort-Datei ohne pruefung: keine Prüfung, wie bisher; mit, aber ohne als_benutzer: Fehler beim Laden.
    if (als || antworten?.pruefung) {
      const { befehl, hook } = pruefungVorschlag(repo);
      if (hook) aus(t.pushHook(hook));
      w.pruefung = await frage('pruefung', antworten ? '' : befehl, p.pruefung);
    }

    const host = d.host ?? (() => { const h = liesHost(); return { hostRamGb: h.hostRamGb, kerne: h.kerne }; });
    let r: ReturnType<typeof erzeugeWorkflow>;
    try { r = erzeugeWorkflow(vorlage, w, host, d.dirigentDir, prueferKette); } catch (err) {
      // Die Vorlage selbst verträgt sich nicht mit der Vorgabe (Codex als Planer, freigebbare_workflows): der Grund aus config.ts nennt den einen Ausweg.
      throw alsVorgabe && /session_benutzer/.test((err as Error).message) ? new Error(`${(err as Error).message}. ${t.alsAusweg}`) : err;
    }
    if (!installer && r.kapazitaet.length) aus([t.kapazitaet, ...r.kapazitaet.map((z) => `  ${z}`)].join('\n'));
    if (r.kapazitaetFehler) aus(t.kapazitaetFehler(r.kapazitaetFehler));
    // Dialog ohne Speicherbedarf: Ist die Startschwelle der Vorlage auf diesem Rechner kaum erreichbar (unter 13 GB RAM), auf den Vorschlag senken.
    // Nur Schwelle und Plätze, keine weiche Grenze je Bau. Antwort-Dateien bleiben unverändert; einen zu kleinen Rechner meldet doctor.
    if (!antworten && w.bau_peak_gb === undefined) try {
      const h = host();
      const { min_ram_gb, max_parallel, max_bau } = schlageKapazitaetVor({ hostRamGb: h.hostRamGb, kerne: h.kerne, bauPeakGb: VORLAGE_BAU_PEAK_GB });
      if (min_ram_gb < Number(vk.min_ram_gb)) {
        r.inhalt = aktualisiereKapazitaetText(r.inhalt, { min_ram_gb, max_parallel, max_bau }, h.hostRamGb);
        aus(t.wenigRam(h.hostRamGb.toFixed(1), { min_ram_gb, max_parallel }, Number(vk.min_ram_gb)));
      }
    } catch (err) { aus(t.kapazitaetFehler((err as Error).message)); }
    schreibeWorkflow(ziel, r.inhalt, force, t);
    aus(t.geschrieben(ziel));
    // Installer: Abschluss (Ziel-Projekt, doctor, Modelle, bereit) macht `installieren` in den Schritten 3 und 5.
    if (installer) return 0;
    aus(anhaltenZeile(pruefeWorkflowText(r.inhalt).e, sprache));

    // Ab hier ist die Datei geschrieben: Exit 0, auch wenn doctor noch Fehlendes meldet (bei Neuinstallation normal).
    let ok = false;
    try {
      const dr = await (d.doctor ?? ((x: string) => echterDoctor(x)))(ziel);
      ok = dr.ok;
      aus([t.doctor, ...dr.zeilen].join('\n'));
    } catch (err) {
      aus(`✗ doctor: ${(err as Error).message}`);
    }
    // Unverbindlich: keine Frage, kein Einfluss auf den Exit-Code; nur feste Kategorien, nie roher CLI-Text.
    try {
      const a = await (d.angebot ?? echtesAngebot)(pruefeWorkflowText(r.inhalt).e);
      aus(modellZeilen(a, sprache, ['claude', 'codex', 'agy']).join('\n'));
    } catch {
      aus(t.modelleFehler);
    }
    aus(ok ? t.bereit : t.fehltNoch);
    aus(t.naechste(ziel, github, alsNeu).join('\n'));
    return 0;
  } catch (err) {
    aus(`✗ ${(err as Error).name === 'AbortError' ? t.abbruch : (err as Error).message}`);
    aus(t.nichts);
    return 1;
  }
}
