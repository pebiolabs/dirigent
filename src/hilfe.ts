// Kurze Hilfe der Befehlszeile (main.ts): bei --help, -h, help und bei einem Pfad, den es nicht gibt.
const BEFEHLE: [aufruf: string, de: string, en: string][] = [
  ['installieren', 'Einrichtung in fünf Schritten, hier anfangen', 'guided setup in five steps, start here'],
  ['doctor [WORKFLOW.md]', 'Einrichtung prüfen', 'check the setup'],
  ['demo [--trocken]', 'ausprobieren ohne Tracker und GitHub', 'try it without tracker or GitHub'],
  ['oeffnen [WORKFLOW.md]', 'Status-Seite im Browser öffnen (auch über das Startsymbol)', 'open the status page in the browser (also via the start icon)'],
  ['schluessel-link [--neu]', 'Link mit Schlüssel für die Status-Seite', 'link with key for the status page'],
  ['waechter [WORKFLOW.md]', 'Auftragstext für eine geplante Claude-Aufgabe, die wartende Pläne prüft', 'instructions for a scheduled Claude task that checks waiting plans'],
  ['pruefer-login <codex|claude|agy>', 'einen Prüfer anmelden', 'log in a reviewer'],
  ['anmelden <ziel>', 'Anmeldung erneuern: github, claude-bau, claude, codex oder agy', 'renew a login: github, claude-bau, claude, codex or agy'],
  ['init [ziel]', 'nur WORKFLOW.md erzeugen (installieren ruft es auf)', 'only create WORKFLOW.md (installieren calls it)'],
  ['einrichtung [WORKFLOW.md]', 'Befehl einrichtung als Session-Benutzer ausführen', 'run the command einrichtung as the session user'],
  ['update', 'dirigent aktualisieren', 'update dirigent'],
  ['eval', 'Prompts und Modelle an Fällen messen', 'measure prompts and models on cases'],
  ['stoppe-scopes [WORKFLOW.md]', 'intern: räumt nach dem Dienst-Stopp auf (systemd)', 'internal: cleans up after the service stops (systemd)'],
  ['help', 'diese Hilfe', 'this help'],
];
export function hilfe(lang = process.env.LANG): string {
  const de = /^de/i.test(lang ?? '');
  const breite = Math.max(...BEFEHLE.map(([a]) => a.length)) + 2;
  return [
    de ? 'dirigent holt Tracker-Tickets und lässt je Ticket eine Claude-Code-Session planen, bauen, prüfen und einen PR öffnen.'
      : 'dirigent picks up tracker tickets and runs one Claude Code session per ticket: plan, build, review, pull request.',
    '',
    de ? 'Zuerst: dirigent installieren   (vor der Einrichtung, im dirigent-Ordner: node src/main.ts installieren)'
      : 'First: dirigent installieren   (before the setup, in the dirigent folder: node src/main.ts installieren)',
    '',
    de ? 'Aufruf: dirigent <Befehl>' : 'Usage: dirigent <command>',
    ...BEFEHLE.map(([a, d, e]) => `  ${a.padEnd(breite)}${de ? d : e}`),
    '',
    de ? 'dirigent [WORKFLOW.md] ohne Befehl startet den Dienst im Vordergrund; im Alltag macht das systemd (systemctl --user start dirigent).'
      : 'dirigent [WORKFLOW.md] without a command starts the service in the foreground; normally systemd does that (systemctl --user start dirigent).',
  ].join('\n');
}
export const pfadFehlt = (pfad: string, lang = process.env.LANG): string =>
  (/^de/i.test(lang ?? '') ? `Weder ein Befehl noch eine vorhandene Datei: ${pfad}` : `Neither a command nor an existing file: ${pfad}`);
