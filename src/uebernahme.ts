// Übergabe per Bundle (nur als_benutzer): Die Session (A) committet nur, Push und PR übernimmt der Dienst. A liefert seinen Stand als Bundle
// (als A erzeugt, stdout als Bytes); der Dienst speichert es als neue eigene Datei, prüft und importiert es in sein Repo und führt nie git in
// A's Repo aus. Zwei Schritte: nimmEntgegen (Import und Stoppzonen, vor der Prüfung) und uebernimm (Push und PR). Was git in A's
// Klon zu einer SHA zeigt, bestimmt die Session (git replace, Attribute, Index); darum gilt ab dem Import nur noch der importierte Commit:
// Stoppzonen und Push hängen an derselben Basis und derselben SHA. Wiederaufnahme nach Absturz über uebernahme.json im
// Dienst-Zustand des Tickets (A sieht ihn nicht).
import { existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { schreibeAtomar } from './prozess.ts';
import type { Texte } from './texte.ts';

export const BUNDLE_MAX = 100 * 1024 * 1024;
export const PFADE_MAX = 3000;
export const DATEI = 'uebernahme.json';
const SHA = /^[0-9a-f]{40}$/;
// Maßgebliche Prüfungen im Dienst-Repo: keine System-Konfiguration, keine Ersatz-Objekte (refs/replace), keine Hooks, kein Prompt.
export const HART = { GIT_CONFIG_NOSYSTEM: '1', GIT_NO_REPLACE_OBJECTS: '1', GIT_TERMINAL_PROMPT: '0' };

// Ein Eintrag je Übergabe: vorbereitet (vor dem Push gespeichert), gepusht, fertig (PR bekannt oder ohne GitHub).
// erwartet: Stand des Zweigs auf origin vor diesem Push ('' = Zweig fehlte); repo: Dienst-Repo der Übergabe.
export type Eintrag = { repo: string; zweig: string; basis: string; sha: string; erwartet: string; stand: 'vorbereitet' | 'gepusht' | 'fertig'; pr?: string };
export const liesUebernahme = (zustand: string): Eintrag[] => {
  const f = join(zustand, DATEI);
  try { return existsSync(f) ? (JSON.parse(readFileSync(f, 'utf8')) as Eintrag[]).filter((x) => SHA.test(x?.sha)) : []; } catch { return []; }
};
// Veröffentlichte Commits (Nachweis für rette): nur was der Dienst wirklich gepusht hat.
export const uebernommen = (zustand: string) => liesUebernahme(zustand).filter((x) => x.stand !== 'vorbereitet').map((x) => x.sha);
// Merge-Erwartung: der PR-Kopf muss genau der zuletzt vom Dienst übernommene und veröffentlichte Stand dieses Zweigs sein.
export const kopfUebernommen = (zustand: string, zweig: string, oid: string) =>
  liesUebernahme(zustand).filter((x) => x.zweig === zweig && x.stand !== 'vorbereitet').at(-1)?.sha === oid;

type Git = (args: string[], env?: Record<string, string>) => Promise<string>;
type PrInfo = { number: number; url: string; state: string; baseRefName: string; headRefOid?: string; isCrossRepository?: boolean };
export type UebernahmeOpts = {
  ticket: string; basisZweig: string; zustand: string; repo: string;
  basis?: string; // vorab festgelegte Basis-SHA (N-B, dirigent.ts festeBasis); ohne sie origin/<basis> jetzt
  git: Git; // im Dienst-Repo
  gh?: (args: string[]) => Promise<string>; // ohne: kein PR (Datei-Tracker der Demo)
  a: { zweig: string; head: string; offen: string[] }; // als A gelesen: aktueller Zweig, HEAD, git status
  bundle: (basis: string) => Promise<Buffer>; // als A: git bundle create - <basis>..HEAD
  zonen: (pfade: string[], basis: string) => Promise<string | undefined>; // Halt-Text bei nicht freigegebener Stoppzone
  titel: string; text: string; max?: number;
};
export type UebernahmeErgebnis = { sha: string; pr?: string } | { halt: string };
// Importierter, auf Stoppzonen geprüfter Stand; pfade: alle geänderten Pfade gegenüber der Basis, bei Umbenennungen beide.
export type Entgegengenommen = { zweig: string; sha: string; basis: string; pfade: string[] };

export async function nimmEntgegen(o: Omit<UebernahmeOpts, 'gh' | 'titel' | 'text'>, T: Texte): Promise<Entgegengenommen | { halt: string }> {
  const { ticket: t, git } = o;
  const halt = (g: string) => ({ halt: T.uebergabe(g) });
  const zweig = o.a.zweig;
  if (!new RegExp(`^agent/${t}(-\\d+)?$`).test(zweig)) return halt(T.uebergabeZweig(zweig));
  if (o.a.offen.length) return halt(T.uebergabeOffen(o.a.offen.slice(0, 5).join(', ')));
  const sha = o.a.head;
  if (!SHA.test(sha)) return halt(T.uebergabeBundle('HEAD'));
  const letzte = liesUebernahme(o.zustand).filter((x) => x.zweig === zweig).at(-1);
  if (letzte && letzte.repo !== o.repo) return halt(T.uebergabeRepo(letzte.repo));
  // Basis: bei Wiederaufnahme desselben Stands die gespeicherte, sonst die vorab festgelegte. Weichen beide voneinander ab, passt dieser Lauf
  // nicht zur begonnenen Übergabe: Halt.
  if (letzte?.sha === sha && o.basis && o.basis !== letzte.basis) return halt(T.uebergabeBasis(o.basis, letzte.basis));
  const basis = (letzte?.sha === sha ? letzte.basis : undefined) ?? o.basis
    ?? (await git(['rev-parse', '--verify', '-q', `refs/remotes/origin/${o.basisZweig}^{commit}`], HART)).trim();
  if (!SHA.test(basis)) return halt(T.uebergabeLeer);
  const ref = `refs/dirigent/eingang/${t}`;
  try { await importiere(o, basis, sha, ref); } catch (err) { return halt(T.uebergabeBundle((err as Error).message.split('\n')[0].slice(0, 300))); }

  // Prüfung vor dem Push, nur aus vertrauenswürdigen Quellen: importierter Commit und Basis-SHA im Dienst-Repo, Stoppzonen aus der Basis.
  const mbs = (await git(['merge-base', '--all', basis, sha], HART).catch(() => '')).split('\n').filter(Boolean);
  if (!mbs.length || Number((await git(['rev-list', '--count', `${basis}..${sha}`], HART)).trim()) < 1) return halt(T.uebergabeLeer);
  const pfade = new Set<string>();
  for (const mb of mbs) for (const p of (await git(['diff', '--name-only', '--no-renames', '-z', mb, sha], HART)).split('\0')) if (p) pfade.add(p);
  if (pfade.size >= PFADE_MAX) return halt(T.uebergabeZuViele(PFADE_MAX));
  const zone = await o.zonen([...pfade], basis);
  return zone ? halt(zone) : { zweig, sha, basis, pfade: [...pfade] };
}

// Push und PR genau des entgegengenommenen Stands; A's Klon spielt keine Rolle mehr. Stoppzonen noch einmal unmittelbar vor dem Push: eine
// Freigabe kann während Prüfung und Review entfallen sein (zonen liest dafür das Ticket neu; wirft es, ist nichts gepusht).
export async function uebernimm(o: Omit<UebernahmeOpts, 'a' | 'bundle' | 'max' | 'basis'>, g: Entgegengenommen, T: Texte): Promise<UebernahmeErgebnis> {
  const { git } = o;
  const { zweig, sha, basis } = g;
  const halt = (grund: string) => ({ halt: T.uebergabe(grund) });
  const letzte = liesUebernahme(o.zustand).filter((x) => x.zweig === zweig).at(-1);

  // Wiederaufnahme (N-C) streng gegen den zuletzt gespeicherten Eintrag dieses Zweigs: origin steht genau auf dem zuletzt veröffentlichten
  // Stand (bei „vorbereitet“ auch noch auf dem Stand davor), bei der ersten Übergabe fehlt der Zweig. Ohne Eintrag, aber mit offenem PR des
  // Zweigs (Übergang von der Zeit, als die Session selbst pushte): dessen Kopf ist die Ausgangserwartung. Ein bekannter PR muss derselbe sein.
  const remote = (await git(['ls-remote', 'origin', `refs/heads/${zweig}`])).split('\t')[0].trim();
  let pr: PrInfo | undefined;
  if (o.gh) {
    // gh kennt kein <owner>:<zweig>: Fork-PRs fremder Nutzer mit demselben Zweignamen fallen heraus und blockieren die Übergabe nicht.
    const prs = JSON.parse(await o.gh(['pr', 'list', '--head', zweig, '--state', 'all', '--limit', '20', '--json', 'number,url,state,baseRefName,headRefOid,isCrossRepository'])) as PrInfo[];
    pr = prs.filter((x) => x.isCrossRepository !== true).sort((x, y) => y.number - x.number)[0];
    if (pr && (pr.state !== 'OPEN' || pr.baseRefName !== o.basisZweig)) return halt(T.uebergabePr(pr.url, pr.state, pr.baseRefName));
  }
  if (letzte?.pr && pr?.url !== letzte.pr) return halt(T.uebergabePrWeg(letzte.pr));
  const erwartet = letzte ? (letzte.stand === 'vorbereitet' ? [letzte.erwartet, letzte.sha] : [letzte.sha]) : pr ? [pr.headRefOid ?? '?'] : [''];
  if (!erwartet.includes(remote)) return halt(T.uebergabeFremd(zweig, remote || '–'));
  const merke = (stand: Eintrag['stand'], x: Partial<Eintrag> = {}) => {
    const neu: Eintrag = { repo: o.repo, zweig, basis, sha, erwartet: remote, stand, ...(pr ? { pr: pr.url } : {}), ...x };
    schreibeAtomar(join(o.zustand, DATEI), JSON.stringify([...liesUebernahme(o.zustand).filter((y) => !(y.zweig === zweig && y.sha === sha)), neu]));
  };
  const zone = await o.zonen(g.pfade, basis);
  if (zone) return halt(zone);
  merke('vorbereitet');
  // Die SHA selbst, nicht refs/dirigent/eingang/<T>: der Ref hält nur die Objekte fest und ist beweglich.
  if (remote !== sha) {
    await git(['-c', 'core.hooksPath=/dev/null', 'push', '-q', '--no-verify', `--force-with-lease=refs/heads/${zweig}:${remote}`, 'origin', `${sha}:refs/heads/${zweig}`]);
  }
  merke('gepusht');
  if (!o.gh) { merke('fertig'); return { sha }; }
  let url = pr?.url;
  if (!url) {
    const body = join(o.zustand, 'pr-text.md');
    writeFileSync(body, o.text, { mode: 0o600 });
    try {
      url = (await o.gh(['pr', 'create', '--head', zweig, '--base', o.basisZweig, '--title', o.titel, '--body-file', body])).trim().split('\n').at(-1);
    } finally { rmSync(body, { force: true }); }
  }
  merke('fertig', { pr: url });
  return { sha, pr: url };
}

// Bundle als neue Dienst-Datei (0600, nie eine Datei von A erneut öffnen), dann im Dienst-Repo: genau ein Ref (quelle: HEAD, bei der Rettung
// refs/heads/<zweig>) mit dem erwarteten Commit, Voraussetzungen vorhanden (bundle verify), Import nach ref (refs/dirigent/eingang/<T> bzw.
// refs/dirigent/rettung/…), Typ commit. Die Datei ist danach weg.
export async function importiere(o: Pick<UebernahmeOpts, 'git' | 'zustand' | 'bundle' | 'max'>, basis: string, sha: string, ref: string, quelle = 'HEAD') {
  const roh = await o.bundle(basis);
  const max = o.max ?? BUNDLE_MAX;
  if (roh.length > max) throw new Error(`Bundle größer als ${max} Bytes`);
  const f = join(o.zustand, `eingang-${sha}.bundle`);
  rmSync(f, { force: true });
  writeFileSync(f, roh, { flag: 'wx', mode: 0o600 });
  try {
    const heads = (await o.git(['bundle', 'list-heads', f], HART)).trim().split('\n').filter(Boolean);
    if (heads.length !== 1 || heads[0] !== `${sha} ${quelle}`) throw new Error(`erwartet genau einen Ref ${quelle} auf ${sha}, gefunden: ${heads.join(', ').slice(0, 200) || 'keinen'}`);
    await o.git(['bundle', 'verify', '-q', f], HART);
    await o.git(['-c', 'core.hooksPath=/dev/null', '-c', 'transfer.fsckObjects=true', 'fetch', '-q', '--no-tags', '--no-write-fetch-head', f, `+${quelle}:${ref}`], HART);
    if ((await o.git(['cat-file', '-t', sha], HART)).trim() !== 'commit' || (await o.git(['rev-parse', '--verify', ref], HART)).trim() !== sha) {
      throw new Error(`${ref} ist nicht der Commit ${sha}`);
    }
  } finally { rmSync(f, { force: true }); }
}
