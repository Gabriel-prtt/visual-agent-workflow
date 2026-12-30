// node --test tests/logique.test.mjs
import test from "node:test";
import assert from "node:assert/strict";
import * as L from "../plugin/skills/b-vaw/interface/logique.js";

const erreurs = (w) => L.controler(w).filter((a) => a.niveau === "erreur").map((a) => a.texte);
const nomme = (w, nom) => w.blocs.find((x) => x.nom === nom);
const liens = (w) => w.liens.map((l) => `${w.blocs.find((x) => x.id === l.de).nom}${l.retour ? "~>" : "->"}${w.blocs.find((x) => x.id === l.vers).nom}`).sort();

test("chaque pattern seul donne un workflow sans erreur", () => {
  for (const p of Object.values(L.PATTERNS)) for (const n of p.n ? [1, p.n, p.max] : [0]) {
    const w = L.nouveauWorkflow("x");
    L.greffer(w, p.construire(n));
    L.ranger(w);
    assert.deepEqual(erreurs(w), [], p.nom);
    assert.equal(new Set(w.blocs.map((x) => `${x.x},${x.y}`)).size, w.blocs.length, "aucun bloc l'un sur l'autre");
  }
});

test("toutes les paires de patterns se combinent", () => {
  for (const p of Object.values(L.PATTERNS)) for (const q of Object.values(L.PATTERNS)) {
    const w = L.nouveauWorkflow("x");
    L.greffer(w, p.construire(p.n || 0));
    L.greffer(w, q.construire(q.n || 0));
    L.ranger(w);
    assert.deepEqual(erreurs(w), [], `${p.nom} + ${q.nom}`);
  }
});

test("parallèle puis vérificateur : le vérificateur se branche sur la synthèse", () => {
  const w = L.nouveauWorkflow("fonda");
  L.greffer(w, L.PATTERNS.parallele.construire(2));
  L.greffer(w, L.PATTERNS.verificateur.construire());
  assert.equal(nomme(w, "Auteur"), undefined);
  assert.deepEqual(liens(w), ["Départ->Recherche 1", "Départ->Recherche 2", "Recherche 1->Synthèse", "Recherche 2->Synthèse", "Synthèse->Vérificateur", "Vérificateur->Résultat", "Vérificateur~>Synthèse"]);
  assert.equal(L.appelsMax(w), 2 + 2 * 2);
});

test("un script glissé sur un lien se met au milieu", () => {
  const w = L.nouveauWorkflow("x");
  L.greffer(w, L.unSeul("script"), { lien: w.liens[0].id });
  assert.deepEqual(liens(w), ["Départ->Script Python", "Script Python->Résultat"]);
  L.supprimerBloc(w, nomme(w, "Script Python").id);
  assert.deepEqual(liens(w), ["Départ->Résultat"]);
});

test("jeter la synthèse referme le trou, jeter une recherche enlève sa branche", () => {
  const w = L.nouveauWorkflow("x");
  L.greffer(w, L.PATTERNS.parallele.construire(3));
  L.supprimerBloc(w, nomme(w, "Recherche 3").id);
  assert.deepEqual(liens(w), ["Départ->Recherche 1", "Départ->Recherche 2", "Recherche 1->Synthèse", "Recherche 2->Synthèse", "Synthèse->Résultat"]);
  L.supprimerBloc(w, nomme(w, "Synthèse").id);
  assert.deepEqual(liens(w), ["Départ->Recherche 1", "Départ->Recherche 2", "Recherche 1->Résultat", "Recherche 2->Résultat"]);
  assert.equal(L.supprimerBloc(w, nomme(w, "Départ").id), false);
});

test("un long schéma passe à la ligne sans que les blocs se touchent", () => {
  const w = L.nouveauWorkflow("x");
  for (let i = 0; i < 12; i++) L.greffer(w, L.unSeul("script"));
  L.greffer(w, L.PATTERNS.parallele.construire(4));
  w.blocs.forEach((x, i) => { if (i % 2) x.fichiers = ["a.py"]; });
  L.ranger(w);
  assert.ok(Math.max(...w.blocs.map((x) => x.ligne)) >= 2);
  for (const p of w.blocs) for (const q of w.blocs) if (p !== q) {
    const a = L.taille(p), z = L.taille(q);
    assert.ok(Math.abs(p.x - q.x) >= (a.l + z.l) / 2 || Math.abs(p.y - q.y) >= (a.h + z.h) / 2, `${p.nom} touche ${q.nom}`);
  }
});

test("une flèche en arrière devient une boucle limitée", () => {
  const w = L.nouveauWorkflow("x");
  L.greffer(w, L.unSeul("agent"));
  L.greffer(w, L.unSeul("script"));
  const id = L.tracerLien(w, nomme(w, "Script Python").id, nomme(w, "Agent").id);
  const l = w.liens.find((x) => x.id === id);
  assert.equal(l.retour, true);
  assert.equal(l.max, 3);
  l.max = null;
  assert.deepEqual(erreurs(w), ["Une boucle n'a pas de limite."]);
  assert.equal(L.tracerLien(w, nomme(w, "Agent").id, nomme(w, "Départ").id), null);
  assert.equal(L.tracerLien(w, nomme(w, "Agent").id, nomme(w, "Agent").id), null);
});

test("un bloc isolé et un nom en double sont signalés", () => {
  const w = L.nouveauWorkflow("x");
  L.greffer(w, L.PATTERNS.parallele.construire(2));
  w.liens = w.liens.filter((l) => l.vers !== nomme(w, "Recherche 1").id);
  nomme(w, "Recherche 2").nom = "synthese";
  assert.equal(erreurs(w).length, 2);
});

test("on choisit le type, puis on passe au bloc suivant", () => {
  const w = L.nouveauWorkflow("x");
  L.greffer(w, L.PATTERNS.parallele.construire(4));
  L.ranger(w);
  const un = nomme(w, "Recherche 1"), synthese = nomme(w, "Synthèse");
  L.changerType(w, un.id, "script");
  assert.equal(un.nom, "Recherche 1");
  assert.equal(L.prochain(w, un.id).nom, "Recherche 2");
  assert.equal(L.prochain(w, synthese.id).nom, "Recherche 1", "sans objectif : encore à décrire");
  for (const x of w.blocs) Object.assign(x, { typeChoisi: true, objectif: "ok" });
  assert.equal(L.prochain(w, un.id), null);
  L.greffer(w, L.unSeul("agent"));
  L.changerType(w, nomme(w, "Agent").id, "script");
  assert.ok(nomme(w, "Script Python"));
});

test("fusion : le prompt de Claude et le nom tapé dans la page sont gardés", () => {
  const base = { ...L.nouveauWorkflow("x"), revision: 1 };
  L.greffer(base, L.unSeul("agent"));
  const page = structuredClone(base), serveur = { ...structuredClone(base), revision: 2 };
  nomme(page, "Agent").nom = "Macro";
  page.blocs.push({ id: "neuf", nom: "n" });
  nomme(serveur, "Agent").prompt = "<role>";
  const w = L.fusionner(base, page, serveur);
  assert.equal(nomme(w, "Macro").prompt, "<role>");
  assert.equal(w.blocs.length, 4);
  assert.equal(w.revision, 2);
});
