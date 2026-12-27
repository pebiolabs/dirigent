import { lstatSync, readFileSync, realpathSync } from 'node:fs';
import { homedir, userInfo } from 'node:os';
import { basename, dirname, isAbsolute, join, normalize, resolve } from 'node:path';
import { parse } from 'smol-toml';
import type { BenachrichtigungKonfig, WebhookFormat } from './benachrichtigung.ts';
import type { LimitKonfig } from './limit.ts';
import { GH_TOKEN_NAMEN, merkeTokenNamen } from './prozess.ts';
import { pruefeBereiche, type Bereiche } from './stoppzonen.ts';

export type { BenachrichtigungKonfig, WebhookFormat } from './benachrichtigung.ts';
export type { LimitKonfig } from './limit.ts';

export type Anbieter = 'claude' | 'codex' | 'agy' | 'lokal';
export type PlanerAnbieter = 'claude' | 'codex' | 'lokal';
export type EffortStufe = 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export type RolleKonfig = { anbieter: Anbieter; modell?: string; effort?: EffortStufe; url?: string; api_key_env?: string };
export type PlanerRolleKonfig = { anbieter?: PlanerAnbieter; modell?: string; effort?: EffortStufe; url?: string; api_key_env?: string };
export type BauerRolleKonfig = { anbieter?: 'claude'; modell?: string; effort?: EffortStufe };
export type RollenKonfig = { planer?: PlanerRolleKonfig; bauer?: BauerRolleKonfig; pruefer?: RolleKonfig };

export type UpdatePruefung = 'check' | 'doctor' | 'test';
export type UpdateKonfig = {
  aktiv?: boolean;
  remote?: string;
  zweig?: string;
  pruef_intervall_min?: number;
  auto_drain?: boolean;
  selbstpruefung?: UpdatePruefung[];
};

export type Einstellungen = {
  max_parallel: number; max_runden: number; max_fortsetzungen: number; max_nacharbeit: number; haenger_min: number; max_lauf_min: number;
  min_frei_gb: number; min_ram_gb: number; port: number; modell: string; modell_bau: string; repo: string; worktrees: string; aufbau: string;
  testdb?: string; testdb_ab?: string; // optional, nur zusammen: Test-DB vor jedem Bau-Lauf hoch, beim Entschlacken/Aufräumen ab (als Dienst aus origin/<basis_zweig>, testdb.ts)
  testdb_schema?: string; // optional, nur mit testdb: lädt das Schema des Tickets in der Hülle (als A) mit TEST_DATABASE_URL
  mcp?: string; // optional: JSON für --mcp-config; die einzigen MCP-Server der Session (--strict-mcp-config bleibt)
  vorgaenger_max_min?: number;
  staging_max_min?: number; // optional: so lange wartet die Wache ohne Fortschritt (offener PR ohne Merge; nach dem Merge Staging ohne roten Lauf), bevor sie anhält (Standard 180)
  max_bau?: number; min_ram_bau_gb?: number; ram_high_bau_gb?: number; // optional: Bau-Phasen gleichzeitig (Standard 1), freier RAM für jede weitere (Standard 20), weiche MemoryHigh-Grenze je Bau-Scope in GB
  kompakt_fenster?: number; // optional: CLAUDE_CODE_AUTO_COMPACT_WINDOW jeder Session
  effort?: string; effort_bau?: string; // optional: CLAUDE_CODE_EFFORT_LEVEL in Plan- bzw. Bau-Phase
  sprache: Sprache; zeitzone: string; freigabe_logins: string[];
  freigebbare_workflows?: string[]; // optional: Workflows, die „FREIGABE: merge-deploy“ per `gh workflow run <datei>` öffnet (Standard: keine)
  tracker: TrackerKonfig | DateiTrackerKonfig | GithubTrackerKonfig; zweitmeinung: { pruefer: Pruefer[] }; staging: Staging;
  rollen?: RollenKonfig;
  // Hülle der Sessions: "docker-sperre" = ganzes Dateisystem, nur der Docker-Socket gesperrt; "streng" = System nur lesend,
  // eigenes HOME-Overlay, beschreibbar nur Worktree, Ablage, Werkzeug-/Login-Ordner und isolation_pfade (absolute Pfade).
  isolation: 'docker-sperre' | 'streng'; isolation_pfade?: string[];
  // Sessions als eigener Linux-Benutzer (src/als-benutzer.ts), Bereich mit agent/, code/, export/ (Standard /var/lib/dirigent). Nur mit isolation = "streng".
  als_benutzer?: string; agent_bereich?: string;
  einrichtung?: string; // optional, nur mit als_benutzer: Befehl für Werkzeuge in dessen HOME; läuft nur über `dirigent einrichtung` (einrichtung.ts)
  pruefung?: string; pruefung_min?: number; // optional, nur mit als_benutzer: Prüfbefehl des Projekts vor jeder Übernahme (in der Hülle, als A), Frist in Minuten (1 bis 60)
  // Status-Seite: immer 127.0.0.1, dazu diese Adressen; "tailscale" = Adresse aus `tailscale ip -4`, neuer Versuch alle 60 s.
  status_hosts?: string[];
  basis_zweig?: string; // Zweig, von dem Tickets abzweigen und in den PRs gehen (Standard "main")
  // Wer merged den fertigen PR: "github" = GitHubs Auto-Merge (Standard, auch wenn der Schlüssel fehlt; nur mit Branch-Schutz sicher),
  // "dirigent" = dirigent nach grünen Prüfungen, "selbst" = nur du.
  merge?: 'github' | 'dirigent' | 'selbst';
  stoppzonen_datei?: string; // TOML mit [regeln]/[bereiche], gelesen von origin/<basis_zweig>; ohne Schlüssel nur die festen Zonen
  stoppzonen?: Bereiche; // Tabelle [stoppzonen]: eigene Bereiche hier statt in stoppzonen_datei; nur mit als_benutzer
  stoppzonen_stufe?: string; // Wert in [regeln], der einen Bereich zur Stoppzone macht (Standard "mensch")
  migrations_pfad?: string; // Pfad-Präfix der DB-Migrationen: zwei Bauten mit Dateien darunter laufen nicht gleichzeitig; ohne Schlüssel keine solche Sperre
  limit?: LimitKonfig;
  benachrichtigung?: BenachrichtigungKonfig;
  update?: UpdateKonfig;
};
export const basisZweig = (e: Pick<Einstellungen, 'basis_zweig'>) => e.basis_zweig ?? 'main';
export const pruefungMin = (e: Pick<Einstellungen, 'pruefung_min'>) => e.pruefung_min ?? 15;
export type Sprache = 'de' | 'en';
// Datei-Tracker (src/tracker-datei.ts): datei = absoluter Pfad zu tickets.json, Ereignisse daneben in tickets/<ID>.jsonl.
// Die YouTrack-Schlüssel gibt es dort nicht (die Prüfung weist sie ab); als undefined getippt, damit e.tracker.url lesbar bleibt.
// ponytail: in v0.3 nur für die Demo; der normale Dienststart (main.ts) weist typ = "datei" ab.
export type DateiTrackerKonfig = {
  typ: 'datei'; datei: string; bot_logins: string[]; projekt: string;
  bereit: string; laeuft: string; review: string; blockiert: string; fertig: string; abgebrochen: string;
  url?: undefined; feld_agent?: undefined; wert_plan?: undefined; wert_auto?: undefined; link_reihenfolge?: undefined; status_feld?: undefined; phase_feld?: undefined;
};
// GitHub-Tracker (src/tracker-github.ts): repo = "besitzer/name" (kanonisch in Kleinbuchstaben), lokales Protokoll im Format des
// Datei-Trackers unter <worktrees>/.dirigent/github/. bot_logins = ["dirigent"] und freigabe_logins = ["dashboard"] fest: Freigaben
// gibt es nur über das Dashboard, nie aus Text auf GitHub. Verlangt als_benutzer.
export type GithubTrackerKonfig = {
  typ: 'github'; repo: string; bot_logins: string[]; projekt: string;
  bereit: string; laeuft: string; review: string; blockiert: string; fertig: string; abgebrochen: string;
  datei?: undefined; url?: undefined; feld_agent?: undefined; wert_plan?: undefined; wert_auto?: undefined; link_reihenfolge?: undefined; status_feld?: undefined; phase_feld?: undefined;
};
export type TrackerKonfig = {
  typ: 'youtrack'; bot_logins: string[]; url: string; projekt: string; feld_agent: string; wert_plan: string; wert_auto: string; link_reihenfolge: string;
  status_feld: string; bereit: string; laeuft: string; review: string; blockiert: string; fertig: string; abgebrochen: string;
  offen?: string; // optional: Status neuer Folgetickets für die Inbetriebnahme (Standard "Backlog")
  phase_feld?: string; // optional: Enum-Feld, in das dirigent die Phase jedes Tickets spiegelt (Standard "Phase", "" = aus)
};
export type Pruefer = { name: Anbieter; modell?: string; effort?: EffortStufe; url?: string; api_key_env?: string };
// Bei aktiv = true genau eine Bauform: workflow, umgebung (beide src/staging.ts) oder die vier Namen zusammen.
export type Staging = { aktiv: boolean; build_workflow: string; hand_workflow: string; deploy_schritt: string; gate_schritt: string; workflow?: string; umgebung?: string };
export const istWorkflowDatei = (x: unknown): x is string => typeof x === 'string' && /^(?!-)[\w.-]+\.ya?ml$/.test(x);
export const istUmgebung = (x: unknown): x is string => typeof x === 'string' && !!x.trim() && x.length <= 255 && !/[\x00-\x1f\x7f-\x9f\u2028\u2029]/.test(x);

// Ticket-IDs eines Projekts: <Kürzel>-<Nummer>, etwa PROJ-12.
export const ticketMuster = (projekt: string) => new RegExp(`^${projekt.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-\\d+$`);

const TRACKER = ['url', 'projekt', 'feld_agent', 'wert_plan', 'wert_auto', 'link_reihenfolge', 'status_feld', 'bereit', 'laeuft', 'review', 'blockiert', 'fertig', 'abgebrochen'] as const;
const DATEI_TRACKER = ['datei', 'projekt', 'bereit', 'laeuft', 'review', 'blockiert', 'fertig', 'abgebrochen'] as const;
const GITHUB_TRACKER = ['repo', 'projekt', 'bereit', 'laeuft', 'review', 'blockiert', 'fertig', 'abgebrochen'] as const;
export const STAGING = ['build_workflow', 'hand_workflow', 'deploy_schritt', 'gate_schritt'] as const;
const fehlt = (k: string, beispiel: string) => new Error(`WORKFLOW.md: ${k} fehlt oder ist ungültig, Beispiel: ${beispiel} (siehe WORKFLOW.example.de.md)`);
const text = (x: unknown) => typeof x === 'string' && x !== '';
const tabelle = (x: unknown) => (x && typeof x === 'object' && !Array.isArray(x) ? (x as Record<string, unknown>) : null);

export const ANBIETER: readonly Anbieter[] = ['claude', 'codex', 'agy', 'lokal'];
// Bis Dezember 2026 hieß agy hier „carbon“ (eines seiner Modelle). Der alte Name gilt an jedem Eingang weiter, dahinter gibt es nur agy.
export const anbieterName = <T>(x: T): T | 'agy' => (x === 'carbon' ? 'agy' : x);
export const PLANER_ANBIETER: readonly PlanerAnbieter[] = ['claude', 'codex', 'lokal'];
export const EFFORT_JE_ANBIETER: Record<Anbieter, readonly EffortStufe[]> = {
  claude: ['low', 'medium', 'high', 'max'],
  // ponytail: codex meldet je Modell auch ultra/persistent; bewusst nicht aufgenommen (teuer, kein Bedarf, bräuchte EffortStufe-Erweiterung).
  codex: ['low', 'medium', 'high', 'xhigh', 'max'],
  lokal: ['low', 'medium', 'high'],
  agy: [],
};
export const GESPERRTE_API_KEY_ENVS = new Set([
  'YOUTRACK_TOKEN', 'YOUTRACK_API_TOKEN', ...GH_TOKEN_NAMEN,
  'ANTHROPIC_API_KEY', 'OPENAI_API_KEY', 'AWS_SECRET_ACCESS_KEY', 'AWS_SESSION_TOKEN',
]);

export const normUrl = (u?: string) => {
  if (!u) return '';
  const p = new URL(u);
  return `${p.protocol}//${p.host}${p.pathname.replace(/\/+$/, '')}`;
};

export function rollenVon(e: Pick<Einstellungen, 'modell' | 'modell_bau' | 'effort' | 'effort_bau' | 'zweitmeinung' | 'rollen'>) {
  const rp = e.rollen?.planer;
  const planerAnbieter: PlanerAnbieter = rp?.anbieter ?? 'claude';
  const planer: { anbieter: PlanerAnbieter; modell?: string; effort?: EffortStufe; url?: string; api_key_env?: string } = {
    anbieter: planerAnbieter,
    modell: rp?.modell ?? (planerAnbieter === 'claude' ? e.modell : undefined),
    effort: rp?.effort ?? (planerAnbieter === 'claude' ? (e.effort as EffortStufe | undefined) : undefined),
    ...(rp?.url ? { url: normUrl(rp.url) } : {}),
    ...(rp?.api_key_env ? { api_key_env: rp.api_key_env } : {}),
  };
  const rb = e.rollen?.bauer;
  const bauer: { anbieter: 'claude'; modell: string; effort?: EffortStufe } = {
    anbieter: 'claude',
    modell: rb?.modell ?? e.modell_bau,
    effort: rb?.effort ?? (e.effort_bau as EffortStufe | undefined),
  };
  const rpr = e.rollen?.pruefer;
  const pruefer: RolleKonfig | undefined = rpr ? { ...rpr, ...(rpr.url ? { url: normUrl(rpr.url) } : {}) } : undefined;
  const zweitmeinung = (e.zweitmeinung?.pruefer ?? []).map((p) => ({ ...p, ...(p.url ? { url: normUrl(p.url) } : {}) }));
  return { planer, bauer, pruefer, zweitmeinung };
}

export function rollenApiKeyEnvs(e: Pick<Einstellungen, 'modell' | 'modell_bau' | 'effort' | 'effort_bau' | 'zweitmeinung' | 'rollen'>): string[] {
  const r = rollenVon(e);
  return [...new Set([r.planer.api_key_env, r.pruefer?.api_key_env, ...r.zweitmeinung.map((p) => p.api_key_env)].filter((x): x is string => !!x))];
}

export function gesperrteWorkflowEnvs(
  e: Pick<Einstellungen, 'modell' | 'modell_bau' | 'effort' | 'effort_bau' | 'zweitmeinung' | 'rollen' | 'benachrichtigung'>,
): string[] {
  return [...new Set([
    ...rollenApiKeyEnvs(e),
    ...(e.benachrichtigung?.webhook_token_env ? [e.benachrichtigung.webhook_token_env] : []),
  ])];
}

function pruefeEffort(anbieter: Anbieter, effort: unknown, kontext: string) {
  if (effort === undefined) return;
  if (!text(effort)) throw new Error(`WORKFLOW.md: ${kontext}.effort ist kein Text`);
  const erlaubt = EFFORT_JE_ANBIETER[anbieter];
  if (!erlaubt.length) throw new Error(`WORKFLOW.md: ${kontext}: effort wird vom Anbieter ${anbieter} nicht unterstützt`);
  if (!erlaubt.includes(effort as EffortStufe)) {
    throw new Error(`WORKFLOW.md: ${kontext}.effort "${effort}" für ${anbieter} ungültig (erlaubt: ${erlaubt.join(', ')})`);
  }
}

export function pruefeRollenFelder(obj: Record<string, unknown>, anbieter: Anbieter, kontext: string, modellPflicht: boolean) {
  if ('modell' in obj && !text(obj.modell)) throw new Error(`WORKFLOW.md: ${kontext}.modell ist kein Text`);
  if (modellPflicht && !text(obj.modell)) throw fehlt(`${kontext}.modell`, `${kontext}.modell = "…" (Pflicht bei ${anbieter})`);
  pruefeEffort(anbieter, obj.effort, kontext);
  if (anbieter !== 'lokal') {
    if ('url' in obj || 'api_key_env' in obj) {
      throw new Error(`WORKFLOW.md: ${kontext}: url und api_key_env sind nur bei lokal erlaubt`);
    }
    return;
  }
  if (!text(obj.url)) throw fehlt(`${kontext}.url`, `${kontext}.url = "http://127.0.0.1:11434/v1"`);
  let u: URL;
  try { u = new URL(String(obj.url)); } catch { throw fehlt(`${kontext}.url`, `${kontext}.url = "http://127.0.0.1:11434/v1"`); }
  if (u.protocol !== 'http:' && u.protocol !== 'https:') throw new Error(`WORKFLOW.md: ${kontext}.url muss http:// oder https:// sein`);
  if (u.username || u.password || u.search || u.hash) throw new Error(`WORKFLOW.md: ${kontext}.url darf keine Zugangsdaten oder Query-Parameter enthalten`);
  if ('api_key_env' in obj) {
    if (!text(obj.api_key_env) || !/^[A-Z_][A-Z0-9_]*$/.test(String(obj.api_key_env))) {
      throw new Error(`WORKFLOW.md: ${kontext}.api_key_env muss ein Umgebungsvariablen-Name sein (z. B. LOKAL_API_KEY)`);
    }
    if (GESPERRTE_API_KEY_ENVS.has(String(obj.api_key_env))) {
      throw new Error(`WORKFLOW.md: ${kontext}.api_key_env darf keinen geschützten System-Schlüssel (${obj.api_key_env}) referenzieren`);
    }
    const host = u.hostname.toLowerCase();
    const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
    if (!loopback && u.protocol !== 'https:') {
      throw new Error(`WORKFLOW.md: ${kontext}: bei api_key_env außerhalb von localhost ist https:// Pflicht`);
    }
  }
}

export const AGENT_BEREICH = '/var/lib/dirigent';
// Längsten existierenden Vorfahren per realpath auflösen, den Rest anhängen (der Bereich darf noch fehlen).
const echterPfad = (p: string): string => {
  const rest: string[] = [];
  for (let d = p; ; d = dirname(d)) {
    // lstat statt existsSync: ein Symlink ohne Ziel zählt als vorhanden und scheitert dann am realpath.
    if (lstatSync(d, { throwIfNoEntry: false })) {
      try { return join(realpathSync(d), ...rest); } catch { throw new Error(`WORKFLOW.md: ${d} ist ein Symlink ohne Ziel`); }
    }
    rest.unshift(basename(d));
  }
};
// isolation_pfade mit als_benutzer: Orte in A's HOME, aus denen Prozesse von A außerhalb der Hülle Programme oder Konfiguration nehmen (alle
// HOME_LESEN aus lauf.ts, die Anmeldungen, Zugangsdaten, fremde Tickets), dazu die Ordner des Dienstes im Bereich. Bewusst ohne Ausnahmen darunter.
// Fängt Versehen des Betreibers ab; Symlinks löst der Dienst nicht auf (er sieht A's Bereich nicht).
const GESPERRT_IM_BEREICH = [...['.local', '.nvm', '.gitconfig', '.config', '.npmrc', '.claude', '.claude.json', '.codex', '.gemini', '.ssh', '.gnupg', 'worktrees'].map((x) => `agent/${x}`), 'code', 'export', 'spiegel.git'];
const ueberlappt = (a: string, b: string) => a === b || a.startsWith(b.endsWith('/') ? b : `${b}/`) || b.startsWith(`${a}/`);
function pruefeAlsBenutzer(kopf: Record<string, unknown>) {
  if (!('als_benutzer' in kopf)) {
    if ('agent_bereich' in kopf) throw new Error('WORKFLOW.md: agent_bereich gilt nur zusammen mit session_benutzer');
    if ('einrichtung' in kopf) throw new Error(kopf.sprache === 'en'
      ? 'WORKFLOW.md: einrichtung only works together with session_benutzer (it installs tools into the HOME of the session user)'
      : 'WORKFLOW.md: einrichtung gilt nur zusammen mit session_benutzer (installiert Werkzeuge in das HOME des Session-Benutzers)');
    for (const k of ['pruefung', 'pruefung_min']) if (k in kopf) throw new Error(kopf.sprache === 'en'
      ? `WORKFLOW.md: ${k} only works together with session_benutzer (without it the session pushes itself and your repo's push hooks run)`
      : `WORKFLOW.md: ${k} gilt nur zusammen mit session_benutzer (ohne pusht die Session selbst, und die Push-Hooks deines Repos laufen)`);
    return;
  }
  const a = kopf.als_benutzer;
  if (typeof a !== 'string' || !/^[a-z_][a-z0-9_-]{0,31}$/.test(a)) throw fehlt('session_benutzer', 'session_benutzer = "dirigent-agent" (Linux-Benutzername)');
  if (a === 'root' || a === 'all' || a === userInfo().username) throw new Error(`WORKFLOW.md: session_benutzer darf nicht ${a} sein (eigener Benutzer nur für die Sessions)`);
  if (kopf.isolation !== 'streng') throw new Error('WORKFLOW.md: session_benutzer geht nur mit isolation = "streng"');
  if ('einrichtung' in kopf && typeof kopf.einrichtung !== 'string') throw new Error('WORKFLOW.md: einrichtung ist kein Text');
  if ('pruefung' in kopf && (typeof kopf.pruefung !== 'string' || !kopf.pruefung.trim())) throw fehlt('pruefung', 'pruefung = "npm test" (ohne Prüfung die Zeile weglassen)');
  if ('pruefung_min' in kopf && !(Number.isInteger(kopf.pruefung_min) && Number(kopf.pruefung_min) >= 1 && Number(kopf.pruefung_min) <= 60)) throw fehlt('pruefung_min', 'pruefung_min = 15 (ganze Minuten, 1 bis 60)');
  const b = kopf.agent_bereich ?? AGENT_BEREICH;
  if (typeof b !== 'string' || !isAbsolute(b) || normalize(b) !== b || b === '/' || b.endsWith('/')) throw fehlt('agent_bereich', `agent_bereich = "${AGENT_BEREICH}" (absolut, ohne .. und ohne / am Ende)`);
  if (echterPfad(b) !== b) throw new Error(`WORKFLOW.md: agent_bereich ${b} führt über einen Symlink (echt: ${echterPfad(b)})`);
  for (const [k, p] of [['worktrees', kopf.worktrees], ['repo', kopf.repo], ['HOME des Dienstes', homedir()]] as const) {
    if (typeof p === 'string' && ueberlappt(b, echterPfad(resolve(p)))) throw new Error(`WORKFLOW.md: agent_bereich ${b} überlappt mit ${k} (${p})`);
  }
  for (const roh of (kopf.isolation_pfade ?? []) as string[]) {
    const p = resolve(roh);
    const ort = GESPERRT_IM_BEREICH.map((x) => join(b, x)).find((x) => ueberlappt(x, p)); // ein Ordner über A's HOME überlappt immer
    if (ort) throw new Error(kopf.sprache === 'en'
      ? `WORKFLOW.md: isolation_pfade: ${roh} overlaps ${ort}. With session_benutzer only release narrow cache or data folders, never a place programs or configuration come from. Instead: point the tool's cache setting to a folder of its own, e.g. ${join(b, 'agent', 'go-cache')}, and release that`
      : `WORKFLOW.md: isolation_pfade: ${roh} überschneidet sich mit ${ort}. Mit session_benutzer nur eng begrenzte Cache- und Datenordner freigeben, nie einen Ort, aus dem Programme oder Konfiguration kommen. Ausweg: den Cache über die Einstellung des Werkzeugs an einen eigenen Ort legen, etwa ${join(b, 'agent', 'go-cache')}, und diesen freigeben`);
  }
  // Die Session als A hat keinen GitHub-Zugang (Push und PR macht der Dienst); `gh workflow run` (freigebbare_workflows) ginge ins Leere.
  // ponytail: Abweisen statt Dienst-Auftrag (bewusst nicht in v0.3); ein Dienst-Auftrag für Workflow-Starts kommt, wenn jemand ihn braucht.
  const wfs = kopf.freigebbare_workflows;
  if (Array.isArray(wfs) && wfs.length) {
    throw new Error(kopf.sprache === 'en'
      ? 'WORKFLOW.md: freigebbare_workflows does not work with session_benutzer (the session user has no GitHub access); remove the key or leave it empty'
      : 'WORKFLOW.md: freigebbare_workflows geht nicht mit session_benutzer (der Session-Benutzer hat keinen GitHub-Zugang); Schlüssel entfernen oder leer lassen');
  }
  // Der Codex-Planer läuft in der Session-Hülle; Codex' eigene Sandbox scheitert dort verschachtelt (gemessen), der Planer bliebe blind.
  // Offen, ob der Codex-Planer später außerhalb der Hülle als A startet; bis dahin ist Abweisen die sichere Vorgabe.
  const planer = (kopf.rollen as { planer?: { anbieter?: unknown } } | undefined)?.planer;
  if (planer?.anbieter === 'codex') {
    throw new Error(kopf.sprache === 'en'
      ? 'WORKFLOW.md: [rollen.planer] anbieter = "codex" does not work with session_benutzer yet (Codex\'s sandbox fails inside the session sandbox, the planner would be blind); use "claude" or "lokal"'
      : 'WORKFLOW.md: [rollen.planer] anbieter = "codex" geht mit session_benutzer noch nicht (Codex\' Sandbox scheitert in der Session-Hülle, der Planer wäre blind); nimm "claude" oder "lokal"');
  }
}

function neueSchluessel(kopf: Record<string, unknown>) {
  if (kopf.sprache !== 'de' && kopf.sprache !== 'en') throw fehlt('sprache', 'sprache = "de" (oder "en")');
  if (!text(kopf.zeitzone)) throw fehlt('zeitzone', 'zeitzone = "Europe/Berlin"');
  try { new Intl.DateTimeFormat('en', { timeZone: String(kopf.zeitzone) }); } catch { throw fehlt('zeitzone', 'zeitzone = "Europe/Berlin" (IANA-Name)'); }
  const logins = kopf.freigabe_logins;
  if (!Array.isArray(logins) || !logins.length || !logins.every(text)) throw fehlt('freigabe_logins', 'freigabe_logins = ["mein-login"]');
  if ('freigebbare_workflows' in kopf && !(Array.isArray(kopf.freigebbare_workflows) && kopf.freigebbare_workflows.every((w) => text(w) && /^[\w.-]+$/.test(w as string)))) throw fehlt('freigebbare_workflows', 'freigebbare_workflows = ["security-scan.yml"]');
  if (kopf.isolation !== 'docker-sperre' && kopf.isolation !== 'streng') throw fehlt('isolation', 'isolation = "streng" (oder "docker-sperre")');
  if ('isolation_pfade' in kopf && !(Array.isArray(kopf.isolation_pfade) && kopf.isolation_pfade.every((p) => text(p) && (p as string).startsWith('/')))) throw fehlt('isolation_pfade', 'isolation_pfade = ["/opt/werkzeug-cache"]');
  if ('status_hosts' in kopf && !(Array.isArray(kopf.status_hosts) && kopf.status_hosts.every((h) => text(h) && /^[\w.:-]+$/.test(h as string)))) throw fehlt('status_hosts', 'status_hosts = ["tailscale"] (oder IP-Adressen)');
  if ('basis_zweig' in kopf && !(text(kopf.basis_zweig) && /^\w[\w./-]*$/.test(kopf.basis_zweig as string))) throw fehlt('basis_zweig', 'basis_zweig = "main"');
  if ('merge' in kopf && !['github', 'dirigent', 'selbst'].includes(kopf.merge as string)) throw fehlt('merge', 'merge = "dirigent" (oder "selbst" oder "github"; ohne Schlüssel "github")');
  if ('stoppzonen_stufe' in kopf && !(text(kopf.stoppzonen_stufe) && /^[\w-]+$/.test(kopf.stoppzonen_stufe as string))) throw fehlt('stoppzonen_stufe', 'stoppzonen_stufe = "mensch"');
  for (const k of ['stoppzonen_datei', 'migrations_pfad']) {
    if (k in kopf && !(text(kopf[k]) && /^\w[\w./-]*$/.test(kopf[k] as string) && !(kopf[k] as string).includes('..'))) throw fehlt(k, `${k} = "${k === 'migrations_pfad' ? 'db/migrations/' : 'ops/stoppzonen.toml'}" (relativ zur Repo-Wurzel)`);
  }
  if ('stoppzonen' in kopf) {
    const en = kopf.sprache === 'en';
    if ('stoppzonen_datei' in kopf) throw new Error(en
      ? 'WORKFLOW.md: use either [stoppzonen] or stoppzonen_datei, not both'
      : 'WORKFLOW.md: entweder [stoppzonen] oder stoppzonen_datei, nicht beides');
    // Nur mit eigenem Session-Benutzer: Er darf WORKFLOW.md nicht schreiben, sie gehört dem Betreiber. Ohne ihn hätte die Session dessen Rechte.
    if (!('als_benutzer' in kopf)) throw new Error(en
      ? 'WORKFLOW.md: [stoppzonen] only works together with session_benutzer (without it the session runs with your rights and could change WORKFLOW.md itself); otherwise use stoppzonen_datei'
      : 'WORKFLOW.md: [stoppzonen] gilt nur zusammen mit session_benutzer (ohne läuft die Session mit deinen Rechten und könnte WORKFLOW.md selbst ändern); sonst stoppzonen_datei nehmen');
    try { pruefeBereiche(kopf.stoppzonen); } catch (err) { throw new Error(`WORKFLOW.md: [stoppzonen] ${(err as Error).message}, Beispiel: datenbank = ["db/**"]`); }
  }
  pruefeAlsBenutzer(kopf);
  const tr = tabelle(kopf.tracker);
  const datei = tr?.typ === 'datei';
  const github = tr?.typ === 'github';
  if (!tr || (tr.typ !== 'youtrack' && !datei && !github)) throw fehlt('tracker.typ', '[tracker] typ = "youtrack" (oder "github")');
  if (!Array.isArray(tr.bot_logins) || !tr.bot_logins.length || !tr.bot_logins.every((v) => typeof v === 'string' && v.trim())) throw fehlt('tracker.bot_logins', '[tracker] bot_logins = ["dirigent"]');
  if (github && !('projekt' in tr)) tr.projekt = 'GH';
  const schluessel = datei ? DATEI_TRACKER : github ? GITHUB_TRACKER : TRACKER;
  for (const k of schluessel) if (!text(tr[k])) throw fehlt(`tracker.${k}`, k === 'repo' ? '[tracker] repo = "besitzer/name" (GitHub-Repo)' : `[tracker] ${k} = "…"`);
  if (datei || github) {
    const erlaubt = new Set<string>(['typ', 'bot_logins', ...schluessel]);
    for (const k of Object.keys(tr)) if (!erlaubt.has(k)) throw new Error(`WORKFLOW.md: tracker.${k} gibt es bei typ = "${tr.typ}" nicht`);
    if (datei && !String(tr.datei).startsWith('/')) throw fehlt('tracker.datei', '[tracker] datei = "/absoluter/pfad/tickets.json"');
    if (new Set(schluessel.slice(2).map((k) => tr[k])).size !== 6) throw new Error('WORKFLOW.md: tracker: die sechs Status-Namen müssen verschieden sein');
  }
  if (github) {
    const repo = String(tr.repo);
    if (!/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9._-]+$/.test(repo) || ['.', '..'].includes(repo.split('/')[1])) throw fehlt('tracker.repo', '[tracker] repo = "besitzer/name" (GitHub-Repo)');
    tr.repo = repo.toLowerCase(); // kanonisch: GitHub unterscheidet Groß-/Kleinschreibung im Repo-Namen nicht
    if (JSON.stringify(tr.bot_logins) !== '["dirigent"]') throw new Error('WORKFLOW.md: tracker.bot_logins muss bei typ = "github" genau ["dirigent"] sein, Beispiel: [tracker] bot_logins = ["dirigent"]');
    if (JSON.stringify(kopf.freigabe_logins) !== '["dashboard"]') throw new Error('WORKFLOW.md: freigabe_logins muss bei tracker.typ = "github" genau ["dashboard"] sein (Freigaben nur über das Dashboard), Beispiel: freigabe_logins = ["dashboard"]');
    if (!('als_benutzer' in kopf)) throw new Error('WORKFLOW.md: tracker.typ = "github" braucht session_benutzer (eigener Linux-Benutzer für die Sessions), Beispiel: session_benutzer = "dirigent-agent" mit isolation = "streng"');
  }
  if ('offen' in tr && (!text(tr.offen) || TRACKER.slice(7).some((k) => tr[k] === tr.offen))) throw fehlt('tracker.offen', '[tracker] offen = "Backlog" (keiner der anderen Status)');
  if ('phase_feld' in tr && !(typeof tr.phase_feld === 'string' && /^[\p{L}\d _-]*$/u.test(tr.phase_feld))) throw fehlt('tracker.phase_feld', '[tracker] phase_feld = "Phase" (oder "" = aus)');
  if (!/^[A-Za-z][\w]*$/.test(String(tr.projekt))) throw fehlt('tracker.projekt', '[tracker] projekt = "PROJ" (Kürzel der Ticket-IDs PROJ-12)');
  if ('effort' in kopf) pruefeEffort('claude', kopf.effort, 'effort');
  if ('effort_bau' in kopf) pruefeEffort('claude', kopf.effort_bau, 'effort_bau');
  let planerAnbieter: PlanerAnbieter = 'claude';
  let planerModell: string | undefined = String(kopf.modell);
  let planerUrl = '';
  if ('rollen' in kopf) {
    const rl = tabelle(kopf.rollen);
    if (!rl) throw fehlt('rollen', '[rollen.planer] / [rollen.bauer] / [rollen.pruefer]');
    if ('zweitmeinung' in rl) throw new Error('WORKFLOW.md: [rollen.zweitmeinung] ist nicht unterstützt — nutze [zweitmeinung] pruefer');
    if ('planer' in rl) {
      const rp = tabelle(rl.planer);
      if (!rp) throw fehlt('rollen.planer', '[rollen.planer] anbieter = "claude"');
      const a = ('anbieter' in rp ? rp.anbieter : 'claude') as unknown;
      if (!PLANER_ANBIETER.includes(a as PlanerAnbieter)) throw fehlt('rollen.planer.anbieter', 'anbieter = "claude" | "codex" | "lokal"');
      planerAnbieter = a as PlanerAnbieter;
      pruefeRollenFelder(rp, planerAnbieter, 'rollen.planer', planerAnbieter === 'lokal');
      planerModell = text(rp.modell) ? String(rp.modell) : planerAnbieter === 'claude' ? String(kopf.modell) : undefined;
      planerUrl = planerAnbieter === 'lokal' ? normUrl(String(rp.url)) : '';
    }
    if ('bauer' in rl) {
      const rb = tabelle(rl.bauer);
      if (!rb) throw fehlt('rollen.bauer', '[rollen.bauer] anbieter = "claude"');
      const a = ('anbieter' in rb ? rb.anbieter : 'claude') as unknown;
      if (a !== 'claude') throw new Error('WORKFLOW.md: rollen.bauer unterstützt in v0.3 nur anbieter = "claude"');
      pruefeRollenFelder(rb, 'claude', 'rollen.bauer', false);
    }
    if ('pruefer' in rl) {
      const rpr = tabelle(rl.pruefer);
      if (rpr && 'anbieter' in rpr) rpr.anbieter = anbieterName(rpr.anbieter);
      if (!rpr || !ANBIETER.includes(rpr.anbieter as Anbieter)) {
        throw fehlt('rollen.pruefer.anbieter', '[rollen.pruefer] anbieter = "claude" | "codex" | "agy" | "lokal"');
      }
      const a = rpr.anbieter as Anbieter;
      pruefeRollenFelder(rpr, a, 'rollen.pruefer', ['claude', 'agy', 'lokal'].includes(a));
      const en = kopf.sprache === 'en';
      const bauModell = tabelle(rl.bauer)?.modell ?? kopf.modell_bau;
      if (a === 'claude' && rpr.modell === bauModell) throw new Error(en
        ? `WORKFLOW.md: [rollen.pruefer] uses the builder's model ${bauModell}; choose a different model for the code reviewer`
        : `WORKFLOW.md: [rollen.pruefer] nutzt das Modell des Bauers (${bauModell}); für den Code-Prüfer ein anderes Modell wählen`);
      // Bei GitHubs Auto-Merge kann dirigent den Merge nicht an das Urteil binden.
      if (kopf.merge !== 'dirigent' && kopf.merge !== 'selbst') throw new Error(en
        ? 'WORKFLOW.md: [rollen.pruefer] needs merge = "dirigent" or merge = "selbst" (with GitHub auto-merge dirigent cannot make the merge wait for the code reviewer)'
        : 'WORKFLOW.md: [rollen.pruefer] braucht merge = "dirigent" oder merge = "selbst" (bei GitHubs Auto-Merge kann dirigent den Merge nicht auf den Code-Prüfer warten lassen)');
    }
  }
  const zm = tabelle(kopf.zweitmeinung);
  if (!zm || !Array.isArray(zm.pruefer)) throw fehlt('zweitmeinung.pruefer', '[zweitmeinung] pruefer = [{ name = "codex" }, { name = "agy", modell = "…" }]');
  for (const p of zm.pruefer as Record<string, unknown>[]) {
    if (tabelle(p) && 'name' in p) p.name = anbieterName(p.name);
    if (!tabelle(p) || !ANBIETER.includes(p.name as Anbieter)) {
      throw fehlt('zweitmeinung.pruefer', 'pruefer = [{ name = "codex" }, { name = "agy", modell = "…" }, { name = "claude", modell = "…" }, { name = "lokal", modell = "…", url = "…" }]');
    }
    const name = p.name as Anbieter;
    if (name === 'agy' && !text(p.modell)) {
      throw fehlt('zweitmeinung.pruefer', 'pruefer = [{ name = "codex" }, { name = "agy", modell = "…" }] (agy braucht modell)');
    }
    pruefeRollenFelder(p, name, `zweitmeinung.pruefer(${name})`, ['claude', 'agy', 'lokal'].includes(name));
    if (planerAnbieter === 'claude' && name === 'lokal' && text(p.api_key_env)) {
      throw new Error('WORKFLOW.md: zweitmeinung.pruefer(lokal) mit api_key_env darf nicht mit einem claude-Planer kombiniert werden (Key wäre in der Claude-Session sichtbar)');
    }
    const pModell = text(p.modell) ? String(p.modell) : undefined;
    const pUrl = name === 'lokal' ? normUrl(String(p.url)) : '';
    // Planer ≠ Prüfer: weder identischer Modellname noch identisches (Anbieter, Modell, URL)-Tupel.
    if (pModell && planerModell && pModell === planerModell) {
      throw new Error(`WORKFLOW.md: Prüfer ${p.name} nutzt das Plan-Modell ${pModell}; Planer und Prüfer müssen verschieden sein`);
    }
    if (name === planerAnbieter && (pModell ?? '') === (planerModell ?? '') && pUrl === planerUrl) {
      throw new Error(`WORKFLOW.md: Prüfer ${p.name} ist identisch zum Planer; Planer und Prüfer müssen verschieden sein`);
    }
  }
  const st = tabelle(kopf.staging);
  if (!st || typeof st.aktiv !== 'boolean') throw fehlt('staging.aktiv', '[staging] aktiv = false');
  if (st.aktiv) {
    const neu = (['workflow', 'umgebung'] as const).filter((k) => k in st);
    const alt = STAGING.filter((k) => k in st);
    if (neu.length + (alt.length ? 1 : 0) !== 1) throw new Error(kopf.sprache === 'en'
      ? 'WORKFLOW.md: [staging] aktiv = true needs exactly one target: workflow = "deploy.yml" (GitHub Actions) or umgebung = "Production" (Vercel and others that create GitHub deployments themselves); remove the other keys, or set aktiv = false (done with the merge)'
      : 'WORKFLOW.md: [staging] aktiv = true braucht genau ein Ziel: workflow = "deploy.yml" (GitHub Actions) oder umgebung = "Production" (Vercel und andere, die selbst GitHub-Deployments anlegen); die übrigen Schlüssel entfernen oder aktiv = false setzen (fertig mit dem Merge)');
    if (alt.length) for (const k of STAGING) if (!text(st[k])) throw fehlt(`staging.${k}`, `[staging] ${k} = "…" (nötig bei aktiv = true)`);
    if (neu[0] === 'workflow' && !istWorkflowDatei(st.workflow)) throw fehlt('staging.workflow', '[staging] workflow = "deploy.yml" (nur der Dateiname aus .github/workflows)');
    if (neu[0] === 'umgebung' && !istUmgebung(st.umgebung)) throw fehlt('staging.umgebung', '[staging] umgebung = "Production" (Name der GitHub-Umgebung, ohne Steuerzeichen)');
  }

  if ('limit' in kopf) {
    const lm = tabelle(kopf.limit);
    if (!lm) throw fehlt('limit', '[limit] drossel_ab = 0.80, stopp_ab = 0.92');
    const erlaubt = new Set(['aktiv', 'drossel_ab', 'drossel_parallel', 'stopp_ab', 'warnung_bremst', 'verfall_min']);
    for (const k of Object.keys(lm)) {
      if (!erlaubt.has(k)) throw new Error(`WORKFLOW.md: unbekannter Schlüssel limit.${k}`);
    }
    if ('aktiv' in lm && typeof lm.aktiv !== 'boolean') throw fehlt('limit.aktiv', '[limit] aktiv = true');
    if ('warnung_bremst' in lm && typeof lm.warnung_bremst !== 'boolean') throw fehlt('limit.warnung_bremst', '[limit] warnung_bremst = true');
    if ('drossel_ab' in lm && (typeof lm.drossel_ab !== 'number' || !Number.isFinite(lm.drossel_ab) || lm.drossel_ab <= 0 || lm.drossel_ab >= 1)) {
      throw fehlt('limit.drossel_ab', '[limit] drossel_ab = 0.80 (zwischen 0 und 1)');
    }
    if ('stopp_ab' in lm && (typeof lm.stopp_ab !== 'number' || !Number.isFinite(lm.stopp_ab) || lm.stopp_ab <= 0 || lm.stopp_ab > 1)) {
      throw fehlt('limit.stopp_ab', '[limit] stopp_ab = 0.92 (zwischen 0 und 1)');
    }
    if ('drossel_parallel' in lm && (typeof lm.drossel_parallel !== 'number' || !Number.isSafeInteger(lm.drossel_parallel) || lm.drossel_parallel < 1)) {
      throw fehlt('limit.drossel_parallel', '[limit] drossel_parallel = 1 (ganzzahlig >= 1)');
    }
    if ('verfall_min' in lm && (typeof lm.verfall_min !== 'number' || !Number.isFinite(lm.verfall_min) || lm.verfall_min <= 0)) {
      throw fehlt('limit.verfall_min', '[limit] verfall_min = 60 (> 0)');
    }
    const drosselAb = typeof lm.drossel_ab === 'number' ? lm.drossel_ab : 0.80;
    const stoppAb = typeof lm.stopp_ab === 'number' ? lm.stopp_ab : 0.92;
    if (lm.aktiv !== false && drosselAb >= stoppAb) {
      throw new Error(`WORKFLOW.md: limit.drossel_ab (${drosselAb}) muss kleiner als limit.stopp_ab (${stoppAb}) sein`);
    }
  }

  if ('benachrichtigung' in kopf) {
    const bn = tabelle(kopf.benachrichtigung);
    if (!bn) throw fehlt('benachrichtigung', '[benachrichtigung] desktop = true');
    const erlaubt = new Set(['webhook_url', 'webhook_format', 'webhook_token_env', 'desktop', 'mit_grund']);
    for (const k of Object.keys(bn)) {
      if (!erlaubt.has(k)) throw new Error(`WORKFLOW.md: unbekannter Schlüssel benachrichtigung.${k}`);
    }
    if ('desktop' in bn && typeof bn.desktop !== 'boolean') throw fehlt('benachrichtigung.desktop', '[benachrichtigung] desktop = false');
    if ('mit_grund' in bn && typeof bn.mit_grund !== 'boolean') throw fehlt('benachrichtigung.mit_grund', '[benachrichtigung] mit_grund = true');
    if ('webhook_format' in bn && !['json', 'ntfy', 'slack', 'discord'].includes(String(bn.webhook_format))) {
      throw fehlt('benachrichtigung.webhook_format', '[benachrichtigung] webhook_format = "json" | "ntfy" | "slack" | "discord"');
    }
    if ('webhook_url' in bn) {
      if (!text(bn.webhook_url)) throw fehlt('benachrichtigung.webhook_url', '[benachrichtigung] webhook_url = "https://ntfy.example.com/dirigent"');
      let u: URL;
      try { u = new URL(String(bn.webhook_url)); } catch {
        throw fehlt('benachrichtigung.webhook_url', '[benachrichtigung] webhook_url = "https://ntfy.example.com/dirigent"');
      }
      if (u.protocol !== 'http:' && u.protocol !== 'https:') {
        throw new Error('WORKFLOW.md: benachrichtigung.webhook_url muss http:// oder https:// sein');
      }
      if (u.username || u.password) {
        throw new Error('WORKFLOW.md: benachrichtigung.webhook_url darf keine eingebetteten Zugangsdaten enthalten');
      }
      const host = u.hostname.toLowerCase();
      const loopback = host === 'localhost' || host === '127.0.0.1' || host === '::1' || host === '[::1]';
      if (!loopback && u.protocol !== 'https:') {
        throw new Error('WORKFLOW.md: benachrichtigung.webhook_url außerhalb von localhost erfordert https://');
      }
    }
    if ('webhook_token_env' in bn) {
      if (!text(bn.webhook_token_env) || !/^[A-Z_][A-Z0-9_]*$/.test(String(bn.webhook_token_env))) {
        throw new Error('WORKFLOW.md: benachrichtigung.webhook_token_env muss ein Umgebungsvariablen-Name sein (z. B. DIRIGENT_WEBHOOK_TOKEN)');
      }
      const envName = String(bn.webhook_token_env);
      if (GESPERRTE_API_KEY_ENVS.has(envName)) {
        throw new Error(`WORKFLOW.md: benachrichtigung.webhook_token_env darf keinen geschützten System-Schlüssel (${envName}) referenzieren`);
      }
      const rollenKeys = new Set(rollenApiKeyEnvs(kopf as unknown as Parameters<typeof rollenApiKeyEnvs>[0]));
      if (rollenKeys.has(envName)) {
        throw new Error(`WORKFLOW.md: benachrichtigung.webhook_token_env (${envName}) kollidiert mit einer Rollen-api_key_env`);
      }
    }
  }

  if ('update' in kopf) {
    const up = tabelle(kopf.update);
    if (!up) throw fehlt('update', '[update] aktiv = true');
    const erlaubt = new Set(['aktiv', 'remote', 'zweig', 'pruef_intervall_min', 'auto_drain', 'selbstpruefung']);
    for (const k of Object.keys(up)) {
      if (!erlaubt.has(k)) throw new Error(`WORKFLOW.md: unbekannter Schlüssel update.${k}`);
    }
    if ('aktiv' in up && typeof up.aktiv !== 'boolean') throw fehlt('update.aktiv', '[update] aktiv = true');
    if ('auto_drain' in up && typeof up.auto_drain !== 'boolean') throw fehlt('update.auto_drain', '[update] auto_drain = false');
    if ('remote' in up && (!text(up.remote) || !/^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(String(up.remote)))) {
      throw fehlt('update.remote', '[update] remote = "origin" (darf nicht mit - beginnen)');
    }
    if ('zweig' in up) {
      const z = up.zweig;
      if (!text(z) || !/^[A-Za-z0-9][\w./-]*$/.test(String(z)) || String(z).includes('..') || String(z).includes('//') || String(z).endsWith('/') || String(z).endsWith('.') || String(z).endsWith('.lock')) {
        throw fehlt('update.zweig', '[update] zweig = "main"');
      }
    }
    if ('pruef_intervall_min' in up && (typeof up.pruef_intervall_min !== 'number' || !Number.isFinite(up.pruef_intervall_min) || up.pruef_intervall_min < 5)) {
      throw fehlt('update.pruef_intervall_min', '[update] pruef_intervall_min = 60 (>= 5)');
    }
    if ('selbstpruefung' in up) {
      const liste = up.selbstpruefung;
      if (!Array.isArray(liste) || !liste.length || !liste.every((v) => v === 'check' || v === 'doctor' || v === 'test') || new Set(liste).size !== liste.length) {
        throw fehlt('update.selbstpruefung', '[update] selbstpruefung = ["check", "doctor"]');
      }
    }
  }
}

const ZAHLEN = ['max_parallel', 'max_runden', 'max_fortsetzungen', 'max_nacharbeit', 'haenger_min', 'max_lauf_min', 'min_frei_gb', 'min_ram_gb', 'port'] as const;
const TEXTE = ['modell', 'modell_bau', 'repo', 'worktrees', 'aufbau'] as const;
const PLATZHALTER = ['ticket', 'titel', 'beschreibung', 'kommentare', 'ablage', 'freigaben', 'phase', 'auftrag'];
const TRENNER = '\n===FORTSETZUNG===\n';
const MUSTER = /\{\{(\w+)\}\}/g;

function vorlage(text: string, name: string) {
  for (const [, k] of text.matchAll(MUSTER)) if (!PLATZHALTER.includes(k)) throw new Error(`WORKFLOW.md: unbekannter Platzhalter {{${k}}} im ${name}`);
  return (v: Record<string, string>) => text.replace(MUSTER, (_, k: string) => v[k] ?? '');
}

export function pruefeWorkflowText(inhalt: string) {
  const m = /^---\n([\s\S]*?)\n---\n([\s\S]*)$/.exec(inhalt);
  if (!m) throw new Error('WORKFLOW.md: Kopf zwischen zwei Zeilen „---“ fehlt');
  const kopf = parse(m[1]) as Record<string, unknown>;
  // In WORKFLOW.md heißt der Schlüssel session_benutzer; der frühere Name als_benutzer gilt weiter und bleibt der Name des internen Feldes.
  if ('session_benutzer' in kopf) {
    if ('als_benutzer' in kopf && kopf.als_benutzer !== kopf.session_benutzer) throw new Error(kopf.sprache === 'en'
      ? 'WORKFLOW.md: session_benutzer and als_benutzer (former name of the same key) differ; keep only session_benutzer'
      : 'WORKFLOW.md: session_benutzer und als_benutzer (früherer Name desselben Schlüssels) sind verschieden; nur session_benutzer behalten');
    kopf.als_benutzer = kopf.session_benutzer;
    delete kopf.session_benutzer;
  }
  for (const k of ZAHLEN) if (typeof kopf[k] !== 'number') throw new Error(`WORKFLOW.md: ${k} fehlt oder ist keine Zahl`);
  // aufbau darf fehlen oder leer sein (= kein Aufbau); fehlend wird zu "" (Typ bleibt string). Bestehende Konfigurationen hatten es als Pflicht.
  if (kopf.aufbau === undefined) kopf.aufbau = '';
  for (const k of TEXTE) if (typeof kopf[k] !== 'string' || (!kopf[k] && k !== 'aufbau')) throw new Error(`WORKFLOW.md: ${k} fehlt oder ist kein Text`);
  for (const k of [...ZAHLEN, 'max_bau', 'min_ram_bau_gb', 'ram_high_bau_gb', 'kompakt_fenster', 'vorgaenger_max_min', 'staging_max_min']) {
    if (!(k in kopf)) continue;
    const n = kopf[k];
    if (typeof n !== 'number' || !Number.isFinite(n)) throw new Error(`WORKFLOW.md: ${k} ist keine Zahl`);
    if (n <= 0) throw new Error(`WORKFLOW.md: ${k} muss größer als 0 sein`);
    if (!k.endsWith('_gb') && !k.endsWith('_min') && !Number.isSafeInteger(n)) throw new Error(`WORKFLOW.md: ${k} muss ganzzahlig sein`);
    if (k === 'port' && n > 65535) throw new Error('WORKFLOW.md: port muss zwischen 1 und 65535 liegen');
  }
  for (const k of ['testdb', 'testdb_ab', 'testdb_schema', 'effort', 'effort_bau']) if (k in kopf && (typeof kopf[k] !== 'string' || !kopf[k])) throw new Error(`WORKFLOW.md: ${k} ist kein Text`);
  // Ohne Stoppbefehl blieben Container ohne Weg zum Stoppen liegen; testdb_ab gehört zu testdb.
  if ('testdb' in kopf && !('testdb_ab' in kopf)) throw new Error('WORKFLOW.md: testdb braucht testdb_ab (Stoppbefehl der Test-DB)');
  if ('testdb_schema' in kopf && !('testdb' in kopf)) throw new Error('WORKFLOW.md: testdb_schema braucht testdb (der Dienst startet die DB, testdb_schema lädt nur das Schema)');
  if ('mcp' in kopf) {
    let server: unknown;
    try { server = (JSON.parse(String(kopf.mcp)) as { mcpServers?: unknown }).mcpServers; } catch { /* unten */ }
    if (typeof kopf.mcp !== 'string' || !server || typeof server !== 'object') throw new Error('WORKFLOW.md: mcp ist kein JSON mit mcpServers');
  }
  neueSchluessel(kopf);
  const e = kopf as Einstellungen;
  const [rumpf, fort, rest] = m[2].split(TRENNER);
  if (fort === undefined || rest !== undefined) throw new Error('WORKFLOW.md: genau eine Zeile ===FORTSETZUNG=== erwartet');
  return { e, prompt: vorlage(rumpf, 'Prompt'), fortsetzung: vorlage(fort, 'Fortsetzungs-Prompt') };
}

export function ladeWorkflow(pfad: string) {
  const res = pruefeWorkflowText(readFileSync(pfad, 'utf8'));
  merkeTokenNamen(gesperrteWorkflowEnvs(res.e));
  return res;
}
