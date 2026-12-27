// `dirigent waechter [WORKFLOW.md]`: gibt den Auftragstext für eine geplante Claude-Aufgabe aus, die wartende Pläne liest und nur empfiehlt.
// Nur Ausgabe, keine Änderung. In den Text kommen allein die Werte unten: Er liegt danach beim Anbieter der Aufgabe, also nie Tokens, Logins,
// Pfade oder Adressen. Dass der Wächter nichts schreibt, ist eine Regel im Text, keine Sperre (docs/referenz.de.md „Wächter“).
import { readFileSync } from 'node:fs';
import { ladeWorkflow, type Einstellungen } from './config.ts';

export function waechterText(e: Pick<Einstellungen, 'sprache' | 'tracker'>): string {
  const { typ, repo, projekt, status_feld, bereit, laeuft, review, blockiert } = e.tracker as Einstellungen['tracker'] & { repo?: string };
  if (typ !== 'github' && typ !== 'youtrack') throw new Error('gibt es nur für GitHub und YouTrack, nicht für die Demo');
  const werte: Record<string, string | undefined> = { repo, projekt, status_feld, bereit, laeuft, review, blockiert };
  return readFileSync(new URL(`../plugin/waechter.${e.sprache}.md`, import.meta.url), 'utf8')
    .replace(/^<!-- (github|youtrack) -->\n([\s\S]*?)^<!-- \/\1 -->\n/gm, (_, fuer, block) => (fuer === typ ? block : ''))
    .replace(/\{\{(\w+)\}\}/g, (_, k) => {
      if (!werte[k]) throw new Error(`Platzhalter ${k} ohne Wert`);
      return werte[k];
    });
}

const HINWEIS = {
  de: {
    youtrack: 'Wichtig: Verbinde den YouTrack-Konnektor mit einem eigenen Konto, das nur lesen darf und weder in freigabe_logins noch in bot_logins steht. Ein Kommentar mit einem Konto aus freigabe_logins kann Pläne freigeben, geschützte Bereiche öffnen oder eine Freigabe löschen.',
    weiter: 'Den Text als Anweisung einer geplanten Aufgabe einfügen: https://claude.ai/code/routines (Schritte: README.de.md „Wächter“)',
  },
  en: {
    youtrack: 'Important: connect the YouTrack connector with a separate account that can only read and is listed neither in freigabe_logins nor in bot_logins. A comment from an account in freigabe_logins can approve plans, open protected areas or delete an approval.',
    weiter: 'Paste the text as the instructions of a scheduled task: https://claude.ai/code/routines (steps: README.md “Watcher”)',
  },
};

// Der Text geht auf stdout (zum Umleiten), Hinweise und Fehler auf stderr.
export function waechterCli(args: string[], o: { standardWorkflow: string; aus?: (s: string) => void; fehler?: (s: string) => void }): number {
  const aus = o.aus ?? ((s: string) => void process.stdout.write(s));
  const fehler = o.fehler ?? ((s: string) => console.error(s));
  if (args.length > 1 || args[0]?.startsWith('-')) {
    fehler('Aufruf: dirigent waechter [WORKFLOW.md]');
    return 1;
  }
  try {
    const { e } = ladeWorkflow(args[0] ?? o.standardWorkflow);
    const text = waechterText(e);
    if (e.tracker.typ === 'youtrack') fehler(HINWEIS[e.sprache].youtrack);
    fehler(HINWEIS[e.sprache].weiter);
    aus(text);
    return 0;
  } catch (err) {
    fehler(`waechter: ${(err as Error).message.split('\n')[0]}`);
    return 1;
  }
}
