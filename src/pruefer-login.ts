// `dirigent pruefer-login <codex|claude|agy>`: meldet den Prüfer im Prüfer-Heim an (pruefer.ts prueferHeim), nicht im echten HOME.
// Legt das Heim 0700 an und startet im Terminal `codex login` (CODEX_HOME=<heim>/.codex) bzw. `claude auth login` (HOME=<heim>).
// Der Mensch führt das aus.
// agy meldet sich in derselben Hülle an, in der es später prüft: agy findet den Schlüsselbund auch ohne DBUS-Variable über
// /run/user/<uid>/bus und landete dann im echten Schlüsselbund. Die Hülle verdeckt /run/user, agy speichert die Anmeldung dann als Datei
// in <heim>/.gemini (eingebunden auf ~/.gemini wie im Betrieb).
import { spawnSync } from 'node:child_process';
import { chmodSync, mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { prueferBwrapArgs, prueferHeim } from './pruefer.ts';
import { anbieterName } from './config.ts';
import type { PrueferName } from './modelle.ts';
import { ohneToken } from './prozess.ts';

// Ohne --device-auth landet der Browser nach der Anmeldung auf localhost dieses Rechners: Das geht nur, wenn er hier läuft. Der Gerätecode geht
// überall, muss aber im ChatGPT-Konto erst eingeschaltet sein. Darum nur über SSH oder ohne grafische Sitzung.
export const codexFern = (env: NodeJS.ProcessEnv) => !!env.SSH_CONNECTION || !(env.DISPLAY || env.WAYLAND_DISPLAY);
export const codexLogin = (env: NodeJS.ProcessEnv) => ['codex', 'login', ...(codexFern(env) ? ['--device-auth'] : [])];

// Je Anbieter Befehl und Umgebung. codex über CODEX_HOME statt HOME: mit HOME im Heim findet der Desktop (KDE: ~/.config/kdeglobals)
// den Standardbrowser nicht und öffnet den Systemstandard; CODEX_HOME legt die Anmeldung trotzdem nur in <heim>/.codex ab.
// claude ohne CLAUDE_CONFIG_DIR: Die Variable des Dienstes führte sonst in seine eigene Anmeldung statt ins Heim (in der Hülle fehlt sie).
const BEFEHL: Record<PrueferName, (heim: string, env: NodeJS.ProcessEnv) => { befehl: string[]; env: NodeJS.ProcessEnv }> = {
  codex: (heim, env) => {
    mkdirSync(join(heim, '.codex'), { recursive: true, mode: 0o700 });
    return { befehl: codexLogin(env), env: { ...env, CODEX_HOME: join(heim, '.codex') } };
  },
  claude: (heim, env) => ({ befehl: ['claude', 'auth', 'login'], env: { ...env, HOME: heim, CLAUDE_CONFIG_DIR: undefined } }),
  agy: (heim, env) => {
    mkdirSync(join(heim, '.gemini'), { recursive: true, mode: 0o700 });
    return { befehl: ['bwrap', ...prueferBwrapArgs({ home: env.HOME || homedir(), uid: process.getuid?.(), cwd: heim, anbieter: 'agy', heim, env }), '--', 'agy', 'login', '--no-browser'], env: { ...env, HOME: heim } };
  },
};
// Prüfer-Heim anlegen (0700), dazu Befehl und Umgebung der Anmeldung. Gemeinsam für das Terminal (unten) und die Status-Seite (anmeldung.ts).
export function prueferAnmeldung(name: PrueferName, env: NodeJS.ProcessEnv) {
  const heim = prueferHeim(env);
  mkdirSync(heim, { recursive: true, mode: 0o700 });
  chmodSync(heim, 0o700);
  return { heim, ...BEFEHL[name](heim, env) };
}
const TEXT = {
  de: { aufruf: 'Aufruf: dirigent pruefer-login <codex|claude|agy>', start: (h: string) => `Anmeldung im Prüfer-Heim ${h} (deine eigenen Anmeldungen bleiben unberührt).`, fehler: (n: string) => `✗ ${n} nicht startbar (installiert und im PATH?)`, ende: (n: string) => `✗ ${n}: Anmeldung nicht abgeschlossen`, ok: 'Fertig. Prüfen: dirigent doctor' },
  en: { aufruf: 'Usage: dirigent pruefer-login <codex|claude|agy>', start: (h: string) => `Logging in inside the reviewer home ${h} (your own logins stay untouched).`, fehler: (n: string) => `✗ cannot start ${n} (installed and in PATH?)`, ende: (n: string) => `✗ ${n}: login not completed`, ok: 'Done. Check: dirigent doctor' },
};

export function prueferLoginCli(args: string[], env: NodeJS.ProcessEnv = ohneToken() as NodeJS.ProcessEnv): number {
  const t = TEXT[/^de/i.test(env.LANG ?? '') ? 'de' : 'en'];
  const name = anbieterName(args[0] ?? '');
  // agy meldet sich über Antigravity (agy) an: so heißt die Anmeldung in allen Meldungen.
  const anzeige = name === 'agy' ? (t === TEXT.de ? 'Antigravity-Anmeldung (agy)' : 'Antigravity login (agy)') : name;
  if (args.length !== 1 || !Object.hasOwn(BEFEHL, name)) { console.error(t.aufruf); return 1; }
  const { heim, befehl: [prog, ...rest], env: umgebung } = prueferAnmeldung(name as PrueferName, env);
  console.log(t.start(heim));
  const r = spawnSync(prog, rest, { stdio: 'inherit', env: umgebung });
  if (r.error) { console.error(t.fehler(anzeige)); return 1; }
  if (r.status !== 0) { console.error(t.ende(anzeige)); return 1; }
  console.log(t.ok);
  return 0;
}
