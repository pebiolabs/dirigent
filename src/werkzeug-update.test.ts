// Werkzeug-Update mit nachgebauten Programmen in einem Wegwerf-HOME; der Helfer läuft echt als eigener Prozess. Nur npm ist ersetzt: Es gehört
// zum node dieses Rechners.
import { test, type TestContext } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { chmodSync, existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, readlinkSync, realpathSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { pruefeWorkflowText, type Einstellungen } from './config.ts';
import { belegteScopes } from './dirigent.ts';
import { APP_JS } from './oberflaeche.ts';
import { httpHandler } from './status.ts';
import type { Sicherung } from './werkzeug-helfer.ts';
import { abschnitte, helferAlsA, HelferFehler, werkzeugUpdate, type HelferRuf, type WerkzeugUpdateDeps } from './werkzeug-update.ts';
import { bewerte } from './werkzeuge.ts';
import { WORKFLOW } from '../test/konfig.ts';

const HELFER = fileURLToPath(new URL('./werkzeug-helfer.ts', import.meta.url));
// Nachgebautes claude: installiert sich selbst, und mit -p ruft es den nachgebauten API-Server der Hook-Probe. $HOME/verhalten steuert, was die
// neue Version falsch macht.
const claudeText = (version: string, art = 'gut') => `#!${process.execPath}
const V = '${version}', ART = '${art}';
const fs = require('node:fs'), { spawnSync } = require('node:child_process'), a = process.argv.slice(2);
const wie = (() => { try { return fs.readFileSync(process.env.HOME + '/verhalten', 'utf8'); } catch { return 'gut'; } })();
if (a[0] === '--version') console.log(V + ' (Claude Code)');
else if (a[0] === 'install') {
  const link = process.env.HOME + '/.local/bin/claude', neu = process.env.HOME + '/.local/share/claude/versions/' + a[1];
  if (wie === 'absturz') { fs.rmSync(link); process.exit(1); }
  const text = fs.readFileSync(__filename, 'utf8').replace(/const V = '[^']*', ART = '[^']*'/, "const V = '" + (wie === 'falsche-version' ? '9.9.9' : a[1]) + "', ART = '" + wie + "'");
  fs.writeFileSync(neu, text, { mode: 0o755 });
  fs.rmSync(link); fs.symlinkSync(neu, link);
} else if (a[0] === '-p') (async () => {
  const { hooks } = JSON.parse(fs.readFileSync(a[a.indexOf('--settings') + 1], 'utf8'));
  const frage = async (content) => (await fetch(process.env.ANTHROPIC_BASE_URL + '/v1/messages', { method: 'POST', body: JSON.stringify({ model: 'x', tools: ART === 'ohne-werkzeuge' ? [] : [{ name: 'Bash' }], messages: [{ role: 'user', content }] }) })).json();
  const ruf = (await frage('Probe')).content[0];
  if (ruf.type !== 'tool_use') return;
  const exit = (hooks.PreToolUse ?? []).flatMap((h) => h.hooks).map((h) => spawnSync('sh', ['-c', h.command]).status);
  if (!exit.some((c) => c === 2 || (c !== 0 && ART !== 'hook-durchlaessig'))) spawnSync('sh', ['-c', ruf.input.command]);
  await frage([{ type: 'tool_result', tool_use_id: ruf.id, content: 'x' }]);
})();
`;
const agyText = (version: string) => `#!/bin/sh
case "$1" in
  --version) echo ${version};;
  changelog) printf '1.6.7:\\n· neu\\n1.6.4:\\n· alt\\n';;
  update) mv "$0" "$0.17988.old"; sed 's/echo ${version}/echo 1.6.7/' "$0.17988.old" > "$0.neu"; chmod 755 "$0.neu"; mv "$0.neu" "$0";;
esac
`;
const codexText = (version: string) => `#!/bin/sh\necho codex-cli ${version}\n`;

const schreibe = (p: string, text: string) => { mkdirSync(dirname(p), { recursive: true }); writeFileSync(p, text); chmodSync(p, 0o755); };
function codexDa(heim: string, version: string) {
  schreibe(join(heim, '.local/lib/node_modules/@openai/codex/bin/codex.js'), codexText(version));
  rmSync(join(heim, '.local/bin/codex'), { force: true });
  symlinkSync('../lib/node_modules/@openai/codex/bin/codex.js', join(heim, '.local/bin/codex'));
}
type Welt = ReturnType<typeof welt>;
function welt(t: TestContext) {
  const heim = realpathSync(mkdtempSync('/var/tmp/dirigent-wz-'));
  t.after(() => rmSync(heim, { recursive: true, force: true }));
  const bin = join(heim, '.local/bin');
  mkdirSync(bin, { recursive: true });
  schreibe(join(heim, '.local/share/claude/versions/2.1.355'), claudeText('2.1.355'));
  symlinkSync(join(heim, '.local/share/claude/versions/2.1.355'), join(bin, 'claude'));
  schreibe(join(bin, 'agy'), agyText('1.6.4'));
  codexDa(heim, '0.178.0');
  const w = {
    heim, bin, pfad: bin, datei: join(heim, 'zustand', 'werkzeug-update.json'), drain: 0, log: [] as string[], scopes: [] as string[] | null, andere: false,
    anmeldung: (_n: string) => ['bereit'], rufe: [] as string[], latest: { claude: '2.1.358', codex: '0.180.0' } as Record<string, string>,
    statt: {} as Record<string, (daten: any, echt: () => Promise<any>) => Promise<any>>, // „spiele codex“ → Ersatz
    version: (name: string) => /\d+\.\d+\.\d+/.exec(execFileSync(join(bin, name), ['--version'], { encoding: 'utf8' }))?.[0],
    stand: () => JSON.parse(readFileSync(w.datei, 'utf8')),
    sicherungen: (name: string) => { const d = join(heim, name === 'claude' ? '.local/share/claude' : name === 'codex' ? '.local/lib' : '.local/bin', `.dirigent-sicherung-${name}`); return existsSync(d) ? readdirSync(d) : []; },
  };
  w.statt['spiele codex'] = async ({ version }) => { codexDa(heim, version); return { ausgabe: '' }; };
  return w;
}
const e = { ...pruefeWorkflowText(WORKFLOW).e, min_frei_gb: 0 } as Einstellungen;
// Ein Dienststart: neue Instanz über derselben Zustandsdatei, mit gelesenen Versionen und gelaufener Suche.
async function dienst(w: Welt, extra: Partial<WerkzeugUpdateDeps> = {}) {
  const helfer: HelferRuf = async (_e, schritt, daten: any) => {
    const name = daten.name ?? daten.ort?.name ?? daten.sicherung?.ort.name;
    w.rufe.push(`${schritt} ${name}`);
    const echt = async () => {
      const r = JSON.parse(execFileSync(process.execPath, [HELFER, schritt, JSON.stringify(daten)], { encoding: 'utf8', env: { HOME: w.heim, PATH: `${w.pfad}:/usr/bin:/bin` } }));
      if (r.fehler !== undefined) throw new HelferFehler(r.code, r.fehler);
      return r;
    };
    return (w.statt[`${schritt} ${name}`] ?? ((_d, f) => f()))(daten, echt);
  };
  const versionen = ['claude', 'codex', 'agy'].map((n) => { try { return bewerte(n, w.version(n) ?? ''); } catch { return bewerte(n, ''); } });
  const wz = werkzeugUpdate({
    konfig: () => e, datei: w.datei, werkzeuge: () => versionen, andereLaeuft: () => w.andere, drain: () => { w.drain++; }, hebeDrainAuf: () => { w.drain = 0; },
    anmeldung: async (n) => w.anmeldung(n), scopes: async () => w.scopes, log: (s) => { w.log.push(s); }, helfer,
    hole: (async (url: string) => new Response(url.includes('claude.ai') ? `${w.latest.claude}\n` : JSON.stringify({ version: w.latest.codex }))) as typeof fetch, ...extra,
  });
  await wz.stelleWiederHer();
  await wz.suche();
  return wz;
}
const ja = () => true;
const spieleEin = async (wz: Awaited<ReturnType<typeof dienst>>, ...programme: [string, string][]) => {
  await wz.aktualisieren({ programme: programme.map(([name, version]) => ({ name, version })) });
  return wz.einspielen(ja);
};
const fehler = (status: number) => (err: any) => { assert.equal(err.status, status, err.message); return true; };

test('Update, Prüfung und Zurück: alle drei in einem Auftrag; Sicherung bleibt genau eine, nach „Zurück“ keine; Reste von agy weg', async (t) => {
  const w = welt(t);
  writeFileSync(join(w.bin, 'agy.1.old'), 'von früher');
  const wz = await dienst(w);
  assert.deepEqual(['claude', 'codex', 'agy', 'git'].map(wz.neueste), ['2.1.358', '0.180.0', '1.6.7', null]);
  const vorher = await wz.lesen();
  assert.deepEqual(vorher.programme.map((p) => [p.name, p.version, p.neuer, p.hindernis, p.vorige]), [['claude', '2.1.355', true, null, null], ['codex', '0.178.0', true, null, null], ['agy', '1.6.4', true, null, null]]);
  assert.equal(await spieleEin(wz, ['claude', '2.1.358'], ['codex', '0.180.0'], ['agy', '1.6.7']), true);
  assert.deepEqual(['claude', 'codex', 'agy'].map(w.version), ['2.1.358', '0.180.0', '1.6.7']);
  assert.ok(w.rufe.includes('pruefe claude') && w.stand().offen === null);
  assert.deepEqual(readdirSync(w.bin).filter((n) => n.endsWith('.old')), ['agy.1.old']);
  for (const n of ['claude', 'codex', 'agy']) assert.equal(w.sicherungen(n).length, 1, n);

  const neu = await dienst(w);
  const s = await neu.lesen();
  assert.deepEqual(s.programme.map((p) => [p.vorige, p.ergebnis?.art, p.neuer]), [['2.1.355', 'aktualisiert', false], ['0.178.0', 'aktualisiert', false], ['1.6.4', 'aktualisiert', false]]);
  // Zurück braucht kein Netz und keinen Installer.
  w.rufe.length = 0;
  assert.equal(await spieleEin(neu, ['claude', '2.1.355'], ['codex', '0.178.0'], ['agy', '1.6.4']), true);
  assert.deepEqual(['claude', 'codex', 'agy'].map(w.version), ['2.1.355', '0.178.0', '1.6.4']);
  assert.ok(!w.rufe.some((r) => r.startsWith('spiele')));
  for (const n of ['claude', 'codex', 'agy']) assert.equal(w.sicherungen(n).length, 0, n);
  assert.deepEqual([w.stand().vorige, w.stand().ergebnisse.claude.art], [{}, 'zurueck']);
});

test('Scheitert Einspielen oder Prüfung, läuft wieder die alte Version: Absturz, falsche Version, durchlässiger Hook, kein Werkzeugaufruf, Anmeldung weg', async (t) => {
  for (const [verhalten, grund] of [['absturz', 'einspielen'], ['falsche-version', 'version'], ['hook-durchlaessig', 'hook'], ['ohne-werkzeuge', 'hook'], ['anmeldung', 'anmeldung']]) {
    const w = welt(t);
    writeFileSync(join(w.heim, 'verhalten'), verhalten === 'anmeldung' ? 'gut' : verhalten);
    if (verhalten === 'anmeldung') w.anmeldung = () => [w.version('claude') === '2.1.355' ? 'bereit' : 'nicht_angemeldet'];
    const wz = await dienst(w);
    assert.equal(await spieleEin(wz, ['claude', '2.1.358'], ['codex', '0.180.0']), true);
    assert.equal(w.version('claude'), '2.1.355', verhalten);
    const { ergebnisse, offen, vorige } = w.stand();
    assert.deepEqual([ergebnisse.claude.art, ergebnisse.claude.grund, offen, vorige], ['zurueckgerollt', grund, null, {}], w.log.join('\n'));
    assert.equal(w.version('codex'), '0.178.0', 'der Rest der Liste bleibt unangetastet');
    assert.ok(!w.rufe.includes('sichere codex'));
    assert.equal(w.sicherungen('claude').length, 0);
  }
});

test('Anmeldung: war sie schon vorher nicht bereit, zählt sie nicht; eine einzelne gescheiterte Abfrage auch nicht', async (t) => {
  const w = welt(t);
  let n = 0;
  w.anmeldung = () => [['bereit', 'nicht_angemeldet'], ['unbekannt', 'nicht_angemeldet'], ['bereit', 'nicht_angemeldet']][n++];
  await spieleEin(await dienst(w), ['claude', '2.1.358']);
  assert.deepEqual([n, w.version('claude')], [3, '2.1.358']);
});

test('Die frühere Sicherung bleibt, bis das neue Update geprüft ist, und gilt nach einem gescheiterten weiter', async (t) => {
  const w = welt(t);
  await spieleEin(await dienst(w), ['claude', '2.1.358']);
  const [alte] = w.sicherungen('claude');
  w.latest.claude = '2.1.360';
  writeFileSync(join(w.heim, 'verhalten'), 'falsche-version');
  await spieleEin(await dienst(w), ['claude', '2.1.360']);
  assert.deepEqual([w.version('claude'), w.sicherungen('claude'), w.stand().vorige.claude.version], ['2.1.358', [alte], '2.1.355']);
  writeFileSync(join(w.heim, 'verhalten'), 'gut');
  await spieleEin(await dienst(w), ['claude', '2.1.360']);
  assert.deepEqual([w.version('claude'), w.sicherungen('claude').length, w.sicherungen('claude')[0] !== alte, w.stand().vorige.claude.version], ['2.1.360', 1, true, '2.1.358']);
});

test('Dienst endet mitten in npm: der nächste Start stellt Ordner und Einstieg vor dem ersten Takt her, aber erst ohne laufende Scopes', async (t) => {
  const w = welt(t);
  let mitten!: () => void;
  const erreicht = new Promise<void>((ok) => { mitten = ok; });
  w.statt['spiele codex'] = () => {
    renameSync(join(w.bin, 'codex'), join(w.bin, '.codex-xyz'));
    renameSync(join(w.heim, '.local/lib/node_modules/@openai/codex'), join(w.heim, '.local/lib/node_modules/@openai/.codex-abc'));
    mitten();
    return new Promise(() => {}); // kehrt nie zurück
  };
  const erster = await dienst(w);
  await erster.aktualisieren({ programme: [{ name: 'codex', version: '0.180.0' }] });
  void erster.einspielen(ja);
  await erreicht;
  const { sicherung } = w.stand().offen as { sicherung: Sicherung };
  assert.deepEqual([sicherung.version, sicherung.link], ['0.178.0', '../lib/node_modules/@openai/codex/bin/codex.js']);

  w.drain = 0;
  for (const scopes of [['dirigent-PROJ-1-1.scope'], null]) {
    w.scopes = scopes;
    const wz = await dienst(w);
    assert.deepEqual([wz.gestoert(), wz.belegt(), w.drain > 0, existsSync(join(w.bin, 'codex'))], [true, true, true, false]);
    assert.equal(wz.drainStand()?.art, 'zurueck');
    await assert.rejects(wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] }), fehler(409));
    if (scopes) continue;
    w.scopes = [];
    await wz.stelleWiederHer(); // der nächste Takt
    assert.deepEqual([wz.gestoert(), wz.belegt(), w.drain, w.version('codex')], [false, false, 0, '0.178.0']);
  }
  assert.deepEqual(readdirSync(join(w.heim, '.local/lib/node_modules/@openai')), ['codex']);
  assert.deepEqual(readdirSync(w.bin).filter((n) => n.startsWith('.codex')), []);
  assert.equal(readlinkSync(join(w.bin, 'codex')), sicherung.link);
  assert.deepEqual([w.stand().offen, w.stand().ergebnisse.codex.art, w.stand().ergebnisse.codex.grund], [null, 'zurueckgerollt', 'unterbrochen']);
});

test('Rückweg scheitert: Auftrag bleibt offen, der nächste Start hält an, erst „Erneut versuchen“ prüft wieder', async (t) => {
  const w = welt(t);
  writeFileSync(join(w.heim, 'verhalten'), 'absturz');
  w.statt['zurueck claude'] = async () => { throw new HelferFehler('rueckweg', 'kein Platz'); };
  const wz = await dienst(w);
  assert.equal(await spieleEin(wz, ['claude', '2.1.358']), true);
  assert.ok(w.stand().offen && !existsSync(join(w.bin, 'claude')));
  const neu = await dienst(w);
  assert.deepEqual([(await neu.lesen()).stoerung, neu.drainStand()?.art], [{ art: 'fehlt', name: 'claude' }, 'fehlt']);
  const rufe = w.rufe.length;
  await neu.stelleWiederHer(); // ohne Klick kein neuer Versuch je Takt
  assert.equal(w.rufe.length, rufe);
  delete w.statt['zurueck claude'];
  await neu.erneut();
  await neu.stelleWiederHer();
  assert.deepEqual([neu.gestoert(), w.drain, w.version('claude')], [false, 0, '2.1.355']);
  await assert.rejects(neu.erneut(), fehler(409));
});

test('Beschädigte Zustandsdatei: nichts startet, sie bleibt liegen, erst nach dem Löschen und „Erneut versuchen“ geht es weiter', async (t) => {
  for (const inhalt of ['{"schema":1,"off', '{"schema":2}', 'null', '{"schema":1,"offen":{"neu":"1.0.0"},"vorige":{},"ergebnisse":{}}', '{"schema":1,"offen":null,"vorige":{},"ergebnisse":{"claude":{"art":"x"}}}']) {
    const w = welt(t);
    mkdirSync(dirname(w.datei), { recursive: true });
    writeFileSync(w.datei, inhalt);
    const wz = await dienst(w);
    assert.deepEqual([w.drain > 0, wz.gestoert(), wz.belegt(), wz.drainStand()?.art, (await wz.lesen()).stoerung], [true, true, true, 'unlesbar', { art: 'unlesbar', name: null }], inhalt);
    await assert.rejects(wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] }), fehler(409));
    await wz.erneut();
    await wz.stelleWiederHer();
    assert.deepEqual([wz.gestoert(), readFileSync(w.datei, 'utf8')], [true, inhalt]);
    rmSync(w.datei);
    await wz.erneut();
    await wz.stelleWiederHer();
    assert.deepEqual([wz.gestoert(), wz.belegt(), w.drain], [false, false, 0], inhalt);
  }
});

test('Als Session-Benutzer läuft jeder ändernde Schritt in einem Scope dirigent-…, den die Wiederherstellung sieht', () => {
  const a = { ...e, als_benutzer: 'agent', agent_bereich: '/b' } as Einstellungen;
  const ruf = (schritt: Parameters<typeof helferAlsA>[1]) => helferAlsA(a, schritt, [schritt, '{}'], ((_e: unknown, b: string, args: string[]) => [b, ...args]) as never) as unknown as string[];
  for (const s of ['sichere', 'spiele', 'zurueck', 'pruefe', 'raeume'] as const) {
    const r = ruf(s), ende = r.indexOf('--');
    assert.ok(r[0] === 'systemd-run' && r.includes('--scope') && r.some((x, i) => i < ende && /^--unit=dirigent-werkzeug-/.test(x)) && r.indexOf('RuntimeMaxSec=1800') < ende, s);
    assert.deepEqual(r.slice(-2), [s, '{}']);
  }
  for (const s of ['finde', 'changelog'] as const) assert.notEqual(ruf(s)[0], 'systemd-run');
});

test('Hängt nach einem gescheiterten Schritt noch ein Scope, beginnt der Rückweg erst nach dem nächsten Start und ohne ihn', async (t) => {
  const w = welt(t);
  w.statt['spiele codex'] = async () => { w.scopes = ['dirigent-werkzeug-spiele-1.scope']; rmSync(join(w.bin, 'codex')); throw new HelferFehler('fehler', 'Timeout'); };
  assert.equal(await spieleEin(await dienst(w, { pauseMs: 1 }), ['codex', '0.180.0']), true);
  assert.ok(!w.rufe.includes('zurueck codex') && w.stand().offen);
  const wz = await dienst(w);
  assert.ok(!w.rufe.includes('zurueck codex') && wz.gestoert());
  w.scopes = [];
  await wz.stelleWiederHer();
  assert.deepEqual([w.version('codex'), wz.gestoert()], ['0.178.0', false]);
});

test('Belegte Scopes: auch beginnende und endende zählen, ein Fehler ist unbekannt', async (t) => {
  const w = welt(t), pfad = process.env.PATH;
  t.after(() => { process.env.PATH = pfad; });
  process.env.PATH = `${w.bin}:${pfad}`;
  schreibe(join(w.bin, 'systemctl'), '#!/bin/sh\ncase "$*" in *deactivating*) echo "dirigent-PROJ-1-1.scope loaded deactivating stop-sigterm x";; esac\n');
  assert.deepEqual(await belegteScopes({}), ['dirigent-PROJ-1-1.scope']);
  schreibe(join(w.bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
  assert.equal(await belegteScopes({}), null);
});

test('Warten: nicht bei laufenden oder unbekannten Scopes; Abbrechen nur bis zum Einspielen; Stoppsignal fasst nichts mehr an', async (t) => {
  const w = welt(t);
  const wz = await dienst(w);
  assert.equal(await wz.einspielen(ja), false); // ohne Auftrag nichts
  await assert.rejects(wz.abbrechen(), fehler(409));
  await wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] });
  assert.equal(w.drain, 1);
  for (const [scopes, grund] of [[['dirigent-PROJ-1-1.scope'], 'scopes'], [null, 'scopes_unbekannt']] as const) {
    w.scopes = scopes as string[] | null;
    assert.equal(await wz.einspielen(ja), false);
    assert.deepEqual([wz.hatAuftrag(), wz.drainStand()?.art], [true, grund]);
  }
  // Zweiter Klick, auch für ein anderes Programm.
  await assert.rejects(wz.aktualisieren({ programme: [{ name: 'agy', version: '1.6.7' }] }), fehler(409));
  await wz.abbrechen();
  assert.deepEqual([wz.belegt(), w.drain, wz.drainStand()], [false, 0, null]);
  w.scopes = [];
  assert.equal(await spieleEin(wz, ['claude', '2.1.358']).then(() => w.version('claude')), '2.1.358');
  await assert.rejects(wz.abbrechen(), fehler(409));

  const v = welt(t);
  const stopp = await dienst(v);
  await stopp.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] });
  assert.equal(await stopp.einspielen(() => false), true);
  assert.equal(v.version('claude'), '2.1.355');
});

test('Abbruch und neuer Auftrag während der Scope-Abfrage: der alte Durchgang fasst den neuen nicht an', async (t) => {
  const w = welt(t);
  let frei = (_: string[]) => {};
  const wz = await dienst(w, { scopes: () => new Promise((ok) => { frei = ok; }) });
  await wz.aktualisieren({ programme: [{ name: 'agy', version: '1.6.7' }] });
  const durchgang = wz.einspielen(ja);
  await wz.abbrechen();
  const neuer = wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] });
  frei([]);
  assert.equal(await durchgang, false);
  await neuer;
  assert.deepEqual([wz.hatAuftrag(), w.rufe.some((r) => /^(sichere|spiele)/.test(r)), w.version('claude'), w.version('agy')], [true, false, '2.1.355', '1.6.4']);
});

test('Wiederherstellung bleibt reserviert, bis aufgeräumt und der Drain aufgehoben ist', async (t) => {
  const w = welt(t);
  w.statt['spiele codex'] = async () => { throw new HelferFehler('einspielen', 'x'); };
  w.statt['zurueck codex'] = async () => { throw new HelferFehler('rueckweg', 'x'); };
  await spieleEin(await dienst(w), ['codex', '0.180.0']);
  const wz = await dienst(w);
  assert.equal(wz.drainStand()?.art, 'fehlt');
  delete w.statt['zurueck codex'];
  let weiter = () => {}, da = () => {};
  const beimAufraeumen = new Promise<void>((ok) => { da = ok; });
  w.statt['raeume codex'] = (_d, echt) => { da(); return new Promise<void>((ok) => { weiter = ok; }).then(echt); };
  await wz.erneut();
  const lauf = wz.stelleWiederHer();
  await beimAufraeumen;
  assert.equal(w.stand().offen, null);
  await assert.rejects(wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] }), fehler(409));
  assert.ok(wz.belegt() && w.drain > 0);
  weiter();
  await lauf;
  assert.deepEqual([wz.belegt(), w.drain, w.version('codex')], [false, 0, '0.178.0']);
});

test('Auftrag in Vorbereitung zählt schon als Auftrag, eingespielt wird er erst danach', async (t) => {
  const w = welt(t);
  const wz = await dienst(w);
  const klick = wz.aktualisieren({ programme: [{ name: 'agy', version: '1.6.7' }] });
  assert.deepEqual([wz.hatAuftrag(), await wz.einspielen(ja)], [true, false]);
  await klick;
  assert.equal(await wz.einspielen(ja), true);
  assert.equal(w.version('agy'), '1.6.7');
});

test('Reservierung: belegt ab dem Klick vor jedem await, und nie neben einem dirigent-Update', async (t) => {
  const w = welt(t);
  const wz = await dienst(w);
  const erster = wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] });
  assert.equal(wz.belegt(), true);
  await assert.rejects(wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] }), fehler(409));
  await erster;
  await wz.abbrechen();
  w.andere = true;
  await assert.rejects(wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] }), fehler(409));
  assert.equal(wz.belegt(), false);
});

test('Anfrage: nur genutzte Programme und die gefundene Version', async (t) => {
  const w = welt(t);
  const wz = await dienst(w);
  for (const [body, status] of [[null, 400], [{}, 400], [{ programme: [] }, 400], [{ programme: [null] }, 400], [{ programme: [{ name: 'git', version: '2.1.358' }] }, 400], [{ programme: [{ name: 'claude' }] }, 400],
    [{ programme: [{ name: 'claude', version: '2.1.358; id' }] }, 409], [{ programme: [{ name: 'claude', version: '2.1.357' }] }, 409], [{ programme: [{ name: 'claude', version: '2.1.355' }] }, 409],
    [{ programme: [{ name: 'claude', version: '2.1.358' }, { name: 'claude', version: '2.1.358' }] }, 400]] as const) await assert.rejects(wz.aktualisieren(body), fehler(status), JSON.stringify(body));
  assert.equal(wz.belegt(), false);
});

test('Unbekannte Art der Installation, zweites Exemplar weiter vorn, zu wenig Platz, seit dem Klick geändert: kein Eingriff', async (t) => {
  const w = welt(t);
  rmSync(join(w.bin, 'claude'));
  schreibe(join(w.bin, 'claude'), claudeText('2.1.355'));
  let wz = await dienst(w);
  const p = (await wz.lesen()).programme[0];
  assert.deepEqual([p.hindernis, p.befehl], ['art', 'claude install 2.1.358']);
  await assert.rejects(wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] }), fehler(409));
  assert.deepEqual([wz.belegt(), w.drain], [false, 0]);

  const v = welt(t);
  schreibe(join(v.heim, 'vorn/codex'), codexText('0.178.0'));
  v.pfad = `${join(v.heim, 'vorn')}:${v.bin}`;
  assert.equal((await (await dienst(v)).lesen()).programme[1].hindernis, 'art');

  const u = welt(t);
  wz = await dienst(u, { konfig: () => ({ ...e, min_frei_gb: 1e9 }) });
  assert.equal((await wz.lesen()).programme[0].hindernis, 'platz');
  await assert.rejects(wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] }), /Zu wenig Platz/);

  const x = welt(t);
  wz = await dienst(x);
  await wz.aktualisieren({ programme: [{ name: 'claude', version: '2.1.358' }] });
  schreibe(join(x.heim, '.local/share/claude/versions/2.1.356'), claudeText('2.1.356'));
  rmSync(join(x.bin, 'claude'));
  symlinkSync(join(x.heim, '.local/share/claude/versions/2.1.356'), join(x.bin, 'claude'));
  assert.equal(await wz.einspielen(ja), true);
  assert.deepEqual([x.version('claude'), x.stand().ergebnisse.claude.art, x.stand().ergebnisse.claude.grund, x.stand().offen], ['2.1.356', 'fehler', 'ort', null]);
  assert.ok(lstatSync(join(x.bin, 'claude')).isSymbolicLink());
});

test('Suche: Unsinn, Fehler und zu alte Angaben ergeben keinen Knopf und keinen Stopp; danach stündlich statt täglich', async (t) => {
  const w = welt(t);
  w.latest = { claude: '<html>', codex: '0.170.0' };
  let jetzt = Date.now(), abrufe = 0;
  const wz = await dienst(w, { jetzt: () => jetzt, hole: (async (url: string) => { abrufe++; return new Response(url.includes('claude.ai') ? w.latest.claude : JSON.stringify({ version: w.latest.codex })); }) as typeof fetch });
  assert.deepEqual((await wz.lesen()).programme.map((p) => [p.neueste, p.neuer]), [[null, false], ['0.170.0', false], ['1.6.7', true]]);
  await wz.suche();
  assert.equal(abrufe, 2);
  w.latest.claude = '2.1.358';
  jetzt += 60 * 60_000;
  await wz.suche();
  assert.deepEqual([abrufe, wz.neueste('claude')], [4, '2.1.358']);
  jetzt += 60 * 60_000;
  await wz.suche();
  assert.equal(abrufe, 4);
});

test('Was ist neu: nur die Abschnitte zwischen alter und neuer Version, begrenzt', async (t) => {
  assert.equal(abschnitte('# Log\n\n## 2.1.10\nc\n\n## 2.1.9\nb\n## 2.1.8\na\n', /^## (\d+\.\d+\.\d+)\s*$/, '2.1.8', '2.1.9'), '## 2.1.9\nb');
  const w = welt(t);
  const wz = await dienst(w, { hole: (async (url: string) => new Response(url.includes('CHANGELOG') ? `## 2.1.358\n${'x'.repeat(30_000)}\n## 2.1.355\nalt` : url.includes('claude.ai') ? '2.1.358' : '{"version":"0.180.0"}')) as typeof fetch });
  assert.equal((await wz.neues({ name: 'agy' })).text, '1.6.7:\n· neu');
  const { text } = await wz.neues({ name: 'claude' });
  assert.ok(text!.startsWith('## 2.1.358\nxxx') && text!.length === 20_000 && !text!.includes('alt'));
  await assert.rejects(wz.neues({ name: 'git' }), fehler(400));
});

test('Routen: ohne Schlüssel 403, lesende Adresse 404, mit Schlüssel der ganze Weg', async (t) => {
  const w = welt(t);
  const wz = await dienst(w);
  const SCHLUESSEL = 'a'.repeat(64), TOKEN = 'b'.repeat(64);
  const seite = { html: () => '', json: () => ({}) };
  const erlaubt = new Set<string>();
  const srv = createServer(httpHandler({ ...seite, erlaubteHosts: erlaubt, csrfToken: TOKEN, schluessel: () => SCHLUESSEL,
    werkzeugeLesen: wz.lesen, werkzeugeNeues: wz.neues, werkzeugeAktualisieren: wz.aktualisieren, werkzeugeAbbrechen: wz.abbrechen, werkzeugeErneut: wz.erneut }));
  const lesend = createServer(httpHandler({ ...seite, csp: 'x' }));
  t.after(() => { for (const s of [srv, lesend]) { s.closeAllConnections(); s.close(); } });
  for (const s of [srv, lesend]) await new Promise<void>((ok) => s.listen(0, '127.0.0.1', ok));
  const url = (s: typeof srv) => `http://127.0.0.1:${(s.address() as { port: number }).port}`;
  erlaubt.add(url(srv).slice(7));
  const rufe = async (art: string, body?: unknown, schluessel = SCHLUESSEL, s = srv) => {
    const r = await fetch(`${url(s)}/api/werkzeuge${art}`, { method: body === undefined ? 'GET' : 'POST', headers: { origin: url(s), 'content-type': 'application/json', 'x-dirigent-token': TOKEN, 'x-dirigent-schluessel': schluessel }, body: body === undefined ? undefined : JSON.stringify(body) });
    return { status: r.status, body: await r.json().catch(() => null) as any };
  };
  const auftrag = { programme: [{ name: 'claude', version: '2.1.358' }] };
  w.rufe.length = 0;
  for (const [art, body] of [['', undefined], ['/neues', { name: 'agy' }], ['/aktualisieren', auftrag], ['/abbrechen', {}], ['/erneut', {}]] as const) {
    for (const k of ['', 'c'.repeat(64)]) assert.equal((await rufe(art, body, k)).status, 403, art);
    assert.equal((await rufe(art, body, SCHLUESSEL, lesend)).status, 404, art);
  }
  assert.deepEqual([w.rufe, wz.belegt()], [[], false]);
  assert.equal((await rufe('')).body.programme.length, 3);
  assert.equal((await rufe('/aktualisieren', auftrag)).status, 200);
  assert.deepEqual((await rufe('')).body.auftrag, { programme: ['claude'], phase: 'wartet', grund: 'sessions', aktuell: null });
  assert.equal((await rufe('/aktualisieren', auftrag)).status, 409);
  assert.equal((await rufe('/abbrechen', {})).status, 200);
});

test('Oberfläche: Knöpfe je Stand, „Alle“ mit fester Liste, fremder Text nur als Textknoten', () => {
  const stuecke = (von: string, bis: string) => APP_JS.slice(APP_JS.indexOf(von), APP_JS.indexOf(bis, APP_JS.indexOf(von)));
  const T = new Function(`${stuecke('  const STRINGS = {', '  const T = STRINGS')}; return STRINGS;`)().de;
  const P = T.programme;
  const gesendet: unknown[] = [];
  const el = (tag: string, attrs: any, ...kinder: any[]) => ({ tag, attrs: attrs ?? {}, kinder: kinder.flat(9).filter((k) => k !== null && k !== undefined && k !== false), addEventListener: () => {} });
  const baue = (programme: unknown, neues = new Map<string, string>()) => new Function('T', 'el', 'klapp', 'fmtWann', 'programme', 'progNeues', 'sendeProgramm',
    `const progMeldung = '', progSendet = false; ${stuecke('  const neuer =', '  function fusszeile(')}${stuecke('  function renderProgramme(', '  async function ladeNeues(')}; return renderProgramme();`)(
    T, el, (key: string, titel: string, ...x: any[]) => el('details', { key }, titel, ...x), () => 'heute', programme, neues, (art: string, daten: unknown) => void gesendet.push([art, daten]));
  const alle = (k: any): any[] => (k && typeof k === 'object' ? [k, ...k.kinder.flatMap(alle)] : []);
  const knoepfe = (k: any) => alle(k).filter((x) => x.tag === 'button');
  const w = (name: string, version: string, neueste: string, rest = {}) => ({ name, version, neueste, geprueft: version, neuer: version !== neueste, vorige: null, ergebnis: null, hindernis: null, befehl: `befehl ${name}`, ...rest });
  const zwei = [w('claude', '2.1.355', '2.1.358', { vorige: '2.1.350' }), w('agy', '1.6.4', '1.6.7'), w('codex', '0.178.0', '0.180.0', { hindernis: 'art' })];
  const ruhig = baue({ programme: zwei, auftrag: null, stoerung: null }, new Map([['claude 2.1.358', '<img src=x>']]));
  assert.deepEqual(knoepfe(ruhig).map((k) => k.kinder[0]), [P.alle, P.knopf('2.1.358'), P.zurueck('2.1.350'), P.knopfAgy]);
  knoepfe(ruhig)[0].attrs.onclick();
  assert.deepEqual(gesendet, [['aktualisieren', { programme: [{ name: 'claude', version: '2.1.358' }, { name: 'agy', version: '1.6.7' }] }]]);
  assert.deepEqual(alle(ruhig).find((k) => k.tag === 'pre').kinder, ['<img src=x>']);
  assert.ok(alle(ruhig).some((k) => k.tag === 'code' && k.kinder[0] === 'befehl codex'));
  const namen = (auftrag: unknown, stoerung: unknown) => knoepfe(baue({ programme: zwei, auftrag, stoerung })).map((k) => k.kinder[0]);
  const a = { programme: ['claude'], phase: 'wartet', grund: 'scopes', aktuell: null };
  assert.deepEqual([namen(a, null), namen({ ...a, phase: 'laeuft', aktuell: 'claude' }, null), namen(null, { art: 'wartet', name: 'claude' }), namen(null, { art: 'fehlt', name: 'claude' })], [[P.abbrechen], [], [], [P.erneut]]);
});
