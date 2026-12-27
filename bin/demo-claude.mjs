// Trockenlauf-Ersatz für `claude -p` in der Demo: legt ab, was eine echte Session ablegen würde, ganz ohne Modell.
// Die Phase steht im Dienst-Zustand (zustand.json, von dirigent vor dem Start gesetzt):
//   plan: 1-plan[-n].md, 2-zweitmeinung[-n].md (Urteil tragfähig), ergebnis.json { ergebnis: "plan", dateien }.
//   bau:  eine Zeile in demo-<TICKET>.md im Worktree, Commit, Push des aktuellen Zweigs auf origin (nicht bei DIRIGENT_OHNE_PUSH=1), 4-review.md,
//         5-zusammenfassung.md, ergebnis.json { ergebnis: "review" } ohne PR.
// Grenze: beweist den PreToolUse-Hook NICHT. Den ruft nur claude auf; dieses Skript führt Datei- und git-Schritte selbst aus.
// Nur node:*; jeder Fehler endet mit Exit ungleich 0. Auf stdout eine result-Zeile mit Nutzung 0 (gemessen, nicht fehlend).
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { appendFileSync, existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { isAbsolute, join } from 'node:path';

const { DIRIGENT_TICKET: ticket, DIRIGENT_ABLAGE: ablage, DIRIGENT_SPUREN: spuren, DIRIGENT_WORKTREE: wt } = process.env;
const verzeichnis = (p) => { try { return statSync(p).isDirectory(); } catch { return false; } };
const fehler = !/^[A-Za-z]\w*-\d+$/.test(ticket ?? '') ? 'DIRIGENT_TICKET fehlt oder ist keine Ticket-ID'
  : [ablage, spuren, wt].some((p) => !p || !isAbsolute(p)) ? 'DIRIGENT_ABLAGE, DIRIGENT_SPUREN und DIRIGENT_WORKTREE müssen absolute Pfade sein'
  : ![ablage, spuren, wt].every(verzeichnis) ? 'Ablage, Spuren oder Worktree ist kein Verzeichnis' : '';
if (fehler) {
  console.error(`demo-claude: ${fehler}`);
  process.exit(1);
}
readFileSync(0, 'utf8'); // Prompt vollständig lesen, damit die Zufuhr sauber endet
// Bei als_benutzer sieht die Session den Dienst-Zustand nicht (DIRIGENT_SPUREN ist der Export): dann DIRIGENT_PHASE.
const zustand = join(spuren, 'zustand.json');
const phase = existsSync(zustand) ? JSON.parse(readFileSync(zustand, 'utf8')).phase : process.env.DIRIGENT_PHASE;
const git = (...a) => execFileSync('git', ['-c', 'user.name=dirigent-demo', '-c', 'user.email=demo@example.invalid', '-c', 'commit.gpgsign=false', ...a],
  { cwd: wt, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
const lege = (name, inhalt) => writeFileSync(join(ablage, name), inhalt);
const datei = `demo-${ticket}.md`;

if (phase === 'plan') {
  // Neuplanung: nächste Nummer nach den schon gesendeten Plänen (wie bin/zweitmeinung.sh und dirigent).
  const n = readdirSync(spuren).filter((f) => /^1-plan(?:-\d+)?\.md\.gesendet$/.test(f)).length + 1;
  const nr = n > 1 ? `-${n}` : '';
  const plan = `# Plan (Trockenlauf)\n\n1. ${datei} anlegen bzw. um eine Zeile ergänzen.\n2. Commit und Push des Ticket-Zweigs.\n`;
  lege(`1-plan${nr}.md`, plan);
  // Marke wie pruefer.ts: die Zweitmeinung gehört zu genau diesem Planstand (dirigent nimmt den Plan sonst nicht an).
  const marke = `<!-- plan-sha256: ${createHash('sha256').update(plan.trim()).digest('hex')} -->`;
  lege(`2-zweitmeinung${nr}.md`, `Urteil: tragfähig\n\nTrockenlauf: keine echte Zweitmeinung.\n${marke}\n`);
  lege('ergebnis.json', JSON.stringify({ ergebnis: 'plan', dateien: [datei], text: `Trockenlauf: ${datei} ergänzen.` }));
} else if (phase === 'bau') {
  appendFileSync(join(wt, datei), `- Trockenlauf ${ticket}, ${new Date().toISOString()}\n`);
  git('add', '--', datei);
  git('commit', '-q', '--no-verify', '-m', `${ticket}: Trockenlauf`);
  const zweig = git('branch', '--show-current');
  if (!zweig) throw new Error('demo-claude: kein aktueller Zweig');
  // Bei als_benutzer (DIRIGENT_OHNE_PUSH=1) pusht die Session nicht: dirigent übernimmt den Stand per Bundle und pusht selbst.
  const ohnePush = process.env.DIRIGENT_OHNE_PUSH === '1';
  if (!ohnePush) git('push', '-q', '--no-verify', '-u', 'origin', zweig);
  lege('4-review.md', 'Urteil: freigabe\n\nTrockenlauf: kein echtes Review.\n');
  lege('5-zusammenfassung.md', `# Zusammenfassung (Trockenlauf)\n\n${datei} ergänzt, Zweig ${zweig} ${ohnePush ? 'committet, dirigent pusht' : 'liegt auf origin'}.\n`);
  lege('ergebnis.json', JSON.stringify({ ergebnis: 'review', text: `Trockenlauf: ${datei} ergänzt.` }));
} else {
  console.error(`demo-claude: unerwartete Phase ${phase}`);
  process.exit(1);
}
const nichts = { inputTokens: 0, outputTokens: 0, cacheCreationInputTokens: 0, cacheReadInputTokens: 0 };
process.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, model_usage_since_last_result: { trockenlauf: nichts } })}\n`);
