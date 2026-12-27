// Schritt 4/5 von `dirigent installieren`: Einrichtung des Session-Benutzers A (als_benutzer). Schritt für Schritt prüfen (erledigt → nichts),
// sonst den Befehl zeigen und nach [j/N] mit geerbtem Terminal ausführen, danach mit der Laufzeit-Prüfung (doctor, sudo -n als A) bestätigen.
// Nein, Fehler, Strg+C oder eine weiter scheiternde Prüfung stoppen alles Weitere; der Installer nennt dann „Weiter mit …“.
// Liest, fragt und kopiert keine Tokens: Anmeldungen laufen in den Programmen selbst (claude, codex, agy), sudo fragt sein Passwort selbst.
// Alles als A läuft über als-benutzer.ts alsA (sudo -n, env -i mit Positivliste, aus /): A bekommt nie Umgebung oder Tokens des Dienstes.
import { spawn } from 'node:child_process';
import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { agyAlsA, alsA, bereich, legeCodeAb } from './als-benutzer.ts';
import type { Einstellungen } from './config.ts';
import { pruefeSessionBenutzer, type Pruefung } from './doctor.ts';
import { echtFragen } from './installieren.ts';
import { ohneToken } from './prozess.ts';
import { codexFern, codexLogin } from './pruefer-login.ts';

type Sprache = 'de' | 'en';
type Befehl = [string, string[]];
export type AgentDeps = {
  e: Einstellungen;
  sprache: Sprache;
  dirigentDir: string;
  pruefen?: () => Pruefung[]; // Prüfungen als A (Standard: doctor, Laufzeit-Umgebung)
  interaktiv?: (befehl: string, args: string[]) => Promise<boolean>; // stdio geerbt, kein Zeitlimit; true = Exit 0
  fragen?: (text: string) => Promise<string>; // wirft bei Strg+C/Strg+D
  ausgabe?: (s: string) => void;
  alsA?: (cmd: string[]) => Befehl; // Befehl als A (Standard: alsA mit TERM); nur im geführten Modus aufgerufen (wirft ohne A)
  agyA?: (args: string[]) => Befehl; // agy als A in der Hülle mit verdecktem /run/user (Standard: agyAlsA)
  env?: NodeJS.ProcessEnv; // SSH_CONNECTION und DISPLAY des Aufrufers (Codex-Anmeldung)
  legeCode?: () => string | null | undefined; // Code-Ablage für A (legeCodeSicherAb); Text = Grund, null = Bereich fehlt
};
export type AgentErgebnis = 'fertig' | 'offen' | 'abbruch';

const TEXT = {
  de: {
    ohneGithub: (a: string) => `${a} hat keinen GitHub-Zugang: die Session committet nur, dirigent übernimmt ihren Stand und pusht. ${a} sieht die Anmeldungen des Dienstes nie.`,
    setup: (a: string) => `Benutzer ${a}, Bereich, Linger und sudoers-Regel (bin/setup-benutzer.sh, zeigt jede Änderung vorher)`,
    installiere: (w: string, a: string) => `${w} für ${a} installieren`,
    claudePfad: 'Den PATH-Hinweis des Claude-Installers ignorieren: dirigent setzt den PATH des Session-Benutzers selbst.',
    codexNpm: 'npm kommt aus der Code-Ablage von dirigent (code/), das Programm landet in ~/.local/bin des Session-Benutzers.',
    werkzeuge: (a: string) => `Werkzeuge fehlen im PATH von ${a}:`,
    claudeLogin: (a: string) => `claude als ${a} anmelden`, codexLogin: (a: string) => `codex als ${a} anmelden`, agyLogin: (a: string) => `Antigravity-Anmeldung als ${a}`,
    browser: 'Die angezeigte Adresse im eigenen Browser öffnen und den Code hier einfügen.',
    codexGeraet: 'Die angezeigte Adresse im eigenen Browser öffnen und dort den angezeigten Code eingeben. Lehnt die Seite das ab, zuerst in ChatGPT unter „Einstellungen“, „Sicherheit“ die Anmeldung per Gerätecode einschalten.',
    codexBrowser: 'Die angezeigte Adresse in einem Browser auf diesem Rechner öffnen und anmelden; hier ist kein Code einzufügen.',
    agyHuelle: 'Läuft in bwrap mit verdecktem /run/user: agy speichert die Antigravity-Anmeldung dann als Datei in ~/.gemini, wo das Review sie findet.',
    apt: '(Debian/Ubuntu; sonst über die Paketverwaltung der Distribution)',
    allgemein: (a: string) => `als ${a} so installieren, dass es in ~/.local/bin liegt (Laufzeit-PATH); prüfen mit dirigent doctor, nicht mit sudo -u ${a} -i (dessen PATH ist ein anderer)`,
    hinweise: 'Hinweise (kein Stopp, Einzelheiten zeigt dirigent doctor):',
    plugins: (a: string) => `Hinweis: Plugins und MCP-Server aus deinem ~/.claude hat ${a} nicht; was Sessions brauchen, gehört ins Repo (.mcp.json, .claude/) oder wird als ${a} eingerichtet.`,
    frage: 'Ausführen? [j/N] ', ja: /^(j|ja|y|yes)$/i,
    nein: 'Abgebrochen.', fehler: 'Befehl gescheitert oder abgebrochen.', nochOffen: (s: string) => `Prüfung danach weiter offen: ${s}`,
    offen: 'Offene Schritte (mit Terminal führt `dirigent installieren` durch):',
    rot: 'Noch rot (ohne eigenen Schritt; Einzelheiten zeigt dirigent doctor):',
    spaeter: '  Weitere Prüfungen erst, wenn Benutzer und sudo-Regel stehen.', fertig: (a: string) => `✓ Session-Benutzer ${a} eingerichtet.`,
    code: 'Code-Ablage für den Session-Benutzer (code/: dirigent, node, npm, pnpm)',
    codeUnsicher: (p: string) => `${p} ist ein Symlink, gehört nicht dem Dienst oder ist für Gruppe/andere schreibbar; nichts abgelegt (sudo bin/setup-benutzer.sh legt es richtig an)`,
    codeFehler: (m: string) => `Code-Ablage gescheitert: ${m}`,
  },
  en: {
    ohneGithub: (a: string) => `${a} has no GitHub access: the session only commits, dirigent takes over its state and pushes. ${a} never sees the service's logins.`,
    setup: (a: string) => `User ${a}, area, linger and sudoers rule (bin/setup-benutzer.sh, shows every change first)`,
    installiere: (w: string, a: string) => `install ${w} for ${a}`,
    claudePfad: 'Ignore the PATH hint of the Claude installer: dirigent sets the PATH of the session user itself.',
    codexNpm: 'npm comes from dirigent\'s code store (code/), the program ends up in ~/.local/bin of the session user.',
    werkzeuge: (a: string) => `Tools missing in the PATH of ${a}:`,
    claudeLogin: (a: string) => `log in claude as ${a}`, codexLogin: (a: string) => `log in codex as ${a}`, agyLogin: (a: string) => `Antigravity login as ${a}`,
    browser: 'Open the address shown in your own browser and paste the code here.',
    codexGeraet: 'Open the address shown in your own browser and enter the code from this terminal on that page. If the page refuses, first turn on device code login in ChatGPT under “Settings”, “Security”.',
    codexBrowser: 'Open the address shown in a browser on this machine and log in; there is no code to paste here.',
    agyHuelle: 'Runs in bwrap with /run/user hidden: agy then stores the Antigravity login as a file in ~/.gemini, where the review finds it.',
    apt: '(Debian/Ubuntu; otherwise your distribution\'s package manager)',
    allgemein: (a: string) => `install it as ${a} so that it ends up in ~/.local/bin (runtime PATH); check with dirigent doctor, not with sudo -u ${a} -i (its PATH differs)`,
    hinweise: 'Hints (no stop, dirigent doctor shows details):',
    plugins: (a: string) => `Note: ${a} does not have the plugins and MCP servers from your ~/.claude; what sessions need belongs in the repo (.mcp.json, .claude/) or is set up as ${a}.`,
    frage: 'Run it? [y/N] ', ja: /^(j|ja|y|yes)$/i,
    nein: 'Aborted.', fehler: 'Command failed or was aborted.', nochOffen: (s: string) => `Check still open afterwards: ${s}`,
    offen: 'Open steps (with a terminal, `dirigent installieren` guides you through them):',
    rot: 'Still red (no step of its own; dirigent doctor shows details):',
    spaeter: '  Further checks only once the user and the sudo rule exist.', fertig: (a: string) => `✓ Session user ${a} set up.`,
    code: 'Code store for the session user (code/: dirigent, node, npm, pnpm)',
    codeUnsicher: (p: string) => `${p} is a symlink, does not belong to the service or is writable by group/others; nothing stored (sudo bin/setup-benutzer.sh creates it correctly)`,
    codeFehler: (m: string) => `code store failed: ${m}`,
  },
};

// Nur zur Anzeige: Argumente wie in einer Shell quotieren (ausgeführt wird immer als Argument-Array).
const zeige = (b: string, a: string[]) => [b, ...a].map((x) => (/^[\w@%+=:,./-]+$/.test(x) ? x : `'${x.replaceAll("'", "'\\''")}'`)).join(' ');

// Asynchron, damit der SIGINT-Merker in agentEinrichten während des Befehls läuft (Strg+C trifft die ganze Vordergrund-Gruppe).
// Aus /: sudo als A erbt sonst das Arbeitsverzeichnis des Dienstes (dessen HOME ist für A verschlossen).
export const echtInteraktiv = (b: string, a: string[]) => new Promise<boolean>((ok) => {
  const k = spawn(b, a, { stdio: 'inherit', env: ohneToken(), cwd: '/' });
  k.on('error', () => ok(false));
  k.on('close', (code, signal) => ok(code === 0 && !signal));
});

// Code-Ablage für A (legeCodeAb, idempotent, als Dienst ohne sudo) nur, wenn <bereich>/code ein echter Ordner des Dienstes ist, den weder
// Gruppe noch andere beschreiben können: pnpmDesDienstes startet dort mit cwd code/ (pnpm liest package.json/.npmrc aus cwd).
// null = Bereich fehlt noch (setup-benutzer.sh nicht gelaufen), undefined = abgelegt, Text = Grund.
export function legeCodeSicherAb(e: Einstellungen, sprache: Sprache, lege: typeof legeCodeAb = legeCodeAb): string | null | undefined {
  const t = TEXT[sprache];
  const code = bereich(e).code;
  const st = lstatSync(code, { throwIfNoEntry: false });
  if (!st) return null;
  if (st.isSymbolicLink() || !st.isDirectory() || st.uid !== process.getuid!() || st.mode & 0o022) return t.codeUnsicher(code);
  try { lege(e); return undefined; } catch (err) { return t.codeFehler((err as Error).message.split('\n')[0]); }
}

// Prüfungen, zu denen schritte() einen eigenen Schritt hat; alle anderen roten zeigt der Assistent nur an.
// Die git-Identität von A legt setup-benutzer.sh fest (<A> <A@dirigent.invalid>): fehlt sie, ist der Setup-Schritt offen.
const MIT_SCHRITT = /^(benutzer|sudo|linger|worktrees|bereich|home|werkzeug:.*|login:(claude|codex|agy)|git)$/;
// als: Befehle als A (geführt über alsA, angezeigt als sudo -u A -i …); agy: agy-Argumente in der Hülle (agyAlsA).
type Schritt = { titel: string; offen: boolean; befehle?: Befehl[]; als?: string[][]; agy?: string[]; hinweis?: string; werkzeuge?: string[] };

export async function agentEinrichten(d: AgentDeps, modus: 'fuehren' | 'anzeigen'): Promise<AgentErgebnis> {
  const t = TEXT[d.sprache];
  const env = d.env ?? process.env;
  const aus = d.ausgabe ?? ((s: string) => console.log(s));
  const a = d.e.als_benutzer!;
  const pruefen = d.pruefen ?? (() => pruefeSessionBenutzer(d.e, d.sprache));
  const interaktiv = d.interaktiv ?? echtInteraktiv;
  const fragen = d.fragen ?? echtFragen;
  const alsDep = d.alsA ?? ((c: string[]): Befehl => { const x = alsA(d.e, c[0], c.slice(1), { terminal: true }); return [x.befehl, x.args]; });
  const agyDep = d.agyA ?? ((c: string[]): Befehl => { const x = agyAlsA(d.e, c, { terminal: true }); return [x.befehl, x.args]; });
  const legeCode = d.legeCode ?? (() => legeCodeSicherAb(d.e, d.sprache));
  // ponytail: Paket-Hinweise nur für apt (Debian/Ubuntu, sonst Text-Hinweis).
  const installHinweis: Record<string, string> = { git: `sudo apt install git  ${t.apt}` };

  // Schritte in fester Reihenfolge aus dem aktuellen Prüfstand; fehlt eine Prüfung (Benutzer/sudo fehlen noch), ist der Schritt nicht offen.
  // curl als A läuft außerhalb der Hülle: -q als erstes Argument, damit es keine curlrc aus A's HOME liest.
  const schritte = (p: Pruefung[]): Schritt[] => {
    const nein = (...ids: string[]) => p.some((x) => ids.includes(x.id) && x.gut === false);
    const fehlend = p.filter((x) => x.id.startsWith('werkzeug:') && x.gut === false).map((x) => x.id.slice('werkzeug:'.length));
    const rest = fehlend.filter((w) => !['claude', 'codex', 'agy'].includes(w));
    return [
      { titel: t.setup(a), offen: nein('benutzer', 'sudo', 'linger', 'worktrees', 'bereich', 'home', 'git'),
        befehle: [['sudo', [join(d.dirigentDir, 'bin', 'setup-benutzer.sh'), a, ...(d.e.agent_bereich ? ['--bereich', d.e.agent_bereich] : []), '--gefuehrt', '--sprache', d.sprache]]] },
      { titel: t.installiere('claude', a), offen: fehlend.includes('claude'), als: [['sh', '-c', 'curl -q -fsSL https://claude.ai/install.sh | bash']], hinweis: t.claudePfad },
      { titel: t.installiere('codex', a), offen: fehlend.includes('codex'), als: [['sh', '-c', 'npm install -g --prefix "$HOME/.local" @openai/codex']], hinweis: t.codexNpm },
      { titel: t.installiere('agy', a), offen: fehlend.includes('agy'), als: [['sh', '-c', 'curl -q -fsSL https://antigravity.google/cli/install.sh | bash']] },
      { titel: t.werkzeuge(a), offen: rest.length > 0, werkzeuge: rest },
      { titel: t.claudeLogin(a), offen: nein('login:claude'), als: [['claude', 'auth', 'login']], hinweis: t.browser },
      { titel: t.codexLogin(a), offen: nein('login:codex'), als: [codexLogin(env)], hinweis: codexFern(env) ? t.codexGeraet : t.codexBrowser },
      { titel: t.agyLogin(a), offen: nein('login:agy'), als: [['sh', '-c', 'mkdir -p -m 0700 "$HOME/.gemini"']], agy: ['login', '--no-browser'], hinweis: `${t.browser} ${t.agyHuelle}` },
    ];
  };
  // Anzeige ohne alsA (wirft, solange A fehlt): als A lesbar als sudo -u A -i …; ausgeführt wird im geführten Modus über alsA.
  const zeigeSchritt = (s: Schritt) => {
    aus(`→ ${s.titel}`);
    if (s.hinweis) aus(`    ${s.hinweis}`);
    for (const w of s.werkzeuge ?? []) aus(`    ${w}: ${installHinweis[w] ?? t.allgemein(a)}`);
    for (const [b, x] of s.befehle ?? []) aus(`    $ ${zeige(b, x)}`);
    // agy mit derselben Hülle wie im geführten Modus (agyAlsA): sonst speicherte ein abgetippter Befehl im Schlüsselbund statt in ~/.gemini.
    const agyAnzeige = s.agy ? [['sh', '-c', `bwrap --dev-bind / / --tmpfs "/run/user/$(id -u)" -- agy ${s.agy.join(' ')}`]] : [];
    for (const c of [...(s.als ?? []), ...agyAnzeige]) aus(`    $ ${zeige('sudo', ['-u', a, '-i', '--', ...c])}`);
  };
  const ausfuehrbar = (s: Schritt): Befehl[] => [...(s.befehle ?? []), ...(s.als ?? []).map(alsDep), ...(s.agy ? [agyDep(s.agy)] : [])];
  const stopp = (grund: string): AgentErgebnis => { aus(`✗ ${grund}`); return 'abbruch'; };

  aus(t.ohneGithub(a));

  // Rote Prüfungen ohne eigenen Schritt (scope, node, klon …): nur anzeigen, dann nicht „fertig“ (doctor nennt Einzelheiten).
  const ohneSchritt = (p: Pruefung[]) => p.filter((x) => x.gut === false && !MIT_SCHRITT.test(x.id));
  const zeigeRot = (rot: Pruefung[]) => { if (rot.length) aus([t.rot, ...rot.map((x) => `  ✗ ${x.was}${x.detail ? `: ${x.detail}` : ''}`)].join('\n')); };
  // Hinweise (gut = null) aus aufbau/testdb_schema und --offline: anzeigen, nie stoppen; fehlende Programme mit allgemeinem Installationssatz.
  const zeigeHinweise = (p: Pruefung[]) => {
    const h = p.filter((x) => x.gut === null && (x.id.startsWith('hinweis-werkzeug:') || x.id === 'offline'));
    if (h.length) aus([t.hinweise, ...h.map((x) => (x.id === 'offline' ? `  – ${x.was}` : `  – ${x.was}: ${x.detail}; ${t.allgemein(a)}`))].join('\n'));
  };
  const fertig = (): AgentErgebnis => { aus(t.fertig(a)); aus(t.plugins(a)); return 'fertig'; };

  if (modus === 'anzeigen') {
    const p = pruefen();
    const offen = schritte(p).filter((s) => s.offen);
    const rot = ohneSchritt(p);
    zeigeHinweise(p);
    if (!offen.length && !rot.length) return fertig();
    if (offen.length) aus(t.offen);
    for (const s of offen) zeigeSchritt(s);
    zeigeRot(rot);
    if (!p.some((x) => x.id === 'sudo' && x.gut)) aus(t.spaeter);
    return 'offen';
  }

  // Strg+C während eines Befehls gilt dauerhaft als Abbruch, auch wenn das Kind danach mit Exit 0 endet.
  // SIGINT auch während einer offenen Frage: die wartende Frage scheitert sofort (Abbruch), statt weiter auf Eingabe zu warten.
  let strgC = false;
  const wartend = new Set<(e: Error) => void>();
  const merke = () => { strgC = true; for (const nein of wartend) nein(new Error('SIGINT')); };
  const frage = (text: string) => new Promise<string>((ok, nein) => {
    if (strgC) return nein(new Error('SIGINT'));
    wartend.add(nein);
    fragen(text).then(ok, nein).finally(() => wartend.delete(nein));
  });
  process.on('SIGINT', merke);
  try { return await fuehre(); } finally { process.off('SIGINT', merke); }

  async function fuehre(): Promise<AgentErgebnis> {
    let codeGelegt = false;
    for (;;) {
      const p = pruefen();
      const alle = schritte(p);
      // Code-Ablage einmal je Lauf, sobald das Setup steht (auch direkt danach), vor Werkzeugen und Anmeldungen: gibt A node/npm/pnpm.
      // Idempotent (legeAtomarAn); ein Abbruch mittendrin wird beim nächsten Lauf vollendet.
      if (!codeGelegt && !alle[0].offen && p.some((x) => x.id === 'sudo' && x.gut)) {
        codeGelegt = true;
        const grund = legeCode();
        if (grund) return stopp(grund);
        if (grund === undefined) aus(`✓ ${t.code}`);
        continue;
      }
      const s = alle.find((x) => x.offen);
      if (!s) {
        const rot = ohneSchritt(p);
        zeigeHinweise(p);
        if (rot.length) { zeigeRot(rot); return 'offen'; }
        return fertig();
      }
      if (s.werkzeuge) { zeigeSchritt(s); return 'offen'; }
      let befehle: Befehl[];
      try { befehle = ausfuehrbar(s); } catch (err) { return stopp((err as Error).message.split('\n')[0]); } // etwa: A fehlt (uidVon)
      try {
        zeigeSchritt(s);
        if (!t.ja.test((await frage(t.frage)).trim())) return stopp(t.nein); // Standard Nein
      } catch { return stopp(t.nein); } // Strg+C/Strg+D an der Frage
      for (const [b, x] of befehle) {
        if (strgC) return stopp(t.nein);
        const gut = await interaktiv(b, x);
        if (strgC) return stopp(t.nein);
        if (!gut) return stopp(t.fehler);
      }
      // Bestätigung mit der Laufzeit-Prüfung: bleibt der Schritt offen, nicht im Kreis laufen.
      const danach = schritte(pruefen()).find((x) => x.titel === s.titel);
      if (danach?.offen) return stopp(t.nochOffen(s.titel));
    }
  }
}
