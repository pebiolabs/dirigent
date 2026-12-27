import { spawn } from 'node:child_process';
import { closeSync, constants, fstatSync, openSync, readSync, renameSync, rmSync, writeFileSync } from 'node:fs';

// Dateien, die eine Session schreiben kann (Ablage, Worktree): nie per Pfad öffnen. Kein Symlink (O_NOFOLLOW), kein FIFO-Hänger
// (O_NONBLOCK), am Deskriptor geprüft reguläre Datei. Sonst Fehler „keine reguläre Datei“.
// ponytail: nur die letzte Pfadkomponente; austauschbare Elternordner schließt erst ein eigener Session-Benutzer mit getrennten Bereichen.
function oeffneSicher(f: string, flags: number): number {
  let fd: number;
  try { fd = openSync(f, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600); } catch (err) {
    if (['ELOOP', 'ENXIO'].includes((err as NodeJS.ErrnoException).code ?? '')) throw new Error(`${f}: keine reguläre Datei`);
    throw err;
  }
  if (fstatSync(fd).isFile()) return fd;
  closeSync(fd);
  throw new Error(`${f}: keine reguläre Datei`);
}
export function liesSicher(f: string, max: number): Buffer {
  const fd = oeffneSicher(f, constants.O_RDONLY);
  try {
    // Hartes Limit auch, falls die Datei beim Lesen wächst: in Blöcken bis EOF, abweisen erst nach mehr als max Bytes.
    const teile: Buffer[] = [];
    let n = 0;
    for (;;) {
      const b = Buffer.alloc(Math.min(65_536, max + 1 - n));
      const r = readSync(fd, b, 0, b.length, null);
      if (r === 0) return Buffer.concat(teile, n);
      teile.push(b.subarray(0, r));
      n += r;
      if (n > max) throw new Error(`${f}: größer als ${max} Bytes`);
    }
  } finally { closeSync(fd); }
}
// Datei im Dienst-Zustand (Session ohne Schreibrecht) atomar ersetzen: neue Datei exklusiv anlegen, dann rename.
// Die alte Datei verschwindet erst mit dem Rename; ein Absturz davor lässt sie stehen.
export function schreibeAtomar(ziel: string, inhalt: string | Buffer) {
  const tmp = `${ziel}.${process.pid}.tmp`;
  rmSync(tmp, { force: true });
  writeFileSync(tmp, inhalt, { flag: 'wx', mode: 0o600 });
  renameSync(tmp, ziel);
}
export function schreibeSicher(f: string, text: string, anhaengen = false) {
  const fd = oeffneSicher(f, constants.O_WRONLY | constants.O_CREAT | (anhaengen ? constants.O_APPEND : constants.O_TRUNC));
  try { writeFileSync(fd, text); } finally { closeSync(fd); }
}

// gh-Tokens (Namen laut `gh help environment`): weder Sessions noch dirigents eigene gh/git-Aufrufe erben sie; gh nutzt das Login in ~/.config/gh.
export const GH_TOKEN_NAMEN = ['GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN'];
const gesperrteEnvs = new Set<string>(['YOUTRACK_TOKEN', 'YOUTRACK_API_TOKEN', ...GH_TOKEN_NAMEN]);
export const merkeTokenNamen = (namen: Iterable<string>) => {
  for (const k of namen) if (k) gesperrteEnvs.add(k);
};
export const gesperrteTokenNamen = (): string[] => [...gesperrteEnvs];

export const ohneToken = (extra: string[] = []) => {
  const env: Record<string, string | undefined> = { ...process.env };
  for (const k of gesperrteEnvs) delete env[k];
  for (const k of extra) if (k) delete env[k];
  return env;
};

// URLs (mit Passwort, etwa TEST_DATABASE_URL) aus Text entfernen, der in Fehlertexte oder Logs geht. Vor :// höchstens 32 Zeichen: Ohne
// Grenze wächst die Suche in langen Wörtern quadratisch, und eine Session könnte mit ihrer Ausgabe (bis 16 MB) den Dienst anhalten.
export const ohneUrl = (s: string) => s.replace(/[a-z0-9+.-]{0,32}:\/\/\S+/gi, '<URL>');
// Ausgabe begrenzt sammeln, ohne eine URL anzuschneiden: wird vorne gekürzt, fällt das angeschnittene erste Wort ganz weg (ein URL-Rest ohne
// Schema erkennte ohneUrl nicht mehr). Reicht das verworfene Wort bis ans Pufferende, merkt sich der Sammler das und verwirft auch die
// folgenden Chunks bis zum nächsten Leerraum. Erst danach ohneUrl, erst dann auf die Anzeigelänge kürzen.
// ponytail: ein einzelnes Wort länger als max verschwindet ganz; reicht für Fehlertexte.
export function sammler(max = 65_536) {
  let text = '', verwerfen = false;
  return {
    add(t: string) {
      if (verwerfen) {
        const i = t.search(/\s/);
        if (i < 0) return;
        t = t.slice(i);
        verwerfen = false;
      }
      const s = text + t;
      if (s.length <= max) { text = s; return; }
      const rest = s.slice(-max);
      const i = rest.search(/\s/);
      if (i < 0) { text = ''; verwerfen = true; } else text = rest.slice(i);
    },
    get text() { return text; },
  };
}

// Eine Shell oder git kann Kinder mit offenen Pipes hinterlassen. Die Frist gilt für die ganze Gruppe.
// zusatz: weitere Umgebung mit Geheimnissen (testdb_schema bekommt TEST_DATABASE_URL); dann wird die Ausgabe begrenzt gesammelt und vor
// dem Kürzen auf 500 Zeichen von URLs befreit. Ohne zusatz wie bisher.
export async function befehl(programm: string, args: string[], cwd: string, timeout = 60_000, shell?: string, zusatz?: Record<string, string>) {
  const kind = spawn(programm, args, { cwd, env: { ...ohneToken(), ...zusatz }, detached: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let aus = '', fehler = '';
  const geheim = sammler();
  const sammle = (t: string) => { if (zusatz) geheim.add(t); else fehler = (fehler + t).slice(-500); };
  const ende = () => (zusatz ? ohneUrl(geheim.text).slice(-500) : fehler);
  const name = shell ?? (programm === 'git' ? `git ${args.join(' ')}` : programm);
  return new Promise<string>((ok, nein) => {
    const abbrechen = (grund: string) => {
      if (kind.pid) try { process.kill(-kind.pid, 'SIGKILL'); } catch {}
      kind.stdout.destroy();
      kind.stderr.destroy();
      nein(new Error(`${name}: ${grund}`));
    };
    const frist = setTimeout(() => abbrechen(`Timeout nach ${timeout} ms`), timeout);
    kind.stdout.setEncoding('utf8').on('data', (text: string) => {
      if (shell) sammle(text);
      else if ((aus += text).length > 16 * 1024 * 1024) abbrechen('Ausgabe zu groß');
    });
    kind.stderr.setEncoding('utf8').on('data', sammle);
    kind.on('error', nein);
    kind.on('close', code => {
      clearTimeout(frist);
      if (code !== 0) nein(new Error(`${name} gescheitert (Exit ${code}): ${ende()}`));
      else ok(shell ? ende() : aus);
    });
  });
}
