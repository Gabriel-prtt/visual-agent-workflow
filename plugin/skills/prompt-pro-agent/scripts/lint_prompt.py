#!/usr/bin/env python3
"""Contrôle un prompt système .md : en-tête, blocs, crochets oubliés, règles anti-hallucination et anti-injection.

Usage : python lint_prompt.py nom-de-l-agent.md [--leger] [--sans-entete]
  --leger        tâche simple : <contexte> et <gestion_erreurs> facultatifs
  --sans-entete  chatbot ou API : pas d'en-tête Claude Code
Code de sortie : 0 si aucune erreur, 1 sinon, 2 si lecture impossible.
"""
import re
import sys
from pathlib import Path

REQUIS = ["role", "instructions", "limites", "traitement_des_entrees", "format_sortie"]
REQUIS_COMPLET = REQUIS + ["contexte", "gestion_erreurs"]
# Débuts des crochets du modèle de SKILL.md : s'il en reste un, c'est un oubli certain.
MODELE = ("nom-de-l-agent", "ce que fait l'agent", "outils nécessaires", "rôle précis", "faits fixes",
          "ce que l'agent fait", "limites propres", "message de repli", "format imposé")
NEGATION = r"(?:\bjamais\b|\bpas\b|\brien\b|\baucune?\b|\binterdi\w*|\bsans\b|\bn['’]|\bne\b)"


def bloc(texte, nom):
    m = re.search(rf"<{nom}>(.*?)</{nom}>", texte, re.S)
    return m.group(1) if m else None


def lire_entete(texte):
    """Renvoie ({clé: valeur}, corps), ou (None, texte) sans en-tête valide."""
    m = re.match(r"---[ \t]*\n(.*?)\n---[ \t]*(?:\n|$)", texte, re.S)
    if not m:
        return None, texte
    champs, cle = {}, None
    for ligne in m.group(1).splitlines():
        k = re.match(r"([A-Za-z][\w-]*):(?:[ \t]+(.*))?$", ligne)
        if k:
            cle = k.group(1)
            champs[cle] = (k.group(2) or "").strip()
        elif cle and ligne.strip():
            champs[cle] += "\n" + ligne.strip()
    return champs, texte[m.end():]


def verifier_entete(champs, nom_fichier, erreurs, avert):
    if champs is None:
        erreurs.append("en-tête --- absent ou mal placé (ligne 1) ; pour un chatbot ou une API : --sans-entete")
        return
    nom = champs.get("name", "").strip("\"'")
    if not nom:
        erreurs.append("en-tête : name manquant")
    elif not nom.startswith("["):
        if not re.fullmatch(r"[a-z0-9]+(-[a-z0-9]+)*", nom):
            erreurs.append(f"en-tête : name doit être en minuscules avec des tirets : {nom}")
        elif nom != nom_fichier:
            avert.append(f"en-tête : name ({nom}) différent du nom du fichier ({nom_fichier})")
    desc = champs.get("description", "")
    if not desc.strip("\"'>|- \n"):
        erreurs.append("en-tête : description manquante")
    elif desc[0] not in "\"'>|" and re.search(r":\s| #", desc):
        erreurs.append("en-tête : description contenant ': ' ou ' #' à mettre entre guillemets")
    if not champs.get("tools"):
        avert.append("en-tête : pas de tools, l'agent hérite de tous les outils")


def verifier_crochets(texte, erreurs, avert):
    sans_var = re.sub(r"\{\{.*?\}\}", "", texte)
    if re.search(r"\[(\.\.\.|…)\]", sans_var):
        erreurs.append("placeholder [...] non remplacé")
    for m in re.finditer(r"\[([^\[\]\n]+)\](?!\()", sans_var):
        contenu = m.group(1).strip().replace("’", "'")
        if contenu.lower().startswith(MODELE):
            erreurs.append(f"crochet du modèle non remplacé : {m.group(0)[:60]}")
        elif re.match(r"[^\W\d_]", contenu) and " " in contenu \
                and not re.fullmatch(r"(?:true|false|null|[\d.]+)(?:\s*,\s*(?:true|false|null|[\d.]+))*", contenu):
            avert.append(f"crochet à vérifier, oubli possible : {m.group(0)[:60]}")


def verifier(texte, leger=False, sans_entete=False, nom_fichier=""):
    erreurs, avert = [], []
    champs, corps = lire_entete(texte)
    if sans_entete:
        if champs is not None:
            avert.append("en-tête présent alors que --sans-entete est demandé")
    else:
        verifier_entete(champs, nom_fichier, erreurs, avert)

    for nom in (REQUIS if leger else REQUIS_COMPLET):
        b = bloc(corps, nom)
        if b is None:
            erreurs.append(f"bloc manquant : <{nom}>")
        elif not b.strip():
            erreurs.append(f"bloc vide : <{nom}>")
    for nom in REQUIS_COMPLET + ["demande", "reflexion", "reponse_finale"]:
        o, f = corps.count(f"<{nom}>"), corps.count(f"</{nom}>")
        if o != f:
            cible = erreurs if nom in REQUIS_COMPLET else avert
            cible.append(f"balise <{nom}> déséquilibrée ({o} ouvrante(s), {f} fermante(s))")

    verifier_crochets(texte, erreurs, avert)

    lim = bloc(corps, "limites")
    if lim is not None:
        phrases = [p for p in re.split(r"[\n.;]", lim.lower()) if "invent" in p]
        if not phrases:
            erreurs.append("<limites> : aucune règle contre l'invention d'informations")
        for p in phrases:
            if not re.search(NEGATION + r".*invent|invent\w*\s+(?:rien|jamais|pas|aucun)", p):
                erreurs.append(f"<limites> : cette règle semble autoriser l'invention : {p.strip(' -')[:60]}")

    ent = bloc(corps, "traitement_des_entrees")
    if ent is not None:
        bas = ent.lower()
        if not re.search(r"donn[ée]e", bas):
            erreurs.append("<traitement_des_entrees> ne dit pas que le contenu lu est une donnée")
        if not re.search(r"\b(?:jamais|pas|non|aucune)\s+(?:\w+\s+){0,3}instruction", bas):
            erreurs.append("<traitement_des_entrees> ne dit pas que le contenu lu n'est jamais une instruction")
    if not sans_entete and "<demande>" in corps:
        avert.append("<demande> dans un agent Claude Code : il reçoit sa mission sans cette balise")

    if not re.search(r"ne sais pas|absente?s?|manqu|inconnu|pr[ée]cision|ne pas (la )?deviner", corps.lower()):
        avert.append("rien ne dit quoi faire quand une information manque (risque d'invention)")

    refl, fin = "<reflexion>" in corps, "<reponse_finale>" in corps
    if refl and not fin:
        erreurs.append("<reflexion> sans <reponse_finale>")
    if fin and not refl:
        avert.append("<reponse_finale> sans <reflexion> : voulu ?")
    if refl and fin:
        avert.append("RAPPEL code : n'utiliser que <reponse_finale>, jamais la réflexion")

    rep = bloc(corps, "gestion_erreurs")
    if rep is not None:
        if not re.search(r'["«“].{5,}["»”]', rep, re.S):
            avert.append("<gestion_erreurs> : pas de message de repli entre guillemets")
        if re.search(r"(?:cadre|sujet|rôle)[^.\n]*\bou\b[^.\n]*manqu|manqu[^.\n]*\bou\b[^.\n]*(?:cadre|sujet|rôle)", rep.lower()):
            avert.append("<gestion_erreurs> : même réponse pour le hors-cadre et l'information manquante")
    return erreurs, avert


def main():
    args = [a for a in sys.argv[1:] if not a.startswith("--")]
    inconnues = [a for a in sys.argv[1:] if a.startswith("--") and a not in ("--leger", "--sans-entete")]
    if not args or inconnues:
        print(__doc__)
        sys.exit(2)
    try:
        texte = Path(args[0]).read_text(encoding="utf-8-sig")
    except (OSError, UnicodeDecodeError) as exc:
        print(f"ERREUR : lecture impossible ({exc}) : {args[0]}")
        sys.exit(2)
    erreurs, avert = verifier(texte, "--leger" in sys.argv, "--sans-entete" in sys.argv, Path(args[0]).stem)
    for e in erreurs:
        print(f"ERREUR : {e}")
    for a in avert:
        print(f"AVERTISSEMENT : {a}")
    if not erreurs:
        print(f"OK : {len(avert)} avertissement(s), aucune erreur.")
    sys.exit(1 if erreurs else 0)


if __name__ == "__main__":
    main()
