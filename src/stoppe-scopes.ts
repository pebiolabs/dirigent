// ExecStopPost (`dirigent stoppe-scopes [WORKFLOW.md]`): stoppt die dirigent-*-Scopes des Session-Benutzers (als_benutzer). Die Scopes des
// Dienstes stoppt die erste ExecStopPost-Zeile der Unit wie bisher direkt. Nur node:*-Importe: läuft auch, wenn node_modules nach einem
// unterbrochenen Update fehlt. session_benutzer (früher als_benutzer)/agent_bereich per Zeilen-Regex aus dem Kopf; fehlt oder ungültig: nichts tun.
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { userInfo } from 'node:os';
import { isAbsolute, normalize } from 'node:path';

// Nur einfache TOML-Zeichenketten ohne Escapes; alles andere gilt als nicht gesetzt (config.ts weist es beim Dienststart ohnehin ab).
function wert(kopf: string[], name: string): string | undefined {
  for (const z of kopf) {
    const m = new RegExp(`^${name}\\s*=\\s*(?:"([^"\\\\]*)"|'([^']*)')\\s*(?:#.*)?$`).exec(z);
    if (m) return m[1] ?? m[2];
  }
}
export function alsBenutzerAusKopf(text: string): { als: string; bereich: string } | null {
  const ende = text.search(/\r?\n---\r?\n/);
  const roh = ende >= 0 ? text.slice(0, ende) : text;
  const kopf: string[] = [];
  let offen = '';
  for (const z of roh.split(/\r?\n/).map((x) => x.trim())) {
    if (!offen && z.startsWith('[')) break; // nur Schlüssel auf oberster Ebene
    // Mehrzeiliger String als Wert (""" oder '''): bis zum Ende überspringen, seine Zeilen sind keine Schlüssel.
    const auf = offen ? undefined : /^[\w-]+\s*=\s*("""|''')(.*)$/.exec(z);
    const rest = auf ? auf[2] : z;
    offen = auf ? auf[1] : offen;
    // ponytail: maskierte Anführungszeichen darin und dreifache an anderer Stelle (Kommentar, Liste) wertet das hier nicht aus: aufhören
    // (fail-safe, dann wird nichts gestoppt); A's Scopes stoppt dann der nächste Dienststart.
    if (offen ? offen === '"""' && rest.includes('\\"') : /"""|'''/.test(z)) break;
    if (offen) { if (rest.includes(offen)) offen = ''; continue; }
    if (z && !z.startsWith('#')) kopf.push(z);
  }
  // als_benutzer: früherer Name, gilt weiter. Beide verschieden: ungültig wie in config.ts. Ob beide dastehen, sagt der rohe Text, nicht der
  // Zeilenparser: Stehen beide da und sind nicht nachweislich gleich (auch: einer mehrzeilig oder hinter einem Abbruch oben), nichts stoppen.
  const [neu, alt] = [wert(kopf, 'session_benutzer'), wert(kopf, 'als_benutzer')];
  if (/^\s*session_benutzer\s*=/m.test(roh) && /^\s*als_benutzer\s*=/m.test(roh) && neu !== alt) return null;
  const als = neu ?? alt;
  const bereich = wert(kopf, 'agent_bereich') ?? '/var/lib/dirigent';
  // Wie config.ts: Linux-Name, nicht root/all/Dienst-Benutzer; Bereich absolut und normalisiert.
  if (!als || !/^[a-z_][a-z0-9_-]{0,31}$/.test(als) || ['root', 'all', userInfo().username].includes(als)) return null;
  if (!isAbsolute(bereich) || normalize(bereich) !== bereich || bereich === '/' || bereich.endsWith('/')) return null;
  return { als, bereich };
}

type Ausfuehren = (befehl: string, args: string[]) => void;
const echt: Ausfuehren = (befehl, args) => { execFileSync(befehl, args, { cwd: '/', env: {}, stdio: ['ignore', 'ignore', 'inherit'], timeout: 30_000, killSignal: 'SIGKILL' }); };
export function stoppeScopesCli(workflow: string, fuehreAus: Ausfuehren = echt): number {
  let a: ReturnType<typeof alsBenutzerAusKopf> = null;
  try { a = alsBenutzerAusKopf(readFileSync(workflow, 'utf8')); } catch {}
  if (!a) return 0;
  try {
    const uid = Number(execFileSync('/usr/bin/id', ['-u', '--', a.als], { encoding: 'utf8', timeout: 10_000 }).trim());
    // Wie alsA (als-benutzer.ts), nur das Nötigste: sudo + env -i, A's User-Manager über XDG_RUNTIME_DIR/D-Bus.
    fuehreAus('/usr/bin/sudo', ['-n', '-H', '-u', a.als, '--', '/usr/bin/env', '-i', `HOME=${a.bereich}/agent`, `USER=${a.als}`, `LOGNAME=${a.als}`, 'PATH=/usr/bin:/bin',
      `XDG_RUNTIME_DIR=/run/user/${uid}`, `DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${uid}/bus`, 'systemctl', '--user', 'stop', 'dirigent-*.scope']);
    return 0;
  } catch (err) {
    console.error(`stoppe-scopes: ${(err as Error).message.split('\n')[0]}`);
    return 1;
  }
}
