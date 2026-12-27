#!/usr/bin/env bash
# dirigent installieren / install dirigent:
#   curl -fsSL https://raw.githubusercontent.com/pebiolabs/dirigent/main/bin/install.sh | bash
# Holt die Grundlagen (Pakete, Node, pnpm), klont dirigent nach ~/dirigent und startet dort den geführten Installer
# (`node src/main.ts installieren`). Nennt vor jedem Schritt, was er tut und warum, und fragt, bevor er etwas installiert oder Rechte ändert.
# Ein zweiter Aufruf setzt fort. Alles steht in Funktionen, erst die letzte Zeile ruft sie auf: ein abgebrochener Download führt nichts aus.
# Für Tests: DIRIGENT_QUELLE (Adresse oder Pfad des Repos) und DIRIGENT_ZIEL (absoluter Ordner).

# Text nach LANG: s <deutsch> <englisch>
s() { case "${LANG:-}" in de*) printf '%s\n' "$1" ;; *) printf '%s\n' "$2" ;; esac; }
stirb() { printf '✗ %s\n' "$(s "$1" "$2")" >&2; exit 1; }
kopf() { printf '\n%s\n' "$(s "$1" "$2")"; }
da() { command -v "$1" > /dev/null 2>&1; }

# Befehl zeigen und fragen; alles außer j/ja/y/yes ist Nein (auch Strg+D).
erlaubt() {
  local antwort b
  for b in "$@"; do printf '    $ %s\n' "$b"; done
  printf '%s ' "$(s 'Ausführen? [j/N]' 'Run it? [y/N]')"
  read -r antwort || antwort=
  case "$antwort" in [jJ] | [jJ]a | [yY] | [yY]es) return 0 ;; *) return 1 ;; esac
}
selbst() { stirb 'Ohne diesen Schritt geht es nicht weiter. Führ den Befehl selbst aus und starte dieses Skript noch einmal, es setzt hier fort.' \
  'It cannot go on without this step. Run the command yourself and start this script again, it continues here.'; }

# Schreibbar, oder noch nicht da und der nächste vorhandene Ordner darüber ist es.
beschreibbar() { local p=$1; while [ ! -e "$p" ]; do p=$(dirname "$p"); done; [ -w "$p" ]; }
node_neu_genug() { da node && node -e 'const [a, b] = process.versions.node.split(".").map(Number); process.exit(a > 22 || (a === 22 && b >= 18) ? 0 : 1)' > /dev/null 2>&1; }
# Reicht das Node im PATH? Fehlt pnpm, muss npm es auch ohne sudo global ablegen können (das Node der Distribution kann das meist nicht).
node_reicht() {
  local p
  node_neu_genug || return 1
  da pnpm && return 0
  da npm && p=$(npm prefix -g 2> /dev/null) && [ -n "$p" ] && beschreibbar "$p/bin" && beschreibbar "$p/lib/node_modules"
}
# nvm ist für set -eu nicht geschrieben: ohne laden und benutzen, danach wieder an.
nvm_laden() {
  local rc=0
  [ -s "$NVM_DIR/nvm.sh" ] || return 1
  set +euo pipefail
  # shellcheck disable=SC1091 # liegt erst auf dem Rechner des Benutzers
  . "$NVM_DIR/nvm.sh"
  if [ "$#" -gt 0 ]; then nvm "$@"; rc=$?; fi
  set -euo pipefail
  return "$rc"
}

# Setzt `fehlend` (Debian-Paketnamen).
pakete_fehlend() {
  local paar
  fehlend=()
  for paar in git:git curl:curl gh:gh bwrap:bubblewrap setfacl:acl; do da "${paar%%:*}" || fehlend+=("${paar##*:}"); done
  # Das Node von nvm braucht libatomic, in Minimal-Images fehlt es.
  if [ "$node_fehlt" = 1 ] && da apt; then
    case "$(PATH="$PATH:/usr/sbin:/sbin" ldconfig -p 2> /dev/null)" in *libatomic.so.1*) ;; *) fehlend+=(libatomic1) ;; esac
  fi
}

haupt() {
  set -euo pipefail
  local adresse=https://raw.githubusercontent.com/pebiolabs/dirigent/main/bin/install.sh
  local nvm_version=v0.40.3 # dieselbe wie NVM_VERSION in src/installieren.ts (Test in src/doku.test.ts)
  local oeffentlich=https://github.com/pebiolabs/dirigent.git
  local quelle=${DIRIGENT_QUELLE:-$oeffentlich}
  local ziel=${DIRIGENT_ZIEL:-$HOME/dirigent}
  ziel=${ziel%/}
  local node_fehlt=0 node_war_da=1 befehl rechte url
  local -a fehlend
  export NVM_DIR=${NVM_DIR:-$HOME/.nvm}

  # Eingaben kommen vom Terminal, nicht aus der Pipe, aus der bash dieses Skript liest.
  if ! (: < /dev/tty) 2> /dev/null; then
    s "Kein Terminal: Es wird nichts geändert. In einem Terminal macht dieses Skript Folgendes und fragt vor 1, 2 und einer Änderung an den Rechten deines HOME:
  1. fehlende Pakete installieren (git, curl, gh, bubblewrap, acl)
  2. Node ab 22.18 über nvm und pnpm, wenn sie fehlen
  3. $quelle nach $ziel klonen
  4. dort den geführten Installer starten: node src/main.ts installieren
Aufruf: curl -fsSL $adresse | bash" "No terminal: nothing is changed. In a terminal this script does the following and asks before 1, 2 and any change to the permissions of your home folder:
  1. install missing packages (git, curl, gh, bubblewrap, acl)
  2. Node 22.18 or newer through nvm, and pnpm, if they are missing
  3. clone $quelle to $ziel
  4. start the guided installer there: node src/main.ts installieren
Usage: curl -fsSL $adresse | bash"
    exit 1
  fi
  exec < /dev/tty

  kopf '1/4 · Rechner prüfen' '1/4 · Checking this machine'
  [ "$(uname -s)" = Linux ] || stirb 'dirigent läuft nur unter Linux.' 'dirigent runs on Linux only.'
  [ "$(id -u)" != 0 ] || stirb 'Bitte als normaler Benutzer aufrufen, nicht als root und nicht mit sudo.' 'Please run this as a normal user, not as root and not with sudo.'
  systemctl --user show-environment > /dev/null 2>&1 || stirb 'Der Benutzer-Dienst von systemd ist nicht erreichbar (systemctl --user). dirigent läuft als solcher Dienst; melde dich direkt an, nicht über su oder sudo.' \
    'The systemd user service manager is not reachable (systemctl --user). dirigent runs as such a service; log in directly, not through su or sudo.'
  case "$ziel" in /*) ;; *) stirb 'DIRIGENT_ZIEL muss ein absoluter Pfad sein.' 'DIRIGENT_ZIEL must be an absolute path.' ;; esac
  # Das Ziel vor allem anderen prüfen: Liegt dort etwas Fremdes, wird auch vorher nichts installiert. Ohne git unten noch einmal.
  if da git; then ziel_pruefen; fi

  # Reicht das Node im PATH nicht, ein schon vorhandenes nvm laden (dieses Terminal ist womöglich älter als seine Installation).
  if ! node_reicht; then node_war_da=0; nvm_laden || true; fi
  node_reicht || node_fehlt=1
  pakete_fehlend
  if [ "${#fehlend[@]}" -gt 0 ]; then
    s "→ Es fehlen Pakete: ${fehlend[*]}. dirigent und die Hülle der Sessions brauchen sie." "→ Packages are missing: ${fehlend[*]}. dirigent and the sandbox of the sessions need them."
    # ponytail: nur apt; andere Distributionen bekommen die Namen, wie im Installer.
    if ! da apt || ! da sudo; then
      stirb "Installiere sie mit der Paketverwaltung deiner Distribution (Namen wie bei Debian): ${fehlend[*]}. Danach dieses Skript noch einmal starten." \
        "Install them with the package manager of your distribution (names as in Debian): ${fehlend[*]}. Then start this script again."
    fi
    erlaubt "sudo apt update && sudo apt install ${fehlend[*]}" || selbst
    { sudo apt update && sudo apt install "${fehlend[@]}"; } || stirb 'apt ist gescheitert, die Meldung steht darüber.' 'apt failed, see the message above.'
    pakete_fehlend
    [ "${#fehlend[@]}" -eq 0 ] || stirb "Es fehlt immer noch: ${fehlend[*]}" "Still missing: ${fehlend[*]}"
  fi
  s '✓ Linux, systemd und alle Pakete da' '✓ Linux, systemd and all packages present'

  kopf '2/4 · Node und pnpm' '2/4 · Node and pnpm'
  if [ "$node_fehlt" = 1 ]; then
    s "→ dirigent braucht Node ab 22.18, und npm muss ohne sudo Programme ablegen können. Das hier geht über nvm: Es legt Node nur in deinem HOME ab ($NVM_DIR), ein vorhandenes Node bleibt. nvm trägt sich in deine Shell-Konfiguration ein (etwa ~/.bashrc)." \
      "→ dirigent needs Node 22.18 or newer, and npm must be able to install programs without sudo. This uses nvm: it puts Node only into your home folder ($NVM_DIR), an existing Node stays. nvm adds itself to your shell configuration (such as ~/.bashrc)."
    befehl="curl -o- https://raw.githubusercontent.com/nvm-sh/nvm/$nvm_version/install.sh | bash"
    if [ -s "$NVM_DIR/nvm.sh" ]; then
      erlaubt 'nvm install 24' || selbst
    else
      erlaubt "$befehl" 'nvm install 24' || selbst
      # Erst ganz laden, dann ausführen: Ein abgebrochener Download startet nichts.
      befehl=$(curl -fsSL "https://raw.githubusercontent.com/nvm-sh/nvm/$nvm_version/install.sh") || stirb 'nvm ließ sich nicht laden.' 'nvm could not be downloaded.'
      # Ein leerer, gesetzter NVM_DIR ohne Ordner lässt den Installer von nvm abbrechen.
      mkdir -p "$NVM_DIR"
      bash -c "$befehl" || stirb 'Die Installation von nvm ist gescheitert.' 'Installing nvm failed.'
    fi
    nvm_laden install 24 || stirb 'nvm install 24 ist gescheitert, die Meldung steht darüber.' 'nvm install 24 failed, see the message above.'
    node_reicht || stirb 'Node 24 ist installiert, aber nicht nutzbar. Öffne ein neues Terminal und starte dieses Skript noch einmal.' 'Node 24 is installed but not usable. Open a new terminal and start this script again.'
  fi
  s "✓ Node $(node -v)" "✓ Node $(node -v)"
  if ! da pnpm; then
    s '→ pnpm installiert die Abhängigkeiten von dirigent.' '→ pnpm installs the dependencies of dirigent.'
    erlaubt 'npm install -g --allow-scripts=pnpm pnpm' || selbst
    npm install -g --allow-scripts=pnpm pnpm || stirb 'pnpm ließ sich nicht installieren.' 'pnpm could not be installed.'
    hash -r
    da pnpm || stirb 'pnpm ist installiert, liegt aber nicht im PATH.' 'pnpm is installed but not in the PATH.'
  fi
  s '✓ pnpm' '✓ pnpm'

  # Nur wenn andere wirklich hineinkönnen; Nein ist erlaubt (nur ein eigener Session-Benutzer verlangt es, der Installer prüft es dort).
  rechte=$(stat -Lc %a "$HOME")
  if [ $((0$rechte & 5)) -ne 0 ]; then
    s "→ Dein HOME ($HOME, Rechte $rechte) ist für andere Benutzer lesbar. Die Sessions laufen als eigener Linux-Benutzer und sollen es nicht sehen. Programme anderer Benutzer, die darin lesen (etwa ein Webserver), können es danach nicht mehr." \
      "→ Your home folder ($HOME, mode $rechte) is readable by other users. The sessions run as a separate Linux user and must not see it. Programs of other users that read in there (such as a web server) can no longer do so."
    if erlaubt 'chmod 0750 ~'; then chmod 0750 "$HOME"; s '✓ HOME geschlossen' '✓ Home folder closed'
    else s '– HOME bleibt offen. Die Einrichtung des Session-Benutzers bricht damit ab.' '– Home folder stays open. Setting up the session user will abort because of it.'; fi
  fi

  kopf '3/4 · dirigent holen' '3/4 · Getting dirigent'
  ziel_pruefen
  if [ -e "$ziel" ]; then
    s "✓ $ziel ist schon da und bleibt, wie es ist (aktualisieren: dirigent update)" "✓ $ziel is already there and stays as it is (to update: dirigent update)"
  else
    s "→ Klont $quelle nach $ziel" "→ Cloning $quelle to $ziel"
    # Erst daneben, dann umbenennen: Ein Abbruch hinterlässt nie einen halben Zielordner. Volle Historie, damit Updates per Fast-Forward gehen.
    neu=$ziel.neu.$$
    [ ! -e "$neu" ] || stirb "$neu gibt es schon." "$neu already exists."
    trap 'rm -rf -- "$neu"' EXIT
    git clone --branch main -- "$quelle" "$neu" || stirb 'Der Klon ist gescheitert, die Meldung steht darüber.' 'Cloning failed, see the message above.'
    ziel_pruefen
    [ ! -e "$ziel" ] || stirb "$ziel ist inzwischen entstanden." "$ziel has appeared in the meantime."
    mv -T -- "$neu" "$ziel"
    trap - EXIT
    s "✓ $ziel" "✓ $ziel"
  fi

  printf -v befehl 'cd %q && node src/main.ts installieren' "$ziel"
  kopf '4/4 · Geführter Installer' '4/4 · Guided installer'
  s "Ab hier führt dirigent selbst durch fünf Schritte: $befehl" "From here dirigent itself guides you through five steps: $befehl"
  cd "$ziel"
  local rc=0
  node src/main.ts installieren || rc=$?
  if [ "$node_war_da" = 0 ]; then s 'Öffne für weitere Befehle ein neues Terminal, dieses hier kennt das neue Node noch nicht.' 'Open a new terminal for further commands, this one does not know the new Node yet.'; fi
  if [ "$rc" != 0 ]; then
    s "Noch nicht fertig. Starte dieses Skript noch einmal, Erledigtes überspringt es, oder ruf in einem neuen Terminal auf: $befehl" \
      "Not finished yet. Start this script again, it skips what is done, or run in a new terminal: $befehl"
  fi
  exit "$rc"
}

# Der Zielordner ist frei oder genau dieser Klon; alles andere ist ein Abbruch, überschrieben wird nie etwas. Liest ziel und quelle aus haupt.
ziel_pruefen() {
  if [ ! -e "$ziel" ] && [ ! -L "$ziel" ]; then
    # Schon anderswo eingerichtet: kein zweiter Klon daneben.
    if [ -e "$HOME/.local/bin/dirigent" ]; then
      stirb "dirigent ist hier schon eingerichtet (~/.local/bin/dirigent), aber nicht in $ziel. Aktualisieren: dirigent update. Einrichtung fortsetzen: dirigent installieren. Hast du den Ordner gelöscht, entferne auch ~/.local/bin/dirigent und starte neu." \
        "dirigent is already set up here (~/.local/bin/dirigent), but not in $ziel. To update: dirigent update. To continue the setup: dirigent installieren. If you deleted the folder, remove ~/.local/bin/dirigent too and start again."
    fi
    return 0
  fi
  url=
  if [ ! -L "$ziel" ] && [ -e "$ziel/.git" ] && [ -f "$ziel/src/main.ts" ]; then url=$(git -C "$ziel" config --get remote.origin.url || true); fi
  [ "${url%.git}" = "${quelle%.git}" ] || stirb "$ziel gibt es schon, und es ist kein Klon von $quelle. Benenne es um oder setz DIRIGENT_ZIEL auf einen anderen Ordner; hier wird nichts überschrieben." \
    "$ziel already exists and is not a clone of $quelle. Rename it or set DIRIGENT_ZIEL to another folder; nothing is overwritten here."
}

haupt "$@"
