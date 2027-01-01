"""Tests du serveur : python -m unittest discover tests"""

import contextlib
import http.client
import io
import json
import os
import sys
import tempfile
import threading
import unittest
import urllib.request
from pathlib import Path
from unittest import mock

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "plugin" / "skills" / "b-vaw"))
import bvaw

BLOC = {"id": "b1", "type": "agent", "nom": "Synthèse"}


def workflow(nom="Mon Agent été"):
    return {"nom": nom, "blocs": [dict(BLOC)], "liens": []}


class TestAtelier(unittest.TestCase):
    def setUp(self):
        dossier = tempfile.TemporaryDirectory()
        self.addCleanup(dossier.cleanup)
        self.dossier = Path(dossier.name) / "workflows"
        self.a = bvaw.Atelier(self.dossier)

    def test_noms_de_fichiers(self):
        self.assertEqual(self.a.creer(workflow())["slug"], "mon-agent-ete")
        self.assertEqual(self.a.creer(workflow())["slug"], "mon-agent-ete-2")
        self.assertEqual(bvaw.en_slug("../../x"), "x")
        self.assertEqual(bvaw.en_slug("CON"), "workflow-con")
        self.assertEqual(bvaw.en_slug("!!!"), "workflow")
        for mauvais in ("../x", "a/b", "", "a."):
            with self.assertRaises(bvaw.Refus):
                self.a.lire(mauvais)

    def test_claude_ecrit_pendant_que_la_page_modifie(self):
        w = self.a.creer(workflow())
        self.a.modifier(w["slug"], "b1", {"prompt": "<role>"})
        with self.assertRaises(bvaw.Refus) as refus:
            self.a.enregistrer(w["slug"], w)
        self.assertEqual(refus.exception.code, 409)
        self.assertEqual(self.a.lire(w["slug"])["blocs"][0]["prompt"], "")

    def test_un_prompt_devient_un_fichier_relie(self):
        w = workflow()
        w["blocs"] = [{**BLOC, "nom": "Été", "fichiers": ["a.py"]}, {**BLOC, "id": "b2", "nom": "Été"}]
        slug = self.a.creer(w)["slug"]
        exports = self.dossier.parent / "exports" / slug
        fichiers = lambda n: self.a.lire(slug)["blocs"][n].get("fichiers")
        self.a.modifier(slug, "b1", {"prompt": "<role>é"})
        self.assertEqual((fichiers(0), self.a.lire(slug)["blocs"][0]["prompt"]), ([".b-vaw/ete.md", "a.py"], ""))
        self.assertEqual(self.a.lire_fichier(slug, ".b-vaw/ete.md")["texte"], "<role>é")
        self.a.modifier(slug, "b2", {"prompt": "autre"})  # même nom de bloc : l'autre fichier n'est pas écrasé
        self.assertEqual(fichiers(1), [".b-vaw/ete-2.md"])
        self.a.modifier(slug, "b1", {"prompt": "corrigé"})
        self.assertEqual((fichiers(0), len(list(exports.iterdir()))), ([".b-vaw/ete.md", "a.py"], 2))
        (exports / "deja.md").write_text("fait par Claude\n", encoding="utf-8")
        self.a.modifier(slug, "b2", {"prompt": "fait par Claude"})
        self.assertEqual(fichiers(1), [".b-vaw/deja.md"])
        w = self.a.lire(slug)
        w["blocs"][0]["fichiers"].append(".b-vaw/../../workflows/x.json")
        self.a.enregistrer(slug, w)
        with self.assertRaises(bvaw.Refus):
            self.a.lire_fichier(slug, ".b-vaw/../../workflows/x.json")

    def test_un_script_devient_un_fichier_python(self):
        w = workflow()
        w["blocs"] = [{**BLOC, "type": "script", "nom": "2b. Mon tri", "fichiers": [".b-vaw/fiche.md", "a.py"]}, {**BLOC, "id": "b2", "type": "agent"}]
        slug = self.a.creer(w)["slug"]
        for bloc, champs in (("b1", {"prompt": "une fiche"}), ("b1", {"code": "ceci n'est pas du code"}), ("b2", {"code": "x = 1"})):
            with self.assertRaises(bvaw.Refus):
                self.a.modifier(slug, bloc, champs)
        self.a.modifier(slug, "b1", {"code": "x = 1\n"})
        self.assertEqual(self.a.lire(slug)["blocs"][0]["fichiers"], [".b-vaw/mon_tri.py", "a.py"])
        self.a.modifier(slug, "b1", {"code": "x = 2\n"})
        self.assertEqual(self.a.lire(slug)["blocs"][0]["fichiers"], [".b-vaw/mon_tri.py", "a.py"])
        self.assertEqual(self.a.lire_fichier(slug, ".b-vaw/mon_tri.py")["texte"], "x = 2\n")
        self.assertNotIn("code", self.a.lire(slug)["blocs"][0])

    def test_champ_inconnu_refuse(self):
        w = self.a.creer(workflow())
        for champs in ({"id": "x"}, {"type": "script"}, ["prompt"]):
            with self.assertRaises(bvaw.Refus):
                self.a.modifier(w["slug"], "b1", champs)

    def test_mauvais_type_refuse(self):
        w = self.a.creer(workflow())
        for champs in ({"objectif": None}, {"fichiers": "a.py"}, {"fichiers": [1]}, {"nombre": "3"}, {"nombre": True}, {"nombre": 0}, {"modele": "gpt"}):
            with self.assertRaises(bvaw.Refus, msg=champs):
                self.a.modifier(w["slug"], "b1", champs)
            with self.assertRaises(bvaw.Refus, msg=champs):
                self.a.importer({"nom": "x", "blocs": [{"cle": "a", "type": "agent", "nom": "A", **champs}]})
        self.a.modifier(w["slug"], "b1", {"objectif": "", "fichiers": [], "nombre": 20, "modele": "opus"})

    def test_un_fichier_abime_ne_bloque_pas_les_autres(self):
        self.a.creer(workflow())
        (self.dossier / "casse.json").write_text("{", encoding="utf-8")
        (self.dossier / "liste.json").write_text("[]", encoding="utf-8")
        (self.dossier / ".demandes.json").write_text("{", encoding="utf-8")
        with contextlib.redirect_stderr(io.StringIO()) as erreurs:
            a = bvaw.Atelier(self.dossier)
            self.assertEqual([w["slug"] for w in a.liste()], ["mon-agent-ete"])
        self.assertIn("casse.json", erreurs.getvalue())
        self.assertEqual(a.file, [])

    def test_fichiers_de_secrets_refuses(self):
        projet = self.dossier / "projet"
        secrets = (".env", ".env.local", "prod.env", "config.env", "api_key.txt", "secret_key.txt", "token.json", "my_credentials.json", "client_secret_12.json",
                   "service-account.json", "mot_de_passe.txt", ".npmrc", ".netrc", ".pypirc", ".git-credentials", "id_rsa", "id_ecdsa", "cle.key",
                   "cert.p12", "credentials.json", ".git/config", "sous/.ssh/config")  # fmt: skip
        normaux = ("token.py", "tokenizer.json", "environment.py", "agents/secretaire.md", "keyboard.js", "package.json", ".gitignore")
        for nom in secrets + normaux:
            (projet / nom).parent.mkdir(parents=True, exist_ok=True)
            (projet / nom).write_text("x")
        for nom in secrets:
            with self.assertRaises(bvaw.Refus, msg=nom) as refus:
                self.a._dans_le_projet(str(projet), nom)
            self.assertEqual(refus.exception.code, 403, nom)
        for nom in normaux:
            self.assertTrue(self.a._dans_le_projet(str(projet), nom).is_file(), nom)

    def test_file_des_demandes(self):
        slug = self.a.creer(workflow())["slug"]
        d = self.a.demander({"type": "brainstorm", "workflow": slug, "bloc": "b1"})
        self.assertEqual(self.a.demander({"type": "brainstorm", "workflow": slug, "bloc": "b1"}), d)
        self.assertEqual(self.a.attendre(0), d)
        self.assertEqual(self.a.attendre(0), d, "pas encore prise : elle reste")
        self.assertEqual(bvaw.Atelier(self.dossier).file, [d], "gardée si le serveur redémarre")
        self.a.prendre(d["id"])
        etat = self.a.etat(slug)
        self.assertEqual((etat["file"], etat["en_cours"], etat["ecoute"]), ([], d, False))
        self.assertIsNone(self.a.attendre(0))
        self.assertIsNone(self.a.etat(slug)["en_cours"])

    def test_importer_et_lire_un_fichier(self):
        projet = self.dossier / "projet"
        projet.mkdir()
        (projet / "a.py").write_text("print('é')", encoding="utf-8")
        (projet / ".env").write_text("CLE=1")
        (self.dossier / "dehors.py").write_text("x")
        blocs = [{"cle": "a", "type": "script", "nom": "A", "fichiers": ["a.py"]}, {"cle": "b", "type": "agent", "nom": "B"}]
        plan = {"nom": "Bot", "projet": str(projet), "blocs": blocs, "liens": [{"de": "a", "vers": "b"}, {"de": "b", "vers": "a", "retour": True, "max": 1}]}
        w = self.a.importer(plan)
        self.assertEqual((len(w["blocs"]), len(w["liens"])), (4, 4))
        self.assertEqual(self.a.lire_fichier("bot", "a.py")["texte"], "print('é')")
        with self.assertRaises(bvaw.Refus):
            self.a.lire_fichier("bot", ".env")  # relié à aucun bloc
        for mauvais in (".env", "../dehors.py", "absent.py", str(self.dossier / "dehors.py")):
            with self.assertRaises(bvaw.Refus, msg=mauvais):
                self.a.importer({**plan, "blocs": [{**blocs[0], "fichiers": [mauvais]}, blocs[1]]})
        with self.assertRaises(bvaw.Refus):
            self.a.importer({**plan, "liens": [{"de": "a", "vers": "b"}, {"de": "b", "vers": "a"}]})

    def test_la_derniere_conversation_prend_la_place(self):
        self.assertIsNone(self.a.attendre(0, "un", True))
        self.assertIsNone(self.a.attendre(0, "deux", True))
        self.assertEqual(self.a.attendre(0, "un"), {"type": "remplace"})
        self.assertIsNone(self.a.attendre(0, "deux"))

    def test_jeter_garde_une_copie(self):
        slug = self.a.creer(workflow())["slug"]
        self.a.jeter(slug)
        self.assertEqual(self.a.liste(), [])
        self.assertEqual(len(list((self.dossier / "corbeille").iterdir())), 1)


class TestDossier(unittest.TestCase):
    def test_ou_sont_les_workflows(self):
        with tempfile.TemporaryDirectory() as d, mock.patch.object(bvaw, "PERSO", Path(d)), mock.patch.dict(os.environ):
            os.environ.pop("BVAW_DOSSIER", None)
            self.assertEqual(bvaw.dossier_des_workflows(), Path(d) / "workflows")
            (Path(d) / "dossier.txt").write_text("C:/ailleurs/schémas\n", encoding="utf-8")
            self.assertEqual(bvaw.dossier_des_workflows(), Path("C:/ailleurs/schémas"))
            os.environ["BVAW_DOSSIER"] = "D:/autre"
            self.assertEqual(bvaw.dossier_des_workflows(), Path("D:/autre"))


class TestServeur(unittest.TestCase):
    def setUp(self):
        dossier = tempfile.TemporaryDirectory()
        self.addCleanup(dossier.cleanup)
        self.serveur = bvaw.creer_serveur(Path(dossier.name), 0)
        threading.Thread(target=self.serveur.serve_forever, daemon=True).start()
        self.addCleanup(self.serveur.server_close)
        self.addCleanup(self.serveur.shutdown)

    def demander(self, methode, chemin, corps=None, **entetes):
        c = http.client.HTTPConnection("127.0.0.1", self.serveur.server_port, timeout=5)
        self.addCleanup(c.close)
        c.request(methode, chemin, None if corps is None else json.dumps(corps), {"Content-Type": "application/json", **entetes})
        r = c.getresponse()
        return r.status, r.read()

    def test_page_et_api(self):
        self.assertEqual(self.demander("GET", "/")[0], 200)
        code, corps = self.demander("POST", "/api/workflows", workflow())
        self.assertEqual((code, json.loads(corps)["revision"]), (200, 1))
        self.assertEqual(self.demander("POST", "/api/workflows", {"nom": "x"})[0], 400)

    def test_acces_refuses(self):
        self.assertEqual(self.demander("GET", "/api/workflows", Host="mechant.com")[0], 403)
        self.assertEqual(self.demander("POST", "/api/workflows", workflow(), **{"Content-Type": "text/plain"})[0], 415)
        for chemin in ("/../bvaw.py", "/..%5cbvaw.py", "//etc/passwd", "/C:/Windows/win.ini"):
            self.assertEqual(self.demander("GET", chemin)[0], 404, chemin)

    def test_un_autre_site_ne_prend_pas_l_ecoute(self):
        atelier = self.serveur.RequestHandlerClass.atelier
        atelier.attendre(0, "claude", True)
        # Une image ou un lien d'un autre site : une lecture simple, sans le type JSON.
        self.assertEqual(self.demander("GET", "/api/attendre?qui=pirate&premiere=1", **{"Content-Type": "text/plain"})[0], 415)
        self.assertEqual(atelier.titulaire, "claude")

    def test_la_page_ne_s_affiche_pas_dans_un_autre_site(self):
        with urllib.request.urlopen(f"http://127.0.0.1:{self.serveur.server_port}/", timeout=5) as r:
            self.assertIn("frame-ancestors 'none'", r.headers["Content-Security-Policy"])


if __name__ == "__main__":
    unittest.main()
