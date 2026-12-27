// `dirigent oeffnen [WORKFLOW.md]` (Startsymbol im Anwendungsmenü): öffnet die Status-Seite im Standardbrowser, bei Chromium-Browsern als
// eigenes Fenster. Nur die nackte Adresse: Der Schlüssel liegt nach `schluessel-link` schon in diesem Browser und stünde sonst in der
// Prozessliste, die auch eine Session lesen kann. Startet den Dienst nie: ein gestoppter Dienst kann Absicht sein.
import { execFileSync, spawn } from 'node:child_process';
import { ladeWorkflow } from './config.ts';
import { findeImPath } from './installieren.ts';
import { eigenerBildschirm } from './terminal.ts';

// .desktop-Name des Standardbrowsers → Programme (Debian-Paket, Snap). Alles andere öffnet xdg-open als Reiter.
// ponytail: Flatpak fehlt (Aufruf nicht am echten Programm geprüft); com.brave.Browser und com.google.Chrome heißen als Paket und als
// Flatpak gleich und zählen darum nicht. Erweitern, wenn jemand es dort prüft.
const CHROMIUM: Record<string, string[]> = {
  'brave-browser.desktop': ['brave-browser', 'brave-browser-stable'],
  'brave_brave.desktop': ['brave'],
  'google-chrome.desktop': ['google-chrome', 'google-chrome-stable'],
  'chromium.desktop': ['chromium'],
  'chromium-browser.desktop': ['chromium-browser', 'chromium'],
  'chromium_chromium.desktop': ['chromium'],
  'microsoft-edge.desktop': ['microsoft-edge', 'microsoft-edge-stable'],
  'vivaldi-stable.desktop': ['vivaldi-stable', 'vivaldi'],
};
export function browserAufruf(standard: string, adresse: string, finde: (name: string) => string | undefined): string[] {
  const programm = (Object.hasOwn(CHROMIUM, standard) ? CHROMIUM[standard] : []).map(finde).find((p) => p);
  return programm ? [programm, `--app=${adresse}`] : ['xdg-open', adresse];
}

const TEXT = {
  de: {
    aufruf: 'Aufruf: dirigent oeffnen [WORKFLOW.md]',
    aus: (a: string) => `Unter ${a} antwortet kein dirigent. Starten: systemctl --user start dirigent`,
    bildschirm: (a: string) => `Keine grafische Sitzung. Adresse der Status-Seite: ${a}`,
    browser: (a: string) => `Es ließ sich kein Browser öffnen. Adresse der Status-Seite: ${a}`,
  },
  en: {
    aufruf: 'Usage: dirigent oeffnen [WORKFLOW.md]',
    aus: (a: string) => `No dirigent answers at ${a}. Start it: systemctl --user start dirigent`,
    bildschirm: (a: string) => `No graphical session. Address of the status page: ${a}`,
    browser: (a: string) => `No browser could be opened. Address of the status page: ${a}`,
  },
};

export type OeffnenDeps = {
  standardWorkflow: string;
  env?: NodeJS.ProcessEnv;
  antwortet?: (adresse: string) => Promise<boolean>;
  standardbrowser?: () => string;
  starte?: (aufruf: string[]) => Promise<void>; // wirft, wenn sich das Programm nicht starten lässt
  bildschirm?: (env: NodeJS.ProcessEnv) => boolean;
  melde?: (text: string) => void;
};
// Nur ein dirigent zählt, nicht irgendein Programm auf diesem Port.
const echtAntwortet = async (adresse: string) => {
  try {
    const stand = (await (await fetch(`${adresse}stand.json`, { signal: AbortSignal.timeout(5000) })).json()) as { dirigent?: unknown };
    return !!stand?.dirigent;
  } catch { return false; }
};
const echtStandardbrowser = () => {
  try { return execFileSync('xdg-settings', ['get', 'default-web-browser'], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'], timeout: 5000 }).trim(); } catch { return ''; }
};
// Eigene Sitzung und keine geerbten Kanäle: Der Browser überlebt diesen Aufruf und das Terminal.
const echtStarte = (aufruf: string[]) => new Promise<void>((ok, nein) => {
  const kind = spawn(aufruf[0], aufruf.slice(1), { detached: true, stdio: 'ignore' });
  kind.once('error', nein);
  kind.once('spawn', () => { kind.unref(); ok(); });
});
// Vom Startsymbol aus sieht niemand stderr: dieselbe Meldung auch als Benachrichtigung.
const echtMelde = (text: string) => {
  console.error(text);
  try { execFileSync('notify-send', ['--app-name=dirigent', '--', 'dirigent', text], { stdio: 'ignore', timeout: 5000 }); } catch { /* ohne Benachrichtigungen reicht stderr */ }
};

export async function oeffnenCli(args: string[], d: OeffnenDeps): Promise<number> {
  const env = d.env ?? process.env;
  const melde = d.melde ?? echtMelde;
  let t = TEXT[/^de/i.test(env.LANG ?? '') ? 'de' : 'en'];
  if (args.length > 1 || args[0]?.startsWith('-')) { melde(t.aufruf); return 1; }
  let adresse: string;
  try {
    const { e } = ladeWorkflow(args[0] ?? d.standardWorkflow);
    t = TEXT[e.sprache];
    adresse = `http://127.0.0.1:${e.port}/`;
  } catch (err) {
    melde(`oeffnen: ${(err as Error).message.split('\n')[0]}`);
    return 1;
  }
  if (!(await (d.antwortet ?? echtAntwortet)(adresse))) { melde(t.aus(adresse)); return 1; }
  if (!(d.bildschirm ?? eigenerBildschirm)(env)) { melde(t.bildschirm(adresse)); return 1; }
  try {
    await (d.starte ?? echtStarte)(browserAufruf((d.standardbrowser ?? echtStandardbrowser)(), adresse, (n) => findeImPath(n, env.PATH)));
    return 0;
  } catch {
    melde(t.browser(adresse));
    return 1;
  }
}
