"""Tests de la dictée, sans micro ni Whisper."""

import sys
import tempfile
import unittest
import wave
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugin" / "skills" / "b-vaw"))
import micro


class TestMicro(unittest.TestCase):
    def test_nettoyer(self):
        self.assertEqual(micro.nettoyer("Je veux un soix-jean\nqui lit.\n"), "Je veux un sous-agent qui lit.")
        self.assertEqual(micro.nettoyer("Sous agent et sous agents, un sous-agent."), "Sous-agent et sous-agents, un sous-agent.")
        self.assertEqual(micro.nettoyer("Un agent sous pression."), "Un agent sous pression.")
        self.assertEqual(micro.nettoyer("Sous-titrage ST' 501\n"), "")

    def test_silence(self):
        with tempfile.TemporaryDirectory() as dossier:
            for octets, attendu in ((b"\x00\x00" * 100, True), (b"\x00\x20" * 100, False), (b"", True)):
                fichier = Path(dossier) / "a.wav"
                with wave.open(str(fichier), "wb") as son:
                    son.setparams((1, 2, 16000, 0, "NONE", ""))
                    son.writeframes(octets)
                self.assertEqual(micro.muet(fichier), attendu)

    def test_arreter_sans_ecouter(self):
        with self.assertRaises(micro.ErreurMicro):
            micro.Micro().arreter()
        micro.Micro().annuler()  # sans effet


if __name__ == "__main__":
    unittest.main()
