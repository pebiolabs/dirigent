// Boot-Imports strikt auf node:* und ./update-bootstrap.ts beschränkt (kein smol-toml),
// damit eine unterbrochene Update-Transaktion auch ohne node_modules wiederhergestellt wird.
import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import { homedir } from 'node:os';
import { join, dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { setTimeout as warte } from 'node:timers/promises';
import type { UpdatePruefung } from './config.ts';
import type { KandidatFreigabe } from './update.ts';
import type { WerkzeugStand } from './werkzeuge.ts';
import {
  bereinigeUpdateFehler,
  gitRoh,
  ladeUpdateStand,
  liesWorktreesAusWorkflowBootstrap,
  speichereUpdateStand,
  stelleUnterbrocheneTransaktionWiederHer,
  type UpdateStand,
} from './update-bootstrap.ts';

const DIRIGENT_DIR = dirname(dirname(fileURLToPath(import.meta.url)));
const log = (s: string) => console.log(`${new Date().toISOString()} ${s}`);
const stirb = (s: string): never => { console.error(s); process.exit(1); };

// `node src/main.ts --help`: Unterbefehle zeigen, Dienst startet nicht.
if (['--help', '-h', 'help'].includes(process.argv[2])) {
  console.log((await import('./hilfe.ts')).hilfe());
  process.exit(0);
}
// `node src/main.ts doctor [--selbstpruefung] [WORKFLOW.md]`: nur prüfen, Dienst startet nicht.
if (process.argv[2] === 'doctor') {
  const { doctor } = await import('./doctor.ts');
  const args = process.argv.slice(3);
  const selbstpruefung = args.includes('--selbstpruefung');
  const ohneBwrapProbe = selbstpruefung && args.includes('--ohne-bwrap-probe');
  const pfad = args.find((a) => !a.startsWith('-')) ?? fileURLToPath(new URL('../WORKFLOW.md', import.meta.url));
  const r = await doctor(pfad, { selbstpruefung, mitBwrapProbe: !ohneBwrapProbe });
  console.log(r.zeilen.join('\n'));
  process.exit(r.ok ? 0 : 1);
}
// `node src/main.ts pruefer-login <codex|claude|agy>`: Anmeldung der Prüfer im eigenen Prüfer-Heim, Dienst startet nicht.
if (process.argv[2] === 'pruefer-login') {
  process.exit((await import('./pruefer-login.ts')).prueferLoginCli(process.argv.slice(3)));
}
// `node src/main.ts anmelden <ziel> [WORKFLOW.md] [--fenster]`: vorhandene Anmeldung im Terminal erneuern, Dienst startet nicht.
if (process.argv[2] === 'anmelden') {
  const { anmeldenCli } = await import('./anmelden-cli.ts');
  process.exit(await anmeldenCli(process.argv.slice(3), { standardWorkflow: fileURLToPath(new URL('../WORKFLOW.md', import.meta.url)) }));
}
if (process.argv[2] === 'eval') {
  const { evalCli } = await import('./eval.ts');
  const code = await evalCli(process.argv.slice(3), {
    standardWorkflow: fileURLToPath(new URL('../WORKFLOW.md', import.meta.url)),
  });
  process.exit(code);
}
// `node src/main.ts init [ziel] [--sprache de|en] [--antworten datei.json] [--force]`: Einrichtungsassistent, Dienst startet nicht.
if (process.argv[2] === 'init') {
  const { initCli } = await import('./init.ts');
  const code = await initCli(process.argv.slice(3), {
    dirigentDir: DIRIGENT_DIR,
    standardZiel: fileURLToPath(new URL('../WORKFLOW.md', import.meta.url)),
  });
  process.exit(code);
}
// `node src/main.ts installieren [--sprache de|en] [--antworten datei.json] [--force]`: Befehl, Unit, Token-Datei, dann init/doctor; Dienst startet nicht.
if (process.argv[2] === 'installieren') {
  const { installierenCli } = await import('./installieren.ts');
  process.exit(await installierenCli(process.argv.slice(3), { dirigentDir: DIRIGENT_DIR }));
}
// `node src/main.ts einrichtung [WORKFLOW.md]`: Befehl `einrichtung` als Session-Benutzer ausführen (nur bei gestopptem Dienst), Dienst startet nicht.
if (process.argv[2] === 'einrichtung') {
  const { einrichtungCli } = await import('./einrichtung.ts');
  process.exit(await einrichtungCli(process.argv.slice(3), { standardWorkflow: fileURLToPath(new URL('../WORKFLOW.md', import.meta.url)) }));
}
// `node src/main.ts schluessel-link [WORKFLOW.md] [--neu]`: Link mit Schlüssel für die Schreib-API der Status-Seite, Dienst startet nicht.
if (process.argv[2] === 'schluessel-link') {
  const { schluesselLinkCli } = await import('./schluessel.ts');
  process.exit(schluesselLinkCli(process.argv.slice(3), { standardWorkflow: fileURLToPath(new URL('../WORKFLOW.md', import.meta.url)) }));
}
// `node src/main.ts oeffnen [WORKFLOW.md]`: Status-Seite im Standardbrowser öffnen (Startsymbol), Dienst startet nicht.
if (process.argv[2] === 'oeffnen') {
  const { oeffnenCli } = await import('./oeffnen.ts');
  process.exit(await oeffnenCli(process.argv.slice(3), { standardWorkflow: fileURLToPath(new URL('../WORKFLOW.md', import.meta.url)) }));
}
// `node src/main.ts waechter [WORKFLOW.md]`: Auftragstext für eine geplante Claude-Aufgabe ausgeben, Dienst startet nicht.
if (process.argv[2] === 'waechter') {
  const { waechterCli } = await import('./waechter.ts');
  process.exit(waechterCli(process.argv.slice(3), { standardWorkflow: fileURLToPath(new URL('../WORKFLOW.md', import.meta.url)) }));
}
// `node src/main.ts stoppe-scopes [WORKFLOW.md]`: zweite ExecStopPost-Zeile; stoppt die dirigent-*-Scopes des Session-Benutzers (als_benutzer),
// ohne ihn nichts. Nur node:*-Importe (läuft auch vor einer Update-Recovery ohne node_modules).
if (process.argv[2] === 'stoppe-scopes') {
  const { stoppeScopesCli } = await import('./stoppe-scopes.ts');
  process.exit(stoppeScopesCli(process.argv[3] ?? fileURLToPath(new URL('../WORKFLOW.md', import.meta.url))));
}
if (process.argv[2] === 'update') {
  // Nach einem Abbruch mitten im Einspielen fehlen die Pakete; zurückgerollt wird beim Dienststart (unten).
  if (!existsSync(join(DIRIGENT_DIR, 'node_modules', 'smol-toml', 'package.json'))) {
    stirb('Pakete fehlen in node_modules. Nach einem abgebrochenen Update den Dienst starten, er stellt den alten Stand wieder her: systemctl --user start dirigent. Sonst: pnpm install --frozen-lockfile');
  }
  const { updateCli } = await import('./update.ts');
  const code = await updateCli(process.argv.slice(3), {
    standardWorkflow: fileURLToPath(new URL('../WORKFLOW.md', import.meta.url)),
    dirigentDir: DIRIGENT_DIR,
  });
  process.exit(code);
}
// Alles andere ist ein WORKFLOW-Pfad. Gibt es ihn nicht (etwa ein vertippter Befehl), Hilfe statt „YOUTRACK_TOKEN fehlt“. Ohne Argument startet
// der Dienst wie immer mit WORKFLOW.md im dirigent-Ordner.
if (process.argv[2] !== undefined && process.argv[2] !== 'demo' && !existsSync(process.argv[2])) {
  const { hilfe, pfadFehlt } = await import('./hilfe.ts');
  stirb(`${pfadFehlt(process.argv[2])}\n\n${hilfe()}`);
}
// `node src/main.ts demo …` (src/demo.ts): hier nur den Demo-Ordner und damit die Demo-WORKFLOW bestimmen (nur node:*).
const demoArgs = process.argv[2] === 'demo' ? process.argv.slice(3) : null;
const demoOrdner = demoArgs && (() => {
  const wert = parseArgs({ args: demoArgs, options: { ordner: { type: 'string' } }, strict: false, allowPositionals: true }).values.ordner;
  const xdg = process.env.XDG_STATE_HOME;
  return resolve(typeof wert === 'string' ? wert : join(xdg && isAbsolute(xdg) ? xdg : join(homedir(), '.local', 'state'), 'dirigent-demo'));
})();
const workflow = demoOrdner ? join(demoOrdner, 'WORKFLOW.md') : process.argv[2] ?? fileURLToPath(new URL('../WORKFLOW.md', import.meta.url));
// Abgebrochene Update-Transaktion vom Vorlauf VOR allen externen Imports (smol-toml) bereinigen,
// damit der Rollback auch bei verschobenem/fehlendem node_modules greift (fail-closed).
// Die Demo überspringt die Recovery (hier und unten): Sie wendet nie ein Update an, und ein Rollback träfe das mit dem
// echten Dienst geteilte dirigent-Verzeichnis, noch bevor der Ordner als Demo-Anlage geprüft und gesperrt ist.
const bootstrapWorktrees = demoArgs ? null : liesWorktreesAusWorkflowBootstrap(workflow);
if (bootstrapWorktrees) {
  const wiederherstellung = await stelleUnterbrocheneTransaktionWiederHer({ dirigentDir: DIRIGENT_DIR, worktrees: bootstrapWorktrees });
  if (wiederherstellung.gefunden) {
    if (!wiederherstellung.vollstaendig) stirb(`Unterbrochenes Update konnte nicht zurückgerollt werden: ${wiederherstellung.fehler ?? 'unbekannt'}`);
    log('Unterbrochenes Update vom vorherigen Lauf wurde sauber zurückgerollt.');
  }
}
// tracker.typ = "github" braucht kein YOUTRACK_TOKEN. Hier nur grob am Text (vor smol-toml, Boot-Regel), bewusst großzügig: kommt
// „github“ irgendwo vor, prüft erst die genaue Prüfung nach ladeWorkflow (bei YouTrack dann dieselbe Meldung, nur später).
const vielleichtGithub = (() => { try { return /github/i.test(readFileSync(workflow, 'utf8')); } catch { return false; } })();
const OHNE_YT_TOKEN = 'YOUTRACK_TOKEN fehlt in der Umgebung (siehe ~/.config/dirigent/env).';
if (!demoArgs && !vielleichtGithub && !process.env.YOUTRACK_TOKEN) stirb(OHNE_YT_TOKEN);
// Demo: Anlage bzw. `demo ok` vor ladeWorkflow; eine Zahl ist der Exit-Code.
const demo = demoArgs && await (await import('./demo.ts')).demoCli(demoArgs, { ordner: demoOrdner!, dirigentDir: DIRIGENT_DIR });
if (typeof demo === 'number') process.exit(demo);

const [
  { anmeldungen },
  { sperreZustand },
  { gesperrteWorkflowEnvs, ladeWorkflow },
  { belegteScopes, dirigent },
  { kapazitaetsVorschlag, liesBereiche, liesEinstellungen, speichereEinstellungen },
  { pruefeDockerSperre },
  { modellAngebot },
  { APP_CSS, APP_JS, APP_SYMBOL, OBERFLAECHE_CSP, oberflaecheHtml },
  { befehl, merkeTokenNamen },
  { schluesselBeimStart },
  { httpHandler, standJson, UpdateKonfliktFehler },
  { deployZiele, ghIn },
  { behaltenNachSuche, pruefeKandidat, pruefeUpdate, uebernehmeUpdateAuftrag, updateOptionenVon, updateStandBeimStart, wendeUpdateAn },
  { werkzeugUpdate },
  { youtrack },
] = await Promise.all([
  import('./anmeldung.ts'),
  import('./arbeitsplatz.ts'),
  import('./config.ts'),
  import('./dirigent.ts'),
  import('./einstellungen.ts'),
  import('./lauf.ts'),
  import('./modelle.ts'),
  import('./oberflaeche.ts'),
  import('./prozess.ts'),
  import('./schluessel.ts'),
  import('./status.ts'),
  import('./staging.ts'),
  import('./update.ts'),
  import('./werkzeug-update.ts'),
  import('./youtrack.ts'),
]);

// Tracker, repo, worktrees sowie Port, Sprache und Zeitzone der Status-Seite gelten ab Start; Änderungen brauchen einen Neustart.
const initial = ladeWorkflow(workflow);
const start = initial.e;
// Datei-Tracker gibt es in v0.3 nur für die Demo, der normale Dienst nimmt YouTrack oder GitHub (die Demo nimmt unten den Datei-Tracker).
const tracker = demo ? null : start.tracker.typ === 'youtrack' || start.tracker.typ === 'github' ? start.tracker : stirb(`WORKFLOW.md: tracker.typ = "${start.tracker.typ}" gibt es nur für die Demo, nicht im normalen Dienststart.`);
if (tracker?.typ === 'youtrack' && !process.env.YOUTRACK_TOKEN) stirb(OHNE_YT_TOKEN);
merkeTokenNamen(gesperrteWorkflowEnvs(start));
if (!demo && start.worktrees !== bootstrapWorktrees) {
  const wiederherstellung = await stelleUnterbrocheneTransaktionWiederHer({ dirigentDir: DIRIGENT_DIR, worktrees: start.worktrees });
  if (wiederherstellung.gefunden) {
    if (!wiederherstellung.vollstaendig) stirb(`Unterbrochenes Update konnte nicht zurückgerollt werden: ${wiederherstellung.fehler ?? 'unbekannt'}`);
    log('Unterbrochenes Update vom vorherigen Lauf wurde sauber zurückgerollt.');
  }
}
// GitHub: Modul erst nach der Update-Recovery laden (bei YouTrack nie); ein anderes Repo im selben worktrees-Verzeichnis → kein Start.
const ghModul = tracker?.typ === 'github' ? await import('./tracker-github.ts') : null;
if (ghModul && tracker?.typ === 'github') {
  try { ghModul.pruefeRepoBindung(tracker, start.worktrees); } catch (err) { stirb(`WORKFLOW.md: ${(err as Error).message}`); }
}
// als_benutzer: Code-Ablage für A anlegen (code/<hash>, node), node als A prüfen; alte Stände (auch alte node-<version>) nur löschen,
// wenn A's Scope-Liste bekannt und leer ist: eine laufende Session braucht ihren code/<hash> und ihr node.
// Scheitert das, startet der Dienst trotzdem (Status-Seite, laufende Tickets), aber ohne neue Sessions; Grund im Journal und in /stand.json.
let alsFehler: string | undefined;
let demoClaude = demo ? demo.claude : undefined;
if (start.als_benutzer) {
  const ab = await import('./als-benutzer.ts');
  // Demo-Trockenlauf als A: der claude-Ersatz aus code/ (node und dirigent des Dienstes sieht A nicht).
  if (demoClaude) demoClaude = [ab.nodeVon(start), join(ab.codeVon(start), 'bin', 'demo-claude.mjs')];
  try {
    ab.legeCodeAb(start);
    await ab.nodeProbe(start);
    const laufend = await ab.scopesA(start);
    if (laufend?.length === 0) {
      const weg = ab.raeumeCodeAuf(start);
      if (weg.length) log(`Code-Ablage: alte Stände entfernt (${weg.join(', ')})`);
    }
  } catch (err) {
    alsFehler = (err as Error).message.split('\n')[0];
    log(`session_benutzer: Code-Ablage nicht bereit, keine neuen Sessions: ${alsFehler}`);
  }
}
// Fail-closed: ohne wirksame Docker-Sperre (in der Hülle nach isolation) startet der Dienst gar nicht.
// Ohne Code-Ablage gibt es bei als_benutzer keine Hülle zu prüfen (und keine Sessions).
const sperre = alsFehler ? null : pruefeDockerSperre(undefined, start);
if (sperre) stirb(sperre);
const port = (demo && demo.port) || start.port; // Demo: --port gilt nur für diesen Start, die Demo-WORKFLOW bleibt unverändert
const ytYoutrack = tracker?.typ === 'youtrack' ? youtrack(tracker) : null;
const ytGithub = ghModul && tracker?.typ === 'github' ? ghModul.githubTracker(tracker, start.worktrees, { warn: log }) : null;
const yt = ytYoutrack || ytGithub || (await import('./tracker-datei.ts')).dateiTracker(start.tracker.typ === 'datei' ? start.tracker : stirb('Demo: WORKFLOW.md braucht tracker.typ = "datei".'));
// Board-Spiegelung (tracker.phase_feld): einmal je Start prüfen; fehlt das Feld, still aus. Schreibfehler loggt dirigent, ohne Abbruch.
const spiegeln = ytYoutrack ? await ytYoutrack.phaseFeldDa() : false;
if (spiegeln) log(`Phase wird ins Feld ${start.tracker.phase_feld ?? 'Phase'} gespiegelt`);

const updateDatei = join(start.worktrees, '.dirigent', 'update.json');
const auftragPfad = join(start.worktrees, '.dirigent', 'update-auftrag.json');
const kopf = await gitRoh(DIRIGENT_DIR, ['rev-parse', '--verify', 'HEAD^{commit}']);
let updateStand: UpdateStand = updateStandBeimStart(ladeUpdateStand(updateDatei), kopf.code === 0 ? kopf.stdout.trim() : null);
try { speichereUpdateStand(updateDatei, updateStand); } catch {}
let letzteUpdatePruefungMs = 0;
let aktiveUpdatePruefung: Promise<UpdateStand> | null = null;
let aktiveKandidatPruefung: Promise<void> | null = null;
const upZustand: { reserviert: boolean; freigabe: KandidatFreigabe | null; inApply: boolean } = {
  reserviert: false,
  freigabe: null,
  inApply: false,
};

const speichereUp = () => {
  try { speichereUpdateStand(updateDatei, updateStand); } catch {}
};

let wz: ReturnType<typeof werkzeugUpdate> | null = null; // Programme aktualisieren; in der Demo nie
const d = dirigent({
  yt,
  workflow,
  initial,
  link: yt.link,
  claude: demoClaude,
  alsFehler,
  updateStand: () => updateStand,
  werkzeugDrain: () => wz?.drainStand() ?? null,
  phaseGeaendert: spiegeln ? (t, p) => ytYoutrack!.setzePhase(t, p) : undefined,
});

// Nur ohne gelesene Konfiguration gilt die vom Start; ein entfernter Abschnitt [update] heißt Vorgaben, nicht die alten Werte.
const updateKonfig = () => (d.aktuelleKonfig() ?? start).update;
const updateLaeuft = () => upZustand.reserviert || !!aktiveKandidatPruefung || !!upZustand.freigabe || upZustand.inApply;

// Eine Suche zur Zeit; ihr Ergebnis bekommen alle, die währenddessen fragen. Was die Seite zeigt, entscheidet erst der Aufrufer.
function sucheUpdate(): Promise<UpdateStand> {
  if (aktiveUpdatePruefung) return aktiveUpdatePruefung;
  letzteUpdatePruefungMs = Date.now();
  aktiveUpdatePruefung = pruefeUpdate({ dirigentDir: DIRIGENT_DIR, konfig: updateKonfig() })
    .finally(() => { aktiveUpdatePruefung = null; });
  return aktiveUpdatePruefung;
}

function zeigeUpdate(neu: UpdateStand): UpdateStand {
  updateStand = {
    ...neu,
    letztes_update_am: updateStand.letztes_update_am,
    ...(neu.status === 'verfuegbar' && updateStand.ziel_sha === neu.ziel_sha ? { pruefungen: updateStand.pruefungen } : {}),
  };
  speichereUp();
  return updateStand;
}

const pruefeUpdateJetzt = async () => zeigeUpdate(await sucheUpdate());

let stillerGrund = '';
async function sucheVonSelbst(): Promise<UpdateStand> {
  const neu = await sucheUpdate();
  if (updateLaeuft()) return neu;
  if (!behaltenNachSuche(updateStand, neu)) { stillerGrund = ''; return zeigeUpdate(neu); }
  if (neu.fehler && neu.fehler !== stillerGrund) log(`Suche nach Updates ohne Ergebnis (${neu.status}): ${neu.fehler}`);
  stillerGrund = neu.fehler ?? '';
  return neu;
}

async function starteUpdateDrain(o: { erwarteteZielSha?: string; mitTests?: boolean; vonSelbst?: boolean } = {}): Promise<UpdateStand> {
  if (updateLaeuft() || wz?.belegt()) {
    throw new UpdateKonfliktFehler('Update-Prüfung oder Drain läuft bereits', 409);
  }
  upZustand.reserviert = true;
  try {
    const stand = await pruefeUpdateJetzt();
    if (stand.status !== 'verfuegbar' || !stand.aktuell_sha || !stand.ziel_sha) {
      throw new UpdateKonfliktFehler(stand.fehler ?? `Kein Update verfügbar (Stand: ${stand.status})`, 409);
    }
    if (o.erwarteteZielSha && stand.ziel_sha !== o.erwarteteZielSha) {
      throw new UpdateKonfliktFehler('Ziel-Commit hat sich seit dem Update-Auftrag geändert', 409);
    }
    const opt = updateOptionenVon(updateKonfig());
    if (o.vonSelbst && !opt.autoDrain) throw new UpdateKonfliktFehler('auto_drain ist inzwischen aus', 409);
    const pruefListe: UpdatePruefung[] = o.mitTests
      ? [...new Set<UpdatePruefung>([...opt.selbstpruefung, 'test'])]
      : opt.selbstpruefung;

    updateStand = { ...updateStand, status: 'pruefe', pruefungen: [], fehler: null };
    speichereUp();

    const lauf = (async () => {
      try {
        const erg = await pruefeKandidat({
          dirigentDir: DIRIGENT_DIR,
          workflowPfad: workflow,
          altSha: stand.aktuell_sha!,
          zielSha: stand.ziel_sha!,
          pruefungen: pruefListe,
        });
        if (!erg.ok) {
          fehlgeschlagenUpdateSha = stand.ziel_sha!;
          updateStand = { ...updateStand, status: 'fehler', pruefungen: erg.pruefungen, fehler: erg.fehler };
          speichereUp();
          log(`Update-Selbstprüfung gescheitert (${stand.ziel_sha!.slice(0, 8)}): ${erg.fehler}`);
          return;
        }
        upZustand.freigabe = erg.freigabe;
        updateStand = { ...updateStand, status: 'warte_auf_drain', pruefungen: erg.freigabe.pruefungen, fehler: null };
        speichereUp();
        log(`Update-Selbstprüfung bestanden (${stand.ziel_sha!.slice(0, 8)}), starte Drain`);
        d.drain('update');
      } catch (err) {
        fehlgeschlagenUpdateSha = stand.ziel_sha!;
        updateStand = { ...updateStand, status: 'fehler', fehler: bereinigeUpdateFehler(err) };
        speichereUp();
      } finally {
        aktiveKandidatPruefung = null;
        upZustand.reserviert = false;
      }
    })();
    aktiveKandidatPruefung = lauf;
    return updateStand;
  } catch (err) {
    if (!aktiveKandidatPruefung) upZustand.reserviert = false;
    throw err;
  }
}
let fehlgeschlagenUpdateSha: string | null = null;

const anzeige = { sprache: start.sprache, zeitzone: start.zeitzone, link: yt.link, blockiert: start.tracker.blockiert, review: start.tracker.review, ...(demo ? { demo: true } : {}) };
const csrfToken = randomBytes(32).toString('hex');
const modelle = modellAngebot();
const verbindungen = anmeldungen({ konfig: () => ladeWorkflow(workflow).e, workflow, modelle, gesperrt: () => !!wz?.belegt() });
let werkzeuge: WerkzeugStand[] | null = null;
if (!demo) {
  wz = werkzeugUpdate({
    konfig: () => d.aktuelleKonfig() ?? start,
    datei: join(start.worktrees, '.dirigent', 'werkzeug-update.json'),
    werkzeuge: () => werkzeuge,
    andereLaeuft: () => updateLaeuft() || verbindungen.laeuft(),
    drain: () => d.drain('werkzeug'),
    hebeDrainAuf: d.hebeWerkzeugDrainAuf,
    anmeldung: verbindungen.jeProgramm,
    scopes: belegteScopes,
    log,
  });
}
const werkzeugeMitNeuesten = () => werkzeuge && werkzeuge.map((w) => ({ ...w, neueste: wz?.neueste(w.name) ?? null }));
const jsonSnapshot = () => standJson(d.standDetail(), Date.now(), anzeige, d.verbrauch(), d.evals(), werkzeugeMitNeuesten());
// Schreibend nur über Loopback mit CSRF-Token + Host-/Origin-Prüfung + Schlüssel; status_hosts bleiben strikt schreibgeschützt.
// Am Schlüssel scheitert der Start nie: ohne ihn bleibt nur /api/ gesperrt (Warnung im Log).
const schluessel = schluesselBeimStart(start.worktrees, log);
// Freigabe-Aktionen im Dashboard nur bei tracker.typ = "datei" (Demo) oder "github" (dort mit Start/Modus/Abbruch über denselben Tracker
// wie der Kern). Bei YouTrack wird das Modul nicht geladen, die Routen bleiben 404 und der Betrieb unverändert. Freigabe-Logins und
// Stoppzonen aus der aktuellen Konfiguration, der Tracker gilt ab Start.
const aktionen = start.tracker.typ === 'datei' || ytGithub
  ? (await import('./freigabe-aktion.ts')).freigabeAktionen(
    () => ({ ...(d.aktuelleKonfig() ?? start), tracker: start.tracker }),
    ytGithub && ghModul && tracker?.typ === 'github' ? { tracker: ytGithub, lokal: ghModul.lokalKonfig(tracker, start.worktrees) } : undefined,
  )
  : {};
const bedieneLokal: Parameters<typeof createServer>[1] = httpHandler({
  html: () => oberflaecheHtml({ sprache: start.sprache, csrfToken, schreibbar: true }),
  json: jsonSnapshot,
  css: APP_CSS,
  js: APP_JS,
  symbol: APP_SYMBOL,
  csp: OBERFLAECHE_CSP,
  erlaubteHosts: new Set([`127.0.0.1:${port}`, `localhost:${port}`, `[::1]:${port}`]),
  csrfToken,
  schluessel,
  einstellungenLesen: () => liesEinstellungen(workflow),
  einstellungenSpeichern: (body) => {
    const erg = speichereEinstellungen(workflow, body);
    d.ladeKonfigNach();
    return erg;
  },
  kapazitaetVorschlag: (body) => kapazitaetsVorschlag(body),
  // Angebot je Anbieter: nur auf Anfrage der Oberfläche, nie im Takt; lokal-Ziele aus der frisch geladenen, geprüften WORKFLOW.
  modelleLesen: async () => modelle.angebot(ladeWorkflow(workflow).e),
  bereicheLesen: () => liesBereiche(workflow),
  deployZieleLesen: async () => deployZiele(ghIn(ladeWorkflow(workflow).e.repo)),
  ...aktionen,
  // Demo: keine Update-Knöpfe, ein Update träfe das mit dem echten Dienst geteilte dirigent-Verzeichnis (→ 404). Ebenso keine Anmeldungen:
  // Sie gälten für den echten Benutzer.
  ...(demo ? {} : {
    verbindungenLesen: verbindungen.lesen,
    anmeldungStarten: verbindungen.starten,
    anmeldungCode: verbindungen.code,
    anmeldungAbbrechen: verbindungen.abbrechen,
    anmeldungTerminal: verbindungen.terminal,
    werkzeugeLesen: wz!.lesen,
    werkzeugeNeues: wz!.neues,
    werkzeugeAktualisieren: wz!.aktualisieren,
    werkzeugeAbbrechen: wz!.abbrechen,
    werkzeugeErneut: wz!.erneut,
    updatePruefen: async () => {
      if (updateLaeuft()) throw new UpdateKonfliktFehler('Ein Update läuft gerade', 409); // die Suche überschriebe seinen Stand
      return { update: await pruefeUpdateJetzt() };
    },
    updateStarten: async () => ({ update: await starteUpdateDrain() }),
  }),
});
const lausche = (s: Server, host: string) => new Promise<void>((ok, nein) => { s.once('error', nein); s.listen(port, host, ok); });

// Einzelinstanz-Sperre am Zustandsverzeichnis (verhindert auch eine zweite Instanz auf anderem Port) plus Port-Bind.
const instanzId = randomBytes(16).toString('hex');
const gibFrei = (() => { try { return sperreZustand(start.worktrees, instanzId); } catch (err) { return stirb((err as Error).message); } })();
process.on('exit', () => gibFrei());
// Jeder Exit (Stopp, Drain, Update, fail-closed) beendet laufende Modell-Abfragen und eine offene Anmeldung samt Prozessgruppe; brichAb() ist synchron.
process.on('exit', () => { modelle.brichAb(); verbindungen.brichAb(); });
const lokal = createServer(bedieneLokal);
await lausche(lokal, '127.0.0.1').catch((err) => stirb(`Port ${port} nicht bindbar: ${err.message}`));

let laeuft = true;
// Weitere Adressen aus status_hosts; "tailscale" = Adresse aus `tailscale ip -4`. Scheitert der Bind, neuer Versuch in 60 s.
async function weitere(host: string) {
  while (laeuft) {
    let s: Server | null = null;
    try {
      const ip = host === 'tailscale' ? (await befehl('tailscale', ['ip', '-4'], process.cwd(), 10_000)).split('\n')[0].trim() : host;
      const hostEintrag = ip.includes(':') ? `[${ip}]:${port}` : `${ip}:${port}`;
      const bedieneLesend: Parameters<typeof createServer>[1] = httpHandler({
        html: () => oberflaecheHtml({ sprache: start.sprache, schreibbar: false }),
        json: jsonSnapshot,
        css: APP_CSS,
        js: APP_JS,
        symbol: APP_SYMBOL,
        csp: OBERFLAECHE_CSP,
        erlaubteHosts: new Set([hostEintrag.toLowerCase()]),
      });
      s = createServer(bedieneLesend);
      await lausche(s, ip);
      return log(`Status-Seite auch auf http://${hostEintrag}/`);
    } catch (err) {
      s?.close();
      log(`Adresse ${host} nicht nutzbar (${(err as Error).message.split('\n')[0]}), neuer Versuch in 60 s`);
      await warte(60_000);
    }
  }
}
for (const h of start.status_hosts ?? []) void weitere(h);

const stopp = async () => {
  laeuft = false;
  // Ein laufendes Werkzeug-Update prüft zuletzt die Anmeldungen: abgebrochen sähe das wie eine verlorene Anmeldung aus. Beim Exit enden sie ohnehin.
  if (!wz?.hatAuftrag()) {
    modelle.brichAb();
    verbindungen.brichAb();
  }
  log('Beende …');
  await schleife;
  while (upZustand.inApply) await warte(200);
  await d.beendeAlle();
  gibFrei();
  process.exit(0);
};
process.once('SIGTERM', stopp);
process.once('SIGINT', stopp);
// Sanfter Neustart: ohne gültigen update-auftrag klassischer Drain -> Exit 0; mit Auftrag erst Selbstprüfung + Apply nach Drain.
let manuellerDrain = false;
process.on('SIGUSR2', () => {
  const auftrag = demo ? null : uebernehmeUpdateAuftrag(auftragPfad, { instanz: instanzId, dirigentDir: DIRIGENT_DIR, workflow }); // Demo: nur Drain
  if (auftrag) {
    log(`SIGUSR2 mit Update-Auftrag (${auftrag.zielSha.slice(0, 8)}): starte Selbstprüfung`);
    void starteUpdateDrain({ erwarteteZielSha: auftrag.zielSha, mitTests: auftrag.mitTests }).catch((err) => {
      log(`Update-Auftrag abgelehnt: ${bereinigeUpdateFehler(err)}`);
    });
    return;
  }
  log('SIGUSR2: Drain, Neustart sobald keine Session mehr läuft');
  manuellerDrain = true;
  d.drain('manuell');
});

// Versionen der Werkzeuge für die Status-Seite: einmal je Start, im Hintergrund, je Abfrage mit Frist; hält den Start nie auf. Nie je Takt.
// Die Demo nutzt einen claude-Ersatz und fragt nichts ab.
const liesVersionen = () => import('./doctor.ts').then((m) => m.werkzeugVersionen(start)).then((w) => { werkzeuge = w; })
  .catch((err) => log(`Werkzeug-Versionen nicht lesbar: ${(err as Error).message.split('\n')[0]}`));

const schleife = (async () => {
  log(`dirigent läuft, Status auf http://127.0.0.1:${port}/`);
  if (demo) console.log(demo.hinweis);
  // Ein abgebrochenes Werkzeug-Update vor dem ersten Takt zurücknehmen; solange das nicht gelingt, hält der Drain neue Sessions auf.
  await wz?.stelleWiederHer();
  if (!demo) void liesVersionen();
  while (laeuft) {
    if (wz?.gestoert()) {
      await wz.stelleWiederHer();
      if (!wz.gestoert()) void liesVersionen();
    }
    try { await d.tick(); } catch (err) { log(`Tick-Fehler: ${(err as Error).message}`); }
    const aktKonfig = updateKonfig();
    const upOpt = updateOptionenVon(aktKonfig);
    if (upOpt.aktiv) void wz?.suche();
    if (
      !demo &&
      upOpt.aktiv &&
      !d.drainGrund() &&
      !updateLaeuft() &&
      !aktiveUpdatePruefung &&
      Date.now() - letzteUpdatePruefungMs >= upOpt.pruefIntervallMin * 60_000
    ) {
      void sucheVonSelbst().then((st) => {
        // Konfiguration neu lesen: Sie kann sich während der Suche geändert haben.
        if (updateOptionenVon(updateKonfig()).autoDrain && st.status === 'verfuegbar' && st.ziel_sha && st.ziel_sha !== fehlgeschlagenUpdateSha) {
          void starteUpdateDrain({ vonSelbst: true }).catch(() => {});
        }
      }).catch(() => {});
    }
    if (d.entleert()) {
      const ziel = upZustand.freigabe;
      if (ziel) {
        upZustand.inApply = true;
        upZustand.freigabe = null;
        updateStand = { ...updateStand, status: 'wende_an', fehler: null };
        speichereUp();
        const erg = await wendeUpdateAn({
          dirigentDir: DIRIGENT_DIR,
          workflowPfad: workflow,
          worktrees: start.worktrees,
          konfig: aktKonfig,
          freigabe: ziel,
        });
        upZustand.inApply = false;
        if (erg.ok) {
          updateStand = {
            ...updateStand,
            status: 'angewendet',
            aktuell_sha: ziel.zielSha,
            commits_hinterher: 0,
            commits: [],
            letztes_update_am: new Date().toISOString(),
            fehler: null,
          };
          speichereUp();
          log(`Update angewendet (${ziel.zielSha.slice(0, 8)}), beende für den Neustart`);
          gibFrei();
          process.exit(0);
        }
        fehlgeschlagenUpdateSha = ziel.zielSha;
        updateStand = {
          ...updateStand,
          status: erg.rollback === 'vollstaendig' ? 'rollback' : erg.rollback === 'unvollstaendig' ? 'rollback_fehler' : 'fehler',
          fehler: erg.grund,
        };
        speichereUp();
        if (erg.rollback === 'unvollstaendig') {
          log(`Update-Rollback unvollständig: ${erg.grund} — beende Dienst fail-closed`);
          gibFrei();
          process.exit(1);
        }
        log(`Update nicht angewendet (${erg.rollback}): ${erg.grund}`);
        d.hebeUpdateDrainAuf();
        if (d.entleert()) {
          log('Manueller Drain aktiv, beende für den Neustart');
          gibFrei();
          process.exit(0);
        }
      } else if (wz?.hatAuftrag()) {
        if (await wz.einspielen(() => laeuft)) {
          log('Werkzeug-Update beendet, beende für den Neustart');
          gibFrei();
          process.exit(0);
        }
      } else if (!wz?.gestoert() || manuellerDrain) {
        log('Drain fertig, beende für den Neustart');
        gibFrei();
        process.exit(0);
      }
    }
    // Schlaf in Schritten, damit ein Stoppsignal nicht 30 s wartet; die Demo taktet alle 5 s.
    for (let i = 0; i < (demo ? 5 : 30) && laeuft; i++) await warte(1000);
  }
})();
