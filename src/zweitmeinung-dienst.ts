// Zweitmeinung im Dienst. Die Session (in der Hülle ohne D-Bus und ohne Anbieter-Logins) legt mit bin/zweitmeinung.sh nur ein Signal ab:
// <ablage>/.zweitmeinung-anfrage mit einer Kennung. Der Dienst erkennt es im Sekunden-Takt ihrer Laufüberwachung (lauf.ts), nimmt ALLES
// andere (Ticket, Ablage, Prüfer, Modelle, Argumente) aus seinem eigenen Zustand, startet src/pruefer.ts zweitmeinung als asynchronen
// Kindprozess und schreibt <ablage>/.zweitmeinung-antwort („Kennung, Exit-Code, Meldung“). Aus der Anfrage übernimmt er nur die Kennung.
// Grenze: bei isolation = "docker-sperre" ist die Session nicht auf ihre Ablage beschränkt (Unfallschutz, keine Sicherheitsgrenze, docs/referenz.de.md „Docker-Sperre“);
// der Weg macht dort nichts schlechter. Mit "streng" kann sie nur noch ihre eigene Ablage beschreiben und keinen Prüfer selbst starten.
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { aktuellerHash, alsA, bereich, codeVon, helfer, laufAlsA, nodeVon, stoppeScopeA, teileEnv } from './als-benutzer.ts';
import { ablageZugriff, pfade } from './arbeitsplatz.ts';
import { bereinigeKommentar } from './bereinige.ts';
import type { Einstellungen } from './config.ts';
import { scopeArgs } from './lauf.ts';
import { planMarke, prueferHeim } from './pruefer.ts';
import { ohneToken, schreibeAtomar } from './prozess.ts';

export const ANFRAGE = '.zweitmeinung-anfrage';
export const ANTWORT = '.zweitmeinung-antwort';
const KENNUNG = /^[A-Za-z0-9-]{1,64}$/;
const ANFRAGE_MAX = 256; // Bytes
const PRUEFER_TS = join(dirname(dirname(fileURLToPath(import.meta.url))), 'src', 'pruefer.ts');

export type ZmErgebnis = { code: number; meldung: string };
export type ZmKind = { ende: Promise<ZmErgebnis>; stoppe(): void }; // ende wird nie abgelehnt
export type ZmIo = {
  liesAnfrage(): Promise<string | null>; // Kennung der gültigen Anfrage, sonst null
  planHash(): Promise<string>; // Hash der aktuellen Plandatei ('-' ohne Plan)
  schreibeAntwort(text: string): Promise<void>;
  start(): ZmKind;
};

// Ein Wächter je Session. takt() im Sekunden-Takt, stopp() bei Session-Ende, Drain-Ende und Dienststopp.
// Schlüssel = Sitzung + Hash der Plandatei: dieselbe Planversion liefert die vorhandene Antwort (kein zweiter Prüferlauf, auch bei
// Wiederholung), eine neue Planversion eine neue Zweitmeinung (die laufende alte wird verworfen). Je Session höchstens ein Prüferlauf.
export function zweitmeinungWaechter(o: { sitzung: string; io: ZmIo; fristMs: number; abstandMs?: number; jetzt?: () => number }) {
  const jetzt = o.jetzt ?? Date.now;
  let aus = false, besetzt = false, letzte = -Infinity;
  let lauf: { key: string; kennungen: string[]; kind: ZmKind; bis: number } | null = null;
  const fertig = new Map<string, ZmErgebnis>();
  const beantwortet = new Map<string, string>(); // Kennung → Schlüssel, für den die Antwort schon geschrieben ist
  const antworte = async (kennung: string, key: string, r: ZmErgebnis) => {
    beantwortet.set(kennung, key);
    try { await o.io.schreibeAntwort(`${kennung}\n${r.code}\n${r.meldung}\n`); } catch { beantwortet.delete(kennung); } // der nächste Takt versucht es noch einmal
  };
  const beginne = (key: string, kennung: string) => {
    const kind = o.io.start();
    const l = { key, kennungen: [kennung], kind, bis: jetzt() + o.fristMs };
    lauf = l;
    void kind.ende.then(async (r) => {
      if (lauf !== l || aus) return; // veraltet (andere Planversion, Frist, Session vorbei): Antwort verwerfen
      // Bindung vor dem Veröffentlichen erneut prüfen: Planwechsel kurz vor Kindende ohne Zwischentakt.
      let jetztKey = '';
      try { jetztKey = `${o.sitzung}:${await o.io.planHash()}`; } catch { /* unten verworfen */ }
      if (lauf !== l || aus) return;
      if (jetztKey !== key) { lauf = null; return; } // der nächste Takt startet zur neuen Version
      lauf = null;
      fertig.set(key, r);
      for (const k of l.kennungen) await antworte(k, key, r);
    });
  };
  async function takt() {
    if (aus || besetzt || jetzt() - letzte < (o.abstandMs ?? 0)) return;
    besetzt = true;
    letzte = jetzt();
    try {
      if (lauf && jetzt() > lauf.bis) {
        const l = lauf;
        lauf = null;
        l.kind.stoppe();
        const r = { code: 1, meldung: 'CODEX FEHLT: Frist des Dienstes überschritten' };
        fertig.set(l.key, r);
        for (const k of l.kennungen) await antworte(k, l.key, r);
      }
      const k = await o.io.liesAnfrage();
      if (aus || !k) return;
      const key = `${o.sitzung}:${await o.io.planHash()}`;
      if (beantwortet.get(k) === key) return; // Datei liegt noch, Antwort steht schon
      if (lauf && lauf.key !== key) { const alt = lauf; lauf = null; alt.kind.stoppe(); } // neue Planversion
      if (lauf) { if (lauf.kennungen.length < 8 && !lauf.kennungen.includes(k)) lauf.kennungen.push(k); return; }
      const r = fertig.get(key);
      if (r) await antworte(k, key, r); else beginne(key, k);
    } catch { /* der nächste Takt */ } finally { besetzt = false; }
  }
  return {
    takt: () => takt(), // ruft der Dienst ohne Warten; Tests warten darauf
    stopp() { aus = true; lauf?.kind.stoppe(); lauf = null; },
    // nur Tests
    laeuft: () => lauf !== null,
  };
}

// Nummer statt Dateiname: das Archivieren (1-plan.md → 1-plan.md.gesendet) ist kein Planwechsel; Inhalt getrimmt wie die Marke.
export const planSchluessel = (n: number, inhalt: string) => createHash('sha256').update(String(n)).update('\0').update(inhalt.trim()).digest('hex').slice(0, 32);

// Die neueste Planversion: wie neuestePlanDatei in pruefer.ts (Ablage vor Dienst-Zustand bei gleicher Nummer).
export function neuesterPlan(ablage: string[], spuren: string[]): { n: number; quelle: 'ablage' | 'spuren'; name: string } | null {
  let best: { n: number; quelle: 'ablage' | 'spuren'; name: string } | null = null;
  const scan = (namen: string[], re: RegExp, quelle: 'ablage' | 'spuren') => {
    for (const f of namen) {
      const m = re.exec(f);
      const n = m ? Number(m[1] ?? 1) : 0;
      if (m && n > (best?.n ?? 0)) best = { n, quelle, name: f };
    }
  };
  scan(ablage, /^1-plan(?:-(\d+))?\.md$/, 'ablage');
  scan(spuren, /^1-plan(?:-(\d+))?\.md\.gesendet$/, 'spuren');
  return best;
}

const letzteZeile = (aus: string) => bereinigeKommentar(aus.split('\n').map((z) => z.trim()).filter(Boolean).at(-1) ?? '').replace(/[\x00-\x1f\x7f]/g, ' ').slice(0, 300);

// Kindprozesse außerhalb von als_benutzer: beim Exit des Dienstes alle beenden (Prozessgruppe), nie verwaist.
const gruppen = new Set<number>();
let exitHaken = false;

// Wächter für eine Session dieses Tickets. env: die Umgebung, die der Dienst der Session ohnehin gibt (er hat sie aus seinem Zustand gebaut);
// davon gehen nur DIRIGENT_PLAN_*, _SPUREN, _KONTEXT, _PRUEFER und _PRUEFER_DATEI an den Prüfer.
// sperreEnv: Namen, die der Prüfer nicht erben darf (alle Tokens und Schlüssel); geheim: die Schlüssel der Zweitmeinungs-Prüfer (lokal).
export function zweitmeinungFuerSession(o: { e: Einstellungen; ticket: string; env: Record<string, string>; sperreEnv: string[]; geheim?: Record<string, string>; sitzung: string; fristS?: number }) {
  const { e, ticket } = o;
  const { worktree, ablage, zustand } = pfade(e, ticket);
  const z = ablageZugriff(e);
  const fristS = o.fristS ?? ((Number(process.env.DIRIGENT_PRUEFER_BUDGET_S) || 590) + 30);
  const nutzen = Object.fromEntries(Object.entries(o.env).filter(([k]) => /^DIRIGENT_(PLAN_[A-Z_]+|SPUREN|KONTEXT|PRUEFER|PRUEFER_DATEI)$/.test(k)));
  const ueberschreiber = Object.fromEntries(['DIRIGENT_CODEX', 'DIRIGENT_AGY', 'DIRIGENT_CLAUDE'].flatMap((k) => (process.env[k] ? [[k, process.env[k]!]] : [])));
  const plan = async () => {
    const p = neuesterPlan((await z.liste(ablage)).map((x) => x.name), existsSync(zustand) ? readdirSync(zustand) : []);
    if (!p) return null;
    const inhalt = p.quelle === 'ablage' ? await z.lies(join(ablage, p.name), 1_000_000) : readFileSync(join(zustand, p.name));
    return { n: p.n, inhalt: inhalt.toString() };
  };
  const io: ZmIo = {
    async liesAnfrage() {
      const f = join(ablage, ANFRAGE);
      if ((await z.da(f))?.typ !== 'datei') return null; // kein Symlink, kein Ordner, kein FIFO
      let text: string;
      try { text = (await z.lies(f, ANFRAGE_MAX)).trim(); } catch { return null; } // über 256 Byte oder keine reguläre Datei
      return KENNUNG.test(text) ? text : null;
    },
    async planHash() {
      const p = await plan();
      // Planversion = Nummer UND Inhalt der Plandatei (wie die Marke plan-sha256 in fuehreZweitmeinungAus): geänderter Plan → neue Zweitmeinung.
      return p ? planSchluessel(p.n, p.inhalt) : '-';
    },
    async schreibeAntwort(text) {
      // Prüfer ausgefallen: Die Session schreibt die Zweitmeinung selbst (Subagent). Ohne die Marke hielte dirigent sie für veraltet.
      const p = text.split('\n')[1] === '1' ? await plan() : null;
      if (p) text += `Ersatz-Zweitmeinung: Diese Zeile unverändert als letzte Zeile in die Datei schreiben:\n${planMarke(p.inhalt)}\n`;
      const ziel = join(ablage, ANTWORT);
      if (!e.als_benutzer) { schreibeAtomar(ziel, text); return; }
      await helfer(e, 'schreibe', [`${ziel}.tmp`], text);
      await z.benenne(`${ziel}.tmp`, ziel);
    },
    start() {
      const argv = ['zweitmeinung', ablage];
      if (e.als_benutzer) {
        const hash = aktuellerHash(e);
        const scope = `dirigent-${ticket}-zm-${Date.now()}-${hash}`;
        const { env, geheim } = teileEnv({ ...nutzen, ...ueberschreiber, DIRIGENT_OHNE_SYSTEMD: '1', DIRIGENT_PRUEFER_HEIM: bereich(e).agent, DIRIGENT_EIGENER_KLON: '1' });
        Object.assign(geheim, o.geheim);
        const aufruf = alsA(e, 'systemd-run', scopeArgs(scope, nodeVon(e), [join(codeVon(e, hash), 'src', 'pruefer.ts'), ...argv]), { env, geheim: Object.keys(geheim).length ? geheim : undefined, cwd: worktree, hash });
        const stop = () => { void stoppeScopeA(e, scope).catch(() => {}); };
        const ende = laufAlsA(aufruf, 1024 * 1024, (fristS + 30) * 1000).then(
          (aus) => ({ code: 0, meldung: letzteZeile(aus) }),
          (err) => { stop(); return { code: 1, meldung: letzteZeile((err as { aus?: string }).aus ?? '') || 'CODEX FEHLT: Prüfer als A gescheitert' }; },
        );
        // ponytail: ein Stop vor dem Anlegen des Scopes scheitert; darum nach 10 s noch einmal (wie lauf.ts beende).
        return { ende, stoppe: () => { stop(); setTimeout(stop, 10_000).unref(); } };
      }
      // Als Dienst-Benutzer: eigene Prozessgruppe; DIRIGENT_OHNE_SYSTEMD, weil der Prüfer schon außerhalb der Session-Hülle läuft.
      const kind = spawn(process.execPath, [PRUEFER_TS, ...argv], {
        cwd: worktree, detached: true, stdio: ['ignore', 'pipe', 'ignore'],
        env: { ...ohneToken(o.sperreEnv), ...nutzen, ...ueberschreiber, ...(o.geheim ?? {}), DIRIGENT_OHNE_SYSTEMD: '1', DIRIGENT_PRUEFER_HEIM: prueferHeim() },
      });
      if (kind.pid) {
        gruppen.add(kind.pid);
        if (!exitHaken) { exitHaken = true; process.on('exit', () => { for (const g of gruppen) try { process.kill(-g, 'SIGKILL'); } catch {} }); }
      }
      let aus = '';
      kind.stdout.setEncoding('utf8').on('data', (t: string) => { aus = (aus + t).slice(-8192); });
      const ende = new Promise<ZmErgebnis>((ok) => {
        kind.on('error', (err) => ok({ code: 1, meldung: letzteZeile(`CODEX FEHLT: Prüfer nicht startbar: ${err.message}`) }));
        kind.on('close', (code) => {
          if (kind.pid) gruppen.delete(kind.pid);
          ok({ code: code === 0 ? 0 : 1, meldung: letzteZeile(aus) });
        });
      });
      const stoppe = () => {
        if (!kind.pid) return;
        const toete = (s: NodeJS.Signals) => { try { process.kill(-kind.pid!, s); } catch {} };
        toete('SIGTERM');
        setTimeout(() => toete('SIGKILL'), 5_000).unref();
      };
      return { ende, stoppe };
    },
  };
  return zweitmeinungWaechter({ sitzung: o.sitzung, io, fristMs: fristS * 1000, abstandMs: e.als_benutzer ? 3000 : 0 });
}
