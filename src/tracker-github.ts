// GitHub-Tracker (tracker.typ = "github"): dünne Hülle um den Datei-Tracker. Maßgeblich ist das lokale Protokoll unter
// <worktrees>/.dirigent/github/ (tickets.json mit den gestarteten Issues, Titel und Beschreibung wie beim Start festgehalten,
// tickets/<ID>.jsonl mit Kommentaren und Status). Im Takt kein GitHub-Aufruf; GitHub bekommt nur Spiegel (Kommentar, Schließen bei
// „fertig“), deren Fehler nie werfen. Gestartet wird nur über das Dashboard (neue/starte/modus/brichAb, verdrahtet in Schritt 3c).
// reporter ist immer leer: „FREIGABE:“ in einer Issue-Beschreibung zählt nie. Freigaben kommen nur vom Dashboard-Login.
// Repo-Bindung: <ordner>/repo hält das Repo des ersten Starts fest; ein anderes Repo in WORKFLOW.md braucht ein neues worktrees-Verzeichnis,
// sonst erbte GH-123 Zustand, Worktree und Export eines fremden GH-123.
// Laufzeit-Importe nur node:* und tracker-datei.ts (Boot-Pfad ohne node_modules, wie der Datei-Tracker).
import { execFile } from 'node:child_process';
import { closeSync, constants, linkSync, lstatSync, mkdirSync, openSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { ohneToken } from './prozess.ts';
import type { DateiTrackerKonfig, GithubTrackerKonfig } from './config.ts';
import { aendereStatusUnterSperre, bearbeiteTickets, dateiTracker, ticketIds } from './tracker-datei.ts';
import type { Ticket } from './youtrack.ts';

export type Gh = (args: string[]) => Promise<string>;
export type SpiegelFehler = { zeit: number; aktion: string; text: string };
// Fehler mit HTTP-Status (409 Konflikt, 400 Eingabe, 502 GitHub nicht erreichbar); 3c übersetzt sie in AktionFehler.
const fehler = (status: number, text: string) => Object.assign(new Error(text), { status });

const MAX_KOMMENTAR = 60_000; // GitHub nimmt bis 65 536 Zeichen
// ponytail: der Text geht als ein Argument an gh; Linux begrenzt ein Argument auf 128 KiB, daher zusätzlich auf Bytes kürzen.
const MAX_BYTES = 120_000;
const GEKUERZT = '\n\n… (gekürzt, vollständig im lokalen Protokoll von dirigent)';
const kuerze = (text: string) => {
  let s = text.slice(0, MAX_KOMMENTAR);
  while (Buffer.byteLength(s) > MAX_BYTES) s = s.slice(0, Math.floor(s.length * 0.9));
  return s === text ? text : s + GEKUERZT;
};

// Anriss eines Issues für die Start-Liste: nur zur Ansicht, gestartet wird mit dem vollen Text.
const ANRISS = 300;
// Vertraut sind nur Besitzer und Mitglieder; jeder andere, fehlende oder unbekannte Wert gilt als fremd.
const VERTRAUT = ['OWNER', 'MEMBER'];
// updated_at, wie GitHub es liefert.
const STAND = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/;

const ghEcht: Gh = (args) => new Promise((ok, nein) => {
  execFile('gh', args, { env: ohneToken(), timeout: 15_000, maxBuffer: 10 * 1024 * 1024, encoding: 'utf8' }, (err, aus, fehlerAus) => {
    if (err) nein(new Error(`gh ${args.slice(0, 3).join(' ')}: ${(fehlerAus || err.message).trim().slice(0, 300)}`));
    else ok(aus);
  });
});

export const githubOrdner = (worktrees: string) => join(worktrees, '.dirigent', 'github');
export const lokalKonfig = (k: GithubTrackerKonfig, worktrees: string): DateiTrackerKonfig => ({
  typ: 'datei', datei: join(githubOrdner(worktrees), 'tickets.json'), projekt: k.projekt, bot_logins: k.bot_logins,
  bereit: k.bereit, laeuft: k.laeuft, review: k.review, blockiert: k.blockiert, fertig: k.fertig, abgebrochen: k.abgebrochen,
});

const repoDatei = (worktrees: string) => join(githubOrdner(worktrees), 'repo');
function liesBindung(worktrees: string): string | null {
  const p = repoDatei(worktrees);
  let fd: number;
  try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW); } catch (err) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'ENOENT') return null;
    throw code === 'ELOOP' ? new Error(`${p}: Symlink abgewiesen`) : err;
  }
  try { return readFileSync(fd, 'utf8').trim(); } finally { closeSync(fd); }
}
export function pruefeRepoBindung(k: GithubTrackerKonfig, worktrees: string) {
  const gebunden = liesBindung(worktrees);
  if (gebunden !== null && gebunden !== k.repo) {
    throw new Error(`Repo-Wechsel braucht ein neues worktrees-Verzeichnis (gebunden an ${gebunden}, konfiguriert ${k.repo})`);
  }
}
// Beim ersten Start schreiben: tmp vollständig schreiben, dann per link exklusiv veröffentlichen (EEXIST, wenn ein anderer schneller war;
// dann gilt dessen Bindung und wird geprüft). Nie überschreiben.
export function bindeRepo(k: GithubTrackerKonfig, worktrees: string) {
  if (liesBindung(worktrees) !== null) return pruefeRepoBindung(k, worktrees);
  mkdirSync(githubOrdner(worktrees), { recursive: true });
  const tmp = join(githubOrdner(worktrees), `.repo.${randomBytes(8).toString('hex')}.tmp`);
  const fd = openSync(tmp, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644);
  try {
    try { writeFileSync(fd, `${k.repo}\n`); } finally { closeSync(fd); }
    try { linkSync(tmp, repoDatei(worktrees)); } catch (err) {
      if ((err as NodeJS.ErrnoException)?.code !== 'EEXIST') throw err;
    }
  } finally {
    try { unlinkSync(tmp); } catch {}
  }
  pruefeRepoBindung(k, worktrees);
}

export function githubTracker(k: GithubTrackerKonfig, worktrees: string, o: { gh?: Gh; warn?: (s: string) => void } = {}) {
  const { gh = ghEcht, warn = () => {} } = o;
  const lk = lokalKonfig(k, worktrees);
  const lokal = dateiTracker(lk);
  const id = (n: number) => `${k.projekt}-${n}`;
  const nr = (ticket: string) => {
    const n = ticket.slice(k.projekt.length + 1);
    if (!ticket.startsWith(`${k.projekt}-`) || !/^[1-9]\d*$/.test(n)) throw new Error(`ungültige Ticket-ID: ${ticket}`);
    return n;
  };
  const link = (ticket: string) => `https://github.com/${k.repo}/issues/${nr(ticket)}`;
  const json = async (args: string[]) => JSON.parse(await gh(args));
  // Vor dem ersten Start gibt es tickets.json noch nicht: dann keine Tickets (der Datei-Tracker selbst verlangt die Datei).
  const ohneListe = () => !lstatSync(lk.datei, { throwIfNoEntry: false });
  const ohneReporter = (l: Ticket[]) => l.map((t) => ({ ...t, reporter: '' }));
  let letzterSpiegelFehler: SpiegelFehler | null = null;
  const spiegel = async (aktion: string, args: string[]) => {
    try { await gh(args); } catch (err) {
      letzterSpiegelFehler = { zeit: Date.now(), aktion, text: (err as Error).message.slice(0, 300) };
      warn(`GitHub-Spiegel ${aktion} gescheitert: ${letzterSpiegelFehler.text}`);
    }
  };
  const gestartet = () => new Set(ticketIds(lk));

  return {
    link,
    letzterSpiegelFehler: () => letzterSpiegelFehler,
    phaseFeldDa: async () => false,
    setzePhase: async (_ticket: string, _phase: string) => {},
    kandidaten: async () => (ohneListe() ? [] : ohneReporter(await lokal.kandidaten())),
    wartende: async () => (ohneListe() ? [] : ohneReporter(await lokal.wartende())),
    staende: async (ids: string[]) => (ohneListe() ? [] : ohneReporter(await lokal.staende(ids))),
    kommentare: (ticket: string) => lokal.kommentare(ticket),
    async setzeStatus(ticket: string, status: string) {
      await lokal.setzeStatus(ticket, status);
      if (status === k.fertig) {
        await spiegel(`schließen ${ticket}`, ['api', '-X', 'PATCH', `repos/${k.repo}/issues/${nr(ticket)}`, '-f', 'state=closed', '-f', 'state_reason=completed']);
      }
    },
    async kommentiere(ticket: string, text: string) {
      await lokal.kommentiere(ticket, text);
      await spiegel(`Kommentar ${ticket}`, ['api', '-X', 'POST', `repos/${k.repo}/issues/${nr(ticket)}/comments`, '-f', `body=${kuerze(text)}`]);
    },
    // Folgeticket für die Inbetriebnahme (dirigent.ts), wie in youtrack.ts: Issue im selben Repo, hier nicht gestartet. Gesucht wird die Kennung
    // als letzte Zeile in Issues des eigenen Logins. ponytail: die 100 neuesten (PRs zählen mit), Anlegen und Suchen liegen Minuten auseinander.
    async sucheFolge(kennung: string): Promise<string | undefined> {
      const ich = (await json(['api', 'user']))?.login;
      if (typeof ich !== 'string' || !ich) throw new Error('GitHub: eigenes Login nicht lesbar');
      const roh = await json(['api', `repos/${k.repo}/issues?state=all&creator=${encodeURIComponent(ich)}&sort=created&direction=desc&per_page=100`]);
      if (!Array.isArray(roh)) throw new Error('GitHub: Liste erwartet');
      const i = roh.find((x) => !x.pull_request && x.user?.login === ich && String(x.body ?? '').trimEnd().split('\n').at(-1) === kennung);
      return i && id(i.number);
    },
    async legeFolgeAn(_original: string, titel: string, text: string): Promise<string> {
      let n: unknown;
      try { n = (await json(['api', '-X', 'POST', `repos/${k.repo}/issues`, '-f', `title=${titel}`, '-f', `body=${text}`]))?.number; } catch (err) {
        // Nur die eigene Meldung von gh direkt nach dem Befehl zählt: Bei einem Zeitablauf steht dort der ganze Aufruf samt Titel und Text.
        throw Object.assign(err as Error, { nichtAngelegt: /^gh api -X POST: gh: .*\(HTTP 4\d\d\)/.test((err as Error).message) });
      }
      if (!Number.isSafeInteger(n)) throw new Error('GitHub: Antwort ohne Issue-Nummer');
      return id(n as number);
    },
    // Der Verweis #<n> im Text genügt: GitHub zeigt ihn am Original an.
    verknuepfe: async (_original: string, _folge: string) => {},
    // doctor und init (installieren): angemeldet, Repo erreichbar, Issues an, Schreibrecht. Rückgabe: Standard-Zweig des Repos (Vorschlag in init).
    async pruefe(sprache: 'de' | 'en' = 'de'): Promise<string> {
      await gh(['auth', 'status']);
      const r = await json(['api', `repos/${k.repo}`]);
      if (r?.has_issues !== true) throw new Error(sprache === 'en' ? `${k.repo}: issues are switched off (Settings → General → Features → Issues)` : `${k.repo}: Issues sind ausgeschaltet (Settings → General → Features → Issues)`);
      if (r?.permissions?.push !== true) throw Object.assign(new Error(`${k.repo}: der gh-Login des Dienstes hat kein Schreibrecht`), { keinPush: true }); // doctor erklärt es je Sprache
      return typeof r?.default_branch === 'string' ? r.default_branch : '';
    },
    // Offene Issues ohne lokalen Start, ohne Pull Requests. ponytail: eine Seite; mehr = true heißt „nur die ersten 100“.
    async neue() {
      const roh = await json(['api', `repos/${k.repo}/issues?state=open&per_page=100`]);
      if (!Array.isArray(roh)) throw new Error('GitHub: Liste erwartet');
      const schon = gestartet();
      return {
        issues: roh.filter((i) => !i.pull_request && !schon.has(id(i.number))).map((i) => {
          const text = [...String(i.body ?? '')]; // nach Zeichen, damit kein Emoji zerschnitten wird
          return {
            n: i.number as number, id: id(i.number), titel: String(i.title ?? ''), url: link(id(i.number)),
            updated_at: String(i.updated_at ?? ''), autor: String(i.user?.login ?? ''), author_association: String(i.author_association ?? ''),
            fremd: !VERTRAUT.includes(i.author_association), text: text.slice(0, ANRISS).join(''), gekuerzt: text.length > ANRISS,
          };
        }),
        mehr: roh.length === 100,
      };
    },
    // GitHub-Abrufe vor jeder Sperre; jeder Abruffehler → 502, nie eine leere Vorgängerliste. Unter der Sperre erneut geprüft.
    // stand: updated_at aus der Liste, die der Mensch vor sich hatte. Fehlt es oder ist das Issue inzwischen neuer → 409 (veraltet), nichts
    // gestartet; gespeichert wird genau das hier gelesene Issue.
    // ponytail: updated_at hat Sekunden-Auflösung; eine zweite Änderung in derselben Sekunde wie die angezeigte fiele nicht auf.
    async starte(n: number, modus: 'plan' | 'auto', stand: unknown) {
      if (!Number.isSafeInteger(n) || n < 1 || (modus !== 'plan' && modus !== 'auto')) throw fehler(400, 'Issue-Nummer oder Modus ungültig');
      const veraltet = () => Object.assign(fehler(409, 'Issue wurde seit der Anzeige geändert, bitte neu ansehen'), { veraltet: true });
      if (typeof stand !== 'string' || !STAND.test(stand)) throw veraltet();
      const ticket = id(n);
      let issue, vor;
      try {
        issue = await json(['api', `repos/${k.repo}/issues/${n}`]);
        // Eine Seite genügt: GitHub erlaubt höchstens 50 Vorgänger. Ohne --slurp, das kennt gh erst ab 2.48 (Ubuntu 24.04 liefert 2.45).
        vor = await json(['api', `repos/${k.repo}/issues/${n}/dependencies/blocked_by?per_page=100`]);
      } catch (err) { throw fehler(502, `GitHub: ${(err as Error).message.slice(0, 300)}`); }
      if (!issue || typeof issue !== 'object' || !Array.isArray(vor) || vor.length >= 100) throw fehler(502, 'GitHub: unerwartete Antwort');
      if (issue.pull_request) throw fehler(409, `${ticket} ist ein Pull Request`);
      if (issue.state !== 'open') throw fehler(409, `${ticket} ist nicht offen`);
      if (issue.updated_at !== stand) throw veraltet();
      // Geschlossene Vorgänger gelten als erledigt und werden nicht gespeichert. Ein offener aus einem anderen Repo lässt sich hier nie
      // starten: Konflikt mit Hinweis, statt ihn als gleichnamiges GH-n dieses Repos zu deuten.
      const offen = vor.filter((v: any) => v?.state === 'open');
      const fremd = offen.find((v: any) => !String(v?.repository_url ?? '').toLowerCase().endsWith(`/repos/${k.repo}`) || !Number.isSafeInteger(v?.number));
      if (fremd) throw fehler(409, `${ticket} hängt von einem offenen Issue in einem anderen Repo ab: ${String(fremd.html_url ?? fremd.repository_url ?? '?').slice(0, 200)}`);
      const vorgaenger = [...new Set<string>(offen.map((v: any) => id(v.number)))];
      pruefeRepoBindung(k, worktrees);
      bindeRepo(k, worktrees);
      return bearbeiteTickets(lk, (liste) => {
        if (liste.some((t) => t.id === ticket)) throw fehler(409, `${ticket} ist schon gestartet`);
        const ungestartet = vorgaenger.find((v) => !liste.some((t) => t.id === v));
        if (ungestartet) throw fehler(409, `erst ${ungestartet} starten (${ticket} hängt davon ab)`);
        return { liste: [...liste, { id: ticket, titel: String(issue.title ?? ''), beschreibung: issue.body ?? '', agent: modus, vorgaenger }], ergebnis: { id: ticket } };
      });
    },
    modus(ticket: string, modus: 'plan' | 'auto', erwartet: 'plan' | 'auto') {
      if (modus !== 'plan' && modus !== 'auto') throw fehler(400, 'Modus ungültig');
      pruefeRepoBindung(k, worktrees);
      bearbeiteTickets(lk, (liste) => {
        const t = liste.find((x) => x.id === ticket);
        if (!t || t.agent !== erwartet) throw fehler(409, `${ticket}: Modus ist nicht (mehr) „${erwartet}“`);
        return { liste: liste.map((x) => (x.id === ticket ? { ...x, agent: modus } : x)), ergebnis: undefined };
      });
    },
    brichAb(ticket: string, erwartetStatus: string) {
      pruefeRepoBindung(k, worktrees);
      if (!gestartet().has(ticket)) throw fehler(409, `${ticket} ist nicht gestartet`);
      aendereStatusUnterSperre(lk, ticket, (status) => {
        if (status !== erwartetStatus || ![k.bereit, k.laeuft, k.blockiert, k.review].includes(status)) {
          throw fehler(409, `${ticket} steht auf „${status}“, erwartet „${erwartetStatus}“: Abbruch nicht möglich`);
        }
        return k.abgebrochen;
      });
    },
  };
}
