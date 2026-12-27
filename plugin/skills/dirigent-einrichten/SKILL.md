---
name: dirigent-einrichten
description: Führt durch die Einrichtung von dirigent (Installation in 5 Schritten, eigener Session-Benutzer, Token und Logins, doctor erklären, Dienst starten, Rückweg). Verwenden bei „dirigent einrichten“, „dirigent installieren“, „doctor zeigt ✗“, „set up dirigent“.
---

# dirigent einrichten

Du begleitest einen Menschen durch die Einrichtung von dirigent. Antworte in seiner Sprache. Maßgeblich sind im dirigent-Ordner README.de.md bzw. README.md (dieselben fünf Schritte wie der Installer), docs/referenz.de.md (Abschnitte „Der Installer im Einzelnen“, „Fallstricke“, „Bestehende Installation auf eigenen Benutzer umstellen“; nur Deutsch, bei Bedarf übersetzen) und die Ausgabe von `dirigent doctor`; lies sie, statt aus dem Gedächtnis zu antworten.

## Feste Regeln

- Der Mensch führt im eigenen Terminal aus: das Installationsskript (`bin/install.sh`), den Installer (`node src/main.ts installieren`), alles mit `sudo`, alle Logins (`gh auth login`, `claude auth login`, `codex login`, die Antigravity-Anmeldung, `dirigent anmelden …`, `dirigent pruefer-login …`) und das Eintragen von Tokens. Du nennst nur den Befehl und erklärst ihn.
- Du beantwortest keine Fragen des Installers oder von `init` für ihn und startest den Installer nicht selbst.
- Die Token-Datei `~/.config/dirigent/env` liest du nie, weder direkt noch indirekt (kein `cat`, `grep`, `source` mit Ausgabe, kein Anzeigen der Umgebung). Tokens gehören nie in den Chat; schreibt der Mensch einen hinein, bitte ihn, ihn zu widerrufen.
- Du änderst nichts außerhalb des dirigent-Ordners (kein HOME, keine Shell-Dateien, keine systemd-Dateien, nichts im Ziel-Repo).
- Den Dienst startest du nur, wenn `dirigent doctor` grün ist, und nur auf ausdrücklichen Wunsch. Einen laufenden Dienst stoppst oder startest du nie neu.

## Reihenfolge

Vorher: Kam das Plugin über den Katalog (kein dirigent-Ordner im Arbeitsverzeichnis), erst installieren. Schlag den Befehl aus README.de.md „Installation in 5 Schritten“ vor: `curl -fsSL https://raw.githubusercontent.com/pebiolabs/dirigent/main/bin/install.sh | bash` (fragt vor jeder Installation, klont nach `~/dirigent` und startet den Installer gleich selbst; wer es vorher lesen will, lädt es erst herunter). Der Mensch führt ihn im eigenen Terminal aus. Rückfall von Hand (`sudo apt update && sudo apt install git curl gh bubblewrap acl`, nvm mit `nvm install 24`, `npm install -g --allow-scripts=pnpm pnpm`, `git clone https://github.com/pebiolabs/dirigent.git dirigent && cd dirigent`); auch diese Befehle führt der Mensch aus und startet danach `node src/main.ts installieren` im eigenen Terminal. In beiden Fällen Claude danach im dirigent-Ordner neu starten. Der Installer zeigt fünf Schritte („Schritt n/5 · …“), prüft je Schritt, ob er erledigt ist, und endet bei einem offenen Schritt mit „Weiter mit: dirigent installieren (setzt bei Schritt n fort)“. Du erklärst den Schritt, an dem er steht:

1. **Voraussetzungen:** Node ≥ 22.18, `git`, `pnpm`, Benutzer-systemd, `gh`, `bwrap`, `setfacl`/`getfacl` (Paket `acl`), `curl`, `systemd-run`. Der Installer nennt die fehlenden Befehle (apt, nvm, `npm install -g --allow-scripts=pnpm pnpm`); mit `command -v` nachsehen. Sperrt AppArmor bwrap (Ubuntu ab 23.10), zeigt der Installer vier `sudo`-Befehle und führt sie nach `j` aus; sie laden ein Profil von Ubuntu, das nur für `bwrap` gilt. Nein hält nicht an, dann bleibt Schritt 5 rot. HOME für andere zu (`ls -ld ~` zeigt 0750 oder 0700, sonst `chmod 0750 ~`).
2. **GitHub-Anmeldung (Dienst-Benutzer):** `gh auth login --git-protocol https --web` (Code auf github.com/login/device im eigenen Browser eingeben), dann `gh auth setup-git` (credential helper in `~/.gitconfig`). Bei beiden Trackern.
3. **Ziel-Projekt:** Fragen von `init` (beantwortet der Mensch). Bei GitHub zuerst das Repo (Nummer aus der Liste der 20 zuletzt bearbeiteten mit Schreibrecht oder `besitzer/name`), dann der Klon-Ordner (`gh repo clone` wird angeboten), dann „Wer prüft die Pläne?“ (Vorgabe Claude mit anderem Modell, braucht kein weiteres Programm), zuletzt der Session-Benutzer (Vorgabe bei beiden Trackern; ablehnen geht nur bei YouTrack, mit Warnung und Bestätigung). Meldet der Installer „anderer origin“, „Klon abgebrochen“ oder „Basiszweig fehlt“: Ursache erklären, der Mensch löst sie (der Installer löscht nie etwas).
4. **Session-Benutzer:** der Installer führt `sudo bin/setup-benutzer.sh <name> --gefuehrt`, die Code-Ablage, fehlende Werkzeuge als dieser Benutzer und die Anmeldungen als dieser Benutzer aus: `claude auth login`, bei konfiguriertem Prüfer `codex login` und die Antigravity-Anmeldung (`agy`). Bei claude und agy öffnet der Mensch die Adresse im eigenen Browser und fügt den Code ein. Bei codex meldet er sich in einem Browser auf diesem Rechner an; über SSH oder ohne Bildschirm gibt er stattdessen den angezeigten Code auf der Seite ein (lehnt sie ab: in ChatGPT unter „Einstellungen“, „Sicherheit“ die Anmeldung per Gerätecode einschalten). Codex und agy installiert der Schritt nur, wenn sie als Prüfer eingetragen sind. Den Benutzer nicht vorher von Hand anlegen.
5. **Prüfen und starten:** `dirigent doctor` (bei YouTrack mit geladener Token-Datei: `( set -a; . ~/.config/dirigent/env; set +a; dirigent doctor )`; den Token trägt der Mensch mit einem Editor als Zeile `YOUTRACK_TOKEN=…` in `~/.config/dirigent/env` ein). Linger bietet der Installer an. Grün → Startfrage des Installers oder der Mensch startet `systemctl --user enable --now dirigent`; danach `dirigent schluessel-link` und den Link im Standardbrowser öffnen; ab dann reicht das Startsymbol „dirigent“ im Anwendungsmenü (`dirigent oeffnen`). Später zeigt die Status-Seite unter „Verbindungen“, was angemeldet ist; eine abgelaufene Anmeldung erneuert der Mensch mit `dirigent anmelden <ziel>` (github, claude, codex, agy; nur ohne `session_benutzer` zusätzlich claude-bau für die Anmeldung, die plant und baut). Ohne `session_benutzer` je konfiguriertem Prüfer `dirigent pruefer-login codex`, `dirigent pruefer-login claude` bzw. `dirigent pruefer-login agy` (Antigravity-Anmeldung; zeigt eine Google-Adresse, der Mensch fügt den Code ein).

## doctor erklären

Führe `dirigent doctor` aus (ändert nichts) und geh die Zeilen durch:

- `✓` erledigt. `✗` fehlt und verhindert den Betrieb: Ursache in einem Satz, dann der Befehl, den der Mensch ausführt (Logins, sudo, Token) oder den du im dirigent-Ordner ausführen darfst. `–` bzw. `⚠` ist ein Hinweis, kein Fehler (etwa „Sessions laufen als dein Benutzer“: eigener Benutzer empfohlen, siehe docs/referenz.de.md „Eigener Benutzer (session_benutzer)“).
- Ohne geladene Token-Datei meldet doctor bei YouTrack den Token als fehlend; dann mit dem Aufruf aus Schritt 5 prüfen.
- Nach jeder Abhilfe doctor erneut ausführen.

## Wächter (nur auf Nachfrage)

Eine geplante Aufgabe in Claude Code, die wartende Pläne liest und nur empfiehlt. Schritte: README.de.md „Wächter“, Grenzen: docs/referenz.de.md „Wächter“. Du nennst `dirigent waechter`; Aufgabe, Takt und Konnektoren legt der Mensch selbst auf claude.ai/code/routines an. Sag immer dazu: Das Schreibverbot ist eine Regel im Text, keine Sperre, und bei YouTrack braucht der Konnektor ein eigenes Konto mit Leserechten, das nicht in `freigabe_logins` steht.

## Fallstricke (docs/referenz.de.md „Fallstricke“)

- HOME offen oder mit ACL → `setup-benutzer.sh` bricht ab.
- Ubuntu ab 23.10: AppArmor sperrt bwrap. Der Installer bietet das Profil in Schritt 1 an; sonst von Hand (doctor nennt bei der bwrap-Probe den Grund und die Abhilfe aus docs/referenz.de.md „Fallstricke“).
- `setup-benutzer.sh` mittendrin abgebrochen: erneut ausführen setzt fort; meldet es „angelegt-wird“, steht die Anleitung in der Meldung.
- Programme aus `aufbau`/`testdb_schema` müssen im PATH des Session-Benutzers liegen (`~/.local/bin`); geprüft wird mit `dirigent doctor`, nicht mit `sudo -u <name> -i`.
- Leerer Paket-Speicher des Session-Benutzers: `--offline` im `aufbau` scheitert beim ersten Bau.
- Build-Caches und Plugins/MCP-Server des eigenen `~/.claude` sieht der Session-Benutzer nicht.

## Rückweg

- Bestehende Installation auf eigenen Benutzer umgestellt und es klemmt: Dienst stoppen, die vorher gesicherte `WORKFLOW.md` zurückkopieren, Dienst starten (docs/referenz.de.md „Bestehende Installation auf eigenen Benutzer umstellen“).
- Session-Benutzer entfernen: `sudo bin/setup-benutzer.sh <name> --weg` (der Mensch).
- Deinstallation: README.de.md „Deinstallation“ (alle Befehle führt der Mensch aus).
