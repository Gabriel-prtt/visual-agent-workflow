"""B-vaw : le petit serveur local, et les commandes que Claude utilise pour parler à la page.

    python bvaw.py serveur                      ouvre le serveur (http://localhost:4817)
    python bvaw.py attendre                     attend le prochain clic « Brainstorm » ou « Créer », l'affiche, s'arrête
    python bvaw.py dossier                      dit où sont rangés les workflows
    python bvaw.py lire <workflow>              affiche un workflow
    python bvaw.py importer plan.json           dessine un projet existant (format : voir Atelier.importer)
    python bvaw.py maj <workflow> <bloc> f.json change des champs d'un bloc ("-" à la place du bloc : le workflow)

Bibliothèque standard seulement. Le serveur n'écoute que cet ordinateur (127.0.0.1).
"""

import ast
import json
import os
import re
import secrets
import subprocess
import sys
import threading
import time
import unicodedata
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from urllib.parse import parse_qs, urlparse

from micro import ErreurMicro, Micro

ICI = Path(__file__).resolve().parent
PERSO = Path.home() / ".b-vaw"  # les données de chacun, hors du plugin : une mise à jour ne les efface pas
PORT = int(os.getenv("BVAW_PORT", "4817"))
ADRESSE = f"http://localhost:{PORT}"
TYPES = {".html": "text/html", ".css": "text/css", ".js": "text/javascript", ".svg": "image/svg+xml"}
CHAMPS_BLOC = ("nom", "objectif", "brief", "prompt", "code", "modele", "nombre", "fichiers")
TYPES_BLOC = ("agent", "sous-agent", "script")
MODELES = ("inherit", "haiku", "sonnet", "opus", "fable")
DOSSIERS_SECRETS = {".git", ".ssh", ".aws", ".gnupg"}
SECRETS = re.compile(
    r"^\.env|\.env(?![a-z0-9])"  # .env, .env.local, prod.env
    r"|\.(pem|key|pfx|p12|ppk|jks|keystore|kdbx)\W*$"  # clés et coffres
    r"|^id_(rsa|dsa|ecdsa|ed25519)|^(credentials|secrets?)\b"
    r"|^(\.git-credentials|\.npmrc|\.pypirc|[._]netrc|\.pgpass|\.htpasswd)"
    # api_key.txt ou token.json, mais pas token.py : du code peut parler de jetons sans en contenir
    r"|(^|[^a-z])(secrets?|credentials?|passwords?|passwd|tokens?|(api|private)[-_ ]?keys?|service[-_ ]?account|mots?[-_ ]de[-_ ]passe)"
    r"([^a-z].*)?\.(txt|json|ya?ml|toml|ini|cfg|conf|csv|xml|bak)\W*$",
    re.I,
)
# La page ne charge que ses propres fichiers, n'exécute aucun code glissé dans un texte, et ne s'affiche pas dans un autre site.
PROTECTION = ("default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; "
              "object-src 'none'; base-uri 'none'; frame-ancestors 'none'")  # fmt: skip
PREPARE = ".b-vaw/"  # début du chemin d'un fichier préparé par Claude, rangé dans exports/<workflow>/ et pas dans le projet
CHAMPS_WORKFLOW = ("nom", "objectif", "projet")
TAILLE_MAX = 5_000_000


class Refus(Exception):
    """Une demande que le serveur refuse, avec son code HTTP."""

    def __init__(self, code: int, message: str):
        super().__init__(message)
        self.code = code


def dossier_des_workflows() -> Path:
    """BVAW_DOSSIER, sinon le chemin écrit dans ~/.b-vaw/dossier.txt, sinon ~/.b-vaw/workflows."""
    choisi = os.getenv("BVAW_DOSSIER")
    note = PERSO / "dossier.txt"
    if not choisi and note.is_file():
        choisi = note.read_text(encoding="utf-8-sig").strip()
    return Path(choisi).expanduser() if choisi else PERSO / "workflows"


def montrer(fichier: Path) -> None:
    """Ouvre le dossier du fichier : ne lance jamais le fichier lui-même."""
    if sys.platform == "win32":
        subprocess.Popen(f'explorer /select,"{fichier}"')
    elif sys.platform == "darwin":
        subprocess.Popen(["open", "-R", str(fichier)])
    else:
        subprocess.Popen(["xdg-open", str(fichier.parent)])


def en_slug(nom: str) -> str:
    """« Veille du matin » → « veille-du-matin » : sert de nom de fichier."""
    ascii_ = unicodedata.normalize("NFKD", nom).encode("ascii", "ignore").decode().lower()
    slug = re.sub(r"[^a-z0-9]+", "-", ascii_).strip("-")[:60].strip("-")
    if not slug or re.fullmatch(r"con|prn|aux|nul|com\d|lpt\d", slug):  # noms interdits par Windows
        slug = f"workflow-{slug}".strip("-")
    return slug


def est_secret(racine: Path, fichier: Path) -> bool:
    """D'après les noms seulement : le contenu n'est pas examiné."""
    morceaux = fichier.relative_to(racine).parts
    dossiers = {m.lower() for m in (*racine.parts, *morceaux)}
    # « : » dans un nom désigne un flux caché sous Windows (prod.env::$DATA)
    return bool(dossiers & DOSSIERS_SECRETS) or any(":" in m for m in morceaux) or bool(SECRETS.search(fichier.name))


def verifier_champs(champs: dict) -> None:
    """Une valeur du mauvais type empêcherait la page de s'ouvrir."""
    for nom, valeur in champs.items():
        if nom == "fichiers":
            bon, attendu = isinstance(valeur, list) and all(isinstance(f, str) for f in valeur), "une liste de chemins"
        elif nom == "nombre":
            bon, attendu = type(valeur) is int and 1 <= valeur <= 20, "un entier de 1 à 20"
        elif nom == "modele":
            bon, attendu = valeur in MODELES, f"un de ces modèles : {', '.join(MODELES)}"
        else:
            bon, attendu = isinstance(valeur, str), "un texte"
        if not bon:
            raise Refus(400, f"« {nom} » doit être {attendu}")


class Atelier:
    """Les workflows sur le disque, et la file des demandes faites à Claude."""

    def __init__(self, dossier: Path):
        self.dossier = Path(dossier)
        self.dossier.mkdir(parents=True, exist_ok=True)
        self.fichier_file = self.dossier / ".demandes.json"
        self.verrou = threading.Condition(threading.RLock())
        self.file = self._lire_ou_rien(self.fichier_file, list) or []
        self.en_cours = None
        self.ecouteurs = 0
        self.derniere_ecoute = 0.0
        self.titulaire = None  # la conversation Claude qui reçoit les clics : la dernière qui a tapé /b-vaw

    # --- fichiers ---
    @staticmethod
    def _lire(chemin: Path):
        return json.loads(chemin.read_text(encoding="utf-8"))

    def _lire_ou_rien(self, chemin: Path, type_: type):
        """Un fichier abîmé est ignoré et signalé : il ne doit pas bloquer les autres."""
        if not chemin.exists():
            return None
        try:
            contenu = self._lire(chemin)
        except (OSError, ValueError):
            contenu = None
        if isinstance(contenu, type_):
            return contenu
        print(f"Fichier illisible, ignoré : {chemin}", file=sys.stderr, flush=True)
        return None

    @staticmethod
    def _ecrire(chemin: Path, contenu) -> None:
        texte = contenu if isinstance(contenu, str) else json.dumps(contenu, ensure_ascii=False, indent=2)
        provisoire = chemin.with_name(chemin.name + ".tmp")  # jamais de fichier à moitié écrit
        provisoire.write_text(texte, encoding="utf-8")
        os.replace(provisoire, chemin)

    def _chemin(self, slug: str) -> Path:
        if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", slug):
            raise Refus(400, "nom de workflow invalide")
        return self.dossier / f"{slug}.json"

    # --- workflows ---
    def liste(self) -> list[dict]:
        with self.verrou:
            fichiers = sorted(self.dossier.glob("*.json"), key=lambda f: f.stat().st_mtime, reverse=True)
            lus = [(f.stem, self._lire_ou_rien(f, dict)) for f in fichiers if not f.name.startswith(".")]
            return [{"slug": slug, "nom": w.get("nom", slug)} for slug, w in lus if w is not None]

    def lire(self, slug: str) -> dict:
        with self.verrou:
            chemin = self._chemin(slug)
            if not chemin.exists():
                raise Refus(404, f"workflow inconnu : {slug}")
            return self._lire(chemin)

    @staticmethod
    def _valider(workflow) -> None:
        if not isinstance(workflow, dict) or not isinstance(workflow.get("nom"), str) or not workflow["nom"].strip():
            raise Refus(400, "il faut un workflow avec un nom")
        for liste in ("blocs", "liens"):
            if not isinstance(workflow.get(liste), list) or not all(isinstance(e, dict) and e.get("id") for e in workflow[liste]):
                raise Refus(400, f"« {liste} » doit être une liste d'éléments avec un id")

    def creer(self, workflow: dict) -> dict:
        self._valider(workflow)
        with self.verrou:
            base = slug = en_slug(workflow["nom"])
            numero = 2
            while self._chemin(slug).exists():
                slug, numero = f"{base}-{numero}", numero + 1
            workflow = {**workflow, "slug": slug, "revision": 1}
            self._ecrire(self._chemin(slug), workflow)
            return workflow

    def enregistrer(self, slug: str, workflow: dict) -> dict:
        """La page envoie la révision qu'elle connaît : si Claude a écrit entre-temps, elle doit d'abord fusionner."""
        self._valider(workflow)
        with self.verrou:
            actuel = self.lire(slug)
            if workflow.get("revision") != actuel["revision"]:
                raise Refus(409, "le workflow a changé entre-temps")
            workflow = {**workflow, "slug": slug, "revision": actuel["revision"] + 1}
            self._ecrire(self._chemin(slug), workflow)
            return workflow

    def modifier(self, slug: str, bloc: str, champs: dict) -> dict:
        permis = CHAMPS_WORKFLOW if bloc == "-" else CHAMPS_BLOC
        inconnus = [c for c in champs if c not in permis] if isinstance(champs, dict) else ["?"]
        if inconnus:
            raise Refus(400, f"champs refusés : {', '.join(inconnus)} (permis : {', '.join(permis)})")
        verifier_champs(champs)
        with self.verrou:
            workflow = self.lire(slug)
            cible = workflow if bloc == "-" else next((b for b in workflow["blocs"] if b["id"] == bloc), None)
            if cible is None:
                raise Refus(404, f"bloc inconnu : {bloc}")
            champs = dict(champs)
            prompt, code = champs.pop("prompt", None), champs.pop("code", None)
            script = cible.get("type") == "script"
            if prompt and script:
                raise Refus(400, "ce bloc est un script : écris le vrai code Python et envoie-le dans « code », pas une fiche dans « prompt »")
            if code and not script:
                raise Refus(400, "ce bloc est un agent : envoie son prompt dans « prompt », pas « code »")
            cible.update(champs)
            if prompt is not None:
                self._ranger(workflow, cible, prompt, ".md")
            if code is not None:
                self._ranger(workflow, cible, code, ".py")
            return self.enregistrer(slug, workflow)

    # --- fichiers préparés par Claude ---
    def _preparation(self, slug: str) -> Path:
        self._chemin(slug)  # refuse un nom invalide
        return self.dossier.parent / "exports" / slug

    def _ranger(self, workflow: dict, bloc: dict, texte: str, fin: str) -> None:
        """Un agent devient un fichier .md, un script un fichier .py, relié au bloc en premier : la page montre le fichier."""
        if not isinstance(texte, str):
            raise Refus(400, "le contenu doit être un texte")
        bloc["prompt"] = ""
        if not texte.strip():
            return
        if fin == ".py":
            try:
                ast.parse(texte)
            except (SyntaxError, ValueError) as erreur:
                raise Refus(400, f"ce n'est pas du code Python valide : {erreur}") from None
        dossier = self._preparation(workflow["slug"])
        dossier.mkdir(parents=True, exist_ok=True)
        relies = {f for b in workflow["blocs"] if b is not bloc for f in b.get("fichiers") or []}
        actuels = bloc.get("fichiers") or []
        miens = [f for f in actuels if f.startswith(PREPARE) and f.endswith(fin)][:1]
        libres = [f for f in sorted(dossier.glob(f"*{fin}")) if PREPARE + f.name not in relies]
        # Claude a parfois déjà écrit ce fichier lui-même : on le relie, sans en faire un double.
        fichier = next((f for f in libres if f.read_text(encoding="utf-8-sig", errors="replace").strip() == texte.strip()), None)
        if fichier is None:
            nom = re.sub(r"^\d+[a-z]?-", "", en_slug(bloc["nom"]))  # « 2b. Tri » → « tri »
            if fin == ".py":  # un nom que Python peut importer
                nom = re.sub(r"^(?=\d)", "script_", nom.replace("-", "_"))
            fichier = dossier / (Path(miens[0]).name if miens else nom + fin)
            numero = 2
            while not miens and fichier.exists():
                fichier, numero = dossier / f"{nom}{'_' if fin == '.py' else '-'}{numero}{fin}", numero + 1
            self._ecrire(fichier, texte)
        lien = PREPARE + fichier.name
        # Une ancienne fiche .md n'a plus sa place sur un script : elle reste sur le disque, mais n'est plus reliée.
        retires = {lien, *miens, *(f for f in actuels if fin == ".py" and f.startswith(PREPARE) and f.endswith(".md"))}
        bloc["fichiers"] = [lien, *(f for f in actuels if f not in retires)]

    def jeter(self, slug: str) -> None:
        """Rien n'est effacé : le fichier part dans workflows/corbeille/."""
        with self.verrou:
            chemin = self._chemin(slug)
            self.lire(slug)
            corbeille = self.dossier / "corbeille"
            corbeille.mkdir(exist_ok=True)
            os.replace(chemin, corbeille / f"{slug}-{time.strftime('%Y%m%d-%H%M%S')}.json")
            self.file = [d for d in self.file if d["workflow"] != slug]
            self._ecrire(self.fichier_file, self.file)

    # --- fichiers du projet dessiné ---
    @staticmethod
    def _dans_le_projet(projet: str, chemin: str) -> Path:
        if not projet or not Path(projet).is_dir():
            raise Refus(400, "indique d'abord le dossier du projet dans les réglages du workflow")
        racine = Path(projet).resolve()
        fichier = (racine / chemin).resolve()
        if not fichier.is_relative_to(racine):
            raise Refus(403, "ce fichier est en dehors du projet")
        if est_secret(racine, fichier):
            raise Refus(403, "ce fichier peut contenir des secrets : je ne l'ouvre pas")
        if not fichier.is_file():
            raise Refus(404, f"fichier introuvable : {chemin}")
        return fichier

    def fichier(self, slug: str, chemin: str) -> Path:
        """Seulement un fichier relié à un bloc de ce workflow, et rangé dans son projet."""
        workflow = self.lire(slug)
        if not any(chemin in (b.get("fichiers") or []) for b in workflow["blocs"]):
            raise Refus(403, "ce fichier n'est relié à aucun bloc")
        if chemin.startswith(PREPARE):
            return self._dans_le_projet(str(self._preparation(slug)), chemin.removeprefix(PREPARE))
        return self._dans_le_projet(workflow.get("projet", ""), chemin)

    def lire_fichier(self, slug: str, chemin: str) -> dict:
        fichier = self.fichier(slug, chemin)
        if fichier.stat().st_size > 1_000_000:
            raise Refus(413, "fichier trop gros pour être affiché ici")
        return {"chemin": str(fichier), "texte": fichier.read_text(encoding="utf-8-sig", errors="replace")}

    def importer(self, plan: dict) -> dict:
        """Dessine un projet existant. Rien n'est écrit dans ce projet.

        {"nom", "objectif", "projet": "C:/…", "blocs": [{"cle", "type": agent|sous-agent|script, "nom", "objectif",
         "modele"?, "nombre"?, "fichiers": ["chemin/dans/le/projet.py"]}], "liens": [{"de", "vers", "texte"?, "retour"?, "max"?}]}
        Le départ, le résultat et leurs flèches s'ajoutent seuls."""
        if not isinstance(plan, dict) or not isinstance(plan.get("blocs"), list) or not plan["blocs"]:
            raise Refus(400, "il faut au moins un bloc")
        projet, erreurs, ids, blocs = str(plan.get("projet") or ""), [], {}, []
        for b in plan["blocs"]:
            if not isinstance(b, dict):
                raise Refus(400, "chaque bloc doit être un objet")
            cle, type_ = b.get("cle"), b.get("type")
            if not cle or cle in ids or type_ not in TYPES_BLOC or not b.get("nom"):
                erreurs.append(f"bloc invalide ou en double : {cle} (type {type_})")
                continue
            ids[cle] = secrets.token_hex(4)
            try:
                verifier_champs({c: b[c] for c in ("nom", "objectif", "modele", "nombre", "fichiers") if c in b})
            except Refus as refus:
                erreurs.append(f"{cle} : {refus}")
                continue
            for chemin in b.get("fichiers", []):
                try:
                    self._dans_le_projet(projet, chemin)
                except Refus as refus:
                    erreurs.append(f"{cle} : {refus}")
            blocs.append({"id": ids[cle], "type": type_, "nom": b["nom"], "objectif": b.get("objectif", ""), "brief": "", "prompt": "",
                          "modele": b.get("modele", "inherit"), "nombre": b.get("nombre", 1), "fichiers": b.get("fichiers", []),
                          "typeChoisi": True, "x": 0, "y": 0})  # fmt: skip
        liens = []
        for li in plan.get("liens", []):
            if li.get("de") not in ids or li.get("vers") not in ids:
                erreurs.append(f"flèche vers un bloc inconnu : {li.get('de')} → {li.get('vers')}")
                continue
            lien = {"id": secrets.token_hex(4), "de": ids[li["de"]], "vers": ids[li["vers"]], "texte": li.get("texte", "")}
            if li.get("retour"):
                lien |= {"retour": True, "max": li.get("max")}
            liens.append(lien)
        if self._tourne_en_rond(ids.values(), liens):
            erreurs.append("les flèches tournent en rond : une flèche qui revient en arrière doit avoir retour: true et un max")
        if erreurs:
            raise Refus(400, " ; ".join(erreurs))
        depart, resultat = ({"id": secrets.token_hex(4), "type": t, "nom": n, "objectif": "", "brief": "", "prompt": "", "modele": "inherit",
                             "nombre": 1, "typeChoisi": True, "x": 0, "y": 0} for t, n in (("depart", "Départ"), ("resultat", "Résultat")))  # fmt: skip
        avant = [li for li in liens if not li.get("retour")]
        for b in blocs:
            if not any(li["vers"] == b["id"] for li in avant):
                liens.append({"id": secrets.token_hex(4), "de": depart["id"], "vers": b["id"]})
            if not any(li["de"] == b["id"] for li in avant):
                liens.append({"id": secrets.token_hex(4), "de": b["id"], "vers": resultat["id"]})
        return self.creer({"nom": plan.get("nom") or "Mon projet", "objectif": plan.get("objectif", ""), "projet": projet,
                           "blocs": [depart, *blocs, resultat], "liens": liens, "aRanger": True})  # fmt: skip

    @staticmethod
    def _tourne_en_rond(ids, liens: list[dict]) -> bool:
        restants = set(ids)
        avant = [(li["de"], li["vers"]) for li in liens if not li.get("retour")]
        while True:
            libres = {i for i in restants if not any(de in restants and vers == i for de, vers in avant)}
            if not libres:
                return bool(restants)
            restants -= libres

    def garder_image(self, slug: str, svg: str) -> None:
        self.lire(slug)
        if not isinstance(svg, str) or not svg.startswith("<svg"):
            raise Refus(400, "image SVG attendue")
        self._ecrire(self._chemin(slug).with_suffix(".svg"), svg)

    # --- demandes à Claude ---
    def demander(self, demande: dict) -> dict:
        if demande.get("type") not in ("brainstorm", "workflow", "creer"):
            raise Refus(400, "type de demande inconnu")
        with self.verrou:
            workflow = self.lire(str(demande.get("workflow")))
            bloc = demande.get("bloc") if demande["type"] == "brainstorm" else None
            trouve = next((b for b in workflow["blocs"] if b["id"] == bloc), None)
            if demande["type"] == "brainstorm" and trouve is None:
                raise Refus(404, "bloc inconnu")
            propre = {"type": demande["type"], "workflow": workflow["slug"], "bloc": bloc,
                      "nom": trouve["nom"] if trouve else workflow["nom"]}  # fmt: skip
            for deja in self.file:  # deux clics = une seule demande
                if all(deja[c] == propre[c] for c in ("type", "workflow", "bloc")):
                    return deja
            propre["id"] = f"{time.time_ns():x}"
            self.file.append(propre)
            self._ecrire(self.fichier_file, self.file)
            self.verrou.notify_all()
            return propre

    def attendre(self, duree: float, qui: str = "", premiere: bool = False) -> dict | None:
        """Rend la première demande sans l'enlever : elle ne part de la file qu'avec prendre().
        Une seule conversation écoute : la dernière arrivée prend la place de l'ancienne."""
        with self.verrou:
            if premiere or self.titulaire is None:
                self.titulaire = qui
                self.verrou.notify_all()
            if qui != self.titulaire:
                return {"type": "remplace"}
            self.ecouteurs += 1
            self.en_cours = None  # Claude écoute de nouveau : il a fini la précédente
            try:
                self.verrou.wait_for(lambda: self.file or qui != self.titulaire, timeout=duree)
                if qui != self.titulaire:
                    return {"type": "remplace"}
                return self.file[0] if self.file else None
            finally:
                self.ecouteurs -= 1
                self.derniere_ecoute = time.time()

    def prendre(self, identifiant: str) -> None:
        with self.verrou:
            demande = next((d for d in self.file if d["id"] == identifiant), None)
            if demande is None:
                raise Refus(404, "demande déjà prise")
            self.file.remove(demande)
            self._ecrire(self.fichier_file, self.file)
            self.en_cours = demande
            self.derniere_ecoute = 0.0

    def etat(self, slug: str | None) -> dict:
        with self.verrou:
            ecoute = self.ecouteurs > 0 or time.time() - self.derniere_ecoute < 3
            revision = self.lire(slug)["revision"] if slug else None
            return {"revision": revision, "ecoute": ecoute, "en_cours": self.en_cours, "file": self.file}


class Requete(BaseHTTPRequestHandler):
    atelier: Atelier
    micro: Micro
    protocol_version = "HTTP/1.1"

    def log_message(self, *args):
        pass

    def _repondre(self, code: int, corps: bytes, type_: str) -> None:
        self.send_response(code)
        self.send_header("Content-Type", f"{type_}; charset=utf-8")
        self.send_header("Content-Length", str(len(corps)))
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        self.send_header("Content-Security-Policy", PROTECTION)
        self.end_headers()
        self.wfile.write(corps)

    def _json(self, contenu, code: int = 200) -> None:
        self._repondre(code, json.dumps(contenu, ensure_ascii=False).encode(), "application/json")

    def _exiger_json(self) -> None:
        """Le type JSON oblige un autre site à demander la permission au navigateur, qui la refuse. Vaut aussi pour les lectures."""
        if self.headers.get("Content-Type", "").split(";")[0] != "application/json":
            raise Refus(415, "JSON attendu")

    def _corps(self):
        taille = int(self.headers.get("Content-Length") or 0)
        if taille > TAILLE_MAX:
            self.close_connection = True
            raise Refus(413, "trop gros")
        brut = self.rfile.read(taille)
        self._exiger_json()
        try:
            return json.loads(brut)
        except ValueError:
            raise Refus(400, "JSON illisible") from None

    def _traiter(self) -> None:
        try:
            if (self.headers.get("Host") or "").split(":")[0] not in ("localhost", "127.0.0.1"):
                self.close_connection = True
                raise Refus(403, "accès local seulement")
            adresse = urlparse(self.path)
            morceaux = [m for m in adresse.path.split("/") if m]
            if morceaux[:1] == ["api"]:
                corps = self._exiger_json() if self.command == "GET" else self._corps()
                self._json(self._api(self.command, morceaux[1:], parse_qs(adresse.query), corps))
            elif self.command == "GET":
                self._fichier(adresse.path)
            else:
                self.close_connection = True
                raise Refus(405, "refusé")
        except Refus as refus:
            self._json({"erreur": str(refus)}, refus.code)
        except ErreurMicro as erreur:
            self._json({"erreur": str(erreur)}, 409)
        except (ConnectionError, TimeoutError):
            self.close_connection = True
        except Exception as erreur:  # une panne ne doit pas couper la page sans explication
            print(f"Erreur : {type(erreur).__name__} : {erreur}", file=sys.stderr, flush=True)
            self.close_connection = True
            self._json({"erreur": f"{type(erreur).__name__} : {erreur}"}, 500)

    do_GET = do_POST = do_PUT = do_DELETE = _traiter

    def _fichier(self, chemin: str) -> None:
        racine = ICI / "interface"
        fichier = (racine / (chemin.lstrip("/") or "index.html")).resolve()
        if not fichier.is_relative_to(racine) or not fichier.is_file() or fichier.suffix not in TYPES:
            raise Refus(404, "introuvable")
        self._repondre(200, fichier.read_bytes(), TYPES[fichier.suffix])

    def _api(self, methode: str, chemin: list[str], params: dict, corps):
        a = self.atelier
        match (methode, *chemin):
            case ("GET", "ping"):
                return {"bvaw": True}
            case ("GET", "workflows"):
                return a.liste()
            case ("POST", "workflows"):
                return a.creer(corps)
            case ("GET", "workflows", slug):
                return a.lire(slug)
            case ("PUT", "workflows", slug):
                return a.enregistrer(slug, corps)
            case ("DELETE", "workflows", slug):
                a.jeter(slug)
                return {"ok": True}
            case ("POST", "workflows", slug, "image"):
                a.garder_image(slug, corps.get("svg"))
                return {"ok": True}
            case ("POST", "workflows", slug, "blocs", bloc):
                return a.modifier(slug, bloc, corps)
            case ("POST", "importer"):
                return a.importer(corps)
            case ("GET", "workflows", slug, "fichier"):
                return a.lire_fichier(slug, params.get("chemin", [""])[0])
            case ("POST", "workflows", slug, "montrer"):
                montrer(a.fichier(slug, corps.get("chemin", "")))
                return {"ok": True}
            case ("GET", "etat"):
                self.micro.nouvelles = time.time()  # la page est toujours là
                return a.etat(params.get("workflow", [None])[0])
            case ("POST", "demandes"):
                return a.demander(corps)
            case ("POST", "micro", "demarrer"):
                self.micro.demarrer()
                return {"ok": True}
            case ("POST", "micro", "arreter"):
                return {"texte": self.micro.arreter()}
            case ("POST", "micro", "annuler"):
                self.micro.annuler()
                return {"ok": True}
            case ("GET", "attendre"):
                return {"demande": a.attendre(20, params.get("qui", [""])[0], "premiere" in params)}
            case ("POST", "demandes", identifiant, "prise"):
                a.prendre(identifiant)
                return {"ok": True}
        raise Refus(404, "adresse inconnue")


class Serveur(ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = False  # sous Windows, True laisserait deux serveurs sur le même port


def creer_serveur(dossier: Path, port: int, micro: Micro | None = None) -> ThreadingHTTPServer:
    return Serveur(("127.0.0.1", port), type("RequeteLiee", (Requete,), {"atelier": Atelier(dossier), "micro": micro or Micro()}))


# --- côté Claude ---
def appeler(methode: str, chemin: str, corps=None, delai: float = 10):
    donnees = None if corps is None else json.dumps(corps).encode()
    demande = urllib.request.Request(f"http://127.0.0.1:{PORT}/api/{chemin}", donnees, {"Content-Type": "application/json"}, method=methode)
    ouvreur = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    try:
        with ouvreur.open(demande, timeout=delai) as reponse:
            return json.load(reponse)
    except urllib.error.HTTPError as erreur:
        raise SystemExit(f"Refusé : {json.load(erreur).get('erreur')}") from None


def afficher(contenu) -> None:
    print(json.dumps(contenu, ensure_ascii=False, indent=2), flush=True)


def attendre() -> None:
    echecs, qui, premiere = 0, secrets.token_hex(4), "&premiere=1"
    while True:
        try:
            demande = appeler("GET", f"attendre?qui={qui}{premiere}", delai=30)["demande"]
            echecs, premiere = 0, ""
        except OSError:
            echecs += 1
            if echecs >= 3:
                raise SystemExit("Le serveur B-vaw est fermé. Relance : python bvaw.py serveur") from None
            time.sleep(2)
            continue
        if demande and demande["type"] == "remplace":
            print("Une autre conversation écoute B-vaw maintenant.")
            return
        if demande:
            appeler("POST", f"demandes/{demande['id']}/prise", {})
            afficher(demande)
            return


def main(arguments: list[str]) -> None:
    for flux in (sys.stdout, sys.stderr):
        flux.reconfigure(encoding="utf-8")
    match arguments:
        case ["serveur"]:
            try:
                serveur = creer_serveur(dossier_des_workflows(), PORT)
            except OSError:
                try:
                    if appeler("GET", "ping").get("bvaw"):
                        print(f"B-vaw est déjà ouvert : {ADRESSE}")
                        return
                except (OSError, ValueError, AttributeError):
                    pass
                raise SystemExit(f"Le port {PORT} est pris par un autre programme. Choisis-en un autre avec BVAW_PORT.") from None
            print(f"B-vaw est ouvert : {ADRESSE}", flush=True)
            try:
                serveur.serve_forever()
            except KeyboardInterrupt:
                pass
        case ["dossier"]:
            print(dossier_des_workflows())
        case ["attendre"]:
            attendre()
        case ["lire", slug]:
            afficher(appeler("GET", f"workflows/{slug}"))
        case ["importer", fichier]:
            workflow = appeler("POST", "importer", json.loads(Path(fichier).read_text(encoding="utf-8-sig")))
            print(f"Dessiné : {ADRESSE}/#{workflow['slug']}")
        case ["maj", slug, bloc, fichier]:
            champs = json.loads(Path(fichier).read_text(encoding="utf-8-sig"))
            appeler("POST", f"workflows/{slug}/blocs/{bloc}", champs)
            print(f"Mis à jour : {', '.join(champs)}")
        case _:
            raise SystemExit(__doc__)


if __name__ == "__main__":
    main(sys.argv[1:])
