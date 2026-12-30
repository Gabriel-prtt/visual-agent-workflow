"""La dictée : ffmpeg enregistre le micro, puis Whisper écrit le texte. Tout reste sur cet ordinateur.

L'enregistrement est effacé dès que le texte est écrit. Il faut ffmpeg (avec son filtre whisper) et un modèle whisper.cpp.
Réglages facultatifs : BVAW_MICRO (nom du micro), BVAW_WHISPER (chemin du modèle).
"""

import array
import os
import re
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import wave
from pathlib import Path

MODELE = Path(os.getenv("BVAW_WHISPER") or Path.home() / ".cache" / "whisper" / "ggml-large-v3-turbo-q5_0.bin")
DUREE_MAX = 300  # secondes
SANS_NOUVELLES = 20  # la page a disparu : on coupe le micro
SANS_FENETRE = getattr(subprocess, "CREATE_NO_WINDOW", 0)
CORRECTIONS = [(re.compile(r"\b(s)(?:oix|ous?|oi)[- ]?(?:jeans?|agent)\b", re.I), r"\1ous-agent"),
               (re.compile(r"\b(s)ous agents\b", re.I), r"\1ous-agents")]  # fmt: skip
# Ce que Whisper invente quand personne ne parle.
INVENTIONS = re.compile(r"^\W*(sous-titr\w+.*|merci d'avoir regardé.*|amara\.org.*)\W*$", re.I)


class ErreurMicro(Exception):
    pass


def nettoyer(texte: str) -> str:
    lignes = [li.strip() for li in texte.splitlines() if li.strip() and not INVENTIONS.match(li)]
    propre = " ".join(lignes)
    for motif, bon in CORRECTIONS:
        propre = motif.sub(bon, propre)
    return propre


def muet(fichier: Path) -> bool:
    with wave.open(str(fichier)) as son:
        valeurs = array.array("h", son.readframes(son.getnframes()))
    return not valeurs or max(max(valeurs), -min(valeurs)) < 250  # moins de 1 % du volume possible


class Micro:
    def __init__(self, entree: list[str] | None = None):
        self.entree = entree  # les tests mettent un fichier son à la place du vrai micro
        self.verrou = threading.Lock()
        self.ecriture = threading.Lock()
        self.processus = None
        self.fichier = None
        self.nouvelles = 0.0

    def _ffmpeg(self) -> str:
        chemin = shutil.which("ffmpeg")
        if not chemin:
            raise ErreurMicro("ffmpeg n'est pas installé")
        if not MODELE.is_file():
            raise ErreurMicro(f"le modèle Whisper est introuvable : {MODELE}")
        return chemin

    def _source(self, ffmpeg: str) -> list[str]:
        if self.entree:
            return self.entree
        if sys.platform != "win32":
            raise ErreurMicro("la dictée marche seulement sous Windows pour l'instant")
        nom = os.getenv("BVAW_MICRO")
        if not nom:
            liste = subprocess.run([ffmpeg, "-hide_banner", "-list_devices", "true", "-f", "dshow", "-i", "dummy"], capture_output=True,
                                   text=True, encoding="utf-8", errors="replace", timeout=15, creationflags=SANS_FENETRE).stderr  # fmt: skip
            trouve = re.search(r'"([^"]+)" \(audio\)', liste)
            if not trouve:
                raise ErreurMicro("aucun micro trouvé")
            nom = trouve.group(1)
        return ["-f", "dshow", "-audio_buffer_size", "50", "-i", f"audio={nom}"]

    def demarrer(self) -> None:
        """Rend la main quand le micro enregistre vraiment."""
        with self.verrou:
            if self.processus:
                raise ErreurMicro("le micro écoute déjà")
            ffmpeg = self._ffmpeg()
            numero, nom = tempfile.mkstemp(prefix="bvaw-", suffix=".wav")
            os.close(numero)
            fichier = Path(nom)
            try:
                processus = subprocess.Popen(
                    [ffmpeg, "-hide_banner", "-loglevel", "error", "-y", *self._source(ffmpeg), "-t", str(DUREE_MAX),
                     "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", "-flush_packets", "1", str(fichier)],
                    stdin=subprocess.PIPE, stdout=subprocess.DEVNULL, stderr=subprocess.PIPE, creationflags=SANS_FENETRE)  # fmt: skip
                limite = time.time() + 8
                while fichier.stat().st_size < 1000:
                    if processus.poll() is not None or time.time() > limite:
                        processus.kill()
                        detail = processus.communicate()[1].decode("utf-8", "replace").strip().splitlines()
                        raise ErreurMicro(f"le micro ne s'ouvre pas ({detail[-1] if detail else 'pas de réponse'})")
                    time.sleep(0.05)
            except BaseException:
                fichier.unlink(missing_ok=True)
                raise
            self.processus, self.fichier, self.nouvelles = processus, fichier, time.time()
            threading.Thread(target=self._surveiller, args=(processus,), daemon=True).start()

    def _surveiller(self, processus) -> None:
        while self.processus is processus:
            if time.time() - self.nouvelles > SANS_NOUVELLES:
                self.annuler()
                return
            time.sleep(1)

    def _couper(self) -> Path | None:
        with self.verrou:
            processus, fichier = self.processus, self.fichier
            self.processus = self.fichier = None
            if not processus:
                return None
            try:
                processus.communicate(b"q", timeout=5)  # « q » : ffmpeg termine le fichier proprement
            except (subprocess.TimeoutExpired, OSError, ValueError):
                processus.kill()
                processus.wait()
            return fichier

    def annuler(self) -> None:
        fichier = self._couper()
        if fichier:
            fichier.unlink(missing_ok=True)

    def arreter(self) -> str:
        """Coupe le micro et rend le texte."""
        fichier = self._couper()
        if not fichier:
            raise ErreurMicro("le micro n'écoutait pas")
        try:
            if muet(fichier):
                return ""
            with self.ecriture:
                return nettoyer(self._transcrire(fichier))
        finally:
            fichier.unlink(missing_ok=True)

    def _transcrire(self, fichier: Path) -> str:
        # On se place dans le dossier du modèle : le « C: » d'un chemin Windows casserait le réglage du filtre.
        filtre = f"whisper=model={MODELE.name}:language=fr:queue=30:destination=-"
        resultat = subprocess.run([self._ffmpeg(), "-hide_banner", "-loglevel", "error", "-i", str(fichier), "-af", filtre, "-f", "null", os.devnull],
                                  cwd=MODELE.parent, capture_output=True, timeout=600, stdin=subprocess.DEVNULL, creationflags=SANS_FENETRE)  # fmt: skip
        if resultat.returncode:
            raise ErreurMicro("Whisper n'a pas pu écrire le texte")
        return resultat.stdout.decode("utf-8", "replace")
