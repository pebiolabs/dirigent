// `dirigent einrichtung [WORKFLOW.md]` (nur als_benutzer): führt den Befehl `einrichtung` des Betreibers einmal als A aus, um Werkzeuge in A's HOME
// zu installieren. Nie durch den Dienst selbst. Der Dienst merkt sich nur den Hash des zuletzt erfolgreich gelaufenen Befehls; fehlt er oder
// weicht er ab, startet er keine Sessions (dirigent.ts schritt3) und doctor zeigt ✗. Der Hash belegt den Lauf, nicht den Zustand des HOME danach.
import { createHash } from 'node:crypto';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { ALS_A, alsA, bereich, codeVon, scopesA, systemProgramm, uidVon } from './als-benutzer.ts';
import { sperreZustand } from './arbeitsplatz.ts';
import { ladeWorkflow, type Einstellungen, type Sprache } from './config.ts';
import { mitStrengerHuelle, scopeArgs } from './lauf.ts';
import { schreibeAtomar } from './prozess.ts';

const FRIST_MS = 30 * 60_000;
const TEXT = {
  de: { aufruf: 'Aufruf: dirigent einrichtung [WORKFLOW.md]', leer: 'WORKFLOW.md hat keinen Befehl `einrichtung`; nichts zu tun.', laeuft: 'einrichtung läuft als Session-Benutzer (höchstens 30 Minuten; Ausgabe nur bei einem Fehler) …',
    fertig: '✓ einrichtung gelaufen. Dienst starten: systemctl --user start dirigent', sperre: (m: string) => `${m}. Dienst erst stoppen (systemctl --user stop dirigent), dann \`dirigent einrichtung\`, dann starten.`,
    scopesUnbekannt: 'Scopes des Session-Benutzers nicht abrufbar; einrichtung läuft nur, wenn sicher keine Session aktiv ist.',
    scopeAktiv: (s: string[]) => `Beim Session-Benutzer läuft noch: ${s.join(', ')}. Warten oder als dieser Benutzer mit \`systemctl --user stop <Scope>\` beenden, dann erneut.`,
    abgebrochen: 'einrichtung abgebrochen.', gescheitert: (m: string) => `einrichtung gescheitert: ${m}\nBis zu einem erfolgreichen \`dirigent einrichtung\` startet der Dienst keine Sessions.` },
  en: { aufruf: 'Usage: dirigent einrichtung [WORKFLOW.md]', leer: 'WORKFLOW.md has no `einrichtung` command; nothing to do.', laeuft: 'running einrichtung as the session user (30 minutes at most; output only on failure) …',
    fertig: '✓ einrichtung done. Start the service: systemctl --user start dirigent', sperre: (m: string) => `${m}. Stop the service first (systemctl --user stop dirigent), then \`dirigent einrichtung\`, then start it.`,
    scopesUnbekannt: 'Scopes of the session user not available; einrichtung only runs when certainly no session is active.',
    scopeAktiv: (s: string[]) => `Still running as the session user: ${s.join(', ')}. Wait, or stop it as that user with \`systemctl --user stop <scope>\`, then try again.`,
    abgebrochen: 'einrichtung aborted.', gescheitert: (m: string) => `einrichtung failed: ${m}\nThe service starts no sessions until \`dirigent einrichtung\` succeeds.` },
};

const hashDatei = (e: Pick<Einstellungen, 'worktrees'>) => join(e.worktrees, '.dirigent', 'einrichtung');
const hashVon = (befehl: string) => createHash('sha256').update(befehl).digest('hex');
// true = Befehl gesetzt, aber in dieser Fassung nicht erfolgreich gelaufen. Ohne Befehl immer false, ohne Dateizugriff.
export function einrichtungOffen(e: Pick<Einstellungen, 'worktrees' | 'einrichtung'>): boolean {
  if (!e.einrichtung) return false;
  try { return readFileSync(hashDatei(e), 'utf8').trim() !== hashVon(e.einrichtung); } catch { return true; }
}

// HOME von A ganz beschreibbar (auch .local, als letzter Bind über den Nur-Lese-Ordnern), worktrees ganz verdeckt, sonst alles nur lesbar.
// Hülle, damit der Befehl keine Ticket-Ordner und keinen D-Bus erreicht, auch wenn er versehentlich etwas ausführt, das eine Session geändert hat
// (HOME_SCHREIBEN, Anbieter-Ordner, isolation_pfade).
export function einrichtungHuelle(e: Einstellungen, befehl: string, args: string[]): [string, string[]] {
  const { agent } = bereich(e);
  const [b, a] = mitStrengerHuelle(befehl, args, {
    home: agent, worktrees: join(agent, 'worktrees'), dirigentDir: codeVon(e), frei: [agent], schreiben: [], try: true, uid: uidVon(e.als_benutzer!),
  });
  return [systemProgramm(b), ['--unshare-pid', '--die-with-parent', ...a]];
}

// null = gelaufen, sonst der Grund. Hält bis zum Ende dieselbe Sperre wie der Dienst: Dienst und einrichtung schließen sich aus.
export async function fuehreEinrichtungAus(e: Einstellungen, sprache: Sprache, weg = ALS_A, scopes = () => scopesA(e, 'dirigent')): Promise<string | null> {
  const t = TEXT[sprache];
  if (!e.als_benutzer || !e.einrichtung) return t.leer;
  let gibFrei: () => void;
  try { gibFrei = sperreZustand(e.worktrees); } catch (err) { return t.sperre((err as Error).message); }
  // Mit _ statt - nach dirigent: stoppe-scopes (dirigent-*, ExecStopPost) träfe sonst eine laufende einrichtung, wenn jemand den Dienst startet.
  const scope = `dirigent_einrichtung-${Date.now()}`;
  let abbruch = false;
  const brichAb = () => { abbruch = true; void weg.stoppe(e, scope).catch(() => {}); };
  const signale = ['SIGINT', 'SIGTERM', 'SIGHUP'] as const;
  for (const s of signale) process.on(s, brichAb);
  try {
    const aktiv = await scopes(); // verwaiste Sessions; auch eine einrichtung, deren Aufrufer abgestürzt ist
    if (!aktiv) return t.scopesUnbekannt;
    if (aktiv.length) return t.scopeAktiv(aktiv);
    if (abbruch) return t.abgebrochen;
    rmSync(hashDatei(e), { force: true });
    const [b, a] = einrichtungHuelle(e, 'sh', ['-c', `cd\nexec 1>&2\n${e.einrichtung}`]);
    try {
      await weg.lauf(alsA(e, 'systemd-run', scopeArgs(scope, b, a), { cwd: bereich(e).agent }), undefined, FRIST_MS);
    } catch (err) {
      await weg.stoppe(e, scope).catch(() => {});
      return abbruch ? t.abgebrochen : t.gescheitert((err as Error).message);
    }
    if (abbruch) return t.abgebrochen; // Signal kam, der Befehl endete trotzdem mit Exit 0: gilt nicht als gelaufen
    schreibeAtomar(hashDatei(e), hashVon(e.einrichtung));
    return null;
  } finally {
    for (const s of signale) process.off(s, brichAb);
    gibFrei();
  }
}

export async function einrichtungCli(args: string[], o: { standardWorkflow: string; aus?: (s: string) => void }): Promise<number> {
  const aus = o.aus ?? ((s: string) => console.log(s));
  if (args.length > 1 || args[0]?.startsWith('-')) { aus(TEXT.de.aufruf); return 1; }
  let e: Einstellungen;
  try { ({ e } = ladeWorkflow(args[0] ?? o.standardWorkflow)); } catch (err) { aus(`✗ ${(err as Error).message}`); return 1; }
  const t = TEXT[e.sprache];
  if (!e.einrichtung) { aus(t.leer); return 0; }
  aus(t.laeuft);
  let grund: string | null;
  try { grund = await fuehreEinrichtungAus(e, e.sprache); } catch (err) { grund = (err as Error).message; }
  aus(grund ? `✗ ${grund}` : t.fertig);
  return grund ? 1 : 0;
}
