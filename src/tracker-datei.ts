// Datei-Tracker (tracker.typ = "datei", in v0.3 nur für die Demo): Tickets ohne YouTrack. Laufzeit-Importe nur node:* und texte.ts
// (das selbst nichts zur Laufzeit importiert), damit kein Paket aus node_modules nötig ist.
// tickets.json: [{ "id", "titel", "beschreibung"?, "reporter"?, "agent": "plan" | "auto", "vorgaenger"?: ["<ID>", …] }]. Geschrieben von der
// Demo-Anlage oder über bearbeiteTickets (Sperre tickets/tickets.sperre, atomar per tmp + rename).
// Daneben je Ticket tickets/<ID>.jsonl, nur angehängt, eine Zeile je Ereignis: { id, zeit, autor, text } (Kommentar) oder { id, zeit, status }.
// Status = letzte Status-Zeile, ohne eine „bereit“. Reihenfolge = Reihenfolge in der Datei; Ereignis-IDs zufällig, unabhängig von der Uhr.
// Schreiben je Ticket unter einer Sperre (tickets/<ID>.sperre, siehe mitSperre): Dienst und Demo-CLI dürfen gleichzeitig schreiben.
// Eine abgebrochene letzte Zeile (Absturz mitten im Schreiben, ohne Zeilenende) zählt beim Lesen nicht und wird vor dem nächsten
// Anhängen unter der Sperre abgeschnitten. Jede andere unlesbare Zeile ist ein Fehler mit Datei und Zeilennummer.
// Symlinks: tickets.json und die Ereignisdateien dürfen keine sein, tickets/ muss ein echtes Verzeichnis direkt neben tickets.json sein,
// geöffnet wird mit O_NOFOLLOW. Schutzziel: kein versehentliches Lesen/Schreiben außerhalb des Tracker-Ordners über einen Symlink an
// diesen drei Stellen. Bewusst NICHT Schutzziel (ponytail, Entscheid 18.12.2026): Symlinks in übergeordneten Verzeichnissen (legitim,
// z. B. verlinktes Home) und ein lokaler Angreifer, der den Tracker-Ordner desselben Benutzers während des Laufs umbaut; wer dort
// schreiben darf, hat die Rechte des Dienstes ohnehin. Nachrüsten (openat-Kette ab einem geprüften Verzeichnis-Deskriptor), falls
// typ = "datei" je außerhalb der Demo oder mit fremden Schreibern am Ordner betrieben wird.
import { randomBytes } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, ftruncateSync, lstatSync, mkdirSync, openSync, readFileSync, realpathSync, renameSync, rmdirSync, statSync, unlinkSync, writeFileSync, writeSync } from 'node:fs';
import { dirname, join } from 'node:path';
import type { DateiTrackerKonfig, Einstellungen } from './config.ts';
import { istFrage, V } from './texte.ts';
import type { Kommentar, Ticket } from './youtrack.ts';

type Eintrag = { id: string; titel: string; beschreibung: string; reporter: string; auto: boolean; vorgaenger: string[] };
// Ein Eintrag so, wie er in tickets.json steht.
export type RohEintrag = { id: string; titel: string; beschreibung?: string; reporter?: string; agent: 'plan' | 'auto'; vorgaenger?: string[] };
type Ereignis = { id: string; zeit: number } & ({ autor: string; text: string } | { status: string });

// Wie ticketMuster in config.ts (projekt ist dort auf [A-Za-z]\w* geprüft), ohne config.ts zu laden.
const pruefeId = (k: DateiTrackerKonfig, id: unknown) => {
  if (typeof id !== 'string' || !new RegExp(`^${k.projekt}-\\d+$`).test(id)) throw new Error(`ungültige Ticket-ID: ${String(id)}`);
  return id;
};
const statusWerte = (k: DateiTrackerKonfig) => [k.bereit, k.laeuft, k.review, k.blockiert, k.fertig, k.abgebrochen];
const symlinkFehler = (p: string, err: unknown): never => {
  throw (err as NodeJS.ErrnoException)?.code === 'ELOOP' ? new Error(`${p}: Symlink abgewiesen`) : err;
};

// Ereignis-Ordner: echtes Verzeichnis genau unter dirname(tickets.json); mit anlegen = true wird er bei Bedarf erzeugt.
function ordner(k: DateiTrackerKonfig, anlegen = false) {
  const o = join(dirname(k.datei), 'tickets');
  if (anlegen) mkdirSync(o, { recursive: true });
  const st = lstatSync(o, { throwIfNoEntry: false });
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isDirectory() || realpathSync(o) !== join(realpathSync(dirname(k.datei)), 'tickets')) {
    throw new Error(`${o}: kein echtes Verzeichnis neben ${k.datei} (Symlink abgewiesen)`);
  }
  return o;
}

// Fehlt tickets.json, ist das ein Fehler (Demo), außer mit fehltLeer (bearbeiteTickets beginnt dann mit einer leeren Liste).
function liesRoh(k: DateiTrackerKonfig, fehltLeer = false): unknown {
  let fd: number;
  try { fd = openSync(k.datei, constants.O_RDONLY | constants.O_NOFOLLOW); } catch (err) {
    if (fehltLeer && (err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    return symlinkFehler(k.datei, err);
  }
  try { return JSON.parse(readFileSync(fd, 'utf8')); } finally { closeSync(fd); }
}

function pruefeListe(k: DateiTrackerKonfig, liste: unknown): Eintrag[] {
  if (!Array.isArray(liste)) throw new Error(`${k.datei}: Liste erwartet`);
  const ids = new Set<string>();
  return liste.map((t, i) => {
    const ok = t && typeof t === 'object' && typeof t.titel === 'string' && t.titel && (t.agent === 'plan' || t.agent === 'auto')
      && ['beschreibung', 'reporter'].every((f) => t[f] === undefined || typeof t[f] === 'string')
      && (t.vorgaenger === undefined || Array.isArray(t.vorgaenger));
    if (!ok) throw new Error(`${k.datei}: Eintrag ${i + 1} ungültig`);
    const id = pruefeId(k, t.id);
    if (ids.has(id)) throw new Error(`${k.datei}: Ticket ${id} doppelt`);
    ids.add(id);
    const vorgaenger: string[] = (t.vorgaenger ?? []).map((v: unknown) => pruefeId(k, v));
    if (new Set(vorgaenger).size !== vorgaenger.length || vorgaenger.includes(id)) throw new Error(`${k.datei}: Eintrag ${i + 1}: vorgaenger ungültig`);
    return { id, titel: t.titel, beschreibung: t.beschreibung ?? '', reporter: t.reporter ?? '', auto: t.agent === 'auto', vorgaenger };
  });
}

const tickets = (k: DateiTrackerKonfig) => pruefeListe(k, liesRoh(k));
// IDs aus tickets.json; fehlt die Datei, leer (GitHub-Tracker vor dem ersten Start).
export const ticketIds = (k: DateiTrackerKonfig) => pruefeListe(k, liesRoh(k, true)).map((t) => t.id);

function ereignisse(k: DateiTrackerKonfig, id: string): Ereignis[] {
  pruefeId(k, id);
  const o = ordner(k);
  if (!o) return [];
  const f = join(o, `${id}.jsonl`);
  let fd: number;
  try { fd = openSync(f, constants.O_RDONLY | constants.O_NOFOLLOW); } catch (err) {
    if ((err as NodeJS.ErrnoException)?.code === 'ENOENT') return [];
    return symlinkFehler(f, err);
  }
  let zeilen: string[];
  try { zeilen = readFileSync(fd, 'utf8').split('\n'); } finally { closeSync(fd); }
  zeilen.pop(); // ohne Zeilenende: abgebrochen oder gerade im Schreiben, zählt (noch) nicht
  const gesehen = new Set<string>();
  return zeilen.map((z, i): Ereignis => {
    let e;
    try { e = JSON.parse(z); } catch { throw new Error(`${f}: Zeile ${i + 1} ist kein JSON`); }
    const kopf = e && typeof e === 'object' && typeof e.id === 'string' && /^[0-9a-f]{16}$/.test(e.id) && !gesehen.has(e.id) && Number.isFinite(e.zeit);
    const kommentar = typeof e?.autor === 'string' && typeof e?.text === 'string' && !('status' in e);
    const status = typeof e?.status === 'string' && statusWerte(k).includes(e.status) && !('text' in e) && !('autor' in e);
    if (!kopf || (!kommentar && !status)) throw new Error(`${f}: Zeile ${i + 1} ungültig`);
    gesehen.add(e.id);
    return e;
  });
}

const schlafe = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms);
// Sperre je Ticket: Verzeichnis tickets/<ID>.sperre, atomar per mkdir. Sie hält nur für Lesen und ein, zwei Anhänge (Millisekunden).
// Regel für Verwaiste (Absturz mit gehaltener Sperre): älter als SPERRE_VERWAIST_MS → entfernen und neu versuchen.
// ponytail: zwischen „alt“ erkennen und Entfernen kann ein zweiter Wartender dieselbe verwaiste Sperre entfernen, nachdem ein dritter sie
// frisch genommen hat; das braucht Absturz plus drei gleichzeitige Schreiber. Bei Bedarf PID-Datei mit Lebenszeichen-Prüfung.
const SPERRE_VERWAIST_MS = 30_000;
function mitSperre<R>(k: DateiTrackerKonfig, id: string, f: (o: string) => R, warteMs?: number): R {
  const o = ordner(k, true)!;
  return sperreUm(join(o, `${pruefeId(k, id)}.sperre`), () => f(o), warteMs);
}
function sperreUm<R>(sperre: string, f: () => R, warteMs = 5_000): R {
  for (const bis = Date.now() + warteMs; ; schlafe(10)) {
    try { mkdirSync(sperre); break; } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
      const alt = statSync(sperre, { throwIfNoEntry: false });
      if (alt && Date.now() - alt.mtimeMs > SPERRE_VERWAIST_MS) { try { rmdirSync(sperre); } catch {} continue; }
      if (Date.now() > bis) throw new Error(`${sperre}: gesperrt (länger als ${warteMs} ms)`);
    }
  }
  try { return f(); } finally { rmdirSync(sperre); }
}

// tickets.json lesen, ändern, schreiben unter der Sperre tickets/tickets.sperre (kollidiert nicht mit <ID>.sperre). f läuft synchron;
// wirft f oder ist die neue Liste ungültig, bleibt die Datei unverändert. Schreiben atomar: neue Datei im selben Ordner, fsync, rename.
export function bearbeiteTickets<R>(k: DateiTrackerKonfig, f: (liste: RohEintrag[]) => { liste: RohEintrag[]; ergebnis: R }, warteMs?: number): R {
  const o = ordner(k, true)!;
  return sperreUm(join(o, 'tickets.sperre'), () => {
    const alt = liesRoh(k, true);
    pruefeListe(k, alt);
    const { liste, ergebnis } = f(alt as RohEintrag[]);
    pruefeListe(k, liste);
    const tmp = join(dirname(k.datei), `.tickets.${randomBytes(8).toString('hex')}.tmp`);
    const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
    try {
      try { writeFileSync(fd, `${JSON.stringify(liste, null, 2)}\n`); fsyncSync(fd); } finally { closeSync(fd); } // writeFileSync schreibt vollständig
      renameSync(tmp, k.datei); // tickets.json als Symlink hat liesRoh schon abgewiesen
    } catch (err) {
      try { unlinkSync(tmp); } catch {}
      throw err;
    }
    return ergebnis;
  }, warteMs);
}

// Anhängen unter gehaltener Sperre: eine abgebrochene letzte Zeile erst abschneiden, dann alle Ereignisse in einem Schreibvorgang.
type Neu = { autor: string; text: string } | { status: string };
function schreibe(k: DateiTrackerKonfig, o: string, id: string, ...neu: Neu[]) {
  if (!tickets(k).some((t) => t.id === id)) throw new Error(`Ticket ${id} steht nicht in ${k.datei}`);
  for (const ereignis of neu) {
    if ('status' in ereignis ? !statusWerte(k).includes(ereignis.status) : typeof ereignis.text !== 'string' || !ereignis.autor) {
      throw new Error(`ungültiges Ereignis für ${id}`);
    }
  }
  const f = join(o, `${id}.jsonl`);
  let fd: number;
  try { fd = openSync(f, constants.O_RDWR | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o644); } catch (err) { return symlinkFehler(f, err); }
  try {
    if (!fstatSync(fd).isFile()) throw new Error(`${f}: keine reguläre Datei`);
    const roh = readFileSync(fd);
    if (roh.length && roh[roh.length - 1] !== 0x0a) ftruncateSync(fd, roh.lastIndexOf(0x0a) + 1);
    writeSync(fd, neu.map((ereignis) => `${JSON.stringify({ id: randomBytes(8).toString('hex'), zeit: Date.now(), ...ereignis })}\n`).join(''));
  } finally { closeSync(fd); }
}

// Ein Ereignis anhängen (Dienst und Demo-CLI). Nur für Tickets aus tickets.json, Status nur aus den sechs Werten der Konfiguration.
export function haengeAn(k: DateiTrackerKonfig, id: string, ereignis: { autor: string; text: string } | { status: string }) {
  mitSperre(k, id, (o) => schreibe(k, o, id, ereignis));
}

// Status unter der Sperre des Tickets wechseln: f sieht den Status, wie er beim Schreiben gilt, wirft bei Abweichung und liefert sonst den neuen.
// f sieht zusätzlich die Kommentare unter derselben Sperre (zweites Argument; bestehende Aufrufer ignorieren es).
export function aendereStatusUnterSperre(k: DateiTrackerKonfig, id: string, f: (status: string, ks: Kommentar[]) => string, warteMs?: number) {
  mitSperre(k, id, (o) => { const es = ereignisse(k, id); schreibe(k, o, id, { status: f(statusAus(k, es), kommentareAus(es)) }); }, warteMs);
}

const kommentareAus = (es: Ereignis[]): Kommentar[] => {
  // erstellt nie fallend (Uhren mehrerer Schreiber), die Reihenfolge bleibt die der Datei.
  let zeit = 0;
  return es.flatMap((e) => ('text' in e ? [{ text: e.text, erstellt: (zeit = Math.max(zeit, e.zeit)), autor: e.autor, id: e.id }] : []));
};
const statusAus = (k: DateiTrackerKonfig, es: Ereignis[]) => {
  const st = es.findLast((e) => 'status' in e);
  return st && 'status' in st ? st.status : k.bereit;
};

export function dateiTracker(k: DateiTrackerKonfig) {
  // Vorgänger mit lokalem Status; einer, der nicht in tickets.json steht, bekommt Status '' (der Kern hält den Nachfolger dann an).
  const alle = (): Ticket[] => {
    const liste = tickets(k);
    const status = new Map(liste.map((t) => [t.id, statusAus(k, ereignisse(k, t.id))]));
    return liste.map((t, i) => ({
      id: t.id, titel: t.titel, beschreibung: t.beschreibung, reporter: t.reporter, status: status.get(t.id)!,
      hatTag: true, auto: t.auto, erstellt: i + 1, vorgaenger: t.vorgaenger.map((id) => ({ id, status: status.get(id) ?? '' })),
    }));
  };
  const mit = (...status: string[]) => alle().filter((t) => status.includes(t.status));
  return {
    link: (id: string) => `#${id}`,
    kandidaten: async () => mit(k.bereit, k.laeuft),
    wartende: async () => mit(k.blockiert, k.review),
    staende: async (ids: string[]) => {
      for (const id of ids) pruefeId(k, id);
      return alle().filter((t) => ids.includes(t.id));
    },
    async setzeStatus(id: string, status: string) { haengeAn(k, id, { status }); },
    async kommentiere(id: string, text: string) { haengeAn(k, id, { autor: k.bot_logins[0], text }); },
    async kommentare(id: string): Promise<Kommentar[]> { return kommentareAus(ereignisse(k, id)); },
  };
}

// Plan-Freigabe ohne Tracker-Oberfläche (für `demo ok`), unter der Sperre des Tickets: Prüfen und Schreiben ohne fremdes Ereignis dazwischen.
// Offen ist sie, wenn der letzte Bot-Kommentar die Plan-Frage ist. Dann: „ok“ des ersten Freigabe-Logins, danach Status „bereit“.
// Steht nach der Frage schon ein „ok“ eines Freigabe-Logins (abgebrochener Vorlauf), wird nur der fehlende Status nachgeholt; steht der
// Status auch schon auf „bereit“, ist nichts mehr zu tun. Ein „ok“ steht so nie vor der Frage und gibt keine spätere Planversion frei.
export function gibPlanFrei(e: Pick<Einstellungen, 'tracker' | 'freigabe_logins'>, id: string, warteMs?: number) {
  const k = e.tracker;
  if (k.typ !== 'datei') throw new Error('Plan-Freigabe über die Datei gibt es nur bei tracker.typ = "datei"');
  const login = e.freigabe_logins[0];
  if (k.bot_logins.includes(login)) throw new Error(`Freigabe-Login ${login} ist zugleich Bot-Login`);
  if (!tickets(k).some((t) => t.id === id)) throw new Error(`Ticket ${id} steht nicht in ${k.datei}`);
  return mitSperre(k, id, (o): 'freigegeben' | 'status nachgeholt' | 'schon freigegeben' => {
    const es = ereignisse(k, id);
    const ks = kommentareAus(es);
    const status = statusAus(k, es);
    const frage = ks.findLastIndex((c) => k.bot_logins.includes(c.autor ?? '') && c.text.startsWith(V));
    if (frage < 0 || !istFrage(ks[frage].text, true)) throw new Error(`${id} wartet nicht auf eine Plan-Freigabe`);
    const ok = ks.slice(frage + 1).some((c) => e.freigabe_logins.includes(c.autor ?? '') && c.text.trim().toLowerCase() === 'ok');
    if (ok && status === k.bereit) return 'schon freigegeben';
    if (status !== k.blockiert) throw new Error(`${id} steht auf „${status}“, nicht auf „${k.blockiert}“: keine Plan-Freigabe offen`);
    if (!ok) schreibe(k, o, id, { autor: login, text: 'ok' });
    schreibe(k, o, id, { status: k.bereit });
    return ok ? 'status nachgeholt' : 'freigegeben';
  }, warteMs);
}

// Antwort aus dem Dashboard, unter der Sperre des Tickets: `pruefe` sieht Kommentare und Status so, wie sie beim Schreiben gelten, wirft
// bei jeder Abweichung und liefert sonst den Kommentar. Kommentar (erster Freigabe-Login) und Status „bereit“ gehen in EINEM
// Schreibvorgang in die Datei: kein Kommentar ohne Status nach einem Absturz des Prozesses. Die Prüfregeln liegen beim Aufrufer.
export function antworteUnterSperre(e: Pick<Einstellungen, 'tracker' | 'freigabe_logins'>, id: string, pruefe: (ks: Kommentar[], status: string) => string, warteMs?: number) {
  const k = e.tracker;
  if (k.typ !== 'datei') throw new Error('Antworten über die Datei gibt es nur bei tracker.typ = "datei"');
  const login = e.freigabe_logins[0];
  if (k.bot_logins.includes(login)) throw new Error(`Freigabe-Login ${login} ist zugleich Bot-Login`);
  mitSperre(k, id, (o) => {
    const es = ereignisse(k, id);
    schreibe(k, o, id, { autor: login, text: pruefe(kommentareAus(es), statusAus(k, es)) }, { status: k.bereit });
  }, warteMs);
}
