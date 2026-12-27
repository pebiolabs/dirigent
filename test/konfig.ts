// Gemeinsame Test-Konfiguration: die neuen Schlüssel mit den Werten, die vor der Konfiguration fest im Code standen.
import { readFileSync } from 'node:fs';
import type { TrackerKonfig } from '../src/config.ts';

export const TRACKER: TrackerKonfig = {
  typ: 'youtrack', bot_logins: ['dirigent'], url: 'https://beispiel.youtrack.cloud', projekt: 'PROJ', feld_agent: 'Agent', wert_plan: 'plan', wert_auto: 'auto',
  link_reihenfolge: 'Depend', status_feld: 'State', bereit: 'Ready', laeuft: 'In Progress', review: 'In Review', blockiert: 'Blocked', fertig: 'Done', abgebrochen: 'Canceled',
};

// Ans Ende eines WORKFLOW.md-Kopfs (nach allen einfachen Schlüsseln, weil TOML-Tabellen folgen).
export const KOPF = `sprache = "de"
isolation = "docker-sperre"
basis_zweig = "main"
stoppzonen_datei = "ops/chef.toml"
migrations_pfad = "packages/db/migrations/"
zeitzone = "Europe/Berlin"
freigabe_logins = ["freigeber"]
freigebbare_workflows = ["security-scan.yml"]
[tracker]
${Object.entries(TRACKER).map(([k, v]) => `${k} = ${JSON.stringify(v)}`).join('\n')}
[zweitmeinung]
pruefer = [{ name = "codex" }, { name = "agy", modell = "gemini-4-carbon-medium" }]
[staging]
aktiv = true
build_workflow = "build-images.yml"
hand_workflow = "deploy-staging.yml"
deploy_schritt = "Staging deployen"
gate_schritt = "Gate-Skript holen"`;

// Status-Seite wie mit einer WORKFLOW.md.
export const ANZEIGE = { sprache: 'de' as const, zeitzone: 'Europe/Berlin', link: (id: string) => `https://beispiel.youtrack.cloud/issue/${id}`, blockiert: 'Blocked', review: 'In Review' };

// Vollständige WORKFLOW.md für Tests: jeder Schlüssel einmal, Pfade neutral,
// Prompt aus der Beispielkonfiguration.
export const WORKFLOW = `---
max_parallel = 4
max_bau = 2
min_ram_bau_gb = 11
ram_high_bau_gb = 8
max_runden = 60
max_fortsetzungen = 6
max_nacharbeit = 3
haenger_min = 20
max_lauf_min = 90
vorgaenger_max_min = 1440
staging_max_min = 180
min_frei_gb = 5
min_ram_gb = 10
port = 8741
modell = "opus"
modell_bau = "sonnet"
effort = "high"
effort_bau = "medium"
kompakt_fenster = 400000
repo = "/pfad/zu/repo"
worktrees = "/pfad/zu/worktrees"
aufbau = "npm ci"
testdb = "npm run db:up"
testdb_ab = "npm run db:down"
mcp = '{"mcpServers":{"x":{"type":"stdio","command":"x"}}}'
status_hosts = ["tailscale"]
${KOPF}
---
${readFileSync(new URL('../WORKFLOW.example.de.md', import.meta.url), 'utf8').replace(/^---\n[\s\S]*?\n---\n/, '')}`;
