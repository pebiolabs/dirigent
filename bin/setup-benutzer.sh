#!/usr/bin/env bash
# Richtet den eigenen Linux-Benutzer für die Sessions ein (WORKFLOW.md: session_benutzer, docs/referenz.de.md „Session-Benutzer von Hand einrichten“).
#   sudo bin/setup-benutzer.sh <name> [--bereich /var/lib/dirigent] [--dienst <benutzer>] [--weg] [--trocken] [--gefuehrt] [--sprache de|en]
# Als root, aus dem Konto des Dienstes mit sudo gestartet (Dienst = $SUDO_USER, sonst --dienst). Idempotent: zeigt vor jeder
# Änderung, was passiert, und überspringt Erledigtes. --trocken zeigt nur (geht auch ohne root). --weg entfernt Benutzer,
# sudoers-Regel und Linger wieder; der Bereich (code/, export/) bleibt. --gefuehrt (Aufruf aus `dirigent installieren`): statt der
# Schlussliste nur eine Ergebniszeile. --sprache: Sprache der Meldungen (Vorgabe de; als Option, weil sudo die Umgebung verwirft).
# Legt an: Benutzer <name> (HOME <bereich>/agent, Shell /bin/bash, Passwort gesperrt, ohne sudo/docker/adm), <bereich>, code/, export/,
# spiegel.git (Dienst, 0755), agent/ und agent/worktrees (<name>, 0700), git-Identität von <name> (<name>@dirigent.invalid), Linger, /etc/sudoers.d/dirigent-<name>: der Dienst darf Befehle NUR als
# <name> starten, ohne Passwort. Niemand bekommt root-Rechte.
# Zustandsdatensatz /var/lib/dirigent-setup/<name> (root, 0600): vor useradd geschrieben, danach mit UID bestätigt. Mit ihm (oder
# der sudoers-Regel älterer Installationen) setzt ein erneuter Lauf nach Teilabbruch fort und --weg entfernt den Benutzer.
set -euo pipefail

# Meldung je Sprache: t "deutsch" "english". SPRACHE setzt --sprache (Vorgabe de, auch beim Laden mit source in den Tests).
SPRACHE=de
t() { if [ "$SPRACHE" = en ]; then printf '%s' "$2"; else printf '%s' "$1"; fi; }

# Benannte ACL-Einträge (user:<id>:, group:<id>:) am Ordner $1 mit effektivem r oder x (nach der Maske, getfacl -e); je Zeile
# „stopp <text>“ oder „hinweis <text>“. default:-Einträge wirken nicht am Ordner selbst, werden aber vererbt: nur Hinweis.
acl_funde() {
  local d="$1" q acl z eff re='^(default:)?(user|group):([^:]+):([rwx-]{3})([[:space:]]+#effective:([rwx-]{3}))?'
  q="$(printf %q "$d")"
  if ! command -v getfacl >/dev/null 2>&1; then
    z="$(ls -ld -- "$d")"
    [ "${z:10:1}" != + ] || echo "stopp $d $(t "hat eine ACL, getfacl zum Prüfen fehlt" "has an ACL, getfacl to check it is missing"): sudo apt install acl"
    return 0
  fi
  acl="$(getfacl -n -c -e -p -- "$d" 2>&1)" || { echo "stopp $(t "ACL von $d nicht lesbar" "ACL of $d not readable"): ${acl//$'\n'/ }"; return 0; }
  while IFS= read -r z; do
    [[ "$z" =~ $re ]] || continue
    eff="${BASH_REMATCH[6]:-${BASH_REMATCH[4]}}"
    [[ "$eff" == *[rx]* ]] || continue
    if [ -n "${BASH_REMATCH[1]}" ]; then echo "hinweis $(t "vererbte ACL" "inherited ACL") ${z%%[[:space:]]*} $(t "an" "on") $d ($(t "gilt für neue Einträge darin" "applies to new entries in it")): setfacl -x d:${BASH_REMATCH[2]:0:1}:${BASH_REMATCH[3]} $q"
    else echo "stopp setfacl -x ${BASH_REMATCH[2]:0:1}:${BASH_REMATCH[3]} $q  (${z%%[[:space:]]*}, $(t "wirksam" "effective") $eff)"; fi
  done <<< "$acl"
}
# Erster vorhandener Vorfahre von $1, der ein Symlink ist, nicht root gehört oder für andere beschreibbar ist; leer, wenn alle passen.
# Sonst könnte jemand (auch A) einen Vorfahren nach der Prüfung tauschen. /var/lib erfüllt das.
unsicherer_vorfahre() {
  local p; p="$(dirname -- "$1")"
  while :; do
    if [ -e "$p" ] || [ -L "$p" ]; then
      { [ ! -L "$p" ] && [ "$(stat -c '%u' -- "$p")" = 0 ] && [ $(( 0$(stat -c '%a' -- "$p") & 022 )) -eq 0 ]; } || { echo "$p"; return 0; }
    fi
    [ "$p" = / ] && return 0; p="$(dirname -- "$p")"
  done
}
# $1 ist kein Symlink, gehört der UID $2, hat keines der Rechte-Bits aus Maske $3 und keine ACL (kein + bei ls -ld).
sicher_besessen() {
  local z
  { [ ! -L "$1" ] && [ -e "$1" ] && [ "$(stat -c '%u' -- "$1")" = "$2" ] && [ $(( 0$(stat -c '%a' -- "$1") & $3 )) -eq 0 ]; } || return 1
  z="$(ls -ld -- "$1")"; [ "${z:10:1}" != + ]
}
# Zustandsdatensatz: Nachweis, dass dieses Skript den Benutzer angelegt hat. Liegt in /var/lib/dirigent-setup/<name>, außerhalb jedes
# Ordners, den Dienst oder A beschreiben können. Geschrieben VOR useradd („angelegt-wird“), danach mit UID bestätigt („angelegt“).
zustand_text() { printf 'status=%s\nname=%s\ndienst=%s\nhome=%s\nbereich=%s\n' "$1" "$2" "$3" "$4" "$5"; [ -z "${6:-}" ] || printf 'uid=%s\n' "$6"; }
zustand_schreiben() { local neu; neu="$(umask 077; mktemp "$(dirname -- "$1")/.neu-XXXXXX")"; printf '%s\n' "$2" > "$neu"; chmod 0600 -- "$neu"; mv -fT -- "$neu" "$1"; }
# zustand_pruefen <datei> <besitzer-uid> <name> <dienst> <home> <bereich> <uid von name>; Grund auf stdout.
#   0: passt (Ordner und Datei sicher und dem Besitzer, Status „angelegt“, alle Felder samt UID gleich)
#   2: Status „angelegt-wird“ mit denselben Feldern (Abbruch zwischen useradd und Bestätigung: nicht entscheidbar)
#   1: fehlt, unsicher (Symlink, Besitzer, Modus, ACL) oder passt nicht
zustand_pruefen() {
  local d="$1" inhalt
  [ -e "$d" ] || [ -L "$d" ] || { t "kein Zustandsdatensatz $d" "no state record $d"; echo; return 1; }
  { sicher_besessen "$(dirname -- "$d")" "$2" 077 && [ -f "$d" ] && sicher_besessen "$d" "$2" 077; } \
    || { t "Zustandsdatensatz $d unsicher (Symlink, Besitzer, Modus oder ACL)" "state record $d unsafe (symlink, owner, mode or ACL)"; echo; return 1; }
  inhalt="$(cat -- "$d")"
  [ -n "$7" ] && [ "$inhalt" = "$(zustand_text angelegt "$3" "$4" "$5" "$6" "$7")" ] && return 0
  [ "$inhalt" = "$(zustand_text angelegt-wird "$3" "$4" "$5" "$6")" ] && { t "Zustandsdatensatz $d steht auf angelegt-wird" "state record $d is at angelegt-wird"; echo; return 2; }
  t "Zustandsdatensatz $d passt nicht (Name, Dienst, HOME, Bereich oder UID)" "state record $d does not match (name, service, HOME, area or UID)"; echo; return 1
}
# Mit source geladen (Tests): nur die Funktionen.
(return 0 2>/dev/null) && return 0

A='' BEREICH=/var/lib/dirigent DIENST="${SUDO_USER:-}" WEG=0 TROCKEN=0 GEFUEHRT=0
while [ $# -gt 0 ]; do
  case "$1" in
    --bereich) BEREICH="${2:?--bereich braucht einen Pfad / needs a path}"; shift 2 ;;
    --dienst) DIENST="${2:?--dienst braucht einen Benutzernamen / needs a user name}"; shift 2 ;;
    --sprache) SPRACHE="${2:?--sprache de|en}"; [ "$SPRACHE" = de ] || [ "$SPRACHE" = en ] || { echo "--sprache: de|en" >&2; exit 2; }; shift 2 ;;
    --weg) WEG=1; shift ;;
    --trocken) TROCKEN=1; shift ;;
    --gefuehrt) GEFUEHRT=1; shift ;;
    -*) echo "$(t "unbekannte Option" "unknown option"): $1" >&2; exit 2 ;;
    *) [ -z "$A" ] || { t "nur ein Name erlaubt" "only one name allowed" >&2; echo >&2; exit 2; }; A="$1"; shift ;;
  esac
done
nein() { echo "✗ $*" >&2; exit 1; }
[ -n "$A" ] || nein "$(t "Aufruf" "Usage"): sudo bin/setup-benutzer.sh <name> [--bereich <pfad>] [--dienst <benutzer>] [--weg] [--trocken] [--gefuehrt] [--sprache de|en]"
if [ "$(id -u)" != 0 ]; then
  [ "$TROCKEN" = 1 ] || nein "$(t "bitte mit sudo ausführen (oder --trocken zum Anzeigen)" "please run with sudo (or --trocken to only show)")"
  DIENST="${DIENST:-$(id -un)}"
fi
[ -n "$DIENST" ] && [ "$DIENST" != root ] || nein "$(t "Dienst-Benutzer unbekannt: mit sudo aus seinem Konto starten oder --dienst <benutzer> angeben" "service user unknown: start with sudo from its account or pass --dienst <user>")"
id -u -- "$DIENST" >/dev/null 2>&1 || nein "$(t "Dienst-Benutzer $DIENST gibt es nicht" "service user $DIENST does not exist")"
# Dieselben Regeln wie die Konfig-Prüfung (src/config.ts).
[[ "$A" =~ ^[a-z_][a-z0-9_-]{0,31}$ ]] || nein "$(t "ungültiger Name: $A (klein, a-z 0-9 _ -, höchstens 32 Zeichen)" "invalid name: $A (lower case, a-z 0-9 _ -, at most 32 characters)")"
case "$A" in root|all|"$DIENST") nein "$(t "session_benutzer darf nicht $A sein (eigener Benutzer nur für die Sessions)" "session_benutzer must not be $A (a user of its own, only for the sessions)")" ;; esac
[[ "$BEREICH" = /* && "$BEREICH" != / && "$BEREICH" != */ && "$BEREICH" != *//* && "/$BEREICH/" != */../* && "/$BEREICH/" != */./* ]] \
  || nein "$(t "--bereich muss absolut sein, ohne . und .. und ohne / am Ende" "--bereich must be absolute, without . and .. and without a trailing /"): $BEREICH"
[ "$(realpath -m -- "$BEREICH")" = "$BEREICH" ] || nein "$BEREICH $(t "führt über einen Symlink" "goes through a symlink") ($(realpath -m -- "$BEREICH"))"
# Jeder schon vorhandene Elternordner muss root gehören und nur für root beschreibbar sein; sonst könnte jemand (auch A) einen
# Vorfahren nach dieser Prüfung tauschen und root fremde Ordner umeignen lassen.
p="$(unsicherer_vorfahre "$BEREICH")"
[ -z "$p" ] || nein "$p $(t "(Elternordner von $BEREICH) muss root gehören und darf nur für root beschreibbar sein; anderen --bereich wählen" "(parent folder of $BEREICH) must belong to root and be writable only by root; choose another --bereich")"
HOME_DIENST="$(getent passwd "$DIENST" | cut -d: -f6)"
case "$BEREICH/" in "$HOME_DIENST"/*) nein "$(t "$BEREICH liegt im HOME von $DIENST" "$BEREICH is inside the HOME of $DIENST")" ;; esac
case "$HOME_DIENST/" in "$BEREICH"/*) nein "$(t "das HOME von $DIENST liegt in $BEREICH" "the HOME of $DIENST is inside $BEREICH")" ;; esac
REGEL="/etc/sudoers.d/dirigent-$A"
KOPF="# dirigent (bin/setup-benutzer.sh): $DIENST startet Befehle nur als $A."
# Eine Regel zählt nur als unsere, wenn sie eine echte Datei von root mit 0440 und unserer Kopfzeile ist (kein Symlink).
# ponytail: ohne root (nur --trocken) ist die Regel unlesbar; dann zählen Eigentümer und Modus.
regel_ist_unsere() { [ -f "$REGEL" ] && [ ! -L "$REGEL" ] && [ "$(id -u)" != 0 ] && [ "$(stat -c '%U %a' -- "$REGEL")" = "root 440" ] && return 0
  [ -f "$REGEL" ] && [ ! -L "$REGEL" ] && [ "$(stat -c '%U %a' -- "$REGEL")" = "root 440" ] && [ "$(head -n1 -- "$REGEL")" = "$KOPF" ]; }
ZUSTAND_DIR=/var/lib/dirigent-setup
ZUSTAND="$ZUSTAND_DIR/$A"
# Nachweis für einen vorhandenen Benutzer $A, dass dieses Skript ihn angelegt hat: passender Zustandsdatensatz (mit UID) oder, für
# Installationen von vor dem Datensatz, unsere sudoers-Regel. Nie anhand des HOME allein. $1: was ohne Nachweis gemeldet wird.
nachweis() {
  local g r=0
  # ponytail: ohne root (nur --trocken) sind Datensatz und Regel nicht lesbar; dann nur ein Hinweis.
  if [ "$(id -u)" != 0 ]; then echo "⚠ $(t "Nachweis für $A (Zustandsdatensatz $ZUSTAND oder sudoers-Regel) nur als root prüfbar" "proof for $A (state record $ZUSTAND or sudoers rule) can only be checked as root")"; return 0; fi
  g="$(zustand_pruefen "$ZUSTAND" 0 "$A" "$DIENST" "$BEREICH/agent" "$BEREICH" "$(id -u -- "$A")")" || r=$?
  [ "$r" = 0 ] && return 0
  # Abbruch zwischen useradd und Bestätigung: ob $A von hier stammt, ist nicht entscheidbar. Keine Übernahme, Anleitung.
  [ "$r" = 2 ] && nein "$(t "$A existiert, aber $g (Abbruch direkt nach useradd?); nicht übernommen. Prüfen: getent passwd $A (HOME $BEREICH/agent, eben angelegt?). Stammt $A von diesem Abbruch: sudo userdel -r $A, dann erneut ausführen; sonst anderen Namen wählen" \
    "$A exists, but $g (aborted right after useradd?); not taken over. Check: getent passwd $A (HOME $BEREICH/agent, just created?). If $A comes from that abort: sudo userdel -r $A, then run again; otherwise choose another name")"
  regel_ist_unsere && return 0
  nein "$1 ($g; $(t "keine sudoers-Regel dieses Skripts" "no sudoers rule of this script") $REGEL)"
}

# Zeigt jede Änderung vor dem Ausführen; bei --trocken nur das.
schritt() { local was="$1"; shift; echo "→ $was: $*"; [ "$TROCKEN" = 1 ] || "$@"; }
erledigt() { echo "✓ $*"; }
# Befund, der die Einrichtung verbietet: abbrechen; --trocken meldet nur.
stopp() { if [ "$TROCKEN" = 1 ]; then echo "⚠ $* ($(t "ohne --trocken Abbruch" "aborts without --trocken"))"; else nein "$*"; fi; }
[ "$TROCKEN" = 1 ] && t "(Trockenlauf: nichts wird geändert)" "(dry run: nothing is changed)" && echo

if [ "$WEG" = 1 ]; then
  if id -u -- "$A" >/dev/null 2>&1; then
    # Nur einen Benutzer entfernen, den dieses Skript angelegt haben kann (HOME im Bereich).
    [ "$(getent passwd "$A" | cut -d: -f6)" = "$BEREICH/agent" ] || nein "$(t "$A hat nicht das HOME $BEREICH/agent; nichts entfernt (--bereich prüfen)" "$A does not have the HOME $BEREICH/agent; nothing removed (check --bereich)")"
    # Nachweis, dass dieses Skript $A eingerichtet hat (Zustandsdatensatz oder sudoers-Regel, beide nur von root anlegbar); beides
    # wird erst danach entfernt, der Datensatz zuletzt. So entfernt --weg auch einen Benutzer nach Teilabbruch vor der sudoers-Regel.
    nachweis "$(t "$A nicht von hier eingerichtet, nichts entfernt" "$A not set up from here, nothing removed")"
    UID_A="$(id -u -- "$A")"
    # Erst die Sessions von A beenden (seine Scopes), dann seine übrigen Prozesse; sonst scheitert userdel.
    if [ -S "/run/user/$UID_A/bus" ]; then
      schritt "$(t "Scopes von $A stoppen" "stop the scopes of $A")" runuser -u "$A" -- env XDG_RUNTIME_DIR="/run/user/$UID_A" systemctl --user stop 'dirigent-*.scope' || true
    fi
    if [ -e "/var/lib/systemd/linger/$A" ]; then schritt "$(t "Linger aus" "linger off")" loginctl disable-linger "$A"; else erledigt "$(t "Linger für $A ist aus" "linger for $A is off")"; fi
    schritt "$(t "Prozesse von $A beenden" "end the processes of $A")" loginctl terminate-user "$A" || true
    # terminate-user kehrt zurück, bevor user@<uid>.service beendet ist; userdel scheitert sonst an „currently used by process“.
    # Bis 15 s warten, danach übrige Prozesse von A hart beenden (pkill wirkt nur auf A).
    if [ "$TROCKEN" != 1 ]; then
      for _ in $(seq 30); do pgrep -u "$UID_A" > /dev/null || break; sleep 0.5; done
      if pgrep -u "$UID_A" > /dev/null; then schritt "$(t "übrige Prozesse von $A beenden" "end the remaining processes of $A")" pkill -KILL -u "$UID_A" || true; sleep 1; fi
    fi
    schritt "$(t "Benutzer $A samt HOME $BEREICH/agent löschen" "delete user $A including HOME $BEREICH/agent")" userdel -r "$A"
  else erledigt "$(t "Benutzer $A gibt es nicht" "user $A does not exist")"; fi
  if regel_ist_unsere; then schritt "$(t "sudoers-Regel entfernen" "remove sudoers rule")" rm -f -- "$REGEL"
  elif [ -e "$REGEL" ] || [ -L "$REGEL" ]; then echo "⚠ $REGEL $(t "ist nicht von diesem Skript (Eigentümer, Modus oder Inhalt); nicht entfernt" "is not from this script (owner, mode or content); not removed")"
  else erledigt "$(t "keine sudoers-Regel" "no sudoers rule") $REGEL"; fi
  # ponytail: ohne root (nur --trocken) ist $ZUSTAND_DIR nicht lesbar, -e also falsch; dann keine Zeile.
  if [ -e "$ZUSTAND" ] || [ -L "$ZUSTAND" ]; then
    if sicher_besessen "$ZUSTAND_DIR" 0 077; then schritt "$(t "Zustandsdatensatz entfernen" "remove state record")" rm -f -- "$ZUSTAND"
    else echo "⚠ $ZUSTAND_DIR $(t "ist kein Ordner von root mit 0700 ohne ACL; $ZUSTAND nicht entfernt" "is not a folder of root with 0700 without ACL; $ZUSTAND not removed")"; fi
  fi
  t "Bereich $BEREICH (code/, export/) bleibt. Nicht mehr gebraucht: sudo rm -rf -- $BEREICH" "Area $BEREICH (code/, export/) stays. No longer needed: sudo rm -rf -- $BEREICH"; echo
  t "In WORKFLOW.md session_benutzer/agent_bereich entfernen, dann dirigent neu starten." "Remove session_benutzer/agent_bereich from WORKFLOW.md, then restart dirigent."; echo
  exit 0
fi

# runuser braucht das Skript für worktrees und die Zugriffsprüfung als A: vor jeder Änderung da sein.
command -v runuser >/dev/null 2>&1 || nein "$(t "runuser fehlt (Paket util-linux)" "runuser missing (package util-linux)")"
# Durchquerbares HOME des Dienstes: A könnte darin alles öffnen, was für andere lesbar ist (Tokens, SSH-Schlüssel, Browser-Profil).
# Darum vor jeder Änderung abbrechen; --trocken meldet nur.
if [ -n "$HOME_DIENST" ] && [ -d "$HOME_DIENST" ] && [ $(( 0$(stat -c '%a' -- "$HOME_DIENST") & 5 )) -ne 0 ]; then
  stopp "$(t "$HOME_DIENST ist für andere lesbar oder durchquerbar (Modus $(stat -c '%a' -- "$HOME_DIENST")); zuerst: chmod 0750 $HOME_DIENST" "$HOME_DIENST is readable or traversable by others (mode $(stat -c '%a' -- "$HOME_DIENST")); first: chmod 0750 $HOME_DIENST")"
fi
# ACL am HOME: ein benannter Eintrag (etwa für eine noch freie UID, die useradd gleich vergibt) öffnet es trotz Modus 0750.
if [ -n "$HOME_DIENST" ] && [ -d "$HOME_DIENST" ]; then
  FUNDE="$(acl_funde "$HOME_DIENST")"
  sed -n 's/^hinweis /⚠ /p' <<< "$FUNDE"
  S="$(sed -n 's/^stopp /  /p' <<< "$FUNDE")"
  [ -z "$S" ] || stopp "$(t "ACL am HOME $HOME_DIENST lässt andere hinein oder ist nicht prüfbar; zuerst:" "ACL on HOME $HOME_DIENST lets others in or cannot be checked; first:")"$'\n'"$S"$'\n'
fi
GRUPPE_DIENST="$(id -gn -- "$DIENST")"
if id -u -- "$A" >/dev/null 2>&1; then
  HOME_A="$(getent passwd "$A" | cut -d: -f6)"
  [ "$HOME_A" = "$BEREICH/agent" ] || nein "$(t "Benutzer $A gibt es schon mit HOME $HOME_A (erwartet $BEREICH/agent); anderen Namen wählen oder --bereich passend setzen" "user $A already exists with HOME $HOME_A (expected $BEREICH/agent); choose another name or set --bereich accordingly")"
  # Wiederaufnahme nach Teilabbruch nur mit Nachweis (Zustandsdatensatz oder sudoers-Regel), nie anhand des HOME allein.
  nachweis "$(t "Benutzer $A gibt es schon, aber nicht von diesem Skript angelegt; anderen Namen wählen" "user $A already exists, but was not created by this script; choose another name")"
  erledigt "$(t "Benutzer $A existiert (HOME $HOME_A)" "user $A exists (HOME $HOME_A)")"
fi
# spiegel.git: Spiegel des Basis-Zweigs, aus dem A klont (A hat keinen GitHub-Zugang); der Dienst füllt ihn (git init --bare beim ersten Start).
for d in "$BEREICH" "$BEREICH/code" "$BEREICH/export" "$BEREICH/spiegel.git"; do
  [ -L "$d" ] && nein "$d $(t "ist ein Symlink; bitte prüfen und entfernen" "is a symlink; please check and remove it")"
  # Eine ACL könnte A trotz 0755 Schreibrecht geben (etwa auf die config des Spiegels, die git des Dienstes liest): nie übernehmen.
  if [ -d "$d" ] && z="$(ls -ld -- "$d")" && [ "${z:10:1}" = + ]; then stopp "$d $(t "hat eine ACL (könnte dem Session-Benutzer Schreibrecht geben); zuerst" "has an ACL (could give the session user write access); first"): setfacl -b $(printf %q "$d")"; fi
  if [ -d "$d" ] && [ "$(stat -c '%U %a' -- "$d")" = "$DIENST 755" ]; then erledigt "$d ($DIENST, 0755)"
  else schritt "$(t "Ordner $d anlegen" "create folder $d") ($DIENST, 0755)" install -d -o "$DIENST" -g "$GRUPPE_DIENST" -m 0755 -- "$d"; fi
done
if ! id -u -- "$A" >/dev/null 2>&1; then
  # Zustandsdatensatz VOR useradd, danach mit UID bestätigt: stirbt das Skript dazwischen, erkennt der nächste Lauf den unklaren
  # Zwischenstand („angelegt-wird“) und bricht mit Anleitung ab. Ein alter Datensatz ohne Benutzer wird überschrieben.
  p="$(unsicherer_vorfahre "$ZUSTAND_DIR")"
  [ -z "$p" ] || nein "$p $(t "(Elternordner von $ZUSTAND_DIR) muss root gehören und darf nur für root beschreibbar sein" "(parent folder of $ZUSTAND_DIR) must belong to root and be writable only by root")"
  if [ -e "$ZUSTAND_DIR" ] || [ -L "$ZUSTAND_DIR" ]; then
    { [ -d "$ZUSTAND_DIR" ] && sicher_besessen "$ZUSTAND_DIR" 0 077; } || nein "$ZUSTAND_DIR $(t "muss ein Ordner von root mit 0700 ohne ACL sein (kein Symlink); bitte prüfen" "must be a folder of root with 0700 without ACL (no symlink); please check")"
  else schritt "$(t "Ordner $ZUSTAND_DIR anlegen" "create folder $ZUSTAND_DIR") (root, 0700)" install -d -o root -g root -m 0700 -- "$ZUSTAND_DIR"; fi
  echo "→ $(t "Zustandsdatensatz $ZUSTAND (root, 0600): angelegt-wird (Name, Dienst, HOME, Bereich)" "state record $ZUSTAND (root, 0600): angelegt-wird (name, service, HOME, area)")"
  [ "$TROCKEN" = 1 ] || zustand_schreiben "$ZUSTAND" "$(zustand_text angelegt-wird "$A" "$DIENST" "$BEREICH/agent" "$BEREICH")"
  schritt "$(t "Benutzer $A anlegen (HOME $BEREICH/agent, Shell /bin/bash, keine Zusatzgruppen)" "create user $A (HOME $BEREICH/agent, shell /bin/bash, no extra groups)")" useradd --user-group --home-dir "$BEREICH/agent" --create-home --shell /bin/bash -- "$A"
  echo "→ $(t "Zustandsdatensatz $ZUSTAND: angelegt, mit UID von $A bestätigt" "state record $ZUSTAND: angelegt, confirmed with the UID of $A")"
  [ "$TROCKEN" = 1 ] || zustand_schreiben "$ZUSTAND" "$(zustand_text angelegt "$A" "$DIENST" "$BEREICH/agent" "$BEREICH" "$(id -u -- "$A")")"
fi
# Auch nach dem Anlegen prüfen (useradd kann über /etc/default/useradd Gruppen vergeben): keine Admin- oder Docker-Rechte.
if id -u -- "$A" >/dev/null 2>&1; then
  for g in sudo wheel docker adm; do
    # Ohne Pipe: grep -q in einer Pipe unter pipefail kann den Treffer verlieren (SIGPIPE beim Schreiber, SC2337).
    grep -qx "$g" <<< "$(id -nG -- "$A" | tr ' ' '\n')" && nein "$(t "$A ist in der Gruppe $g; bitte entfernen (gpasswd -d $A $g) und erneut ausführen" "$A is in the group $g; please remove it (gpasswd -d $A $g) and run again")"
  done
fi
# Tatsächlicher Zugriff als A auf das HOME des Dienstes: deckt Gruppe, other und ACL ab, auch eine UID, die useradd eben vergeben hat.
# ponytail: nur als root (ohne root kann --trocken nicht als A prüfen); dirigent doctor prüft dasselbe zur Laufzeit.
if [ "$(id -u)" = 0 ] && [ -n "$HOME_DIENST" ] && [ -d "$HOME_DIENST" ] && id -u -- "$A" >/dev/null 2>&1; then
  # Erst der Wechsel selbst: scheitert er, wäre ein scheiterndes test kein Beleg für ein verschlossenes HOME.
  runuser -u "$A" -- true || nein "$(t "Wechsel zu $A mit runuser gescheitert; Zugriff auf $HOME_DIENST nicht prüfbar" "switching to $A with runuser failed; access to $HOME_DIENST cannot be checked")"
  if runuser -u "$A" -- test -x "$HOME_DIENST" || runuser -u "$A" -- test -r "$HOME_DIENST"; then
  stopp "$(t "$A kann $HOME_DIENST öffnen. Gruppe von $HOME_DIENST" "$A can open $HOME_DIENST. Group of $HOME_DIENST"): $(stat -c %G -- "$HOME_DIENST"); $A: $(id -- "$A"); ACL: $(getfacl -n -c -p -- "$HOME_DIENST" 2>/dev/null | tr '\n' ' ' || echo '?'). $(t "Zugang entfernen (Gruppe: gpasswd -d $A <gruppe>, ACL: setfacl -x …, Modus: chmod 0750 $HOME_DIENST), dann erneut ausführen" "remove the access (group: gpasswd -d $A <group>, ACL: setfacl -x …, mode: chmod 0750 $HOME_DIENST), then run again")"
  fi
fi
if [ "$TROCKEN" = 1 ] || [ "$(passwd -S -- "$A" | cut -d' ' -f2)" != L ]; then schritt "$(t "Passwort von $A sperren" "lock the password of $A")" passwd -l -- "$A"; else erledigt "$(t "Passwort von $A gesperrt" "password of $A locked")"; fi
# agent/ liegt im Bereich des Dienstes (A kann den Eintrag nicht tauschen), darum darf root ihn setzen. Alles darunter gehört A:
# root folgt dort keinem Pfad (A könnte ihn gegen einen Symlink tauschen), A legt worktrees selbst an.
[ -L "$BEREICH/agent" ] && nein "$BEREICH/agent $(t "ist ein Symlink; bitte prüfen und entfernen" "is a symlink; please check and remove it")"
if [ -d "$BEREICH/agent" ] && [ "$(stat -c '%U %a' -- "$BEREICH/agent")" = "$A 700" ]; then erledigt "$BEREICH/agent ($A, 0700)"
else schritt "$(t "Ordner" "folder") $BEREICH/agent ($A, 0700)" install -d -o "$A" -g "$A" -m 0700 -- "$BEREICH/agent"; fi
if [ -d "$BEREICH/agent/worktrees" ] && [ ! -L "$BEREICH/agent/worktrees" ]; then erledigt "$BEREICH/agent/worktrees"
else schritt "$(t "Ordner $BEREICH/agent/worktrees (als $A, 0700)" "folder $BEREICH/agent/worktrees (as $A, 0700)")" runuser -u "$A" -- mkdir -m 0700 -- "$BEREICH/agent/worktrees"; fi
# Feste git-Identität von A (Autor der Commits der Sessions), ohne Frage; als A geschrieben (root folgt in agent/ keinem Pfad).
# Aus / gestartet: das Arbeitsverzeichnis (meist das HOME des Dienstes) ist für A verschlossen, git bräche sonst ab.
GITCONFIG="$BEREICH/agent/.gitconfig"
git_a() { (cd / && runuser -u "$A" -- git config --file "$GITCONFIG" "$@"); }
if [ "$TROCKEN" = 0 ] && git_a --get user.email >/dev/null 2>&1; then erledigt "$(t "git-Identität von $A" "git identity of $A") ($GITCONFIG)"
else
  schritt "$(t "git-Identität von $A" "git identity of $A"): $A <$A@dirigent.invalid>" git_a user.name "$A"
  [ "$TROCKEN" = 1 ] || git_a user.email "$A@dirigent.invalid"
fi
if [ -e "/var/lib/systemd/linger/$A" ]; then erledigt "$(t "Linger für $A an" "linger for $A on")"; else schritt "$(t "Linger für $A (eigener Benutzer-systemd ohne Anmeldung)" "linger for $A (own user systemd without login)")" loginctl enable-linger "$A"; fi

# sudoers: der Dienst darf nur als A, ohne Passwort und ohne Terminal; vor dem Einsetzen mit visudo geprüft.
# !use_pty nur für Befehle als A (Defaults>A), damit das eigene sudo des Dienst-Benutzers unverändert bleibt. Die Zeile bleibt: ein Versuch,
# sie zu streichen (22.12.2026), fiel in der CI mit echtem sudo durch (Scope nach der Frist noch aktiv); ob die PTY die Ursache war oder ein
# Wettlauf im Test, ist nicht geklärt. Kein requiretty: sudo-rs (Ubuntu) kennt es nicht (visudo lehnt die Datei ab), das klassische sudo
# hat es dort ohnehin aus. Eine Regel mit unserer Kopfzeile und anderem Inhalt zählt als unsere und wird ersetzt.
INHALT="$(printf '%s\n%s ALL=(%s:%s) NOPASSWD: ALL\nDefaults>%s !use_pty\n' "$KOPF" "$DIENST" "$A" "$A" "$A")"
if regel_ist_unsere && [ "$(cat -- "$REGEL" 2>/dev/null)" = "$INHALT" ]; then erledigt "$(t "sudoers-Regel" "sudoers rule") $REGEL"
# Eine fremde Datei oder ein Symlink an dieser Stelle wird nie überschrieben.
elif { [ -e "$REGEL" ] || [ -L "$REGEL" ]; } && ! regel_ist_unsere; then
  nein "$(t "$REGEL ist keine Regel dieses Skripts (fremde Datei oder Symlink); nichts geändert. Datei prüfen und entfernen, dann erneut starten." "$REGEL is not a rule of this script (foreign file or symlink); nothing changed. Check and remove the file, then run again.")"
else
  echo "→ $(t "sudoers-Regel $REGEL (0440, geprüft mit visudo -cf)" "sudoers rule $REGEL (0440, checked with visudo -cf)"):"
  printf '%s\n' "$INHALT" | sed 's/^/    /'
  if [ "$TROCKEN" = 0 ]; then
    NEU="$(mktemp /etc/sudoers.d/.dirigent-XXXXXX)"
    printf '%s\n' "$INHALT" > "$NEU"
    chmod 0440 "$NEU"
    visudo -cf "$NEU" >/dev/null || { rm -f -- "$NEU"; nein "$(t "visudo lehnt die Regel ab; nichts eingesetzt" "visudo rejects the rule; nothing installed")"; }
    mv -- "$NEU" "$REGEL"
  fi
fi

# Geführt (aus `dirigent installieren`): nur die Ergebniszeile; der Installer macht mit Code-Ablage, Werkzeugen und Anmeldungen weiter.
if [ "$GEFUEHRT" = 1 ]; then
  if [ "$TROCKEN" = 1 ]; then t "(Trockenlauf) Benutzer $A würde eingerichtet." "(dry run) user $A would be set up."; else t "✓ Benutzer $A eingerichtet." "✓ User $A set up."; fi
  echo
  exit 0
fi
if [ "$SPRACHE" = en ]; then
cat <<EOF

Done. $A gets no GitHub access: the sessions only commit, the service pushes and opens the PR. Continue as $A (sudo -u $A -i),
once each (\`dirigent installieren\` guides you through 1 and 2):
  1. log in claude: claude (or claude auth login); claude must be in the PATH of $A (e.g. ~/.local/bin).
  2. Only if configured: codex login or Antigravity login (agy) for $A.
Then as $DIENST:
  3. WORKFLOW.md: session_benutzer = "$A"$( [ "$BEREICH" = /var/lib/dirigent ] || printf ' and agent_bereich = "%s"' "$BEREICH" ) (isolation = "streng"; origin of the repo on GitHub).
  4. dirigent installieren --force (unit with the second ExecStopPost line, stops the scopes of $A).
  5. dirigent doctor, then systemctl --user restart dirigent.
Recommended: branch protection on main in the target repo. Remove: sudo bin/setup-benutzer.sh $A --weg
EOF
  exit 0
fi
cat <<EOF

Fertig. $A bekommt keinen GitHub-Zugang: die Sessions committen nur, Push und PR macht der Dienst. Weiter als $A (sudo -u $A -i),
jeweils einmal (\`dirigent installieren\` führt durch 1 und 2):
  1. claude anmelden: claude (bzw. claude auth login); claude muss für $A im PATH liegen (z. B. ~/.local/bin).
  2. Nur wenn konfiguriert: codex-Anmeldung bzw. Antigravity-Anmeldung (agy) für $A.
Dann als $DIENST:
  3. WORKFLOW.md: session_benutzer = "$A"$( [ "$BEREICH" = /var/lib/dirigent ] || printf ' und agent_bereich = "%s"' "$BEREICH" ) (isolation = "streng"; origin des Repos über GitHub).
  4. dirigent installieren --force (Unit mit der zweiten ExecStopPost-Zeile, stoppt die Scopes von $A).
  5. dirigent doctor, dann systemctl --user restart dirigent.
Empfohlen: Branch-Schutz auf main im Ziel-Repo. Entfernen: sudo bin/setup-benutzer.sh $A --weg
EOF
