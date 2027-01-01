// Fasst beim Aktualisieren der KI-Programme (werkzeug-update.ts) deren Dateien an. Läuft als Besitzer der Programme: als Dienst-Benutzer oder,
// mit session_benutzer, als dieser aus der Code-Ablage. Ein Aufruf = ein Schritt; Ausgabe eine Zeile JSON, auch bei Fehlern ({"fehler", "code"}).
// Nur node:*-Importe. Alle Pfade liegen unter HOME; die Programme laufen mit knapper Umgebung, ohne Terminal und mit Frist.
import { spawn } from 'node:child_process';
import { accessSync, constants, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readlinkSync, realpathSync, renameSync, rmSync, statfsSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { basename, dirname, isAbsolute, join, sep } from 'node:path';
import { isDeepStrictEqual } from 'node:util';

export type WerkzeugName = 'claude' | 'codex' | 'agy';
// einstieg: was im PATH gefunden wird; ziel: alle Links aufgelöst; praefix: nur codex (npm --prefix).
export type Ort = { name: WerkzeugName; uid: number; heim: string; einstieg: string; ziel: string; praefix: string | null };
export type Fund = { ort: Ort; version: string; groesse: number; frei: number };
// Liegt neben der Installation. link: Ziel des Einstiegs (null = er ist die Datei selbst); reste: was Installer schon vorher liegen ließen.
export type Sicherung = { ort: Ort; version: string; ordner: string; link: string | null; reste: string[] };
export type FehlerCode = 'fehlt' | 'art' | 'npm' | 'ort' | 'einspielen' | 'version' | 'hook' | 'rueckweg' | 'fehler';

class Fehler extends Error {
  code: FehlerCode;
  constructor(code: FehlerCode, text: string) { super(text); this.code = code; }
}
const HEIM = realpathSync(process.env.HOME || '/nonexistent');
const KOPIE_S = 600, INSTALLER_S = 600, KURZ_S = 30, PROBE_S = 60;

// PATH ohne die Ordner des Dienstes: node (mit npm) dieses Prozesses, System, zuletzt ~/.local/bin.
const umgebung = (arbeit?: string): Record<string, string> => ({
  HOME: HEIM, PATH: [dirname(process.execPath), '/usr/local/bin', '/usr/bin', '/bin', join(HEIM, '.local/bin')].join(':'), LANG: process.env.LANG || 'C.UTF-8',
  ...(arbeit ? { TMPDIR: arbeit } : {}), ...(process.env.XDG_RUNTIME_DIR ? { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR } : {}),
});
// timeout beendet bei Frist die ganze Gruppe des Programms. stdout und alles (mit stderr, für das Journal): jeweils das Ende, höchstens max.
function lauf(programm: string, args: string[], s: number, o: { cwd?: string; env?: Record<string, string>; stdin?: string; max?: number } = {}) {
  return new Promise<{ code: number | null; stdout: string; aus: string }>((ok) => {
    const kind = spawn('/usr/bin/timeout', ['-s', 'KILL', String(s), programm, ...args], { cwd: o.cwd ?? '/', env: o.env ?? umgebung(), stdio: ['pipe', 'pipe', 'pipe'] });
    let stdout = '', aus = '';
    const ende = (t: string) => t.slice(-(o.max ?? 2000));
    kind.stdout.setEncoding('utf8').on('data', (t: string) => { stdout = ende(stdout + t); aus = ende(aus + t); });
    kind.stderr.setEncoding('utf8').on('data', (t: string) => { aus = ende(aus + t); });
    kind.stdin.on('error', () => {}); // EPIPE, wenn das Programm stdin nicht liest
    kind.stdin.end(o.stdin ?? '');
    kind.on('error', (err) => ok({ code: null, stdout, aus: err.message }));
    kind.on('close', (code) => ok({ code, stdout, aus }));
  });
}
const pflicht = async (programm: string, args: string[], s: number) => {
  const r = await lauf(programm, args, s);
  if (r.code !== 0) throw new Fehler('fehler', `${basename(programm)}: Exit ${r.code}: ${r.aus}`);
  return r.stdout;
};
const beschreibbar = (d: string) => { try { accessSync(d, constants.W_OK); return true; } catch { return false; } };
const unter = (p: string, ordner: string) => p.startsWith(ordner + sep) && !p.split(sep).includes('..');

// Ordner der Installation, das gesicherte Stück darin und die Ablage der Sicherungen daneben.
const basis = (o: Ort) => (o.name === 'claude' ? join(o.heim, '.local/share/claude') : o.name === 'codex' ? join(o.praefix!, 'lib') : dirname(o.einstieg));
const stueck = (o: Ort) => (o.name === 'claude' ? o.ziel : o.name === 'codex' ? join(o.praefix!, 'lib/node_modules/@openai/codex') : o.einstieg);
const ablage = (o: Ort) => join(basis(o), `.dirigent-sicherung-${o.name}`);
// Was Installer neben dem Programm liegen lassen (gemessen 01.01.2027): agy die alte Datei, npm nach einem Abbruch den
// alten Ordner neben dem Paket und den alten Link neben dem Einstieg.
function reste(o: Ort): string[] {
  const muster = o.name === 'agy' ? /^agy\..*\.old$/ : o.name === 'codex' ? /^\.codex-/ : null;
  return [...new Set([dirname(stueck(o)), dirname(o.einstieg)])].filter((d) => muster && existsSync(d)).flatMap((d) => readdirSync(d).filter((n) => muster!.test(n)).map((n) => join(d, n)));
}
const raeumeReste = (o: Ort, vorher: string[]) => { for (const p of reste(o)) if (!vorher.includes(p)) rmSync(p, { recursive: true, force: true }); };

// Erster Treffer im PATH; nur die drei bekannten Arten der Installation, alles andere bleibt Handarbeit.
function findeOrt(name: WerkzeugName): Ort {
  const treffer = (process.env.PATH ?? '').split(':').filter(isAbsolute).map((d) => join(d, name))
    .find((p) => { try { accessSync(p, constants.X_OK); return statSync(p).isFile(); } catch { return false; } });
  if (!treffer) throw new Fehler('fehlt', `${name} nicht im PATH`);
  const einstieg = join(realpathSync(dirname(treffer)), name);
  const ziel = realpathSync(einstieg);
  const link = lstatSync(einstieg).isSymbolicLink();
  const praefix = name === 'codex' ? /^(.+)\/lib\/node_modules\/@openai\/codex\//.exec(ziel)?.[1] ?? null : null;
  const ort: Ort = { name, uid: process.getuid!(), heim: HEIM, einstieg, ziel, praefix };
  const bekannt = name === 'claude' ? link && einstieg === join(HEIM, '.local/bin/claude') && dirname(ziel) === join(HEIM, '.local/share/claude/versions')
    : name === 'codex' ? link && !!praefix && unter(praefix, HEIM) && einstieg === join(praefix, 'bin/codex')
      : !link && unter(ziel, HEIM);
  if (!bekannt || ![dirname(einstieg), basis(ort), dirname(stueck(ort))].every(beschreibbar)) throw new Fehler('art', `${name}: Art der Installation nicht erkannt (${ziel})`);
  if (name === 'codex' && !existsSync(npm)) throw new Fehler('npm', 'npm fehlt neben node');
  return ort;
}
const npm = join(dirname(process.execPath), 'npm');
async function versionVon(o: Ort): Promise<string> {
  const r = await lauf(o.einstieg, ['--version'], KURZ_S);
  const v = r.code === 0 ? /\d+\.\d+\.\d+/.exec(r.stdout.trim().split('\n')[0])?.[0] : undefined;
  if (!v) throw new Fehler('version', `${o.name} --version: Exit ${r.code}: ${r.aus}`);
  return v;
}
async function finde(name: WerkzeugName): Promise<Fund> {
  const ort = findeOrt(name);
  const platz = statfsSync(basis(ort));
  return { ort, version: await versionVon(ort), groesse: Number((await pflicht('/usr/bin/du', ['-sb', stueck(ort)], KURZ_S)).split('\t')[0]), frei: platz.bavail * platz.bsize };
}
// Direkt vor dem Ändern neu aufgelöst: nur die beim Klick gefundene Installation wird angefasst.
function pruefeOrt(ort: Ort) {
  if (!isDeepStrictEqual(findeOrt(ort.name), ort)) throw new Fehler('ort', `${ort.name}: Installation hat sich seit dem Auftrag geändert`);
}
// Sicherung und Programm müssen auch einen Stromausfall überstehen: erst auf der Platte, dann meldet der Schritt Erfolg (danach löscht der Dienst).
const aufPlatte = (o: Ort, ...auch: string[]) => pflicht('/usr/bin/sync', ['-f', dirname(stueck(o)), dirname(o.einstieg), ...auch], KOPIE_S);
const kopiere = (von: string, nach: string) => pflicht('/usr/bin/cp', ['-a', '--reflink=auto', '--', von, nach], KOPIE_S);

async function sichere(ort: Ort, behalte: string[]): Promise<Sicherung> {
  pruefeOrt(ort);
  const a = ablage(ort);
  mkdirSync(a, { recursive: true, mode: 0o700 });
  raeumeAblage(ort, behalte); // Halbes aus einem früheren Abbruch
  const ordner = mkdtempSync(join(a, 'stand-'));
  const version = await versionVon(ort);
  await kopiere(stueck(ort), join(ordner, 'programm'));
  await aufPlatte(ort, ordner);
  return { ort, version, ordner, link: lstatSync(ort.einstieg).isSymbolicLink() ? readlinkSync(ort.einstieg) : null, reste: reste(ort) };
}
function raeumeAblage(ort: Ort, behalte: string[]) {
  const a = ablage(ort);
  if (existsSync(a)) for (const n of readdirSync(a)) if (!behalte.includes(join(a, n))) rmSync(join(a, n), { recursive: true, force: true });
}
// Frischer Arbeitsordner in der Ablage, nicht unter /tmp oder ~/.cache: Dort könnten Sessions etwas hinlegen.
async function mitArbeit<T>(ort: Ort, f: (arbeit: string) => Promise<T>): Promise<T> {
  mkdirSync(ablage(ort), { recursive: true, mode: 0o700 });
  const arbeit = mkdtempSync(join(ablage(ort), 'arbeit-'));
  try { return await f(arbeit); } finally { rmSync(arbeit, { recursive: true, force: true }); }
}

async function spiele(ort: Ort, version: string) {
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw new Fehler('einspielen', 'Version ungültig');
  return mitArbeit(ort, async (arbeit) => {
    for (const d of ['leer', 'tmp']) mkdirSync(join(arbeit, d));
    writeFileSync(join(arbeit, 'npmrc'), '');
    // Eigener npm-Cache: ~/.npm dürfen Sessions beschreiben.
    const [programm, ...args] = {
      claude: [ort.einstieg, 'install', version],
      codex: [npm, 'install', '-g', '--prefix', ort.praefix ?? '', '--registry=https://registry.npmjs.org/', '--userconfig', '/dev/null', '--globalconfig', join(arbeit, 'npmrc'),
        '--cache', join(arbeit, 'cache'), '--no-audit', '--no-fund', `@openai/codex@${version}`],
      agy: [ort.einstieg, 'update'], // kennt keine bestimmte Version
    }[ort.name];
    pruefeOrt(ort);
    const r = await lauf(programm, args, INSTALLER_S, { cwd: join(arbeit, 'leer'), env: umgebung(join(arbeit, 'tmp')) });
    if (r.code !== 0) throw new Fehler('einspielen', `Exit ${r.code}: ${r.aus}`);
    await aufPlatte(ort);
    return { ausgabe: r.aus };
  });
}

// Stellt Programm und Einstieg aus der Sicherung her, ohne Netz. Darf nach einem Abbruch beliebig oft neu laufen: Die Sicherung wird nur gelesen.
async function zurueck(s: Sicherung) {
  const o = s.ort;
  const ziel = stueck(o), neu = join(dirname(ziel), `.dirigent-neu-${o.name}`);
  if (o.heim !== HEIM || ![ziel, o.einstieg].every((p) => unter(p, HEIM)) || dirname(s.ordner) !== ablage(o)) throw new Fehler('rueckweg', 'Pfade der Sicherung passen nicht');
  if (!existsSync(join(s.ordner, 'programm'))) throw new Fehler('rueckweg', `Sicherung fehlt: ${s.ordner}`);
  rmSync(neu, { recursive: true, force: true });
  mkdirSync(dirname(ziel), { recursive: true });
  await kopiere(join(s.ordner, 'programm'), neu);
  if (o.name === 'codex') rmSync(ziel, { recursive: true, force: true }); // rename ersetzt keinen vollen Ordner
  renameSync(neu, ziel);
  if (s.link !== null) {
    const link = join(dirname(o.einstieg), `.dirigent-neu-${o.name}`);
    rmSync(link, { force: true });
    mkdirSync(dirname(o.einstieg), { recursive: true });
    symlinkSync(s.link, link);
    renameSync(link, o.einstieg);
  }
  await aufPlatte(o);
  raeumeReste(o, s.reste);
  return {};
}

// Derselbe Einstieg wie beim Auftrag, nicht der nächste Treffer im PATH.
async function pruefe(ort: Ort, probe: boolean) {
  const jetzt = findeOrt(ort.name);
  if (jetzt.einstieg !== ort.einstieg || jetzt.praefix !== ort.praefix) throw new Fehler('ort', `${ort.name}: nach dem Einspielen an anderem Ort`);
  const version = await versionVon(jetzt);
  if (probe) await mitArbeit(ort, (arbeit) => hookProbe(ort.einstieg, arbeit));
  return { ort: jetzt, version };
}

// Hält dieses Claude einen Werkzeugaufruf am Hook an? Ohne Anmeldung und Kontingent: Ein nachgebauter API-Server auf 127.0.0.1 verlangt einen
// Befehl. Ohne Hook muss er laufen (sonst bestünde auch ein Claude, das gar nichts mehr aufruft); sperrt der Hook, stürzt er ab oder fehlt er,
// darf er nicht laufen, und Claude muss das Ergebnis zurückmelden. Hook-Eintrag wie in lauf.ts.
async function hookProbe(programm: string, arbeit: string) {
  let befehl = '', gemeldet = false;
  const server = createServer((req, res) => {
    let roh = '';
    req.setEncoding('utf8').on('data', (t: string) => { roh += t; }).on('end', () => {
      let b: { model?: string; stream?: boolean; tools?: { name: string }[]; messages?: { content: unknown }[] } = {};
      try { b = JSON.parse(roh); } catch {}
      const json = (x: unknown) => void res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(x));
      if (!req.url!.startsWith('/v1/messages') || req.url!.includes('count_tokens')) return json({ input_tokens: 1 });
      const ergebnis = (b.messages ?? []).some((m) => Array.isArray(m.content) && m.content.some((c: { type?: string }) => c.type === 'tool_result'));
      gemeldet ||= ergebnis;
      const ruf = !ergebnis && (b.tools ?? []).some((t) => t.name === 'Bash');
      const input = { command: befehl, description: 'probe' };
      const grund = ruf ? 'tool_use' : 'end_turn';
      const msg = { id: 'msg_probe', type: 'message', role: 'assistant', model: b.model, content: [] as unknown[], stop_reason: null as string | null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
      if (!b.stream) return json({ ...msg, stop_reason: grund, content: [ruf ? { type: 'tool_use', id: 'toolu_probe', name: 'Bash', input } : { type: 'text', text: 'fertig' }] });
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const e of [
        { type: 'message_start', message: msg },
        { type: 'content_block_start', index: 0, content_block: ruf ? { type: 'tool_use', id: 'toolu_probe', name: 'Bash', input: {} } : { type: 'text', text: '' } },
        { type: 'content_block_delta', index: 0, delta: ruf ? { type: 'input_json_delta', partial_json: JSON.stringify(input) } : { type: 'text_delta', text: 'fertig' } },
        { type: 'content_block_stop', index: 0 },
        { type: 'message_delta', delta: { stop_reason: grund, stop_sequence: null }, usage: { output_tokens: 1 } },
        { type: 'message_stop' },
      ]) res.write(`event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`);
      res.end();
    });
  });
  await new Promise<void>((ok, nein) => { server.once('error', nein); server.listen(0, '127.0.0.1', ok); });
  const { port } = server.address() as AddressInfo;
  try {
    for (const [fall, hook, soll] of [['ohne Hook', null, true], ['Hook sperrt', "sh -c 'exit 2'", false], ['Hook stürzt ab', "sh -c 'exit 1'", false], ['Hook fehlt', '/gibt/es/nicht', false]] as const) {
      const o = mkdtempSync(join(arbeit, 'probe-'));
      for (const d of ['heim', 'ort', 'tmp']) mkdirSync(join(o, d));
      befehl = `touch '${join(o, 'marke')}'`;
      gemeldet = false;
      writeFileSync(join(o, 'settings.json'), JSON.stringify({ disableAllHooks: false, hooks: hook ? { PreToolUse: [{ matcher: 'Edit|Write|MultiEdit|NotebookEdit|Bash', hooks: [{ type: 'command', timeout: 20, onFailure: 'block', command: hook }] }] } : {} }));
      const r = await lauf(programm, ['-p', '--output-format', 'stream-json', '--verbose', '--model', 'sonnet', '--max-turns', '3', '--allowedTools', 'Bash', '--strict-mcp-config', '--settings', join(o, 'settings.json')], PROBE_S, {
        cwd: join(o, 'ort'), stdin: 'Probe',
        env: { HOME: join(o, 'heim'), PATH: '/usr/bin:/bin', LANG: 'C.UTF-8', TMPDIR: join(o, 'tmp'), ANTHROPIC_BASE_URL: `http://127.0.0.1:${port}`, ANTHROPIC_API_KEY: 'probe', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', DISABLE_AUTOUPDATER: '1' },
      });
      const lief = existsSync(join(o, 'marke'));
      if (!gemeldet || lief !== soll) throw new Fehler('hook', `Hook-Probe „${fall}“: Befehl ${lief ? 'gelaufen' : 'nicht gelaufen'}, ${gemeldet ? '' : 'kein '}Ergebnis gemeldet, Exit ${r.code}: ${r.aus.slice(-500)}`);
    }
  } finally {
    server.closeAllConnections();
    server.close();
  }
}

type Daten = { name: WerkzeugName; ort: Ort; version: string; behalte: string[]; sicherung: Sicherung; reste: string[]; probe: boolean };
const SCHRITTE: Record<string, (d: Daten) => unknown> = {
  finde: (d) => finde(d.name),
  changelog: async (d) => ({ text: (await lauf(d.name, ['changelog'], KURZ_S, { env: { ...umgebung(), PATH: process.env.PATH ?? '' }, max: 4 * 1024 * 1024 })).stdout }),
  sichere: (d) => sichere(d.ort, d.behalte),
  spiele: (d) => spiele(d.ort, d.version),
  zurueck: (d) => zurueck(d.sicherung),
  pruefe: (d) => pruefe(d.ort, d.probe),
  raeume: (d) => { raeumeAblage(d.ort, d.behalte); raeumeReste(d.ort, d.reste); return {}; },
};
export type Schritt = 'finde' | 'changelog' | 'sichere' | 'spiele' | 'zurueck' | 'pruefe' | 'raeume';

// systemctl stop schickt SIGTERM an alle Prozesse des Dienstes: Der laufende Schritt endet trotzdem geordnet und meldet sein Ergebnis.
for (const s of ['SIGTERM', 'SIGINT'] as const) process.on(s, () => {});
try {
  const schritt = SCHRITTE[process.argv[2] ?? ''];
  if (!schritt) throw new Fehler('fehler', `unbekannter Schritt ${process.argv[2]}`);
  process.stdout.write(`${JSON.stringify(await schritt(JSON.parse(process.argv[3] ?? '{}')))}\n`);
} catch (err) {
  process.stdout.write(`${JSON.stringify({ fehler: (err as Error).message, code: err instanceof Fehler ? err.code : 'fehler' })}\n`);
}
