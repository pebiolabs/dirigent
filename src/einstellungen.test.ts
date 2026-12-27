import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, lstatSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { WORKFLOW } from '../test/konfig.ts';
import { aktualisiereKapazitaetText, aktualisiereWorkflowText, EinstellungenFehler, kapazitaetsVorschlag, liesBereiche, liesEinstellungen, speichereEinstellungen } from './einstellungen.ts';

test('Einstellungen: alter Name carbon in Datei und Anfrage wird beim Speichern zu agy', () => {
  const alt = WORKFLOW.replace('name = "agy"', 'name = "carbon"').replace(/^---\n/, '---\nmerge = "selbst"\n');
  const neu = aktualisiereWorkflowText(alt, {
    planer: { anbieter: 'claude', modell: 'opus' }, bauer: { modell: 'sonnet' },
    pruefer: { anbieter: 'carbon', modell: 'gemini-helium-high' }, zweitmeinung: [{ name: 'carbon', modell: 'gemini-4-neon-high' }],
  }, new Set());
  assert.match(neu, /^pruefer = \[\{ name = "agy", modell = "gemini-4-neon-high" \}\]/m);
  assert.match(neu, /\[rollen\.pruefer\]\nanbieter = "agy"\nmodell = "gemini-helium-high"/);
  assert.doesNotMatch(neu, /"carbon"/);
});

test('liesEinstellungen & speichereEinstellungen: erhält Kommentare und Prompt-Rumpf bytegleich, prüft Revision und Secrets', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-ein-'));
  const wf = join(dir, 'WORKFLOW.md');
  const kopfMitKommentar = WORKFLOW.replace(
    'modell = "opus"',
    '# Kommentar bleibt erhalten\nmodell = "opus"',
  ).replace(
    'pruefer = [{ name = "codex" }, { name = "agy", modell = "gemini-4-carbon-medium" }]',
    'pruefer = [\n  { name = "codex" },\n  { name = "agy", modell = "gemini-4-carbon-medium" },\n]',
  );
  writeFileSync(wf, kopfMitKommentar, { mode: 0o640 });

  try {
    let start = liesEinstellungen(wf, { OLLAMA_TEST_KEY: 'geheim-wert' });
    assert.equal(start.rollen.planer.anbieter, 'claude');
    assert.equal(start.rollen.bauer.modell, 'sonnet');
    assert.equal(JSON.stringify(start).includes('geheim-wert'), false);

    // Code-Prüfer ohne merge = "dirigent"/"selbst": abgewiesen, nichts geschrieben; danach mit merge.
    const vorher = readFileSync(wf, 'utf8');
    const { planer, bauer } = start.rollen;
    assert.throws(() => speichereEinstellungen(wf, { revision: start.revision, rollen: { planer, bauer, pruefer: { anbieter: 'codex' }, zweitmeinung: [{ name: 'codex' }] } }), /\[rollen\.pruefer\] braucht merge/);
    assert.equal(readFileSync(wf, 'utf8'), vorher);
    writeFileSync(wf, vorher.replace(/^---\n/, '---\nmerge = "dirigent"\n'));
    start = liesEinstellungen(wf, { OLLAMA_TEST_KEY: 'geheim-wert' });

    // Speichern mit neuen Rollen (lokaler Planer, Claude-Bauer, Codex-Prüfer, lokal-Zweitmeinung)
    const gespeichert = speichereEinstellungen(wf, {
      revision: start.revision,
      rollen: {
        planer: { anbieter: 'lokal', modell: 'qwen3-coder', effort: 'high', url: 'http://127.0.0.1:11434/v1', api_key_env: 'OLLAMA_TEST_KEY' },
        bauer: { modell: 'opus', effort: null },
        pruefer: { anbieter: 'codex', modell: 'gpt-5', effort: 'medium' },
        zweitmeinung: [{ name: 'codex', effort: 'high' }],
      },
    }, { OLLAMA_TEST_KEY: 'geheim-wert' });

    assert.equal(gespeichert.rollen.planer.anbieter, 'lokal');
    assert.equal(gespeichert.rollen.bauer.modell, 'opus');
    // Gelöschter Effort fällt nicht auf altes effort_bau = "medium" zurück
    assert.equal(gespeichert.rollen.bauer.effort, undefined);
    assert.equal(gespeichert.rollen.pruefer?.anbieter, 'codex');
    assert.deepEqual(gespeichert.api_key_gesetzt, { OLLAMA_TEST_KEY: true });
    assert.notEqual(gespeichert.revision, start.revision);

    const inhalt = readFileSync(wf, 'utf8');
    assert.ok(inhalt.includes('# Kommentar bleibt erhalten'));
    assert.equal(inhalt.split('\n---\n')[1], kopfMitKommentar.split('\n---\n')[1]);
    assert.equal(lstatSync(wf).mode & 0o777, 0o640);

    // Veraltete Revision liefert 409 Conflict
    assert.throws(
      () => speichereEinstellungen(wf, { revision: start.revision, rollen: gespeichert.rollen }),
      (err) => err instanceof EinstellungenFehler && err.status === 409,
    );

    // Validierungsfehler (Planer = Zweitmeinung) liefert 400 und lässt WORKFLOW.md unverändert
    const vorFehler = readFileSync(wf, 'utf8');
    assert.throws(
      () => speichereEinstellungen(wf, {
        revision: gespeichert.revision,
        rollen: { ...gespeichert.rollen, planer: { anbieter: 'codex', modell: 'gpt-5' }, zweitmeinung: [{ name: 'codex', modell: 'gpt-5' }] },
      }),
      (err) => err instanceof EinstellungenFehler && err.status === 400,
    );
    assert.equal(readFileSync(wf, 'utf8'), vorFehler);
    assert.equal(readdirSync(dir).filter((f) => f.startsWith('.WORKFLOW.md.tmp.')).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Einstellungen-Sicherheit: Injection, geschützte Keys, fremde Präfixe, Symlinks und [[zweitmeinung.pruefer]] blockiert', () => {
  // TOML-Injection über Modellname (Steuerzeichen / Newline / Quotes)
  assert.throws(
    () => aktualisiereWorkflowText(WORKFLOW, {
      planer: { anbieter: 'claude', modell: 'opus"\nport = 9999\n#' },
      bauer: { modell: 'sonnet' },
      pruefer: null,
      zweitmeinung: [{ name: 'codex' }],
    }, new Set()),
    (err) => err instanceof EinstellungenFehler && err.status === 400,
  );
  assert.throws(
    () => aktualisiereWorkflowText(WORKFLOW, {
      planer: { anbieter: 'claude', modell: 'opus" \n x' },
      bauer: { modell: 'sonnet' },
      pruefer: null,
      zweitmeinung: [{ name: 'codex' }],
    }, new Set()),
    (err) => err instanceof EinstellungenFehler && err.status === 400,
  );
  // Geschützter System-Key und nicht erlaubtes Key-Präfix -> 403
  assert.throws(
    () => aktualisiereWorkflowText(WORKFLOW, {
      planer: { anbieter: 'lokal', modell: 'qwen', url: 'https://llm.example.org/v1', api_key_env: 'YOUTRACK_TOKEN' },
      bauer: { modell: 'sonnet' },
      pruefer: null,
      zweitmeinung: [{ name: 'codex' }],
    }, new Set()),
    (err) => err instanceof EinstellungenFehler && err.status === 403,
  );
  assert.throws(
    () => aktualisiereWorkflowText(WORKFLOW, {
      planer: { anbieter: 'lokal', modell: 'qwen', url: 'http://127.0.0.1:11434/v1', api_key_env: 'ANDERE_ENV_VAR' },
      bauer: { modell: 'sonnet' },
      pruefer: null,
      zweitmeinung: [{ name: 'codex' }],
    }, new Set()),
    (err) => err instanceof EinstellungenFehler && err.status === 403,
  );
  // Bestandener Bestands-Key bleibt über UI bearbeitbar
  const mitBestand = aktualisiereWorkflowText(WORKFLOW, {
    planer: { anbieter: 'lokal', modell: 'qwen', url: 'http://127.0.0.1:11434/v1', api_key_env: 'MEIN_ALT_KEY' },
    bauer: { modell: 'sonnet' },
    pruefer: null,
    zweitmeinung: [{ name: 'codex' }],
  }, new Set(['MEIN_ALT_KEY']));
  assert.ok(mitBestand.includes('api_key_env = "MEIN_ALT_KEY"'));

  // [[zweitmeinung.pruefer]] wird sauber abgewiesen statt korrupt gepatcht
  const arrayTable = WORKFLOW.replace(/pruefer = .*$/m, '[[zweitmeinung.pruefer]]\nname = "codex"');
  assert.throws(
    () => aktualisiereWorkflowText(arrayTable, {
      planer: { anbieter: 'claude', modell: 'opus' },
      bauer: { modell: 'sonnet' },
      pruefer: null,
      zweitmeinung: [{ name: 'codex' }],
    }, new Set()),
    (err) => err instanceof EinstellungenFehler && err.status === 400,
  );

  // Symlink wird abgewiesen
    const dir = mkdtempSync(join(tmpdir(), 'dirigent-sym-'));
  try {
    const ziel = join(dir, 'ziel.md');
    const link = join(dir, 'WORKFLOW.md');
    writeFileSync(ziel, WORKFLOW);
    symlinkSync(ziel, link);
    assert.throws(
      () => speichereEinstellungen(link, { revision: 'x', rollen: {} }),
      (err) => err instanceof EinstellungenFehler && err.status === 400,
    );
    assert.ok(existsSync(ziel));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Einstellungen: erhält Kommentare in [rollen.*], Inline-Kommentare und synchronisiert gesetzte Top-Level-Efforts', () => {
  const mitKomm = WORKFLOW.replace(
    '[staging]',
    '[rollen.planer]\n# Rollenkommentar\nanbieter = "claude"\nmodell = "opus" # Modellkommentar\neffort = "high"\n\n[rollen.bauer]\nmodell = "sonnet"\neffort = "medium"\n\n[staging]',
  );
  const neu = aktualisiereWorkflowText(mitKomm, {
    planer: { anbieter: 'claude', modell: 'sonnet', effort: 'max' },
    bauer: { modell: 'opus', effort: 'max' },
    pruefer: null,
    zweitmeinung: [{ name: 'codex' }],
  }, new Set());
  assert.ok(neu.includes('# Rollenkommentar'));
  assert.ok(neu.includes('modell = "sonnet" # Modellkommentar'));
  assert.match(neu, /^effort = "max"$/m);
  assert.match(neu, /^effort_bau = "max"$/m);
});

test('Stufe 10: [limit] und [benachrichtigung] bleiben beim Speichern der Rollen unverändert erhalten', () => {
  const block = '\n[limit]\naktiv = true\ndrossel_ab = 0.78\nstopp_ab = 0.91\n\n[benachrichtigung]\nwebhook_url = "https://ntfy.example.com/dirigent"\nwebhook_format = "ntfy"\nwebhook_token_env = "DIRIGENT_NTFY_KEY"\ndesktop = false\n';
  const vor = WORKFLOW.replace('\n---\n', `${block}---\n`);
  const nach = aktualisiereWorkflowText(vor, {
    planer: { anbieter: 'claude', modell: 'sonnet', effort: 'high' },
    bauer: { modell: 'sonnet', effort: 'medium' },
    pruefer: null,
    zweitmeinung: [{ name: 'codex' }],
  }, new Set());
  assert.ok(nach.includes('drossel_ab = 0.78'));
  assert.ok(nach.includes('stopp_ab = 0.91'));
  assert.ok(nach.includes('webhook_url = "https://ntfy.example.com/dirigent"'));
  assert.ok(nach.includes('webhook_token_env = "DIRIGENT_NTFY_KEY"'));
});

test('Stufe 11: [update] bleibt beim Speichern der Rollen unverändert erhalten', () => {
  const block = '\n[update]\naktiv = true\nremote = "origin"\nzweig = "main"\nauto_drain = true\n';
  const vor = WORKFLOW.replace('\n---\n', `${block}---\n`);
  const nach = aktualisiereWorkflowText(vor, {
    planer: { anbieter: 'claude', modell: 'sonnet', effort: 'high' },
    bauer: { modell: 'sonnet', effort: 'medium' },
    pruefer: null,
    zweitmeinung: [{ name: 'codex' }],
  }, new Set());
  assert.ok(nach.includes('[update]'));
  assert.ok(nach.includes('auto_drain = true'));
});

// Stufe 12: Kapazität. Host und Historie immer injiziert (kein /proc/meminfo, kein echtes verbrauch.jsonl).
const Q = { host: () => ({ ram_gb: 30.44, kerne: 20 }), historie: () => [] as string[] };
const ist400 = (err: unknown) => err instanceof EinstellungenFehler && err.status === 400;

test('Stufe 12: Kapazität speichern ersetzt nur die sechs Schlüssel, Inline-Kommentare und Rest bleiben bytegleich', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-kap-'));
  const wf = join(dir, 'WORKFLOW.md');
  const vor = WORKFLOW.replace('max_parallel = 4', 'max_parallel = 4 # Sessions gesamt').replace('min_ram_gb = 10', 'min_ram_gb = 10   # frei vor Start');
  writeFileSync(wf, vor, { mode: 0o640 });
  try {
    const start = liesEinstellungen(wf, {}, Q);
    assert.deepEqual(start.kapazitaet, { max_parallel: 4, max_bau: 2, min_ram_gb: 10, min_ram_bau_gb: 11, ram_high_bau_gb: 8, min_frei_gb: 5 });
    const neu = speichereEinstellungen(wf, { revision: start.revision, kapazitaet: { max_parallel: 6, max_bau: 3, min_ram_gb: 9.5 } }, {}, Q);
    assert.deepEqual(neu.kapazitaet, { max_parallel: 6, max_bau: 3, min_ram_gb: 9.5, min_ram_bau_gb: 11, ram_high_bau_gb: 8, min_frei_gb: 5 });
    const erwartet = vor
      .replace('max_parallel = 4 # Sessions gesamt', 'max_parallel = 6 # Sessions gesamt')
      .replace('max_bau = 2', 'max_bau = 3')
      .replace('min_ram_gb = 10   # frei vor Start', 'min_ram_gb = 9.5   # frei vor Start');
    assert.equal(readFileSync(wf, 'utf8'), erwartet);
    assert.equal(lstatSync(wf).mode & 0o777, 0o640);
    assert.notEqual(neu.revision, start.revision);

    // Veraltete Revision -> 409
    assert.throws(
      () => speichereEinstellungen(wf, { revision: start.revision, kapazitaet: { max_parallel: 5 } }, {}, Q),
      (err) => err instanceof EinstellungenFehler && err.status === 409,
    );

    // Ungültige Werte, unbekannte Felder, leere Eingabe, beide oder keine Operation -> 400, Datei unverändert
    const vorFehler = readFileSync(wf, 'utf8');
    const falsch: unknown[] = [
      { max_parallel: 0 }, { min_ram_gb: -1 }, { min_ram_gb: Number.NaN }, { min_frei_gb: Infinity }, { min_frei_gb: '5' },
      { max_bau: 1.5 }, { max_parallel: 2.5 }, { max_bau: 7 }, { max_parallel: 2 }, { port: 1 }, { modell: 'x' }, {}, null, [], 'x',
    ];
    for (const k of falsch) {
      assert.throws(() => speichereEinstellungen(wf, { revision: neu.revision, kapazitaet: k }, {}, Q), ist400, JSON.stringify(k));
    }
    assert.throws(() => speichereEinstellungen(wf, { revision: neu.revision, rollen: neu.rollen, kapazitaet: { max_parallel: 5 } }, {}, Q), ist400);
    assert.throws(() => speichereEinstellungen(wf, { revision: neu.revision }, {}, Q), ist400);
    assert.equal(readFileSync(wf, 'utf8'), vorFehler);
    assert.equal(readdirSync(dir).filter((f) => f.startsWith('.WORKFLOW.md.tmp.')).length, 0);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stufe 12: fehlende optionale Kapazitäts-Schlüssel werden vor der ersten Sektion ergänzt (vor deren Kommentar)', () => {
  const ohne = WORKFLOW.replace('max_bau = 2\n', '').replace('min_ram_bau_gb = 11\n', '').replace('ram_high_bau_gb = 8\n', '')
    .replace('\n[tracker]\n', '\n\n# Tracker-Abschnitt\n[tracker]\n');
  const neu = aktualisiereKapazitaetText(ohne, { max_bau: 2, ram_high_bau_gb: 7.5 });
  assert.ok(neu.includes('freigebbare_workflows = ["security-scan.yml"]\nmax_bau = 2\nram_high_bau_gb = 7.5\n\n# Tracker-Abschnitt\n[tracker]\n'));
  assert.equal(neu.replace('max_bau = 2\nram_high_bau_gb = 7.5\n', ''), ohne);
});

test('Stufe 12: Kapazität speicherbar trotz vom Rollen-Editor nicht unterstützter Form; Rollen-Operation lässt Kapazität unberührt', () => {
  const arrayTable = WORKFLOW.replace(/pruefer = .*$/m, '[[zweitmeinung.pruefer]]\nname = "codex"');
  const neu = aktualisiereKapazitaetText(arrayTable, { min_frei_gb: 8 });
  assert.equal(neu, arrayTable.replace('min_frei_gb = 5', 'min_frei_gb = 8'));

  // Rollen-Operation: Kapazitäts-Zeilen bleiben bytegleich (restKopfOhneRollen vergleicht sie weiterhin mit)
  const nachRollen = aktualisiereWorkflowText(WORKFLOW, {
    planer: { anbieter: 'claude', modell: 'sonnet', effort: 'high' },
    bauer: { modell: 'opus' },
    pruefer: null,
    zweitmeinung: [{ name: 'codex' }],
  }, new Set());
  for (const z of ['max_parallel = 4', 'max_bau = 2', 'min_ram_bau_gb = 11', 'ram_high_bau_gb = 8', 'min_frei_gb = 5', 'min_ram_gb = 10']) {
    assert.match(nachRollen, new RegExp(`^${z}$`, 'm'));
  }
  // Ein Rollen-Body schmuggelt keine Kapazität ein: unbekannte Felder in rollen werden ignoriert, Werte bleiben
  const geschmuggelt = aktualisiereWorkflowText(WORKFLOW, {
    planer: { anbieter: 'claude', modell: 'opus' }, bauer: { modell: 'sonnet' }, pruefer: null, zweitmeinung: [{ name: 'codex' }], max_parallel: 99,
  }, new Set());
  assert.match(geschmuggelt, /^max_parallel = 4$/m);
});

test('Stufe 12: liesEinstellungen liefert Kapazität, Host und Historie aus injizierten Quellen; Host-Fehler bricht nicht ab', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-kapl-'));
  const wf = join(dir, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace('max_bau = 2\n', '').replace('ram_high_bau_gb = 8\n', ''));
  try {
    const zeilen = [
      ...[6, 7, 8.2, 7.5].map((r) => JSON.stringify({ phase: 'bau', ram_peak_gb: r })),
      JSON.stringify({ phase: 'bau', ram_peak_gb: null }), JSON.stringify({ phase: 'plan', ram_peak_gb: 20 }), 'kaputt', '',
    ];
    let gelesen = '';
    const d = liesEinstellungen(wf, {}, { host: () => ({ ram_gb: 30.44, kerne: 20 }), historie: (wt) => { gelesen = wt; return zeilen; } });
    assert.equal(gelesen, '/pfad/zu/worktrees');
    assert.deepEqual(d.host, { ram_gb: 30.4, kerne: 20 });
    assert.deepEqual(d.historie, { p90_gb: 8.2, anzahl: 4 });
    assert.deepEqual(d.kapazitaet, { max_parallel: 4, max_bau: null, min_ram_gb: 10, min_ram_bau_gb: 11, ram_high_bau_gb: null, min_frei_gb: 5 });

    const ohne = liesEinstellungen(wf, {}, { host: () => { throw new Error('kein /proc'); }, historie: () => { throw new Error('weg'); } });
    assert.equal(ohne.host, null);
    assert.equal(ohne.historie, null);
    assert.equal(ohne.rollen.planer.anbieter, 'claude');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stufe 12: kapazitaetsVorschlag rechnet mit injiziertem Host, prüft den Body und schreibt nichts', () => {
  const host = () => ({ ram_gb: 64, kerne: 16 });
  const v = kapazitaetsVorschlag({ bau_peak_gb: 2 }, host);
  assert.deepEqual(Object.keys(v.vorschlag).sort(), ['max_bau', 'max_parallel', 'min_ram_bau_gb', 'min_ram_gb', 'ram_high_bau_gb']);
  assert.ok(v.vorschlag.max_bau > 2);
  assert.ok(v.begruendung.length > 0);
  assert.deepEqual(v.host, { ram_gb: 64, kerne: 16 });
  for (const b of [null, [], {}, { bau_peak_gb: '8' }, { bau_peak_gb: 0 }, { bau_peak_gb: -1 }, { bau_peak_gb: 8, grundlast_gb: 'x' }, { bau_peak_gb: 8, x: 1 }]) {
    assert.throws(() => kapazitaetsVorschlag(b, host), ist400, JSON.stringify(b));
  }
});

test('Stufe 12: Kapazität — TOML-Attrappen (mehrzeiliger String, gleichnamiger Sektions-Schlüssel) werden nie verändert; nicht unterstützte Formen ergeben 400', () => {
  const attrappe = 'attrappe = """\nmax_parallel = 99\n[tracker]\n"""';
  const sektion = '\n[tracker]\nmax_parallel = "nicht-anfassen"\n';
  // Attrappe NACH dem echten Schlüssel und gleichnamiger Schlüssel in einer Sektion: nur der echte Wurzel-Schlüssel ändert sich.
  const danach = WORKFLOW.replace("\n[tracker]\n", sektion).replace("max_parallel = 4", `max_parallel = 4\n${attrappe}`);
  const neu = aktualisiereKapazitaetText(danach, { max_parallel: 5 });
  assert.equal(neu, danach.replace('max_parallel = 4\nattrappe', 'max_parallel = 5\nattrappe'));
  assert.ok(neu.includes(attrappe) && neu.includes(sektion));

  // Bekannte Grenze des Zeilen-Editors: steht die Attrappe im mehrzeiligen String VOR dem echten Schlüssel, träfe die Ersetzung
  // die Zeile im String. Die Invariante fängt das ab: 400, nichts wird geschrieben (Wert dann von Hand in WORKFLOW.md ändern).
  const davor = WORKFLOW.replace('max_parallel = 4', `${attrappe}\nmax_parallel = 4`);
  assert.throws(() => aktualisiereKapazitaetText(davor, { max_parallel: 5 }), ist400);

  // Zitierter Wurzel-Schlüssel: gültiges TOML, vom Editor nicht unterstützt → 400 statt doppeltem Schlüssel in der Datei.
  const zitiert = WORKFLOW.replace('max_parallel = 4', '"max_parallel" = 4');
  assert.throws(() => aktualisiereKapazitaetText(zitiert, { max_parallel: 5 }), ist400);
});

test('Stufe 12: RAM-Schwellen über dem Host-RAM werden abgewiesen, ohne lesbaren Host nicht geprüft', () => {
  for (const k of ['min_ram_gb', 'min_ram_bau_gb', 'ram_high_bau_gb']) {
    assert.throws(() => aktualisiereKapazitaetText(WORKFLOW, { [k]: 31 }, 30.44), ist400, k);
    assert.ok(aktualisiereKapazitaetText(WORKFLOW, { [k]: 30 }, 30.44).includes(`${k} = 30`));
    assert.ok(aktualisiereKapazitaetText(WORKFLOW, { [k]: 1e9 }).includes(`${k} = 1000000000`)); // Host unbekannt: nur die allgemeine Prüfung
  }
  assert.ok(aktualisiereKapazitaetText(WORKFLOW, { min_frei_gb: 500 }, 30.44).includes('min_frei_gb = 500')); // Plattenplatz hängt nicht am RAM

  const dir = mkdtempSync(join(tmpdir(), 'dirigent-kaph-'));
  const wf = join(dir, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW);
  try {
    const start = liesEinstellungen(wf, {}, Q);
    assert.throws(() => speichereEinstellungen(wf, { revision: start.revision, kapazitaet: { ram_high_bau_gb: 1e9 } }, {}, Q), ist400);
    assert.equal(readFileSync(wf, 'utf8'), WORKFLOW);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stufe 12: effort max für Codex als Planer, Code-Prüfer und Zweitmeinung speichern und wiederlesen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-ein-'));
  const wf = join(dir, 'WORKFLOW.md');
  writeFileSync(wf, WORKFLOW.replace(/^---\n/, '---\nmerge = "selbst"\n'));
  try {
    const start = liesEinstellungen(wf);
    assert.ok(start.effort_optionen.codex.includes('max'));
    speichereEinstellungen(wf, {
      revision: start.revision,
      rollen: {
        planer: { anbieter: 'codex', modell: 'gpt-a', effort: 'max' },
        bauer: start.rollen.bauer,
        pruefer: { anbieter: 'codex', modell: 'gpt-b', effort: 'max' },
        zweitmeinung: [{ name: 'codex', modell: 'gpt-c', effort: 'max' }],
      },
    });
    const neu = liesEinstellungen(wf);
    assert.equal(neu.rollen.planer.effort, 'max');
    assert.equal(neu.rollen.pruefer?.effort, 'max');
    assert.equal(neu.rollen.zweitmeinung[0].effort, 'max');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Stufe 7: als_benutzer und agent_bereich nur lesbar, Änderung über die API abgewiesen, Kopf bleibt bytegleich', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-als-einst-'));
  const wf = join(dir, 'WORKFLOW.md');
  try {
    writeFileSync(wf, WORKFLOW);
    const ohne = liesEinstellungen(wf, {}, Q);
    assert.deepEqual([ohne.als_benutzer, ohne.agent_bereich], [null, null]);
    const vor = WORKFLOW.replace(/^freigebbare_workflows = .*\n/m, '').replace('isolation = "docker-sperre"', 'isolation = "streng"\nals_benutzer = "dirigent-agent"');
    writeFileSync(wf, vor);
    const mit = liesEinstellungen(wf, {}, Q);
    assert.deepEqual([mit.als_benutzer, mit.agent_bereich], ['dirigent-agent', '/var/lib/dirigent']);
    for (const zusatz of [{ als_benutzer: 'anderer' }, { session_benutzer: 'anderer' }, { agent_bereich: '/srv/x' }, { als_benutzer: null }]) {
      assert.throws(() => speichereEinstellungen(wf, { revision: mit.revision, kapazitaet: { max_parallel: 5 }, ...zusatz }, {}, Q), (err) => ist400(err) && /nur in WORKFLOW\.md/.test((err as Error).message));
    }
    assert.equal(readFileSync(wf, 'utf8'), vor);
    // Kapazität speichern lässt beide Schlüssel unberührt.
    const neu = speichereEinstellungen(wf, { revision: mit.revision, kapazitaet: { max_parallel: 5 } }, {}, Q);
    assert.deepEqual([neu.als_benutzer, neu.agent_bereich], ['dirigent-agent', '/var/lib/dirigent']);
    assert.ok(readFileSync(wf, 'utf8').includes('isolation = "streng"\nals_benutzer = "dirigent-agent"\n'));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('merge: ohne Schlüssel null; Speichern setzt nur die Zeile hinter basis_zweig (Kommentare und Rumpf bleiben), ersetzt danach in place; Standard "github", alle drei Werte wählbar', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-ein-merge-'));
  const wf = join(dir, 'WORKFLOW.md');
  const ist400 = (err: unknown) => err instanceof EinstellungenFehler && err.status === 400;
  try {
    writeFileSync(wf, WORKFLOW.replace(/^basis_zweig = .*$/m, '$&  # Kommentar'), { mode: 0o600 });
    const start = liesEinstellungen(wf, {}, { host: () => ({ ram_gb: 64, kerne: 8 }), historie: () => [] });
    assert.equal(start.merge, 'github');
    const vorher = readFileSync(wf, 'utf8');
    const neu = speichereEinstellungen(wf, { revision: start.revision, merge: 'dirigent' }, {}, { host: () => ({ ram_gb: 64, kerne: 8 }), historie: () => [] });
    assert.equal(neu.merge, 'dirigent');
    const nachher = readFileSync(wf, 'utf8');
    assert.equal(nachher, vorher.replace(/^(basis_zweig = .*)$/m, '$1\nmerge = "dirigent"'));
    const zwei = speichereEinstellungen(wf, { revision: neu.revision, merge: 'selbst' }, {}, { host: () => ({ ram_gb: 64, kerne: 8 }), historie: () => [] });
    assert.equal(zwei.merge, 'selbst');
    assert.equal(readFileSync(wf, 'utf8'), vorher.replace(/^(basis_zweig = .*)$/m, '$1\nmerge = "selbst"'));
    const drei = speichereEinstellungen(wf, { revision: zwei.revision, merge: 'github' }, {}, { host: () => ({ ram_gb: 64, kerne: 8 }), historie: () => [] });
    assert.equal(drei.merge, 'github');
    assert.equal(readFileSync(wf, 'utf8'), vorher.replace(/^(basis_zweig = .*)$/m, '$1\nmerge = "github"'));
    for (const x of [null, '', 'auto', 1]) assert.throws(() => speichereEinstellungen(wf, { revision: drei.revision, merge: x }), ist400, String(x));
    assert.throws(() => speichereEinstellungen(wf, { revision: drei.revision, merge: 'selbst', kapazitaet: { max_parallel: 5 } }), ist400);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('Geschützte Bereiche: Dateiname und eingebaute Bereiche nur zur Anzeige, kein Schreibweg', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-ein-zonen-'));
  const wf = join(dir, 'WORKFLOW.md');
  try {
    writeFileSync(wf, WORKFLOW);
    const mit = liesEinstellungen(wf, {}, Q);
    assert.equal(mit.stoppzonen_datei, 'ops/chef.toml');
    assert.deepEqual(mit.zonen.map((z) => [z.bereich, z.fest]), [['env', true], ['dirigent-fest', true], ['deploy-workflow', true], ['ci', false]]);
    for (const x of [{ stoppzonen_datei: 'x.toml' }, { zonen: [] }]) assert.throws(() => speichereEinstellungen(wf, { revision: mit.revision, ...x }, {}, Q), ist400);
    assert.equal(readFileSync(wf, 'utf8'), WORKFLOW);
    writeFileSync(wf, WORKFLOW.replace(/^stoppzonen_datei = .*\n/m, ''));
    const ohne = liesEinstellungen(wf, {}, Q);
    assert.deepEqual([ohne.stoppzonen_datei, ohne.zonen], [null, mit.zonen]);
    // Die Anleitung auf der Seite nennt die eingestellte Stufe; mit einer anderen ergäbe die Datei keinen Bereich und keine Starts.
    const stufe = (zeile: string) => {
      writeFileSync(wf, WORKFLOW.replace(/^stoppzonen_stufe = .*\n/m, '').replace(/^stoppzonen_datei = .*\n/m, zeile));
      return liesEinstellungen(wf, {}, Q).stoppzonen_stufe;
    };
    assert.deepEqual([stufe(''), stufe('stoppzonen_stufe = "kritisch"\n')], ['mensch', 'kritisch']);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('nach_merge: Speichern ändert nur [staging] (aktiv, workflow, umgebung), Kommentare und Rumpf bleiben; alte Bauform nur Anzeige, nicht überschreibbar', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-ein-nach-'));
  const wf = join(dir, 'WORKFLOW.md');
  const Q = { host: () => ({ ram_gb: 64, kerne: 8 }), historie: () => [] };
  const ist400 = (err: unknown) => err instanceof EinstellungenFehler && err.status === 400;
  const block = /^aktiv = true\nbuild_workflow = [^]*?gate_schritt = .*$/m;
  try {
    const kopf = '# workflow = "deploy.yml"  # Beispiel\n\n# Kommentar danach\n[limit]\naktiv = true';
    const vorher = WORKFLOW.replace(block, `aktiv = false  # Kommentar\n${kopf}`);
    writeFileSync(wf, vorher, { mode: 0o600 });
    let s = liesEinstellungen(wf, {}, Q);
    assert.deepEqual([s.nach_merge, s.nach_merge_fest], ['fertig', false]);
    const setze = (nach_merge: unknown) => { s = speichereEinstellungen(wf, { revision: s.revision, nach_merge }, {}, Q); return readFileSync(wf, 'utf8'); };
    const erwarte = (z: string) => vorher.replace(`aktiv = false  # Kommentar\n`, z);
    assert.equal(setze('workflow:deploy-app.yml'), erwarte('aktiv = true  # Kommentar\nworkflow = "deploy-app.yml"\n'));
    assert.equal(s.nach_merge, 'workflow:deploy-app.yml');
    assert.equal(setze('umgebung:Production – "ui" \\ x'), erwarte('aktiv = true  # Kommentar\numgebung = "Production – \\"ui\\" \\\\ x"\n'));
    assert.equal(s.nach_merge, 'umgebung:Production – "ui" \\ x');
    assert.equal(setze('fertig'), vorher);
    for (const x of [null, '', 'selbst', 'workflow:', 'workflow:../x.yml', 'workflow:-x.yml', 'umgebung:', 'umgebung:a\nb', 'umgebung:x"\n[evil]', 1]) assert.throws(() => setze(x), ist400, String(x));
    assert.throws(() => speichereEinstellungen(wf, { revision: s.revision, nach_merge: 'fertig', merge: 'selbst' }, {}, Q), ist400);
    assert.equal(readFileSync(wf, 'utf8'), vorher);
    // Die vier Namen, auch ausgeschaltet: nichts wird geschrieben.
    for (const [text, stand] of [[WORKFLOW, 'alt'], [WORKFLOW.replace('aktiv = true\nbuild_workflow', 'aktiv = false\nbuild_workflow'), 'fertig']] as const) {
      writeFileSync(wf, text);
      s = liesEinstellungen(wf, {}, Q);
      assert.deepEqual([s.nach_merge, s.nach_merge_fest], [stand, true]);
      for (const x of ['fertig', 'workflow:deploy.yml', 'umgebung:P']) assert.throws(() => setze(x), /nur in WORKFLOW\.md ändern/);
      assert.equal(readFileSync(wf, 'utf8'), text);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('[stoppzonen]: Lesen und jedes Speichern der übrigen Einstellungen gehen, die Tabelle bleibt unverändert', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-ein-tab-'));
  const wf = join(dir, 'WORKFLOW.md');
  const tab = '\n[stoppzonen]\ndatenbank = ["db/**"] # bleibt\n';
  try {
    writeFileSync(wf, WORKFLOW.replace(/^stoppzonen_datei = .*\n/m, '').replace(/^freigebbare_workflows = .*\n/m, '').replace(/^isolation = .*$/m, 'isolation = "streng"\nsession_benutzer = "nobody"').replace('\n[staging]\n', `${tab}[staging]\n`));
    let s = liesEinstellungen(wf, {}, Q);
    for (const x of [{ merge: 'selbst' }, { kapazitaet: { max_parallel: 3 } }]) s = speichereEinstellungen(wf, { revision: s.revision, ...x }, {}, Q);
    assert.ok(readFileSync(wf, 'utf8').includes(tab));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('[stoppzonen] speichern: neu, ändern, entfernen, leeren; Kommentare, Unverändertes und Rumpf bleiben; ohne session_benutzer, neben der Datei oder veraltet abgelehnt', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-ein-ber-'));
  const wf = join(dir, 'WORKFLOW.md');
  const ohneTabelle = WORKFLOW.replace(/^stoppzonen_datei = .*\n/m, '').replace(/^freigebbare_workflows = .*\n/m, '').replace(/^isolation = .*$/m, 'isolation = "streng"\nsession_benutzer = "nobody"');
  try {
    writeFileSync(wf, ohneTabelle, { mode: 0o640 });
    let s = liesEinstellungen(wf, {}, Q);
    assert.equal(s.stoppzonen, null);
    const setze = (stoppzonen: unknown) => { s = speichereEinstellungen(wf, { revision: s.revision, stoppzonen }, {}, Q); return readFileSync(wf, 'utf8'); };
    assert.equal(setze({}), ohneTabelle); // nichts da, nichts gewollt
    const neu = setze({ datenbank: ['db/**', 'a "b" \\ c'], constructor: ['x/**'] });
    assert.equal(neu, ohneTabelle.replace(/\n---\n(?!name)/, (z, i) => (i > 10 ? `\n\n[stoppzonen]\ndatenbank = ["db/**", "a \\"b\\" \\\\ c"]\nconstructor = ["x/**"]${z}` : z)));
    assert.deepEqual({ ...s.stoppzonen! }, { datenbank: ['db/**', 'a "b" \\ c'], constructor: ['x/**'] });
    assert.equal(statSync(wf).mode & 0o777, 0o640);
    // Tabelle mitten im Kopf, mit Kommentaren und mehrzeiligem Eintrag.
    const mit = (t: string) => ohneTabelle.replace('\n[staging]\n', `\n[stoppzonen]\n${t}\n# vor staging\n[staging]\n`);
    writeFileSync(wf, mit('# oben\na = [\n  "a/**", # warum\n]\nb = ["b/**"] # bleibt\n'));
    s = liesEinstellungen(wf, {}, Q);
    assert.equal(setze({ a: ['a/**'], b: ['b2/**'], c: ['c/**'] }), mit('# oben\na = [\n  "a/**", # warum\n]\nb = ["b2/**"] # bleibt\nc = ["c/**"]\n'));
    assert.equal(setze({ c: ['c/**'] }), mit('# oben\nc = ["c/**"]\n'));
    assert.equal(setze({}), mit('# oben\n'));
    assert.deepEqual(Object.keys(s.stoppzonen!), []);
    const stand = readFileSync(wf, 'utf8');
    for (const x of [null, [], 'x', { ci: ['x/**'] }, { Gross: ['x/**'] }, { a: [] }, { a: 'x' }, { a: ['../x'] }, { a: ['x\n[evil]'] }, JSON.parse('{"__proto__":["x/**"]}')]) assert.throws(() => setze(x), ist400, JSON.stringify(x));
    assert.throws(() => speichereEinstellungen(wf, { revision: s.revision, stoppzonen: {}, merge: 'selbst' }, {}, Q), ist400);
    assert.throws(() => speichereEinstellungen(wf, { revision: 'alt', stoppzonen: {} }, {}, Q), (err) => err instanceof EinstellungenFehler && err.status === 409);
    assert.equal(readFileSync(wf, 'utf8'), stand);
    // Andere Schreibweise der Tabelle: ablehnen statt doppelt schreiben.
    for (const [text, grund] of [[ohneTabelle.replace('\n[staging]\n', '\n["stoppzonen"]\na = ["a/**"]\n[staging]\n'), /./], [WORKFLOW, /entweder \[stoppzonen\] oder stoppzonen_datei/], [ohneTabelle.replace(/^session_benutzer = .*\n/m, ''), /nur zusammen mit session_benutzer/]] as const) {
      writeFileSync(wf, text);
      s = liesEinstellungen(wf, {}, Q);
      assert.throws(() => setze({ b: ['b/**'] }), (err) => ist400(err) && grund.test((err as Error).message));
      assert.equal(readFileSync(wf, 'utf8'), text);
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('liesBereiche: echtes Repo, Treffer auf origin wie beim Sperren, Vorschläge nur mit Treffern, Pfade mit Umbruch und Sonderzeichen; kein origin → Fehler', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-ein-repo-'));
  const wf = join(dir, 'WORKFLOW.md');
  const repo = join(dir, 'repo');
  const git = (...a: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-C', repo, ...a], { stdio: ['ignore', 'pipe', 'ignore'] });
  try {
    for (const f of ['db/migrations/1.txt', 'x\ny.sql', '<b>ü".sql', 'z.sql', '.versteckt/a.sql', 'src/a.ts']) { mkdirSync(dirname(join(repo, f)), { recursive: true }); writeFileSync(join(repo, f), ''); }
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'x');
    const text = (sprache: string) => WORKFLOW.replace(/^stoppzonen_datei = .*\n/m, '').replace(/^freigebbare_workflows = .*\n/m, '').replace(/^repo = .*$/m, `repo = "${repo}"`).replace('sprache = "de"', `sprache = "${sprache}"`)
      .replace(/^isolation = .*$/m, 'isolation = "streng"\nsession_benutzer = "nobody"').replace('\n[staging]\n', '\n[stoppzonen]\nquelle = ["src/**"]\nleer = ["gibt/es/nicht/**"]\n[staging]\n');
    writeFileSync(wf, text('de'));
    await assert.rejects(liesBereiche(wf));
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    writeFileSync(join(repo, 'nur-lokal.tf'), ''); // zählt nicht: nur origin
    const b = await liesBereiche(wf);
    assert.deepEqual(b.gespeichert, { quelle: 1, leer: 0 });
    assert.deepEqual(b.vorschlaege.map((v) => [v.bereich, v.treffer, v.beispiele.length]), [['datenbank', 5, 3]]);
    assert.ok(b.vorschlaege[0].beispiele.every((p) => ['.versteckt/a.sql', '<b>ü".sql', 'db/migrations/1.txt', 'x\ny.sql'].includes(p)), JSON.stringify(b.vorschlaege));
    writeFileSync(wf, text('en'));
    assert.equal((await liesBereiche(wf)).vorschlaege[0].bereich, 'database');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('[stoppzonen]: Name in Anführungszeichen lässt sich ändern und entfernen', () => {
  const dir = mkdtempSync(join(tmpdir(), 'dirigent-ein-zitat-'));
  const wf = join(dir, 'WORKFLOW.md');
  try {
    const tab = '\n[stoppzonen]\n"datenbank" = ["db/**"] # bleibt\n\'auth-x\' = [\n  "src/auth/**",\n]\n';
    writeFileSync(wf, WORKFLOW.replace(/^stoppzonen_datei = .*\n/m, '').replace(/^freigebbare_workflows = .*\n/m, '').replace(/^isolation = .*$/m, 'isolation = "streng"\nsession_benutzer = "nobody"').replace('\n[staging]\n', `${tab}[staging]\n`));
    const speichere = (stoppzonen: object) => speichereEinstellungen(wf, { revision: liesEinstellungen(wf, {}, Q).revision, stoppzonen }, {}, Q);
    speichere({ datenbank: ['db/**', '**/*.sql'] });
    assert.ok(readFileSync(wf, 'utf8').includes('\n[stoppzonen]\ndatenbank = ["db/**", "**/*.sql"] # bleibt\n[staging]\n'));
    assert.deepEqual({ ...speichere({}).stoppzonen }, {});
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
