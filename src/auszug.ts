// Auszug eines Commits für das Code-Review: die Dateien des geprüften Commits in einem Ordner des Dienstes, den die Session (mit als_benutzer)
// nur lesen kann. Bewusst ohne Checkout (read-tree -u, worktree add) und ohne git archive: Filter und Attribute (smudge, eol,
// working-tree-encoding, export-ignore) könnten Dateien verändern oder weglassen und Programme starten. Baum aus ls-tree, Inhalt byte-genau
// aus cat-file. Symlinks und Submodule werden nicht angelegt, nur genannt: ein Link könnte auf eine Datei zeigen, die A beschreiben kann.
import { execFile, spawn } from 'node:child_process';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { ohneToken } from './prozess.ts';
import type { Texte } from './texte.ts';
import { HART } from './uebernahme.ts';

export class AuszugFehler extends Error {}
export const GRENZEN = { dateien: 50_000, summe: 1_000_000_000, datei: 100_000_000, ms: 30_000 };
const NENNE_MAX = 100;
type Datei = { pfad: Buffer; id: string; groesse: number; modus: string };
const zeige = (p: Buffer) => JSON.stringify(p.toString('utf8').slice(0, 200));

// Einträge aus `ls-tree -r -z -l`: „<modus> <typ> <id> <größe>\t<pfad>\0“; Pfade bleiben Bytes (auch ohne gültiges UTF-8).
export function leseBaum(roh: Buffer, T: Texte, grenzen = GRENZEN) {
  const dateien: Datei[] = [], links: Datei[] = [], submodule: string[] = [];
  let summe = 0;
  for (let i = 0; i < roh.length;) {
    const tab = roh.indexOf(9, i), ende = roh.indexOf(0, tab);
    const m = tab < 0 || ende < 0 ? null : /^(\d{6}) (blob|commit) ([0-9a-f]{40}) +(\d+|-)$/.exec(roh.subarray(i, tab).toString('latin1'));
    if (!m) throw new AuszugFehler('ls-tree');
    const [, modus, typ, id, groesse] = m;
    const pfad = roh.subarray(tab + 1, ende);
    i = ende + 1;
    // Der Import prüft solche Namen schon (fsck); hier hängt das Schreiben davon ab, darum noch einmal selbst.
    if (pfad.toString('latin1').split('/').some((t) => ['', '.', '..', '.git'].includes(t.toLowerCase()))) throw new AuszugFehler(T.auszugPfad(zeige(pfad)));
    if (typ === 'commit') submodule.push(`${zeige(pfad)}: Submodule ${id}`);
    else {
      const d = { pfad, id, groesse: Number(groesse), modus };
      if (d.groesse > grenzen.datei) throw new AuszugFehler(T.auszugDatei(zeige(pfad), grenzen.datei / 1e6));
      summe += d.groesse;
      (modus === '120000' ? links : dateien).push(d);
    }
    if (dateien.length + links.length + submodule.length > grenzen.dateien) throw new AuszugFehler(T.auszugAnzahl(grenzen.dateien));
    if (summe > grenzen.summe) throw new AuszugFehler(T.auszugSumme(grenzen.summe / 1e6));
  }
  return { dateien, links, submodule };
}

// Legt ziel neu an (vorher ganz entfernt) und gibt die ausgelassenen Einträge zurück. Jeder Fehler ist ein AuszugFehler, ziel ist dann weg.
// Vorhandene Namen (doppelter Eintrag, Datei und Ordner gleichen Namens, auf einem Dateisystem ohne Groß/Klein auch README und readme) scheitern.
export async function legeAuszug(repo: string, sha: string, ziel: string, T: Texte, grenzen = GRENZEN): Promise<string[]> {
  const env = { ...ohneToken(), ...HART, GIT_CONFIG_GLOBAL: '/dev/null' };
  const bis = Date.now() + grenzen.ms;
  let kind: ReturnType<typeof spawn> | undefined;
  // Eine Uhr für alles: sie beendet cat-file und lässt jedes Warten darauf enden (abbruch). Zwischen den Schritten prüft inDerZeit selbst.
  const zuSpaet = () => new AuszugFehler(T.auszugZeit(grenzen.ms / 1000));
  let brichAb: (err: Error) => void = () => {};
  const abbruch = new Promise<never>((_, nein) => { brichAb = nein; });
  abbruch.catch(() => {});
  const uhr = setTimeout(() => { kind?.kill('SIGKILL'); brichAb(zuSpaet()); }, grenzen.ms);
  const inDerZeit = () => { if (Date.now() >= bis) throw zuSpaet(); };
  let bei: Buffer | undefined;
  try {
    await rm(ziel, { recursive: true, force: true });
    const { stdout } = await promisify(execFile)('git', ['ls-tree', '-r', '-z', '-l', '--full-tree', sha],
      { cwd: repo, env, encoding: 'buffer', maxBuffer: 64 * 1024 * 1024, timeout: Math.max(1, bis - Date.now()), killSignal: 'SIGKILL' });
    const { dateien, links, submodule } = leseBaum(stdout, T, grenzen);
    // chmod nach dem Anlegen: Rechte unabhängig von der umask des Dienstes, A muss lesen können.
    await mkdir(ziel, { recursive: true });
    await chmod(ziel, 0o755);
    inDerZeit(); // sonst startete cat-file ohne laufende Uhr
    // Ab hier bis zum ersten Lesen kein await: endet cat-file, bevor jemand liest, verwirft Node die Ausgabe (gemessen, sporadisch).
    const k = spawn('git', ['cat-file', '--batch'], { cwd: repo, env, stdio: ['pipe', 'pipe', 'ignore'] });
    kind = k;
    k.on('error', brichAb);
    const ende = new Promise<number | null>((ok) => k.on('close', ok));
    k.stdin.on('error', () => {}); // EPIPE, wenn cat-file vorzeitig endet; der Leser unten merkt es
    k.stdin.end([...dateien, ...links].map((d) => `${d.id}\n`).join(''));
    const strom = k.stdout[Symbol.asyncIterator]() as AsyncIterator<Buffer>;
    let teile: Buffer[] = [], da = 0;
    const nimm = async (n: number) => {
      while (da < n) {
        const r = await Promise.race([strom.next(), abbruch]);
        if (r.done) throw new AuszugFehler('cat-file');
        teile.push(r.value);
        da += r.value.length;
      }
      const b = teile.length === 1 ? teile[0] : Buffer.concat(teile);
      teile = [b.subarray(n)];
      da = b.length - n;
      return b.subarray(0, n);
    };
    const inhalt = async (d: Datei) => {
      const kopf = `${d.id} blob ${d.groesse}\n`;
      if ((await nimm(kopf.length)).toString('latin1') !== kopf) throw new AuszugFehler('cat-file');
      const daten = await nimm(d.groesse + 1);
      if (daten[d.groesse] !== 10) throw new AuszugFehler('cat-file'); // jedes Objekt endet mit einem Zeilenumbruch
      return daten.subarray(0, d.groesse);
    };
    const wurzel = Buffer.from(`${ziel}/`);
    const ordner = new Set<string>();
    for (const d of dateien) {
      bei = d.pfad;
      const daten = await inhalt(d);
      inDerZeit();
      // Ordner einzeln und ohne recursive: liegt dort schon eine Datei, scheitert mkdir.
      for (let s = d.pfad.indexOf(47); s >= 0; s = d.pfad.indexOf(47, s + 1)) {
        const name = d.pfad.subarray(0, s).toString('latin1');
        if (ordner.has(name)) continue;
        const o = Buffer.concat([wurzel, d.pfad.subarray(0, s)]);
        await mkdir(o);
        await chmod(o, 0o755);
        ordner.add(name);
      }
      const f = Buffer.concat([wurzel, d.pfad]);
      await writeFile(f, daten, { flag: 'wx' });
      await chmod(f, d.modus === '100755' ? 0o755 : 0o644);
    }
    bei = undefined;
    const ausgelassen = submodule.slice(0, NENNE_MAX);
    for (const d of links) {
      const ziel = await inhalt(d);
      if (ausgelassen.length < NENNE_MAX) ausgelassen.push(`${zeige(d.pfad)}: Symlink → ${zeige(ziel)}`);
    }
    // Vollständig erst, wenn nichts mehr kommt und cat-file mit 0 endet.
    if (da || !(await Promise.race([strom.next(), abbruch])).done || (await Promise.race([ende, abbruch])) !== 0) throw new AuszugFehler('cat-file');
    inDerZeit();
    const mehr = submodule.length + links.length - ausgelassen.length;
    return mehr ? [...ausgelassen, `… +${mehr}`] : ausgelassen;
  } catch (err) {
    await rm(ziel, { recursive: true, force: true }).catch(() => {});
    if (Date.now() >= bis) throw zuSpaet(); // auch wenn ls-tree an seiner Frist scheitert
    if (err instanceof AuszugFehler) throw err;
    const code = String((err as NodeJS.ErrnoException).code ?? (err as Error).message.split('\n')[0]);
    throw new AuszugFehler(bei && ['EEXIST', 'ENOTDIR', 'EISDIR'].includes(code) ? T.auszugDoppelt(zeige(bei)) : code, { cause: err });
  } finally {
    clearTimeout(uhr);
    kind?.kill('SIGKILL');
    kind?.stdout?.destroy();
  }
}
