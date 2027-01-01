import { timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import type { IncomingMessage } from 'node:http';
import type { Sprache } from './config.ts';
import type { dirigent } from './dirigent.ts';
import { EinstellungenFehler } from './einstellungen.ts';
import { liesEvalIndex } from './eval.ts';
import type { LimitInfo } from './lauf.ts';
import type { UpdateStand } from './update.ts';
import type { WerkzeugStand } from './werkzeuge.ts';

type Optional<T, K extends keyof T> = Omit<T, K> & Partial<Pick<T, K>>;
type RohStandDetail = ReturnType<ReturnType<typeof dirigent>['standDetail']>;
export type StandDetail = Omit<RohStandDetail, 'limit' | 'laeufe' | 'wartend' | 'update' | 'stagingAktiv' | 'prueferHinweise'> & {
  update?: UpdateStand | null;
  stagingAktiv?: boolean;
  prueferHinweise?: RohStandDetail['prueferHinweise'];
  laeufe: Optional<RohStandDetail['laeufe'][number], 'schritt' | 'taetigkeit' | 'phasenMs' | 'offenerLauf'>[];
  limit: Omit<RohStandDetail['limit'], 'bremse' | 'fenster'> & {
    bremse?: RohStandDetail['limit']['bremse'];
    fenster?: RohStandDetail['limit']['fenster'];
  };
  wartend: Optional<RohStandDetail['wartend'][number], 'schritt' | 'phasenMs' | 'mergeSelbst' | 'blockiertArt' | 'blockiertGrund' | 'blockiertAm'>[];
};
// Was die Seite aus der Konfiguration braucht; link baut die Ticket-Adresse im Tracker.
export type Anzeige = { sprache: Sprache; zeitzone: string; link: (id: string) => string; blockiert: string; review: string; demo?: boolean };

// Zeilen aus verbrauch.jsonl: Laufende (ohne typ) und „done“-Zeilen beim Übergang nach Done.
export type Verbrauch = {
  zeit: string; ticket: string; titel?: string; typ?: 'done' | 'zweitmeinung' | 'review'; anbieter?: string;
  quelle?: string; urteil?: string; blind?: boolean; pflicht?: number; befunde?: number;
  dauer_s?: number | null; wall_ms?: number | null; cli_dauer_ms?: number | null; cli_api_dauer_ms?: number | null;
  phase?: string; grund?: string; tokens?: number | null; cache?: number | null;
  modell?: string; effort?: string | null; kosten_usd?: number | null; kosten_je_modell?: Record<string, number> | null;
  vollstaendigkeit?: 'vollstaendig' | 'teilweise' | 'keine'; nacharbeit?: boolean;
  phasen_ms?: Record<string, number> | null;
  fehlversuch_tokens?: number | null; fehlversuch_cache?: number | null;
  limit?: LimitInfo;
  dirigent?: string; pr?: string; zusaetze?: number; loeschungen?: number;
  ram_peak_gb?: number | null; swap_peak_gb?: number | null;
};
// Zeilen vor der Umbenennung nennen agy noch carbon.
const verbrauchAus = (text: string): Verbrauch[] => text.split('\n').flatMap((z) => {
  try {
    if (!z.trim()) return [];
    const v = JSON.parse(z);
    return [v?.quelle === 'carbon' ? { ...v, quelle: 'agy' } : v];
  } catch { return []; }
});
// Versionsnummer des Release; `version` in stand.json ist der Commit.
const RELEASE = (JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string }).version;

// ponytail: Schwelle von Hand gesetzt (Entscheid 06.12.2026); anpassen, sobald der Verlauf ein paar Wochen zeigt, was normal ist.
const ROT_MEDIAN = 1_000_000;
// „fehler“ steht so in keinem Lauf, Fehler enden als exit<n>; beides zählt.
const problem = (g = '') => ['fehler', 'runden', 'dienst'].includes(g) || /^exit/.test(g);
const median = (z: number[]) => {
  if (!z.length) return 0;
  const s = [...z].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
};
// Ein Formatierer für viele Daten: toLocaleDateString baut je Aufruf einen neuen (bei 500 Tickets 360 ms und viel Speicher je Abruf).
// Ungültiges Datum → '' statt RangeError, damit eine kaputte Zeile die Status-Seite nicht bricht.
const tagIn = (zeitzone: string) => {
  const f = new Intl.DateTimeFormat('sv-SE', { timeZone: zeitzone });
  return (ms: number) => { const d = new Date(ms); return Number.isNaN(d.getTime()) ? '' : f.format(d); };
};

// Höchstwert zweier Spitzen; null/fehlend = nicht gemessen.
const spitze = (a?: number | null, b?: number | null) => (a == null ? (b ?? null) : b == null ? a : Math.max(a, b));
type Spitzen = { ram: number | null; swap: number | null };
function jeTicket(zeilen: Verbrauch[]) {
  const m = new Map<string, Spitzen>();
  for (const z of zeilen) {
    if (z.typ) continue;
    const s = m.get(z.ticket);
    m.set(z.ticket, { ram: spitze(s?.ram, z.ram_peak_gb), swap: spitze(s?.swap, z.swap_peak_gb) });
  }
  return m;
}

const nurZahlen = (l: (number | null | undefined)[]) => l.filter((x): x is number => typeof x === 'number' && Number.isFinite(x));
const QUELLEN_REIHENFOLGE = ['codex', 'agy', 'claude', 'lokal'];
const quellenVon = (zeilen: Verbrauch[]) => {
  const da = [...new Set(zeilen.map((x) => x.quelle).filter((q): q is string => !!q && q !== 'ausfall'))];
  return [...QUELLEN_REIHENFOLGE.filter((q) => da.includes(q)), ...da.filter((q) => !QUELLEN_REIHENFOLGE.includes(q)).sort()];
};
const pruefungQuellen = <T>(zeilen: Verbrauch[], mapZeile: (quelle: string, q: Verbrauch[], sehend: Verbrauch[]) => T) =>
  quellenVon(zeilen).map((quelle) => {
    const q = zeilen.filter((x) => x.quelle === quelle);
    return mapZeile(quelle, q, q.filter((x) => !x.blind));
  });
const summeOderNull = (l: number[]) => (l.length ? l.reduce((a, b) => a + b, 0) : null); // nichts gemessen = null, gemessen null = 0

// Stufen der Auswertung, nur hier den Phasen zugeordnet. „wartet“: blocked endet erst mit dem Baustart, wenn nach der Freigabe direkt gebaut
// wird; darin steckt also auch das Warten auf einen Bauplatz oder ein anderes Ticket. „merge“ beginnt mit dem erkannten Merge (mit [staging]
// bis zum grünen Deploy). fertig, abgebrochen und Unbekanntes zählen nirgends mit.
const STUFEN = { plan: ['neu', 'plan'], wartet: ['blocked', 'freigabe', 'auto'], bau: ['bau'], review: ['review'], merge: ['merge'] };
export type Stufen = Record<keyof typeof STUFEN, number>;
// Sekunden je Stufe. Eine Stufe, die das Ticket nicht hatte, zählt 0; ganz ohne gemessene Phase null.
export function stufenAus(phasenMs: Record<string, unknown> | null | undefined): Stufen | null {
  const ms = (phase: string) => nurZahlen([phasenMs?.[phase] as number]);
  const jeStufe = Object.entries(STUFEN).map(([stufe, phasen]) => [stufe, phasen.flatMap(ms)] as const);
  if (!jeStufe.some(([, l]) => l.length)) return null;
  return Object.fromEntries(jeStufe.map(([stufe, l]) => [stufe, Math.round(l.reduce((a, b) => a + b, 0) / 1000)])) as Stufen;
}
const gesamt = (s: Stufen) => Object.values(s).reduce((a, b) => a + b, 0);

// Kosten eines Laufs sind belegt, wenn die Beträge je Modell zusammen den Gesamtbetrag ergeben: Ein eingerechneter Rückfallbetrag
// (total_cost_usd, kumuliert) steht nicht in kosten_je_modell, dann gehen die Summen auseinander.
// ponytail: Nennt Claude für ein Modell Verbrauch, aber keine Kosten, fehlt dieser Teil in beiden Summen und fällt nicht auf.
const kostenSicher = (z: Verbrauch) => typeof z.kosten_usd === 'number' && Number.isFinite(z.kosten_usd) && z.vollstaendigkeit === 'vollstaendig' && !!z.kosten_je_modell
  && Math.abs((summeOderNull(nurZahlen(Object.values(z.kosten_je_modell))) ?? Infinity) - z.kosten_usd) <= 1e-4;

// Verbrauch eines Tickets aus seinen Läufen, für fertige und laufende gleich gerechnet. offen = der Lauf, der noch nicht verbucht ist.
function bilanz(verbucht: Verbrauch[], zms: Verbrauch[], offen: Verbrauch | null = null) {
  const ls = offen ? [...verbucht, offen] : verbucht;
  const mitUsage = ls.filter((z) => z.vollstaendigkeit !== 'keine');
  const kostenOffen = !!offen && typeof offen.kosten_usd !== 'number';
  const bewertet = kostenOffen ? verbucht : ls;
  const kosten = (l: Verbrauch[]) => { const s = summeOderNull(nurZahlen(l.map((z) => z.kosten_usd))); return s === null ? null : runde6(s); };
  return {
    laeufe: ls.length,
    vollstaendigkeit: !ls.length ? 'unbekannt' : ls.every((z) => z.vollstaendigkeit === 'vollstaendig') ? 'vollstaendig' : 'teilweise',
    tokens: summeOderNull(nurZahlen(mitUsage.map((z) => z.tokens))),
    cache: summeOderNull(nurZahlen(mitUsage.map((z) => z.cache))),
    kosten_usd: kosten(ls),
    kosten_laeufe: ls.filter(kostenSicher).length,
    kosten_sicher: bewertet.length > 0 && bewertet.every(kostenSicher),
    kosten_offen: kostenOffen,
    kosten_je_phase_usd: { plan: kosten(ls.filter((z) => z.phase === 'plan')), bau: kosten(ls.filter((z) => z.phase === 'bau')) },
    zweitmeinung_aufrufe: zms.length,
    zweitmeinung_tokens: summeOderNull(nurZahlen(zms.flatMap((z) => [z.tokens, z.fehlversuch_tokens]))),
    ram_peak_gb: ls.reduce<number | null>((m, z) => spitze(m, z.ram_peak_gb), null),
    swap_peak_gb: ls.reduce<number | null>((m, z) => spitze(m, z.swap_peak_gb), null),
  };
}
const iso = (ms: number | null) => (ms === null || !Number.isFinite(ms) || Math.abs(ms) > 8.64e15 ? null : new Date(ms).toISOString());
const runde6 = (n: number) => Math.round(n * 1e6) / 1e6;
const mapLimitInfo = (info: LimitInfo | null) => (info ? {
  status: info.status,
  limit_typ: info.limitTyp,
  resets_at: iso(info.resetsAtMs),
  auslastung: info.auslastung,
  beobachtet_am: iso(info.beobachtetAm),
} : null);

// Versionierte JSON-Projektion für /stand.json: strikt ohne Schätzwerte, fehlende Werte als null.
export function standJson(detail: StandDetail, jetzt: number, k: Anzeige, verbrauch = '', evalIndex = '', werkzeuge: WerkzeugStand[] | null = null) {
  const zeilen = verbrauchAus(verbrauch);
  const frueher = jeTicket(zeilen);

  const laeufeJeTicket = new Map<string, Verbrauch[]>();
  const zmJeTicket = new Map<string, Verbrauch[]>();
  for (const z of zeilen) {
    if (!z.typ) laeufeJeTicket.set(z.ticket, [...(laeufeJeTicket.get(z.ticket) ?? []), z]);
    else if (z.typ === 'zweitmeinung') zmJeTicket.set(z.ticket, [...(zmJeTicket.get(z.ticket) ?? []), z]);
  }

  // Läufe und Prüfungen eines Tickets; bei einem Abschluss nur bis zu dessen Zeitpunkt (spätere gehören zu einer Wiederöffnung).
  const bilanzVon = (ticket: string, bis = Infinity, offen: Verbrauch | null = null) => {
    const vorher = (z: Verbrauch) => !(Date.parse(z.zeit) > bis);
    return bilanz((laeufeJeTicket.get(ticket) ?? []).filter(vorher), (zmJeTicket.get(ticket) ?? []).filter(vorher), offen);
  };

  const tagVon = tagIn(k.zeitzone);
  const [j, mo, d] = tagVon(jetzt).split('-').map(Number);
  const tage = [6, 5, 4, 3, 2, 1, 0].map((i) => new Date(Date.UTC(j, mo - 1, d - i)).toISOString().slice(0, 10));

  // Letzte 7 Tage (Zeitzone aus WORKFLOW.md), ältester zuerst. Ticket = Summe aller seiner Läufe, gezählt am Tag seines letzten Laufendes.
  const tage7 = (() => {
    const alleLaeufe = zeilen.filter((z) => !z.typ).sort((a, b) => a.zeit.localeCompare(b.zeit));
    const tMap = new Map<string, { tokens: number | null; cache: number | null; laeufe: number; letzte: number }>();
    for (const z of alleLaeufe) {
      const s = tMap.get(z.ticket) ?? { tokens: null, cache: null, laeufe: 0, letzte: 0 };
      const gemessen = z.vollstaendigkeit !== 'keine' && typeof z.tokens === 'number' && Number.isFinite(z.tokens);
      const hatCache = gemessen && typeof z.cache === 'number' && Number.isFinite(z.cache);
      tMap.set(z.ticket, {
        tokens: gemessen ? (s.tokens ?? 0) + z.tokens! : s.tokens,
        cache: hatCache ? (s.cache ?? 0) + z.cache! : s.cache,
        laeufe: s.laeufe + 1,
        letzte: Math.max(s.letzte, Date.parse(z.zeit) || 0),
      });
    }
    const tickets = [...tMap.values()];
    // SHA-Wechsel: erster Lauf mit einem anderen bekannten Stand als der davor.
    const wechsel = new Map<string, string[]>();
    let sha = '';
    for (const z of alleLaeufe) {
      if (!z.dirigent || z.dirigent === '?' || z.dirigent === sha) continue;
      if (sha) { const t = tagVon(Date.parse(z.zeit)); wechsel.set(t, [...(wechsel.get(t) ?? []), z.dirigent]); }
      sha = z.dirigent;
    }
    // Summen der Läufe, die an dem Tag endeten (anders als tickets/median_*: dort zählt ein Ticket mit seiner ganzen Historie am letzten Tag).
    const mitTag = zeilen.map((z) => [tagVon(Date.parse(z.zeit)), z] as const);
    return tage.map((tag) => {
      const amTag = mitTag.flatMap(([t, z]) => (t === tag ? [z] : []));
      const laeufeAmTag = amTag.filter((z) => !z.typ);
      const kosten = nurZahlen(laeufeAmTag.filter(kostenSicher).map((z) => z.kosten_usd));
      const kostenSumme = summeOderNull(kosten);
      const ts = tickets.filter((t) => tagVon(t.letzte) === tag);
      const toks = nurZahlen(ts.map((t) => t.tokens));
      const caches = nurZahlen(ts.map((t) => t.cache));
      const med = toks.length ? median(toks) : null;
      const probleme = alleLaeufe.filter((z) => tagVon(Date.parse(z.zeit)) === tag && problem(z.grund)).length;
      return {
        tag,
        tickets: ts.length,
        median_tokens: med,
        median_cache: caches.length ? median(caches) : null,
        median_laeufe: ts.length ? median(ts.map((t) => t.laeufe)) : null,
        probleme,
        rot: (med !== null && med > ROT_MEDIAN) || probleme > 0,
        shas: wechsel.get(tag) ?? [],
        fertig: new Set(amTag.filter((z) => z.typ === 'done').map((z) => z.ticket)).size,
        laeufe: laeufeAmTag.length,
        tokens_summe: summeOderNull(nurZahlen(laeufeAmTag.filter((z) => z.vollstaendigkeit !== 'keine').map((z) => z.tokens))),
        kosten_usd: kostenSumme === null ? null : runde6(kostenSumme),
        kosten_laeufe: kosten.length,
      };
    });
  })();

  // Mediane über die in den 7 Tagen abgeschlossenen Tickets, je Ticket nur der letzte Abschluss überhaupt.
  const stufen7 = (() => {
    const letzter = new Map(zeilen.filter((z) => z.typ === 'done').map((z) => [z.ticket, z]));
    const fertig = [...letzter.values()].filter((z) => tage.includes(tagVon(Date.parse(z.zeit))));
    const stufen = fertig.map((z) => stufenAus(z.phasen_ms)).filter((x) => x !== null);
    const bilanzen = fertig.map((z) => bilanzVon(z.ticket, Date.parse(z.zeit)));
    const kosten = nurZahlen(bilanzen.filter((b) => b.kosten_sicher).map((b) => b.kosten_usd));
    const tokens = nurZahlen(bilanzen.map((b) => b.tokens));
    const med = (l: number[]) => (l.length ? median(l) : null);
    return {
      fertig: fertig.length,
      tickets: stufen.length, // davon mit gemessenen Phasen
      median_s: stufen.length ? Object.fromEntries(Object.keys(STUFEN).map((s) => [s, median(stufen.map((x) => x[s as keyof Stufen]))])) as Stufen : null,
      gesamt_median_s: med(stufen.map(gesamt)), // aus den Summen je Ticket, nie aus den Medianen der Stufen
      tokens_median: med(tokens),
      kosten_median_usd: med(kosten),
      kosten_tickets: kosten.length,
    };
  })();

  const zuletztFertigJson = zeilen.filter((z) => z.typ === 'done').slice(-15).reverse().map((d) => {
    const ls = laeufeJeTicket.get(d.ticket) ?? [];
    const zms = zmJeTicket.get(d.ticket) ?? [];
    const erfasst = ls.length;
    const vollstaendigkeit = erfasst === 0 ? 'unbekannt' : ls.every((r) => r.vollstaendigkeit === 'vollstaendig') ? 'vollstaendig' : 'teilweise';
    const mitUsage = ls.filter((r) => r.vollstaendigkeit !== 'keine' && typeof r.tokens === 'number' && Number.isFinite(r.tokens));
    const tokens = mitUsage.length ? mitUsage.reduce((s, r) => s + r.tokens!, 0) : null;
    const cacheWerte = mitUsage.map((r) => r.cache).filter((c): c is number => typeof c === 'number' && Number.isFinite(c));
    const cache = cacheWerte.length ? cacheWerte.reduce((s, c) => s + c, 0) : null;

    const kostenLaeufe = ls.filter((r) => typeof r.kosten_usd === 'number' && Number.isFinite(r.kosten_usd));
    const kostenUsd = kostenLaeufe.length ? runde6(kostenLaeufe.reduce((s, r) => s + r.kosten_usd!, 0)) : null;

    const dauerLaeufe = ls.filter((r) => typeof r.dauer_s === 'number' && Number.isFinite(r.dauer_s));
    const dauerLaeufeS = dauerLaeufe.length ? dauerLaeufe.reduce((s, r) => s + r.dauer_s!, 0) : null;
    const laufzeitJePhase: Record<string, number> = {};
    for (const r of dauerLaeufe) {
      if (r.phase && r.phase !== '?') laufzeitJePhase[r.phase] = (laufzeitJePhase[r.phase] ?? 0) + r.dauer_s!;
    }
    const dauerJePhaseS = d.phasen_ms && Object.keys(d.phasen_ms).length
      ? Object.fromEntries(Object.entries(d.phasen_ms).map(([p, ms]) => [p, Math.round(ms / 1000)]))
      : null;

    const zmTokens = nurZahlen(zms.flatMap((x) => [x.tokens, x.fehlversuch_tokens]));
    const zmCache = nurZahlen(zms.flatMap((x) => [x.cache, x.fehlversuch_cache]));
    const geaendert = (d.zusaetze ?? 0) + (d.loeschungen ?? 0);
    const s = frueher.get(d.ticket);

    return {
      ticket: d.ticket,
      url: k.link(d.ticket),
      pr: d.pr ?? null,
      fertig_am: d.zeit,
      erfasste_laeufe: erfasst,
      vollstaendigkeit,
      tokens,
      cache,
      kosten_usd: kostenUsd,
      kosten_erfasst_laeufe: kostenLaeufe.length,
      dauer_laeufe_s: dauerLaeufeS,
      laufzeit_je_phase_s: Object.keys(laufzeitJePhase).length ? laufzeitJePhase : null,
      dauer_je_phase_s: dauerJePhaseS,
      zweitmeinung_aufrufe: zms.length,
      zweitmeinung_tokens: zmTokens.length ? zmTokens.reduce((a, b) => a + b, 0) : null,
      zweitmeinung_cache: zmCache.length ? zmCache.reduce((a, b) => a + b, 0) : null,
      zusaetze: d.zusaetze ?? null,
      loeschungen: d.loeschungen ?? null,
      tokens_je_zeile: tokens !== null && geaendert > 0 ? Math.round(tokens / geaendert) : null,
      ram_peak_gb: s?.ram ?? null,
      swap_peak_gb: s?.swap ?? null,
      titel: d.titel ?? null,
      stufen_s: stufenAus(d.phasen_ms),
      bilanz: bilanzVon(d.ticket, Date.parse(d.zeit)),
    };
  });

  // Urteile zählen nur, wenn der Prüfer Code gelesen hat.
  const zm7 = zeilen.filter((x) => x.typ === 'zweitmeinung' && jetzt - Date.parse(x.zeit) < 7 * 86_400_000);
  const zmQuellen = pruefungQuellen(zm7, (quelle, q, sehend) => {
    const urteil = (u: string) => sehend.filter((x) => x.urteil === u).length;
    const tok = nurZahlen(q.map((x) => x.tokens));
    const cac = nurZahlen(q.map((x) => x.cache));
    const dau = nurZahlen(q.map((x) => x.dauer_s));
    return {
      quelle,
      anzahl: q.length,
      blind: q.length - sehend.length,
      tragfaehig: urteil('tragfähig'),
      mit_aenderungen: urteil('tragfähig mit Änderungen'),
      nicht_tragfaehig: urteil('nicht tragfähig'),
      pflicht_je_plan: sehend.length ? sehend.reduce((s, x) => s + (x.pflicht ?? 0), 0) / sehend.length : null,
      befunde_je_plan: sehend.length ? sehend.reduce((s, x) => s + (x.befunde ?? 0), 0) / sehend.length : null,
      median_tokens: tok.length ? median(tok) : null,
      median_cache: cac.length ? median(cac) : null,
      median_dauer_s: dau.length ? median(dau) : null,
    };
  });
  const rv7 = zeilen.filter((x) => x.typ === 'review' && jetzt - Date.parse(x.zeit) < 7 * 86_400_000);
  const reviewQuellen = pruefungQuellen(rv7, (quelle, q, sehend) => {
    const urteil = (u: string) => sehend.filter((x) => x.urteil === u).length;
    const tok = nurZahlen(q.map((x) => x.tokens));
    const cac = nurZahlen(q.map((x) => x.cache));
    const dau = nurZahlen(q.map((x) => x.dauer_s));
    return {
      quelle,
      anzahl: q.length,
      blind: q.length - sehend.length,
      freigabe: urteil('freigabe'),
      nachbessern: urteil('nachbessern'),
      stopp: urteil('stopp'),
      pflicht_je_review: sehend.length ? sehend.reduce((s, x) => s + (x.pflicht ?? 0), 0) / sehend.length : null,
      befunde_je_review: sehend.length ? sehend.reduce((s, x) => s + (x.befunde ?? 0), 0) / sehend.length : null,
      median_tokens: tok.length ? median(tok) : null,
      median_cache: cac.length ? median(cac) : null,
      median_dauer_s: dau.length ? median(dau) : null,
    };
  });

  return {
    schema_version: 1,
    erzeugt_am: new Date(jetzt).toISOString(),
    dirigent: {
      version: detail.version,
      release: RELEASE,
      gestartet_am: new Date(detail.gestartetAm).toISOString(),
      letzter_tick_am: iso(detail.letzterTickAm),
      drain: detail.drain,
      konfig_gueltig: detail.konfigGueltig,
      sprache: k.sprache,
      zeitzone: k.zeitzone,
      tracker_typ: detail.trackerTyp,
      staging_aktiv: detail.stagingAktiv ?? false,
      ...(k.demo ? { demo: true } : {}), // nur in der Demo-Instanz (src/demo.ts), sonst fehlt das Feld
      tracker_zuletzt_ok_am: iso(detail.trackerZuletztOkAm),
      update: detail.update ?? null,
      werkzeuge, // null, bis die Abfrage beim Dienststart fertig ist (main.ts); in der Demo immer
      rollen: detail.rollen,
      start_blocker: detail.startBlocker,
      meldungen: detail.meldungen,
      pruefer_hinweise: detail.prueferHinweise ?? [],
    },
    kapazitaet: {
      laeufe_aktiv: detail.kapazitaet.laeufeAktiv,
      max_parallel: detail.kapazitaet.maxParallel,
      bau_aktiv: detail.kapazitaet.bauAktiv,
      max_bau: detail.kapazitaet.maxBau,
      ram_frei_gb: detail.kapazitaet.ramFreiGb,
      min_ram_gb: detail.kapazitaet.minRamGb,
      min_ram_bau_gb: detail.kapazitaet.minRamBauGb,
      platz_frei_gb: detail.kapazitaet.platzFreiGb,
      min_frei_gb: detail.kapazitaet.minFreiGb,
    },
    limit: {
      pausiert: detail.limit.pausiert,
      pause_bis: iso(detail.limit.pauseBis),
      pause_quelle: detail.limit.pauseQuelle,
      letztes_ereignis: mapLimitInfo(detail.limit.letztesEreignis),
      bremse: detail.limit.bremse ? {
        aktiv: detail.limit.bremse.aktiv,
        stufe: detail.limit.bremse.stufe,
        max_parallel_effektiv: detail.limit.bremse.maxParallelEffektiv,
        bis: iso(detail.limit.bremse.bis),
        ausloeser: mapLimitInfo(detail.limit.bremse.ausloeser),
        schwellen: {
          drossel_ab: detail.limit.bremse.schwellen.drosselAb,
          drossel_parallel: detail.limit.bremse.schwellen.drosselParallel,
          stopp_ab: detail.limit.bremse.schwellen.stoppAb,
          warnung_bremst: detail.limit.bremse.schwellen.warnungBremst,
          verfall_min: detail.limit.bremse.schwellen.verfallMin,
        },
      } : null,
      fenster: (detail.limit.fenster ?? []).map(mapLimitInfo),
    },
    laeufe: detail.laeufe.map((l) => ({
      ticket: l.ticket,
      titel: l.titel,
      url: k.link(l.ticket),
      phase: l.phase,
      schritt: l.schritt ?? null,
      bau: l.bau,
      nacharbeit: l.nacharbeit,
      anbieter: l.anbieter,
      modell: l.modell,
      effort: l.effort,
      seit: new Date(l.seit).toISOString(),
      laufzeit_s: Math.max(0, Math.floor((jetzt - l.seit) / 1000)),
      letzte_aktivitaet: new Date(l.letzteAktivitaet).toISOString(),
      letztes_werkzeug: l.letztesWerkzeug || null,
      taetigkeit: l.taetigkeit ?? null,
      tokens_lauf: l.tokensLauf,
      cache_lauf: l.cacheLauf,
      kosten_usd_lauf: l.kostenUsdLauf !== null ? runde6(l.kostenUsdLauf) : null,
      tokens_ticket: l.tokensTicket,
      cache_ticket: l.cacheTicket,
      ram_peak_gb: spitze(frueher.get(l.ticket)?.ram, l.ramPeakGb),
      swap_peak_gb: spitze(frueher.get(l.ticket)?.swap, l.swapPeakGb),
      plan_version: l.planVersion,
      pr: l.pr,
      stufen_s: stufenAus(l.phasenMs),
      bilanz: bilanzVon(l.ticket, Infinity, l.offenerLauf ? {
        zeit: '', ticket: l.ticket, phase: l.bau ? 'bau' : 'plan', tokens: l.tokensLauf, cache: l.cacheLauf, kosten_usd: l.kostenUsdLauf,
        kosten_je_modell: l.offenerLauf.kostenJeModell, vollstaendigkeit: l.offenerLauf.vollstaendigkeit, ram_peak_gb: l.ramPeakGb, swap_peak_gb: l.swapPeakGb,
      } : null),
    })),
    wartend: detail.wartend.map((w) => ({
      ticket: w.ticket,
      titel: w.titel,
      url: k.link(w.ticket),
      status: w.status,
      art: w.status === k.blockiert ? 'blockiert' : w.status === k.review ? 'review' : 'sonstige',
      phase: w.phase,
      schritt: w.schritt ?? null,
      phase_seit: iso(w.phaseSeit),
      plan_version: w.planVersion,
      pr: w.pr,
      merge_selbst: w.mergeSelbst ?? false,
      blockiert_art: w.blockiertArt ?? null,
      blockiert_grund: w.blockiertGrund ?? null,
      blockiert_am: w.blockiertAm ?? null,
      stufen_s: stufenAus(w.phasenMs),
      bilanz: bilanzVon(w.ticket),
    })),
    zurueckgehalten: detail.zurueckgehalten,
    auswertung: {
      tage_7: tage7,
      stufen_7t: stufen7,
      zuletzt_fertig: zuletztFertigJson,
      zweitmeinung_7t: {
        ausfall: zm7.filter((x) => x.quelle === 'ausfall').length,
        quellen: zmQuellen,
      },
      review_7t: {
        ausfall: rv7.filter((x) => x.quelle === 'ausfall').length,
        quellen: reviewQuellen,
      },
      evals: liesEvalIndex(evalIndex, 10),
    },
  };
}

const MAX_EINSTELLUNGEN_BYTES = 64 * 1024;
const BODY_TIMEOUT_MS = 10_000;

function tokenGleich(a: string | string[] | undefined, b: string): boolean {
  if (typeof a !== 'string' || !a || !b) return false;
  const ba = Buffer.from(a, 'utf8');
  const bb = Buffer.from(b, 'utf8');
  return ba.length === bb.length && timingSafeEqual(ba, bb);
}

class BodyFehler extends Error {
  status: number;
  constructor(msg: string, status: number) { super(msg); this.status = status; }
}

function liesJsonBody(req: IncomingMessage): Promise<unknown> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    let bytes = 0;
    let fertig = false;
    const stopp = (err: Error) => {
      if (fertig) return;
      fertig = true;
      clearTimeout(timer);
      reject(err);
    };
    const timer = setTimeout(() => stopp(new BodyFehler('Zeitüberschreitung beim Lesen', 408)), BODY_TIMEOUT_MS).unref();
    req.on('data', (chunk: Buffer) => {
      if (fertig) return;
      bytes += chunk.length;
      if (bytes > MAX_EINSTELLUNGEN_BYTES) {
        req.resume();
        return stopp(new BodyFehler('Anfrage zu groß', 413));
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (fertig) return;
      fertig = true;
      clearTimeout(timer);
      const raw = Buffer.concat(chunks).toString('utf8');
      try {
        resolve(JSON.parse(raw));
      } catch {
        reject(new BodyFehler('Ungültiges JSON', 400));
      }
    });
    req.on('error', (err) => stopp(new BodyFehler(err.message, 400)));
  });
}

function bereinigeFehlerText(err: unknown): string {
  const raw = (err as Error)?.message ?? String(err);
  return raw.split('\n')[0].replace(/WORKFLOW\.md:\s*/g, '').slice(0, 200);
}

export class UpdateKonfliktFehler extends Error {
  status: number;
  constructor(msg: string, status = 409) { super(msg); this.status = status; }
}
// Freigabe-Aktionen (src/freigabe-aktion.ts): 400/404/409/502 mit Text ohne Pfade; alles andere wird 500 mit festem Text.
export class AktionFehler extends Error {
  status: number;
  constructor(msg: string, status: number) { super(msg); this.status = status; }
}

const LOOPBACK_REMOTES = new Set(['127.0.0.1', '::1', '::ffff:127.0.0.1']);

export function httpHandler(o: {
  html: () => string;
  json: () => unknown;
  css?: string;
  js?: string;
  symbol?: string; // SVG, Symbol der Seite
  csp?: string;
  erlaubteHosts?: Set<string>;
  csrfToken?: string;
  // Alle /api/-Routen verlangen zusätzlich X-Dirigent-Schluessel (src/schluessel.ts); je Anfrage frisch gelesen. Fehlt die Option: gesperrt.
  schluessel?: () => string | undefined;
  einstellungenLesen?: () => unknown;
  einstellungenSpeichern?: (body: unknown) => Promise<unknown> | unknown;
  kapazitaetVorschlag?: (body: unknown) => unknown; // rechnet nur, schreibt nichts
  modelleLesen?: () => Promise<unknown>; // Angebot je Anbieter (src/modelle.ts), nur lokal injiziert
  bereicheLesen?: () => Promise<unknown>; // Treffer und Vorschläge für geschützte Bereiche (src/einstellungen.ts liesBereiche), nur lokal injiziert
  deployZieleLesen?: () => Promise<unknown>; // Workflows und Umgebungen des Ziel-Repos (src/staging.ts), nur lokal injiziert
  // Seite „Verbindungen“ (src/anmeldung.ts), nur lokal injiziert, in der Demo nicht
  verbindungenLesen?: () => Promise<unknown>;
  anmeldungStarten?: (body: unknown) => Promise<unknown>;
  anmeldungCode?: (body: unknown) => Promise<unknown>;
  anmeldungAbbrechen?: (body: unknown) => Promise<unknown>;
  anmeldungTerminal?: (body: unknown) => Promise<unknown>;
  // Programme aktualisieren (src/werkzeug-update.ts), nur lokal injiziert, in der Demo nicht
  werkzeugeLesen?: () => Promise<unknown>;
  werkzeugeNeues?: (body: unknown) => Promise<unknown>;
  werkzeugeAktualisieren?: (body: unknown) => Promise<unknown>;
  werkzeugeAbbrechen?: (body: unknown) => Promise<unknown>;
  werkzeugeErneut?: (body: unknown) => Promise<unknown>;
  updatePruefen?: () => Promise<unknown> | unknown;
  updateStarten?: () => Promise<unknown> | unknown;
  // Nur bei tracker.typ = "datei" oder "github" injiziert (main.ts); sonst 404. ticket (Start/Modus/Abbruch) nur bei github.
  offen?: () => Promise<unknown>;
  aktion?: (body: unknown) => Promise<unknown>;
  ticket?: (body: unknown) => Promise<unknown>;
}) {
  const erweitert = !!(o.csp || o.erlaubteHosts || o.css !== undefined || o.js !== undefined || o.einstellungenLesen || o.einstellungenSpeichern || o.kapazitaetVorschlag || o.modelleLesen || o.deployZieleLesen || o.bereicheLesen || o.updatePruefen || o.updateStarten || o.offen || o.aktion || o.ticket);
  const baseHeaders = (ct: string, extra?: Record<string, string>): Record<string, string> => ({
    'Content-Type': ct,
    'Cache-Control': 'no-store',
    ...(erweitert ? { 'X-Content-Type-Options': 'nosniff' } : {}),
    ...extra,
  });
  let speicherKette: Promise<void> = Promise.resolve();

  return (
    req: { method?: string; url?: string; headers?: Record<string, string | string[] | undefined>; socket?: { remoteAddress?: string } },
    res: { writeHead: (code: number, headers?: Record<string, string>) => { end: (body?: string) => void } },
  ) => {
    const sendJson = (code: number, data: unknown) =>
      void res.writeHead(code, baseHeaders('application/json; charset=utf-8')).end(JSON.stringify(data));

    const hostRoh = typeof req.headers?.host === 'string' ? req.headers.host.trim().toLowerCase() : '';
    if (o.erlaubteHosts && (!hostRoh || !o.erlaubteHosts.has(hostRoh))) {
      return void res.writeHead(403, baseHeaders('text/plain; charset=utf-8')).end('Forbidden host');
    }

    const pruefeSchreibKontext = (): boolean => {
      const remote = req.socket?.remoteAddress;
      if (remote && !LOOPBACK_REMOTES.has(remote)) {
        sendJson(403, { fehler: 'Schreibzugriff nur über Loopback erlaubt' });
        return false;
      }
      if (!o.csrfToken || !tokenGleich(req.headers?.['x-dirigent-token'], o.csrfToken)) {
        sendJson(403, { fehler: 'Nicht autorisiert' });
        return false;
      }
      const origin = typeof req.headers?.origin === 'string' ? req.headers.origin.toLowerCase() : '';
      const secFetch = typeof req.headers?.['sec-fetch-site'] === 'string' ? req.headers['sec-fetch-site'].toLowerCase() : '';
      if (!hostRoh || !origin || origin === 'null' || origin !== `http://${hostRoh}`) {
        sendJson(403, { fehler: 'Ungültige Origin' });
        return false;
      }
      if (secFetch && secFetch !== 'same-origin') {
        sendJson(403, { fehler: 'Ungültiger Sec-Fetch-Site' });
        return false;
      }
      const ct = typeof req.headers?.['content-type'] === 'string' ? req.headers['content-type'] : '';
      const mediaTyp = ct.split(';', 1)[0].trim().toLowerCase();
      if (mediaTyp !== 'application/json') {
        sendJson(415, { fehler: 'Content-Type application/json erforderlich' });
        return false;
      }
      return schluesselOk();
    };
    // Nach den bisherigen Prüfungen; der Text nennt nie den Schlüssel.
    function schluesselOk(): boolean {
      const s = o.schluessel?.();
      if (s && tokenGleich(req.headers?.['x-dirigent-schluessel'], s)) return true;
      sendJson(403, { fehler: 'Schlüssel fehlt oder ist falsch: im Terminal `dirigent schluessel-link` ausführen und den Link öffnen', code: 'schluessel' });
      return false;
    }

    const pfad = (req.url ?? '').split('?')[0];
    if (req.method === 'GET') {
      if (pfad === '/') {
        return void res.writeHead(200, baseHeaders('text/html; charset=utf-8', o.csp ? { 'Content-Security-Policy': o.csp } : undefined)).end(o.html());
      }
      if (pfad === '/app.css' && o.css !== undefined) {
        return void res.writeHead(200, baseHeaders('text/css; charset=utf-8')).end(o.css);
      }
      if (pfad === '/app.js' && o.js !== undefined) {
        return void res.writeHead(200, baseHeaders('application/javascript; charset=utf-8')).end(o.js);
      }
      if (pfad === '/symbol.svg' && o.symbol !== undefined) {
        return void res.writeHead(200, baseHeaders('image/svg+xml; charset=utf-8')).end(o.symbol);
      }
      if (pfad === '/stand.json') {
        return sendJson(200, o.json());
      }
      if (!pfad.startsWith('/api/')) return void res.writeHead(404).end();
    }
    if (!pfad.startsWith('/api/')) return void res.writeHead(404).end();

    // Zentrale Sperre: jede /api/-Route steht in dieser Tabelle, und die Zugangsprüfung (samt Schlüssel) läuft unten einmal vor jedem
    // Handler. Eine neue Route kann sie nicht auslassen. `da`: Handler konfiguriert (lesende status_hosts haben keine);
    // `ohne`: Antwort ohne Handler, wenn sie nicht 404 ist.
    const liesBody = () => liesJsonBody(req as unknown as IncomingMessage);
    const routen: Record<string, { da: boolean; ohne?: () => void; lauf: () => unknown }> = {
      'GET /api/einstellungen': {
        da: !!o.einstellungenLesen,
        ohne: () => sendJson(403, { fehler: 'Nicht autorisiert' }),
        lauf: () => {
          try {
            return sendJson(200, o.einstellungenLesen!());
          } catch (err) {
            return sendJson(err instanceof EinstellungenFehler ? err.status : 500, { fehler: bereinigeFehlerText(err) });
          }
        },
      },
      'GET /api/modelle': {
        da: !!o.modelleLesen,
        // Fester Fehlertext: der Handler kann CLI- oder Konfigurationsfehler tragen, die nicht an die Oberfläche gehören.
        lauf: () => Promise.resolve().then(o.modelleLesen!).then((erg) => sendJson(200, erg), () => sendJson(500, { fehler: 'Angebot nicht lesbar' })),
      },
      'GET /api/deploy-ziele': {
        da: !!o.deployZieleLesen,
        // Fester Fehlertext wie bei /api/modelle; die Oberfläche zeigt dazu ihren eigenen Satz, nie eine leere Liste.
        lauf: () => Promise.resolve().then(o.deployZieleLesen!).then((erg) => sendJson(200, erg), () => sendJson(500, { fehler: 'Deploy-Ziele nicht lesbar' })),
      },
      'GET /api/bereiche': {
        da: !!o.bereicheLesen,
        lauf: () => Promise.resolve().then(o.bereicheLesen!).then((erg) => sendJson(200, erg), () => sendJson(500, { fehler: 'Bereiche nicht lesbar' })),
      },
      'GET /api/verbindungen': {
        da: !!o.verbindungenLesen,
        lauf: () => Promise.resolve().then(o.verbindungenLesen!).then((erg) => sendJson(200, erg), () => sendJson(500, { fehler: 'Verbindungen nicht lesbar' })),
      },
      'GET /api/werkzeuge': {
        da: !!o.werkzeugeLesen,
        lauf: () => Promise.resolve().then(o.werkzeugeLesen!).then((erg) => sendJson(200, erg), () => sendJson(500, { fehler: 'Programme nicht lesbar' })),
      },
      'POST /api/einstellungen': {
        da: !!o.einstellungenSpeichern,
        // Body sofort bei Eingang mit Limit & Timeout lesen, dann nur das Speichern serialisieren.
        lauf: async () => {
          let body: unknown;
          try {
            body = await liesBody();
          } catch (err) {
            const code = err instanceof BodyFehler ? err.status : 400;
            return sendJson(code, { fehler: bereinigeFehlerText(err) });
          }
          const lauf = speicherKette.then(async () => {
            try {
              const erg = await o.einstellungenSpeichern!(body);
              sendJson(200, erg);
            } catch (err) {
              const code = err instanceof EinstellungenFehler ? err.status : 400;
              sendJson(code, { fehler: bereinigeFehlerText(err) });
            }
          });
          speicherKette = lauf.catch(() => {});
          return lauf;
        },
      },
      'POST /api/kapazitaet/vorschlag': {
        da: !!o.kapazitaetVorschlag,
        lauf: async () => {
          try {
            sendJson(200, o.kapazitaetVorschlag!(await liesBody()));
          } catch (err) {
            const code = err instanceof BodyFehler || err instanceof EinstellungenFehler ? err.status : 400;
            sendJson(code, { fehler: bereinigeFehlerText(err) });
          }
        },
      },
      ...Object.fromEntries(([['pruefen', o.updatePruefen, 200], ['starten', o.updateStarten, 202]] as const).map(([name, fn, ok]) => [`POST /api/update/${name}`, {
        da: !!fn,
        lauf: async () => {
          try {
            await liesBody();
            sendJson(ok, await fn!());
          } catch (err) {
            const code = err instanceof BodyFehler ? err.status : err instanceof UpdateKonfliktFehler ? err.status : 500;
            sendJson(code, { fehler: bereinigeFehlerText(err) });
          }
        },
      }])),
      // Fester 500-Text: Tracker- und Dateifehler tragen Pfade, die nicht an die Oberfläche gehören.
      'GET /api/offen': {
        da: !!o.offen,
        lauf: () => Promise.resolve().then(o.offen!).then((erg) => sendJson(200, erg), () => sendJson(500, { fehler: 'Offene Fragen nicht lesbar' })),
      },
      ...Object.fromEntries(([['aktion', o.aktion], ['ticket', o.ticket], ['verbindungen/start', o.anmeldungStarten], ['verbindungen/code', o.anmeldungCode], ['verbindungen/abbruch', o.anmeldungAbbrechen], ['verbindungen/terminal', o.anmeldungTerminal],
        ['werkzeuge/neues', o.werkzeugeNeues], ['werkzeuge/aktualisieren', o.werkzeugeAktualisieren], ['werkzeuge/abbrechen', o.werkzeugeAbbrechen], ['werkzeuge/erneut', o.werkzeugeErneut]] as const).map(([name, fn]) => [`POST /api/${name}`, {
        da: !!fn,
        lauf: async () => {
          try {
            sendJson(200, await fn!(await liesBody()));
          } catch (err) {
            if (err instanceof BodyFehler || err instanceof AktionFehler) return sendJson(err.status, { fehler: bereinigeFehlerText(err) });
            sendJson(500, { fehler: 'Aktion fehlgeschlagen' });
          }
        },
      }])),
    };
    const route = Object.hasOwn(routen, `${req.method} ${pfad}`) ? routen[`${req.method} ${pfad}`] : undefined;
    if (!route) return void res.writeHead(404).end();
    if (!route.da) return route.ohne ? route.ohne() : void res.writeHead(404).end();
    if (req.method === 'GET') {
      if (!o.csrfToken || !tokenGleich(req.headers?.['x-dirigent-token'], o.csrfToken)) return sendJson(403, { fehler: 'Nicht autorisiert' });
      if (!schluesselOk()) return;
    } else if (!pruefeSchreibKontext()) return;
    return route.lauf();
  };
}
