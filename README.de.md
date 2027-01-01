# dirigent

[English](README.md) | Deutsch

dirigent holt Tickets aus deinem Tracker und startet je Ticket eine Claude-Code-Session. Die Session schreibt einen Plan, holt dazu eine Zweitmeinung und baut die Änderung. Am Ende steht ein Pull Request auf GitHub.

Gedacht ist es für Solo-Entwickler mit Claude-Abo, die unter Linux arbeiten. Die Tickets kommen aus GitHub Issues oder aus YouTrack, beides wird gleichwertig unterstützt. dirigent läuft als Dienst auf deinem eigenen Rechner und hat eine lokale Status-Seite. Einrichtung, Status-Seite und Ticket-Kommentare gibt es auf Deutsch und Englisch. Logs und einige Fehlermeldungen gibt es nur auf Deutsch.

![Status-Seite der Demo: Ein Plan wartet auf Freigabe, eine zweite Session baut, darunter Tokens und Kosten von heute](docs/status-page.de.png)

## Wie ein Ticket läuft

1. **Plan.** Eine Session liest Ticket und Code und schreibt einen Plan.
2. **Zweitmeinung.** Ein zweites Modell prüft den Plan. Voreingestellt ist Claude mit einem anderen Modell. Codex, agy (Antigravity) oder ein lokales Modell gehen auch.
3. **Deine Freigabe.** Im Modus `plan` hält das Ticket hier an, bis du zustimmst. Im Modus `auto` geht es von selbst weiter, außer der Plan berührt eine geschützte Datei (Stoppzone, etwa `.env*`, `.claude/**` oder `.github/**`) oder der Prüfer konnte keinen Code lesen.
4. **Bau.** Die Session setzt den Plan um, testet und committet.
5. **Pull Request.** Der Zweig wird gepusht und der PR geöffnet. Ist `pruefung` gesetzt, führt dirigent vorher deinen Prüfbefehl aus (nur mit Session-Benutzer).
6. **Review.** Ist die CI grün, kann ein eigenes Modell den PR prüfen, auf Wunsch mit Prüflisten je Bereich deines Projekts ([Referenz](docs/referenz.de.md#code-prüfer-am-pr)). Das ist optional und nach der Einrichtung aus. Du schaltest es in den Einstellungen der Status-Seite unter „Code-Prüfer“ ein.
7. **Merge.** Wer merged, [entscheidest du](#wer-merged). Voreingestellt bist das du selbst.

Bei roter CI oder einem Merge-Konflikt bessert die Session nach, in der Vorgabe höchstens dreimal.

## Was du brauchst

- Linux mit systemd, Node 22.18 oder neuer und `pnpm`. Die Befehle unten sind für Debian und Ubuntu.
- Ein Claude-Abo, in dem Claude Code enthalten ist.
- Ein GitHub-Konto und ein Repo mit mindestens einem Commit. Der Code muss auch dann auf GitHub liegen, wenn deine Tickets in YouTrack sind.
- Einmal `sudo` bei der Einrichtung, für einen eigenen Linux-Benutzer der Sessions.
- Genug freien Arbeitsspeicher. In der Vorgabe startet unter 8 GB freiem RAM keine Session. Auf Rechnern mit weniger als 13 GB senkt die Einrichtung diesen Wert.

## Kosten und Risiken

Bitte vor der Installation lesen.

**Es verbraucht dein Claude-Limit.** Die Sessions laufen mit deiner Claude-Anmeldung. Jedes Ticket braucht mindestens einen Lauf für den Plan, eine Prüfung und einen Lauf für den Bau. In der Vorgabe laufen bis zu zwei Sessions gleichzeitig. Sind 80 % eines gemeldeten Limits erreicht, läuft nur noch eine Claude-Session, ab 92 % startet keine neue. Laufende Sessions laufen weiter. Wählst du Codex oder agy als Prüfer, wird auch dieses Konto genutzt. Pushes und PRs starten außerdem deine CI.

**Eine KI führt Befehle auf deinem Rechner aus.** Wie weit sie kommt, hängt an einer Einstellung:

- **Mit Session-Benutzer** (`session_benutzer`, die Vorgabe, bei GitHub Issues Pflicht): Die Sessions laufen als eigener Linux-Benutzer ohne Zugriff auf dein Home-Verzeichnis und deine GitHub-Anmeldung. Sie committen nur. dirigent prüft den Commit gegen die Stoppzonen, pusht ihn und öffnet den PR.
- **Ohne Session-Benutzer** (nur mit YouTrack möglich): Die Session arbeitet mit deinen Rechten. Sie kann mit deinem GitHub-Login pushen und mergen und Dateien ändern, die deine Programme später ausführen. Hülle und Hook verhindern Versehen, keinen Angriff. Nutze das nur mit Tickets, die du selbst geschrieben hast, und mit Branch-Schutz.

**Was auch mit Session-Benutzer offen bleibt:**

- Die Sessions haben Netzzugang und können die Claude-Anmeldung lesen, die sie nutzen. Sie könnten diese Anmeldung, deinen Code oder Ticket-Texte wegschicken.
- Die Tickets sind nicht ganz voneinander getrennt: Alle Sessions teilen sich ein `~/.claude`.
- Zweitmeinung und Code-Prüfer sind Qualitätshilfen, keine Sicherheitsgrenze: Sie laufen unter demselben Linux-Benutzer wie die Sessions. Eine Session, die täuschen will, kann beides fälschen.
- Der Code des Ticket-Zweigs läuft in deiner CI, bevor du merged. Er kann jedes Secret lesen, das deine Workflows bei `push` oder `pull_request` bekommen.
- Bei GitHub Issues stehen Pläne und Meldungen als Kommentare am Issue. In einem öffentlichen Repo kann sie jeder lesen.

Ein Ticket-Text kann versuchen, die Session zu lenken. Lies ein Issue, bevor du es startest, vor allem, wenn es nicht von dir ist. Was wodurch durchgesetzt wird, steht in [SECURITY.md](SECURITY.md) (Englisch) und in der [Referenz](docs/referenz.de.md#was-wodurch-durchgesetzt-wird).

## Installation in 5 Schritten

Ein Befehl im Terminal, als normaler Benutzer:

```sh
curl -fsSL https://raw.githubusercontent.com/pebiolabs/dirigent/main/bin/install.sh | bash
```

Meldet das Terminal „curl: command not found“, hilft vorher `sudo apt install curl`.

Das Skript holt, was fehlt (Pakete, Node, pnpm), klont dirigent nach `~/dirigent` und startet dort den geführten Installer. Bevor es Pakete, Node oder pnpm installiert oder die Rechte deines Home-Ordners ändert, nennt es Befehl und Grund und fragt. Es überschreibt nichts. Brichst du ab, ruf es noch einmal auf; es macht dort weiter. Pakete installiert es nur unter Debian und Ubuntu, sonst nennt es dir die Namen.

Willst du es vorher lesen:

```sh
curl -fsSLo install.sh https://raw.githubusercontent.com/pebiolabs/dirigent/main/bin/install.sh
less install.sh
bash install.sh
```

Oder von Hand. Öffne zwischen den beiden Blöcken ein neues Terminal, sonst kennt die Shell `nvm` noch nicht.

```sh
sudo apt update && sudo apt install git curl gh bubblewrap acl
curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/v0.40.3/install.sh | bash
```

```sh
nvm install 24 && npm install -g --allow-scripts=pnpm pnpm
chmod 0750 ~    # Home-Verzeichnis für andere Benutzer schließen
git clone https://github.com/pebiolabs/dirigent.git dirigent && cd dirigent
node src/main.ts installieren --sprache de
```

Auf jedem Weg folgen diese fünf Schritte. Vor Anmeldungen, Installationen für den Session-Benutzer und allem mit `sudo` zeigt der Installer den Befehl und fragt. Bleibt ein Schritt offen, behebst du die Ursache und rufst ihn erneut auf; er macht dort weiter. Claude kann dir die Schritte nebenbei erklären: `claude --plugin-dir ./plugin`, dann `/dirigent:dirigent-einrichten`.

1. **Voraussetzungen.** Prüft alle Programme und nennt für jedes fehlende den Befehl. Danach legt er den Befehl `dirigent`, den systemd-Dienst, eine Token-Datei ohne Token und ein Startsymbol im Anwendungsmenü an. Sperrt AppArmor die Hülle (Ubuntu ab 23.10), bietet er an, das Profil dafür zu laden.
2. **GitHub-Anmeldung.** Startet `gh auth login`. Du gibst den angezeigten Code auf github.com/login/device ein.
3. **Ziel-Projekt.** Fragt nach dem Tracker, dem Repo, an dem dirigent arbeiten soll, und wer die Pläne prüft. Bei GitHub Issues zeigt er deine zuletzt bearbeiteten Repos; du tippst die Nummer oder `besitzer/name`. Enter übernimmt einen Vorschlag. Fertige PRs mergst du zunächst selbst; das änderst du später auf der Status-Seite.
4. **Session-Benutzer.** Legt den Linux-Benutzer an (`dirigent-agent`), installiert Claude Code für ihn und führt durch dessen Claude-Anmeldung. Hast du Codex oder agy als Prüfer eingetragen, macht er dasselbe für sie.
5. **Prüfen und starten.** Führt `dirigent doctor` aus und bietet den Start des Dienstes an, wenn nichts rot ist.

Findet die Shell `dirigent` danach nicht, melde dich einmal ab und wieder an.

## Dein erstes Issue mit GitHub

1. Führe `dirigent schluessel-link` aus und öffne den ausgegebenen Link in deinem Standardbrowser. Er schaltet dort die Knöpfe der Status-Seite frei. Ab dann reicht das Startsymbol „dirigent“ im Anwendungsmenü. Läuft dirigent auf einem Server, starte vorher auf deinem Rechner `ssh -L 8741:127.0.0.1:8741 <server>`.
2. Lege auf GitHub ein kleines Issue an. Schreib hinein, was sich ändern soll und woran man erkennt, dass es fertig ist.
3. Nach etwa einer Minute steht es auf der Status-Seite unter „Neu in GitHub“. Klick auf **Start mit Plan**. Titel und Text gelten ab jetzt so, wie sie sind; spätere Änderungen auf GitHub wirken nicht.
4. Steht das Ticket auf „Blocked“, lies den Plan. Klick auf **Freigeben und bauen**. Soll etwas anders werden, klick auf **Änderung verlangen**, schreib es auf und klick auf **Neuen Plan anfordern**.
5. dirigent baut, pusht den Zweig `agent/GH-<nummer>` und öffnet den PR. Das Ticket steht jetzt auf „In Review“.
6. Sieh dir den PR an und merge ihn auf GitHub. Nach wenigen Minuten setzt dirigent das Ticket auf „Done“ und schließt das Issue.

Freigaben zählen nur auf der Status-Seite. Ein Kommentar auf GitHub gibt nie etwas frei, und Review-Kommentare am PR sieht die Session nicht.

## Dasselbe mit YouTrack

1. Das Projekt braucht ein Feld `Agent` (ein Wert) mit den Werten `plan` und `auto` und die Status Ready, In Progress, In Review, Blocked, Done und Canceled. Andere Namen trägst du in `WORKFLOW.md` ein.
2. Lege einen permanenten Token an, am besten für ein eigenes YouTrack-Konto. Der Login dieses Kontos muss in `WORKFLOW.md` unter `bot_logins` stehen (voreingestellt: `dirigent`). `dirigent doctor` prüft das.
3. Trage die Zeile `YOUTRACK_TOKEN=…` in `~/.config/dirigent/env` ein, dann prüfen und starten:

   ```sh
   ( set -a; . ~/.config/dirigent/env; set +a; dirigent doctor )
   systemctl --user enable --now dirigent
   ```

4. Setze `Agent` auf `plan` und den Status auf Ready. Steht das Ticket auf Blocked, antworte mit dem Kommentar `ok` und setze es zurück auf Ready. Jede andere Antwort geht als Änderungswunsch an die Session.

Freigaben zählen nur von den Logins in `freigabe_logins`. Knöpfe direkt in YouTrack sind optional, siehe [Referenz](docs/referenz.de.md#youtrack-app-einrichten-optional).

## Wo dirigent anhält und dich fragt

Jedes Ticket geht denselben Weg. An vier Punkten entscheidest du, ob dirigent anhält. Die Status-Seite zeigt sie unter „Wo es anhält“, mit dem, was gerade gilt.

1. **Plan vor dem Bau.** Im Modus `plan` baut die Session erst, wenn du den Plan freigibst. Im Modus `auto` baut sie ohne Rückfrage, außer der Plan berührt einen geschützten Bereich oder der Prüfer konnte keinen Code lesen. Du wählst den Modus für jedes Ticket.
2. **Geschützte Bereiche.** Will die Session dort etwas ändern, hält das Ticket an und fragt dich, auch im Modus `auto`. `.env*`, `.claude/**` und Workflows namens `deploy-*.yml` oder `deploy-*.yaml` bleiben immer gesperrt; nur `.env.example` öffnet `FREIGABE: env`. Der Rest von `.github/**`, auch andere Workflows, braucht `FREIGABE: ci`. Auf der Status-Seite ist das ein Klick, in YouTrack eine Zeile im Kommentar. Eigene Bereiche legst du auf der Status-Seite an (Tabelle `[stoppzonen]`, nur mit Session-Benutzer) oder mit `stoppzonen_datei`, siehe [Referenz](docs/referenz.de.md#grenzen).
3. **Merge.** Durch dich oder von selbst, siehe [Wer merged](#wer-merged). Vorgabe: du.
4. **Nach dem Merge.** Ein Ticket ist mit dem Merge fertig, oder erst, wenn danach der Deploy grün ist, siehe [Referenz](docs/referenz.de.md#nach-dem-merge-deploy). Vorgabe: fertig mit dem Merge.

## Wächter

Der Wächter ist freiwillig: eine [geplante Aufgabe in Claude Code](https://code.claude.com/docs/en/routines), die regelmäßig liest, welche Pläne auf dich warten. Er vergleicht sie miteinander, nennt Widersprüche und offene Handgriffe und empfiehlt dir je Ticket etwas. Freigeben musst du weiter selbst.

1. Führe `dirigent waechter` aus und kopiere den Text.
2. Öffne [claude.ai/code/routines](https://claude.ai/code/routines), leg eine neue Aufgabe in der Cloud an und füge den Text als Anweisung ein. Wähle dein Ziel-Repo und einen Takt, etwa werktags um 8:07 Uhr.
3. Entferne alle Konnektoren, die er nicht braucht. Voreingestellt sind alle dabei, und sie lassen sich nur ganz an- oder abschalten. Bei GitHub Issues braucht er keinen, bei YouTrack nur den für YouTrack.
4. Starte ihn einmal mit „Run now“. Die Antwort steht im Lauf unter „History“.

Gut zu wissen:

- Dass er nichts schreibt, ist eine Regel in seinem Text, keine technische Sperre. Er läuft mit deinem GitHub-Zugang und könnte damit pushen, kommentieren und mergen. Branch-Schutz hilft auch hier, solange dein Zugang ihn nicht umgehen darf.
- **YouTrack:** Verbinde den Konnektor mit einem eigenen YouTrack-Konto, das nur lesen darf und weder in `freigabe_logins` noch in `bot_logins` steht. Ein Kommentar mit einem Konto aus `freigabe_logins` kann einen Plan freigeben, geschützte Bereiche öffnen oder eine Freigabe löschen.
- Bei GitHub Issues sieht er deine Antworten auf der Status-Seite nicht. Ein Plan, den er als wartend nennt, kann schon freigegeben sein.
- Der Text mit dem Namen deines Repos oder YouTrack-Projekts liegt bei Anthropic, und jeder Lauf verbraucht dein Claude-Limit. Mehr in der [Referenz](docs/referenz.de.md#wächter).

## Wer merged

Nach der Einrichtung mergst du selbst. Umstellen kannst du es auf der Status-Seite unter „Wo es anhält“.

| `merge` | Wer merged | Gut zu wissen |
|---|---|---|
| `"selbst"` | Du, auf GitHub | Vorgabe für neue Einrichtungen. dirigent wartet ohne Zeitgrenze. |
| `"dirigent"` | dirigent, sobald alle Prüfungen grün sind | Braucht eine CI auf `pull_request`. Ohne jede Prüfung hält das Ticket nach etwa 10 Minuten an. |
| `"github"` | GitHubs Auto-Merge | Nur mit Branch-Schutz und Pflicht-Checks sicher. Ohne sie merged GitHub sofort. Gilt auch, wenn die Zeile fehlt. Geht nicht zusammen mit dem Code-Prüfer. |

## Ausprobieren ohne Tracker

Die Demo braucht weder GitHub noch YouTrack, nur Node, `pnpm`, `git` und `bwrap`. Starte sie im dirigent-Ordner. Sie legt ein kleines Beispiel-Projekt mit zwei Tickets an.

```sh
pnpm install
node src/main.ts demo --sprache de --trocken    # ohne Modell, verbraucht kein Limit
```

Ihre Status-Seite ist http://127.0.0.1:8742/. Den wartenden Plan gibst du mit `node src/main.ts demo ok DEMO-1` frei. Ohne `--trocken` nutzt die Demo deine eigene Claude-Anmeldung und dein Limit. Sie endet vor dem PR. Beende sie mit Strg+C und lösche `~/.local/state/dirigent-demo`.

## Häufige Probleme

Fang immer mit `dirigent doctor` an. Es ändert nichts an deiner Einrichtung. `✗` musst du beheben, meist steht der nächste Befehl dabei. `⚠` und `–` sind Hinweise.

- **`bwrap` scheitert mit „Permission denied“** (Ubuntu ab 23.10): AppArmor sperrt die Hülle. Der Installer bietet die Abhilfe in Schritt 1 an. Von Hand: Lade das Profil für bwrap und führe doctor erneut aus:

  ```sh
  sudo apt update && sudo apt install apparmor-profiles && sudo cp /usr/share/apparmor/extra-profiles/bwrap-userns-restrict /etc/apparmor.d/ && sudo apparmor_parser -r /etc/apparmor.d/bwrap-userns-restrict
  ```

- **Die Einrichtung meldet ein offenes HOME:** `chmod 0750 ~` ausführen, oder den `setfacl`-Befehl, den sie nennt.
- **Beim Bau fehlt ein Programm:** Der Session-Benutzer hat einen eigenen PATH und ein eigenes HOME. Node, npm und pnpm bringt dirigent mit, `yarn` nicht. Andere Werkzeuge installierst du mit `einrichtung`, siehe [Referenz](docs/referenz.de.md#weitere-werkzeuge).
- **Es startet nichts:** Die Status-Seite nennt den Grund, etwa zu wenig RAM, ein erreichtes Limit oder einen Fehler in `WORKFLOW.md`. Steht ein Ticket auf „Blocked“, sagt es sein letzter Kommentar mit `[dirigent]`. Mehr in der Referenz unter [Fallstricke](docs/referenz.de.md#fallstricke).

## Alltag

```sh
systemctl --user start dirigent       # starten
systemctl --user stop dirigent        # stoppen, beendet auch laufende Sessions
journalctl --user -u dirigent -f      # Log
systemctl --user kill --kill-whom=main -s SIGUSR2 dirigent   # sanfter Neustart: Sessions laufen erst fertig
```

Die Status-Seite öffnest du mit dem Startsymbol „dirigent“ im Anwendungsmenü oder mit `dirigent oeffnen`. Ihre Adresse ist http://127.0.0.1:8741/, wenn du keinen anderen Port gewählt hast. Die Einstellungen stehen in `WORKFLOW.md` im dirigent-Ordner. Die meisten gelten ohne Neustart. Unter „Verbindungen“ siehst du, ob GitHub, Claude, Codex und agy angemeldet sind, und meldest Fehlendes per Klick an ([Referenz](docs/referenz.de.md#status-seite)).

## Aktualisieren

```sh
dirigent update --pruefen    # nur nachsehen
dirigent update --drain      # neue Version prüfen, Sessions fertig laufen lassen, aktualisieren, neu starten
```

Bei gestopptem Dienst nimmst du `dirigent update`. Automatische Updates sind aus. Ein Fehler, der sich erst beim Start der neuen Version zeigt, wird nicht zurückgerollt. Nach dem Wechsel auf eine andere Node-Version: `dirigent installieren --force`.

Neue Versionen von Claude Code, Codex und agy zeigt die Status-Seite an. Unter „Verbindungen“ spielst du sie per Klick ein und nimmst sie per Klick zurück; dirigent wartet dafür, bis keine Session mehr läuft ([Referenz](docs/referenz.de.md#ki-programme-aktualisieren)).

## Grenzen von v0.3

- Ein Ziel-Repo je Rechner und Benutzer.
- Gebaut wird immer mit Claude Code. Pull Requests gibt es nur auf GitHub, und wenn dirigent oder GitHubs Auto-Merge merged, dann per Squash.
- Git-Submodule werden nicht unterstützt: dirigent holt sie für die Sessions nicht.
- Die Status-Seite listet nur die ersten 100 offenen Issues. Kommentare und das Schließen eines Issues schickt dirigent einmal an GitHub. Scheitert das, versucht es das nicht noch einmal.
- Alle Einzelheiten stehen in der [Referenz](docs/referenz.de.md), alle Einstellungen mit Erklärung in [WORKFLOW.example.de.md](WORKFLOW.example.de.md).

## Deinstallation

Schließ zuerst offene Tickets ab oder brich sie ab. Dann im dirigent-Ordner:

```sh
systemctl --user disable --now dirigent
sudo bin/setup-benutzer.sh dirigent-agent --weg &&
  sudo rm -rf -- /var/lib/dirigent
rm ~/.local/bin/dirigent ~/.config/systemd/user/dirigent.service
rm -f ~/.local/share/applications/dirigent.desktop ~/.local/share/icons/hicolor/scalable/apps/dirigent.svg
rm -r ~/.config/dirigent
systemctl --user daemon-reload
```

- Zeile 2 prüft und entfernt den Session-Benutzer, sein HOME und die sudo-Regel. Damit sind auch seine Ticket-Ordner und Anmeldungen weg, samt Arbeit, die nie gepusht wurde. Bricht sie mit einer Meldung ab, läuft Zeile 3 nicht: Lies dann zuerst die Meldung. Heißt er bei dir anders, setz deinen Namen ein. Hast du `agent_bereich` gesetzt, ergänze `--bereich <pfad>` und passe Zeile 3 an. Ohne Session-Benutzer entfallen beide Zeilen.
- Lösche dann den Ordner, der in `WORKFLOW.md` unter `worktrees` steht (Vorschlag der Einrichtung: `<repo>-worktrees`). Ohne Session-Benutzer liegt darin die Arbeit deiner Tickets: Sieh vorher hinein und führe danach im Repo `git worktree prune` aus.
- Lösche den dirigent-Ordner zuletzt, darin liegt deine `WORKFLOW.md`. Übrig bleibt, falls genutzt: `~/.local/state/dirigent` (Prüfer-Anmeldungen ohne Session-Benutzer), `~/.local/state/dirigent-demo`, der leere Ordner `/var/lib/dirigent-setup`, Linger (`loginctl disable-linger`), deine `gh`-Anmeldung, das AppArmor-Profil, Node über nvm (`~/.nvm`, dazu die nvm-Zeilen in `~/.bashrc`), pnpm und die Pakete von apt, Zweige `agent/…` auf GitHub und gerettete Arbeit in deinem Repo (`git for-each-ref refs/dirigent refs/tags/rettung`).

## Befehle und Schlüssel

Befehle und Schlüssel haben deutsche Namen. Die wichtigsten:

| Name | Bedeutung |
|---|---|
| `installieren` | geführte Einrichtung |
| `oeffnen` | Status-Seite im Browser öffnen, dasselbe wie das Startsymbol |
| `schluessel-link` | Link mit dem Schlüssel für die Status-Seite |
| `waechter` | Text für eine geplante Claude-Aufgabe, die wartende Pläne prüft |
| `pruefer-login` | einen Prüfer anmelden (nur ohne Session-Benutzer) |
| `anmelden` | eine abgelaufene Anmeldung im Terminal erneuern |
| `einrichtung` | Befehl, der weitere Werkzeuge für den Session-Benutzer installiert; so heißt auch der Schlüssel dafür |
| `session_benutzer` | der Linux-Benutzer, unter dem die Sessions laufen |
| `pruefung` | dein Prüfbefehl vor dem Push, etwa `npm test` (nur mit Session-Benutzer) |
| `aufbau` | Befehl, der vor dem Bau die Abhängigkeiten installiert |
| `[stoppzonen]` oder `stoppzonen_datei` | Bereiche, die eine Session nur mit Freigabe ändern darf: hier als Tabelle oder in einer Datei im Ziel-Repo |

`session_benutzer` hieß früher `als_benutzer`. Der alte Name gilt weiter.

## Hilfe, Beitragen, Lizenz

Fragen und Fehler: öffne ein Issue, auf Deutsch oder Englisch. Sicherheitslücken bitte vertraulich melden, siehe [SECURITY.md](SECURITY.md). Zum Mitmachen lies [CONTRIBUTING.md](CONTRIBUTING.md). Änderungen stehen in [CHANGELOG.md](CHANGELOG.md). Lizenz: MIT.
