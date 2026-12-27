// Freigabe-Aktionen der Status-Seite (GET /api/offen, POST /api/aktion), nur bei tracker.typ = "datei" (Demo) oder "github"; main.ts lädt
// das Modul nur dann. Bei github arbeitet alles auf dem lokalen Protokoll (lokalKonfig, vom Aufrufer übergeben: dieses Modul lädt
// tracker-github.ts nie zur Laufzeit), dazu POST /api/ticket für Start/Modus/Abbruch. Das Dashboard schreibt dieselben Kommentare
// wie die YouTrack-App (youtrack-workflow/dirigent-freigabe): „ok“, „ok“ plus je Bereich „FREIGABE: <bereich>“,
// „Änderung: …“ oder „Antwort: …“, dazu Status „bereit“. Die Wirkung entscheidet der unveränderte Kern.
// Was erlaubt ist, rechnet der Server aus dem Dienst-Zustand (zustand.json) und den Stoppzonen wie bauFreigegeben/stoppzonenTreffer,
// nie aus dem Fragetext: den schreibt die Session mit, sie könnte dort eine Plan-Frage oder eine Stoppzonen-Zeile fälschen.
import { existsSync, readFileSync } from 'node:fs';
import { join, relative, resolve } from 'node:path';
import { pfade } from './arbeitsplatz.ts';
import { basisZweig, type DateiTrackerKonfig, type Einstellungen } from './config.ts';
import { beschreibungVon, gueltigeFreigaben, verarbeite } from './dirigent.ts';
import { AktionFehler } from './status.ts';
import { bereichVon, festerBereich, ladeZonen, moeglicheBereiche, type Zone } from './stoppzonen.ts';
import { istFrage, istHalt, TEXTE, V } from './texte.ts';
import { aendereStatusUnterSperre, antworteUnterSperre, dateiTracker, ticketIds } from './tracker-datei.ts';
import type { githubTracker } from './tracker-github.ts';
import type { Kommentar, Ticket } from './youtrack.ts';
import { arbeitsPhase, liesZustand } from './zustand.ts';

const ARTEN = ['plan', 'plan_stoppzonen', 'text'] as const;
type Art = typeof ARTEN[number];

// Offene Frage eines Tickets oder undefined. Offen: Status „blockiert“ und der LETZTE Bot-Kommentar ist eine Frage. Eine Plan-Frage
// nur mit gespeichertem Plan in der Phase „freigabe“; Arten wie common.js: feste Zone → nur Text, offene Stoppzonen → nur
// „plan_stoppzonen“, sonst nur „plan“. Bereits gültige Freigaben (wie im Kern, auf einer Kopie des Zustands) zählen nicht als offen.
function offen(e: Einstellungen, t: Ticket, ks: Kommentar[], status: string, zonen: () => Zone[]) {
  const k = e.tracker;
  if (k.typ !== 'datei' || status !== k.blockiert) return undefined;
  const f = ks.findLast((c) => k.bot_logins.includes(c.autor ?? '') && c.text.startsWith(V));
  if (!f?.id || !istFrage(f.text)) return undefined;
  const basis = { ticket: t.id, titel: t.titel, frage: f.id, text: f.text };
  if (!istFrage(f.text, true)) return { ...basis, plan: false, plan_version: null, plan_hash: null, bereiche: [] as string[], arten: ['text'] as Art[] };
  const p = pfade(e, t.id);
  let z;
  try { z = liesZustand(join(p.zustand, 'zustand.json')); } catch { return undefined; } // kaputter Datensatz: der Kern hält ohnehin an
  if (!z?.plan || arbeitsPhase(z) !== 'freigabe') return undefined;
  const kopie = structuredClone(z);
  const rel = z.plan.dateien.map((d) => relative(p.worktree, resolve(p.worktree, d)));
  verarbeite(kopie, ks, e.freigabe_logins, k.bot_logins, moeglicheBereiche(rel, zonen())); // wie im Kern: nur Bereiche des Plans
  const fg = gueltigeFreigaben(kopie, beschreibungVon(t, e.freigabe_logins));
  const treffer = rel.flatMap((d): [string, boolean][] => {
    const b = bereichVon(d, zonen(), fg);
    return b ? [[b, festerBereich(d, zonen()) !== null]] : [];
  });
  const bereiche = [...new Set(treffer.filter(([, fest]) => !fest).map(([b]) => b))];
  const arten: Art[] = treffer.some(([, fest]) => fest) ? ['text'] : bereiche.length ? ['plan_stoppzonen', 'text'] : ['plan', 'text'];
  const planDatei = join(p.zustand, `${z.plan.zweit.replace('2-zweitmeinung', '1-plan')}.gesendet`);
  return {
    ...basis, plan: true, plan_version: z.plan.n, plan_hash: z.plan.hash, bereiche, arten,
    ...(existsSync(planDatei) ? { plan_text: readFileSync(planDatei, 'utf8') } : {}),
  };
}

// Wohin ein „Angehalten“-Ticket zurück darf: Status „blockiert“ und letzter Bot-Kommentar „Angehalten“ → bereit; review nur mit PR.
// Den PR kennt nur der Dienst-Zustand (zustand.json, Feld pr, vom Kern nach geprüfter PR-URL gesetzt, dirigent.ts findePr/aendere), nie ein Kommentar.
type Ziel = 'bereit' | 'review';
function zurueckZiele(e: Einstellungen, id: string, ks: Kommentar[], status: string): Ziel[] {
  const k = e.tracker;
  if (k.typ !== 'datei' || status !== k.blockiert) return [];
  const f = ks.findLast((c) => k.bot_logins.includes(c.autor ?? '') && c.text.startsWith(V));
  if (!f || !istHalt(f.text, () => '')) return [];
  // „In Review“ nur, wenn ein PR da ist UND das Ticket vor dem Halt in review/merge stand (sonst erlaubt der Kern den Übergang nicht
  // und hielte erneut an, z. B. blocked aus freigabe). „Ready“ entspricht dem manuellen Statuswechsel in YouTrack.
  let z: ReturnType<typeof liesZustand> | undefined;
  try { z = liesZustand(join(pfade(e, id).zustand, 'zustand.json')); } catch { /* kaputter Datensatz: nur Ready */ }
  return z?.pr && ['review', 'merge'].includes(arbeitsPhase(z)) ? ['bereit', 'review'] : ['bereit'];
}

const gleicheMenge = (a: unknown, b: string[]) => Array.isArray(a) && a.length === b.length && [...a].sort().join('\n') === [...b].sort().join('\n');

// GitHub: derselbe Tracker, den der Kern benutzt (ein Spiegel-Fehler-Zustand), und sein lokales Protokoll.
export type GithubTeil = { tracker: ReturnType<typeof githubTracker>; lokal: DateiTrackerKonfig };
const MODI = ['plan', 'auto'];
// Fehler des Adapters (status 400/404/409) mit ihrem Text; GitHub-Abruffehler (502) mit festem Text, er trüge gh-Ausgaben.
const alsAktionFehler = (err: unknown) => {
  const status = (err as { status?: unknown })?.status;
  if (status === 502) return new AktionFehler('GitHub nicht erreichbar oder Antwort unerwartet', 502);
  return status === 400 || status === 404 || status === 409 ? new AktionFehler((err as Error).message, status) : err;
};

// konfig: aktuelle Einstellungen (Hot-Reload), tracker vom Start. gh nur bei tracker.typ = "github".
export function freigabeAktionen(konfig: () => Einstellungen, gh?: GithubTeil) {
  const umgebung = () => {
    const roh = konfig();
    // Bei github sehen offen/gibPlanFrei/antworteUnterSperre die Einstellungen mit dem lokalen Datei-Tracker (sie prüfen typ === 'datei').
    const e = roh.tracker.typ === 'github' && gh ? { ...roh, tracker: gh.lokal } : roh;
    if (e.tracker.typ !== 'datei') throw new Error('Freigabe-Aktionen nur bei tracker.typ = "datei" oder "github"');
    let zs: Zone[] | undefined;
    // Nur bei Bedarf (Plan-Frage): mit stoppzonen_datei liest das git. Bei github der Adapter: vor dem ersten Start ohne tickets.json leer.
    return { e, tr: gh?.tracker ?? dateiTracker(e.tracker), zonen: () => (zs ??= ladeZonen(e.repo, basisZweig(e), e.stoppzonen_datei, e.stoppzonen_stufe, e.stoppzonen)) };
  };
  // ponytail: „Neu in GitHub“ höchstens alle 60 s abrufen (die Seite fragt alle 5 s, GitHub erlaubt 5000 Aufrufe/h); nach einem Start sofort
  // neu. Ein Issue, das in GitHub neu ist, erscheint so bis zu 60 s später; ein Fehler gilt ebenfalls 60 s.
  type Neu = Awaited<ReturnType<GithubTeil['tracker']['neue']>>;
  let neuCache: { bis: number; wert: Neu | null; fehler: boolean } | null = null;
  let neuLauf: Promise<{ wert: Neu | null; fehler: boolean }> | null = null;
  async function ticket(body: unknown) {
    const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
    const g = gh!.tracker;
    const ok = b.aktion === 'start' ? Number.isSafeInteger(b.issue) && (b.issue as number) > 0 && MODI.includes(b.modus as string)
      : b.aktion === 'modus' ? typeof b.ticket === 'string' && MODI.includes(b.modus as string) && MODI.includes(b.erwartet as string)
      : b.aktion === 'zurueck' ? typeof b.ticket === 'string' && (b.ziel === 'bereit' || b.ziel === 'review')
      : b.aktion === 'abbruch' && typeof b.ticket === 'string' && typeof b.erwartet_status === 'string';
    if (!ok) throw new AktionFehler('ungültige Anfrage', 400);
    try {
      if (b.aktion === 'zurueck') {
        // Wie brichAb: nur gestartete Tickets, Prüfung und Statuswechsel unter derselben Sperre. Kein Neustart abgebrochener Tickets.
        const id = b.ticket as string;
        const { e } = umgebung();
        if (!ticketIds(gh!.lokal).includes(id)) throw new AktionFehler(`${id} ist nicht gestartet`, 409);
        aendereStatusUnterSperre(gh!.lokal, id, (status, ks) => {
          if (!zurueckZiele(e, id, ks, status).includes(b.ziel as Ziel)) throw new AktionFehler(`${id}: Rückkehr nicht möglich (Status, Hinweis „Angehalten“ oder PR fehlt); bitte neu laden`, 409);
          return b.ziel === 'review' ? gh!.lokal.review : gh!.lokal.bereit;
        });
        return { ok: true };
      }
      if (b.aktion === 'start') {
        // Den angezeigten Stand (updated_at) prüft der Tracker. Auch nach einer Ablehnung die Liste neu holen, sonst zeigte sie bis zu 60 s den alten.
        const erg = await g.starte(b.issue as number, b.modus as 'plan' | 'auto', b.updated_at).finally(() => { neuCache = null; });
        return { ok: true, ...erg };
      }
      if (b.aktion === 'modus') g.modus(b.ticket as string, b.modus as 'plan' | 'auto', b.erwartet as 'plan' | 'auto');
      else g.brichAb(b.ticket as string, b.erwartet_status as string);
      return { ok: true };
    } catch (err) {
      if ((err as { veraltet?: boolean })?.veraltet) throw new AktionFehler(TEXTE[konfig().sprache].issueGeaendert, 409);
      throw alsAktionFehler(err);
    }
  }
  return {
    async offen() {
      const { e, tr, zonen } = umgebung();
      const liste = [];
      for (const t of await tr.wartende()) {
        const o = offen(e, t, await tr.kommentare(t.id), t.status, zonen);
        if (o) liste.push(o);
      }
      if (!gh) return { offen: liste };
      const k = gh.lokal;
      // Ein laufender Abruf wird geteilt; Ergebnis UND Fehler gelten 60 s (kein Nachhämmern bei Störung).
      if (!(neuCache && neuCache.bis > Date.now())) {
        neuLauf ??= gh.tracker.neue()
          .then((wert) => ({ wert, fehler: false }), () => ({ wert: null, fehler: true }))
          .then((erg) => { neuCache = { bis: Date.now() + 60_000, ...erg }; return erg; })
          .finally(() => { neuLauf = null; });
        await neuLauf;
      }
      const ids = ticketIds(k);
      // Gestartete immer herausfiltern, auch aus einem gepufferten oder noch vor dem Start begonnenen Abruf.
      const wert = neuCache?.wert;
      const neu = wert ? { ...wert, issues: wert.issues.filter((i) => !ids.includes(i.id)) } : null;
      const neu_fehler = neuCache?.fehler ?? false;
      // Spiegel-Fehler ohne gh-Text (kann Pfade/Ausgaben tragen); den Text hat das Journal.
      const sf = gh.tracker.letzterSpiegelFehler();
      const gestartet = await Promise.all((await tr.staende(ids)).map(async (t) => ({
        ticket: t.id, titel: t.titel, status: t.status, modus: t.auto ? 'auto' : 'plan', url: gh.tracker.link(t.id),
        final: t.status === k.fertig || t.status === k.abgebrochen,
        zurueck: t.status === k.blockiert ? zurueckZiele(e, t.id, await tr.kommentare(t.id), t.status) : [],
      })));
      return { offen: liste, neu, neu_fehler, gestartet, spiegel_fehler: sf ? { zeit: sf.zeit, aktion: sf.aktion } : null };
    },
    async aktion(body: unknown) {
      const b = (body && typeof body === 'object' ? body : {}) as Record<string, unknown>;
      if (typeof b.ticket !== 'string' || typeof b.frage !== 'string' || !ARTEN.includes(b.art as Art)) throw new AktionFehler('ungültige Anfrage', 400);
      const text = typeof b.text === 'string' ? b.text.trim() : '';
      if (b.art === 'text' && !text) throw new AktionFehler('Text fehlt', 400);
      const { e, tr, zonen } = umgebung();
      let t: Ticket | undefined;
      try { [t] = await tr.staende([b.ticket]); } catch { throw new AktionFehler('ungültige Ticket-ID', 400); }
      if (!t) throw new AktionFehler('Ticket unbekannt', 404);
      zonen(); // vor der Sperre: git kann dauern, die Sperre hält nur Millisekunden
      antworteUnterSperre(e, t.id, (ks, status) => {
        const o = offen(e, t, ks, status, zonen);
        const passt = !!o && o.frage === b.frage && o.arten.includes(b.art as Art)
          && (!o.plan || (b.plan_version === o.plan_version && b.plan_hash === o.plan_hash && gleicheMenge(b.bereiche ?? [], o.bereiche)));
        if (!passt) throw new AktionFehler('Frage nicht mehr offen oder geändert; bitte neu laden', 409);
        if (b.art === 'text') return `${o.plan ? 'Änderung' : 'Antwort'}: ${text}`;
        return ['ok', ...(b.art === 'plan_stoppzonen' ? o.bereiche.map((x) => `FREIGABE: ${x}`) : [])].join('\n');
      });
      return { ok: true };
    },
    ...(gh ? { ticket } : {}),
  };
}
