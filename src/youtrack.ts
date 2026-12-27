import { ticketMuster, type TrackerKonfig } from './config.ts';
import { PHASEN } from './zustand.ts';

// Feld tracker.feld_agent kennzeichnet Tickets für dirigent: wert_plan = hält nach dem Plan, wert_auto = läuft durch, leer = nicht für dirigent.
// Keine Tags: Tags gehören einem Benutzer, und für den Benutzer dirigent unsichtbare Tags lassen die ganze Suche mit 400 scheitern (gemessen 04.12.2026).
// Das Feld muss im Projekt existieren, sonst antwortet die Suche ebenfalls mit 400.
// Verknüpfung „depends on“: Typ tracker.link_reihenfolge (YouTrack-Standard „Depend“), Richtung INWARD = die Tickets, von denen dieses abhängt.
const MAX_KOMMENTAR = 30_000;
const FELDER = 'idReadable,summary,description,created,reporter(login),customFields(name,value(name)),links(direction,linkType(name),issues(idReadable,customFields(name,value(name))))';

export type Vorgaenger = { id: string; status: string };
export type Ticket = { id: string; titel: string; beschreibung: string; reporter?: string; status: string; hatTag: boolean; auto: boolean; erstellt: number; vorgaenger: Vorgaenger[] };
// autor: Login des Verfassers; Freigaben zählen nur von den Logins in freigabe_logins.
export type Kommentar = { text: string; erstellt: number; autor?: string; id?: string };

type Felder = { name: string; value?: { name?: string } | null }[];
type Roh = {
  idReadable: string; summary?: string; description?: string | null; created: number; reporter?: { login?: string } | null;
  customFields?: Felder;
  links?: { direction?: string; linkType?: { name?: string }; issues?: { idReadable: string; customFields?: Felder }[] }[];
};

// Pflichtfelder, die ein Folgeticket vom Original übernimmt: Wert je Feldtyp, wie ihn die API beim Anlegen erwartet. undefined = Typ unbekannt.
// ponytail: Zeitraum-, Text- und Gruppenfelder fehlen; ist eins davon Pflicht, sagt der Fehler, welches.
function feldWert(typ: string, wert: any): unknown {
  const einzeln = /^(Single|Multi)(Enum|Version|Owned|Build)Issue|^StateIssue/.test(typ) ? (v: any) => ({ name: v.name })
    : /^(Single|Multi)UserIssue/.test(typ) ? (v: any) => ({ login: v.login })
    : /^(Simple|Date)Issue/.test(typ) ? (v: any) => v : undefined;
  return einzeln && (Array.isArray(wert) ? wert.map(einzeln) : einzeln(wert));
}
const letzteZeile = (text: unknown) => String(text ?? '').trimEnd().split('\n').at(-1);

const klammer = (s: string) => (s.includes(' ') ? `{${s}}` : s);

export function youtrack(k: TrackerKonfig, holen: typeof fetch = fetch) {
  const BASIS = `${k.url.replace(/\/+$/, '')}/api`;
  const FUER_DIRIGENT = `(${k.feld_agent}: ${k.wert_plan} or ${k.feld_agent}: ${k.wert_auto})`;
  // Board-Spiegelung: Enum-Feld mit den Phasen aus zustand.ts (bin/setup-youtrack.sh legt es an).
  const phaseFeld = k.phase_feld ?? 'Phase';
  const statusVon = (f?: Felder) => f?.find((x) => x.name === k.status_feld)?.value?.name ?? '';

  function alsTicket(r: Roh): Ticket {
    const feld = r.customFields?.find((f) => f.name === k.feld_agent)?.value?.name;
    return {
      id: r.idReadable,
      titel: r.summary ?? '',
      beschreibung: r.description ?? '',
      reporter: r.reporter?.login ?? '',
      status: statusVon(r.customFields),
      // ponytail: hatTag heißt weiter so, weil dirigent.ts den Namen nutzt; gemeint ist „für dirigent gekennzeichnet“.
      hatTag: feld === k.wert_plan || feld === k.wert_auto,
      auto: feld === k.wert_auto,
      erstellt: r.created,
      vorgaenger: (r.links ?? [])
        .filter((l) => l.linkType?.name === k.link_reihenfolge && l.direction === 'INWARD')
        .flatMap((l) => l.issues ?? [])
        .map((i) => ({ id: i.idReadable, status: statusVon(i.customFields) })),
    };
  }

  const nachAlter = <T extends { erstellt: number }>(l: T[]) => l.sort((a, b) => a.erstellt - b.erstellt);

  async function rufe(methode: 'GET' | 'POST', pfad: string, body?: unknown): Promise<any> {
    const token = process.env.YOUTRACK_TOKEN;
    if (!token) throw new Error('YOUTRACK_TOKEN fehlt');
    const antwort = await holen(BASIS + pfad, {
      method: methode,
      headers: { Authorization: `Bearer ${token}`, Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
      signal: AbortSignal.timeout(15_000),
    });
    const text = await antwort.text();
    if (antwort.status >= 400) throw Object.assign(new Error(`${methode} ${pfad.split('?')[0]} → ${antwort.status}: ${text.slice(0, 200)}`), { status: antwort.status });
    return text ? JSON.parse(text) : null;
  }

  // Auch eine kurze Seite kann ein Server-Limit sein. Nur eine leere Seite beendet die Suche.
  async function alle<T>(pfad: string, top: number, max = Infinity): Promise<T[]> {
    const liste: T[] = [];
    const gesehen = new Set<string>();
    while (liste.length < max) {
      const seite = await rufe('GET', pfad + `&$skip=${liste.length}&$top=${top}`);
      if (!Array.isArray(seite)) throw new Error('YouTrack: Liste erwartet');
      if (!seite.length) break;
      for (const eintrag of seite) {
        const id = eintrag.idReadable ?? eintrag.id;
        if (id && gesehen.has(id)) throw new Error(`YouTrack: wiederholter Eintrag ${id} beim Blättern`);
        if (id) gesehen.add(id);
        liste.push(eintrag);
      }
    }
    return liste;
  }

  const suche = async (q: string, max?: number): Promise<Ticket[]> =>
    nachAlter((await alle<Roh>(`/issues?query=${encodeURIComponent(q)}&fields=${FELDER}`, 50, max)).map(alsTicket));

  const pruefeId = (id: string) => {
    if (!ticketMuster(k.projekt).test(id)) throw new Error(`ungültige Ticket-ID: ${id}`);
    return id;
  };

  return {
    // Link zum Ticket in der Weboberfläche (Status-Seite).
    link: (id: string) => `${k.url.replace(/\/+$/, '')}/issue/${id}`,
    // dirigent doctor, nur lesend: eine Suche mit Projekt, Feld agent und allen Status-Werten. Annahme: Ein unbekanntes Projekt,
    // Feld oder Wert lässt YouTrack mit 400 antworten (für ein fehlendes Feld gemessen 04.12.2026, siehe oben).
    pruefe: () => alle(`/issues?query=${encodeURIComponent(`project: ${k.projekt} and ${FUER_DIRIGENT} and ${k.status_feld}: ${[k.bereit, k.laeuft, k.review, k.blockiert, k.fertig, k.abgebrochen, ...(k.offen ? [k.offen] : [])].map(klammer).join(', ')}`)}&fields=idReadable`, 1, 1),
    // dirigent doctor: Login des Kontos, dem der Token gehört (Autor aller Kommentare von dirigent). '' = nicht lesbar.
    ich: async (): Promise<string> => { try { return (await rufe('GET', '/users/me?fields=login'))?.login ?? ''; } catch { return ''; } },
    // Einmal je Start (main.ts) und in dirigent doctor: Feld mit allen Phasenwerten im Projekt? Gelesen an einem Ticket des Projekts,
    // dessen customFields alle Projektfelder samt Werteliste nennen. Eine Suche mit unbekanntem Feld liefert 200 statt 400
    // (gemessen 16.12.2026), taugt also nicht. Jeder Fehler und ein Projekt ohne Ticket heißen „nicht da“: Spiegelung still aus.
    phaseFeldDa: async () => {
      if (!phaseFeld) return false;
      try {
        const [t] = await alle<any>(`/issues?query=${encodeURIComponent(`project: ${k.projekt}`)}&fields=customFields(name,projectCustomField(bundle(values(name))))`, 1, 1);
        const feld = t?.customFields?.find((f: any) => f?.name === phaseFeld);
        const werte = new Set<string>((feld?.projectCustomField?.bundle?.values ?? []).map((w: any) => w?.name));
        return !!feld && PHASEN.every((p) => werte.has(p));
      } catch { return false; }
    },
    // Wie setzeStatus; Typ für Enum-Felder laut YouTrack-Doku „Update Issue Custom Fields“ (SingleEnumIssueCustomField).
    setzePhase: async (id: string, phase: string) => {
      await rufe('POST', `/issues/${pruefeId(id)}?fields=id`, { customFields: [{ name: phaseFeld, $type: 'SingleEnumIssueCustomField', value: { name: phase } }] });
    },
    kandidaten: () => suche(`project: ${k.projekt} and ${FUER_DIRIGENT} and ${k.status_feld}: ${[k.bereit, k.laeuft].map(klammer).join(', ')} sort by: created asc`),

    wartende: async () => {
      const listen = await Promise.all([k.blockiert, k.review].map((status) =>
        suche(`project: ${k.projekt} and ${FUER_DIRIGENT} and ${k.status_feld}: ${klammer(status)} sort by: created asc`)));
      return nachAlter(listen.flat());
    },

    // shortcut: eine unbekannte ID lässt die ganze Abfrage mit 400 scheitern; bei Bedarf einzeln abfragen.
    staende: async (ids: string[]) => {
      if (!ids.length) return [];
      try {
        return await suche(`issue id: ${ids.map(pruefeId).join(', ')}`, ids.length);
      } catch (err: any) {
        if (ids.length > 1 && err?.message?.includes('→ 400:')) {
          const ergebnisse: Ticket[] = [];
          for (const id of ids) {
            try {
              const res = await suche(`issue id: ${id}`, 1);
              ergebnisse.push(...res);
            } catch (singleErr: any) {
              const msg = singleErr?.message ?? '';
              if (msg.includes('→ 400:') || msg.includes('→ 404:')) {
                continue;
              }
              throw singleErr;
            }
          }
          return nachAlter(ergebnisse);
        }
        throw err;
      }
    },

    async setzeStatus(id: string, name: string) {
      await rufe('POST', `/issues/${pruefeId(id)}?fields=customFields(name,value(name))`, {
        customFields: [{ name: k.status_feld, $type: 'StateIssueCustomField', value: { name } }],
      });
    },

    async kommentiere(id: string, text: string) {
      if (text.length > MAX_KOMMENTAR) {
        const hinweis = `\n\n[gekürzt, Original ${text.length} Zeichen]`;
        text = text.slice(0, MAX_KOMMENTAR - hinweis.length) + hinweis;
      }
      await rufe('POST', `/issues/${pruefeId(id)}/comments?fields=id`, { text });
    },

    // Folgeticket für die Inbetriebnahme (dirigent.ts). Gesucht wird die Kennung als letzte Zeile, nur in Tickets, die dieses Konto im Projekt
    // angelegt hat. ponytail: die 200 neuesten; das Konto legt sonst kaum Tickets an.
    async sucheFolge(kennung: string): Promise<string | undefined> {
      const ich = (await rufe('GET', '/users/me?fields=login'))?.login;
      if (!ich) throw new Error('YouTrack: eigenes Konto nicht lesbar');
      const q = encodeURIComponent(`project: ${k.projekt} and reporter: me sort by: created desc`);
      return (await alle<Roh>(`/issues?query=${q}&fields=idReadable,description,reporter(login)`, 50, 200))
        .find((r) => r.reporter?.login === ich && letzteZeile(r.description) === kennung)?.idReadable;
    },
    // Fehler mit nichtAngelegt = true: sicher kein Ticket entstanden (vor dem Anlegen gescheitert oder 4xx); sonst ist der Ausgang unklar.
    async legeFolgeAn(original: string, titel: string, text: string): Promise<string> {
      let versucht = false;
      try {
        const o = await rufe('GET', `/issues/${pruefeId(original)}?fields=project(id),visibility($type,permittedGroups(id),permittedUsers(id)),customFields($type,name,value(name,login),projectCustomField(canBeEmpty))`);
        const v = o?.visibility;
        const begrenzt = v?.$type === 'LimitedVisibility' && Array.isArray(v.permittedGroups) && Array.isArray(v.permittedUsers) && v.permittedGroups.length + v.permittedUsers.length > 0;
        if (!o?.project?.id || (!begrenzt && v?.$type !== 'UnlimitedVisibility')) throw new Error(`Projekt oder Sichtbarkeit von ${original} nicht lesbar`);
        const felder: any[] = o.customFields ?? [];
        const pflicht = felder.filter((f) => f.projectCustomField?.canBeEmpty === false && f.name !== k.status_feld && f.name !== k.feld_agent).map((f) => {
          const leer = f.value == null || (Array.isArray(f.value) && !f.value.length);
          const value = leer ? undefined : feldWert(String(f.$type), f.value);
          if (value === undefined) throw new Error(`Pflichtfeld „${f.name}“ von ${original} ${leer ? 'ist leer' : `hat den nicht unterstützten Typ ${f.$type}`}`);
          return { name: f.name, $type: f.$type, value };
        });
        const ids = (l: { id: string }[]) => l.map(({ id }) => ({ id }));
        const body = {
          project: { id: o.project.id }, summary: titel, description: text,
          customFields: [
            { name: k.status_feld, $type: 'StateIssueCustomField', value: { name: k.offen ?? 'Backlog' } },
            { name: k.feld_agent, $type: felder.find((f) => f.name === k.feld_agent)?.$type ?? 'SingleEnumIssueCustomField', value: null },
            ...pflicht,
          ],
          ...(begrenzt ? { visibility: { $type: v.$type, permittedGroups: ids(v.permittedGroups), permittedUsers: ids(v.permittedUsers) } } : {}),
        };
        versucht = true;
        return pruefeId((await rufe('POST', '/issues?fields=idReadable', body))?.idReadable);
      } catch (err: any) {
        throw Object.assign(err, { nichtAngelegt: !versucht || (err.status >= 400 && err.status < 500) });
      }
    },
    // „Relates“, nicht link_reihenfolge: die hielte Nachrücker auf. Erst lesen, damit eine Wiederholung nichts doppelt tut.
    async verknuepfe(original: string, folge: string) {
      const da = (await rufe('GET', `/issues/${pruefeId(folge)}?fields=links(linkType(name),issues(idReadable))`)) as Roh | null;
      if (da?.links?.some((l) => l.linkType?.name === 'Relates' && l.issues?.some((i) => i.idReadable === original))) return;
      await rufe('POST', '/commands?fields=id', { query: `relates to ${pruefeId(original)}`, issues: [{ idReadable: folge }] });
    },

    async kommentare(id: string): Promise<Kommentar[]> {
      const roh = await alle<{ text?: string; created: number; author?: { login?: string } | null; id?: string }>(
        `/issues/${pruefeId(id)}/comments?fields=text,created,author(login),id`, 100);
      return nachAlter(roh.map((k) => ({ text: k.text ?? '', erstellt: k.created, autor: k.author?.login ?? '', ...(k.id ? { id: k.id } : {}) })));
    },
  };
}
