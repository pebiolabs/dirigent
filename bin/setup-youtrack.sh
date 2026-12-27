#!/usr/bin/env bash
# Installation mit separatem Admin-Token, unabhängig vom YOUTRACK_TOKEN des Dienstes.
# Aufruf: bin/setup-youtrack.sh [pfad/zu/WORKFLOW.md]   (Standard: WORKFLOW.md neben src/)
set -euo pipefail
: "${YOUTRACK_API_TOKEN:?YOUTRACK_API_TOKEN fehlt. Separaten Installationstoken als Umgebungsvariable setzen.}"
cd "$(dirname "$0")/.."
app=dirigent-freigabe
dir="$PWD/youtrack-workflow/$app"
# Host, Projekt und die App-Einstellungen (durch Kommas getrennt, wie settings.json der App sie erwartet) aus WORKFLOW.md.
werte=$(WF="${1:-WORKFLOW.md}" timeout -k 5 30 node --input-type=module -e '
  import { ladeWorkflow } from "./src/config.ts";
  const { tracker, freigabe_logins } = ladeWorkflow(process.env.WF).e;
  console.log(tracker.url, tracker.projekt, JSON.stringify({ freigabe_logins: freigabe_logins.join(","), bot_logins: tracker.bot_logins.join(",") }));
')
read -r host projekt einstellungen <<< "$werte"
export YOUTRACK_HOST="${YOUTRACK_HOST:-$host}"

# Paket @jetbrains/youtrack-apps-tools, Befehl youtrack-app (README des Pakets 1.0.3; eine Version 1.2.0 gibt es auf npm nicht).
# env -u: Das CLI nimmt YOUTRACK_TOKEN vor YOUTRACK_API_TOKEN (Abschnitt „Using Environment Variables“ im README des Pakets); hier soll nur der Admin-Token gelten.
cli() { env -u YOUTRACK_TOKEN timeout -k 5 300 npx -y -p @jetbrains/youtrack-apps-tools@1.0.3 youtrack-app "$@"; }
verbunden() { grep -Eq "(^|[^[:alnum:]_-])$app([^[:alnum:]_-]|$)" <<< "$1"; }

cli app validate --directory "$dir"
cli app upload --directory "$dir"
liste=$(cli project apps --project "$projekt")
if ! verbunden "$liste"; then
  cli app attach --app "$app" --project "$projekt"
  liste=$(cli project apps --project "$projekt")
fi
if ! verbunden "$liste"; then
  echo "Fehler: $app fehlt nach der Einrichtung in $projekt." >&2
  exit 1
fi
# Projekt-Einstellungen der App setzen. Quelle: README von @jetbrains/youtrack-apps-tools 1.0.3, Befehl
# `app settings-set --app <app> --project <kürzel> --settings <json>`; laut Paketcode (app-management-operations.js)
# POST /api/admin/projects/<projekt-id>/appConfigurations/<usage-id> mit {"projectSettings": "<json>"}.
# Annahme: gegen einen echten Server nicht geprüft (offline gebaut, 16.12.2026).
cli app settings-set --app "$app" --project "$projekt" --settings "$einstellungen" > /dev/null
cli app settings --app "$app" --project "$projekt"
echo "$app ist mit $projekt verbunden, Freigabe- und Bot-Logins sind gesetzt (Ausgabe oben prüfen)."

# Board-Feld für die Phase (tracker.phase_feld, Standard "Phase", "" = aus): Enum-Feld mit den Phasen aus src/zustand.ts anlegen
# und ans Projekt hängen; ist es schon im Projekt, bleibt es unverändert (dirigent doctor meldet fehlende Werte als „fehlt“).
# Endpunkte laut YouTrack-Doku „Create an Enum Custom Field“ (api-usecase-create-enum-custom-field.html): POST
# /api/admin/customFieldSettings/bundles/enum, POST /api/admin/customFieldSettings/customFields (fieldType enum[1]),
# POST /api/admin/projects/<projekt-id>/customFields (EnumProjectCustomField). Annahme: gegen einen echten Server nicht geprüft
# (offline gebaut, 16.12.2026), ebenso die Listen-Abfragen von Projekten und Feldern mit $top=1000.
# shellcheck disable=SC2016 # JavaScript-Code: ${…} gehört zu Template-Strings in node
WF="${1:-WORKFLOW.md}" timeout -k 5 60 node --input-type=module -e '
  import { ladeWorkflow } from "./src/config.ts";
  import { PHASEN } from "./src/zustand.ts";
  const { tracker } = ladeWorkflow(process.env.WF).e;
  const feld = tracker.phase_feld ?? "Phase";
  if (!feld) { console.log("phase_feld ist leer: kein Phase-Feld."); process.exit(0); }
  const api = async (methode, pfad, body) => {
    const r = await fetch(`${process.env.YOUTRACK_HOST.replace(/\/+$/, "")}/api${pfad}`, { method: methode, signal: AbortSignal.timeout(15000),
      headers: { Authorization: `Bearer ${process.env.YOUTRACK_API_TOKEN}`, Accept: "application/json", "Content-Type": "application/json" },
      body: body && JSON.stringify(body) });
    const text = await r.text();
    if (!r.ok) throw new Error(`${methode} ${pfad.split("?")[0]} → ${r.status}: ${text.slice(0, 200)}`);
    return JSON.parse(text);
  };
  const projekt = (await api("GET", "/admin/projects?fields=id,shortName&$top=1000")).find((p) => p.shortName === tracker.projekt);
  if (!projekt) throw new Error(`Projekt ${tracker.projekt} nicht gefunden`);
  let f = (await api("GET", "/admin/customFieldSettings/customFields?fields=id,name,fieldDefaults(bundle(id))&$top=1000")).find((x) => x.name === feld);
  if ((await api("GET", `/admin/projects/${projekt.id}/customFields?fields=field(name)&$top=1000`)).some((x) => x.field?.name === feld)) {
    console.log(`Feld ${feld} ist schon in ${tracker.projekt}.`);
  } else {
  if (!f) {
    const bundle = await api("POST", "/admin/customFieldSettings/bundles/enum?fields=id", { name: feld, $type: "EnumBundle", values: PHASEN.map((name) => ({ name, $type: "EnumBundleElement" })) });
    f = await api("POST", "/admin/customFieldSettings/customFields?fields=id,fieldDefaults(bundle(id))", { name: feld, fieldType: { id: "enum[1]" },
      fieldDefaults: { bundle: { id: bundle.id, $type: "EnumBundle" }, $type: "EnumBundleCustomFieldDefaults" } });
  }
  await api("POST", `/admin/projects/${projekt.id}/customFields?fields=id`, { field: { id: f.id }, bundle: { id: f.fieldDefaults.bundle.id, $type: "EnumBundle" },
    canBeEmpty: true, isPublic: true, $type: "EnumProjectCustomField" });
  console.log(`Feld ${feld} (${PHASEN.join(", ")}) hängt an ${tracker.projekt}. dirigent schreibt es nach dem nächsten Neustart.`);
  }
  // Phase auf den Karten jedes Boards mit diesem Projekt (Spalten und Swimlanes bleiben, siehe docs/referenz.de.md „YouTrack-App einrichten (optional)“).
  // POST /api/agiles/<id>/cardSettings/fields: so sendet es die YouTrack-Oberfläche (gemessen 16.12.2026, Antwort CardField
  // mit presentation FULL_NAME); der Body ist aus dieser Antwort abgeleitet, Annahme.
  for (const b of await api("GET", "/agiles?fields=id,name,projects(shortName),cardSettings(fields(field(name)))&$top=1000")) {
    if (!b.projects?.some((p) => p.shortName === tracker.projekt)) continue;
    if (b.cardSettings?.fields?.some((c) => c.field?.name === feld)) { console.log(`Board „${b.name}“: ${feld} steht schon auf den Karten.`); continue; }
    await api("POST", `/agiles/${b.id}/cardSettings/fields?fields=id`, { field: { id: f.id, $type: "CustomField" }, presentation: { id: "FULL_NAME" }, $type: "CardField" });
    console.log(`Board „${b.name}“: ${feld} auf den Karten.`);
  }
'
