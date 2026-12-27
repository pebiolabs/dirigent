#!/usr/bin/env bash
# Einmalige Zweitmeinung je Plan: zum neuesten <ablage>/1-plan[-<n>].md (auch schon gesendet, *.gesendet)
# entsteht 2-zweitmeinung.md (Plan 1) bzw. 2-zweitmeinung-<n>.md. Aufruf: zweitmeinung.sh <ablage>
# Die Session startet keinen Prüfer selbst (in der Hülle hat sie weder D-Bus noch die Anmeldungen der Anbieter): Sie legt nur eine Anfrage
# (eine Kennung, sonst nichts) als <ablage>/.zweitmeinung-anfrage ab und wartet auf <ablage>/.zweitmeinung-antwort. Der Dienst erkennt die
# Anfrage im Sekunden-Takt, startet src/pruefer.ts zweitmeinung mit Ticket, Prüfern und Modellen aus seinem eigenen Zustand und schreibt
# „Kennung, Exit-Code, Meldung“ zurück. Gleiche Ausgabedatei und gleiche Exit-Codes wie früher: 0 = Zweitmeinung liegt vor,
# 1 = „CODEX FEHLT: …“ (auch ohne laufenden Dienst, nach der Frist), dann auf den Subagenten ausweichen.
set -u
ablage=${1:?Aufruf: zweitmeinung.sh <ablage>}
frist=$(( ${DIRIGENT_PRUEFER_BUDGET_S:-590} + 60 )) # Prüfer-Budget (pruefer.ts) plus Puffer
kennung="$(date +%s)-$$-$RANDOM"
anfrage="$ablage/.zweitmeinung-anfrage"
antwort="$ablage/.zweitmeinung-antwort"
if ! { printf '%s\n' "$kennung" > "$anfrage.tmp" && mv -f "$anfrage.tmp" "$anfrage"; }; then
  echo "CODEX FEHLT: Anfrage nicht schreibbar ($anfrage)"
  exit 1
fi
for ((i = 0; i < frist; i++)); do
  if [ -f "$antwort" ] && [ ! -L "$antwort" ] && [ "$(head -n 1 "$antwort" 2>/dev/null)" = "$kennung" ]; then
    code=$(sed -n 2p "$antwort")
    meldung=$(sed -n '3,$p' "$antwort")
    rm -f "$anfrage"
    [ -n "$meldung" ] && echo "$meldung"
    [ "$code" = "0" ] && exit 0
    exit 1
  fi
  sleep 1
done
rm -f "$anfrage"
echo "CODEX FEHLT: keine Antwort des Dienstes nach ${frist} s (läuft dirigent?)"
exit 1
