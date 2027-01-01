(() => {
  'use strict';

  const LANG = document.documentElement.lang === 'en' ? 'en' : 'de';
  const LOCALE = LANG === 'en' ? 'en-US' : 'de-DE';
  const TOKEN = document.querySelector('meta[name="dirigent-token"]')?.getAttribute('content') ?? '';
  const SCHREIBBAR = document.querySelector('meta[name="dirigent-schreibbar"]')?.getAttribute('content') === '1';
  // Schlüssel für /api/ (src/schluessel.ts): kommt einmal über `#k=…` aus `dirigent schluessel-link`, liegt danach in localStorage.
  const SCHLUESSEL_LS = 'dirigent-schluessel';
  let schluessel = '';
  // Beim Laden und bei jedem Hash-Wechsel (Link in einem schon offenen Reiter geöffnet): Schlüssel übernehmen, aus der Adresse entfernen.
  function uebernimmLinkSchluessel() {
    const k = /^#k=([0-9a-f]{64})$/.exec(window.location.hash)?.[1];
    if (!k) return false;
    schluessel = k;
    try { localStorage.setItem(SCHLUESSEL_LS, k); } catch { /* ohne Speicher gilt er nur bis zum Neuladen */ }
    history.replaceState(null, '', window.location.pathname + window.location.search);
    return true;
  }
  if (!uebernimmLinkSchluessel()) try { schluessel = localStorage.getItem(SCHLUESSEL_LS) ?? ''; } catch { schluessel = ''; }
  // Alle /api/-Aufrufe: Token + Schlüssel. Ohne Schlüssel keine Anfrage; 403 mit code "schluessel" verwirft den gespeicherten.
  async function api(pfad, opts = {}) {
    if (!schluessel) throw new Error(STRINGS[LANG].schluesselHinweis);
    const benutzt = schluessel;
    const res = await fetch(pfad, { ...opts, headers: { ...opts.headers, 'X-Dirigent-Token': TOKEN, 'X-Dirigent-Schluessel': benutzt } });
    if (res.status === 403 && (await res.clone().json().catch(() => null))?.code === 'schluessel') {
      // Nur verwerfen, wenn inzwischen kein neuer Schlüssel übernommen wurde (späte Antwort auf den alten).
      if (schluessel === benutzt) {
        schluessel = '';
        try { localStorage.removeItem(SCHLUESSEL_LS); } catch { /* nichts zu tun */ }
      }
      throw new Error(STRINGS[LANG].schluesselHinweis);
    }
    return res;
  }

  // Hell ist Standard; die Auswahl gehört zu diesem Browser und geht nie an den Dienst.
  const DARSTELLUNG_LS = 'dirigent-darstellung';
  const systemDunkel = window.matchMedia('(prefers-color-scheme: dark)');
  let darstellung = 'hell';
  function zeigeDarstellung() {
    const dunkel = darstellung === 'dunkel' || (darstellung === 'system' && systemDunkel.matches);
    document.documentElement.setAttribute('data-theme', dunkel ? 'dark' : 'light');
  }
  function waehleDarstellung(wert) {
    darstellung = wert;
    try { localStorage.setItem(DARSTELLUNG_LS, wert); } catch { /* ohne Speicher gilt sie nur bis zum Neuladen */ }
    zeigeDarstellung();
  }
  try { darstellung = localStorage.getItem(DARSTELLUNG_LS) ?? 'hell'; } catch { /* ohne Speicher: hell */ }
  zeigeDarstellung();
  systemDunkel.addEventListener('change', zeigeDarstellung);

  const STRINGS = {
    de: {
      tabs: { uebersicht: 'Übersicht', auswertung: 'Auswertung', anhalten: 'Wo es anhält', verbindungen: 'Verbindungen', einstellungen: 'Einstellungen' },
      live: 'läuft',
      stale: (s) => `Dienst seit ${s} s ohne Takt`,
      demo: 'Demo, nicht der echte Dienst',
      offline: 'keine Verbindung',
      takt: (vor) => `Takt vor ${vor}`,
      seit: 'seit',
      ausfall: {
        rolle: { code: 'Code-Prüfer', plan: 'Plan-Prüfer' }, limit: 'Kontingent leer', stumm: 'antwortet nicht',
        bis: (t) => `wieder ab ${t}`, wieder: (t) => `laut Anbieter wieder ab ${t}`,
        ersatz: { code: (n) => `Jetzt prüft ${n}.`, plan: (n) => `Die Pläne prüft jetzt ${n}.` },
        keiner: { code: 'Kein Prüfer frei, Merges warten.', plan: 'Kein Prüfer für Pläne frei, die Session lässt sie von einem eigenen Subagenten prüfen.' },
        knopf: 'Prüfer umstellen',
      },
      satz: {
        wartet: (n) => (n === 0 ? 'Nichts wartet auf dich' : n === 1 ? '1 Ticket braucht dich' : `${n} Tickets brauchen dich`),
        laeuft: (n) => (n === 0 ? 'keine Session arbeitet' : n === 1 ? '1 Session arbeitet' : `${n} Sessions arbeiten`),
      },
      wartet: {
        titel: 'Wartet auf dich', plan: 'Plan prüfen', frage: 'Frage an dich', angehalten: 'Angehalten', blockiert: 'Blockiert',
        ohneGrund: 'Der Grund steht im Ticket.', darauf: (n) => (n === 1 ? '1 wartet direkt darauf' : `${n} warten direkt darauf`), inYoutrack: 'In YouTrack entscheiden',
        zahl: { plan: (n) => (n === 1 ? '1 Plan prüfen' : `${n} Pläne prüfen`), frage: (n) => (n === 1 ? '1 Frage' : `${n} Fragen`), angehalten: (n) => `${n} angehalten`, blockiert: (n) => `${n} blockiert` },
        weitere: (n) => (n === 1 ? 'Ein weiteres zeigen' : `Weitere ${n} zeigen`),
      },
      schritteTitel: 'Schritte',
      schritte: ['Plan', 'Bau', 'Prüfung und Merge', 'Deploy'],
      lauf: {
        titel: 'Läuft', keine: 'Gerade arbeitet keine Session.', nacharbeit: 'Nacharbeit', beginnt: 'Beginnt',
        meldung: (vor) => `Meldung vor ${vor}`, still: (min) => `seit ${min} min keine Meldung`, dauer: (d) => `läuft ${d}`,
        tokens: (lauf, ticket) => `Tokens: ${lauf} (Ticket ${ticket})`, cache: 'Cache', kosten: 'Kosten', ram: 'RAM höchstens',
        review: { review: 'PR offen, wartet auf Prüfung und Merge', merge: 'Gemergt' }, mergeDu: 'PR offen: Sind die Prüfungen auf GitHub grün, mergst du ihn dort', ohneStand: 'In Prüfung ohne dirigent-Stand',
      },
      taetigkeit: {
        tests: 'Führt Tests aus', pruefung: 'Prüft Typen und Stil', bauen: 'Baut das Projekt', installieren: 'Installiert Pakete', git: 'Arbeitet mit Git', github: 'Arbeitet mit GitHub',
        datenbank: 'Arbeitet mit der Datenbank', schreibt: 'Schreibt Dateien', sucht: 'Sucht im Projekt', liest: 'Liest Dateien', web: 'Liest im Web', subagent: 'Lässt einen Helfer arbeiten',
        befehl: 'Führt einen Befehl aus', werkzeug: 'Nutzt ein Werkzeug',
      },
      heute: {
        titel: 'Heute', tage7: 'letzte 7 Tage', fertig: 'Fertige Tickets', tokens: 'Tokens', kosten: 'Kosten, erfasst', ohneLaeufe: 'noch kein beendeter Lauf',
        erfasst: (n, m) => `erfasst bei ${n} von ${m} Läufen`, laeufe: (n) => (n === 1 ? 'aus 1 Lauf' : `aus ${n} Läufen`),
      },
      limit: {
        titel: 'Claude-Abo', fenster: { five_hour: '5 Stunden', seven_day: '7 Tage' }, reset: 'neu ab', warnung: 'fast erreicht', keins: 'Noch keine Angabe von Claude.',
        drossel: (n) => `Claude-Abo fast ausgeschöpft: höchstens ${n} ${n === 1 ? 'Claude-Session' : 'Claude-Sessions'} gleichzeitig.`, bis: (wann) => `Gilt bis ${wann}.`,
      },
      naechstes: {
        titel: 'Als Nächstes', warten: (n) => (n === 1 ? 'wartet' : 'warten'), liste: (n) => (n === 1 ? 'Das Ticket zeigen' : `Alle ${n} Tickets zeigen`),
        gruende: { bauplatz: 'auf einen Bauplatz', ram: 'auf freien RAM', ticket: 'auf ein anderes Ticket', datei: 'auf eine gemeinsame Datei', limit: 'auf das Claude-Abo', sonst: 'aus einem anderen Grund' },
      },
      technik: {
        sessions: (n, max) => `Sessions ${n} von ${max}`, bau: (n, max) => `Bauplätze ${n} von ${max}`, ram: (x) => `RAM frei ${x}`, platz: (x) => `Platz frei ${x}`,
        ramKnapp: (frei, min) => `Zu wenig RAM: ${frei} frei, mindestens ${min} nötig. Neue Sessions warten.`,
      },
      update: {
        titel: 'dirigent-Update', nurLokal: 'Einspielen geht nur auf dem Rechner selbst (127.0.0.1).', pruefen: 'Update prüfen', prueft: 'Prüfe …', starten: 'Update starten', startet: 'Starte …', mehr: 'Einzelheiten', commits: (n) => (n === 1 ? '1 Änderung' : `${n} Änderungen`),
        stati: { unbekannt: 'noch nicht geprüft', aktuell: 'aktuell', verfuegbar: 'neue Fassung verfügbar', pruefe: 'Selbstprüfung läuft …', warte_auf_drain: 'wartet, bis die laufenden Sessions fertig sind', wende_an: 'wird eingespielt …', angewendet: 'eingespielt, Neustart folgt', fehler: 'Prüfung fehlgeschlagen', rollback: 'zurückgenommen', rollback_fehler: 'Zurücknehmen fehlgeschlagen', dirty: 'geht nicht, im dirigent-Ordner liegen eigene Änderungen', divergiert: 'geht nicht, der dirigent-Ordner hat eigene Commits' },
      },
      werkzeuge: { titel: 'Werkzeuge', getestet: 'getestet mit', session: 'Session-Benutzer', unbekannt: 'Version nicht lesbar', zu_alt: 'zu alt', neu: 'neu:' },
      programme: {
        titel: 'KI-Programme', satz: 'Neue Versionen spielt dirigent nur auf deinen Klick ein. Es wartet, bis keine Session mehr läuft, sichert die jetzige Version, prüft die neue und startet sich danach neu. Besteht sie die Prüfung nicht, kommt die jetzige zurück.',
        laedt: 'Programme werden geprüft …', fehler: 'Programme nicht lesbar', alle: 'Alle aktualisieren',
        aktuell: 'aktuell', neu: 'neue Version', unklar: 'neueste nicht bekannt', unklarSatz: 'Die Suche ist gescheitert, läuft noch oder ist mit [update] aktiv = false aus.',
        stand: (w) => `Installiert: ${w.version ?? 'nicht lesbar'}${w.neueste ? `, neueste: ${w.neueste}` : ''}. dirigent ist getestet mit ${w.geprueft}.`, ungetestet: 'Die neue Version ist neuer als getestet.',
        knopf: (v) => `Aktualisieren auf ${v}`, knopfAgy: 'Auf die neueste Version', agySatz: 'agy holt immer die Version, die beim Einspielen die neueste ist.', zurueck: (v) => `Zurück auf ${v}`,
        neues: 'Was ist neu', neuesLaedt: 'wird geholt …', neuesLeer: 'Dazu nennt der Hersteller nichts.', neuesFehler: 'nicht lesbar',
        hindernis: {
          fehlt: 'dirigent findet das Programm nicht im PATH.', art: 'So wie es hier installiert ist, kann dirigent es nicht sicher zurücknehmen. Aktualisiere es selbst, wenn keine Session läuft:',
          npm: 'Neben node fehlt npm. Aktualisiere es selbst, wenn keine Session läuft:', platz: 'Für die Sicherung ist zu wenig Platz frei (min_frei_gb bleibt als Reserve).', sonst: 'Die Abfrage ist gescheitert, der Grund steht im Journal. Von Hand geht es so, wenn keine Session läuft:',
        },
        grund: { sessions: 'Wartet, bis die laufenden Sessions fertig sind.', scopes: 'Wartet: Es laufen noch Prozesse von dirigent.', scopes_unbekannt: 'Wartet: Ob noch Prozesse von dirigent laufen, ist gerade nicht abfragbar.' },
        prueft: 'Wird vorbereitet …', laeuft: (n) => `${n} wird gerade eingespielt und geprüft. Danach startet der Dienst neu, die Seite ist kurz nicht erreichbar.`, abbrechen: 'Abbrechen',
        stoerung: { wartet: (n) => `Ein Update von ${n} wurde unterbrochen. Die vorige Version kommt zurück, sobald nichts mehr läuft.`, laeuft: (n) => `Die vorige Version von ${n} wird wiederhergestellt …`, fehlt: (n) => `Die vorige Version von ${n} ließ sich nicht wiederherstellen. Solange startet keine Session. Der Grund steht im Journal.`, unlesbar: () => 'Der gespeicherte Stand ist beschädigt, darum startet keine Session. Prüfe im Terminal, ob claude, codex und agy mit --version antworten, und spiele fehlende neu ein. Lösche dann werkzeug-update.json im Ordner .dirigent unter worktrees und versuche es erneut.' }, erneut: 'Erneut versuchen',
        ergebnis: {
          aktualisiert: (e, z) => `${z}: von ${e.alt} auf ${e.neu} aktualisiert und geprüft.`, zurueck: (e, z) => `${z}: von ${e.alt} zurück auf ${e.neu}.`,
          fehler: (e, z, g) => `${z}: ${e.neu} nicht eingespielt, nichts geändert. ${g}`, zurueckgerollt: (e, z, g) => `${z}: ${e.neu} zurückgenommen, es läuft wieder ${e.alt}. ${g}`,
        },
        warum: {
          platz: 'Es war zu wenig Platz frei.', ort: 'Die Installation hatte sich seit dem Klick geändert.', art: 'Die Art der Installation war nicht erkennbar.', npm: 'npm fehlte.', fehlt: 'Das Programm war nicht zu finden.',
          einspielen: 'Das Einspielen ist gescheitert.', version: 'Danach meldete das Programm nicht die erwartete Version.', minimum: 'Die Version ist für dirigent zu alt.', hook: 'Diese Version hält einen gesperrten Befehl nicht an. Damit wären die Sperren von dirigent wirkungslos.',
          anmeldung: 'Die Anmeldung galt danach nicht mehr.', unterbrochen: 'Der Dienst war mittendrin beendet worden.', rueckweg: 'Die Sicherung war nicht brauchbar.', fehler: 'Der Grund steht im Journal.',
        },
      },
      tageSpalten: ['Tag', 'Fertig', 'Tokens', 'Kosten', 'Probleme'],
      ausw: {
        woche: 'Letzte 7 Tage', fertige: 'Fertige Tickets', gesamt: 'Vom Plan bis fertig', tokensJe: 'Tokens je Ticket', kostenJe: 'Kosten je Ticket',
        haelfte: { dauer: 'die Hälfte war schneller', tokens: 'die Hälfte brauchte weniger' },
        kostenAus: (n) => `aus ${n} Tickets mit sicher erfassten Kosten`, zuWenig: (n) => `noch zu wenig Daten: ${n} von 5 Tickets mit sicher erfassten Kosten`,
        zeit: 'Wo die Zeit bleibt', stufen: { plan: 'Plan', wartet: 'Wartet', bau: 'Bau', review: 'Prüfung bis Merge', merge: 'Nach dem Merge' },
        zeitSatz: (n) => `Mittlerer Wert je Stufe aus ${n === 1 ? '1 Ticket' : `${n} Tickets`}: Die Hälfte war kürzer. „Wartet“ heißt: auf dich, einen Bauplatz oder ein anderes Ticket.`,
        deploySatz: '„Nach dem Merge“ dauert, bis der Deploy grün ist.',
        jeTag: 'Je Tag', vonLaeufen: (n, m) => `${n} von ${m} Läufen`,
        tickets: 'Tickets', unterwegs: 'Unterwegs', fertig: 'Zuletzt fertig', arbeitet: 'arbeitet gerade', fertigAm: 'fertig', ohneDauer: 'keine Dauer erfasst',
        mehr: 'Einzelheiten', dauer: 'Dauer', kosten: 'Kosten', erfasst: (n, m) => `sicher erfasst bei ${n} von ${m} Läufen`, offen: 'läuft, noch nicht abgerechnet', bisher: 'bisher',
        laeufe: (n) => (n === 1 ? '1 Lauf' : `${n} Läufe`), verbrauch: { vollstaendig: 'Verbrauch vollständig erfasst', teilweise: 'Verbrauch teilweise erfasst', unbekannt: 'Verbrauch nicht erfasst' },
        zweit: 'Zweitmeinung', review: 'Code-Prüfung', diff: 'Zeilen',
        ungenau: '~ ungenau: Läufe mit alter oder fehlender Kostenzählung. Meldet Claude für ein Modell gar keine Kosten, fehlt dieser Teil auch ohne „~“.',
        pruefer: 'Prüfer, letzte 7 Tage', tabelle: 'Alle Zahlen', blind: (n) => `${n} ohne Blick in den Code`, ausfall: (n) => (n === 1 ? 'Einmal hat kein Prüfer geantwortet.' : `${n}-mal hat kein Prüfer geantwortet.`),
        zmSatz: (n, p) => `${n === 1 ? '1 Plan' : `${n} Pläne`}, ${p} Pflichtänderungen je Plan`,
        rvSatz: (n, f, b, x) => `${n === 1 ? '1 Prüfung' : `${n} Prüfungen`}, ${f} Freigaben, ${b} Nachbesserungen, ${x} Stopps`,
      },
      zmSpalten: ['Quelle', 'Aufrufe', 'tragfähig', 'mit Änd.', 'nicht tragf.', 'blind', 'Pflicht/Plan', 'Befunde/Plan', 'Median Tok.', 'Median Cache', 'Median Dauer'],
      rvSpalten: ['Quelle', 'Reviews', 'Freigabe', 'Nachbessern', 'Stopp', 'blind', 'Pflicht/Rev.', 'Befunde/Rev.', 'Median Tok.', 'Median Cache', 'Median Dauer'],
      evalTitel: 'Evals',
      evalSpalten: ['Kandidat', 'Anbieter / Modell', 'Bestanden', 'Blind', 'Fehler', 'Median Tok.', 'Median Cache', 'Kosten USD', 'Median Dauer'],
      keineDaten: 'Keine Daten.',
      einstTitel: 'Rollen & Effort',
      readOnlyHint: 'Schreibzugriff auf Einstellungen ist nur über Loopback (127.0.0.1) erlaubt. Unten die aktive Konfiguration:',
      ladenFehler: 'Einstellungen konnten nicht geladen werden',
      schluesselHinweis: 'Schreibzugriff gesperrt (Einstellungen, Freigaben): einmal im Terminal `dirigent schluessel-link` ausführen (Demo: `node src/main.ts schluessel-link <Demo-Ordner>/WORKFLOW.md`) und den Link öffnen.',
      aktion: {
        frage: 'Ganze Frage lesen', plan: 'Plan lesen',
        planFreigeben: 'Freigeben und bauen', planSatz: 'dirigent baut nach diesem Plan, sobald ein Bauplatz frei ist.',
        zonenFreigeben: (l) => `Plan und ${l.length === 1 ? 'Bereich' : 'Bereiche'} ${l.join(', ')} freigeben`,
        zonenSatz: (l) => `${l.join(', ')} ${l.length === 1 ? 'ist' : 'sind'} geschützt. Mit diesem Klick erlaubst du die Änderung dort. Ein weiterer geschützter Bereich kann den Bau noch verhindern.`,
        gesperrt: 'Der Plan ändert einen fest gesperrten Bereich. Den kannst du hier nicht freigeben. Verlange einen Plan, der ihn nicht anfasst.',
        aenderung: 'Änderung verlangen', aenderungFeld: 'Was soll anders werden?', aenderungSenden: 'Neuen Plan anfordern',
        aenderungSatz: 'Diese Fassung wird nicht gebaut. Die Session überarbeitet den Plan. Im Plan-Modus fragt sie dich danach wieder, im Auto-Modus kann der Bau ohne neue Frage starten.',
        antwortFeld: 'Deine Antwort', antwort: 'Antwort senden', antwortSatz: 'Die Session arbeitet mit deiner Antwort weiter.',
        gesendet: 'Gesendet; dirigent macht beim nächsten Takt weiter.', konflikt: 'Die Frage hat sich geändert oder ist schon beantwortet; neu geladen.',
        gh: {
          titel: 'GitHub', neu: 'Neu in GitHub', keineNeuen: 'Keine offenen Issues ohne Start.', mehr: 'Nur die ersten 100 offenen Issues.',
          von: 'von', fremd: 'fremder Autor', gekuerzt: '… (gekürzt, ganzer Text im Issue)', startPlan: 'Start mit Plan', startAuto: 'Start auto', gestartet: 'Gestartet', keineGestartet: 'Noch nichts gestartet.',
          spalten: ['Ticket', 'Titel', 'Status', 'Modus', ''], modusAuf: (m) => `Modus: auf ${m} wechseln`, abbrechen: 'Abbrechen',
          abbrechenFrage: (t) => `${t} wirklich abbrechen?`, zurueckBereit: 'Zurück auf Ready', zurueckReview: 'Zurück auf In Review', konflikt: 'Hat sich geändert; neu geladen.', spiegelFehler: 'GitHub-Spiegel gescheitert',
          hinweis: 'Stand beim Start (maßgeblich): Titel und Beschreibung gelten so, wie sie beim Start waren; spätere Änderungen in GitHub wirken nicht.',
          journal: 'Details im Journal (journalctl --user -u dirigent).', neuFehler: 'GitHub-Issues nicht abrufbar (gh angemeldet? Netz?); nächster Versuch in einer Minute.',
        },
      },
      speichern: 'Änderungen speichern',
      speichert: 'Speichere …',
      gespeichert: 'Gespeichert und übernommen.',
      konflikt: 'WORKFLOW.md wurde zwischenzeitlich geändert (409).',
      neuLaden: 'Stand neu laden',
      rollen: { planer: 'Planer', bauer: 'Bauer (v0.3 fest Claude)', pruefer: 'Code-Prüfer (optional)', zm: 'Wer prüft die Pläne?' },
      kap: {
        felder: { max_parallel: 'max_parallel', max_bau: 'max_bau', min_ram_gb: 'min_ram_gb (GB)', min_ram_bau_gb: 'min_ram_bau_gb (GB)', ram_high_bau_gb: 'ram_high_bau_gb (GB)', min_frei_gb: 'min_frei_gb (GB)' },
        hilfe: {
          max_parallel: 'Sessions gleichzeitig (Plan, Bau, Review zusammen).',
          max_bau: 'Bau-Phasen gleichzeitig (leer = Standard 1).',
          min_ram_gb: 'So viel RAM muss frei sein, bevor eine Session startet.',
          min_ram_bau_gb: 'Freier RAM für jeden weiteren Bau (leer = Standard).',
          ram_high_bau_gb: 'Weiche Speichergrenze je Bau (leer = keine).',
          min_frei_gb: 'Freier Plattenplatz, unter dem nichts startet.',
        },
        host: 'Rechner', kerne: 'Kerne', hostUnbekannt: 'Rechner-Daten nicht lesbar.',
        alsBenutzer: (a, b) => (a ? `Session-Benutzer: ${a} · Bereich ${b}` : 'Session-Benutzer: dein Benutzer (session_benutzer nicht gesetzt)') + ' – nur in WORKFLOW.md änderbar, danach Neustart.',
        gemessen: (n, gb) => `Gemessen in ${n} Bau-Läufen: p90 ${gb} GB`,
        keineHistorie: 'Noch keine gemessenen Bau-Läufe (Wert selbst eingeben).',
        peak: 'Speicherbedarf eines Builds (GB)',
        berechnen: 'Vorschlag berechnen', rechnet: 'Rechne …',
        speichern: 'Kapazität speichern',
        peakFehlt: 'Bitte den Speicherbedarf eines Builds in GB eingeben (größer als 0).',
        vorschlagGefuellt: 'Vorschlag eingetragen, noch nicht gespeichert.',
        keineAenderung: 'Keine Änderung an der Kapazität.',
        hinweis: 'Gilt ab dem nächsten Takt, kein Neustart. Leere Felder werden nicht geschrieben; vorhandene Werte werden nie gelöscht.',
      },
      merge: {
        selbst: 'Ich merge selbst', dirigent: 'dirigent merged nach grünen Prüfungen',
        github: 'GitHub merged automatisch (nur mit Branch-Schutz sicher)',
        hinweis: 'Gilt ab dem nächsten Takt, kein Neustart. Planen, Bauen und PR laufen in jedem Fall automatisch; hier geht es nur um den Merge.',
        speichern: 'Speichern',
      },
      nach: {
        gefunden: (z) => `Gefunden: ${z}. Darauf warten?`, warten: 'Auf den Deploy warten',
        fertig: 'Fertig mit dem Merge (kein Deploy)', gruen: 'Fertig, wenn der Deploy grün ist',
        workflow: (w) => `Workflow ${w}`, umgebung: (u) => `Umgebung „${u}“`,
        alt: 'Fertig, wenn der Deploy grün ist: eigene Einstellung in WORKFLOW.md',
        festHinweis: 'WORKFLOW.md nutzt [staging] mit build_workflow und hand_workflow. Das ist hier nur Anzeige, ändern kannst du es dort.',
        hinweis: 'Workflow: Ein grüner Lauf gilt als deployt. Umgebung: Preview zählt nur, wenn du Preview als Ziel willst. Gilt ab dem nächsten Takt, kein Neustart.',
        laedt: 'Workflows und Umgebungen werden geladen …',
        fehler: 'Workflows und Umgebungen sind nicht lesbar. Prüfe auf dem Rechner `gh auth status`; gh braucht im Ziel-Repo Lesezugriff auf Actions und Deployments.',
        speichern: 'Speichern',
      },
      gruppen: {
        darstellung: ['Darstellung', 'Gilt nur in diesem Browser.'],
        rollen: ['Wer arbeitet', 'Welches Modell plant, baut und prüft.'],
        kapazitaet: ['Wie viel gleichzeitig', 'Wie viele Sessions laufen dürfen und wie viel RAM und Platz frei bleiben muss.'],
      },
      anhalten: {
        titel: 'Wo dirigent anhält und dich fragt', satz: 'Jedes Ticket geht denselben Weg. An den vier Punkten mit ‖ entscheidest du, ob dirigent anhält.',
        erstes: 'Noch kein Ticket gelaufen? Sieh dir vorher an, wo dirigent anhält und dich fragt.', oeffnen: 'Wo dirigent anhält', verweis: 'Wer den fertigen PR merged und wann ein Ticket fertig ist, stellst du hier ein:',
        nurLokal: 'Was gerade gilt und die Einstellungen siehst du nur auf dem Rechner selbst (127.0.0.1).',
        weg: 'Weg eines Tickets', ticket: 'Ticket', bau: 'Bau', pruefung: 'PR und Prüfung', fertig: 'Fertig',
        wer: 'Wer entscheidet', gilt: 'Gilt gerade',
        karten: {
          plan: ['Plan vor dem Bau', 'Eine Session liest Ticket und Code und schreibt einen Plan. Im Modus „plan“ baut sie erst, wenn du ihn freigibst. Im Modus „auto“ baut sie ohne Rückfrage, außer der Plan berührt einen geschützten Bereich oder der Prüfer konnte keinen Code lesen.', 'Du, für jedes Ticket einzeln.'],
          bereiche: ['Geschützte Bereiche', 'Will die Session dort etwas ändern, hält das Ticket an und fragt dich, auch im Modus „auto“.', 'Du, für jeden Bereich und jedes Ticket einzeln.'],
          merge: ['Merge', 'Der PR ist offen und geprüft. Jetzt kommt er in deinen Hauptzweig: durch dich oder von selbst.', 'Du, hier für alle Tickets.'],
          nach: ['Nach dem Merge', 'Ein Ticket ist mit dem Merge fertig, oder erst, wenn danach der Deploy grün ist. Wird er rot, bessert die Session nach.', 'Du, hier für alle Tickets.'],
        },
        planGilt: {
          github: 'Du wählst beim Start auf der Übersicht: „Start mit Plan“ oder „Start auto“. Dort gibst du den Plan auch frei.',
          youtrack: 'Das Feld „Agent“ im Ticket: plan oder auto (der Name steht in WORKFLOW.md). Freigeben: in YouTrack mit dem Kommentar „ok“, dann zurück auf Ready. Berührt der Plan geschützte Bereiche, gehört in den Kommentar je Bereich eine Zeile „FREIGABE: <Bereich>“. Es zählen nur Logins aus freigabe_logins.',
          datei: 'In der Demo hält ein Ticket im Modus „plan“ an, eines läuft im Modus „auto“. Den Plan gibst du auf der Übersicht frei.',
        },
        nie: 'Immer gesperrt, auch mit Freigabe (Ausnahme: .env.example):', mitFreigabe: 'Nur mit deiner Freigabe:',
        datei: (d) => `Dazu kommen deine Bereiche aus ${d} im Ziel-Repo. Die Datei selbst ist immer gesperrt.`,
        eigene: 'Deine Bereiche:', keine: 'Noch keine. Übernimm einen Vorschlag oder lege selbst einen an.',
        name: 'Name (klein, ohne Leerzeichen)', muster: 'Dateien und Ordner, je Zeile einer, etwa db/**',
        gefunden: (name, n, etwa) => `Vorschlag „${name}“: ${n} ${n === 1 ? 'Datei' : 'Dateien'} im Ziel-Repo, etwa ${etwa.join(', ')}`,
        uebernehmen: 'Übernehmen', neu: 'Eigenen Bereich anlegen', entfernen: 'Entfernen', speichern: 'Bereiche speichern',
        treffer: (n) => `Schützt gerade ${n} ${n === 1 ? 'Datei' : 'Dateien'} im Ziel-Repo.`, keinTreffer: 'Trifft gerade keine Datei im Ziel-Repo. Stimmen die Pfade?',
        ohneSchutz: (l) => `Nach dem Speichern ohne deine Freigabe änderbar: ${l.join(', ')}`, doppelt: (name) => `Der Name „${name}“ kommt zweimal vor.`,
        suche: 'Suche passende Dateien …', sucheFehler: 'Das Ziel-Repo ist gerade nicht lesbar, darum fehlen Vorschläge und Trefferzahl. Speichern geht trotzdem.',
        gueltig: 'Gilt ab dem nächsten Takt, kein Neustart. Was eine laufende Session ändert, prüft dirigent vor dem Push mit dem neuen Stand.',
        ohneBenutzer: 'Hier anklicken kannst du Bereiche nur mit eigenem Session-Benutzer (session_benutzer): Ohne ihn könnte die Session die Liste selbst ändern.',
        ohneDatei: 'Eigene Bereiche hast du noch nicht. So legst du sie an: im Ziel-Repo diese Datei committen, dann in WORKFLOW.md die Zeile stoppzonen_datei = "ops/stoppzonen.toml" eintragen.',
        beispiel: (stufe) => `[regeln]\ndatenbank = "${stufe}"\n\n[bereiche]\ndatenbank = ["db/**"]`,
      },
      darstellung: { feld: 'Farben', hell: 'Hell', dunkel: 'Dunkel', system: 'Wie das System' },
      felder: {
        anbieter: 'Anbieter', modell: 'Modell', effort: 'Effort', standard: '(Standard / nicht gesetzt)', modellWaehlen: '(Modell wählen)', modellAnderes: 'Anderes Modell …', modellListe: 'Zurück zur Liste',
        url: 'Endpoint-URL', keyEnv: 'API-Key-Env', aktiv: 'Aktiv', hinzufügen: '+ Prüfer hinzufügen',
        hoch: '↑', runter: '↓', entfernen: 'Entfernen',
        keyGesetzt: 'Env gesetzt', keyFehlt: 'Env fehlt',
        keyHinweis: 'Neue API-Key-Env-Namen bei lokal müssen mit DIRIGENT_LOKAL_, OLLAMA_ oder LLM_ beginnen.',
      },
      angebot: {
        titel: 'Modell-Vorschläge', laedt: 'wird abgefragt …', modelle: (n) => `${n} Modelle`, aliasse: 'feste Aliasse, Verbindung ungeprüft',
        nicht_verbunden: 'nicht verbunden', zeitlimit: 'Zeitlimit', fehler: 'Fehler',
        nichtLesbar: 'nicht lesbar, freie Eingabe bleibt',
      },
      anbieterNamen: { claude: 'Claude', codex: 'Codex', agy: 'agy (Antigravity)', lokal: 'Lokales Modell' },
      verb: {
        titel: 'Verbunden', fehlt: '+ Verbinden', alles: 'Alles verbunden.', nichts: 'Noch nichts verbunden.',
        satz: 'Womit dirigent arbeitet. Ein Klick meldet nur an, wo noch keine Anmeldung liegt; eine vorhandene erneuerst du im Terminal. Abmelden geht nur dort.',
        nurLokal: 'Verbindungen siehst und änderst du nur auf dem Rechner selbst (127.0.0.1).', demo: 'In der Demo meldest du nichts an. Diese Seite gehört zum echten Dienst.',
        laedt: 'Verbindungen werden geprüft …', fehler: 'Verbindungen nicht lesbar', neu: 'Neu prüfen',
        namen: { github: 'GitHub', 'claude-bau': 'Claude: plant und baut', claude: 'Claude: prüft', codex: 'Codex', agy: 'agy (Antigravity)' },
        wozu: { github: 'Pull Requests, CI und Merge', 'claude-bau': 'Sessions planen und bauen mit dieser Anmeldung.', claude: 'Eigene Anmeldung für Claude als Prüfer.', codex: 'Codex als Prüfer.', agy: 'agy als Prüfer.' },
        claudeAls: 'Plant, baut und prüft.', als: (a) => `Gilt für den Session-Benutzer ${a}.`,
        zustand: { bereit: 'verbunden', offen: 'nicht angemeldet', nicht_installiert: 'nicht installiert', nicht_pruefbar: 'nicht prüfbar' },
        nichtPruefbar: 'Hier liegt schon eine Anmeldung, die gerade nicht gilt, oder die Abfrage ist gescheitert. Auch ein Netzausfall kommt in Frage.', neuAnmelden: 'Im Terminal neu anmelden', fensterOffen: 'Das Fenster ist auf dem Bildschirm dieses Rechners offen. Danach hier „Neu prüfen“.', oderBefehl: 'Oder selbst im Terminal:',
        installieren: 'Zuerst installieren:', erstEintragen: 'Trag es zuerst in den Einstellungen unter „Wer prüft die Pläne?“ ein und speichere. Danach installiert und verbindet es dieser Befehl im Terminal:', imTerminal: 'Im Terminal:',
        anmelden: 'Anmelden', abbrechen: 'Abbrechen', startet: 'Anmeldung startet …', prueft: 'Wird geprüft …',
        oeffnen: 'Anmeldeseite öffnen', geraet: 'Diesen Code dort eingeben:', einfuegen: 'Dort anmelden, dann den angezeigten Code hier einfügen:', senden: 'Code senden',
        bis: (z) => `Offen bis ${z}. Melde dich nur an, wenn du das gerade selbst gestartet hast.`,
        fertig: 'Verbunden.', setup_git: 'Offen ist noch die git-Anmeldung über gh. Im Terminal:',
        ende: { abgelehnt: 'Die Anmeldung wurde nicht angenommen. Bitte neu anmelden.', zeitlimit: 'Die Zeit ist abgelaufen. Bitte neu anmelden.', abgebrochen: 'Anmeldung abgebrochen.', fehler: 'Die Anmeldung ist gescheitert. Bitte neu versuchen oder im Terminal anmelden.' },
        konflikt: 'Das geht gerade nicht: Es läuft schon eine Anmeldung, hier liegt inzwischen eine, oder ein Update der KI-Programme ist offen.', keinFenster: 'Das Fenster ist schon offen, lässt sich nicht öffnen, oder ein Update der KI-Programme ist offen. Sonst den Befehl selbst im Terminal ausführen.',
        ungueltig: 'Das wurde nicht angenommen. Prüfe den eingefügten Code und versuch es noch einmal.',
        youtrack: (vor) => `Letzter Abruf vor ${vor}.`, youtrackFehlt: 'Kein aktueller Abruf. Der Token steht in ~/.config/dirigent/env in der Zeile YOUTRACK_TOKEN=…; danach neu starten:',
        lokalDa: 'erreichbar', lokalFehlt: 'nicht eingerichtet', lokalOhne: 'Adresse in den Einstellungen eintragen.', einstellungen: 'Zu den Einstellungen', verweis: 'Ob die Anbieter angemeldet sind, steht unter', verweisLink: 'Verbindungen',
      },
      prueferInfo: {
        reihenfolge: 'Es zählt der erste Prüfer der Liste, der antwortet; die weiteren sind Ersatz. Claude braucht ein anderes Modell als der Planer.',
        ersatz: 'Fällt er aus, übernehmen die Plan-Prüfer aus der Liste darunter der Reihe nach und entscheiden dann auch über Merges.',
        leer: 'Kein Prüfer eingetragen: Die Session lässt den Plan von einem eigenen Subagenten prüfen.',
        fable: 'Claude-Modell „fable“: je nach Abo nicht enthalten, dann kostet jede Prüfung extra, ohne Rückfrage.',
      },
    },
    en: {
      tabs: { uebersicht: 'Overview', auswertung: 'Analytics', anhalten: 'Where it stops', verbindungen: 'Connections', einstellungen: 'Settings' },
      live: 'running',
      stale: (s) => `service without a tick for ${s} s`,
      demo: 'Demo, not the real service',
      offline: 'no connection',
      takt: (vor) => `tick ${vor} ago`,
      seit: 'for',
      ausfall: {
        rolle: { code: 'Code reviewer', plan: 'Plan reviewer' }, limit: 'quota used up', stumm: 'does not respond',
        bis: (t) => `back at ${t}`, wieder: (t) => `back at ${t} according to the provider`,
        ersatz: { code: (n) => `${n} is reviewing now.`, plan: (n) => `${n} is reviewing the plans now.` },
        keiner: { code: 'No reviewer available, merges are waiting.', plan: 'No reviewer available for plans, the session has them reviewed by a subagent of its own.' },
        knopf: 'Change reviewer',
      },
      satz: {
        wartet: (n) => (n === 0 ? 'Nothing is waiting for you' : n === 1 ? '1 ticket needs you' : `${n} tickets need you`),
        laeuft: (n) => (n === 0 ? 'no session is working' : n === 1 ? '1 session is working' : `${n} sessions are working`),
      },
      wartet: {
        titel: 'Waiting for you', plan: 'Review the plan', frage: 'Question for you', angehalten: 'Halted', blockiert: 'Blocked',
        ohneGrund: 'The reason is in the ticket.', darauf: (n) => (n === 1 ? '1 is waiting directly for it' : `${n} are waiting directly for it`), inYoutrack: 'Decide in YouTrack',
        zahl: { plan: (n) => (n === 1 ? '1 plan to review' : `${n} plans to review`), frage: (n) => (n === 1 ? '1 question' : `${n} questions`), angehalten: (n) => `${n} halted`, blockiert: (n) => `${n} blocked` },
        weitere: (n) => (n === 1 ? 'Show one more' : `Show ${n} more`),
      },
      schritteTitel: 'Steps',
      schritte: ['Plan', 'Build', 'Review and merge', 'Deploy'],
      lauf: {
        titel: 'Running', keine: 'No session is working right now.', nacharbeit: 'rework', beginnt: 'Starting',
        meldung: (vor) => `last message ${vor} ago`, still: (min) => `no message for ${min} min`, dauer: (d) => `running ${d}`,
        tokens: (lauf, ticket) => `tokens: ${lauf} (ticket ${ticket})`, cache: 'cache', kosten: 'cost', ram: 'RAM peak',
        review: { review: 'PR open, waiting for review and merge', merge: 'Merged' }, mergeDu: 'PR open: once the checks on GitHub are green, you merge it there', ohneStand: 'In review without dirigent data',
      },
      taetigkeit: {
        tests: 'Running tests', pruefung: 'Checking types and style', bauen: 'Building the project', installieren: 'Installing packages', git: 'Working with Git', github: 'Working with GitHub',
        datenbank: 'Working with the database', schreibt: 'Writing files', sucht: 'Searching the project', liest: 'Reading files', web: 'Reading on the web', subagent: 'Waiting for a subagent',
        befehl: 'Running a command', werkzeug: 'Using a tool',
      },
      heute: {
        titel: 'Today', tage7: 'last 7 days', fertig: 'Finished tickets', tokens: 'Tokens', kosten: 'Cost, recorded', ohneLaeufe: 'no finished run yet',
        erfasst: (n, m) => `recorded for ${n} of ${m} runs`, laeufe: (n) => (n === 1 ? 'from 1 run' : `from ${n} runs`),
      },
      limit: {
        titel: 'Claude subscription', fenster: { five_hour: '5 hours', seven_day: '7 days' }, reset: 'resets', warnung: 'almost reached', keins: 'Nothing reported by Claude yet.',
        drossel: (n) => `Claude subscription almost used up: at most ${n} Claude ${n === 1 ? 'session' : 'sessions'} at a time.`, bis: (wann) => `Applies until ${wann}.`,
      },
      naechstes: {
        titel: 'Up next', warten: (n) => (n === 1 ? 'is waiting' : 'are waiting'), liste: (n) => (n === 1 ? 'Show the ticket' : `Show all ${n} tickets`),
        gruende: { bauplatz: 'for a build slot', ram: 'for free RAM', ticket: 'for another ticket', datei: 'for a shared file', limit: 'for the Claude subscription', sonst: 'for another reason' },
      },
      technik: {
        sessions: (n, max) => `sessions ${n} of ${max}`, bau: (n, max) => `build slots ${n} of ${max}`, ram: (x) => `free RAM ${x}`, platz: (x) => `free disk ${x}`,
        ramKnapp: (frei, min) => `Not enough RAM: ${frei} free, at least ${min} needed. New sessions are waiting.`,
      },
      update: {
        titel: 'dirigent update', nurLokal: 'You can apply it only on the machine itself (127.0.0.1).', pruefen: 'Check for updates', prueft: 'Checking …', starten: 'Start update', startet: 'Starting …', mehr: 'Details', commits: (n) => (n === 1 ? '1 change' : `${n} changes`),
        stati: { unbekannt: 'not checked yet', aktuell: 'up to date', verfuegbar: 'new version available', pruefe: 'self-check running …', warte_auf_drain: 'waiting for the running sessions to finish', wende_an: 'being applied …', angewendet: 'applied, restart follows', fehler: 'check failed', rollback: 'rolled back', rollback_fehler: 'rollback failed', dirty: 'not possible, the dirigent folder has local changes', divergiert: 'not possible, the dirigent folder has commits of its own' },
      },
      werkzeuge: { titel: 'Tools', getestet: 'tested with', session: 'session user', unbekannt: 'version not readable', zu_alt: 'too old', neu: 'new:' },
      programme: {
        titel: 'AI programs', satz: 'dirigent applies new versions only when you click. It waits until no session is running, backs up the current version, checks the new one and then restarts itself. If the new one fails the check, the current one comes back.',
        laedt: 'Checking programs …', fehler: 'Programs not readable', alle: 'Update all',
        aktuell: 'up to date', neu: 'new version', unklar: 'latest not known', unklarSatz: 'The search failed, is still running or is off with [update] aktiv = false.',
        stand: (w) => `Installed: ${w.version ?? 'not readable'}${w.neueste ? `, latest: ${w.neueste}` : ''}. dirigent is tested with ${w.geprueft}.`, ungetestet: 'The new version is newer than tested.',
        knopf: (v) => `Update to ${v}`, knopfAgy: 'Update to the latest version', agySatz: 'agy always fetches whatever version is the latest when it is applied.', zurueck: (v) => `Back to ${v}`,
        neues: 'What is new', neuesLaedt: 'fetching …', neuesLeer: 'The vendor lists nothing for this.', neuesFehler: 'not readable',
        hindernis: {
          fehlt: 'dirigent does not find the program in the PATH.', art: 'The way it is installed here, dirigent cannot safely undo an update. Update it yourself while no session is running:',
          npm: 'npm is missing next to node. Update it yourself while no session is running:', platz: 'Not enough free space for the backup (min_frei_gb is kept in reserve).', sonst: 'The check failed, the reason is in the journal. By hand it works like this while no session is running:',
        },
        grund: { sessions: 'Waiting for the running sessions to finish.', scopes: 'Waiting: processes of dirigent are still running.', scopes_unbekannt: 'Waiting: cannot tell right now whether processes of dirigent are still running.' },
        prueft: 'Preparing …', laeuft: (n) => `${n} is being applied and checked. Then the service restarts and the page is unavailable for a moment.`, abbrechen: 'Cancel',
        stoerung: { wartet: (n) => `An update of ${n} was interrupted. The previous version comes back once nothing is running.`, laeuft: (n) => `Restoring the previous version of ${n} …`, fehlt: (n) => `The previous version of ${n} could not be restored. No session starts until then. The reason is in the journal.`, unlesbar: () => 'The saved state is damaged, so no session starts. Check in a terminal that claude, codex and agy answer to --version and reinstall what is missing. Then delete werkzeug-update.json in the folder .dirigent under worktrees and try again.' }, erneut: 'Try again',
        ergebnis: {
          aktualisiert: (e, z) => `${z}: updated from ${e.alt} to ${e.neu} and checked.`, zurueck: (e, z) => `${z}: back from ${e.alt} to ${e.neu}.`,
          fehler: (e, z, g) => `${z}: ${e.neu} not applied, nothing changed. ${g}`, zurueckgerollt: (e, z, g) => `${z}: ${e.neu} undone, ${e.alt} is running again. ${g}`,
        },
        warum: {
          platz: 'There was not enough free space.', ort: 'The installation had changed since the click.', art: 'The kind of installation was not recognized.', npm: 'npm was missing.', fehlt: 'The program was not found.',
          einspielen: 'Applying it failed.', version: 'Afterwards the program did not report the expected version.', minimum: 'The version is too old for dirigent.', hook: 'This version does not stop a blocked command. The blocks of dirigent would have no effect.',
          anmeldung: 'The login was no longer valid afterwards.', unterbrochen: 'The service had been stopped halfway.', rueckweg: 'The backup was not usable.', fehler: 'The reason is in the journal.',
        },
      },
      tageSpalten: ['Day', 'Finished', 'Tokens', 'Cost', 'Problems'],
      ausw: {
        woche: 'Last 7 days', fertige: 'Finished tickets', gesamt: 'From plan to done', tokensJe: 'Tokens per ticket', kostenJe: 'Cost per ticket',
        haelfte: { dauer: 'half were faster', tokens: 'half needed fewer' },
        kostenAus: (n) => `from ${n} tickets with reliably recorded cost`, zuWenig: (n) => `not enough data yet: ${n} of 5 tickets with reliably recorded cost`,
        zeit: 'Where the time goes', stufen: { plan: 'Plan', wartet: 'Waiting', bau: 'Build', review: 'Review until merge', merge: 'After the merge' },
        zeitSatz: (n) => `Middle value per stage from ${n === 1 ? '1 ticket' : `${n} tickets`}: half were shorter. “Waiting” means: for you, a build slot or another ticket.`,
        deploySatz: '“After the merge” lasts until the deploy is green.',
        jeTag: 'Per day', vonLaeufen: (n, m) => `${n} of ${m} runs`,
        tickets: 'Tickets', unterwegs: 'In progress', fertig: 'Recently done', arbeitet: 'working now', fertigAm: 'done', ohneDauer: 'no duration recorded',
        mehr: 'Details', dauer: 'Duration', kosten: 'Cost', erfasst: (n, m) => `reliably recorded for ${n} of ${m} runs`, offen: 'running, not billed yet', bisher: 'so far',
        laeufe: (n) => (n === 1 ? '1 run' : `${n} runs`), verbrauch: { vollstaendig: 'usage fully recorded', teilweise: 'usage partly recorded', unbekannt: 'usage not recorded' },
        zweit: 'Second opinion', review: 'Code review', diff: 'Lines',
        ungenau: '~ not exact: runs with old or missing cost records. If Claude reports no cost at all for a model, that part is missing even without “~”.',
        pruefer: 'Reviewers, last 7 days', tabelle: 'All numbers', blind: (n) => `${n} without looking at the code`, ausfall: (n) => (n === 1 ? 'Once no reviewer answered.' : `${n} times no reviewer answered.`),
        zmSatz: (n, p) => `${n === 1 ? '1 plan' : `${n} plans`}, ${p} required changes per plan`,
        rvSatz: (n, f, b, x) => `${n === 1 ? '1 review' : `${n} reviews`}, ${f} approved, ${b} sent back, ${x} stopped`,
      },
      zmSpalten: ['Source', 'Calls', 'sound', 'changes', 'not sound', 'blind', 'Req./plan', 'Find./plan', 'Median tok.', 'Median cache', 'Median dur.'],
      rvSpalten: ['Source', 'Reviews', 'Approved', 'Rework', 'Stop', 'blind', 'Req./rev.', 'Find./rev.', 'Median tok.', 'Median cache', 'Median dur.'],
      evalTitel: 'Evals',
      evalSpalten: ['Candidate', 'Provider / Model', 'Passed', 'Blind', 'Errors', 'Median tok.', 'Median cache', 'Cost USD', 'Median dur.'],
      keineDaten: 'No data.',
      einstTitel: 'Roles & Effort',
      readOnlyHint: 'Editing settings is restricted to loopback (127.0.0.1). Current active configuration:',
      ladenFehler: 'Could not load settings',
      schluesselHinweis: 'Write access is locked (settings, approvals): run `dirigent schluessel-link` once in a terminal (demo: `node src/main.ts schluessel-link <demo folder>/WORKFLOW.md`) and open the link.',
      aktion: {
        frage: 'Read the full question', plan: 'Read the plan',
        planFreigeben: 'Approve and build', planSatz: 'dirigent builds this plan as soon as a build slot is free.',
        zonenFreigeben: (l) => `Approve plan and ${l.length === 1 ? 'area' : 'areas'} ${l.join(', ')}`,
        zonenSatz: (l) => `${l.join(', ')} ${l.length === 1 ? 'is' : 'are'} protected. With this click you allow the change there. Another protected area can still prevent the build.`,
        gesperrt: 'The plan changes a permanently locked area. You cannot approve that here. Ask for a plan that leaves it alone.',
        aenderung: 'Ask for a change', aenderungFeld: 'What should be different?', aenderungSenden: 'Request a new plan',
        aenderungSatz: 'This version will not be built. The session revises the plan. In plan mode it asks you again afterwards; in auto mode the build can start without another question.',
        antwortFeld: 'Your answer', antwort: 'Send answer', antwortSatz: 'The session continues with your answer.',
        gesendet: 'Sent; dirigent continues on the next tick.', konflikt: 'The question has changed or is already answered; reloaded.',
        gh: {
          titel: 'GitHub', neu: 'New in GitHub', keineNeuen: 'No open issues without a start.', mehr: 'Only the first 100 open issues.',
          von: 'by', fremd: 'outside author', gekuerzt: '… (shortened, full text in the issue)', startPlan: 'Start with plan', startAuto: 'Start auto', gestartet: 'Started', keineGestartet: 'Nothing started yet.',
          spalten: ['Ticket', 'Title', 'Status', 'Mode', ''], modusAuf: (m) => `Mode: switch to ${m}`, abbrechen: 'Cancel',
          abbrechenFrage: (t) => `Really cancel ${t}?`, zurueckBereit: 'Back to Ready', zurueckReview: 'Back to In Review', konflikt: 'Something changed; reloaded.', spiegelFehler: 'GitHub mirror failed',
          hinweis: 'State at start (authoritative): title and description apply as they were at the start; later changes in GitHub have no effect.',
          journal: 'Details in the journal (journalctl --user -u dirigent).', neuFehler: 'GitHub issues not reachable (gh logged in? network?); next try in a minute.',
        },
      },
      speichern: 'Save changes',
      speichert: 'Saving …',
      gespeichert: 'Saved and applied.',
      konflikt: 'WORKFLOW.md changed in the meantime (409).',
      neuLaden: 'Reload settings',
      rollen: { planer: 'Planner', bauer: 'Builder (fixed Claude in v0.3)', pruefer: 'Code reviewer (optional)', zm: 'Who reviews the plans?' },
      kap: {
        felder: { max_parallel: 'max_parallel', max_bau: 'max_bau', min_ram_gb: 'min_ram_gb (GB)', min_ram_bau_gb: 'min_ram_bau_gb (GB)', ram_high_bau_gb: 'ram_high_bau_gb (GB)', min_frei_gb: 'min_frei_gb (GB)' },
        hilfe: {
          max_parallel: 'Concurrent sessions (plan, build and review together).',
          max_bau: 'Concurrent build phases (empty = default 1).',
          min_ram_gb: 'Free RAM required before a session starts.',
          min_ram_bau_gb: 'Free RAM required for each additional build (empty = default).',
          ram_high_bau_gb: 'Soft memory limit per build (empty = none).',
          min_frei_gb: 'Free disk space below which nothing starts.',
        },
        host: 'Machine', kerne: 'cores', hostUnbekannt: 'Machine data not readable.',
        alsBenutzer: (a, b) => (a ? `Session user: ${a} · area ${b}` : 'Session user: your user (session_benutzer not set)') + ' – change only in WORKFLOW.md, then restart.',
        gemessen: (n, gb) => `Measured in ${n} build runs: p90 ${gb} GB`,
        keineHistorie: 'No measured build runs yet (enter a value yourself).',
        peak: 'Memory needed by one build (GB)',
        berechnen: 'Calculate suggestion', rechnet: 'Calculating …',
        speichern: 'Save capacity',
        peakFehlt: 'Please enter the memory one build needs in GB (greater than 0).',
        vorschlagGefuellt: 'Suggestion filled in, not saved yet.',
        keineAenderung: 'No capacity change.',
        hinweis: 'Applies from the next tick, no restart. Empty fields are not written; existing values are never deleted.',
      },
      merge: {
        selbst: 'I merge myself', dirigent: 'dirigent merges after green checks',
        github: 'GitHub auto-merge (safe only with branch protection)',
        hinweis: 'Applies from the next tick, no restart. Planning, building and the PR run automatically either way; this only decides the merge.',
        speichern: 'Save',
      },
      nach: {
        gefunden: (z) => `Found: ${z}. Wait for it?`, warten: 'Wait for the deploy',
        fertig: 'Done with the merge (no deploy)', gruen: 'Done when the deploy is green',
        workflow: (w) => `workflow ${w}`, umgebung: (u) => `environment “${u}”`,
        alt: 'Done when the deploy is green: custom setting in WORKFLOW.md',
        festHinweis: 'WORKFLOW.md uses [staging] with build_workflow and hand_workflow. This is display only here, change it there.',
        hinweis: 'Workflow: a green run counts as deployed. Environment: Preview only counts if you want Preview as the target. Applies from the next tick, no restart.',
        laedt: 'Loading workflows and environments …',
        fehler: 'Workflows and environments are not readable. Check `gh auth status` on the machine; gh needs read access to Actions and Deployments in the target repo.',
        speichern: 'Save',
      },
      gruppen: {
        darstellung: ['Appearance', 'Applies only in this browser.'],
        rollen: ['Who does the work', 'Which model plans, builds and reviews.'],
        kapazitaet: ['How much at once', 'How many sessions may run and how much RAM and disk space must stay free.'],
      },
      anhalten: {
        titel: 'Where dirigent stops and asks you', satz: 'Every ticket takes the same path. At the four points marked ‖ you decide whether dirigent stops.',
        erstes: 'No ticket yet? Have a look first at where dirigent stops and asks you.', oeffnen: 'Where dirigent stops', verweis: 'Who merges the finished PR and when a ticket is done is set here:',
        nurLokal: 'What is in effect now and the settings are shown only on the machine itself (127.0.0.1).',
        weg: 'Path of a ticket', ticket: 'Ticket', bau: 'Build', pruefung: 'PR and checks', fertig: 'Done',
        wer: 'Who decides', gilt: 'In effect now',
        karten: {
          plan: ['Plan before the build', 'A session reads the ticket and the code and writes a plan. In “plan” mode it builds only after you approve. In “auto” mode it builds without asking, unless the plan touches a protected area or the reviewer could not read any code.', 'You, for each ticket.'],
          bereiche: ['Protected areas', 'If the session wants to change something there, the ticket stops and asks you, in “auto” mode too.', 'You, for each area and each ticket.'],
          merge: ['Merge', 'The PR is open and checked. Now it goes into your main branch: by you or on its own.', 'You, here for all tickets.'],
          nach: ['After the merge', 'A ticket is done with the merge, or only once the deploy after it is green. If the deploy fails, the session fixes it.', 'You, here for all tickets.'],
        },
        planGilt: {
          github: 'You choose at the start, on the overview: “Start with plan” or “Start auto”. You approve the plan there too.',
          youtrack: 'The field “Agent” in the ticket: plan or auto (its name is set in WORKFLOW.md). To approve: comment “ok” in YouTrack, then set it back to Ready. If the plan touches protected areas, add one line “APPROVAL: <area>” per area to the comment. Only logins from freigabe_logins count.',
          datei: 'In the demo one ticket stops in “plan” mode, one runs in “auto” mode. You approve the plan on the overview.',
        },
        nie: 'Always locked, even with approval (exception: .env.example):', mitFreigabe: 'Only with your approval:',
        datei: (d) => `Your own areas from ${d} in the target repo come on top. The file itself is always locked.`,
        eigene: 'Your areas:', keine: 'None yet. Take a suggestion or add your own.',
        name: 'Name (lower case, no spaces)', muster: 'Files and folders, one per line, such as db/**',
        gefunden: (name, n, etwa) => `Suggestion “${name}”: ${n} ${n === 1 ? 'file' : 'files'} in the target repo, such as ${etwa.join(', ')}`,
        uebernehmen: 'Use it', neu: 'Add your own area', entfernen: 'Remove', speichern: 'Save areas',
        treffer: (n) => `Protects ${n} ${n === 1 ? 'file' : 'files'} in the target repo right now.`, keinTreffer: 'Matches no file in the target repo right now. Are the paths right?',
        ohneSchutz: (l) => `After saving, these can be changed without your approval: ${l.join(', ')}`, doppelt: (name) => `The name “${name}” is used twice.`,
        suche: 'Looking for matching files …', sucheFehler: 'The target repo cannot be read right now, so suggestions and file counts are missing. Saving still works.',
        gueltig: 'Applies from the next tick, no restart. dirigent checks what a running session changes against the new list before the push.',
        ohneBenutzer: 'You can pick areas here only with a separate session user (session_benutzer): without it the session could change the list itself.',
        ohneDatei: 'You have no areas of your own yet. To add some: commit this file in the target repo, then add the line stoppzonen_datei = "ops/stoppzonen.toml" to WORKFLOW.md.',
        beispiel: (stufe) => `[regeln]\ndatabase = "${stufe}"\n\n[bereiche]\ndatabase = ["db/**"]`,
      },
      darstellung: { feld: 'Colors', hell: 'Light', dunkel: 'Dark', system: 'Same as the system' },
      felder: {
        anbieter: 'Provider', modell: 'Model', effort: 'Effort', standard: '(default / unset)', modellWaehlen: '(choose a model)', modellAnderes: 'Other model …', modellListe: 'Back to the list',
        url: 'Endpoint URL', keyEnv: 'API key env', aktiv: 'Enabled', hinzufügen: '+ Add reviewer',
        hoch: '↑', runter: '↓', entfernen: 'Remove',
        keyGesetzt: 'env set', keyFehlt: 'env missing',
        keyHinweis: 'New api_key_env names for local endpoints must start with DIRIGENT_LOKAL_, OLLAMA_, or LLM_.',
      },
      angebot: {
        titel: 'Model suggestions', laedt: 'querying …', modelle: (n) => `${n} models`, aliasse: 'fixed aliases, connection not checked',
        nicht_verbunden: 'not connected', zeitlimit: 'timed out', fehler: 'error',
        nichtLesbar: 'unavailable, free input still works',
      },
      anbieterNamen: { claude: 'Claude', codex: 'Codex', agy: 'agy (Antigravity)', lokal: 'Local model' },
      verb: {
        titel: 'Connected', fehlt: '+ Connect', alles: 'Everything is connected.', nichts: 'Nothing connected yet.',
        satz: 'What dirigent works with. A click logs in only where there is no login yet; you renew an existing one in a terminal. Logging out works only there.',
        nurLokal: 'You can see and change connections only on the machine itself (127.0.0.1).', demo: 'There is nothing to log in to in the demo. This page belongs to the real service.',
        laedt: 'Checking connections …', fehler: 'Connections not readable', neu: 'Check again',
        namen: { github: 'GitHub', 'claude-bau': 'Claude: plans and builds', claude: 'Claude: reviews', codex: 'Codex', agy: 'agy (Antigravity)' },
        wozu: { github: 'Pull requests, CI and merge', 'claude-bau': 'Sessions plan and build with this login.', claude: 'A login of its own for Claude as reviewer.', codex: 'Codex as reviewer.', agy: 'agy as reviewer.' },
        claudeAls: 'Plans, builds and reviews.', als: (a) => `Applies to the session user ${a}.`,
        zustand: { bereit: 'connected', offen: 'not logged in', nicht_installiert: 'not installed', nicht_pruefbar: 'not checkable' },
        nichtPruefbar: 'There is already a login here that is not valid right now, or the check itself failed. A network failure is possible too.', neuAnmelden: 'Log in again in a terminal', fensterOffen: 'The window is open on the screen of this machine. Afterwards click “Check again” here.', oderBefehl: 'Or in a terminal yourself:',
        installieren: 'Install it first:', erstEintragen: 'First add it in the settings under “Who reviews the plans?” and save. Then this command in a terminal installs and connects it:', imTerminal: 'In a terminal:',
        anmelden: 'Log in', abbrechen: 'Cancel', startet: 'Starting the login …', prueft: 'Checking …',
        oeffnen: 'Open login page', geraet: 'Enter this code there:', einfuegen: 'Log in there, then paste the code it shows here:', senden: 'Send code',
        bis: (z) => `Open until ${z}. Log in only if you started this yourself just now.`,
        fertig: 'Connected.', setup_git: 'The git login via gh is still open. In a terminal:',
        ende: { abgelehnt: 'The login was not accepted. Please log in again.', zeitlimit: 'Time is up. Please log in again.', abgebrochen: 'Login cancelled.', fehler: 'The login failed. Please try again or log in from a terminal.' },
        konflikt: 'Not possible right now: another login is running, there is a login here by now, or an update of the AI programs is pending.', keinFenster: 'The window is already open, cannot be opened, or an update of the AI programs is pending. Otherwise run the command in a terminal yourself.',
        ungueltig: 'That was not accepted. Check the code you pasted and try again.',
        youtrack: (vor) => `Last fetched ${vor} ago.`, youtrackFehlt: 'No recent fetch. The token is in ~/.config/dirigent/env on the line YOUTRACK_TOKEN=…; then restart:',
        lokalDa: 'reachable', lokalFehlt: 'not set up', lokalOhne: 'Enter an address in the settings.', einstellungen: 'Go to settings', verweis: 'Whether the providers are logged in is shown under', verweisLink: 'Connections',
      },
      prueferInfo: {
        reihenfolge: 'The first reviewer in the list that answers counts; the others are fallbacks. Claude needs a different model than the planner.',
        ersatz: 'If it is down, the plan reviewers from the list below take over in order and then decide on merges too.',
        leer: 'No reviewer set: the session has the plan reviewed by a subagent of its own.',
        fable: 'Claude model "fable": not included in every plan; then each review costs extra, without asking.',
      },
    },
  };
  const T = STRINGS[LANG];

  const SVG_NS = 'http://www.w3.org/2000/svg';

  function sichereUrl(u) {
    if (typeof u !== 'string' || !u) return null;
    try {
      const p = new URL(u, window.location.origin);
      return p.protocol === 'http:' || p.protocol === 'https:' ? p.href : null;
    } catch {
      return null;
    }
  }

  function el(tag, attrs, ...children) {
    const node = document.createElement(tag);
    if (attrs) {
      for (const [k, v] of Object.entries(attrs)) {
        if (v === undefined || v === null || v === false) continue;
        if (k === 'class') node.className = String(v);
        else if (k === 'href') node.setAttribute('href', sichereUrl(String(v)) ?? '#');
        else if (k.startsWith('on') && typeof v === 'function') node.addEventListener(k.slice(2), v);
        else if (k === 'value' || k === 'checked' || k === 'disabled') node[k] = v;
        else node.setAttribute(k, v === true ? '' : String(v));
      }
    }
    for (const c of children.flat(Infinity)) {
      if (c === undefined || c === null || c === false) continue;
      node.appendChild(typeof c === 'object' && 'nodeType' in c ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  function svgEl(tag, attrs, ...children) {
    const node = document.createElementNS(SVG_NS, tag);
    if (attrs) for (const [k, v] of Object.entries(attrs)) if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    for (const c of children.flat(Infinity)) {
      if (c !== undefined && c !== null) node.appendChild(typeof c === 'object' && 'nodeType' in c ? c : document.createTextNode(String(c)));
    }
    return node;
  }

  const fmtZahl = (n, dec = 0) =>
    typeof n === 'number' && Number.isFinite(n)
      ? n.toLocaleString(LOCALE, { maximumFractionDigits: dec, minimumFractionDigits: dec })
      : '–';
  const fmtKurz = (n) => (typeof n === 'number' && Number.isFinite(n) ? n.toLocaleString(LOCALE, { notation: 'compact', maximumFractionDigits: 1 }) : '–');
  const fmtUsd = (n, dec = 4) => (typeof n === 'number' && Number.isFinite(n) ? `$${n.toLocaleString(LOCALE, { minimumFractionDigits: 2, maximumFractionDigits: dec })}` : '–');
  const fmtDauer = (s) => {
    if (typeof s !== 'number' || !Number.isFinite(s)) return '–';
    if (s < 60) return `${Math.floor(s)} s`;
    const m = Math.floor(s / 60);
    return m < 60 ? `${m} min` : `${Math.floor(m / 60)} h ${m % 60} m`;
  };
  const fmtVor = (iso) => {
    if (!iso) return '–';
    const ms = Date.now() - Date.parse(iso);
    return Number.isFinite(ms) && ms >= 0 ? fmtDauer(ms / 1000) : '–';
  };
  const fmtZeit = (iso) => {
    if (!iso) return '–';
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? '–' : d.toLocaleTimeString(LOCALE, { hour: '2-digit', minute: '2-digit', second: '2-digit' });
  };
  // Uhrzeit, an einem anderen Tag mit Wochentag und Datum.
  const fmtWann = (iso) => {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return '–';
    const tag = d.toDateString() === new Date().toDateString() ? {} : { weekday: 'short', day: 'numeric', month: 'numeric' };
    return d.toLocaleString(LOCALE, { ...tag, hour: '2-digit', minute: '2-digit' });
  };
  const TABS = ['uebersicht', 'auswertung', 'anhalten', 'verbindungen', 'einstellungen'];
  const mitEinstellungen = (tab) => tab === 'anhalten' || tab === 'einstellungen'; // lesen dieselben Daten von /api/einstellungen
  function aktTab() {
    const h = window.location.hash.replace(/^#/, '');
    return TABS.includes(h) ? h : 'uebersicht';
  }

  let letzterStand = null;
  let letzterAbrufMs = 0;
  let netzFehler = '';
  let pollTimer = null;
  let pollAktiv = false;

  // Einstellungs-Zustand
  let einstellungenDaten = null;
  let einstellungenEntwurf = null;
  let einstellungenFehler = '';
  let einstellungenMeldung = '';
  let einstellungenKonflikt = false;
  let einstellungenSpeichert = false;
  // Modell-Angebot: eigener Zustand und eigener Knoten. Ein spätes Angebot füllt nur die Modell-Listen und die Statuszeile,
  // baut das Formular nicht neu auf und setzt damit keinen bearbeiteten Entwurf zurück.
  let modellAngebot = null;
  const angebotNode = el('div', { class: 'kpi-sub' });
  // Freigabe-Aktionen (Datei-Tracker der Demo und GitHub): je Ticket ein eigener Knoten in seiner Karte, neu gebaut nur bei neuen Daten.
  // Entwürfe je Frage-ID und aufgeklappte Teile überstehen auch diesen Neubau; den Fokus stellt render() nach dem Umhängen wieder her.
  // ghNode: Abschnitt „GitHub“ (Neu/Gestartet), aus derselben Antwort von /api/offen gebaut.
  const aktionen = new Map();
  let offeneFragen = []; // die Fragen selbst, aus derselben Antwort
  const ghNode = el('div');
  let offenRoh = '';
  let aktionMeldung = '';
  let ladeFehler = ''; // letzter Fehler von /api/offen; verschwindet mit dem nächsten guten Abruf
  let ghMeldung = '';
  let aktionLaeuft = false;
  const entwuerfe = new Map();
  const aufgeklappt = new Set();
  // Bei YouTrack keine Abfrage (Routen dort 404); entscheiden über die Freigabe tut dort die YouTrack-App.
  const aktionenAn = () => SCHREIBBAR && !!letzterStand?.dirigent?.tracker_typ && letzterStand.dirigent.tracker_typ !== 'youtrack';
  // Kapazität: eigener Entwurf und eigener Speichervorgang, gleiche Revision wie die Rollen
  let kapEntwurf = null;
  let kapBauPeak = '';
  let kapBegruendung = [];
  let kapRechnet = false;
  let kapSpeichert = false;
  let mergeEntwurf = null; // 'github' | 'dirigent' | 'selbst'
  let mergeSpeichert = false;
  let nachEntwurf = null; // 'fertig' | 'workflow:<datei>' | 'umgebung:<name>'
  let bereicheEntwurf = null; // null = wie gespeichert, sonst [{ name, muster }], muster je Zeile eines
  let bereicheInfo = null; // null | 'laedt' | 'fehler' | { gespeichert, vorschlaege }
  let meldungBeiBereichen = false; // Meldung des letzten Speicherns steht in der Karte statt oben auf der Seite
  let verb = null; // null | 'laedt' | { fehler } | Antwort von /api/verbindungen
  let verbMeldung = '';
  let verbSendet = false;
  let verbFenster = ''; // Ziel, für das diese Seite zuletzt ein Terminalfenster geöffnet hat
  let verbTimer = null;
  let programme = null; // null | { fehler } | Antwort von /api/werkzeuge
  let progMeldung = '';
  let progSendet = false;
  let progTimer = null;
  const progNeues = new Map(); // „claude 2.1.358“ → Text der Änderungen, null = nicht lesbar, '…' = wird geholt
  let verbId = ''; // Anmeldung, die diese Seite laufen sah: Nur deren Ergebnis zeigt sie an
  let deployZiele = null; // null | 'laedt' | 'fehler' | { workflows, umgebungen }

  // Update-UI-Zustand
  let updateAktionLaeuft = false;
  let updateUiFehler = '';

  const root = document.getElementById('app');

  // Was auf dich wartet. /stand.json und /api/offen sind nicht gleich alt: Eine neue Frage, deren Ticket der Stand noch nicht als blockiert
  // kennt, bekommt trotzdem ihre Karte (bis zum nächsten Takt ohne Link).
  function wartende(s, offen) {
    const blockiert = (s?.wartend ?? []).filter((w) => w.art === 'blockiert');
    const da = new Set(blockiert.map((w) => w.ticket));
    return [...blockiert, ...offen.filter((o) => !da.has(o.ticket)).map((o) => ({
      ticket: o.ticket, titel: o.titel, url: null, pr: null, plan_version: o.plan_version, schritt: o.plan ? 'freigabe' : null,
      blockiert_art: 'frage', blockiert_grund: o.text.slice(0, 240),
    }))];
  }

  function renderHeader() {
    const tab = aktTab();
    const d = letzterStand?.dirigent;
    const tickMs = d?.letzter_tick_am ? Date.parse(d.letzter_tick_am) : NaN;
    const tickAlterS = Number.isFinite(tickMs) ? Math.max(0, Math.floor((Date.now() - tickMs) / 1000)) : null;
    const blockiertAnz = wartende(letzterStand, offeneFragen).length;
    document.title = `${d?.pruefer_hinweise?.length ? '⚠ ' : ''}${blockiertAnz > 0 ? `(${blockiertAnz}) ` : ''}dirigent`;

    const laeuftAnz = letzterStand?.laeufe.length ?? 0;
    const istUebersicht = tab === 'uebersicht';

    let badgeCls = 'pill';
    let badgeTxt = '…';
    if (netzFehler) {
      badgeCls = 'pill err';
      badgeTxt = `${T.offline}${letzterAbrufMs ? ` (${fmtZeit(new Date(letzterAbrufMs).toISOString())})` : ''}`;
    } else if (letzterStand) {
      const alt = tickAlterS !== null && tickAlterS > 90;
      badgeCls = alt ? 'pill warn' : 'pill ok';
      badgeTxt = alt ? T.stale(tickAlterS) : `${T.live}${tickAlterS === null ? '' : `, ${T.takt(fmtDauer(tickAlterS))}`}`;
    }

    return el(
      'header',
      null,
      el(
        'div',
        { class: 'top' },
        el('div', { class: 'brand' }, el(istUebersicht ? 'strong' : 'h1', null, 'dirigent'), d?.demo ? el('span', { class: 'pill warn' }, T.demo) : null),
        el(
          'nav',
          { class: 'tabs' },
          TABS.map((id) =>
            el(
              'button',
              {
                type: 'button',
                class: `tab${tab === id ? ' active' : ''}`,
                'aria-current': tab === id ? 'page' : null,
                'data-key': `tab:${id}`,
                onclick: () => {
                  window.location.hash = `#${id}`;
                  if (mitEinstellungen(id) && SCHREIBBAR && !einstellungenDaten) void ladeEinstellungen();
                  render();
                },
              },
              T.tabs[id],
            ),
          ),
        ),
        el(
          'div',
          { class: 'meta-bar' },
          !istUebersicht && blockiertAnz ? el('a', { class: 'pill warn', href: '#uebersicht', 'data-key': 'blockiert' }, T.satz.wartet(blockiertAnz)) : null,
          el('span', { class: badgeCls }, el('span', { class: 'punkt', 'aria-hidden': 'true' }), badgeTxt),
        ),
      ),
      istUebersicht && letzterStand ? el('h1', { class: 'satz' }, T.satz.wartet(blockiertAnz), el('span', { class: 'muted' }, `, ${T.satz.laeuft(laeuftAnz)}`)) : null,
    );
  }

  // Offen oder zu übersteht den Neubau alle 5 s in `aufgeklappt`, der Fokus über data-key (haltFokus).
  function klapp(key, titel, ...inhalt) {
    const d = el('details', { ontoggle: () => (d.open ? aufgeklappt.add(key) : aufgeklappt.delete(key)) }, el('summary', { 'data-key': key }, titel), ...inhalt);
    d.open = aufgeklappt.has(key);
    return d;
  }
  const link = (key, url, ...text) => el('a', { href: url, target: '_blank', rel: 'noreferrer', 'data-key': key }, ...text);
  // „A · B · C“ ohne die leeren Teile.
  const reihe = (...teile) => teile.filter((t) => t !== null && t !== undefined && t !== '').flatMap((t, i) => (i ? [' · ', t] : [t]));

  // ponytail: liest die Ticket-Nummer als ganzes Wort aus dem Grund-Text (PROJ-1 trifft nicht PROJ-15); ein eigenes Feld erst, wenn es
  // noch jemand braucht. Zählt nur, wer direkt auf das Ticket wartet.
  const wartenAuf = (id, zurueck) => zurueck.filter((z) => z.grund.split(/[^\p{L}\p{N}_-]+/u).includes(id)).length;
  // ponytail: ordnet den Text des Dienstes (texte.ts, beide Sprachen) nach Stichworten; Unbekanntes zählt als „sonst“.
  const GRUENDE = [['bauplatz', /max_bau/], ['ram', /GB RAM/], ['ticket', /Vorgänger|predecessor/], ['datei', /^(wartet auf|waiting for) /], ['limit', /limit/i], ['sonst', /^/]];
  const grundArt = (grund) => GRUENDE.find(([, muster]) => muster.test(grund))[0];

  // Schritte eines Tickets. merge heißt im Dienst „ist gemergt“: Danach steht nur noch der Deploy aus, falls dirigent darauf wartet.
  const SCHRITT = new Map([['neu', 0], ['plan', 0], ['freigabe', 0], ['auto', 0], ['bau', 1], ['review', 2], ['merge', 3]]);
  function schrittLeiste(schritt, art = '', nacharbeit = false) {
    const akt = SCHRITT.get(schritt);
    if (akt === undefined) return null;
    const namen = letzterStand.dirigent.staging_aktiv ? T.schritte : T.schritte.slice(0, 3);
    return el('ol', { class: `schritte ${art}`, 'aria-label': T.schritteTitel }, namen.map((name, i) =>
      el('li', { class: i < akt ? 'fertig' : i === akt ? 'aktiv' : '', 'aria-current': i === akt ? 'step' : null },
        i < akt ? '✓ ' : i === akt ? (art === 'haelt' ? '‖ ' : '● ') : '○ ', name, i === akt && nacharbeit ? ` (${T.lauf.nacharbeit})` : null)));
  }

  // Schlüssel in T.wartet und T.wartet.zahl.
  function wartetArt(w) {
    if (w.blockiert_art === 'frage') return w.schritt === 'freigabe' ? 'plan' : 'frage';
    return w.blockiert_art === 'angehalten' ? 'angehalten' : 'blockiert';
  }
  const wartetSeit = (w) => w.blockiert_am ?? (w.phase === 'blocked' ? w.phase_seit : null);
  const wartetInfo = (w, n) => el('p', { class: 'kpi-sub' }, reihe(
    w.ticket,
    w.plan_version !== null ? `Plan v${w.plan_version}` : null,
    w.pr ? link(`w:${w.ticket}:pr`, w.pr, 'PR') : null,
    n ? el('strong', null, T.wartet.darauf(n)) : null,
  ));
  const wartetPill = (w) => el('span', { class: `pill ${w.blockiert_art === 'frage' ? 'frage' : 'warn'}` }, T.wartet[wartetArt(w)]);
  const aufteilung = (liste) => ['plan', 'frage', 'angehalten', 'blockiert'].map((art) => [art, liste.filter((w) => wartetArt(w) === art).length]).filter(([, n]) => n).map(([art, n]) => T.wartet.zahl[art](n)).join(' · ');
  const wartetZeit = (w) => (wartetSeit(w) ? el('span', { class: 'kpi-sub' }, `${T.seit} ${fmtVor(wartetSeit(w))}`) : null);

  const wartetSchritt = (w) => (w.schritt === 'freigabe' ? null : schrittLeiste(w.schritt, 'haelt')); // bei Planfragen nennt die Marke den Schritt schon

  function karteWartet(w, n) {
    return el(
      'article',
      { class: 'card karte' },
      el('div', { class: 'row-head' }, wartetPill(w), wartetZeit(w)),
      el('h3', null, link(`w:${w.ticket}`, w.url, w.titel)),
      el('p', { class: 'grund' }, w.blockiert_grund ?? T.wartet.ohneGrund),
      wartetSchritt(w),
      wartetInfo(w, n),
      letzterStand.dirigent.tracker_typ === 'youtrack' ? el('a', { class: 'btn primary', href: w.url, target: '_blank', rel: 'noreferrer', 'data-key': `w:${w.ticket}:auf` }, T.wartet.inYoutrack) : null,
      aktionen.get(w.ticket),
    );
  }

  // Ab vier Wartenden: alle als Zeile, Titel und Grund je einzeilig (schmaler Schirm: zweizeilig); ein Klick auf den Grund zeigt beide ganz, dazu die Entscheidung.
  const zeileWartet = ({ w, n }) => el(
    'li',
    { class: 'zeile wartend' },
    el('div', { class: 'row-head' }, el('h3', { class: 'kurz' }, link(`w:${w.ticket}`, w.url, w.titel)), el('span', { class: 'row-actions' }, wartetPill(w), wartetZeit(w))),
    el('div', { class: 'lauf' },
      klapp(`wartet:${w.ticket}`, el('span', { class: 'grund kurz' }, w.blockiert_grund ?? T.wartet.ohneGrund), wartetSchritt(w), wartetInfo(w, 0), aktionen.get(w.ticket)),
      n ? el('strong', { class: 'kpi-sub' }, T.wartet.darauf(n)) : null),
  );

  function abschnittWartet(s) {
    const liste = wartende(s, offeneFragen).map((w) => ({ w, n: wartenAuf(w.ticket, s.zurueckgehalten) }))
      .sort((a, b) => b.n - a.n || (Date.parse(wartetSeit(a.w)) || Infinity) - (Date.parse(wartetSeit(b.w)) || Infinity) || 0);
    if (!liste.length && !aktionMeldung) return null; // der Satz im Kopf sagt es schon
    return el(
      'section',
      null,
      el('h2', null, T.wartet.titel, ' ', el('span', { class: 'kpi-sub' }, aufteilung(liste.map(({ w }) => w)))),
      aktionMeldung ? el('div', { class: `banner ${aktionMeldung === T.aktion.gesendet ? 'ok' : 'warn'}`, role: 'status' }, aktionMeldung) : null,
      aktionenAn() && !schluessel && s.dirigent.tracker_typ !== 'github' ? el('div', { class: 'banner warn' }, T.schluesselHinweis) : null,
      liste.length <= 3
        ? el('div', { class: 'karten' }, liste.map(({ w, n }) => karteWartet(w, n)))
        : el('div', { class: 'card' },
            el('ul', { class: 'zeilen' }, liste.slice(0, 8).map(zeileWartet)),
            liste.length > 8 ? klapp('wartet', T.wartet.weitere(liste.length - 8), el('ul', { class: 'zeilen' }, liste.slice(8).map(zeileWartet))) : null),
    );
  }

  const gb = (n, dec = 1) => (typeof n === 'number' ? `${fmtZahl(n, dec)} GB` : '–');

  function zeileLauf(l) {
    const L = T.lauf;
    const still = Math.floor((Date.now() - Date.parse(l.letzte_aktivitaet)) / 60_000);
    return el(
      'li',
      { class: 'zeile' },
      el('h3', null, link(`l:${l.ticket}`, l.url, l.titel)),
      el('div', { class: 'lauf' },
        // Lange Testläufe sind still: ab 5 min nur ein neutraler Satz, den echten Hänger entscheidet haenger_min im Dienst.
        klapp(`l:${l.ticket}:mehr`,
          el('span', { class: 'tut' }, el('strong', null, l.taetigkeit ? T.taetigkeit[l.taetigkeit] ?? T.taetigkeit.werkzeug : L.beginnt), `, ${still >= 5 ? L.still(still) : L.meldung(fmtVor(l.letzte_aktivitaet))}`),
          el('p', { class: 'kpi-sub' }, reihe(
            `${T.anbieterNamen[l.anbieter] ?? l.anbieter}: ${l.modell}${l.effort ? ` (${l.effort})` : ''}`,
            l.plan_version !== null ? `Plan v${l.plan_version}` : null,
            l.pr ? link(`l:${l.ticket}:pr`, l.pr, 'PR') : null,
            `${L.cache}: ${fmtKurz(l.cache_ticket)}`,
            `${L.kosten}: ${fmtUsd(l.kosten_usd_lauf)}`,
            `${L.ram}: ${gb(l.ram_peak_gb)}, Swap: ${gb(l.swap_peak_gb)}`,
          ))),
        schrittLeiste(l.schritt, 'laeuft', l.nacharbeit),
        el('p', { class: 'kpi-sub' }, reihe(l.ticket, L.dauer(fmtDauer(l.laufzeit_s)), L.tokens(fmtKurz(l.tokens_lauf), fmtKurz(l.tokens_ticket))))),
    );
  }

  function abschnittLaeuft(s) {
    const L = T.lauf;
    const inArbeit = new Set(s.laeufe.map((l) => l.ticket));
    const review = s.wartend.filter((w) => w.art !== 'blockiert' && !inArbeit.has(w.ticket));
    const ohne = review.filter((w) => !SCHRITT.has(w.schritt));
    const zeilen = [
      ...s.laeufe.map(zeileLauf),
      ...review.filter((w) => SCHRITT.has(w.schritt)).map((w) => el(
        'li',
        { class: 'zeile' },
        el('h3', null, link(`r:${w.ticket}`, w.url, w.titel)),
        el('div', { class: 'lauf' },
          el('span', { class: 'tut' }, w.merge_selbst ? L.mergeDu : L.review[w.schritt]),
          schrittLeiste(w.schritt),
          el('p', { class: 'kpi-sub' }, reihe(w.ticket, w.phase_seit ? `${T.seit} ${fmtVor(w.phase_seit)}` : null, w.pr ? link(`r:${w.ticket}:pr`, w.pr, 'PR') : null))),
      )),
    ];
    return el(
      'section',
      null,
      el('h2', null, L.titel),
      el(
        'div',
        { class: 'card' },
        s.laeufe.length ? null : el('p', { class: 'muted' }, L.keine),
        zeilen.length ? el('ul', { class: 'zeilen' }, zeilen) : null,
        ohne.length ? el('p', { class: 'kpi-sub' }, `${L.ohneStand}: `, reihe(...ohne.map((w) => link(`r:${w.ticket}`, w.url, w.ticket)))) : null,
      ),
    );
  }

  // Sieben kleine Balken, heute hervorgehoben; die Werte stehen als Text im Namen und je Balken im Titel.
  function balken(tage, feld, name) {
    const max = Math.max(1, ...tage.map((t) => t[feld] ?? 0));
    const wert = (t) => `${t.tag.slice(8)}.${t.tag.slice(5, 7)}.: ${fmtKurz(t[feld])}`;
    return svgEl('svg', { viewBox: '0 0 138 30', width: 138, height: 30, class: 'chart-svg', role: 'img', 'aria-label': `${name}, ${T.heute.tage7}: ${tage.map(wert).join(', ')}` },
      tage.map((t, i) => {
        const h = Math.max(2, Math.round(((t[feld] ?? 0) / max) * 30));
        return svgEl('rect', { x: i * 20, y: 30 - h, width: 18, height: h, rx: 2, class: i === tage.length - 1 ? 'chart-bar-ok' : 'chart-bar-alt' }, svgEl('title', null, wert(t)));
      }));
  }

  function abschnittHeute(s) {
    const H = T.heute;
    const tage = s.auswertung.tage_7;
    const t = tage.at(-1);
    const kachel = (name, wert, ...rest) => el('div', { class: 'card' }, el('div', { class: 'kpi-label' }, name), el('div', { class: 'kpi-val' }, wert), ...rest);
    const lim = s.limit;
    const fenster = lim.fenster?.length ? lim.fenster : lim.letztes_ereignis ? [lim.letztes_ereignis] : [];
    return el(
      'section',
      null,
      el('h2', null, H.titel),
      el(
        'div',
        { class: 'grid' },
        kachel(H.fertig, fmtZahl(t.fertig), balken(tage, 'fertig', H.fertig)),
        kachel(H.tokens, t.laeufe ? fmtKurz(t.tokens_summe) : '0', balken(tage, 'tokens_summe', H.tokens)),
        kachel(H.kosten, t.laeufe ? fmtUsd(t.kosten_usd, 2) : fmtUsd(0, 2),
          el('div', { class: 'kpi-sub' }, !t.laeufe ? H.ohneLaeufe : t.kosten_laeufe < t.laeufe ? H.erfasst(t.kosten_laeufe, t.laeufe) : H.laeufe(t.laeufe))),
        el('div', { class: 'card' },
          el('div', { class: 'kpi-label' }, T.limit.titel),
          fenster.length ? fenster.map((f) => {
            const name = T.limit.fenster[f.limit_typ] ?? f.limit_typ ?? T.limit.titel;
            const voll = f.auslastung === null ? null : `${fmtZahl(f.auslastung * 100)} %`;
            return el('div', { class: 'fenster' },
              el('div', { class: 'row-head' }, name, voll ? el('strong', null, voll) : null),
              voll ? el('meter', { class: 'bar', min: 0, max: 1, value: f.auslastung, 'aria-label': `${name}: ${voll}` }) : null,
              el('div', { class: 'kpi-sub' }, reihe(f.status === 'allowed_warning' ? T.limit.warnung : null, f.resets_at ? `${T.limit.reset} ${fmtWann(f.resets_at)}` : null)));
          }) : el('p', { class: 'muted' }, T.limit.keins)),
      ),
    );
  }

  function abschnittNaechstes(s) {
    const N = T.naechstes;
    const z = s.zurueckgehalten;
    if (!z.length) return null;
    const zahl = GRUENDE.map(([art]) => [art, z.filter((x) => grundArt(x.grund) === art).length]).filter(([, n]) => n);
    return el(
      'section',
      null,
      el('h2', null, N.titel),
      el('div', { class: 'card' },
        el('ul', { class: 'gruende' }, zahl.map(([art, n]) => el('li', null, el('strong', null, fmtZahl(n)), ` ${N.warten(n)} ${N.gruende[art]}`))),
        klapp('naechstes', N.liste(z.length), el('ul', { class: 'kpi-sub' }, z.map((x) => el('li', null, el('strong', null, x.ticket), `: ${x.grund}`))))),
    );
  }

  const updateRuhig = (up) => ['aktuell', 'unbekannt'].includes(up?.status ?? 'unbekannt');
  const updateKnopf = (pfad, text, laeuft, primary = false) => el('button', {
    type: 'button', class: primary ? 'btn primary' : 'btn', disabled: updateAktionLaeuft, 'data-key': pfad, onclick: () => void rufeUpdateApi(pfad),
  }, updateAktionLaeuft ? laeuft : text);
  const updatePruefen = () => updateKnopf('/api/update/pruefen', T.update.pruefen, T.update.prueft);

  // Eine Zeile, solange ein Update eine Handlung braucht oder läuft; Fehlertext, Prüfungen und Commits stehen im Aufklappbaren.
  function zeileUpdate(up) {
    const sha = up.aktuell_sha ? `${up.aktuell_sha.slice(0, 8)}${up.ziel_sha && up.ziel_sha !== up.aktuell_sha ? ` → ${up.ziel_sha.slice(0, 8)}` : ''}` : null;
    const pruefungen = (up.pruefungen ?? []).map((p) => `${p.ok ? '✓' : '✗'} ${p.name}`).join(', ');
    return el(
      'div',
      { class: `banner update ${['fehler', 'rollback', 'rollback_fehler', 'divergiert'].includes(up.status) ? 'err' : 'warn'}` },
      el('span', null, el('strong', null, `${T.update.titel}: `), reihe(T.update.stati[up.status] ?? up.status, up.commits_hinterher ? T.update.commits(up.commits_hinterher) : null)),
      klapp('update', T.update.mehr,
        el('p', { class: 'mono' }, reihe(sha, pruefungen)),
        up.fehler ? el('p', { class: 'mono' }, up.fehler) : null,
        up.commits?.length ? el('ul', { class: 'mono' }, up.commits.map((c) => el('li', null, c))) : null),
      ['pruefe', 'warte_auf_drain', 'wende_an'].includes(up.status) ? null : !SCHREIBBAR ? el('p', { class: 'kpi-sub' }, T.update.nurLokal) : el('div', { class: 'row-actions' }, updatePruefen(), up.status === 'verfuegbar' ? updateKnopf('/api/update/starten', T.update.starten, T.update.startet, true) : null),
    );
  }

  // Ein Prüfer fällt aus (src/pruefer.ts prueferHinweise). Die Seite baut sich alle 5 s neu auf: Die Verzögerung im Minus lässt die drei Pulse
  // seit dem ersten Erscheinen weiterlaufen, statt sie jedes Mal neu zu beginnen.
  const hinweisSeit = new Map();
  function prueferAusfall(s) {
    const A = T.ausfall;
    const name = (p) => [T.anbieterNamen[p.anbieter] ?? p.anbieter, p.modell].filter(Boolean).join(', ');
    const liste = (s.dirigent.pruefer_hinweise ?? []).map((h) => [`${h.rolle}:${name(h)}:${h.ersatz ? '' : 'keiner'}`, h]);
    for (const key of hinweisSeit.keys()) if (!liste.some(([k]) => k === key)) hinweisSeit.delete(key);
    return liste.length ? el('section', null, liste.map(([key, h]) => {
      if (!hinweisSeit.has(key)) hinweisSeit.set(key, Date.now());
      const zeit = h.bis ? A.bis(fmtWann(h.bis)) : h.wieder ? A.wieder(h.wieder) : null;
      const node = el('div', { class: `banner ausfall ${h.ersatz ? 'warn' : 'err'}` },
        el('span', null, el('strong', null, `${A.rolle[h.rolle]} ${name(h)}: ${h.limit ? A.limit : A.stumm}`), zeit ? `, ${zeit}` : null, '. ', h.ersatz ? A.ersatz[h.rolle](name(h.ersatz)) : A.keiner[h.rolle]),
        SCHREIBBAR ? el('button', { type: 'button', class: 'btn', 'data-key': `ausfall:${h.rolle}`, onclick: () => void zuPruefer(`rolle-${h.rolle}`) }, A.knopf) : null);
      node.style.animationDelay = `${hinweisSeit.get(key) - Date.now()}ms`;
      return node;
    })) : null;
  }
  async function zuPruefer(id) {
    window.location.hash = '#einstellungen';
    if (!einstellungenDaten) await ladeEinstellungen();
    setTimeout(() => document.getElementById(id)?.scrollIntoView(), 0); // nach dem Neubau durch hashchange
  }

  function probleme(s) {
    const { dirigent: d, kapazitaet: k, limit: { bremse } } = s;
    const up = d.update;
    const ram = typeof k.ram_frei_gb === 'number' && typeof k.min_ram_gb === 'number' && k.ram_frei_gb < k.min_ram_gb;
    const liste = [
      // Die Meldungen des Dienstes nennen Drain, ungültige Konfiguration, Abo-Pause, Abo-Stopp und zu wenig Platz schon selbst;
      // den Update-Fehler darin zeigt die Update-Zeile.
      ...(d.meldungen ?? []).filter((m) => !up?.fehler || !m.includes(up.fehler)).map((m) => el('div', { class: `banner ${d.konfig_gueltig ? 'warn' : 'err'}` }, m)),
      ram ? el('div', { class: 'banner warn' }, T.technik.ramKnapp(gb(k.ram_frei_gb), gb(k.min_ram_gb))) : null,
      bremse?.stufe === 'drossel' ? el('div', { class: 'banner warn' }, T.limit.drossel(bremse.max_parallel_effektiv), bremse.bis ? ` ${T.limit.bis(fmtWann(bremse.bis))}` : null) : null,
      up && !updateRuhig(up) && !d.demo ? zeileUpdate(up) : null, // die Demo aktualisiert sich nicht
      updateUiFehler ? el('div', { class: 'banner err' }, `${T.update.titel}: ${updateUiFehler}`) : null,
    ].filter(Boolean);
    return liste.length ? el('section', null, liste) : null;
  }

  const neuer = (a, b) => a.localeCompare(b, 'en', { numeric: true }) > 0; // Versionen x.y.z
  function fusszeile(s) {
    const { dirigent: d, kapazitaet: k } = s;
    const X = T.technik;
    const W = T.werkzeuge;
    return el(
      'footer',
      { class: 'fuss' },
      el('p', null, reihe(
        X.sessions(fmtZahl(k.laeufe_aktiv), fmtZahl(k.max_parallel)), X.bau(fmtZahl(k.bau_aktiv), fmtZahl(k.max_bau)), X.ram(gb(k.ram_frei_gb)), X.platz(gb(k.platz_frei_gb)),
        `dirigent ${d.release} (${d.version})`,
      )),
      d.werkzeuge?.length ? el('p', null, `${W.titel}: `, reihe(...d.werkzeuge.map((w) => el('span', null,
        `${w.name}${w.session_benutzer ? ` (${W.session})` : ''} ${w.version ?? ''}`,
        w.stand === 'ok' ? null : ` (${W.getestet} ${w.geprueft})`,
        W[w.stand] ? [' ', el('span', { class: 'pill warn' }, W[w.stand])] : null,
        w.neueste && w.version && neuer(w.neueste, w.version) ? [' ', el('a', { href: '#verbindungen', 'data-key': `neu:${w.name}` }, `${W.neu} ${w.neueste}`)] : null)))) : null,
      !d.demo && updateRuhig(d.update) ? el('p', null, reihe(`${T.update.titel}: ${T.update.stati[d.update?.status ?? 'unbekannt']}`, SCHREIBBAR ? updatePruefen() : null)) : null,
    );
  }

  // zuletzt_fertig reicht über die ganze Laufzeit: Wer je ein Ticket fertig hatte, sieht den Hinweis nie wieder.
  const nochKeinTicket = (s) => ![s.laeufe, s.wartend, s.zurueckgehalten, s.auswertung.zuletzt_fertig].some((l) => l.length) && !s.auswertung.tage_7.some((t) => t.tickets);

  function renderUebersicht(s) {
    return [
      prueferAusfall(s),
      probleme(s),
      nochKeinTicket(s) ? el('div', { class: 'banner' }, `${T.anhalten.erstes} `, el('a', { href: '#anhalten', 'data-key': 'erstes' }, T.anhalten.oeffnen)) : null,
      abschnittWartet(s),
      abschnittLaeuft(s),
      s.dirigent.tracker_typ === 'github' && aktionenAn()
        ? el('section', null, el('h2', null, T.aktion.gh.titel), schluessel ? el('div', { class: 'card' }, ghNode) : el('div', { class: 'banner warn' }, T.schluesselHinweis))
        : null,
      abschnittHeute(s),
      abschnittNaechstes(s),
      fusszeile(s),
    ];
  }

  // Kopfzeile und Zeilen einer Tabelle: erste Spalte Text, der Rest Zahlen.
  const tabelle = (spalten, zeilen) => el('div', { class: 'scroll' }, el('table', null,
    el('thead', null, el('tr', null, spalten.map((h, i) => el('th', { class: i ? 'num' : null }, h)))),
    el('tbody', null, zeilen.map((z) => el('tr', null, z.map((x, i) => el('td', { class: i ? 'num' : null }, x)))))));

  const STUFEN = ['plan', 'wartet', 'bau', 'review', 'merge']; // Zuordnung der Phasen: src/status.ts
  const stufenText = (s) => STUFEN.filter((k) => s[k]).map((k) => `${T.ausw.stufen[k]} ${fmtDauer(s[k])}`).join(' · ');
  const summeStufen = (s) => STUFEN.reduce((a, k) => a + s[k], 0);

  // Anteile der Stufen als ein Balken, bei jedem Ticket gleich breit; die Dauer steht daneben als Text.
  function stufenBalken(s) {
    const alle = summeStufen(s) || 1;
    let x = 0;
    return svgEl('svg', { viewBox: '0 0 100 10', preserveAspectRatio: 'none', class: 'stufen', role: 'img', 'aria-label': stufenText(s) }, STUFEN.filter((k) => s[k]).map((k) => {
      const b = (s[k] / alle) * 100;
      const teil = svgEl('rect', { x, y: 0, width: Math.max(b - 0.7, 0.5), height: 10, class: `st-${k}` }, svgEl('title', null, `${T.ausw.stufen[k]}: ${fmtDauer(s[k])}`));
      x += b;
      return teil;
    }));
  }

  // „~“, sobald ein Lauf ohne belegte Kosten in der Summe steckt.
  const kostenText = (b) => (b.kosten_usd === null ? '–' : `${b.kosten_sicher ? '' : '~'}${fmtUsd(b.kosten_usd, 2)}`);

  function zeileTicket(t, stand) {
    const A = T.ausw;
    const b = t.bilanz;
    const p = b.kosten_je_phase_usd;
    const key = `a:${t.fertig_am ?? ''}:${t.ticket}`; // wieder geöffnet steht ein Ticket in beiden Listen
    return el(
      'li',
      { class: 'zeile ticket' },
      el('div', null,
        el('h3', null, link(key, t.url, t.titel ?? t.ticket)),
        el('div', { class: 'zusatz' }, el('p', { class: 'kpi-sub' }, reihe(t.titel ? t.ticket : null, stand, t.pr ? link(`${key}:pr`, t.pr, 'PR') : null)),
        klapp(`${key}:mehr`, A.mehr, el('ul', { class: 'kpi-sub' }, [
          t.stufen_s ? [`${A.dauer}: `, stufenText(t.stufen_s)] : null,
          [`${A.kosten}: `, reihe(p.plan === null ? null : `${A.stufen.plan} ${fmtUsd(p.plan, 2)}`, p.bau === null ? null : `${A.stufen.bau} ${fmtUsd(p.bau, 2)}`, A.erfasst(b.kosten_laeufe, b.laeufe), b.kosten_offen ? A.offen : null)],
          reihe(A.laeufe(b.laeufe), A.verbrauch[b.vollstaendigkeit], `Tokens: ${fmtKurz(b.tokens)}`, `Cache: ${fmtKurz(b.cache)}`),
          reihe(`${A.zweit}: ${b.zweitmeinung_aufrufe}${b.zweitmeinung_tokens === null ? '' : ` (${fmtKurz(b.zweitmeinung_tokens)} Tokens)`}`,
            t.zusaetze === undefined || t.zusaetze === null ? null : `${A.diff}: +${fmtZahl(t.zusaetze)} −${fmtZahl(t.loeschungen ?? 0)}`,
            `${T.lauf.ram}: ${gb(b.ram_peak_gb)}, Swap: ${gb(b.swap_peak_gb)}`),
        ].filter(Boolean).map((z) => el('li', null, z)))))),
      t.stufen_s ? stufenBalken(t.stufen_s) : el('span', { class: 'kpi-sub' }, A.ohneDauer),
      el('span', { class: 'wert' }, t.stufen_s ? fmtDauer(summeStufen(t.stufen_s)) : '–'),
      el('span', { class: 'wert' }, b.kosten_usd === null && b.kosten_offen ? el('span', { class: 'kpi-sub' }, A.offen) : [kostenText(b), b.kosten_offen ? el('div', { class: 'kpi-sub' }, A.bisher) : null]),
    );
  }

  function abschnittTickets(s) {
    const A = T.ausw;
    const da = new Set();
    const neu = (t) => !da.has(t.ticket) && !!da.add(t.ticket);
    const unterwegs = [
      ...s.laeufe.map((t) => [t, A.arbeitet]),
      ...s.wartend.map((t) => [t, t.art === 'blockiert' ? T.wartet[wartetArt(t)] : t.merge_selbst ? T.lauf.mergeDu : T.lauf.review[t.schritt]]),
    ].filter(([t]) => t.phase && neu(t)); // ohne Datensatz keine Phase; mit beschädigtem Verlauf steht „keine Dauer erfasst“ da
    da.clear();
    const fertig = s.auswertung.zuletzt_fertig.filter(neu); // nach einer Wiederöffnung nur der jüngste Abschluss
    const liste = (titel, zeilen) => (zeilen.length ? [el('h3', { class: 'zwischen' }, titel), el('ul', { class: 'zeilen' }, zeilen)] : null);
    return el(
      'section',
      null,
      el('h2', null, A.tickets),
      el('div', { class: 'card' },
        unterwegs.length || fertig.length ? el('ul', { class: 'legende kpi-sub' }, STUFEN.map((k) => el('li', null, svgEl('svg', { width: 10, height: 10, 'aria-hidden': 'true' }, svgEl('rect', { width: 10, height: 10, rx: 2, class: `st-${k}` })), A.stufen[k]))) : el('p', { class: 'muted' }, T.keineDaten),
        liste(A.unterwegs, unterwegs.map(([t, stand]) => zeileTicket(t, stand))),
        liste(A.fertig, fertig.map((t) => zeileTicket(t, `${A.fertigAm} ${fmtWann(t.fertig_am)}`))),
        [...unterwegs.map(([t]) => t), ...fertig].some((t) => t.bilanz.kosten_usd !== null) ? el('p', { class: 'kpi-sub' }, A.ungenau) : null),
    );
  }

  function abschnittPruefer(a) {
    const A = T.ausw;
    const zm = a.zweitmeinung_7t;
    const rv = a.review_7t;
    if (!zm.quellen.length && !zm.ausfall && !rv.quellen.length && !rv.ausfall) return null;
    const name = (q) => T.anbieterNamen[q.quelle] ?? q.quelle;
    const mitte = (q) => [fmtKurz(q.median_tokens), fmtKurz(q.median_cache), fmtDauer(q.median_dauer_s)];
    // Ausfälle und Urteile ohne gelesenen Code stehen offen im Satz, nicht nur in der Tabelle.
    const teil = (titel, daten, satz, spalten, zeile) => (daten.quellen.length || daten.ausfall ? el('div', { class: 'card' },
      el('h3', null, titel),
      daten.quellen.map((q) => el('p', null, `${name(q)}: ${satz(q)}${q.blind ? `, ${A.blind(q.blind)}` : ''}`)),
      daten.ausfall ? el('p', { class: 'warnung' }, A.ausfall(daten.ausfall)) : null,
      daten.quellen.length ? klapp(`pruefer:${titel}`, A.tabelle, tabelle(spalten, daten.quellen.map((q) => [name(q), ...zeile(q), ...mitte(q)]))) : null) : null);
    return el(
      'section',
      null,
      el('h2', null, A.pruefer),
      el('div', { class: 'zwei' },
        teil(A.zweit, zm, (q) => A.zmSatz(q.anzahl, fmtZahl(q.pflicht_je_plan, 1)), T.zmSpalten,
          (q) => [q.anzahl, q.tragfaehig, q.mit_aenderungen, q.nicht_tragfaehig, q.blind, fmtZahl(q.pflicht_je_plan, 1), fmtZahl(q.befunde_je_plan, 1)]),
        teil(A.review, rv, (q) => A.rvSatz(q.anzahl, q.freigabe, q.nachbessern, q.stopp), T.rvSpalten,
          (q) => [q.anzahl, q.freigabe, q.nachbessern, q.stopp, q.blind, fmtZahl(q.pflicht_je_review, 1), fmtZahl(q.befunde_je_review, 1)])),
    );
  }

  function renderAuswertung(s) {
    const A = T.ausw;
    const a = s.auswertung;
    const m = a.stufen_7t;
    const kachel = (name, wert, sub) => el('div', { class: 'card' }, el('div', { class: 'kpi-label' }, name), el('div', { class: 'kpi-val' }, wert), sub ? el('div', { class: 'kpi-sub' }, sub) : null);
    const max = m.median_s ? Math.max(1, ...Object.values(m.median_s)) : 1;
    const genug = m.kosten_tickets >= 5; // darunter ist ein mittlerer Wert Zufall
    return [
      el('section', null, el('h2', null, A.woche), el('div', { class: 'grid' },
        kachel(A.fertige, fmtZahl(m.fertig)),
        kachel(A.gesamt, fmtDauer(m.gesamt_median_s), m.tickets ? A.haelfte.dauer : null),
        kachel(A.tokensJe, fmtKurz(m.tokens_median), m.tokens_median === null ? null : A.haelfte.tokens),
        kachel(A.kostenJe, genug ? fmtUsd(m.kosten_median_usd, 2) : '–', genug ? A.kostenAus(m.kosten_tickets) : A.zuWenig(m.kosten_tickets)))),
      el('div', { class: 'zwei' },
        el('section', null, el('h2', null, A.zeit), el('div', { class: 'card' },
          m.median_s ? [
            el('dl', { class: 'dauer' }, STUFEN.map((k) => el('div', null,
              el('dt', null, A.stufen[k]),
              svgEl('svg', { viewBox: '0 0 100 10', preserveAspectRatio: 'none', class: 'stufen', 'aria-hidden': 'true' }, svgEl('rect', { width: Math.max((m.median_s[k] / max) * 100, 0.5), height: 10, class: `st-${k}` })),
              el('dd', null, fmtDauer(m.median_s[k]))))),
            el('p', { class: 'kpi-sub' }, A.zeitSatz(m.tickets), s.dirigent.staging_aktiv ? ` ${A.deploySatz}` : null),
          ] : el('p', { class: 'muted' }, T.keineDaten))),
        el('section', null, el('h2', null, A.jeTag), el('div', { class: 'card' }, tabelle(T.tageSpalten, a.tage_7.toReversed().map((t) => [
          new Date(`${t.tag}T12:00:00`).toLocaleDateString(LOCALE, { weekday: 'short', day: 'numeric', month: 'numeric' }),
          fmtZahl(t.fertig), fmtKurz(t.tokens_summe),
          t.kosten_usd === null ? '–' : [fmtUsd(t.kosten_usd, 2), t.kosten_laeufe < t.laeufe ? el('div', { class: 'kpi-sub' }, A.vonLaeufen(t.kosten_laeufe, t.laeufe)) : null],
          t.probleme ? el('strong', { class: 'schlecht' }, t.probleme) : '0',
        ]))))),
      abschnittTickets(s),
      abschnittPruefer(a),
      a.evals?.length ? el('section', null, el('h2', null, T.evalTitel), el('div', { class: 'card' }, a.evals.map((ev) => klapp(`eval:${ev.id}`, `${ev.suite} · ${fmtWann(ev.zeit)} · ${ev.dirigent}`,
        tabelle(T.evalSpalten, (ev.kandidaten ?? []).map((k) => [
          k.name, `${k.anbieter}${k.modell ? `:${k.modell}` : ''}${k.effort ? ` (${k.effort})` : ''}`, `${k.bestanden}/${k.gesamt} (${Math.round((k.quote ?? 0) * 100)} %)`,
          k.blind, k.fehler, fmtKurz(k.median_tokens), fmtKurz(k.median_cache), fmtUsd(k.kosten_usd), fmtDauer(k.median_dauer_s),
        ])))))) : null,
    ];
  }

  // Schreibweise wie normUrl im Dienst: ohne Schrägstriche am Ende.
  const normUrlUi = (u) => String(u ?? '').trim().replace(/\/+$/, '');

  function zeigeAngebot() {
    const a = modellAngebot;
    const A = T.angebot;
    const zustand = (w) => (w?.fehler ? A[w.fehler] ?? A.fehler : `${A.modelle(w?.modelle?.length ?? 0)}${w?.hinweis === 'feste_aliasse' ? ` (${A.aliasse})` : ''}`);
    for (const fuelle of modellFelder) fuelle();
    if (a === 'laedt' || a === 'fehler') return angebotNode.replaceChildren(`${A.titel}: ${a === 'laedt' ? A.laedt : A.nichtLesbar}`);
    if (!a) return angebotNode.replaceChildren();
    const lokal = Object.entries(a.lokal ?? {});
    angebotNode.replaceChildren(
      `${A.titel}: ${[...['claude', 'codex', 'agy'].map((k) => `${k}: ${zustand(a[k])}`), ...lokal.map(([url, w]) => `lokal ${url}: ${zustand(w)}`)].join(' · ')}`,
    );
  }

  async function ladeModelle() {
    modellAngebot = 'laedt';
    zeigeAngebot();
    try {
      // Der Dienst fragt höchstens 5 s je Quelle (parallel); 15 s Puffer für den Weg.
      const res = await api('/api/modelle', { cache: 'no-store', signal: AbortSignal.timeout(15000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      modellAngebot = await res.json();
    } catch {
      modellAngebot = 'fehler';
    }
    zeigeAngebot();
  }

  // agy: Familie aus der Modell-ID (…-neon-high → Neon), damit neue Familien ohne Codeänderung erscheinen.
  function agyFamilie(id) {
    if (id.startsWith('claude-')) return 'Claude';
    if (id.includes('orchestrator')) return 'Orchestrator';
    const wort = id.replace(/-(low|medium|high|xhigh|max)$/, '').split('-').at(-1);
    return wort[0].toUpperCase() + wort.slice(1);
  }

  // Modell-Feld: Auswahl aus dem Angebot des Anbieters oder, nach „Anderes Modell …“, freie Eingabe. freiesModell merkt sich das je Rolle
  // und bleibt außerhalb des Entwurfs, der an den Dienst geht. modellFelder: Füll-Funktionen der sichtbaren Listen, für ein spätes Angebot.
  const freiesModell = new WeakSet();
  let modellFelder = [];
  function modellFeld(rolle, anbieter, onChange) {
    if (freiesModell.has(rolle)) {
      return el('div', { class: 'field' },
        el('label', { class: 'field' }, T.felder.modell, el('input', { type: 'text', value: rolle.modell ?? '', oninput: (ev) => { rolle.modell = ev.target.value; } })),
        el('button', { type: 'button', class: 'btn', onclick: () => { freiesModell.delete(rolle); onChange(); } }, T.felder.modellListe));
    }
    const ANDERES = '\u0000'; // kann kein Modellname sein
    const feld = el('select', {
      onchange: (ev) => {
        if (ev.target.value !== ANDERES) { rolle.modell = ev.target.value; return; }
        freiesModell.add(rolle);
        onChange();
      },
    });
    const fuelle = () => {
      const a = modellAngebot;
      const quelle = !a || typeof a === 'string' ? null
        : anbieter === 'lokal' ? Object.entries(a.lokal ?? {}).find(([url]) => normUrlUi(url) === normUrlUi(rolle.url))?.[1] : a[anbieter];
      const modelle = quelle?.modelle ?? [];
      const wert = rolle.modell ?? '';
      const option = (m) => el('option', { value: m }, m);
      const gruppen = new Map();
      if (anbieter === 'agy') for (const m of modelle) gruppen.set(agyFamilie(m), [...(gruppen.get(agyFamilie(m)) ?? []), m]);
      feld.replaceChildren(
        el('option', { value: '' }, anbieter === 'codex' ? T.felder.standard : T.felder.modellWaehlen),
        ...(wert && !modelle.includes(wert) ? [option(wert)] : []),
        ...(gruppen.size ? [...gruppen].map(([name, liste]) => el('optgroup', { label: name }, liste.map(option))) : modelle.map(option)),
        el('option', { value: ANDERES }, T.felder.modellAnderes),
      );
      feld.value = wert; // erst nach den Optionen, sonst bliebe die erste gewählt
    };
    fuelle();
    modellFelder.push(fuelle);
    return el('label', { class: 'field' }, T.felder.modell, feld);
  }

  function renderRolleFelder(rolle, anbieterListe, opts, onChange) {
    const effOpts = (einstellungenDaten?.effort_optionen?.[rolle[opts.anbieterKey]] ?? []);
    const anbieterVal = opts.anbieterFest ?? rolle[opts.anbieterKey];
    const istLokal = anbieterVal === 'lokal';
    const keyName = rolle.api_key_env ?? '';
    const keyGesetzt = keyName && einstellungenDaten?.api_key_gesetzt?.[keyName];

    return el(
      'div',
      { class: 'form-grid' },
      opts.anbieterFest
        ? el('label', { class: 'field' }, T.felder.anbieter, el('input', { type: 'text', value: opts.anbieterFest, disabled: true }))
        : el(
            'label',
            { class: 'field' },
            T.felder.anbieter,
            el(
              'select',
              {
                value: anbieterVal,
                onchange: (ev) => {
                  const neu = ev.target.value;
                  rolle[opts.anbieterKey] = neu;
                  const erlaubteEfforts = einstellungenDaten?.effort_optionen?.[neu] ?? [];
                  if (rolle.effort && !erlaubteEfforts.includes(rolle.effort)) rolle.effort = '';
                  if (neu !== 'lokal') { delete rolle.url; delete rolle.api_key_env; }
                  rolle.modell = neu === 'claude' && opts.claudeModell ? opts.claudeModell() : '';
                  freiesModell.delete(rolle);
                  onChange();
                },
              },
              anbieterListe.map((a) => el('option', { value: a, selected: a === anbieterVal }, T.anbieterNamen[a] ?? a)),
            ),
          ),
      modellFeld(rolle, anbieterVal, onChange),
      el(
        'label',
        { class: 'field' },
        T.felder.effort,
        el(
          'select',
          {
            value: rolle.effort ?? '',
            disabled: effOpts.length === 0,
            onchange: (ev) => { rolle.effort = ev.target.value || undefined; },
          },
          [el('option', { value: '', selected: !rolle.effort }, T.felder.standard), ...effOpts.map((e) => el('option', { value: e, selected: e === rolle.effort }, e))],
        ),
      ),
      istLokal
        ? el('label', { class: 'field' }, T.felder.url, el('input', { type: 'url', value: rolle.url ?? '', placeholder: 'http://127.0.0.1:11434/v1', oninput: (ev) => { rolle.url = ev.target.value; for (const fuelle of modellFelder) fuelle(); } }))
        : null,
      istLokal
        ? el(
            'label',
            { class: 'field' },
            keyName ? `${T.felder.keyEnv} (${keyGesetzt ? T.felder.keyGesetzt : T.felder.keyFehlt})` : T.felder.keyEnv,
            el('input', { type: 'text', value: keyName, placeholder: 'OLLAMA_KEY', oninput: (ev) => { rolle.api_key_env = ev.target.value; } }),
          )
        : null,
    );
  }

  // Gruppe der Einstellungen: Überschrift und ein erklärender Satz; jede behält ihren eigenen Speichern-Knopf.
  const gruppe = (name, ...inhalt) => el('section', null, el('h2', null, T.gruppen[name][0], ' ', el('span', { class: 'kpi-sub' }, T.gruppen[name][1])), ...inhalt);

  const renderDarstellung = () => gruppe('darstellung', el('div', { class: 'card' }, el('label', { class: 'field schmal' }, T.darstellung.feld,
    el('select', { 'data-key': 'darstellung', onchange: (ev) => waehleDarstellung(ev.target.value) },
      ['hell', 'dunkel', 'system'].map((w) => el('option', { value: w, selected: w === darstellung }, T.darstellung[w]))))));

  function renderEinstellungen(s) {
    return [renderDarstellung(), ...renderDienstEinstellungen(s)];
  }

  const speicherMeldungen = () => [
    einstellungenMeldung ? el('div', { class: 'banner ok' }, einstellungenMeldung) : null,
    einstellungenFehler
      ? el(
          'div',
          { class: 'banner err' },
          einstellungenFehler,
          einstellungenKonflikt ? [' ', el('button', { type: 'button', class: 'btn', onclick: () => void ladeEinstellungen() }, T.neuLaden)] : null,
        )
      : null,
  ];

  function renderDienstEinstellungen(s) {
    if (!SCHREIBBAR) {
      const r = s?.dirigent?.rollen;
      return [
        el('div', { class: 'banner warn' }, T.readOnlyHint),
        r
          ? el(
              'div',
              { class: 'card' },
              el('h3', null, T.einstTitel),
              el('p', { class: 'mono' }, `Planer: ${r.planer.anbieter} · ${r.planer.modell ?? '–'} · effort: ${r.planer.effort ?? '–'}${r.planer.url ? ` · ${r.planer.url}` : ''}`),
              el('p', { class: 'mono' }, `Bauer: ${r.bauer.anbieter} · ${r.bauer.modell} · effort: ${r.bauer.effort ?? '–'}`),
              el('p', { class: 'mono' }, `Code-Prüfer: ${r.pruefer ? `${r.pruefer.anbieter} · ${r.pruefer.modell ?? '–'} · effort: ${r.pruefer.effort ?? '–'}` : '–'}`),
              el('p', { class: 'mono' }, `Zweitmeinung: ${r.zweitmeinung.map((z) => `${z.anbieter}${z.modell ? `:${z.modell}` : ''}${z.effort ? `(${z.effort})` : ''}`).join(', ') || '–'}`),
            )
          : null,
      ];
    }
    // Ohne Schlüssel (nie bekommen oder vom Dienst abgewiesen) nur der Hinweis, keine Anfragen.
    if (!schluessel) return [el('div', { class: 'banner warn' }, T.schluesselHinweis)];

    if (!einstellungenEntwurf) {
      return [
        einstellungenFehler ? el('div', { class: 'banner err' }, einstellungenFehler) : null,
        el('div', { class: 'card' }, el('button', { type: 'button', class: 'btn', onclick: () => void ladeEinstellungen() }, T.neuLaden)),
      ];
    }

    modellFelder = [];
    const r = einstellungenEntwurf;
    const claudeModell = () => (r.planer.modell === 'sonnet' ? 'opus' : 'sonnet'); // Vorschlag: nie das Modell des Planers
    return [
      ...speicherMeldungen(),
      gruppe('rollen', el(
        'form',
        {
          onsubmit: (ev) => {
            ev.preventDefault();
            void speichereEinstellungenForm();
          },
        },
        el('div', { class: 'zwei' },
          el('div', { class: 'card' }, el('h3', null, T.rollen.planer), renderRolleFelder(r.planer, ['claude', 'codex', 'lokal'], { anbieterKey: 'anbieter' }, () => render())),
          el('div', { class: 'card' }, el('h3', null, T.rollen.bauer), renderRolleFelder(r.bauer, ['claude'], { anbieterKey: 'anbieter', anbieterFest: 'claude' }, () => render()))),
        el(
          'div',
          { class: 'card', id: 'rolle-code' },
          el(
            'div',
            { class: 'row-head' },
            el('h3', null, T.rollen.pruefer),
            el(
              'label',
              { class: 'row-actions' },
              el('input', {
                type: 'checkbox',
                checked: !!r.pruefer,
                onchange: (ev) => {
                  r.pruefer = ev.target.checked ? { anbieter: 'codex', modell: '', effort: '' } : null;
                  render();
                },
              }),
              T.felder.aktiv,
            ),
          ),
          r.pruefer ? renderRolleFelder(r.pruefer, ['codex', 'claude', 'agy', 'lokal'], { anbieterKey: 'anbieter' }, () => render()) : el('p', { class: 'muted' }, '–'),
          r.pruefer ? el('p', { class: 'kpi-sub' }, T.prueferInfo.ersatz) : null,
        ),
        el(
          'div',
          { class: 'card', id: 'rolle-plan' },
          el(
            'div',
            { class: 'row-head' },
            el('h3', null, T.rollen.zm),
            el(
              'button',
              {
                type: 'button',
                class: 'btn',
                onclick: () => {
                  r.zweitmeinung.push({ name: 'claude', modell: claudeModell(), effort: '' });
                  render();
                },
              },
              T.felder.hinzufügen,
            ),
          ),
          el('p', { class: 'kpi-sub' }, r.zweitmeinung.length ? T.prueferInfo.reihenfolge : T.prueferInfo.leer),
          r.zweitmeinung.map((zm, idx) =>
            el(
              'div',
              { class: 'sub-card' },
              el(
                'div',
                { class: 'row-head' },
                el('h4', null, `#${idx + 1}`),
                el(
                  'div',
                  { class: 'row-actions' },
                  el('button', { type: 'button', class: 'btn', disabled: idx === 0, onclick: () => { [r.zweitmeinung[idx - 1], r.zweitmeinung[idx]] = [r.zweitmeinung[idx], r.zweitmeinung[idx - 1]]; render(); } }, T.felder.hoch),
                  el('button', { type: 'button', class: 'btn', disabled: idx === r.zweitmeinung.length - 1, onclick: () => { [r.zweitmeinung[idx + 1], r.zweitmeinung[idx]] = [r.zweitmeinung[idx], r.zweitmeinung[idx + 1]]; render(); } }, T.felder.runter),
                  el('button', { type: 'button', class: 'btn danger', onclick: () => { r.zweitmeinung.splice(idx, 1); render(); } }, T.felder.entfernen),
                ),
              ),
              renderRolleFelder(zm, ['claude', 'codex', 'agy', 'lokal'], { anbieterKey: 'name', claudeModell }, () => render()),
            ),
          ),
          el('p', { class: 'kpi-sub' }, `${T.verb.verweis} `, el('a', { href: '#verbindungen', 'data-key': 'verbindungen' }, T.verb.verweisLink), '.'),
          el('p', { class: 'kpi-sub' }, T.prueferInfo.fable),
          el('p', { class: 'kpi-sub' }, T.felder.keyHinweis),
        ),
        angebotNode,
        el(
          'div',
          { class: 'row-actions' },
          el('button', { type: 'submit', class: 'btn primary', disabled: einstellungenSpeichert }, einstellungenSpeichert ? T.speichert : T.speichern),
          el('button', { type: 'button', class: 'btn', onclick: () => void ladeEinstellungen() }, T.neuLaden),
        ),
      )),
      kapEntwurf ? gruppe('kapazitaet', renderKapazitaet()) : null,
      el('p', { class: 'kpi-sub' }, `${T.anhalten.verweis} `, el('a', { href: '#anhalten', 'data-key': 'anhalten' }, T.anhalten.oeffnen)),
    ];
  }

  // Verbindungen: oben, was verbunden ist (oder schon eine Anmeldung hat), darunter die fehlenden mit „Anmelden“.
  function renderVerbindungen(s) {
    const V = T.verb;
    if (!SCHREIBBAR || s?.dirigent?.demo) return [el('div', { class: 'banner warn' }, SCHREIBBAR ? V.demo : V.nurLokal)];
    if (!schluessel) return [el('div', { class: 'banner warn' }, T.schluesselHinweis)];
    const neu = el('button', { type: 'button', class: 'btn', 'data-key': 'verb:neu', disabled: verb === 'laedt', onclick: () => { verbMeldung = ''; verb = null; void ladeVerbindungen(); void ladeProgramme(); } }, V.neu);
    const meldung = verbMeldung ? el('div', { class: 'banner err', role: 'alert' }, verbMeldung) : null;
    if (!verb || verb === 'laedt') return [el('p', { class: 'muted' }, V.laedt)];
    if (verb.fehler) return [el('div', { class: 'banner err' }, `${V.fehler}: ${verb.fehler}`), neu];
    const da = [];
    const fehlt = [];
    const karte = (name, zustand, cls, ...rest) => el('div', { class: 'card karte' }, el('div', { class: 'row-head' }, el('h3', null, name), el('span', { class: `pill ${cls}` }, zustand)), ...rest);
    for (const z of verb.ziele) {
      const cls = z.zustand === 'bereit' ? 'ok' : z.zustand === 'nicht_pruefbar' ? 'warn' : '';
      const als = verb.als_benutzer && z.ziel !== 'github';
      (z.zustand === 'bereit' || z.zustand === 'nicht_pruefbar' ? da : fehlt).push(karte(als && z.ziel === 'claude' ? T.anbieterNamen.claude : V.namen[z.ziel], V.zustand[z.zustand], cls,
        el('p', { class: 'kpi-sub' }, als && z.ziel === 'claude' ? V.claudeAls : V.wozu[z.ziel], als ? ` ${V.als(verb.als_benutzer)}` : null),
        ...anmeldeTeil(z)));
    }
    if (s?.dirigent?.tracker_typ === 'youtrack') {
      const ok = s.dirigent.tracker_zuletzt_ok_am;
      const frisch = ok && Date.now() - Date.parse(ok) < 5 * 60_000;
      (frisch ? da : fehlt).push(karte('YouTrack', frisch ? V.zustand.bereit : V.zustand.nicht_pruefbar, frisch ? 'ok' : 'warn',
        el('p', { class: 'kpi-sub' }, ok ? `${V.youtrack(fmtVor(ok))} ` : null, frisch ? null : V.youtrackFehlt),
        frisch ? null : el('code', null, 'systemctl --user kill --kill-whom=main -s SIGUSR2 dirigent')));
    }
    const lokal = Object.entries(verb.lokal ?? {});
    for (const [url, w] of lokal.length ? lokal : [['', null]]) {
      (w && !w.fehler ? da : fehlt).push(karte(T.anbieterNamen.lokal, !w ? V.lokalFehlt : w.fehler ? T.angebot[w.fehler] ?? T.angebot.fehler : V.lokalDa, !w ? '' : w.fehler ? 'warn' : 'ok',
        el('p', { class: 'kpi-sub' }, url || V.lokalOhne), el('a', { href: '#einstellungen', 'data-key': `verb:lokal:${url}` }, V.einstellungen)));
    }
    const gruppe = (karten, leer) => (karten.length ? el('div', { class: 'karten verbindungen' }, karten) : el('p', { class: 'muted' }, leer));
    return [
      meldung,
      el('section', null, el('h2', null, V.titel), el('p', { class: 'kpi-sub' }, V.satz), gruppe(da, V.nichts)),
      el('section', null, el('h2', null, V.fehlt), gruppe(fehlt, V.alles)),
      renderProgramme(),
      neu,
    ];
  }

  // KI-Programme aktualisieren und zurücknehmen (src/werkzeug-update.ts). Die Texte der Hersteller kommen nur als Textknoten hinein.
  function renderProgramme() {
    const P = T.programme;
    const name = (n) => T.anbieterNamen[n] ?? n;
    const kopf = [el('h2', null, P.titel), el('p', { class: 'kpi-sub' }, P.satz)];
    if (progMeldung) kopf.push(el('div', { class: 'banner err', role: 'alert' }, progMeldung));
    if (programme?.fehler) return el('section', null, kopf, el('div', { class: 'banner err' }, `${P.fehler}: ${programme.fehler}`));
    if (!programme?.programme.length) return el('section', null, kopf, el('p', { class: 'muted' }, P.laedt));
    const { auftrag: a, stoerung: st } = programme;
    const knopf = (key, text, art, daten, cls = 'btn') => el('button', { type: 'button', class: cls, disabled: progSendet, 'data-key': `prog:${key}`, onclick: () => void sendeProgramm(art, daten) }, text);
    const frei = !a && !st;
    const neue = programme.programme.filter((w) => w.neuer && !w.hindernis).map((w) => ({ name: w.name, version: w.neueste }));
    return el('section', null, kopf,
      a ? el('div', { class: 'banner warn', role: 'status' }, el('span', null, el('strong', null, `${a.programme.map(name).join(', ')}: `), a.phase === 'laeuft' ? P.laeuft(name(a.aktuell)) : a.phase === 'prueft' ? P.prueft : P.grund[a.grund]),
        a.phase === 'laeuft' ? null : [' ', knopf('abbrechen', P.abbrechen, 'abbrechen', {})]) : null,
      st ? el('div', { class: `banner ${['fehlt', 'unlesbar'].includes(st.art) ? 'err' : 'warn'}`, role: 'status' }, P.stoerung[st.art](name(st.name)), ['fehlt', 'unlesbar'].includes(st.art) ? [' ', knopf('erneut', P.erneut, 'erneut', {})] : null) : null,
      frei && neue.length > 1 ? el('div', { class: 'row-actions' }, knopf('alle', P.alle, 'aktualisieren', { programme: neue }, 'btn primary')) : null,
      el('div', { class: 'karten verbindungen' }, programme.programme.map((w) => {
        const e = w.ergebnis;
        return el('div', { class: 'card karte' },
          el('div', { class: 'row-head' }, el('h3', null, name(w.name)), el('span', { class: `pill ${w.neuer || !w.neueste ? 'warn' : 'ok'}` }, w.neuer ? P.neu : w.neueste ? P.aktuell : P.unklar)),
          el('p', { class: 'kpi-sub' }, P.stand(w), w.neuer && neuer(w.neueste, w.geprueft) ? ` ${P.ungetestet}` : null, w.neueste ? null : ` ${P.unklarSatz}`),
          e ? el('p', { class: ['fehler', 'zurueckgerollt'].includes(e.art) ? 'schlecht' : null }, P.ergebnis[e.art](e, fmtWann(e.am), P.warum[e.grund] ?? P.warum.fehler)) : null,
          w.neuer ? neuesTeil(w) : null,
          frei && !w.hindernis && w.neuer ? [
            w.name === 'agy' ? el('p', { class: 'kpi-sub' }, P.agySatz) : null,
            knopf(`neu:${w.name}`, w.name === 'agy' ? P.knopfAgy : P.knopf(w.neueste), 'aktualisieren', { programme: [{ name: w.name, version: w.neueste }] }, 'btn primary')] : null,
          frei && !w.hindernis && w.vorige ? knopf(`zurueck:${w.name}`, P.zurueck(w.vorige), 'aktualisieren', { programme: [{ name: w.name, version: w.vorige }] }) : null,
          w.hindernis && (w.neuer || w.vorige) ? [el('p', { class: 'kpi-sub' }, P.hindernis[w.hindernis] ?? P.hindernis.sonst), ['platz', 'fehlt'].includes(w.hindernis) ? null : el('code', null, w.befehl)] : null);
      })));
  }
  // Geholt wird erst beim Aufklappen, je neuer Version einmal.
  function neuesTeil(w) {
    const P = T.programme;
    const key = `${w.name} ${w.neueste}`;
    const text = progNeues.get(key);
    const d = klapp(`neues:${w.name}`, P.neues, text === null ? el('p', { class: 'schlecht' }, P.neuesFehler) : text === undefined || text === '…' ? el('p', { class: 'muted' }, P.neuesLaedt) : el('pre', null, text || P.neuesLeer));
    d.addEventListener('toggle', () => { if (d.open && !progNeues.has(key)) void ladeNeues(w.name, key); });
    return d;
  }
  async function ladeNeues(name, key) {
    progNeues.set(key, '…');
    try {
      const res = await api('/api/werkzeuge/neues', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ name }), signal: AbortSignal.timeout(60_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      progNeues.set(key, (await res.json()).text);
    } catch {
      progNeues.set(key, null);
    }
    if (aktTab() === 'verbindungen') render();
  }
  // Nachgefragt wird, solange ein Auftrag läuft, eine Störung offen ist oder der Dienst die Versionen noch liest; auch über seinen Neustart hinweg.
  async function ladeProgramme() {
    clearTimeout(progTimer);
    if (!SCHREIBBAR || !schluessel || letzterStand?.dirigent?.demo) return;
    let neu;
    try {
      const res = await api('/api/werkzeuge', { cache: 'no-store', signal: AbortSignal.timeout(60_000) });
      const body = await res.json().catch(() => null);
      // Nach dem Neustart gilt das Token dieser Seite nicht mehr: neu laden, dann steht das Ergebnis da.
      if (res.status === 403 && programme?.auftrag) return window.location.reload();
      if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
      neu = body;
    } catch (err) {
      neu = programme?.auftrag ? programme : { fehler: err?.message ?? String(err) };
    }
    const anders = JSON.stringify(neu) !== JSON.stringify(programme);
    programme = neu;
    if (aktTab() !== 'verbindungen') return;
    if (anders) render();
    if (neu.auftrag || neu.stoerung || neu.programme?.length === 0) progTimer = setTimeout(() => void ladeProgramme(), 3000);
  }
  async function sendeProgramm(art, daten) {
    if (progSendet) return;
    progSendet = true;
    progMeldung = '';
    render();
    try {
      const res = await api(`/api/werkzeuge/${art}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(daten), signal: AbortSignal.timeout(120_000) });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
    } catch (err) {
      progMeldung = err?.message ?? String(err);
    } finally {
      progSendet = false;
      render();
      void ladeProgramme();
    }
  }

  const anmeldungLaeuft = () => ['startet', 'wartet', 'prueft'].includes(verb?.anmeldung?.phase);
  // Unterer Teil einer Karte: Knopf, laufende Anmeldung mit Link und Code, oder der Befehl fürs Terminal.
  function anmeldeTeil(z) {
    const V = T.verb;
    const a = verb.anmeldung?.ziel === z.ziel && verb.anmeldung.id === verbId ? verb.anmeldung : null;
    const als = verb.als_benutzer && z.ziel !== 'github';
    if (a && anmeldungLaeuft()) {
      const feld = el('input', { type: 'text', autocomplete: 'off', spellcheck: 'false', maxlength: '4096', required: true, 'data-key': 'verb:code' });
      return [
        a.phase === 'wartet' ? [
          link('verb:link', a.adresse, V.oeffnen),
          a.code ? el('p', null, `${V.geraet} `, el('code', { class: 'geraet' }, a.code)) : null,
          a.eingabe ? el('form', { onsubmit: (ev) => { ev.preventDefault(); const code = feld.value.trim(); feld.value = ''; if (code) void sendeVerbindung('code', { id: a.id, code }); } },
            el('label', { class: 'field' }, V.einfuegen, feld),
            el('div', { class: 'row-actions' }, el('button', { type: 'submit', class: 'btn primary', disabled: verbSendet }, V.senden))) : null,
          el('p', { class: 'kpi-sub' }, V.bis(fmtWann(a.bis))),
        ] : el('p', { role: 'status' }, a.phase === 'prueft' ? V.prueft : V.startet),
        el('button', { type: 'button', class: 'btn', disabled: verbSendet, 'data-key': 'verb:abbruch', onclick: () => void sendeVerbindung('abbruch', { id: a.id }) }, V.abbrechen),
      ];
    }
    const ergebnis = !a ? null : a.phase === 'fertig'
      ? el('p', { role: 'status' }, V.fertig, a.hinweis === 'setup_git' ? [` ${V.setup_git} `, el('code', null, 'gh auth setup-git')] : null)
      : el('p', { class: 'schlecht', role: 'status' }, V.ende[a.fehler] ?? V.ende.fehler);
    if (z.zustand === 'offen') {
      return [ergebnis, el('button', { type: 'button', class: 'btn primary', disabled: verbSendet || anmeldungLaeuft(), 'data-key': `verb:start:${z.ziel}`, onclick: () => void sendeVerbindung('start', { ziel: z.ziel }) }, V.anmelden)];
    }
    if (z.zustand === 'nicht_pruefbar') return [ergebnis, el('p', { class: 'kpi-sub' }, V.nichtPruefbar),
      verb.terminal ? el('button', { type: 'button', class: 'btn', disabled: verbSendet || anmeldungLaeuft(), 'data-key': `verb:terminal:${z.ziel}`, onclick: () => void sendeVerbindung('terminal', { ziel: z.ziel }) }, V.neuAnmelden) : null,
      verbFenster === z.ziel ? el('p', { role: 'status' }, V.fensterOffen) : null,
      el('p', { class: 'kpi-sub' }, verb.terminal ? V.oderBefehl : V.imTerminal), el('code', null, `dirigent anmelden ${z.ziel}`)];
    if (z.zustand === 'nicht_installiert') {
      if (als || z.ziel === 'github') return [el('p', { class: 'kpi-sub' }, als && ['codex', 'agy'].includes(z.ziel) ? V.erstEintragen : V.imTerminal), el('code', null, als ? 'dirigent installieren' : 'dirigent doctor')];
      return [el('p', { class: 'kpi-sub' }, V.installieren), el('code', null, { codex: 'npm install -g @openai/codex', agy: 'curl -fsSL https://antigravity.google/cli/install.sh | bash' }[z.ziel] ?? 'curl -fsSL https://claude.ai/install.sh | bash')];
    }
    return [ergebnis];
  }

  // Neu gebaut wird nur bei geänderter Antwort, sonst ginge ein halb eingefügter Code verloren. Nachgefragt wird nur, solange eine Anmeldung läuft.
  function uebernimmVerbindungen(neu) {
    if (['startet', 'wartet', 'prueft'].includes(neu.anmeldung?.phase)) verbId = neu.anmeldung.id;
    const anders = JSON.stringify(neu) !== JSON.stringify(verb);
    verb = neu;
    if (anders && aktTab() === 'verbindungen') render();
    frageNach();
  }
  function frageNach() {
    clearTimeout(verbTimer);
    if (anmeldungLaeuft() && aktTab() === 'verbindungen') verbTimer = setTimeout(() => void ladeVerbindungen(), 2000);
  }
  // leise: die Karten bleiben stehen, bis die Antwort da ist.
  async function ladeVerbindungen(leise = anmeldungLaeuft()) {
    if (!SCHREIBBAR || !schluessel || letzterStand?.dirigent?.demo || verb === 'laedt' || verbSendet) return;
    if (!leise) { verb = 'laedt'; verbFenster = ''; render(); }
    try {
      const res = await api('/api/verbindungen', { cache: 'no-store', signal: AbortSignal.timeout(30_000) });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
      if (!verbSendet) uebernimmVerbindungen(body);
    } catch (err) {
      if (!leise) uebernimmVerbindungen({ fehler: err?.message ?? String(err) });
      else frageNach();
    }
  }
  async function sendeVerbindung(art, daten) {
    if (verbSendet) return;
    verbSendet = true;
    verbMeldung = '';
    clearTimeout(verbTimer);
    render();
    try {
      const res = await api(`/api/verbindungen/${art}`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(daten), signal: AbortSignal.timeout(30_000) });
      const body = await res.json().catch(() => null);
      if (!res.ok) throw new Error(res.status === 409 ? (art === 'terminal' ? T.verb.keinFenster : T.verb.konflikt) : res.status === 400 ? T.verb.ungueltig : body?.fehler ?? `HTTP ${res.status}`);
      if (body.geoeffnet) verbFenster = body.geoeffnet;
      else {
        verbId = body.anmeldung.id;
        verb = { ...verb, anmeldung: body.anmeldung };
      }
    } catch (err) {
      verbMeldung = err?.message ?? String(err);
    } finally {
      verbSendet = false;
      render();
      void ladeVerbindungen(true);
    }
  }

  // Karte eines Haltepunkts: was passiert, wer entscheidet, was gerade gilt; darunter die Einstellung, falls es eine gibt.
  function haltKarte(name, gilt, ...rest) {
    const A = T.anhalten;
    const [titel, was, wer] = A.karten[name];
    return el('div', { class: 'card', id: `halt-${name}` }, el('h3', null, titel), el('p', null, was),
      el('p', null, el('strong', null, `${A.wer}: `), wer),
      gilt ? el('p', null, el('strong', null, `${A.gilt}: `), gilt) : null,
      ...rest);
  }

  function renderBereiche() {
    const A = T.anhalten;
    const d = einstellungenDaten;
    if (!d) return haltKarte('bereiche');
    const liste = (fest) => el('ul', { class: 'kpi-sub' }, d.zonen.filter((z) => z.fest === fest).map((z) => el('li', null, `${z.bereich}: `, el('code', null, z.muster.join(', ')))));
    return haltKarte('bereiche', null,
      el('p', { class: 'kpi-sub' }, A.nie), liste(true),
      el('p', { class: 'kpi-sub' }, A.mitFreigabe), liste(false),
      ...(d.stoppzonen_datei ? [el('p', { class: 'kpi-sub' }, A.datei(d.stoppzonen_datei))]
        : d.als_benutzer ? eigeneBereiche(d)
          : [el('p', { class: 'kpi-sub' }, A.ohneBenutzer), el('p', { class: 'kpi-sub' }, A.ohneDatei), el('pre', { class: 'mono' }, A.beispiel(d.stoppzonen_stufe))]));
  }

  // Tabelle [stoppzonen] bearbeiten. Beim Tippen ändert sich nur der Entwurf, die Karte wird nicht neu gebaut. Muster und Dateinamen nur als Text.
  function eigeneBereiche(d) {
    const A = T.anhalten;
    bereicheEntwurf ??= Object.entries(d.stoppzonen ?? {}).map(([name, m]) => ({ name, muster: m.join('\n') }));
    const entwurf = bereicheEntwurf;
    const neu = (f) => { f(); zeigeBereiche(); };
    const weg = el('p', { class: 'banner warn', role: 'status' });
    const zeigeWeg = () => {
      const l = Object.keys(d.stoppzonen ?? {}).filter((n) => !entwurf.some((b) => b.name.trim().toLowerCase() === n));
      weg.textContent = l.length ? A.ohneSchutz(l) : '';
      weg.hidden = !l.length;
    };
    zeigeWeg();
    const zeile = (b, i) => {
      const n = d.stoppzonen?.[b.name]?.join?.('\n') === b.muster ? bereicheInfo?.gespeichert?.[b.name] : undefined;
      const stand = el('p', { class: n === 0 ? 'banner warn' : 'kpi-sub' }, n === undefined ? '' : n ? A.treffer(n) : A.keinTreffer);
      stand.hidden = n === undefined;
      const tippe = (k) => (ev) => { b[k] = ev.target.value; stand.hidden = true; zeigeWeg(); };
      return el('div', { class: 'sub-card' },
        el('label', { class: 'field' }, A.name, el('input', { type: 'text', value: b.name, 'data-key': `bereich:${i}:name`, oninput: tippe('name') })),
        el('label', { class: 'field' }, A.muster, el('textarea', { rows: 3, class: 'mono', 'data-key': `bereich:${i}:muster`, oninput: tippe('muster') }, b.muster)),
        stand,
        el('div', { class: 'row-actions' }, el('button', { type: 'button', class: 'btn', onclick: () => neu(() => entwurf.splice(i, 1)) }, A.entfernen)));
    };
    const vorschlaege = (bereicheInfo?.vorschlaege ?? []).filter((v) => !entwurf.some((b) => b.name === v.bereich));
    return [
      el('p', null, el('strong', null, A.eigene), entwurf.length ? '' : ` ${A.keine}`),
      ...entwurf.map(zeile),
      ...vorschlaege.map((v) => el('div', { class: 'sub-card' }, el('p', null, A.gefunden(v.bereich, v.treffer, v.beispiele)),
        el('button', { type: 'button', class: 'btn', onclick: () => neu(() => entwurf.push({ name: v.bereich, muster: v.muster.join('\n') })) }, A.uebernehmen))),
      bereicheInfo === 'laedt' ? el('p', { class: 'kpi-sub' }, A.suche) : bereicheInfo === 'fehler' ? el('p', { class: 'kpi-sub' }, A.sucheFehler) : null,
      weg,
      ...(meldungBeiBereichen ? speicherMeldungen() : []),
      el('div', { class: 'row-actions' },
        el('button', { type: 'button', class: 'btn', onclick: () => neu(() => entwurf.push({ name: '', muster: '' })) }, A.neu),
        el('button', { type: 'button', class: 'btn primary', disabled: mergeSpeichert, onclick: speichereBereiche }, mergeSpeichert ? T.speichert : A.speichern)),
      el('p', { class: 'kpi-sub' }, A.gueltig),
    ];
  }

  function speichereBereiche() {
    const liste = bereicheEntwurf.map((b) => [b.name.trim().toLowerCase(), b.muster.split('\n').map((m) => m.trim()).filter(Boolean)]).filter(([n, m]) => n || m.length);
    const doppelt = liste.find(([n], i) => liste.findIndex(([x]) => x === n) !== i);
    if (!doppelt) return void speichereWahl({ stoppzonen: Object.fromEntries(liste) });
    meldungBeiBereichen = true;
    einstellungenMeldung = '';
    einstellungenFehler = T.anhalten.doppelt(doppelt[0]);
    render();
  }

  const zeigeBereiche = () => haltFokus(() => document.getElementById('halt-bereiche')?.replaceWith(renderBereiche()));
  let bereicheAbruf = 0; // nur die jüngste Antwort zählt: eine ältere trüge die Trefferzahlen vor dem Speichern
  async function ladeBereiche() {
    const nr = ++bereicheAbruf;
    let info;
    bereicheInfo = 'laedt';
    zeigeBereiche();
    try {
      const res = await api('/api/bereiche', { cache: 'no-store', signal: AbortSignal.timeout(20000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      info = await res.json();
    } catch {
      info = 'fehler';
    }
    if (nr !== bereicheAbruf) return;
    bereicheInfo = info;
    zeigeBereiche();
  }

  function renderAnhalten(s) {
    const A = T.anhalten;
    const name = (k) => A.karten[k][0];
    const halt = (k) => el('li', { class: 'aktiv' }, `‖ ${name(k)}`);
    const typ = s?.dirigent?.tracker_typ;
    return [
      el('section', null, el('h2', null, A.titel), el('div', { class: 'card' },
        el('p', null, A.satz),
        el('ol', { class: 'schritte haelt', 'aria-label': A.weg },
          el('li', null, A.ticket), halt('plan'), el('li', null, A.bau), halt('bereiche'), el('li', null, A.pruefung), halt('merge'), halt('nach'), el('li', null, A.fertig)))),
      !SCHREIBBAR ? el('div', { class: 'banner warn' }, T.anhalten.nurLokal) : !schluessel ? el('div', { class: 'banner warn' }, T.schluesselHinweis) : null,
      ...(SCHREIBBAR && schluessel && !meldungBeiBereichen ? speicherMeldungen() : []),
      SCHREIBBAR && schluessel && !einstellungenDaten && einstellungenFehler ? el('p', null, el('button', { type: 'button', class: 'btn', onclick: () => void ladeEinstellungen() }, T.neuLaden)) : null,
      el('section', null, el('div', { class: 'zwei' }, haltKarte('plan', A.planGilt[typ]), renderBereiche(), renderMerge(), renderNachMerge())),
    ];
  }

  function renderMerge() {
    const d = einstellungenDaten;
    if (!d) return haltKarte('merge');
    const werte = ['selbst', 'dirigent', 'github'];
    const name = (w) => T.merge[w];
    return haltKarte(
      'merge',
      name(d.merge),
      el(
        'label',
        { class: 'field' },
        el('select', { onchange: (ev) => { mergeEntwurf = ev.target.value || null; render(); } },
          werte.map((w) => el('option', { value: w, selected: w === (mergeEntwurf ?? '') }, name(w)))),
      ),
      el('p', { class: 'kpi-sub' }, T.merge.hinweis),
      el(
        'div',
        { class: 'row-actions' },
        el('button', { type: 'button', class: 'btn primary', disabled: mergeSpeichert || !mergeEntwurf || mergeEntwurf === d.merge, onclick: () => void speichereWahl({ merge: mergeEntwurf }) }, mergeSpeichert ? T.speichert : T.merge.speichern),
      ),
    );
  }

  // Namen aus dem Ziel-Repo sind fremde Daten: nur als Text und als Wert der Auswahl.
  function renderNachMerge() {
    const d = einstellungenDaten;
    if (!d || !d.nach_merge) return haltKarte('nach');
    const N = T.nach;
    const ziel = (w) => (w.startsWith('workflow:') ? N.workflow(w.slice(9)) : N.umgebung(w.slice(9)));
    const name = (w) => (w === 'fertig' ? N.fertig : w === 'alt' ? N.alt : `${N.gruen}: ${ziel(w)}`);
    if (d.nach_merge_fest) return haltKarte('nach', name(d.nach_merge), el('p', { class: 'kpi-sub' }, N.festHinweis));
    const z = deployZiele;
    const werte = ['fertig', ...(z?.workflows ?? []).map((w) => `workflow:${w}`), ...(z?.umgebungen ?? []).filter((u) => u.actions === false).map((u) => `umgebung:${u.name}`)];
    if (!werte.includes(d.nach_merge)) werte.push(d.nach_merge);
    // Vorschlag wie bei der Einrichtung (staging.ts zielVorschlag); gespeichert wird erst mit dem Klick.
    const vorschlag = d.nach_merge === 'fertig' ? z?.vorschlag : null;
    return haltKarte(
      'nach',
      name(d.nach_merge),
      vorschlag ? el('div', { class: 'sub-card' }, el('p', null, N.gefunden(ziel(vorschlag))),
        el('button', { type: 'button', class: 'btn', disabled: mergeSpeichert, onclick: () => void speichereWahl({ nach_merge: vorschlag }) }, N.warten)) : null,
      el(
        'label',
        { class: 'field' },
        el('select', { onchange: (ev) => { nachEntwurf = ev.target.value || null; render(); } },
          werte.map((w) => el('option', { value: w, selected: w === (nachEntwurf ?? '') }, name(w)))),
      ),
      z === 'laedt' ? el('p', { class: 'kpi-sub' }, N.laedt) : z === 'fehler' ? el('p', { class: 'kpi-sub' }, N.fehler) : null,
      el('p', { class: 'kpi-sub' }, N.hinweis),
      el(
        'div',
        { class: 'row-actions' },
        el('button', { type: 'button', class: 'btn primary', disabled: mergeSpeichert || !nachEntwurf || nachEntwurf === d.nach_merge, onclick: () => void speichereWahl({ nach_merge: nachEntwurf }) }, mergeSpeichert ? T.speichert : N.speichern),
      ),
    );
  }

  async function ladeDeployZiele() {
    // Nur diese Karte neu aufbauen: das übrige Formular verlöre sonst beim Eintippen den Fokus.
    const zeige = () => document.getElementById('halt-nach')?.replaceWith(renderNachMerge());
    deployZiele = 'laedt';
    zeige();
    try {
      const res = await api('/api/deploy-ziele', { cache: 'no-store', signal: AbortSignal.timeout(35000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      deployZiele = await res.json();
    } catch {
      deployZiele = 'fehler';
    }
    zeige();
  }

  function renderKapazitaet() {
    const d = einstellungenDaten;
    const k = kapEntwurf;
    if (!d || !k) return null;
    const feld = (key, ganz) =>
      el(
        'label',
        { class: 'field' },
        T.kap.felder[key],
        el('input', { type: 'number', min: ganz ? '1' : '0.1', step: ganz ? '1' : '0.1', value: k[key] ?? '', oninput: (ev) => { k[key] = ev.target.value; } }),
        el('span', { class: 'kpi-sub' }, T.kap.hilfe[key]),
      );
    return el(
      'div',
      { class: 'card' },
      el('p', { class: 'mono' }, d.host ? `${T.kap.host}: ${fmtZahl(d.host.ram_gb, 1)} GB RAM · ${d.host.kerne} ${T.kap.kerne}` : T.kap.hostUnbekannt),
      el('p', { class: 'muted' }, d.historie ? T.kap.gemessen(d.historie.anzahl, fmtZahl(d.historie.p90_gb, 1)) : T.kap.keineHistorie),
      el('p', { class: 'mono' }, T.kap.alsBenutzer(d.als_benutzer, d.agent_bereich)),
      el(
        'div',
        { class: 'form-grid' },
        el('label', { class: 'field' }, T.kap.peak, el('input', { type: 'number', min: '0.1', step: '0.1', value: kapBauPeak, oninput: (ev) => { kapBauPeak = ev.target.value; } })),
      ),
      el(
        'div',
        { class: 'row-actions' },
        el('button', { type: 'button', class: 'btn', disabled: kapRechnet, onclick: () => void berechneKapazitaetsVorschlag() }, kapRechnet ? T.kap.rechnet : T.kap.berechnen),
      ),
      kapBegruendung.length ? el('ul', { class: 'kpi-sub' }, kapBegruendung.map((z) => el('li', null, z))) : null,
      el(
        'div',
        { class: 'form-grid' },
        feld('max_parallel', true),
        feld('max_bau', true),
        feld('min_ram_gb', false),
        feld('min_ram_bau_gb', false),
        feld('ram_high_bau_gb', false),
        feld('min_frei_gb', false),
      ),
      el('p', { class: 'kpi-sub' }, T.kap.hinweis),
      el(
        'div',
        { class: 'row-actions' },
        el('button', { type: 'button', class: 'btn primary', disabled: kapSpeichert, onclick: () => void speichereKapazitaet() }, kapSpeichert ? T.speichert : T.kap.speichern),
      ),
    );
  }

  let headerNode = null;
  let mainNode = null;
  let initialRendered = false;

  function ensureLayout() {
    if (!root) return false;
    if (!headerNode || !mainNode) {
      headerNode = el('div');
      mainNode = el('main');
      root.replaceChildren(el('div', { class: 'wrap' }, headerNode, mainNode));
    }
    return true;
  }

  function renderHeaderOnly() {
    if (!ensureLayout()) return;
    haltFokus(() => headerNode.replaceChildren(renderHeader()));
  }

  // Fokus vor dem Bauen sichern: renderUebersicht hängt die Knoten aus `aktionen` schon beim Bauen in die neue Karte um.
  function render() { haltFokus(renderInnen); }
  function renderInnen() {
    if (!ensureLayout()) return;
    headerNode.replaceChildren(renderHeader());
    const tab = aktTab();
    const teile = [];
    if (netzFehler && !letzterStand) {
      teile.push(el('div', { class: 'banner err' }, netzFehler));
    }
    if (letzterStand) {
      if (tab === 'uebersicht') teile.push(...renderUebersicht(letzterStand));
      else if (tab === 'auswertung') teile.push(...renderAuswertung(letzterStand));
      else if (tab === 'einstellungen') teile.push(...renderEinstellungen(letzterStand));
    } else if (tab === 'einstellungen') {
      teile.push(...renderEinstellungen(null));
    }
    if (tab === 'anhalten') teile.push(...renderAnhalten(letzterStand));
    if (tab === 'verbindungen') teile.push(...renderVerbindungen(letzterStand));
    mainNode.replaceChildren(...teile.filter(Boolean)); // die Render-Funktionen liefern null für „nichts“; replaceChildren schriebe sonst „null“
    initialRendered = true;
  }

  async function holeStand() {
    if (pollAktiv) return;
    pollAktiv = true;
    const erster = !letzterStand;
    try {
      const res = await fetch('/stand.json', { cache: 'no-store', signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      letzterStand = await res.json();
      letzterAbrufMs = Date.now();
      netzFehler = '';
      void ladeOffen();
    } catch (err) {
      netzFehler = err?.message ?? String(err);
    } finally {
      pollAktiv = false;
      // Während der Bearbeitung in #einstellungen nicht das Formular neu aufbauen (Fokusverlust verhindern).
      // #anhalten (offene Auswahl) und #verbindungen (Code-Feld) ebenso, nur der erste Stand muss hinein: Er nennt den Tracker.
      if (initialRendered && (aktTab() === 'einstellungen' || (['anhalten', 'verbindungen'].includes(aktTab()) && !erster))) renderHeaderOnly();
      else render();
      if (pollTimer) clearTimeout(pollTimer);
      pollTimer = setTimeout(() => void holeStand(), 5000);
    }
  }

  async function ladeEinstellungen() {
    einstellungenFehler = '';
    einstellungenKonflikt = false;
    try {
      const res = await api('/api/einstellungen', {
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
      einstellungenDaten = body;
      einstellungenEntwurf = structuredClone(body.rollen);
      kapEntwurf = structuredClone(body.kapazitaet ?? null);
      mergeEntwurf = body.merge ?? null;
      nachEntwurf = body.nach_merge ?? null;
      kapBauPeak = body.historie?.p90_gb != null ? String(body.historie.p90_gb) : '';
      kapBegruendung = [];
      if (modellAngebot !== 'laedt') void ladeModelle(); // eigener Abruf, blockiert das Formular nicht
      if (deployZiele !== 'laedt' && !body.nach_merge_fest) void ladeDeployZiele();
      bereicheEntwurf = null;
      if (body.als_benutzer && !body.stoppzonen_datei) void ladeBereiche();
    } catch (err) {
      einstellungenFehler = `${T.ladenFehler}: ${err?.message ?? String(err)}`;
    }
    render();
  }

  async function berechneKapazitaetsVorschlag() {
    if (!kapEntwurf || kapRechnet) return;
    kapRechnet = true;
    einstellungenFehler = '';
    einstellungenMeldung = '';
    einstellungenKonflikt = false;
    render();
    try {
      const peak = Number(kapBauPeak);
      if (!(peak > 0)) throw new Error(T.kap.peakFehlt);
      const res = await api('/api/kapazitaet/vorschlag', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ bau_peak_gb: peak }),
        signal: AbortSignal.timeout(8000),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
      for (const [key, v] of Object.entries(body.vorschlag ?? {})) if (key in kapEntwurf) kapEntwurf[key] = v;
      kapBegruendung = Array.isArray(body.begruendung) ? body.begruendung.map(String) : [];
      einstellungenMeldung = T.kap.vorschlagGefuellt;
    } catch (err) {
      einstellungenFehler = err?.message ?? String(err);
    } finally {
      kapRechnet = false;
      render();
    }
  }

  async function speichereKapazitaet() {
    if (!einstellungenDaten || !kapEntwurf || kapSpeichert) return;
    einstellungenFehler = '';
    einstellungenMeldung = '';
    einstellungenKonflikt = false;
    // Nur geänderte, nicht leere Felder senden; leere werden nicht geschrieben (kein Löschen).
    const ist = einstellungenDaten.kapazitaet ?? {};
    const kapazitaet = {};
    for (const [key, v] of Object.entries(kapEntwurf)) {
      if (v === '' || v === null || v === undefined) continue;
      const n = Number(v);
      if (n !== ist[key]) kapazitaet[key] = n;
    }
    if (!Object.keys(kapazitaet).length) {
      einstellungenMeldung = T.kap.keineAenderung;
      render();
      return;
    }
    kapSpeichert = true;
    render();
    try {
      const res = await api('/api/einstellungen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: einstellungenDaten.revision, kapazitaet }),
        signal: AbortSignal.timeout(8000),
      });
      const body = await res.json();
      if (res.status === 409) {
        einstellungenKonflikt = true;
        throw new Error(body?.fehler ?? T.konflikt);
      }
      if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
      // Neue Revision übernehmen; ein noch nicht gespeicherter Rollen-Entwurf bleibt stehen.
      einstellungenDaten = body;
      kapEntwurf = structuredClone(body.kapazitaet ?? null);
      einstellungenMeldung = T.gespeichert;
      void holeStand();
    } catch (err) {
      einstellungenFehler = err?.message ?? String(err);
    } finally {
      kapSpeichert = false;
      render();
    }
  }

  // Eine Auswahl (merge, nach_merge oder stoppzonen) speichern; der Entwurf der anderen Karten bleibt stehen.
  async function speichereWahl(wahl) {
    if (!einstellungenDaten || mergeSpeichert) return;
    mergeSpeichert = true;
    meldungBeiBereichen = 'stoppzonen' in wahl;
    const gesendet = JSON.stringify(bereicheEntwurf); // was danach getippt wird, bleibt als Entwurf stehen
    einstellungenFehler = '';
    einstellungenMeldung = '';
    einstellungenKonflikt = false;
    render();
    try {
      const res = await api('/api/einstellungen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: einstellungenDaten.revision, ...wahl }),
        signal: AbortSignal.timeout(8000),
      });
      const body = await res.json();
      if (res.status === 409) {
        einstellungenKonflikt = true;
        throw new Error(body?.fehler ?? T.konflikt);
      }
      if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
      einstellungenDaten = body;
      if ('stoppzonen' in wahl) { if (JSON.stringify(bereicheEntwurf) === gesendet) bereicheEntwurf = null; void ladeBereiche(); } else if ('merge' in wahl) mergeEntwurf = body.merge ?? null;
      else nachEntwurf = body.nach_merge ?? null;
      einstellungenMeldung = T.gespeichert;
      void holeStand();
    } catch (err) {
      einstellungenFehler = err?.message ?? String(err);
    } finally {
      mergeSpeichert = false;
      render();
    }
  }

  async function speichereEinstellungenForm() {
    if (!einstellungenDaten || !einstellungenEntwurf || einstellungenSpeichert) return;
    einstellungenSpeichert = true;
    einstellungenFehler = '';
    einstellungenMeldung = '';
    einstellungenKonflikt = false;
    render();
    try {
      const res = await api('/api/einstellungen', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revision: einstellungenDaten.revision, rollen: einstellungenEntwurf }),
        signal: AbortSignal.timeout(8000),
      });
      const body = await res.json();
      if (res.status === 409) {
        einstellungenKonflikt = true;
        throw new Error(body?.fehler ?? T.konflikt);
      }
      if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
      einstellungenDaten = body;
      einstellungenEntwurf = structuredClone(body.rollen);
      einstellungenMeldung = T.gespeichert;
      void holeStand();
    } catch (err) {
      einstellungenFehler = err?.message ?? String(err);
    } finally {
      einstellungenSpeichert = false;
      render();
    }
  }

  async function rufeUpdateApi(pfad) {
    if (updateAktionLaeuft || !SCHREIBBAR) return;
    updateAktionLaeuft = true;
    updateUiFehler = '';
    render();
    try {
      const res = await api(pfad, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{}',
        signal: AbortSignal.timeout(35_000),
      });
      const body = await res.json();
      if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
      if (letzterStand?.dirigent && body?.update) {
        letzterStand.dirigent.update = body.update;
      }
      void holeStand();
    } catch (err) {
      updateUiFehler = err?.message ?? String(err);
    } finally {
      updateAktionLaeuft = false;
      render();
    }
  }

  // Fokus über Neubau oder Umhängen retten: das Element über data-key wiederfinden, im Textfeld auch Auswahl und Rollstand.
  function haltFokus(f) {
    const a = document.activeElement;
    const key = root?.contains(a) ? a.getAttribute('data-key') : null;
    const feld = a instanceof HTMLTextAreaElement ? [a.selectionStart, a.selectionEnd, a.scrollTop] : null;
    f();
    const neu = key && root.querySelector(`[data-key="${CSS.escape(key)}"]`);
    if (!neu || document.activeElement === neu) return;
    neu.focus({ preventScroll: true });
    if (feld && neu instanceof HTMLTextAreaElement) {
      neu.setSelectionRange(feld[0], feld[1]);
      neu.scrollTop = feld[2];
    }
  }

  // Je offene Frage ein Knoten für die Karte ihres Tickets. Jeder Knopf sagt darunter, was danach passiert.
  function baueAktionen() {
    const A = T.aktion;
    let daten = {};
    try { daten = JSON.parse(offenRoh || '{}') ?? {}; } catch { daten = {}; }
    if (daten.gestartet) baueGithub(daten);
    aktionen.clear();
    offeneFragen = daten.offen ?? [];
    for (const o of offeneFragen) {
      const feld = el('textarea', { rows: 3, 'data-key': `${o.frage}:feld`, oninput: (ev) => entwuerfe.set(o.frage, ev.target.value) });
      feld.value = entwuerfe.get(o.frage) ?? '';
      const knopf = (art, text, satz, primary = true) => [
        el('button', { type: 'button', class: primary ? 'btn primary' : 'btn', disabled: aktionLaeuft, 'data-key': `${o.frage}:${art}`, onclick: () => void sendeAktion(o, art, feld.value) }, text),
        el('p', { class: 'kpi-sub' }, satz),
      ];
      const lesen = (key, titel, text) => klapp(`${o.frage}:${key}`, titel, el('pre', null, text));
      const darfBauen = o.arten.includes('plan') || o.arten.includes('plan_stoppzonen');
      aktionen.set(o.ticket, el(
        'div',
        { class: 'aktion' },
        lesen('f', A.frage, o.text),
        o.plan_text ? lesen('p', `${A.plan} (v${o.plan_version})`, o.plan_text) : null,
        o.arten.includes('plan') ? knopf('plan', A.planFreigeben, A.planSatz) : null,
        o.arten.includes('plan_stoppzonen') ? knopf('plan_stoppzonen', A.zonenFreigeben(o.bereiche), A.zonenSatz(o.bereiche)) : null,
        o.plan && !darfBauen ? el('p', null, A.gesperrt) : null,
        o.plan
          ? klapp(`${o.frage}:a`, el('span', { class: 'btn' }, A.aenderung), el('label', { class: 'field' }, A.aenderungFeld, feld), knopf('text', A.aenderungSenden, A.aenderungSatz, false))
          : [el('label', { class: 'field' }, A.antwortFeld, feld), knopf('text', A.antwort, A.antwortSatz)],
      ));
    }
    if (aktTab() === 'uebersicht') render(); // hängt die neuen Knoten in die Karten
  }

  // GitHub-Abschnitt: Warnungen, „Neu in GitHub“ mit Start-Knöpfen, „Gestartet“ mit Modus/Abbruch (nur nicht-finale Status).
  // Alle Texte als Text (el → textContent); den erwarteten Zustand prüft der Server unter der Sperre (409).
  function baueGithub(b) {
    const G = T.aktion.gh;
    const knopf = (text, daten, primary, frage) => el('button', {
      type: 'button', class: primary ? 'btn primary' : 'btn', disabled: aktionLaeuft,
      'data-key': `gh:${daten.aktion}:${daten.issue ?? daten.ticket}:${daten.modus ?? daten.ziel ?? ''}`,
      onclick: () => { if (!frage || window.confirm(frage)) void sende('/api/ticket', daten, G.konflikt, null, true); },
    }, text);
    const sf = b.spiegel_fehler;
    const neu = b.neu?.issues ?? [];
    haltFokus(() => ghNode.replaceChildren(...[
      ghMeldung ? el('div', { class: 'banner warn' }, ghMeldung) : null,
      sf ? el('div', { class: 'banner warn' }, `${G.spiegelFehler} (${sf.aktion}, ${fmtZeit(sf.zeit)}): ${G.journal}`) : null,
      b.neu_fehler ? el('div', { class: 'banner warn' }, G.neuFehler) : null,
      el('p', { class: 'muted' }, G.hinweis),
      el('h3', null, G.neu),
      // Start bindet an den angezeigten Stand (updated_at): hat sich das Issue seither geändert, lehnt der Server ab.
      ...neu.map((i) => el('div', null,
        el('div', { class: 'row-actions' },
          link(`gh:${i.n}`, i.url, `#${i.n}`), ` ${i.titel} `,
          el('span', { class: 'muted' }, `${G.von} ${i.autor || '?'}`), i.fremd ? el('span', { class: 'pill warn' }, G.fremd) : null,
          knopf(G.startPlan, { aktion: 'start', issue: i.n, modus: 'plan', updated_at: i.updated_at }, true),
          knopf(G.startAuto, { aktion: 'start', issue: i.n, modus: 'auto', updated_at: i.updated_at })),
        i.text ? el('p', { class: 'muted' }, i.text, i.gekuerzt ? ` ${G.gekuerzt}` : null) : null)),
      b.neu && !neu.length ? el('p', { class: 'muted' }, G.keineNeuen) : null,
      b.neu?.mehr ? el('p', { class: 'muted' }, G.mehr) : null,
      el('h3', null, G.gestartet),
      b.gestartet.length
        ? el('div', { class: 'scroll' }, el('table', null,
          el('thead', null, el('tr', null, G.spalten.map((h) => el('th', null, h)))),
          el('tbody', null, b.gestartet.map((g) => {
            const anders = g.modus === 'plan' ? 'auto' : 'plan';
            return el('tr', null,
              el('td', null, link(`gh:${g.ticket}`, g.url, g.ticket)),
              el('td', null, g.titel), el('td', null, g.status), el('td', null, g.modus),
              el('td', null, g.final ? null : [
                ...(g.zurueck ?? []).flatMap((z) => [knopf(z === 'review' ? G.zurueckReview : G.zurueckBereit, { aktion: 'zurueck', ticket: g.ticket, ziel: z }, true), ' ']),
                knopf(G.modusAuf(anders), { aktion: 'modus', ticket: g.ticket, modus: anders, erwartet: g.modus }),
                ' ', knopf(G.abbrechen, { aktion: 'abbruch', ticket: g.ticket, erwartet_status: g.status }, false, G.abbrechenFrage(g.ticket)),
              ]));
          }))))
        : el('p', { class: 'muted' }, G.keineGestartet),
    ].filter(Boolean)));
  }

  // Offene Fragen (Datei-Tracker und GitHub, nur mit Schlüssel); neu gebaut wird nur bei geänderter Antwort oder auf Wunsch (neu).
  async function ladeOffen(neu = false) {
    if (!aktionenAn() || !schluessel) return;
    try {
      const res = await api('/api/offen', { cache: 'no-store', signal: AbortSignal.timeout(20_000) }); // GitHub: ein Abruf bis zu 15 s
      const body = await res.json();
      if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
      ghNode.querySelectorAll('[data-ladefehler]').forEach((n) => n.remove()); // erholt: altes Ladefehler-Banner weg
      if (ladeFehler) {
        if (aktionMeldung === ladeFehler) aktionMeldung = '';
        ladeFehler = '';
        neu = true;
      }
      const roh = JSON.stringify(body ?? {});
      if (roh === offenRoh && !neu) return;
      offenRoh = roh;
      baueAktionen();
    } catch (err) {
      aktionMeldung = ladeFehler = err?.message ?? String(err);
      baueAktionen();
      // GitHub: der Fehler auch im GitHub-Abschnitt (sonst nur unter „Wartet auf dich“ sichtbar); der alte Stand bleibt darunter stehen.
      if (letzterStand?.dirigent?.tracker_typ === 'github') {
        ghNode.querySelectorAll('[data-ladefehler]').forEach((n) => n.remove()); // bei wiederholtem Fehler nur ein Banner
        ghNode.prepend(el('div', { class: 'banner warn', 'data-ladefehler': '1' }, aktionMeldung));
      }
      render(); // ein abgewiesener Schlüssel zeigt danach den Hinweis
    }
  }

  // Die Arten und Bereiche prüft der Server noch einmal unter der Ticket-Sperre (409, wenn die Frage nicht mehr gilt).
  function sendeAktion(o, art, text) {
    const daten = { ticket: o.ticket, frage: o.frage, plan_version: o.plan_version, plan_hash: o.plan_hash, bereiche: o.bereiche, art, ...(art === 'text' ? { text } : {}) };
    return sende('/api/aktion', daten, T.aktion.konflikt, () => entwuerfe.delete(o.frage));
  }
  // Gemeinsam für /api/aktion und /api/ticket (gh: Meldung im GitHub-Abschnitt, 409 mit dem Grund des Servers, z. B. „erst GH-2 starten“).
  async function sende(pfad, daten, konfliktText, nachOk, gh = false) {
    if (aktionLaeuft) return;
    aktionLaeuft = true;
    aktionMeldung = '';
    ghMeldung = '';
    const melde = (m) => { if (gh) ghMeldung = m; else aktionMeldung = m; };
    baueAktionen();
    try {
      const res = await api(pfad, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(daten),
        signal: AbortSignal.timeout(gh ? 40_000 : 15_000), // Start: zwei GitHub-Abrufe mit je bis zu 15 s
      });
      const body = await res.json().catch(() => null);
      if (res.status === 409) melde(gh && body?.fehler ? `${konfliktText} ${body.fehler}` : konfliktText);
      else if (!res.ok) throw new Error(body?.fehler ?? `HTTP ${res.status}`);
      else {
        melde(T.aktion.gesendet);
        nachOk?.();
      }
    } catch (err) {
      melde(err?.message ?? String(err));
    } finally {
      aktionLaeuft = false;
      await ladeOffen(true);
      void holeStand();
    }
  }

  window.addEventListener('hashchange', () => {
    if (uebernimmLinkSchluessel()) void ladeOffen(true);
    meldungBeiBereichen = false;
    einstellungenMeldung = ''; // „Gespeichert“ gilt nur für die Seite, auf der gespeichert wurde
    if (mitEinstellungen(aktTab()) && SCHREIBBAR && !einstellungenDaten) void ladeEinstellungen();
    if (aktTab() === 'verbindungen') { void ladeVerbindungen(); void ladeProgramme(); }
    render();
  });

  if (mitEinstellungen(aktTab()) && SCHREIBBAR) void ladeEinstellungen();
  if (aktTab() === 'verbindungen') { void ladeVerbindungen(); void ladeProgramme(); }
  void holeStand();
})();
