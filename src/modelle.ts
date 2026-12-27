import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { basename, join } from 'node:path';
import { gesperrteWorkflowEnvs, rollenVon, type Einstellungen } from './config.ts';
import { ohneToken } from './prozess.ts';
import { agyHuelle, alsA, laufAlsA, stoppeScopeA } from './als-benutzer.ts';
import { scopeArgs } from './lauf.ts';
import { ANBIETER_PFADE, hatProgramm, prueferBwrapArgs, prueferHeim } from './pruefer.ts';

// Angebot je Anbieter für das Modell-Feld der Einstellungen. Nur auf Anfrage der Oberfläche (bzw. einmal nach init),
// nie im Takt. Fehler gehen nur als feste Kategorie hinaus, nie als roher CLI- oder Servertext.
export type AngebotFehlerArt = 'nicht_verbunden' | 'zeitlimit' | 'fehler';
export type AngebotEintrag = { modelle: string[]; fehler?: AngebotFehlerArt; hinweis?: 'feste_aliasse' };
const ZUSTAENDE = ['bereit', 'nicht_angemeldet', 'nicht_installiert', 'unbekannt'] as const;
export type PrueferZustand = (typeof ZUSTAENDE)[number];
export const zustandAus = (text: string | undefined): PrueferZustand => ZUSTAENDE.find((z) => z === text?.trim()) ?? 'unbekannt';
export type PrueferName = 'claude' | 'codex' | 'agy';
export type Angebot = { claude: AngebotEintrag; codex: AngebotEintrag; agy: AngebotEintrag; lokal: Record<string, AngebotEintrag> };

const FRIST_MS = 5_000;
const MAX_BYTES = 256 * 1024;
// codex debug models liefert je Modell auch die vollen Anweisungstexte (am 18.12. gemessen: rund 0,9 MB für 13 Modelle).
const MAX_BYTES_PROZESS = 4 * 1024 * 1024;
const CACHE_MS = 60_000;
const FEHLER_CACHE_MS = 10_000;
const MAX_CACHE = 12;
const MAX_NAMEN = 200;
const NAME = /^[A-Za-z0-9][\w.:/@-]{0,99}$/;
// ponytail: claude hat keinen Listen-Befehl; feste Aliasse, Verbindung ungeprüft.
const CLAUDE_ALIASSE = ['opus', 'sonnet', 'haiku', 'fable'];

class AngebotFehler extends Error {
  art: AngebotFehlerArt;
  constructor(art: AngebotFehlerArt) { super(art); this.art = art; }
}
const artVon = (err: unknown): AngebotFehlerArt => (err instanceof AngebotFehler ? err.art : 'fehler');

const namen = (liste: unknown, key?: string): string[] => {
  if (!Array.isArray(liste)) throw new AngebotFehler('fehler');
  const gut = liste.filter((n): n is string => typeof n === 'string' && NAME.test(n) && !(key && n.includes(key)));
  return [...new Set(gut)].slice(0, MAX_NAMEN);
};

// Kindprozess nach dem Muster von befehl() (src/prozess.ts): eigene Prozessgruppe, harte Frist für die ganze Gruppe,
// Pipes schließen, gelesene Bytes begrenzt; das Promise schließt in jedem Fall genau einmal ab. Keine Shell.
export type LaufFn = (programm: string, args: string[], o: { env: Record<string, string | undefined>; fristMs: number; signal: AbortSignal }) => Promise<string>;
export const lauf: LaufFn = (programm, args, o) => new Promise((ok, nein) => {
  if (o.signal.aborted) return nein(new AngebotFehler('fehler'));
  const kind = spawn(programm, args, { cwd: tmpdir(), env: o.env, detached: true, stdio: ['ignore', 'pipe', 'ignore'] });
  const teile: Buffer[] = [];
  let bytes = 0;
  let fertig = false;
  const ende = (err?: AngebotFehler) => {
    if (fertig) return;
    fertig = true;
    clearTimeout(frist);
    o.signal.removeEventListener('abort', ab);
    // Immer die ganze Gruppe beenden, auch nach Exit 0: ein Nachkomme mit geschlossenen Pipes liefe sonst unbemerkt weiter.
    if (kind.pid) try { process.kill(-kind.pid, 'SIGKILL'); } catch {}
    kind.stdout.destroy();
    if (err) nein(err); else ok(Buffer.concat(teile).toString('utf8'));
  };
  const ab = () => ende(new AngebotFehler('fehler'));
  const frist = setTimeout(() => ende(new AngebotFehler('zeitlimit')), o.fristMs);
  o.signal.addEventListener('abort', ab);
  kind.stdout.on('data', (b: Buffer) => {
    if ((bytes += b.length) > MAX_BYTES_PROZESS) ende(new AngebotFehler('fehler'));
    else teile.push(b);
  });
  kind.on('error', (err: NodeJS.ErrnoException) => ende(new AngebotFehler(err.code === 'ENOENT' ? 'nicht_verbunden' : 'fehler')));
  kind.on('close', (code) => ende(code === 0 ? undefined : new AngebotFehler('fehler')));
});

// Lokaler Endpunkt: GET <url>/models, data[].id. Die Frist umfasst auch den Antwortkörper; der Körper ist begrenzt.
async function holeLokal(url: string, key: string | undefined, d: { fetch: typeof fetch; fristMs: number }, signal: AbortSignal) {
  const zeit = AbortSignal.timeout(d.fristMs);
  try {
    const res = await d.fetch(`${url.replace(/\/+$/, '')}/models`, {
      headers: key ? { Authorization: `Bearer ${key}` } : undefined,
      redirect: 'error',
      signal: AbortSignal.any([signal, zeit]),
    });
    if (!res.ok) throw new AngebotFehler(res.status === 401 || res.status === 403 ? 'nicht_verbunden' : 'fehler');
    const leser = res.body?.getReader();
    const teile: Uint8Array[] = [];
    let bytes = 0;
    for (;;) {
      const stueck = await leser?.read();
      if (!stueck || stueck.done) break;
      if ((bytes += stueck.value.length) > MAX_BYTES) { void leser!.cancel().catch(() => {}); throw new AngebotFehler('fehler'); }
      teile.push(stueck.value);
    }
    const daten = JSON.parse(Buffer.concat(teile).toString('utf8')) as { data?: { id?: unknown }[] };
    return namen(Array.isArray(daten?.data) ? daten.data.map((m) => m?.id) : null, key);
  } catch (err) {
    if (zeit.aborted) throw new AngebotFehler('zeitlimit');
    const code = (err as { cause?: { code?: string } })?.cause?.code;
    throw err instanceof AngebotFehler ? err : new AngebotFehler(code === 'ECONNREFUSED' || code === 'ENOTFOUND' ? 'nicht_verbunden' : 'fehler');
  }
}

const holeCodex = async (d: { lauf: LaufFn; fristMs: number }, env: Record<string, string | undefined>, signal: AbortSignal) => {
  const text = await d.lauf('codex', ['debug', 'models'], { env, fristMs: d.fristMs, signal });
  let daten: { models?: { slug?: unknown; visibility?: unknown }[] };
  try { daten = JSON.parse(text); } catch { throw new AngebotFehler('fehler'); }
  return namen(Array.isArray(daten?.models) ? daten.models.filter((m) => m?.visibility === 'list').map((m) => m.slug) : null);
};

// agy models: je Zeile "<id>\t<Anzeigename>" auf stdout. Nicht angemeldet (oder Schlüsselbund nicht erreichbar): Exit 1 → fehler.
const holeAgy = async (d: { lauf: LaufFn; fristMs: number }, env: Record<string, string | undefined>, signal: AbortSignal) => {
  const text = await d.lauf('agy', ['models'], { env, fristMs: d.fristMs, signal });
  return namen(text.split('\n').filter((z) => z.includes('\t')).map((z) => z.split('\t')[0]));
};

// Anmeldung als Prüfer, dieselben Statusbefehle wie doctor, hier aber asynchron (doctor blockiert). Ausgewertet wird nur ein festes Wort auf
// stdout: Scheitern sudo, systemd-run oder bwrap vorher, fehlt es (→ unbekannt) und wird nicht als fehlende Anmeldung gelesen.
// ponytail: Exit 1 des Programms = nicht angemeldet, wie in doctor; ein interner Fehler mit Exit 1 sähe gleich aus (nur Anzeige, der genannte
// Login-Befehl zeigt dann den echten Fehler).
const PRUEFER_STATUS: Record<PrueferName, [programm: string, args: string]> = { claude: ['claude', 'auth status'], codex: ['codex', 'login status'], agy: ['agy', 'login --status'] };
export const statusSkript = (programm: string, args: string) => `command -v ${programm} >/dev/null 2>&1 || { echo nicht_installiert; exit 0; }; ${programm} ${args} >/dev/null 2>&1; case $? in 0) echo bereit;; 1) echo nicht_angemeldet;; *) echo unbekannt;; esac`;
async function holePrueferZustand(name: PrueferName, e: Pick<Einstellungen, 'als_benutzer' | 'agent_bereich'>, d: { lauf: LaufFn; fristMs: number; env: Record<string, string | undefined> }, env: Record<string, string | undefined>, signal: AbortSignal) {
  const [programm, args] = PRUEFER_STATUS[name];
  let huelle = e.als_benutzer && name === 'agy' ? agyHuelle(e) : [];
  if (!e.als_benutzer) {
    // Ohne als_benutzer in der Prüfer-Hülle mit dem Prüfer-Heim, wie beim Prüfen selbst. Fehlt dort der Ordner, startet und entsteht nichts.
    const heim = prueferHeim(d.env);
    if (!existsSync(join(heim, ANBIETER_PFADE[name][0]))) return [hatProgramm(programm, d.env.PATH) ? 'nicht_angemeldet' : 'nicht_installiert'];
    huelle = ['bwrap', ...prueferBwrapArgs({ home: homedir(), uid: process.getuid?.(), cwd: heim, anbieter: name, heim, env }), '--'];
  }
  const [befehl, ...rest] = [...huelle, 'sh', '-c', statusSkript(programm, args)];
  return [(await d.lauf(befehl, rest, { env, fristMs: d.fristMs, signal })).trim()];
}

// als_benutzer: codex/agy laufen als A (dessen Logins zählen), über alsA aus / in einem kurzen Scope von A. Der Dienst darf A's Prozesse
// nicht beenden: bei Frist, Fehler oder brichAb() stoppt er den Scope über A's systemctl. Ausgabegrenze wie oben, Fehler nur als Kategorie.
let angebotNr = 0;
const laufVonA = (e: Pick<Einstellungen, 'als_benutzer' | 'agent_bereich'>, laufA: typeof laufAlsA, stoppe: typeof stoppeScopeA): LaufFn => async (programm, args, o) => {
  if (o.signal.aborted) throw new AngebotFehler('fehler');
  const scope = `dirigent-angebot-${basename(programm)}-${Date.now()}-${++angebotNr}`;
  const stop = () => stoppe(e, scope).catch(() => {});
  o.signal.addEventListener('abort', stop, { once: true });
  // RuntimeMaxSec: systemd beendet den Scope selbst, auch wenn er erst nach dem Stop entsteht. Der Stop läuft unten im Hintergrund.
  const start = scopeArgs(scope, programm, args);
  start.splice(start.indexOf('--'), 0, '-p', 'RuntimeMaxSec=30');
  try { return await laufA(alsA(e, 'systemd-run', start, { cwd: '/' }), MAX_BYTES_PROZESS, o.fristMs); } catch (err) {
    const m = (err as Error).message;
    throw new AngebotFehler(/Timeout/.test(m) ? 'zeitlimit' : /Exit 127\b|Failed to find executable/.test(m) ? 'nicht_verbunden' : 'fehler');
  } finally {
    o.signal.removeEventListener('abort', stop);
    // Auch nach Erfolg: ein Hintergrundprozess von codex/agy bliebe sonst im Scope; ein Stop auf einen schon leeren Scope scheitert still.
    void stop();
  }
};

export type AngebotDeps = { lauf?: LaufFn; laufA?: typeof laufAlsA; stoppeA?: typeof stoppeScopeA; fetch?: typeof fetch; env?: Record<string, string | undefined>; fristMs?: number; jetzt?: () => number };
type ModellEinstellungen = Pick<Einstellungen, 'modell' | 'modell_bau' | 'effort' | 'effort_bau' | 'zweitmeinung' | 'rollen' | 'benachrichtigung' | 'als_benutzer' | 'agent_bereich'>;

// Eine Instanz je Dienst (main.ts) bzw. je init-Lauf. Cache 60 s (Fehler 10 s), höchstens 8 Einträge,
// eine laufende Abfrage je Schlüssel wird geteilt. brichAb() beendet alle laufenden Abfragen samt Kindprozessen; danach startet keine neue.
export function modellAngebot(deps: AngebotDeps = {}) {
  const d = { lauf, fetch, env: process.env, fristMs: FRIST_MS, jetzt: Date.now, ...deps };
  const cache = new Map<string, { bis: number; wert: Promise<AngebotEintrag> }>();
  const laufende = new Set<AbortController>();
  let aus = false;

  // Nur fertige Einträge verdrängen (älteste zuerst); laufende Abfragen bleiben geteilt, auch über der Grenze.
  const kuerze = () => {
    for (const [k, v] of cache) {
      if (cache.size <= MAX_CACHE) break;
      if (v.bis !== Infinity) cache.delete(k);
    }
  };

  const gemerkt = (schluessel: string, hole: (signal: AbortSignal) => Promise<string[]>): Promise<AngebotEintrag> => {
    if (aus) return Promise.resolve({ modelle: [], fehler: 'fehler' });
    const alt = cache.get(schluessel);
    if (alt && alt.bis > d.jetzt()) return alt.wert;
    cache.delete(schluessel);
    const ac = new AbortController();
    laufende.add(ac);
    const eintrag = {
      bis: Infinity,
      wert: hole(ac.signal).then((modelle): AngebotEintrag => ({ modelle }), (err): AngebotEintrag => ({ modelle: [], fehler: artVon(err) })),
    };
    void eintrag.wert.then((w) => {
      laufende.delete(ac);
      eintrag.bis = d.jetzt() + (w.fehler ? FEHLER_CACHE_MS : CACHE_MS);
      kuerze();
    });
    cache.set(schluessel, eintrag);
    kuerze();
    return eintrag.wert;
  };

  const cliVon = (e: Pick<Einstellungen, 'als_benutzer' | 'agent_bereich'>) => (e.als_benutzer ? { ...d, lauf: laufVonA(e, d.laufA ?? laufAlsA, d.stoppeA ?? stoppeScopeA) } : d);

  // Zustand eines Prüfers für die Seite „Verbindungen“ (anmeldung.ts), immer frisch: Vor und nach einer Anmeldung zählt kein gemerkter Wert.
  async function prueferZustand(name: PrueferName, e: ModellEinstellungen): Promise<PrueferZustand> {
    cache.delete(`pruefer\n${name}`);
    const w = await gemerkt(`pruefer\n${name}`, (signal) => holePrueferZustand(name, e, cliVon(e), ohneToken(gesperrteWorkflowEnvs(e)), signal));
    return zustandAus(w.modelle[0]);
  }

  // e: frisch geladene, geprüfte WORKFLOW. lokal-Ziele kommen nur von dort (rollenVon), nie aus der Anfrage.
  async function angebot(e: ModellEinstellungen, nur?: readonly ('codex' | 'agy' | 'lokal')[]): Promise<Angebot> {
    const env = ohneToken(gesperrteWorkflowEnvs(e));
    const r = rollenVon(e);
    const ziele = new Map<string, { url: string; keyEnv?: string }>();
    for (const x of [
      { anbieter: r.planer.anbieter, url: r.planer.url, keyEnv: r.planer.api_key_env },
      { anbieter: r.pruefer?.anbieter, url: r.pruefer?.url, keyEnv: r.pruefer?.api_key_env },
      ...r.zweitmeinung.map((p) => ({ anbieter: p.name, url: p.url, keyEnv: p.api_key_env })),
    ]) if (x.anbieter === 'lokal' && x.url) ziele.set(`${x.url}\n${x.keyEnv ?? ''}`, { url: x.url, keyEnv: x.keyEnv });

    const lokalListe = (!nur || nur.includes('lokal') ? [...ziele] : []).map(([schluessel, z]) => {
      const key = z.keyEnv ? d.env[z.keyEnv] : undefined;
      return gemerkt(`lokal\n${schluessel}`, async (signal) => {
        if (z.keyEnv && !key) throw new AngebotFehler('nicht_verbunden');
        return holeLokal(z.url, key, d, signal);
      }).then((w) => [z.url, w] as const);
    });
    const cli = cliVon(e);
    // nur: Anbieter, die abgefragt werden dürfen (Installer: nur konfigurierte); ohne Angabe alle (Status-Seite, wie bisher).
    const nicht: AngebotEintrag = { modelle: [], fehler: 'nicht_verbunden' };
    const [codex, agy, lokalErg] = await Promise.all([
      !nur || nur.includes('codex') ? gemerkt('codex', (signal) => holeCodex(cli, env, signal)) : nicht,
      !nur || nur.includes('agy') ? gemerkt('agy', (signal) => holeAgy(cli, env, signal)) : nicht,
      Promise.all(lokalListe),
    ]);
    const lokal: Record<string, AngebotEintrag> = {};
    // ponytail: dieselbe URL mit zwei Key-Variablen: der erste Eintrag ohne Fehler gewinnt.
    for (const [url, w] of lokalErg) if (!lokal[url] || lokal[url].fehler) lokal[url] = w;
    return {
      claude: { modelle: [...CLAUDE_ALIASSE], hinweis: 'feste_aliasse' },
      codex,
      agy,
      lokal,
    };
  }

  const brichAb = () => {
    aus = true;
    for (const ac of laufende) ac.abort();
    laufende.clear();
    cache.clear();
  };
  return { angebot, prueferZustand, brichAb };
}
