import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { promisify } from 'node:util';
import type { Sprache } from './config.ts';
import { bereinigeGeheimnisse } from './bereinige.ts';
import { liesSichereJsonDatei, schreibeSichereJsonDatei } from './limit.ts';
import { gesperrteTokenNamen, ohneToken } from './prozess.ts';
import { TEXTE } from './texte.ts';

const execFileAsync = promisify(execFile);

export type WebhookFormat = 'json' | 'ntfy' | 'slack' | 'discord';

export type BenachrichtigungKonfig = {
  webhook_url?: string;
  webhook_format?: WebhookFormat;
  webhook_token_env?: string;
  desktop?: boolean;
  mit_grund?: boolean;
};

export type BlockedArt = 'frage' | 'angehalten';
// Ausfall eines Prüfers (dirigent.ts meldePrueferAusfall): gleicher Weg und gleiche Datei; statt der Ticket-ID steht dieser Vorsatz mit dem Prüfer.
export const PRUEFER_VORSATZ = 'pruefer:';
export type MeldeArt = BlockedArt | 'pruefer';

export type BlockedEintrag = {
  art: MeldeArt;
  grund_kurz: string;
  hash: string;
  zeit: string;
  zyklus?: number;
  kanaele: {
    webhook?: 'ok' | 'fehler';
    desktop?: 'ok' | 'fehler';
  };
};

export type BlockedEreignis = {
  ticket: string;
  titel: string;
  art: MeldeArt;
  grund: string;
  url: string;
  phase: string;
  zeit: string;
  sprache: Sprache;
};

export type DesktopFn = (titel: string, text: string) => void | Promise<void>;

const WEBHOOK_TIMEOUT_MS = 10_000;
const DESKTOP_TIMEOUT_MS = 5_000;
export const MAX_BLOCKED_EINTRAEGE = 200;

export function bekannteSecretWerte(
  env: NodeJS.ProcessEnv = process.env,
  extraSecrets: Iterable<string | undefined | null> = [],
): string[] {
  const out = new Set<string>();
  const merke = (val: string | undefined | null, minLen = 4) => {
    if (typeof val !== 'string') return;
    const t = val.trim();
    if (t.length >= minLen) out.add(t);
  };
  for (const name of gesperrteTokenNamen()) merke(env[name], 4);
  for (const ex of extraSecrets) {
    if (typeof ex !== 'string') continue;
    merke(ex, 4);
    try {
      const u = new URL(ex);
      if (u.pathname && u.pathname.length > 1) merke(u.pathname, 6);
      for (const seg of u.pathname.split('/')) {
        merke(seg, 6);
      }
    } catch {}
  }
  return [...out].sort((a, b) => b.length - a.length);
}

export function bereinigeBenachrichtigung(text: string, bekannteSecrets: readonly string[], maxLen = 240): string {
  let out = String(text ?? '');
  for (const s of bekannteSecrets) {
    if (s) out = out.split(s).join('***');
  }
  out = out
    .replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  out = bereinigeGeheimnisse(out, { query: 'url', json: true });
  if (out.length > maxLen) {
    out = `${out.slice(0, Math.max(0, maxLen - 1)).trimEnd()}…`;
  }
  return out;
}

export function neutralisiereMentions(text: string): string {
  return text
    .replace(/@(everyone|here)\b/gi, '@\u200b$1')
    .replace(/<!(channel|here|everyone|subteam\^[^>]+)>/gi, '<\u200b!$1>')
    .replace(/<([@#][^>\s]+)>/g, '<\u200b$1>');
}

export function ntfyHeaderSicher(text: string, maxLen = 160): string {
  const mapped = String(text ?? '')
    .replace(/[\r\n\x00-\x1f\x7f]/g, ' ')
    .replace(/[„“”]/g, '"')
    .replace(/[‚‘’]/g, "'")
    .replace(/[–—]/g, '-')
    .replace(/→/g, '->')
    .replace(/…/g, '...');
  let out = '';
  for (const ch of mapped) {
    const code = ch.charCodeAt(0);
    if ((code >= 0x20 && code <= 0x7e) || (code >= 0xa0 && code <= 0xff)) out += ch;
  }
  out = out.replace(/\s+/g, ' ').trim();
  if (out.length > maxLen) out = `${out.slice(0, Math.max(0, maxLen - 3)).trimEnd()}...`;
  return out;
}

export function eventHash(art: MeldeArt, grundKurz: string): string {
  return createHash('sha256').update(`${art}\0${grundKurz}`, 'utf8').digest('hex').slice(0, 16);
}

export async function sendeWebhook(
  ev: BlockedEreignis,
  grundKurz: string,
  titelKurz: string,
  konfig: BenachrichtigungKonfig,
  opts: {
    holen?: typeof fetch;
    env?: NodeJS.ProcessEnv;
    logFehler?: (msg: string) => void;
  } = {},
): Promise<'ok' | 'fehler'> {
  const url = konfig.webhook_url;
  if (!url) return 'fehler';
  const env = opts.env ?? process.env;
  const logFehler = opts.logFehler ?? ((m: string) => console.error(m));
  const holen = opts.holen ?? fetch;
  const mitGrund = konfig.mit_grund ?? true;
  const format: WebhookFormat = konfig.webhook_format ?? 'json';

  let authHeader: string | undefined;
  if (konfig.webhook_token_env) {
    const tok = env[konfig.webhook_token_env]?.trim();
    if (!tok) {
      logFehler(`[${ev.ticket}] Blocked-Webhook nicht gesendet: ${konfig.webhook_token_env} fehlt oder ist leer`);
      return 'fehler';
    }
    authHeader = `Bearer ${tok}`;
  }

  const T = TEXTE[ev.sprache];
  const kopfTitel = T.benachrichtigungTitel(ev.ticket, ev.art);
  const sicherUrl = /^https?:\/\//i.test(ev.url) ? ev.url : '';
  const bodyText = mitGrund
    ? `${titelKurz}\n${grundKurz}${sicherUrl ? `\n${sicherUrl}` : ''}`
    : `${titelKurz}${sicherUrl ? `\n${sicherUrl}` : ''}`;

  const headers: Record<string, string> = {};
  if (authHeader) headers.Authorization = authHeader;

  let body: string;
  if (format === 'ntfy') {
    headers['Content-Type'] = 'text/plain; charset=utf-8';
    headers.Title = ntfyHeaderSicher(kopfTitel) || ev.ticket;
    headers.Tags = ev.art === 'frage' ? 'question' : 'warning';
    if (sicherUrl) headers.Click = ntfyHeaderSicher(sicherUrl, 512);
    body = bodyText;
  } else if (format === 'slack') {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    const text = neutralisiereMentions(
      mitGrund
        ? `*${kopfTitel}*\n${titelKurz}\n${grundKurz}${sicherUrl ? `\n${sicherUrl}` : ''}`
        : `*${kopfTitel}*\n${titelKurz}${sicherUrl ? `\n${sicherUrl}` : ''}`,
    );
    body = JSON.stringify({ text });
  } else if (format === 'discord') {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    const content = neutralisiereMentions(
      mitGrund
        ? `**${kopfTitel}**\n${titelKurz}\n${grundKurz}${sicherUrl ? `\n${sicherUrl}` : ''}`
        : `**${kopfTitel}**\n${titelKurz}${sicherUrl ? `\n${sicherUrl}` : ''}`,
    ).slice(0, 1900);
    body = JSON.stringify({ content, allowed_mentions: { parse: [] } });
  } else {
    headers['Content-Type'] = 'application/json; charset=utf-8';
    body = JSON.stringify({
      ereignis: ev.art === 'pruefer' ? 'pruefer_ausfall' : 'blocked',
      ticket: ev.art === 'pruefer' ? null : ev.ticket,
      titel: titelKurz,
      art: ev.art,
      grund: mitGrund ? grundKurz : null,
      url: sicherUrl || null,
      phase: ev.phase,
      zeit: ev.zeit,
      text: `${kopfTitel}: ${mitGrund ? grundKurz : titelKurz}`,
    });
  }

  try {
    const res = await holen(url, {
      method: 'POST',
      redirect: 'error',
      signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
      headers,
      body,
    });
    const ok = res.ok;
    await res.body?.cancel().catch(() => {});
    if (!ok) {
      logFehler(`[${ev.ticket}] Blocked-Webhook fehlgeschlagen (HTTP ${res.status})`);
      return 'fehler';
    }
    return 'ok';
  } catch (err) {
    const art = err instanceof Error ? err.name || 'Error' : 'Error';
    logFehler(`[${ev.ticket}] Blocked-Webhook fehlgeschlagen (${art})`);
    return 'fehler';
  }
}

export async function sendeDesktop(
  ev: BlockedEreignis,
  grundKurz: string,
  titelKurz: string,
  konfig: BenachrichtigungKonfig,
  opts: {
    desktopFn?: DesktopFn;
    logFehler?: (msg: string) => void;
  } = {},
): Promise<'ok' | 'fehler'> {
  const logFehler = opts.logFehler ?? ((m: string) => console.error(m));
  const T = TEXTE[ev.sprache];
  const mitGrund = konfig.mit_grund ?? true;
  const kopf = T.benachrichtigungTitel(ev.ticket, ev.art);
  const text = mitGrund ? `${titelKurz}\n${grundKurz}` : titelKurz;
  try {
    if (opts.desktopFn) {
      await opts.desktopFn(kopf, text);
    } else {
      await execFileAsync(
        'notify-send',
        ['--app-name=dirigent', '--urgency=normal', '--', kopf, text],
        { env: ohneToken(), timeout: DESKTOP_TIMEOUT_MS },
      );
    }
    return 'ok';
  } catch (err) {
    const art = err instanceof Error ? err.name || 'Error' : 'Error';
    logFehler(`[${ev.ticket}] Desktop-Benachrichtigung fehlgeschlagen (${art})`);
    return 'fehler';
  }
}

function bereinigeGespeichertenEintrag(raw: unknown): BlockedEintrag | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  if (r.art !== 'frage' && r.art !== 'angehalten' && r.art !== 'pruefer') return null;
  if (typeof r.grund_kurz !== 'string' || typeof r.hash !== 'string' || typeof r.zeit !== 'string') return null;
  const kanaeleRoh = (r.kanaele && typeof r.kanaele === 'object' && !Array.isArray(r.kanaele)
    ? (r.kanaele as Record<string, unknown>)
    : {});
  const kanaele: BlockedEintrag['kanaele'] = {};
  if (kanaeleRoh.webhook === 'ok' || kanaeleRoh.webhook === 'fehler') kanaele.webhook = kanaeleRoh.webhook;
  if (kanaeleRoh.desktop === 'ok' || kanaeleRoh.desktop === 'fehler') kanaele.desktop = kanaeleRoh.desktop;
  return {
    art: r.art,
    grund_kurz: r.grund_kurz.slice(0, 240),
    hash: r.hash.slice(0, 64),
    zeit: r.zeit,
    kanaele,
  };
}

export function erstelleBenachrichtiger(o: {
  dateiPfad: () => string;
  holen?: typeof fetch;
  desktopFn?: DesktopFn;
  env?: NodeJS.ProcessEnv;
  logFehler?: (msg: string) => void;
}) {
  const env = o.env ?? process.env;
  const logFehler = o.logFehler ?? ((m: string) => console.error(m));
  const eintraege = new Map<string, BlockedEintrag>();
  const laufend = new Set<string>();
  const offen = new Set<Promise<void>>();
  let naechsterZyklus = 1;
  let geladen = false;

  const begrenze = (behalten?: string) => {
    while (eintraege.size > MAX_BLOCKED_EINTRAEGE) {
      let aeltester: string | null = null;
      let aeltesteZeit = Infinity;
      for (const [k, v] of eintraege) {
        if (k === behalten) continue;
        const ms = Date.parse(v.zeit);
        const wert = Number.isFinite(ms) ? ms : 0;
        if (wert < aeltesteZeit) {
          aeltesteZeit = wert;
          aeltester = k;
        }
      }
      if (!aeltester) break;
      eintraege.delete(aeltester);
    }
  };

  const lade = () => {
    if (geladen) return;
    geladen = true;
    try {
      const roh = liesSichereJsonDatei(o.dateiPfad(), 512 * 1024);
      if (!roh || typeof roh !== 'object' || Array.isArray(roh)) return;
      for (const [ticket, val] of Object.entries(roh as Record<string, unknown>)) {
        if (!ticket || ticket === '__proto__' || ticket === 'constructor' || ticket === 'prototype') continue;
        const sauber = bereinigeGespeichertenEintrag(val);
        if (sauber) eintraege.set(ticket, { ...sauber, zyklus: naechsterZyklus++ });
      }
      begrenze();
    } catch {}
  };

  const speichere = () => {
    try {
      begrenze();
      const obj = Object.create(null) as Record<string, Omit<BlockedEintrag, 'zyklus'>>;
      for (const [k, v] of eintraege) {
        const { zyklus: _z, ...ohneZyklus } = v;
        obj[k] = ohneZyklus;
      }
      schreibeSichereJsonDatei(o.dateiPfad(), obj);
    } catch (err) {
      const art = err instanceof Error ? err.name || 'Error' : 'Error';
      logFehler(`Blocked-Meldungen nicht speicherbar (${art})`);
    }
  };

  return {
    meldeBlocked(eingabe: BlockedEreignis & { konfig?: BenachrichtigungKonfig }) {
      lade();
      const k = eingabe.konfig ?? {};
      const tokenWert = k.webhook_token_env ? env[k.webhook_token_env] : undefined;
      const secrets = bekannteSecretWerte(env, [k.webhook_url, tokenWert]);
      const grundKurz = bereinigeBenachrichtigung(eingabe.grund, secrets, 240);
      const titelKurz = bereinigeBenachrichtigung(eingabe.titel, secrets, 140);
      const hash = eventHash(eingabe.art, grundKurz);

      const alt = eintraege.get(eingabe.ticket);
      const zyklus = alt && alt.hash === hash && alt.zyklus ? alt.zyklus : naechsterZyklus++;
      const neuEintrag: BlockedEintrag = alt && alt.hash === hash
        ? { ...alt, zyklus, kanaele: { ...alt.kanaele } }
        : { art: eingabe.art, grund_kurz: grundKurz, hash, zeit: eingabe.zeit, zyklus, kanaele: {} };

      eintraege.set(eingabe.ticket, neuEintrag);
      begrenze(eingabe.ticket);
      speichere();

      const brauchtWebhook = !!k.webhook_url && neuEintrag.kanaele.webhook !== 'ok';
      const brauchtDesktop = k.desktop === true && neuEintrag.kanaele.desktop !== 'ok';
      if (!brauchtWebhook && !brauchtDesktop) return;

      const schluessel = `${eingabe.ticket}\0${zyklus}`;
      if (laufend.has(schluessel)) return;
      laufend.add(schluessel);

      const job = (async () => {
        try {
          const ergebnisse: Partial<BlockedEintrag['kanaele']> = {};
          if (brauchtWebhook) {
            ergebnisse.webhook = await sendeWebhook(eingabe, grundKurz, titelKurz, k, {
              holen: o.holen,
              env,
              logFehler,
            });
          }
          if (brauchtDesktop) {
            ergebnisse.desktop = await sendeDesktop(eingabe, grundKurz, titelKurz, k, {
              desktopFn: o.desktopFn,
              logFehler,
            });
          }
          const aktuell = eintraege.get(eingabe.ticket);
          if (aktuell && aktuell.zyklus === zyklus) {
            aktuell.kanaele = { ...aktuell.kanaele, ...ergebnisse };
            speichere();
          }
        } finally {
          laufend.delete(schluessel);
        }
      })();
      offen.add(job);
      void job.finally(() => offen.delete(job));
    },

    entferne(ticket: string) {
      lade();
      if (eintraege.delete(ticket)) speichere();
    },

    eintragVon(ticket: string): BlockedEintrag | null {
      lade();
      return eintraege.get(ticket) ?? null;
    },

    alleTickets(): string[] {
      lade();
      return [...eintraege.keys()];
    },

    async warteAufAlle(): Promise<void> {
      while (offen.size > 0) {
        await Promise.allSettled([...offen]);
      }
    },
  };
}
