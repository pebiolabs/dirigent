// Staging-Wache der Bauformen [staging] workflow und umgebung: Läufe und Deployments in einer Form, die Grün-Regel und die wählbaren Ziele.
// Die Entscheidungen (Nacharbeit, Halt, Frist) stehen in dirigent.ts (wacheDeploy); die Bauform mit den vier Namen nutzt nichts von hier.
import { istUmgebung, istWorkflowDatei, type Einstellungen } from './config.ts';
import { befehl } from './prozess.ts';

type Gh = (args: string[]) => string | Promise<string>;
// ende null = läuft noch (auch: Ende nicht lesbar). stand: Status von GitHub, nur zur Anzeige. actions: das Deployment zeigt auf einen Actions-Lauf.
export type Eintrag = { id: string; sha: string; start: number; ende: number | null; ergebnis: 'gruen' | 'rot' | 'sonst'; stand: string; dispatch: boolean; actions: boolean; url: string };

const zeit = (s?: string | null) => { const n = Date.parse(s ?? ''); return Number.isFinite(n) ? n : null; };
// Adressen aus der GitHub-API sind fremde Daten und gehen in Kommentare und Aufträge: nur schlichte https-Links.
const link = (...us: (string | null | undefined)[]) => us.find((u) => u && u.length <= 300 && /^https:\/\/[\w.-]+(?::\d+)?(?:\/[^\s<>"'`|\\]*)?$/.test(u)) ?? '';
const neuesteZuerst = (l: Eintrag[]) => l.sort((a, b) => b.start - a.start);

// ponytail: die 100 jüngsten Läufe (eine Seite der API). Ein älterer, neu gestarteter Lauf steht nicht darin (Referenz „Grenzen“).
export const laufArgs = (workflow: string, basis: string) => ['run', 'list', '--workflow', workflow, '--branch', basis, '--limit', '100', '--json', 'databaseId,headSha,event,status,conclusion,startedAt,updatedAt,url'];
type Lauf = { databaseId: number | string; headSha: string; event: string; status: string; conclusion: string; startedAt: string; updatedAt: string; url: string };
export const laufEintraege = (json: string): Eintrag[] => neuesteZuerst((JSON.parse(json) as Lauf[]).filter((r) => r.conclusion !== 'skipped').map((r) => ({
  id: String(r.databaseId), sha: r.headSha, start: zeit(r.startedAt) ?? 0, ende: r.status === 'completed' ? zeit(r.updatedAt) : null,
  ergebnis: r.conclusion === 'success' ? 'gruen' : r.conclusion === 'failure' ? 'rot' : 'sonst', stand: r.conclusion || r.status, dispatch: r.event === 'workflow_dispatch', actions: false, url: link(r.url),
})));

// {owner}/{repo} setzt gh aus dem Repo des Arbeitsordners ein, wie bei `gh run list`. Der Name der Umgebung geht nur als Variable an GraphQL (-f: immer Text).
const GRAPHQL = ['api', '--hostname', 'github.com', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}'];
export const deploymentArgs = (umgebung: string) => [...GRAPHQL, '-f', `umgebung=${umgebung}`, '-f', 'query=query($owner:String!,$name:String!,$umgebung:String!){repository(owner:$owner,name:$name){deployments(first:100,environments:[$umgebung],orderBy:{field:CREATED_AT,direction:DESC}){nodes{databaseId commitOid createdAt latestStatus{state createdAt logUrl environmentUrl}}}}}'];
type Deployment = { databaseId: number; commitOid: string; createdAt: string; latestStatus: { state: string; createdAt: string; logUrl?: string | null; environmentUrl?: string | null } | null };
const FERTIG = ['SUCCESS', 'FAILURE', 'ERROR'];
export const deploymentEintraege = (json: string): Eintrag[] => neuesteZuerst((JSON.parse(json).data.repository.deployments.nodes as Deployment[]).filter((d) => d.latestStatus?.state !== 'INACTIVE').map((d) => {
  const s = d.latestStatus;
  return {
    id: String(d.databaseId), sha: d.commitOid, start: zeit(d.createdAt) ?? 0, ende: s && FERTIG.includes(s.state) ? zeit(s.createdAt) : null,
    ergebnis: s?.state === 'SUCCESS' ? 'gruen' : s?.state === 'FAILURE' || s?.state === 'ERROR' ? 'rot' : 'sonst', stand: (s?.state ?? 'pending').toLowerCase(), dispatch: false,
    actions: /\/actions\/runs\/\d/.test(s?.logUrl ?? ''), url: link(s?.logUrl, s?.environmentUrl),
  };
}));

// Die Grün-Regel, für beide Quellen gleich: ein erfolgreicher Eintrag mit dem Merge (kein Hand-Dispatch), den kein anderer stört. Es stört, was den
// Merge nicht enthält oder von Hand kam und noch läuft oder nicht vor ihm endete, egal mit welchem Ergebnis: dann ist unbekannt, was deployt ist.
// Gleiche Sekunde zählt als „danach“.
export const gruenerEintrag = (liste: Eintrag[], enthaelt: (sha: string) => boolean): Eintrag | undefined => {
  const mit = (x: Eintrag) => !x.dispatch && enthaelt(x.sha);
  return liste.find((r) => r.ergebnis === 'gruen' && r.ende !== null && mit(r) && !liste.some((x) => !mit(x) && (x.ende === null || x.ende >= r.ende!)));
};

// Was nach dem Merge gelten kann, als ein Wert (Antwort-Datei, Einstellungen, Oberfläche): fertig, workflow:<datei>, umgebung:<name>.
export type NachMerge = { workflow: string } | { umgebung: string } | null;
export function nachMergeAus(wert: unknown): NachMerge | undefined {
  if (wert === 'fertig') return null;
  const m = typeof wert === 'string' ? /^(workflow|umgebung):([^]+)$/.exec(wert) : null;
  if (m?.[1] === 'workflow' && istWorkflowDatei(m[2])) return { workflow: m[2] };
  if (m?.[1] === 'umgebung' && istUmgebung(m[2])) return { umgebung: m[2] };
  return undefined;
}
export const nachMergeVon = ({ staging: s }: Pick<Einstellungen, 'staging'>) => (!s.aktiv ? 'fertig' : s.workflow !== undefined ? `workflow:${s.workflow}` : s.umgebung !== undefined ? `umgebung:${s.umgebung}` : 'alt');

// Die Ziele im Repo, eine Quelle für init, Einstellungen und doctor. actions: true = GitHub Actions füllt die Umgebung (dort ist der Workflow das
// richtige Ziel), null = noch kein abgeschlossenes Deployment. Jeder gh-Fehler wirft: nie eine leere Liste statt eines Fehlers.
export type DeployZiele = { workflows: string[]; umgebungen: { name: string; actions: boolean | null }[] };
export const ghIn = (repo: string): Gh => (args) => befehl('gh', args, repo, 15_000, undefined, { GH_PROMPT_DISABLED: '1' });
export async function deployZiele(gh: Gh): Promise<DeployZiele & { vorschlag: string | null }> {
  const zeilen = async (args: string[]) => (await gh(args)).split('\n').filter(Boolean).map((z) => JSON.parse(z));
  const pfade: string[] = await zeilen(['api', '--hostname', 'github.com', '--paginate', 'repos/{owner}/{repo}/actions/workflows?per_page=100', '--jq', '.workflows[] | select(.state == "active") | .path | @json']);
  const umgebungen: [string, boolean, string | null][] = await zeilen([...GRAPHQL, '--paginate', '-f', 'query=query($owner:String!,$name:String!,$endCursor:String){repository(owner:$owner,name:$name){environments(first:100,after:$endCursor){nodes{name latestCompletedDeployment{latestStatus{logUrl}}} pageInfo{hasNextPage endCursor}}}}',
    '--jq', '.data.repository.environments.nodes[] | [.name, .latestCompletedDeployment != null, .latestCompletedDeployment.latestStatus.logUrl] | @json']);
  const ziele: DeployZiele = {
    workflows: pfade.filter((p) => p.startsWith('.github/workflows/')).map((p) => p.slice('.github/workflows/'.length)).filter(istWorkflowDatei).sort(),
    umgebungen: umgebungen.filter(([name]) => istUmgebung(name)).map(([name, da, log]) => ({ name, actions: da ? /\/actions\/runs\/\d/.test(log ?? '') : null })),
  };
  return { ...ziele, vorschlag: zielVorschlag(ziele) };
}
// Passend für einen Vorschlag: Workflows mit deploy, release oder publish im Namen und Umgebungen, die ein anderer Dienst (etwa Vercel) füllt.
export const passendeZiele = (z: DeployZiele) => [...z.workflows.filter((w) => /deploy|release|publish/i.test(w)).map((w) => `workflow:${w}`), ...z.umgebungen.filter((u) => u.actions === false).map((u) => `umgebung:${u.name}`)];
// Genau ein passendes Ziel ist der Vorschlag (init und Status-Seite). Preview steht zur Wahl, zählt hier aber nicht: Vercel legt es neben
// Production fast immer an.
export const zielVorschlag = (z: DeployZiele): string | null => {
  const klar = passendeZiele(z).filter((x) => !/^umgebung:preview\b/i.test(x));
  return klar.length === 1 ? klar[0] : null;
};
