---
# dirigent-Einstellungen (TOML). Als WORKFLOW.md neben src/ ablegen oder als Pfad an `node src/main.ts <pfad>` geben.
# Wird bei jedem Takt neu gelesen; ein Fehler stoppt neue Starts und steht auf der Status-Seite.
# Tracker, repo, worktrees sowie Port, Sprache und Zeitzone der Status-Seite gelten ab Dienststart (Änderung → Neustart).

# Grenzen
max_parallel = 2          # Sessions gleichzeitig (Plan- und Bau-Phase zusammen)
max_bau = 1               # davon höchstens so viele in der Bau-Phase
max_runden = 60           # --max-turns je Lauf, danach Fortsetzung
max_fortsetzungen = 6     # danach Ticket blockiert
max_nacharbeit = 3        # Nacharbeits-Läufe je Ticket (rote CI, Konflikt, Staging rot)
haenger_min = 20          # keine Ereignisse so lange → Session beenden
max_lauf_min = 90         # Wandzeit je Lauf
vorgaenger_max_min = 1440 # höchstens einen Tag auf Vorgänger warten
staging_max_min = 180     # so lange wartet die Wache auf Merge bzw. Staging
min_frei_gb = 5           # weniger freier Platz → kein Start
min_ram_gb = 8            # weniger freier RAM → kein Start
port = 8741               # Status-Seite auf http://127.0.0.1:<port>/ (nur lokal)
# status_hosts = ["tailscale"]  # optional: weitere Adressen der Status-Seite (IP-Adressen; "tailscale" = Adresse aus `tailscale ip -4`)

# Modelle und Repo
modell = "opus"           # Plan-Phase
modell_bau = "sonnet"     # Bau-Phase
repo = "/pfad/zu/deinem/repo"          # Git-Repo mit Remote origin
basis_zweig = "main"                    # Tickets zweigen von origin/<basis_zweig> ab, PRs gehen dorthin
merge = "selbst"                        # wer merged den fertigen PR: "selbst" (du), "dirigent" (nach grünen Prüfungen), "github" (Auto-Merge, nur mit Branch-Schutz sicher; gilt auch, wenn die Zeile fehlt); im Dashboard umstellbar
# stoppzonen_datei = "ops/stoppzonen.toml"  # optional: [regeln] bereich = "mensch" (Wert änderbar mit stoppzonen_stufe) und [bereiche] bereich = ["pfad/**"], dazu [prueflisten] für den Code-Prüfer, gelesen von origin/<basis_zweig>; ohne: nur die festen Zonen (docs/referenz.de.md „Grenzen“)
# migrations_pfad = "db/migrations/"       # optional: zwei Bauten mit Dateien darunter laufen nicht gleichzeitig
worktrees = "/pfad/zu/dirigent-worktrees" # je Ticket ein Worktree und eine Ablage
aufbau = "npm ci"                       # Abhängigkeiten vor der Bau-Phase (leer = kein Aufbau); jedes Programm darin muss bei session_benutzer auch für diesen Benutzer im PATH liegen (z. B. ~/.local/bin)
# testdb = "…"  testdb_ab = "…"  mcp = '{"mcpServers":{…}}'  effort = "high"  effort_bau = "medium"  (optional)
# testdb = "sh scripts/testdb-start.sh"   # optional: Test-DB vor jedem Bau-Lauf; startet der Dienst aus origin/<basis_zweig> (nie aus dem Worktree), stdout genau eine Zeile export TEST_DATABASE_URL=… (docs/referenz.de.md „Test-Datenbank“)
# testdb_schema = 'psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f db/schema.sql'  # optional, nur mit testdb: lädt das Schema des Tickets in der Hülle (bei session_benutzer als dieser), mit TEST_DATABASE_URL; braucht den psql-Client (sudo apt install postgresql-client)
# testdb_ab = "sh scripts/testdb-stop.sh"  # Pflicht neben testdb: stoppt die Test-DB vor jedem neuen Start, beim Entschlacken und Aufräumen (mit dem Stand, mit dem sie gestartet wurde)

sprache = "de"                  # Texte in Kommentaren und auf der Status-Seite: "de" oder "en"
zeitzone = "Europe/Berlin"      # IANA-Name; Tagesgrenzen der Status-Seite, Zeitstempel der Rettungs-Tags
isolation = "streng"            # Hülle der Sessions: System nur lesend, eigenes HOME, nur Worktree/Ablage beschreibbar, kein Docker; "docker-sperre": nur Docker gesperrt (docs/referenz.de.md „Hülle der Sessions (isolation)“)
# isolation_pfade = ["/opt/cache"]  # optional: weitere beschreibbare Ordner bei "streng" (absolute Pfade; mit session_benutzer nur eng begrenzte Cache- und Datenordner)
# session_benutzer = ""                # optional: Sessions als eigener Linux-Benutzer (nur mit "streng"; anlegen mit sudo bin/setup-benutzer.sh <name>; docs/referenz.de.md „Eigener Benutzer (session_benutzer)“)
#                                      # Vorgabe von dirigent init. Ohne ihn arbeitet die Session mit deinen Rechten: Sie kann mit deinem GitHub-Login pushen und mergen und Dateien
#                                      # ändern, die deine Programme später ausführen. Dann nur mit selbst geschriebenen Tickets und Branch-Schutz.
#                                      # Dieser Benutzer hat keinen GitHub-Zugang: Push und PR macht dirigent. Schritt 5 unten heißt dann „Abgabe“ (nur committen;
#                                      # dirigent init schreibt ihn so), git push und gh sperrt der Hook; freigebbare_workflows geht damit nicht.
# agent_bereich = "/var/lib/dirigent"  # optional: Bereich dieses Benutzers (sein HOME agent/, code/, export/); beide Schlüssel: Änderung → Neustart
# einrichtung = "…"                    # optional, nur mit session_benutzer: Befehl, der weitere Werkzeuge (Node und pnpm bringt dirigent mit) dauerhaft nach ~/.local dieses Benutzers installiert; jedes
#                                      # Programm braucht einen Link in ~/.local/bin, dauerhafte Caches einen eigenen Ordner in isolation_pfade. Vollständiges Beispiel (Go): docs/referenz.de.md „Weitere Werkzeuge“.
#                                      # Quellen fest nennen (URL mit Prüfsumme oder Paket mit Version); nichts ausführen oder lesen, was Sessions beschreiben
#                                      # (~/.claude, ~/.claude.json, ~/.cache, ~/.npm, ~/.local/share/pnpm, ~/.codex, ~/.gemini, isolation_pfade).
#                                      # Läuft nur über `dirigent einrichtung` (Dienst vorher stoppen) oder `dirigent installieren`; nach jeder Änderung erneut, vorher startet keine Session
# pruefung = "npm test"                # optional, nur mit session_benutzer: Prüfbefehl deines Projekts vor jeder Übernahme (vor Push und PR), in der Hülle als dieser Benutzer. Ersetzt die
#                                      # Push-Hooks deines Repos, die nicht laufen, wenn dirigent pusht. Scheitert er, geht das Ticket zurück an die Session (zählt gegen max_nacharbeit). docs/referenz.de.md „Prüfung vor der Übernahme“.
#                                      # pruefung_min = 15: Zeitlimit in Minuten (1 bis 60); so lange stehen Starts und Auswertungen anderer Tickets still
freigabe_logins = ["dein-login"] # Tracker-Logins, deren Kommentare als Freigabe zählen
# freigebbare_workflows = ["security-scan.yml"]  # optional: „FREIGABE: merge-deploy“ erlaubt der Session `gh workflow run <datei>` nur für diese

[tracker]
bot_logins = ["dirigent"]
typ = "youtrack"                # "youtrack" (Token in der Umgebung als YOUTRACK_TOKEN) oder "github" (Block unten)
url = "https://dein-name.youtrack.cloud"
projekt = "PROJ"                # Kürzel der Ticket-IDs (PROJ-12)
feld_agent = "Agent"            # Feld im Projekt, das Tickets für dirigent kennzeichnet
wert_plan = "plan"              # hält nach dem Plan zur Freigabe
wert_auto = "auto"              # läuft ohne Freigabe durch
link_reihenfolge = "Depend"     # Verknüpfungstyp „depends on“: Vorgänger müssen fertig sein
status_feld = "State"
bereit = "Ready"
laeuft = "In Progress"
review = "In Review"
blockiert = "Blocked"
fertig = "Done"
abgebrochen = "Canceled"
# offen = "Backlog"             # optional: Status, mit dem dirigent das Ticket für die offene Inbetriebnahme anlegt (docs/referenz.de.md „Offene Inbetriebnahme“)
phase_feld = "Phase"            # optional: Enum-Feld für die Phase je Ticket (bin/setup-youtrack.sh legt es an; "" = aus)
# >>> GitHub Issues statt YouTrack: diesen Block statt [tracker] oben (`dirigent init` mit tracker = github setzt ihn ein).
# Dazu nötig: freigabe_logins = ["dashboard"] (Freigaben nur im Dashboard), isolation = "streng", session_benutzer = "dirigent-agent".
# [tracker]
# typ = "github"                  # Issues des Ziel-Repos; Zugriff über das gh-Login des Dienstes, kein Token in der Umgebung
# repo = "besitzer/name"          # GitHub-Repo (wie origin)
# bot_logins = ["dirigent"]       # bei github fest
# bereit = "Ready"                # Status-Namen im lokalen Protokoll und im Dashboard
# laeuft = "In Progress"
# review = "In Review"
# blockiert = "Blocked"
# fertig = "Done"                 # schließt das Issue
# abgebrochen = "Canceled"
# <<< Ende GitHub Issues

[zweitmeinung]
# Prüfer-Kette für bin/zweitmeinung.sh: codex (Codex-CLI), agy (Antigravity-CLI, modell nötig), claude (Claude Code), lokal (OpenAI-kompatibler HTTP-Endpunkt).
# Kein Prüfer darf das Plan-Modell nutzen. Leere Liste: die Session prüft mit einem Subagenten (Prompt unten).
pruefer = [{ name = "codex" }]
# Beispiel mit Claude, Effort und lokalem Modell:
# pruefer = [
#   { name = "claude", modell = "sonnet" },
#   { name = "codex", effort = "medium" },
#   { name = "lokal", url = "http://127.0.0.1:11434/v1", modell = "qwen3-coder", effort = "low" },
# ]

# Optionale Rollen-Konfiguration (Standard: Claude mit modell/effort oben für Planer & Bauer). Bauer bleibt v0.3 Claude Code.
# [rollen.planer]
# anbieter = "claude"           # claude | codex | lokal
# modell = "opus"               # optional bei codex; Pflicht bei claude/lokal
# effort = "high"               # claude: low|medium|high|max; codex: low|medium|high|xhigh|max; lokal: low|medium|high
# url = "http://127.0.0.1:11434/v1" # nur bei anbieter = "lokal"
# api_key_env = "LOKAL_API_KEY"     # optionaler Env-Name für Bearer-Auth (bei nicht-lokaler URL HTTPS Pflicht)
#
# [rollen.bauer]
# modell = "sonnet"             # anbieter ist in v0.3 immer claude
# effort = "medium"
#
# [rollen.pruefer]               # optional: Code-Prüfer am PR, letzte Prüfung vor dem Merge (nach grüner CI); braucht merge = "dirigent" oder "selbst". docs/referenz.de.md „Code-Prüfer am PR“
# anbieter = "codex"            # claude (anderes Modell als der Bauer) | codex | agy | lokal
# modell = "gpt-5"
# effort = "medium"

# [stoppzonen]                  # optional, statt stoppzonen_datei und nur mit session_benutzer: eigene geschützte Bereiche, name = ["muster"]; Änderungen dort nur mit deiner Freigabe
# datenbank = ["db/**", "**/*.sql"]

[staging]
aktiv = false                   # false: fertig mit dem Merge (kein Deploy). true: fertig erst, wenn der Deploy grün ist; dazu genau eine der zwei Zeilen
# workflow = "deploy.yml"       # GitHub Actions: Ein grüner Lauf dieses Workflows auf dem Basiszweig gilt als deployt
# umgebung = "Production"       # Vercel und andere, die selbst GitHub-Deployments anlegen: Name der GitHub-Umgebung (Preview zählt nur, wenn du Preview als Ziel willst)

# Optionale proaktive Claude-Limit-Bremse anhand realer rate_limit_event-Werte (Standardwerte gelten auch ohne Abschnitt)
# [limit]
# aktiv = true
# drossel_ab = 0.80               # Auslastung (0..1), ab der Claude auf drossel_parallel begrenzt wird
# drossel_parallel = 1
# stopp_ab = 0.92                 # Sicherheitsreserve: keine neuen Claude-Starts ab dieser Auslastung (> drossel_ab)
# warnung_bremst = true           # status = "allowed_warning" drosselt auch ohne Auslastungswert
# verfall_min = 60                # Verfallszeit ohne resetsAt aus der CLI

# Optionale Benachrichtigung bei „Blocked“-Tickets (Webhook-URL als Secret behandeln; niemals in Status-JSON)
# [benachrichtigung]
# webhook_url = "https://ntfy.example.com/dirigent"  # außerhalb von localhost ist https:// Pflicht
# webhook_format = "json"         # json | ntfy | slack | discord
# webhook_token_env = "DIRIGENT_WEBHOOK_TOKEN"       # optional: Env-Name für Bearer-Auth (nicht für Sessions sichtbar)
# desktop = false                 # true: notify-send auf dem Host (bei laufendem Tray-Symbol aus lassen)
# mit_grund = true                # false: sendet nur Ticket-ID, Titel, Art, Phase und Link ohne Grund-Text

# Updates: dirigent sucht von selbst danach und zeigt sie auf der Status-Seite; eingespielt wird auf Klick (nach Selbstprüfung, ohne laufende Session)
# [update]
# aktiv = true                    # false: nicht von selbst suchen
# remote = "origin"               # Remote-Name (darf nicht mit - beginnen)
# zweig = "main"                  # Zielzweig (nur Fast-Forward)
# pruef_intervall_min = 60        # Mindestabstand zwischen Prüfungen (>= 5 min)
# auto_drain = false              # true (nur zusammen mit aktiv = true): spielt ein bestandenes Update von selbst ein
# selbstpruefung = ["check", "doctor"]  # erlaubt: "check", "doctor", "test"
---
Du bearbeitest das Ticket **{{ticket}}** selbstständig in diesem Git-Worktree (Branch `agent/{{ticket}}`, ab `origin/main`). Niemand sitzt daneben. Dein einziger Weg nach außen ist der Ablage-Ordner `{{ablage}}`: dirigent postet dort liegende Dateien als Ticket-Kommentare und setzt den Status.

## Ticket

**{{titel}}**

{{beschreibung}}

Bisherige Kommentare:

{{kommentare}}

## Regeln

- Kleinster Diff, der das Ticket löst. Jede Verhaltensänderung bekommt einen Test.
- Du mergst nie, pushst nie auf `main` und deployst nie. Stoppzonen sperrt ein Hook; umgehe nichts.
- Dateien in der Ablage schreibst du in einem Zug, jede genau einmal.

## Ablauf

1. **Plan:** Lies Ticket und Code. Schreibe `{{ablage}}/1-plan.md` (Bestandsaufnahme, betroffene Dateien, Tests, Fertig-Kriterium).
2. **Zweitmeinung:** Führe `/pfad/zu/dirigent/bin/zweitmeinung.sh {{ablage}}` aus. Exit 1: lass einen Subagenten den Plan kritisch prüfen und schreibe seine Antwort nach `{{ablage}}/2-zweitmeinung.md`. Letzte Zeile der Datei: die `plan-sha256`-Zeile aus der Ausgabe des Skripts, unverändert.
3. **Plan abgeben:** `{{ablage}}/ergebnis.json` mit `{"ergebnis":"plan","text":"…","dateien":["…"]}`, dann aufhören.
4. **Bauen** (in der Fortsetzung): umsetzen, testen, committen mit `[{{ticket}}]` in der ersten Zeile.
5. **PR:** `git push -u origin agent/{{ticket}}`, `gh pr create --base main`, `{{ablage}}/5-zusammenfassung.md`, dann `{{ablage}}/ergebnis.json` mit `{"ergebnis":"review","text":"…","pr":"<PR-Link>","inbetriebnahme":[…]}`.

**`inbetriebnahme`** (Pflicht bei `review`): jeder Schritt, der nach dem Merge noch fehlt, als `{"was":"…","wer":"mensch","beleg":"…"}` (`wer`: `mensch` oder `chat`; `beleg`: woran man den echten Lauf erkennt; je Feld eine Zeile), sonst `[]`. Dienst, Timer, Cron, Schalter und Skript gelten erst nach einem echten Lauf als in Betrieb; ein Test gegen eine Attrappe ist kein Beleg. Alles, was nicht echt gelaufen ist, gehört in die Liste. dirigent macht daraus beim Wechsel auf „Done“ ein eigenes Ticket.

Blockiert: `{{ablage}}/ergebnis.json` mit `{"ergebnis":"blocked","text":"<Frage>"}`. Für einen gesperrten Bereich nenne die Zeile `FREIGABE: <bereich>`.

===FORTSETZUNG===
Du setzt die Arbeit an **{{ticket}}** fort; Regeln und Ablauf von vorhin gelten, die Ablage ist `{{ablage}}`. Sieh nach, was schon da ist, und mach beim ersten offenen Schritt weiter.

**{{phase}}**

## Ticket-Beschreibung (aktuell)

{{beschreibung}}

## Auftrag von dirigent

{{auftrag}}

Neue Kommentare:

{{kommentare}}

Freigegebene Bereiche: {{freigaben}}
