// git auf dem eigenen Klon eines Tickets (nur als_benutzer): Der Ticket-Ordner ist ein vollständiger Klon, dessen .git die Session ganz
// beschreiben kann (auch config und hooks). Darum läuft jedes git darauf nur hier: ein festes Shell-Stück als A in einer engen Hülle und einem
// eigenen Scope. Werte gehen nur als geprüfte Positionsargumente hinein, zurück kommen nur Daten: geprüft, begrenzt, nie ausgeführt.
// Die Antwort kann die Session trotzdem fälschen (ihre Konfiguration wirkt auf git); verbindlich prüft erst der Dienst am importierten Bundle.
import { join } from 'node:path';
import { aktuellerHash, ALS_A, alsA, bereich, codeVon, spiegelUrl, systemProgramm, uidVon, type AWeg } from './als-benutzer.ts';
import { pfade } from './arbeitsplatz.ts';
import type { Einstellungen } from './config.ts';
import { arbeitsbaumAus } from './hook.ts';
import { mitStrengerHuelle, scopeArgs } from './lauf.ts';
import { BUNDLE_MAX } from './uebernahme.ts';

const MB = 1024 * 1024;
const SHA = /^[0-9a-f]{40}$/;
// Enger als git: beginnt mit Buchstabe, Ziffer oder _ (nie eine Option), kein „..“ (Bereich), keine Leer- oder Shell-Zeichen.
const REF = /^(?!.*\.\.)\w[\w./-]{0,249}$/;
const BASIS = `refs/remotes/origin/`;

// Je Zweck EIN Aufruf mit allen git-Befehlen darin (jeder Aufruf kostet sudo, systemd-run und bwrap). args: Muster je Positionsargument.
// Volle Ref-Namen (refs/remotes/origin/…): ein gleichnamiger lokaler Zweig oder Tag der Session gilt so nicht.
// status mit --no-renames: jeder Eintrag hat genau einen Pfad, alte und neue Namen stehen beide da.
const STATUS = 'm=0; if git rev-parse -q --verify MERGE_HEAD >/dev/null; then m=1; fi';
const LISTE = 'git status --porcelain -z --no-renames --untracked-files=all';
type Op = { skript: string; args: RegExp[]; max: number; frist: number };
const OPS = {
  stand: { args: [], max: 16 * MB, frist: 60_000, skript: `set -e
z=$(git branch --show-current)
h=$(git rev-parse --verify 'HEAD^{commit}')
${STATUS}
printf '%s\\0%s\\0%s\\0' "$z" "$h" "$m"
${LISTE}` },
  geaendert: { args: [REF, /^(?:holen)?$/], max: 16 * MB, frist: 2 * 60_000, skript: `set -e
if [ -n "$2" ]; then git fetch -q origin "$1"; fi
${STATUS}
printf '%s\\0' "$m"
git diff --name-only --no-renames -z "${BASIS}$1...HEAD" --
printf '\\0'
${LISTE}` },
  hole: { args: [REF], max: MB, frist: 60_000, skript: 'git fetch -q origin "$1"' },
  // Nur bei sauberem Arbeitsbaum, ohne Hooks (wie arbeitsplatz.ts ziehVor); jeder Fehler: nichts tun.
  ziehVor: { args: [REF], max: MB, frist: 2 * 60_000, skript: `git fetch -q origin "$1" && s=$(git status --porcelain --untracked-files=all) && [ -z "$s" ] &&
git -c core.hooksPath=/dev/null merge --ff-only --no-autostash --no-overwrite-ignore -q "${BASIS}$1"
exit 0` },
  entschlacke: { args: [], max: MB, frist: 60_000, skript: 'git clean -fdXq' },
  rettungscommit: { args: [REF], max: MB, frist: 5 * 60_000, skript: `set -e
offen() { git status --porcelain --untracked-files=all --ignore-submodules=none; }
s=$(offen)
if [ -z "$s" ]; then echo sauber; exit 0; fi
u=$(git ls-files -u)
if [ -n "$u" ]; then echo konflikte; exit 0; fi
git add -A
git commit -q --no-verify -m "Rettung vor dem Aufräumen [$1]" >&2
s=$(offen)
if [ -z "$s" ]; then echo gerettet; else echo unsauber; fi` },
  zweige: { args: [REF], max: MB, frist: 60_000, skript: `set -e
l=$(git for-each-ref --format='%(refname:lstrip=2) %(objectname)' "refs/heads/agent/$1" "refs/heads/agent/$1-*")
[ -n "$l" ] || exit 0
printf '%s\\n' "$l" | while read -r z s; do
  n=$(git rev-list -n 1 "$s" --not --remotes) || exit 1
  if [ -n "$n" ]; then n=1; else n=0; fi
  printf '%s %s %s\\n' "$z" "$s" "$n"
done` },
  // Ohne ersten Wert das vollständige Bundle des Zweigs (Rettung, wenn dem Dienst-Repo die Voraussetzungen fehlen).
  bundle: { args: [/^(?:[0-9a-f]{40})?$/, REF], max: BUNDLE_MAX, frist: 5 * 60_000, skript: 'exec git bundle create - "${1:+$1..}$2"' },
  // Vollständiger Klon (kein --shared: Verweise machten ihn von der Pflege des Spiegels abhängig) in den vorhandenen leeren Ordner.
  // ponytail: kostet je Ticket die Größe des Git-Verzeichnisses; Ausbau: Verweise auf den Spiegel mit eigener Pflege-Regel.
  anlegen: { args: [/^file:\/\/\/[^\0\n]{1,4000}$/, REF, REF], max: MB, frist: 30 * 60_000, skript: `set -e
git clone -q --no-checkout -- "$1" .
git -c core.hooksPath=/dev/null checkout -q -b "$2" "${BASIS}$3"` },
} satisfies Record<string, Op>;

// Enger als huelle() für Sessions: beschreibbar nur Ticket-Ordner und Ablage (schreiben und frei leer, kein .claude/.cache/.npm), kein
// gemeinsames Git-Verzeichnis. --unshare-pid mit --die-with-parent: endet das Shell-Stück, enden auch Hintergrundprozesse eingeschleuster
// Befehle; sonst hielten sie den Scope am Leben, und das Ticket gälte als belegt.
export function klonHuelle(e: Einstellungen, ticket: string, befehl: string, args: string[], hash?: string): [string, string[]] {
  if (!e.als_benutzer) throw new Error('git im Klon: nur mit session_benutzer');
  const { worktree, ablage } = pfade(e, ticket);
  const { agent } = bereich(e);
  const [b, a] = mitStrengerHuelle(befehl, args, {
    home: agent, worktrees: join(agent, 'worktrees'), dirigentDir: codeVon(e, hash), frei: [], schreiben: [],
    worktree, ablage, try: true, uid: uidVon(e.als_benutzer),
  });
  return [systemProgramm(b), ['--unshare-pid', '--die-with-parent', ...a]];
}

class ArgumentFehler extends Error {}

async function gitImKlon(e: Einstellungen, ticket: string, op: keyof typeof OPS, args: string[], weg = ALS_A, max: number = OPS[op].max): Promise<Buffer> {
  if (!e.als_benutzer) throw new ArgumentFehler('git im Klon: nur mit session_benutzer');
  const o: Op = OPS[op];
  if (args.length !== o.args.length || !args.every((x, i) => o.args[i].test(x))) throw new ArgumentFehler(`git im Klon (${op}): Argumente ungültig: ${JSON.stringify(args)}`);
  const { worktree } = pfade(e, ticket);
  const hash = aktuellerHash(e);
  const scope = `dirigent-${ticket}-git${op.toLowerCase()}-${Date.now()}-${hash}`;
  const [b, a] = klonHuelle(e, ticket, 'sh', ['-c', o.skript, 'sh', ...args], hash);
  try {
    return await weg.lauf(alsA(e, 'systemd-run', scopeArgs(scope, b, a), { cwd: worktree, hash }), max, o.frist);
  } catch (err) {
    // Frist oder Größengrenze: der Dienst darf A's Prozesse nicht beenden, darum über den Scope (wie inHuelle).
    await weg.stoppe(e, scope).catch(() => {});
    throw new Error(`git im Klon (${op}): ${(err as Error).message}`, { cause: err });
  }
}

const ungueltig = (op: string, grund: string) => new Error(`git im Klon (${op}): Antwort ungültig (${grund})`);
// Die ersten Felder, je mit NUL beendet und gegen ihr Muster geprüft; dazu der Rest.
function kopf(op: string, b: Buffer, muster: RegExp[]): [string[], Buffer] {
  const werte = muster.map((m, i) => {
    const n = b.indexOf(0);
    const w = n < 0 || n > 1000 ? undefined : b.subarray(0, n).toString('utf8');
    if (w === undefined || !m.test(w)) throw ungueltig(op, `Feld ${i + 1}`);
    b = b.subarray(n + 1);
    return w;
  });
  return [werte, b];
}
// Einträge, jeder mit NUL beendet, keiner leer; länger als ein Pfad (PATH_MAX) oder ohne Schluss-NUL ist ein Fehler.
function liste(op: string, b: Buffer, muster = /^[^]/): string[] {
  const f = b.toString('utf8').split('\0');
  if (f.pop() !== '' || f.some((x) => x.length > 4100 || !muster.test(x))) throw ungueltig(op, 'Liste');
  return f;
}
// Liste und Rest, getrennt durch ein leeres Feld (Pfade sind nie leer).
function teile(op: string, b: Buffer): [Buffer, Buffer] {
  const n = b[0] === 0 ? 0 : b.indexOf('\0\0') + 1;
  if (n === 0 && b[0] !== 0) throw ungueltig(op, 'Trenner');
  return [b.subarray(0, n), b.subarray(n + 1)];
}
const EINTRAG = /^[ MTADU?!]{2} [^]/;
const text = (b: Buffer) => b.toString('utf8');
export const zweigMuster = (ticket: string) => new RegExp(`^agent/${ticket}(?:-\\d+)?$`);
function pruefeZweig(op: string, ticket: string, zweig: string) {
  if (!zweigMuster(ticket).test(zweig)) throw new ArgumentFehler(`git im Klon (${op}): kein Zweig von ${ticket}: ${JSON.stringify(zweig)}`);
}

// status: Einträge „XY pfad“ (Auswertung: arbeitsbaumAus). zweig leer = kein Zweig ausgecheckt; den Namen wählt die Session, ob er zum Ticket
// gehört, prüft der Aufrufer (Halt mit Text statt Fehler).
export type KlonStand = { zweig: string; head: string; imMerge: boolean; status: string[] };
export async function stand(e: Einstellungen, ticket: string, weg?: AWeg): Promise<KlonStand> {
  const [[zweig, head, m], rest] = kopf('stand', await gitImKlon(e, ticket, 'stand', [], weg), [/^[^\0-\x20\x7f]{0,250}$/, SHA, /^[01]$/]);
  return { zweig, head, imMerge: m === '1', status: liste('stand', rest, EINTRAG) };
}
// Wie hook.ts geaendert: Zweig gegen origin/<basis> plus Arbeitsbaum. holen: vorher aus dem Spiegel (den der Dienst nachgezogen hat).
export async function geaendert(e: Einstellungen, ticket: string, basis: string, holen: boolean, weg?: AWeg): Promise<string[]> {
  const [[m], rest] = kopf('geaendert', await gitImKlon(e, ticket, 'geaendert', [basis, holen ? 'holen' : ''], weg), [/^[01]$/]);
  const [diff, status] = teile('geaendert', rest);
  return [...liste('geaendert', diff), ...arbeitsbaumAus(liste('geaendert', status, EINTRAG).join('\0'), m === '1')];
}
export async function hole(e: Einstellungen, ticket: string, basis: string, weg?: AWeg) {
  await gitImKlon(e, ticket, 'hole', [basis], weg);
}
// Still wie bisher: ein gescheitertes Vorziehen (auch Frist) ändert nichts, die Session merged selbst. Nur ungültige Argumente werfen.
export async function ziehVor(e: Einstellungen, ticket: string, basis: string, weg?: AWeg) {
  try { await gitImKlon(e, ticket, 'ziehVor', [basis], weg); } catch (err) { if (err instanceof ArgumentFehler) throw err; }
}
export async function entschlacke(e: Einstellungen, ticket: string, weg?: AWeg) {
  await gitImKlon(e, ticket, 'entschlacke', [], weg);
}
export async function rettungscommit(e: Einstellungen, ticket: string, weg?: AWeg): Promise<'sauber' | 'gerettet'> {
  const aus = text(await gitImKlon(e, ticket, 'rettungscommit', [ticket], weg));
  if (aus === 'sauber\n' || aus === 'gerettet\n') return aus.trim() as 'sauber' | 'gerettet';
  if (aus === 'konflikte\n') throw new Error('ungelöste Konflikte');
  if (aus === 'unsauber\n') throw new Error('Arbeitsbaum nach Rettungscommit nicht sauber');
  throw ungueltig('rettungscommit', 'Wort');
}
// Zweige agent/<T> und agent/<T>-<n>; offen = hat Commits auf keinem Remote-Zweig. Andere Namen (agent/<T>-x) fallen heraus wie bisher.
export type KlonZweig = { zweig: string; sha: string; offen: boolean };
export async function zweige(e: Einstellungen, ticket: string, weg?: AWeg): Promise<KlonZweig[]> {
  const zeilen = text(await gitImKlon(e, ticket, 'zweige', [ticket], weg)).split('\n');
  if (zeilen.pop() !== '') throw ungueltig('zweige', 'Zeilenende');
  return zeilen.map((z) => {
    const t = /^([^\s\0]{1,250}) ([0-9a-f]{40}) ([01])$/.exec(z);
    if (!t) throw ungueltig('zweige', 'Zeile');
    return { zweig: t[1], sha: t[2], offen: t[3] === '1' };
  }).filter((z) => zweigMuster(ticket).test(z.zweig));
}
// von: Basis-SHA oder '' (vollständig); bis: HEAD (Übergabe) oder ein Zweig des Tickets (Rettung). Der Ref im Bundle heißt HEAD bzw.
// refs/heads/<zweig>. Bytes unverändert; den Inhalt prüft der Import im Dienst (uebernahme.ts).
export async function bundle(e: Einstellungen, ticket: string, von: string, bis: string, weg?: AWeg, max?: number): Promise<Buffer> {
  if (bis !== 'HEAD') pruefeZweig('bundle', ticket, bis);
  const roh = await gitImKlon(e, ticket, 'bundle', [von, bis === 'HEAD' ? bis : `refs/heads/${bis}`], weg, max);
  if (!/^# v[23] git bundle\n/.test(roh.subarray(0, 20).toString('latin1'))) throw ungueltig('bundle', 'kein Bundle');
  return roh;
}
// zweig: neuer lokaler Zweig; start: Zweig des Spiegels, von dem er abgeht. Die Fälle aus worktreeStart wählt der Aufrufer: veröffentlichter
// Zweig (start = zweig) oder neu ab der Basis (start = Basis-Zweig). Der dritte (Zweig schon lokal) kommt in einem frischen Klon nicht vor.
// Der Spiegel braucht safe.directory in A's ~/.gitconfig (klonA); -c auf der Befehlszeile wirkt beim Klonen nicht.
export async function anlegen(e: Einstellungen, ticket: string, zweig: string, start: string, weg?: AWeg) {
  pruefeZweig('anlegen', ticket, zweig);
  await gitImKlon(e, ticket, 'anlegen', [spiegelUrl(e), zweig, start], weg);
}
