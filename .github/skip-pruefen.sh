#!/usr/bin/env bash
# Prüft die Skip-Gründe eines TAP-Berichts von node --test gegen .github/skip-erlaubt.txt: unbekannter oder leerer Grund → Exit 1.
#   .github/skip-pruefen.sh <tap-datei>
set -euo pipefail
tap=${1:?Aufruf: .github/skip-pruefen.sh <tap-datei>}
[ -s "$tap" ] || { echo "TAP-Bericht $tap fehlt oder ist leer" >&2; exit 1; }
erlaubt=$(grep -v -e '^#' -e '^$' "$(dirname "$0")/skip-erlaubt.txt")
gruende() { sed -n 's/^ *ok [0-9]* - .* # SKIP *//p' "$tap"; }
echo "Übersprungen: $(gruende | wc -l)"
gruende | sed 's/^$/(ohne Grund)/' | sort | uniq -c
unbekannt=$(gruende | grep -cvxF -e "$erlaubt" || true)
if [ "$unbekannt" != 0 ]; then
  echo "::error::$unbekannt Test(s) mit nicht erlaubtem Skip-Grund (siehe .github/skip-erlaubt.txt):"
  gruende | grep -vxF -e "$erlaubt" | sed 's/^$/(ohne Grund)/' | sort -u
  exit 1
fi
