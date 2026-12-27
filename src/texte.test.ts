import { test } from 'node:test';
import assert from 'node:assert/strict';
import { freigabenVon, planJa } from '../test/freigaben.ts';
import { TEXTE, istFrage, istHalt, istWarten } from './texte.ts';
import { TRACKER as s } from '../test/konfig.ts';

const de = TEXTE.de;

// Erwartet: die Literale aus dirigent.ts vor der Text-Tabelle (Stand 97f70d1), mit denselben Beispielwerten eingesetzt.
test('de: byte-gleich zu den bisherigen Texten', () => {
  const paare: [string, string][] = [
    [`${de.frage}|${de.angehalten}|${de.keine}|${de.keiner}|${de.ohneText}|${de.planZurFreigabe}|${de.autoMergeNicht}|${de.reviewHalt}`, 'Frage|Angehalten|(keine)|(keiner)|(ohne Text)|Plan zur Freigabe|Auto-Merge nicht einschaltbar|PR offen ohne Merge:'],
    [de.tokenBisher(1234567, 2_345_678), 'Token bisher: 1.234.567 (+ 2,3 Mio. Cache gelesen)'],
    [de.tokenBisher(5, 0), 'Token bisher: 5'],
    [de.kaputt('x'), ' ergebnis.json war unbrauchbar (x).'],
    [de.zweitFehlt('plan', '2-zweitmeinung.md'), 'Ergebnis „plan“, aber die Zweitmeinung fehlt (2-zweitmeinung.md).'],
    [de.zweitAuftrag('1-plan-2.md'), 'Zum Plan `1-plan-2.md` fehlt die Zweitmeinung. Hole sie jetzt, wie im Ablauf unter „Zweitmeinung“ beschrieben. Ändere die Plandatei danach nicht mehr (sonst gilt die Zweitmeinung als veraltet): Berücksichtige Einwände im Vorgehen, nenne sie im Text von `ergebnis.json` und gib es mit `plan` erneut ab. Nicht bauen.'],
    [de.stoppzonenImPlan(de.zone('a.ts', 'auth')), '\n\nDer Plan berührt Stoppzonen: a.ts (Bereich auth). Zum Freigeben zusätzlich eine eigene Zeile je Bereich: FREIGABE: <bereich>'],
    [de.festeZonenImPlan('x'), '\n\nDer Plan berührt feste Zonen: x. Nicht freigebbar — Änderung nur von Hand als eigener PR.'],
    [de.zweitBlind, '\n\nZweitmeinung blind: Der Prüfer konnte keinen Code lesen, ihr Urteil zählt nicht.'],
    [de.ohnePrLink(undefined), 'kein PR-Link im Ergebnis (fehlt)'],
    [de.draftPr('P', s), 'PR P ist ein Draft. Auf GitHub auf „Ready for review“ stellen, dann zurück auf „Ready“. Kein Merge.'],
    [de.fremderZweig('P', 'h'), 'PR P gehört nicht zum Zweig dieses Tickets (h)'],
    [de.reviewMitZone('p', 'b'), 'Ergebnis „review“, aber p ist geändert (Bereich b, nicht freigegeben).'],
    [de.prOffen('t', 'P'), 'PR offen, Auto-Merge an: t\nPR: P'],
    [de.haenger(20), 'Hänger: keine Aktivität seit 20 min, Session beendet.'],
    [de.laufzeit(90), 'Laufzeit über 90 min, zum zweiten Mal, Session beendet.'],
    [de.exit('1', ''), 'claude endete mit Exit 1: (kein Fehlertext)'],
    [de.grenzeNacharbeit(3, 3), '3 Nacharbeits-Läufe ohne Ergebnis, max_nacharbeit (3) ist erreicht.'],
    [de.grenzeLaeufe(7, 6), '7 Läufe ohne Ergebnis, max_fortsetzungen (6) ist erreicht.'],
    [de.mergeNichtNachgeholt('p', 'b'), 'Merge-Schritt nicht nachgeholt: p ist im PR geändert (Bereich b, nicht freigegeben).'],
    [de.mergeNachgeholt('P'), 'PR offen, Merge-Schritt ohne Session nachgeholt.\nPR: P'],
    [de.schonGemergt('P', s), 'PR P ist schon gemergt: keine Session, zurück auf „In Review“, die Staging-Wache übernimmt.'],
    [de.bauMax(1), 'Bau wartet: max_bau (1) erreicht'],
    [de.bauRam('3.5', 20), 'Bau wartet: 3.5 GB RAM frei, für einen weiteren Bau mindestens 20 GB'],
    [de.ohneDateien('T-1'), 'wartet auf T-1 (keine Dateien im Plan lesbar)'],
    [de.gemeinsam('T-1', 'a, b'), 'wartet auf T-1 (gemeinsame Datei: a, b)'],
    [de.vorgaengerTot('T-1', '', s), 'Vorgänger T-1 steht auf „unbekannt“ und wird von selbst nicht fertig. Vorgänger in Gang bringen oder die Verknüpfung „depends on“ lösen, dann zurück auf „Ready“.'],
    [de.kreis('a → b', s), 'Kreis in den Abhängigkeiten: a → b. Eine Verknüpfung „depends on“ lösen, dann zurück auf „Ready“.'],
    [de.wartetVorgaenger('T-1'), 'wartet auf Vorgänger T-1'],
    [de.platz('1.0', 5), 'Zu wenig Platz: 1.0 GB frei, mindestens 5 GB nötig. Keine Starts.'],
    [de.ram('1.0', 5), 'Zu wenig RAM: 1.0 GB frei, mindestens 5 GB nötig. Keine Starts.'],
    [de.kontext('T-1', 'Ti', '', '(keine)'), '# T-1: Ti\n\n(keine Beschreibung)\n\n## Kommentare mit YouTrack-Login\n\n(keine)\n'],
    [`${de.phaseBau}|${de.phasePlan}`, 'Bau-Phase: der Plan ist freigegeben, baue jetzt.|Plan-Phase: der Plan ist noch nicht freigegeben, baue nicht.'],
    [de.zonenFehler('m'), 'Stoppzonen nicht lesbar: m'],
    [de.waise('w'), 'kein Start: Session w aus einem früheren dirigent-Prozess läuft noch'],
    [de.waiseHalt('w.scope', 30, ['a (1)', 'b (2)'], s), 'Seit über 30 min kein Start: Der Scope `w.scope` läuft noch (Prozesse: a (1), b (2)). dirigent beendet ihn nicht selbst, darin kann noch eine Session arbeiten. Prüfen und bei Bedarf mit `systemctl --user stop w.scope` beenden (mit `session_benutzer` als dieser Benutzer), dann zurück auf „Ready“.'],
    [de.nacharbeitMax(3, 'S.'), 'Nacharbeit nötig, aber max_nacharbeit (3) ist erreicht: S.'],
    [de.nacharbeit('S.'), 'Nacharbeit: S.'],
    [de.geschlossen, 'PR wurde ohne Merge geschlossen.'],
    [[de.befundLaufend('a'), de.befundRot('b'), de.befundKeine, de.befundMerge(undefined, false)].join('|'), 'noch laufend: a|rot: b|keine Checks|mergeable unbekannt, Auto-Merge aus'],
    [de.reviewHaltText('P', 180, 'b', s), 'PR offen ohne Merge: P steht seit über 180 min (b). PR prüfen; zurück auf „Ready“ holt den Merge-Schritt ohne Session nach. Hast du etwas dazugeschrieben, liest es zuerst die Session.'],
    [de.konflikt('P', 'main'), 'Dein PR P hat Konflikte mit main. Hole origin/main, merge es in deinen Zweig, löse die Konflikte, lass Tests, Review und Gates neu laufen und pushe auf denselben Zweig.'],
    [de.ciAbgebrochen('P', 'r'), 'CI auf PR P abgebrochen ohne neueren Lauf, auch nach einem Neustart: r.'],
    [de.ciRot('P', 'r', de.auszug('/l')), 'Die CI auf deinem PR P ist rot: r. Sieh mit `gh pr checks` und `gh run view --log-failed` nach, behebe die Ursache und pushe auf denselben Zweig. Auszug liegt in /l.'],
    [de.zuVieleDateien('P', 3000), 'PR P grün, aber mit 3000+ Dateien nicht vollständig auf Stoppzonen prüfbar. Nicht gemergt.'],
    [de.gruenMitZone('P', 'p', 'b'), 'PR P grün, aber p ist im PR geändert (Bereich b, nicht freigegeben). Nicht gemergt.'],
    [de.stagingGruen('u'), 'Staging grün: u'],
    [de.stagingRot('u', s), 'Staging rot ohne erkennbaren Codebezug (Lauf u), auch nach einem Neustart. Lauf prüfen oder neu starten; nach dem Deploy zurück auf „In Review“ (nicht „Ready“).'],
    [de.stagingNacharbeit('P', 'u/7', '7', 'agent/T-1-2', 'main'), 'Dein PR P ist gemergt, aber der Staging-Deploy ist rot: u/7. Sieh mit `gh run view 7 --log-failed` nach. Liegt es an deiner Änderung: lege einen neuen Zweig `agent/T-1-2` ab origin/main an (`git fetch origin main && git switch -c agent/T-1-2 origin/main`; der alte Zweig ist gemergt und gelöscht), behebe es mit Test, lass Review und Gates laufen, pushe den neuen Zweig und öffne einen neuen PR. Liegt es nicht an deiner Änderung: schreibe `ergebnis.json` mit `blocked` und dem Befund.'],
    [de.standUnbekannt('build-images.yml'), 'unbekannt (kein Deploy in den letzten 20 build-images-Läufen)'],
    [`${de.uebersprungen}|${de.keinLauf}`, 'Deploy übersprungen|keiner'],
    [de.stagingZeit(180, 'abc', 'x', 'y', s), '180 min nach dem Merge ist abc nicht auf Staging. Staging steht auf x. Letzter nicht grüner Lauf: y. Nach dem Deploy zurück auf „In Review“ (nicht „Ready“).'],
    [de.ohnePr('T-1', s), 'In Review ohne PR, bitte prüfen: weder in ergebnis.verarbeitet noch auf einem Zweig agent/T-1.'],
    [`${de.drain(2)}|${de.drain(0)}`, 'Drain aktiv: keine neuen Starts, Neustart sobald die 2 laufenden Sessions fertig sind|Drain aktiv: keine neuen Starts, Neustart sobald jetzt'],
    [`${de.wfUngueltig('m')}|${de.letzterFehler('m')}|${de.phaseLaeuft}`, 'WORKFLOW.md ungültig, keine Starts: m|Letzter Fehler: m|läuft'],
  ];
  for (const [ist, soll] of paare) assert.equal(ist, soll);
});

test('en: jeder Schlüssel vorhanden, gleiche Art und Stellenzahl wie de', () => {
  const vergleiche = (a: Record<string, unknown>, b: Record<string, unknown>, pfad: string) => {
    assert.deepEqual(Object.keys(b).sort(), Object.keys(a).sort(), pfad);
    for (const k of Object.keys(a)) {
      const [x, y] = [a[k], b[k]];
      assert.equal(typeof y, typeof x, `${pfad}.${k}`);
      if (typeof x === 'function') assert.equal((y as Function).length, x.length, `${pfad}.${k}`);
      else if (Array.isArray(x)) assert.equal((y as unknown[]).length, x.length, `${pfad}.${k}`);
      else if (x && typeof x === 'object' && !(x instanceof RegExp)) vergleiche(x as Record<string, unknown>, y as Record<string, unknown>, `${pfad}.${k}`);
      if (typeof y === 'string') assert.ok(y !== '', `${pfad}.${k}`);
    }
  };
  vergleiche(TEXTE.de, TEXTE.en, 'en');
  assert.notEqual(TEXTE.en.phaseBau, TEXTE.de.phaseBau);
});

const k = (text: string, autor = 'freigeber') => ({ text, erstellt: 0, autor });

test('Erkennen sprachunabhängig: Fragen, Halts, Warten, Freigaben', () => {
  for (const sp of ['de', 'en'] as const) {
    const t = TEXTE[sp];
    assert.ok(istFrage(`[dirigent] ${t.frage}: x`), sp);
    assert.ok(istFrage(`[dirigent] ${t.frage}: ${t.planZurFreigabe}: P`, true), sp);
    assert.ok(istHalt(`[dirigent] ${t.angehalten}: ${t.autoMergeNicht}: x`, (x) => x.autoMergeNicht), sp);
    assert.ok(istHalt(`[dirigent] ${t.angehalten}: ${t.reviewHaltText('P', 1, 'b', s)}`, (x) => x.reviewHalt), sp);
    assert.ok(istHalt(`[dirigent] ${t.angehalten}: ${t.stagingZeit(180, 'a', 'b', 'c', s)}`, (x) => x.stagingHalt), sp);
    assert.ok(istHalt(`[dirigent] ${t.angehalten}: ${t.stagingRot('u', s)}`, (x) => x.stagingHalt), sp);
    assert.ok(istHalt(`[dirigent] ${t.angehalten}: ${t.folgeHaltText(180, 'g', s)}`, (x) => x.folgeHalt), sp);
    assert.ok(t.inbetriebAuftrag(true).startsWith(t.inbetriebKopf) && t.inbetriebAuftrag().startsWith(t.inbetriebKopf), sp);
    for (const h of [t.deployZeit(180, 'a', 'z', '', s), t.deployZeit(180, 'a', 'z', 'success u', s), t.deployRot('z', 'u', t.deployRotSchon, s), t.deployRot('z', 'u', t.deployRotAbbruch, s), t.deployRot('z', 'u', t.deployRotMax(3), s), t.deployActions('u', s)]) assert.ok(istHalt(`[dirigent] ${t.angehalten}: ${h}`, (x) => x.stagingHalt), h);
    assert.ok(istHalt(`[dirigent] ${t.angehalten}: ${t.wacheFehler(180, 'x')}`, (x) => x.wacheFehlerHalt), sp);
    assert.ok(!istHalt(`[dirigent] ${t.angehalten}: ${t.wacheFehler(180, 'x')}`, (x) => x.stagingHalt), sp);
    assert.ok(istWarten(`[dirigent] ${t.wartetVorgaenger('T-1')}`), sp);
    assert.ok(istWarten(`[dirigent] ${t.gemeinsam('T-1', 'a')}`), sp);
    assert.ok(istWarten(`[dirigent] ${t.angehalten}: ${t.ohneStart}x`) && !istWarten(`[dirigent] ${t.angehalten}: x`), sp);
    // Plan-Frage in der einen Sprache, Antwort in der anderen.
    const q = k(`[dirigent] ${t.frage}: ${t.planZurFreigabe}: P`, 'dirigent');
    for (const a of ['ok', 'ja', 'yes', 'Approved', 'LGTM']) assert.equal(planJa([q, k(a)], ['freigeber'], ['dirigent']), true, `${sp} ${a}`);
    for (const a of ['no', 'yes but later', 'not yet', 'ok?', 'Nein']) assert.equal(planJa([q, k(a)], ['freigeber'], ['dirigent']), false, `${sp} ${a}`);
    assert.deepEqual(freigabenVon([k(`[dirigent] ${t.frage}: dsgvo?`, 'dirigent'), k('APPROVAL: dsgvo')], ['freigeber'], ['dirigent']), ['dsgvo'], sp);
    assert.deepEqual(freigabenVon([k(`[dirigent] ${t.frage}: dsgvo?`, 'dirigent'), k('FREIGABE: dsgvo')], ['freigeber'], ['dirigent']), ['dsgvo'], sp);
  }
  assert.ok(!istFrage('[dirigent] Fragebogen: x'));
  assert.ok(!istHalt('[dirigent] Angehalten: Hänger: x', (x) => x.stagingHalt));
  // Nur die Freigabe-Logins zählen, mehrere sind möglich.
  assert.deepEqual(freigabenVon([k('FREIGABE: auth', 'b')], ['a', 'b'], ['dirigent']), ['auth']);
  assert.deepEqual(freigabenVon([k('FREIGABE: auth', 'c')], ['a', 'b'], ['dirigent']), []);
});
