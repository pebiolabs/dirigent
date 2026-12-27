// Vertrauensprüfung für das Dienst-Repo (nur als_benutzer): Der Dienst führt darin git aus und folgt dabei dessen config, Hooks und Verweisen.
// Könnte der Session-Benutzer A dort schreiben oder einen Teil des Pfads tauschen, liefen Befehle von ihm als Dienst-Benutzer. Gelesen wird
// ohne git (es läse genau die ungeprüfte config).
// ponytail: geprüft werden die Pfadkette, das Git-Verzeichnis selbst und config, commondir, gitdir, HEAD darin, nicht jede Datei darunter
// (objects/, refs/, hooks/) und nicht, wohin include.path oder alternates der config des Dienstes zeigen; die schreibt nur der Dienst.
import { lstatSync, realpathSync, type Stats } from 'node:fs';
import { dirname, isAbsolute, join } from 'node:path';
import { ALS_A, alsA, bereich, uidVon } from './als-benutzer.ts';
import type { Einstellungen } from './config.ts';
import { liesSicher } from './prozess.ts';
import { TEXTE } from './texte.ts';

class Grund extends Error {}
type E = Pick<Einstellungen, 'repo' | 'als_benutzer' | 'agent_bereich' | 'isolation_pfade'>;

// null = in Ordnung, sonst der Grund mit dem betroffenen Pfad. Jeder Zweifel (Pfad fehlt, Probe läuft nicht) ist ein Grund.
export async function pruefeDienstRepo(e: E, sprache: 'de' | 'en', weg = ALS_A): Promise<string | null> {
  if (!e.als_benutzer) return null;
  const t = TEXTE[sprache];
  const a = e.als_benutzer;
  const pfade = new Map<string, Stats>();
  // Jede Komponente eines Pfads aufnehmen, so wie der Kernel sie durchläuft (auch vor einem „..“); ein Symlink darin ist ein Grund.
  const nimm = (p: string) => {
    const st = lstatSync(p, { throwIfNoEntry: false });
    if (!st) throw new Grund(t.repoFehlt(p));
    if (st.isSymbolicLink()) throw new Grund(t.repoSymlink(p));
    pfade.set(p, st);
  };
  const gehe = (von: string, pfad: string) => {
    let p = isAbsolute(pfad) ? '/' : von;
    for (const s of pfad.split('/')) if (s && s !== '.') nimm(p = s === '..' ? dirname(p) : join(p, s));
    return p;
  };
  try {
    nimm('/');
    if (!isAbsolute(e.repo)) throw new Grund(t.repoFehlt(e.repo));
    const repo = gehe('/', e.repo);
    let git = gehe(repo, '.git');
    const ziele = new Set([repo, git]);
    // .git als Verweisdatei (Worktree, --separate-git-dir), darin ggf. commondir: beides sind Pfade, denen git folgt.
    if (!pfade.get(git)!.isDirectory()) {
      const ziel = /^gitdir: (.+)\n?$/.exec(liesSicher(git, 4096).toString('utf8'))?.[1];
      if (!ziel) throw new Grund(t.repoFehlt(git));
      git = gehe(repo, ziel);
      ziele.add(git);
    }
    const gemeinsam = join(git, 'commondir');
    const verzeichnisse = [git, ...(lstatSync(gemeinsam, { throwIfNoEntry: false }) ? [gehe(git, liesSicher(gemeinsam, 4096).toString('utf8').replace(/\n$/, ''))] : [])];
    for (const d of verzeichnisse) {
      ziele.add(d);
      for (const f of ['config', 'commondir', 'gitdir', 'HEAD'].map((n) => join(d, n))) if (lstatSync(f, { throwIfNoEntry: false })) { nimm(f); ziele.add(f); }
    }

    const echt = (p: string) => { try { return realpathSync(p); } catch { return p; } };
    const verboten = [bereich(e).agent, dirname(bereich(e).agent), ...(e.isolation_pfade ?? [])].flatMap((p) => [p, echt(p)]).map((p) => p.replace(/(?<=.)\/+$/, ''));
    const uid = uidVon(a, sprache);
    for (const [p, st] of pfade) {
      const unter = verboten.find((v) => p === v || p.startsWith(v === '/' ? v : `${v}/`));
      if (unter) throw new Grund(t.repoUnter(p, unter));
      if (st.uid === uid) throw new Grund(t.repoBeschreibbar(p, a)); // der Besitzer kann sich das Schreibrecht jederzeit geben
      // Ordner über dem Repo mit Sticky-Bit (/tmp): dort kann A nur eigene Einträge anlegen, keinen fremden tauschen (wie pruefeSpiegel);
      // dass der nächste Teil nicht A gehört, prüft die Zeile darüber.
      if (!ziele.has(p) && st.mode & 0o1000) continue;
      let ja = true;
      try { await weg.lauf(alsA(e, '/usr/bin/test', ['-w', p]), 4096, 10_000); } catch (err) {
        // Nur Exit 1 ohne jede Meldung heißt „nicht beschreibbar“: sudo scheitert ebenfalls mit Exit 1, nennt aber einen Grund.
        const x = err as { code?: unknown; fehler?: unknown };
        if (x.code !== 1 || x.fehler !== '') throw new Grund(t.repoProbe(p, (err as Error).message.split('\n')[0].slice(0, 300)));
        ja = false;
      }
      if (ja) throw new Grund(t.repoBeschreibbar(p, a));
    }
    return null;
  } catch (err) {
    return err instanceof Grund ? err.message : t.repoProbe(e.repo, (err as Error).message.split('\n')[0].slice(0, 300));
  }
}

// Für den Dienst: Ergebnis gemerkt, damit im Normalfall kein Takt sudo aufruft. Neu geprüft wird beim ersten Aufruf, bei geänderter
// Konfiguration und nach 5 Minuten, dann aber nur, wenn ein Start ansteht (faellig) oder der letzte Stand ein Fehler war (Behebung bemerken).
// ponytail: eine Änderung der Rechte fällt so erst nach bis zu 5 Minuten auf; je Start prüfen, wenn das nicht reicht.
const FRIST_MS = 5 * 60_000;
export function repoWaechter(pruefe = pruefeDienstRepo, jetzt = Date.now) {
  let stand: { schluessel: string; zeit: number; grund: string | null } | undefined;
  return async (e: E, sprache: 'de' | 'en', faellig: boolean, weg = ALS_A): Promise<string | null> => {
    if (!e.als_benutzer) return null;
    const schluessel = JSON.stringify([e.repo, e.isolation_pfade, e.agent_bereich, e.als_benutzer, sprache]);
    if (stand?.schluessel !== schluessel || ((faellig || stand.grund) && jetzt() - stand.zeit >= FRIST_MS)) stand = { schluessel, zeit: jetzt(), grund: await pruefe(e, sprache, weg) };
    return stand.grund;
  };
}
