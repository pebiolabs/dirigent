// Was eine Session gerade tut, als Wert aus einer festen Liste für die Status-Seite. Der Befehl wird nur hier zum Einordnen gelesen:
// Befehle, Pfade und Eingaben können Geheimnisse tragen, und /stand.json ist ohne Schlüssel lesbar. Zurück kommt darum nie Text aus der Eingabe.
export const TAETIGKEITEN = ['tests', 'pruefung', 'bauen', 'installieren', 'git', 'github', 'datenbank', 'schreibt', 'sucht', 'liest', 'web', 'subagent', 'befehl', 'werkzeug'] as const;
export type Taetigkeit = typeof TAETIGKEITEN[number];

const WERKZEUG = new Map<string, Taetigkeit>([
  ['Read', 'liest'], ['LS', 'liest'], ['NotebookRead', 'liest'], ['Grep', 'sucht'], ['Glob', 'sucht'],
  ['Edit', 'schreibt'], ['MultiEdit', 'schreibt'], ['Write', 'schreibt'], ['NotebookEdit', 'schreibt'],
  ['WebFetch', 'web'], ['WebSearch', 'web'], ['Task', 'subagent'], ['Agent', 'subagent'],
]);

// Reihenfolge = Vorrang: Bei „git status && pnpm test | tail“ zählt der Test. „run:“ steht für ein Skript über pnpm, npm, yarn, bun, npx oder turbo.
const BEFEHL: [Taetigkeit, RegExp][] = [
  ['tests', /^(run:)?(vitest|jest|mocha|pytest|playwright)\b|^run:(test|e2e)|^node\b.*\s--test\b|^(go|cargo|deno|dotnet|make|mvn|gradle) test\b|^python3? -m (pytest|unittest)\b/],
  ['pruefung', /^(run:)?(tsc|eslint|oxlint|biome|prettier|svelte-check|ruff|mypy|shellcheck)\b|^run:(check|typecheck|lint|format)|^(cargo (check|clippy|fmt)|go vet)\b|^node --check\b/],
  ['bauen', /^run:build|^(run:)?(vite|next|webpack|esbuild|rollup) build\b|^docker( compose)? build\b|^(cargo|go) build\b|^(make|mvn|gradle)\b/],
  ['installieren', /^run:(install|i|ci|add)\b|^(apt|apt-get|pip|pip3|uv|cargo|go|brew) (install|add|sync)\b/],
  ['datenbank', /^(psql|pg_dump|pg_restore|mysql|sqlite3)\b|^(run:)?(prisma|drizzle-kit|supabase)\b|^run:(db|migrat)/],
  ['github', /^gh\b/],
  ['git', /^git\b/],
  ['schreibt', /^(cat\s*>|tee|sed -i|mkdir|mv|cp|touch)(\s|$)/],
  ['web', /^(curl|wget)\b/],
  ['sucht', /^(rg|grep|find|fd)\b/],
  ['liest', /^(cat|sed|head|tail|ls|wc|jq)\b/],
];

// Ein Teilbefehl ohne Vorspann (Variablen, timeout …) und mit „run:“ statt Paketmanager samt Schaltern.
function kern(teil: string): string {
  const s = teil.trim().replace(/^(?:(?:\w+=\S*|env|time|nohup|exec|timeout(?: -\S+)* \S+)\s+)+/, '');
  const ohne = s.replace(/^(?:(?:pnpm|npm|yarn|bun|npx|bunx|turbo)\s+(?:(?:--filter|--prefix|--dir|-F|-C)\s+\S+\s+|-\S+\s+|(?:run|exec|dlx)\s+)*)+/, '');
  return ohne === s ? s : `run:${ohne}`;
}

// Wirft nie: Ein Fehler hier träfe sonst den Ereignis-Leser der Session (src/lauf.ts).
// ponytail: Muster am Anfang jedes Teilbefehls, kein Shell-Parser; Unbekanntes heißt „befehl“ oder „werkzeug“.
export function taetigkeitVon(name: unknown, input: unknown): Taetigkeit {
  try {
    if (name !== 'Bash') return WERKZEUG.get(name as string) ?? 'werkzeug';
    const befehl = (input as { command?: unknown } | null)?.command;
    if (typeof befehl !== 'string') return 'befehl';
    // Heredoc-Inhalt und Text in Anführungszeichen sind keine Befehle.
    const teile = befehl.slice(0, 2000).split('<<')[0].replace(/'[^']*'|"[^"]*"/g, '_').split(/&&|\|\|?|[;\n]/).map(kern);
    return BEFEHL.find(([, muster]) => teile.some((t) => muster.test(t)))?.[0] ?? 'befehl';
  } catch {
    return 'werkzeug';
  }
}
