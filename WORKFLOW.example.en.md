---
# dirigent settings (TOML). Save as WORKFLOW.md next to src/ or pass the path: `node src/main.ts <path>`.
# Re-read on each tick; an error stops new starts and shows on the status page.
# Tracker, repo, worktrees, status page port, language and time zone apply from service start (change → restart).
# Setting names are German (the code is); comments explain them.

# Limits
max_parallel = 2          # sessions at once (plan and build phase together)
max_bau = 1               # of these at most this many in the build phase
max_runden = 60           # --max-turns per run, then continue
max_fortsetzungen = 6     # then the ticket is blocked
max_nacharbeit = 3        # rework runs per ticket (red CI, conflict, red staging)
haenger_min = 20          # no events for this long → end session
max_lauf_min = 90         # wall time per run
vorgaenger_max_min = 1440 # wait up to one day for predecessors
staging_max_min = 180     # how long the watch waits for merge or staging
min_frei_gb = 5           # less free disk → no start
min_ram_gb = 8            # less free RAM → no start
port = 8741               # status page on http://127.0.0.1:<port>/ (local only)
# status_hosts = ["tailscale"]  # optional: more addresses for the status page (IP addresses; "tailscale" = address from `tailscale ip -4`)

# Models and repo
modell = "opus"           # plan phase
modell_bau = "sonnet"     # build phase
repo = "/path/to/your/repo"            # git repo with remote origin
basis_zweig = "main"                    # tickets branch off origin/<basis_zweig>, PRs target it
merge = "selbst"                        # who merges a finished PR: "selbst" (you), "dirigent" (after green checks), "github" (auto-merge, safe only with branch protection; also applies when this line is missing); can be changed in the dashboard
# stoppzonen_datei = "ops/stop-zones.toml"  # optional: [regeln] area = "mensch" (value changeable via stoppzonen_stufe) and [bereiche] area = ["path/**"], plus [prueflisten] for the code reviewer, read from origin/<basis_zweig>; without it: only the fixed zones (.env*, .claude/**, .github/**)
# migrations_pfad = "db/migrations/"       # optional: two builds touching files below never run at the same time
worktrees = "/path/to/dirigent-worktrees" # one worktree and one drop folder per ticket
aufbau = "npm ci"                       # dependencies before the build phase (empty = no build setup); with session_benutzer every program in it must also be in that user's PATH (e.g. ~/.local/bin)
# testdb = "…"  testdb_ab = "…"  mcp = '{"mcpServers":{…}}'  effort = "high"  effort_bau = "medium"  (optional)
# testdb = "sh scripts/testdb-start.sh"   # optional: test DB before every build run; the service starts it from origin/<basis_zweig> (never from the worktree), stdout exactly one line export TEST_DATABASE_URL=… (docs/referenz.de.md "Test-Datenbank")
# testdb_schema = 'psql "$TEST_DATABASE_URL" -v ON_ERROR_STOP=1 -f db/schema.sql'  # optional, only with testdb: loads the ticket's schema inside the sandbox (as session_benutzer if set), with TEST_DATABASE_URL; needs the psql client (sudo apt install postgresql-client)
# testdb_ab = "sh scripts/testdb-stop.sh"  # required with testdb: stops the test DB before every new start, on slimming and cleanup (with the state it was started from)

sprache = "en"                  # language of comments and status page: "de" or "en"
zeitzone = "Europe/London"      # IANA name; day boundaries on the status page, timestamps of rescue tags
isolation = "streng"            # session sandbox: system read-only, own HOME, only worktree/notes writable, no Docker; "docker-sperre": only Docker blocked (SECURITY.md)
# isolation_pfade = ["/opt/cache"]  # optional: extra writable folders for "streng" (absolute paths; with session_benutzer only narrow cache and data folders)
# session_benutzer = ""                # optional: sessions as their own Linux user (only with "streng"; create with sudo bin/setup-benutzer.sh <name>; README.md "Costs and risks")
#                                      # Default of dirigent init. Without it the session works with your rights: it can push and merge with your GitHub login and change files
#                                      # that your programs run later. Then use only tickets you wrote yourself, and branch protection.
#                                      # That user has no GitHub access: dirigent pushes and opens the PR. Step 5 below then becomes "Hand in" (commit only;
#                                      # dirigent init writes it that way), the hook blocks git push and gh; freigebbare_workflows does not work with it.
# agent_bereich = "/var/lib/dirigent"  # optional: that user's area (its HOME agent/, code/, export/); both keys: change → restart
# einrichtung = "…"                    # optional, only with session_benutzer: command that installs further tools (dirigent brings Node and pnpm) permanently into that user's ~/.local; every
#                                      # program needs a link in ~/.local/bin, lasting caches a folder of their own in isolation_pfade. Complete example (Go): docs/referenz.de.md "Weitere Werkzeuge".
#                                      # Name sources exactly (URL with checksum or package with version); run or read nothing that sessions can write
#                                      # (~/.claude, ~/.claude.json, ~/.cache, ~/.npm, ~/.local/share/pnpm, ~/.codex, ~/.gemini, isolation_pfade).
#                                      # Runs only via `dirigent einrichtung` (stop the service first) or `dirigent installieren`; again after every change, no session starts before that
# pruefung = "npm test"                # optional, only with session_benutzer: your project's check command before every handover (before push and PR), in the sandbox as that user. Replaces your
#                                      # repo's push hooks, which do not run when dirigent pushes. If it fails, the ticket goes back to the session (counts against max_nacharbeit). docs/referenz.de.md "Prüfung vor der Übernahme".
#                                      # pruefung_min = 15: time limit in minutes (1 to 60); starts and evaluations of other tickets wait that long
freigabe_logins = ["your-login"] # tracker logins whose comments count as approval
# freigebbare_workflows = ["security-scan.yml"]  # optional: "APPROVAL: merge-deploy" lets the session run `gh workflow run <file>` for these only

[tracker]
bot_logins = ["dirigent"]
typ = "youtrack"                # "youtrack" (token in the environment as YOUTRACK_TOKEN) or "github" (block below)
url = "https://your-name.youtrack.cloud"
projekt = "PROJ"                # prefix of ticket IDs (PROJ-12)
feld_agent = "Agent"            # project field that marks tickets for dirigent
wert_plan = "plan"              # stops after the plan for approval
wert_auto = "auto"              # runs through without approval
link_reihenfolge = "Depend"     # link type "depends on": predecessors must be done
status_feld = "State"
bereit = "Ready"
laeuft = "In Progress"
review = "In Review"
blockiert = "Blocked"
fertig = "Done"
abgebrochen = "Canceled"
# offen = "Backlog"             # optional: state in which dirigent creates the ticket for the steps still to go live (docs/referenz.de.md „Offene Inbetriebnahme“)
phase_feld = "Phase"            # optional: enum field mirroring each ticket's phase (created by bin/setup-youtrack.sh; "" = off)
# >>> GitHub Issues instead of YouTrack: this block instead of [tracker] above (`dirigent init` with tracker = github puts it in).
# Also needed: freigabe_logins = ["dashboard"] (approvals only in the dashboard), isolation = "streng", session_benutzer = "dirigent-agent".
# [tracker]
# typ = "github"                  # issues of the target repo; access through the service's gh login, no token in the environment
# repo = "owner/name"             # GitHub repo (as origin)
# bot_logins = ["dirigent"]       # fixed for github
# bereit = "Ready"                # state names in the local log and the dashboard
# laeuft = "In Progress"
# review = "In Review"
# blockiert = "Blocked"
# fertig = "Done"                 # closes the issue
# abgebrochen = "Canceled"
# <<< End GitHub Issues

[zweitmeinung]
# Reviewer chain for bin/zweitmeinung.sh: codex (Codex CLI), agy (Antigravity CLI, needs modell), claude (Claude Code), lokal (OpenAI-compatible HTTP endpoint).
# No reviewer may use the plan model. Empty list: the session reviews with a subagent (prompt below).
pruefer = [{ name = "codex" }]
# Example with Claude, effort and a local endpoint:
# pruefer = [
#   { name = "claude", modell = "sonnet" },
#   { name = "codex", effort = "medium" },
#   { name = "lokal", url = "http://127.0.0.1:11434/v1", modell = "qwen3-coder", effort = "low" },
# ]

# Optional role configuration (defaults to Claude with modell/effort above for planner & builder). Builder stays Claude Code in v0.3.
# [rollen.planer]
# anbieter = "claude"           # claude | codex | lokal
# modell = "opus"               # optional for codex; required for claude/lokal
# effort = "high"               # claude: low|medium|high|max; codex: low|medium|high|xhigh|max; lokal: low|medium|high
# url = "http://127.0.0.1:11434/v1" # only for anbieter = "lokal"
# api_key_env = "LOKAL_API_KEY"     # optional env var name for Bearer auth (HTTPS required for non-loopback URLs)
#
# [rollen.bauer]
# modell = "sonnet"             # anbieter is always claude in v0.3
# effort = "medium"
#
# [rollen.pruefer]               # optional: code reviewer on the PR, last check before the merge (after green CI); needs merge = "dirigent" or "selbst". docs/referenz.de.md „Code-Prüfer am PR“ (German)
# anbieter = "codex"            # claude (a different model than the builder) | codex | agy | lokal
# modell = "gpt-5"
# effort = "medium"

# [stoppzonen]                  # optional, instead of stoppzonen_datei and only with session_benutzer: your own protected areas, name = ["pattern"]; changes there need your approval
# database = ["db/**", "**/*.sql"]

[staging]
aktiv = false                   # false: done with the merge (no deploy). true: done only when the deploy is green; then exactly one of the two lines
# workflow = "deploy.yml"       # GitHub Actions: a green run of this workflow on the base branch counts as deployed
# umgebung = "Production"       # Vercel and others that create GitHub deployments themselves: name of the GitHub environment (Preview only counts if you want Preview as the target)

# Optional proactive Claude limit brake using measured rate_limit_event data (defaults apply even when omitted)
# [limit]
# aktiv = true
# drossel_ab = 0.80               # utilization (0..1) that caps concurrent Claude sessions to drossel_parallel
# drossel_parallel = 1
# stopp_ab = 0.92                 # headroom reserve: hold new Claude starts above this threshold (> drossel_ab)
# warnung_bremst = true           # status = "allowed_warning" throttles even without numeric utilization
# verfall_min = 60                # expiry fallback when the CLI does not provide resetsAt

# Optional notifications for Blocked issues (treat webhook_url as secret; never exposed in /stand.json)
# [benachrichtigung]
# webhook_url = "https://ntfy.example.com/dirigent"  # https:// required outside localhost
# webhook_format = "json"         # json | ntfy | slack | discord
# webhook_token_env = "DIRIGENT_WEBHOOK_TOKEN"       # optional: env var for Bearer auth (stripped from sessions)
# desktop = false                 # true: host notify-send (leave false if using the tray icon)
# mit_grund = true                # false: send ticket ID, title, type, phase and link without reason text

# Updates: dirigent looks for them on its own and shows them on the status page; they are applied on click (after a self-check, with no session running)
# [update]
# aktiv = true                    # false: do not look on its own
# remote = "origin"               # remote name (must not start with -)
# zweig = "main"                  # target branch (fast-forward only)
# pruef_intervall_min = 60        # minimum check interval in minutes (>= 5)
# auto_drain = false              # true (only together with aktiv = true): applies a passed update on its own
# selbstpruefung = ["check", "doctor"]  # allowed: "check", "doctor", "test"
---
You work on ticket **{{ticket}}** on your own in this git worktree (branch `agent/{{ticket}}`, from `origin/main`). Nobody is watching. Your only way out is the drop folder `{{ablage}}`: dirigent posts files from there as ticket comments and sets the status.

## Ticket

**{{titel}}**

{{beschreibung}}

Comments so far:

{{kommentare}}

## Rules

- Smallest diff that solves the ticket. Every behaviour change gets a test.
- Never merge, never push to `main`, never deploy. A hook locks stop zones; do not work around it.
- Write each file in the drop folder in one go, exactly once.

## Steps

1. **Plan:** read ticket and code. Write `{{ablage}}/1-plan.md` (findings, files to change, tests, done criterion).
2. **Second opinion:** run `/path/to/dirigent/bin/zweitmeinung.sh {{ablage}}`. Exit 1: have a subagent review the plan critically and write its answer to `{{ablage}}/2-zweitmeinung.md`. Last line of the file: the `plan-sha256` line from the script's output, unchanged.
3. **Hand in the plan:** `{{ablage}}/ergebnis.json` with `{"ergebnis":"plan","text":"…","dateien":["…"]}`, then stop.
4. **Build** (in the continuation): implement, test, commit with `[{{ticket}}]` in the first line.
5. **PR:** `git push -u origin agent/{{ticket}}`, `gh pr create --base main`, `{{ablage}}/5-zusammenfassung.md`, then `{{ablage}}/ergebnis.json` with `{"ergebnis":"review","text":"…","pr":"<PR link>","inbetriebnahme":[…]}`.

**`inbetriebnahme`** (going live, required with `review`): every step still missing after the merge as `{"was":"…","wer":"mensch","beleg":"…"}` (`was`: the step; `wer`: `mensch` for a human or `chat`; `beleg`: how to recognise the real run; one line per field), otherwise `[]`. A service, timer, cron job, switch or script counts as in operation only after a real run; a test against a mock is no proof. Everything that has not really run belongs in the list. When the ticket goes to “Done”, dirigent turns the list into a ticket of its own.

Blocked: `{{ablage}}/ergebnis.json` with `{"ergebnis":"blocked","text":"<question>"}`. For a locked area name the line `APPROVAL: <area>`.

===FORTSETZUNG===
You continue the work on **{{ticket}}**; rules and steps from before apply, the drop folder is `{{ablage}}`. Check what is already there and continue at the first open step.

**{{phase}}**

## Ticket description (current)

{{beschreibung}}

## Task from dirigent

{{auftrag}}

New comments:

{{kommentare}}

Approved areas: {{freigaben}}
