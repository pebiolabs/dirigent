// `dirigent anmelden <github|claude-bau|claude|codex|agy> [WORKFLOW.md]`: eine vorhandene, etwa abgelaufene Anmeldung im Terminal erneuern.
// Sagt zuerst, welche Anmeldung ersetzt wird, und fragt [j/N]. Die Status-Seite öffnet dafür ein Fenster (--fenster: bleibt bis Enter offen).
import { execFileSync } from 'node:child_process';
import { userInfo } from 'node:os';
import { agyAlsA, alsA } from './als-benutzer.ts';
import { echtInteraktiv } from './agent-einrichten.ts';
import { zieleVon, type Ziel } from './anmeldung.ts';
import { ladeWorkflow, type Einstellungen } from './config.ts';
import { echtFragen } from './installieren.ts';
import { ohneToken } from './prozess.ts';
import { codexLogin, prueferLoginCli } from './pruefer-login.ts';
import { prueferHeim } from './pruefer.ts';

const TEXT = {
  de: {
    aufruf: 'Aufruf: dirigent anmelden <github|claude-bau|claude|codex|agy> [WORKFLOW.md]',
    namen: { github: 'GitHub (gh)', 'claude-bau': 'Claude, plant und baut', claude: 'Claude', codex: 'Codex', agy: 'Antigravity (agy)' },
    titel: (n: string) => `Neu anmelden: ${n}`,
    fuer: (b: string) => `Gilt für den Benutzer ${b}.`, heim: (h: string) => `Gilt für die Prüfer von dirigent (${h}), nicht für deine eigene Anmeldung.`,
    ersetzt: 'Eine vorhandene Anmeldung wird dabei ersetzt. Laufende Sessions, die sie nutzen, können abbrechen.',
    netz: 'Zeigt die Status-Seite „nicht prüfbar“, kann auch das Netz oder der Anbieter ausgefallen sein. Dann hier mit n antworten und später neu prüfen.',
    rechte: 'gh fordert repo, read:org und gist an, mit git über gh auch workflow. Weitere Rechte übernimmt gh nur, solange die alte Anmeldung noch gilt; sonst danach: gh auth refresh -s <Recht>',
    frage: 'Jetzt neu anmelden? [j/N] ', nein: 'Nichts geändert.', gut: 'Fertig. Auf der Status-Seite „Neu prüfen“ klicken oder dirigent doctor ausführen.', schlecht: '✗ Anmeldung nicht abgeschlossen', enter: 'Enter schließt das Fenster. ',
  },
  en: {
    aufruf: 'Usage: dirigent anmelden <github|claude-bau|claude|codex|agy> [WORKFLOW.md]',
    namen: { github: 'GitHub (gh)', 'claude-bau': 'Claude, plans and builds', claude: 'Claude', codex: 'Codex', agy: 'Antigravity (agy)' },
    titel: (n: string) => `Log in again: ${n}`,
    fuer: (b: string) => `Applies to the user ${b}.`, heim: (h: string) => `Applies to dirigent's reviewers (${h}), not to your own login.`,
    ersetzt: 'An existing login is replaced. Running sessions that use it may stop.',
    netz: 'If the status page says "not checkable", the network or the provider may simply be down. Then answer n here and check again later.',
    rechte: 'gh asks for repo, read:org and gist, with git via gh also workflow. It keeps further scopes only while the old login is still valid; otherwise run afterwards: gh auth refresh -s <scope>',
    frage: 'Log in again now? [y/N] ', nein: 'Nothing changed.', gut: 'Done. Click "Check again" on the status page or run dirigent doctor.', schlecht: '✗ Login not completed', enter: 'Enter closes this window. ',
  },
};

type Deps = { standardWorkflow: string; env?: NodeJS.ProcessEnv; konfig?: (pfad: string) => Einstellungen; fragen?: (t: string) => Promise<string>; interaktiv?: typeof echtInteraktiv; pruefer?: (ziel: string) => number; ghKonto?: () => boolean };
const echtGhKonto = () => { try { execFileSync('gh', ['config', 'get', '-h', 'github.com', 'user'], { stdio: 'ignore', timeout: 10_000, env: ohneToken() }); return true; } catch { return false; } };

export async function anmeldenCli(args: string[], d: Deps): Promise<number> {
  const fragen = d.fragen ?? echtFragen;
  const interaktiv = d.interaktiv ?? echtInteraktiv;
  const fenster = args.includes('--fenster');
  const [name, pfad, ...zuviel] = args.filter((a) => a !== '--fenster');
  let t = TEXT[/^de/i.test(process.env.LANG ?? '') ? 'de' : 'en'];
  // Strg+C trifft im Terminal auch das Programm; hier nur merken, sonst schlösse das Fenster ohne ein Wort.
  const nichts = () => {};
  process.on('SIGINT', nichts);
  try {
    return await lauf();
  } catch (err) {
    console.error(`✗ ${(err as Error).message.split('\n')[0]}`);
    return 1;
  } finally {
    if (fenster) await fragen(`\n${t.enter}`).catch(() => '');
    process.off('SIGINT', nichts);
  }

  async function lauf(): Promise<number> {
    const e = (d.konfig ?? ((p) => ladeWorkflow(p).e))(pfad ?? d.standardWorkflow);
    t = TEXT[e.sprache === 'en' ? 'en' : 'de'];
    const ziel = zieleVon(e).find((z) => z === name);
    if (!ziel || zuviel.length) { console.error(t.aufruf); return 1; }
    const alsPruefer = !e.als_benutzer && ziel !== 'github' && ziel !== 'claude-bau';
    const dienst = ziel === 'github' || ziel === 'claude-bau';
    console.log([t.titel(t.namen[ziel]), '', alsPruefer ? t.heim(prueferHeim()) : t.fuer(dienst ? userInfo().username : e.als_benutzer!), t.ersetzt, t.netz, ...(ziel === 'github' ? [t.rechte] : []), ''].join('\n'));
    const ja = /^(j|ja|y|yes)$/i.test((await fragen(t.frage).catch(() => '')).trim());
    if (!ja) { console.log(t.nein); return 0; }
    const gut = alsPruefer ? (d.pruefer ?? ((z) => prueferLoginCli([z])))(ziel) === 0 : await alle(befehle(ziel, e));
    console.log(gut ? t.gut : t.schlecht);
    return gut ? 0 : 1;
  }
  async function alle(liste: [string, string[]][]) {
    for (const [b, a] of liste) if (!(await interaktiv(b, a))) return false;
    return true;
  }
  // Session-Benutzer: dieselben Aufrufe wie in agent-einrichten.ts. GitHub: refresh behält Konto und Rechte (login begänne von vorn);
  // ohne bekanntes Konto geht nur login, wie im Installer.
  function befehle(ziel: Ziel, e: Einstellungen): [string, string[]][] {
    if (ziel === 'github') return (d.ghKonto ?? echtGhKonto)() ? [['gh', ['auth', 'refresh', '-h', 'github.com']]] : [['gh', ['auth', 'login', '--git-protocol', 'https', '--web']], ['gh', ['auth', 'setup-git']]];
    if (ziel === 'claude-bau') return [['claude', ['auth', 'login']]];
    const o = { terminal: true };
    const aufrufe = ziel === 'agy' ? [alsA(e, 'sh', ['-c', 'mkdir -p -m 0700 "$HOME/.gemini"'], o), agyAlsA(e, ['login', '--no-browser'], o)]
      : [ziel === 'claude' ? alsA(e, 'claude', ['auth', 'login'], o) : alsA(e, 'codex', codexLogin(d.env ?? process.env).slice(1), o)];
    return aufrufe.map((x) => [x.befehl, x.args]);
  }
}
