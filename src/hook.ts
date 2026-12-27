import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, dirname, isAbsolute, join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { bereichVon, ladeZonen, pruefeBereiche, type Zone } from './stoppzonen.ts';

type Eingabe = { tool_name: string; tool_input: { file_path?: string; notebook_path?: string; command?: string } };
// workflows: WORKFLOW.md freigebbare_workflows, die „FREIGABE: merge-deploy“ per `gh workflow run <datei>` öffnet.
// ohnePush (als_benutzer, DIRIGENT_OHNE_PUSH=1): die Session committet nur; git push und gh sind gesperrt, Push und PR macht der Dienst.
type Umgebung = { basis?: string; ticket: string; worktree: string; ablage: string; freigaben: string[]; workflows: string[]; zonen: Zone[]; geaendert: () => string[]; lokal: () => string[]; evalModus?: boolean; evalReadonly?: boolean; ohnePush?: boolean };

const SCHREIBEND = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'];
const VERBOTEN = ['ssh', 'scp', 'rsync', 'psql', 'docker'];
const VORSATZ = ['sudo', 'env', 'xargs'];
const TRENNER = /[;&|()`\n]/;
// Ein einzelner git-Befehl ohne Trenner und Umleitung, der nur liest oder zurücknimmt.
const ZURUECK = /^\s*git\s+(status|diff|log|show|restore|checkout|reset|revert)(\s[^;&|()<>`\n]*)?$/;
const woerter = (s: string) => s.replace(/["'\\]/g, ' ').split(/[\s<>]+/).filter(Boolean);
// Vorsätze, hinter denen ein weiterer Befehl ausgeführt wird; Schlüsselwörter vor einem Befehl.
const VORSATZ_AUS = [...VORSATZ, 'exec', 'nice', 'timeout', 'command', 'nohup', 'time', 'stdbuf', 'ionice', 'builtin'];
const SCHLUESSEL = ['{', '}', '!', 'if', 'then', 'else', 'elif', 'while', 'until', 'do'];
const SHELL = ['bash', 'sh', 'zsh', 'dash'];

// Strenge Prüfung am Rohtext: Trenner auch in Anführungszeichen, Quotes entfernt. Rückfall, wenn zerlege() nicht sicher ist.
function streng(cmd: string): string | undefined {
  for (const s of cmd.split(TRENNER)) {
    const w = woerter(s.replace(/^(\s*\d*[<>]+&?\s*[^\s<>]+)+/, '')); // Umleitungen vor dem Befehl
    let i = 0;
    while (i < w.length && (/^\w+=/.test(w[i]) || SCHLUESSEL.includes(w[i]))) i++;
    // Hinter Vorsatz, Shell und eval zählt jedes Wort: Optionen tragen Werte, und die Quotes um einen verschachtelten Befehl sind hier weg.
    const kandidaten = [...VORSATZ_AUS, ...SHELL, 'eval'].includes(basename(w[i] ?? '')) ? w.slice(i) : w.slice(i, i + 1);
    const treffer = kandidaten.map((x) => basename(x)).find((x) => VERBOTEN.includes(x));
    if (treffer) return treffer;
  }
}

// t: Text ohne Quotes, roh: Schreibweise im Befehl, dyn: die Shell ersetzt darin etwas ($, `, Glob, Klammern, ~).
type Wort = { t: string; roh: string; dyn: boolean };
// ab: endet an einer Substitution, die Wortliste ist also unvollständig.
type Einfach = { w: Wort[]; ab: boolean };
// ruempfe: Heredoc-Texte, die kein Befehl sind, solange keine Shell sie liest. hier: es gibt ein <<<.
type Zerlegt = { befehle: Einfach[]; ruempfe: string[]; hier: boolean };

const ANSI = /\$'((?:[^'\\]|\\[^])*)'/y;
const PARAMETER = /\$\{[^"`$\\{}'()<>;|&\n]*\}/y;
const DELIMITER = /<<(-?)[ \t]*((?:'[^'\n]*'|"[^"\n$`\\]*"|\\[^\n]|[^\s;&|()<>'"\\`$#])+)(?=[ \t\n;&|()<>]|$)/y;
const ab = (r: RegExp, s: string, i: number) => { r.lastIndex = i; return r.exec(s); };

// Zerlegt Bash-Text in einfache Befehle, auch in $(…) und "$(…)"; Heredoc-Rümpfe und Kommentare sind keine Befehle. null = nicht sicher zerlegbar.
// ponytail: kein voller Bash-Parser; was er nicht sicher kann (unbalancierte Quotes, ` in "…", Rechnen mit <<, case in "$(…)", Kommentar mit Quote), geht an die Rohprüfung.
function zerlege(cmd: string): Zerlegt | null {
  const aus: Zerlegt = { befehle: [], ruempfe: [], hier: false };
  // Liest ab i; innen = in "$(…)" bis zur schließenden Klammer. Ergebnis: Endposition, -1 = nicht sicher.
  const lies = (i: number, innen: boolean): number => {
    let w: Wort[] = [], t = '', start = -1, dyn = false, ziel = false, tick = false, tiefe = 0, unsicher = false;
    const warten: { ende: string; tabs: boolean; literal: boolean }[] = [];
    const wortEnde = (bis: number) => {
      if (start >= 0) {
        const roh = cmd.slice(start, bis);
        // Zeilenumbruch in einem Wort, während ein Heredoc aussteht, und case (Klammer ohne Partner) in "$(…)".
        if ((warten.length && roh.includes('\n')) || (innen && t === 'case')) unsicher = true;
        if (ziel) ziel = false; else w.push({ t, roh, dyn });
      }
      t = ''; start = -1; dyn = false;
    };
    const befehlEnde = (bis: number, offen = false) => { wortEnde(bis); if (w.length) aus.befehle.push({ w, ab: offen }); w = []; ziel = false; };
    for (; i < cmd.length && !unsicher; i++) {
      const c = cmd[i], n = cmd[i + 1];
      if (c === '#' && start < 0) {
        const zeile = /[^\n]*/y; zeile.lastIndex = i;
        const text = zeile.exec(cmd)![0];
        if (tick || /['"\\]/.test(text)) return -1;
        i += text.length - 1;
      } else if (c === '<' && n === '<' && cmd[i + 2] !== '<') {
        const m = ab(DELIMITER, cmd, i);
        if (!m || tick || t.includes('[')) return -1;
        if (/^\d+$/.test(t)) { t = ''; start = -1; } else wortEnde(i);
        warten.push({ ende: m[2].replace(/\\(.)|['"]/g, '$1'), tabs: m[1] === '-', literal: /['"\\]/.test(m[2]) });
        i += m[0].length - 1;
      } else if (c === '<' || c === '>') {
        // Umleitung: das Ziel ist kein Befehl, eine Dateinummer davor auch nicht.
        if (start >= 0 && /^\d+$/.test(t)) { t = ''; start = -1; } else wortEnde(i);
        ziel = true;
        if (c === '<' && n === '<') { aus.hier = true; i += 2; } else if (n === '&') i++;
      } else if (c === '\n') {
        befehlEnde(i);
        for (const h of warten.splice(0)) {
          const zeilen: string[] = [];
          for (let zu = false; !zu;) {
            if (i >= cmd.length - 1) return -1; // kein Ende-Wort
            const j = cmd.indexOf('\n', i + 1), bis = j < 0 ? cmd.length : j;
            const roh = cmd.slice(i + 1, bis);
            i = bis;
            zu = (h.tabs ? roh.replace(/^\t+/, '') : roh) === h.ende;
            if (!zu) zeilen.push(roh);
          }
          const rumpf = zeilen.join('\n');
          if (!h.literal && /\$\(|`|\\(\n|$)/.test(rumpf)) return -1; // die Shell führt darin aus oder verbindet Zeilen
          aus.ruempfe.push(rumpf);
        }
      } else if (c === '(' || (c === '$' && n === '(')) {
        const k = c === '$' ? i + 1 : i;
        if (warten.length || (cmd[k + 1] === '(' && cmd.includes('<<'))) return -1;
        befehlEnde(i, c === '$' || /[<>]/.test(cmd[i - 1] ?? ''));
        tiefe++; i = k;
      } else if (c === ')') {
        if (warten.length) return -1;
        befehlEnde(i);
        if (innen && tiefe === 0) return tick || unsicher ? -1 : i;
        tiefe--;
      } else if (c === '`') { befehlEnde(i, !tick); tick = !tick; }
      else if (TRENNER.test(c)) befehlEnde(i);
      else if (c === ' ' || c === '\t') wortEnde(i);
      else if (c === '\\' && n === '\n') i++;
      else {
        if (start < 0) start = i;
        if (c === "'") {
          const j = cmd.indexOf("'", i + 1);
          if (j < 0 || (tick && cmd.slice(i, j).includes('`'))) return -1;
          t += cmd.slice(i + 1, j); i = j;
        } else if (c === '"') {
          for (i++; cmd[i] !== '"'; i++) {
            const d = cmd[i], e = cmd[i + 1];
            if (d === undefined || d === '`') return -1;
            if (d === '$' && e === '(') {
              if (warten.length || (cmd[i + 2] === '(' && cmd.includes('<<'))) return -1;
              i = lies(i + 2, true);
              if (i < 0) return -1;
              t += '$'; dyn = true;
            } else if (d === '$' && e === '{') {
              const m = ab(PARAMETER, cmd, i);
              if (!m) return -1;
              t += m[0]; dyn = true; i += m[0].length - 1;
            } else if (d === '\\' && e !== undefined && '$`"\\\n'.includes(e)) { if (e !== '\n') t += e; i++; }
            else { if (d === '$') dyn = true; t += d; }
          }
        } else if (c === '\\') { t += n ?? ''; i++; }
        else if (c === '$' && (n === "'" || n === '{')) {
          const m = ab(n === '{' ? PARAMETER : ANSI, cmd, i);
          if (!m) return -1;
          t += m[0]; dyn = true; i += m[0].length - 1;
        } else if (c === '$' && n === '[') return -1;
        else { if (/[$*?[{~]/.test(c)) dyn = true; t += c; }
      }
    }
    if (innen || tick || warten.length) return -1;
    befehlEnde(cmd.length);
    return unsicher ? -1 : i;
  };
  return lies(0, false) < 0 ? null : aus;
}

// Name des ausgeführten Befehls (Index hinter Zuweisungen und Schlüsselwörtern); hinter einem Vorsatz zählt jedes Wort.
function nameAb(w: Wort[]): number {
  let i = 0;
  while (i < w.length && (/^\w+=/.test(w[i].t) || SCHLUESSEL.includes(w[i].t))) i++;
  return i;
}
function ruft(b: Einfach, namen: string[]): boolean {
  const w = b.w.slice(nameAb(b.w)).map((x) => basename(x.t));
  return (VORSATZ_AUS.includes(w[0]) ? w : w.slice(0, 1)).some((x) => namen.includes(x));
}

type Lage = { ganz: string; tiefe: number; alle: Einfach[] };
// Prüft einen ausgeführten Befehl namens name (b.w[i]): Text = gesperrt, undefined = frei, null = nicht sicher erkennbar.
type Regel = (name: string, b: Einfach, i: number, l: Lage) => string | undefined | null;

// Erster Treffer der Regel in einem ausgeführten Befehl; undefined = keiner; null = nicht sicher erkennbar (dann Rohprüfung).
function ausgefuehrt(cmd: string, regel: Regel, ganz = cmd, tiefe = 0): string | undefined | null {
  const z = tiefe > 8 ? null : zerlege(cmd);
  if (!z) return null;
  const l = { ganz, tiefe, alle: z.befehle };
  const r = z.befehle.map((b) => befehlswort(b, regel, l));
  // Liest im selben Aufruf eine Shell mit, ist ein Heredoc womöglich doch Befehlstext.
  if (z.befehle.some((b) => ruft(b, [...SHELL, 'eval', 'source', '.', 'xargs']))) {
    if (z.hier) r.push(null);
    r.push(...z.ruempfe.map((x) => ausgefuehrt(x, regel, ganz, tiefe + 1)));
  }
  return schaerfstes(r);
}

// Ein sicherer Treffer geht vor „nicht sicher“.
const schaerfstes = (r: (string | undefined | null)[]) => r.find((x) => typeof x === 'string') ?? (r.includes(null) ? null : undefined);

function befehlswort(b: Einfach, regel: Regel, l: Lage): string | undefined | null {
  const { w } = b, i = nameAb(w);
  if (i >= w.length) return undefined;
  if (l.tiefe > 8) return null;
  if (/[$*?[\]]/.test(w[i].t)) return null; // Variable oder Glob als Befehlsname
  const name = basename(w[i].t);
  const r = regel(name, b, i, l);
  if (r !== undefined) return r;
  if (name === 'eval') return ausgefuehrt(w.slice(i + 1).map((x) => x.t).join(' '), regel, l.ganz, l.tiefe + 1);
  if (SHELL.includes(name)) {
    const c = w.findIndex((x, k) => k > i && /^-\w*c/.test(x.t));
    return c > 0 && w[c + 1] !== undefined ? ausgefuehrt(w[c + 1].t, regel, l.ganz, l.tiefe + 1) : undefined;
  }
  // Hinter einem Vorsatz ab jedem Wort weiter (Optionen tragen Werte), damit etwa sudo bash -c greift.
  if (VORSATZ_AUS.includes(name)) return schaerfstes(w.slice(i + 1).map((_, k) => befehlswort({ w: w.slice(i + 1 + k), ab: b.ab }, regel, { ...l, tiefe: l.tiefe + 1 })));
  return undefined;
}

const sperrliste: Regel = (name, b, i, l) => (VERBOTEN.includes(name) && !(name === 'psql' && psqlFrei(b, i, l)) ? name : undefined);

// Positivliste (Entscheid 22.12.2026): psql --version|-V und wörtlich psql "$TEST_DATABASE_URL" mit -c <fester Text> und -A -t -X -q.
// localhost bleibt gesperrt: dort kann ein Tunnel zu einer echten Datenbank liegen. Verschachtelt und hinter Vorsätzen (tiefe > 0) nie frei.
function psqlFrei(b: Einfach, i: number, l: Lage): boolean {
  const a = b.w.slice(i + 1);
  if (l.tiefe > 0 || b.ab || b.w[i].t !== 'psql') return false;
  if (a.length === 1 && ['--version', '-V'].includes(a[0].roh)) return true;
  if (a[0]?.roh !== '"$TEST_DATABASE_URL"') return false;
  // Kein anderes Ziel: weder PG…-Variablen noch die Zielvariable anders als gelesen, auch nicht über eval, source oder einen zusammengesetzten Namen.
  const neu = /(?<!\$)TEST_DATABASE_URL/;
  if (/\bPG[A-Z]/.test(l.ganz) || neu.test(l.ganz)) return false;
  if (l.alle.some((x) => ruft(x, ['eval', 'source', '.']) || x.w.some((y) => neu.test(y.t) || /^PG[A-Z]/.test(y.t))
    || (ruft(x, ['export', 'declare', 'typeset', 'readonly', 'local', 'read', 'printf', 'unset', 'mapfile', 'readarray']) && (x.ab || x.w.some((y) => y.dyn && /^["']?[$`]/.test(y.roh)))))) return false;
  let sql = false;
  for (let k = 1; k < a.length; k++) {
    if (/^-[AtXq]+$/.test(a[k].roh)) continue;
    const wert = a[k + 1];
    // Ein Backslash-Befehl kann eine Shell starten oder das Ziel wechseln; frei ist nur \d…, ohne ` (führt psql selbst aus).
    if (!/^-[AtXq]*c$/.test(a[k].roh) || !wert || wert.dyn || (wert.t.startsWith('\\') && !/^\\d[^`\\]*$/.test(wert.t))) return false;
    sql = true; k++;
  }
  // Ohne -c liest psql seine Eingabe, die wäre ungeprüft.
  return sql || !/[<|]/.test(l.ganz);
}

// gh mit Merge, Workflow-Start oder api auf merge|dispatches; Optionen vor dem Unterbefehl zählen nicht. Bei api zählt das Wort irgendwo im Aufruf.
const mergeDeploy: Regel = (name, b, i, l) => {
  if (name !== 'gh') return undefined;
  const pos: string[] = [];
  for (let k = i + 1; k < b.w.length && pos.length < 2; k++) {
    if (!b.w[k].t.startsWith('-')) pos.push(b.w[k].t);
    else if (['-R', '--repo', '--hostname'].includes(b.w[k].t)) k++;
  }
  if (pos[0] === 'alias') return null; // der Inhalt ist ein späterer Befehl: Rohprüfung
  if (pos[0] === 'workflow' || (pos[0] === 'pr' && pos[1] === 'merge')) return `gh ${pos.join(' ')}`;
  return pos[0] === 'api' && /merge|dispatches/.test(l.ganz) ? 'gh api' : undefined;
};

// gh als ausgeführter Befehl, nicht als Argument (grep gh …).
// ponytail: ohne vollen Parser; die Grenze ist ohnehin der fehlende GitHub-Zugang, der Hook gibt nur die klare Meldung.
function ghAufruf(cmd: string): boolean {
  const r = ausgefuehrt(cmd, (name) => (name === 'gh' ? name : undefined));
  return r === null ? cmd.split(TRENNER).some((s) => {
    const w = woerter(s).map((x) => basename(x));
    const i = w.findIndex((x) => !/^\w+=/.test(x) && !SCHLUESSEL.includes(x));
    return w[i] === 'gh' || (VORSATZ_AUS.includes(w[i]) && w.slice(i + 1).includes('gh'));
  }) : r !== undefined;
}

const nachsatz = (ablage: string) =>
  `Nicht umgehen, auch nicht per Bash. Schreibe ${ablage}/ergebnis.json mit {"ergebnis":"blocked","text":"<deine Frage an den Betreiber, mit Bereich und Grund>"} und höre auf.`;

// Längsten vorhandenen Teil per realpath auflösen, damit Symlinks nicht aus dem Worktree herausführen.
function aufgeloest(p: string): string {
  let teil = p;
  while (!existsSync(teil) && dirname(teil) !== teil) teil = dirname(teil);
  return join(realpathSync(teil), relative(teil, p));
}

function innerhalb(p: string, ordner: string): boolean {
  const rel = relative(ordner, p);
  return rel === '' || (rel !== '..' && !rel.startsWith('..' + sep) && !isAbsolute(rel));
}

export function pruefe(e: Eingabe, u: Umgebung): string | null {
  const sperre = (was: string, bereich: string) => `Gesperrt: ${was} (Bereich ${bereich}). ${nachsatz(u.ablage)}`;
  const roh = e.tool_input.file_path ?? e.tool_input.notebook_path;
  const cmd = e.tool_input.command ?? '';

  // Fängt Änderungen ab, die am Edit/Write-Hook vorbei entstanden sind (Skript, Umleitung).
  const inAblage = SCHREIBEND.includes(e.tool_name) && !!roh && isAbsolute(roh) && innerhalb(aufgeloest(roh), realpathSync(u.ablage));
  const geprueft = SCHREIBEND.includes(e.tool_name) || (e.tool_name === 'Bash' && !ZURUECK.test(cmd));
  if (geprueft && !inAblage) {
    for (const p of u.lokal()) {
      const bereich = bereichVon(p, u.zonen, u.freigaben);
      if (bereich) {
        return `Der Arbeitsbaum enthält bereits eine uncommittete Änderung in einer Stoppzone. Gesperrt: ${p} ist geändert (Bereich ${bereich}). Zurücknehmen darfst du die Änderung mit git restore, git checkout, git reset oder git revert. ${nachsatz(u.ablage)}`;
      }
    }
  }

  if (SCHREIBEND.includes(e.tool_name)) {
    if (!roh || !isAbsolute(roh)) return sperre(`${e.tool_name} ohne absoluten Pfad (${roh ?? 'leer'})`, 'pfad');
    const p = aufgeloest(roh);
    const wt = realpathSync(u.worktree);
    if (innerhalb(p, wt)) {
      if (u.evalReadonly) return sperre(`${e.tool_name} auf ${roh} (Eval read-only)`, 'eval-readonly');
      const bereich = bereichVon(relative(wt, p), u.zonen, u.freigaben);
      return bereich ? sperre(`${e.tool_name} auf ${roh}`, bereich) : null;
    }
    return innerhalb(p, realpathSync(u.ablage)) ? null : sperre(`${e.tool_name} auf ${roh} außerhalb von Worktree und Ablage`, 'pfad');
  }
  if (e.tool_name !== 'Bash') return null;

  const kurz = cmd.length > 200 ? cmd.slice(0, 200) + '…' : cmd;
  const segmente = cmd.split(TRENNER);
  // Gesperrt ist nur das Ausführen; ein Muster in Argumenten (grep "docker build") sperrt nicht. Unsicher zerlegbar: streng wie bisher.
  const ausf = ausgefuehrt(cmd, sperrliste);
  const treffer = ausf === null ? streng(cmd) : ausf;
  if (treffer) return sperre(`Befehl „${kurz}“ (${treffer})`, 'bash-sperre');
  if (u.evalModus) {
    const istPushEval = segmente.some((s) => {
      const w = woerter(s);
      const g = w.findIndex((x) => basename(x) === 'git');
      return g >= 0 && w.slice(g + 1).includes('push');
    });
    if (istPushEval) return `Gesperrt: git push ist im Eval-Modus verboten („${kurz}“).`;
    if (/\bgh\s+(pr|workflow|api|release|repo|issue)\b/.test(cmd)) {
      return `Gesperrt: schreibende/externe gh-Befehle sind im Eval-Modus verboten („${kurz}“).`;
    }
  }
  if (u.ohnePush) {
    // Ohne Blocked-Nachsatz wie beim Push unten: die Erkennung trifft auch harmlose Befehle mit dem Wort push.
    const push = segmente.some((s) => { const w = woerter(s); const g = w.findIndex((x) => basename(x) === 'git'); return g >= 0 && w.slice(g + 1).includes('push'); });
    if (push || ghAufruf(cmd)) {
      return `Gesperrt: „${kurz}“. Der Dienst übernimmt Push und PR; du hast keinen GitHub-Zugang. Committe alles, schreibe ${u.ablage}/5-zusammenfassung.md und ${u.ablage}/ergebnis.json mit {"ergebnis":"review","text":"…"} (ohne „pr“), dazu "inbetriebnahme": jeder Schritt, der nach dem Merge noch fehlt, als {"was":"…","wer":"mensch","beleg":"…"}, sonst []. Ein Dienst, Timer, Cron, Schalter oder Skript ist erst nach einem echten Lauf in Betrieb. War kein Push und kein gh gemeint, formuliere den Befehl um.`;
    }
  }
  // Wie bei bash-sperre: gesperrt ist nur das Ausführen, Text (PR-Beschreibung, grep, Commit-Nachricht, Datei) nicht. Unsicher zerlegbar: Rohtext.
  const md = ausgefuehrt(cmd, mergeDeploy);
  if (md === null ? /\bgh\s+(pr\s+merge|workflow)\b/.test(cmd) || (/\bgh\s+api\b/.test(cmd) && /merge|dispatches/.test(cmd)) : md) {
    // FREIGABE: merge-deploy öffnet nur `gh workflow run <datei>` als eigenen Aufruf;
    // Merge und dispatches bleiben immer gesperrt. Liste statt „alles außer deploy-*“: im Ziel-Repo können auch Workflows,
    // die bauen oder deployen, von Hand auslösbar sein. Die Liste steht in WORKFLOW.md (freigebbare_workflows), Standard leer.
    const lauf = /^\s*gh[ \t]+workflow[ \t]+run[ \t]+([\w.-]+)\s*$/.exec(cmd)?.[1];
    if (!(lauf && u.workflows.includes(lauf) && u.freigaben.includes('merge-deploy'))) return sperre(`Befehl „${kurz}“`, 'merge-deploy');
  }
  // Streng: ein Wort push irgendwo hinter git gilt als Push, auch `git -C x push` oder ein Commit-Text mit „push“.
  const istPush = segmente.some((s) => {
    const w = woerter(s);
    const g = w.findIndex((x) => basename(x) === 'git');
    return g >= 0 && w.slice(g + 1).includes('push');
  });
  const ticket = u.ticket.replace(/[^\w-]/g, '\\$&');
  const erlaubterPush = new RegExp(`^\\s*(flock[ \\t]+[\\w./-]+[ \\t]+)?git[ \\t]+push[ \\t]+-u[ \\t]+origin[ \\t]+agent/${ticket}(-\\d+)?\\s*$`).test(cmd);
  if (istPush && !erlaubterPush) {
    // Ohne Blocked-Nachsatz: Die Erkennung trifft auch harmlose Befehle, die Session soll umformulieren statt aufzugeben.
    return `Gesperrt: „${kurz}“ sieht nach einem Push aus. Erlaubt ist nur, als eigener Aufruf: git push -u origin agent/${u.ticket}. War kein Push gemeint, formuliere den Befehl ohne das Wort push.`;
  }

  if (erlaubterPush || /\bgh\s+pr\s+create\b/.test(cmd)) {
    for (const p of u.geaendert()) {
      const bereich = bereichVon(p, u.zonen, u.freigaben);
      if (bereich) return sperre(`${p} ist geändert (im Branch gegen origin/${u.basis ?? 'main'} oder im Arbeitsbaum) bei „${kurz}“; Zurücknehmen ist erlaubt, etwa mit git revert <commit> oder git restore`, bereich);
    }
  }
  return null;
}

const gitIn = (worktree: string) => (...a: string[]) => execFileSync('git', ['-C', worktree, ...a], { timeout: 15_000, killSignal: 'SIGKILL', encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] });

// Branch-Diff gegen origin/<basis> plus Arbeitsbaum: was ein Push oder PR mitnähme.
export function geaendert(worktree: string, holen = true, basis = 'main'): string[] {
  const git = gitIn(worktree);
  if (holen) git('fetch', '-q', 'origin', basis);
  return [...git('diff', '--name-only', '--no-renames', '-z', `origin/${basis}...HEAD`).split('\0'), ...arbeitsbaum(worktree)].filter(Boolean);
}

// Argumente für arbeitsbaumAus. --no-renames (ab git 2.18): Umbenennung und Kopie stehen als zwei Einträge mit je einem Pfad da, wie bei den diff-Aufrufen.
export const ARBEITSBAUM_STATUS = ['status', '--porcelain', '-z', '--no-renames', '--untracked-files=all'];
// Nur uncommittete und ungetrackte Änderungen (Entscheid 05.12.2026): eine committete Zonen-Änderung sperrt nicht jeden Befehl, sondern Push und PR.
export function arbeitsbaum(worktree: string): string[] {
  const git = gitIn(worktree);
  const status = git(...ARBEITSBAUM_STATUS);
  let imMerge = true;
  try { git('rev-parse', '-q', '--verify', 'MERGE_HEAD'); } catch { imMerge = false; }
  return arbeitsbaumAus(status, imMerge);
}
// Auswertung von `git` mit ARBEITSBAUM_STATUS; geteilt mit dem Dienst, der git bei als_benutzer als A aufruft (arbeitsplatz.ts).
// -z: Einträge „XY pfad“, je Eintrag genau ein Pfad.
// Mitten im Merge ist alles außer den Konflikten der Stand von main, nicht die Arbeit der Session.
export function arbeitsbaumAus(roh: string, imMerge: boolean): string[] {
  return roh.split('\0').filter((z) => z && (!imMerge || /U|AA|DD/.test(z.slice(0, 2)))).map((z) => z.slice(3));
}

if (process.argv[1] && realpathSync(process.argv[1]) === realpathSync(fileURLToPath(import.meta.url))) {
  const { DIRIGENT_TICKET: ticket, DIRIGENT_WORKTREE: worktree, DIRIGENT_ABLAGE: ablage, DIRIGENT_FREIGABE: freigabe, DIRIGENT_STOPPZONEN: stoppzonen, DIRIGENT_BEREICHE: bereiche } = process.env;
  // Leer = keine Stoppzonen-Datei konfiguriert (nur feste Zonen); fehlt die Variable ganz, sperrt der Hook.
  const basis = process.env.DIRIGENT_BASIS || 'main';
  try {
    if (!ticket || !worktree || !ablage || freigabe === undefined || stoppzonen === undefined) {
      throw new Error('DIRIGENT_TICKET, DIRIGENT_WORKTREE, DIRIGENT_ABLAGE, DIRIGENT_FREIGABE oder DIRIGENT_STOPPZONEN fehlt');
    }
    // Tabelle [stoppzonen] aus WORKFLOW.md als JSON, {} = keine. Der Dienst setzt sie immer; fehlt oder klemmt sie, sperrt der Hook.
    if (!bereiche) throw new Error('DIRIGENT_BEREICHE fehlt oder ist leer');
    const eigene = (() => { try { return pruefeBereiche(JSON.parse(bereiche)); } catch (err) { throw new Error(`DIRIGENT_BEREICHE ungültig: ${(err as Error).message}`); } })();
    const e = JSON.parse(readFileSync(0, 'utf8')) as Eingabe;
    if (typeof e?.tool_name !== 'string' || typeof e.tool_input !== 'object' || !e.tool_input) throw new Error('Hook-Eingabe ohne tool_name/tool_input');
    const evalModus = process.env.DIRIGENT_EVAL === '1';
    const evalReadonly = process.env.DIRIGENT_EVAL_READONLY === '1';
    const text = pruefe(e, {
      ticket, worktree, ablage,
      freigaben: freigabe.split(',').map((f) => f.trim()).filter(Boolean),
      workflows: (process.env.DIRIGENT_WORKFLOWS ?? '').split(',').map((f) => f.trim()).filter(Boolean),
      zonen: ladeZonen(worktree, basis, stoppzonen || undefined, process.env.DIRIGENT_STUFE || undefined, eigene),
      basis,
      geaendert: () => geaendert(worktree, !evalModus, basis),
      lokal: () => arbeitsbaum(worktree),
      evalModus,
      evalReadonly,
      ohnePush: process.env.DIRIGENT_OHNE_PUSH === '1',
    });
    if (text) {
      process.stderr.write(text + '\n');
      process.exit(2);
    }
  } catch (err) {
    // Exit 1 ließe das Werkzeug durch; jeder Fehler sperrt.
    process.stderr.write(`Gesperrt, der dirigent-Hook ist gescheitert: ${(err as Error).message}. ${nachsatz(ablage ?? '<DIRIGENT_ABLAGE>')}\n`);
    process.exit(2);
  }
}
