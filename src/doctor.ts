// `node src/main.ts doctor [WORKFLOW.md]`: prüft die Einrichtung, ändert nichts. Exit 1, wenn etwas Nötiges fehlt.
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { basename, join } from 'node:path';
import { agyAlsA, alsA, bereich, httpsUrl, laufAlsA, nodeVon } from './als-benutzer.ts';
import { pruefeSpiegel } from './arbeitsplatz.ts';
import { pruefeDienstRepo } from './dienst-repo.ts';
import { einrichtungOffen } from './einrichtung.ts';
import { basisZweig, ladeWorkflow, rollenVon, type Einstellungen } from './config.ts';
import { APPARMOR_ABHILFE, HART as PAKETE, spracheDerWorkflow } from './installieren.ts';
import { liesHost } from './kapazitaet.ts';
import { pruefeDockerSperre } from './lauf.ts';
import { prueferBwrapArgs, prueferHeim } from './pruefer.ts';
import { pruefeLokalEndpunkt } from './lokal.ts';
import { befehl, ohneToken } from './prozess.ts';
import { liesSchluessel, schluesselPfad } from './schluessel.ts';
import { deployZiele, ghIn } from './staging.ts';
import type { Gh } from './tracker-github.ts';
import { GIT_SICHER_ARGS } from './update-bootstrap.ts';
import { bewerte, WERKZEUGE, type WerkzeugStand } from './werkzeuge.ts';
import { youtrack } from './youtrack.ts';

type Ausfuehren = (b: string, a: string[]) => void; // wirft bei Fehler, wie in pruefeDockerSperre
// sudo (als_benutzer) aus / und mit leerer Umgebung wie in pruefeDockerSperre: A braucht das Arbeitsverzeichnis des Dienstes nicht.
// Bei Fehler steht die letzte stderr-Zeile in der ersten Zeile der Meldung (sonst nur „Command failed: …“): die bwrap-Probe nennt so den echten Grund.
const echt: Ausfuehren = (b, a) => {
  try { execFileSync(b, a, { stdio: ['ignore', 'ignore', 'pipe'], encoding: 'utf8', timeout: 15_000, killSignal: 'SIGKILL', ...(b === '/usr/bin/sudo' ? { cwd: '/', env: {} } : { env: ohneToken() }) }); } catch (err) {
    const zeile = String((err as { stderr?: unknown }).stderr ?? '').trim().split('\n').at(-1)?.trim();
    throw zeile ? new Error(zeile.slice(0, 300), { cause: err }) : err;
  }
};
// Ubuntu ab 23.10: AppArmor sperrt unprivilegierte User-Namespaces. Hinweis nur, wenn der sysctl an ist und der Fehler zur Namespace-Sperre passt.
const APPARMOR_SYSCTL = '/proc/sys/kernel/apparmor_restrict_unprivileged_userns';
const echtSysctl = () => { try { return readFileSync(APPARMOR_SYSCTL, 'utf8').trim(); } catch { return null; } };
const apparmorSperre = (fehler: string, sysctl: string | null) => sysctl === '1' && /uid map|RTM_NEWADDR|create new namespace/i.test(fehler);
const echtLesen = (b: string, a: string[]) => execFileSync(b, a, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 15_000, ...(b === '/usr/bin/sudo' ? { cwd: '/', env: {} } : { env: ohneToken() }) }).trim();

const TEXT = {
  de: { node: 'Node-Version', konfig: 'Konfiguration', werkzeug: 'Werkzeug', lokal: 'Lokaler Endpunkt', webhook: 'Webhook-Token', desktop: 'Desktop-Benachrichtigung', fehlt: 'fehlt', unnoetig: 'fehlt (nicht konfiguriert, nicht nötig)', beimSession: 'für den Dienst nicht nötig (läuft beim Session-Benutzer, geprüft weiter unten)', ram: 'RAM reicht für min_ram_gb', ramZuKlein: (h: string, m: number) => `Rechner hat ${h} GB, min_ram_gb = ${m}: so startet nie ein Ticket. In WORKFLOW.md oder den Einstellungen („Vorschlag berechnen“) senken`, gh: 'gh angemeldet', ghNein: 'nein: gh auth login --git-protocol https --web', paketHinweis: '(Debian/Ubuntu; sonst über die Paketverwaltung der Distribution)', agyFehlt: 'Antigravity-CLI (agy) installieren', getestet: (v: WerkzeugStand) => `${v.version} (getestet mit ${v.geprueft})`, versionUnlesbar: 'Version nicht lesbar', versionZuAlt: (v: WerkzeugStand) => `${v.version} ist zu alt, nötig ab ${WERKZEUGE[v.name].minimum} (${WERKZEUGE[v.name].grund}); aktualisieren`, token: 'YOUTRACK_TOKEN', gesetzt: 'gesetzt', yt: 'YouTrack erreichbar, Projekt/Feld/Status vorhanden', bot: 'Konto des Tokens in bot_logins', botUnklar: 'nicht prüfbar (YouTrack nennt den Login des Tokens nicht)', botFehlt: (l: string, b: string[]) => `${l} fehlt: So erkennt dirigent seine eigenen Fragen nicht, und Freigaben bleiben ohne Wirkung. In WORKFLOW.md unter [tracker] setzen: bot_logins = ${JSON.stringify([...b, l])}`, phase: 'Phase-Feld (Board-Spiegelung)', phaseFehlt: 'fehlt, Spiegelung aus (bin/setup-youtrack.sh legt es an)', aus: 'aus', uebersprungen: 'übersprungen', selbstpruefungSkip: 'übersprungen (Selbstprüfung)', datei: 'tracker.typ = "datei" (nur Demo): nicht unterstützt', ghRepo: 'GitHub-Repo erreichbar, Issues an, Schreibrecht', huelle: 'bwrap-Probe in der Hülle', apparmor: 'Ursache: AppArmor sperrt unprivilegierte User-Namespaces (kernel.apparmor_restrict_unprivileged_userns = 1, Ubuntu ab 23.10). Abhilfe: ' + APPARMOR_ABHILFE + ' (oder den sysctl auf 0 setzen, README.de.md „Häufige Probleme“)', fehlerText: 'Fehler', helfer: 'git-Anmeldung über gh für https://github.com (credential helper)', helferFehlt: 'gh-Helper nicht gesetzt (nur Hinweis; ein anderer credential helper geht auch): gh auth setup-git', schluessel: 'Schlüssel der Status-Seite', vorhanden: 'vorhanden', schluesselFehlt: 'fehlt (entsteht beim Dienststart oder mit `dirigent schluessel-link`)', docker: 'Test-DB: Docker-Daemon für den Dienst-Benutzer (docker info)', compose: 'Test-DB: docker compose', basis: 'Test-DB: Basis-Zweig im Dienst-Repo', ok: 'Alles bereit.', nichtOk: 'Nicht bereit: siehe ✗.', prueferLogin: (n: string) => (n === 'agy' ? 'Antigravity-Anmeldung' : `Prüfer-Anmeldung ${n}`), prueferLoginFehlt: (n: string) => `fehlt: dirigent pruefer-login ${n}`, ghKeinPush: (r: string) => `${r}: der gh-Login des Dienstes hat kein Schreibrecht. Nötig im Ziel-Repo, jeweils lesen und schreiben: Issues (kommentieren, schließen), Pull requests (Merge), Contents (Merge) und Actions (CI neu starten)` },
  en: { node: 'Node version', konfig: 'Configuration', werkzeug: 'Tool', lokal: 'Local endpoint', webhook: 'Webhook token', desktop: 'Desktop notifications', fehlt: 'missing', unnoetig: 'missing (not configured, not needed)', beimSession: 'not needed for the service (runs as the session user, checked below)', ram: 'RAM is enough for min_ram_gb', ramZuKlein: (h: string, m: number) => `this machine has ${h} GB, min_ram_gb = ${m}: no ticket would ever start. Lower it in WORKFLOW.md or in the settings ("Calculate suggestion")`, gh: 'gh logged in', ghNein: 'no: gh auth login --git-protocol https --web', paketHinweis: '(Debian/Ubuntu; otherwise your distribution\'s package manager)', agyFehlt: 'install the Antigravity CLI (agy)', getestet: (v: WerkzeugStand) => `${v.version} (tested with ${v.geprueft})`, versionUnlesbar: 'version not readable', versionZuAlt: (v: WerkzeugStand) => `${v.version} is too old, needs ${WERKZEUGE[v.name].minimum} or newer (${WERKZEUGE[v.name].grund}); update it`, token: 'YOUTRACK_TOKEN', gesetzt: 'set', yt: 'YouTrack reachable, project/field/states exist', bot: 'Account of the token in bot_logins', botUnklar: 'not checkable (YouTrack does not name the login of the token)', botFehlt: (l: string, b: string[]) => `${l} is missing: dirigent then does not recognize its own questions, and approvals have no effect. Set in WORKFLOW.md under [tracker]: bot_logins = ${JSON.stringify([...b, l])}`, phase: 'Phase field (board mirror)', phaseFehlt: 'missing, mirror off (bin/setup-youtrack.sh creates it)', aus: 'off', uebersprungen: 'skipped', selbstpruefungSkip: 'skipped (self-check)', datei: 'tracker.typ = "datei" (demo only): not supported', ghRepo: 'GitHub repo reachable, issues on, write access', huelle: 'bwrap probe in the sandbox', apparmor: 'cause: AppArmor blocks unprivileged user namespaces (kernel.apparmor_restrict_unprivileged_userns = 1, Ubuntu 23.10 and later). Fix: ' + APPARMOR_ABHILFE + ' (or set the sysctl to 0, README.md "Troubleshooting")', fehlerText: 'error', helfer: 'git login via gh for https://github.com (credential helper)', helferFehlt: 'gh helper not set (hint only; another credential helper works too): gh auth setup-git', schluessel: 'Status page key', vorhanden: 'present', schluesselFehlt: 'missing (created at service start or with `dirigent schluessel-link`)', docker: 'Test DB: Docker daemon for the service user (docker info)', compose: 'Test DB: docker compose', basis: 'Test DB: base branch in the service repo', ok: 'All set.', nichtOk: 'Not ready: see ✗.', prueferLogin: (n: string) => (n === 'agy' ? 'Antigravity login' : `Reviewer login ${n}`), prueferLoginFehlt: (n: string) => `missing: dirigent pruefer-login ${n}`, ghKeinPush: (r: string) => `${r}: the service's gh login has no write access. Needed in the target repo, each read and write: Issues (comment, close), Pull requests (merge), Contents (merge) and Actions (re-run CI)` },
};
// Session-Benutzer (als_benutzer, docs/referenz.de.md „Eigener Benutzer (session_benutzer)“).
const ALS = {
  de: { titel: 'Session-Benutzer', ohne: 'Sessions laufen als dein Benutzer und mit deinen Rechten: Sie können mit deinem GitHub-Login pushen und mergen und Dateien ändern, die deine Programme später ausführen. Hülle und Hook sind keine Sicherheitsgrenze. Nur mit selbst geschriebenen Tickets und Branch-Schutz nutzen (README.de.md „Kosten und Risiken“).',
    hookAlt: (v: string) => `${v} ist älter als ${WERKZEUGE.claude.minimum}: Scheitert der Hook von dirigent, läuft der Aufruf durch, statt gesperrt zu werden. Aktualisieren: claude update`, da: (a: string) => `Session-Benutzer ${a} existiert`,
    setup: (a: string) => `fehlt (sudo bin/setup-benutzer.sh ${a})`, sudo: 'sudo -n als Session-Benutzer', linger: 'Linger des Session-Benutzers (eigener Benutzer-systemd)',
    worktrees: 'agent/worktrees als Session-Benutzer', scope: 'Scope-Probe als Session-Benutzer (systemd-run --user)', node: 'node aus code/ als Session-Benutzer',
    nodeFehlt: 'code/ fehlt noch (legt der Dienst beim Start an)', werkzeug: (w: string) => `${w} als Session-Benutzer`, claude: 'claude als Session-Benutzer angemeldet',
    ghAlt: 'altes gh-Login des Session-Benutzers', ghAltWeg: (a: string) => `wird nicht mehr gebraucht (Push und PR macht der Dienst); entfernen: sudo -u ${a} -i gh auth logout`,
    git: 'git-Identität als Session-Benutzer (user.name, user.email)', klon: 'origin des Dienst-Repos auf GitHub (HTTPS)',
    bereich: 'code/ und export/ gehören dem Dienst', codex: 'codex als Session-Benutzer angemeldet', agy: 'Antigravity-Anmeldung als Session-Benutzer',
    huelleOhneA: 'übersprungen (Session-Benutzer fehlt noch)',
    einrichtung: 'Befehl einrichtung für den Session-Benutzer gelaufen', einrichtungFehlt: 'nein (oder seitdem geändert): Dienst stoppen, falls er läuft (systemctl --user stop dirigent), dann dirigent einrichtung',
    pruefung: 'Prüfung vor der Übernahme', pruefungFehlt: 'Der Dienst pusht, die Push-Hooks deines Repos laufen dabei nicht; in WORKFLOW.md pruefung setzen, etwa pruefung = "npm test" (docs/referenz.de.md „Prüfung vor der Übernahme“)',
    repo: 'Dienst-Repo für den Session-Benutzer nicht beschreibbar', repoFehlt: 'Ziel-Projekt fehlt',
    spiegel: 'Spiegel für den Session-Benutzer vertrauenswürdig', spiegelFehlt: 'noch nicht angelegt (entsteht beim ersten Ticket)',
    home: 'HOME des Dienstes für den Session-Benutzer verschlossen', homeOffen: (a: string) => `nein, ${a} kommt hinein (Gruppe, ACL oder Modus; sudo bin/setup-benutzer.sh ${a} nennt den Grund)`,
    hinweisWerkzeug: 'fehlt (steht in aufbau/testdb_schema; nur Hinweis)', offline: (a: string) => `Paket-Speicher von ${a} kann anfangs leer sein; ohne --offline in aufbau füllt ihn der erste Aufbau`,
    bau: (w: string) => `Bau-Werkzeug als Session-Benutzer (${w}, aus der Lockdatei)`,
    bauFehlt: (w: string) => w === 'pnpm' ? 'fehlt: dirigent kopiert beim Start das pnpm aus dem PATH des Dienstes; pnpm für den Dienst installieren, dann Dienst neu starten'
      : 'fehlt: dirigent kopiert beim Start das npm neben dem node des Dienstes; node mit npm (etwa über nvm) für den Dienst, dann Dienst neu starten',
    pfade: 'isolation_pfade für den Session-Benutzer vorhanden', pfadeFehlen: (p: string[]) => `${p.join(', ')} fehlt oder ist kein Ordner, Sessions sehen ihn dann nicht (anlegen, etwa in einrichtung; echten Pfad ohne Symlink eintragen)`,
    nurGefunden: 'gefunden, aber nicht ausgeführt (liegt nicht in code/ oder einem Systemordner; doctor startet nur, was keine Session ändern kann)',
    nachAussen: 'führt an eine Stelle, die Sessions ändern können (Link aus ~/.local hinaus, pnpm-Speicher oder isolation_pfade), wird nicht ausgeführt; neu nach ~/.local installieren',
    yarn: 'yarn wird für den Session-Benutzer noch nicht bereitgestellt (selbst als Session-Benutzer nach ~/.local/bin installieren)',
    werkzeugNein: 'nein: dirigent installieren (führt durch die Installation)', loginNein: 'nein: dirigent installieren (führt durch die Anmeldung)', uebersprungen: 'übersprungen' },
  en: { titel: 'Session user', ohne: 'sessions run as your user and with your rights: they can push and merge with your GitHub login and change files that your programs run later. Sandbox and hook are not a security boundary. Use it only with tickets you wrote yourself, and with branch protection (README.md "Costs and risks").',
    hookAlt: (v: string) => `${v} is older than ${WERKZEUGE.claude.minimum}: if dirigent\'s hook fails, the call goes through instead of being blocked. Update: claude update`, da: (a: string) => `Session user ${a} exists`,
    setup: (a: string) => `missing (sudo bin/setup-benutzer.sh ${a})`, sudo: 'sudo -n as session user', linger: 'Linger of the session user (own user systemd)',
    worktrees: 'agent/worktrees as session user', scope: 'Scope probe as session user (systemd-run --user)', node: 'node from code/ as session user',
    nodeFehlt: 'code/ not there yet (the service creates it at start)', werkzeug: (w: string) => `${w} as session user`, claude: 'claude logged in as session user',
    ghAlt: 'old gh login of the session user', ghAltWeg: (a: string) => `no longer needed (the service pushes and opens the PR); remove it: sudo -u ${a} -i gh auth logout`,
    git: 'git identity of the session user (user.name, user.email)', klon: 'origin of the service repo on GitHub (HTTPS)',
    bereich: 'code/ and export/ belong to the service', codex: 'codex logged in as session user', agy: 'Antigravity login as session user',
    huelleOhneA: 'skipped (session user missing so far)',
    einrichtung: 'Command einrichtung has run for the session user', einrichtungFehlt: 'no (or changed since): stop the service if it runs (systemctl --user stop dirigent), then dirigent einrichtung',
    pruefung: 'Check before handover', pruefungFehlt: 'the service pushes, your repo\'s push hooks do not run then; set pruefung in WORKFLOW.md, e.g. pruefung = "npm test" (docs/referenz.de.md "Prüfung vor der Übernahme")',
    repo: 'Service repo not writable for the session user', repoFehlt: 'target project missing',
    spiegel: 'Mirror for the session user trustworthy', spiegelFehlt: 'not created yet (appears with the first ticket)',
    home: 'Service HOME closed to the session user', homeOffen: (a: string) => `no, ${a} can get in (group, ACL or mode; sudo bin/setup-benutzer.sh ${a} names the cause)`,
    hinweisWerkzeug: 'missing (used in aufbau/testdb_schema; hint only)', offline: (a: string) => `the package store of ${a} may start empty; without --offline in aufbau the first build fills it`,
    bau: (w: string) => `Build tool as session user (${w}, from the lockfile)`,
    bauFehlt: (w: string) => w === 'pnpm' ? 'missing: at start dirigent copies the pnpm from the service PATH; install pnpm for the service, then restart the service'
      : 'missing: at start dirigent copies the npm next to the service\'s node; node with npm (e.g. via nvm) for the service, then restart the service',
    pfade: 'isolation_pfade present for the session user', pfadeFehlen: (p: string[]) => `${p.join(', ')} missing or not a folder, sessions then do not see it (create it, e.g. in einrichtung; enter the real path without symlinks)`,
    nurGefunden: 'found but not run (not in code/ or a system folder; doctor only starts what no session can change)',
    nachAussen: 'leads to a place sessions can change (link out of ~/.local, pnpm store or isolation_pfade), not run; install it again into ~/.local',
    yarn: 'yarn is not provided for the session user yet (install it yourself as the session user into ~/.local/bin)',
    werkzeugNein: 'no: dirigent installieren (guides you through the installation)', loginNein: 'no: dirigent installieren (guides you through the login)', uebersprungen: 'skipped' },
};

const MERGE = {
  de: { was: 'Merge-Modus', veraltet: 'Stand möglicherweise veraltet, git fetch ist gescheitert', ciDa: (b: string, d: string) => `merge = "dirigent", CI auf pull_request: ${d} (origin/${b})`,
    ciUnklar: (b: string) => `CI nicht prüfbar (origin/${b} fehlt oder das Dienst-Repo ist nicht sicher lesbar)`,
    ohneCi: (b: string) => `merge = "dirigent", aber kein Workflow unter .github/workflows auf origin/${b} startet auf pull_request: CI einrichten oder auf der Status-Seite unter „Wo es anhält“ „Ich merge selbst“ wählen`,
    ohneSchutz: (b: string) => `merge = "github" (Standard), aber ${b} hat keinen Branch-Schutz: GitHubs Auto-Merge merged dann ohne Prüfungen. Auf der Status-Seite unter „Wo es anhält“ „Ich merge selbst“ oder „dirigent merged nach grünen Prüfungen“ wählen` },
  en: { was: 'Merge mode', veraltet: 'state may be outdated, git fetch failed', ciDa: (b: string, d: string) => `merge = "dirigent", CI on pull_request: ${d} (origin/${b})`,
    ciUnklar: (b: string) => `CI not checkable (origin/${b} missing or the service repo is not safely readable)`,
    ohneCi: (b: string) => `merge = "dirigent", but no workflow under .github/workflows on origin/${b} runs on pull_request: set up CI or choose “I merge myself” on the status page under “Where it stops”`,
    ohneSchutz: (b: string) => `merge = "github" (default), but ${b} has no branch protection: GitHub's auto-merge then merges without checks. Choose “I merge myself” or “dirigent merges after green checks” on the status page under “Where it stops”` },
};

// [staging] workflow oder umgebung: das Ziel muss es im Repo geben. Die Bauform mit den vier Namen bekommt keine Zeile.
const NACH = {
  de: { was: 'Nach dem Merge', wf: (w: string) => `Workflow ${w}`, um: (u: string) => `Umgebung „${u}“`, da: 'vorhanden', fehlt: (l: string[]) => `fehlt im Ziel-Repo (oder ist ausgeschaltet); vorhanden: ${l.join(', ') || 'nichts'}`,
    actions: 'füllt GitHub Actions: auf der Status-Seite unter „Wo es anhält“ den Workflow wählen (in WORKFLOW.md [staging] workflow statt umgebung)', unklar: (m: string) => `nicht prüfbar (${m}); gh braucht im Ziel-Repo Lesezugriff auf Actions und für eine Umgebung auf Deployments`, unsicher: 'nicht prüfbar (Dienst-Repo fehlt oder ist nicht sicher lesbar)' },
  en: { was: 'After the merge', wf: (w: string) => `workflow ${w}`, um: (u: string) => `environment “${u}”`, da: 'present', fehlt: (l: string[]) => `missing in the target repo (or switched off); present: ${l.join(', ') || 'none'}`,
    actions: 'is filled by GitHub Actions: choose the workflow on the status page under “Where it stops” (in WORKFLOW.md [staging] workflow instead of umgebung)', unklar: (m: string) => `not checkable (${m}); gh needs read access to Actions and, for an environment, to Deployments in the target repo`, unsicher: 'not checkable (service repo missing or not safely readable)' },
};

// merge (Prüfung in doctor): ein Workflow unter .github/workflows/*.yml|*.yaml auf origin/<basis> mit pull_request als Auslöser
// → '2', keiner (auch kein Ordner) → '1', Klon oder origin/<basis> fehlt oder unlesbar → '' (keine Aussage). datei: der gefundene Workflow.
// Gelesen wird derselbe Stand, von dem Tickets starten, nicht der Arbeitsbaum: erst ein Fetch mit Frist; scheitert er, gilt das vorhandene
// origin/<basis> (veraltet). Der Fetch schreibt nur eine eigene Ref, die danach weg ist (--refmap= leer: origin/<basis> bleibt unberührt), sonst
// stritte er mit dem Fetch des laufenden Dienstes um dieselbe Sperre. Alle Dateien aus einem aufgelösten Commit. git ohne Hooks und ohne jede
// Rückfrage (befehl startet in eigener Sitzung ohne Terminal, auch ssh kann nicht fragen); die Anmeldung wie beim Dienst.
// ponytail: Zeilenmuster statt YAML-Parser (on: pull_request, on: [.., pull_request], Schlüssel oder Listeneintrag pull_request[_target]);
// ein Ausdruck wie `github.event_name == 'pull_request'` zählt nicht. Reicht für Hinweise, entscheiden tut der Mensch.
const OHNE_FRAGE = { GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: '', SSH_ASKPASS_REQUIRE: 'never' };
export async function mergeVorschlag(repo: string, basis: string, fristMs = 20_000): Promise<{ wahl: '' | '1' | '2'; datei?: string; veraltet?: true }> {
  if (!existsSync(join(repo, '.git'))) return { wahl: '' }; // kein Klon (fehlt, leer oder abgebrochen)
  const git = (args: string[], frist = 15_000) => befehl('git', [...GIT_SICHER_ARGS, ...args], repo, frist, undefined, OHNE_FRAGE);
  const eigen = `refs/dirigent/doctor/${process.pid}`;
  const alt: { veraltet?: true } = await git(['-c', 'gc.auto=0', 'fetch', '-q', '--no-tags', '--no-recurse-submodules', '--refmap=', 'origin', `+refs/heads/${basis}:${eigen}`], fristMs)
    .then(() => ({}), () => ({ veraltet: true as const }));
  try {
    const sha = (await git(['rev-parse', '--verify', '-q', `${alt.veraltet ? `refs/remotes/origin/${basis}` : eigen}^{commit}`])).trim();
    const pr = /^\s*on:\s*\[[^\]]*\bpull_request(?:_target)?\b|^\s*(?:on:\s*|-\s*)?pull_request(?:_target)?\s*(?::|$)/m;
    for (const pfad of (await git(['ls-tree', '-z', '--name-only', sha, '.github/workflows/'])).split('\0').filter((x) => /\.ya?ml$/.test(x)).sort()) {
      // cat-file statt show: keine textconv-Filter aus der config.
      const text = (await git(['cat-file', 'blob', `${sha}:${pfad}`])).split('\n').map((z) => z.replace(/(^|\s)#.*$/, '')).join('\n');
      if (pr.test(text)) return { wahl: '2', datei: basename(pfad), ...alt };
    }
    return { wahl: '1', ...alt };
  } catch { return { wahl: '' }; } finally { await git(['update-ref', '-d', eigen]).catch(() => {}); }
}

// Ein Prüfergebnis mit stabiler id (der Einrichtungs-Assistent agent-einrichten.ts entscheidet danach, doctor gibt es als Zeile aus).
export type Pruefung = { id: string; gut: boolean | null; was: string; detail: string };
// Werkzeuge des Dienstes je Konfiguration (true = nötig). Für A gelten die nötigen ohne bwrap und systemd-run (beides nutzt nur der Dienst).
export function noetigeWerkzeuge(e?: Einstellungen): Record<string, boolean> {
  const rollen = e ? rollenVon(e) : undefined;
  const alle = new Set<string>(rollen
    ? [rollen.planer.anbieter, rollen.bauer.anbieter, ...(rollen.pruefer ? [rollen.pruefer.anbieter] : []), ...rollen.zweitmeinung.map((p) => p.name)]
    : []);
  // Mit als_benutzer laufen alle Rollen als A (Sessions, Planer, Zweitmeinung, Review): claude/codex/agy braucht dann nur A, nicht der Dienst.
  const dienst = !e?.als_benutzer;
  return { claude: dienst, codex: dienst && alle.has('codex'), agy: dienst && alle.has('agy'), gh: true, git: true, bwrap: true, 'systemd-run': true };
}
// Für A: die Anbieter-Werkzeuge und git; gh nicht (A hat keinen GitHub-Zugang, Push und PR macht der Dienst).
export const werkzeugeFuerA = (e: Einstellungen) => {
  const n = noetigeWerkzeuge({ ...e, als_benutzer: undefined });
  return ['claude', 'codex', 'agy', 'git'].filter((w) => n[w]);
};

const OHNE_PRUEFUNG = new Set(['cd', 'export', 'eval', 'exec', 'test', '[', 'true', 'false', 'echo', 'printf', 'set', 'if', 'then', 'else', 'fi', 'do', 'done', 'for', 'while', 'case', 'esac', '!', '{', '}',
  'command', 'read', 'umask', 'unset', 'source', '.', 'type', 'hash', 'alias', 'wait', 'trap', 'shift', 'exit', 'return', 'local',
  'declare', 'readonly', 'pwd', 'cd', 'ulimit', 'times', 'getopts', 'builtin', 'let', 'until', 'select', 'function', 'time']);
// Programme eines Shell-Befehls (aufbau, testdb_schema): je Teilbefehl (&&, ;, |, Zeilenende) das erste Wort nach VAR=wert.
// Ausgelassen: Inhalte in '…'/"…", der Teilbefehl direkt nach ||, Pfade mit /, $…, Shell-Wörter (OHNE_PRUEFUNG).
// ponytail: Heuristik ohne Shell-Parser (Subshells, Funktionen, Aliase unerkannt); Fehler kostet nur eine Hinweiszeile, nie einen Stopp.
export function werkzeugeAusBefehl(befehl: string): string[] {
  const r = new Set<string>();
  let nachOder = false;
  for (const teil of befehl.replace(/'[^']*'|"(?:\\.|[^"\\])*"/g, "''").split(/(\|\||&&|;|\||\n)/)) {
    if (/^(\|\||&&|;|\||\n)$/.test(teil)) { nachOder = teil === '||'; continue; }
    const w = teil.trim().split(/\s+/).find((x) => !/^[A-Za-z_]\w*=/.test(x)) ?? '';
    if (!nachOder && /^[\w.+-]+$/.test(w) && !OHNE_PRUEFUNG.has(w)) r.add(w);
  }
  return [...r];
}

// Exit 0, wenn das Ziel des gefundenen Programms (alle Links aufgelöst) unter einem erlaubten Ordner liegt. Argumente nach dem Namen: +ordner erlaubt,
// -ordner nicht; der letzte passende gilt. Führt das Programm nicht aus.
const ORT = 'p=$(readlink -f -- "$(command -v "$1")") || exit 1; shift; r=1; for d; do o=$(readlink -f -- "${d#?}") || continue; case "$p" in "$o"|"$o"/*) case "$d" in +*) r=0;; *) r=1;; esac;; esac; done; exit $r';

// Was hier als A startet, läuft außerhalb der Hülle: nur Programme, deren Ziel keine Session beschreiben kann (code/, Systemordner, für die
// Anbieter auch ~/.local ohne den beschreibbaren pnpm-Speicher). Ein Link von ~/.local/bin nach außerhalb zählt als fehlendes Werkzeug.
export const festAufruf = (e: Einstellungen, w: string, ...auch: string[]) => alsA(e, 'sh', ['-c', ORT, 'sh', w, ...['/usr', '/bin', '/opt', bereich(e).code, ...auch].map((d) => `+${d}`),
  ...[join(bereich(e).agent, '.local/share/pnpm'), ...(e.isolation_pfade ?? [])].map((d) => `-${d}`)]);

// Versionen der genutzten Werkzeuge für die Status-Seite, einmal beim Dienststart (main.ts): die des Dienstes direkt, mit als_benutzer dazu die von
// A, nur nach derselben Ortsprüfung wie in doctor. Jede Abfrage hat eine Frist; Fehler ergeben stand = "unbekannt".
// ponytail: gilt bis zum nächsten Start; ein Werkzeug, das erst durch eine geänderte WORKFLOW.md dazukommt, fehlt bis dahin.
export async function werkzeugVersionen(e: Einstellungen, von = {
  dienst: (w: string) => befehl(w, ['--version'], '/', 10_000),
  a: async (w: string) => {
    await laufAlsA(festAufruf(e, w, join(bereich(e).agent, '.local')), 4096, 10_000);
    // timeout als A: ein hängendes Programm von A kann der Dienst nicht selbst beenden.
    return laufAlsA(alsA(e, 'timeout', ['-s', 'KILL', '10', w, '--version']), 65_536, 15_000);
  },
}): Promise<WerkzeugStand[]> {
  const lies = async (w: string, frage: (w: string) => Promise<string>) => bewerte(w, await frage(w).catch(() => ''));
  return Promise.all([
    ...Object.entries(noetigeWerkzeuge(e)).filter(([w, muss]) => muss && WERKZEUGE[w]).map(([w]) => lies(w, von.dienst)),
    ...(e.als_benutzer ? werkzeugeFuerA(e) : []).map(async (w) => ({ ...await lies(w, von.a), session_benutzer: true })),
  ]);
}

// Prüft als A (sudo -n über alsA, dieselbe Umgebung wie zur Laufzeit), ändert nichts. Fehlt der Benutzer oder sudo, sind die übrigen
// Prüfungen sinnlos. Die Ordner code/ und export/ prüft der Dienst selbst (gehören ihm).
export function pruefeSessionBenutzer(e: Einstellungen, sprache: 'de' | 'en', ausfuehren: Ausfuehren = echt, lesen: (b: string, a: string[]) => string = echtLesen): Pruefung[] {
  const t = ALS[sprache];
  const a = e.als_benutzer!;
  const r: Pruefung[] = [];
  const zeile = (id: string, gut: boolean | null, was: string, detail = '') => { r.push({ id, gut, was, detail }); };
  const geht = (b: string, args: string[]) => { try { ausfuehren(b, args); return true; } catch { return false; } };
  const alsAGeht = (b: string, args: string[]) => { const x = alsA(e, b, args); return geht(x.befehl, x.args); };
  if (!geht('id', ['-u', '--', a])) { zeile('benutzer', false, t.da(a), t.setup(a)); return r; }
  zeile('benutzer', true, t.da(a));
  if (!alsAGeht('/usr/bin/true', [])) { zeile('sudo', false, t.sudo, t.setup(a)); return r; }
  zeile('sudo', true, t.sudo);
  const linger = geht('test', ['-e', `/var/lib/systemd/linger/${a}`]);
  zeile('linger', linger, t.linger, linger ? '' : `sudo loginctl enable-linger ${a}`);
  const b = bereich(e);
  const wt = join(b.agent, 'worktrees');
  zeile('worktrees', alsAGeht('test', ['-d', wt]), t.worktrees, wt);
  zeile('bereich', geht('test', ['-d', b.code, '-a', '-O', b.code, '-a', '-d', b.export, '-a', '-O', b.export]), t.bereich, `${b.code}, ${b.export}`);
  zeile('scope', alsAGeht('systemd-run', ['--user', '--scope', '--quiet', '--collect', 'true']), t.scope);
  if (existsSync(nodeVon(e))) zeile('node', alsAGeht(nodeVon(e), ['-e', `process.exit(process.version === ${JSON.stringify(process.version)} ? 0 : 1)`]), t.node, process.version);
  else zeile('node', null, t.node, t.nodeFehlt);
  const noetig = werkzeugeFuerA(e);
  const fest = (w: string, ...auch: string[]) => { const x = festAufruf(e, w, ...auch); return geht(x.befehl, x.args); };
  const lokal = join(b.agent, '.local');
  const gefunden = (w: string) => alsAGeht('sh', ['-c', 'command -v "$1"', 'sh', w]);
  const da = new Set<string>();
  for (const w of noetig) {
    const pfad = gefunden(w);
    if (pfad && fest(w, lokal)) da.add(w);
    zeile(`werkzeug:${w}`, da.has(w), t.werkzeug(w), da.has(w) ? '' : pfad ? t.nachAussen : t.werkzeugNein);
  }
  // Bau-Werkzeug zur Lockdatei des Ziel-Repos als A (legeCodeAb legt npm/npx und pnpm in code/ ab, im PATH von A). yarn stellt dirigent
  // noch nicht bereit: fehlt es, nur Hinweis (–), kein ✗. Vor dem ersten Dienststart fehlt code/ noch: dann wie bei node übersprungen.
  const bau = ([['pnpm-lock.yaml', 'pnpm'], ['package-lock.json', 'npm'], ['yarn.lock', 'yarn']] as const).find(([f]) => existsSync(join(e.repo, f)))?.[1];
  if (bau) {
    const ablage = existsSync(nodeVon(e));
    const ausfuehrbar = ablage && fest(bau);
    const geht = ausfuehrbar && alsAGeht(bau, ['--version']);
    if (!ablage) zeile('bau', null, t.bau(bau), t.nodeFehlt);
    else if (!ausfuehrbar && gefunden(bau)) zeile('bau', null, t.bau(bau), t.nurGefunden);
    else if (geht) zeile('bau', true, t.bau(bau));
    else if (bau === 'yarn') zeile('hinweis-werkzeug:yarn', null, t.bau(bau), t.yarn);
    else zeile('bau', false, t.bau(bau), t.bauFehlt(bau));
  }
  // Programme aus aufbau/testdb_schema (Heuristik): nur Hinweis (–), nie ✗, damit der Assistent nicht daran hängen bleibt.
  for (const w of werkzeugeAusBefehl(`${e.aufbau}\n${e.testdb_schema ?? ''}`).filter((x) => !noetig.includes(x) && x !== bau)) {
    if (!gefunden(w)) zeile(`hinweis-werkzeug:${w}`, null, t.werkzeug(w), t.hinweisWerkzeug);
  }
  if (/(^|\s)--offline(\s|$)/.test(e.aufbau)) zeile('offline', null, t.offline(a));
  // Tatsächlicher Zugriff als A auf das HOME des Dienstes (Gruppe, ACL, Modus): muss scheitern. HOME aus der Benutzerdatenbank
  // (userInfo, wie getent im Setup), nicht aus $HOME. Scheitert schon der Wechsel zu A, steht das oben in der Zeile sudo.
  const home = userInfo().homedir;
  const offen = alsAGeht('sh', ['-c', 'test -x "$1" || test -r "$1"', 'sh', home]);
  zeile('home', !offen, t.home, offen ? t.homeOffen(a) : home);
  // Nur der Status-Befehl, kein Modell-Aufruf.
  const login = (id: string, gut: boolean | null, was: string) => zeile(id, gut, was, gut === null ? t.uebersprungen : gut ? '' : t.loginNein);
  login('login:claude', da.has('claude') ? alsAGeht('claude', ['auth', 'status']) : null, t.claude);
  // A braucht kein gh mehr (Push und PR macht der Dienst). Ein altes gh-Login von A nur als Hinweis: in der Hülle ist es ohnehin unsichtbar.
  if (fest('gh', lokal) && alsAGeht('sh', ['-c', 'command -v gh >/dev/null && gh auth status >/dev/null 2>&1'])) zeile('alt:gh', null, t.ghAlt, t.ghAltWeg(a));
  if (noetig.includes('codex')) login('login:codex', da.has('codex') ? alsAGeht('codex', ['login', 'status']) : null, t.codex);
  // agy als A: dieselbe Hülle wie bei der Anmeldung (agyAlsA), damit die Prüfung dieselbe Datei in ~/.gemini von A sieht wie das Review.
  if (noetig.includes('agy')) {
    const geprueft = da.has('agy') ? (() => { try { const x = agyAlsA(e, ['login', '--status']); return geht(x.befehl, x.args); } catch { return false; } })() : null;
    login('login:agy', geprueft, t.agy);
  }
  const identitaet = alsAGeht('sh', ['-c', 'git config user.name >/dev/null && git config user.email >/dev/null']);
  zeile('git', identitaet, t.git, identitaet ? '' : t.setup(a)); // setup-benutzer.sh legt sie fest
  try { zeile('klon', true, t.klon, httpsUrl(lesen('git', ['-C', e.repo, 'config', '--get', 'remote.origin.url']), sprache)); } catch (err) { zeile('klon', false, t.klon, (err as Error).message.split('\n')[0]); }
  return r;
}

export async function doctor(
  pfad: string,
  // sprache: vom Installer (gewählte Sprache); sonst aus WORKFLOW.md (auch einer abgelehnten) bzw. LANG.
  o: { ausfuehren?: Ausfuehren; lesen?: (b: string, a: string[]) => string; holen?: typeof fetch; gh?: Gh; env?: NodeJS.ProcessEnv; node?: string; selbstpruefung?: boolean; mitBwrapProbe?: boolean; sysctl?: () => string | null; sprache?: 'de' | 'en'; hostRamGb?: () => number } = {},
) {
  const { ausfuehren = echt, lesen = echtLesen, env = process.env, node = process.versions.node, selbstpruefung = false, mitBwrapProbe = true, sysctl = echtSysctl } = o;
  let e: Einstellungen | undefined;
  let konfigFehler = '';
  try { e = ladeWorkflow(pfad).e; } catch (err) { konfigFehler = (err as Error).message; }
  const sprache = o.sprache ?? e?.sprache ?? spracheDerWorkflow(pfad) ?? (/^de/i.test(env.LANG ?? '') ? 'de' : 'en');
  let ohneA = false; // Session-Benutzer oder seine sudo-Regel fehlt noch: bwrap-Probe als A übersprungen
  const t = TEXT[sprache];
  const zeilen: string[] = [];
  let ok = true;
  const zeile = (gut: boolean | null, was: string, detail = '') => {
    if (gut === false) ok = false;
    zeilen.push(`${gut === null ? '–' : gut ? '✓' : '✗'} ${was}${detail ? `: ${detail}` : ''}`);
  };

  // ✓ mit Version. Neuer als getestet ist kein Mangel; nicht lesbar ⚠; unter dem Minimum ✗, bei claude nur ⚠ (es läuft, nur der Hook sperrt
  // bei eigenem Fehler nicht).
  const mitVersion = (was: string, w: string, frage: () => string) => {
    let aus = '';
    try { aus = frage(); } catch { /* → unbekannt */ }
    const v = bewerte(w, aus);
    if (v.stand === 'unbekannt') zeilen.push(`⚠ ${was}: ${t.versionUnlesbar}`);
    else if (v.stand === 'zu_alt' && w !== 'claude') zeile(false, was, t.versionZuAlt(v));
    else zeile(true, was, t.getestet(v));
    if (v.stand === 'zu_alt' && w === 'claude') zeilen.push(`⚠ Claude Code: ${ALS[sprache].hookAlt(v.version!)}`);
  };

  const [haupt, neben] = node.split('.').map(Number);
  zeile(haupt > 22 || (haupt === 22 && neben >= 18), t.node, `${node} (>= 22.18)`);
  zeile(!!e, t.konfig, e ? pfad : konfigFehler);

  const rollen = e ? rollenVon(e) : undefined;
  const noetig = noetigeWerkzeuge(e);
  const fuerA = e?.als_benutzer ? werkzeugeFuerA(e) : [];
  for (const [w, muss] of Object.entries(noetig)) {
    let da = true;
    try { ausfuehren('sh', ['-c', 'command -v "$1"', 'sh', w]); } catch { da = false; }
    if (da && muss && !selbstpruefung && WERKZEUGE[w]) { mitVersion(`${t.werkzeug} ${w}`, w, () => lesen(w, ['--version'])); continue; }
    const holen = PAKETE[w] ? `sudo apt install ${PAKETE[w]} ${t.paketHinweis}` : w === 'claude' ? 'curl -fsSL https://claude.ai/install.sh | bash' : w === 'codex' ? 'npm install -g @openai/codex' : t.agyFehlt;
    zeile(da || (muss ? false : null), `${t.werkzeug} ${w}`, da ? '' : muss ? `${t.fehlt}: ${holen}` : fuerA.includes(w) ? t.beimSession : t.unnoetig);
  }
  // min_ram_gb ist freier RAM vor jedem Start: über dem RAM des Rechners startet nie etwas, und sonst sähe alles grün aus.
  if (e && !selbstpruefung) try {
    const h = (o.hostRamGb ?? (() => liesHost().hostRamGb))();
    if (h <= e.min_ram_gb) zeile(false, t.ram, t.ramZuKlein(h.toFixed(1), e.min_ram_gb));
  } catch { /* /proc/meminfo nicht lesbar: keine Aussage */ }
  if (selbstpruefung) {
    zeile(null, t.lokal, t.selbstpruefungSkip);
    zeile(null, t.gh, t.selbstpruefungSkip);
    if (e?.tracker.typ === 'github') zeile(null, t.ghRepo, t.selbstpruefungSkip);
    else { zeile(null, t.token, t.selbstpruefungSkip); zeile(null, t.yt, t.selbstpruefungSkip); }
    if (e?.benachrichtigung?.webhook_token_env) {
      zeile(null, t.webhook, t.selbstpruefungSkip);
    }
    // Unter --selbstpruefung nur die Werkzeuge des Dienstes, nichts als A.
    if (e?.als_benutzer) zeile(null, ALS[sprache].titel, t.selbstpruefungSkip);
  } else {
    if (rollen) {
      const lokalRollen = [
        ...(rollen.planer.anbieter === 'lokal' && rollen.planer.url ? [{ url: rollen.planer.url, api_key_env: rollen.planer.api_key_env }] : []),
        ...(rollen.pruefer?.anbieter === 'lokal' && rollen.pruefer.url ? [{ url: rollen.pruefer.url, api_key_env: rollen.pruefer.api_key_env }] : []),
        ...rollen.zweitmeinung.filter((p) => p.name === 'lokal' && p.url).map((p) => ({ url: p.url!, api_key_env: p.api_key_env })),
      ];
      const gepruefteKeys = new Set<string>();
      const gepruefteUrls = new Set<string>();
      for (const lr of lokalRollen) {
        if (lr.api_key_env && !gepruefteKeys.has(lr.api_key_env)) {
          gepruefteKeys.add(lr.api_key_env);
          const da = !!env[lr.api_key_env];
          zeile(da, lr.api_key_env, da ? t.gesetzt : t.fehlt);
        }
        const key = `${lr.url}\0${lr.api_key_env ?? ''}`;
        if (!gepruefteUrls.has(key)) {
          gepruefteUrls.add(key);
          const probe = await pruefeLokalEndpunkt(lr.url, lr.api_key_env, env, o.holen);
          zeile(probe.ok, t.lokal, probe.ok ? lr.url : `${lr.url}: ${probe.fehler ?? 'Fehler'}`);
        }
      }
    }
    let gh = true;
    try { ausfuehren('gh', ['auth', 'status']); } catch { gh = false; }
    zeile(gh, t.gh, gh ? '' : t.ghNein);
    // HTTPS-origin auf GitHub: git des Dienstes (und ohne als_benutzer die Session) pusht über den credential helper von gh.
    let origin = '';
    try { if (e) origin = lesen('git', ['-C', e.repo, 'config', '--get', 'remote.origin.url']); } catch { /* kein origin: keine Zeile */ }
    if (/^https:\/\/github\.com\//i.test(origin)) {
      let helfer = '';
      try { helfer = lesen('git', ['config', '--global', '--get-all', 'credential.https://github.com.helper']); } catch { /* keiner gesetzt */ }
      // Nur Hinweis (–), nie ✗: ein anderer funktionierender credential helper soll eine laufende Installation nicht rot machen.
      // Verbindlich eingerichtet wird der gh-Helper in Schritt 2 von `dirigent installieren`.
      const da = helfer.includes('gh auth git-credential');
      zeile(da || null, t.helfer, da ? '' : t.helferFehlt);
    }

    // Nur ob gesetzt, nie der Wert. Bei GitHub nicht nötig (Zugriff über gh des Dienstes).
    const token = !!env.YOUTRACK_TOKEN;
    if (e?.tracker.typ !== 'github') zeile(token, t.token, token ? t.gesetzt : t.fehlt);
    if (e?.tracker.typ === 'datei') zeile(false, t.yt, t.datei);
    else if (e?.tracker.typ === 'github') {
      try {
        // Nur hier geladen: ein YouTrack-doctor lädt den GitHub-Adapter nie.
        const { githubTracker, pruefeRepoBindung } = await import('./tracker-github.ts');
        pruefeRepoBindung(e.tracker, e.worktrees);
        await githubTracker(e.tracker, e.worktrees, { gh: o.gh }).pruefe(sprache);
        zeile(true, t.ghRepo, e.tracker.repo);
      } catch (err) { zeile(false, t.ghRepo, (err as { keinPush?: boolean }).keinPush && e.tracker.typ === 'github' ? t.ghKeinPush(e.tracker.repo) : (err as Error).message.split('\n')[0]); }
    }
    else if (e && token && e.tracker.typ === 'youtrack') {
      const yt = youtrack(e.tracker, o.holen);
      let erreichbar = true;
      try { await yt.pruefe(); zeile(true, t.yt, e.tracker.url); } catch (err) { erreichbar = false; zeile(false, t.yt, (err as Error).message.split('\n')[0]); }
      // Optional: fehlt das Feld, ist das kein Fehler (–), dirigent spiegelt dann nicht.
      const feld = e.tracker.phase_feld ?? 'Phase';
      if (!feld) zeile(null, t.phase, t.aus);
      else if (erreichbar) { const da = await yt.phaseFeldDa(); zeile(da || null, t.phase, da ? feld : t.phaseFehlt); }
      else zeile(null, t.phase, t.uebersprungen);
      // Exakt wie der Dienst (dirigent.ts botKommentar): nur Kommentare dieser Logins gelten als eigene.
      if (erreichbar) {
        const ich = await yt.ich();
        const da = e.tracker.bot_logins.includes(ich);
        zeile(ich ? da : null, t.bot, !ich ? t.botUnklar : da ? ich : t.botFehlt(ich, e.tracker.bot_logins));
      }
    } else zeile(null, t.yt, t.uebersprungen);

    // Mit als_benutzer erst nach der Prüfung des Dienst-Repos (unten): der Fetch folgt dessen config.
    const ciZeile = async (sicher: boolean) => {
      if (!e || e.tracker.typ === 'datei' || e.merge !== 'dirigent') return;
      const M = MERGE[sprache];
      const b = basisZweig(e);
      const v = sicher ? await mergeVorschlag(e.repo, b) : { wahl: '' as const };
      zeile(v.wahl === '' ? null : v.wahl === '2', M.was, `${v.wahl === '' ? M.ciUnklar(b) : v.wahl === '1' ? M.ohneCi(b) : M.ciDa(b, v.datei!)}${v.veraltet ? ` (${M.veraltet})` : ''}`);
    };
    // Wie ciZeile erst nach der Prüfung des Dienst-Repos: gh liest dessen config (Repo aus origin).
    const deployZeile = async (sicher: boolean) => {
      const { aktiv, workflow, umgebung } = e?.staging ?? {};
      if (!e || !aktiv || (workflow ?? umgebung) === undefined) return;
      const N = NACH[sprache];
      const ziel = workflow !== undefined ? N.wf(workflow) : N.um(umgebung!);
      if (!sicher) return zeile(null, N.was, `${ziel} ${N.unsicher}`);
      let z: Awaited<ReturnType<typeof deployZiele>>;
      try { z = await deployZiele(o.gh ?? ghIn(e.repo)); } catch (err) { return zeile(null, N.was, `${ziel} ${N.unklar((err as Error).message.split('\n')[0].slice(0, 200))}`); }
      const u = z.umgebungen.find((x) => x.name === umgebung);
      const da = workflow !== undefined ? z.workflows.includes(workflow) : !!u;
      zeile(da && !u?.actions, N.was, `${ziel} ${!da ? N.fehlt(workflow !== undefined ? z.workflows : z.umgebungen.map((x) => x.name)) : u?.actions ? N.actions : N.da}`);
    };
    // Merge-Modus (nicht beim Datei-Tracker): "dirigent" ohne PR-Workflow auf origin/<basis> → ✗. "github" (auch Schlüssel fehlt) → ⚠ nur, wenn GitHub den Branch-Schutz
    // der Basis mit 403/404 verweigert (Gratis-Tarif bzw. keiner eingerichtet); Netz- oder gh-Fehler und Nicht-GitHub-origin → keine Aussage.
    if (e && e.tracker.typ !== 'datei') {
      if (!e.als_benutzer) { await ciZeile(true); await deployZeile(true); }
      const repo = e.tracker.typ === 'github' ? e.tracker.repo : /github\.com[/:]([\w.-]+\/[\w.-]+?)(?:\.git)?$/i.exec(origin)?.[1];
      if ((e.merge ?? 'github') === 'github' && repo) {
        try { ausfuehren('gh', ['api', `repos/${repo}/branches/${basisZweig(e)}/protection`, '--silent']); } catch (err) {
          if (/\(HTTP 40[34]\)/.test((err as Error).message)) zeilen.push(`⚠ ${MERGE[sprache].was}: ${MERGE[sprache].ohneSchutz(basisZweig(e))}`);
        }
      }
    }

    if (e?.benachrichtigung?.webhook_token_env) {
      const envName = e.benachrichtigung.webhook_token_env;
      const da = !!env[envName]?.trim();
      zeile(da, t.webhook, `${envName} (${da ? t.gesetzt : t.fehlt})`);
    }
    // testdb startet der Dienst selbst (testdb.ts): Docker-Daemon und Compose-Plugin für diesen Benutzer, origin/<basis> im Dienst-Repo.
    // Zur Laufzeit prüft testdb.ts die Basis nach jedem Fetch erneut (Fehler geht als DIRIGENT_TESTDB_FEHLER an die Session).
    if (e?.testdb) {
      const geht = (b: string, a: string[]) => { try { ausfuehren(b, a); return true; } catch { return false; } };
      zeile(geht('docker', ['info']), t.docker);
      zeile(geht('docker', ['compose', 'version']), t.compose);
      const basis = `origin/${basisZweig(e)}`;
      zeile(geht('git', ['-C', e.repo, 'rev-parse', '--verify', '-q', `refs/remotes/${basis}`]), t.basis, basis);
    }
    // Prüfer-Anmeldung (ohne als_benutzer): die Prüfer laufen in der Hülle mit eigenem Heim (pruefer.ts prueferHeim), nicht mit den Logins
    // des Benutzers. Mit als_benutzer prüft der A-Teil die Logins von A.
    if (e && rollen && !e.als_benutzer) {
      const heim = prueferHeim(env);
      const marke: Record<string, string> = { codex: '.codex/auth.json', claude: '.claude/.credentials.json' };
      const konfiguriert = new Set([...(rollen.pruefer ? [rollen.pruefer.anbieter] : []), ...rollen.zweitmeinung.map((p) => p.name)]);
      for (const n of Object.keys(marke).filter((x) => konfiguriert.has(x as never))) {
        const da = existsSync(join(heim, marke[n]));
        zeile(da, t.prueferLogin(n), da ? heim : t.prueferLoginFehlt(n));
      }
      // agy speichert die Anmeldung unter einem eigenen Dateinamen; gefragt wird agy selbst, in derselben Hülle wie im Betrieb.
      // Die Update-Selbstprüfung (läuft selbst in bwrap) erreicht diesen Zweig nicht: er liegt im else von `if (selbstpruefung)`.
      if (konfiguriert.has('agy')) {
        let da = true;
        try { ausfuehren('bwrap', [...prueferBwrapArgs({ home: userInfo().homedir, uid: process.getuid?.(), cwd: heim, anbieter: 'agy', heim, env }), '--', 'agy', 'login', '--status']); } catch { da = false; }
        zeile(da, t.prueferLogin('agy'), da ? heim : t.prueferLoginFehlt('agy'));
      }
    }
    // Ohne als_benutzer nur ein Hinweis (⚠, kein Fehler); mit: Prüfungen als A.
    if (e?.als_benutzer) {
      const sb = pruefeSessionBenutzer(e, sprache, ausfuehren, lesen);
      ohneA = sb.some((p) => (p.id === 'benutzer' || p.id === 'sudo') && p.gut === false);
      for (const p of sb) {
        const w = /^werkzeug:(.+)/.exec(p.id)?.[1];
        // gut heißt: liegt dort, wo keine Session es ändern kann; nur dann starten.
        if (w && p.gut && WERKZEUGE[w]) { const x = alsA(e, w, ['--version']); mitVersion(p.was, w, () => lesen(x.befehl, x.args)); } else zeile(p.gut, p.was, p.detail);
      }
      // Hier statt in pruefeSessionBenutzer: Schritt 4 des Installers bliebe sonst daran hängen, die einrichtung läuft erst in Schritt 5.
      if (e.einrichtung) { const offen = einrichtungOffen(e); zeile(!offen, ALS[sprache].einrichtung, offen ? ALS[sprache].einrichtungFehlt : ''); }
      if (!e.pruefung) zeilen.push(`⚠ ${ALS[sprache].pruefung}: ${ALS[sprache].pruefungFehlt}`);
      // Die Hülle bindet einen fehlenden Ordner still nicht ein (--bind-try). Ebenfalls erst hier: einrichtung legt ihn womöglich an.
      if (e.isolation_pfade?.length) {
        const fehlen = ohneA ? [] : e.isolation_pfade.filter((p) => { const x = alsA(e, '/usr/bin/test', ['-d', p]); try { ausfuehren(x.befehl, x.args); return false; } catch { return true; } });
        zeile(ohneA ? null : !fehlen.length, ALS[sprache].pfade, ohneA ? ALS[sprache].huelleOhneA : fehlen.length ? ALS[sprache].pfadeFehlen(fehlen) : e.isolation_pfade.join(', '));
      }
      // Spiegel mit derselben Vertrauensprüfung wie vor jedem git-Zugriff (pruefeSpiegel: Besitzer, Modus, Symlink, ACL, auch der Vorfahren);
      // fehlt er noch (vor dem ersten Ticket), nur „–“. Hier statt in pruefeSessionBenutzer: pruefeSpiegel ist async, der Assistent prüft synchron.
      const s = bereich(e).spiegel;
      try { await pruefeSpiegel(s, sprache); const da = !!lstatSync(s, { throwIfNoEntry: false }); zeile(da || null, ALS[sprache].spiegel, da ? s : ALS[sprache].spiegelFehlt); }
      catch (err) { zeile(false, ALS[sprache].spiegel, (err as Error).message); }
      // Dienst-Repo mit derselben Prüfung wie vor jedem Start (dienst-repo.ts). Fehlt der Benutzer oder das Repo, steht das schon oben: nur „–“.
      let repoSicher = false;
      if (ohneA) zeile(null, ALS[sprache].repo, ALS[sprache].huelleOhneA);
      else if (!existsSync(e.repo)) zeile(null, ALS[sprache].repo, ALS[sprache].repoFehlt);
      else {
        const grund = await pruefeDienstRepo(e, sprache, { stoppe: async () => '', lauf: async (a) => {
          // echt wirft mit der letzten stderr-Zeile als Meldung und dem Original als cause; ohne stderr das Original selbst.
          try { ausfuehren(a.befehl, a.args); return Buffer.alloc(0); } catch (err) {
            const x = err as Error & { status?: number; stderr?: unknown; cause?: { status?: number } };
            throw Object.assign(new Error(x.message), { code: x.status ?? x.cause?.status, fehler: x.cause ? x.message : String(x.stderr ?? '') });
          }
        } });
        zeile(!grund, ALS[sprache].repo, grund ?? e.repo);
        repoSicher = !grund;
      }
      await ciZeile(repoSicher);
      await deployZeile(repoSicher);
    } else if (e?.tracker.typ === 'youtrack') zeilen.push(`⚠ ${ALS[sprache].titel}: ${ALS[sprache].ohne}`);
  }
  if (e?.benachrichtigung?.desktop) {
    let notifyDa = true;
    try { ausfuehren('sh', ['-c', 'command -v "$1"', 'sh', 'notify-send']); } catch { notifyDa = false; }
    zeile(notifyDa, t.desktop, notifyDa ? 'notify-send' : `notify-send ${t.fehlt}`);
  }

  // Nie ✗: der Dienst legt den Schlüssel beim Start selbst an. Nur ob er da ist, nie der Wert.
  if (e) { const da = !!liesSchluessel(schluesselPfad(e.worktrees)); zeile(da || null, t.schluessel, da ? t.vorhanden : t.schluesselFehlt); }

  // Dieselbe Probe wie beim Dienststart, in der konfigurierten Hülle (isolation).
  // Bei als_benutzer liefe sie als A (mit code/aktuell, nicht dem Prüfling): unter --selbstpruefung übersprungen. Fehlt A, scheitert schon alsA.
  if (selbstpruefung && (!mitBwrapProbe || e?.als_benutzer)) zeile(null, t.huelle, t.selbstpruefungSkip);
  // Ohne A (oder ohne seine sudo-Regel) nur „–“: doctor ist durch die Zeile benutzer/sudo ohnehin rot.
  else if (ohneA) zeile(null, t.huelle, ALS[sprache].huelleOhneA);
  else if (e) {
    let grund: string | null;
    try { grund = pruefeDockerSperre(ausfuehren, e); } catch (err) { grund = (err as Error).message.split('\n')[0]; }
    // AppArmor: zuerst Ursache und Befehl, der Rohfehler (letzte stderr-Zeile von bwrap, nicht der sudo/env-Präfix) gekürzt danach.
    // Kopplung: die Regex hängt am Meldungsformat von pruefeDockerSperre (lauf.ts, Kern, bewusst unverändert); doctor.test.ts
    // „pruefeDockerSperre: Meldungsformat festgenagelt“ scheitert, wenn sich dieser Text ändert. Ohne Treffer bleibt der ganze Grund stehen.
    if (grund && apparmorSperre(grund, sysctl())) grund = `${t.apparmor} (${t.fehlerText}: ${(/scheitert \((.*)\)\. bwrap installiert/.exec(grund)?.[1] ?? grund).slice(0, 120)})`;
    zeile(!grund, t.huelle, grund ?? e.isolation);
  } else zeile(null, t.huelle, t.uebersprungen);

  zeilen.push(ok ? t.ok : t.nichtOk);
  return { ok, zeilen };
}
