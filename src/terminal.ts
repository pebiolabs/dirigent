// Ein Terminalfenster auf dem Bildschirm des Benutzers öffnen (Seite „Verbindungen“, Knopf „Im Terminal neu anmelden“). Der Dienst hat oft
// selbst kein DISPLAY: systemd-run --user startet das Fenster mit der Umgebung des Benutzer-Managers und außerhalb der Dienst-cgroup.
import { existsSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';
import type { LaufFn } from './modelle.ts';

// Reihenfolge: erst, was der Desktop oder Debian als Standard nennt, dann bekannte Programme, je mit eigener Aufrufform.
const TERMINALS: [name: string, args: (befehl: string[]) => string[]][] = [
  ['xdg-terminal-exec', (b) => b],
  ['x-terminal-emulator', (b) => ['-e', ...b]],
  ['konsole', (b) => ['-e', ...b]],
  ['gnome-terminal', (b) => ['--', ...b]],
  ['ptyxis', (b) => ['--new-window', '--', ...b]],
  ['kitty', (b) => b],
  ['alacritty', (b) => ['-e', ...b]],
  ['xterm', (b) => ['-e', ...b]],
];
export function terminalAufruf(befehl: string[], pfad = process.env.PATH): string[] | null {
  const ordner = (pfad ?? '').split(':').filter(isAbsolute);
  for (const [name, args] of TERMINALS) {
    const programm = ordner.map((d) => join(d, name)).find((p) => existsSync(p));
    if (programm) return [programm, ...args(befehl)];
  }
  return null;
}

// Grafische Sitzung: Der Benutzer-Manager kennt DISPLAY oder WAYLAND_DISPLAY, und der Socket dazu ist da (nach dem Abmelden bleiben die
// Variablen bei Linger stehen). Ein DISPLAY mit Rechnernamen (ssh -X) zählt nicht.
export function hatBildschirm(umgebung: string, da: (p: string) => boolean = existsSync): boolean {
  const wert = (k: string) => new RegExp(`^${k}=(\\S+)$`, 'm').exec(umgebung)?.[1];
  const wayland = wert('WAYLAND_DISPLAY');
  const x11 = /^:(\d+)(?:\.\d+)?$/.exec(wert('DISPLAY') ?? '')?.[1];
  return !!(wayland && da(isAbsolute(wayland) ? wayland : join(wert('XDG_RUNTIME_DIR') ?? '/nonexistent', wayland))) || !!(x11 && da(`/tmp/.X11-unix/X${x11}`));
}

// Dasselbe für das Programm selbst (Startsymbol, Installer), nicht für den Benutzer-Manager.
export const eigenerBildschirm = (env: NodeJS.ProcessEnv): boolean =>
  hatBildschirm(['DISPLAY', 'WAYLAND_DISPLAY', 'XDG_RUNTIME_DIR'].map((k) => `${k}=${env[k] ?? ''}`).join('\n'));

type Weg = { lauf: LaufFn; env: Record<string, string | undefined>; signal: AbortSignal };
const FRIST_MS = 10_000;
export async function terminalDa(w: Weg): Promise<boolean> {
  if (!terminalAufruf([], w.env.PATH)) return false;
  return hatBildschirm(await w.lauf('systemctl', ['--user', 'show-environment'], { ...w, fristMs: FRIST_MS }).catch(() => ''));
}

// Diese Variablen des Dienstes bestimmen, welche Anmeldung gemeint ist; das Fenster hätte sonst andere. Keine davon ist geheim (argv).
const MIT = ['PATH', 'DIRIGENT_PRUEFER_HEIM', 'GH_CONFIG_DIR', 'CLAUDE_CONFIG_DIR'];
// Kehrt zurück, sobald das Terminalprogramm läuft. Fester Unit-Name: Solange das Fenster offen ist, scheitert ein zweites.
// KillMode=process: Terminals, die sich in den Hintergrund legen, bleiben offen.
export async function oeffneTerminal(name: string, befehl: string[], w: Weg): Promise<void> {
  const aufruf = terminalAufruf(befehl, w.env.PATH);
  if (!aufruf) throw new Error('kein Terminal gefunden');
  await w.lauf('systemd-run', ['--user', '--quiet', '--collect', '--service-type=exec', `--unit=${name}`, '-p', 'KillMode=process',
    ...MIT.flatMap((k) => (w.env[k] ? ['-E', `${k}=${w.env[k]}`] : [])), '--', ...aufruf], { ...w, fristMs: FRIST_MS });
}
