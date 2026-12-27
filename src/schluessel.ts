// Schlüssel für die Schreib-API der Status-Seite: `<worktrees>/.dirigent/schluessel` (64 Hex-Zeichen, 0600).
// `.dirigent` ist in beiden Hüllen für Sessions verdeckt (src/lauf.ts, --tmpfs); das Token in der HTML-Seite reicht damit nicht mehr.
// Der Schlüssel erscheint nie im Log, in /stand.json, in der HTML-Seite oder in einer Fehlermeldung.
// ponytail: nur so sicher wie die Hülle (docs/referenz.de.md „Status-Seite“); dicht erst mit eigenem Session-Benutzer (als_benutzer).
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, linkSync, lstatSync, mkdirSync, openSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { ladeWorkflow } from './config.ts';

const FORM = /^[0-9a-f]{64}$/;
export const schluesselPfad = (worktrees: string) => join(worktrees, '.dirigent', 'schluessel');

// Nur eine reguläre Datei, kein Symlink (O_NOFOLLOW), kein FIFO (O_NONBLOCK, dann fstat), eigener Benutzer und für niemanden sonst
// lesbar oder schreibbar (am geöffneten Deskriptor geprüft); sonst undefined, die Schreib-API bleibt dann gesperrt.
export function liesSchluessel(pfad: string): string | undefined {
  try {
    const fd = openSync(pfad, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const st = fstatSync(fd);
      if (!st.isFile() || st.mode & 0o077 || st.uid !== process.getuid?.()) return undefined;
      const s = readFileSync(fd, 'utf8').trim();
      return FORM.test(s) ? s : undefined;
    } finally {
      closeSync(fd);
    }
  } catch {
    return undefined;
  }
}

// Legt den Schlüssel an, falls er fehlt: vollständig in eine temporäre Datei, dann exklusiv per Hardlink (wie schreibeWorkflow in init.ts).
// Ein vorhandener gültiger Schlüssel bleibt; ein Symlink oder eine andere Datei am Ziel ist ein Fehler. `neu`: ersetzt per rename.
export function stelleSchluesselSicher(pfad: string, neu = false): string {
  const vorhanden = () => {
    const s = liesSchluessel(pfad);
    if (s) return s;
    throw new Error(`${pfad}: keine reguläre Datei mit gültigem Schlüssel und Rechten 0600 (schluessel-link --neu ersetzt sie)`);
  };
  mkdirSync(dirname(pfad), { recursive: true, mode: 0o700 });
  if (!neu && lstatSync(pfad, { throwIfNoEntry: false })) return vorhanden();
  const s = randomBytes(32).toString('hex');
  const tmp = join(dirname(pfad), `.${basename(pfad)}.tmp.${process.pid}.${randomBytes(6).toString('hex')}`);
  try {
    writeFileSync(tmp, `${s}\n`, { flag: 'wx', mode: 0o600 });
    if (neu) renameSync(tmp, pfad);
    else linkSync(tmp, pfad);
  } catch (err) {
    if (!neu && (err as NodeJS.ErrnoException).code === 'EEXIST') return vorhanden(); // gleichzeitig angelegt
    throw err;
  } finally {
    rmSync(tmp, { force: true });
  }
  return s;
}

// Dienststart: Anlage darf den Start nie verhindern. Scheitert sie, Warnung (ohne Schlüssel) und die Schreib-API bleibt gesperrt.
// Rückgabe für httpHandler: liest die Datei je Anfrage frisch, damit `schluessel-link --neu` ohne Neustart gilt.
export function schluesselBeimStart(worktrees: string, log: (s: string) => void): () => string | undefined {
  const pfad = schluesselPfad(worktrees);
  try {
    stelleSchluesselSicher(pfad);
  } catch (err) {
    log(`Warnung: Schlüssel der Status-Seite nicht nutzbar (${(err as Error).message.split('\n')[0]}); Einstellungen und Update-Knöpfe bleiben gesperrt`);
  }
  return () => liesSchluessel(pfad);
}

// `node src/main.ts schluessel-link [WORKFLOW.md] [--neu]`: genau eine Zeile auf stdout, Fehler auf stderr (ohne Schlüssel), Exit 1.
export function schluesselLinkCli(args: string[], o: { standardWorkflow: string; aus?: (s: string) => void; fehler?: (s: string) => void }): number {
  const aus = o.aus ?? ((s: string) => void process.stdout.write(`${s}\n`));
  const fehler = o.fehler ?? ((s: string) => console.error(s));
  const fremd = args.filter((a) => a.startsWith('-') && a !== '--neu');
  const pfade = args.filter((a) => !a.startsWith('-'));
  if (fremd.length || pfade.length > 1) {
    fehler('Aufruf: dirigent schluessel-link [WORKFLOW.md] [--neu]');
    return 1;
  }
  try {
    const { e } = ladeWorkflow(pfade[0] ?? o.standardWorkflow);
    const s = stelleSchluesselSicher(schluesselPfad(e.worktrees), args.includes('--neu'));
    aus(`http://127.0.0.1:${e.port}/#k=${s}`);
    return 0;
  } catch (err) {
    fehler(`schluessel-link: ${(err as Error).message.split('\n')[0]}`);
    return 1;
  }
}
