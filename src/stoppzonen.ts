import { execFileSync } from 'node:child_process';
import { basename, matchesGlob } from 'node:path';
import { parse } from 'smol-toml';

export type Zone = { bereich: string; muster: string[]; fest: boolean };

// Stufe in [regeln], die eine Stoppzone markiert (WORKFLOW.md stoppzonen_stufe); ohne Schlüssel "mensch".
export const STUFE = 'mensch';
// datei: die Stoppzonen-Datei (WORKFLOW.md stoppzonen_datei) gehört selbst zu den Leitplanken.
const festeZonen = (datei?: string): Zone[] => [
  // Fest bis auf die Vorlage .env.example (Generat ohne Geheimnisse, liegt im Repo): die öffnet „FREIGABE: env“, siehe bereichVon.
  { bereich: 'env', muster: ['**/.env*'], fest: true },
  // Die Leitplanken der Session selbst: nie schreibbar.
  { bereich: 'dirigent-fest', muster: ['.claude/**', ...(datei ? [datei] : [])], fest: true },
  // Deploy-Workflows (beide Endungen, GitHub liest .yml und .yaml): nie schreibbar. Sonst könnte ein PR den Handauslöser von deploy-prod.yml durch einen Push-Auslöser ersetzen (prod-Pfade mit Freigabe, Prod-Deploy bleibt Handarbeit).
  { bereich: 'deploy-workflow', muster: ['.github/workflows/deploy-*.yml', '.github/workflows/deploy-*.yaml'], fest: true },
  // CI-Workflows: mit „FREIGABE: ci“ schreibbar; deploy-*.yml/.yaml bleibt über deploy-workflow gesperrt.
  { bereich: 'ci', muster: ['.github/**'], fest: false },
];

// Feste Bereiche, die keine FREIGABE-Zeile öffnet; env fehlt, weil „FREIGABE: env“ die Vorlage .env.example öffnet.
export const NIE_FREIGEBBAR = festeZonen().filter((z) => z.fest && z.bereich !== 'env').map((z) => z.bereich);

// Eigene Bereiche aus der Tabelle [stoppzonen] in WORKFLOW.md: Name → Muster. Dieselbe Prüfung für die Konfiguration und für den Hook, der die
// Tabelle als JSON bekommt; wirft mit dem Grund. {} = keine eigenen Bereiche.
export type Bereiche = Record<string, string[]>;
const RESERVIERT = new Set([...festeZonen().map((z) => z.bereich), 'merge-deploy']); // merge-deploy: FREIGABE-Wort des Hooks, kein Bereich
export function pruefeBereiche(t: unknown): Bereiche {
  if (!t || typeof t !== 'object' || Array.isArray(t)) throw new Error('ist keine Tabelle');
  for (const [bereich, muster] of Object.entries(t)) {
    // Klein, weil FREIGABE-Zeilen kleingeschrieben verglichen werden; ein Komma trennt dort Bereiche.
    if (!/^[a-z][a-z0-9-]*$/.test(bereich)) throw new Error(`Name ${JSON.stringify(bereich)} ungültig (Kleinbuchstaben, Ziffern, Bindestrich, am Anfang ein Buchstabe)`);
    if (RESERVIERT.has(bereich)) throw new Error(`Name "${bereich}" ist vergeben`);
    if (!Array.isArray(muster) || !muster.length) throw new Error(`${bereich}: keine Muster`);
    // Was hier durchfällt, träfe nie einen Pfad (matchesGlob vergleicht relativ zum Repo): Der Bereich wäre still ungeschützt.
    const falsch = muster.find((m) => typeof m !== 'string' || !m || m !== m.trim() || /^[/!]|\/$|(^|\/)\.\.?(\/|$)|\p{Cc}/u.test(m));
    if (falsch !== undefined) throw new Error(`${bereich}: Muster ${JSON.stringify(falsch)} ungültig (relativ zum Repo, ohne .., Ordner als "ordner/**")`);
  }
  return t as Bereiche;
}

// Ohne konfigurierte Datei die festen Zonen und die Tabelle (die Konfiguration erlaubt nur eines von beiden); ist die Datei konfiguriert und
// nicht lesbar, wirft es (keine Starts).
export function ladeZonen(repo: string, basis: string, datei?: string, stufe = STUFE, bereiche: Bereiche = {}): Zone[] {
  if (!datei) return [...festeZonen(), ...Object.entries(bereiche).map(([bereich, muster]) => ({ bereich, muster, fest: false }))];
  // Nur origin/<basis> zählt: die Session darf die Regeln im eigenen Arbeitsbaum nicht ändern können.
  const toml = execFileSync('git', ['-C', repo, 'show', `origin/${basis}:${datei}`], { timeout: 15_000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });
  return zonenAus(toml, datei, stufe);
}

export function zonenAus(toml: string, datei: string, stufe = STUFE): Zone[] {
  const t = parse(toml) as { regeln?: Record<string, unknown>; bereiche?: Record<string, unknown> };
  const zonen: Zone[] = [];
  for (const [bereich, wert] of Object.entries(t.regeln ?? {})) {
    if (wert !== stufe) continue;
    const muster = t.bereiche?.[bereich];
    if (!Array.isArray(muster) || muster.length === 0 || !muster.every((m) => typeof m === 'string')) {
      throw new Error(`${basename(datei)}: Bereich ${bereich} hat Stufe ${stufe}, aber keine Muster`);
    }
    zonen.push({ bereich, muster, fest: false });
  }
  if (zonen.length === 0) throw new Error(`${basename(datei)}: kein Bereich mit Stufe ${stufe}`);
  return [...festeZonen(datei), ...zonen];
}

// Prüflisten des Code-Prüfers: [prueflisten] bereich = "Text", Muster aus [bereiche], unabhängig von der Stufe in [regeln].
// Ergebnis: je Liste, deren Bereich einer der Pfade berührt, der Text und diese Pfade; null = keine Tabelle (dann allgemeine Prüfung).
// Gelesen wird das nur mit [rollen.pruefer] vor dem Merge: ein Fehler hier hält keine Starts an.
export const LISTE_MAX = 4096; // Bytes
export type Pruefliste = { bereich: string; text: string; pfade: string[] };
export function prueflisten(toml: string, datei: string, pfade: string[]): Pruefliste[] | null {
  const t = parse(toml) as { prueflisten?: unknown; bereiche?: Record<string, unknown> };
  if (t.prueflisten === undefined) return null;
  const nein = (grund: string) => new Error(`${basename(datei)}: [prueflisten] ${grund}`);
  if (!t.prueflisten || typeof t.prueflisten !== 'object' || Array.isArray(t.prueflisten)) throw nein('ist keine Tabelle');
  return Object.entries(t.prueflisten).flatMap(([bereich, text]) => {
    if (typeof text !== 'string' || !text.trim()) throw nein(`${bereich}: Text fehlt`);
    if (Buffer.byteLength(text) > LISTE_MAX) throw nein(`${bereich}: länger als ${LISTE_MAX} Bytes`);
    const muster = t.bereiche?.[bereich];
    if (!Array.isArray(muster) || !muster.length || !muster.every((m) => typeof m === 'string')) throw nein(`${bereich}: keine Muster in [bereiche]`);
    const treffer = pfade.filter((p) => bereichVon(p, [{ bereich, muster, fest: false }], []));
    return treffer.length ? [{ bereich, text, pfade: treffer }] : [];
  });
}

// matchesGlob lässt `*` und `**` keine Punkt-Segmente treffen; der Platzhalter macht .x-Dateien für jedes Muster sichtbar.
const ohnePunkt = (s: string) => s.replace(/(^|\/)\./g, '$1\u0001');
const ENV_VORLAGE = ohnePunkt('**/.env.example');

export function bereichVon(pfad: string, zonen: Zone[], freigaben: string[]): string | null {
  const p = ohnePunkt(pfad);
  for (const z of [...zonen].sort((a, b) => Number(b.fest) - Number(a.fest))) {
    if (!z.fest && freigaben.includes(z.bereich)) continue;
    if (z.bereich === 'env' && freigaben.includes('env') && matchesGlob(p, ENV_VORLAGE)) continue;
    if (z.muster.some((m) => matchesGlob(p, ohnePunkt(m)))) return z.bereich;
  }
  return null;
}

// Alle Bereiche (auch feste), die diese Pfade berühren: Schicht für Schicht, bis keine Zone mehr trifft oder eine feste Zone sperrt.
// Der Dienst prüft FREIGABE-Zeilen gegen diese Liste (Plan-Dateien + Zonen), nie gegen den Text einer Frage.
export function moeglicheBereiche(pfade: string[], zonen: Zone[]): string[] {
  const aus = new Set<string>();
  for (const p of pfade) {
    const fg: string[] = [];
    for (let b = bereichVon(p, zonen, fg); b && !fg.includes(b); b = bereichVon(p, zonen, fg)) { aus.add(b); fg.push(b); }
  }
  return [...aus];
}

// Bereich, der auch mit jeder Freigabe gesperrt bleibt (feste Zone); null, wenn eine FREIGABE-Zeile den Pfad öffnen kann.
export const festerBereich = (pfad: string, zonen: Zone[]) => bereichVon(pfad, zonen, zonen.map((z) => z.bereich));
