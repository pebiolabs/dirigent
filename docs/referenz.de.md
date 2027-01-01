# dirigent: Referenz

Nachschlagewerk zu allen Einzelheiten. Einstieg, Installation und erstes Ticket stehen in [README.de.md](../README.de.md). Alle Schlüssel mit Erklärung stehen in [WORKFLOW.example.de.md](../WORKFLOW.example.de.md), das Sicherheitsmodell in [SECURITY.md](../SECURITY.md) (Englisch). „A“ steht hier kurz für den Session-Benutzer (`session_benutzer`), „Dienst“ für dirigent unter deinem Benutzer.

*This reference exists only in German in v0.3. Start with [README.md](../README.md).*

- [Der Installer im Einzelnen](#der-installer-im-einzelnen)
- [Assistent init und Antwort-Datei](#assistent-init-und-antwort-datei)
- [Token-Datei und doctor](#token-datei-und-doctor)
- [Mit Claude einrichten](#mit-claude-einrichten)
- [Fallstricke](#fallstricke)
- [Bestehende Installation auf eigenen Benutzer umstellen](#bestehende-installation-auf-eigenen-benutzer-umstellen)
- [Mit GitHub Issues einrichten](#mit-github-issues-einrichten)
- [Ausprobieren ohne YouTrack/GitHub](#ausprobieren-ohne-youtrackgithub)
- [Start und Stopp](#start-und-stopp)
- [Updates beim Drain mit Selbstprüfung](#updates-beim-drain-mit-selbstprüfung)
- [KI-Programme aktualisieren](#ki-programme-aktualisieren)
- [Ein Ticket starten](#ein-ticket-starten)
- [YouTrack-App einrichten (optional)](#youtrack-app-einrichten-optional)
- [Reihenfolge: Nachrücker über „depends on“](#reihenfolge-nachrücker-über-depends-on)
- [Nach „In Review“](#nach-in-review)
- [Wer merged? (merge)](#wer-merged-merge)
- [Nach dem Merge (Deploy)](#nach-dem-merge-deploy)
- [Code-Prüfer am PR](#code-prüfer-am-pr)
- [Wache über PR und Staging](#wache-über-pr-und-staging)
- [Kein Zustand wartet ohne Ende?](#kein-zustand-wartet-ohne-ende)
- [Ticket steht auf „Blocked“](#ticket-steht-auf-blocked)
- [Wächter](#wächter)
- [Abo-Limit-Bremse](#abo-limit-bremse)
- [Status-Seite](#status-seite)
- [Evals](#evals)
- [Taskleisten-Symbol](#taskleisten-symbol)
- [WORKFLOW.md anpassen](#workflowmd-anpassen)
- [Test-Datenbank](#test-datenbank)
- [Docker-Sperre](#docker-sperre)
- [Dienst-Zustand](#dienst-zustand)
- [Hülle der Sessions (isolation)](#hülle-der-sessions-isolation)
- [Was wodurch durchgesetzt wird](#was-wodurch-durchgesetzt-wird)
- [CI und Secrets](#ci-und-secrets)
- [Eigener Benutzer (session_benutzer)](#eigener-benutzer-session_benutzer)
- [Weitere Werkzeuge](#weitere-werkzeuge)
- [Prüfung vor der Übernahme](#prüfung-vor-der-übernahme)
- [Übergabe statt Push](#übergabe-statt-push)
- [Session-Benutzer von Hand einrichten](#session-benutzer-von-hand-einrichten)
- [Grenzen mit eigenem Session-Benutzer](#grenzen-mit-eigenem-session-benutzer)
- [Grenzen](#grenzen)

## Der Installer im Einzelnen

Die Befehle für die Installation stehen in [README.de.md](../README.de.md#installation-in-5-schritten).

**Das Skript davor (`bin/install.sh`)** bringt einen frischen Rechner bis zum Installer. Es prüft Linux, Benutzer (nicht root) und Benutzer-systemd, installiert nach Rückfrage fehlende Pakete (nur mit `apt`), Node 24 über nvm und pnpm, schließt nach Rückfrage dein HOME (`chmod 0750 ~`), klont den Zweig `main` nach `~/dirigent` und ruft `node src/main.ts installieren` auf. Ein vorhandenes Node ab 22.18 benutzt es; fehlt pnpm und kann npm ohne sudo nichts global ablegen, nimmt es auch dann nvm. Ein Nein bei Paketen, Node oder pnpm beendet es, beim HOME geht es weiter. Geklont wird erst daneben und dann umbenannt, ein Abbruch hinterlässt also keinen halben Ordner. Liegt in `~/dirigent` schon dieser Klon, bleibt er, wie er ist (aktualisieren mit `dirigent update`); alles andere dort ist ein Abbruch. Ohne Terminal zeigt es nur, was es täte. Anderer Ordner: `DIRIGENT_ZIEL=/pfad` vor `bash` setzen; andere Quelle (etwa ein Fork): `DIRIGENT_QUELLE`.

Der Installer fragt ohne `--sprache de|en` zuerst die Sprache und führt dann durch genau fünf Schritte. Jeder Schritt prüft zuerst, ob er schon erledigt ist (✓); im Terminal zeigt er die Befehle für Anmeldungen, sudo und Installationen, fragt `[j/N]` und prüft danach (`pnpm install` und `gh auth setup-git` laufen ohne Rückfrage). Ein offener Schritt endet mit „Weiter mit: dirigent installieren (setzt bei Schritt n fort)“: erneut aufrufen, Erledigtes wird übersprungen. Ohne Terminal oder mit `--antworten datei.json` zeigt er die offenen Befehle nur und läuft durch.

1. **Voraussetzungen.** Der Installer prüft alles auf einmal: Node ≥ 22.18, `git`, `pnpm`, Benutzer-systemd, `gh`, `bwrap`, `setfacl`/`getfacl`, `curl`, `systemd-run`. Fehlt etwas, nennt er den Befehl (etwa `sudo apt update && sudo apt install gh bubblewrap acl`, für Node den nvm-Weg, für pnpm `npm install -g --allow-scripts=pnpm pnpm`) und schreibt nichts. Sperrt AppArmor bwrap (Ubuntu ab 23.10) und fehlt das Profil, zeigt er auf Debian/Ubuntu die Befehle und richtet es nach deinem `j` mit `sudo` ein; das Profil erlaubt die Namespaces nur `bwrap`. Bei Nein, einem Fehler oder ohne Terminal bleibt es beim Hinweis (siehe „Fallstricke“). Danach führt er bei fehlendem `node_modules` `pnpm install --frozen-lockfile` aus und legt Befehl, Unit und Token-Datei an (Einzelheiten unten).
2. **GitHub-Anmeldung (Dienst-Benutzer).** Der Dienst klont, pusht und öffnet PRs mit deinem gh-Login (bei beiden Trackern). Der Installer führt `gh auth login --git-protocol https --web` aus (du öffnest github.com/login/device im eigenen Browser und gibst den angezeigten Code ein), dann `gh auth setup-git` (trägt den credential helper von gh in `~/.gitconfig` ein). Der Session-Benutzer bekommt keinen GitHub-Zugang.
3. **Ziel-Projekt.** `init` fragt zuerst, woher die Tickets kommen (`github` oder `youtrack`, ohne Vorgabe), dann nach dem Repo, an dem dirigent arbeiten soll (nicht nach dirigent selbst). Bei GitHub Issues: zuerst das Repo; der Installer listet die 20 zuletzt bearbeiteten mit Schreibrecht, du tippst die Nummer oder `besitzer/name` (er prüft Erreichbarkeit, Issues und Schreibrecht; nötig sind Issues, Pull requests, Contents und Actions, jeweils lesen und schreiben), dann der Ordner (Vorgabe `~/<name>`; fehlt der Klon, bietet er `gh repo clone` an), Basiszweig (Vorgabe aus GitHub), Worktree-Ordner, `aufbau` (nur aus einer Lockdatei vorgeschlagen, sonst leer = kein Aufbau), Port (der erste freie ab 8741). Wer fertige PRs merged und was nach dem Merge gilt, fragt er nicht: Das stellst du auf der Status-Seite unter „Wo es anhält“ ein, bis dahin mergst du selbst und ein Ticket ist mit dem Merge fertig. Dann „Wer prüft die Pläne?“: Claude mit einem anderen Modell als der Planer (Vorgabe `sonnet`, kein weiteres Programm), Codex, agy (Antigravity) oder ein lokales Modell; später änderbar in den Einstellungen der Status-Seite. Dann der Session-Benutzer (Vorgabe `dirigent-agent`; bei YouTrack vorher „eigener Linux-Benutzer? [J/n]“, ein Nein zeigt, was das bedeutet, und will bestätigt sein) und mit ihm der Prüfbefehl `pruefung`. Danach steht eine vollständige `WORKFLOW.md`; ein vorhandener Klon wird auf origin, HEAD und Basiszweig geprüft. Gelöscht wird nie etwas.
4. **Session-Benutzer.** Sessions laufen als eigener Linux-Benutzer ohne GitHub-Zugang und ohne Zugriff auf dein HOME (bei GitHub Pflicht, bei YouTrack die Vorgabe; nur wenn du ihn ausdrücklich ablehnst, entfällt der Schritt). Der Installer führt aus: `sudo bin/setup-benutzer.sh <name> --gefuehrt` (du gibst dein sudo-Passwort ein), legt die Code-Ablage für ihn an (dirigent, node, npm, pnpm), installiert fehlende Werkzeuge als dieser Benutzer (Claude Code über dessen Installer; den PATH-Hinweis des Claude-Installers ignorieren, dirigent setzt den PATH selbst; codex mit npm; agy über den Installer von Google), dann die Anmeldungen als dieser Benutzer: `claude auth login`, bei konfiguriertem Prüfer `codex login` und die Antigravity-Anmeldung (`agy`). Du öffnest jeweils die angezeigte Adresse im eigenen Browser und fügst den Code ein. Bei codex meldest du dich in einem Browser auf diesem Rechner an; über SSH oder ohne Bildschirm gibst du stattdessen den angezeigten Code auf der Seite ein (in ChatGPT muss dafür die Anmeldung per Gerätecode eingeschaltet sein). Vorher muss dein HOME für andere zu sein (`chmod 0750 ~`; Schritt 1 weist darauf hin).
5. **Prüfen und starten.** `dirigent doctor` prüft alles einmal zusammen. Der Installer bietet Linger an (`loginctl enable-linger`, damit der Dienst ohne Anmeldung weiterläuft) und fragt bei grünem doctor „Dienst jetzt starten? [j/N]“. Am Ende stehen nur die wirklich offenen Punkte (bei YouTrack: Token in `~/.config/dirigent/env` eintragen und mit `( set -a; . ~/.config/dirigent/env; set +a; dirigent doctor )` prüfen; sonst ggf. `systemctl --user enable --now dirigent`) und die Status-Seite `http://127.0.0.1:<port>/` mit `dirigent schluessel-link` (über SSH: `ssh -L <port>:127.0.0.1:<port> <server>`). Ohne `session_benutzer` melden sich die Prüfer mit eigener Anmeldung an: `dirigent pruefer-login codex`, `dirigent pruefer-login claude` bzw. `dirigent pruefer-login agy` (Antigravity-Anmeldung in der Prüfer-Hülle, gespeichert als Datei im Prüfer-Heim, nicht im Schlüsselbund). Das geht auch auf der Status-Seite unter „Verbindungen“.

**Was er anlegt:** Den Befehl `~/.local/bin/dirigent` (startet `src/main.ts` mit dem absoluten node-Pfad; liegt `~/.local/bin` nicht im PATH, sagt er es und ändert keine Shell-Datei), die Unit `~/.config/systemd/user/dirigent.service` aus `dirigent.service.example` (echter Ordner, absoluter node-Pfad, Dienst-PATH aus den Ordnern der jetzt gefundenen Werkzeuge `node`, `pnpm`, `claude`, `gh`, `git`, `bwrap`, `codex`, `agy`, danach die Pfade der Vorlage; danach `systemctl --user daemon-reload`; `enable --now` nur, wenn du die Schlussfrage „Dienst jetzt starten? [j/N]“ mit j beantwortest, gestellt nur im Terminal, ohne Antwort-Datei, bei grünem doctor und Dienst genau `inactive`; nie `stop` oder `restart`) und die Token-Datei `~/.config/dirigent/env` (neu angelegt: Ordner 0700, Datei 0600, nur ein Kommentar mit `# YOUTRACK_TOKEN=…`, weil der Tracker erst in `init` feststeht; ein vorhandener Ordner behält seine Rechte). Dazu, nur mit grafischer Sitzung, ein Startsymbol: `~/.local/share/applications/dirigent.desktop` (ruft `dirigent oeffnen` auf) und `~/.local/share/icons/hicolor/scalable/apps/dirigent.svg`; geht das nicht (etwa Symlink am Ziel), nennt er den Grund und macht weiter. Fehlt `WORKFLOW.md`, ruft er `init` auf (fragt nach dem Ziel-Projekt, nicht nach dirigent; `--sprache` und `--antworten` gehen durch), sonst `doctor`. Vorhandene Dateien bleiben unverändert; zeigen Unit oder Befehl auf einen anderen dirigent-Ordner, nennt er beide Pfade und ändert ohne `--force` keine der beiden. `--force` ersetzt Befehl, Unit und Startsymbol (der laufende Dienst zieht erst beim nächsten Start um), nie die Token-Datei und nie `WORKFLOW.md`. Nach einem Umzug von Node (etwa eine neue nvm-Version) oder eines Werkzeugs: `dirigent installieren --force`. Pfade mit anderen Zeichen als Buchstaben, Ziffern, Leerzeichen und `_@+.,/-` lehnt er ab. Ein WORKFLOW-Pfad, der wörtlich `installieren` heißt, muss als `./installieren` angegeben werden.

**Danach bei YouTrack:** Token eintragen (Zeile `YOUTRACK_TOKEN=…`), mit geladener Token-Datei prüfen und erst bei grünem `doctor` starten. Der Befehl `dirigent` lädt die Token-Datei nicht. Zusätzlich zu den Programmen des Installers braucht der Betrieb: git 2.18 oder neuer, Anmeldungen der konfigurierten Prüfer (`doctor` sagt, was fehlt) und ein Ziel-Repo mit `origin` auf GitHub. Alles wieder entfernen: [README.de.md](../README.de.md#deinstallation).

## Assistent init und Antwort-Datei

`node src/main.ts init [WORKFLOW.md] [--sprache de|en] [--antworten datei.json] [--force]` fragt Tracker (`youtrack` oder `github`; bei `github` zuerst das Repo der Issues, Vorschlag aus `origin`), Repo (nie der dirigent-Ordner als Vorschlag; `~/` wird aufgelöst), Basiszweig, Worktree-Ordner, `aufbau` (Vorschlag nur aus einer Lockdatei, sonst leer = kein Aufbau), bei YouTrack Tracker-URL, Projekt, eigenen Login und Isolation, Zeitzone, Port, optional den Speicherbedarf eines Builds in GB (daraus der Kapazitäts-Vorschlag; ohne Angabe senkt der Dialog auf Rechnern unter 13 GB RAM `min_ram_gb`, `max_parallel` und `max_bau`, weil sonst kaum ein Ticket startete; bei `--antworten` nicht), wer die Pläne prüft (Claude, Codex, agy oder lokales Modell), und einen eigenen Session-Benutzer (`session_benutzer`, siehe „Eigener Benutzer (session_benutzer)“; Vorgabe bei beiden Trackern; bei YouTrack zuerst „eigener Linux-Benutzer? [J/n]“, dann der Name mit Vorgabe `dirigent-agent`; Ja setzt `isolation = "streng"`, ein Nein zeigt den Warnsatz und will bestätigt sein; fehlt der Benutzer noch, nur ein Hinweis auf `bin/setup-benutzer.sh`). In einer Antwort-Datei gilt bei fehlendem `session_benutzer` dieselbe Vorgabe `dirigent-agent`; `"session_benutzer": "-"` (oder ein leerer Wert `""`) richtet bei YouTrack ausdrücklich ohne ihn ein (mit ⚠). Verträgt sich die Vorgabe nicht mit den übrigen Antworten oder der Vorlage (etwa `isolation = "docker-sperre"`) oder zeigt `origin` nicht auf GitHub, bricht er ab und nennt beide Auswege. Im Dialog entfällt die Frage bei einem `origin` außerhalb von GitHub, weil der Dienst den Stand der Session heute nur dorthin übergeben kann; dann richtet er mit Warnsatz ohne Session-Benutzer ein. Er schreibt `WORKFLOW.md` aus `WORKFLOW.example.<sprache>.md` (nie über eine bestehende Datei ohne `--force`) und ruft danach `doctor` auf. Einen Token fragt er nicht ab. `--antworten` nimmt die Antworten als JSON-Objekt mit den Schlüsseln `sprache`, `repo`, `tracker`, `github_repo`, `basis_zweig`, `worktrees`, `aufbau`, `tracker_url`, `projekt`, `login`, `isolation`, `zeitzone`, `port`, `merge` (fehlt er: `selbst`), `pruefung`, `bau_peak_gb`, `pruefer` (`claude`, `codex`, `agy`, `lokal`), `pruefer_modell`, `pruefer_url` (beide nur mit `pruefer`), `session_benutzer` (fehlende = Vorschlag; fehlt `pruefer`: Codex, wenn es im PATH liegt, sonst eine leere Kette und die Session prüft mit einem Subagenten), etwa für Skripte ohne Terminal.

## Token-Datei und doctor

- Token-Datei `~/.config/dirigent/env` mit der Zeile `YOUTRACK_TOKEN=…` (nur für den eigenen Benutzer lesbar: `chmod 600`). Die Sessions bekommen den Token nicht, ebenso wenig einen `GH_TOKEN`/`GITHUB_TOKEN` des Dienstes (gh arbeitet über `gh auth login`).
- Prüfen ohne etwas zu ändern: `dirigent doctor` (oder `node src/main.ts doctor [WORKFLOW.md]`): Node-Version, Werkzeuge, `gh`-Anmeldung, Token (nur ob gesetzt), YouTrack-Projekt/Feld/Status (nur lesend), Konfiguration, bwrap-Probe in der konfigurierten Hülle, mit `session_benutzer` die Einrichtung dieses Benutzers (ohne ihn nur ein ⚠-Hinweis, kein Fehler), ein ⚠ bei Claude Code älter als 2.1.295 (dort lässt ein gescheiterter Hook den Aufruf durch), `min_ram_gb` gegen den RAM des Rechners. Exit 1, wenn etwas Nötiges fehlt.

## Mit Claude einrichten

Im Repo liegt ein Skill, der durch diese fünf Schritte führt, `doctor` ausführt und dessen Zeilen erklärt. Er führt nichts aus, was du selbst tun musst: den Installer, `sudo`, Logins und Tokens machst du im eigenen Terminal; Claude beantwortet keine Fragen des Installers, liest die Token-Datei nie und ändert nichts außerhalb des dirigent-Ordners.

- Nach dem Klonen: im dirigent-Ordner `claude --plugin-dir ./plugin`, dann `/dirigent:dirigent-einrichten`.
- Ohne Klon über den Plugin-Katalog: `/plugin marketplace add pebiolabs/dirigent`, `/plugin install dirigent@pebiolabs-dirigent`, dann `/dirigent:dirigent-einrichten` (der Skill hilft zuerst beim Klonen).

## Fallstricke

Beim eigenen Session-Benutzer (`session_benutzer`, auch beim Umzug darauf):

1. HOME des Dienstes offen oder mit ACL, etwa ein alter Eintrag für eine freie UID, die `useradd` dann A gibt: `setup-benutzer.sh` bricht ab, `dirigent doctor` prüft als A, dass das HOME zu bleibt. Prüfung: `ls -ld ~` (Modus 0750 oder 0700) und `getfacl -e ~` (kein benannter Eintrag mit wirksamem r oder x); Abhilfe `chmod 0750 ~` bzw. `setfacl -x u:<id> ~` (genau die Befehle, die das Skript beim Abbruch nennt).
2. `npm`/`npx` (neben dem node des Dienstes) und das `pnpm` aus dem PATH des Dienstes kopiert dirigent beim Start nach `code/` in den PATH von A, ohne Netz; `doctor` prüft das Werkzeug zur Lockdatei (`pnpm-lock.yaml` → pnpm, `package-lock.json` → npm) als A hart (✗). yarn stellt dirigent noch nicht bereit (nur Hinweis). Jedes andere Programm aus `aufbau` und `testdb_schema` (etwa `psql`) muss im PATH von A liegen, am einfachsten in `~/.local/bin` von A (Befehl `einrichtung`, Abschnitt „Weitere Werkzeuge“); `doctor` nennt fehlende als Hinweis (–), geprüft wird mit `dirigent doctor`, nicht mit `sudo -u <name> -i` (anderer PATH).
3. Der Paket-Speicher von A kann anfangs leer sein: `aufbau` mit `--offline` scheitert dann beim ersten Bau.
4. Build-Caches im Repo des Dienstes (etwa `.turbo`) sieht A nicht: die ersten Bauten laufen kalt und brauchen anders viel RAM; `ram_peak_gb` der Läufe auf der Status-Seite beobachten und `min_ram_bau_gb` anpassen.
5. Plugins und MCP-Server aus `~/.claude` des Dienstes hat A nicht; was Sessions brauchen, gehört ins Repo (`.mcp.json`, `.claude/`) oder wird als A eingerichtet.

Unabhängig davon: Ubuntu ab 23.10 kann unprivilegierte User-Namespaces per AppArmor sperren (`sysctl kernel.apparmor_restrict_unprivileged_userns` zeigt 1). Dann scheitert bwrap, etwa mit „setting up uid map: Permission denied“, und `dirigent doctor` nennt bei „bwrap-Probe in der Hülle“ den Fehlertext und diese Ursache. Abhilfe, eine von beiden: das AppArmor-Profil für bwrap einrichten (`sudo apt update && sudo apt install apparmor-profiles && sudo cp /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/ && sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict`) oder die Sperre abschalten (`sudo sysctl kernel.apparmor_restrict_unprivileged_userns=0`, dauerhaft über eine Datei in `/etc/sysctl.d/`; das lockert die Sperre für alle Programme). Danach `dirigent doctor` erneut.

## Bestehende Installation auf eigenen Benutzer umstellen

Nur ohne offene Tickets: Worktrees, die noch als dein Benutzer angelegt sind, übernimmt der neue Benutzer nicht; Tickets in Arbeit oder „In Review“ blieben dann liegen. Vorher alle Tickets abschließen (Status-Seite ohne Tickets in Arbeit, Review oder Blocked; `git -C <repo> worktree list` zeigt nur das Haupt-Repo).

1. Drain auslösen und den automatischen Neustart abfangen. Nach dem Drain beendet sich dirigent, die Unit startet es nach 30 s neu (`Restart=always`); ein `stop` in dieser Pause verhindert den Neustart, also auch jedes neue Ticket. `WORKFLOW.md` erst danach ändern, jeder Takt liest sie neu:

   ```
   systemctl --user kill --kill-whom=main -s SIGUSR2 dirigent
   until [ "$(systemctl --user show -p SubState --value dirigent)" = auto-restart ]; do sleep 5; done
   systemctl --user stop dirigent
   ```

2. `WORKFLOW.md` sichern (außerhalb des Repos, etwa `cp WORKFLOW.md ~/.config/dirigent/WORKFLOW.md.vorher`) und ändern: `isolation = "streng"` und `session_benutzer = "dirigent-agent"`.
3. `dirigent installieren` (führt durch die Einrichtung des Benutzers, siehe Schritt 4 und „Fallstricke“), dann `dirigent doctor`, bei Grün `systemctl --user start dirigent`.

Rückweg: Dienst stoppen, die Sicherung `~/.config/dirigent/WORKFLOW.md.vorher` zurückkopieren, Dienst starten.

## Mit GitHub Issues einrichten

Statt YouTrack kann dirigent die Issues des Ziel-Repos nehmen. Gestartet und freigegeben wird dann nur im Dashboard der Status-Seite (`freigabe_logins = ["dashboard"]`); „FREIGABE:“ in einem Issue zählt nie. Die Sessions laufen dabei immer als eigener Linux-Benutzer (`session_benutzer`, Pflicht bei GitHub, siehe „Eigener Benutzer (session_benutzer)“): die Session soll nie an die Anmeldungen und Dateien deines Benutzers kommen. Sie hat keinen GitHub-Zugang: sie committet nur, dirigent übernimmt den geprüften Stand und pusht ihn und öffnet den PR mit deinem gh-Login.

- Nötig sind `sudo`-Rechte für die einmalige Einrichtung des Session-Benutzers und ein HOME, das für andere nicht lesbar ist (`chmod 0750 ~`; `bin/setup-benutzer.sh` bricht sonst ab).
- `node src/main.ts installieren` und in Schritt 3 Tracker `github` wählen (Ablauf in „Der Installer im Einzelnen“): zuerst das Repo der Issues (Nummer aus der Liste oder `besitzer/name`, Rechte werden geprüft), dann der Ordner für den Klon (Vorgabe `~/<name>`, `gh repo clone` wird angeboten) und zuletzt der Session-Benutzer (Vorgabe `dirigent-agent`); YouTrack-URL, Projekt, Login und Isolation entfallen (`isolation = "streng"`), die Zeitzone kommt aus dem System. Einen Token braucht es nicht.
- Die git-Identität des Session-Benutzers legt `setup-benutzer.sh` fest (`<name> <name@dirigent.invalid>`), ohne Frage.
- Eine GitHub-Anmeldung, nur für deinen Benutzer (Dienst): er liest Issues, kommentiert und schließt sie, pusht die Zweige der Sessions und öffnet und merged die PRs (Rechte im Ziel-Repo, jeweils lesen und schreiben: Issues zum Kommentieren und Schließen, Pull requests zum Öffnen und für Merge, Contents für Push und Merge, Actions für den CI-Neustart; mit `umgebung` in `[staging]` dazu Deployments, nur lesen; `dirigent doctor` meldet, wenn das Schreibrecht fehlt). Der Session-Benutzer hat keinen GitHub-Zugang und sieht die Anmeldungen des Dienstes nie; ein altes gh-Login von ihm meldet `dirigent doctor` als entbehrlich. Die Anmeldung läuft über `gh auth login`: `GH_TOKEN`, `GITHUB_TOKEN`, `GH_ENTERPRISE_TOKEN` und `GITHUB_ENTERPRISE_TOKEN` in der Umgebung des Dienstes reicht dirigent an keinen Kindprozess weiter (Sessions, Hook, Planer, Prüfer, Aufbau, auch nicht an eigene `gh`- und `git`-Aufrufe und `doctor`).
- Schritt 5: `dirigent doctor`, bei Grün die Startfrage (sonst `systemctl --user enable --now dirigent`), `dirigent schluessel-link` und Issues im Dashboard starten. Die Liste zeigt je Issue Autor und Textanfang und markiert Autoren, die nicht Besitzer oder Mitglied sind („fremder Autor“); hat sich das Issue seit der Anzeige geändert, lehnt dirigent den Start ab.
- v0.3: ein Projekt (Ziel-Repo) je Rechner und Benutzer; ein anderes Repo braucht ein neues `worktrees`-Verzeichnis.

## Ausprobieren ohne YouTrack/GitHub

```
node src/main.ts demo [--ordner X] [--port N] [--trocken] [--sprache de|en]
node src/main.ts demo ok DEMO-1 [--ordner X]
```

`demo` legt beim ersten Aufruf einen Demo-Ordner an (Standard `$XDG_STATE_HOME/dirigent-demo`, sonst `~/.local/state/dirigent-demo`; nicht im dirigent-Ordner) und startet darauf eine eigene dirigent-Instanz mit Status-Seite auf `http://127.0.0.1:8742/` (`--port` ändert den Port; bei einem vorhandenen Demo-Ordner gilt er nur für diesen Start, dauerhaft steht er als `port` in dessen `WORKFLOW.md`). Im Ordner liegen ein kleines Beispiel-Projekt (`repo/`, ein Rechner mit Test über `node --test`), ein lokales Bare-Repo als einziges origin (`origin.git`), die Tickets (`tickets.json`, Ereignisse unter `tickets/`), eine eigene `WORKFLOW.md` und die Worktrees (`wt/`). Kein Token, kein GitHub, kein YouTrack. Ein späterer Aufruf macht mit dem vorhandenen Stand weiter; einen nicht leeren Ordner ohne Demo-Kennzeichen (`.dirigent-demo`) oder mit fremdem origin (auch über ein `insteadOf` der git-Konfiguration) oder mit Symlinks an `repo`, `wt`, `tickets.json` oder `origin.git` fasst `demo` nicht an. Ein WORKFLOW-Pfad, der wörtlich `demo` heißt, muss als `./demo` angegeben werden.

Zwei Tickets: **DEMO-2** (`auto`) läuft von Plan über Zweitmeinung, Bau, Test und Review bis „In Review“; **DEMO-1** (`plan`) hält nach dem Plan auf „Blocked“, bis `node src/main.ts demo ok DEMO-1` den Plan freigibt. Die Demo endet bei „In Review“ mit dem Zweig `agent/<ticket>` auf dem lokalen origin und dem Worktree zum Ansehen; PR, Merge und Staging gibt es in der Demo nicht. Die Sessions nutzen deinen angemeldeten `claude` (Modell `sonnet`, Zweitmeinung und Review per Subagent). Mit `--trocken` läuft statt `claude` das Skript `bin/demo-claude.mjs`, das die Ablage-Dateien ohne Modell schreibt; das zeigt den Ablauf, beweist aber den Hook (Stoppzonen, Push-Sperre) **nicht**, denn den ruft nur `claude` auf.

Die Demo läuft neben dem echten Dienst (eigener Port, eigene Sperre, eigene Scopes `dirigent_demo-*`, Update, Benachrichtigung und Staging aus, `max_parallel = 2`, `max_bau = 1`, alle 5 s ein Takt), teilt aber Abo-Limit, RAM und CPU mit ihm und weiß nichts von seinen Sessions. Beide laufen aus demselben dirigent-Ordner: Spielt der echte Dienst währenddessen ein Update ein, läuft die Demo auf geändertem Code weiter (dann neu starten). Aufräumen: Instanz mit Strg+C beenden und den Demo-Ordner löschen.

## Start und Stopp

Die Unit legt `node src/main.ts installieren` an (siehe „Der Installer im Einzelnen“). Danach:

```
systemctl --user enable --now dirigent    # erst wenn doctor grün ist
systemctl --user stop dirigent
journalctl --user -u dirigent -f
```

Von Hand statt Installer: `mkdir -p ~/.config/systemd/user`, `cp dirigent.service.example ~/.config/systemd/user/dirigent.service`, darin `WorkingDirectory`, `ExecStart` (absoluter node-Pfad) und `PATH` anpassen, dann `systemctl --user daemon-reload`.

Von Hand, mit gesetztem `YOUTRACK_TOKEN`: `pnpm start`. Ein Stopp (auch `restart`) beendet auch alle laufenden Sessions.

Ein `advisorModel` aus deinen persönlichen Claude-Einstellungen gilt in den Sessions nicht (`CLAUDE_CODE_DISABLE_ADVISOR_TOOL=1`): Wer prüft, steht in `WORKFLOW.md`. Subagenten mit demselben Modell, etwa die Ersatz-Zweitmeinung, laufen weiter.

Jede Session läuft in einer eigenen Scope-Unit `dirigent-<ticket>-<ms>.scope` (`systemd-run --user --scope`), in der Bau-Phase optional mit weicher `MemoryHigh`-Bremse (`ram_high_bau_gb`, kein OOM-Kill, räumt File-Cache und kalte Seiten früh in `zram`): dirigent liest jede Sekunde `memory.peak` und `memory.swap.peak` und schreibt die Spitzen als `ram_peak_gb` und `swap_peak_gb` je Lauf nach `verbrauch.jsonl`; die Status-Seite zeigt sie je Ticket. Ist `systemd-run` nicht nutzbar, starten Sessions wie früher ohne Scope (Warnung im Journal, Werte leer). Scopes liegen außerhalb der Dienst-cgroup: `ExecStopPost` in der Unit beendet sie nach jedem Ende des Dienstes, auch nach einem Absturz, und dirigent startet kein Ticket, für das noch ein Scope läuft. Nach einer Änderung an `dirigent.service`: `systemctl --user daemon-reload`. Nicht gemessen wird, was außerhalb des Scopes läuft, vor allem die Test-DB-Container (`testdb`, Docker-cgroup). RAM-Einstellungen des Rechners (zram, KSM, systemd-Drop-ins) gehören nicht zu dirigent.

Sanfter Neustart, etwa nach einem Update von dirigent, statt `restart`:

```
systemctl --user kill --kill-whom=main -s SIGUSR2 dirigent
```

dirigent startet dann keine neuen Sessions mehr („Drain aktiv“ auf der Status-Seite), lässt die laufenden fertig laufen, wertet sie aus und beendet sich. Die Unit (`Restart=always`) startet es nach 30 s neu. `--kill-whom=main` ist Pflicht: ohne bekämen auch die Sessions das Signal und würden beendet.

## Updates beim Drain mit Selbstprüfung

dirigent kann Updates seiner eigenen Git-Installation kontrolliert beim Drain einspielen: per CLI (`dirigent update`, gleichwertig `pnpm run self-update`), über den `[update]`-Abschnitt in `WORKFLOW.md` (hot-reloadbar) oder per Loopback-Oberfläche (`POST /api/update/pruefen` und `POST /api/update/starten`, nur über `127.0.0.1` mit CSRF-Token, Origin-Prüfung und Schlüssel, siehe „Status-Seite“).

Nach dem Start und dann alle `pruef_intervall_min` Minuten (Standard 60) sucht der Dienst von selbst nach einem Update (`git fetch` im dirigent-Ordner, Arbeitsbaum unberührt) und zeigt es auf der Status-Seite; `aktiv = false` schaltet das ab. Findet er nichts Brauchbares (kein Netz, lokale Änderungen, anderer Zweig), steht der Grund nur im Journal. Von selbst eingespielt wird nur, wenn `aktiv = true` und `auto_drain = true` beide dastehen.

```sh
dirigent update --pruefen              # Remote prüfen (ändert nichts)
dirigent update --trocken --mit-tests  # im temporären Worktree + bwrap-Sandbox prüfen
dirigent update --drain                # Auftrag schreiben und laufenden Dienst via SIGUSR2 drainen
dirigent update                        # direkt aktualisieren, nur bei gestopptem Dienst
```

**Ablauf & Sicherheitsgrenzen:** Vor jedem Drain prüft dirigent die gepinnte Fast-Forward-SHA in einem temporären Worktree (`git worktree add --detach`) ohne Hooks/Skripte (`core.hooksPath=/dev/null`, `--ignore-scripts`, ohne `.pnpmfile.cjs`) und mit minimaler Umgebung (strikt ohne `YOUTRACK_TOKEN`, `GH_TOKEN`, SSH-Socket, `NODE_OPTIONS` oder Webhook-Secrets; Pakete installiert es dort jedes Mal frisch, dafür braucht es die npm-Registry; `'check'` in `bwrap --unshare-net`, `doctor --selbstpruefung` ohne Secrets). Erst wenn alle aktiven Sessions beendet und ausgewertet sind (`entleert()`), erfolgt ein erneuter Sauberkeits-/Revisions-/SHA-Recheck (Abbruch hier lässt lokale Änderungen unberührt), danach das transaktionale `git merge --ff-only` mit frisch installiertem `node_modules`, Rollback-Sicherung des alten und Abschluss-Smoke-Check. Scheitert Apply oder Smoke-Check (oder wurde eine Transaktion per Crash unterbrochen), rollt dirigent atomar auf `altSha` zurück; schlägt auch der Rollback fehl, beendet sich der Dienst fail-closed (Exit 1). Vertrauensgrenze bleibt das konfigurierte Remote-Repository (`[update].remote`).

Von Hand nur aktualisieren, wenn keine Session läuft: Ohne Session-Benutzer zeigt der Hook laufender Sessions auf den Checkout des Dienstes. Wechseln dort gerade Dateien, kann ein einzelner Aufruf einer Session gesperrt werden (sie wiederholt ihn); der eingebaute Update-Weg wartet deshalb, bis keine Session mehr läuft.

## KI-Programme aktualisieren

Claude Code, Codex und agy aktualisierst du auf der Status-Seite unter „Verbindungen“, einzeln oder mit „Alle aktualisieren“. Ohne Klick ändert dirigent nichts daran.

**Suchen.** Nach dem Start und dann täglich (nach einem Fehler stündlich) fragt der Dienst für jedes genutzte Programm die neueste Version ab: Claude bei `downloads.claude.ai`, Codex bei `registry.npmjs.org`, agy mit `agy changelog`. `[update] aktiv = false` schaltet das ab. „Was ist neu“ holt die Änderungen des Herstellers erst beim Aufklappen; bei Codex fehlen dabei Fehlerkorrekturen zwischen zwei Nebenversionen.

**Ablauf.** Nach dem Klick startet nichts Neues mehr. Sind alle Sessions ausgewertet und läuft kein Scope `dirigent-*` mehr, geht es je Programm nacheinander:

1. Sichern, als Kopie neben der Installation (`.dirigent-sicherung-<name>`, je nach Programm 330 bis 430 MB). Ist dafür und für `min_frei_gb` zu wenig Platz, startet nichts.
2. Einspielen: `claude install <version>`, `npm install -g --prefix … @openai/codex@<version>` oder `agy update` (kennt nur die neueste Version). Die Installer laufen mit knapper Umgebung ohne Tokens und ohne Proxy-Variablen; hinter einem Firmen-Proxy aktualisierst du von Hand.
3. Prüfen: Version, Anmeldungen nicht schlechter als vorher und bei Claude eine Hook-Probe: Ein nachgebauter API-Server auf 127.0.0.1 verlangt einen Befehl, und der Hook muss ihn anhalten, auch wenn er abstürzt oder fehlt. Das kostet kein Kontingent.

Scheitert etwas, kommt die Sicherung zurück, und der Rest der Liste bleibt, wie er ist. Danach beendet sich der Dienst, systemd startet ihn neu, und das Ergebnis steht auf der Karte. Solange gewartet wird, geht „Abbrechen“.

**Zurück.** Je Programm bleibt genau eine vorige Version gesichert. „Zurück auf …“ stellt sie ohne Netz wieder her, auf demselben Weg; danach ist sie keine Sicherung mehr.

**Abbruch mittendrin.** Der Stand steht in `<worktrees>/.dirigent/werkzeug-update.json`, bevor sich etwas ändert. Endet der Dienst während des Einspielens, stellt der nächste Start die vorige Version vor dem ersten Takt wieder her. Gelingt das nicht, startet keine Session, bis „Erneut versuchen“ klappt; der Grund steht im Journal. Ist die Datei selbst beschädigt, startet ebenfalls nichts: Prüfe die drei Programme mit `--version`, spiele fehlende neu ein, lösche die Datei und klicke „Erneut versuchen“.

**Ohne Knopf.** Erkannt werden Claude unter `~/.local/share/claude/versions` mit dem Link `~/.local/bin/claude`, Codex als npm-Paket mit Präfix im HOME und agy als einzelne Datei im HOME, jeweils als erster Treffer im PATH des Dienstes. Sonst zeigt die Karte den Befehl zum Kopieren. gh, git und bwrap kommen vom System und bleiben Anzeige. Mit `session_benutzer` gehören die Programme diesem Benutzer, und alle Schritte laufen als er, die ändernden in einem Scope `dirigent-werkzeug-…`.

## Ein Ticket starten

**GitHub Issues:** im Dashboard „Start mit Plan“ oder „Start auto“ (siehe „Mit GitHub Issues einrichten“). Der Rest dieses Abschnitts gilt für beide Tracker, soweit nicht YouTrack genannt ist.

**YouTrack:** Ticket im konfigurierten Projekt (`tracker.projekt`) mit dem Feld `Agent` (`plan` = hält nach dem Plan, `auto` = läuft durch) auf Status „Ready“ setzen. Das Feld `Agent` muss im Projekt existieren, sonst scheitert jede Abfrage mit 400. Das Konto, zu dem `YOUTRACK_TOKEN` gehört, muss in `tracker.bot_logins` stehen (Vorlage: `dirigent`), sonst erkennt dirigent seine eigenen Fragen nicht wieder.

Zwischen zwei Durchläufen pausiert dirigent 30 Sekunden. Vor dem Session-Start, dem Merge-Auftrag und jedem Statuswechsel liest es Status und Agent-Feld erneut. Bei einer Übernahme entfällt die Aktion. Eine laufende Session endet beim nächsten erkannten Wechsel. Lesen und Schreiben in YouTrack sind getrennte Anfragen.

Der erste Lauf endet immer nach Bestandsaufnahme, Plan und Zweitmeinung (Modell `modell`). Nötig ist dabei eine Zweitmeinung zu genau dieser Planfassung. Mit `plan` hält das Ticket dann auf „Blocked“ mit `[dirigent] Frage: Plan zur Freigabe: …`; mit `auto` geht es nach einem gültigen Plan mit Zweitmeinung direkt zum Bau, sofern keine Stoppzone offen und die Prüfung nicht blind ist. Ein `review` aus der Plan-Phase hält das Ticket ohne Merge an. Gebaut wird mit `modell_bau`; erst dann läuft `aufbau`. Die Status-Seite listet „Blocked“ unter „Wartet auf dich“ und „In Review“ unter „Läuft“.

## YouTrack-App einrichten (optional)

Die App in `youtrack-workflow/dirigent-freigabe/` setzt ein einfaches Enum-Feld `Agent` mit `plan` und `auto` sowie `State` mit `Blocked` und `Ready` voraus. Installiere die Projektabhängigkeiten mit `pnpm install`. Setze für die Einrichtung einen separaten `YOUTRACK_API_TOKEN` mit Rechten zum Hochladen und Anhängen von Apps in der Shell. Kein Token gehört in `WORKFLOW.md`. Das Projekt kommt aus `tracker.projekt`, der Host aus `YOUTRACK_HOST` oder standardmäßig `tracker.url`.

```sh
bin/setup-youtrack.sh [WORKFLOW.md]
```

Das Skript validiert die App, lädt sie hoch, hängt sie bei Bedarf an und prüft die Projektliste. Es lädt die festgelegte CLI-Version per `npx`. Danach setzt es die App-Einstellungen **des Projekts** aus `freigabe_logins` und `tracker.bot_logins` (kommagetrennt) und zeigt sie an; von Hand nur, wenn das scheitert. Ohne Freigabe-Logins bleiben die Aktionen gesperrt. Nur Fragen der Bot-Logins zählen.

Bei einer Planfrage gibt es „Plan freigeben“ oder „Plan + Stoppzonen freigeben“ und „Plan ändern“. Bei festen Zonen bleibt nur „Plan ändern“. Für andere Fragen gibt es „Antworten“. Die Aktionen kommentieren unter deinem Login und setzen „Ready“. Freitext mit dem Präfix `Änderung:` oder `Antwort:` erteilt keine Freigabe.

**Board:** Das Skript legt das Feld `Phase` (`tracker.phase_feld`) an und setzt es auf die Karten jedes Boards mit diesem Projekt. Empfohlen: Spalten nach `State` (Ready → In Progress → Blocked → In Review), **keine Swimlanes**. Der Status zeigt den Ablauf, die Phase auf der Karte zeigt, wo dirigent innerhalb von „In Progress“ steht (plan, freigabe, bau, review …). Spalten und Swimlanes setzt das Skript nicht, damit bestehende Boards unverändert bleiben.

## Reihenfolge: Nachrücker über „depends on“

Freie Plätze bekommen zuerst angefangene Tickets („In Progress“, zum Beispiel eine Nacharbeit nach roter CI), dann die auf „Ready“. Innerhalb beider Gruppen gilt die Reihenfolge des Trackers, bei YouTrack das älteste zuerst. Wird ein Platz mitten im Takt frei, vergibt dirigent ihn erst im nächsten.

Soll ein Ticket erst nach einem anderen laufen (gleiche Datei, baut darauf auf), verknüpfe es in YouTrack mit „depends on“ (deutsch „ist abhängig von“), auf GitHub mit „blocked by“, und setze es gleich mit auf „Ready“. Bei GitHub liest dirigent die Verknüpfung nur beim Start im Dashboard, und der Vorgänger muss dort zuerst gestartet sein. dirigent startet ein Ticket auf „Ready“ erst, wenn alle Tickets, von denen es abhängt, „Done“ sind (gemergt und, bei `[staging] aktiv = true`, auf Staging). Solange steht ein Kommentar `[dirigent] wartet auf Vorgänger PROJ-X` im Ticket und der Grund auf der Status-Seite. Bei YouTrack muss der Vorgänger kein dirigent-Ticket sein.

Damit nichts still liegen bleibt, geht das Ticket mit `[dirigent] Angehalten: …` auf „Blocked“, wenn der Vorgänger von selbst nie fertig wird: abgebrochen, im Backlog, für dirigent nicht lesbar, oder die Verknüpfungen bilden einen Kreis. Dann den Vorgänger in Gang bringen oder die Verknüpfung lösen und zurück auf „Ready“. Ein Ticket, das schon läuft („In Progress“), hält eine später gesetzte Verknüpfung nicht an. Ohne Verknüpfung prüft dirigent gemeinsame Dateien erst vor der Bau-Phase, nicht vor dem Plan.

## Nach „In Review“

Mit `session_benutzer` pusht der Dienst und öffnet den PR (siehe „Übergabe statt Push“). Ohne ihn pusht die Session selbst, dabei laufen die Push-Hooks deines Repos, und sie öffnet den PR. Vor jedem Merge-Auftrag prüft dirigent den PR gegen `origin` des konfigurierten Repos auf github.com. Ziel ist `basis_zweig` (Vorgabe `main`), Quelle ist `agent/<ticket>` oder `agent/<ticket>-<n>` im selben Repo. Alle PR-Dateien einschließlich beider Pfade einer Umbenennung müssen die Stoppzonenprüfung bestehen. Bei Abweichungen, unvollständiger Liste oder ab 3000 Dateien hält dirigent an. Bei `merge = "github"` schaltet es danach Auto-Merge (Squash) für die geprüfte Head-SHA ein; die Pflicht-Checks auf dem Basiszweig bleiben nötig. Die Prüfung gilt für den Auftrag. Spätere Pushes auf einen PR mit bereits aktivem Auto-Merge prüft GitHub nach den dort eingerichteten Regeln.

## Wer merged? (merge)

Planen, Bauen, Nacharbeit und PR laufen immer automatisch; `merge` entscheidet nur, wer den fertigen PR merged. `init` schreibt `merge = "selbst"` (in einer Antwort-Datei geht ein anderer Wert), die Status-Seite stellt es unter „Wo es anhält“ um (gilt ab dem nächsten Takt):
- `merge = "github"` (GitHub merged automatisch; gilt auch, wenn der Schlüssel fehlt): der Ablauf unter Nach „In Review“. Sicher nur mit Branch-Schutz und Pflicht-Checks auf der Basis; ohne (etwa private Repos im Gratis-Tarif) merged GitHub sofort, auch ungeprüft (`doctor` warnt dann mit ⚠).
- `merge = "selbst"` (Ich merge selbst): dirigent merged nie. Das Ticket steht auf „In Review“ mit „PR wartet auf deinen Merge“, ohne Zeitgrenze. Rote CI und Konflikt lösen weiter Nacharbeit aus; mergst du, folgt „Done“ bzw. die Staging-Wache.
- `merge = "dirigent"` (dirigent merged nach grünen Prüfungen): dirigent merged selbst, sobald alle neuesten Checks des PR fertig und grün sind und GitHub ihn mergebar meldet, genau die geprüfte Head-SHA (`gh pr merge --squash --match-head-commit`, nie `--auto`); ein neuer Push dazwischen heißt weiter warten. Meldet für einen Stand 10 min lang keine Prüfung, „Blocked“ mit Hinweis (CI einrichten oder „Ich merge selbst“). `staging_max_min` gilt weiter.
- Beim Wechsel auf `selbst` oder `dirigent` schaltet dirigent ein früher eingeschaltetes Auto-Merge an offenen PRs der Tickets aus (je Takt, auch bei „Blocked“); bis dahin steht „Neuer Merge-Modus noch nicht wirksam für: …“ auf der Status-Seite und dirigent merged diese PRs nicht.
- Mit `[rollen.pruefer]` prüft vorher ein eigenes Modell den PR (siehe „Code-Prüfer am PR“). Das geht nur mit `selbst` und `dirigent`: Bei GitHubs Auto-Merge kann dirigent den Merge nicht warten lassen.

## Nach dem Merge (Deploy)

`[staging]` entscheidet, wann ein gemergtes Ticket „Done“ ist. `init` schreibt „fertig mit dem Merge“ (in einer Antwort-Datei geht `nach_merge`); die Status-Seite stellt es unter „Wo es anhält“ um und bietet einen gefundenen Deploy an, wirksam ab dem nächsten Durchlauf der Wache.
- **Fertig mit dem Merge (kein Deploy)**, die Vorgabe: `aktiv = false`. Auch richtig, wenn du per Skript außerhalb von GitHub deployst.
- **Fertig, wenn der Deploy grün ist:** `aktiv = true` und genau ein Ziel. Dann führt nur ein grüner Deploy zu „Done“, nie eine Frist, ein Fehler oder ein fehlender Deploy.

```toml
[staging]
aktiv = true
workflow = "deploy.yml"    # GitHub Actions: ein grüner Lauf auf dem Basiszweig gilt als deployt
# umgebung = "Production"  # statt workflow: Vercel und andere, die selbst GitHub-Deployments anlegen
```

- **`workflow`:** Dateiname aus `.github/workflows`. Ein grüner Lauf gilt als deployt.
- **`umgebung`:** Name der GitHub-Umgebung, die ein Dienst wie Vercel füllt. Preview zählt nur, wenn du Preview als Ziel willst. Füllt GitHub Actions die Umgebung, ist der Workflow das richtige Ziel: Eine Umgebung sagt nicht, welcher Job der Deploy ist. dirigent hält dann mit diesem Hinweis an.
- **Grün** heißt: Ein erfolgreicher Lauf oder ein erfolgreiches Deployment enthält den Merge, und kein anderer Eintrag ohne diesen Merge (etwa ein Rückrollen) und kein Start von Hand läuft noch oder endete später. Neuere Deploys, die den Merge enthalten, stören nie.
- **Rot auf genau dem Merge-Commit:** Bei `workflow` startet dirigent den Lauf einmal neu, danach folgt Nacharbeit mit dem Log auf einem neuen Zweig mit neuem PR. Bei `umgebung` folgt gleich Nacharbeit, denn das Log des Dienstes kann dirigent nicht lesen; die Session stellt den Bau lokal nach. Je Merge-Commit gibt es höchstens eine Nacharbeit (sie zählt gegen `max_nacharbeit`), danach „Blocked“ mit Link.
- **Kein grüner Deploy** nach `staging_max_min` Minuten (Standard 180; ein laufender Deploy mit dem Merge verlängert höchstens auf das Doppelte): „Blocked“ mit dem Grund. Häufig lässt ein Pfadfilter (`paths`) die Änderung aus. Braucht sie keinen Deploy, setze das Ticket selbst auf „Done“. Sonst stelle es nach der Reparatur auf „In Review“ oder „Ready“: Die Frist beginnt neu, eine Session startet nicht.
- **Rechte:** Der gh-Login des Dienstes braucht für `umgebung` zusätzlich Deployments (lesen). `gh auth login` im Browser hat das; nur eng geschnittene Tokens brauchen es eigens.
- `doctor` prüft, ob es das Ziel gibt. In der Antwort-Datei von `init` heißt der Schlüssel `nach_merge` (`fertig`, `workflow:<datei>`, `umgebung:<name>`); fehlt er, bleibt `aktiv = false`. Nach einem Deploy im Repo sucht `init` nicht; die Status-Seite tut es und bietet ein eindeutiges Ziel an.

Grenzen:
- Ist der Workflow grün, aber sein Deploy-Job übersprungen (etwa weil nichts zu deployen war), gilt das als deployt.
- Ein Start von Hand (`workflow_dispatch`) macht kein Ticket fertig, weil die gewählte SHA nicht sichtbar ist. Der nächste automatische Lauf tut es.
- Deployt ein Lauf erst auf Staging und wartet dann auf eine Freigabe für Production, endet er erst mit der Freigabe. So lange wartet das Ticket, höchstens die doppelte Frist.
- Endet ein älterer Lauf vor deinem, hat aber danach noch deployt, sieht dirigent das nicht. Setze für den Deploy `concurrency`, dann laufen Deploys nacheinander.
- dirigent sieht die 100 jüngsten Läufe bzw. Deployments. Ein noch älterer Lauf, den du neu startest, fällt nicht auf.

**Bauform mit vier Namen.** Für einen Deploy, der an einem bestimmten Schritt hängt, gehen statt `workflow` oder `umgebung` alle vier zusammen: `build_workflow` (Lauf mit dem Deploy-Job, Ereignis `workflow_run`), `hand_workflow` (Hand-Dispatch auf dem Basiszweig, der ebenfalls deployt), `deploy_schritt` (Name des Deploy-Schritts) und `gate_schritt` (Schritt, der nur bei Hand-Dispatch mit Eingabe-SHA läuft). Die Einstellungen der Status-Seite zeigen sie nur an. Ihre Regeln stehen unter „Wache über PR und Staging“.

## Code-Prüfer am PR

Optional, nach der Einrichtung aus. `[rollen.pruefer]` in `WORKFLOW.md` (oder „Code-Prüfer“ in den Einstellungen der Status-Seite) lässt ein eigenes Modell jeden fertigen PR prüfen, als letzte Prüfung vor dem Merge. Voraussetzung ist `merge = "dirigent"` oder `"selbst"`; mit Anbieter `claude` muss das Modell ein anderes sein als das des Bauers. Sonst ist `WORKFLOW.md` ungültig und nennt die Abhilfe.

- **Wann:** sobald alle Checks fertig und grün sind und GitHub den PR mergebar meldet. Bei `selbst` ohne jede CI zwei Minuten nach dem Wechsel nach „In Review“. Es läuft höchstens eine Prüfung gleichzeitig, andere Tickets laufen dabei weiter; die Status-Seite zeigt „Prüfung läuft: <Ticket>“. Bei Drain startet keine. Ist Anbieter `claude` durch Abo-Pause oder den Stopp der Bremse gesperrt, prüft der nächste freie (siehe „Ausfall“); ist keiner frei, wartet der PR. Jeder neue Kopf des PR wird neu geprüft.
- **Womit:** Der Prüfer bekommt Dateiliste und Diff genau dieses Commits aus dem Repo des Dienstes (ab der gemeinsamen Basis mit `<basis_zweig>`, höchstens 64 KB; ist er größer, kürzt dirigent je Datei, Dateien einer Prüfliste haben Vorrang, und andere gelöschte Dateien stehen nur mit Namen da) und arbeitet in einem Auszug des Commits, nur lesend, ohne `.git` und Historie. Nichts davon kommt aus dem Ordner der Session. Dateien stehen darin byte-genau, ohne git-Filter; Symlinks und Submodule fehlen und werden ihm genannt. Mehr als 50 000 Dateien, 1 GB insgesamt, 100 MB je Datei oder 30 Sekunden Dauer gelten als Ausfall; so große Projekte gehen nur ohne `[rollen.pruefer]`.
- **Zeitlimit:** 5 Minuten je Prüfung, bei großen Diffs je weitere 64 KB eine Minute mehr, höchstens 15. So lange warten andere PRs auf ihre Prüfung und ein Update auf seinen Neustart. Die Zeit zählt gegen `staging_max_min`.
- **`freigabe`:** Bei `dirigent` folgt der Merge genau dieser SHA, bei `selbst` wartet der PR auf dich.
- **`nachbessern`:** Die Session bessert mit dem Befund nach (zählt gegen `max_nacharbeit`), danach laufen CI und Prüfung neu. Das gibt es einmal je Plan: Fordert die Prüfung am nächsten Stand wieder `nachbessern`, gilt der PR als bestanden und der Befund bleibt als Kommentar stehen.
- **`stopp`:** „Blocked“, kein Merge. „Ready“ lässt die Session mit dem Befund nachbessern. Hältst du den Befund für falsch, merge den PR selbst und stelle das Ticket auf „In Review“.
- **Ausfall des Anbieters** (Kontingent leer, Programm endet mit Fehler, Zeitlimit, nicht startbar): Es übernimmt der nächste Prüfer aus `[zweitmeinung] pruefer` (in den Einstellungen „Wer prüft die Pläne?“), der Reihe nach und nie mit dem Modell des Bauers. Die Plan-Prüfer entscheiden dann also auch über Merges. Jeder neue Stand des PR beginnt wieder beim eingestellten Prüfer. Steht dort kein anderer, gibt es einen zweiten Versuch. Die Status-Seite zeigt den Ausfall oben an.
- **Unbrauchbare Antwort** (ungültig, kein Code gelesen) oder zu großer Commit: ein zweiter Versuch mit demselben Prüfer. Weitergereicht wird hier nie, denn das kann der Inhalt des PR auslösen. Auch ein Fehlerende oder ein Zeitlimit kann im Einzelfall vom PR kommen; der Ersatz prüft dann ebenso vollständig.
- **Kein Prüfer übrig:** „Blocked“ mit dem Grund je Prüfer. „Ready“ versucht es erneut, ohne Session. Das gilt für jeden Halt am Merge-Schritt, mit einer Ausnahme: Steht seit dem Halt ein Kommentar aus `freigabe_logins` da, der mehr enthält als ein bloßes „ok“ oder „ja“ und `FREIGABE:`-Zeilen, startet zuerst eine Session und bekommt ihn.
- **Kommentar:** Jedes Urteil steht einmal als `6-pruefung-….md` am Ticket. Entschieden wird nur nach dem Zustand des Dienstes, nie nach einem Kommentar.

**Prüflisten.** Ohne weitere Angabe prüft er jeden PR allgemein. Mit einer Tabelle `[prueflisten]` in der Stoppzonen-Datei prüft er nur PRs, die einen Bereich mit Liste berühren, und zwar gegen genau diese Listen; alle anderen PRs gelten ohne Lauf als bestanden. Ein Bereich ist jeder Eintrag in `[bereiche]`, unabhängig von seiner Stufe in `[regeln]`. Bei einer Umbenennung zählen alter und neuer Pfad. Die Dateien der getroffenen Bereiche stehen im Diff vorn. Je Liste höchstens 4096 Bytes:

```toml
[regeln]
db = "mensch"          # Stoppzone
texte = "auto"         # keine Stoppzone, eine Prüfliste geht trotzdem

[bereiche]
db = ["db/migrations/**"]
texte = ["src/texte/**"]

[prueflisten]
db = """
- Läuft die Migration auch auf einer Tabelle mit Daten, ohne sie lange zu sperren?
- Gibt es einen Rückweg?
"""
texte = "Steht jeder neue Text in allen Sprachen?"
```

Gelesen wird die Tabelle wie die Stoppzonen von `origin/<basis_zweig>`. Ein Fehler darin (leerer Text, zu lang, Bereich ohne Muster) hält nur Tickets vor dem Merge an, und nur mit gesetzter Rolle; Starts laufen weiter.

Grenze: Das ist eine Qualitätshilfe, keine Sicherheitsgrenze. Mit `session_benutzer` läuft der Prüfer unter dem Benutzer der Session, ohne ihn könnte die Session am Prüfer vorbei selbst mergen; dagegen hilft Branch-Schutz.

## Wache über PR und Staging

Ist der PR ein Draft, geht das Ticket bei der Auswertung oder in der Wache auf „Blocked“, ohne Nacharbeit, CI-Neustart oder Merge. Stelle den PR auf GitHub auf „Ready for review“ und das Ticket zurück auf „Ready“; dirigent holt dann nur den Merge-Schritt nach (keine Session).

Die Wache prüft PRs in „In Review“ mit vorhandenem Worktree nach folgenden Regeln.
- Rote CI: dirigent wartet, bis alle Jobs fertig sind, und startet die gescheiterten je Commit einmal selbst neu. Bleibt es rot, folgt Nacharbeit.
- Konflikt mit dem Basiszweig oder weiter rote CI: Nacharbeit. Der PR bleibt offen, ein eingeschaltetes Auto-Merge ebenso (Konflikt oder rote Checks halten den Merge). dirigent legt einen Auftrag in die Ablage, setzt „In Progress“, und dieselbe Session bessert auf ihrem Zweig nach; gepusht wird einmal am Ende. Nacharbeits-Läufe (rote CI, Konflikt, Staging rot, nicht bestandene `pruefung`, `nachbessern` des Code-Prüfers, fehlendes Feld `inbetriebnahme`) und ihre stillen Fortsetzungen (Rundengrenze, Zeitgrenze) zählen nicht gegen `max_fortsetzungen`, sondern gegen `max_nacharbeit` (Standard 3); sie stehen als `start … nacharbeit` in `laeufe` und überleben so einen Neustart. Ist `max_nacharbeit` erreicht, „Blocked“.
- Gemergt, ohne Staging-Wache (`[staging] aktiv = false`, Vorgabe): Kommentar „PR gemergt“, Status „Done“.
- Gemergt, mit `workflow` oder `umgebung` in `[staging]`: siehe „Nach dem Merge (Deploy)“. Die drei folgenden Punkte gelten für die Bauform mit vier Namen.
- Gemergt, mit Staging-Wache (`aktiv = true`) und Staging enthält den Merge: Kommentar „Staging grün“, Status „Done“. Maßgeblich ist der echte Staging-Stand: die headSha des neuesten Laufs von `build_workflow`, in dem der Schritt `deploy_schritt` grün lief. Ist das der Merge-Commit oder ein Nachfahre, ist das Ticket fertig. Ebenso zählt ein von Hand gestarteter, grüner Lauf von `hand_workflow` (workflow_dispatch auf dem Basiszweig) auf dem Merge-Commit oder einem Nachfahren. Lief darin der Schritt `gate_schritt`, zählt er nicht: Er deployt dann eine eingegebene SHA, die in der Lauf-Liste nicht steht. Ein Deploy direkt auf dem Server ist für die Wache unsichtbar.
- Gemergt und Staging rot auf genau dem Merge-Commit: Nacharbeit auf einem neuen Zweig `agent/<ticket>-<n>` mit neuem PR, oder „Blocked“, wenn die Ursache nicht beim Ticket liegt. Vorher startet dirigent den roten Lauf einmal selbst neu (`gh run rerun --failed`, keine Session) und wartet, solange ein Lauf auf dem Merge-Commit oder einem Nachfahren läuft. Bleibt derselbe Lauf rot, gibt es je Lauf höchstens eine Nacharbeit; lief schon eine oder endete ein Job ohne Ergebnis (Runner-Abbruch), hält das Ticket mit „Staging rot ohne erkennbaren Codebezug“ an. Neustart und Nacharbeit je Lauf-ID stehen in der Datei `laeufe` im Dienst-Zustand und überleben so einen Neustart des Dienstes.
- Ein roter Lauf auf einem späteren Stand gilt nicht als eigener Fehler; das Ticket wartet auf einen grünen.
- Grün, mergebar, Auto-Merge an (`merge = "github"`), aber seit 10 min kein Merge (GitHubs Auto-Merge feuert nicht immer): dirigent merged selbst (`gh pr merge --squash`); die Pflicht-Checks prüft GitHub dabei weiter.
- Nicht bei `merge = "selbst"`: Offen ohne Merge länger als `staging_max_min` seit dem letzten Weg nach „In Review“ (Checks laufen nie fertig, fehlen oder Merge scheitert): „Blocked“ mit Befund „PR offen ohne Merge“. Zurück auf „Ready“ holt nur den Merge-Schritt nach (keine Session) und startet ein neues Fenster; ist der PR inzwischen gemergt, übernimmt die Staging-Wache.
- Ein ohne Merge geschlossener PR führt zu „Blocked“.

## Offene Inbetriebnahme

„Done“ heißt gemergt (und auf Staging), nicht „läuft“. Darum nennt die Session bei jedem `review` im Feld `inbetriebnahme` von `ergebnis.json`, was nach dem Merge noch fehlt. In Betrieb gilt ein Dienst, Timer, Cron, Schalter oder Skript erst nach einem echten Lauf; ein Test gegen eine Attrappe ist kein Beleg.

```json
{"ergebnis":"review","text":"…","inbetriebnahme":[{"was":"Timer auf dem Server einschalten","wer":"mensch","beleg":"erster Lauf steht im Journal"}]}
```

Höchstens 20 Schritte, je Feld eine Zeile bis 500 Zeichen; `[]` heißt: nichts offen. Ob eine leere Liste stimmt, prüft dirigent nicht.

- **Leere Liste:** „Done“ ohne weiteres Ticket.
- **Offene Schritte:** Vor „Done“ legt dirigent ein Ticket „In Betrieb nehmen: …“ mit allen Schritten an und nennt es im Kommentar. YouTrack: Status `tracker.offen` (Vorgabe „Backlog“, muss es im Projekt geben), Feld `Agent` leer, verknüpft mit „relates to“, Pflichtfelder und eingeschränkte Sichtbarkeit wie beim Original. GitHub: Issue im selben Repo mit Verweis `#<n>`, nicht gestartet. dirigent führt die Schritte nie selbst aus.
- **Geänderte Liste** nach einer Nacharbeit: Ein neues Feld ersetzt die alte Liste ganz, ohne Feld gilt die alte weiter. Gibt es zur alten Liste schon ein Ticket, entsteht ein neues mit dem Satz „Ersetzt …“.
- **Feld fehlt ohne frühere Liste oder ist ungültig:** Die Session bekommt je Planversion einmal den Auftrag, nur `ergebnis.json` neu zu schreiben (zählt gegen `max_nacharbeit`). Ist es danach immer noch nicht gültig: „Blocked“.
- **Anlegen oder Verknüpfen scheitert:** kein „Done“. Ein Kommentar nennt den Grund, jede Wache versucht es erneut. Nach `staging_max_min` ab dem ersten Fehlschlag „Blocked“; zurück auf „Ready“ beginnt ein neues Fenster, ohne Session. Bleibt offen, ob ein Ticket entstanden ist (Zeitablauf, Fehler 5xx), sucht dirigent erst danach und legt frühestens nach 10 Minuten neu an; in seltenen Fällen entsteht so ein doppeltes Ticket.
- **Ältere Tickets,** die beim Einspielen dieser Fassung schon auf „In Review“ standen: „Done“ mit dem Satz „Inbetriebnahme nicht abgefragt“.

Eine bestehende `WORKFLOW.md` braucht das Feld im Prompt (Schritt 5 und der Absatz darunter in `WORKFLOW.example.de.md`), sonst fragt dirigent bei jedem Ticket einmal nach. Setzt du ein Ticket selbst auf „Done“, entsteht kein Folgeticket.

## Kein Zustand wartet ohne Ende?

Die Wache prüft PRs und Staging jeden vierten Durchlauf. Vorgänger prüft dirigent, wenn das Ticket für einen Start infrage kommt. Bei langen Durchläufen kann die Meldung später eintreffen.

- Ein offener Vorgänger darf ein Ticket auf „Ready“ für `vorgaenger_max_min` Minuten aufhalten (Standard 1440, ein Tag). Der Wartekommentar speichert den Beginn auch über einen Neustart. Danach nennt dirigent die offenen Vorgänger und setzt „Blocked“.
- Eine Session endet nach `haenger_min` ohne Aktivität oder nach `max_lauf_min` Laufzeit. Beim ersten Laufzeitlimit ist eine Fortsetzung möglich. Sind die Versuche nach `max_fortsetzungen` erschöpft, geht das Ticket auf „Blocked“. Git und gh im Dienst haben in der Regel höchstens 60 Sekunden je Aufruf (Übernahme und Rettung von Commits bis 5 Minuten), der Aufbau 20 Minuten, `pruefung` höchstens `pruefung_min` (Standard 15, höchstens 60), Start und Stopp der Test-DB je zwei Minuten. Ein Fehler beim DB-Start geht als Hinweis an die Session.
- Die PR-Frist von `staging_max_min` Minuten (Standard 180) beginnt beim Wechsel nach „In Review“; bei `merge = "selbst"` gilt sie erst nach dem Merge. Fehlt der Zeitpunkt, zählt die erste Beobachtung. Nach dem Merge gilt dieselbe Frist für Staging. Ein laufender Deploy auf dem Merge oder einem Nachfahren kann sie bis auf das Doppelte verlängern. Bei eigenem roten Lauf gelten die Regeln zur Nacharbeit.
- Wiederholte Git- oder GitHub-Fehler setzen die Uhr der Wache nicht zurück. Nach Ablauf meldet sie den Fehler und setzt „Blocked“, sofern der Tracker erreichbar ist und das Ticket noch zu dirigent gehört. Scheitert der Abruf der Wartenden, fällt die Wache für diesen Durchlauf aus.

Für „Blocked“, fehlenden RAM oder Platz, belegte Bauplätze, konkurrierende Dateien, fehlende Worktrees in „In Review“ und eine nicht erreichbare Tracker-API gibt es keine allgemeine Frist. Prüfe bei ausbleibendem Fortschritt die Status-Seite und das Journal.

## Ticket steht auf „Blocked“

Die Session hat eine Frage oder dirigent hat angehalten. Der letzte Kommentar mit `[dirigent]` sagt, warum. Bei GitHub Issues antwortest du im Dashboard; Kommentare auf GitHub zählen nie. Bei YouTrack antwortest du als normaler Kommentar. Soll ein gesperrter Bereich freigegeben werden, schreib in eine eigene Zeile `FREIGABE: <bereich>` (gleichwertig `APPROVAL: <bereich>`). Als Antwort auf die Plan-Frage zählt nur ein Bereich, den die Dateiliste des Plans berührt; als Antwort auf eine Frage oder einen Halt aus dem Bau zählt jeder Bereich aus der Stoppzonen-Datei. Dann das Ticket zurück auf „Ready“ setzen. Vorab geht es bei YouTrack auch: `FREIGABE: <bereich>` in der Ticket-Beschreibung oder in einem Kommentar vor der ersten Frage gilt für jeden genannten Bereich, schon im ersten Lauf. `FREIGABE:` zählt nur am Zeilenanfang und nur von den Logins in `freigabe_logins`; die Beschreibung nur, wenn einer von ihnen das Ticket angelegt hat. Ebenso zählt als Plan-Freigabe nur deren Antwort. Feste Bereiche (`dirigent-fest`, `deploy-workflow`, `.env*` außer `.env.example`) öffnet keine Zeile; berührt ein Plan sie, steht in der Frage „nicht freigebbar“.

Steht ein Ticket nach einem Halt der Staging-Wache oder wegen des Folgetickets („Offene Inbetriebnahme“) auf „Ready“ und ist sein PR schon gemergt, startet dirigent keine Session, sondern setzt es zurück auf „In Review“; die Staging-Wache übernimmt. Nach jedem anderen Halt läuft eine normale Session. Nach einem Halt der Staging-Wache also nach dem Deploy auf „In Review“ stellen, nicht auf „Ready“. Mit `workflow` oder `umgebung` in `[staging]` geht beides, und die Frist beginnt neu.

Endet ein Lauf an der Wandzeit `max_lauf_min`, setzt dirigent einmal je Ticket still fort; beim zweiten Mal hält es an.

Beim Plan zur Freigabe: Gebaut wird, wenn die erste Zeile deiner Antwort mit `ok`, `okay`, `go`, `ja`, `passt`, `freigegeben`, `yes`, `approved` oder `lgtm` beginnt, höchstens vier Wörter hat und keine Einschränkung enthält (etwa „aber“, „nicht“, „ändern“ oder ein Fragezeichen). Jede andere Antwort (Frage, Änderungswunsch) geht an die Session zurück; sie legt einen überarbeiteten Plan (`1-plan-2.md` …) vor und fragt erneut. Fehlt zu einem Plan die Zweitmeinung, setzt dirigent die Claude-Session je Planfassung einmal mit dem Auftrag fort, sie nachzuholen; fehlt sie dann immer noch, hält es an.

**Benachrichtigung bei „Blocked“:** Über `[benachrichtigung]` in `WORKFLOW.md` (hot-reloadbar) kann dirigent neu blockierte Tickets asynchron und dedupliziert per Webhook (`webhook_format = "json" | "ntfy" | "slack" | "discord"`, mit optionalem Bearer-Token aus `webhook_token_env`, das vor allen Sessions gesperrt bleibt) oder per `notify-send` (`desktop = true`) melden. `webhook_url` gilt als vertrauenswürdige Betreiberkonfiguration (HTTPS-Pflicht außerhalb Loopback, Redirects gesperrt, URL wird wie ein Secret nie geloggt oder in `/stand.json` ausgegeben); mit `mit_grund = false` unterbleibt der Grund-Text in Webhooks und Desktop-Popups. Auf demselben Weg kommt eine Meldung je Ausfall eines Prüfers (im Format `json`: `"ereignis": "pruefer_ausfall"`, `"ticket": null`).

## Wächter

`dirigent waechter [WORKFLOW.md]` gibt den Auftragstext für eine geplante Aufgabe in Claude Code aus (Anlegen in vier Schritten: README.de.md „Wächter“). Der Text geht auf stdout, Hinweise auf stderr. Der Befehl ändert nichts und legt keine Aufgabe an. Vorlagen sind `plugin/waechter.de.md` und `plugin/waechter.en.md`, die Sprache kommt aus `sprache`. Eingesetzt werden nur Repo oder YouTrack-Projekt, das Kürzel der Tickets und bei YouTrack Statusfeld und Statusnamen, nie Tokens, Logins, Pfade oder Adressen. Ändern sich diese Werte, gib den Text neu aus und ersetze ihn in der Aufgabe. Für die Demo gibt es ihn nicht.

- **Was er sieht:** Bei GitHub die Kommentare, die dirigent ans Issue spiegelt (Frage, Plan, Zweitmeinung; gekürzt erst ab rund 60 000 Zeichen), dazu Code und PRs. Antworten und Freigaben aus dem Dashboard sieht er nicht, darum nennt er ein Ticket nur „vermutlich“ wartend. Bei YouTrack liest er Status und Kommentare über den Konnektor. Das Dashboard, deinen Rechner und den Schlüssel der Status-Seite erreicht er nie.
- **Was ihn am Schreiben hindert:** nur die erste Regel im Text. Läufe in der Cloud fragen in der Regel nicht nach, bevor sie etwas tun, und Konnektoren lassen sich je Aufgabe nur ganz zu- oder abschalten. Bei GitHub gibt ein Kommentar nie etwas frei; mit dem GitHub-Zugang der Aufgabe wären aber Push, Merge und das Schließen eines Issues möglich. Eine echte Sperre hast du nur bei YouTrack, mit einem Konto, das nur Leserechte hat. Es darf nicht in `freigabe_logins` stehen (sein Kommentar könnte einen Plan freigeben, mit `FREIGABE: <bereich>` eine Stoppzone öffnen oder eine Freigabe löschen) und nicht in `bot_logins` (sein Kommentar könnte als Frage von dirigent gelten).
- **Takt:** höchstens stündlich. Wähle eine Zeit neben der vollen Stunde, etwa 8:07 Uhr; Läufe zur vollen Stunde starten oft einige Minuten später.
- **`/schedule`:** legt im Terminal ebenfalls Aufgaben an, fragt aber im Gespräch nach. Prüfe danach auf der Webseite, dass der Text vollständig ist und welche Konnektoren dabei sind.

## Abo-Limit-Bremse

Aus gemessenen `rate_limit_event`-Signalen (`five_hour`, `seven_day` …) drosselt bzw. pausiert `[limit]` (Standard: `drossel_ab = 0.80` auf `drossel_parallel = 1`, `stopp_ab = 0.92`, Verfall ohne Reset-Zeit nach `verfall_min = 60` min) proaktiv **neue Claude-Starts**, bevor das harte Limit erreicht wird. Laufende Sessions werden nicht abgebrochen; Nicht-Claude-Planer (`codex`, `lokal`) starten weiter. Nach Ablauf von `resetsAt` bzw. `verfall_min` hebt sich die Bremse selbstständig wieder auf. Die bestehende harte Abo-Pause (`pauseBis` bei `rejected`) sperrt weiterhin unabhängig von `limit.aktiv` alle neuen Starts. Zustand, Schwellen und frische Fenster stehen im Übersicht-Tab und unter `limit.bremse` / `limit.fenster` in `/stand.json`.

## Status-Seite

`http://127.0.0.1:<port>/` (HTML-Oberfläche ohne Framework/Build-Schritt, pollt `/stand.json` alle 5 s) und `http://127.0.0.1:<port>/stand.json` (versionierter JSON-Schnappschuss `schema_version: 1`, `Cache-Control: no-store`), weitere schreibgeschützte Adressen über `status_hosts` (`"tailscale"` = Adresse aus `tailscale ip -4`, neuer Versuch alle 60 s). Fünf Ansichten: **Übersicht** (siehe unten), **Auswertung** (siehe unten, strikt ohne Schätzwerte, fehlende Werte als `–`/`null`), **Wo es anhält** (die vier Haltepunkte: Plan, geschützte Bereiche, Merge, nach dem Merge; Merge, Deploy-Ziel und mit `session_benutzer` eigene Bereiche sind dort umstellbar), **Verbindungen** (Anmeldungen bei GitHub, Claude, Codex und agy, siehe unten) und **Einstellungen** (Rollen und Effort, Kapazität; gespeichert wird auf beiden Seiten direkt in `WORKFLOW.md` unter Beibehaltung von Kommentaren und Prompt-Rumpf). Die Seite ist hell; dunkel oder wie das System stellst du unter Einstellungen, „Darstellung“ ein, das gilt nur in diesem Browser. Die Oberfläche läuft unter strikter CSP (`default-src 'self'`, keine Inline-Skripte) und Host-Allowlist (DNS-Rebinding-Schutz). Änderungen über `/api/einstellungen` sind ausschließlich über Loopback (`127.0.0.1`) mit CSRF-Token und Same-Origin-Prüfung erlaubt; `status_hosts` bleiben rein lesend. Das Modell-Feld schlägt die Modelle vor, die der Anbieter meldet (`GET /api/modelle`, nur Loopback mit CSRF-Token): codex über `codex debug models`, lokal über `GET <url>/models` für die URLs aus `WORKFLOW.md`, claude nur feste Aliasse (`opus`, `sonnet`, `haiku`, `fable`), agy über `agy models`; freie Eingabe bleibt immer möglich. Ob die Anbieter angemeldet sind, steht unter „Verbindungen“. `fable` ist nicht in jedem Claude-Abo enthalten; dann kostet jede Prüfung Nutzungsguthaben, und `claude -p` fragt davor nicht nach. Die Abfrage läuft nur beim Öffnen der Einstellungen (höchstens 5 s je Quelle, Modell-Listen 60 s gemerkt, Fehler nur 10 s), nie im Takt, und `init` nennt das Angebot nach dem Schreiben unverbindlich.

**Öffnen.** Das Startsymbol „dirigent“ im Anwendungsmenü und `dirigent oeffnen [WORKFLOW.md]` öffnen die Seite im Standardbrowser (`xdg-settings get default-web-browser`). Ist das Brave, Chrome, Chromium, Edge oder Vivaldi als Paket (Brave und Chromium auch als Snap), bekommt sie ein eigenes Fenster (`--app`), sonst einen Reiter über `xdg-open`, auch bei Flatpak. Geöffnet wird nur die Adresse, nie der Schlüssel: Er stünde sonst in der Prozessliste. Öffne darum den Link aus `dirigent schluessel-link` einmal im Standardbrowser. Läuft der Dienst nicht, sagt eine Benachrichtigung, wie du ihn startest; gestartet wird er dabei nicht. Das Symbol legt `dirigent installieren` an, auch nachträglich. Passiert beim Klick gar nichts, zeigt der Befehl meist auf ein entferntes Node: `node src/main.ts installieren --force` im dirigent-Ordner setzt ihn neu.

**Übersicht.** Von oben nach unten:

- **Kopf:** wie viele Tickets dich brauchen (auch als Zahl im Titel des Browser-Tabs), wie viele Sessions arbeiten, und ob der Dienst läuft (gelb: seit über 90 s kein Takt, rot: keine Verbindung).
- **Prüfer fällt aus,** nur solange es so ist: wer ausfällt (Code-Prüfer oder erster Plan-Prüfer), ob das Kontingent leer ist oder er nicht antwortet, wann er wiederkommt, falls der Anbieter das meldet, und wer jetzt prüft. Rot heißt, dass keiner mehr frei ist. Der Hinweis leuchtet beim Erscheinen kurz auf und steht als „⚠“ im Titel des Browser-Tabs. Er verschwindet, sobald der Prüfer wieder antwortet oder ein anderer eingestellt ist, spätestens 24 Stunden nach dem letzten Ausfall. „Prüfer umstellen“ (nur auf dem Rechner selbst) führt zur Einstellung. In `/stand.json`: `dirigent.pruefer_hinweise`.
- **Probleme,** nur wenn es welche gibt: Meldungen des Dienstes (Drain, Abo-Pause, ungültige `WORKFLOW.md`, zu wenig Platz), zu wenig RAM, Abo-Drossel, ein Update, das auf dich wartet, läuft oder gescheitert ist.
- **Wartet auf dich:** je Ticket auf „Blocked“ Titel (Link ins Ticket), Grund, Schritt und wie viele zurückgehaltene Tickets direkt darauf warten; zuerst die mit den meisten, dann die ältesten. Neben der Überschrift steht, wie viele Pläne, Fragen und angehaltene Tickets es sind. Bis zu drei Tickets sind Karten; ab vier sind alle Zeilen mit gekürztem Titel und Grund (ein Klick auf den Grund zeigt alles), ab der neunten hinter „Weitere zeigen“. Mit YouTrack führt der Link ins Ticket. Mit GitHub Issues entscheidest du direkt hier: „Freigeben und bauen“, „Plan und Bereich … freigeben“ (geschützter Bereich), „Änderung verlangen“ oder „Antwort senden“; unter jedem Knopf steht, was danach passiert.
- **Läuft:** je Session der Schritt (Plan, Bau, Prüfung und Merge, mit `[staging]` auch Deploy) und die Tätigkeit im Klartext, etwa „Führt Tests aus, Meldung vor 4 s“. Ein Klick darauf zeigt Modell, Cache, Kosten und RAM. Die Tätigkeit kommt aus einer festen Liste; den Befehl selbst speichert dirigent nicht, und er steht nie in `/stand.json`. Darunter die Tickets mit offenem oder gemergtem PR.
- **Heute:** fertige Tickets, Tokens und Kosten der heute beendeten Läufe, dazu die letzten 7 Tage als Balken und die Auslastung des Claude-Abos, soweit Claude sie meldet. Kosten zählen nur, wenn sie je Modell erfasst sind; sonst steht dort „erfasst bei n von m Läufen“.
- **Als Nächstes:** zurückgehaltene Tickets nach Grund gezählt, die Liste zum Aufklappen.
- **Fußzeile:** Sessions, Bauplätze, RAM, Platz, Werkzeug-Versionen.

In `/stand.json` stehen dafür `dirigent.staging_aktiv`, `schritt` (je Lauf und je wartendem Ticket, `null` ohne lesbaren Datensatz), `laeufe[].taetigkeit` und in `auswertung.tage_7[]` die Werte `fertig`, `laeufe`, `tokens_summe`, `kosten_usd` und `kosten_laeufe` (nicht gemessen = `null`).

**Verbindungen.** Oben steht, was verbunden ist oder schon eine Anmeldung hat, unter „+ Verbinden“ der Rest. Die Zustände fragt dirigent nur beim Öffnen der Seite ab (`gh auth status`, `claude auth status`, `codex login status`, `agy login --status`), nie im Takt. Mit `session_benutzer` gelten Claude, Codex und agy für diesen Benutzer. Ohne ihn hat Claude zwei Karten: „plant und baut“ (dein HOME) und „prüft“ (Prüfer-Heim); Codex und agy melden sich im Prüfer-Heim an. YouTrack und das lokale Modell sind nur Anzeige. Darunter stehen die KI-Programme mit ihren Versionen (siehe „KI-Programme aktualisieren“). In der Demo und über `status_hosts` zeigt die Seite nur einen Hinweis.

- **Nicht angemeldet:** „Anmelden“ startet die Anmeldung des Programms im Hintergrund. Die Seite zeigt den Link zum Anbieter und bei GitHub und Codex einen Code, den du dort eingibst; bei Claude und agy fügst du den Code von dort in die Seite ein. Es läuft höchstens eine Anmeldung, höchstens 15 Minuten; „Abbrechen“ und das Ende des Dienstes beenden sie samt allen Prozessen. Den Knopf gibt es nur, wo sicher keine Anmeldung liegt: `gh` kennt weder Token noch Konto, bei den anderen fehlt die Zugangsdatei. Bei GitHub fordert dirigent dabei zusätzlich das Recht `workflow` an, sonst scheiterten Pushes mit Dateien unter `.github/workflows`. Ob es geklappt hat, entscheidet danach allein eine neue Abfrage.
- **Nicht prüfbar:** Eine Anmeldung liegt da, gilt aber gerade nicht (abgelaufen, Netz oder Anbieter weg), oder die Abfrage ist gescheitert. „Im Terminal neu anmelden“ öffnet auf dem Bildschirm des Rechners ein Terminalfenster mit `dirigent anmelden <ziel>`. Es sagt, welche Anmeldung ersetzt wird, und fragt [j/N]. dirigent nimmt das erste vorhandene von `xdg-terminal-exec`, `x-terminal-emulator`, `konsole`, `gnome-terminal`, `ptyxis`, `kitty`, `alacritty` und `xterm`. Ohne grafische Sitzung (Server, SSH) steht dort nur der Befehl; er läuft in jedem Terminal. Ziele: `github`, `claude-bau` (nur ohne `session_benutzer`), `claude`, `codex`, `agy`. Bei GitHub läuft `gh auth refresh` (kennt `gh` kein Konto: `gh auth login` und `gh auth setup-git`): Zusätzliche Rechte (Scopes) übernimmt `gh` nur, solange die alte Anmeldung noch gilt; sonst danach `gh auth refresh -s <Recht>`.
- **Sicherheit:** Aus der Ausgabe des Programms übernimmt dirigent nur Adresse und Gerätecode, und die Adresse nur, wenn sie https ist und zu Host und Pfad des Anbieters passt. Beides steht nur in der Antwort der geschützten Route, nicht in `/stand.json`. Ein eingefügter Code geht direkt an das Programm und erscheint weder in der Befehlszeile noch im Log noch in einer Antwort. Grenze: Eine Session kann ein Programm im Bereich ihres Benutzers austauschen; ein eingefügter Code landet dann bei diesem, oder die Seite des Anbieters fragt nach der Zustimmung für eine fremde Anwendung, genau wie bei einer Anmeldung im Terminal. Lies darum auf der Seite des Anbieters, wem du zustimmst.

**Schlüssel.** Alle Routen unter `/api/` (Einstellungen lesen und speichern, Kapazitäts-Vorschlag, Modell-Angebot, Verbindungen, Update-Knöpfe) verlangen zusätzlich den Kopf `X-Dirigent-Schluessel`, denn das Token steht in der HTML-Seite und eine Session erreicht 127.0.0.1. Der Schlüssel liegt in `<worktrees>/.dirigent/schluessel` (64 Hex-Zeichen, 0600; `.dirigent` ist für Sessions in beiden Hüllen verdeckt), entsteht beim Dienststart, falls er fehlt, und erscheint nie im Log, in `/stand.json` oder in der Seite. Einmal im Terminal `dirigent schluessel-link [WORKFLOW.md]` ausführen und den ausgegebenen Link `http://127.0.0.1:<port>/#k=…` öffnen: die Seite merkt sich den Schlüssel im Browser (`localStorage`) und entfernt ihn aus der Adresszeile. `dirigent schluessel-link --neu` ersetzt den Schlüssel; er gilt sofort, ohne Neustart, der alte nicht mehr. Ohne gültigen Schlüssel zeigt die Seite in den Einstellungen nur den Hinweis darauf; `/`, `/stand.json` und `status_hosts` bleiben frei lesbar. Eine vorhandene Datei gilt nur als reguläre Datei des eigenen Benutzers mit Rechten 0600; sonst bleibt `/api/` gesperrt, bis `dirigent schluessel-link --neu` sie ersetzt. Scheitert die Anlage beim Start, läuft der Dienst trotzdem (Warnung im Journal), nur `/api/` bleibt gesperrt; `doctor` meldet, ob der Schlüssel da ist. Ein WORKFLOW-Pfad, der wörtlich `schluessel-link` heißt, muss als `./schluessel-link` angegeben werden. Grenze: Der Schlüssel ist nur so sicher wie die Hülle. Bei `isolation = "docker-sperre"` sieht eine Session das Browser-Profil und damit den gespeicherten Schlüssel; bei `"streng"` ohne eigenen Session-Benutzer kann sie Dateien hinterlassen, die später außerhalb der Hülle laufen (etwa Hooks in `~/.claude`). Dicht ist es erst mit eigenem Session-Benutzer.

**Auswertung.** Oben stehen für die letzten 7 Tage die fertigen Tickets und je Ticket der mittlere Wert (Median) für Dauer, Tokens und Kosten. Darunter:

- **Wo die Zeit bleibt:** mittlere Dauer je Stufe. „Plan“ ist die Planung, „Wartet“ die Zeit bis zum Baustart (auf dich, einen Bauplatz oder ein anderes Ticket; auch spätere Halte), „Bau“ der Bau, „Prüfung bis Merge“ die Zeit in „In Review“, „Nach dem Merge“ die Zeit bis „Done“, mit `[staging]` also bis zum grünen Deploy. Die mittleren Werte der Stufen ergeben zusammen nicht die mittlere Gesamtdauer.
- **Je Tag:** fertige Tickets, Tokens, Kosten und Läufe mit Problemen.
- **Tickets:** alle, die unterwegs sind, und die 15 zuletzt fertigen, je mit einem Balken der Stufen, Gesamtdauer und Kosten; „Einzelheiten“ nennt Dauer je Stufe, Kosten für Plan und Bau, Läufe, Tokens, Zweitmeinung, geänderte Zeilen und RAM.
- **Prüfer:** Zweitmeinung und Code-Prüfung je Anbieter, Ausfälle offen im Satz. Evals stehen nur da, wenn es welche gibt.

„~“ vor einem Betrag heißt ungenau: Mindestens ein Lauf des Tickets hat eine alte oder fehlende Kostenzählung. Sicher ist ein Lauf nur, wenn sein Verbrauch vollständig erfasst ist und die Beträge je Modell zusammen den Gesamtbetrag ergeben. Grenze: Meldet Claude für ein Modell Verbrauch, aber keine Kosten, fehlt dieser Teil unbemerkt. Den mittleren Wert der Kosten zeigt die Seite erst ab 5 Tickets mit sicheren Kosten. In `/stand.json` stehen dafür `auswertung.stufen_7t` sowie je laufendem, wartendem und zuletzt fertigem Ticket `stufen_s` (Sekunden je Stufe) und `bilanz` (Läufe, Tokens, Kosten; bei fertigen nur bis zum Abschluss).

Die Werte kommen aus `<worktrees>/verbrauch.jsonl`: je Laufende eine Zeile (Ticket, Phase, Grund, Tokens, Cache, Dauer, Anbieter, Modell, Effort, von der CLI gemeldete Kosten in USD sofern vorhanden, dieselben Kosten je Modell-ID als `kosten_je_modell` (samt Subagenten), Vollständigkeitsgrad, Nacharbeits-Flag, Limit-Beobachtung, dirigent-Stand), beim Übergang nach „Done“ eine Zeile mit dem Titel des Tickets, den PR-Zeilen und den gemessenen Phasenzeiten (`phasen_ms`). Die Datei bleibt beim Aufräumen der Worktrees stehen. Je Zweitmeinung bzw. Prüfung durch den Code-Prüfer kommt eine Zeile `typ: "zweitmeinung"` bzw. `typ: "review"` dazu (Quelle `codex`, `agy`, `claude`, `lokal` oder `ausfall`, Urteil, blind, Zahl der Pflichtänderungen und Befunde, Tokens bzw. `null` ohne erfassten Verbrauch sowie ggf. `fehlversuch_tokens`/`fehlversuch_cache`, Dauer; fiel der Anbieter selbst aus, `ausgefallen`): Die Zeile der Zweitmeinung liegt zuerst in der Ablage, dirigent verbucht sie beim nächsten Auswerten; die des Code-Prüfers schreibt der Dienst selbst. Die Seite und `/stand.json` werten die letzten 7 Tage je Quelle dynamisch aus (`zweitmeinung_7t` und `review_7t`).

## Evals

Mit `pnpm eval` lassen sich Anbieter, Modelle, Effort-Stufen und Prompts reproduzierbar an definierten Fällen (`zweitmeinung`, `review`, `plan`, `bau`) messen, ohne Tracker (`YOUTRACK_TOKEN` nicht nötig), ohne Schreibzugriff auf das Quell-Repo und getrennt von `verbrauch.jsonl`:

```sh
pnpm eval evals/beispiel.toml --trocken
pnpm eval evals/beispiel.toml --aus-workflow --workflow WORKFLOW.md
pnpm eval evals/beispiel.toml --kandidat codex-medium --wiederholungen 3 --out /tmp/eval-a.json
pnpm eval list --workflow WORKFLOW.md
pnpm eval compare /tmp/eval-a.json /tmp/eval-b.json
```

Jeder Lauf startet sequentiell in einem frischen temporären Git-Worktree (externe Repo-Refs werden rein lesend über `git archive` materialisiert) unter einer strengen `bwrap`-Eval-Hülle (kein `~/.config/gh`, kein `GH_TOKEN`/`GITHUB_TOKEN`, kein Docker, `/run/user/<uid>` abgedeckt; bei `plan` ist der Worktree inklusive `.git` komplett nur lesend). In `bau`-Fällen läuft die Stoppzonen- und Diff-Prüfung vor dem Einspielen versteckter `pruef_dateien` und des `pruef_befehl` (ebenfalls in der Hülle). Berichte landen unter `<worktrees>/.dirigent/evals/` (`<id>.json` + `index.jsonl`) und erscheinen schreibgeschützt im Auswertung-Tab sowie unter `auswertung.evals` in `/stand.json`.

## Taskleisten-Symbol

`python3 bin/dirigent-tray.py [WORKFLOW.md]` (braucht PyQt6, Python ≥ 3.11; Port aus der WORKFLOW.md) pollt im Hintergrund Dienststatus und `http://127.0.0.1:<port>/stand.json` (grün = läuft, orange mit Zähler = blockierte Tickets warten, rot = aus) und zeigt Desktop-Benachrichtigungen für neu blockierte Tickets (Klick öffnet die Status-Seite). Ein Linksklick auf das Symbol startet oder stoppt den Dienst. Autostart: eine Datei `~/.config/autostart/dirigent-tray.desktop` mit `Exec=python3 <pfad>/bin/dirigent-tray.py`.

## WORKFLOW.md anpassen

Der Kopf zwischen den `---`-Zeilen sind die Einstellungen (TOML), der Rumpf ist der Prompt, nach `===FORTSETZUNG===` der Prompt für Fortsetzungen. dirigent liest die Datei bei jedem Takt neu. Ungültige Werte oder Änderungen an `[tracker]` (einschließlich `bot_logins`), `repo` oder `worktrees` verhindern neue Starts. Status-Seite und Log nennen den Grund. Laufende Sessions behalten bei einem solchen Fehler die letzte gültige Konfiguration. Über `[rollen.planer]`, `[rollen.bauer]`, `[rollen.pruefer]` und `[zweitmeinung].pruefer` lassen sich Anbieter (`claude`, `codex`, `agy`, `lokal`), Modell, Effort und OpenAI-kompatible lokale HTTP-Endpunkte (`url`, optional `api_key_env`) je Rolle konfigurieren (Details in `WORKFLOW.example.de.md`); der Bauer bleibt in v0.3 Claude Code, und `agy` geht nicht als Planer. Ein Code-Review durch dirigent gibt es nur mit `[rollen.pruefer]`; `init` setzt es nicht, einschalten lässt es sich in den Einstellungen der Status-Seite („Code-Prüfer“). Es prüft den PR vor dem Merge und verlangt `merge = "dirigent"` oder `"selbst"` (siehe „Code-Prüfer am PR“). Planer ≠ Prüfer gilt auch anbieter- und URL-bezogen. Für geänderte Startwerte ist ein Neustart nötig. Auch Port, Sprache und Zeitzone der Status-Seite werden erst beim Neustart übernommen.

Der geprüfte Plan und die Bauphase liegen unter `<worktrees>/.dirigent/<ticket>`.

## Test-Datenbank

Optional startet dirigent vor jedem Bau-Lauf eine Wegwerf-Datenbank für die Tests der Session und stoppt sie beim Entschlacken und Aufräumen. `testdb` und `testdb_ab` gibt es nur zusammen (eins ohne das andere ist ein Konfigurationsfehler). Weil Docker Host-Rechte hat (wer den Docker-Daemon steuert, ist praktisch root), gibt es zwei Stufen mit verschiedenem Vertrauen:

1. **`testdb` (Dienst, vertrauenswürdig).** dirigent holt `origin/<basis_zweig>` im eigenen Repo (`repo`), löst den Stand auf einen Commit auf und packt ihn mit `git archive` frisch in einen privaten Ordner `<worktrees>/.dirigent/testdb/<ticket>/` (0700; beide Hüllen verdecken `.dirigent`, bei `session_benutzer` gehört er einem anderen Benutzer). Dort führt er `testdb` als Dienst-Benutzer aus, ohne Hülle, nie aus dem Worktree der Session. Ein Ticket, das das Start-Skript oder die Compose-Datei ändert, wirkt also erst nach Review und Merge. Umgebung ist nur `PATH` und `LANG` des Dienstes, `HOME`, `DIRIGENT_TICKET` (Ticket-ID) und `DIRIGENT_INSTANZ` (stabile Kennung dieser Installation: Hash des worktrees-Pfads), nichts sonst (kein `TEST_DB_*`, `COMPOSE_*`, `DOCKER_*`, keine Tokens). Vertrag: auf stdout genau eine Zeile `export TEST_DATABASE_URL=<url>`; andere stdout-Zeilen und stderr werden ignoriert, nichts wird per `eval` ausgeführt. Commit, Kopie, Kennung und `testdb_ab` bleiben je Ticket gespeichert, bis der Stopp gelungen ist: `testdb_ab` läuft mit genau diesem Stand, auch ohne Worktree, nach einem Timeout, einem Start ohne URL oder einem Dienstneustart. Vor jedem Start stoppt dirigent eine gespeicherte Instanz des Tickets mit ihrem Stand und archiviert dann frisch; jeder Bau-Lauf beginnt also mit einer leeren DB, und das Start-Skript darf bei einer schon laufenden Instanz abbrechen. Scheitert dieser Stopp, gibt es keinen Start, die Session bekommt den Grund. Scheitert ein Stopp beim Entschlacken oder Aufräumen, läuft das übrige Aufräumen weiter; dirigent markiert den Stand und wiederholt den Stopp in jedem Takt, sobald für das Ticket keine Session läuft, unabhängig vom Ticketstatus und auch nach einem Neustart. Ein Stand ohne Stoppbefehl wird nie still gelöscht (Meldung im Journal; von Hand stoppen, dann den Ordner löschen). Das Skript soll nur einen leeren Datenbankserver starten (Container ohne Bind-Mounts, Port nur auf `127.0.0.1`, Daten in `tmpfs`), Compose-Projekt und Container aus `DIRIGENT_INSTANZ` und `DIRIGENT_TICKET` benennen und einen freien Port nehmen oder bei einer Kollision abbrechen, nie eine fremde DB übernehmen.
2. **`testdb_schema` (optional, unvertraut).** Lädt das Schema des Tickets (auch neue Migrationen aus dem Branch) wie `aufbau` im Worktree, bei `isolation = "streng"` in der Hülle, bei `session_benutzer` als dieser Benutzer, mit `TEST_DATABASE_URL` (als Session-Benutzer nur über stdin, nie auf der Kommandozeile), `DIRIGENT_TICKET` und `DIRIGENT_INSTANZ` (dieselbe Kennung wie beim Start, nur `[a-z0-9]`; auch die Session bekommt sie, damit die Gegenseite Port und Identität prüfen kann) in der Umgebung und ohne Docker, also per Verbindung (z. B. `psql`). Scheitert das Schema, bekommt die Session keine URL, nur den Grund in `DIRIGENT_TESTDB_FEHLER`. `testdb_schema` ohne `testdb` ist ein Konfigurationsfehler.

Fehler beim Start gehen nie als URL, nur als Grund (`DIRIGENT_TESTDB_FEHLER`, URLs darin unkenntlich) an die Session; das Ticket läuft weiter. Start und Stopp haben je zwei Minuten, das Schema 20 Minuten. `doctor` prüft bei gesetztem `testdb` den Docker-Daemon (`docker info`) und `docker compose` für den Benutzer, der `doctor` ausführt (also als Dienst-Benutzer aufrufen), und ob `origin/<basis_zweig>` im Dienst-Repo da ist; zur Laufzeit prüft dirigent das nach jedem Fetch erneut. Beispiel (reines `sh` und Compose, keine `node_modules` nötig, weil die Kopie nicht installiert wird):

```yaml
# docker-compose.test.yml
services:
  db:
    image: postgres:17-alpine   # besser mit Digest festlegen
    environment: { POSTGRES_USER: test, POSTGRES_PASSWORD: testdb-lokal, POSTGRES_DB: test }
    ports: ["127.0.0.1::5432"]  # freier Port auf 127.0.0.1, keine Kollision
    tmpfs: [/var/lib/postgresql/data]
    healthcheck: { test: ["CMD", "pg_isready", "-U", "test"], interval: 1s, retries: 30 }
```

```sh
# scripts/testdb-start.sh  (testdb = "sh scripts/testdb-start.sh")
set -eu
p="dirigent_${DIRIGENT_INSTANZ}_$(printf %s "$DIRIGENT_TICKET" | tr 'A-Z' 'a-z' | tr -c 'a-z0-9' '_')"
docker compose -p "$p" -f docker-compose.test.yml up -d --wait >&2
port=$(docker compose -p "$p" -f docker-compose.test.yml port db 5432 | sed 's/.*://')
# Passwort: kein gewöhnliches Wort. Mit `pruefung` ersetzt dirigent es in der Prüf-Ausgabe überall durch ***.
echo "export TEST_DATABASE_URL=postgres://test:testdb-lokal@127.0.0.1:$port/test"
# scripts/testdb-stop.sh  (testdb_ab = "sh scripts/testdb-stop.sh"): gleiche Zeile p=…, dann
# docker compose -p "$p" -f docker-compose.test.yml down -v >&2
```

`testdb_schema = 'psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f db/schema.sql'` braucht einen `psql`-Client für den Session-Benutzer. Grenzen: Wer nach `<basis_zweig>` mergen darf, bestimmt, was der Dienst mit Docker ausführt (gleiches Vertrauen wie CI). Das Schema-SQL läuft mit den Rechten der URL in der Wegwerf-DB; ein Superuser kann dort Code im Container ausführen, darum keine Bind-Mounts. Die Session erreicht die DB über `127.0.0.1` (Netz wird geteilt). Echt geschützt ist der Docker-Start nur mit `session_benutzer`: ohne eigenen Session-Benutzer läuft die Session unter derselben Kennung wie der Dienst, und weder `docker-sperre` noch `streng` sind dann eine Sicherheitsgrenze (siehe „Was wodurch durchgesetzt wird“).

## Docker-Sperre

Jede Session läuft in `bwrap` (bubblewrap, ohne root): eigener Mount-Namespace, das ganze Dateisystem wie gehabt, nur über `/run/docker.sock` liegt `/dev/null` (`/var/run` ist ein Symlink auf `/run`). `docker` in der Session erreicht den Daemon also nicht; Netz, localhost-Ports, Git, `gh` und Playwright gehen weiter. Über `/etc/ssh/ssh_config.d` liegt in der Hülle ein leeres tmpfs: root-Dateien erscheinen dort als fremder Benutzer, ssh würde sie sonst mit „Bad owner or permissions“ ablehnen und `git fetch`/`git push` scheitern. Mit Scope lautet der Aufruf `systemd-run --user --scope … -- bwrap … -- claude …`. Die Test-DB startet dirigent selbst außerhalb der Hülle aus dem archivierten Basis-Stand (`testdb.ts`, Abschnitt „Test-Datenbank“). Die Docker-Sperre ist Unfallschutz, keine Sicherheitsgrenze: Die Session läuft als derselbe Benutzer wie der Dienst, mit Schreibrecht auf dessen HOME, und könnte etwa eine `systemd --user`-Unit oder eine Shell-Startdatei anlegen, die außerhalb von bwrap mit Docker-Zugriff läuft. Eine Grenze zieht erst `session_benutzer`. Beim Start prüft dirigent einmal in der Hülle, dass der Socket kein Socket mehr ist; scheitert das (bwrap fehlt, User-Namespaces gesperrt), beendet sich der Dienst mit Grund im Journal und startet keine Sessions. Probe von Hand:

```sh
bwrap --dev-bind / / --bind /dev/null /run/docker.sock -- sh -c 'test ! -S /run/docker.sock && echo GESPERRT; docker ps'
```

Grenze: Die Session läuft weiter als derselbe Benutzer mit Gruppe `docker`. Ein gezielter Ausbruch über einen Prozess außerhalb der Hülle (`systemd-run --user`, `crontab`, `ssh localhost`) bleibt möglich. Ganz dicht wäre nur ein eigener Benutzer ohne Gruppe `docker`.

## Dienst-Zustand

Zähler (`laeufe`), Plan, verarbeitete Ergebnisse, Hook-Konfiguration (`settings.json`), Marker (`aufgebaut`) und Nacharbeits-Auftrag liegen unter `<worktrees>/.dirigent/<ticket>/`, für die Session verdeckt bzw. nur lesbar. Aus der Ablage liest dirigent nur `ergebnis.json`, nummerierte `*.md` und `.zm-statistik.jsonl`, nur reguläre Dateien (keine Symlinks) bis 1 MB; andere Dateien bleiben liegen, zu große oder verlinkte md werden `*.abgelehnt`.

## Hülle der Sessions (isolation)

`isolation` ist in `WORKFLOW.md` Pflicht. `"docker-sperre"`: siehe „Docker-Sperre“ (ganzes Dateisystem, nur Docker gesperrt, Aufbau und `testdb_schema` ohne Hülle; keine Sicherheitsgrenze). `"streng"` (Standard der Beispieldateien): `bwrap` ohne `--dev-bind / /`, System nur lesend, `/tmp`, HOME und der worktrees-Ordner als leere tmpfs. Darin nur lesend `~/.local`, `~/.nvm`, `~/.gitconfig`, `~/.config/git`, `~/.npmrc`, dirigent selbst und der eigene Dienst-Zustand; beschreibbar `~/.claude`, `~/.claude.json`, `~/.cache`, `~/.npm`, `~/.local/share/pnpm`, `~/.config/gh` (bei `session_benutzer` nicht: A hat keinen GitHub-Zugang), `~/.codex`/`~/.gemini` nur bei konfiguriertem Prüfer, `isolation_pfade`, das `.git` des Repos (ohne `config` und `hooks`; mit `session_benutzer` nicht, dort hat jedes Ticket einen eigenen Klon), eigener Worktree und eigene Ablage. `~/.ssh`, `~/.config/dirigent` und alles andere in HOME fehlen; `git push` also über HTTPS (`gh auth setup-git`). Aufbau und `testdb_schema` laufen in derselben Hülle, ohne Docker; `testdb` startet der Dienst (Abschnitt „Test-Datenbank“). Der D-Bus des Benutzers (`/run/user/<uid>`) ist verdeckt; die Prüfer der Zweitmeinung startet der Dienst. Grenze ohne `session_benutzer`: `~/.claude` und `~/.config/gh` sind deine echten Ordner und beschreibbar. Ein dort hinterlegter Hook läuft bei deiner nächsten eigenen Claude-Sitzung außerhalb jeder Hülle, und Push und Merge gehen mit deinem Login.

## Was wodurch durchgesetzt wird

Der Hook von dirigent (Stoppzonen, Push, `gh`, `ssh`, `psql` …) ist eine Frühwarnung gegen Versehen, keine Sicherheitsgrenze: Eine Session, die ihn umgehen will, kann es, etwa mit einem Skript statt eines Befehls oder mit eigenen Hooks und Einstellungen. Scheitert er selbst (fehlt, stürzt ab, braucht länger als 120 s), sperrt Claude Code ab 2.1.295 den Aufruf; ältere Versionen lassen ihn durch, `doctor` weist mit ⚠ darauf hin. Er läuft nur in Claude-Läufen; Planer anderer Anbieter (`codex`, `lokal`) haben keinen Hook. Verbindlich ist nur, was der Dienst oder die Hülle außerhalb der Session durchsetzt:

| Zusage | mit Session-Benutzer (`session_benutzer`) | ohne Session-Benutzer |
|---|---|---|
| Nichts aus einer Stoppzone wird gepusht | **Dienst**: prüft den übernommenen Commit nach der Übernahme und noch einmal vor dem Push | nur der Hook |
| dirigent merged nichts aus einer Stoppzone | **Dienst**: prüft die Dateien des PR | **Dienst**, aber nur bei seinem eigenen Merge; die Session könnte selbst mergen (dagegen hilft Branch-Schutz) |
| Die Session pusht nicht selbst, öffnet und merged keine PRs | **Hülle und Benutzer**: kein GitHub-Login | nur der Hook, dahinter Branch-Schutz |
| Gemergt wird der geprüfte Stand | **Dienst**: PR-Kopf muss der übernommene Commit sein | **Dienst** merged genau die SHA, die er am PR geprüft hat; hat er Auto-Merge eingeschaltet, prüft GitHub spätere Pushes nach deinen Regeln |
| Der Code-Prüfer (falls eingeschaltet) sieht den Inhalt, der gemergt wird | **Dienst**: Diff und Dateien des PR-Kopfs aus seinem Repo. Das Urteil selbst entsteht unter demselben Benutzer wie die Session und ist fälschbar | **Dienst**: ebenso Diff und Dateien des PR-Kopfs. Prüfer, Dienst und Session teilen sich einen Benutzer, das Urteil ist fälschbar |
| Mit eingeschaltetem Code-Prüfer merged dirigent nur einen geprüften Stand | **Dienst**: Urteil und Merge hängen an derselben Head-SHA | **Dienst**, aber nur bei seinem eigenen Merge; die Session könnte selbst mergen (dagegen hilft Branch-Schutz) |
| Bau erst nach gültigem Plan und, falls nötig, deiner Freigabe | **Dienst** steuert die Phasen und wertet nur Freigaben erlaubter Logins. Dass eine Session schon in der Plan-Phase Dateien ändert, verhindert nichts | ebenso; mit `docker-sperre` kann die Session zudem die Token-Datei des Dienstes lesen |
| Zum Plan liegt eine Zweitmeinung vor | nicht gesichert: Der Dienst prüft nur die Datei und ihre Marke, eine Session kann beides selbst schreiben | ebenso |
| Schreiben nur in Ticket-Ordner und Ablage | **Hülle**; beschreibbar bleiben auch die Login- und Cache-Ordner im HOME des Session-Benutzers (`~/.claude`, `~/.claude.json`, `~/.cache`, `~/.npm`, `~/.local/share/pnpm`, bei konfiguriertem Anbieter `~/.codex` und `~/.gemini`) und `isolation_pfade` | `streng`: **Hülle**; beschreibbar bleiben dieselben Ordner in deinem HOME und `isolation_pfade`, dazu `~/.config/gh` und das gemeinsame `.git` (ohne `config` und `hooks`). `docker-sperre`: nur der Hook |
| Der Hook läuft in jeder Session | nur in Claude-Läufen; der Planer `lokal` hat keinen (`codex` als Planer geht hier nicht) | nur in Claude-Läufen; die Planer `codex` und `lokal` haben keinen |
| Kein Docker | **Hülle**, dazu ein Benutzer ohne Gruppe `docker` | **Hülle**; bei `docker-sperre` über `systemd-run --user` umgehbar |
| Kein `ssh`, `scp`, `rsync`, `psql` | nur der Hook; das Netz ist offen, `~/.ssh` fehlt in der Hülle | nur der Hook; bei `docker-sperre` ist `~/.ssh` lesbar |
| Tickets sind voneinander getrennt | teilweise: Git-Daten und Ordner ja (**Hülle**), das gemeinsame `~/.claude` des Session-Benutzers nein | nein: gemeinsames `.git` und `~/.claude` |
| Die Session sieht keine Tracker- und GitHub-Tokens des Dienstes | **Benutzer und leere Umgebung** | Umgebung gefiltert; dein gh-Login liegt in der Hülle, bei `docker-sperre` ist auch `~/.config/dirigent` lesbar |

Nicht zugesagt, in keiner Betriebsart: Das Netz ist offen, und die Anmeldungen der Anbieter (Claude, bei Bedarf Codex und Antigravity) muss die Session lesen können. Eine Session kann sie also mitnehmen, ebenso Repo-Inhalt und Ticket-Texte. Dagegen hilft nur, die Anmeldung beim Anbieter zu widerrufen.

## CI und Secrets

`.github/**` außer `deploy-*` öffnet `FREIGABE: ci`; eine feste Sperre schlösse die Lücke nicht. Denn auch ohne geänderten Workflow läuft der Code des Zweigs (Tests, Build-Skripte) in deiner CI, sobald gepusht wird oder der PR offen ist, also vor deinem Merge. Was ein Workflow auf `push` oder `pull_request` an Secrets bekommt, kann dieser Code lesen; die Zweige liegen im selben Repo, der Schutz für Forks greift hier nicht. `pull_request_target` läuft immer mit Secrets und darf den Code des PR nie auschecken und ausführen. Secrets gehören in Jobs, die erst nach dem Merge laufen, oder in Umgebungen (Environments) mit Freigabe.

## Eigener Benutzer (session_benutzer)

Vorgabe jeder neuen Einrichtung. Der frühere Name des Schlüssels, `als_benutzer`, gilt weiter. Ohne eigenen Session-Benutzer arbeitet die Session mit deinen Rechten: Sie kann mit deinem GitHub-Login pushen und mergen und Dateien ändern, die deine Programme später ausführen. Hülle und Hook verhindern Versehen, keinen Angriff. Nutze das nur mit Tickets, die du selbst geschrieben hast, und mit Branch-Schutz. Mit `session_benutzer = "<name>"` (nur bei `isolation = "streng"`) läuft alles, was Ticket-Text oder Modell-Ausgaben ausführt (Session, Hook, Planer, Zweitmeinung, Code-Review, Aufbau, `testdb_schema`), als eigener Linux-Benutzer A, in der Hülle und in Scopes seines eigenen Benutzer-systemd. A hat keine Rechte auf das HOME des Dienstes, dessen Zustand, den Schlüssel der Status-Seite und das Repo des Dienstes; der Dienst startet Befehle als A nur über `sudo -n -u <name>` mit leerer Umgebung und liest oder schreibt in A's Bereich nur über einen Helfer, der als A läuft. Tokens des Dienstes (`YOUTRACK_TOKEN`, `GH_TOKEN`, ssh-agent) bekommt A nie. Bestehende Konfigurationen ohne den Schlüssel laufen unverändert weiter; `doctor` zeigt dort den Warnsatz in Kurzform (⚠, kein Fehler). Bereich (`agent_bereich`, Vorgabe `/var/lib/dirigent`): `agent/` ist A's HOME (0700; darin `worktrees/` mit einem eigenen Klon und einer Ablage je Ticket, und A's Logins), `code/` (Kopie von dirigent, node mit npm/npx und dem pnpm des Dienstes für A, legt der Dienst beim Start an), `export/` (Dateien des Dienstes, die die Session lesen muss) und `spiegel.git` (bare Spiegel des Basis-Zweigs und der vom Dienst veröffentlichten `agent/`-Zweige, aus dem A klont und holt; der Dienst füllt ihn aus seinem Repo, ohne Remote-URL und Zugangsdaten, und prüft vor jedem Zugriff Besitzer, Modus und ACL des Spiegels und aller Elternordner) gehören dem Dienst und sind für A nur lesbar.

Eigener Klon je Ticket: Mit `session_benutzer` ist `agent/worktrees/<ticket>` kein Worktree eines gemeinsamen Repos, sondern ein vollständiger Klon aus dem Spiegel; kein Ticket sieht oder ändert die Git-Daten eines anderen. Ganz getrennt sind die Tickets damit nicht: Alle Sessions teilen sich das beschreibbare `~/.claude` von A (dazu Paket-Caches und `isolation_pfade`). Was eine Session dort hinterlegt, etwa einen Hook, kann in der Session eines anderen Tickets laufen. Das kostet je Ticket-Ordner zusätzlich die Größe des Git-Verzeichnisses. Weil die Session das `.git` ihres Klons ganz beschreiben kann (auch `config` und `hooks`), läuft jedes git von dirigent darauf nur als A in einer engen Hülle (beschreibbar sind nur dieser Klon und seine Ablage); der Dienst bekommt daraus nur Daten und Bundles. Scheitert das Klonen dreimal in Folge, hält das Ticket an.

- **Ungepushte Arbeit** sichert das Aufräumen im Repo des Dienstes unter `refs/dirigent/rettung/<ticket>-<sha>`: `git -C <repo> for-each-ref refs/dirigent/rettung` listet sie, `git -C <repo> branch <name> <ref>` macht einen Zweig daraus, `git -C <repo> update-ref -d <ref>` löscht sie. Scheitert die Sicherung, bleibt der Ordner stehen und der Grund steht im Log.
- **„Ticket-Ordner alter Bauart“**: Der Ordner stammt aus einem früheren dirigent-Stand (Worktree aus `agent/repo`) oder von Hand. dirigent fasst ihn nicht an und hält das Ticket an. Entweder das Ticket mit dem vorigen Stand abschließen oder den Ordner entfernen (`sudo -u <name> rm -r <agent_bereich>/agent/worktrees/<ticket>`, offene Arbeit darin vorher sichern), dann zurück auf „Ready“. `agent/repo` selbst nutzt dirigent nicht mehr; vor dem Löschen dort mit `git tag --list 'rettung/*'` nach alten Rettungen sehen.
- **Repo des Dienstes (`repo`)**: Der Dienst führt darin git aus, darum darf A nichts daran ändern können. dirigent startet keine Session, wenn der Pfad (oder ein ausgelagertes Git-Verzeichnis, auf das `.git` verweist) über einen Symlink führt, unter `agent_bereich` oder `isolation_pfade` liegt oder wenn A das Repo, sein `.git`, dessen `config` oder einen Ordner darüber beschreiben kann (als A geprüft; Ordner mit Sticky-Bit wie `/tmp` über dem Repo zählen nicht). Der Grund steht auf der Status-Seite und in `dirigent doctor`. Geprüft wird beim ersten Takt, nach einer Änderung von `isolation_pfade` und sonst höchstens alle 5 Minuten.

## Weitere Werkzeuge

Schlüssel `einrichtung` und `isolation_pfade`. Node, npm und pnpm bringt dirigent mit. Das HOME einer Session ist bis auf die unter „Hülle der Sessions (isolation)“ genannten Ordner leer und nach dem Lauf weg. Andere Werkzeuge installiert der Befehl `einrichtung` dauerhaft nach `~/.local` von A (für Sessions nur lesbar), Caches gibst du über `isolation_pfade` frei. Beispiel Go auf linux-amd64, mit `agent_bereich` in der Vorgabe (A's HOME ist `/var/lib/dirigent/agent`):

1. Dienst stoppen: `systemctl --user stop dirigent`.
2. In `WORKFLOW.md` eintragen (feste Version mit Prüfsumme; andere Rechner: https://go.dev/dl/):

   ```toml
   einrichtung = 'mkdir -p ~/.local/bin ~/go && curl -fsSL -o /tmp/go.tar.gz https://go.dev/dl/go1.27.5.linux-amd64.tar.gz && echo "174b28eaedab04ef98bf14ee72d24122d14f66fcde618c76028b61d9f88fff91  /tmp/go.tar.gz" | sha256sum -c - && rm -rf ~/.local/go && tar -xzf /tmp/go.tar.gz -C ~/.local && ln -sfn ../go/bin/go ~/.local/bin/go'
   isolation_pfade = ["/var/lib/dirigent/agent/go"]
   ```

3. Mehr braucht Go nicht: `~/go` ist sein Standardort für Module (`GOPATH`), und der Bau-Cache liegt in `~/.cache`, das ohnehin erhalten bleibt. Umgebungsvariablen musst du nicht setzen. In `aufbau` lohnt sich `go mod download`. Gemessen in der Test-VM: zweiter Bau 0,24 s statt rund 8 s, ohne erneutes Laden der Module.
4. `dirigent einrichtung`, dann `dirigent doctor`.
5. Dienst starten: `systemctl --user start dirigent`.

- **Links:** Der PATH der Sessions ist fest und endet auf `~/.local/bin`; jedes Werkzeug braucht dort einen Link. Node und pnpm von dirigent stehen davor: eine über `einrichtung` installierte andere Version davon gewinnt nicht. Die Prüfer haben eigene Listen und sehen diese Werkzeuge nicht automatisch.
- **Ablauf:** Der Befehl läuft als A mit Netz in einer eigenen Hülle (A's HOME beschreibbar, Ticket-Ordner verdeckt, sonst nur lesbar), höchstens 30 Minuten; Teile mit `&&` verbinden, es zählt der Exit-Code. Er läuft nicht, solange der Dienst oder eine Session von A läuft, und solange er läuft, startet der Dienst nicht. `dirigent installieren` bietet ihn vor dem ersten Dienststart an; der Dienst führt ihn nie selbst aus.
- **Nach jeder Änderung erneut:** dirigent merkt sich den zuletzt erfolgreich gelaufenen Befehl. Fehlt er oder ist er geändert, startet keine Session; Status-Seite und `dirigent doctor` nennen den nächsten Befehl. Gemerkt ist nur der erfolgreiche Lauf, nicht, dass das HOME danach unverändert blieb.
- **Was `einrichtung` nicht darf:** Der Befehl schreibt dauerhaft in ein HOME, aus dem später Prozesse außerhalb der Hülle Programme und Konfiguration nehmen. Er darf deshalb aus Orten, die Sessions beschreiben (`~/.claude`, `~/.claude.json`, `~/.cache`, `~/.npm`, `~/.local/share/pnpm`, `~/.codex`, `~/.gemini`, `isolation_pfade`), nichts ausführen und nichts als Konfiguration, Plugin, Installationsquelle oder sonstige Eingabe lesen. Er nennt seine Quellen fest: URL mit Prüfsumme oder Paketname mit Version.
- **`isolation_pfade` mit `session_benutzer`:** Nur eng begrenzte Cache- und Datenordner freigeben, nie einen Ort, aus dem ein Prozess außerhalb der Hülle Programme oder Konfiguration nimmt. Beim Laden weist dirigent A's HOME selbst und alles darüber ab, dazu in A's HOME `.local`, `.nvm`, `.gitconfig`, `.config`, `.npmrc`, `.claude`, `.claude.json`, `.codex`, `.gemini`, `.ssh`, `.gnupg` und `worktrees`, außerdem `code/`, `export/` und den Spiegel, jeweils samt Unterordnern. Legt ein Werkzeug seinen Cache von sich aus unter `~/.local/share/…` ab, stell es auf einen eigenen Ordner außerhalb von `.local` um und gib diesen frei; der pnpm-Speicher ist ohne Eintrag beschreibbar. Echte Pfade eintragen: Symlinks erkennt die Prüfung nicht. Der Ordner muss existieren (`einrichtung` legt ihn an), sonst fehlt er in der Session; `dirigent doctor` meldet das. Alle Tickets teilen sich diese Ordner.

## Prüfung vor der Übernahme

Schlüssel `pruefung`. Mit `session_benutzer` pusht dirigent, nicht die Session. Push-Hooks deines Repos (`.husky/pre-push` und ähnliche) laufen dabei nicht. Was sie prüfen, trägst du als Befehl ein; `init` schlägt das Skript `test` aus `package.json` oder das Makefile-Ziel `test` bzw. `check` vor und nennt einen gefundenen Push-Hook, ohne ihn zu übernehmen. Ohne den Schlüssel prüft vor dem PR nur die Session selbst; `doctor` erinnert mit ⚠ daran.

```toml
pruefung = "npm run lint && npm test"
pruefung_min = 15   # Zeitlimit in Minuten, 1 bis 60 (Vorgabe 15)
```

- **Ablauf:** Meldet die Session `review`, führt dirigent den Befehl im Klon des Tickets aus, als A in derselben Hülle wie die Session, nach der Übernahme des Commits samt Stoppzonen-Prüfung. Exit 0: weiter mit Push und PR; steht der Klon dabei nicht auf dem übernommenen Commit, hält das Ticket an. Derselbe Commit wird mit demselben Befehl nicht noch einmal geprüft.
- **Nicht bestanden** (anderer Exit-Code, Zeitlimit, oder danach liegen ein neuer Commit oder nicht committete Dateien da): Nacharbeit derselben Session, gezählt gegen `max_nacharbeit`. Befehl und die letzten 200 Zeilen der Ausgabe liegen bereinigt in `pruefung-fehler.log` im Export des Tickets. Erzeugte Dateien (Berichte, Abdeckung) gehören in `.gitignore`.
- **Halt statt Nacharbeit**, wenn die Session nichts daran ändern kann: Der Befehl ließ sich nicht starten, sein Scope ist nach dem Zeitlimit nicht sicher beendet, oder die Adresse der Test-DB fehlt.
- **Test-Datenbank:** Mit `testdb` bekommt der Befehl dieselbe `TEST_DATABASE_URL` wie der Bau-Lauf. dirigent merkt sie sich dafür im eigenen Zustand (Datei 0600, für Sessions unsichtbar, weg mit dem Stopp der DB). Er sieht die DB so, wie die Session sie hinterlassen hat. Läuft sie nicht mehr (Neustart des Rechners), scheitert die Prüfung einmal, und der Nacharbeits-Lauf startet sie neu.
- **Qualitätshilfe, kein Sicherheitsnachweis:** `pruefung` läuft im Ordner der Session: Eine Session, die täuschen will, kann sie bestehen lassen (geänderte Tests, `node_modules`, ein Klon, der andere Dateien zeigt als der Commit). Der Code-Prüfer bekommt dagegen den Inhalt des Commits, der gepusht wurde, läuft aber als derselbe Benutzer wie die Session. Verbindlich sind die Stoppzonen am übernommenen Commit und die Bindung von Push und Merge an diesen Commit. Lass außerdem Pflicht-Checks auf GitHub laufen und merge selbst, wenn du fremde Tickets zulässt.
- **Andere Tickets warten:** Während `pruefung` eines Tickets läuft, stehen Starts, Auswertungen, PR-Wache und Zwischenkommentare anderer Tickets still, höchstens `pruefung_min` je Ticket; mehrere gleichzeitig fertige Tickets addieren sich. Die Laufzeit-Überwachung laufender Sessions läuft weiter. Halte den Befehl deshalb kurz und lass lange Tests der CI.

## Übergabe statt Push

A hat keinen GitHub-Zugang und committet nur (Prompt-Schritt 5 „Abgabe“; der Hook sperrt `git push` und `gh` mit dieser Anweisung). Nach `ergebnis: review` erzeugt A als Erstes ein `git bundle` seines Stands, das der Dienst als eigene Datei speichert, im eigenen Repo prüft (genau ein Ref auf den gemeldeten Commit, Basis vorhanden, Größe höchstens 100 MB) und nach `refs/dirigent/eingang/<ticket>` holt; git in A's Repo führt der Dienst nie aus. Voraussetzung: Arbeitsbaum von A sauber, Zweig `agent/<ticket>(-n)`; danach prüft er die Stoppzonen aus der festgehaltenen Basis-SHA gegen den Diff des importierten Commits. Ab hier gilt nur noch dieser Commit, denn was git im Klon zu einer SHA zeigt, bestimmt die Session. Es folgt `pruefung` (falls gesetzt, im Klon). Vor dem Push prüft der Dienst die Stoppzonen erneut (eine Freigabe kann entfallen sein). Dann pusht er genau diesen Commit (mit `--force-with-lease` auf den zuletzt von ihm veröffentlichten Stand) und öffnet den PR (Titel aus dem Ticket, Text aus `5-zusammenfassung.md`) oder nutzt den offenen PR des Zweigs. Die Basis-SHA legt er vor dem Import fest, bei einer Wiederaufnahme gilt die gespeicherte. Ein eingeschalteter Code-Prüfer sieht den PR danach (siehe „Code-Prüfer am PR“; sein Auszug liegt solange in `export/<ticket>.auszug`, für A nur lesbar). Vor dem Spiegeln holt er die Zweige `agent/<ticket>` und `agent/<ticket>-<n>` des Tickets gezielt von origin; fehlt der Klon des Tickets, beginnt er beim zuletzt übernommenen Zweig (auch einem Folgezweig). Den Übergabestand merkt er sich im Ticket-Zustand: nach einem Absturz zwischen Push und PR entsteht kein zweiter PR; steht der Zweig auf origin nicht genau auf dem zuletzt veröffentlichten Stand (gelöscht, fremder Push, Rücksprung), ist der PR ein anderer oder geschlossen, gemergt oder auf eine andere Basis gerichtet, hält das Ticket an. Gemergt wird nur, wenn der PR-Kopf genau der übernommene Stand ist. Ein offener PR aus der Zeit, als die Session selbst pushte, wird mit seinem Kopf übernommen. Rote CI und Staging-Fehler legt der Dienst bereinigt in `ci-fehler.log` im Export ab (statt `gh run view` in der Session).

## Session-Benutzer von Hand einrichten

`dirigent installieren` führt durch all das. Von Hand: (1) `sudo bin/setup-benutzer.sh <name> [--bereich <pfad>]` aus dem Konto des Dienstes (`--trocken` zeigt nur): legt den Benutzer an (Passwort gesperrt, ohne sudo, docker, adm), Bereich und Ordner, Linger und die sudoers-Regel `<dienst> ALL=(<name>:<name>) NOPASSWD: ALL` mit `Defaults><name> !use_pty` (vor dem Einsetzen mit `visudo -cf` geprüft; läuft mit sudo und sudo-rs; eine fremde Datei an dieser Stelle wird nie überschrieben), bricht vor jeder Änderung ab, wenn das HOME des Dienstes für andere lesbar oder durchquerbar ist (`chmod 0750 ~`) oder eine ACL mit benannten Einträgen hat, die wirksam lesen oder durchqueren dürfen (nennt je Eintrag `setfacl -x …`; ohne `getfacl` Abbruch mit `sudo apt install acl`), und nach dem Anlegen, wenn A das HOME tatsächlich öffnen kann (Gruppe, ACL, Modus; `--trocken` meldet alles nur); die vorhandenen Elternordner des Bereichs müssen root gehören und nur für root beschreibbar sein (also nicht unter `/tmp` oder `/var/tmp`); wiederholbar, jede Änderung wird vorher angezeigt; vor `useradd` legt es den Zustandsdatensatz `/var/lib/dirigent-setup/<name>` an (root, 0600: Name, Dienst, HOME, Bereich) und bestätigt ihn danach mit der UID. Mit ihm oder der eigenen sudoers-Regel (ältere Installationen) setzt ein erneuter Lauf nach einem Teilabbruch fort; einen vorhandenen Benutzer ohne diesen Nachweis übernimmt es nie, auch nicht bei passendem HOME. Steht der Datensatz noch auf „angelegt-wird“, obwohl der Benutzer existiert (Abbruch direkt nach `useradd`), bricht es mit Anleitung ab (`sudo userdel -r <name>`, dann erneut). `--weg` entfernt nur einen Benutzer mit diesem Nachweis (HOME im Bereich), samt Regel und Linger, den Datensatz zuletzt (der Bereich bleibt). (2) Als A: `claude auth login`, bei konfiguriertem Prüfer `codex login` bzw. die Antigravity-Anmeldung (`agy login`, in bwrap mit verdecktem `/run/user`, damit sie als Datei in `~/.gemini` von A landet, wo das Review sie einbindet); `dirigent installieren` führt das aus (über `sudo -n` mit leerer Umgebung, auch die Installation von claude und codex als A). Kein gh-Login für A: Push und PR macht der Dienst; die git-Identität setzt `setup-benutzer.sh`. (3) In `WORKFLOW.md` `session_benutzer` (und bei Bedarf `agent_bereich`) eintragen; `origin` des Repos muss auf GitHub zeigen (der Dienst pusht dorthin und öffnet die PRs; A klont je Ticket aus dem Spiegel). `freigebbare_workflows` geht mit `session_benutzer` nicht (abgewiesen). Beide Schlüssel gelten erst nach einem Neustart; die Status-Seite zeigt sie nur an. (4) `dirigent installieren --force` (die Unit bekommt die zweite `ExecStopPost`-Zeile `stoppe-scopes`, die A's Scopes beim Stopp beendet), `dirigent doctor` (prüft als A Benutzer, sudo, Linger, `agent/worktrees`, Scope, node, Bau-Werkzeug zur Lockdatei, claude-Login, bei konfiguriertem Prüfer das codex-Login bzw. die Antigravity-Anmeldung, git-Identität, origin des Dienst-Repos und dass A dieses Repo nicht beschreiben kann; dazu `code/` und `export/` im Besitz des Dienstes; claude, codex und agy braucht der Dienst-Benutzer mit `session_benutzer` nicht), dann Neustart. Empfohlen: Branch-Schutz auf `main` im Ziel-Repo.

## Grenzen mit eigenem Session-Benutzer

A teilt Netz und Loopback mit dem Dienst (`/stand.json` ist lesbar, `/api/` verlangt den Schlüssel, den A nicht sieht). Das Code-Review läuft als A: A kann seine eigenen Prüfer-Werkzeuge und Logins (und seine `~/.gitconfig`) verändern, Sessions und Prüfer aller Tickets teilen sie sich; das Urteil ist also keine unabhängige Prüfung, auch wenn ihm der echte Inhalt des Commits vorliegt (dafür bräuchte es einen zweiten Prüf-Benutzer, nicht in v0.3). Mit `session_benutzer` gehen Codex als Planer (`[rollen.planer] anbieter = "codex"`) und Evals nicht. Beim Aufräumen gilt ein Zweig nur dann als schon gesichert, wenn sein Kopf genau ein vom Dienst übernommener Commit ist; alles andere geht nach `refs/dirigent/rettung/…`. Inline-Kommentare am PR auf GitHub sieht die Session nicht, nur Kommentare im Tracker bzw. im Dashboard (bewusst nicht in v0.3). Der GitHub-Tracker setzt `session_benutzer` voraus.

## Grenzen

- v0.3: ein Projekt (Ziel-Repo) je Rechner und Benutzer, also eine `WORKFLOW.md` und ein Dienst. Mehrere Projekte (etwa je Projekt eine eigene Unit) gibt es noch nicht.
- Git-Submodule werden nicht unterstützt: Weder der Worktree noch der Klon eines Tickets holt sie.
- Die Stoppzonen-Sperre des Hooks ist eine Frühwarnung, keine Grenze. Mit `session_benutzer` prüft der Dienst die Stoppzonen verbindlich vor jedem Push, ohne ihn erst vor seinem eigenen Merge; die Session läuft dann mit den Rechten des Dienst-Benutzers (Tabelle in „Was wodurch durchgesetzt wird“).
- Hintergrundprozesse enden mit der Session: Danach stoppt dirigent ihren Scope, auch für Daemons und mit `setsid` gestartete Prozesse.
- Mit `merge = "github"` oder `"dirigent"` werden PRs ohne weiteren Blick von dir gemergt, auch bei freigegebenen Stoppzonen (siehe „Wer merged? (merge)“); Prod bleibt Handarbeit. Merge-Art ist dabei immer Squash.
- Höchstens `max_parallel` Sessions, davon höchstens `max_bau` (einstellbar, Vorschlag in den Einstellungen der Status-Seite) in der Bau-Phase; ein zweiter Bau startet nur ohne gemeinsame Dateien und mit `min_ram_bau_gb` freiem RAM, sonst wartet er im Ticket-Status. Plan-Phasen laufen daneben. Unter `min_ram_gb` (MemAvailable) oder `min_frei_gb` startet nichts.
- Node-Zwischenspeicher: Hat der Dienst `NODE_COMPILE_CACHE` gesetzt, bekommen Session, Aufbau und `testdb_schema` statt dessen Ort den Ordner `.node-cache` in der Ablage des Tickets (Node speichert nach vollem Pfad, ein zentraler Ordner wüchse mit jedem Worktree). dirigent löscht ihn bei der Übergabe nach „In Review“ und beim Aufräumen; ein angehaltenes Ticket behält ihn. Ohne die Variable ändert dirigent nichts, mit `session_benutzer` bekommt die Session sie nicht. Der Aufbau von Evals schreibt weiter an den Ort des Dienstes. Grenze: Setzt das Shell-Profil die Variable fest, überschreibt eine Login-Shell (`bash -lc`) den Ort wieder; Abhilfe im Profil: `export NODE_COMPILE_CACHE="${NODE_COMPILE_CACHE:-$HOME/.cache/node-compile-cache}"`.
- Vorübergehende Fehler können einen neuen Versuch auslösen. Fehler beim Abruf oder beim Aufräumen stehen im Log.
- Update (standardmäßig aus): Ein Fehler, der erst beim Start des Dienstes nach einem Update auftritt, wird nicht automatisch zurückgerollt.
- GitHub Issues in v0.3: Das Dashboard listet nur die ersten 100 offenen Issues (Pull Requests zählen beim Abruf mit; ältere Issues erscheinen dort nicht). Kommentare und das Schließen bei „Done“ spiegelt dirigent je einmal nach GitHub; scheitert das, gibt es keine dauerhafte Wiederholung: der letzte Fehler steht auf der Status-Seite und im Log, das Issue bleibt auf GitHub dann offen oder ohne den Kommentar. Bei Rate-Limits puffert dirigent nur Lese-Abrufe (Issue-Liste 60 Sekunden); Schreibzugriffe haben kein Backoff.
- Ticket-Ordner liegen unter `worktrees` (Vorschlag von `init`: `<repo>-worktrees`), mit `session_benutzer` unter `<agent_bereich>/agent/worktrees`. Sie werden bei „Done“ oder „Canceled“ aufgeräumt. Erst wenn keine Session mehr läuft, sichert dirigent lokale Änderungen einschließlich neuer, nicht ignorierter Dateien per Commit auf dem Agent-Zweig. Ungepushte Commits bleiben als Tag `rettung/<ticket>-<Zeitstempel>` erreichbar, mit `session_benutzer` als `refs/dirigent/rettung/<ticket>-<sha>` (beides im Repo des Dienstes). Kann dirigent die Scopes nicht prüfen oder die Arbeit nicht sichern, bleibt der Worktree stehen und der Grund steht im Log.
- Die Stoppzonen kommen aus `stoppzonen_datei` (etwa `ops/stoppzonen.toml`) auf `origin/<basis_zweig>`. Ist sie konfiguriert und nicht lesbar, startet nichts; ohne den Schlüssel gelten die festen Zonen und die Tabelle `[stoppzonen]` (siehe unten). Dieselbe Datei trägt die Prüflisten des Code-Prüfers (`[prueflisten]`, siehe „Code-Prüfer am PR“). Fest eingebaut sind `.env*` und `.claude/**` sowie die Stoppzonen-Datei selbst (Bereich `dirigent-fest`), die keine Freigabe öffnet (einzige Ausnahme: die Vorlage `.env.example` öffnet `FREIGABE: env`), `.github/workflows/deploy-*.yml` und `.github/workflows/deploy-*.yaml` (Bereich `deploy-workflow`), die ebenfalls keine Freigabe öffnen, und `.github/**` (Bereich `ci`), das `FREIGABE: ci` öffnet. Ein Bereich `prod` aus der Stoppzonen-Datei (infra, nginx, Deploy-Skripte) öffnet sich wie jeder andere mit `FREIGABE: prod`. Schreiben heißt nicht ausrollen: Prod-Deploy und Prod-Migration bleiben Handarbeit.
- Statt der Datei gehen eigene Bereiche auch direkt in `WORKFLOW.md`, ohne Commit im Ziel-Repo (entweder Datei oder Tabelle, nie beides):

  ```toml
  [stoppzonen]
  datenbank = ["db/**", "**/*.sql"]
  anmeldung = ["src/auth/**"]
  ```

  Jeder Eintrag ist ein Bereich, den `FREIGABE: <name>` öffnet; Stufen und Prüflisten gibt es nur in der Datei. Namen klein (`a-z`, Ziffern, `-`), nicht `env`, `ci`, `deploy-workflow`, `dirigent-fest` oder `merge-deploy`. Muster relativ zum Repo, ein Ordner als `ordner/**`. Eine leere Tabelle heißt: nur die festen Zonen. Bearbeiten kannst du sie auch auf der Status-Seite unter „Wo es anhält“; dort stehen Vorschläge und die Trefferzahl auf `origin/<basis_zweig>`.
  Die Tabelle gilt nur zusammen mit `session_benutzer`, sonst ist die Konfiguration ungültig und nichts startet: Der Session-Benutzer darf die `WORKFLOW.md` nicht schreiben, weil sie dir gehört. Ohne ihn läuft die Session mit deinen Rechten und könnte ihre eigenen Grenzen ändern; dann bleibt `stoppzonen_datei`, die immer von `origin` gelesen wird.
  Der Hook einer laufenden Session behält die Tabelle vom Start (`DIRIGENT_BEREICHE`), der Dienst prüft Übergabe und Merge mit der aktuellen: Ein neuer Bereich greift spätestens dort, ein entfernter in der Session erst beim nächsten Lauf.
