// La logique de B-vaw, sans rien d'affiché : patterns, greffe, rangement, contrôles. Testée par tests/logique.test.mjs.

export const TYPES = {
  depart: { nom: "Départ", l: 112, h: 44 },
  agent: { nom: "Agent", l: 208, h: 84, aide: "Le gros travail : synthèse, décision" },
  "sous-agent": { nom: "Sous-agent", l: 208, h: 84, aide: "Une petite mission précise" },
  script: { nom: "Script Python", l: 208, h: 84, aide: "Calculs et tris exacts, sans IA" },
  resultat: { nom: "Résultat", l: 112, h: 44 },
};
// Écrit par Claude pendant un brainstorm : un fichier préparé (ou un ancien prompt encore dans le bloc).
export const estPret = (x) => !!x.prompt.trim() || !!x.fichiers?.some((f) => f.startsWith(".b-vaw/"));
// Un bloc relié à des fichiers a une ligne de plus en bas pour les ouvrir.
export const taille = (x) => ({ l: TYPES[x.type].l, h: TYPES[x.type].h + (x.fichiers?.length ? 24 : 0) });
export const estIA = (b) => b.type === "agent" || b.type === "sous-agent";
export const estFixe = (b) => b.type === "depart" || b.type === "resultat";

const suite = (n, faire) => Array.from({ length: n }, (_, i) => faire(i));
const b = (cle, type, nom, objectif = "") => ({ cle, type, nom, objectif });

// Chaque pattern rend ses blocs, ses liens, par où on entre et par où on sort.
// « reprend » : si on l'ajoute après un agent, cet agent joue ce rôle au lieu d'en créer un autre.
export const PATTERNS = {
  parallele: {
    nom: "Parallèle + synthèse", aide: "Plusieurs cherchent, un gros agent résume", n: 3, max: 8,
    construire: (n) => ({
      blocs: [...suite(n, (i) => b(`r${i}`, "sous-agent", `Recherche ${i + 1}`)), b("s", "agent", "Synthèse", "Réunir les recherches en une seule réponse")],
      liens: suite(n, (i) => ({ de: `r${i}`, vers: "s" })),
      entrees: suite(n, (i) => `r${i}`), sorties: ["s"],
    }),
  },
  verificateur: {
    nom: "Vérificateur", aide: "Un agent cherche les erreurs d'un autre",
    construire: () => ({
      blocs: [b("a", "agent", "Auteur"), b("v", "agent", "Vérificateur", "Chercher les erreurs et les affirmations sans preuve")],
      liens: [{ de: "a", vers: "v" }, { de: "v", vers: "a", retour: true, max: 1, texte: "à corriger" }],
      entrees: ["a"], sorties: ["v"], reprend: "a",
    }),
  },
  boucle: {
    nom: "Boucle", aide: "On recommence jusqu'à ce que ce soit bon",
    construire: () => ({
      blocs: [b("a", "agent", "Travail"), b("t", "script", "Test", "Dire si le résultat est bon, avec une règle claire")],
      liens: [{ de: "a", vers: "t" }, { de: "t", vers: "a", retour: true, max: 5, texte: "pas encore bon" }],
      entrees: ["a"], sorties: ["t"], reprend: "a",
    }),
  },
  trier: {
    nom: "Trier puis agir", aide: "Un agent envoie au bon spécialiste", n: 3, max: 6,
    construire: (n) => ({
      blocs: [b("t", "agent", "Aiguilleur", "Choisir le bon spécialiste pour la demande"), ...suite(n, (i) => b(`s${i}`, "sous-agent", `Spécialiste ${i + 1}`))],
      liens: suite(n, (i) => ({ de: "t", vers: `s${i}`, texte: `cas ${i + 1}` })),
      entrees: ["t"], sorties: suite(n, (i) => `s${i}`),
    }),
  },
  filtrer: {
    nom: "Générer puis filtrer", aide: "Beaucoup d'idées, on garde les meilleures", n: 3, max: 8,
    construire: (n) => ({
      blocs: [...suite(n, (i) => b(`g${i}`, "sous-agent", `Idées ${i + 1}`)), b("d", "script", "Doublons", "Enlever les idées en double"), b("f", "agent", "Filtre", "Garder les meilleures idées selon des critères clairs")],
      liens: [...suite(n, (i) => ({ de: `g${i}`, vers: "d" })), { de: "d", vers: "f" }],
      entrees: suite(n, (i) => `g${i}`), sorties: ["f"],
    }),
  },
  tournoi: {
    nom: "Tournoi", aide: "Plusieurs versions s'affrontent", n: 4, max: 8,
    construire: (n) => ({
      blocs: [...suite(n, (i) => b(`c${i}`, "sous-agent", `Version ${i + 1}`)), b("j", "agent", "Juge", "Comparer les versions deux par deux et garder la meilleure")],
      liens: suite(n, (i) => ({ de: `c${i}`, vers: "j" })),
      entrees: suite(n, (i) => `c${i}`), sorties: ["j"],
    }),
  },
};

export const nouvelId = () => Math.random().toString(36).slice(2, 9).padEnd(7, "0");
const creerBloc = (m) => ({ id: nouvelId(), type: m.type, nom: m.nom, objectif: m.objectif || "", brief: "", prompt: "", modele: "inherit", nombre: 1, typeChoisi: !!m.typeChoisi, x: 0, y: 0 });
const creerLien = (de, vers, plus = {}) => ({ id: nouvelId(), de, vers, ...plus });

export function nouveauWorkflow(nom) {
  const d = creerBloc({ type: "depart", nom: "Départ" }), r = creerBloc({ type: "resultat", nom: "Résultat" });
  const w = { nom, objectif: "", projet: "", blocs: [d, r], liens: [creerLien(d.id, r.id)] };
  ranger(w);
  return w;
}

export const unSeul = (type) => ({ blocs: [{ ...b("x", type, TYPES[type].nom), typeChoisi: true }], liens: [], entrees: ["x"], sorties: ["x"] });

const suivants = (w, id) => w.liens.filter((l) => !l.retour && l.de === id).map((l) => l.vers);
const precedents = (w, id) => w.liens.filter((l) => !l.retour && l.vers === id).map((l) => l.de);

function parcourir(voisins, w, depart) {
  const vus = new Set([depart]), pile = [depart];
  while (pile.length) for (const v of voisins(w, pile.pop())) if (!vus.has(v)) { vus.add(v); pile.push(v); }
  return vus;
}

// Plusieurs vers plusieurs : un script regroupe d'abord, sinon tout se croise.
function relier(w, avant, apres) {
  if (avant.length > 1 && apres.length > 1) {
    const g = creerBloc({ type: "script", nom: "Regrouper", objectif: "Attendre tous les résultats et les réunir" });
    w.blocs.push(g);
    relier(w, avant, [g.id]);
    relier(w, [g.id], apres);
    return;
  }
  for (const de of avant) for (const vers of apres)
    if (!w.liens.some((l) => !l.retour && l.de === de && l.vers === vers)) w.liens.push(creerLien(de, vers));
}

// Insère un modèle dans le workflow : sur un lien, après un bloc, ou juste avant le résultat. Rend les nouveaux blocs.
export function greffer(w, modele, cible = {}) {
  const bloc = w.blocs.find((x) => x.id === cible.bloc), lien = w.liens.find((x) => x.id === cible.lien && !x.retour);
  let avant, apres, coupes;
  if (lien) {
    [avant, apres, coupes] = [[lien.de], [lien.vers], [lien]];
  } else if (bloc && bloc.type !== "resultat") {
    coupes = w.liens.filter((l) => !l.retour && l.de === bloc.id);
    [avant, apres] = [[bloc.id], coupes.map((l) => l.vers)];
  } else {
    const r = w.blocs.find((x) => x.type === "resultat");
    coupes = w.liens.filter((l) => !l.retour && l.vers === r.id);
    [avant, apres] = [coupes.map((l) => l.de), [r.id]];
  }
  w.liens = w.liens.filter((l) => !coupes.includes(l));
  const ids = {}, crees = [];
  const ancre = avant.length === 1 && w.blocs.find((x) => x.id === avant[0]);
  const reprise = modele.reprend && ancre && estIA(ancre);
  if (reprise) ids[modele.reprend] = ancre.id;
  for (const m of modele.blocs) {
    if (ids[m.cle]) continue;
    const neuf = creerBloc(m);
    neuf.nom = nomLibre(w, neuf.nom);
    ids[m.cle] = neuf.id;
    w.blocs.push(neuf);
    crees.push(neuf.id);
  }
  for (const { de, vers, ...plus } of modele.liens) w.liens.push(creerLien(ids[de], ids[vers], plus));
  if (!reprise) relier(w, avant, modele.entrees.map((c) => ids[c]));
  relier(w, modele.sorties.map((c) => ids[c]), apres);
  return crees;
}

export function nomLibre(w, nom, sauf) {
  const pris = new Set(w.blocs.filter((x) => x.id !== sauf).map((x) => enSlug(x.nom)));
  const racine = nom.replace(/ \d+$/, "");
  let essai = nom;
  for (let i = 2; pris.has(enSlug(essai)); i++) essai = `${racine} ${i}`;
  return essai;
}
export const enSlug = (t) => t.normalize("NFKD").replace(/[\u0300-\u036f]/g, "").toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

export function changerType(w, id, type) {
  const x = w.blocs.find((y) => y.id === id), ancien = TYPES[x.type].nom;
  if (type !== x.type && x.nom.replace(/ \d+$/, "") === ancien) x.nom = nomLibre(w, TYPES[type].nom, id); // nom jamais personnalisé
  x.type = type;
  x.typeChoisi = true;
  if (type === "script") x.nombre = 1;
}

// Le prochain bloc à décrire, de gauche à droite et de haut en bas, en repartant du début à la fin.
export const aDecrire = (x) => !estFixe(x) && (!x.typeChoisi || !x.objectif.trim());
export function prochain(w, id) {
  const ordre = w.blocs.filter((x) => !estFixe(x)).sort((p, q) => p.x - q.x || p.y - q.y);
  const i = ordre.findIndex((x) => x.id === id);
  return [...ordre.slice(i + 1), ...ordre.slice(0, Math.max(i, 0))].find(aDecrire) || null;
}

// Trace une flèche. Si elle revient en arrière, elle devient une boucle, toujours avec une limite.
export function tracerLien(w, de, vers) {
  const a = w.blocs.find((x) => x.id === de), z = w.blocs.find((x) => x.id === vers);
  if (!a || !z || de === vers || a.type === "resultat" || z.type === "depart") return null;
  if (w.liens.some((l) => l.de === de && l.vers === vers)) return null;
  const retour = parcourir(suivants, w, vers).has(de);
  if (retour && (a.type === "depart" || z.type === "resultat")) return null;
  const l = creerLien(de, vers, retour ? { retour: true, max: 3, texte: "à refaire" } : {});
  w.liens.push(l);
  return l.id;
}

export function supprimerBloc(w, id) {
  const bloc = w.blocs.find((x) => x.id === id);
  if (!bloc || estFixe(bloc)) return false;
  const p = precedents(w, id), s = suivants(w, id);
  w.blocs = w.blocs.filter((x) => x.id !== id);
  w.liens = w.liens.filter((l) => l.de !== id && l.vers !== id);
  // Au milieu d'une chaîne, on referme le trou ; dans un parallèle, on enlève juste la branche.
  const trou = p.some((x) => !suivants(w, x).length) || s.some((x) => !precedents(w, x).length);
  if (trou && p.length && s.length && (p.length === 1 || s.length === 1)) relier(w, p, s);
  return true;
}

// Range de gauche à droite. x et y sont le centre du bloc.
export function ranger(w) {
  const rang = new Map();
  const calculer = (id) => {
    if (!rang.has(id)) {
      rang.set(id, 0); // évite de tourner en rond
      rang.set(id, Math.max(-1, ...precedents(w, id).map(calculer)) + 1);
    }
    return rang.get(id);
  };
  w.blocs.forEach((x) => calculer(x.id));
  const fin = Math.max(...rang.values());
  const colonnes = Array.from({ length: fin + 1 }, () => []);
  for (const x of w.blocs) colonnes[x.type === "resultat" ? fin : rang.get(x.id)].push(x);
  // Un long schéma passe à la ligne, comme un texte.
  const pleines = colonnes.filter((c) => c.length), parLigne = pleines.length <= 7 ? 7 : Math.ceil(pleines.length / Math.ceil(pleines.length / 6));
  let haut = 0;
  for (let ligne = 0; ligne * parLigne < pleines.length; ligne++) {
    let droite = 0;
    const faits = [];
    for (const colonne of pleines.slice(ligne * parLigne, (ligne + 1) * parLigne)) {
      const hauteur = (x) => {
        const p = precedents(w, x.id).map((id) => w.blocs.find((y) => y.id === id)).filter((y) => faits.includes(y)).map((y) => y.y);
        return p.length ? p.reduce((t, v) => t + v, 0) / p.length : 0;
      };
      const cles = new Map(colonne.map((x) => [x.id, hauteur(x)]));
      colonne.sort((x, y) => cles.get(x.id) - cles.get(y.id));
      const large = Math.max(...colonne.map((x) => TYPES[x.type].l)), pas = Math.max(...colonne.map((x) => taille(x).h)) + 32;
      colonne.forEach((x, i) => { x.x = droite + large / 2; x.y = (i - (colonne.length - 1) / 2) * pas; x.ligne = ligne; });
      faits.push(...colonne);
      droite += large + 60;
    }
    const sommet = Math.min(...faits.map((x) => x.y - taille(x).h / 2)), base = Math.max(...faits.map((x) => x.y + taille(x).h / 2));
    for (const x of faits) x.y += ligne ? haut - sommet : 0;
    const boucles = w.liens.filter((l) => l.retour && faits.some((x) => x.id === l.de)).length;
    haut = (ligne ? haut + base - sommet : base) + 90 + 30 * boucles;
  }
}

// Au pire, combien d'appels à une IA pour un lancement (chaque boucle refait tous ses tours).
export function appelsMax(w) {
  const tours = new Map(w.blocs.map((x) => [x.id, 1]));
  for (const l of w.liens.filter((x) => x.retour)) {
    const dedans = parcourir(precedents, w, l.de);
    for (const id of parcourir(suivants, w, l.vers)) if (dedans.has(id)) tours.set(id, tours.get(id) * (1 + (l.max || 0)));
  }
  return w.blocs.filter(estIA).reduce((s, x) => s + tours.get(x.id) * (x.nombre || 1), 0);
}

export function controler(w) {
  const alertes = [], dire = (niveau, texte, cible) => alertes.push({ niveau, texte, cible });
  const travail = w.blocs.filter((x) => !estFixe(x));
  if (!travail.length) return [{ niveau: "erreur", texte: "Ajoute un pattern ou un premier bloc." }];
  const atteints = parcourir(suivants, w, w.blocs.find((x) => x.type === "depart").id);
  const utiles = parcourir(precedents, w, w.blocs.find((x) => x.type === "resultat").id);
  const noms = new Map();
  for (const x of travail) {
    const nom = x.nom.trim() || "Un bloc", slug = enSlug(x.nom);
    if (!slug) dire("erreur", "Un bloc n'a pas de nom.", x.id);
    else if (noms.has(slug)) dire("erreur", `Deux blocs s'appellent « ${nom} ».`, x.id);
    noms.set(slug, x.id);
    if (!atteints.has(x.id)) dire("erreur", `« ${nom} » ne reçoit rien : relie-le.`, x.id);
    else if (!utiles.has(x.id)) dire("erreur", `« ${nom} » ne mène pas au résultat.`, x.id);
    if (!x.objectif.trim()) dire("attention", `« ${nom} » n'a pas d'objectif.`, x.id);
    else if (!estPret(x) && !x.fichiers?.length) dire("attention", `« ${nom} » attend son brainstorm.`, x.id);
  }
  for (const l of w.liens.filter((x) => x.retour))
    if (!Number.isInteger(l.max) || l.max < 1) dire("erreur", "Une boucle n'a pas de limite.", l.id);
  return alertes;
}

// Claude a écrit pendant qu'on modifiait : on garde ce qu'il a changé, et le reste vient de la page.
export function fusionner(base, page, serveur) {
  const change = (avant, apres, cle) => JSON.stringify(avant?.[cle]) !== JSON.stringify(apres[cle]);
  const melanger = (avant, ici, la) => {
    const r = { ...ici };
    for (const cle of Object.keys(la)) if (cle !== "blocs" && cle !== "liens" && change(avant, la, cle)) r[cle] = la[cle];
    return r;
  };
  const w = melanger(base, page, serveur);
  w.revision = serveur.revision;
  w.blocs = page.blocs.map((x) => {
    const la = serveur.blocs.find((y) => y.id === x.id);
    return la ? melanger(base.blocs.find((y) => y.id === x.id), x, la) : x;
  });
  return w;
}
