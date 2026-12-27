#!/usr/bin/env python3
"""Taskleisten-Symbol für dirigent: grün = Dienst läuft, orange (+ Zahl) = Blocked-Tickets, rot = aus."""
import json
import subprocess
import sys
import threading
import tomllib
import urllib.error
import urllib.request
from pathlib import Path

from PyQt6.QtCore import QObject, Qt, QTimer, pyqtSignal
from PyQt6.QtGui import QAction, QColor, QFont, QIcon, QPainter, QPixmap
from PyQt6.QtWidgets import QApplication, QMenu, QMessageBox, QSystemTrayIcon

UNIT = "dirigent"
MAX_JSON_BYTES = 2 * 1024 * 1024

TEXTE = {
    "de": {
        "laeuft": "dirigent läuft",
        "aus": "dirigent ist aus",
        "stopp": "Dienst stoppen",
        "start": "Dienst starten",
        "seite": "Status-Seite öffnen",
        "ende": "Symbol beenden",
        "frage": "dirigent stoppen?\n\nLaufende Sessions werden beendet und beim nächsten Start fortgesetzt.",
        "blockiert": "Blockiert",
        "neu_blockiert": "Ticket blockiert",
        "limit_pause": "Abo-Pause aktiv",
        "limit_stopp": "Limit-Bremse: Stopp",
        "limit_drossel": "Limit-Bremse: Drossel",
    },
    "en": {
        "laeuft": "dirigent running",
        "aus": "dirigent is stopped",
        "stopp": "Stop service",
        "start": "Start service",
        "seite": "Open status page",
        "ende": "Quit tray icon",
        "frage": "Stop dirigent?\n\nRunning sessions will be stopped and resumed on next start.",
        "blockiert": "Blocked",
        "neu_blockiert": "Ticket blocked",
        "limit_pause": "Usage pause active",
        "limit_stopp": "Limit brake: stop",
        "limit_drossel": "Limit brake: throttle",
    },
}


class KeinRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        raise urllib.error.URLError(f"Redirect blocked ({code})")


def port(pfad: Path) -> int:
    """Port aus dem TOML-Kopf der WORKFLOW.md, wie der Dienst ihn liest."""
    return tomllib.loads(pfad.read_text(encoding="utf-8").split("\n---\n")[0].removeprefix("---\n"))["port"]


# WORKFLOW.md als erstes Argument, sonst die neben bin/ (wie beim Dienst).
PORT = port(Path(sys.argv[1]) if len(sys.argv) > 1 else Path(__file__).resolve().parent.parent / "WORKFLOW.md")
SEITE = f"http://127.0.0.1:{PORT}/"
STAND_URL = f"http://127.0.0.1:{PORT}/stand.json"
OPENER = urllib.request.build_opener(urllib.request.ProxyHandler({}), KeinRedirect())


def systemctl(*args: str) -> str:
    try:
        return subprocess.run(["systemctl", "--user", *args, UNIT], capture_output=True, text=True, timeout=10).stdout.strip()
    except (subprocess.TimeoutExpired, OSError):
        return "unknown"


def hole_stand() -> dict | None:
    req = urllib.request.Request(STAND_URL, headers={"Accept": "application/json", "Cache-Control": "no-store"})
    try:
        with OPENER.open(req, timeout=2.0) as resp:
            if getattr(resp, "status", 200) != 200:
                return None
            roh = resp.read(MAX_JSON_BYTES + 1)
            if len(roh) > MAX_JSON_BYTES:
                return None
            daten = json.loads(roh.decode("utf-8"))
            return daten if isinstance(daten, dict) else None
    except Exception:
        return None


def punkt(farbe: str, zahl: int = 0) -> QIcon:
    bild = QPixmap(64, 64)
    bild.fill(QColor(0, 0, 0, 0))
    maler = QPainter(bild)
    maler.setRenderHint(QPainter.RenderHint.Antialiasing)
    maler.setBrush(QColor(farbe))
    maler.setPen(QColor("#222222"))
    maler.drawEllipse(8, 8, 48, 48)
    if zahl > 0:
        maler.setPen(QColor("#ffffff"))
        schrift = QFont()
        schrift.setBold(True)
        schrift.setPixelSize(28 if zahl < 10 else 22)
        maler.setFont(schrift)
        maler.drawText(8, 8, 48, 48, Qt.AlignmentFlag.AlignCenter, str(zahl) if zahl <= 9 else "9+")
    maler.end()
    return QIcon(bild)


class ZustandSignale(QObject):
    aktualisiert = pyqtSignal(bool, object)


app = QApplication(sys.argv)
app.setQuitOnLastWindowClosed(False)
GRUEN = punkt("#2e9e4f")
ROT = punkt("#c0392b")
ORANGE_CACHE: dict[int, QIcon] = {}

def orange_icon(anzahl: int) -> QIcon:
    key = min(anzahl, 10)
    if key not in ORANGE_CACHE:
        ORANGE_CACHE[key] = punkt("#d97706", anzahl)
    return ORANGE_CACHE[key]


symbol = QSystemTrayIcon(ROT)
menue = QMenu()
schalter = QAction("")
seite = QAction("")
ende = QAction("")
for eintrag in (schalter, seite, ende):
    menue.addAction(eintrag)
symbol.setContextMenu(menue)

signale = ZustandSignale()
zustand = {
    "an": False,
    "stand": None,
    "sprache": "de",
    "initialisiert": False,
    "bekannt": set(),
}
POLL_LOCK = threading.Lock()


def oeffne_seite() -> None:
    subprocess.Popen(["timeout", "-k", "5", "30", "xdg-open", SEITE])


def limit_hinweis(stand: dict, t: dict[str, str]) -> str:
    lim = stand.get("limit") if isinstance(stand.get("limit"), dict) else {}
    if lim.get("pausiert"):
        return t["limit_pause"]
    bremse = lim.get("bremse") if isinstance(lim.get("bremse"), dict) else {}
    stufe = bremse.get("stufe")
    if stufe == "stopp":
        return t["limit_stopp"]
    if stufe == "drossel":
        return t["limit_drossel"]
    return ""


def wende_stand_an(an: bool, neu_stand: object) -> None:
    zustand["an"] = an
    if isinstance(neu_stand, dict):
        zustand["stand"] = neu_stand
        sp = neu_stand.get("dirigent", {}).get("sprache")
        if sp in TEXTE:
            zustand["sprache"] = sp
    elif not an:
        zustand["stand"] = None

    t = TEXTE[zustand["sprache"]]
    schalter.setText(t["stopp"] if an else t["start"])
    seite.setText(t["seite"])
    ende.setText(t["ende"])

    stand = zustand["stand"] if an and isinstance(zustand["stand"], dict) else None
    wartend = stand.get("wartend", []) if stand else []
    blockiert = [w for w in wartend if isinstance(w, dict) and w.get("art") == "blockiert" and isinstance(w.get("ticket"), str)]

    if not an:
        symbol.setIcon(ROT)
        symbol.setToolTip(t["aus"])
        return

    if blockiert:
        symbol.setIcon(orange_icon(len(blockiert)))
    else:
        symbol.setIcon(GRUEN)

    tip_zeilen = [t["laeuft"]]
    if blockiert:
        ids = ", ".join(str(w["ticket"]) for w in blockiert[:5])
        suffix = f" (+{len(blockiert) - 5})" if len(blockiert) > 5 else ""
        tip_zeilen.append(f"{t['blockiert']} ({len(blockiert)}): {ids}{suffix}")
    if stand:
        lh = limit_hinweis(stand, t)
        if lh:
            tip_zeilen.append(lh)
    symbol.setToolTip("\n".join(tip_zeilen))

    if isinstance(neu_stand, dict):
        aktuelle = {}
        for w in blockiert:
            tid = w["ticket"]
            zeit_key = str(w.get("blockiert_am") or w.get("phase_seit") or w.get("status") or "")
            aktuelle[(tid, zeit_key)] = w
        akt_tickets = {k[0] for k in aktuelle}
        if not zustand["initialisiert"]:
            zustand["initialisiert"] = True
            zustand["bekannt"] = set(aktuelle.keys())
        else:
            neue = [w for key, w in aktuelle.items() if key not in zustand["bekannt"]]
            zustand["bekannt"] = {k for k in zustand["bekannt"] if k[0] in akt_tickets} | set(aktuelle.keys())
            if neue and symbol.supportsMessages():
                w0 = neue[0]
                if len(neue) == 1:
                    titel = f"{t['neu_blockiert']}: {w0['ticket']}"
                    grund = str(w0.get("blockiert_grund") or w0.get("titel") or "")[:180]
                    koerper = f"{w0.get('titel', '')}\n{grund}".strip() if w0.get("blockiert_grund") else grund
                else:
                    titel = f"{len(neue)} {t['blockiert']}"
                    koerper = ", ".join(str(w["ticket"]) for w in neue[:5])
                symbol.showMessage(titel, koerper, QSystemTrayIcon.MessageIcon.Warning, 8000)


def poll_einmal() -> None:
    if not POLL_LOCK.acquire(blocking=False):
        return

    def arbeit() -> None:
        try:
            an = systemctl("is-active") == "active"
            stand = hole_stand() if an else None
            signale.aktualisiert.emit(an, stand)
        finally:
            POLL_LOCK.release()

    threading.Thread(target=arbeit, daemon=True).start()


def schalte() -> None:
    t = TEXTE[zustand["sprache"]]
    if zustand["an"]:
        if QMessageBox.question(None, "dirigent", t["frage"]) != QMessageBox.StandardButton.Yes:
            return
        action = "stop"
    else:
        action = "start"

    def arbeit() -> None:
        systemctl(action)
        an = systemctl("is-active") == "active"
        stand = hole_stand() if an else None
        signale.aktualisiert.emit(an, stand)

    threading.Thread(target=arbeit, daemon=True).start()


signale.aktualisiert.connect(wende_stand_an)
schalter.triggered.connect(schalte)
seite.triggered.connect(oeffne_seite)
ende.triggered.connect(app.quit)
symbol.messageClicked.connect(oeffne_seite)
symbol.activated.connect(lambda grund: schalte() if grund == QSystemTrayIcon.ActivationReason.Trigger else None)

takt = QTimer()
takt.timeout.connect(poll_einmal)
takt.start(5000)
wende_stand_an(False, None)
poll_einmal()
symbol.show()
sys.exit(app.exec())
