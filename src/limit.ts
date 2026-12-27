import { randomBytes } from 'node:crypto';
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import type { LimitInfo } from './lauf.ts';

export type LimitKonfig = {
  aktiv?: boolean;
  drossel_ab?: number;
  drossel_parallel?: number;
  stopp_ab?: number;
  warnung_bremst?: boolean;
  verfall_min?: number;
};

export type LimitSchwellen = {
  aktiv: boolean;
  drosselAb: number;
  drosselParallel: number;
  stoppAb: number;
  warnungBremst: boolean;
  verfallMin: number;
};

export type LimitBremseStufe = 'aus' | 'drossel' | 'stopp';

export type LimitBremseStand = {
  aktiv: boolean;
  stufe: LimitBremseStufe;
  maxParallelEffektiv: number;
  bis: number | null;
  ausloeser: LimitInfo | null;
  schwellen: {
    drosselAb: number;
    drosselParallel: number;
    stoppAb: number;
    warnungBremst: boolean;
    verfallMin: number;
  };
};

export const MAX_FENSTER = 32;
export const MAX_DATE_MS = 8.64e15;
const UNBEKANNT_KEY = '_unbekannt';
const VERBOTENE_KEYS = new Set(['__proto__', 'constructor', 'prototype']);

export function schwellenVon(konfig?: LimitKonfig): LimitSchwellen {
  return {
    aktiv: konfig?.aktiv ?? true,
    drosselAb: konfig?.drossel_ab ?? 0.80,
    drosselParallel: konfig?.drossel_parallel ?? 1,
    stoppAb: konfig?.stopp_ab ?? 0.92,
    warnungBremst: konfig?.warnung_bremst ?? true,
    verfallMin: konfig?.verfall_min ?? 60,
  };
}

function bereinigterText(raw: unknown, maxLen = 64): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/[\x00-\x1f\x7f]/g, '').trim();
  if (!s || s.length > maxLen) return null;
  return s;
}

export function normalisiereLimitTyp(raw: unknown): string | null {
  const s = bereinigterText(raw, 64);
  if (!s || VERBOTENE_KEYS.has(s)) return null;
  return s;
}

export function bereinigeLimitInfo(raw: unknown): LimitInfo | null {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const status = bereinigterText(r.status, 64);
  if (!status) return null;
  const limitTyp = normalisiereLimitTyp(r.limitTyp);

  let resetsAtMs: number | null = null;
  if (r.resetsAtMs !== null && r.resetsAtMs !== undefined) {
    if (typeof r.resetsAtMs !== 'number' || !Number.isFinite(r.resetsAtMs) || r.resetsAtMs < 0 || r.resetsAtMs > MAX_DATE_MS) {
      return null;
    }
    resetsAtMs = r.resetsAtMs;
  }

  let auslastung: number | null = null;
  if (r.auslastung !== null && r.auslastung !== undefined) {
    if (typeof r.auslastung !== 'number' || !Number.isFinite(r.auslastung) || r.auslastung < 0 || r.auslastung > 10) {
      return null;
    }
    auslastung = r.auslastung;
  }

  if (typeof r.beobachtetAm !== 'number' || !Number.isFinite(r.beobachtetAm) || r.beobachtetAm < 0 || r.beobachtetAm > MAX_DATE_MS) {
    return null;
  }

  return {
    status,
    limitTyp,
    resetsAtMs,
    auslastung,
    beobachtetAm: r.beobachtetAm,
  };
}

export function fensterKey(info: Pick<LimitInfo, 'limitTyp'>): string {
  return info.limitTyp && !VERBOTENE_KEYS.has(info.limitTyp) ? info.limitTyp : UNBEKANNT_KEY;
}

function effektiveStufeRang(info: LimitInfo, schwellen = schwellenVon()): number {
  if (!info.status.startsWith('allowed')) return 4;
  if (info.auslastung !== null && info.auslastung >= schwellen.stoppAb) return 3;
  if ((info.auslastung !== null && info.auslastung >= schwellen.drosselAb)
    || (schwellen.warnungBremst && info.status === 'allowed_warning')) return 2;
  return 1;
}

export function istStrenger(neu: LimitInfo, alt: LimitInfo, schwellen?: LimitSchwellen): boolean {
  const hardNeu = !neu.status.startsWith('allowed') ? 1 : 0;
  const hardAlt = !alt.status.startsWith('allowed') ? 1 : 0;
  if (hardNeu !== hardAlt) return hardNeu > hardAlt;
  if (schwellen) {
    const sNeu = effektiveStufeRang(neu, schwellen);
    const sAlt = effektiveStufeRang(alt, schwellen);
    if (sNeu !== sAlt) return sNeu > sAlt;
  }
  const aNeu = neu.auslastung ?? -1;
  const aAlt = alt.auslastung ?? -1;
  if (aNeu !== aAlt) return aNeu > aAlt;
  const wNeu = neu.status === 'allowed_warning' ? 1 : 0;
  const wAlt = alt.status === 'allowed_warning' ? 1 : 0;
  if (wNeu !== wAlt) return wNeu > wAlt;
  return (neu.resetsAtMs ?? 0) > (alt.resetsAtMs ?? 0);
}

export function fuegeFensterEin(fenster: Map<string, LimitInfo>, info: unknown, schwellen?: LimitSchwellen): void {
  const v = bereinigeLimitInfo(info);
  if (!v) return;
  const key = fensterKey(v);
  const alt = fenster.get(key);
  if (!alt) {
    if (fenster.size >= MAX_FENSTER) {
      let aeltesterKey: string | null = null;
      let aeltesteZeit = Infinity;
      for (const [k, eintrag] of fenster) {
        if (eintrag.beobachtetAm < aeltesteZeit) {
          aeltesteZeit = eintrag.beobachtetAm;
          aeltesterKey = k;
        }
      }
      if (aeltesterKey !== null) fenster.delete(aeltesterKey);
    }
    fenster.set(key, v);
    return;
  }
  if (v.beobachtetAm > alt.beobachtetAm) {
    fenster.set(key, v);
  } else if (v.beobachtetAm === alt.beobachtetAm && istStrenger(v, alt, schwellen)) {
    fenster.set(key, v);
  }
}

export function vereineFensterMit(
  schwellen: LimitSchwellen | undefined,
  ...listen: (Map<string, LimitInfo> | Record<string, LimitInfo> | Iterable<LimitInfo> | null | undefined)[]
): Map<string, LimitInfo> {
  const out = new Map<string, LimitInfo>();
  for (const quelle of listen) {
    if (!quelle) continue;
    if (quelle instanceof Map) {
      for (const v of quelle.values()) fuegeFensterEin(out, v, schwellen);
    } else if (Symbol.iterator in Object(quelle)) {
      for (const v of quelle as Iterable<LimitInfo>) fuegeFensterEin(out, v, schwellen);
    } else if (typeof quelle === 'object') {
      for (const v of Object.values(quelle)) fuegeFensterEin(out, v, schwellen);
    }
  }
  return out;
}

export function vereineFenster(
  ...listen: (Map<string, LimitInfo> | Record<string, LimitInfo> | Iterable<LimitInfo> | null | undefined)[]
): Map<string, LimitInfo> {
  return vereineFensterMit(undefined, ...listen);
}

export function istFensterFrisch(info: LimitInfo, jetztMs: number, verfallMs: number): boolean {
  if (info.resetsAtMs !== null) return jetztMs < info.resetsAtMs;
  return jetztMs - info.beobachtetAm < verfallMs;
}

export function frischeFenster(fenster: Map<string, LimitInfo>, jetztMs: number, verfallMin: number): LimitInfo[] {
  const verfallMs = verfallMin * 60_000;
  return [...fenster.values()]
    .filter((f) => istFensterFrisch(f, jetztMs, verfallMs))
    .sort((a, b) => (a.limitTyp ?? '').localeCompare(b.limitTyp ?? ''));
}

export function bewerteLimitBremse(
  fenster: Map<string, LimitInfo>,
  konfig: LimitKonfig | undefined,
  maxParallel: number,
  jetztMs: number,
): LimitBremseStand {
  const s = schwellenVon(konfig);
  const schwellen = {
    drosselAb: s.drosselAb,
    drosselParallel: s.drosselParallel,
    stoppAb: s.stoppAb,
    warnungBremst: s.warnungBremst,
    verfallMin: s.verfallMin,
  };
  if (!s.aktiv) {
    return { aktiv: false, stufe: 'aus', maxParallelEffektiv: maxParallel, bis: null, ausloeser: null, schwellen };
  }
  const verfallMs = s.verfallMin * 60_000;
  const aktiv = frischeFenster(fenster, jetztMs, s.verfallMin);
  const endeVon = (f: LimitInfo) => f.resetsAtMs ?? f.beobachtetAm + verfallMs;
  const staerkster = (liste: LimitInfo[]) => liste.reduce((best, cur) => (istStrenger(cur, best, s) ? cur : best));

  const stopps = aktiv.filter((f) => !f.status.startsWith('allowed') || (f.auslastung !== null && f.auslastung >= s.stoppAb));
  if (stopps.length) {
    return {
      aktiv: true,
      stufe: 'stopp',
      maxParallelEffektiv: 0,
      bis: Math.max(...stopps.map(endeVon)),
      ausloeser: staerkster(stopps),
      schwellen,
    };
  }

  const drosseln = aktiv.filter(
    (f) => (f.auslastung !== null && f.auslastung >= s.drosselAb) || (s.warnungBremst && f.status === 'allowed_warning'),
  );
  if (drosseln.length) {
    return {
      aktiv: true,
      stufe: 'drossel',
      maxParallelEffektiv: Math.min(maxParallel, s.drosselParallel),
      bis: Math.max(...drosseln.map(endeVon)),
      ausloeser: staerkster(drosseln),
      schwellen,
    };
  }

  return { aktiv: false, stufe: 'aus', maxParallelEffektiv: maxParallel, bis: null, ausloeser: null, schwellen };
}

function pruefeElternDir(dir: string) {
  const st = lstatSync(dir, { throwIfNoEntry: false });
  if (!st) return;
  if (st.isSymbolicLink() || !st.isDirectory()) {
    throw new Error(`${dir}: unsicheres Verzeichnis (kein regulärer Ordner)`);
  }
}

export function liesSichereJsonDatei(pfad: string, maxBytes = 256 * 1024): unknown | null {
  const dir = dirname(pfad);
  const dirSt = lstatSync(dir, { throwIfNoEntry: false });
  if (!dirSt) return null;
  if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
    throw new Error(`${dir}: unsicheres Verzeichnis (Symlink abgewiesen)`);
  }
  const st = lstatSync(pfad, { throwIfNoEntry: false });
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isFile()) {
    throw new Error(`${pfad}: keine reguläre Datei (Symlink abgewiesen)`);
  }
  if (st.size > maxBytes) {
    throw new Error(`${pfad}: größer als ${maxBytes} Bytes`);
  }
  return JSON.parse(readFileSync(pfad, 'utf8'));
}

export function schreibeSichereJsonDatei(pfad: string, daten: unknown): void {
  const dir = dirname(pfad);
  pruefeElternDir(dir);
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  pruefeElternDir(dir);
  const zielSt = lstatSync(pfad, { throwIfNoEntry: false });
  if (zielSt && (zielSt.isSymbolicLink() || !zielSt.isFile())) {
    throw new Error(`${pfad}: Ziel ist Symlink oder keine reguläre Datei`);
  }
  const tmp = join(dir, `.${basename(pfad)}.${randomBytes(8).toString('hex')}.tmp`);
  try {
    writeFileSync(tmp, JSON.stringify(daten), { flag: 'wx', mode: 0o600 });
    renameSync(tmp, pfad);
  } catch (err) {
    rmSync(tmp, { force: true });
    throw err;
  }
}

export type LimitDateiStand = {
  pauseQuelle: 'cli_reset' | 'fallback' | null;
  letztesLimit: LimitInfo | null;
  fenster: Map<string, LimitInfo>;
};

export function ladeLimitDatei(pfad: string): LimitDateiStand {
  const out: LimitDateiStand = { pauseQuelle: null, letztesLimit: null, fenster: new Map() };
  try {
    const roh = liesSichereJsonDatei(pfad);
    if (!roh || typeof roh !== 'object' || Array.isArray(roh)) return out;
    const d = roh as Record<string, unknown>;
    if (d.pauseQuelle === 'cli_reset' || d.pauseQuelle === 'fallback') out.pauseQuelle = d.pauseQuelle;
    const letztes = bereinigeLimitInfo(d.letztesLimit);
    if (letztes) {
      out.letztesLimit = letztes;
      fuegeFensterEin(out.fenster, letztes);
    }
    if (d.fenster && typeof d.fenster === 'object' && !Array.isArray(d.fenster)) {
      for (const v of Object.values(d.fenster as Record<string, unknown>)) {
        fuegeFensterEin(out.fenster, v);
      }
    }
  } catch {}
  return out;
}

export function speichereLimitDatei(
  pfad: string,
  stand: { pauseQuelle: 'cli_reset' | 'fallback' | null; letztesLimit: LimitInfo | null; fenster: Map<string, LimitInfo> },
): void {
  const obj = Object.create(null) as Record<string, LimitInfo>;
  let n = 0;
  for (const [k, v] of stand.fenster) {
    if (n >= MAX_FENSTER) break;
    if (!VERBOTENE_KEYS.has(k)) {
      obj[k] = v;
      n++;
    }
  }
  schreibeSichereJsonDatei(pfad, {
    pauseQuelle: stand.pauseQuelle,
    letztesLimit: stand.letztesLimit,
    fenster: obj,
  });
}
