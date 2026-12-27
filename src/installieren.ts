// `node src/main.ts installieren [--sprache de|en] [--antworten datei.json] [--force]`: Einrichtung in genau fünf sichtbaren Schritten
// (1 Voraussetzungen, 2 GitHub-Anmeldung, 3 Ziel-Projekt, 4 Session-Benutzer, 5 Prüfen und starten). Zustandslos: jeder Schritt prüft,
// ob er erledigt ist (dieselben Prüfungen wie doctor); ein wiederholter Aufruf setzt beim ersten offenen Schritt fort.
// Modus „fuehren“ (Terminal, ohne --antworten): Befehle zeigen, [j/N], ausführen, danach prüfen; ein offener Schritt stoppt mit
// „Weiter mit …“ und Exit 1. Modus „anzeigen“ (kein Terminal oder --antworten): offene Befehle zeigen, nicht stoppen, Exit 0.
// Stoppt oder startet einen laufenden Dienst nie neu; liest und schreibt keinen Token. Einzige Ausnahme beim Starten: am Ende die Frage
// „Dienst jetzt starten? [j/N]“, nur bei grünem doctor, Terminal, ohne Antwort-Datei, eigener Unit und Zustand genau `inactive`.
// Oben nur node:*: init.ts und doctor.ts ziehen smol-toml und werden erst nach `pnpm install` geladen (frischer Clone). Darum steht auch
// die Sprachfrage hier, vor pnpm install.
import { execFileSync } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { accessSync, chmodSync, constants, existsSync, linkSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { parseArgs } from 'node:util';
import type { AgentErgebnis } from './agent-einrichten.ts';
import type { Einstellungen } from './config.ts';
import type { ZielBefund } from './init.ts';
import type { Angebot } from './modelle.ts';

type Sprache = 'de' | 'en';
type Doctor = (pfad: string, sprache: Sprache) => Promise<{ ok: boolean; zeilen: string[] }>;
type Modus = 'fuehren' | 'anzeigen';
export type InstallierenDeps = {
  dirigentDir: string;
  home?: string;
  execPath?: string; // node für Befehl und Unit (absolut)
  nodeVersion?: string;
  env?: NodeJS.ProcessEnv; // PATH, LANG und SSH_CONNECTION des Aufrufers
  uid?: number;
  gid?: number; // eigene Hauptgruppe
  istTty?: boolean;
  ausfuehren?: (befehl: string, args: string[], cwd?: string) => void; // wirft bei Fehler (pnpm, systemctl --user, loginctl)
  finde?: (name: string) => string | undefined; // Werkzeug im PATH des Aufrufers, ohne Shell
  init?: (args: string[]) => Promise<number>; // init im Installer-Modus (Schritt 3)
  doctor?: Doctor;
  ausgabe?: (s: string) => void;
  agent?: (e: Einstellungen, modus: Modus, sprache: Sprache) => Promise<AgentErgebnis>; // Schritt 4 (Tests: ohne sudo)
  fragen?: (text: string) => Promise<string>; // Sprach-, J/N- und Startfrage (Tests: ohne Terminal); wirft bei Strg+C/Strg+D
  interaktiv?: (befehl: string, args: string[]) => Promise<boolean>; // gh auth login, gh auth setup-git, gh repo clone (Terminal geerbt)
  dienstZustand?: (unitZiel: string) => string; // ActiveState der Unit, „abweichend“ bei fremder Quelle (Tests: ohne systemctl)
  gh?: { angemeldet: () => boolean; helfer: () => boolean }; // Schritt 2: gh auth status, credential helper für https://github.com
  pruefeZiel?: (e: Einstellungen, sprache: Sprache) => ZielBefund; // Schritt 3 (Tests: ohne git)
  legeCode?: (e: Einstellungen, sprache: Sprache) => string | null | undefined; // Code-Ablage für A vor doctor (Tests: ohne Bereich)
  einrichtung?: (e: Einstellungen, sprache: Sprache) => Promise<string | null>; // Befehl einrichtung als A; Text = Grund (Tests: ohne sudo)
  linger?: () => boolean | null; // Linger des Dienst-Benutzers; null = unbekannt
  angebot?: (e: Einstellungen, nur: ('codex' | 'agy' | 'lokal')[]) => Promise<Angebot>; // Modelle je Anbieter, nur die genannten abgefragt (Tests: ohne codex)
  sysctl?: () => string | null; // kernel.apparmor_restrict_unprivileged_userns
  bwrapProfil?: () => boolean; // AppArmor-Profil für bwrap liegt in /etc/apparmor.d
  osRelease?: () => string; // /etc/os-release
  bildschirm?: (env: NodeJS.ProcessEnv) => boolean; // grafische Sitzung des Aufrufers: nur dann ein Startsymbol
};

// Profil für bwrap laden; auch doctor nennt diese Befehle (README.de.md „Häufige Probleme“ und README.md "Troubleshooting" dieselben).
const BWRAP_PROFIL = '/etc/apparmor.d/bwrap-userns-restrict';
const APPARMOR_BEFEHLE = [['apt', 'update'], ['apt', 'install', 'apparmor-profiles'], ['cp', '/usr/share/apparmor/extra-profiles/bwrap-userns-restrict', '/etc/apparmor.d/'], ['apparmor_parser', '-r', BWRAP_PROFIL]];
export const APPARMOR_ABHILFE = APPARMOR_BEFEHLE.map((b) => `sudo ${b.join(' ')}`).join(' && ');
// Eine Stelle für die nvm-Version der Installationsbefehle (README.md und README.de.md nennen dieselbe).
export const NVM_VERSION = 'v0.40.3';

// Aus `systemctl --user show`: ActiveState nur, wenn systemd genau unsere Unit-Datei ohne Drop-ins lädt
// (ein Drop-in könnte ExecStart auf eine andere Installation umbiegen); sonst „abweichend“.
export const zustandAusShow = (text: string, unitZiel: string): string => {
  const w = Object.fromEntries(text.split('\n').map((z) => [z.slice(0, z.indexOf('=')), z.slice(z.indexOf('=') + 1).trim()]));
  if (w.FragmentPath !== unitZiel || (w.DropInPaths ?? '') !== '') return 'abweichend (Drop-ins oder andere Unit-Datei)';
  return w.ActiveState ?? '';
};
const echterDienstZustand = (unitZiel: string) => {
  try {
    const out = execFileSync('systemctl', ['--user', 'show', 'dirigent', '-p', 'ActiveState', '-p', 'FragmentPath', '-p', 'DropInPaths'],
      { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000 });
    return zustandAusShow(out, unitZiel);
  } catch {
    return '';
  }
};

// Pfade landen in einem Shell-Skript (einfache Anführungszeichen) und in der Unit (doppelte; dort wären % und $ Sonderzeichen).
// ponytail: Whitelist statt Escaping für zwei Sprachen; ungewöhnliche Pfade werden mit Grund abgelehnt.
const PFAD = /^\/[A-Za-z0-9_@+.,/ -]*$/;
const KOPF = 'Erzeugt von `dirigent installieren`; neu erzeugen mit `dirigent installieren --force`.';
// Harte Werkzeuge (Schritt 1) und ihr Debian/Ubuntu-Paket. setfacl/getfacl braucht setup-benutzer.sh, curl den Claude-Installer als A.
export const HART: Record<string, string> = { git: 'git', gh: 'gh', bwrap: 'bubblewrap', setfacl: 'acl', getfacl: 'acl', curl: 'curl', 'systemd-run': 'systemd' };

const TEXT = {
  de: {
    aufruf: 'Aufruf: node src/main.ts installieren [--sprache de|en] [--antworten datei.json] [--force]',
    sprache: '--sprache: nur „de“ oder „en“', antworten: (p: string) => `--antworten: ungültig (lesbare Datei mit JSON-Objekt, bekannte Schlüssel, Werte Text oder Zahl): ${p}`,
    keinTty: 'WORKFLOW.md fehlt und es gibt kein Terminal für die Fragen von init: --antworten datei.json übergeben.',
    kopf: (n: number, titel: string) => `Schritt ${n}/5 · ${titel}`,
    titel: ['Voraussetzungen', 'GitHub-Anmeldung (Dienst-Benutzer)', 'Ziel-Projekt', 'Session-Benutzer', 'Prüfen und starten'],
    warum: ['dirigent und die Hülle brauchen diese Programme; alles wird auf einmal geprüft, damit du nur einmal installierst.',
      'Der Dienst klont, pusht und öffnet PRs mit diesem Login; der Session-Benutzer bekommt keinen.',
      'dirigent arbeitet an genau einem Repo; hier wird es festgelegt und (falls nötig) geklont.',
      'Sessions laufen als eigener Linux-Benutzer ohne GitHub-Zugang und ohne Zugriff auf dein HOME.',
      'doctor prüft alles zusammen, erst bei Grün startet der Dienst.'],
    weiter: (b: string, n: number) => `Weiter mit: ${b} (setzt bei Schritt ${n} fort)`,
    node: 'Node', werkzeug: 'Werkzeug', systemd: 'Benutzer-systemd (systemctl --user)', fehlt: 'fehlt', nichtErreichbar: 'nicht erreichbar',
    claude: 'fehlt (kein Problem: Schritt 4 installiert claude für den Session-Benutzer; nur ohne eigenen Session-Benutzer selbst installieren)',
    nichts: 'Nichts geschrieben.', installiere: 'Installieren, dann erneut aufrufen:', allgemein: 'Pakete über die Paketverwaltung deiner Distribution installieren:',
    nvm: 'Node 22.18 oder neuer über nvm (in Minimal-Images vorher: sudo apt install libatomic1):', pnpmNpm: 'pnpm:',
    apparmor: `AppArmor sperrt unprivilegierte User-Namespaces (Ubuntu ab 23.10), und das Profil für bwrap fehlt. Abhilfe (Debian/Ubuntu): ${APPARMOR_ABHILFE}. Geprüft wird in Schritt 5.`,
    apparmorFrage: 'AppArmor sperrt die Hülle der Sessions (Ubuntu ab 23.10). Dieses Profil von Ubuntu erlaubt sie, und zwar nur für das Programm bwrap:', apparmorGut: 'AppArmor-Profil für bwrap', apparmorOffen: 'AppArmor-Profil für bwrap fehlt weiter; ohne es bleibt doctor in Schritt 5 rot.', apparmorBlock: 'AppArmor-Profil für bwrap (Ubuntu ab 23.10):',
    homeOffen: (h: string) => `HOME ${h} ist für andere lesbar oder durchquerbar; für den Session-Benutzer vorher: chmod 0750 ~ (Schritt 4 bricht sonst ab)`,
    pfad: (was: string, p: string) => `${was} enthält unzulässige Zeichen (erlaubt: Buchstaben, Ziffern, Leerzeichen, _@+.,/-): ${p}`,
    ordner: 'dirigent-Ordner', home: 'HOME', nodePfad: 'node-Pfad', vorlage: (p: string) => `Vorlage unbrauchbar: ${p}`,
    symlink: 'ist ein Symlink', keinOrdner: 'ist kein Ordner', fremderBesitzer: 'gehört einem anderen Benutzer',
    schreibbar: 'ist für alle schreibbar', gruppe: 'ist für eine andere Gruppe als deine eigene schreibbar', keineDatei: 'ist keine reguläre Datei (Symlink oder Ordner)',
    pnpm: 'Abhängigkeiten (pnpm install --frozen-lockfile)', pnpmFehler: 'pnpm install --frozen-lockfile ist gescheitert.',
    module: 'Abhängigkeiten unvollständig: im dirigent-Ordner `pnpm install --frozen-lockfile` ausführen und erneut installieren.',
    befehl: 'Befehl', unit: 'systemd-Unit', token: 'Token-Datei', starter: 'Startsymbol', bild: 'Symbol-Datei',
    starterZweck: 'Status-Seite von dirigent öffnen', starterOhne: '– Startsymbol: übersprungen, keine grafische Sitzung (später am Rechner: dirigent installieren)',
    starterGrund: (g: string) => `Startsymbol nicht angelegt: ${g}`,
    angelegt: 'angelegt', ersetzt: 'ersetzt', vorhanden: 'schon vorhanden', abweichend: 'schon vorhanden, weicht ab (--force ersetzt)',
    fremd: (was: string, ist: string, soll: string) => `${was} gehört zu einer Installation in ${ist}, nicht in ${soll}.`,
    fremdOhne: 'Ohne --force bleiben Befehl und Unit unverändert.',
    umzug: 'Mit --force ersetzt: Der laufende Dienst zieht erst beim nächsten Start um (der Installer startet nichts neu).',
    reload: 'systemctl --user daemon-reload', reloadFehler: 'systemctl --user daemon-reload ist gescheitert; danach erneut installieren.',
    tokenTyp: (p: string) => `${p} ist keine reguläre Datei; bitte prüfen (der Installer ändert sie nicht).`,
    tokenRechte: (p: string) => `${p} ist für andere lesbar: chmod 600 ${p}`,
    pfadFremd: (d: string) => `${d} nicht im Dienst-PATH (unzulässige Zeichen)`,
    nichtImPath: (d: string) => `${d} liegt nicht in deinem PATH. Für dieses Terminal: export PATH="${d}:$PATH". Dauerhaft: ab- und wieder anmelden (Debian/Ubuntu), sonst die Zeile in die Shell-Konfiguration eintragen (der Installer ändert keine Shell-Dateien).`,
    tokenInhalt: '# YOUTRACK_TOKEN=…  nur bei [tracker] typ = "youtrack" nötig (Zeile ohne # eintragen); GitHub braucht hier nichts.\n',
    gh: 'gh angemeldet (Dienst-Benutzer)', helfer: 'git nutzt das gh-Login für https://github.com (credential helper)',
    ghLogin: ['gh auth login --git-protocol https --web, danach gh auth setup-git (trägt den credential helper von gh in ~/.gitconfig ein).',
      'gh zeigt einen Code: github.com/login/device im eigenen Browser öffnen und den Code dort eingeben.'],
    ghNein: 'gh-Login fehlt (Abbruch oder Nein)', ghFehlt: 'gh-Login fehlt noch', helferNach: 'gh auth setup-git (credential helper in ~/.gitconfig)',
    helferFehler: 'gh auth setup-git ist gescheitert',
    jn: 'Ausführen? [j/N] ', Jn: 'Ausführen? [J/n] ', ja: /^(j|ja|y|yes)$/i, nein: /^(n|nein|no)$/i,
    zielProjekt: 'Gefragt wird nach deinem Ziel-Projekt (dem Repo, an dem dirigent arbeiten soll), nicht nach dirigent selbst.',
    initFehler: 'Schritt 3 nicht abgeschlossen; Befehl, Unit und Token-Datei bleiben.', ziel: (r: string) => `Ziel-Projekt ${r}`,
    klonen: (r: string, p: string) => `Ziel-Projekt klonen: gh repo clone ${r} ${p}`,
    konfigFehler: (m: string) => `WORKFLOW.md ungültig: ${m}. Korrigieren (oder mit init neu schreiben), dann erneut installieren.`,
    ohneAls: '– nicht verwendet (WORKFLOW.md ohne session_benutzer; Sessions laufen als dein Benutzer)', ohneKonfig: '– übersprungen (WORKFLOW.md ungültig)',
    code: 'Code-Ablage für den Session-Benutzer (code/)',
    einrichtung: 'Befehl einrichtung aus WORKFLOW.md als Session-Benutzer (Werkzeuge in seinem HOME; höchstens 30 Minuten, Ausgabe nur bei einem Fehler)',
    doctor: 'Prüfung (doctor):', dienstPath: 'Dienst-PATH:',
    linger: 'Linger des Dienst-Benutzers (Dienst läuft auch ohne Anmeldung)', lingerFrage: 'Linger einschalten (loginctl enable-linger)? [J/n] ',
    lingerAus: 'Linger aus: der Dienst stoppt beim Abmelden. Einschalten: loginctl enable-linger',
    lingerFehler: (u: string) => `loginctl enable-linger ist gescheitert; mit sudo: sudo loginctl enable-linger ${u}`,
    bereit: 'Eingerichtet und bereit (doctor grün).', nichtBereit: 'Eingerichtet, noch nicht bereit (doctor meldet ✗).',
    startFrage: 'Dienst jetzt starten (systemctl --user enable --now dirigent)? [j/N] ',
    gestartet: (u: string) => `✓ Dienst gestartet. Status-Seite: ${u}`,
    startFehler: '✗ Installation abgeschlossen, Dienststart gescheitert. Ursache: journalctl --user -u dirigent -o cat',
    zustand: (z: string) => `– Dienst-Zustand: ${z || 'unbekannt'} (keine Startfrage; installieren startet einen vorhandenen Dienst nicht neu). Sanfter Neustart nach Änderungen: systemctl --user kill --kill-whom=main -s SIGUSR2 dirigent`,
    offen: 'Noch offen:',
    tokenZeile: '  Token eintragen: in ~/.config/dirigent/env die Zeile YOUTRACK_TOKEN=… ergänzen (der Installer liest und schreibt keinen Token).',
    doctorEnv: (b: string) => `  Prüfen mit geladener Token-Datei: ( set -a; . ~/.config/dirigent/env; set +a; ${b} doctor )`,
    benutzerZeile: (a: string) => `  Session-Benutzer ${a} einrichten: \`dirigent installieren\` im Terminal führt durch (Benutzer von Hand anlegen: sudo bin/setup-benutzer.sh ${a}).`,
    startErst: '  Erst wenn doctor grün ist, den Dienst starten: systemctl --user enable --now dirigent',
    startJetzt: '  Dienst starten: systemctl --user enable --now dirigent',
    status: (u: string, b: string) => `Status-Seite: ${u} (Knöpfe und Einstellungen freischalten: ${b} schluessel-link ausführen und den Link öffnen)`,
    ssh: (p: number) => `Über SSH: ssh -L ${p}:127.0.0.1:${p} <server>, dann die Status-Seite auf deinem Rechner öffnen.`,
    waechter: (b: string) => `Wächter (optional): ${b} waechter gibt den Text für eine geplante Claude-Aufgabe aus, die wartende Pläne liest und dir etwas empfiehlt.`,
    pruefer: (b: string, n: string[]) => `Prüfer-Anmeldung (einmal, im Terminal; die Prüfer laufen mit eigener Anmeldung, nicht mit deiner): ${n.map((x) => `${b} pruefer-login ${x}`).join(' und ')}`,
    spracheFrage: 'Sprache / Language [de/en]', spracheNur: 'nur de oder en / only de or en',
  },
  en: {
    aufruf: 'Usage: node src/main.ts installieren [--sprache de|en] [--antworten file.json] [--force]',
    sprache: '--sprache: only "de" or "en"', antworten: (p: string) => `--antworten: invalid (readable file with a JSON object, known keys, values text or number): ${p}`,
    keinTty: 'WORKFLOW.md is missing and there is no terminal for the questions of init: pass --antworten file.json.',
    kopf: (n: number, titel: string) => `Step ${n}/5 · ${titel}`,
    titel: ['Requirements', 'GitHub login (service user)', 'Target project', 'Session user', 'Check and start'],
    warum: ['dirigent and its sandbox need these programs; everything is checked at once so you install only once.',
      'The service clones, pushes and opens PRs with this login; the session user gets none.',
      'dirigent works on exactly one repo; it is chosen here and cloned if needed.',
      'Sessions run as a Linux user of their own, without GitHub access and without access to your HOME.',
      'doctor checks everything together; the service starts only when it is green.'],
    weiter: (b: string, n: number) => `Continue with: ${b} (resumes at step ${n})`,
    node: 'Node', werkzeug: 'Tool', systemd: 'User systemd (systemctl --user)', fehlt: 'missing', nichtErreichbar: 'not reachable',
    claude: 'missing (no problem: step 4 installs claude for the session user; install it yourself only without a session user)',
    nichts: 'Nothing written.', installiere: 'Install, then run again:', allgemein: 'Install these packages with your distribution\'s package manager:',
    nvm: 'Node 22.18 or newer via nvm (on minimal images first: sudo apt install libatomic1):', pnpmNpm: 'pnpm:',
    apparmor: `AppArmor blocks unprivileged user namespaces (Ubuntu 23.10 and later), and the profile for bwrap is missing. Fix (Debian/Ubuntu): ${APPARMOR_ABHILFE}. Step 5 checks it.`,
    apparmorFrage: 'AppArmor blocks the sandbox of the sessions (Ubuntu 23.10 and later). This profile from Ubuntu allows it, and only for the program bwrap:', apparmorGut: 'AppArmor profile for bwrap', apparmorOffen: 'The AppArmor profile for bwrap is still missing; without it doctor stays red in step 5.', apparmorBlock: 'AppArmor profile for bwrap (Ubuntu 23.10 and later):',
    homeOffen: (h: string) => `HOME ${h} is readable or traversable by others; for the session user first: chmod 0750 ~ (step 4 aborts otherwise)`,
    pfad: (was: string, p: string) => `${was} contains characters that are not allowed (allowed: letters, digits, space, _@+.,/-): ${p}`,
    ordner: 'dirigent folder', home: 'HOME', nodePfad: 'node path', vorlage: (p: string) => `template unusable: ${p}`,
    symlink: 'is a symlink', keinOrdner: 'is not a folder', fremderBesitzer: 'belongs to another user',
    schreibbar: 'is writable by everyone', gruppe: 'is writable by a group other than your own', keineDatei: 'is not a regular file (symlink or folder)',
    pnpm: 'Dependencies (pnpm install --frozen-lockfile)', pnpmFehler: 'pnpm install --frozen-lockfile failed.',
    module: 'Dependencies incomplete: run `pnpm install --frozen-lockfile` in the dirigent folder and install again.',
    befehl: 'Command', unit: 'systemd unit', token: 'Token file', starter: 'Start icon', bild: 'Icon file',
    starterZweck: 'Open the status page of dirigent', starterOhne: '– Start icon: skipped, no graphical session (later at the machine: dirigent installieren)',
    starterGrund: (g: string) => `Start icon not created: ${g}`,
    angelegt: 'created', ersetzt: 'replaced', vorhanden: 'already there', abweichend: 'already there, differs (--force replaces it)',
    fremd: (was: string, ist: string, soll: string) => `${was} belongs to an installation in ${ist}, not in ${soll}.`,
    fremdOhne: 'Without --force, command and unit stay unchanged.',
    umzug: 'Replaced with --force: the running service moves only at its next start (the installer restarts nothing).',
    reload: 'systemctl --user daemon-reload', reloadFehler: 'systemctl --user daemon-reload failed; install again afterwards.',
    tokenTyp: (p: string) => `${p} is not a regular file; please check (the installer does not change it).`,
    tokenRechte: (p: string) => `${p} is readable by others: chmod 600 ${p}`,
    pfadFremd: (d: string) => `${d} not in the service PATH (characters not allowed)`,
    nichtImPath: (d: string) => `${d} is not in your PATH. For this terminal: export PATH="${d}:$PATH". Permanently: log out and in again (Debian/Ubuntu), otherwise add the line to your shell configuration (the installer changes no shell files).`,
    tokenInhalt: '# YOUTRACK_TOKEN=…  only needed with [tracker] typ = "youtrack" (add the line without #); GitHub needs nothing here.\n',
    gh: 'gh logged in (service user)', helfer: 'git uses the gh login for https://github.com (credential helper)',
    ghLogin: ['gh auth login --git-protocol https --web, then gh auth setup-git (adds gh\'s credential helper to ~/.gitconfig).',
      'gh shows a code: open github.com/login/device in your own browser and enter the code there.'],
    ghNein: 'gh login missing (aborted or no)', ghFehlt: 'gh login still missing', helferNach: 'gh auth setup-git (credential helper in ~/.gitconfig)',
    helferFehler: 'gh auth setup-git failed',
    jn: 'Run it? [y/N] ', Jn: 'Run it? [Y/n] ', ja: /^(j|ja|y|yes)$/i, nein: /^(n|nein|no)$/i,
    zielProjekt: 'The questions are about your target project (the repo dirigent should work on), not about dirigent itself.',
    initFehler: 'Step 3 not finished; command, unit and token file stay.', ziel: (r: string) => `Target project ${r}`,
    klonen: (r: string, p: string) => `Clone the target project: gh repo clone ${r} ${p}`,
    konfigFehler: (m: string) => `WORKFLOW.md invalid: ${m}. Fix it (or rewrite it with init), then install again.`,
    ohneAls: '– not used (WORKFLOW.md without session_benutzer; sessions run as your user)', ohneKonfig: '– skipped (WORKFLOW.md invalid)',
    code: 'Code store for the session user (code/)',
    einrichtung: 'Command einrichtung from WORKFLOW.md as the session user (tools in its HOME; 30 minutes at most, output only on failure)',
    doctor: 'Check (doctor):', dienstPath: 'Service PATH:',
    linger: 'Linger of the service user (service keeps running without a login)', lingerFrage: 'Switch on linger (loginctl enable-linger)? [Y/n] ',
    lingerAus: 'Linger off: the service stops when you log out. Switch it on: loginctl enable-linger',
    lingerFehler: (u: string) => `loginctl enable-linger failed; with sudo: sudo loginctl enable-linger ${u}`,
    bereit: 'Set up and ready (doctor green).', nichtBereit: 'Set up, not ready yet (doctor reports ✗).',
    startFrage: 'Start the service now (systemctl --user enable --now dirigent)? [y/N] ',
    gestartet: (u: string) => `✓ Service started. Status page: ${u}`,
    startFehler: '✗ Installation complete, starting the service failed. Cause: journalctl --user -u dirigent -o cat',
    zustand: (z: string) => `– Service state: ${z || 'unknown'} (no start question; installieren never restarts an existing service). Gentle restart after changes: systemctl --user kill --kill-whom=main -s SIGUSR2 dirigent`,
    offen: 'Still open:',
    tokenZeile: '  Add the token: put the line YOUTRACK_TOKEN=… into ~/.config/dirigent/env (the installer neither reads nor writes a token).',
    doctorEnv: (b: string) => `  Check with the token file loaded: ( set -a; . ~/.config/dirigent/env; set +a; ${b} doctor )`,
    benutzerZeile: (a: string) => `  Set up the session user ${a}: \`dirigent installieren\` in a terminal guides you through it (create the user by hand: sudo bin/setup-benutzer.sh ${a}).`,
    startErst: '  Only once doctor is green, start the service: systemctl --user enable --now dirigent',
    startJetzt: '  Start the service: systemctl --user enable --now dirigent',
    status: (u: string, b: string) => `Status page: ${u} (unlock buttons and settings: run ${b} schluessel-link and open the link)`,
    ssh: (p: number) => `Over SSH: ssh -L ${p}:127.0.0.1:${p} <server>, then open the status page on your own machine.`,
    waechter: (b: string) => `Watcher (optional): ${b} waechter prints the text for a scheduled Claude task that reads waiting plans and gives you a recommendation.`,
    pruefer: (b: string, n: string[]) => `Reviewer login (once, in a terminal; the reviewers run with their own login, not yours): ${n.map((x) => `${b} pruefer-login ${x}`).join(' and ')}`,
    spracheFrage: 'Sprache / Language [de/en]', spracheNur: 'nur de oder en / only de or en',
  },
};
type Texte = (typeof TEXT)['de'];

// Ohne Shell im PATH suchen; relative Einträge zählen nicht (hängen vom Arbeitsordner ab).
export function findeImPath(name: string, path = ''): string | undefined {
  for (const d of path.split(delimiter)) {
    if (!d.startsWith('/')) continue;
    const p = join(d, name);
    try { if (statSync(p).isFile()) { accessSync(p, constants.X_OK); return p; } } catch { /* nächster Eintrag */ }
  }
  return undefined;
}

const echtAusfuehren = (b: string, a: string[], cwd?: string) => {
  // pnpm zeigt seinen Fortschritt; systemctl --user show-environment würde die Umgebung des Benutzer-systemd ausgeben.
  execFileSync(b, a, { cwd, stdio: ['ignore', b === 'pnpm' ? 'inherit' : 'ignore', 'inherit'], timeout: b === 'pnpm' ? 600_000 : 15_000 });
};
// Je Frage ein eigenes readline, danach geschlossen: das Terminal gehört während eines Befehls ganz dem Kind. Nur node:* (Sprachfrage vor pnpm install).
export const echtFragen = async (text: string) => {
  const ac = new AbortController();
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  rl.on('SIGINT', () => ac.abort());
  rl.on('close', () => ac.abort());
  try { return await rl.question(text, { signal: ac.signal }); } finally { rl.close(); }
};
const echtLinger = () => {
  try { return execFileSync('loginctl', ['show-user', userInfo().username, '-p', 'Linger', '--value'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000 }).trim() === 'yes'; }
  catch { return null; }
};
const echtSysctl = () => { try { return readFileSync('/proc/sys/kernel/apparmor_restrict_unprivileged_userns', 'utf8').trim(); } catch { return null; } };
const echtOsRelease = () => { try { return readFileSync('/etc/os-release', 'utf8'); } catch { return ''; } };

export function erzeugeWrapper(dir: string, node: string): string {
  return `#!/bin/sh\n# ${KOPF}\nexec '${node}' '${dir}/src/main.ts' "$@"\n`;
}

// Aus dirigent.service.example: Kopfkommentar ersetzt, WorkingDirectory, ExecStart, ExecStopPost und PATH gesetzt, sonst bytegleich.
// WorkingDirectory bleibt ohne Anführungszeichen: systemd nimmt den Wert dort wörtlich (Leerzeichen erlaubt, keine Quotes).
export function erzeugeUnit(vorlage: string, dir: string, node: string, pfad: string[]): string {
  let u = vorlage.replace(/^(?:#.*\n)+/, `# ${KOPF}\n`);
  // Der Hinweis der Vorlage „Pfad … anpassen“ gilt nur für den Handweg; fehlt die Zeile in der Vorlage, passiert nichts.
  u = u.replace(/^# Pfad zum dirigent-Ordner anpassen.*\n/m, '');
  for (const [re, zeile] of [
    [/^WorkingDirectory=.*$/m, `WorkingDirectory=${dir}`],
    [/^ExecStart=.*$/m, `ExecStart="${node}" src/main.ts`],
    [/^ExecStopPost=.* src\/main\.ts stoppe-scopes$/m, `ExecStopPost=-"${node}" src/main.ts stoppe-scopes`],
    [/^Environment=PATH=.*$/m, `Environment="PATH=${pfad.join(':')}"`],
  ] as const) {
    if (!re.test(u)) throw new Error(re.source);
    u = u.replace(re, () => zeile);
  }
  return u;
}

// Startsymbol im Anwendungsmenü. Der Kommentar steht vor der Gruppe (erlaubt); Exec in doppelten Anführungszeichen, PFAD schließt aus, was dort
// Sonderzeichen wäre. Icon als Pfad statt als Name: gilt sofort, auch wenn ein Desktop sein Symbol-Verzeichnis zwischenspeichert.
export function erzeugeStarter(wrapper: string, bild: string): string {
  return `# ${KOPF}
[Desktop Entry]
Type=Application
Name=dirigent
Comment=${TEXT.en.starterZweck}
Comment[de]=${TEXT.de.starterZweck}
Exec="${wrapper}" oeffnen
Icon=${bild}
Terminal=false
StartupNotify=false
Categories=Development;
`;
}

// Vollständig in eine temporäre Datei mit dem Zielmodus, dann veröffentlichen: neu per link (exklusiv, scheitert an einem inzwischen
// angelegten Ziel), ersetzen per rename. Kein chmod am Ziel danach: das würde einem inzwischen eingeschobenen Symlink folgen.
function schreibe(ziel: string, inhalt: string, modus: number, ersetzen: boolean) {
  const tmp = join(dirname(ziel), `.${basename(ziel)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmp, inhalt, { flag: 'wx', mode: modus });
    chmodSync(tmp, modus); // unabhängig von der umask
    if (ersetzen) renameSync(tmp, ziel);
    else linkSync(tmp, ziel);
  } finally {
    rmSync(tmp, { force: true });
  }
}

// Ordner, auf den eine vorhandene Unit bzw. ein vorhandener Befehl zeigt (undefined = nicht erkennbar).
const ordnerDerUnit = (s: string, home: string) =>
  /^WorkingDirectory=-?"?([^"\n]*)"?$/m.exec(s)?.[1].replace(/^%h(?=\/|$)/, home);
const ordnerDesWrappers = (s: string) => /'([^']*)\/src\/main\.ts'/.exec(s)?.[1];

// Elternordner der Ziele: wenn vorhanden, kein Symlink, eigener Benutzer, nicht für alle schreibbar.
// Gruppen-Schreibrecht nur für die eigene Hauptgruppe: mit umask 002 und privater Benutzergruppe (Vorgabe u. a. bei Ubuntu) sind ~/.config
// und ~/.local/bin 0775, ein Verbot würde dort jede Installation ablehnen.
// ponytail: Annahme „Hauptgruppe = private Gruppe ohne weitere Mitglieder“ wird nicht geprüft (dazu müsste /etc/group gelesen werden);
// geprüft werden nur die drei Zielordner, nicht ~/.config.
// Dieselbe Regel gilt für einen vorhandenen Befehl und eine vorhandene Unit.
const rechteGrund = (st: { uid: number; gid: number; mode: number }, uid: number, gid: number, t: Texte): string | undefined =>
  st.uid !== uid ? t.fremderBesitzer : st.mode & 0o002 ? t.schreibbar : st.mode & 0o020 && st.gid !== gid ? t.gruppe : undefined;
function ordnerGrund(p: string, uid: number, gid: number, t: Texte): string | undefined {
  const st = lstatSync(p, { throwIfNoEntry: false });
  if (!st) return undefined;
  if (st.isSymbolicLink()) return t.symlink;
  if (!st.isDirectory()) return t.keinOrdner;
  return rechteGrund(st, uid, gid, t);
}

// Sprache einmal am Anfang: --sprache → sprache aus --antworten → sprache aus vorhandener WORKFLOW.md (ohne smol-toml) → Frage (nur mit
// Terminal und ohne --antworten) → LANG.
const spracheAus = (x: unknown): Sprache | undefined => (x === 'de' || x === 'en' ? x : undefined);
export const spracheDerWorkflow = (pfad: string) => { try { return spracheAus(/^sprache\s*=\s*"([a-z]+)"/m.exec(readFileSync(pfad, 'utf8'))?.[1]); } catch { return undefined; } };

// Rückgabe = Exit-Code: 0 = eingerichtet (auch wenn doctor noch ✗ meldet) bzw. im Modus „anzeigen“ durchgelaufen; 1 = abgebrochen oder
// im Modus „fuehren“ an einem offenen Schritt gestoppt. Bis einschließlich „Pfade und Ziele“ (Schritt 1) wird nichts geschrieben.
export async function installierenCli(args: string[], d: InstallierenDeps): Promise<number> {
  const env = d.env ?? process.env;
  const aus = d.ausgabe ?? ((s: string) => console.log(s));
  const home = d.home ?? homedir();
  const node = d.execPath ?? process.execPath;
  const uid = d.uid ?? process.getuid!();
  const gid = d.gid ?? process.getgid!();
  const ausfuehren = d.ausfuehren ?? echtAusfuehren;
  const finde = d.finde ?? ((n: string) => findeImPath(n, env.PATH));
  const fragen = d.fragen ?? echtFragen;
  const istTty = d.istTty ?? process.stdin.isTTY === true;
  const dir = d.dirigentDir;
  const langSprache: Sprache = /^de/i.test(env.LANG ?? '') ? 'de' : 'en';
  let t: Texte = TEXT[langSprache];
  const abbruch = (...z: string[]) => { aus([...z, t.nichts].join('\n')); return 1; };

  let o: { values: { sprache?: string; antworten?: string; force?: boolean } };
  try {
    o = parseArgs({ args, strict: true, allowPositionals: false, options: { sprache: { type: 'string' }, antworten: { type: 'string' }, force: { type: 'boolean' } } });
  } catch (err) {
    return abbruch(`✗ ${(err as Error).message}`, t.aufruf);
  }
  if (o.values.sprache !== undefined && !spracheAus(o.values.sprache)) return abbruch(`✗ ${t.sprache}`);
  const force = o.values.force === true;
  const workflow = join(dir, 'WORKFLOW.md');
  const mitInit = !lstatSync(workflow, { throwIfNoEntry: false });
  const antworten = o.values.antworten;
  let antwortenRoh: Record<string, unknown> = {};
  if (antworten !== undefined) {
    try {
      const roh: unknown = JSON.parse(readFileSync(antworten, 'utf8'));
      if (!roh || typeof roh !== 'object' || Array.isArray(roh)) throw new Error();
      antwortenRoh = roh as Record<string, unknown>;
    } catch {
      return abbruch(`✗ ${t.antworten(antworten)}`);
    }
  } else if (mitInit && !istTty) return abbruch(`✗ ${t.keinTty}`);
  const modus: Modus = antworten === undefined && istTty ? 'fuehren' : 'anzeigen';

  let sprache = spracheAus(o.values.sprache) ?? spracheAus(antwortenRoh.sprache) ?? (mitInit ? undefined : spracheDerWorkflow(workflow));
  if (!sprache && modus === 'fuehren') {
    try {
      for (;;) {
        const s = (await fragen(`${t.spracheFrage} [${langSprache}]: `)).trim() || langSprache;
        if (spracheAus(s)) { sprache = s as Sprache; break; }
        aus(`  ✗ ${t.spracheNur}`);
      }
    } catch { return abbruch(); } // Strg+C/Strg+D an der Sprachfrage
  }
  sprache ??= langSprache;
  t = TEXT[sprache];
  // Bis der Befehl angelegt ist, heißt „Weiter mit“ der Aufruf aus dem dirigent-Ordner; danach der Befehl (dirigent oder voller Pfad).
  const binOrdner = join(home, '.local', 'bin');
  const wrapperZiel = join(binOrdner, 'dirigent');
  const imPath = (env.PATH ?? '').split(delimiter).includes(binOrdner);
  const befehl = imPath ? 'dirigent' : `'${wrapperZiel}'`;
  let weiterBefehl = 'node src/main.ts installieren';
  const kopf = (n: number) => aus(`\n${t.kopf(n, t.titel[n - 1])}\n  ${t.warum[n - 1]}`);
  // Solange WORKFLOW.md die Sprache nicht trägt, nennt „Weiter mit“ sie mit: sonst fragte der nächste Aufruf erneut.
  const weiter = (n: number) => { aus(t.weiter(spracheDerWorkflow(workflow) ? weiterBefehl : `${weiterBefehl} --sprache ${sprache}`, n)); return 1; };
  const jaNein = async (frage: string, vorgabeJa: boolean) => {
    try { const s = (await fragen(frage)).trim(); return vorgabeJa ? !t.nein.test(s) : t.ja.test(s); } catch { return false; } // Strg+C = Nein
  };
  const interaktiv = d.interaktiv ?? (async (b: string, a: string[]) => (await import('./agent-einrichten.ts')).echtInteraktiv(b, a));

  // ── Schritt 1: Voraussetzungen ── alle auf einmal; ✗ bricht vor jedem Schreiben ab, – ist nur ein Hinweis.
  kopf(1);
  const zeilen: string[] = [];
  let ok = true;
  const zeile = (gut: boolean | null, was: string, detail = '') => {
    if (gut === false) ok = false;
    zeilen.push(`${gut === null ? '–' : gut ? '✓' : '✗'} ${was}${detail ? `: ${detail}` : ''}`);
  };
  const nv = d.nodeVersion ?? process.versions.node;
  const [haupt, neben] = nv.split('.').map(Number);
  const nodeOk = haupt > 22 || (haupt === 22 && neben >= 18); // wie doctor.ts; package.json verlangt schlicht >=22.18
  zeile(nodeOk, t.node, `${nv} (>= 22.18)`);
  const gefunden: Record<string, string | undefined> = {};
  for (const w of ['pnpm', 'claude', 'gh', 'git', 'bwrap', 'codex', 'agy', 'systemd-run', 'setfacl', 'getfacl', 'curl']) gefunden[w] = finde(w);
  zeile(!!gefunden.pnpm, `${t.werkzeug} pnpm`, gefunden.pnpm ?? t.fehlt);
  for (const w of Object.keys(HART)) zeile(!!gefunden[w], `${t.werkzeug} ${w}`, gefunden[w] ?? t.fehlt);
  let systemd = true;
  try { ausfuehren('systemctl', ['--user', 'show-environment']); } catch { systemd = false; }
  zeile(systemd, t.systemd, systemd ? '' : t.nichtErreichbar);
  zeile(gefunden.claude ? true : null, `${t.werkzeug} claude`, gefunden.claude ?? t.claude);
  // Hinweise: AppArmor-Sperre (hart erst die bwrap-Probe in Schritt 5) und ein für andere offenes HOME, wenn ein Session-Benutzer absehbar ist
  // (vor init immer; danach nur mit als_benutzer in WORKFLOW.md). Hart prüft das setup-benutzer.sh in Schritt 4.
  const bwrapProfil = d.bwrapProfil ?? (() => existsSync(BWRAP_PROFIL));
  const apparmor = (d.sysctl ?? echtSysctl)() === '1' && !bwrapProfil();
  const apt = /^ID(?:_LIKE)?=.*\b(?:debian|ubuntu)\b/m.test((d.osRelease ?? echtOsRelease)());
  const apparmorFuehren = apparmor && apt && modus === 'fuehren';
  let alsAbsehbar = mitInit;
  if (!mitInit) try { alsAbsehbar = /^(?:session|als)_benutzer\s*=/m.test(readFileSync(workflow, 'utf8')); } catch { /* ungültig: kein Hinweis */ }
  if (alsAbsehbar && ((statSync(home, { throwIfNoEntry: false })?.mode ?? 0) & 0o005)) zeile(null, t.homeOffen(home));

  // Pfade und Ziele prüfen, Inhalte berechnen (noch nichts schreiben).
  for (const [was, p] of [[t.ordner, dir], [t.home, home], [t.nodePfad, node]]) if (!PFAD.test(p)) zeile(false, t.pfad(was, p));
  const unitOrdner = join(home, '.config', 'systemd', 'user');
  const envOrdner = join(home, '.config', 'dirigent');
  const unitZiel = join(unitOrdner, 'dirigent.service');
  const envZiel = join(envOrdner, 'env');
  for (const p of [binOrdner, unitOrdner, envOrdner]) {
    const grund = ordnerGrund(p, uid, gid, t);
    if (grund) zeile(false, `${p} ${grund}`);
  }
  for (const p of [wrapperZiel, unitZiel]) {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (st && (st.isSymbolicLink() || !st.isFile())) zeile(false, `${p} ${t.keineDatei}`);
    else if (st && rechteGrund(st, uid, gid, t)) zeile(false, `${p} ${rechteGrund(st, uid, gid, t)}`);
  }
  let vorlage = '';
  try { vorlage = readFileSync(join(dir, 'dirigent.service.example'), 'utf8'); } catch (err) { zeile(false, t.vorlage((err as Error).message)); }
  // Dienst-PATH: Ordner der JETZT gefundenen Werkzeuge (node zuerst), ohne Doppelte, danach die Pfade der Vorlage.
  const hinweise: string[] = [];
  const dienstPfad = new Set<string>();
  const vorlagePfad = /^Environment=PATH=(.*)$/m.exec(vorlage)?.[1].split(':').map((p) => p.replace(/^%h(?=\/|$)/, home)) ?? [];
  const werkzeugOrdner = ['pnpm', 'claude', 'gh', 'git', 'bwrap', 'codex', 'agy'].flatMap((w) => (gefunden[w] ? [dirname(gefunden[w])] : []));
  for (const p of [dirname(node), ...werkzeugOrdner, ...vorlagePfad]) {
    if (PFAD.test(p)) dienstPfad.add(p);
    else if (!hinweise.includes(`⚠ ${t.pfadFremd(p)}`)) hinweise.push(`⚠ ${t.pfadFremd(p)}`);
  }
  const wrapper = erzeugeWrapper(dir, node);
  let unit = '';
  if (ok) try { unit = erzeugeUnit(vorlage, dir, node, [...dienstPfad]); } catch (err) { zeile(false, t.vorlage((err as Error).message)); }
  if (apparmor && ok && !apparmorFuehren) zeile(null, t.apparmor); // fehlt noch etwas, stehen die Befehle unten im Block
  aus(zeilen.join('\n'));
  if (!ok) {
    // Konkrete Befehle nur für fehlende Programme; Debian/Ubuntu über /etc/os-release, sonst allgemeiner Hinweis.
    // ponytail: nur apt; weitere Distributionen bekommen die Paketnamen als Hinweis, bis jemand sie meldet.
    const pakete = [...new Set(Object.entries(HART).filter(([w]) => !gefunden[w]).map(([, p]) => p))];
    const block: string[] = [];
    if (pakete.length) {
      block.push(apt ? `  sudo apt update && sudo apt install ${pakete.join(' ')}` : `  ${t.allgemein} ${pakete.join(' ')}`);
    }
    if (!nodeOk) block.push(`  ${t.nvm}`, `    curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/${NVM_VERSION}/install.sh | bash`, '    nvm install 24');
    if (!gefunden.pnpm) block.push(`  ${t.pnpmNpm} npm install -g --allow-scripts=pnpm pnpm`);
    if (apparmor) block.push(`  ${t.apparmorBlock}`, `    ${APPARMOR_ABHILFE}`);
    if (block.length) aus([t.installiere, ...block].join('\n'));
    aus(t.nichts);
    return weiter(1);
  }

  // Vorhandene Dateien: gleich, abweichend (gleicher Ordner, z. B. anderes Node) oder fremd (andere Installation).
  type Stand = { stand: 'fehlt' | 'gleich' | 'abweichend' | 'fremd'; ordner: string };
  const stand = (ziel: string, soll: string, ordnerVon: (s: string) => string | undefined): Stand => {
    if (!lstatSync(ziel, { throwIfNoEntry: false })) return { stand: 'fehlt', ordner: dir };
    const ist = readFileSync(ziel, 'utf8');
    if (ist === soll) return { stand: 'gleich', ordner: dir };
    const ordner = ordnerVon(ist) ?? '?';
    return { stand: ordner === dir ? 'abweichend' : 'fremd', ordner };
  };
  const sw = stand(wrapperZiel, wrapper, ordnerDesWrappers);
  const su = stand(unitZiel, unit, (s) => ordnerDerUnit(s, home));
  const ergebnis = (was: string, ziel: string, wie: string) => aus(`${wie === t.abweichend ? '–' : '✓'} ${was}: ${ziel} (${wie})`);

  try {
    if (!existsSync(join(dir, 'node_modules'))) {
      try { ausfuehren('pnpm', ['install', '--frozen-lockfile'], dir); } catch { aus(`✗ ${t.pnpmFehler}`); return weiter(1); }
      aus(`✓ ${t.pnpm}`);
    }
    // Nach pnpm install: interaktiv braucht die Pakete. Ein Nein oder Fehler hält nicht an, hart prüft doctor in Schritt 5.
    if (apparmorFuehren) {
      aus([`→ ${t.apparmorFrage}`, ...APPARMOR_BEFEHLE.map((b) => `    $ sudo ${b.join(' ')}`)].join('\n'));
      let gut = await jaNein(t.jn, false);
      for (const b of APPARMOR_BEFEHLE) gut = gut && await interaktiv('sudo', b);
      aus(gut && bwrapProfil() ? `✓ ${t.apparmorGut}` : `⚠ ${t.apparmorOffen}`);
    }
    let initModul: typeof import('./init.ts');
    try { initModul = await import('./init.ts'); } catch { aus(`✗ ${t.module}`); return weiter(1); }
    // Schlüssel und Typen der Antworten wie in initCli, aber vor dem ersten Schreiben ins HOME (die Liste liegt in init.ts, das erst jetzt ladbar ist).
    const namen = initModul.ohneAltenNamen(antwortenRoh);
    if (!namen) return abbruch(`✗ ${t.antworten(antworten!)} (session_benutzer ≠ als_benutzer)`);
    for (const [k, v] of Object.entries(namen)) {
      const typOk = typeof v === 'string' || (typeof v === 'number' && Number.isFinite(v));
      if (!(initModul.ANTWORT_SCHLUESSEL as readonly string[]).includes(k) || !typOk) return abbruch(`✗ ${t.antworten(antworten!)} (${k.slice(0, 40)})`);
    }

    let unitEigen = false; // Unit stammt von diesem Lauf oder ist gleich der eigenen: Voraussetzung der Startfrage
    const fremd = ([[t.befehl, sw], [t.unit, su]] as const).filter(([, s]) => s.stand === 'fremd');
    for (const [was, s] of fremd) aus(`⚠ ${t.fremd(was, s.ordner, dir)}`);
    if (fremd.length && !force) aus(`⚠ ${t.fremdOhne}`);
    else {
      if (fremd.length) aus(`⚠ ${t.umzug}`);
      // Ohne --force exklusiv (temporäre Datei + link), mit --force temporäre Datei + rename; beides in schreibe.
      const lege = (was: string, ziel: string, inhalt: string, s: Stand, modus: number): boolean => {
        if (s.stand === 'gleich' || (!force && s.stand !== 'fehlt')) { ergebnis(was, ziel, s.stand === 'gleich' ? t.vorhanden : t.abweichend); return false; }
        mkdirSync(dirname(ziel), { recursive: true, mode: 0o755 });
        schreibe(ziel, inhalt, modus, s.stand !== 'fehlt');
        ergebnis(was, ziel, s.stand === 'fehlt' ? t.angelegt : t.ersetzt);
        return true;
      };
      lege(t.befehl, wrapperZiel, wrapper, sw, 0o755);
      // Auch bei unveränderter eigener Unit: ein zuvor gescheiterter Reload wird so beim nächsten Lauf nachgeholt (startet nichts neu).
      if (lege(t.unit, unitZiel, unit, su, 0o644) || su.stand === 'gleich') {
        try { ausfuehren('systemctl', ['--user', 'daemon-reload']); } catch { aus(`✗ ${t.reloadFehler}`); return weiter(1); }
        aus(`✓ ${t.reload}`);
        unitEigen = true;
      }
      // Startsymbol: eine Zugabe, ein Hindernis dabei bricht nie ab. Dieselben Regeln: Vorhandenes bleibt ohne --force, nie durch einen Symlink.
      if (!(d.bildschirm ?? (await import('./terminal.ts')).eigenerBildschirm)(env)) aus(t.starterOhne);
      else {
        const bildZiel = join(home, '.local', 'share', 'icons', 'hicolor', 'scalable', 'apps', 'dirigent.svg');
        const starterZiel = join(home, '.local', 'share', 'applications', 'dirigent.desktop');
        const grund = [bildZiel, starterZiel].flatMap((p) => {
          const g = ordnerGrund(dirname(p), uid, gid, t);
          if (g) return [`${dirname(p)} ${g}`];
          const st = lstatSync(p, { throwIfNoEntry: false });
          const f = st && (st.isFile() ? rechteGrund(st, uid, gid, t) : t.keineDatei);
          return f ? [`${p} ${f}`] : [];
        })[0];
        if (grund) aus(`⚠ ${t.starterGrund(grund)}`);
        else {
          try {
            const bild = readFileSync(new URL('./ui/symbol.svg', import.meta.url), 'utf8');
            const starter = erzeugeStarter(wrapperZiel, bildZiel);
            lege(t.bild, bildZiel, bild, stand(bildZiel, bild, () => dir), 0o644);
            lege(t.starter, starterZiel, starter, stand(starterZiel, starter, () => dir), 0o644);
          } catch (err) { aus(`⚠ ${t.starterGrund((err as Error).message)}`); }
        }
      }
    }
    if (existsSync(wrapperZiel)) weiterBefehl = `${befehl} installieren`;
    if (!imPath) aus(`⚠ ${t.nichtImPath(binOrdner)}`);

    // Token-Datei: eine vorhandene wird nie gelesen oder geändert, nur ihr Typ und ihre Rechte gemeldet.
    const stTok = lstatSync(envZiel, { throwIfNoEntry: false });
    if (!stTok) {
      mkdirSync(envOrdner, { recursive: true, mode: 0o700 });
      // Neutral (nur Kommentar): bei GitHub braucht es keinen Token; der Tracker steht hier noch nicht fest.
      schreibe(envZiel, t.tokenInhalt, 0o600, false); // exklusiv
      ergebnis(t.token, envZiel, t.angelegt);
    } else if (!stTok.isFile()) aus(`⚠ ${t.tokenTyp(envZiel)}`);
    else if (stTok.mode & 0o077) aus(`⚠ ${t.tokenRechte(envZiel)}`);
    else ergebnis(t.token, envZiel, t.vorhanden);

    // ── Schritt 2: GitHub-Anmeldung des Dienst-Benutzers ── für beide Tracker (doctor verlangt gh auth status hart). Erledigt = gh
    // angemeldet und credential helper für https://github.com gesetzt. Der Session-Benutzer bekommt nirgends ein gh-Login.
    kopf(2);
    const { ohneToken } = await import('./prozess.ts');
    const gh = d.gh ?? {
      angemeldet: () => { try { execFileSync('gh', ['auth', 'status'], { stdio: 'ignore', timeout: 15_000, env: ohneToken() }); return true; } catch { return false; } },
      helfer: () => { try { return execFileSync('git', ['config', '--global', '--get-all', 'credential.https://github.com.helper'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 10_000, env: ohneToken() }).includes('gh auth git-credential'); } catch { return false; } },
    };
    const ghLogin = ['auth', 'login', '--git-protocol', 'https', '--web'];
    if (!gh.angemeldet()) {
      aus([`→ ${t.ghLogin[0]}`, `  ${t.ghLogin[1]}`, `    $ gh ${ghLogin.join(' ')}`, '    $ gh auth setup-git'].join('\n'));
      if (modus === 'fuehren') {
        if (!(await jaNein(t.jn, false))) { aus(`✗ ${t.ghNein}`); return weiter(2); }
        if (!(await interaktiv('gh', ghLogin)) || !gh.angemeldet()) { aus(`✗ ${t.ghFehlt}`); return weiter(2); }
      }
    }
    if (gh.angemeldet()) aus(`✓ ${t.gh}`);
    // Fehlt nur der Helfer: geführt ohne Frage nachholen (idempotent, schon oben genannt); sonst nur der Befehl.
    if (gh.angemeldet() && !gh.helfer()) {
      if (modus === 'fuehren') {
        if (!(await interaktiv('gh', ['auth', 'setup-git'])) || !gh.helfer()) { aus(`✗ ${t.helferFehler}`); return weiter(2); }
        aus(`✓ ${t.helferNach}`);
      } else aus(`→ ${t.helferNach}\n    $ gh auth setup-git`);
    } else if (gh.angemeldet()) aus(`✓ ${t.helfer}`);

    // ── Schritt 3: Ziel-Projekt ── WORKFLOW.md vorhanden → ✓ und Projektprüfung; sonst init im Installer-Modus (letzte Frage: Name des
    // Session-Benutzers), das eine vollständige WORKFLOW.md schreibt. Klonen bietet der Installer an (geführt [J/n], sonst nur der Befehl).
    kopf(3);
    const klone = async (r: string, pfad: string) => {
      aus(`→ ${t.klonen(r, pfad)}`);
      return (await jaNein(t.Jn, true)) && interaktiv('gh', ['repo', 'clone', r, pfad]);
    };
    if (mitInit) {
      aus(t.zielProjekt);
      const initArgs = ['--sprache', sprache, ...(antworten !== undefined ? ['--antworten', antworten] : [])];
      const init = d.init ?? (async (a: string[]) => initModul.initCli(a, { dirigentDir: dir, standardZiel: workflow, ausInstaller: true, klone, home }));
      if ((await init(initArgs)) !== 0) { aus(`✗ ${t.initFehler}`); return weiter(3); }
    }
    const config = await import('./config.ts');
    let e: Einstellungen | undefined;
    let konfigFehler = '';
    try { e = config.ladeWorkflow(workflow).e; } catch (err) { konfigFehler = (err as Error).message.split('\n')[0]; }
    if (!e) aus(`✗ ${t.konfigFehler(konfigFehler)}`); // ungültig: Schritt 4 entfällt, doctor in Schritt 5 nennt den Fehler
    else {
      const pruefeZiel = d.pruefeZiel ?? ((x: Einstellungen, sp: Sprache) => initModul.pruefeZielProjekt(x, sp));
      let befund = pruefeZiel(e, sprache);
      if (befund?.klonen && modus === 'fuehren' && e.tracker.typ === 'github') {
        if (await klone(e.tracker.repo, e.repo)) befund = pruefeZiel(e, sprache);
      }
      if (!befund) aus(`✓ ${t.ziel(e.repo)}`);
      else {
        aus(`✗ ${t.ziel(e.repo)}: ${befund.grund}`);
        const zeigen = befund.klonen ? `gh ${befund.klonen.join(' ')}` : befund.hinweis;
        if (zeigen) aus(`    $ ${zeigen}`);
        if (modus === 'fuehren') return weiter(3);
      }
    }

    // ── Schritt 4: Session-Benutzer ── übersprungen, wenn die Konfiguration keinen vorsieht (auch YouTrack/streng ohne A).
    kopf(4);
    let benutzerOffen = false;
    if (!e) aus(t.ohneKonfig);
    else if (!e.als_benutzer) aus(t.ohneAls);
    else {
      const agent = d.agent ?? (async (x: Einstellungen, m: Modus, sp: Sprache) => (await import('./agent-einrichten.ts')).agentEinrichten({ e: x, sprache: sp, dirigentDir: dir, env }, m));
      const r = await agent(e, modus, sprache);
      if (r === 'abbruch' || (modus === 'fuehren' && r === 'offen')) return weiter(4);
      benutzerOffen = r === 'offen';
    }

    // ── Schritt 5: Prüfen und starten ── Code-Ablage für A vor doctor (Pflicht, auch wenn Schritt 4 übersprungen wurde), doctor genau einmal.
    kopf(5);
    let codeFehlt = false;
    if (e?.als_benutzer) {
      const legeCode = d.legeCode ?? (await import('./agent-einrichten.ts')).legeCodeSicherAb;
      const grund = legeCode(e, sprache);
      codeFehlt = !!grund; // doctor prüft code/ nicht so streng wie legeCodeSicherAb: ein Grund hier macht „bereit“ falsch
      if (grund) aus(`✗ ${grund}`);
      else if (grund === undefined) aus(`✓ ${t.code}`);
      // Nur wenn der Befehl in dieser Fassung noch nicht lief; ohne Terminal oder bei Nein nennt doctor danach den nächsten Befehl (✗).
      const { einrichtungOffen, fuehreEinrichtungAus } = await import('./einrichtung.ts');
      if (!grund && einrichtungOffen(e)) {
        aus(`→ ${t.einrichtung}\n    $ ${e.einrichtung}`);
        if (modus === 'fuehren' && (await jaNein(t.jn, false))) {
          const fehler = await (d.einrichtung ?? fuehreEinrichtungAus)(e, sprache);
          aus(fehler ? `✗ ${fehler}` : `✓ ${t.einrichtung}`);
        }
      }
    }
    const doctor: Doctor = d.doctor ?? (async (p, sp) => (await import('./doctor.ts')).doctor(p, { sprache: sp }));
    const dr = await doctor(workflow, sprache);
    aus([t.doctor, ...dr.zeilen].join('\n'));
    const bereit = dr.ok && !codeFehlt;
    // Modelle je Anbieter: nur konfigurierte; abgefragt nur, wenn codex oder ein lokaler Endpunkt dabei ist (claude hat feste Aliasse,
    // agy meldet keine Liste). Unverbindlich, kein Einfluss auf den Exit-Code.
    if (e) {
      const r = config.rollenVon(e);
      const genutzt = new Set<string>([r.planer.anbieter, r.bauer.anbieter, ...(r.pruefer ? [r.pruefer.anbieter] : []), ...r.zweitmeinung.map((p) => p.name)]);
      if (genutzt.has('codex') || genutzt.has('lokal')) {
        try {
          const nur = (['codex', 'agy', 'lokal'] as const).filter((k) => genutzt.has(k));
          const a = await (d.angebot ?? initModul.echtesAngebot)(e, nur);
          aus(initModul.modellZeilen(a, sprache, (['claude', 'codex', 'agy'] as const).filter((k) => genutzt.has(k))).join('\n'));
        } catch { /* nur Information */ }
      }
    }
    // Linger des Dienst-Benutzers: geführt [J/n] (polkit erlaubt es meist ohne sudo); scheitert es, nur der Befehl mit sudo. „n“ überspringt.
    const linger = (d.linger ?? echtLinger)();
    if (linger) aus(`✓ ${t.linger}`);
    else if (linger === false) {
      if (modus === 'fuehren' && (await jaNein(t.lingerFrage, true))) {
        try { ausfuehren('loginctl', ['enable-linger']); aus(`✓ ${t.linger}`); } catch { aus(`– ${t.lingerFehler(userInfo().username)}`); }
      } else aus(`– ${t.lingerAus}`);
    }
    aus([t.dienstPath, `  ${[...dienstPfad].join(':')}`, ...hinweise].join('\n'));
    aus(bereit ? t.bereit : t.nichtBereit);

    // Startfrage: nur geführt (Terminal, keine Antwort-Datei), bei grünem doctor, gültiger Konfiguration und eigener Unit.
    // Gefragt wird nur bei genau `inactive`; jeder andere Zustand (active, activating, failed, unbekannt …) bleibt unberührt.
    let gestartet = false;
    let startFehler = false;
    let laeuft = false;
    if (bereit && e && unitEigen && modus === 'fuehren') {
      const zustand = (d.dienstZustand ?? echterDienstZustand)(unitZiel);
      if (zustand !== 'inactive') { aus(t.zustand(zustand)); laeuft = true; }
      else if (await jaNein(t.startFrage, false)) {
        try { ausfuehren('systemctl', ['--user', 'enable', '--now', 'dirigent']); gestartet = true; aus(t.gestartet(`http://127.0.0.1:${e.port}/`)); } catch { startFehler = true; aus(t.startFehler); }
      }
    }

    // Abschluss: nur die wirklich offenen Punkte (0–3 Zeilen), dann die Schlusszeile mit Status-Seite und schluessel-link.
    if (e) {
      const offen: string[] = [];
      if (e.tracker.typ === 'youtrack' && !bereit) offen.push(t.tokenZeile, t.doctorEnv(befehl));
      if (benutzerOffen) offen.push(t.benutzerZeile(e.als_benutzer!));
      if (!gestartet && !laeuft) offen.push(bereit ? t.startJetzt : t.startErst);
      if (offen.length) aus([t.offen, ...offen].join('\n'));
      aus(t.status(`http://127.0.0.1:${e.port}/`, befehl));
      aus(initModul.anhaltenZeile(e, sprache));
      aus(t.waechter(befehl));
      if (env.SSH_CONNECTION) aus(t.ssh(e.port));
      // Ohne als_benutzer laufen codex/claude/agy als Prüfer mit eigener Anmeldung (pruefer.ts prueferHeim).
      const r = config.rollenVon(e);
      const pr = ['codex', 'claude', 'agy'].filter((x) => [...(r.pruefer ? [r.pruefer.anbieter] : []), ...r.zweitmeinung.map((p) => p.name)].includes(x as never));
      if (!e.als_benutzer && pr.length) aus(t.pruefer(befehl, pr));
    }
    if (startFehler) return 1;
    // Geführt ist ein roter doctor ein offener Schritt: Exit 1 mit Fortsetzen-Hinweis. anzeigen läuft wie bisher mit Exit 0 durch.
    if (modus === 'fuehren' && !bereit) return weiter(5);
    return 0;
  } catch (err) {
    aus(`✗ ${(err as Error).message}`);
    return 1;
  }
}
