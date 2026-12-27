// Läuft als Session-Benutzer A (src/als-benutzer.ts helfer): der Dienst liest und schreibt in A's Bereich nur hierüber.
// Pfade nur unter HOME von A (= agent/, von alsA gesetzt), vor dem Zugriff per realpath geprüft; letzte Komponente nie über einen Symlink
// (O_NOFOLLOW), nur reguläre Dateien (fstat). Ausgabe: eine Zeile JSON auf stdout, Fehler als {"fehler": …} mit Exit 1. Nur node:*-Importe.
// ponytail: zwischen Prüfung und Zugriff kann nur A selbst Pfade tauschen, und der Helfer läuft als A; mehr als A sieht er also nie.
import { createHash } from 'node:crypto';
import { closeSync, constants, existsSync, fstatSync, lstatSync, mkdirSync, openSync, readdirSync, readSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve, sep } from 'node:path';

const LISTE_MAX = 10_000;
const LIES_MAX = 32 * 1024 * 1024;
const STDIN_MAX = 64 * 1024 * 1024;

class Fehler extends Error {}
// Echter Pfad (Elternordner aufgelöst, letzte Komponente nicht): muss unter der Wurzel liegen, bei auchWurzel darf er sie selbst sein.
function imBereich(p: string, auchWurzel = false): string {
  const wurzel = realpathSync(process.env.HOME || '/nonexistent');
  if (!p.startsWith('/')) throw new Fehler(`${p}: Pfad nicht absolut`);
  if (p.split('/').includes('..')) throw new Fehler(`${p}: .. nicht erlaubt`);
  const abs = resolve(p);
  let d = dirname(abs);
  const rest: string[] = [basename(abs)];
  while (!existsSync(d)) { rest.unshift(basename(d)); d = dirname(d); }
  const echt = join(realpathSync(d), ...rest);
  if (echt === wurzel ? !auchWurzel : !echt.startsWith(wurzel + sep)) throw new Fehler(`${p}: außerhalb des Agenten-Bereichs`);
  return echt;
}
function oeffne(p: string, flags: number) {
  let fd: number;
  try { fd = openSync(p, flags | constants.O_NOFOLLOW | constants.O_NONBLOCK, 0o600); } catch (err) {
    if (['ELOOP', 'ENXIO'].includes((err as NodeJS.ErrnoException).code ?? '')) throw new Fehler(`${p}: keine reguläre Datei`);
    throw err;
  }
  if (!fstatSync(fd).isFile()) { closeSync(fd); throw new Fehler(`${p}: keine reguläre Datei`); }
  return fd;
}
function lies(p: string, max: number): Buffer {
  const fd = oeffne(p, constants.O_RDONLY);
  try {
    const teile: Buffer[] = [];
    let n = 0;
    for (;;) {
      const b = Buffer.alloc(Math.min(65_536, max + 1 - n));
      const r = readSync(fd, b, 0, b.length, null);
      if (r === 0) return Buffer.concat(teile, n);
      teile.push(b.subarray(0, r));
      if ((n += r) > max) throw new Fehler(`${p}: größer als ${max} Bytes`);
    }
  } finally { closeSync(fd); }
}
// hash darf mehr: der Dienst prüft pnpm-lock.yaml bis 64 MB (arbeitsplatz.ts LOCK_MAX), über stdout geht nur die Prüfsumme.
const HASH_MAX = 64_000_000;
const grenze = (x: string | undefined, max = LIES_MAX) => {
  const n = Number(x);
  if (!Number.isSafeInteger(n) || n < 0 || n > max) throw new Fehler(`Grenze ${x} ungültig (0…${max})`);
  return n;
};
function stdin(): Buffer {
  const teile: Buffer[] = [];
  let n = 0;
  const b = Buffer.alloc(65_536);
  for (;;) {
    let r: number;
    try { r = readSync(0, b, 0, b.length, null); } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'EAGAIN') { Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 5); continue; }
      if ((err as NodeJS.ErrnoException).code === 'EOF') break;
      throw err;
    }
    if (r === 0) break;
    teile.push(Buffer.from(b.subarray(0, r)));
    if ((n += r) > STDIN_MAX) throw new Fehler(`stdin größer als ${STDIN_MAX} Bytes`);
  }
  return Buffer.concat(teile, n);
}

function fuehreAus(befehl: string | undefined, args: string[]): unknown {
  const [p, x] = args;
  if (!p) throw new Fehler('Pfad fehlt');
  switch (befehl) {
    case 'lies': return { inhalt: lies(imBereich(p), grenze(x)).toString('base64') };
    case 'hash': {
      const f = imBereich(p);
      return { hash: lstatSync(f, { throwIfNoEntry: false }) ? createHash('sha256').update(lies(f, grenze(x, HASH_MAX))).digest('hex') : '-' };
    }
    case 'liste': {
      // Fehlt der Ordner, ist die Liste leer. readdir folgt auch einem Symlink in der letzten Komponente: darum den ganz aufgelösten Pfad noch einmal prüfen.
      const ort = imBereich(p, true);
      if (!lstatSync(ort, { throwIfNoEntry: false })) return { eintraege: [] };
      const d = imBereich(realpathSync(ort), true);
      const eintraege = readdirSync(d, { withFileTypes: true });
      if (eintraege.length > LISTE_MAX) throw new Fehler(`${p}: mehr als ${LISTE_MAX} Einträge`);
      // mtime (ms, lstat): der Dienst erkennt daran alte Ablage-Dateien und schon verarbeitete Ergebnisse.
      return { eintraege: eintraege.map((x) => ({ name: x.name, typ: x.isFile() ? 'datei' : x.isDirectory() ? 'ordner' : x.isSymbolicLink() ? 'link' : 'anderes',
        mtime: lstatSync(join(d, x.name), { throwIfNoEntry: false })?.mtimeMs ?? 0 })) };
    }
    // rename folgt keinem Symlink: ein Link wird selbst umbenannt. Beide Pfade unter HOME.
    case 'verschiebe': if (!x) throw new Fehler('Ziel fehlt'); renameSync(imBereich(p), imBereich(x)); return { ok: true };
    case 'schreibe': {
      const inhalt = stdin();
      const fd = oeffne(imBereich(p), constants.O_WRONLY | constants.O_CREAT | constants.O_TRUNC);
      try { writeFileSync(fd, inhalt); } finally { closeSync(fd); }
      return { ok: true };
    }
    // rm folgt keinen Symlinks: ein Link wird selbst entfernt, nicht sein Ziel.
    case 'loesche': rmSync(imBereich(p), { recursive: true, force: true }); return { ok: true };
    case 'mkdir': mkdirSync(imBereich(p), { recursive: true, mode: 0o700 }); return { ok: true };
    default: throw new Fehler(`unbekannter Befehl ${befehl}`);
  }
}

try {
  process.stdout.write(`${JSON.stringify(fuehreAus(process.argv[2], process.argv.slice(3)))}\n`);
} catch (err) {
  process.stdout.write(`${JSON.stringify({ fehler: (err as Error).message })}\n`);
  process.exitCode = 1;
}
